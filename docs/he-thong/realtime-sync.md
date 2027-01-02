# Đồng bộ Realtime (6 họ kênh, bắt kịp, chỉ báo kết nối)

> **Phạm vi**: cơ chế đồng bộ dữ liệu thời gian thực giữa các client (nhiều thiết bị, nhiều nhân
> viên cùng lúc): *bảng nào phát event → invalidate query key nào → màn nào tự làm mới*, chuyện gì xảy
> ra khi kết nối rớt, và **luật bảo trì** để không tái phát lỗi "màn kẹt dữ liệu cũ".
>
> **Bài học gốc**: 2026-07-07 — xoá 3 phiếu điện T7 bên Thu chi nhưng màn mobile "Đóng điện nước" vẫn
> hiện "Đã đóng" vì `["utility-payments"]` không nằm trong danh sách invalidate của hub. Viết lại
> 21/10/2026 theo [plan realtime + thông báo](../plans/2026-10-21-realtime-thong-bao-toi-uu.md) (gói A).
>
> **Nguồn sự thật là code + gate, không phải đoạn văn này**: danh sách bảng
> [syncTables.ts](../../src/lib/realtime/syncTables.ts), descriptor
> [src/hooks/realtime/](../../src/hooks/realtime/), bề mặt
> [realtime-surface.json](../../contracts/surfaces/realtime-surface.json); gate
> `check-realtime-descriptors` / `-surface` / `-query-keys` / `-key-ownership`.

---

## 1. Sáu họ kênh

| Kênh (topic) | Bảng · filter · event | Gom | Bắt kịp (onResync) | Mount |
|---|---|---|---|---|
| **Hub** `crm-data-sync-<uid>` (id `hub`) | 19 bảng nghiệp vụ ([syncTables.ts](../../src/lib/realtime/syncTables.ts)) · không filter · `*` | cụm xuyên bảng 800 ms, trần 2,4 s ([hubCollector.ts](../../src/lib/realtime/hubCollector.ts)) | `catchUp`: một lượt invalidate query **active** theo gốc key descriptor + nhóm quyết toán | `<RealtimeDataSync/>` ở [AppProviders](../../src/app/providers/AppProviders.tsx) (ngoài OrganizationProvider), ref-count |
| **Chuông** `notif-<uid>` (id `notif`) | `notifications` · `user_id=eq.<uid>` | gói C | gói C: invalidate `["notifications"]` | `NotificationsRealtime` ở AppProviders — xem [useNotifications.ts](../../src/hooks/useNotifications.ts) |
| **Zalo danh sách** `zalo-convs-<org>` (id `zalo-convs`) | `zalo_conversations`, `zalo_accounts`, `zalo_labels` · `organization_id=eq.<org>` · `*` | 800 ms, trần 2,5 s, tab ẩn giữ cờ; key **exact** theo org | invalidate exact danh sách/tài khoản/nhãn của org | `/chat-zalo` ([useZaloChat.ts](../../src/hooks/useZaloChat.ts) `useZaloRealtime`) |
| **Zalo luồng tin** `zalo-msg-<conv>` (id `zalo-msg`) | `zalo_messages` · `conversation_id=eq.<conv>` · `*` | như trên; chỉ làm mới luồng tin đang mở | invalidate exact `["zalo","messages",conv]` | `/chat-zalo`; hội thoại mặc định được CHỐT một lần (useActiveConversation) |
| **Network Center** `network-center-<actor>` (id `network-center`) | `network_device_current`, `network_interface_current`, `network_incidents`, `network_command_events` · không filter · `*` | Gom theo tòa và bảng tới phút 00 và 30, tab ẩn giữ một lượt bù | Đọc lại danh sách, tòa đang mở và các mục thay đổi. Khi nối lại, bù một lượt cho dữ liệu đang xem. Camera có lịch riêng cùng nhịp | trang Network Center ([realtimeSync.ts](../../src/lib/network-center/realtimeSync.ts)) |
| **Lưu trữ của tôi** `personal-box-<uid>` | Broadcast `changed` khi gửi, xoá hoặc đổi chia sẻ thành công | 150 ms, tối đa 800 ms | Đọc lại danh sách của tài khoản đang xem qua RPC, giữ kiểm tra 20 giây dự phòng | `/luu-tru` ([usePersonalBox.ts](../../src/hooks/usePersonalBox.ts)) |

