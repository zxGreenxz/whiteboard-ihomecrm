---
title: "Quy trình: Chốt tháng tài chính"
description: "Năm chặng khép sổ cuối tháng: rà phiếu của tháng, chốt sổ quỹ hai bên ký, xem kết quả kinh doanh, chốt lợi nhuận theo từng nhà và chia cổ đông, chốt kỳ lương và trả lương."
routes: []
permissions: []
viewport: desktop
audience: [chu-nha, ke-toan]
captured:
  date: "2026-10-07"
  commit: "81c5a3cdf03740321061db919a40991c772bd4b4"
  account: demo.chunha
status: published
---

# Quy trình: Chốt tháng tài chính

Cuối mỗi tháng, chủ nhà hoặc kế toán khép sổ theo một trình tự cố định: **rà phiếu của tháng => chốt sổ quỹ => xem kết quả kinh doanh => chốt lợi nhuận theo từng nhà và chia cổ đông => chốt kỳ lương và trả lương**. Thứ tự này có lý do: lợi nhuận chỉ đúng khi mọi khoản của tháng đã có phiếu; phần **Thu nhập đồng hành** trong lương chỉ có số khi lợi nhuận toà đã chốt.

Xuyên suốt trang này, nhớ ba mức khác nhau: **Chưa chi** (phiếu đã lập, tiền còn trong sổ quỹ), **Đã thu / Đã chi** (tiền đã vào hoặc ra sổ quỹ), và **đã chốt** (số bị khoá).

::: tip Từ tháng 12/2026: phiếu chưa chi không cản chốt tháng
Phiếu **Chưa chi** đã trừ vào lợi nhuận của tháng nó phát sinh, dù tiền trả ở tháng sau. Vì vậy bạn không phải chi hết phiếu mới chốt được lợi nhuận. Sổ quỹ chỉ trừ ở ngày bấm **Chi**.
:::

::: info Điều kiện tiên quyết
- Quyền theo từng chặng: xem và chi phiếu ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/); **Đề nghị chốt & bàn giao quỹ** / **Xác nhận nhận bàn giao** (sổ quỹ); `reports_finance.profit_distribution` và `shareholder_profit.lock/unlock/manage_shareholders/distribute` (lợi nhuận); `salary.lock/unlock/distribute/manage_salary` (lương). Không suy quyền từ tên vai trò.
- Trong tháng đã thu tiền, ghi thu/chi và bàn giao đầy đủ — xem [Quy trình: Chu kỳ thu tiền hàng tháng](/01-bat-dau/quy-trinh-thu-tien/) và [Quy trình: Bàn giao & đối soát](/01-bat-dau/quy-trinh-ban-giao/).
- Đã khai **cổ đông & tỷ lệ** theo toà (nếu chia lợi nhuận) và **quản lý hưởng lương** (nếu trả lương) — cấu hình ngay trong màn ở Bước 4 và Bước 5.
- Dùng **máy tính**: bản điện thoại của Báo cáo Lợi Nhuận không có tab chốt và cấu hình.
:::

## Bản đồ chốt tháng

```mermaid
flowchart TD
  A["1 · Rà phiếu của tháng<br/>Thu chi: phiếu Chờ thu, phiếu cần rà"] -->|"đủ phiếu, không còn phiếu cản chốt"| R["2 · Chốt sổ quỹ (Sổ quỹ)<br/>Chốt sổ & bàn giao quỹ → người khác Ký nhận & khoá kỳ"]
  R -->|"tiền trong sổ khớp thực tế"| P["3 · Xem KQKD<br/>tab BC Doanh Thu Chi Phí"]
  P --> L["4 · Chốt LN tháng (theo từng nhà)<br/>Chốt N nhà đã chọn → phân bổ cổ đông<br/>Tổng quan → Chi lợi nhuận"]
  L -->|"LN toà đã chốt → Thu nhập đồng hành có số"| S["5 · Lương & thu nhập<br/>Chốt kỳ ThN → Chi lương"]
  S --> E(["Tháng đã khép:<br/>sổ đã khoá · lợi nhuận đã chốt · lương đã chi"])
```

## Hướng dẫn từng bước

**Bước 1**: **Rà phiếu của tháng.** Mở [Thu chi](/03-quan-ly-van-hanh/thu-chi/), lọc đúng tháng, rồi làm ba việc:

