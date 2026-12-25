---
title: "Câu hỏi thường gặp (FAQ)"
description: "Giải đáp các điểm dễ nhầm trong bản hiện hành: phiếu Chưa chi khác Đã chi, phiếu Chưa chi và chốt lợi nhuận, cọc, làm tròn, nợ cũ, hoàn tiền, báo cáo legacy, route chuyển hướng và RBAC V3."
routes: []
permissions: []
viewport: desktop
audience: [chu-nha, quan-ly-toa, ke-toan]
captured:
  date: "2026-10-07"
  commit: "81c5a3cdf03740321061db919a40991c772bd4b4"
  account: null
status: published
---

# Câu hỏi thường gặp (FAQ)

Trang này trả lời các tình huống dễ bị hiểu sai khi vận hành ptcrm. Nội dung ưu tiên **hành vi của code và cấu trúc dữ liệu hiện hành**, đồng thời nói rõ chỗ nào của ứng dụng vẫn còn dùng nguồn legacy để bạn không lấy một con số chưa canonical làm căn cứ quyết định.

## Lập phiếu rồi thì tiền đã vào hoặc ra quỹ chưa?

**Chưa chắc. Nhìn nhãn của phiếu:**

| Nhãn | Tiền trong sổ quỹ |
|---|---|
| **Chưa chi** | Chưa ra khỏi sổ. Người giữ sổ còn phải bấm **Chi**. |
| **Đã chi** | Đã ra khỏi sổ. |
| **Chờ thu** | Chưa vào sổ. |
| **Đã thu** | Đã vào sổ. |
| **Ghi nhận nội bộ** | Không có tiền ra vào, ví dụ cấn trừ cọc. |
| **Đã huỷ** | Không tính. |

::: danger Khi đối soát tiền
Mở phiếu, xem nhãn, sổ quỹ và **Lịch sử thao tác**. Báo cáo [Dòng tiền](/04-bao-cao/dong-tien/) chỉ cộng tiền đã vào ra sổ quỹ, kể cả các lần hoàn tác.
:::

## Vì sao không còn nút Duyệt?

Từ 25/12/2026, phiếu chi không còn bước Duyệt. Ai đang giữ sổ quỹ thì chọn sổ, thêm ảnh rồi bấm **Chi** một lần. Khoản chi vượt mức vẫn chi được, máy gắn dấu nhắc và báo cho chủ công ty xem lại. Riêng tiền chia lợi nhuận vẫn phải do chủ công ty bấm **Chi**. Xem [Thu chi](/03-quan-ly-van-hanh/thu-chi/).

## Phiếu Chưa chi có tính vào lợi nhuận không? Vì sao không chốt được tháng?

**Có tính, từ tháng 12/2026.** Phiếu **Chưa chi** trừ ngay vào lợi nhuận của tháng phát sinh. Khi bạn bấm **Chi** ở tháng sau, sổ quỹ trừ ở ngày đó, còn lợi nhuận không trừ thêm lần nữa. Vì vậy phiếu Chưa chi không cản việc chốt lợi nhuận tháng.

Khi chốt, máy chỉ còn từ chối nếu tháng đó của toà còn **phiếu thu Chờ thu** hoặc **phiếu chi cần rà** (nghi trùng). Câu báo có dạng *"Còn N phiếu chờ duyệt trong tháng MM/YYYY của toà …: mã phiếu…"* và ghi loại sau mỗi mã. Mở phiếu ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/): phiếu thu thì **Thu** hoặc **Huỷ**, phiếu cần rà thì **Chi** hoặc **Huỷ**, rồi chốt lại. Các tháng trước 12/2026 theo luật cũ: phiếu chi chưa chi cũng cản chốt. Xem [Chia lợi nhuận cổ đông](/03-quan-ly-van-hanh/chia-loi-nhuan/).

## Vì sao cọc không được tính vào doanh thu?

Cọc là khoản đang giữ cho khách, không phải doanh thu vận hành. Nguồn cọc hiện hành nằm ở **hạng mục phiếu thu chi có `is_deposit=true` / accounting class cọc**, gắn với hợp đồng và posting tương ứng. Khi thu chung với hoá đơn, hệ thống vẫn phải tách phần cọc khỏi phần doanh thu.

Trang **Đặt cọc** dùng nguồn canonical này. Riêng báo cáo **Danh sách cọc** hiện vẫn đọc bảng legacy `deposits`; production được đối chiếu ngày 13/08/2026 cho thấy nguồn legacy trả 0 trong khi nguồn canonical còn hơn 1,288 tỷ đồng cọc active. Vì vậy không dùng tổng ở báo cáo legacy để kết luận công ty không giữ cọc. Xem [Danh sách cọc](/04-bao-cao/danh-sach-coc/) để biết giới hạn hiện tại.

