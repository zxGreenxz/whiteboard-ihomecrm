---
name: ihome-crm-thu-chi
description: "Thu chi CRM: lập, chi (duyệt), sửa, huỷ phiếu chi."
version: 1.0.0
author: iHome CRM
metadata:
  hermes:
    tags: [crm, ihome, official, expenses]
    related_skills: [ihome-crm-ghi-chung, ihome-crm-hoa-don]
---

# Thu chi (trang /income-expense)

Hướng dẫn chuẩn, cùng connector; khác skill tự học thì theo đây. Vòng ghi, xem trước, xác nhận, lỗi: `ihome-crm-ghi-chung`.
Mọi thao tác dưới đây đi qua `crm_action_run`. Tiền ra (chi, mua, trả thợ, đóng cho nhà cung cấp) mới là phiếu chi.

## When to Use

Lập phiếu chi vận hành (mua đồ, sửa chữa, điện nước của toà, vệ sinh…), chi / duyệt phiếu đã có, sửa / huỷ phiếu chi, ghi chú phiếu
(chi hoặc thu), hỏi khoản chi.

Phiếu chi là **Chưa chi** hoặc **Đã chi** (tiền đã ra khỏi sổ); nói với người dùng bằng hai chữ này. Công ty còn bước duyệt thì CRM
trả thêm "chờ duyệt" / "đã duyệt": đọc đúng chữ CRM trả, không tự đổi. Chỉ nói "đã chi" khi CRM trả đã chi.

## Chặn trước — không gọi tool nào (kể cả `crm_action_list`), trả lời một câu chỉ đúng trang web

Chỉ khi việc được nhờ chính là LẬP / GHI khoản tiền dưới đây:

- Chi hoa hồng sale / môi giới ⇒ Hợp đồng › Duyệt hoa hồng.
- Lock kèm ảnh cọc qua Zalo riêng dùng `zalo_deposit` trong `ihome-crm-phong-sale-nhom`. Thu cọc ngoài luồng này, hoàn / trả / bổ sung cọc, bỏ cọc không kèm trả phòng ⇒ Quản lý cọc / thanh lý HĐ.
- Lập thanh lý / quyết toán HĐ, trả tiền thừa cho khách ⇒ Hợp đồng.
- Lương, thưởng ⇒ Lương.
- Lập / sửa / huỷ phiếu THU (kể cả "lập phiếu thu …", câu mở đầu bằng "Thu <tiền> <khoản>" dù có phòng / toà), phiếu hệ thống,
  phiếu con định kỳ, mở lại phiếu đã huỷ ⇒ trang Thu chi (/income-expense). Ngoại lệ hẹp duy nhất: dòng thu hồi nằm trong chính
  bảng kê Zalo đi cùng phiếu chi qua `expense.statement_create` (mục dưới); không có đường lập phiếu thu riêng.

KHÔNG chặn:

- Ghi chú vào phiếu đã có, kể cả phiếu thu ⇒ `expense.note` (mục dưới).
- Khách trả phòng kèm bỏ cọc ⇒ `contract.return` `forfeit` = true (`ihome-crm-hop-dong`).
- Khách (kể cả khách cũ) trả tiền HOÁ ĐƠN, kể cả hoá đơn thanh lý / "ck tiền quyết toán" ⇒ `ihome-crm-hoa-don`.
- Ghi chú thưởng / hoa hồng cho sale của một phòng (`sale_bonus_note`, chỉ là chữ trên phòng, không tạo phiếu) ⇒
  `ihome-crm-phong-sale-nhom`.

## Ghi cả bảng kê và ảnh theo lệnh Zalo — `expense.statement_create`

- Đọc hết lời nhắn và ảnh trước khi áp dụng quy tắc về phiếu thu riêng. Ví dụ bảng có 23 khoản chi và dòng 24 là thu hồi hai máy,
  người gửi nhờ lập 2 phiếu thu cho 2 toà và gắn cả 2 ảnh vào tất cả phiếu. Dùng một bảng kê gồm 23 `items` và 2 `incomes`
  cùng `sourceRow: 24`, lần lượt `part: 1`, `part: 2` theo số tiền từng toà người gửi nêu. Giữ cả hai ảnh trong `photos`.
  Chỉ phân bổ khi xác định được khoản thu đúng là dòng bù trừ trên bảng và phần từng toà. Nếu thiếu, hỏi gộp một lần trước khi lập.
  Tổng cuối bảng đã trừ thu hồi là số ròng. Nếu bảng không in riêng tổng chi, để `totals.expense` là `null`, không lấy số ròng làm tổng chi.
