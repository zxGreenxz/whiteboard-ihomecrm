import unittest
import unicodedata
from bisect import bisect_right
from datetime import datetime, timedelta

from plugin.times import in_quiet, next_due, normalize_rule, parse_due, previous_due, show


def vn(stamp):
    return int(datetime.fromisoformat(stamp + "+07:00").timestamp())


class VietnameseTimeTests(unittest.TestCase):
    now = vn("2026-12-28 11:57:03")  # Monday

    def test_one_complete_time_phrase(self):
        for phrase, expected in [
            ("  MAI   8 giờ SÁNG  ", "2026-12-29 08:00"),
            ("9 giờ tối mai", "2026-12-29 21:00"),
            ("lúc 9 giờ tối ngày mai", "2026-12-29 21:00"),
            ("sáng mai lúc 8 giờ", "2026-12-29 08:00"),
            ("2 giờ 05 phút chiều hôm nay", "2026-12-28 14:05"),
            ("12 giờ trưa", "2026-12-28 12:00"),
            ("ngày mai 0 giờ", "2026-12-29 00:00"),
            ("thứ Hai tuần sau 08:00", "2027-01-04 08:00"),
            ("08:00 thứ 2 tuần sau", "2027-01-04 08:00"),
            ("Chủ Nhật tuần này lúc 18h30", "2027-01-03 18:30"),
            ("ngày 2 tháng 1 năm 2027 07:00", "2027-01-02 07:00"),
            ("23:55 ngày 31/12/2026", "2026-12-31 23:55"),
            ("1/1/2027 lúc 07:15", "2027-01-01 07:15"),
            ("sau 2 giờ", "2026-12-28 13:57:03"),
            ("15 phút nữa", "2026-12-28 12:12:03"),
            ("2 tiếng nữa", "2026-12-28 13:57:03"),
            ("lúc 19h tối nay", "2026-12-28 19:00"),
            ("chiều mai 16 giờ", "2026-12-29 16:00"),
            ("tối mai 20:05", "2026-12-29 20:05"),
            ("sau 1 ngày", "2026-12-29 11:57:03"),
        ]:
            with self.subTest(phrase=phrase):
                self.assertEqual(parse_due(unicodedata.normalize("NFD", phrase), self.now), vn(expected))

    def test_iso_instants_and_absolute_readback(self):
        at = vn("2027-01-01 00:08")
        for text in ("2027-01-01 00:08", "2027-01-01T00:08:00+07:00", "2026-12-31T17:08Z"):
            self.assertEqual(parse_due(text, self.now), at)
        self.assertEqual(show(at), "Thứ Sáu, 01/01/2027 00:08 (giờ Việt Nam)")
        self.assertEqual(show(at + 3), "Thứ Sáu, 01/01/2027 00:08:03 (giờ Việt Nam)")
        self.assertEqual(show(0), "Thứ Năm, 01/01/1970 07:00 (giờ Việt Nam)")

    def test_only_future_never_roll_forward(self):
        for text in ("11:56", "sáng nay 8 giờ", "thứ Hai tuần này 08:00",
                     "2026-12-28T11:57:03+07:00", "28/12/2026 11:57", "2026-12-28T04:57:03Z"):
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, "^due_not_future$"):
                parse_due(text, self.now)

    def test_incomplete_multiple_conflicting_and_invalid_times(self):
        for text in (
            "", "Đầu tuần nhắc anh", "sáng mai", "8 giờ", "8h mai", "12 giờ tối", "mai 8 giờ",
            "mai 15 giờ sáng", "9 giờ sáng tối mai", "sáng mai 8 giờ tối", "mai 8 giờ sáng 9 giờ tối",
            "08:00 hay 09:00", "08:00 09:00", "mai 08:00 ngày kia", "mai 8 giờ sáng gọi anh",
            "0 phút nữa", "sau 2 giờ nữa", "15 phút nữa 13h", "tối mai 16h", "chiều mai 19:00",
            "sau 10 phút lúc 09:00", "sau 0 phút", "sau -1 phút", "sau 10 phút\n20:00",
            "29/2/2100 08:00", "31/04/2027 08:00", "2027-02-29T01:00:00Z", "2027-01-01T00:08+07:99",
            "24:00 mai", "mai 12:60", "mai 08:00:00", "01/01 08:00", "2027-01-01", "x" * 161, None, 100,
        ):
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, "^[a-z_]+$"):
                parse_due(text, self.now)

    def test_ten_minutes_across_midnight_and_leap_boundaries(self):
        for start, end in [
            ("2026-12-31", "2027-01-01"), ("2027-04-30", "2027-05-01"),
            ("2028-02-28", "2028-02-29"), ("2028-02-29", "2028-03-01"), ("2100-02-28", "2100-03-01"),
        ]:
            self.assertEqual(parse_due("Sau 10 phút", vn(start + " 23:58")), vn(end + " 00:08"))

    def test_quiet_period_is_local_and_end_exclusive(self):
        for clock, expected in (
            ("21:59:59", False), ("22:00", True), ("23:59:59", True),
            ("00:00", True), ("06:29:59", True), ("06:30", False),
        ):
            self.assertIs(in_quiet(vn("2026-12-30 " + clock), "22:00-06:30"), expected)
        self.assertTrue(in_quiet(self.now, "11:57-12:05"))
        self.assertFalse(in_quiet(self.now, "11:00-11:57"))
        self.assertFalse(in_quiet(self.now, ""))
        for quiet in ("06:30-06:30", "23:60-06:00", "24:00-06:00", "8:00-19:00", "09:00-10:00 ", None):
            with self.subTest(quiet=quiet), self.assertRaisesRegex(ValueError, "^invalid_quiet$"):
                in_quiet(self.now, quiet)


