"""The real listener: static files, signaling and the relay over actual WebSockets."""

from __future__ import annotations

import asyncio
import json
import tempfile
import unittest
import urllib.error
import urllib.request
from dataclasses import replace
from pathlib import Path
from typing import Any

from hywt import media_relay, protocol, rooms
from hywt.app import Service
from hywt.config import from_environment
from hywt.limits import UNLIMITED, Allowance, Policy
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

PUB = "A" * protocol.PUBLIC_KEY_LENGTH
ACCEPTED = bytes((media_relay.WIRE_VERSION, media_relay.KIND_ACCEPTED))


def fetch(url: str, headers: dict[str, str] | None = None) -> tuple[int, dict[str, str], bytes]:
    request = urllib.request.Request(url, headers=headers or {})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=5) as response:
            return response.status, dict(response.headers.items()), response.read()
    except urllib.error.HTTPError as error:
        return error.code, dict(error.headers.items()), error.read()


def create(name: str) -> dict[str, Any]:
    return {"type": "create", "v": protocol.VERSION, "name": name, "pub": PUB}


async def receive(socket: ClientConnection, type_name: str) -> dict[str, Any]:
    """The next signaling message of `type_name`."""
    while True:
        message = json.loads(await asyncio.wait_for(socket.recv(), 5))
        if message.get("type") == type_name:
            return message


class ListenerCase(unittest.IsolatedAsyncioTestCase):
    """A site folder and the real server listening on a free port."""

    service: Service | None = None

    async def asyncSetUp(self) -> None:
        self.folder = tempfile.TemporaryDirectory()
        self.root = Path(self.folder.name)
        self.values = {
            "HYWT_PORT": "0",
            "HYWT_BIND_ADDRESS": "127.0.0.1",
            "HYWT_WEB_ROOT": str(self.root),
        }

    async def start(self, policy: Policy | None = None, **extra: str) -> Service:
        """Starts the server, in place of any this case already runs."""
        if self.service is not None:
            await self.service.stop()
        config = from_environment({**self.values, **extra})
        self.assertEqual(config.error, "")
        self.service = Service(config, policy=policy)
        self.assertTrue(await self.service.start())
        self.port = self.service.transport.bound_port()
        self.http = f"http://127.0.0.1:{self.port}"
        self.ws = f"ws://127.0.0.1:{self.port}"
        return self.service

    async def asyncTearDown(self) -> None:
        if self.service is not None:
            await self.service.stop()
        self.folder.cleanup()

    async def get(self, path: str, headers: dict[str, str] | None = None) -> Any:
        return await asyncio.to_thread(fetch, self.http + path, headers)

    async def eventually(self, settled: Any) -> None:
        """Waits for something the server does a moment after a socket closes."""
        for _ in range(200):
            if settled():
                return
            await asyncio.sleep(0.01)
        self.fail("the server did not settle")


