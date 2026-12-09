"""Bộ lọc markdown TẤT ĐỊNH cho chữ gửi ra Zalo (Đợt 5 lời thoại, 09/12/2026).

Zalo không dựng markdown: dấu `, **, __, tiêu đề #, bảng |, khối ``` hiện nguyên ký hiệu cho người đọc. SOUL / skill vẫn dặn mô hình
không viết markdown; đây là lớp chắc chắn ở đường gửi ra (ZaloNativeAdapter.send), chạy trên mọi tin trước khi tới worker.

Chỉ bỏ ký hiệu, không đổi chữ: giữ nguyên xuống dòng, khoảng trắng, gạch đầu dòng «- », số tiền (1.200.000 đ, 1,5), mã phiếu, mã xem trước
XT-…, dấu gạch dưới trong tên (zimg_…, nguyen_van_a), đường link (kể cả link có __ hay *). Tin không có ký hiệu nào thì trả lại nguyên
chuỗi. Tin máy chủ dựng (tinXemTruoc, tinKetQua, dòng xác nhận) không mang ký hiệu markdown nên đi qua nguyên văn; mô hình lỡ bọc
chúng trong khối ``` hay ** thì chỉ ký hiệu bị bỏ, phần chữ bên trong giữ nguyên.

Quy tắc (theo dòng, không bao giờ nối hai dòng):
- Khối rào ``` / ~~~ (dòng rào chỉ có tên ngôn ngữ): bỏ hai dòng rào, giữ NGUYÊN VĂN các dòng bên trong (không lọc gì thêm).
- Dòng kẻ bảng (|---|:--:|): bỏ. Dòng bảng (bắt đầu bằng | và có ≥ 2 dấu |): các ô nối bằng « · », bỏ ô rỗng.
- Tiêu đề «# …» tới «###### …» ở đầu dòng: bỏ dấu # (và dấu # đóng ở cuối). «#101» không có khoảng trắng: giữ.
- **chữ** và __chữ__ (cặp trên cùng một dòng, sát chữ): bỏ cặp dấu; __ dính chữ hai bên (a__b) không phải in đậm: giữ.
- Mọi dấu ` ngoài link: bỏ.
- [nhãn](https://…): «nhãn: link» (nhãn trùng link thì chỉ link).
Cố ý KHÔNG lọc: *nghiêng* và «* » đầu dòng, _nghiêng_, ~~gạch~~, > trích dẫn, \\ thoát ký tự, dòng ---, bảng không có | đầu dòng.
"""
from __future__ import annotations

import re

__all__ = ["zalo_plain_text"]

# Ký tự có thể bắt đầu một ký hiệu markdown mà bộ lọc xử lý; tin không có ký tự nào thì trả nguyên.
_TRIGGERS = ("`", "*", "_", "#", "|", "[", "~")
_FENCE = re.compile(r"^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([\w+#.-]*)[ \t]*$")
_TABLE_RULE = re.compile(r"^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$")
_HEADING = re.compile(r"^([ \t]{0,3})#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$")
_LINK = re.compile(r"!?\[([^\]\n]+)\]\((https?://[^\s)]+)\)")
_URL = re.compile(r"https?://[^\s`*<>\"]+")
_BOLD_STAR = re.compile(r"\*\*(?=[^\s*])(.+?)(?<=[^\s*])\*\*")
_BOLD_UNDER = re.compile(r"(?<!\w)__(?=[^\s_])(.+?)(?<=[^\s_])__(?!\w)")
_CELL_SPLIT = re.compile(r"(?<!\\)\|")
# Chỗ giữ link trong lúc lọc (vùng ký tự riêng của Unicode); dòng đã chứa sẵn hai ký tự này thì không lọc phần chữ.
_HOLD_OPEN, _HOLD_CLOSE = "", ""
_HELD = re.compile(_HOLD_OPEN + r"(\d+)" + _HOLD_CLOSE)


def _inline(body: str) -> str:
    if _HOLD_OPEN in body or _HOLD_CLOSE in body:
        return body
    held: list[str] = []

    def hold(url: str) -> str:
        held.append(url)
        return f"{_HOLD_OPEN}{len(held) - 1}{_HOLD_CLOSE}"

    def link(match: re.Match[str]) -> str:
        label, url = match.group(1).strip(), match.group(2)
        return hold(url) if label in (url, "") else f"{label}: {hold(url)}"

    body = _LINK.sub(link, body)
    body = _URL.sub(lambda match: hold(match.group(0)), body)
    body = _BOLD_STAR.sub(r"\1", body)
    body = _BOLD_UNDER.sub(r"\1", body)
    body = body.replace("`", "")
    return _HELD.sub(lambda match: held[int(match.group(1))], body)


def _table_row(body: str) -> str | None:
    stripped = body.strip()
    if not stripped.startswith("|") or stripped.count("|") < 2:
        return None
    inner = stripped[1:]
    if inner.endswith("|") and not inner.endswith("\\|"):
        inner = inner[:-1]
    cells = [cell.strip().replace("\\|", "|") for cell in _CELL_SPLIT.split(inner)]
    return body[: len(body) - len(body.lstrip())] + " · ".join(cell for cell in cells if cell)


def zalo_plain_text(text: str) -> str:
    """Chữ gửi Zalo không còn ký hiệu markdown; cùng đầu vào luôn ra cùng kết quả."""
    if not isinstance(text, str) or not any(mark in text for mark in _TRIGGERS):
        return text
    out: list[str] = []
    fence = None  # ký tự rào đang mở ("`" hoặc "~") và độ dài tối thiểu của dòng đóng
    for line in text.split("\n"):
        body, end = (line[:-1], "\r") if line.endswith("\r") else (line, "")
        opened = _FENCE.match(body)
        if fence is not None:
            if opened and not opened.group(2) and opened.group(1)[0] == fence[0] and len(opened.group(1)) >= fence[1]:
                fence = None
            else:
                out.append(line)
            continue
        if opened:
            fence = (opened.group(1)[0], len(opened.group(1)))
            continue
        if "|" in body and _TABLE_RULE.match(body):
            continue
        row = _table_row(body)
        if row is not None:
            body = row
        else:
            heading = _HEADING.match(body)
            if heading:
                body = heading.group(1) + heading.group(2)
        out.append(_inline(body) + end)
    return "\n".join(out)
