"""Private, one-shot health questions. No provider, account data or network client here."""
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import re
import time

from . import health_intent as grammar, health_socket, runtime


TOOL = "ihome_owner_health"
HINT = ("Chỉ có một yêu cầu riêng trong tin gốc. Gọi ihome_owner_health đúng một lần với {}. "
        "Nếu cần thì tìm công cụ bằng chính tên đó. Không gọi công cụ khác. "
        "Máy chủ sẽ tự hiển thị kết quả. Không viết số liệu hoặc suy đoán từ lịch sử.")
ASK = ("Hiện em chỉ đọc từng ngày. Anh cho biết nguồn, chỉ số và ngày muốn xem. Ví dụ “Số bước COROS hôm nay” "
       "hoặc “Giấc ngủ Mi Fitness hôm qua”. Em chưa đọc số liệu.")
NO_READ = "Chưa xác minh được kết quả. Anh hỏi lại trong cuộc trò chuyện riêng đang mở."
BLOCK = "Chỉ tiếp nhận yêu cầu sức khỏe của tin mới. Không thực hiện yêu cầu khác."
CLARIFY_HINT = "Không dùng công cụ. Máy chủ sẽ hỏi lại chỉ số và thời gian. Không tự diễn giải yêu cầu."
FRESH = 180
_ZONE = timezone(timedelta(hours=7))
_NAME = {
    "steps": "Vận động", "sleep": "Giấc ngủ", "heart_rate": "Nhịp tim", "daily_sleep": "Giấc ngủ trong ngày",
    "weight": "Cân nặng", "sleep_hrv": "Biến thiên nhịp tim khi ngủ", "sports": "Buổi tập",
    "sleep_stages": "Các giai đoạn ngủ", "stress": "Căng thẳng", "health_check": "Lần đo thủ công",
    "heart_rate_series": "Nhịp tim theo giờ", "stress_series": "Căng thẳng theo giờ",
    "recovery": "Hồi phục", "training_load": "Tải tập luyện", "fitness": "Thể lực",
    "training_schedule": "Lịch tập", "oxygen": "Oxy máu", "respiration": "Nhịp thở",
    "distance": "Quãng đường", "energy": "Năng lượng", "resting_heart_rate": "Nhịp tim nghỉ",
}
_MISSING = {"unsupported": "nguồn chưa hỗ trợ", "no_data": "chưa có dữ liệu",
            "format": "chưa đọc được định dạng", "error": "chưa lấy được dữ liệu"}
_AGAIN = "Anh cần mở cửa sổ kết nối riêng để ghép lại tài khoản."
_ERRORS = {
    "not_linked": "Chưa ghép tài khoản COROS. Anh mở cửa sổ kết nối riêng trên máy tính để ghép.",
    "mi_not_linked": "Chưa có dữ liệu Mi Fitness đã được anh chia sẻ. Em không lấy số của nguồn khác.",
    "disabled": "Quyền hỏi sức khỏe đang tắt. Anh kiểm tra cửa sổ kết nối riêng trên máy tính.",
    "consent": "Chưa có quyền đọc chỉ số này.", "busy": "Đang xử lý lượt khác. Anh thử lại sau.",
    "unavailable": "Tạm thời chưa đọc được dữ liệu. Anh thử hỏi lại sau.",
    "rate_limit": "Đã đạt giới hạn lượt đọc. Anh thử lại sau.", "expired": "Quyền đọc đã hết hạn. " + _AGAIN,
    "sign_in": "Nhà cung cấp đã từ chối quyền đọc. " + _AGAIN, "clarify": ASK, "date": ASK,
    "not_supported": "Nguồn chưa hỗ trợ yêu cầu này.", "stale": "Tin đã quá hạn. Anh hỏi lại giúp em.",
    "stopped": "Lượt đọc đã dừng.", "revoke_pending": "Cần kiểm tra lại việc ngắt quyền trên máy tính.",
}
_SOURCE = {"coros": "COROS", "mi_fitness": "Mi Fitness qua Sức khỏe Apple"}
_SAFE = re.compile(r"[\w .,/·:%²₂°()–+'\-]{1,220}")


@dataclass(frozen=True, repr=False)
class Previous:
    anchor: str
    event: str
    scope: dict
    published: float


@dataclass(repr=False)
class Question:
    scope: dict | None
    envelope: dict
    claimed: bool = False
    answer: str = ""
    success: bool = False
    rendered: bytes = b""


