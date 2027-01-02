"""Limits that keep one visitor from costing the site more than its share.

The site's bill grows with the bytes the server sends, and its rooms and sockets are few, so
each visitor (``visitors.py``: everything from one network address) gets an allowance of each
thing the server does for it. Someone using the site as meant never notices; a script that
hammers it is held back while everyone else carries on.

An allowance is a token bucket: up to ``burst`` saved up, coming back at ``per_second``. That
shape lets a real person do a lot at once (load the page, join a busy room, watch a film through
the relay) while bounding what any one address can draw over a day or a month.

The sizes are `Policy`'s defaults. On the virtual machine, a visitor that spent every allowance
around the clock for a month would draw about 175 GB, some $15 at $0.087 a GB, most of it
relayed video.

| Allowance | Counts | Past it |
| --- | --- | --- |
| REQUESTS | HTTP requests and WebSocket handshakes | 429 |
| PAGE_BYTES | The site's files sent (a 304 costs nothing) | 429 |
| SIGNALING | A signaling message's bytes plus every byte sent on because of it | closed, `rate` |
| FAILED_JOINS | Joins that named no room, a wrong password or a lost place | `slow_down` |
| NEW_ROOMS | Rooms created | `slow_down` |
| RENAMES | Changes of a member's name, each told to its whole room | `too_many_renames` |
| | and of the room's owner, told likewise | `owner_too_often` |
| | and members the owner kicked, told likewise | `kick_too_often` |
| CHAT | A chat message's bytes times everyone it is sent to | `chat_too_fast` |
| MARKS | A mark message's bytes plus every copy sent on | `marks_too_fast` |
| FEEDBACK | Notes of feedback posted on GitHub | `feedback_too_often` |
| FEEDBACK_ALL | Notes of feedback posted for anyone | `feedback_too_often` |
| RELAY | Stream bytes relayed to the visitor | not relayed until some comes back |
| RELAY_ALL | Stream bytes the relay sends anyone (off unless configured) | nobody is relayed |

RELAY covers what the TURN server sends a visitor too, which only the machine's firewall sees.
Where it counts, its word is the one that holds (``spent.py``). The count here is of the relay's
own bytes, for a server with no such firewall and for a moment when it says nothing.

A visitor also holds only so many signaling sockets, relay sockets and rooms at once.

Transport-free and clock-injected like the rooms and the relay. Nothing here knows an address:
a visitor is an opaque key, and only counts are ever reported.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, replace

from . import protocol

REQUESTS: str = "requests"
PAGE_BYTES: str = "page_bytes"
SIGNALING: str = "signaling"
FAILED_JOINS: str = "failed_joins"
NEW_ROOMS: str = "new_rooms"
RENAMES: str = "renames"
CHAT: str = "chat"
MARKS: str = "marks"
FEEDBACK: str = "feedback"
FEEDBACK_ALL: str = "feedback_all"
RELAY: str = "relay"
RELAY_ALL: str = "relay_all"
SIGNAL_SOCKETS: str = "signal_sockets"
MEDIA_SOCKETS: str = "media_sockets"
KINDS: tuple[str, ...] = (
    REQUESTS,
    PAGE_BYTES,
    SIGNALING,
    FAILED_JOINS,
    NEW_ROOMS,
    RENAMES,
    CHAT,
    MARKS,
    FEEDBACK,
    RELAY,
    SIGNAL_SOCKETS,
    MEDIA_SOCKETS,
)

# The one bucket of RELAY_ALL, and of FEEDBACK_ALL.
EVERYONE: bytes = b"everyone"
# Whom a table that is full counts every newcomer as: a shared, and so stricter, allowance.
_CROWD: bytes = b"crowd"
# Visitors one allowance remembers at once. A bucket that has refilled is forgotten, so this
# many are only ever held while that many addresses are all spending.
MAX_VISITORS: int = 50_000
SWEEP_MS: int = 10_000
# A full table is looked through for room at most this often, however many newcomers ask.
FULL_SWEEP_MS: int = 1000
# A visitor whose relay allowance ran out is relayed again once this share of it is back, so
# its streams do not start and stop every few seconds.
RELAY_RESUME: float = 0.05
# The days one visitor's relay allowance is for, and how many days of the server's as a whole
# are saved up.
RELAY_DAYS: float = 3.0
RELAY_ALL_DAYS_SAVED: float = 6.0
_DAY_SECONDS: float = 86_400.0


@dataclass(frozen=True)
class Allowance:
    """A token bucket's shape: at most `burst` saved up, `per_second` coming back."""

    burst: float
    per_second: float

    @classmethod
    def over_days(cls, burst: float, days: float) -> Allowance:
        """One that comes back whole in so many days."""
        return cls(burst, burst / (days * _DAY_SECONDS))


