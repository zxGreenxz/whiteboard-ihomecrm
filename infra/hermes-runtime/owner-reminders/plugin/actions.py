"""Personal task commands shared by the owner chat clients.

Only verified host events reach run(). Tool arguments cannot identify a user,
choose a recipient, claim a successful delivery or enable an outbound channel.
"""
from __future__ import annotations

import json
import re
import secrets
import sqlite3
import unicodedata

from .store import StoreError, _digest, _json, _require, _time, _title
from .times import next_due, normalize_rule, parse_due, show

LIFETIME = 600
_NAME = "ihome_owner_reminder"
_TOOLSET = "ihome_owner_reminders"
_EDITS = {
    "done": set(), "skip": set(), "pause": set(), "resume": set(), "cancel": set(), "channel": {"policy"},
    "rename": {"title"}, "move": {"when"}, "reschedule": {"when", "rule"}, "snooze": {"minutes"},
}
_ACTIONS = ["list", "get", "status", "pending", "create", *_EDITS, "confirm", "confirm_numbers",
            "discard", "reply"]
_PENDING = ("xem bản đang chờ", "xem lại bản đang chờ")
_MAX_NUMBER = (1 << 63) - 1
_MAX_PENDING = 32
_TASK_ID = re.compile(r"CN-[0-9A-F]{8}")
_TOKEN = re.compile(r"CNF-[0-9A-F]{8}")
_LABELS = {
    "create": "Tạo việc", "move": "Dời riêng kỳ hiện tại", "reschedule": "Đổi lịch từ kỳ này trở đi",
    "done": "Hoàn thành kỳ hiện tại", "skip": "Bỏ kỳ hiện tại", "pause": "Tạm dừng nhắc",
    "resume": "Tiếp tục nhắc", "cancel": "Hủy việc và những kỳ còn lại",
    "snooze": "Hoãn riêng kỳ hiện tại", "rename": "Đổi tên việc", "channel": "Đổi kênh cho kỳ này và các kỳ sau",
}
_STATES = {
    "quiet": "Giờ yên tĩnh, không gửi", "held": "Kênh dự phòng đang chờ",
    "waiting": "Đang chờ", "claimed": "Đang kiểm tra", "sending": "Đã bắt đầu gửi",
    "unknown": "Chưa rõ kết quả, cần đối soát", "accepted": "Đã có biên nhận Zalo",
    "relay_accepted": "Máy chủ thông báo đã nhận, chưa biết máy có hiển thị",
    "suppressed": "Dịch vụ thông báo không chuyển đến máy nào. Kiểm tra tuỳ chọn nhận.",
    "no_device": "Dịch vụ không tìm thấy thiết bị đã ghép.",
    "reconciled_yes": "Đã đối soát thủ công, đã giao",
    "reconciled_no": "Đã đối soát thủ công, chưa giao và không gửi lại",
    "cancelled": "Đã hủy lượt", "expired": "Đã hết hạn", "blocked": "Bị chặn",
}
_MESSAGES = {
    "choose_calendar": ("Chưa tạo việc. Anh muốn dùng lịch hẹn Hermes hay chỉ ghi vào sổ riêng dùng chung? "
                        "Nếu ghi sổ, hãy nhắn đủ nội dung trong một tin mới, ví dụ “Sổ riêng, nhắc anh 9 giờ sáng mai mua sữa”."),
    "invalid_due": "Anh cho biết rõ ngày và giờ theo giờ Việt Nam.",
    "ambiguous_hour": "Anh chọn sáng, chiều hoặc tối, hoặc ghi giờ theo định dạng 24 giờ.",
    "due_not_future": "Giờ này đã qua. Anh chọn một giờ khác.",
    "past_due": "Giờ này đã qua. Anh chọn một giờ khác.",
    "invalid_missing_policy": "Tháng thiếu ngày thì bỏ kỳ hay lấy ngày cuối tháng?",
    "invalid_exclude": "Cần danh sách ngày nghỉ cụ thể. Chỉ dùng danh sách trống nếu anh đồng ý.",
    "invalid_anchor": "Ngày đầu cần khớp lịch lặp và không rơi vào ngày đã loại trừ.",
    "overlaps_next": "Giờ mới chạm kỳ kế tiếp. Anh chọn mốc sớm hơn hoặc đổi cả chuỗi.",
    "no_future_date": "Không còn kỳ tương lai. Anh đặt lại lịch để tiếp tục.",
    "stale_revision": "Việc đã đổi hoặc sang kỳ khác. Đọc lại việc và xác nhận bản mới.",
    "inactive": "Trạng thái việc đã thay đổi. Anh kiểm lại mã và trạng thái hiện tại.",
    "stale_binding": "Liên kết đã thay đổi. Cần kiểm tra với người vận hành trước khi đặt lại lịch.",
    "push_unpaired": "Chưa có đường thông báo ứng dụng đã ghép. Anh có thể chọn Zalo.",
    "unchanged_channel": "Việc đang dùng đúng kênh này.",
    "channel_change_locked": "Kỳ này đã đến hạn hoặc bắt đầu xử lý. Anh kiểm kết quả trước. Với việc lặp, hãy đánh dấu xong hoặc bỏ kỳ này rồi đổi kênh cho kỳ sau.",
    "confirmation_required": "Cần tin nhắn văn bản mới từ chính anh trong cùng cuộc trò chuyện, đúng câu xác nhận.",
    "expired_preview": "Không còn bản xem trước hợp lệ ở đây. Anh yêu cầu xem trước lại.",
    "not_found": "Không tìm thấy mã việc riêng này.",
    "invalid_quiet": "Khoảng yên tĩnh cần hai mốc khác nhau, ví dụ 22:00-06:30.",
    "invalid_title": "Tên việc cần 1–180 ký tự trên một dòng, không kèm lệnh gửi tệp hay liên kết định dạng.",
    "invalid_rule": "Kiểm tra kiểu lặp, ngày bắt đầu và ngày kết thúc.",
    "invalid_rule_until": "Ngày kết thúc không được đứng trước ngày bắt đầu.",
    "wrong_reply": "Chưa khớp tin nhắc còn hiệu lực. Anh gõ lại thành tin mới, không trả lời trích dẫn. Nếu xác nhận, dùng mã CNF của bản xem trước.",
    "unauthorized": "Chỉ dùng được trong phiên riêng đã xác minh của chủ tài khoản.",
    "busy": "Chưa lấy được kết quả từ sổ. Kiểm tra danh sách trước khi thử lại.",
    "invalid_input": "Kiểm tra lại lệnh, mã việc và các trường được phép.",
    "too_many_pending": "Đang có nhiều bản chờ. Anh xác nhận hoặc bỏ bản cũ trước.",
}


