"""One root-only SSH exchange with the owner's local admin socket.

Run with python3 -I -B. Keep stdin open until the terminal JSON line.
A closed or nonempty input channel cancels the exchange. Never retry.
"""
from datetime import date, datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import select
import signal
import socket
import stat
import struct
import sys
import time
from urllib.parse import urlsplit


SOCK = Path("/run/hermes-owner-health/admin/health.sock")
SERVICE, GROUP = 13007, 13008
INPUT, OUTPUT, TTL = 2048, 65536, 330
PEER = struct.Struct("3i")
VN = timezone(timedelta(hours=7))
REGIONS = ("us", "eu", "cn")
METRICS = frozenset("""
steps heart_rate stress weight daily_sleep fitness recovery training_load sleep sleep_stages
sleep_hrv health_check heart_rate_series stress_series sports training_schedule
""".split())
_SIMPLE = {"status", "region", "pause", "history", "disconnect", "retry"}
_FLAGS = {"ok", "linked", "pairing", "stored", "allow_store", "clients", "enabled", "revoke_pending",
          "expired", "can_forget", "sign_in"}
_CODES = {"pending", "ok", "unconfirmed", "partial", "cached", "unsupported", "no_data", "format",
          "error", "sign_in", "stopped", "expired", "unavailable", "shape"}
_ERRORS = {"not_linked", "not_supported", "mi_not_linked", "malformed", "consent", "busy", "stopped",
           "already_linked", "rate_limit", "replay", "stale", "clarify", "storage", "expired", "date",
           "sign_in", "disabled", "revoke_pending", "approval", "unknown", "unavailable", "denied", "timeout"}


def _require(condition):
    if not condition:
        raise ValueError


def _unique(pairs):
    obj = dict(pairs)
    _require(len(obj) == len(pairs))
    return obj


def _decode(line, limit):
    _require(0 < len(line) <= limit and line.endswith(b"\n") and line.count(b"\n") == 1)
    body = line[:-1].removesuffix(b"\r")
    _require(b"\r" not in body)
    obj = json.loads(body.decode("utf-8"), object_pairs_hook=_unique,
                     parse_constant=lambda _: _require(False))
    _require(type(obj) is dict)
    return obj


def _encode(obj, limit):
    data = json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode() + b"\n"
    _require(len(data) <= limit)
    return data


def _date(value):
    _require(type(value) is str and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value))
    return date.fromisoformat(value)


def _command(line):
    obj = _decode(line, INPUT)
    op = obj.get("op")
    _require(type(op) is str)
    if op in _SIMPLE:
        _require(set(obj) == {"op"})
    elif op == "link":
        _require(set(obj) == {"op", "region", "zone", "keep", "accepted"})
        _require(obj["accepted"] is True and obj["zone"] == "Asia/Ho_Chi_Minh")
        _require(obj["region"] in REGIONS and obj["keep"] in ("session", "access", "renew"))
    elif op == "resume":
        _require(set(obj) == {"op", "accept_shared_uid"} and obj["accept_shared_uid"] is True)
    elif op == "forget":
        _require(set(obj) == {"op", "accepted", "statement"} and obj["accepted"] is True)
        _require(obj["statement"] in ("đã hết hạn", "đã tự rút trong ứng dụng COROS"))
    elif op == "shape":
        _require(set(obj) == {"op", "accepted", "metric", "day"} and obj["accepted"] is True)
        _require(type(obj["metric"]) is str and obj["metric"] in METRICS)
        _require(0 <= (datetime.now(VN).date() - _date(obj["day"])).days < 7)
    else:
        raise ValueError
    return obj


def _metrics(values, minimum, maximum):
    _require(type(values) is list and minimum <= len(values) <= maximum)
    _require(all(type(m) is str and m in METRICS for m in values) and len(set(values)) == len(values))


def _stamp(value):
    _require(type(value) is int and 0 < value < 2**35)


