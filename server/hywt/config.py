"""``HYWT_*`` configuration, read from the environment."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from . import protocol

DEFAULT_STUN_URLS: str = "stun:stun.l.google.com:19302,stun:stun.cloudflare.com:3478"
# The repository's `web/` beside `server/`; the container image copies it to /app/web.
DEFAULT_WEB_ROOT: Path = Path(__file__).resolve().parents[2] / "web"

DEFAULTS: dict[str, str] = {
    "HYWT_PORT": "8080",
    "HYWT_BIND_ADDRESS": "0.0.0.0",
    "HYWT_WEB_ROOT": str(DEFAULT_WEB_ROOT),
    "HYWT_STUN_URLS": DEFAULT_STUN_URLS,
    "HYWT_MAX_ROOMS": str(protocol.DEFAULT_MAX_ROOMS),
    "HYWT_MAX_MEMBERS": str(protocol.DEFAULT_MAX_MEMBERS),
    "HYWT_ALLOWED_ORIGINS": "",
    "HYWT_RELAY_FULL_QUALITY": "1",
    "HYWT_RELAY_DAILY_MB": "0",
    "HYWT_DEV": "",
}


@dataclass
class ServerConfig:
    port: int = 8080
    bind_address: str = "0.0.0.0"
    web_root: Path = DEFAULT_WEB_ROOT
    ice_servers: list[dict[str, Any]] = field(default_factory=list)
    max_rooms: int = protocol.DEFAULT_MAX_ROOMS
    max_members: int = protocol.DEFAULT_MAX_MEMBERS
    # Origins a WebSocket may come from; empty allows any (the site keeps no cookie or account
    # for another origin to ride on).
    allowed_origins: tuple[str, ...] = ()
    # What holds the relay's data back: whether it forwards full-quality video or only the
    # 540p layer, and the megabytes it may send in one UTC day (0 for no limit).
    relay_full_quality: bool = True
    relay_daily_mb: int = 0
    # Reads the site's files on every request instead of once at startup.
    dev: bool = False
    error: str = ""


def _integer(values: Mapping[str, str], name: str, minimum: int, maximum: int) -> int | None:
    text = values.get(name, DEFAULTS[name]).strip()
    if not text.isascii() or not text.isdigit():
        return None
    value = int(text)
    return value if minimum <= value <= maximum else None


def _stun_servers(text: str) -> list[dict[str, Any]] | None:
    """The configured STUN servers as RTCIceServer entries. Direct links never use TURN: a
    viewer that cannot connect peer to peer watches through the relay instead."""
    urls = [url.strip() for url in text.split(",") if url.strip()]
    for url in urls:
        if not protocol.ascii_text(url, 6, 256) or not url.startswith(("stun:", "stuns:")):
            return None
    return [{"urls": urls}] if urls else []


def from_environment(values: Mapping[str, str]) -> ServerConfig:
    config = ServerConfig()
    port = _integer(values, "HYWT_PORT", 0, 65535)
    max_rooms = _integer(values, "HYWT_MAX_ROOMS", 1, 4096)
    max_members = _integer(values, "HYWT_MAX_MEMBERS", 2, protocol.MAX_MEMBERS_LIMIT)
    ice_servers = _stun_servers(values.get("HYWT_STUN_URLS", DEFAULTS["HYWT_STUN_URLS"]))
    web_root = Path(values.get("HYWT_WEB_ROOT", DEFAULTS["HYWT_WEB_ROOT"]).strip() or ".")
    relay_daily_mb = _integer(values, "HYWT_RELAY_DAILY_MB", 0, 10_000_000)
    if port is None:
        config.error = "HYWT_PORT must be a port number."
    elif max_rooms is None:
        config.error = "HYWT_MAX_ROOMS must be between 1 and 4096."
    elif max_members is None:
        config.error = f"HYWT_MAX_MEMBERS must be between 2 and {protocol.MAX_MEMBERS_LIMIT}."
    elif ice_servers is None:
        config.error = "HYWT_STUN_URLS must be a comma-separated list of stun: URLs."
    elif relay_daily_mb is None:
        config.error = "HYWT_RELAY_DAILY_MB must be a whole number of megabytes, 0 for no limit."
    elif not (web_root / "index.html").is_file():
        config.error = f"HYWT_WEB_ROOT has no index.html: {web_root}"
    if config.error:
        return config
    assert port is not None and max_rooms is not None and max_members is not None
    assert ice_servers is not None and relay_daily_mb is not None
    config.port = port
    config.bind_address = values.get("HYWT_BIND_ADDRESS", DEFAULTS["HYWT_BIND_ADDRESS"]).strip()
    config.web_root = web_root
    config.ice_servers = ice_servers
    config.max_rooms = max_rooms
    config.max_members = max_members
    config.allowed_origins = tuple(
        origin.strip().rstrip("/")
        for origin in values.get("HYWT_ALLOWED_ORIGINS", "").split(",")
        if origin.strip()
    )
    off = ("", "0", "false")
    full_quality = values.get("HYWT_RELAY_FULL_QUALITY", DEFAULTS["HYWT_RELAY_FULL_QUALITY"])
    config.relay_full_quality = full_quality.strip() not in off
    config.relay_daily_mb = relay_daily_mb
    config.dev = values.get("HYWT_DEV", "").strip() not in off
    return config
