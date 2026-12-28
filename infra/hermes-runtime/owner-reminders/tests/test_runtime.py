"""Offline rollback protection. Root ownership is separately exercised on Linux."""

import json
import os
from pathlib import Path
import sqlite3
import stat
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from unittest.mock import patch

from plugin import runtime
from plugin.store import Store, StoreError


NOW = 1_799_031_540
DUE = NOW + 60
ZALO = "b" * 64
PUSH = "c" * 64
GRANT = "d" * 64
REQUEST = "a" * 64


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve() / ".hermes" / "profiles" / "owner"
        self.base = self.home / "plugin-data" / runtime.NAME
        self.store = Store(self.base, zalo_binding=ZALO, push_binding=PUSH)
        self.task = self.create("zalo1")
        enrollment = self.home / "plugins" / runtime.NAME / "owner.json"
        enrollment.parent.mkdir(parents=True)
        enrollment.write_text(json.dumps(dict(profile="owner", version=1, zalo=ZALO, push=PUSH)))
        enrollment.chmod(0o600)
        self.enterContext(patch.object(runtime, "checked_home", return_value=self.home))
        self.enterContext(patch.object(runtime, "PERMITS", self.home / "no-permits"))
        info = self.store.path.stat()
        identity = f"{info.st_dev}/{info.st_ino}"
        self.permit = dict(version=2, channel="zalo", binding=ZALO, database=identity,
                           enabled_since=NOW, grant_id=GRANT)
        self.mark = dict(version=1, database=identity, grant_id=GRANT, seq=0)
        self.path = self.base / runtime.WATERMARK
        self.write_mark()

    def create(self, key, policy="zalo"):
        return self.store.command(key, "create", now=NOW, title="Offline task", due_at=DUE, policy=policy)

    def write_mark(self, **values):
        self.path.write_text(json.dumps(self.mark | values), encoding="ascii")
        self.path.chmod(0o600)

    def auth(self):
        # Use a fixed host grant on all platforms. The watermark, store and DB are real.
        return patch.object(runtime, "_permit", return_value=dict(self.permit))

    def opened(self, enabled):
        store, active = runtime.current(self.home)
        self.assertIs(active, enabled)
        self.assertEqual(store.enabled_since, NOW if enabled else 0)
        self.assertEqual(store.guard_channel, "zalo")
        self.assertEqual(store.get(self.task["code"])["title"], "Offline task")
        return store

    def claim(self, store, channel="zalo"):
        store.pulse(channel, DUE, enabled=True)
        claim = store.claim(channel, DUE)
        self.assertIsNotNone(claim)
        return claim

    def test_missing_host_permit_blocks_even_a_still_live_heartbeat(self):
        claim = self.claim(self.store)
        self.assertFalse(self.opened(False).begin_send(claim, DUE, ZALO, REQUEST))
        self.assertEqual(self.store.sequence(), 0)

    def test_no_permit_does_not_acquire_a_write_lock(self):
        with patch.object(self.store, "_transaction", side_effect=AssertionError("unexpected lock")):
            self.assertFalse(runtime._arm(self.store, "zalo"))

    def test_transient_failures_propagate_instead_of_disabling_dispatch(self):
        with self.auth():
            for fault in (StoreError("changed_policy"), PermissionError("sharing violation")):
                with self.subTest(fault=str(fault)), patch.object(runtime, "_check_mark", side_effect=fault):
                    with self.assertRaises(type(fault)):
                        runtime.current(self.home)
            with patch.object(Store, "_sequence", side_effect=sqlite3.OperationalError("database is locked")):
                with self.assertRaises(sqlite3.OperationalError):
                    runtime.current(self.home)
        other = dict(self.permit, grant_id="e" * 64)
        with patch.object(runtime, "_permit", side_effect=[self.permit, other]):
            with self.assertRaisesRegex(StoreError, "changed_policy"):
                runtime.current(self.home)

    def test_check_waits_for_send_commit_and_preserves_next_due_reminder(self):
        self.create("second")
        published, resume, reading = threading.Event(), threading.Event(), threading.Event()
        sync_directory = runtime._sync_directory

        def hold_before_commit(base):
            sync_directory(base)
            published.set()
            if not resume.wait(10):
                raise TimeoutError("writer was not released")

        def observe_grant(*_):
            reading.set()
            return self.permit

        with self.auth() as grant, patch.object(runtime, "_sync_directory", side_effect=hold_before_commit):
            sender = self.opened(True)
            first = self.claim(sender)
            with ThreadPoolExecutor(max_workers=2) as pool:
                writer = pool.submit(sender.begin_send, first, DUE, ZALO, REQUEST)
                try:
                    self.assertTrue(published.wait(10))
                    self.assertEqual(json.loads(self.path.read_bytes())["seq"], 1)
                    grant.side_effect = observe_grant
                    observer = pool.submit(runtime.current, self.home)
                    self.assertTrue(reading.wait(10))
                    with self.assertRaises(TimeoutError):
                        observer.result(timeout=0.1)
                finally:
                    resume.set()
                self.assertTrue(writer.result(timeout=10))
                peer, active = observer.result(timeout=10)
            peer.pulse("zalo", DUE + 1, enabled=active, enabled_since=peer.enabled_since)
            self.assertTrue(active)
            self.assertEqual(peer.sequence(), 1)
            second = peer.claim("zalo", DUE + 1)
            self.assertIsNotNone(second)
            self.assertNotEqual(second.id, first.id)
            self.assertEqual(peer.status(DUE + 1)["expired"], 0)

    def test_host_permit_does_not_authorize_another_channel(self):
        self.create("push1", "push")
        claim = self.claim(self.store, "push")
        with self.auth():
            self.assertFalse(self.opened(True).begin_send(claim, DUE, PUSH, REQUEST))
        self.assertEqual(self.store.sequence(), 0)

    def test_missing_corrupt_or_foreign_mark_disarms_without_repair(self):
        with self.auth():
            self.path.unlink()
            self.opened(False)
            self.assertFalse(self.path.exists())
            for change in (dict(database="1/2"), dict(grant_id="e" * 64), dict(version=True),
                           dict(seq=False), dict(seq=0.0), dict(seq=1), dict(extra="field")):
                with self.subTest(change=change):
                    self.write_mark(**change)
                    before = self.path.read_bytes()
                    self.opened(False)
                    self.assertEqual(self.path.read_bytes(), before)
            for raw in (b"{", b"[]", b"x" * 2049, b'{"seq":0,"seq":0}'):
                self.path.write_bytes(raw)
                self.opened(False)
                self.assertEqual(self.path.read_bytes(), raw)
            self.write_mark()
            self.opened(True)

    def test_mark_linked_outside_ledger_blocks_without_modifying_target(self):
        target = self.home / "other.json"
        os.link(self.path, target)
        before = target.read_bytes()
        with self.auth():
            self.opened(False)
        self.assertEqual(target.read_bytes(), before)

    def test_recheck_watermark_and_host_permission_inside_send_transaction(self):
        with self.auth():
            store = self.opened(True)
            claim = self.claim(store)
            self.write_mark(seq=7)
            with self.assertRaisesRegex(StoreError, "stale_watermark"):
                store.begin_send(claim, DUE, ZALO, REQUEST)
            self.assertEqual(json.loads(self.path.read_bytes())["seq"], 7)
            self.write_mark()
            with patch.object(runtime, "_permit", return_value=dict(self.permit, grant_id="e" * 64)):
                with self.assertRaisesRegex(StoreError, "permit_changed"):
                    store.begin_send(claim, DUE, ZALO, REQUEST)
        self.assertEqual(self.store.sequence(), 0)
        self.assertEqual(self.store.status(DUE)["sending"], 0)
        self.assertFalse(list(self.base.glob(".dispatch-watermark.*")))

    def test_two_senders_commit_consecutive_markers_under_sqlite_lock(self):
        self.create("zalo2")
        with self.auth():
            peers = [self.opened(True), self.opened(True)]
            claims = [self.claim(store) for store in peers]

            def submit(index):
                return peers[index].begin_send(claims[index], DUE, ZALO, str(index) * 64)

            with ThreadPoolExecutor(max_workers=2) as pool:
                self.assertEqual(list(pool.map(submit, range(2))), [True, True])
            self.assertEqual(self.opened(True).sequence(), 2)
        self.assertEqual(json.loads(self.path.read_bytes()), dict(self.mark, seq=2))
        self.assertFalse(list(self.base.glob(".dispatch-watermark.*")))
        if os.name == "posix":
            self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)

    def test_failure_before_replace_cannot_start_a_send(self):
        with self.auth():
            store = self.opened(True)
            claim = self.claim(store)
            with patch.object(runtime.os, "replace", side_effect=OSError("synthetic write error")):
                with self.assertRaises(OSError):
                    store.begin_send(claim, DUE, ZALO, REQUEST)
            self.assertEqual(self.opened(True).sequence(), 0)
        self.assertEqual(self.store.status(DUE)["sending"], 0)
        self.assertEqual(json.loads(self.path.read_bytes()), self.mark)
        self.assertFalse(list(self.base.glob(".dispatch-watermark.*")))

    def test_interrupted_after_rename_before_commit_disarms_until_reconciled(self):
        with self.auth():
            store = self.opened(True)
            claim = self.claim(store)
            with patch.object(runtime, "_sync_directory", side_effect=OSError("synthetic interruption")):
                with self.assertRaises(OSError):
                    store.begin_send(claim, DUE, ZALO, REQUEST)
            disabled = self.opened(False)
            self.assertEqual(disabled.sequence(), 0)
            self.assertFalse(disabled.begin_send(claim, DUE, ZALO, REQUEST))
            self.assertEqual(disabled.status(DUE)["sending"], 0)
            self.assertEqual(json.loads(self.path.read_bytes())["seq"], 1)

    def test_in_place_database_restore_cannot_reactivate_permission(self):
        with self.auth():
            store = self.opened(True)
            claim = self.claim(store)
            path = store.path
            original = path.stat()
            self.assertFalse(path.with_name(path.name + "-wal").exists())
            snapshot = path.read_bytes()
            self.assertTrue(store.begin_send(claim, DUE, ZALO, REQUEST))
            self.assertTrue(store.finish(claim, DUE + 1, "unknown"))
            self.assertEqual(self.opened(True).sequence(), 1)
            self.assertFalse(path.with_name(path.name + "-wal").exists())
            path.write_bytes(snapshot)
            self.assertTrue(os.path.samestat(original, path.stat()))
            restored = self.opened(False)
            self.assertEqual(restored.sequence(), 0)
            self.assertEqual(json.loads(self.path.read_bytes())["seq"], 1)
            self.assertFalse(restored.begin_send(claim, DUE + 2, ZALO, REQUEST))
            with self.assertRaisesRegex(StoreError, "stale_watermark"):
                store.begin_send(claim, DUE + 2, ZALO, REQUEST)
            self.assertEqual(restored.status(DUE + 2)["sending"], 0)
