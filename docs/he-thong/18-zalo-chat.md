# Chat Zalo (Zalo Chat)

> **Reviewed:** 2026-08-13 — đợt nâng cấp lớn "khu Zalo riêng theo công ty":
> ORG-SCOPED toàn tuyến (migration 20260813100000..130000), gửi media/voice/sticker
> từ web, reply quote thật, gắn hội thoại ↔ CRM theo SĐT, pin/mute/đánh dấu chưa
> đọc, tìm trong hội thoại, soạn tin theo SĐT, CRUD mẫu tin; worker mã hoá phiên
> AES-256-GCM + lease đơn-instance + watchdog/proactive re-login. Các đoạn dưới
> đây mô tả mô hình MỚI; chỗ nào còn tả mô hình owner-scoped cũ đã được sửa.

## Danh sách phòng gửi cho sale (28/09/2026)

Khi tư vấn phòng, phân biệt ngày khách đang ở đã báo trả với ngày hết hạn hợp đồng, xem ngày dự kiến dọn/sửa và giữ chỗ đang hiệu lực. Phòng đang dọn/sửa vẫn có thể sale nhưng phải sẵn sàng trước khi nhận khách mới; báo trả quá hẹn cần xác nhận lại. Xem [15 Kênh sale](15-kenh-cong-khai-sale-thu-tien.md).

**Mã nguồn worker Zalo đã cập nhật, nhưng chưa xác minh phiên bản đang chạy trên host.** Phát hành web không tự cập nhật worker. Trước khi hứa ngày nhận phòng, kiểm tra thông tin hiện tại trong ứng dụng; không coi các thay đổi này là bằng chứng đã gửi thông báo tới nhà cung cấp hoặc thiết bị.

## 1. Tổng quan & vai trò nghiệp vụ

Domain này đưa kênh **Zalo cá nhân** vào CRM: nhắn tin 2 chiều với khách trọ / lead / môi giới ngay trong web (route `/chat-zalo`), và gửi hàng loạt theo nhãn phân loại. Trong vòng đời tổng của CRM, Chat Zalo nằm ở khâu **giao tiếp khách hàng** — trước hợp đồng (tư vấn lead) lẫn sau hợp đồng (chăm sóc khách trọ, nhắc nợ) — nhưng hiện **chưa nối dữ liệu** với các domain khách hàng/HĐ (xem mục 6).

Nguyên tắc kiến trúc cốt lõi (khác mọi domain khác trong hệ thống):

- **Web KHÔNG bao giờ gọi Zalo trực tiếp.** Frontend (React trên Cloudflare Workers) chỉ nói chuyện với Supabase: đọc bảng `zalo_*`, gọi RPC, nhận Supabase Realtime.
- Kết nối Zalo thật do **một worker Node riêng** ([worker/index.js](worker/index.js), ~574 dòng, nằm trong repo nhưng **KHÔNG deploy cùng web** — chạy local/VPS bằng pm2) đảm nhiệm qua thư viện **zca-js** (API Zalo cá nhân *không chính thức* — rủi ro khoá nick, dùng tài khoản phụ). Worker dùng **service-role key** (bypass RLS): đọc hàng đợi `zalo_send_queue` để gửi đi, nghe WebSocket Zalo để ghi tin đến vào `zalo_messages` → Realtime tự đẩy sang trình duyệt.
- **Media (ảnh/video) KHÔNG lưu trong hệ thống** — chỉ lưu **URL CDN của Zalo** trong `zalo_messages.media_url`; FE render trực tiếp từ CDN Zalo. Vì vậy chuyển media sang R2 là vô nghĩa với module này (đã kiểm chứng trong sự cố egress 26/06 — mục 4.7).

```
┌──────────────┐   RPC zalo_send_message /…   ┌────────────────────┐
│  Web (React) │ ───────────────────────────► │ Supabase (Postgres)│
│ trên Workers │ ◄────── Realtime ─────────── │  bảng zalo_*       │
└──────────────┘                              └─────────┬──────────┘
                                                        │ service_role
                                     poll queue 2s / ghi inbound
                                             ┌──────────▼─────────────┐   WS/HTTPS   ┌──────┐
                                             │ Worker zca-js (Node)   │ ◄──────────► │ Zalo │
                                             │ local → VPS, pm2       │              └──────┘
                                             │ giữ phiên QR + cookie  │
                                             └────────────────────────┘
```

> **Trạng thái thực tế của codebase (2026-07-02):** phần **đang chạy thật** gồm: kết nối đa tài khoản qua QR, đồng bộ danh bạ + nhóm (~1.470 bạn + ~354 nhóm), nhận tin realtime (kể cả ảnh/video/reaction/thu hồi/seen), gửi text + reply, thả reaction / thu hồi / tải thêm tin cũ (nhóm) từ web, nhãn phân loại + broadcast theo nhãn. Phần **chưa chạy** (UI có sẵn hoặc schema chừa sẵn): gửi ảnh/file/sticker từ web, gắn hội thoại với customer/lead/contract (cột FK có, không gì ghi), OA/ZNS. Chi tiết mục 7.
>
> **Cập nhật 2026-08-30:** hai luồng **tự động hoá đã có engine thật** trong worker — broadcast phòng trống định kỳ (hai chế độ GỌN/ĐẦY ĐỦ, ảnh bảng render server-side) và auto-reply cho sale theo từ khoá. Xem mục 2.7 và 4.1b. Chưa chạy trên production tính tới lúc viết dòng này: cần apply migration và bật trong tab Tự động hoá.
>
> **⚠️ Thứ tự triển khai: migration TRƯỚC, deploy web SAU.** `CONV_COLS` trong [useZaloChat.ts](src/hooks/useZaloChat.ts) đã có `is_sale_partner`, nên deploy web khi cột chưa tồn tại làm PostgREST trả `42703` và **toàn bộ danh sách hội thoại trống** — hỏng cả màn chat đang chạy, không riêng tính năng mới. Đã đo bằng truy vấn thật trên production 31/08/2026.

---

## 2. Cấu trúc dữ liệu

Toàn bộ schema tạo trong 8 migration cùng ngày [20260626000001…08](supabase/migrations/20260626000001_zalo_chat_schema.sql). Tất cả bảng có trigger `*_set_user_id_audit` (gán `user_id = auth.uid()` khi NULL) + `set_*_updated_at`; `REVOKE ALL FROM anon`.

### 2.1. `zalo_accounts` — tài khoản Zalo kết nối

Mục đích: mỗi dòng = 1 nick Zalo cá nhân (hoặc OA — để sau) mà worker giữ phiên.

Cột chủ chốt:
- `kind` (CHECK ∈ {`personal`,`oa`}) — vòng này chỉ dùng `personal`; `oa` chừa sẵn.
- `name`, `zalo_uid`, `avatar_url` — worker cập nhật sau khi đăng nhập (`fetchAccountInfo`/`getOwnId`).
- `status` (CHECK ∈ {`connected`,`disconnected`,`error`,`connecting`,`waiting_scan`}) — máy trạng thái của luồng đăng nhập QR (mục 4.3). 2 giá trị sau thêm ở [20260626000003](supabase/migrations/20260626000003_zalo_account_connect.sql).
- `qr_data` (data-URL ảnh QR do worker ghi), `qr_expires_at`, `last_error`, `login_requested_at` — phục vụ dialog kết nối.
- `meta` (jsonb) — lưu `userAgent` cố định per nick (cô lập "thiết bị" đa nick — mỗi account 1 UA thật chọn theo hash id, commit 1cedb3e). **Cookie phiên KHÔNG lưu DB** — worker giữ ở file `worker/sessions/<account_id>.json`.