class TransportTest(ListenerCase):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        (self.root / "index.html").write_text("<!doctype html><title>page</title>", "utf-8")
        (self.root / "js").mkdir()
        # As bytes: written as text, Windows would turn the line ending into two bytes.
        (self.root / "js" / "main.js").write_bytes(b"export const one = 1;\n")
        (self.root / "notes.exe").write_bytes(b"MZ")
        await self.start()

    async def test_the_page_and_its_files_are_served_with_security_headers(self) -> None:
        status, headers, body = await self.get("/")
        self.assertEqual(status, 200)
        self.assertIn(b"<title>page</title>", body)
        self.assertEqual(headers["Content-Type"], "text/html; charset=utf-8")
        self.assertIn("script-src 'self'", headers["Content-Security-Policy"])
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        status, headers, body = await self.get("/js/main.js?v=2")
        self.assertEqual((status, body), (200, b"export const one = 1;\n"))
        self.assertEqual(headers["Content-Type"], "text/javascript; charset=utf-8")
        status, _headers, body = await self.get("/js/main.js", {"If-None-Match": headers["ETag"]})
        self.assertEqual((status, body), (304, b""))

    async def test_anything_else_is_not_found(self) -> None:
        for path in (
            "/missing.js",
            "/notes.exe",
            "/../etc/passwd",
            "/js/",
            "/js/%2e%2e/index.html",
        ):
            status, _headers, _body = await self.get(path)
            self.assertEqual(status, 404, path)

    async def test_a_server_whose_page_is_hosted_elsewhere_serves_no_files(self) -> None:
        await self.start(HYWT_SITE="0", HYWT_WEB_ROOT="/nonexistent")
        for path in ("/", "/index.html", "/js/main.js"):
            status, _headers, _body = await self.get(path)
            self.assertEqual(status, 404, path)
        status, _headers, body = await self.get("/healthz")
        self.assertEqual((status, json.loads(body)["rooms"]), (200, 0))
        async with connect(self.ws + protocol.SIGNAL_PATH) as socket:
            await socket.send(json.dumps(create("Ana")))
            self.assertEqual((await receive(socket, "welcome"))["id"], 1)

    async def test_a_welcome_carries_a_pass_to_the_turn_server_when_there_is_one(self) -> None:
        secret = self.root / "turn.secret"
        secret.write_text("0123456789abcdef0123456789abcdef\n", "ascii")
        await self.start(
            HYWT_STUN_URLS="stun:relay.example:3478",
            HYWT_TURN_URLS="turn:relay.example:3478?transport=udp",
            HYWT_TURN_SECRET_FILE=str(secret),
        )
        passes = []
        for name in ("Ana", "Ben"):
            async with connect(self.ws + protocol.SIGNAL_PATH) as socket:
                await socket.send(json.dumps(create(name)))
                ice = (await receive(socket, "welcome"))["ice"]
            self.assertEqual(ice[0], {"urls": ["stun:relay.example:3478"]})
            self.assertEqual(ice[1]["urls"], ["turn:relay.example:3478?transport=udp"])
            passes.append((ice[1]["username"], ice[1]["credential"]))
        # Each welcome has a pass of its own, and none of them is the secret.
        self.assertNotEqual(passes[0], passes[1])
        self.assertNotIn("0123456789abcdef", json.dumps(passes))

    async def test_the_health_check_counts_rooms(self) -> None:
        status, _headers, body = await self.get("/healthz")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["rooms"], 0)

    async def test_the_health_check_gives_counts_and_nothing_else(self) -> None:
        async with connect(self.ws + protocol.SIGNAL_PATH) as ann:
            await ann.send(
                json.dumps({"type": "create", "v": protocol.VERSION, "name": "Ann", "pub": PUB})
            )
            await receive(ann, "welcome")
            _status, _headers, body = await self.get("/healthz")
        stats = json.loads(body)
        self.assertEqual((stats["rooms"], stats["members"], stats["visitors"]), (1, 1, 1))
        for name, value in stats.items():
            self.assertRegex(name, r"^[a-z_]+$")
            self.assertIs(type(value), int, name)

    async def test_two_members_meet_and_stream_through_the_relay(self) -> None:
        async with (
            connect(self.ws + protocol.SIGNAL_PATH) as ann,
            connect(self.ws + protocol.SIGNAL_PATH) as bo,
        ):
            await ann.send(
                json.dumps({"type": "create", "v": protocol.VERSION, "name": "Ann", "pub": PUB})
            )
            room = (await receive(ann, "welcome"))["room"]
            await bo.send(
                json.dumps(
                    {"type": "join", "v": protocol.VERSION, "room": room, "name": "Bo", "pub": PUB}
                )
            )
            self.assertEqual((await receive(bo, "welcome"))["id"], 2)
            self.assertEqual((await receive(ann, "member_joined"))["member"]["name"], "Bo")

            ticket = {"type": "media_ticket", "sharer": 1, "kind": "screen"}
            await ann.send(json.dumps({**ticket, "role": "share"}))
            share_ticket = (await receive(ann, "media_ticket"))["ticket"]
            async with connect(self.ws + protocol.MEDIA_PATH) as share:
                await share.send(share_ticket.encode("ascii"))
                accepted = await asyncio.wait_for(share.recv(), 5)
                self.assertEqual(accepted[:2], ACCEPTED)
                self.assertTrue((await receive(bo, "stream"))["on"])

                await bo.send(json.dumps({**ticket, "role": "watch"}))
                watch_ticket = (await receive(bo, "media_ticket"))["ticket"]
                async with connect(self.ws + protocol.MEDIA_PATH) as watch:
                    await watch.send(watch_ticket.encode("ascii"))
                    self.assertEqual((await asyncio.wait_for(watch.recv(), 5))[:2], ACCEPTED)
                    whole = media_relay.FLAG_WHOLE
                    config = (
                        bytes((media_relay.WIRE_VERSION, media_relay.KIND_CONFIG, whole)) + b"c"
                    )
                    frame = bytes(
                        (
                            media_relay.WIRE_VERSION,
                            media_relay.KIND_VIDEO,
                            whole | media_relay.FLAG_KEY,
                        )
                    ) + bytes(2000)
                    await share.send(config)
                    await share.send(frame)
                    got: list[bytes] = []
                    while frame not in got:
                        packet = await asyncio.wait_for(watch.recv(), 5)
                        assert isinstance(packet, bytes)
                        got.append(packet)
                    self.assertIn(config, got)
            self.assertFalse((await receive(bo, "stream"))["on"])

    async def test_a_bad_ticket_closes_the_media_socket(self) -> None:
        async with connect(self.ws + protocol.MEDIA_PATH) as socket:
            await socket.send(b"not-a-ticket")
            with self.assertRaises(ConnectionClosed) as raised:
                await asyncio.wait_for(socket.recv(), 5)
            self.assertEqual(raised.exception.rcvd.code, media_relay.CLOSE_TICKET)

    async def test_a_page_reload_says_goodbye_so_the_member_leaves_at_once(self) -> None:
        async with connect(self.ws + protocol.SIGNAL_PATH) as ann:
            await ann.send(
                json.dumps({"type": "create", "v": protocol.VERSION, "name": "Ann", "pub": PUB})
            )
            room = (await receive(ann, "welcome"))["room"]
            bo = await connect(self.ws + protocol.SIGNAL_PATH)
            await bo.send(
                json.dumps(
                    {"type": "join", "v": protocol.VERSION, "room": room, "name": "Bo", "pub": PUB}
                )
            )
            await receive(bo, "welcome")
            await bo.close(protocol.LEAVE_CLOSE_CODE)
            self.assertEqual((await receive(ann, "member_left"))["id"], 2)

    async def test_an_origin_list_refuses_other_sites(self) -> None:
        await self.start(HYWT_ALLOWED_ORIGINS="https://watch.example/")
        with self.assertRaises(InvalidStatus):
            async with connect(self.ws + protocol.SIGNAL_PATH, origin="https://evil.example"):
                pass
        async with connect(self.ws + protocol.SIGNAL_PATH, origin="https://watch.example") as ok:
            await ok.send(json.dumps({"type": "ping"}))
            self.assertEqual(json.loads(await asyncio.wait_for(ok.recv(), 5)), {"type": "pong"})


