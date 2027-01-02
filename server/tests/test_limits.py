"""The allowances one visitor is held to."""

from __future__ import annotations

import unittest
from dataclasses import replace

from hywt import limits, protocol
from hywt.limits import (
    CHAT,
    EVERYONE,
    FAILED_JOINS,
    MEDIA_SOCKETS,
    PAGE_BYTES,
    RELAY,
    RELAY_ALL,
    REQUESTS,
    SIGNAL_SOCKETS,
    UNLIMITED,
    Allowance,
    Limits,
    Policy,
    relay_policy,
)

from .support import Clock

ANN = b"ann"
BO = b"bo"


class AllowanceTest(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = Clock(1000)
        self.limits = Limits(self.clock, replace(UNLIMITED, requests=Allowance(3, 2)))

    def test_a_visitor_spends_its_burst_then_what_comes_back(self) -> None:
        self.assertEqual([self.limits.take(REQUESTS, ANN) for _ in range(4)], [True] * 3 + [False])
        self.clock.now_ms += 500
        self.assertEqual([self.limits.take(REQUESTS, ANN) for _ in range(2)], [True, False])
        # It never saves up more than the burst.
        self.clock.now_ms += 60_000
        self.assertEqual([self.limits.take(REQUESTS, ANN) for _ in range(4)], [True] * 3 + [False])

    def test_one_visitor_running_out_leaves_the_others_alone(self) -> None:
        for _ in range(10):
            self.limits.take(REQUESTS, ANN)
        self.assertFalse(self.limits.take(REQUESTS, ANN))
        self.assertTrue(self.limits.take(REQUESTS, BO))

    def test_a_take_too_big_for_what_is_left_spends_nothing(self) -> None:
        self.assertFalse(self.limits.take(REQUESTS, ANN, 4))
        self.assertTrue(self.limits.take(REQUESTS, ANN, 3))

    def test_use_counts_what_was_already_spent_down_to_nothing(self) -> None:
        self.assertTrue(self.limits.use(REQUESTS, ANN, 2))
        self.assertFalse(self.limits.use(REQUESTS, ANN, 50))
        self.assertFalse(self.limits.has(REQUESTS, ANN))
        # No debt: half a second brings one back.
        self.clock.now_ms += 500
        self.assertTrue(self.limits.has(REQUESTS, ANN))

    def test_has_asks_without_spending(self) -> None:
        for _ in range(5):
            self.assertTrue(self.limits.has(REQUESTS, ANN, 3))
        self.assertFalse(self.limits.has(REQUESTS, ANN, 4))

    def test_an_unlimited_kind_is_never_refused_or_remembered(self) -> None:
        for _ in range(1000):
            self.assertTrue(self.limits.take(PAGE_BYTES, ANN, 1e12))
        self.assertTrue(self.limits.use(FAILED_JOINS, ANN, 1e12))
        self.assertTrue(self.limits.relay_open(ANN))
        self.assertTrue(self.limits.relay_sent(ANN, 10**12))
        self.assertTrue(self.limits.hold(SIGNAL_SOCKETS, ANN))
        self.assertEqual(self.limits.stats()["refused_page_bytes"], 0)

    def test_refilled_buckets_are_forgotten(self) -> None:
        for visitor in range(100):
            self.limits.take(REQUESTS, bytes((visitor,)))
        self.assertEqual(len(self.limits._buckets[REQUESTS]), 100)
        self.clock.now_ms += limits.SWEEP_MS
        self.limits.take(REQUESTS, ANN)
        self.limits.tick()
        self.assertEqual(list(self.limits._buckets[REQUESTS]), [ANN])

    def test_a_full_table_counts_newcomers_together(self) -> None:
        original = limits.MAX_VISITORS
        limits.MAX_VISITORS = 4
        self.addCleanup(setattr, limits, "MAX_VISITORS", original)
        for visitor in range(4):
            self.assertTrue(self.limits.take(REQUESTS, bytes((visitor,))))
        # Four more addresses share one allowance of three, and the table grows by that one.
        crowd = [self.limits.take(REQUESTS, bytes((visitor,))) for visitor in range(10, 14)]
        self.assertEqual(crowd, [True, True, True, False])
        self.assertEqual(len(self.limits._buckets[REQUESTS]), 5)
        # Once the first four have refilled they are forgotten and there is room again.
        self.clock.now_ms += 1000
        self.assertTrue(self.limits.take(REQUESTS, bytes((20,))))
        self.assertLessEqual(len(self.limits._buckets[REQUESTS]), 4)

    def test_a_full_table_is_searched_for_room_once_a_second_at_most(self) -> None:
        original = limits.MAX_VISITORS
        limits.MAX_VISITORS = 4
        self.addCleanup(setattr, limits, "MAX_VISITORS", original)
        searches: list[int] = []
        sweep = self.limits._sweep
        self.limits._sweep = lambda kind, now_ms: (searches.append(now_ms), sweep(kind, now_ms))[1]  # type: ignore[method-assign]
        for visitor in range(40):
            self.limits.take(REQUESTS, bytes((visitor,)))
        self.assertEqual(searches, [1000])
        self.clock.now_ms += limits.FULL_SWEEP_MS
        for visitor in range(40, 80):
            self.limits.take(REQUESTS, bytes((visitor,)))
        self.assertEqual(searches, [1000, 2000])


class SocketsTest(unittest.TestCase):
    def test_a_visitor_holds_only_so_many_sockets_of_a_kind(self) -> None:
        held = Limits(Clock(), replace(UNLIMITED, signal_sockets=2, media_sockets=1))
        self.assertTrue(held.hold(SIGNAL_SOCKETS, ANN))
        self.assertTrue(held.hold(SIGNAL_SOCKETS, ANN))
        self.assertFalse(held.room_for(SIGNAL_SOCKETS, ANN))
        self.assertFalse(held.hold(SIGNAL_SOCKETS, ANN))
        self.assertTrue(held.hold(SIGNAL_SOCKETS, BO))
        self.assertTrue(held.hold(MEDIA_SOCKETS, ANN))
        held.release(SIGNAL_SOCKETS, ANN)
        self.assertTrue(held.hold(SIGNAL_SOCKETS, ANN))
        self.assertEqual(held.stats()["visitors"], 2)
        held.release(SIGNAL_SOCKETS, ANN)
        held.release(SIGNAL_SOCKETS, ANN)
        held.release(SIGNAL_SOCKETS, ANN)
        self.assertEqual(held.stats()["visitors"], 1)
        self.assertEqual(held.stats()["refused_signal_sockets"], 1)


class RelayAllowanceTest(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = Clock(1000)

    def test_a_persons_allowance_comes_back_over_three_days(self) -> None:
        policy = relay_policy(15_000, 0)
        assert policy.relay is not None
        self.assertEqual(policy.relay.burst, 15e9)
        self.assertAlmostEqual(policy.relay.per_second, 5e9 / 86_400)
        self.assertIsNone(policy.relay_all)
        self.assertEqual(policy.requests, Policy().requests)
        self.assertEqual(Policy().relay, policy.relay)
        everyone = relay_policy(0, 8000)
        self.assertIsNone(everyone.relay)
        assert everyone.relay_all is not None
        self.assertEqual(everyone.relay_all.burst, 48e9)

    def test_a_visitor_out_of_relay_is_stopped_until_a_share_of_it_is_back(self) -> None:
        relay = Limits(self.clock, replace(UNLIMITED, relay=Allowance(1000, 10)))
        self.assertTrue(relay.relay_open(ANN))
        self.assertTrue(relay.relay_sent(ANN, 999))
        self.assertFalse(relay.relay_sent(ANN, 1))
        self.assertFalse(relay.relay_open(ANN))
        self.assertTrue(relay.relay_open(BO))
        # RELAY_RESUME of 1000 is 50, which takes five seconds to come back.
        self.clock.now_ms += 4900
        self.assertFalse(relay.relay_open(ANN))
        self.clock.now_ms += 100
        self.assertTrue(relay.relay_open(ANN))
        self.assertEqual(relay.stats()["refused_relay"], 3)

    def test_where_the_machine_counts_its_word_decides_and_not_the_servers_own_count(self) -> None:
        said: dict[bytes, bool | None] = {ANN: False, BO: False}
        relay = Limits(
            self.clock, replace(UNLIMITED, relay=Allowance(1000, 10)), lambda who: said[who]
        )
        # The server's own count runs out, but the one allowance is the machine's to count.
        self.assertTrue(relay.relay_sent(ANN, 5000))
        self.assertTrue(relay.relay_open(ANN))
        # TURN used up Bo's, of which the server itself sent nothing.
        said[BO] = True
        self.assertFalse(relay.relay_open(BO))
        self.assertFalse(relay.relay_sent(BO, 1))
        self.assertEqual(relay.stats()["refused_relay"], 2)
        # With no word from the machine, the server goes by what it sent: it counted all along.
        said.update({ANN: None, BO: None})
        self.assertFalse(relay.relay_open(ANN))
        self.assertTrue(relay.relay_open(BO))

    def test_the_machine_is_not_asked_about_an_allowance_that_is_off(self) -> None:
        relay = Limits(self.clock, UNLIMITED, lambda who: True)
        self.assertTrue(relay.relay_open(ANN))
        self.assertTrue(relay.relay_sent(ANN, 10**12))

    def test_the_machines_word_leaves_the_server_wide_allowance_in_force(self) -> None:
        policy = replace(UNLIMITED, relay=Allowance(1000, 1), relay_all=Allowance(1500, 1))
        relay = Limits(self.clock, policy, lambda who: False)
        self.assertTrue(relay.relay_sent(ANN, 1400))
        self.assertFalse(relay.relay_sent(BO, 100))
        self.assertFalse(relay.relay_open(ANN))

    def test_a_server_wide_allowance_stops_everyone_once_it_is_spent(self) -> None:
        relay = Limits(
            self.clock,
            replace(UNLIMITED, relay=Allowance(1000, 1), relay_all=Allowance(1500, 1)),
        )
        self.assertTrue(relay.relay_sent(ANN, 900))
        self.assertEqual(relay.stats()["relay_left_mb"], 0)
        self.assertFalse(relay.relay_sent(BO, 600))
        self.assertFalse(relay.relay_open(BO))
        self.assertFalse(relay.relay_open(ANN))
        self.assertFalse(relay.has(RELAY_ALL, EVERYONE))
        self.assertTrue(relay.has(RELAY, ANN, 100))

    def test_no_server_wide_allowance_is_reported_when_there_is_none(self) -> None:
        self.assertNotIn("relay_left_mb", Limits(self.clock, Policy()).stats())
        everyone = Limits(self.clock, relay_policy(15_000, 8000))
        self.assertEqual(everyone.stats()["relay_left_mb"], 48_000)


class ChatAllowanceTest(unittest.TestCase):
    def test_marks_alone_never_close_a_socket(self) -> None:
        marks, signaling = Policy().marks, Policy().signaling
        assert marks is not None and signaling is not None
        self.assertEqual(marks, Allowance(protocol.MARKS_BURST, protocol.MARKS_PER_SECOND))
        self.assertLess(marks.burst, signaling.burst)
        self.assertLess(marks.per_second, signaling.per_second)
        self.assertIsNone(UNLIMITED.marks)

    def test_a_full_room_can_talk_and_chat_alone_never_closes_a_socket(self) -> None:
        chat, signaling = Policy().chat, Policy().signaling
        assert chat is not None and signaling is not None
        room = protocol.DEFAULT_MAX_MEMBERS
        told = {"type": "chat", "from": protocol.MAX_MEMBER_ID, "box": ""}
        # A short message (some 100 characters sealed) a second for good, and 300 at once.
        short = len(protocol.encode({**told, "box": "x" * 100})) * room
        self.assertGreaterEqual(chat.per_second, short)
        self.assertGreaterEqual(chat.burst, 300 * short)
        self.assertEqual(chat, Allowance(protocol.CHAT_BURST, protocol.CHAT_PER_SECOND))
        self.assertEqual(chat, Allowance(1 << 20, 4 << 10))
        # Seven of the longest text boxes at once, or four pictures at what the page lets one
        # use, and at least one box of the full length.
        text = len(protocol.encode({**told, "box": "x" * protocol.MAX_TEXT_BOX_LENGTH}))
        self.assertGreaterEqual(chat.burst, 7 * text * room)
        self.assertGreaterEqual(chat.burst, 4 * 240_000)
        longest = len(protocol.encode({**told, "box": "x" * protocol.MAX_CHAT_BOX_LENGTH}))
        self.assertGreaterEqual(chat.burst, longest * room)
        # The signaling allowance counts every chat too, and comes back twice as fast.
        self.assertEqual(signaling.per_second, 2 * chat.per_second)
        self.assertLess(chat.burst, signaling.burst)

    def test_past_it_a_visitor_is_refused_and_counted(self) -> None:
        clock = Clock()
        held = Limits(clock, replace(UNLIMITED, chat=Allowance(1000, 100)))
        self.assertTrue(held.take(CHAT, ANN, 800))
        self.assertFalse(held.take(CHAT, ANN, 800))
        self.assertTrue(held.take(CHAT, BO, 800))
        clock.now_ms += 6000
        self.assertTrue(held.take(CHAT, ANN, 800))
        self.assertEqual(held.stats()["refused_chat"], 1)


class ReportTest(unittest.TestCase):
    def test_a_report_counts_what_was_refused_since_the_last_and_from_how_many(self) -> None:
        clock = Clock()
        held = Limits(clock, replace(UNLIMITED, requests=Allowance(1, 0), relay=Allowance(10, 0)))
        self.assertIsNone(held.report())
        for visitor in (ANN, ANN, ANN, BO, BO):
            held.take(REQUESTS, visitor)
        held.relay_sent(ANN, 10)
        report = held.report()
        assert report is not None
        refused, visitors = report
        self.assertEqual((refused[REQUESTS], refused[RELAY], visitors), (3, 1, 2))
        self.assertEqual(set(refused), set(limits.KINDS))
        self.assertIsNone(held.report())
        self.assertEqual(held.stats()["refused_requests"], 3)

    def test_nothing_reported_names_a_visitor(self) -> None:
        held = Limits(Clock(), replace(UNLIMITED, requests=Allowance(1, 0)))
        held.take(REQUESTS, b"\x01\x02\x03\x04\x05\x06\x07\x08")
        held.take(REQUESTS, b"\x01\x02\x03\x04\x05\x06\x07\x08")
        for value in (*held.stats().items(), *held.report()[0].items()):  # type: ignore[index]
            self.assertIsInstance(value[0], str)
            self.assertIsInstance(value[1], int)


if __name__ == "__main__":
    unittest.main()
