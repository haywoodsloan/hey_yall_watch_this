"""The network side: one listener for the site's files, room signaling and the media relay.

The request path picks the service: ``protocol.SIGNAL_PATH`` is room signaling,
``protocol.MEDIA_PATH`` the media relay, ``/healthz`` the health check, and every other path a
static file.

The ``Peer`` adapter and the relay's stepping follow the game's coordinator
(``server/coordinator/transport.py`` in Untitled Friends Game): sends go straight to the TCP
transport without waiting, and a send fails once too much is still queued for the kernel, which
is how the relay tells a viewer that fell behind from one keeping up.
"""

from __future__ import annotations

import asyncio
import http
import json
import logging
from collections import deque

from websockets.asyncio.server import Server, ServerConnection, serve
from websockets.datastructures import Headers
from websockets.exceptions import ConnectionClosed
from websockets.http11 import Request, Response
from websockets.protocol import State

from . import media_relay, protocol
from .rooms import Rooms
from .static import SECURITY_HEADERS, StaticSite

_ERRORS = logging.getLogger("hywt")

# How often the deadlines run while anything is connected, and the relay's sockets are polled.
MEDIA_TICK_SECONDS: float = 0.05
ROOM_TICK_SECONDS: float = 0.25
OPEN_TIMEOUT_SECONDS: float = 5.0
CLOSE_TIMEOUT_SECONDS: float = 1.0
# The server pings every socket, so a dead TCP connection is noticed without the client's help.
SOCKET_PING_INTERVAL_SECONDS: float = 5.0
# websockets' own receive queue in front of a relay socket's inbox.
RECEIVE_QUEUE: int = 16
# A relay socket's inbox; while it is full the connection stops reading.
MAX_INBOX_PACKETS: int = 64
# A signaling socket's unsent bytes and messages; a send past either fails.
SIGNAL_BUFFER_BYTES: int = 1 << 20
MAX_QUEUED_SIGNALS: int = 256


def _frame_bytes(payload: int) -> int:
    """Wire size of one unmasked, uncompressed server frame."""
    if payload < 126:
        return payload + 2
    if payload < 65536:
        return payload + 4
    return payload + 10


class Peer:
    """One accepted WebSocket.

    Received relay messages wait in an inbox of at most MAX_INBOX_PACKETS; while it is full the
    connection stops reading. Sends go straight to the TCP transport; a send fails once the
    socket's limit of messages or bytes is still waiting for the kernel.
    """

    def __init__(self, connection: ServerConnection) -> None:
        self.connection = connection
        self.inbox: deque[bytes] = deque()
        self.space = asyncio.Event()
        self.space.set()
        self._frames: deque[tuple[int, int]] = deque()
        self._queued_wire = 0
        self._queued_payload = 0
        self._max_frames = MAX_QUEUED_SIGNALS
        self._max_payload = SIGNAL_BUFFER_BYTES
        self._closing = False
        # The loop holds tasks weakly, so the close handshake's task is kept here.
        self._close_task: asyncio.Task[None] | None = None

    def use_media_limits(self) -> None:
        self._max_frames = media_relay.MAX_QUEUED_FRAMES
        self._max_payload = media_relay.SOCKET_BUFFER_BYTES
        # websockets reads this before each frame, so it applies from the next message.
        self.connection.protocol.max_message_size = media_relay.MAX_MESSAGE_BYTES

    # The relay's socket -----------------------------------------------------------------------

    def poll(self) -> None:
        pass

    def ready_state(self) -> int:
        return int(self.connection.protocol.state)

    def available_packet_count(self) -> int:
        return len(self.inbox)

    def get_packet(self) -> bytes:
        if not self.inbox:
            return b""
        packet = self.inbox.popleft()
        if len(self.inbox) < MAX_INBOX_PACKETS:
            self.space.set()
        return packet

    def receive(self, packet: bytes) -> None:
        self.inbox.append(packet)
        if len(self.inbox) >= MAX_INBOX_PACKETS:
            self.space.clear()

    def put_packet(self, data: bytes) -> bool:
        return self._put(data, binary=True)

    def pending_bytes(self) -> int:
        self._trim_flushed()
        return self._queued_payload

    # The rooms' socket ------------------------------------------------------------------------

    def put_text(self, text: bytes) -> bool:
        return self._put(text, binary=False)

    def close_code(self) -> int | None:
        received = self.connection.protocol.close_rcvd
        return received.code if received is not None else None

    # Both -------------------------------------------------------------------------------------

    def _put(self, data: bytes, binary: bool) -> bool:
        connection = self.connection
        if (
            self._closing
            or connection.protocol.state is not State.OPEN
            or connection.send_in_progress is not None
        ):
            return False
        self._trim_flushed()
        if (
            len(self._frames) >= self._max_frames
            or self._queued_payload + len(data) > self._max_payload
        ):
            return False
        try:
            if binary:
                connection.protocol.send_binary(data)
            else:
                connection.protocol.send_text(data)
            connection.send_data()
        except Exception:
            return False
        wire = _frame_bytes(len(data))
        self._frames.append((wire, len(data)))
        self._queued_wire += wire
        self._queued_payload += len(data)
        return True

    def _trim_flushed(self) -> None:
        transport = self.connection.transport
        unsent = transport.get_write_buffer_size() if transport is not None else 0
        flushed = self._queued_wire - unsent
        while self._frames and flushed >= self._frames[0][0]:
            wire, payload = self._frames.popleft()
            flushed -= wire
            self._queued_wire -= wire
            self._queued_payload -= payload

    def close(self, code: int = 1000) -> None:
        if self._closing:
            return
        self._closing = True
        self.space.set()
        state = self.connection.protocol.state
        if state is State.OPEN:
            # Queued frames go out first; the handshake then ends the handler.
            self._close_task = asyncio.get_running_loop().create_task(self.connection.close(code))
        elif state is State.CONNECTING:
            self.connection.transport.close()

    @property
    def closing(self) -> bool:
        return self._closing


