---
title: "Chia lợi nhuận cổ đông"
description: "Xem báo cáo doanh thu – chi phí, khai cổ đông và tỷ lệ theo toà, chốt lợi nhuận tháng theo từng nhà, xử lý phần chưa phân bổ rồi lập phiếu chi lợi nhuận cho cổ đông."
routes: ["/reports/finance/profit-distribution"]
permissions:
  - {module: reports_finance, action: profit_distribution}
  - {module: shareholder_profit, action: view}
viewport: desktop
audience: [chu-nha, co-dong]
captured:
  date: "2026-10-07"
  commit: "81c5a3cdf03740321061db919a40991c772bd4b4"
  account: demo.chunha
status: published
---

# Chia lợi nhuận cổ đông

Trang **Báo cáo Lợi Nhuận** gom báo cáo doanh thu – chi phí và toàn bộ nghiệp vụ chia lợi nhuận cổ đông vào một chỗ: khai tỷ lệ góp vốn theo toà, chốt lợi nhuận tháng theo từng nhà, trừ lương điều hành, quyết định phần chưa phân bổ và theo dõi số đã chi/còn phải trả cho từng cổ đông.

Route chuẩn là `/reports/finance/profit-distribution`. Các địa chỉ cũ `/finance/shareholder-profit`, `/reports/finance/shareholder-profit` và `/report/finance-by-month` **chỉ chuyển hướng** về trang này, không còn màn riêng.

::: info Điều kiện tiên quyết
- Mục menu **Báo cáo tài chính => Báo cáo Lợi Nhuận** (và ô **BC Lợi Nhuận** ở màn hình chính) hiện khi tài khoản có quyền `reports_finance.profit_distribution`.
- Tab **Tổng quan** (quản lý) cần `shareholder_profit.view`; **Chốt LN tháng** cần quyền chốt (`lock`) hoặc mở khoá (`unlock`) ở đúng tổ chức; **Cổ đông & tỷ lệ** cần `manage_shareholders`; **Chi lợi nhuận** cần `distribute`; **Chi lương điều hành** cần `pay_manager`.
- Thu/chi của tháng đã được rà soát và các sổ quỹ đã chốt hết tháng ở [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/); xem [Quy trình chốt tháng](/01-bat-dau/quy-trinh-chot-thang/).
- Dùng **máy tính**: bản điện thoại chỉ có các tab **BC Thu Chi**, **Tổng quan**, **Của tôi**, không có tab chốt và cấu hình.
:::

## Hướng dẫn từng bước

**Bước 1**: Vào **Báo cáo tài chính => Báo cáo Lợi Nhuận**. Dải xanh đầu trang hiện các tab theo quyền của bạn: **BC Doanh Thu Chi Phí** (doanh thu, chi phí, lợi nhuận theo phòng/khoản trong tháng) và **Tổng quan**.

![Bước 1 - Trang Báo cáo Lợi Nhuận mở ở tab BC Doanh Thu Chi Phí, có tab Tổng quan bên cạnh](./images/buoc-01-man-hinh.webp)

**Bước 2**: Các tab quản trị hiện sẵn theo quyền của bạn: **Chốt LN tháng** khi được chốt/mở chốt lợi nhuận, **Cổ đông & tỷ lệ** khi được quản lý cổ đông. Quản lý điều hành luôn thấy tab **Lương của tôi** (trên điện thoại là tab **Lương** ở thanh dưới). Không thấy tab nào thì hỏi người quản trị cấp quyền.

**Bước 3**: Mở tab **Cổ đông & tỷ lệ** để kiểm tra cổ đông, tỷ lệ theo toà và quản lý điều hành. Dải trên cùng đếm **Cổ đông**, **Quản lý điều hành**, **Tòa nhà** và **Tỷ lệ gán đủ 100%**. Dùng **+ Thêm cổ đông** để gán tài khoản đăng nhập và chọn toà kèm tỷ lệ; dùng **+ Thêm quản lý** để khai quy tắc **Lương điều hành** — khoản này bị trừ khỏi lợi nhuận từng nhà **trước** khi chia cho cổ đông.

![Bước 3 - Tab Cổ đông và tỷ lệ của DEMO chưa có cổ đông và quản lý điều hành, có nút Thêm cổ đông và Thêm quản lý](./images/buoc-02-co-dong-ty-le.webp)

