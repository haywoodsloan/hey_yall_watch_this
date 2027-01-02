"""Tickets: what lets the pages of a room bring it back after the server restarts.

Each member's page holds a ticket, signed with a secret only this server has. It names the
room, the member's place in it, and the room's change count, which goes up whenever older
tickets must stop counting. The password is in it only as a check that takes the secret to
test, so a ticket cannot be used to guess one.

The secret and each open room's change count are kept in a folder (`Store`), since both have
to outlast the server.

``rooms.py`` decides what a ticket is worth. Nothing here knows about sockets or rooms.
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
from dataclasses import astuple, dataclass
from pathlib import Path

SECRET_BYTES: int = 32

_LABEL = re.compile(r"[0-9a-f]{32}")
# A write that was cut off leaves one of these.
_TEMPORARY = re.compile(r"(secret|[0-9a-f]{32})\.tmp")
_MAX_COUNT_DIGITS = 18
_log = logging.getLogger("hywt")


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


def _private(path: str, flags: int) -> int:
    """Opens a file only this server's user can read."""
    return os.open(path, flags, 0o600)


def _count(data: bytes) -> int | None:
    """The count in an entry, or None for one that a crash left empty or broken."""
    return int(data) if data.isdigit() and len(data) <= _MAX_COUNT_DIGITS else None


class Store:
    """The folder that outlasts the server: the secret, and for each open room a file named by
    its label that holds its change count. Nothing else is ever written there.

    Each room has a file of its own, so that an outdated count can be deleted from a full disk.
    """

    def __init__(self, folder: Path | None) -> None:
        # None without a folder the server can use. It then gives no tickets.
        self.signer: Signer | None = None
        # Each label on the disk as the server started, with its count then.
        self.counts: dict[str, int] = {}
        # Rooms that are gone or outdated and may still have an entry, for `tidy`.
        self.leftover: set[str] = set()
        self._folder = folder
        # Whether a change failed since the last good write: logged once, not at each new try.
        self._failing = False
        if folder is None:
            return
        try:
            self._start(folder)
        except OSError:
            _log.warning("the rooms folder cannot be used, so a restart will end every room")
            self._abandon(folder)

    def _start(self, folder: Path) -> None:
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        if os.name != "nt" and folder.stat().st_mode & 0o077:
            folder.chmod(0o700)
        try:
            secret = (folder / "secret").read_bytes()
        except FileNotFoundError:
            secret = b""
        counts: dict[str, int] = {}
        for path in list(folder.iterdir()):
            if _TEMPORARY.fullmatch(path.name):
                path.unlink()
            elif _LABEL.fullmatch(path.name):
                count = _count(path.read_bytes())
                # Without its secret, no ticket for the room can be read again.
                if count is None or len(secret) != SECRET_BYTES:
                    path.unlink()
                else:
                    counts[path.name] = count
        if not counts:
            secret = secrets.token_bytes(SECRET_BYTES)
        # A kept secret is written again too, which shows that the folder takes writes.
        self._put(folder, "secret", secret)
        self.signer, self.counts = Signer(secret), counts

    def _abandon(self, folder: Path) -> None:
        """Gives the folder up, with its entries: their rooms end here, and a later start must
        not take their tickets."""
        self._folder = None
        with contextlib.suppress(OSError):
            for path in list(folder.iterdir()):
                if _LABEL.fullmatch(path.name):
                    with contextlib.suppress(OSError):
                        path.unlink()
            self._sync_folder(folder)

    def write(self, label: str, count: int) -> bool:
        """Puts a room's count on the disk, where a power cut cannot undo it. When that fails,
        the room's entry goes instead, so that no outdated ticket works after a restart, and
        the caller tries again later. True without a folder: there is nothing to try again."""
        if self._folder is None:
            return True
        try:
            self._put(self._folder, label, b"%d" % count)
        except OSError:
            self._failed()
            self.drop(label)
            return False
        self._failing = False
        self.leftover.discard(label)
        return True

    def drop(self, label: str) -> bool:
        """Takes a room that is gone, or outdated, off the disk. False when it may still be
        there, and `tidy` then tries again. True without a folder."""
        if self._folder is None:
            return True
        dropped = True
        # The temporary file first: on a full disk, it may be what fills it.
        for name in (f"{label}.tmp", label):
            try:
                (self._folder / name).unlink(missing_ok=True)
            except OSError:
                dropped = False
        try:
            self._sync_folder(self._folder)
        except OSError:
            dropped = False
        if dropped:
            self.leftover.discard(label)
        else:
            self.leftover.add(label)
            self._failed()
        return dropped

    def tidy(self) -> None:
        """Tries again to delete what `drop` could not."""
        for label in list(self.leftover):
            self.drop(label)

    def _failed(self) -> None:
        if not self._failing:
            _log.warning("a room's change count could not be written or deleted")
        self._failing = True

    def _put(self, folder: Path, name: str, data: bytes) -> None:
        """Replaces a file whole: a crash leaves the old one or the new one."""
        temporary = folder / f"{name}.tmp"
        with open(temporary, "wb", opener=_private) as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, folder / name)
        self._sync_folder(folder)

    def _sync_folder(self, folder: Path) -> None:
        """Puts the folder's own list of files on the disk, which Windows has no way to do."""
        if os.name == "nt":
            return
        descriptor = os.open(folder, os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
