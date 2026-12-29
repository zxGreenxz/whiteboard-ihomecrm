"""Closed COROS read requests. The caller supplies today's UTC+7 calendar date."""

from datetime import date
from types import MappingProxyType


_DAILY = {"steps": "steps", "heart_rate": "heartRate", "stress": "stress",
          "weight": "weight", "daily_sleep": "sleep"}
_EVO = {"fitness": "overview", "recovery": "recovery", "training_load": "trainingLoad"}
LIVE_ONLY = frozenset({"training_load"})
METRICS = MappingProxyType({
    **dict.fromkeys(_DAILY, "queryDailyHealthData"),
    **dict.fromkeys(_EVO, "queryEvoLab"),
    "sleep": "querySleepOverview",
    "sleep_stages": "querySleepStages",
    "sleep_hrv": "querySleepHrv",
    "health_check": "queryHealthCheckTimeSeries",
    "heart_rate_series": "queryHeartRateTimeSeries",
    "stress_series": "queryStressTimeSeries",
    "sports": "querySportRecords",
    "training_schedule": "queryTrainingSchedule",
})


def build(metric: str, day: date, today: date) -> tuple[str, dict]:
    """No free-form fields, cursors, caller-supplied tool names or activity IDs."""
    if (type(metric) is not str or metric not in METRICS or type(day) is not date
            or type(today) is not date or not 0 <= (today - day).days < 7
            or (metric in LIVE_ONLY and day != today)):
        raise ValueError("invalid_health_selection")
    stamp = day.isoformat().replace("-", "")
    args = {"startDate": stamp, "endDate": stamp}
    if metric in _DAILY:
        args["metrics"] = _DAILY[metric]
    elif metric in _EVO:
        # A dated EvoLab request is historical, even for today's date.
        if day == today:
            args = {}
        args["section"] = _EVO[metric]
        if metric == "training_load":
            args["days"] = 7
    elif metric == "sports":
        args["limit"] = 20
    return METRICS[metric], args


_COMPLEX = frozenset({
    "$ref", "$dynamicRef", "allOf", "if", "then", "else", "not", "dependencies",
    "dependentRequired", "dependentSchemas", "patternProperties", "propertyNames",
})
_COMBINERS = frozenset({"anyOf", "oneOf"})
_DATE_KEYS = frozenset({"startDate", "endDate"})


def _field(desc, key, value):
    """Accept only a scalar or that scalar plus null. Never send null or a default."""
    expected = "integer" if type(value) is int else "string"
    if type(desc) is not dict or _COMPLEX.intersection(desc):
        return False
    union = _COMBINERS.intersection(desc)
    if union:
        if len(union) != 1 or "type" in desc:
            return False
        choices = desc[next(iter(union))]
        if (type(choices) is not list or len(choices) != 2
                or not all(type(c) is dict and not (_COMPLEX | _COMBINERS).intersection(c)
                           for c in choices)):
            return False
        branches = [c for c in choices if c.get("type") != "null"]
        if len(branches) != 1 or branches[0].get("type") != expected:
            return False
        if not _field(branches[0], key, value):
            return False
    elif desc.get("type") not in (expected, [expected, "null"], ["null", expected]):
        return False
    if "enum" in desc:
        items = desc["enum"]
        if (key in _DATE_KEYS or type(items) is not list
                or not any(type(x) is type(value) and x == value for x in items)):
            return False
    if "const" in desc and (key in _DATE_KEYS or type(desc["const"]) is not type(value)
                            or desc["const"] != value):
        return False
    if expected == "integer":
        bounds = ("minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum")
        if any(key in desc and type(desc[key]) is not int for key in bounds):
            return False
        if not (desc.get("minimum", value) <= value <= desc.get("maximum", value)
                and desc.get("exclusiveMinimum", value - 1) < value < desc.get("exclusiveMaximum", value + 1)):
            return False
        if "multipleOf" in desc:
            n = desc["multipleOf"]
            if type(n) is not int or n < 1 or value % n:
                return False
    else:
        low, high = desc.get("minLength", 0), desc.get("maxLength", 65536)
        if not (type(low) is int and type(high) is int and 0 <= low <= len(value) <= high):
            return False
        if "pattern" in desc and (key not in _DATE_KEYS or desc["pattern"] not in
                                  (r"^\d{8}$", "^[0-9]{8}$")):
            return False
        if key in _DATE_KEYS and desc.get("format") not in (None, "yyyyMMdd"):
            return False
    return True


def _omittable(metric, key, desc):
    # A nonempty cursor can override the requested day. A default date can
    # silently turn an undated recovery/fitness read into a historical one.
    if _COMPLEX.intersection(desc):
        return False
    for combiner in _COMBINERS.intersection(desc):
        choices = desc[combiner]
        if type(choices) is not list or any(
                type(branch) is not dict or (_COMPLEX | _COMBINERS).intersection(branch)
                or branch.get("default") is not None for branch in choices):
            return False
    default = desc.get("default")
    if default is None or default == "":
        return True
    if key in _DATE_KEYS or key in ("cursor", "locationKeyword"):
        return False
    if key == "days":
        return (metric != "sports" and type(default) is int
                and (default in (1, 7) or (metric == "weight" and default == 30))
                and _field(desc, key, default))
    return default is False or default == []


def supports(metric: str, schema: dict, annotations: dict | None = None) -> bool:
    """Validate every variant sent by build, including today's undated EvoLab form."""
    if type(metric) is not str or metric not in METRICS:
        return False
    if annotations is not None:
        if type(annotations) is not dict:
            return False
        for name in ("readOnlyHint", "read_only_hint"):
            if annotations.get(name, True) is not True:
                return False
        for name in ("destructiveHint", "destructive_hint"):
            if annotations.get(name, False) is not False:
                return False
    if (type(schema) is not dict or schema.get("type") != "object"
            or (_COMPLEX | _COMBINERS).intersection(schema)):
        return False
    props, required = schema.get("properties"), schema.get("required", [])
    if (type(props) is not dict or type(required) is not list
            or any(type(k) is not str for k in required) or len(set(required)) != len(required)):
        return False
    sample = date(2000, 1, 2)
    _, current = build(metric, sample, sample)
    if not set(required).issubset(current):
        return False
    fields = current
    if metric in _EVO and metric not in LIVE_ONLY:
        _, fields = build(metric, date(2000, 1, 1), sample)
    if not all(_field(props.get(key), key, value) for key, value in fields.items()):
        return False
    for key, desc in props.items():
        if type(key) is not str or type(desc) is not dict:
            return False
        if key not in current and not _omittable(metric, key, desc):
            return False
    return True
