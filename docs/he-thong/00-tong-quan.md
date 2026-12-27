# Tổng quan hệ thống ptcrm

> **Reviewed:** 2026-07-20

ptcrm là ứng dụng React/Vite quản lý vòng đời cho thuê BĐS, dùng Supabase Postgres/Auth/Realtime/Edge Functions. Cloudflare Workers phục vụ web/API. **Ảnh và tệp đính kèm nằm ở Cloudflare R2**, định tuyến qua [r2Config.ts](../../src/lib/storage/r2Config.ts) — Supabase Storage không còn là nơi lưu chính. Network Center chạy worker quản trị router trên hạ tầng riêng. OpenClaw Zalo đã ngừng từ 30/08/2026.

## Kiến trúc

```mermaid
flowchart LR
  UI["React — src/app/routes"] --> H["Hooks + domain adapters"]
  H --> RPC["Supabase query/RPC"]
  RPC --> AUTH["RLS + authorize_v2 + approval"]
  AUTH --> DB["Postgres + audit"]
  UI --> HS["Kết nối Hermes · /settings/hermes"]
  ZALO["Người dùng nhắn bot trên Zalo"] --> HERMES["Hermes"]
  HERMES --> BROKER["Hermes broker"] --> RPC
  UI --> R2["Cloudflare R2 — ảnh, đính kèm"]
  DB <--> NC["Network Center worker<br/>MikroTik/RouterOS"]
  EF["Supabase Edge Functions"] --> DB
  NC --> EF
```

Ranh giới quan trọng nhất: **backend quyết định quyền và trạng thái
tiền; frontend gate chỉ hỗ trợ UX.** Một màn hình ẩn nút không phải là một quyền bị chặn.

Network Center **không** gọi thẳng Postgres từ hạ tầng riêng của nó — nó đi qua
Edge Functions, nơi có xác thực workload và ranh giới tổ chức. Đó là lý do mũi tên đi qua `EF`
chứ không nối thẳng vào `DB`.

## Bản đồ domain

| # | Domain | Route/điểm vào tiêu biểu |
|---:|---|---|
| 01 | Tổ chức, nhân sự, RBAC/RLS | `/settings/staff`, `/admin/users` |
| 02 | Khu vực, tòa, tầng, phòng, dịch vụ | `/buildings`, `/apartments` |
| 03–05 | Lead/khách, cọc, hợp đồng | `/customers`, `/deposits`, `/contracts` |
| 06–08 | Chỉ số, hóa đơn/thanh toán, thu chi/sổ quỹ | `/meter-readings`, `/invoices`, `/thu-tien`, `/income-expense` |
| 09–11 | Kho, tài sản, công việc/sự cố | `/materials`, `/assets`, `/tasks` |
| 12–14 | Lợi nhuận, báo cáo/thông báo, cài đặt | `/reports/**`, `/notifications`, `/settings/**` |
| 15–18 | Sale/public, thanh lý, lương, Zalo | public room/invoice routes, `/finance/salary`, `/chat-zalo` |
| 19 | SOP tiền và sổ quỹ | quy trình kiểm soát |
| 20 | Mức cảnh báo khoản chi, phần duyệt còn lại | `/income-expense` thẻ **Chưa chi** (màn `/approvals` đã bỏ 25/11/2026, tự chuyển về đây) |
| 21 | Trợ lý Hermes | **Kết nối Hermes** · `/settings/hermes`; nhắn bot trên Zalo |
| [22](22-network-center.md) | Trung tâm mạng — fleet router MikroTik/RouterOS nhiều toà | `/network-center` |
| [24](24-platform-delivery.md) | Phát hành nền tảng — deploy, cron, môi trường | không có route |

> Số 23 (OpenClaw Zalo) đã rút khỏi bảng: hệ con này bị xóa toàn bộ 30/08/2026 —
> code, schema (79 bảng/249 hàm) và tài liệu. Bài học cũ vẫn giữ: hệ con thêm sau
> thường bị bỏ quên khỏi các bản đồ tổng quan — khi thêm/xoá domain phải cập nhật
> README, bảng này và [99](99-quy-trinh-tong.md).

## Trạng thái platform

- Authorization organization-model đang production; 15/15 canonical writer flags ON.
- Thu chi theo **một đường** (25/12/2026, công tắc `thu_chi.mot_duong.v1`): phiếu chi chỉ còn Chưa chi / Đã chi, người giữ sổ bấm Chi một lần kèm ảnh, vượt mức chỉ cảnh báo. Riêng tiền chia lợi nhuận còn đòi quyền chủ. Xem [08](08-thu-chi-so-quy.md) §4.2 và [20](20-phe-duyet-tai-chinh.md). Bộ máy yêu cầu duyệt phía máy chủ vẫn chạy ngầm, không có màn web riêng.
- Hub báo cáo tài chính hiện có 7 báo cáo. Các route debt cũ chuyển về `/thu-tien`.
- Profit Close V2 chốt lợi nhuận server-side bằng preview/source hash/revision; snapshot cũ được đánh dấu stale thay vì âm thầm ghi đè.
- Hermes thực hiện thao tác theo quyền CRM của người dùng và phạm vi kết nối. Xem [hợp đồng của connector](../../infra/hermes-broker/CONNECTOR.md).
- Zalo chat dùng worker `zca-js`; web gửi text/reply, còn media hiện là chiều nhận/render. Xem [18](18-zalo-chat.md) và [runbook Zalo](../zalo/README.md).

## Nguồn sự thật

- Route: [src/app/routes/index.tsx](../../src/app/routes/index.tsx) — **không còn ở `App.tsx`**. Cây
  route đã tách thành 11 file theo capability; `App.tsx` nay chỉ còn 71 dòng vỏ. Gate
  `scripts/check-route-guards.mjs` quét cả thư mục đó, nên mọi route vẫn phải nằm dưới một guard đã
  biết hoặc được khai **tường minh** là công khai.
- Provider: [src/app/providers/AppProviders.tsx](../../src/app/providers/AppProviders.tsx)
- Generated schema: [types.ts](../../src/integrations/supabase/types.ts)
- Migration: [supabase/migrations](../../supabase/migrations/)
- Quyền: [permissionPages.ts](../../src/lib/permissionPages.ts)
