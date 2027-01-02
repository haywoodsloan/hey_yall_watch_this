"""Feedback: what a note may be, the issue it makes, and posting it, to a stand-in for GitHub."""

from __future__ import annotations

import asyncio
import base64
import http.server
import json
import re
import shutil
import subprocess
import tempfile
import threading
import unittest
import unittest.mock
from dataclasses import replace
from pathlib import Path
from typing import Any

from hywt import feedback, protocol
from hywt.feedback import Note, app_word, issue, read_note
from hywt.limits import UNLIMITED, Allowance
from websockets.asyncio.client import connect
from websockets.exceptions import InvalidStatus

from .test_privacy import ConfiguredCase
from .test_transport import ListenerCase

APP = "1234567"
URL = f"https://github.com/{protocol.FEEDBACK_REPO}/issues/7"
WRITTEN = "The picture froze.\nIt came back after a minute."


def note(**changes: Any) -> dict[str, Any]:
    return {"kind": "problem", "text": WRITTEN, "details": "Chrome 159 on Windows", **changes}


def make_key(folder: Path) -> Path:
    """A key file as the machine's setup script writes it: the app's id, then the key."""
    made = subprocess.run(
        ["openssl", "genrsa", "-traditional", "2048"], capture_output=True, check=True, text=True
    )
    path = folder / "feedback.key"
    path.write_text(f"{APP}\n{made.stdout}", "ascii")
    return path


class NoteTest(unittest.TestCase):
    def test_a_note_is_a_kind_what_was_written_and_the_details(self) -> None:
        self.assertEqual(read_note(note()), Note("problem", WRITTEN, "Chrome 159 on Windows"))
        self.assertIsNotNone(read_note(note(kind="idea", details="")))

    def test_anything_else_is_none(self) -> None:
        for bad in (
            {},
            {"kind": "problem", "text": "Hi"},
            note(extra=1),
            note(kind="bug"),
            note(kind=["problem"]),
            note(text=7),
            note(details=None),
            note(text=" \n\t "),
            note(text="\u200b\u202e"),
            note(text="a" * (protocol.MAX_FEEDBACK_LENGTH + 1)),
            note(details="a" * (protocol.MAX_FEEDBACK_DETAILS + 1)),
        ):
            self.assertIsNone(read_note(bad), str(bad)[:80])

    def test_controls_and_marks_that_turn_the_text_are_left_out_and_lines_stay(self) -> None:
        read = read_note(note(text="\r\n\x07one\u202e\r\n\r\n\ttwo \ud800\n"))
        assert read is not None
        self.assertEqual(read.text, "one\n\n    two")


class IssueTest(unittest.TestCase):
    def test_the_title_is_the_first_line_and_the_label_its_kind(self) -> None:
        made = issue(Note("problem", "\n  The   picture froze.\nAgain.", ""))
        self.assertEqual((made["title"], made["labels"]), ("The picture froze.", ["bug"]))
        self.assertEqual(issue(Note("idea", "More colors", ""))["labels"], ["feedback"])
        long = issue(Note("idea", "word " * 40, ""))["title"]
        self.assertTrue(len(long) <= feedback.MAX_TITLE and long.endswith("word…"), long)

    def test_everything_written_is_inside_a_fence_it_cannot_close(self) -> None:
        written = "@ann see #12\n```\n![x](https://e.example/x.png)\n`````\n</details><b>"
        body = issue(Note("problem", written, "```\n@bo"))["body"]
        first, second = re.findall(r"^(`{3,})text\n(.*?)\n\1$", body, re.M | re.S)
        self.assertEqual(first, ("`" * 6, written))
        self.assertEqual(second, ("`" * 4, "```\n@bo"))
        outside = body.replace(written, "").replace("```\n@bo", "")
        self.assertNotIn("@", outside)
        self.assertIn("<summary>Connection details</summary>", outside)

    def test_a_title_mentions_nobody(self) -> None:
        title = issue(Note("problem", "@ann broke #12", ""))["title"]
        self.assertEqual(title, "@\u200bann broke #\u200b12")

    def test_long_lines_are_broken_and_no_details_leave_no_box(self) -> None:
        body = issue(Note("idea", "word " * 100 + "\n" + "x" * 300, ""))["body"]
        self.assertNotIn("<details>", body)
        lines = body.split("\n")
        self.assertIn("x" * 300, lines)
        self.assertLessEqual(max(len(line) for line in lines if "xx" not in line), 100)