class RecurrenceTests(unittest.TestCase):
    monday = vn("2026-12-28 08:00")

    def test_single_and_exact_boundaries(self):
        anchor = 1_000_000
        self.assertEqual(normalize_rule(None, anchor), {})
        self.assertIsNone(previous_due(anchor, {}, anchor - 1))
        self.assertEqual(next_due(anchor, {}, anchor - 1), anchor)
        self.assertEqual(previous_due(anchor, {}, anchor), anchor)
        self.assertIsNone(next_due(anchor, {}, anchor))
        self.assertEqual(previous_due(anchor, {}, anchor + 30), anchor)
        daily = {"kind": "daily"}
        self.assertEqual(next_due(anchor, daily, anchor), anchor + 86400)
        self.assertEqual(previous_due(anchor, daily, anchor + 86399), anchor)
        self.assertEqual(previous_due(anchor, daily, anchor + 86400), anchor + 86400)

    def test_workdays_explicit_exceptions_no_implicit_holiday_calendar(self):
        thursday = vn("2026-12-31 08:00")
        workdays = {"kind": "workdays", "exclude": []}
        self.assertEqual(next_due(thursday, workdays, thursday), vn("2027-01-01 08:00"))
        workdays["exclude"] = ["2027-01-01", "2027-01-04"]
        self.assertEqual(next_due(thursday, workdays, thursday), vn("2027-01-05 08:00"))
        self.assertEqual(previous_due(thursday, workdays, vn("2027-01-05 07:59:59")), thursday)
        with self.assertRaisesRegex(ValueError, "^invalid_anchor$"):
            normalize_rule(workdays, vn("2027-01-03 08:00"))

    def test_skip_one_monday_does_not_change_the_series(self):
        rule = {"kind": "weekly", "weekdays": [1], "exclude": ["2027-01-04"], "until": "2027-01-11"}
        last = vn("2027-01-11 08:00")
        self.assertEqual(next_due(self.monday, rule, self.monday), last)
        self.assertEqual(previous_due(self.monday, rule, last - 1), self.monday)
        self.assertEqual(previous_due(self.monday, rule, vn("2080-01-01 00:00")), last)
        self.assertIsNone(next_due(self.monday, rule, last))

    def test_february_and_march_keep_original_month_day(self):
        for year, length in ((2027, 28), (2028, 29), (2100, 28)):
            jan = vn(f"{year}-01-31 18:00")
            feb = vn(f"{year}-02-{length} 18:00")
            mar = vn(f"{year}-03-31 18:00")
            for policy, second in (("skip", mar), ("last", feb)):
                rule = {"kind": "monthly", "day": 31, "missing": policy}
                self.assertEqual(next_due(jan, rule, jan), second)
                self.assertEqual(previous_due(jan, rule, mar - 1), jan if policy == "skip" else feb)
                self.assertEqual(next_due(jan, rule, feb), mar)
                self.assertEqual(previous_due(jan, rule, mar), mar)
            self.assertEqual(next_due(feb, rule, feb), mar)

    def test_normalization_is_stable_and_does_not_share_lists(self):
        rule = {"kind": "weekly", "weekdays": [3, 1], "exclude": ["2027-01-04", "2026-12-30"]}
        normalized = normalize_rule(rule, self.monday)
        self.assertEqual(normalized, normalize_rule(normalized, self.monday))
        self.assertEqual(normalized["weekdays"], [1, 3])
        self.assertEqual(normalized["exclude"], ["2026-12-30", "2027-01-04"])
        rule["weekdays"].clear()
        rule["exclude"].clear()
        self.assertEqual(next_due(self.monday, normalized, self.monday), vn("2027-01-06 08:00"))

    def test_invalid_inputs_and_misaligned_anchors(self):
        for rule in (
            [], False, "", {"kind": []}, {"kind": "yearly"}, {"kind": "daily", "weekdays": [1]},
            {"kind": "workdays"}, {"kind": "daily", "exclude": None},
            {"kind": "daily", "exclude": ["2026-12-28"]}, {"kind": "daily", "exclude": ["20270201"]},
            {"kind": "daily", "until": "2026-12-27"}, {"kind": "daily", "until": "2027-02-29"},
            {"kind": "weekly", "weekdays": [7]}, {"kind": "weekly", "weekdays": []},
            {"kind": "weekly", "weekdays": [True]}, {"kind": "weekly", "weekdays": [1, 8]},
            {"kind": "monthly", "day": 31}, {"kind": "monthly", "day": 29},
            {"kind": "monthly", "day": 1}, {"kind": "monthly", "day": 28, "missing": "guess"},
            {"kind": "monthly", "day": False}, {"kind": "monthly", "day": 32, "missing": "last"},
        ):
            with self.subTest(rule=rule), self.assertRaisesRegex(ValueError, "^[a-z_]+$"):
                normalize_rule(rule, self.monday)
        for bad in (True, "0", None, 1.5, -1, 10**100):
            with self.subTest(at=bad), self.assertRaisesRegex(ValueError, "^invalid_epoch$"):
                show(bad)

    def test_long_gaps_skip_directly_to_current_period_and_stop(self):
        anchor = vn("2000-01-31 23:58")
        rule = {"kind": "monthly", "day": 31, "missing": "skip"}
        self.assertEqual(next_due(anchor, rule, vn("2099-12-31 23:59")), vn("2100-01-31 23:58"))
        self.assertEqual(previous_due(anchor, rule, vn("2100-04-30 23:59")), vn("2100-03-31 23:58"))
        self.assertEqual(previous_due(anchor, rule, 10**20), vn("9999-12-31 23:58"))
        self.assertIsNone(next_due(anchor, rule, vn("9999-12-31 23:58")))
        self.assertIsNone(previous_due(anchor, rule, anchor - 1))

    def test_both_directions_match_an_independent_calendar(self):
        # January 31, 2028 is a Monday. Check immediately before/on/after
        # every candidate across leap day, exclusions and a year boundary.
        start = datetime.fromisoformat("2028-01-31T08:45:13+07:00")
        anchor = int(start.timestamp())
        excluded = {"2028-02-29", "2028-03-31", "2028-04-01", "2028-12-31"}
        for fields, matches in [
            ({"kind": "daily"}, lambda d: True),
            ({"kind": "weekly", "weekdays": [1, 4, 7]}, lambda d: d.weekday() in (0, 3, 6)),
            ({"kind": "workdays"}, lambda d: d.weekday() < 5),
            ({"kind": "monthly", "day": 31, "missing": "skip"}, lambda d: d.day == 31),
            ({"kind": "monthly", "day": 31, "missing": "last"}, lambda d: (d + timedelta(days=1)).day == 1),
        ]:
            days = [start + timedelta(days=i) for i in range(370)]
            rule = dict(fields, until=days[-1].date().isoformat(), exclude=sorted(excluded))
            expected = [int(d.timestamp()) for d in days if matches(d) and d.date().isoformat() not in excluded]
            for d in days:
                for cutoff in (int(d.timestamp()) - 1, int(d.timestamp()), int(d.timestamp()) + 1):
                    i = bisect_right(expected, cutoff)
                    self.assertEqual(previous_due(anchor, rule, cutoff), expected[i - 1] if i else None)
                    self.assertEqual(next_due(anchor, rule, cutoff), expected[i] if i < len(expected) else None)
