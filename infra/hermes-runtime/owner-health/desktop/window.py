"""COROS controls for Windows. Tk and the QR encoder load only on demand."""

from datetime import date, datetime, timedelta, timezone
from pathlib import Path
import queue
import re
import threading
import time
from urllib.parse import unquote, urlsplit


VN = timezone(timedelta(hours=7))
REGIONS = {"us": "Quốc tế · US", "eu": "Châu Âu · EU", "cn": "Trung Quốc · CN"}
KEEP = {
    "session": "Chỉ giữ trong phiên",
    "access": "Giữ đến khi hết hạn",
    "renew": "Giữ đến khi ngắt",
}
_RENEW_NOTICE = (
    "Hermes chỉ gia hạn khi anh hỏi, không tự đọc số liệu. Anh có thể phải quét lại "
    "nếu 180 ngày không hỏi, COROS thu hồi quyền hoặc gia hạn thất bại."
)
_RENEWAL = {
    "ready": ("Giữ đến khi ngắt", _RENEW_NOTICE),
    "uncertain": ("Chưa xác minh được lần gia hạn",
                  "Hermes không gửi lại yêu cầu gia hạn này. Anh có thể đọc đến khi quyền đọc "
                  "hết hạn hoặc COROS từ chối (401). Hãy ngắt kết nối và quét lại trước hạn."),
    "degraded": ("Chỉ được cấp quyền 30 ngày",
                 "COROS không cấp quyền gia hạn. Muốn tiếp tục sau hạn, anh cần ngắt kết nối "
                 "và quét lại."),
    "blocked": ("Quyền đọc đã bị khóa",
                "Không thể tiếp tục dùng liên kết này. Hãy ngắt kết nối rồi quét lại."),
}
_RESTART = "Sau khi dịch vụ khởi động lại, anh cần bật lại chia sẻ trên app Hermes và Zalo riêng."
METRICS = {
    "sleep": "Giấc ngủ", "steps": "Số bước", "heart_rate": "Nhịp tim",
    "sports": "Buổi tập", "recovery": "Hồi phục", "stress": "Căng thẳng",
    "weight": "Cân nặng", "sleep_hrv": "HRV khi ngủ", "health_check": "Kiểm tra sức khỏe",
    "daily_sleep": "Tổng giấc ngủ trong ngày", "sleep_stages": "Giai đoạn ngủ",
    "heart_rate_series": "Nhịp tim theo giờ", "stress_series": "Căng thẳng theo giờ",
    "training_load": "Tải tập", "fitness": "Thể lực", "training_schedule": "Lịch tập",
}
CHANNELS = {"admin": "Windows", "zalo": "Zalo riêng", "app": "App Hermes"}
RESULTS = {
    "pending": "Chưa có kết quả", "ok": "Đã đọc", "unconfirmed": "Chưa kiểm định dạng",
    "partial": "Có một phần", "cached": "Dùng bản tạm", "unsupported": "Chưa hỗ trợ",
    "no_data": "Chưa có dữ liệu", "format": "Chưa rõ định dạng", "error": "Có lỗi",
    "sign_in": "Cần liên kết lại", "stopped": "Đã dừng", "expired": "Hết hạn",
    "unavailable": "Chưa đọc được", "shape": "Mẫu đã che",
}
ERRORS = {
    "busy": "Dịch vụ đang bận. Hãy đợi một lát.",
    "already_linked": "Đã có liên kết cần xử lý trước khi ghép lại.",
    "revoke_pending": "Chưa xác nhận rút quyền COROS. Hãy lấy trạng thái để thử lại.",
    "consent": "Hãy kiểm tra lại các lựa chọn về quyền truy cập.",
    "rate_limit": "Đã đạt giới hạn lượt đọc. Hãy thử lại sau.",
    "approval": "COROS chưa xác nhận cấp quyền.",
    "expired": "Quyền truy cập hoặc mã ghép đã hết hạn.",
    "sign_in": "Cần kiểm tra và liên kết lại COROS.",
    "no_data": "Chưa có mẫu cho ngày này.", "date": "Hãy chọn lại ngày theo giờ Việt Nam.",
    "format": "Không tạo được mẫu an toàn.", "unsupported": "Nhóm này chưa được hỗ trợ.",
    "not_linked": "Chưa có liên kết còn hiệu lực.",
    "timeout": "Đã hết thời gian chờ.", "qr": "Mã ghép không hợp lệ hoặc không đúng vùng.",
    "stopped": "Đã ngừng chờ. Hãy lấy trạng thái để kiểm tra kết quả trên máy chủ.",
}
SHARE = (
    "Chỉ cho phép Hermes trả lời khi tôi hỏi trong app Hermes và Zalo riêng. "
    "Số liệu có thể chuyển tới mô hình AI, lưu trong lịch sử trò chuyện và "
    "xuất hiện trên thông báo, kể cả khi khóa màn hình.\n\n"
    "Tôi tin cậy mọi tiến trình cùng tài khoản hệ thống UID 10003. "
    "Chương trình chạy cùng UID có thể giả làm kênh của tôi.\n\n"
    "Bật chia sẻ trên cả hai kênh?"
)


