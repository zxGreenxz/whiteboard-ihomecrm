"""Offline delivery checks. A real SQLite ledger, a synthetic gateway and no socket."""
import asyncio
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

import plugin
from hook import handler
from plugin import zalo
from plugin.store import Store


DUE = 1_799_031_600
IDENTITY = dict(accountId="12345678-1234-4123-8123-123456789abc", ownUid="111", pairedUid="222",
                mainUid="222", profile="owner", generation="abcdef12-1234-4123-8123-123456789abc")
KEY = "ihome-owner-reminders"


class Adapter:
    platform = "zalo_personal"
    _profile = "owner"
    _paired_uid = "222"
    _generation = IDENTITY["generation"]
    is_connected = True

    def __init__(self):
        self._channel = dict(IDENTITY)
        self._client = object()
        self.channel = {**IDENTITY, "connected": True}
        self.preflights = 0
        self.posts = []
        self.delivered = []
        self.answer = "ok"
        self.after_read = None
        self.started = asyncio.Event()

    async def _request(self, route, body):
        assert route == "/v1/channel" and body == {}
        self.preflights += 1
        if self.channel is None:
            raise ConnectionRefusedError()
        if self.channel == "timeout":
            await asyncio.Event().wait()
        snapshot = dict(self.channel)
        if self.after_read:
            await self.after_read()
        return snapshot

    async def send(self, chat_id, content, reply_to=None):
        self.posts.append((chat_id, content, reply_to))
        self.started.set()
        if self.answer in ("ok", "lost_ack", "stall"):
            self.delivered.append(content)
            if self.answer == "lost_ack":
                raise ConnectionResetError()
            if self.answer == "stall":
                await asyncio.Event().wait()
            return NS(success=True, message_id=str(800 + len(self.delivered)))
        return NS(success=False, error=self.answer, message_id=None)


class ZaloTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve() / "profiles" / "owner"
        self.base = self.home / "plugin-data" / KEY
        self.binding = zalo.binding_digest(IDENTITY)
        self.store = Store(self.base, zalo_binding=self.binding)
        self.task = self.store.command("create", "create", title="Hồ sơ riêng", due_at=DUE, now=DUE-60)
        self.enabled, self.now = True, DUE
        self.adapter = Adapter()
        self.watcher = None
        self.cron = ""
        self.loaded = NS(enabled=True, module=plugin)
        self.runner = NS(_running=True, _draining=False, _primary_profile_name="owner",
                         _authorization_adapter=self.resolve, _spawn_supervised=self.spawn)
        self.mods = {
            "gateway": NS(), "gateway.config": NS(Platform=str),
            "gateway.run": NS(_gateway_runner_ref=lambda: self.runner),
            "gateway.session_context": NS(get_session_env=lambda name, default: self.cron),
            "hermes_constants": NS(get_hermes_home=lambda: self.home, profile_name_for_home=lambda p: p.name),
            "hermes_cli": NS(), "hermes_cli.plugins": NS(get_plugin_manager=lambda: NS(_plugins={KEY: self.loaded})),
        }
        for mock in (patch.dict(sys.modules, self.mods),
                     patch.object(plugin, "__file__", str(self.home / "plugins" / KEY / "__init__.py"), create=True),
                     patch.object(zalo, "_now", lambda: self.now),
                     patch.object(zalo, "_current", lambda home: (self.store, self.enabled))):
            mock.start()
            self.addCleanup(mock.stop)

    async def asyncTearDown(self):
        if self.watcher:
            self.watcher.cancel()
            await asyncio.gather(self.watcher, return_exceptions=True)
        # Cancellation cannot interrupt an in-flight SQLite to_thread call.
        # Each case owns its loop. Drain the workers before removing its DB.
        await asyncio.get_running_loop().shutdown_default_executor()

    def resolve(self, platform, profile):
        self.assertEqual((platform, profile), ("zalo_personal", "owner"))
        return self.adapter

    def spawn(self, factory, name, *, on_spawn):
        self.assertIsNone(self.watcher)
        self.watcher = asyncio.create_task(factory())
        on_spawn(self.watcher)
        return self.watcher

    async def tick(self, after=0):
        self.now = DUE + after
        self.store.pulse("zalo", self.now, enabled=self.enabled)
        await zalo._dispatch(self.runner, self.home, self.store)

    def row(self):
        with closing(sqlite3.connect(self.store.path)) as db:
            db.row_factory = sqlite3.Row
            return db.execute("SELECT * FROM outbox WHERE channel='zalo' ORDER BY id DESC LIMIT 1").fetchone()

    def test_enrollment_validates_all_public_fields(self):
        raw = json.dumps(list(IDENTITY.values()), separators=(",", ":")).encode()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), self.binding)
        self.assertEqual(zalo.binding_digest(self.adapter.channel), self.binding)
        for values in ({"profile": "other"}, {"pairedUid": "333"}, {"mainUid": "333"},
                       {"ownUid": "222"}, {"ownUid": "0"}, {"ownUid": 123},
                       {"accountId": "junk"}, {"generation": ""}):
            with self.subTest(values=values), self.assertRaises(ValueError):
                zalo.binding_digest(IDENTITY | values)

    def standby(self):
        from mobile import dispatcher as mobile

        self.store.command("remove-fixture", "cancel", now=DUE-30, code=self.task["code"], revision=1)
        key = "b"*64
        self.store = Store(self.base, zalo_binding=self.binding, push_binding=key, create=False)
        self.store.guard_channel = "zalo"
        self.store.guard_before_send = lambda seq: None
        self.store.command("backup", "create", title="Cần nhắc", due_at=DUE, now=DUE-30, policy="fallback")
        push = Store(self.base, zalo_binding=self.binding, push_binding=key, create=False)
        push.guard_channel = "push"
        push.guard_before_send = lambda seq: None
        push.grant_id = "c"*64
        self.notifies = []

        def send(request_id, binding, authorized):
            if binding != key or not authorized():
                return "not_attempted"
            self.notifies.append(request_id)
            return "relay_accepted"

        relay = NS(binding=lambda: key, send=send)
        self.enterContext(patch.object(mobile, "_now", lambda: self.now))
        self.enterContext(patch.object(mobile, "_current", return_value=(push, True)))
        mobile._refresh(self.home, relay)
        return lambda: mobile.dispatch(self.home, relay, push)

    async def test_disconnected_before_send_hands_off_once_then_zalo_recovers(self):
        standby = self.standby()
        self.adapter.channel["connected"] = False
        await self.tick()
        self.assertEqual(self.row()["reason"], "fallback")
        self.assertEqual(await standby(), "relay_accepted")
        self.adapter.channel["connected"] = True
        await self.tick(15)
        self.assertIsNone(await standby())
        self.assertEqual((len(self.adapter.posts), len(self.notifies)), (0, 1))

    async def test_zalo_lost_receipt_never_hands_off_to_mobile(self):
        standby = self.standby()
        self.adapter.answer = "lost_ack"
        with self.assertLogs(zalo.__name__, level="WARNING"):
            await self.tick()
        self.assertEqual(self.row()["state"], "unknown")
        self.assertIsNone(await standby())
        self.assertEqual((len(self.adapter.posts), len(self.notifies)), (1, 0))

    async def test_revocation_while_discovering_outage_cannot_send_to_standby(self):
        standby = self.standby()
        async def revoke():
            self.enabled = False
        self.adapter.channel["connected"] = False
        self.adapter.after_read = revoke
        await self.tick()
        self.assertEqual(self.row()["reason"], "disabled")
        self.assertIsNone(await standby())
        self.assertEqual((len(self.adapter.posts), len(self.notifies)), (0, 0))

    async def test_healthy_preferred_channel_leaves_standby_silent(self):
        standby = self.standby()
        await self.tick()
        self.assertEqual(self.row()["state"], "accepted")
        self.assertIsNone(await standby())
        self.assertEqual((len(self.adapter.posts), len(self.notifies)), (1, 0))

    async def test_worker_down_two_minutes_then_one_post(self):
        self.adapter.channel = None
        await self.tick()
        self.assertEqual(self.row()["state"], "waiting")
        self.assertIsNone(self.row()["request_id"])
        await self.tick(108)
        self.assertEqual(self.adapter.posts, [])
        self.adapter.channel = {**IDENTITY, "connected": True}
        await self.tick(120)
        await self.tick(144)
        self.assertEqual(len(self.adapter.posts), 1)
        self.assertEqual(self.store.by_reply("801")["code"], self.task["code"])

    async def test_outage_beyond_ten_minutes_never_posts(self):
        self.adapter.channel = None
        await self.tick()
        self.adapter.channel = {**IDENTITY, "connected": True}
        await self.tick(600)
        await self.tick(660)
        self.assertEqual(self.row()["state"], "expired")
        self.assertEqual(self.adapter.posts, [])

    async def test_disconnected_timeout_and_wrong_binding(self):
        self.adapter.channel = "timeout"
        with patch.object(zalo, "_PREFLIGHT_SECONDS", 0.01):
            await self.tick()
        self.assertEqual(self.row()["state"], "waiting")
        self.adapter.channel = {**IDENTITY, "connected": False}
        await self.tick(12)
        self.assertEqual(self.row()["reason"], "offline")
        self.adapter.channel.update(connected=True, pairedUid="333", mainUid="333")
        await self.tick(24)
        self.adapter.channel = {**IDENTITY, "connected": True}
        await self.tick(36)
        self.assertEqual(self.row()["state"], "blocked")
        self.assertEqual(self.adapter.posts, [])

    async def test_wrong_local_destination_does_not_even_probe(self):
        self.adapter._paired_uid = "333"
        await self.tick()
        self.assertEqual(self.adapter.preflights, 0)
        self.assertEqual(self.row()["reason"], "stale_binding")
        self.assertEqual(self.adapter.posts, [])

    async def test_only_proven_unavailable_retries_same_request(self):
        self.adapter.answer = "Zalo delivery unavailable"
        await self.tick()
        rid = self.row()["request_id"]
        self.adapter.answer = "Zalo delivery busy"
        await self.tick(24)
        self.assertEqual(self.row()["request_id"], rid)
        self.adapter.answer = "ok"
        await self.tick(48)
        self.assertEqual(len(self.adapter.delivered), 1)
        self.assertEqual(len(self.adapter.posts), 3)
        self.assertEqual(len(set(self.adapter.posts)), 1)
        uid, body, anchor = self.adapter.posts[0]
        self.assertEqual((uid, body, anchor), ("222", self.row()["body"], self.row()["anchor"]))
        self.assertNotIn("Hồ sơ riêng", body)
        expected = json.dumps([IDENTITY["generation"], anchor, body], ensure_ascii=False).encode()
        self.assertEqual(rid, hashlib.sha256(expected).hexdigest())
        self.assertEqual(self.row()["state"], "accepted")

    async def test_no_retry_after_lost_ack_including_reopen(self):
        self.adapter.answer = "lost_ack"
        with self.assertLogs(zalo.__name__, level="WARNING"):
            await self.tick()
        self.store = Store(self.base, zalo_binding=self.binding)
        self.adapter.answer = "ok"
        await self.tick(60)
        await self.tick(360)
        self.assertEqual(self.row()["state"], "unknown")
        self.assertEqual(len(self.adapter.posts), 1)
        self.assertEqual(len(self.adapter.delivered), 1)

    async def test_http_503_is_not_proof_of_non_delivery(self):
        self.adapter.answer = "HTTP 503"
        await self.tick()
        self.adapter.answer = "ok"
        await self.tick(24)
        self.assertEqual(self.row()["state"], "unknown")
        self.assertEqual(len(self.adapter.posts), 1)

    async def test_existing_quarantine_does_not_replay_after_reconciliation(self):
        self.adapter.answer = "Zalo delivery outcome_unknown"
        await self.tick()
        self.adapter.answer = "ok"
        await self.tick(24)
        self.assertEqual(self.row()["state"], "unknown")
        self.assertEqual(len(self.adapter.posts), 1)
        self.assertFalse(self.adapter.delivered)
        new = self.store.command("new", "create", title="Sau đối soát", due_at=DUE+60, now=DUE+24)
        await self.tick(60)
        self.assertEqual(len(self.adapter.posts), 2)
        self.assertEqual(len(self.adapter.delivered), 1)
        self.assertEqual(self.store.by_reply("801")["code"], new["code"])
        self.assertEqual(self.store.status(self.now)["unknown"], 1)

    def test_exact_errors_only(self):
        for error in ("HTTP 503", "Zalo delivery unavailable ", "busy", "Zalo delivery busy\n",
                      "Personal destination or text rejected", "Zalo delivery outcome_unknown"):
            self.assertEqual(zalo._outcome(self.adapter, NS(success=False, error=error)), ("unknown", ""))
        for receipt in (None, "", "0", "123\n", True):
            self.assertEqual(zalo._outcome(self.adapter, NS(success=True, message_id=receipt)), ("unknown", ""))
        self.adapter._client = None
        rejected = NS(success=False, error="Personal destination or text rejected")
        self.assertEqual(zalo._outcome(self.adapter, rejected), ("unavailable", ""))

    async def test_two_workers_claim_once(self):
        await asyncio.gather(self.tick(), self.tick())
        self.assertEqual(self.row()["state"], "accepted")
        self.assertEqual(len(self.adapter.posts), 1)

    def queue_more(self, count):
        for i in range(count):
            self.store.command(f"batch-{i}", "create", title="Thử cùng giờ", due_at=DUE, now=DUE-60)
        self.store.pulse("zalo", DUE, enabled=True)

    async def test_batch_up_to_three_each_with_own_preflight(self):
        self.queue_more(3)
        await zalo._batch(self.runner, self.home, self.store)
        self.assertEqual((self.adapter.preflights, len(self.adapter.delivered)), (3, 3))
        self.assertEqual(len({anchor for _, _, anchor in self.adapter.posts}), 3)
        await self.tick(12)
        self.assertEqual(len(self.adapter.delivered), 4)

    async def test_batch_stops_on_first_negative_receipt(self):
        self.queue_more(2)
        self.adapter.answer = "Zalo delivery unavailable"
        await zalo._batch(self.runner, self.home, self.store)
        self.assertEqual(len(self.adapter.posts), 1)
        self.assertEqual(self.row()["state"], "waiting")

    async def test_batch_requires_durable_receipt(self):
        self.queue_more(2)
        with patch.object(self.store, "finish", return_value=False):
            await zalo._batch(self.runner, self.home, self.store)
        self.assertEqual(len(self.adapter.posts), 1)
        self.assertEqual(self.store.status(self.now)["sending"], 1)

    async def test_batch_rechecks_operator_flag_between_items(self):
        self.queue_more(2)
        send = self.adapter.send

        async def disable(*args, **kwargs):
            result = await send(*args, **kwargs)
            self.enabled = False
            return result

        with patch.object(self.adapter, "send", disable):
            await zalo._batch(self.runner, self.home, self.store)
        self.assertEqual((self.adapter.preflights, len(self.adapter.delivered)), (1, 1))

    async def test_preflight_loses_authority(self):
        async def drain():
            self.runner._draining = True

        self.adapter.after_read = drain
        await self.tick()
        self.assertEqual(self.row()["reason"], "disabled")
        self.assertFalse(self.adapter.posts)

    async def test_external_drain_blocks_a_pending_send_and_is_reversible(self):
        async def maintenance():
            self.runner._external_drain_active = True

        self.adapter.after_read = maintenance
        await self.tick()
        self.assertFalse(self.adapter.posts)
        self.assertIsNone(self.row()["request_id"])
        self.assertEqual(zalo._watch_state(self.runner, self.home), "paused")
        self.runner._external_drain_active = False
        self.assertEqual(zalo._watch_state(self.runner, self.home), "active")

    async def test_permit_lost_during_preflight(self):
        async def disable():
            self.enabled = False

        self.adapter.after_read = disable
        await self.tick()
        self.assertEqual(self.row()["reason"], "disabled")
        self.assertIsNone(self.row()["request_id"])
        self.assertFalse(self.adapter.posts)

    async def test_deadline_crossed_while_reading_channel(self):
        async def expire():
            self.now += 5

        self.adapter.after_read = expire
        await self.tick(596)
        await self.tick(611)
        self.assertEqual(self.row()["state"], "expired")
        self.assertIsNone(self.row()["request_id"])
        self.assertFalse(self.adapter.posts)

    async def test_binding_rotated_during_preflight(self):
        async def rotate():
            self.adapter._generation = "abcdef12-1234-4123-8123-123456789abd"
            self.adapter._channel["generation"] = self.adapter._generation

        self.adapter.after_read = rotate
        await self.tick()
        self.assertEqual(self.row()["reason"], "stale_binding")
        self.assertIsNone(self.row()["request_id"])
        self.assertFalse(self.adapter.posts)

    async def test_adapter_replaced_during_probe_needs_new_probe(self):
        original = self.adapter

        async def replace():
            self.adapter = Adapter()

        original.after_read = replace
        await self.tick()
        self.assertFalse(original.posts or self.adapter.posts)
        await self.tick(12)
        self.assertEqual((self.adapter.preflights, len(self.adapter.posts)), (1, 1))

    async def test_cancelled_during_preflight(self):
        async def cancel():
            await asyncio.to_thread(self.store.command, "cancel", "cancel", now=DUE,
                                    code=self.task["code"], revision=self.task["revision"])

        self.adapter.after_read = cancel
        await self.tick()
        self.assertEqual(self.row()["state"], "cancelled")
        self.assertFalse(self.adapter.posts)

    async def test_flag_off_after_durable_boundary(self):
        begin = self.store.begin_send

        def disable(*args):
            reserved = begin(*args)
            self.enabled = False
            return reserved

        with patch.object(self.store, "begin_send", disable):
            await self.tick()
        self.assertEqual((self.row()["state"], self.row()["reason"]), ("waiting", "not_attempted"))
        self.assertEqual(self.adapter.posts, [])
        await self.tick(24)
        self.assertEqual(self.row()["state"], "expired")
        self.assertEqual(self.adapter.posts, [])

    async def test_permit_read_error_before_post_is_definitely_unsent(self):
        with patch.object(zalo, "_current", side_effect=[(self.store, True), OSError()]):
            with self.assertLogs(zalo.__name__, level="WARNING"):
                await self.tick()
        first = self.row()
        self.assertEqual((first["state"], first["reason"]), ("waiting", "not_attempted"))
        self.assertFalse(self.adapter.posts)
        await self.tick(24)
        self.assertEqual(self.row()["request_id"], first["request_id"])
        self.assertEqual(self.row()["state"], "accepted")
        self.assertEqual(len(self.adapter.posts), 1)

    async def test_cancel_during_sqlite_begin_waits_for_commit_but_never_calls_provider(self):
        loop = asyncio.get_running_loop()
        committed, resume = asyncio.Event(), threading.Event()
        original = self.store.begin_send

        def begin(*args):
            result = original(*args)
            loop.call_soon_threadsafe(committed.set)
            resume.wait(timeout=10)
            return result

        with patch.object(self.store, "begin_send", begin):
            task = asyncio.create_task(self.tick())
            try:
                await asyncio.wait_for(committed.wait(), 10)
                task.cancel()
            finally:
                resume.set()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertFalse(self.adapter.posts)
        self.assertEqual((self.row()["state"], self.row()["reason"]), ("waiting", "not_attempted"))

    async def test_real_sqlite_lock_after_ack_retries_only_receipt(self):
        # Hold the writer until the real 3 s busy timeout fires once. No timer
        # guesses when to release it, even on heavily loaded CI machines.
        loop = asyncio.get_running_loop()
        blocked, attempts = asyncio.Event(), []
        send, finish = self.adapter.send, self.store.finish
        with closing(sqlite3.connect(self.store.path, isolation_level=None)) as writer:
            async def acknowledge_then_lock(*args, **kwargs):
                ack = await send(*args, **kwargs)
                writer.execute("BEGIN IMMEDIATE")
                return ack

            def record(claim, now, outcome, receipt):
                attempts.append((claim.token, outcome, receipt))
                try:
                    return finish(claim, now, outcome, receipt)
                except sqlite3.OperationalError:
                    loop.call_soon_threadsafe(blocked.set)
                    raise

            with patch.object(self.adapter, "send", acknowledge_then_lock), patch.object(self.store, "finish", record):
                task = asyncio.create_task(self.tick())
                try:
                    await asyncio.wait_for(blocked.wait(), 20)
                finally:
                    writer.rollback()
                    await asyncio.wait_for(task, 20)
        self.assertGreaterEqual(len(attempts), 2)
        self.assertEqual(len(set(attempts)), 1)
        self.assertEqual(attempts[0][1:], ("accepted", "801"))
        self.assertEqual((self.row()["state"], self.row()["receipt"]), ("accepted", "801"))
        await self.tick(30)
        self.assertEqual(len(self.adapter.posts), 1)

    async def test_extended_locked_code_keeps_same_token_and_receipt(self):
        error = sqlite3.OperationalError("test lock")
        error.sqlite_errorcode = sqlite3.SQLITE_LOCKED | 0x100
        finish = self.store.finish
        attempts = []

        def record(claim, now, outcome, receipt):
            attempts.append((claim.token, outcome, receipt))
            if len(attempts) == 1:
                raise error
            return finish(claim, now, outcome, receipt)

        with patch.object(self.store, "finish", record):
            await self.tick()
        self.assertEqual(len(attempts), 2)
        self.assertEqual(attempts[0], attempts[1])
        self.assertEqual(self.row()["receipt"], "801")
        self.assertEqual(len(self.adapter.posts), 1)

    async def test_unresolved_lock_times_out_and_never_resends(self):
        self.assertEqual(zalo._FINISH_TIMEOUT, 60)
        error = sqlite3.OperationalError("test busy")
        error.sqlite_errorcode = sqlite3.SQLITE_BUSY
        with patch.object(self.store, "finish", side_effect=error), patch.object(zalo, "_FINISH_TIMEOUT", 0.1):
            with self.assertLogs(zalo.__name__, level="ERROR"):
                await self.tick()
        self.assertEqual(self.row()["state"], "sending")
        await self.tick(150)
        self.assertEqual(self.row()["state"], "unknown")
        self.assertEqual(len(self.adapter.posts), 1)

    async def test_unrelated_sqlite_error_is_not_retried(self):
        error = sqlite3.OperationalError("test I/O")
        error.sqlite_errorcode = sqlite3.SQLITE_IOERR
        with patch.object(self.store, "finish", side_effect=error) as finish:
            with self.assertRaises(sqlite3.OperationalError):
                await self.tick()
        self.assertEqual(finish.call_count, 1)
        await self.tick(150)
        self.assertEqual(self.row()["state"], "unknown")
        self.assertEqual(len(self.adapter.posts), 1)

    async def test_only_owners_gateway_can_start(self):
        await handler.handle("agent:start", {})
        self.assertIsNone(zalo.start(self.runner, self.home.parent / "other"))
        self.runner._primary_profile_name = "other"
        await handler.handle("gateway:startup", {})
        self.runner._primary_profile_name = "owner"
        self.loaded.enabled = False
        await handler.handle("gateway:startup", {})
        self.loaded.enabled = True
        self.cron = "1"
        await handler.handle("gateway:startup", {})
        self.assertIsNone(self.watcher)

    async def test_disabled_heartbeat_and_idempotent_start(self):
        self.enabled = False
        with patch.object(zalo, "_POLL_SECONDS", 0.01):
            await handler.handle("gateway:startup", {})
            await handler.handle("gateway:startup", {})
            self.assertIsNotNone(self.watcher)
            async with asyncio.timeout(5):
                while not self.store.status(DUE)["channels"]:
                    await asyncio.sleep(0.01)
            self.assertEqual(self.store.status(DUE)["channels"]["zalo"], {"enabled": False, "alive": True})
            self.assertEqual(self.adapter.preflights, 0)
            self.assertFalse(self.adapter.posts)

    async def test_transient_context_loss_pauses_then_resumes_same_watcher(self):
        observed = asyncio.Event()

        def context(name, default):
            if self.cron:
                observed.set()
            return self.cron

        with patch.object(zalo, "_POLL_SECONDS", 0.01):
            self.mods["gateway.session_context"].get_session_env = context
            await handler.handle("gateway:startup", {})
            self.cron = "1"
            await asyncio.wait_for(observed.wait(), 5)
            self.assertFalse(self.watcher.done())
            self.assertEqual(self.store.status(DUE)["channels"], {})
            self.assertFalse(self.adapter.posts)
            self.cron = ""
            await asyncio.wait_for(self.adapter.started.wait(), 5)
            async with asyncio.timeout(5):
                while self.row()["state"] != "accepted":
                    await asyncio.sleep(0.01)
            self.runner._draining = True
            await asyncio.wait_for(self.watcher, 5)
            self.assertEqual(len(self.adapter.posts), 1)

    async def test_watcher_cannot_disable_due_work_in_counter_commit_gap(self):
        from plugin import runtime

        self.store.command("second", "create", title="Lượt hai", due_at=DUE, now=DUE-60)
        reader = Store(self.base, zalo_binding=self.binding, create=False)
        info = self.store.path.stat()
        grant = dict(database=f"{info.st_dev}/{info.st_ino}", grant_id="e"*64,
                     binding=self.binding, channel="zalo", enabled_since=DUE-120, version=2)
        mark = self.base / runtime.WATERMARK
        mark.write_text(json.dumps(runtime._mark(grant, 0)), encoding="ascii")
        mark.chmod(0o600)
        written, release = threading.Event(), threading.Event()
        observed, polled = asyncio.Event(), asyncio.Event()
        loop = asyncio.get_running_loop()
        fsync = runtime._sync_directory

        def hold(base):
            fsync(base)
            written.set()
            if not release.wait(8):
                raise TimeoutError("failed to release writer")

        def inspect(_):
            loop.call_soon_threadsafe(observed.set)
            return reader, runtime._arm(reader, "zalo")

        async def checked(*args):
            polled.set()

        with (patch.object(runtime, "_permit", return_value=grant),
              patch.object(runtime, "_sync_directory", hold),
              patch.object(zalo, "_POLL_SECONDS", 0.02),
              patch.object(zalo, "_current", inspect), patch.object(zalo, "_batch", checked)):
            self.assertTrue(runtime._arm(self.store, "zalo"))
            self.store.pulse("zalo", DUE, enabled=True)
            claim = self.store.claim("zalo", DUE)
            txn = asyncio.create_task(asyncio.to_thread(
                self.store.begin_send, claim, DUE, self.binding, "a"*64))
            try:
                self.assertTrue(await asyncio.to_thread(written.wait, 5))
                await handler.handle("gateway:startup", {})
                await asyncio.wait_for(observed.wait(), 5)
                await asyncio.sleep(0.15)
            finally:
                release.set()
                self.assertTrue(await txn)
            await asyncio.wait_for(polled.wait(), 5)
            self.runner._draining = True
            await asyncio.wait_for(self.watcher, 5)
        self.assertEqual(self.store.status(DUE)["expired"], 0)
        self.assertIsNotNone(self.store.claim("zalo", DUE))
        self.assertFalse(self.adapter.posts)

    async def test_plugin_unload_retires_existing_watcher(self):
        await handler.handle("gateway:startup", {})
        self.loaded.enabled = False
        await asyncio.wait_for(self.watcher, 5)
        self.assertFalse(self.adapter.posts)

    async def test_fresh_enablement_does_not_flush_backlog(self):
        self.now = self.store.enabled_since = DUE + 15
        await handler.handle("gateway:startup", {})
        async with asyncio.timeout(5):
            while not self.store.status(self.now)["channels"]:
                await asyncio.sleep(0.01)
        self.assertEqual(self.row()["state"], "expired")
        self.assertEqual(self.row()["reason"], "disabled")
        self.assertFalse(self.adapter.posts)

    async def test_shutdown_during_post_is_unknown(self):
        self.adapter.answer = "stall"
        with patch.object(zalo, "_POLL_SECONDS", 0.01):
            await handler.handle("gateway:startup", {})
            self.assertIsNotNone(self.watcher)
            await asyncio.wait_for(self.adapter.started.wait(), 5)
            self.assertEqual(self.row()["state"], "sending")
            self.watcher.cancel()
            await asyncio.gather(self.watcher, return_exceptions=True)
        self.assertEqual(self.row()["state"], "unknown")
        self.adapter.answer = "ok"
        await self.tick(150)
        self.assertEqual(len(self.adapter.posts), 1)