def failure(code):
    if code not in _MESSAGES:
        code = "invalid_input"
    return {"ok": False, "state": "error", "error": code, "message": _MESSAGES[code]}


def selection(text) -> tuple[int, ...]:
    """Only a complete typed message, never numbers inferred from model arguments."""
    if type(text) is not str or len(text) > 8192:
        return ()
    request = re.fullmatch(r"[Oo][Kk] +([0-9 ,]+)\.?", text.strip(" "))
    if not request:
        return ()
    body = request[1]
    if any(not part.strip(" ") for part in body.split(",")):
        return ()
    parts = body.replace(",", " ").split()
    if not 1 <= len(parts) <= _MAX_PENDING or any(len(n) > 19 or n.startswith("0") for n in parts):
        return ()
    numbers = tuple(map(int, parts))
    return numbers if len(set(numbers)) == len(numbers) and max(numbers) <= _MAX_NUMBER else ()


def _host(actor, now, binding):
    _time(now)
    _require(actor.channel in ("zalo", "app") and all(
        type(s) is str and 0 < len(s) <= 4096 and s.strip() for s in (actor.session_key, actor.event_id))
        and type(actor.received_at) is int and 0 <= now - actor.received_at < LIFETIME
        and type(actor.text) is str and type(actor.reply_id) is str and type(actor.voice) is bool,
        "unauthorized")
    scope = _digest(_json([actor.channel, actor.session_key, binding]))
    return scope, _digest(_json([scope, actor.event_id]))


def _shape(args, required=(), optional=()):
    actual = set(args) - {"action"}
    _require(set(required) <= actual <= set(required) | set(optional))


