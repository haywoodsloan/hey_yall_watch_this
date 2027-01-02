"""Process entry: configuration, the listener, signals and graceful shutdown.

An invalid configuration prints its error and exits 2, a listener that cannot start exits 1,
and otherwise the startup line is printed and the server runs until SIGTERM or SIGINT.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import os
import signal
import sys
import time
from collections.abc import Sequence

from . import logs
from .config import ServerConfig, from_environment
from .feedback import Feedback
from .limits import UNLIMITED, Limits, Policy, relay_policy
from .rooms import Clock, Rooms
from .spent import Spent
from .static import StaticSite
from .transport import Transport
from .turn import Turn
from .visitors import Visitors

STARTUP_LINE: str = "Hey Y'all Watch This is listening on port {port}."
STARTUP_FAILED: str = "The server could not start."
SHUTDOWN_DEADLINE_SECONDS: float = 1.8


def monotonic_clock() -> Clock:
    started_ns = time.monotonic_ns()
    return lambda: (time.monotonic_ns() - started_ns) // 1_000_000


class Service:
    """The rooms, their relay and the listener that serves them and the site."""

    def __init__(
        self, config: ServerConfig, clock: Clock | None = None, policy: Policy | None = None
    ) -> None:
        """`policy` replaces the limits the configuration asks for (tests use small ones)."""
        self.config = config
        clock = clock or monotonic_clock()
        if policy is None:
            policy = (
                relay_policy(config.relay_person_mb, config.relay_server_mb)
                if config.limits
                else UNLIMITED
            )
        spent = Spent(config.spent_dir, clock) if config.spent_dir else None
        self.limits = Limits(clock, policy, spent.over if spent else None)
        turn = Turn(config.turn_urls, config.turn_secret) if config.turn_urls else None
        self.rooms = Rooms(
            clock, config.ice_servers, config.max_rooms, config.max_members, self.limits, turn
        )
        self.transport = Transport(
            self.rooms,
            StaticSite(config.web_root if config.serve_site else None, config.dev),
            config.allowed_origins,
            Visitors(config.proxy_hops, spent.seed if spent else None),
            Feedback(self.limits, config.feedback_key_file, config.feedback_api),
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
    logs.configure(quiet)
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
            print("hywt: --set expects KEY=VALUE", file=sys.stderr)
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
