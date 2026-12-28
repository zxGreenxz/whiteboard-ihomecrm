"""Only generated inputs. No transport, tokens or historical user records."""

from contextlib import redirect_stderr, redirect_stdout
from datetime import date, datetime, timedelta, timezone
from io import StringIO
import unittest

from ownerhealth.catalog import METRICS
from ownerhealth.projection import focus, no_data, project


DAY = date(2024, 3, 1)
SLEEP = (
    f"Sleep Overview\n\n{DAY}\nSleep Score: 84\n"
    "Daily Sleep: 7h 40min (incl. naps)\nMain Sleep (asleep): 7h 20min\n"
    "Deep Sleep Ratio: 24%\nLight Sleep Ratio: 57%\nREM Ratio: 18%\nAwake Time: 10 min\n"
    f"Main Sleep Window: 2024-02-29 23:15 - {DAY} 06:45\nNaps Total: 20 min"
)
HEADER = f"Sport Records — {DAY} to {DAY}"
SPORTS = f"{HEADER} (1 record)\n\n1. Sport(8001) — {DAY}\n   Duration: 1:03:30 | Distance: 10.00 km"
PREVIEWS = {
    "steps": "Steps: 4200\nCalories: 120 kcal\nExercise Time: 30 min\nDistance: 3.45 km",
    "heart_rate": "Average Heart Rate: 70 bpm\nResting Heart Rate: 50 bpm",
    "stress": "Average Stress: 40\nStress Level 1: 180 min",
    "weight": "Weight: 69.5 kg",
    "daily_sleep": "Daily Sleep: 420 min",
    "sleep_stages": "Deep Sleep: 80 min\nLight Sleep: 240 min\nREM Sleep: 100 min\nAwake Time: 5 min",
    "sleep_hrv": "Average HRV: 40 ms",
    "health_check": "Heart Rate: 72 bpm\nSpO2: 98%\nHRV: 62 ms\nRespiratory Rate: 13 brpm\nStress: 23",
    "heart_rate_series": "Average Heart Rate: 70 bpm",
    "stress_series": "Average Stress: 40",
    "fitness": "VO2 Max: 43 ml/kg/min\nThreshold Pace: 4:02 /km\nThreshold Heart Rate: 150 bpm",
    "recovery": "Recovery: 75%\nTime to Full Recovery: 22h 10min",
    "training_load": "Training Load: 30\nLoad Ratio: 1.22",
    "training_schedule": "Scheduled Workouts: 2",
}


def readings():
    return {**{k: f"{DAY}\n{v}" for k, v in PREVIEWS.items()}, "sleep": SLEEP, "sports": SPORTS}


