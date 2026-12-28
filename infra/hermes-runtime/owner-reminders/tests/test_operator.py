import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ops.rebind import rotate
from plugin.runtime import NAME
from plugin.store import Store, StoreError


class RebindTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        directory = Path(tmp.name).resolve()
        self.home = directory / ".hermes/profiles/owner"
        self.home.mkdir(mode=0o700, parents=True)
        self.previous = directory / "old.json"
        self.current = self.home / "plugins" / NAME / "owner.json"
        self.current.parent.mkdir(parents=True)
        for path, digest in ((self.previous, "a"*64), (self.current, "b"*64)):
            path.write_text(json.dumps(dict(version=1, profile="owner", zalo=digest, push="")), encoding="utf8")
            path.chmod(0o600)
        self.base = self.home / "plugin-data" / NAME
        self.store = Store(self.base, zalo_binding="a"*64)
        self.store.command("old", "create", now=8000, title="Fixture", due_at=9000)
        self.permits = directory / "permits"
        self.permits.mkdir()
        p = patch("ops.rebind.PERMITS", self.permits)
        p.start()
        self.addCleanup(p.stop)

    def test_two_step_requires_current_snapshot_and_withdrawn_permits(self):
        plan = rotate(self.home, self.previous, 8100)
        self.assertEqual(plan["open"], 1)
        self.assertFalse(plan["apply"])
        self.store.command("more", "create", now=8200, title="Fixture 2", due_at=9010)
        with self.assertRaisesRegex(StoreError, "stale_plan"):
            rotate(self.home, self.previous, 8300, apply=True, expect=plan["expect"])
        fresh = rotate(self.home, self.previous, 8300)
        permit = self.permits / "zalo.json"
        permit.touch()
        with self.assertRaisesRegex(StoreError, "armed"):
            rotate(self.home, self.previous, 8400, apply=True, expect=fresh["expect"])
        permit.unlink()
        result = rotate(self.home, self.previous, 8500, apply=True, expect=fresh["expect"])
        self.assertEqual(result, {"changed": 2, "delivery": "off", "apply": True})
        self.assertEqual(rotate(self.home, self.previous, 8510)["open"], 0)

    def test_refuses_recent_heartbeat(self):
        self.store.pulse("zalo", 8499, enabled=False)
        with self.assertRaisesRegex(StoreError, "recent_heartbeat"):
            rotate(self.home, self.previous, 8500)

    def test_invalid_guard_row_count_or_value_rejected(self):
        for sql in ("INSERT INTO guard(seq) VALUES(2)", "DELETE FROM guard",
                    "INSERT INTO guard(seq) VALUES(-1)", "UPDATE guard SET seq=0.5"):
            with self.subTest(sql=sql):
                with self.store._transaction() as db:
                    db.execute(sql)
                with self.assertRaisesRegex(StoreError, "invalid_sequence"):
                    self.store.sequence()

    def test_precommit_guard_refuses_failed_counter_without_side_effect(self):
        self.store.pulse("zalo", 9000, enabled=True)
        claim = self.store.claim("zalo", 9000)
        self.store.guard_channel = "push"
        self.store.guard_before_send = lambda seq: None
        self.assertFalse(self.store.begin_send(claim, 9000, "a"*64, "c"*64))
        self.store.guard_channel = "zalo"
        self.store.guard_before_send = None
        self.assertFalse(self.store.begin_send(claim, 9000, "a"*64, "c"*64))

        def fail(seq):
            raise StoreError("marker_lost")

        self.store.guard_before_send = fail
        with self.assertRaisesRegex(StoreError, "marker_lost"):
            self.store.begin_send(claim, 9000, "a"*64, "c"*64)
        self.assertEqual(self.store.sequence(), 0)
        self.assertEqual(self.store.status(9000)["sending"], 0)
