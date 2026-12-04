"""The real listener: static files, signaling and the relay over actual WebSockets."""

from __future__ import annotations

import asyncio
import json
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from hywt import media_relay, protocol
from hywt.app import Service
from hywt.config import from_environment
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


async def receive(socket: ClientConnection, type_name: str) -> dict[str, Any]:
    """The next signaling message of `type_name`."""
    while True:
        message = json.loads(await asyncio.wait_for(socket.recv(), 5))
        if message.get("type") == type_name:
            return message


class TransportTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.folder = tempfile.TemporaryDirectory()
        root = Path(self.folder.name)
        (root / "index.html").write_text("<!doctype html><title>page</title>", "utf-8")
        (root / "js").mkdir()
        (root / "js" / "main.js").write_text("export const one = 1;\n", "utf-8")
        (root / "notes.exe").write_bytes(b"MZ")
        self.values = {
            "HYWT_PORT": "0",
            "HYWT_BIND_ADDRESS": "127.0.0.1",
            "HYWT_WEB_ROOT": str(root),
        }
        await self.start()

    async def start(self, **extra: str) -> None:
        config = from_environment({**self.values, **extra})
        self.assertEqual(config.error, "")
        self.service = Service(config)
        self.assertTrue(await self.service.start())
        self.port = self.service.transport.bound_port()
        self.http = f"http://127.0.0.1:{self.port}"
        self.ws = f"ws://127.0.0.1:{self.port}"

    async def asyncTearDown(self) -> None:
        await self.service.stop()
        self.folder.cleanup()

    async def get(self, path: str, headers: dict[str, str] | None = None) -> Any:
        return await asyncio.to_thread(fetch, self.http + path, headers)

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

    async def test_the_health_check_counts_rooms(self) -> None:
        status, _headers, body = await self.get("/healthz")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["rooms"], 0)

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
        await self.service.stop()
        await self.start(HYWT_ALLOWED_ORIGINS="https://watch.example/")
        with self.assertRaises(InvalidStatus):
            async with connect(self.ws + protocol.SIGNAL_PATH, origin="https://evil.example"):
                pass
        async with connect(self.ws + protocol.SIGNAL_PATH, origin="https://watch.example") as ok:
            await ok.send(json.dumps({"type": "ping"}))
            self.assertEqual(json.loads(await asyncio.wait_for(ok.recv(), 5)), {"type": "pong"})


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
            ({"HYWT_WEB_ROOT": "/nonexistent"}, "HYWT_WEB_ROOT"),
            ({"HYWT_RELAY_DAILY_MB": "lots"}, "HYWT_RELAY_DAILY_MB"),
            ({"HYWT_RELAY_DAILY_MB": "-1"}, "HYWT_RELAY_DAILY_MB"),
        ):
            self.assertIn(word, from_environment(values).error)

    def test_the_relay_is_not_held_back_unless_asked(self) -> None:
        config = from_environment({})
        self.assertEqual((config.relay_full_quality, config.relay_daily_mb), (True, 0))
        held = from_environment({"HYWT_RELAY_FULL_QUALITY": "0", "HYWT_RELAY_DAILY_MB": "5000"})
        self.assertEqual(held.error, "")
        self.assertEqual((held.relay_full_quality, held.relay_daily_mb), (False, 5000))
        stats = Service(held).rooms.stats()
        self.assertEqual((stats["media_daily_bytes"], stats["media_spent"]), (5_000_000_000, 0))

    def test_no_stun_servers_is_allowed(self) -> None:
        self.assertEqual(from_environment({"HYWT_STUN_URLS": " "}).ice_servers, [])


if __name__ == "__main__":
    unittest.main()
