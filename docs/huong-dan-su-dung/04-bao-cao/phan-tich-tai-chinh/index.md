---
title: "Phân tích tài chính (đã chuyển)"
description: "Báo cáo Phân tích tài chính đã bỏ; đường dẫn cũ chuyển sang Báo cáo Lợi Nhuận hoặc Dòng tiền theo quyền."
kind: redirect
lifecycle: current
sidebar: false
routes: ["/reports/finance/analysis"]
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

# Phân tích tài chính (đã chuyển)

Báo cáo **Phân tích tài chính** đã bỏ từ ngày 22/12/2026. Đường dẫn cũ tự chuyển sang **Báo cáo Lợi Nhuận** (`/reports/finance/profit-distribution`) khi tài khoản có cả quyền báo cáo lợi nhuận (`reports_finance.profit_distribution`) và quyền xem tổng số theo toà (`shareholder_profit.view_building_totals`). Tài khoản thiếu một trong hai quyền được đưa sang **Dòng tiền** (`/reports/finance/cash-flow`).

## Nơi xem hiện hành

- Doanh thu, chi phí, lợi nhuận theo toà và theo khoản: [Báo cáo Lợi Nhuận](/03-quan-ly-van-hanh/chia-loi-nhuan/), tab **BC Doanh Thu Chi Phí**.
- Tiền đã vào/ra sổ quỹ: [Dòng tiền](/04-bao-cao/dong-tien/).
- Hợp đồng mới, gia hạn, thanh lý và lấp đầy: [Báo cáo bất động sản](/04-bao-cao/hub-bds/).

Danh sách 10 khoản chi lớn nhất, tuổi nợ hoá đơn và phần so với cùng tháng năm trước của báo cáo cũ không còn màn thay thế.