# 15 GB in three days: about five hours of relayed 1080p60.
DEFAULT_RELAY_PERSON_MB: int = 15_000
_DEFAULT_RELAY = Allowance.over_days(DEFAULT_RELAY_PERSON_MB * 1e6, RELAY_DAYS)
_DEFAULT_FEEDBACK_ALL = Allowance.over_days(40, 1)


@dataclass(frozen=True)
class Policy:
    """Every limit. None, or 0 for a count, means that one is not limited."""

    # A fresh page load is about 50 requests, and a classroom or an office is one address: 40
    # loads at once, then one every two seconds.
    requests: Allowance | None = Allowance(2000, 25)
    # The site is about 0.3 MB, the microphone's Standard noise suppressor 1.4 MB more the
    # first time someone turns their microphone on, and Advanced 19 MB more the first time
    # someone chooses it (each browser keeps both): 6 people choosing Advanced at once, or 75
    # fresh loads that use Standard (400 that use neither), then one more of those every 55
    # seconds. A reload costs nothing: the browser asks again and is told nothing changed.
    page_bytes: Allowance | None = Allowance(128 << 20, 32 << 10)
    # Joining a full room with every stream shared costs about 0.2 MB; after that a room is
    # quiet but for pings. A household doing that together is one address.
    signaling: Allowance | None = Allowance(4 << 20, 8 << 10)
    failed_joins: Allowance | None = Allowance(20, 1 / 10)
    # Loose, since a room is cheap to make: what one visitor may hold at once is `rooms`.
    new_rooms: Allowance | None = Allowance(30, 1 / 20)
    # Each one is a line on the screen of everyone in the room. A person changes their name, or
    # hands the room to a new owner, or kicks someone, a few times at most; a classroom is one
    # address.
    renames: Allowance | None = Allowance(30, 1 / 10)
    # A chat message is sent to everyone in the room, so it costs its bytes times all of them:
    # a room of 16 takes a short message a second from one address for good and about 300 at
    # once, and a message of text at the longest in a full room costs about 130 KB. A pasted
    # picture costs at most 240,000 bytes (the page keeps to that), and a box of the full length
    # in a full room about 525 KB. It comes back at half the signaling allowance's rate, which
    # counts each message too, so chat alone never reaches the limit that closes the socket.
    chat: Allowance | None = Allowance(protocol.CHAT_BURST, protocol.CHAT_PER_SECOND)
    # Marks on shared screens (points and lines) go to everyone too. Every byte counts within
    # `signaling` as well, which comes back faster than this, so marks alone never reach the
    # limit that closes the socket. The page keeps the same count and slows down before it runs
    # out (`web/js/marks-send.js`).
    marks: Allowance | None = Allowance(protocol.MARKS_BURST, protocol.MARKS_PER_SECOND)
    # Each one is an issue anyone can read, and someone has to. A few at once from one address,
    # then one every 12 minutes; and 40 a day from everyone, since a script with many addresses
    # could otherwise bury the project in them.
    feedback: Allowance | None = Allowance(5, 1 / 720)
    feedback_all: Allowance | None = _DEFAULT_FEEDBACK_ALL
    relay: Allowance | None = _DEFAULT_RELAY
    relay_all: Allowance | None = None
    signal_sockets: int = 32
    # Watching 15 screens and 15 microphones through the relay is 30 sockets a person.
    media_sockets: int = 128
    # Of the server's 64 by default, so it takes many addresses to fill it.
    rooms: int = 6


