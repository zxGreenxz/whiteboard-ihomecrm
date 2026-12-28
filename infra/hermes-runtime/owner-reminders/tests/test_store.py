from dataclasses import replace
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from plugin.store import DB_NAME, Store, StoreError
from plugin.runtime import current, NAME
from plugin.times import parse_due

NOW = parse_due("2026-12-28T07:30:00+07:00", 1)
DUE = NOW + 30 * 60
DAY = 86400
ZALO = "a" * 64
PUSH = "b" * 64
REQUEST = "c" * 64


class OwnerLedger(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve() / ".hermes" / "profiles" / "owner"
        self.path = self.home / "plugin-data" / NAME
        self.store = Store(self.path, zalo_binding=ZALO, push_binding=PUSH)
        self.other = Store(self.path, zalo_binding=ZALO, push_binding=PUSH)
        self.s = self.store

    def create(self, key="e", **kw):
        args = {"title": "Hẹn riêng", "due_at": DUE} | kw
        return self.s.command(key, "create", now=NOW, **args)

    def edit(self, action, task, now=NOW + 1, **fields):
        return self.other.command(action+str(task["revision"]), action, now=now, code=task["code"],
                                  revision=task["revision"], **fields)

    def take(self, channel="zalo", at=DUE, *, begin=True):
        self.s.pulse(channel, at, enabled=True)
        claim = self.s.claim(channel, at)
        if claim and begin:
            self.assertTrue(self.s.begin_send(claim, at, claim.binding, REQUEST))
        return claim

    def test_two_sessions_and_one_event_with_multiple_commands(self):
        first = self.create(key="event-one+intent-1")
        second = self.create(key="event-one+intent-2", title="Việc khác")
        self.assertNotEqual(first["code"], second["code"])
        self.assertEqual(self.other.get(first["code"]), first)
        self.assertTrue(self.create(key="event-one+intent-1")["replayed"])
        self.assertEqual(len(self.other.list_tasks(now=NOW)), 2)
        with self.assertRaisesRegex(StoreError, "key_conflict"):
            self.create(key="event-one+intent-1", title="ghi đè")

    def test_rename_does_not_create_another_slot(self):
        active = self.create(private=False)
        renamed = self.edit("rename", active, title="Nội dung mới")
        send = self.take()
        self.assertIn("Nội dung mới", send.body)
        self.assertTrue(self.other.finish(send, DUE + 1, "accepted", "1234"))
        self.edit("rename", renamed, now=DUE + 60, title="Đã thay tiêu đề")
        self.assertIsNone(self.take(at=DUE + 61))
        self.assertEqual(self.s.by_reply("1234")["title"], "Đã thay tiêu đề")
        self.assertIsNone(self.s.by_reply("5678"))

    def test_busy_freezes_message_and_request_across_restart(self):
        task = self.create(private=False)
        one = self.take()
        self.assertTrue(self.s.finish(one, DUE + 1, "busy"))
        self.edit("rename", task, now=DUE + 2, title="Đổi khi đang bận")
        self.assertIsNone(self.take(at=DUE + 3))
        retry = self.take(at=DUE + 20, begin=False)
        self.assertEqual((one.anchor, one.body), (retry.anchor, retry.body))
        self.assertFalse(self.other.begin_send(retry, DUE + 21, ZALO, "d"*64))
        self.assertIsNone(self.take(at=DUE + 40))
        self.assertEqual(self.s.status(DUE + 40)["blocked"], 1)

    def test_mutated_content_is_refused_and_late_preflight_expires(self):
        self.create()
        first = self.take(at=DUE + 598, begin=False)
        self.assertFalse(self.s.begin_send(replace(first, body="different"), DUE + 599, ZALO, REQUEST))
        self.assertFalse(self.s.begin_send(first, DUE + 600, ZALO, REQUEST))
        self.assertEqual(self.s.attention()[0]["state"], "expired")

    def test_moved_after_submission_retains_receipt_without_stale_reply(self):
        task = self.create()
        claim = self.take()
        self.edit("move", task, now=DUE + 1, due_at=DUE + 400)
        self.assertTrue(self.s.finish(claim, DUE + 3, "accepted", "9"))
        self.assertIsNone(self.s.by_reply("9"))
        self.assertIsNone(self.take(at=DUE + 50))
        self.assertNotEqual(self.take(at=DUE + 400).anchor, claim.anchor)

    def test_ambiguous_result_is_visible_in_the_other_session_and_never_resent(self):
        self.create(policy="fallback")
        claim = self.take()
        self.assertTrue(self.s.finish(claim, DUE + 5, "unknown"))
        self.assertFalse(self.s.finish(claim, DUE + 6, "unavailable"))
        self.assertIsNone(self.take(at=DUE + 30))
        self.assertIsNone(self.take("push", DUE + 30))
        self.assertEqual(self.other.status(DUE + 31)["unknown"], 1)
        self.assertEqual(self.other.attention()[0]["state"], "unknown")
        self.assertNotIn("title", self.other.attention()[0])

    def test_proven_late_receipt_can_only_close_the_exact_timed_out_send(self):
        self.create()
        original = self.take()
        self.s.pulse("zalo", DUE+121, enabled=True)
        self.assertEqual(self.s.status(DUE+121)["unknown"], 1)
        self.assertFalse(self.s.finish(original, DUE+122, "unavailable"))
        self.assertFalse(self.s.finish(replace(original, token="bad"), DUE+123, "accepted", "987"))
        self.assertTrue(self.s.finish(original, DUE+124, "accepted", "987"))
        self.assertIsNotNone(self.s.by_reply("987"))
        self.assertEqual(self.s.status(DUE+125)["unknown"], 0)
        self.assertIsNone(self.take(at=DUE+126))

    def test_statement_syntax_cannot_become_last_line_after_rename(self):
        task = self.create(private=False)
        title = "Mã đợt FAKE-TEST"
        self.edit("rename", task, title=title)
        line = self.take().body.splitlines()
        self.assertIn(title, line[0])
        self.assertNotIn(title, line[-1])
        self.assertIn(task["code"], line[-1])

    def test_both_has_one_slot_per_channel_only(self):
        self.create(policy="both", private=False)
        first = self.take()
        second = self.take("push")
        self.assertNotIn("Hẹn riêng", second.body)
        self.assertEqual(first.occurrence_id, second.occurrence_id)
        self.assertTrue(self.s.finish(second, DUE + 1, "relay_accepted"))
        self.assertTrue(self.s.finish(first, DUE + 1, "accepted", "82"))
        self.assertIsNone(self.take(at=DUE + 2))
        self.assertIsNone(self.take("push", DUE + 2))

    def test_positive_non_submission_releases_one_fallback(self):
        self.create(policy="fallback")
        self.assertIsNone(self.take("push"))
        claim = self.take()
        self.s.finish(claim, DUE + 1, "unavailable")
        fallback = self.take("push", DUE + 2)
        self.assertTrue(self.s.finish(fallback, DUE + 4, "relay_accepted"))
        for channel in ("push", "zalo"):
            self.assertIsNone(self.take(channel, DUE + 31))

    def test_disabled_fallback_does_not_consume_the_original(self):
        self.create(policy="fallback")
        claim = self.take()
        self.s.finish(claim, DUE + 1, "unavailable")
        self.assertEqual(self.take(at=DUE + 30).id, claim.id)

    def test_skipping_once_and_snoozing_does_not_move_the_series(self):
        task = self.create(rule={"kind": "weekly", "weekdays": [1]})
        next_week = self.edit("skip", task)
        self.assertEqual(next_week["due_at"], DUE+7*DAY)
        self.assertIsNone(self.take())
        delayed = self.edit("snooze", next_week, now=DUE+7*DAY, minutes=15)
        self.assertEqual(delayed["due_at"], DUE+7*DAY+900)
        following = self.edit("done", delayed, now=DUE+7*DAY+910)
        self.assertEqual(following["due_at"], DUE+14*DAY)
        self.assertEqual(self.edit("cancel", following, now=DUE+7*DAY+911)["status"], "cancelled")
        self.assertIsNone(self.take(at=DUE+14*DAY))

    def test_late_pulse_fast_forwards_skipping_quiet_and_excluded_periods(self):
        self.create(rule={"kind": "daily", "exclude": ["2027-01-04"]})
        self.assertIsNone(self.take(at=DUE + DAY*7))
        self.assertIsNotNone(self.take(at=DUE + DAY*8))
        self.assertIsNone(self.take(at=DUE + DAY*8))

    def test_late_recurrence_expires_in_the_same_pulse(self):
        obj = self.create(rule={"kind": "daily"})
        self.s.pulse("zalo", DUE + 8 * DAY + 600, enabled=True)
        self.assertEqual([r["state"] for r in self.s.attention() if r["code"] == obj["code"]],
                         ["expired", "expired"])
        self.assertEqual(self.s.status(DUE + 8 * DAY + 600)["expired"], 2)

    def test_pause_resume_reschedule_whole_series(self):
        current_task = self.create(rule={"kind": "daily"})
        stopped = self.edit("pause", current_task)
        self.assertIsNone(self.take(at=DUE + 3*DAY))
        resumed = self.edit("resume", stopped, now=DUE + 3*DAY + 1)
        self.assertEqual(resumed["due_at"], DUE + 4*DAY)
        new = self.edit("reschedule", resumed, now=DUE + 3*DAY + 30,
                        due_at=DUE+6*DAY, rule={"kind": "weekly", "weekdays": [7]})
        self.assertEqual(new["rule"]["kind"], "weekly")
        self.assertIsNone(self.take(at=DUE + 4*DAY))
        self.assertIsNotNone(self.take(at=DUE + 6*DAY))

    def test_quiet_hours_and_private_preview(self):
        self.create("quiet", quiet="22:00-08:30")
        self.create("urgent", quiet="22:00-08:30", urgent=True)
        claim = self.take()
        self.assertNotIn("Hẹn riêng", claim.body)
        self.assertIsNone(self.take())
        self.assertEqual(self.s.status(DUE)["quiet"], 1)

    def test_quiet_hours_are_rechecked_at_actual_handoff(self):
        self.create(quiet="08:01-11:00")
        claim = self.take(at=DUE+58, begin=False)
        self.assertFalse(self.s.begin_send(claim, DUE+61, ZALO, REQUEST))
        self.assertEqual(self.s.status(DUE+61)["quiet"], 1)

    def test_input_validation_and_failed_edit_are_atomic(self):
        for fields in ({"title": "\x00"}, {"title": "x"*181}, {"due_at": NOW},
                       {"policy": "other"}, {"quiet": "midnight"}, {"rule": {"kind": "yearly"}},
                       {"recipient": "anything"}):
            with self.assertRaises(ValueError):
                self.create(**fields)
        task = self.create(rule={"kind": "daily"})
        with self.assertRaisesRegex(StoreError, "overlaps_next"):
            self.edit("move", task, due_at=DUE+2*DAY)
        self.assertEqual(self.other.get(task["code"]), task)
        self.assertIsNotNone(self.take())

    def test_disabled_flag_expired_never_drains_and_heartbeat_goes_stale(self):
        for n in range(20):
            self.create("key"+str(n), due_at=DUE + n)
        self.s.pulse("zalo", DUE-1, enabled=False)
        self.s.pulse("zalo", DUE+22, enabled=True)
        self.assertIsNone(self.s.claim("zalo", DUE+22))
        self.assertEqual(self.s.status(DUE+22)["expired"], 20)
        self.assertTrue(self.s.status(DUE+110)["channels"]["zalo"]["alive"])
        self.assertFalse(self.s.status(DUE+115)["channels"]["zalo"]["alive"])

    def test_operator_can_find_only_the_selected_request_without_resending(self):
        from ops.inspect_receipts import inspect
        one = self.create(title="Giữ bí mật")
        self.create(key="other", title="Không cùng mã")
        claim = self.take()
        self.s.finish(claim, DUE + 1, "unknown")
        self.assertEqual(inspect(self.path), {"counts": {"unknown": 1, "waiting": 1}})
        summary = inspect(self.path, one["code"])
        self.assertEqual(summary["attempts"][0]["request_id"], REQUEST)
        self.assertEqual(len(summary["attempts"]), 1)
        self.assertNotIn("bí mật", json.dumps(summary, ensure_ascii=False))
        self.assertEqual(self.s.status(DUE + 2)["unknown"], 1)

    def test_restored_database_stays_disarmed_and_missing_file_is_an_error(self):
        self.create()
        self.s.pulse("zalo", DUE-22, enabled=True)
        backup = self.home.parent / "restored" / "plugin-data" / NAME
        backup.mkdir(mode=0o700, parents=True)
        with sqlite3.connect(self.s.path) as a, sqlite3.connect(backup / DB_NAME) as b:
            a.backup(b)
        a.close()
        b.close()
        (backup / DB_NAME).chmod(0o600)
        home = backup.parents[1]
        config = home / "plugins" / NAME / "owner.json"
        config.parent.mkdir(parents=True)
        config.write_text(json.dumps(dict(profile="owner", version=1, zalo=ZALO, push=PUSH)), encoding="utf8")
        config.chmod(0o600)
        with patch("plugin.runtime.checked_home", return_value=home), \
                patch("plugin.runtime.PERMITS", home / "absent"):
            restored, active = current(home)
            self.assertFalse(active)
            restored.pulse("zalo", DUE, enabled=active)
            self.assertIsNone(restored.claim("zalo", DUE))
            (backup / DB_NAME).unlink()
            with self.assertRaises(FileNotFoundError):
                current(home)
            self.assertFalse((backup / DB_NAME).exists())