**Bước 4**: Trong báo cáo, chọn đúng tháng rồi bấm **Chốt lợi nhuận tháng**. Màn chốt mở ở kiểu **Từng nhà**: bên trái là danh sách nhà kèm trạng thái, bên phải là nhà đang mở. Trên điện thoại, bấm một nhà để mở và bấm mũi tên để về danh sách.

| Trạng thái | Nghĩa là |
|---|---|
| **Phải xử lý** | Còn phiếu thu chưa bấm **Thu**, phiếu chi đang cần rà, hoặc thiếu nhà chung nhóm lương. Chưa chốt được |
| **Cần đối chiếu** | Còn mục có thể làm sai lợi nhuận. Sửa cho đúng hoặc xác nhận giữ nguyên |
| **Chờ …** | Nhà này đã xong, đang chờ nhà chung lương điều hành |
| **Chưa kiểm đủ** | Máy không đọc được một phần số liệu. Bạn tự đối chiếu phần đó rồi mới chốt |
| **Chốt được** | Không còn mục nào cản |
| **Đã chốt** | Phiếu của tháng này đang khoá. Có thêm nhãn **Số đã đổi** nếu nguồn đổi sau lúc chốt |

Vừa sửa phiếu xong thì bấm **Tải lại và kiểm tra lại**.

**Quỹ sau lương = LN tự tính + Điều chỉnh − Lương điều hành**; phần cổ đông nhận = Quỹ sau lương × tỷ lệ của họ ở nhà đó.

**Bảng số** ở góc phải là bảng đủ mọi nhà: doanh thu, chi phí, điều chỉnh, lương, tỷ lệ và phần giữ lại. Dùng bảng này khi cần so các nhà với nhau, chọn riêng vài nhà, hoặc **Đặt lại**.

![Bước 4 - Bảng số tháng 10/2026: dải KPI, cảnh báo sổ quỹ chưa chốt và tháng chưa kết thúc, bảng lợi nhuận theo nhà có ô tick](./images/buoc-03-chot-ln-thang.webp)

Trên màn chốt có thể xuất hiện các cảnh báo:

- **Còn N sổ quỹ chưa chốt hết tháng** — chỉ nhắc, không chặn. Hộp chia sổ theo việc của ai: **Bạn chốt được ngay** (bấm tên sổ để sang Sổ quỹ), **Chờ BẠN ký**, **Chờ người khác ký**, **Chờ người giữ sổ đề nghị**, **Chưa có người ký** (gán một người vai trò Kế toán toàn tổ chức).
- **Tháng chưa kết thúc** — chốt giữa tháng thì mọi phiếu ghi sau đó của nhà đã chốt bị khoá; nên đợi qua ngày cuối tháng.
- **Số đã chốt không còn khớp nguồn hiện tại** / nhãn **Đã lệch nguồn**, **Cũ** — dữ liệu thu chi, hạng mục, tỷ lệ hoặc cấu hình lương đã đổi sau lần chốt.

**Bước 5**: Xử lý từng mục của nhà. Mỗi mục ghi **Máy thấy** gì, **Ảnh hưởng** tới lợi nhuận thế nào, **Cách xử lý** theo bước và nút mở đúng phiếu, hoá đơn, hợp đồng. Có ba nhóm:

- **Phải xử lý trước**: còn mục này thì chưa chốt được, không có nút bỏ qua.
- **Có thể làm sai lợi nhuận**: thiếu hoặc trùng chi cố định, chi định kỳ, tiền thuê, hoa hồng, thanh lý, hoá đơn đã sửa. Sửa cho đúng, hoặc bấm nút xác nhận như **Tháng này không có khoản này** nếu số đã đúng.
- **Nên biết, không cản chốt**: công nợ, công tơ chưa có chỉ số, nhà chưa khai tỷ lệ cổ đông.

Mỗi lần xác nhận được lưu kèm tên và giờ, hôm sau mở lại vẫn còn. Số liệu của mục đó đổi thì máy bắt xem lại. Bấm **Mở lại mục này** nếu xác nhận nhầm.

::: tip Phần chưa chia vào Quỹ lợi nhuận
Phần % chưa gán cổ đông tự ghi vào Quỹ lợi nhuận của tháng, không phải chọn cách xử lý.
:::

