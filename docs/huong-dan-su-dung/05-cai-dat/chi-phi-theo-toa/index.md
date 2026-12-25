---
title: "Chi phí theo tòa"
description: "Tra giá phí, số cam kết, mức nhắc và phần còn được chi theo từng tòa, hạng mục và tháng."
routes: ["/finance/chi-phi-theo-toa"]
permissions: [{module: thu_tien, action: collect}]
audience: [chu-nha, quan-ly-toa]
status: published
---

# Chi phí theo tòa

Vào **Tài chính → Chi phí theo tòa**. Chọn **Tòa nhà** và **Tháng**. Bấm tên hạng mục để xem hoặc sửa. Hai liên kết cũ **Phí cố định** và **Cam kết chi** đều mở bảng này.

## Đọc một dòng

Người có quyền Thanh toán xem giá công bố của tòa được giao. Chủ công ty hoặc quản trị xem thêm quy tắc và số cam kết của công ty đã chọn.

::: tip Không mức nào ở đây chặn chi tiền
Từ 25/12/2026, khoản chi vượt cam kết, vượt trần hoặc khác giá công bố vẫn ra khỏi sổ quỹ đủ số. Vượt cam kết hoặc vượt trần thì máy gắn dấu nhắc lên phiếu và báo cho chủ công ty xem lại.
:::

| Cột **Cách kiểm khi đóng phí** ghi | Nghĩa là | Khi đóng phí |
|---|---|---|
| **Theo giá đã công bố** | Có giá công bố cho tháng này | Máy điền sẵn giá. Đóng khác giá vẫn chi được. |
| **Cảnh báo khi vượt cam kết tháng** | Chủ công ty đã đặt số cam kết cho tòa, hạng mục và tháng | Còn 400.000đ mà chi 500.000đ thì vẫn chi đủ, phiếu có dấu nhắc. Phiếu **Chưa chi** cũng giữ chỗ trong số cam kết. Chưa ký cam kết thì khoản chi cũng kèm dấu nhắc. |
| **Cảnh báo khi vượt trần điện nước** | Có mức trần của tòa hoặc công ty | Vượt trần hoặc chưa khai trần thì vẫn chi được, phiếu có dấu nhắc. |
| **Theo mức cảnh báo của công ty** | Điện, nước chưa áp mức trần riêng | Chỉ nhắc khi số tiền từ mức đặt ở [Cài đặt chung](/05-cai-dat/cai-dat-chung/) trở lên. |
| **Chưa công bố giá** | Chưa có giá cho kỳ này | Bạn tự nhập số tiền khi đóng. |

Có ảnh, chọn sổ bạn đang giữ và ngày đã tới thì phiếu đóng phí là **Đã chi** ngay. Thiếu một điều thì phiếu nằm ở **Chưa chi**; người giữ sổ bấm **Chi** sau, ngay tại bảng đóng phí hoặc ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/).

## Chỉnh giá, số cam kết hoặc quy tắc

1. Mở dòng phí. **Gợi ý** là số điền sẵn ở Thanh toán. Sửa giá mỗi kỳ, mã khách hàng hoặc chủ hộ rồi bấm dấu tích. Muốn xóa số gợi ý, dùng biểu tượng cục tẩy.
2. Người có quyền công bố bấm **Công bố giá** hoặc **Đổi giá**, nhập mức phí mỗi tháng và chọn tháng bắt đầu. Tòa không phát sinh khoản phí có thể chọn **Ẩn trên lưới đóng phí** và **Hiện lại** khi cần. Với điện, nước, **Ẩn ở tổng quan phí** vẫn cho phép đóng theo công tơ.
3. Chủ công ty vào **Sửa quy tắc và phạm vi áp dụng**. Kiểu chi thuộc hạng mục của toàn công ty. Chọn **Theo cam kết** nếu cần ký hạn mức, sau đó dùng **Ký cam kết tháng** để nhập số tiền cho riêng tòa và tháng đang xem. Ô đã có phiếu Chưa chi hoặc Đã chi sẽ khóa sửa.
4. Chọn thời gian và bấm **Bật** để áp dụng cho phạm vi đã chọn. Phạm vi mới chỉ đổi khoản nào được nhắc, không chặn khoản chi nào. Trong **Phạm vi áp dụng** có thể quản lý các phạm vi chung cho nhiều tòa.

## Tra lý do một phiếu bị nhắc

Mở phiếu ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/) để đọc câu nhắc. Muốn xem máy đã so với mức nào thì chủ công ty mở **Phiếu cần xem lại → Phiếu đã chấm**, tìm mã phiếu rồi xem **Cửa** và **Máy chấm**. Bỏ tích **Chỉ phiếu cần xem lại** để thấy cả phiếu trong mức. Thẻ **Tự duyệt (cũ)** giúp tra các phiếu cũ mà người lập đã tự duyệt trước ngày 25/12/2026.
