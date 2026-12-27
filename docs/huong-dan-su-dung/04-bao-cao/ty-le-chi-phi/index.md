---
title: "Báo cáo: Tỷ lệ chi phí"
description: "So chi phí theo hạng mục với doanh thu theo tháng, toà và nhóm hạng mục; cùng số với Báo cáo Lợi Nhuận."
routes: ["/reports/real-estate/expense-ratio"]
permissions: [{module: reports_real_estate, action: expense_ratio}]
viewport: desktop
audience: [chu-nha, ke-toan, quan-ly-toa]
captured:
  date: "2026-10-07"
  commit: "81c5a3cdf03740321061db919a40991c772bd4b4"
  account: demo.chunha
status: published
---

# Báo cáo: Tỷ lệ chi phí

Màn **Tỉ lệ chi phí / Doanh thu** so chi phí theo nhóm hạng mục với doanh thu, theo từng tháng. Doanh thu và chi phí lấy cùng nguồn với [Báo cáo Lợi Nhuận](/03-quan-ly-van-hanh/chia-loi-nhuan/).

::: info Điều kiện tiên quyết
- Quyền **Báo cáo Tỉ lệ chi phí** (`reports_real_estate.expense_ratio`).
:::

## Hướng dẫn từng bước

**Bước 1**: Tại menu bên trái, ấn **Báo cáo bất động sản** => thẻ **Tỉ lệ chi phí / Doanh thu** => **Xem báo cáo →**. Mặc định báo cáo xem **6 tháng** (từ đầu tháng cách đây 5 tháng đến cuối tháng hiện tại).

![Bước 1 - Báo cáo Tỉ lệ chi phí / Doanh thu: bốn thẻ số, bộ lọc toà, nhóm hạng mục, khoảng ngày 01/05/2026 - 31/10/2026 và biểu đồ chi phí theo tháng](./images/buoc-01-man-hinh.webp)

**Bước 2**: Dùng khung **Bộ lọc**: chọn toà ở **Tất cả toà nhà** (có cả toà ảo gom thu chi chung), nhóm hạng mục chi ở **Tất cả nhóm**, và khoảng ngày. Dù chọn ngày giữa tháng, báo cáo luôn kéo về trọn tháng (đầu tháng đến cuối tháng).

**Bước 3**: Kéo xuống để xem biểu đồ **Phân bổ theo loại hạng mục** và bảng **Chi tiết theo tháng**.

![Bước 3 - Biểu đồ Phân bổ theo loại hạng mục và bảng Chi tiết theo tháng với cột Doanh thu, từng nhóm hạng mục, Tổng chi, Tỉ lệ %](./images/buoc-02-chi-tiet-thang.webp)

**Bước 4**: Ấn **Xuất báo cáo** để lấy file `ti-le-chi-phi-doanh-thu` (Excel/CSV): mỗi tháng một dòng với doanh thu, tổng chi, tỉ lệ % và từng nhóm hạng mục.

## Số lấy từ đâu

- Doanh thu và chi phí tính theo **tháng phát sinh** của từng khoản, như Báo cáo Lợi Nhuận. Tiền nhà trả hôm nay cho tháng trước nằm ở tháng trước.
- Tiền cọc, tiền hoàn cọc và tiền chuyển giữa các sổ không phải doanh thu hay chi phí nên không tính.
- Hạng mục hạn chế (lương, chia lợi nhuận) chỉ tính cho người có quyền xem.
- Loại không có nhóm vào **(Chưa phân nhóm)**. Chọn một nhóm chỉ lọc phần chi; doanh thu giữ nguyên.

Khi cần số tiền thật đã ra vào sổ quỹ, dùng [Dòng tiền](/04-bao-cao/dong-tien/).

## Cách tính và hiển thị

| Thành phần | Ý nghĩa |
|---|---|
| **Tổng chi phí** | Tổng chi của khoảng ngày (dòng phụ ghi nhóm đang lọc hoặc “Tất cả nhóm”). |
| **Tổng doanh thu** | Tổng doanh thu của khoảng ngày. |
| **Tỉ lệ TB** | Trung bình cộng tỉ lệ của các tháng có doanh thu — không phải tổng chi / tổng thu cả kỳ. |
| **Tháng đỉnh** | Tháng có tỉ lệ cao nhất, kèm %. |
| Biểu đồ **Chi phí & tỉ lệ % so doanh thu theo tháng** | Cột chồng chi theo nhóm (trục trái) + đường **Tỉ lệ %** (trục phải); tháng không có doanh thu không nối đường. |
| Biểu đồ **Phân bổ theo loại hạng mục** | Tổng chi theo từng loại hạng mục trong cả khoảng. |
| Bảng **Chi tiết theo tháng** | **Tháng**, **Doanh thu**, từng nhóm hạng mục, **Tổng chi**, **Tỉ lệ %**. |

Tỉ lệ tháng = tổng chi tháng / doanh thu tháng × 100; tháng không có doanh thu hiện “—”. Màu cột **Tỉ lệ %**: dưới 25% xanh, 25% đến dưới 50% vàng, từ 50% đỏ — chỉ là ngưỡng hiển thị.

## Tình huống & lỗi thường gặp

| Tình huống | Nguyên nhân & cách xử lý |
|---|---|
| Số khác [Dòng tiền](/04-bao-cao/dong-tien/) | Dòng tiền tính theo ngày tiền ra vào sổ; báo cáo này tính theo tháng phát sinh và bỏ tiền cọc. |
| Số thấp hơn [Báo cáo Lợi Nhuận](/03-quan-ly-van-hanh/chia-loi-nhuan/) | Bạn không có quyền xem hạng mục hạn chế (lương, chia lợi nhuận). |
| Tỉ lệ hiện “—” | Tháng đó không có doanh thu. |

## Quy trình liên quan

- [Thu chi](/03-quan-ly-van-hanh/thu-chi/)
- [Sổ quỹ & loại thu chi](/01-bat-dau/so-quy-loai-thu-chi/)
- [Dòng tiền](/04-bao-cao/dong-tien/)
- [Báo cáo Lợi Nhuận](/03-quan-ly-van-hanh/chia-loi-nhuan/)
