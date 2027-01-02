"""Wire constants, validators and JSON framing the server shares with the web client.

``web/js/net/protocol.js`` mirrors the values the client needs; ``test_protocol_drift`` compares
the two.
"""

from __future__ import annotations

import base64
import json
import math
import re
import secrets
from collections.abc import Iterable, Mapping
from typing import Any

# Signaling protocol version. A client offering another version is told to reload.
VERSION: int = 4

SIGNAL_PATH: str = "/ws"
MEDIA_PATH: str = "/media"
FEEDBACK_PATH: str = "/feedback"

# What a member can share. A screen carries a picture and, optionally, its program's sound; a
# mic carries sound only.
STREAM_KINDS: tuple[str, ...] = ("screen", "mic")
MEDIA_ROLES: tuple[str, ...] = ("share", "watch")
# Why the server answered a media ticket request without a ticket.
MEDIA_TICKET_REASONS: tuple[str, ...] = ("idle", "capacity")
# What a media signal says about one stream: a viewer asks a source for it (`ask`), the source
# takes the viewer (`accept`), names forwarders (`forward`, with `via`) or sends it to the relay
# (`relay`), and either lets the other go (`end`). A viewer also tells the sharer its computer
# cannot keep up with the stream as sent, so it is asking for H.264 (`behind`).
MEDIA_SIGNALS: tuple[str, ...] = ("ask", "accept", "relay", "end", "forward", "behind")
# What a peer signal carries for the one WebRTC connection two members share: a request to be
# offered one (`call`), a description (`offer`, `answer`), a `candidate`, or its end (`bye`).
PEER_SIGNALS: tuple[str, ...] = ("call", "offer", "answer", "candidate", "bye")
# A peer connection's session: its offerer's pick, so a signal for an older one is dropped.
MAX_PEER_SESSION: int = 2147483647
# The most forwarders one `forward` signal names.
MAX_MEDIA_FORWARDERS: int = 4
MEDIA_TICKET_LENGTH: int = 22
RESUME_TOKEN_LENGTH: int = 22

# Why a join or create was refused.
JOIN_ERRORS: tuple[str, ...] = (
    "protocol_version",
    "invalid_join",
    "room_not_found",
    "room_full",
    "server_full",
    "password_required",
    "wrong_password",
    "try_later",
    "resume_expired",
    "slow_down",
)
# Why a rename was refused. The member stays in the room under the name it had.
RENAME_ERRORS: tuple[str, ...] = ("invalid_name", "too_many_renames")
# Why the room was not handed to a new owner. The member stays in the room, which keeps its owner.
OWNER_ERRORS: tuple[str, ...] = ("not_owner", "owner_away", "owner_too_often")
# Why nobody was kicked from the room. The one who asked stays in it, as everyone does.
KICK_ERRORS: tuple[str, ...] = ("kick_away", "kick_too_often")
# What a member is told as the owner kicks it, just before its socket closes.
KICKED: str = "kicked"
# Why a chat message was not passed on. The member stays in the room.
CHAT_ERRORS: tuple[str, ...] = ("chat_too_fast",)
# Why a mark was not passed on (`MARKS_BURST`). The member stays in the room.
MARK_ERRORS: tuple[str, ...] = ("marks_too_fast",)
# What a note of feedback is (feedback.py), and why one was not posted.
FEEDBACK_KINDS: tuple[str, ...] = ("problem", "idea")
FEEDBACK_ERRORS: tuple[str, ...] = (
    "feedback_invalid",
    "feedback_closed",
    "feedback_too_often",
    "feedback_failed",
)
# The repository whose issues hold it, and the most characters of what the person wrote and of
# their connection details.
FEEDBACK_REPO: str = "haywoodsloan/hey_yall_watch_this"
MAX_FEEDBACK_LENGTH: int = 4000
MAX_FEEDBACK_DETAILS: int = 16000

