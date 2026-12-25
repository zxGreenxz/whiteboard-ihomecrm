---
title: "Bảng lương quản lý"
description: "Màn Lương & thu nhập: xem cơ cấu quỹ lương của kỳ, thu nhập từng người theo ba nguồn (vận hành, Sale, đồng hành), bảng kê công việc, đơn xin nghỉ, cấu hình người hưởng lương; chốt kỳ rồi lập yêu cầu thanh toán lương."
routes: ["/finance/salary"]
permissions:
  - {module: salary, action: view}
  - {module: salary, action: manage_salary}
  - {module: salary, action: lock}
  - {module: salary, action: unlock}
  - {module: salary, action: distribute}
viewport: desktop
audience: [chu-nha]
captured:
  date: "2026-10-07"
  commit: "81c5a3cdf03740321061db919a40991c772bd4b4"
  account: demo.chunha
status: published
---

# Bảng lương quản lý

Màn **Lương & thu nhập** là nơi chủ nhà tính và trả lương cho nhân viên quản lý vận hành. Số liệu lấy từ dữ liệu thật — ngày công, việc đã hoàn thành, phiếu hoa hồng, lợi nhuận đã chốt, ứng lương và tiền phòng — chứ không gõ tổng tay. Cuối kỳ bạn chốt để đóng băng số, rồi bấm **Chi** để trả lương; tiền ra khỏi sổ quỹ ngay lúc bấm.

::: info Điều kiện tiên quyết
- Mục menu **Tài chính => Bảng lương** hiện khi có quyền `salary.view`. Route `/finance/salary` tự rẽ theo quyền: superadmin hoặc tài khoản có ít nhất một trong `salary.manage_salary`, `salary.lock`, `salary.distribute` thấy màn quản trị; nhân viên đã được cấu hình hưởng lương mà không có các quyền này thấy [Lương của tôi](/03-quan-ly-van-hanh/luong-cua-toi/).
- Từng thao tác kiểm quyền riêng: tab **Cấu hình** (`manage_salary`), **Chốt kỳ** (`lock`), **Mở khoá** (`unlock`), **Trả lương hàng loạt** và **Chi** lương từng người (`distribute`, và bạn phải đang giữ sổ quỹ). Sửa số tiền từng khoản và khoản định kỳ chỉ dành cho chủ công ty/quản trị hệ thống.
- Nhân viên đã có tài khoản — xem [Thêm nhân viên](/01-bat-dau/them-nhan-vien/); đã có sổ quỹ để chi lương — xem [Sổ quỹ & loại thu chi](/01-bat-dau/so-quy-loai-thu-chi/).
- Trên điện thoại, màn tự chuyển sang giao diện tối dạng thẻ dành cho máy nhỏ; hướng dẫn dưới đây theo bản máy tính.
:::

## Hướng dẫn từng bước

**Bước 1**: Vào **Tài chính => Bảng lương**. Thanh đầu trang có bộ chọn **Tháng · Năm** (‹ ›, được nhớ khi tải lại), nhãn trạng thái **Chưa chốt · số tạm tính** hoặc **Đã chốt**, và các nút **Tính lại**, **Trả lương hàng loạt**, **Chốt kỳ ThN** (hoặc **Mở khoá ThN** khi kỳ đã chốt). Bên dưới là năm tab: **Tổng quan kỳ**, **Thu nhập & thanh toán**, **Bảng kê công việc**, **Đơn xin nghỉ**, **Cấu hình**. Khi có từ hai người hưởng lương trở lên, thanh **Xem dưới vai trò** cho phép xem trước đúng màn một nhân viên nhìn thấy.

![Bước 1 - Màn Lương và thu nhập tháng 10/2026 ở tab Tổng quan kỳ, năm ô số và báo cáo Tiền lương được chia thế nào](./images/buoc-01-tong-quan-ky.webp)

Ảnh chụp trước ngày 25/12/2026: ô **Đang chờ chi** trong ảnh nay là ô **Phiếu chưa chi**.

Tab **Tổng quan kỳ** gồm:

