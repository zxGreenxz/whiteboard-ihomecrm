---
title: "Cài đặt chung"
description: "Năm thẻ cấu hình: logo và kiểm tra vị trí nghiệm thu, tuỳ chọn hợp đồng, hoá đơn, thu chi (chuẩn kế toán, mức cảnh báo khoản chi) và thông báo (sự kiện phát thông báo của tổ chức)."
routes: ["/settings/general"]
permissions: [{module: settings, action: view}, {module: settings, action: edit}]
viewport: desktop
audience: [chu-nha, quan-ly-toa]
captured:
  date: "2026-10-07"
  commit: "81c5a3cdf03740321061db919a40991c772bd4b4"
  account: demo.chunha
status: published
---

# Cài đặt chung

Trang **Cài đặt chung** gom các cấu hình hành vi của hệ thống vào **5 thẻ**: **Cài đặt cơ bản**, **Hợp đồng**, **Hóa đơn**, **Thu chi**, **Thông báo**. Trên cùng một trang có hai loại cấu hình khác nhau về phạm vi và hiệu lực, nên hãy đọc kỹ mục [Phạm vi và hiệu lực](#pham-vi-va-hieu-luc) trước khi gạt công tắc.

- **Cấu hình của tổ chức** (có hiệu lực thật, chỉ **Chủ sở hữu tổ chức** đổi được): **Chuẩn kế toán**, **Mức cảnh báo khoản chi**, **Sự kiện phát thông báo**. Kiểm tra vị trí khi nghiệm thu do chủ đặt cũng áp cho cả đội.
- **Tuỳ chọn theo tài khoản**: các công tắc trong thẻ Hợp đồng, Hóa đơn và hai công tắc nhắc trong thẻ Thông báo. Chúng được lưu cho **riêng tài khoản đang đăng nhập** và hiện chưa làm thay đổi hành vi hệ thống.

::: info Điều kiện tiên quyết
- Quyền **Cài đặt chung** (module `settings`, hành động `view` để mở trang; `edit` để lưu cấu hình thông báo của tổ chức).
- Muốn đổi **Chuẩn kế toán**, **Mức cảnh báo khoản chi** hoặc **Sự kiện phát thông báo**: phải là **Chủ sở hữu tổ chức**. Người khác vẫn xem được nhưng ô bị khoá hoặc lưu bị từ chối.
- Muốn dùng **Kiểm tra vị trí khi nghiệm thu**: toà nhà cần có **toạ độ (kinh độ/vĩ độ)** trong hồ sơ toà thì cảnh báo khoảng cách mới có ý nghĩa.
:::

## Hướng dẫn từng bước

**Bước 1**: Ở thanh bên trái, mở **Cài đặt hệ thống** => **Cài đặt chung** (đường dẫn `/settings/general`). Màn hình hiện tiêu đề **Cài đặt chung** và 5 thẻ. Thẻ đang mở được ghi lên địa chỉ trang (`?tab=basic`, `contract`, `invoice`, `payment`, `notification`), nên bạn có thể gửi link mở thẳng một thẻ.

![Thẻ Cài đặt cơ bản: Logo công ty với nút Tải lên logo, và Kiểm tra vị trí khi nghiệm thu với công tắc geo-fence, bán kính 70 mét](./images/buoc-01-man-hinh.webp)

**Bước 2**: Thẻ **Cài đặt cơ bản** có hai khối:
- **Logo công ty**: bấm **Tải lên logo**, chọn ảnh **PNG, JPG hoặc WEBP, tối đa 2 MB**. Ảnh được tải lên kho lưu trữ và lưu vào thông tin công ty của tài khoản; thành công sẽ báo *"Đã cập nhật logo công ty."* và ảnh hiện trong ô xem trước. Chọn sai định dạng hoặc quá 2 MB sẽ báo *"Chọn ảnh PNG, JPG hoặc WEBP không quá 2 MB."*
- **Kiểm tra vị trí khi nghiệm thu**: công tắc **Bật kiểm tra GPS (geo-fence)** (mặc định bật) và ô **Bán kính cho phép** (mặc định **70** mét, nhập từ 10 đến 2000). Khi nhân viên bấm *Hoàn thành công việc*, hệ thống luôn bắt chụp ảnh trực tiếp; bật tuỳ chọn này để gắn thêm toạ độ GPS và **cảnh báo** nếu chụp cách toà quá bán kính. Đây chỉ là ghi nhận để xem lại, **không chặn** việc hoàn thành.

**Bước 3**: Mở thẻ **Hợp đồng** (khối *Cấu hình hợp đồng*). Có 7 công tắc: **Tự cài số người dùng DV**, **Kiểm kê tài sản khi ký/thanh lý**, **Tự động lập HĐ mới khi gia hạn**, **Ký HĐ online**, **Cài đặt ngày thanh toán**, **Hiển thị trạng thái sắp hết hạn**, **Nhận thông báo quá hạn HĐ**. Rê chuột vào biểu tượng **(i)** để đọc mô tả từng dòng.

**Bước 4**: Mở thẻ **Hóa đơn** (khối *Cấu hình hóa đơn*). Gồm các công tắc **Tự động duyệt chỉ số**, **Tự động duyệt hóa đơn**, **Sử dụng hệ số**, **Tự động tính hệ số theo ngày**, **Tự lập hóa đơn đặt cọc**, **Tự động sinh hóa đơn kỳ tiếp**, **Cho phép cư dân chốt điện nước**; hai ô chọn **Chu kỳ tính dịch vụ** (*Theo chu kỳ trong tháng* / *Theo ngày bắt đầu tính tiền* / *Theo ngày chốt tiền*) và **Chia tỷ lệ lẻ ngày** (*Theo số ngày trong tháng* / *Chia cố định 30 ngày*); ô số **Hạn thanh toán** (1–90 ngày, mặc định 5).

![Thẻ Hóa đơn: các công tắc tự động duyệt, hệ số, hai ô chọn chu kỳ và chia lẻ ngày, ô Hạn thanh toán 5 ngày](./images/buoc-02-hoa-don.webp)

Mỗi lần gạt công tắc, đổi ô chọn hoặc ô số ở thẻ Hợp đồng/Hóa đơn, hệ thống lưu ngay và báo *Đã lưu cài đặt “<tên tuỳ chọn>”.* — không có nút Lưu.

**Bước 5**: Mở thẻ **Thu chi**. Thẻ có hai khối:
- **Chuẩn kế toán**: mỗi tổ chức bạn thuộc về là một dòng có công tắc. **Bật**: phiếu đã ghi sổ được giữ nguyên để đối chiếu; phiếu đã chi phải **Hoàn tác** trước rồi mới **Huỷ**, huỷ khoản thu hoá đơn sẽ tạo phiếu đối ứng. **Tắt**: người giữ sổ huỷ thẳng được phiếu trong kỳ chưa chốt. Mỗi lần đổi đều lưu người thực hiện và thời điểm.
- **Mức cảnh báo khoản chi**: nhập số tiền rồi bấm **Lưu mức**, hoặc bấm **Bỏ mức cảnh báo**. Dòng chữ bên dưới cho biết *Mức hiện tại: …đ.* hoặc *Chưa đặt mức: không cảnh báo theo số tiền.*

**Mức cảnh báo không chặn chi tiền.** Khoản chi từ mức này trở lên vẫn ra khỏi sổ quỹ đủ số. Máy chỉ gắn dấu nhắc lên phiếu và báo cho chủ công ty để xem lại. Chủ công ty tự bấm Chi thì không có nhắc theo mức. **Phiếu thu không áp mức này.** Hạng mục có số cam kết hoặc mức trần riêng đặt ở màn [Chi phí theo tòa](/05-cai-dat/chi-phi-theo-toa/); chi vượt số đó cũng được nhắc như vậy.

::: tip Đặt mức bao nhiêu?
Chọn số tiền mà bạn muốn được báo mỗi khi nhân viên chi. Đặt thấp quá thì tin báo nhiều, dễ bỏ sót tin cần xem. Bỏ mức thì khoản chi lớn không được báo nữa, chỉ còn nhắc hoa hồng và khoản vượt cam kết. Thấy khoản chi sai thì mở phiếu ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/) và bấm **Hoàn tác** hoặc **Huỷ**.
:::