### 2.2. `zalo_conversations` — hội thoại (1 thread / account+peer)

- `account_id` (FK `zalo_accounts`), `thread_id` (id thread phía Zalo), `thread_type` (`user`/`group`) — **UNIQUE (account_id, thread_id)** là khoá tìm/khởi tạo hội thoại của worker.
- `peer_name`, `peer_avatar_url`, `peer_phone`, `peer_zalo_uid`, `initials`, `tone` — hiển thị danh sách.
- `kind` (CHECK ∈ {`tenant`,`lead`,`broker`,`unknown`}) + FK `customer_id→customers`, `lead_id→leads`, `contract_id→contracts`, `room_id→rooms`, `assigned_staff_id→auth.users`. `customer_id` và `lead_id` do [hàm dò theo số điện thoại](supabase/migrations/20260813130000_zalo_gan_hoi_thoai_crm.sql) và nút Gắn hồ sơ ghi. **`contract_id`, `room_id` luôn trống** (đo production 28/12/2026): hàm gắn tìm hợp đồng qua bảng `tenants` đã bỏ, nên web tự đọc hợp đồng còn hiệu lực từ `customer_id`. `kind` đổi theo lúc gắn và tháo (`tenant`, `lead`, `unknown`), danh sách trên web không đọc cột này.
- `work_alias`, `work_building`: tên gợi nhớ và toà của người có **đúng một nhãn** Zalo trùng tên toà, chỉ có khi nick đã giao cho người quản lý toà đó; `work_ai_zalo_contacts_v1` ghi lại sau mỗi lượt đồng bộ, bỏ nhãn thì thành trống.
- `label_ids` (jsonb mảng int, thêm ở [20260626000007](supabase/migrations/20260626000007_zalo_labels.sql)) — nhãn "Phân loại" Zalo gắn vào hội thoại.
- Preview: `last_message_text/_at/_dir`, `unread_count`, `is_online`, `is_pinned`/`is_muted` (2 cờ sau chưa UI nào dùng).
- `profile` (jsonb) — snapshot cho panel thông tin (`{kind, isGroup, members, desc, …}`); worker ghi `isGroup/members/desc` khi sync nhóm.
- `sub_label`, `sub_tone`, `list_tag`, `header_tag`, `header_sub` (jsonb `{l,t}`) — badge trang trí theo design, hiện chủ yếu rỗng với dữ liệu thật.

### 2.3. `zalo_messages` — tin nhắn

- `conversation_id` (FK, CASCADE), `account_id`, `direction` (`in`/`out`), `msg_type` (CHECK ∈ {`text`,`image`,`file`,`sticker`,`sys`,`video`} — `video` thêm ở [20260626000006](supabase/migrations/20260626000006_zalo_video_msgtype.sql)).
- `body` — text hoặc nhãn thay thế (`[Hình ảnh]`, `[Sticker]`, `[Vị trí]`… — worker map từ `msgType` zca).
- `media_url` — **URL CDN Zalo** (ảnh: `href/thumb/normalUrl`; video: `href`); `media_meta` (jsonb — video có `{thumb, duration}`); `media_label`, `media_tone`.
- `reply_to` (jsonb `{name,text}`), `reaction_emoji` (1 emoji hiển thị nhanh), `reactions` (jsonb, chưa dùng).
- `status` (CHECK ∈ {`pending`,`sent`,`delivered`,`seen`,`failed`}) — tick ✓ trên bong bóng; `seen` do worker set khi đối phương đọc.
- `zalo_msg_id`, `cli_msg_id` — id phía Zalo, cần cho reaction/thu hồi. **UNIQUE (account_id, zalo_msg_id)** ([20260626000004](supabase/migrations/20260626000004_zalo_message_dedup.sql)) — chống trùng khi Zalo đẩy lại tin cũ (`old_messages`) và khi echo `selfListen` đụng tin web vừa gửi; NULL vẫn cho nhiều dòng (tin pending chưa có id).
- Index: `(conversation_id, created_at)`.

### 2.4. `zalo_send_queue` — hàng đợi lệnh cho worker

Mọi thao tác từ web đi Zalo đều thành 1 job ở đây (database gọi worker ngay khi có việc, mục 4.2):
- `message_id` (FK `zalo_messages` — job gửi tin trỏ về dòng tin để cập nhật tick), `conversation_id`, `account_id`.
- `channel` (CHECK ∈ {`personal`,`oa`}) — vòng này chỉ `personal`.
- `payload` (jsonb): job gửi = `{type, body, media_url, reply_to}`; job hành động = `{action: 'react'|'recall'|'load_history', …}` kèm `target_msg_id/thread_id/thread_type` ([20260626000005](supabase/migrations/20260626000005_zalo_chat_actions.sql)).
- `status` (`queued` → `processing` → `sent`/`failed`), `attempts`, `last_error`, `processed_at`.

### 2.5. `zalo_labels` — nhãn "Phân loại" của Zalo

`label_id` (int — id phía Zalo, UNIQUE theo `account_id`), `name`, `color`, `emoji`, `sort_order`. Worker đồng bộ từ `api.getLabels()` mỗi lần kết nối (mục 4.5).

### 2.6. `zalo_message_templates` — thư viện mẫu tin

`title`, `body`, `category`, `color`, `zns_template_id` (chừa cho ZNS), `variables`, `is_active`, `sort_order`. Sửa ở [TemplateManagerDialog](src/components/chat-zalo/TemplateManagerDialog.tsx) (quyền `manage_templates`). Lúc soạn chèn **`body`**, thiếu `body` mới dùng `title` ([useZaloTemplates](src/hooks/useZaloChat.ts)).

### 2.7. `zalo_automations` — cấu hình tự động hoá

`kind` (CHECK ∈ {`broadcast_vacant`,`auto_reply`}, UNIQUE theo **tổ chức**), `enabled`, `config`, `stats` (jsonb).
Từ [20260830163815](supabase/migrations/20260830163815_zalo_tu_dong_hoa_broadcast_va_auto_reply.sql) đây **không còn là công tắc suông**: worker đọc `config` để chạy thật, và ghi `stats` làm sổ trạng thái.

- `config` — hình dạng do cặp file [worker/lib/automation-config.js](worker/lib/automation-config.js) ⇄ [src/components/chat-zalo/automationConfig.ts](src/components/chat-zalo/automationConfig.ts) định nghĩa. Hai bản phải khớp từng giá trị mặc định; [test đối chiếu](src/components/chat-zalo/__tests__/automationConfig.test.ts) canh việc đó, vì `jsonb` không có kiểu để ép hai đầu khớp nhau.
- `stats` — worker sở hữu: `lastScheduledDate`, `lastRoomsHash`, `knownRoomIds` (phát hiện phòng MỚI), `pendingSince` (đồng hồ gom sự kiện), `sentDate`/`sentToday` (trần tin/ngày).

### 2.7b. `zalo_automation_runs` — nhật ký chạy

