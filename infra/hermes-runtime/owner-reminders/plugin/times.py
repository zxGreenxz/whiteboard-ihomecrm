"""Owner reminder times. All calendar calculations use fixed Vietnamese time."""

import re
import unicodedata
from calendar import monthrange
from datetime import date, datetime, time, timedelta, timezone


_VN = timezone(timedelta(hours=7))
_EPOCH = datetime(1970, 1, 1, 7, tzinfo=_VN)
_DAY = 86400
_WEEK = ("Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ Nhật")
_ISO_DAY = r"[0-9]{4}-[0-9]{2}-[0-9]{2}"
_STAMP = re.compile(
    rf"{_ISO_DAY}[t ][0-9]{{2}}:[0-9]{{2}}(?::[0-9]{{2}})?"
    r"(?:z|[+-](?:(?:0[0-9]|1[0-3]):[0-5][0-9]|14:00))?"
)
_DATE = (
    rf"(?:hôm nay|nay|(?:ngày )?(?:mai|kia|mốt)|{_ISO_DAY}|"
    r"(?:ngày )?[0-9]{1,2}/[0-9]{1,2}/[0-9]{4}|"
    r"ngày [0-9]{1,2} tháng [0-9]{1,2} năm [0-9]{4}|"
    r"(?:thứ (?:hai|ba|tư|năm|sáu|bảy|[2-7])|chủ nhật) tuần (?:này|sau))"
)
_CLOCK = re.compile(
    r"([0-9]{1,2})(?::([0-9]{2})|h([0-9]{2})?| giờ(?: ([0-9]{1,2}) phút)?)"
    r"(?: (sáng|trưa|chiều|tối))?"
)
_QUIET = re.compile(r"((?:[01][0-9]|2[0-3]):[0-5][0-9])-((?:[01][0-9]|2[0-3]):[0-5][0-9])")


def _local(at: int) -> datetime:
    if type(at) is not int or at < 0:
        raise ValueError("invalid_epoch")
    try:
        return _EPOCH + timedelta(seconds=at)
    except OverflowError:
        raise ValueError("invalid_epoch") from None


def show(at: int) -> str:
    local = _local(at)
    stamp = local.strftime("%d/%m/%Y %H:%M:%S" if local.second else "%d/%m/%Y %H:%M")
    return f"{_WEEK[local.weekday()]}, {stamp} (giờ Việt Nam)"


def _calendar_day(text: str, today: date) -> date:
    if text in ("nay", "hôm nay"):
        return today
    if " tuần " in text:
        weekday, week = text.split(" tuần ")
        index = int(weekday[-1]) - 2 if weekday[-1].isdigit() else _WEEK.index(weekday.title())
        return today + timedelta(days=index - today.weekday() + (7 if week == "sau" else 0))
    short = text.removeprefix("ngày ")
    if short in {"mai", "kia", "mốt"}:
        return today + timedelta(days=1 if short == "mai" else 2)
    if "-" in text:
        return date.fromisoformat(text)
    day, month, year = map(int, re.findall(r"[0-9]+", text))
    return date(year, month, day)


def _clock(text: str) -> tuple[int, int]:
    match = _CLOCK.fullmatch(text.removeprefix("lúc "))
    if not match:
        raise ValueError("invalid_due")
    hour, colon, compact, spoken, period = match.groups()
    h, minute = int(hour), int(colon or compact or spoken or "0")
    if h > 23 or minute > 59:
        raise ValueError("invalid_due")
    if period:
        if ((period == "sáng" and 1 <= h <= 11) or (period == "trưa" and h in (11, 12))
                or (period == "chiều" and 13 <= h <= 18) or (period == "tối" and 18 <= h <= 23)):
            return h, minute
        if (period == "chiều" and 1 <= h <= 6) or (period == "tối" and 6 <= h <= 11):
            return h + 12, minute
        raise ValueError("ambiguous_hour")
    if not (colon or compact) and 1 <= h <= 12:
        raise ValueError("ambiguous_hour")
    return h, minute


def parse_due(value: str, now: int) -> int:
    """Parse one complete time expression. Never infer tomorrow from a past time."""
    local = _local(now)
    if not isinstance(value, str) or len(value) > 160 or not value.isprintable():
        raise ValueError("invalid_due")
    text = " ".join(unicodedata.normalize("NFC", value).lower().split())
    duration = r"([1-9][0-9]{0,8}) (phút|giờ|tiếng|ngày)"
    delay = re.fullmatch("sau " + duration, text) or re.fullmatch(duration + " nữa", text)
    if delay:
        unit = {"phút": 60, "giờ": 3600, "tiếng": 3600, "ngày": _DAY}[delay[2]]
        due = now + int(delay[1]) * unit
        _local(due)
        return due
    if _STAMP.fullmatch(text):
        try:
            target = datetime.fromisoformat(text.upper().replace("Z", "+00:00"))
            target = target.astimezone(_VN) if target.tzinfo else target.replace(tzinfo=_VN)
        except (ValueError, OverflowError):
            raise ValueError("invalid_due") from None
    else:
        first = re.fullmatch(rf"(?:(sáng|trưa|chiều|tối) )?({_DATE}) (.+)", text)
        last = re.fullmatch(rf"(.+?) ({_DATE})", text)
        if first:
            day, clock = first[2], first[3]
            if first[1]:
                clock += " " + first[1]
        elif last:
            day, clock = last[2], last[1]
        else:
            day, clock = "hôm nay", text
        hour, minute = _clock(clock)
        try:
            target = datetime.combine(_calendar_day(day, local.date()), time(hour, minute, tzinfo=_VN))
        except (ValueError, OverflowError):
            raise ValueError("invalid_due") from None
    due = int((target - _EPOCH).total_seconds())
    if due <= now:
        raise ValueError("due_not_future")
    return due