**Bước 6**: Mở thẻ **Thông báo**. Thẻ có hai khối:
- **Cấu hình thông báo**: công tắc **Nhắc ngày lập hóa đơn** và **Nhắc hạn thanh toán** (tuỳ chọn theo tài khoản).
- **Sự kiện phát thông báo**: van tổng cho **toàn tổ chức**. Mỗi sự kiện có công tắc riêng — **Phiếu chưa chi và khoản chi cần xem lại**, **Phiếu của tôi được chi hoặc bị huỷ**, **Phiếu chờ thu bị huỷ**, **Việc được giao cho tôi**, **Bàn giao tiền mặt chờ tôi xác nhận**, **Chốt sổ quỹ**, **Việc cần theo dõi khi trả phòng**. Sự kiện đang bật (trừ "Việc cần theo dõi khi trả phòng") có ô **Chỉ báo khi số tiền từ … đ** (để 0 = không lọc). Khối **Giờ yên tĩnh** đặt khoảng giờ (mặc định 21h–7h, giờ Việt Nam) mà thông báo vẫn ghi vào Bản tin nhưng không đẩy ra màn hình. Khối này **không tự lưu**: chỉnh xong bấm **Lưu cấu hình**, hoặc **Hoàn tác** để quay về trạng thái đã lưu.

