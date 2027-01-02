"""White-box tests of rooms: joining, passwords, the roster, keys, tickets and signaling."""

from __future__ import annotations

import itertools
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from typing import Any
from unittest import mock

from hywt import media_relay, peer_signal, protocol, rooms, tickets
from hywt.limits import (
    CHAT,
    DISK,
    FAILED_JOINS,
    MARKS,
    RENAMES,
    SIGNALING,
    UNLIMITED,
    Allowance,
    Limits,
    Policy,
)
from hywt.media_signal import MAX_SIGNALS_PER_PAIR, SIGNAL_REFILL_MS
from hywt.rooms import Rooms
from hywt.tickets import Store, Ticket

from .support import Clock, FakeSocket

PUB = "A" * protocol.PUBLIC_KEY_LENGTH
AUTH = "p" * protocol.AUTH_LENGTH
WRONG = "w" * protocol.AUTH_LENGTH
SDP = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\n"
BOX = "c2VhbGVkLWNoYXQ"
CANDIDATE = {
    "media": "0",
    "index": 0,
    "candidate": "candidate:1 1 udp 2113937151 abc-1.local 50000 typ host",
}


def pub(letter: str) -> str:
    return letter * protocol.PUBLIC_KEY_LENGTH


def signal(sharer: int, to: int, name: str = "ask", kind: str = "screen") -> dict[str, Any]:
    return {"type": "media_signal", "sharer": sharer, "kind": kind, "to": to, "signal": name}


def peer(to: int, name: str = "offer", session: int = 7) -> dict[str, Any]:
    message: dict[str, Any] = {"type": "peer_signal", "to": to, "signal": name}
    if name != "call":
        message["session"] = session
    if name in ("offer", "answer"):
        message["description"] = {"type": name, "sdp": SDP}
    elif name == "candidate":
        message["candidate"] = dict(CANDIDATE)
    return message


def forward(sharer: int, to: int, via: list[Any]) -> dict[str, Any]:
    return {**signal(sharer, to, "forward"), "via": via}


def about(name: str, sharer: int, to: int, friend: Any) -> dict[str, Any]:
    return {**signal(sharer, to, name), "friend": friend}


class Member:
    """One browser's signaling socket, as the transport would drive it."""

    def __init__(self, service: Rooms, visitor: bytes = b"") -> None:
        self.service = service
        self.socket = FakeSocket()
        self.connection = service.open(self.socket, visitor)

    def send(self, message: dict[str, Any]) -> Member:
        self.service.receive(self.connection, protocol.encode(message))
        return self

    def last(self, type_name: str) -> dict[str, Any]:
        return self.socket.last(type_name)

    def count(self, type_name: str) -> int:
        return len(self.socket.messages_of(type_name))

    def clear(self) -> None:
        self.socket.sent.clear()

    @property
    def id(self) -> int:
        return int(self.last("welcome")["id"])

    def drop(self, code: int | None = None) -> None:
        self.service.closed(self.connection, code)


class RoomsTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = Clock(1000)
        self.rooms = Rooms(self.clock, [{"urls": ["stun:stun.example:3478"]}], 4, 4)
        codes = iter(["HYWT22", "HYWT33", "HYWT44", "HYWT55", "HYWT66"])
        self.rooms.generate_code = lambda: next(codes)

    def create(self, name: str = "Ann", key: str = PUB, **extra: Any) -> Member:
        return Member(self.rooms).send(
            {"type": "create", "v": protocol.VERSION, "name": name, "pub": key, **extra}
        )

    def join(self, room: str = "HYWT22", name: str = "Bo", key: str = PUB, **extra: Any) -> Member:
        return Member(self.rooms).send(
            {"type": "join", "v": protocol.VERSION, "room": room, "name": name, "pub": key, **extra}
        )

    def share(self, member: Member, kind: str = "screen") -> FakeSocket:
        """Opens `member`'s share at the relay, as its browser would."""
        member.send({"type": "media_ticket", "sharer": member.id, "kind": kind, "role": "share"})
        ticket = member.last("media_ticket")["ticket"]
        socket = FakeSocket()
        self.rooms.media.accept(socket)
        socket.inbox.append(ticket.encode("ascii"))
        self.rooms.media.process()
        return socket


class JoiningTest(RoomsTestCase):
    def test_creating_a_room_welcomes_its_first_member_as_the_owner(self) -> None:
        ann = self.create()
        welcome = ann.last("welcome")
        self.assertEqual(welcome["room"], "HYWT22")
        self.assertEqual((welcome["id"], welcome["owner"]), (1, 1))
        self.assertFalse(welcome["locked"])
        self.assertFalse(welcome["resumed"])
        self.assertEqual(welcome["members"], [{"id": 1, "name": "Ann", "pub": PUB}])
        self.assertEqual(welcome["streams"], [])
        self.assertEqual(welcome["ice"], [{"urls": ["stun:stun.example:3478"]}])
        self.assertEqual(len(welcome["resume"]), protocol.RESUME_TOKEN_LENGTH)

    def test_a_join_names_the_room_in_any_case_and_everyone_learns_the_roster(self) -> None:
        ann = self.create()
        bo = self.join("hywt22", key=pub("B"))
        self.assertEqual(bo.last("welcome")["id"], 2)
        self.assertEqual([entry["name"] for entry in bo.last("welcome")["members"]], ["Ann", "Bo"])
        self.assertEqual(
            ann.last("member_joined")["member"], {"id": 2, "name": "Bo", "pub": pub("B")}
        )
        self.assertEqual(bo.count("member_joined"), 0)

    def test_a_join_is_refused_with_its_reason_and_the_socket_closes(self) -> None:
        self.create()
        cases = [
            (self.join("ZZZZ99"), "room_not_found"),
            (
                Member(self.rooms).send({"type": "join", "v": 99, "room": "HYWT22"}),
                "protocol_version",
            ),
            (self.join(name=""), "invalid_join"),
            (self.join(key="short"), "invalid_join"),
            (self.join(extra_field=1), "invalid_join"),
            (Member(self.rooms).send({"type": "leave"}), "invalid_message"),
            (Member(self.rooms).send({"nonsense": True}), "invalid_message"),
        ]
        for member, reason in cases:
            error = member.last("error")
            self.assertEqual((error["reason"], error["fatal"]), (reason, True), reason)
            self.assertEqual(member.socket.closed, 1, reason)
        self.assertEqual(len(self.rooms.room("HYWT22").members), 1)

    def test_a_hello_may_say_its_browser_cannot_decode_av1(self) -> None:
        ann = self.create(no_av1=True)
        self.assertEqual(
            ann.last("welcome")["members"], [{"id": 1, "name": "Ann", "pub": PUB, "no_av1": True}]
        )
        bo = self.join(key=pub("B"), no_av1=True)
        self.assertEqual(
            ann.last("member_joined")["member"],
            {"id": 2, "name": "Bo", "pub": pub("B"), "no_av1": True},
        )
        cy = self.join(name="Cy", key=pub("C"))
        self.assertEqual(
            bo.last("member_joined")["member"], {"id": 3, "name": "Cy", "pub": pub("C")}
        )
        self.assertEqual(
            [entry.get("no_av1", False) for entry in cy.last("welcome")["members"]],
            [True, True, False],
        )
        self.assertNotIn("no_av1", cy.last("welcome")["members"][2])

    def test_no_av1_is_only_ever_true(self) -> None:
        self.create()
        for value in (False, 1, "true", None):
            joiner = self.join(key=pub("B"), no_av1=value)
            self.assertEqual(joiner.last("error")["reason"], "invalid_join", value)
            refused = self.create(no_av1=value)
            self.assertEqual(refused.last("error")["reason"], "invalid_join", value)
        self.assertEqual(len(self.rooms.room("HYWT22").members), 1)

    def test_a_hello_may_say_its_browser_cannot_decode_hevc(self) -> None:
        ann = self.create(no_hevc=True)
        self.assertEqual(
            ann.last("welcome")["members"],
            [{"id": 1, "name": "Ann", "pub": PUB, "no_hevc": True}],
        )
        self.join(key=pub("B"), no_av1=True, no_hevc=True)
        self.assertEqual(
            ann.last("member_joined")["member"],
            {"id": 2, "name": "Bo", "pub": pub("B"), "no_av1": True, "no_hevc": True},
        )
        cy = self.join(name="Cy", key=pub("C"), no_av1=True)
        self.assertEqual(
            [
                (entry.get("no_av1", False), entry.get("no_hevc", False))
                for entry in cy.last("welcome")["members"]
            ],
            [(False, True), (True, True), (True, False)],
        )
        self.assertNotIn("no_hevc", cy.last("welcome")["members"][2])

    def test_no_hevc_is_only_ever_true(self) -> None:
        self.create()
        for value in (False, 1, "true", None):
            joiner = self.join(key=pub("B"), no_hevc=value)
            self.assertEqual(joiner.last("error")["reason"], "invalid_join", value)
            refused = self.create(no_hevc=value)
            self.assertEqual(refused.last("error")["reason"], "invalid_join", value)
        self.assertEqual(len(self.rooms.room("HYWT22").members), 1)

    def test_a_room_and_the_server_have_a_size(self) -> None:
        self.create()
        for _ in range(3):
            self.assertTrue(self.join().last("welcome"))
        self.assertEqual(self.join().last("error")["reason"], "room_full")
        for _ in range(3):
            self.assertTrue(self.create().last("welcome"))
        self.assertEqual(self.create().last("error")["reason"], "server_full")

    def test_a_socket_must_join_soon_and_keep_talking(self) -> None:
        idle = Member(self.rooms)
        ann = self.create()
        self.clock.now_ms += rooms.JOIN_TIMEOUT_MS - 1
        ann.send({"type": "ping"})
        self.rooms.tick()
        self.assertEqual(idle.socket.closed, 0)
        self.clock.now_ms += 1
        self.rooms.tick()
        self.assertEqual(idle.socket.sent_close_code, rooms.CLOSE_TIMEOUT)
        self.assertEqual(ann.last("pong"), {"type": "pong"})
        self.clock.now_ms += protocol.SOCKET_TIMEOUT_MS
        self.rooms.tick()
        self.assertEqual(ann.socket.sent_close_code, rooms.CLOSE_TIMEOUT)
        self.assertTrue(self.rooms.room("HYWT22").members[1].away)

    def test_a_flood_of_messages_closes_the_socket(self) -> None:
        ann = self.create()
        for _ in range(protocol.MAX_MESSAGES_PER_SECOND_PER_SOCKET):
            ann.send({"type": "ping"})
        self.assertEqual(ann.last("error")["reason"], "rate")
        self.assertEqual(ann.socket.sent_close_code, rooms.CLOSE_INVALID)

    def test_an_unknown_message_from_a_member_is_an_error_it_survives(self) -> None:
        ann = self.create()
        ann.send({"type": "dance"})
        self.assertEqual(ann.last("error"), {"type": "error", "reason": "invalid_message"})
        self.assertEqual(ann.socket.closed, 0)


class PasswordTest(RoomsTestCase):
    def test_the_owner_locks_the_room_and_a_join_must_prove_the_password(self) -> None:
        ann = self.create()
        bo = self.join()
        ann.send({"type": "set_password", "auth": AUTH})
        self.assertEqual(bo.last("room"), {"type": "room", "owner": 1, "locked": True})
        self.assertEqual(ann.last("room")["locked"], True)
        self.assertEqual(self.join().last("error")["reason"], "password_required")
        self.assertEqual(self.join(auth=WRONG).last("error")["reason"], "wrong_password")
        cy = self.join(auth=AUTH)
        self.assertTrue(cy.last("welcome")["locked"])
        self.assertEqual(self.join(auth="short").last("error")["reason"], "invalid_join")

    def test_the_server_keeps_only_a_digest_of_the_verifier(self) -> None:
        ann = self.create()
        ann.send({"type": "set_password", "auth": AUTH})
        digest = self.rooms.room("HYWT22").auth_digest
        self.assertEqual(len(digest or b""), 32)
        self.assertNotIn(AUTH.encode(), digest or b"")

    def test_only_the_owner_sets_or_clears_the_password(self) -> None:
        ann = self.create()
        bo = self.join()
        bo.send({"type": "set_password", "auth": AUTH})
        self.assertEqual(bo.last("error")["reason"], "not_owner")
        self.assertFalse(self.rooms.room("HYWT22").locked())
        ann.send({"type": "set_password", "auth": AUTH})
        ann.send({"type": "set_password", "auth": 7})
        self.assertEqual(ann.last("error")["reason"], "invalid_message")
        ann.send({"type": "set_password", "auth": None})
        self.assertEqual(bo.last("room")["locked"], False)
        self.assertTrue(self.join().last("welcome"))

    def test_wrong_guesses_are_limited_per_room_for_a_while(self) -> None:
        ann = self.create()
        ann.send({"type": "set_password", "auth": AUTH})
        for _ in range(protocol.MAX_WRONG_PASSWORDS):
            self.assertEqual(self.join(auth=WRONG).last("error")["reason"], "wrong_password")
        self.assertEqual(self.join(auth=AUTH).last("error")["reason"], "try_later")
        self.clock.now_ms += protocol.WRONG_PASSWORD_WINDOW_MS
        self.assertTrue(self.join(auth=AUTH).last("welcome"))


