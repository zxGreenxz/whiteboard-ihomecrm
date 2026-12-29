"""Synthetic two-channel proofs. Never use a live account, gateway or model."""
from concurrent.futures import ThreadPoolExecutor
import contextvars
from copy import deepcopy
from dataclasses import replace
from datetime import timedelta
import json
import time
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

import plugin
from plugin import health_question as health, health_socket, identity
import test_identity as fake


LINE = "Giấc ngủ COROS hôm qua"
SID, TURN, CALL = fake.SID, fake.TURN, fake.CALL
DAY = (health.today() - timedelta(days=1)).isoformat()
SLEEP = {"verified": True, "lines": ["Tổng thời gian ngủ 7 giờ 13 phút"]}
RESULT = {"ok": True, "day": DAY, "source": "COROS", "results": {"sleep": SLEEP},
          "missing": {}, "cached": []}
SCOPE = {"source": "coros", "day": DAY, "metrics": ["sleep"]}


class Private(unittest.TestCase):
    enroll = fake.IdentityTests.enroll
    resolve = fake.IdentityTests.resolve
    authority = fake.IdentityTests.authority
    bind = fake.IdentityTests.bind
    message = fake.IdentityTests.message
    inbound = fake.IdentityTests.inbound
    app = fake.IdentityTests.app
    observe = fake.IdentityTests.observe

    def setUp(self):
        fake.IdentityTests.setUp(self)
        for bucket in ("_health_last", "_health_turns", "_health_veto"):
            self.enterContext(patch.object(identity, bucket, {}))
        self.enterContext(patch.object(identity, "_health_enabled", False))
        self.ready = self.enterContext(patch.object(health_socket, "available", return_value=True))
        self.wire = self.enterContext(patch.object(health_socket, "request", return_value=deepcopy(RESULT)))
        self.tools = {}
        def tool(**kw):
            self.tools[kw["name"]] = kw
            return object()
        self.ctx = NS(register_hook=self.hooks.__setitem__, register_tool=tool)
        plugin.register(self.ctx)
        self.handle = self.tools[health.TOOL]["handler"]
        self.turn = TURN
        self.approval._approval_tool_call_id.set(CALL)

    def pre(self, name=health.TOOL, args=None, call=CALL, sid=SID):
        return self.hooks["pre_tool_call"](tool_name=name, args={} if args is None else args,
                                           session_id=sid, turn_id=self.turn, tool_call_id=call)

    def read(self, *, call=CALL, args=None):
        self.approval._approval_tool_call_id.set(call)
        out = self.handle({} if args is None else args, session_id=SID)
        self.assertNotIn("7 giờ", out)
        self.assertNotIn("COROS", out)
        self.assertNotIn(LINE, out)
        return json.loads(out)["handled"]

    def receive(self, channel="app", line=LINE):
        if channel == "app":
            line = self.app(line)
        else:
            line = self.inbound(self.message(line))
        return self.observe(line, turn=self.turn)

    def display(self, sid=SID):
        return self.hooks["transform_llm_output"](session_id=sid, turn_id=self.turn,
                                                  response_text="Tin cũ hoặc số bịa 999")

    def publish(self, text):
        self.hooks["post_llm_call"](session_id=SID, turn_id=self.turn, assistant_response=text)

    def follow(self, channel, line="Còn hôm nay thì sao?", mid="322"):
        self.turn += "x"
        self.agent._current_turn_id = self.turn
        self.approval._approval_turn_id.set(self.turn)
        if channel == "app":
            self.record["inflight_turn"] = {"user": line, "streaming": True, "started_at": time.time()}
        else:
            event = self.message(line)
            event.message_id = event.source.message_id = mid
            self.agent._persist_user_message_platform_id = mid
            self.bind(SESSION_MESSAGE_ID=mid)
            self.hooks["pre_gateway_dispatch"](event=event, gateway=self.runner)
        return self.observe(line, turn=self.turn)

    def exercise(self, channel):
        self.assertEqual(self.receive(channel), {"context": health.HINT})
        self.assertIsNone(self.pre())
        self.assertTrue(self.read())
        self.assertFalse(self.read())
        self.assertEqual(self.pre()["action"], "block")
        self.assertEqual(self.pre("tool_search", {"queries": [health.TOOL]})["action"], "block")
        self.wire.assert_called_once()
        home, envelope, live = self.wire.call_args.args
        self.assertEqual(home, self.home)
        self.assertEqual(envelope["channel"], channel)
        self.assertEqual(envelope["line"], LINE)
        self.assertIsNone(envelope["previous"])
        self.assertRegex(envelope["session"], "^[0-9a-f]{64}$")
        self.assertRegex(envelope["event"], "^[0-9a-f]{64}$")
        self.assertNotIn(fake.KEY, str(envelope))
        self.assertNotIn(fake.USER, str(envelope))
        self.assertEqual(set(envelope), {"channel", "session", "event", "at", "line", "previous"})
        answer = self.display()
        self.assertIn(SLEEP["lines"][0], answer)
        self.assertNotIn("999", answer)
        self.assertEqual(self.display("shifted-session"), health.NO_READ)
        self.publish(answer)
        self.assertFalse(identity._health_turns)
        self.assertEqual(self.display(), health.NO_READ)
        return envelope

    def exercise_follow(self, channel):
        first = self.exercise(channel)
        # Synthetic consecutive turns may share one Windows clock tick.
        last = identity._peek(identity._health_last, SID)
        identity._cache(identity._health_last, SID, save=replace(last, published=last.published - 1))
        self.assertEqual(self.follow(channel), {"context": health.HINT})
        self.wire.return_value["day"] = health.today().isoformat()
        self.assertIsNone(self.pre())
        self.assertTrue(self.read())
        second = self.wire.call_args.args[1]
        self.assertEqual(second["session"], first["session"])
        self.assertEqual(second["previous"], first["event"])
        self.assertNotEqual(second["event"], first["event"])
        self.assertIn(SLEEP["lines"][0], self.display())

    def test_app_follow(self):
        self.exercise_follow("app")

    def test_dm_follow(self):
        self.exercise_follow("zalo")

    def test_no_socket_no_catalog_and_no_hint(self):
        self.ready.return_value = False
        self.tools.clear()
        plugin.register(self.ctx)
        self.assertEqual(set(self.tools), {identity._TOOL, identity.REPORT})
        self.assertFalse(identity._health_enabled)
        self.assertNotEqual(self.receive(), {"context": health.HINT})
        self.assertFalse(self.read())
        self.assertIsNone(self.pre("web_search"))
        self.wire.assert_not_called()

    def test_only_exact_intermediate_search_then_no_arguments(self):
        self.receive()
        self.assertIsNone(self.pre("tool_search", {"queries": [health.TOOL]}))
        self.assertIsNone(self.pre("tool_describe", {"names": [health.TOOL]}))
        for name, args in (("tool_search", {"queries": ["crm"]}), ("tool_describe", {"names": [health.TOOL, "x"]}),
                           ("tool_call", {"name": health.TOOL}), (health.TOOL, {"text": LINE})):
            self.assertEqual(self.pre(name, args)["action"], "block")
        self.assertFalse(self.read())
        self.assertIsNone(self.pre())
        self.assertFalse(self.read(args={"channel": "zalo"}))
        self.assertFalse(self.read())
        self.wire.assert_not_called()

    def test_all_other_targets_vetoed_even_on_rotated_session(self):
        self.receive("zalo")
        for name in ("terminal", "web_search", "crm_action_run", identity.REPORT, identity._TOOL, "send_message",
                     "cronjob_manage", "memory", "delegate_task", "file_write", "tool_call", "mcp__crm__list"):
            for sid in (SID, "changed"):
                self.assertEqual(self.pre(name, sid=sid)["action"], "block")
        self.assertEqual(self.pre(sid="changed")["action"], "block")
        self.assertEqual(self.display(), health.NO_READ)
        self.wire.assert_not_called()

    def test_parallel_pre_call_has_one_winner(self):
        self.receive()
        def pre(i):
            call = str(i)
            return call if self.pre(call=call) is None else None
        with ThreadPoolExecutor(8) as pool:
            results = [pool.submit(contextvars.copy_context().run, pre, i) for i in range(20)]
        winners = [r.result() for r in results if r.result()]
        self.assertEqual(len(winners), 1)
        self.assertFalse(self.read(call="bad"))
        self.assertTrue(self.read(call=winners[0]))
        self.wire.assert_called_once()

    def test_repeated_hook_invalidates_previous_grant(self):
        self.receive()
        self.assertIsNone(self.pre())
        self.observe(LINE)
        self.assertFalse(self.read())
        self.assertEqual(self.pre()["action"], "block")
        self.assertEqual(self.display(), health.NO_READ)
        self.wire.assert_not_called()

    def test_direct_call_or_nonmatching_proof(self):
        self.assertFalse(self.read())
        self.observe(self.app("Công việc CRM"))
        self.assertEqual(self.pre()["action"], "block")
        self.assertFalse(self.read())
        self.wire.assert_not_called()

    def test_clarify_no_call(self):
        self.assertEqual(self.receive(line="SpO2 đêm qua"), {"context": health.CLARIFY_HINT})
        for name in (health.TOOL, "tool_search", identity.REPORT, "terminal"):
            self.assertEqual(self.pre(name)["action"], "block")
        self.assertEqual(self.display(), health.ASK)
        self.assertFalse(self.read())
        self.wire.assert_not_called()

    def assert_clarifies_after_read(self, channel, line):
        self.exercise(channel)
        last = identity._peek(identity._health_last, SID)
        identity._cache(identity._health_last, SID, save=replace(last, published=last.published - 1))
        self.assertEqual(self.follow(channel, line), {"context": health.CLARIFY_HINT})
        for name in (health.TOOL, "tool_search", "crm_action_run", identity.REPORT):
            self.assertEqual(self.pre(name)["action"], "block")
        self.assertFalse(self.read())
        answer = self.display()
        self.assertEqual(answer, health.ASK)
        self.assertIn("chỉ đọc từng ngày", answer)
        self.assertNotIn("999", answer)
        self.assertNotIn(SLEEP["lines"][0], answer)
        self.publish(answer)
        self.assertFalse(identity._health_last)
        self.wire.assert_called_once()

    def test_app_period_cannot_reuse_last_answer(self):
        self.assert_clarifies_after_read("app", "Tuần này anh ngủ thế nào?")

    def test_dm_bare_label_cannot_reuse_last_answer(self):
        self.assert_clarifies_after_read("zalo", "Quãng đường")

    def test_wrong_owner_and_mixed_channels(self):
        self.app(LINE, fake.Fanout(fake.WS(), fake.WS(user="not-owner")))
        self.observe(LINE)
        self.assertEqual(self.pre()["action"], "block")
        self.assertFalse(self.read())
        self.wire.assert_not_called()

    def test_edited_and_inflight_voice(self):
        for key, value in (("voice_turn", True), ("_turn_user_input", "extra"), ("voice_live_context", True)):
            self.app(LINE)
            self.record[key] = value
            self.observe(LINE)
            self.assertEqual(self.pre()["action"], "block")
            self.assertFalse(self.read())
        self.wire.assert_not_called()

    def test_app_mismatch_cron_secondary_profile_and_child(self):
        for field, other in (("CRON_SESSION", "1"), ("SESSION_PROFILE", "other"), ("SESSION_THREAD_ID", "123")):
            self.app(LINE)
            self.bind(**{field: other})
            self.observe(LINE)
            self.assertFalse(self.read())
            self.assertEqual(self.pre()["action"], "block")
            self.bind(**{field: ""})
        self.observe(self.app(LINE), parent="child")
        self.assertEqual(self.pre()["action"], "block")
        self.observe(self.app(LINE) + " ")
        self.assertEqual(self.pre()["action"], "block")
        self.wire.assert_not_called()

    def test_group_relay_voice_media_reply_and_forward_never_read(self):
        for field, value in (("chat_type", "group"), ("delivered_via_upstream_relay", True), ("user_id", "777"),
                             ("profile", "someone"), ("is_bot", True)):
            ev = self.message(LINE)
            setattr(ev.source, field, value)
            self.observe(self.inbound(ev))
            self.assertEqual(self.pre()["action"], "block")
        for field, value in (("internal", True), ("metadata", {"edited": True}), ("media_urls", ["image"]),
                             ("auto_skill", "nested"), ("prompt_response", True)):
            ev = self.message(LINE)
            setattr(ev, field, value)
            self.observe(self.inbound(ev))
            self.assertEqual(self.pre()["action"], "block")
        for ev in (self.message(LINE, reply=True), self.message(identity._VOICE + LINE),
                   self.message("[Nội dung Zalo chuyển tiếp]\n" + LINE), self.message(LINE + "\n" + LINE)):
            self.observe(self.inbound(ev))
            self.assertEqual(self.pre()["action"], "block")
        self.wire.assert_not_called()

    def test_previous_event_changed_before_read(self):
        self.receive("zalo")
        self.assertIsNone(self.pre())
        second = self.message("Khác")
        second.message_id = second.source.message_id = "322"
        self.inbound(second)
        self.assertFalse(self.read())
        self.wire.assert_not_called()

    def test_disconnect_during_read_discards_result(self):
        self.receive()
        self.assertIsNone(self.pre())
        def drop(home, req, live):
            live()
            self.bound.closed = True
            return RESULT
        self.wire.side_effect = drop
        self.assertFalse(self.read())
        self.assertEqual(self.display(), health.NO_READ)

    def test_changed_owner_at_output(self):
        self.receive()
        self.assertIsNone(self.pre())
        self.assertTrue(self.read())
        self.bound.auth_identity = fake.WS("swapped").auth_identity
        self.assertEqual(self.display(), health.NO_READ)
        self.publish(health.NO_READ)
        self.assertFalse(identity._health_last)

    def test_changed_flag_before_display(self):
        self.receive()
        self.assertIsNone(self.pre())
        self.assertTrue(self.read())
        self.ready.return_value = False
        self.assertEqual(self.display(), health.NO_READ)

    def test_intervening_zalo_even_without_llm(self):
        self.exercise("zalo")
        extra = self.message("không liên quan")
        extra.message_id = extra.source.message_id = "325"
        self.inbound(extra)
        self.follow("zalo")
        self.assertEqual(self.pre()["action"], "block")
        self.assertEqual(self.wire.call_count, 1)

    def test_intervening_app_consumes_followup(self):
        self.exercise("app")
        self.follow("app", "Xem phiếu CRM")
        self.assertIsNone(self.pre(identity.REPORT))
        self.follow("app")
        self.assertEqual(self.pre()["action"], "block")
        self.wire.assert_called_once()

    def test_competing_output_cannot_create_followup(self):
        self.receive()
        self.assertIsNone(self.pre())
        self.assertTrue(self.read())
        self.publish(self.display() + "!")
        self.assertFalse(identity._health_last)
        self.follow("app")
        self.assertEqual(self.pre()["action"], "block")

    def test_too_old_never_uses_history(self):
        self.app(LINE)
        self.record["inflight_turn"]["started_at"] -= health.FRESH + 1
        self.observe(LINE)
        self.assertEqual(self.pre()["action"], "block")
        self.assertIn("quá hạn", self.display())
        self.wire.assert_not_called()

    def test_refuse_arbitrary_response_and_no_source_substitution(self):
        self.receive(line="Giấc ngủ Mi Fitness hôm qua")
        self.assertIsNone(self.pre())
        self.assertFalse(self.read())
        self.assertEqual(self.display(), health.NO_READ)

    def test_crm_and_meter_clauses_untouched(self):
        for line in ("Tính tất cả chỉ số hôm nay", "Tất cả chỉ số hôm nay", "Công việc phòng ngủ",
                     "Hôm nay anh nên tập nặng hay nhẹ?", "Tuần này CRM có mấy phòng ngủ?",
                     "Các bước giải quyết phiếu 302", "Gửi tim cho khách", "Xem giấc ngủ rồi ghi vào CRM"):
            self.assertNotEqual(self.receive(line=line), {"context": health.HINT})
            self.assertIsNone(self.pre("crm_action_run"))
            self.assertEqual(self.pre()["action"], "block")
        self.wire.assert_not_called()


