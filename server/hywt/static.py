"""The site's static files, served from the same listener as the WebSockets.

Everything under the web root is read once at startup (or on every request in dev mode) and
answered from memory with an ETag. The site has no build step: the files are the source.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path

CONTENT_TYPES: dict[str, str] = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".webmanifest": "application/manifest+json",
    ".txt": "text/plain; charset=utf-8",
    ".wasm": "application/wasm",
    ".bin": "application/octet-stream",
    ".apk": "application/vnd.android.package-archive",  # The TV app (tv/android).
}
# The largest file is Advanced noise cancelling's program, 11 MB (web/vendor/deepfilternet).
MAX_FILE_BYTES: int = 16 << 20

# Scripts, workers and worklets load only from the site itself; a page can reach any WebSocket
# origin so the same build also runs against a separately hosted server. WebAssembly may be
# compiled (the microphone's noise suppressors, web/js/engine/denoise.js and deepfilter.js),
# which lets in no JavaScript that is not a file of the site.
CONTENT_SECURITY_POLICY: str = "; ".join(
    (
        "default-src 'self'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "worker-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        "media-src 'self' blob: mediastream:",
        "connect-src 'self' ws: wss:",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
    )
)
SECURITY_HEADERS: tuple[tuple[str, str], ...] = (
    ("Content-Security-Policy", CONTENT_SECURITY_POLICY),
    ("X-Content-Type-Options", "nosniff"),
    ("Referrer-Policy", "no-referrer"),
    ("Permissions-Policy", "display-capture=(self), microphone=(self), camera=()"),
    ("Cross-Origin-Opener-Policy", "same-origin"),
)


@dataclass(frozen=True)
class StaticFile:
    body: bytes
    content_type: str
    etag: str


def _load(path: Path) -> StaticFile | None:
    content_type = CONTENT_TYPES.get(path.suffix.lower())
    if content_type is None or not path.is_file() or path.stat().st_size > MAX_FILE_BYTES:
        return None
    body = path.read_bytes()
    return StaticFile(body, content_type, '"' + hashlib.sha256(body).hexdigest()[:32] + '"')


class StaticSite:
    def __init__(self, root: Path | None, dev: bool = False) -> None:
        """`root` None serves nothing: the page is hosted somewhere else (HYWT_SITE=0)."""
        self.root = root.resolve() if root is not None else None
        self.dev = dev and root is not None
        self._files: dict[str, StaticFile] = {}
        if root is not None and not dev:
            for path in sorted(self.root.rglob("*")):
                loaded = _load(path)
                if loaded is not None:
                    self._files["/" + path.relative_to(self.root).as_posix()] = loaded

    def get(self, request_path: str) -> StaticFile | None:
        """The file a request path names, or None. `/` is the page."""
        path = request_path.split("?", 1)[0].split("#", 1)[0]
        if path in ("", "/"):
            path = "/index.html"
        if not self.dev or self.root is None:
            return self._files.get(path)
        if (
            "\\" in path
            or "\x00" in path
            or any(part in ("", ".", "..") for part in path[1:].split("/"))
        ):
            return None
        target = (self.root / path[1:]).resolve()
        if not target.is_relative_to(self.root):
            return None
        return _load(target)