def _hash(*values):
    data = json.dumps(values, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(data.encode("utf-8")).hexdigest()


def _require(valid):
    if not valid:
        raise ValueError("unavailable")


def today():
    return datetime.now(_ZONE).date()


def prepare(proof, sid, line, last):
    actor = proof.actor
    if (actor.voice or actor.reply_id or actor.text or actor.ledger_requested or type(line) is not str
            or not 0 < len(line) <= 180 or "\n" in line or "\r" in line):
        return None
    # Omit the per-turn inflight object. A changed owner, browser session,
    # transport, gateway generation or session must not inherit a previous read.
    ident = proof.identity
    fixed = (*ident[:3], ident[-1]) if actor.channel == "app" else ident
    anchor = _hash("session", actor.channel, sid, actor.session_key, fixed)
    stamp = today()
    scope = grammar.parse_question(line, stamp)
    previous = None
    if (not scope and last and last.anchor == anchor and 0 < proof.arrived - last.published < 600
            and (actor.channel != "zalo" or _hash("event", anchor, proof.prior) == last.event)):
        scope = grammar.parse_followup(line, stamp, last.scope)
        if scope:
            previous = last.event
    if not scope:
        if grammar.needs_clarification(line) or (last and grammar.is_date_followup(line)):
            return Question(None, {}, answer=ASK)
        return None
    if not 0 <= time.time() - actor.received_at < FRESH:
        return Question(None, {}, answer=_ERRORS["stale"])
    return Question(scope, dict(channel=actor.channel, line=line, session=anchor,
                                event=_hash("event", anchor, actor.event_id), previous=previous,
                                at=actor.received_at))


def answer(scope, obj):
    """Accept only the selected source, exact date and metric partition. No model-generated lines."""
    _require(type(obj) is dict and type(obj.get("ok")) is bool)
    if not obj["ok"]:
        _require(set(obj) == {"ok", "error"} and type(obj["error"]) is str)
        return _ERRORS.get(obj["error"], NO_READ), False
    fields = {"ok", "source", "day", "results", "missing", "cached"}
    _require(set(obj) in (fields, fields | {"renew_before"}))
    source = _SOURCE[scope["source"]]
    _require(obj["source"] == source and obj["day"] == scope["day"])
    results, missing, cached = obj["results"], obj["missing"], obj["cached"]
    _require(type(results) is dict and type(missing) is dict and type(cached) is list
             and set(results).isdisjoint(missing) and set(results) | set(missing) == set(scope["metrics"])
             and len(cached) == len(set(cached)) and set(cached) <= set(results))
    day = date.fromisoformat(scope["day"])
    parts = [f"{source} · {day:%d/%m/%Y} · giờ Việt Nam"]
    for name in scope["metrics"]:
        label = _NAME[name]
        if name in missing:
            parts.append(label + " · " + _MISSING[missing[name]])
            continue
        row = results[name]
        _require(type(row) is dict and set(row) == {"verified", "lines"}
                 and type(row["verified"]) is bool and type(row["lines"]) is list
                 and 1 <= len(row["lines"]) <= 8)
        lines = row["lines"]
        _require(all(type(line) is str and line == line.strip() and _SAFE.fullmatch(line)
                     and "://" not in line and "www." not in line and "__" not in line for line in lines))
        if not row["verified"]:
            _require(lines[0].startswith("Chưa kiểm định dạng COROS. Hãy đối chiếu trong ứng dụng."))
        parts.append(label + (" · kết quả trong vòng 5 phút" if name in cached else ""))
        parts.extend(lines)
    if "renew_before" in obj:
        deadline = obj["renew_before"]
        _require(scope["source"] == "coros" and type(deadline) is str
                 and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", deadline))
        expiry = date.fromisoformat(deadline)
        parts.append(f"Chưa xác minh được gia hạn. Anh cần ngắt và ghép lại trước ngày {expiry:%d/%m/%Y}.")
    out = "\n".join(parts)
    _require(len(out.encode()) <= 12000)
    return out, bool(results)


def register(ctx, identity, toolset):
    # The model receives a status only. The display hook renders the approved
    # lines itself. They can still be in subsequent chat history.
    schema = {
        "name": TOOL, "description": (
            "Đọc chỉ số sức khỏe đã được chủ cho phép trong tin nhắn riêng mới nhất. "
            "Chỉ gọi khi có chỉ dẫn của máy chủ. Không truyền câu hỏi, ngày, chỉ số hay tài khoản. "
            "Máy chủ tự hiển thị kết quả. Không tóm tắt số liệu từ lịch sử."),
        "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
    }

    def read(args, *, session_id="", **kwargs):
        try:
            question, live, finish = identity.health_guard(session_id)
            _require(type(args) is dict and not args)
            live()
            _require(0 <= time.time() - question.envelope["at"] < FRESH)
            raw = health_socket.request(runtime.checked_home(), question.envelope.copy(), live)
            out, success = answer(question.scope, raw)
            live()
            finish(out, success)
            return '{"handled":true,"display":"server"}'
        except Exception:
            return '{"handled":false,"display":"server"}'

    if ctx.register_tool(name=TOOL, toolset=toolset, schema=schema, handler=read) is None:
        raise RuntimeError("owner_health_registration_failed")
