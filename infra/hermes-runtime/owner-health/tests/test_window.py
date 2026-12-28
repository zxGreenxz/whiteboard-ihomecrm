"""Offline tests. No GUI, network, account, subprocess, or filesystem writes."""

import contextlib
from datetime import datetime, timedelta
import io
from pathlib import Path
import sys
import threading
import unittest
from unittest.mock import MagicMock, Mock, mock_open, patch

from desktop import window as ui


def status(**kwargs):
    return dict(ok=True, linked=False, pairing=False, stored=False, allow_store=False,
                clients=False, enabled=False, revoke_pending=False, account=None,
                expires=None, expired=False, can_forget=False, sign_in=False,
                metrics=[], today={"app": 0, "zalo": 0}) | kwargs


ACCOUNT = {"region": "us", "since": 1704067200}
LINKED = status(linked=True, clients=True, account=ACCOUNT, can_forget=True)
LINK = {"op": "link", "region": "us", "accepted": True, "keep": "session",
        "zone": "Asia/Ho_Chi_Minh"}
URL = "https://mcpus.coros.com/login/qr?ticket=synthetic"
EVENT = {"event": "qr", "url": URL}


def fake_window():
    root = MagicMock()
    root.winfo_screenwidth.return_value = 1280
    root.winfo_screenheight.return_value = 800
    tk = MagicMock()
    with patch.dict(sys.modules, {"tkinter": tk}):
        view = ui.Window(root, Mock())
    return view


