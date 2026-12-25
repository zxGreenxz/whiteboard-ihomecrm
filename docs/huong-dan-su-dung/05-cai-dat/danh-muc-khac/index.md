---
title: "Danh mục khác (tổng quan)"
description: "Trang cổng gom 14 thẻ danh mục theo ba nhóm Tài chính, Tài sản và Vận hành; bấm thẻ để sang trang quản lý riêng."
routes: ["/settings/categories"]
permissions: [{module: categories, action: view}]
viewport: desktop
audience: [chu-nha, quan-ly-toa]
captured:
  date: "2026-12-25"
  commit: "8fde9e90c61b5ab258a9e45b67b3ce72c4a57232"
  account: demo.chunha
status: published
---

# Danh mục khác (tổng quan)

Trang **Danh mục khác** (`/settings/categories`, dòng phụ *"Tìm và mở các danh mục của công ty"*) là trang cổng: bản thân nó không nhập liệu, chỉ xếp **14 thẻ** thành ba nhóm **Tài chính**, **Tài sản** và **Vận hành**. Bấm một thẻ để sang trang quản lý riêng của danh mục đó. Một vài thẻ dẫn sang route nằm ngoài phần Cài đặt (ví dụ **Sổ quỹ** mở `/finance/cashbooks`).

::: info Điều kiện tiên quyết
- Quyền **Danh mục khác** (module `categories`, hành động `view`) để mở trang cổng.
- Mỗi trang đích có quyền riêng (ví dụ `cashbooks`, `auto_debt`, `service_quotas`, `meters`, `suppliers`, `warehouses`, `asset_types`, `assets`, `hotline`, `task_types`). Thiếu quyền xem trang đích thì không thấy thẻ đó.
:::

## Hướng dẫn từng bước

**Bước 1**: Ở thanh bên trái, mở **Cài đặt hệ thống** => **Danh mục khác**. (Cùng nhóm còn có **Cài đặt chung**, **Mẫu biểu**, **Tổ chức**, **Thành viên**, **Mẫu vai trò**, **Kết nối Hermes** — tuỳ quyền của bạn.)

**Bước 2**: Màn hình hiện ba khối thẻ. Mỗi thẻ có tên và một dòng mô tả ngắn. Gõ vào ô **Tìm theo tên hoặc nhóm**, hoặc bấm tên nhóm để chỉ xem nhóm đó.

![Trang Danh mục khác: nhóm Tài chính 6 thẻ, nhóm Tài sản 5 thẻ, nhóm Vận hành 3 thẻ](./images/buoc-01-man-hinh.webp)

**Bước 3**: Bấm thẻ cần làm việc để sang trang quản lý riêng. Phần lớn trang danh mục con có liên kết trở về ở góc trên trái.

**Bước 4**: Chỉ thêm/sửa/xoá khi trang đích có form và bạn có quyền tương ứng. **Lịch sử di chuyển** và **Lịch sử sửa chữa** mở tab cùng tên ở màn **Tài sản**.

## Các tính năng khác trên màn hình