def _code(value):
    _require(type(value) is str and _TASK_ID.fullmatch(value.upper()), "not_found")
    return value.upper()


def _describe(store, db, code):
    row = store._task(db, code)
    view = store._view(row)
    view["when"] = show(row["due_at"])
    view["delivery"] = {}
    for item in db.execute("""SELECT channel,state,reason FROM outbox
                     WHERE occurrence=? AND schedule_rev=? AND stage='due'""",
                           (row["current_id"], row["schedule_rev"])):
        state = item["state"]
        label = "Chưa gửi vì kênh tắt" if item["reason"] == "disabled" else _STATES[state]
        if item["reason"] in ("takeover", "fallback"):
            label = "Đã chuyển lượt sang ứng dụng dự phòng. Kiểm tra kết quả kênh ứng dụng."
        if item["reason"] == "relay_refused":
            label = "Dịch vụ từ chối quyền gửi. Kiểm tra lại liên kết ứng dụng."
        view["delivery"][item["channel"]] = {"state": state, "label": label}
    view["private"] = bool(row["private"])
    view["urgent"] = bool(row["urgent"])
    return view


def _channel_report(status, store, actor):
    result, notices = {}, []
    off_channels = set()
    for channel, label in (("zalo", "Zalo"), ("push", "ứng dụng")):
        rec = status["channels"].get(channel, {})
        alive = rec.get("alive", False)
        # A new local refusal wins over a previous heartbeat. The other
        # channel is reported only by the process responsible for it.
        off = actor.channel == "zalo" and channel == store.guard_channel == "zalo" and store.guard_before_send is None
        configured = rec.get("enabled", False) and bool(store.bindings[channel]) and not off
        if not configured:
            off_channels.add(channel)
        enabled = alive and configured
        result[channel] = {"alive": alive, "enabled": enabled}
        if not enabled:
            notices.append("Chưa bật nhắc " + label + "." if not rec.get("enabled") or off
                           else "Chưa xác minh được nhắc " + label + ".")
        if not alive and store.bindings[channel]:
            notices.append("Thiếu nhịp kiểm tra " + label + " trong 90 giây gần đây.")
    if status["unknown"]:
        notices.append(f'Có {status["unknown"]} lượt chưa rõ kết quả. Cần đối soát, không gửi lại.')
    return result, notices, off_channels


def _policy_notice(item, channels, off):
    if item.get("status") != "active":
        return ""
    policy = item["policy"]
    if len(off) == 2:
        return "Chưa bật nhắc Zalo và ứng dụng. Với cài đặt này, đến giờ sẽ không có thông báo."
    if item["needs_rebind"]:
        return "Việc này cần kiểm tra lại liên kết trước khi có thể nhắc."
    labels = {"zalo": "Zalo", "push": "ứng dụng"}
    if policy in labels and policy in off:
        return f"Việc này chỉ qua {labels[policy]}. Kênh chưa bật nên đến giờ sẽ không có thông báo."
    if policy == "both" and off:
        return f"Việc này chọn cả hai kênh. Kênh {labels[next(iter(off))]} chưa bật."
    if policy == "fallback":
        if "zalo" in off:
            if item["delivery"].get("push", {}).get("state") not in ("held", "quiet"):
                return "Zalo chưa bật. Kiểm tra trạng thái lượt dự phòng trên ứng dụng."
            return "Zalo chưa bật. Ứng dụng chỉ dự phòng nên với cài đặt này sẽ không có thông báo."
        if "push" in off:
            return "Ứng dụng dự phòng chưa bật. Việc này chỉ có thể nhắc qua Zalo."
    needed = {policy} if policy in labels else labels
    if any(not channels[c]["enabled"] for c in needed):
        return "Chưa xác minh được đủ kênh đã chọn cho việc này."
    return ""