def in_quiet(at: int, quiet: str) -> bool:
    """A half-open interval in local time, possibly spanning midnight."""
    local = _local(at)
    if quiet == "":
        return False
    match = _QUIET.fullmatch(quiet) if isinstance(quiet, str) else None
    if not match or match[1] == match[2]:
        raise ValueError("invalid_quiet")
    start, end = match.groups()
    current = local.strftime("%H:%M")
    if start < end:
        return start <= current < end
    return current >= start or current < end


def _rule_date(value: str) -> date:
    if isinstance(value, str) and re.fullmatch(_ISO_DAY, value):
        try:
            return date.fromisoformat(value)
        except ValueError:
            pass
    raise ValueError("invalid_rule_date")


def _month_day(rule: dict, length: int) -> int | None:
    if rule["day"] <= length:
        return rule["day"]
    return length if rule["missing"] == "last" else None


def normalize_rule(rule: dict | None, anchor: int) -> dict:
    """Validate a whole series including its first occurrence, without moving it."""
    first = _local(anchor).date()
    if rule is None or rule == {}:
        return {}
    allowed = {"daily": set(), "weekly": {"weekdays"}, "workdays": set(), "monthly": {"day", "missing"}}
    kind = rule.get("kind") if isinstance(rule, dict) else None
    if not isinstance(kind, str) or kind not in allowed or rule.keys() - allowed[kind] - {"kind", "until", "exclude"}:
        raise ValueError("invalid_rule")
    result = {"kind": kind}
    if "until" in rule:
        if _rule_date(rule["until"]) < first:
            raise ValueError("invalid_rule_until")
        result["until"] = rule["until"]
    if "exclude" in rule or kind == "workdays":
        excluded = rule.get("exclude")
        if not isinstance(excluded, list) or len(excluded) > 4096:
            raise ValueError("invalid_exclude")
        dates = {_rule_date(item).isoformat() for item in excluded}
        if first.isoformat() in dates:
            raise ValueError("invalid_anchor")
        result["exclude"] = sorted(dates)
    if kind == "workdays" and first.isoweekday() > 5:
        raise ValueError("invalid_anchor")
    if kind == "weekly":
        days = rule.get("weekdays")
        if not isinstance(days, list) or not 1 <= len(days) <= 7 or any(type(d) is not int or not 1 <= d <= 7 for d in days):
            raise ValueError("invalid_weekdays")
        if first.isoweekday() not in days:
            raise ValueError("invalid_anchor")
        result["weekdays"] = sorted(set(days))
    if kind == "monthly":
        day = rule.get("day")
        if type(day) is not int or not 1 <= day <= 31:
            raise ValueError("invalid_month_day")
        result["day"] = day
        if day > 28 or "missing" in rule:
            if rule.get("missing") not in ("skip", "last"):
                raise ValueError("invalid_missing_policy")
            result["missing"] = rule["missing"]
        if first.day != _month_day(result, monthrange(first.year, first.month)[1]):
            raise ValueError("invalid_anchor")
    return result


def _seek(anchor: int, rule: dict, cutoff: int, direction: int) -> int | None:
    if type(cutoff) is not int:
        raise ValueError("invalid_epoch")
    rule = normalize_rule(rule, anchor)
    if not rule:
        eligible = anchor > cutoff if direction == 1 else anchor <= cutoff
        return anchor if eligible else None
    first = _local(anchor).date().toordinal()
    last = _rule_date(rule["until"]).toordinal() if "until" in rule else date.max.toordinal()
    excluded = set(rule.get("exclude", []))
    weekdays = (1, 2, 3, 4, 5) if rule["kind"] == "workdays" else rule.get("weekdays")
    # Jump directly to the cutoff date at the anchor's time of day. Missing
    # month days skip that month. Only explicit exclusions need further jumps.
    ordinal = first + (cutoff - anchor) // _DAY
    ordinal = max(first, ordinal + 1) if direction == 1 else min(last, ordinal)
    while first <= ordinal <= last:
        current = date.fromordinal(ordinal)
        if weekdays:
            offset = min((d - current.isoweekday()) * direction % 7 for d in weekdays)
            ordinal += offset * direction
        elif rule["kind"] == "monthly":
            length = monthrange(current.year, current.month)[1]
            day = _month_day(rule, length)
            if day is None or (day - current.day) * direction < 0:
                ordinal += length - current.day + 1 if direction == 1 else -current.day
                continue
            ordinal += day - current.day
        if not first <= ordinal <= last:
            break
        if date.fromordinal(ordinal).isoformat() not in excluded:
            return anchor + (ordinal - first) * _DAY
        ordinal += direction
    return None


def next_due(anchor: int, rule: dict, after: int) -> int | None:
    """First occurrence strictly after the cutoff."""
    return _seek(anchor, rule, after, 1)


def previous_due(anchor: int, rule: dict, at: int) -> int | None:
    """Last occurrence at or before the cutoff."""
    return _seek(anchor, rule, at, -1)