![Thẻ Thông báo: hai công tắc nhắc, khối Sự kiện phát thông báo với 7 sự kiện đang bật, Giờ yên tĩnh 21–7 giờ và nút Lưu cấu hình, Hoàn tác](./images/buoc-04-thong-bao.webp)

::: tip Tắt ở van tổng là không ai nhận
Tắt một sự kiện trong **Sự kiện phát thông báo** thì không ai trong tổ chức nhận thông báo đó, kể cả người đã bật trong trang tài khoản của họ. Sở thích riêng từng người đặt ở [Thông tin cá nhân](/06-tai-khoan/thong-tin-ca-nhan/).
:::

## Phạm vi và hiệu lực

| Khối / tuỳ chọn | Phạm vi | Ai đổi được | Hiệu lực hiện tại |
| --- | --- | --- | --- |
| **Logo công ty** | Thông tin công ty của tài khoản đang đăng nhập | Người có quyền vào trang | Ảnh được lưu và hiện lại khi mở trang; hiện chưa được chèn tự động vào bản in. |
| **Kiểm tra vị trí khi nghiệm thu** | Chủ đặt, nhân viên dùng cấu hình của chủ | Chủ nhà | Có hiệu lực: gắn GPS và cảnh báo khoảng cách khi hoàn thành công việc. |
| Công tắc thẻ **Hợp đồng**, **Hóa đơn**, hai công tắc nhắc ở thẻ **Thông báo** | Riêng tài khoản đang đăng nhập | Từng người tự gạt cho mình | Được lưu nhưng chưa luồng nào đọc tới — gạt công tắc **chưa làm đổi hành vi**. |
| **Chuẩn kế toán** | Theo từng tổ chức | Chủ sở hữu tổ chức | Có hiệu lực ngay cho tổ chức ghi trên dòng. |
| **Mức cảnh báo khoản chi** | Toàn tổ chức | Chủ sở hữu tổ chức | Có hiệu lực cho các lần bấm Chi sau khi lưu. |
| **Sự kiện phát thông báo** | Toàn tổ chức | Chủ sở hữu tổ chức (cần quyền `settings.edit`) | Có hiệu lực sau khi bấm **Lưu cấu hình**. |

## Các tính năng khác trên màn hình

| Thẻ / Điều khiển | Công dụng |
| --- | --- |
| Thẻ **Cài đặt cơ bản** | Logo công ty; bật/tắt kiểm tra GPS và bán kính cho phép khi nghiệm thu. |
| Thẻ **Hợp đồng** | 7 công tắc tuỳ chọn hợp đồng (lưu theo tài khoản). |
| Thẻ **Hóa đơn** | 7 công tắc, 2 ô chọn và ô **Hạn thanh toán** (lưu theo tài khoản). |
| Thẻ **Thu chi** | **Chuẩn kế toán** và **Mức cảnh báo khoản chi**. |
| Thẻ **Thông báo** | Hai công tắc nhắc và khối **Sự kiện phát thông báo** + **Giờ yên tĩnh** của tổ chức. |
| Biểu tượng **(i)** | Rê chuột để đọc mô tả từng tuỳ chọn ở các thẻ Hợp đồng, Hóa đơn, Thông báo. |
| **Lưu mức** / **Bỏ mức cảnh báo** | Lưu hoặc gỡ mức cảnh báo khoản chi. Số phải lớn hơn 0 mới bấm được Lưu mức. |
| **Lưu cấu hình** / **Hoàn tác** | Lưu hoặc huỷ chỉnh sửa trong khối Sự kiện phát thông báo. |

## Tình huống & lỗi thường gặp

