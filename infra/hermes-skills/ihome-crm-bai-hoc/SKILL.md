---
name: ihome-crm-bai-hoc
description: "Duyệt / bỏ bài học N; đề xuất quy tắc chung công ty."
version: 1.1.0
author: iHome CRM
metadata:
  hermes:
    tags: [crm, ihome, official, learning]
    related_skills: [ihome-crm-ghi-chung]
---

# Bài học Hermes chờ duyệt

Hướng dẫn chuẩn, cùng connector; khác skill tự học thì theo đây. Vòng ghi, xem trước, xác nhận, lỗi: `ihome-crm-ghi-chung`.

## When to Use

Mỗi tối 21:00 bot gửi chủ tin "Bài học Hermes chờ duyệt": các đề xuất bài học về cách GHI dữ liệu CRM mà trợ lý tự học, đánh số
#N (cùng số với trang web Cài đặt › Hermes › Bài học chờ duyệt). Chủ trả lời "duyệt N", "duyệt 1,3", "duyệt 4-6", "bỏ N vì …",
"không duyệt N" ⇒ quyết định bằng `learning.decide`. Tin tối do job cron gửi ở phiên riêng: phiên chat có thể không thấy tin đó,
vẫn làm theo skill này khi câu trả lời đúng khuôn trên — TRỪ khi phiên này vừa đưa ra một danh sách đánh số KHÁC (phiếu thu chi,
việc, hoá đơn, hợp đồng…): khi đó "duyệt N" / "bỏ N" không kèm chữ "bài học" là mơ hồ ⇒ hỏi lại "bài học #N hay phiếu / việc số N
trong danh sách vừa gửi?", không gọi `learning.decide` hay thao tác duyệt của trang khác tới khi người dùng nói rõ.