Mỗi lượt engine chạy ghi một dòng, **kể cả lượt quyết định không gửi** (`mode` ∈ `full`/`compact`/`event`/`reply`/`skipped`/`off`/`failed`), kèm `reason` viết bằng tiếng Việt đọc được. Ba việc nó phục vụ:

1. worker rớt phiên QR thì automation chết **im lặng** — không có nhật ký thì không ai biết;
2. worker tra cooldown auto-reply theo `conversation_id`;
3. đếm trần tin/ngày.

Chỉ `service_role` ghi. `authenticated` có **đúng một** quyền `SELECT` — cố ý: sổ mà người bị ghi sổ sửa được thì không còn là bằng chứng. Khối nghiệm thu trong migration đo lại bằng `has_table_privilege` chứ không tin câu `GRANT` (Supabase cấp sẵn INSERT/UPDATE/DELETE cho `authenticated` trên mọi bảng mới — `GRANT SELECT` không thu hồi phần đó).

Bảng này là bảng zalo_* **duy nhất KHÔNG** dùng `app_private.autofill_org_zalo()`. Hàm chung đọc `COALESCE(NEW.user_id, auth.uid())`, mà nhật ký là của công ty nên không có cột `user_id` — đo thật bằng dry-run trên production: chèn một dòng không kèm `account_id` thì nổ `42703: record "new" has no field "user_id"`. Nghĩa là đúng lúc engine gặp sự cố và ghi nhật ký lỗi mà không kèm được tài khoản nào, **chính việc ghi sổ cũng hỏng** — mất đúng dòng cần nhất. Thay bằng `app_private.zalo_runs_kiem_org()`: giữ nguyên phần chặn ghi chéo công ty (khai org khác org của `account_id` → `42501`), bỏ phần suy-org-theo-người vốn không áp dụng ở đây.

### 2.7c. `zalo_conversations.is_sale_partner` — van an toàn

Cờ bật **thủ công** trong hồ sơ (công tắc «Sale, môi giới» hoặc «Nhóm sale»). Đây là điều kiện CẦN của cả hai luồng tự động: broadcast chỉ bắn vào hội thoại được chọn trong danh sách người nhận, auto-reply chỉ trả lời hội thoại có cờ này. Cố ý **không** suy tự động từ `kind`/nhãn — đoán sai nghĩa là bắn bảng giá vào mặt một khách đang khiếu nại.

### 2.8. RLS & Realtime — ORG-SCOPED (đổi 2026-08-13)

- **RLS** ([20260813100000](supabase/migrations/20260813100000_zalo_khu_rieng_theo_cong_ty.sql)) — mô hình **theo TỔ CHỨC**, thay owner-scoped cũ:
  - `organization_id` **NOT NULL** trên cả 7 bảng; trigger `app_private.autofill_org_zalo()` FAIL-CLOSED điền org theo thứ tự account → hội thoại cha → client khai (kiểm membership) → membership duy nhất → NỔ. Khai org khác org của account = 42501.
  - Policy PERMISSIVE: SELECT = `organization_id IN zalo_authorized_org_ids('view')`; WRITE = `('send')` (templates = `manage_templates`, automations = `manage_automation`). Đồng nghiệp CÙNG công ty giờ thấy chung khu chat; công ty khác tuyệt đối không.
  - RESTRICTIVE `<bảng>_org_boundary` giữ làm lớp 2 — nhánh thoát `organization_id IS NULL` đã ĐÓNG.
  - `is_admin()` đã gỡ khỏi zalo (nó ≡ `is_super_admin` từ 20260710150000; nhúng lại là mìn hẹn giờ).
- Helper `public.zalo_authorized_org_ids(action)` = `my_org_ids() ⨯ authorized_scope_v3('chat_zalo.'||action)` lọc org_wide — **RBAC v3**; `zalo_can(action, org)` bọc nó cho RPC. Bản `zalo_can` cũ đọc `staff_assignments` (nguồn đã chết từ cutover 25/07) đã bị thay — quyền giờ cấp qua màn phân quyền v3 là CÓ tác dụng.
  - ⚠ Helper đặt ở **public** có chủ đích: `authenticated` không có USAGE trên schema `app_private` (đo pg_namespace 13/08) — policy gọi thẳng `app_private.*` từ RLS sẽ chết khi user thường query.
- **Realtime publication**: 4 bảng như cũ; FE subscribe kèm filter `organization_id=eq.<org hiện hành>` để user đa-org không refetch chéo.

---

## 3. Sơ đồ quan hệ & kiến trúc

```mermaid
erDiagram
    zalo_accounts ||--o{ zalo_conversations : "account_id"
    zalo_accounts ||--o{ zalo_labels : "đồng bộ getLabels"
    zalo_conversations ||--o{ zalo_messages : "tin nhắn"
    zalo_conversations ||--o{ zalo_send_queue : "job gửi/hành động"
    zalo_messages ||--o| zalo_send_queue : "message_id (tick)"

    zalo_conversations }o--o| customers : "customer_id (chừa sẵn, chưa ghi)"
    zalo_conversations }o--o| leads : "lead_id (chừa sẵn)"
    zalo_conversations }o--o| contracts : "contract_id (chừa sẵn)"
    zalo_conversations }o--o| rooms : "room_id (chừa sẵn)"

    zalo_message_templates {
        text title "picker chèn title"
        text body "CHƯA dùng"
        text zns_template_id "chừa ZNS"
    }
    zalo_automations {
        text kind "broadcast_vacant | auto_reply"
        bool enabled "toggle-only, chưa thực thi"
    }
```

Luồng gửi 1 tin nhắn (outbound):

```mermaid
sequenceDiagram
    participant FE as Web (useSendZaloMessage)
    participant DB as Supabase
    participant W as Worker zca-js
    participant Z as Zalo
    FE->>DB: RPC zalo_send_message (optimistic bubble ngay)
    DB->>DB: INSERT zalo_messages(status=pending)<br/>+ UPDATE preview hội thoại<br/>+ INSERT zalo_send_queue(queued)
    W->>DB: poll 2s — claim queued→processing (nguyên tử)
    W->>Z: api.sendMessage(body, thread_id, type)
    Z-->>W: {msgId, cliMsgId}
    W->>DB: UPDATE zalo_messages status=sent + zalo_msg_id<br/>(nếu echo selfListen đã chèn trước → XOÁ row pending, giữ echo)
    DB-->>FE: Realtime postgres_changes → debounce 400ms → refetch
```

---

## 4. Quy tắc nghiệp vụ & tự động hoá

### 4.1. Bộ RPC (tất cả SECURITY DEFINER + `search_path=public`, revoke anon)

