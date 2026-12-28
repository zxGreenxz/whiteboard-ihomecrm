"""Adversarial checks for the owner-only reminder ledger, without starting an adapter."""

import os
import sqlite3
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

if __name__ == "__main__":  # The crash probe uses an isolated interpreter.
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from plugin.actions import run
from plugin.store import Store, StoreError, _check_file


DUE = 1_799_031_600  # Monday 04/01/2027, 10:00 in Vietnam.
NOW = DUE - 60
DAY = 86_400
BOUND = "b" * 64
OTHER = "c" * 64
REQUEST = "a" * 64


def crash_probe(base, phase):
    """Stop only when the parent kills us, after the selected durable transition."""
    store = Store(base, zalo_binding=BOUND)
    claim = store.claim("zalo", DUE)
    if claim is None:
        raise RuntimeError("No due claim in child")
    if phase == "sending" and not store.begin_send(claim, DUE, BOUND, REQUEST):
        raise RuntimeError("No transition to sending")
    marker = base.parent / "child.tmp"
    marker.write_text(str(claim.id), encoding="ascii")
    marker.replace(base.parent / "child.ready")
    sys.stdin.buffer.read(1)


def race(count, attempt):
    barrier = threading.Barrier(count, timeout=20)

    def simultaneous(index):
        barrier.wait()
        return attempt(index)

    with ThreadPoolExecutor(max_workers=count) as pool:
        return list(pool.map(simultaneous, range(count)))


class SafetyTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve() / "plugin-data" / "ihome-owner-reminders"
        self.store = Store(self.base, zalo_binding=BOUND)

    def create(self, key="create1", due=DUE, **fields):
        return self.store.command(
            key, "create", now=NOW, title="Synthetic event", due_at=due, **fields
        )

    def due(self):
        task = self.create()
        self.store.pulse("zalo", DUE, enabled=True)
        return task

    def kill_at(self, phase):
        self.due()
        marker = self.base.parent / "child.ready"
        home = str(self.base.parent.parent)
        env = {k: os.environ[k] for k in ("SYSTEMROOT", "TMP", "TEMP", "TMPDIR") if k in os.environ}
        env.update(HOME=home, USERPROFILE=home, HERMES_HOME=home)
        args = [sys.executable, "-I", "-S", "-B", str(Path(__file__).resolve()), phase, str(self.base)]
        with subprocess.Popen(
            args, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT
        ) as child:
            try:
                deadline = time.monotonic() + 20
                while not marker.exists() and child.poll() is None and time.monotonic() < deadline:
                    time.sleep(0.01)
                if child.poll() is not None:
                    self.fail("Child exited before kill: " + child.stdout.read().decode(errors="replace")[-800:])
                self.assertTrue(marker.is_file(), "Child did not reach " + phase)
            finally:
                if child.poll() is None:
                    child.kill()
                child.wait(timeout=10)
            self.assertNotEqual(child.returncode, 0)
        self.store = Store(self.base, zalo_binding=BOUND)
        return int(marker.read_text(encoding="ascii"))

    def test_killed_before_send_reclaims_only_after_lease(self):
        original = self.kill_at("claimed")
        self.store.pulse("zalo", DUE + 14, enabled=True)
        self.assertIsNone(self.store.claim("zalo", DUE + 14))
        self.store.pulse("zalo", DUE + 16, enabled=True)
        replacement = self.store.claim("zalo", DUE + 16)
        self.assertIsNotNone(replacement)
        self.assertEqual(replacement.id, original)
        self.assertTrue(self.store.begin_send(replacement, DUE + 16, BOUND, REQUEST))
        self.assertIsNone(self.store.claim("zalo", DUE + 17))

    def test_killed_after_begin_is_unknown_and_never_reissued(self):
        self.kill_at("sending")
        for elapsed in (16, 119, 121, 300, DAY):
            now = DUE + elapsed
            self.store.pulse("zalo", now, enabled=True)
            self.assertIsNone(self.store.claim("zalo", now))
            self.assertEqual(self.store.status(now)["unknown"], int(elapsed > 120))

    def test_two_instances_bootstrap_same_empty_ledger_and_replay_one_event(self):
        # The first connection may still be selecting WAL while the other opens.
        for index in range(6):
            with self.subTest(first_start=index):
                base = self.base.parent / f"fresh-{index}"

                def open_and_create(_):
                    client = Store(base, zalo_binding=BOUND)
                    return client.command("duplicate", "create", now=NOW, title="Shared", due_at=DUE)

                first, other = race(2, open_and_create)
                self.assertEqual(first["code"], other["code"])
                self.assertEqual(sum(bool(row.get("replayed")) for row in (first, other)), 1)
                reopened = Store(base, zalo_binding=BOUND)
                self.assertEqual(len(reopened.list_tasks(NOW)), 1)

    def test_unlinked_sqlite_sidecar_is_rechecked_before_command(self):
        # A closing SQLite connection can unlink a WAL or SHM while another
        # client is looking at it. The first stat sees a regular file with no
        # remaining names. On the next lookup it has vanished or been replaced.
        original = Path.lstat
        snapshot = original(self.store.path)
        unlinked = SimpleNamespace(st_mode=snapshot.st_mode, st_uid=snapshot.st_uid, st_nlink=0)
        for suffix in ("-wal", "-shm", "-journal"):
            with self.subTest(suffix=suffix):
                sidecar = self.base / (self.store.path.name + suffix)
                seen = []

                def observe(path):
                    if path == sidecar:
                        seen.append(path)
                        if len(seen) == 1:
                            return unlinked
                    return original(path)

                with patch.object(Path, "lstat", observe):
                    self.assertEqual(self.store.list_tasks(NOW), [])
                self.assertGreaterEqual(len(seen), 2)
        self.assertEqual(self.store.sequence(), 0)

    def test_replacement_is_checked_and_main_ledger_never_skipped(self):
        observed = self.store.path.lstat()
        lost = SimpleNamespace(st_mode=observed.st_mode, st_uid=observed.st_uid, st_nlink=0)
        unsafe = [
            (SimpleNamespace(st_mode=observed.st_mode, st_uid=observed.st_uid, st_nlink=2), "unsafe_path"),
            (SimpleNamespace(st_mode=stat.S_IFLNK | 0o600, st_uid=observed.st_uid, st_nlink=1), "unsafe_path"),
            (SimpleNamespace(st_mode=stat.S_IFDIR | 0o700, st_uid=observed.st_uid, st_nlink=1), "unsafe_path"),
        ]
        if os.name == "posix":
            unsafe.extend([
                (SimpleNamespace(st_mode=stat.S_IFREG | 0o644, st_uid=observed.st_uid, st_nlink=1), "unsafe_permissions"),
                (SimpleNamespace(st_mode=stat.S_IFREG | 0o600, st_uid=observed.st_uid + 1, st_nlink=1), "unsafe_permissions"),
            ])
        sidecar = self.base / (self.store.path.name + "-wal")
        for replacement, reason in unsafe:
            with self.subTest(reason=reason, mode=replacement.st_mode):
                with patch.object(Path, "lstat", side_effect=[lost, replacement]) as observe:
                    with self.assertRaisesRegex(StoreError, "^" + reason + "$"):
                        _check_file(sidecar, transient=True)
                    self.assertEqual(observe.call_count, 2)
        with patch.object(Path, "lstat", side_effect=[lost, observed]) as observe:
            _check_file(sidecar, transient=True)
            self.assertEqual(observe.call_count, 2)
        with patch.object(Path, "lstat", return_value=lost) as observe:
            with self.assertRaisesRegex(StoreError, "^busy$"):
                _check_file(sidecar, transient=True)
            self.assertLessEqual(observe.call_count, 3)
        with patch.object(Path, "lstat", return_value=lost) as observe:
            with self.assertRaisesRegex(StoreError, "^unsafe_path$"):
                _check_file(self.store.path)
            self.assertEqual(observe.call_count, 1)

    def test_concurrent_workers_have_one_claim_and_one_begin(self):
        self.due()
        workers = [Store(self.base, zalo_binding=BOUND) for _ in range(8)]
        claims = race(len(workers), lambda n: workers[n].claim("zalo", DUE))
        winners = [claim for claim in claims if claim is not None]
        self.assertEqual(len(winners), 1)
        began = race(len(workers), lambda n: workers[n].begin_send(winners[0], DUE, BOUND, REQUEST))
        self.assertEqual(began.count(True), 1)
        self.assertFalse(self.store.release(winners[0], DUE, "offline"))
        self.assertTrue(self.store.finish(winners[0], DUE + 1, "unknown"))
        self.assertFalse(self.store.finish(winners[0], DUE + 1, "busy"))
        self.store.pulse("zalo", DUE + 60, enabled=True)
        self.assertIsNone(self.store.claim("zalo", DUE + 60))

    def test_replaced_token_cannot_send_release_or_finish_the_winner(self):
        self.due()
        first = self.store.claim("zalo", DUE)
        self.store.pulse("zalo", DUE + 16, enabled=True)
        current = self.store.claim("zalo", DUE + 16)
        self.assertIsNotNone(current)
        self.assertNotEqual(first.token, current.token)
        self.assertFalse(self.store.begin_send(first, DUE + 16, BOUND, REQUEST))
        self.assertFalse(self.store.release(first, DUE + 16, "offline"))
        self.assertTrue(self.store.begin_send(current, DUE + 16, BOUND, REQUEST))
        self.assertFalse(self.store.finish(first, DUE + 17, "busy"))
        self.assertTrue(self.store.finish(current, DUE + 17, "unknown"))

    def test_rotation_after_claim_cannot_redirect_or_resurrect(self):
        self.due()
        claim = self.store.claim("zalo", DUE)
        changed = Store(self.base, zalo_binding=OTHER)
        self.assertFalse(changed.begin_send(claim, DUE, OTHER, REQUEST))
        changed.pulse("zalo", DUE + 16, enabled=True)
        self.assertIsNone(changed.claim("zalo", DUE + 16))
        self.store.pulse("zalo", DUE + 32, enabled=True)
        self.assertIsNone(self.store.claim("zalo", DUE + 32))

    def test_stale_binding_release_is_terminal(self):
        self.due()
        claim = self.store.claim("zalo", DUE)
        self.assertTrue(self.store.release(claim, DUE, "stale_binding"))
        self.assertFalse(self.store.begin_send(claim, DUE + 1, BOUND, REQUEST))
        self.store.pulse("zalo", DUE + 60, enabled=True)
        self.assertIsNone(self.store.claim("zalo", DUE + 60))

    def test_two_devices_edit_one_snapshot_only_once(self):
        first = self.create()
        code, rev = first["code"], first["revision"]
        clients = [self.store, Store(self.base, zalo_binding=BOUND)]

        def edit(n):
            try:
                return clients[n].command(
                    f"device{n}", "rename", now=NOW + 1, code=code, revision=rev, title=f"Device {n}"
                )
            except StoreError:
                return None

        winner = [row for row in race(2, edit) if row is not None]
        self.assertEqual(len(winner), 1)
        final = self.store.get(code)
        self.assertEqual(final["title"], winner[0]["title"])
        self.assertEqual(final["revision"], rev + 1)
        for action, changes in (("snooze", {"minutes": 15}), ("done", {}), ("rename", {"title": "Stale"})):
            with self.subTest(action=action):
                with self.assertRaisesRegex(StoreError, "^stale_revision$"):
                    self.store.command("stale-" + action, action, now=NOW + 2, code=code, revision=rev, **changes)
                self.assertEqual(self.store.get(code), final)

    def test_completion_between_claim_and_send_cancels_the_old_claim(self):
        task = self.due()
        claim = self.store.claim("zalo", DUE)
        self.assertIsNotNone(claim)
        peer = Store(self.base, zalo_binding=BOUND)
        peer.command("complete", "done", now=DUE + 1, code=task["code"], revision=task["revision"])
        self.assertFalse(self.store.begin_send(claim, DUE + 2, BOUND, REQUEST))
        self.store.pulse("zalo", DUE + 16, enabled=True)
        self.assertIsNone(self.store.claim("zalo", DUE + 16))

    def test_snooze_replaces_the_schedule_and_fences_the_previous_worker(self):
        task = self.due()
        original = self.store.claim("zalo", DUE)
        other = Store(self.base, zalo_binding=BOUND)
        delayed = other.command(
            "delay", "snooze", now=DUE + 1, code=task["code"], revision=task["revision"], minutes=5
        )
        self.assertEqual(delayed["due_at"], DUE + 301)
        self.assertFalse(self.store.begin_send(original, DUE + 2, BOUND, REQUEST))
        self.store.pulse("zalo", DUE + 300, enabled=True)
        self.assertIsNone(self.store.claim("zalo", DUE + 300))
        self.store.pulse("zalo", DUE + 301, enabled=True)
        new = self.store.claim("zalo", DUE + 301)
        self.assertIsNotNone(new)
        self.assertNotEqual(new.anchor, original.anchor)
        self.assertGreater(new.schedule_rev, original.schedule_rev)
        self.assertIsNone(other.claim("zalo", DUE + 301))

    def test_enabling_after_days_does_not_flush_missed_occurrences(self):
        self.create("daily", rule={"kind": "daily"})
        self.create("old", due=DUE + 120)
        for now in (NOW, DUE, DUE + DAY, DUE + 2 * DAY):
            self.store.pulse("zalo", now, enabled=False)
        # The newest missed daily reminder is still inside its ten-minute TTL.
        # Passing this case must depend on the disabled interval, not ordinary expiry.
        back = DUE + 3 * DAY + 60
        self.store = Store(self.base, zalo_binding=BOUND)
        self.store.pulse("zalo", back, enabled=True)
        self.assertIsNone(self.store.claim("zalo", back))
        self.assertGreaterEqual(self.store.status(back)["expired"], 1)
        tomorrow = DUE + 4 * DAY
        self.store.pulse("zalo", tomorrow, enabled=True)
        self.assertIsNotNone(self.store.claim("zalo", tomorrow))
        self.assertIsNone(self.store.claim("zalo", tomorrow))

    def database(self):
        self.create()
        files = [p for p in self.base.iterdir() if p.is_file() and p.read_bytes()[:16] == b"SQLite format 3\0"]
        self.assertEqual(len(files), 1)
        return files[0]

    def assert_rejected_unchanged(self, path, reason):
        before = path.read_bytes()
        before_time = path.stat().st_mtime_ns
        with self.assertRaisesRegex(StoreError, "^" + reason + "$"):
            fresh = Store(self.base, zalo_binding=BOUND)
            fresh.command("another", "create", now=NOW, title="Must not persist", due_at=DUE + 1)
        self.assertEqual(path.read_bytes(), before)
        self.assertEqual(path.stat().st_mtime_ns, before_time)

    def test_future_schema_refused_without_writing(self):
        db = self.database()
        with closing(sqlite3.connect(db)) as con:
            con.execute("PRAGMA user_version=2147483647")
            con.commit()
        self.assert_rejected_unchanged(db, "unexpected_database")

    def test_ledger_v1_or_incomplete_v2_cannot_be_opened_or_implicitly_upgraded(self):
        db = self.database()
        with closing(sqlite3.connect(db)) as con:
            self.assertEqual(con.execute("PRAGMA user_version").fetchone()[0], 2)
            con.execute("PRAGMA user_version=1")
            con.commit()
        self.assert_rejected_unchanged(db, "unexpected_database")
        with closing(sqlite3.connect(db)) as con:
            con.execute("PRAGMA user_version=2")
            con.execute("ALTER TABLE proposals RENAME COLUMN number TO obsolete")
            con.commit()
        self.assert_rejected_unchanged(db, "unexpected_database")
        with self.assertRaisesRegex(StoreError, "^unexpected_database$"):
            Store(self.base, zalo_binding=BOUND, create=False)

    @staticmethod
    def preview(store, number, now=NOW):
        actor = SimpleNamespace(channel="zalo", session_key="session", event_id=f"event-{number}",
                                text="", reply_id="", voice=False, received_at=now)
        return run(store, actor, dict(action="create", title=f"Test {number}", when="sau 30 phút"), now)

    def test_numbers_survive_concurrent_allocation_gc_and_restart_without_bumping_dispatch(self):
        clients = [Store(self.base, zalo_binding=BOUND, create=False) for _ in range(6)]
        options = race(len(clients), lambda n: self.preview(clients[n], n // 2))
        self.assertEqual(sorted(r["number"] for r in options), [1, 1, 2, 2, 3, 3])
        for i in range(0, len(options), 2):
            self.assertEqual(options[i], options[i+1])
        self.assertEqual(self.store.sequence(), 0)
        self.due()
        claim = self.store.claim("zalo", DUE)
        self.assertTrue(self.store.begin_send(claim, DUE, BOUND, REQUEST))
        self.store.refresh(NOW+600)
        reopened = Store(self.base, zalo_binding=BOUND, create=False)
        with reopened._transaction(read=True) as db:
            self.assertEqual(tuple(db.execute("SELECT seq,preview_seq FROM guard").fetchone()), (1, 3))
            self.assertIsNone(db.execute("SELECT 1 FROM proposals").fetchone())
        self.assertEqual(self.preview(reopened, 5, NOW+601)["number"], 4)
        self.assertEqual(reopened.sequence(), 1)

    def test_exhausted_counter_never_wraps_and_invalid_counter_cannot_reissue_numbers(self):
        maximum = (1 << 63) - 1
        with self.store._transaction() as db:
            db.execute("UPDATE guard SET preview_seq=?", (maximum-1,))
        self.assertEqual(self.preview(self.store, 1)["number"], maximum)
        self.assertFalse(self.preview(self.store, 2)["ok"])
        with self.store._transaction() as db:
            db.execute("UPDATE guard SET preview_seq=0")
        self.assertFalse(self.preview(self.store, 3)["ok"])
        with self.store._transaction(read=True) as db:
            self.assertEqual([r[0] for r in db.execute("SELECT number FROM proposals")], [maximum])

    def test_unversioned_nonempty_database_is_not_reinitialized(self):
        db = self.database()
        with closing(sqlite3.connect(db)) as con:
            con.execute("PRAGMA user_version=0")
            con.execute("PRAGMA application_id=0")
            con.commit()
        self.assert_rejected_unchanged(db, "unexpected_database")

    def test_hard_link_to_another_valid_database_is_refused(self):
        db = self.database()
        outside = self.base.parent.parent / "other.sqlite"
        os.link(db, outside)
        self.assert_rejected_unchanged(outside, "unsafe_path")
        self.assertTrue(db.samefile(outside))

    def test_symlink_to_another_valid_database_is_refused(self):
        db = self.database()
        outside = self.base.parent.parent / "other.sqlite"
        db.rename(outside)
        try:
            db.symlink_to(outside)
        except OSError as exc:
            if getattr(exc, "winerror", None) == 1314:
                self.skipTest("Windows cannot create symlinks here. Exercise this case on Linux.")
            raise
        self.assert_rejected_unchanged(outside, "unsafe_path")
        self.assertTrue(db.is_symlink())


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] in ("claimed", "sending"):
        crash_probe(Path(sys.argv[2]), sys.argv[1])
    else:
        unittest.main()
