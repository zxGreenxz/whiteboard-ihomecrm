---
title: "Bảng tra quyền nhanh"
description: "Catalog 223 khoá quyền hiện hành, cách tính quyền hiệu lực theo RBAC V3, route canonical, cờ phát hành, scope và các quyền nhạy cảm về tiền."
routes: []
permissions: []
viewport: desktop
audience: [chu-nha, quan-ly-toa, ke-toan]
captured:
  date: "2026-10-07"
  commit: "81c5a3cdf03740321061db919a40991c772bd4b4"
  account: null
status: published
---

# Bảng tra quyền nhanh

Bản đang chạy có **223 khoá quyền** `module.action`, thuộc **42 module**, được bộ chọn quyền xếp vào **41 trang**. Catalog cho biết **quyền nào tồn tại**; việc một người có mở được trang và thao tác được hay không còn phụ thuộc membership, vai trò, scope, override, cờ phát hành và kiểm tra RLS/RPC phía server.

::: info Nguồn đếm (07/10/2026, commit `81c5a3cd`)
Đếm từ mã nguồn: registry `PERMISSION_GROUPS` trong `src/lib/permissions.ts` (42 module, mỗi module = các action `core` — mặc định view/create/edit/delete — cộng `extra`) cho **223** khoá; catalog theo trang `PAGE_GROUPS` trong `src/lib/permissionPages.ts` cho **223** khoá trên **41** trang. Hai danh sách khớp 1–1 (không khoá nào lệch). Số này **không** đổi so với lần rà 30/08/2026 (231 trừ 8 khoá OpenClaw Zalo đã gỡ). Danh sách khoá trong cơ sở dữ liệu production không được đếm lại lần này.
:::

Từ 15/09/2026, giao diện đọc quyền **theo công ty đang chọn và theo toà/sổ** (`get_my_permissions_v2`): một nhân viên chỉ có quyền ở một toà thì chỉ bấm được nút **Thu/Chi/Huỷ** của phiếu toà đó, và đổi công ty trên thanh chọn sẽ nạp lại quyền của công ty mới.

## Quyền hiệu lực trong RBAC V3

Một yêu cầu chỉ thành công khi tất cả lớp liên quan đều cho phép:

1. **Membership** — tài khoản là thành viên active của đúng organization.
2. **Vai trò (`organization_roles`)** — chứa các permission key `ALLOW` và có thể có `DENY`.
3. **Role binding** — gán vai trò cho membership.
4. **Scope của binding** — organization, khu vực, toà hoặc sổ quỹ phải khớp tài nguyên đang thao tác.
5. **Override của thành viên** — ngoại lệ `ALLOW`/`DENY` theo key và scope; khi cùng áp dụng, **DENY thắng**.
6. **Guard/RLS/RPC** — route, component và database đều có thể kiểm lại quyền/phạm vi.
7. **Runtime flag** — quyền tồn tại không có nghĩa route đã được phát hành trong build.

::: warning Sửa vai trò khác với sửa “mẫu” legacy
Vai trò hiện hành là gói quyền dùng chung thật. **Sửa một vai trò tự tạo ảnh hưởng ngay mọi thành viên đang mang vai trò đó**; màn `/settings/roles` hiển thị số người bị ảnh hưởng trước khi lưu. Vai trò hệ thống là chỉ đọc; muốn tuỳ biến, hãy **nhân bản** thành vai trò mới rồi gán lại có chủ đích.
:::

### Cách xử lý khi “có quyền nhưng vẫn không làm được”

Kiểm theo đúng thứ tự: membership active → vai trò → binding → scope → override `DENY` → runtime flag → RLS/RPC. Với sổ quỹ, cần kiểm thêm người giữ sổ; với phiếu tiền, **giữ sổ quỹ** là điều kiện để bấm **Chi**, quyền duyệt thu chi không thay được.

## Ba mức hiển thị trong bộ chọn quyền

| Mức | Dùng để nhóm | Lưu ý |
|---|---|---|
| **Xem** (`view`) | Mở trang, đọc dữ liệu, xem báo cáo. | Một số báo cáo có key riêng cho từng tab. |
| **Quản lý** (`manage`) | Tạo, sửa, xoá, in, xuất hoặc thao tác vận hành. | Mỗi action là một key độc lập; không suy rằng có một key quản lý thì tự có mọi key khác. |
| **Nhạy cảm** (`elevated`) | Duyệt, ghi/đảo tiền, chốt sổ, thanh lý, chia lợi nhuận, phân quyền hoặc thao tác rủi ro cao. | Chỉ cấp theo nguyên tắc tối thiểu cần thiết và đúng scope. |

## Catalog quyền theo trang

Các bảng dưới dùng đúng key `module.action`. Route là đường dẫn của trang trong CRM.

### Tổng quan