| RPC | Việc | Guard |
|---|---|---|
| `zalo_send_message(conv, type, body, media_url, reply_to, cli_msg_id)` | INSERT tin `pending` + cập nhật preview + enqueue | chủ hội thoại HOẶC `zalo_can('send')` |
| `zalo_mark_read(conv)` | `unread_count = 0` | owner / assigned_staff / admin |
| `zalo_react_message(msg, emoji)` | set `reaction_emoji` (lạc quan) + enqueue `action=react` | chủ HOẶC `zalo_can('send')` |
| `zalo_recall_message(msg)` | đổi thành `(Tin đã được thu hồi)` `msg_type=sys` + enqueue `action=recall`; **chỉ tin `direction='out'`** | chủ HOẶC `zalo_can('send')` |
| `zalo_load_history(conv, count≤200)` | enqueue `action=load_history` — **chỉ NHÓM** (zca-js không có API lịch sử 1-1) | chủ HOẶC `zalo_can('view')` |
| `zalo_broadcast(conv_ids[], body)` | vòng lặp: mỗi hội thoại 1 message `out` + 1 job; trả số gửi được ([20260626000008](supabase/migrations/20260626000008_zalo_broadcast.sql)) | per-hội-thoại: chủ HOẶC `zalo_can('send')` (không đủ quyền thì lặng lẽ bỏ qua) |
| `zalo_toggle_automation(kind, enabled, org?)` | upsert `enabled` (giữ nguyên, web vẫn gọi cho công tắc nhanh) | `zalo_can('manage_automation')` |
| `zalo_luu_tu_dong_hoa(kind, enabled, config?, org?)` | upsert `enabled` **và** `config`; `config=NULL` = chỉ bật/tắt, giữ cấu hình cũ | `zalo_can('manage_automation')` |
| `zalo_danh_dau_sale(conv, is_sale)` | bật/tắt `is_sale_partner` | `zalo_can('manage_automation')` — gắn cờ là thêm người vào danh sách nhận tin tự động, không phải thao tác chat thường ngày |
| `zalo_dung_khan_cap(org?)` | **phanh khẩn cấp**: huỷ job tự động còn `queued` + đánh dấu tin `pending` thành `failed` + tắt cả hai công tắc, trong MỘT giao dịch. Trả `{da_huy, tin_danh_dau_that_bai, con_dang_gui}` | `zalo_can('manage_automation')` |
| `zalo_phong_trong_cho_worker_v1(org)` | phòng còn chào được của cả công ty, cùng định nghĩa "trống" với trang chia sẻ công khai | **CHỈ `service_role`**. `copilot_available_rooms_v1` và `get_my_available_rooms` đều đòi `auth.uid()`, mà worker chạy service-role không có JWT người dùng nên không gọi được cái nào. Không trả `sale_bonus_note` (thưởng sale — nội bộ) |
| `zalo_request_connect(account_id?, name?)` | tạo account mới `status='connecting'` hoặc reset account cũ về `connecting` | owner/admin |
| `zalo_disconnect_account(account_id)` | `status='disconnected'`, xoá `qr_data` | owner/admin |

Quyền UI: module **`chat_zalo`** trong catalog phân quyền ([permissions.ts](src/lib/permissions.ts), [permissionPages.ts](src/lib/permissionPages.ts)) — core `view` (gate route), extra `send`, `manage_automation`, `manage_templates`.

### 4.1b. Hai engine tự động hoá (2026-08-30)

**Broadcast phòng trống** ([worker/lib/automation.js](worker/lib/automation.js), nhịp riêng 60 giây):

Quyết định "có gửi không, chế độ nào" nằm trọn trong [automation-scenario.js](worker/lib/automation-scenario.js) — hàm thuần, không đụng mạng/DB/đồng hồ, nên kiểm được bằng bảng tình huống ([test](worker/__tests__/automation-scenario.test.js)). Hai chế độ:

| Chế độ | Nội dung |
|---|---|
| **GỌN** | link tổng + ảnh bảng danh sách kiểu Excel |
| **ĐẦY ĐỦ** | như trên, **cộng** chi tiết + ảnh từng phòng (mỗi phòng một tin) |

Chế độ của một ngày lấy theo **thứ** người dùng cài; hai quy tắc theo **thay đổi** ghi đè lên nó: có phòng trống MỚI so lần trước → nâng GỌN thành ĐẦY ĐỦ; danh sách y hệt → **bỏ lượt**. Lượt bổ sung trong ngày gom sự kiện `debounceMinutes` rồi gửi riêng chi tiết phòng vừa trống.

Ba điểm thiết kế đáng ghi:
- **Đi qua `zalo_send_queue`, không gọi thẳng zca.** `not_before` biến việc rải nhịp thành *dữ liệu*: worker restart giữa chừng thì phần chưa gửi vẫn còn và vẫn đúng giờ, thay vì mất hoặc bắn dồn một cục. Claim nguyên tử của queue chống gửi trùng, và tin tự động hiện trong khung chat y như tin người gửi.
- **Ảnh render server-side**: [room-list-image.js](worker/lib/room-list-image.js) là bản port của `exportRoomListImage.ts` sang `@napi-rs/canvas`; model bảng port ở [room-list-table.js](worker/lib/room-list-table.js). Hai cặp file này phải giữ khớp với bản `src/pages/phong-trong/` — worker không import được TypeScript nên đây là chỗ dễ trôi nhất.
- **Ba phanh chống spam kiểm TRƯỚC khi xếp hàng**: khung giờ, giãn nhịp (giữa người nhận và giữa các tin phòng), trần tin/ngày. Trần được trừ theo số tin *thật sự xếp được*, không phải số dự định. `zca-js` là API không chính thức nên đây là ràng buộc thiết kế, không phải tuỳ chọn.

**Mặt trái của việc xếp cả lô — và cái phanh vá nó** ([20260831015222](supabase/migrations/20260831015222_zalo_dung_khan_cap_tu_dong_hoa.sql)): vì cả lô đã nằm sẵn trong hàng đợi với giờ gửi rải trước, **gạt công tắc chỉ ngăn lượt SAU** — lô đang bay vẫn lần lượt đi ra. Cắn thật ngay lượt chạy đầu tiên trên production 31/08/2026: chủ dự án bấm tắt, 32 tin vẫn tiếp tục nhắn suốt ~2,5 phút. Với lô đầy đủ gửi nhiều nhóm thì khoảng đó là hàng chục phút, và không có cách nào chặn ngoài tắt nguồn máy chạy worker. Một công tắc mà bấm xong thứ nó điều khiển vẫn chạy tiếp thì không phải công tắc.

`zalo_dung_khan_cap` là phanh thật. Nó **cố ý không đụng job `processing`** — worker đang cầm job đó giữa chừng một lời gọi zca, xoá dòng dưới chân nó chỉ tạo ra tin đã gửi mà DB tưởng chưa. RPC trả về số đó (`con_dang_gui`) và giao diện nói thẳng ra, vì người dùng sẽ thấy một tin lọt sau khi bấm và mất tin vào nút nếu ta giấu.

**Auto-reply cho sale** ([worker/lib/auto-reply.js](worker/lib/auto-reply.js), kích hoạt từ `handleInbound`): bốn cửa theo thứ tự rẻ-trước-đắt-sau — hội thoại có `is_sale_partner` → tin KHÔNG chạm danh sách chặn → tin CÓ khớp từ khoá → hết cooldown và chưa chạm trần ngày. Cửa "chặn" đặt **trước** cửa "khớp" có chủ ý: tin *"còn phòng nào cho cọc trước không"* khớp cả hai, và trong tình huống đó thứ đúng là im lặng.

Nội dung trả lời = lời chào người dùng soạn sẵn + số liệu lấy thẳng từ CSDL, **không** để mô hình ngôn ngữ tự viết: [docs/zalo/PLAN.md](docs/zalo/PLAN.md) ghi NO-GO cho AI auto-send trên tài khoản Zalo cá nhân. Câu hỏi lạ thì máy im lặng để người thật trả lời — im lặng là hành vi mặc định an toàn.

