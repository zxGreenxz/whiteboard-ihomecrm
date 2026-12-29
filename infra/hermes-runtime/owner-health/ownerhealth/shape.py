"""Bounded diagnostic. Only health vocabulary, fixed units, levels and zeroed numbers."""

from datetime import date
import re

from .projection import (_body, _CLOCK, _DATE_LIKE, _FIELDS, _format, _grid, _HEADERS,
                         _PRIVATE, _range_title)
from .readings import parse_reading


_UNKNOWN = "chữ"
_LIMIT = 12
_DATE = "0000-00-00"
_SLEEP = {
    "sleep score": "score", "daily sleep": "minutes", "main sleep (asleep)": "minutes",
    "deep sleep ratio": "percent", "light sleep ratio": "percent", "rem ratio": "percent",
    "awake time": "minutes", "naps total": "minutes",
}
_STRICT = frozenset(("sports", "training_schedule"))
_DAY_TOKEN = re.compile(r"(?<![0-9])(?:[0-9]{4}[-/.][0-9]{2}[-/.][0-9]{2}|[0-9]{8})(?![0-9])")

# Only qualify a short caption inside one of these diagnostic groups. Use
# fixed context words already recognized by both independent mask readers.
_GROUPS = {
    "heart_rate": "hr", "heart_rate_series": "hr", "stress": "stress", "stress_series": "stress",
    "sleep_hrv": "hrv", "recovery": "recovery", "training_load": "training load", "fitness": "fitness",
}
_SHARED = frozenset(("Daily Health Data", "Daily Health Summary", "EvoLab"))
_SHORT = frozenset(("average", "min", "max", "baseline", "status"))
_SEPARATOR = re.compile(r"(?: / |\|)(?=[^:|]{1,49}:)")

# Same closed vocabulary in the independent server and desktop readers.
# A character class alone would also admit names and arbitrary account labels.
_LABEL_WORDS = frozenset("""
    active activity aerobic anaerobic asleep at average avg avghr awake basal base baseline blood bmi body
    bpm breathing brpm burned burn calories cal check cm daily data date day deep distance duration efficiency
    end energy exercise fat fitness floor floors frequency full h heart heartrate highest hr hrv index intensity
    interval kcal kg km last level light load lowest m main mass max maxhr maximum mean median min minhr
    minimum minutes ml moderate ms muscle nap naps night normal oxygen pace percentage peak pulse quality range
    rate ratio readiness recovery rem respiratory respiration rest resting restinghr rhr rmssd running saturation
    score sdnn short sleep sleeping spo stage stages start status step steps stress temperature term threshold
    time to total training variability vo walking weight window zone
""".split())
# Ambiguous modifiers (Max, Min, Long, etc.) are not standalone labels.
# The exact long-term load label is handled separately.
_HEALTH_NOUNS = frozenset("""
    activity avghr bmi bpm breathing calories distance duration energy exercise fitness heart heartrate hr hrv
    level load mass maxhr minhr muscle nap naps oxygen pace pulse range rate ratio readiness recovery respiration
    restinghr rhr rmssd score sdnn sleep sleeping spo step steps stress temperature time variability vo weight
    window zone
""".split())
_MASK_UNITS = frozenset("steps kcal cal m km cm kg ml bpm ms brpm breaths h min s sec seconds".split())
_MASK_LEVELS = frozenset(("low", "normal", "moderate", "medium", "high", "very high"))


def _health_label(label):
    if label == "long-term load":
        return True
    if not re.fullmatch(r"[a-z0(][a-z0 _()/.-]{0,47}", label) or "//" in label or ".." in label:
        return False
    words = set(re.findall("[a-z]+", label))
    return words <= _LABEL_WORDS and not words.isdisjoint(_HEALTH_NOUNS)


def _zeros(s):
    return re.sub(r"[0-9]", "0", s)


def _value(raw):
    if raw in _MASK_LEVELS or raw == "--":
        return raw
    if (not 0 < len(raw) <= 48 or _PRIVATE.search(raw.replace("_", " "))
            or re.search(r"[0-9]\.[0-9]+ *, *[+-]?[0-9]+\.", raw)):
        return _UNKNOWN
    # Never copy unrecognized words, punctuation, paths or addresses verbatim.
    value = _zeros(_DAY_TOKEN.sub(_DATE, raw))
    value = re.sub(r"[^\W\d_]+", lambda m: m[0] if m[0] in _MASK_UNITS else _UNKNOWN, value)
    if "0" not in value or not re.fullmatch(r"[0a-zữ.,%:() /+-]{1,48}", value):
        return _UNKNOWN
    return value


