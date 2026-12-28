"""Offline comparison of *previewed* daily totals. No device access or storage."""
from datetime import date, datetime, timedelta, timezone
import json
from zoneinfo import ZoneInfo

_LIMITS = {"steps": 200_000, "asleep_minutes_on_wake_day": 1_500}
_SOURCES = {"mi_fitness": "Mi Fitness", "apple_watch": "Apple Watch",
            "apple_total": "Sức khỏe Apple (tổng đã gộp)", "coros_apple": "COROS qua Apple"}
_MISSING = "Không có dữ liệu hoặc chưa được phép"
_FIELDS = {"v", "day", "zone", "metric", "source", "revision", "as_of", "op"}


def _require(ok):
    if not ok:
        raise ValueError("Không thể đối chiếu mẫu")


def _unique(items):
    obj = dict(items)
    _require(len(obj) == len(items))
    return obj


def _utc(value):
    _require(type(value) is datetime and value.utcoffset() is not None)
    return value.astimezone(timezone.utc)


class Comparison:
    """Single-user, single-thread, fixed source selections. No default grants."""

    def __init__(self, *, now, zone, choices, direct):
        self._clock = self._opened = _utc(now)
        _require(isinstance(zone, ZoneInfo) and bool(zone.key))
        self._zone = zone
        self._today = now.astimezone(zone).date()
        self._choices = {}
        self._rows = {}
        _require(type(direct) is set and type(choices) is list and 1 <= len(choices) <= 14)
        for metric, day in direct:
            self._check_key(metric, day)
        for metric, day, source in choices:
            self._check_key(metric, day)
            key = (metric, day)
            _require(type(source) is str and source in _SOURCES and key not in self._choices)
            _require(key not in direct)
            # An Apple total cannot be certified free of COROS mirrors.
            _require(not direct or source in {"mi_fitness", "apple_watch"})
            self._choices[key] = source

    def _check_key(self, metric, day):
        _require(type(metric) is str and metric in _LIMITS and type(day) is date)
        _require(0 <= (self._today - day).days < 7)

    def revoke(self):
        self._rows.clear()
        self._choices.clear()

    def _advance(self, now):
        current = _utc(now)
        if current < self._clock or current - self._opened >= timedelta(hours=24):
            self.revoke()
        _require(self._choices)
        self._clock = current

    def accept(self, raw, *, now):
        """Replace one day, or forget its value and keep a revision tombstone."""
        self._advance(now)
        _require(type(raw) is bytes and 0 < len(raw) <= 512)
        try:
            data = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique)
            _require(type(data) is dict and data["op"] in ("replace", "delete"))
            delete = data["op"] == "delete"
            _require(set(data) == (_FIELDS if delete else _FIELDS | {"value"}))
            _require(type(data["v"]) is int and data["v"] == 1 and data["zone"] == self._zone.key)
            day = date.fromisoformat(data["day"])
            _require(day.isoformat() == data["day"])
            key = data["metric"], day
            _require(data["source"] == self._choices[key])
            revision = data["revision"]
            _require(type(revision) is int and 1 <= revision <= 2**53 - 1)
            exported = _utc(datetime.fromisoformat(data["as_of"]))
            local = exported.astimezone(self._zone)
            _require(local.isoformat(timespec="seconds") == data["as_of"])
            _require(self._opened <= exported <= self._clock and day <= local.date())
            value = data.get("value")
            _require(delete or (type(value) is int and 0 < value <= _LIMITS[key[0]]))
        except (TypeError, KeyError, ValueError, OverflowError, RecursionError):
            raise ValueError("Không thể đối chiếu mẫu") from None

        previous = self._rows.get(key)
        row = revision, exported, value
        if previous == row:
            return False
        if previous:
            _require(revision > previous[0] and exported >= previous[1])
        self._rows[key] = row
        return True

    def preview(self, metric, day, *, now, state):
        """For an unlocked local preview only. Missing and locked hide prior values."""
        self._advance(now)
        self._check_key(metric, day)
        key = (metric, day)
        _require(key in self._choices and state in ("ready", "locked", "empty", "offline"))
        row = self._rows.get(key)
        if state != "ready" or not row or row[2] is None:
            return None, _MISSING
        _, exported, value = row
        local = exported.astimezone(self._zone)
        source = _SOURCES[self._choices[key]]
        when = f"tính đến {local:%H:%M}" if local.date() == day else f"đối chiếu lúc {local:%d/%m %H:%M}"
        return value, f"{day.isoformat()} · {source} · {when} ({local:%z})"
