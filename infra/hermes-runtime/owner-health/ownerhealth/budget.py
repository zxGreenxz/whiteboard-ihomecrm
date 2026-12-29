"""Daily counts only. Persist no question, identity, selected report or answer."""
from datetime import date, datetime, timedelta
import json
import time

from .common import need, strict_json, VN
from .credentials import _directory, _read, write_private

CHANNELS = ("app", "zalo")
MAX_DAILY = 60
BURST = 6
_FILENAME = "counts.json"


def _validate(value):
    need(type(value) is dict and set(value) == {"days", "recent"}, "storage")
    days, recent = value["days"], value["recent"]
    need(type(days) is dict and len(days) <= 7 and type(recent) is list and len(recent) <= BURST, "storage")
    need(all(type(t) is int and t >= 0 for t in recent) and recent == sorted(recent), "storage")
    for key, counts in days.items():
        need(date.fromisoformat(key).isoformat() == key and type(counts) is dict
             and set(counts) in (set(CHANNELS), {*CHANNELS, "admin"})
             and all(type(v) is int and v >= 0 for v in counts.values())
             and sum(counts.values()) <= MAX_DAILY, "storage")
    return value


class Budget:
    def __init__(self, directory, *, clock=time.time):
        self.directory = directory
        self.clock = clock
        self.data = {"days": {}, "recent": []}
        if directory is not None:
            with _directory(directory) as parent:
                try:
                    raw = _read(parent, _FILENAME)
                except FileNotFoundError:
                    return
                self.data = _validate(strict_json(raw))

    def counts(self):
        day = datetime.fromtimestamp(self.clock(), VN).date()
        return self.data["days"].get(day.isoformat(), dict.fromkeys(CHANNELS, 0)).copy()

    def claim(self, channel):
        need(type(channel) is str and channel in (*CHANNELS, "admin"), "denied")
        now = int(self.clock())
        day = datetime.fromtimestamp(now, VN).date()
        days = self.data["days"]
        need(all(day.isoformat() >= d for d in days), "clock")
        days = {d: v for d, v in days.items() if d > (day - timedelta(days=7)).isoformat()}
        counts = days[day.isoformat()] = days.get(day.isoformat(), dict.fromkeys(CHANNELS, 0)).copy()
        recent = [t for t in self.data["recent"] if t > now - 60]
        need(not recent or recent[-1] <= now, "clock")
        need(len(recent) < BURST and sum(counts.values()) < MAX_DAILY, "rate_limit")
        counts[channel] = counts.get(channel, 0) + 1
        value = _validate({"days": days, "recent": recent + [now]})
        if self.directory is not None:
            write_private(self.directory, _FILENAME, json.dumps(value).encode("ascii"), replace=True)
        # No refund on cancellation, exception, cache hit or an unreadable result.
        self.data = value