def _query(store, args, action, now, status):
    if action == "status":
        _shape(args)
        counts = {k: v for k, v in status.items() if k != "channels"}
        return {"state": "status", "counts": counts, "attention": store.attention(12)}
    with store._transaction(read=True) as db:
        if action == "get":
            _shape(args, ["code"])
            return {"state": "get", "task": _describe(store, db, _code(args["code"]))}
        _shape(args, optional=["window", "include_closed", "limit", "offset"])
        window = args.get("window", "all")
        limit, offset = args.get("limit", 12), args.get("offset", 0)
        closed = args.get("include_closed", False)
        _require(type(closed) is bool and type(limit) is int and 1 <= limit <= 30 and
                 type(offset) is int and 0 <= offset <= 10_000_000)
        # Vietnam calendar boundaries, independent of OS time zone.
        start = now - (now + 7 * 3600) % 86400
        windows = {"all": (0, 4102444800), "today": (start, start + 86400),
                   "tomorrow": (start + 86400, start + 172800), "next_7_days": (now, start + 604800),
                   "overdue": (0, now)}
        _require(window in windows)
        show_closed = closed and window != "overdue"
        lower, upper = windows[window]
        # Project the first matching date BEFORE ordering and pagination. A
        # moved occurrence may be earlier than its nominal date. Never show
        # that same nominal date again or advance the live task on a read.
        def upcoming(anchor, rule, nominal):
            return next_due(anchor, json.loads(rule), max(nominal, lower - 1))

        db.create_function("upcoming", 3, upcoming)
        rows = db.execute("""WITH dates AS (
              SELECT t.code, o.due, CASE
                  WHEN o.due>=? THEN o.due
                  WHEN t.status='active' AND t.rule!='{}' THEN upcoming(t.anchor,t.rule,o.nominal)
              END AS scheduled FROM tasks t JOIN occurrences o ON t.current_id=o.id
              WHERE (? OR t.status='active' OR (? AND t.status='paused')) AND o.due<?
            ) SELECT code,due,scheduled FROM dates WHERE scheduled<?
              ORDER BY scheduled,code LIMIT ? OFFSET ?""",
                          (lower, show_closed, window != "overdue", upper, upper, limit+1, offset)).fetchall()
        tasks = []
        for row in rows[:limit]:
            item = _describe(store, db, row["code"])
            if row["scheduled"] != row["due"]:
                item["upcoming"] = {"due_at": row["scheduled"], "when": show(row["scheduled"]),
                                    "label": "Kỳ sắp tới. Mã và phiên bản vẫn trỏ tới kỳ hiện tại."}
            tasks.append(item)
        return {"state": "list", "scope_notice": "Chỉ gồm sổ việc riêng, không gồm lịch hẹn của Hermes.",
                "tasks": tasks, "window": window,
                "next_offset": offset + limit if len(rows) > limit else None}


def _normalize(args, action, received):
    if action == "create":
        _shape(args, ["title", "when"], ["rule", "quiet", "urgent", "private", "policy"])
        fields = dict(quiet="", urgent=False, private=True, policy="zalo")
    else:
        _shape(args, {"code", "revision"} | _EDITS[action])
        _require(type(args["revision"]) is int and 1 <= args["revision"] <= 2**53)
        fields = {"code": _code(args["code"])}
    fields.update({k: v for k, v in args.items() if k not in ("action", "when", "code", "rule")})
    if "title" in fields:
        fields["title"] = _title(fields["title"])
    if "when" in args:
        fields["due_at"] = parse_due(args["when"], received)
    if action in ("create", "reschedule"):
        _require(isinstance(args.get("rule", {}), dict))
        fields["rule"] = normalize_rule(args.get("rule"), fields["due_at"])
        _require(len(fields["rule"].get("exclude", ())) <= 120)
    return fields


def _fingerprint(view, action):
    # New task IDs are deliberately random. Compare everything the user
    # approved other than that yet-to-be-issued ID.
    stable = {k: v for k, v in view.items() if k != "replayed" and not (action == "create" and k == "code")}
    return _digest(_json(stable))


def _schedule(view):
    rule = view["rule"]
    kind = rule.get("kind")
    if kind == "weekly":
        days = ["Chủ Nhật" if i == 7 else "thứ " + str(i + 1) for i in rule["weekdays"]]
        pattern = "Mỗi tuần vào " + ", ".join(days)
    elif kind == "monthly":
        pattern = f'Mỗi tháng vào ngày {rule["day"]}'
        if rule["day"] > 28:
            pattern += ", thiếu ngày thì " + ("bỏ kỳ" if rule["missing"] == "skip" else "lấy ngày cuối tháng")
    elif kind == "daily":
        pattern = "Hằng ngày"
    elif kind == "workdays":
        pattern = "Từ thứ Hai đến thứ Sáu"
    else:
        pattern = "Một lần"
    if "until" in rule:
        pattern += " đến hết " + rule["until"]
    elif kind:
        pattern += ", chưa đặt ngày kết thúc"
    if rule.get("exclude"):
        pattern += ". Bỏ qua " + ", ".join(rule["exclude"])
    if view["quiet"]:
        pattern += ". Giờ yên tĩnh " + view["quiet"]
    return pattern + "."


