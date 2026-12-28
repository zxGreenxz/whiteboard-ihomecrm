"""Operator-only reconciliation of one synthetic attempt. No delivery adapters."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr, redirect_stdout
import io
import json
from pathlib import Path
import tempfile
from threading import Barrier
import unittest
from unittest.mock import patch

from ops import reconcile as operator
from plugin.runtime import NAME
from plugin.store import Store, StoreError


ZALO, PUSH, REQUEST = "a" * 64, "b" * 64, "c" * 64
DUE = 1_800_000_000
NOW = DUE + 250
TITLE = "Nội dung cá nhân thử nghiệm"


class ReconcileTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.home = root / ".hermes" / "profiles" / "owner"
        self.home.mkdir(parents=True, mode=0o700)
        self.enrollment = self.home / "plugins" / NAME / "owner.json"
        self.enrollment.parent.mkdir(parents=True)
        self.enroll(ZALO)
        self.permits = root / "permits"
        self.permits.mkdir()
        guard = patch.object(operator, "PERMITS", self.permits)
        guard.start()
        self.addCleanup(guard.stop)
        self.base = self.home / "plugin-data" / NAME
        self.store = Store(self.base, zalo_binding=ZALO, push_binding=PUSH)

    def enroll(self, binding):
        self.enrollment.write_text(json.dumps(dict(version=1, profile="owner", zalo=binding, push=PUSH)))
        self.enrollment.chmod(0o600)

    def start(self, key="one", at=DUE, *, policy="zalo", request=REQUEST):
        channel = "push" if policy == "push" else "zalo"
        task = self.store.command(key, "create", now=at - 10, title=TITLE, due_at=at, policy=policy)
        self.store.pulse(channel, at, enabled=True)
        claim = self.store.claim(channel, at)
        self.assertTrue(self.store.begin_send(claim, at, claim.binding, request))
        return task["code"], claim

    def unknown(self, *, watchdog=False, policy="zalo"):
        self.code, claim = self.start(policy=policy)
        if watchdog:
            self.store.pulse(claim.channel, DUE + 120, enabled=False)
        else:
            self.assertTrue(self.store.finish(claim, DUE + 1, "unknown"))
        self.assertEqual(self.store.status(NOW)["unknown"], 1)
        return claim

    def decide(self, **changes):
        args = dict(home=self.home, code=self.code, request_id=REQUEST, channel="zalo",
                    outcome="delivered", now=NOW)
        return operator.reconcile(**(args | changes))

    def rows(self):
        with self.store._transaction(read=True) as db:
            return [dict(row) for row in db.execute("SELECT * FROM outbox ORDER BY id")]

    def test_dry_run_and_apply_only_record_a_decision_and_never_release_fallback(self):
        self.unknown(policy="fallback")
        before = self.rows()
        sequence = self.store.sequence()
        snapshot = self.store.get(self.code)
        plan = self.decide()
        self.assertFalse(plan["apply"])
        self.assertRegex(plan["expect"], "^[0-9a-f]{64}$")
        self.assertEqual(self.rows(), before)
        self.assertEqual(self.decide(now=NOW + 1), plan)
        applied = self.decide(now=NOW + 2, apply=True, expect=plan["expect"])
        self.assertEqual(applied["changed"], 1)
        self.assertEqual(self.rows(), [
            row | dict(state="reconciled_yes", reason="operator", touched=NOW + 2, token=None, lease=None)
            if row["channel"] == "zalo" else row for row in before])
        self.assertEqual(self.store.get(self.code), snapshot)
        self.assertEqual(self.store.sequence(), sequence)
        self.assertEqual(self.store.status(NOW + 2)["unknown"], 0)
        self.assertFalse(self.store.attention())
        for channel in ("zalo", "push"):
            self.store.pulse(channel, NOW + 3, enabled=True)
            self.assertIsNone(self.store.claim(channel, NOW + 3))

    def test_watchdog_token_cannot_apply_a_late_ack_after_manual_resolution(self):
        claim = self.unknown(watchdog=True)
        self.assertEqual(self.rows()[0]["token"], claim.token)
        plan = self.decide(outcome="not_delivered")
        self.decide(outcome="not_delivered", apply=True, expect=plan["expect"])
        self.assertFalse(self.store.finish(claim, NOW + 1, "accepted", "20000"))
        self.assertIsNone(self.store.by_reply("20000"))
        row = self.rows()[0]
        self.assertEqual((row["state"], row["reason"], row["request_id"]), ("reconciled_no", "operator", REQUEST))
        self.assertEqual((row["token"], row["lease"], row["receipt"]), (None, None, None))
        with self.assertRaisesRegex(StoreError, "not_unknown"):
            self.decide(outcome="not_delivered", apply=True, expect=plan["expect"])

    def test_real_late_ack_before_apply_wins_and_is_preserved(self):
        claim = self.unknown(watchdog=True)
        plan = self.decide()
        self.assertTrue(self.store.finish(claim, NOW + 1, "accepted", "20001"))
        before = self.rows()
        with self.assertRaisesRegex(StoreError, "not_unknown"):
            self.decide(now=NOW + 2, apply=True, expect=plan["expect"])
        self.assertEqual(self.rows(), before)
        self.assertEqual(self.store.by_reply("20001")["code"], self.code)

    def test_push_is_a_separate_channel_and_never_becomes_a_relay_ack(self):
        self.unknown(policy="push")
        with self.assertRaisesRegex(StoreError, "wrong_target"):
            self.decide()
        plan = self.decide(channel="push")
        self.decide(channel="push", apply=True, expect=plan["expect"])
        row = self.rows()[0]
        self.assertEqual((row["channel"], row["state"], row["receipt"]), ("push", "reconciled_yes", None))

    def test_exact_target_only_and_duplicate_id_even_on_another_channel_refused(self):
        self.unknown()
        for changes in ({"code": self.code.lower()}, {"request_id": REQUEST[:-1]},
                        {"code": "CN-00000000" if self.code != "CN-00000000" else "CN-FFFFFFFF"},
                        {"channel": "push"}, {"channel": "both"}, {"request_id": "d" * 64},
                        {"outcome": "accepted"}, {"home": self.home.parent}):
            with self.subTest(changes=changes), self.assertRaises(StoreError):
                self.decide(**changes)
        token = self.decide()["expect"]
        _, duplicate = self.start("two", DUE + 20, policy="push")
        self.assertTrue(self.store.finish(duplicate, DUE + 21, "unknown"))
        before = self.rows()
        with self.assertRaisesRegex(StoreError, "ambiguous_or_missing_request"):
            self.decide(apply=True, expect=token)
        self.assertEqual(self.rows(), before)

    def test_plan_binds_outcome_attempt_and_enrollment(self):
        self.unknown()
        token = self.decide()["expect"]
        for changes in ({"expect": None}, {"expect": "0" * 64},
                        {"expect": token, "outcome": "not_delivered"}):
            with self.subTest(changes=changes), self.assertRaises(StoreError):
                self.decide(apply=True, **changes)
        with self.store._transaction() as db:
            db.execute("UPDATE outbox SET touched=touched+1")
        with self.assertRaisesRegex(StoreError, "stale_plan"):
            self.decide(apply=True, expect=token)
        fresh = self.decide()["expect"]
        self.enroll("e" * 64)
        with self.assertRaisesRegex(StoreError, "stale_plan"):
            self.decide(apply=True, expect=fresh)
        self.assertEqual(self.rows()[0]["state"], "unknown")

    def test_both_permits_and_heartbeat_checked_again_on_apply(self):
        self.unknown()
        token = self.decide()["expect"]
        for channel in ("zalo", "push"):
            permit = self.permits / (channel + ".json")
            permit.touch()
            with self.assertRaisesRegex(StoreError, "armed"):
                self.decide(apply=True, expect=token)
            permit.unlink()
        self.store.pulse("push", NOW - 119, enabled=False)
        with self.assertRaisesRegex(StoreError, "recent_heartbeat"):
            self.decide(apply=True, expect=token)
        self.assertFalse(self.decide(now=NOW + 1)["apply"])

    def test_sending_anywhere_blocks_even_after_heartbeat_stops(self):
        self.unknown()
        token = self.decide()["expect"]
        self.start("other", DUE + 20, policy="push", request="e" * 64)
        with self.assertRaisesRegex(StoreError, "delivery_pending"):
            self.decide(apply=True, expect=token)
        self.assertCountEqual([r["state"] for r in self.rows()], ["sending", "unknown"])

    def test_permit_reappearing_during_write_rolls_back(self):
        self.unknown()
        token = self.decide()["expect"]
        target = operator._target

        def arm_during_transaction(*args):
            row = target(*args)
            (self.permits / "push.json").touch()
            return row

        with patch.object(operator, "_target", side_effect=arm_during_transaction):
            with self.assertRaisesRegex(StoreError, "armed"):
                self.decide(apply=True, expect=token)
        self.assertEqual(self.rows()[0]["state"], "unknown")

    def test_concurrent_opposing_decisions_only_one_commits(self):
        self.unknown()
        plans = [self.decide(outcome=value) for value in ("delivered", "not_delivered")]
        self.assertNotEqual(plans[0]["expect"], plans[1]["expect"])
        gate = Barrier(2, timeout=10)

        def resolve(plan):
            gate.wait()
            try:
                return self.decide(outcome=plan["outcome"], apply=True, expect=plan["expect"])["state"]
            except StoreError as error:
                return str(error)

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(resolve, plans))
        winner = self.rows()[0]["state"]
        self.assertIn(winner, ("reconciled_yes", "reconciled_no"))
        self.assertCountEqual(results, [winner, "not_unknown"])

    def test_rebind_after_clock_reversal_never_replays_a_reconciled_attempt(self):
        self.unknown()
        plan = self.decide(outcome="not_delivered")
        self.decide(outcome="not_delivered", apply=True, expect=plan["expect"])
        replacement = Store(self.base, zalo_binding="e" * 64, push_binding=PUSH)
        self.assertEqual(replacement.rebind(ZALO, now=DUE - 1), 1)
        replacement.pulse("zalo", DUE, enabled=True)
        self.assertIsNone(replacement.claim("zalo", DUE))
        self.assertEqual([r["state"] for r in self.rows()], ["reconciled_no"])

    def test_cli_redacts_output_including_parse_errors(self):
        self.unknown()
        args = ["--home", str(self.home), "--code", self.code, "--request-id", REQUEST,
                "--channel", "zalo", "--outcome", "delivered"]
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err), patch.object(operator.time, "time", return_value=NOW):
            operator.main(args + ["--dry-run"])
            plan = json.loads(out.getvalue())
            operator.main(args + ["--apply", "--expect", plan["expect"]])
            with self.assertRaises(SystemExit):
                operator.main(args + ["--bad", TITLE])
        self.assertEqual(self.rows()[0]["state"], "reconciled_yes")
        for private in (self.code, str(self.home), TITLE, REQUEST, ZALO, PUSH):
            self.assertNotIn(private, out.getvalue() + err.getvalue())
