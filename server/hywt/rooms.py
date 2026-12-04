"""Rooms: who is in each one, its optional password, and the signaling its members exchange.

Transport-free and clock-injected, like the media relay. The transport hands every signaling
WebSocket to ``open``, each of its messages to ``receive`` and its end to ``closed``; ``tick``
runs the deadlines.

A room is created by its first member and lives while it has members. Each member has an id
unique in its room, a display name and an ECDH public key the others use to hand it the room's
media keys (the server only passes those sealed boxes along). The owner is the present member
with the lowest id, usually the creator: it sets the password and hands out the keys.

A password never reaches the server. The browser derives a verifier from it and the room code
(PBKDF2, then HKDF), and the server keeps only that verifier's SHA-256, so a join proves it
knows the password without revealing it, and the same password also authenticates the members'
key exchange against the server itself (``web/js/room-keys.js``).

A member whose socket drops without a goodbye is held for RESUME_GRACE_MS: it stays in the
roster, marked away, and a join naming its resume token takes its place back with the same id.
Its relayed media plays on for MEDIA_HOLD_MS of that, so a short network cut costs nothing.
"""

from __future__ import annotations

import hashlib
import hmac
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

from . import protocol
from .media_relay import MediaRelay
from .media_signal import MediaSignals

Clock = Callable[[], int]
Message = dict[str, Any]

# Close codes the server sends on a signaling socket.
CLOSE_TIMEOUT: int = 4000  # Nothing heard for SOCKET_TIMEOUT_MS.
CLOSE_REFUSED: int = 4002  # A join or create the server refused.
CLOSE_INVALID: int = 4003  # A malformed message, or too many of them.
CLOSE_REPLACED: int = 4005  # The member resumed on a newer socket.
CLOSE_STOPPING: int = 1001

# Close codes that mean the member chose to go: its place is not held.
_GOODBYES = (protocol.LEAVE_CLOSE_CODE, 1001)
# A socket has this long to join or create a room.
JOIN_TIMEOUT_MS: int = 10_000


class SignalSocket(Protocol):
    """What the rooms need from a connection."""

    def put_text(self, text: bytes) -> bool: ...

    def close(self, code: int = 1000) -> None: ...


@dataclass
class _Connection:
    socket: SignalSocket
    opened_ms: int
    heard_ms: int
    room: str = ""
    member_id: int = 0
    window_ms: int = 0
    message_count: int = 0


@dataclass
class Member:
    id: int
    name: str
    public_key: str
    resume: str
    connection_id: int = 0  # 0 while away
    away_since_ms: int = -1
    media_held: bool = False

    @property
    def away(self) -> bool:
        return self.connection_id == 0

    def public(self) -> Message:
        entry: Message = {"id": self.id, "name": self.name, "pub": self.public_key}
        if self.away:
            entry["away"] = True
        return entry


@dataclass
class Room:
    code: str
    members: dict[int, Member] = field(default_factory=dict)
    next_id: int = 1
    # SHA-256 of the password's verifier, or None for an open room.
    auth_digest: bytes | None = None
    wrong_passwords: deque[int] = field(default_factory=deque)

    def owner(self) -> int:
        """The present member with the lowest id, else the lowest held one, else 0."""
        present = [member.id for member in self.members.values() if not member.away]
        return min(present or self.members, default=0)

    def locked(self) -> bool:
        return self.auth_digest is not None


def _auth_digest(auth: str) -> bytes:
    return hashlib.sha256(auth.encode("ascii")).digest()


