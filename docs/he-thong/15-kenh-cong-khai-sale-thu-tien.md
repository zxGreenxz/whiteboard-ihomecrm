# Kênh công khai & mobile: Phòng trống (/r/:token) · Sale Phòng · Thu tiền

> **Reviewed:** 2026-07-20. Luồng thu tiền bên dưới đã cập nhật sang adapter v4 canonical/v3 coexistence.

> Ba module "mặt tiền" mới (2026-06) phục vụ **sale & vận hành ngoài hiện trường**, xây bên trên các domain lõi sẵn có:
>
> 1. **Trang công khai "Phòng trống"** `/r/:token` — bảng phòng trống live cho khách/sale xem **không cần đăng nhập** (share link). Có thêm route thương hiệu `/phongtrong` (cùng trang, token cố định `"demo"`, commit `59d984c`) cho domain chillhome.io.vn.
> 2. **Module quản trị "Sale Phòng"** `/sale-phong` — nơi owner vận hành trang công khai: token chia sẻ, cài đặt hiển thị, thông tin sale (liên hệ/nội thất/ảnh), phòng khách nhờ sale, editor sơ đồ tầng kéo-thả, **tab Thống kê** đo đếm truy cập. Trên điện thoại tự chuyển sang bản mobile web-app riêng (§5.3).
> 3. **Trang "Thu tiền"** `/thu-tien` — màn mobile cho nhân viên đi **thu tiền** theo hoá đơn tháng (thu đủ 1 chạm / thu một phần / form TM-TK-TT / hoàn tác / báo cáo / bàn giao tiền mặt) và đóng phí vận hành tập trung theo kỳ.
>
> Flow **"Tạo cọc nhanh"** trên trang công khai (trước đây đánh dấu WIP) **đã commit** tại `4b4f1cd` (2026-06-17) kèm migration [20260608100000_ensure_room_deposit_type_rpc.sql](supabase/migrations/20260608100000_ensure_room_deposit_type_rpc.sql) — xem §4.6.
>
> Ba thay đổi hạ tầng lớn sau ngày chốt đầu (2026-06-17): **bộ đo đếm** trang công khai (`public_room_events` + 6 RPC `pra_*`, commit `71858f3`, §2.8/§4.8) · **ảnh sale chuyển sang Cloudflare R2** (commit `525cf93`, §2.5) · **RPC in-app `get_my_available_rooms`** mirror bản public (§2.4).

> **Theo công ty (đợt 2 plan «Sửa trang Sale phòng», [20261125034429](supabase/migrations/20261125034429_sale_phong_theo_cong_ty.sql)).** Link chỉ còn cho biết CÔNG TY: mọi link hoạt động của một công ty ra cùng một trang gồm mọi toà thật của công ty (không còn «toà đứng tên người tạo link»); hotline, chính sách sale chung và dòng `public_room_settings` là của **người đứng tên chung các toà** (`app_private.org_building_owner_v1`, không tính toà ảo «Chung» của từng người bàn giao tiền; toà mới tự đứng tên người này qua trigger `buildings_t1_nguoi_dung_ten_theo_cong_ty`), số ngày sắp trống theo người đứng tên từng toà, tin pass theo phòng. Phòng đã thuê trên trang chỉ còn mã/tầng/tên/diện tích/loại. Bot Zalo (`public_sale_rooms_payload_v1`) và Hermes (`hermes_available_rooms_page_v1`) đọc cùng danh sách; «có trang Sale» = công ty còn ít nhất một link hoạt động. Cài đặt chung đọc/lưu qua `get_public_room_settings_v1` / `save_public_room_settings_v1` (quyền `sale_phong.manage_settings`, CAS `updated_at` ⇒ PT409 «đã có người sửa»); link xem/đổi nhãn/thu hồi/khôi phục/xoá qua `list_public_room_tokens_v1` / `manage_public_room_token_v1` (quyền `sale_phong.manage_tokens`, mọi link của công ty kèm người tạo). Ghi thẳng bảng `public_room_share_tokens` (UPDATE/DELETE) và `public_room_settings` (INSERT/UPDATE/DELETE) đã bị REVOKE khỏi anon/authenticated. «Phòng trống» trong app: `get_my_available_rooms(p_organization_id)` — toà của công ty đang chọn mà người xem có `rooms.view` hoặc `sale_phong.view`.

## 1. Tổng quan & vai trò nghiệp vụ

### 1.1. Trang công khai "Phòng trống" `/r/:token`

- Owner tạo **token chia sẻ** (chuỗi base-57 ngẫu nhiên, 6 ký tự) → gửi link `https://ptcrm.vercel.app/r/<token>` cho sale/khách. Khách mở link **với role `anon`**, không đăng nhập.
- Trang hiển thị **mọi toà của owner đang có ≥1 phòng trống/sắp trống**, 2 chế độ xem: **Danh sách** (card ảnh + giá + tiện ích) và **Sơ đồ** (canvas toạ độ từng tầng; tầng rộng hơn khung thì cuộn ngang, giữ ô phòng ≥ 64 px và chữ ≥ 11 px). Chip "Tổng hợp" xem gộp tất cả toà; lọc theo Khu vực (quận của toà).
- Bottom-sheet chi tiết phòng: gallery ảnh, giá/cọc/điện, khuyến mãi (`sale_note`), thưởng sale (`sale_bonus_note` — nội bộ), nút **Gọi / Zalo / Chỉ đường / Chia sẻ (ảnh qua Web Share API, tối đa 10 ảnh mỗi lần) / Tải ảnh**.
- Route đăng ký **ngoài `ProtectedRoute`** và lazy-load để cô lập [phongTrong.css](src/pages/phong-trong/phongTrong.css) (CSS đặt style cho `body`, ngoài `@layer` — không được rò sang phần còn lại của CRM). Xem comment trong [App.tsx](src/App.tsx).
- Sale **đang đăng nhập** mở chính link này và có quyền `sale_phong.lock_room` còn thấy nút "Lock tạm" (§4.6.1). Sale **đang đăng nhập** mở chính link này và có quyền `deposits.create` ở toà đó (cùng quyền của hàm ghi giữ chỗ; mục `sale_phong.create_deposit` không còn gác nút) sẽ thấy nút "Tạo cọc giữ phòng" → tạo phiếu thu cọc 1 chạm → phòng bị khoá realtime, biến mất khỏi danh sách trống. Phòng **đang trống** khoá qua cờ `rooms.status='RESERVED'`; phòng **"Sắp trống"** (còn HĐ hiệu lực nên không thể mang cờ `RESERVED`) khoá qua predicate `room_has_holding_deposit` ngay trong RPC (§2.4, vá `20260727120000`). Đã live từ `4b4f1cd`.
- **Mọi hành vi của khách được đo đếm ẩn danh** (page view, thời gian xem, phòng hiện ra/mở chi tiết, bấm Gọi/Zalo/Chia sẻ/Tải…) qua tracker FE + RPC `log_public_room_events` — xem §2.8/§4.8. Owner xem báo cáo ở tab "Thống kê" của `/sale-phong`.
- **Ảnh phòng/toà trên trang này đọc từ Cloudflare R2** (custom domain `img.chillhome.io.vn`, egress $0) sau đợt migrate 2026-06-27 — không còn đọc từ Supabase Storage (§2.5).
- Cùng UI này còn được **nhúng in-app** cho user đã đăng nhập: `SalePhongMobilePage` truyền `buildings` từ hook [useMyAvailableRooms.ts](src/hooks/useMyAvailableRooms.ts) (RPC `get_my_available_rooms`, không cần token) — xem §2.4 và §5.3.

### 1.2. Module "Sale Phòng" `/sale-phong`

Trang quản trị (trong shell CRM, sidebar *Danh mục dữ liệu → Sale Phòng*), route gate bằng `RequirePermission module="sale_phong" action="view"`; **từng tab gate riêng theo quyền chi tiết** `sale_phong.*` qua `canUse` (fallback legacy `sale_phong.edit`, xem [permissionPages.ts](src/lib/permissionPages.ts)). **7 tab** ([SalePhongPage.tsx](src/pages/sale-phong/SalePhongPage.tsx)):

| Tab | Component | Quyền | Làm gì |
|---|---|---|---|
| Cập nhật phòng | [SaleRoomWorkspace.tsx](src/components/sale-phong/SaleRoomWorkspace.tsx) → [QuickRoomBoard.tsx](src/components/sale-phong/QuickRoomBoard.tsx) | luôn hiện; quyền từng phòng do `get_sale_room_inventory_v1` trả (`capabilities`) | Bảng mọi phòng trong phạm vi: tìm theo từng từ (bỏ dấu, bỏ "·"), sửa giá/diện tích/loại/mô tả/khuyến mãi/thưởng/ảnh qua `update_room_sale_info_v1` (CAS `revision`); ô giá nhận "4.250.000", cảnh báo không chặn khi giá 0 hoặc ngoài 500.000–100.000.000 đ; Báo pass / Báo sắp trống chỉ ở phòng đang có khách (`rented`/`soon`/`pass`, không lock, không giữ sang nhượng). Điện thoại mặc định lọc "Còn chào được" (mọi phòng trừ đã thuê / giữ chỗ; vẫn gồm lock, pass, chờ sang nhượng), bộ lọc toà + tình trạng gộp một nút thu gọn; ô tìm có chữ khi bộ lọc còn mặc định thì tìm trên mọi tình trạng (để báo sắp trống / pass phòng đang có khách); bộ lọc đang ẩn phòng thì có dòng "Đang ẩn N phòng đã thuê / giữ chỗ" và lô "Cập nhật nhiều phòng" nói rõ các phòng đó không nằm trong lô. |
| Link chia sẻ | [ShareTokensTab.tsx](src/components/sale-phong/ShareTokensTab.tsx) | `manage_tokens` | CRUD token `/r/:token`: tạo (RPC), copy link, mở thử, đổi nhãn, **thu hồi/khôi phục** (`revoked`), xoá hẳn. |
| Cài đặt hiển thị | [DisplaySettingsTab.tsx](src/components/sale-phong/DisplaySettingsTab.tsx) | `manage_settings` | `soon_days` (số ngày báo "sắp trống", 0–365), hotline hiển thị, `show_rented` (lưu sẵn, **chưa wire vào RPC**). Bảng "điền như Excel" (desktop [RoomListSheetEditor](src/components/sale-phong/RoomListSheetEditor.tsx), mobile [MobileDisplaySettings](src/components/sale-phong/mobile/MobileDisplaySettings.tsx), chung [useRoomListSheetDraft](src/components/sale-phong/useRoomListSheetDraft.ts)) ghi thẳng `buildings.public_contact_phone` và `rooms.sale_note/rent_price/area/room_type/amenities/sale_status_note` (RLS `rooms.edit`). `sale_status_note` = TÌNH TRẠNG gõ tay chỉ cho ảnh/bảng (reader trong app), lưu kèm `sale_status_note_key` = `sale_fact_key` lúc gõ; reader chỉ trả chữ khi khoá còn khớp tình trạng tự tính hiện tại; trigger `trg_rooms_clear_sale_status_note` xoá chữ + khoá khi `rooms.status` đổi (vòng cho thuê trọn vẹn có khoá trùng). |
| Thông tin sale (tên cũ "Hình ảnh sale", đổi `1da1221`) | [SaleImagesTab.tsx](src/components/sale-phong/SaleImagesTab.tsx) | `manage_images` | Theo **phòng**: nội thất (`rooms.amenities`, tag-input) + ảnh (`rooms.images`), có **đồng bộ ảnh sang các phòng "cùng mẫu"** (`0855674`) và upload nhiều ảnh cùng lúc; theo **toà**: liên hệ QL/map + ảnh bìa (`buildings.images`). Ảnh upload qua Worker lên **R2** (§2.5). |
| Khách nhờ sale | [PassListingsTab.tsx](src/components/sale-phong/PassListingsTab.tsx) | `manage_pass_listings` | Quản lý `room_pass_listings` (§2.7): điền sẵn khách đại diện, ngày trống, cờ "Liên hệ quản lý". |
| Sơ đồ tòa nhà | [FloorPlanEditorTab.tsx](src/components/sale-phong/floor-editor/FloorPlanEditorTab.tsx) | `edit_floor_plan` | Editor **kéo-thả** vị trí phòng / thang máy / cầu thang / hành lang theo từng tầng → lưu `buildings.floor_layouts` (jsonb). |
| Thống kê | [AnalyticsTab.tsx](src/components/sale-phong/AnalyticsTab.tsx) | `view_analytics` | Báo cáo đo đếm trang công khai: KPI tổng quan, phòng được xem nhiều, theo thời gian, theo link, lỗi — 7 RPC `pra_*` (§2.8/§4.8). Ô lọc toà dùng [BuildingFilterSelect](src/components/buildings/BuildingFilterSelect.tsx) (phẳng, đơn-chọn, `3c3b7fa`); bộ lọc giữ qua F5 (`usePersistedState`). |

Trên **điện thoại** (`usePhoneViewport`) entry rẽ nhánh sang [SalePhongMobilePage.tsx](src/pages/sale-phong/SalePhongMobilePage.tsx) (`17be739` + redesign `386665e`): mặc định là chế độ **"Cập nhật"** (bảng cập nhật phòng nội bộ); chế độ **"Phòng trống" in-app** nhúng nguyên `PhongTrongPage` với data từ `useMyAvailableRooms` (chỉ đọc khi đang mở chế độ này, xem §4.5), chế độ "Quản lý" là 6 màn mobile-native riêng dưới [src/components/sale-phong/mobile/](src/components/sale-phong/mobile/MobileShareTokens.tsx) (cùng gate quyền như desktop).

### 1.3. Trang "Thu tiền" `/thu-tien`

