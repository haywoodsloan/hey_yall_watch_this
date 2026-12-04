"""Who a connection belongs to, for the limits, without keeping its address.

The limits in ``limits.py`` count per visitor: everything arriving from one network address.
The server needs to tell visitors apart, but it has no need to know who they are, so an address
is turned at once into a keyed hash and only that hash is kept. The key is random and lives in
this process's memory alone: a new one is made at every start, nothing derived from it is
written anywhere, and without it a hash cannot be turned back into an address or matched
against one. Nothing in the server logs an address or a visitor's hash.

Behind a proxy every connection comes from the proxy, and the visitor's address is in
``X-Forwarded-For``. A client can put anything in that header; each proxy on the way appends
the address it heard from, so only the last ``proxy_hops`` entries are trustworthy and the
visitor is the first of those. Azure Container Apps is one hop: it appends the client's address
and vouches for nothing to its left. With no proxy (``proxy_hops`` 0) the header is ignored.

IPv6 visitors are told apart by their /64, since one home or phone holds a whole /64 and could
otherwise appear as endlessly many visitors.
"""

from __future__ import annotations

import hashlib
import ipaddress
import secrets
from collections.abc import Iterable

FORWARDED_HEADER: str = "X-Forwarded-For"
MAX_PROXY_HOPS: int = 4
# The visitor of a connection whose address could not be read: all such share one allowance.
UNKNOWN: bytes = b"unknown"
_KEY_BYTES: int = 8


def _prefix(text: str) -> bytes | None:
    """What identifies the network `text` names: an IPv4 address or an IPv6 /64, else None."""
    text = text.strip()
    if text.startswith("["):
        # "[2001:db8::1]:443"
        text = text[1:].partition("]")[0]
    elif text.count(":") == 1:
        # "203.0.113.9:443"
        text = text.partition(":")[0]
    try:
        address = ipaddress.ip_address(text.partition("%")[0])
    except ValueError:
        return None
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped is None:
            return b"6" + address.packed[:8]
        address = address.ipv4_mapped
    return b"4" + address.packed


class Visitors:
    """Turns a connection's address into the anonymous key its limits are counted under."""

    def __init__(self, proxy_hops: int = 0) -> None:
        self.proxy_hops = max(0, min(proxy_hops, MAX_PROXY_HOPS))
        self._secret = secrets.token_bytes(32)

    def of(self, peer: object, forwarded: Iterable[str] = ()) -> bytes:
        """The visitor behind a connection from `peer` (its socket's remote address) whose
        request carried the `forwarded` header values."""
        prefix = None
        if self.proxy_hops:
            hops = [entry for value in forwarded for entry in value.split(",") if entry.strip()]
            if hops:
                prefix = _prefix(hops[max(0, len(hops) - self.proxy_hops)])
        if prefix is None:
            host = peer[0] if isinstance(peer, tuple) and peer else peer
            prefix = _prefix(host) if isinstance(host, str) else None
        if prefix is None:
            return UNKNOWN
        return hashlib.blake2b(prefix, key=self._secret, digest_size=_KEY_BYTES).digest()