def _require(condition):
    if not condition:
        raise ValueError("invalid")


def _stamp(value):
    _require(type(value) is int and 0 < value < 2**35)
    return datetime.fromtimestamp(value, VN).strftime("%d/%m/%Y  %H:%M")


def _date(value):
    _require(type(value) is str and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value))
    return date.fromisoformat(value)


def _status(reply, *, op="status", keep=None):
    """Keep only the fields actually displayed or used to authorize a control."""
    flags = ("linked", "pairing", "stored", "allow_store", "clients", "enabled",
             "revoke_pending", "expired", "can_forget", "sign_in")
    _require(type(reply) is dict and reply.get("ok") is True
             and all(type(reply.get(k)) is bool for k in flags))
    names = set(flags) | {"ok", "account", "expires", "metrics", "today"}
    if op == "link":
        names.add("protocol")
        _require(reply.get("protocol") in ("server/discover", "initialize"))
        _require(("renewal" in reply) == (keep == "renew"))
    if op == "forget":
        names.add("local_only")
        _require(reply.get("local_only") is True)
    if "renewal" in reply:
        names.add("renewal")
    _require(set(reply) == names)
    metrics = reply["metrics"]
    _require(type(metrics) is list and len(metrics) <= len(METRICS)
             and all(type(k) is str and k in METRICS for k in metrics)
             and len(metrics) == len(set(metrics)))
    state = {k: reply[k] for k in flags}
    account = reply["account"]
    if account is not None:
        _require(type(account) is dict and set(account) == {"region", "since"}
                 and account["region"] in REGIONS)
        state["account"] = REGIONS[account["region"]] + "   ·   " + _stamp(account["since"])
    else:
        state["account"] = None
    _require(not state["linked"] or account is not None)
    expires = reply["expires"]
    state["expires"] = _date(expires).strftime("%d/%m/%Y") if expires is not None else None
    if "renewal" in reply:
        renewal = reply["renewal"]
        _require(op != "forget" and account is not None and type(renewal) is dict
                 and set(renewal) == {"state", "access_expires"}
                 and type(renewal["state"]) is str and renewal["state"] in _RENEWAL)
        state["renewal"] = {"state": renewal["state"],
                            "access_expires": _date(renewal["access_expires"]).strftime("%d/%m/%Y")}
    counts = reply["today"]
    _require(type(counts) is dict and set(counts) in ({"zalo", "app"}, set(CHANNELS))
             and all(type(n) is int and n >= 0 for n in counts.values())
             and sum(counts.values()) <= 60)
    state["today"] = counts.copy()
    return state


def _allowed(state):
    names = {"status"}
    if state is None or state["pairing"]:
        return names
    names.add("history")
    if state["enabled"]:
        names.add("pause")
    if state["revoke_pending"]:
        names.add("retry")
    if state["can_forget"] and (state["expired"] or state["revoke_pending"]):
        names.add("forget")
    blocked = state.get("renewal", {}).get("state") == "blocked"
    if blocked or state["revoke_pending"] or state["sign_in"] or state["expired"]:
        if not state["revoke_pending"]:
            names.add("disconnect")
    elif state["linked"]:
        names.update(("disconnect", "shape"))
        if state["clients"] and not state["enabled"]:
            names.add("resume")
    elif state["account"] or state["stored"] or state["enabled"]:
        names.add("disconnect")
    else:
        names.update(("region", "link"))
    return names


def _statement(state):
    return "đã hết hạn" if state["expired"] else "đã tự rút trong ứng dụng COROS"


def _request(state, op, *, region=None, zone=False, accepted=False, keep=False,
             statement=None, metric=None, day=None):
    _require(op in _allowed(state))
    result = {"op": op}
    if op in ("link", "resume", "forget", "shape", "disconnect", "retry"):
        _require(accepted is True)
    if op == "link":
        if type(keep) is bool:  # Preserve the two original caller choices.
            keep = "access" if keep else "session"
        _require(region in REGIONS and zone is True and type(keep) is str and keep in KEEP
                 and (keep == "session" or state["allow_store"] is True))
        result.update(region=region, zone="Asia/Ho_Chi_Minh", accepted=True, keep=keep)
    elif op == "resume":
        result["accept_shared_uid"] = True
    elif op == "forget":
        _require(statement == _statement(state))
        result.update(accepted=True, statement=statement)
    elif op == "shape":
        age = (datetime.now(VN).date() - _date(day)).days
        _require(metric in METRICS and 0 <= age <= 6 and (metric != "training_load" or age == 0))
        result.update(metric=metric, day=day, accepted=True)
    return result