def _preview(store, db, args, action, now, received, scope, event):
    fields = _normalize(args, action, received)
    if action == "create" and "policy" not in args and store.bindings["push"]:
        fields["policy"] = "fallback"
    intent = _digest(_json(["proposal", event, action, fields]))
    existing = db.execute("SELECT * FROM proposals WHERE intent=?", (intent,)).fetchone()
    if existing:
        _require(existing["outcome"] is None and now < existing["expires"], "expired_preview")
        return _rebuild(store, db, existing, now)
    count = db.execute("SELECT count(*) FROM proposals WHERE outcome IS NULL AND expires>?", (now,)).fetchone()
    _require(count[0] < _MAX_PENDING, "too_many_pending")
    before = _describe(store, db, fields["code"]) if "code" in fields else None
    # Keep the user's action for display. Freeze its effective time now,
    # not when the owner reopens or confirms this proposal.
    if action == "snooze":
        minutes = fields.pop("minutes")
        _require(type(minutes) is int and 1 <= minutes <= 10080)
        fields["due_at"] = max(before["due_at"], received) + 60 * minutes
    after, expected = _trial(store, db, intent, action, fields, now)
    number = store._next_preview_number(db)
    token, expires = "CNF-" + secrets.token_hex(4).upper(), received + LIFETIME
    db.execute("""INSERT INTO proposals(token,scope,source,intent,number,action,fields,expected,expires)
                  VALUES (?,?,?,?,?,?,?,?,?)""",
               (token, scope, event, intent, number, action, _json(fields), expected, expires))
    return _present(number, event, action, before, after, token, expires)


def _effective(action):
    return "move" if action == "snooze" else action


def _trial(store, db, intent, action, fields, now):
    db.execute("SAVEPOINT preview")
    try:
        trial = store._apply(db, intent, _effective(action), now, fields)
        _require(not trial.get("replayed"), "expired_preview")
        after = _describe(store, db, trial["code"])
    finally:
        db.execute("ROLLBACK TO preview")
        db.execute("RELEASE preview")
    if action == "create":
        del after["code"]
    return after, _fingerprint(trial, action)


def _rebuild(store, db, row, now):
    fields = json.loads(row["fields"])
    before = _describe(store, db, fields["code"]) if "code" in fields else None
    after, fingerprint = _trial(store, db, row["intent"], row["action"], fields, now)
    _require(fingerprint == row["expected"], "stale_revision")
    return _present(row["number"], row["source"], row["action"], before, after, row["token"], row["expires"])


def _present(number, source, action, before, after, token, expires):
    channels = {"zalo": "Zalo riêng", "push": "ứng dụng", "both": "cả Zalo và ứng dụng",
                "fallback": "Zalo, dự phòng qua ứng dụng"}
    card = f'{number} · {_LABELS[action]}'
    if before:
        card += f' · {before["code"]} · “{before["title"]}” · {before["when"]}.'
    else:
        card += f' · “{after["title"]}” · {after["when"]}.'
    if action == "rename":
        card += f' Tên mới là “{after["title"]}”.'
    if before and before["due_at"] != after["due_at"]:
        card += f' Mốc tiếp theo là {after["when"]}.'
    if before and before["rule"] != after["rule"]:
        card += " Lịch cũ · " + _schedule(before) + " Lịch mới ·"
    card += " " + _schedule(after)
    if after["status"] in ("done", "ended", "cancelled"):
        card += " Không còn kỳ tiếp theo."
    elif after["status"] == "paused":
        card += " Đang tạm dừng."
    channel = channels[after["policy"]]
    if action == "channel":
        channel = channels[before["policy"]] + " → " + channel
    card += " Kênh đã chọn là " + channel + "."
    if after["needs_rebind"]:
        card += " Cần kiểm tra liên kết mới trước khi nhắc."
    if after["policy"] in ("zalo", "fallback", "both") and not after["private"]:
        card += " Tiêu đề sẽ hiện trong nội dung nhắc Zalo."
    else:
        card += " Thông báo ẩn tên việc."
    if after["urgent"]:
        card += " Cho phép nhắc trong giờ yên tĩnh."
    if after["status"] == "active" and any(d["state"] == "quiet" for d in after["delivery"].values()):
        card += " Kỳ này rơi vào giờ yên tĩnh và sẽ không có thông báo."
    message = f'Chưa lưu. {card} Nhắn riêng “Xác nhận {token}” hoặc “Bỏ {token}” trước {show(expires)}.'
    return {"state": "preview", "action": action, "before": before, "proposed": after, "message": message,
            "confirm_code": token, "expires_at": expires, "number": number, "source": source, "card": card}


