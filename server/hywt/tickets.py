"""Tickets: what lets the pages of a room bring it back after the server restarts.

Each member's page holds a ticket, signed with a secret only this server has. It names the
room, the member's place in it, and the room's change count, which goes up whenever older
tickets must stop counting. The password is in it only as a check that takes the secret to
test, so a ticket cannot be used to guess one.

``rooms.py`` decides what a ticket is worth. Nothing here knows about sockets or rooms.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
from dataclasses import astuple, dataclass


@dataclass(frozen=True)
class Ticket:
    room: str
    # The room's random name on the disk, which says nothing about its code.
    label: str
    count: int
    member: int
    # The member the owner made the owner, or 0.
    chosen: int
    # The public key of the page the ticket was given to.
    key: str
    # `Signer.check` of the room's password, or "" for a room without one.
    check: str


def new_label() -> str:
    return secrets.token_hex(16)


def _encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


class Signer:
    """Signs and reads tickets with `secret`."""

    def __init__(self, secret: bytes) -> None:
        self._secret = secret

    def _mac(self, purpose: bytes, data: bytes) -> str:
        """The purpose keeps one use of the secret from standing in for the other."""
        return _encode(hmac.new(self._secret, purpose + b"\0" + data, hashlib.sha256).digest())

    def _signature(self, body: str) -> str:
        return self._mac(b"ticket", body.encode("ascii"))

    def sign(self, ticket: Ticket) -> str:
        body = _encode(json.dumps(astuple(ticket), separators=(",", ":")).encode("ascii"))
        return f"{body}.{self._signature(body)}"

    def read(self, token: str) -> Ticket | None:
        """The ticket in `token`, or None unless this secret signed exactly that text.

        The signature covers the text, not the bytes it decodes to, and is compared as text,
        so a ticket has one valid spelling."""
        if not token.isascii():
            return None
        body, _, signature = token.partition(".")
        if not hmac.compare_digest(signature, self._signature(body)):
            return None
        try:
            fields = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
        except ValueError:
            return None
        # A server of another version may have signed other fields with the same secret.
        match fields:
            case [str(), str(), int(), int(), int(), str(), str()]:
                return Ticket(*fields)
        return None

    def check(self, label: str, auth_digest: bytes) -> str:
        """Stands for a room's password in its tickets; only the secret's holder can test it."""
        return self._mac(b"password", label.encode("ascii") + auth_digest)