### 4.2. Vòng lặp worker ([worker/index.js](worker/index.js))

- **Database gọi khi có việc** ([20261222155125](supabase/migrations/20261222155125_zalo_goi_worker_khi_co_viec.sql) + [wake-channel.js](worker/lib/wake-channel.js)): trigger trên `zalo_send_queue` và `zalo_accounts` phát tên loại việc (`queue`/`accounts`, không kèm dữ liệu) vào kênh Realtime riêng tư `zalo-worker`. `realtime.messages` không có policy nào nên chỉ service role nghe được; đừng thêm policy cho kênh này. Tin hẹn xa hơn 12 giây thì trigger không gọi, worker tự hẹn giờ.
- **Tick 2s chạy trong RAM**, chống tick chồng (`ticking` flag), chỉ hỏi database khi được gọi, tới giờ `not_before` gần nhất, hoặc chưa nghe được kênh. Mỗi tick: (a) xét danh sách nick kind=personal đang nhớ (đọc lại khi được gọi, khi nối lại kênh và mỗi giờ) — account `connecting`/`waiting_scan` → đọc lại rồi chạy `startLoginQR`; account `connected` chưa có phiên → `tryRelogin` từ cookie file; (b) lấy tối đa 10 job `queued` (channel personal), xử lý tuần tự; đủ 10 thì lấy tiếp tới hết.
- **Lời gọi rớt không mất việc**: nhịp báo còn sống 5 giây (`zalo_worker_heartbeat_v1`) trả kèm việc tới hạn sớm nhất và dấu vân tay danh sách nick. Mất kênh thì worker hỏi mỗi 2 giây như trước 22/12/2026. `ZALO_WORKER_POLL_ONLY=1` trong `.env` của worker ép về cách đó.
- **Claim nguyên tử**: `UPDATE … SET status='processing' WHERE id=… AND status='queued'` — 0 dòng đổi nghĩa là tick khác đã nhận → bỏ qua (chống gửi trùng, commit 33fafad).
- **Đọc gộp trước khi gửi** ([send-facts.js](worker/lib/send-facts.js)): mỗi phép kiểm khai các dòng nó cần (`scopeNeeds`, `deliveryNeeds`, `saleBatchNeeds`), worker hỏi một lần bằng hàm chỉ đọc `zalo_worker_send_facts_v1` (chỉ `service_role`), rồi các luật ở `worker/lib` quyết định trên dữ liệu đó. Hàm SQL không chứa luật. Tin tự động được đọc lại MỚI ngay trước mỗi lần gọi Zalo. Một tin tốn 4 đến 6 lệnh: đọc, nhận việc, đọc lại, xin phép gửi, chốt; album có video gọi Zalo nhiều lần nên tốn hơn. Không đọc được thì hoãn 15 giây, không đoán.
- **Rải nhịp anti-spam**: giữa các job ngủ 700–1500ms ngẫu nhiên — để broadcast hàng loạt không bị Zalo coi là spam.
- **Inbound** (`listener.on('message')`, bật `selfListen: true`): một lệnh `zalo_worker_ingest_message_v1` làm cả ba việc trong một giao dịch: tìm hoặc tạo hội thoại theo `(account_id, thread_id)` → chèn tin nếu chưa có theo `(account_id, zalo_msg_id)` → cập nhật preview + `unread_count` (+1 nếu tin đến; tin **mình tự gửi từ điện thoại** cũng về đây với `isSelf=true` → lưu `direction='out'`, unread=0).
- **Database hỏng lúc tin tới** ([inbound-hold.js](worker/lib/inbound-hold.js)): lỗi mạng hoặc database tạm hỏng thì tin nằm trong RAM và thử lại sau 1, 2, 4, 8 rồi 15 giây một lần; trong một hội thoại tin sau đợi tin trước. Tối đa 2.000 tin và 5 phút; phiên đóng, nick đổi công ty hoặc mất lease thì bỏ, log ghi số tin đã bỏ. Tin chờ quá một phút vẫn lưu nhưng máy không tự trả lời. Mất hẳn database quá 30 giây thì worker mất lease và tự thoát, tin đang giữ mất theo. Thu hồi, cảm xúc, đã xem và đồng bộ tin cũ chưa có phần giữ lại này.
- **Phân loại media** (`classifyMessage`): `chat.photo` → `msg_type='image'` + URL CDN; `chat.video.msg` → `video` + `media_meta={thumb,duration}`; còn lại text/nhãn (`[Sticker]`, `[Tin nhắn thoại]`, `[Danh thiếp]`, `[Vị trí]`…).
- **Đồng bộ khi kết nối**: `requestOldMessages(User+Group)` (tin gần đây, về qua event `old_messages` → upsert theo thread, preview chỉ cập nhật khi mới hơn — guard `.lt('last_message_at', ts)`); `syncContacts` (getAllFriends 20k + getAllGroups/getGroupInfo → upsert hội thoại, chunk 200); `syncLabels` (mục 4.5).
- **Inbound phụ**: `reaction` (map mã zca `/-heart`↔emoji), `undo` (đổi tin thành thu hồi), `seen_messages` (set `status='seen'` cho tin `out` của thread) — best-effort, defensive theo shape event.
- **Xử lý job**: `react` → `api.addReaction`; `recall` → `api.undo`; `load_history` → `api.getGroupChatHistory` rồi upsert; mặc định → `api.sendMessage` + cập nhật tick (nếu echo selfListen đã chèn cùng `zalo_msg_id` → xoá row pending của web, giữ echo).

### 4.3. Luồng kết nối tài khoản (QR)

```mermaid
stateDiagram-v2
    [*] --> connecting: RPC zalo_request_connect
    connecting --> waiting_scan: worker loginQR → ghi qr_data (data URL, hạn 4')
    waiting_scan --> connected: user quét bằng app Zalo<br/>worker lưu cookie file + name/uid/avatar
    connecting --> error: loginQR lỗi (last_error)
    connected --> connected: restart worker → tryRelogin từ cookie
    connected --> error: cookie hết hạn → "bấm Đăng nhập lại"
    connected --> disconnected: RPC zalo_disconnect_account
```

FE hiện QR qua Realtime `zalo_accounts` ([ConnectZaloDialog](src/components/chat-zalo/ConnectZaloDialog.tsx)) + poll dự phòng 15s trong [useZaloAccounts](src/hooks/useZaloChat.ts) (tắt khi tab ẩn). Ràng buộc vận hành: **1 listener / nick** — mở Zalo Web cùng nick nơi khác sẽ đá rớt phần nhận tin (worker tự re-login từ cookie); dùng **tài khoản phụ riêng** cho worker; mỗi nick 1 user-agent cố định. Chi tiết: [worker/README.md](worker/README.md) + [docs/zalo/ZALO-WORKER-SETUP.md](docs/zalo/ZALO-WORKER-SETUP.md).

### 4.4. Chống trùng tin — 3 lớp

1. UNIQUE `(account_id, zalo_msg_id)` ở DB (mục 2.3).
2. Claim job nguyên tử + chống tick chồng ở worker (mục 4.2).
3. Dedup echo: tin web gửi (row `pending`) vs echo `selfListen` — worker so `zalo_msg_id`, trùng thì xoá row pending.