**Bước 6**: Chốt nhà. Nhà đã xong thì bấm **Chốt** kèm tên nhà ở chân màn, hoặc **Chốt N nhà đã xong** ở trên cùng để chốt một lượt. Hộp xác nhận ghi số tiền, các mục đang giữ nguyên và điều nên biết; đọc xong rồi bấm chốt lần nữa.

- Server tính lại trên **toàn tháng** nhưng chỉ ghi những nhà ghi trong hộp xác nhận; nhà khác giữ nguyên và phiếu của chúng vẫn sửa được.
- Sau khi chốt, **mọi phiếu có ngày trong tháng** của các nhà đó bị khoá với mọi người, kể cả chủ công ty — gồm cả phiếu thu tiền của hoá đơn tháng đó dù phiếu mang ngày tháng sau. Riêng phiếu **Chưa chi** từ tháng 12/2026 vẫn **Chi**, **Hoàn tác** và thêm ảnh được, vì khoản đó đã tính vào lợi nhuận của tháng; chỉ không sửa số tiền, toà, hạng mục và không huỷ được.
- Phiếu **Chưa chi** không cản chốt từ tháng 12/2026: máy đã trừ khoản đó vào lợi nhuận tháng phát sinh. Chỉ còn hai loại cản: phiếu thu còn **Chờ thu** và phiếu chi máy ghi **cần rà** (nghi trùng). Lỗi nêu rõ mã phiếu cần xử lý.
- Nếu source hash đổi giữa lúc xem và lúc ghi, server từ chối để bạn tải preview mới.

::: warning Nhà dùng chung một quy tắc lương điều hành phải chốt cùng lúc
Quy tắc lương kiểu `TOTAL_GROUP` chia một khoản cho cả nhóm nhà theo lợi nhuận từng nhà. Nhà đã xong mà nhà chung nhóm chưa xong thì hiện **Chờ …**; xong cả nhóm thì nút chốt ghi đủ tên các nhà. Ở **Bảng số**, tick một nhà thì cả nhóm được tick theo. Server chặn chốt nửa nhóm bằng thông báo **"Lương điều hành … phải chốt cùng lúc"**.
:::

**Bước 7**: Chốt lại khi nguồn thay đổi. Mở nhà có nhãn **Số đã đổi**, xem các mục bên dưới, bấm **Chốt lại**, nhập **Lý do chốt lại** rồi xác nhận. Chốt lại tạo bản mới; lịch sử cũ vẫn giữ. Ở **Bảng số**, vùng chọn **không được lẫn** nhà đã chốt với nhà chưa chốt.

**Bước 8**: Mở khoá hoặc đặt lại khi cần sửa phiếu (cần quyền `unlock`). Ở kiểu **Từng nhà**, nút **Mở khoá** nằm dưới nhà đã chốt. Ở **Bảng số**, hai nút dưới đây chạy trên đúng những nhà đang tick:

- **Mở khoá N nhà đã chọn** — mở để sửa, lập hoặc huỷ phiếu có ngày trong tháng của những nhà đó. Bắt buộc ghi **Lý do mở khoá** 8–1000 ký tự; lý do được lưu cùng người mở. Phần đã phân bổ cho cổ đông và lương điều hành của những nhà này **bị xoá**, bản chốt về Nháp — sửa xong phải chốt lại.
- **Đặt lại N nhà đã chọn** — bỏ snapshot hiện tại để chốt mới từ đầu, cần lý do 8–1000 ký tự. Khi tháng còn snapshot trên **toà ảo hoặc toà đã xoá**, màn hình báo đỏ và nút đổi thành **Đặt lại cả tháng (gồm dòng legacy)**.

::: danger Mở khoá xoá phần đã phân bổ
Mở khoá không chỉ "cho sửa phiếu": nó xoá phân bổ cổ đông và lương điều hành của các nhà đó. Đặt lại vẫn giữ lịch sử revision để kiểm toán, nhưng server kiểm trạng thái **toàn tháng** trước khi ghi — nếu ai đó vừa chốt hoặc mở khoá nhà khác, thao tác bị từ chối để bạn tải lại.
:::

