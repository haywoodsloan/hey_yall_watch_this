"""Passes for the host's TURN server, when it runs one.

Two browsers that cannot reach each other directly can still hold their one connection
through a TURN server, which passes their packets along over UDP. The server here does not
relay those packets: a TURN server beside it does (coturn, on the virtual machine
``infra/azure-vm`` sets up). This module only hands each member a pass to it.

A pass is the standard time-limited kind (coturn's ``use-auth-secret``): the name is the
moment it stops working followed by a random tag, and the password is an HMAC of the name
under a secret only this server and the TURN server hold. The TURN server checks a pass
without asking anyone, so nothing here knows who used one.

What a pass is worth is bounded elsewhere: the TURN server relays only between its own relay
addresses, so a pass cannot reach anything on the internet, and the host's firewall counts
what the TURN server and the relay send each address and drops the TURN server's share of it
once the visitor's allowance is spent (``spent.py``).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import time
from collections.abc import Callable, Sequence
from typing import Any

# How long a pass opens new relays. A member gets a new one with every welcome, so this only
# has to outlast one unbroken stay in a room.
PASS_SECONDS: int = 24 * 3600
# The shortest secret taken: the TURN server's side of it is 64 hex digits.
MIN_SECRET_CHARACTERS: int = 16


class Turn:
    """Mints passes for the TURN server at `urls`."""

    def __init__(
        self, urls: Sequence[str], secret: str, now: Callable[[], float] = time.time
    ) -> None:
        self.urls = tuple(urls)
        self._secret = secret.encode("ascii")
        self._now = now

    def entry(self) -> dict[str, Any]:
        """One RTCIceServer entry carrying a fresh pass."""
        username = f"{int(self._now()) + PASS_SECONDS}:{secrets.token_hex(6)}"
        digest = hmac.new(self._secret, username.encode("ascii"), hashlib.sha1).digest()
        return {
            "urls": list(self.urls),
            "username": username,
            "credential": base64.b64encode(digest).decode("ascii"),
        }