| Trang · route | Quyền hiện hành |
|---|---|
| **Bảng tin** (tên quyền cũ) | Các quyền `dashboard.view` và `dashboard.view_finance` vẫn còn trong danh mục dù đã gỡ trang. |
| **Thông báo** · `/notifications` | `notifications.view`, `notifications.create`, `notifications.edit`, `notifications.delete`. |
| **Sơ đồ toà nhà** · `/building-map` | `buildings.view`. |

### Kênh chat

| Trang · route | Quyền hiện hành |
|---|---|
| **Chat Zalo** · `/chat-zalo` | `chat_zalo.view`, `chat_zalo.send`, `chat_zalo.manage_automation`, `chat_zalo.manage_templates`. |

### Bất động sản

| Trang · route | Quyền hiện hành |
|---|---|
| **Toà nhà & Khu vực** · `/buildings` | `buildings.view/create/edit/delete`; `areas.view/create/edit/delete`. |
| **Căn hộ / Phòng** · `/apartments` | `rooms.view/create/edit/delete`. |
| **Dịch vụ** · `/services` | `services.view/create/edit/delete`. |
| **Sale Phòng** · `/sale-phong` | `sale_phong.view`, `edit`, `manage_tokens`, `manage_settings`, `manage_images`, `edit_floor_plan`, `manage_pass_listings`, `create_deposit`, `lock_room`, `view_analytics`. Nút **Tạo cọc giữ phòng** (link công khai) và nút **Cọc** ở tab Cập nhật phòng theo `deposits.create` ở toà đó; mục `create_deposit` còn trong danh sách nhưng không gác nút nào. |

### Khách hàng & hợp đồng

| Trang · route | Quyền hiện hành |
|---|---|
| **Đặt cọc** · `/deposits` | `deposits.view/create/edit/delete/convert/refund/print`. Quyền refund bao gồm hoàn/bỏ cọc theo luồng được phép. |
| **Hợp đồng** · `/contracts` | `contracts.view/create/edit/delete/approve/renew/transfer/terminate/handover/print/export`. `approve` và `terminate` là nhạy cảm. |
| **Cư dân** · `/customers` | `customers.view/create/edit/delete/import/print/export`. Đây là dữ liệu cấp tổ chức; không mặc định giới hạn theo một toà. |
| **Phương tiện** · `/vehicles` | `vehicles.view/create/edit/delete`. |

### Tài chính vận hành

| Trang · route | Quyền hiện hành |
|---|---|
| **Sổ quỹ** · `/finance/cashbooks` | `cashbooks.view/create/edit/delete/share`; `cashbooks.manage_custody` — giao/nhận người giữ sổ; `cashbooks.post` — ghi sổ; `cashbooks.close` — đề nghị chốt/bàn giao; `cashbooks.close_confirm` — xác nhận nhận bàn giao và khoá vĩnh viễn. Bốn key cuối là quyền nhạy cảm độc lập. |
| **Ghi chỉ số** · `/meter-readings` | `meter_readings.view/create/edit/delete/export`. |
| **Hoá đơn** · `/invoices` | `invoices.view/create/edit/delete/approve/cancel/record_payment/print/export`. `approve` là nhạy cảm; `record_payment` cho phép ghi nhận thanh toán nhưng posting vẫn bị server/sổ kiểm lại. |
| **Thu tiền mobile** · `/thu-tien` | `thu_tien.view`, `thu_tien.collect`, `thu_tien.undo`, `thu_tien.report`. Các route báo cáo debt cũ đều chuyển hướng về trang này. |
| **Thu chi** · `/income-expense` | `income_expenses.view/create/edit/delete/approve/cancel/print/export/all_buildings/restricted_create/restricted_view/reverse/self_approve_within_limit`; thêm `approvals.emergency_override`. Các key `approve`, `all_buildings`, `restricted_*`, `reverse`, `self_approve_within_limit` và `emergency_override` là nhạy cảm. Từ 25/12/2026 phiếu chi không còn bước Duyệt: ai đang **giữ sổ quỹ** thì bấm **Chi** được, không cần `approve`. Quyền `approve` chỉ còn cần cho phiếu thu đang chờ, phiếu bỏ cọc và tiền chia lợi nhuận (phiếu chi lợi nhuận / tạm ứng / lương điều hành cần thêm quyền chi lợi nhuận hoặc quyền trả lương điều hành); người có quyền này cũng nhận tin khi có khoản chi vượt mức. `/approvals` cũ chuyển về `/income-expense`, thẻ **Chưa chi**. |
| **Tiền dư trên hoá đơn** | `excess_amounts.view/create/edit/delete`. Nhóm quyền này được cấp riêng với quyền Hoá đơn. |

