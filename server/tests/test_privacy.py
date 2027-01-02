"""What the server's logs can hold: nothing that says who anyone is or what they share."""

from __future__ import annotations

import ast
import asyncio
import io
import json
import logging
import re
import sys
import threading
import unittest
import warnings
from dataclasses import replace
from pathlib import Path
from typing import Any
from unittest import mock

from hywt import logs, media_relay, protocol, rooms, tickets
from hywt.limits import UNLIMITED, Allowance
from websockets.asyncio.client import connect

from .test_transport import ListenerCase, receive

PACKAGE = Path(logs.__file__).resolve().parent
SECRET = "hunter2-203.0.113.9"
# One line of the log: a level, then words, numbers and code locations. No quotes, no braces,
# nothing a value could hide in.
LINE = re.compile(r"(WARNING|ERROR|CRITICAL): [A-Za-z0-9 _.,:()<-]+")
ADDRESS = re.compile(r"\d+\.\d+\.\d+\.\d+|[0-9a-f]{1,4}(:[0-9a-f]{0,4}){3,}")


def record(name: str, message: object, *args: object, error: BaseException | None = None) -> str:
    made = logging.LogRecord(
        name,
        logging.ERROR,
        "/srv/app/somewhere.py",
        42,
        message,
        args,
        (type(error), error, error.__traceback__) if error else None,
    )
    return logs.PrivateFormatter().format(made)


def raised(make: Any) -> BaseException:
    try:
        make()
    except Exception as error:
        return error
    raise AssertionError("nothing was raised")


def fail() -> None:
    raise ValueError(f"could not use {SECRET}")


class WhereTest(unittest.TestCase):
    def test_an_error_is_its_type_and_place_never_its_message(self) -> None:
        text = logs.where(raised(fail))
        self.assertRegex(text, r"^ValueError at test_privacy\.py:\d+ in fail$")
        self.assertNotIn("hunter2", text)

    def test_the_steps_inside_the_package_are_named_innermost_first(self) -> None:
        text = logs.where(raised(lambda: protocol.normalize_room(None)))  # type: ignore[arg-type]
        self.assertRegex(text, r"^TypeError at protocol\.py:\d+ in normalize_room$")
        served = rooms.Rooms(lambda: 0)
        served._connections[1] = object()  # type: ignore[assignment]
        text = logs.where(raised(lambda: served.receive(1, "{}")))
        self.assertRegex(text, r"^AttributeError at rooms\.py:\d+ in receive$")

    def test_an_error_without_a_trace_is_only_its_type(self) -> None:
        self.assertEqual(logs.where(KeyError(SECRET)), "KeyError")


class FormatterTest(unittest.TestCase):
    def test_this_packages_message_is_written_as_it_is(self) -> None:
        self.assertEqual(
            record("hywt", "media relay step failed"), "ERROR: media relay step failed"
        )
        self.assertEqual(record("hywt.rooms", "room tick failed"), "ERROR: room tick failed")

    def test_only_numbers_are_filled_in(self) -> None:
        self.assertEqual(record("hywt", "held back %d of %d", 3, 7.0), "ERROR: held back 3 of 7")
        for args in ((SECRET,), (3, SECRET), (b"hunter2",), ({"a": SECRET},), ([1],), (None,)):
            text = record("hywt", "held back %s of %s", *args)
            self.assertEqual(text, "ERROR: held back %s of %s", args)
        # Arguments that do not fit the message leave it as written.
        self.assertEqual(record("hywt", "held back %d of %d", 3), "ERROR: held back %d of %d")

    def test_an_errors_text_never_follows_the_message(self) -> None:
        text = record("hywt", "signaling message failed", error=raised(fail))
        self.assertRegex(
            text,
            r"^ERROR: signaling message failed \(ValueError at test_privacy\.py:\d+ in fail\)$",
        )

    def test_another_librarys_message_is_withheld(self) -> None:
        for name in ("asyncio", "websockets.server", "py.warnings", "root", "hywtx", "not hywt"):
            text = record(name, "connection from %s failed: %r", "203.0.113.9", SECRET)
            self.assertRegex(text, r"^ERROR: [A-Za-z.]+: message withheld \(somewhere\.py:42\)$")
            self.assertNotIn("203", text)
        text = record("asyncio", f"Task exception {SECRET}", error=raised(fail))
        self.assertEqual(
            text.partition(" (ValueError")[0],
            "ERROR: asyncio: message withheld (somewhere.py:42)",
        )
        self.assertNotIn("hunter2", text)

    def test_a_message_that_is_not_a_sentence_from_the_code_is_withheld(self) -> None:
        text = record("hywt", ValueError(SECRET))
        self.assertEqual(text, "ERROR: hywt: message withheld (somewhere.py:42)")