1. **Đủ phiếu chưa?** Khoản nào của tháng chưa có phiếu thì lập ngay, dù chưa trả tiền. Phiếu nằm ở **Chưa chi** vẫn được tính vào lợi nhuận tháng. Khoản phát sinh ngoài đời ghi nhanh được ở [Ví cá nhân](/03-quan-ly-van-hanh/vi-ca-nhan/), chọn **Công ty**.
2. **Phiếu nào thừa?** Xem thẻ **Chưa chi**. Phiếu trùng hoặc không có thật thì bấm **Huỷ** và ghi lý do, vì nó đang làm lợi nhuận thấp đi.
3. **Phiếu nào cản chốt?** Phiếu thu còn **Chờ thu** thì bấm **Thu** hoặc **Huỷ**. Phiếu chi có ghi chú **cần rà trước khi chi** (nghi trùng) thì xem lại: đúng thì **Chi**, trùng thì **Huỷ**.

::: warning Còn phiếu cản thì nhà đó không chốt được lợi nhuận
Ở Bước 4, máy từ chối chốt nhà còn phiếu thu **Chờ thu** hoặc phiếu chi **cần rà** trong tháng, và nêu mã phiếu. Dọn ở Bước 1 để khỏi bị chặn. Các tháng trước 12/2026 theo luật cũ: phiếu chi chưa chi cũng cản chốt.
:::

**Bước 2**: **Chốt sổ quỹ.** Mọi tiền mặt đã thu được nộp qua **Bàn giao tiền mặt** (hai phía xác nhận). Sau đó người giữ sổ vào **Tài chính => Sổ quỹ**, bấm biểu tượng ổ khoá **Chốt sổ & bàn giao quỹ**: **Bước 1/3** kiểm tra sổ, **Bước 2/3** nhập **Số tiền thực đếm trong két** (sổ ngân hàng: số dư sao kê) và chọn **Người nhận bàn giao (sẽ ký xác nhận)**, **Bước 3/3** gõ **CHOT SO** → **Gửi đề nghị chốt sổ**. Người nhận bấm **Xem & ký nhận**, đếm lại rồi **Ký nhận & khoá kỳ**; biên bản in được ở `/finance/cashbooks/closure/<số biên bản>`. Chi tiết: [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/) và [Quy trình: Bàn giao & đối soát](/01-bat-dau/quy-trinh-ban-giao/).

::: danger Chốt sổ là khoá VĨNH VIỄN, cần hai người
Sau khi người nhận ký, mọi phiếu có ngày ≤ ngày chốt **không sửa, huỷ hay xoá được nữa** — không ai mở lại được, kể cả chủ. Sai sót sau đó xử lý bằng phiếu điều chỉnh ở kỳ hiện tại. Người ký phải **khác** người đề nghị; sổ chỉ một mình bạn dính tới sẽ báo chưa có người ký — gán một người vai trò **Kế toán** toàn tổ chức để ký.
:::

::: info "Chốt số" ở báo cáo Bàn giao tiền & Đối soát sổ không khoá sổ
Nút **Chốt số** trên báo cáo [Bàn giao tiền & đối soát](/03-quan-ly-van-hanh/ban-giao-doi-soat/) chỉ ghi một mốc so sánh số đếm với số hệ thống. Khoá kỳ chỉ làm bằng **Chốt sổ & bàn giao quỹ** ở Sổ quỹ.
:::

**Bước 3**: **Xem kết quả kinh doanh (chưa ghi gì).** Mở **Báo cáo tài chính => Báo cáo Lợi Nhuận**, tab **BC Doanh Thu Chi Phí** — doanh thu, chi phí, lợi nhuận theo phòng/khoản trong tháng; công tắc **Kỳ phân bổ** và **Chỉ KQKD**.

Rà riêng các khoản không thuộc KQKD (tiền cọc, chuyển nội bộ…), phiếu chưa chi và các ngoại lệ thanh lý trước khi sang Bước 4.

**Bước 4**: **Chốt lợi nhuận theo từng nhà và chia cổ đông.** Ở trang **Báo cáo Lợi Nhuận**, tab **Chốt LN tháng** và **Cổ đông & tỷ lệ** mặc định ẩn — nhấp nhanh **3 lần** vào biểu tượng tròn bên trái tiêu đề **Báo cáo Lợi Nhuận** để hiện (tab ẩn có dấu **•**). Chi tiết: [Chia lợi nhuận cổ đông](/03-quan-ly-van-hanh/chia-loi-nhuan/).