DEFAULT_MAX_ROOMS: int = 64
DEFAULT_MAX_MEMBERS: int = 16
MAX_MEMBERS_LIMIT: int = 64
MIN_ROOM_CODE_LENGTH: int = 5
MAX_ROOM_CODE_LENGTH: int = 12
GENERATED_ROOM_CODE_LENGTH: int = 6
# No 0/O or 1/I/L: a code is read aloud and typed by hand.
ROOM_CODE_ALPHABET: str = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
MAX_NAME_LENGTH: int = 32
# What a display name may not hold, as hexadecimal code points and ranges of them. They are
# spelled out, not read from Unicode's tables, because a browser and Python carry different
# versions of those: the page mirrors these lists, takes NAME_DROPPED out of what is typed and
# turns NAME_SPACES into a plain space (`cleanName`), so a name it sends is one `valid_name`
# takes. Dropped: controls, the soft hyphen, the zero-width space and its kin, marks that
# turn the text's direction, line and paragraph separators, lone surrogates, private-use
# characters and non-characters. The zero-width joiner and non-joiner, variation selectors
# and a flag's tag characters stay: emoji and some scripts are spelled with them.
NAME_DROPPED: str = (
    "0-1f 7f-9f ad 61c 180e 200b 200e-200f 2028-202e 2060-206f d800-dfff e000-f8ff"
    " fdd0-fdef feff fff9-fffb fffe-ffff e0000-e001f f0000-10ffff"
)
NAME_SPACES: str = "a0 1680 2000-200a 202f 205f 3000"
# Characters that show nothing by themselves (those joiners, selectors and tags, and the
# blank letters): a name holds at least one character that is none of these.
NAME_UNSEEN: str = "34f 115f-1160 200c-200d 2800 3164 fe00-fe0f ffa0 e0020-e007f e0100-e01ef"
# A member's ECDH P-256 public key, raw (65 bytes), base64url without padding.
PUBLIC_KEY_LENGTH: int = 87
# A password's verifier: 32 bytes the browser derives from it, base64url without padding.
AUTH_LENGTH: int = 43
# A sealed room-key box: a few kept secrets and their envelope, base64url.
MAX_KEY_BOX_LENGTH: int = 4096
# A sealed chat box, base64url: the longest the server passes on, which a pasted picture needs.
# The server never opens one.
MAX_CHAT_BOX_LENGTH: int = 32768
# The longest the page takes of a box that is not a picture: it takes 1000 characters of text,
# which fit with room to spare however they are spelled.
MAX_TEXT_BOX_LENGTH: int = 8192
# Each visitor's allowance of chat bytes, every copy counted (`limits.py`): what it saves up,
# and what comes back a second. The page's budget for a picture fits within them.
CHAT_BURST: int = 1048576
CHAT_PER_SECOND: int = 4096
# A sealed card, base64url: who a member is across names and visits, for one other member
# (`web/js/cards.js`). The server never opens one either.
MAX_CARD_BOX_LENGTH: int = 1024
# A sealed mark, base64url: a point, a line, or what a page has on a screen
# (`web/js/marks.js`). The server never opens one either.
MAX_MARK_BOX_LENGTH: int = 2048
# Each visitor's allowance of mark bytes, every copy sent on counted: what it saves up, and what
# comes back a second. The page keeps the same count (`web/js/marks-send.js`).
MARKS_BURST: int = 1048576
MARKS_PER_SECOND: int = 1536