::: danger Chi, hoàn tác và huỷ cần những gì
- **Chi**: đang giữ sổ quỹ (vai trò có `cashbooks.post` trên đúng sổ).
- **Hoàn tác**: đang giữ sổ đã chi, và là người đã bấm Chi hoặc có `income_expenses.reverse`. Chủ công ty làm được với mọi sổ.
- **Huỷ phiếu chi**: người lập phiếu hoặc người có `income_expenses.cancel` ở toà đó; phiếu đã chi thì còn phải đang giữ sổ đó. Chủ công ty làm được với mọi sổ, trừ phiếu chia lợi nhuận đã chi: phải đang giữ đúng sổ đã chi.
- **Huỷ phiếu thu**: chỉ người đã thu khoản đó hoặc chủ công ty.

Hệ thống giữ lịch sử của mọi lần chi, hoàn tác và huỷ, không xoá phiếu.
:::

### Cổ đông & tài chính cá nhân

| Trang · route | Quyền hiện hành |
|---|---|
| **Lợi nhuận cổ đông** · `/reports/finance/profit-distribution` | `shareholder_profit.view/lock/unlock/distribute/manage_shareholders/pay_manager/export`. `pay_manager` là quyền chi lương quản lý từ kỳ lợi nhuận đã chốt. `/finance/shareholder-profit` chỉ là route chuyển hướng. |
| **Bảng lương quản lý** · `/finance/salary` | `salary.view/lock/unlock/distribute/manage_salary/export`. Route không bọc `RequirePermission` cố định vì trang tự rẽ admin/self-view; server/RLS vẫn giới hạn dữ liệu và action. |
| **Ví thu chi cá nhân** · `/finance/personal-wallet` | `personal_finance.view/create/edit/delete`. |

### Tài sản & kho

| Trang · route | Quyền hiện hành |
|---|---|
| **Tài sản** · `/assets` | `assets.view/create/edit/delete/move/maintain`. |
| **Vật tư** · `/materials` | `materials.view/create/edit/delete`. |
| **Loại tài sản** · `/settings/categories/asset-types` | `asset_types.view/create/edit/delete`. |
| **Kho** · `/settings/categories/warehouses` | `warehouses.view/create/edit/delete`. |
| **Nhà cung cấp** · `/settings/categories/suppliers` | `suppliers.view/create/edit/delete`. |

### Vận hành

| Trang · route | Quyền hiện hành |
|---|---|
| **Trung tâm mạng** · `/network-center` | `network_center.view` — xem; `network_center.execute` — chạy thao tác trên router (nhạy cảm). Route chỉ được dựng khi cờ `VITE_NETWORK_CENTER_MODE` của bản build là `production`/`demo` (bản production hiện bật); mỗi toà còn có chế độ **Đã tắt / Chỉ đọc / Được thực thi**. Xem [Trung tâm mạng](/03-quan-ly-van-hanh/trung-tam-mang/). |
| **Công việc** · `/tasks` | `tasks.view/create/edit/delete/complete/approve`. `tasks.complete` tách khỏi CRUD; `tasks.approve` là quyền duyệt/nghiệm thu nhạy cảm. |
| **Loại công việc** · `/settings/categories/task-types` | `task_types.view/create/edit/delete`. |

### Báo cáo

| Trang · route | Quyền hiện hành |
|---|---|
| **Báo cáo BĐS** · `/reports/real-estate` | `reports_real_estate.view`, `vacant_rooms`, `expiring`, `renewals_transfers`, `occupancy`, `promotions`, `new_leases`, `terminations`, `expense_ratio`, `export`. Mỗi báo cáo có key xem riêng. |
| **Báo cáo tài chính** · `/reports/finance` | `reports_finance.view`, `analysis`, `daily_cashbook`, `cash_flow`, `profit_distribution`, `payment_schedule`, `overpayment`, `deposits_report`, `handover_report`, `reconcile`, `collection_cycle`, `export`. `payment_schedule` và `overpayment` vẫn dùng để Hermes đọc số liệu. Hai key debt legacy không còn xuất hiện trong UI cấu hình mới. |

### Cấu hình hệ thống

| Trang · route | Quyền hiện hành |
|---|---|
| **Đồng hồ / Công tơ** · `/settings/meters` | `meters.view/create/edit/delete`. |
| **Định mức dịch vụ** · `/settings/categories/service-quotas` | `service_quotas.view/create/edit/delete`. |
| **Gạch nợ tự động** · `/settings/categories/auto-debt` | `auto_debt.view/create/edit/delete`. |
| **Hotline** · `/settings/categories/hotlines` | `hotline.view/create/edit/delete`. |
| **Danh mục khác** · `/settings/categories` | `categories.view/create/edit/delete`. |
| **Biểu mẫu / Chữ ký** · `/settings/templates` | `templates.view/create/edit/delete`. |
| **Cài đặt chung** · `/settings/general` | `settings.view/create/edit/delete`; xoá là quyền nhạy cảm. |
| **Phân quyền nhân viên** · `/settings/members` | `users.view/create/edit/delete/manage_templates`. Toàn bộ nhóm được xếp nhạy cảm. `/settings/staff` là route cũ chuyển hướng; vai trò nằm ở `/settings/roles`. |

