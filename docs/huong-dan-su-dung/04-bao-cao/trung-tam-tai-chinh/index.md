---
title: "Trung tâm tài chính (đã chuyển)"
description: "Trang Trung tâm tài chính đã bỏ; đường dẫn cũ chuyển sang Báo cáo Lợi Nhuận hoặc Dòng tiền theo quyền."
kind: redirect
lifecycle: current
sidebar: false
routes: ["/reports/finance/business-performance"]
redirect_to: "/reports/finance/profit-distribution"
permissions: [{module: reports_finance, action: profit_distribution}, {module: shareholder_profit, action: view_building_totals}]
viewport: desktop
audience: [chu-nha, ke-toan, quan-ly-toa]
captured:
  date: "2026-12-22"
  commit: "381b06deb"
  account: demo.chunha
status: published
---

# Trung tâm tài chính (đã chuyển)

Trang **Trung tâm tài chính** đã bỏ từ ngày 22/12/2026. Đường dẫn cũ tự chuyển sang **Báo cáo Lợi Nhuận** (`/reports/finance/profit-distribution`) khi tài khoản có cả quyền báo cáo lợi nhuận (`reports_finance.profit_distribution`) và quyền xem tổng số theo toà (`shareholder_profit.view_building_totals`). Tài khoản thiếu một trong hai quyền được đưa sang **Dòng tiền** (`/reports/finance/cash-flow`).

## Nơi xem hiện hành

- Doanh thu, chi phí, lợi nhuận theo toà: [Báo cáo Lợi Nhuận](/03-quan-ly-van-hanh/chia-loi-nhuan/), tab **BC Doanh Thu Chi Phí**.
- Tiền đã vào/ra sổ quỹ: [Dòng tiền](/04-bao-cao/dong-tien/).
- Lấp đầy và phòng trống: [Tỷ lệ lấp đầy](/04-bao-cao/lap-day/), [Phòng trống](/04-bao-cao/phong-trong/).
- Khách còn nợ: [Thu tiền tại phòng](/03-quan-ly-van-hanh/thu-tien-mobile/).

Điểm hoà vốn, tuổi nợ hoá đơn và biểu đồ so sánh 13 tháng của trang cũ không còn màn thay thế.