Mỗi tab đăng nhập có 2 kênh (hub 19 binding, chuông) khi được xem hoặc mới ẩn dưới 10 phút (§4.1); `/chat-zalo` thêm 2 kênh (4 binding),
Network Center thêm 1 kênh (4 binding). Chi phí Realtime tính theo binding, không theo kênh — gộp kênh
không đáng làm; cái đáng gộp là **vòng đời kênh**, và nó đã gộp vào
[subscribeResilient](../../src/lib/realtime/subscribeResilient.ts) (§4).

Mọi kênh chỉ dùng event làm **tín hiệu** (bỏ payload) rồi invalidate cache React Query — dữ liệu luôn
refetch qua query/RPC đã kiểm quyền. Event không phải ranh giới phân quyền (§6).

Kênh Broadcast của Lưu trữ là kênh công khai theo mã tài khoản. Chỉ gửi tín hiệu trống, ai biết tên kênh có thể thấy thời điểm phát hoặc yêu cầu tải lại. Máy nhận bỏ qua payload. Kênh giữ nguyên tên sau khi nối lại để các thiết bị còn gặp nhau và sẵn sàng ngay khi join thành công.

---

## 2. Điều kiện phía database

Bảng phải nằm trong publication `supabase_realtime`. **Thiếu MỘT bảng thì CẢ KÊNH mất
postgres_changes**: Realtime tạo subscription của mọi binding trong kênh bằng MỘT transaction, bảng vắng
làm transaction rollback, nên mọi bảng khác của kênh (kể cả bảng đã publish) cũng không có event.
`subscribe()` vẫn trả SUBSCRIBED; dấu vết duy nhất là thông điệp `system`
`{status:'error', extension:'postgres_changes'}` (đo trên TEST 22/10/2026, RT-CLIENT-1). Hub là một kênh
19 binding ⇒ một bảng lệch là cả hub im. Từ 22/10 [subscribeResilient](../../src/lib/realtime/subscribeResilient.ts)
nghe `system`: lỗi ⇒ `console.warn` + kênh `interrupted` (dải cảnh báo hiện sau 10 s), `system` 'ok' sau đó ⇒
`connected` + bắt kịp. Vì vậy:

- **Luật phát hành: ADD bảng vào publication TRƯỚC client, DROP SAU client.** ADD áp trước khi promote
  client mới nghe bảng đó (client cũ không nghe nên an toàn). DROP là migration riêng, chỉ áp SAU khi
  promote client thôi nghe bảng **và** các tab/PWA cũ đã tải lại — client cũ còn nghe bảng đã DROP thì
  join lại kênh (đổi toà, mạng chập, F5) là mất toàn bộ realtime của kênh đó.
- `check-realtime-descriptors` (cần PAT) đối chiếu `REALTIME_SYNC_TABLES` với publication production;
- `check-realtime-surface` giữ toàn cảnh: ai nghe bảng nào, bảng publish mà không ai nghe, REPLICA
  IDENTITY từng bảng. Sinh lại bằng `node scripts/generate-realtime-surface.mjs` **sau khi** migration
  publication đã áp production.

Thay đổi 21/10/2026 ([20261021170902_realtime_publication_toi_uu.sql](../../supabase/migrations/20261021170902_realtime_publication_toi_uu.sql)):

- **Client mới thôi nghe** `network_worker_building_status` (heartbeat ghi ~6.300 lần/ngày, không màn/RPC
  nào đọc, mỗi nhịp làm tab NC gọi lại ~21 RPC), nhưng bảng **VẪN để trong publication** tới khi client mới
  được promote và tab NC cũ đã tải lại — migration 21/10 bỏ lệnh DROP (review RT-CLIENT-1). Gỡ khỏi
  publication là một migration riêng sau promote (known-gap `realtime-nhip-tim-nc-con-trong-publication`);
  tới lúc đó chi phí chỉ là ~6.300 lượt giải mã WAL/ngày.
- **Thêm** `meter_readings`, `meters`: có policy SELECT theo phạm vi toà cho người xem màn Chỉ số. Phải áp
  TRƯỚC khi promote client mới (hub mới nghe hai bảng này; áp sau thì cả hub im tới lúc áp).
- **Không thêm** `approval_requests` / `approval_request_steps`: chỉ có policy RESTRICTIVE, không có
  policy SELECT cho phép nào ⇒ Realtime (chỉ giao event cho dòng người nghe SELECT được) sẽ không giao
  cho ai. Hộp duyệt bù bằng poll 60 s + focus (§8).

