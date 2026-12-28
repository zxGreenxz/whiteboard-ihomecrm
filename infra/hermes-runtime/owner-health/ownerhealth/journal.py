"""Private grant notice and 50 most recent attempts. No tokens, names or readings."""
from copy import deepcopy
from datetime import datetime
import json
import math
import time

from .catalog import METRICS
from .common import need, strict_json, VN
from .credentials import _directory, _read, write_private


_FILE = "audit.json"
_PHASES = {"pairing", "session", "access", "blocked", "sign_in", "retry_failed"}
_CODES = {"pending", "ok", "unconfirmed", "partial", "cached", "unsupported", "no_data", "format",
          "error", "sign_in", "stopped", "expired", "unavailable", "shape"}
_LIMIT = 50


def _validate(data):
    need(type(data) is dict and set(data) == {"permission", "history"}, "storage")
    notice = data["permission"]
    if notice is not None:
        fields = {"region", "started", "expires", "phase"}
        need(type(notice) is dict and set(notice) in (fields, fields | {"renewal"})
             and notice["region"] in ("us", "cn", "eu") and notice["phase"] in _PHASES
             and type(notice["started"]) is int and 0 < notice["started"] < 2**35
             and (notice["expires"] is None or (
                 type(notice["expires"]) is int and 0 < notice["expires"] < 2**35)), "storage")
        if "renewal" in notice:
            r = notice["renewal"]
            need(type(r) is dict and set(r) == {"state", "n", "access"}
                 and r["state"] in ("ready", "rotating", "uncertain", "degraded", "blocked")
                 and type(r["n"]) is int and 0 <= r["n"] < 2**40
                 and type(r["access"]) is int and 0 < r["access"] < 2**35
                 and notice["expires"] is not None, "storage")
    need(type(data["history"]) is list and len(data["history"]) <= _LIMIT, "storage")
    for entry in data["history"]:
        need(type(entry) is dict and set(entry) == {"at", "channel", "metrics", "code"}
             and type(entry["at"]) is int and 0 < entry["at"] < 2**35
             and entry["channel"] in ("zalo", "app", "admin") and entry["code"] in _CODES
             and type(entry["metrics"]) is list and 1 <= len(entry["metrics"]) <= 3
             and all(type(m) is str and m in METRICS for m in entry["metrics"]), "storage")
    return data


class Journal:
    def __init__(self, directory, *, clock=time.time):
        self.directory, self.clock = directory, clock
        self._data = {"permission": None, "history": []}
        if directory is not None:
            with _directory(directory) as parent:
                try:
                    raw = _read(parent, _FILE)
                except FileNotFoundError:
                    return
                self._data = _validate(strict_json(raw))

    def _write(self, **updates):
        value = _validate(self._data | updates)
        if self.directory is not None:
            write_private(self.directory, _FILE, json.dumps(value).encode("ascii"), replace=True)
        self._data = value

    @property
    def notice(self):
        return deepcopy(self._data["permission"])

    @property
    def expired(self):
        n = self.notice
        return bool(n and n["expires"] is not None and n["expires"] <= self.clock())

    @property
    def can_forget(self):
        return self.expired or bool(self.notice and self.notice["phase"] == "retry_failed")

    def start(self, region):
        need(self.notice is None, "revoke_pending")
        self._write(permission={"region": region, "started": int(self.clock()),
                                "expires": None, "phase": "pairing"})

    def mark(self, phase, *, expires=None, renewal=None):
        n = self.notice
        need(n, "storage")
        if expires is not None:
            n["expires"] = math.ceil(expires)  # never authorize removal even a fraction early
        if renewal is not None:
            n["renewal"] = renewal
        n["phase"] = phase
        self._write(permission=n)

    def clear(self):
        self._write(permission=None)

    def history(self):
        return deepcopy(self._data["history"])[::-1]

    def begin(self, channel, metrics):
        record = dict(at=int(self.clock()), channel=channel, metrics=list(metrics), code="pending")
        self._write(history=(self._data["history"] + [record])[-_LIMIT:])

    def finish(self, code):
        previous = self._data["history"]
        need(previous and previous[-1]["code"] == "pending", "storage")
        self._write(history=previous[:-1] + [previous[-1] | {"code": code}])

    def expiry_date(self):
        n = self.notice
        if not n or n["expires"] is None:
            return None
        return datetime.fromtimestamp(n["expires"], VN).date().isoformat()