| Tình huống | Cách xử lý |
| --- | --- |
| Không còn thấy công tắc **Tự động duyệt thu chi** và ô **Ngưỡng tự duyệt phiếu chi** | Từ 25/12/2026 phiếu chi không còn bước duyệt nên công tắc đã gỡ. Ô ngưỡng đổi thành **Mức cảnh báo khoản chi**, giữ nguyên số tiền bạn đã đặt. |
| Khoản chi vượt mức vẫn ra khỏi sổ quỹ | Đúng luật. Mức này chỉ để nhắc, không chặn. Khoản chi sai thì **Hoàn tác** hoặc **Huỷ** ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/). |
| Gạt công tắc ở thẻ Hợp đồng / Hóa đơn nhưng hệ thống không đổi gì | Đúng với bản hiện hành: các công tắc này chỉ lưu tuỳ chọn cho tài khoản của bạn, chưa có luồng nào áp dụng. |
| Nhân viên đổi công tắc nhưng chủ nhà không thấy | Tuỳ chọn ở thẻ Hợp đồng/Hóa đơn/Thông báo (phần công tắc nhắc) lưu theo **từng tài khoản**; mỗi người chỉ thấy lựa chọn của chính mình. |
| Ô mức cảnh báo, công tắc Chuẩn kế toán hoặc khối Sự kiện phát thông báo bị mờ / báo không đủ quyền | Chỉ **Chủ sở hữu tổ chức** đổi được các cấu hình này. Khối thông báo còn ghi *"Bạn chỉ có quyền xem. Cần quyền "Cài đặt · sửa" để thay đổi."* khi thiếu quyền `settings.edit`. |
| Báo *"Chưa xác nhận được cấu hình thông báo đã lưu…"* | Mạng chập chờn khiến chưa biết đã lưu hay chưa. Bấm **Đọc lại trạng thái** trước khi chỉnh tiếp. |
| Tải logo báo *"Ảnh đã tải lên nhưng chưa xác nhận được đã lưu vào cài đặt công ty…"* | Ảnh đã lên kho nhưng chưa ghi được vào cài đặt. Tải lại trang để kiểm tra trước khi chọn lại ảnh. |
| Bật geo-fence nhưng không thấy cảnh báo khoảng cách | Toà nhà chưa có toạ độ. Bổ sung kinh độ/vĩ độ trong hồ sơ [Toà nhà](/03-quan-ly-van-hanh/toa-nha/). Geo-fence chỉ ghi nhận, không chặn. |

## Thử trực tiếp trên sandbox

<SandboxTry account="demo.chunha" app-path="/settings/general" app-label="Mở màn Cài đặt chung" fixtures="Snapshot 07/10/2026: geo-fence bật, bán kính 70 mét; Chuẩn kế toán của iHome CRM (Demo) đang tắt; mức cảnh báo khoản chi 5.000.000đ; 7 sự kiện thông báo đang bật, giờ yên tĩnh 21h–7h" view-only>

**Bài tập chỉ xem**

1. Mở lần lượt 5 thẻ **Cài đặt cơ bản**, **Hợp đồng**, **Hóa đơn**, **Thu chi**, **Thông báo**; để ý địa chỉ trang đổi theo `?tab=…`.
2. Ở thẻ **Thu chi**, đọc **Mức hiện tại** và trạng thái công tắc **Chuẩn kế toán** của tổ chức DEMO.
3. Ở thẻ **Thông báo**, xem danh sách sự kiện và **Giờ yên tĩnh**. Không bấm **Lưu cấu hình**, **Lưu mức** hay gạt công tắc.

**Kết quả mong đợi**

- Bạn phân biệt được cấu hình của tổ chức (Chuẩn kế toán, mức cảnh báo, sự kiện thông báo) với tuỳ chọn theo tài khoản.
- Không có cấu hình DEMO nào bị thay đổi.

</SandboxTry>

## Quy trình liên quan

- [Chi phí theo tòa](/05-cai-dat/chi-phi-theo-toa/) — giá phí, số cam kết và mức trần theo từng toà.
- [Thu chi](/03-quan-ly-van-hanh/thu-chi/) — nơi lập phiếu, bấm Chi, xem lại khoản chi bị nhắc.
- [Thông tin cá nhân](/06-tai-khoan/thong-tin-ca-nhan/) — sở thích nhận thông báo của từng người.
- [Mẫu biểu](/05-cai-dat/mau-bieu/) — mẫu in hợp đồng, hoá đơn.
- [Việc của tôi](/02-theo-doi-nhanh/viec-cua-toi/) — luồng hoàn thành công việc chịu ảnh hưởng của geo-fence.
