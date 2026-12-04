"""Logging that cannot give a person away.

The server handles things that are nobody else's business: addresses, names, room codes,
password verifiers, WebRTC descriptions (which hold addresses) and the streams themselves. None
of it belongs in a log, and the surest way to keep it out is a log that cannot hold it:

- A message from this package is a fixed sentence, and only numbers are ever filled into it.
- An error is reported as its type and where in the code it happened, never its text: an
  exception's message routinely quotes the value that caused it.
- A message from any other library (asyncio, websockets, a Python warning) is withheld and
  replaced by where it came from, because nothing here vouches for what such text holds.
- At most LINES_PER_MINUTE lines are written a minute, so nobody can fill the log, whose
  storage is billed, by making the server complain.

``configure`` routes every logger in the process, warnings and otherwise uncaught errors through
this. Code in this package logs with ``logging.getLogger("hywt")`` and a literal message;
``server/tests/test_privacy.py`` holds it to that.
"""

from __future__ import annotations

import logging
import re
import sys
import threading
import time
import traceback
from collections.abc import Callable
from pathlib import Path
from typing import TextIO

PACKAGE: str = "hywt"
LINES_PER_MINUTE: int = 30
# How many of an error's steps through this package are named, innermost first.
MAX_STEPS: int = 3
DROPPED_LINE: str = "WARNING: %d more log lines were left out in the last minute"

_PACKAGE_FOLDER = Path(__file__).resolve().parent
_UNSAFE_NAME = re.compile(r"[^A-Za-z0-9_.]")


def where(error: BaseException) -> str:
    """An error as its type and the code it came through, such as
    ``KeyError at rooms.py:412 in _key < rooms.py:219 in receive``. Never its message."""
    name = _UNSAFE_NAME.sub("", type(error).__name__)[:64]
    frames = traceback.extract_tb(error.__traceback__)
    own = [frame for frame in frames if Path(frame.filename).resolve().parent == _PACKAGE_FOLDER]
    steps = [
        f"{Path(frame.filename).name}:{frame.lineno} in {_UNSAFE_NAME.sub('', frame.name)}"
        for frame in reversed((own or frames[-1:])[-MAX_STEPS:])
    ]
    return f"{name} at {' < '.join(steps)}" if steps else name


class PrivateFormatter(logging.Formatter):
    """Writes a record as its level and a sentence that cannot carry anyone's data."""

    def format(self, record: logging.LogRecord) -> str:
        own = record.name == PACKAGE or record.name.startswith(PACKAGE + ".")
        if own and isinstance(record.msg, str):
            text = record.msg
            args = record.args if isinstance(record.args, tuple) else ()
            if args and all(type(value) in (int, float, bool) for value in args):
                try:
                    text = text % args
                except (TypeError, ValueError):
                    text = record.msg
        else:
            source = _UNSAFE_NAME.sub("", record.name)[:40]
            text = f"{source}: message withheld ({Path(record.pathname).name}:{record.lineno})"
        error = record.exc_info[1] if record.exc_info else None
        if isinstance(error, BaseException):
            text = f"{text} ({where(error)})"
        return f"{record.levelname}: {text}"


class QuietHandler(logging.StreamHandler):  # type: ignore[type-arg]
    """Writes at most LINES_PER_MINUTE lines a minute, then says how many it left out."""

    def __init__(
        self, stream: TextIO | None = None, clock: Callable[[], float] = time.monotonic
    ) -> None:
        super().__init__(stream)
        self._clock = clock
        self._minute = -1
        self._written = 0
        self._dropped = 0

    def emit(self, record: logging.LogRecord) -> None:
        minute = int(self._clock() // 60)
        if minute != self._minute:
            dropped, self._dropped = self._dropped, 0
            self._minute, self._written = minute, 0
            if dropped:
                try:
                    self.stream.write(DROPPED_LINE % dropped + self.terminator)
                    self.flush()
                except Exception:
                    self.handleError(record)
        if self._written >= LINES_PER_MINUTE:
            self._dropped += 1
            return
        self._written += 1
        super().emit(record)


def configure(quiet: bool = False, stream: TextIO | None = None) -> QuietHandler:
    """Sends everything the process logs through one private, rate-limited handler."""
    # A handler that fails would otherwise print the record, text and arguments, to stderr.
    logging.raiseExceptions = False
    handler = QuietHandler(stream)
    handler.setFormatter(PrivateFormatter())
    root = logging.getLogger()
    for old in [old for old in root.handlers if isinstance(old, QuietHandler)]:
        root.removeHandler(old)
    root.addHandler(handler)
    root.setLevel(logging.WARNING)
    logger = logging.getLogger(PACKAGE)
    logger.setLevel(logging.ERROR if quiet else logging.WARNING)
    logger.propagate = True
    # websockets reports every malformed handshake at ERROR; those are a scanner's, not ours.
    library = logging.getLogger(PACKAGE + ".websockets")
    if not library.handlers:
        library.addHandler(logging.NullHandler())
    library.propagate = False
    logging.captureWarnings(True)

    # Python prints an error nothing caught with its message; these say only where it was.
    def uncaught(kind: type[BaseException], error: BaseException | None, trace: object) -> None:
        if error is not None and not isinstance(error, KeyboardInterrupt):
            logger.critical("an error nothing caught", exc_info=error)

    sys.excepthook = uncaught
    sys.unraisablehook = lambda found: uncaught(type(found.exc_value), found.exc_value, None)
    threading.excepthook = lambda found: uncaught(found.exc_type, found.exc_value, None)
    return handler
