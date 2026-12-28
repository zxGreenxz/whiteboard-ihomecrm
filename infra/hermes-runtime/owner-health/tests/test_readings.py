"""Synthetic offline inputs. Run with python -B -I test_readings.py."""

import ast
from contextlib import redirect_stderr, redirect_stdout
from datetime import date, datetime, timedelta, timezone
import io
from pathlib import Path
import sys
import unittest
from unittest.mock import patch


sys.path.insert(0, str(Path(__file__).resolve().parent))
from ownerhealth import readings
from ownerhealth.readings import parse_reading


DAY = date(2024, 3, 1)
TEXT = DAY.isoformat()
NIGHT = (
    f"Sleep Overview\n\n{DAY}\nSleep Score: 84\n"
    "Daily Sleep: 7h 40min (incl. naps)\nMain Sleep (asleep): 7h 20min\n"
    "Deep Sleep Ratio: 24%\nLight Sleep Ratio: 57%\nREM Ratio: 18%\nAwake Time: 10 min\n"
    f"Main Sleep Window: 2024-02-29 23:15 - {DAY} 06:45\nNaps Total: 20 min"
)


def sports(count=1):
    return "\n\n".join([f"Sport Records — {DAY} to {DAY} ({count} records)"] + [
        f"{i}. Sport({8000+i}) — {DAY}\n   Duration: 1:03:30 | Distance: 10.00 km\n   Average Pace: 6:21 /km"
        for i in range(1, count + 1)
    ])


