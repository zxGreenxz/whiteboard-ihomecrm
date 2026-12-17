"""Bộ lọc markdown TẤT ĐỊNH cho chữ gửi ra Zalo (Đợt 5 lời thoại, 09/12/2026).

Zalo không dựng markdown: dấu `, **, __, tiêu đề #, bảng |, khối ``` hiện nguyên ký hiệu cho người đọc. SOUL / skill vẫn dặn mô hình
không viết markdown; đây là lớp chắc chắn ở đường gửi ra (ZaloNativeAdapter.send), chạy trên mọi tin trước khi tới worker.

Chỉ bỏ ký hiệu, không đổi chữ: giữ nguyên xuống dòng, khoảng trắng, gạch đầu dòng «- », số tiền (1.200.000 đ, 1,5), mã phiếu, mã xem trước
XT-…, dấu gạch dưới trong tên (zimg_…, nguyen_van_a), đường link (kể cả link có __ hay *). Tin không có ký hiệu nào thì trả lại nguyên
chuỗi. Thời gian chạy tuyến tính theo độ dài tin (không biểu thức nào quay lui bậc hai; test 30 KB có trần thời gian).

Dòng HỢP ĐỒNG đi qua NGUYÊN VĂN từng ký tự, kể cả khi tên trong đó có **, __, `, |, #: chỉ lớp bọc ngoài do mô hình thêm (`…`, **…**,
__…__, ô bảng |…|, tiêu đề # trước dòng) bị bóc. Hai dòng hợp đồng hiện có:
- «Trả lời "ok" vào tin này để lập … · mã XT-……» (dòng cuối của tinXemTruoc; worker nhận bằng statementPreviewLine, SQL so cả dòng).
- «Xác nhận cọc <12 ký tự hex> · … · Ngày YYYY-MM-DD» (người dùng chép lại gửi bot; worker và SQL so nguyên văn sau normalize).
Phần còn lại của tin máy chủ dựng (tinXemTruoc, tinKetQua): số tiền, ngày, mã phiếu không mang ký hiệu nên giữ y nguyên; tên / nội dung
có cặp ** hay __ hoặc dấu ` thì chỉ mất các ký hiệu đó (vd «x**y**z» thành «xyz»).

Quy tắc (theo dòng, không bao giờ nối hai dòng; CRLF giữ nguyên):
- Khối rào ``` / ~~~ (dòng rào chỉ có tên ngôn ngữ): bỏ hai dòng rào, giữ NGUYÊN VĂN các dòng bên trong (không lọc gì thêm). Dòng đóng
  là dòng rào CÙNG ký tự, dài ≥ dòng mở, KHÔNG có tên ngôn ngữ.
- Dòng kẻ bảng (|---|:--:|): bỏ. Dòng bảng (bắt đầu bằng | và có ≥ 2 dấu |): các ô nối bằng « · », bỏ ô rỗng.
- Tiêu đề «# …» tới «###### …» ở đầu dòng: bỏ dấu # (và dấu # đóng ở cuối). «#101» không có khoảng trắng: giữ.
- **chữ** và __chữ__ (cặp trên cùng một dòng, sát chữ): bỏ cặp dấu; __ dính chữ hai bên (a__b) không phải in đậm: giữ.
- Mọi dấu ` ngoài link: bỏ.
- [nhãn](https://…): «nhãn: link» (nhãn trùng link thì chỉ link).
Cố ý KHÔNG lọc: *nghiêng* và «* » đầu dòng, _nghiêng_, ~~gạch~~, > trích dẫn, \\ thoát ký tự, dòng ---, bảng không có | đầu dòng.
Cố ý chấp nhận: bỏ cặp ** / __ có thể dính chữ hai bên (2**3**4 thành 234, __init__ đứng riêng thành init); dòng trang trí ~~~~ mở
khối rào (mất dòng đó, phần sau giữ nguyên văn).
"""
from __future__ import annotations

import re

__all__ = ["zalo_plain_text"]