### 4.5. Nhãn phân loại (labels)

Worker đồng bộ `api.getLabels()` → upsert `zalo_labels` + xoá nhãn không còn; rồi gắn `label_ids` vào hội thoại: reset về `[]` rồi gộp các thread có **cùng bộ nhãn** thành ít câu UPDATE (chunk 300). Gotcha: id hội thoại nhóm phía Zalo có thể mang tiền tố `g` → worker thử cả 2 biến thể để khớp `thread_id`. FE lọc theo 1 nhãn ([LabelFilter](src/components/chat-zalo/LabelFilter.tsx)), broadcast chọn người nhận theo nhãn.

### 4.6. Tin Zalo mới chưa báo ra điện thoại

Hiện không có báo đẩy khi có tin Zalo đến; tin chỉ hiện trong màn Chat Zalo. Trước 22/12/2026 worker có gọi edge `send-push` cho mỗi tin đến nhưng thiếu `idempotencyKey` nên lượt nào cũng bị trả lỗi 400, chưa điện thoại nào nhận được. Lời gọi đó đã gỡ. Muốn có tính năng này thì ghi thông báo vào hàng đợi chung (`push_state='QUEUED'`) để đi qua cài đặt cá nhân và giờ yên, xem [13-bao-cao-dashboard-thong-bao.md](docs/he-thong/13-bao-cao-dashboard-thong-bao.md); không gọi `send-push` thẳng từ worker.

### 4.7. ⚡ QUY TẮC HIỆU NĂNG — bài học egress 3.1GB ngày 26/06 (fix [49f33f7](src/hooks/useZaloChat.ts), 30/06)

Sự cố: worker bulk-sync (đồng bộ danh bạ/tin gần đây) ghi **hàng nghìn dòng**, mỗi dòng bắn 1 event Realtime; FE khi đó invalidate ngay từng event → refetch `select('*')` **toàn bộ** danh sách ~1.832 hội thoại N lần = **egress O(N²)** → 3.1GB/ngày. Hai điểm dễ hiểu sai:

- **Thủ phạm egress là TRÌNH DUYỆT**, không phải worker — worker chỉ *ghi* vào DB (= ingress, không tính egress).
- **R2 không giúp gì** — media đã nằm ở CDN Zalo, thứ tốn băng thông là các câu SELECT lặp của FE.

Ba quy tắc bắt buộc (đã cài trong [useZaloChat.ts](src/hooks/useZaloChat.ts) — sửa hook này phải giữ nguyên cả ba):

1. **Debounce invalidate realtime**: `useZaloRealtime` gom mọi event trong cửa sổ **400ms** (accounts 200ms) về **1 lần** `invalidateQueries` per queryKey — cơn bão sync N dòng → ~1 refetch/đợt; chat lẻ vẫn cập nhật dưới nửa giây. KHÔNG bao giờ invalidate trực tiếp trong callback `postgres_changes`.
2. **Chọn cột, cấm `select('*')`**: hằng `CONV_COLS` / `MSG_COLS` liệt kê đúng cột mapper dùng. Thêm cột hiển thị mới = thêm vào hằng, không quay về `*`.
3. **LIMIT trần**: hội thoại `CONV_LIMIT=5000`; tin nhắn `MSG_LIMIT=1000` **mới nhất** (query `desc` rồi đảo lại phía client) — không kéo cả lịch sử mỗi refetch; tin cũ hơn nạp chủ động qua `zalo_load_history`.

Cùng họ tối ưu: subscribe tin nhắn **chỉ cho hội thoại đang mở** (channel `zalo-msg-<id>`, filter `conversation_id=eq.`), danh sách vẽ **100 dòng** một lượt ([ConversationList](src/components/chat-zalo/ConversationList.tsx), bấm «Xem thêm» để hiện tiếp), poll accounts dừng khi tab ẩn.

---

## 5. Quy trình theo từng trang (page)

### 5.1. `/chat-zalo` ([ChatZaloPage.tsx](src/pages/chat-zalo/ChatZaloPage.tsx))

Dựng lại ngày 28/12/2026 theo bản vẽ chủ công ty duyệt. Route khai báo trong [App.tsx](src/App.tsx) với `RequirePermission module="chat_zalo" action="view"`; vào từ menu trái (nhóm Kênh chat) hoặc ô Chat Zalo ở màn chính điện thoại. `MainLayout fullBleed`, điện thoại ẩn thanh đầu chung.

**Hai cách bày, một bộ thành phần.** `usePhoneViewport()` (≤767 px) quyết định: điện thoại là ba màn nối nhau (danh sách, cuộc chat, hồ sơ), máy tính là ba cột. Giao diện viết bằng CSS riêng trong [chatZalo.css](src/components/chat-zalo/chatZalo.css), mọi luật nằm dưới lớp gốc `.cz` (`dt` là điện thoại, `mt` là máy tính) nên không ảnh hưởng trang khác. Màn máy tính hẹp thì cột hồ sơ đè lên cuộc chat.

**Nút quay lại của điện thoại.** [useChatView](src/hooks/chat-zalo/useChatView.ts) giữ màn đang mở trong `history.state`, không đưa mã cuộc chat lên thanh địa chỉ. [backLevels](src/hooks/chat-zalo/backLevels.ts) cho mỗi lớp nổi một nấc lịch sử, nên nút quay lại đóng lớp trên cùng trước rồi mới lùi màn. Lớp mới phải dựng qua [ui/Layer.tsx](src/components/chat-zalo/ui/Layer.tsx) (`ChatSheet`, `ChatScreen`, `ChatMenu`, `ConfirmSheet`) thì mới có phần này.

**Danh sách** ([ConversationList](src/components/chat-zalo/ConversationList.tsx), [ConversationRow](src/components/chat-zalo/ConversationRow.tsx)):
- Thẻ phòng cuối tên do [roomTag.ts](src/components/chat-zalo/roomTag.ts) quyết định, theo thứ tự: phòng trong hợp đồng còn hiệu lực của khách đã gắn ([useLiveStays](src/hooks/chat-zalo/useLiveStays.ts)) → «Sale» → phòng ghi trong tên gợi nhớ khi toà ở đó trùng `work_building` → chỉ toà. Không có `work_building` thì **không đọc phòng từ tên**, vì tên đó do người kia tự đặt trên Zalo. Tên chỉ bớt phần «phòng - toà» khi thẻ ghi đúng phần đó; hai bên nói khác nhau thì hiện cả hai. Luật đọc tên gợi nhớ phải khớp `roomAlias` của worker, có test đối chiếu.
- Cũng từ hợp đồng còn hiệu lực đó mà ra bộ lọc «Khách trọ», nhóm «Theo toà» và chữ để tìm (`withPlace`), nên người đã trả phòng không còn nằm trong đó, trừ khi vẫn mang nhãn toà. Trang tự đọc lại phần này mỗi 10 phút, tab ẩn lâu hơn thế thì đọc lại ngay lúc quay về, hồ sơ của cuộc chat đang mở cũng vậy; đọc lỗi thì giữ thẻ đang có và báo ở cả danh sách lẫn Gửi hàng loạt, vì lúc đó lọc theo toà có thể thiếu người. Khách có nhiều hợp đồng còn hiệu lực thì chỉ lấy hợp đồng đang ở, bắt đầu gần nhất.
- Lọc bằng `filterConversations` trong [conversationState.ts](src/components/chat-zalo/conversationState.ts), vùng này Hermes chép nguyên nên sửa thì phải sửa cả bảng đối chiếu. Mỗi lúc một cách lọc. Vẽ 100 dòng, bấm «Xem thêm» để hiện tiếp.
- Ghim, tắt thông báo, đánh dấu chưa đọc, gắn hồ sơ, nhóm sale nằm trong [ConversationMenu](src/components/chat-zalo/ConversationMenu.tsx), mở bằng giữ tay, chuột phải hoặc nút ba chấm.
- Nick: [AccountSwitcher](src/components/chat-zalo/AccountSwitcher.tsx) + [useNicks](src/pages/chat-zalo/useNicks.ts). Lượt nối chưa rõ kết quả thì chỉ đọc lại, không xin mã lần nữa. Băng mất kết nối ([ZaloWorkerBanner](src/components/chat-zalo/ZaloWorkerBanner.tsx)) đọc nhịp tim của worker.

