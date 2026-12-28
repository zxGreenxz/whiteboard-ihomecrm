"""No provider, credentials, Hermes home, worker or HTTP connection required."""
import asyncio
import dataclasses
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch

from mobile import dispatcher as worker
from plugin.store import Store, StoreError

DUE = 1_799_032_800
Z, P = "1"*64, "2"*64


class FakeRelay:
    def __init__(self):
        self.enrolled = P
        self.calls, self.posts = [], []
        self.answer = "relay_accepted"
        self.preflight = lambda: None

    def binding(self):
        if not self.enrolled:
            raise ValueError("not paired")
        return self.enrolled

    def send(self, request_id, binding, authorized):
        self.calls.append(request_id)
        self.preflight()
        if binding != self.enrolled or not authorized():
            return "not_attempted"
        self.posts.append(request_id)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


class PushTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.home = Path(t.name).resolve() / ".hermes/profiles/owner"
        self.base = self.home / "plugin-data/ihome-owner-reminders"
        self.gateway = Store(self.base, zalo_binding=Z, push_binding=P)
        self.gateway.guard_channel = "zalo"
        self.gateway.guard_before_send = lambda seq: None
        self.live = self.open_push()
        self.relay = FakeRelay()
        self.on, self.now = True, DUE
        self.enterContext(patch.object(worker, "_current", side_effect=lambda home: (self.live, self.on)))
        self.enterContext(patch.object(worker, "_now", side_effect=lambda: self.now))

    def open_push(self, zalo=Z, push=P):
        store = Store(self.base, zalo_binding=zalo, push_binding=push, create=False)
        store.guard_channel = "push"
        store.guard_before_send = lambda seq: None
        store.grant_id = "a"*64
        return store

    async def asyncTearDown(self):
        await asyncio.get_running_loop().shutdown_default_executor()

    def create(self, policy="push", key="x"):
        self.task = self.gateway.command(key, "create", now=self.now-1, title="Chỉ đọc trong sổ",
                                         due_at=self.now, policy=policy, private=False)
        self.gateway.pulse("zalo", self.now, enabled=True)
        self.refresh()
        return self.task

    def refresh(self):
        return worker._refresh(self.home, self.relay)

    async def attempt(self, store=None):
        return await worker.dispatch(self.home, self.relay, store or self.live)

    def states(self):
        with self.gateway._transaction(read=True) as db:
            return dict(db.execute("SELECT channel,state FROM outbox"))

    async def test_only_own_channel_and_one_request_for_multiple_consumers(self):
        self.create("both")
        self.assertIsNone(self.live.claim("zalo", DUE))
        self.assertIsNone(self.gateway.claim("push", DUE))
        with self.assertRaisesRegex(StoreError, "wrong_channel"):
            self.live.pulse("zalo", DUE, enabled=False)
        claim = self.gateway.claim("zalo", DUE)
        self.assertFalse(self.live.release(claim, DUE, "offline"))
        self.assertFalse(self.live.begin_send(claim, DUE, Z, "9"*64))
        self.assertFalse(self.live.finish(claim, DUE, "unknown"))
        results = await asyncio.gather(self.attempt(), self.attempt(self.open_push()))
        self.assertCountEqual(results, [None, "relay_accepted"])
        self.assertEqual(self.states(), {"zalo": "claimed", "push": "relay_accepted"})
        self.assertEqual(len(self.relay.posts), 1)
        self.assertEqual(self.live.sequence(), 1)

    async def test_offline_selects_only_live_standby_atomically(self):
        self.create("fallback")
        self.assertIsNone(await self.attempt())
        primary = self.gateway.claim("zalo", DUE)
        self.assertFalse(self.gateway.release(dataclasses.replace(primary, anchor="other"), DUE, "offline"))
        self.assertEqual(self.states(), {"zalo": "claimed", "push": "held"})
        self.assertTrue(self.gateway.release(primary, DUE+1, "offline"))
        self.assertFalse(self.gateway.release(primary, DUE+2, "offline"))
        self.now += 2
        self.assertEqual(await self.attempt(), "relay_accepted")
        self.assertEqual(self.states(), {"zalo": "cancelled", "push": "relay_accepted"})
        self.assertIsNone(self.gateway.claim("zalo", DUE+20))
        self.assertIsNone(await self.attempt())
        self.assertEqual(len(self.relay.posts), 1)

    async def test_unproven_zalo_result_never_selects_standby(self):
        self.create("fallback")
        claim = self.gateway.claim("zalo", DUE)
        self.assertTrue(self.gateway.begin_send(claim, DUE, Z, "d"*64))
        self.assertTrue(self.gateway.finish(claim, DUE, "unknown"))
        self.assertIsNone(await self.attempt())
        self.assertEqual(self.states(), {"zalo": "unknown", "push": "cancelled"})
        self.assertEqual(self.relay.posts, [])

    async def test_stale_standby_heartbeat_keeps_primary(self):
        self.create("fallback")
        self.now += 91
        self.gateway.pulse("zalo", self.now, enabled=True)
        self.gateway.release(self.gateway.claim("zalo", self.now), self.now, "offline")
        self.assertEqual(self.states(), {"zalo": "waiting", "push": "held"})
        self.refresh()
        self.assertIsNone(await self.attempt())

    async def test_mismatched_standby_and_removed_grant_keep_primary(self):
        self.create("fallback")
        for customer, channel in [(Z, "b"*64), ("f"*64, P)]:
            stale = self.open_push(customer, channel)
            stale.pulse("push", self.now, enabled=True)
            self.gateway.release(self.gateway.claim("zalo", self.now), self.now, "offline")
            self.assertEqual(self.states(), {"zalo": "waiting", "push": "held"})
            self.now += 11
        self.refresh()
        self.gateway.release(self.gateway.claim("zalo", self.now), self.now, "disabled")
        self.assertEqual(self.states(), {"zalo": "waiting", "push": "held"})
        self.assertEqual(self.relay.posts, [])

    async def test_held_primary_expired_lease_cannot_handoff(self):
        self.create("fallback")
        claim = self.gateway.claim("zalo", DUE)
        self.assertFalse(self.gateway.release(claim, DUE+16, "offline"))
        self.assertIsNone(self.live.claim("push", DUE+16))
        self.assertIsNotNone(self.gateway.claim("zalo", DUE+16))

    async def test_push_lease_outlasts_network_bound_and_no_resend_after_start(self):
        self.create()
        claim = self.live.claim("push", DUE)
        self.assertIsNone(self.live.claim("push", DUE+worker._POST_LIMIT+1))
        self.assertTrue(self.live.begin_send(claim, DUE+28, P, "7"*64))
        self.assertIsNone(self.live.claim("push", DUE+60))
        self.live.pulse("push", DUE+150, enabled=True)
        self.assertEqual(self.states()["push"], "unknown")

    async def test_no_automatic_retry_after_timeout_or_private_error(self):
        self.create()
        self.relay.answer = TimeoutError("never expose")
        with self.assertLogs(worker._LOG, level="WARNING") as logs:
            self.assertEqual(await self.attempt(), "unknown")
        self.assertNotIn("never expose", str(logs.output))
        self.now += 60
        self.assertIsNone(await self.attempt())
        self.assertEqual(len(self.relay.posts), 1)

    async def test_pre_connect_failure_reuses_id_but_a_new_occurrence_gets_its_own_id(self):
        self.create()
        self.relay.answer = "unavailable"
        self.assertEqual(await self.attempt(), "unavailable")
        self.assertIsNone(await self.attempt())
        self.now += 16
        self.relay.answer = "relay_accepted"
        self.assertEqual(await self.attempt(), "relay_accepted")
        self.create(key="two")
        self.assertEqual(await self.attempt(), "relay_accepted")
        a, b, c = self.relay.calls
        self.assertEqual(a, b)
        self.assertNotEqual(b, c)
        self.assertRegex(a, r"^[a-f0-9]{64}$")

    async def test_zero_devices_and_muted_are_terminal_and_visible(self):
        for outcome in ("no_device", "suppressed"):
            self.create(key=outcome)
            self.relay.answer = outcome
            self.assertEqual(await self.attempt(), outcome)
            self.assertEqual(self.live.status(self.now)[outcome], 1)
            self.now += 16
            self.assertIsNone(await self.attempt())
        self.assertEqual({r["state"] for r in self.gateway.attention()}, {"suppressed", "no_device"})

    async def test_relay_denied_has_no_unknown_outcome_and_no_retry(self):
        self.create()
        self.relay.answer = "relay_refused"
        self.assertEqual(await self.attempt(), "relay_refused")
        entry, = self.gateway.attention()
        self.assertEqual((entry["state"], entry["reason"]), ("blocked", "relay_refused"))
        self.assertEqual(self.gateway.status(self.now)["unknown"], 0)
        self.now += 16
        self.assertIsNone(await self.attempt())
        self.assertEqual(len(self.relay.calls), 1)

    async def test_unpaired_disabled_or_replaced_before_claim(self):
        self.create()
        self.relay.enrolled = ""
        self.assertIsNone(self.refresh())
        self.relay.enrolled = P
        self.now += 1
        self.assertTrue(self.refresh())
        self.assertIsNone(await self.attempt())
        self.assertEqual(self.states(), {"push": "expired"})
        self.create(key="two")
        self.relay.enrolled = "b"*64
        self.assertIsNone(await self.attempt())
        self.assertEqual(self.relay.calls, [])

    async def test_grant_withdrawn_before_commit(self):
        self.create()
        self.on = False
        self.assertIsNone(await self.attempt())
        self.assertEqual(self.relay.calls, [])
        self.assertEqual(self.live.sequence(), 0)

    async def test_grant_replaced_after_commit(self):
        self.create()
        def change():
            self.live = self.open_push()
            self.live.grant_id = "b"*64
        self.relay.preflight = change
        self.assertEqual(await self.attempt(), "not_attempted")
        self.assertEqual(self.relay.posts, [])

    async def test_cancel_due_task_during_preparation_prevents_post(self):
        task = self.create()
        self.relay.preflight = lambda: self.gateway.command("cancel", "cancel", code=task["code"],
                                                            revision=task["revision"], now=self.now)
        self.assertEqual(await self.attempt(), "not_attempted")
        self.assertEqual(self.relay.posts, [])
        self.assertEqual(self.states()["push"], "cancelled")

    async def test_cancellation_during_transport_does_not_reissue_or_mark_accepted(self):
        self.create()
        started, done = threading.Event(), threading.Event()
        def blocked(request_id, binding, authorized):
            self.assertTrue(authorized())
            self.relay.posts.append(request_id)
            started.set()
            done.wait(5)
            return "relay_accepted"
        self.relay.send = blocked
        pending = asyncio.create_task(self.attempt())
        try:
            self.assertTrue(await asyncio.to_thread(started.wait, 4))
            pending.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await pending
            self.assertEqual(self.states(), {"push": "unknown"})
            self.now += 31
            self.assertIsNone(await self.attempt())
            self.assertEqual(len(self.relay.posts), 1)
        finally:
            done.set()

    async def test_transient_storage_error_does_not_consume_a_due_push(self):
        self.create()
        with patch.object(self.relay, "binding", side_effect=OSError()):
            with self.assertRaises(OSError):
                self.refresh()
        self.assertEqual(self.states(), {"push": "waiting"})
        self.now += 10
        self.assertTrue(self.refresh())
        self.assertEqual(await self.attempt(), "relay_accepted")

    async def test_no_delivery_after_automatic_stop_and_stale_watchdog(self):
        self.on = False
        self.create()
        stop = asyncio.Event()
        with (patch.object(worker.runtime, "checked_home", return_value=self.home),
              patch.object(worker, "Relay", return_value=self.relay), patch.object(worker, "_POLL", 0.01)):
            task = asyncio.create_task(worker.serve(stop))
            await asyncio.sleep(0.06)
            stop.set()
            await asyncio.wait_for(task, 3)
        self.assertEqual(self.relay.calls, [])
        self.assertFalse(self.live.status(self.now+91)["channels"]["push"]["alive"])

    async def test_busy_after_post_retries_only_the_receipt(self):
        self.create()
        original = self.live.finish
        def first_busy(*args):
            if self.live.finish.call_count == 1:
                error = sqlite3.OperationalError("busy")
                error.sqlite_errorcode = sqlite3.SQLITE_BUSY
                raise error
            return original(*args)
        with patch.object(self.live, "finish", side_effect=first_busy) as finish:
            self.assertEqual(await self.attempt(), "relay_accepted")
            self.assertEqual(finish.call_count, 2)
        self.assertEqual(len(self.relay.posts), 1)