class Rooms:
    def __init__(
        self,
        clock: Clock,
        ice_servers: list[dict[str, Any]] | None = None,
        max_rooms: int = protocol.DEFAULT_MAX_ROOMS,
        max_members: int = protocol.DEFAULT_MAX_MEMBERS,
    ) -> None:
        self.clock = clock
        self.ice_servers = ice_servers or []
        self.max_rooms = max_rooms
        self.max_members = max_members
        self.resume_grace_ms = protocol.RESUME_GRACE_MS
        self.media_hold_ms = protocol.MEDIA_HOLD_MS
        self.media = MediaRelay(clock, self._on_stream)
        self.signals = MediaSignals()
        self._rooms: dict[str, Room] = {}
        self._connections: dict[int, _Connection] = {}
        self._next_connection_id = 1
        self.generate_code: Callable[[], str] = protocol.generate_room_code

    # Introspection ----------------------------------------------------------------------------

    def room(self, code: str) -> Room | None:
        return self._rooms.get(code)

    def stats(self) -> dict[str, int]:
        return {
            "rooms": len(self._rooms),
            "members": sum(len(room.members) for room in self._rooms.values()),
            "signal_sockets": len(self._connections),
            "media_sockets": self.media.socket_count(),
            **self.media.stats(),
        }

    def needs_ticking(self) -> bool:
        return bool(self._connections or self._rooms or self.media.socket_count())

    def stop(self) -> None:
        for connection in self._connections.values():
            connection.socket.close(CLOSE_STOPPING)
        self._connections.clear()
        self._rooms.clear()
        self.media.stop()

    # Sockets ----------------------------------------------------------------------------------

    def open(self, socket: SignalSocket) -> int:
        connection_id = self._next_connection_id
        self._next_connection_id += 1
        now_ms = self.clock()
        self._connections[connection_id] = _Connection(socket, now_ms, now_ms)
        return connection_id

    def closed(self, connection_id: int, code: int | None = None) -> None:
        """The transport saw the socket end; `code` is the close code the client sent, if any."""
        connection = self._connections.pop(connection_id, None)
        if connection is None or not connection.room:
            return
        room = self._rooms.get(connection.room)
        member = room.members.get(connection.member_id) if room is not None else None
        if room is None or member is None or member.connection_id != connection_id:
            return
        if code in _GOODBYES:
            self._remove(room, member)
        else:
            self._hold(room, member)

    def receive(self, connection_id: int, data: bytes | str) -> None:
        connection = self._connections.get(connection_id)
        if connection is None:
            return
        now_ms = self.clock()
        connection.heard_ms = now_ms
        if now_ms - connection.window_ms >= 1000:
            connection.window_ms = now_ms
            connection.message_count = 0
        connection.message_count += 1
        if connection.message_count > protocol.MAX_MESSAGES_PER_SECOND_PER_SOCKET:
            self._refuse(connection_id, "rate", CLOSE_INVALID)
            return
        message = protocol.decode(data)
        kind = message.get("type")
        if not isinstance(kind, str):
            self._refuse(connection_id, "invalid_message", CLOSE_INVALID)
            return
        if kind == "ping" and len(message) == 1:
            self._send(connection_id, {"type": "pong"})
            return
        if not connection.room:
            if kind == "create":
                self._create(connection_id, message)
            elif kind == "join":
                self._join(connection_id, message)
            else:
                self._refuse(connection_id, "invalid_message", CLOSE_INVALID)
            return
        room = self._rooms.get(connection.room)
        member = room.members.get(connection.member_id) if room is not None else None
        if room is None or member is None:
            self._refuse(connection_id, "invalid_message", CLOSE_INVALID)
            return
        handler = _HANDLERS.get(kind)
        if handler is None:
            self._error(connection_id, "invalid_message")
            return
        handler(self, room, member, message)

    def tick(self) -> None:
        """Runs the deadlines: silent sockets, held members and their media."""
        now_ms = self.clock()
        for connection_id, connection in list(self._connections.items()):
            if now_ms - connection.heard_ms >= protocol.SOCKET_TIMEOUT_MS or (
                not connection.room and now_ms - connection.opened_ms >= JOIN_TIMEOUT_MS
            ):
                connection.socket.close(CLOSE_TIMEOUT)
                self.closed(connection_id)
        for room in list(self._rooms.values()):
            for member in list(room.members.values()):
                if not member.away:
                    continue
                waited = now_ms - member.away_since_ms
                if waited >= self.resume_grace_ms:
                    self._remove(room, member)
                elif member.media_held and waited >= self.media_hold_ms:
                    member.media_held = False
                    self._drop_media(room, member.id)

    # Joining ----------------------------------------------------------------------------------

    def _valid_hello(self, message: Message, required: list[str], optional: list[str]) -> bool:
        return (
            protocol.has_keys(message, ["type", "v", "name", "pub", *required], optional)
            and protocol.valid_name(message.get("name"))
            and protocol.safe_token(
                message.get("pub"), protocol.PUBLIC_KEY_LENGTH, protocol.PUBLIC_KEY_LENGTH
            )
        )

    def _create(self, connection_id: int, message: Message) -> None:
        if message.get("v") != protocol.VERSION:
            self._refuse(connection_id, "protocol_version")
            return
        if not self._valid_hello(message, [], []):
            self._refuse(connection_id, "invalid_join")
            return
        if len(self._rooms) >= self.max_rooms:
            self._refuse(connection_id, "server_full")
            return
        code = self.generate_code()
        while code in self._rooms:
            code = self.generate_code()
        room = Room(code)
        self._rooms[code] = room
        self._admit(connection_id, room, message)

    def _join(self, connection_id: int, message: Message) -> None:
        if message.get("v") != protocol.VERSION:
            self._refuse(connection_id, "protocol_version")
            return
        code = message.get("room")
        auth = message.get("auth")
        resume = message.get("resume")
        if (
            not self._valid_hello(message, ["room"], ["auth", "resume"])
            or not isinstance(code, str)
            or not protocol.valid_room(protocol.normalize_room(code))
            or ("auth" in message and not _valid_auth(auth))
            or (
                "resume" in message
                and not protocol.safe_token(
                    resume, protocol.RESUME_TOKEN_LENGTH, protocol.RESUME_TOKEN_LENGTH
                )
            )
        ):
            self._refuse(connection_id, "invalid_join")
            return
        room = self._rooms.get(protocol.normalize_room(code))
        if room is None:
            self._refuse(connection_id, "resume_expired" if resume else "room_not_found")
            return
        if resume:
            self._resume(connection_id, room, message)
            return
        refusal = self._check_password(room, auth)
        if refusal:
            self._refuse(connection_id, refusal)
            return
        if len(room.members) >= self.max_members:
            self._refuse(connection_id, "room_full")
            return
        self._admit(connection_id, room, message)

    def _check_password(self, room: Room, auth: object) -> str:
        """Why a join with `auth` may not enter `room`, or "" when it may."""
        if room.auth_digest is None:
            return ""
        if not isinstance(auth, str):
            return "password_required"
        now_ms = self.clock()
        wrong = room.wrong_passwords
        while wrong and now_ms - wrong[0] >= protocol.WRONG_PASSWORD_WINDOW_MS:
            wrong.popleft()
        if len(wrong) >= protocol.MAX_WRONG_PASSWORDS:
            return "try_later"
        if not hmac.compare_digest(_auth_digest(auth), room.auth_digest):
            wrong.append(now_ms)
            return "wrong_password"
        return ""

    def _admit(self, connection_id: int, room: Room, message: Message) -> None:
        connection = self._connections[connection_id]
        owner_before = room.owner()
        member = Member(
            room.next_id,
            str(message["name"]),
            str(message["pub"]),
            protocol.url_safe_nonce(),
            connection_id,
        )
        room.next_id += 1
        room.members[member.id] = member
        connection.room = room.code
        connection.member_id = member.id
        self._broadcast(room, {"type": "member_joined", "member": member.public()}, member.id)
        self._welcome(room, member)
        self._announce_room(room, owner_before, member.id)

    def _resume(self, connection_id: int, room: Room, message: Message) -> None:
        """Gives a dropped member its place back on a new socket."""
        token = str(message["resume"])
        member = next(
            (held for held in room.members.values() if hmac.compare_digest(held.resume, token)),
            None,
        )
        if member is None or member.public_key != message["pub"]:
            self._refuse(connection_id, "resume_expired")
            return
        owner_before = room.owner()
        old = self._connections.pop(member.connection_id, None)
        if old is not None:
            old.socket.close(CLOSE_REPLACED)
        connection = self._connections[connection_id]
        connection.room = room.code
        connection.member_id = member.id
        was_away = member.away
        member.connection_id = connection_id
        member.away_since_ms = -1
        member.media_held = False
        member.resume = protocol.url_safe_nonce()
        if was_away:
            self._broadcast(
                room, {"type": "member_away", "id": member.id, "away": False}, member.id
            )
        self._welcome(room, member, resumed=True)
        self._announce_room(room, owner_before, member.id)

    def _welcome(self, room: Room, member: Member, resumed: bool = False) -> None:
        self._send_member(
            room,
            member.id,
            {
                "type": "welcome",
                "v": protocol.VERSION,
                "room": room.code,
                "id": member.id,
                "resume": member.resume,
                "resumed": resumed,
                "owner": room.owner(),
                "locked": room.locked(),
                "members": [other.public() for other in room.members.values()],
                "streams": [
                    {"sharer": sharer, "kind": kind}
                    for sharer, kind in self.media.streams(room.code)
                ],
                "ice": self.ice_servers,
                "max_members": self.max_members,
            },
        )

    # Members' messages ------------------------------------------------------------------------

    def _set_password(self, room: Room, member: Member, message: Message) -> None:
        auth = message.get("auth")
        if not protocol.only_keys(message, ["type", "auth"]) or not (
            auth is None or _valid_auth(auth)
        ):
            self._error(member.connection_id, "invalid_message")
            return
        if member.id != room.owner():
            self._error(member.connection_id, "not_owner")
            return
        room.auth_digest = None if auth is None else _auth_digest(str(auth))
        room.wrong_passwords.clear()
        self._broadcast(room, self._room_message(room))

    def _key(self, room: Room, member: Member, message: Message) -> None:
        """A sealed box of room keys from one member to another: passed along unread."""
        to = message.get("to")
        if (
            not protocol.only_keys(message, ["type", "to", "box"])
            or not protocol.valid_integer(to, 1, protocol.MAX_MEMBER_ID)
            or not protocol.safe_token(message.get("box"), 1, protocol.MAX_KEY_BOX_LENGTH)
        ):
            self._error(member.connection_id, "invalid_message")
            return
        if int(to) != member.id and int(to) in room.members:  # type: ignore[arg-type]
            self._send_member(
                room,
                int(to),  # type: ignore[arg-type]
                {"type": "key", "from": member.id, "box": message["box"]},
            )

    def _key_request(self, room: Room, member: Member, message: Message) -> None:
        """A member that holds no keys asks the owner for them."""
        if not protocol.only_keys(message, ["type"]):
            self._error(member.connection_id, "invalid_message")
            return
        owner = room.owner()
        if owner and owner != member.id:
            self._send_member(room, owner, {"type": "key_request", "from": member.id})

    def _media_ticket(self, room: Room, member: Member, message: Message) -> None:
        """Answers with a relay ticket, or with the reason there is none."""
        sharer = message.get("sharer")
        kind = message.get("kind")
        role = message.get("role")
        if (
            not protocol.only_keys(message, ["type", "sharer", "kind", "role"])
            or not protocol.valid_integer(sharer, 1, protocol.MAX_MEMBER_ID)
            or not protocol.valid_stream_kind(kind)
            or role not in protocol.MEDIA_ROLES
            or (role == "share") != (sharer == member.id)
        ):
            self._error(member.connection_id, "invalid_media_ticket")
            return
        reply: Message = {"type": "media_ticket", "sharer": sharer, "kind": kind, "role": role}
        if role == "watch" and not self.media.sharing(room.code, int(sharer), str(kind)):  # type: ignore[arg-type]
            reply["reason"] = "idle"
        elif role == "watch" and self.media.spent():
            # The relay has sent its allowance for the day; direct links still work.
            reply["reason"] = "spent"
        else:
            ticket = self.media.issue_ticket(
                room.code, member.id, int(sharer), str(kind), str(role)
            )  # type: ignore[arg-type]
            if ticket:
                reply["ticket"] = ticket
            else:
                reply["reason"] = "capacity"
        self._send_member(room, member.id, reply)

    def _media_signal(self, room: Room, member: Member, message: Message) -> None:
        events = self.signals.events(
            room.code,
            lambda member_id: member_id in room.members,
            member.id,
            message,
            self.media.sharing,
        )
        for event in events:
            self._send_member(room, int(event["to"]), event["message"])

    def _leave(self, room: Room, member: Member, _message: Message) -> None:
        connection = self._connections.pop(member.connection_id, None)
        if connection is not None:
            connection.socket.close(1000)
        self._remove(room, member)

    # Membership -------------------------------------------------------------------------------

    def _hold(self, room: Room, member: Member) -> None:
        """Keeps a dropped member's place, and its relayed media for a while, for a resume."""
        owner_before = room.owner()
        member.connection_id = 0
        member.away_since_ms = self.clock()
        member.media_held = True
        self._broadcast(room, {"type": "member_away", "id": member.id, "away": True})
        self._announce_room(room, owner_before)

    def _remove(self, room: Room, member: Member) -> None:
        owner_before = room.owner()
        room.members.pop(member.id, None)
        self._drop_media(room, member.id)
        if not room.members:
            del self._rooms[room.code]
            self.media.close_room(room.code)
            self.signals.close_room(room.code)
            return
        self._broadcast(room, {"type": "member_left", "id": member.id})
        self._announce_room(room, owner_before)

    def _drop_media(self, room: Room, member_id: int) -> None:
        self.media.drop_member(room.code, member_id)
        self.signals.drop_member(room.code, member_id)

    def _on_stream(self, room_code: str, sharer: int, kind: str, sharing: bool) -> None:
        self.signals.reset_stream(room_code, sharer, kind)
        room = self._rooms.get(room_code)
        if room is not None:
            self._broadcast(room, {"type": "stream", "sharer": sharer, "kind": kind, "on": sharing})

    def _room_message(self, room: Room) -> Message:
        return {"type": "room", "owner": room.owner(), "locked": room.locked()}

    def _announce_room(self, room: Room, owner_before: int, skip: int = 0) -> None:
        """Tells the room its owner changed; `skip` just got it in a welcome."""
        if room.owner() != owner_before and owner_before != 0:
            self._broadcast(room, self._room_message(room), skip)

    # Plumbing ---------------------------------------------------------------------------------

    def _broadcast(self, room: Room, message: Message, skip: int = 0) -> None:
        for member in list(room.members.values()):
            if member.id != skip and not member.away:
                self._send(member.connection_id, message)

    def _send_member(self, room: Room, member_id: int, message: Message) -> None:
        member = room.members.get(member_id)
        if member is not None and not member.away:
            self._send(member.connection_id, message)

    def _send(self, connection_id: int, message: Message) -> None:
        connection = self._connections.get(connection_id)
        if connection is None:
            return
        encoded = protocol.encode(message)
        if not encoded or not connection.socket.put_text(encoded):
            # A socket that cannot take a message is gone; its member is held like any drop.
            connection.socket.close(CLOSE_INVALID)
            self.closed(connection_id)

    def _error(self, connection_id: int, reason: str) -> None:
        self._send(connection_id, {"type": "error", "reason": reason})

    def _refuse(self, connection_id: int, reason: str, code: int = CLOSE_REFUSED) -> None:
        """Says why and closes: for a socket that never joined, or one that misbehaves."""
        connection = self._connections.get(connection_id)
        if connection is None:
            return
        encoded = protocol.encode({"type": "error", "reason": reason, "fatal": True})
        connection.socket.put_text(encoded)
        connection.socket.close(code)
        self.closed(connection_id)


def _valid_auth(value: object) -> bool:
    return protocol.safe_token(value, protocol.AUTH_LENGTH, protocol.AUTH_LENGTH)


_HANDLERS: dict[str, Callable[[Rooms, Room, Member, Message], None]] = {
    "set_password": Rooms._set_password,
    "key": Rooms._key,
    "key_request": Rooms._key_request,
    "media_ticket": Rooms._media_ticket,
    "media_signal": Rooms._media_signal,
    "leave": Rooms._leave,
}
