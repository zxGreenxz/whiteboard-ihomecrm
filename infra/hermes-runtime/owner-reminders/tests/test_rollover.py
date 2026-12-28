"""Cross-session regressions at a schedule or Zalo binding boundary."""
from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest

from plugin.store import Store, StoreError


OLD, NEW, REQUEST = "a" * 64, "b" * 64, "c" * 64
DUE, DAY = 1_800_000_000, 86_400


class RolloverTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve() / "ledger"
        self.old = Store(self.base, zalo_binding=OLD)

    def create(self, key, *, due=DUE, daily=False):
        return self.old.command(key, "create", now=DUE - 120, title=key,
                                due_at=due, rule={"kind": "daily"} if daily else {})

    @staticmethod
    def edit(store, task, action, now, **fields):
        code, revision = task["code"], task["revision"]
        return store.command(f"{code}-{revision}-{action}", action, now=now,
                             code=code, revision=revision, **fields)

    def bindings(self):
        # Public task views intentionally omit the binding, even for closed tasks.
        with closing(sqlite3.connect(self.old.path.as_uri() + "?mode=ro", uri=True)) as db:
            return dict(db.execute("SELECT code,zalo_binding FROM tasks"))

    def assert_rollover_committed(self, action):
        task = self.create("recurring", daily=True)
        reader = Store(self.base, zalo_binding=OLD)
        today = DUE + DAY
        # Last heartbeat was just before today's occurrence. The stale command
        # fails before any heartbeat or other command can advance the series.
        self.old.pulse("zalo", today - 3, enabled=True)
        with self.assertRaisesRegex(StoreError, "^stale_revision$"):
            self.edit(self.old, task, action, today + 3)
        current = reader.get(task["code"])
        self.assertEqual(current["due_at"], today)
        self.assertEqual(current["revision"], task["revision"] + 1)
        self.assertEqual((current["status"], current["occurrence_state"]), ("active", "open"))
        self.assertEqual(reader.list_tasks(today + 3), [current])
        claim = reader.claim("zalo", today + 3)
        self.assertIsNotNone(claim)
        self.assertEqual(claim.binding, OLD)
        self.assertIsNone(self.old.claim("zalo", today + 3))

    def test_yesterdays_done_does_not_consume_today_before_pulse(self):
        self.assert_rollover_committed("done")

    def test_yesterdays_skip_does_not_skip_today_before_pulse(self):
        self.assert_rollover_committed("skip")

    def test_safe_edits_across_binding_change_never_authorize_delivery(self):
        tasks = {a: self.create(a, daily=True) for a in ("done", "skip", "rename", "pause", "cancel")}
        new = Store(self.base, zalo_binding=NEW)
        for action in ("done", "skip"):
            result = self.edit(new, tasks[action], action, DUE + 1)
            self.assertEqual(result["due_at"], DUE + DAY)
            self.assertEqual(result["status"], "active")
        renamed = self.edit(new, tasks["rename"], "rename", DUE + 1, title="Đã đổi")
        self.assertEqual(renamed["title"], "Đã đổi")
        self.assertEqual(self.edit(new, tasks["pause"], "pause", DUE + 1)["status"], "paused")
        self.assertEqual(self.edit(new, tasks["cancel"], "cancel", DUE + 1)["status"], "cancelled")
        for at in (DUE + 2, DUE + DAY, DUE + 2 * DAY):
            self.old.pulse("zalo", at, enabled=True)
            # Try the old gateway first. A claim with the new binding can
            # quarantine old outbox entries and mask a previous gateway leak.
            self.assertIsNone(self.old.claim("zalo", at))
            self.assertIsNone(new.claim("zalo", at))
        self.assertEqual(set(self.bindings().values()), {OLD})

    def test_stale_binding_rejects_schedule_changes_and_resume(self):
        active = self.create("active", daily=True)
        paused = self.edit(self.old, self.create("paused"), "pause", DUE - 60)
        new = Store(self.base, zalo_binding=NEW)
        for task, action, fields in (
            (active, "move", {"due_at": DUE + 300}),
            (active, "reschedule", {"due_at": DUE + 300, "rule": {}}),
            (active, "snooze", {"minutes": 5}),
            (paused, "resume", {}),
        ):
            with self.subTest(action=action):
                with self.assertRaisesRegex(StoreError, "^stale_binding$"):
                    self.edit(new, task, action, DUE - 5, **fields)
                self.assertEqual(self.old.get(task["code"]), task)

    def test_rename_revokes_old_lease_and_rebind_restores_only_next_period(self):
        task = self.create("lease", daily=True)
        self.old.pulse("zalo", DUE, enabled=True)
        claim = self.old.claim("zalo", DUE)
        self.assertIsNotNone(claim)
        new = Store(self.base, zalo_binding=NEW)
        self.edit(new, task, "rename", DUE + 1, title="Đã chỉnh lúc đổi liên kết")
        self.assertFalse(self.old.begin_send(claim, DUE + 2, OLD, REQUEST))
        self.assertIsNone(self.old.claim("zalo", DUE + 2))
        self.assertEqual(new.rebind(OLD, now=DUE + 3), 1)
        self.assertIsNone(new.claim("zalo", DUE + 4))
        new.pulse("zalo", DUE + DAY, enabled=True)
        current = new.claim("zalo", DUE + DAY)
        self.assertIsNotNone(current)
        self.assertEqual(current.binding, NEW)
        self.assertNotEqual(current.occurrence_id, claim.occurrence_id)
        self.assertTrue(new.begin_send(current, DUE + DAY, NEW, REQUEST))

    def test_rebind_retires_claim_preserves_closed_and_reissues_only_future(self):
        daily = self.create("daily", daily=True)
        future = self.create("future", due=DUE + 600)
        paused = self.edit(self.old, self.create("pause", due=DUE + 1200), "pause", DUE - 60)
        closed = self.edit(self.old, self.create("closed", due=DUE + 1800), "cancel", DUE - 60)
        self.old.pulse("zalo", DUE, enabled=True)
        claim = self.old.claim("zalo", DUE)
        self.assertIsNotNone(claim)
        new = Store(self.base, zalo_binding=NEW)
        self.assertEqual(new.rebind(OLD, now=DUE + 1), 3)
        self.assertEqual(self.bindings(), {daily["code"]: NEW, future["code"]: NEW,
                                           paused["code"]: NEW, closed["code"]: OLD})
        with closing(sqlite3.connect(self.old.path.as_uri() + "?mode=ro", uri=True)) as db:
            old_pending = db.execute("""SELECT count(*) FROM outbox WHERE binding=?
                AND state IN ('waiting','held','claimed')""", (OLD,)).fetchone()[0]
            self.assertEqual(old_pending, 0)
        self.assertEqual(new.get(closed["code"]), closed)
        self.assertFalse(self.old.begin_send(claim, DUE + 2, OLD, REQUEST))
        self.assertIsNone(new.claim("zalo", DUE + 2))
        paused = new.get(paused["code"])
        self.assertEqual(paused["status"], "paused")
        self.edit(new, paused, "resume", DUE + 3)
        for task, at in ((future, DUE + 600), (paused, DUE + 1200), (daily, DUE + DAY)):
            new.pulse("zalo", at - 1, enabled=True)
            self.assertIsNone(new.claim("zalo", at - 1))
            new.pulse("zalo", at, enabled=True)
            current = new.claim("zalo", at)
            self.assertIsNotNone(current)
            self.assertEqual(current.binding, NEW)
            self.assertIn(task["code"], current.body)
            self.assertTrue(new.begin_send(current, at, NEW, REQUEST))
            self.assertTrue(new.finish(current, at + 1, "accepted", str(at)))
            self.assertIsNone(new.claim("zalo", at + 1))

    def assert_rebind_after_delivery(self, action, fields, future, outcome="accepted"):
        item = self.create(action)
        self.old.pulse("zalo", DUE, enabled=True)
        original = self.old.claim("zalo", DUE)
        self.assertTrue(self.old.begin_send(original, DUE, OLD, REQUEST))
        self.assertTrue(self.old.finish(original, DUE + 1, outcome, "221" if outcome == "accepted" else ""))
        self.edit(self.old, item, action, DUE + 2, **fields)
        new = Store(self.base, zalo_binding=NEW)
        self.assertEqual(new.rebind(OLD, now=DUE + 3), 1)
        self.assertIsNone(new.by_reply("221"))
        new.pulse("zalo", future - 1, enabled=True)
        self.assertIsNone(new.claim("zalo", future - 1))
        latest = new.claim("zalo", future)
        self.assertIsNotNone(latest)
        self.assertEqual(latest.binding, NEW)
        self.assertEqual(latest.schedule_rev, original.schedule_rev + 2)
        self.assertTrue(new.begin_send(latest, future, NEW, "f" * 64))
        self.assertTrue(new.finish(latest, future, "accepted", "222"))
        self.assertEqual(new.by_reply("222")["code"], item["code"])
        self.assertIsNone(new.claim("zalo", future + 1))

    def test_rebind_keeps_snooze_after_accepted(self):
        self.assert_rebind_after_delivery("snooze", {"minutes": 120}, DUE + 7202)

    def test_rebind_keeps_move_after_accepted(self):
        self.assert_rebind_after_delivery("move", {"due_at": DUE + 7500}, DUE + 7500)

    def test_rebind_keeps_explicit_move_after_earlier_unknown(self):
        self.assert_rebind_after_delivery("move", {"due_at": DUE + 9000}, DUE + 9000, "unknown")
        self.assertEqual(self.old.status(DUE + 9000)["unknown"], 1)

    def test_sending_blocks_whole_rebind_until_receipt_without_replay(self):
        self.create("due")
        self.create("pending", due=DUE + 600)
        self.old.pulse("zalo", DUE, enabled=True)
        claim = self.old.claim("zalo", DUE)
        self.assertTrue(self.old.begin_send(claim, DUE, OLD, REQUEST))
        new = Store(self.base, zalo_binding=NEW)
        with self.assertRaisesRegex(StoreError, "^delivery_pending$"):
            new.rebind(OLD, now=DUE + 1)
        self.assertEqual(set(self.bindings().values()), {OLD})
        self.assertEqual(new.status(DUE + 1)["sending"], 1)
        self.assertTrue(self.old.finish(claim, DUE + 2, "accepted", "200"))
        self.assertEqual(new.rebind(OLD, now=DUE + 3), 2)
        self.assertEqual(set(self.bindings().values()), {NEW})
        self.assertIsNone(new.claim("zalo", DUE + 4))