def _pending(store, db, args, actor, now, scope, event):
    _shape(args)
    _require(not actor.voice and not actor.reply_id and
             unicodedata.normalize("NFC", actor.text).casefold() in _PENDING, "confirmation_required")
    latest = db.execute("""SELECT source FROM proposals WHERE scope=? AND outcome IS NULL AND expires>?
                           ORDER BY expires DESC,number DESC LIMIT 1""", (scope, now)).fetchone()
    if not latest:
        return {"state": "pending", "previews": [], "source": "", "expires_at": None,
                "message": "Không còn bản đang chờ trong cuộc trò chuyện này."}
    source = latest["source"]
    rows = db.execute("""SELECT * FROM proposals WHERE scope=? AND source=? AND outcome IS NULL
                         AND expires>? ORDER BY number""", (scope, source, now)).fetchall()
    _require(source != event and len(rows) <= _MAX_PENDING and
             all(actor.received_at >= row["expires"] - LIFETIME for row in rows), "expired_preview")
    return {"state": "pending", "previews": [_rebuild(store, db, row, now) for row in rows],
            "source": source, "expires_at": min(row["expires"] for row in rows),
            "message": f"Có {len(rows)} bản đang chờ xác nhận trong lượt gần nhất."}


def _valid_preview(row, actor, event, now):
    _require(row and row["source"] != event and now < row["expires"] and
             actor.received_at >= row["expires"] - LIFETIME, "expired_preview")


def _commit(store, db, row, now, event, *, discard=False):
    code = None
    if not discard:
        action = row["action"]
        view = store._apply(db, row["intent"], _effective(action), now, json.loads(row["fields"]))
        _require(not view.get("replayed") and _fingerprint(view, action) == row["expected"], "stale_revision")
        code = view["code"]
    db.execute("""UPDATE proposals SET resolved_by=?,outcome=?,code=?,fields='{}' WHERE token=?""",
               (event, "discarded" if discard else "saved", code, row["token"]))
    return code


def _unused_approval(db, event):
    _require(not db.execute("SELECT 1 FROM commands WHERE approval=?", (event,)).fetchone() and
             not db.execute("SELECT 1 FROM proposals WHERE resolved_by=?", (event,)).fetchone(),
             "expired_preview")


def _resolve(store, db, args, actor, action, now, scope, event):
    _shape(args, ["confirm_code"])
    token = args["confirm_code"]
    _require(isinstance(token, str) and _TOKEN.fullmatch(token.upper()), "confirmation_required")
    token = token.upper()
    text = unicodedata.normalize("NFC", actor.text).strip().casefold()
    prefix = "xác nhận " if action == "confirm" else "bỏ "
    _require(not actor.voice and not actor.reply_id and text == prefix + token.casefold(), "confirmation_required")
    row = db.execute("SELECT * FROM proposals WHERE token=? AND scope=?", (token, scope)).fetchone()
    _valid_preview(row, actor, event, now)
    outcome = "saved" if action == "confirm" else "discarded"
    if row["outcome"]:
        _require(row["outcome"] == outcome and row["resolved_by"] == event, "expired_preview")
        _require(not db.execute("SELECT 1 FROM commands WHERE approval=? AND selection IS NOT NULL",
                                (event,)).fetchone(), "expired_preview")
        return _result(store, db, row["code"], replayed=True)
    _unused_approval(db, event)
    code = _commit(store, db, row, now, event, discard=action == "discard")
    if code:
        db.execute("UPDATE commands SET approval=? WHERE id=?", (event, row["intent"]))
    return _result(store, db, code)


