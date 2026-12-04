"""The media relay: forwards one member's encoded stream to the room members watching it.

Ported from the game's coordinator (``server/coordinator/media_relay.py`` in Untitled Friends
Game). There a room had a few fixed venues with one sharer each; here every member may share a
screen and a mic at once, so a stream is named by its sharer and kind instead of a venue.

Transport-free and clock-injected. The transport hands it each WebSocket whose request path is
``protocol.MEDIA_PATH``, and ``process()`` runs in the server's step.

A connection's first message is a ticket the server issued over signaling. Tickets are single
use, expire after TICKET_TTL_MS and name the room, member, stream and role they admit. A member
holds at most one socket per stream and role; redeeming a newer ticket closes the older socket.

Every relay message starts ``[u8 WIRE_VERSION][u8 kind][u8 flags]``. A sharer sends
KIND_CONFIG (its decoder configuration, one message) and KIND_VIDEO/KIND_AUDIO (an encoded
chunk, split over messages of at most MAX_MESSAGE_BYTES: FLAG_START marks a chunk's first
message, FLAG_END its last, and FLAG_KEY on the first a video keyframe). The relay forwards
them verbatim and reads nothing past the header: since wire version 2 their bodies are sealed
end to end (AES-256-GCM under keys the room's members exchange among themselves), so the relay
could not read them anyway, and a version 1 message is refused. It sends KIND_ACCEPTED, whose
fourth byte holds CAP_* bits, once a ticket is redeemed, and KIND_VIEWERS (u16 LE viewers, then
u16 LE of them wanting the full layer) to a sharer whenever its audience changes.

Video comes in two layers: the world layer every viewer starts on, and a full layer
(FLAG_FULL on its KIND_CONFIG and KIND_VIDEO messages) a sharer sends while anyone wants it.
A viewer's only message is KIND_LAYER, ``[2][5][0][u8 layer]``, choosing LAYER_WORLD or
LAYER_FULL; it moves at the next chunk once that layer's cache holds a keyframe, getting the
layer's configuration and cached video. Audio belongs to no layer and reaches every viewer.
Once no viewer wants the full layer its cache is dropped, so the next request waits for the
sharer's next full keyframe instead of starting from stale pictures.

A viewer joining late gets the configuration and every message since the last keyframe
(CACHE_BYTES at most, else it waits for the next keyframe). A viewer more than
VIEWER_DROP_BYTES behind skips video chunks until a keyframe it can take; audio is never
skipped, and a viewer that cannot take it is closed.

Relayed data is the one cost of hosting that grows with use, so the relay can be held back:
without `full_layer` it offers no CAP_LAYERS and every viewer stays on the world layer, and
with `daily_bytes` it stops serving viewers (CLOSE_SPENT, and no watch tickets) once it has
sent that much in one UTC day. The count lives in memory, so a restart starts it again.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Protocol

from . import protocol

WIRE_VERSION: int = 2
KIND_ACCEPTED: int = 0
KIND_CONFIG: int = 1
KIND_VIDEO: int = 2
KIND_AUDIO: int = 3
KIND_VIEWERS: int = 4
KIND_LAYER: int = 5
# Kinds 6-13 (the media tree's reports, beats, leave and hold notices, and the sync timecodes)
# travel only on direct viewer data channels; the relay refuses them like any other unknown
# kind.
FLAG_KEY: int = 1
FLAG_START: int = 2
FLAG_END: int = 4
FLAG_FULL: int = 8
FLAG_WHOLE: int = FLAG_START | FLAG_END
LAYER_WORLD: int = 0
LAYER_FULL: int = 1
# KIND_ACCEPTED's capabilities: this relay forwards the full layer.
CAP_LAYERS: int = 1
HEADER_BYTES: int = 3
MAX_MESSAGE_BYTES: int = 65536
TICKET_TTL_MS: int = 10_000
# How long a connection has to present its ticket.
REDEEM_TIMEOUT_MS: int = 5_000
CACHE_BYTES: int = 1 << 20
VIEWER_DROP_BYTES: int = 512 << 10
# A relay socket's unsent bytes and messages; a send past either closes it.
SOCKET_BUFFER_BYTES: int = 2 << 20
MAX_QUEUED_FRAMES: int = 4096
MAX_PACKETS_PER_SOCKET_PER_STEP: int = 64
# A 1440p60 share (MediaQuality's top rung) uploads about 10.8 Mbit/s: its full layer's 9.4,
# the world layer's 1.2 and sound; the rest is room for keyframes over plan.
SHARE_BYTES_PER_SECOND: int = 16_000_000 // 8
SHARE_BURST_BYTES: int = 2 << 20
MAX_SHARE_MESSAGES_PER_SECOND: int = 512
MAX_LAYER_REQUESTS_PER_SECOND: int = 8
# Relay sockets and unredeemed tickets the relay holds at most, unless configured otherwise.
DEFAULT_MAX_SOCKETS: int = 2048
DEFAULT_MAX_TICKETS: int = 4096

# Close codes, sent to the client whose socket the relay closes.
CLOSE_TICKET: int = 4101  # No valid, unexpired ticket in time.
CLOSE_BUSY: int = 4102  # Reserved: the game's "another member shares at the venue".
CLOSE_RATE: int = 4103  # A sharer over its byte or message rate.
CLOSE_INVALID: int = 4104  # A malformed message, or a viewer sending after its ticket.
CLOSE_REPLACED: int = 4105  # The member redeemed a newer ticket for the same role.
CLOSE_ENDED: int = 4106  # The sharer stopped, or there was none to watch.
CLOSE_GONE: int = 4107  # The member left, or the room stopped allowing media.
CLOSE_CAPACITY: int = 4108  # Every relay socket is taken.
CLOSE_OVERFLOW: int = 4109  # A viewer too far behind to take even audio.
CLOSE_SPENT: int = 4110  # The relay has sent its allowance for the day.
CLOSE_STOPPING: int = 1001

STATE_OPEN: int = 1


def _today() -> int:
    """The UTC day, counted from 1970."""
    return int(time.time() // 86_400)


# Called with (room, sharer member id, kind, sharing) when a stream starts or ends.
Sharer = Callable[[str, int, str, bool], None]


class RelaySocket(Protocol):
    """What the relay needs from a connection."""

    def poll(self) -> None: ...

    def ready_state(self) -> int: ...

    def available_packet_count(self) -> int: ...

    def get_packet(self) -> bytes: ...

    def put_packet(self, data: bytes) -> bool: ...

    def pending_bytes(self) -> int:
        """Bytes sent but not yet handed to the network."""
        ...

    def close(self, code: int = 1000) -> None: ...


@dataclass(frozen=True)
class Ticket:
    room: str
    member_id: int
    # The stream it admits to: the member sharing it and its kind. A share ticket's sharer is
    # its own member.
    sharer: int
    kind: str
    role: str
    expires_ms: int

    @property
    def stream(self) -> tuple[str, int, str]:
        return (self.room, self.sharer, self.kind)


@dataclass
class _Client:
    socket: RelaySocket
    started_ms: int
    ticket: Ticket | None = None
    # A viewer's forwarding state: whether it needs a keyframe, whether it is skipping the
    # current video chunk, how much of its backlog is the late-join burst, and the video layer
    # it gets and the one it asked for.
    waiting_key: bool = True
    skipping: bool = True
    join_burst: int = 0
    layer: int = LAYER_WORLD
    want: int = LAYER_WORLD
    # A sharer's byte bucket, and its or a viewer's message window.
    tokens: float = float(SHARE_BURST_BYTES)
    refill_ms: int = 0
    window_ms: int = 0
    message_count: int = 0


@dataclass
class _Layer:
    config: bytes = b""
    cache: list[bytes] = field(default_factory=list)
    cache_bytes: int = 0
    keyed: bool = False  # The cache starts at a keyframe.


def _layers() -> list[_Layer]:
    return [_Layer(), _Layer()]


@dataclass
class _Channel:
    sharer: int
    viewers: list[int] = field(default_factory=list)
    # By layer; only the world layer's cache holds audio.
    layers: list[_Layer] = field(default_factory=_layers)
    in_chunk: bool = False  # Between a video chunk's first and last message.
    chunk_layer: int = LAYER_WORLD


def _header(packet: bytes) -> tuple[int, int] | None:
    """The kind and flags of a sharer's message, or None when it is malformed."""
    if len(packet) < HEADER_BYTES or len(packet) > MAX_MESSAGE_BYTES:
        return None
    version, kind, flags = packet[0], packet[1], packet[2]
    if version != WIRE_VERSION or kind not in (KIND_CONFIG, KIND_VIDEO, KIND_AUDIO):
        return None
    if flags & ~(FLAG_KEY | FLAG_WHOLE | FLAG_FULL) or (
        kind != KIND_VIDEO and flags & FLAG_WHOLE != FLAG_WHOLE
    ):
        return None
    if kind == KIND_AUDIO and flags & FLAG_FULL:
        return None
    return kind, flags


