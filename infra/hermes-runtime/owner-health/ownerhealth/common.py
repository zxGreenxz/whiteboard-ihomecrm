"""Types, deadlines and validation shared by the isolated owner health service."""
import datetime as dt
import json
import re

VN = dt.timezone(dt.timedelta(hours=7))
ORIGINS = frozenset("https://mcp" + shard + ".coros.com" for shard in ("us", "eu", "cn"))
NO_MORE_THAN = 7
MAX_OUTPUT = 16384

class Stop(Exception):
    """Only short, fixed reasons may leave the private process."""
    def __init__(self, reason: str = "refused"):
        if not re.fullmatch("[a-z_]{1,35}", reason):
            reason = "refused"
        super().__init__(reason)

def need(test, reason="refused"):
    if not test:
        raise Stop(reason)

def unique_map(pairs):
    obj = dict(pairs)
    need(len(obj) == len(pairs), "malformed")
    return obj

def strict_json(data):
    out = None
    try:
        out = json.loads(data, object_pairs_hook=unique_map,
                         parse_constant=lambda _n: need(False,"malformed"))
    except (TypeError, ValueError, UnicodeError, RecursionError):
        pass
    need(type(out) is dict, "malformed")
    return out

def today():
    return dt.datetime.now(VN).date()

def calendar_day(text, now):
    need(type(text) is str and bool(re.fullmatch("[0-9]{4}-[0-9]{2}-[0-9]{2}", text)), "date")
    actual = None
    try:
        actual = dt.date.fromisoformat(text)
    except ValueError:
        pass
    need(actual is not None and type(now) is dt.date and 0 <= (now-actual).days < NO_MORE_THAN, "date")
    return actual
