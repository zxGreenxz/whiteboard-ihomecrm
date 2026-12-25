---
title: "Báo cáo: Tỷ lệ chi phí"
description: "So chi theo hạng mục với tổng phiếu thu theo tháng, toà và nhóm hạng mục; không gồm phiếu Chưa chi và Chờ thu."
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

Màn **Tỉ lệ chi phí / Doanh thu** so chi phí theo nhóm hạng mục với tổng thu, theo từng tháng. Báo cáo tính phiếu **Đã chi**, **Đã thu** và bút toán **Ghi nhận nội bộ**; phiếu **Chưa chi** và **Chờ thu** chưa được tính. Đây không phải biên lợi nhuận.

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

Snapshot DEMO ngày 07/10/2026 (05/2026–10/2026, tất cả toà, tất cả nhóm): **Tổng chi phí** 2.005.000 đ, **Tổng doanh thu** 2.000.000 đ, **Tỉ lệ TB** 100,0%, **Tháng đỉnh** 2026-08 (100,0%). Tháng 08 có 2.000.000 đ phiếu thu và 2.000.000 đ chi hạng mục “Hoàn tiền phòng thanh lý” (nhóm **(Chưa phân nhóm)**); tháng 09 có 5.000 đ chi nhóm **Bảo Trì Tòa Nhà** nhưng không có thu nên tỉ lệ hiện “—”.

## Mẫu số: “Doanh thu” = tổng phiếu thu

Báo cáo tải đầy đủ (có phân trang) các phiếu:

- Loại **thu**, là **Đã thu** hoặc **Ghi nhận nội bộ**, chưa huỷ.
- **Ngày phiếu** trong khoảng; đúng toà nếu đã chọn toà.

Mỗi tháng cộng **tổng tiền phiếu**. Đây là tổng phiếu thu theo ngày phiếu: không đọc hoá đơn, và có thể gồm cả tiền cọc hoặc khoản thu không phải doanh thu kinh doanh.

::: warning Mô tả trên thẻ “Tổng doanh thu” chưa đúng
Thẻ **Tổng doanh thu** ghi “Doanh thu ghi nhận trên hóa đơn đã duyệt”, nhưng số thực tế là tổng **phiếu thu**, không lấy từ hoá đơn. Bút toán nội bộ cũng được cộng, nên con số này có thể khác tiền **Đã thu** trong sổ quỹ.
:::

## Tử số: chi theo hạng mục của phiếu chi

Báo cáo tải đầy đủ phiếu **chi** là **Đã chi** hoặc **Ghi nhận nội bộ**, chưa huỷ, trong khoảng ngày/toà, rồi xét từng dòng hạng mục:

- Chỉ dòng có loại thu chi kiểu **chi**; số tiền lấy từ **từng dòng hạng mục**, không lấy tổng phiếu.
- Nhóm = nhóm (category) của loại thu chi; loại không có nhóm vào **(Chưa phân nhóm)**.
- Mọi loại chi đều được tính, kể cả khoản hoàn tiền cho khách (như ví dụ DEMO tháng 08).
- Chọn một nhóm hạng mục chỉ lọc phần chi; mẫu số tổng thu giữ nguyên.

::: danger Phiếu Chưa chi chưa nằm trong báo cáo này
Khoản đã lập phiếu nhưng còn **Chưa chi** chỉ vào báo cáo sau khi người giữ sổ bấm **Chi**, theo ngày của phiếu. Vì vậy số chi ở đây có thể thấp hơn chi phí trong [Báo cáo Lợi Nhuận](/03-quan-ly-van-hanh/chia-loi-nhuan/), nơi đã tính cả phiếu Chưa chi từ tháng 12/2026. Phiếu cũ duyệt trước ngày 25/12/2026 mà chưa chi vẫn được cộng. Khi cần số tiền thật đã ra/vào sổ quỹ, dùng [Dòng tiền](/04-bao-cao/dong-tien/).
:::

## Cách tính và hiển thị

| Thành phần | Ý nghĩa |
|---|---|
| **Tổng chi phí** | Tổng chi của khoảng ngày (dòng phụ ghi nhóm đang lọc hoặc “Tất cả nhóm”). |
| **Tổng doanh thu** | Tổng phiếu thu của khoảng ngày. |
| **Tỉ lệ TB** | Trung bình cộng tỉ lệ của các tháng có thu > 0 — không phải tổng chi / tổng thu cả kỳ. |
| **Tháng đỉnh** | Tháng có tỉ lệ cao nhất, kèm %. |
| Biểu đồ **Chi phí & tỉ lệ % so doanh thu theo tháng** | Cột chồng chi theo nhóm (trục trái) + đường **Tỉ lệ %** (trục phải); tháng thu = 0 không nối đường. |
| Biểu đồ **Phân bổ theo loại hạng mục** | Tổng chi theo từng loại hạng mục trong cả khoảng. |
| Bảng **Chi tiết theo tháng** | **Tháng**, **Doanh thu**, từng nhóm hạng mục, **Tổng chi**, **Tỉ lệ %**. |

Tỉ lệ tháng = tổng chi tháng / tổng thu tháng × 100; tháng không có thu hiện “—”. Màu cột **Tỉ lệ %**: dưới 25% xanh, 25% đến dưới 50% vàng, từ 50% đỏ — chỉ là ngưỡng hiển thị.

## Tình huống & lỗi thường gặp

| Tình huống | Nguyên nhân & cách xử lý |
|---|---|
| Số khác [Dòng tiền](/04-bao-cao/dong-tien/) | Dòng tiền tính theo ngày tiền ra vào sổ; báo cáo này tính theo ngày phiếu và có cả bút toán nội bộ. |
| Số khác [Báo cáo Lợi Nhuận](/03-quan-ly-van-hanh/chia-loi-nhuan/) | Phiếu thu có cọc làm mẫu số tăng, trong khi báo cáo lợi nhuận loại cọc; hoàn tiền khách được tính là chi ở đây. |
| Phiếu vừa lập không vào báo cáo | Phiếu còn **Chưa chi** hoặc **Chờ thu**. Bấm **Chi** hoặc **Thu** ở [Thu chi](/03-quan-ly-van-hanh/thu-chi/) thì phiếu vào báo cáo. |
| Tỉ lệ hiện “—” | Tháng đó không có phiếu thu. |

## Quy trình liên quan

- [Thu chi](/03-quan-ly-van-hanh/thu-chi/)
- [Sổ quỹ & loại thu chi](/01-bat-dau/so-quy-loai-thu-chi/)
- [Dòng tiền](/04-bao-cao/dong-tien/)
- [Báo cáo Lợi Nhuận](/03-quan-ly-van-hanh/chia-loi-nhuan/)
