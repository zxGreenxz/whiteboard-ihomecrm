---
title: "Hôm nay — ngày công & việc trong ngày"
description: "Màn hình điện thoại 'Ngày hôm nay của tôi': trạng thái ngày công, toà phải kiểm tra FULL, xếp tuyến, kiểm tra nhà, việc đang làm và chuyên cần tháng."
routes: ["/my-day"]
permissions: []
viewport: mobile
audience: [nhan-vien, ky-thuat]
captured:
  date: "2026-10-07"
  commit: "81c5a3cdf03740321061db919a40991c772bd4b4"
  account: demo.chunha
status: published
---

# Hôm nay — ngày công & việc trong ngày

Đây là màn hình trung tâm của nhân viên trên điện thoại, tiêu đề **Ngày hôm nay của tôi**: gom việc cần làm trong ngày, chốt **ngày công** bằng một phiên kiểm tra nhà đạt chuẩn, báo toà nào phải kiểm tra FULL và cho bạn theo dõi chuyên cần tích luỹ trong tháng. Mở đầu ca để biết hôm nay phải kiểm tra toà nào, cuối ngày mở lại để chắc chắn đã có ngày công.

Trên màn hình chính điện thoại, màn này là ô **Hôm nay** (nhóm **Vận hành**). Ô **Việc của tôi** đứng cạnh là danh sách việc cá nhân lưu trên máy — xem [Việc của tôi (việc cá nhân)](/02-theo-doi-nhanh/viec-ca-nhan/). Trên máy tính, ấn **Hôm nay** trong nhóm **THEO DÕI NHANH** ở thanh bên trái. Mọi số tiền hiển thị là **TẠM TÍNH** — chốt khi khoá sổ cuối tháng.

::: info Điều kiện tiên quyết
- Route `/my-day` chỉ yêu cầu đăng nhập, không có route capability riêng; dữ liệu vẫn giới hạn theo chính bạn và các toà được giao.
- Tài khoản đã được đưa vào chế độ chấm ngày công/lương mới (v5). Tài khoản chưa có thì màn báo lỗi tải — xem mục *Tình huống* bên dưới.
- Điện thoại cho phép **camera** và **vị trí (GPS)** — cần khi kiểm tra nhà. Toà cần có toạ độ để máy chủ xác nhận ảnh trong bán kính.
:::

## Hướng dẫn từng bước

**Bước 1**: Tại màn hình chính điện thoại, ấn ô **Hôm nay**. Đầu trang có nút quay lại, tiêu đề **Ngày hôm nay của tôi** và nút **Xin phép (còn n)** ở góc phải. Lần đầu khi chế độ lương mới bật, trang hiện khung **Cách tính lương mới (v5) — 1 phút để hiểu**; đọc rồi ấn **Tôi đã hiểu**.

**Bước 2**: Đọc khối trạng thái trên cùng:
- **Hôm nay chưa có ngày công**: hoàn thành một việc thật hoặc kiểm tra một toà để có công. Toà nào chưa đến hạn thì vào **Xếp tuyến**, ấn **Kiểm tra sớm**;
- **Hôm nay đã có ngày công ✅ (nguồn)** kèm số tiền ngày TẠM TÍNH và chuỗi ngày;
- ngày nghỉ phép, đơn nghỉ đang chờ duyệt, hoặc Chủ nhật (ngày nghỉ của bạn) có câu riêng.

Nếu bạn đang có phiên kiểm tra làm dở, khung **Đang kiểm tra dở — bấm để làm tiếp (lưu tới 23:59)** hiện ngay dưới; nếu vừa thu tiền tại toà, khung **Check nhà sau khi thu tiền — để chốt ngày công** đưa lối **check nhanh 3–5 phút**.

**Bước 3**: Xem các toà phải kiểm tra trong danh sách việc. Toà đến hạn hiện chữ đỏ **FULL bắt buộc**, để qua hạn thì ghi **FULL quá hạn n ngày**. Ấn **Bắt đầu FULL** để mở phiên **Kiểm tra nhà**. Chưa làm được thì ấn vào tên toà, chọn **Báo vướng** và ghi lý do; hạn vẫn giữ nguyên. Toà chưa đến hạn không nằm trong danh sách này. Công ty chưa đặt hạn FULL bắt buộc thì thấy thêm toà **Nên ghé hôm nay** và **Sắp đến nhịp**.

