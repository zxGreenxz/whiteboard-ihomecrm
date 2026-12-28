"""Read-only task digest for the owner. No retained rows, outbound client or job registration."""
from __future__ import annotations

import hashlib
import json
import re
import time
from datetime import date, datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP

from .runtime import _unique_keys
from .times import _VN


_SERVER = "ihomecrm"
_DAY = "crm_read_my_day"
_BOARD = "crm_read_report"
_TASKS = "crm_read_tasks"
_UUID = re.compile(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}")
_DAY_LIMIT = 24
_WINDOWS = ("today", "yesterday", "week_to_date", "previous_week", "range")


class Unavailable(Exception):
    """One source cannot establish a number."""


class Refused(Exception):
    """No part of this response should leave the reader."""


class Changed(Exception):
    """Retry the entire read at most once. Never combine pages from two reads."""


def _need(ok):
    if not ok:
        raise Unavailable()


def _uid(x):
    return type(x) is str and bool(_UUID.fullmatch(x))


def _num(x):
    _need(type(x) is int and 0 <= x <= 2**53-1)
    return x


def _day(value):
    if type(value) is not str or not re.fullmatch(r"[1-9]\d{3}-\d\d-\d\d", value, re.ASCII):
        raise ValueError("date")
    return date.fromisoformat(value)


def window(args, today):
    if type(args) is not dict or args.get("window") not in _WINDOWS:
        raise ValueError("window")
    key = args["window"]
    if key == "range":
        if set(args) != {"window", "from_date", "to_date"}:
            raise ValueError("range")
        first, last = _day(args["from_date"]), _day(args["to_date"])
        if last > today or not 0 <= (last - first).days <= 6:
            raise ValueError("date")
    else:
        if set(args) != {"window"}:
            raise ValueError("extra")
        last = today - timedelta(days=1 if key == "yesterday" else 0)
        first = last
        if key in ("week_to_date", "previous_week"):
            first -= timedelta(days=today.weekday())
            if key == "previous_week":
                last = first - timedelta(days=1)
                first -= timedelta(days=7)
    return first.isoformat(), last.isoformat()


def _timestamp(value):
    _need(type(value) is str and len(value) <= 40 and "T" in value)
    try:
        at = datetime.fromisoformat(value)
        _need(at.tzinfo is not None)
        return at.astimezone(_VN)
    except (ValueError, OverflowError):
        raise Unavailable() from None


def _ratio(numerator, total):
    if not total:
        return None
    return str((Decimal(numerator) * 100 / total).quantize(Decimal(".1"), rounding=ROUND_HALF_UP))


def _scope(org, actor):
    if not _uid(org) or not _uid(actor):
        raise Refused()
    return hashlib.sha256(("ihomecrm\0" + org + "\0" + actor).encode()).hexdigest()


def _request(ctx, tool, args, timeout):
    # The native server connection owns authentication, scope, consent and refresh.
    # The caller cannot supply a server, a URL, a credential or arbitrary MCP input.
    if tool not in (_DAY, _BOARD, _TASKS):
        raise Refused()
    try:
        value = ctx.call_mcp(_SERVER, tool, args, timeout=timeout)
    except PermissionError:
        raise Refused() from None
    except Exception:
        raise Unavailable() from None
    _need(type(value) is dict and value.get("ok") is True and "error" not in value and not value.get("truncated"))
    raw = value.get("result")
    if type(raw) is str:
        _need(len(raw) <= 65536)
        try:
            raw = json.loads(raw, object_pairs_hook=_unique_keys)
        except (ValueError, RecursionError):
            raise Unavailable() from None
    _need(type(raw) is dict and "error" not in raw)
    return raw