class QuietHandlerTest(unittest.TestCase):
    def test_a_flood_of_lines_is_cut_short_and_counted(self) -> None:
        now = [0.0]
        out = io.StringIO()
        handler = logs.QuietHandler(out, clock=lambda: now[0])
        handler.setFormatter(logs.PrivateFormatter())
        logger = logging.Logger("hywt")
        logger.addHandler(handler)
        for _ in range(logs.LINES_PER_MINUTE + 500):
            logger.error("room tick failed")
        self.assertEqual(out.getvalue().count("\n"), logs.LINES_PER_MINUTE)
        now[0] = 61.0
        logger.error("room tick failed")
        lines = out.getvalue().splitlines()
        self.assertEqual(len(lines), logs.LINES_PER_MINUTE + 2)
        self.assertEqual(lines[-2], "WARNING: 500 more log lines were left out in the last minute")
        now[0] = 121.0
        logger.error("room tick failed")
        self.assertEqual(len(out.getvalue().splitlines()), logs.LINES_PER_MINUTE + 3)


class ConfiguredCase(unittest.TestCase):
    """Puts the process's logging back after `logs.configure` took it over."""

    def configure(self, quiet: bool = False) -> io.StringIO:
        root, own = logging.getLogger(), logging.getLogger("hywt")
        library = logging.getLogger("hywt.websockets")
        saved = (
            root.handlers[:],
            root.level,
            own.level,
            own.propagate,
            library.propagate,
            logging.raiseExceptions,
            sys.excepthook,
            sys.unraisablehook,
            threading.excepthook,
        )

        def restore() -> None:
            root.handlers[:] = saved[0]
            root.setLevel(saved[1])
            own.setLevel(saved[2])
            own.propagate, library.propagate, logging.raiseExceptions = saved[3:6]
            sys.excepthook, sys.unraisablehook, threading.excepthook = saved[6:]
            logging.captureWarnings(False)

        self.addCleanup(restore)
        out = io.StringIO()
        logs.configure(quiet, out)
        return out


class ConfigureTest(ConfiguredCase):
    def test_every_logger_warning_and_stray_error_goes_through_the_private_handler(self) -> None:
        out = self.configure()
        logging.getLogger("hywt").error("room tick failed", exc_info=raised(fail))
        logging.getLogger("asyncio").error("Fatal error on transport %s", SECRET)
        logging.getLogger("some.library").warning(SECRET)
        logging.getLogger("hywt.websockets").error("opening handshake failed: %s", SECRET)
        with warnings.catch_warnings():
            warnings.simplefilter("always")
            warnings.warn(f"unclosed socket raddr={SECRET}", ResourceWarning, stacklevel=1)
        error = raised(fail)
        sys.excepthook(type(error), error, error.__traceback__)
        thread = threading.Thread(target=fail)
        thread.start()
        thread.join()
        lines = out.getvalue().splitlines()
        self.assertRegex(lines[0], r"^ERROR: room tick failed \(ValueError at test_privacy")
        self.assertRegex(lines[1], r"^ERROR: asyncio: message withheld \(test_privacy\.py:\d+\)$")
        self.assertRegex(lines[2], r"^WARNING: some\.library: message withheld")
        self.assertRegex(lines[3], r"^WARNING: py\.warnings: message withheld")
        self.assertRegex(lines[4], r"^CRITICAL: an error nothing caught \(ValueError at ")
        self.assertRegex(lines[5], r"^CRITICAL: an error nothing caught \(ValueError at ")
        self.assertEqual(len(lines), 6)
        for line in lines:
            self.assertRegex(line, f"^{LINE.pattern}$")
        self.assertNotIn("hunter2", out.getvalue())
        self.assertNotIn("203", out.getvalue())

    def test_quiet_keeps_errors_and_drops_warnings_from_this_package(self) -> None:
        out = self.configure(quiet=True)
        logging.getLogger("hywt").warning("visitors held back: %d", 2)
        logging.getLogger("hywt").error("room tick failed")
        self.assertEqual(out.getvalue(), "ERROR: room tick failed\n")

    def test_configuring_twice_leaves_one_handler(self) -> None:
        self.configure()
        out = self.configure()
        logging.getLogger("hywt").error("room tick failed")
        self.assertEqual(out.getvalue(), "ERROR: room tick failed\n")
        quiet = [h for h in logging.getLogger().handlers if isinstance(h, logs.QuietHandler)]
        self.assertEqual(len(quiet), 1)


