"""Rooms: who is in each one, its optional password, and the signaling its members exchange.

Transport-free and clock-injected, like the media relay. The transport hands every signaling
WebSocket to ``open``, each of its messages to ``receive`` and its end to ``closed``; ``tick``
runs the deadlines.

A room is created by its first member and lives while it has members, and for EMPTY_ROOM_MS
after its last one goes, so people can come back to it (a reload, or everyone stepping out at
once): whoever joins it then finds its password as it was. An empty room holds nothing, so it
counts against no visitor's rooms, and a full server ends the one empty longest to make space
for a new room. Each member has an id
unique in its room, a display name and an ECDH public key the others use to hand it the room's
media keys (the server only passes those sealed boxes along). The owner sets the password and
hands out the keys: the member the last owner chose (``set_owner``) while it is present, else
the present member with the lowest id, usually the creator. A chosen owner whose socket dropped
owns the room again once it is back, and one that goes for good is forgotten.

The owner may also kick another present member (``kick``): it is told so and is out at once, with
nothing held for it. It may join again as anyone may: a password it does not know keeps it out.

Members also pass each other chat messages, sealed for the room, and cards, sealed for one
member, that say who each is across names and visits; the server opens neither. A room keeps
its last chat messages, still sealed, for CHAT_HELD_MS (at most CHAT_HELD_MESSAGES and
CHAT_HELD_BYTES of them), and sends them again, each marked `again`, to a member that resumes;
one that joins afresh is sent none.

Marks on shared screens (points and lines) pass the same way, sealed, in `mark` messages: to
everyone else present, or to one member. None is held for a resume, since the pages send each
other what they have (`web/js/marks-sync.js`). The welcome says `marks`, so a page offers marks
only where they are passed on.

A password never reaches the server. The browser derives a verifier from it and the room code
(PBKDF2, then HKDF), and the server keeps only that verifier's SHA-256, so a join proves it
knows the password without revealing it, and the same password also authenticates the members'
key exchange against the server itself (``web/js/room-keys.js``).

A member whose socket drops without a goodbye is held for RESUME_GRACE_MS: it stays in the
roster, marked away, and a join naming its resume token takes its place back with the same id.
Its relayed media plays on for MEDIA_HOLD_MS of that, so a short network cut costs nothing.

A page reloaded into its room is a new member, but the same person back: its join names the
place the page before it left (``replaces``, that place's resume token, which only the page
leaving keeps for the next one in its tab). A place still there, held or with a socket the
server has not yet seen die, goes at once, as if it had left, rather than lingering for the
grace; and the join, or one within RETURN_MS of that place going, is announced as ``back``, so
the others make no join sound for it.

Each member holds a ticket (``tickets.py``), which lets its page bring the room back after the
server restarts. It is worth something only with the room's change count, which goes up when
someone goes for good, and when the password or the chosen owner changes (``_outdate``): on the
disk first, then the others are told, then everyone present gets a new ticket. A count that
cannot be written, or whose visitor has no DISK allowance left, takes the room's entry off the
disk instead, until the server tries again, which it does at its own cost and once a room in
SAVE_RETRY_MS: nobody's spent allowance keeps others without tickets. So no outdated ticket is
ever worth anything after a restart. Without a folder for the counts there are no tickets, and
a restart ends every room.

For RECOVERY_MS after its start the server takes the tickets from before it (``_restore``). The
first opens the room again and the others join it, each with the number it had, and the room as
it is then wins over what a ticket says. A ticket counts only with the change count its room
had at the start, and brings back each place once: one that went since is not brought back.
When that time ends, every ticket from before it is outdated, and the rooms nobody came back to
are forgotten (``_end_recovery``).

A server that stops says so first (``stopping``), and from then on nobody leaves and nothing
changes: its sockets closing are no goodbyes, and the tickets everyone holds stay good.

Each connection belongs to a visitor (``visitors.py``), and what it does is counted against
that visitor's allowances (``limits.py``): a message costs its own bytes plus every byte the
server sends on because of it, so nobody can use the room's broadcasts to multiply what they
send; rooms created, joins that fail, changes of name or owner, kicks, and chat messages
(their bytes times everyone they are sent to) and marks (every copy) are counted too.
"""

from __future__ import annotations

import hashlib
import hmac
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

from . import protocol
from .limits import CHAT, DISK, FAILED_JOINS, MARKS, NEW_ROOMS, RENAMES, SIGNALING, Limits
from .media_relay import MediaRelay
from .media_signal import MediaSignals
from .peer_signal import PeerSignals
from .tickets import Store, Ticket, new_label
from .turn import Turn

Clock = Callable[[], int]
Message = dict[str, Any]

# Close codes the server sends on a signaling socket.
CLOSE_TIMEOUT: int = 4000  # Nothing heard for SOCKET_TIMEOUT_MS.
CLOSE_REFUSED: int = 4002  # A join or create the server refused.
CLOSE_INVALID: int = 4003  # A malformed message, or too many of them.
CLOSE_REPLACED: int = 4005  # The member resumed on a newer socket.
CLOSE_KICKED: int = 4006  # The owner kicked the member.
CLOSE_STOPPING: int = 1001

# Close codes that mean the member chose to go: its place is not held.
_GOODBYES = (protocol.LEAVE_CLOSE_CODE, 1001)
# A socket has this long to join or create a room.
JOIN_TIMEOUT_MS: int = 10_000
# Signaling sockets held beyond one per place in every room: people joining and resuming.
SPARE_SOCKETS: int = 64
# A join naming a place that went this long ago or less is the same person back (a reload into
# a room with a password, typed again); a room remembers at most RETURNS_KEPT places that went.
RETURN_MS: int = 60_000
RETURNS_KEPT: int = 32
# How often a change of the disk that failed, or that its visitor's allowance did not cover, is
# tried again.
SAVE_RETRY_MS: int = 5_000