def _layer_of(flags: int) -> int:
    return LAYER_FULL if flags & FLAG_FULL else LAYER_WORLD


class MediaRelay:
    def __init__(
        self,
        clock: Callable[[], int],
        on_sharer: Sharer | None = None,
        today: Callable[[], int] = _today,
    ) -> None:
        self.clock = clock
        self.on_sharer: Sharer = on_sharer or (lambda _room, _sharer, _kind, _sharing: None)
        self.today = today
        self._max_sockets = DEFAULT_MAX_SOCKETS
        self._max_tickets = DEFAULT_MAX_TICKETS
        # What holds the relay's data back: whether it forwards the full layer, the bytes it
        # may send in one day (0 for no limit), and the day being counted with its bytes.
        self._full_layer = True
        self._daily_bytes = 0
        self._day = today()
        self._day_bytes = 0
        self._clients: dict[int, _Client] = {}
        self._next_client_id = 1
        self._tickets: dict[str, Ticket] = {}
        self._channels: dict[tuple[str, int, str], _Channel] = {}
        self._bytes_received = 0
        self._bytes_sent = 0

    def configure(self, max_sockets: int, max_tickets: int) -> None:
        self._max_sockets = max_sockets
        self._max_tickets = max_tickets

    def limit(self, full_layer: bool, daily_bytes: int) -> None:
        """Holds the relay's data back: no full layer, and at most `daily_bytes` sent in a UTC
        day (0 for no limit)."""
        self._full_layer = full_layer
        self._daily_bytes = max(0, daily_bytes)

    def spent(self) -> bool:
        """Whether the relay has sent its allowance for today."""
        day = self.today()
        if day != self._day:
            self._day, self._day_bytes = day, 0
        return 0 < self._daily_bytes <= self._day_bytes

    def stop(self) -> None:
        for client in self._clients.values():
            client.socket.close(CLOSE_STOPPING)
        self._clients.clear()
        self._tickets.clear()
        self._channels.clear()

    def stats(self) -> dict[str, int]:
        spent = self.spent()
        return {
            "media_bytes_received": self._bytes_received,
            "media_bytes_sent": self._bytes_sent,
            "media_bytes_sent_today": self._day_bytes,
            "media_daily_bytes": self._daily_bytes,
            "media_spent": int(spent),
        }

    # Tickets and streams -----------------------------------------------------------------------

    def issue_ticket(self, room: str, member_id: int, sharer: int, kind: str, role: str) -> str:
        """A ticket admitting `member_id` to `sharer`'s `kind` stream as `role`, replacing any
        unredeemed one for the same member, stream and role; "" when the table is full."""
        self._expire_tickets()
        wanted = (room, member_id, sharer, kind, role)
        for token, ticket in list(self._tickets.items()):
            held = (ticket.room, ticket.member_id, ticket.sharer, ticket.kind, ticket.role)
            if held == wanted:
                del self._tickets[token]
        if len(self._tickets) >= self._max_tickets:
            return ""
        token = protocol.url_safe_nonce()
        expires_ms = self.clock() + TICKET_TTL_MS
        self._tickets[token] = Ticket(room, member_id, sharer, kind, role, expires_ms)
        return token

    def sharing(self, room: str, sharer: int, kind: str) -> bool:
        """Whether `sharer` shares its `kind` stream in `room` now."""
        return (room, sharer, kind) in self._channels

    def streams(self, room: str) -> list[tuple[int, str]]:
        """Each stream shared in `room` as (sharer, kind), by sharer then STREAM_KINDS order."""
        found = [(sharer, kind) for code, sharer, kind in self._channels if code == room]
        return sorted(found, key=lambda entry: (entry[0], protocol.STREAM_KINDS.index(entry[1])))

    def has_room(self, room: str) -> bool:
        return any(ticket.room == room for ticket in self._tickets.values()) or any(
            client.ticket is not None and client.ticket.room == room
            for client in self._clients.values()
        )

    def drop_member(self, room: str, member_id: int) -> None:
        """Ends everything a member who left `room` holds: tickets and sockets."""
        self._drop(lambda ticket: ticket.room == room and ticket.member_id == member_id)

    def close_room(self, room: str) -> None:
        """Ends every ticket, share and viewer in `room`."""
        self._drop(lambda ticket: ticket.room == room)

    def _drop(self, matches: Callable[[Ticket], bool]) -> None:
        for token, ticket in list(self._tickets.items()):
            if matches(ticket):
                del self._tickets[token]
        for client_id, client in list(self._clients.items()):
            if client.ticket is not None and matches(client.ticket):
                self._close(client_id, CLOSE_GONE)

    def _expire_tickets(self) -> None:
        now_ms = self.clock()
        for token, ticket in list(self._tickets.items()):
            if ticket.expires_ms <= now_ms:
                del self._tickets[token]

    # Sockets ----------------------------------------------------------------------------------

    def accept(self, socket: RelaySocket) -> int:
        """Admits a connection, or returns 0 when the caller must close it."""
        if len(self._clients) >= self._max_sockets:
            return 0
        client_id = self._next_client_id
        self._next_client_id += 1
        self._clients[client_id] = _Client(socket, self.clock())
        return client_id

    def socket_count(self) -> int:
        return len(self._clients)

    def has_pending_packets(self) -> bool:
        return any(client.socket.available_packet_count() > 0 for client in self._clients.values())

    def process(self) -> None:
        self._expire_tickets()
        if self.spent():
            # The day's allowance is gone: viewers go, and their sharers stop uploading.
            for client_id, client in list(self._clients.items()):
                if client.ticket is not None and client.ticket.role != "share":
                    self._close(client_id, CLOSE_SPENT)
        now_ms = self.clock()
        for client_id in list(self._clients):
            client = self._clients.get(client_id)
            if client is None:
                continue
            client.socket.poll()
            if client.socket.ready_state() != STATE_OPEN:
                self._close(client_id, CLOSE_STOPPING)
                continue
            if client.ticket is None and now_ms - client.started_ms >= REDEEM_TIMEOUT_MS:
                self._close(client_id, CLOSE_TICKET)
                continue
            for _index in range(MAX_PACKETS_PER_SOCKET_PER_STEP):
                if client_id not in self._clients or client.socket.available_packet_count() == 0:
                    break
                self._receive(client_id, client.socket.get_packet())

    def _receive(self, client_id: int, packet: bytes) -> None:
        client = self._clients[client_id]
        self._bytes_received += len(packet)
        if client.ticket is None:
            self._redeem(client_id, packet)
        elif client.ticket.role == "share":
            self._share(client_id, packet)
        else:
            self._view(client_id, packet)

    def _redeem(self, client_id: int, packet: bytes) -> None:
        client = self._clients[client_id]
        token = packet.decode("ascii") if packet.isascii() else ""
        ticket = None
        if protocol.safe_token(token, protocol.MEDIA_TICKET_LENGTH, protocol.MEDIA_TICKET_LENGTH):
            ticket = self._tickets.pop(token, None)
        if ticket is None or ticket.expires_ms <= self.clock():
            self._close(client_id, CLOSE_TICKET)
            return
        key = ticket.stream
        channel = self._channels.get(key)
        sharing = ticket.role == "share"
        if not sharing and channel is None:
            self._close(client_id, CLOSE_ENDED)
            return
        client.ticket = ticket
        client.refill_ms = client.window_ms = self.clock()
        if sharing:
            if channel is None:
                self._channels[key] = _Channel(client_id)
            else:
                # The sharer's own newer socket takes over its audience, which waits for the
                # new stream's configuration and keyframe.
                self._restart(channel, client_id)
        self._replace_older(client_id, ticket)
        caps = CAP_LAYERS if self._full_layer else 0
        if not self._send(client_id, bytes((WIRE_VERSION, KIND_ACCEPTED, 0, caps))):
            return
        if sharing:
            if channel is None:
                self.on_sharer(ticket.room, ticket.sharer, ticket.kind, True)
            else:
                self._notify_viewers(channel)
            return
        channel = self._channels.get(key)
        if channel is None:
            # Replacing the member's older viewer socket told the sharer, which failed.
            self._close(client_id, CLOSE_ENDED)
        else:
            self._admit_viewer(client_id, channel)

    def _restart(self, channel: _Channel, sharer_id: int) -> None:
        channel.sharer = sharer_id
        channel.layers = _layers()
        channel.in_chunk = False
        for viewer_id in channel.viewers:
            viewer = self._clients[viewer_id]
            viewer.waiting_key = viewer.skipping = True
            # Back to the world layer, to move up again once the new stream's full layer keys.
            viewer.layer = LAYER_WORLD

    def _replace_older(self, client_id: int, ticket: Ticket) -> None:
        for other_id, other in list(self._clients.items()):
            if (
                other_id != client_id
                and other.ticket is not None
                and other.ticket.member_id == ticket.member_id
                and other.ticket.role == ticket.role
                and other.ticket.stream == ticket.stream
            ):
                self._close(other_id, CLOSE_REPLACED)

    def _admit_viewer(self, client_id: int, channel: _Channel) -> None:
        client = self._clients[client_id]
        channel.viewers.append(client_id)
        world = channel.layers[LAYER_WORLD]
        burst = 0
        if world.config:
            if not self._send(client_id, world.config):
                return
            burst += len(world.config)
        if world.keyed:
            for packet in world.cache:
                if not self._send(client_id, packet):
                    return
                burst += len(packet)
        # With a keyed cache the viewer is caught up, even partway through a chunk.
        client.waiting_key = client.skipping = not world.keyed
        client.join_burst = burst
        self._notify_viewers(channel)

    def _notify_viewers(self, channel: _Channel) -> None:
        count = min(len(channel.viewers), 0xFFFF)
        full = sum(
            1
            for viewer_id in channel.viewers
            if viewer_id in self._clients and self._clients[viewer_id].want == LAYER_FULL
        )
        if full == 0:
            # The sharer stops that layer: a later request waits for its next keyframe rather
            # than starting from pictures that are minutes old.
            self._clear_cache(channel.layers[LAYER_FULL])
        message = (
            bytes((WIRE_VERSION, KIND_VIEWERS, 0))
            + count.to_bytes(2, "little")
            + min(full, 0xFFFF).to_bytes(2, "little")
        )
        self._send(channel.sharer, message)

    def _view(self, client_id: int, packet: bytes) -> None:
        """A viewer's KIND_LAYER request, its only message."""
        client = self._clients[client_id]
        if (
            len(packet) != HEADER_BYTES + 1
            or packet[:HEADER_BYTES] != bytes((WIRE_VERSION, KIND_LAYER, 0))
            or packet[HEADER_BYTES] not in (LAYER_WORLD, LAYER_FULL)
        ):
            self._close(client_id, CLOSE_INVALID)
            return
        if not self._count_message(client, MAX_LAYER_REQUESTS_PER_SECOND):
            self._close(client_id, CLOSE_RATE)
            return
        # A relay that keeps to the world layer leaves a request for the full one unmet.
        want = packet[HEADER_BYTES] if self._full_layer else LAYER_WORLD
        if want == client.want:
            return
        client.want = want
        ticket = client.ticket
        assert ticket is not None
        channel = self._channels.get(ticket.stream)
        if channel is not None:
            self._notify_viewers(channel)

    def _switch(self, viewer_id: int, channel: _Channel) -> None:
        """Moves a viewer to the layer it asked for, between chunks, once that layer's cache
        starts at a keyframe."""
        viewer = self._clients.get(viewer_id)
        if viewer is None or viewer.want == viewer.layer:
            return
        layer = channel.layers[viewer.want]
        if not layer.config or not layer.keyed:
            return
        # The world cache's audio already reached every viewer.
        packets = [layer.config] + [packet for packet in layer.cache if packet[1] == KIND_VIDEO]
        for packet in packets:
            if not self._send(viewer_id, packet):
                return
        viewer.layer = viewer.want
        viewer.waiting_key = viewer.skipping = False
        viewer.join_burst = sum(len(packet) for packet in packets)

    # Sharing ----------------------------------------------------------------------------------

    def _share(self, client_id: int, packet: bytes) -> None:
        client = self._clients[client_id]
        ticket = client.ticket
        assert ticket is not None
        channel = self._channels.get(ticket.stream)
        if channel is None or channel.sharer != client_id:
            self._close(client_id, CLOSE_ENDED)
            return
        if not self._consume_share(client, len(packet)):
            self._close(client_id, CLOSE_RATE)
            return
        header = _header(packet)
        if header is None:
            self._close(client_id, CLOSE_INVALID)
            return
        kind, flags = header
        if kind == KIND_VIDEO:
            self._share_video(client_id, channel, packet, flags)
        elif channel.in_chunk:
            # A video chunk's messages are contiguous.
            self._close(client_id, CLOSE_INVALID)
        elif kind == KIND_CONFIG:
            index = _layer_of(flags)
            layer = channel.layers[index]
            layer.config = packet
            self._clear_cache(layer)
            for viewer_id in list(channel.viewers):
                viewer = self._clients.get(viewer_id)
                if viewer is not None and viewer.layer == index:
                    viewer.waiting_key = viewer.skipping = True
                    self._send(viewer_id, packet)
        else:
            self._cache(channel.layers[LAYER_WORLD], packet)
            for viewer_id in list(channel.viewers):
                self._send(viewer_id, packet)

    def _share_video(self, client_id: int, channel: _Channel, packet: bytes, flags: int) -> None:
        start = bool(flags & FLAG_START)
        index = _layer_of(flags)
        if start == channel.in_chunk or (not start and index != channel.chunk_layer):
            # A chunk starts only between chunks, and continues only inside one of its layer.
            self._close(client_id, CLOSE_INVALID)
            return
        channel.in_chunk = not flags & FLAG_END
        channel.chunk_layer = index
        layer = channel.layers[index]
        key = start and bool(flags & FLAG_KEY)
        if key:
            self._clear_cache(layer)
            layer.keyed = True
        if start:
            for viewer_id in list(channel.viewers):
                self._switch(viewer_id, channel)
        self._cache(layer, packet)
        for viewer_id in list(channel.viewers):
            viewer = self._clients.get(viewer_id)
            if viewer is None or viewer.layer != index:
                continue
            if start:
                backlog = viewer.socket.pending_bytes()
                if backlog <= VIEWER_DROP_BYTES:
                    viewer.join_burst = 0
                behind = backlog > VIEWER_DROP_BYTES + viewer.join_burst
                viewer.skipping = behind or (viewer.waiting_key and not key)
                viewer.waiting_key = viewer.skipping
            if not viewer.skipping:
                self._send(viewer_id, packet)

    def _consume_share(self, client: _Client, size: int) -> bool:
        now_ms = self.clock()
        elapsed_ms = max(0, now_ms - client.refill_ms)
        client.refill_ms = now_ms
        client.tokens = min(
            float(SHARE_BURST_BYTES), client.tokens + elapsed_ms * SHARE_BYTES_PER_SECOND / 1000.0
        )
        if client.tokens < size or not self._count_message(client, MAX_SHARE_MESSAGES_PER_SECOND):
            return False
        client.tokens -= size
        return True

    def _count_message(self, client: _Client, limit: int) -> bool:
        """Counts a message in the client's one-second window; False past `limit`."""
        now_ms = self.clock()
        if now_ms - client.window_ms >= 1000:
            client.window_ms = now_ms
            client.message_count = 0
        if client.message_count >= limit:
            return False
        client.message_count += 1
        return True

    @staticmethod
    def _clear_cache(layer: _Layer) -> None:
        layer.cache.clear()
        layer.cache_bytes = 0
        layer.keyed = False

    def _cache(self, layer: _Layer, packet: bytes) -> None:
        if not layer.keyed:
            return
        if layer.cache_bytes + len(packet) > CACHE_BYTES:
            # Too long since the keyframe: late joiners wait for the next one instead.
            self._clear_cache(layer)
            return
        layer.cache.append(packet)
        layer.cache_bytes += len(packet)

    # Plumbing ---------------------------------------------------------------------------------

    def _send(self, client_id: int, data: bytes) -> bool:
        """Sends to a client, closing it when its socket cannot take the message."""
        client = self._clients.get(client_id)
        if client is None:
            return False
        if client.socket.ready_state() != STATE_OPEN or not client.socket.put_packet(data):
            self._close(client_id, CLOSE_OVERFLOW)
            return False
        self._bytes_sent += len(data)
        self._day_bytes += len(data)
        return True

    def _close(self, client_id: int, code: int) -> None:
        client = self._clients.pop(client_id, None)
        if client is None:
            return
        client.socket.close(code)
        ticket = client.ticket
        if ticket is None:
            return
        key = ticket.stream
        channel = self._channels.get(key)
        if channel is None:
            return
        if channel.sharer == client_id:
            del self._channels[key]
            for viewer_id in list(channel.viewers):
                self._close(viewer_id, CLOSE_ENDED)
            self.on_sharer(ticket.room, ticket.sharer, ticket.kind, False)
        elif client_id in channel.viewers:
            channel.viewers.remove(client_id)
            self._notify_viewers(channel)
