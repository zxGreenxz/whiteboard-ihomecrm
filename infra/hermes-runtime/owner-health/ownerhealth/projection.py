"""Render numbers from an authorized COROS response without replaying its text.

Only the documented sleep and sport layouts have verified projections. The
remaining grammars are deliberately narrow hypotheses for labelled previews.
No fallback returns the original response, activity ID or a free-form field.
"""

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import re

from .catalog import METRICS
from .readings import parse_reading


_VN = timezone(timedelta(hours=7))
_NOTICE = "Chưa kiểm định dạng COROS. Hãy đối chiếu trong ứng dụng."
_MANUAL = " Nguồn là lần đo thủ công."
_MAX_LINES = 8


def _duration(minutes):
    return f"{minutes // 60} giờ {minutes % 60:02d} phút" if minutes >= 60 else f"{minutes} phút"


def _sleep(data, raw):
    # parse_reading has already validated every field, including both dates.
    lines = [f"Tổng thời gian ngủ {_duration(data['sleep_minutes'])}",
             f"Giấc chính {_duration(data['main_minutes'])}"]
    nap = data["nap_minutes"]
    lines.append("Chưa rõ thời gian ngủ ngắn" if nap is None else f"Ngủ ngắn {_duration(nap)}")
    score = re.search(r"Sleep Score: ([0-9]{1,3})\n", raw)
    stages = re.findall(r"Ratio: ([0-9]{1,3})%", raw)
    awake = re.search(r"Awake Time: ([0-9]{1,4}) min", raw)
    window = re.search(r"Main Sleep Window: ([0-9-]+) ([0-9:]{5}) - ([0-9-]+) ([0-9:]{5})", raw)
    if score and awake and len(stages) == 3:
        lines.extend([f"Điểm ngủ {int(score[1])}/100. Thức {int(awake[1])} phút",
                      f"Ngủ sâu {int(stages[0])}%, nông {int(stages[1])}%, REM {int(stages[2])}%"])
    if window:
        start, end = date.fromisoformat(window[1]), date.fromisoformat(window[3])
        lines.append(f"Khung giấc chính {window[2]}–{window[4]}")
        lines.append(f"Đêm {start:%d} rạng {end:%d/%m}" if start != end else f"Giấc chính ngày {end:%d/%m}")
    return lines


def _sessions(rows, raw):
    lines = [f"Có {len(rows)} buổi tập"]
    if len(rows) >= _MAX_LINES:
        lines[0] += f". Hiển thị {_MAX_LINES - 1} buổi đầu"
    blocks = raw.split("\n\n")
    for i, row in enumerate(rows[:_MAX_LINES - 1], 1):
        seconds, metres = row["seconds"], row["metres"]
        distance = "chưa có quãng đường" if metres is None else f"{metres} m"
        pace = re.search(r"Average Pace: ([0-9]{1,3}:[0-9]{2}) /km", blocks[i])
        speed = f" · {pace[1]} phút/km" if pace else ""
        lines.append(f"Buổi {i} · {seconds // 3600:02d}:{seconds // 60 % 60:02d}:{seconds % 60:02d} · {distance}{speed}")
    return lines


