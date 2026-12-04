"""Process entry: configuration, the listener, signals and graceful shutdown.

An invalid configuration prints its error and exits 2, a listener that cannot start exits 1,
and otherwise the startup line is printed and the server runs until SIGTERM or SIGINT.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import logging
import os
import signal
import sys
import time
from collections.abc import Sequence

from .config import ServerConfig, from_environment
from .rooms import Clock, Rooms
from .static import StaticSite
from .transport import Transport

STARTUP_LINE: str = "Hey Y'all Watch This is listening on port {port}."
STARTUP_FAILED: str = "The server could not start."
SHUTDOWN_DEADLINE_SECONDS: float = 1.8


def monotonic_clock() -> Clock:
    started_ns = time.monotonic_ns()
    return lambda: (time.monotonic_ns() - started_ns) // 1_000_000


def _configure_logging(quiet: bool) -> None:
    # websockets reports every malformed handshake at ERROR; those are a scanner's, not ours.
    library = logging.getLogger("hywt.websockets")
    library.addHandler(logging.NullHandler())
    library.propagate = False
    logger = logging.getLogger("hywt")
    if not logger.handlers:
        handler: logging.Handler = logging.StreamHandler(sys.stderr)
        handler.setFormatter(logging.Formatter("%(levelname)s: %(message)s"))
        logger.addHandler(handler)
    logger.setLevel(logging.ERROR if quiet else logging.WARNING)
    logger.propagate = False


class Service:
    """The rooms, their relay and the listener that serves them and the site."""

    def __init__(self, config: ServerConfig, clock: Clock | None = None) -> None:
        self.config = config
        self.rooms = Rooms(
            clock or monotonic_clock(),
            config.ice_servers,
            config.max_rooms,
            config.max_members,
        )
        self.rooms.media.limit(config.relay_full_quality, config.relay_daily_mb * 1_000_000)
        self.transport = Transport(
            self.rooms, StaticSite(config.web_root, config.dev), config.allowed_origins
        )

    async def start(self) -> bool:
        try:
            await self.transport.start(self.config.bind_address, self.config.port)
        except OSError:
            await self.stop()
            return False
        return True

    async def stop(self) -> None:
        await self.transport.close(SHUTDOWN_DEADLINE_SECONDS)


def _install_signal_handlers(loop: asyncio.AbstractEventLoop, stop: asyncio.Event) -> None:
    for number in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(number, stop.set)
        except (NotImplementedError, RuntimeError, ValueError):
            # Windows has no loop signal handlers; a plain handler wakes the loop instead.
            with contextlib.suppress(OSError, RuntimeError, ValueError):
                signal.signal(number, lambda _number, _frame: loop.call_soon_threadsafe(stop.set))


async def serve(config: ServerConfig, quiet: bool = False) -> int:
    _configure_logging(quiet)
    service = Service(config)
    if not await service.start():
        print(STARTUP_FAILED, file=sys.stderr, flush=True)
        return 1
    if not quiet:
        print(STARTUP_LINE.format(port=service.transport.bound_port()), flush=True)
    loop = asyncio.get_running_loop()
    stop = asyncio.Event()
    _install_signal_handlers(loop, stop)
    await stop.wait()
    await service.stop()
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="hywt", description="Hey Y'all Watch This server.")
    parser.add_argument(
        "--set",
        action="append",
        default=[],
        metavar="KEY=VALUE",
        help="override one environment value, for example HYWT_PORT=8080",
    )
    parser.add_argument("--quiet", action="store_true", help="print nothing but fatal errors")
    arguments = parser.parse_args(argv)
    values = dict(os.environ)
    for item in arguments.set:
        key, separator, value = item.partition("=")
        if not separator or not key:
            print(f"hywt: --set expects KEY=VALUE, got {item!r}", file=sys.stderr)
            return 2
        values[key] = value
    config = from_environment(values)
    if config.error:
        print(config.error, file=sys.stderr, flush=True)
        return 2
    try:
        return asyncio.run(serve(config, arguments.quiet))
    except KeyboardInterrupt:
        return 0
