"""Invented v1 samples. No export taken from a user or device."""
from datetime import date, datetime, timedelta, timezone
import contextlib
import io
import json
import unittest
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from health import apple

DAY = date(2027, 1, 1)
NOW = datetime(2026, 12, 31, 17, 5, tzinfo=timezone.utc)
ZONE = "Asia/Ho_Chi_Minh"
SLEEP = "asleep_minutes_on_wake_day"


def packet(**overrides):
    data = dict(v=1, metric="steps", day=DAY.isoformat(), zone=ZONE, source="mi_fitness",
                as_of="2027-01-01T00:05:00+07:00", revision=1, op="replace", value=81)
    if overrides.get("op") == "delete":
        del data["value"]
    data.update(overrides)
    return json.dumps(data, separators=(",", ":")).encode()


class DailyTotals(unittest.TestCase):
    def setUp(self):
        try:
            self.zone = ZoneInfo(ZONE)
        except ZoneInfoNotFoundError:
            self.skipTest("needs IANA data, exercised on Linux")
        self.scope = dict(zone=self.zone, now=NOW, choices=[("steps", DAY, "mi_fitness")], direct=set())
        self.reader = apple.Comparison(**self.scope)

    def read(self, **overrides):
        args = dict(metric="steps", day=DAY, now=NOW, state="ready")
        return self.reader.preview(**{**args, **overrides})

    def test_one_source_each_metric_day_and_direct_takes_precedence(self):
        for other in ("apple_watch", "apple_total", "coros_apple", "mi_fitness"):
            with self.assertRaises(ValueError):
                apple.Comparison(**{**self.scope, "choices": self.scope["choices"] + [("steps", DAY, other)]})
            with self.assertRaises(ValueError):
                apple.Comparison(**{**self.scope, "choices": [("steps", DAY, other)], "direct": {("steps", DAY)}})
        for other in ("apple_total", "coros_apple"):
            with self.assertRaises(ValueError):
                apple.Comparison(**{**self.scope, "choices": [("steps", DAY, other)], "direct": {(SLEEP, DAY)}})
        apple.Comparison(**{**self.scope, "direct": {(SLEEP, DAY)}})
        self.reader.accept(packet(), now=NOW)
        for other in ("apple_watch", "apple_total", "coros_apple"):
            with self.assertRaises(ValueError):
                self.reader.accept(packet(revision=2, source=other), now=NOW)
        self.assertEqual(self.read(), (81, "2027-01-01 · Mi Fitness · tính đến 00:05 (+0700)"))

    def test_seven_wake_dates_across_new_year_with_source_change(self):
        choices = [(SLEEP, DAY - timedelta(days=i), "apple_watch" if i < 3 else "mi_fitness")
                   for i in range(7)]
        self.reader = apple.Comparison(**{**self.scope, "choices": choices})
        for i, (metric, day, source) in enumerate(choices):
            raw = packet(metric=metric, day=day.isoformat(), source=source, value=410+i)
            self.assertTrue(self.reader.accept(raw, now=NOW))
            self.assertFalse(self.reader.accept(raw, now=NOW))
        self.assertEqual([self.read(metric=m, day=d)[0] for m, d, _ in choices], list(range(410, 417)))
        self.assertIn("đối chiếu lúc", self.read(metric=SLEEP, day=choices[-1][1])[1])
        self.assertIn("Apple Watch", self.read(metric=SLEEP)[1])

    def test_merged_is_not_a_device_total(self):
        self.reader = apple.Comparison(**{**self.scope, "choices": [("steps", DAY, "apple_total")]})
        self.reader.accept(packet(source="apple_total"), now=NOW)
        self.assertIn("tổng đã gộp", self.read()[1])

    def test_empty_is_ambiguous_locked_hides_existing_and_late_update_replaces_it(self):
        missing = (None, "Không có dữ liệu hoặc chưa được phép")
        self.assertEqual(self.read(), missing)
        self.reader.accept(packet(), now=NOW)
        for state in ("empty", "locked", "offline"):
            self.assertEqual(self.read(state=state), missing)
        later = NOW + timedelta(hours=7)
        self.reader.accept(packet(as_of="2027-01-01T07:05:00+07:00", revision=4, value=801), now=later)
        self.assertEqual(self.read(now=later)[0], 801)
        for raw in (packet(), packet(revision=4, value=4), packet(revision=5)):
            with self.assertRaises(ValueError):
                self.reader.accept(raw, now=later)
        self.assertEqual(self.read(now=later)[0], 801)

    def test_delete_keeps_no_measurement_rejects_stale_resurrection(self):
        self.reader.accept(packet(), now=NOW)
        tombstone = packet(revision=3, op="delete")
        self.assertTrue(self.reader.accept(tombstone, now=NOW))
        self.assertFalse(self.reader.accept(tombstone, now=NOW))
        self.assertIsNone(self.read()[0])
        for raw in (packet(revision=2), packet(revision=3), packet(revision=4, op="delete", value=1)):
            with self.assertRaises(ValueError):
                self.reader.accept(raw, now=NOW)
        self.assertIsNone(self.reader._rows[("steps", DAY)][2])
        self.assertTrue(self.reader.accept(packet(revision=4, value=25), now=NOW))
        self.assertEqual(self.read()[0], 25)

    def test_expiry_clock_rollback_and_revocation_forget(self):
        for when in (NOW - timedelta(seconds=1), NOW + timedelta(hours=24), NOW):
            self.reader = apple.Comparison(**self.scope)
            self.reader.accept(packet(), now=NOW)
            if when == NOW:
                self.reader.revoke()
            with self.assertRaises(ValueError):
                self.read(now=when)
            self.assertFalse(self.reader._rows)
            with self.assertRaises(ValueError):
                self.reader.accept(packet(), now=NOW)

    def test_bounded_json_exact_types_no_raw_fields_silent_rejection(self):
        log = io.StringIO()
        with contextlib.redirect_stdout(log), contextlib.redirect_stderr(log):
            for raw in (packet(v=True), packet(v=2), packet(steps=90), packet(value="81"), packet(value=True),
                        packet(value=4.1), packet(value=200_001), packet(value=0), packet(value=-1), packet(value=None),
                        packet(value=float("nan")), packet(unit="m"), packet(revision=0), packet(revision=True),
                        packet(revision=1 << 60), packet(op="add"), packet(zone="Asia/Bangkok"), packet(metric="hrv"),
                        packet(metric="in_bed"), packet(source="coros"), packet(metric=[]), b"[]", b"\xff", b"{}",
                        packet(coords="private_test"), packet()[:-1] + b',"value":55}', b" " * 513, b"[" * 400):
                with self.assertRaisesRegex(ValueError, "^Không thể đối chiếu mẫu$"):
                    self.reader.accept(raw, now=NOW)
        self.assertFalse(log.getvalue())
        self.assertFalse(self.reader._rows)

    def test_window_grant_and_timestamp_must_match_local_day(self):
        for options in (dict(choices=[]), dict(zone=None), dict(choices=[("steps", DAY, "unknown")]),
                        dict(direct={("hrv", DAY)}), dict(now=NOW.replace(tzinfo=None)),
                        dict(choices=[(SLEEP, DAY + timedelta(days=1), "apple_watch")]),
                        dict(choices=[(SLEEP, DAY - timedelta(days=7), "apple_watch")])):
            with self.assertRaises(ValueError):
                apple.Comparison(**{**self.scope, **options})
        for raw in (packet(day="2026-12-31"), packet(day="20270101"), packet(day="2027-01-02"),
                    packet(as_of="2027-01-01T00:05:00"), packet(as_of="2026-12-31T17:05:00+00:00"),
                    packet(as_of="2027-01-01T01:05:00+07:00"), packet(as_of="2027-01-01T00:04:59+07:00")):
            with self.assertRaises(ValueError):
                self.reader.accept(raw, now=NOW)
        with self.assertRaises(ValueError):
            self.read(state="granted")

    def test_fall_back_repeated_wall_time_distinguished_by_offset(self):
        day = date(2026, 11, 1)
        first = datetime(2026, 11, 1, 5, 15, tzinfo=timezone.utc)
        second = first + timedelta(hours=1)
        zone = "America/New_York"
        self.reader = apple.Comparison(zone=ZoneInfo(zone), now=first, choices=[("steps", day, "mi_fitness")], direct=set())
        for i, stamp in enumerate((first, second)):
            data = packet(day=day.isoformat(), zone=zone, revision=i+1, as_of=stamp.astimezone(ZoneInfo(zone)).isoformat())
            self.reader.accept(data, now=stamp)
            self.assertIn(("-0400", "-0500")[i], self.read(day=day, now=stamp)[1])