# Each scalar has a fixed unit, representation and sanity bound. These are
# format checks, not medical interpretations or clinical thresholds.
_UNITS = {
    "step": ("", " bước", 1, 200000, False),
    "kcal": ("kcal", " kcal", 0, 50000, True),
    "km": ("km", " km", 0, 2000, True),
    "m": ("m", " m", 0, 999999, False),
    "bpm": ("bpm", " nhịp/phút", 1, 300, False),
    "ms": ("ms", " ms", 1, 1000, True),
    "brpm": ("brpm", " lần/phút", 1, 150, True),
    "kg": ("kg", " kg", 1, 500, True),
    "bmi": ("", "", 1, 150, True),
    "percent": ("%", "%", 0, 100, True),
    "oxygen": ("%", "%", 1, 100, True),
    "vo2": ("ml/kg/min", " ml/kg/phút", 1, 200, True),
    "score": ("", "", 0, 100, True),
    "load": ("", "", 0, 99999, True),
    "ratio": ("", "", 0, 100, True),
    "count": ("", "", 0, 100, False),
}
_HEART = {
    "average heart rate": ("Nhịp tim trung bình", "bpm"),
    "minimum heart rate": ("Nhịp tim thấp nhất", "bpm"),
    "maximum heart rate": ("Nhịp tim cao nhất", "bpm"),
    "resting heart rate": ("Nhịp tim nghỉ", "bpm"),
}
_CHECK = {
    "heart rate": ("Nhịp tim", "bpm"),
    "hrv": ("HRV", "ms"),
    "stress": ("Căng thẳng", "score"),
    "respiratory rate": ("Nhịp thở", "brpm"),
    "spo2": ("SpO₂", "oxygen"),
}
_STAGES = {
    "deep sleep": ("Ngủ sâu", "minutes"),
    "light sleep": ("Ngủ nông", "minutes"),
    "rem sleep": ("Ngủ REM", "minutes"),
    "awake time": ("Thức", "minutes"),
}
_FIELDS = {
    "steps": {"steps": ("Số bước", "step"),
              "calories": ("Năng lượng tiêu hao", "kcal"),
              "distance": ("Quãng đường", "distance"),
              "exercise time": ("Thời gian vận động", "minutes")},
    "heart_rate": _HEART,
    "stress": {"average stress": ("Căng thẳng trung bình", "score"),
               "level": ("Mức căng thẳng COROS", "level"),
               **{f"stress level {i}": (f"Căng thẳng mức {i}", "minutes") for i in range(1, 5)}},
    "weight": {"weight": ("Cân nặng", "kg"), "bmi": ("BMI", "bmi")},
    "daily_sleep": {"daily sleep": ("Tổng thời gian ngủ", "minutes"),
                    "main sleep": ("Giấc chính", "minutes"), "naps": ("Ngủ ngắn", "minutes")},
    "sleep_stages": _STAGES,
    "sleep_hrv": {"average hrv": ("HRV trung bình khi ngủ", "ms"), "hrv": _CHECK["hrv"],
                  "normal range": ("Khoảng tham chiếu của COROS", "hrv_range")},
    "health_check": _CHECK,
    "heart_rate_series": {"heart rate": _CHECK["heart rate"],
                          "average heart rate": _HEART["average heart rate"]},
    "stress_series": {"stress": _CHECK["stress"], "average stress": ("Căng thẳng trung bình", "score")},
    "recovery": {"recovery": ("Hồi phục", "percent"),
                 "level": ("Mức hồi phục COROS", "level"),
                 "time to full recovery": ("Dự kiến hồi phục hoàn toàn sau", "recovery_time")},
    "training_load": {"training load": ("Tải tập 7 ngày gần nhất", "load"),
                      "short-term load": ("Tải ngắn hạn", "load"),
                      "long-term load": ("Tải dài hạn", "load"),
                      "load ratio": ("Tỷ lệ tải", "ratio")},
    "fitness": {"vo2 max": ("VO₂ max", "vo2"), "running level": ("Trình độ chạy", "score"),
                "level": ("Mức thể lực COROS", "level"),
                "threshold heart rate": ("Nhịp tim ngưỡng", "bpm"),
                "threshold pace": ("Nhịp độ ngưỡng", "pace"),
                "base fitness": ("Thể lực nền", "load"), "training load": ("Tải tập", "load")},
    "training_schedule": {"scheduled workouts": ("Số buổi dự kiến", "count"),
                          "completed workouts": ("Số buổi đã hoàn thành", "count")},
}
_SERIES = frozenset({"health_check", "sleep_hrv", "heart_rate_series", "stress_series", "weight"})
_CLOCK = re.compile(r"([01][0-9]|2[0-3]):([0-5][0-9]) ")
_SCALAR = re.compile(r"([0-9]{1,6})(?:\.([0-9]{1,2}))? ?([a-z/%]*)")
_LEVELS = {"low": "thấp", "normal": "bình thường", "moderate": "vừa",
           "medium": "trung bình", "high": "cao", "very high": "rất cao"}
_DAY_HEADERS = ("Daily Health Data", "Daily Health Summary")
_HEADERS = {
    "steps": (*_DAY_HEADERS, "Steps"),
    "heart_rate": (*_DAY_HEADERS, "Heart Rate"),
    "stress": (*_DAY_HEADERS, "Stress"),
    "weight": (*_DAY_HEADERS, "Weight History"),
    "daily_sleep": (*_DAY_HEADERS, "Daily Sleep"),
    "sleep_stages": ("Sleep Stages",),
    "sleep_hrv": ("Sleep HRV", "Sleep HRV Overview"),
    "health_check": ("Health Check", "Health Checks", "Health Check Time Series"),
    "heart_rate_series": ("Heart Rate Time Series", "Heart Rate Time Series (bpm)"),
    "stress_series": ("Stress Time Series",),
    "fitness": ("EvoLab", "EvoLab Overview", "Fitness Overview"),
    "training_load": ("EvoLab", "Training Load", "Training Load Assessment"),
    "recovery": ("EvoLab", "Recovery", "Recovery Status"),
    "training_schedule": ("Training Schedule",),
    "sleep": ("Sleep Overview",),
    "sports": ("Sport Records",),
}
_DATE_LIKE = re.compile(
    r"(?<![0-9])[0-9]{8}(?![0-9])|[0-9]{4} *[-/.] *[0-9]{1,2} *[-/.] *[0-9]{1,2}"
    r"|[0-9]{1,2} *[-/.] *[0-9]{1,2} *[-/.] *[0-9]{4}"
    r"|(?<![0-9])(?:0?[1-9]|[12][0-9]|3[01])/(?:0?[1-9]|1[0-2])(?![0-9])"
    r"|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* +[0-9]", re.I | re.ASCII)
