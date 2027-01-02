"""``HYWT_*`` configuration, read from the environment."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from . import protocol
from .feedback import GITHUB_API
from .limits import DEFAULT_RELAY_PERSON_MB
from .turn import MIN_SECRET_CHARACTERS
from .visitors import MAX_PROXY_HOPS

DEFAULT_STUN_URLS: str = "stun:stun.l.google.com:19302,stun:stun.cloudflare.com:3478"
# The repository's `web/` beside `server/`; the container image copies it to /app/web.
DEFAULT_WEB_ROOT: Path = Path(__file__).resolve().parents[2] / "web"

DEFAULTS: dict[str, str] = {
    "HYWT_PORT": "8080",
    "HYWT_BIND_ADDRESS": "0.0.0.0",
    "HYWT_WEB_ROOT": str(DEFAULT_WEB_ROOT),
    "HYWT_SITE": "1",
    "HYWT_STUN_URLS": DEFAULT_STUN_URLS,
    "HYWT_TURN_URLS": "",
    "HYWT_TURN_SECRET_FILE": "",
    "HYWT_MAX_ROOMS": str(protocol.DEFAULT_MAX_ROOMS),
    "HYWT_MAX_MEMBERS": str(protocol.DEFAULT_MAX_MEMBERS),
    "HYWT_ALLOWED_ORIGINS": "",
    "HYWT_PROXY_HOPS": "0",
    "HYWT_LIMITS": "1",
    "HYWT_RELAY_PERSON_MB": str(DEFAULT_RELAY_PERSON_MB),
    "HYWT_RELAY_SERVER_MB_PER_DAY": "0",
    "HYWT_SPENT_DIR": "",
    "HYWT_FEEDBACK_KEY_FILE": "",
    "HYWT_FEEDBACK_API": GITHUB_API,
    "HYWT_DEV": "",
}
# The most megabytes either relay allowance takes: 10 TB.
MAX_RELAY_MB: int = 10_000_000


@dataclass
class ServerConfig:
    port: int = 8080
    bind_address: str = "0.0.0.0"
    web_root: Path = DEFAULT_WEB_ROOT
    # Off when the page is hosted somewhere else: only the sockets and the health check answer.
    serve_site: bool = True
    ice_servers: list[dict[str, Any]] = field(default_factory=list)
    # The host's TURN server and the secret its passes are made with (turn.py); none without.
    turn_urls: tuple[str, ...] = ()
    turn_secret: str = ""
    max_rooms: int = protocol.DEFAULT_MAX_ROOMS
    max_members: int = protocol.DEFAULT_MAX_MEMBERS
    # Origins a WebSocket may come from; empty allows any (the site keeps no cookie or account
    # for another origin to ride on).
    allowed_origins: tuple[str, ...] = ()
    # How many proxies stand in front and append to X-Forwarded-For: 0 behind none, 1 on Azure
    # Container Apps. It decides whose address a connection is counted under (visitors.py).
    proxy_hops: int = 0
    # The limits one visitor is held to (limits.py), and the megabytes relayed to one visitor in
    # three days and to everyone together in one; 0 for no such allowance.
    limits: bool = True
    relay_person_mb: int = DEFAULT_RELAY_PERSON_MB
    relay_server_mb: int = 0
    # Where the machine's firewall says who has had that allowance (spent.py). None when
    # nothing counts for the server, which then counts what it relays itself.
    spent_dir: Path | None = None
    # Where the key that posts feedback on GitHub is (feedback.py), or will be: None for no
    # feedback. `feedback_api` is GitHub's own API, or a stand-in for the tests.
    feedback_key_file: Path | None = None
    feedback_api: str = GITHUB_API
    # Reads the site's files on every request instead of once at startup.
    dev: bool = False
    error: str = ""


def _integer(values: Mapping[str, str], name: str, minimum: int, maximum: int) -> int | None:
    text = values.get(name, DEFAULTS[name]).strip()
    if not text.isascii() or not text.isdigit():
        return None
    value = int(text)
    return value if minimum <= value <= maximum else None


def _urls(text: str, schemes: tuple[str, ...]) -> list[str] | None:
    """A comma-separated list of server URLs, each starting with one of `schemes`."""
    urls = [url.strip() for url in text.split(",") if url.strip()]
    for url in urls:
        if not protocol.ascii_text(url, 6, 256) or not url.startswith(schemes):
            return None
    return urls


def _stun_servers(text: str) -> list[dict[str, Any]] | None:
    """The configured STUN servers as RTCIceServer entries."""
    urls = _urls(text, ("stun:", "stuns:"))
    if urls is None:
        return None
    return [{"urls": urls}] if urls else []


def _turn_secret(path: str) -> str | None:
    """The TURN server's secret: the first line of the file at `path`, which only this server
    and the TURN server can read. None when there is no usable one."""
    try:
        lines = Path(path).read_text(encoding="ascii").split()
    except (OSError, ValueError):
        return None
    secret = lines[0] if lines else ""
    return secret if protocol.ascii_text(secret, MIN_SECRET_CHARACTERS, 256) else None


def from_environment(values: Mapping[str, str]) -> ServerConfig:
    config = ServerConfig()
    port = _integer(values, "HYWT_PORT", 0, 65535)
    max_rooms = _integer(values, "HYWT_MAX_ROOMS", 1, 4096)
    max_members = _integer(values, "HYWT_MAX_MEMBERS", 2, protocol.MAX_MEMBERS_LIMIT)
    ice_servers = _stun_servers(values.get("HYWT_STUN_URLS", DEFAULTS["HYWT_STUN_URLS"]))
    turn_urls = _urls(values.get("HYWT_TURN_URLS", ""), ("turn:", "turns:"))
    turn_secret_file = values.get("HYWT_TURN_SECRET_FILE", "").strip()
    turn_secret = _turn_secret(turn_secret_file) if turn_urls else ""
    web_root = Path(values.get("HYWT_WEB_ROOT", DEFAULTS["HYWT_WEB_ROOT"]).strip() or ".")
    off = ("", "0", "false", "off")
    serve_site = values.get("HYWT_SITE", DEFAULTS["HYWT_SITE"]).strip().lower() not in off
    proxy_hops = _integer(values, "HYWT_PROXY_HOPS", 0, MAX_PROXY_HOPS)
    relay_person_mb = _integer(values, "HYWT_RELAY_PERSON_MB", 0, MAX_RELAY_MB)
    relay_server_mb = _integer(values, "HYWT_RELAY_SERVER_MB_PER_DAY", 0, MAX_RELAY_MB)
    if port is None:
        config.error = "HYWT_PORT must be a port number."
    elif max_rooms is None:
        config.error = "HYWT_MAX_ROOMS must be between 1 and 4096."
    elif max_members is None:
        config.error = f"HYWT_MAX_MEMBERS must be between 2 and {protocol.MAX_MEMBERS_LIMIT}."
    elif ice_servers is None:
        config.error = "HYWT_STUN_URLS must be a comma-separated list of stun: URLs."
    elif turn_urls is None:
        config.error = "HYWT_TURN_URLS must be a comma-separated list of turn: URLs."
    elif turn_secret is None:
        config.error = (
            "HYWT_TURN_SECRET_FILE must name a file holding the TURN server's secret"
            f" ({MIN_SECRET_CHARACTERS} characters or more) when HYWT_TURN_URLS is set."
        )
    elif proxy_hops is None:
        config.error = f"HYWT_PROXY_HOPS must be between 0 and {MAX_PROXY_HOPS}."
    elif relay_person_mb is None or relay_server_mb is None:
        config.error = (
            "HYWT_RELAY_PERSON_MB and HYWT_RELAY_SERVER_MB_PER_DAY must be whole numbers of"
            " megabytes, 0 for no limit."
        )
    elif serve_site and not (web_root / "index.html").is_file():
        config.error = f"HYWT_WEB_ROOT has no index.html: {web_root}"
    if config.error:
        return config
    assert port is not None and max_rooms is not None and max_members is not None
    assert ice_servers is not None and proxy_hops is not None
    assert turn_urls is not None and turn_secret is not None
    assert relay_person_mb is not None and relay_server_mb is not None
    config.port = port
    config.bind_address = values.get("HYWT_BIND_ADDRESS", DEFAULTS["HYWT_BIND_ADDRESS"]).strip()
    config.web_root = web_root
    config.serve_site = serve_site
    config.ice_servers = ice_servers
    config.turn_urls = tuple(turn_urls)
    config.turn_secret = turn_secret
    config.max_rooms = max_rooms
    config.max_members = max_members
    config.allowed_origins = tuple(
        origin.strip().rstrip("/")
        for origin in values.get("HYWT_ALLOWED_ORIGINS", "").split(",")
        if origin.strip()
    )
    config.proxy_hops = proxy_hops
    config.limits = values.get("HYWT_LIMITS", DEFAULTS["HYWT_LIMITS"]).strip().lower() not in off
    config.relay_person_mb = relay_person_mb
    config.relay_server_mb = relay_server_mb
    spent_dir = values.get("HYWT_SPENT_DIR", "").strip()
    config.spent_dir = Path(spent_dir) if spent_dir else None
    key_file = values.get("HYWT_FEEDBACK_KEY_FILE", "").strip()
    config.feedback_key_file = Path(key_file) if key_file else None
    api = values.get("HYWT_FEEDBACK_API", "").strip() or DEFAULTS["HYWT_FEEDBACK_API"]
    config.feedback_api = api.rstrip("/")
    config.dev = values.get("HYWT_DEV", "").strip().lower() not in off
    return config