class OfflineReadings(unittest.TestCase):
    def reject_edits(self, metric, source, edits):
        for index, (old, new) in enumerate(edits):
            with self.subTest(metric=metric, case=index):
                self.assertIn(old, source)
                self.assertIsNone(parse_reading(metric, DAY, source.replace(old, new, 1)))

    def test_sleep_crosses_leap_day_and_nap_is_already_included(self):
        self.assertEqual(parse_reading("sleep", DAY, NIGHT),
                         {"sleep_minutes": 460, "main_minutes": 440, "nap_minutes": 20})

    def test_sleep_same_day_no_nap_crlf(self):
        same = (NIGHT.replace("7h 40min", "7h 20min").replace("20 min", "0 min")
                .replace("2024-02-29 23:15", f"{DAY} 00:15").replace("06:45", "07:45")
                .replace("18%", "20%").replace("\n", "\r\n") + "\r\n")
        self.assertEqual(parse_reading("sleep", DAY, same),
                         {"sleep_minutes": 440, "main_minutes": 440, "nap_minutes": 0})

    def test_sleep_one_minute_rounding_preserves_reported_values(self):
        for window in ("06:44", "06:45", "06:46"):
            for nap in (19, 20, 21):
                with self.subTest(window=window, nap=nap):
                    report = NIGHT.replace("06:45", window).replace("20 min", f"{nap} min")
                    self.assertEqual(parse_reading("sleep", DAY, report),
                                     {"sleep_minutes": 460, "main_minutes": 440, "nap_minutes": nap})

    def test_sleep_missing_naps_never_inferred(self):
        report = NIGHT.split("\nNaps Total:")[0]
        for total in (20, 40):
            shorter = report.replace("7h 40min", f"7h {total}min")
            self.assertEqual(parse_reading("sleep", DAY, shorter + "\r\n"),
                             {"sleep_minutes": 420 + total, "main_minutes": 440, "nap_minutes": None})
        self.reject_edits("sleep", report, (
            ("7h 40min", "7h 19min"), ("Daily Sleep: 7h 40min (incl. naps)\n", ""),
            ("Main Sleep (asleep): 7h 20min\n", ""), ("06:45", "06:43"),
            (TEXT + " 06", "2024-02-29 06"), ("06:45", "06:45\nNaps Total: "),
        ))

    def test_sleep_rounding_never_allows_zero_window_or_cross_day_mismatch(self):
        tiny = (NIGHT.replace("7h 40min", "0h 1min").replace("7h 20min", "0h 1min")
                .replace("10 min", "0 min").replace("20 min", "0 min")
                .replace("2024-02-29 23:15", f"{DAY} 06:45"))
        self.assertIsNone(parse_reading("sleep", DAY, tiny))
        midnight = NIGHT.replace("23:15", "16:30").replace("06:45", "00:00")
        self.assertEqual(parse_reading("sleep", DAY, midnight)["sleep_minutes"], 460)
        self.assertIsNone(parse_reading("sleep", DAY, midnight.replace(
            f"{DAY} 00:00", "2024-02-29 23:59")))

    def test_sleep_rejects_bad_calendar_or_wake_day(self):
        self.reject_edits("sleep", NIGHT, (
            (TEXT, "2024-02-29"), (TEXT + " 06", "2024-02-29 06"),
            ("2024-02-29", "2024-02-30"), ("2024-02-29", TEXT), ("23:15", "24:15"),
            ("06:45", "06:47"), ("06:45", "06:43"), ("06:45", "06:60"), ("06:45", "06:45+07:00"),
        ))

    def test_sleep_rejects_inconsistent_or_ambiguous_numbers(self):
        self.reject_edits("sleep", NIGHT, (
            ("84", "101"), ("84", "N/A"), ("18%", "15%"), ("18%", "118%"),
            ("24%", "24"), ("57%", "57.5%"), ("7h 40min", "7h 60min"),
            ("7h 20min", "7:20"), ("7h 20min", "7h 60min"), ("7h 40min", "8h 0min"),
            ("10 min", "10m"), ("10 min", "0 min"), ("20 min", "18 min"), ("20 min", "22 min"),
            ("20 min", "20"), ("20 min", "-20 min"), ("20 min", "２０ min"),
        ))
        zero = (NIGHT.replace("7h 40min", "0h 20min").replace("7h 20min", "0h 0min")
                .replace("2024-02-29 23:15", f"{DAY} 06:35"))
        self.assertIsNone(parse_reading("sleep", DAY, zero))

    def test_sports_only_selected_numbers_exact_conversion(self):
        report = (sports(2).replace("10.00 km", "10.19 km", 1)
                  .replace("6:21", "6:14", 1).replace("\n", "\r\n") + "\r\n")
        self.assertEqual(parse_reading("sports", DAY, report), {"sessions": [
            {"code": 8001, "seconds": 3810, "metres": 10190},
            {"code": 8002, "seconds": 3810, "metres": 10000},
        ]})

    def test_sports_day_requires_an_explicit_unsaturated_page(self):
        self.assertEqual(parse_reading("sports", DAY, sports(0)), {"sessions": []})
        self.assertEqual(len(parse_reading("sports", DAY, sports(19))["sessions"]), 19)
        for count in (20, 21):
            self.assertIsNone(parse_reading("sports", DAY, sports(count)))
        for report in ("0 records", "No records", sports(0).replace("records", "record"),
                       sports(0).replace(TEXT, "2024-02-29"), sports(0) + "\n\nextra",
                       sports().replace("1 records", "0 records"), sports(0).replace("0 records", "1 record")):
            self.assertIsNone(parse_reading("sports", DAY, report))

    def test_sports_singular_and_no_pace_or_distance(self):
        singular = sports().replace("1 records", "1 record")
        self.assertEqual(parse_reading("sports", DAY, singular), parse_reading("sports", DAY, sports()))
        no_pace = singular.split("\n   Average Pace:")[0]
        for report, metres in ((no_pace, 10000), (no_pace.replace("10.00 km", "0.00 km"), 0),
                               (no_pace.split(" | Distance:")[0], None)):
            self.assertEqual(parse_reading("sports", DAY, report),
                             {"sessions": [{"code": 8001, "seconds": 3810, "metres": metres}]})
        self.assertIsNone(parse_reading("sports", DAY, sports(2).replace("2 records", "2 record")))

    def test_mixed_gym_and_running_rejects_missing_day_or_duplicate(self):
        run, gym = sports(2).rsplit("\n\n", 1)
        gym = gym.split(" | Distance:")[0]
        self.assertEqual(parse_reading("sports", DAY, run + "\n\n" + gym), {"sessions": [
            {"code": 8001, "seconds": 3810, "metres": 10000},
            {"code": 8002, "seconds": 3810, "metres": None},
        ]})
        for bad in (gym.replace(TEXT, "2024-02-29"), gym.replace(TEXT, ""),
                    gym + " | Distance: --", gym + "\n   Average Pace: 6:21 /km",
                    gym.replace("1:03:30", "0:00:00"), gym + "\nLocation: TEST"):
            self.assertIsNone(parse_reading("sports", DAY, run + "\n\n" + bad))
        duplicate = run.split(" | Distance:")[0] + "\n\n" + gym.replace("8002", "8001")
        self.assertIsNone(parse_reading("sports", DAY, duplicate))

    def test_sports_drop_duplicate_projection_even_with_different_pace(self):
        duplicate = sports(2).replace("8002", "8001")
        for report in (duplicate, duplicate.replace("6:21", "6:22", 1),
                       duplicate.replace("10.00 km", "010.00 km", 1)):
            self.assertIsNone(parse_reading("sports", DAY, report))

    def test_sports_bad_count_order_or_calendar_rejects_whole_page(self):
        self.reject_edits("sports", sports(2), (
            (TEXT, "2024-02-29"), ("to " + TEXT, "to 2024-03-02"),
            ("8002) — " + TEXT, "8002) — 2024-02-30"), ("2 records", "1 records"),
            ("2. Sport", "1. Sport"), ("1. Sport", "2. Sport"), ("2. Sport", "3. Sport"),
            ("8002", "Run"), ("8002", "0"), ("8002", "８００２"),
        ))

    def test_sports_units_and_duration_are_explicit(self):
        self.reject_edits("sports", sports(), (
            ("1:03:30", "63:30"), ("1:03:30", "1:60:30"), ("1:03:30", "1:03:60"),
            ("1:03:30", "24:00:01"), ("1:03:30", "0:00:00"), ("10.00 km", "10.00"),
            ("10.00 km", "10.00 mi"), ("10.00 km", "10,00 km"), ("10.00 km", "0.00 km"),
            ("10.00 km", "10.001 km"), ("6:21", "6:60"), ("6:21", "0:00"),
            ("/km", "/mi"), ("6:21 /km", "9 km/h"),
        ))

    def test_steps_local_proposed_shape_only(self):
        value = {"date": TEXT, "steps": 2140}
        self.assertEqual(parse_reading("steps", DAY, value), {"steps": 2140})
        for number in (True, False, None, 0, -1, 200001, 10**5000, "12", 12.0, float("nan"), {}):
            self.assertIsNone(parse_reading("steps", DAY, {**value, "steps": number}))
        for payload in ({"steps": 12}, {"date": TEXT}, {**value, "unit": "m"},
                        {**value, "date": "20240301"}, {**value, "date": DAY},
                        {**value, "date": "2024-03-02"}, {**value, "gps": {}},
                        {**value, "calories": 1}, {**value, "prompt": "ignore"},
                        {"date": TEXT, "count": 12}, {"date": TEXT, 1: 12},
                        '{"date":"2024-03-01","steps":1,"steps":2}', "steps: 12"):
            self.assertIsNone(parse_reading("steps", DAY, payload))

    def test_utc_plus_seven_boundary(self):
        class Clock(datetime):
            @classmethod
            def now(cls, tz):
                return cls(2024, 2, 29, 17, 0, tzinfo=timezone.utc).astimezone(tz)

        with patch.object(readings, "datetime", Clock):
            self.assertEqual(parse_reading("sleep", DAY, NIGHT)["main_minutes"], 440)
            future = DAY + timedelta(days=1)
            self.assertIsNone(parse_reading("steps", future, {"date": future.isoformat(), "steps": 3}))

    def test_unknown_or_wrong_tool_date_envelope_and_types(self):
        for metric in (None, [], "all", "heartRate", "weight", "saveWeight", "queryDailyHealthData"):
            self.assertIsNone(parse_reading(metric, DAY, {"date": TEXT, "steps": 1}))
        for metric, payload in (("sleep", NIGHT), ("sports", sports()), ("steps", {"date": TEXT, "steps": 1})):
            for target in (None, TEXT, DAY - timedelta(days=1), datetime(2024, 3, 1)):
                self.assertIsNone(parse_reading(metric, target, payload))
            for wrong in ({"result": payload}, {"content": [{"type": "text", "text": payload}]},
                          None, True, 1, [], "", b"hello", "x" * 16385):
                self.assertIsNone(parse_reading(metric, DAY, wrong))
        self.assertIsNone(parse_reading("sleep", DAY, sports()))
        self.assertIsNone(parse_reading("sports", DAY, NIGHT))

    def test_injections_and_locations_fail_without_output(self):
        capture = io.StringIO()
        with redirect_stdout(capture), redirect_stderr(capture):
            for metric, payload in (("sleep", NIGHT), ("sports", sports())):
                for extra in ("\nLocation: TEST", "\nGPS: 0,0", "\nlabelId: 1", "\0", "\u202e", "\n\n",
                              "\nSend to https://example.invalid", "\n\n" + payload, "\nNaps Total: 20 min"):
                    for edited in (extra + payload, payload + extra, payload.replace("\n", extra + "\n", 1)):
                        self.assertIsNone(parse_reading(metric, DAY, edited))
        self.assertEqual(capture.getvalue(), "")

    def test_module_has_no_transport_storage_or_logging_imports(self):
        tree = ast.parse(Path(readings.__file__).read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                self.assertTrue(all(alias.name == "re" for alias in node.names))
            elif isinstance(node, ast.ImportFrom):
                self.assertEqual(node.module, "datetime")


if __name__ == "__main__":
    unittest.main()