# Ký tự có thể bắt đầu một ký hiệu markdown mà bộ lọc xử lý; tin không có ký tự nào thì trả nguyên.
_TRIGGERS = ("`", "*", "_", "#", "|", "[", "~")
# Mọi biểu thức dưới đây: so trên dòng đã bỏ khoảng trắng cuối, không có hai lượng từ kề nhau cùng ăn một loại ký tự ⇒ tuyến tính.
_FENCE = re.compile(r"[ \t]{0,3}(`{3,}|~{3,})[ \t]*([\w+#.-]*)")
_TABLE_RULE = re.compile(r"\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?")
_HEADING = re.compile(r"([ \t]{0,3})#{1,6}[ \t]+(.*)")
_LINK = re.compile(r"!?\[([^\[\]\n]+)\]\((https?://[^\s()\[\]]+)\)")
_URL = re.compile(r"https?://[^\s`*<>\"]+")
_CELL_SPLIT = re.compile(r"(?<!\\)\|")
# Dòng hợp đồng: điểm bắt đầu và điểm kết thúc chính xác (khuôn của worker / SQL).
_CONTRACT = re.compile(r'(?P<xt>Trả lời "ok" vào tin này để lập )|(?P<coc>Xác nhận cọc [0-9A-F]{12} · )')
_CONTRACT_END = {"xt": re.compile(r" · mã XT-[ACDEFHJKMNPQRTUVWXY34679]{6}"), "coc": re.compile(r" · Ngày \d{4}-\d{2}-\d{2}")}
# Chỗ giữ link trong lúc lọc (vùng ký tự riêng của Unicode); dòng đã chứa sẵn hai ký tự này thì không lọc phần chữ.
_HOLD_OPEN, _HOLD_CLOSE = "", ""
_HELD = re.compile(_HOLD_OPEN + r"(\d+)" + _HOLD_CLOSE)


def _word(char: str) -> bool:
    return char.isalnum() or char == "_"


def _star_open(body: str, at: int) -> bool:
    return at + 2 < len(body) and not body[at + 2].isspace() and body[at + 2] != "*"


def _star_close(body: str, at: int) -> bool:
    return at > 0 and not body[at - 1].isspace() and body[at - 1] != "*"


def _under_open(body: str, at: int) -> bool:
    return ((at == 0 or not _word(body[at - 1])) and at + 2 < len(body)
            and not body[at + 2].isspace() and body[at + 2] != "_")


def _under_close(body: str, at: int) -> bool:
    return (at > 0 and not body[at - 1].isspace() and body[at - 1] != "_"
            and (at + 2 == len(body) or not _word(body[at + 2])))


def _strip_pairs(body: str, mark: str, opens, closes) -> str:
    """Bỏ cặp mark…mark như biểu thức lười «mark(?=mở)(.+?)(?<=đóng)mark» nhưng một lượt: mỗi dấu mở lấy dấu đóng hợp lệ đầu tiên."""
    marks, at = [], body.find(mark)
    while at != -1:
        marks.append(at)
        at = body.find(mark, at + 1)
    if len(marks) < 2:
        return body
    closers = [at for at in marks if closes(body, at)]
    out, last, k = [], 0, 0
    for at in marks:
        if at < last or not opens(body, at):
            continue
        while k < len(closers) and closers[k] < at + 3:
            k += 1
        if k == len(closers):
            break  # không còn dấu đóng nào sau dấu mở này ⇒ các dấu mở sau cũng không có
        close = closers[k]
        out += [body[last:at], body[at + 2:close]]
        last = close + 2
    out.append(body[last:])
    return "".join(out)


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
    body = _strip_pairs(body, "**", _star_open, _star_close)
    body = _strip_pairs(body, "__", _under_open, _under_close)
    body = body.replace("`", "")
    return _HELD.sub(lambda match: held[int(match.group(1))], body)


def _cells(fragment: str) -> list[str]:
    return [cell.strip().replace("\\|", "|") for cell in _CELL_SPLIT.split(fragment) if cell.strip()]


def _table_row(body: str) -> str | None:
    stripped = body.strip()
    if not stripped.startswith("|") or stripped.count("|") < 2:
        return None
    inner = stripped[1:]
    if inner.endswith("|") and not inner.endswith("\\|"):
        inner = inner[:-1]
    return body[: len(body) - len(body.lstrip())] + " · ".join(_cells(inner))