def _history(rows):
    _require(type(rows) is list and len(rows) <= 50)
    result = []
    for row in rows:
        _require(type(row) is dict and set(row) == {"at", "channel", "metrics", "code"})
        keys = row["metrics"]
        _require(type(keys) is list and 1 <= len(keys) <= 3)
        result.append((_stamp(row["at"]), CHANNELS[row["channel"]],
                       ", ".join(METRICS[k] for k in keys), RESULTS[row["code"]]))
    return result


# Keep this client independent of server modules. Accept only known shapes,
# including zeroed field labels (SpO2 -> spo0) and units. Never show free text.
_HEADINGS = frozenset((
    "Daily Health Data", "Daily Health Summary", "Steps", "Heart Rate", "Stress",
    "Weight History", "Daily Sleep", "Sleep Stages", "Sleep HRV", "Sleep HRV Overview",
    "Health Check", "Health Checks", "Health Check Time Series", "Heart Rate Time Series",
    "Heart Rate Time Series (bpm)", "Stress Time Series", "EvoLab", "EvoLab Overview",
    "Fitness Overview", "Training Load", "Training Load Assessment", "Recovery",
    "Recovery Status", "Training Schedule", "Sleep Overview", "Sport Records",
    "Date: 0000-00-00", "0000-00-00", "00:00 0 0 0 …", "chữ", "--",
    "main sleep window: 0000-00-00 00:00 - 0000-00-00 00:00",
    "Sport Records — 0000-00-00 to 0000-00-00 (0 records)",
))
_SPORT_OR_STEPS = re.compile(
    r"Duration: 0{1,3}:00:00(?: \| Distance: 0{1,5}\.00 km)?|Average Pace: 0{1,3}:00 /km|[0,]{1,7} steps")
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


def _mask(rows):
    _require(type(rows) is list and 1 <= len(rows) <= 12)
    for row in rows:
        _require(type(row) is str and 0 < len(row) <= 112)
        if row in _HEADINGS or _SPORT_OR_STEPS.fullmatch(row):
            continue
        title, span, dates = row.partition(" — ")
        if span:
            _require(title in _HEADINGS and title not in ("Sport Records", "Training Schedule")
                     and re.fullmatch("[A-Z][a-zA-Z ()]+", title) and _MASKED_RANGE.fullmatch(dates))
            continue
        key, _, value = row.removeprefix("00:00 ").partition(": ")
        if key in ("scheduled workouts", "completed workouts"):
            _require(re.fullmatch(r"0{1,6}|--|chữ", value))
            continue
        _require(_health_label(key) and _health_value(value))
    return "\n".join(rows)


def _save(path, rows):
    text = _mask(rows)
    target = Path(path)
    _require(target.is_absolute() and target.suffix.lower() == ".txt"
             and not target.drive.startswith("\\") and ":" not in target.name
             and not target.is_reserved())
    with target.open("x", encoding="utf-8") as handle:
        handle.write(text + "\n")


def _valid_qr(url, region):
    if (type(region) is not str or region not in REGIONS or type(url) is not str
            or not 1 <= len(url) <= 2048 or not url.isascii()):
        return False
    host = f"mcp{region}.coros.com"
    if not url.startswith("https://" + host + "/"):
        return False
    try:
        for _ in range(4):
            if any(c.isspace() or not c.isprintable() or c in "\\#" for c in url):
                return False
            parts = urlsplit(url)
            if parts.netloc != host or parts.path.startswith("//"):
                return False
            if "%" not in url:
                return True
            if re.search(r"%(?![a-fA-F0-9]{2})", url):
                return False
            url = unquote(url, errors="strict")
    except ValueError:
        pass
    return False


def _matrix(url):
    import qrcode

    qr = qrcode.QRCode(border=4, box_size=1, error_correction=qrcode.constants.ERROR_CORRECT_M)
    qr.add_data(url)
    qr.make(fit=True)
    return qr.get_matrix()