---

## 3. Hub trung tâm

```mermaid
sequenceDiagram
    participant A as Client A (thao tác)
    participant DB as Supabase Realtime
    participant B as Client B (đang xem)
    A->>DB: UPDATE/INSERT/DELETE vài bảng nghiệp vụ (một giao dịch)
    Note over A: mutation.onSuccess<br/>invalidate key CỦA MÌNH (tức thì)
    DB-->>B: postgres_changes × N bảng (payload bị bỏ qua)
    Note over B: hubCollector gom CẢ CỤM: 800 ms, trần 2,4 s
    B->>B: invalidate mỗi gốc key MỘT lần + một lượt quyết toán
    Note over B: query ĐANG MỞ refetch tại chỗ<br/>(giữ data cũ, không nháy "Đang tải")
```

- **Gom theo cụm xuyên bảng** (RT-HUB-7, 21/10): trước đây mỗi bảng một timer, nên một giao dịch chạm
  3–5 bảng làm cùng một danh sách refetch 2–4 lần (lần sau huỷ lần trước bằng `cancelRefetch`, mà request
  cũ vẫn chạy trên server). Nay một timer cho cả cụm; hợp key rồi invalidate mỗi key một lần.
- **Trần chờ**: debounce trailing thuần bị đẩy lùi vô hạn khi bulk (sinh HĐ hàng loạt, import thu chi);
  `MAX_WAIT_MS = DEBOUNCE_MS × 3` tính từ event **đầu** cụm ([hubDebounce.ts](../../src/lib/realtime/hubDebounce.ts)).
- **Invalidate theo PREFIX mảng**: `["income-expenses"]` phủ `["income-expenses","stats",…]`, nhưng key có
  **phần tử đầu khác** (`["invoice"]` số ít, `["room-detail-invoices"]`…) phải liệt kê tường minh — đây là
  lớp lỗi đã gặp nhiều nhất. Chỉ query đang mounted refetch; thêm key gần như miễn phí.
- **Tab ẩn giữ cụm** (23/12/2026): hub ở tab không ai nhìn không invalidate gì; hiện lại thì nhả một lần. Lượt bắt
  kịp chạy trước đó thì bỏ luôn cụm đang giữ (§4.1).
- **Tiếng vọng** ([localWriteEcho.ts](../../src/lib/realtime/localWriteEcho.ts)): event tới ≤3 s sau
  `markLocalWrite` của chính máy cho đúng bảng đó ⇒ gộp key của bảng về một lời gọi (chỉ query active).
  Cờ tính theo bảng và nhân VÀ qua mọi event của bảng trong cụm.
- **Hub không tải trước màn đang đóng** (23/12/2026): dữ liệu của màn đó chỉ bị đánh dấu cũ, mở màn hiện bản trong
  cache rồi tải lại. Tải trước chỉ còn ở Trang chủ lúc rảnh (`usePrefetchHeavyPages`) và khi rê/chạm vào menu.
- Hub **không** lọc theo công ty (RT-HUB-12): refetch thừa cho người đa công ty, không phải rò rỉ — dữ liệu
  vẫn đi qua RLS. Đừng thêm filter org (§6, RT-DB-10). Ghim ở `realtimeTenantBoundary.test.ts`.
- Hub có trần độ dài (`realtimeOrchestratorThin.test.ts`): code mới đặt ở `src/lib/realtime/*`.

---

## 4. Rớt kết nối & bắt kịp

`postgres_changes` **không phát lại** event đã lỡ (slot tạm thời). realtime-js tự nối lại socket và join
lại kênh sau CHANNEL_ERROR/TIMED_OUT, nhưng mọi thay đổi trong lúc rớt — máy ngủ, PWA vào nền, Wi-Fi
chập chờn, Realtime khởi động lại — là mất. `refetchOnWindowFocus` tắt toàn cục; `refetchOnReconnect` chỉ
chạy khi trình duyệt phát `online` và chỉ với query đã stale, nên không đủ.

Hợp đồng [subscribeResilient](../../src/lib/realtime/subscribeResilient.ts) (mọi kênh dùng chung):