- Page phụ mobile-first ([ThuTien.tsx](src/pages/ThuTien.tsx) + bộ component [src/components/thu-tien/](src/components/thu-tien/RoomCellGrid.tsx)), style riêng `thu-tien.css` scope dưới `.tt-page` (font Be Vietnam Pro / Space Mono), lazy-load. Sidebar *Tài chính → Thu tiền*. Desktop ≥1024px có thêm cột trái [ManagePanel](src/components/thu-tien/ManagePanel.tsx) (bảng quản lý/báo cáo dùng chung data với khung phone).
- Vẫn là "view nghiệp vụ" trên domain [07 Hoá đơn](07-hoa-don-thanh-toan.md) + [08 Thu chi](08-thu-chi-so-quy.md). Đọc hoá đơn = **1 query duy nhất cho CẢ KỲ mọi toà** (`8190d18`, key `['invoices','thu-tien',month]` — §5.4), lưới ô phòng 3 màu (Chưa thu / Một phần / Đã thu), thao tác **Thu đủ** (1 chạm), **Thu một phần** (bàn phím số nhập theo nghìn) hoặc **form nhiều dòng TM/TK/TT** trong drawer. Khối đóng phí NCC đã được mở rộng từ Điện/Nước thành **Đóng tiền tập trung theo kỳ** (§2.6).
- Mỗi lần thu = ghi **`payments` + phiếu thu `income_expenses`** (xem §4.7) — đúng dòng dữ liệu của nút "Thu tiền" trong trang Hoá đơn, không phát minh đường ghi mới.
- Route gate `RequirePermission module="thu_tien"`; quyền chi tiết `thu_tien.view / collect / undo / report` (fallback legacy `invoices.record_payment`, riêng `report` fallback `invoices.view` — xem [permissionPages.ts](src/lib/permissionPages.ts)).
- Ngoài thu tiền còn 3 lối phụ trên header: **Bàn giao tiền mặt** ([HandoverSheet](src/components/thu-tien/HandoverSheet.tsx), xem [08 Thu chi](08-thu-chi-so-quy.md) + báo cáo bàn giao), **Đóng phí theo kỳ** ([PeriodFeePanel](src/components/thu-tien/PeriodFeePanel.tsx) desktop / [PeriodFeeSheet](src/components/thu-tien/PeriodFeeSheet.tsx) mobile) và nút mở báo cáo **Chu kỳ Thu → Bàn giao** `/reports/finance/thu-ban-giao` (quyền `reports_finance.collection_cycle`).

---

## 2. Cấu trúc dữ liệu

### 2.1. Bảng `public_room_share_tokens` — token chia sẻ trang công khai

Migration [20260606120000_public_room_share_phong_trong.sql](supabase/migrations/20260606120000_public_room_share_phong_trong.sql).

| Cột | Ý nghĩa |
|---|---|
| `token` | **PK**, chuỗi base-57 (6 ký tự, trùng thì bump 8) — chính là path `/r/:token`. Không chứa thông tin owner. |
| `owner_id` | FK → `auth.users` (CASCADE). Chủ data được lộ ra — **chỉ phía server**, RPC dùng để lọc; không bao giờ trả về client anon. |
| `label` | Nhãn gợi nhớ (vd "Gửi sale khu Gò Vấp"). |
| `revoked` | `true` = thu hồi link (RPC trả NULL → trang báo "Liên kết không hợp lệ"). Có thể khôi phục. |
| `created_at` | Audit. |

RLS: policy `prst_owner_all` FOR ALL TO **authenticated** `owner_id = auth.uid()` — owner tự CRUD token của mình. **`anon` không có quyền nào trên bảng**; chỉ đọc gián tiếp qua RPC SECURITY DEFINER.

### 2.2. Bảng `public_room_settings` — cấu hình hiển thị (1 dòng / owner)

Migration [20260607090000_public_room_settings.sql](supabase/migrations/20260607090000_public_room_settings.sql).

| Cột | Ý nghĩa |
|---|---|
| `owner_id` | **PK**, FK → `auth.users`. 1 dòng / owner, áp cho **mọi** token của owner. |
| `soon_days` | Số ngày trước khi HĐ hết hạn thì phòng báo "Sắp trống" (CHECK 0–365, default 30). |
| `show_rented` | Lưu sẵn cho UI — **CHƯA wire vào RPC** (ẩn phòng đã thuê sẽ làm thủng sơ đồ tầng). |
| `hotline_id` | Override hotline hiển thị (NULL = hotline active đầu tiên của owner, bảng `hotlines`). |
| `updated_at` | Audit. |

RLS owner-only như trên. Thiếu dòng → RPC dùng mặc định (30 ngày, hotline đầu).

### 2.3. Cột mới trên `rooms` / `buildings` (phục vụ trang công khai)

| Bảng.Cột | Migration | Ý nghĩa |
|---|---|---|
| `rooms.sale_note` | `20260607120000` | Ô **"Khuyến mãi"** — promo riêng phòng, **gửi khách được**. Tách khỏi `description`. |
| `rooms.room_type` | `20260607130000` | "Loại phòng" (Gác, Ban công, Studio…) — trước đây suy sai từ `max_occupants`. |
| `rooms.sale_bonus_note` | `20260607140000` | Ô **"Thưởng sale"** — **nội bộ**, RPC vẫn trả về nhưng UI chỉ hiện cho sale (không nằm trong text chia sẻ khách). |
| `rooms.images` | (sẵn có) | jsonb string[] — sau đợt migrate R2 (`525cf93`) giá trị là **URL đầy đủ trên `img.chillhome.io.vn`** (126 ảnh cũ đã rewrite); path trần còn sót vẫn fallback về public URL Supabase (§2.5). |
| `buildings.floor_layouts` | `20260607090100` | **Sơ đồ toạ độ thủ công per-tầng** (jsonb). Shape: `{ "<floor>": { canvasW, canvasH, corridor{x,y,w,h}, fixtures[{id,kind:'elevator'\|'stairs',x,y,w,h}], rooms{ "<room_id>": {x,y,w,h} } } }`. NULL / thiếu tầng / thiếu phòng → client tự sinh `layoutFloor()` fallback. RLS kế thừa `buildings` (owner-scoped). |
| `buildings.public_contact_name/phone` | `20260607140000` | Liên hệ QL **riêng từng toà** (nút Gọi/Zalo); trống → dùng hotline chung. |
| `buildings.public_map_url` | `20260607140000` | Link Google Maps "Chỉ đường" riêng toà; trống → search theo địa chỉ. |
| `buildings.public_lift_type` | `20260607150000` | `"Thang máy"` \| `"Thang bộ"` — hiện ở Mô tả toà. |
| `buildings.images` | (sẵn có) | Ảnh bìa toà cho header từng toà trên trang công khai. |

### 2.4. RPC

| RPC | Grant | Vai trò |
|---|---|---|
| `get_public_available_rooms(p_token)` | **anon** + authenticated | API đọc duy nhất của trang công khai. SECURITY DEFINER: token → `owner_id` → trả jsonb `{areas, buildings, rooms, contact}`. Token sai/`revoked` → **NULL**. Đã qua nhiều vòng CREATE OR REPLACE: bản gốc `20260606120000` → v2 `20260607090400` (soon_days/hotline/floor_layouts/ảnh toà) → `…120000` (sale_note) → `…130000` (room_type) → `…140000` (sale_bonus_note + public_contact_* + map_url) → `…150000` (`public_lift_type`, `elec_rate` từ `building_services` join `services` có `unit ILIKE 'kwh'`) → `20260611120000` (**`area_ids[]`** từ `area_buildings` sau khi `buildings.area_id` bị DROP, xem [11 Phân quyền/Khu vực]) → `20260617090100` (`status_public='pass'` cho `room_pass_listings`, §2.7) → `20260617100100` (`pass_avail_date`) → [20260627120000_public_rooms_include_moveout.sql](supabase/migrations/20260627120000_public_rooms_include_moveout.sql) (`soon` gộp thêm khách đã đăng ký `contracts.expected_move_out_date`, §4.2) → `20260629000000` (move-out tôn trọng cửa sổ soon) → bản **mới nhất [20260629100000_room_pass_listings_contact_manager.sql](supabase/migrations/20260629100000_room_pass_listings_contact_manager.sql)** (`pass_contact_manager` — che SĐT khách khi cờ bật) → bản **mới nhất [20260727120000_public_rooms_hide_held_by_deposit.sql](supabase/migrations/20260727120000_public_rooms_hide_held_by_deposit.sql)** (nhánh `room_has_holding_deposit(rm.id) → 'rented'` đặt SAU `pass`, TRƯỚC `soon`: phòng đã có cọc giữ chỗ bị khoá kể cả khi đang "Sắp trống"). ⚠️ Khi sửa tiếp phải base trên bản `20260727120000` **và đồng bộ luôn `get_my_available_rooms`** (dòng dưới). |
| `get_my_available_rooms(p_organization_id)` | authenticated | **Bản in-app (không token) MIRROR của `get_public_available_rooms`** — từ đợt 2 (25/11/2026) theo công ty đang chọn và quyền xem phòng (trước đó: suy owner từ caller — owner/super → chính mình; staff → `staff_assignments.user_id`), rồi chạy **cùng khối truy vấn**, trả **cùng payload** `{areas, buildings, rooms, contact}` để FE tái dùng `mapPayloadToBuildings` + nguyên UI. Migration [20260624000000](supabase/migrations/20260624000000_get_my_available_rooms.sql), fix đồng bộ [20260627120000_fix_get_my_available_rooms_area_ids.sql](supabase/migrations/20260627120000_fix_get_my_available_rooms_area_ids.sql). ⚠️ **2 RPC song song — sửa 1 hàm PHẢI sửa hàm kia**: bản in-app từng drift (còn đọc `buildings.area_id` đã DROP → 400, tab "Phòng trống" in-app rỗng) trước khi được fix. FE: [useMyAvailableRooms.ts](src/hooks/useMyAvailableRooms.ts). |
| `log_public_room_events(p_token, p_events)` | **anon** + authenticated | RPC ghi **batch** sự kiện đo đếm ẩn danh vào `public_room_events` (§2.8). SECURITY DEFINER: validate token chưa revoke, resolve `owner_id` server-side, cắt ≤50 event/batch, clamp text/duration/metadata, lọc `event_type` lạ, **không bao giờ ném lỗi cho anon** (EXCEPTION → 0). Từ [20260831023937](supabase/migrations/20260831023937_public_room_events_ghi_loi_ben_vung.sql) ghi **từng dòng trong sub-transaction** — dòng hỏng chỉ mất chính nó, không kéo cả lô (§4.9). Từ [20261124171545](supabase/migrations/20261124171545_link_chia_se_va_thong_ke_ghi_ro_cong_ty.sql) ghi `organization_id` của link tường minh (trước đó sự kiện không có phòng/toà của link người thuộc hai công ty bị bỏ im lặng từ 03/09/2026) và đếm dòng hỏng vào `app_private.public_room_event_budgets.so_loi` + `loi_cuoi_ma` (SQLSTATE); dòng hỏng tính vào hạn mức 5.000/link/ngày, `RAISE WARNING` một lần mỗi link mỗi ngày (lúc `so_loi` rời 0); `duration_ms`/`dwell_ms` kẹp trước khi ép kiểu. Migration gốc [20260621100000](supabase/migrations/20260621100000_public_room_analytics.sql). |
| `pra_summary` / `pra_timeseries` / `pra_top_rooms` / `pra_funnel` / `pra_by_token` / `pra_errors` / `pra_error_groups` | authenticated | 7 RPC báo cáo cho tab "Thống kê" (lọc khoảng ngày / token / toà / loại trừ lượt xem nội bộ `is_staff`). Migration [20260621100100](supabase/migrations/20260621100100_public_room_analytics_reports.sql); FE hook [usePublicRoomsAnalytics.ts](src/hooks/usePublicRoomsAnalytics.ts). |
| `upsert_room_pass_listing` / `set_room_pass_listing_active` / `delete_room_pass_listing` / `pass_listing_form_rooms` / `pass_listing_room_customers` | authenticated (REVOKE anon) | Ghi/đọc-form "phòng khách nhờ sale" (§2.7). SECURITY DEFINER tự gán `user_id`=owner + guard quyền theo scope tòa. Migration gốc [20260617090000](supabase/migrations/20260617090000_room_pass_listings.sql); `upsert` đã đổi chữ ký 2 lần: +`p_avail_date` ([20260617100000](supabase/migrations/20260617100000_room_pass_listings_enhance.sql)) rồi +`p_contact_manager` ([20260629100000](supabase/migrations/20260629100000_room_pass_listings_contact_manager.sql)). `pass_listing_room_customers(room_id)` trả khách thuê HĐ active để FE điền sẵn SĐT/tên khách đại diện. |
| `create_public_room_token(p_label, p_organization_id)` | authenticated (REVOKE anon) | Tạo token cho người gọi ở **công ty đang chọn**: kiểm thành viên ACTIVE (`my_org_ids`) và quyền `sale_phong.manage_tokens` (mọi phạm vi; super admin giữ đường cũ), ghi `organization_id` tường minh; không gửi công ty thì chỉ nhận khi người gọi thuộc đúng một công ty (nhiều công ty ⇒ 22023). Từ cùng migration, `anon`/`authenticated` mất quyền INSERT thẳng bảng `public_room_share_tokens` (link chỉ sinh qua RPC này); từ đợt 2 đổi nhãn/thu hồi/khôi phục/xoá đi qua `manage_public_room_token_v1` (UPDATE/DELETE thẳng bảng đã REVOKE). Tái dùng `gen_contract_public_code(6)` (base-57, không ký tự dễ nhầm), retry chống trùng 10 lần rồi bump 8 ký tự. Migration gốc [20260607090300](supabase/migrations/20260607090300_create_public_room_token_rpc.sql); công ty + quyền từ [20261124171545](supabase/migrations/20261124171545_link_chia_se_va_thong_ke_ghi_ro_cong_ty.sql). |
| `recompute_room_reservation(room_id)` | (trigger gọi) | Nguồn sự thật cờ "cọc giữ chỗ": phòng `AVAILABLE` có cọc chưa-link-HĐ (kể cả phiếu **chưa duyệt**, chỉ loại `CANCELLED`/đã xoá) → `RESERVED`, và ngược lại. Migration [20260608000000](supabase/migrations/20260608000000_room_reservation_reconcile.sql), viết lại dùng helper chung ở [20260727120000](supabase/migrations/20260727120000_public_rooms_hide_held_by_deposit.sql) — xem chi tiết [04 Cọc](04-coc-giu-cho.md). |
| `room_has_holding_deposit(room_id)` | (nội bộ, REVOKE anon+authenticated) | **Predicate dùng chung** "phòng đang bị giữ bởi cọc chưa gắn HĐ" (deposits `PENDING/CONFIRMED` HOẶC phiếu IE `INCOME` có item `is_deposit`, kể cả chưa duyệt; loại `CANCELLED`/đã xoá). Được `recompute_room_reservation` (cờ `RESERVED`) và **2 RPC bảng phòng** gọi. Lý do tách: phòng **"Sắp trống"** vẫn còn HĐ hiệu lực nên `rooms.status` không thể là `RESERVED` → phải khoá bằng predicate trực tiếp trong RPC. Migration [20260727120000](supabase/migrations/20260727120000_public_rooms_hide_held_by_deposit.sql). |
| `ensure_room_deposit_type()` | authenticated | Get-or-create loại thu "Tiền cọc" của caller, **ép `is_deposit = TRUE`** (tái dùng helper `_termination_ensure_type`) — để `ie_has_deposit_item()` nhận diện phiếu cọc → trigger khoá phòng. Migration [20260608100000](supabase/migrations/20260608100000_ensure_room_deposit_type_rpc.sql) (commit `4b4f1cd`). |
| `get_or_create_deposit_account()` | authenticated | Sổ quỹ hệ thống **"CỌC (giữ hộ khách)"** (sẵn có từ module thanh lý, migration `20260603000022`) — QuickDepositModal dùng làm sổ nhận mặc định. |
| `get_period_fee_status` / `pay_period_fee` / `update_period_fee` / `cancel_period_fee` / `pay_draft_fee_voucher` / `append_fee_attachment` | authenticated | Đọc, đóng, sửa, huỷ, thanh toán phiếu nháp và đính ảnh cho phí tập trung theo kỳ (§2.6). Nền V1 `20260708130000`–`130600`, V2 `20260710120000`–`120600`. |
| `upsert_building_fee_account` / `get_period_commissions` / `get_period_maintenance` | authenticated | Cấu hình phí theo toà, trạng thái hoa hồng và nhóm bảo trì trong cùng khối Period Fee. |