- Lệnh kèm ảnh nhiều dòng mà thiếu mã bảng kê hoặc không nhận đủ ảnh thì dừng, nêu đúng phần thiếu và hướng dẫn gửi lại cùng một lượt
  sau khi đã kiểm tra trạng thái lần trước. Không chia sang nhiều lượt `expense.create` hay hứa gắn ảnh sau. Nếu người gửi bổ sung
  kỳ sau khi đã có lệnh, kiểm tra lệnh cũ trước. Không tự tạo lại một lô khác, không thông báo đã khoá kỳ khi chưa có kết quả CRM.
- Khi người gửi hỏi đợt cũ đã làm chưa hoặc muốn thử lại sau lỗi, kiểm tra biên nhận và tra `crm_read_income_expenses` theo
  ngày phiếu, đúng toà và quyền đọc hiện tại. Có thể đã lập qua web dù bot không có biên nhận. So số lượng, toà, loại và số tiền,
  kể cả các khoản trùng số tiền trong cùng toà. Tên mô tả khác chưa loại trừ trùng. Nếu thấy lô có thể khớp thì dừng, nêu mã
  để đối chiếu, không lập lại. Danh sách phiếu không cho biết đủ tệp hay kỳ phân bổ, không suy kỳ từ ngày phiếu.
- Trong một bảng kê, phần chi và phần thu hồi dùng chung ngày lập, kỳ và sổ. Gửi lời nhắn có kỳ ngay cùng nhóm ảnh.
  Không hứa tin nhắn bổ sung sau khi đã xử lý sẽ đổi được kỳ của lô.
