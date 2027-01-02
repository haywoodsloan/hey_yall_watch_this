"""The browser mirrors the signaling constants by hand; this fails when the two drift."""

from __future__ import annotations

import json
import re
from pathlib import Path

from hywt import media_relay, protocol

WEB = Path(__file__).resolve().parents[2] / "web" / "js"
# Names both sides are held to: see the file's own note.
NAMES = Path(__file__).resolve().parents[2] / "tests" / "names.json"
MIRRORED = (
    "VERSION",
    "SIGNAL_PATH",
    "MEDIA_PATH",
    "FEEDBACK_PATH",
    "STREAM_KINDS",
    "MIN_ROOM_CODE_LENGTH",
    "MAX_ROOM_CODE_LENGTH",
    "ROOM_CODE_ALPHABET",
    "MAX_NAME_LENGTH",
    "NAME_DROPPED",
    "NAME_SPACES",
    "NAME_UNSEEN",
    "PUBLIC_KEY_LENGTH",
    "AUTH_LENGTH",
    "MAX_KEY_BOX_LENGTH",
    "MAX_CHAT_BOX_LENGTH",
    "MAX_TEXT_BOX_LENGTH",
    "CHAT_BURST",
    "CHAT_PER_SECOND",
    "MAX_CARD_BOX_LENGTH",
    "MAX_MEMBER_ID",
    "MAX_MARK_BOX_LENGTH",
    "MARKS_BURST",
    "MARKS_PER_SECOND",
    "PING_INTERVAL_MS",
    "SOCKET_TIMEOUT_MS",
    "RESUME_GRACE_MS",
    "LEAVE_CLOSE_CODE",
    "RENAME_ERRORS",
    "OWNER_ERRORS",
    "KICK_ERRORS",
    "KICKED",
    "CHAT_ERRORS",
    "MARK_ERRORS",
    "FEEDBACK_KINDS",
    "FEEDBACK_ERRORS",
    "FEEDBACK_REPO",
    "MAX_FEEDBACK_LENGTH",
    "MAX_FEEDBACK_DETAILS",
)


def _constants(path: Path) -> dict[str, object]:
    """Every `export const NAME = <number, string, strings added up or list of strings>;` in a
    module."""
    found: dict[str, object] = {}
    for name, value in re.findall(r"^export const ([A-Z_]+) = ([^;]+);$", path.read_text(), re.M):
        if re.fullmatch(r"\d+", value):
            found[name] = int(value)
        elif re.fullmatch(r"'[^']*'(\s*\+ '[^']*')*", value):
            found[name] = "".join(re.findall(r"'([^']*)'", value))
        elif re.fullmatch(r"\[('[^']*'(,\s+)?)*\]", value):
            found[name] = tuple(re.findall(r"'([^']*)'", value))
    return found


def test_the_page_mirrors_the_servers_protocol_constants() -> None:
    page = _constants(WEB / "net" / "protocol.js")
    for name in MIRRORED:
        assert name in page, f"web/js/net/protocol.js lost {name}"
        assert page[name] == getattr(protocol, name), name


def test_every_reason_the_server_can_refuse_someone_for_has_words_for_the_person() -> None:
    text = (WEB / "net" / "protocol.js").read_text()
    table = text[text.index("export const ERROR_TEXT = {") :]
    worded = set(re.findall(r"^\t([a-z_]+): ", table, re.M))
    assert set(protocol.JOIN_ERRORS) <= worded
    assert set(protocol.RENAME_ERRORS) <= worded
    assert set(protocol.OWNER_ERRORS) <= worded
    assert set(protocol.KICK_ERRORS) <= worded
    assert set(protocol.CHAT_ERRORS) <= worded
    assert set(protocol.MARK_ERRORS) <= worded
    assert set(protocol.FEEDBACK_ERRORS) <= worded
    assert {"rate", "unreachable", protocol.KICKED} <= worded


def test_the_server_takes_every_name_the_page_would_send_and_no_other() -> None:
    listed = json.loads(NAMES.read_text())
    assert len(listed["names"]) > 20
    for case in listed["names"]:
        typed, clean = case["typed"], case["clean"]
        assert protocol.valid_name(clean) == (clean != ""), case["why"]
        assert protocol.valid_name(typed) == (typed == clean != ""), case["why"]
    for name in (*listed["refused"], None, 7, ["Ann"], b"Ann"):
        assert not protocol.valid_name(name), repr(name)


