---
title: "Loại tài sản"
description: "Xem, tìm, thêm và sửa loại tài sản trong Danh mục khác; loại dùng để lọc và phân nhóm ở màn Tài sản."
routes: ["/settings/categories/asset-types", "/settings/categories/asset-movements", "/settings/categories/asset-maintenance"]
permissions: [{module: asset_types, action: view}, {module: assets, action: view}]
viewport: desktop
audience: [chu-nha, quan-ly-toa]
captured:
  date: "2026-12-25"
  commit: "8fde9e90c61b5ab258a9e45b67b3ce72c4a57232"
  account: demo.chunha
status: published
---

# Loại tài sản

**Loại tài sản** gom các món đồ thành từng nhóm, ví dụ *Điện lạnh*, *Nội thất*, để lọc và đếm tài sản theo nhóm ở màn [Tài sản](/03-quan-ly-van-hanh/tai-san/).

::: info Điều kiện tiên quyết
- Mở màn **Loại tài sản** cần quyền xem của cả **Loại tài sản** (`asset_types.view`) và **Tài sản** (`assets.view`).
- Thêm hoặc sửa loại cần quyền tạo hoặc sửa tương ứng của cả hai trang đó. Thiếu một bên thì không thấy nút.
:::

## Hướng dẫn từng bước

**Bước 1**: Vào **Cài đặt hệ thống** => **Danh mục khác**, chọn nhóm **Tài sản**. Nhóm này có năm thẻ: **Nhà cung cấp**, **Kho tài sản**, **Loại tài sản**, **Lịch sử di chuyển**, **Lịch sử sửa chữa**.

![Bước 1 - Trang Danh mục khác, nhóm Tài sản gồm năm thẻ](./images/buoc-01-danh-muc-tai-san.webp)

**Bước 2**: Chọn thẻ **Loại tài sản**. Danh sách hiện tên và mô tả từng loại, mỗi trang 20 loại. Gõ vào ô **Tìm theo tên, mô tả** để lọc, không cần gõ dấu.

![Bước 2 - Màn Loại tài sản với ô tìm và nút Thêm loại tài sản](./images/buoc-02-man-hinh.webp)

**Bước 3**: Ấn **Thêm loại tài sản**, nhập **Tên loại tài sản** (bắt buộc) và **Mô tả** nếu cần, rồi ấn **Lưu**.

**Bước 4**: Muốn đổi tên hoặc mô tả, ấn **Sửa** ở dòng của loại đó. Mọi tài sản đang thuộc loại sẽ hiện theo tên mới.

**Bước 5**: Gán loại cho một món đồ ở màn **Tài sản**: chọn **Loại tài sản** trong hộp thoại **Tạo tài sản mới** hoặc **Chỉnh sửa tài sản**. Trường này không bắt buộc, để trống vẫn lưu được.

::: warning Không xoá được loại trên giao diện
Màn này chỉ thêm và sửa. Loại không còn dùng thì để nguyên, đừng đổi tên thành loại khác vì các món cũ sẽ đổi theo.
:::

## Lịch sử di chuyển và Lịch sử sửa chữa

Hai thẻ này mở thẳng tab cùng tên ở màn [Tài sản](/03-quan-ly-van-hanh/tai-san/). Đường dẫn cũ vẫn dùng được và tự chuyển sang tab mới.

| Thẻ | Mở tới |
| --- | --- |
| **Lịch sử di chuyển** | `/assets?tab=movements` |
| **Lịch sử sửa chữa** | `/assets?tab=maintenance` |

## Tình huống & lỗi thường gặp

| Tình huống | Nguyên nhân & cách xử lý |
| --- | --- |
| Không thấy nút **Thêm loại tài sản** hoặc **Sửa** | Tài khoản thiếu quyền tạo hoặc sửa ở trang **Loại tài sản** hoặc trang **Tài sản**. Nhờ quản trị kiểm tra ở [Phân quyền](/05-cai-dat/phan-quyen/). |
| Màn hiện *"Cần quyền xem tài sản để đọc danh mục này."* | Tài khoản có quyền **Loại tài sản** nhưng chưa có quyền xem **Tài sản**. |
| Ô chọn **Loại tài sản** ở màn Tài sản trống | Công ty chưa có loại nào. Thêm loại ở màn này, hoặc để trống ô đó. |
| Gán nhầm loại cho một tài sản | Mở **Sửa** ở dòng tài sản đó, chọn lại **Loại tài sản** rồi lưu. |

## Thử trực tiếp trên sandbox

<SandboxTry account="demo.chunha" app-path="/settings/categories/asset-types" app-label="Mở trang Loại tài sản" fixtures="Ảnh chụp 25/12/2026: DEMO chưa có loại tài sản nào." view-only>

**Bài tập chỉ xem**

1. Mở trang **Loại tài sản**, xem ô tìm và nút **Thêm loại tài sản**.
2. Ấn **Danh mục** ở góc trên để trở về, rồi mở **Lịch sử di chuyển** và **Lịch sử sửa chữa**.

**Kết quả mong đợi**

- Hai thẻ lịch sử mở đúng tab ở màn **Tài sản**.
- Không có dữ liệu DEMO nào bị tạo, sửa hoặc xoá.

</SandboxTry>

## Quy trình liên quan

- [Tài sản](/03-quan-ly-van-hanh/tai-san/) — nơi loại tài sản được dùng khi lọc và khai báo.
- [Nhà cung cấp](/05-cai-dat/nha-cung-cap/) — danh mục nơi mua tài sản.
- [Kho (địa điểm lưu)](/05-cai-dat/kho-cai-dat/) — danh mục địa điểm cất tài sản.
- [Phân quyền](/05-cai-dat/phan-quyen/) — cấp quyền nhóm **Tài sản & Kho**.