class _Job:
    """One blocking exchange. Only the Tk thread is allowed to touch widgets."""

    def __init__(self, request):
        self.request = request
        self.cancelled = threading.Event()
        self.events = queue.SimpleQueue()
        self.started = time.monotonic()
        self.wall = time.time()
        self.sent = False
        self.error = None

    def remaining(self):
        return 300 - max(time.monotonic() - self.started, time.time() - self.wall)

    def stop(self, reason):
        self.error = self.error or reason
        self.cancelled.set()

    def emit(self, event):
        if (self.request["op"] != "link" or self.sent or self.cancelled.is_set()
                or type(event) is not dict or set(event) != {"event", "url"}
                or event["event"] != "qr" or not _valid_qr(event["url"], self.request["region"])):
            self.stop("qr")
            raise ValueError("qr")
        self.sent = True
        try:
            matrix = _matrix(event["url"])
        except Exception:
            self.stop("qr")
            raise ValueError("qr") from None
        if self.cancelled.is_set() or self.remaining() <= 0:
            self.stop("timeout")
            raise ValueError("timeout")
        self.events.put(("qr", matrix))

    def work(self, exchange):
        try:
            reply = exchange(self.request.copy(), self.emit, self.cancelled)
            if self.request["op"] == "link" and not self.sent and reply.get("ok") is True:
                self.stop("qr")
        except Exception:
            reply = {"ok": False, "error": "unavailable"}
        self.events.put(("done", reply))


_INK, _MUTED, _PAPER, _CARD = "#163C39", "#4C6965", "#F0F5F3", "#FFFFFF"
_DARK, _GREEN, _MINT, _WARN = "#103D3A", "#096752", "#DDF4E8", "#FFF1D3"