**Cuộc chat** ([ChatThread](src/components/chat-zalo/ChatThread.tsx), [MessageList](src/components/chat-zalo/MessageList.tsx), [Composer](src/components/chat-zalo/Composer.tsx)):
- Chữ gõ dở, tệp đang chọn và tin đang trả lời giữ theo từng cuộc chat ([chatDrafts.ts](src/components/chat-zalo/chatDrafts.ts)), chỉ trong bộ nhớ của trang. Lượt gửi luôn mang mã cuộc chat của nó, đổi cuộc chat giữa chừng không gửi nhầm.
- Tin của cùng một cuộc chat đi lần lượt. Mất phản hồi lúc gửi thì để riêng phần chưa rõ kết quả và khoá ô soạn cho tới khi người dùng nói đã xem lại; phần chưa gửi vẫn giữ, hiện lại sau đó. Tin máy chủ từ chối thì chữ về lại ô soạn, nhiều tin cùng về thì đứng theo thứ tự đã gửi.
- Ảnh, tệp kèm chữ mà đang trả lời hoặc có nhắc tên thì tệp đi trước, chữ đi sau thành tin riêng: `zalo_send_media` không nhận tin được trích và người được nhắc. Chữ đi sau trả lời đúng tin đã chọn lúc bấm Gửi; tin chọn thêm trong lúc chờ để dành cho câu sau. Chữ chưa gửi được thì về ô soạn kèm đúng tin nó đang trả lời, trừ khi ô soạn đang có câu khác trả lời tin khác; ảnh không kèm chữ và tin thoại không trích được tin, nên tin chọn thêm trong lúc chờ vẫn là tin sẽ trả lời.
- Tin còn chờ gửi không cho trả lời, thả cảm xúc, thu hồi hay xoá ([messageJobs.ts](src/components/chat-zalo/messageJobs.ts)): việc đã vào hàng đợi thì worker vẫn gửi, ẩn đi chỉ làm người dùng không thấy.
- Gửi lại tin lỗi ([useResendZaloMessages](src/hooks/chat-zalo/useResendZaloMessages.ts)) dựng lại từ đúng việc đã xếp trong `zalo_send_queue`; lần trước chưa rõ kết quả thì hỏi trước. Mã chống trùng gắn với việc gửi cũ và tình trạng được đọc lại ngay trước khi gửi, nên mỗi việc hỏng chỉ gửi lại một lần dù bấm ở tin nào của nó; lượt gửi lại đó cũng hỏng thì gửi lại từ tin mới hơn. Ảnh chuyển tiếp có chú thích chỉ gửi lại được nguyên cả việc, vì `zalo_forward_media_v1` tự dựng lại chú thích từ tin gốc.
- Mở cuộc chat gọi `zalo_mark_read` và `zalo_send_seen`, tức báo «đã xem» sang Zalo. Máy tính mở sẵn cuộc chat đầu danh sách nhưng không gọi hai lệnh này. **Đừng mở cuộc chat thật để kiểm thử.**
- «Tải thêm tin cũ» chỉ có với nhóm; tin CRM đã lưu xem ở [SavedHistory](src/components/chat-zalo/SavedHistory.tsx).

**Hồ sơ** ([InfoPanel](src/components/chat-zalo/InfoPanel.tsx), [CrmInfoCard](src/components/chat-zalo/CrmInfoCard.tsx)): khách đọc qua `zalo_get_crm_summary`, phòng và hợp đồng đọc từ hợp đồng còn hiệu lực của khách đó ([useZaloCrmSummary](src/hooks/chat-zalo/useZaloCrmProfile.ts)), không dùng bản sao trong `profile` và không hiện công nợ. Hợp đồng vừa đọc không phải của khách máy chủ đang ghi thì không hiện; người không được xem «Cư dân» thì máy chủ không trả tên khách, hợp đồng vẫn hiện nếu họ xem được toà đó. Gắn, tháo ở [LinkCustomerDialog](src/components/chat-zalo/LinkCustomerDialog.tsx), cần quyền `send`; dòng máy chủ trả về được đưa ngay vào danh sách và bỏ hết bản hồ sơ đã đọc của cuộc chat đó.

**Gửi hàng loạt** ([BroadcastDialog](src/components/chat-zalo/BroadcastDialog.tsx)) và **Gửi cho người khác** ([ForwardMediaDialog](src/components/chat-zalo/ForwardMediaDialog.tsx)): chọn người, xem lại, gửi. Phần tính chung ở [recipients.ts](src/components/chat-zalo/recipients.ts): nhiều nick cùng có cuộc chat với một người hay một nhóm thì chỉ gửi qua một nick. Nhóm nhận ra bằng `thread_id`; người thì **mỗi nick thấy một `thread_id` khác nhau** nên `placeFinder` nhận ra bằng số điện thoại Zalo, rồi bằng tên tệp ảnh đại diện tự đặt (32 ký tự, nick nào cũng thấy như nhau; ảnh có sẵn của Zalo không tính). Đo ngày 29/12/2026: 251 ảnh có mặt ở nhiều nick, không ảnh nào thuộc hai người trong một nick, không cặp nào lệch số điện thoại. Gộp lại mà một nick có hai cuộc chat, hoặc ra hai số hay hai ảnh khác nhau (số vừa sang chủ mới), thì để riêng. Trùng tên hay chung hồ sơ khách thì chưa đủ chắc, vợ chồng ở chung phòng cũng vậy, nên vẫn coi là hai người. Nick không ở trạng thái `connected` thì cuộc chat của nó không vào danh sách chọn, đầu danh sách ghi còn thiếu mấy nơi; đang chọn mà nick mất kết nối thì chặn gửi cho tới khi người dùng tự bỏ các nơi đó. `zalo_broadcast` chỉ trả số đã xếp hàng, không nói nơi nào thiếu; thiếu hoặc mất phản hồi thì khoá đợt đó ở màn Kết quả gửi cho tới khi người dùng nói đã xem hết.