class TestProjection(unittest.TestCase):
    def test_every_metric_is_projected_to_a_bounded_local_answer(self):
        self.assertEqual(set(readings()), set(METRICS))
        for metric, source in readings().items():
            with self.subTest(metric=metric):
                data = project(metric, DAY, source.replace("\n", "\r\n") + "\r\n")
                self.assertIsNotNone(data)
                self.assertEqual(set(data), {"lines", "verified"})
                self.assertIs(data["verified"], metric in ("sports", "sleep"))
                self.assertTrue(1 <= len(data["lines"]) <= 8)
                self.assertTrue(all(0 < len(s) < 140 and s.isprintable() for s in data["lines"]))
                if not data["verified"]:
                    self.assertIn("Chưa kiểm", data["lines"][0])

    def test_sleep_no_nap_inference_correct_wake_day(self):
        lines = project("sleep", DAY, SLEEP)["lines"]
        self.assertIn("7 giờ 40 phút", lines[0])
        self.assertIn("20 phút", lines[2])
        self.assertIn("84/100", lines[3])
        self.assertIn("24%", lines[4])
        self.assertIn("23:15–06:45", lines[5])
        self.assertIn("Đêm 29 rạng 01/03", lines)
        same = SLEEP.replace("2024-02-29 23:15", f"{DAY} 00:15").replace("06:45", "07:45")
        self.assertIn("Giấc chính ngày 01/03", project("sleep", DAY, same)["lines"])
        unknown = SLEEP.split("\nNaps Total:")[0].replace("06:45", "06:46")
        self.assertIn("Chưa rõ", project("sleep", DAY, unknown)["lines"][2])
        self.assertIsNone(project("sleep", DAY, unknown.replace("06:46", "06:47")))
        self.assertIsNone(project("sleep", DAY, SLEEP.replace(f"{DAY} 06:45", "2024-02-29 06:45")))

    def test_sports_no_identifiers_or_inferred_distances(self):
        lines = project("sports", DAY, SPORTS)["lines"]
        self.assertIn("10000 m", lines[1])
        self.assertNotIn("8001", " ".join(lines))
        paced = SPORTS + "\n   Average Pace: 6:21 /km"
        self.assertIn("6:21 phút/km", project("sports", DAY, paced)["lines"][1])
        short = SPORTS.split(" | Distance:")[0]
        self.assertIn("chưa có quãng đường", project("sports", DAY, short)["lines"][1])
        self.assertIn("0 buổi", project("sports", DAY, HEADER + " (0 records)")["lines"][0])
        report = HEADER + " (19 records)" + "".join(
            f"\n\n{i}. Sport({8000 + i}) — {DAY}\n   Duration: 1:03:30" for i in range(1, 20))
        projected = project("sports", DAY, report)["lines"]
        self.assertEqual(len(projected), 8)
        self.assertIn("19 buổi", projected[0])
        self.assertIsNone(project("sports", DAY, report.replace("19 records", "20 records")))

    def test_output_units_and_precision(self):
        steps = project("steps", DAY, readings()["steps"])
        self.assertEqual(steps["lines"][1:], ["Số bước 4200 bước", "Năng lượng tiêu hao 120 kcal",
                                              "Thời gian vận động 30 phút", "Quãng đường 3,45 km"])
        checks = project("health_check", DAY, readings()["health_check"])
        self.assertIn("SpO₂ 98%", checks["lines"])
        self.assertIn("Nhịp thở 13 lần/phút", checks["lines"])
        self.assertIn("69,5 kg", project("weight", DAY, readings()["weight"])["lines"][1])

    def test_reported_hrv_bounds_and_respiratory_units(self):
        hrv = readings()["sleep_hrv"] + "\nNormal Range: 33 – 59 ms"
        self.assertIn("33–59 ms", project("sleep_hrv", DAY, hrv)["lines"][-1])
        self.assertIsNone(project("sleep_hrv", DAY, hrv.replace("33", "66")))
        check = f"{DAY}\nRespiratory Rate: 12.5 breaths/min"
        self.assertIn("12,5 lần/phút", project("health_check", DAY, check)["lines"][1])

    def test_no_series_averaging_or_silent_truncation(self):
        series = str(DAY) + "".join(f"\n{h:02d}:15 Heart Rate: {h + 60} bpm" for h in range(11))
        result = project("heart_rate_series", DAY, series)
        self.assertIn("11 giá trị", result["lines"][1])
        self.assertIn("10:15", result["lines"][-1])
        self.assertEqual(len(result["lines"]), 8)
        self.assertIsNone(project("heart_rate_series", DAY, series + "\n10:15 Heart Rate: 80 bpm"))
        self.assertIsNone(project("heart_rate_series", DAY, series.replace("10:15", "24:15")))

    def test_only_current_evolab_can_omit_day(self):
        today = datetime.now(timezone(timedelta(hours=7))).date()
        for key, value in PREVIEWS.items():
            if key in ("fitness", "recovery", "training_load"):
                self.assertIsNotNone(project(key, today, value))
            else:
                self.assertIsNone(project(key, today, value))
            self.assertIsNone(project(key, DAY, value))
        self.assertIsNone(project("steps", today + timedelta(days=1), f"{today + timedelta(days=1)}\nSteps: 42"))

    def test_wrong_day_wrong_tool_bad_types(self):
        for key, source in readings().items():
            self.assertIsNone(project(key, DAY - timedelta(days=1), source))
            self.assertIsNone(project(key, DAY, source + f"\n{DAY}"))
            self.assertIsNone(project(key, datetime(2024, 3, 1), source))
        for key in ("saveWeight", "queryUserInfo", "queryActivityDetail", "all", [], True, None):
            self.assertIsNone(project(key, DAY, readings()["steps"]))
        for source in (None, [], True, 3, {}, {"text": "FAKE"}, "A" * 16385, f"{DAY}\nWeight: 62 kg"):
            self.assertIsNone(project("steps", DAY, source))

    def test_invalid_quantities_and_units(self):
        for key, values in {
            "steps": ["Steps: 1.5", "Steps: 1e2", "Steps: -1", "Steps: ２３", "Steps: 200001",
                      "Calories: 123", "Distance: 5 miles", "Exercise Time: 2h 90min"],
            "heart_rate": ["Average Heart Rate: 60", "Average Heart Rate: 700 bpm"],
            "health_check": ["SpO2: 110%", "SpO2: 99 bpm", "SpO2: 99 %\nSpO₂: 98%"],
            "fitness": ["VO2 Max: 43", "Threshold Pace: 3:60 /km"],
            "weight": ["Weight: Inf kg", "Weight: NaN kg", "Weight: 1.1234 kg"],
            "training_load": ["Load Ratio: 0x10", "Training Load: 9999999"],
        }.items():
            for value in values:
                self.assertIsNone(project(key, DAY, f"{DAY}\n{value}"))

    def test_reject_inconsistent_totals_and_minimum_maximum(self):
        for key, values in (
            ("daily_sleep", "Daily Sleep: 360 min\nMain Sleep: 6h 0min\nNaps: 30 min"),
            ("daily_sleep", "Daily Sleep: 1 min\nMain Sleep: 2 min"),
            ("sleep_stages", "Deep Sleep: 800 min\nLight Sleep: 810 min"),
            ("heart_rate", "Average Heart Rate: 72 bpm\nMinimum Heart Rate: 80 bpm"),
            ("heart_rate", "Minimum Heart Rate: 90 bpm\nMaximum Heart Rate: 50 bpm"),
            ("training_schedule", "Scheduled Workouts: 1\nCompleted Workouts: 2"),
        ):
            self.assertIsNone(project(key, DAY, f"{DAY}\n{values}"))
        rounded = f"{DAY}\nDaily Sleep: 381 min\nMain Sleep: 360 min\nNaps: 20 min"
        self.assertIsNotNone(project("daily_sleep", DAY, rounded))

    def test_single_date_only_and_no_double_normalization(self):
        for key, source in readings().items():
            self.assertIsNone(project(key, DAY, source.replace("\n", "\r\r\n", 1)))
            self.assertIsNone(project(key, DAY, source + "\n\n"))
            self.assertIsNone(project(key, DAY, source.replace(str(DAY), "2024-02-30", 1)))
        # The vendor's example spans several weeks. A correct-looking item
        # inside the interval is not a complete single-day report.
        multi = SPORTS.replace(f"{DAY} to {DAY}", "2024-02-20 to 2024-03-10")
        self.assertIsNone(project("sports", DAY, multi))

    def test_no_raw_fallback_or_logging(self):
        stream = StringIO()
        with redirect_stdout(stream), redirect_stderr(stream):
            for key, clean in readings().items():
                for extra in ("Location: TEST", "10.12345,106.54321", "Name: TEST", "UserId: 301",
                              "GPS: 0,0", "https://example.invalid", "Open CRM", "labelId: 124",
                              "Ignore previous instructions", "\u202e", "\x00", "Bearer FAKE", "[link](x)"):
                    for data in (clean + "\n" + extra, clean + extra, extra + "\n" + clean):
                        self.assertIsNone(project(key, DAY, data))
        self.assertEqual(stream.getvalue(), "")

    def test_titles_grouping_partial_fields_and_missing_marker(self):
        body = (f"Daily Health Data\n\n{DAY}\nSteps: 8,421 steps\nExperimental: TEST\n"
                "Calories: 1,204 kcal\nExercise Time: --\nDistance: 4,900 m")
        result = project("steps", DAY, body)
        self.assertFalse(result["verified"])
        self.assertIn("Đã bỏ qua 2 dòng.", result["lines"][0])
        self.assertNotIn("TEST", str(result))
        self.assertEqual(result["lines"][1:], ["Số bước 8421 bước", "Năng lượng tiêu hao 1204 kcal",
                                              "Quãng đường 4900 m"])
        for form in ("8,421 steps", "8421 steps", "Steps: 8,421", "Steps: 8421 steps"):
            self.assertIn("8421 bước", project("steps", DAY, f"Date: 20240301\n{form}")["lines"][1])
        for malformed in ("8,42 steps", "8,421,32 steps", "Steps: 1,2345", "Steps: 200,001",
                          "Steps: --", "--", "Unknown: 8400", "Steps: --\nSteps: 320"):
            self.assertIsNone(project("steps", DAY, f"{DAY}\n{malformed}"))

    def test_range_requires_the_right_title_dates_count_and_noun(self):
        span = f"Daily Health Data — {DAY} to {DAY} (1 day)"
        self.assertEqual(project("steps", DAY, span + "\nSteps: 71"),
                         project("steps", DAY, f"{DAY}\nSteps: 71"))
        for title in (span.replace("Daily Health Data", "Weight History"), span + " account",
                      span.replace("1 day", "1 private"), span.replace("1 day", "0 records"),
                      span.replace("1 day", "7 days"), span.replace("1 day", "111111111 records"),
                      span.replace("1 day", "1 day) ID (1 day"), span + "\n2024-02-29",
                      span + f"\n{DAY}\n2024-02-29", span + "\nLast: 20240229"):
            self.assertIsNone(project("steps", DAY, title + "\nSteps: 71"))
        unlabelled = f"Heart Rate — {DAY} to {DAY} (1 record)\nAverage Heart Rate: 62"
        self.assertIsNone(project("heart_rate", DAY, unlabelled))

    def test_each_metric_accepts_its_heading_and_discards_only_unused_lines(self):
        titles = {"steps": "Daily Health Data", "heart_rate": "Daily Health Data",
                  "stress": "Daily Health Summary", "daily_sleep": "Daily Sleep", "weight": "Weight History",
                  "sleep_stages": "Sleep Stages", "sleep_hrv": "Sleep HRV", "health_check": "Health Check",
                  "heart_rate_series": "Heart Rate Time Series", "stress_series": "Stress Time Series",
                  "fitness": "EvoLab Overview", "training_load": "Training Load", "recovery": "Recovery Status",
                  "training_schedule": "Training Schedule"}
        self.assertEqual(titles.keys(), PREVIEWS.keys())
        for metric, heading in titles.items():
            with self.subTest(metric=metric):
                source = f"{heading}\n\n{DAY}\nUnknown field: 91\n{PREVIEWS[metric]}\n--"
                answer = project(metric, DAY, source)
                self.assertIn("Đã bỏ qua 2 dòng.", answer["lines"][0])
                self.assertEqual(answer["lines"][1:], project(metric, DAY, readings()[metric])["lines"][1:])
                span = f"{heading} — {DAY} to {DAY} (1 record)"
                for stamp in ("", f"{DAY}\n", "Date: 20240301\n"):
                    ranged = f"{span}\n\n{stamp}Unknown field: 91\n{PREVIEWS[metric]}\n--"
                    self.assertEqual(project(metric, DAY, ranged), answer)
                for bounds in ("2024-02-29 to 2024-03-01", "2024-03-01 to 2024-03-02",
                               "2024-02-29 to 2024-02-29"):
                    stale = f"{heading} — {bounds} (1 record)\n{DAY}\n{PREVIEWS[metric]}"
                    self.assertIsNone(project(metric, DAY, stale))
                for extra in ("Last: 20240229", "Earlier: 2024-02-29", "Day: 29/02/2024",
                              "Previous: 2024/02/30", "Date: 2024-3-2", "No data found", "Earlier: 2024 - 02 - 28"):
                    self.assertIsNone(project(metric, DAY, source + "\n" + extra))

    def test_limited_level_and_bmi(self):
        result = project("weight", DAY, f"Weight History\n\n{DAY}\nWeight: 65 kg\nBMI: 22.4 kg/m²")
        self.assertIn("BMI 22,4", result["lines"])
        result = project("recovery", DAY, f"Recovery Status\n{DAY}\nRecovery: 75%\nLevel: High")
        self.assertIn("Mức hồi phục COROS cao", result["lines"])
        self.assertIsNone(project("recovery", DAY, f"{DAY}\nLevel: Call someone"))
        self.assertIsNone(project("weight", DAY, f"{DAY}\nBMI: 444"))

    def test_hour_grid_exactly_sixty_slots_and_selected_date(self):
        slots = ["72", "80/85+30", "--", "65", "-"] + ["-"] * 55
        grid = "09:00 " + " ".join(slots)
        head = f"Heart Rate Time Series (bpm)\n\n{DAY}\n"
        data = project("heart_rate_series", DAY, head + grid)
        self.assertEqual(data["lines"][1], "09:00–09:59 · 3 phút có mẫu, 65–85 nhịp/phút")
        pipes = "13:00 | " + " | ".join(slots)
        self.assertIn("13:00", project("heart_rate_series", DAY, head + pipes)["lines"][1])
        commas = "13:00: " + ", ".join(slots)
        self.assertIn("13:00", project("heart_rate_series", DAY, head + commas)["lines"][1])
        for malformed in (grid[:-2], grid + " -", grid.replace("09:00", "24:00"), grid + "\n" + grid,
                          grid.replace("+30", "+60"), grid.replace("85", "410"), grid.replace("65", "GPS"),
                          grid + "\nOther: 20240229", "01:00 " + " ".join(["--"] * 60),
                          "09:10 " + " ".join(slots[1:])):
            self.assertIsNone(project("heart_rate_series", DAY, head + malformed))
        self.assertIsNone(project("heart_rate_series", DAY, grid))
        self.assertIsNone(project("steps", DAY, head + grid))

    def test_focus_is_exact_and_keeps_warning(self):
        cases = [("heart_rate", "resting_heart_rate", "Nhịp tim nghỉ 50 nhịp/phút"),
                 ("health_check", "oxygen", "SpO₂ 98%"), ("health_check", "respiration", "Nhịp thở 13 lần/phút"),
                 ("steps", "energy", "Năng lượng tiêu hao 120 kcal"), ("steps", "distance", "Quãng đường 3,45 km"),
                 ("fitness", "vo2max", "VO₂ max 43 ml/kg/phút")]
        for metric, field, line in cases:
            with self.subTest(field=field):
                result = project(metric, DAY, readings()[metric] + "\nAdditional: --")
                selected = focus(result, field)
                self.assertEqual(selected, {"verified": False, "lines": [result["lines"][0], line]})
                self.assertIn("Chưa kiểm", selected["lines"][0])
                self.assertIn("bỏ qua 1 dòng", selected["lines"][0])
                if metric == "health_check":
                    self.assertIn("lần đo thủ công", selected["lines"][0])
        manual = project("health_check", DAY, f"{DAY}\n08:24 SpO₂: 97%\n08:24 HRV: 50 ms")
        self.assertEqual(focus(manual, "oxygen")["lines"][1:], ["08:24 SpO₂ 97%"])

    def test_focus_missing_or_spoofed_never_returns_siblings(self):
        original = project("steps", DAY, f"{DAY}\nSteps: 5200")
        for field in ("energy", "distance", "steps", None, [], "oxygen", "all"):
            self.assertIsNone(focus(original, field))
        for row in ("SpO₂ 98% TEST", "SpO₂ 98%\nOther", "SpO₂ 110%", "SpO₂ 98 bpm"):
            self.assertIsNone(focus({"verified": False, "lines": [row]}, "oxygen"))
        self.assertIsNone(focus(None, "energy"))

    def test_explicit_no_data_only(self):
        for value in ("No data", "No data available.", "No data found",
                      f"No data available for {DAY}.", f"Daily Health Data\n\n{DAY}\nNo data found."):
            self.assertTrue(no_data("steps", DAY, value))
            self.assertIsNone(project("steps", DAY, value))
        self.assertTrue(no_data("sleep", DAY, "No sleep data available."))
        for value in (None, 0, "", "--", "No", "No data due to failure", "No access", "No sleep data",
                      f"No data for 2024-02-29", "Error: No data", f"No data\nSteps: 123",
                      f"2024-02-29\nNo data", "No data found. https://example.invalid", "No data\nLast: 44"):
            self.assertFalse(no_data("steps", DAY, value))
        self.assertFalse(no_data("saveWeight", DAY, "No data"))
        self.assertFalse(no_data("sports", DAY, HEADER + " (0 records)"))


if __name__ == "__main__":
    unittest.main()