def _status(op, data, *, keep=None):
    names = _FLAGS | {"metrics", "account", "today", "expires"}
    if op == "link":
        names.add("protocol")
        _require(data.get("protocol") in ("server/discover", "initialize"))
        # A changed storage choice must not pass through as a successful link.
        _require(("renewal" in data) == (keep == "renew"))
    if op == "forget":
        names.add("local_only")
        _require(data.get("local_only") is True)
    if "renewal" in data:
        names.add("renewal")
        item = data["renewal"]
        # A lost grant can still have a pending local notice and no stored
        # credential. Keep the operator's revocation and recovery path usable.
        _require(op != "forget" and data.get("account") is not None)
        _require(type(item) is dict and set(item) == {"state", "access_expires"})
        _require(item["state"] in ("ready", "uncertain", "degraded", "blocked"))
        _date(item["access_expires"])
    _require(set(data) == names and all(type(data[k]) is bool for k in _FLAGS))
    _metrics(data["metrics"], 0, len(METRICS))
    if data["account"] is not None:
        account = data["account"]
        _require(type(account) is dict and set(account) == {"region", "since"} and account["region"] in REGIONS)
        _stamp(account["since"])
    if data["expires"] is not None:
        _date(data["expires"])
    counts = data["today"]
    _require(type(counts) is dict and set(counts) in ({"app", "zalo"}, {"app", "zalo", "admin"}))
    _require(all(type(n) is int and n >= 0 for n in counts.values()) and sum(counts.values()) <= 60)


# The helper is standalone. Permit only masked shapes, not arbitrary operator text.
_FIXED = {
    "chữ", "--", "Date: 0000-00-00", "0000-00-00", "00:00 0 0 0 …",
    "main sleep window: 0000-00-00 00:00 - 0000-00-00 00:00",
    "Sport Records — 0000-00-00 to 0000-00-00 (0 records)",
    "Daily Health Data", "Daily Health Summary", "Steps", "Heart Rate", "Stress", "Weight History",
    "Daily Sleep", "Sleep Stages", "Sleep HRV", "Sleep HRV Overview", "Health Check", "Health Checks",
    "Health Check Time Series", "Heart Rate Time Series", "Heart Rate Time Series (bpm)",
    "Stress Time Series", "EvoLab", "EvoLab Overview", "Fitness Overview", "Training Load",
    "Training Load Assessment", "Recovery", "Recovery Status", "Training Schedule", "Sleep Overview",
    "Sport Records",
}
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


_MASKED_RANGE = re.compile(
    r"0000-00-00 to 0000-00-00 \(0{1,4} (?:days?|records?|entry|entries|measurements?|"
    r"samples?|(?:data )?points?|checks?|sessions?|workouts?|readings?|results?|values?)\)")


def _health_value(value):
    return (value in _MASK_LEVELS or value in ("--", "chữ")
            or ("0" in value and re.fullmatch(r"[0a-zữ.,%:() /+-]{1,48}", value)
                and all(w == "chữ" or w in _MASK_UNITS for w in re.findall("[a-zữ]+", value))))


def _masked(row):
    _require(type(row) is str and 0 < len(row) <= 112)
    if row in _FIXED or re.fullmatch(
            r"Duration: 0{1,3}:00:00(?: \| Distance: 0{1,5}\.00 km)?|Average Pace: 0{1,3}:00 /km"
            r"|0{1,6}(?:,000)? steps", row):
        return
    title, span, dates = row.partition(" — ")
    if span:
        _require(title in _FIXED and title not in ("Sport Records", "Training Schedule")
                 and re.fullmatch("[A-Z][a-zA-Z ()]+", title) and _MASKED_RANGE.fullmatch(dates))
        return
    name, _, value = row.removeprefix("00:00 ").partition(": ")
    if name in ("scheduled workouts", "completed workouts"):
        _require(re.fullmatch(r"0{1,6}|--|chữ", value))
        return
    _require(_health_label(name) and _health_value(value))


