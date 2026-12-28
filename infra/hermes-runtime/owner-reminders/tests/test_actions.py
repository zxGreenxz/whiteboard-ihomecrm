"""Owner action contract with two local sessions and synthetic gateway receipts."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from hashlib import sha256
from itertools import count
from pathlib import Path
import tempfile
from threading import Barrier
from types import SimpleNamespace
import unittest

from plugin import actions
from plugin.actions import run
from plugin.store import Store


def vn(stamp):
    return int(datetime.fromisoformat(stamp + "+07:00").timestamp())


NOW = vn("2026-12-28 23:58")
DUE = vn("2026-12-29 00:08")
DAY = 86400
BINDING = "a" * 64
CREATE = {"action": "create", "title": "Gọi nhà cung cấp", "when": "mai 8 giờ sáng"}
SELECT = {"action": "confirm_numbers"}
PENDING = {"action": "pending"}


def edit(task, action, **fields):
    return {"action": action, "code": task["code"], "revision": task["revision"], **fields}


def approval(code, action="confirm"):
    return {"action": action, "confirm_code": code}


class OwnerActions(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        path = Path(temp.name).resolve() / "ledger"
        self.zalo = Store(path, zalo_binding=BINDING)
        self.app = Store(path, zalo_binding=BINDING)
        self.events = count(1)

    def actor(self, text, at=NOW, *, channel="zalo", **changes):
        fields = dict(channel=channel, event_id=sha256(f"turn-{next(self.events)}".encode()).hexdigest(),
                      session_key=sha256(channel.encode()).hexdigest(), received_at=at,
                      text=text, reply_id="", voice=False)
        return SimpleNamespace(**(fields | changes))

    def call(self, actor, args):
        store = self.app if actor.channel == "app" else self.zalo
        result = run(store, actor, dict(args), actor.received_at)
        self.assertIsInstance(result, dict)
        self.assertNotIn(actor.session_key, str(result))
        self.assertNotIn(actor.event_id, str(result))
        return result

    def expect(self, actor, args, state):
        result = self.call(actor, args)
        self.assertIs(result["ok"], state != "error", result)
        self.assertEqual(result["state"], state, result)
        if state == "error":
            self.assertIsInstance(result["error"], str)
        return result

    def preview(self, actor, args):
        result = self.expect(actor, args, "preview")
        self.assertRegex(result["confirm_code"], r"^CNF-[A-Z0-9]{8}$")
        return result["confirm_code"]

    def save(self, code, at, channel="zalo"):
        actor = self.actor(f"Xác nhận {code}", at, channel=channel)
        return self.expect(actor, approval(code), "saved")["task"]

    def group(self, origin, *requests):
        return [self.expect(origin, args, "preview") for args in requests]

    def choose(self, previews, text, at=NOW+1, **changes):
        claims = dict(preview_event=previews[0]["source"],
                      offered=tuple((p["number"], p["confirm_code"]) for p in previews))
        return self.actor(text, at, **(claims | changes))

    def test_selection_is_a_complete_ascii_keyboard_message(self):
        limit = (1 << 63) - 1
        for text, numbers in [("ok 1", (1,)), ("   OK   3 , 2,1.  ", (3, 2, 1)),
                              ("oK 7  22, 30", (7, 22, 30)), (f"Ok {limit}", (limit,))]:
            self.assertEqual(actions.selection(text), numbers)
        longest = "ok " + " ".join(map(str, range(1, 33)))
        self.assertEqual(actions.selection(longest), tuple(range(1, 33)))
        for invalid in (None, 1, b"ok 1", "ok", "ok1", "okay 1", "/ok 1", "ok,1", "ok 1 ,", "ok 1,,2",
                        "ok 0", "ok 01", "ok 1, 1", "ok -1", "ok 1.2", "ok 1..", "ok 1?", "ok 1!",
                        "ok 1\n", "ok 1\n2", "ok\t1", "ok 1\t", "ok １", "ok ١", "ok\u00a01",
                        "oK 1", "“ok 1”", "ok 1 người", "được ok 1", "ok 1 rồi xóa hết", longest+" 33",
                        f"ok {limit+1}", "ok " + "8"*7000):
            self.assertEqual(actions.selection(invalid), ())

    def test_batch_persists_only_the_exact_ordered_selection_and_one_replay(self):
        origin = self.actor("Ba việc")
        requests = [CREATE | {"title": f"Việc {i}"} for i in (1, 2, 3)]
        drafts = self.group(origin, *requests)
        self.assertEqual([p["number"] for p in drafts], [1, 2, 3])
        self.assertEqual(len({p["source"] for p in drafts}), 1)
        self.assertRegex(drafts[0]["source"], r"^[0-9a-f]{64}$")
        self.assertEqual(self.group(origin, requests[0])[0], drafts[0])
        one = self.choose(drafts, "OK 3,  1.")
        saved = self.expect(one, SELECT, "saved")
        self.assertEqual(saved["numbers"], [3, 1])
        self.assertEqual([t["title"] for t in saved["tasks"]], ["Việc 3", "Việc 1"])
        self.assertNotIn("task", saved)
        for t in saved["tasks"]:
            self.assertIn(t["code"], saved["message"])
        self.assertIn("không có thông báo", saved["message"])
        self.assertFalse(saved["replayed"])
        again = self.expect(one, SELECT, "saved")
        self.assertTrue(again["replayed"])
        self.assertEqual(again["tasks"], saved["tasks"])
        for text in ("ok 1 3", "ok 3", "ok 3 1 2", "ok 2"):
            self.expect(self.choose(drafts, text, event_id=one.event_id), SELECT, "error")
        self.expect(self.choose(drafts, "ok 3 1"), SELECT, "error")
        self.expect(self.choose(drafts, "ok 2 3"), SELECT, "error")
        token = drafts[1]["confirm_code"]
        self.expect(self.actor("Xác nhận " + token, NOW+2, event_id=one.event_id), approval(token), "error")
        self.assertEqual(len(self.app.list_tasks(NOW+2)), 2)
        last = self.expect(self.choose(drafts, "ok 2", NOW+3), SELECT, "saved")
        self.assertEqual(last["tasks"], [last["task"]])
        self.assertEqual(last["numbers"], [2])
        with self.zalo._transaction(read=True) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM commands").fetchone()[0], 3)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM proposals WHERE fields='{}'").fetchone()[0], 3)

    def test_only_fresh_trusted_pairs_from_one_host_preview_can_be_selected(self):
        origin = self.actor("Xin bản xem trước")
        drafts = self.group(origin, CREATE, CREATE | {"title": "Mua sữa"})
        other = self.group(self.actor("Lượt khác"), CREATE)[0]
        first, second = self.choose(drafts, "ok 1").offered
        mixed = (first, (other["number"], other["confirm_code"]))
        for actor in (self.actor("ok 1", NOW+1),
                      self.choose(drafts, "ok 1", event_id=origin.event_id),
                      self.choose(drafts, "ok 1", NOW-1), self.choose(drafts, "ok 1", voice=True),
                      self.choose(drafts, "ok 1", reply_id="42"), self.choose(drafts, "ok 1", channel="app"),
                      self.choose(drafts, "ok 1", session_key="b"*64),
                      self.choose(drafts, "ok 1", preview_event=other["source"]),
                      self.choose(drafts, "ok 1", preview_event=origin.event_id),
                      self.choose(drafts, "ok 1", offered=()), self.choose(drafts, "ok 1", offered=(second,)),
                      self.choose(drafts, "ok 1", offered=((1, second[1]),)),
                      self.choose(drafts, "ok 1", offered=((True, first[1]),)),
                      self.choose(drafts, "ok 1", offered=(first, first)),
                      self.choose(drafts, "ok 1", offered=((1, first[1], "extra"),)),
                      self.choose(drafts, "ok 1 3", offered=mixed), self.choose(drafts, "ok 1 3"),
                      self.choose(drafts, "ok 1?"), self.choose(drafts, "ok 1 1")):
            self.expect(actor, SELECT, "error")
        valid = self.choose(drafts, "ok 1")
        for args in (SELECT | {"numbers": [1]}, SELECT | {"confirm_code": first[1]}, CREATE, PENDING,
                     approval(first[1]), {"action": "status"}, {"action": "list"}):
            self.expect(valid, args, "error")
        for bindings in (dict(zalo_binding="c"*64), dict(zalo_binding=BINDING, push_binding="c"*64)):
            other_store = Store(self.zalo.base, **bindings)
            self.assertFalse(run(other_store, valid, SELECT, NOW+1)["ok"])
        self.assertEqual(self.app.list_tasks(NOW+1), [])
        self.expect(self.choose(drafts, "ok 1", NOW+600), SELECT, "error")
        self.assertEqual(self.app.list_tasks(NOW+600), [])

    def test_stale_second_item_rolls_back_first_task_outbox_and_every_approval_marker(self):
        seed = self.seed()
        drafts = self.group(self.actor("Hai việc"), CREATE, edit(seed, "rename", title="Tên đề xuất"))
        self.app.command("elsewhere", "rename", now=NOW+1, code=seed["code"], revision=1, title="Tên mới")
        result = self.expect(self.choose(drafts, "ok 1 2", NOW+2), SELECT, "error")
        self.assertEqual(result["error"], "stale_revision")
        with self.zalo._transaction(read=True) as db:
            for table, expected in (("tasks", 1), ("occurrences", 1), ("outbox", 1), ("commands", 2)):
                self.assertEqual(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0], expected)
            count = db.execute("SELECT count(*) FROM proposals WHERE outcome IS NULL AND fields!='{}'")
            self.assertEqual(count.fetchone()[0], 2)
        self.expect(self.choose(drafts, "ok 1", NOW+3), SELECT, "saved")

    def test_duplicate_task_edits_or_prior_cnf_resolution_reject_whole_batch(self):
        seed = self.seed()
        drafts = self.group(self.actor("Sửa việc"), edit(seed, "rename", title="Mới"), edit(seed, "pause"),
                            CREATE, CREATE | {"title": "Không ghi"})
        self.expect(self.choose(drafts, "ok 1 2"), SELECT, "error")
        self.assertEqual(self.app.get(seed["code"]), seed)
        self.save(drafts[0]["confirm_code"], NOW+2)
        token = drafts[3]["confirm_code"]
        self.expect(self.actor("Bỏ " + token, NOW+3), approval(token, "discard"), "discarded")
        for text in ("ok 3 1", "ok 3 4"):
            self.expect(self.choose(drafts, text, NOW+4), SELECT, "error")
        self.assertEqual(len(self.app.list_tasks(NOW+5)), 1)

    def test_parallel_batch_conflicts_cannot_commit_independent_creates_of_losing_session(self):
        original = self.seed()
        attempts = []
        for channel in ("zalo", "app"):
            drafts = self.group(self.actor("Sổ riêng", channel=channel, ledger_requested=True),
                                CREATE | {"title": channel}, edit(original, "rename", title=channel))
            text = "ok " + " ".join(str(d["number"]) for d in drafts)
            attempts.append(self.choose(drafts, text, channel=channel))
        gate = Barrier(2, timeout=15)

        def submit(actor):
            gate.wait()
            return self.call(actor, SELECT)

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(submit, attempts))
        self.assertCountEqual([r["state"] for r in outcomes], ["saved", "error"])
        winner = next(actor.channel for actor, response in zip(attempts, outcomes) if response["ok"])
        self.assertEqual([t["title"] for t in self.app.list_tasks(NOW+2)], [winner, winner])

    def test_maximum_group_and_parallel_identical_event_replay_only_once(self):
        origin = self.actor("Việc thử")
        requests = [CREATE | {"title": f"Việc {i}"} for i in range(1, 33)]
        drafts = self.group(origin, *requests)
        self.assertEqual(self.expect(origin, CREATE, "error")["error"], "too_many_pending")
        self.assertEqual(self.group(origin, requests[0])[0], drafts[0])
        numbers = list(range(32, 0, -1))
        actor = self.choose(drafts, "ok " + " ".join(map(str, numbers)))
        gate = Barrier(2, timeout=15)

        def confirm(store):
            gate.wait()
            return run(store, actor, SELECT, NOW+1)

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(confirm, (self.zalo, self.app)))
        self.assertCountEqual([r["replayed"] for r in results], [True, False])
        self.assertEqual(results[0]["numbers"], numbers)
        self.assertEqual(results[0]["tasks"], results[1]["tasks"])
        self.assertEqual(len(self.app.list_tasks(NOW+1)), 32)
        self.assertEqual(self.group(self.actor("Lượt tiếp", NOW+2), CREATE)[0]["number"], 33)

    def test_consumed_event_cannot_be_repurposed_for_another_group_after_preview_gc(self):
        old = self.group(self.actor("Thứ nhất"), CREATE)
        newer = self.group(self.actor("Thứ hai", NOW+100), CREATE | {"title": "Mới"})
        actor = self.choose(old, "ok 1", NOW+101)
        self.expect(actor, SELECT, "saved")
        self.zalo.refresh(NOW+600)
        self.app = Store(self.zalo.base, zalo_binding=BINDING, create=False)
        reused = self.choose(newer, "ok 2", NOW+101, event_id=actor.event_id)
        self.assertEqual(run(self.app, reused, SELECT, NOW+601)["error"], "expired_preview")
        self.assertEqual(len(self.zalo.list_tasks(NOW+601)), 1)
        self.expect(self.choose(newer, "ok 2", NOW+602), SELECT, "saved")

    def test_interleaved_preview_numbers_are_not_reinterpreted_as_positions_or_ranges(self):
        origin = self.actor("Hai thẻ")
        first = self.group(origin, CREATE)[0]
        other = self.group(self.actor("Khác kênh", channel="app", ledger_requested=True), CREATE)[0]
        last = self.group(origin, CREATE | {"title": "Tiếp"})[0]
        self.assertEqual([p["number"] for p in (first, other, last)], [1, 2, 3])
        cards = self.expect(self.actor("xem bản đang chờ", NOW+1), PENDING, "pending")["previews"]
        self.assertEqual(cards, [first, last])
        self.expect(self.choose(cards, "ok 1 2"), SELECT, "error")
        self.expect(self.choose([first, other, last], "ok 1 2"), SELECT, "error")
        self.assertFalse(self.app.list_tasks(NOW+1))
        self.expect(self.choose(cards, "ok 1 3"), SELECT, "saved")
        self.expect(self.choose([other], "ok 2", channel="app"), SELECT, "saved")
        self.assertEqual(len(self.app.list_tasks(NOW+1)), 3)

    def seed(self, title="Việc thử", due=DUE, daily=False):
        return self.zalo.command("seed-" + title, "create", now=NOW, title=title, due_at=due,
                                 rule={"kind": "daily"} if daily else {})

    def receipt(self, at, message_id):
        # Exercise the actual outbox state machine without an adapter or network.
        self.zalo.pulse("zalo", at, enabled=True)
        claim = self.zalo.claim("zalo", at)
        self.assertIsNotNone(claim)
        request_id = sha256(claim.anchor.encode()).hexdigest()
        self.assertTrue(self.zalo.begin_send(claim, at, BINDING, request_id))
        self.assertTrue(self.zalo.finish(claim, at + 1, "accepted", message_id))

    def test_create_in_zalo_move_in_app_and_read_back_on_both_channels(self):
        code = self.preview(self.actor("Mai 8 giờ sáng nhắc gọi nhà cung cấp"), CREATE)
        self.assertEqual(self.app.list_tasks(NOW), [])
        task = self.save(code, NOW + 2)
        self.assertEqual(task["due_at"], vn("2026-12-29 08:00"))
        app = self.actor("Xem việc", NOW + 3, channel="app")
        listed = self.expect(app, {"action": "list"}, "list")["tasks"]
        self.assertEqual([item["code"] for item in listed], [task["code"]])
        proposal = self.preview(self.actor("Dời sang 09:00 ngày mai", NOW + 4, channel="app"),
                                edit(task, "move", when="mai 09:00"))
        self.assertEqual(self.zalo.get(task["code"])["due_at"], task["due_at"])
        changed = self.save(proposal, NOW + 5, "app")
        fetched = self.expect(self.actor("Xem lại", NOW + 6),
                              {"action": "get", "code": task["code"]}, "get")["task"]
        self.assertEqual(fetched["title"], CREATE["title"])
        self.assertEqual(fetched["due_at"], vn("2026-12-29 09:00"))
        self.assertEqual(fetched["revision"], changed["revision"])
        self.assertEqual(fetched["revision"], task["revision"] + 1)
        self.expect(self.actor("Kiểm tra kênh nhắc", NOW + 7), {"action": "status"}, "status")
        self.assertIsNone(self.zalo.claim("zalo", fetched["due_at"]))

    def test_time_is_fixed_at_preview_across_midnight_and_never_rolls_if_past(self):
        draft = self.preview(self.actor("Sau 10 phút gọi nhà cung cấp"), CREATE | {"when": "sau 10 phút"})
        early = self.preview(self.actor("Sau 1 phút nhắc đi ngủ"), CREATE | {"when": "sau 1 phút"})
        self.expect(self.actor(f"Xác nhận {early}", NOW + 61), approval(early), "error")
        task = self.save(draft, NOW + 150)
        self.assertEqual(task["due_at"], DUE)
        self.assertEqual(len(self.app.list_tasks(NOW + 151, include_closed=True)), 1)

    def test_one_turn_with_two_intents_and_replayed_messages(self):
        origin = self.actor("Mai 8 giờ sáng gọi nhà cung cấp, 9 giờ tối đọc sách")
        second = CREATE | {"title": "Đọc sách", "when": "9 giờ tối mai"}
        code = self.preview(origin, CREATE)
        other = self.preview(origin, second)
        self.assertNotEqual(code, other)
        self.assertEqual(self.preview(origin, dict(reversed(list(CREATE.items())))), code)
        self.assertEqual(self.app.list_tasks(NOW), [])
        confirm = self.actor(f"Xác nhận {code}", NOW + 1)
        first = self.expect(confirm, approval(code), "saved")["task"]
        replay = self.expect(confirm, approval(code), "saved")["task"]
        self.assertEqual(replay["code"], first["code"])
        self.expect(self.actor(f"Xác nhận {code}", NOW + 2), approval(code), "error")
        self.assertEqual([r["title"] for r in self.app.list_tasks(NOW + 2)], [CREATE["title"]])
        saved = self.save(other, NOW + 3)
        self.assertNotEqual(first["code"], saved["code"])
        self.assertEqual(saved["due_at"], vn("2026-12-29 21:00"))
        self.assertEqual(len(self.app.list_tasks(NOW + 4, include_closed=True)), 2)

    def test_discard_does_not_save_or_leave_a_confirmable_code(self):
        code = self.preview(self.actor("Nhắc việc"), CREATE)
        self.expect(self.actor(f"Bỏ {code}", NOW + 1), approval(code, "discard"), "discarded")
        self.expect(self.actor(f"Xác nhận {code}", NOW + 2), approval(code), "error")
        self.assertEqual(self.zalo.list_tasks(NOW + 3, include_closed=True), [])

    def test_fresh_typed_confirmation_in_same_session_is_required(self):
        origin = self.actor("Mai 8 giờ sáng gọi nhà cung cấp", voice=True)
        code = self.preview(origin, CREATE)
        correct = f"Xác nhận {code}"
        for actor in (
            self.actor(correct, NOW + 1, event_id=origin.event_id),
            self.actor(correct, NOW + 2, channel="app"),
            self.actor(correct, NOW + 3, session_key="d" * 64),
            self.actor(correct, NOW + 4, voice=True),
            self.actor(f'"{correct}"', NOW + 5),
            self.actor(f"{correct} rồi xóa hết", NOW + 6),
            self.actor("Đồng ý", NOW + 7),
            self.actor("Xác nhận CNF-INVALID!", NOW + 8),
        ):
            with self.subTest(at=actor.received_at):
                self.expect(actor, approval(code), "error")
        self.expect(self.actor(correct, NOW + 9), approval(code) | {"title": "Ghi đè"}, "error")
        self.assertEqual(self.app.list_tasks(NOW + 9, include_closed=True), [])
        saved = self.save(code, NOW + 10)
        self.assertEqual(saved["title"], CREATE["title"])

    def test_confirmation_expires_even_while_the_task_is_still_in_the_future(self):
        code = self.preview(self.actor("Mai nhắc gọi"), CREATE)
        self.expect(self.actor(f"Xác nhận {code}", NOW + 601), approval(code), "error")
        self.assertEqual(self.zalo.list_tasks(NOW + 601, include_closed=True), [])

    def test_two_sessions_confirm_the_same_revision_only_once(self):
        task = self.seed()
        proposals = []
        for channel, title in (("app", "Tên trên app"), ("zalo", "Tên trên Zalo")):
            code = self.preview(self.actor("Đổi tên", channel=channel), edit(task, "rename", title=title))
            proposals.append((self.actor(f"Xác nhận {code}", NOW + 5, channel=channel), approval(code)))
        gate = Barrier(2, timeout=15)

        def confirm(pair):
            gate.wait()
            return self.call(*pair)

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(confirm, proposals))
        self.assertCountEqual([result["state"] for result in results], ["saved", "error"])
        winner = next(result["task"] for result in results if result["ok"])
        current = self.zalo.get(task["code"])
        self.assertEqual(current["title"], winner["title"])
        self.assertEqual(current["revision"], task["revision"] + 1)

    def test_confirmation_after_rollover_cannot_close_the_next_occurrence(self):
        task = self.seed(daily=True)
        tomorrow = DUE + DAY
        draft = self.preview(self.actor("Xong kỳ này", tomorrow - 5), edit(task, "done"))
        self.expect(self.actor(f"Xác nhận {draft}", tomorrow + 3), approval(draft), "error")
        current = self.app.get(task["code"])
        self.assertEqual((current["status"], current["due_at"]), ("active", tomorrow))
        self.assertEqual(current["revision"], task["revision"] + 1)

    def test_reply_snoozes_exact_receipt_once_and_does_not_touch_other_task(self):
        first, other = self.seed("A"), self.seed("B", due=DUE + 120)
        self.receipt(DUE, "60001")
        reply = self.actor("hoãn 15 phút", DUE + 4, reply_id="60001")
        saved = self.expect(reply, {"action": "reply"}, "saved")["task"]
        self.assertEqual(saved["code"], first["code"])
        self.assertEqual(saved["due_at"], DUE + 4 + 900)
        self.call(reply, {"action": "reply"})
        self.expect(self.actor("xong", DUE + 5, reply_id="60001"), {"action": "reply"}, "error")
        self.assertEqual(self.app.get(first["code"])["revision"], first["revision"] + 1)
        self.assertEqual(self.app.get(other["code"]), other)
        self.receipt(DUE + 120, "60002")
        done = self.actor("xong", DUE + 125, reply_id="60002")
        self.expect(done, {"action": "reply"}, "saved")
        self.assertEqual(self.app.get(other["code"])["status"], "done")
        self.assertEqual(self.app.get(first["code"])["status"], "active")

    def test_quoted_preview_requests_a_new_message(self):
        for arg in ({"action": "list"}, {"action": "confirm", "confirm_code": "CNF-12345678"}):
            result = self.expect(self.actor("Xem việc", NOW + 1, reply_id="60003"), arg, "error")
            self.assertIn("tin mới, không trả lời trích dẫn", result["message"])

    def test_does_not_guess_a_task_from_crm_data_or_unverified_replies(self):
        task = self.seed()
        self.receipt(DUE, "60003")
        for text, message, channel, fields in (
            ("xong", "", "zalo", {}),
            ("xong", "99999", "zalo", {}),
            ("xong", "60003", "app", {}),
            ("xong phiếu chi PC123", "60003", "zalo", {}),
            ("hoãn 15 phút rồi xong", "60003", "zalo", {}),
            ("xong", "60003", "zalo", {"code": task["code"]}),
            ("hoãn 15 phút", "60003", "zalo", {"minutes": 60}),
        ):
            actor = self.actor(text, DUE + 2, reply_id=message, channel=channel)
            with self.subTest(text=text, channel=channel, fields=fields):
                self.expect(actor, {"action": "reply", **fields}, "error")
        for args in ({"action": "done"}, {"action": "done", "code": task["code"]},
                     {"action": "done", "code": "PC123", "revision": 1},
                     {"action": "approve_invoice", "code": "PC123"}):
            self.expect(self.actor("xong", DUE + 4), args, "error")
        self.assertEqual(self.app.get(task["code"]), task)

    def test_edits_require_separate_approval_and_keep_the_same_code(self):
        task = self.seed()
        for i, (action, fields, status) in enumerate((
            ("reschedule", {"when": "mai 08:00", "rule": {"kind": "daily"}}, "active"),
            ("skip", {}, "active"), ("pause", {}, "paused"), ("resume", {}, "active"),
            ("snooze", {"minutes": 15}, "active"), ("cancel", {}, "cancelled"),
        )):
            at = NOW + 2 * i
            code = self.preview(self.actor("Sửa việc riêng", at), edit(task, action, **fields))
            self.assertEqual(self.app.get(task["code"])["revision"], task["revision"])
            updated = self.save(code, at + 1)
            self.assertEqual(updated["code"], task["code"])
            self.assertEqual(updated["revision"], task["revision"] + 1)
            current = self.app.get(task["code"])
            self.assertEqual(current["status"], status)
            task = current
        self.assertEqual(task["due_at"], vn("2026-12-30 08:15"))