class RecoveryTransportTest(ListenerCase):
    """Rooms that come back after the real server stops and starts."""

    PUBS = tuple(letter * protocol.PUBLIC_KEY_LENGTH for letter in "AB")

    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self.rooms_dir = self.root / "rooms"
        self.values |= {"HYWT_SITE": "0", "HYWT_ROOMS_DIR": str(self.rooms_dir)}

    def counts(self) -> dict[str, str]:
        return {
            path.name: path.read_text("ascii")
            for path in self.rooms_dir.iterdir()
            if path.name != "secret"
        }

    async def enter(self, socket: ClientConnection, pub: str, **extra: str) -> dict[str, Any]:
        hello = {"v": protocol.VERSION, "name": "Ann", "pub": pub, **extra}
        kind = "join" if "room" in extra else "create"
        await socket.send(json.dumps({"type": kind, **hello}))
        return await receive(socket, "welcome")

    async def test_a_stop_is_said_and_two_restarts_in_a_row_bring_the_room_back(self) -> None:
        service = await self.start()
        told: list[dict[str, Any]] = [{}, {}]
        room, counts = "", {}
        for turn in range(3):
            self.assertEqual(service.rooms.store.counts, counts)
            url = self.ws + protocol.SIGNAL_PATH
            async with connect(url) as ann, connect(url) as bo:
                for number, socket in enumerate((ann, bo)):
                    extra = {"room": room} if room else {}
                    if turn:
                        extra["ticket"] = told[number]["ticket"]
                    told[number] = await self.enter(socket, self.PUBS[number], **extra)
                    self.assertEqual(told[number]["id"], number + 1)
                    self.assertEqual(told[number]["restored"], turn > 0)
                    room = told[number]["room"]
                counts = {label: int(count) for label, count in self.counts().items()}
                self.assertEqual(list(counts.values()), [1])
                service = await self.start()
                for socket in (ann, bo):
                    await receive(socket, "stopping")
                    with self.assertRaises(ConnectionClosed) as closed:
                        await asyncio.wait_for(socket.recv(), 5)
                    self.assertEqual(closed.exception.rcvd.code, rooms.CLOSE_STOPPING)

    async def test_entries_go_after_the_recovery_time_with_nobody_connected(self) -> None:
        await self.start()
        async with connect(self.ws + protocol.SIGNAL_PATH) as ann:
            await self.enter(ann, PUB)
            service = await self.start()
        self.assertEqual(len(self.counts()), 1)
        clock = service.rooms.clock
        service.rooms.clock = lambda: clock() + protocol.RECOVERY_MS
        await self.eventually(lambda: not self.counts())
        self.assertFalse(service.rooms.needs_ticking())


