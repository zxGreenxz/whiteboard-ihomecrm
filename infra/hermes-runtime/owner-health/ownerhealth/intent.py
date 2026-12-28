"""Offline grammar for one explicit, first-person health read.

The caller supplies today's Vietnamese calendar date and the authenticated
human line. This module cannot authenticate a turn or authorize a read.
"""

from datetime import date, timedelta
import re
import unicodedata


_OVERVIEW = ("steps", "sleep", "heart_rate")
_BOTH = frozenset((*_OVERVIEW, "weight", "sleep_hrv", "sports"))
_ALLOWED = {
    "coros": _BOTH | {"stress", "daily_sleep", "sleep_stages", "health_check", "heart_rate_series",
                       "stress_series", "recovery", "training_load", "fitness", "training_schedule"},
    "mi_fitness": _BOTH | {"oxygen", "respiration", "energy", "distance", "resting_heart_rate"},
}
_NIGHT = {"đêm qua", "tối qua", "đêm hôm qua", "tối hôm qua"}
_SLEEP = {"sleep", "sleep_hrv", "sleep_stages"}
# The transport fetches a COROS group. The projector must then restrict that
# group to the requested field. Mi Fitness has individual metric names.
_COROS_GROUP = {
    "resting_heart_rate": "heart_rate", "energy": "steps", "distance": "steps",
    "oxygen": "health_check", "respiration": "health_check", "vo2max": "fitness",
}
_SUMMARY = {"sức khỏe", "tổng quan sức khỏe", "các chỉ số sức khỏe",
            "tất cả chỉ số sức khỏe", "tất cả các chỉ số sức khỏe",
            "tình hình sức khỏe", "tình trạng sức khỏe", "tổng hợp sức khỏe", "chỉ số sức khỏe"}
