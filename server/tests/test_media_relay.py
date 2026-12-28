"""White-box tests of the media relay, ported from the game's coordinator tests."""

from __future__ import annotations

import unittest
from dataclasses import replace

from hywt import media_relay
from hywt.limits import RELAY, UNLIMITED, Allowance, Limits
from hywt.media_relay import (
    CACHE_BYTES,
    CLOSE_CAPACITY,
    CLOSE_ENDED,
    CLOSE_GONE,
    CLOSE_INVALID,
    CLOSE_OVERFLOW,
    CLOSE_RATE,
    CLOSE_REPLACED,
    CLOSE_TICKET,
    FLAG_DROPPABLE,
    FLAG_END,
    FLAG_FULL,
    FLAG_KEY,
    FLAG_START,
    FLAG_STRONG,
    FLAG_WHOLE,
    KIND_ACCEPTED,
    KIND_AUDIO,
    KIND_CONFIG,
    KIND_LAYER,
    KIND_VIDEO,
    KIND_VIEWERS,
    LAYER_FULL,
    LAYER_PLAIN,
    LAYER_STEPPED,
    LAYER_WORLD,
    MAX_LAYER_REQUESTS_PER_SECOND,
    MAX_MESSAGE_BYTES,
    REDEEM_TIMEOUT_MS,
    TICKET_TTL_MS,
    VIEWER_DROP_BYTES,
    WIRE_VERSION,
    MediaRelay,
)

from .support import Clock, FakeSocket

ROOM = "ABCDE"
CAPS = media_relay.CAP_LAYERS | media_relay.CAP_FORMS | media_relay.CAP_KEYS
ACCEPTED = bytes((WIRE_VERSION, KIND_ACCEPTED, 0, CAPS))


def message(kind: int, flags: int, body: bytes = b"") -> bytes:
    return bytes((WIRE_VERSION, kind, flags)) + body


def config(tag: bytes = b"c") -> bytes:
    return message(KIND_CONFIG, FLAG_WHOLE, tag)


def video(flags: int, body: bytes = b"v") -> bytes:
    return message(KIND_VIDEO, flags, body)


def key(body: bytes = b"k") -> bytes:
    return video(FLAG_WHOLE | FLAG_KEY, body)


def delta(body: bytes = b"d") -> bytes:
    return video(FLAG_WHOLE, body)


def audio(body: bytes = b"a") -> bytes:
    return message(KIND_AUDIO, FLAG_WHOLE | FLAG_KEY, body)


def viewers(count: int, full: int = 0, plain: int = 0, stepped: int = 0) -> bytes:
    counts = (count, full, plain, stepped)
    return message(KIND_VIEWERS, 0, b"".join(value.to_bytes(2, "little") for value in counts))


def full_config(tag: bytes = b"fc") -> bytes:
    return message(KIND_CONFIG, FLAG_WHOLE | FLAG_FULL, tag)


def full_key(body: bytes = b"fk") -> bytes:
    return video(FLAG_WHOLE | FLAG_KEY | FLAG_FULL, body)


def full_delta(body: bytes = b"fd") -> bytes:
    return video(FLAG_WHOLE | FLAG_FULL, body)


def strong_config(tag: bytes = b"sc") -> bytes:
    return message(KIND_CONFIG, FLAG_WHOLE | FLAG_FULL | FLAG_STRONG, tag)


def layer(value: int) -> bytes:
    return message(KIND_LAYER, 0, bytes((value,)))


# A viewer's ask for a keyframe, and the relay's to the sharer for the world or the full layer.
KEY_ASK = message(media_relay.KIND_KEY_ASK, 0, b"\x00")
WORLD_ASK = KEY_ASK
FULL_ASK = message(media_relay.KIND_KEY_ASK, FLAG_FULL, b"\x00")


def asks(sock: FakeSocket) -> list[bytes]:
    return [packet for packet in sock.sent if packet[1] == media_relay.KIND_KEY_ASK]