class Transport:
    """Owns the listener, serves the site and drives the rooms and the relay."""

    def __init__(
        self,
        rooms: Rooms,
        site: StaticSite,
        allowed_origins: tuple[str, ...] = (),
        logger: logging.Logger | None = None,
    ) -> None:
        self.rooms = rooms
        self.site = site
        self.allowed_origins = allowed_origins
        self._logger = logger or logging.getLogger("hywt.websockets")
        self._server: Server | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._step_scheduled = False
        self._ticker: asyncio.Task[None] | None = None
        self._last_room_tick = float("-inf")
        self._closed = False

    async def start(self, host: str, port: int) -> None:
        """Binds the listener; raises OSError when the address is unavailable."""
        self._loop = asyncio.get_running_loop()
        self._server = await serve(
            self._handle,
            host,
            port,
            process_request=self._process_request,
            server_header=None,
            compression=None,
            open_timeout=OPEN_TIMEOUT_SECONDS,
            ping_interval=SOCKET_PING_INTERVAL_SECONDS,
            ping_timeout=SOCKET_PING_INTERVAL_SECONDS,
            close_timeout=CLOSE_TIMEOUT_SECONDS,
            max_size=protocol.SIGNAL_BYTES,
            max_queue=RECEIVE_QUEUE,
            logger=self._logger,
        )
        self._ticker = self._loop.create_task(self._tick())

    def bound_port(self) -> int:
        if self._server is None or not self._server.sockets:
            return 0
        return int(self._server.sockets[0].getsockname()[1])

    async def close(self, deadline_seconds: float = 1.8) -> None:
        """Stops accepting, closes open sockets with 1001, then aborts stragglers."""
        if self._closed:
            return
        self._closed = True
        if self._ticker is not None:
            self._ticker.cancel()
            self._ticker = None
        server = self._server
        if server is not None:
            server.close(close_connections=True)
            try:
                await asyncio.wait_for(server.wait_closed(), deadline_seconds)
            except TimeoutError:
                for connection in list(server.connections):
                    if connection.transport is not None:
                        connection.transport.abort()
        self.rooms.stop()

    # Requests ---------------------------------------------------------------------------------

    def _process_request(self, connection: ServerConnection, request: Request) -> Response | None:
        path = request.path.split("?", 1)[0]
        if path in (protocol.SIGNAL_PATH, protocol.MEDIA_PATH):
            if "Sec-WebSocket-Protocol" in request.headers:
                return connection.respond(http.HTTPStatus.BAD_REQUEST, "Unsupported subprotocol.\n")
            origin = request.headers.get("Origin", "")
            if self.allowed_origins and origin.rstrip("/") not in self.allowed_origins:
                return connection.respond(http.HTTPStatus.FORBIDDEN, "Origin not allowed.\n")
            return None
        if path == "/healthz":
            body = json.dumps(self.rooms.stats(), separators=(",", ":")).encode("ascii")
            return _response(http.HTTPStatus.OK, body, "application/json", cache="no-store")
        found = self.site.get(path)
        if found is None:
            return _response(
                http.HTTPStatus.NOT_FOUND, b"Not found.\n", "text/plain; charset=utf-8"
            )
        if request.headers.get("If-None-Match") == found.etag:
            return _response(http.HTTPStatus.NOT_MODIFIED, b"", found.content_type, found.etag)
        return _response(http.HTTPStatus.OK, found.body, found.content_type, found.etag)

    async def _handle(self, connection: ServerConnection) -> None:
        request = connection.request
        path = request.path.split("?", 1)[0] if request is not None else ""
        if self._closed:
            return
        if path == protocol.MEDIA_PATH:
            await self._handle_media(connection)
        else:
            await self._handle_signal(connection)

    async def _handle_signal(self, connection: ServerConnection) -> None:
        peer = Peer(connection)
        connection_id = self.rooms.open(peer)
        try:
            async for message in connection:
                if peer.closing:
                    break
                try:
                    self.rooms.receive(connection_id, message)
                except Exception:
                    _ERRORS.exception("signaling message failed")
        except ConnectionClosed:
            pass
        finally:
            try:
                self.rooms.closed(connection_id, peer.close_code())
            except Exception:
                _ERRORS.exception("signaling close failed")
        if peer.closing:
            # Let the close handshake the rooms started finish instead of the default close.
            await connection.wait_closed()

    async def _handle_media(self, connection: ServerConnection) -> None:
        peer = Peer(connection)
        peer.use_media_limits()
        if self.rooms.media.accept(peer) == 0:
            peer.close(media_relay.CLOSE_CAPACITY)
            await connection.wait_closed()
            return
        self.request_step()
        try:
            while not peer.closing:
                if not peer.space.is_set():
                    await peer.space.wait()
                    continue
                packet = await connection.recv(decode=False)
                if peer.closing:
                    break
                peer.receive(packet)
                self.request_step()
        except ConnectionClosed:
            pass
        finally:
            # The next step sees the closed socket and lets its share or watch go.
            self.request_step()
        if peer.closing:
            await connection.wait_closed()

    # Scheduling -------------------------------------------------------------------------------

    def request_step(self) -> None:
        if self._step_scheduled or self._closed or self._loop is None:
            return
        self._step_scheduled = True
        self._loop.call_soon(self._step)

    def _step(self) -> None:
        self._step_scheduled = False
        if self._closed:
            return
        try:
            self.rooms.media.process()
        except Exception:
            _ERRORS.exception("media relay step failed")
        if self.rooms.media.has_pending_packets():
            self.request_step()

    async def _tick(self) -> None:
        loop = asyncio.get_running_loop()
        while not self._closed:
            busy = self.rooms.media.socket_count() > 0
            await asyncio.sleep(MEDIA_TICK_SECONDS if busy else ROOM_TICK_SECONDS)
            if self._closed:
                return
            self._step()
            now = loop.time()
            if now - self._last_room_tick >= ROOM_TICK_SECONDS and self.rooms.needs_ticking():
                self._last_room_tick = now
                try:
                    self.rooms.tick()
                except Exception:
                    _ERRORS.exception("room tick failed")


def _response(
    status: http.HTTPStatus,
    body: bytes,
    content_type: str,
    etag: str = "",
    cache: str = "no-cache",
) -> Response:
    headers = Headers()
    headers["Content-Type"] = content_type
    headers["Content-Length"] = str(len(body))
    headers["Cache-Control"] = cache
    if etag:
        headers["ETag"] = etag
    for name, value in SECURITY_HEADERS:
        headers[name] = value
    return Response(status.value, status.phrase, headers, body)