class Reader:
    """Single request. The current owner, company, calendar day and data fingerprint must survive."""
    def __init__(self, ctx, guard, start, end, now, *, expected_scope=None):
        self.ctx, self.guard, self.clock = ctx, guard, now
        self.start, self.end = start, end
        self.day = datetime.fromtimestamp(now(), _VN).date().isoformat()
        self.org = self.owner = self.digest = None
        self.expected = expected_scope
        self.calls, self.until = 0, time.monotonic() + 55
        self.first_at = self.last_at = None

    def _check(self):
        try:
            self.guard()
        except Exception:
            raise Refused() from None
        if datetime.fromtimestamp(self.clock(), _VN).date().isoformat() != self.day:
            raise Refused()

    def _read(self, tool, domain, **args):
        self._check()
        seconds = self.until - time.monotonic()
        # One reserved final owner/period proof, independent of optional sources.
        final = tool == _DAY and args.get("section") == "task_period"
        _need(seconds >= (1 if final else 8) and self.calls < (64 if final else 63))
        self.calls += 1
        result = _request(self.ctx, tool, args, min(12, int(seconds) - (0 if final else 7)))
        self._check()
        org = result.get("organizationId")
        if not _uid(org) or (self.org is not None and self.org != org):
            raise Refused()
        self.org = org
        _need(result.get("domain") == domain)
        if tool != _TASKS:
            at = _timestamp(result.get("fetchedAt"))
            _need(abs(at.timestamp() - self.clock()) <= 90 and at.date().isoformat() == self.day)
        return result

    def _page(self, section, offset=0, limit=_DAY_LIMIT):
        period = section == "task_period"
        day = self.end if period else self.day
        args = dict(section=section, date=day, offset=offset, limit=limit)
        if period:
            args["fromDate"] = self.start
        page = self._read(_DAY, "my_day", **args)
        user = page.get("userId")
        scope = _scope(self.org, user)
        if (self.owner is not None and self.owner != user) or (self.expected is not None and self.expected != scope):
            raise Refused()
        self.owner = user
        total, items = _num(page.get("total")), page.get("items")
        _need(page.get("section") == section and page.get("date") == day and _num(page.get("offset")) == offset
              and total <= 100000 and type(items) is list and len(items) == min(limit, max(0, total - offset))
              and all(type(x) is dict for x in items))
        if "nextOffset" not in page or (page["nextOffset"] is not None and type(page["nextOffset"]) is not int):
            raise Unavailable()
        _need(page["nextOffset"] == (offset + limit if offset + limit < total else None))
        if period:
            evidence = {"from": self.start, "to": self.end, "measured_to": self.end, "as_of": page["fetchedAt"]}
            stamp = page.get("digest")
            _need(page.get("period") == evidence and type(stamp) is str and re.fullmatch("[0-9a-f]{64}", stamp))
            # fetchedAt advances per RPC. Compare the complete ordered projection
            # and the period, not the clock. A backwards clock invalidates the run.
            proof = (stamp, total)
            if self.digest is not None and (proof != self.digest or page["fetchedAt"] < self.last_at):
                raise Changed()
            self.digest = proof
            self.last_at = page["fetchedAt"]
            self.first_at = self.first_at or self.last_at
        return page

    def _rows(self, section):
        offset, total, rows = 0, None, []
        while True:
            page = self._page(section, offset)
            if total is not None and total != page["total"]:
                raise Changed()
            total = page["total"]
            rows.extend(page["items"])
            offset = page["nextOffset"]
            if offset is None:
                _need(len(rows) == total)
                return rows

    def _period(self):
        rows = self._rows("task_period")
        total = on_time = measured = 0
        previous = ""
        for item in rows:
            uid = item.get("userId")
            _need(_uid(uid) and uid > previous)
            previous = uid
            size, good = _num(item.get("jobs_total")), _num(item.get("jobs_done_ontime"))
            _need(size >= good)
            total += size
            on_time += good
            measured += int(size > 0)
        return dict(from_date=self.start, to_date=self.end, eligible=total, on_time=on_time,
                    late_or_open_overdue=total-on_time, percent=_ratio(on_time, total),
                    members=len(rows), members_with_work=measured,
                    scope="Nhóm quản lý trong báo cáo nhân sự của CRM. Tính cả lượt lịch hợp lệ.",
                    note="Phần còn lại gồm cả xong muộn và chưa xong đã trễ." if total else
                         "Chưa có việc đủ điều kiện tính tỷ lệ.")

    def _board(self, completed=False):
        params = (dict(status="COMPLETED", kind="completed", fromDate=self.start, toDate=self.end)
                  if completed else dict(status="IN_PROGRESS"))
        r = self._read(_BOARD, "report", report="tasks_board", params=params, offset=0, limit=1)
        # Only the server's totals are used, never the rows or the top-20 assignees.
        _need(r.get("report") == "tasks_board" and r.get("source") == "crm.jobs_board_v1"
              and r.get("offset") == 0 and r.get("sourceCapped") is False and r.get("unavailable", True) is None)
        summary = r.get("summary")
        _need(type(summary) is dict)
        total, late = _num(summary.get("total")), _num(summary.get("overdue"))
        _need(total >= late)
        if completed:
            return dict(closed=total, label="Phiếu trạng thái đã xong trong kỳ. Không suy ra người hoàn thành.")
        return dict(open=total, overdue=late, label="Bảng việc hiện tại, theo phạm vi CRM.")

    def _given(self):
        r = self._read(_TASKS, "tasks", givenByMe=True, status="IN_PROGRESS", limit=1)
        summary = r.get("summary")
        _need(type(summary) is dict)
        size = _num(summary.get("count"))
        _need(type(summary.get("givenByMe")) is dict and _num(summary["givenByMe"].get("count")) == size)
        return dict(open=size, label="Bộ lọc anh giao cho người khác, có thể gồm phiếu chưa gán người.")

    def _held(self):
        return dict(count=self._page("held", limit=1)["total"], label="Đang tạm giữ tại lúc đọc.")

    def _personal(self, links):
        rows = self._rows("jobs")
        # No digest on this legacy section. For a multi-page result check the
        # full ordered projection again before reporting a union or examples.
        if len(rows) > _DAY_LIMIT and rows != self._rows("jobs"):
            raise Changed()
        seen, open_now, review = set(), [], set()
        assigned = created = both = 0
        instant = datetime.fromtimestamp(self.clock(), _VN)
        for row in rows:
            uid = row.get("id")
            _need(_uid(uid) and uid not in seen and "review" in row and "deadline" in row)
            seen.add(uid)
            mine, by_me = row.get("assigneeId") == self.owner, row.get("creatorId") == self.owner
            _need(mine or by_me)
            if row.get("review") in ("redo", "blocked"):
                review.add(uid)
                continue
            _need(row.get("review") in (None, "reported") and row.get("status") in ("IN_PROGRESS", "COMPLETED"))
            if row["status"] == "COMPLETED":
                continue
            assigned += mine
            created += by_me
            both += mine and by_me
            due = _timestamp(row["deadline"]) if row["deadline"] is not None else None
            if due:
                state = "overdue" if due < instant else "due_today" if due.date() == instant.date() else "later"
            else:
                state = "undated"
            open_now.append((state, due, uid, row.get("code")))
        counts = {s: sum(item[0] == s for item in open_now) for s in ("overdue", "due_today", "later", "undated")}
        result = dict(open=len(open_now), assigned=assigned, created=created, self_assigned=both,
                      review_again=len(review), **counts,
                      label="Việc liên quan anh trong mục Hôm nay. Tự giao chỉ tính một lần. Tách việc trả lại hoặc bị chặn.")
        if links:
            # Build only a relative route from the verified job ID. Never use
            # an address, description or instruction returned by another user.
            examples = []
            for state, due, uid, code in sorted((r for r in open_now if r[0] in ("overdue", "due_today")),
                                                key=lambda r: (r[1], r[2]))[:3]:
                safe = code if type(code) is str and re.fullmatch(r"[a-zA-Z0-9_-]{1,48}", code) else None
                examples.append(dict(code=safe, state=state, deadline=due.isoformat(), path="/tasks?job=" + uid))
            result["priority"] = examples
        return result

    def digest_for_owner(self, links):
        metrics = self._period()
        sections = {}
        missing = []
        for key, load in (("current_board", self._board), ("period_board", lambda: self._board(True)),
                          ("related_today", lambda: self._personal(links)), ("delegated_now", self._given),
                          ("held_now", self._held)):
            try:
                sections[key] = load()
            except Unavailable:
                missing.append(key)
        # No cached digest may survive a membership, scope or connection change.
        self._page("task_period", limit=1)
        self._check()
        return dict(ok=True, state="partial" if missing else "ready", period=metrics, **sections,
                    missing=missing, first_as_of=self.first_at, checked_as_of=self.last_at, today=self.day,
                    note="Không cộng giữa các nguồn. Mục thiếu chưa đọc được. Số có thể đổi khi đọc lại.",
                    sent=False)