def _wrapper(before: str, end: int) -> str | None:
    """Lớp bọc kết thúc ngay tại before[end - 1]: cả dãy dấu `, hoặc **, __, |."""
    start = end
    while start > 0 and before[start - 1] == "`":
        start -= 1
    if start < end:
        return "`" * (end - start)
    return next((token for token in ("**", "__", "|") if before.endswith(token, 0, end)), None)


def _contract(body: str) -> str | None:
    """Dòng mang câu hợp đồng: câu đi qua nguyên văn; chỉ lớp bọc ngoài và chữ trước / sau câu được lọc như thường."""
    start = _CONTRACT.search(body)
    if start is None:
        return None
    before, rest = body[: start.start()], body[start.start():]
    end = None
    for end in _CONTRACT_END[start.lastgroup].finditer(rest):
        pass
    core, after = (rest, "") if end is None else (rest[: end.end()], rest[end.end():])
    if end is None:
        core = core.rstrip(" \t")
    cut, skip = len(before), 0
    while True:  # bóc từng lớp bọc có ở CẢ hai phía (`…`, **…**, __…__, |…|); chỉ dời chỉ số ⇒ tuyến tính
        head, tail = cut, skip
        while head > 0 and before[head - 1] in " \t":
            head -= 1
        while tail < len(after) and after[tail] in " \t":
            tail += 1
        token = _wrapper(before, head)
        if not token or not after.startswith(token, tail):
            break
        cut, skip = head - len(token), tail + len(token)
    before, after = before[:cut], after[skip:]
    indent = before[: len(before) - len(before.lstrip(" \t"))]
    lead, trail = before.strip(" \t"), after.strip(" \t")
    if lead.startswith("|"):  # câu nằm trong một ô của dòng bảng
        lead = " · ".join(map(_inline, _cells(lead))) + " · " if _cells(lead) else ""
    else:
        heading = _HEADING.fullmatch(before)
        lead = _inline(heading.group(2).strip(" \t") if heading else lead)
        lead = "" if not lead.strip(" \t*_`#") else lead + (" " if before[-1:] in (" ", "\t") else "")
    if trail.endswith("|"):
        trail = " · " + " · ".join(map(_inline, _cells(trail))) if _cells(trail) else ""
    else:
        trail = "" if not trail.strip(" \t*_`") else (" " if after[:1] in (" ", "\t") else "") + _inline(trail)
    return indent + lead + core + trail


def _heading(body: str) -> str | None:
    match = _HEADING.match(body)
    if match is None:
        return None
    title = match.group(2).rstrip(" \t")
    bare = title.rstrip("#")
    if bare != title and bare[-1:] in (" ", "\t"):  # dấu # đóng phải cách chữ một khoảng trắng («# C#» giữ C#)
        title = bare.rstrip(" \t")
    return match.group(1) + title


def zalo_plain_text(text: str) -> str:
    """Chữ gửi Zalo không còn ký hiệu markdown; cùng đầu vào luôn ra cùng kết quả."""
    if not isinstance(text, str) or not any(mark in text for mark in _TRIGGERS):
        return text
    out: list[str] = []
    fence = None  # ký tự rào đang mở ("`" hoặc "~") và độ dài tối thiểu của dòng đóng
    for line in text.split("\n"):
        body, end = (line[:-1], "\r") if line.endswith("\r") else (line, "")
        opened = _FENCE.fullmatch(body.rstrip(" \t"))
        if fence is not None:
            if opened and not opened.group(2) and opened.group(1)[0] == fence[0] and len(opened.group(1)) >= fence[1]:
                fence = None
            else:
                out.append(line)
            continue
        if opened:
            fence = (opened.group(1)[0], len(opened.group(1)))
            continue
        kept = _contract(body)
        if kept is not None:
            out.append(kept + end)
            continue
        if "|" in body and _TABLE_RULE.fullmatch(body.strip(" \t")):
            continue
        row = _table_row(body)
        if row is not None:
            body = row
        else:
            heading = _heading(body)
            if heading is not None:
                body = heading
        out.append(_inline(body) + end)
    return "\n".join(out)
