"""Offline contract for the metric allowlist and COROS schema boundary."""

from datetime import date, datetime, timedelta
import unittest

from ownerhealth.catalog import LIVE_ONLY, METRICS, build, supports


TODAY = date(2024, 3, 1)
DAY = TODAY - timedelta(days=1)
DATED = {"startDate": "20240229", "endDate": "20240229"}
S = {"type": "string"}
I = {"type": "integer"}


def schema(**kwargs):
    return {"type": "object", "properties": {"startDate": S, "endDate": S, **kwargs}}


class TestCatalog(unittest.TestCase):
    def test_only_daily_fields_and_exact_methods(self):
        daily = {"steps": "steps", "daily_sleep": "sleep", "weight": "weight",
                 "stress": "stress", "heart_rate": "heartRate"}
        for key, label in daily.items():
            self.assertEqual(build(key, DAY, TODAY), ("queryDailyHealthData", DATED | {"metrics": label}))
        tools = {"sleep": "querySleepOverview", "sleep_stages": "querySleepStages",
                 "sleep_hrv": "querySleepHrv", "health_check": "queryHealthCheckTimeSeries",
                 "heart_rate_series": "queryHeartRateTimeSeries", "stress_series": "queryStressTimeSeries",
                 "training_schedule": "queryTrainingSchedule"}
        for key, name in tools.items():
            self.assertEqual(build(key, DAY, TODAY), (name, DATED))
        self.assertEqual(build("sports", DAY, TODAY), ("querySportRecords", DATED | {"limit": 20}))
        self.assertEqual(set(METRICS), set(daily) | set(tools) | {"sports", "fitness", "recovery", "training_load"})
        with self.assertRaises(TypeError):
            METRICS["other"] = "saveWeight"

    def test_evolab_today_and_history_are_distinct(self):
        self.assertEqual(LIVE_ONLY, {"training_load"})
        self.assertEqual(build("training_load", TODAY, TODAY),
                         ("queryEvoLab", {"section": "trainingLoad", "days": 7}))
        with self.assertRaises(ValueError):
            build("training_load", DAY, TODAY)
        for key, section in (("fitness", "overview"), ("recovery", "recovery")):
            self.assertEqual(build(key, TODAY, TODAY), ("queryEvoLab", {"section": section}))
            self.assertEqual(build(key, DAY, TODAY), ("queryEvoLab", DATED | {"section": section}))

    def test_seven_calendar_days_including_today(self):
        for key in set(METRICS) - LIVE_ONLY:
            self.assertEqual(build(key, TODAY - timedelta(days=6), TODAY)[1]["startDate"], "20240224")
        for day in (None, 0, datetime(2024, 2, 29), "20240229", TODAY + timedelta(days=1),
                    TODAY - timedelta(days=7)):
            with self.assertRaises(ValueError):
                build("steps", day, TODAY)
        with self.assertRaises(ValueError):
            build("sleep", DAY, datetime(2024, 3, 1))

    def test_no_ambient_access_or_passthrough(self):
        for bad in (None, [], {}, True, "all", "steps\n", "saveWeight", "queryUserInfo",
                    "queryActivityMarkers", "queryMenstruationCycles", "queryActivityDetail",
                    "queryRoutes", "queryDevices", "downloadActivityFitFiles", "queryDailyHealthData"):
            with self.assertRaisesRegex(ValueError, "^invalid_health_selection$"):
                build(bad, TODAY, TODAY)
            self.assertFalse(supports(bad, schema()))
        build("sports", TODAY, TODAY)[1]["locationKeyword"] = "FAKE"
        self.assertNotIn("locationKeyword", build("sports", TODAY, TODAY)[1])

    def test_nullable_and_default_forms(self):
        for nullable in ({"type": ["null", "string"]}, {"type": ["string", "null"]},
                         {"anyOf": [S, {"type": "null"}]}, {"oneOf": [{"type": "null"}, S]}):
            daily = schema(startDate=nullable, endDate=nullable | {"default": None},
                           days=I | {"default": 7}, metrics=S | {"default": "all", "enum": ["all", "steps"]})
            self.assertTrue(supports("steps", daily, {"readOnlyHint": True, "destructiveHint": False}))
            self.assertFalse(supports("weight", daily))
        self.assertTrue(supports("sports", schema(limit={"anyOf": [I | {"maximum": 20}, {"type": "null"}]},
                                                 locationKeyword={"type": "string", "default": ""})))
        self.assertTrue(supports("sleep", schema(startDate=S | {"pattern": "^[0-9]{8}$"})))
        self.assertTrue(supports("weight", schema(days=I | {"default": 30}, metrics=S)))
        self.assertFalse(supports("sleep", schema(days=I | {"default": 30})))
        self.assertFalse(supports("sports", schema(limit=I, days=I | {"default": 7})))

    def test_only_compatible_variants_are_exposed(self):
        evo = schema(section=S | {"enum": ["trainingLoad", "overview"]}, days=I | {"default": 7})
        self.assertTrue(supports("fitness", evo))
        self.assertFalse(supports("recovery", evo))
        self.assertTrue(supports("training_load", evo))
        self.assertFalse(supports("fitness", evo | {"required": ["startDate"]}))
        self.assertFalse(supports("training_load", evo | {"required": ["endDate"]}))
        self.assertFalse(supports("training_load", schema(section=S, days=I | {"maximum": 6})))
        self.assertFalse(supports("sports", schema(limit=I | {"minimum": 21})))
        self.assertFalse(supports("sports", schema(limit=I | {"exclusiveMaximum": 20})))
        self.assertFalse(supports("sports", schema(limit=I | {"maximum": True})))
        self.assertFalse(supports("sports", schema(limit=I | {"multipleOf": 3})))
        self.assertFalse(supports("steps", schema(metrics={"anyOf": [S | {"enum": ["all"]}, {"type": "null"}]})))

    def test_implicit_defaults_cannot_redirect_a_query(self):
        current = schema(section=S, days=I | {"default": 7}, startDate=S | {"default": "20240229"})
        for key in ("fitness", "recovery", "training_load"):
            self.assertFalse(supports(key, current))
        for cursor in (S | {"default": "TEST"}, I | {"default": 0},
                       {"anyOf": [S | {"default": "TEST"}, {"type": "null"}]}):
            self.assertFalse(supports("heart_rate_series", schema(cursor=cursor)))
        self.assertTrue(supports("heart_rate_series", schema(cursor={"anyOf": [S, {"type": "null"}]})))
        self.assertFalse(supports("stress", schema(metrics=S, startDate=S | {"format": "date-time"})))

    def test_bad_schemas_return_false_without_raising(self):
        for change in (None, True, 8, [], {}, {"type": "object", "properties": []},
                       schema() | {"required": [{}]}, schema() | {"type": "array"},
                       schema() | {"required": ["unexpected"]}, schema() | {"required": "startDate"},
                       schema() | {"anyOf": [schema()]}, schema() | {"$ref": "TEST"},
                       schema(startDate={"type": "integer"}), schema(startDate={"type": ["number", "string"]}),
                       schema(startDate=S | {"pattern": ".*"}), schema(startDate=S | {"enum": ["20240229"]}),
                       schema(startDate=S | {"maxLength": 7}), schema(startDate=S | {"$ref": "TEST"}),
                       schema(startDate={"anyOf": [S, I]}), schema(startDate={"anyOf": [S, {"type": "null"}, I]}),
                       schema(startDate={"anyOf": [S, None]}), schema(cursor=S | {"default": "secret"}),
                       schema(locationKeyword=S | {"default": "somewhere"}), schema(days=I | {"default": 365})):
            self.assertFalse(supports("sleep", change))
        for annotations in (True, "bad", [], {"readOnlyHint": False}, {"readOnlyHint": 1},
                            {"readOnlyHint": True, "read_only_hint": False}, {"destructive_hint": True},
                            {"destructiveHint": True}, {"destructiveHint": 0}):
            self.assertFalse(supports("sleep", schema(), annotations))


if __name__ == "__main__":
    unittest.main()