class ServedPrivacyTest(ListenerCase, ConfiguredCase):
    """The real server, with everything going wrong at once, says nothing about anyone."""

    ADDRESS = "198.51.100.77"
    NAME = "Zebedee-Quux"
    PUB = ("pubCANARY" * 10)[: protocol.PUBLIC_KEY_LENGTH]
    AUTH = ("verifierCANARY" * 4)[: protocol.AUTH_LENGTH]
    BOX = "boxCANARY" * 20
    CHAT_BOX = "chatBoxCANARY" * 20
    CARD_BOX = "cardBoxCANARY" * 20
    MARK_BOX = "markBoxCANARY" * 20
    SDP = "v=0\r\no=- 1 2 IN IP4 192.0.2.55\r\ns=sdpCANARY\r\nc=IN IP4 192.0.2.55\r\n"
    STREAM = b"streamCANARY" * 50

    async def test_failures_everywhere_are_logged_without_a_trace_of_anyone(self) -> None:
        (self.root / "index.html").write_text("<!doctype html>", "utf-8")
        self.values["HYWT_PROXY_HOPS"] = "1"
        out = self.configure()
        policy = replace(UNLIMITED, requests=Allowance(40, 0))
        service = await self.start(policy)
        headers = {"X-Forwarded-For": self.ADDRESS}
        seen: list[str] = [
            self.ADDRESS,
            "127.0.0.1",
            self.NAME,
            "CANARY",
            self.CHAT_BOX,
            self.CARD_BOX,
            self.MARK_BOX,
        ]

        def broken(*told: Any, **_named: Any) -> None:
            raise RuntimeError(f"cannot handle {told!r} from {self.ADDRESS}")

        handlers = dict(rooms._HANDLERS)
        self.addCleanup(rooms._HANDLERS.update, handlers)
        signal, media = self.ws + protocol.SIGNAL_PATH, self.ws + protocol.MEDIA_PATH
        hello = {"type": "create", "v": protocol.VERSION, "name": self.NAME, "pub": self.PUB}
        async with (
            connect(signal, additional_headers=headers) as ann,
            connect(signal, additional_headers=headers) as bo,
            connect(media, additional_headers=headers) as share,
        ):
            await ann.send(json.dumps(hello))
            welcome = await receive(ann, "welcome")
            seen += [welcome["room"], welcome["resume"]]
            await ann.send(json.dumps({"type": "set_password", "auth": self.AUTH}))
            join = {**hello, "type": "join", "room": welcome["room"], "auth": self.AUTH}
            await bo.send(json.dumps(join))
            seen.append((await receive(bo, "welcome"))["resume"])
            # A chat message and a card pass through as they would.
            chat = {"type": "chat", "box": self.CHAT_BOX}
            card = {"type": "card", "to": 2, "box": self.CARD_BOX}
            await ann.send(json.dumps(chat))
            self.assertEqual((await receive(bo, "chat"))["box"], self.CHAT_BOX)
            await ann.send(json.dumps(card))
            self.assertEqual((await receive(bo, "card"))["box"], self.CARD_BOX)
            mark = {"type": "mark", "box": self.MARK_BOX}
            await ann.send(json.dumps(mark))
            self.assertEqual((await receive(bo, "mark"))["box"], self.MARK_BOX)
            ticket = {"type": "media_ticket", "sharer": 1, "kind": "screen", "role": "share"}
            await ann.send(json.dumps(ticket))
            token = (await receive(ann, "media_ticket"))["ticket"]
            seen.append(token)
            await share.send(token.encode("ascii"))
            await asyncio.wait_for(share.recv(), 5)

            # A handler, the relay's step and a socket's end each fail holding people's data.
            rooms._HANDLERS["key"] = broken
            rooms._HANDLERS["peer_signal"] = broken
            rooms._HANDLERS["chat"] = broken
            rooms._HANDLERS["card"] = broken
            rooms._HANDLERS["mark"] = broken
            await ann.send(json.dumps({"type": "key", "to": 2, "box": self.BOX}))
            await ann.send(json.dumps(chat))
            await ann.send(json.dumps(card))
            await ann.send(json.dumps(mark))
            description = {"type": "offer", "sdp": self.SDP}
            offer = {"type": "peer_signal", "to": 2, "session": 7}
            await ann.send(json.dumps({**offer, "signal": "offer", "description": description}))
            await ann.send(json.dumps({"type": "ping"}))
            await receive(ann, "pong")
            service.rooms.media._share = broken  # type: ignore[method-assign]
            header = bytes((media_relay.WIRE_VERSION, media_relay.KIND_AUDIO, 7))
            await share.send(header + self.STREAM)
            service.rooms.closed = broken  # type: ignore[method-assign]
            await bo.close()
            # asyncio and Python have their say too.
            asyncio.get_running_loop().call_soon(broken, self.NAME)
            with warnings.catch_warnings():
                warnings.simplefilter("always")
                warnings.warn(f"unclosed socket from {self.ADDRESS}", ResourceWarning, stacklevel=1)
            for _ in range(45):
                await self.get("/", headers)
            service.transport._report_limits()
            for _ in range(200):
                if out.getvalue().count("\n") >= 10:
                    break
                await asyncio.sleep(0.01)
            del service.rooms.closed  # type: ignore[method-assign]

        log = out.getvalue()
        for expected in (
            r"^ERROR: signaling message failed \(RuntimeError at rooms\.py:\d+ in _receive"
            r" < rooms\.py:\d+ in receive < transport\.py:\d+ in _handle_signal\)$",
            r"^ERROR: media relay step failed \(RuntimeError at media_relay\.py:\d+ in _receive"
            r" < media_relay\.py:\d+ in process < transport\.py:\d+ in _step\)$",
            r"^ERROR: signaling close failed \(RuntimeError at transport\.py:\d+ in"
            r" _handle_signal\)$",
            r"^ERROR: asyncio: message withheld \(base_events\.py:\d+\) \(RuntimeError at"
            r" test_privacy\.py:\d+ in broken\)$",
            r"^WARNING: py\.warnings: message withheld \(",
            r"^WARNING: visitors held back by a limit in the last minute: 1 \(requests 8,"
            r" page files 0, signaling 0, joins 0, new rooms 0, renames 0, chat messages 0,"
            r" marks 0, disk changes 0, relayed streams 0, sockets 0\)$",
        ):
            self.assertRegex(log, re.compile(expected, re.M))
        self.assertEqual(log.count("signaling message failed"), 5)
        for line in log.splitlines():
            self.assertRegex(line, f"^{LINE.pattern}$")
            self.assertIsNone(ADDRESS.search(line), line)
        for secret in seen:
            self.assertNotIn(secret, log)
            self.assertNotIn(secret.lower(), log.lower())