_PRIVATE = re.compile(
    r"\b(?:name|address|user|device|gps|location|latitude|longitude|coordinates|route|token|id|labelid|userid|"
    r"bearer|secret|email|password|ignore|system|prompt|instructions?|crm|assistant|https?|url|note|cursor)\b",
    re.I | re.ASCII)
_EXTRA = re.compile(r"[A-Za-z][A-Za-z _()-]{0,48}(?:: [A-Za-z0-9%(). _-]{1,60})?")
_HOUR = re.compile(r"([01][0-9]|2[0-3])(?::00)?(?: *\| *|: +| +)(.+)")
_RANGE_TITLE = re.compile(
    r"(.{1,48}) — ([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{8}) to "
    r"([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{8}) \((0|[1-9][0-9]{0,3}) "
    r"(days?|records?|entry|entries|measurements?|samples?|(?:data )?points?|"
    r"checks?|sessions?|workouts?|readings?|results?|values?)\)", re.I | re.ASCII)


def _range_title(metric, row):
    """Keep a closed title and count noun. Dates are checked by the caller."""
    match = _RANGE_TITLE.fullmatch(row)
    if match and match[1].isascii():
        for title in _HEADERS[metric]:
            if match[1].lower() == title.lower():
                return title, match[2], match[3], match[4], match[5].lower()
    return None


def _body(metric, day, text):
    if (type(metric) is not str or metric not in METRICS or type(day) is not date
            or day > datetime.now(_VN).date() or type(text) is not str or not 0 < len(text) <= 16384):
        return None
    raw = text.replace("\r\n", "\n").removesuffix("\n")
    if raw.endswith("\n") or any(not c.isprintable() and c != "\n" for c in raw):
        return None
    return raw


def _rows(metric, day, raw):
    """Accept a dated group only when both boundaries and any row date match."""
    rows = [line.strip(" ") for line in raw.split("\n") if line.strip(" ")]
    if not rows or len(rows) > 1442:
        return None
    dates = (day.isoformat(), day.isoformat().replace("-", ""))
    span = _range_title(metric, rows[0])
    if span:
        _, start, end, count, noun = span
        if (start not in dates or end not in dates or count == "0"
                or (noun in ("day", "days") and count != "1")):
            return None
        rows = rows[1:]
    elif rows[0].lower() in (s.lower() for s in _HEADERS[metric]):
        rows = rows[1:]
    if not rows:
        return None
    stamp = rows[0].removeprefix("Date: ")
    if stamp in dates:
        rows = rows[1:]
    if not rows or any(_DATE_LIKE.search(s) for s in rows):
        return None
    return rows, span is not None or stamp in dates


def _grid(line):
    """One fully aligned hour. Summarize observed extrema, never impute gaps."""
    match = _HOUR.fullmatch(line)
    if not match or ("|" in match[2] and "," in match[2]):
        return None
    cells = ([item.strip() for item in re.split("[|,]", match[2])]
             if "|" in match[2] or "," in match[2] else match[2].split())
    if len(cells) != 60:
        return None
    values = []
    occupied = 0
    for slot in cells:
        if slot in ("-", "--"):
            continue
        occupied += 1
        for sample in slot.split("/"):
            bpm = re.fullmatch(r"([1-9][0-9]{0,2})(?:\+[0-5]?[0-9])?", sample)
            if not bpm or int(bpm[1]) > 300:
                return None
            values.append(int(bpm[1]))
    hour = int(match[1])
    if not values:
        return hour, None
    return hour, (f"{hour:02d}:00–{hour:02d}:59 · {occupied} phút có mẫu, "
                  f"{min(values)}–{max(values)} nhịp/phút")