class RelayCase(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = Clock(1000)
        self.changes: list[tuple[str, int, str, bool]] = []
        self.relay = MediaRelay(self.clock, lambda *change: self.changes.append(change))

    def open(
        self,
        member_id: int,
        role: str,
        sharer: int = 1,
        kind: str = "screen",
        room: str = ROOM,
        visitor: bytes = b"",
    ) -> FakeSocket:
        """A relay socket that has redeemed a fresh ticket: `member_id` sharing its own `kind`
        stream, or watching `sharer`'s, from `visitor`'s address."""
        sock = FakeSocket()
        self.assertNotEqual(self.relay.accept(sock, visitor), 0)
        source = member_id if role == "share" else sharer
        ticket = self.relay.issue_ticket(room, member_id, source, kind, role)
        sock.inbox.append(ticket.encode("ascii"))
        self.relay.process()
        return sock

    def share(self, *packets: bytes, sock: FakeSocket) -> None:
        sock.inbox.extend(packets)
        self.relay.process()


class TicketTest(RelayCase):
    def test_a_ticket_admits_a_sharer_once_and_announces_it(self) -> None:
        sharer = self.open(1, "share")
        self.assertEqual(sharer.sent, [ACCEPTED])
        self.assertEqual(self.changes, [(ROOM, 1, "screen", True)])
        self.assertTrue(self.relay.sharing(ROOM, 1, "screen"))
        self.assertFalse(self.relay.sharing(ROOM, 1, "mic"))
        self.assertEqual(self.relay.streams(ROOM), [(1, "screen")])
        self.assertEqual(len(self.relay.issue_ticket(ROOM, 2, 1, "screen", "watch")), 22)

    def test_bad_reused_and_expired_tickets_close_with_the_ticket_code(self) -> None:
        ticket = self.relay.issue_ticket(ROOM, 1, 1, "screen", "share")
        stale = self.relay.issue_ticket(ROOM, 2, 2, "mic", "share")
        for packet in (b"nope", b"\xff" * 22, ticket.encode() + b"x"):
            sock = FakeSocket()
            self.relay.accept(sock)
            sock.inbox.append(packet)
            self.relay.process()
            self.assertEqual(sock.sent_close_code, CLOSE_TICKET, packet)
        first = FakeSocket()
        self.relay.accept(first)
        first.inbox.append(ticket.encode())
        self.relay.process()
        self.assertEqual(first.sent, [ACCEPTED])
        self.clock.now_ms += TICKET_TTL_MS
        again = FakeSocket()
        self.relay.accept(again)
        again.inbox.append(ticket.encode())
        late = FakeSocket()
        self.relay.accept(late)
        late.inbox.append(stale.encode())
        self.relay.process()
        self.assertEqual(again.sent_close_code, CLOSE_TICKET)
        self.assertEqual(late.sent_close_code, CLOSE_TICKET)

    def test_a_socket_without_a_ticket_in_time_is_closed(self) -> None:
        sock = FakeSocket()
        self.relay.accept(sock)
        self.clock.now_ms += REDEEM_TIMEOUT_MS - 1
        self.relay.process()
        self.assertIsNone(sock.sent_close_code)
        self.clock.now_ms += 1
        self.relay.process()
        self.assertEqual(sock.sent_close_code, CLOSE_TICKET)
        self.assertEqual(self.relay.socket_count(), 0)

    def test_a_newer_ticket_for_the_same_stream_and_role_replaces_the_older(self) -> None:
        first = self.relay.issue_ticket(ROOM, 1, 1, "screen", "share")
        other = self.relay.issue_ticket(ROOM, 1, 1, "mic", "share")
        self.relay.issue_ticket(ROOM, 1, 1, "screen", "share")
        sock = FakeSocket()
        self.relay.accept(sock)
        sock.inbox.append(first.encode())
        self.relay.process()
        self.assertEqual(sock.sent_close_code, CLOSE_TICKET)
        # A ticket for the member's other stream stands.
        mic = FakeSocket()
        self.relay.accept(mic)
        mic.inbox.append(other.encode())
        self.relay.process()
        self.assertEqual(mic.sent, [ACCEPTED])

    def test_every_member_shares_its_own_streams_and_watching_needs_a_sharer(self) -> None:
        self.open(1, "share")
        beside = self.open(2, "share")
        self.assertEqual(beside.sent, [ACCEPTED])
        idle = self.open(2, "watch", sharer=3)
        self.assertEqual(idle.sent_close_code, CLOSE_ENDED)
        elsewhere = self.open(2, "watch", room="FGHIJ")
        self.assertEqual(elsewhere.sent_close_code, CLOSE_ENDED)
        self.assertEqual(self.relay.streams(ROOM), [(1, "screen"), (2, "screen")])

    def test_a_members_screen_and_mic_are_separate_streams(self) -> None:
        screen = self.open(1, "share")
        mic = self.open(1, "share", kind="mic")
        self.assertEqual(mic.sent, [ACCEPTED])
        self.assertIsNone(screen.sent_close_code)
        self.assertEqual(self.relay.streams(ROOM), [(1, "screen"), (1, "mic")])
        heard = self.open(2, "watch", kind="mic")
        self.share(audio(), sock=mic)
        self.assertEqual(heard.sent, [ACCEPTED, audio()])
        self.share(config(), key(), sock=screen)
        self.assertEqual(heard.sent, [ACCEPTED, audio()])

    def test_capacity_is_the_configured_socket_count(self) -> None:
        self.relay.configure(4, 16)
        for _index in range(4):
            self.assertNotEqual(self.relay.accept(FakeSocket()), 0)
        self.assertEqual(self.relay.accept(FakeSocket()), 0)

    def test_a_full_ticket_table_issues_none(self) -> None:
        self.relay.configure(4, 2)
        self.assertTrue(self.relay.issue_ticket(ROOM, 1, 1, "screen", "share"))
        self.assertTrue(self.relay.issue_ticket(ROOM, 2, 2, "screen", "share"))
        self.assertEqual(self.relay.issue_ticket(ROOM, 3, 3, "screen", "share"), "")


class ForwardingTest(RelayCase):
    def test_messages_reach_viewers_verbatim_and_a_late_viewer_starts_at_the_keyframe(self) -> None:
        sharer = self.open(1, "share")
        early = self.open(2, "watch")
        self.assertEqual(early.sent, [ACCEPTED])
        self.assertEqual(sharer.sent[-1], viewers(1))
        stream = [config(), key(b"k1"), audio(), delta(b"d1"), key(b"k2"), delta(b"d2"), audio()]
        self.share(*stream, sock=sharer)
        self.assertEqual(early.sent[1:], stream)
        late = self.open(3, "watch")
        self.assertEqual(late.sent, [ACCEPTED, config(), key(b"k2"), delta(b"d2"), audio()])
        self.assertEqual(sharer.sent[-1], viewers(2))
        self.share(delta(b"d3"), sock=sharer)
        self.assertEqual(late.sent[-1], delta(b"d3"))
        self.assertEqual(
            self.relay.stats()["media_bytes_sent"],
            sum(len(packet) for sock in (sharer, early, late) for packet in sock.sent),
        )

    def test_a_viewer_joining_without_a_cached_keyframe_waits_for_one(self) -> None:
        sharer = self.open(1, "share")
        self.share(config(), delta(), sock=sharer)
        viewer = self.open(2, "watch")
        self.assertEqual(viewer.sent, [ACCEPTED, config()])
        self.share(delta(b"d2"), audio(), key(b"k"), delta(b"d3"), sock=sharer)
        self.assertEqual(viewer.sent[2:], [audio(), key(b"k"), delta(b"d3")])

    def test_an_overlong_group_empties_the_cache_until_the_next_keyframe(self) -> None:
        sharer = self.open(1, "share")
        body = b"x" * (MAX_MESSAGE_BYTES - 3)
        packets = [key(body)] + [delta(body)] * (CACHE_BYTES // len(body))
        for start in range(0, len(packets), 8):
            self.clock.now_ms += 1000
            self.share(*packets[start : start + 8], sock=sharer)
        viewer = self.open(2, "watch")
        self.assertEqual(viewer.sent, [ACCEPTED])
        self.share(delta(), key(b"k"), sock=sharer)
        self.assertEqual(viewer.sent, [ACCEPTED, key(b"k")])

    def test_a_split_chunk_is_forwarded_in_order_and_joined_only_at_its_start(self) -> None:
        sharer = self.open(1, "share")
        early = self.open(2, "watch")
        head = video(FLAG_START, b"h")
        middle = video(0, b"m")
        tail = video(FLAG_END, b"t")
        self.share(config(), key(), video(FLAG_START, b"h0"), sock=sharer)
        late = self.open(3, "watch")
        self.assertEqual(late.sent[-1], video(FLAG_START, b"h0"))
        self.share(middle, tail, head, sock=sharer)
        self.assertEqual(late.sent[-3:], [middle, tail, head])
        self.assertEqual(early.sent[-3:], [middle, tail, head])
        self.share(tail, config(b"c2"), video(FLAG_START, b"h2"), sock=sharer)
        cold = self.open(4, "watch")
        self.assertEqual(cold.sent, [ACCEPTED, config(b"c2")])
        self.share(middle, tail, key(b"k2"), sock=sharer)
        self.assertEqual(cold.sent[2:], [key(b"k2")])

    def test_a_viewer_too_far_behind_skips_video_but_not_audio(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(config(), key(), sock=sharer)
        viewer.pending = VIEWER_DROP_BYTES + 1
        self.share(video(FLAG_START, b"h"), video(FLAG_END, b"t"), audio(), sock=sharer)
        self.share(key(b"k-behind"), sock=sharer)
        self.assertEqual(viewer.sent[-1], audio())
        # Under the mark is not enough: it waits until the backlog is nearly gone, so it
        # picks the stream up live.
        viewer.pending = VIEWER_DROP_BYTES // 2
        self.share(key(b"k-still-behind"), sock=sharer)
        self.assertEqual(viewer.sent[-1], audio())
        viewer.pending = 0
        self.share(delta(b"d"), key(b"k"), delta(b"d2"), sock=sharer)
        self.assertEqual(viewer.sent[-3:], [audio(), key(b"k"), delta(b"d2")])

    def test_the_late_join_burst_does_not_count_as_falling_behind(self) -> None:
        sharer = self.open(1, "share")
        body = b"x" * (MAX_MESSAGE_BYTES - 3)
        packets = [config(), key(body)] + [delta(body)] * 10
        self.share(*packets, sock=sharer)
        viewer = self.open(2, "watch")
        viewer.pending = sum(len(packet) for packet in viewer.sent)
        self.assertGreater(viewer.pending, VIEWER_DROP_BYTES)
        self.share(delta(b"next"), sock=sharer)
        self.assertEqual(viewer.sent[-1], delta(b"next"))
        viewer.pending = VIEWER_DROP_BYTES
        self.share(delta(b"caught-up"), sock=sharer)
        viewer.pending = VIEWER_DROP_BYTES + 1
        self.share(delta(b"behind"), sock=sharer)
        self.assertEqual(viewer.sent[-1], delta(b"caught-up"))

    def test_a_viewer_that_cannot_take_audio_is_closed(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        viewer.accept_sends = False
        self.share(audio(), sock=sharer)
        self.assertEqual(viewer.sent_close_code, CLOSE_OVERFLOW)
        self.assertEqual(sharer.sent[-1], viewers(0))

    def test_a_new_configuration_makes_viewers_wait_for_a_keyframe(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(config(), key(), config(b"c2"), delta(), key(b"k2"), sock=sharer)
        self.assertEqual(viewer.sent[1:], [config(), key(), config(b"c2"), key(b"k2")])


class MisuseTest(RelayCase):
    def test_malformed_and_out_of_order_messages_close_the_sharer(self) -> None:
        bad = [
            b"\x02\x02",
            bytes((1, KIND_VIDEO, FLAG_WHOLE)) + b"plain",
            bytes((3, KIND_VIDEO, FLAG_WHOLE)),
            message(9, FLAG_WHOLE),
            message(KIND_ACCEPTED, FLAG_WHOLE),
            message(KIND_VIDEO, 16 | FLAG_WHOLE),
            message(KIND_VIDEO, 64 | FLAG_WHOLE),
            # A strong flag anywhere but the full layer's configuration, and a droppable one
            # anywhere but a full-layer picture that is not a keyframe.
            message(KIND_CONFIG, FLAG_WHOLE | FLAG_STRONG),
            video(FLAG_WHOLE | FLAG_FULL | FLAG_STRONG),
            message(KIND_AUDIO, FLAG_WHOLE | FLAG_STRONG),
            message(KIND_CONFIG, FLAG_WHOLE | FLAG_FULL | FLAG_DROPPABLE),
            video(FLAG_WHOLE | FLAG_DROPPABLE),
            video(FLAG_WHOLE | FLAG_FULL | FLAG_KEY | FLAG_DROPPABLE),
            message(KIND_AUDIO, FLAG_FULL | FLAG_WHOLE),
            message(KIND_AUDIO, FLAG_START),
            message(KIND_CONFIG, 0),
            video(0),
            video(FLAG_END),
            b"\x02\x02\x06" + b"x" * MAX_MESSAGE_BYTES,
        ]
        for index, packet in enumerate(bad):
            sharer = self.open(index + 1, "share", room=f"ROOM{index}")
            self.share(packet, sock=sharer)
            self.assertEqual(sharer.sent_close_code, CLOSE_INVALID, packet[:8])
        for follow in (video(FLAG_START), audio(), config(), video(FLAG_END | FLAG_FULL)):
            sharer = self.open(50, "share", room="SPLIT")
            self.share(video(FLAG_START), follow, sock=sharer)
            self.assertEqual(sharer.sent_close_code, CLOSE_INVALID, follow)
        # A droppable chunk is flagged on every message, or on none.
        both = FLAG_FULL | FLAG_DROPPABLE
        for first, follow in ((both, FLAG_FULL | FLAG_END), (FLAG_FULL, both | FLAG_END)):
            sharer = self.open(51, "share", room="SPLIT")
            self.share(video(FLAG_START | first), video(follow), sock=sharer)
            self.assertEqual(sharer.sent_close_code, CLOSE_INVALID, (first, follow))
        sharer = self.open(52, "share", room="SPLIT")
        self.share(video(FLAG_START | both), video(FLAG_END | both), sock=sharer)
        self.assertIsNone(sharer.sent_close_code)

    def test_a_viewer_sending_anything_but_a_layer_request_is_closed(self) -> None:
        sharer = self.open(1, "share")
        bad = [audio(), layer(4), message(KIND_LAYER, 1, b"\x01"), layer(1) + b"x", layer(0)[:3]]
        for index, packet in enumerate(bad):
            viewer = self.open(index + 2, "watch")
            self.share(layer(0), packet, sock=viewer)
            self.assertEqual(viewer.sent_close_code, CLOSE_INVALID, packet)
            self.assertEqual(sharer.sent[-1], viewers(0))

    def test_a_viewer_over_its_layer_request_rate_is_closed(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        requests = [layer(index % 2) for index in range(MAX_LAYER_REQUESTS_PER_SECOND)]
        self.share(*requests, sock=viewer)
        self.assertIsNone(viewer.sent_close_code)
        self.assertEqual(sharer.sent[-1], viewers(1, 1))
        self.share(layer(0), sock=viewer)
        self.assertEqual(viewer.sent_close_code, CLOSE_RATE)
        self.clock.now_ms += 1000
        again = self.open(2, "watch")
        self.share(*requests, sock=again)
        self.assertIsNone(again.sent_close_code)

    def test_a_sharer_over_its_byte_rate_is_closed(self) -> None:
        sharer = self.open(1, "share")
        body = b"x" * (MAX_MESSAGE_BYTES - 3)
        sharer.inbox.extend([key(body)] * 32)
        for _step in range(3):
            self.relay.process()
        self.assertIsNone(sharer.sent_close_code)
        sharer.inbox.append(delta(body))
        self.relay.process()
        self.assertEqual(sharer.sent_close_code, CLOSE_RATE)

    def test_a_1440p60_share_keeps_its_socket(self) -> None:
        sharer = self.open(1, "share")
        # 12 Mbit/s for ten seconds, a tenth of a second at a time: the top quality rung's
        # 10.8 Mbit/s with keyframes over plan.
        body = b"x" * (12_000_000 // 8 // 10 // 8 - 3)
        for _step in range(100):
            self.clock.now_ms += 100
            self.share(*[delta(body)] * 8, sock=sharer)
        self.assertIsNone(sharer.sent_close_code)

    def test_a_sharer_over_its_message_rate_is_closed(self) -> None:
        sharer = self.open(1, "share")
        sharer.inbox.extend([audio()] * media_relay.MAX_SHARE_MESSAGES_PER_SECOND)
        for _step in range(10):
            self.relay.process()
        self.assertIsNone(sharer.sent_close_code)
        self.share(audio(), sock=sharer)
        self.assertEqual(sharer.sent_close_code, CLOSE_RATE)


class LayerTest(RelayCase):
    def test_a_viewer_moves_to_the_full_layer_at_its_keyframe_and_back_keeping_audio(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(config(), key(b"k1"), audio(), delta(b"d1"), sock=sharer)
        self.share(layer(1), layer(1), sock=viewer)
        self.assertEqual(sharer.sent[-1], viewers(1, 1))
        self.assertEqual(sharer.sent.count(viewers(1, 1)), 1)
        # Until the full layer has a keyframe, the viewer stays on the world layer.
        self.share(full_config(), full_delta(), delta(b"d2"), sock=sharer)
        self.assertEqual(viewer.sent[-1], delta(b"d2"))
        mark = len(viewer.sent)
        self.share(full_key(), delta(b"d3"), audio(b"a2"), full_delta(b"fd2"), sock=sharer)
        self.assertEqual(
            viewer.sent[mark:], [full_config(), full_key(), audio(b"a2"), full_delta(b"fd2")]
        )
        # Back to the world layer at its next chunk, from its cache without its audio.
        self.share(layer(0), sock=viewer)
        self.assertEqual(sharer.sent[-1], viewers(1, 0))
        mark = len(viewer.sent)
        self.share(delta(b"d4"), full_delta(b"fd3"), sock=sharer)
        world = [key(b"k1"), delta(b"d1"), delta(b"d2"), delta(b"d3")]
        self.assertEqual(viewer.sent[mark:], [config(), *world, delta(b"d4")])

    def test_a_late_full_viewer_moves_at_once_from_the_cached_full_keyframe(self) -> None:
        sharer = self.open(1, "share")
        first = self.open(2, "watch")
        self.share(layer(1), sock=first)
        self.share(config(), key(), full_config(), full_key(), full_delta(), sock=sharer)
        self.assertEqual(first.sent[-3:], [full_config(), full_key(), full_delta()])
        viewer = self.open(3, "watch")
        self.assertEqual(viewer.sent, [ACCEPTED, config(), key()])
        self.share(layer(1), sock=viewer)
        self.assertEqual(sharer.sent[-1], viewers(2, 2))
        self.share(video(FLAG_START, b"h"), video(FLAG_END, b"t"), sock=sharer)
        self.assertEqual(viewer.sent[3:], [full_config(), full_key(), full_delta()])
        self.assertEqual(first.sent[-1], full_delta())

    def test_a_full_layer_nobody_wants_waits_for_its_next_keyframe(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(layer(1), sock=viewer)
        self.share(config(), key(), full_config(), full_key(), sock=sharer)
        self.share(layer(0), sock=viewer)
        # Sent before the sharer heard that nobody wants the layer: not kept either.
        self.share(full_key(b"late"), full_delta(b"late"), sock=sharer)
        self.share(delta(b"d1"), sock=sharer)
        self.assertEqual(viewer.sent[-3:], [config(), key(), delta(b"d1")])
        self.share(layer(1), sock=viewer)
        self.share(delta(b"d2"), full_delta(), sock=sharer)
        self.assertEqual(viewer.sent[-1], delta(b"d2"))
        self.share(full_key(b"fk2"), sock=sharer)
        self.assertEqual(viewer.sent[-2:], [full_config(), full_key(b"fk2")])

    def test_a_full_configuration_reaches_only_full_viewers(self) -> None:
        sharer = self.open(1, "share")
        world = self.open(2, "watch")
        full = self.open(3, "watch")
        self.share(layer(1), sock=full)
        self.share(config(), key(), full_config(), full_key(), sock=sharer)
        self.assertEqual(full.sent[-2:], [full_config(), full_key()])
        self.share(full_config(b"fc2"), full_delta(), full_key(b"fk2"), sock=sharer)
        self.assertEqual(full.sent[-2:], [full_config(b"fc2"), full_key(b"fk2")])
        self.assertEqual(world.sent, [ACCEPTED, config(), key()])

    def test_a_sharers_newer_socket_returns_full_viewers_to_the_world_layer(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(layer(1), sock=viewer)
        self.share(config(), key(), full_config(), full_key(), sock=sharer)
        again = self.open(1, "share")
        self.assertEqual(again.sent, [ACCEPTED, viewers(1, 1)])
        self.share(config(b"c2"), key(b"k2"), full_config(b"f2"), full_key(b"g2"), sock=again)
        self.assertEqual(
            viewer.sent[-4:], [config(b"c2"), key(b"k2"), full_config(b"f2"), full_key(b"g2")]
        )


class FormTest(RelayCase):
    """Requests for the full layer in a plain codec (2) or with droppable pictures (3)."""

    def test_the_relay_offers_forms_and_counts_each_request(self) -> None:
        sharer = self.open(1, "share")
        self.assertEqual(sharer.sent, [ACCEPTED])
        socks = [self.open(member, "watch") for member in (2, 3, 4, 5)]
        requests = (LAYER_WORLD, LAYER_FULL, LAYER_PLAIN, LAYER_STEPPED)
        for sock, request in zip(socks, requests, strict=True):
            self.share(layer(request), sock=sock)
        self.assertEqual(sharer.sent[-1], viewers(4, 3, 2, 1))
        self.share(layer(LAYER_PLAIN), sock=socks[3])
        self.assertEqual(sharer.sent[-1], viewers(4, 3, 2, 0))
        self.share(layer(LAYER_WORLD), sock=socks[2])
        self.assertEqual(sharer.sent[-1], viewers(4, 2, 1, 0))
        for sock in socks:
            self.assertIsNone(sock.sent_close_code)

    def test_a_plain_request_takes_a_plain_full_layer_at_its_keyframe(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(layer(LAYER_PLAIN), sock=viewer)
        self.share(config(), key(), full_config(), full_key(), sock=sharer)
        self.share(full_delta(b"fd1"), sock=sharer)
        self.assertEqual(viewer.sent[-3:], [full_config(), full_key(), full_delta(b"fd1")])

    def test_a_plain_request_is_not_moved_onto_a_strong_full_layer(self) -> None:
        sharer = self.open(1, "share")
        plain = self.open(2, "watch")
        full = self.open(3, "watch")
        self.share(layer(LAYER_PLAIN), sock=plain)
        self.share(layer(LAYER_FULL), sock=full)
        self.share(config(), key(), strong_config(), full_key(), full_delta(), sock=sharer)
        self.assertEqual(full.sent[-3:], [strong_config(), full_key(), full_delta()])
        self.assertEqual(plain.sent, [ACCEPTED, config(), key()])
        self.share(delta(b"d1"), sock=sharer)
        self.assertEqual(plain.sent[-1], delta(b"d1"))

    def test_a_plain_viewer_leaves_a_full_layer_that_turns_strong_and_returns_when_plain(
        self,
    ) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(layer(LAYER_STEPPED), sock=viewer)
        self.share(config(), key(b"k1"), full_config(), full_key(), sock=sharer)
        self.assertEqual(viewer.sent[-2:], [full_config(), full_key()])
        # The strong configuration is not sent to it, nor the strong pictures, and at the next
        # chunk it is back on the world layer from its cache.
        mark = len(viewer.sent)
        self.share(strong_config(), full_key(b"sk"), delta(b"d1"), sock=sharer)
        self.assertEqual(viewer.sent[mark:], [config(), key(b"k1"), delta(b"d1")])
        # A plain configuration again: it moves at that layer's keyframe.
        mark = len(viewer.sent)
        self.share(full_config(b"fc2"), full_delta(), delta(b"d2"), sock=sharer)
        self.assertEqual(viewer.sent[mark:], [delta(b"d2")])
        self.share(full_key(b"fk2"), sock=sharer)
        self.assertEqual(viewer.sent[mark + 1 :], [full_config(b"fc2"), full_key(b"fk2")])

    def test_a_sharers_newer_socket_starts_with_a_plain_full_layer(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(layer(LAYER_PLAIN), sock=viewer)
        self.share(config(), key(), strong_config(), full_key(), sock=sharer)
        again = self.open(1, "share")
        self.share(config(b"c2"), key(b"k2"), full_config(), full_key(b"fk2"), sock=again)
        self.share(full_delta(), sock=again)
        self.assertEqual(viewer.sent[-3:], [full_config(), full_key(b"fk2"), full_delta()])

    def test_droppable_pictures_reach_full_viewers_unchanged(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(layer(LAYER_STEPPED), sock=viewer)
        dropped = video(FLAG_WHOLE | FLAG_FULL | FLAG_DROPPABLE, b"fd")
        self.share(config(), key(), full_config(), full_key(), dropped, sock=sharer)
        self.assertEqual(viewer.sent[-1], dropped)


class KeyAskTest(RelayCase):
    """A viewer that lost its place gets a keyframe soon, as the picture loss indication a
    WebRTC media server passes on, rather than waiting for the sharer's next one, which on a
    still desktop can be half a minute away."""

    def test_a_viewers_ask_reaches_the_sharer_at_most_once_a_second_a_layer(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        other = self.open(3, "watch")
        self.share(layer(1), sock=other)
        self.share(config(), key(), full_config(), full_key(), sock=sharer)
        self.share(full_delta(), sock=sharer)
        self.assertEqual(asks(sharer), [])
        self.share(KEY_ASK, sock=viewer)
        self.assertEqual(asks(sharer), [WORLD_ASK])
        self.share(KEY_ASK, sock=viewer)
        self.share(KEY_ASK, sock=self.open(4, "watch"))
        self.assertEqual(asks(sharer), [WORLD_ASK])
        # The full layer is asked for on its own.
        self.share(KEY_ASK, sock=other)
        self.assertEqual(asks(sharer), [WORLD_ASK, FULL_ASK])
        self.clock.now_ms += media_relay.KEY_ASK_MS
        self.share(KEY_ASK, sock=viewer)
        self.assertEqual(asks(sharer), [WORLD_ASK, FULL_ASK, WORLD_ASK])
        self.assertIsNone(viewer.sent_close_code)

    def test_asks_past_the_viewers_rate_are_let_go(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(config(), key(), sock=sharer)
        # After a network cut a viewer's asks can all come at once.
        self.share(*[KEY_ASK] * (MAX_LAYER_REQUESTS_PER_SECOND + 4), sock=viewer)
        self.assertIsNone(viewer.sent_close_code)
        self.assertEqual(asks(sharer), [WORLD_ASK])

    def test_a_malformed_ask_closes_the_viewer(self) -> None:
        self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(message(media_relay.KIND_KEY_ASK, 0, b"\x01"), sock=viewer)
        self.assertEqual(viewer.sent_close_code, CLOSE_INVALID)

    def test_a_viewer_joining_without_a_cached_keyframe_asks_for_one(self) -> None:
        sharer = self.open(1, "share")
        self.share(config(), delta(), sock=sharer)
        self.open(2, "watch")
        self.assertEqual(sharer.sent[-2:], [viewers(1), WORLD_ASK])
        # One that joins with a cached keyframe is caught up and asks nothing.
        self.share(key(), sock=sharer)
        self.clock.now_ms += media_relay.KEY_ASK_MS
        self.open(3, "watch")
        self.assertEqual(asks(sharer), [WORLD_ASK])

    def test_a_viewer_caught_up_after_falling_behind_asks_for_a_keyframe(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(config(), key(), sock=sharer)
        viewer.pending = VIEWER_DROP_BYTES + 1
        self.share(delta(b"d1"), sock=sharer)
        # Skipped while it drains: nothing is asked yet.
        self.assertEqual(asks(sharer), [])
        viewer.pending = 0
        self.share(delta(b"d2"), sock=sharer)
        self.assertEqual(asks(sharer), [WORLD_ASK])
        self.share(key(b"k2"), delta(b"d3"), sock=sharer)
        self.assertEqual(viewer.sent[-2:], [key(b"k2"), delta(b"d3")])

    def test_a_viewer_moving_to_a_layer_without_a_cached_keyframe_asks_for_one(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(layer(1), sock=viewer)
        self.share(config(), key(), full_config(), full_key(), sock=sharer)
        # Then nobody wants the full layer for a while, so its cache is dropped.
        self.share(layer(0), sock=viewer)
        self.share(delta(), sock=sharer)
        self.assertEqual(asks(sharer), [])
        self.share(layer(1), sock=viewer)
        self.share(delta(), sock=sharer)
        self.assertEqual(asks(sharer), [FULL_ASK])
        self.share(full_key(b"fk2"), sock=sharer)
        self.assertEqual(viewer.sent[-2:], [full_config(), full_key(b"fk2")])

    def test_a_held_sharer_is_not_asked(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(config(), key(), sock=sharer)
        sharer.client_close_code = None
        sharer.state = 3
        self.relay.process()
        self.share(KEY_ASK, sock=viewer)
        self.open(3, "watch")
        again = self.open(1, "share")
        self.assertEqual(asks(again), [])
        self.assertEqual(asks(sharer), [])


class LifecycleTest(RelayCase):
    def test_the_sharer_leaving_ends_the_channel_and_its_viewers(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        sharer.state = 3
        self.relay.process()
        self.assertEqual(viewer.sent_close_code, CLOSE_ENDED)
        self.assertEqual(self.changes[-1], (ROOM, 1, "screen", False))
        self.assertEqual(self.relay.streams(ROOM), [])
        self.assertEqual(self.relay.socket_count(), 0)

    def test_the_sharers_newer_socket_keeps_its_audience(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(config(), key(), sock=sharer)
        again = self.open(1, "share")
        self.assertEqual(sharer.sent_close_code, CLOSE_REPLACED)
        self.assertEqual(again.sent, [ACCEPTED, viewers(1)])
        self.assertEqual(self.changes, [(ROOM, 1, "screen", True)])
        self.share(delta(), config(b"c2"), key(b"k2"), sock=again)
        self.assertEqual(viewer.sent[-2:], [config(b"c2"), key(b"k2")])

    def test_a_lost_sharer_socket_holds_its_channel_for_the_next_one(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        self.share(config(), key(), audio(), sock=sharer)
        # The server's pings went unanswered: the socket closed with no code from the page.
        sharer.client_close_code = None
        sharer.state = 3
        self.relay.process()
        self.assertIsNone(viewer.sent_close_code)
        self.assertEqual(self.relay.streams(ROOM), [(1, "screen")])
        self.assertEqual(self.changes, [(ROOM, 1, "screen", True)])
        # A viewer that comes meanwhile gets nothing from before the cut.
        late = self.open(3, "watch")
        self.assertEqual(late.sent, [ACCEPTED])
        self.clock.now_ms += media_relay.SHARE_HOLD_MS - 1
        self.relay.process()
        again = self.open(1, "share")
        self.assertEqual(again.sent, [ACCEPTED, viewers(2)])
        self.share(config(b"c2"), key(b"k2"), sock=again)
        self.assertEqual(viewer.sent[-2:], [config(b"c2"), key(b"k2")])
        self.assertEqual(late.sent[-2:], [config(b"c2"), key(b"k2")])
        self.assertEqual(self.changes, [(ROOM, 1, "screen", True)])

    def test_a_sharer_socket_found_lost_by_a_send_is_held_too(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        other = self.open(3, "watch")
        sharer.client_close_code = None
        sharer.state = 3
        # A viewer leaving tells the sharer its count before the next step looks at sockets.
        self.relay.drop_member(ROOM, 3)
        self.assertEqual(other.sent_close_code, CLOSE_GONE)
        self.assertIsNone(viewer.sent_close_code)
        self.assertEqual(self.relay.streams(ROOM), [(1, "screen")])
        again = self.open(1, "share")
        self.assertEqual(again.sent, [ACCEPTED, viewers(1)])
        self.assertEqual(self.changes, [(ROOM, 1, "screen", True)])

    def test_a_held_channel_ends_when_no_socket_comes_in_time(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        sharer.client_close_code = 4000
        sharer.state = 3
        self.relay.process()
        self.clock.now_ms += media_relay.SHARE_HOLD_MS
        self.relay.process()
        self.assertEqual(viewer.sent_close_code, CLOSE_ENDED)
        self.assertEqual(self.changes[-1], (ROOM, 1, "screen", False))
        self.assertEqual(self.relay.streams(ROOM), [])
        # Too late: a new socket starts a new stream.
        self.open(1, "share")
        self.assertEqual(self.changes[-1], (ROOM, 1, "screen", True))

    def test_a_held_channel_ends_with_its_member_or_room(self) -> None:
        # Leaving ends the stream for its viewers; a room closing closes everyone in it.
        cases = [
            (lambda: self.relay.drop_member(ROOM, 1), CLOSE_ENDED),
            (lambda: self.relay.close_room(ROOM), CLOSE_GONE),
        ]
        for drop, code in cases:
            self.changes.clear()
            sharer = self.open(1, "share")
            viewer = self.open(2, "watch")
            sharer.client_close_code = None
            sharer.state = 3
            self.relay.process()
            drop()
            self.assertEqual(viewer.sent_close_code, code)
            self.assertEqual(self.changes[-1], (ROOM, 1, "screen", False))
            self.assertEqual(self.relay.streams(ROOM), [])

    def test_a_viewer_of_a_held_channel_comes_and_goes_quietly(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        sharer.client_close_code = None
        sharer.state = 3
        self.relay.process()
        viewer.inbox.append(layer(LAYER_FULL))
        self.relay.process()
        viewer.state = 3
        self.relay.process()
        self.assertEqual(self.relay.streams(ROOM), [(1, "screen")])
        again = self.open(1, "share")
        self.assertEqual(again.sent, [ACCEPTED, viewers(0)])

    def test_a_member_watches_many_streams_with_one_socket_each(self) -> None:
        self.open(1, "share")
        self.open(3, "share")
        first = self.open(2, "watch")
        second = self.open(2, "watch", sharer=3)
        self.assertIsNone(first.sent_close_code)
        self.assertEqual(second.sent, [ACCEPTED])
        again = self.open(2, "watch")
        self.assertEqual(first.sent_close_code, CLOSE_REPLACED)
        self.assertEqual(again.sent, [ACCEPTED])
        self.assertIsNone(second.sent_close_code)

    def test_dropping_a_member_or_room_closes_its_sockets_and_tickets(self) -> None:
        sharer = self.open(1, "share")
        viewer = self.open(2, "watch")
        other = self.open(5, "share", room="FGHIJ")
        same_id = self.open(2, "watch", sharer=5, room="FGHIJ")
        pending = self.relay.issue_ticket(ROOM, 2, 1, "screen", "watch")
        self.relay.drop_member(ROOM, 2)
        self.assertEqual(viewer.sent_close_code, CLOSE_GONE)
        # Member ids are per room: another room's member 2 is someone else.
        self.assertIsNone(same_id.sent_close_code)
        late = FakeSocket()
        self.relay.accept(late)
        late.inbox.append(pending.encode())
        self.relay.process()
        self.assertEqual(late.sent_close_code, CLOSE_TICKET)
        self.assertTrue(self.relay.has_room(ROOM))
        self.relay.close_room(ROOM)
        self.assertEqual(sharer.sent_close_code, CLOSE_GONE)
        self.assertFalse(self.relay.has_room(ROOM))
        self.assertIsNone(other.sent_close_code)
        self.assertEqual(self.changes[-1], (ROOM, 1, "screen", False))


class AllowanceTest(RelayCase):
    """Relayed bytes are counted against the visitor they are sent to."""

    def setUp(self) -> None:
        super().setUp()
        self.limits = Limits(self.clock, replace(UNLIMITED, relay=Allowance(10_000, 100)))
        self.relay = MediaRelay(
            self.clock, lambda *change: self.changes.append(change), self.limits
        )

    def test_a_viewer_is_relayed_until_its_visitors_allowance_is_spent(self) -> None:
        sharer = self.open(1, "share", visitor=b"ann")
        bo = self.open(2, "watch", visitor=b"bo")
        cy = self.open(3, "watch", visitor=b"cy")
        self.share(config(), key(bytes(4000)), sock=sharer)
        self.assertEqual(bo.closed, 0)
        self.assertFalse(self.limits.has(RELAY, b"bo", 6000))
        # A second socket from Bo's address draws on what the first left.
        twin = self.open(4, "watch", visitor=b"bo")
        self.assertEqual(twin.closed, 0)
        self.assertEqual(twin.sent[-1], key(bytes(4000)))
        self.share(delta(bytes(3000)), sock=sharer)
        self.assertEqual((bo.sent_close_code, twin.sent_close_code), (CLOSE_CAPACITY,) * 2)
        # The message that spends the last of it still goes out, to each of its sockets.
        self.assertEqual((bo.sent[-1], twin.sent[-1]), (delta(bytes(3000)),) * 2)
        self.share(delta(b"next"), sock=sharer)
        self.assertNotIn(delta(b"next"), bo.sent + twin.sent)
        # Cy, at another address, never notices, and the sharer hears its audience shrink.
        self.assertEqual(cy.closed, 0)
        self.assertEqual(cy.sent[-1], delta(b"next"))
        self.assertEqual(sharer.sent[-1], viewers(1))
        self.assertEqual(self.limits.stats()["refused_relay"], 2)

    def test_a_visitor_out_of_allowance_cannot_watch_until_some_is_back(self) -> None:
        sharer = self.open(1, "share", visitor=b"ann")
        self.limits.relay_sent(b"bo", 10_000)
        refused = self.open(2, "watch", visitor=b"bo")
        self.assertEqual(refused.sent_close_code, CLOSE_CAPACITY)
        self.assertEqual(refused.sent, [])
        self.assertEqual(sharer.sent, [ACCEPTED])
        # 5% of 10,000 comes back in five seconds.
        self.clock.now_ms += 5000
        self.assertEqual(self.open(2, "watch", visitor=b"bo").sent[0], ACCEPTED)

    def test_sharing_is_never_counted(self) -> None:
        self.limits.relay_sent(b"ann", 10_000)
        sharer = self.open(1, "share", visitor=b"ann")
        bo = self.open(2, "watch", visitor=b"bo")
        self.share(config(), key(bytes(2000)), audio(), sock=sharer)
        self.assertEqual(sharer.closed, 0)
        self.assertEqual(bo.sent[-1], audio())
        self.assertFalse(self.limits.has(RELAY, b"ann"))

    def test_what_a_late_viewer_is_caught_up_with_is_counted_too(self) -> None:
        sharer = self.open(1, "share", visitor=b"ann")
        self.share(config(), key(bytes(6000)), sock=sharer)
        bo = self.open(2, "watch", visitor=b"bo")
        self.assertEqual(bo.sent[1:], [config(), key(bytes(6000))])
        spent = sum(len(packet) for packet in bo.sent)
        self.assertTrue(self.limits.has(RELAY, b"bo", 10_000 - spent))
        self.assertFalse(self.limits.has(RELAY, b"bo", 10_000 - spent + 1))