def _offered(actor, numbers):
    source, offered = getattr(actor, "preview_event", ""), getattr(actor, "offered", ())
    _require(not actor.voice and not actor.reply_id and numbers and type(source) is str and
             re.fullmatch(r"[a-f0-9]{64}", source) and type(offered) is tuple and
             1 <= len(offered) <= _MAX_PENDING, "confirmation_required")
    tokens = {}
    for pair in offered:
        _require(type(pair) is tuple and len(pair) == 2 and type(pair[0]) is int and
                 0 < pair[0] <= _MAX_NUMBER and type(pair[1]) is str and _TOKEN.fullmatch(pair[1])
                 and pair[0] not in tokens and pair[1] not in tokens.values(), "confirmation_required")
        tokens[pair[0]] = pair[1]
    _require(all(n in tokens for n in numbers), "confirmation_required")
    return source, tokens


def _confirm_numbers(store, db, args, actor, now, scope, event, numbers):
    _shape(args)
    source, tokens = _offered(actor, numbers)
    group = {row["number"]: row for row in db.execute(
        "SELECT * FROM proposals WHERE scope=? AND source=? AND expires>?", (scope, source, now))}
    _require(all(n in group and group[n]["token"] == token for n, token in tokens.items()), "expired_preview")
    selected = [group[n] for n in numbers]
    for row in selected:
        _valid_preview(row, actor, event, now)

    # Bind this exact ordered selection to one host event. Retain only a
    # digest on its first durable command, including after previews expire.
    choice = _digest(_json([source, numbers]))
    previous = db.execute("SELECT selection FROM commands WHERE approval=?", (event,)).fetchone()
    if previous:
        _require(previous["selection"] == choice and all(
            r["outcome"] == "saved" and r["resolved_by"] == event for r in selected), "expired_preview")
        codes = [row["code"] for row in selected]
    else:
        _unused_approval(db, event)
        _require(all(row["outcome"] is None for row in selected), "expired_preview")
        edits = [json.loads(row["fields"])["code"] for row in selected if row["action"] != "create"]
        _require(len(edits) == len(set(edits)), "stale_revision")
        # All effects, including the outbox and erased proposal fields, share
        # one transaction. Any failure unwinds the entire selection.
        codes = [_commit(store, db, row, now, event) for row in selected]
        db.execute("UPDATE commands SET approval=?,selection=? WHERE id=?",
                   (event, choice, selected[0]["intent"]))
    tasks = [_describe(store, db, code) for code in codes]
    message = "Đã ghi sổ · " + ", ".join(f"{n} → {code}" for n, code in zip(numbers, codes)) + "."
    if previous:
        message += " Lệnh đã được ghi trước đó."
    result = {"state": "saved", "tasks": tasks, "numbers": list(numbers), "replayed": bool(previous),
              "message": message}
    if len(tasks) == 1:
        result["task"] = tasks[0]
    return result


def _result(store, db, code, replayed=False):
    if not code:
        return {"state": "discarded", "message": "Đã bỏ bản xem trước. Sổ việc không đổi.", "replayed": replayed}
    task = _describe(store, db, code)
    return {"state": "saved", "task": task, "replayed": replayed,
            "message": f"Đã ghi sổ · {code}. " + ("Lệnh đã được ghi trước đó." if replayed else "")}


def _reply(store, db, args, actor, now, event):
    _shape(args)
    _require(actor.channel == "zalo" and actor.reply_id and not actor.voice, "wrong_reply")
    text = unicodedata.normalize("NFC", actor.text).strip().casefold()
    match = re.fullmatch(r"hoãn ([1-9][0-9]{0,4}) phút", text)
    _require(text == "xong" or match, "wrong_reply")
    key = _digest(_json(["reply", event, actor.reply_id, text]))
    existing = db.execute("SELECT code FROM commands WHERE id=?", (key,)).fetchone()
    if existing:
        return _result(store, db, existing["code"], replayed=True)
    task = store._by_reply(db, actor.reply_id)
    _require(task, "wrong_reply")
    fields = {"code": task["code"], "revision": task["revision"]}
    if match:
        fields["minutes"] = int(match[1])
    result = store._apply(db, key, "snooze" if match else "done", now, fields)
    return _result(store, db, result["code"])