**Bước 9**: Chi lợi nhuận cho cổ đông. Mở tab **Tổng quan**: dải KPI hiện **Tổng LN đã chốt (luỹ kế)**, **Tổng được chia cổ đông**, **Đã ứng / đã chia**, **Còn phải trả**; bên dưới là biểu đồ theo tháng, theo nhà và bảng **Theo cổ đông (luỹ kế)** (Được chia / Đã ứng / Còn lại). Bấm **+ Chi lợi nhuận** (hoặc nút **Chi** trên dòng cổ đông), điền cổ đông, số tiền, sổ quỹ, ngày, ghi chú. Bạn đang giữ sổ đó và đủ quyền thì thêm ảnh chứng từ rồi bấm **Chi**: máy lập phiếu và chi luôn. Không giữ sổ thì bấm **Lập phiếu**, phiếu nằm ở **Chưa chi** chờ chủ công ty bấm **Chi**. Nút **+ Chi lương điều hành** ở thẻ **Lương điều hành (luỹ kế)** dùng hộp tương tự và cần quyền `pay_manager`.

![Bước 9 - Tab Tổng quan với các KPI luỹ kế, biểu đồ theo tháng và nút Chi lợi nhuận; DEMO chưa có cổ đông nên số đều 0](./images/buoc-04-tong-quan.webp)

::: danger Đã chốt chưa phải là đã chi tiền
Chốt/phân bổ chỉ xác định phần **được chia**. Tiền chỉ ra khỏi sổ quỹ khi phiếu chi lợi nhuận là **Đã chi**. Phiếu **chi lợi nhuận cổ đông**, **tạm ứng lợi nhuận** và **lương điều hành** phải do **chủ công ty** bấm **Chi**, từ đúng sổ đã chọn lúc lập; xem phiếu ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/). Chi hỏng giữa chừng thì hộp hiện nút **Chi phiếu này**: bấm nút đó, đừng lập phiếu mới. Phiếu chi lợi nhuận nằm trên toà ảo **Chung** và không tính lại vào KQKD, tránh trừ lợi nhuận hai lần.
:::

## Các tính năng khác trên màn hình

| Khu vực / Nút | Công dụng |
|---|---|
| Tab **BC Doanh Thu Chi Phí** | Doanh thu, chi phí, lợi nhuận theo tháng; lọc toà, phòng, Thu & Chi; công tắc **Kỳ phân bổ**, **Chỉ KQKD**; chip cảnh báo phòng thiếu hoá đơn/phòng trống; bấm số phòng để xem vòng đời hợp đồng trong năm |
| Tab **Tổng quan** | Số luỹ kế đã chốt, được chia, đã ứng/đã chia, còn phải trả theo cổ đông và lương điều hành |
| Tab **Chốt LN tháng** • | Preview nguồn, điều chỉnh có dấu, phần chưa phân bổ, chốt/chốt lại/mở khoá/đặt lại theo nhà |
| Tab **Cổ đông & tỷ lệ** • | Thêm/sửa/xoá cổ đông, tỷ lệ theo toà, quản lý điều hành và quy tắc lương điều hành |
| Tab **Lương của tôi** • | Quản lý điều hành đang đăng nhập tự xem phần lương điều hành của mình |
| Tab **Tổng quan** (cổ đông) | Cổ đông có quyền báo cáo nhưng không quản trị chỉ thấy phần lợi nhuận của chính mình |
| **Tải lại và kiểm tra lại** | Đọc lại số liệu, trạng thái chốt và dò lại các mục của từng nhà |
| **Bỏ chỉnh sửa** (Bảng số) | Bỏ vùng chọn và điều chỉnh đang nhập, quay về gợi ý mặc định |
| **Source hash** | Mã nguồn của preview, dùng để chặn chốt trên dữ liệu đã đổi |

## Tình huống & lỗi thường gặp

