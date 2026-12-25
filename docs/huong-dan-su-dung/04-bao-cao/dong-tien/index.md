---
title: "Báo cáo: Dòng tiền"
description: "Theo dõi tiền thật vào/ra sổ quỹ (bút toán đã ghi sổ) theo tháng và quý trong năm, và phân biệt dòng tiền với doanh thu, chi phí, lợi nhuận."
routes: ["/reports/finance/cash-flow"]
permissions: [{module: reports_finance, action: cash_flow}]
viewport: desktop
audience: [chu-nha, ke-toan, quan-ly-toa]
captured:
  date: "2026-10-07"
  commit: "81c5a3cdf03740321061db919a40991c772bd4b4"
  account: demo.chunha
status: published
---

# Báo cáo: Dòng tiền

Báo cáo **Dòng tiền** cộng các bút toán đã ghi sổ vào/ra sổ quỹ theo từng tháng và quý của một năm, rồi hiện **Thu vào**, **Chi ra** và **Chênh lệch**. Chỉ phiếu **Đã thu/Đã chi** mới được tính; phiếu còn **Chờ thu** hoặc **Chưa chi** không làm thay đổi số.

::: info Điều kiện tiên quyết
- Tài khoản có quyền **Báo cáo Dòng tiền** (`reports_finance.cash_flow`).
- Số chỉ cộng các sổ quỹ mà tài khoản được phép xem số dư.
:::

## Hướng dẫn từng bước

**Bước 1**: Tại thanh bên trái, ấn **Báo cáo tài chính** => **Dòng tiền**. Chọn **Năm** (năm hiện tại và 4 năm trước) và **Tòa nhà** (**Tất cả tòa nhà** hoặc một toà).

Khung **Biểu đồ dòng tiền thu chi thực tế** vẽ 12 cột tháng (TH1…TH12). Ba nút **Thu vào**, **Chi ra**, **Chênh lệch** ở góc phải bật/tắt từng chuỗi trên biểu đồ.

![Bước 1 - Báo cáo Dòng tiền năm 2026, tất cả tòa nhà: biểu đồ có cột Thu vào và Chênh lệch ở tháng 9, ba nút Thu vào, Chi ra, Chênh lệch đang bật](./images/buoc-01-man-hinh.webp)

**Bước 2**: Cuộn xuống bảng **Bảng thu chi theo tháng và quý**. Nửa trái là tổng theo quý (I–IV), nửa phải là từng tháng; dòng cuối **Cả năm** là tổng năm.

![Bước 2 - Bảng thu chi theo tháng và quý năm 2026: quý III và tháng 9 có 42.090.000 ₫ ở cột Doanh thu, 95.000 ₫ ở cột Chi phí, 41.995.000 ₫ ở cột Lợi nhuận; dòng Cả năm cùng số](./images/buoc-02-bang-thang-quy.webp)

::: warning Tên cột của bảng dễ gây hiểu nhầm
Bảng dùng tiêu đề **Doanh thu / Chi phí / Lợi nhuận**, nhưng số trong đó vẫn là **Thu vào / Chi ra / Chênh lệch** của dòng tiền — cùng nguồn với biểu đồ. Đây **không** phải doanh thu, chi phí hay lợi nhuận kinh doanh: tiền cọc nhận vào cũng nằm trong cột "Doanh thu" của bảng này. Muốn xem lãi/lỗ, dùng [Báo cáo Lợi Nhuận](/03-quan-ly-van-hanh/chia-loi-nhuan/).
:::

Ảnh chụp ngày 07/10/2026 (DEMO, năm 2026, tất cả toà): chỉ tháng 9 có phát sinh — thu vào 42.090.000 ₫, chi ra 95.000 ₫, chênh lệch 41.995.000 ₫; các tháng khác bằng 0 ₫.

## Nguồn số

- Cộng các bút toán ghi sổ và bút toán đảo chiều theo dấu tiền: dấu tăng vào **Thu vào**, dấu giảm vào **Chi ra**.
- Xếp vào tháng theo **ngày ghi sổ**, không theo kỳ áp dụng của hoá đơn.
- Không coi một phiếu **Chưa chi** là tiền đã di chuyển.

## Cách đọc đúng

- **Thu vào** là tiền làm tăng sổ quỹ.
- **Chi ra** là tiền làm giảm sổ quỹ.
- **Chênh lệch** là dòng tiền ròng trong tháng/quý/năm.
- Đây không phải báo cáo doanh thu, chi phí hay lợi nhuận.

::: warning Chuyển nội bộ và sổ nội bộ
Báo cáo cộng mọi sổ quỹ được phép xem; không có ô chọn sổ. Một lần chuyển tiền nội bộ giữa hai sổ hiện ở cả hai phía nên có thể làm tổng thu/chi phình lên dù tiền toàn tổ chức không đổi. Muốn xem riêng một sổ, mở [Thu chi](/03-quan-ly-van-hanh/thu-chi/) và lọc theo **sổ quỹ**.
:::

## So với Báo cáo Lợi Nhuận

[Báo cáo Lợi Nhuận](/03-quan-ly-van-hanh/chia-loi-nhuan/) đo lãi/lỗ theo tháng phát sinh và loại cọc; từ tháng 12/2026 tính cả phiếu **Chưa chi**. Báo cáo Dòng tiền trả lời **tiền đã thật sự vào/ra sổ khi nào**; Báo cáo Lợi Nhuận trả lời **doanh thu, chi phí thuộc kỳ nào**. Hai con số không bắt buộc bằng nhau.

## Tình huống & lỗi thường gặp

| Tình huống | Nguyên nhân & cách xử lý |
|---|---|
| Đã lập phiếu nhưng tháng vẫn 0 ₫ | Phiếu còn **Chờ thu** hoặc **Chưa chi**, tiền chưa qua sổ quỹ. Người giữ sổ bấm **Thu** hoặc **Chi** ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/). |
| Lợi nhuận tháng đã trừ mà Dòng tiền chưa trừ | Đúng luật: phiếu **Chưa chi** trừ vào lợi nhuận tháng phát sinh, còn Dòng tiền tính theo ngày bấm **Chi**. |
| Tổng thu cao hơn doanh thu ở Báo cáo Lợi Nhuận | Dòng tiền gồm cả cọc và chuyển nội bộ; Báo cáo Lợi Nhuận loại cọc. |
| Chọn một toà thì số giảm mạnh | Lọc toà dựa trên toà ghi trên phiếu; bút toán không gắn phiếu có toà sẽ không vào khi lọc theo toà. |

## Quy trình liên quan

- [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/)
- [Thu chi](/03-quan-ly-van-hanh/thu-chi/)
- [Báo cáo Lợi Nhuận](/03-quan-ly-van-hanh/chia-loi-nhuan/)
- [Bàn giao tiền & đối soát](/03-quan-ly-van-hanh/ban-giao-doi-soat/)
