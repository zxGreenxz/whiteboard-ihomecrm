"""Server contract, fake issuer, no health account or outbound messages."""
import asyncio
from datetime import datetime
import unittest

from ownerhealth.broker import Service
from ownerhealth.budget import Budget, BURST, MAX_DAILY
from ownerhealth.common import Stop, VN
from ownerhealth.coros import Owner, resolve, silence
from ownerhealth.journal import Journal
from fake_coros import FakeCoros

LINK = dict(op="link", region="us", zone="Asia/Ho_Chi_Minh", keep="session", accepted=True)
RESUME = dict(op="resume", accept_shared_uid=True)


class FakeStore:
    value = None
    revoking = False

    def blocked(self):
        return self.revoking

    def block(self):
        self.revoking = True
    bad_write = bad_clear = False

    def save(self, origin, record):
        if self.bad_write:
            raise OSError("do-not-disclose")
        assert self.value is None
        self.value = origin, record

    def load(self):
        return self.value

    def clear(self):
        if self.bad_clear:
            raise OSError("do-not-disclose")
        self.value = None
        self.revoking = False


class Broker(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        silence()
        asyncio.get_running_loop().set_debug(False)
        self.time = 1800000600
        self.count = self.emits = 0
        self.store = FakeStore()
        self.journal = Journal(None)
        self.fake = FakeCoros()
        self.service = self.new()

    def new(self, clients=True, store=True):
        def clock():
            return self.time

        return Service(Budget(None, clock=clock), clients=clients, journal=self.journal,
                       store=self.store if store else None,
                       clock=clock, monotonic=clock,
                       resolver=lambda: resolve(self.fake.transport),
                       factory=lambda origin: Owner(origin, transport=self.fake.transport))

    async def asyncTearDown(self):
        await self.service.close()

    async def emit(self, payload):
        self.assertEqual(set(payload), {"event", "url"})
        self.assertEqual(payload["event"], "qr")
        self.assertTrue(payload["url"].startswith("https://mcpus.coros.com/cli/login?"))
        self.emits += 1

    async def admin(self, body):
        return await self.service.admin(body if type(body) is dict else {"op": body}, self.emit)

    def line(self, text="số bước hôm nay", **kw):
        self.count += 1
        return dict(channel="app", session="f" * 64, event=f"{self.count:064x}", previous=None,
                    at=self.time, line=text) | kw

    async def link(self, save=False, resume=True):
        data = await self.admin(LINK | {"keep": "access" if save else "session"})
        self.assertTrue(data["ok"] and data["linked"])
        self.assertIn("steps", data["metrics"])
        self.assertFalse(data["enabled"])
        self.assertEqual(data["stored"], save)
        self.assertNotIn("url", data)
        self.assertFalse(self.fake.calls)
        self.assertEqual(self.emits, 1)
        if resume:
            self.assertTrue((await self.admin(RESUME))["enabled"])

    async def test_cannot_invent_consent_or_commands(self):
        self.service = self.new(clients=False, store=False)
        for body in (LINK | {"keep": "access"}, LINK | {"accepted": 1}, LINK | {"accepted": False},
                     LINK | {"region": "invalid"}, LINK | {"zone": "GMT"}, LINK | {"extra": "scope"},
                     RESUME, {"op": "status", "url": ""}, "shell", "read", "new", "delete", "saveWeight"):
            self.assertFalse((await self.admin(body))["ok"])
        self.assertFalse(self.fake.requests)
        self.assertEqual((await self.admin("region"))["region"], "us")
        await self.link(resume=False)
        self.assertFalse((await self.admin(RESUME))["ok"])
        self.assertEqual((await self.service.ask(self.line()))["error"], "disabled")
        self.assertFalse(self.fake.calls)
        self.assertIsNone(self.store.value)
        await self.service.close()
        self.assertFalse(self.fake.alive)

    async def test_fresh_single_and_bounded(self):
        await self.link(resume=False)
        self.assertFalse((await self.admin({"op": "resume", "accept_shared_uid": 1}))["ok"])
        self.assertFalse((await self.service.ask(self.line()))["ok"])
        await self.admin(RESUME)
        for bad in (self.line(extra=None), self.line(at=self.time - 180), self.line(at=self.time + 6),
                    self.line(at=True), self.line(channel="group"), self.line(session="a"),
                    self.line(event=None), self.line(previous=[]), self.line("gửi số bước cho CRM"),
                    self.line("lịch sửa phòng ngủ"), self.line("số bước trên Mi Fitness"),
                    self.line("xem đơn báo cáo"), self.line("Còn hôm qua?"), self.line("bước chân", op="link")):
            self.assertFalse((await self.service.ask(bad))["ok"])
        self.assertFalse(self.fake.calls)
        request = self.line("Xem sức khỏe hôm nay")
        result = await self.service.ask(request)
        self.assertTrue(result["ok"])
        self.assertEqual(result["source"], "COROS")
        self.assertEqual(list(result["results"]), ["steps", "sleep", "heart_rate"])
        self.assertEqual(len(self.fake.calls), 3)
        self.assertFalse((await self.service.ask(request))["ok"])
        result["results"]["steps"]["lines"].clear()
        second = await self.service.ask(self.line())
        self.assertTrue(second["results"]["steps"]["lines"])
        self.assertEqual(second["cached"], ["steps"])
        self.assertEqual(len(self.fake.calls), 3)
        self.assertTrue((await self.service.ask(self.line(channel="zalo")))["ok"])
        self.assertEqual(len(self.fake.calls), 4)
        self.time += 301
        self.assertEqual((await self.service.ask(self.line()))["cached"], [])
        self.assertEqual(len(self.fake.calls), 5)
        status = await self.admin("status")
        self.assertEqual(status["today"], {"app": 3, "zalo": 1})
        for forbidden in ("4200", "https://", "session", "số bước", "Xem", "token", "event"):
            self.assertNotIn(forbidden, str(status))

    async def test_followup_scope_and_expiry(self):
        await self.link()
        first = self.line()
        self.assertTrue((await self.service.ask(first))["ok"])
        for change in ({"session": "a" * 64}, {"channel": "zalo"}):
            other = self.line("Còn hôm qua?", previous=first["event"], **change)
            self.assertFalse((await self.service.ask(other))["ok"])
        second = self.line("Còn hôm qua?", previous=first["event"])
        self.assertTrue((await self.service.ask(second))["ok"])
        self.assertEqual(len(self.fake.calls), 2)
        for offset, reason in ((0, "unrelated"), (601, "expired"), (1, "wrong_parent")):
            event = self.line()
            self.assertTrue((await self.service.ask(event))["ok"])
            self.time += offset
            if reason == "unrelated":
                await self.service.ask(self.line("xem phòng ngủ"))
            prior = first if reason == "wrong_parent" else event
            follow = self.line("Còn hôm qua?", previous=prior["event"])
            self.assertEqual((await self.service.ask(follow))["error"], "clarify")

    async def test_bare_metrics_and_unsupported_periods_cannot_reuse_previous_data(self):
        await self.link()
        for channel in ("app", "zalo"):
            first = self.line(channel=channel)
            self.assertTrue((await self.service.ask(first))["ok"])
            count = len(self.fake.calls)
            for line in ("số bước", "stress", "quãng đường", "tuần này anh tập mấy buổi"):
                result = await self.service.ask(self.line(line, channel=channel, previous=first["event"]))
                self.assertEqual(result, {"ok":False, "error":"clarify"})
            self.assertEqual(len(self.fake.calls), count)

    async def test_restart_reauth_and_retry(self):
        await self.link(save=True)
        await self.service.close()
        self.assertTrue(self.fake.alive)
        previous = len(self.fake.requests)
        self.service = self.new()
        self.assertFalse((await self.admin("status"))["enabled"])
        self.assertFalse((await self.service.ask(self.line()))["ok"])
        self.assertEqual(len(self.fake.requests), previous)
        self.assertTrue((await self.admin(RESUME))["ok"])
        self.assertTrue((await self.service.ask(self.line()))["ok"])
        self.fake.deny_revoke = True
        self.assertEqual((await self.admin("disconnect"))["error"], "revoke_pending")
        self.assertIsNotNone(self.store.value)
        self.assertFalse((await self.admin(RESUME))["ok"])
        self.assertFalse((await self.service.ask(self.line()))["ok"])
        await self.service.close()
        self.service = self.new()
        self.assertTrue((await self.admin("status"))["revoke_pending"])
        self.assertFalse((await self.admin(RESUME))["ok"])
        self.fake.deny_revoke = False
        self.assertTrue((await self.admin("retry"))["ok"])
        self.assertFalse(self.fake.alive)
        self.assertIsNone(self.store.value)
        self.assertFalse(self.service.cache)
        self.assertFalse(self.service.context)

    async def test_revoke_during_pairing(self):
        sent, allow = asyncio.Event(), asyncio.Event()
        async def emit(event):
            sent.set()
            await allow.wait()
        running = asyncio.create_task(self.service.admin(LINK, emit))
        await asyncio.wait_for(sent.wait(), 5)
        self.assertFalse((await self.admin(LINK))["ok"])
        stop = asyncio.create_task(self.admin("disconnect"))
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        allow.set()
        self.assertFalse((await running)["ok"])
        self.assertTrue((await stop)["ok"])
        self.assertFalse(self.fake.calls)
        self.assertFalse(self.fake.alive)

    async def test_administrative_kill_switch_during_report(self):
        await self.link()
        old = self.service.account.read
        async def delayed(*args, **kwargs):
            self.assertTrue(kwargs["live"]())
            await self.admin("pause")
            self.assertFalse(kwargs["live"]())
            return await old(*args, **kwargs)
        self.service.account.read = delayed
        self.assertFalse((await self.service.ask(self.line()))["ok"])
        self.assertFalse(self.fake.calls)
        self.assertFalse(self.service.cache)
        self.assertFalse((await self.service.ask(self.line()))["ok"])

    async def test_failed_persistence_revokes(self):
        self.store.bad_write = True
        result = await self.admin(LINK | {"keep": "access"})
        self.assertFalse(result["ok"])
        self.assertNotIn("do-not-disclose", str(result))
        self.assertFalse(self.fake.alive)
        self.assertFalse(self.service.enabled)
        self.assertIsNone(self.store.value)

    async def test_local_cleanup_failure_is_distinct_from_remote_ack(self):
        await self.link(save=True)
        self.store.bad_clear = True
        result = await self.admin("disconnect")
        self.assertFalse(result["ok"])
        self.assertNotIn("do-not-disclose", str(result))
        self.assertEqual(result["error"], "storage")
        self.assertFalse(self.fake.alive)
        self.assertIsNotNone(self.store.value)
        self.assertFalse((await self.admin(RESUME))["ok"])
        self.store.bad_clear = False
        self.assertTrue((await self.admin("retry"))["ok"])
        self.assertIsNone(self.store.value)
        self.assertEqual(self.fake.revokes, 1)


class TestBudget(unittest.TestCase):
    def test_caps_and_local_midnight(self):
        now = int(datetime(2026, 12, 31, 21, tzinfo=VN).timestamp())
        budget = Budget(None, clock=lambda: now)
        for n in range(MAX_DAILY):
            budget.claim(("app", "zalo")[n % 2])
            if (n + 1) % BURST == 0:
                with self.assertRaisesRegex(Stop, "rate_limit"):
                    budget.claim("app")
                now += 60
        with self.assertRaisesRegex(Stop, "rate_limit"):
            budget.claim("zalo")
        self.assertEqual(sum(budget.counts().values()), MAX_DAILY)
        now = int(datetime(2027, 1, 1, tzinfo=VN).timestamp())
        self.assertEqual(sum(budget.counts().values()), 0)
        budget.claim("app")
        now -= 1
        with self.assertRaisesRegex(Stop, "clock"):
            budget.claim("zalo")