- Năm ô số: **Nguồn lương tháng** (phí Quản lý đã công bố giá của các toà, cộng phần chủ cấp thêm), **Tổng lương vận hành**, **Đã trả** (lương đã chi, cộng ứng), **Phiếu chưa chi** (phiếu lương đã lập, sổ quỹ chưa chi) và **Còn phải trả**. Bấm ô **Nguồn lương tháng** để mở hộp **Nguồn lương & khoản định kỳ**.
- **Tiền lương được chia thế nào?** — câu tóm tắt tổng lương so với nguồn lương (vượt hay còn dư), thanh ba nhóm **Lương cứng**, **Thưởng theo công việc**, **Phụ cấp & lương bổ sung**, câu "Cứ 100 đồng trả lương thì…", công tắc **Tách lương bổ sung riêng** và chọn kỳ so sánh.
- **So sánh 3 tháng**, **Từng khoản thay đổi ra sao**, **Mỗi người nhận bao nhiêu** (bấm tên để sang tab Thu nhập).
- **Cần xử lý trước khi chốt** (bấm **Xem ▾**): toà chưa công bố giá phí Quản lý, phiếu hoa hồng đã tính vào lương người khác, phiếu hoa hồng còn ở sổ quỹ mà chưa chi (**HH chưa chi**), lợi nhuận kỳ chưa chốt, lương QL bổ sung đang nhập tay, phiếu lương chưa chi.

**Bước 2**: Khai báo người hưởng lương ở tab **Cấu hình** (cần `manage_salary`).

- Thẻ **Quản lý hưởng lương** → **+ Thêm**: chọn **Nhân viên**, nhập **Biệt danh nội bộ** (dùng khớp tên người nhận trên phiếu hoa hồng), **Chức vụ**, **Lương tháng**, **Phòng nhân viên ở (giá ưu đãi)** (không gán thì dùng số cố định), **Lương trừ tiền phòng của tháng nào** (hiện khi đã gán phòng; **Tháng kế**: lương tháng 11 trừ phòng tháng 12, **Cùng tháng**: lương tháng 11 trừ phòng tháng 11) và **Mục tiêu thu nhập tháng (tuỳ chọn)**.
- Thẻ **Quy tắc thưởng**: **Thưởng mỗi việc sửa chữa** (mức mặc định; mức riêng theo loại việc đặt ở trang Loại công việc), **Thưởng cả ngày nếu có sửa chữa CN/Lễ**, **Thưởng mỗi HĐ làm sau giờ / CN / Lễ**, **Mốc "sau giờ"**, **Ngày nghỉ tính cuối tuần** (Chủ nhật hoặc Thứ 7 + CN), công tắc **Yêu cầu ảnh hoàn thành mới tính thưởng**; bấm **Lưu**.
- Thẻ **Ngày lễ** (**Nạp sẵn lễ VN 2026**, **Thêm ngày**), **Tháng hiển thị cho nhân viên** (bật/tắt từng tháng nhân viên được xem) và **Mục tiêu & KPI** (bản xem trước, chưa cộng vào lương).

![Bước 2 - Tab Cấu hình: thẻ Quản lý hưởng lương có một quản lý fixture, thẻ Quy tắc thưởng với các mức 30.000đ, 20.000đ, 50.000đ và mốc 18:00](./images/buoc-02-cau-hinh.webp)

**Bước 3**: Kiểm thu nhập từng người ở tab **Thu nhập & thanh toán**. Cột trái là **Người nhận** với số **còn phải trả**. Ở giữa, các khoản của người đang chọn chia theo nguồn chịu tiền:

- **Lương vận hành** (quỹ lương vận hành của công ty): lương cứng, thưởng theo việc, khoản định kỳ, thưởng/trừ nhập tay.
- **Hoa hồng & thưởng Sale** (chi phí của toà phát sinh giao dịch): phiếu hoa hồng đã gán cho quản lý.
- **Thu nhập đồng hành** (phần lợi nhuận được phân bổ theo toà): chỉ có khi lợi nhuận toà đã chốt; chưa chốt thì hiện **Lợi nhuận kỳ chưa chốt · Chưa đủ cơ sở** (không phải bằng 0).
- **Ứng & cấn trừ**: các khoản ứng và tiền phòng, trừ vào tiền thực chuyển.

