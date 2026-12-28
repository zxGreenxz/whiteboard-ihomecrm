"""Offline COROS text fixtures only. No credential, transport, storage or agent tool."""

from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
import re
from zoneinfo import ZoneInfo


_SLEEP = "querySleepOverview"
_SPORT = "querySportRecords"
_DAILY = "queryDailyHealthData"
_LIMIT = 20
_DAY = r"[0-9]{4}-[0-9]{2}-[0-9]{2}"
_WINDOW = rf"{_DAY} (?:[01][0-9]|2[0-3]):[0-5][0-9]"
_DURATION = r"([0-9]{1,2})h ([0-9]{1,2})min"
_RATIO = r"([0-9]{1,3})%"
_NIGHT = re.compile(
    rf"Sleep Overview\n\n({_DAY})\nSleep Score: ([0-9]{{1,3}})\n"
    rf"Daily Sleep: {_DURATION} \(incl\. naps\)\nMain Sleep \(asleep\): {_DURATION}\n"
    rf"Deep Sleep Ratio: {_RATIO}\nLight Sleep Ratio: {_RATIO}\nREM Ratio: {_RATIO}\n"
    rf"Awake Time: ([0-9]{{1,4}}) min\nMain Sleep Window: ({_WINDOW}) - ({_WINDOW})\n"
    r"Naps Total: ([0-9]{1,4}) min"
)
_LIST = re.compile(rf"Sport Records — ({_DAY}) to ({_DAY}) \(([0-9]{{1,3}}) records\)")
_ITEM = re.compile(
    rf"([1-9][0-9]?)\. Sport\(([0-9]{{1,8}})\) — ({_DAY})\n"
    r"   Duration: ([0-9]{1,3}):([0-5][0-9]):([0-5][0-9]) \| Distance: ([0-9]{1,5})\.([0-9]{2}) km\n"
    r"   Average Pace: ([0-9]{1,3}):([0-5][0-9]) /km"
)


@dataclass(frozen=True, slots=True, repr=False)
class _Query:
    tool: str
    first: date
    last: date

    def arguments(self):
        if self.tool not in (_SLEEP, _SPORT, _DAILY):
            raise ValueError("not_permitted")
        args = {"startDate": self.first.strftime("%Y%m%d"), "endDate": self.last.strftime("%Y%m%d")}
        if self.tool == _SPORT:
            args["limit"] = _LIMIT
        if self.tool == _DAILY:
            args["metrics"] = "steps"
        return args


@dataclass(frozen=True, slots=True, repr=False)
class Sleep:
    wake_day: date
    daily_minutes: int
    main_minutes: int
    nap_minutes: int


@dataclass(frozen=True, slots=True, repr=False)
class Activity:
    day: date
    sport_code: int
    seconds: int
    metres: int
    pace_seconds_per_km: int


@dataclass(frozen=True, slots=True, repr=False)
class Sample:
    status: str
    night: Sleep | None = None
    activities: tuple[Activity, ...] = ()


def _check(ok):
    if not ok:
        raise ValueError("unreadable")


def _minutes(h, m):
    _check(0 <= int(m) < 60)
    return int(h) * 60 + int(m)


def _instant(stamp, zone):
    local = datetime.fromisoformat(stamp).replace(tzinfo=zone)
    # The sample gives no offset to disambiguate a missing or repeated wall time.
    _check(local.utcoffset() == local.replace(fold=1).utcoffset())
    return local.astimezone(timezone.utc)


def _sleep(text, day, zone):
    match = _NIGHT.fullmatch(text)
    _check(match and match[1] == day.isoformat() == match[12][:10])
    ratios = [int(match[i]) for i in (7, 8, 9)]
    _check(int(match[2]) <= 100 and max(ratios) <= 100 and 99 <= sum(ratios) <= 101)
    daily, main = _minutes(match[3], match[4]), _minutes(match[5], match[6])
    nap, awake = int(match[13]), int(match[10])
    _check(0 < main <= daily <= 1440 and main + nap == daily)
    span = _instant(match[12], zone) - _instant(match[11], zone)
    _check(span == timedelta(minutes=main + awake) and span <= timedelta(days=1))
    return Sample("sample", night=Sleep(day, daily, main, nap))


def _sports(text, query):
    parts = text.split("\n\n")
    head = _LIST.fullmatch(parts[0])
    _check(head and head[1] == query.first.isoformat() and head[2] == query.last.isoformat())
    count = int(head[3])
    _check(count == len(parts) - 1 and count <= _LIMIT)
    rows = []
    for i, block in enumerate(parts[1:], 1):
        item = _ITEM.fullmatch(block)
        _check(item and int(item[1]) == i)
        day = date.fromisoformat(item[3])
        _check(query.first <= day <= query.last)
        seconds = int(item[4]) * 3600 + int(item[5]) * 60 + int(item[6])
        metres = int(item[7]) * 1000 + int(item[8]) * 10
        pace = int(item[9]) * 60 + int(item[10])
        _check(seconds > 0 and pace > 0)
        rows.append(Activity(day, int(item[2]), seconds, metres, pace))
    if count == _LIMIT:
        # Discard this page before splitting. A full day still may have more.
        return Sample("split_by_day" if query.first < query.last else "incomplete")
    # The documented example has no labelId. Never merge, count unique workouts,
    # or match records by sport code, location, name or an inferred timestamp.
    return Sample("no_activity_id" if rows else "no_records", activities=tuple(rows))


def _days(first, last):
    return (first + timedelta(days=i) for i in range((last - first).days + 1))


class Preview:
    """One explicitly selected account calendar. Nothing here authorizes a live read."""

    def __init__(self, first, last, *, account_zone, now, sleep=False, sports=False, steps=False):
        if (type(account_zone) not in (ZoneInfo, timezone) or type(now) is not datetime or now.utcoffset() is None
                or type(first) is not date or type(last) is not date or first.year < 1000
                or not 0 <= (last - first).days <= 6 or last > now.astimezone(account_zone).date()
                or any(type(flag) is not bool for flag in (sleep, sports, steps)) or not (sleep or sports or steps)):
            raise ValueError("selection_required")
        self._zone = account_zone
        self._pending = [_Query(_SLEEP, d, d) for d in _days(first, last)] if sleep else []
        if sports:
            self._pending.append(_Query(_SPORT, first, last))
        if steps:
            self._pending.append(_Query(_DAILY, first, last))

    def next_query(self):
        return self._pending[0] if self._pending else None

    def revoke(self):
        self._pending.clear()

    def consume(self, query, text):
        # No externally selected method/args, no stale or cross-preview sample.
        if not self._pending or query is not self._pending[0]:
            raise ValueError("not_permitted")
        self._pending.pop(0)
        if query.tool == _DAILY:
            return Sample("no_verified_format")
        if text is None:
            return Sample("missing")
        try:
            _check(type(text) is str and 0 < len(text) <= 16384)
            text = text.replace("\r\n", "\n").removesuffix("\n")
            if query.tool == _SLEEP:
                return _sleep(text, query.first, self._zone)
            _check(query.tool == _SPORT)
            result = _sports(text, query)
            if result.status == "split_by_day":
                self._pending[:0] = [_Query(_SPORT, d, d) for d in _days(query.first, query.last)]
            return result
        except (ValueError, OverflowError):
            # Never let the raw report reach exceptions, logs, or chat.
            return Sample("unreadable")
