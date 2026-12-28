"""Owner-triggered refresh, persistence, interrupted swaps and opt-out. Offline only."""
import asyncio
from contextlib import contextmanager
import time
import unittest
from unittest.mock import patch

import test_broker as fixtures
from ownerhealth import renewal
from ownerhealth.common import Stop, strict_json
from ownerhealth.coros import Owner
from test_grants import FORGET


KEEP = fixtures.LINK | {"keep": "renew"}
EARLY = 31 * 86400


class Store(fixtures.FakeStore):
    fail_prepare = fail_commit = False
    writes = 0

    @contextmanager
    def prepare_rotation(self, expected):
        assert expected == self.value and not self.revoking
        if self.fail_prepare:
            raise OSError("no space")
        def save(origin, raw):
            if self.fail_commit:
                raise OSError("no space")
            assert expected == self.value and not self.revoking
            self.writes += 1
            self.value = origin, raw
        yield save


class Renewable(unittest.IsolatedAsyncioTestCase):
    asyncTearDown = fixtures.Broker.asyncTearDown
    new = fixtures.Broker.new
    line = fixtures.Broker.line
    emit = fixtures.Broker.emit
    admin = fixtures.Broker.admin

    async def asyncSetUp(self):
        await fixtures.Broker.asyncSetUp(self)
        self.store = Store()
        self.service = self.new()
        self.fake.separate_revoke = True

    async def pair(self, state="ready"):
        status = await self.admin(KEEP)
        self.assertTrue(status["ok"], status.get("error"))
        self.assertTrue(status["linked"] and status["stored"])
        self.assertFalse(status["enabled"])
        self.assertEqual(status["renewal"]["state"], state)
        self.assertTrue((await self.admin(fixtures.RESUME))["enabled"])
        self.assertFalse(self.fake.calls)
        return status

    async def prompt(self):
        with patch.object(renewal, "EARLY", EARLY):
            return await self.service.ask(self.line("Giấc ngủ COROS hôm nay"))

    async def restart(self):
        await self.service.close()
        self.service = self.new()
        self.assertFalse((await self.admin("status"))["enabled"])

    async def test_no_background_no_renewal_until_explicit_request_near_expiry(self):
        response = await self.pair()
        self.assertGreater(response["expires"], response["renewal"]["access_expires"])
        before = self.store.value
        await self.restart()
        self.assertTrue((await self.admin(fixtures.RESUME))["enabled"])
        self.assertTrue((await self.service.ask(self.line()))["ok"])
        self.assertFalse((await self.service.ask(self.line("Số phòng 302")))["ok"])
        self.assertEqual(self.store.value, before)
        self.assertEqual(self.fake.refreshes, 0)
        result = await self.prompt()
        self.assertTrue(result["ok"], result.get("error"))
        self.assertNotIn("renew_before", result)
        self.assertEqual(self.fake.refreshes, 1)
        self.assertEqual(self.store.writes, 1)
        self.assertNotEqual(self.store.value, before)
        self.assertEqual(self.journal.notice["renewal"]["n"], 1)
        self.assertNotIn(self.fake._refresh, str(self.journal.notice))
        await self.restart()
        self.assertTrue((await self.admin(fixtures.RESUME))["enabled"])
        self.assertTrue((await self.service.ask(self.line()))["ok"])
        self.assertEqual(self.fake.refreshes, 1)
        self.assertTrue((await self.admin("disconnect"))["ok"])
        self.assertFalse(self.fake.alive)
        self.assertEqual((self.fake.refresh_revokes, self.fake.access_revokes), (1, 1))

    async def test_not_sent_retry_later_only(self):
        await self.pair()
        with patch.object(Owner, "rotate_once", return_value="not_sent") as rotate:
            self.assertTrue((await self.prompt())["ok"])
            rotate.assert_awaited_once()
        self.assertEqual(self.fake.refreshes, 0)
        self.assertTrue((await self.prompt())["ok"])
        self.assertEqual(self.fake.refreshes, 1)

    async def test_expired_access_connect_failure_is_retryable_without_rescanning(self):
        await self.pair()
        until = self.journal.notice["renewal"]["access"]
        before = self.journal.notice["renewal"].copy()
        self.journal.clock = lambda: until
        with patch.object(Owner, "ready", return_value=False), \
                patch.object(Owner, "rotate_once", return_value="not_sent") as rotate:
            self.assertEqual(await self.prompt(), {"ok": False, "error": "unavailable"})
            rotate.assert_awaited_once()
        self.assertEqual(self.journal.notice["renewal"], before)
        self.assertFalse(self.fake.calls)
        self.assertEqual(self.fake.refreshes, 0)
        status = await self.admin("status")
        self.assertTrue(status["linked"] and status["stored"] and status["enabled"])
        self.assertFalse(status["expired"] or status["sign_in"] or status["can_forget"])
        self.journal.clock = lambda: int(time.time())
        self.assertTrue((await self.prompt())["ok"])
        self.assertEqual(self.fake.refreshes, 1)

    async def test_ambiguous_never_replay_report_old_access_then_expire(self):
        status = await self.pair()
        with patch.object(Owner, "rotate_once", return_value="uncertain") as rotate:
            result = await self.prompt()
            self.assertEqual(result["renew_before"], status["renewal"]["access_expires"])
            rotate.assert_awaited_once()
        await self.restart()
        self.assertTrue((await self.admin(fixtures.RESUME))["enabled"])
        self.assertTrue((await self.prompt())["ok"])
        self.assertEqual(self.fake.refreshes, 0)
        self.journal.clock = lambda: int(time.time()) + 32 * 86400
        now = await self.admin("status")
        self.assertTrue(now["sign_in"])
        self.assertFalse(now["can_forget"] or now["linked"] or now["expired"] or now["enabled"])
        self.assertFalse((await self.admin("disconnect"))["ok"])
        self.assertFalse((await self.admin("retry"))["ok"])
        self.assertTrue((await self.admin(FORGET))["ok"])

    async def test_access_only_if_issuer_did_not_grant_renewal(self):
        self.fake.issue_refresh = False
        response = await self.pair("degraded")
        self.assertEqual(response["expires"], response["renewal"]["access_expires"])
        await self.restart()
        await self.admin(fixtures.RESUME)
        self.assertTrue((await self.prompt())["ok"])
        self.assertEqual(self.fake.refreshes, 0)

    async def test_access_expiry_is_not_permission_to_forget(self):
        await self.pair()
        self.journal.clock = lambda: int(time.time()) + 40 * 86400
        status = await self.admin("status")
        self.assertFalse(status["expired"] or status["can_forget"])
        self.journal.clock = lambda: int(time.time()) + 182 * 86400
        self.assertTrue((await self.admin("status"))["can_forget"])

    async def test_missing_replacement_does_not_extend_old_refresh_lifetime(self):
        self.fake.rotate_refresh = False
        await self.pair()
        until, saved = self.journal.notice["expires"], self.fake._refresh
        self.assertTrue((await self.prompt())["ok"])
        self.assertEqual(saved, self.fake._refresh)
        self.assertEqual(self.journal.notice["expires"], until)
        self.assertEqual(strict_json(self.store.value[1])["retained"], until)

    async def test_revoke_requires_both_acknowledgements(self):
        self.fake.deny_refresh_revoke = True
        await self.pair()
        result = await self.admin("disconnect")
        self.assertEqual(result["error"], "revoke_pending")
        self.assertTrue(self.store.revoking and self.fake.refresh_alive)
        self.fake.deny_refresh_revoke = False
        self.assertTrue((await self.admin("retry"))["ok"])
        self.assertEqual((self.fake.refresh_revokes, self.fake.access_revokes), (2, 1))
        self.assertFalse(self.fake.alive)

    async def test_preallocate_failure_prevents_exchange(self):
        await self.pair()
        self.store.fail_prepare = True
        self.assertFalse((await self.prompt())["ok"])
        self.assertEqual(self.fake.refreshes, 0)
        self.assertEqual(self.journal.notice["renewal"]["state"], "ready")
        self.store.fail_prepare = False
        self.assertTrue((await self.prompt())["ok"])
        self.assertEqual(self.fake.refreshes, 1)

    async def test_commit_failure_is_blocked_despite_disk_recovery(self):
        await self.pair()
        self.store.fail_commit = True
        self.assertFalse((await self.prompt())["ok"])
        self.assertTrue(self.store.revoking)
        self.assertTrue((await self.admin("status"))["revoke_pending"])
        self.store.fail_commit = False
        await self.restart()
        self.assertFalse((await self.admin(fixtures.RESUME))["ok"])
        self.assertEqual(self.fake.refreshes, 1)
        self.assertFalse(self.fake.calls)

    async def test_crash_after_journal_before_account_swap(self):
        await self.pair()
        original = self.journal.notice
        self.journal.mark("access", renewal=original["renewal"] | {"state": "rotating"})
        await self.restart()
        result = await self.admin(fixtures.RESUME)
        self.assertEqual(result["renewal"]["state"], "uncertain")
        self.assertTrue((await self.prompt())["ok"])
        self.assertEqual(self.fake.refreshes, 0)

    async def test_crash_after_swap_before_journal_recovers_exactly_once(self):
        await self.pair()
        old = self.journal.notice
        self.assertTrue((await self.prompt())["ok"])
        self.journal.mark("access", expires=old["expires"], renewal=old["renewal"] | {"state": "rotating"})
        await self.restart()
        self.assertEqual(self.journal.notice["renewal"]["n"], 1)
        self.assertEqual(self.journal.notice["renewal"]["state"], "ready")
        await self.admin(fixtures.RESUME)
        self.assertTrue((await self.service.ask(self.line()))["ok"])
        self.assertEqual(self.fake.refreshes, 1)

    async def test_unexplained_rollback_is_never_used(self):
        await self.pair()
        old = self.store.value
        self.assertTrue((await self.prompt())["ok"])
        self.store.value = old
        await self.restart()
        self.assertTrue(self.store.revoking)
        self.assertFalse((await self.admin(fixtures.RESUME))["ok"])

    async def test_cancel_during_exchange_completes_disk_commit_once(self):
        await self.pair()
        start, proceed = asyncio.Event(), asyncio.Event()
        original = Owner.rotate_once
        async def delayed(actor, raw, save):
            start.set()
            await proceed.wait()
            return await original(actor, raw, save)
        with patch.object(Owner, "rotate_once", delayed):
            task = asyncio.create_task(self.prompt())
            await asyncio.wait_for(start.wait(), 5)
            self.assertEqual((await self.service.ask(self.line()))["error"], "busy")
            task.cancel()
            await asyncio.sleep(0)
            proceed.set()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertFalse(self.fake.calls)
        self.assertEqual(self.store.writes, 1)
        self.assertEqual(self.fake.refreshes, 1)
        await self.restart()
        self.assertEqual((await self.admin("status"))["renewal"]["state"], "ready")

    async def test_disconnect_during_exchange_revokes_current_pair_without_reading(self):
        await self.pair()
        start, proceed = asyncio.Event(), asyncio.Event()
        original = Owner.rotate_once
        async def delayed(actor, raw, save):
            start.set()
            await proceed.wait()
            return await original(actor, raw, save)
        with patch.object(Owner, "rotate_once", delayed):
            query = asyncio.create_task(self.prompt())
            await asyncio.wait_for(start.wait(), 5)
            off = asyncio.create_task(self.admin("disconnect"))
            while not self.service.closing:
                await asyncio.sleep(0)
            proceed.set()
            self.assertFalse((await query)["ok"])
            self.assertTrue((await off)["ok"])
        self.assertFalse(self.fake.alive or self.fake.calls or self.store.value)
        self.assertEqual(self.fake.refreshes, 1)
