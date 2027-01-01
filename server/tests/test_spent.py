"""What the machine's firewall says of who has had their allowance of relayed data."""

from __future__ import annotations

import os
import tempfile
import time
import unittest
from pathlib import Path

from hywt import spent
from hywt.spent import Spent
from hywt.visitors import Visitors, mark

from .support import Clock

SEED = 12345
ANN = "203.0.113.9"
BO = "203.0.113.10"


class MarkTest(unittest.TestCase):
    def test_it_is_the_hash_the_firewall_makes(self) -> None:
        # Read off a Linux 6.18 kernel's `jhash ip daddr mod 4294967295 seed 12345`.
        self.assertEqual(mark(bytes([127, 0, 0, 2]), SEED), bytes.fromhex("9fe2fd7d"))
        self.assertEqual(mark(bytes([127, 0, 0, 3]), SEED), bytes.fromhex("22aef841"))


class SpentTest(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        (self.folder / "seed").write_text(f"{SEED}\n", "ascii")
        self.clock = Clock(1000)
        self.spent = Spent(self.folder, self.clock)
        visitors = Visitors(0, self.spent.seed)
        self.ann, self.bo = visitors.of((ANN, 1)), visitors.of((BO, 1))

    def say(self, *addresses: str) -> None:
        """Writes the list as the machine does and lets the server look again."""
        marks = [mark(bytes(map(int, each.split("."))), SEED).hex() for each in addresses]
        (self.folder / "spent").write_text("".join(f"{each}\n" for each in marks), "ascii")
        self.clock.now_ms += spent.LOOK_MS

    def test_a_visitor_on_the_machines_list_has_had_it_all_and_the_others_have_not(self) -> None:
        self.say(ANN)
        self.assertIs(self.spent.over(self.ann), True)
        self.assertIs(self.spent.over(self.bo), False)
        # Its three days end, and it is off the list.
        self.say()
        self.assertIs(self.spent.over(self.ann), False)

    def test_the_list_is_read_once_in_a_while_and_not_for_every_packet(self) -> None:
        self.say()
        self.assertIs(self.spent.over(self.ann), False)
        self.say(ANN)
        self.clock.now_ms -= 1
        self.assertIs(self.spent.over(self.ann), False)
        self.clock.now_ms += 1
        self.assertIs(self.spent.over(self.ann), True)

    def test_a_machine_that_says_nothing_or_stopped_saying_it_has_no_word(self) -> None:
        self.assertIsNone(self.spent.over(self.ann))
        self.say(ANN)
        old = time.time() - spent.STALE_SECONDS - 1
        os.utime(self.folder / "spent", (old, old))
        self.assertIsNone(self.spent.over(self.ann))

    def test_a_list_that_makes_no_sense_is_no_word(self) -> None:
        (self.folder / "spent").write_bytes(b"\xff not a mark\n")
        self.assertIsNone(self.spent.over(self.ann))

    def test_it_has_no_word_on_an_address_the_firewall_does_not_count(self) -> None:
        self.say(ANN)
        visitors = Visitors(0, SEED)
        self.assertIsNone(self.spent.over(visitors.of(("2001:db8::1", 1))))
        self.assertIsNone(self.spent.over(visitors.of(None)))

    def test_without_the_firewalls_seed_there_is_none(self) -> None:
        for text in ("", "seed", "-4", "4294967296"):
            (self.folder / "seed").write_text(text, "ascii")
            self.assertIsNone(Spent(self.folder, self.clock).seed, text)
        (self.folder / "seed").unlink()
        self.assertIsNone(Spent(self.folder, self.clock).seed)


if __name__ == "__main__":
    unittest.main()