**Bước 4** *(tuỳ chọn)*: Ấn **Xếp tuyến** để mở **Xếp tuyến hôm nay**: kéo-thả hoặc dùng nút mũi tên đổi thứ tự, **Tối ưu từ vị trí này** (gần nhất + giữ ưu tiên, cần cho phép vị trí), và **Mở Google Maps theo chặng** (tối đa 4 toà/chặng). Toà thiếu GPS được giữ cuối nhóm và mở riêng. Cuối bảng là **Tất cả toà còn lại** kèm hạn FULL từng toà; tiện đường thì ấn **Kiểm tra sớm**. Tuyến được lưu trên tài khoản của bạn.

**Bước 5**: Trong phiên kiểm tra, chụp từng mục bằng camera trong app. Thời gian có mặt tại toà được tính theo giờ thật; cần ít nhất **một ảnh có vị trí trong bán kính toà**. Thiếu ảnh có vị trí, phiên báo **Còn thiếu 1 ảnh có vị trí tại toà** — ra chỗ thoáng chụp thêm một tấm. Ấn **Hoàn tất** khi xong; nếu chưa đủ mục, hệ thống ghi nhận *có mặt* và bạn bổ sung được tới **23:59** cùng ngày (tắt app cũng không mất phiên).

**Bước 6**: Xem khối **Việc của tôi** — các công việc **đang làm** được giao cho bạn. Ấn một dòng, hoặc **Tất cả →** để mở trang [Công việc](/03-quan-ly-van-hanh/cong-viec/). Hoàn thành một việc tại toà đã hoặc sắp đến hạn FULL, màn hình hỏi **Kiểm tra FULL luôn hay để sau?** Chọn một trong hai rồi mới hoàn thành được. Chọn **Kiểm tra FULL luôn** thì xong việc có nút **Bắt đầu kiểm tra FULL**; chọn **Để sau** thì hạn của toà vẫn giữ nguyên. Nếu app báo **việc vừa chuyển sang tòa khác** thì chụp lại ảnh tại toà mới.

**Bước 7**: Kéo xuống **Chuyên cần tháng này**: số tiền đã tích / ngân sách tháng, **Chuỗi n ngày** và số ngày tới mốc kế tiếp, số khiên (miễn phí · tháng-hoàn-hảo · điểm Chủ nhật) và các mốc đã **KHOÁ 🔒**. Tất cả là **TẠM TÍNH**.

::: tip Con đường ngắn nhất để có ngày công
Không cần chờ được giao việc: **kiểm tra nhà là việc mặc định**. Mỗi ngày làm ít nhất một việc thật (kiểm tra nhà / thu tiền kèm check nhà / sửa chữa) là có một ngày công.
:::

::: warning GPS/thiết bị trục trặc
Nếu điện thoại không bắt được vị trí dù đã ra chỗ thoáng, trong phiên kiểm tra ấn nút **GPS/máy trục trặc** (biểu tượng khiên cạnh **Hoàn tất**). Báo cáo được gửi đi và ngày công **chờ người có quyền xem xét** — chưa phải đã được tính.
:::

## Các tính năng khác trên màn hình

| Nút / Khối | Công dụng |
|---|---|
| **Xin phép (còn n)** | Mở ô **Xin nghỉ phép có lương**: chọn **Từ ngày** và **Đến ngày** (nghỉ một ngày thì chọn cùng một ngày), ghi **Lý do** nếu muốn rồi ấn **Gửi đơn**. Một đơn nghỉ được nhiều ngày (tối đa 31 ngày lịch); Chủ nhật và ngày lễ của công ty không tính. Số dư phép phải đủ cho mọi ngày trong đơn, không đủ thì cả đơn không gửi và màn hình báo còn đủ bao nhiêu ngày. Ngày phép được duyệt là ngày trung tính — chuỗi được bắc cầu. |
| **Bắt đầu FULL** | Mở phiên kiểm tra FULL cho toà đến hạn trong danh sách việc. |
| **check nhanh 3–5 phút** | Phiên **check nhanh** sau khi vừa thu tiền tại toà — nhẹ hơn kiểm tra đầy đủ. |
| **Xếp tuyến** | Sắp thứ tự ghé các toà, tối ưu theo vị trí, mở Google Maps theo chặng; xem hạn FULL từng toà và **Kiểm tra sớm**. |
| **Tất cả →** | Mở trang **Công việc** để xem toàn bộ việc được giao. |
| **Tôi đã hiểu** | Xác nhận đã đọc tóm tắt cách tính lương mới (hiện một lần). |
| **Cài đặt** => **Việc của quản lý** | Chỉ chủ công ty và super admin thấy. Mở màn **Cả đội**: công, KPI và việc của từng quản lý. Dùng được trên cả máy tính và điện thoại. |
| **Cài đặt** => **Thời hạn kiểm tra nhà** | Chỉ chủ công ty thấy. Đặt số ngày tối đa giữa hai lần kiểm tra FULL cho từng quản lý, từ 1 tới 30 ngày; chưa đặt thì là 3 ngày. Lưu là áp dụng ngay cho mọi toà người đó phụ trách; rút ngắn thì hạn sớm nhất là ngày làm việc kế tiếp. |

