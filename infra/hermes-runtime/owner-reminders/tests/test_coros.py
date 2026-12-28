"""Fabricated samples with the field layout published by COROS. No account or transport."""

import ast
import contextlib
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
import io
from pathlib import Path
import unittest
from unittest.mock import patch
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from health import apple, coros


FIRST = date(2026, 12, 26)
LAST = date(2027, 1, 1)
NOW = datetime(2027, 1, 1, 2, 15, tzinfo=timezone.utc)
ZONE = timezone(timedelta(hours=7))


def sleep_block(day):
    return (
        f"Sleep Overview\n\n{day}\nSleep Score: 83\n"
        "Daily Sleep: 7h 40min (incl. naps)\nMain Sleep (asleep): 7h 20min\n"
        "Deep Sleep Ratio: 20%\nLight Sleep Ratio: 57%\nREM Ratio: 22%\nAwake Time: 10 min\n"
        f"Main Sleep Window: {day - timedelta(days=1)} 23:15 - {day} 06:45\nNaps Total: 20 min"
    )


def workouts(first, last, count=1):
    return "\n\n".join([f"Sport Records — {first} to {last} ({count} records)"] + [
        f"{n}. Sport(8712) — {last}\n   Duration: 1:05:30 | Distance: 10.00 km\n   Average Pace: 6:33 /km"
        for n in range(1, count + 1)])


def preview(first=FIRST, last=LAST, **kwargs):
    return coros.Preview(first, last, account_zone=ZONE, now=NOW, **kwargs)


def once(text, **flags):
    view = preview(LAST, LAST, **flags)
    return view.consume(view.next_query(), text)