def _failure(reason):
    messages = {
        "invalid_period": "Chọn hôm nay, hôm qua, tuần này đến hôm nay, tuần trước hoặc 1–7 ngày đã đến.",
        "denied": "Không xác minh được chủ, công ty hoặc quyền xem báo cáo. Không dùng số đã đọc trước đó.",
        "unavailable": "Chưa đọc được báo cáo theo kỳ. Không thể kết luận số việc.",
        "changed": "Dữ liệu đã thay đổi trong khi đọc. Chưa thể chốt báo cáo.",
    }
    return dict(ok=False, error=reason, message=messages[reason], sent=False)


def build(ctx, guard, args, *, now=time.time, expected_scope=None, links=False):
    """Build afresh. A queued period binds a company, owner and dates, never a saved payload."""
    today = datetime.fromtimestamp(now(), _VN).date()
    try:
        start, end = window(args, today)
    except ValueError:
        return _failure("invalid_period")
    for attempt in range(2):
        run = Reader(ctx, guard, start, end, now, expected_scope=expected_scope)
        try:
            if run.day != today.isoformat():
                raise Refused()
            return run.digest_for_owner(links)
        except Changed:
            if attempt or not run.org or not run.owner:
                return _failure("changed")
            # Do not rebind an in-flight lookup to a new company.
            expected_scope = _scope(run.org, run.owner)
        except Refused:
            return _failure("denied")
        except Unavailable:
            return _failure("unavailable")


