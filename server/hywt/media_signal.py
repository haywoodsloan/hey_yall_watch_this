"""Media signaling: how a viewer and a source agree that one stream flows between them, peer to
peer, instead of through the media relay.

Ported from the game's coordinator (``server/coordinator/media_signal.py`` in Untitled Friends
Game), with a stream named by its sharer and kind instead of a venue, and with the WebRTC
handshake moved out: two members share one connection for every stream between them
(``peer_signal.py``), so these signals only say which streams ride it.

A member sends ``{"type": "media_signal", "sharer", "kind", "to", "signal"}``. A viewer's
``ask`` asks a source for the stream; ``blind`` on it says the viewer cannot reach that source
itself and wants to be sent elsewhere. The source's ``accept`` takes the viewer, which then
opens the stream's channel on their connection; ``relay`` sends it to the relay; ``end`` from
either lets the other go. The server forwards a signal, adding ``from``, only between two
current room members one of whom is that stream's sharer, while it shares, so a stranger can
neither start nor watch a stream and nobody can signal about a stream that is not shared. The
stream itself never reaches the server.

A sharer whose direct viewers are full may answer a viewer's ask with ``forward``, naming in
``via`` viewers it streams to directly. The server keeps only current members other than the
sharer and the viewer, and sends ``relay`` instead when none is left. The viewer may then
signal those forwarders, and they it, for the rest of the share: a forwarder hands on the same
sealed messages it receives, so it neither re-encodes nor can read more than any viewer can.
From anyone but the sharer a ``forward`` is dropped. The viewers a sharer names may themselves
be forwarded viewers, so forwarders chain into a tree several hops deep; that needs nothing more
here, since the tree's shape travels on the data channels.

A sharer may ask a viewer to see whether it reaches a friend directly, with ``try`` and the
friend's id in ``friend``; a viewer that does says ``reached`` to the sharer, naming the friend.
The server passes a ``try`` only from the sharer and a ``reached`` only to it, and drops one whose
friend has left. Neither lets the two viewers signal each other about the stream: a ``forward``
does that.

A viewer whose computer cannot keep up with the stream as sent, and so asks for it in H.264,
tells the sharer so with ``behind`` (no other keys) every few seconds while it does, so the
sharer's page can name who its share is held to H.264 for. The server forwards a ``behind`` only
from another member to the sharer itself; one to a forwarder, or from the sharer, is dropped
silently. It is counted against the pair's budget and the sender's signaling allowance as every
media signal is, so it needs no allowance of its own.

Signals that lose a race (the share ended, the member left) are dropped silently; a malformed
one is a control error. Each pair that may signal has a budget per share, MAX_SIGNALS_PER_PAIR
saved up and one back every SIGNAL_REFILL_MS, so one member cannot flood another and a viewer
that keeps trying to leave the relay for a direct route is never out of tries for good.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from . import protocol
from .protocol import MEDIA_SIGNALS, has_keys

# Asks, their answers, moves and returns from the relay for one viewer of one share.
MAX_SIGNALS_PER_PAIR: int = 96
SIGNAL_REFILL_MS: int = 1000

Message = dict[str, Any]
Event = dict[str, Any]
# (room, sharer, kind) -> whether that stream is shared now.
Sharing = Callable[[str, int, str], bool]
HasMember = Callable[[int], bool]


def valid(message: Message) -> bool:
    """Whether `message` is a well-formed media signal, before any membership check."""
    kind = message.get("signal")
    if not isinstance(kind, str) or kind not in MEDIA_SIGNALS:
        return False
    keys = ["type", "sharer", "kind", "to", "signal"]
    if kind == "forward":
        keys.append("via")
    elif kind in ("try", "reached"):
        keys.append("friend")
    return (
        has_keys(message, keys, ["blind"] if kind == "ask" else [])
        and protocol.valid_stream_kind(message.get("kind"))
        and protocol.valid_integer(message.get("sharer"), 1, protocol.MAX_MEMBER_ID)
        and protocol.valid_integer(message.get("to"), 1, protocol.MAX_MEMBER_ID)
        and message.get("blind", True) is True
        and (kind != "forward" or valid_via(message.get("via")))
        and (
            kind not in ("try", "reached")
            or protocol.valid_integer(message.get("friend"), 1, protocol.MAX_MEMBER_ID)
        )
    )


def valid_via(value: object) -> bool:
    """1 to MAX_MEDIA_FORWARDERS distinct member ids."""
    return (
        isinstance(value, list)
        and 1 <= len(value) <= protocol.MAX_MEDIA_FORWARDERS
        and all(protocol.valid_integer(item, 1, protocol.MAX_MEMBER_ID) for item in value)
        and len({int(item) for item in value}) == len(value)
    )


class Budget:
    """What a pair may still pass: `most` saved up, one back every `refill_ms`."""

    def __init__(self, most: int, refill_ms: int) -> None:
        self.most = most
        self.refill_ms = refill_ms
        # key -> [signals left, when the count was last brought up to date]
        self._left: dict[tuple[Any, ...], list[int]] = {}

    def take(self, key: tuple[Any, ...], now_ms: int) -> bool:
        """Counts one signal for `key`; False once it has none left."""
        left = self._left.setdefault(key, [self.most, now_ms])
        back = max(0, now_ms - left[1]) // self.refill_ms
        if back:
            left[0] = min(self.most, left[0] + back)
            left[1] = now_ms if left[0] == self.most else left[1] + back * self.refill_ms
        if left[0] <= 0:
            return False
        left[0] -= 1
        return True

    def forget(self, matches: Callable[[tuple[Any, ...]], bool]) -> None:
        for key in [key for key in self._left if matches(key)]:
            del self._left[key]

    def __len__(self) -> int:
        return len(self._left)


class MediaSignals:
    """Forwards media signals between a stream's sharer and its viewers, and between a viewer
    and the forwarders its sharer named, within budgets."""

    def __init__(self) -> None:
        # (room, sharer, kind, sharer, viewer) or, between two viewers,
        # (room, sharer, kind, lower, higher) -> what they may still pass either way this
        # share. A viewer pair never includes the sharer, so the two never meet.
        self._budget = Budget(MAX_SIGNALS_PER_PAIR, SIGNAL_REFILL_MS)
        # (room, sharer, kind, viewer) -> the forwarders the sharer last named it this share.
        self._forwarders: dict[tuple[str, int, str, int], set[int]] = {}

    def events(
        self,
        room: str,
        has_member: HasMember,
        sender: int,
        message: Message,
        sharing: Sharing,
        now_ms: int = 0,
    ) -> list[Event]:
        """The forwarded signal, nothing when the gate refuses it, or a control error."""
        if not valid(message):
            return [{"to": sender, "message": {"type": "error", "reason": "invalid_media_signal"}}]
        sharer = int(message["sharer"])
        kind = str(message["kind"])
        to = int(message["to"])
        if to == sender or not has_member(to) or not sharing(room, sharer, kind):
            return []
        forwarded = dict(message)
        if message["signal"] == "behind" and (to != sharer or sender == sharer):
            return []
        if message["signal"] in ("try", "reached"):
            # A `try` only from the sharer, a `reached` only to it, about a third member.
            friend = int(message["friend"])
            end = sender if message["signal"] == "try" else to
            if end != sharer or friend in (sharer, sender, to) or not has_member(friend):
                return []
        if sharer in (sender, to):
            key = (room, sharer, kind, sharer, to if sharer == sender else sender)
            if message["signal"] == "forward":
                if sharer != sender:
                    return []
                forwarded = self._forward(room, has_member, sharer, kind, to, message)
        elif message["signal"] != "forward" and self._linked(room, sharer, kind, sender, to):
            key = (room, sharer, kind, min(sender, to), max(sender, to))
        else:
            return []
        if not self._budget.take(key, now_ms):
            return []
        forwarded["from"] = sender
        return [{"to": to, "message": forwarded}]

    def _forward(
        self,
        room: str,
        has_member: HasMember,
        sharer: int,
        kind: str,
        viewer: int,
        message: Message,
    ) -> Message:
        """The sharer's `forward` as sent on: its usable forwarders, or `relay` for none."""
        via: list[int] = []
        for item in message["via"]:
            member = int(item)
            if member not in (sharer, viewer) and has_member(member):
                via.append(member)
        if not via:
            return {
                "type": "media_signal",
                "sharer": sharer,
                "kind": kind,
                "to": viewer,
                "signal": "relay",
            }
        self._forwarders[(room, sharer, kind, viewer)] = set(via)
        return {**message, "via": via}

    def _linked(self, room: str, sharer: int, kind: str, one: int, other: int) -> bool:
        """Whether the sharer named one of these viewers a forwarder for the other."""
        return other in self._forwarders.get(
            (room, sharer, kind, one), ()
        ) or one in self._forwarders.get((room, sharer, kind, other), ())

    def reset_stream(self, room: str, sharer: int, kind: str) -> None:
        """A stream started or ended: its pairs start afresh."""
        stream = (room, sharer, kind)
        self._budget.forget(lambda key: key[:3] == stream)
        for named in [key for key in self._forwarders if key[:3] == stream]:
            del self._forwarders[named]

    def drop_member(self, room: str, member_id: int) -> None:
        self._budget.forget(lambda key: key[0] == room and member_id in (key[1], key[3], key[4]))
        for named in list(self._forwarders):
            if named[0] != room:
                continue
            members = self._forwarders[named]
            members.discard(member_id)
            if member_id in (named[1], named[3]) or not members:
                del self._forwarders[named]

    def close_room(self, room: str) -> None:
        self._budget.forget(lambda key: key[0] == room)
        for named in [key for key in self._forwarders if key[0] == room]:
            del self._forwarders[named]

    def pair_count(self) -> int:
        return len(self._budget)

    def forwarded_viewers(self) -> int:
        return len(self._forwarders)