def _annotate(response, channels, notices, off):
    # Reopened cards need the same *current* delivery warnings as new ones.
    if response["state"] == "pending":
        response["previews"] = [_annotate(p, channels, notices.copy(), off) for p in response["previews"]]
        shown = [p["proposed"] for p in response["previews"]]
    else:
        shown = response.get("tasks", [response.get("task") or response.get("proposed") or {}])
    for item in shown:
        notice = _policy_notice(item, channels, off)
        if notice:
            item["delivery_notice"] = notice
    if any(item.get("needs_rebind") for item in shown):
        notices.append("Có việc cần kiểm tra lại liên kết. Chưa thể nhắc qua liên kết cũ.")
    # Neither a running scheduler nor a pending item implies that delivery is enabled.
    # A stale positive heartbeat is uncertain, not evidence that a channel is off.
    notice = ("Chưa bật nhắc Zalo và ứng dụng. Với cài đặt này, đến giờ sẽ không có thông báo."
              if len(off) == 2 else shown[0].get("delivery_notice", "") if len(shown) == 1 else "")
    if notice:
        prefix = {"preview": "Chưa lưu. ", "saved": "Đã ghi sổ. "}.get(response["state"], "")
        response = {"delivery_notice": prefix + notice, **response}
        if len(off) == 2:
            notices = [n for n in notices if not n.startswith("Chưa bật nhắc ")]
        notices.insert(0, notice)
    elif response["state"] == "saved" and len(shown) > 1:
        notices.extend(f'{item["code"]} · {item["delivery_notice"]}' for item in shown if "delivery_notice" in item)
    response.update(ok=True, channels=channels, notices=notices)
    if response["state"] in ("preview", "pending", "saved") and notices:
        response["message"] = " ".join([response["message"].strip(), *notices])
    return response


def run(store, actor, args, now):
    """No I/O beyond the ledger. Never surface exceptions or arbitrary host fields."""
    try:
        scope, event = _host(actor, now, [store.bindings["zalo"], store.bindings["push"]])
        _require(type(args) is dict and args.get("action") in _ACTIONS and len(_json(args)) <= 8192)
        action = args["action"]
        _require(not actor.reply_id or action == "reply", "wrong_reply")
        numbers = selection(actor.text)
        _require(bool(numbers) == (action == "confirm_numbers"), "confirmation_required")
        if unicodedata.normalize("NFC", actor.text).casefold() in _PENDING:
            _require(action == "pending", "confirmation_required")
        if action == "create" and actor.channel == "app":
            _require(getattr(actor, "ledger_requested", False) is True, "choose_calendar")
        store.refresh(now)
        health = store.status(now)
        channels, notices, off = _channel_report(health, store, actor)
        if action in ("list", "get", "status"):
            response = _query(store, args, action, now, health)
        else:
            with store._transaction() as db:
                if action in ("confirm", "discard"):
                    response = _resolve(store, db, args, actor, action, now, scope, event)
                elif action == "confirm_numbers":
                    response = _confirm_numbers(store, db, args, actor, now, scope, event, numbers)
                elif action == "pending":
                    response = _pending(store, db, args, actor, now, scope, event)
                elif action == "reply":
                    response = _reply(store, db, args, actor, now, event)
                else:
                    response = _preview(store, db, args, action, now, actor.received_at, scope, event)
        if action == "status" and (health["suppressed"] or health["no_device"]):
            notices.append(f'Ứng dụng có {health["suppressed"]} lượt không chuyển đến máy nào và '
                           f'{health["no_device"]} lượt thiếu thiết bị. Kiểm tra ghép máy và tuỳ chọn nhận.')
        return _annotate(response, channels, notices, off)
    except (StoreError, ValueError) as exc:
        return failure(str(exc))
    except (TypeError, AttributeError, KeyError, OverflowError, RecursionError):
        return failure("invalid_input")
    except (OSError, sqlite3.Error):
        return failure("busy")