def prepare_period(ctx, guard, *, company, owner, cadence, scheduled_day, now=time.time):
    """Operator-only preview for the last closed day or week. No job, writer or transport.
    The calling service must supply a live grant on every guard() call. Never accept a
    user-supplied organization from chat. A stale/different day's run is not replayed.
    """
    today = datetime.fromtimestamp(now(), _VN).date()
    if (scheduled_day != today.isoformat() or cadence not in ("daily", "weekly")
            or cadence == "weekly" and today.weekday() != 0 or not _uid(company) or not _uid(owner)):
        return _failure("invalid_period")
    args = {"window": "previous_week" if cadence == "weekly" else "yesterday"}
    return build(ctx, guard, args, now=now, expected_scope=_scope(company, owner))


def register(ctx, identity, toolset):
    schema = {
        "name": identity.REPORT,
        "description": (
            "Chỉ đọc báo cáo việc iHome cho chủ. Dùng khi hỏi tóm tắt ngày, tuần hoặc tỷ lệ đúng hạn. "
            "Hỏi rõ kỳ nếu mơ hồ. Nêu kỳ, giờ chốt Việt Nam và nguồn. Không cộng giữa các nguồn, "
            "không dùng số đóng phiếu thay cho hiệu quả nhân sự. Mục missing là chưa đọc được, không phải 0. "
            "Chỉ trả lời cuộc trò chuyện hiện tại. Không ghi CRM, nhắn người khác hay hẹn tự gửi."
        ),
        "parameters": {
            "type": "object", "additionalProperties": False, "required": ["window"],
            "properties": {
                "window": {"type": "string", "enum": list(_WINDOWS),
                           "description": "Tuần bắt đầu thứ Hai. previous_week là tuần đã khép lại. range cần hai mốc."},
                "from_date": {"type": "string", "description": "Chỉ range. YYYY-MM-DD theo giờ Việt Nam."},
                "to_date": {"type": "string", "description": "Chỉ range, tính cả ngày cuối. Tối đa 7 ngày."},
            },
        },
    }

    def report(args, *, session_id="", **kwargs):
        try:
            guard = identity.report_guard(session_id)
            actor = guard()
            result = build(ctx, guard, args, links=actor.channel == "app")
            guard()
            # The operator can remove the read grant while the final call is in flight.
            if _SERVER not in ctx._mcp_allowlist(ctx.plugin_id):
                raise Refused()
        except Exception:
            result = _failure("denied")
        return json.dumps(result, ensure_ascii=False, allow_nan=False)

    if ctx.register_tool(name=identity.REPORT, toolset=toolset, schema=schema, handler=report) is None:
        raise RuntimeError("owner_task_report_registration_failed")