## Cọc còn thiếu khi ký hợp đồng được xử lý thế nào?

Contract V2 hỗ trợ đúng hai cách:

1. **Nợ cọc (`DEBT`)** — bắt buộc nhập **lý do** và **hạn bổ sung**.
2. **Thu ở hoá đơn đầu (`FIRST_INVOICE`)** — hoá đơn đầu phải có đúng dòng cọc tương ứng phần thiếu; phần này được theo dõi là cọc, không được lọt vào doanh thu.

Cọc thiếu không còn được tự đẩy vào “nợ cũ” của hoá đơn doanh thu. Nó được theo dõi riêng trên hợp đồng và luồng cọc.

## Ba chỗ làm tròn tiền có giống nhau không?

**Không.** Đây là ba cơ chế khác nhau:

| Ngữ cảnh | Quy tắc hiện hành |
|---|---|
| Tổng hoá đơn | Lấy 3 chữ số cuối: `< 900đ` làm tròn **xuống**, `>= 900đ` làm tròn **lên** bội 1.000. Ví dụ `1.299.500 → 1.299.000`, `1.299.900 → 1.300.000`. |
| Khi thu tiền | Phần còn thiếu dương `< 10.000đ` có thể được ghi nhận là làm tròn để khép hoá đơn, nhưng **không được bỏ qua phần cọc còn thiếu**. |
| Khi kéo nợ cũ | Residual của hoá đơn cũ `< 10.000đ` bị loại khỏi carry-over; cọc thiếu không được cộng vào nợ cũ. |

Vì vậy câu “mọi phần lẻ dưới 1.000đ đều làm tròn lên” là sai.

## Nợ kỳ trước có tự cộng vào hoá đơn mới không?

Có, nhưng hệ thống chỉ lấy các hoá đơn cũ còn residual đủ ngưỡng, tránh cộng trùng nguồn đã carry-over. Các residual dưới 10.000đ không được kéo sang. **Cọc còn thiếu được theo dõi riêng**, không còn nhập chung vào nợ doanh thu.

Các route báo cáo công nợ cũ `/reports/finance/new-contract-debt`, `/reports/finance/debt` và `/reports/finance/customer-debt` hiện đều chuyển hướng về `/thu-tien`. Hãy dùng màn **Thu tiền** để xem số còn phải thu và xử lý thanh toán.

## Hoàn tiền hoá đơn có chi tiền ngay không?

**Không, trừ khi bạn bấm Chi.** Bấm **Lập phiếu chi** thì phiếu hoàn nằm ở **Chưa chi**, tiền còn trong quỹ.

::: warning Trả khách rồi thì nhớ bấm Chi
Hộp **Đã lập phiếu hoàn trả** có sẵn nút **Chi**: bạn đang giữ sổ và đã trả khách thì bấm ngay, chọn sổ, thêm ảnh. Bấm **Để sau** thì phiếu nằm ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/), thẻ **Chưa chi**, chờ người giữ sổ chi.
:::

Hoàn **cọc** khi thanh lý hợp đồng đi theo luồng riêng — xem [Hoàn / bỏ cọc](/03-quan-ly-van-hanh/hoan-bo-coc/).

## Báo cáo Tiền thừa có phải số dư credit khách hàng chính xác không?

Chưa. Báo cáo hiện tính `paid_amount - total_amount` trên hoá đơn. Nguồn authoritative của credit còn lại là `customer_credit_lots.remaining_amount`, vì credit có thể đã được áp dụng hoặc hoàn ở bước khác. Dùng báo cáo hiện tại như **chỉ báo reconciliation theo hoá đơn**, không dùng nó làm số dư nghĩa vụ cuối cùng với khách. Xem [Tiền thừa](/03-quan-ly-van-hanh/tien-thua/) và tab **Tiền thừa** trong [Trung tâm báo cáo tài chính](/04-bao-cao/hub-tai-chinh/).

## Vì sao phòng chuyển sang Đã cọc/Giữ chỗ dù phiếu cọc còn Chờ thu?

Trạng thái giữ phòng là một quy tắc vận hành khác với trạng thái tiền. Khi có phiếu giữ chỗ chưa huỷ, phòng có thể chuyển `RESERVED` và bị loại khỏi danh sách phòng trống trước khi tiền cọc vào sổ quỹ. Khi huỷ hoặc chuyển cọc vào hợp đồng, trạng thái phòng được tính lại. **Giữ phòng không chứng minh tiền đã vào sổ.**

## Hợp đồng gia hạn sao vẫn là ACTIVE?

