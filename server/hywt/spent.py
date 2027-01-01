"""Who has had their allowance of relayed data, as the machine's firewall counts it.

A stream that cannot go directly reaches its viewer through this machine, over the TURN server
or over the relay here (``media_relay.py``). Both cost the same, so a visitor has one allowance
for the two together. Only the machine's firewall sees what both of them send, so it does the
counting: it stops the TURN server itself and lists the visitors who have had everything, and
the server here stops relaying to those (``limits.py``; ``infra/azure-vm/host/setup.sh`` is the
other side of this).

The folder it shares holds two files: ``seed``, which the firewall hashes addresses with, and
``spent``, the hash of each such visitor's address (``visitors.mark``), written anew every few
seconds.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from pathlib import Path

from .visitors import mark_of

# How often the list is read while anyone is being relayed.
LOOK_MS: int = 5000
# A list this old is one the machine stopped writing, and says nothing.
STALE_SECONDS: float = 60.0


class Spent:
    def __init__(self, folder: Path, clock: Callable[[], int]) -> None:
        self.clock = clock
        self._list = folder / "spent"
        # None when the firewall left none: no visitor can be told from another then.
        self.seed = _seed(folder / "seed")
        self._marks: frozenset[bytes] | None = None
        self._looked_ms: int | None = None

    def over(self, visitor: bytes) -> bool | None:
        """Whether the visitor has had its whole allowance; None when the machine doesn't say."""
        mark = mark_of(visitor)
        if not mark:
            return None
        now_ms = self.clock()
        if self._looked_ms is None or now_ms - self._looked_ms >= LOOK_MS:
            self._looked_ms = now_ms
            self._marks = self._look()
        return None if self._marks is None else mark in self._marks

    def _look(self) -> frozenset[bytes] | None:
        try:
            if time.time() - self._list.stat().st_mtime > STALE_SECONDS:
                return None
            return frozenset(map(bytes.fromhex, self._list.read_text("ascii").split()))
        except (OSError, ValueError):
            return None


def _seed(path: Path) -> int | None:
    try:
        seed = int(path.read_text("ascii"))
    except (OSError, ValueError):
        return None
    return seed if 0 <= seed < 1 << 32 else None