_DEVICE_SUMMARY = {"tất cả chỉ số", "tất cả các chỉ số", "các chỉ số", "chỉ số", "số liệu", "tổng quan"}
_NAMES = {
    "steps": ("số bước", "số bước chân", "tổng số bước", "bước chân", "số bước đi bộ", "số bước đã đi"),
    "heart_rate": ("nhịp tim", "nhịp tim trung bình"),
    "stress": ("mức căng thẳng", "mức độ căng thẳng", "mức stress", "chỉ số stress", "stress", "mức độ stress"),
    "weight": ("cân nặng", "số cân"),
    "sleep": ("giấc ngủ", "thời gian ngủ", "thời lượng ngủ", "điểm giấc ngủ", "chất lượng giấc ngủ"),
    "daily_sleep": ("tổng thời gian ngủ trong ngày", "tổng giấc ngủ trong ngày", "tổng thời lượng ngủ trong ngày"),
    "sleep_stages": ("các giai đoạn ngủ", "các pha ngủ", "giai đoạn giấc ngủ", "các giai đoạn giấc ngủ"),
    "sleep_hrv": ("hrv", "chỉ số hrv", "hrv khi ngủ", "hrv lúc ngủ", "hrv giấc ngủ", "hrv ban đêm",
                  "biến thiên nhịp tim khi ngủ"),
    "sports": ("buổi tập", "các buổi tập", "hoạt động thể thao", "kết quả tập luyện", "bài tập đã tập",
               "các hoạt động thể thao", "buổi tập luyện", "lịch sử tập luyện"),
    "recovery": ("mức hồi phục", "mức phục hồi", "chỉ số hồi phục", "độ hồi phục", "độ phục hồi",
                 "mức độ hồi phục", "mức độ phục hồi", "chỉ số phục hồi", "khả năng phục hồi"),
    "training_load": ("tải tập", "tải tập luyện", "tải luyện tập"),
    "fitness": ("thể lực", "mức thể lực", "chỉ số thể lực", "thể lực chạy bộ"),
    "health_check": ("kết quả kiểm tra sức khỏe", "kết quả đo sức khỏe", "health check"),
    "heart_rate_series": ("biểu đồ nhịp tim", "chuỗi nhịp tim", "diễn biến nhịp tim", "nhịp tim theo thời gian"),
    "stress_series": ("biểu đồ stress", "chuỗi stress", "diễn biến stress", "mức căng thẳng theo thời gian"),
    "training_schedule": ("lịch tập", "lịch tập luyện", "lịch luyện tập"),
    "oxygen": ("spo2", "chỉ số spo2", "oxy máu", "oxy trong máu", "nồng độ oxy trong máu",
               "độ bão hòa oxy trong máu", "nồng độ oxy máu", "độ bão hòa oxy"),
    "respiration": ("nhịp thở", "tần số hô hấp", "nhịp hô hấp", "tần số thở"),
    "energy": ("kcal", "calo", "calo tiêu hao", "năng lượng tiêu hao", "lượng calo đã đốt",
               "lượng calo tiêu hao", "calo đã đốt", "lượng calo đốt cháy"),
    "distance": ("quãng đường", "quãng đường đi bộ", "quãng đường đã đi", "tổng quãng đường",
                 "tổng quãng đường đã đi", "số km đã đi"),
    "resting_heart_rate": ("nhịp tim nghỉ", "nhịp tim khi nghỉ", "nhịp tim lúc nghỉ", "nhịp tim nghỉ ngơi",
                           "nhịp tim lúc nghỉ ngơi", "nhịp tim khi nghỉ ngơi"),
    "vo2max": ("vo2max", "vo2 max", "chỉ số vo2max", "chỉ số vo2 max"),
}
_BY_NAME = {phrase: key for key, phrases in _NAMES.items() for phrase in phrases}
_SLEEP_DURATION = r"(?:đã )?ngủ (?:được )?(?:bao lâu|mấy tiếng|bao nhiêu (?:giờ|tiếng|phút))"
_QUESTIONS = (
    ("sleep", _SLEEP_DURATION),
    ("sleep", r"(?:có )?ngủ (?:có )?ngon (?:không|ko)"),
    ("recovery", r"(?:đã )?(?:hồi phục|phục hồi)(?: được)? (?:bao nhiêu|mấy) phần trăm"),
    ("steps", r"(?:(?:đã )?đi(?: bộ)?|đo|ghi nhận|đếm|bước) (?:được )?(?:bao nhiêu|mấy) bước(?: chân)?"),
    ("sports", r"(?:(?:đã )?tập(?: môn| luyện)? gì|có tập(?: gì| môn gì)? (?:không|ko)|có buổi tập nào không)"),
    ("training_schedule", r"có lịch tập(?: luyện)? (?:gì|nào không|không)"),
    ("weight", r"cân nặng (?:là )?bao nhiêu (?:kg|ký)|nặng bao nhiêu (?:kg|ký|cân)"),
    ("energy", r"(?:đã )?(?:đốt(?: cháy)?|tiêu hao) (?:được )?(?:bao nhiêu|mấy) (?:calo|kcal)"),
    ("distance", r"(?:đã )?đi(?: bộ)? (?:được )?(?:mấy|bao nhiêu) (?:km|ki-lô-mét|cây số)"),
)

# In "tổng giấc ngủ trong ngày hôm qua", "trong ngày" belongs to the
# metric, so the date qualifier starts at "hôm qua".
_WHEN = (r"(?:nay|(?:(?<!trong )ngày )?hôm (?:nay|qua|kia)|(?:đêm|tối) (?:hôm )?qua|[1-6] ngày trước|cách đây [1-6] ngày"
         r"|(?:(?<!trong )ngày )?(?:[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}/[0-9]{1,2}(?:/[0-9]{4})?))")
_DEVICE = (r"(?:(?:trên|từ|theo|của) )?(?:(?:đồng hồ|vòng tay|ứng dụng|app) )?"
           r"(?:coros|mi fitness|(?:(?:xiaomi )?mi band|xiaomi smart band)(?: [0-9]+)?|xiaomi(?: mi fitness)?)")
_ME = r"(?:tôi|mình|anh|tớ)"
_READ = (rf"(?:em )?(?:(?:xem|đọc)(?: (?:giúp|cho|giùm|hộ) {_ME})?"
         rf"|cho {_ME} (?:xem|biết)|tóm tắt(?: cho {_ME})?)")