| Tình huống | Hành vi |
|---|---|
| SUBSCRIBED mà trước đó không có lỗi nào (join đầu suôn sẻ, SUBSCRIBED lặp) | không làm gì (dữ liệu vừa tải là mới) |
| SUBSCRIBED sau CHANNEL_ERROR / TIMED_OUT / CLOSED — **kể cả lỗi trước lần SUBSCRIBED đầu** | `onResync()` một lần (điều kiện là `needResync`, không phải "đã từng SUBSCRIBED" — RT-CLIENT-4) |
| Kênh vẫn sống: tab ẩn ≥ 60 s rồi hiện lại, hoặc window `online` lúc tab đang xem (sau lần SUBSCRIBED đầu) | `onResync()` |
| Tab đang xem, mạng rớt làm kênh rớt theo, rồi window `online` | nối lại socket ngay (thư viện để nhịp thử tới 10 s), đợi `system` 'ok' rồi `onResync()` một lần; quá 4 s (tối đa 8 s nếu `online` lặp lại) thì tải bằng HTTP trước; hết giờ mà máy vẫn mất mạng thì đợi `online` kế tiếp; hai lượt vẫn cách nhau ≥ 10 s (§4.1) |
| Nối lại, có mạng lại lúc tab **ẩn** | chỉ ghi nhớ; hiện lại mới `onResync()` một lần, kể cả ẩn chưa đủ 60 s (§4.1) |
| Tab hiện lại mà kênh **chưa sẵn sàng** (rớt lúc ẩn, hoặc vừa nghỉ xong) | đợi `system` 'ok' rồi `onResync()` một lần; quá 4 s thì tải bằng HTTP trước, kênh sẵn sàng sau đó bù thêm một lượt |
| Nhiều nguồn bắn cùng lúc | giãn cách 10 s/kênh chống dồn; lượt bắt kịp **sau gián đoạn** bị giãn cách chặn thì **hoãn** tới `lastResyncAt + 10 s` (một timer trailing, huỷ khi dọn hoặc khi đã có lượt khác chạy) — không vứt (RT-CLIENT-3) |
| `system` báo lỗi postgres_changes (kênh SUBSCRIBED mà không có event — §2) | `console.warn` + `interrupted`; join lại trong lúc lỗi vẫn giữ `interrupted` mốc cũ; `system` 'ok' ⇒ `connected` + `onResync()` (RT-CLIENT-1) |
| CLOSED ngoài ý muốn (server `phx_close`, binding lệch) | dựng lại kênh, backoff 1→2→5→10→30 s, topic thêm hậu tố `:r<n>` (bắt buộc: `channel()` trả lại kênh cũ trùng topic đang leave ⇒ subscribe no-op, kênh chết im). Backoff chỉ về đầu sau khi giữ SUBSCRIBED liền **30 s**; trong vòng dựng lại store giữ `interrupted` với mốc lần rớt đầu (không báo `connecting`) — RT-CLIENT-5 |
| Nút "Tải lại dữ liệu" (`requestResyncAll`) | `onResync()` mọi kênh ngay, bỏ giãn cách |
| Teardown chủ động | không cảnh báo, không dựng lại, rời store sức khoẻ, huỷ mọi timer |

Vì sao vẫn cần trailing: ca hai lần rớt cách nhau < 10 s là SUBSCRIBED↔SUBSCRIBED, đợi kênh không chữa được. Vì
sao đợi có hạn (4 s, `online` lặp lại thì tối đa 8 s): WebSocket bị chặn mà HTTP vẫn chạy thì vẫn phải làm tươi được bằng HTTP. Bản cũ tải ngay lúc
hiện hoặc lúc có mạng rồi tải lần nữa khi kênh nối xong; từ 23/12/2026 cả hai ca đợi kênh trước.

`onResync` chỉ làm tươi query **active** (`refetchType: 'active'`); query nền bị đánh dấu cũ, tải lại lúc
mở. Kênh nào có bộ gom thì `onResync` hủy việc chờ (lượt bắt kịp đã phủ).

Chưa làm (ghi để người sau khỏi đoán): `realtime: { worker: true }` / `onHeartbeat` trong
`createClient` (CRITIC-3) — file client là file sinh tự động, cần quyết định riêng; iOS PWA treo hẳn JS ở
nền nên vẫn cần nhánh visibilitychange.

### 4.1. Tab không ai nhìn thì nghỉ (23/12/2026)

Đo production 22/12/2026: Realtime giữ 12 kết nối database chừng nào còn **một** tab nối, và mỗi lần có mạng
lại thì mọi tab của một người cùng tải. [tabNghi.ts](../../src/lib/realtime/tabNghi.ts) điều phối cả tab bằng
**một** listener `visibilitychange`:

1. **Ẩn**: event (hub, chuông, Zalo, Network Center), lượt bắt kịp và lượt `online`/`focus` của React Query
   ([queryCacheTheoTab.ts](../../src/lib/realtime/queryCacheTheoTab.ts)) chỉ được ghi nhớ qua `khiDuocXem`.
   Hiện lại thì mỗi việc chạy một lần.
2. **Ẩn đủ 10 phút** (`AN_QUA_LAU_MS`): đóng socket, rời mọi kênh, rời store sức khoẻ (nên không có dải cảnh báo).
   Đăng xuất hay đổi tài khoản lúc này vẫn dọn như thường; kênh của tài khoản mới đợi tab hiện mới nối.
3. **Hiện lại**: đợi socket cũ đóng hẳn, lấy token mới (`realtime.setAuth()`), mở kênh có hậu tố `:r<n>`, đợi
   `system` 'ok' rồi bắt kịp một lượt. Trong lúc đợi (tối đa 4 s) màn vẫn hiện số cũ. iPhone treo JS ở nền nên
   hẹn giờ không chạy; khi đó ngắt và nối lại ngay lúc hiện.

Đo TEST 23/12/2026: kênh sẵn sàng sau 0,5–0,7 s kể từ lúc hiện, khi Realtime đang có client khác. Chưa đo được lần
nối đầu tiên sau khi mọi client đã rời. Production 01:40 cùng ngày không còn client nào thì Realtime giữ 0 kết nối
database; client khác tab web (ví dụ worker Zalo) còn nối thì các kết nối đó vẫn mở.

Thứ tự lúc hiện lại là bắt buộc: lượt làm tươi của kênh huỷ request đang chạy rồi gọi lại, còn lượt focus/online
của React Query nhập vào request đang chạy. Kênh phải chạy **trước**, nếu không mỗi query tải hai lần.

**Có mạng lại ở tab đang xem** đi cùng đường đợi đó, vì một lần rớt từng làm mỗi danh sách tải ba lần: lượt `online`
của React Query, lượt bắt kịp huỷ rồi gọi lại, và lượt sau khi kênh nối xong. React Query gắn listener
`online` trước nên chạy trước (Chrome không ưu tiên listener capture ở `window`), vì vậy `QueryCacheTheoTab` lùi lượt
của nó một nhịp để kênh đi trước. Màn mở lúc mất mạng (query chưa có dữ liệu) không
đợi: có mạng là tải ngay, đổi lại màn đó có thể tải thêm một lượt khi kênh nối xong. Query `staleTime: 0` cũng có thể
tải hai lượt khi các kênh nối xong lệch nhau.

Ngắt kênh chuông ở tab ẩn không làm mất thông báo hệ thống: thông báo ra màn hình khoá đi bằng Web Push + service
worker ([sw.js](../../public/sw.js)), không qua kênh này; tin đẩy tới cũng làm mới chuông ngay cả ở tab ẩn
([serviceWorkerBridge.tsx](../../src/lib/push/serviceWorkerBridge.tsx)). Phần dừng lại là số đỏ trên biểu tượng app ở máy chưa
bật thông báo đẩy; số đó cập nhật khi mở app.

Không áp dụng cho tab đang hiện trên màn hình mà không có người ngồi: trình duyệt vẫn báo tab đó là đang xem.

---

## 5. Chỉ báo kết nối

[channelHealth.ts](../../src/lib/realtime/channelHealth.ts) là MỘT store cho mọi kênh: các kênh đi chung
một WebSocket nên thường rớt cùng lúc, người dùng cần một tín hiệu chứ không phải bốn dòng console.
Trạng thái tổng hợp: có một kênh `interrupted` là cả cụm `interrupted`, mốc là kênh rớt sớm nhất.

[RealtimeSyncBanner](../../src/components/layout/RealtimeSyncBanner.tsx) (gói C mount ở MainLayout): hiện
"Mất kết nối cập nhật tự động — đang nối lại…" khi gián đoạn **≥ 10 s** (chập 2 giây là chuyện thường),
tự ẩn khi nối lại; nút "Tải lại dữ liệu" gọi `requestResyncAll()` — không hứa "đã cập nhật", kết quả hiện
ở từng màn.

