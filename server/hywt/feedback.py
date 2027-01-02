"""Feedback from the page, posted as an issue of the project on GitHub.

The page sends one note over ``protocol.FEEDBACK_PATH``: what the person wrote and, if they left
that on, their connection details. The server posts it in the name of a GitHub App, so nobody
needs a GitHub account, and answers with the issue's address. It keeps and logs nothing of it.

The app's private key is the one thing here that is secret. It may do one thing (write issues in
the one repository it is installed on) and is in a file with the app's id on the line before it
(HYWT_FEEDBACK_KEY_FILE). The file is read for each note, so it can come or change while the
server runs. Without one the page is told ``feedback_closed`` and offers GitHub's own form.

Issues are public and anyone can write a note, so what is posted can do no more than be read: it
goes into the issue as preformatted text, where GitHub follows no mention, link, or picture.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import re
import subprocess
import textwrap
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from . import protocol
from .limits import EVERYONE, FEEDBACK, FEEDBACK_ALL, Limits

_ERRORS = logging.getLogger("hywt")

GITHUB_API: str = "https://api.github.com"
# How long GitHub may take over each of a note's three requests.
GITHUB_SECONDS: float = 6.0
MAX_TITLE: int = 80
# GitHub does not wrap preformatted text, so long lines are broken here.
LINE_LENGTH: int = 100
LABELS: dict[str, str] = {"problem": "bug", "idea": "feedback"}
# GitHub takes a word for ten minutes at most, and its clock may be a little behind.
_WORD_SECONDS: int = 540
_CLOCK_SLACK_SECONDS: int = 60


@dataclass(frozen=True)
class Note:
    kind: str
    text: str
    details: str


def _clean(text: str) -> str:
    """`text` without the characters a name may not hold either (controls, and marks that turn
    the text's direction), its lines and its tabs kept."""
    lines = text.replace("\t", "    ").splitlines()
    return "\n".join(protocol.without_dropped(line).rstrip() for line in lines).strip("\n")


def read_note(message: dict[str, Any]) -> Note | None:
    """The note a message from the page holds, or None when it is not one."""
    kind, text, details = (message.get(name) for name in ("kind", "text", "details"))
    if (
        not protocol.only_keys(message, ("kind", "text", "details"))
        or kind not in protocol.FEEDBACK_KINDS
        or not isinstance(text, str)
        or not isinstance(details, str)
        or len(text) > protocol.MAX_FEEDBACK_LENGTH
        or len(details) > protocol.MAX_FEEDBACK_DETAILS
    ):
        return None
    note = Note(kind, _clean(text), _clean(details))
    return note if note.text.strip() else None


def _preformatted(text: str) -> str:
    """`text` as Markdown shows it letter for letter: a fence longer than any it holds."""
    lines: list[str] = []
    for line in text.split("\n"):
        lines += textwrap.wrap(
            line, LINE_LENGTH, break_long_words=False, break_on_hyphens=False
        ) or [""]
    fence = "`" * max(3, *(len(run) + 1 for run in ["", *re.findall("`+", text)]))
    return "\n".join([f"{fence}text", *lines, fence])


def issue(note: Note) -> dict[str, Any]:
    """The issue a note makes, as GitHub's API takes it."""
    title = " ".join(next(line for line in note.text.split("\n") if line.strip()).split())
    if len(title) > MAX_TITLE:
        title = title[: MAX_TITLE - 1].rstrip() + "…"
    # A title is not preformatted: a zero-width space keeps "@ann" and "#12" plain words.
    title = re.sub("([@#])", "\\1\u200b", title)
    parts = [_preformatted(note.text)]
    if note.details:
        parts.append(
            "<details><summary>Connection details</summary>\n\n"
            f"{_preformatted(note.details)}\n\n</details>"
        )
    parts.append("Sent with the feedback form on the site.")
    return {"title": title, "body": "\n\n".join(parts), "labels": [LABELS[note.kind]]}


def _base64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def app_word(key_file: Path, now: float) -> str:
    """The app's word for itself (a JWT), signed with its key. OpenSSL reads the key from the
    file and skips the line before it, which is the app's id."""
    app = key_file.read_text("ascii").split("\n", 1)[0].strip()
    claims = {
        "iss": app,
        "iat": int(now) - _CLOCK_SLACK_SECONDS,
        "exp": int(now) + _WORD_SECONDS - _CLOCK_SLACK_SECONDS,
    }
    said = ".".join(
        _base64url(json.dumps(part, separators=(",", ":")).encode("ascii"))
        for part in ({"alg": "RS256", "typ": "JWT"}, claims)
    )
    signed = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", str(key_file)],
        input=said.encode("ascii"),
        capture_output=True,
        check=True,
        timeout=GITHUB_SECONDS,
    )
    return f"{said}.{_base64url(signed.stdout)}"


class Feedback:
    """Takes the page's notes, within each visitor's allowance and the site's, and posts them."""

    def __init__(self, limits: Limits, key_file: Path | None, api: str = GITHUB_API) -> None:
        self.limits = limits
        self.key_file = key_file
        self.api = api

    async def receive(self, data: bytes | str, visitor: bytes) -> dict[str, str]:
        """What the page is told: the issue's `url`, or why there is none (`error`, one of
        `protocol.FEEDBACK_ERRORS`)."""
        note = read_note(protocol.decode(data))
        if note is None:
            return {"error": "feedback_invalid"}
        if self.key_file is None or not self.key_file.is_file():
            return {"error": "feedback_closed"}
        if not self.limits.has(FEEDBACK_ALL, EVERYONE):
            self.limits.refuse(FEEDBACK, visitor)
            return {"error": "feedback_too_often"}
        if not self.limits.take(FEEDBACK, visitor):
            return {"error": "feedback_too_often"}
        self.limits.use(FEEDBACK_ALL, EVERYONE, 1)
        try:
            return {"url": await asyncio.to_thread(self._post, self.key_file, note)}
        except urllib.error.HTTPError as error:
            _ERRORS.exception("GitHub did not take feedback and answered %d", error.code)
        except Exception:
            _ERRORS.exception("feedback was not posted")
        return {"error": "feedback_failed"}

    def _post(self, key_file: Path, note: Note) -> str:
        """Posts the note and returns the issue's address. Waits for GitHub: not for the loop."""
        repo = f"/repos/{protocol.FEEDBACK_REPO}"
        word = app_word(key_file, time.time())
        place = self._ask("GET", f"{repo}/installation", word)["id"]
        # A pass good for an hour, for this and nothing else the app might one day be allowed.
        token = self._ask(
            "POST",
            f"/app/installations/{int(place)}/access_tokens",
            word,
            {"permissions": {"issues": "write"}},
        )["token"]
        return str(self._ask("POST", f"{repo}/issues", token, issue(note))["html_url"])

    def _ask(
        self, method: str, path: str, word: str, body: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        asked = urllib.request.Request(
            self.api + path,
            method=method,
            data=None if body is None else json.dumps(body).encode("utf-8"),
            headers={
                "Accept": "application/vnd.github+json",
                "Authorization": f"Bearer {word}",
                "Content-Type": "application/json",
                "User-Agent": "hywt-feedback",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        with urllib.request.urlopen(asked, timeout=GITHUB_SECONDS) as answer:
            return dict(json.load(answer))
