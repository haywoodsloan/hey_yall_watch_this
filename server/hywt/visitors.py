"""Who a connection belongs to, for the limits, without keeping its address.

The limits in ``limits.py`` count per visitor: everything arriving from one network address.
The server needs to tell visitors apart, but it has no need to know who they are, so an address
is turned at once into a keyed hash and only that hash is kept. The key is random and lives in
this process's memory alone: a new one is made at every start, nothing derived from it is
written anywhere, and without it a hash cannot be turned back into an address or matched
against one. Nothing in the server logs an address or a visitor's hash.

On the virtual machine the firewall counts what each address is sent (``spent.py``), under a
hash of its own. There a visitor's hash ends in the firewall's, so that the two can be matched.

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
_WORD: int = 0xFFFFFFFF


def mark(address: bytes, seed: int) -> bytes:
    """An IPv4 address as the machine's firewall knows it: nftables' `jhash ip daddr mod
    4294967295 seed <seed>`, which is Linux's `jhash` scaled by `reciprocal_scale`."""

    def rolled(word: int, by: int) -> int:
        return (word << by | word >> (32 - by)) & _WORD

    b = c = (0xDEADBEEF + len(address) + seed) & _WORD
    a = (b + int.from_bytes(address, "little")) & _WORD
    c = ((c ^ b) - rolled(b, 14)) & _WORD
    a = ((a ^ c) - rolled(c, 11)) & _WORD
    b = ((b ^ a) - rolled(a, 25)) & _WORD
    c = ((c ^ b) - rolled(b, 16)) & _WORD
    a = ((a ^ c) - rolled(c, 4)) & _WORD
    b = ((b ^ a) - rolled(a, 14)) & _WORD
    c = ((c ^ b) - rolled(b, 24)) & _WORD
    return (c * _WORD >> 32).to_bytes(4, "big")


def mark_of(visitor: bytes) -> bytes:
    """The firewall's hash in a visitor's key; empty when the firewall doesn't count them."""
    return visitor[_KEY_BYTES:]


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

    def __init__(self, proxy_hops: int = 0, seed: int | None = None) -> None:
        """`seed` is the one the machine's firewall hashes addresses with, where there is one."""
        self.proxy_hops = max(0, min(proxy_hops, MAX_PROXY_HOPS))
        self._seed = seed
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
        key = hashlib.blake2b(prefix, key=self._secret, digest_size=_KEY_BYTES).digest()
        if self._seed is None or prefix[:1] != b"4":
            return key
        return key + mark(prefix[1:], self._seed)