SIGNAL_BYTES: int = 65536
SDP_BYTES: int = 49152
ICE_BYTES: int = 4096
MAX_MEMBER_ID: int = 2147483647
MAX_MESSAGES_PER_SECOND_PER_SOCKET: int = 128
# A socket that says nothing for this long is gone; the client pings every PING_INTERVAL_MS.
PING_INTERVAL_MS: int = 2000
SOCKET_TIMEOUT_MS: int = 10_000
# How long a dropped member's place is held for it to resume, and how long its relayed media
# plays on meanwhile.
RESUME_GRACE_MS: int = 30_000
MEDIA_HOLD_MS: int = 15_000
# How long a room stays once nobody is in it, password and all, for its people to come back to.
EMPTY_ROOM_MS: int = 30_000
# How long a room keeps its last sealed chat messages for a member whose socket dropped to be
# sent on its resume (the grace and the time a dead socket takes to be noticed), and the most
# it keeps.
CHAT_HELD_MS: int = RESUME_GRACE_MS + SOCKET_TIMEOUT_MS
CHAT_HELD_MESSAGES: int = 128
CHAT_HELD_BYTES: int = 262_144
# A member who chose to leave closes with this code and is held for nothing.
LEAVE_CLOSE_CODE: int = 4001
# Wrong passwords a room takes in WRONG_PASSWORD_WINDOW_MS before it answers `try_later`.
MAX_WRONG_PASSWORDS: int = 10
WRONG_PASSWORD_WINDOW_MS: int = 60_000

_SDP_LINE = re.compile(r"[a-zA-Z]=[\x20-\x7e]*")
_ICE_CANDIDATE = re.compile(
    r"candidate:[a-zA-Z0-9+/]{1,32} [0-9]{1,5} (udp|tcp|UDP|TCP) [0-9]{1,10} "
    r"[0-9A-Za-z.:_-]{1,256} [0-9]{1,5} typ (host|srflx|prflx|relay)"
    r"( [\x20-\x7e]{0,4096})?"
)

JsonDict = dict[str, Any]


def valid_integer(value: object, minimum: int = 0, maximum: int = MAX_MEMBER_ID) -> bool:
    """A JSON number that is an integer in range. JavaScript may send 3 as 3.0."""
    if minimum > maximum or isinstance(value, bool):
        return False
    if isinstance(value, int):
        return minimum <= value <= maximum
    return (
        isinstance(value, float)
        and math.isfinite(value)
        and float(minimum) <= value <= float(maximum)
        and value == math.floor(value)
    )


def valid_room(value: object) -> bool:
    return (
        isinstance(value, str)
        and MIN_ROOM_CODE_LENGTH <= len(value) <= MAX_ROOM_CODE_LENGTH
        and all(char in ROOM_CODE_ALPHABET for char in value)
    )


def normalize_room(value: str) -> str:
    """Folds ASCII letters only: Unicode uppercasing can produce valid ASCII codes."""
    return "".join(chr(ord(char) - 32) if "a" <= char <= "z" else char for char in value)


def generate_room_code() -> str:
    # Bytes past the largest multiple of the alphabet size are rejected to avoid modulo bias.
    symbols = len(ROOM_CODE_ALPHABET)
    limit = 256 - 256 % symbols
    code = ""
    while len(code) < GENERATED_ROOM_CODE_LENGTH:
        for byte in secrets.token_bytes(GENERATED_ROOM_CODE_LENGTH * 2):
            if byte < limit and len(code) < GENERATED_ROOM_CODE_LENGTH:
                code += ROOM_CODE_ALPHABET[byte % symbols]
    return code


def _characters(*lists: str) -> re.Pattern[str]:
    """Matches any one character of lists like NAME_DROPPED."""
    spans = (span.split("-") for listed in lists for span in listed.split())
    return re.compile(
        "[" + "".join("-".join(f"\\U{int(end, 16):08x}" for end in span) for span in spans) + "]"
    )


_NOT_IN_A_NAME = _characters(NAME_DROPPED, NAME_SPACES)
_UNSEEN = _characters(NAME_UNSEEN)
_DROPPED = _characters(NAME_DROPPED)


def without_dropped(text: str) -> str:
    """`text` without NAME_DROPPED's characters, line ends among them."""
    return _DROPPED.sub("", text)


def valid_name(value: object) -> bool:
    """A display name: 1 to MAX_NAME_LENGTH characters, none of NAME_DROPPED or NAME_SPACES,
    no space at either end, and something to see (not all spaces and NAME_UNSEEN)."""
    return (
        isinstance(value, str)
        and 1 <= len(value) <= MAX_NAME_LENGTH
        and value[0] != " "
        and value[-1] != " "
        and _NOT_IN_A_NAME.search(value) is None
        and _UNSEEN.sub("", value).strip(" ") != ""
    )