**Tự động hoá** ([AutomationPanel](src/components/chat-zalo/AutomationPanel.tsx), [AutomationSettingsDialog](src/components/chat-zalo/automation/AutomationSettingsDialog.tsx)): mọi con số trên màn phải có nguồn, đọc từ `config` hoặc `zalo_automation_runs`; thiếu nguồn thì ghi «Chưa rõ» hay «Chưa đặt». Người nhận lưu theo từng nick (`zalo_save_account_recipients_v1`), máy chủ từ chối lượt lưu lẫn nơi của nick khác, nên đổi nick khi chưa lưu thì hỏi lại. Nơi nào nick khác đang gửi (`otherSender`, cùng cách nhận ra người và nhóm như trên) thì nick này không chọn thêm được; chỉ có màn hình chặn, máy chủ không chặn. `zalo_luu_tu_dong_hoa` ghi đè cả công tắc, nên lưu phần trả lời tự động thì `useSaveAutomation` đọc lại công tắc ngay trước đó và giữ nguyên. Đây là chỗ bản cũ từng ghi số giả («8 môi giới», «đã trả lời 24 tin») và người dùng tin là máy đang chạy.

**Đang tải và tải lỗi**: lần đầu là khối xám; tải lỗi thì ghi rõ thứ chưa tải được kèm nút thử lại và giữ nội dung cũ nếu có, không hiện như «chưa có gì».

**Kiểm thử**: [ChatZaloPage.test.tsx](src/pages/chat-zalo/__tests__/ChatZaloPage.test.tsx) dựng cả trang trên một cơ sở dữ liệu giả; từng phần có bài riêng trong `src/components/chat-zalo/__tests__` và `src/hooks/chat-zalo/__tests__`.

---

## 6. Liên kết sang domain khác (vào / ra)

**Đi RA:**
- → **Thông báo / Web Push**: tin Zalo đến chưa báo ra điện thoại (mục 4.6). Ghi chú: enum `notification_channel` của domain Thông báo có giá trị `ZALO` — đó là **khung gửi thông báo hệ thống qua Zalo, chưa chạy**, không liên quan tới module chat này.
- → **Khách hàng / Lead / HĐ / Phòng**: FK `customer_id`/`lead_id`/`contract_id`/`room_id`/`assigned_staff_id` trên `zalo_conversations` (mục 2.2). Khách gắn bằng tay ở màn Chat Zalo hoặc tự gắn theo số điện thoại; phòng và hợp đồng đọc qua `contract_customers` của khách đó.
- → **Phân quyền nhân sự**: module `chat_zalo` (view/send/manage_automation/manage_templates) trong catalog quyền theo trang; RPC guard qua `zalo_can` (mục 4.1).

**Đi VÀO:**
- ← **Sale Phòng / Phòng trống**: automation `broadcast_vacant` đọc phòng trống qua `zalo_phong_trong_cho_worker_v1` (cùng định nghĩa "trống" với trang chia sẻ công khai `/r/:token`) rồi vẽ đúng bảng Excel mà Sale vẫn gửi Zalo — dùng lại model bảng của [roomListTable.ts](src/pages/phong-trong/roomListTable.ts), port sang Node ở [worker/lib/room-list-table.js](worker/lib/room-list-table.js).
- ← Các domain khác hiện **không đọc** bảng `zalo_*` nào (nút "Gửi Zalo" trên hoá đơn (`InvoiceSendActions` — dead code, đã xóa 02/09/2026), trang khách hàng… hiện mở deep-link/copy nội dung, không đi qua module chat).

**Ranh giới hạ tầng:** worker là tiến trình riêng giữ service-role key, poll queue mỗi 2 giây và có thể bypass RLS. Cookie phiên Zalo nằm trong JSON plaintext ở `worker/sessions/`; giới hạn quyền file/backup/log, dùng tài khoản phụ và xoay phiên nếu lộ. Xem [runbook Zalo](../zalo/README.md).

---

## 7. Trạng thái module & tài liệu trong `docs/zalo/`

### 7.1. Chạy thật vs. chưa chạy (cập nhật 2026-08-13)

| Đã hiện thực (đợt 13/08 — code + gate + E2E build local; ✋ = chưa chạy với nick Zalo thật) | Chưa chạy / mới là khung |
|---|---|
| **ORG-SCOPED toàn tuyến**: mỗi công ty một khu Zalo, RLS v3, autofill org fail-closed — verify bằng role thật (org DEMO thấy 0 dòng org THẬT; Chủ công ty không-super-admin thấy đủ 1.832 hội thoại) | **Tự động hoá**: engine đã viết + có test, nhưng CHƯA chạy production (chờ apply migration + bật) |
| Gửi **ảnh album/file/sticker/voice** từ web ✋: bucket private `zalo-media`, RPC `zalo_send_media`, worker tải bytes → zca; media tự host nên reload vẫn hiện | **OA / ZNS** (cột chừa sẵn) |
| **Reply quote THẬT** ✋ (zalo_raw + payload target → SendMessageQuote; Zalo từ chối quote thì gửi thường), mentions plumbing BE sẵn | **@mention nhóm trên UI** — cần lưu sender_uid/tên thành viên nhóm (v1 chưa có cột); RPC đã nhận `p_mentions` |
| **Gắn hội thoại ↔ CRM**: matcher SĐT (tenants+HĐ ACTIVE → customers → leads, CÙNG org), trigger + backfill sau sync, gắn/tháo tay, InfoPanel dữ liệu LIVE (`zalo_get_crm_summary`) | Ảo hoá danh sách dài (vẽ 100 dòng một lượt + tìm) |
| **Idempotency gửi** (client_dedup_key + randomUUID + busy-lock), unread gate theo msgId, tên 1-1 không nhiễm uid shop | `assigned_staff_id` (giao hội thoại cho nhân viên cụ thể) |
| Pin/mute/đánh dấu chưa đọc (menu chuột phải), chip **Danh bạ**, tìm trong hội thoại (bỏ dấu), soạn tin theo SĐT ✋ (job find_user), xoá phía mình ✋, seen/typing outbound ✋ | |
| **CRUD mẫu tin** (dialog + quyền manage_templates; picker chèn **body** — sửa bug chèn title) | |
| Worker: phiên **mã hoá AES-256-GCM** (fail-closed, migrate plaintext tại chỗ), **lease đơn-instance** (test 2 instance thật), watchdog keepAlive 90s + proactive re-login 3.5 ngày ✋, backoff/kick 3000-3003 ✋, WRONG_ACCOUNT guard, graceful shutdown | |
| Quy tắc chống egress (debounce + cột + limit) — GIỮ NGUYÊN, realtime filter thêm theo org | |

**Khoảng trống xác minh (13/08)**: các mục đánh ✋ chưa chạy với nick Zalo THẬT
(worker chưa được khởi động lại với `ZALO_SESSION_KEY` + quét QR). Việc của người
vận hành: sinh key, chạy worker, quét QR nick phụ, gửi thử 1 ảnh + 1 reply +
1 voice, xem `docs/zalo/ZALO-WORKER-SETUP.md`.

### 7.2. Đọc tài liệu `docs/zalo/` cho đúng

- **Áp dụng cho repo này**: [Zalo README](../zalo/README.md), [kế hoạch canonical](../zalo/PLAN.md) và [runbook worker](../zalo/ZALO-WORKER-SETUP.md). README đã hợp nhất trạng thái thay cho file status cũ.
- Các bản thiết kế n2store/SSE trước đây đã bị loại khỏi repo; không dùng kiến trúc đó để triển khai Chat Zalo hiện tại. Repo này Supabase-native (Realtime thay SSE, RLS + RPC thay route Render).