class Response(unittest.TestCase):
    def test_only_well_formed_unavailable_has_a_retry_message(self):
        error = {"ok": False, "error": "unavailable"}
        self.assertEqual(health.answer(SCOPE, error), ("Tạm thời chưa đọc được dữ liệu. Anh thử hỏi lại sau.", False))
        for malformed in (error | {"extra": "unexpected"}, error | {"ok": 0}, error | {"error": None}):
            with self.assertRaises(ValueError):
                health.answer(SCOPE, malformed)
        self.assertEqual(health.answer(SCOPE, error | {"error": "other"}), (health.NO_READ, False))

    def test_validate_partition_day_and_format(self):
        for bad in ({"extra": 1}, {"source": "Mi"}, {"day": "2000-01-01"}, {"ok": 1}, {"results": {}},
                    {"cached": ["steps"]}, {"missing": {"sleep": "no_data"}},
                    {"results": {"sleep": SLEEP | {"raw": "secret"}}},
                    {"results": {"sleep": SLEEP | {"verified": False}}},
                    {"results": {"sleep": SLEEP | {"lines": ["x\nx"]}}},
                    {"results": {"sleep": SLEEP | {"lines": ["https://example.org"]}}}):
            with self.assertRaises(ValueError):
                health.answer(SCOPE, RESULT | bad)

    def test_expiry_warning_keeps_source_and_never_displays_raw_notice(self):
        out, ok = health.answer(SCOPE, RESULT | {"renew_before": "2027-01-03"})
        self.assertTrue(ok)
        self.assertIn("03/01/2027", out)
        with self.assertRaises(ValueError):
            health.answer(SCOPE, RESULT | {"renew_before": "2027-02-31"})
        with self.assertRaises(ValueError):
            health.answer(SCOPE, RESULT | {"renew_before": "outside"})

    def test_partial_and_unlinked(self):
        text, ok = health.answer(SCOPE | {"metrics": ["sleep", "steps"]},
                                 RESULT | {"missing": {"steps": "no_data"}, "cached": ["sleep"]})
        self.assertTrue(ok)
        self.assertIn("5 phút", text)
        self.assertIn("chưa có dữ liệu", text)
        answer, ok = health.answer(SCOPE, {"ok": False, "error": "mi_not_linked"})
        self.assertFalse(ok)
        self.assertIn("Mi Fitness", answer)
        answer, ok = health.answer(SCOPE, {"ok": False, "error": "token-example"})
        self.assertFalse(ok)
        self.assertEqual(answer, health.NO_READ)