# Remove qualifiers only at the boundaries, once per type. Nothing in the
# middle of an unrecognized sentence can be extracted as an instruction.
_PREFIX = re.compile(rf"(?:(?P<when>{_WHEN})|(?P<device>{_DEVICE})|(?P<read>{_READ})|(?P<me>{_ME}))(?:,? |\Z)")
_SUFFIX = re.compile(rf"(?:^| )(?:(?P<when>{_WHEN})|(?P<device>{_DEVICE})|(?P<me>của {_ME})"
                     rf"|(?P<help>(?:giúp|giùm|cho|hộ) {_ME})|(?P<polite>nhé|nha|với|ạ)|(?P<done>rồi(?: em)?)"
                     r"|(?P<question>(?:là )?bao nhiêu|như thế nào|thế nào|ra sao|có gì)(?: em)?)\Z")
_FOLLOW = re.compile(rf"(?P<lead>còn |thế |thế còn |vậy còn )?(?P<when>{_WHEN})(?P<tail> thì sao| thì thế nào)?")
_FOLLOW_METRIC = re.compile(rf"(?:còn|thế còn|vậy còn) (.+?)(?: của {_ME})?(?: thì sao| thì thế nào)?")
# Only decorative emoji at the edges. A stop symbol, a quote or a hidden
# character is never stripped. Do not fold arbitrary unaccented Vietnamese.
_EMOJI = (r"(?:(?:[😊😀🙂😁😄🤔😴💤💓❤💚💖💗👟👣🔥]|[💪🙏👍][🏻-🏿]?"
          r"|[🚶🏃][🏻-🏿]?(?:\u200d[♂♀])?)\ufe0f?)")
_PLAIN_STEPS = re.compile(r"(?:xem )?so buoc(?: chan)?(?: (hom nay|hom qua|hom kia|nay))?")
_PLAIN_DAY = {"hom nay": "hôm nay", "hom qua": "hôm qua", "hom kia": "hôm kia", "nay": "nay"}
_PLAIN_SLEEP = re.compile(r"(?:dem|toi) (?:hom )?qua (?:(?:toi|minh|anh|to) )?(?:da )?ngu "
                          r"(?:duoc )?(?:bao lau|may tieng|bao nhieu (?:gio|tieng|phut))")
# These qualifiers are stripped only for deciding when to ask, never to
# construct a current-day read from a different requested period.
_OTHER_PERIOD = (r"(?:(?:tuần|tháng) (?:này|trước|qua)|(?:trong )?[0-9]{1,2} ngày "
                 r"(?:qua|gần đây|gần nhất|trước)|ngày mai|ban đêm|(?:trong )?(?:khi|lúc) ngủ)")
_PERIOD_PREFIX = re.compile(rf"(?P<period>{_OTHER_PERIOD})(?:,? |\Z)")
_PERIOD_SUFFIX = re.compile(rf"(?:^| )(?P<period>{_OTHER_PERIOD})\Z")


def _line(text):
    if type(text) is not str or not 1 <= len(text) <= 180:
        return ""
    value = unicodedata.normalize("NFC", text).lower().replace("sức khoẻ", "sức khỏe")
    value = value.replace("vo₂", "vo2").replace("spo₂", "spo2")
    value = re.sub(" +", " ", value.strip(" "))
    value = re.sub(rf"^(?:{_EMOJI} ?){{1,3}}", "", value)
    value = re.sub(rf"(?: ?{_EMOJI}){{1,3}}(?=[.?!]?\Z)", "", value)
    value = re.sub(r"(bao nhiêu|mấy) ?%(?=[ .?!]|\Z)", r"\1 phần trăm", value)
    if not re.fullmatch(r"[\w ,/-]+[.?!]?", value):
        return ""
    value = re.sub(r"^hermes(?: ơi)?,? ", "", value.rstrip("?.! "))
    if plain := _PLAIN_STEPS.fullmatch(value):
        read = "xem " if value.startswith("xem ") else ""
        return read + "số bước" + (" " + _PLAIN_DAY[plain[1]] if plain[1] else "")
    return value