> [types.ts](src/integrations/supabase/types.ts) regen lần gần nhất đã gồm đủ nhóm cột sale (`rooms.sale_note`/`sale_bonus_note`, `buildings.public_contact_*`/`public_map_url`/`public_lift_type`), bảng `room_pass_listings` (+ `avail_date`/`contact_manager`), `public_room_events`, các RPC pass/`pra_*`/`log_public_room_events`/`get_my_available_rooms` và `ensure_room_deposit_type` (một số hook vẫn gọi qua cast `as any` từ thời chưa regen — vô hại).

### 2.5. Ảnh sale: đã chuyển sang **Cloudflare R2** (egress $0) — Supabase chỉ còn là fallback

**Thay đổi kiến trúc storage lớn nhất của module** (commit `525cf93`, 2026-06-27 + fix CORS `30cc74b`): bucket `room-sale-images` chuyển sang **Cloudflare R2**, vì ảnh sale phục vụ khách anon là nguồn egress lớn nhất mà R2 miễn phí egress hoàn toàn.

```mermaid
flowchart LR
    subgraph FE["FE (CRM / trang công khai)"]
        UP["uploadFile() (storage.ts)"]
        IMG["&lt;img src&gt; hiển thị"]
        DL["Tải / Chia sẻ ảnh (fetch→blob)"]
    end
    UP -->|"compressImage() → WebP\n(imageCompress.ts: cạnh dài ≤1600, q0.82,\n<200KB bỏ qua; lỗi → giữ file gốc)"| ROUTE{"r2Config.ts\nbucket ∈ R2_PUBLIC_BUCKETS?"}
    ROUTE -->|"room-sale-images"| WK["Worker storage.chillhome.io.vn\nPUT /upload?key= (kèm access token Supabase,\nsecret R2 chỉ ở Worker)"]
    ROUTE -->|"bucket khác"| SB["Supabase Storage (như cũ)"]
    WK --> R2[("R2 bucket\nroom-sale-images")]
    R2 -->|"custom domain có edge cache"| CDN["img.chillhome.io.vn/&lt;bucket&gt;/&lt;path&gt;"]
    CDN --> IMG
    DL -->|"corsFetchUrl(): Worker GET /file?key=\n(vì bản cache cũ trên custom domain\nkhông trả header CORS)"| WK
```

- **Lớp định tuyến** [src/lib/storage/r2Config.ts](src/lib/storage/r2Config.ts): 2 set `R2_PUBLIC_BUCKETS` (hiện chỉ `room-sale-images`) và `R2_PRIVATE_BUCKETS` (**Phase 2 — còn trống, chưa làm**); bucket ngoài 2 set vẫn đi Supabase Storage. Env: `VITE_R2_PUBLIC_BASE` (= `https://img.chillhome.io.vn`) + `VITE_STORAGE_GATEWAY` (= `https://storage.chillhome.io.vn`) — thiếu env thì `r2Configured()`=false, tự rơi về Supabase. Call-site **không cần biết gì**: `uploadFile()`/`createSignedUrlFromStored()` trong [storage.ts](src/lib/storage.ts) tự đọc bảng này.
- **Upload** qua [r2Client.ts](src/lib/storage/r2Client.ts) `uploadToR2()`: Worker kiểm access token Supabase rồi mới ghi; response là URL công khai `<base>/<bucket>/<path>`; header `X-Cache-Control: immutable`. Trước upload mọi ảnh được **nén WebP client-side** ([imageCompress.ts](src/lib/imageCompress.ts)) — đuôi file đổi thành `.webp`.
- **Hiển thị**: URL R2 công khai dùng **thẳng** (không ký, cache edge). `parseR2Ref()` nhận diện URL đã migrate; R2 **riêng tư** (Phase 2) sẽ ký presigned GET qua Worker `GET /sign`.
- **Tải/chia sẻ ảnh** (fetch→blob trong DetailSheet/Lightbox) phải đi qua `corsFetchUrl()` → Worker `GET /file?key=` vì R2 custom domain không trả CORS cho bản đã cache (`30cc74b`). Hiển thị `<img>` thì không cần.
- **Ảnh thu nhỏ — cờ, MẶC ĐỊNH TẮT** (06/12/2026): `r2ThumbUrl(url, width)` trong [r2Config.ts](src/lib/storage/r2Config.ts). Chỉ khi `VITE_R2_IMAGE_RESIZE=1` mới dựng `<base>/cdn-cgi/image/width=<w>,quality=75,format=auto,fit=scale-down/<bucket>/<path>` (w chặn 64–2000); cờ tắt, URL không phải R2 hoặc là video ⇒ trả NGUYÊN URL. Chỉ dùng cho ảnh thẻ toà/thẻ phòng (800 px) và hàng ảnh của thẻ chi tiết (720 px); khung xem lớn, ảnh chia sẻ và ảnh tải luôn là ảnh gốc. Bật: zone `chillhome.io.vn` phải bật Cloudflare Image Transformations (06/12/2026 `/cdn-cgi/image/` còn trả 404), rồi đặt biến ở Vercel và build lại.
- **Link tải từng tệp**: `corsDownloadUrl(url, name)` → Worker `/file?key=<bucket/path>&dl=1&name=<tên>`, chỉ dùng ở đường lùi (link «Tải ảnh này» trong màn «Lưu ảnh», nút «Tải video» trên máy tính). Worker trong `infra/cloudflare-worker` hiện chưa đọc `dl`/`name` (không trả `Content-Disposition`), nên trình duyệt chỉ MỞ ảnh/video ở thẻ mới; câu báo trên trang nói đúng điều đó.
- **Trạng thái migrate**: Phase 1 **xong** — 126 ảnh cũ đã copy sang R2 và `rooms.images`/`buildings.images` rewrite thành URL R2. Phase 2 (10 bucket riêng tư) **chưa bật**.
- **Bucket Supabase `room-sale-images` (PUBLIC, migration [20260607090200](supabase/migrations/20260607090200_room_sale_images_bucket.sql)) vẫn tồn tại làm fallback**: adapter [supabaseData.ts](src/pages/phong-trong/supabaseData.ts) `imageUrl()` pass-through URL đầy đủ (giờ là URL R2), chỉ dựng `getPublicUrl` Supabase khi giá trị còn là storage path trần. RLS `storage.objects` như cũ: đọc = `public`; ghi/sửa/xoá = `authenticated`.

### 2.6. Thu tiền và Đóng tiền tập trung theo kỳ

- Phần thu khách đọc/ghi các bảng sẵn có: `invoices` + `invoice_items` + `payments` (domain 07), `income_expenses` + `income_expense_types` + `accounts` (domain 08), `excess_amounts` (thu dư/hoàn tác). Logic FE thuần nằm ở [src/lib/collect.ts](src/lib/collect.ts), [collectPlan.ts](src/lib/collectPlan.ts) và [duplicateCollection.ts](src/lib/duplicateCollection.ts) (cảnh báo thu trùng 30 phút); sổ nhận tiền lấy từ [useReceivingCashbooks.ts](src/hooks/useReceivingCashbooks.ts).
- Khối **Period Fee V2** dùng `building_fee_accounts` để lưu mã NCC/chủ hộ, mức tiền và sổ mặc định theo `(building_id, fee_category)`. Cờ "Không áp dụng" có nguồn duy nhất là `buildings.hidden_fixed_expenses`; cột `building_fee_accounts.not_applicable` đã deprecated.
- Lưới phí gồm 9 key `tien_nha`, `dien`, `nuoc`, `internet`, `quan_ly`, `ve_sinh`, `cong_an`, `rac`, `thang_may`; thêm các khu riêng **Hợp đồng & quyết toán** (hoa hồng môi giới · hoàn khách thanh lý · thưởng Sale), **bảo trì** và sổ **Cọc đã thu**. Trong Hợp đồng & quyết toán, phiếu đã có chỉ còn Chưa chi, Đã chi, Đã huỷ; Chi, Hoàn tác, Huỷ mở đúng hộp của trang Thu chi. Ngoại lệ tạo phiếu duy nhất tại đây là **Tạo lại** cho lần phát hành hoa hồng/thưởng Sale đã ghi nhận thất bại hoặc chưa xác minh; yêu cầu này được đối chiếu với lần tạo đã lưu, không phải thao tác tạo khoản chi mới từ bảng. Số lỗi tạo được đếm riêng trong **Cần rà soát**, không cộng số tiền thử tạo vào tổng tiền phiếu, đã chi hoặc công nợ. Khu Hợp đồng & quyết toán **chỉ có trên màn rộng** (PeriodFeePanel, từ 1024px): menu điện thoại không liệt kê nó, và nếu sheet đứng ở mục này (lựa chọn loại phí lưu chung một khoá sessionStorage với bảng máy tính — vd chọn ở máy tính rồi tải lại trang) thì hiện lời nhắc mở bằng máy tính. `get_period_fee_status` nhận diện phiếu theo `fee_type_matches` trên mọi type nhìn thấy trong các toà được phép, không lọc type theo owner vì dữ liệu thật có phiếu do nhiều người tạo.
- `pay_period_fee` nhận **tổng tiền của cả khoảng kỳ**; `start_date/end_date` trên item làm nguồn accrual để báo cáo chia theo tháng. Có chip số kỳ và nhập tuỳ ý 1–36 kỳ. RPC chống đóng trùng phiếu APPROVED, trả cảnh báo trước khi user force ghi.
- Đóng phí hay điện nước: chọn sổ mình giữ và có ảnh thì phiếu Đã chi luôn; thiếu một thứ thì phiếu nằm ở Chưa chi và màn nói rõ thiếu gì. Phiếu định kỳ sinh ra ở Chưa chi, sổ trống.
- Chi, Hoàn tác, Huỷ từng phiếu ngay trên bảng mở đúng hộp của trang Thu chi (`src/components/thu-chi`), bảng này không có cửa tiền riêng. Sửa tiền, kỳ của phiếu Chưa chi qua `update_period_fee`; ảnh thêm ngay trong hộp Chi. Bảo trì đọc các phiếu batch/đơn hiện có để tránh tạo lại. Căn cứ hoa hồng theo kỳ ký (`get_period_commissions`) nay chỉ khu Hợp đồng & quyết toán đọc (`useContractSettlement`); modal "Chi hoa hồng môi giới" cũ và hai sổ "chi thanh lý"/"thưởng Sale" đã gỡ khỏi trang 23/09/2026.
- FE hiện hành: [usePeriodFees.ts](src/hooks/usePeriodFees.ts) + [usePeriodFeeState.ts](src/hooks/usePeriodFeeState.ts), [PeriodFeePanel](src/components/thu-tien/PeriodFeePanel.tsx) desktop và [PeriodFeeSheet](src/components/thu-tien/PeriodFeeSheet.tsx) mobile. Các surface `UtilityDesktopPanel`/`UtilityBillSheet` cũ đã XOÁ 31/08/2026 (dead code — audit /thanh-toan P3-01); cần thì xem git history.

### 2.7. Bảng `room_pass_listings` — "phòng khách nhờ sale / pass" (2026-06-17)

Khách đang thuê nhờ công ty **sale / pass / sang phòng giùm**. Phòng đó đang có HĐ `ACTIVE` nên bị `status_public='rented'` và không lên kênh. Bảng này là **lớp overlay ĐỘC LẬP** đánh dấu phòng cần đăng lại — **KHÔNG đụng `rooms.status` / hợp đồng** (tránh `recompute_room_reservation`). Migration [20260617090000_room_pass_listings.sql](supabase/migrations/20260617090000_room_pass_listings.sql).