def test_a_name_is_judged_by_the_lists_and_not_by_this_pythons_unicode_tables() -> None:
    # Every character but the listed ones makes a name, assigned in this Python's tables or not.
    def listed(ranges: str) -> set[int]:
        spans = [[int(end, 16) for end in span.split("-")] for span in ranges.split()]
        return {point for span in spans for point in range(span[0], span[-1] + 1)}

    barred = listed(protocol.NAME_DROPPED) | listed(protocol.NAME_SPACES)
    blank = barred | listed(protocol.NAME_UNSEEN) | {0x20}
    assert len(blank) == len(barred) + len(listed(protocol.NAME_UNSEEN)) + 1
    alone = {point for point in range(0x110000) if protocol.valid_name(chr(point))}
    beside = {point for point in range(0x110000) if protocol.valid_name("a" + chr(point))}
    assert alone == set(range(0x110000)) - blank
    assert beside == set(range(0x110000)) - barred - {0x20}


def test_the_page_and_the_relay_speak_the_same_media_wire() -> None:
    state = (WEB / "engine" / "state.js").read_text()
    wire = int(re.search(r"\bWIRE = (\d+)", state).group(1))
    assert wire == media_relay.WIRE_VERSION
    kinds = {
        name: int(value)
        for name, value in re.findall(r"\b(ACCEPTED|CONFIG|VIDEO|AUDIO|LAYER) = (\d+)", state)
    }
    assert kinds == {
        "ACCEPTED": media_relay.KIND_ACCEPTED,
        "CONFIG": media_relay.KIND_CONFIG,
        "VIDEO": media_relay.KIND_VIDEO,
        "AUDIO": media_relay.KIND_AUDIO,
        "LAYER": media_relay.KIND_LAYER,
    }
    expected = {
        "KEY": media_relay.FLAG_KEY,
        "START": media_relay.FLAG_START,
        "END": media_relay.FLAG_END,
        "FULL": media_relay.FLAG_FULL,
        "STRONG": media_relay.FLAG_STRONG,
        "DROPPABLE": media_relay.FLAG_DROPPABLE,
    }
    # The share's worker keeps its own copy of the flags it sends.
    worker = (WEB / "engine" / "encoder.worker.js").read_text()
    pattern = r"\b(KEY|START|END|FULL|STRONG|DROPPABLE) = (\d+)"
    for source in (state, worker):
        flags = {name: int(value) for name, value in re.findall(pattern, source)}
        assert flags == expected
    assert re.search(r"\bVIEWERS = (\d+)", worker).group(1) == str(media_relay.KIND_VIEWERS)
    caps = dict(re.findall(r"\b(LAYERS|FORMS|KEYS) = (\d+)", state))
    assert caps == {
        "LAYERS": str(media_relay.CAP_LAYERS),
        "FORMS": str(media_relay.CAP_FORMS),
        "KEYS": str(media_relay.CAP_KEYS),
    }
    # A viewer's ask for a keyframe, and the relay's to the sharer's worker.
    for source in (state, worker):
        ask = re.search(r"\bKEY_ASK = (\d+)", source).group(1)
        assert ask == str(media_relay.KIND_KEY_ASK)
    assert re.search(r"\bKEY_ASK_MS = (\d+)", state).group(1) == str(media_relay.KEY_ASK_MS)
    asks = {
        name: int(value)
        for name, value in re.findall(r"\bASK_(WORLD|FULL|PLAIN|STEPPED) = (\d+)", state)
    }
    assert asks == {
        "WORLD": media_relay.LAYER_WORLD,
        "FULL": media_relay.LAYER_FULL,
        "PLAIN": media_relay.LAYER_PLAIN,
        "STEPPED": media_relay.LAYER_STEPPED,
    }
    # The closes that end a watch for good rather than ask it to try again.
    ending = re.search(r"\bENDING = \[([^\]]+)\]", state).group(1)
    assert {int(code) for code in ending.split(",")} == {
        1000,
        media_relay.CLOSE_STOPPING,
        media_relay.CLOSE_ENDED,
        media_relay.CLOSE_GONE,
    }