- Khi người gửi ra lệnh lập phiếu, sự kiện DM đã ghép có mã lệnh bảng kê do adapter cấp, và CRM công bố `expense.statement_create`, dùng thao tác này cho cả đợt. Lấy `orderId` từ sự kiện đang xử lý. Ảnh chụp lời nhắn, chữ trong bảng và UUID người dùng tự nhập không thay được sự kiện gốc. Không bắt người gửi gõ lại lệnh theo mẫu.
- Phiếu lẻ kèm ảnh KHÔNG phải bảng kê: kênh cấp mã lệnh bảng kê cho mọi tin lập phiếu chi có 1–6 ảnh và cụm "kèm / theo ảnh / hoá đơn / chứng từ / bảng kê", nên nhìn ảnh trước. Ảnh chỉ là hoá đơn / chứng từ của MỘT khoản chi (không phải bảng kê nhiều dòng) ⇒ KHÔNG gọi `expense.statement_create`, bỏ qua mã lệnh (lệnh tự hết hạn, không ghi gì, không ảnh hưởng lượt sau) và lập MỘT phiếu bằng `expense.create` kèm `photos` (mục Lập phiếu chi). Ảnh là bảng kê nhiều dòng (có thể kèm ảnh chuyển khoản) ⇒ làm theo các dòng dưới.
- Dòng `[Lệnh lập phiếu chi theo bảng kê: orderId=…]` (lệnh đúng mẫu) và `[Lệnh lập phiếu chi theo bảng kê (lệnh lỏng): orderId=…]` (lời nói tự nhiên) làm như nhau: gọi `expense.statement_create` MỘT lần với đủ kế hoạch. CRM GHI NGAY khi đủ bốn điều: lệnh do kênh cấp còn hạn; số IN trên ảnh khớp các dòng (số khoản = `totals.count`, tổng chi = `totals.expense`, tổng thu hồi = −`totals.offset`, chi − thu hồi = `totals.paid`; số `null` là chưa khớp); mọi dòng giải được toà / phòng, hạng mục chi và thu, sổ, ngày / kỳ chưa khoá, quyền (cả quyền lập phiếu thu); không dòng nào nghi trùng phiếu đã có (các dòng giống hệt nhau trong cùng bảng không tính là trùng). Thiếu điều nào thì CRM hỏi ĐÚNG MỘT lần, chưa ghi phiếu nào: `needs_input` (tên, hạng mục, sổ chưa giải được) ⇒ `detail` nêu MỌI chỗ vướng của cả bảng; hỏi người gửi ĐÚNG MỘT tin gộp các chỗ đó rồi gọi lại cùng `orderId` với kế hoạch đã sửa (đủ bốn điều và lệnh chưa dính luật dưới đây thì CRM ghi luôn). `awaiting_reply` (số lệch hoặc đọc không được, dòng nghi trùng, chưa có quyền lập phiếu thu) ⇒ gửi đúng MỘT tin là `tinXemTruoc` chép NGUYÊN VĂN (dòng cuối là `dongXacNhan`, kể cả mã `XT-…`; không sửa chữ, dấu, không thêm gì sau nó). Kênh chỉ ghi nhận tin có đúng dòng đó và chỉ nhận "ok" Trả lời tin đó hoặc nhắn ngay sau nó, trong 15 phút. Rồi dừng: không gọi lại, không tự coi câu nào là đồng ý. Người gửi sửa nội dung (hạng mục, số tiền, ngày lập) thì gọi lại với kế hoạch đã sửa; CRM trả bản xem trước mới (mã mới). Luật dính: CRM đã phát hiện cho lệnh một lần số lệch / chưa đọc được, dòng nghi trùng hay chưa có quyền lập phiếu thu thì MỌI kế hoạch gửi sau của lệnh đó — kể cả kế hoạch nay đã khớp hay đã hết trùng — chỉ ra bản xem trước và chỉ ghi sau "ok"; chỉ tin lệnh MỚI của người gửi mới bỏ luật này. Bảng vừa vướng tên / hạng mục / sổ vừa lệch số: câu hỏi (`detail`) nêu cả chỗ lệch số — hỏi gộp mọi chỗ trong cùng MỘT tin và nói trước với người gửi là trả lời xong sẽ có bản xem trước cần "ok" (hai vòng, chấp nhận).
- Chỉ khi sự kiện có dòng `[Người gửi đã xác nhận bản xem trước của lệnh lập phiếu chi theo bảng kê: orderId=…]` (kênh đã ghi nhận tin "ok" thật) mới ghi: gọi `expense.statement_create` với `params` CHỈ `{"orderId": "<orderId của sự kiện>"}` — CRM giữ đúng kế hoạch đã xem trước, KHÔNG gõ lại các dòng. Báo ảnh hết hạn (`photo_unavailable`, ảnh chuẩn bị chỉ sống vài phút) ⇒ chuẩn bị lại các ảnh của bảng kê đó bằng `zalo_stage_voucher_photo` rồi gọi lại vẫn CHỈ với `orderId`. CRM trả `needs_input` báo chưa giữ kế hoạch nào của lệnh ⇒ gọi lại với ĐẦY ĐỦ kế hoạch như bản đã xem trước, không đổi dòng nào. CRM lại trả bản xem trước (mã mới) ⇒ kế hoạch, ngày lập, quyền hoặc dòng nghi trùng đã đổi (kể cả phiếu cũ nghi trùng vừa bị huỷ): gửi `tinXemTruoc` mới, không tự ghi. Lệnh đã có bản xem trước thì CRM chỉ ghi sau "ok" kênh đã ghi nhận cho đúng bản đang hiệu lực: gọi chỉ với `orderId` khi chưa có "ok" thì CRM trả lại bản xem trước, không ghi. Tin "ok" mà sự kiện không có dòng đó (tin thường) không phải xác nhận: gọi lại chỉ với `orderId` như trên để lấy bản xem trước rồi gửi lại.
- Đọc mọi ảnh của đợt cùng một lượt (1–6 ảnh: bảng kê, có thể kèm ảnh chuyển khoản). Giữ số thứ tự nguồn bằng `sourceRow`, phòng, tòa, nội dung và số tiền nguyên VND cho từng dòng chi. Các dòng cùng số tiền vẫn riêng. `totals` là các số IN trên ảnh, chép đúng như ảnh, KHÔNG tự cộng cho khớp: số khoản chi (`totals.count`), tổng các khoản chi (`totals.expense`), tổng khoản thu hồi mang dấu âm (`totals.offset`, bằng 0 nếu thực sự không có), số nằm trên giấy chuyển (`totals.paid`; nhiều ảnh chuyển khoản thì cộng các số, không có ảnh chuyển khoản thì `null`); số nào không đọc được thì `null` (CRM trả bản xem trước). Không thêm dòng thu, dòng tổng hay giấy chuyển vào `items`. Ô tiền của một dòng không đọc được thì hỏi đúng chỗ đó trước khi gọi.
- Dòng thu hồi / bù trừ của chính bảng kê (số âm, thợ mua lại đồ cũ, "trừ lại") đi vào `incomes` (1–30 dòng, cộng với `items` không quá 30): mỗi dòng {`sourceRow` (số dòng gốc, khác mọi dòng chi, tăng dần), `buildingName`, `roomName` khi dòng nêu phòng, `amount` dương, `content`, `category` chỉ khi người gửi nêu hạng mục THU}. Một dòng thu hồi chia cho nhiều toà: mỗi toà một dòng liền nhau cùng `sourceRow`, thêm `part` 1, 2, … (2–6 phần, toà khác nhau), `amount` là phần của toà đó; dòng không chia thì không gửi `part`. Tổng `incomes` lệch −`totals.offset` hoặc tổng chi − tổng thu hồi lệch `totals.paid` thì CRM trả bản xem trước nêu chỗ lệch, chưa ghi gì. Không gửi ngày, kỳ, sổ hay người nộp trên dòng thu hồi: phiếu thu dùng đúng sổ và ngày lập của phiếu chi trong bảng, gắn cùng các ảnh. Không đoán hạng mục THU: CRM chỉ tự chọn khi đúng một hạng mục THU thường của công ty khớp từ khoá; không khớp hoặc khớp nhiều thì CRM nêu trong câu hỏi gộp kèm danh sách; gọi lại với `category` người gửi chọn.
- Dòng thu hồi không còn buộc xem trước: đủ bốn điều (lệnh chưa dính luật dính) thì CRM ghi luôn cả phiếu chi và phiếu thu. Người gửi chưa có quyền lập phiếu thu ở sổ / toà đó thì bản xem trước nói rõ "trả lời ok thì chỉ lập phiếu chi, khoản thu hồi cần lập trên web"; sau "ok" chỉ có phiếu chi. Kết quả `applied` ⇒ gửi đúng MỘT tin là `result.tinKetQua` chép NGUYÊN VĂN (phiếu chi, phiếu thu, tổng, thực trả, đã chi hay chưa chi, sổ, số ảnh, dòng vừa hỏi, lưu ý vượt mức). Không gọi thao tác nào khác để lập phiếu thu; `expense.create` không nhận hạng mục THU.
- Ngày lập phiếu mặc định là HÔM NAY (giờ Việt Nam), tính vào tháng lập; không gửi ngày hay kỳ trên từng dòng. Ngày thực hiện dịch vụ in trên dòng chỉ ghi vào `content` (vd "Vệ sinh máy lạnh 12/10"), không phải ngày lập. Chỉ khi chính tin lệnh nêu ngày ngay sau "ngày lập", "ngày lập phiếu", "ngày phiếu", "ngày chi", "ngày hạch toán", "ngày ghi sổ", "lập ngày", "lập phiếu ngày", "ghi ngày", "ghi sổ ngày", "lấy ngày" (vd "ngày lập 03/12", "lập ngày hôm qua"), hoặc nêu kỳ sau "kỳ tháng", "tính vào tháng", "ghi vào tháng", "thuộc tháng", "kỳ 11/2026" (vd "kỳ tháng 11") mới gửi `voucherDate` / `period` ở cấp bảng; không ghi năm là năm gần nhất không ở tương lai, không nhận ngày / kỳ sau hôm nay. CRM đối chiếu với tin lệnh và từ chối ngày không nêu theo cách đó. Dùng đúng sổ quỹ người gửi đã thống nhất cho chính bảng kê này.
- Bị từ chối vì kỳ đã chốt ⇒ đọc nguyên văn `detail` (số dòng bảng kê, tháng, toà, loại khoá, sổ), không tự suy tháng nào đã chốt, và chỉ đưa lối ra trong đó. Mọi lần CRM từ chối hoặc hỏi lại TRƯỚC khi ghi (khoá kỳ, ngày / kỳ chưa nói hoặc ở tương lai, thiếu / mơ hồ tên, hạng mục, sổ không giữ, ảnh thiếu, kế hoạch khác bản đã gửi) thì chưa có phiếu nào. Tên, hạng mục, sổ: hỏi gộp rồi gọi lại cùng `orderId` với kế hoạch đã sửa. Ngày / kỳ (khoá kỳ, ngày chưa nói đúng cách): nhờ người gửi gửi lại lệnh kèm đúng các ảnh đó (vd "lập lại, ngày lập 03/12") rồi dùng `orderId` của sự kiện mới. Nghi trùng phiếu cũ KHÔNG phải lý do gửi lại lệnh: lối ra là bản xem trước nêu dòng đó và tin "ok" của người gửi. Đợt đã có kết quả ghi không ghi lần hai và không đổi được bảng đã ghi.
- Chuẩn bị mọi ảnh nguồn của chính đợt bằng `zalo_stage_voucher_photo`. Gửi `orderId`, `items`, `photos` và `totals` trong một lần chạy `expense.statement_create`. Tách mã phòng và tòa như hướng dẫn bên dưới. Với dòng về máy lạnh (điều hoà), máy giặt, tủ lạnh, tủ đông, tủ mát — vệ sinh, sửa, bảo trì, tháo lắp, sạc gas, thay hoặc mua linh kiện — bỏ trường `category` nếu người gửi chỉ mô tả công việc; mua, bán, thanh lý máy, mua remote, pin, điều khiển và tiền điện, nước của máy không thuộc nhóm này. Nếu họ gọi chung là “điện máy”, giữ nguyên tên gọi này để CRM áp hạng mục dịch vụ đã cấu hình cho tổ chức (chưa cấu hình thì hạng mục Điện lạnh của tổ chức). Chỉ gửi hạng mục cụ thể khi người gửi đã chỉ định. Đã chi hay chưa chi do CRM quyết. Khi CRM xác minh mã phiếu, trạng thái từng dòng và mọi ảnh, gửi `result.tinKetQua` nguyên văn.
- Nếu đã gọi ghi mà kết quả chưa rõ, tra `crm_action_status` bằng mã yêu cầu của chính đợt. Không chuyển sang lần ghi mới, không đổi mã đợt. Nếu tài khoản chưa bật chế độ một tin hoặc sự kiện không đủ chứng cứ, chỉ trình một bản xem trước khi đã biết đợt chưa được ghi. Tin chỉ yêu cầu xem hoặc “khoan ghi” không sử dụng luồng ghi.
- Có dòng `[Lượt này chưa có lệnh bảng kê vì …]` thì nói lại đúng lý do và việc cần làm ở dòng đó trong một câu; không tự đoán nguyên nhân khác.
- Huỷ cả đợt vừa lập (`expense.statement_cancel`): người gửi Trả lời tin kết quả có `· mã BK-…` thì gửi `batchCode` đó; sự kiện có dòng `[Người gửi trả lời một tin của bot không còn mã đợt bảng kê]` thì: chính người gửi gõ mã `BK-…` trong tin (vd trả lời câu hỏi chọn đợt) ⇒ gửi `batchCode` đó, không có mã họ gõ ⇒ gửi `{"staleReply": true}` (CRM không tự chọn đợt khác); không Trả lời thì bỏ trống (CRM chọn đợt của chính họ trong 24 giờ). CRM luôn trả bản xem trước, chỉ huỷ khi người gửi đáp thuần («ok», «đồng ý») ở tin SAU bản xem trước; chính câu yêu cầu («huỷ đợt», «ok huỷ đợt») không phải lời đồng ý. `statement_batch_ambiguous` ⇒ hỏi MỘT câu huỷ đợt nào. Bị từ chối ⇒ đọc nguyên văn `detail`; không huỷ lẻ từng phiếu thay người gửi. Muốn lập lại thì gửi lại bảng kê (đợt mới).