| Cột | Ý nghĩa |
|---|---|
| `user_id` | = `buildings.user_id` (OWNER tòa — để trang public match owner-của-token), **KHÔNG** phải `auth.uid()` của nhân viên tạo. |
| `building_id`, `room_id` | Phòng nội bộ được pass (FK). Partial unique `(room_id) WHERE active` — mỗi phòng tối đa 1 listing bật. |
| `contact_name` / `contact_phone` | **SĐT + tên KHÁCH** — hiển thị công khai thay hotline/QL. **Expose CÓ Ý** qua RPC (opt-in nhập tay; ngoại lệ so với quy tắc "anon không thấy khách thuê"). Bị **che khi `contact_manager=true`** (dòng dưới). |
| `contact_manager` | (mới `d890022`, migration [20260629100000](supabase/migrations/20260629100000_room_pass_listings_contact_manager.sql)) `true` = khách không muốn lộ số: **RPC public KHÔNG trả** `contact_phone/contact_name` (chỉ trả cờ `pass_contact_manager`); trang công khai hiện badge "Liên hệ quản lý" + nút Gọi dùng SĐT QL/hotline của tòa. SĐT khách **vẫn lưu và hiển thị nội bộ** trong tab quản trị. |
| `avail_date` | (mới `82901b4`, migration [20260617100000](supabase/migrations/20260617100000_room_pass_listings_enhance.sql)) Ngày dự kiến trống (tuỳ chọn) — trang công khai hiện "Dự kiến trống từ …". |
| `sale_policy` | Chính sách sale **do khách đặt** (vd "Giảm khách 500k tháng đầu…"). |
| `pass_price` | Giá pass (NULL → fallback `rooms.rent_price`). |
| `active`, `created_by` | Bật/tắt hiển thị; audit người tạo. |

- **RLS**: SELECT = owner OR `can_access_building(building_id)`; **KHÔNG có policy ghi** → ghi trực tiếp bị chặn, ép qua RPC.
- **RPC ghi SECURITY DEFINER**: `upsert_room_pass_listing` (chữ ký hiện tại có thêm `p_avail_date`, `p_contact_manager`) / `set_room_pass_listing_active` / `delete_room_pass_listing` — gán `user_id`=owner, guard `can_manage_pass_listing` (owner OR `can_do_on_building('sale_phong','manage_pass_listings'|'edit', building)`). RPC form: `pass_listing_form_rooms()` trả phòng trong scope nhân viên (KHÔNG lọc AVAILABLE); `pass_listing_room_customers(room_id)` trả khách thuê HĐ active để **điền sẵn khách đại diện + cho chọn khách khác** (chỉ user trong scope tòa, KHÔNG mở anon). REVOKE anon, GRANT authenticated.
- **Nhân viên có quyền** quản lý được (scope tòa qua RBAC như `income_expenses`), không chỉ owner. Quyền catalog: `sale_phong.manage_pass_listings` (fallback `edit`).
- **FE**: tab "Khách nhờ sale" trong `/sale-phong` ([PassListingsTab](src/components/sale-phong/PassListingsTab.tsx) + bản mobile [MobilePassListings](src/components/sale-phong/mobile/MobilePassListings.tsx) + [usePassListings](src/hooks/usePassListings.ts)); trang công khai render `RoomStatus='pass'` (hồng, [phongTrong.css](src/pages/phong-trong/phongTrong.css) `--st-pass`) với chính sách + giá pass của khách; [DetailSheet](src/pages/phong-trong/PhongTrongSheet.tsx) nút Gọi/Zalo trỏ **SĐT khách** ("Gọi khách") hoặc **QL tòa/hotline** ("Gọi Quản Lý") tuỳ `passContactManager`; text chia sẻ cũng thay dòng liên hệ tương ứng. Xem MEMORY `project_room_pass_listings`.

### 2.8. Bảng `public_room_events` — bộ đo đếm trang công khai (2026-06-21, `71858f3`)

Migration [20260621100000_public_room_analytics.sql](supabase/migrations/20260621100000_public_room_analytics.sql) (bảng + RPC ghi) và [20260621100100_public_room_analytics_reports.sql](supabase/migrations/20260621100100_public_room_analytics_reports.sql) (6 RPC đọc `pra_*`).

| Cột | Ý nghĩa |
|---|---|
| `token`, `owner_id` | Attribution về link chia sẻ; `owner_id` **resolve server-side từ token** (không tin client) — phục vụ RLS + báo cáo. |
| `session_id` | Client tạo, 1 / lượt truy cập / tab (giữ trong `sessionStorage` để StrictMode remount không sinh session mới). |
| `event_type` | CHECK 14 loại: `session`, `impression`, `building_select`, `view_mode`, `room_open`, `image_view`, `floorplan_view`, `contact_click`, `share`, `download`, `directions`, `favorite`, `deposit_dialog`, `error`. |
| `room_id` / `building_id` | **KHÔNG FK** (bảng anon-ghi, phòng có thể bị xoá) — kèm snapshot `room_name`/`room_code`/`building_name` để báo cáo sống sót khi phòng bị xoá. |
| `duration_ms` | Tổng thời gian **đang hiển thị** trang (Page Visibility) — event `session`; báo cáo lấy MAX/session. |
| `dwell_ms` | Thời gian ở lại 1 phòng — event `room_open`. |
| `metadata` | jsonb: `ua`, `referrer`, `view_mode`, **`is_staff`** (đánh dấu lượt xem nội bộ để báo cáo loại trừ), `error{...}`. |

- **RLS**: bật, nhưng **ghi đi hoàn toàn qua RPC SECURITY DEFINER** (bypass) → không có INSERT policy, `REVOKE ALL FROM anon`. SELECT chỉ cho chủ (self / staff-của-chủ qua `current_visible_owner_ids()` / admin).
- 5 index theo `(owner_id, created_at)` / token / room / type / session phục vụ 6 RPC `pra_*`.

---

## 3. Sơ đồ quan hệ dữ liệu

```mermaid
erDiagram
    auth_users ||--o{ public_room_share_tokens : "owner_id"
    auth_users ||--o| public_room_settings : "owner_id (1-1)"
    auth_users ||--o{ hotlines : "user_id"
    auth_users ||--o{ buildings : "user_id"
    public_room_share_tokens ||--o{ public_room_events : "token (attribution)"

    public_room_share_tokens {
        text token PK "base-57, path /r/:token"
        uuid owner_id FK
        text label
        boolean revoked
    }
    public_room_events {
        uuid owner_id "resolve tu token, khong tin client"
        text session_id "1 / luot truy cap / tab"
        text event_type "14 loai (session, impression...)"
        uuid room_id "KHONG FK + snapshot name/code"
        int duration_ms "thoi gian xem trang"
        int dwell_ms "thoi gian o 1 phong"
        jsonb metadata "ua, is_staff, error..."
    }
    rooms ||--o| room_pass_listings : "partial unique (room_id) WHERE active"
    room_pass_listings {
        uuid user_id "OWNER toa, khong phai NV tao"
        text contact_name_phone "SDT KHACH - che khi contact_manager"
        boolean contact_manager "an SDT khach, goi QL"
        date avail_date "du kien trong tu"
        numeric pass_price
        boolean active
    }
    public_room_settings {
        uuid owner_id PK "1 dong / owner"
        int soon_days "0-365, default 30"
        boolean show_rented "chua wire vao RPC"
        uuid hotline_id "override hotline"
    }
    buildings ||--o{ rooms : "building_id"
    buildings ||--o{ building_services : "elec_rate (kwh)"
    buildings {
        jsonb floor_layouts "so do toa do per-tang"
        jsonb images "anh bia toa"
        text public_contact_name
        text public_contact_phone
        text public_map_url
        text public_lift_type
    }
    rooms {
        jsonb images "URL R2 img.chillhome.io.vn"
        text sale_note "Khuyen mai - gui khach"
        text sale_bonus_note "Thuong sale - noi bo"
        text room_type
        room_status status "AVAILABLE/RESERVED/..."
    }
    contracts }o--|| rooms : "status_public suy tu HD"
    income_expenses }o--o| rooms : "phieu coc giu cho"
    income_expenses {
        uuid room_id FK
        uuid contract_id "NULL = coc giu cho"
        text approval_status
    }
```

Quan hệ "ảo" quan trọng (không FK): RPC `get_public_available_rooms` **đọc xuyên** `public_room_share_tokens → buildings/rooms/areas/hotlines/contracts/building_services/room_pass_listings` bằng SECURITY DEFINER — token là "chìa khoá" duy nhất anon có (cả để đọc lẫn để **ghi** sự kiện qua `log_public_room_events`). RPC `get_my_available_rooms` đi cùng đường nhưng thay token bằng ngữ cảnh caller đã đăng nhập.

---

## 4. Quy tắc nghiệp vụ & tự động hoá

### 4.1. Mô hình bảo mật token (public read qua RPC, không mở bảng)

- Chuỗi token **ngẫu nhiên, không chứa owner_id**; URL không lộ gì. `anon` không SELECT được bảng nào — chỉ EXECUTE 2 RPC: `get_public_available_rooms` (đọc; tự map token → owner và **không trả** `user_id`/hợp đồng/khách thuê/công nợ ra payload — ngoại lệ duy nhất là contact phòng `pass` do khách opt-in, §2.7) và `log_public_room_events` (ghi sự kiện đo đếm, cũng validate token, §2.8).
- Thu hồi tức thời: set `revoked = true` → mọi request sau trả NULL → trang hiện "Liên kết không hợp lệ hoặc đã hết hạn". Khôi phục được (khác Xoá — mất hẳn).
- Thiếu token thì không truy vấn; token không hợp lệ/đã thu hồi, danh sách rỗng hợp lệ và lỗi đọc dữ liệu là các kết quả khác nhau. Không thay bằng phòng mẫu hoặc coi lỗi đọc là phòng trống.

### 4.2. Trạng thái phòng để sale (28/09/2026)

Đọc tình trạng ở thực tế, báo trả rõ ràng, giữ chỗ và việc dọn/sửa; không chỉ nhìn cờ trạng thái phòng hoặc ngày hết hạn hợp đồng.

