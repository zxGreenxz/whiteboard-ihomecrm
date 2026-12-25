---
title: "Báo cáo tài chính (tổng quan)"
description: "Trang tổng hợp các báo cáo tài chính: chọn đúng báo cáo theo câu hỏi cần trả lời và biết quyền riêng của từng báo cáo."
routes: ["/reports/finance"]
permissions: [{module: reports_finance, action: view}]
viewport: desktop
audience: [chu-nha, ke-toan, quan-ly-toa]
status: published
---

# Báo cáo tài chính

Trang **Báo cáo Tài chính** (`/reports/finance`) là cửa vào chung của các báo cáo tiền, lãi/lỗ, cọc và bàn giao. Mỗi thẻ mở một báo cáo riêng; mỗi báo cáo lại cần một quyền con riêng của module `reports_finance`, nên mở được trang này không có nghĩa là mở được mọi báo cáo.

::: info Điều kiện tiên quyết
- Tài khoản có quyền **Vào trang báo cáo tài chính** (`reports_finance.view`).
- Muốn mở từng báo cáo, cần thêm quyền con tương ứng (xem bảng bên dưới).
:::

## Hướng dẫn từng bước

**Bước 1**: Tại thanh bên trái, ấn **BÁO CÁO** => **Báo cáo tài chính** để mở danh sách báo cáo con, hoặc mở thẳng `/reports/finance`. Trang hiện tiêu đề **Báo cáo Tài chính** và dòng phụ cho biết số loại báo cáo đang hiển thị.

**Bước 2**: Ấn **Xem báo cáo →** trên thẻ cần xem. Nếu tài khoản thiếu quyền con của báo cáo đó, hệ thống không mở báo cáo mà đưa về trang chủ. Nếu chưa tải được danh sách quyền, màn báo **Không tải được quyền** kèm nút **Thử lại** — đây là lỗi tải, không phải bị thu hồi quyền.

## Các thẻ đang hiển thị

Trang hiển thị **5 loại báo cáo**.

| Thẻ | Mở tới | Quyền con cần có |
|---|---|---|
| **Bàn giao tiền & Đối soát sổ** | [Bàn giao tiền & đối soát](/03-quan-ly-van-hanh/ban-giao-doi-soat/) | `handover_report` |
| **Chu kỳ Thu — Bàn giao** | [Chu kỳ Thu — Bàn giao](/04-bao-cao/thu-ban-giao/) | `collection_cycle` |
| **Dòng tiền** | [Dòng tiền](/04-bao-cao/dong-tien/) | `cash_flow` |
| **Báo cáo Lợi Nhuận** | [Báo cáo Lợi Nhuận & chia lợi nhuận cổ đông](/03-quan-ly-van-hanh/chia-loi-nhuan/) | Không chặn ở cửa vào; từng tab bên trong mở theo quyền riêng |
| **Danh sách tiền cọc** | [Danh sách tiền cọc](/04-bao-cao/danh-sach-coc/) | `deposits_report` |

::: tip Thẻ trên trang và mục trên thanh bên khác nhau
Trang tổng hợp luôn hiện đủ các thẻ trên. Danh sách con dưới **Báo cáo tài chính** ở thanh bên thì chỉ hiện mục mà tài khoản có quyền, và **không có** hai mục **Bàn giao tiền & Đối soát sổ** và **Chu kỳ Thu — Bàn giao** — hai báo cáo này mở từ thẻ trên trang (Chu kỳ Thu — Bàn giao còn có nút tắt ở màn Thu tiền).
:::

## Chọn báo cáo đúng câu hỏi

- Muốn biết **tiền thật đã vào/ra sổ quỹ** (chỉ tính phiếu **Đã thu/Đã chi**): dùng **Dòng tiền**.
- Muốn biết **doanh thu, chi phí, lãi/lỗ** theo kỳ: dùng **Báo cáo Lợi Nhuận**. Báo cáo này tính theo tháng phát sinh, gồm cả phiếu **Chưa chi** từ tháng 12/2026, nên số có thể khác số tiền thật đã ra vào sổ quỹ.
- Muốn kiểm tra cọc: ưu tiên màn [Đặt cọc](/03-quan-ly-van-hanh/dat-coc/); **Danh sách tiền cọc** đọc nguồn cọc cũ và có thể rỗng.
- Để xem hạn thanh toán hoặc xử lý khoản khách trả dư, mở [Hoá đơn](/03-quan-ly-van-hanh/hoa-don/).
- Muốn đối chiếu người đi thu và tiền đã nộp: dùng **Chu kỳ Thu — Bàn giao**, rồi kiểm tra **Tồn quỹ** ở màn [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/) để biết số dư chính xác.

::: info Báo cáo cũ đã bỏ
Ba báo cáo **Trung tâm tài chính**, **Phân tích tài chính** và **Sổ quỹ theo ngày** (Tài khoản theo ngày) đã bỏ từ 22/12/2026. Đường dẫn cũ tự chuyển sang báo cáo còn lại — xem [Trung tâm tài chính (đã chuyển)](/04-bao-cao/trung-tam-tai-chinh/), [Phân tích tài chính (đã chuyển)](/04-bao-cao/phan-tich-tai-chinh/) và [Sổ quỹ theo ngày (đã chuyển)](/04-bao-cao/so-quy-ngay/).

Hai báo cáo **Khách nợ tiền** và **Công nợ hợp đồng mới** đã bỏ. Đường dẫn cũ tự chuyển sang màn [Thu tiền](/03-quan-ly-van-hanh/thu-tien-mobile/) — xem [Khách nợ tiền (đã chuyển)](/04-bao-cao/khach-no-tien/) và [Công nợ hợp đồng mới (đã chuyển)](/04-bao-cao/cong-no-hd-moi/).
:::

## Quy trình liên quan

- [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/)
- [Thu chi](/03-quan-ly-van-hanh/thu-chi/)
- [Bàn giao tiền & đối soát](/03-quan-ly-van-hanh/ban-giao-doi-soat/)
