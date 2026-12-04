"""Direct media signaling: the WebRTC offer, answer and ICE candidates that let a sharer stream
straight to each viewer, peer to peer, instead of through the media relay.

Ported from the game's coordinator (``server/coordinator/media_signal.py`` in Untitled Friends
Game), with a stream named by its sharer and kind instead of a venue.

A member sends ``{"type": "media_signal", "sharer", "kind", "to", "signal"}`` plus a
``description`` (offer, answer) or a ``candidate`` (candidate); ``relay`` sends a viewer to the
relay and ``end`` closes a direct link. The server forwards it, adding ``from``, only between
two current room members one of whom is that stream's sharer, while it shares, so a stranger can
neither start nor watch a stream and nobody can signal about a stream that is not shared. The
stream itself never reaches the server: it runs over a DTLS-encrypted WebRTC data channel whose
fingerprints travel in these descriptions over the members' TLS signaling sockets.

A sharer whose direct viewers are full may answer a viewer's offer with ``forward``, naming in
``via`` viewers it streams to directly. The server keeps only current members other than the
sharer and the viewer, and sends ``relay`` instead when none is left. The viewer may then
signal those forwarders, and they it, for the rest of the share: a forwarder hands on the same
sealed messages it receives, so it neither re-encodes nor can read more than any viewer can.
From anyone but the sharer a ``forward`` is dropped. The viewers a sharer names may themselves
be forwarded viewers, so forwarders chain into a tree several hops deep; that needs nothing more
here, since the tree's shape travels on the data channels.

Signals that lose a race (the share ended, the member left) are dropped silently; a malformed
one is a control error. Each pair that may signal gets MAX_SIGNALS_PER_PAIR per share, so one
member cannot flood another.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from . import protocol
from .protocol import MEDIA_SIGNALS, has_keys

# Offer, answer, a few dozen candidates and some retries for one viewer of one share.
MAX_SIGNALS_PER_PAIR: int = 96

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
    if kind in ("offer", "answer"):
        keys.append("description")
    elif kind == "candidate":
        keys.append("candidate")
    elif kind == "forward":
        keys.append("via")
    description = message.get("description")
    return (
        has_keys(message, keys, [])
        and protocol.valid_stream_kind(message.get("kind"))
        and protocol.valid_integer(message.get("sharer"), 1, protocol.MAX_MEMBER_ID)
        and protocol.valid_integer(message.get("to"), 1, protocol.MAX_MEMBER_ID)
        and (
            kind not in ("offer", "answer")
            or (protocol.valid_sdp(description) and description["type"] == kind)
        )
        and (kind != "candidate" or protocol.valid_candidate(message.get("candidate")))
        and (kind != "forward" or valid_via(message.get("via")))
    )


def valid_via(value: object) -> bool:
    """1 to MAX_MEDIA_FORWARDERS distinct member ids."""
    return (
        isinstance(value, list)
        and 1 <= len(value) <= protocol.MAX_MEDIA_FORWARDERS
        and all(protocol.valid_integer(item, 1, protocol.MAX_MEMBER_ID) for item in value)
        and len({int(item) for item in value}) == len(value)
    )


class MediaSignals:
    """Forwards media signals between a stream's sharer and its viewers, and between a viewer
    and the forwarders its sharer named, within budgets."""

    def __init__(self) -> None:
        # (room, sharer, kind, sharer, viewer) or, between two viewers,
        # (room, sharer, kind, lower, higher) -> signals passed either way this share. A viewer
        # pair never includes the sharer, so the two never meet.
        self._counts: dict[tuple[str, int, str, int, int], int] = {}
        # (room, sharer, kind, viewer) -> the forwarders the sharer last named it this share.
        self._forwarders: dict[tuple[str, int, str, int], set[int]] = {}

    def events(
        self,
        room: str,
        has_member: HasMember,
        sender: int,
        message: Message,
        sharing: Sharing,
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
        count = self._counts.get(key, 0)
        if count >= MAX_SIGNALS_PER_PAIR:
            return []
        self._counts[key] = count + 1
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
        for key in [key for key in self._counts if key[:3] == stream]:
            del self._counts[key]
        for named in [key for key in self._forwarders if key[:3] == stream]:
            del self._forwarders[named]

    def drop_member(self, room: str, member_id: int) -> None:
        for key in [
            key for key in self._counts if key[0] == room and member_id in (key[1], key[3], key[4])
        ]:
            del self._counts[key]
        for named in list(self._forwarders):
            if named[0] != room:
                continue
            members = self._forwarders[named]
            members.discard(member_id)
            if member_id in (named[1], named[3]) or not members:
                del self._forwarders[named]

    def close_room(self, room: str) -> None:
        for key in [key for key in self._counts if key[0] == room]:
            del self._counts[key]
        for named in [key for key in self._forwarders if key[0] == room]:
            del self._forwarders[named]

    def pair_count(self) -> int:
        return len(self._counts)

    def forwarded_viewers(self) -> int:
        return len(self._forwarders)