class LimitedTransportTest(ListenerCase):
    """One visitor is held to its allowances over real sockets, and the rest carry on."""

    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        (self.root / "index.html").write_bytes(b"x" * 1000)
        self.values["HYWT_PROXY_HOPS"] = "1"

    def forwarded(self, address: str) -> dict[str, str]:
        return {"X-Forwarded-For": address}

    async def test_a_visitor_out_of_requests_gets_429_and_nothing_else(self) -> None:
        service = await self.start(replace(UNLIMITED, requests=Allowance(3, 0)))
        ann, bo = self.forwarded("198.51.100.1"), self.forwarded("198.51.100.2")
        for _ in range(3):
            self.assertEqual((await self.get("/", ann))[0], 200)
        for path in ("/", "/healthz", "/missing"):
            status, headers, body = await self.get(path, ann)
            self.assertEqual((status, body), (429, b""), path)
            self.assertEqual(headers["Retry-After"], "10")
            self.assertNotIn("Content-Security-Policy", headers)
        with self.assertRaises(InvalidStatus) as refused:
            async with connect(self.ws + protocol.SIGNAL_PATH, additional_headers=ann):
                pass
        self.assertEqual(refused.exception.response.status_code, 429)
        # Bo, at another address, is served, and nothing Ann writes into the header changes
        # whose request the proxy says it is.
        self.assertEqual((await self.get("/", bo))[0], 200)
        self.assertEqual(
            (await self.get("/", self.forwarded("198.51.100.2, 198.51.100.1")))[0], 429
        )
        self.assertEqual(
            (await self.get("/", self.forwarded("198.51.100.1, 198.51.100.2")))[0], 200
        )
        self.assertEqual(service.limits.stats()["refused_requests"], 5)

    async def test_the_hosts_own_health_check_is_answered_whatever_was_spent(self) -> None:
        # Refused three times, Azure's probe would restart the server and end every room.
        await self.start(replace(UNLIMITED, requests=Allowance(2, 0)))
        for _ in range(2):
            self.assertEqual((await self.get("/"))[0], 200)
        self.assertEqual((await self.get("/"))[0], 429)
        for _ in range(5):
            self.assertEqual((await self.get("/healthz"))[0], 200)
        # Through the proxy it is a visitor's request like any other.
        ann = self.forwarded("198.51.100.1")
        self.assertEqual([(await self.get("/healthz", ann))[0] for _ in range(3)], [200, 200, 429])

    async def test_the_sites_files_are_counted_by_their_bytes_and_a_304_is_free(self) -> None:
        await self.start(replace(UNLIMITED, page_bytes=Allowance(2500, 0)))
        ann = self.forwarded("198.51.100.1")
        status, headers, body = await self.get("/", ann)
        self.assertEqual((status, len(body)), (200, 1000))
        for _ in range(20):
            cached = await self.get("/", {**ann, "If-None-Match": headers["ETag"]})
            self.assertEqual(cached[0], 304)
        self.assertEqual((await self.get("/", ann))[0], 200)
        self.assertEqual((await self.get("/", ann))[0], 429)
        self.assertEqual((await self.get("/healthz", ann))[0], 200)
        self.assertEqual((await self.get("/", self.forwarded("198.51.100.2")))[0], 200)

    async def test_a_visitor_holds_only_so_many_signaling_sockets(self) -> None:
        service = await self.start(replace(UNLIMITED, signal_sockets=2))
        ann, bo = self.forwarded("198.51.100.1"), self.forwarded("198.51.100.2")
        url = self.ws + protocol.SIGNAL_PATH
        async with (
            connect(url, additional_headers=ann) as one,
            connect(url, additional_headers=ann),
        ):
            async with connect(url, additional_headers=ann) as third:
                refusal = json.loads(await asyncio.wait_for(third.recv(), 5))
                self.assertEqual(
                    refusal,
                    {
                        "type": "error",
                        "reason": "slow_down",
                        "fatal": True,
                        "boot": service.rooms.boot,
                    },
                )
                with self.assertRaises(ConnectionClosed) as closed:
                    await asyncio.wait_for(third.recv(), 5)
                self.assertEqual(closed.exception.rcvd.code, rooms.CLOSE_REFUSED)
            async with connect(url, additional_headers=bo) as other:
                await other.send(json.dumps({"type": "ping"}))
                self.assertEqual(
                    json.loads(await asyncio.wait_for(other.recv(), 5))["type"], "pong"
                )
            await one.close()
            async with connect(url, additional_headers=ann) as again:
                await again.send(json.dumps({"type": "ping"}))
                self.assertEqual(
                    json.loads(await asyncio.wait_for(again.recv(), 5))["type"], "pong"
                )
        await self.eventually(lambda: service.limits.stats()["visitors"] == 0)

    async def test_a_visitor_holds_only_so_many_relay_sockets(self) -> None:
        await self.start(replace(UNLIMITED, media_sockets=1))
        ann, bo = self.forwarded("198.51.100.1"), self.forwarded("198.51.100.2")
        url = self.ws + protocol.MEDIA_PATH
        async with connect(url, additional_headers=ann):
            with self.assertRaises(InvalidStatus) as refused:
                async with connect(url, additional_headers=ann):
                    pass
            self.assertEqual(refused.exception.response.status_code, 429)
            async with connect(url, additional_headers=bo):
                pass
        async with connect(url, additional_headers=ann):
            pass

    async def test_relayed_bytes_are_counted_against_the_address_they_go_to(self) -> None:
        await self.start(replace(UNLIMITED, relay=Allowance(5000, 0)))
        ann, bo = self.forwarded("198.51.100.1"), self.forwarded("198.51.100.2")
        signal, media = self.ws + protocol.SIGNAL_PATH, self.ws + protocol.MEDIA_PATH
        hello = {"type": "create", "v": protocol.VERSION, "name": "Ann", "pub": PUB}
        ticket = {"type": "media_ticket", "sharer": 1, "kind": "screen"}
        async with (
            connect(signal, additional_headers=ann) as ann_room,
            connect(signal, additional_headers=bo) as bo_room,
            connect(media, additional_headers=ann) as share,
            connect(media, additional_headers=bo) as watch,
        ):
            await ann_room.send(json.dumps(hello))
            room = (await receive(ann_room, "welcome"))["room"]
            await bo_room.send(json.dumps({**hello, "type": "join", "room": room, "name": "Bo"}))
            await receive(bo_room, "welcome")
            await ann_room.send(json.dumps({**ticket, "role": "share"}))
            await share.send((await receive(ann_room, "media_ticket"))["ticket"].encode("ascii"))
            await asyncio.wait_for(share.recv(), 5)
            await bo_room.send(json.dumps({**ticket, "role": "watch"}))
            await watch.send((await receive(bo_room, "media_ticket"))["ticket"].encode("ascii"))
            await asyncio.wait_for(watch.recv(), 5)
            flags = media_relay.FLAG_WHOLE | media_relay.FLAG_KEY
            frame = bytes((media_relay.WIRE_VERSION, media_relay.KIND_VIDEO, flags)) + bytes(3000)
            await share.send(frame)
            await share.send(frame)
            with self.assertRaises(ConnectionClosed) as closed:
                while True:
                    await asyncio.wait_for(watch.recv(), 5)
            self.assertEqual(closed.exception.rcvd.code, media_relay.CLOSE_CAPACITY)
            # Bo is told there is no ticket; Ann, who only shares, keeps her socket.
            await bo_room.send(json.dumps({**ticket, "role": "watch"}))
            self.assertEqual((await receive(bo_room, "media_ticket"))["reason"], "capacity")
            await share.send(frame)
            await ann_room.send(json.dumps({"type": "ping"}))
            await receive(ann_room, "pong")
            self.assertEqual(share.close_code, None)

    async def test_the_default_limits_let_a_page_load_and_a_room_run(self) -> None:
        service = await self.start(Policy())
        ann = self.forwarded("198.51.100.1")
        for _ in range(40):
            self.assertEqual((await self.get("/", ann))[0], 200)
        async with connect(self.ws + protocol.SIGNAL_PATH, additional_headers=ann) as room:
            hello = {"type": "create", "v": protocol.VERSION, "name": "Ann", "pub": PUB}
            await room.send(json.dumps(hello))
            await receive(room, "welcome")
        self.assertIsNone(service.limits.report())