Gia hạn hiện sửa tiếp hợp đồng đang hiệu lực; hợp đồng vẫn `ACTIVE`, còn dấu “đã gia hạn” đến từ lịch sử gia hạn. `EXTENDED` là mã legacy, không phải trạng thái mới cần chọn.

## Khi không thấy một nút hoặc trang, kiểm gì trước?

Kiểm lần lượt:

1. Membership của tài khoản có active trong đúng tổ chức không.
2. Tài khoản đang mang vai trò nào.
3. Role binding có scope đúng organization/khu vực/toà/sổ không.
4. Có override `DENY` hay không — `DENY` thắng `ALLOW`.
5. Tính năng có bị cờ phát hành tắt không. Ví dụ [Trung tâm mạng](/03-quan-ly-van-hanh/trung-tam-mang/) chỉ có route khi bản build bật chế độ `production`/`demo` (bản production hiện bật), và mỗi toà còn có chế độ riêng **Đã tắt / Chỉ đọc / Được thực thi** — có quyền chưa chắc thao tác được.

Route quản trị thành viên hiện hành là `/settings/members`; `/settings/staff` chỉ chuyển hướng. Xem [Bảng tra quyền nhanh](/07-thong-tin-khac/tra-quyen-nhanh/).

## Vì sao sửa vai trò lại ảnh hưởng nhiều người?

RBAC V3 dùng vai trò thật trong `organization_roles`, không còn là “mẫu chỉ sao chép một lần”. Khi sửa một vai trò tự tạo, quyền của **mọi người đang mang vai trò đó đổi ngay**; màn hình hiển thị số người bị ảnh hưởng trước khi lưu. Vai trò hệ thống chỉ đọc, có thể nhân bản thành vai trò mới để chỉnh.

## Trang Lịch sử cập nhật có phải release log đầy đủ không?

Không. Liên kết **Lịch sử** ở chân menu mở `/changelog` (*Lịch sử cập nhật*), hiện chỉ là một danh sách tĩnh gồm ba mục v0.8.0–v1.0.0 năm 2024–2025. Nó không tự đồng bộ commit, migration hay deployment và không phải nguồn phát hành chính thức. Dùng [Ghi chú phiên bản](/07-thong-tin-khac/ghi-chu-phien-ban/) để xem các thay đổi gần đây.

Tương tự, hai liên kết **FAQ** (`/faq`, *Câu hỏi thường gặp* — 10 câu hỏi cơ bản) và **Hướng dẫn App** (`/app-guide`, nói về ứng dụng di động Resident) ở chân menu là nội dung tĩnh cũ trong app. Tài liệu đầy đủ và cập nhật là site hướng dẫn này.

## "Hôm nay" và "Việc của tôi" trên điện thoại khác nhau thế nào?

- Ô **Hôm nay** (`/my-day`) là màn ngày công: toà nên ghé, kiểm tra nhà, việc đang làm được giao và chuyên cần tháng — dữ liệu nằm trên hệ thống. Xem [Hôm nay — ngày công & việc trong ngày](/02-theo-doi-nhanh/viec-cua-toi/).
- Ô **Việc của tôi** (`/viec-cua-toi`) là sổ ghi việc cá nhân, **chỉ lưu trên điện thoại đang dùng**, không đồng bộ và không giao được cho người khác. Xem [Việc của tôi (việc cá nhân)](/02-theo-doi-nhanh/viec-ca-nhan/).
- Công việc vận hành giao cho nhân viên nằm ở [Công việc](/03-quan-ly-van-hanh/cong-viec/).

## Tôi nên làm gì khi nghi giao dịch tiền bị lỗi?

1. Dừng bấm lại để tránh yêu cầu trùng.
2. Ghi lại URL, thời điểm, người thao tác, toà/phòng/hợp đồng/hoá đơn liên quan.
3. Tìm phiếu theo mã ở **Thu chi**, xem nhãn, sổ quỹ và **Lịch sử thao tác**.
4. Kiểm số dư ở **Sổ quỹ**.
5. Gửi báo lỗi theo mẫu tại [Kênh hỗ trợ](/07-thong-tin-khac/kenh-ho-tro/), không gửi mật khẩu hay dữ liệu nhạy cảm không cần thiết.

## Quy trình liên quan

- [Thuật ngữ & bảng trạng thái](/07-thong-tin-khac/thuat-ngu/)
- [Quy trình thu tiền](/01-bat-dau/quy-trinh-thu-tien/)
- [Thu chi](/03-quan-ly-van-hanh/thu-chi/)
- [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/)
- [Hợp đồng](/03-quan-ly-van-hanh/hop-dong/)
- [Danh sách cọc](/04-bao-cao/danh-sach-coc/)
- [Kênh hỗ trợ](/07-thong-tin-khac/kenh-ho-tro/)
