"""Faults and lifecycle boundaries identified during the independent review."""
from datetime import date
import time
import unittest
from unittest.mock import patch

import test_broker as fixtures
from ownerhealth.common import Stop, today
from ownerhealth.coros import classify, types
from ownerhealth.journal import Journal


FORGET = {"op": "forget", "accepted": True, "statement": "đã tự rút trong ứng dụng COROS"}


class GrantRecovery(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = fixtures.Broker.asyncSetUp
    asyncTearDown = fixtures.Broker.asyncTearDown
    new = fixtures.Broker.new
    link = fixtures.Broker.link
    line = fixtures.Broker.line
    emit = fixtures.Broker.emit
    admin = fixtures.Broker.admin

    async def test_a1_retry_before_explicit_local_removal(self):
        await self.link(save=True)
        self.fake.deny_revoke = True
        self.assertFalse((await self.admin(FORGET))["ok"])
        self.assertFalse((await self.admin("disconnect"))["ok"])
        self.assertFalse((await self.admin(FORGET))["ok"])
        self.assertFalse((await self.admin("retry"))["ok"])
        self.assertTrue((await self.admin("status"))["can_forget"])
        await self.service.close()
        self.service = self.new()
        for invalid in ({"statement": "ok"}, {"statement": ""}, {"accepted": 1},
                        {"statement": "đã hết hạn"}, {"extra": True}):
            self.assertFalse((await self.admin(FORGET | invalid))["ok"])
        self.assertTrue(self.fake.alive)
        self.fake._access = None   # owner has removed the grant in the vendor's app
        result = await self.admin(FORGET)
        self.assertTrue(result["ok"] and result["local_only"])
        self.assertFalse(result["linked"] or result["enabled"] or result["revoke_pending"])
        self.assertFalse(self.store.value or self.journal.notice)
        self.assertEqual(self.fake.revokes, 2)
        self.fake.deny_revoke = False
        self.assertTrue((await self.admin(fixtures.LINK))["linked"])

    async def test_a1_expiry_needs_acknowledgement_without_remote_success(self):
        await self.link(save=True)
        self.journal.clock = lambda: int(time.time()) + 32 * 86400
        status = await self.admin("status")
        self.assertTrue(status["can_forget"] and status["expired"])
        self.assertFalse(status["linked"] or status["enabled"])
        self.assertFalse((await self.admin(FORGET))["ok"])
        self.assertTrue((await self.admin(FORGET | {"statement": "đã hết hạn"}))["local_only"])
        self.assertIsNone(self.store.value)
        self.assertEqual(self.fake.revokes, 0)

    async def test_a2_shutdown_without_ack_ram_only(self):
        await self.link()
        self.assertEqual(set(self.journal.notice), {"region", "phase", "started", "expires"})
        self.fake.deny_revoke = True
        await self.service.close()
        self.assertTrue(self.fake.alive)
        self.assertIsNone(self.store.value)
        self.service = self.new()
        status = await self.admin("status")
        self.assertEqual(status["account"]["region"], "us")
        self.assertTrue(status["expires"] and status["revoke_pending"])
        self.assertFalse(status["linked"] or status["enabled"])
        self.assertFalse((await self.admin(fixtures.LINK))["ok"])
        self.assertFalse((await self.admin("retry"))["ok"])
        self.assertTrue((await self.admin("status"))["can_forget"])
        self.fake._access = None
        self.assertTrue((await self.admin(FORGET))["local_only"])

    async def test_a2_crash_before_or_after_the_authorization(self):
        self.journal.start("us")
        self.service = self.new()
        self.assertTrue((await self.admin("status"))["revoke_pending"])
        self.assertFalse((await self.admin("retry"))["ok"])
        self.assertTrue((await self.admin(FORGET))["local_only"])
        await self.link()
        self.service.account.forget()  # lost RAM on outage
        self.service = self.new()
        self.assertFalse((await self.admin(fixtures.RESUME))["ok"])
        self.assertTrue((await self.admin("status"))["revoke_pending"])
        self.assertTrue(self.fake.alive)

    async def test_a3_401_stops_new_requests_and_usage(self):
        await self.link(save=True)
        self.fake.reject_all = True
        self.assertEqual((await self.service.ask(self.line()))["error"], "sign_in")
        status = await self.admin("status")
        self.assertTrue(status["sign_in"] and status["expires"] and status["revoke_pending"])
        self.assertFalse(status["linked"] or status["enabled"])
        count = len(self.fake.requests)
        self.assertEqual((await self.service.ask(self.line()))["error"], "sign_in")
        self.assertEqual(status["today"]["app"], 1)
        self.assertEqual((await self.admin("status"))["today"], status["today"])
        self.assertEqual(len(self.fake.requests), count)
        self.assertFalse(self.fake.calls)
        self.assertTrue(self.store.blocked())
        self.assertFalse((await self.admin(fixtures.RESUME))["ok"])
        self.assertTrue((await self.admin("disconnect"))["ok"])

    async def test_a3_revoked_on_first_request_after_restart(self):
        await self.link(save=True)
        await self.service.close()
        self.service = self.new()
        self.fake.reject_all = True
        self.assertTrue((await self.admin(fixtures.RESUME))["ok"])
        self.assertEqual((await self.service.ask(self.line()))["error"], "sign_in")
        self.assertFalse((await self.admin("status"))["enabled"])
        self.assertEqual((await self.admin("history"))["history"][0]["code"], "sign_in")

    async def test_a4_admin_only_shape(self):
        await self.link(resume=False)
        request = dict(op="shape", accepted=True, metric="steps", day=today().isoformat())
        for change in ({"metric": "writeWeight"}, {"metric": "geo"},
                       {"day": "2000-01-01"}, {"accepted": 1}, {"extra": True}):
            self.assertFalse((await self.admin(request | change))["ok"])
        self.assertFalse((await self.service.ask(request))["ok"])
        self.assertFalse(self.fake.calls)
        result = await self.admin(request)
        self.assertTrue(result["ok"])
        self.assertEqual(set(result), {"ok", "mask"})
        self.assertNotRegex(str(result["mask"]), r"[1-9]")
        self.assertFalse(self.service.cache)
        self.assertEqual(len(self.fake.calls), 1)
        self.assertEqual((await self.admin("history"))["history"][0]["channel"], "admin")
        self.assertFalse((await self.admin("status"))["enabled"])

    async def test_a5_distinct_reasons(self):
        await self.link()
        self.service.account.exposed = self.service.account.exposed - {"steps"}
        result = await self.service.ask(self.line())
        self.assertEqual(result["missing"], {"steps": "unsupported"})
        self.assertFalse(self.fake.calls)
        for value, expected in (("No data available", "no_data"), ("--", "format"),
                                ("unknown record", "format")):
            with patch("fake_coros._reading", return_value=value):
                result = await self.service.ask(self.line("giấc ngủ hôm nay"))
                self.assertEqual(result["missing"], {"sleep": expected})
                self.assertFalse(result["results"])
        with patch("fake_coros._reading", side_effect=ValueError("do_not_expose")):
            result = await self.service.ask(self.line("giấc ngủ hôm nay"))
            self.assertEqual(result["missing"], {"sleep": "error"})
            self.assertNotIn("do_not_expose", str(result))
        self.assertFalse(self.service.cache)

    async def test_a6_audit_and_ask_separated(self):
        await self.link()
        a = self.line("nhịp tim hôm nay")
        await self.service.ask(a)
        await self.service.ask(self.line("nhịp tim hôm nay"))
        self.assertFalse((await self.service.ask({"op": "history"}))["ok"])
        history = (await self.admin("history"))["history"]
        self.assertEqual(history[0]["code"], "cached")
        self.assertEqual(history[0]["metrics"], ["heart_rate"])
        self.assertEqual(set(history[0]), {"code", "metrics", "at", "channel"})
        for private in (a["line"], a["event"], "bpm", "token", "session"):
            self.assertNotIn(private, str(history))

    async def test_b1_date_continuation_keeps_specific_field_only(self):
        await self.link()
        first = self.line("Hôm nay anh đốt bao nhiêu calo?")
        for question in (first, self.line("Còn hôm qua?", previous=first["event"])):
            reply = await self.service.ask(question)
            self.assertTrue(reply["ok"])
            self.assertIn("120 kcal", str(reply["results"]))
            self.assertNotIn("4200", str(reply["results"]))
        self.assertEqual(len(self.fake.calls), 2)


class HistoryProjection(unittest.TestCase):
    def test_last_fifty_only_and_immutable_results(self):
        history = Journal(None)
        for n in range(59):
            history.begin("app", ["steps"])
            history.finish("partial" if n < 9 else "ok")
        records = history.history()
        self.assertEqual(len(records), 50)
        self.assertTrue(all(entry["code"] == "ok" for entry in records))
        records[0]["metrics"].append("not_accepted")
        self.assertNotIn("not_accepted", str(history.history()))
        for bad in ("employee", "steps 4200", "write"):
            with self.assertRaises(Stop):
                history.begin("zalo", [bad])

    def test_classifier_never_returns_error_text_or_empty_values(self):
        def answer(value, failed=False):
            return types.CallToolResult(content=[types.TextContent(type="text", text=value)], is_error=failed)
        for text, failed, code in (("Server xyz", True, "error"), ("No data", False, "no_data"),
                                   ("No data", True, "error"), ("", False, "format"),
                                   ("2024-03-01\nNo data", False, "format")):
            self.assertEqual(classify(answer(text, failed), "steps", date(2024, 3, 2)), (None, code))