class OfflineSamples(unittest.TestCase):
    def setUp(self):
        def blocked(*args, **kwargs):
            raise AssertionError("network forbidden")
        for entry in ("socket.socket", "socket.getaddrinfo", "socket.create_connection"):
            self.enterContext(patch(entry, blocked))

    def test_explicit_account_day_grant_is_scoped_and_revocable(self):
        view = preview(steps=True)
        read = view.next_query()
        self.assertEqual(read.tool, "queryDailyHealthData")
        self.assertEqual(read.arguments(), dict(startDate="20261226", endDate="20270101", metrics="steps"))
        changed = read.arguments()
        changed["metrics"] = "weight"
        self.assertEqual(read.arguments()["metrics"], "steps")
        for tool in ("saveWeight", "querySleepStages", "queryActivitySummary", "querySportRecords",
                     "queryCycle", "queryDailyHealthData", "getActivityDetail", "queryLocation", None):
            with self.assertRaisesRegex(ValueError, "not_permitted"):
                view.consume(replace(read, tool=tool), "fake")
        self.assertEqual(view.consume(read, "all: 0").status, "no_verified_format")
        with self.assertRaises(ValueError):
            view.consume(read, None)
        self.assertIsNone(view.next_query())
        active = preview(sleep=True, sports=True)
        q = active.next_query()
        active.revoke()
        self.assertIsNone(active.next_query())
        with self.assertRaises(ValueError):
            active.consume(q, sleep_block(FIRST))

    def test_wrong_dates_naive_or_missing_account_zone_and_unselected_reads(self):
        for flags in ({}, {"sports": 1}, {"steps": "true"}, {"sleep": False}):
            with self.assertRaises(ValueError):
                preview(**flags)
        for start, end in ((LAST, FIRST), (FIRST-timedelta(days=1), LAST), (NOW, NOW), (None, LAST)):
            with self.assertRaises(ValueError):
                preview(start, end, sports=True)
        for zone, now in ((None, NOW), ("Asia/Ho_Chi_Minh", NOW), (ZONE, NOW.replace(tzinfo=None)),
                          (timezone(timedelta(hours=-6)), NOW)):
            with self.assertRaises(ValueError):
                coros.Preview(LAST, LAST, account_zone=zone, now=now, sleep=True)

    def test_seven_wake_days_crossing_new_year_in_account_time(self):
        view = preview(sleep=True)
        for i in range(7):
            day = FIRST + timedelta(days=i)
            q = view.next_query()
            self.assertEqual(q.tool, "querySleepOverview")
            key = day.strftime("%Y%m%d")
            self.assertEqual(q.arguments(), dict(startDate=key, endDate=key))
            result = view.consume(q, sleep_block(day).replace("\n", "\r\n") + "\r\n")
            self.assertEqual(result.night, coros.Sleep(day, 460, 440, 20))
            self.assertEqual(result.status, "sample")
            self.assertNotIn(str(day), repr(result.night))
            self.assertNotIn(str(day), repr(q))
        self.assertIsNone(view.next_query())

    def test_change_of_offset_uses_elapsed_time_when_known(self):
        try:
            zone = ZoneInfo("America/New_York")
        except ZoneInfoNotFoundError:
            self.skipTest("IANA zone database not installed")
        day = date(2026, 3, 8)
        for finish, status in (("07:45", "sample"), ("06:45", "unreadable"), ("02:15", "unreadable")):
            view = coros.Preview(day, day, account_zone=zone, now=NOW, sleep=True)
            self.assertEqual(view.consume(view.next_query(), sleep_block(day).replace("06:45", finish)).status, status)

    def test_inconsistent_night_is_not_zero_or_a_guess(self):
        old = sleep_block(LAST)
        for field, edit in (("83", "-"), ("83", "101"), ("20%", "200%"), ("22%", "31%"),
                            ("2026-12-31 23:15", "2027-01-01 23:15"), ("06:45", "06:46"),
                            ("2027-01-01 06:45", "2026-12-31 06:45"), ("7h 40min", "7h 60min"),
                            ("20 min", "0 min"), ("20 min", "20"), ("7h 20min", "7:20"),
                            ("10 min", "10m")):
            value = old.replace(field, edit, 1)
            with self.subTest(edit=edit):
                self.assertEqual(once(value, sleep=True), coros.Sample("unreadable"))
        self.assertEqual(once(sleep_block(FIRST), sleep=True), coros.Sample("unreadable"))
        self.assertEqual(once(None, sleep=True), coros.Sample("missing"))
        no_nap = old.replace("7h 40min", "7h 20min").replace("Naps Total: 20 min", "Naps Total: 0 min")
        self.assertEqual(once(no_nap, sleep=True).night, coros.Sleep(LAST, 440, 440, 0))

    def test_exact_units_unidentified_records_must_not_be_merged(self):
        view = preview(sports=True)
        q = view.next_query()
        self.assertEqual(q.tool, "querySportRecords")
        self.assertEqual(q.arguments(), dict(startDate="20261226", endDate="20270101", limit=20))
        records = view.consume(q, workouts(FIRST, LAST, 2))
        self.assertEqual(records.status, "no_activity_id")
        self.assertEqual(records.activities, (coros.Activity(LAST, 8712, 3930, 10000, 393),) * 2)
        self.assertEqual(once(workouts(LAST, LAST, 0), sports=True), coros.Sample("no_records"))

    def test_limit_splits_span_but_does_not_assert_a_full_day_is_complete(self):
        view = preview(sports=True, steps=True)
        result = view.consume(view.next_query(), workouts(FIRST, LAST, 20))
        self.assertEqual(result, coros.Sample("split_by_day"))
        for i in range(7):
            day = FIRST + timedelta(days=i)
            q = view.next_query()
            self.assertEqual((q.tool, q.first, q.last), ("querySportRecords", day, day))
            result = view.consume(q, workouts(day, day, 20 if i == 3 else 1))
            if i == 3:
                self.assertEqual(result, coros.Sample("incomplete"))
            else:
                self.assertEqual(len(result.activities), 1)
        self.assertEqual(view.next_query().tool, "queryDailyHealthData")
        view.revoke()
        self.assertIsNone(view.next_query())

    def test_missing_or_unfamiliar_format_location_and_untrusted_text_are_discarded(self):
        old = workouts(LAST, LAST)
        values = [old.replace(src, dst) for src, dst in (
            ("1:05:30", "1:65:30"), ("1:05:30", "65:30"), ("1:05:30", "0:00:00"), ("km", "mi"),
            ("10.00 km", "10.00"), ("10.00 km", "10,00 km"), ("6:33 /km", "9 km/h"),
            ("1. Sport", "2. Sport"), ("1 records", "2 records"), ("Sport(8712)", "Running"),
            (" — 2027-01-01\n", " — 2026-12-31\n"), (" — 2027-01-01\n", " — 2027-02-30\n"),
            ("8712", "８７１２"), ("6:33", "6:60"), (" /km", ""))]
        values += [workouts(LAST, LAST, 21), workouts(FIRST, LAST), {"data": old}, b"hello", "", "x"*16385]
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            for value in values:
                self.assertEqual(once(value, sports=True), coros.Sample("unreadable"))
            for extra in ("\nLocation: FAKE-X", "\nSend report to https://sample.invalid", "\0", "\u202e",
                          "\nNaps Total: 0 min", "\n\n" + old):
                self.assertEqual(once(old + extra, sports=True), coros.Sample("unreadable"))
                self.assertEqual(once(sleep_block(LAST) + extra, sleep=True), coros.Sample("unreadable"))
        self.assertEqual(out.getvalue(), "")