Mỗi khoản có nhãn trạng thái (**Tạm tính**, **Nhập tay**, **Định kỳ**, **Sửa tay**, **Đã chốt**, **Trả qua lương**, **Đã chi từ sổ**, **Chưa chi**…). Bấm tên khoản để mở ngăn **Truy ngược căn cứ**; từ đó có thể **Xem bảng kê công việc**, **Sửa khoản**/**Xoá khoản** (khoản nhập tay), **Sửa số tiền** (chủ công ty, bắt buộc lý do) hoặc **Chuyển sang trả qua lương** cho phiếu hoa hồng chưa chi. Nút **+ Thưởng / trừ** thêm một dòng thưởng hoặc trừ tay.

**Bước 4**: Soi bằng chứng ở tab **Bảng kê công việc**. Lọc theo quản lý, toà, loại dòng (**Việc (sửa chữa)**, **Hợp đồng**, **Thu tiền**, **Ngày CN/Lễ**) và có/không thưởng. Cột gồm Ngày, Quản lý, Loại, Nội dung, Toà / Phòng, Lý do, Cơ bản, +CN/Lễ, +Ngoài giờ, Ảnh, Thưởng; cuối bảng là **Tổng bảng kê (đang lọc)**. Khi kỳ chưa chốt, dòng việc có nút **Không tính** để loại khỏi thưởng (dòng vẫn còn, thưởng về 0đ) và **Tính lại** để đưa lại.

![Bước 4 - Tab Bảng kê công việc tháng 10/2026 của DEMO với bộ lọc và bảng trống](./images/buoc-04-bang-ke.webp)

**Bước 5**: Duyệt đơn nghỉ ở tab **Đơn xin nghỉ** (**Đơn xin nghỉ có lương**): duyệt hoặc từ chối, nhân viên nhận thông báo kết quả. Tài khoản quản trị hệ thống duyệt được cả ngay trên màn **Hôm nay** (mục **Hôm nay** ở menu trái hoặc ô **Hôm nay** trên điện thoại): thẻ **Đơn xin nghỉ chờ duyệt** hiện ở mục Tôi, Cả đội và trang của từng người, bấm thông báo **Xin phép nghỉ có lương** cũng mở thẳng tới đó. Đơn nhiều ngày hiện thành một dòng trên thẻ (ví dụ **Nghỉ 3 ngày: 27/11 → 30/11**): **Duyệt cả 3 ngày** hoặc **Từ chối** áp cho cả đơn, nhân viên nhận một thông báo. Ở tab **Đơn xin nghỉ** mỗi ngày vẫn là một dòng, nên muốn duyệt lẻ từng ngày thì làm ở đó.

**Bước 6**: Chốt kỳ (cần `lock`). Bấm **Chốt kỳ ThN** → hộp **Chốt tháng?** → **Chốt tháng**. Hệ thống tính lần cuối rồi đóng băng toàn bộ bảng lương và bảng kê. Còn phiếu hoa hồng chưa chi mà chưa chọn cách trả thì không chốt được: mở khoản đó bấm **Chuyển sang trả qua lương**, hoặc bấm **Chi** phiếu đó ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/). Sau khi chốt, sửa hay đóng việc cũ không còn ảnh hưởng kỳ này; thanh toán trả đúng số đã chốt, không chọn từng khoản.

::: warning Mở khoá kỳ đã chốt cần cân nhắc
**Mở khoá ThN** (quyền `unlock`) đưa kỳ về tạm tính để sửa; mọi thay đổi việc/HĐ cũ lại ảnh hưởng kỳ này. Nếu đã có phiếu trả lương, hãy kiểm tra lại rồi chốt lại ngay sau khi sửa.
:::

**Bước 7**: Trả lương (cần `distribute`). Ở khung **Trả lương cho …** bên phải tab Thu nhập & thanh toán, kiểm các dòng **Quỹ lương vận hành**, **Chi phí tòa · khoản Sale nguồn**, **Phân bổ lợi nhuận**, **Tổng thu nhập được chọn**, các khoản trừ (**Đã ứng**, **Hoa hồng chi từ sổ thật**, **Đã trả trước đó**, tiền phòng) và **Còn phải trả**. Kiểm **Số tiền chi lần này**, chọn **Chi từ sổ** (sổ bạn đang giữ), **Ngày chi**, thêm ảnh chứng từ, rồi bấm **Chi**. Muốn trả nhiều người một lượt, bấm **Trả lương hàng loạt**, chọn sổ và ngày chung, thêm ảnh rồi bấm **Chi**.

- Trả làm nhiều đợt thì sửa **Số tiền chi lần này** cho nhỏ hơn rồi bấm **Chi** từng lần. Mỗi lần là một phiếu lương, không tính vào KQKD.
- Người còn **phiếu lương chưa chi** từ trước thì chưa trả tiếp được (trả hàng loạt cũng bỏ qua người này). Bấm **Chi** hoặc **Huỷ** phiếu đó ngay tại màn, rồi trả tiếp.
- Đổi **Lương trừ tiền phòng của tháng nào** chỉ tính lại các kỳ chưa chốt và chưa trả. Kỳ đầu tiên sau khi đổi có thể trừ lại hoá đơn kỳ trước đã trừ, hoặc bỏ sót một tháng, nên kiểm trước khi trả.
- Tiền phòng: nếu đã gán phòng và tháng được trừ có hoá đơn phòng (mặc định tháng kế, đổi ở thẻ **Quản lý hưởng lương**), phần tiền phòng được trừ thẳng vào hoá đơn, không chuyển khoản; nếu chưa có hoá đơn thì trừ theo mức cố định trong cấu hình.

::: danger Bấm Chi là tiền ra khỏi sổ quỹ ngay
Kiểm người nhận, số tiền, sổ và ngày trước khi bấm. Chi nhầm sổ hoặc nhầm ngày thì **Hoàn tác** phiếu đó ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/); trả nhầm người hoặc nhầm số thì **Huỷ**. Bảng lương tự tính lại số đã trả, và tiền phòng đã trừ vào lương cũng được trả về hoá đơn khi huỷ.
:::

::: info Hai cách tính lương theo kỳ
Hệ thống có cách tính cũ và cách tính v5 (lương cứng theo chuyên cần, thưởng chuỗi cộng song song với thưởng việc). Khi v5 được bật, nó chỉ áp cho các kỳ từ mốc hiệu lực trở đi; kỳ trước mốc vẫn tính theo cách cũ, và kỳ đã chốt luôn giữ số đã đóng băng. Vì vậy nhãn khoản (ví dụ **Lương cứng · chuyên cần**) có thể khác nhau giữa các tháng.
:::

## Các tính năng khác trên màn hình

| Nút / Khu vực | Công dụng |
| --- | --- |
| **Tính lại** | Đọc lại số tạm tính của kỳ chưa chốt |
| Hộp **Nguồn lương & khoản định kỳ** | Tab **Nguồn lương**: phí Quản lý theo giá công bố từng toà, **+ Công bố giá phí Quản lý** (mở màn **Phí cố định**), phần **Chủ công ty cấp thêm** (chỉ chủ công ty/quản trị xem chi tiết). Tab **Khoản định kỳ**: khoản tự vào lương mỗi kỳ theo phiên bản, sửa mức/ngừng phải ghi lý do |
| **Xem dưới vai trò** | Xem trước màn tự xem của từng nhân viên |
| Ô **Phiếu chưa chi** | Phiếu lương đã lập từ trước mà sổ quỹ chưa chi. Bấm để mở đúng người, rồi **Chi** hoặc **Huỷ** |
| **Cần xử lý trước khi chốt** | Danh sách việc nên xử lý trước khi chốt kỳ, mỗi dòng có nút dẫn tới nơi xử lý |
| **Sửa số tiền** | Chủ công ty ghi đè số máy tính của một khoản, bắt buộc lý do; có **Bỏ sửa tay** |

## Tình huống & lỗi thường gặp

| Tình huống | Nguyên nhân & cách xử lý |
| --- | --- |
| Hiện **Chưa có quản lý hưởng lương** | Chưa khai người hưởng lương; vào tab **Cấu hình** → **+ Thêm** |
| Ô **Nguồn lương tháng** bằng 0, câu tóm tắt "chưa có nguồn lương để so sánh" | Các toà chưa công bố giá phí Quản lý cho tháng; mở ô Nguồn lương tháng để xem toà nào thiếu |
| Nhân viên làm nhiều việc nhưng không thấy thưởng | Kiểm loại việc, mức thưởng, ảnh (nếu bật yêu cầu ảnh) và cờ **Không tính** ở Bảng kê |
| **Hoa hồng** không cộng vào lương | Phiếu hoa hồng phải được gán quản lý (ô QL trên phiếu) hoặc tên người nhận khớp biệt danh; phiếu chưa chi ở sổ quỹ cần **Chuyển sang trả qua lương** nếu muốn trả qua lương |
| Không chốt được lương, báo **Hoa hồng chưa chi** | Còn phiếu hoa hồng ở sổ quỹ mà chưa chi. Mở khoản đó trong bảng lương → **Chuyển sang trả qua lương**, hoặc sang **Thu chi** bấm **Chi**. Làm được cả khi lợi nhuận tháng đó đã chốt |
| Khoản hoa hồng hiện gạch ngang **Đã tính cho người khác** | Phiếu đó đã vào lương kỳ này của quản lý khác; nếu sai người thì mở chốt lương người kia rồi chốt lại |
| **Thu nhập đồng hành** "Chưa đủ cơ sở" | Lợi nhuận toà chưa chốt; xem [Chia lợi nhuận](/03-quan-ly-van-hanh/chia-loi-nhuan/) |
| Nút trả lương ghi **Còn phiếu chưa chi** | Người này còn phiếu lương chưa chi; **Chi** hoặc **Huỷ** phiếu đó trước |
| Báo bạn không giữ sổ quỹ nào nên chưa chi lương được | Nhờ người giữ sổ trả lương, hoặc nhờ chủ công ty giao sổ cho bạn ở [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/) |
| Nút ghi **Không còn tiền phải trả** | Thực nhận đã được trả đủ hoặc các khoản đã chọn bằng 0 |
| Bảng lương ghi còn phiếu lương nhưng quỹ chưa giảm | Phiếu còn **Chưa chi**; bấm **Chi** ngay trên bảng lương hoặc ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/) (thẻ **Chưa chi**) |
| Không thấy nút **Chốt kỳ** / **Trả lương hàng loạt** / tab **Cấu hình** | Thiếu quyền `lock` / `distribute` / `manage_salary` |

## Thử trực tiếp trên sandbox

<SandboxTry account="demo.chunha" app-path="/finance/salary" app-label="Mở màn Lương & thu nhập" fixtures="DEMO 07/10/2026: 1 quản lý fixture lương 8.000.000đ, kỳ 10/2026 chưa chốt, bảng kê trống, chưa có phí Quản lý công bố giá" view-only>

**Bài tập chỉ xem**

1. Mở màn, đọc năm ô số và báo cáo **Tiền lương được chia thế nào?** ở tab **Tổng quan kỳ**.
2. Sang **Thu nhập & thanh toán**, bấm tên một khoản để xem **Truy ngược căn cứ** rồi đóng. **Không** bấm **Chi**.
3. Sang **Bảng kê công việc** và **Cấu hình** để xem bộ lọc, quy tắc thưởng. **Không** bấm **Lưu**, **Chốt kỳ** hay **Trả lương hàng loạt**.

**Kết quả mong đợi**

- Giao diện khớp các tab, nhãn và nút như bài mô tả.
- Không có phiếu chi lương, cấu hình hay trạng thái chốt nào bị tạo/đổi.

</SandboxTry>

## Quy trình liên quan

- [Lương của tôi](/03-quan-ly-van-hanh/luong-cua-toi/) — màn tự xem của nhân viên, cùng nguồn số với màn này.
- [Thêm nhân viên](/01-bat-dau/them-nhan-vien/) — tạo tài khoản trước khi khai hưởng lương.
- [Việc của tôi](/02-theo-doi-nhanh/viec-cua-toi/) — việc hoàn thành là nguồn thưởng trong bảng kê.
- [Thu chi](/03-quan-ly-van-hanh/thu-chi/) — chi, hoàn tác, huỷ phiếu lương, ứng lương, phiếu hoa hồng.
- [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/) — sổ chi lương.
- [Chia lợi nhuận](/03-quan-ly-van-hanh/chia-loi-nhuan/) — nguồn của Thu nhập đồng hành.
- [Hoá đơn](/03-quan-ly-van-hanh/hoa-don/) — hoá đơn phòng ở của nhân viên dùng để cấn trừ.