1. Tab **Cổ đông & tỷ lệ**: kiểm cổ đông, tỷ lệ theo toà (**Tỷ lệ gán đủ 100%**) và quy tắc **Lương điều hành** (trừ khỏi lợi nhuận từng nhà trước khi chia).
2. Tab **Chốt LN tháng**: chọn tổ chức, tháng, năm; bấm **Tải lại số nguồn** nếu vừa sửa phiếu. Đọc dải KPI (**Kỳ chốt**, **Tổng quỹ sau lương**, **Đã phân bổ cổ đông**, **Chưa phân bổ**, **Source hash**) và bảng **Lợi nhuận theo nhà** (**Quỹ sau lương = LN tự tính + Điều chỉnh − Lương điều hành**).
3. Với nhà có tỷ lệ cổ đông dưới 100%, chọn **Giữ lại lợi nhuận** hoặc **Chuyển kỳ sau** cho **Phần chưa phân bổ**, kèm lý do.
4. Tick các nhà muốn chốt, bấm **Chốt N nhà đã chọn** rồi xác nhận **Chốt N nhà**. Chốt là **theo từng nhà**: nhà không tick giữ nguyên và phiếu của chúng vẫn sửa được.
5. Tab **Tổng quan**: bấm **+ Chi lợi nhuận** (hoặc **Chi** trên dòng cổ đông), chọn cổ đông, số tiền, sổ quỹ, ngày. Bạn là chủ công ty và đang giữ sổ đó thì thêm ảnh rồi bấm **Chi**, tiền ra khỏi sổ ngay. Không giữ sổ thì bấm **Lập phiếu**, phiếu nằm ở **Chưa chi**.

::: danger Chốt LN khoá mọi phiếu trong tháng của nhà đó
Sau khi chốt, **mọi phiếu có ngày trong tháng** của các nhà đã chốt bị khoá với mọi người, kể cả chủ công ty — gồm cả phiếu thu tiền của hoá đơn tháng đó dù phiếu mang ngày tháng sau. Riêng phiếu **Chưa chi** từ tháng 12/2026 thì vẫn **Chi**, **Hoàn tác** và thêm ảnh được, chỉ không sửa số tiền và không huỷ được. Muốn sửa phải **Mở khoá N nhà đã chọn** (cần lý do), và mở khoá **xoá phần đã phân bổ** cho cổ đông và lương điều hành của các nhà đó — sửa xong phải chốt lại. Vì vậy hãy chốt **sau khi hết tháng**; tab có cảnh báo **Tháng chưa kết thúc** và **Còn N sổ quỹ chưa chốt hết tháng** nhưng không chặn.
:::

::: warning Lập phiếu chi lợi nhuận chưa phải tiền đã ra
Phiếu chi lợi nhuận phải do **chủ công ty** bấm **Chi**, từ đúng sổ đã chọn lúc lập. Tiền chỉ ra khỏi quỹ khi phiếu là **Đã chi**. Phiếu chi lợi nhuận nằm trên toà ảo **Chung** và không tính lại vào KQKD.
:::

**Bước 5**: **Chốt kỳ lương và trả lương.** Vào **Tài chính => Bảng lương** (màn **Lương & thu nhập**). Chi tiết: [Bảng lương quản lý](/03-quan-ly-van-hanh/bang-luong/).

1. Tab **Tổng quan kỳ**: đọc năm ô số và mục **Cần xử lý trước khi chốt** (toà chưa công bố giá phí Quản lý, phiếu hoa hồng chưa chi, **lợi nhuận kỳ chưa chốt**, phiếu lương chưa chi…).
2. Tab **Thu nhập & thanh toán**: kiểm từng người theo bốn nhóm **Lương vận hành**, **Hoa hồng & thưởng Sale**, **Thu nhập đồng hành** (chỉ có số khi lợi nhuận toà đã chốt ở Bước 4; chưa chốt thì hiện **Chưa đủ cơ sở**), **Ứng & cấn trừ**. Tab **Bảng kê công việc** để soi bằng chứng thưởng.
3. Bấm **Chốt kỳ ThN** (ví dụ **Chốt kỳ Th10**) → **Chốt tháng**: hệ thống tính lần cuối rồi đóng băng bảng lương cùng bảng kê. Còn phiếu hoa hồng chưa chọn cách trả thì không chốt được: mở khoản đó chọn **Chuyển sang trả qua lương**, hoặc bấm **Chi** phiếu đó ở Thu chi.
4. Ở khung **Trả lương cho …**, chọn **Chi từ sổ**, **Ngày chi**, thêm ảnh rồi bấm **Chi**; hoặc **Trả lương hàng loạt** → **Chi**.