class RenameTest(RoomsTestCase):
    def test_a_rename_is_told_to_everyone_and_the_sender(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"))
        bo.send({"type": "rename", "name": "Bobby"})
        told = {"type": "member_renamed", "id": 2, "name": "Bobby"}
        self.assertEqual((ann.last("member_renamed"), bo.last("member_renamed")), (told, told))
        self.assertEqual(self.rooms.room("HYWT22").members[2].name, "Bobby")
        self.assertEqual(bo.count("error"), 0)

    def test_a_newcomer_and_a_resume_see_the_new_name(self) -> None:
        self.create()
        bo = self.join(key=pub("B"))
        bo.send({"type": "rename", "name": "Bobby"})
        roster = [entry["name"] for entry in self.join(key=pub("C")).last("welcome")["members"]]
        self.assertEqual(roster, ["Ann", "Bobby", "Bo"])
        token = bo.last("welcome")["resume"]
        bo.drop()
        back = self.join(key=pub("B"), resume=token)
        self.assertEqual(
            back.last("welcome")["members"][1], {"id": 2, "name": "Bobby", "pub": pub("B")}
        )

    def test_a_malformed_rename_is_an_error_that_changes_nothing(self) -> None:
        ann = self.create()
        bo = self.join()
        for message in (
            {"type": "rename", "name": "Ann2", "extra": 1},
            {"type": "rename"},
            {"type": "rename", "name": 7},
            {"type": "rename", "name": None},
            {"type": "rename", "name": ["Ann"]},
        ):
            ann.clear()
            ann.send(message)
            self.assertEqual(
                ann.socket.messages(), [{"type": "error", "reason": "invalid_message"}], message
            )
            self.assertEqual(ann.socket.closed, 0)
        self.assertEqual(self.rooms.room("HYWT22").members[1].name, "Ann")
        self.assertEqual(bo.count("member_renamed"), 0)

    def test_a_name_that_cannot_be_one_is_answered_so_and_changes_nothing(self) -> None:
        ann = self.create()
        bo = self.join()
        for name in (
            "",
            "x" * (protocol.MAX_NAME_LENGTH + 1),
            " Ann",
            "Ann ",
            "A\nn",
            "A\x00n",
            "A\u00a0n",
            "A\u200bn",
            "\u202eAnn",
            "\u200d",
        ):
            ann.clear()
            ann.send({"type": "rename", "name": name})
            self.assertEqual(
                ann.socket.messages(), [{"type": "error", "reason": "invalid_name"}], repr(name)
            )
            self.assertEqual(ann.socket.closed, 0)
        self.assertEqual(self.rooms.room("HYWT22").members[1].name, "Ann")
        self.assertEqual(bo.count("member_renamed"), 0)

    def test_an_emoji_spelled_with_a_joiner_is_a_name(self) -> None:
        ann = self.create()
        coder = "\U0001f469\u200d\U0001f4bb Ann"
        ann.send({"type": "rename", "name": coder})
        self.assertEqual(ann.last("member_renamed")["name"], coder)
        self.assertEqual(self.join(name=coder).last("welcome")["members"][1]["name"], coder)

    def test_a_name_at_the_longest_is_taken(self) -> None:
        ann = self.create()
        longest = "x" * protocol.MAX_NAME_LENGTH
        ann.send({"type": "rename", "name": longest})
        self.assertEqual(ann.last("member_renamed")["name"], longest)

    def test_the_same_name_again_sends_nothing(self) -> None:
        ann = self.create()
        bo = self.join()
        ann.clear()
        bo.clear()
        ann.send({"type": "rename", "name": "Ann"})
        self.assertEqual((ann.socket.sent, bo.socket.sent), ([], []))


class RosterTest(RoomsTestCase):
    def test_a_goodbye_removes_the_member_at_once(self) -> None:
        ann = self.create()
        bo = self.join()
        cy = self.join()
        bo.send({"type": "leave"})
        self.assertEqual(bo.socket.sent_close_code, 1000)
        self.assertEqual(ann.last("member_left"), {"type": "member_left", "id": 2})
        cy.drop(protocol.LEAVE_CLOSE_CODE)
        self.assertEqual(ann.last("member_left")["id"], 3)
        self.assertEqual(list(self.rooms.room("HYWT22").members), [1])

    def test_an_empty_room_waits_then_ends(self) -> None:
        ann = self.create()
        ann.send({"type": "leave"})
        self.assertEqual(self.rooms.room("HYWT22").members, {})
        self.assertTrue(self.rooms.needs_ticking())
        self.clock.now_ms += protocol.EMPTY_ROOM_MS - 1
        self.rooms.tick()
        self.assertIsNotNone(self.rooms.room("HYWT22"))
        self.clock.now_ms += 1
        self.rooms.tick()
        self.assertIsNone(self.rooms.room("HYWT22"))
        self.assertEqual(self.rooms.stats()["rooms"], 0)
        self.assertFalse(self.rooms.needs_ticking())
        self.assertEqual(self.join().last("error")["reason"], "room_not_found")

    def test_someone_back_in_an_empty_room_finds_its_password_and_owns_it(self) -> None:
        ann = self.create()
        ann.send({"type": "set_password", "auth": AUTH})
        ann.send({"type": "leave"})
        self.clock.now_ms += protocol.EMPTY_ROOM_MS - 1
        self.rooms.tick()
        self.assertEqual(self.join().last("error")["reason"], "password_required")
        bo = self.join(auth=AUTH, key=pub("B"))
        welcome = bo.last("welcome")
        self.assertEqual((welcome["id"], welcome["owner"], welcome["locked"]), (2, 2, True))
        self.assertEqual(welcome["members"], [{"id": 2, "name": "Bo", "pub": pub("B")}])
        # Back in use, it no longer runs out.
        self.clock.now_ms += protocol.EMPTY_ROOM_MS
        bo.send({"type": "ping"})
        self.rooms.tick()
        self.assertIsNotNone(self.rooms.room("HYWT22"))
        # Emptied again, it waits again from then.
        bo.send({"type": "leave"})
        self.clock.now_ms += protocol.EMPTY_ROOM_MS - 1
        self.rooms.tick()
        self.assertIsNotNone(self.rooms.room("HYWT22"))
        self.clock.now_ms += 1
        self.rooms.tick()
        self.assertIsNone(self.rooms.room("HYWT22"))

    def test_a_full_server_ends_the_room_empty_longest_for_a_new_one(self) -> None:
        first = self.create()
        second = self.create()
        self.create()
        self.create()
        second.send({"type": "leave"})
        self.clock.now_ms += 1
        first.send({"type": "leave"})
        self.assertEqual(self.create().last("welcome")["room"], "HYWT66")
        self.assertIsNone(self.rooms.room("HYWT33"))
        self.assertIsNotNone(self.rooms.room("HYWT22"))

    def test_a_room_whose_last_member_dropped_waits_after_its_hold(self) -> None:
        ann = self.create()
        ann.drop()
        self.clock.now_ms += protocol.RESUME_GRACE_MS
        self.rooms.tick()
        self.assertEqual(self.rooms.room("HYWT22").members, {})
        self.clock.now_ms += protocol.EMPTY_ROOM_MS
        self.rooms.tick()
        self.assertIsNone(self.rooms.room("HYWT22"))

    def test_a_dropped_member_is_held_then_resumes_with_its_id(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"))
        token = bo.last("welcome")["resume"]
        bo.drop()
        self.assertEqual(ann.last("member_away"), {"type": "member_away", "id": 2, "away": True})
        self.clock.now_ms += protocol.RESUME_GRACE_MS - 1
        ann.send({"type": "ping"})
        self.rooms.tick()
        back = self.join(key=pub("B"), resume=token)
        welcome = back.last("welcome")
        self.assertEqual((welcome["id"], welcome["resumed"]), (2, True))
        self.assertNotEqual(welcome["resume"], token)
        self.assertEqual(ann.last("member_away")["away"], False)
        self.assertEqual(
            self.join(key=pub("B"), resume=token).last("error")["reason"], "resume_expired"
        )

    def test_a_resume_saying_no_av1_is_welcomed_and_keeps_the_entry(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"), no_av1=True, no_hevc=True)
        token = bo.last("welcome")["resume"]
        bo.drop()
        back = self.join(key=pub("B"), resume=token, no_av1=True, no_hevc=True)
        welcome = back.last("welcome")
        self.assertEqual((welcome["id"], welcome["resumed"]), (2, True))
        self.assertEqual(
            welcome["members"][1],
            {"id": 2, "name": "Bo", "pub": pub("B"), "no_av1": True, "no_hevc": True},
        )
        self.assertEqual(ann.last("member_away")["away"], False)

    def test_a_resume_needs_the_same_key_and_ignores_the_password(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"))
        ann.send({"type": "set_password", "auth": AUTH})
        token = bo.last("welcome")["resume"]
        bo.drop()
        thief = self.join(key=pub("C"), resume=token)
        self.assertEqual(thief.last("error")["reason"], "resume_expired")
        self.assertEqual(self.join(key=pub("B"), resume=token).last("welcome")["id"], 2)

    def test_a_resume_replaces_a_socket_still_open(self) -> None:
        self.create()
        bo = self.join(key=pub("B"))
        back = self.join(key=pub("B"), resume=bo.last("welcome")["resume"])
        self.assertEqual(bo.socket.sent_close_code, rooms.CLOSE_REPLACED)
        self.assertEqual(back.last("welcome")["id"], 2)
        bo.drop()
        self.assertFalse(self.rooms.room("HYWT22").members[2].away)

    def test_a_reload_takes_its_old_place_out_at_once_and_is_back(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"))
        token = bo.last("welcome")["resume"]
        self.assertIs(bo.last("welcome")["replaces"], True)
        ann.clear()
        # The page before it left no goodbye the server heard: its socket looks open still.
        again = self.join(key=pub("C"), replaces=token)
        self.assertEqual(bo.socket.sent_close_code, rooms.CLOSE_REPLACED)
        self.assertEqual(
            [protocol.decode(raw)["type"] for raw in ann.socket.sent],
            ["member_left", "member_joined"],
        )
        self.assertEqual(ann.last("member_left")["id"], 2)
        joined = ann.last("member_joined")
        self.assertEqual((joined["member"]["id"], joined["back"]), (3, True))
        self.assertEqual(again.last("welcome")["id"], 3)
        self.assertEqual(sorted(self.rooms.room("HYWT22").members), [1, 3])
        # The old socket's end, when the transport sees it, changes nothing.
        bo.drop()
        self.assertEqual(sorted(self.rooms.room("HYWT22").members), [1, 3])

    def test_a_reload_after_a_drop_takes_the_held_place_out(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"))
        token = bo.last("welcome")["resume"]
        bo.drop()
        self.assertTrue(self.rooms.room("HYWT22").members[2].away)
        self.join(key=pub("C"), replaces=token)
        self.assertEqual(ann.last("member_left")["id"], 2)
        self.assertIs(ann.last("member_joined")["back"], True)
        self.assertEqual(sorted(self.rooms.room("HYWT22").members), [1, 3])

    def test_a_reload_after_its_goodbye_is_back_within_return_ms_once(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"))
        token = bo.last("welcome")["resume"]
        bo.send({"type": "leave"})
        self.assertEqual(ann.last("member_left")["id"], 2)
        # A password typed again takes a while.
        self.clock.now_ms += rooms.RETURN_MS - 1
        again = self.join(key=pub("C"), replaces=token)
        self.assertIs(ann.last("member_joined")["back"], True)
        again.send({"type": "leave"})
        self.join(key=pub("D"), replaces=token)
        self.assertNotIn("back", ann.last("member_joined"))
        later = self.join(key=pub("E"))
        token = later.last("welcome")["resume"]
        later.send({"type": "leave"})
        self.clock.now_ms += rooms.RETURN_MS
        self.join(key=pub("F"), replaces=token)
        self.assertNotIn("back", ann.last("member_joined"))

    def test_a_token_naming_no_place_is_a_plain_join(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"), replaces="x" * protocol.RESUME_TOKEN_LENGTH)
        self.assertEqual(bo.last("welcome")["id"], 2)
        self.assertNotIn("back", ann.last("member_joined"))

    def test_a_reload_that_may_not_enter_leaves_the_old_place(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"))
        token = bo.last("welcome")["resume"]
        ann.send({"type": "set_password", "auth": AUTH})
        refused = self.join(key=pub("C"), replaces=token, auth=WRONG)
        self.assertEqual(refused.last("error")["reason"], "wrong_password")
        self.assertIsNone(bo.socket.sent_close_code)
        self.assertEqual(sorted(self.rooms.room("HYWT22").members), [1, 2])
        self.assertEqual(ann.count("member_left"), 0)
        self.join(key=pub("C"), replaces=token, auth=AUTH)
        self.assertEqual(ann.last("member_left")["id"], 2)

    def test_a_reload_into_a_full_room_takes_its_own_place(self) -> None:
        self.create()
        self.join(key=pub("B"))
        self.join(key=pub("C"))
        dee = self.join(key=pub("D"))
        self.assertEqual(self.join(key=pub("E")).last("error")["reason"], "room_full")
        again = self.join(key=pub("F"), replaces=dee.last("welcome")["resume"])
        self.assertEqual(again.last("welcome")["id"], 5)
        self.assertEqual(sorted(self.rooms.room("HYWT22").members), [1, 2, 3, 5])

    def test_a_reload_of_the_only_member_keeps_the_room(self) -> None:
        ann = self.create()
        token = ann.last("welcome")["resume"]
        ann.drop()
        again = self.join(name="Ann", key=pub("B"), replaces=token)
        self.assertEqual(again.last("welcome")["owner"], again.id)
        self.assertEqual(sorted(self.rooms.room("HYWT22").members), [again.id])

    def test_replaces_is_a_token_and_never_beside_a_resume(self) -> None:
        self.create()
        token = "x" * protocol.RESUME_TOKEN_LENGTH
        for extra in ({"replaces": "short"}, {"replaces": 5}, {"replaces": token, "resume": token}):
            self.assertEqual(self.join(**extra).last("error")["reason"], "invalid_join")

    def test_a_room_remembers_only_so_many_places_that_went(self) -> None:
        self.create()
        room = self.rooms.room("HYWT22")
        for i in range(rooms.RETURNS_KEPT + 10):
            room.went(f"{i:022d}", self.clock())
        self.assertEqual(len(room.gone), rooms.RETURNS_KEPT)
        self.clock.now_ms += rooms.RETURN_MS
        room.went("y" * protocol.RESUME_TOKEN_LENGTH, self.clock())
        self.assertEqual(list(room.gone), ["y" * protocol.RESUME_TOKEN_LENGTH])

    def test_a_held_member_is_removed_after_the_grace(self) -> None:
        ann = self.create()
        bo = self.join()
        bo.drop()
        self.clock.now_ms += protocol.RESUME_GRACE_MS
        ann.send({"type": "ping"})
        self.rooms.tick()
        self.assertEqual(ann.last("member_left")["id"], 2)
        self.assertEqual(
            self.join(resume=bo.last("welcome")["resume"]).last("error")["reason"], "resume_expired"
        )

    def test_the_lowest_present_member_owns_the_room(self) -> None:
        ann = self.create()
        bo = self.join()
        cy = self.join()
        token = ann.last("welcome")["resume"]
        ann.drop()
        self.assertEqual(bo.last("room"), {"type": "room", "owner": 2, "locked": False})
        self.assertEqual(cy.last("room")["owner"], 2)
        back = self.join(name="Ann", resume=token)
        self.assertEqual(back.last("welcome")["owner"], 1)
        self.assertEqual(bo.last("room")["owner"], 1)
        self.assertEqual(back.count("room"), 0)
        back.send({"type": "leave"})
        self.assertEqual(cy.last("room")["owner"], 2)

    def test_a_socket_that_cannot_take_a_message_is_held(self) -> None:
        ann = self.create()
        bo = self.join()
        bo.socket.accept_sends = False
        self.join()
        self.assertTrue(self.rooms.room("HYWT22").members[2].away)
        self.assertEqual(ann.last("member_away")["id"], 2)


class OwnerTest(RoomsTestCase):
    """The owner hands the room to someone else in it."""

    def hand(self, member: Member, to: object, **extra: Any) -> Member:
        return member.send({"type": "set_owner", "to": to, **extra})

    def test_the_owner_makes_another_member_the_owner_and_everyone_is_told(self) -> None:
        ann = self.create()
        bo = self.join()
        cy = self.join(name="Cy")
        self.assertTrue(ann.last("welcome")["set_owner"])
        self.hand(ann, cy.id)
        told = {"type": "room", "owner": 3, "locked": False, "given": True}
        for member in (ann, bo, cy):
            self.assertEqual(member.socket.messages_of("room"), [told])
        # The password is Cy's to set now, and no longer Ann's. That message gives nothing.
        ann.send({"type": "set_password", "auth": AUTH})
        self.assertEqual(ann.last("error")["reason"], "not_owner")
        self.assertFalse(self.rooms.room("HYWT22").locked())
        cy.send({"type": "set_password", "auth": AUTH})
        self.assertEqual(bo.last("room"), {"type": "room", "owner": 3, "locked": True})
        # Someone who joins is told who owns the room, and whoever lacks the keys asks Cy.
        dee = self.join(name="Dee", auth=AUTH)
        self.assertEqual(dee.last("welcome")["owner"], 3)
        dee.send({"type": "key_request"})
        self.assertEqual(cy.last("key_request"), {"type": "key_request", "from": 4})
        self.assertEqual(ann.count("key_request"), 0)

    def test_only_the_owner_hands_the_room_on(self) -> None:
        ann = self.create()
        bo = self.join()
        self.hand(bo, 2)
        self.assertEqual(bo.last("error")["reason"], "not_owner")
        for wrong in ("2", 0, -1, 1.5, True, None, [2]):
            ann.clear()
            self.hand(ann, wrong)
            self.assertEqual(ann.last("error")["reason"], "invalid_message", repr(wrong))
        ann.clear()
        self.hand(ann, 2, extra=1)
        ann.send({"type": "set_owner"})
        self.assertEqual(ann.count("error"), 2)
        # To oneself there is nothing to do or say.
        ann.clear()
        self.hand(ann, 1)
        self.assertEqual(ann.socket.messages(), [])
        self.assertEqual(bo.count("room"), 0)
        self.assertEqual(self.rooms.room("HYWT22").owner(), 1)

    def test_someone_away_or_gone_cannot_be_made_the_owner(self) -> None:
        ann = self.create()
        bo = self.join()
        cy = self.join(name="Cy")
        bo.drop()
        cy.send({"type": "leave"})
        for to in (2, 3, 9):
            ann.clear()
            self.hand(ann, to)
            self.assertEqual(ann.socket.messages(), [{"type": "error", "reason": "owner_away"}])
        self.assertEqual(self.rooms.room("HYWT22").owner(), 1)

    def test_a_chosen_owner_that_drops_is_stood_in_for_and_takes_the_room_back(self) -> None:
        ann = self.create()
        self.join()
        cy = self.join(name="Cy")
        self.hand(ann, 3)
        token = cy.last("welcome")["resume"]
        cy.drop()
        # The change nobody asked for is not said to be given.
        self.assertEqual(ann.last("room"), {"type": "room", "owner": 1, "locked": False})
        back = self.join(name="Cy", resume=token)
        self.assertEqual(back.last("welcome")["owner"], 3)
        self.assertEqual(ann.last("room"), {"type": "room", "owner": 3, "locked": False})

    def test_a_chosen_owner_that_leaves_or_reloads_passes_the_room_to_the_oldest(self) -> None:
        ann = self.create()
        bo = self.join()
        cy = self.join(name="Cy")
        self.hand(ann, 3)
        cy.send({"type": "leave"})
        self.assertEqual((ann.last("room")["owner"], bo.last("room")["owner"]), (1, 1))
        # A reload is a new member, with a socket the server may not have seen die.
        self.hand(ann, 2)
        self.join(replaces=bo.last("welcome")["resume"])
        self.assertEqual(ann.last("room"), {"type": "room", "owner": 1, "locked": False})
        # And one whose place was held until the grace ran out.
        dee = self.join(name="Dee")
        self.hand(ann, dee.id)
        dee.drop()
        self.clock.now_ms += protocol.RESUME_GRACE_MS
        ann.send({"type": "ping"})
        self.rooms.tick()
        self.assertEqual(self.rooms.room("HYWT22").chosen, 0)
        self.assertEqual(self.rooms.room("HYWT22").owner(), 1)

    def test_a_stand_in_may_hand_the_room_on(self) -> None:
        ann = self.create()
        bo = self.join()
        cy = self.join(name="Cy")
        token = ann.last("welcome")["resume"]
        ann.drop()
        self.hand(bo, 3)
        self.assertEqual(cy.last("room")["owner"], 3)
        back = self.join(name="Ann", resume=token)
        self.assertEqual(back.last("welcome")["owner"], 3)
        self.assertEqual(self.rooms.room("HYWT22").owner(), 3)

    def test_an_emptied_room_forgets_its_chosen_owner(self) -> None:
        ann = self.create()
        bo = self.join()
        self.hand(ann, 2)
        ann.send({"type": "leave"})
        bo.send({"type": "leave"})
        self.assertEqual(self.rooms.room("HYWT22").chosen, 0)
        again = self.join()
        self.assertEqual(again.last("welcome")["owner"], again.id)


class KickTest(RoomsTestCase):
    """The owner kicks someone from the room."""

    def three(self) -> tuple[Member, Member, Member]:
        """Ann, who owns the room, Bo, and Cy."""
        return self.create(), self.join(), self.join(name="Cy")

    def kick(self, member: Member, to: object, **extra: Any) -> Member:
        return member.send({"type": "kick", "to": to, **extra})

    def test_the_owner_kicks_a_member_and_everyone_is_told_who_did(self) -> None:
        ann, bo, cy = self.three()
        self.assertTrue(ann.last("welcome")["kick"])
        relay = self.share(bo)
        self.assertEqual(self.rooms.media.streams("HYWT22"), [(2, "screen")])
        for member in (ann, bo, cy):
            member.clear()
        self.kick(ann, 2)
        # Bo hears why, and then nothing more: the page does not come back by itself.
        self.assertEqual(
            bo.socket.messages(),
            [{"type": "error", "reason": "kicked", "fatal": True, "boot": self.rooms.boot}],
        )
        self.assertEqual(bo.socket.sent_close_code, rooms.CLOSE_KICKED)
        left = {"type": "member_left", "id": 2, "kicked": True, "by": 1}
        for member in (ann, cy):
            self.assertEqual(member.socket.messages_of("member_left"), [left])
            self.assertEqual(member.count("member_away"), 0)
        # Nothing of theirs stays: not the place, and not the stream they relayed.
        self.assertEqual(list(self.rooms.room("HYWT22").members), [1, 3])
        self.assertEqual(self.rooms.media.streams("HYWT22"), [])
        self.assertEqual(relay.sent_close_code, media_relay.CLOSE_GONE)
        # The socket ending is no news, and what it still sends goes nowhere.
        ann.clear()
        bo.send({"type": "rename", "name": "Bobby"})
        bo.drop()
        self.assertEqual(ann.socket.messages(), [])
        self.assertEqual(list(self.rooms.room("HYWT22").members), [1, 3])

    def test_only_the_owner_kicks_someone(self) -> None:
        ann, bo, _cy = self.three()
        self.kick(bo, 3)
        self.assertEqual(bo.last("error"), {"type": "error", "reason": "not_owner"})
        for wrong in ("2", 0, -1, 1.5, True, None, [2]):
            ann.clear()
            self.kick(ann, wrong)
            self.assertEqual(ann.last("error")["reason"], "invalid_message", repr(wrong))
        ann.clear()
        self.kick(ann, 2, extra=1)
        ann.send({"type": "kick"})
        self.assertEqual(ann.count("error"), 2)
        # The owner cannot kick themselves: that is leaving.
        ann.clear()
        self.kick(ann, 1)
        self.assertEqual(ann.socket.messages(), [])
        self.assertEqual(list(self.rooms.room("HYWT22").members), [1, 2, 3])

    def test_someone_away_cannot_be_kicked_and_someone_gone_need_not_be(self) -> None:
        ann, bo, cy = self.three()
        bo.drop()
        cy.send({"type": "leave"})
        ann.clear()
        self.kick(ann, 2)
        self.assertEqual(ann.socket.messages(), [{"type": "error", "reason": "kick_away"}])
        ann.clear()
        for gone in (3, 9):
            self.kick(ann, gone)
        self.assertEqual(ann.socket.messages(), [])
        self.assertEqual(list(self.rooms.room("HYWT22").members), [1, 2])

    def test_a_stand_in_kicks_others_but_not_the_owner_who_is_away(self) -> None:
        ann, bo, _cy = self.three()
        token = ann.last("welcome")["resume"]
        ann.drop()
        self.kick(bo, 1)
        self.assertEqual(bo.last("error")["reason"], "kick_away")
        self.kick(bo, 3)
        self.assertEqual(bo.last("member_left")["by"], 2)
        back = self.join(name="Ann", resume=token)
        self.assertEqual(back.last("welcome")["owner"], 1)
        self.assertEqual([entry["id"] for entry in back.last("welcome")["members"]], [1, 2])

    def test_a_new_owner_may_kick_the_one_before_who_no_longer_may(self) -> None:
        ann, bo, _cy = self.three()
        ann.send({"type": "set_owner", "to": 2})
        # Sent before the word that the room changed hands reached Ann.
        self.kick(ann, 3)
        self.assertEqual(ann.last("error")["reason"], "not_owner")
        self.kick(bo, 1)
        self.assertEqual(ann.last("error")["reason"], "kicked")
        self.assertEqual(self.rooms.room("HYWT22").owner(), 2)

    def test_someone_kicked_may_join_again_as_anyone_may(self) -> None:
        ann, bo, _cy = self.three()
        token = bo.last("welcome")["resume"]
        self.kick(ann, 2)
        # Their place is gone, so a page that never heard why cannot take it back.
        lost = self.join(name="Bo", resume=token)
        self.assertEqual(
            lost.socket.messages(),
            [{"type": "error", "reason": "resume_expired", "fatal": True, "boot": self.rooms.boot}],
        )
        self.assertEqual(self.join(name="Bo").last("welcome")["id"], 4)
        self.kick(ann, 4)
        self.assertEqual(self.join(name="Bo").last("welcome")["id"], 5)

    def test_a_password_they_do_not_know_keeps_someone_kicked_out(self) -> None:
        ann, _bo, _cy = self.three()
        ann.send({"type": "set_password", "auth": AUTH})
        self.kick(ann, 2)
        ann.send({"type": "set_password", "auth": WRONG})
        for auth, reason in (({}, "password_required"), ({"auth": AUTH}, "wrong_password")):
            refused = self.join(name="Bo", **auth)
            self.assertEqual(refused.last("error")["reason"], reason)
            self.assertEqual(refused.count("welcome"), 0)
        self.assertEqual(list(self.rooms.room("HYWT22").members), [1, 3])

    def test_someone_whose_socket_is_dead_is_out_all_the_same(self) -> None:
        ann, bo, cy = self.three()
        bo.socket.accept_sends = False
        self.kick(ann, 2)
        self.assertEqual(cy.last("member_left")["by"], 1)
        self.assertEqual(list(self.rooms.room("HYWT22").members), [1, 3])
        self.assertEqual(bo.socket.closed, 1)


class KeysTest(RoomsTestCase):
    def test_a_key_box_reaches_only_its_member_with_its_sender(self) -> None:
        ann = self.create()
        bo = self.join()
        cy = self.join()
        ann.send({"type": "key", "to": 2, "box": "c2VhbGVk"})
        self.assertEqual(bo.last("key"), {"type": "key", "from": 1, "box": "c2VhbGVk"})
        self.assertEqual(cy.count("key"), 0)
        ann.send({"type": "key", "to": 9, "box": "c2VhbGVk"})
        ann.send({"type": "key", "to": 1, "box": "c2VhbGVk"})
        self.assertEqual(ann.count("key") + ann.count("error"), 0)
        ann.send({"type": "key", "to": 2, "box": "x" * (protocol.MAX_KEY_BOX_LENGTH + 1)})
        self.assertEqual(ann.last("error")["reason"], "invalid_message")

    def test_a_key_request_goes_to_the_owner(self) -> None:
        ann = self.create()
        bo = self.join()
        bo.send({"type": "key_request"})
        self.assertEqual(ann.last("key_request"), {"type": "key_request", "from": 2})
        ann.send({"type": "key_request"})
        self.assertEqual(bo.count("key_request") + ann.count("error"), 0)


def chat(box: str = BOX) -> dict[str, Any]:
    return {"type": "chat", "box": box}


def card(to: Any, box: str = BOX) -> dict[str, Any]:
    return {"type": "card", "to": to, "box": box}


class ChatTest(RoomsTestCase):
    def test_a_chat_reaches_everyone_present_with_its_sender_the_sender_too(self) -> None:
        ann = self.create()
        bo = self.join()
        cy = self.join()
        cy.drop()
        ann.send(chat())
        told = {"type": "chat", "from": 1, "box": BOX}
        self.assertEqual((ann.last("chat"), bo.last("chat")), (told, told))
        self.assertEqual(cy.count("chat"), 0)
        self.assertEqual(ann.count("error"), 0)

    def test_a_malformed_chat_is_an_error_that_sends_nothing(self) -> None:
        ann = self.create()
        bo = self.join()
        for message in (
            {**chat(), "extra": 1},
            {"type": "chat"},
            {"type": "chat", "box": 7},
            chat(""),
            chat("c2Vh+bGVk"),
            chat("c2VhbGVk="),
            chat("x" * (protocol.MAX_CHAT_BOX_LENGTH + 1)),
        ):
            ann.clear()
            bo.clear()
            ann.send(message)
            self.assertEqual(
                ann.socket.messages(), [{"type": "error", "reason": "invalid_message"}], message
            )
            self.assertEqual(ann.socket.closed, 0)
            self.assertEqual(bo.socket.sent, [])
        self.assertEqual(len(self.rooms.room("HYWT22").chat), 0)

    def test_a_chat_box_at_the_longest_is_taken(self) -> None:
        ann = self.create()
        bo = self.join()
        longest = "x" * protocol.MAX_CHAT_BOX_LENGTH
        ann.send(chat(longest))
        self.assertEqual(bo.last("chat"), {"type": "chat", "from": 1, "box": longest})


def mark(box: str = BOX, **to: Any) -> dict[str, Any]:
    return {"type": "mark", "box": box, **to}


class MarkTest(RoomsTestCase):
    def test_a_welcome_says_marks_are_passed_on(self) -> None:
        self.assertIs(self.create().last("welcome")["marks"], True)

    def test_a_mark_reaches_everyone_present_but_its_sender(self) -> None:
        ann = self.create()
        bo = self.join()
        cy = self.join()
        cy.drop()
        ann.send(mark())
        self.assertEqual(bo.last("mark"), {"type": "mark", "from": 1, "box": BOX})
        self.assertEqual((ann.count("mark"), cy.count("mark")), (0, 0))
        self.assertEqual(ann.count("error"), 0)

    def test_a_mark_to_one_member_reaches_only_that_member(self) -> None:
        ann = self.create()
        bo = self.join()
        cy = self.join()
        ann.send(mark(to=2))
        self.assertEqual(bo.last("mark"), {"type": "mark", "from": 1, "box": BOX})
        self.assertEqual((ann.count("mark"), cy.count("mark")), (0, 0))
        # Not to itself, nobody, or someone whose socket dropped; none of those is an error.
        cy.drop()
        for to in (1, 9, 3):
            ann.send(mark(to=to))
        self.assertEqual((ann.count("mark"), bo.count("mark")), (0, 1))
        self.assertEqual(ann.count("error"), 0)

    def test_a_mark_is_not_held_for_a_resume(self) -> None:
        ann = self.create()
        bo = self.join()
        token = bo.last("welcome")["resume"]
        bo.drop()
        ann.send(mark())
        back = self.join(resume=token)
        self.assertEqual(back.count("mark"), 0)

    def test_a_malformed_mark_is_an_error_that_sends_nothing(self) -> None:
        ann = self.create()
        bo = self.join()
        for message in (
            {**mark(), "extra": 1},
            {"type": "mark"},
            {"type": "mark", "box": 7},
            mark(""),
            mark("c2Vh+bGVk"),
            mark("x" * (protocol.MAX_MARK_BOX_LENGTH + 1)),
            mark(to="2"),
            mark(to=0),
            mark(to=None),
        ):
            ann.clear()
            bo.clear()
            ann.send(message)
            self.assertEqual(
                ann.socket.messages(), [{"type": "error", "reason": "invalid_message"}], message
            )
            self.assertEqual(bo.socket.sent, [])
        ann.send(mark("x" * protocol.MAX_MARK_BOX_LENGTH))
        self.assertEqual(bo.count("mark"), 1)


class CardTest(RoomsTestCase):
    def test_a_card_reaches_only_its_member_with_its_sender(self) -> None:
        ann = self.create()
        bo = self.join()
        cy = self.join()
        ann.send(card(2))
        self.assertEqual(bo.last("card"), {"type": "card", "from": 1, "box": BOX})
        self.assertEqual((ann.count("card"), cy.count("card")), (0, 0))
        # Not to itself, nobody, or someone whose socket dropped; none of those is an error.
        cy.drop()
        for to in (1, 9, 3):
            ann.send(card(to))
        self.assertEqual((ann.count("card"), bo.count("card"), cy.count("card")), (0, 1, 0))
        self.assertEqual(ann.count("error"), 0)

    def test_a_malformed_card_is_an_error_that_sends_nothing(self) -> None:
        ann = self.create()
        bo = self.join()
        for message in (
            {**card(2), "extra": 1},
            {"type": "card", "box": BOX},
            {"type": "card", "to": 2},
            card("2"),
            card(0),
            card(2, ""),
            card(2, "c2VhbGVk="),
            card(2, "x" * (protocol.MAX_CARD_BOX_LENGTH + 1)),
        ):
            ann.clear()
            bo.clear()
            ann.send(message)
            self.assertEqual(
                ann.socket.messages(), [{"type": "error", "reason": "invalid_message"}], message
            )
            self.assertEqual(ann.socket.closed, 0)
            self.assertEqual(bo.socket.sent, [])
        longest = "x" * protocol.MAX_CARD_BOX_LENGTH
        ann.send(card(2, longest))
        self.assertEqual(bo.last("card"), {"type": "card", "from": 1, "box": longest})


class HeldChatTest(RoomsTestCase):
    def boxes(self, member: Member) -> list[str]:
        return [message["box"] for message in member.socket.messages_of("chat")]

    def test_a_resume_is_sent_what_was_passed_on_after_its_welcome_in_order(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"))
        ann.send(chat("one"))
        token = bo.last("welcome")["resume"]
        bo.drop()
        ann.send(chat("two"))
        self.clock.now_ms += 1000
        ann.send(chat("three"))
        back = self.join(key=pub("B"), resume=token)
        kinds = [message["type"] for message in back.socket.messages()]
        self.assertEqual(kinds, ["welcome", "chat", "chat", "chat"])
        # Every one still held, the one it had too: the page knows them again by their ids.
        self.assertEqual(self.boxes(back), ["one", "two", "three"])
        again = {"type": "chat", "from": 1, "box": "three", "again": True}
        self.assertEqual(back.last("chat"), again)
        self.assertEqual(self.boxes(ann), ["one", "two", "three"])
        # The copy passed on live has no `again`.
        self.assertEqual(ann.last("chat"), {"type": "chat", "from": 1, "box": "three"})

    def test_a_resume_on_a_socket_not_yet_noticed_dead_is_sent_the_recent_ones(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"))
        ann.send(chat("one"))
        bo.send(chat("two"))
        back = self.join(key=pub("B"), resume=bo.last("welcome")["resume"])
        self.assertEqual(back.socket.messages()[0]["type"], "welcome")
        self.assertEqual(
            back.socket.messages_of("chat"),
            [
                {"type": "chat", "from": 1, "box": "one", "again": True},
                {"type": "chat", "from": 2, "box": "two", "again": True},
            ],
        )

    def test_a_message_older_than_the_hold_is_not_sent(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"))
        token = bo.last("welcome")["resume"]
        ann.send(chat("old"))
        self.clock.now_ms += 1
        ann.send(chat("new"))
        self.clock.now_ms += protocol.CHAT_HELD_MS - 1
        back = self.join(key=pub("B"), resume=token)
        self.assertEqual(self.boxes(back), ["new"])
        self.clock.now_ms += 1
        again = self.join(key=pub("B"), resume=back.last("welcome")["resume"])
        self.assertEqual(self.boxes(again), [])
        self.assertEqual(len(self.rooms.room("HYWT22").chat), 0)

    def test_a_room_holds_only_so_many_messages(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"))
        sent = [f"box{number}" for number in range(protocol.CHAT_HELD_MESSAGES + 3)]
        for box in sent:
            # Under the socket's message rate, which more than the hold takes would reach.
            self.clock.now_ms += 10
            ann.send(chat(box))
        back = self.join(key=pub("B"), resume=bo.last("welcome")["resume"])
        self.assertEqual(self.boxes(back), sent[3:])

    def test_a_busy_half_minute_is_all_sent_again_and_never_past_the_bytes(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"))
        sent = [f"box{number}" for number in range(128)]
        for box in sent:
            self.clock.now_ms += 200
            ann.send(chat(box))
        back = self.join(key=pub("B"), resume=bo.last("welcome")["resume"])
        self.assertEqual(self.boxes(back), sent)
        self.assertLessEqual(self.rooms.room("HYWT22").chat_bytes, protocol.CHAT_HELD_BYTES)

    def test_the_welcome_says_that_pictures_are_taken(self) -> None:
        ann = self.create()
        self.assertIs(ann.last("welcome")["pictures"], True)

    def test_a_box_past_the_longest_is_refused(self) -> None:
        ann = self.create()
        ann.send(chat("x" * protocol.MAX_CHAT_BOX_LENGTH))
        self.assertEqual(ann.count("chat"), 1)
        ann.send(chat("x" * (protocol.MAX_CHAT_BOX_LENGTH + 1)))
        self.assertEqual(ann.last("error")["reason"], "invalid_message")
        self.assertEqual(ann.count("chat"), 1)

    def test_a_room_holds_only_so_many_bytes(self) -> None:
        ann = self.create()
        bo = self.join(key=pub("B"))
        sent = [str(number) * protocol.MAX_CHAT_BOX_LENGTH for number in range(10)] * 4
        for box in sent:
            ann.send(chat(box))
        size = len(protocol.encode({"type": "chat", "from": 1, "box": sent[0]}))
        held = protocol.CHAT_HELD_BYTES // size
        back = self.join(key=pub("B"), resume=bo.last("welcome")["resume"])
        self.assertEqual(self.boxes(back), sent[-held:])

    def test_a_fresh_join_is_sent_no_messages(self) -> None:
        ann = self.create()
        ann.send(chat())
        cy = self.join()
        self.assertEqual(cy.count("chat"), 0)
        self.assertEqual(len(self.rooms.room("HYWT22").chat), 1)

    def test_a_room_that_empties_forgets_its_messages(self) -> None:
        ann = self.create()
        bo = self.join()
        ann.send(chat())
        bo.send({"type": "leave"})
        self.assertEqual(len(self.rooms.room("HYWT22").chat), 1)
        ann.send({"type": "leave"})
        self.assertEqual(len(self.rooms.room("HYWT22").chat), 0)
        self.assertEqual(self.join().count("chat"), 0)


class StreamsTest(RoomsTestCase):
    def test_a_member_gets_a_ticket_to_share_only_its_own_streams(self) -> None:
        ann = self.create()
        ann.send({"type": "media_ticket", "sharer": 1, "kind": "screen", "role": "share"})
        reply = ann.last("media_ticket")
        self.assertEqual((reply["sharer"], reply["kind"], reply["role"]), (1, "screen", "share"))
        self.assertTrue(reply["ticket"])
        for bad in (
            {"sharer": 2, "kind": "screen", "role": "share"},
            {"sharer": 1, "kind": "screen", "role": "watch"},
            {"sharer": 1, "kind": "movie", "role": "share"},
            {"sharer": 1, "kind": "screen", "role": "admin"},
        ):
            ann.clear()
            ann.send({"type": "media_ticket", **bad})
            self.assertEqual(ann.last("error")["reason"], "invalid_media_ticket", bad)

    def test_a_share_is_announced_and_listed_for_a_later_join(self) -> None:
        ann = self.create()
        bo = self.join()
        bo.send({"type": "media_ticket", "sharer": 1, "kind": "screen", "role": "watch"})
        self.assertEqual(bo.last("media_ticket")["reason"], "idle")
        self.share(ann)
        self.share(ann, "mic")
        on = {"type": "stream", "sharer": 1, "kind": "screen", "on": True}
        self.assertIn(on, bo.socket.messages_of("stream"))
        self.assertIn(on, ann.socket.messages_of("stream"))
        cy = self.join()
        self.assertEqual(
            sorted(cy.last("welcome")["streams"], key=lambda stream: stream["kind"]),
            [{"sharer": 1, "kind": "mic"}, {"sharer": 1, "kind": "screen"}],
        )
        bo.send({"type": "media_ticket", "sharer": 1, "kind": "screen", "role": "watch"})
        self.assertTrue(bo.last("media_ticket")["ticket"])

    def test_a_sharer_that_leaves_ends_its_streams(self) -> None:
        ann = self.create()
        bo = self.join()
        socket = self.share(bo)
        bo.send({"type": "leave"})
        self.assertEqual(
            ann.last("stream"), {"type": "stream", "sharer": 2, "kind": "screen", "on": False}
        )
        self.assertEqual(socket.sent_close_code, media_relay.CLOSE_GONE)

    def test_a_dropped_sharers_relay_plays_on_for_the_media_hold(self) -> None:
        ann = self.create()
        bo = self.join()
        socket = self.share(bo)
        bo.drop()
        self.clock.now_ms += protocol.MEDIA_HOLD_MS - 1
        ann.send({"type": "ping"})
        self.rooms.tick()
        self.assertEqual(socket.closed, 0)
        self.assertTrue(self.rooms.media.sharing("HYWT22", 2, "screen"))
        self.clock.now_ms += 1
        self.rooms.tick()
        self.assertEqual(socket.sent_close_code, media_relay.CLOSE_GONE)
        self.assertEqual(ann.last("stream")["on"], False)
        self.assertIn(2, self.rooms.room("HYWT22").members)


class SignalingTest(RoomsTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.ann = self.create()
        self.bo = self.join()
        self.cy = self.join()
        self.di = self.join()

    def test_signals_pass_between_a_sharer_and_a_viewer_with_their_sender(self) -> None:
        self.share(self.ann)
        self.bo.send(signal(1, 1))
        self.assertEqual(self.ann.last("media_signal"), {**signal(1, 1), "from": 2})
        self.ann.send(signal(1, 2, "accept"))
        self.assertEqual(self.bo.last("media_signal")["from"], 1)
        self.bo.send({**signal(1, 1), "blind": True})
        self.assertEqual(self.ann.last("media_signal")["blind"], True)
        self.assertEqual(self.cy.count("media_signal"), 0)

    def test_signals_need_that_stream_shared_and_its_sharer_on_one_end(self) -> None:
        self.bo.send(signal(1, 1))
        self.share(self.ann)
        self.bo.send(signal(1, 1, kind="mic"))
        self.bo.send(signal(1, 3))
        self.bo.send(signal(1, 9))
        self.bo.send(signal(1, 2))
        self.assertEqual(self.ann.count("media_signal") + self.cy.count("media_signal"), 0)
        self.assertEqual(self.bo.count("error"), 0)

    def test_a_malformed_signal_is_an_error(self) -> None:
        self.share(self.ann)
        for bad in (
            {**signal(1, 1), "description": {"type": "offer", "sdp": SDP}},
            {**signal(1, 1, "end"), "extra": 1},
            {**signal(1, 1), "blind": False},
            {**signal(1, 1, "accept"), "blind": True},
            signal(1, 1, "offer"),
        ):
            self.bo.clear()
            self.bo.send(bad)
            self.assertEqual(self.bo.last("error")["reason"], "invalid_media_signal")

    def test_each_pair_has_a_budget_that_a_new_share_restores(self) -> None:
        socket = self.share(self.ann)
        for _ in range(MAX_SIGNALS_PER_PAIR + 5):
            self.bo.send(signal(1, 1, "end"))
        self.assertEqual(self.ann.count("media_signal"), MAX_SIGNALS_PER_PAIR)
        self.cy.send(signal(1, 1))
        self.assertEqual(self.ann.last("media_signal")["from"], 3)
        socket.state = 3
        self.rooms.media.process()
        self.share(self.ann)
        self.bo.send(signal(1, 1))
        self.assertEqual(self.ann.last("media_signal")["from"], 2)

    def test_a_spent_budget_comes_back_one_signal_at_a_time(self) -> None:
        self.share(self.ann)
        for _ in range(MAX_SIGNALS_PER_PAIR + 5):
            self.bo.send(signal(1, 1, "end"))
        self.clock.now_ms += SIGNAL_REFILL_MS * 3 - 1
        for _ in range(5):
            self.bo.send(signal(1, 1))
        self.assertEqual(self.ann.count("media_signal"), MAX_SIGNALS_PER_PAIR + 2)
        self.clock.now_ms += 1
        self.bo.send(signal(1, 1))
        self.assertEqual(self.ann.count("media_signal"), MAX_SIGNALS_PER_PAIR + 3)
        # However long it rests, no more than the whole budget is saved up.
        self.clock.now_ms += SIGNAL_REFILL_MS * MAX_SIGNALS_PER_PAIR * 4
        self.ann.clear()
        for _ in range(MAX_SIGNALS_PER_PAIR + 5):
            self.bo.send(signal(1, 1, "end"))
        self.assertEqual(self.ann.count("media_signal"), MAX_SIGNALS_PER_PAIR)

    def test_a_forward_names_members_a_viewer_may_then_signal(self) -> None:
        self.share(self.ann)
        self.cy.send(signal(1, 2))
        self.assertEqual(self.bo.count("media_signal"), 0)
        self.ann.send(forward(1, 3, [2, 1, 3, 9]))
        self.assertEqual(self.cy.last("media_signal"), {**forward(1, 3, [2]), "from": 1})
        self.cy.send(signal(1, 2))
        self.assertEqual(self.bo.last("media_signal")["from"], 3)
        self.bo.send(signal(1, 3, "accept"))
        self.assertEqual(self.cy.last("media_signal")["from"], 2)
        self.di.send(signal(1, 2))
        self.assertEqual(self.bo.last("media_signal")["from"], 3)

    def test_only_the_sharer_forwards_and_nobody_usable_means_relay(self) -> None:
        self.share(self.ann)
        self.bo.send(forward(1, 1, [3]))
        self.bo.send(forward(1, 3, [4]))
        self.assertEqual(self.ann.count("media_signal") + self.cy.count("media_signal"), 0)
        self.ann.send(forward(1, 3, [1, 3]))
        self.assertEqual(self.cy.last("media_signal"), {**signal(1, 3, "relay"), "from": 1})
        self.ann.send(forward(1, 3, [2, 2]))
        self.assertEqual(self.ann.last("error")["reason"], "invalid_media_signal")

    def test_a_viewer_tells_only_the_sharer_it_is_behind(self) -> None:
        self.share(self.ann)
        self.bo.send(signal(1, 1, "behind"))
        self.assertEqual(self.ann.last("media_signal"), {**signal(1, 1, "behind"), "from": 2})
        # Not to a forwarder it was named, nor from the sharer: dropped, and no error.
        self.ann.send(forward(1, 3, [2]))
        self.bo.clear()
        self.cy.send(signal(1, 2, "behind"))
        self.ann.send(signal(1, 2, "behind"))
        self.assertEqual(self.bo.count("media_signal"), 0)
        self.assertEqual(self.cy.count("error") + self.ann.count("error"), 0)
        # It takes no other keys.
        self.bo.send({**signal(1, 1, "behind"), "blind": True})
        self.assertEqual(self.bo.last("error")["reason"], "invalid_media_signal")
        self.bo.clear()
        self.bo.send({**signal(1, 1, "behind"), "via": [3]})
        self.assertEqual(self.bo.last("error")["reason"], "invalid_media_signal")

    def test_a_departure_forgets_the_forwarders(self) -> None:
        self.share(self.ann)
        self.ann.send(forward(1, 3, [2]))
        self.assertEqual(self.rooms.signals.forwarded_viewers(), 1)
        self.bo.send({"type": "leave"})
        self.assertEqual(self.rooms.signals.forwarded_viewers(), 0)
        self.ann.send(forward(1, 3, [4]))
        self.ann.send({"type": "leave"})
        self.assertEqual(self.rooms.signals.forwarded_viewers(), 0)
        self.assertEqual(self.rooms.signals.pair_count(), 0)

    def test_a_try_goes_from_the_sharer_to_a_viewer_and_names_a_friend(self) -> None:
        self.share(self.ann)
        self.ann.send(about("try", 1, 3, 2))
        self.assertEqual(self.cy.last("media_signal"), {**about("try", 1, 3, 2), "from": 1})
        # A try alone makes no forwarder: the two still cannot signal about the stream.
        self.cy.send(signal(1, 2))
        self.bo.send(signal(1, 3, "accept"))
        self.assertEqual(self.bo.count("media_signal") + self.cy.count("media_signal"), 1)
        self.assertEqual(self.rooms.signals.forwarded_viewers(), 0)

    def test_reached_goes_from_a_viewer_to_the_sharer(self) -> None:
        self.share(self.ann)
        self.cy.send(about("reached", 1, 1, 2))
        self.assertEqual(self.ann.last("media_signal"), {**about("reached", 1, 1, 2), "from": 3})

    def test_a_try_or_reached_the_wrong_way_or_about_nobody_is_dropped(self) -> None:
        self.share(self.ann)
        # Named a forwarder, the two viewers may signal each other, but neither of these.
        self.ann.send(forward(1, 3, [2]))
        for member, bad in (
            (self.bo, about("try", 1, 3, 2)),
            (self.bo, about("try", 1, 1, 3)),
            (self.cy, about("reached", 1, 2, 1)),
            (self.ann, about("reached", 1, 3, 2)),
            (self.ann, about("try", 1, 3, 9)),
            (self.ann, about("try", 1, 3, 3)),
            (self.ann, about("try", 1, 3, 1)),
            (self.cy, about("reached", 1, 1, 9)),
            (self.cy, about("reached", 1, 1, 3)),
            (self.cy, about("reached", 1, 1, 1)),
        ):
            for each in (self.ann, self.bo, self.cy):
                each.clear()
            member.send(bad)
            heard = [each.count("media_signal") for each in (self.ann, self.bo, self.cy)]
            self.assertEqual(heard, [0, 0, 0], bad)
            self.assertEqual(member.count("error"), 0, bad)
        # A friend who left is dropped too.
        self.bo.send({"type": "leave"})
        self.ann.clear()
        self.cy.clear()
        self.ann.send(about("try", 1, 3, 2))
        self.cy.send(about("reached", 1, 1, 2))
        self.assertEqual(self.ann.count("media_signal") + self.cy.count("media_signal"), 0)
        self.assertEqual(self.ann.count("error") + self.cy.count("error"), 0)

    def test_a_malformed_try_or_reached_is_an_error(self) -> None:
        self.share(self.ann)
        for name in ("try", "reached"):
            for bad in (
                signal(1, 1, name),
                about(name, 1, 1, [2]),
                about(name, 1, 1, "2"),
                about(name, 1, 1, 0),
                about(name, 1, 1, True),
                {**about(name, 1, 1, 2), "via": [2]},
                {**about(name, 1, 1, 2), "blind": True},
            ):
                self.bo.clear()
                self.bo.send(bad)
                self.assertEqual(self.bo.last("error")["reason"], "invalid_media_signal", bad)
        self.bo.clear()
        self.bo.send({**signal(1, 1), "friend": 3})
        self.assertEqual(self.bo.last("error")["reason"], "invalid_media_signal")
        self.assertEqual(self.ann.count("media_signal"), 0)

    def test_a_try_and_reached_spend_the_pairs_budget(self) -> None:
        self.share(self.ann)
        for _ in range(MAX_SIGNALS_PER_PAIR):
            self.bo.send(signal(1, 1, "end"))
        self.ann.send(about("try", 1, 2, 3))
        self.bo.send(about("reached", 1, 1, 3))
        self.assertEqual(self.bo.count("media_signal"), 0)
        self.assertEqual(self.ann.count("media_signal"), MAX_SIGNALS_PER_PAIR)
        # Another pair's is its own.
        self.ann.send(about("try", 1, 3, 2))
        self.assertEqual(self.cy.count("media_signal"), 1)

    def test_each_of_a_members_streams_signals_apart(self) -> None:
        self.share(self.ann)
        self.share(self.ann, "mic")
        self.bo.send(signal(1, 1, kind="mic"))
        self.assertEqual(self.ann.last("media_signal")["kind"], "mic")
        self.share(self.bo)
        self.ann.send(signal(2, 2))
        self.assertEqual(self.bo.last("media_signal"), {**signal(2, 2), "from": 1})


class PeerSignalingTest(RoomsTestCase):
    """The handshake for the one connection two members share, whatever streams ride it."""

    def setUp(self) -> None:
        super().setUp()
        self.ann = self.create()
        self.bo = self.join()
        self.cy = self.join()

    def test_any_two_members_exchange_a_handshake_with_nothing_shared(self) -> None:
        self.bo.send(peer(1, "call"))
        self.assertEqual(self.ann.last("peer_signal"), {**peer(1, "call"), "from": 2})
        self.ann.send(peer(2))
        self.assertEqual(self.bo.last("peer_signal"), {**peer(2), "from": 1})
        self.bo.send(peer(1, "answer"))
        self.assertEqual(self.ann.last("peer_signal")["description"]["type"], "answer")
        self.bo.send(peer(1, "candidate"))
        self.assertEqual(self.ann.last("peer_signal")["candidate"], CANDIDATE)
        self.ann.send(peer(2, "bye"))
        self.assertEqual(self.bo.last("peer_signal"), {**peer(2, "bye"), "from": 1})
        self.assertEqual(self.cy.count("peer_signal"), 0)

    def test_a_signal_for_oneself_or_for_nobody_goes_nowhere(self) -> None:
        self.bo.send(peer(2))
        self.bo.send(peer(9))
        other = self.create()
        other.send(peer(1))
        for member in (self.ann, self.bo, self.cy, other):
            self.assertEqual(member.count("peer_signal") + member.count("error"), 0)

    def test_a_malformed_peer_signal_is_an_error(self) -> None:
        for bad in (
            {**peer(1), "description": {"type": "answer", "sdp": SDP}},
            {**peer(1, "call"), "session": 7},
            peer(1, "bye", 0),
            {**peer(1, "candidate"), "extra": 1},
            {**peer(1), "signal": "forward"},
            {"type": "peer_signal", "to": 1, "signal": "offer", "session": 7},
        ):
            self.bo.clear()
            self.bo.send(bad)
            self.assertEqual(self.bo.last("error")["reason"], "invalid_peer_signal")
        self.assertEqual(self.ann.count("peer_signal"), 0)

    def test_each_pair_has_a_budget_that_comes_back_and_a_departure_forgets(self) -> None:
        # A socket takes only so many messages a second, so the test's budget is a small one.
        most = self.rooms.peers._budget.most = 40
        self.assertGreater(peer_signal.MAX_SIGNALS_PER_PAIR, most)
        for _ in range(most + 5):
            self.bo.send(peer(1, "candidate"))
        self.assertEqual(self.ann.count("peer_signal"), most)
        # The budget is the pair's, whichever of the two sends, and no other pair's.
        self.ann.send(peer(2, "bye"))
        self.assertEqual(self.bo.count("peer_signal"), 0)
        self.cy.send(peer(1, "call"))
        self.assertEqual(self.ann.last("peer_signal")["from"], 3)
        self.clock.now_ms += peer_signal.SIGNAL_REFILL_MS * 2
        for _ in range(5):
            self.bo.send(peer(1, "candidate"))
        self.assertEqual(self.ann.count("peer_signal"), most + 3)
        self.assertEqual(self.rooms.peers.pair_count(), 2)
        self.bo.send({"type": "leave"})
        self.assertEqual(self.rooms.peers.pair_count(), 1)
        self.cy.send({"type": "leave"})
        self.ann.send({"type": "leave"})
        self.assertEqual(self.rooms.peers.pair_count(), 0)

    def test_a_signal_for_someone_whose_socket_dropped_is_not_sent(self) -> None:
        self.bo.drop()
        self.ann.send(peer(2))
        self.assertEqual(self.bo.count("peer_signal"), 0)
        self.assertEqual(self.ann.count("error"), 0)


class VisitorLimitsTest(unittest.TestCase):
    """What one visitor (everything from one address) may have, whatever sockets it uses."""

    def setUp(self) -> None:
        self.clock = Clock(1000)

    def serve(self, **policy: Any) -> Rooms:
        self.limits = Limits(self.clock, replace(UNLIMITED, **policy))
        self.rooms = Rooms(self.clock, [], 8, 8, self.limits)
        codes = iter(f"HYWT{digit}{digit}" for digit in "23456789")
        self.rooms.generate_code = lambda: next(codes)
        return self.rooms

    def create(self, visitor: bytes, name: str = "Ann") -> Member:
        return Member(self.rooms, visitor).send(
            {"type": "create", "v": protocol.VERSION, "name": name, "pub": PUB}
        )

    def join(self, visitor: bytes, room: str = "HYWT22", **extra: Any) -> Member:
        return Member(self.rooms, visitor).send(
            {"type": "join", "v": protocol.VERSION, "room": room, "name": "Bo", "pub": PUB, **extra}
        )

    def test_a_message_costs_its_bytes_and_every_byte_sent_on_because_of_it(self) -> None:
        self.serve(signaling=Allowance(100_000, 0))
        ann = self.create(b"ann")
        left = 100_000 - len(ann.socket.sent[0])
        left -= len(protocol.encode({"type": "create", "v": 1, "name": "Ann", "pub": PUB}))
        self.assertTrue(self.limits.has(SIGNALING, b"ann", left))
        self.assertFalse(self.limits.has(SIGNALING, b"ann", left + 1))
        # What others' joins make the server tell Ann is theirs to pay for.
        bo = self.join(b"bo")
        cy = self.join(b"cy")
        self.assertTrue(self.limits.has(SIGNALING, b"ann", left))
        # A password change is told to all three: the owner pays for each copy.
        for member in (ann, bo, cy):
            member.clear()
        change = {"type": "set_password", "auth": AUTH}
        ann.send(change)
        told = sum(len(member.socket.sent[0]) for member in (ann, bo, cy))
        left -= len(protocol.encode(change)) + told
        self.assertTrue(self.limits.has(SIGNALING, b"ann", left))
        self.assertFalse(self.limits.has(SIGNALING, b"ann", left + 1))
        # A key box passed to one member costs its sender both ways, and its reader nothing.
        before = sum(len(data) for data in bo.socket.sent)
        box = {"type": "key", "to": 2, "box": "b" * 1000}
        ann.send(box)
        left -= len(protocol.encode(box)) + sum(len(data) for data in bo.socket.sent) - before
        self.assertTrue(self.limits.has(SIGNALING, b"ann", left))
        self.assertFalse(self.limits.has(SIGNALING, b"ann", left + 1))

    def balance(self, visitor: bytes, kind: str = SIGNALING) -> int:
        """What is left of one of `visitor`'s allowances, signaling unless named, found by
        asking."""
        low, high = 0, 1 << 40
        while low < high:
            middle = (low + high + 1) // 2
            low, high = (
                (middle, high) if self.limits.has(kind, visitor, middle) else (low, middle - 1)
            )
        return low

    def test_owner_changes_count_with_the_renames(self) -> None:
        self.serve(renames=Allowance(2, 1 / 60))
        ann = self.create(b"ann")
        bo = self.join(b"bo")
        ann.send({"type": "rename", "name": "Ann2"})
        ann.send({"type": "set_owner", "to": 2})
        self.assertEqual(ann.last("room")["owner"], 2)
        bo.send({"type": "set_owner", "to": 1})
        # Ann's are used up, and the room stays hers.
        ann.clear()
        ann.send({"type": "set_owner", "to": 2})
        self.assertEqual(ann.socket.messages(), [{"type": "error", "reason": "owner_too_often"}])
        self.assertEqual(self.rooms.room("HYWT22").owner(), 1)
        self.clock.now_ms += 60_000
        ann.send({"type": "set_owner", "to": 2})
        self.assertEqual(ann.last("room")["owner"], 2)

    def test_kicks_count_with_the_renames(self) -> None:
        self.serve(renames=Allowance(2, 1 / 60))
        ann = self.create(b"ann")
        self.join(b"bo")
        self.join(b"cy")
        ann.send({"type": "rename", "name": "Ann2"})
        ann.send({"type": "kick", "to": 2})
        ann.clear()
        ann.send({"type": "kick", "to": 3})
        self.assertEqual(ann.socket.messages(), [{"type": "error", "reason": "kick_too_often"}])
        self.assertEqual(list(self.rooms.room("HYWT22").members), [1, 3])
        self.clock.now_ms += 60_000
        ann.send({"type": "kick", "to": 3})
        self.assertEqual(list(self.rooms.room("HYWT22").members), [1])

    def test_a_rename_costs_its_sender_every_copy_told(self) -> None:
        self.serve(signaling=Allowance(100_000, 0))
        ann = self.create(b"ann")
        bo = self.join(b"bo")
        cy = self.join(b"cy")
        before = {visitor: self.balance(visitor) for visitor in (b"ann", b"bo", b"cy")}
        for member in (ann, bo, cy):
            member.clear()
        rename = {"type": "rename", "name": "Bobby"}
        bo.send(rename)
        told = sum(len(data) for member in (ann, bo, cy) for data in member.socket.sent)
        self.assertEqual(told, 3 * len(protocol.encode(bo.last("member_renamed"))))
        self.assertEqual(self.balance(b"bo"), before[b"bo"] - len(protocol.encode(rename)) - told)
        # Those who were only told pay nothing for it.
        self.assertEqual(self.balance(b"ann"), before[b"ann"])
        self.assertEqual(self.balance(b"cy"), before[b"cy"])

    def test_a_mark_costs_its_bytes_and_every_copy(self) -> None:
        self.serve(marks=Allowance(100_000, 0), signaling=Allowance(100_000, 0))
        ann = self.create(b"ann")
        bo = self.join(b"bo")
        cy = self.join(b"cy")
        for member in (ann, bo, cy):
            member.clear()
        before = self.balance(b"ann")
        sent = mark()
        ann.send(sent)
        told = len(protocol.encode(bo.last("mark")))
        size = len(protocol.encode(sent))
        self.assertEqual(self.balance(b"ann", MARKS), 100_000 - size - 2 * told)
        # Counted in the signaling allowance too, and those only sent it pay nothing.
        self.assertEqual(self.balance(b"ann"), before - size - 2 * told)
        self.assertEqual(self.balance(b"bo", MARKS), 100_000)

    def test_a_visitor_past_its_marks_allowance_is_told_so_and_stays(self) -> None:
        sent = mark()
        passed = protocol.encode({"type": "mark", "from": 1, "box": BOX})
        cost = len(protocol.encode(sent)) + len(passed)
        self.serve(marks=Allowance(2 * cost, cost / 10))
        ann = self.create(b"ann")
        bo = self.join(b"bo")
        ann.send(sent).send(sent)
        for member in (ann, bo):
            member.clear()
        ann.send(sent)
        self.assertEqual(ann.socket.messages(), [{"type": "error", "reason": "marks_too_fast"}])
        self.assertEqual(ann.socket.closed, 0)
        self.assertEqual(bo.socket.sent, [])
        self.assertEqual(self.limits.stats()["refused_marks"], 1)

    def test_a_chat_costs_its_bytes_times_everyone_it_is_sent_to(self) -> None:
        self.serve(chat=Allowance(100_000, 0))
        ann = self.create(b"ann")
        self.join(b"bo")
        cy = self.join(b"cy")
        cy.drop()
        ann.send(chat())
        told = len(protocol.encode(ann.last("chat")))
        self.assertEqual(self.balance(b"ann", CHAT), 100_000 - 2 * told)
        # Those who were only sent it pay nothing for it.
        self.assertEqual(self.balance(b"bo", CHAT), 100_000)

    def test_a_visitor_past_its_chat_allowance_is_told_so_and_stays(self) -> None:
        cost = 2 * len(protocol.encode({"type": "chat", "from": 1, "box": BOX}))
        self.serve(chat=Allowance(2 * cost, cost / 10))
        ann = self.create(b"ann")
        bo = self.join(b"bo")
        ann.send(chat()).send(chat())
        for member in (ann, bo):
            member.clear()
        ann.send(chat())
        self.assertEqual(ann.socket.messages(), [{"type": "error", "reason": "chat_too_fast"}])
        self.assertEqual(ann.socket.closed, 0)
        self.assertEqual(bo.socket.sent, [])
        self.assertEqual(len(self.rooms.room("HYWT22").chat), 2)
        self.assertEqual(self.limits.stats()["refused_chat"], 1)
        # Someone else's allowance is their own, and hers comes back.
        bo.send(chat())
        self.assertEqual(ann.last("chat")["from"], 2)
        self.clock.now_ms += 10_000
        ann.send(chat())
        self.assertEqual(bo.last("chat")["from"], 1)

    def test_the_signaling_allowance_counts_a_chat_like_any_message(self) -> None:
        self.serve(signaling=Allowance(100_000, 0))
        ann = self.create(b"ann")
        bo = self.join(b"bo")
        before = self.balance(b"ann")
        for member in (ann, bo):
            member.clear()
        ann.send(chat())
        told = sum(len(data) for member in (ann, bo) for data in member.socket.sent)
        self.assertEqual(self.balance(b"ann"), before - len(protocol.encode(chat())) - told)

    def test_a_visitor_changes_names_only_so_often_and_is_told_when_it_is_too_often(self) -> None:
        self.serve(renames=Allowance(2, 1 / 60))
        ann = self.create(b"ann")
        bo = self.join(b"bo")
        twin = self.join(b"ann")
        ann.send({"type": "rename", "name": "Ann2"})
        # The name it has costs nothing, and nor does one that cannot be a name.
        ann.send({"type": "rename", "name": "Ann2"})
        ann.send({"type": "rename", "name": " Ann"})
        twin.send({"type": "rename", "name": "Twin"})
        self.assertEqual(bo.count("member_renamed"), 2)
        for member in (ann, bo, twin):
            member.clear()
        # Past the allowance, on any of its sockets: told why, kept in the room, nobody else told.
        for member, name in ((ann, "Ann3"), (twin, "Twin2")):
            member.send({"type": "rename", "name": name})
            self.assertEqual(
                member.socket.messages(), [{"type": "error", "reason": "too_many_renames"}]
            )
            self.assertEqual(member.socket.closed, 0)
        self.assertEqual(bo.socket.sent, [])
        names = [member.name for member in self.rooms.room("HYWT22").members.values()]
        self.assertEqual(names, ["Ann2", "Bo", "Twin"])
        self.assertEqual(self.limits.stats()["refused_renames"], 2)
        # Someone else's allowance is their own, and hers comes back.
        bo.send({"type": "rename", "name": "Bobby"})
        self.assertEqual(ann.last("member_renamed")["name"], "Bobby")
        self.clock.now_ms += 60_000
        ann.send({"type": "rename", "name": "Ann3"})
        self.assertEqual(
            bo.last("member_renamed"), {"type": "member_renamed", "id": 1, "name": "Ann3"}
        )
        self.assertFalse(self.limits.has(RENAMES, b"ann"))

    def test_a_visitor_that_floods_a_room_is_cut_off_on_every_socket_it_has(self) -> None:
        self.serve(signaling=Allowance(20_000, 0))
        ann = self.create(b"ann")
        bo = self.join(b"bo")
        twin = self.join(b"ann")
        box = {"type": "key", "to": bo.id, "box": "b" * 4000}
        for _ in range(10):
            ann.send(box)
        self.assertEqual(ann.socket.sent_close_code, rooms.CLOSE_INVALID)
        self.assertEqual(
            ann.last("error"),
            {"type": "error", "reason": "rate", "fatal": True, "boot": self.rooms.boot},
        )
        self.assertLess(bo.count("key"), 3)
        # Its other socket draws on the same allowance, and so does a new one; Bo's does not.
        twin.send(box)
        self.assertEqual(twin.socket.sent_close_code, rooms.CLOSE_INVALID)
        self.limits.use(SIGNALING, b"ann", 20_000)
        self.assertEqual(self.join(b"ann").last("error")["reason"], "rate")
        bo.send({"type": "key", "to": 1, "box": "b" * 4000})
        self.assertEqual(bo.socket.closed, 0)
        self.assertEqual(self.limits.stats()["refused_signaling"], 3)

    def test_a_visitor_creates_only_so_many_rooms_in_a_while(self) -> None:
        self.serve(new_rooms=Allowance(2, 1 / 60))
        self.assertEqual(self.create(b"ann").last("welcome")["room"], "HYWT22")
        self.assertEqual(self.create(b"ann").last("welcome")["room"], "HYWT33")
        refused = self.create(b"ann")
        self.assertEqual(
            refused.last("error"),
            {"type": "error", "reason": "slow_down", "fatal": True, "boot": self.rooms.boot},
        )
        self.assertEqual(refused.socket.sent_close_code, rooms.CLOSE_REFUSED)
        self.assertEqual(self.create(b"bo").last("welcome")["room"], "HYWT44")
        self.clock.now_ms += 60_000
        self.assertEqual(self.create(b"ann").last("welcome")["room"], "HYWT55")

    def test_a_visitor_holds_only_so_many_rooms_at_once(self) -> None:
        self.serve(rooms=2)
        first = self.create(b"ann")
        self.create(b"ann")
        self.assertEqual(self.create(b"ann").last("error")["reason"], "slow_down")
        self.assertEqual(self.create(b"bo").last("welcome")["room"], "HYWT44")
        # Someone else's visit does not make the room theirs, and a room that ended is free.
        self.join(b"bo", "HYWT22")
        self.assertEqual(self.create(b"ann").last("error")["reason"], "slow_down")
        first.send({"type": "leave"})
        self.assertEqual(self.create(b"ann").last("error")["reason"], "slow_down")
        self.rooms.room("HYWT33").members.clear()  # type: ignore[union-attr]
        self.rooms._rooms.pop("HYWT33")
        self.assertEqual(self.create(b"ann").last("welcome")["room"], "HYWT55")
        self.assertEqual(self.limits.stats()["refused_new_rooms"], 3)
        # A room she left empty, which waits for its people to come back, holds nothing of hers.
        ann = self.rooms.room("HYWT55").members[1]  # type: ignore[union-attr]
        self.rooms.receive(ann.connection_id, protocol.encode({"type": "leave"}))
        self.assertIsNotNone(self.rooms.room("HYWT55"))
        self.assertEqual(self.create(b"ann").last("welcome")["room"], "HYWT66")

    def test_guessing_rooms_or_passwords_runs_out_of_failed_joins(self) -> None:
        self.serve(failed_joins=Allowance(3, 1 / 10))
        ann = self.create(b"ann")
        ann.send({"type": "set_password", "auth": AUTH})
        # Being asked for the password is not a failure, and nor is getting it right.
        for _ in range(5):
            self.assertEqual(self.join(b"bo").last("error")["reason"], "password_required")
            self.assertIn("id", self.join(b"bo", auth=AUTH).last("welcome"))
        self.assertTrue(self.limits.has(FAILED_JOINS, b"bo", 3))
        self.assertEqual(self.join(b"bo", "HYWT99").last("error")["reason"], "room_not_found")
        self.assertEqual(self.join(b"bo", auth=WRONG).last("error")["reason"], "wrong_password")
        resume = "r" * protocol.RESUME_TOKEN_LENGTH
        self.assertEqual(self.join(b"bo", resume=resume).last("error")["reason"], "resume_expired")
        # Now nothing tells this visitor whether a room exists or a password is right.
        for attempt in ({}, {"auth": AUTH}, {"room": "HYWT99"}):
            self.assertEqual(self.join(b"bo", **attempt).last("error")["reason"], "slow_down")
        self.assertIn("id", self.join(b"cy", auth=AUTH).last("welcome"))
        self.clock.now_ms += 10_000
        self.assertIn("id", self.join(b"bo", auth=AUTH).last("welcome"))

    def test_a_visitor_out_of_relay_is_sent_no_ticket_to_watch_but_may_still_share(self) -> None:
        self.serve(relay=Allowance(1000, 0))
        ann = self.create(b"ann")
        bo = self.join(b"bo")
        ticket = {"type": "media_ticket", "sharer": ann.id, "kind": "screen"}
        ann.send({**ticket, "role": "share"})
        socket = FakeSocket()
        self.rooms.media.accept(socket, b"ann")
        socket.inbox.append(ann.last("media_ticket")["ticket"].encode("ascii"))
        self.rooms.media.process()
        self.limits.relay_sent(b"bo", 1000)
        bo.send({**ticket, "role": "watch"})
        self.assertEqual(bo.last("media_ticket")["reason"], "capacity")
        self.assertNotIn("ticket", bo.last("media_ticket"))
        bo.send({"type": "media_ticket", "sharer": bo.id, "kind": "mic", "role": "share"})
        self.assertIn("ticket", bo.last("media_ticket"))
        cy = self.join(b"cy")
        cy.send({**ticket, "role": "watch"})
        self.assertIn("ticket", cy.last("media_ticket"))

    def test_the_server_holds_a_socket_for_every_place_and_a_few_more(self) -> None:
        self.serve()
        self.assertEqual(self.rooms.max_sockets, 8 * 8 + rooms.SPARE_SOCKETS)
        self.rooms.max_sockets = 2
        self.create(b"ann")
        self.assertFalse(self.rooms.full())
        waiting = Member(self.rooms, b"bo")
        self.assertTrue(self.rooms.full())
        self.rooms.refuse(waiting.connection, "server_full")
        self.assertEqual(waiting.last("error")["reason"], "server_full")
        self.assertFalse(self.rooms.full())


WALL = 1_800_000_000


class TicketsTestCase(unittest.TestCase):
    """A server with a folder for its rooms, which `restart` starts anew on the same folder."""

    def setUp(self) -> None:
        kept = tempfile.TemporaryDirectory()
        self.addCleanup(kept.cleanup)
        self.folder = Path(kept.name)
        self.wall = float(WALL)
        self.max_rooms = 8
        self.policy = UNLIMITED
        self.codes = iter(f"HYWT{digit}{digit}" for digit in "23456789")
        self.restart()

    def restart(self) -> None:
        """As after a crash: the old server says nothing and writes nothing more."""
        self.clock = Clock()
        self.limits = Limits(self.clock, self.policy)
        self.store = Store(self.folder)
        self.rooms = Rooms(
            self.clock,
            [],
            self.max_rooms,
            16,
            self.limits,
            store=self.store,
            wall=lambda: self.wall,
        )
        self.rooms.generate_code = lambda: next(self.codes)

    def create(self, name: str = "Ann", key: str = PUB, visitor: bytes = b"ann") -> Member:
        return Member(self.rooms, visitor).send(
            {"type": "create", "v": protocol.VERSION, "name": name, "pub": key}
        )

    def join(
        self, name: str = "Bo", key: str = pub("B"), visitor: bytes = b"bo", **extra: Any
    ) -> Member:
        return Member(self.rooms, visitor).send(
            {"type": "join", "v": protocol.VERSION, "room": "HYWT22", "name": name, "pub": key}
            | extra
        )

    def three(self) -> tuple[Member, Member, Member]:
        """Ann, who owns the room, Bo, and Cy, each with a key and an address of their own."""
        return self.create(), self.join(), self.join("Cy", pub("C"), b"cy")

    def token(self, member: Member) -> str:
        """The last ticket `member` was given."""
        return [told["ticket"] for told in member.socket.messages() if "ticket" in told][-1]

    def read(self, member: Member) -> Ticket:
        ticket = self.rooms.signer.read(self.token(member))
        assert ticket is not None
        return ticket

    def back(self, member: Member, key: str, token: str = "", **extra: Any) -> Member:
        """`member`'s page comes back with its last ticket, or with `token`."""
        return self.join(key=key, ticket=token or self.token(member), **extra)

    def reason(self, member: Member) -> str:
        self.assertEqual(member.count("welcome"), 0)
        return str(member.last("error")["reason"])

    def on_disk(self) -> dict[str, int]:
        """Each room's label and count, as a server starting now would find them."""
        return {
            path.name: int(path.read_bytes())
            for path in self.folder.iterdir()
            if path.name != "secret"
        }

    def later(self, ms: int, *present: Member) -> None:
        """Time passes, with `present` keeping their sockets alive."""
        while ms > 0:
            step = min(ms, 1000)
            self.clock.now_ms += step
            ms -= step
            for member in present:
                member.send({"type": "ping"})
            self.rooms.tick()


class TicketsTest(TicketsTestCase):
    """The tickets members are given, and the change count that outdates them."""

    def test_a_welcome_has_the_servers_id_and_a_ticket(self) -> None:
        ann = self.create()
        bo = self.join()
        welcome = bo.last("welcome")
        self.assertEqual(welcome["boot"], self.rooms.boot)
        ticket = self.read(bo)
        self.assertEqual(ticket, Ticket("HYWT22", ticket.label, 1, 2, 0, pub("B"), ""))
        self.assertEqual(self.on_disk(), {ticket.label: 1})
        self.assertEqual(self.read(ann), replace(ticket, member=1, key=PUB))
        before = self.rooms.boot
        self.restart()
        self.assertNotEqual(self.rooms.boot, before)

    def test_every_fatal_error_has_the_servers_id(self) -> None:
        ann, bo, _cy = self.three()
        ann.send({"type": "kick", "to": 2})
        for member in (bo, self.join(v=99)):
            self.assertEqual(member.last("error")["boot"], self.rooms.boot)
        ann.send({"type": "nonsense"})
        self.assertNotIn("boot", ann.last("error"))

    def test_without_a_folder_there_are_no_tickets(self) -> None:
        service = Rooms(self.clock, [])
        ann = Member(service).send(
            {"type": "create", "v": protocol.VERSION, "name": "Ann", "pub": PUB}
        )
        self.assertEqual(ann.last("welcome")["boot"], service.boot)
        self.assertNotIn("ticket", ann.last("welcome"))
        ann.send({"type": "set_password", "auth": AUTH})
        self.assertEqual(ann.count("ticket"), 0)

    def test_a_resume_brings_the_ticket_that_was_missed(self) -> None:
        ann, bo, cy = self.three()
        bo.drop()
        cy.send({"type": "leave"})
        ann.send({"type": "set_owner", "to": 1})
        back = self.join(resume=bo.last("welcome")["resume"])
        self.assertTrue(back.last("welcome")["resumed"])
        self.assertEqual(self.read(back).count, 2)
        self.assertEqual(self.read(ann).count, 2)

    def test_each_change_raises_the_count_and_everyone_present_has_a_new_ticket(self) -> None:
        ann, bo, cy = self.three()
        dee = self.join("Dee", pub("D"), b"dee")
        label = self.read(ann).label
        count = 1
        for change, present in (
            (lambda: ann.send({"type": "set_password", "auth": AUTH}), (ann, bo, cy, dee)),
            (lambda: ann.send({"type": "set_password", "auth": WRONG}), (ann, bo, cy, dee)),
            (lambda: ann.send({"type": "set_password", "auth": None}), (ann, bo, cy, dee)),
            (lambda: ann.send({"type": "set_owner", "to": 2}), (ann, bo, cy, dee)),
            (lambda: bo.send({"type": "kick", "to": 4}), (ann, bo, cy)),
            (lambda: cy.send({"type": "leave"}), (ann, bo)),
        ):
            for member in present:
                member.clear()
            change()
            count += 1
            self.assertEqual(self.on_disk(), {label: count})
            for member in present:
                self.assertEqual(member.count("ticket"), 1)
                self.assertEqual(self.read(member).count, count)
        self.assertEqual(self.read(ann).chosen, 2)
        # Kicked, Dee was told why, and given nothing new.
        self.assertEqual(dee.socket.messages()[-1]["reason"], "kicked")

    def test_a_held_member_that_goes_for_good_raises_the_count(self) -> None:
        ann, bo, _cy = self.three()
        bo.drop()
        self.assertEqual(ann.count("ticket"), 0)
        self.later(protocol.RESUME_GRACE_MS, ann, _cy)
        self.assertEqual(self.read(ann).count, 2)

    def test_the_count_is_on_the_disk_before_anyone_is_told(self) -> None:
        ann, bo, cy = self.three()
        label = self.read(ann).label
        told: list[tuple[str, int]] = []
        for member in (ann, bo, cy):
            put = member.socket.put_packet

            def spy(data: bytes, put: Any = put) -> bool:
                told.append((protocol.decode(data)["type"], self.on_disk()[label]))
                return put(data)

            member.socket.put_packet = spy  # type: ignore[method-assign]
        ann.send({"type": "set_password", "auth": AUTH})
        ann.send({"type": "set_owner", "to": 2})
        bo.send({"type": "kick", "to": 3})
        ann.send({"type": "leave"})
        kinds = ("room", "ticket")
        self.assertEqual(
            told,
            [(kind, count) for count in (2, 3) for kind in kinds for _ in range(3)]
            + [("error", 4), ("member_left", 4), ("member_left", 4), ("ticket", 4), ("ticket", 4)]
            + [("member_left", 5), ("ticket", 5)],
        )

    def test_a_sharers_leave_is_on_the_disk_before_anything_shows_it(self) -> None:
        def reload(member: Member) -> None:
            self.join("Cy", pub("C"), b"cy", replaces=member.last("welcome")["resume"])

        for go in (
            lambda member: member.send({"type": "leave"}),
            lambda member: member.drop(1001),
            reload,
        ):
            self.codes = iter(["HYWT22"])
            self.restart()
            ann, _bo, cy = self.three()
            label = self.read(ann).label
            cy.send({"type": "media_ticket", "sharer": cy.id, "kind": "screen", "role": "share"})
            source = FakeSocket()
            source.inbox.append(cy.last("media_ticket")["ticket"].encode("ascii"))
            self.rooms.media.accept(source)
            self.rooms.media.process()
            self.assertEqual(ann.last("stream")["on"], True)
            seen: list[tuple[str, int]] = []
            put, close = ann.socket.put_packet, cy.socket.close

            def told(data: bytes, put: Any = put, seen: Any = seen, label: str = label) -> bool:
                seen.append((protocol.decode(data)["type"], self.on_disk()[label]))
                return put(data)

            def closed(
                code: int = 1000, close: Any = close, seen: Any = seen, label: str = label
            ) -> None:
                seen.append(("close", self.on_disk()[label]))
                close(code)

            ann.socket.put_packet = told  # type: ignore[method-assign]
            cy.socket.close = closed  # type: ignore[method-assign]
            go(cy)
            self.assertIn(("stream", 2), seen)
            self.assertEqual({count for _kind, count in seen}, {2})

    def test_a_password_that_changes_nothing_outdates_nothing(self) -> None:
        ann, bo, _cy = self.three()
        ann.send({"type": "set_password", "auth": None})
        self.assertEqual(ann.last("room")["locked"], False)
        self.assertEqual(bo.count("ticket"), 0)
        ann.send({"type": "set_password", "auth": AUTH})
        ann.send({"type": "set_password", "auth": AUTH})
        self.assertEqual(bo.count("ticket"), 1)
        self.assertEqual(bo.count("room"), 3)
        self.assertEqual(self.read(bo).count, 2)

    def test_an_emptied_room_has_no_entry_and_a_new_label_once_someone_is_back(self) -> None:
        self.later(protocol.RECOVERY_MS)
        ann = self.create()
        ann.send({"type": "set_password", "auth": AUTH})
        before = self.read(ann)
        ann.send({"type": "leave"})
        self.assertEqual(self.on_disk(), {})
        bo = self.join(auth=AUTH)
        ticket = self.read(bo)
        self.assertNotEqual(ticket.label, before.label)
        self.assertNotIn(ticket.check, ("", before.check))
        self.assertEqual(self.on_disk(), {ticket.label: 1})

    def test_a_reload_alone_outdates_the_ticket_from_before_it(self) -> None:
        self.later(protocol.RECOVERY_MS)
        ann = self.create()
        again = self.join("Ann", replaces=ann.last("welcome")["resume"])
        self.assertNotEqual(self.read(again).label, self.read(ann).label)
        self.assertEqual(list(self.on_disk()), [self.read(again).label])

    def test_an_ended_room_leaves_nothing_on_the_disk(self) -> None:
        self.max_rooms = 1
        self.restart()
        self.create().send({"type": "leave"})
        self.assertEqual(len(self.on_disk()), 1)
        other = self.create("Bo")
        self.assertEqual(list(self.on_disk()), [self.read(other).label])


class DiskAllowanceTest(TicketsTestCase):
    """Nobody can make the server write to its disk without end."""

    def setUp(self) -> None:
        super().setUp()
        self.policy = replace(UNLIMITED, disk=Allowance(5, 1))
        self.restart()
        self.later(protocol.RECOVERY_MS)
        self.changes = 0
        for name in ("_put", "_sync_folder"):
            real = getattr(Store, name)

            def counted(*told: Any, real: Any = real) -> None:
                self.changes += 1
                real(*told)

            patched = mock.patch.object(Store, name, counted)
            patched.start()
            self.addCleanup(patched.stop)

    def test_a_password_loop_stops_writing_and_no_old_ticket_is_left(self) -> None:
        ann = self.create()
        bo = self.join()
        for turn in range(50):
            ann.send({"type": "set_password", "auth": WRONG if turn % 2 else AUTH})
        # Every change was made all the same: the page has changed its keys already.
        self.assertEqual(bo.count("room"), 50)
        self.assertEqual(self.on_disk(), {})
        # Two for each write, and the deletion.
        self.assertEqual(self.changes, 2 * 5 + 1)
        self.assertEqual(bo.count("ticket"), 4)
        # With some allowance back, so are the entry and the tickets.
        self.later(rooms.SAVE_RETRY_MS, ann, bo)
        self.assertEqual(self.read(bo).count, 51)
        self.assertEqual(self.on_disk(), {self.read(bo).label: 51})
        self.assertEqual(self.read(ann).count, 51)

    def test_a_join_and_leave_loop_stops_writing(self) -> None:
        ann = self.create()
        for _ in range(50):
            self.join().send({"type": "leave"})
        self.assertEqual(self.on_disk(), {})
        self.assertEqual(self.changes, 2 + 2 * 5 + 1)
        # Someone with an allowance of their own writes at once.
        self.join("Cy", pub("C"), b"cy").send({"type": "leave"})
        self.assertEqual(self.on_disk(), {self.read(ann).label: 52})

    def test_a_loop_through_an_empty_room_stops_writing(self) -> None:
        self.create().send({"type": "leave"})
        before = self.changes
        for _ in range(50):
            self.join().send({"type": "leave"})
        self.assertEqual(self.on_disk(), {})
        self.assertEqual(self.changes - before, 3 * 5)
        self.assertNotIn("ticket", self.join().last("welcome"))

    def test_someone_out_of_allowance_keeps_no_room_off_the_disk(self) -> None:
        ann = self.create()
        for second in range(4 * rooms.SAVE_RETRY_MS // 1000):
            # Whatever bo's allowance gets back is spent at once, and bo never stops.
            self.limits.use(DISK, b"bo", 5)
            if second % 2:
                self.join().send({"type": "leave"})
            self.later(1000, ann)
        self.assertGreaterEqual(ann.count("ticket"), 3)
        self.limits.use(DISK, b"bo", 5)
        self.join().send({"type": "leave"})
        for _ in range(rooms.SAVE_RETRY_MS // 1000):
            self.limits.use(DISK, b"bo", 5)
            self.later(1000, ann)
        self.assertEqual(self.on_disk(), {self.read(ann).label: self.read(ann).count})
        # The server pays for no more than one try in that time.
        self.assertLessEqual(self.changes, 2 + 3 * 6)
        self.assertEqual(self.read(ann).count, self.rooms.room("HYWT22").count)

    def test_a_tick_counts_a_removal_against_the_one_who_dropped(self) -> None:
        ann = self.create()
        self.join().drop()
        self.later(protocol.RESUME_GRACE_MS, ann)
        self.assertTrue(self.limits.has(DISK, b"ann", 5))
        self.assertFalse(self.limits.has(DISK, b"bo", 5))


KEYS = (PUB, pub("B"), pub("C"))


class RestoreTest(TicketsTestCase):
    """Members bring their room back after a restart."""

    def test_any_order_of_return_gives_the_same_room(self) -> None:
        for order in itertools.permutations(range(3)):
            self.codes = iter(["HYWT22"])
            self.restart()
            members = self.three()
            members[0].send({"type": "set_password", "auth": AUTH})
            members[0].send({"type": "set_owner", "to": 2})
            label = self.read(members[0]).label
            self.restart()
            back: dict[int, Member] = {}
            for turn, who in enumerate(order):
                back[who] = self.back(members[who], KEYS[who])
                welcome = back[who].last("welcome")
                self.assertEqual((welcome["id"], welcome["restored"]), (who + 1, True))
                self.assertEqual((welcome["room"], welcome["locked"]), ("HYWT22", True))
                self.assertFalse(welcome["resumed"])
                self.assertEqual(welcome["recovery"], protocol.RECOVERY_MS)
                self.assertEqual(len(welcome["members"]), turn + 1)
            room = self.rooms.room("HYWT22")
            self.assertEqual((room.owner(), room.chosen, room.label), (2, 2, label))
            self.assertEqual(self.rooms.stats()["rooms"], 1)
            # Nothing was outdated, and everyone else hears of a return as of a reload.
            self.assertEqual(self.on_disk()[label], 3)
            first = back[order[0]]
            self.assertEqual(
                [m["back"] for m in first.socket.messages_of("member_joined")], [True] * 2
            )
            # The password is the one it was.
            self.assertEqual(self.reason(self.join(key=pub("D"))), "password_required")
            self.assertEqual(self.reason(self.join(key=pub("D"), auth=WRONG)), "wrong_password")
            self.assertEqual(self.join(key=pub("D"), auth=AUTH).count("welcome"), 1)

    def test_a_ticket_got_on_a_resume_brings_the_room_back(self) -> None:
        ann, bo, cy = self.three()
        bo.drop()
        cy.send({"type": "leave"})
        again = self.join(resume=bo.last("welcome")["resume"])
        self.restart()
        self.assertEqual(self.reason(self.back(bo, pub("B"))), "not_back_yet")
        self.assertEqual(self.back(again, pub("B")).id, 2)
        self.assertEqual(self.back(ann, PUB).last("welcome")["owner"], 1)

    def test_a_newcomers_number_is_after_everyones(self) -> None:
        for wall, number in ((WALL + 0.9, WALL), (0.0, 4)):
            self.codes = iter(["HYWT22"])
            self.wall = float(WALL)
            self.restart()
            ann, _bo, cy = self.three()
            ann.send({"type": "set_password", "auth": AUTH})
            self.restart()
            self.wall = wall
            self.back(ann, PUB)
            self.back(cy, pub("C"))
            self.assertEqual(self.reason(self.join("Dee", pub("D"))), "password_required")
            dee = self.join("Dee", pub("D"), auth=AUTH)
            self.assertEqual(dee.id, number)
            self.assertEqual(dee.last("welcome")["owner"], 1)

    def test_a_ticket_that_is_not_right_opens_nothing(self) -> None:
        ann, bo, _cy = self.three()
        token, ticket = self.token(bo), self.read(bo)
        self.restart()
        other = self.rooms.signer.sign(replace(ticket, count=2))
        cases = [
            (self.back(bo, pub("B"), token[:-5] + "AAAAA"), "bad_ticket"),
            (
                self.back(bo, pub("B"), other.partition(".")[0] + "." + token.partition(".")[2]),
                "bad_ticket",
            ),
            (self.back(bo, pub("B"), "é \n"), "bad_ticket"),
            (self.back(bo, pub("B"), room="HYWT33"), "bad_ticket"),
            (self.back(bo, pub("B"), other), "not_back_yet"),
            (self.back(bo, pub("B"), "x" * 1025), "invalid_join"),
            (self.join(ticket=""), "invalid_join"),
            (self.join(ticket=5), "invalid_join"),
            (self.back(bo, pub("B"), resume="x" * 22), "invalid_join"),
        ]
        for member, reason in cases:
            self.assertEqual(self.reason(member), reason)
        self.assertEqual(self.rooms.stats()["rooms"], 0)
        # Nobody else brings it back, and a code alone says that it may yet come.
        self.assertEqual(self.reason(self.join()), "not_back_yet")
        self.later(protocol.RECOVERY_MS - 1)
        self.assertEqual(self.reason(self.join()), "not_back_yet")
        self.clock.now_ms += 1
        self.assertEqual(self.reason(self.back(ann, PUB)), "room_not_found")
        self.assertEqual(self.reason(self.join()), "room_not_found")

    def test_a_ticket_for_a_closed_room_or_another_secret_opens_nothing(self) -> None:
        self.later(protocol.RECOVERY_MS)
        ann = self.create()
        ann.send({"type": "leave"})
        other = self.create("Bo")
        self.restart()
        self.assertEqual(self.reason(self.back(ann, PUB)), "not_back_yet")
        for path in self.folder.iterdir():
            path.unlink()
        self.restart()
        self.assertEqual(self.reason(self.back(other, PUB, room="HYWT33")), "bad_ticket")

    def test_without_a_folder_no_ticket_is_taken(self) -> None:
        ann = self.create()
        self.restart()
        self.rooms = Rooms(self.clock, [])
        self.assertEqual(self.reason(self.back(ann, PUB)), "bad_ticket")
        self.assertEqual(self.reason(self.join()), "room_not_found")

    def test_a_ticket_from_before_a_change_is_refused_and_the_new_one_works(self) -> None:
        for change in (
            {"type": "kick", "to": 3},
            {"type": "set_password", "auth": AUTH},
            {"type": "set_owner", "to": 2},
            {"type": "leave"},
        ):
            self.codes = iter(["HYWT22"])
            self.restart()
            ann, bo, cy = self.three()
            old = self.token(bo)
            (cy if change["type"] == "leave" else ann).send(change)
            self.restart()
            self.assertEqual(self.reason(self.back(bo, pub("B"), old)), "not_back_yet", change)
            self.assertEqual(self.back(bo, pub("B")).id, 2, change)
            # Once it is back, the old one is no better than none.
            self.assertFalse(self.back(ann, PUB).last("welcome")["resumed"])
        for auth in (WRONG, None):
            self.codes = iter(["HYWT22"])
            self.restart()
            ann, bo, _cy = self.three()
            ann.send({"type": "set_password", "auth": AUTH})
            old = self.token(bo)
            ann.send({"type": "set_password", "auth": auth})
            self.restart()
            self.assertEqual(self.reason(self.back(bo, pub("B"), old, auth=AUTH)), "not_back_yet")
            self.assertEqual(self.back(bo, pub("B")).last("welcome")["locked"], auth is not None)

    def test_someone_kicked_before_the_restart_is_out_until_they_join(self) -> None:
        ann, bo, _cy = self.three()
        ann.send({"type": "set_password", "auth": AUTH})
        ann.send({"type": "kick", "to": 2})
        self.restart()
        self.assertEqual(self.reason(self.back(bo, pub("B"), auth=AUTH)), "not_back_yet")
        self.back(ann, PUB)
        self.assertEqual(self.reason(self.back(bo, pub("B"))), "password_required")
        again = self.back(bo, pub("B"), auth=AUTH)
        self.assertEqual((again.id, again.last("welcome")["restored"]), (WALL, False))

    def test_the_same_ticket_takes_its_own_place_again_while_it_is_held(self) -> None:
        ann, bo, _cy = self.three()
        token = self.token(bo)
        self.restart()
        first = self.back(ann, PUB)
        lost = self.back(bo, pub("B"))
        first.send({"type": "set_password", "auth": AUTH})
        first.clear()
        again = self.back(bo, pub("B"), token)
        self.assertEqual((again.id, again.last("welcome")["restored"]), (2, True))
        self.assertEqual(lost.socket.sent_close_code, rooms.CLOSE_REPLACED)
        self.assertEqual(sorted(self.rooms.room("HYWT22").members), [1, 2])
        self.assertEqual(first.socket.messages(), [])
        # And while its socket is lost.
        again.drop()
        self.assertEqual(self.back(bo, pub("B"), token).id, 2)
        self.assertEqual(first.last("member_away")["away"], False)
        # From another page it is worth nothing while the place is held.
        self.assertEqual(self.reason(self.back(bo, pub("E"), token)), "password_required")

    def test_a_place_that_went_is_spent(self) -> None:
        ann, bo, cy = self.three()
        old = self.token(bo), self.token(cy)
        self.restart()
        first = self.back(ann, PUB)
        first.send({"type": "set_password", "auth": AUTH})
        given = self.back(bo, pub("B"), auth=AUTH)
        gone = self.back(cy, pub("C"), auth=AUTH)
        new = self.token(given), self.token(gone)
        given.send({"type": "leave"})
        first.send({"type": "kick", "to": 3})
        for token, key in zip((*old, *new), (pub("B"), pub("C")) * 2, strict=True):
            self.assertEqual(self.reason(self.join(key=key, ticket=token)), "password_required")

    def test_a_number_given_in_this_start_cannot_be_brought_back(self) -> None:
        ann, _bo, _cy = self.three()
        self.restart()
        first = self.back(ann, PUB)
        dee = self.join("Dee", pub("D"))
        token = self.token(dee)
        first.send({"type": "set_password", "auth": AUTH})
        first.send({"type": "kick", "to": dee.id})
        self.assertEqual(self.reason(self.back(dee, pub("D"), token)), "password_required")

    def test_a_reload_before_the_restart_outdates_the_ticket_from_before_it(self) -> None:
        self.later(protocol.RECOVERY_MS)
        ann = self.create()
        again = self.join("Ann", replaces=ann.last("welcome")["resume"])
        self.restart()
        self.assertEqual(self.reason(self.back(ann, PUB)), "not_back_yet")
        self.assertEqual(self.back(again, pub("B")).id, 2)

    def test_a_connection_lost_to_a_server_that_ran_on_uses_no_ticket(self) -> None:
        self.later(protocol.RECOVERY_MS)
        ann, bo, _cy = self.three()
        ann.send({"type": "set_password", "auth": AUTH})
        bo.drop()
        self.assertEqual(self.reason(self.back(bo, pub("B"))), "password_required")
        back = self.join(resume=bo.last("welcome")["resume"])
        welcome = back.last("welcome")
        self.assertEqual(
            (welcome["resumed"], welcome["restored"], welcome["recovery"]), (True, False, 0)
        )

    def test_someone_who_has_the_code_first_keeps_it(self) -> None:
        ann, _bo, _cy = self.three()
        self.restart()
        self.codes = iter(["HYWT22"])
        new = self.create("Eve", pub("E"))
        joined = self.back(ann, PUB)
        self.assertEqual((joined.id, joined.last("welcome")["restored"]), (2, False))
        self.assertEqual(new.last("member_joined")["member"]["id"], 2)

    def test_a_full_server_makes_space_with_an_empty_room_or_says_so(self) -> None:
        self.max_rooms = 1
        self.restart()
        ann = self.create()
        label = self.read(ann).label
        self.restart()
        self.codes = iter(["HYWT33"])
        other = self.create("Eve", pub("E"))
        self.assertEqual(self.reason(self.back(ann, PUB)), "server_full")
        other.send({"type": "leave"})
        self.assertEqual(self.back(ann, PUB).id, 1)
        self.assertEqual(list(self.on_disk()), [label])

    def test_a_restored_room_ended_to_make_space_stays_ended(self) -> None:
        self.max_rooms = 1
        self.restart()
        ann, bo, _cy = self.three()
        self.restart()
        self.back(ann, PUB).send({"type": "leave"})
        eve = self.create("Eve", pub("E"))
        eve.send({"type": "leave"})
        self.assertEqual(self.reason(self.back(bo, pub("B"))), "not_back_yet")
        self.assertEqual(self.rooms.room("HYWT22"), None)

    def test_a_second_restart_during_recovery_works_the_same(self) -> None:
        ann, bo, cy = self.three()
        self.restart()
        back = self.back(ann, PUB)
        self.restart()
        self.assertEqual(self.back(bo, pub("B")).id, 2)
        self.assertEqual(self.back(back, PUB).last("welcome")["owner"], 1)
        self.assertEqual(self.back(cy, pub("C")).id, 3)

    def test_a_newcomer_never_gets_the_number_of_a_chosen_owner_still_away(self) -> None:
        ann, _bo, cy = self.three()
        ann.send({"type": "set_owner", "to": 3})
        self.wall = 0.0
        self.restart()
        first = self.back(ann, PUB)
        new = self.join("Eve", pub("E"), b"eve")
        self.assertEqual(new.id, 4)
        self.assertEqual(new.last("welcome")["owner"], 1)
        self.assertEqual(self.back(cy, pub("C")).id, 3)
        self.assertEqual(first.last("room")["owner"], 3)


class RestorePasswordTest(TicketsTestCase):
    """What the ticket says of the password, and what the room says now."""

    def test_an_unused_ticket_does_not_stand_for_a_newer_password(self) -> None:
        ann, bo, cy = self.three()
        self.restart()
        first = self.back(ann, PUB)
        first.send({"type": "set_password", "auth": AUTH})
        self.assertEqual(self.reason(self.back(bo, pub("B"))), "password_required")
        self.assertEqual(self.reason(self.back(bo, pub("B"), auth=WRONG)), "wrong_password")
        back = self.back(bo, pub("B"), auth=AUTH)
        self.assertEqual((back.id, back.last("welcome")["restored"]), (2, True))
        first.send({"type": "set_password", "auth": None})
        self.assertEqual(self.back(cy, pub("C")).id, 3)

    def test_an_unused_ticket_outlasts_the_other_changes(self) -> None:
        ann, bo, cy = self.three()
        dee = self.join("Dee", pub("D"), b"dee")
        ann.send({"type": "set_password", "auth": AUTH})
        label = self.read(ann).label
        self.restart()
        first, second = self.back(ann, PUB), self.back(bo, pub("B"))
        # The password the room has already, which the server knows only by its check.
        first.send({"type": "set_password", "auth": AUTH})
        self.assertEqual(self.on_disk(), {label: 2})
        self.assertEqual(first.count("ticket"), 0)
        self.assertEqual(self.back(cy, pub("C")).id, 3)
        second.send({"type": "leave"})
        first.send({"type": "kick", "to": 3})
        self.assertEqual(self.on_disk(), {label: 4})
        self.assertEqual(self.back(dee, pub("D")).id, 4)

    def test_removing_a_password_where_there_is_none_outdates_nothing(self) -> None:
        ann, bo, _cy = self.three()
        label = self.read(ann).label
        self.restart()
        self.back(ann, PUB).send({"type": "set_password", "auth": None})
        self.assertEqual(self.on_disk(), {label: 1})
        self.assertEqual(self.back(bo, pub("B")).id, 2)

    def test_a_reloaded_page_needs_the_password_and_spends_the_old_place(self) -> None:
        ann, bo, _cy = self.three()
        ann.send({"type": "set_password", "auth": AUTH})
        self.restart()
        self.assertEqual(self.reason(self.back(bo, pub("E"))), "password_required")
        self.assertIsNone(self.rooms.room("HYWT22"))
        again = self.back(bo, pub("E"), auth=AUTH)
        welcome = again.last("welcome")
        self.assertEqual((again.id, welcome["restored"], welcome["locked"]), (WALL, False, True))
        self.assertEqual(self.reason(self.back(bo, pub("B"))), "password_required")
        self.assertEqual(self.back(ann, PUB).last("welcome")["owner"], 1)

    def test_a_reloaded_page_enters_an_open_room_under_a_new_number(self) -> None:
        ann, bo, _cy = self.three()
        self.restart()
        self.assertEqual(self.back(bo, pub("E")).id, WALL)
        self.assertEqual(self.back(bo, pub("B")).id, WALL + 1)
        self.assertEqual(self.back(ann, PUB).id, 1)

    def test_wrong_passwords_count_before_the_room_is_back_and_after(self) -> None:
        ann, bo, _cy = self.three()
        ann.send({"type": "set_password", "auth": AUTH})
        self.restart()
        for _ in range(protocol.MAX_WRONG_PASSWORDS):
            self.assertEqual(self.reason(self.back(bo, pub("E"), auth=WRONG)), "wrong_password")
        self.assertEqual(self.reason(self.back(bo, pub("E"), auth=AUTH)), "try_later")
        # Who needs no password is not held up.
        first = self.back(ann, PUB)
        self.assertEqual(self.reason(self.back(bo, pub("E"), auth=AUTH)), "try_later")
        self.assertEqual(self.reason(self.join("Dee", pub("D"), auth=AUTH)), "try_later")
        self.later(protocol.WRONG_PASSWORD_WINDOW_MS, first)
        self.assertEqual(self.back(bo, pub("E"), auth=AUTH).count("welcome"), 1)

    def test_a_restored_password_outlasts_the_rooms_entry(self) -> None:
        ann = self.create()
        ann.send({"type": "set_password", "auth": AUTH})
        self.restart()
        back = self.back(ann, PUB)
        self.later(protocol.RECOVERY_MS, back)
        back.send({"type": "leave"})
        self.assertEqual(self.reason(self.join(auth=WRONG)), "wrong_password")
        again = self.join(auth=AUTH)
        self.assertTrue(again.last("welcome")["locked"])
        self.restart()
        self.assertTrue(self.back(again, pub("B")).last("welcome")["locked"])
        self.assertEqual(self.reason(self.join("Dee", pub("D"), auth=WRONG)), "wrong_password")
        self.assertEqual(self.join("Dee", pub("D"), auth=AUTH).count("welcome"), 1)


class RestoreLimitsTest(TicketsTestCase):
    """A full room behind one address gets back in, and guessing is still held back."""

    def setUp(self) -> None:
        super().setUp()
        self.policy = Policy()
        self.restart()

    def spend(self, visitor: bytes, left: int = 0) -> None:
        while self.limits.has(FAILED_JOINS, visitor, left + 1):
            self.limits.use(FAILED_JOINS, visitor, 1)

    def test_a_full_room_behind_one_address_comes_back(self) -> None:
        keys = [pub(letter) for letter in "ABCDEFGHIJKLMNOP"]
        members = [self.create(key=keys[0], visitor=b"home")]
        members += [self.join(key=key, visitor=b"home") for key in keys[1:]]
        members[0].send({"type": "set_password", "auth": AUTH})
        self.restart()
        # Nobody's ticket is used before everyone tried twice to resume, and once by ticket
        # while the server is full.
        for member, key in zip(members, keys, strict=True):
            token = member.last("welcome")["resume"]
            for _ in range(2):
                refused = self.join(key=key, visitor=b"home", resume=token)
                self.assertEqual(self.reason(refused), "resume_expired")
        for number, (member, key) in enumerate(zip(members, keys, strict=True), 1):
            self.assertEqual(self.back(member, key, visitor=b"home").id, number)
        self.assertTrue(self.limits.has(FAILED_JOINS, b"home", 20))
        # A refused resume tells nothing of a room that is back.
        refused = self.join(key=pub("Q"), visitor=b"home", resume="x" * 22)
        self.assertEqual(self.reason(refused), "resume_expired")
        self.assertTrue(self.limits.has(FAILED_JOINS, b"home", 20))

    def test_a_refused_resume_counts_again_after_the_recovery_time(self) -> None:
        self.later(protocol.RECOVERY_MS)
        self.assertEqual(self.reason(self.join(resume="x" * 22)), "resume_expired")
        self.assertFalse(self.limits.has(FAILED_JOINS, b"bo", 20))

    def test_a_page_may_ask_which_start_this_is_at_no_cost(self) -> None:
        # signaling.js's `greeting`: a join of version 0, from a page away past the grace.
        self.later(protocol.RECOVERY_MS)
        for spent in (False, True):
            if spent:
                self.spend(b"bo")
            asked = Member(self.rooms, b"bo").send({"type": "join", "v": 0})
            self.assertEqual(self.reason(asked), "protocol_version")
            self.assertEqual(asked.last("error")["boot"], self.rooms.boot)
            self.assertEqual(self.limits.has(FAILED_JOINS, b"bo", 20), not spent)

    def test_forged_tickets_are_failed_joins(self) -> None:
        ann = self.create()
        self.restart()
        for _ in range(20):
            self.assertEqual(self.reason(self.back(ann, PUB, "forged")), "bad_ticket")
        self.assertEqual(self.reason(self.back(ann, PUB, "forged")), "slow_down")
        # A good one still works, from the same address.
        self.assertEqual(self.back(ann, PUB).id, 1)

    def test_codes_cannot_be_guessed_during_the_recovery_time(self) -> None:
        for _ in range(20):
            self.assertEqual(self.reason(self.join()), "not_back_yet")
        self.assertEqual(self.reason(self.join()), "slow_down")

    def test_a_genuine_ticket_with_no_room_open_is_no_failed_join(self) -> None:
        ann, bo, _cy = self.three()
        old = self.token(bo)
        ann.send({"type": "set_owner", "to": 2})
        self.restart()
        self.spend(b"bo")
        for _ in range(3):
            self.assertEqual(self.reason(self.back(bo, pub("B"), old)), "not_back_yet")
        self.later(protocol.RECOVERY_MS)
        self.spend(b"bo")
        self.assertEqual(self.reason(self.back(bo, pub("B"), old)), "room_not_found")

    def test_a_ticket_join_that_needs_a_password_is_held_to_the_failed_joins(self) -> None:
        ann, bo, cy = self.three()
        old = self.token(cy)
        ann.send({"type": "set_password", "auth": AUTH})
        self.restart()
        self.spend(b"bo", 1)
        self.assertEqual(self.reason(self.back(bo, pub("E"), auth=WRONG)), "wrong_password")
        self.assertEqual(self.reason(self.back(bo, pub("E"), auth=AUTH)), "slow_down")
        self.back(ann, PUB)
        self.assertEqual(self.reason(self.back(bo, pub("E"), auth=AUTH)), "slow_down")
        self.assertEqual(
            self.reason(self.back(cy, pub("C"), old, auth=AUTH, visitor=b"bo")), "slow_down"
        )
        self.assertEqual(self.back(bo, pub("B")).id, 2)

    def test_a_restored_room_is_never_refused_for_its_visitors_rooms(self) -> None:
        self.policy = replace(UNLIMITED, rooms=1, new_rooms=Allowance(1, 0))
        self.restart()
        ann, _bo, _cy = self.three()
        self.restart()
        other = self.create("Ann", pub("E"))
        self.assertEqual(other.count("welcome"), 1)
        self.assertEqual(self.back(ann, PUB, visitor=b"ann").id, 1)
        # And then it counts as one of theirs.
        other.send({"type": "leave"})
        self.assertEqual(self.reason(self.create("Ann", pub("E"))), "slow_down")


class RecoveryEndTest(TicketsTestCase):
    """The server's stop, the end of the recovery time, and the rooms nobody is in."""

    def test_a_stop_says_so_and_outdates_nothing(self) -> None:
        ann, bo, _cy = self.three()
        ann.send({"type": "set_owner", "to": 2})
        before = self.on_disk()
        for member in (ann, bo):
            member.clear()
        self.rooms.stopping()
        self.assertEqual(ann.socket.messages(), [{"type": "stopping"}])
        # What is still on its way changes nothing, nor do the sockets closing one by one.
        ann.send({"type": "leave"})
        bo.send({"type": "set_password", "auth": AUTH})
        bo.send({"type": "kick", "to": 1})
        for member in (ann, bo, _cy):
            member.drop(1001)
        self.clock.now_ms += protocol.RECOVERY_MS
        self.rooms.tick()
        self.rooms.stop()
        self.assertEqual(self.on_disk(), before)
        self.assertEqual(bo.socket.messages(), [{"type": "stopping"}])
        self.restart()
        self.assertEqual(self.rooms.store.counts, before)

    def test_a_stop_reaches_people_whose_socket_fails_without_a_change(self) -> None:
        ann, bo, _cy = self.three()
        bo.socket.accept_sends = False
        self.rooms.stopping()
        self.assertEqual(ann.count("member_away"), 0)
        self.assertEqual(ann.count("stopping"), 1)

    def test_the_end_of_the_recovery_time_outdates_every_ticket_from_before(self) -> None:
        ann, bo, cy = self.three()
        ann.send({"type": "set_password", "auth": AUTH})
        ann.send({"type": "set_owner", "to": 3})
        label = self.read(ann).label
        self.restart()
        first, second = self.back(ann, PUB), self.back(bo, pub("B"))
        new = self.create("Eve", pub("E"))
        self.later(protocol.RECOVERY_MS - 1, first, second, new)
        self.assertEqual(first.count("ticket"), 0)
        self.later(1, first, second, new)
        self.assertEqual(self.on_disk(), {label: 4, self.read(new).label: 1})
        # Cy, whom the owner chose, did not come back.
        self.assertEqual((self.read(first).count, self.read(first).chosen), (4, 0))
        self.assertEqual(self.read(second).count, 4)
        self.assertEqual(new.count("ticket"), 0)
        self.assertEqual(self.reason(self.back(cy, pub("C"))), "password_required")
        # Once.
        self.later(protocol.RECOVERY_MS, first, second, new)
        self.assertEqual(self.on_disk()[label], 4)
        self.restart()
        for member, key in ((ann, PUB), (bo, pub("B")), (cy, pub("C"))):
            self.assertEqual(self.reason(self.back(member, key)), "not_back_yet")
        self.assertEqual(self.back(second, pub("B")).id, 2)
        self.assertEqual(self.back(first, PUB).last("welcome")["owner"], 1)

    def test_a_chosen_owner_who_is_back_stays_the_owner(self) -> None:
        ann, bo, _cy = self.three()
        ann.send({"type": "set_owner", "to": 2})
        self.restart()
        first, second = self.back(ann, PUB), self.back(bo, pub("B"))
        self.later(protocol.RECOVERY_MS, first, second)
        self.assertEqual(self.read(first).chosen, 2)

    def test_entries_nobody_came_back_for_go_with_nobody_connected(self) -> None:
        ann = self.create()
        self.restart()
        self.assertTrue(self.rooms.needs_ticking())
        self.later(protocol.RECOVERY_MS - 1)
        self.assertEqual(len(self.on_disk()), 1)
        self.later(1)
        self.assertEqual(self.on_disk(), {})
        self.assertFalse(self.rooms.needs_ticking())
        self.restart()
        self.assertEqual(self.reason(self.back(ann, PUB)), "bad_ticket")

    def test_a_room_emptied_during_recovery_waits_for_the_others(self) -> None:
        for auth, outcome in ((None, ""), (AUTH, "password_required")):
            self.codes = iter(["HYWT22"])
            self.restart()
            ann, bo, _cy = self.three()
            self.restart()
            first = self.back(ann, PUB)
            if auth:
                first.send({"type": "set_password", "auth": auth})
            first.send({"type": "leave"})
            self.later(40_000)
            if outcome:
                self.assertEqual(self.reason(self.back(bo, pub("B"))), outcome)
            back = self.back(bo, pub("B"), **({"auth": auth} if auth else {}))
            self.assertEqual((back.id, back.last("welcome")["restored"]), (2, True))

    def test_a_room_emptied_as_the_recovery_time_ends_still_waits_its_while(self) -> None:
        ann = self.create()
        ann.send({"type": "set_password", "auth": AUTH})
        label = self.read(ann).label
        self.restart()
        first = self.back(ann, PUB)
        self.later(protocol.RECOVERY_MS - 2000, first)
        first.send({"type": "leave"})
        self.later(5000)
        self.assertEqual(self.reason(self.join()), "password_required")
        again = self.join(auth=AUTH)
        self.assertEqual(self.read(again).label, label)
        self.assertEqual(self.on_disk(), {label: self.read(again).count})
        again.send({"type": "leave"})
        self.assertEqual(self.on_disk(), {})

    def test_a_room_emptied_as_the_recovery_time_ends_goes_when_nobody_comes(self) -> None:
        ann = self.create()
        self.restart()
        first = self.back(ann, PUB)
        self.later(protocol.RECOVERY_MS - 2000, first)
        first.send({"type": "leave"})
        self.later(protocol.EMPTY_ROOM_MS - 1)
        self.assertEqual(len(self.on_disk()), 1)
        self.later(1)
        self.assertEqual(self.on_disk(), {})
        self.assertIsNone(self.rooms.room("HYWT22"))

    def test_a_room_emptied_between_the_end_and_its_step_has_no_entry(self) -> None:
        ann = self.create()
        self.restart()
        first = self.back(ann, PUB)
        self.later(protocol.RECOVERY_MS - 1, first)
        self.clock.now_ms += 1
        first.send({"type": "leave"})
        self.assertEqual(self.on_disk(), {})
        self.rooms.tick()
        self.assertEqual(self.on_disk(), {})

    def test_a_restored_room_never_loses_its_password_with_its_label(self) -> None:
        ann = self.create()
        ann.send({"type": "set_password", "auth": AUTH})
        self.restart()
        first = self.back(ann, PUB)
        room = self.rooms.room("HYWT22")
        # Nobody has typed the password since, so the server has only its check.
        self.assertIsNone(room.auth_digest)
        self.rooms._retire(room)
        self.rooms._label(room, b"ann")
        self.assertEqual(self.reason(self.join()), "password_required")
        self.assertEqual(self.join(auth=AUTH).count("welcome"), 1)
        self.assertGreater(self.on_disk()[self.read(first).label], 2)

    def test_the_server_says_while_rooms_may_still_come_back(self) -> None:
        self.assertEqual(self.rooms.stats()["recovering"], 0)
        self.create()
        self.assertEqual(self.rooms.stats()["recovering"], 0)
        self.restart()
        self.later(protocol.RECOVERY_MS - 1)
        self.assertEqual(self.rooms.stats()["recovering"], 1)
        self.later(1)
        self.assertEqual(self.rooms.stats()["recovering"], 0)
        # With no room to wait for, it waits for none.
        self.restart()
        self.assertEqual(self.rooms.stats()["recovering"], 0)

    def test_the_rooms_that_would_come_back_are_counted(self) -> None:
        self.assertEqual(self.rooms.stats()["recoverable"], 0)
        ann = self.create()
        self.create("Eve", pub("E")).send({"type": "leave"})
        self.assertEqual((self.rooms.stats()["rooms"], self.rooms.stats()["recoverable"]), (2, 1))
        ann.drop()
        self.assertEqual(self.rooms.stats()["recoverable"], 1)


class FailedWriteTest(TicketsTestCase):
    """A disk that takes no writes."""

    def setUp(self) -> None:
        super().setUp()
        self.later(protocol.RECOVERY_MS)

    def failing(self, *names: str) -> Any:
        """Makes each `os` function in `names` fail until the returned function is called."""

        def fail(*_told: Any, **_named: Any) -> Any:
            raise OSError(28, "No space left on device")

        patches = [mock.patch.object(tickets.os, name, fail) for name in names]
        for patch in patches:
            patch.start()

        def mend() -> None:
            while patches:
                patches.pop().stop()

        self.addCleanup(mend)
        return mend

    def test_a_kick_that_cannot_be_written_takes_the_rooms_entry(self) -> None:
        ann, bo, cy = self.three()
        ann.send({"type": "set_password", "auth": AUTH})
        label = self.read(ann).label
        mend = self.failing("replace")
        with self.assertLogs("hywt", "WARNING") as log:
            ann.send({"type": "kick", "to": 2})
            self.assertEqual(self.on_disk(), {})
            self.assertEqual(ann.count("ticket"), 1)
            self.assertEqual(self.rooms.stats()["recoverable"], 0)
            self.assertNotIn("ticket", self.join("Dee", pub("D"), auth=AUTH).last("welcome"))
            self.later(3 * rooms.SAVE_RETRY_MS, ann, cy)
        # Said once, however often it is tried.
        self.assertEqual(len(log.records), 1)
        mend()
        self.later(rooms.SAVE_RETRY_MS, ann, cy)
        self.assertGreater(self.on_disk()[label], 2)
        self.assertEqual(self.read(cy).count, self.on_disk()[label])
        self.restart()
        self.assertEqual(self.reason(self.back(bo, pub("B"))), "not_back_yet")
        self.assertEqual(self.back(cy, pub("C")).id, 3)

    def test_with_the_entry_gone_a_kicked_members_ticket_is_worthless(self) -> None:
        ann, bo, _cy = self.three()
        mend = self.failing("replace")
        with self.assertLogs("hywt", "WARNING"):
            ann.send({"type": "kick", "to": 2})
        mend()
        self.restart()
        self.assertEqual(self.reason(self.back(bo, pub("B"))), "bad_ticket")
        self.assertEqual(self.rooms.stats()["rooms"], 0)

    def test_an_entry_that_cannot_be_deleted_is_tried_until_it_is(self) -> None:
        ann = self.create()
        mend = self.failing("unlink")
        with self.assertLogs("hywt", "WARNING"):
            ann.send({"type": "leave"})
            self.later(protocol.EMPTY_ROOM_MS)
        self.assertEqual(self.rooms.stats()["rooms"], 0)
        self.assertTrue(self.rooms.needs_ticking())
        mend()
        self.later(rooms.SAVE_RETRY_MS)
        self.assertEqual(self.on_disk(), {})
        self.assertFalse(self.rooms.needs_ticking())

    def test_without_a_folder_nothing_is_tried_again(self) -> None:
        self.rooms = Rooms(self.clock, [])
        self.rooms.generate_code = lambda: "HYWT22"
        ann = self.create()
        with mock.patch.object(Store, "write") as write, mock.patch.object(Store, "drop") as drop:
            ann.send({"type": "set_password", "auth": AUTH})
            ann.send({"type": "leave"})
            self.later(2 * protocol.EMPTY_ROOM_MS)
        write.assert_not_called()
        drop.assert_not_called()
        self.assertFalse(self.rooms.needs_ticking())


if __name__ == "__main__":
    unittest.main()
