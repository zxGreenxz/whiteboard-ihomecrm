"""Run real POSIX mode and durability tests when the suite runs on Linux."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from cryptography.fernet import Fernet
from ownerhealth.budget import Budget
from ownerhealth.common import Stop
from ownerhealth.journal import Journal
from ownerhealth.credentials import CredentialStore, writer_lock


# No POSIX UID or mode substitution on Windows. Separate Linux acceptance is required.
if os.name == "posix":
    class Storage(unittest.TestCase):
        def setUp(self):
            tmp = TemporaryDirectory()
            self.addCleanup(tmp.cleanup)
            self.root = Path(tmp.name).resolve()
            self.path, self.keys = self.root / "private", self.root / "keys"
            self.path.mkdir(0o700)
            self.keys.mkdir(0o700)
            self.key = self.keys / "key"
            self.key.write_bytes(Fernet.generate_key())
            self.key.chmod(0o400)
            self.store = CredentialStore(self.path, self.keys)
            self.value = "https://mcpeu.coros.com", "synthetic-value"

        def test_private_recovery(self):
            with writer_lock(self.path):
                self.assertIsNone(self.store.load())
                self.store.save(*self.value)
                self.assertEqual(self.store.load(), self.value)
                file = self.path / CredentialStore.NAME
                self.assertNotIn(self.value[1].encode(), file.read_bytes())
                self.assertEqual(file.stat().st_mode & 0o777, 0o600)
                with self.assertRaises(Stop):
                    self.store.save(*self.value)
                self.assertFalse(self.store.blocked())
                self.store.block()
                self.assertTrue(self.store.blocked())
                self.assertFalse(file.exists())
            with writer_lock(self.path):
                fresh = CredentialStore(self.path, self.keys)
                self.assertEqual(fresh.load(), self.value)
                self.assertTrue(fresh.blocked())
                with self.assertRaises(Stop):
                    fresh.save(*self.value)
                fresh.block()
                fresh.clear()
                fresh.clear()
                self.assertIsNone(fresh.load())

        def test_real_rotation_commit_and_non_commit(self):
            with writer_lock(self.path):
                self.store.save(*self.value)
                other = self.value[0], "rotated-v2"
                with self.assertRaisesRegex(RuntimeError, "simulation"):
                    with self.store.prepare_rotation(self.value):
                        raise RuntimeError("simulation")
                self.assertEqual(self.store.load(), self.value)
                with self.store.prepare_rotation(self.value) as save:
                    save(*other)
                    with self.assertRaises(Stop):
                        save(*other)
                self.assertEqual(self.store.load(), other)
                self.assertEqual(set(os.listdir(self.path)), {self.store.NAME})
                self.assertNotIn(b"rotated-v2", (self.path/self.store.NAME).read_bytes())
                with self.assertRaises(Stop):
                    with self.store.prepare_rotation(self.value):
                        self.fail("stale generation")
                self.store.block()
                with self.assertRaises(Stop):
                    with self.store.prepare_rotation(other):
                        self.fail("revocation in progress")

        def test_single_writer_crash_artifacts(self):
            stale = self.path / (".pending-" + "3" * 24)
            stale.write_bytes(b"")
            stale.chmod(0o600)
            with writer_lock(self.path):
                self.assertFalse(stale.exists())
                with self.assertRaises(BlockingIOError):
                    with writer_lock(self.path):
                        self.fail()
            stale.symlink_to(self.key)
            with self.assertRaises(Stop):
                with writer_lock(self.path):
                    self.fail()
            self.assertTrue(self.key.exists())

        def test_permissions_and_links(self):
            self.key.chmod(0o644)
            with self.assertRaises(Stop):
                CredentialStore(self.path, self.keys)
            self.key.chmod(0o400)
            self.path.chmod(0o750)
            with self.assertRaises(Stop):
                self.store.load()
            self.path.chmod(0o700)
            linked = self.root / "other"
            linked.symlink_to(self.path, target_is_directory=True)
            with self.assertRaises(Stop):
                CredentialStore(linked, self.keys).load()
            dest = self.path / self.store.NAME
            dest.symlink_to(self.key)
            with self.assertRaises(OSError):
                self.store.load()
            with self.assertRaises(Stop):
                self.store.save(*self.value)
            dest.unlink()
            os.link(self.key, dest)
            with self.assertRaises(Stop):
                self.store.load()

        def test_durable_notice_and_private_audit(self):
            with writer_lock(self.path):
                j = Journal(self.path)
                j.start("us")
                j.mark("session", expires=j.clock() + 1200)
                j.begin("zalo", ["steps"])
                j.finish("ok")
                j.begin("app", ["heart_rate", "sleep"])
            with writer_lock(self.path):
                recovered = Journal(self.path)
                self.assertEqual(recovered.notice["region"], "us")
                self.assertIsNotNone(recovered.expiry_date())
                self.assertEqual(recovered.history()[0]["code"], "pending")
                self.assertEqual(len(recovered.history()), 2)
                only = list(self.path.iterdir())
                self.assertEqual(len(only), 1)
                self.assertEqual(only[0].stat().st_mode & 0o777, 0o600)
                for field in (b"access_token", b"record", b"event_id", b"qr", b"identity", b"bpm"):
                    self.assertNotIn(field, only[0].read_bytes())
                recovered.mark("retry_failed")
                self.assertTrue(Journal(self.path).can_forget)
                recovered.clear()
                self.assertIsNone(Journal(self.path).notice)
                self.assertEqual(len(Journal(self.path).history()), 2)
                only[0].write_text('{"permission":null,"history":[{"private":"no"}]}')
                with self.assertRaises(Stop):
                    Journal(self.path)

        def test_durable_counts(self):
            with writer_lock(self.path):
                b = Budget(self.path)
                b.claim("app")
                b.claim("zalo")
                other = Budget(self.path)
                self.assertEqual(other.counts(), {"app": 1, "zalo": 1})
                self.assertEqual(set(other.data), {"recent", "days"})
                only = list(self.path.iterdir())
                self.assertEqual(len(only), 1)
                self.assertEqual(only[0].stat().st_mode & 0o777, 0o600)
                only[0].write_text("{}", encoding="ascii")
                with self.assertRaises(Stop):
                    Budget(self.path)