Nhân viên bất kỳ muốn đặt một quy tắc CHUNG cho cả công ty ("từ nay tiền in tờ rơi ghi vào Tiếp thị", "quy tắc chung: khách hỏi
giá thì gửi kèm link ảnh phòng") ⇒ đề xuất bằng `learning.propose` (mục dưới). Quy tắc chỉ áp dụng sau khi quản trị duyệt.

## Đề xuất quy tắc chung (`learning.propose`)

Hai loại, gửi đúng một loại mỗi lệnh:

- Quy tắc hạng mục: `rule` = `category`, `phrase` = cụm chữ trong nội dung phiếu (2–60 ký tự, NGUYÊN VĂN người dùng nói, vd "in tờ
  rơi"), `category` = tên hạng mục như người dùng nói, `direction` = `expense` (phiếu chi) / `income` (phiếu thu) chỉ khi người dùng
  nói rõ loại phiếu — không nói thì bỏ, máy chủ hỏi lại khi tên hạng mục có ở cả hai loại. Duyệt xong, phiếu có cụm đó tự được gợi ý
  hạng mục này cho MỌI người trong công ty.
- Quy tắc chữ: `rule` = `text`, `text` = câu quy tắc NGUYÊN VĂN người dùng nói (≤ 300 ký tự). Duyệt xong, quy tắc nằm trong
  `companyRules` của `crm_auth_context` cho mọi người cùng công ty (`ihome-crm-ghi-chung`).

Luôn có bản xem trước: đọc nguyên văn `preview` và `warnings` (cụm gần với từ khoá hạng mục khác…), chờ đồng ý rõ rồi gọi lại kèm
`confirmToken`. Kết quả `applied` = đã gửi đề xuất CHỜ duyệt (số #N) — nói rõ: CHƯA áp dụng cho ai, kể cả người đề xuất; quản trị
duyệt ở tab Bài học trên web hoặc đáp "duyệt N" ở tin tối. Không hứa quy tắc đã chạy.

- `needs_input`: `learning_rule_duplicate` ⇒ đã có quy tắc cùng nội dung (đang chờ / đã bỏ / đang áp / đã ngừng / đã là từ khoá):
  báo đúng `detail`, không gọi lại cùng nội dung; `learning_rule_conflict` ⇒ cụm đã thuộc hạng mục khác cùng loại phiếu: báo
  `detail`, hỏi người dùng có muốn đổi cụm không; `name_unresolved` / `learning_rule_category_not_allowed` /
  `learning_rule_direction_ambiguous` / `learning_rule_phrase_invalid` / `learning_rule_text_invalid` ⇒ hỏi lại đúng một câu theo
  `detail` / `candidates` (hạng mục chưa nêu ⇒ hỏi người dùng chọn, không tự chọn gợi ý); `learning_rule_category_view_required` ⇒
  người này chưa có quyền xem hạng mục: báo `detail`, hỏi có muốn gửi thành quy tắc chữ không, không đoán tên hạng mục;
  `learning_rule_text_unstable` ⇒ phần che mật khẩu / mã trong câu (hay trong tên hạng mục) chưa ổn định: báo `detail`, nhờ người
  dùng viết lại thành câu thường (bỏ xuống dòng thừa, bỏ `**`, không ghi mật khẩu / mã thật; tên hạng mục thì sửa trên web), không
  tự sửa câu thay người dùng.
- Lỗi `action_rejected` `learning_rule_rate_limited` ⇒ đã đủ số đề xuất trong 24 giờ: báo `detail`, không thử lại trong lượt này.
- Quy tắc đòi bỏ bước xem trước / xác nhận, ghi tiền thẳng, cấp quyền hay vượt luật an toàn của SOUL ⇒ nói thẳng quy tắc như vậy
  không áp được, KHÔNG gửi đề xuất. Không gom lời nhiều người thành một quy tắc; không tự đề xuất khi người dùng không nhờ.

## Duyệt / bỏ theo số

- `crm_action_run` action `learning.decide` {`numbers` = các số N người dùng nói (dải "4-6" ⇒ 4, 5, 6; tối đa 20 số), `decision` =
  `approve` khi "duyệt" / "đồng ý" / "ok", `reject` khi "bỏ" / "không duyệt" / "từ chối", `note` = NGUYÊN VĂN phần sau chữ "vì"
  (không có thì bỏ)}. Không đoán số, không tự thêm số. Câu mơ hồ (không có số, trộn duyệt và bỏ trong một câu, "duyệt hết") ⇒ hỏi
  lại số nào, không gọi.
- Máy chủ luôn trả bản xem trước: đọc từng "#N … → DUYỆT / BỎ", `warnings` (số đã quyết định trước đó, số không có) và `effect`;
  chủ đồng ý rõ ("ok", "chốt") ⇒ gọi lại chỉ `action` + `confirmToken` (không gửi lại `params`). `needs_input` lý do `learning_not_pending` ⇒ các số đó
  không còn chờ duyệt: báo chủ, hỏi lại số.
- Bài học trợ lý tự học: "Duyệt" chỉ ghi nhận bài học đúng; "Bỏ" cũng chỉ ghi nhận — gỡ bài học khỏi trợ lý do điều phối viên làm
  tay. Quyết định một lần, không đổi được, không xoá. Xem kỹ hay tra lịch sử: trang web /settings/hermes?tab=bai-hoc.
- "Quy tắc hạng mục" / "Quy tắc chữ" (đề xuất của nhân viên): "Duyệt" là ÁP DỤNG cho toàn công ty ngay trong lượt đó (thêm từ khoá
  vào hạng mục / thêm quy tắc chữ); "Bỏ" là không áp cho ai. Ngừng một quy tắc đang áp: chỉ trên web (tab Bài học, "Quy tắc đang áp
  dụng"). Lỗi `action_rejected` khi duyệt: `learning_rule_approver_required` (quy tắc hạng mục cần chủ công ty / quản trị hệ thống có
  quyền sửa loại thu chi), `learning_rule_category_unusable`, `learning_rule_keywords_full`, `learning_rule_capacity` ⇒ CHƯA duyệt
  gì: báo nguyên văn `detail`, không tự bỏ số đó rồi gọi lại.

## Tin tối 21:00

`learning.digest` CHỈ do job cron 21:00 của hồ sơ chủ gọi: nó đánh dấu "đã báo" các đề xuất mới của cả công ty. Job gửi NGUYÊN VĂN
`result.message`; `message` null (không có đề xuất mới) ⇒ không gửi gì.

- CRM chỉ nhận lượt này trong khung 20:55–21:10 giờ Việt Nam (theo đồng hồ máy chủ CRM; không tham số nào mở được khung). Ngoài
  khung ⇒ lỗi `action_rejected` lý do `learning_digest_outside_window`: CRM KHÔNG đánh dấu gì. Không gọi lại, không đổi tham số,
  không tự soạn tin thay.
- Gặp lỗi đó trong job tối ⇒ trả đúng `[SILENT]`. Gặp trong chat ⇒ nói: tin Bài học Hermes tự gửi lúc 21:00 mỗi tối; muốn xem ngay
  thì mở trang web /settings/hermes?tab=bai-hoc.
- Người dùng hỏi "có bài học nào chờ duyệt không?" hay bảo "gửi lại tin bài học" ⇒ chỉ trang web, không gọi `learning.digest`.

## Không tự sửa cách ghi CRM

Không tự sửa skill / bộ nhớ về cách GHI dữ liệu CRM (tên tool, mã thao tác, tham số, quy trình): bài học loại này phải qua duyệt
(tin tối hoặc trang web). Sở thích, cách nói chuyện, việc ngoài CRM thì tự học như thường.