def only_keys(message: Mapping[Any, Any], keys: Iterable[str]) -> bool:
    wanted = list(keys)
    if len(message) != len(wanted):
        return False
    return all(isinstance(key, str) and key in wanted for key in message)


def has_keys(message: Mapping[Any, Any], required: Iterable[str], optional: Iterable[str]) -> bool:
    """Every `required` key, any of `optional`, and nothing else."""
    wanted = set(required)
    allowed = wanted | set(optional)
    return wanted <= set(message) and all(key in allowed for key in message)


def ascii_text(text: str, minimum: int, maximum: int) -> bool:
    if len(text) < minimum or len(text) > maximum:
        return False
    return all(0 < ord(char) <= 127 for char in text)


def _ascii_alnum(char: str) -> bool:
    return ("A" <= char <= "Z") or ("a" <= char <= "z") or ("0" <= char <= "9")


def safe_token(text: object, minimum: int, maximum: int) -> bool:
    """URL-safe base64 text of a length in range."""
    if not isinstance(text, str) or not ascii_text(text, minimum, maximum):
        return False
    return all(_ascii_alnum(char) or char in "-_" for char in text)


def valid_stream_kind(value: object) -> bool:
    return isinstance(value, str) and value in STREAM_KINDS


def safe_sdp(sdp: str) -> bool:
    if not ascii_text(sdp, 1, SDP_BYTES):
        return False
    lines = [line for line in sdp.split("\n") if line]
    if not lines:
        return False
    for line in lines:
        trimmed = line.removesuffix("\r")
        if "\r" in trimmed or len(trimmed) > 1024 or _SDP_LINE.fullmatch(trimmed) is None:
            return False
    return True


def safe_ice_candidate(candidate: str) -> bool:
    return (
        ascii_text(candidate, 1, ICE_BYTES)
        and "\r" not in candidate
        and "\n" not in candidate
        and _ICE_CANDIDATE.fullmatch(candidate) is not None
    )


def valid_sdp(value: object) -> bool:
    if not isinstance(value, dict) or not only_keys(value, ["type", "sdp"]):
        return False
    type_value = value.get("type")
    sdp_value = value.get("sdp")
    return (
        isinstance(type_value, str)
        and type_value in ("offer", "answer")
        and isinstance(sdp_value, str)
        and safe_sdp(sdp_value)
    )


def valid_candidate(value: object) -> bool:
    if not isinstance(value, dict) or not only_keys(value, ["media", "index", "candidate"]):
        return False
    media = value.get("media")
    candidate_text = value.get("candidate")
    return (
        safe_token(media, 1, 128)
        and valid_integer(value.get("index"))
        and isinstance(candidate_text, str)
        and safe_ice_candidate(candidate_text)
    )


# JSON framing ---------------------------------------------------------------------------------


def decode(data: bytes | str, maximum: int = SIGNAL_BYTES) -> JsonDict:
    """Parses one signaling message, or returns {} for anything that is not a JSON object."""
    if maximum < 1 or not data or len(data) > maximum:
        return {}
    try:
        text = data.decode("utf-8") if isinstance(data, bytes) else data
        parsed = json.loads(text)
    except (ValueError, RecursionError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def encode(message: Mapping[str, Any]) -> bytes:
    """Compact JSON, or b"" when it cannot be sent."""
    try:
        encoded = json.dumps(message, separators=(",", ":"), allow_nan=False).encode("utf-8")
    except (TypeError, ValueError, RecursionError):
        return b""
    return encoded if 0 < len(encoded) <= SIGNAL_BYTES else b""


def url_safe_nonce(byte_count: int = 16) -> str:
    return base64.urlsafe_b64encode(secrets.token_bytes(byte_count)).decode("ascii").rstrip("=")