class Permissions(unittest.TestCase):
    def test_start_has_no_automatic_link_status_or_browser(self):
        view = fake_window()
        view.exchange.assert_not_called()
        self.assertIsNone(view.job)
        self.assertEqual(ui._allowed(view.state), {"status"})
        self.assertEqual(ui._request(None, "status"), {"op": "status"})
        view._open("link")
        view.exchange.assert_not_called()

    def test_region_suggestion_never_triggers_pairing(self):
        view = fake_window()
        view._finish({"op": "status"}, status())
        view._home = Mock()
        view._finish({"op": "region"}, {"ok": True, "region": "eu"})
        view._home.assert_called_once_with(suggestion="eu")
        view.exchange.assert_not_called()
        self.assertEqual(ui._request(view.state, "region"), {"op": "region"})
        self.assertFalse(view.state["linked"])

    def test_link_requires_zone_region_and_read_write_notice(self):
        state = ui._status(status())
        args = dict(region="us", zone=True, accepted=True)
        self.assertEqual(ui._request(state, "link", **args), LINK)
        for change in ({"zone": False}, {"accepted": False}, {"accepted": 1},
                       {"region": None}, {"region": "vn"}, {"keep": True}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                ui._request(state, "link", **(args | change))
        for region in ui.REGIONS:
            state = ui._status(status(allow_store=True))
            self.assertEqual(ui._request(state, "link", region=region, zone=True, accepted=True),
                             LINK | {"region": region})
            self.assertEqual(ui._request(state, "link", region=region, zone=True, accepted=True,
                                         keep=True), LINK | {"region": region, "keep": "access"})

    def test_renew_is_explicit_only_and_disabled_on_unsupported_servers(self):
        args = dict(region="us", zone=True, accepted=True)
        for allowed in (True, False):
            state = ui._status(status(allow_store=allowed))
            self.assertEqual(ui._request(state, "link", **args), LINK)
            self.assertEqual(ui._request(state, "link", **args, keep="session"), LINK)
            for keep in ("access", "renew"):
                if allowed:
                    self.assertEqual(ui._request(state, "link", **args, keep=keep), LINK | {"keep": keep})
                else:
                    with self.assertRaises(ValueError):
                        ui._request(state, "link", **args, keep=keep)
            for keep in (None, "renew ", 1, 0, [], "refresh"):
                with self.assertRaises(ValueError):
                    ui._request(state, "link", **args, keep=keep)
            with self.assertRaises(ValueError):
                ui._request(state, "link", region="us", zone=True, keep="renew")

    def test_retention_controls_default_to_session_and_explain_limits(self):
        view = fake_window()
        view._label = MagicMock()
        view.state = ui._status(status())
        self.assertEqual(view._keep_choice(MagicMock())(), "session")
        view.tk.Radiobutton.assert_not_called()
        self.assertIn("chưa cho phép lưu quyền", str(view._label.call_args_list))
        view.state = ui._status(status(allow_store=True))
        selected = view.tk.StringVar.return_value
        selected.get.return_value = "session"
        choice = view._keep_choice(MagicMock())
        view.tk.StringVar.assert_called_once_with(master=view.root, value="session")
        self.assertEqual(choice(), "session")
        controls = {call.kwargs["value"]: call.kwargs for call in view.tk.Radiobutton.call_args_list}
        self.assertEqual(set(controls), {"session", "access", "renew"})
        self.assertEqual(controls["renew"]["text"], "Giữ đến khi ngắt")
        selected.get.return_value = "renew"
        controls["renew"]["command"]()
        self.assertEqual(choice(), "renew")
        text = view._label.return_value.configure.call_args.kwargs["text"]
        for phrase in ("khi anh hỏi", "không tự đọc", "180 ngày", "30 ngày", "thu hồi", "quét lại"):
            self.assertIn(phrase, text)
        self.assertIn("bật lại chia sẻ", ui._RESTART)
        view.exchange.assert_not_called()

    def test_renewal_status_narrows_controls_and_labels_each_deadline(self):
        original = LINKED | {"stored": True, "allow_store": True, "expires": "2027-06-10"}
        self.assertNotIn("renewal", ui._status(original))
        for mode, phrases in (
            ("ready", ("Giữ đến khi ngắt", "180 ngày", "không tự đọc")),
            ("degraded", ("30 ngày", "không cấp quyền gia hạn")),
            ("uncertain", ("không gửi lại", "401", "trước hạn")),
            ("blocked", ("đã bị khóa", "quét lại")),
        ):
            with self.subTest(mode=mode):
                info = {"state": mode, "access_expires": "2027-01-03"}
                reply = original | {"renewal": info}
                if mode == "degraded":
                    reply["expires"] = None
                view = fake_window()
                view._label = Mock()
                view.state = ui._status(reply)
                actions = ui._allowed(view.state)
                self.assertIn("disconnect", actions)
                self.assertEqual("shape" in actions, mode != "blocked")
                self.assertEqual("resume" in actions, mode != "blocked")
                self.assertNotIn("link", actions)
                self.assertEqual(view.state["renewal"]["access_expires"], "03/01/2027")
                view._account(actions)
                text = " ".join(call.args[1] for call in view._label.call_args_list)
                for phrase in (*phrases, "03/01/2027", "Hạn quyền đọc"):
                    self.assertIn(phrase, text)
                self.assertEqual("10/06/2027" in text, mode != "degraded")
                self.assertEqual("Hạn quyền gia hạn" in text, mode != "degraded")
                view.exchange.assert_not_called()

    def test_blocked_without_stored_access_can_still_revoke_and_forget_after_retry(self):
        item = {"state": "blocked", "access_expires": "2027-01-03"}
        state = ui._status(status(renewal=item, stored=False, account=ACCOUNT, sign_in=True))
        self.assertEqual(ui._allowed(state), {"status", "history", "disconnect"})
        state["revoke_pending"] = True
        self.assertEqual(ui._allowed(state), {"status", "history", "retry"})
        state["can_forget"] = True
        self.assertIn("forget", ui._allowed(state))
        with self.assertRaises(ValueError):
            ui._request(state, "forget", accepted=True, statement="đã hết hạn")
        text = "đã tự rút trong ứng dụng COROS"
        self.assertEqual(ui._request(state, "forget", accepted=True, statement=text)["statement"], text)
        state["expired"] = True
        self.assertEqual(ui._statement(state), "đã hết hạn")

    def test_link_response_matches_the_requested_storage_choice(self):
        item = {"state": "ready", "access_expires": "2027-01-01"}
        reply = LINKED | {"protocol": "initialize", "stored": True, "allow_store": True}
        for keep in ("session", "access", "renew"):
            with self.subTest(keep=keep):
                view = fake_window()
                view._home = Mock()
                valid = reply | ({"renewal": item} if keep == "renew" else {})
                invalid = reply if keep == "renew" else reply | {"renewal": item}
                view._finish(LINK | {"keep": keep}, valid)
                self.assertIsNotNone(view.state)
                view._finish(LINK | {"keep": keep}, invalid)
                self.assertIsNone(view.state)

    def test_reject_malformed_renewal_before_rendering(self):
        view = fake_window()
        view._home = Mock()
        item = {"state": "ready", "access_expires": "2027-01-01"}
        for bad in (None, True, [], {}, {"state": "ready"}, item | {"extra": "sensitive"},
                    item | {"state": "sensitive"}, item | {"state": []},
                    item | {"access_expires": None}, item | {"access_expires": "20270201"},
                    item | {"access_expires": "2027-02-29"}, item | {"access_expires": "sensitive"}):
            view._finish({"op": "status"}, LINKED | {"renewal": bad})
            self.assertIsNone(view.state)
            self.assertNotIn("sensitive", repr(view._home.call_args))
        for reply in (status(renewal=item), LINKED | {"extra": True}, LINKED | {"protocol": "initialize"}):
            with self.assertRaises(ValueError):
                ui._status(reply)

    def test_restored_access_is_not_consent_to_share(self):
        state = ui._status(LINKED | {"stored": True, "allow_store": True, "metrics": []})
        self.assertEqual(ui._allowed(state), {"status", "history", "resume", "disconnect", "shape"})
        with self.assertRaises(ValueError):
            ui._request(state, "resume")
        self.assertEqual(ui._request(state, "resume", accepted=True),
                         {"op": "resume", "accept_shared_uid": True})
        for key in ("UID 10003", "Zalo riêng", "app Hermes", "khóa màn hình", "AI", "lịch sử"):
            self.assertIn(key, ui.SHARE)
        self.assertNotIn("resume", ui._allowed(state | {"clients": False}))
        self.assertNotIn("resume", ui._allowed(state | {"enabled": True}))
        self.assertEqual(ui._request(state | {"enabled": True}, "pause"), {"op": "pause"})

    def test_confirm_is_not_reused(self):
        view = fake_window()
        view._open = Mock()
        view.dialog.askyesno.side_effect = [True, False]
        for _ in range(2):
            view._confirm("resume", ui.SHARE)
        view._open.assert_called_once_with("resume", accepted=True)
        self.assertEqual(view.dialog.askyesno.call_count, 2)
        self.assertEqual(view.dialog.askyesno.call_args.kwargs["default"], "no")

    def test_disconnect_retry_and_local_forget_are_distinct(self):
        active = ui._status(LINKED)
        self.assertEqual(ui._request(active, "disconnect", accepted=True), {"op": "disconnect"})
        self.assertNotIn("retry", ui._allowed(active))
        self.assertNotIn("forget", ui._allowed(active))
        pending = ui._status(status(account=ACCOUNT, revoke_pending=True, can_forget=True))
        self.assertEqual(ui._allowed(pending), {"status", "history", "retry", "forget"})
        self.assertEqual(ui._request(pending, "retry", accepted=True), {"op": "retry"})
        self.assertNotIn("forget", ui._allowed(pending | {"can_forget": False}))
        for state, statement in ((pending, "đã tự rút trong ứng dụng COROS"),
                                 (pending | {"expired": True, "sign_in": True}, "đã hết hạn")):
            self.assertEqual(ui._request(state, "forget", accepted=True, statement=statement),
                             {"op": "forget", "accepted": True, "statement": statement})
            for bad in ("", None, "đồng ý", statement + " ", statement.upper()):
                with self.assertRaises(ValueError):
                    ui._request(state, "forget", accepted=True, statement=bad)

    def test_unusable_grants_do_not_enable_new_read_or_pairing(self):
        for key in ("expired", "pairing", "sign_in", "revoke_pending"):
            with self.subTest(key=key):
                names = ui._allowed(ui._status(LINKED | {key: True}))
                self.assertFalse(names & {"resume", "link", "shape", "region"})
        self.assertEqual(ui._allowed(ui._status(status(pairing=True))), {"status"})
        self.assertNotIn("link", ui._allowed(ui._status(status(account=ACCOUNT))))

    def test_bad_status_or_error_never_echoes_remote_values(self):
        view = fake_window()
        view._home = Mock()
        opaque = "sensitive-response"
        for change in ({"clients": 1}, {"can_forget": None}, {"expires": opaque},
                       {"account": ACCOUNT | {"region": opaque}}, {"today": {"app": -1, "zalo": 1}},
                       {"today": {"app": 60, "zalo": 1}}, {"account": None}, {"ok": 1},
                       {"account": ACCOUNT | {"since": True}}, {"ok": False, "error": opaque}):
            view.state = ui._status(LINKED)
            view._finish({"op": "status"}, LINKED | change)
            self.assertIsNone(view.state)
            self.assertNotIn(opaque, repr(view._home.call_args))
        view._finish({"op": "disconnect"}, {"ok": False, "error": "revoke_pending"})
        self.assertIn(ui.ERRORS["revoke_pending"], repr(view._home.call_args))

    def test_vietnam_timestamps_and_daily_counts(self):
        state = ui._status(LINKED | {"expires": "2027-03-01",
                                      "today": {"app": 40, "zalo": 18, "admin": 2}})
        self.assertIn("01/01/2024  07:00", state["account"])
        self.assertEqual(state["expires"], "01/03/2027")
        self.assertEqual(sum(state["today"].values()), 60)

    def test_close_is_never_a_disconnect(self):
        view = fake_window()
        view.state = ui._status(LINKED)
        view.job = ui._Job(LINK)
        view.close()
        self.assertTrue(view.job.cancelled.is_set())
        view.root.destroy.assert_called_once()
        view.exchange.assert_not_called()


class Pairing(unittest.TestCase):
    def test_https_only_in_chosen_region(self):
        for region in ui.REGIONS:
            url = f"https://mcp{region}.coros.com/cli/login?client_id=a&session=s%2Fb"
            self.assertTrue(ui._valid_qr(url, region))
            for other in set(ui.REGIONS) - {region}:
                self.assertFalse(ui._valid_qr(url, other))
        for bad in (None, {}, "https://mcpus.coros.com", "http://mcpus.coros.com/login",
                    "https://mcp.coros.com/login", "https://mcpus.coros.com:443/login",
                    "https://mcpus.coros.com./login", "https://mcpus.coros.com.evil.invalid/",
                    "https://mcpus.coros.com@evil.invalid/", "https://user:pw@mcpus.coros.com/",
                    "https://@mcpus.coros.com/", "https://mcpus.coros.com//evil.invalid/",
                    "https://mcpus.coros.com/%2fevil.invalid/", "https://mcpuѕ.coros.com/login",
                    URL + "x" * 2048):
            self.assertFalse(ui._valid_qr(bad, "us"))

    def test_rejects_encoded_and_nested_controls(self):
        for suffix in (" ", "\t", "\r", "\n", "\x00", "\x7f", "#", "#fragment", "\\", "%00",
                       "%0A", "%09", "%7F", "%23", "%5c", "%255C", "%250d", "%252500",
                       "%FF", "%c2%80", "%e2%80%ae", "%", "%XX"):
            with self.subTest(suffix=suffix):
                self.assertFalse(ui._valid_qr(URL + suffix, "us"))

    def test_worker_queues_pixels_then_reply_without_url(self):
        job = ui._Job(LINK)
        caller = threading.current_thread()
        observed = []

        def exchange(request, emit, cancel):
            observed.append((threading.current_thread(), request, cancel))
            emit(EVENT)
            return LINKED

        with patch.object(ui, "_matrix", return_value=[[True, False]]):
            worker = threading.Thread(target=job.work, args=(exchange,))
            worker.start()
            worker.join(2)
        self.assertFalse(worker.is_alive())
        self.assertIsNot(observed[0][0], caller)
        self.assertEqual(observed[0][1:], (LINK, job.cancelled))
        self.assertEqual(job.events.get_nowait(), ("qr", [[True, False]]))
        self.assertEqual(job.events.get_nowait(), ("done", LINKED))
        self.assertFalse(job.cancelled.is_set())

    def test_invalid_or_repeated_callback_cannot_display_qr(self):
        with patch.object(ui, "_matrix", return_value=[[False]]) as encode:
            for request, event in ((LINK, EVENT | {"url": URL + "#"}), (LINK, None),
                                   ({"op": "status"}, EVENT), (LINK, EVENT | {"data": True}),
                                   (LINK, EVENT | {"event": "other"})):
                job = ui._Job(request)
                with self.assertRaises(ValueError):
                    job.emit(event)
                self.assertTrue(job.cancelled.is_set())
                self.assertTrue(job.events.empty())
            encode.assert_not_called()
            job = ui._Job(LINK)
            job.emit(EVENT)
            with self.assertRaises(ValueError):
                job.emit(EVENT)
            self.assertTrue(job.cancelled.is_set())
            self.assertEqual(encode.call_count, 1)

    def test_timeout_drop_on_monotonic_or_wall_clock_expiry(self):
        for clock in ("started", "wall"):
            view = fake_window()
            job = view.job = ui._Job(LINK)
            setattr(job, clock, getattr(job, clock) - 300)
            job.events.put(("qr", [[True]]))
            job.events.put(("done", LINKED))
            view._finish = Mock()
            view._show_qr = Mock()
            view._poll()
            self.assertTrue(job.cancelled.is_set())
            self.assertEqual(job.error, "timeout")
            view._show_qr.assert_not_called()
            view._finish.assert_not_called()

    def test_cancel_suppresses_late_success(self):
        view = fake_window()
        job = view.job = ui._Job(LINK)
        view._cancel()
        job.events.put(("done", LINKED))
        view._poll()
        self.assertTrue(job.cancelled.is_set())
        self.assertIsNone(view.state)
        self.assertIsNone(view.job)
        view.exchange.assert_not_called()

    def test_exchange_errors_not_logged_or_rethrown(self):
        job = ui._Job({"op": "status"})
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            job.work(Mock(side_effect=RuntimeError(URL)))
        self.assertEqual(buf.getvalue(), "")
        self.assertNotIn(URL, repr(job.events.get_nowait()))


class Inspection(unittest.TestCase):
    def test_history_is_bounded_and_localized(self):
        row = dict(at=1704067200, channel="zalo", metrics=["steps", "stress"], code="cached")
        rows = ui._history([row] * 50)
        self.assertEqual(len(rows), 50)
        self.assertEqual(rows[0], ("01/01/2024  07:00", "Zalo riêng",
                                   "Số bước, Căng thẳng", "Dùng bản tạm"))
        for bad in ([row] * 51, [row | {"at": False}], [row | {"question": "private"}],
                    [row | {"code": "private"}], [row | {"metrics": ["unknown"]}],
                    [row | {"channel": "group"}], [row | {"metrics": ["steps"] * 4}]):
            with self.assertRaises((ValueError, KeyError)):
                ui._history(bad)

    def test_shape_requires_explicit_consent_day_and_metric(self):
        state = ui._status(LINKED)
        today = datetime.now(ui.VN).date()
        for metric in ui.METRICS:
            for age in (-1, 0, 1, 6, 7):
                day = (today - timedelta(days=age)).isoformat()
                args = dict(metric=metric, day=day)
                with self.assertRaises(ValueError):
                    ui._request(state, "shape", **args)
                if age == 0 or (0 < age <= 6 and metric != "training_load"):
                    self.assertEqual(ui._request(state, "shape", accepted=True, **args),
                                     {"op": "shape", "accepted": True} | args)
                else:
                    with self.assertRaises(ValueError):
                        ui._request(state, "shape", accepted=True, **args)

    def test_mask_accepts_only_fixed_words_units_and_zeroes(self):
        rows = ["chữ", "--", "Date: 0000-00-00", "Sleep Overview", "daily sleep: 0h 00min",
                "00:00 average heart rate: 000 bpm", "Duration: 0:00:00 | Distance: 00.00 km",
                "Average Pace: 0:00 /km", "spo0: 00%", "vo0 max: 00 ml/kg/min",
                "00:00 0 0 0 …", "normal range: 00-00 ms"]
        self.assertEqual(ui._mask(rows), "\n".join(rows))
        for bad in ([], rows + ["chữ"], ["heart rate: 123 bpm"], ["Date: 2026-01-01"], [URL],
                    ["spo0: private"], ["private: 00"], ["--\n"], ["0,000 steps\nuser"], [None]):
            with self.assertRaises(ValueError):
                ui._mask(bad)

    def test_diagnostic_aliases_and_dates_match_independent_wire(self):
        from ops import admin_stdio
        from ownerhealth import projection, shape

        self.assertEqual(ui._LABEL_WORDS, shape._LABEL_WORDS)
        self.assertEqual(ui._HEALTH_NOUNS, shape._HEALTH_NOUNS)
        self.assertEqual(ui._HEALTH_NOUNS, admin_stdio._HEALTH_NOUNS)
        self.assertEqual(ui._MASK_UNITS, shape._MASK_UNITS)
        self.assertEqual(ui._MASK_LEVELS, shape._MASK_LEVELS)
        self.assertEqual(ui._MASK_LEVELS, projection._LEVELS.keys())
        self.assertEqual(ui._LABEL_WORDS, admin_stdio._LABEL_WORDS)
        self.assertEqual(ui._MASK_UNITS, admin_stdio._MASK_UNITS)
        self.assertEqual(ui._MASK_LEVELS, admin_stdio._MASK_LEVELS)
        self.assertEqual(ui._MASKED_RANGE.pattern, admin_stdio._MASKED_RANGE.pattern)
        rows = ["Daily Health Data — 0000-00-00 to 0000-00-00 (0 day)", "avg hr: 00 bpm", "min hr: 00 bpm",
                "average heart rate: 00", "level: very high", "00:00 resting_hr (bpm): 00", "time: 0000-00-00",
                "max. hr: 00 bpm", "hr zone 0: 00 chữ", "hrv/sdnn: 00 ms"]
        self.assertEqual(ui._mask(rows), "\n".join(rows))
        for row in rows:
            admin_stdio._masked(row)
        for row in ("avg hr: 62 bpm", "avg hr: 00 unknown", "name: 00", "hr_id: 00", "john smith: 00",
                    "avg hr: 00 bpm\n", "avg hr: 00 http://example.invalid", "scheduled workouts: 00 bpm",
                    "Daily Health Data — 2024-03-01 to 0000-00-00 (0 day)",
                    "Heart Rate — 0000-00-00 to 0000-00-00 (0 john)",
                    "Sport Records — 0000-00-00 to 0000-00-00 (0 samples)"):
            with self.assertRaises(ValueError):
                ui._mask([row])

    def test_explicit_exclusive_save_only(self):
        view = fake_window()
        day = datetime.now(ui.VN).date().isoformat()
        target = Path.cwd() / "mock-sample.txt"
        with patch.object(Path, "open", mock_open()) as opened:
            view._finish({"op": "shape", "metric": "sleep", "day": day},
                         {"ok": True, "mask": ["chữ"]})
            opened.assert_not_called()
            view.files.asksaveasfilename.assert_not_called()
            with self.assertRaises(ValueError):
                ui._save(str(target), ["private"])
            with self.assertRaises(ValueError):
                ui._save(str(target.with_suffix(".exe")), ["chữ"])
            opened.assert_not_called()
            ui._save(str(target), ["chữ", "steps: 000"])
            opened.assert_called_once_with("x", encoding="utf-8")
            opened().write.assert_called_once_with("chữ\nsteps: 000\n")