::: danger Bấm Chi là tiền ra khỏi sổ quỹ ngay
Kiểm số tiền, sổ và ngày trước khi bấm. Phiếu lương không tính vào KQKD. Tiền phòng nhân viên ở được trừ thẳng vào hoá đơn phòng nếu tháng được trừ đã có hoá đơn (mặc định là tháng kế: lương tháng 11 trừ phòng tháng 12). Chi nhầm thì **Hoàn tác** hoặc **Huỷ** phiếu đó ở Thu chi, bảng lương tự tính lại. Muốn sửa kỳ đã chốt dùng **Mở khoá ThN** (quyền `unlock`) rồi chốt lại ngay.
:::

::: tip Lương điều hành khác lương quản lý
**Lương điều hành** khai ở tab **Cổ đông & tỷ lệ** của Báo cáo Lợi Nhuận và bị **trừ khỏi lợi nhuận trước khi chia cổ đông** (chi bằng **+ Chi lương điều hành** ở tab Tổng quan). **Lương quản lý vận hành** tính ở màn **Lương & thu nhập** theo ngày công, công việc, hoa hồng. Hai màn, hai loại phiếu chi khác nhau.
:::

## Các màn trong chuỗi

| Màn hình | Vai trò & chứng từ sinh ra |
| --- | --- |
| [Thu chi](/03-quan-ly-van-hanh/thu-chi/) | Chi, hoàn tác, huỷ phiếu; thẻ **Chưa chi** gom các khoản còn phải trả. |
| [Ví cá nhân](/03-quan-ly-van-hanh/vi-ca-nhan/) | Chọn **Công ty** để ghi phiếu thu/chi từ câu gõ, giọng nói, ảnh bill. |
| [Chi phí theo tòa](/05-cai-dat/chi-phi-theo-toa/) | Đặt trước số chi mỗi tháng theo toà và hạng mục; chi vượt thì máy nhắc. |
| [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/) | **Chốt sổ & bàn giao quỹ** hai bên ký, khoá kỳ vĩnh viễn, biên bản in được. |
| [Bàn giao tiền & đối soát](/03-quan-ly-van-hanh/ban-giao-doi-soat/) | Báo cáo còn phải nộp theo sổ; **Chốt số** không khoá. |
| [Chia lợi nhuận cổ đông](/03-quan-ly-van-hanh/chia-loi-nhuan/) | **Chốt LN tháng** theo nhà, phân bổ cổ đông, **Chi lợi nhuận**, lương điều hành. |
| [Bảng lương quản lý](/03-quan-ly-van-hanh/bang-luong/) · [Lương của tôi](/03-quan-ly-van-hanh/luong-cua-toi/) | **Chốt kỳ**, rồi **Chi** lương từng người hoặc hàng loạt; nhân viên tự xem lương. |

## Tình huống & lỗi thường gặp

| Tình huống | Nguyên nhân & cách xử lý |
| --- | --- |
| Không thấy tab **Chốt LN tháng** / **Cổ đông & tỷ lệ** | Dùng máy tính, nhấp nhanh 3 lần biểu tượng bên trái tiêu đề. Vẫn không hiện thì thiếu quyền `lock`/`unlock`/`manage_shareholders`. |
| Chốt báo **Còn N phiếu chờ duyệt trong tháng … của toà …** | Câu này nói các phiếu cản chốt, sau mỗi mã có ghi loại. Mở phiếu ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/): phiếu thu thì bấm **Thu** hoặc **Huỷ**, phiếu chi đang cần rà thì **Chi** hoặc **Huỷ**. Xong chốt lại. |
| Nút xác nhận chốt bị khoá vì phần lợi nhuận còn dư | Chọn **Giữ lại lợi nhuận** / **Chuyển kỳ sau** và nhập lý do cho từng nhà còn dư, hoặc bỏ tick nhà đó. |
| Nút chốt báo vùng chọn đang lẫn | Đang tick cả nhà đã chốt lẫn chưa chốt; chốt và **Chốt lại N nhà đã chọn** làm hai lượt. |
| Nhà báo **Cũ** / **Đã lệch nguồn** | Dữ liệu phiếu, tỷ lệ hoặc lương đã đổi sau lần chốt. Tick nhà đó, **Chốt lại N nhà đã chọn** với lý do. |
| Thu/sửa phiếu báo lợi nhuận tháng **đã chốt** | Nhà đó đã chốt lợi nhuận tháng này. Lập điều chỉnh ở tháng hiện tại, hoặc **Mở khoá** (mất phần đã phân bổ, phải chốt lại). |
| **Thu nhập đồng hành** ghi **Chưa đủ cơ sở** | Lợi nhuận toà chưa chốt; quay lại Bước 4. |
| Đã lập phiếu chi lợi nhuận nhưng quỹ chưa giảm | Phiếu còn **Chưa chi**. Chủ công ty mở phiếu ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/) và bấm **Chi**. |
| Lợi nhuận tháng đã trừ mà sổ quỹ chưa trừ | Đúng luật từ tháng 12/2026: lợi nhuận tính theo tháng phát sinh, sổ quỹ trừ ở ngày bấm **Chi**. |
| Không ký được chốt sổ vì sổ đã thay đổi | Có phiếu mới ghi sổ sau lúc đề nghị. Huỷ đề nghị, hai bên đếm lại. |