class SignalSocket(Protocol):
    """What the rooms need from a connection."""

    def put_text(self, text: bytes) -> bool: ...

    def close(self, code: int = 1000) -> None: ...


@dataclass
class _Connection:
    socket: SignalSocket
    opened_ms: int
    heard_ms: int
    # Whose allowances this connection's messages are counted against.
    visitor: bytes = b""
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
    # The hello said this browser cannot decode AV1, or HEVC; a resume keeps what the join said.
    no_av1: bool = False
    no_hevc: bool = False
    # Whose allowance pays for what the server does as this member goes, away or not.
    visitor: bytes = b""

    @property
    def away(self) -> bool:
        return self.connection_id == 0

    def public(self) -> Message:
        entry: Message = {"id": self.id, "name": self.name, "pub": self.public_key}
        if self.away:
            entry["away"] = True
        if self.no_av1:
            entry["no_av1"] = True
        if self.no_hevc:
            entry["no_hevc"] = True
        return entry


@dataclass
class HeldChat:
    """A sealed chat message as it was passed on, kept for members that resume."""

    at_ms: int
    message: Message
    size: int


@dataclass
class Room:
    code: str
    # The visitor that created it, which may hold only so many rooms at once.
    creator: bytes = b""
    members: dict[int, Member] = field(default_factory=dict)
    next_id: int = 1
    # The member the owner made the owner, away or not, or 0 while nobody was chosen.
    chosen: int = 0
    # SHA-256 of the password's verifier, or None for an open room.
    auth_digest: bytes | None = None
    wrong_passwords: deque[int] = field(default_factory=deque)
    # When its last member went, or -1 while it has any.
    empty_since_ms: int = -1
    # Its last sealed chat messages, oldest first, for a member whose socket dropped.
    chat: deque[HeldChat] = field(default_factory=deque)
    chat_bytes: int = 0
    # The resume tokens of places that went lately, oldest first, with when (ms): a join naming
    # one within RETURN_MS is someone back.
    gone: dict[str, int] = field(default_factory=dict)
    # With tickets: the room's random name on the disk, its change count, and what stands for
    # its password in its tickets ("" for none).
    label: str = ""
    count: int = 0
    check: str = ""
    # Whether the disk has that count. Until it does, the room gives no tickets.
    saved: bool = False
    # When a count was last written, or tried to be.
    tried_ms: int = 0
    # Its entry went as the room emptied: whoever joins it next gives it a new label.
    retired: bool = False
    # A ticket opened it, in this start of the server.
    restored: bool = False

    def went(self, token: str, now_ms: int) -> None:
        """Notes a place that went, and lets go of those that went too long ago."""
        self.gone[token] = now_ms
        for old, when in list(self.gone.items()):
            if now_ms - when < RETURN_MS and len(self.gone) <= RETURNS_KEPT:
                break
            del self.gone[old]

    def returned(self, token: str, now_ms: int) -> bool:
        """Whether `token` names a place that went within RETURN_MS; each counts once."""
        for old, when in list(self.gone.items()):
            if hmac.compare_digest(old, token):
                del self.gone[old]
                return now_ms - when < RETURN_MS
        return False

    def hold_chat(self, now_ms: int, message: Message, size: int) -> None:
        """Keeps a message just passed on, and lets go of the oldest past the limits."""
        self.chat.append(HeldChat(now_ms, message, size))
        self.chat_bytes += size
        while self.chat and (
            len(self.chat) > protocol.CHAT_HELD_MESSAGES
            or self.chat_bytes > protocol.CHAT_HELD_BYTES
        ):
            self.forget_chat()
        self.age_chat(now_ms)

    def age_chat(self, now_ms: int) -> None:
        """Lets go of the messages held CHAT_HELD_MS or longer."""
        while self.chat and now_ms - self.chat[0].at_ms >= protocol.CHAT_HELD_MS:
            self.forget_chat()

    def forget_chat(self) -> None:
        self.chat_bytes -= self.chat.popleft().size

    def owner(self) -> int:
        """The chosen member while present, else the present member with the lowest id, else the
        lowest held one, else 0."""
        present = [member.id for member in self.members.values() if not member.away]
        if self.chosen in present:
            return self.chosen
        return min(present or self.members, default=0)

    def locked(self) -> bool:
        # A room a ticket brought back knows its password only by its check at first.
        return self.auth_digest is not None or bool(self.check)


def _auth_digest(auth: str) -> bytes:
    return hashlib.sha256(auth.encode("ascii")).digest()