## Lập phiếu chi — `expense.create`

- `items` 1–30 khoản, mỗi khoản {`buildingName`, `roomName`, `amount`, `content`, `category`, `payee`, `voucherDate`,
  `voucherDatePhrase`, `period`, `cashbook`}; gọi NGAY với những gì người dùng nói, không hỏi hạng mục trước.
- Tin có mã lệnh bảng kê nhưng ảnh chỉ là MỘT hoá đơn / chứng từ của một khoản ⇒ vẫn lập ở đây: một khoản, `photos` trong cùng lần
  gọi (dòng "Kèm ảnh ngay khi lập" dưới), không qua `expense.statement_create` (mục bảng kê).
- `voucherDate` / `voucherDatePhrase` / `period` chỉ khi người dùng NÓI ngày lập / kỳ; ngày in trên hoá đơn, ảnh chứng từ là ngày làm việc, ghi vào
  `content` nếu cần. Không gửi ⇒ CRM lập hôm nay. Kỳ đã chốt ⇒ đọc nguyên văn `detail` (khoản, tháng, toà, loại khoá) và lối ra trong đó.
- Bảng kê có từ 1 đến 30 khoản chi: gửi toàn bộ khoản chi theo thứ tự dòng trong một lần gọi `expense.create`. Mỗi khoản tạo một phiếu. Giữ riêng các dòng cùng số tiền nhưng khác phòng hoặc công việc; loại dòng tổng và khoản thu khỏi danh sách chi. Trình một bản xem trước cho cả danh sách. Khi người dùng đồng ý, dùng đúng bản đã trình và đếm mã phiếu trong kết quả `applied`.
- Giữ nguyên mã địa điểm của từng dòng để đối chiếu với bản xem trước. Trong cột tòa/phòng, `103-102lvt` là phòng 103 của tòa 102LVT. Gửi `{"roomName":"103","buildingName":"102LVT"}`. Mã tòa đứng riêng như `405pvb` chỉ gửi `{"buildingName":"405PVB"}`, bỏ `roomName` khi dòng không nêu phòng. CRM giải tên trong phạm vi tòa của người gửi. Nếu mã có nhiều cách tách hoặc CRM chưa xác định được tòa/phòng, trích nguyên mã và hỏi gộp các dòng cần làm rõ.
- Ưu tiên hạng mục người dùng nêu rõ cho từng khoản hoặc cho cả nhóm. Quy ước của iHome cho mọi hồ sơ: mọi khoản chi về máy lạnh (điều hoà), máy giặt, tủ lạnh, tủ đông, tủ mát — vệ sinh, sửa, bảo trì, tháo lắp, sạc gas, thay hoặc mua linh kiện — mặc định gửi `category` = **Điện lạnh**; mua, bán, thanh lý máy, mua remote, pin, điều khiển và tiền điện, nước của máy không thuộc nhóm này. Cách gọi “điện máy” trong tin nhắn về nhóm dịch vụ này cũng dùng Điện lạnh. Người dùng chỉ ghi “vệ sinh máy giặt” là đang mô tả công việc. Họ chỉ định hạng mục khác cho dòng nào thì dùng hạng mục đó cho dòng ấy.
- Khi bản xem trước đã trả đúng hạng mục Điện lạnh đang hoạt động, tiếp tục cả nhóm mà không hỏi lại hạng mục. Nếu hạng mục đã bị đổi tên, ngưng dùng hoặc nằm ngoài phạm vi, báo một lần cho cả nhóm và giữ lại bảng đã đọc. “Mua đồ điện máy” là hạng mục mua sắm. Với khoản mua nguyên máy, nội dung khác hoặc tổ chức khác, dùng hạng mục người dùng nêu rõ hoặc để CRM gợi ý theo `detail`.
- Chưa rõ chi cho việc gì (chỉ có tiền + toà) ⇒ hỏi "chi cho việc gì?"; thiếu cả toà lẫn việc ⇒ hỏi gộp một câu.
- "lấy tiền sổ X" ⇒ `cashbook` = X (không phải `payee`). "Đóng tiền điện / nước toà X <tiền>" không nêu phòng / khách = phiếu chi
  cho nhà cung cấp; "phòng X ck <tiền>" = khách trả ⇒ `ihome-crm-hoa-don`.