| Hiển thị | Cách hiểu và việc cần làm |
|---|---|
| Trống | Khách cũ đã trả hoặc phòng chưa có khách; không có giữ chỗ đang hiệu lực ngăn nhận khách khác. |
| Sắp trống | Khách đang ở đã báo trả với ngày dự kiến. Ngày hết hạn hợp đồng tự nó không phải báo trả. |
| Cần xác nhận ngày trống | Báo trả đã quá hẹn; hỏi lại khách và cập nhật ngày hoặc xác nhận trả phòng. |
| Đang dọn/sửa | Có thể đưa lên sale, kèm ngày dự kiến sẵn sàng nếu biết. Chưa biết hoặc quá hẹn thì cần xác nhận lại; chưa nhận khách mới cho đến khi xác nhận sẵn sàng. |
| Đã thuê / giữ chỗ | Phòng đang có khách hoặc đã có người giữ lượt nhận tiếp theo; không nhận thêm một giữ chỗ khác. |
| Đã cọc · người gửi · N ngày | CHỈ bảng Cập nhật của trang Sale (nhãn nội bộ riêng, không phải `saleFact.label`): phòng bị che vì đang giữ bằng cọc chờ hợp đồng — đợt giữ chỗ đang mở của #499 (người gửi trên phiếu đầu, ngày nhận phiếu đầu, các mã phiếu) hoặc phiếu thu cọc treo chưa nối đợt (khoá `deposit_hold` của `get_sale_room_inventory_v1` / `get_my_available_rooms`). Tên người gửi, mã phiếu chỉ trả cho người có `deposits.view` ở toà (hai reader tính phạm vi một lần); người chỉ xem phòng / trang Sale thấy «Đã cọc · N ngày» và số phiếu. Quá 14 ngày chưa có hợp đồng thì tô cảnh báo; không tự gỡ giữ phòng vì tiền đã thu. Phòng giữ chỗ vẫn nhận cọc bổ sung vào cùng đợt (#499); phòng chỉ có cọc giữ chỗ (chưa ai ở) không có Báo pass / Báo sắp trống. Sale phòng đợt 3, 25–26/11/2026. |
| Đang giữ chỗ | Nhãn CÔNG KHAI của phòng đang giữ bằng cọc (`saleFact.label`): «Phòng trống» trong app, tin «Chia sẻ» gửi khách, cột Tình trạng của ảnh / bảng danh sách, Copilot. Không bao giờ có tên người cọc hay mã phiếu (`shareText.ts`, review #502). Phiếu cọc treo ở phòng còn khách ở thì vẫn theo tình trạng phòng («Đã thuê / giữ chỗ»). Link công khai, bot Zalo, Hermes không có khoá `deposit_hold`, chỉ thấy «đã thuê». |
| Đã chốt tạm | Phòng Trống / Sắp trống đang có Lock tạm (§4.6.1). Kênh công khai, ảnh danh sách và tin Zalo coi như `rented`; chỉ danh sách trong app có thêm nhãn "Đã chốt tạm · còn X giờ · bởi …". |

Phòng đang ở có hồ sơ nhờ sale/nhượng riêng phải đọc điều kiện hồ sơ đó; không coi là phòng đã trống. Người phụ trách dọn/sửa có thể bổ sung sau, nhưng trạng thái sẵn sàng phải được xác nhận trước khi khách mới nhận phòng.

Trang công khai, danh sách trong ứng dụng và chức năng đọc phòng của Hermes dùng chung quy tắc xác định tình trạng phòng để sale. Mã nguồn worker Zalo đã cập nhật; chưa xác minh worker đang chạy đã được triển khai phiên bản này, xem [18 Zalo](18-zalo-chat.md). Tin phòng trống của worker ([vacant-rooms.js](worker/lib/vacant-rooms.js), 06/12/2026): nhóm quận lấy `district` của toà, trống ⇒ «Khác» (không lùi về tên cụm quản lý như JOEY); số phòng và thứ tự theo `code` rồi tên. Chỉ sửa mã — worker trên VPS chưa triển khai bản này.

### 4.3. Sơ đồ tầng: layout thủ công + fallback tự sinh

- Mỗi toà/tầng có thể có layout thủ công trong `buildings.floor_layouts` (vẽ ở tab "Sơ đồ tòa nhà"). Client render bằng [floorLayoutShared.ts](src/pages/phong-trong/floorLayoutShared.ts): `applyStoredLayout()` nếu tầng có layout, ngược lại `layoutFloor()` tự xếp theo toạ độ (export từ `sampleData.ts`).
- Phòng **không có** trong layout (mới tạo, đổi tầng) được xếp tạm — trang công khai **luôn vẽ đủ phòng**; key phòng mồ côi (đã xoá) bị bỏ qua khi render, dọn ở lần Lưu kế tiếp của editor.
- Adapter chỉ giữ **tầng còn ≥1 phòng free/soon/pass** (ẩn tầng đã full khỏi chế độ Sơ đồ); `freeCount` của toà cũng đếm cả 3 loại này (`145b65a`/`5daa871`).
- Editor ([FloorPlanEditorTab.tsx](src/components/sale-phong/floor-editor/FloorPlanEditorTab.tsx)): seed tầng chưa có layout từ `seedFromAuto()`, undo stack 30 bước, snap lưới, "Tự sắp xếp" reset về auto, Lưu ([useFloorLayoutSave](src/hooks/useFloorLayoutSave.ts) + [floorLayoutSave.ts](src/components/sale-phong/floor-editor/floorLayoutSave.ts)) chỉ gửi **tầng đã sửa**: đọc lại `floor_layouts` + `updated_at`; tầng đã sửa mà bản máy chủ khác mốc lúc mở toà (và khác bản của mình) ⇒ báo "Đã có người sửa sơ đồ tầng …", không ghi; ngược lại gộp lên bản mới nhất và UPDATE có điều kiện `updated_at` (trigger `set_buildings_updated_at`). 0 dòng do người khác ghi chen thì đọc lại, thử tối đa 3 lần; 0 dòng mà `updated_at` không đổi ⇒ báo thiếu quyền. Còn tầng chưa lưu thì hỏi trước khi đổi toà / đổi tab / đóng trang (`beforeunload`). Đổi trang trong app bằng menu chưa hỏi (router `BrowserRouter` không có `useBlocker`).

### 4.4. Gotcha gọi RPC public từ supabase-js (xem MEMORY `project_supabase_rpc_schema_gotcha`)

Gọi `supabase.rpc(...)` **như method** (giữ `this`) hoặc `supabase.rpc.bind(supabase)` — **không** tách `const { rpc } = supabase` ra biến rời, kẻo client mất cấu hình schema và PostgREST resolve nhầm thành `api.<fn>` → 404. Request RPC public phải mang header `Content-Profile: public`. Cả [usePhongTrong.ts](src/pages/phong-trong/usePhongTrong.ts) (cast nhưng gọi method) lẫn QuickDepositModal (`rpc.bind(supabase)`) đều tuân theo.

### 4.5. Realtime "mềm" của trang công khai

[usePhongTrong.ts](src/pages/phong-trong/usePhongTrong.ts) đọc lại mỗi 60 giây khi trang đang hiện, và đọc ngay khi quay lại cửa sổ hoặc có mạng trở lại; không poll khi chạy nền. Lỗi liên tiếp giãn nhịp gấp đôi, tối đa 5 phút, và về nhịp gốc ngay sau một lần đọc thành công; link không hợp lệ dừng poll. Danh sách trong ứng dụng dùng reader riêng, không chạy truy vấn token công khai song song.

Nhịp chung nằm ở `roomSaleQueryInterval` / `roomSalePollingInterval` ([roomSaleFacts.ts](src/lib/roomSaleFacts.ts)); số lỗi tính là lỗi LIÊN TIẾP kể từ lần đọc thành công gần nhất (`errorUpdateCount` của TanStack cộng dồn cả đời query nên không dùng thẳng). Từ 25/11/2026 (đợt 4 «Tải nhẹ» của plan sửa trang Sale; trước đó mọi nơi 5 giây): bảng cập nhật phòng nội bộ ([useSaleRoomInventory.ts](src/hooks/useSaleRoomInventory.ts)) và danh sách «Phòng trống» trên điện thoại ([useMyAvailableRooms.ts](src/hooks/useMyAvailableRooms.ts)) đọc lại 30 giây; link công khai 60 giây. Thao tác của chính người dùng (lưu phòng, lock/gỡ lock, cọc, báo sắp trống…) vẫn hiện ngay vì mutation invalidate các khoá `sale-room-inventory`, `my-available-rooms`, `phong-trong`. Thay đổi của người khác hiện chậm tối đa một chu kỳ (cộng thời gian một lần đọc). Trên điện thoại, `get_my_available_rooms` chỉ chạy khi đang ở chế độ «Phòng trống» (kể cả hẹn giờ đọc lại ở ranh giới chính sách của [useTimedRoomSaleResult.ts](src/hooks/useTimedRoomSaleResult.ts) cũng tắt theo); ở «Cập nhật» chỉ còn vòng đọc của bảng nội bộ.

### 4.6. Giữ chỗ / Tạo cọc nhanh trên trang công khai

Nút chỉ dành cho người đã đăng nhập và có quyền hiện hữu. Từ 10/10/2026 giao diện không còn lựa chọn giữ chỗ 0 đồng: phải nhập khoản cọc dương, và ô khách nhận một khách trong danh bạ **hoặc** tên khách gợi nhớ (`customer_hint`, tối đa 120 ký tự; xem [04 §5.4](04-coc-giu-cho.md)). Giữ phòng không thu tiền dùng Lock tạm (§4.6.1). Giữ chỗ 0 đồng đã tạo từ trước vẫn hợp lệ. Khoản chưa duyệt chưa được coi là tiền đã nhận để ký hợp đồng; luồng thu và duyệt cọc vẫn theo cơ chế hiện hữu.

Với phòng sắp trống, chọn ngày dự kiến nhận không sớm hơn ngày khách cũ đã báo trả. Hết hạn giữ chỗ vẫn giữ lượt đó để người quản lý điều chỉnh hạn, bổ sung cọc hoặc hủy; không tự đưa phòng trở lại sale. Khi ký phải chọn đúng khách và hồ sơ giữ/cọc, đồng thời phòng đã được trả và sẵn sàng nhận khách. Xem [04 Cọc và giữ chỗ](04-coc-giu-cho.md).

### 4.6.1. Lock tạm: danh sách sale ẩn phòng đang lock (10/10/2026)

Quyền `sale_phong.lock_room` (nhóm Sale Phòng, mặc định chỉ vai Chủ sở hữu tổ chức) cho phép khoá bán một phòng Trống / Sắp trống 6, 12 hoặc 24 giờ, không khách, không tiền, không phiếu. Migration [20261010114500_giu_cho_ten_goi_nho_va_lock_tam_phong.sql](supabase/migrations/20261010114500_giu_cho_ten_goi_nho_va_lock_tam_phong.sql); mô hình dữ liệu và RPC xem [04 §4.19](04-coc-giu-cho.md).

- Hàm dùng chung `app_private.room_sale_workflow_fact_v1` đổi `status_public` `free`/`soon` thành `rented` (`sale_state='RENTED'`) khi phòng có lock còn hiệu lực. Vì trang công khai `/r/:token`, ảnh "Danh sách phòng trống" và tin Zalo cùng đọc thông tin sale này, phòng biến khỏi cả ba ngay khi lock; không đổi `rooms.status`.
- `get_my_available_rooms` (danh sách trong app) là reader duy nhất giữ phòng lock trong payload, kèm đối tượng `sale_lock` (`hours`, `note`, `locked_at`, `expires_at`, người lock) để hiện nhãn "Đã chốt tạm". Toà chỉ còn phòng đang lock vẫn được liệt kê trong app.
- Lock hết hạn khi `expires_at <= now()`; reader tự so giờ, không có cron nhả. Hết hạn phòng hiện lại, nên với worker Zalo phòng trống đó là một phòng mới xuất hiện.
- Tạo giữ chỗ cho phòng đang lock gỡ lock trong cùng giao dịch.

### 4.7. Thu tiền tạo dữ liệu gì (đọc từ code, không đoán)

Một lần thu trên `/thu-tien` chạy [useQuickCollect.ts](src/hooks/useQuickCollect.ts) → bọc [useBulkRecordPayment.ts](src/hooks/useBulkRecordPayment.ts) với đúng 1 item. Có **2 đường gọi** (không còn "chỉ TM" như bản đầu):

- **1-chạm** (nút Thu đủ / keypad Thu 1P): 1 line `TM` (hoặc method chọn nhanh), `amount` cap ≤ `remaining`.
- **Form nhiều dòng** ([CollectPayForm](src/components/thu-tien/CollectPayForm.tsx) trong drawer): tách nhiều dòng **TM/TK/TT** — mỗi dòng vào đúng sổ riêng, kèm ngày + ảnh chứng từ; cho **thu DƯ qua TM** → tiền thối (sổ `"…Thối"`, đã net vào `total_amount`) hoặc giữ làm **nợ khách** (`excess_amounts`, cần HĐ). Tính tiền thuần ở [collectPlan.ts](src/lib/collectPlan.ts) `planCollect` — y hệt RecordPaymentDialog trang Hoá đơn.

Dữ liệu ghi (mỗi **dòng phương thức** = một RPC atomic):

1. Adapter thử **`record_invoice_payment_v4`** canonical; chỉ fallback v3 theo tín hiệu coexistence hợp lệ.
2. RPC ghi cùng transaction: `payments` + phiếu `income_expenses` + item + recompute invoice + idempotency/audit.
3. `p_voucher_owner_id` giữ attribution owner hoá đơn; actor thao tác vẫn được writer audit.
4. Mỗi sub-line atomic, nhưng form nhiều dòng/batch nhiều hoá đơn vẫn là nhiều transaction và có thể thành công một phần.

Quy tắc kèm theo:

- **Sổ nhận tiền theo hình thức** (đợt 1 sửa phiếu, 25/09/2026 — máy chủ quyết, hook [useReceivingCashbooks.ts](src/hooks/useReceivingCashbooks.ts) đọc `get_receiving_cashbooks_v1`): **TM** = sổ tiền mặt riêng của NGƯỜI THU (`app_private.personal_cash_books`, chưa cài ⇒ chặn thu tiền mặt); **TK/TT** = danh sách sổ của toà (sổ mặc định `buildings.default_account_id_tk/tt` + sổ phụ `app_private.building_receiving_cashbooks`) giao với sổ người thu giữ/biết, rỗng ⇒ chặn. `record_invoice_collection_v5` từ chối sổ ngoài danh sách. Quy ước theo TÊN sổ ("…Thu"/"Chung"/trùng tên toà) đã bỏ.
- **Tiền thối thực tế**: nhấp vào số tiền thối ở bàn phím hoặc form nhiều dòng để sửa. Khoản thiếu được tính sau khi trừ số thối thực tế. Không được thối ít hơn phần khách đưa dư, hoặc vượt tiền mặt đã nhận. Đổi số khách đưa/phương thức hoặc chọn nợ khách sẽ đặt lại tiền thối.
- **Làm tròn tự động**: residual sau thu `0 < x < 10.000đ` → gắn metadata `rounding_amount` + sổ `"Làm tròn tiền thiếu"` (audit, **không trừ số dư**) → trigger DB mark invoice `PAID`. Áp cho khách đóng thiếu hoặc thối thêm, không áp khi còn cọc; đúng 10.000đ vẫn còn nợ. Cùng cơ chế với [08 §4.10](08-thu-chi-so-quy.md).
- **Khoản bỏ qua**: mở ở Thu tiền/báo cáo hoặc Hoá đơn để xem số tiền, số hoá đơn, chi tiết theo kỳ hoá đơn và người thu; lọc thêm toà. Tổng tính ở server, không bị giới hạn theo trang. Lần thu đã hoàn tác không tính vào tổng; khoản cũ thiếu thông tin được ghi là dữ liệu cũ.
- **Huỷ lần thu gần nhất** (gate `thu_tien.undo`): mở hộp Huỷ của trang Thu chi trên phiếu thu của lần đó. Thanh toán kiểu cũ (trước 28/07/2026, không có lần thu) hoàn tác ngay trong ngăn, qua [useDeletePayment.ts](src/hooks/useDeletePayment.ts).
- **Ghi chú** khi phòng chưa thu: ghi thẳng `invoices.notes` ([useUpdateInvoiceNote.ts](src/hooks/useUpdateInvoiceNote.ts)); khi thu kèm ghi chú thì truyền vào `notes` của phiếu.
- Trạng thái 3 màu map từ hoá đơn thật ([collect.ts](src/lib/collect.ts)): `paid` = `PAID` hoặc remaining ≤ 0; `partial` = `PARTIAL_PAID` hoặc `paid_amount > 0`; `unpaid` = còn lại (gồm `APPROVED/OVERDUE/DRAFT`).
- **Ai thu hiển thị trên ô phòng/drawer**: [useInvoiceCollectors.ts](src/hooks/useInvoiceCollectors.ts) đọc `creator_name` của phiếu thu theo `payment_id` — nhân viên thấy khoản nào do ai thu.

### 4.8. Bộ đo đếm /r/:token — tracker FE + gotchas (2026-06-21, `71858f3`)

Core framework-agnostic [tracking.ts](src/pages/phong-trong/tracking.ts) + React binding [useTracking.tsx](src/pages/phong-trong/useTracking.tsx) (`TrackingProvider`/`useTrack`/`useRoomImpression`); test [tracking.test.ts](src/pages/phong-trong/tracking.test.ts).

- **Buffer trong RAM, flush theo**: timer 8s / buffer ≥ 20 / khi rời trang (visibility `hidden` + `pagehide`). Không có token → `NOOP_TRACKER` (bản in-app nhúng qua prop `buildings` không ghi; riêng `/phongtrong` mang token `"demo"` nên vẫn ghi — RPC tự no-op nếu token không tồn tại/revoked).
- ⚠️ **Gotcha 1 — `supabase.rpc` là builder LAZY**: chỉ gửi request khi `.then()`/`await`. Flush định kỳ **PHẢI `await`** lời gọi `rpc("log_public_room_events", …)`, nếu không sự kiện lặng lẽ không bao giờ được gửi.
- ⚠️ **Gotcha 2 — flush cuối khi unload KHÔNG dùng `sendBeacon`**: sendBeacon không set được header `apikey`/`Authorization`/`Content-Profile` mà PostgREST yêu cầu → dùng **`fetch(..., { keepalive: true })`** POST thẳng `/rest/v1/rpc/log_public_room_events` với anon key.
- **`session_id`**: 1 / lượt truy cập / tab, giữ trong `sessionStorage` (`pt_sid_<token>`) để StrictMode remount + refetch-on-focus không sinh session mới; tracker `running` reversible cho StrictMode mount→unmount→mount.
- **Thời gian xem trang** = thời gian **đang hiển thị** (Page Visibility API, cộng dồn `activeMs`), gửi qua event `session.duration_ms` mỗi lần tab ẩn/rời trang; báo cáo lấy MAX duration/session nên nhiều dòng vẫn an toàn.
- **Impression**: `useRoomImpression` dùng IntersectionObserver — phòng hiện ≥50% viewport mới tính, **dedupe 1 lần/phòng/session**. `room_open` kèm `dwell_ms` khi đóng sheet.
- **`is_staff`**: user đang đăng nhập xem trang được đánh dấu trong `metadata` (set trễ qua `setStaff` vì session/perms nạp sau page-view) → tab Thống kê có switch "loại trừ lượt xem nội bộ" (tham số `p_exclude_staff` của `pra_*`).
- **Lỗi runtime của trang khách cũng được thu** — xem §4.9. Mọi lỗi của chính tracker bị nuốt, không bao giờ lộ cho khách.

### 4.9. Ghi lỗi v2 (2026-08-31)

Bản trước bắt lỗi bằng `window.onerror`/`unhandledrejection` gắn trong `start()` của tracker và ghi thẳng từng lần vào `public_room_events`. Ba chỗ hổng, đều đã đo trên dữ liệu thật:

1. **Bắt quá muộn.** Listener chỉ tồn tại sau khi chunk lazy của trang mount xong (0,5–3 giây trên 4G). Toàn bộ lỗi lúc tải tài liệu — đúng quãng WebView in-app tiêm script cầu nối — không ai thấy. Nay [public/pt-boot.js](public/pt-boot.js) là **thẻ script đầu tiên** của `<head>`: gắn listener ở **pha capture** (bắt được cả `<img>`/`<script>` tải hỏng, vốn không nổi bọt), xếp vào `window.__ptErr.q` (50 bản ghi ĐẦU). Tracker `start()` rút hàng đợi rồi cắm `hook` — MỘT đường dẫn duy nhất, không gắn listener trùng; không có hàng đợi (điều hướng SPA, test) thì tracker tự gắn listener dự phòng.
2. **Mất lô khi mạng hỏng.** `flush` cũ xoá buffer TRƯỚC khi gọi mạng rồi nuốt lỗi. Nay lô được **lấy ra khỏi buffer bằng `splice` ngay lúc gửi** (không đường nào lấy lại được nó — nếu chỉ "đọc rồi cắt sau" thì một flush cuối chen vào giữa sẽ gửi đúp lô đang bay rồi cắt lấn sang phần chưa gửi, đã tái hiện được), hỏng thì trả nguyên lô về đầu hàng; hỏng 5 lần liên tiếp thì **ký gửi phần sự kiện lỗi** vào `localStorage` (`pt_perr_<token>`, ≤25 sự kiện) để lần tải sau gửi tiếp. Chỉ ký gửi LỖI — gửi lại `session`/`impression` sẽ đếm đúp lượt xem, còn lỗi thì bên đọc gộp theo `(phiên, vân tay)` nên trùng vô hại. Phía DB, [20260831023937](supabase/migrations/20260831023937_public_room_events_ghi_loi_ben_vung.sql) đổi `log_public_room_events` sang ghi **từng dòng trong sub-transaction**: một dòng dị dạng không còn giết cả lô 50 sự kiện.
   > ⚠️ **Bẫy khi sửa chỗ này**: `supabase.rpc` **KHÔNG ném** khi mạng hỏng hay máy chủ trả 5xx — postgrest-js mặc định `shouldThrowOnError = false` và bắt luôn cả lỗi fetch cấp mạng, rồi trả `{ data: null, error }` trong một promise ĐÃ FULFIL. Bọc `try/catch` không thôi là bắt hụt: nhánh giữ lô sẽ không bao giờ chạy mà nhìn vẫn có vẻ đúng. Phải soi `error`. Test cũng phải dùng `mockResolvedValue({ data: null, error })`, KHÔNG phải `mockRejectedValue` — mock kiểu kia mô phỏng một hành vi client thật không bao giờ có.
3. **Không gộp lỗi lặp.** Nay [errorTelemetry.ts](src/pages/phong-trong/errorTelemetry.ts) tính vân tay FNV-1a của `kind|msg|src|line`; mỗi vân tay ghi MỘT dòng, lần lặp chỉ tăng bộ đếm `n` và gửi bản cập nhật ở flush cuối. Bên đọc lấy `MAX(n)` theo `(session_id, fp)`. **Giới hạn đã biết**: `n` reset khi khách F5 nên lỗi lặp xuyên tải trang bị đếm thiếu — đánh đổi có chủ ý.

**Phân loại nguồn `app` / `external`.** Đo ngày 31/08/2026: `2.104` trên `2.114` dòng lỗi từng ghi là `ReferenceError: Can't find variable: zaloJSV2` — script cầu nối do trình duyệt in-app của Zalo tiêm vào trang, **không có trong mã của mình** và không sửa được. Lỗi thật của ứng dụng (2 nhóm, 10 dòng) bị chôn giữa chúng. Nay `classifySource` gắn nhãn ngay lúc ghi, và SQL phân loại lại **các dòng cũ lúc đọc** theo mẫu chữ nên lịch sử cũng vào đúng chỗ. Tab "Lỗi" mặc định chỉ hiện nhóm `app`.

**Trường thu thêm mỗi lỗi**: `stack` (≤2000), `line`/`col`, `href`, `vp` (khung nhìn), `build` (SHA bản phát hành), `ts` phía client, `ua`, cùng `fp`/`n`/`source`. React render crash trước đây **không bao giờ** vào nhật ký (boundary nuốt lỗi, `window.onerror` không thấy) — nay [boundaryReporter.ts](src/components/errors/boundaryReporter.ts) là ô cắm rỗng mặc định, chỉ trang công khai đăng ký, ghi `kind: react_boundary` rồi flush keepalive ngay vì lỗi chunk kéo theo reload.

**RPC đọc** ([20260831023938](supabase/migrations/20260831023938_pra_errors_v2_nhom_loi.sql)): `pra_errors` v2 (thêm `p_source`, trả `source`/`stack`/`line_no`/`col_no`/`href`/`viewport`/`build`/`fingerprint`/`n`), `pra_error_groups` **mới** (gộp theo vân tay ở SERVER — gộp phía client sẽ sai khi kỳ vượt trần 500 dòng), `pra_summary` thêm `errors_external` + `error_hits` + `error_groups`/`error_groups_external`.
HAI ĐƠN VỊ, đừng lẫn: `errors*` đếm CẶP (phiên × vân tay) — "bao nhiêu lượt khách dính"; `error_groups*` đếm VÂN TAY — "bao nhiêu lỗi riêng biệt", đúng số dòng bảng "Nhóm lỗi". Đo production 31/08: nhóm ngoài app có 688 lượt phiên nhưng chỉ **2** lỗi riêng biệt. Ba defect cũ được sửa cùng lúc: cột "Vị trí" luôn trống (writer ghi `src`, reader đọc `where`), `p_building_ids` bị `pra_errors` bỏ qua, và KPI "Số lỗi" lệch danh sách khi lọc toà nhà.

> ⚠️ **Ngữ nghĩa cột `errors` đã đổi**: từ nay là số lỗi **logic** của ứng dụng (đã gộp trùng, đã bỏ nhóm ngoài app) nên **thấp hơn** con số cũ — không phải mất dữ liệu. Phần chênh nằm ở `errors_external` và `error_hits`.

---

## 5. Quy trình theo từng trang

### 5.1. Sequence tổng: chia sẻ → khách xem → liên hệ / cọc

```mermaid
sequenceDiagram
    autonumber
    actor Owner as Owner (CRM)
    actor Khach as Khách / Sale (anon)
    actor Sale as Sale đăng nhập
    participant SP as /sale-phong
    participant DB as Supabase (RPC + DB)
    participant PT as /r/:token

    Owner->>SP: Tab "Link chia sẻ" → Tạo link mới
    SP->>DB: rpc create_public_room_token(label)
    DB-->>SP: token base-57 (owner_id = auth.uid)
    SP-->>Owner: copy https://ptcrm.vercel.app/r/{token} → gửi Zalo/SMS

    Khach->>PT: Mở link (không đăng nhập)
    PT->>DB: rpc get_public_available_rooms(p_token) [anon]
    DB-->>PT: jsonb {areas, buildings, rooms(status_public), contact}
    Note over PT: token sai / revoked → NULL → "Liên kết không hợp lệ"
    PT-->>Khach: Danh sách / Sơ đồ tầng (refetch mỗi 60 giây khi trang hiện, ảnh từ R2)
    Khach->>PT: Mở chi tiết phòng → Gọi / Zalo / Chỉ đường / Chia sẻ ảnh
    PT--)DB: rpc log_public_room_events(p_token, batch) [anon, mỗi 8s / rời trang]
    Note over DB: → public_room_events → tab "Thống kê" (pra_*)

    Sale->>PT: Mở cùng link khi ĐANG đăng nhập + quyền deposits.create (toà)
    Sale->>PT: "Tạo cọc giữ phòng" (QuickDepositModal)
    PT->>DB: rpc ensure_room_deposit_type + get_or_create_deposit_account
    PT->>DB: insert income_expenses (INCOME, is_deposit, room_id, contract_id=NULL)
    DB->>DB: trigger → recompute_room_reservation → rooms.status='RESERVED'
    PT->>PT: invalidate ["phong-trong"] → phòng biến mất khỏi danh sách trống
```

### 5.2. `/r/:token` — Trang công khai "Phòng trống"

Component chính: [PhongTrongPage.tsx](src/pages/phong-trong/PhongTrongPage.tsx) (orchestrator) · [PhongTrongParts.tsx](src/pages/phong-trong/PhongTrongParts.tsx) (`ListView`, `OverviewView`, `FloorPlan` canvas scale-to-fit) · [PhongTrongSheet.tsx](src/pages/phong-trong/PhongTrongSheet.tsx) (`DetailSheet` + `Lightbox` + `Toast`) · [usePhongTrong.ts](src/pages/phong-trong/usePhongTrong.ts) → [supabaseData.ts](src/pages/phong-trong/supabaseData.ts) (adapter payload → type `Building/Room` của UI).

1. `useParams` lấy `token` → `usePhongTrong(token)`; đang tải hiện "Đang tải…", lỗi hiện "Liên kết không hợp lệ"; không có token → data mẫu (xem thử UI). `PhongTrongPage` còn nhận prop `token` (route `/phongtrong` truyền `"demo"`) hoặc prop `buildings` (bản in-app — bỏ qua RPC token).
2. Header: chips **Khu vực** + chips **Toà nhà**, chip **"Tổng hợp"** đầu hàng; segment **Danh sách / Sơ đồ**. Số "trống" trên thẻ toà/tầng = phòng `free` **+ `soon` + `pass`** (đồng nhất mọi thẻ từ `145b65a`/`5daa871`).
   - Bố cục (06/12/2026): đầu trang nằm TRONG vùng cuộn `.scroll`, ba hàng 44 px — thương hiệu + Live / Danh sách·Sơ đồ / Tải ảnh; chip Khu vực (đầu hàng «Mọi khu vực») + ô chọn Khoảng giá (`PriceBandSelect`, `<select>` thật); chip Toà nhà. Đo 375×667: 359 → 150 px. Cuộn qua đầu trang ([useCollapsingHeader.ts](src/pages/phong-trong/useCollapsingHeader.ts)) ⇒ dòng tóm tắt dính 48 px «Tổng hợp · Mọi khu vực · Mọi giá · N trống», chạm thì cuộn về đầu. Bản nhúng in-app không có thương hiệu/Tải ảnh, Khoảng giá lên hàng đầu.
   - Thanh chip `overflow-y: hidden` + `touch-action: pan-x pan-y`: vuốt dọc ngay trên chip vẫn cuộn trang. Mọi nút/chip của trang và thẻ chi tiết có vùng chạm ≥ 44×44 (chip giữ mặt 32 px bên trong; Zalo/SĐT trên thẻ toà nới vùng chạm bằng lề âm). Còn thiếu: ô tạo cọc nhanh `ovq-dep` (chỉ nhân viên thấy).
   - Khu vực lấy DUY NHẤT từ `buildings.district` (trống → «Khác»); không dùng `payload.areas`/`area_ids` (cụm quản lý nội bộ — HUY/JOEY/NATHAN) hay phường. Hai khoá đó vẫn là tuỳ chọn trong zod.
   - Hai thanh chip ([useChipRail.ts](src/pages/phong-trong/useChipRail.ts)): vuốt cảm ứng gốc; chuột kéo được (chặn click sau khi kéo), lăn dọc ⇒ cuộn ngang, mũi tên chỉ hiện với `(pointer: fine)` khi tràn; chip đang chọn tự vào giữa (scrollLeft tự tính, không `scrollIntoView`).
   - Đổi Khu vực: toà đang xem vẫn thuộc khu mới (hoặc «Tất cả») thì giữ, không thì về «Tổng hợp». «N tòa · M trống» và «N trống» từng chip tính theo dải giá đang chọn; chip 0 phòng làm mờ nhưng vẫn bấm được ([phongTrongFilters.ts](src/pages/phong-trong/phongTrongFilters.ts)).
   - Số phòng hiển thị = mã phòng `code || name` (`roomLabel`); `no` chỉ để sắp xếp (chữ số của mã, rồi tên) — [roomLabel.ts](src/pages/phong-trong/roomLabel.ts).
3. Chế độ *Danh sách*: phòng của toà đang chọn, ẩn `rented`, sort tầng cao→thấp. Chế độ *Tổng hợp*: card mỗi toà (ảnh, liên hệ, nút Zalo/SĐT, dải ô phòng nhanh; phòng pass kèm badge chính sách/ngày trống). Chế độ *Sơ đồ*: `FloorPlan` từng tầng theo `floor_layouts`/auto-layout, phòng `rented` mờ. Hệ số `floorScale` = lớn hơn giữa «vừa khung» và «ô nhỏ nhất ≥ 64 px» (không phóng quá cỡ thiết kế trừ khi cần để đọc được); toạ độ nhân hệ số, không dùng `transform`. Tầng tràn khung ⇒ cuộn ngang (chuột kéo được) + gợi ý «Vuốt ngang để xem hết tầng». Số phòng ≥ 13 px, giá/diện tích ≥ 11 px (trước 06/12/2026 ép vừa bề ngang nên chữ còn ~3,5 px).
4. `DetailSheet`: gallery (ảnh thật từ `rooms.images` — URL R2; chưa có ảnh → placeholder picsum), lightbox chỉ render ảnh khi mở (tránh preload trùng) + nút **lưu TOÀN BỘ ảnh phòng** (`983587e`), specs (diện tích, loại phòng, điện `elec_rate`, thang máy/bộ), Khuyến mãi (`sale_note`), Thưởng sale (`sale_bonus_note` — chỉ hiển thị nội bộ, **không** vào text chia sẻ), nút hành động:
   - **Gọi / Zalo**: phòng `pass` → SĐT khách ("Gọi khách") hoặc QL tòa/hotline khi `passContactManager` bật ("Gọi Quản Lý", §2.7); phòng thường → liên hệ riêng toà (`public_contact_*`) → fallback hotline chung (`contact` từ RPC).
   - **Chỉ đường**: nút nhỏ cạnh Địa chỉ; `public_map_url` → fallback Google Maps search theo địa chỉ.
   - **Tải ảnh / Chia sẻ** (thanh nút cố định, logic thuần ở [roomImageShare.ts](src/pages/phong-trong/roomImageShare.ts), bảng ở [SaveImagesPanel.tsx](src/pages/phong-trong/SaveImagesPanel.tsx)): mỗi lần `navigator.share` **tối đa 10 tệp** (trần của Chromium). Ảnh đã tải sẵn và ≤10 tệp → chia sẻ ngay một chạm; còn lại → bảng «Đang chuẩn bị 7/18 ảnh» rồi các nút «Lưu ảnh 1–10», «Lưu ảnh 11–18» (Chia sẻ: lô đầu kèm tiêu đề + chữ) — mỗi nút là một cú chạm mới, không còn vòng «bấm lần nữa». `AbortError` = người dùng huỷ; `NotAllowedError` khi ảnh sẵn ≤10 = bị từ chối thật → lùi về chữ / màn «Lưu ảnh». Máy tính → `<a download>` từng ảnh cách 350 ms, câu báo «Đã gửi lệnh tải N ảnh — kiểm tra thư mục Tải về». Điện thoại không chia sẻ tệp / webview (Zalo, Facebook, Instagram, Line, `; wv)`) → màn toàn màn hình xếp `<img>` để nhấn giữ lưu, kèm nút «Sao chép link để mở bằng trình duyệt». Tải ảnh (`fetchImageFiles`): kiểm `res.ok` + `content-type: image/*`, ≤4 tải song song, báo tiến độ / «Tải được 16/18 ảnh», vẫn qua `corsFetchUrl()` → Worker `/file` (§2.5). Tải sẵn khi mở thẻ chỉ ở máy chia sẻ tệp được, không phải máy tính, không bật Tiết kiệm dữ liệu / 2g.
   - **Thử lại** ở bảng lô đi lại đúng đường của lần bấm đầu (`pickImageDelivery(action, readDeviceEnv()) === "anchor"`): máy tính tải về bằng `<a download>`, không ra bảng lô chia sẻ (lỗi của đợt 1, sửa 06/12/2026).
   - **Video gửi riêng** (06/12/2026), không trộn vào lô 10 ảnh: dưới gallery có nút «Gửi video» (điện thoại) / «Tải video» (máy tính) và dòng «Video gửi riêng, không kèm lô ảnh». `pickVideoDelivery`: máy tính → mở `corsDownloadUrl` ở thẻ mới, câu báo «Đã mở link tải video — nếu trình duyệt chỉ phát video, bấm chuột phải → Lưu video» (không nói «đã tải»); điện thoại chia sẻ tệp được → `fetchVideoFile` (≤ 40 MB, kiểm `content-length` và đếm byte khi tải, nhận `video/*` hoặc `octet-stream`) với tiến độ «Đang chuẩn bị video x MB / y MB» → nút «Gửi video» (cú chạm mới, `navigator.share({ files: [video] })`); quá 40 MB, tải hỏng, máy từ chối hoặc không chia sẻ được tệp → «Gửi link video» (`share({ url })`) và «Sao chép link video». Đổi phòng / đóng thẻ huỷ lượt tải.
   - Ô Khuyến mãi được gửi khách: trình sửa ở `/sale-phong` cảnh báo khi ô này nhắc «thưởng sale / hoa hồng» (Sửa nhanh có nút «Chuyển sang ô Thưởng sale» tách đúng mệnh đề).
   - Điều hướng phòng trước/sau cùng toà (chỉ phòng chưa thuê). Nút tim «lưu phòng quan tâm» đã bỏ (06/12/2026); trang dọn khoá `localStorage` `pt_saved` một lần khi mở. Esc đóng bảng ảnh / khung xem ảnh trước, rồi mới đóng thẻ phòng.
   - Nút «Tải ảnh» danh sách ở header: điện thoại chia sẻ được → bảng chia sẻ PNG; máy tính → `<a download>` với câu báo trung thực; webview → lớp phủ «Nhấn giữ ảnh để lưu».
5. Nút "Tạo cọc giữ phòng" + click ô phòng ở Tổng hợp → `QuickDepositModal` (§4.6). `QuickDepositModal` và `LockRoomModal` nạp lười qua MỘT điểm [staffDialogs.ts](src/pages/phong-trong/staffDialogs.ts), chỉ khi có quyền và mở hộp (`ExitHoldDialog` cũng lazy): khách không tải mã biểu mẫu tiền, lịch, sổ quỹ. Hai hộp chung một chunk để chunk entry không thêm tên tệp vào bảng preload (gate:bundle).
6. **Đo đếm**: mọi thao tác trên bắn event tương ứng qua tracker (§4.8) — `room_open` (kèm dwell), `impression` (IntersectionObserver), `contact_click`/`share`/`download`/`directions`/`deposit_dialog`, `error`. `share`/`download` chỉ ghi khi thật sự giao ảnh, metadata `mode` (`share_files`/`share_text`/`anchor`/`save_view`) + `lots`/`files`; ảnh danh sách ghi `share` với `kind: 'export_image'`; lỗi qua `trackError({kind:'ui', where:'download'|'share', msg:<mã>})`. Trang không còn bắn `favorite` (giữ trong CHECK cho dữ liệu cũ).
7. **Tốc độ** (đo 06/12/2026: build cục bộ, Playwright 375×667, dữ liệu prod chỉ đọc, chặn `log_public_room_events`): JS tải khi mở link 62 tệp / 411,5 KB nén → 30 tệp / 326,2 KB; bao đóng import tĩnh của trang 49 → 16 tệp (393 → 308 KB gzip); chunk entry 247 348 → 247 312 byte. RPC `get_public_available_rooms` trên prod mất ~7 giây mỗi lần đo — phần lớn thời gian chờ nằm ở máy chủ. **Gọi RPC sớm chưa làm**: đặt ở `main.tsx` làm phình chunk entry (gate:bundle sát ngưỡng, cấm thêm mã vào entry); đặt trong route lazy thì RPC vẫn chỉ chạy sau khi tải xong mã trang nên gần như không lợi. Phương án có lợi thật là một script tĩnh như `pt-boot.js` gọi thẳng PostgREST trước khi tải JS — cần quyết riêng vì thêm một request cho mọi trang của app và đi ngoài supabase-js.

#### 5.2.1. Danh sách bấm thử trên máy thật

Chưa máy nào dưới đây được bấm thử (06/12/2026: mới kiểm bằng Vitest + Playwright giả lập). Mở `https://ptcrm.vercel.app/r/<token>` bằng tab chưa đăng nhập; chọn một phòng có hơn 10 ảnh và một phòng có video.

| Máy | Thao tác | Kết quả mong đợi |
| --- | --- | --- |
| Zalo iOS | Mở link trong chat Zalo | Đầu trang cao khoảng 150 px; thấy ba hàng: tên + Danh sách/Sơ đồ + nút tải, chip Khu vực + ô giá, chip toà |
| Zalo iOS | Đặt ngón lên hàng chip toà rồi vuốt lên | Trang cuộn xuống; dòng tóm tắt «Tổng hợp · … · N trống» hiện ở trên cùng |
| Zalo iOS | Chạm dòng tóm tắt | Trang cuộn về đầu, bộ lọc hiện lại đủ |
| Zalo iOS | Mở phòng hơn 10 ảnh, bấm Tải ảnh | Màn «Lưu ảnh» xếp ảnh gốc (nếu Zalo có bảng chia sẻ tệp thì ra các nút lô ≤ 10 ảnh); nhấn giữ một ảnh ra menu Lưu ảnh; có nút sao chép link để mở bằng trình duyệt |
| Zalo iOS | Phòng có video, bấm Gửi video | Ra hộp «Gửi video phòng»: Sao chép link video (thêm Gửi link video nếu máy có bảng chia sẻ); không báo «đã gửi» khi chưa gửi |
| Zalo Android | Mở link, vuốt dọc trên chip Khu vực | Trang cuộn dọc, chip không bị kéo ngang theo |
| Zalo Android | Mở phòng hơn 10 ảnh, bấm Chia sẻ | Màn «Lưu ảnh» (webview không chia sẻ tệp) + thông tin phòng đã sao chép |
| Zalo Android | Sơ đồ → chọn toà nhiều phòng | Sơ đồ cuộn ngang được; số phòng đọc rõ, có dòng «Vuốt ngang để xem hết tầng» |
| iPhone Safari | Mở phòng hơn 10 ảnh, bấm Chia sẻ | Bảng tiến độ rồi các nút «Gửi ảnh 1–10 + thông tin», «Gửi ảnh 11–…»; mỗi nút mở bảng chia sẻ với đúng lô |
| iPhone Safari | Phòng có video ≤ 40 MB, bấm Gửi video → Gửi video | Bảng chia sẻ chỉ có MỘT tệp video, không kèm ảnh |
| iPhone Safari | Bấm vào chip, nút Zalo/SĐT trên thẻ toà, nút đóng thẻ phòng | Bấm trúng ngay lần đầu, không mở nhầm thẻ toà |
| Android Chrome | Mở phòng hơn 10 ảnh, bấm Tải ảnh | Các nút «Lưu ảnh 1–10», «Lưu ảnh 11–…»; mỗi nút mở bảng chia sẻ (Lưu vào Ảnh / Zalo) |
| Android Chrome | Phòng có video trên 40 MB, bấm Gửi video | Báo «Video … MB quá lớn để gửi thành tệp», có Gửi link video / Sao chép link video |
| Android Chrome | Cuộn xuống rồi chọn khoảng giá ở ô «Mọi giá» sau khi chạm dòng tóm tắt | Danh sách và số trống trên chip đổi theo dải giá |
| Máy tính Chrome | Bấm Tải ảnh ở phòng có ảnh | Trình duyệt tải lần lượt từng ảnh; câu báo «Đã gửi lệnh tải N ảnh — kiểm tra thư mục Tải về» |
| Máy tính Chrome | Lăn chuột trên hàng chip toà; kéo sơ đồ tầng bằng chuột | Hàng chip cuộn ngang; sơ đồ kéo ngang được, nhả chuột không mở nhầm phòng |
| Máy tính Edge | Bấm Tải video | Mở thẻ mới phát/tải video; câu báo nói «Đã mở link tải video…», không nói «đã tải» |
| Máy tính Edge | Ngắt mạng, bấm Tải ảnh, khi báo lỗi bật mạng rồi bấm Thử lại | Ảnh được tải về máy, không hiện bảng nút lô |

### 5.3. `/sale-phong` — Quản trị Sale Phòng

Gate route: `RequirePermission module="sale_phong" action="view"` ([App.tsx](src/App.tsx)); từng tab gate quyền chi tiết qua `canUse` (§1.2, catalog trong [permissionPages.ts](src/lib/permissionPages.ts)).

- **Tab Link chia sẻ**: bảng mọi link của công ty kèm cột «Người tạo» (`usePublicRoomTokens` → `list_public_room_tokens_v1`). Tạo → RPC `create_public_room_token` + tự copy link ([publicLinks.ts](src/lib/publicLinks.ts) hard-code `PUBLIC_BASE = https://ptcrm.vercel.app`). Đổi nhãn / thu hồi / khôi phục / xoá → `manage_public_room_token_v1` (có AlertDialog phân biệt "thu hồi tạm" vs "xoá vĩnh viễn"; cảnh báo khi là link `demo` hoặc link hoạt động cuối của công ty).
- **Tab Cài đặt hiển thị**: cài đặt chung của công ty (`get/save_public_room_settings_v1`, dòng `public_room_settings` của người đứng tên chung các toà; ai có quyền Cài đặt hiển thị đều sửa được): `soon_days`, hotline (Select sentinel `__none__` = mặc định), switch `show_rented` (chỉ lưu — chưa tác dụng).
- **Tab Thông tin sale** (tên cũ "Hình ảnh sale"): 2 section Phòng và Toà **dùng chung 1 dropdown toà** (`0ef2d23`), chọn phòng bằng `SearchableSelect`. Theo phòng: nội thất (`rooms.amenities`) + ảnh + khối **"đồng bộ ảnh sang phòng tương tự"** (cả nhóm dùng chung 1 bộ ảnh — chỉ được 1 phòng có sẵn ảnh/nhóm); theo toà: liên hệ QL, map, ảnh bìa. [SaleImageManager.tsx](src/components/sale-phong/SaleImageManager.tsx) upload **nhiều file cùng lúc** (`fb22974`) → nén WebP → Worker → R2 (§2.5), lưu mảng URL vào `rooms.images` / `buildings.images` qua `useUpdateRoom` / `useUpdateBuilding`.
- **Tab Khách nhờ sale**: danh sách + form `room_pass_listings` (§2.7) — chọn phòng trong scope (`pass_listing_form_rooms`), tự điền khách đại diện (`pass_listing_room_customers`), ô giá pass / chính sách / ngày trống / switch "Liên hệ quản lý (ẩn SĐT khách)".
- **Tab Cập nhật phòng**: bảng nội bộ (§1.2) — tìm/lọc, sửa nhanh một phòng, cập nhật nhiều phòng / chính sách, lock, cọc, pass, báo sắp trống theo `capabilities` từng phòng.
- **Tab Sơ đồ tòa nhà**: editor kéo-thả (§4.3) — chọn toà (xếp theo tên)/tầng, palette Thang máy/Cầu thang, bắt lưới, "Tự sắp xếp", Hoàn tác, danh sách "Phòng chưa đặt" (+ tên phòng để thêm vào canvas), Lưu sơ đồ (chỉ tầng đã sửa, kiểm bản mới nhất; đang lưu thì khoá đổi tab).
- **Tab Thống kê**: bộ lọc DateRangePicker (mặc định 30 ngày) × link chia sẻ (`SearchableSelect`) × toà ([BuildingFilterSelect](src/components/buildings/BuildingFilterSelect.tsx) phẳng đơn-chọn) × switch "loại trừ lượt xem nội bộ"; 5 mục **Tổng quan (KPI) · Phòng được xem nhiều · Theo thời gian · Theo link · Lỗi** (recharts + ExportButtons); data từ 6 hook `usePra*` (§2.8). Bộ lọc giữ qua F5 (`usePersistedState` key `flt:sale-phong-analytics:*`).
- **Mobile** ([SalePhongMobilePage](src/pages/sale-phong/SalePhongMobilePage.tsx)): mặc định chế độ "Cập nhật"; chế độ "Phòng trống" in-app nhúng `PhongTrongPage` + `useMyAvailableRooms` (chỉ đọc khi đang mở); chế độ "Quản lý" liệt kê 6 hàng tab → mở màn full-screen mobile-native tương ứng ([MobileShareTokens](src/components/sale-phong/mobile/MobileShareTokens.tsx) / MobileDisplaySettings / MobileSaleInfo / MobilePassListings / MobileAnalytics; riêng Sơ đồ tòa nhà chỉ hiện stub "mở trên máy tính" — editor kéo-thả không hợp màn nhỏ).

### 5.4. `/thu-tien` — Thu tiền mobile

Commit `e6f44a7` (trang) + `8510493` (scope CSS `.tt-page`); các đợt lớn sau đó: `f203aa9` (điện nước NCC + báo cáo theo ngày), chuỗi handover `e2b8c76`/`0d40096`/`f1208e9`, `21dd862` (popover thời gian báo cáo), `8190d18` (gộp 1 query/kỳ), `7fd2d3f` (bộ lọc giữ qua F5).

1. **Data — 1 query duy nhất cho cả kỳ** ([useThuTienInvoices](src/hooks/useCollectionReport.ts), `8190d18`): key `['invoices','thu-tien',billing_month]` — root `'invoices'` giữ nguyên để mọi `invalidateQueries(['invoices'])` sẵn có vẫn bắt được. Select `THU_TIEN_SELECT` **gọn đúng cột trang dùng** (KHÔNG kéo `invoice_items` — drawer lazy-fetch qua `useInvoiceItemsLite`; giữ `payments(id, amount, payment_date)` cho lọc ngày + hoàn tác; không `count:'exact'`), lọc mọi toà theo RLS. **Đổi tab toà / mở báo cáo / ManagePanel = 0 request** — slice client-side theo `building_id`.
2. **Header**: nút Bàn giao (kèm badge số phiên chờ) + nút Điện nước + nút Chu kỳ Thu→Bàn giao (theo quyền), input kỳ `type="month"` + [BuildingPills](src/components/thu-tien/BuildingPills.tsx) chọn toà (mặc định toà đầu — đây là dải pill riêng của trang, KHÔNG phải `BuildingFilterSelect`).
3. **Bộ lọc** (giữ qua F5 bằng `usePersistedState` key `flt:thu-tien:*`, `7fd2d3f`): [TimeFilter](src/components/thu-tien/TimeFilter.tsx) (Tất cả / **Hôm nay — mặc định** / Chọn ngày; [DatePanel](src/components/thu-tien/DatePanel.tsx) 1 ngày hoặc khoảng) × [StatusFilter](src/components/thu-tien/StatusFilter.tsx) (Tất cả — mặc định / Đã thu / Chưa thu), chip kèm số đếm chéo. Ngữ nghĩa theo ngày dùng snapshot `paidAsOf`/`remainingAsOf`: "Chưa thu" của một ngày quá khứ = còn nợ **tính đến hết ngày đó**; "Đã thu" của ngày = có phiếu thu trong ngày (thu 1 phần vẫn xếp vào Đã thu của ngày).
4. **[CollectSummaryBar](src/components/thu-tien/CollectSummaryBar.tsx)**: tổng Đã thu / Còn phải thu + số phòng theo phạm vi thời gian, nút mở Báo cáo (quyền `thu_tien.report`).
5. **Lưới ô phòng** ([RoomCellGrid](src/components/thu-tien/RoomCellGrid.tsx) / [RoomCell](src/components/thu-tien/RoomCell.tsx)): mỗi ô = 1 hoá đơn, 3 màu đỏ/vàng/xanh, sort tên phòng numeric; hiện **chữ cái viết tắt người thu** ([useInvoiceCollectors](src/hooks/useInvoiceCollectors.ts)); nút Zalo khách đại diện; nút **THU** mở drawer chế độ bàn phím (ConfirmCollectDialog cũ đã bỏ — Thu đủ giờ nằm trong drawer/keypad).
6. **[CollectDrawer](src/components/thu-tien/CollectDrawer.tsx)** (tap ô): chi tiết hoá đơn ([InvoiceDetailCard](src/components/thu-tien/InvoiceDetailCard.tsx), items lazy), Thu đủ / Thu một phần ([CollectKeypad](src/components/thu-tien/CollectKeypad.tsx) — nhập **theo nghìn**, `entered * 1000`) / **form nhiều dòng TM-TK-TT** ([CollectPayForm](src/components/thu-tien/CollectPayForm.tsx), §4.7), Ghi chú ([NoteEditor](src/components/thu-tien/NoteEditor.tsx)), **Hoàn tác** (quyền `thu_tien.undo`), Gọi khách đại diện (`contract_customers.is_representative`), điều hướng phòng trước/sau theo danh sách đã lọc. Nút ghi gated `thu_tien.collect`.
7. **[CollectionReport](src/components/thu-tien/CollectionReport.tsx)**: báo cáo full-sheet theo Toà (hoặc Tất cả toà) × **popover "Thời gian báo cáo"** (`21dd862`): Cả kỳ / Hôm nay / **lịch tháng thu gọn chọn 1 ngày ngay trong popover (1 chạm)**; nhóm đã-thu theo toà + chips danh sách phòng chưa thu; dùng `useCollectionReport` (lọc client trên cache `useThuTienInvoices`, không query riêng).
8. **[PeriodFeePanel](src/components/thu-tien/PeriodFeePanel.tsx) / [PeriodFeeSheet](src/components/thu-tien/PeriodFeeSheet.tsx)**: đóng phí tập trung theo kỳ cho 9 hạng mục cố định và bảo trì, cộng khu Hợp đồng & quyết toán (chỉ màn rộng) và sổ Cọc đã thu; hỗ trợ nhiều kỳ, phiếu nháp chờ thanh toán, nhiều voucher mỗi ô, sửa/huỷ/đính ảnh per-voucher và lịch sử. Data/action dùng [usePeriodFees](src/hooks/usePeriodFees.ts) + [usePeriodFeeState](src/hooks/usePeriodFeeState.ts), xem §2.6.
9. **[HandoverSheet](src/components/thu-tien/HandoverSheet.tsx)**: bàn giao tiền mặt theo **số dư ròng** sổ "…Thu" của tôi → chọn người nhận (teams) → phiên PENDING → người nhận xác nhận (chọn sổ nhận); từ `f1208e9` chọn được **sổ nguồn** (bàn giao chuyển khoản). Chi tiết nghiệp vụ ở domain [08](08-thu-chi-so-quy.md) + báo cáo `/reports/finance/ban-giao`.

```mermaid
flowchart LR
    Q[("useThuTienInvoices\n1 query / kỳ, mọi toà\nkey ['invoices','thu-tien',month]")] -->|slice client theo toà| A["Ô phòng (1 hoá đơn)"]
    Q -->|không refetch| MP[ManagePanel desktop]
    Q -->|không refetch| CR[CollectionReport]
    A -->|"THU → drawer (Thu đủ / keypad ×1000 / form TM-TK-TT)"| C{useQuickCollect + planCollect}
    C -->|"sổ theo hình thức (máy chủ):\nTM: sổ tiền mặt riêng người thu\nTK/TT: danh sách sổ của toà"| D["useBulkRecordPayment → v4/v3 adapter"]
    D --> E[("payment + voucher + item atomic / line")]
    E --> F[("recompute invoice + audit/idempotency")]
    D -.->|"residual < 10K"| G["metadata rounding + sổ 'Làm tròn tiền thiếu'"]
    D -.->|"thu dư TM"| K["tiền thối (sổ '…Thối') / excess_amounts"]
    E & F --> H["trigger recompute_invoice_for_id → paid_amount/status"]
    A -->|"Huỷ lần thu (thu_tien.undo)"| I[Hộp Huỷ của trang Thu chi]
    I --> J["soft-delete voucher → xoá excess_amounts → xoá payment → recompute"]
```

---

## 6. Liên kết sang domain khác (vào / ra)

| Liên kết | Hướng | Lý do |
|---|---|---|
| [02 Cơ cấu BĐS](02-co-cau-toa-nha-phong-dich-vu.md) — `buildings`/`rooms`/`areas`/`building_services` | **Vào** | RPC public đọc cây tài sản + giá điện (`unit ILIKE 'kwh'`); cột sale (`sale_note`, `floor_layouts`, `public_*`…) đắp thêm lên 2 bảng này; trạng thái `RESERVED` do cọc giữ chỗ. |
| [05 Hợp đồng](05-hop-dong.md) — `contracts` | **Vào** | `status_public` (free/soon/rented) + `avail_date` suy từ HĐ `ACTIVE` (EXTENDED đã ngưng dùng), kể cả `expected_move_out_date` (khách đăng ký chuyển đi → "sắp trống", §4.2); `recompute_room_reservation` bỏ qua phòng có HĐ hiệu lực. |
| [04 Cọc giữ chỗ](04-coc-giu-cho.md) | **Ra** | Tạo cọc nhanh ghi phiếu thu `is_deposit` `contract_id=NULL` → trigger `RESERVED`; sổ "CỌC (giữ hộ khách)"; nguồn sự thật cọc vẫn là IE `is_deposit`. |
| [08 Thu chi & Sổ quỹ](08-thu-chi-so-quy.md) — `income_expenses`, `accounts`, `income_expense_types`, `cash_handovers` | **Ra** | Thu tiền tạo phiếu thu + resolve sổ theo phương thức (TM: "…Thu" `is_default`/"Chung"/tên toà; TK/TT: `default_account_id_*`); làm tròn <10K vào sổ "Làm tròn tiền thiếu"; thu dư TM → sổ "…Thối"/`excess_amounts`; cọc nhanh dùng loại thu "Tiền cọc"; HandoverSheet = UI mobile của bàn giao tiền mặt; Period Fee tạo/duyệt phiếu CHI theo kỳ. |
| [07 Hoá đơn & Thanh toán](07-hoa-don-thanh-toan.md) — `invoices`, `payments` | **Vào/Ra** | `/thu-tien` là UI mobile của flow record-payment: đọc 1 query/kỳ `useThuTienInvoices`, ghi `payments` TM/TK/TT; hoàn tác canonical tạo bút toán đối ứng qua `reverse_invoice_payment_v3`, chỉ legacy đặc biệt mới xoá fallback. Ghi chú lưu vào `invoices.notes`. Cùng họ với trang công khai `/c/:code` của HĐ-đơn. |
| [01 Phân quyền](01-phan-quyen-nhan-su.md) | **Vào** | Module `sale_phong` 8 action chi tiết (view / manage_tokens / manage_settings / manage_images / edit_floor_plan / manage_pass_listings / create_deposit / view_analytics, fallback legacy `edit`) + module `thu_tien` (view/collect/undo/report, fallback `invoices.record_payment`); token/settings RLS owner-only; `public_room_events` SELECT theo chủ. |
| `hotlines` (domain 14) | **Vào** | Liên hệ mặc định của trang công khai (`hotline_id` override); cũng là số hiển thị khi phòng pass bật "Liên hệ quản lý". |
| Cloudflare R2 (`img.chillhome.io.vn` + Worker `storage.chillhome.io.vn`) | **Ra** | Kho ảnh sale hiện hành (§2.5): upload/tải-CORS qua Worker, đọc thẳng custom domain, egress $0. Bucket Supabase `room-sale-images` (PUBLIC) chỉ còn fallback path cũ — vẫn là ngoại lệ của quy tắc private + signed URL. |

> **Trạng thái tài liệu**: viết 2026-06-10, cập nhật các đợt lớn tới 2026-07-20. `/thu-tien` hiện dùng payment v4/v3 adapter và Period Fee V2; không dùng mô tả Utility Bill V1 làm nguồn current.