Dải **nổi** (`fixed`, z-[60], không chiếm luồng — RT-CLIENT-8): mobile nằm ngay dưới header 4rem, desktop sát
mép trên, cộng `safe-area-inset-top`; lớp bọc không bắt con trỏ. Nằm trong luồng thì nó đẩy khối fullBleed cao
cố định (Chat Zalo, chi tiết HĐ) khỏi đáy viewport ~40 px — ô soạn Zalo khuất đúng lúc mạng có sự cố.

---

## 6. Giới hạn của postgres_changes (đo 21/10/2026)

- **Không phát lại (RT-DB-3)** — §4.
- **RLS xét dòng HIỆN TẠI (RT-DB-4, RT-HUB-M1)**: UPDATE làm dòng vô hình với người nghe thì người đó không
  nhận event. Ví dụ: 4 policy SELECT của `income_expenses` (fund_member, profit_manager, salary_staff,
  shareholder) có `deleted_at IS NULL` ⇒ thủ quỹ/cổ đông chỉ thấy phiếu qua các đường đó **không** nhận
  event xoá mềm; phiếu nằm lại trên màn tới lần bắt kịp/refetch kế. Cùng lớp: bảng không có policy SELECT
  cho phép (approval_*) thì publish cũng vô ích. **Không** nới policy để realtime nhận được event.
- **DELETE bỏ qua RLS (RT-DB-5)**: event DELETE tới mọi người nghe đọc được bảng (kể cả công ty khác) kèm khoá
  chính dòng bị xoá. Lộ siêu dữ liệu (bảng nào xoá dòng nào lúc nào), không lộ nội dung. Chặn hẳn cần kênh private
  (Broadcast, RT-DB-1) — chưa làm. Khách chưa đăng nhập không nhận mã dòng nữa: từ migration `20261222113210` anon
  không có SELECT trên bảng nào đang publish, và `realtime.apply_rls` trả `old_record` null khi vai nghe thiếu SELECT
  (đo TEST 22/12/2026). Bảng mới đưa vào publication phải `REVOKE SELECT … FROM anon` trong cùng migration, vì
  Supabase mặc định cấp quyền cho anon trên bảng mới; gate `check-realtime-surface` báo đỏ nếu quên.
- **Filter + DELETE không bao giờ khớp (RT-DB-10)**: REPLICA IDENTITY DEFAULT ⇒ `old_record` của DELETE chỉ
  có khoá chính, filter `organization_id=eq…` / `conversation_id=eq…` trượt. Zalo (59 hard delete trên
  `zalo_messages`) chỉ thấy tin bị xoá ở lần tải kế; **thêm filter org cho hub sẽ làm rơi mọi hard delete
  nghiệp vụ**. Muốn nhận DELETE qua filter phải đặt REPLICA IDENTITY FULL cho bảng đó (cân WAL).
- **Payload đầy đủ dù client bỏ (RT-DB-M1)**: chưa dùng tuỳ chọn `select` cột; ở quy mô hiện tại tải nhỏ.

---

## 7. Chi phí poll WAL (RT-DB-1)

`realtime.list_changes` là câu lệnh đơn tốn DB nhất (15,8% tổng thời gian SQL, ~4 ms và ~3,7 nghìn buffer
**mỗi lượt poll kể cả khi không có thay đổi**; ≈1,9% một core tính trung bình 24 h). Đây là phí cố định
theo nhịp poll, không theo số bảng hay subscriber — bỏ bớt bảng khỏi publication không cắt được nó. Cách bền
là chuyển listener chỉ cần tín hiệu sang Broadcast phân quyền theo topic công ty/user (kênh private, policy
trên `realtime.messages` so chuỗi topic) — ngoài phạm vi đợt 21/10.

---

## 8. Poll còn lại và lý do