- Đọc nguyên văn từng khoản: `willBe` (chi ngay từ sổ nào, hay lưu chưa chi và vì sao), trần / cam kết của kỳ, `warnings` (vượt mức chỉ là
  lưu ý, không phải bị chặn). Có ảnh kèm và người gửi giữ sổ thì phiếu ra Đã chi ngay; thiếu một điều thì phiếu lưu Chưa chi, chi sau bằng
  `expense.approve`. Báo đúng `statusText`.
- Kèm ảnh ngay khi lập (chỉ khi lập MỘT phiếu): người gửi nhờ lập một phiếu chi kèm ảnh hoá đơn / chứng từ của chính họ ⇒ chuẩn bị từng
  ảnh (1–6) bằng `zalo_stage_voucher_photo` rồi gửi `photos` (đủ bốn trường của từng ảnh) TRONG CÙNG lần gọi `expense.create` với đúng một
  khoản; không lập trước rồi mới gắn. Nhiều khoản ⇒ không gửi `photos` (CRM hỏi lại, chưa lập gì): lập các phiếu trước rồi gắn ảnh theo mã
  phiếu người gửi chọn bằng `expense.attach_photos` (mục dưới), hoặc gửi bảng kê. Bản xem trước nói "kèm N ảnh"; sau "ok" CRM lập phiếu và
  gắn ảnh trong một lần. Đổi ảnh / thêm ảnh trước "ok" ⇒ gọi lại với `photos` mới để có bản xem trước mới. Mọi kết quả không phải `applied`
  (kể cả `photo_unavailable`, `photo_upload_failed`) nghĩa là CHƯA lập phiếu nào và chưa gắn ảnh nào: chuẩn bị lại ảnh rồi xem trước lại.
  `applied` ⇒ `result.photoCount` là số ảnh phiếu đã có. Kết nối chưa có quyền gắn ảnh (`action_disabled` / `forbidden` khi gửi `photos`)
  ⇒ hỏi có lập phiếu không kèm ảnh không.