def _terminal(op, data, *, keep=None):
    if data.get("ok") is False:
        errors = _ERRORS | ({"unsupported", "no_data", "format", "error"} if op == "shape" else set())
        _require(set(data) == {"ok", "error"} and data["error"] in errors)
        return
    _require(data.get("ok") is True)
    if op == "region":
        _require(set(data) == {"ok", "region"} and data["region"] in REGIONS)
    elif op == "shape":
        _require(set(data) == {"ok", "mask"} and type(data["mask"]) is list and 1 <= len(data["mask"]) <= 12)
        for row in data["mask"]:
            _masked(row)
    elif op == "history":
        _require(set(data) == {"ok", "history"} and type(data["history"]) is list and len(data["history"]) <= 50)
        for item in data["history"]:
            _require(type(item) is dict and set(item) == {"at", "channel", "metrics", "code"})
            _stamp(item["at"])
            _metrics(item["metrics"], 1, 3)
            _require(item["channel"] in ("app", "zalo", "admin") and item["code"] in _CODES)
    else:
        _status(op, data, keep=keep)


def _qr(command, data):
    _require(command["op"] == "link" and set(data) == {"event", "url"} and data["event"] == "qr")
    url = data["url"]
    _require(type(url) is str and re.fullmatch(r"[!-~]{1,4096}", url) and "\\" not in url and "#" not in url)
    parts = urlsplit(url)
    _require(parts.scheme == "https" and parts.netloc == "mcp" + command["region"] + ".coros.com")
    _require(parts.path.startswith("/") and not parts.path.startswith("//"))


def _identity():
    identities = []
    for path in (*reversed(SOCK.parents), SOCK):
        info = path.lstat()
        if path == SOCK or path == SOCK.parent:
            _require((info.st_uid, info.st_gid) == (SERVICE, GROUP))
            if path == SOCK:
                _require(stat.S_ISSOCK(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1)
            else:
                _require(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700)
        else:
            _require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
        identities.append((info.st_dev, info.st_ino))
    return identities


def _attach(sock):
    original = _identity()
    sock.settimeout(4)
    sock.connect(str(SOCK))
    _, uid, _ = PEER.unpack(sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, PEER.size))
    _require(uid == SERVICE and _identity() == original)


def _pending():
    # Readability also signals EOF on a pipe. Either case cancels this exchange.
    _require(not select.select([0], [], [], 0)[0])


def _wait(readers, deadline):
    left = deadline - time.monotonic()
    _require(left > 0)
    ready = select.select(readers, [], [], left)[0]
    _require(ready)
    return ready


def _send(line):
    _pending()
    while line:
        n = os.write(1, line)
        _require(n > 0)
        line = line[n:]


def relay():
    deadline = time.monotonic() + TTL
    buf = b""
    while not buf.endswith(b"\n"):
        _wait([0], deadline)
        part = os.read(0, INPUT - len(buf))
        _require(part)
        buf += part
        _require(b"\n" not in buf[:-1] and (len(buf) < INPUT or buf.endswith(b"\n")))
    command = _command(buf)
    _pending()
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as peer:
        _attach(peer)
        _pending()
        peer.sendall(_encode(command, INPUT))
        seen_qr = False
        result = None
        buf = b""
        while True:
            ready = _wait([0, peer], deadline)
            _require(0 not in ready)
            part = peer.recv(8192)
            if not part:
                _require(result is not None and not buf)
                break
            buf += part
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                _require(result is None)
                response = _decode(line + b"\n", OUTPUT)
                if "event" in response:
                    _require(not seen_qr)
                    _qr(command, response)
                    _send(_encode(response, OUTPUT))
                    seen_qr = True
                else:
                    _terminal(command["op"], response, keep=command.get("keep"))
                    _require(command["op"] != "link" or seen_qr or response["ok"] is False)
                    result = _encode(response, OUTPUT)
            _require(len(buf) < OUTPUT and (result is None or not buf))
    _send(result)


def _timeout(*_):
    raise TimeoutError


def main():
    try:
        _require(sys.platform == "linux" and os.getuid() == os.geteuid() == 0 and len(sys.argv) == 1)
        _require(sys.flags.isolated and sys.flags.dont_write_bytecode)
        signal.signal(signal.SIGALRM, _timeout)
        signal.alarm(TTL)
        relay()
        signal.alarm(0)
        return 0
    except BaseException:
        # No raw diagnostics, synthetic replies, retries, or access to the user channel.
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