## Tình huống & lỗi thường gặp

| Tình huống | Cách xử lý |
|---|---|
| Màn chỉ hiện khung **Chưa tải được Ngày công, công việc và phiên kiểm tra** | Bấm **Tải lại**. Nếu vẫn lỗi, tài khoản có thể chưa được đưa vào chế độ chấm ngày công (máy chủ trả về chưa có giai đoạn/ngân sách) — báo quản lý kiểm tra. |
| Vẫn báo *Hôm nay chưa có ngày công* dù đã đi làm | Ngày công chỉ chốt khi hoàn tất một phiên kiểm tra đạt chuẩn hoặc hoàn thành một việc thật. Mở **Xếp tuyến**, chọn một toà và ấn **Kiểm tra** hoặc **Kiểm tra sớm**. |
| Đã hoàn tất nhưng chỉ *ghi nhận có mặt* | Phiên còn thiếu mục; bổ sung trước 23:59 cùng ngày từ khung **Đang kiểm tra dở**. |
| Báo thiếu ảnh có vị trí | Ảnh chưa bắt được GPS (thường khi đứng trong nhà/hầm). Chụp thêm một ảnh ở chỗ thoáng; thiết bị hỏng thì dùng **GPS/máy trục trặc**. |
| Không thấy toà nào phải kiểm tra | Chưa toà nào đến hạn FULL, hoặc bạn chưa được giao toà. Xem hạn từng toà trong **Xếp tuyến**. Chủ nhật và ngày lễ danh sách tạm thu gọn. |
| Số tiền thay đổi mỗi ngày | Mọi con số là **TẠM TÍNH**; tiền thật chốt khi khoá sổ cuối tháng. |

![Màn Ngày hôm nay của tôi của demo.chunha ngày 07/10/2026 chỉ hiện khung lỗi Chưa tải được Ngày công, công việc và phiên kiểm tra kèm nút Tải lại](./images/buoc-01-chua-tai-duoc.webp)

::: info Ảnh chụp ngày 07/10/2026
Các tài khoản DEMO (`demo.chunha`, `demo.quanly`) hiện chưa được đưa vào chế độ chấm ngày công nên màn này chỉ hiện khung lỗi như trên; vì vậy trang chưa có ảnh trạng thái bình thường. Nội dung các bước được đối chiếu với mã nguồn bản đang chạy.
:::

## Thử trực tiếp trên sandbox

<SandboxTry account="demo.quanly" app-path="/my-day" app-label="Mở Hôm nay" view-only>

Mở trên điện thoại (hoặc thu nhỏ trình duyệt về khổ điện thoại). Với tài khoản DEMO hiện tại, bạn sẽ thấy khung **Chưa tải được…** và nút **Tải lại** — đó là tình huống "tài khoản chưa vào chế độ chấm ngày công" mô tả ở trên. Không bấm **Xin phép**, **Bắt đầu** hay **Hoàn tất**.

</SandboxTry>

## Quy trình liên quan

- [Việc của tôi (việc cá nhân)](/02-theo-doi-nhanh/viec-ca-nhan/)
- [Công việc & sự cố](/03-quan-ly-van-hanh/cong-viec/)
- [Lương của tôi](/03-quan-ly-van-hanh/luong-cua-toi/)
- [Trang chủ](/02-theo-doi-nhanh/bang-tin/)
- [Thông báo](/02-theo-doi-nhanh/thong-bao/)