## Gắn ảnh chứng từ từ Zalo

- Tìm mã `zimg_` cho từng ảnh người dùng đã chọn trong cuộc chat. Nếu họ nói “cả hai ảnh” và tin nhắn hoặc album được chỉ định có đúng hai ảnh, dùng cả hai ngay. Chỉ hỏi theo nội dung hoặc giờ gửi khi chưa xác định được bộ ảnh họ muốn gắn.
- Mục này chỉ để BỔ SUNG ảnh cho phiếu đã có (phiếu mới, hay chi phiếu, kèm ảnh: gửi `photos` ngay trong `expense.create` / `expense.approve`). Dùng mã người dùng chỉ định
  hoặc mã vừa trả trong kết quả `applied`, kèm toà khi mã trùng.
- Khi chính người gửi yêu cầu gắn ảnh, tra `crm_action_list` trang Thu chi. Dùng `zalo_stage_voucher_photo` lần lượt cho từng mã ảnh. Gọi `expense.attach_photos` với đúng các mã đã ghi mà người gửi muốn đính ảnh; nếu vượt số mã mà thao tác nhận một lần, chia riêng danh sách mã thành các nhóm theo giới hạn đó. Mỗi mã nằm đúng một nhóm; mọi nhóm dùng cùng bộ `photos` chứa đủ bốn trường của từng ảnh. `vouchers` chứa mã phiếu và tên toà nếu cần. Ví dụ “gắn cả hai ảnh vào sáu phiếu vừa lập” dùng đúng hai ảnh và sáu mã đã trả về trong cuộc chat. Thiếu ảnh, mã trùng hoặc chưa rõ danh sách thì hỏi lại.
- Với lệnh rõ ràng, chỉ xin xác nhận thêm khi CRM trả bản xem trước. Chỉ báo thành công khi có `applied` và số phiếu, số ảnh khớp. Nếu mất phản hồi, dùng `crm_action_status` với cùng requestId. Khi kết nối chỉ có `expense.add_photo`, thao tác này yêu cầu xác nhận từng ảnh cho một phiếu. Nhiều nhóm mã, nhiều ảnh ⇒ làm LẦN LƯỢT: bản xem trước của nhóm / ảnh này được xác nhận xong mới gọi nhóm / ảnh sau (xem trước bản sau thì token bản trước huỷ).
- Ảnh thiếu mã hoặc đã hết hạn thì báo lý do. Khi kết nối chưa hỗ trợ gắn ảnh, hướng dẫn đính qua trang Thu chi. Với phiếu đang chờ xác nhận, tránh tạo thêm phiếu cho cùng một đơn hàng.

