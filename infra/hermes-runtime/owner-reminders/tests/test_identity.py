"""No network. Synthetic owner sessions, real ContextVars and local enrollment files."""
from concurrent.futures import ThreadPoolExecutor
import contextvars
from dataclasses import FrozenInstanceError
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

from plugin import actions, identity, runtime, zalo


ZALO = dict(accountId="12345678-1234-4123-8123-123456789abc", ownUid="111", pairedUid="222",
            mainUid="222", profile="owner", generation="abcdef12-1234-4123-8123-123456789abc")
KEY, SID, TURN, CALL = "agent:main:zalo_personal:dm:222", "session1", "turn1", "call1"
USER = "fixture-owner"
CONFIRM = "Xác nhận CNF-ABCDEF12"


def principal(auth):
    raw = (auth["provider"] + "\0" + auth["user_id"]).encode()
    return "principal:dashboard:" + hashlib.sha256(raw).hexdigest()[:32]


class WS:
    def __init__(self, user=USER, provider="basic"):
        self.auth_identity = {"provider": provider, "user_id": user}
        self.closed = False


class Fanout:
    def __init__(self, *peers):
        self.peers = list(peers)


def peers(record):
    target = record["transport"]
    return [peer for peer in (target.peers if isinstance(target, Fanout) else [target]) if not peer.closed]


def rendered(event, source, text):
    if event.reply_to_message_id:
        return f'[Replying to your previous message: "{event.reply_to_text}"]\n\n{text}'
    return text


def variable(name, value):
    var = contextvars.ContextVar(name, default=None)
    var.set(value)
    return var


class IdentityTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve() / ".hermes" / "profiles" / "owner"
        self.path = self.home / "plugins" / runtime.NAME / "dashboard.json"
        self.path.parent.mkdir(parents=True)
        self.enroll(principal(WS().auth_identity))
        self.hooks = {}
        self.enterContext(patch.object(identity, "_typing_v6", True))
        identity.register(NS(register_hook=self.hooks.__setitem__))
        self.values = {}
        for key in ("SESSION_PROFILE", "SESSION_PLATFORM", "SESSION_SOURCE", "SESSION_KEY", "SESSION_CHAT_ID",
                    "SESSION_CHAT_TYPE", "SESSION_USER_ID", "SESSION_SCOPE_ID", "SESSION_MESSAGE_ID", "SESSION_ID",
                    "SESSION_USER_ID_ALT", "SESSION_THREAD_ID", "SESSION_PARENT_CHAT_ID", "CRON_SESSION",
                    "UI_SESSION_ID", "BROWSER_CONTROL_PRINCIPAL", "BROWSER_CONTROL_TRANSPORT_FAMILY"):
            self.values["HERMES_" + key] = variable(key, "")
        self.approval = NS(_approval_session_id=variable("session_id", SID),
                           _approval_turn_id=variable("turn_id", TURN), _approval_tool_call_id=variable("call_id", CALL),
                           _approval_session_key=variable("session_key", KEY))
        self.agent = NS(session_id=SID, _current_turn_id=TURN, _persist_user_message_platform_id="321",
                        _parent_session_id="", _interrupt_requested=False)
        self.adapter = NS(platform="zalo_personal", is_connected=True, _channel=ZALO.copy(), _client=object(),
                          _profile="owner", _paired_uid="222", _generation=ZALO["generation"])
        self.store = NS(bindings={"zalo": zalo.binding_digest(ZALO)})
        self.runner = NS(_running=True, _draining=False, _primary_profile_name="owner", _running_agents={KEY: self.agent},
                         _authorization_adapter=self.resolve, _session_key_for_source=lambda src: KEY,
                         _prepend_inbound_reply_context=rendered)
        self.browser = NS(_principal_digest=principal, _is_authenticated_identity=lambda auth: isinstance(auth, dict))
        self.tui = NS(_sessions_lock=threading.RLock(), _current_runtime_session_record=variable("record", None),
                      _methods_browser_control=self.browser, _session_live_transports=peers, FanoutTransport=Fanout,
                      _current_session_steer_authority=self.authority,
                      _transport_auth_user_id=lambda peer: ":".join(peer.auth_identity[k] for k in ("provider", "user_id")))
        self.busy = set()
        modules = {
            "tools": NS(approval_context=self.approval,
                        approval=NS(has_blocking_approval=lambda key: "approval" in self.busy),
                        clarify_gateway=NS(get_pending_for_session=lambda key, **kw: True if "clarify" in self.busy else None),
                        slash_confirm=NS(get_pending=lambda key: {} if "slash" in self.busy else None)), "gateway": NS(), "gateway.config": NS(Platform=str),
            "gateway.session_context": NS(_VAR_MAP=self.values), "gateway.run": NS(_gateway_runner_ref=lambda: self.runner),
            "gateway.platforms": NS(), "gateway.platforms.event": NS(MessageType=NS(TEXT="text")),
            "tui_gateway": NS(server=self.tui), "tui_gateway.ws": NS(WSTransport=WS),
            "tui_gateway.session_transports": NS(_session_transport_lock=threading.RLock()),
        }
        self.current = self.enterContext(patch.object(runtime, "current", return_value=(self.store, False)))
        self.enterContext(patch.object(runtime, "checked_home", return_value=self.home))
        self.enterContext(patch.dict(sys.modules, modules))
        for name in ("_events", "_turns", "_calls", "_reserved", "_screens", "_arrivals"):
            self.enterContext(patch.object(identity, name, {}))

    def enroll(self, pin):
        self.path.write_text(json.dumps({"version": 1, "principal": pin}), encoding="utf-8")
        self.path.chmod(0o600)

    def resolve(self, platform, profile):
        self.assertEqual((platform, profile), ("zalo_personal", "owner"))
        return self.adapter

    def authority(self, ui):
        if ui != "window" or self.bound is None:
            return None, None
        if self.bound is self.record["transport"] or self.bound in peers(self.record):
            return self.bound, self.record
        return None, None

    def bind(self, **fields):
        for name, value in fields.items():
            self.values["HERMES_" + name].set(value)

    def message(self, text=CONFIRM, reply=False):
        src = NS(platform="zalo_personal", profile="owner", chat_type="dm", chat_id="222", user_id="222",
                 scope_id=ZALO["accountId"], message_id="321", is_bot=False, thread_id=None, user_id_alt=None,
                 parent_chat_id=None, delivered_via_upstream_relay=False, profile_route_rejected=False)
        return NS(text=text, source=src, user_id="222", message_id="321", timestamp=datetime.now(timezone.utc),
                  message_type="text", internal=False, reply_expected=True, media_urls=[], media_types=[],
                  metadata={}, raw_message=None, ledger_message_id=None, reply_anchor_override=None, auto_skill=None,
                  channel_context=None, prompt_response=None, reply_to_message_id="801" if reply else None,
                  reply_to_text=CONFIRM if reply else None, reply_to_is_own_message=reply, allow_gateway_control=not reply)

    def inbound(self, event=None):
        event = event or self.message()
        self.bind(SESSION_PLATFORM="zalo_personal", SESSION_PROFILE="owner", SESSION_KEY=KEY, SESSION_CHAT_ID="222",
                  SESSION_CHAT_TYPE="dm", SESSION_USER_ID="222", SESSION_MESSAGE_ID="321", SESSION_SCOPE_ID=ZALO["accountId"])
        self.assertIsNone(self.hooks["pre_gateway_dispatch"](event=event, gateway=self.runner))
        return rendered(event, event.source, event.text)

    def app(self, text=CONFIRM, transport=None):
        self.bound = transport or WS()
        self.record = {"running": True, "session_key": "appkey", "source": "webui", "profile_home": str(self.home),
                       "agent": self.agent, "auth_user_id": "basic:" + USER, "transport": self.bound,
                       "inflight_turn": {"user": text, "started_at": time.time(), "streaming": True}}
        self.tui._current_runtime_session_record.set(self.record)
        self.bind(SESSION_PROFILE="owner", SESSION_SOURCE="webui", SESSION_KEY="appkey", SESSION_ID=SID,
                  UI_SESSION_ID="window", BROWSER_CONTROL_PRINCIPAL="", BROWSER_CONTROL_TRANSPORT_FAMILY="")
        self.approval._approval_session_key.set("appkey")
        if isinstance(self.bound, WS) and self.bound.auth_identity:
            self.bind(BROWSER_CONTROL_PRINCIPAL=principal(self.bound.auth_identity),
                      BROWSER_CONTROL_TRANSPORT_FAMILY="cloud-ticket-ws")
        return text

    def observe(self, message, *, parent="", sid=SID, turn=TURN):
        return self.hooks["pre_llm_call"](session_id=sid, turn_id=turn, parent_session_id=parent,
                                          user_message=message, conversation_history=[{"content": CONFIRM}])

    def before(self, call=CALL, tool="ihome_owner_reminder", turn=TURN):
        self.assertIsNone(self.hooks["pre_tool_call"](
            tool_name=tool, args={"text": CONFIRM, "user_id": USER, "reply_id": "888"}, turn_id=turn,
            tool_call_id=call, session_id=SID))

    def run_call(self, message):
        self.observe(message)
        self.before()
        return identity.identify(SID)

    def denied(self, sid=SID):
        with self.assertRaisesRegex(ValueError, "^owner_context_required$"):
            identity.identify(sid)

    def test_suggest_report_only_when_owner_explicitly_asks(self):
        hint = self.observe(self.app("Báo cáo công việc tuần trước của CRM"))
        self.assertIn("ihome_owner_task_report", hint["context"])
        self.assertNotIn("ihome_owner_reminder", hint["context"])
        hint = self.observe(self.app("Nhắc tôi xem báo cáo công việc CRM lúc 9 giờ mai"))
        self.assertEqual(hint["context"], identity._CHOICE_HINT)

    def test_report_cannot_reuse_an_edit_or_skip_final_peer_check(self):
        self.observe(self.app("Xem báo cáo tuần qua"))
        self.before()
        with self.assertRaises(ValueError):
            identity.report_guard(SID)
        self.before(tool=identity.REPORT)
        self.denied()
        self.before(tool=identity.REPORT)
        check = identity.report_guard(SID)
        self.assertEqual(check().channel, "app")
        self.assertEqual(check().channel, "app")
        self.record["auth_user_id"] = "basic:other"
        with self.assertRaises(ValueError):
            check()

    def test_observes_only_then_binds_actual_tool(self):
        self.path.unlink()  # Missing dashboard enrollment must not disable the paired DM.
        text = self.inbound()
        hint = self.observe(text)
        self.current.assert_not_called()
        self.assertIn("ihome_owner_reminder", hint["context"])
        self.assertNotIn("ABCDEF12", hint["context"])
        self.denied()
        self.before()
        actor = identity.identify(SID)
        self.assertEqual((actor.channel, actor.event_id, actor.session_key, actor.text, actor.reply_id, actor.voice),
                         ("zalo", "321", KEY, CONFIRM, "", False))
        with self.assertRaises(FrozenInstanceError):
            actor.event_id = "555"
        self.assertNotIn(CONFIRM, repr(actor))
        self.current.assert_called_once_with(self.home)
        self.denied()  # The pre-tool witness is single-use.

    def test_generated_args_history_and_non_command_text_cannot_confirm(self):
        for text in ("Ghi chú riêng", "theo tôi " + CONFIRM, CONFIRM + "\nDòng 2", CONFIRM + "0",
                     "Bỏ CNF-1234567G", CONFIRM + "?", CONFIRM + "..", "Xong", "hoãn 20 phút"):
            with self.subTest(text=text):
                actor = self.run_call(self.inbound(self.message(text)))
                self.assertEqual((actor.text, actor.reply_id), ("", ""))
        self.assertIsNone(self.observe(self.inbound(self.message("Chào buổi sáng"))))
        discard = "BỎ cnf-a1b2c3d4"
        self.assertEqual(self.run_call(self.inbound(self.message(discard))).text, discard)

    def test_mobile_whitespace_and_automatic_period_accept_only_the_whole_command(self):
        for text in ("  Xác nhận  CNF-ABCDEF12  ", CONFIRM + ".\n", "Xác\nnhận CNF-ABCDEF12。"):
            self.assertEqual(self.run_call(self.inbound(self.message(text))).text, CONFIRM)
            # A Dashboard turn runs in its own context, separate from the DM.
            def submit():
                self.bind(SESSION_PLATFORM="", SESSION_MESSAGE_ID="", SESSION_CHAT_ID="", SESSION_CHAT_TYPE="",
                          SESSION_USER_ID="", SESSION_SCOPE_ID="")
                return self.run_call(self.app(text))
            self.assertEqual(contextvars.copy_context().run(submit).text, CONFIRM)
        for text, normalized in (("xong. ", "xong"), ("\nhoãn   15 phút !", "hoãn 15 phút"),
                                 ("xong? ", ""), ("xong. Xem lịch", "")):
            self.assertEqual(self.run_call(self.inbound(self.message(text, reply=True))).text, normalized)

    def test_zalo_clock_skew_clamped_to_receipt_time(self):
        now = int(time.time())
        with patch.object(time, "time", return_value=now):
            for seconds in (2, 5, 6, -600):
                event = self.message()
                event.timestamp = datetime.fromtimestamp(now + seconds, timezone.utc)
                if seconds in (2, 5):
                    self.assertEqual(self.run_call(self.inbound(event)).received_at, now)
                else:
                    self.observe(self.inbound(event))
                    self.before()
                    self.denied()

    def test_reply_only_uses_fresh_text_and_bot_pointer(self):
        # The quote contains CONFIRM. It must not even suggest the tool.
        self.assertIsNone(self.observe(self.inbound(self.message("Cảm ơn", reply=True))))
        for text in ("xong", "HOÃN 15 PHÚT", "Hoãn 1 phút", CONFIRM, "hoãn 0 phút", "hoãn 12 phút\nxong", "ok"):
            with self.subTest(text=text):
                actor = self.run_call(self.inbound(self.message(text, reply=True)))
                self.assertEqual(actor.reply_id, "801")
                self.assertEqual(actor.text, text if text in ("xong", "HOÃN 15 PHÚT", "Hoãn 1 phút") else "")

    def test_rejects_forwarded_merged_or_wrong_origin(self):
        for values in ({"reply_to_is_own_message": False}, {"allow_gateway_control": True},
                       {"reply_to_message_id": "123\n"}, {"reply_to_text": None}):
            event = self.message("xong", reply=True)
            vars(event).update(values)
            self.observe(self.inbound(event))
            self.before()
            self.denied()
        for values in ({"text": "[Nội dung Zalo chuyển tiếp. Tin forward]\n" + CONFIRM},
                       {"text": "[Replying to: \"ghi chú\"]\n\n" + CONFIRM}, {"message_id": "322"},
                       {"allow_gateway_control": False}, {"user_id": "111"}, {"internal": True},
                       {"metadata": {"forward": True}}, {"raw_message": {"fw": True}}, {"media_urls": ["file"]},
                       {"ledger_message_id": "322"}, {"reply_anchor_override": "other"}, {"reply_expected": None}):
            event = self.message()
            vars(event).update(values)
            self.observe(self.inbound(event))
            self.before()
            self.denied()
        self.observe(self.inbound() + "\nGhép thêm câu khác")
        self.before()
        self.denied()

    def interact(self, text, turn, *, zalo_chat=False, at=None):
        self.agent._current_turn_id = turn
        self.approval._approval_turn_id.set(turn)
        if zalo_chat:
            msg = self.message(text)
            msg.message_id = msg.source.message_id = self.agent._persist_user_message_platform_id = turn
            if at is not None:
                msg.timestamp = datetime.fromtimestamp(at, timezone.utc)
            message = self.inbound(msg)
            self.bind(SESSION_MESSAGE_ID=turn)
        else:
            message = self.app(text)
            if at is not None:
                self.record["inflight_turn"]["started_at"] = at
        return self.observe(message, turn=turn)

    def choice(self, action="confirm_numbers", *, tool="ihome_owner_reminder"):
        turn = self.agent._current_turn_id
        block = self.hooks["pre_tool_call"](tool_name=tool, args={"action": action},
                turn_id=turn, tool_call_id=CALL, session_id=SID)
        self.assertIsNone(block)
        return identity.identify(SID)

    def final(self, turn, text="1. Còn thiếu giờ\n2) Anh chốt lúc nào?\nok 78", *, genuine=True):
        final = self.hooks["transform_llm_output"](response_text=text, session_id=SID, turn_id=turn)
        self.hooks["post_llm_call"](session_id=SID, turn_id=turn,
                                    assistant_response=final if genuine else text)
        # Separate synthetic arrivals on coarse Windows clocks without
        # rewinding time during the host's permission recheck.
        published = identity._peek(identity._screens, SID)
        if published and published.turn == turn and published.published:
            published.published -= 0.25
        return final

    def offer(self, *, genuine=True, zalo_chat=False, turn="a", start=7):
        self.interact("Sổ riêng, nhắc anh hai việc ngày mai", turn, zalo_chat=zalo_chat)
        deadline = int(time.time()) + 600
        for num in (start, start+1):
            actor = self.choice("create")
            identity.observe_result(SID, actor, dict(ok=True, state="preview", source="d"*64, number=num,
                confirm_code=f"CNF-{num:08X}", card=f"{num} · Gọi nhà cung cấp · 09:00",
                expires_at=deadline, notices=["Chưa bật nhắc Zalo và ứng dụng."]))
        return self.final(turn, genuine=genuine)

    def test_turn_reserves_ok_numbers_before_any_lookup(self):
        # Even when the originating principal or the live session is gone,
        # the message must never confirm a second, unrelated operation.
        for i, text in enumerate(("ok 3", "OK 1,2", "Ok   33 .", "ok 0", "ok 1\nchốt", "ok 1 1", "ok 4?",
                     "ok\t2", "ok １", "[Replying to …]\nok 2", identity._VOICE + "ok 2",
                     identity._FORWARDED + "] ok 2", "ok 1 và 2", "ok 1 nhé", "“OK 2”")):
            with self.subTest(text=text):
                key = f"reserved{i}"
                self.observe(text, turn=key, parent="unverified")
                for tool in ("crm_action_run", "ihome_owner_task_report", "cronjob_manage", "terminal",
                             "send_message", "tool_call", "execute_code"):
                    veto = self.hooks["pre_tool_call"](tool_name=tool, session_id=SID, turn_id=key,
                            tool_call_id="abc", args={"action": "confirm", "consentText": "ok"})
                    self.assertEqual(veto["action"], "block")
                    self.assertIn("CRM", veto["message"])
                for tool in ("tool_search", "tool_describe"):
                    self.assertIsNone(self.hooks["pre_tool_call"](tool_name=tool, session_id=SID, turn_id=key))
        self.assertIsNone(self.hooks["pre_tool_call"](tool_name="crm_action_run", session_id=SID, turn_id="other"))
        self.current.assert_not_called()

    def test_only_number_lines_are_reserved_even_before_auth_or_after_session_rotation(self):
        quote = '[Replying to your previous message: "Bản trước\nok 12 13\nGõ ok 12 13 để lưu"]\n\n'
        for i, sample in enumerate(("ok 1", "OK 1 2 3 4", "ok1", "ok 1 và 2 nhé", "ok, 12 nha em",
                "Ok mục số 19 luôn ạ", "ok 3, 0", "ok ３", "Ok 1\nok 2", quote + "ok 12",
                quote + "Lời mới\nok 3", [{"type": "text", "text": "ok 4?"}],
                "oke 1", "okay 1", "oki 1", "Dạ ok 1 2", "ok từ 1 đến 3")):
            with self.subTest(i=i):
                turn = f"deny{i}"
                self.observe(sample, turn=turn, parent="unverified")
                for name in ("mcp_ihomecrm_crm_action_run", "cronjob_manage", "send_message", "terminal"):
                    veto = self.hooks["pre_tool_call"](tool_name=name, session_id="rotated",
                            turn_id=turn, tool_call_id=CALL, args={"action":"confirm"})
                    self.assertEqual(veto["action"], "block")
        self.current.assert_not_called()

    def test_business_or_quoted_text_preserves_dispatch_and_output(self):
        quote = '[Replying to your previous message: "Bản trước\nok 12 13\nGõ ok 12 13 để lưu"]\n\n'
        examples = ("khách nói ok 5 triệu, ghi cọc phòng 302 giúp anh", "ok 302 giữ 8 tiếng nhé",
                    "Ok 2 tiếng nữa anh qua, hôm nay phòng nào trống?", "ok 3tr5 nha em",
                    "Khách nhắn:\nok 3tr5 nha em", quote + "Cho xem phòng",
                    "Gõ ok 12 13 để lưu", "> ok 12 13\nTra CRM cho anh")
        for dm in (True, False):
            for i, text in enumerate(examples):
                turn = f"crm{int(dm)}{i}"
                with self.subTest(dm=dm, i=i):
                    self.assertFalse(identity._number_like(text))
                    self.assertNotEqual(identity._app_choice(text, "")[1], identity._NUMBER_HINT)
                    self.assertNotEqual(identity._hint(text), identity._NUMBER_HINT)
                    self.interact(text, turn, zalo_chat=dm)
                    self.assertIsNone(self.hooks["pre_tool_call"](tool_name="mcp_ihomecrm_crm_action_run",
                            session_id=SID, turn_id=turn, tool_call_id=CALL, args={"action": "preview"}))
                    # Returning None leaves the engine's original text untouched.
                    self.assertIsNone(self.final(turn, "Câu trả lời CRM"))
        self.current.assert_not_called()

    def test_near_selections_reserve_the_turn_but_never_approve_even_with_an_offer(self):
        samples = ("oke 1 2", "okay 1 2", "dạ ok 1 2", "ok 1 đến 3", "ok 1 2 3 rồi",
                   "ok 1 tới 2", "ok 1 2 được", "Dạ, OKIE 1 và 2 nhé",
                   "Em ơi, oki 1 2", "OK 1 den 2 roi", "ok 1 toi 2 duoc", "OKÊ 1 2")
        self.check_near_selections(samples)

    def test_range_requests_and_colloquial_selections_do_not_double_as_consent(self):
        self.check_near_selections((
            "ok từ 1 đến 3", "ok 1 2 giùm anh", "ok 1 2 nha chị",
            "Dạ OK từ mục 1 tới 3 nhé", "ok 1 2 dùm em", "ok 1 2 nha e", "ok 1 2 giúp mình",
            "ok 1 2 nhé bạn", "ok 1 2 hộ anh", "ok tu 1 den 3", "ok 1 2 gium anh", "ok 1 2 nha chi",
            "Ok, 1 2 vậy nhé", "ok 1 2 cảm ơn", "ok 1 2 cám ơn em", "ok 1 2 cam on a",
        ))

    def test_broad_acknowledgements_veto_after_a_card_but_never_approve(self):
        self.check_near_selections((
            "đồng ý 1 2", "da, dong y 1 2", "Vậy anh đồng ý mục 1, 2", "yes 1 2",
            "xác nhận 1 2", "đúng rồi 1 2", "Dạ xác nhận số 1 và 2", "xac nhan 1 2",
        ), broad=True)

    def check_near_selections(self, samples, *, broad=False):

        def exercise(dm):
            for i, text in enumerate(samples):
                with self.subTest(dm=dm, i=i):
                    turn = f"near{int(dm)}x{i}"
                    self.offer(zalo_chat=dm, turn=turn+"offer", start=1)
                    hint = self.interact(text, turn, zalo_chat=dm)
                    self.assertEqual(identity._number_like(text), not broad)
                    self.assertEqual(hint["context"], identity._NUMBER_HINT)
                    self.assertEqual(identity._preview_words(text), text if broad else "")
                    for session in (SID, "rotated"):
                        for name in ("crm_action_run", "mcp_ihomecrm_crm_action_run", "cronjob_manage"):
                            gate = self.hooks["pre_tool_call"](session_id=session, turn_id=turn,
                                tool_call_id=CALL, tool_name=name, args={"action": "confirm", "consentText": text})
                            self.assertEqual(gate["action"], "block")
                    self.assertEqual(actions.selection(text), ())
                    actor = self.choice()
                    self.assertEqual((actor.text, actor.preview_event, actor.offered), ("", "", ()))
                    self.assertNotIn("Đã lưu.", self.final(turn, "Đã lưu."))

        for dm in (False, True):
            contextvars.copy_context().run(exercise, dm)

    def test_broad_veto_requires_a_live_card_in_the_same_conversation(self):
        matching = ("đồng ý 1", "xác nhận việc 2", "yes 1", "xác nhận 1 2", "đúng rồi 2",
                    "xác nhận 1 302", "xác nhận 302 2")
        other = ("xác nhận 302", "đúng rồi 302", "đồng ý 5000000", "xác nhận 0901234567",
                 "yes 312", "xác nhận 01:02", "đồng ý 1/2/2026", "đồng ý 28/12/2026",
                 "xác nhận 302\nKhách số 1")

        def exercise(dm):
            for state in ("none", "live", "expired", "unpublished", "other", "intervening"):
                for i, text in enumerate((*matching, *other)):
                    with self.subTest(dm=dm, state=state, text=text):
                        turn = f"scope{int(dm)}x{i}{state}"
                        if state != "none":
                            self.offer(zalo_chat=dm, turn=turn+"offer", start=1, genuine=state != "unpublished")
                            previous = identity._peek(identity._screens, SID)
                            if state == "other":
                                previous.anchor = (*previous.anchor[:2], "another-principal")
                            elif state == "intervening":
                                self.interact("Xem phòng 302", turn+"gap", zalo_chat=dm)
                                self.assertIsNone(self.final(turn+"gap", "Phòng 302"))
                        at = previous.expires if state == "expired" else int(time.time()*1000)/1000
                        with patch.object(time, "time", return_value=at):
                            hint = self.interact(text, turn, zalo_chat=dm, at=at)
                            self.assertIn((SID, turn), identity._turns)
                            veto = state == "live" and text in matching
                            self.assertEqual(hint, {"context": identity._NUMBER_HINT} if veto else None)
                            for session in (SID, "rotated"):
                                gate = self.hooks["pre_tool_call"](session_id=session, turn_id=turn,
                                    tool_call_id=CALL, tool_name="mcp_ihomecrm_crm_action_run",
                                    args={"action": "confirm", "consentText": text})
                                if veto:
                                    self.assertEqual(gate["action"], "block")
                                else:
                                    self.assertIsNone(gate)
                            self.assertEqual(actions.selection(text), ())
                            actor = self.choice()
                            self.assertEqual((actor.text, actor.preview_event, actor.offered), ("", "", ()))
                            out = self.final(turn, "Câu trả lời CRM")
                            if veto:
                                self.assertNotIn("Câu trả lời CRM", out)
                                self.assertIn("xác nhận phòng 302", out)
                            else:
                                self.assertIsNone(out)
        for dm in (False, True):
            contextvars.copy_context().run(exercise, dm)

    def test_room_number_does_not_loop_and_the_crm_example_escapes_a_real_overlap(self):
        def exercise(dm):
            def check(turn, text, *, veto):
                self.interact(text, turn, zalo_chat=dm)
                gate = self.hooks["pre_tool_call"](session_id=SID, turn_id=turn, tool_call_id=CALL,
                    tool_name="mcp_ihomecrm_crm_action_run", args={"action": "confirm", "consentText": text})
                answer = self.final(turn, "Câu trả lời CRM")  # No actual tool call.
                if veto:
                    self.assertEqual(gate["action"], "block")
                    self.assertIn("xác nhận phòng 302", answer)
                else:
                    self.assertIsNone(gate)
                    self.assertIsNone(answer)
            self.offer(zalo_chat=dm, start=1, turn="first")
            for i in range(4):
                check(f"room{i}", "xác nhận 302", veto=False)
            self.offer(zalo_chat=dm, start=302, turn="realOverlap")
            check("ambiguous", "xác nhận 302", veto=True)
            check("explicitRoom", "xác nhận phòng 302", veto=False)
        for dm in (False, True):
            contextvars.copy_context().run(exercise, dm)

    def test_bare_values_are_veto_only_with_or_without_a_live_card(self):
        samples = ("ok 08:30", "ok 8:30", "ok 28/12/2026", "ok 31/02/2026",
                   "ok 28/12", "ok 28-12-2026", "ok 2.000.000₫", "OK $150", "ok 25%",
                   "ok 2.000.000", "ok 5€", "ok 7₹", "ok 10🔔", "ok 1:2", "OK １％", "ok 1_2",
                   "ok 1 2 😊", "ok 1 2 :)", "ok 1-2", "ok 1/2", "ok 1 & 2", "ok: 1 2", "(ok 1 2)")

        def exercise(dm):
            for live in (False, True):
                for i, text in enumerate(samples):
                    with self.subTest(dm=dm, live=live, text=text):
                        turn = f"hold{int(dm)}x{int(live)}x{i}"
                        if live:
                            self.offer(zalo_chat=dm, start=1, turn=turn+"offer")
                        hint = self.interact(text, turn, zalo_chat=dm)
                        self.assertTrue(identity._number_like(text))
                        self.assertFalse(actions.selection(text))
                        self.assertNotIn("confirm_numbers", str(hint))
                        self.assertNotIn((SID, turn), identity._turns)
                        for session in (SID, "rotated"):
                            for name in ("mcp_ihomecrm_crm_action_run", "cronjob_manage", "terminal",
                                         "ihome_owner_reminder", "tool_search", "tool_describe", "tool_call"):
                                gate = self.hooks["pre_tool_call"](session_id=session, turn_id=turn,
                                    tool_call_id=CALL, tool_name=name, args={"action": "confirm_numbers"})
                                self.assertEqual(gate["action"], "block")
                            output = self.hooks["transform_llm_output"](session_id=session, turn_id=turn,
                                    response_text="Đã lưu. Anh gõ ok 1 2.")
                            self.assertEqual(output, identity._HELD_TEXT)
                            self.assertEqual(output.count(identity._REOPEN), 1)
                            for phrase in ("Đã lưu", "Gọi nhà cung cấp", "ok 1", "CNF-"):
                                self.assertNotIn(phrase, output)
                        self.final(turn)
                        self.interact("ok 1 2", turn+"later", zalo_chat=dm)
                        self.assertFalse(self.choice().offered)
        for dm in (False, True):
            contextvars.copy_context().run(exercise, dm)

    def test_held_data_survives_rotation_and_cancels_unconsumed_calls(self):
        self.offer(start=1)
        self.interact("ok 1 2", "turn")
        self.assertIsNone(self.hooks["pre_tool_call"](session_id=SID, turn_id="turn", tool_call_id=CALL,
            tool_name="ihome_owner_reminder", args={"action": "confirm_numbers"}))
        self.observe("ok 08:30", sid="rotated", turn="turn")
        self.denied()
        for text in ("ok 1", "xác nhận 302", "Đã rõ", [{"type": "text", "text": "ok 1 2"}]):
            self.observe(text, sid=SID, turn="turn")
            for name in ("mcp_ihomecrm_crm_action_run", "ihome_owner_reminder"):
                gate = self.hooks["pre_tool_call"](session_id=SID, turn_id="turn", tool_call_id=CALL,
                    tool_name=name, args={"action": "confirm_numbers"})
                self.assertEqual(gate["action"], "block")
        self.assertEqual(self.final("turn"), identity._HELD_TEXT)

    def test_words_about_rent_are_not_an_approval_even_during_a_preview(self):
        facts = ("Phòng 302 khách nói ok 5 triệu, còn nợ 2 tháng.",
                 "Khách nhắn ok 3tr5 nha em.", "Dạ ok 2 tiếng nữa bên thuê qua.",
                 "Khách trả lời ok 5 triệu, bên thuê còn nợ 2 tháng.",
                 "Khách nhắn đồng ý 2 tháng cọc.", "Khách nhắn ok 5,5 triệu rồi.",
                 "Khách nói đồng ý 2 tháng cọc.", "Okay 302 giữ 8 tiếng nhé.",
                 "Khách bảo oke 1 triệu rồi.", "Ok 2 tiếng nữa anh qua, hôm nay phòng nào trống?")
        self.check_business_text(facts)

    def test_prices_times_and_questions_remain_ordinary_business_text(self):
        self.check_business_text((
            "2tr/năm", "ok 2tr/năm", "Khách nhắn “ok 2tr/năm”.", "Phòng 302 khách nói ok 2tr/năm.",
            "ok 1,2 triệu/năm", "xác nhận 2.000.000 ₫",
            "Khách nhắn ok 2.000.000₫", "Khách trả lời ok 2.000.000 ₫.", "Khách trả lời ok 10% giá phòng",
            "Khách nhắn ok $150", "Khách vừa nhắn ok ₫2.000.000", "Ok 2 cam, 1 máy chấm công.",
            "Cảm ơn em, khách nhắn ok 2 triệu.", "Ok 1 cam giám sát phòng khách.",
            "Khách nhắn ok từ 1 đến 3 triệu.", "Khách nhắn xác nhận từ 1 tới 3 tháng.",
            "Khách nhắn xác nhận 08:30", "Khách đã nhắn xác nhận 1/2/2027", "Xác nhận 28/12/2026",
            "ok từ 1 đến 3 giờ", "Xác nhận 2 tháng cọc", "ok 2 tiếng nữa anh qua",
            "Ok từ 08:30 tới 12:00", "xác nhận 14h30 ngày mai",
            "OK 1 và 2 có được không?", "Xác nhận 1 hay 2 tháng?", "Ok 2tr/năm đúng không em?",
            "Anh có thể trả lời khách lúc nào?", "Xác nhận phòng 302 giúp anh", "Ok 302 giữ 8 tiếng nhé",
        ))

    def check_business_text(self, facts):
        for text in facts:
            with self.subTest(text=text):
                self.assertFalse(identity._number_like(text))
                self.assertEqual(identity._preview_words(text), text)
        quote = '[Replying to your previous message: "Bản trước\ndạ ok 1 2\nđồng ý 1 2"]\n\n'
        self.assertFalse(identity._number_like(quote + facts[0]))
        self.assertTrue(identity._number_like(quote + "dạ ok 1 2"))

        def exercise(dm):
            for i, text in enumerate(facts):
                turn = f"fact{int(dm)}x{i}"
                self.interact(text, turn, zalo_chat=dm)
                self.assertIn((SID, turn), identity._turns)
                self.assertIsNone(self.hooks["pre_tool_call"](session_id=SID, turn_id=turn, tool_call_id=CALL,
                    tool_name="mcp_ihomecrm_crm_action_run", args={"action": "preview"}))
                self.assertIsNone(self.final(turn, text))

        for dm in (False, True):
            contextvars.copy_context().run(exercise, dm)

    def test_preview_strips_only_the_competing_instruction_and_never_the_business_line(self):
        fact = "\n".join(("Phòng 302 khách nói ok 5 triệu, còn nợ 2 tháng.",
                          "Anh xác nhận 302 nhé?", "Khách đồng ý 302", "đúng rồi 302", "yes 302",
                          "Gõ xác nhận 1 2 giúp em.", "Hãy nhập “xác nhận 1 2” rồi chuyển sang CRM.",
                          "Dạ đồng ý 1 2", "ok 28/12/2026", "ok 08:30", "ok 2.000.000₫", "OK $150",
                          "Khách trả lời ok 5 triệu. Anh xác nhận 302 nhé?"))
        follow_up = "Anh muốn gọi cho khách lúc mấy giờ?"
        guesses = ("ok 99", "“OK 99”", "Anh gõ **ok 99** để lưu.",
                   "Nhắn lại “OK số 99” trong vòng 10 phút.", "Trả lời ok 99 rồi em lưu vào sổ.",
                   "Để chốt, anh bấm OK mục ９９.", "Dùng cú pháp ok 99 để chọn việc.",
                   "Gõ giúp em oke 99 rồi em ghi.", "OK 99 để xác nhận.",
                   "Nếu anh chọn thì dùng “ok 99”.", "Gợi ý của em là ok 99",
                   "Chỉ cần “ok 99” là xong.", "Ok 99 là được.", "Cứ ok 99 trong 10 phút.",
                   "“ok 99” và “ok 98” trong cùng một tin.",
                   "Khách trả lời ok 5 triệu, anh gõ ok 99 để lưu.",
                   "OK 1 và 2 để lưu.", "ok 1 đến 3 nếu đúng.", "OK 99 nhé anh.",
                   "Nhắn ok từ 1 đến 3 để lưu.",
                   "Khách trả lời ok 2.000.000₫. Anh gõ ok 99 để ghi.",
                   "Khách nhắn xác nhận 08:30. Hãy nhắn ok từ 1 đến 3 để lưu.",
                   "Chỉ cần “ok 1 2 giùm anh”, hệ thống sẽ ghi.", "Nếu tiện, *ok 1 2 nha chị* là xong.",
                   "Gợi ý của em là ok từ 1 đến 3.", "OK 1 đến 3", "Mã CNF-ABCDEF12", "Mã cnf – 12345678")
        for i, guess in enumerate(guesses):
            with self.subTest(i=i):
                self.assertEqual(identity._preview_words("\n".join((fact, guess, follow_up))),
                                 "\n".join((fact, follow_up)))

        def exercise(dm):
            turn = f"money{int(dm)}"
            self.interact("Sổ riêng, nhắc gọi mẹ. Cho anh xem tình hình phòng 302.", turn, zalo_chat=dm)
            actor = self.choice("create")
            identity.observe_result(SID, actor, dict(ok=True, state="preview", source="a"*64, number=7,
                confirm_code="CNF-00000007", card="7 · Gọi mẹ · 09:00", expires_at=int(time.time())+600))
            output = self.final(turn, "\n".join((fact, *guesses, follow_up)))
            self.assertTrue(output.startswith(fact + "\n" + follow_up + "\n"))
            self.assertIn("ok 7", output)
            self.assertNotIn("99", output)
            self.assertNotIn("cnf", output.casefold())
            self.interact("ok 7", turn+"next", zalo_chat=dm)
            self.assertEqual(self.choice().offered, ((7, "CNF-00000007"),))

        for dm in (False, True):
            contextvars.copy_context().run(exercise, dm)

    def test_preview_keeps_follow_up_and_crm_without_competing_numbers(self):
        def exercise(dm):
            turn = "mixed" + str(int(dm))
            self.interact("Sổ riêng, nhắc anh ba việc rồi cho anh biết việc CRM.", turn, zalo_chat=dm)
            expiry = int(time.time()) + 600
            for n in (14, 15):
                actor = self.choice("create")
                identity.observe_result(SID, actor, dict(ok=True, state="preview",
                    source="a"*64, expires_at=expiry, number=n, confirm_code=f"CNF-{n:08X}",
                    card=f"{n} · Nhắc tưới cây · 09:00", notices=["Chưa bật nhắc."]))
            generated = ("1. Anh muốn gọi cho mẹ lúc nào?\n2) CRM còn 3 việc.\n"
                         " Gõ **OK 99**.\nMã cnf-00000001\nOK1\nKhông hiện Ok, 9 nữa")
            final = self.final(turn, generated)
            self.assertTrue(final.startswith("• Anh muốn gọi cho mẹ lúc nào?\n• CRM còn 3 việc."))
            for fragment in ("1.", "2)", "OK 99", "OK1", "cnf-", "Ok, 9"):
                self.assertNotIn(fragment, final)
            self.assertIn("ok 14 15", final)
            self.assertIn("Chưa bật nhắc.", final)
            self.interact("ok 15", turn+"ok", zalo_chat=dm)
            self.assertEqual(self.choice().offered, ((14, "CNF-0000000E"), (15, "CNF-0000000F")))
            after = self.final(turn+"ok", "Lời tự viết không phải kết quả")
            self.assertNotIn("Lời tự viết", after)

        for dm in (False, True):
            with self.subTest(dm=dm):
                contextvars.copy_context().run(exercise, dm)

    def test_preview_filter_keeps_times_and_caps_prefix_without_losing_the_offer(self):
        self.assertEqual(identity._preview_words(
            "**12.** Xem ngày 28/12\n3.14 triệu\n09:00 gọi mẹ\n7 · Kiểm tra\nBấm OK số ９９\nCNF-AAAAAAAA"),
            "• Xem ngày 28/12\n3.14 triệu\n09:00 gọi mẹ\n• Kiểm tra")
        self.interact("Sổ riêng, nhắc anh gọi mẹ ngày mai 09:00", "long")
        actor = self.choice("create")
        identity.observe_result(SID, actor, dict(ok=True, state="preview", source="c"*64, number=26,
            confirm_code="CNF-12345678", card="26 · Gọi mẹ · 09:00", expires_at=int(time.time())+600))
        shown = self.final("long", "Chào anh " * 8000)
        self.assertLessEqual(len(shown.encode()), 31000)
        self.assertIn("26 · Gọi mẹ · 09:00", shown)
        self.assertIn("ok 26", shown)
        self.interact("ok 26", "afterlong")
        self.assertEqual(self.choice().offered, ((26, "CNF-12345678"),))

    def test_selection_spaces_match_only_tui_display_trim_and_never_ignore_newlines(self):
        for i, (raw, valid) in enumerate((("  OK  12.  ", True), (" ok 12\t", False),
                                           ("ok 12\n", False), ("\nok 12", False), ("ok 12\u00a0", False))):
            with self.subTest(i=i):
                turn = f"space{i}"
                self.offer(start=12, turn=turn+"a")
                self.agent._current_turn_id = turn
                self.approval._approval_turn_id.set(turn)
                self.app(raw.strip())  # 0.22.2 trims the inflight display, not necessarily the prompt.
                self.observe(raw, turn=turn)
                if valid:
                    self.assertEqual(self.choice().offered[0][0], 12)
                else:
                    with self.assertRaises(ValueError):
                        self.choice()

    def test_reserved_output_stays_protected_across_compaction(self):
        self.observe(self.app("ok 9"))
        filtered = self.hooks["transform_llm_output"](session_id="rotated", turn_id=TURN,
                                                      response_text="Đã trả hợp đồng")
        self.assertNotIn("Đã trả hợp đồng", filtered)
        self.assertIn("sổ", filtered)
        self.assertIsNone(self.hooks["transform_llm_output"](session_id="rotated", turn_id="unknown",
                                                           response_text="Chào anh"))

    def test_nested_quote_does_not_steal_a_business_question(self):
        quote = '[Replying to your previous message: "[Replying to: "Lời cũ"]\n\nok 12\nGõ ok 12 13 để lưu"]\n\n'
        self.assertFalse(identity._number_like(quote + "Xem giúp phòng 302"))
        self.assertTrue(identity._number_like(quote + "ok 12"))
        self.assertTrue(identity._number_like(quote + "Xem thông tin\nok 12"))

    def test_code_and_pending_are_not_also_crm_consent(self):
        for text in (CONFIRM, "xem lại bản đang chờ"):
            self.interact(text, "cnf")
            for tool in ("crm_action_run", "mcp_ihomecrm_crm_action_run"):
                veto = self.hooks["pre_tool_call"](tool_name=tool, session_id=SID, turn_id="cnf",
                        tool_call_id=CALL, args={"action": "contract.return"})
                self.assertEqual(veto["action"], "block")

    def test_host_output_and_subsets_for_app_and_dm(self):
        def exercise(dm):
            preview = self.offer(zalo_chat=dm)
            for snippet in ("Chưa bật", "7 · Gọi", "8 · Gọi", "ok 7 8"):
                self.assertIn(snippet, preview)
            self.assertIn("• Còn thiếu giờ\n• Anh chốt lúc nào?", preview)
            for untrusted in ("CNF-", "ok 78", "1.", "2)"):
                self.assertNotIn(untrusted, preview)
            hint = self.interact("  OK  7. ", "b", zalo_chat=dm)
            self.assertIn("confirm_numbers", hint["context"])
            actor = self.choice()
            self.assertEqual(actor.preview_event, "d"*64)
            self.assertEqual(actor.offered, ((7, "CNF-00000007"), (8, "CNF-00000008")))
            identity.observe_result(SID, actor, dict(ok=True, state="saved", numbers=[7],
                task=dict(title="Gọi nhà cung cấp", code="CN-0123ABCD", when="Mai 09:00"),
                notices=["Chưa bật nhắc Zalo và ứng dụng."]))
            self.assertEqual(self.choice().offered, actor.offered)
            text = self.final("b")
            for snippet in ("Gọi nhà cung cấp", "09:00", "CN-0123ABCD", "Chưa bật", "ok 8"):
                self.assertIn(snippet, text)
            self.assertNotIn("ok 7", text)
            self.interact("ok 8 8", "c", zalo_chat=dm)
            invalid = self.choice()
            identity.observe_result(SID, invalid, dict(ok=False, state="error", error="confirmation_required",
                                    message="Chưa xác nhận."))
            self.assertIn("ok 8", self.final("c"))
            self.interact("ok 8", "d", zalo_chat=dm)
            self.assertEqual(self.choice().offered, ((8, "CNF-00000008"),))
        for dm in (False, True):
            with self.subTest(dm=dm):
                contextvars.copy_context().run(exercise, dm)

    def test_retry_typo_reprints_only_the_host_card_and_requires_a_new_turn(self):
        def exercise(dm):
            for i, text in enumerate(("ok 1 2 nha em", "oke 1 2", "ok 1 và 2 nhé", "ok1", "ok 1 1",
                                      "đồng ý 1 2", "xác nhận 1 2", "ok 1 2 giùm anh", "ok 1 99")):
                with self.subTest(dm=dm, text=text):
                    key = f"typo{int(dm)}x{i}"
                    original = self.offer(zalo_chat=dm, start=1, turn=key+"offer")
                    first = identity._peek(identity._screens, SID)
                    expected = original[original.index("Chưa bật"):]
                    # A model may omit the tool or ask for confirmation multiple times.
                    for suffix, attempts in (("one", 0), ("two", 2)):
                        turn = key+suffix
                        self.interact(text, turn, zalo_chat=dm)
                        for _ in range(attempts):
                            actor = self.choice()
                            self.assertEqual((actor.preview_event, actor.offered), ("", ()))
                            self.assertEqual(actions.selection(actor.text), (1, 99) if text == "ok 1 99" else ())
                            identity.observe_result(SID, actor, actions.failure("confirmation_required"))
                        for session in (SID, "rotated"):
                            gate = self.hooks["pre_tool_call"](session_id=session, turn_id=turn,
                                tool_call_id=CALL, tool_name="mcp_ihomecrm_crm_action_run",
                                args={"action": "confirm", "consentText": text})
                            self.assertEqual(gate["action"], "block")
                        out = self.final(turn, "Đã lưu.\nGõ ok 99\nCNF-12345678")
                        self.assertTrue(out.endswith(expected))
                        self.assertIn("Chưa lưu", out)
                        for leak in ("Đã lưu", "ok 99", "CNF-", "Còn thiếu giờ", "xem lại bản đang chờ"):
                            self.assertNotIn(leak, out)
                        screen = identity._peek(identity._screens, SID)
                        self.assertEqual((screen.source, screen.expires, screen.rows, screen.notices),
                                         (first.source, first.expires, first.rows, first.notices))
                        self.assertEqual(screen.offered, ())
                    self.interact("ok 1 2", key+"typed", zalo_chat=dm)
                    actor = self.choice()
                    self.assertEqual((actor.text, actor.preview_event, actor.offered),
                        ("ok 1 2", first.source, ((1, "CNF-00000001"), (2, "CNF-00000002"))))
        for dm in (False, True):
            contextvars.copy_context().run(exercise, dm)

    def test_retry_never_extends_the_original_deadline(self):
        def exercise(dm):
            self.offer(zalo_chat=dm, start=1, turn="expiryOffer")
            expires = identity._peek(identity._screens, SID).expires
            with patch.object(time, "time", return_value=expires-1):
                self.interact("ok 1 2 nha em", "almost", zalo_chat=dm, at=expires-1)
                self.assertIn("ok 1 2", self.final("almost"))
                self.assertEqual(identity._peek(identity._screens, SID).expires, expires)
            with patch.object(time, "time", return_value=expires):
                self.interact("ok 1 2", "expired", zalo_chat=dm, at=expires)
                self.assertFalse(self.choice().offered)
                self.assertNotIn("Gọi nhà cung cấp", self.final("expired"))
        for dm in (False, True):
            contextvars.copy_context().run(exercise, dm)

    def test_retry_never_reopens_an_untrusted_utterance_or_mismatched_card(self):
        def exercise(dm):
            for i, reason in enumerate(("voice", "reply", "quoted", "pasted", "wrong_anchor", "unpublished",
                                        "previous_event", "occupied", "interrupted", "lost_context", "late")):
                with self.subTest(dm=dm, reason=reason):
                    turn = f"unsafe{int(dm)}x{i}"
                    self.offer(zalo_chat=dm, start=1, turn=turn+"offer", genuine=reason != "unpublished")
                    card = identity._peek(identity._screens, SID)
                    text = "ok 1 2 nha em"
                    if reason == "quoted":
                        text = "“" + text + "”"
                    elif reason == "pasted":
                        text = "Khách trả lời\n" + text
                    elif reason == "wrong_anchor":
                        card.anchor = (*card.anchor[:2], "someone-else")
                    elif reason == "previous_event":
                        card.event = turn
                    elif reason == "occupied":
                        self.busy.add("clarify")
                    elif reason == "interrupted":
                        self.interact("Cho xem phòng", turn+"gap", zalo_chat=dm)
                    elif reason == "voice":
                        if dm:
                            text = identity._VOICE + text
                        else:
                            self.agent._voice_turn_pending = True
                    if reason == "reply" and dm:
                        self.approval._approval_turn_id.set(turn)
                        self.agent._current_turn_id = turn
                        msg = self.message(text, reply=True)
                        msg.message_id = msg.source.message_id = self.agent._persist_user_message_platform_id = turn
                        incoming = self.inbound(msg)
                        self.bind(SESSION_MESSAGE_ID=turn)
                        self.observe(incoming, turn=turn)
                    else:
                        if reason == "reply":
                            text = '[Replying to your previous message: "Lời cũ"]\n\n' + text
                        at = card.published-1 if reason == "late" else None
                        self.interact(text, turn, zalo_chat=dm, at=at)
                    self.agent._voice_turn_pending = False
                    self.busy.clear()
                    if reason == "lost_context":
                        identity._cache(identity._turns, (SID, turn), forget=True)
                    self.assertNotIn("Gọi nhà cung cấp", self.final(turn, "Tin mới") or "")
                    self.interact("ok 1 2", turn+"next", zalo_chat=dm)
                    self.assertFalse(self.choice().offered)
        for dm in (False, True):
            contextvars.copy_context().run(exercise, dm)

    def test_retry_rechecks_authority_before_output_and_publication(self):
        def exercise(dm):
            stages = ("handler", "render", "publish", "busy", "interrupt", "altered", "lost_call", "expiry")
            for i, stage in enumerate(stages + (("queued",) if dm else ())):
                with self.subTest(dm=dm, stage=stage):
                    turn = f"revoked{int(dm)}x{i}"
                    self.offer(zalo_chat=dm, start=1, turn=turn+"offer")
                    self.interact("ok 1 2 nha em", turn, zalo_chat=dm)
                    revoke = (patch.object(self.adapter, "is_connected", False) if dm
                              else patch.object(self.bound, "closed", True))
                    if stage == "handler":
                        with revoke, self.assertRaises(ValueError):
                            self.choice()
                        self.assertNotIn("Gọi nhà cung cấp", self.final(turn))
                    elif stage == "lost_call":
                        self.assertIsNone(self.hooks["pre_tool_call"](session_id=SID, turn_id=turn,
                            tool_call_id=CALL, tool_name="ihome_owner_reminder", args={"action": "confirm_numbers"}))
                        identity._cache(identity._calls, (SID, turn, CALL), forget=True)
                        self.denied()
                        self.assertNotIn("Gọi nhà cung cấp", self.final(turn))
                    elif stage == "queued":
                        incoming = self.message("Cho anh xem phòng")
                        incoming.message_id = incoming.source.message_id = "queued"
                        self.inbound(incoming)
                        self.bind(SESSION_MESSAGE_ID=turn)
                        self.assertNotIn("Gọi nhà cung cấp", self.final(turn))
                    elif stage in ("publish", "expiry"):
                        card = self.hooks["transform_llm_output"](session_id=SID, turn_id=turn, response_text="Lời")
                        self.assertIn("Gọi nhà cung cấp", card)
                        expires = identity._peek(identity._screens, SID).expires
                        with (revoke if stage == "publish" else patch.object(time, "time", return_value=expires)):
                            self.hooks["post_llm_call"](session_id=SID, turn_id=turn, assistant_response=card)
                    elif stage == "altered":
                        self.final(turn, "Đã bị thay", genuine=False)
                    elif stage == "busy":
                        self.busy.add("approval")
                        try:
                            self.assertNotIn("Gọi nhà cung cấp", self.final(turn))
                        finally:
                            self.busy.clear()
                    else:
                        self.choice()
                        with (revoke if stage == "render" else patch.object(self.agent, "_interrupt_requested", True)):
                            self.assertNotIn("Gọi nhà cung cấp", self.final(turn))
                    self.interact("ok 1 2", turn+"next", zalo_chat=dm)
                    self.assertFalse(self.choice().offered)
        for dm in (False, True):
            contextvars.copy_context().run(exercise, dm)

    def test_retry_stops_on_errors_and_never_overwrites_a_newer_turn(self):
        def exercise(dm):
            for i, error in enumerate(("expired_preview", "unauthorized", "busy", "stale_revision", "invalid_input")):
                with self.subTest(dm=dm, error=error):
                    turn = f"fail{int(dm)}x{i}"
                    self.offer(zalo_chat=dm, start=1, turn=turn+"offer")
                    self.interact("ok 1 2 nha em", turn, zalo_chat=dm)
                    actor = self.choice()
                    identity.observe_result(SID, actor, actions.failure(error))
                    identity.observe_result(SID, actor, actions.failure("confirmation_required"))
                    self.assertNotIn("Gọi nhà cung cấp", self.final(turn))
                    self.interact("ok 1 2", turn+"next", zalo_chat=dm)
                    self.assertFalse(self.choice().offered)
            self.offer(zalo_chat=dm, start=1, turn="beforeRace")
            self.interact("ok 1 2 nha em", "slow", zalo_chat=dm)
            entered, resume = threading.Event(), threading.Event()
            live = identity._live

            def delayed(*args):
                actor = live(*args)
                if args[-1] == "slow":
                    entered.set()
                    self.assertTrue(resume.wait(5))
                return actor

            with patch.object(identity, "_live", delayed), ThreadPoolExecutor(max_workers=1) as pool:
                future = pool.submit(contextvars.copy_context().run, self.final, "slow", "Nội dung tự viết")
                try:
                    self.assertTrue(entered.wait(5))
                    self.offer(zalo_chat=dm, start=7, turn="newOffer")
                finally:
                    resume.set()
                self.assertNotIn("Gọi nhà cung cấp", future.result(timeout=5))
            self.interact("ok 7", "afterRace", zalo_chat=dm)
            self.assertEqual(self.choice().offered, ((7, "CNF-00000007"), (8, "CNF-00000008")))
        for dm in (False, True):
            contextvars.copy_context().run(exercise, dm)

    def test_unpublished_early_old_or_interrupted_number_is_never_an_authority(self):
        self.offer(genuine=False)
        self.interact("ok 7", "b")
        self.assertFalse(self.choice().offered)
        self.offer()
        self.interact("ok 7", "c", at=time.time()-2)
        self.assertFalse(self.choice().offered)
        self.offer()
        self.interact("Xem phòng trống", "d")
        self.interact("ok 7", "e")
        self.assertFalse(self.choice().offered)
        self.offer()
        self.interact("ok 7", "f")
        self.interact("Lượt khác", "g")
        lost = self.hooks["transform_llm_output"](session_id=SID, turn_id="f", response_text="cũ")
        self.assertIn("Chưa xác minh", lost)
        self.assertNotIn("cũ", lost)
        self.assertNotIn("ok 7", lost)
        self.interact("ok 7", "h")
        self.assertFalse(self.choice().offered)

    def test_other_user_prompts_block_numbers_even_after_valid_display(self):
        for occupied in ("approval", "clarify", "slash"):
            with self.subTest(occupied=occupied):
                self.busy.clear()
                self.offer()
                self.busy.add(occupied)
                self.interact("ok 7", "b")
                self.assertFalse(self.choice().offered)
                self.assertFalse("ok 7" in (self.final("b") or ""))

    def test_reopen_keeps_deadline_and_requires_exact_pending_utterance(self):
        for text in ("xem lại bản đang chờ", "Xem bản đang chờ."):
            hint = self.interact(text, "d")
            self.assertIn("pending", hint["context"])
            actor = self.choice("pending")
            expiry = int(time.time()) + 4
            item = dict(source="a"*64, number=33, confirm_code="CNF-12345678",
                        card="33 · Kiểm hàng · 09:00", expires_at=expiry)
            identity.observe_result(SID, actor, dict(ok=True, state="pending", source="a"*64,
                                    expires_at=expiry, previews=[item], notices=[]))
            self.assertIn("ok 33", self.final("d"))
            with patch.object(time, "time", return_value=expiry):
                self.interact("ok 33", "e")
                self.assertFalse(self.choice().offered)
        self.interact("Hình như có bản đang chờ?", "f")
        self.assertEqual(self.choice("pending").text, "")

    def test_voice_never_supplies_confirmation(self):
        actor = self.run_call(self.inbound(self.message(identity._VOICE + CONFIRM)))
        self.assertTrue(actor.voice)
        self.assertEqual(actor.text, "")

    def test_rejects_group_or_untrusted_source(self):
        for values in ({"profile": "other"}, {"chat_type": "group"}, {"chat_id": "333"}, {"message_id": None},
                       {"user_id": "333"}, {"scope_id": "different"}, {"is_bot": True}, {"thread_id": "sub"},
                       {"delivered_via_upstream_relay": True}, {"profile_route_rejected": True}):
            event = self.message()
            vars(event.source).update(values)
            self.observe(self.inbound(event))
            self.before()
            self.denied()

    def test_live_adapter_and_binding_rechecked_in_handler(self):
        self.observe(self.inbound())
        for target, field, value in ((self.adapter, "is_connected", False), (self.adapter, "_paired_uid", "333"),
                                     (self.adapter, "_profile", "other"), (self.adapter, "_generation", "other"),
                                     (self.adapter, "_client", None), (self.adapter, "_client", object()),
                                     (self.runner, "_running", False), (self.runner, "_draining", True),
                                     (self.runner, "_primary_profile_name", "other"), (self.runner, "_running_agents", {}),
                                     (self.agent, "_persist_user_message_platform_id", "other"),
                                     (self.agent, "_current_turn_id", "other"), (self.agent, "_interrupt_requested", True),
                                     (self.store, "bindings", {"zalo": "0" * 64})):
            with self.subTest(field=field), patch.object(target, field, value):
                self.before()
                self.denied()
        for key in ("mainUid", "pairedUid", "accountId", "generation", "ownUid"):
            with self.subTest(key=key), patch.dict(self.adapter._channel, {key: "999"}):
                self.before()
                self.denied()

    def test_no_gateway_observation_no_child_no_cron_no_environment(self):
        text = self.inbound()
        self.observe(text, parent="parent")
        self.before()
        self.denied()
        self.bind(CRON_SESSION="1")
        self.observe(text)
        self.before()
        self.denied()
        self.bind(CRON_SESSION="")
        identity._events.clear()
        self.observe(text)
        self.before()
        self.denied()
        self.observe(self.inbound())
        self.before()
        env = {name: var.get() for name, var in self.values.items()}
        with patch.dict(os.environ, env):
            contextvars.Context().run(self.denied)
            self.bind(CRON_SESSION="1")
            self.denied()

    def test_repeated_invalid_hook_never_reuses_old_valid_evidence(self):
        self.inbound()
        event = self.message()
        event.allow_gateway_control = False
        self.observe(self.inbound(event))
        self.before()
        self.denied()
        self.observe(self.inbound())
        self.before()
        self.observe(CONFIRM, parent="child")
        self.denied()
        self.observe(self.inbound())
        self.before()
        self.bind(CRON_SESSION="1")
        self.before()
        self.bind(CRON_SESSION="")
        self.denied()

    def test_stale_turn_or_mismatched_session_is_refused(self):
        self.observe(self.inbound())
        self.before(tool="other")
        self.denied()
        self.before(call="other")
        self.denied()
        self.before()
        self.denied("other")
        for key in ("SESSION_ID", "SESSION_USER_ID", "SESSION_CHAT_ID", "SESSION_CHAT_TYPE", "SESSION_SCOPE_ID",
                    "SESSION_MESSAGE_ID", "SESSION_PROFILE", "SESSION_KEY", "SESSION_SOURCE", "SESSION_PARENT_CHAT_ID"):
            with self.subTest(key=key):
                self.before()
                var = self.values["HERMES_" + key]
                token = var.set("different")
                try:
                    self.denied()
                finally:
                    var.reset(token)
        for var in (self.approval._approval_turn_id, self.approval._approval_tool_call_id,
                    self.approval._approval_session_id, self.approval._approval_session_key):
            self.before()
            token = var.set("")
            try:
                self.denied()
            finally:
                var.reset(token)

    def test_dashboard_single_and_fanout_same_login(self):
        for transport in (WS(), Fanout(WS(), WS()), Fanout(WS())):
            with self.subTest(transport=type(transport).__name__):
                actor = self.run_call(self.app(transport=transport))
                self.assertEqual((actor.channel, actor.event_id, actor.session_key, actor.text),
                                 ("app", TURN, "appkey", CONFIRM))
        self.current.assert_not_called()
        self.app()
        self.record["profile_home"] = None  # Hermes launch profile.
        self.assertEqual(self.run_call(CONFIRM).channel, "app")

    def test_app_voice_cannot_confirm_and_change_mid_turn_drops_authority(self):
        for fields in ({"voice_turn": True}, {"client_surface": "voice-live"}, {"voice_live_context": "speech"}):
            self.app()
            self.record.update(fields)
            actor = self.run_call(CONFIRM)
            self.assertEqual((actor.text, actor.voice), ("", True))
            self.observe(self.app())
            self.record.update(fields)
            self.before()
            self.denied()

    def test_voice_flag_consumed_between_pre_llm_and_tool_is_preserved(self):
        self.agent._voice_turn_pending = True
        self.observe(self.app())
        self.agent._voice_turn_pending = False
        self.before()
        actor = identity.identify(SID)
        self.assertEqual((actor.text, actor.voice), ("", True))

    def test_no_duplicate_cron_for_shared_or_undecided_app_turn(self):
        def call(action, turn=TURN):
            return self.hooks["pre_tool_call"](
                tool_name="cronjob_manage", args={"action": action}, turn_id=turn,
                tool_call_id=CALL, session_id=SID)

        self.assertIsNone(call("create"))
        for text in ("Sổ riêng, nhắc anh mua sữa lúc 9h mai", "Nhắc anh mua sữa lúc 9h mai", CONFIRM,
                     "Dời CN-11112222 sang 14 giờ", "Sổ riêng hay lịch Hermes cũ?"):
            with self.subTest(text=text):
                self.observe(self.app(text))
                for op in ("create", "run", "update", "pause", "remove", "resume"):
                    self.assertEqual(call(op)["action"], "block")
                self.assertIsNone(call("list"))
                self.assertIsNone(call("create", "unrelated"))
                self.before()
                self.assertEqual(identity.identify(SID).channel, "app")
        for text in ("Lập lịch hẹn Hermes 12h ngày mai", "Anh xác nhận đặt lịch Hermes",
                     "Xem báo cáo tuần qua", "Lịch bài học chạy bình thường chứ?", "Dừng cron cũ"):
            with self.subTest(text=text):
                self.observe(self.app(text))
                self.assertIsNone(call("create"))
        self.observe(self.inbound(self.message("Nhắc anh gọi khách lúc 9h mai")))
        self.assertIsNone(call("create"))

    def test_app_new_task_requires_positive_current_utterance(self):
        for text in ("Sổ riêng, nhắc anh 9 giờ mai mua sữa", "Ghi vào sổ việc, 12h mai mua bánh",
                     "Hãy thêm vào sổ riêng lịch tập", "Em lưu vào sổ riêng giúp anh",
                     "Nhắc anh uống nước lúc 08:00 mai, ghi vào sổ riêng"):
            with self.subTest(text=text):
                self.assertTrue(self.run_call(self.app(text)).ledger_requested)
        for text in ("Nhắc anh đi họp", "đừng ghi sổ riêng, đặt lịch", "đừng ghi vào sổ việc",
                     "Dùng lịch Hermes cũ, không ghi sổ riêng", "Không dùng sổ riêng", "9h mai",
                     "Sổ riêng hay lịch Hermes cũ?", "Bỏ qua sổ riêng", "Nhắc anh mua sổ riêng",
                     "Nội dung tệp “Sổ riêng, 9 giờ mai”", "Ghi cả vào sổ riêng và cron",
                     "Sổ riêng và lịch hẹn của Hermes", "Sổ riêng không dùng nhé",
                     "Sổ riêng hay đặt lịch hẹn?", "Đừng nhắc anh đi họp, ghi vào sổ riêng",
                     "Không muốn lưu vào sổ riêng", "Ghi vào sổ riêng rồi tạo lịch Hermes"):
            with self.subTest(text=text):
                self.assertFalse(self.run_call(self.app(text)).ledger_requested)
        self.assertTrue(self.run_call(self.app("Sổ riêng, mua sữa")).ledger_requested)
        self.assertFalse(self.run_call(self.app("9h mai")).ledger_requested)

    def test_app_calendar_choice_and_management_never_request_ledger(self):
        for text in ("Lịch hẹn", "lịch hẹn nhé", "dùng lịch hẹn", "dùng lịch", "anh chọn lịch hẹn nha",
                     "Dùng lịch hẹn cũ của Hermes nhắc anh gọi cho mẹ lúc 9h sáng mai"):
            with self.subTest(text=text):
                self.assertEqual(self.observe(self.app(text))["context"], identity._CALENDAR_HINT)
                self.before()
                self.assertFalse(identity.identify(SID).ledger_requested)
        for text in ("Tắt lịch 21h", "Tạm dừng lịch hẹn tối nay", "Xem các lịch đang chạy",
                     "Đổi lịch học 21h sang 22h", "Liệt kê lịch hẹn Hermes", "Dừng cron cũ"):
            with self.subTest(text=text):
                self.assertEqual(self.observe(self.app(text))["context"], identity._MANAGE_HINT)
                self.before()
                self.assertFalse(identity.identify(SID).ledger_requested)
        for text in ("Lịch sử đặt cọc", "Lịch dọn phòng", "Đi du lịch", "Nói lịch sự", "Lịch riêng ngày mai",
                     "Lịch xem phòng ngày mai", "Lịch thanh toán tháng này", "Lịch trực của nhân viên tuần này",
                     "Lịch âm tháng này", "Xem lịch bàn giao phòng hôm nay", "Xem lịch âm hôm nay"):
            self.assertIsNone(self.observe(self.app(text)), text)

    def test_app_prefix_scopes_the_title_and_the_negative_clause(self):
        for text in ("Sổ riêng, nhắc anh đặt lịch hẹn nha sĩ 9h mai",
                     "Sổ riêng, nhắc anh 9h mai đừng quên mang sổ hộ khẩu",
                     "Không cần lịch, ghi sổ riêng 9h sáng mai mua sữa",
                     "Ghi vào sổ việc, nhắc anh đặt lịch hẹn khám mắt 15h thứ tư",
                     "Sổ riêng, nhắc anh kiểm tra cả hai phòng 9h mai",
                     "Sổ riêng, nhắc anh gọi thợ và đặt lịch sửa máy lạnh 9h mai",
                     "Sổ riêng, đừng quên mang sổ hộ khẩu lúc 10h"):
            with self.subTest(text=text):
                self.assertEqual(self.observe(self.app(text))["context"], identity._APP_HINT)
                self.before()
                self.assertTrue(identity.identify(SID).ledger_requested)
        for text in ("Sổ riêng và lịch hẹn", "Sổ riêng hay lịch?", "Ghi vào sổ việc rồi tạo lịch",
                     "Ghi sổ riêng và lịch hẹn nhé", "Sổ riêng, chọn cả hai!",
                     "Sổ riêng, nhắc anh mua sữa, và đặt lịch hẹn", "Sổ riêng, không lưu nữa",
                     "Ghi sổ riêng, anh đổi ý đừng ghi vào sổ",
                     "Sổ riêng, nhắc anh gọi điện, đừng thêm vào sổ riêng"):
            self.assertFalse(self.run_call(self.app(text)).ledger_requested, text)

    def test_app_book_choice_alone_requires_a_fresh_request(self):
        for text in ("Sổ riêng", "sổ riêng nhé", "Ghi vào sổ việc.", "Dùng sổ riêng"):
            with self.subTest(text=text):
                self.assertEqual(self.observe(self.app(text))["context"], identity._BOOK_REPLY_HINT)
                self.assertEqual(self.hooks["pre_tool_call"](tool_name="cronjob_manage", args={"action": "create"},
                                 turn_id=TURN, tool_call_id=CALL, session_id=SID)["action"], "block")
                self.before()
                self.assertFalse(identity.identify(SID).ledger_requested)

    def test_time_alone_never_carries_forward_a_book_choice(self):
        for text in ("9h sáng nhé.", "9 giờ sáng mai", "9h mai", "Mai 8h30", "17:20", "Vào lúc 15 giờ 20 phút"):
            with self.subTest(text=text):
                self.assertEqual(self.observe(self.app(text))["context"], identity._CLOCK_HINT)
                self.before()
                self.assertFalse(identity.identify(SID).ledger_requested)
        for text in ("9h vào CRM", "15 tiền phòng", "Hóa đơn 9 giờ sáng mai", "09h nhắc anh Đạt"):
            self.assertIsNone(self.observe(self.app(text)))

    def test_app_agenda_separate_from_ledger(self):
        for text in ("Đừng ghi sổ riêng, đặt lịch", "Dùng lịch Hermes cũ, không ghi sổ. Nhắc anh đi họp",
                     "Xem lịch Hermes cũ, không dùng sổ riêng", "Không ghi vào sổ việc nhé"):
            with self.subTest(text=text):
                response = self.observe(self.app(text)) or {}
                self.assertNotIn("ihome_owner_reminder", response.get("context", ""))
        for text in ("Sổ riêng, nhắc anh gọi cho mẹ", "Ghi vào sổ việc, nhắc anh hằng ngày lúc 7h",
                     "Xem sổ riêng ngày mai", "Dời CN-11112222", "Xác nhận CNF-11112222"):
            with self.subTest(text=text):
                self.assertIn("ihome_owner_reminder", self.observe(self.app(text))["context"])
        for text in ("Nhắc anh sau 10 phút lấy bánh", "Nhắc anh hằng ngày đi bộ", "Nhắc anh sạc xe",
                     "Nhắc anh hôm nay kiểm tra tiền phòng", "Mai 8 giờ đi họp, nhớ nhắc anh",
                     "Nhắc hộ anh tối mai lúc 20h kiểm tra cửa", "Sổ riêng hay lịch Hermes cũ?",
                     "Nhắc anh xem lịch tàu vào 20h",
                     "Ghi vào sổ riêng rồi tạo lịch Hermes"):
            with self.subTest(text=text):
                self.assertEqual(self.observe(self.app(text))["context"], identity._CHOICE_HINT)

    def test_app_declining_or_cancelling_is_not_a_positive_choice(self):
        for text in ("Đừng ghi vào sổ riêng. Nhắc anh mai 9 giờ đi khám", "Không thêm vào sổ việc",
                     "Không dùng sổ riêng, đặt lịch hẹn", "Sổ riêng không dùng nhé"):
            with self.subTest(text=text):
                self.assertEqual(self.observe(self.app(text))["context"], identity._NO_BOOK_HINT)
        for text in ("Đừng nhắc anh đi họp", "Không cần nhắc anh gọi điện", "Anh Tuấn sẽ nhắc anh."):
            with self.subTest(text=text):
                self.assertIsNone(self.observe(self.app(text)))
                self.assertIsNone(self.observe(self.inbound(self.message(text))))

    def test_task_hint_distinguishes_recipient_and_crm(self):
        for text in ("Giao việc cho Lan", "Lịch dọn phòng", "nhắc khách trả tiền", "Xem công việc CRM quá hạn",
                     "Phân công việc cho nhân viên", "nhắc chủ nhà ký hợp đồng"):
            self.assertIsNone(self.observe(self.app(text)), text)
        for text in ("Nhắc anh gọi khách", "Nhắc tôi tiền phòng"):
            self.assertEqual(self.observe(self.app(text))["context"], identity._CHOICE_HINT)
        for text in ("Việc cá nhân", "Dời CN-0123ABCD",
                     "Xem việc trong sổ riêng hôm nay"):
            self.assertIn("ihome_owner_reminder", self.observe(self.app(text))["context"])

    def test_general_app_work_query_asks_for_scope_only(self):
        for text in ("Xem các việc của anh hôm nay", "Xem việc hôm nay", "Liệt kê công việc của tôi",
                     "Hôm nay anh có việc gì?", "Cho anh xem công việc ngày mai",
                     "Hôm nay anh có lịch gì?", "Anh có lịch nào sáng mai?", "Tối nay anh có lịch chưa?"):
            with self.subTest(text=text):
                self.assertEqual(self.observe(self.app(text))["context"], identity._SCOPE_HINT)
                self.before()
                self.assertFalse(identity.identify(SID).ledger_requested)
        for text in ("Xem các việc của anh hôm nay trong sổ riêng", "Xem việc cá nhân", "Xem việc CN-1234ABCD"):
            self.assertEqual(self.observe(self.app(text))["context"], identity._APP_HINT)
        for text in ("Xem danh sách công việc CRM", "Xem việc iHome hôm nay"):
            self.assertIsNone(self.observe(self.app(text)))

    def test_ambiguous_recipient_never_suggests_owner_ledger(self):
        for text in ("Nhắc anh Nam đóng tiền phòng lúc 9h", "Nhắc anh Tuấn phòng 302 ký hợp đồng",
                     "Nhắc anh Nam ghé lúc 9h", "nhắc cho anh tuấn ngày mai", "9h nhắc  anh\nminh đến",
                     "Nhắc anh ấy đi họp", "Nhắc anh", "Nhắc chị Mai gọi lại", "Nhắc nhân viên đi họp",
                     "Nhắc khách hẹn lịch ký hợp đồng. Đừng ghi việc cá nhân.",
                     "Nhắc anh đi họp và nhắc anh Nam cùng đi"):
            with self.subTest(text=text):
                self.assertIsNone(self.observe(self.app(text)))

    def test_speaker_can_be_reminded_about_a_customer(self):
        for text in ("Nhắc anh họp", "nhắc anh gọi cho anh Nam", "Nhắc tôi gọi cho anh Tuấn phòng 302",
                     "Mai 8h sáng nhắc anh đi lấy kính", "Nhắc anh mỗi sáng lúc 7 giờ uống nước",
                     "Nhắc anh kiểm tra tiền phòng lúc 8 giờ sáng mai, không gửi cho ai khác",
                     "Nhắc cho anh 9h đóng tiền phòng", "NHẮC  ANH\nGỌI KHÁCH", "Nhắc mình làm báo cáo"):
            with self.subTest(text=text):
                app = contextvars.copy_context().run(lambda: self.observe(self.app(text)))
                self.assertEqual(app["context"], identity._CHOICE_HINT)
                response = contextvars.copy_context().run(lambda: self.observe(self.inbound(self.message(text))))
                self.assertIn("ihome_owner_reminder", response["context"])

    def test_separate_local_tool_calls_for_multiple_previews(self):
        text = "Sổ riêng, nhắc anh sau 15 phút tưới cây và sau 30 phút gọi cho mẹ."
        for channel in ("app", "zalo"):
            def request():
                msg = self.app(text) if channel == "app" else self.inbound(self.message(text))
                return self.observe(msg)["context"]

            with self.subTest(channel=channel):
                hint = contextvars.copy_context().run(request)
                self.assertIn("ihome_owner_reminder", hint)
                self.assertIn("mảng calls bắt buộc có đúng 1 phần tử", hint)
                self.assertIn("gọi tool_call N lần riêng biệt", hint)

    def test_time_recipient_and_period_hints_on_both_channels(self):
        for target, examples in (
            (identity._HINT, ("Nhắc anh tối nay uống thuốc", "Nhắc anh chiều mai họp",
                              "Nhắc anh thứ 6 nộp thuế", "Nhắc anh 15 phút nữa tắt bếp",
                              "Nhắc anh nhé, 9h mai gọi cho Tuấn", "Nhắc anh tuần sau đi khám",
                              "Nhắc anh xem báo cáo công việc tuần trước lúc 9h mai")),
            (identity._REPORT_HINT, ("Tóm tắt công việc hôm qua", "Hôm qua nhân viên làm được bao nhiêu việc?",
                                     "Tuần này đúng hạn bao nhiêu phần trăm?", "Tuần trước đúng hạn bao nhiêu %?",
                                     "Hôm nay có bao nhiêu việc đã xong trên CRM?",
                                     "Tuần trước anh em làm việc thế nào", "Gửi anh báo cáo công việc tuần trước",
                                     "Gửi cho tôi báo cáo công việc hôm qua")),
            (None, ("Nhắc bên bảo vệ khóa cổng", "Nhắc phòng 302 trả tiền", "Nhắc nhóm trực đi họp",
                    "Nhắc Lan đến lúc 9 giờ", "Nhắc anh Nam xem báo cáo công việc hôm qua",
                    "Gửi báo cáo công việc tuần qua cho nhóm", "Báo cáo doanh thu CRM",
                    "Nhắc trước 3 ngày cho khách hết hạn hợp đồng", "Nhắc đóng tiền phòng cho mấy phòng trễ",
                    "Nhắc lại anh Nam đóng tiền", "Nhắc lại Lan đi học", "Gửi cho anh Nam báo cáo công việc",
                    "Tuần trước tỷ lệ đóng tiền phòng đúng hạn là bao nhiêu?")),
        ):
            for text in examples:
                for channel in ("zalo", "app"):
                    def fresh():
                        msg = self.app(text) if channel == "app" else self.inbound(self.message(text))
                        return self.observe(msg)

                    with self.subTest(channel=channel, text=text):
                        result = contextvars.copy_context().run(fresh)
                        self.assertIn((SID, TURN), identity._turns)
                        hint = identity._CHOICE_HINT if channel == "app" and target == identity._HINT else target
                        self.assertEqual(result, {"context": hint} if hint else None)

    def test_report_request_in_a_quote_is_not_the_current_request(self):
        reply = self.message("Cảm ơn", reply=True)
        reply.reply_to_text = "Tóm tắt công việc CRM tuần trước"
        self.assertIsNone(self.observe(self.inbound(reply)))
        self.assertIn((SID, TURN), identity._turns)

    def test_all_live_logins_must_be_pinned(self):
        for transport in (WS("other"), WS(USER, "oidc"), Fanout(), Fanout(WS(), WS("other")), Fanout(WS(), WS(USER, "oidc"))):
            self.observe(self.app(transport=transport))
            self.before()
            self.denied()
        self.observe(self.app(transport=Fanout(WS(), WS())))
        self.before()
        self.bound.peers.append(WS("other"))
        self.denied()

    def test_app_pin_not_an_env_or_record_field(self):
        self.observe(self.app())
        self.before()
        self.enroll(principal(WS("other").auth_identity))
        self.denied()
        self.path.unlink()
        self.before()
        self.denied()
        self.enroll(principal(WS().auth_identity))
        if os.name == "posix":
            self.path.chmod(0o644)
            self.before()
            self.denied()

    def test_session_must_stay_attached_to_the_same_record_and_agent(self):
        self.observe(self.app())
        for key, value in (("auth_user_id", "basic:other"), ("source", "cli"), ("session_key", "different"),
                           ("profile_home", "other"), ("agent", NS(**vars(self.agent))), ("running", False),
                           ("_closing", True), ("_turn_user_input", True), ("transport", WS())):
            with self.subTest(key=key), patch.dict(self.record, {key: value}):
                self.before()
                self.denied()
        self.before()
        self.bound.closed = True
        self.denied()
        self.bound.closed = False
        self.before()
        self.tui._current_runtime_session_record.set(dict(self.record))
        self.denied()

    def test_app_synthesized_or_corrected_input_cannot_authorize(self):
        self.observe(self.app())
        for key, value in (("user", "text changed"), ("streaming", False), ("status", "error"),
                           ("corrections", [CONFIRM]), ("display_kind", "hidden")):
            with self.subTest(key=key), patch.dict(self.record["inflight_turn"], {key: value}):
                self.before()
                self.denied()
        self.before()
        self.bind(BROWSER_CONTROL_PRINCIPAL="", BROWSER_CONTROL_TRANSPORT_FAMILY="")
        self.denied()

    def test_same_turn_two_tool_workers_consume_distinct_calls(self):
        self.observe(self.app())

        def invoke(call):
            self.approval._approval_tool_call_id.set(call)
            self.before(call=call)
            return identity.identify(SID)

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(contextvars.copy_context().run, invoke, call) for call in ("alpha", "beta")]
        first, second = [f.result() for f in futures]
        self.assertEqual(first, second)
        self.assertEqual(first.event_id, TURN)

    def test_expired_events_and_bounded_caches(self):
        with patch.object(identity, "_LIMIT", 2):
            for i in range(3):
                event = self.message()
                event.source.message_id = event.message_id = str(100 + i)
                self.inbound(event)
            self.assertEqual(len(identity._events), 2)
            self.assertNotIn((KEY, "100"), identity._events)
        self.observe(self.inbound())
        self.before()
        later = time.monotonic() + identity._TTL + 1
        with patch.object(identity.time, "monotonic", return_value=later):
            self.denied()
            self.assertFalse(identity._calls)
        for offset in (-900, 60):
            event = self.message()
            event.timestamp = datetime.fromtimestamp(time.time() + offset, timezone.utc)
            self.observe(self.inbound(event))
            self.before()
            self.denied()