def _format(kind, value):
    if kind == "level":
        if value in _LEVELS:
            return _LEVELS[value], None
        kind = "score"
    if kind == "step":
        value = value.removesuffix(" steps")
    if kind == "bmi":
        value = value.removesuffix(" kg/m2")
    if kind in ("step", "kcal", "load", "distance") and re.fullmatch(
            r"[1-9][0-9]{0,2},[0-9]{3}(?:\.[0-9]{1,2})?(?: ?(?:kcal|m))?", value):
        value = value.replace(",", "")
    if kind == "hrv_range":
        bounds = re.fullmatch(r"([0-9]{1,4}) ?[-–] ?([0-9]{1,4}) ms", value)
        if not bounds or not 0 < int(bounds[1]) <= int(bounds[2]) <= 1000:
            return None
        return f"{int(bounds[1])}–{int(bounds[2])} ms", None
    if kind in ("minutes", "recovery_time"):
        parts = re.fullmatch(r"(?:([0-9]{1,3})h )?([0-9]{1,4}) ?min", value)
        if not parts or (parts[1] is not None and int(parts[2]) >= 60):
            return None
        total = int(parts[1] or 0) * 60 + int(parts[2])
        return (_duration(total), total) if total <= (10080 if kind == "recovery_time" else 1440) else None
    if kind == "pace":
        pace = re.fullmatch(r"([0-9]{1,2}):([0-5][0-9]) /km", value)
        if not pace or int(pace[1]) + int(pace[2]) == 0:
            return None
        return f"{int(pace[1])}:{pace[2]} phút/km", None
    match = _SCALAR.fullmatch(value)
    if not match:
        return None
    if kind == "distance":
        kind = "km" if match[3] == "km" else "m"
    unit, suffix, low, high, fraction = _UNITS[kind]
    if (match[3] != unit and not (kind == "brpm" and match[3] == "breaths/min")) or (match[2] and not fraction):
        return None
    number = Decimal(match[1] + "." + (match[2] or ""))
    if not low <= number <= high:
        return None
    return format(number, "f").replace(".", ",") + suffix, number


def _consistent(metric, values):
    if metric == "heart_rate":
        low = values.get("minimum heart rate", 1)
        high = values.get("maximum heart rate", 300)
        return low <= values.get("average heart rate", low) <= high
    if metric == "daily_sleep":
        daily = values.get("daily sleep", 1440)
        main, naps = values.get("main sleep", 0), values.get("naps", 0)
        if len(values) == 3 and abs(main + naps - daily) > 1:
            return False
        return max(main, naps) <= daily and main + naps <= 1440
    if metric == "sleep_stages":
        return sum(values.values()) <= 1440
    if metric == "training_schedule":
        return values.get("completed workouts", 0) <= values.get("scheduled workouts", 100)
    return True


def _preview(metric, day, raw, today):
    parts = _rows(metric, day, raw)
    if not parts:
        return None
    rows, has_day = parts
    if not has_day and not (day == today and metric in ("fitness", "recovery", "training_load")):
        return None
    fields, rendered, values = _FIELDS[metric], {}, {}
    skipped, seen, hours = 0, set(), set()
    for line in rows:
        if line == "--":
            skipped += 1
            continue
        if metric == "heart_rate_series" and has_day:
            hour_row = _grid(line)
            if hour_row is not None:
                h, report = hour_row
                if h in hours:
                    return None
                hours.add(h)
                if report:
                    rendered[f"{h:02d}:00", "grid"] = report
                else:
                    skipped += 1
                continue
        if metric == "steps" and re.fullmatch(r"[0-9,]{1,7} steps", line):
            line = "Steps: " + line
        clock = _CLOCK.match(line) if metric in _SERIES else None
        at = clock[0] if clock else ""
        name, colon, value = line[len(at):].partition(": ")
        name, value = name.replace("₂", "2"), value.replace("–", "-").replace("²", "2")
        if name.lower() not in fields:
            # Ignore plain, unused provider fields. Reject mixed sections, data
            # of another kind, hidden text, identifiers and instruction markers.
            if (not has_day or not _EXTRA.fullmatch(line) or _PRIVATE.search(line)
                    or name.lower() in ("date", "day") or name.lower().startswith("no ")
                    or any(line.lower() == title.lower() for titles in _HEADERS.values() for title in titles)):
                return None
            skipped += 1
            continue
        if not colon or not name.isascii() or not value.isascii():
            return None
        label, kind = fields[name.lower()]
        if (at, label) in seen:
            return None
        seen.add((at, label))
        if value == "--":
            skipped += 1
            continue
        parsed = _format(kind, value.lower())
        if parsed is None:
            return None
        display, values[name.lower()] = parsed
        rendered[at, label] = f"{at}{label} {display}"
    if not rendered or not _consistent(metric, values):
        return None
    # Do not present a time series as a complete day or compute an unweighted
    # daily mean from samples taken at different rates.
    notice = _NOTICE + (_MANUAL if metric == "health_check" else "")
    lines = [notice + (f" Đã bỏ qua {skipped} dòng." if skipped else "")]
    if len(rendered) > _MAX_LINES - 1:
        lines.append(f"Có {len(rendered)} giá trị. Hiển thị {_MAX_LINES - 2} giá trị cuối.")
    ordered = sorted(rendered, key=lambda pair: pair[0])
    lines.extend(rendered[k] for k in ordered[-(_MAX_LINES - len(lines)):])
    return lines