## Trang không có khoá riêng hoặc dùng chung khoá

Một số màn không có dòng riêng trong bộ chọn quyền; route của chúng chỉ đòi đăng nhập hoặc dùng lại khoá của trang khác (xem `src/app/routes/*`):

| Trang · route | Cổng vào route | Ghi chú |
|---|---|---|
| **Trang chủ** và **Bảng chính** · `/`, `/bang-chinh` | Chỉ đăng nhập | Từng ô trên Bảng chính hiển thị theo quyền và phạm vi được cấp. |
| **Thanh toán** · `/thanh-toan` | `thu_tien.collect` | |
| **Phí cố định** · `/settings/finance/fixed-fees` | `thu_tien.collect` | |
| **Cam kết chi** · `/settings/finance/cam-ket-chi` | `thu_tien.collect` | Chỉ chủ công ty sửa được (máy chủ chặn người khác). |
| **Hôm nay** · `/my-day` và **Việc của tôi** · `/viec-cua-toi` | Chỉ đăng nhập | Dữ liệu của chính bạn; Việc của tôi lưu trên thiết bị. |
| **Bảng lương** · `/finance/salary`, **Lương của tôi** · `/finance/my-salary` | Chỉ đăng nhập | Trang tự rẽ theo năng lực `salary.*`; RLS giới hạn dữ liệu. |
| **[Kết nối Hermes](/05-cai-dat/tro-ly-ai/)** · `/settings/hermes` | Chỉ đăng nhập để mở trang | Chọn công ty trước khi tạo hoặc quản lý kết nối. Hermes chỉ dùng quyền CRM của người kết nối trong phạm vi được cấp. |

## Các tình huống thường gặp

| Tình huống | Cách hiểu và xử lý |
|---|---|
| Có key `view` nhưng không thấy dữ liệu của một toà | Scope binding không bao gồm toà đó, hoặc RLS lọc theo phạm vi. |
| Có quyền duyệt thu chi nhưng nút Chi vẫn mờ | Bạn chưa giữ sổ quỹ nào. Nhờ chủ công ty giao sổ ở [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/), hoặc nhờ người giữ sổ bấm Chi. |
| Có quyền Trung tâm mạng nhưng route 404/không hiện | Cờ phát hành của bản build đang `off` (bản production hiện bật). |
| Có `network_center.execute` nhưng nút thao tác bị khoá | Toà đang ở chế độ **Chỉ đọc** hoặc **Đã tắt**; đó là cài đặt triển khai theo toà. |
| Bấm được nút ở toà này nhưng không bấm được ở toà khác | Đúng mô hình: quyền được đọc theo toà/sổ trong phạm vi binding. |
| Sửa vai trò rồi nhiều người đổi quyền | Đúng mô hình V3: họ dùng chung vai trò. Muốn thay đổi riêng một người, chỉnh binding/scope/override hoặc tạo vai trò khác. |
| Cấp quyền lương nhưng nhân viên chỉ thấy lương mình | `/finance/salary` tự rẽ theo năng lực và cấu hình; RLS không cho xem toàn bộ chỉ vì route mở được. |
| Không thấy báo cáo công nợ cũ | Các route debt đã chuyển về `/thu-tien`; dùng quyền `thu_tien.*`. |
| Đã ALLOW nhưng vẫn bị chặn | Tìm override hoặc role `DENY`; `DENY` thắng, sau đó kiểm scope và server guard. |

## Thực hành an toàn

<SandboxTry account="demo.chunha" app-path="/settings/members" app-label="Mở Thành viên" view-only>

Chỉ xem trên sandbox:

1. Mở một thành viên để xem các vai trò, scope và quyền hiệu lực.
2. Sang `/settings/roles`, mở một vai trò hệ thống để thấy trạng thái chỉ đọc và số thành viên đang mang vai trò.
3. Không lưu thay đổi nếu bạn chỉ đang đối chiếu; mục tiêu là nhận ra quyền đến từ **vai trò + phạm vi + ngoại lệ**, không phải một danh sách tick phẳng.

</SandboxTry>

## Quy trình liên quan

- [Phân quyền theo trang](/05-cai-dat/phan-quyen/)
- [Nhân viên & Đội ngũ](/05-cai-dat/nhan-vien-doi-ngu/)
- [Thêm nhân viên](/01-bat-dau/them-nhan-vien/)
- [Thuật ngữ & bảng trạng thái](/07-thong-tin-khac/thuat-ngu/)
- [Kênh hỗ trợ](/07-thong-tin-khac/kenh-ho-tro/)