class Window:
    def __init__(self, root, exchange):
        import tkinter as tk
        from tkinter import filedialog, messagebox, simpledialog, ttk

        self.tk, self.ttk = tk, ttk
        self.files, self.dialog, self.prompt = filedialog, messagebox, simpledialog
        self.root, self.exchange = root, exchange
        self.state = self.job = self.clock = None
        self.closed = False
        self.buttons = {}
        root.title("Hermes  ·  Kết nối COROS với máy chủ")
        root.configure(bg=_PAPER)
        root.geometry(f"{min(root.winfo_screenwidth() - 40, 1000)}x{min(root.winfo_screenheight() - 100, 744)}")
        root.minsize(760, 500)
        root.protocol("WM_DELETE_WINDOW", self.close)
        root.report_callback_exception = self._callback_error

        rail = tk.Frame(root, bg=_DARK, padx=18, pady=24)
        rail.pack(side="left", fill="y")
        logo = tk.Canvas(rail, width=48, height=48, bg=_DARK, highlightthickness=0)
        logo.pack(anchor="w")
        logo.create_oval(1, 1, 47, 47, fill="#9AF0C1", outline="")
        logo.create_line(8, 25, 16, 25, 21, 13, 27, 35, 32, 23, 39, 23,
                         fill=_DARK, width=3, joinstyle="round")
        self._label(rail, "Hermes", 21, "white", bold=True, wrap=170)
        self._label(rail, "Sức khỏe cá nhân", 10, "#B2DAD1", bottom=28, wrap=170)
        for op, title in (("status", "Lấy trạng thái"), ("history", "Lịch sử truy cập"),
                          ("shape", "Xem mẫu đã che")):
            b = tk.Button(rail, text=title, command=lambda key=op: self._open(key),
                          bg="#235950", fg="white", activebackground=_MINT, activeforeground=_INK,
                          disabledforeground="#92AEA7", font=("Segoe UI", 11, "bold"),
                          width=17, anchor="w", borderwidth=0, padx=12, pady=10, cursor="hand2")
            b.pack(fill="x", pady=4)
            self.buttons[op] = b
        tk.Label(rail, text="Giờ Việt Nam  ·  UTC+7", fg="#B2DAD1", bg=_DARK,
                 anchor="w", font=("Segoe UI", 9)).pack(side="bottom", fill="x")
        main = tk.Frame(root, bg=_PAPER)
        main.pack(side="left", fill="both", expand=True)
        foot = tk.Label(main, text="Đóng cửa sổ vẫn giữ liên kết. Để rút quyền, chọn “Ngắt kết nối”.",
                        fg=_MUTED, bg=_PAPER, font=("Segoe UI", 10), pady=10, wraplength=480)
        foot.pack(side="bottom", fill="x")
        self.view = tk.Canvas(main, bg=_PAPER, highlightthickness=0)
        scroll = ttk.Scrollbar(main, command=self.view.yview)
        scroll.pack(side="right", fill="y")
        self.view.configure(yscrollcommand=scroll.set)
        self.view.pack(fill="both", expand=True)
        self.body = tk.Frame(self.view, bg=_PAPER, padx=24, pady=18)
        self.slot = self.view.create_window(0, 0, anchor="nw", window=self.body)
        self.view.bind("<Configure>", lambda e: self.view.itemconfigure(self.slot, width=e.width))
        self.body.bind("<Configure>", lambda e: self.view.configure(scrollregion=self.view.bbox("all")))
        root.bind("<MouseWheel>", lambda e: self.view.yview_scroll(-int(e.delta / 40), "units"))
        self._home()

    def _callback_error(self, *_):
        if not self.closed:
            self._fail("unavailable")

    def close(self):
        self.closed = True
        if self.job:
            self.job.stop("stopped")
        self.root.destroy()

    def _label(self, parent, text, size=11, color=_INK, *, bold=False, bottom=5, wrap=None):
        label = self.tk.Label(parent, text=text, font=("Segoe UI", size, "bold" if bold else "normal"),
                              fg=color, bg=parent["bg"], anchor="w", justify="left",
                              wraplength=wrap or 490, borderwidth=0)
        label.pack(fill="x", pady=(0, bottom))
        if not wrap:
            label.bind("<Configure>", lambda e: label.configure(wraplength=max(100, e.width - 8)))
        return label

    def _card(self, title, bg=_CARD):
        card = self.tk.Frame(self.body, bg=bg, padx=19, pady=14)
        card.pack(fill="x", pady=6)
        self._label(card, title, 13, bold=True)
        return card

    def _row(self, parent):
        row = self.tk.Frame(parent, bg=parent["bg"])
        row.pack(fill="x", pady=4)
        return row

    def _button(self, row, text, command, *, secondary=False, danger=False):
        bg = "#FCE7DF" if danger else _MINT if secondary else _GREEN
        fg = "#8B301D" if danger else _GREEN if secondary else "white"
        button = self.tk.Button(row, text=text, command=command, font=("Segoe UI", 10, "bold"),
                                fg=fg, bg=bg, activebackground=_DARK, activeforeground="white",
                                borderwidth=0, padx=14, pady=8, cursor="hand2")
        button.pack(side="left", padx=(0, 8))
        return button

    def _check(self, parent, text):
        var = self.tk.BooleanVar(master=self.root, value=False)
        box = self.tk.Checkbutton(parent, text=text, variable=var, font=("Segoe UI", 10),
                                  fg=_INK, bg=parent["bg"], activebackground=parent["bg"],
                                  wraplength=440, justify="left", anchor="w", cursor="hand2")
        box.pack(fill="x", pady=3)
        box.bind("<Configure>", lambda e: box.configure(wraplength=max(100, e.width - 40)))
        return var

    def _select(self, parent, choices, prompt, *, inline=False):
        menu = self.ttk.Combobox(parent, values=tuple(choices.values()), state="readonly",
                                 font=("Segoe UI", 11), width=18 if inline else 28, exportselection=False)
        menu.set(prompt)
        menu.pack(fill="x", pady=(2, 8), side="left" if inline else "top", expand=inline)
        return lambda: next((k for k, v in choices.items() if menu.get() == v), None)

    def _page(self, title):
        self.clock = None
        for child in self.body.winfo_children():
            child.destroy()
        self.view.yview_moveto(0)
        for op, button in self.buttons.items():
            enabled = self.job is None and op in _allowed(self.state)
            button.configure(state="normal" if enabled else "disabled")
        self._label(self.body, "COROS    /    QUẢN LÝ QUYỀN", 9, _GREEN, bold=True, bottom=2)
        self._label(self.body, title, 20, bold=True, bottom=10)

    def _home(self, notice=None, *, warning=False, suggestion=None):
        self._page("Kết nối sức khỏe")
        state = self.state
        if notice:
            self._card(notice, _WARN if warning else _MINT)
        if state is None:
            card = self._card("Kiểm tra liên kết")
            self._label(card, "Lấy trạng thái để xem COROS đã kết nối hay chưa. "
                        "Bước này không đọc chỉ số sức khỏe và không khởi động đăng nhập.")
            self._button(self._row(card), "Lấy trạng thái", lambda: self._open("status"))
            card = self._card("Anh quyết định khi nào chia sẻ")
            self._label(card, "1    Chọn vùng tài khoản và quét mã bằng điện thoại.")
            self._label(card, "2    Xem quyền đã cấp. Chỉ bật chia sẻ khi muốn hỏi Hermes.")
            self._label(card, "3    Tạm dừng trả lời hoặc ngắt liên kết bất cứ lúc nào.")
            self._label(card, _RESTART, 10, _MUTED)
            return
        if state["pairing"]:
            self._card("Đang ghép tài khoản. Hãy lấy trạng thái sau khi hoàn tất.", _WARN)
            return
        actions = _allowed(state)
        if "link" in actions:
            self._link_form(suggestion)
        else:
            self._account(actions)
        counts = state["today"]
        card = self._card(f"Hôm nay    {sum(counts.values())} / 60 lượt")
        self._label(card, "    ·    ".join(f"{CHANNELS[k]}  {counts.get(k, 0)}"
                                          for k in ("app", "zalo", "admin")), 10, _MUTED)

    def _keep_choice(self, card):
        if not self.state["allow_store"]:
            self._label(card, "Chỉ giữ trong phiên", 11, _GREEN, bold=True)
            self._label(card, "Máy chủ chưa cho phép lưu quyền. Khi dịch vụ khởi động lại, "
                        "anh cần quét mã mới.", 10, _MUTED)
            return lambda: "session"
        self._label(card, "Thời hạn giữ quyền trên máy chủ", 11, bold=True)
        row = self._row(card)
        selected = self.tk.StringVar(master=self.root, value="session")
        info = self._label(card, "", 10, _MUTED)
        notes = {
            "session": "Chỉ giữ trong bộ nhớ. Cần quét mã mới khi dịch vụ khởi động lại.",
            "access": "Lưu quyền đọc đến ngày COROS cấp, không gia hạn. Hết hạn cần quét lại.",
            "renew": _RENEW_NOTICE + " COROS cũng có thể chỉ cấp quyền đọc 30 ngày.",
        }

        def describe():
            info.configure(text=notes[selected.get()])

        for index, (value, text) in enumerate(KEEP.items()):
            row.columnconfigure(index, weight=1, uniform="duration")
            item = self.tk.Radiobutton(
                row, text=text, value=value, variable=selected, command=describe,
                font=("Segoe UI", 10), fg=_INK, bg=_PAPER, selectcolor=_MINT,
                activebackground=_MINT, cursor="hand2", wraplength=132, justify="left", anchor="w")
            item.grid(row=0, column=index, sticky="nsew", padx=(0, 4), ipady=4)
            item.bind("<Configure>", lambda e, b=item: b.configure(wraplength=max(65, e.width - 34)))
        describe()
        return selected.get

    def _link_form(self, suggestion):
        card = self._card("Chưa liên kết   ·   Chọn vùng tài khoản")
        self._label(card, "Gợi ý dựa trên mạng của máy chủ. Hãy chọn vùng đăng ký COROS của anh.",
                    10, _MUTED)
        if suggestion:
            self._label(card, "Gợi ý từ máy chủ   ·   " + REGIONS[suggestion], 11, _GREEN, bold=True)
        row = self._row(card)
        self._button(row, "Gợi ý vùng", lambda: self._open("region"), secondary=True)
        region = self._select(row, REGIONS, "Chọn vùng COROS", inline=True)
        zone = self._check(card, "Tôi xác nhận tài khoản dùng giờ Việt Nam (UTC+7).")
        accept = self._check(card, "Tôi đồng ý cấp quyền chung đọc và ghi của COROS. "
                             "Dịch vụ Hermes tại đây chỉ cho phép đọc.")
        keep = self._keep_choice(card)
        self._label(card, _RESTART, 10, _MUTED)

        def link():
            self._open("link", region=region(), zone=zone.get(), accepted=accept.get(),
                       keep=keep())

        self._button(self._row(card), "Tạo mã liên kết", link)

    def _account(self, actions):
        s = self.state
        renewal = s.get("renewal")
        mode = renewal["state"] if renewal else None
        issue = "shape" not in actions
        title = ("Liên kết đã hết hạn" if s["expired"] else
                 "Chưa xác nhận rút quyền" if s["revoke_pending"] else
                 "Cần liên kết lại" if issue else "Đã liên kết COROS")
        card = self._card(title, _WARN if issue or mode in ("uncertain", "degraded") else _MINT)
        if s["account"]:
            self._label(card, s["account"])
        if renewal:
            if not issue or mode == "blocked":
                heading, note = _RENEWAL[mode]
                self._label(card, heading, 11, bold=True)
                self._label(card, note, 10, _INK)
            self._label(card, "Hạn quyền đọc hiện tại   ·   " + renewal["access_expires"], 10, _MUTED)
            if s["expires"] and mode != "degraded":
                self._label(card, "Hạn quyền gia hạn   ·   " + s["expires"], 10, _MUTED)
        else:
            if not issue:
                self._label(card, "Đã lưu đến khi hết hạn, không gia hạn" if s["stored"]
                            else "Chỉ giữ trong phiên. Cần quét lại khi dịch vụ khởi động lại.")
            if s["expires"]:
                self._label(card, "Hạn quyền đọc   ·   " + s["expires"], 10, _MUTED)
        if issue:
            self._label(card, "Hãy kiểm tra quyền trong COROS trước khi liên kết lại. "
                        "Nếu không rút được từ đây, hãy tự rút quyền trong ứng dụng COROS.")
        if "pause" in actions or "resume" in actions:
            share = self._card("Chia sẻ không khả dụng" if issue else
                               "Đang chia sẻ khi anh hỏi" if s["enabled"] else "Chia sẻ đang tắt")
            self._label(share, _RESTART + " Tạm dừng vẫn giữ liên kết COROS.")
            if "pause" in actions:
                self._button(self._row(share), "Tạm dừng chia sẻ", lambda: self._open("pause"))
            else:
                self._button(self._row(share), "Bật chia sẻ", lambda: self._confirm("resume", SHARE))
        elif not issue:
            self._label(card, "Máy chủ chưa mở chia sẻ cho app Hermes và Zalo riêng.")
        card = self._card("Quản lý quyền truy cập")
        if "disconnect" in actions:
            self._label(card, "Ngắt kết nối sẽ dừng chia sẻ và yêu cầu COROS rút quyền truy cập.")
            self._button(self._row(card), "Ngắt kết nối", lambda: self._confirm(
                "disconnect", "Dừng chia sẻ và yêu cầu COROS rút quyền? Muốn kết nối lại cần quét mã mới."),
                danger=True)
        if "retry" in actions:
            self._button(self._row(card), "Thử lại việc rút quyền", lambda: self._confirm(
                "retry", "Gửi lại yêu cầu rút quyền truy cập tới COROS?"))
        if "forget" in actions:
            self._label(card, "Quên chỉ xóa liên kết trên máy chủ Hermes. "
                        "Thao tác này không rút quyền tại COROS.", 10, _MUTED)
            self._button(self._row(card), "Quên trên máy chủ", self._forget, danger=True)

    def _confirm(self, op, text, **kwargs):
        if self.dialog.askyesno("Xác nhận quyền COROS", text, parent=self.root, default="no"):
            self._open(op, accepted=True, **kwargs)

    def _forget(self):
        statement = _statement(self.state)
        text = self.prompt.askstring("Quên trên máy chủ",
            "Chỉ tiếp tục sau khi tự kiểm tra quyền trong COROS. "
            "Liên kết sẽ bị xóa cục bộ. Để xác nhận, hãy nhập đúng câu sau\n\n" + statement,
            parent=self.root)
        if text is not None:
            self._open("forget", accepted=True, statement=text)

    def _show_history(self, rows):
        self._page("Lịch sử truy cập")
        self._label(self.body, "Tối đa 50 lượt gần nhất. Chỉ hiện thời điểm, kênh, "
                    "nhóm chỉ số và kết quả. Thời gian theo giờ Việt Nam.", 10, _MUTED)
        if not rows:
            self._card("Chưa có lượt truy cập.")
        for at, channel, metrics, code in rows:
            item = self.tk.Frame(self.body, padx=14, pady=8, bg=_CARD)
            item.pack(fill="x", pady=3)
            self._label(item, f"{at}    ·    {channel}    ·    {code}", 10, _GREEN, bold=True)
            self._label(item, metrics, 11, bottom=0)

    def _shape_form(self):
        self._page("Kiểm tra định dạng")
        card = self._card("Chọn một nhóm và một ngày")
        self._label(card, "Đây là một lần đọc thật từ COROS, kể cả khi chia sẻ đang tắt. "
                    "Mẫu chỉ giữ tên trường, hình dạng số và đơn vị để kiểm tra định dạng.")
        metric = self._select(card, METRICS, "Chọn nhóm chỉ số")
        today = datetime.now(VN).date()
        days = {(today - timedelta(days=i)).isoformat():
                (today - timedelta(days=i)).strftime("%d/%m/%Y") + ("   ·   Hôm nay" if not i else "")
                for i in range(7)}
        day = self._select(card, days, "Chọn ngày theo giờ Việt Nam")
        self._label(card, "Tải tập chỉ hỗ trợ hôm nay. Mỗi lần đọc đều tính vào hạn mức.", 10, _MUTED)

        def confirm():
            key, value = metric(), day()
            if not key or not value or (key == "training_load" and value != today.isoformat()):
                self.dialog.showinfo("Chọn lại", "Chọn nhóm và ngày hợp lệ.", parent=self.root)
                return
            self._confirm("shape", f"Đọc một lần từ COROS để lấy mẫu đã che?\n\n"
                          f"{METRICS[key]}   ·   {days[value]}\n\nMẫu sẽ không tự lưu.",
                          day=value, metric=key)

        self._button(self._row(card), "Xác nhận lấy mẫu", confirm)

    def _show_mask(self, request, rows):
        text = _mask(rows)
        self._page("Mẫu đã che")
        card = self._card(METRICS[request["metric"]] + "   ·   " +
                          _date(request["day"]).strftime("%d/%m/%Y"))
        self._label(card, "Các chữ số 0 chỉ minh họa định dạng. Mẫu không chứa số đo thực.", 10, _MUTED)
        self._label(card, text, 11)

        def save():
            path = self.files.asksaveasfilename(parent=self.root, title="Lưu mẫu đã che vào tệp mới",
                defaultextension=".txt", initialfile="mau-coros.txt", filetypes=[("Văn bản", "*.txt")])
            if path:
                try:
                    _save(path, rows)
                except (OSError, ValueError):
                    self.dialog.showwarning("Chưa lưu", "Hãy chọn tệp .txt mới trên máy.",
                                            parent=self.root)
                else:
                    self.dialog.showinfo("Đã lưu", "Đã lưu mẫu đã che.", parent=self.root)

        self._button(self._row(card), "Lưu mẫu đã che…", save, secondary=True)

    def _show_qr(self, matrix):
        self._page("Quét mã bằng điện thoại")
        region = self.job.request["region"]
        self._label(self.body, f"Kiểm tra địa chỉ mcp{region}.coros.com trước khi cấp quyền. "
                    "Không gửi mã này cho người khác.", 10, _MUTED)
        self.clock = self._label(self.body, "", 11, _GREEN, bold=True)
        self._button(self._row(self.body), "Hủy ghép", self._cancel, secondary=True)
        count = len(matrix)
        scale = max(2, min(7, int(min(384, self.view.winfo_width() - 60,
                                      self.view.winfo_height() - 205)) // count))
        canvas = self.tk.Canvas(self.body, bg=_CARD, highlightthickness=0,
                                width=scale * count, height=scale * count)
        canvas.pack(pady=6)
        for y, row in enumerate(matrix):
            start = None
            for x, dark in enumerate([*row, False]):
                if dark and start is None:
                    start = x
                if not dark and start is not None:
                    canvas.create_rectangle(start * scale, y * scale, x * scale, (y + 1) * scale,
                                            outline="", fill="black")
                    start = None

    def _open(self, op, **kwargs):
        if self.job or self.closed or op not in _allowed(self.state):
            return
        if op == "shape" and not kwargs:
            self._shape_form()
            return
        try:
            request = _request(self.state, op, **kwargs)
        except ValueError:
            message = {"link": "Chọn vùng và xác nhận múi giờ cùng quyền truy cập.",
                       "forget": "Câu xác nhận chưa khớp."}.get(op, "Hãy kiểm tra lại lựa chọn.")
            self.dialog.showwarning("Chưa thực hiện", message, parent=self.root)
            return
        self.job = _Job(request)
        self._page("Đang xử lý…")
        if op == "link":
            self._label(self.body, "Đang yêu cầu mã ghép. Thời gian chờ tối đa 5 phút.")
            self._button(self._row(self.body), "Hủy ghép", self._cancel, secondary=True)
        threading.Thread(target=self.job.work, args=(self.exchange,), daemon=True).start()
        self.root.after(80, self._poll)

    def _cancel(self):
        if self.job:
            self.job.stop("stopped")
            self._page("Đang hủy ghép…")

    def _fail(self, reason):
        if self.job:
            self.job.stop("stopped")
            self.job = None
        self.state = None
        self._home(ERRORS.get(reason, "Chưa xác minh được kết quả. Hãy lấy lại trạng thái."),
                   warning=True)

    def _poll(self):
        job = self.job
        if self.closed or job is None:
            return
        if job.request["op"] == "link" and job.remaining() <= 0:
            job.stop("timeout")
        if job.error:
            self._fail(job.error)
            return
        while True:
            try:
                kind, value = job.events.get_nowait()
            except queue.Empty:
                break
            if kind == "done":
                self.job = None
                self._finish(job.request, value)
                return
            self._show_qr(value)
        if self.clock:
            seconds = max(0, min(300, int(job.remaining() + 0.999)))
            self.clock.configure(text=f"Mã sẽ ẩn sau   {seconds // 60}:{seconds % 60:02d}")
        self.root.after(100, self._poll)

    def _finish(self, request, reply):
        try:
            _require(type(reply) is dict)
            if reply.get("ok") is not True:
                reason = reply.get("error")
                self._fail(reason if type(reason) is str else None)
                return
            op = request["op"]
            if op == "region":
                _require(reply["region"] in REGIONS)
                self._home(suggestion=reply["region"])
            elif op == "history":
                self._show_history(_history(reply["history"]))
            elif op == "shape":
                self._show_mask(request, reply["mask"])
            else:
                self.state = _status(reply, op=op, keep=request.get("keep"))
                notice = {"link": "Đã ghép tài khoản. Hãy kiểm tra quyền chia sẻ."
                          if "shape" in _allowed(self.state) else None,
                          "forget": "Đã quên liên kết cục bộ trên máy chủ Hermes."}.get(op)
                self._home(notice)
        except (ValueError, KeyError, TypeError, OverflowError, OSError):
            self._fail("unavailable")


def run(exchange):
    import tkinter as tk

    root = tk.Tk()
    Window(root, exchange)
    root.mainloop()