UNLIMITED = Policy(*(None,) * 12, 0, 0, 0)


def relay_policy(person_mb: int, server_mb_per_day: int, base: Policy | None = None) -> Policy:
    """`base` (the defaults) with the relay's two allowances, in megabytes: a visitor's for
    RELAY_DAYS and the whole server's for a day; 0 is none."""
    saved_mb = server_mb_per_day * RELAY_ALL_DAYS_SAVED
    return replace(
        base or Policy(),
        relay=Allowance.over_days(person_mb * 1e6, RELAY_DAYS) if person_mb else None,
        relay_all=Allowance.over_days(saved_mb * 1e6, RELAY_ALL_DAYS_SAVED) if saved_mb else None,
    )


class Limits:
    def __init__(
        self,
        clock: Callable[[], int],
        policy: Policy = UNLIMITED,
        spent: Callable[[bytes], bool | None] | None = None,
    ) -> None:
        """`spent` is whether the machine counted a visitor past RELAY, or None when it has no
        word on them (`Spent.over`)."""
        self.clock = clock
        self.policy = policy
        self._spent = spent if policy.relay is not None else None
        self._allowances: dict[str, Allowance] = {
            kind: allowance
            for kind in (*KINDS, FEEDBACK_ALL, RELAY_ALL)
            if isinstance(allowance := getattr(policy, kind), Allowance)
        }
        # kind -> visitor -> [tokens, when they were last counted]. No entry means a full
        # bucket.
        self._buckets: dict[str, dict[bytes, list[float]]] = {kind: {} for kind in self._allowances}
        self._held: dict[str, dict[bytes, int]] = {SIGNAL_SOCKETS: {}, MEDIA_SOCKETS: {}}
        self._refused: dict[str, int] = dict.fromkeys(KINDS, 0)
        self._reported: dict[str, int] = dict(self._refused)
        self._refusers: set[bytes] = set()
        self._swept_ms = clock()
        self._full_swept_ms: dict[str, int] = {}

    # Allowances -------------------------------------------------------------------------------

    def take(self, kind: str, visitor: bytes, amount: float = 1.0) -> bool:
        """Spends `amount` of the visitor's allowance, or spends nothing and refuses."""
        bucket = self._bucket(kind, visitor)
        if bucket is None:
            return True
        if bucket[0] < amount:
            self.refuse(kind, visitor)
            return False
        bucket[0] -= amount
        return True

    def use(self, kind: str, visitor: bytes, amount: float) -> bool:
        """Counts `amount` already used against the visitor's allowance, down to nothing; False
        once none is left."""
        bucket = self._bucket(kind, visitor)
        if bucket is None:
            return True
        bucket[0] = max(0.0, bucket[0] - amount)
        return bucket[0] > 0.0

    def has(self, kind: str, visitor: bytes, amount: float = 1.0) -> bool:
        """Whether the visitor could take `amount`, without taking it or counting a refusal."""
        bucket = self._bucket(kind, visitor)
        return bucket is None or bucket[0] >= amount

    def refuse(self, kind: str, visitor: bytes) -> None:
        """Counts a refusal, here or one a caller decided (a visitor's rooms)."""
        self._refused[kind] += 1
        if len(self._refusers) < MAX_VISITORS:
            self._refusers.add(visitor)

    def _bucket(self, kind: str, visitor: bytes) -> list[float] | None:
        """The visitor's bucket for `kind`, brought up to now; None when `kind` is unlimited."""
        allowance = self._allowances.get(kind)
        if allowance is None:
            return None
        now_ms = self.clock()
        table = self._buckets[kind]
        bucket = table.get(visitor)
        if bucket is None:
            if len(table) >= MAX_VISITORS and visitor != _CROWD:
                swept_ms = self._full_swept_ms.get(kind)
                if swept_ms is None or now_ms - swept_ms >= FULL_SWEEP_MS:
                    self._full_swept_ms[kind] = now_ms
                    self._sweep(kind, now_ms)
                if len(table) >= MAX_VISITORS:
                    return self._bucket(kind, _CROWD)
            bucket = table[visitor] = [allowance.burst, float(now_ms)]
            return bucket
        elapsed = max(0.0, now_ms - bucket[1]) / 1000.0
        bucket[0] = min(allowance.burst, bucket[0] + elapsed * allowance.per_second)
        bucket[1] = float(now_ms)
        return bucket

    # The relay --------------------------------------------------------------------------------

    def relay_open(self, visitor: bytes) -> bool:
        """Whether the relay may start sending to `visitor`: it, and the server as a whole,
        have RELAY_RESUME of their allowance, or the machine says the visitor has some left."""
        over = self._spent(visitor) if self._spent else None
        mine = self._resumes(RELAY, visitor) if over is None else not over
        if mine and self._resumes(RELAY_ALL, EVERYONE):
            return True
        self.refuse(RELAY, visitor)
        return False

    def _resumes(self, kind: str, who: bytes) -> bool:
        allowance = self._allowances.get(kind)
        return allowance is None or self.has(kind, who, allowance.burst * RELAY_RESUME)

    def relay_sent(self, visitor: bytes, size: int) -> bool:
        """Counts `size` bytes the relay sent `visitor`; False, a refusal, once it must stop."""
        mine = self.use(RELAY, visitor, size)
        over = self._spent(visitor) if self._spent else None
        if over is not None:
            mine = not over
        everyone = self.use(RELAY_ALL, EVERYONE, size)
        if mine and everyone:
            return True
        self.refuse(RELAY, visitor)
        return False

    # Sockets ----------------------------------------------------------------------------------

    def room_for(self, kind: str, visitor: bytes) -> bool:
        """Whether the visitor may hold one more socket of `kind`."""
        most = int(getattr(self.policy, kind))
        return most <= 0 or self._held[kind].get(visitor, 0) < most

    def hold(self, kind: str, visitor: bytes) -> bool:
        """Counts a socket the visitor opened, or refuses it; pair with `release`."""
        if not self.room_for(kind, visitor):
            self.refuse(kind, visitor)
            return False
        held = self._held[kind]
        held[visitor] = held.get(visitor, 0) + 1
        return True

    def release(self, kind: str, visitor: bytes) -> None:
        held = self._held[kind]
        count = held.get(visitor, 0) - 1
        if count > 0:
            held[visitor] = count
        else:
            held.pop(visitor, None)

    # Upkeep -----------------------------------------------------------------------------------

    def tick(self) -> None:
        """Forgets every bucket that has refilled. Cheap to call often."""
        now_ms = self.clock()
        if now_ms - self._swept_ms < SWEEP_MS:
            return
        self._swept_ms = now_ms
        for kind in self._buckets:
            self._sweep(kind, now_ms)

    def _sweep(self, kind: str, now_ms: int) -> None:
        allowance = self._allowances[kind]
        table = self._buckets[kind]
        for visitor, (tokens, counted_ms) in list(table.items()):
            elapsed = max(0.0, now_ms - counted_ms) / 1000.0
            if tokens + elapsed * allowance.per_second >= allowance.burst:
                del table[visitor]

    def stats(self) -> dict[str, int]:
        """Counts only: how many visitors are connected and what has been refused."""
        relay_all = self._bucket(RELAY_ALL, EVERYONE)
        return {
            "visitors": len(self._held[SIGNAL_SOCKETS]),
            **{f"refused_{kind}": count for kind, count in self._refused.items()},
            **({"relay_left_mb": int(relay_all[0] // 1_000_000)} if relay_all else {}),
        }

    def report(self) -> tuple[dict[str, int], int] | None:
        """What was refused since the last report, by kind, and from how many visitors; None
        when nothing was."""
        fresh = {kind: self._refused[kind] - self._reported[kind] for kind in KINDS}
        visitors = len(self._refusers)
        self._reported = dict(self._refused)
        self._refusers.clear()
        return (fresh, visitors) if any(fresh.values()) else None