class Rooms:
    def __init__(
        self,
        clock: Clock,
        ice_servers: list[dict[str, Any]] | None = None,
        max_rooms: int = protocol.DEFAULT_MAX_ROOMS,
        max_members: int = protocol.DEFAULT_MAX_MEMBERS,
        limits: Limits | None = None,
        turn: Turn | None = None,
        store: Store | None = None,
        wall: Callable[[], float] = time.time,
    ) -> None:
        """`wall` tells the time in Unix seconds."""
        self.clock = clock
        self.ice_servers = ice_servers or []
        self.turn = turn
        self.max_rooms = max_rooms
        self.max_members = max_members
        self.max_sockets = max_rooms * max_members + SPARE_SOCKETS
        self.limits = limits or Limits(clock)
        self.resume_grace_ms = protocol.RESUME_GRACE_MS
        self.empty_room_ms = protocol.EMPTY_ROOM_MS
        self.media_hold_ms = protocol.MEDIA_HOLD_MS
        self.media = MediaRelay(clock, self._on_stream, self.limits)
        self.signals = MediaSignals()
        self.peers = PeerSignals()
        self._rooms: dict[str, Room] = {}
        self._connections: dict[int, _Connection] = {}
        self._next_connection_id = 1
        self.store = store or Store(None)
        # None without a folder: the server then gives no tickets.
        self.signer = self.store.signer
        self.wall = wall
        # Tells this start of the server from any other.
        self.boot = protocol.url_safe_nonce()
        # When the server stops taking tickets from before it started.
        self._recovery_ends_ms = clock() + (protocol.RECOVERY_MS if self.signer else 0)
        self._tidied_ms = clock()
        # Until then: each room on the disk at the start, with its count then; by its label, the
        # places given since; and the wrong passwords sent for it before it was back.
        self._at_start = dict(self.store.counts)
        self._taken: dict[str, set[int]] = {}
        self._wrong: dict[str, deque[int]] = {}
        self._recovered = self.signer is None
        self._stopping = False
        # While a message is handled: the bytes sent because of it.
        self._sent: int | None = None
        self.generate_code: Callable[[], str] = protocol.generate_room_code

    # Introspection ----------------------------------------------------------------------------

    def room(self, code: str) -> Room | None:
        return self._rooms.get(code)

    def stats(self) -> dict[str, int]:
        return {
            "rooms": len(self._rooms),
            # Those a restart now would not end: their members hold tickets.
            "recoverable": sum(1 for room in self._rooms.values() if room.saved and room.members),
            # 1 while pages may still bring back rooms from before the start: a restart then
            # would interrupt them, though no room is open yet.
            "recovering": int(bool(self._at_start)),
            "members": sum(len(room.members) for room in self._rooms.values()),
            "signal_sockets": len(self._connections),
            "media_sockets": self.media.socket_count(),
            **self.media.stats(),
            **self.limits.stats(),
        }

    def full(self) -> bool:
        """Whether every signaling socket the server holds at once is taken."""
        return len(self._connections) >= self.max_sockets

    def needs_ticking(self) -> bool:
        return bool(
            self._connections
            or self._rooms
            or self.media.socket_count()
            or self.store.leftover
            or not self._recovered
        )

    def recovery_left_ms(self) -> int:
        """How much longer the server takes tickets from before it started."""
        return max(0, self._recovery_ends_ms - self.clock())

    def stopping(self) -> None:
        """Tells everyone in a room that the server stops. Call it before any socket closes:
        nobody who goes after this has left."""
        self._stopping = True
        for connection_id, connection in list(self._connections.items()):
            if connection.room:
                self._send(connection_id, {"type": "stopping"})

    def stop(self) -> None:
        for connection in self._connections.values():
            connection.socket.close(CLOSE_STOPPING)
        self._connections.clear()
        self._rooms.clear()
        self.media.stop()

    # Sockets ----------------------------------------------------------------------------------

    def open(self, socket: SignalSocket, visitor: bytes = b"") -> int:
        connection_id = self._next_connection_id
        self._next_connection_id += 1
        now_ms = self.clock()
        self._connections[connection_id] = _Connection(socket, now_ms, now_ms, visitor)
        return connection_id

    def refuse(self, connection_id: int, reason: str) -> None:
        """Turns away a socket the transport will not serve, saying why."""
        self._refuse(connection_id, reason)

    def closed(self, connection_id: int, code: int | None = None) -> None:
        """The transport saw the socket end; `code` is the close code the client sent, if any."""
        connection = self._connections.pop(connection_id, None)
        if connection is None or not connection.room or self._stopping:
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
        if connection is None or self._stopping:
            return
        if not self.limits.take(SIGNALING, connection.visitor, len(data)):
            self._refuse(connection_id, "rate", CLOSE_INVALID)
            return
        self._sent = 0
        try:
            self._receive(connection_id, connection, data)
        finally:
            sent, self._sent = self._sent, None
            self.limits.use(SIGNALING, connection.visitor, sent)

    def _receive(self, connection_id: int, connection: _Connection, data: bytes | str) -> None:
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
        """Runs the deadlines: silent sockets, held members and their media, held chat
        messages, empty rooms, the recovery time, and changes of the disk to try again."""
        if self._stopping:
            return
        self.limits.tick()
        now_ms = self.clock()
        for connection_id, connection in list(self._connections.items()):
            if now_ms - connection.heard_ms >= protocol.SOCKET_TIMEOUT_MS or (
                not connection.room and now_ms - connection.opened_ms >= JOIN_TIMEOUT_MS
            ):
                connection.socket.close(CLOSE_TIMEOUT)
                self.closed(connection_id)
        if self.store.leftover and now_ms - self._tidied_ms >= SAVE_RETRY_MS:
            self._tidied_ms = now_ms
            self.store.tidy()
        for room in list(self._rooms.values()):
            self._save_again(room, now_ms)
            if not room.members:
                # While pages may still be on their way back, the room waits for them.
                if (
                    now_ms - room.empty_since_ms >= self.empty_room_ms
                    and now_ms >= self._recovery_ends_ms
                ):
                    self._end(room)
                continue
            room.age_chat(now_ms)
            for member in list(room.members.values()):
                if not member.away:
                    continue
                waited = now_ms - member.away_since_ms
                if waited >= self.resume_grace_ms:
                    self._remove(room, member)
                elif member.media_held and waited >= self.media_hold_ms:
                    member.media_held = False
                    self._drop_media(room, member.id)
        if not self._recovered and now_ms >= self._recovery_ends_ms:
            self._end_recovery()

    # Joining ----------------------------------------------------------------------------------

    def _valid_hello(self, message: Message, required: list[str], optional: list[str]) -> bool:
        # `no_av1` and `no_hevc`, when there, say the browser cannot decode AV1 or HEVC, and each
        # is only ever `true`.
        return (
            protocol.has_keys(
                message,
                ["type", "v", "name", "pub", *required],
                [*optional, "no_av1", "no_hevc"],
            )
            and message.get("no_av1", True) is True
            and message.get("no_hevc", True) is True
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
        visitor = self._connections[connection_id].visitor
        most = self.limits.policy.rooms
        held = sum(1 for room in self._rooms.values() if room.creator == visitor and room.members)
        if 0 < most <= held:
            self.limits.refuse(NEW_ROOMS, visitor)
            self._refuse(connection_id, "slow_down")
            return
        if len(self._rooms) >= self.max_rooms and not self._end_an_empty_room():
            self._refuse(connection_id, "server_full")
            return
        if not self.limits.take(NEW_ROOMS, visitor):
            self._refuse(connection_id, "slow_down")
            return
        code = self.generate_code()
        while code in self._rooms:
            code = self.generate_code()
        room = Room(code, visitor)
        self._rooms[code] = room
        self._admit(connection_id, room, message)

    def _join(self, connection_id: int, message: Message) -> None:
        if message.get("v") != protocol.VERSION:
            self._refuse(connection_id, "protocol_version")
            return
        code = message.get("room")
        auth = message.get("auth")
        resume = message.get("resume")
        replaces = message.get("replaces")
        token = message.get("ticket", "")
        if (
            not self._valid_hello(message, ["room"], ["auth", "resume", "replaces", "ticket"])
            or not isinstance(code, str)
            or not protocol.valid_room(protocol.normalize_room(code))
            or ("auth" in message and not _valid_auth(auth))
            or any(
                name in message
                and not protocol.safe_token(
                    message[name], protocol.RESUME_TOKEN_LENGTH, protocol.RESUME_TOKEN_LENGTH
                )
                for name in ("resume", "replaces")
            )
            or ("resume" in message and ("replaces" in message or "ticket" in message))
            or not isinstance(token, str)
            or (token != "") != ("ticket" in message)
            or len(token) > protocol.MAX_TICKET_LENGTH
        ):
            self._refuse(connection_id, "invalid_join")
            return
        code = protocol.normalize_room(code)
        recovering = self.recovery_left_ms() > 0
        if token:
            ticket = self.signer.read(token) if self.signer else None
            if ticket is None or ticket.room != code:
                if self._may_fail(connection_id):
                    self._fail(connection_id, "bad_ticket")
                return
            if self._restore(connection_id, message, ticket):
                return
        # Guessing room codes or passwords is a string of failed joins. A genuine ticket is no
        # guess at a code, nor is a resume while everyone's place is gone with the old server.
        counted = not token and not (resume and recovering)
        if counted and not self._may_fail(connection_id):
            return
        room = self._rooms.get(code)
        if room is None:
            missing = "not_back_yet" if recovering else "room_not_found"
            self._fail(connection_id, "resume_expired" if resume else missing, counted)
            return
        if resume:
            self._resume(connection_id, room, message, counted)
            return
        if token and room.locked() and not self._may_fail(connection_id):
            return
        refusal = self._check_password(room, auth)
        if refusal:
            self._fail(connection_id, refusal, refusal == "wrong_password")
            return
        back = bool(replaces) and self._replace(room, str(replaces))
        if len(room.members) >= self.max_members:
            self._refuse(connection_id, "room_full")
            return
        self._admit(connection_id, room, message, back)

    def _may_fail(self, connection_id: int) -> bool:
        """Whether the visitor has a failed join left; refuses the socket when not."""
        visitor = self._connections[connection_id].visitor
        if self.limits.has(FAILED_JOINS, visitor):
            return True
        self.limits.refuse(FAILED_JOINS, visitor)
        self._refuse(connection_id, "slow_down")
        return False

    def _fail(self, connection_id: int, reason: str, counted: bool = True) -> None:
        """Refuses a join, as a failed one when `counted`."""
        if counted:
            self.limits.use(FAILED_JOINS, self._connections[connection_id].visitor, 1)
        self._refuse(connection_id, reason)

    def _restore(self, connection_id: int, message: Message, ticket: Ticket) -> bool:
        """Answers a join with a genuine ticket from before the server started. False when the
        ticket is worth nothing (any more), so that the join is one like any other."""
        label = ticket.label
        if not self.recovery_left_ms() or self._at_start.get(label) != ticket.count:
            return False
        room = self._rooms.get(ticket.room)
        if room is not None and room.label != label:
            return False
        # Another key is another page, as after a reload: it has to know the password, and it
        # takes a new number.
        same_page = ticket.key == message["pub"]
        taken = self._taken.setdefault(label, set())
        if ticket.member in taken:
            # The welcome may have been lost on the way: the same page has its place still.
            held = room.members.get(ticket.member) if room is not None else None
            if room is None or held is None or not same_page or held.public_key != ticket.key:
                return False
            self._take_back(connection_id, room, held, restored=True)
            return True
        check = ticket.check if room is None else room.check
        if check and not (same_page and check == ticket.check):
            if not self._may_fail(connection_id):
                return True
            auth = message.get("auth")
            if room is not None:
                refusal = self._check_password(room, auth)
            else:
                wrong = self._wrong.setdefault(label, deque())
                refusal = self._try_password(
                    wrong, auth, lambda digest: self._checks(label, digest, check)
                )
            if refusal:
                self._fail(connection_id, refusal, refusal == "wrong_password")
                return True
        if room is None:
            if len(self._rooms) >= self.max_rooms and not self._end_an_empty_room():
                self._refuse(connection_id, "server_full")
                return True
            room = Room(
                ticket.room,
                self._connections[connection_id].visitor,
                # After the number of anyone still on their way back: the time is, and a clock
                # that is behind must not give away the chosen owner's.
                next_id=max(int(self.wall()), ticket.chosen + 1),
                chosen=ticket.chosen,
                wrong_passwords=self._wrong.pop(label, deque()),
                label=label,
                count=ticket.count,
                check=ticket.check,
                saved=True,
                restored=True,
            )
            self._rooms[room.code] = room
        if "replaces" in message:
            self._replace(room, str(message["replaces"]))
        if len(room.members) >= self.max_members:
            self._refuse(connection_id, "room_full")
            return True
        taken.add(ticket.member)
        room.next_id = max(room.next_id, ticket.member + 1)
        number = ticket.member if same_page else 0
        self._admit(connection_id, room, message, back=True, number=number)
        return True

    def _checks(self, label: str, digest: bytes, check: str) -> bool:
        """Whether `check` stands for the password with `digest`."""
        return self.signer is not None and hmac.compare_digest(
            self.signer.check(label, digest), check
        )

    def _replace(self, room: Room, token: str) -> bool:
        """A join from the page after the one that held the place `token` names: that place
        goes now, whether held or on a socket not yet seen to die. True when the join is the
        same person back: that place was still here, or went within RETURN_MS."""
        old = next(
            (held for held in room.members.values() if hmac.compare_digest(held.resume, token)),
            None,
        )
        if old is None:
            return room.returned(token, self.clock())
        connection = self._connections.pop(old.connection_id, None)
        self._remove(room, old)
        if connection is not None:
            connection.socket.close(CLOSE_REPLACED)
        room.returned(old.resume, self.clock())
        return True

    def _check_password(self, room: Room, auth: object) -> str:
        """Why a join with `auth` may not enter `room`, or "" when it may."""
        if not room.locked():
            return ""
        return self._try_password(
            room.wrong_passwords, auth, lambda digest: self._is_password(room, digest)
        )

    def _is_password(self, room: Room, digest: bytes) -> bool:
        """Whether `digest` is that of the password `room` has."""
        if room.auth_digest is None and self._checks(room.label, digest, room.check):
            room.auth_digest = digest
        return room.auth_digest is not None and hmac.compare_digest(digest, room.auth_digest)

    def _try_password(self, wrong: deque[int], auth: object, right: Callable[[bytes], bool]) -> str:
        """Why `auth` is refused, or "" when its digest is `right`; `wrong` holds the times of
        the wrong ones lately."""
        if not isinstance(auth, str):
            return "password_required"
        now_ms = self.clock()
        while wrong and now_ms - wrong[0] >= protocol.WRONG_PASSWORD_WINDOW_MS:
            wrong.popleft()
        if len(wrong) >= protocol.MAX_WRONG_PASSWORDS:
            return "try_later"
        if not right(_auth_digest(auth)):
            wrong.append(now_ms)
            return "wrong_password"
        return ""

    def _admit(
        self,
        connection_id: int,
        room: Room,
        message: Message,
        back: bool = False,
        number: int = 0,
    ) -> None:
        """Lets someone in, under a new number unless `number` is the one a ticket restores."""
        connection = self._connections[connection_id]
        owner_before = room.owner()
        member = Member(
            number or room.next_id,
            str(message["name"]),
            str(message["pub"]),
            protocol.url_safe_nonce(),
            connection_id,
            no_av1="no_av1" in message,
            no_hevc="no_hevc" in message,
            visitor=connection.visitor,
        )
        if self.signer and (not room.label or room.retired):
            self._label(room, connection.visitor)
        if not number:
            room.next_id += 1
        if room.label in self._taken:
            self._taken[room.label].add(member.id)
        room.members[member.id] = member
        room.empty_since_ms = -1
        connection.room = room.code
        connection.member_id = member.id
        joined: Message = {"type": "member_joined", "member": member.public()}
        if back:
            joined["back"] = True
        self._broadcast(room, joined, member.id)
        self._welcome(room, member, restored=number > 0)
        self._announce_room(room, owner_before, member.id)

    def _resume(self, connection_id: int, room: Room, message: Message, counted: bool) -> None:
        """Gives a dropped member its place back on a new socket; a refusal is a failed join
        when `counted`."""
        token = str(message["resume"])
        member = next(
            (held for held in room.members.values() if hmac.compare_digest(held.resume, token)),
            None,
        )
        if member is None or member.public_key != message["pub"]:
            self._fail(connection_id, "resume_expired", counted)
            return
        self._take_back(connection_id, room, member)

    def _take_back(
        self, connection_id: int, room: Room, member: Member, restored: bool = False
    ) -> None:
        """Moves a place to a new socket of the same page, by its resume token or, `restored`,
        by its ticket."""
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
        member.visitor = connection.visitor
        member.resume = protocol.url_safe_nonce()
        if was_away:
            self._broadcast(
                room, {"type": "member_away", "id": member.id, "away": False}, member.id
            )
        self._welcome(room, member, resumed=not restored, restored=restored)
        # What the room said lately, whether or not the server had noticed this member was
        # gone: a socket can be dead well before that, and the page knows again what it had.
        room.age_chat(self.clock())
        for held in room.chat:
            self._send_member(room, member.id, {**held.message, "again": True})
        self._announce_room(room, owner_before, member.id)

    def _ice(self) -> list[dict[str, Any]]:
        """The servers a member's connections may use: STUN to find a direct route, and a
        fresh pass to the host's TURN server, if it runs one, for pairs that have none."""
        return [*self.ice_servers, self.turn.entry()] if self.turn else self.ice_servers

    def _welcome(
        self, room: Room, member: Member, resumed: bool = False, restored: bool = False
    ) -> None:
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
                # A ticket brought this place back from before the server restarted.
                "restored": restored,
                "owner": room.owner(),
                "locked": room.locked(),
                "members": [other.public() for other in room.members.values()],
                "streams": [
                    {"sharer": sharer, "kind": kind}
                    for sharer, kind in self.media.streams(room.code)
                ],
                "ice": self._ice(),
                "max_members": self.max_members,
                # This server takes a join's `replaces`: the page keeps its token for a reload.
                "replaces": True,
                # It takes `set_owner` too: the page offers the owner to hand the room on.
                "set_owner": True,
                # And `kick`: the page offers the owner to kick someone.
                "kick": True,
                # It passes `mark` messages on: the page offers marks on screens.
                "marks": True,
                # It takes the longer chat boxes a pasted picture needs.
                "pictures": True,
                # A page that lost the server knows by this that it restarted.
                "boot": self.boot,
                "recovery": self.recovery_left_ms(),
                **self._ticket(room, member),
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
        digest = None if auth is None else _auth_digest(str(auth))
        if digest is not None and room.locked():
            changed = not self._is_password(room, digest)
        else:
            changed = digest is not None or room.locked()
        room.auth_digest = digest
        room.wrong_passwords.clear()
        if changed:
            self._set_check(room)
            self._outdate(room, member.visitor)
        self._broadcast(room, self._room_message(room))
        if changed:
            self._send_tickets(room)

    def _set_owner(self, room: Room, member: Member, message: Message) -> None:
        """The owner makes another present member the owner; everyone, the two of them too, is
        told that the room was `given`, which no other change of owner says. One that cannot be
        is answered with why (`protocol.OWNER_ERRORS`)."""
        to = message.get("to")
        if not protocol.only_keys(message, ["type", "to"]) or not protocol.valid_integer(
            to, 1, protocol.MAX_MEMBER_ID
        ):
            self._error(member.connection_id, "invalid_message")
            return
        if member.id != room.owner():
            self._error(member.connection_id, "not_owner")
            return
        chosen = room.members.get(int(to))  # type: ignore[arg-type]
        if chosen is member:
            return
        if chosen is None or chosen.away:
            self._error(member.connection_id, "owner_away")
            return
        connection = self._connections.get(member.connection_id)
        if connection is None or not self.limits.take(RENAMES, connection.visitor):
            self._error(member.connection_id, "owner_too_often")
            return
        room.chosen = chosen.id
        self._outdate(room, member.visitor)
        self._broadcast(room, {**self._room_message(room), "given": True})
        self._send_tickets(room)

    def _kick(self, room: Room, member: Member, message: Message) -> None:
        """The owner kicks another present member: it is told why its socket closes, so its page
        does not come back by itself, and the others are told who kicked it. Someone who is
        already gone needs no kicking; anyone else who cannot be is answered with why
        (`protocol.KICK_ERRORS`)."""
        to = message.get("to")
        if not protocol.only_keys(message, ["type", "to"]) or not protocol.valid_integer(
            to, 1, protocol.MAX_MEMBER_ID
        ):
            self._error(member.connection_id, "invalid_message")
            return
        if member.id != room.owner():
            self._error(member.connection_id, "not_owner")
            return
        kicked = room.members.get(int(to))  # type: ignore[arg-type]
        if kicked is None or kicked is member:
            return
        target = self._connections.get(kicked.connection_id)
        if target is None:
            self._error(member.connection_id, "kick_away")
            return
        connection = self._connections.get(member.connection_id)
        if connection is None or not self.limits.take(RENAMES, connection.visitor):
            self._error(member.connection_id, "kick_too_often")
            return
        self._outdate(room, member.visitor)
        self._send(kicked.connection_id, self._fatal(protocol.KICKED))
        if self._connections.pop(kicked.connection_id, None) is not None:
            target.socket.close(CLOSE_KICKED)
        self._remove(room, kicked, by=member.id)

    def _rename(self, room: Room, member: Member, message: Message) -> None:
        """A member takes another display name; everyone, the member too, is told. A name
        that is not taken is answered with why (`protocol.RENAME_ERRORS`), so the page can say
        so and keep the old one."""
        name = message.get("name")
        if not protocol.only_keys(message, ["type", "name"]) or not isinstance(name, str):
            self._error(member.connection_id, "invalid_message")
            return
        if not protocol.valid_name(name):
            self._error(member.connection_id, "invalid_name")
            return
        if name == member.name:
            return
        connection = self._connections.get(member.connection_id)
        if connection is None or not self.limits.take(RENAMES, connection.visitor):
            self._error(member.connection_id, "too_many_renames")
            return
        member.name = name
        self._broadcast(room, {"type": "member_renamed", "id": member.id, "name": member.name})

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

    def _chat(self, room: Room, member: Member, message: Message) -> None:
        """A sealed message for the room: passed along unread to everyone present, its sender
        too, so every page shows the same order, and held a while for those that resume."""
        box = message.get("box")
        if not protocol.only_keys(message, ["type", "box"]) or not protocol.safe_token(
            box, 1, protocol.MAX_CHAT_BOX_LENGTH
        ):
            self._error(member.connection_id, "invalid_message")
            return
        passed: Message = {"type": "chat", "from": member.id, "box": box}
        size = len(protocol.encode(passed))
        present = sum(1 for other in room.members.values() if not other.away)
        connection = self._connections.get(member.connection_id)
        if connection is None or not self.limits.take(CHAT, connection.visitor, size * present):
            self._error(member.connection_id, "chat_too_fast")
            return
        room.hold_chat(self.clock(), passed, size)
        self._broadcast(room, passed)

    def _card(self, room: Room, member: Member, message: Message) -> None:
        """A sealed card from one member to another, saying who it is: passed along unread."""
        to = message.get("to")
        if (
            not protocol.only_keys(message, ["type", "to", "box"])
            or not protocol.valid_integer(to, 1, protocol.MAX_MEMBER_ID)
            or not protocol.safe_token(message.get("box"), 1, protocol.MAX_CARD_BOX_LENGTH)
        ):
            self._error(member.connection_id, "invalid_message")
            return
        if int(to) != member.id and int(to) in room.members:  # type: ignore[arg-type]
            self._send_member(
                room,
                int(to),  # type: ignore[arg-type]
                {"type": "card", "from": member.id, "box": message["box"]},
            )

    def _mark(self, room: Room, member: Member, message: Message) -> None:
        """A sealed mark on a shared screen, passed along unread to everyone else present, or
        to the one member `to` names. A `to` that is the sender, nobody, or someone away gets
        nothing, without a word, as for a card. None is held for a resume."""
        box = message.get("box")
        to = message.get("to")
        if (
            not protocol.has_keys(message, ["type", "box"], ["to"])
            or not protocol.safe_token(box, 1, protocol.MAX_MARK_BOX_LENGTH)
            or ("to" in message and not protocol.valid_integer(to, 1, protocol.MAX_MEMBER_ID))
        ):
            self._error(member.connection_id, "invalid_message")
            return
        targets = [
            other
            for other in room.members.values()
            if other.id != member.id
            and not other.away
            and ("to" not in message or other.id == int(to))  # type: ignore[arg-type]
        ]
        passed: Message = {"type": "mark", "from": member.id, "box": box}
        cost = len(protocol.encode(message)) + len(protocol.encode(passed)) * len(targets)
        connection = self._connections.get(member.connection_id)
        if connection is None or not self.limits.take(MARKS, connection.visitor, cost):
            self._error(member.connection_id, "marks_too_fast")
            return
        for other in targets:
            self._send(other.connection_id, passed)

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
        connection = self._connections.get(member.connection_id)
        visitor = connection.visitor if connection is not None else b""
        if role == "watch" and not self.media.sharing(room.code, int(sharer), str(kind)):  # type: ignore[arg-type]
            reply["reason"] = "idle"
        elif role == "watch" and not self.limits.relay_open(visitor):
            # This visitor's relay allowance is used up; direct links still work.
            reply["reason"] = "capacity"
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
            self.clock(),
        )
        for event in events:
            self._send_member(room, int(event["to"]), event["message"])

    def _peer_signal(self, room: Room, member: Member, message: Message) -> None:
        events = self.peers.events(
            room.code, lambda member_id: member_id in room.members, member.id, message, self.clock()
        )
        for event in events:
            self._send_member(room, int(event["to"]), event["message"])

    def _leave(self, room: Room, member: Member, _message: Message) -> None:
        connection = self._connections.pop(member.connection_id, None)
        self._remove(room, member)
        if connection is not None:
            connection.socket.close(1000)

    # Membership -------------------------------------------------------------------------------

    def _hold(self, room: Room, member: Member) -> None:
        """Keeps a dropped member's place, and its relayed media for a while, for a resume."""
        owner_before = room.owner()
        member.connection_id = 0
        member.away_since_ms = self.clock()
        member.media_held = True
        self._broadcast(room, {"type": "member_away", "id": member.id, "away": True})
        self._announce_room(room, owner_before)

    def _remove(self, room: Room, member: Member, by: int = 0) -> None:
        """Ends a member's place for good. `by` is the owner that kicked it, or 0 where it left
        or was away too long."""
        owner_before = room.owner()
        room.members.pop(member.id, None)
        if room.chosen == member.id:
            room.chosen = 0
        room.went(member.resume, self.clock())
        # The disk first: a stream that ends, or a socket that closes, says it too.
        if not room.members and not self.recovery_left_ms():
            # Its entry goes, but not while pages may still be on their way back with tickets.
            self._retire(room)
        elif not by:
            # A kick has done this already, before the one kicked was told.
            self._outdate(room, member.visitor)
        self._drop_media(room, member.id)
        if not room.members:
            # Kept for a while for its people to come back to; nothing in it to relay.
            room.empty_since_ms = self.clock()
            room.chat.clear()
            room.chat_bytes = 0
            self.media.close_room(room.code)
            self.signals.close_room(room.code)
            self.peers.close_room(room.code)
            return
        left: Message = {"type": "member_left", "id": member.id}
        if by:
            left |= {"kicked": True, "by": by}
        self._broadcast(room, left)
        self._announce_room(room, owner_before)
        self._send_tickets(room)

    def _end_an_empty_room(self) -> bool:
        """Ends the room that has been empty longest, if any is, to make space for another."""
        empty = [room for room in self._rooms.values() if not room.members]
        if not empty:
            return False
        self._end(min(empty, key=lambda room: room.empty_since_ms))
        return True

    def _end(self, room: Room) -> None:
        del self._rooms[room.code]
        # No ticket opens it again.
        self._at_start.pop(room.label, None)
        self._retire(room)

    # Tickets ----------------------------------------------------------------------------------

    def _label(self, room: Room, visitor: bytes) -> None:
        """Gives a room its first entry on the disk, or a new one, with a label that no ticket
        from before has. While the server knows the password only by its check, the label it
        was made with has to stay, and the higher count outdates those tickets."""
        room.retired = False
        room.saved = False
        if room.auth_digest is not None or not room.check:
            room.label = new_label()
            room.count = 0
            self._set_check(room)
        self._outdate(room, visitor)

    def _set_check(self, room: Room) -> None:
        room.check = (
            self.signer.check(room.label, room.auth_digest)
            if self.signer and room.auth_digest is not None
            else ""
        )

    def _end_recovery(self) -> None:
        """Ends the time in which rooms come back: each that did gets new tickets, and the
        entries of the others go, so that no ticket from before the start works after it."""
        self._recovered = True
        for room in list(self._rooms.values()):
            self._at_start.pop(room.label, None)
            if room.restored and not room.retired:
                if room.chosen not in room.members:
                    room.chosen = 0
                self._outdate(room)
                self._send_tickets(room)
        for label in self._at_start:
            self.store.drop(label)
        self._at_start.clear()
        self._taken.clear()
        self._wrong.clear()

    def _outdate(self, room: Room, visitor: bytes | None = None) -> None:
        """Raises the change count, which outdates every ticket given so far. It is on the disk
        when this returns, so call it before anyone is told of the change, and `_send_tickets`
        after. `visitor` is whose allowance pays; the server's own changes cost nobody."""
        if not self.signer:
            return
        room.count += 1
        if visitor is None or self.limits.take(DISK, visitor):
            room.tried_ms = self.clock()
            room.saved = self.store.write(room.label, room.count)
        elif room.saved:
            # Once for each write, so this costs the disk no more than the allowance does.
            room.saved = False
            self.store.drop(room.label)

    def _save_again(self, room: Room, now_ms: int) -> None:
        """Tries again to write a count that is not on the disk, and gives out its tickets. The
        server pays, at most once in SAVE_RETRY_MS: whoever caused the change may have nothing
        left, and the others need their tickets all the same."""
        if not self.signer or room.saved or room.retired or now_ms - room.tried_ms < SAVE_RETRY_MS:
            return
        room.tried_ms = now_ms
        room.saved = self.store.write(room.label, room.count)
        self._send_tickets(room)

    def _retire(self, room: Room) -> None:
        """Takes a room nobody is in off the disk."""
        if room.saved:
            self.store.drop(room.label)
        room.saved = False
        room.retired = True

    def _ticket(self, room: Room, member: Member) -> Message:
        """The member's ticket for a message to it, or nothing while there is none to give."""
        if not self.signer or not room.saved:
            return {}
        ticket = Ticket(
            room.code,
            room.label,
            room.count,
            member.id,
            room.chosen,
            member.public_key,
            room.check,
        )
        return {"ticket": self.signer.sign(ticket)}

    def _send_tickets(self, room: Room) -> None:
        """Gives everyone present a ticket with the count as it is now."""
        for member in list(room.members.values()):
            ticket = self._ticket(room, member)
            if ticket and not member.away:
                self._send(member.connection_id, {"type": "ticket", **ticket})

    def _drop_media(self, room: Room, member_id: int) -> None:
        self.media.drop_member(room.code, member_id)
        self.signals.drop_member(room.code, member_id)
        self.peers.drop_member(room.code, member_id)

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
        elif self._sent is not None:
            self._sent += len(encoded)

    def _error(self, connection_id: int, reason: str) -> None:
        self._send(connection_id, {"type": "error", "reason": reason})

    def _refuse(self, connection_id: int, reason: str, code: int = CLOSE_REFUSED) -> None:
        """Says why and closes: for a socket that never joined, or one that misbehaves."""
        connection = self._connections.get(connection_id)
        if connection is None:
            return
        connection.socket.put_text(protocol.encode(self._fatal(reason)))
        connection.socket.close(code)
        self.closed(connection_id)

    def _fatal(self, reason: str) -> Message:
        return {"type": "error", "reason": reason, "fatal": True, "boot": self.boot}


def _valid_auth(value: object) -> bool:
    return protocol.safe_token(value, protocol.AUTH_LENGTH, protocol.AUTH_LENGTH)


_HANDLERS: dict[str, Callable[[Rooms, Room, Member, Message], None]] = {
    "set_password": Rooms._set_password,
    "set_owner": Rooms._set_owner,
    "kick": Rooms._kick,
    "rename": Rooms._rename,
    "key": Rooms._key,
    "key_request": Rooms._key_request,
    "chat": Rooms._chat,
    "card": Rooms._card,
    "mark": Rooms._mark,
    "media_ticket": Rooms._media_ticket,
    "media_signal": Rooms._media_signal,
    "peer_signal": Rooms._peer_signal,
    "leave": Rooms._leave,
}