def project(metric: str, day: date, text: str) -> dict | None:
    """Format a single selected day. None means unavailable or not safe to display."""
    raw = _body(metric, day, text)
    if not raw:
        return None
    if metric in ("sleep", "sports"):
        data = parse_reading(metric, day, text)
        if data is None:
            return None
        lines = _sleep(data, raw) if metric == "sleep" else _sessions(data["sessions"], raw)
        return {"verified": True, "lines": lines}
    lines = _preview(metric, day, raw, datetime.now(_VN).date())
    return None if not lines else {"verified": False, "lines": lines}


_FOCUS = {
    "resting_heart_rate": _HEART["resting heart rate"],
    "oxygen": _CHECK["spo2"],
    "respiration": _CHECK["respiratory rate"],
    "energy": _FIELDS["steps"]["calories"],
    "distance": _FIELDS["steps"]["distance"],
    "vo2max": _FIELDS["fitness"]["vo2 max"],
}


def focus(projection, field: str) -> dict | None:
    """Narrow the display to a requested field. Never fall back to siblings."""
    if (type(field) is not str or field not in _FOCUS or type(projection) is not dict
            or set(projection) != {"verified", "lines"} or type(projection["verified"]) is not bool):
        return None
    rows = projection["lines"]
    if (type(rows) is not list or not 1 <= len(rows) <= _MAX_LINES
            or not all(type(line) is str and 0 < len(line) < 140 for line in rows)):
        return None
    verified = projection["verified"]
    label, kind = _FOCUS[field]
    kinds = ("m", "km") if kind == "distance" else (kind,)
    result = []
    for line in rows:
        clock = _CLOCK.match(line) if field in ("oxygen", "respiration") else None
        at = clock[0] if clock else ""
        prefix = at + label + " "
        if not line.startswith(prefix):
            continue
        for unit in kinds:
            suffix = _UNITS[unit][1]
            if line.endswith(suffix):
                amount = line[len(prefix):-len(suffix)].replace(",", ".")
                parsed = _format(unit, amount + _UNITS[unit][0])
                if parsed is not None and line == prefix + parsed[0]:
                    result.append(line)
                    break
        else:
            return None
    if not result:
        return None
    manual = _MANUAL if field in ("oxygen", "respiration") else ""
    if not verified:
        base = _NOTICE + manual
        extra = re.fullmatch(re.escape(base) + r"(?: Đã bỏ qua [1-9][0-9]{0,3} dòng\.)?", rows[0])
        result.insert(0, rows[0] if extra else base)
    elif manual:
        result.insert(0, manual.strip())
    return {"verified": verified, "lines": result}


def no_data(metric: str, day: date, text: str) -> bool:
    """Recognize an explicit empty response, never a parse failure or a stale reading."""
    raw = _body(metric, day, text)
    if not raw or not raw.isascii():
        return False
    rows = [line.strip(" ") for line in raw.split("\n") if line.strip(" ")]
    if rows and rows[0].lower() in (s.lower() for s in _HEADERS[metric]):
        rows = rows[1:]
    dates = (day.isoformat(), day.isoformat().replace("-", ""))
    if len(rows) == 2 and rows[0].removeprefix("Date: ") in dates:
        rows = rows[1:]
    if len(rows) != 1:
        return False
    line = rows[0].lower().removesuffix(".")
    for stamp in (*dates, "the selected date", "the requested date"):
        if line.endswith(f" for {stamp}"):
            line = line.removesuffix(f" for {stamp}")
            break
    if metric == "sports" and line in ("no activities found", "no activity records found"):
        return True
    names = {s.lower().removesuffix(" data") for s in _HEADERS[metric]}
    if metric in ("sleep", "sports"):
        names.add("sleep" if metric == "sleep" else "activity")
    return any(line == f"no {prefix}data{end}" for prefix in ("", *(s + " " for s in names))
               for end in ("", " available", " found"))