| Query | Nhịp | Vì sao còn poll |
|---|---|---|
| `["contract-meter-followups"]` | 60 s | hàng chờ theo HĐ đọc qua app_private — `meter_readings` (hub từ 21/10) chỉ phủ một phần nguồn |
| `["my-available-rooms"]`, phòng trống công khai | 5 s khi trang hiện | trang công khai/sale, có chủ ý |
| `["room-reservations", …HOLD]` và `["room-sale-locks"]` ở Bảng chính | 10 s, **chỉ khi tab hiện** | giữ chỗ chưa thu tiền và khoá phòng không chạm `rooms`, hai bảng của chúng cũng không publish; danh sách khoá đổi mới tải lại kho phòng; mọi thay đổi khác của Bảng chính đi qua hub |
| `["network-center","bang-chinh"]` (ô «Toà mất mạng») | 120 s, **chỉ khi tab hiện** | một lệnh đọc cả đội xe, không mở kênh riêng; mất mạng không phát tín hiệu tới trang này |
| `["materials", …]` ở ô «Vật tư sắp hết» | 5 phút, **chỉ khi tab hiện** | kho vật tư không publish; trang Kho vật tư không poll |
| `["manager-salary", …]` ở ô «Lương chưa trả» | 15 phút, **chỉ khi tab hiện** | chốt lương ở máy khác không phát tín hiệu; phiếu lương đổi thì hub đã phủ |
| `dashboard-summary` | 5 phút | đọc leads/issues/deposits — bảng không publish |
| `["cash-handovers"]`, Zalo accounts | 5 phút (từ 60 s) | hub/kênh Zalo đã phủ + bắt kịp; poll chỉ là lưới an toàn |
| `["jobs","day"]` của hôm nay, `["contracts","move-out-due"]` | 5 phút (từ 60 s, 23/12) | hub đã phủ + bắt kịp; hàng chờ trả phòng còn đổi khi sang ngày mới |
| `["v5-my-missions"]` (tuyến đi) | 5 phút (từ 30 s, 23/12) + focus | điểm xếp tuyến tính từ nhiều bảng không publish |
| `["staff-day","team"]` | 120 s (từ 30 s, 23/12) + focus | điểm danh, hành trình không publish |
| Zalo worker status | 60 s | nhịp tim worker, không có realtime |
| Network Center hạm đội + toà đang chọn | 60 s, **chỉ khi tab hiện** | nhãn độ tươi ("x giây trước", tuổi backup) tính lúc map trong queryFn; bỏ nghe nhịp tim thì nhãn đứng yên tới ~30 phút (RT-CLIENT-6) |

Báo cáo nặng: `financial-analysis`, `settlement-report`, `monthly-building-profit` đã nằm trong descriptor
`income_expenses`; từ 21/10 thêm `["reports"]` vào `invoices`/`income_expenses`/`contracts` (RT-HUB-11).
Chỉ query đang mở refetch và tối đa một lần mỗi cụm (2,4 s), nên một đợt bulk khi trang báo cáo đang mở
tốn vài lượt chứ không theo từng dòng.

---

## 9. Bản đồ bảng → key (tóm tắt — nguồn: `src/hooks/realtime/*.ts`)

| Miền | File | Ghi chú dễ sai |
|---|---|---|
| Tiền: `invoices`, `income_expenses`, `income_expense_items`, `income_expense_supplements`, `payments`, `accounts`, `cash_handovers`, `reservation_deposit_settlements`, `building_fee_accounts`, `building_utility_accounts` | [finance.ts](../../src/hooks/realtime/finance.ts) | màn chi tiết đọc phiếu bằng key riêng: `contract-pending-forfeit`, `contract-termination-info`, `invoice-vouchers`, `cashbook-closing-blockers`, `thu-chi-nut`, `ie-related-invoice`, `room-detail-invoices`, `payments-summary` (RT-HUB-5) |
| Hợp đồng: `contracts`, `contract_terminations`, `contract_transfers` | [contracts.ts](../../src/hooks/realtime/contracts.ts) | `deposit-dashboard` gắn ở `contracts` vì queryFn đọc contracts + terminations; `rooms-with-contracts`, `room-*`, `building-detail-contracts`, `customer-contracts` (RT-HUB-3) |
| Vận hành: `rooms`, `buildings`, `jobs`, `customers`, `meter_readings`, `meters` | [operations.ts](../../src/hooks/realtime/operations.ts) | `rooms` phải mang đủ key của Danh mục căn hộ và Sơ đồ toà — trước 21/10 Sơ đồ toà kẹt cả trên máy tự sửa |
| Quyết toán/facts | [index.ts](../../src/hooks/realtime/index.ts) | luật cắt ngang miền |

> **Bài học `deposit-dashboard`**: gắn key theo **BẢNG mà queryFn thực đọc**, không theo tên tính năng.

---

## 10. Hai lớp làm mới — mutation vs hub

| Lớp | Ai hưởng | Khi nào |
|---|---|---|
| `setQueryData` từ kết quả mutation | **client thao tác** | ngay lập tức, không chạm mạng |
| `mutation.onSuccess` invalidate | **client thao tác** | tức thì, nhưng vẫn một vòng refetch |
| hub invalidate | **mọi client** (kể cả thao tác, trễ 0,8–2,4 s) | qua postgres_changes |