## Thử trực tiếp trên sandbox

<SandboxTry account="demo.chunha" app-path="/reports/finance/profit-distribution" app-label="Mở Báo cáo Lợi Nhuận" fixtures="Snapshot 07/10/2026: 4 toà, chưa có cổ đông và quản lý điều hành; tháng 10/2026 chưa chốt, còn 1 sổ quỹ chưa chốt; Lương & thu nhập có 1 quản lý fixture, kỳ 10/2026 chưa chốt." view-only>

Đây là chế độ **chỉ xem** — đi mắt theo chuỗi chốt tháng, không khoá hay ghi tiền:

1. **KQKD:** đọc tab **BC Doanh Thu Chi Phí** và **Tổng quan**.
2. **Chốt LN tháng:** nhấp nhanh 3 lần biểu tượng bên trái tiêu đề; ở tab **Chốt LN tháng** đọc dải KPI, cảnh báo **Tháng chưa kết thúc** / sổ quỹ chưa chốt và các cột của bảng. **Không** bấm **Chốt N nhà đã chọn**, **Mở khoá** hay **Đặt lại**.
3. **Sổ quỹ:** mở [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/), mở hộp **Chốt sổ & bàn giao quỹ** tới Bước 2/3 rồi đóng — không gõ **CHOT SO**.
4. **Lương:** mở [Bảng lương quản lý](/03-quan-ly-van-hanh/bang-luong/), đọc mục **Cần xử lý trước khi chốt** và nhóm **Thu nhập đồng hành**. **Không** bấm **Chốt kỳ** hay **Chi**.

Kết quả mong đợi: bạn dựng được chuỗi **rà phiếu => chốt sổ => xem KQKD => chốt LN theo nhà => chốt kỳ lương** và hiểu vì sao phải chốt lợi nhuận trước khi chốt lương.

:::tip
[Ví cá nhân](/03-quan-ly-van-hanh/vi-ca-nhan/) là sổ riêng, không dùng số của ví để bù vào sổ quỹ hay KQKD công ty.
:::

</SandboxTry>

## Quy trình liên quan

- [Quy trình: Bàn giao & đối soát](/01-bat-dau/quy-trinh-ban-giao/) — nộp tiền và chốt sổ trước khi khép tháng.
- [Thu chi](/03-quan-ly-van-hanh/thu-chi/) · [Ví cá nhân](/03-quan-ly-van-hanh/vi-ca-nhan/) — đưa đủ phiếu của tháng vào sổ.
- [Chi phí theo tòa](/05-cai-dat/chi-phi-theo-toa/) — số cam kết và mức nhắc theo hạng mục.
- [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/) — chốt sổ & bàn giao quỹ.
- [Chia lợi nhuận cổ đông](/03-quan-ly-van-hanh/chia-loi-nhuan/) — chốt LN tháng theo nhà, chia cổ đông.
- [Bảng lương quản lý](/03-quan-ly-van-hanh/bang-luong/) · [Lương của tôi](/03-quan-ly-van-hanh/luong-cua-toi/) — chốt kỳ và trả lương.
- [Quy trình: Chu kỳ thu tiền hàng tháng](/01-bat-dau/quy-trinh-thu-tien/) — bảo đảm tiền đã vào sổ trước khi khép tháng.
- [Quy trình: Thanh lý hợp đồng](/01-bat-dau/quy-trinh-thanh-ly/) — doanh thu thanh lý vào lợi nhuận tháng.
