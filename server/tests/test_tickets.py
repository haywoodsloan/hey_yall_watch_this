"""The tickets that bring a room back after a restart."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import stat
import string
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from typing import Any
from unittest import mock

from hywt import protocol, tickets
from hywt.config import from_environment
from hywt.tickets import Signer, Store, Ticket, new_label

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


class StoreCase(unittest.TestCase):
    def setUp(self) -> None:
        kept = tempfile.TemporaryDirectory()
        self.addCleanup(kept.cleanup)
        self.folder = Path(kept.name) / "rooms"
        self.label, self.other = new_label(), new_label()

    def on_disk(self) -> dict[str, bytes]:
        return {path.name: path.read_bytes() for path in self.folder.iterdir()}

    def failing(self, name: str, *only: str) -> Any:
        """Makes `os.<name>` fail, or only for paths ending in one of `only`."""
        real = getattr(os, name)

        def fail(path: Any, *args: Any, **named: Any) -> Any:
            if not only or str(path).endswith(only):
                raise OSError(28, f"No space left on device: {path}")
            return real(path, *args, **named)

        return mock.patch.object(tickets.os, name, fail)


class StoreTest(StoreCase):
    def test_the_folder_holds_the_secret_labels_and_counts_and_nothing_else(self) -> None:
        store = Store(self.folder)
        self.assertEqual(store.counts, {})
        self.assertEqual(list(self.on_disk()), ["secret"])
        self.assertEqual(len(self.on_disk()["secret"]), 32)
        self.assertTrue(store.write(self.label, 1))
        self.assertTrue(store.write(self.label, 2))
        self.assertTrue(store.write(self.other, 5))
        secret = self.on_disk()["secret"]
        self.assertEqual(self.on_disk(), {"secret": secret, self.label: b"2", self.other: b"5"})
        self.assertTrue(store.drop(self.label))
        self.assertTrue(store.drop(self.label))
        self.assertEqual(self.on_disk(), {"secret": secret, self.other: b"5"})

    def test_a_restart_with_open_rooms_keeps_the_secret_and_the_counts(self) -> None:
        # Every byte a secret may hold, line ends and all, comes back as it was.
        for secret in (bytes(range(32)), b"\r\n" * 16, b"\x1a" * 32):
            with mock.patch.object(tickets.secrets, "token_bytes", return_value=secret):
                first = Store(self.folder)
            first.write(self.label, 3)
            token = first.signer.sign(made(first.signer))
            second = Store(self.folder)
            self.assertEqual(self.on_disk()["secret"], secret)
            self.assertIsNotNone(second.signer.read(token))
            self.assertEqual(second.counts, {self.label: 3})
            second.drop(self.label)

    def test_the_counts_are_those_at_the_start(self) -> None:
        Store(self.folder).write(self.label, 3)
        store = Store(self.folder)
        store.write(self.label, 4)
        store.write(self.other, 1)
        self.assertEqual(store.counts, {self.label: 3})

    def test_a_restart_with_no_open_room_makes_a_new_secret(self) -> None:
        store = Store(self.folder)
        store.write(self.label, 1)
        store.drop(self.label)
        token = store.signer.sign(made(store.signer))
        before = self.on_disk()["secret"]
        self.assertIsNone(Store(self.folder).signer.read(token))
        self.assertNotEqual(self.on_disk()["secret"], before)

    def test_entries_without_a_usable_secret_are_worthless(self) -> None:
        for damage in (Path.unlink, lambda path: path.write_bytes(b"short")):
            store = Store(self.folder)
            store.write(self.label, 1)
            token = store.signer.sign(made(store.signer))
            damage(self.folder / "secret")
            store = Store(self.folder)
            self.assertEqual(store.counts, {})
            self.assertIsNone(store.signer.read(token))
            self.assertEqual(list(self.on_disk()), ["secret"])

    def test_what_a_cut_off_write_left_goes_and_other_files_stay(self) -> None:
        Store(self.folder).write(self.label, 1)
        for name, data in (
            (self.other, b""),
            (new_label(), b"-1"),
            (new_label(), b"9" * 5000),
            (new_label(), b"\xff"),
            (new_label() + ".tmp", b"2"),
            ("secret.tmp", b"x"),
            ("notes.txt", b"mine"),
        ):
            (self.folder / name).write_bytes(data)
        self.assertEqual(Store(self.folder).counts, {self.label: 1})
        self.assertEqual(set(self.on_disk()), {"secret", self.label, "notes.txt"})

    def test_a_count_is_on_the_disk_before_it_takes_its_place(self) -> None:
        store = Store(self.folder)
        done: list[str] = []
        fsync, replace_ = os.fsync, os.replace
        with (
            mock.patch.object(tickets.os, "fsync", lambda fd: (done.append("fsync"), fsync(fd))[1]),
            mock.patch.object(
                tickets.os, "replace", lambda a, b: (done.append("replace"), replace_(a, b))[1]
            ),
        ):
            store.write(self.label, 1)
            # Windows has no way to sync a folder.
            folder = [] if os.name == "nt" else ["fsync"]
            self.assertEqual(done, ["fsync", "replace", *folder])
            done.clear()
            store.drop(self.label)
            self.assertEqual(done, folder)


class StoreFailureTest(StoreCase):
    def test_a_count_that_cannot_be_written_takes_the_entry_with_it(self) -> None:
        for name in ("fsync", "replace", "open"):
            store = Store(self.folder)
            self.assertTrue(store.write(self.label, 1))
            with self.assertLogs("hywt", "WARNING") as log, self.failing(name):
                self.assertFalse(store.write(self.label, 2), name)
                self.assertFalse(store.write(self.label, 2), name)
            # Once, however often it is tried again.
            self.assertEqual(len(log.records), 1)
            self.assertNotIn(self.label, log.output[0])
            self.assertEqual(list(self.on_disk()), ["secret"], name)
            self.assertEqual(Store(self.folder).counts, {})
            self.assertTrue(store.write(self.label, 2))
            self.assertEqual(self.on_disk()[self.label], b"2")
            store.drop(self.label)

    def test_an_entry_that_cannot_be_deleted_is_said(self) -> None:
        store = Store(self.folder)
        store.write(self.label, 1)
        with self.assertLogs("hywt", "WARNING"), self.failing("unlink"):
            self.assertFalse(store.drop(self.label))
            # It is remembered, and tried again.
            self.assertEqual(store.leftover, {self.label})
            store.tidy()
            self.assertEqual(store.leftover, {self.label})
        store.tidy()
        self.assertEqual(store.leftover, set())
        self.assertEqual(list(self.on_disk()), ["secret"])

    def test_a_count_written_after_all_is_no_leftover(self) -> None:
        store = Store(self.folder)
        store.write(self.label, 1)
        with self.assertLogs("hywt", "WARNING"), self.failing("unlink"), self.failing("replace"):
            self.assertFalse(store.write(self.label, 2))
        self.assertEqual(store.leftover, {self.label})
        self.assertTrue(store.write(self.label, 2))
        store.tidy()
        self.assertEqual(self.on_disk()[self.label], b"2")

    def test_an_entry_goes_although_its_temporary_file_stays(self) -> None:
        for stays, goes in ((".tmp", self.label), (self.label, f"{self.label}.tmp")):
            store = Store(self.folder)
            store.write(self.label, 1)
            (self.folder / f"{self.label}.tmp").write_bytes(b"2")
            with self.assertLogs("hywt", "WARNING"), self.failing("unlink", stays):
                self.assertFalse(store.drop(self.label))
            self.assertNotIn(goes, self.on_disk())
            self.assertTrue(store.drop(self.label))

    def off(self, folder: Path | None) -> None:
        store = Store(folder)
        self.assertIsNone(store.signer)
        self.assertEqual(store.counts, {})
        # There is nothing to keep, so nothing is ever left to try again.
        self.assertTrue(store.write(self.label, 1))
        self.assertTrue(store.drop(self.label))
        self.assertEqual(store.leftover, set())

    def test_without_a_folder_there_are_no_tickets(self) -> None:
        with self.assertNoLogs("hywt"):
            self.off(None)

    def test_a_folder_that_cannot_be_used_gives_no_tickets(self) -> None:
        Path(self.folder).write_text("a file", "ascii")
        with self.assertLogs("hywt", "WARNING") as log:
            self.off(self.folder)
        self.assertNotIn(str(self.folder), log.output[0])
        self.assertEqual(self.folder.read_text("ascii"), "a file")

    def test_a_folder_that_cannot_be_written_gives_no_tickets_and_keeps_no_entry(self) -> None:
        Store(self.folder).write(self.label, 1)
        with self.assertLogs("hywt", "WARNING"), self.failing("open", ".tmp"):
            self.off(self.folder)
        self.assertEqual(list(self.on_disk()), ["secret"])

    def test_giving_the_folder_up_deletes_every_entry_it_can_and_syncs(self) -> None:
        store = Store(self.folder)
        store.write(self.label, 1)
        store.write(self.other, 1)
        first = next(path.name for path in self.folder.iterdir() if path.name != "secret")
        with (
            self.assertLogs("hywt", "WARNING"),
            self.failing("open", ".tmp"),
            self.failing("unlink", first),
            mock.patch.object(Store, "_sync_folder") as synced,
        ):
            self.off(self.folder)
        self.assertEqual(set(self.on_disk()), {"secret", first})
        synced.assert_called_once()

    @unittest.skipIf(os.name == "nt", "needs POSIX file modes")
    def test_a_folder_closed_to_the_server_gives_no_tickets(self) -> None:
        self.assertNotEqual(os.geteuid(), 0, "root can open anything: run as another user")
        self.addCleanup(self.folder.chmod, 0o700)
        for mode in (0o000, 0o500, 0o300):
            Store(self.folder).write(self.label, 1)
            self.folder.chmod(mode)
            with self.assertLogs("hywt", "WARNING"):
                self.off(self.folder)
            self.folder.chmod(0o700)

    @unittest.skipIf(os.name == "nt", "needs POSIX file modes")
    def test_only_the_servers_user_can_read_the_folder(self) -> None:
        self.folder.mkdir(mode=0o755)
        self.folder.chmod(0o755)
        before = os.umask(0)
        self.addCleanup(os.umask, before)
        for folder in (self.folder, self.folder / "made"):
            Store(folder).write(self.label, 1)
            self.assertEqual(stat.S_IMODE(folder.stat().st_mode), 0o700)
            for name in ("secret", self.label):
                self.assertEqual(stat.S_IMODE((folder / name).stat().st_mode), 0o600)


class RoomsDirTest(unittest.TestCase):
    def test_the_folder_is_named_in_the_environment_and_none_by_default(self) -> None:
        self.assertIsNone(from_environment({}).rooms_dir)
        self.assertIsNone(from_environment({"HYWT_ROOMS_DIR": "  "}).rooms_dir)
        config = from_environment({"HYWT_ROOMS_DIR": " /var/lib/hywt-rooms "})
        self.assertEqual((config.error, config.rooms_dir), ("", Path("/var/lib/hywt-rooms")))