| Tình huống | Nguyên nhân & cách xử lý |
|---|---|
| Không thấy tab Chốt LN tháng / Cổ đông & tỷ lệ | Dùng máy tính và nhấp nhanh 3 lần biểu tượng bên trái tiêu đề. Vẫn không hiện thì tài khoản thiếu quyền `lock`/`unlock`/`manage_shareholders` |
| Không thấy mục Báo cáo Lợi Nhuận ở menu | Thiếu `reports_finance.profit_distribution`; vẫn có thể mở trực tiếp route nếu có quyền `shareholder_profit` |
| Báo **Chọn tổ chức cần thao tác** | Tài khoản có quyền ở nhiều tổ chức; chọn đúng tổ chức ở ô đầu thanh công cụ |
| Nút **Chốt** của một nhà bị mờ | Đọc dòng chữ cạnh nút: nhà còn mục phải làm, đang chờ nhà chung nhóm lương, hoặc máy đang kiểm tra |
| Đã xác nhận mà mục hiện lại | Số liệu của mục đó đã đổi sau lần xác nhận. Mở ra xem rồi xác nhận lại |
| Báo **Còn N phiếu chờ duyệt trong tháng … của toà …** | Câu này liệt kê các phiếu cản chốt. Mở từng phiếu ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/): phiếu thu thì bấm **Thu** hoặc **Huỷ**, phiếu chi đang cần rà thì **Chi** hoặc **Huỷ**, rồi chốt lại |
| Nút Chốt báo vùng chọn đang lẫn | Đang tick cả nhà đã chốt lẫn chưa chốt; tách thành hai lượt |
| Sau khi chốt không sửa được phiếu của tháng | Đúng thiết kế; dùng **Mở khoá N nhà đã chọn** (mất phần đã phân bổ, phải chốt lại) |
| Báo **Tháng còn snapshot của toà đã xoá hoặc toà ảo** | Bấm **Đặt lại cả tháng (gồm dòng legacy)** rồi chốt lại |
| Điều chỉnh bị từ chối | Số khác 0 phải có lý do |
| Đã lập phiếu nhưng sổ quỹ chưa giảm | Phiếu còn **Chưa chi**. Chủ công ty mở phiếu ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/) và bấm **Chi** |
| Nút **Chi** mờ, báo tiền chia lợi nhuận phải do chủ công ty bấm Chi | Đúng luật. Nhờ chủ công ty bấm **Chi** phiếu đó |
| **Còn phải trả** âm | Đã chi cho cổ đông nhiều hơn phần được chia luỹ kế; rà phiếu chi ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/) |

## Thử trực tiếp trên sandbox

<SandboxTry account="demo.chunha" app-path="/reports/finance/profit-distribution" app-label="Mở Báo cáo Lợi Nhuận" fixtures="DEMO 07/10/2026: 4 toà, chưa có cổ đông và quản lý điều hành; tháng 10/2026 chưa chốt, còn 1 sổ quỹ chưa chốt" view-only>

**Bài tập chỉ xem**

1. Mở trang, đọc tab **BC Doanh Thu Chi Phí** và **Tổng quan**.
2. Nhấp nhanh 3 lần biểu tượng bên trái tiêu đề để hiện **Chốt LN tháng** và **Cổ đông & tỷ lệ**.
3. Ở **Chốt LN tháng**, xem dải KPI, cảnh báo sổ quỹ/tháng chưa kết thúc và các cột của bảng. **Không** bấm **Chốt N nhà đã chọn**, **Mở khoá** hay **Đặt lại**.
4. Ở **Cổ đông & tỷ lệ**, xem nơi thêm cổ đông và quản lý điều hành rồi đóng, không lưu.

**Kết quả mong đợi**

- Thấy đúng các tab, nhãn KPI và cột như bài mô tả.
- Không có dữ liệu DEMO nào bị chốt, sửa hoặc ghi phiếu.

</SandboxTry>

## Quy trình liên quan

- [Quy trình chốt tháng](/01-bat-dau/quy-trinh-chot-thang/) — rà số vận hành trước khi chốt lợi nhuận.
- [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/) — chốt sổ từng tháng trước khi chốt lợi nhuận.
- [Thu chi](/03-quan-ly-van-hanh/thu-chi/) — chi phiếu lợi nhuận và lương điều hành, xử lý phiếu cản chốt tháng.
- [Bảng lương](/03-quan-ly-van-hanh/bang-luong/) — cột **Thu nhập đồng hành** lấy phần lợi nhuận đã chốt.
- [Ví cá nhân](/03-quan-ly-van-hanh/vi-ca-nhan/) — sổ cá nhân, tách khỏi lợi nhuận doanh nghiệp.
