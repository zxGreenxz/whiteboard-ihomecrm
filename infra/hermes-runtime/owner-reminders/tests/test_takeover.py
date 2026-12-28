"""Offline tests with two SQLite writers, a real watermark and synthetic host grants."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import tempfile
from threading import Barrier
import unittest
from unittest.mock import patch

from plugin import runtime
from plugin.store import HEARTBEAT_TIMEOUT, LEASE, RECEIPT_TIMEOUT, TTL, Store, StoreError


NOW, DAY = 1_799_031_540, 86400
DUE = NOW + 300
ZALO, PUSH, NEW = "a"*64, "b"*64, "c"*64
REQUEST = "d"*64


class Takeover(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve() / "ledger"
        self.z = Store(self.base, zalo_binding=ZALO, push_binding=PUSH)
        self.p = Store(self.base, zalo_binding=ZALO, push_binding=PUSH, create=False)
        info = self.z.path.stat()
        self.permits = {channel: dict(version=2, channel=channel, binding=binding,
                                      database=f"{info.st_dev}/{info.st_ino}", enabled_since=NOW, grant_id="e"*64)
                        for channel, binding in self.p.bindings.items()}
        self.mark = self.base / runtime.WATERMARK
        self.mark.write_text(json.dumps(runtime._mark(self.permits["push"], 0)), encoding="ascii")
        self.mark.chmod(0o600)
        self.enterContext(patch.object(runtime, "_permit", side_effect=self.permit))
        for channel, store in (("zalo", self.z), ("push", self.p)):
            store.guard_channel = channel
            self.assertTrue(runtime._arm(store, channel))
        self.posts = [0, 0]

    def permit(self, channel, binding, path):
        grant = self.permits.get(channel)
        if not grant or grant["binding"] != binding or path != self.z.path:
            raise FileNotFoundError
        return dict(grant)

    def create(self, key="create", policy="fallback", **kwargs):
        return self.z.command(key, "create", now=NOW, title="Riêng", due_at=DUE, policy=policy, **kwargs)

    def edit(self, store, row, action, at, **fields):
        return store.command(f"{row['code']}-{action}-{row['revision']}", action, now=at,
                             code=row["code"], revision=row["revision"], **fields)

    def states(self):
        with self.p._transaction(read=True) as db:
            return dict(db.execute("SELECT channel,state FROM outbox ORDER BY id"))

    def pulse(self, store, now, enabled=True):
        store.pulse(store.guard_channel, now, enabled=enabled, enabled_since=store.enabled_since)

    def push(self, now):
        self.pulse(self.p, now)
        return self.p.claim("push", now)

    def deliver(self, store, claim, now):
        self.assertTrue(store.begin_send(claim, now, claim.binding, REQUEST))
        self.assertTrue(store.authorized(claim, now, REQUEST))
        if claim.channel == "zalo":
            self.posts[0] += 1
            self.assertTrue(store.finish(claim, now, "accepted", "receipt"))
        else:
            self.posts[1] += 1
            self.assertTrue(store.finish(claim, now, "relay_accepted"))

    def test_dead_before_due_one_standby_after_strict_timeout(self):
        self.create()
        self.pulse(self.z, DUE-HEARTBEAT_TIMEOUT)
        self.assertIsNone(self.push(DUE-1))
        self.assertIsNone(self.push(DUE))
        standby = self.push(DUE+1)
        self.assertEqual(self.states(), {"zalo": "cancelled", "push": "claimed"})
        self.pulse(self.z, DUE+2)
        self.assertIsNone(self.z.claim("zalo", DUE+2))
        self.deliver(self.p, standby, DUE+2)
        self.assertIsNone(self.push(DUE+3))
        self.assertEqual(self.posts, [0, 1])

    def test_pending_send_dies_unknown_never_transfers_or_retries(self):
        self.create()
        self.pulse(self.z, DUE)
        claim = self.z.claim("zalo", DUE)
        self.assertTrue(self.z.begin_send(claim, DUE, ZALO, REQUEST))
        self.assertIsNone(self.push(DUE+HEARTBEAT_TIMEOUT+1))
        self.assertEqual(self.states()["zalo"], "sending")
        self.assertIsNone(self.push(DUE+RECEIPT_TIMEOUT))
        self.assertEqual(self.states()["zalo"], "unknown")
        self.pulse(self.z, DUE+RECEIPT_TIMEOUT+1)
        self.assertIsNone(self.z.claim("zalo", DUE+RECEIPT_TIMEOUT+1))
        self.assertEqual(self.posts, [0, 0])

    def test_recovery_competes_for_one_delivery(self):
        self.create()
        self.pulse(self.z, DUE-100)
        self.pulse(self.p, DUE)
        barrier = Barrier(2, timeout=10)

        def race(store):
            barrier.wait()
            if store is self.z:
                self.pulse(self.z, DUE)
            return store.claim(store.guard_channel, DUE)

        workers = [self.z, self.p]
        with ThreadPoolExecutor(max_workers=2) as pool:
            claims = list(pool.map(race, workers))
        self.assertEqual(sum(c is not None for c in claims), 1)
        for store, claim in zip(workers, claims):
            if claim:
                self.deliver(store, claim, DUE+1)
        self.assertIsNone(self.push(DUE+2))
        self.assertIsNone(self.z.claim("zalo", DUE+2))
        self.assertEqual(sum(self.posts), 1)

    def test_transaction_failure_rolls_back_both_rows(self):
        self.create()
        self.pulse(self.z, DUE-100)
        self.pulse(self.p, DUE)
        with patch("plugin.store.secrets.token_hex", side_effect=RuntimeError("simulated interruption")):
            with self.assertRaises(RuntimeError):
                self.p.claim("push", DUE)
        self.assertEqual(self.states(), {"zalo": "waiting", "push": "held"})
        self.deliver(self.p, self.push(DUE+1), DUE+1)
        self.assertEqual(self.posts, [0, 1])

    def test_expired_unsent_lease_only(self):
        self.create()
        self.pulse(self.z, DUE-HEARTBEAT_TIMEOUT)
        primary = self.z.claim("zalo", DUE)
        self.assertIsNone(self.push(DUE+1))
        standby = self.push(DUE+LEASE)
        self.assertFalse(self.z.begin_send(primary, DUE+LEASE, ZALO, REQUEST))
        self.deliver(self.p, standby, DUE+LEASE)
        self.assertEqual(self.posts, [0, 1])

    def test_no_heartbeat_disabled_foreign_or_expired_never_promotes(self):
        self.create()
        self.assertIsNone(self.push(DUE))
        self.pulse(self.z, DUE-150, enabled=False)
        self.assertIsNone(self.push(DUE))
        foreign = Store(self.base, zalo_binding=NEW, push_binding=PUSH)
        foreign.pulse("zalo", DUE-120, enabled=True)
        self.assertIsNone(self.push(DUE))
        self.pulse(self.z, DUE-100)
        self.assertIsNone(self.p.claim("push", DUE+HEARTBEAT_TIMEOUT+1))
        self.assertIsNone(self.push(DUE+TTL))
        self.assertEqual(self.states(), {"zalo": "expired", "push": "expired"})
        self.assertEqual(self.posts, [0, 0])

    def test_either_permit_revoked_replaced_or_reissued_after_last_beat(self):
        self.create()
        self.pulse(self.z, DUE-100)
        for channel in ("zalo", "push"):
            permit = self.permits.pop(channel)
            self.assertIsNone(self.push(DUE))
            self.permits[channel] = dict(permit, grant_id="f"*64)
            self.assertIsNone(self.push(DUE))
            self.permits[channel] = dict(permit, enabled_since=DUE-50)
            self.assertIsNone(self.push(DUE))
            self.permits[channel] = permit
        self.mark.unlink()
        self.assertIsNone(self.push(DUE))
        self.assertEqual(self.states(), {"zalo": "waiting", "push": "held"})
        self.assertEqual(self.posts, [0, 0])

    def test_stop_after_takeover_before_commit_before_post_and_on_retry(self):
        self.create()
        self.pulse(self.z, DUE-100)
        standby = self.push(DUE)
        permit = self.permits.pop("zalo")
        self.assertFalse(self.p.begin_send(standby, DUE, PUSH, REQUEST))
        self.assertEqual(self.p.sequence(), 0)
        self.permits["zalo"] = permit
        self.assertTrue(self.p.begin_send(standby, DUE+1, PUSH, REQUEST))
        del self.permits["zalo"]
        self.assertFalse(self.p.authorized(standby, DUE+1, REQUEST))
        self.assertTrue(self.p.finish(standby, DUE+1, "not_attempted"))
        retry = self.push(DUE+20)
        self.assertFalse(self.p.begin_send(retry, DUE+20, PUSH, REQUEST))
        self.assertEqual(self.posts, [0, 0])

    def test_disabled_release_or_previous_request_is_not_a_clean_wait(self):
        for outcome in ("disabled", "busy", "not_attempted"):
            task = self.create(outcome)
            self.pulse(self.p, DUE-HEARTBEAT_TIMEOUT-1)
            self.pulse(self.z, DUE)
            claim = self.z.claim("zalo", DUE)
            if outcome == "disabled":
                self.z.release(claim, DUE, outcome)
            else:
                self.assertTrue(self.z.begin_send(claim, DUE, ZALO, REQUEST))
                self.z.finish(claim, DUE, outcome)
            self.assertIsNone(self.push(DUE+100))
            self.assertEqual(self.states(), {"zalo": "waiting", "push": "held"})
            self.edit(self.z, task, "cancel", DUE+101)

    def test_replaced_phone_does_not_consume_primary(self):
        self.create()
        self.pulse(self.z, DUE-120)
        changed = Store(self.base, zalo_binding=ZALO, push_binding=NEW)
        changed.pulse("push", DUE, enabled=True)
        self.assertIsNone(changed.claim("push", DUE))
        self.assertEqual(self.states(), {"zalo": "waiting", "push": "blocked"})
        self.pulse(self.z, DUE+1)
        self.deliver(self.z, self.z.claim("zalo", DUE+1), DUE+1)
        self.assertEqual(self.posts, [1, 0])

    def test_guarded_push_missing_host_fence_never_takes_over(self):
        self.create()
        self.pulse(self.z, DUE-120)
        self.p.guard_before_send = None
        self.assertIsNone(self.push(DUE))
        self.assertEqual(self.states(), {"zalo": "waiting", "push": "held"})

    def test_only_approved_channels_can_still_send_after_phone_replacement(self):
        task = self.create(policy="both")
        changed = Store(self.base, zalo_binding=ZALO, push_binding=NEW)
        revised = self.edit(changed, task, "snooze", DUE, minutes=1)
        self.assertTrue(revised["needs_rebind"])
        self.assertEqual(self.states(), {"zalo": "waiting", "push": "blocked"})
        self.pulse(self.z, DUE+60)
        self.deliver(self.z, self.z.claim("zalo", DUE+60), DUE+60)
        self.assertIsNone(self.push(DUE+60))
        changed.pulse("push", DUE+60, enabled=True)
        self.assertIsNone(changed.claim("push", DUE+60))
        self.assertEqual(self.posts, [1, 0])

    def test_only_push_may_record_terminal_relay_refusal(self):
        self.create(policy="both")
        self.pulse(self.z, DUE)
        primary = self.z.claim("zalo", DUE)
        self.assertTrue(self.z.begin_send(primary, DUE, ZALO, REQUEST))
        with self.assertRaises(StoreError):
            self.z.finish(primary, DUE, "relay_refused")
        self.z.finish(primary, DUE, "accepted", "receipt")
        del self.permits["zalo"]  # Independent "both" deliveries do not require a takeover.
        claim = self.push(DUE)
        self.assertTrue(self.p.begin_send(claim, DUE, PUSH, REQUEST))
        self.assertTrue(self.p.finish(claim, DUE+1, "relay_refused"))
        self.assertIsNone(self.push(DUE+20))
        self.assertEqual(self.states(), {"zalo": "accepted", "push": "blocked"})
        self.assertEqual(self.p.attention()[0]["reason"], "relay_refused")

    def test_phone_change_keeps_schedule_editable_but_blocks_delivery_to_both_phones(self):
        changed = Store(self.base, zalo_binding=ZALO, push_binding=NEW)
        cases = [("move", {"due_at": DUE+60}), ("snooze", {"minutes": 5}),
                 ("reschedule", {"due_at": DUE+120, "rule": {}}), ("resume", {})]
        for action, fields in cases:
            with self.subTest(action=action):
                task = self.create(action, policy="push")
                if action == "resume":
                    task = self.edit(self.z, task, "pause", NOW+1)
                updated = self.edit(changed, task, action, NOW+2, **fields)
                self.assertTrue(updated["needs_rebind"])
                self.assertEqual(updated["status"], "active")
                self.assertIsNone(self.push(updated["due_at"]))
                changed.pulse("push", updated["due_at"], enabled=True)
                self.assertIsNone(changed.claim("push", updated["due_at"]))
        self.assertEqual(changed.status(DUE+301)["blocked"], len(cases))
        self.assertEqual({r["reason"] for r in changed.attention()}, {"stale_binding"})

    def test_paused_explicit_channel_rebind_enqueues_nothing_until_resume(self):
        changed = Store(self.base, zalo_binding=ZALO, push_binding=NEW)
        task = self.create(policy="push", rule={"kind": "daily"})
        paused = self.edit(self.z, task, "pause", NOW+1)
        updated = self.edit(changed, paused, "channel", DUE+1, policy="push")
        self.assertEqual(updated["status"], "paused")
        self.assertFalse(updated["needs_rebind"])
        self.assertEqual(self.states(), {"push": "cancelled"})
        resumed = self.edit(changed, updated, "resume", DUE+2)
        self.assertEqual(resumed["due_at"], DUE+DAY)
        changed.pulse("push", DUE+DAY, enabled=True)
        self.assertEqual(changed.claim("push", DUE+DAY).binding, NEW)

    def test_due_recurring_slot_stays_on_original_channel_through_snooze(self):
        for action in ("skip", "done"):
            task = self.create(action, policy="zalo", rule={"kind": "daily"})
            with self.assertRaisesRegex(StoreError, "channel_change_locked"):
                self.edit(self.z, task, "channel", DUE, policy="push")
            delayed = self.edit(self.z, task, "snooze", DUE, minutes=10)
            with self.assertRaisesRegex(StoreError, "channel_change_locked"):
                self.edit(self.z, delayed, "channel", DUE+1, policy="push")
            self.assertEqual(self.z.get(task["code"]), delayed)
            following = self.edit(self.z, delayed, action, DUE+2)
            updated = self.edit(self.z, following, "channel", DUE+3, policy="push")
            self.assertEqual((updated["due_at"], updated["policy"]), (DUE+DAY, "push"))