## Ghi chú, sửa, huỷ, chi

- `expense.note` {`voucherCode`, `note`, `buildingName` khi mã trùng giữa các toà}: phiếu chi hoặc phiếu thu; ghi thẳng.
- `expense.edit` {`voucherCode`, trường đổi, `reason` khi đổi tiền / hạng mục / sổ / toà}: chỉ phiếu chưa chi.
  Danh sách có lệnh sửa hoặc huỷ chưa cho biết người gửi được thao tác trên phiếu của người khác. CRM còn kiểm người lập,
  quyền tại toà, sổ và trạng thái của từng phiếu như web. Chỉ báo được làm sau khi kiểm đúng phiếu.
- `expense.cancel` {`voucherCode`, `reason` 8–1000 ký tự — luôn cần: đã nêu vì sao ⇒ gửi nguyên cụm, không tự đếm ký tự; chưa nêu,
  hoặc máy chủ báo ngắn ⇒ hỏi; bot không tự ghép "huỷ phiếu", câu yêu cầu hay từ đệm cho đủ ký tự}: phiếu đã chi ⇒ tiền trả
  lại sổ, không khôi phục được; hồ sơ gốc đổi theo thì CRM nêu ở `warnings`, đọc nguyên văn; lượt xác nhận kèm `consentText`.