| Nhóm | Thẻ | Mở tới | Xem hướng dẫn |
| --- | --- | --- | --- |
| Tài chính | **Sổ quỹ** | `/finance/cashbooks` (đã chuyển sang **Tài chính** ở nhóm Quản lý & vận hành) | [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/) |
| Tài chính | **Tài khoản ngân hàng** | `/finance/cashbooks?tab=ngan-hang` | [Tài khoản ngân hàng](/05-cai-dat/tai-khoan-ngan-hang/) |
| Tài chính | **Gạch nợ tự động** | `/settings/categories/auto-debt` | [Gạch nợ tự động](/05-cai-dat/gach-no-tu-dong/) |
| Tài chính | **Loại thu chi** | Chuyển hướng sang `/settings/income-expense-types` | [Sổ quỹ & loại thu chi](/01-bat-dau/so-quy-loai-thu-chi/) |
| Tài chính | **Định mức dịch vụ** | `/settings/categories/service-quotas` | [Định mức dịch vụ](/05-cai-dat/dinh-muc-dich-vu/) |
| Tài chính | **Đồng hồ công tơ** | `/settings/meters` | [Công tơ](/01-bat-dau/cong-to/) |
| Tài sản | **Nhà cung cấp** | `/settings/categories/suppliers` | [Nhà cung cấp](/05-cai-dat/nha-cung-cap/) |
| Tài sản | **Kho tài sản** | `/settings/categories/warehouses` | [Kho (địa điểm lưu)](/05-cai-dat/kho-cai-dat/) |
| Tài sản | **Loại tài sản** | `/settings/categories/asset-types` | [Loại tài sản](/05-cai-dat/loai-tai-san/) |
| Tài sản | **Lịch sử di chuyển** | `/assets?tab=movements` | [Tài sản](/03-quan-ly-van-hanh/tai-san/) |
| Tài sản | **Lịch sử sửa chữa** | `/assets?tab=maintenance` | [Tài sản](/03-quan-ly-van-hanh/tai-san/) |
| Vận hành | **Quản lý Hotline** | `/settings/categories/hotlines` | [Hotline](/05-cai-dat/hotline/) |
| Vận hành | **Danh sách tầng** | `/settings/categories/floors` | [Danh sách tầng](/05-cai-dat/danh-sach-tang/) |
| Vận hành | **Loại công việc** | `/settings/categories/task-types` | [Loại công việc](/05-cai-dat/loai-cong-viec/) |

::: warning Xoá ở trang danh mục con là xoá hẳn
Các trang như **Quản lý Hotline** và **Danh sách tầng** hỏi *"Bạn có chắc chắn muốn xóa không? Hành động này không thể hoàn tác."* trước khi xoá; đã xoá thì không có thùng rác để khôi phục.
:::

## Tình huống & lỗi thường gặp

| Tình huống | Nguyên nhân & cách xử lý |
| --- | --- |
| Không thấy một thẻ | Tài khoản chưa có quyền xem trang đích. Nhờ chủ nhà mở quyền trong [Phân quyền](/05-cai-dat/phan-quyen/). |
| Mở link cũ `/settings/categories/meters` hoặc `/settings/categories/income-expense-types` | Hai đường dẫn cũ tự chuyển sang `/settings/meters` và `/settings/income-expense-types`. |

## Thử trực tiếp trên sandbox

<SandboxTry account="demo.chunha" app-path="/settings/categories" app-label="Mở trang Danh mục khác" fixtures="Ảnh chụp 25/12/2026: 14 thẻ, ba nhóm Tài chính, Tài sản, Vận hành" view-only>

**Bài tập chỉ xem**

1. Đếm thẻ trong từng nhóm: **Tài chính** (Sổ quỹ, Tài khoản ngân hàng, Gạch nợ tự động, Loại thu chi, Định mức dịch vụ, Đồng hồ công tơ), **Tài sản** (Nhà cung cấp, Kho tài sản, Loại tài sản, Lịch sử di chuyển, Lịch sử sửa chữa), **Vận hành** (Quản lý Hotline, Danh sách tầng, Loại công việc).
2. Bấm **Lịch sử sửa chữa** để mở tab cùng tên ở màn **Tài sản**.

**Kết quả mong đợi**

- Bạn biết mỗi danh mục nằm ở thẻ nào.
- Không có dữ liệu DEMO nào thay đổi.

</SandboxTry>

## Quy trình liên quan

- [Cài đặt chung](/05-cai-dat/cai-dat-chung/) — cấu hình hành vi hệ thống.
- [Mẫu biểu](/05-cai-dat/mau-bieu/) — mẫu in hợp đồng, hoá đơn, biên bản.
- [Chữ ký](/05-cai-dat/chu-ky/) — trang mẫu chữ ký (chưa kết nối dữ liệu).
- [Phân quyền](/05-cai-dat/phan-quyen/) — cấp quyền cho từng trang danh mục.
- [Thành viên tổ chức](/05-cai-dat/nhan-vien-doi-ngu/)