class RecoveryPrivacyTest(ListenerCase, ConfiguredCase):
    """The rooms folder, and the log while its disk fails, say nothing about anyone."""

    NAME = ServedPrivacyTest.NAME
    PUB = ServedPrivacyTest.PUB
    AUTH = ServedPrivacyTest.AUTH
    ADDRESS = ServedPrivacyTest.ADDRESS

    async def test_neither_the_folder_nor_the_log_says_who_was_in_a_room(self) -> None:
        folder = self.root / "rooms"
        self.values |= {
            "HYWT_SITE": "0",
            "HYWT_PROXY_HOPS": "1",
            "HYWT_ROOMS_DIR": str(folder),
        }
        out = self.configure()
        service = await self.start()
        seen = [self.NAME, self.PUB, self.AUTH, self.ADDRESS, "127.0.0.1", service.rooms.boot]

        def fail(path: Any, *_told: Any, **_named: Any) -> Any:
            raise OSError(28, f"No space left on device: {path} {self.NAME}")

        async with connect(
            self.ws + protocol.SIGNAL_PATH, additional_headers={"X-Forwarded-For": self.ADDRESS}
        ) as ann:
            hello = {"type": "create", "v": protocol.VERSION, "name": self.NAME, "pub": self.PUB}
            await ann.send(json.dumps(hello))
            welcome = await receive(ann, "welcome")
            await ann.send(json.dumps({"type": "set_password", "auth": self.AUTH}))
            ticket = (await receive(ann, "ticket"))["ticket"]
            room = service.rooms.room(welcome["room"])
            assert room is not None
            secret = (folder / "secret").read_bytes()
            seen += [welcome["room"], welcome["resume"], welcome["ticket"], ticket, room.check]
            self.assertEqual({path.name for path in folder.iterdir()}, {"secret", room.label})
            self.assertEqual(len(secret), 32)
            self.assertEqual((folder / room.label).read_bytes(), b"2")
            for text in seen:
                self.assertNotIn(text, room.label)
                self.assertNotIn(text.encode(), secret)
            with (
                mock.patch.object(tickets.os, "replace", fail),
                mock.patch.object(tickets.os, "unlink", fail),
            ):
                await ann.send(json.dumps({"type": "set_password", "auth": None}))
                await receive(ann, "room")
                await ann.send(json.dumps({"type": "ping"}))
                await receive(ann, "pong")
            seen += [room.label, secret.hex(), str(folder)]
            # And as the server starts on a folder it cannot use.
            with mock.patch.object(tickets.os, "replace", fail):
                service = await self.start()
            seen.append(service.rooms.boot)
        log = out.getvalue()
        self.assertEqual(
            log.splitlines(),
            [
                "WARNING: a room's change count could not be written or deleted",
                "WARNING: the rooms folder cannot be used, so a restart will end every room",
            ],
        )
        for text in seen:
            self.assertNotIn(text, log)