- `expense.approve` = CHI phiếu, tiền ra khỏi sổ; người dùng nói "chi", "duyệt" hay "duyệt và chi" phiếu đều là thao tác này
  {`voucherCodes` ≤ 10, mỗi mã kèm ngày phiếu dạng "MÃ dd/mm/yyyy", `cashbook`, `photos`, `buildingName`}: chi lô theo danh sách vừa
  đọc ⇒ gửi mã kèm ngày ngay lần đầu, không gửi voucherId / UUID; nhiều hơn 10 ⇒ làm 10 phiếu đầu, nói số còn lại. Đọc `plan` từng
  phiếu (số tiền, sổ) và `warnings`; xong báo `statusText` từng phiếu; đã chi chỉ khi `outcome` là `paid`
  hoặc `approved_posted`.
  - Sổ: chỉ gửi `cashbook` khi người dùng nêu. CRM hỏi lại vì họ giữ nhiều sổ ⇒ hỏi MỘT câu chi từ sổ nào rồi gọi lại với `cashbook`.
    `plan` ghi sổ khác sổ người dùng nêu ⇒ nói rõ trước khi họ đồng ý.
  - Ảnh: phiếu phải có ảnh chứng từ mới chi được. Người gửi nhờ chi kèm ảnh ⇒ chuẩn bị từng ảnh (1–6) bằng `zalo_stage_voucher_photo`
    rồi gửi `photos` trong cùng lần gọi. Ảnh gắn vào MỌI phiếu của lần gọi: chỉ gửi nhiều phiếu khi ảnh là chứng từ chung của tất cả,
    không thì chi từng phiếu với ảnh của nó. CRM báo chưa nhận ảnh kèm lúc chi ⇒ làm theo `detail`.
  - `post` = false (chỉ duyệt, chưa chi) chỉ khi người dùng nói rõ như vậy; CRM báo không còn bước duyệt ⇒ hỏi họ có chi luôn không.
  - Phiếu luồng hệ thống (thanh lý, hoàn cọc, hoa hồng, thưởng, lương, bàn giao, thu tiền hoá đơn, phiếu con định kỳ) trong lô:
    máy chủ tự ghi "không chi" / "không làm" ở `plan` của phiếu đó và vẫn chi các phiếu khác — không tự lọc theo tên trước khi gửi.
    Báo: số phiếu chi được, và từng phiếu không chi kèm đúng lý do ở `plan` (phiếu hệ thống ⇒ màn gốc trên web; đã chi rồi; thiếu ảnh;
    không có quyền…).
  - Bị từ chối cả lô (`system_voucher`, Khoản 1) ⇒ KHÔNG phiếu nào trong lô chi được qua bot; máy chủ chỉ nêu lý do của phiếu
    đầu (phiếu hệ thống), phiếu khác có thể vướng lý do khác. Không gửi lại đúng lô đó. Danh sách còn phiếu chưa gửi ⇒ gửi lô kế
    (≤ 10); hết ⇒ nói chưa chi phiếu nào qua bot, phiếu đầu là phiếu hệ thống (chi ở màn gốc trên web), không gộp mọi phiếu
    thành "phiếu hệ thống".

## Đọc thu chi

Hỏi THU ⇒ chỉ nêu thu; hỏi CHI ⇒ chỉ nêu chi; không kèm tổng phía kia khi không được hỏi.
`crm_read_income_expenses` (không có tham số type; thu / chi xem `summary.byType`). Phiếu chi theo điều kiện (lớn nhất, trên /
dưới X, chờ duyệt / chưa chi quá N ngày, theo toà): `crm_read_report` report=expense_vouchers. Theo hạng mục: report=expense_categories.
Tab Chi phí của Phân tích tài chính: report=top_expenses. Danh sách sổ quỹ: report=cashbooks.