def _paired(parts):
    # A lone "Max" could be a name. Require two different closed captions
    # on the same line unless a metric-specific section supplied the context.
    labels = set()
    for part in parts:
        at = _CLOCK.match(part)
        label, colon, value = part[at.end() if at else 0:].partition(":")
        label = label.rstrip(" ").lower()
        if colon and value.strip() and label in _SHORT:
            labels.add(label)
    return len(labels) >= 2


def _line(metric, row, group=None):
    for heading in _HEADERS[metric]:
        if row.lower() == heading.lower():
            return _zeros(heading)
    if metric == "heart_rate_series" and _grid(row) is not None:
        return "00:00 0 0 0 …"
    if metric == "steps" and re.fullmatch(r"[0-9,]{1,7} steps", row):
        return _zeros(row) if _format("step", row) else _UNKNOWN
    if row == "--":
        return "--"
    at = _CLOCK.match(row)
    label, colon, value = row[at.end() if at else 0:].partition(":")
    label = label.replace("₂", "2").rstrip(" ")
    if not colon or not label.isascii() or _PRIVATE.search(label.replace("_", " ")):
        return _UNKNOWN
    label = label.lower()
    key = f"{group} / {label}" if group and label in _SHORT else _zeros(label)
    prefix = ("00:00 " if at else "") + key + ": "
    value = value.strip(" ").lower().replace("²", "2").replace("–", "-")
    if metric in _STRICT:
        fields = _FIELDS.get(metric, {})
        if label not in fields:
            return _UNKNOWN
        if value == "--" or _format(fields[label][1], value):
            return prefix + _zeros(value)
        return prefix + _UNKNOWN
    if not _health_label(key):
        return _UNKNOWN
    if metric == "sleep" and label == "daily sleep":
        value = value.removesuffix(" (incl. naps)")
    return prefix + _value(value)


def mask(metric: str, day: date, text: str) -> list[str] | None:
    """Return a short shape for an operator. Scan even undisplayed rows for date conflicts."""
    raw = _body(metric, day, text)
    if not raw:
        return None
    known = metric in ("sleep", "sports") and parse_reading(metric, day, text) is not None
    stamps = (day.isoformat(), day.isoformat().replace("-", ""))
    group = _GROUPS.get(metric)
    titles = {title.lower() for title in _HEADERS[metric] if title not in _SHARED}
    in_group = False
    result = []
    for original in raw.split("\n"):
        row = original.strip(" ")
        if not row:
            continue
        span = _range_title(metric, row) if metric not in _STRICT else None
        if span:
            title, _, _, count, noun = span
            in_group = title.lower() in titles
            rendered = f"{title} — {_DATE} to {_DATE} ({_zeros(count)} {noun})"
        elif row.removeprefix("Date: ") in stamps:
            rendered = ("Date: " if row.startswith("Date: ") else "") + _DATE
        elif known and metric == "sleep" and row.startswith("Main Sleep Window: "):
            rendered = f"main sleep window: {_DATE} 00:00 - {_DATE} 00:00"
        elif known and metric == "sports" and row.startswith("Sport Records"):
            rendered = f"Sport Records — {_DATE} to {_DATE} (0 records)"
        elif known and metric == "sports":
            # The activity code is opaque. The two fixed, verified numeric
            # lines contain only timing/distance labels and their units.
            rendered = _zeros(row) if row.startswith(("Duration: ", "Average Pace: ")) else _UNKNOWN
        elif _DATE_LIKE.search(row) and (metric in _STRICT or any(
                stamp[0] not in stamps for stamp in _DATE_LIKE.finditer(row))):
            return None
        elif len(result) < _LIMIT:
            # Do not split unit strings, activity layouts or unlabelled grids.
            parts = [row]
            if ":" not in row:
                in_group = row.lower() in titles
            elif metric not in _STRICT and row.count(":") >= 2:
                parts = [p.strip(" ") for p in _SEPARATOR.split(row, maxsplit=_LIMIT)]
            context = group if group and (in_group or _paired(parts)) else None
            lines = [_line(metric, part, context) for part in parts[:_LIMIT - len(result)]]
            if all(line == _UNKNOWN for line in lines):
                in_group = False
            result.extend(lines)
            continue
        else:
            continue
        if len(result) < _LIMIT:
            result.append(rendered)
    return result or None
