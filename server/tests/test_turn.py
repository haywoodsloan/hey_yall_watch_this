"""Passes for the TURN server: what coturn's `use-auth-secret` checks."""

from __future__ import annotations

import base64
import hashlib
import hmac
import unittest

from hywt.turn import PASS_SECONDS, Turn

SECRET = "0123456789abcdef0123456789abcdef"


class TurnTest(unittest.TestCase):
    def test_a_pass_is_an_expiry_and_its_hmac_under_the_shared_secret(self) -> None:
        turn = Turn(["turn:relay.example:3478?transport=udp"], SECRET, now=lambda: 1_800_000_000.9)
        entry = turn.entry()
        self.assertEqual(entry["urls"], ["turn:relay.example:3478?transport=udp"])
        expiry, _colon, tag = entry["username"].partition(":")
        self.assertEqual(int(expiry), 1_800_000_000 + PASS_SECONDS)
        self.assertRegex(tag, r"^[0-9a-f]{12}$")
        # The password coturn works out for that name: base64(HMAC-SHA1(secret, name)).
        expected = hmac.new(SECRET.encode(), entry["username"].encode(), hashlib.sha1).digest()
        self.assertEqual(base64.b64decode(entry["credential"]), expected)

    def test_every_pass_is_its_own(self) -> None:
        turn = Turn(["turn:relay.example"], SECRET, now=lambda: 1_800_000_000.0)
        names = {turn.entry()["username"] for _ in range(50)}
        self.assertEqual(len(names), 50)

    def test_a_pass_holds_nothing_but_its_expiry_and_a_random_tag(self) -> None:
        entry = Turn(["turn:relay.example"], SECRET).entry()
        self.assertEqual(set(entry), {"urls", "username", "credential"})
        self.assertNotIn(SECRET, repr(entry))


if __name__ == "__main__":
    unittest.main()
