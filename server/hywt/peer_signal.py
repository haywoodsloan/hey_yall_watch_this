"""Peer signaling: the WebRTC offer, answer and ICE candidates that give two members of a room
the one connection they share.

Every stream that passes between two members, whichever of them shares it or passes it on,
rides that one connection as a data channel of its own (``media_signal.py`` says which), so a
second stream between the same two needs no handshake here at all.

A member sends ``{"type": "peer_signal", "to", "signal"}``: ``call`` asks the other member to
offer a connection; ``offer`` and ``answer`` add a ``description`` and ``candidate`` a
``candidate``; ``bye`` says the sender closed the connection. All but ``call`` carry the
connection's ``session``, its offerer's pick, so the page can drop a signal meant for a
connection it has since replaced. The server forwards a signal, adding ``from``, between any
two current members of one room: they hold the room's keys and may watch each other's streams
anyway, and the connection's fingerprints travel in these descriptions over the members' TLS
signaling sockets. It reads nothing in them beyond their shape.

A signal for a member who is gone is dropped silently; a malformed one is a control error.
Each pair has a budget, MAX_SIGNALS_PER_PAIR saved up and one back every SIGNAL_REFILL_MS, so
one member cannot flood another, and a pair whose connection keeps failing can keep trying at
that pace.
"""

from __future__ import annotations

from typing import Any

from . import protocol
from .media_signal import Budget, Event, HasMember, Message
from .protocol import PEER_SIGNALS, has_keys

# A call, an offer, an answer and a few dozen candidates each way, for three connections.
MAX_SIGNALS_PER_PAIR: int = 240
SIGNAL_REFILL_MS: int = 500


def valid(message: Message) -> bool:
    """Whether `message` is a well-formed peer signal, before any membership check."""
    kind = message.get("signal")
    if not isinstance(kind, str) or kind not in PEER_SIGNALS:
        return False
    keys = ["type", "to", "signal"]
    if kind != "call":
        keys.append("session")
    if kind in ("offer", "answer"):
        keys.append("description")
    elif kind == "candidate":
        keys.append("candidate")
    description: Any = message.get("description")
    return (
        has_keys(message, keys, [])
        and protocol.valid_integer(message.get("to"), 1, protocol.MAX_MEMBER_ID)
        and (
            kind == "call"
            or protocol.valid_integer(message.get("session"), 1, protocol.MAX_PEER_SESSION)
        )
        and (
            kind not in ("offer", "answer")
            or (protocol.valid_sdp(description) and description["type"] == kind)
        )
        and (kind != "candidate" or protocol.valid_candidate(message.get("candidate")))
    )


class PeerSignals:
    """Forwards peer signals between two members of a room, within a budget per pair."""

    def __init__(self) -> None:
        # (room, lower, higher) -> what the two may still pass either way.
        self._budget = Budget(MAX_SIGNALS_PER_PAIR, SIGNAL_REFILL_MS)

    def events(
        self, room: str, has_member: HasMember, sender: int, message: Message, now_ms: int
    ) -> list[Event]:
        """The forwarded signal, nothing when it has nowhere to go, or a control error."""
        if not valid(message):
            return [{"to": sender, "message": {"type": "error", "reason": "invalid_peer_signal"}}]
        to = int(message["to"])
        if to == sender or not has_member(to):
            return []
        if not self._budget.take((room, min(sender, to), max(sender, to)), now_ms):
            return []
        return [{"to": to, "message": {**message, "from": sender}}]

    def drop_member(self, room: str, member_id: int) -> None:
        self._budget.forget(lambda key: key[0] == room and member_id in key[1:])

    def close_room(self, room: str) -> None:
        self._budget.forget(lambda key: key[0] == room)

    def pair_count(self) -> int:
        return len(self._budget)
