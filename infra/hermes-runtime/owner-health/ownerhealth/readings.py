"""Offline, single-day COROS projection. No access to the network or a profile.

Sleep and sport use the text layouts shown in
https://github.com/coroslab/COROS-MCP/blob/main/docs/en/tools.md
with narrowly allowed omissions. A missing nap or distance is unknown. A
zero-session result must be explicit and dated. No cross-day aggregation.

The guide gives no response example for queryDailyHealthData. The two-key
steps object is a local hypothesis for offline tests only. Do not enable it
for a live connection without verifying a provider sample first. A dict
cannot reveal duplicate keys discarded by a decoder, which must reject them.
"""

from datetime import date, datetime, timedelta, timezone
import re


_VN = timezone(timedelta(hours=7))
_DAY = r"[0-9]{4}-[0-9]{2}-[0-9]{2}"
_STAMP = rf"{_DAY} (?:[01][0-9]|2[0-3]):[0-5][0-9]"
_DURATION = r"([0-9]{1,2})h ([0-9]{1,2})min"
_RATIO = r"([0-9]{1,3})%"
_NIGHT = re.compile(
    rf"Sleep Overview\n\n({_DAY})\nSleep Score: ([0-9]{{1,3}})\n"
    rf"Daily Sleep: {_DURATION} \(incl\. naps\)\nMain Sleep \(asleep\): {_DURATION}\n"
    rf"Deep Sleep Ratio: {_RATIO}\nLight Sleep Ratio: {_RATIO}\nREM Ratio: {_RATIO}\n"
    rf"Awake Time: ([0-9]{{1,4}}) min\nMain Sleep Window: ({_STAMP}) - ({_STAMP})"
    r"(?:\nNaps Total: ([0-9]{1,4}) min)?"
)
_LIST = re.compile(rf"Sport Records — ({_DAY}) to ({_DAY}) \((0|[1-9][0-9]?) (records?)\)")
_ITEM = re.compile(
    rf"([1-9][0-9]?)\. Sport\(([0-9]{{1,8}})\) — ({_DAY})\n"
    r"   Duration: ([0-9]{1,3}):([0-5][0-9]):([0-5][0-9])"
    r"(?: \| Distance: ([0-9]{1,5})\.([0-9]{2}) km"
    r"(?:\n   Average Pace: ([0-9]{1,3}):([0-5][0-9]) /km)?)?"
)


def _sleep(day: str, text: str) -> dict | None:
    match = _NIGHT.fullmatch(text)
    if not match or match[1] != day or match[12][:10] != day:
        return None
    ratios = [int(match[i]) for i in (7, 8, 9)]
    if int(match[2]) > 100 or max(ratios) > 100 or not 99 <= sum(ratios) <= 101:
        return None
    if int(match[4]) >= 60 or int(match[6]) >= 60:
        return None
    daily = 60 * int(match[3]) + int(match[4])
    main = 60 * int(match[5]) + int(match[6])
    awake = int(match[10])
    nap = int(match[13]) if match[13] is not None else None
    # Totals and components can round independently. Preserve reported values,
    # including an unknown nap duration, rather than adjusting the numbers.
    if not 0 < main <= daily <= 1440:
        return None
    if nap is not None and (main + nap > 1440 or abs(main + nap - daily) > 1):
        return None
    try:
        start = datetime.fromisoformat(match[11]).replace(tzinfo=_VN)
        end = datetime.fromisoformat(match[12]).replace(tzinfo=_VN)
    except ValueError:
        return None
    span = end - start
    if main + awake > 1440 or not timedelta(0) < span <= timedelta(days=1):
        return None
    if abs(span - timedelta(minutes=main + awake)) > timedelta(minutes=1):
        return None
    return {"sleep_minutes": daily, "main_minutes": main, "nap_minutes": nap}


def _sports(day: str, text: str) -> dict | None:
    header, *blocks = text.split("\n\n")
    match = _LIST.fullmatch(header)
    if not match or match[1] != day or match[2] != day:
        return None
    count = int(match[3])
    # The published example uses "1 records". Also accept "1 record".
    if match[4] == "record" and count != 1:
        return None
    # At the requested limit COROS may have silently truncated the day.
    if len(blocks) != count or count >= 20:
        return None
    sessions = []
    seen = set()
    for position, block in enumerate(blocks, 1):
        item = _ITEM.fullmatch(block)
        if not item or int(item[1]) != position or item[3] != day:
            return None
        code = int(item[2])
        seconds = int(item[4]) * 3600 + int(item[5]) * 60 + int(item[6])
        metres = int(item[7]) * 1000 + int(item[8]) * 10 if item[7] is not None else None
        if code == 0 or not 0 < seconds <= 86400:
            return None
        if item[9] is not None and (not metres or int(item[9]) * 60 + int(item[10]) == 0):
            return None
        # This layout omits stable activity IDs. Reject ambiguous projections
        # as a whole, even if a non-projected field such as pace differs.
        key = (code, seconds, metres)
        if key in seen:
            return None
        seen.add(key)
        sessions.append({"code": code, "seconds": seconds, "metres": metres})
    return {"sessions": sessions}


def parse_reading(metric: str, day: date, value: str | dict) -> dict | None:
    """Project a requested UTC+7 calendar day, or return None on any ambiguity.

    The caller must verify the account timezone, requested day and tool before
    passing the payload. Provider envelopes and JSON strings are not accepted.
    """
    if type(metric) is not str or type(day) is not date or day > datetime.now(_VN).date():
        return None
    label = day.isoformat()
    if metric == "steps":
        # Offline hypothesis only. "steps" names the unit, with no conversion.
        if type(value) is not dict or len(value) != 2 or any(type(k) is not str for k in value):
            return None
        stamp, steps = value.get("date"), value.get("steps")
        if type(stamp) is str and stamp == label and type(steps) is int and 0 < steps <= 200_000:
            return {"steps": steps}
        return None
    if type(value) is not str or not 0 < len(value) <= 16384:
        return None
    text = value.replace("\r\n", "\n").removesuffix("\n")
    if metric == "sleep":
        return _sleep(label, text)
    if metric == "sports":
        return _sports(label, text)
    return None