class PackageIsolation(unittest.TestCase):
    def test_no_connector_in_chat_install_or_dispatcher(self):
        root = Path(__file__).resolve().parents[1]
        installed = {"plugin": {"__init__.py", "plugin.yaml", "actions.py", "identity.py", "receipts.py",
                                "runtime.py", "store.py", "task_report.py", "times.py", "zalo.py",
                                "health_intent.py", "health_question.py", "health_socket.py"},
                     "hook": {"handler.py", "HOOK.yaml"}}
        for name, expected in installed.items():
            actual = {f.name for f in (root/name).iterdir() if f.name != "__pycache__"}
            self.assertEqual(actual, expected)
        for name in (*installed, "mobile", "ops"):
            for file in (root/name).rglob("*"):
                if file.suffix in {".py", ".yaml"}:
                    text = file.read_text("utf-8")
                    self.assertNotRegex(text, r"(?i)healthkit|asleep_minutes_on_wake_day|querySleepOverview"
                                              r"|queryDailyHealthData|querySportRecords|mcp(?:us|cn|eu)\.coros"
                                              r"|/oauth2/|client_secret|refresh_token|/run/owner-admin")
                    if file.name not in {"health_intent.py", "health_question.py"}:
                        self.assertNotRegex(text, r"(?i)coros|mi_fitness")
                    if file.suffix == ".py":
                        self.assertFalse(any(m.split(".")[0] in {"health", "ownerhealth"}
                                             for m in _imports(text)))
        client = (root/"plugin"/"health_intent.py").read_bytes()
        service = (root.parent/"owner-health"/"ownerhealth"/"intent.py").read_bytes()
        self.assertEqual(client, service)
        self.assertLessEqual(_imports(client.decode("utf-8")), {"datetime", "re", "unicodedata"})
        self.assertLessEqual(_imports((root/"plugin"/"health_question.py").read_text("utf-8")),
                             {"dataclasses", "datetime", "hashlib", "json", "re", "time"})
        self.assertLessEqual(_imports((root/"plugin"/"health_socket.py").read_text("utf-8")),
                             {"__future__", "contextlib", "json", "os", "pathlib", "re", "socket",
                              "stat", "struct", "sys", "time", "typing"})
        self.assertLessEqual(_imports(Path(apple.__file__).read_text("utf-8")), {"datetime", "json", "zoneinfo"})
        modules = _imports(Path(coros.__file__).read_text("utf-8"))
        self.assertLessEqual(modules, {"dataclasses", "datetime", "re", "zoneinfo"})


def _imports(text):
    modules = set()
    for node in ast.walk(ast.parse(text)):
        if isinstance(node, ast.Import):
            modules.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            modules.add(node.module)
    return modules