def _day(when, today):
    if when in (None, "nay") or when in _NIGHT:
        return today
    when = when.removeprefix("ngày ")
    # Compare only the seven eligible dates. This also handles short DD/MM
    # forms across a year boundary and never guesses invalid calendar dates.
    for offset in range(min(7, today.toordinal())):
        day = today - timedelta(days=offset)
        if offset < 3 and when == ("hôm nay", "hôm qua", "hôm kia")[offset]:
            return day
        if when in (f"{offset} ngày trước", f"cách đây {offset} ngày", day.isoformat()):
            return day
        if "/" in when:
            numbers = [int(n) for n in when.split("/")]
            if numbers in ([day.day, day.month], [day.day, day.month, day.year]):
                return day
    return None


def _result(source, day, metrics, today, night=False):
    if (not day or source not in _ALLOWED or not 1 <= len(metrics) <= 3
            or any(type(k) is not str or k not in _ALLOWED[source] for k in metrics)
            or len(set(metrics)) != len(metrics) or (night and not set(metrics) <= _SLEEP)
            or ("training_load" in metrics and day != today)
            or ("daily_sleep" in metrics and "sleep" in metrics)):
        return None
    return {"source": source, "day": day.isoformat(), "metrics": list(metrics)}


def _plan(source, requested):
    """Return (groups, field filters), refusing competing views of one group."""
    if not 1 <= len(requested) <= 3:
        return None
    groups, filters = [], {}
    for item in requested:
        group = _COROS_GROUP.get(item, item) if source == "coros" else item
        if group not in _ALLOWED[source] or group in groups:
            return None
        groups.append(group)
        if group != item:
            filters[group] = item
    return groups, filters


def _parts(text, *, clarify=False):
    body = _line(text)
    fields = {}
    while body:
        left = _PREFIX.match(body) or (clarify and _PERIOD_PREFIX.match(body))
        match = left or _SUFFIX.search(body) or (clarify and _PERIOD_SUFFIX.search(body))
        if not match:
            break
        key = match.lastgroup
        if key in fields:
            return None
        fields[key] = match[key]
        body = body[match.end():] if left else body[:match.start()]
    return body, fields


def _question(text):
    parts = _parts(text)
    if not parts:
        return None
    body, fields = parts
    when, device = fields.get("when"), fields.get("device")
    source = "coros" if not device or device.endswith("coros") else "mi_fitness"
    if fields.get("question") == "có gì" and body not in _NAMES["training_schedule"]:
        return None
    # A request for "all readings" alone might concern utility meters or CRM.
    # Bare Xiaomi is also a brand of household devices, not a health context.
    device_scope = device and (not device.endswith("xiaomi") or
                               any(kind in device for kind in ("đồng hồ", "vòng tay")))
    overview = device_scope and (body in _DEVICE_SUMMARY or
               (when and not body and (fields.get("question") in ("như thế nào", "thế nào", "ra sao") or
                                       ("read" in fields and "question" not in fields))))
    if body in _SUMMARY or overview:
        requested = _OVERVIEW
    elif not body:
        return None
    else:
        requested = [_BY_NAME.get(part) for part in re.split(r", ?(?:và )?| và ", body)]
        # Metric labels alone (even a list or a polite fragment) are not a
        # private read request. A contextual "còn …" is checked separately.
        if all(requested) and not {"when", "device", "me", "read", "help"} & fields.keys():
            return None
        if requested == [None]:
            if fields.get("question") in ("như thế nào", "thế nào", "ra sao") and body in ("ngủ", "tập luyện"):
                requested = ["sleep" if body == "ngủ" else "sports"]
            elif "question" in fields:
                return None
            elif "when" in fields and ("me" in fields or device) and re.fullmatch(
                    r"(?:được )?(?:bao nhiêu|mấy) bước(?: chân)?", body):
                requested = ["steps"]
            else:
                requested = [key for key, pattern in _QUESTIONS if re.fullmatch(pattern, body)]
    if "training_schedule" in requested and not (device and source == "coros"):
        return None
    plan = _plan(source, requested)
    return (source, when, *plan) if plan else None


def parse_question(text: str, today: date) -> dict | None:
    """Return a closed read scope. A general overview selects just three metrics."""
    if type(today) is not date or not (question := _question(text)):
        return None
    source, when, metrics, _ = question
    return _result(source, _day(when, today), metrics, today, when in _NIGHT)


_RUN = re.compile(r"(?:(?:đã )?chạy(?: bộ)? (?:được )?(?:mấy|bao nhiêu) (?:km|ki-lô-mét|cây số)"
                  r"|(?:tổng )?quãng đường (?:đã )?chạy(?: bộ)?|số km (?:đã )?chạy)")


