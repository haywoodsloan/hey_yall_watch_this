"""The tickets that bring a room back after a restart."""

from __future__ import annotations

import base64
import hashlib
import json
import string
import unittest
from dataclasses import replace

from hywt import protocol
from hywt.tickets import Signer, Ticket, new_label

AUTH = "verifier" * 5 + "abc"
DIGEST = hashlib.sha256(AUTH.encode("ascii")).digest()
BASE64URL = string.ascii_letters + string.digits + "-_"


def made(signer: Signer) -> Ticket:
    label = "0123456789abcdef" * 2
    return Ticket("HYWT22", label, 7, 3, 2, "p" * 87, signer.check(label, DIGEST))


class SignerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.signer = Signer(b"s" * 32)
        self.ticket = made(self.signer)
        self.token = self.signer.sign(self.ticket)

    def test_a_ticket_reads_back_as_it_was_signed(self) -> None:
        self.assertEqual(self.signer.read(self.token), self.ticket)
        self.assertEqual(Signer(b"s" * 32).read(self.token), self.ticket)
        bare = replace(self.ticket, chosen=0, check="")
        self.assertEqual(self.signer.read(self.signer.sign(bare)), bare)

    def test_the_longest_ticket_fits_a_join(self) -> None:
        most = protocol.MAX_MEMBER_ID
        longest = replace(
            self.ticket,
            room="W" * protocol.MAX_ROOM_CODE_LENGTH,
            count=10**18,
            member=most,
            chosen=most,
        )
        self.assertLessEqual(len(self.signer.sign(longest)), 1024)

    def test_another_secret_refuses_it(self) -> None:
        self.assertIsNone(Signer(b"t" * 32).read(self.token))

    def test_any_changed_field_is_refused(self) -> None:
        signature = self.token.partition(".")[2]
        for change in (
            {"room": "HYWT23"},
            {"label": "f" * 32},
            {"count": 8},
            {"member": 1},
            {"chosen": 3},
            {"key": "q" * 87},
            {"check": ""},
        ):
            body = self.signer.sign(replace(self.ticket, **change)).partition(".")[0]
            self.assertIsNone(self.signer.read(f"{body}.{signature}"), change)

    def test_any_replaced_character_is_refused(self) -> None:
        for at, old in enumerate(self.token):
            for new in BASE64URL + ".= \n\0é":
                if new != old:
                    changed = self.token[:at] + new + self.token[at + 1 :]
                    self.assertIsNone(self.signer.read(changed), (at, new))

    def test_another_spelling_of_the_same_bytes_is_refused(self) -> None:
        body, _, signature = self.token.partition(".")
        # 32 bytes leave two bits of the last character unused, so three others decode alike.
        raw = base64.urlsafe_b64decode(signature + "=")
        alike = [
            signature[:-1] + char
            for char in BASE64URL
            if base64.urlsafe_b64decode(signature[:-1] + char + "=") == raw
        ]
        self.assertEqual(len(alike), 4)
        for spelling in alike:
            if spelling != signature:
                self.assertIsNone(self.signer.read(f"{body}.{spelling}"))
        for token in (
            self.token + "=",
            f"{body}=.{signature}",
            f"{body}\n.{signature}",
            f" {self.token}",
            f"{self.token}.",
        ):
            self.assertIsNone(self.signer.read(token), token)

    def test_what_is_no_ticket_is_refused(self) -> None:
        for token in ("", ".", "a", "a.b", "é.é", "\ud800.\ud800", "." * 1024):
            self.assertIsNone(self.signer.read(token), ascii(token))

    def test_a_signed_ticket_of_another_make_is_refused(self) -> None:
        fields = ["HYWT22", "0" * 32, 7, 3, 2, "p" * 87, ""]
        for other in (fields[:-1], [*fields, 1], {}, 5, ["HYWT22", "0" * 32, "7", *fields[3:]]):
            text = base64.urlsafe_b64encode(json.dumps(other).encode()).decode().rstrip("=")
            self.assertIsNone(self.signer.read(f"{text}.{self.signer._signature(text)}"), other)

    def test_a_password_check_depends_on_the_secret_the_label_and_the_password(self) -> None:
        label = self.ticket.label
        checks = {
            self.signer.check(label, DIGEST),
            Signer(b"t" * 32).check(label, DIGEST),
            self.signer.check("f" * 32, DIGEST),
            self.signer.check(label, hashlib.sha256(b"another").digest()),
        }
        self.assertEqual(len(checks), 4)
        self.assertEqual(self.signer.check(label, DIGEST), self.ticket.check)

    def test_a_ticket_holds_neither_the_verifier_nor_its_digest(self) -> None:
        body = self.token.partition(".")[0]
        payload = base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))
        encoded = base64.urlsafe_b64encode(DIGEST).rstrip(b"=")
        for secret in (AUTH.encode(), DIGEST, encoded, DIGEST.hex().encode()):
            self.assertNotIn(secret, payload)
            self.assertNotIn(secret, self.token.encode())

    def test_a_password_check_is_no_signature(self) -> None:
        # Without the two prefixes, a check could be made to sign a ticket.
        body = self.token.partition(".")[0].encode("ascii")
        self.assertNotIn(self.signer.check("", body), self.token)
        self.assertNotIn(self.signer.check(body.decode(), b""), self.token)

    def test_labels_are_random(self) -> None:
        labels = {new_label() for _ in range(100)}
        self.assertEqual(len(labels), 100)
        for label in labels:
            self.assertRegex(label, r"^[0-9a-f]{32}$")