Mutation lo tức thì cho client hiện tại; hub lo cross-client. Mẫu `setQueryData` đang chạy:
`useSeedCustomerIntoPickerCache` (key lấy từ factory dùng chung, chèn idempotent theo id).

---

## 11. ✅ Luật bảo trì

1. **Kênh mới PHẢI dùng `subscribeResilient`**, không `channel.subscribe()` trần: id duy nhất trong store
   sức khoẻ, `onResync` làm tươi đúng key kênh đó phủ (chỉ query active). Subscribe trần là mất đồng bộ im
   lặng sau lần rớt đầu tiên.
2. Topic kèm user/org (`…-<uid>`, `…-<org>`); một topic chỉ một consumer — realtime-js ném lỗi khi `.on()`
   trên kênh đã join, nên consumer thứ hai của topic tĩnh sẽ hỏng (hub có ref-count riêng).
3. Màn mới đọc bảng realtime bằng key có **phần tử đầu mới** ⇒ thêm vào descriptor của bảng queryFn
   **thực đọc**; chạy `check-realtime-query-keys` + `check-realtime-key-ownership`.
4. Cần live một bảng chưa publish ⇒ kiểm `pg_policies` có policy SELECT cho phép người cần thấy **trước**
   (không có thì poll + focus), viết migration idempotent, thêm vào `REALTIME_SYNC_TABLES` + descriptor, áp
   migration **trước khi promote client** rồi mới coi `check-realtime-descriptors` đạt và sinh lại surface.
   Bỏ một bảng thì ngược lại: client thôi nghe lên production trước, DROP khỏi publication là migration
   riêng áp sau (§2 — thiếu một bảng là cả kênh im).
5. Bảng hard delete + cần filter ⇒ cân REPLICA IDENTITY FULL, hoặc chấp nhận DELETE chỉ tới qua bắt kịp.
6. Bộ gom cho kênh ngoài hub: [burstScheduler.ts](../../src/lib/realtime/burstScheduler.ts) (debounce + trần,
   tab ẩn giữ cờ, dọn thì nhả việc tồn). Việc nào tải dữ liệu do event thì đi qua `khiDuocXem`; đừng thêm
   listener `visibilitychange` riêng cho realtime (thứ tự ở §4.1).
7. Test cross-client kiểm cả tín hiệu invalidate lẫn kết quả refetch đã qua authorization; không dùng việc
   nhận/không nhận event làm bằng chứng phân quyền.

---

## 12. Cách kiểm thử realtime

1. Mở màn cần kiểm ở **tab/thiết bị A**; ở **tab/thiết bị B** tạo/sửa/xoá dòng liên quan ⇒ trong ~1–3 s màn A
   tự làm mới, không nháy "Đang tải", console sạch.
2. **Bắt kịp**: ngắt mạng A (DevTools offline) ~30 s, sửa ở B, bật lại ⇒ A tự cập nhật sau khi kênh nối lại, mỗi
   danh sách một lệnh;
   gián đoạn ≥10 s thì dải "Mất kết nối cập nhật tự động" hiện rồi tự ẩn.
3. **Tab nền**: ẩn tab bất kỳ, phát sự kiện ở B ⇒ A không refetch cho tới khi hiện lại (một lượt). Chrome hãm
   timer của tab ẩn về mỗi phút một nhịp, nên đếm lệnh ở tab ẩn phải chờ hơn 60 s mới kết luận được.
4. **Nghỉ**: ẩn tab quá 10 phút ⇒ WebSocket đóng; hiện lại ⇒ nối, tải một lượt, không hiện dải cảnh báo.
5. Unit test: `useRealtimeDataSync.test.ts` (cụm, tiếng vọng, bắt kịp), `realtimeSubscribeResilient.test.ts`,
   `realtimeTabNghi.test.ts` (tab ẩn, nghỉ 10 phút, đăng xuất lúc nghỉ, có mạng lại lúc đang xem),
   `realtimeTabNghiThuVien.test.ts` (nghỉ rồi hiện lại, rớt mạng rồi nối lại, với supabase-js thật),
   `realtimeBurstScheduler.test.ts`, `useZaloRealtime.test.tsx`, `networkCenterRealtimeSync.test.ts`,
   `RealtimeSyncBanner.feedback.test.tsx`.