def needs_clarification(text: str) -> bool:
    """After trying the direct and contextual grammars, ask without a read.

    Match complete health expressions only. A keyword in another domain,
    a command to schedule something, or an unspecified meter is insufficient.
    No clock or previous turn is consulted here.
    """
    if question := _question(text):
        _, when, metrics, _ = question
        return ((when in _NIGHT and not set(metrics) <= _SLEEP)
                or ("daily_sleep" in metrics and "sleep" in metrics)
                or ("training_load" in metrics and when in
                    ("hôm qua", "hôm kia", "ngày hôm qua", "ngày hôm kia")))
    parts = _parts(text, clarify=True)
    if not parts:
        return False
    body, fields = parts
    # The sports projector cannot distinguish running from other activities.
    # Reporting walking distance or adding all workouts would invent an answer.
    if _RUN.fullmatch(body):
        return bool({"when", "me", "device", "read"} & fields.keys() or "bộ" in body)
    if not body:
        return False
    if body in _SUMMARY or _PLAIN_SLEEP.fullmatch(body) or re.fullmatch(rf"sức khỏe (?:của )?{_ME} sao", body):
        return True
    if "period" in fields:
        if body in _NAMES["training_schedule"]:
            return fields.get("device", "").endswith("coros")
        if (body == "ngủ" and fields.get("question") in ("như thế nào", "thế nào", "ra sao")
                or re.fullmatch(_SLEEP_DURATION, body)
                or re.fullmatch(r"(?:đã )?tập(?: luyện)? (?:được )?(?:mấy|bao nhiêu) buổi", body)):
            return True
    # Includes unsupported source/metric pairs and colliding field filters.
    items = re.split(r", ?(?:và )?| và | ?/ ?", body)
    return all(name in _BY_NAME and _BY_NAME[name] != "training_schedule" for name in items)


def _date_followup(text):
    match = _FOLLOW.fullmatch(_line(text))
    if match and (match["lead"] or match["tail"]):
        return match["when"]
    return None


def is_date_followup(text: str) -> bool:
    """Syntactic signal only. First validate the follow-up against its previous scope."""
    return _date_followup(text) is not None


def _metric_followup(text, source):
    match = _FOLLOW_METRIC.fullmatch(_line(text))
    item = _BY_NAME.get(match[1]) if match else None
    # Never infer a request to inspect a schedule from a previous topic.
    if item is None or item == "training_schedule":
        return None
    return _plan(source, [item])


def _validated(scope, today=None):
    if (type(scope) is not dict or len(scope) != 3 or any(type(k) is not str for k in scope)
            or set(scope) != {"source", "day", "metrics"}):
        return None
    source, stamp, metrics = scope["source"], scope["day"], scope["metrics"]
    if (type(source) is not str or type(stamp) is not str or type(metrics) is not list
            or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", stamp)):
        return None
    try:
        day = date.fromisoformat(stamp)
    except ValueError:
        return None
    if today is not None and not 0 <= (today - day).days < 7:
        return None
    if _result(source, day, metrics, today or day):
        return source, day, metrics
    return None


def parse_followup(text: str, today: date, previous: dict) -> dict | None:
    """Change only the date or replace the metric. Caller enforces channel, turn and TTL."""
    if type(today) is not date or not (prior := _validated(previous, today)):
        return None
    source, day, metrics = prior
    if when := _date_followup(text):
        return _result(source, _day(when, today), metrics, today, when in _NIGHT)
    if plan := _metric_followup(text, source):
        return _result(source, day, plan[0], today)
    return None


def select_fields(text: str, scope: dict) -> dict[str, str]:
    """Project only fields explicitly selected on this line.

    Call only with an accepted scope. Date-only continuations must retain the
    previously verified filters, never reconstruct an unrestricted read.
    """
    if valid := _validated(scope):
        source, _, metrics = valid
        if question := _question(text):
            if question[0] == source and question[2] == metrics:
                return question[3]
        elif plan := _metric_followup(text, source):
            if plan[0] == metrics:
                return plan[1]
    raise ValueError("scope_mismatch")
