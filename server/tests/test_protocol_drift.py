"""The browser mirrors the signaling constants by hand; this fails when the two drift."""

from __future__ import annotations

import re
from pathlib import Path

from hywt import media_relay, protocol

WEB = Path(__file__).resolve().parents[2] / "web" / "js"
MIRRORED = (
    "VERSION",
    "SIGNAL_PATH",
    "MEDIA_PATH",
    "STREAM_KINDS",
    "MIN_ROOM_CODE_LENGTH",
    "MAX_ROOM_CODE_LENGTH",
    "ROOM_CODE_ALPHABET",
    "MAX_NAME_LENGTH",
    "PUBLIC_KEY_LENGTH",
    "AUTH_LENGTH",
    "MAX_KEY_BOX_LENGTH",
    "PING_INTERVAL_MS",
    "SOCKET_TIMEOUT_MS",
    "RESUME_GRACE_MS",
    "LEAVE_CLOSE_CODE",
)


def _constants(path: Path) -> dict[str, object]:
    """Every `export const NAME = <number, string or list of strings>;` in a module."""
    found: dict[str, object] = {}
    for name, value in re.findall(r"^export const ([A-Z_]+) = ([^;]+);$", path.read_text(), re.M):
        if re.fullmatch(r"\d+", value):
            found[name] = int(value)
        elif re.fullmatch(r"'[^']*'", value):
            found[name] = value[1:-1]
        elif re.fullmatch(r"\[('[^']*'(, )?)*\]", value):
            found[name] = tuple(re.findall(r"'([^']*)'", value))
    return found


def test_the_page_mirrors_the_servers_protocol_constants() -> None:
    page = _constants(WEB / "net" / "protocol.js")
    for name in MIRRORED:
        assert name in page, f"web/js/net/protocol.js lost {name}"
        assert page[name] == getattr(protocol, name), name


def test_every_reason_a_join_can_be_refused_for_has_words_for_the_person() -> None:
    text = (WEB / "net" / "protocol.js").read_text()
    table = text[text.index("export const ERROR_TEXT = {") :]
    worded = set(re.findall(r"^\t([a-z_]+): ", table, re.M))
    assert set(protocol.JOIN_ERRORS) <= worded
    assert {"rate", "unreachable"} <= worded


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
    flags = {
        name: int(value) for name, value in re.findall(r"\b(KEY|START|END|FULL) = (\d+)", state)
    }
    assert flags == {
        "KEY": media_relay.FLAG_KEY,
        "START": media_relay.FLAG_START,
        "END": media_relay.FLAG_END,
        "FULL": media_relay.FLAG_FULL,
    }
    # The close that says the relay has sent its allowance for the day.
    assert int(re.search(r"\bSPENT = (\d+)", state).group(1)) == media_relay.CLOSE_SPENT
    # The closes that end a watch for good rather than ask it to try again.
    ending = re.search(r"\bENDING = \[([^\]]+)\]", state).group(1)
    assert {int(code) for code in ending.split(",")} == {
        1000,
        media_relay.CLOSE_STOPPING,
        media_relay.CLOSE_ENDED,
        media_relay.CLOSE_GONE,
    }
