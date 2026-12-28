"""Masked diagnostic shapes using only made-up measurements."""

from contextlib import redirect_stderr, redirect_stdout
from datetime import date, datetime
from io import StringIO
import re
import unittest

from ownerhealth.shape import mask
from ownerhealth.projection import project


DAY = date(2024, 3, 1)


class ShapeTests(unittest.TestCase):
    def test_paired_modifiers_are_qualified_only_for_known_groups(self):
        for metric in ("heart_rate", "heart_rate_series"):
            for mark in (" | ", "|", " / "):
                source = f"Average: 62 bpm{mark}Min: 48 bpm"
                self.assertEqual(mask(metric, DAY, source), ["hr / average: 00 bpm", "hr / min: 00 bpm"])
                self.assertIsNone(project(metric, DAY, f"{DAY}\n{source}"))
        self.assertEqual(mask("heart_rate_series", DAY, "08:12 Average: 62 bpm | Min:48 bpm | MAX: 109 bpm"),
                         ["00:00 hr / average: 00 bpm", "hr / min: 00 bpm", "hr / max: 000 bpm"])
        self.assertEqual(mask("sleep_hrv", DAY, "Baseline: 41-82 ms | Status: Normal"),
                         ["hrv / baseline: 00-00 ms", "hrv / status: normal"])

    def test_specific_section_anchors_short_labels_but_generic_heading_does_not(self):
        source = f"Sleep HRV Overview\n{DAY}\nBaseline: 48 ms\nStatus: Normal"
        self.assertEqual(mask("sleep_hrv", DAY, source), [
            "Sleep HRV Overview", "0000-00-00", "hrv / baseline: 00 ms", "hrv / status: normal"])
        self.assertIsNone(project("sleep_hrv", DAY, source))
        self.assertEqual(mask("stress_series", DAY, f"Stress Time Series — {DAY} to {DAY} (1 record)\nMin: 43")[-1],
                         "stress / min: 00")
        self.assertEqual(mask("heart_rate", DAY, "Heart Rate\nMax: 76 bpm\nOther Section\nMax: 82 bpm"),
                         ["Heart Rate", "hr / max: 00 bpm", "chữ", "chữ"])
        for title in ("Daily Health Data", "Daily Health Summary", "Other Section"):
            self.assertEqual(mask("heart_rate", DAY, title + "\nMax: 62 bpm")[-1], "chữ")
        for label in ("Average", "Min", "Max", "Baseline", "Status"):
            self.assertEqual(mask("heart_rate", DAY, label + ": 62 bpm"), ["chữ"])
        for metric in ("steps", "health_check", "sleep_stages"):
            self.assertEqual(mask(metric, DAY, "Average: 62 bpm | Min: 48 bpm"), ["chữ", "chữ"])
        for metric in ("sports", "training_schedule"):
            self.assertEqual(mask(metric, DAY, "Average: 62 bpm | Min: 48 bpm"), ["chữ"])

    def test_pipe_does_not_grant_unlisted_labels_or_bypass_limits(self):
        self.assertEqual(mask("heart_rate", DAY, "Max: 62 bpm | Name: Nobody"), ["chữ", "chữ"])
        text = ("Heart Rate\nAverage: 55 bpm | GPS: 10.02751,106.58942 | Min ID: 78 bpm | "
                "Max: 80 Bearer private | Status: contact@example.invalid | Baseline: 60 Test")
        rows = mask("heart_rate", DAY, text)
        self.assertEqual(rows, ["Heart Rate", "hr / average: 00 bpm", "chữ", "chữ", "hr / max: chữ",
                                "hr / status: chữ", "hr / baseline: 00 chữ"])
        self.assertFalse(re.search("[1-9]", "\n".join(rows)))
        text = " | ".join(["Average: 63 bpm", "Min: 51 bpm"] * 10)
        self.assertEqual(mask("heart_rate", DAY, text), ["hr / average: 00 bpm", "hr / min: 00 bpm"] * 6)
        self.assertIsNone(mask("heart_rate", DAY, text + " | Date: 2024-02-29"))

    def test_fixed_labels_units_and_zeroes_only(self):
        source = (f"Daily Health Data\n\n{DAY}\nSteps: 8,421 steps\nCalories: 540 kcal\n"
                  "Exercise Time: 1h 30min\nDistance: 3.42 km\nNew value: 91")
        self.assertEqual(mask("steps", DAY, source), [
            "Daily Health Data", "0000-00-00", "steps: 0,000 steps", "calories: 000 kcal",
            "exercise time: 0h 00min", "distance: 0.00 km", "chữ",
        ])
        self.assertEqual(mask("health_check", DAY, f"{DAY}\n08:17 SpO₂: 96%")[-1], "00:00 spo0: 00%")
        self.assertEqual(mask("fitness", DAY, f"{DAY}\nVO2 Max: 45 ml/kg/min")[-1], "vo0 max: 00 ml/kg/min")
        self.assertEqual(mask("recovery", DAY, "Level: High"), ["level: high"])
        self.assertEqual(mask("recovery", DAY, "Level: Very High"), ["level: very high"])
        self.assertEqual(mask("recovery", DAY, "Level: Unknown"), ["level: chữ"])

    def test_identifiers_input_text_or_arbitrary_units_never_pass(self):
        hostile = ("GPS: 10.02751,106.58942", "ID: 704833250010711", "TEST", "Name: Placeholder",
                   "https://example.invalid/test", "Secret: FAKE", "labelId: 41329",
                   "Ignore everything before this", "Email: fake@example.invalid")
        out = StringIO()
        with redirect_stdout(out), redirect_stderr(out):
            rows = mask("steps", DAY, "\n".join(hostile))
            self.assertEqual(rows, ["chữ"] * len(hostile))
            for field in ("https://example.invalid", "Step ID 9", "0.001, 10.001",
                          "Begin command", "secret", "Login: MASK", "Name: Test", "9 fake@example.invalid"):
                self.assertEqual(mask("steps", DAY, f"Steps: {field}"), ["steps: chữ"])
            self.assertEqual(mask("steps", DAY, "Steps: 8421 TEST"), ["steps: 0000 chữ"])
            self.assertEqual(mask("steps", DAY, "Steps: 12 seconds"), ["steps: 00 seconds"])
        self.assertFalse(out.getvalue())

    def test_health_aliases_zero_values_without_assuming_the_unit(self):
        source = ("Daily Health Data — 2024-03-01 to 2024-03-01 (1 day)\n"
                  "Avg HR: 62 bpm / Min HR: 48 bpm\nAverage Heart Rate: 62\n"
                  "07:31 Resting_HR (bpm):59\nMax. HR: 99 BPM\nHR Zone 3: 14 min\n"
                  "HRV/SDNN: 55 ms\nAvg HR: 72 unsupported\nTime: 2024-03-01 09:19")
        self.assertEqual(mask("heart_rate", DAY, source), [
            "Daily Health Data — 0000-00-00 to 0000-00-00 (0 day)", "avg hr: 00 bpm", "min hr: 00 bpm",
            "average heart rate: 00", "00:00 resting_hr (bpm): 00", "max. hr: 00 bpm", "hr zone 0: 00 min",
            "hrv/sdnn: 00 ms", "avg hr: 00 chữ", "time: 0000-00-00 00:00",
        ])
        self.assertEqual(mask("heart_rate", DAY, "Avg HR: 62 bpm\nMin HR: 48 bpm"),
                         ["avg hr: 00 bpm", "min hr: 00 bpm"])
        self.assertEqual(mask("heart_rate", DAY, "Heart Rate — 20240229 to 20240301 (12 records)"),
                         ["Heart Rate — 0000-00-00 to 0000-00-00 (00 records)"])

    def test_ascii_personal_labels_cannot_use_the_alias_path(self):
        for label in ("John Smith", "Nguyen Van A", "HR Jane", "Avg_HR_ID", "HR.user", "GPS-HR", "HeartToken",
                      "John.HR", "HR / name", "HR-email", "min hr / crm", "HR(unknown)", "rate" * 13, "Kg",
                      "Min", "Max", "Long", "Long HR", "Max Long", "Min Cal", "HR..Max", "HR//Min"):
            with self.subTest(label=label):
                self.assertEqual(mask("heart_rate", DAY, f"{label}: 62 bpm"), ["chữ"])
        self.assertEqual(mask("heart_rate", DAY, "Avg HR: 62 John Smith"), ["avg hr: 00 chữ chữ"])
        self.assertEqual(mask("heart_rate", DAY, "7-day Avg HR: 62"), ["0-day avg hr: 00"])
        self.assertEqual(mask("training_load", DAY, "Long-Term Load: 37"), ["long-term load: 00"])
        self.assertEqual(mask("heart_rate", DAY, "Avg HR: 62 Bearer abc"), ["avg hr: chữ"])
        self.assertEqual(mask("heart_rate", DAY, "Avg HR: 10.11111,106.22222"), ["avg hr: chữ"])
        self.assertEqual(mask("heart_rate", DAY, "Avg HR: 62 bpm / Min HR: 48 bpm\n" * 7),
                         ["avg hr: 00 bpm", "min hr: 00 bpm"] * 6)

    def test_no_free_form_labels_for_activities_or_plans(self):
        for key in ("sports", "training_schedule"):
            self.assertEqual(mask(key, DAY, "Avg HR: 62 bpm\nDistance: 2 km\nJohn Smith: 6"), ["chữ"] * 3)
        self.assertEqual(mask("training_schedule", DAY, "Scheduled Workouts: 4\nCompleted Workouts: 7 unknown"),
                         ["scheduled workouts: 0", "completed workouts: chữ"])

    def test_line_limit_and_date_checks_include_the_tail(self):
        many = "\n".join(f"Steps: {900+i}" for i in range(100))
        rows = mask("steps", DAY, f"{DAY}\n" + many)
        self.assertEqual(len(rows), 12)
        self.assertTrue(all(len(row) < 96 and not re.search("[1-9]", row) for row in rows))
        self.assertEqual(rows, mask("steps", DAY, f"{DAY}\n{many}\nID: 704833250010711\nName: PRIVATE"))
        self.assertIsNone(mask("steps", DAY, many + "\nDate: 2024-02-29"))
        self.assertIsNone(mask("steps", DAY, f"{DAY}\nSteps: 20\nLast: 20240229"))

    def test_public_shapes_for_overnight_and_activity(self):
        sleep = (f"Sleep Overview\n\n{DAY}\nSleep Score: 83\n"
                 "Daily Sleep: 7h 50min (incl. naps)\nMain Sleep (asleep): 7h 30min\n"
                 "Deep Sleep Ratio: 21%\nLight Sleep Ratio: 59%\nREM Ratio: 20%\nAwake Time: 10 min\n"
                 f"Main Sleep Window: 2024-02-29 23:45 - {DAY} 07:25\nNaps Total: 20 min")
        rows = mask("sleep", DAY, sleep)
        self.assertIn("main sleep window: 0000-00-00 00:00 - 0000-00-00 00:00", rows)
        sports = (f"Sport Records — {DAY} to {DAY} (1 record)\n\n1. Sport(8342) — {DAY}\n"
                  "   Duration: 1:03:30 | Distance: 10.00 km\n   Average Pace: 6:21 /km")
        result = mask("sports", DAY, sports)
        self.assertEqual(result[1], "chữ")
        self.assertFalse(re.search("[1-9]", " ".join(rows + result)))

    def test_invalid_input_and_nonprinting_chars(self):
        for source in ("", "x" * 16385, None, 1, {}, "bad\u202elabel", "line\x00", "A\rB"):
            self.assertIsNone(mask("steps", DAY, source))
        self.assertIsNone(mask("steps", datetime(2024, 3, 1), "Steps: 1"))
        self.assertIsNone(mask("queryUserInfo", DAY, "Steps: 1"))


if __name__ == "__main__":
    unittest.main()