class AppWordTest(unittest.TestCase):
    def test_the_key_signs_who_the_app_is_for_less_than_ten_minutes(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            key = make_key(Path(folder))
            said, _, signature = app_word(key, 1000.5).rpartition(".")
            head, claims = (
                json.loads(base64.urlsafe_b64decode(part + "==")) for part in said.split(".")
            )
            self.assertEqual(head, {"alg": "RS256", "typ": "JWT"})
            self.assertEqual(claims, {"iss": APP, "iat": 940, "exp": 1480})
            public, signed = Path(folder) / "public", Path(folder) / "signed"
            subprocess.run(
                ["openssl", "rsa", "-in", key, "-pubout", "-out", public],
                check=True,
                capture_output=True,
            )
            signed.write_bytes(base64.urlsafe_b64decode(signature + "=="))
            subprocess.run(
                ["openssl", "dgst", "-sha256", "-verify", public, "-signature", signed],
                input=said.encode("ascii"),
                check=True,
                capture_output=True,
            )


class FakeGitHub:
    """Answers the three requests a note takes, and remembers them."""

    def __init__(self) -> None:
        self.asked: list[tuple[str, str, str, Any]] = []
        self.status = 201
        fake = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def answer(self) -> None:
                size = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(size)) if size else None
                word = self.headers["Authorization"]
                fake.asked.append((self.command, self.path, word, body))
                told = {
                    "installation": {"id": 99},
                    "access_tokens": {"token": "passCANARY"},
                    "issues": {"html_url": URL},
                }[self.path.rsplit("/", 1)[1]]
                self.send_response(fake.status)
                self.end_headers()
                self.wfile.write(json.dumps(told).encode("utf-8"))

            do_GET = do_POST = answer

            def log_message(self, *_args: object) -> None:
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@unittest.skipUnless(shutil.which("openssl"), "needs openssl")
class PostTest(ListenerCase, ConfiguredCase):
    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        (self.root / "index.html").write_text("<!doctype html>", "utf-8")
        self.github = FakeGitHub()
        self.addCleanup(self.github.close)
        self.key = make_key(self.root)
        self.values["HYWT_FEEDBACK_KEY_FILE"] = str(self.key)
        self.values["HYWT_FEEDBACK_API"] = self.github.url

    async def send(self, message: Any) -> dict[str, Any]:
        async with connect(self.ws + protocol.FEEDBACK_PATH) as socket:
            await socket.send(message if isinstance(message, str) else json.dumps(message))
            return dict(json.loads(await socket.recv()))

    async def test_a_note_becomes_an_issue_and_the_page_gets_its_address(self) -> None:
        await self.start()
        self.assertEqual(await self.send(note()), {"url": URL})
        place, passed, posted = self.github.asked
        repo = f"/repos/{protocol.FEEDBACK_REPO}"
        self.assertEqual(place[:2], ("GET", f"{repo}/installation"))
        self.assertEqual(passed[:2], ("POST", "/app/installations/99/access_tokens"))
        self.assertEqual(passed[3], {"permissions": {"issues": "write"}})
        self.assertEqual(posted[:3], ("POST", f"{repo}/issues", "Bearer passCANARY"))
        self.assertEqual(posted[3], issue(Note("problem", WRITTEN, "Chrome 159 on Windows")))

    async def test_without_a_key_it_is_closed_until_the_key_comes(self) -> None:
        kept = self.key.rename(self.root / "later")
        await self.start()
        self.assertEqual(await self.send(note()), {"error": "feedback_closed"})
        kept.rename(self.key)
        self.assertEqual(await self.send(note()), {"url": URL})
        del self.values["HYWT_FEEDBACK_KEY_FILE"]
        await self.start()
        self.assertEqual(await self.send(note()), {"error": "feedback_closed"})

    async def test_what_is_no_note_is_refused_and_costs_nothing(self) -> None:
        await self.start(replace(UNLIMITED, feedback=Allowance(1, 0)))
        for bad in ("", "[]", "{", note(kind="spam")):
            self.assertEqual(await self.send(bad), {"error": "feedback_invalid"})
        self.assertEqual(await self.send(note()), {"url": URL})

    async def test_a_visitor_and_the_site_have_an_allowance_each(self) -> None:
        for policy in (
            replace(UNLIMITED, feedback=Allowance(2, 0)),
            replace(UNLIMITED, feedback_all=Allowance(2, 0)),
        ):
            service = await self.start(policy)
            told = [await self.send(note()) for _ in range(3)]
            self.assertEqual(told, [{"url": URL}] * 2 + [{"error": "feedback_too_often"}])
            self.assertEqual(service.limits.stats()["refused_feedback"], 1)
        self.assertEqual(len(self.github.asked), 2 * 2 * 3)

    async def test_what_github_refuses_is_logged_without_a_word_of_it(self) -> None:
        out = self.configure()
        await self.start()
        self.github.status = 403
        self.assertEqual(await self.send(note()), {"error": "feedback_failed"})
        await asyncio.to_thread(self.github.close)
        self.assertEqual(await self.send(note()), {"error": "feedback_failed"})
        # A step of the loop that took long gets a line from asyncio, as the machine decides.
        slow = "WARNING: asyncio: message withheld"
        refused, lost = [line for line in out.getvalue().splitlines() if slow not in line]
        self.assertRegex(
            refused,
            r"^ERROR: GitHub did not take feedback and answered 403 \(HTTPError at"
            r" feedback\.py:\d+ in _ask < feedback\.py:\d+ in _post < feedback\.py:\d+ in"
            r" receive\)$",
        )
        self.assertRegex(lost, r"^ERROR: feedback was not posted \(URLError at feedback\.py:")

    async def test_another_sites_page_cannot_send_any(self) -> None:
        await self.start(HYWT_ALLOWED_ORIGINS="https://ours.example")
        with self.assertRaises(InvalidStatus):
            async with connect(self.ws + protocol.FEEDBACK_PATH, origin="https://x.example"):
                pass

    async def test_a_socket_that_says_nothing_is_closed_and_let_go(self) -> None:
        service = await self.start()
        with unittest.mock.patch("hywt.transport.FEEDBACK_WAIT_SECONDS", 0.05):
            async with connect(self.ws + protocol.FEEDBACK_PATH) as socket:
                await socket.wait_closed()
        self.assertEqual(service.limits.stats()["visitors"], 0)


if __name__ == "__main__":
    unittest.main()