class SourceTest(unittest.TestCase):
    """The package logs only fixed sentences, and prints only what it was started with."""

    LOGGING = ("debug", "info", "warning", "error", "exception", "critical", "log")
    PRINTED = (
        "STARTUP_FAILED",
        "STARTUP_LINE.format(port=service.transport.bound_port())",
        "config.error",
        "'hywt: --set expects KEY=VALUE'",
    )

    def calls(self) -> list[tuple[str, ast.Call]]:
        found = []
        for path in sorted(PACKAGE.glob("*.py")):
            for node in ast.walk(ast.parse(path.read_text("utf-8"))):
                if isinstance(node, ast.Call):
                    found.append((path.name, node))
        return found

    def test_every_log_call_passes_a_literal_sentence(self) -> None:
        logged = 0
        for name, call in self.calls():
            function = call.func
            if not isinstance(function, ast.Attribute) or function.attr not in self.LOGGING:
                continue
            logged += 1
            where = f"{name}:{call.lineno}"
            self.assertTrue(call.args, where)
            first = call.args[0]
            self.assertIsInstance(first, ast.Constant, where)
            assert isinstance(first, ast.Constant)
            self.assertIsInstance(first.value, str, where)
            self.assertNotRegex(first.value, r"%[^d%]", where)
        self.assertGreaterEqual(logged, 5)

    def test_nothing_is_printed_or_traced_but_the_startup_lines(self) -> None:
        for name, call in self.calls():
            function = call.func
            called = ast.unparse(function)
            where = f"{name}:{call.lineno}"
            self.assertNotIn(called, ("traceback.print_exc", "traceback.format_exc"), where)
            self.assertNotIn(called, ("logging.basicConfig", "pprint", "breakpoint"), where)
            if called == "print":
                self.assertEqual(name, "app.py", where)
                self.assertIn(ast.unparse(call.args[0]), self.PRINTED, where)


if __name__ == "__main__":
    unittest.main()