class ConfigTest(unittest.TestCase):
    def test_defaults_serve_the_repository_site(self) -> None:
        config = from_environment({})
        self.assertEqual(config.error, "")
        self.assertEqual(config.port, 8080)
        self.assertTrue((config.web_root / "index.html").is_file())
        self.assertEqual(len(config.ice_servers[0]["urls"]), 2)

    def test_a_bad_value_is_named(self) -> None:
        for values, word in (
            ({"HYWT_PORT": "http"}, "HYWT_PORT"),
            ({"HYWT_MAX_ROOMS": "0"}, "HYWT_MAX_ROOMS"),
            ({"HYWT_MAX_MEMBERS": "1"}, "HYWT_MAX_MEMBERS"),
            ({"HYWT_STUN_URLS": "turn:relay.example"}, "HYWT_STUN_URLS"),
            ({"HYWT_TURN_URLS": "stun:relay.example"}, "HYWT_TURN_URLS"),
            ({"HYWT_TURN_URLS": "turn:relay.example"}, "HYWT_TURN_SECRET_FILE"),
            (
                {"HYWT_TURN_URLS": "turn:relay.example", "HYWT_TURN_SECRET_FILE": "/nonexistent"},
                "HYWT_TURN_SECRET_FILE",
            ),
            ({"HYWT_WEB_ROOT": "/nonexistent"}, "HYWT_WEB_ROOT"),
            ({"HYWT_PROXY_HOPS": "9"}, "HYWT_PROXY_HOPS"),
            ({"HYWT_RELAY_PERSON_MB_PER_DAY": "lots"}, "HYWT_RELAY_PERSON_MB_PER_DAY"),
            ({"HYWT_RELAY_SERVER_MB_PER_DAY": "-1"}, "HYWT_RELAY_SERVER_MB_PER_DAY"),
        ):
            self.assertIn(word, from_environment(values).error)

    def test_no_stun_servers_is_allowed(self) -> None:
        self.assertEqual(from_environment({"HYWT_STUN_URLS": " "}).ice_servers, [])

    def test_there_is_no_turn_server_unless_one_is_named(self) -> None:
        config = from_environment({})
        self.assertEqual((config.turn_urls, config.turn_secret), ((), ""))
        self.assertIsNone(Service(config).rooms.turn)
        # A secret with no server to use it on is not read at all.
        config = from_environment({"HYWT_TURN_SECRET_FILE": "/nonexistent"})
        self.assertEqual((config.error, config.turn_secret), ("", ""))

    def test_a_turn_servers_secret_is_the_first_line_of_its_file(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            secret = Path(folder) / "turn.secret"
            values = {
                "HYWT_TURN_URLS": "turn:a.example:3478?transport=udp, turns:a.example",
                "HYWT_TURN_SECRET_FILE": str(secret),
            }
            for unusable in ("short\n", "", "sécret-that-is-long-enough\n"):
                secret.write_text(unusable, "utf-8")
                self.assertIn("HYWT_TURN_SECRET_FILE", from_environment(values).error, unusable)
            secret.write_text("0123456789abcdef0123456789abcdef\nnotes\n", "ascii")
            config = from_environment(values)
        self.assertEqual(config.error, "")
        self.assertEqual(config.turn_urls, ("turn:a.example:3478?transport=udp", "turns:a.example"))
        self.assertEqual(config.turn_secret, "0123456789abcdef0123456789abcdef")

    def test_the_site_can_be_left_to_another_host(self) -> None:
        self.assertTrue(from_environment({}).serve_site)
        config = from_environment({"HYWT_SITE": "0", "HYWT_WEB_ROOT": "/nonexistent"})
        self.assertEqual((config.error, config.serve_site), ("", False))

    def test_limits_are_on_with_a_relay_allowance_for_each_person_only(self) -> None:
        config = from_environment({})
        self.assertEqual((config.limits, config.proxy_hops), (True, 0))
        self.assertEqual((config.relay_person_mb, config.relay_server_mb), (5000, 0))
        policy = Service(config).limits.policy
        self.assertEqual(policy, Policy())
        assert policy.relay is not None
        self.assertEqual(policy.relay.burst, 15e9)
        self.assertIsNone(policy.relay_all)

    def test_the_relay_allowances_and_the_proxy_are_settings(self) -> None:
        config = from_environment(
            {
                "HYWT_PROXY_HOPS": "1",
                "HYWT_RELAY_PERSON_MB_PER_DAY": "0",
                "HYWT_RELAY_SERVER_MB_PER_DAY": "8000",
            }
        )
        service = Service(config)
        self.assertEqual(service.transport.visitors.proxy_hops, 1)
        self.assertIsNone(service.limits.policy.relay)
        assert service.limits.policy.relay_all is not None
        self.assertEqual(service.limits.policy.relay_all.burst, 48e9)

    def test_limits_can_be_turned_off(self) -> None:
        for value in ("0", "off", "false", "OFF"):
            config = from_environment({"HYWT_LIMITS": value})
            self.assertFalse(config.limits)
            self.assertEqual(Service(config).limits.policy, UNLIMITED)


if __name__ == "__main__":
    unittest.main()
