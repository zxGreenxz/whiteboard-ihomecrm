# Thu chi & Sổ quỹ (Income/Expenses · Accounts/Cashbooks)

> **Reviewed:** 2026-12-25 (phần Chi, Hoàn tác, Huỷ, Sửa viết lại theo «Một đường thu chi», §4.2; các phần khác reviewed 2026-09-02). Thanh toán hoá đơn dùng writer atomic; approval canonical đã go-live, nhưng các flow batch/legacy khác trong domain vẫn phải đọc theo cảnh báo riêng.

> **Phạm vi file này:** phiếu thu/chi (`income_expenses`), sổ quỹ (`accounts`), chi–posting–số dư
> ở tầng dữ liệu. **KHÔNG nói về:** vòng đời hoá đơn — `07-hoa-don-thanh-toan.md`; SOP con người cầm
> tiền — `19-sop-tien-va-so-quy.md`; mức cảnh báo và phần duyệt còn lại — `20-phe-duyet-tai-chinh.md`. Audit mới nhất:
> `docs/audits/AUDIT-THANH-TOAN-2026-08-31.md` (13/13 đã vá 01/09 — trong đó `pay_draft_fee_voucher`
> thêm gate org trước UPDATE và `update_period_fee` thêm CAS, migration live prod).

> Domain trung tâm dòng tiền. Mọi tiền vào/ra hệ thống — thu HĐ, thanh toán hoá đơn,
> chi phí vận hành, hoàn/thối cọc, hoa hồng, chia lợi nhuận cổ đông — đều đáp xuống
> đây dưới dạng **phiếu thu/chi** (`income_expenses`) gắn vào một **sổ quỹ** (`accounts`).
> Số dư sổ quỹ (`accounts_with_balance.current_amount`) và mọi báo cáo lợi nhuận/dòng
> tiền đọc từ chính bảng này.

---

## 1. Tổng quan & vai trò nghiệp vụ

Hệ thống thu chi gồm 3 lớp dữ liệu:

1. **Phiếu thu/chi (`income_expenses`)** — chứng từ gốc. Mỗi phiếu có 1 `type` (`INCOME`/`EXPENSE`), gắn 1 toà nhà (`building_id` NOT NULL), tuỳ chọn gắn phòng/khách/HĐ/hoá đơn, và 1 **sổ quỹ** (`account_id`). `total_amount` **được tính tự động** = `SUM(items.amount)` qua trigger (không nhập tay).
2. **Hạng mục phiếu (`income_expense_items`)** — chi tiết từng dòng (loại × số lượng × đơn giá), có **kỳ áp dụng** `start_date`/`end_date`. Đây là nơi cấu hình hạch toán: **phần tiền** của item thuộc **loại cọc** (`income_expense_types.is_deposit = TRUE`) tự bị loại khỏi báo cáo Lợi nhuận (item-level qua `kqkd_amount` — phiếu TRỘN doanh thu + cọc chỉ tính phần không-cọc, §4.5).
3. **Sổ quỹ (`accounts`)** — ví/cashbook tiền mặt/ngân hàng/ví điện tử. Số dư = `initial_amount` + Σ thu APPROVED − Σ chi APPROVED + Σ thối + Σ làm tròn (view `accounts_with_balance`).

Các khái niệm phụ:

- **Phiếu tổng (batch)**: gộp N phiếu lẻ (mỗi hạng mục → 1 phiếu con) cho cùng 1 đợt thu/chi nhiều toà — `income_expense_batches` + junction `income_expense_batch_items`.
- **Phiếu lặp định kỳ (`repeat_*`)**: phiếu gốc tự đẻ phiếu con theo chu kỳ WEEK/MONTH/QUARTER/YEAR; có job pg_cron sinh hằng ngày.
- **Loại thu chi (`income_expense_types`)**: danh mục hạng mục, **per-user về dữ liệu** (mỗi owner có bộ riêng) nhưng **RLS đã mở cho mọi user authenticated** — xem §2.3. Có cờ `is_deposit`, nhóm `category`, cờ **`is_restricted`** (hạng mục HẠN CHẾ — ẩn thật bằng RLS RESTRICTIVE, §4.15) và cờ **`hide_in_report`** (hạng mục "đặc biệt" — cho phép ẩn dòng khỏi báo cáo Phân bổ LN, §4.16).
- **Mẫu in (`income_expense_templates`)** + **trang in A5** (`/income-expense/print/:id`).
- **Quyền "Mọi toà nhà"** (`income_expenses.all_buildings` trong JSONB permissions): cấp cho staff (vd kế toán) ghi thu chi cho MỌI toà của owner, gói gọn trong form thu chi — xem §4.13.
- **Tạo phiếu nhanh**: dialog nhập 1 dòng `(phòng) (tòa) (hạng mục) (ghi chú) (số tiền)` — xem §5.1.
- **Trang Thu tiền mặt mobile** (`/thu-tien`): lưới phòng theo toà + kỳ hoá đơn, thu đủ/thu một phần → tạo phiếu thu mirror vào domain này — xem §5.10.
- **Tiền thối** (`change_amount`/`change_account_id`) và **làm tròn tiền thiếu** (`rounding_amount`/`rounding_account_id`): ledger ghi nhận, **đã NET trong phiếu Thu**, không trừ thật khỏi số dư.
- **Gạch nợ tự động (`auto_debt_config`)**: cấu hình nhận diện chuyển khoản ngân hàng để tự gạch nợ (theo `bank_account` + `matching_rules`).
- **Sổ chia sẻ (`account_shared_users`)**: cho user khác thấy/ghi phiếu trên sổ không thuộc phạm vi RBAC toà nhà của họ.
- **Bàn giao tiền mặt (`cash_handovers` + `cash_handover_items`)**: quản lý/staff thu tiền hộ rồi bàn giao lại (cho chủ hoặc trong đội), xác nhận 2 phía; khi người nhận xác nhận, hệ thống sinh cặp phiếu chuyển nội bộ **1 phiếu CHI + 1 phiếu THU tổng** ngoài KQKD — xem §4.17 và HandoverSheet §5.10.
- **Đối soát / chốt số sổ (`cashbook_reconciliations`)** + 2 trang báo cáo `/reports/finance/ban-giao` (Bàn giao & đối soát) và `/reports/finance/thu-ban-giao` (Chu kỳ Thu → Bàn giao) — xem §5.11–§5.12.
- **Nhật ký thao tác phiếu (`income_expense_audit_log`)** + **khôi phục phiếu đã huỷ** (chỉ super admin, RPC `restore_income_expense`) — xem §4.18.
- **Một đường thu chi (25/12/2026)**: phiếu chi chỉ còn **Chưa chi** và **Đã chi**; mỗi thao tác tiền (Chi, Hoàn tác, Huỷ, Sửa) có đúng một hàm xử lý, trang Thu chi là trang gốc, trang khác chỉ là lối bấm nhanh gọi cùng hàm — xem §4.2.

**Bất biến cốt lõi:**

- `total_amount` không bao giờ nhập tay — luôn = `SUM(items.amount)`; `items.amount` luôn = `quantity × unit_price` (đều do trigger).
- **Số dư sổ quỹ** chỉ tính phiếu `approval_status = 'APPROVED'` và `deleted_at IS NULL`: phiếu Chưa chi chưa chạm sổ, sổ trừ ở **ngày Chi**.
- **Lợi nhuận** tính theo **tháng phát sinh**: từ kỳ 12/2026 phiếu CHI Chưa chi trừ ngay vào lợi nhuận của tháng nó phát sinh (trừ phiếu cần rà, §4.2.7); kỳ trước 12/2026 và mọi phiếu THU vẫn chỉ tính khi `APPROVED`. Phiếu `CANCELLED` không tính ở đâu.
- Báo cáo Lợi nhuận/Phân bổ LN cộng **`kqkd_amount`** (phần tiền của phiếu được tính KQKD — **item-level**, do trigger tính, §4.5); `counts_in_business_result` vẫn tồn tại như cờ nhị phân cho filter/badge.
- `change_amount`/`rounding_amount` **không** trừ khỏi sổ tiền thật — chỉ cộng vào số dư của sổ ledger riêng (X Thối / Làm tròn).
- Phiếu nằm trong kỳ đã khoá sổ (`accounts.lock_date`) không được lập/sửa/xoá. Phiếu CHI so theo **ngày ghi sổ**, không theo ngày phiếu (§4.3).

---

## 2. Cấu trúc dữ liệu

### 2.1 `income_expenses` — phiếu thu/chi (chứng từ gốc, ~48 cột)

Mục đích: chứng từ tiền vào/ra. Cột chủ chốt:

- **Phân loại & nhận diện**: `type` (`INCOME`/`EXPENSE`, text — KHÔNG phải enum), `code` (auto `PT{YYMM}{seq}` cho thu / `PC{YYMM}{seq}` cho chi, sinh per-user-per-month-per-type — **`YYMM` lấy theo THÁNG TẠO phiếu** `TO_CHAR(CURRENT_DATE,'YYMM')`, KHÔNG theo `voucher_date`: phiếu backdate tháng trước vẫn mang mã tháng hiện tại), `name`, `voucher_date` (ngày phát sinh — mọi báo cáo & số dư lấy theo cột này), `notes`.
- **Số tiền**: `total_amount` (auto = Σ items), `payer_name` (người nộp/nhận), `receive_bank_name`/`receive_bank_account` (TK nhận tiền in trên phiếu — KHÔNG phải FK sổ quỹ).
- **Sổ quỹ & gắn kết**: `account_id` → `accounts`, `building_id` (NOT NULL) → `buildings`, `room_id` → `rooms`, `tenant_id` → `tenants` (lưu ý: là bảng `tenants` legacy, KHÁC `customers`), `contract_id` → `contracts`, `invoice_id` → `invoices`, `payment_id` → `payments` (phiếu thu mirror từ thanh toán hoá đơn).
- **Trạng thái**: `approval_status` (text, mặc định `'APPROVED'`; giá trị khác: `UNAPPROVED` = chưa vào sổ, `CANCELLED` = huỷ), `approved_by`/`approved_at`, `posting_status` (`UNPOSTED`/`POSTED`/`REVERSED`/`NOT_APPLICABLE`), `posting_mode` (`CASHBOOK`/`NON_CASH`), `active_posting_id_v2`, `deleted_at` (soft delete), `creator_name`. Chữ hiện trên màn suy từ các cột này, bảng ở §4.2.2.
- **Hạch toán KQKD**: `business_result_accounting` (NULLABLE — `NULL` = tự động theo hạng mục cọc, `TRUE`/`FALSE` = override tay), `counts_in_business_result` (BOOLEAN NOT NULL — cờ nhị phân do trigger tính) và **`kqkd_amount`** (NUMERIC NOT NULL — **phần tiền của phiếu tính vào KQKD, item-level**, do trigger tính; báo cáo P&L cộng cột này — §4.5). Kèm **`has_restricted_item`** (BOOLEAN NOT NULL — cờ suy diễn "phiếu có ≥1 item thuộc hạng mục hạn chế", dùng cho RLS RESTRICTIVE §4.15).
- **Bàn giao tiền mặt**: `handover_id` → `cash_handovers` (phiếu GỐC đã vào phiên bàn giao — guard chặn sửa/xoá/hoàn tác) và `handover_transfer_id` → `cash_handovers` (đánh dấu phiếu CHUYỂN — cặp CHI/THU tổng do `confirm_cash_handover` sinh, §4.17).
- **Lương**: `salary_staff_id` → profiles (phiếu chi lương gắn nhân viên nhận lương — module Bảng lương, [17-luong-thuong.md](17-luong-thuong.md)).
- **Tiền thối / làm tròn** (metadata audit, KHÔNG đi vào balance trực tiếp của sổ nguồn): `change_amount` + `change_account_id` → sổ X Thối; `rounding_amount` + `rounding_account_id` → sổ "Làm tròn tiền thiếu".
- **Phiếu lặp** (`repeat_*`): `repeat_cycle` (`NONE`/`WEEK`/`MONTH`/`QUARTER`/`YEAR`), `repeat_infinity`, `repeat_count` (số phiếu CON sẽ sinh — gốc = kỳ #1), `repeat_remaining`, `repeat_next_date`, `repeat_parent_id` → `income_expenses` (self-FK, phiếu con trỏ về gốc).
- **Kiểm tra (verify)**: `verified_at`/`verified_by`/`verified_by_name`/`verified_note` — "đã kiểm" pháp lý nhẹ, độc lập với `approval_status`.
- **Cổ đông**: `shareholder_id` → `shareholders` (phiếu chi chia lợi nhuận cổ đông).

FK đi ra: `accounts` (×3: account_id, change_account_id, rounding_account_id), `buildings`, `rooms`, `tenants`, `contracts`, `invoices`, `payments`, `shareholders`, `cash_handovers` (×2: handover_id, handover_transfer_id), profiles (salary_staff_id), self (repeat_parent_id).
Được tham chiếu bởi: `income_expense_items`, `income_expense_batch_items`, `cash_handover_items.voucher_id`, `income_expense_audit_log`, và chính nó (repeat_parent_id).

### 2.2 `income_expense_items` — hạng mục phiếu (11 cột)

Mục đích: chi tiết từng dòng của phiếu. Cột chủ chốt: `income_expense_id` → phiếu, `income_expense_type_id` → loại, `quantity`/`unit_price`, `amount` (auto = qty × price), `description`, `notes` (có trong schema nhưng FE hiện **không dùng** — chỉ dùng `description`), **`start_date`/`end_date` = kỳ áp dụng** (dùng cho filter "lọc kỳ theo tháng" và accrual). FK ra: `income_expenses`, `income_expense_types`.

### 2.3 `income_expense_types` — loại/hạng mục thu chi (12 cột, per-user)

Mục đích: danh mục hạng mục. Cột chủ chốt: `name`, `type` (text `'income'`/`'expense'` — **chữ thường**, khác `income_expenses.type` viết HOA), `category` (nhóm gom để thống kê + ô lọc "Nhóm (Loại)" §5.1), `is_default`, **`is_deposit`** (TRUE = hạng mục cọc → phần item cọc bị loại khỏi P&L khi auto, §4.5), **`is_restricted`** (TRUE = hạng mục HẠN CHẾ — ẩn thật bằng RLS với người thiếu quyền, §4.15), **`hide_in_report`** (TRUE = hạng mục "đặc biệt" — người dùng có thể ẩn dòng khỏi báo cáo Phân bổ LN, §4.16), `user_id` (mỗi owner 1 bộ riêng → có nhiều row trùng `(name, type)` giữa các user). Được tham chiếu bởi `income_expense_items`.

Cột **danh mục chi chuẩn** (migration `20261003151606`, §4.21): `archived_at` + `merged_into_id` (mục cũ đã gộp — ẩn khỏi mọi ô chọn, báo cáo cộng vào mục gốc), `keywords text[]` ("hay nói" — lớp luật + gợi ý AI của ô ghi nhanh), `sort_order`, `rule_key` (mã ổn định cho luật chọn hạng mục, duy nhất mỗi org), `manual_hidden` (ẩn khỏi ô chọn tay — hạng mục máy tự lập), `quick_entry_hidden` (ẩn riêng khỏi ô ghi nhanh), `internal_transfer` (chuyển tiền nội bộ — dòng mới luôn `INTERNAL`, không vào KQKD).

> **RLS đã MỞ hoàn toàn** (migration `20260511000002_open_income_expense_types_access`): 1 policy `income_expense_types_authenticated_all` FOR ALL `USING (true) WITH CHECK (true)` — mọi user authenticated xem/tạo/sửa/xoá được hạng mục của **mọi** user (dictionary table dùng chung, theo yêu cầu boss). Hệ quả: user có thể gắn item vào `type_id` thuộc user khác. **Ngoại lệ từ `20260613000000`**: policy RESTRICTIVE `income_expense_types_restricted_select` AND chồng lên — hạng mục `is_restricted=TRUE` bị ẩn khỏi picker với người không có quyền `restricted_create`/`restricted_view` (và không phải người tạo/admin) — §4.15. **Từ `20261003151606`**: ba policy RESTRICTIVE `income_expense_types_editor_insert/update/delete` chỉ cho **superadmin hoặc chủ công ty của org đó** (`public.ie_type_rule_editor_ok_v1(org)`) tạo/sửa/xoá hạng mục — quản lý toà dù có quyền `categories.*` cũng không tạo được nữa (§4.21). Hàm SECURITY DEFINER của hệ thống không bị ảnh hưởng.
>
> FE xử lý trùng tên: [useIncomeExpenseTypes](src/hooks/useIncomeExpenseTypes.ts) đọc **toàn bộ rows mọi user** rồi **dedup client-side** theo `(lower(name), type)`, ưu tiên row của user hiện tại (để nút sửa thao tác đúng record của họ).
>
> Hệ quả của per-user data: khi lọc theo loại, FE phải **expand** id đã chọn sang mọi id "sibling" cùng `(name, type)` của user khác (xem `getVoucherIdsByItemTypes`), nếu không sẽ bỏ sót phiếu.

### 2.4 `income_expense_templates` — mẫu in (12 cột, per-user)

Mục đích: mẫu file in phiếu. Cột chủ chốt: `code` (auto `MT{YYMM}{seq}`), `name`, `template_file_url`, `is_default`, `is_income_template` (mẫu cho phiếu thu hay chi), `field_mappings` (jsonb ánh xạ field), `deleted_at`.

### 2.5 `income_expense_batches` + `income_expense_batch_items` — phiếu tổng

`income_expense_batches` (10 cột): metadata đợt — `name`, `type`, `payer_name`, `attachments`, `notes`, `user_id`. `income_expense_batch_items` (3 cột, junction): `batch_id` → batch, `income_expense_id` → phiếu con. Mỗi phiếu con là một `income_expenses` độc lập (1 hạng mục/phiếu); batch chỉ gom nhóm hiển thị.

### 2.6 `accounts` — sổ quỹ (17 cột)

Mục đích: ví tiền. Cột chủ chốt: `name`, `code` (auto `TK{6 số}`, unique), `bank_name`/`account_number`/`bank_account_holder`/`branch`, `description`, `is_default` (sổ mặc định — quyết định sổ nào được auto-pick khi user sở hữu **nhiều** sổ "…Thu", từ 25/09/2026 sổ nhận khi thu tiền do máy chủ quyết theo hình thức — xem §5.10), **`initial_amount`/`initial_date`** (số dư & ngày chốt đầu kỳ), **`lock_date`** (khoá sổ — chặn phiếu có `voucher_date ≤ lock_date`), `quick_default_building_id` → `buildings` (toà mặc định khi tạo phiếu nhanh), `user_id` (owner phụ trách sổ). FK ra: `buildings`. Được tham chiếu bởi: `income_expenses` (×3), `account_shared_users`, `buildings.default_account_id_tk/tt`.

> Cột `type` (`cash`/`bank`/`ewallet`) từng tồn tại nhưng **đã bị drop** (migration `20260514000051_drop_accounts_type`); code hiện không dùng.
>
> **Gotcha `quick_default_building_id`**: cột thêm ở `20260602000001` (kèm index partial `idx_accounts_quick_default_building`), nhưng view `accounts_with_balance` (bản cuối `20260527000004`, ra đời TRƯỚC) liệt kê cột tường minh nên **KHÔNG expose cột này**. Hệ luỵ: trang Sổ quỹ edit truyền row từ view vào [CashbookForm](src/components/cashbooks/CashbookForm.tsx) → default `account?.quick_default_building_id ?? null` luôn `null` → mỗi lần bấm Lưu khi sửa sổ là **ghi đè `null`, mất ngầm cấu hình** "Tòa nhà mặc định khi tạo phiếu nhanh" (xem §5.5).

### 2.7 `account_shared_users` — sổ chia sẻ (5 cột)

Mục đích: cho `user_id` xem/ghi phiếu trên `account_id` không thuộc RBAC toà nhà của họ. Cột: `account_id` → `accounts`, `user_id`, `created_by`. Dùng bởi 2 helper `is_account_owner` / `is_account_shared_with_me` trong RLS. UI quản lý danh sách nằm ngay trong form Sổ quỹ — khối "Người được phép sử dụng" của [CashbookForm](src/components/cashbooks/CashbookForm.tsx) (xem §5.5).

### 2.8 `auto_debt_config` — gạch nợ tự động (8 cột)

Mục đích: cấu hình nhận diện chuyển khoản → tự gạch nợ hoá đơn. Cột: `building_id` → `buildings`, `is_enabled`, `bank_account` (số TK đối soát), `matching_rules` (jsonb luật khớp), `user_id`. (Cấu hình; logic đối soát thực thi ở pipeline khác.)

### 2.9 `cash_handovers` + `cash_handover_items` — phiên bàn giao tiền

`cash_handovers` (migration `20260610130000` + các đợt nâng cấp §4.17): `code` (`BG{YYMM}{seq3}`), `giver_id`/`receiver_id` (+ snapshot tên), `from_account_id` (sổ NGUỒN), `to_account_id` (sổ nhận — chốt lúc confirm), `total_amount` (**NET** = `gross_amount` − `expense_amount` từ `20260701120000`), `voucher_count`, `status` (`PENDING`/`CONFIRMED`/`CANCELLED`), bộ cột yêu-cầu-huỷ 2 phía (`cancel_requested_by/reason/at`, `cancelled_by/at`), `transfer_expense_id`/`transfer_income_id` (legacy — era mới dùng `income_expenses.handover_transfer_id`).

`cash_handover_items`: snapshot từng phiếu gốc trong phiên (`voucher_id`, `amount`, `voucher_code`, `voucher_date`, `room_name`, `building_name`, `voucher_type` INCOME/EXPENSE) — để người nhận **đếm tiền theo danh sách** mà không cần quyền RLS tới phiếu gốc. Ghi CHỈ qua RPC SECURITY DEFINER (bảng không có policy ghi).

### 2.10 `cashbook_reconciliations` — đối soát / chốt số sổ (migration `20260701130000` + vá `...140000`)

"Chốt số" 1 sổ tại 1 ngày: `account_id`, `as_of_date`, **`system_balance`** (số dư hệ thống **TÍNH ĐẾN NGÀY `as_of`** — `voucher_date <= as_of`, gồm cả thối/làm tròn; KHÔNG phải `current_amount` hôm nay), `counted_balance` (số đếm/đối chiếu thực), `diff` (= counted − system), `status` (`PENDING`/`CONFIRMED`/`CANCELLED`), `proposed_by`/`counterparty_id`/`confirmed_by`. Dùng cho sổ CHUYỂN KHOẢN của chủ (vd tkHiep): tiền đã ở sổ chủ nên "chốt số" = đối soát, **không dịch tiền**. Ghi qua RPC `propose_reconciliation`/`confirm_reconciliation`; **đồng đội-không-phải-chủ đề xuất thì BẮT BUỘC chờ chủ sổ xác nhận** (không tự chốt hộ — chỉ chủ sổ/super admin được auto-CONFIRM 1 mình).

### 2.11 `income_expense_audit_log` — nhật ký thao tác phiếu (migration `20260630000004`)

Ghi mọi thao tác HUỶ/KHÔI PHỤC phiếu: `income_expense_id`, `action` (`CANCELLED`/`RESTORED`), `actor_id`/`actor_name`, `old_status`/`new_status`, `note`, `created_at`. RLS: super admin toàn quyền, chủ phiếu chỉ đọc nhật ký phiếu của mình; INSERT thực tế đi qua hàm SECURITY DEFINER (§4.18).

### Enum liên quan

- `payment_method`: **`TM` / `TK` / `TT` / `CT`** — GIỮ NGUYÊN mã, không dịch. (Dùng ở payments/hoá đơn; phiếu thu chi không có cột method riêng mà suy qua sổ quỹ/ngữ cảnh.) **`CT` (Cấn trừ)** thêm ở `20260619000001_payment_method_cantru`: bút toán đối-trừ-công-nợ (gạch nợ AR, KHÔNG phải tiền mặt) — chỉ RPC/hệ thống tự sinh (thanh lý move-out, bỏ cọc, trả lương gạch nợ tiền phòng §4.19), **không cho nhân viên chọn tay**; dashboard hoá đơn có thẻ "Cấn trừ" (`payment_ct`) riêng để không phồng ô TM.
- `income_expenses.type` và `income_expense_types.type` là **text tự do** (`INCOME`/`EXPENSE` viết HOA cho phiếu; `income`/`expense` chữ thường cho loại) — KHÔNG phải enum DB.
- `approval_status` cũng là text (`APPROVED`/`UNAPPROVED`/`CANCELLED`), không phải enum.

---

## 3. Sơ đồ quan hệ dữ liệu

```mermaid
erDiagram
    accounts ||--o{ income_expenses : "account_id (sổ nguồn)"
    accounts ||--o{ income_expenses : "change_account_id (sổ Thối)"
    accounts ||--o{ income_expenses : "rounding_account_id (sổ Làm tròn)"
    accounts ||--o{ account_shared_users : "chia sẻ"
    accounts ||--o| accounts_with_balance : "view tồn quỹ"
    buildings ||--o{ income_expenses : "building_id (NOT NULL)"
    buildings ||--o{ auto_debt_config : "cấu hình"
    buildings ||--o{ accounts : "quick_default_building_id (toà mặc định phiếu nhanh)"
    income_expenses ||--o{ income_expense_items : "1 phiếu N hạng mục"
    income_expense_types ||--o{ income_expense_items : "loại hạng mục"
    income_expenses ||--o{ income_expenses : "repeat_parent_id (con→gốc)"
    income_expense_batches ||--o{ income_expense_batch_items : "đợt"
    income_expenses ||--o{ income_expense_batch_items : "phiếu con"
    contracts ||--o{ income_expenses : "contract_id"
    invoices ||--o{ income_expenses : "invoice_id"
    payments ||--o| income_expenses : "payment_id (mirror)"
    shareholders ||--o{ income_expenses : "shareholder_id (chia LN)"
    accounts ||--o{ cash_handovers : "from/to_account_id"
    cash_handovers ||--o{ cash_handover_items : "phiên bàn giao"
    income_expenses ||--o{ cash_handover_items : "voucher_id (phiếu gốc)"
    cash_handovers ||--o{ income_expenses : "handover_id / handover_transfer_id"
    accounts ||--o{ cashbook_reconciliations : "chốt số / đối soát"
    income_expenses ||--o{ income_expense_audit_log : "nhật ký huỷ/khôi phục"

    income_expenses {
      uuid id PK
      text type "INCOME|EXPENSE"
      text code "PT/PC YYMM seq"
      numeric total_amount "auto = Σ items"
      text approval_status "APPROVED|UNAPPROVED|CANCELLED"
      uuid account_id FK
      bool counts_in_business_result "cờ P&L (trigger)"
      numeric kqkd_amount "phần tính KQKD item-level (trigger)"
      bool has_restricted_item "cờ hạng mục hạn chế (trigger)"
      numeric change_amount "thối (ledger)"
      numeric rounding_amount "làm tròn (ledger)"
      text repeat_cycle "NONE|WEEK|MONTH|QUARTER|YEAR"
      uuid repeat_parent_id FK
      uuid handover_id FK "phiên bàn giao (phiếu gốc)"
      uuid handover_transfer_id FK "phiếu chuyển bàn giao"
    }
    accounts {
      uuid id PK
      text code "TK000001"
      numeric initial_amount
      date lock_date "khoá sổ"
      uuid quick_default_building_id FK "toà mặc định phiếu nhanh"
    }
```

Dòng tính số dư (view `accounts_with_balance`):

```mermaid
flowchart TD
    A["initial_amount (số dư đầu kỳ)"] --> S((current_amount))
    B["+ Σ INCOME APPROVED (account_id = sổ)"] --> S
    C["- Σ EXPENSE APPROVED (account_id = sổ)"] --> S
    D["+ Σ change_amount (change_account_id = sổ Thối)"] --> S
    E["+ Σ rounding_amount (rounding_account_id = sổ Làm tròn)"] --> S
    S --> O["Tồn quỹ hiển thị ở /finance/cashbooks"]
```

> View **bỏ qua RLS** (chạy quyền owner — xem §4.4): mọi user authenticated thấy số dư mọi sổ. Danh sách phiếu (bảng theo RLS) có thể "hẹp" hơn số dư — đây là chủ ý, được bù bằng policy `income_expenses_select_fund_member` (§4.9).

---

## 4. Quy tắc nghiệp vụ & tự động hoá

### 4.1 Trigger tự tính số tiền (migration `20250120000004`)

- `auto_generate_voucher_code` (BEFORE INSERT `income_expenses`): sinh `code` `PT/PC + YYMM + seq 3 số` theo user/tháng/type nếu trống.
- `auto_calc_item_amount` (BEFORE INS/UPD `income_expense_items`): `amount = quantity × unit_price`.
- `auto_recalc_total_amount` (AFTER INS/UPD/DEL `income_expense_items`): cập nhật `income_expenses.total_amount = SUM(items.amount)`. **Bất biến**: total luôn khớp tổng items.
- `generate_template_code` (BEFORE INSERT `income_expense_templates`): `MT + YYMM + seq`.

### 4.2 Một đường thu chi: Chi, Hoàn tác, Huỷ, Sửa (25/12/2026)

Chủ chốt 25/12/2026: phiếu chi **không còn bước Duyệt**. Người giữ sổ quỹ chọn sổ, thêm ảnh, bấm **Chi** một lần là tiền ra khỏi sổ. Vượt mức chỉ cảnh báo, không chặn. Phiếu thu giữ như cũ. Ba migration áp theo thứ tự: `20261224204937` (lợi nhuận theo tháng phát sinh) → `20261224204938` (Chi, Hoàn tác, Huỷ) → `20261224204939` (Hermes và Copilot). Đợt 2: `20261225063436` (Sửa phiếu đã vào sổ), áp **trước** khi phát hành web vì mọi lần sửa phiếu trên web đều gọi cửa mới.

#### 4.2.1 Công tắc `thu_chi.mot_duong.v1`

- Nằm ở `app_private.server_feature_flags`, **tạo ra ở `OFF`**, bật sau khi web và bot đã chạy bản mới. Máy chủ hỏi qua `app_private.thu_chi_mot_duong_v1(org)`. Web không hỏi công tắc: các RPC `thu_chi_*` có mặt và chạy ở cả hai chế độ.
- **`OFF`**: phiếu sinh như trước (bộ máy chi quyết `APPROVED` hay `UNAPPROVED`, §4.20); Chi một phiếu `UNAPPROVED` vẫn đòi `income_expenses.approve`; bốn cửa Duyệt cũ vẫn nhận phiếu chi.
- **`ON`**: luật ở các mục dưới. Từ đây tài liệu này mô tả chế độ `ON`.
- **Lùi**: đặt về `OFF` là luật cũ trở lại ngay, không phải gỡ hàm. Phần lợi nhuận theo tháng phát sinh (§4.2.7) **không** theo công tắc này.

#### 4.2.2 Trạng thái

Chữ trên màn do `suyTrangThai` / `chuTrangThai` ([hopDong.ts](src/lib/thuChi/hopDong.ts)) suy; máy chủ suy cùng luật ở `app_private.thu_chi_trang_thai_v1`. Màn đã hỏi nút (`thu_chi_thao_tac_v1`) thì nhãn lấy `state` trong câu trả lời đó (`trangThaiPhieu`), nên nhãn và nút đổi cùng lúc.

| Chữ trên màn | Lưu trong database |
|---|---|
| **Chưa chi** | phiếu chi `UNAPPROVED` + `UNPOSTED`, `account_id` để trống. Phiếu chi cũ «đã duyệt chưa chi», «đã hoàn tác» cũng hiện chữ này |
| **Đã chi** | phiếu chi `APPROVED` + `POSTED` |
| **Chờ thu** / **Đã thu** | phiếu thu chưa / đã vào sổ |
| **Đã huỷ** | `CANCELLED` |
| **Ghi nhận nội bộ** | `posting_mode = 'NON_CASH'` hoặc phiếu chi ở sổ ảo (cấn trừ). Riêng hoa hồng `NON_CASH` hiện **Trả qua lương** (`nhanTrangThai`) |

#### 4.2.3 Cửa ghi

| Việc | RPC | Ghi chú |
|---|---|---|
| Chi (và Thu) một phiếu | `thu_chi_chi_v1` | nhận phiếu, sổ, ngày chi, ảnh |
| Chi nhiều phiếu | `thu_chi_chi_nhieu_v1` | 1–60 phiếu, chung sổ, ngày, ảnh; cùng thành hoặc cùng không |
| Hoàn tác | `thu_chi_hoan_tac_v1` | lý do 8–1000 ký tự |
| Huỷ | `thu_chi_huy_v1` | lý do 8–1000 ký tự; trả về phần đã đổi theo ở hồ sơ gốc |
| Sửa | `thu_chi_sua_v1` | phiếu ở mọi trạng thái; đổi tiền của phiếu đã vào sổ thì lý do 8–1000 ký tự (§4.2.9) |
| Hỏi nút | `thu_chi_thao_tac_v1` | tối đa 200 phiếu; cùng hàm kiểm với cửa ghi nên nút sáng là bấm được, nút mờ kèm lý do |
| Trả lương | `thu_chi_tra_luong_v1` | lập phiếu lương rồi chi trong cùng giao dịch |

- Phía web có đúng một lớp hook: `src/hooks/thu-chi/` (`useThuChiChi`, `useThuChiChiNhieu`, `useThuChiHoanTac`, `useThuChiHuy`, `useThuChiSua`, `useThuChiNut`, `useThuChiTraLuong`). Bảng lương, Đóng phí, Hồ sơ quyết toán, Cọc, Hoá đơn, Chia lợi nhuận mở đúng hộp của trang Thu chi.
- **Cửa cũ thành vỏ mỏng gọi cùng lõi:** `approve_and_post_income_expense_v2`, `post_approved_income_expense_v2`, `reverse_posted_income_expense_v2`, `unapprove_voucher` (phiếu chi đã vào sổ), `cancel_income_expense_v1`, `cancel_income_expense_flex_v1`, `cancel_unposted_income_expense_v2`, `ie_compat_cancel_v2`, `cancel_utility_bill`, `cancel_period_fee`, `pay_draft_fee_voucher`.
- **Bốn cửa Duyệt cũ** (`approve_voucher`, `approve_income_expense_v1`, `approve_income_expense_v2`, `decide_owned_income_expense_v2`) từ chối phiếu chi bằng tiền: «Phiếu chi không còn bước Duyệt. Bấm Chi, chọn sổ và thêm ảnh là tiền vào sổ.» Phiếu không ra tiền từ sổ (hoa hồng trả qua lương, cấn trừ) vẫn duyệt được, vì chốt lương và hồ sơ trả phòng cần dấu đó. Phiếu thu không đổi.

#### 4.2.4 Luật Chi

- Người bấm phải **đang giữ sổ** (possession `CUSTODIAN`) và sổ là sổ thật; phiếu có **ít nhất một ảnh** (ảnh đã có trên phiếu dùng luôn, tối đa 20 ảnh mỗi phiếu; một ảnh dùng được cho nhiều phiếu); ngày chi không ở tương lai, không quá 366 ngày trước; sổ chưa chốt tới ngày chi.
- **Phiếu lập ra luôn ở Chưa chi, sổ để trống** (trigger `a03_thu_chi_so_de_trong`; chừa sổ nội bộ, `profit.*`, `reservation.*` và phiếu cũ đang có sẵn sổ). Người lập chọn sổ mình giữ, có ảnh, ngày hợp lệ thì máy chủ **chi luôn trong cùng lượt lưu** (`app_private.thu_chi_chi_ngay_v1`). Thiếu một điều thì phiếu nằm ở Chưa chi và màn nói rõ thiếu gì. Áp cho `create_income_expense_v1`, `ie_compat_insert_v2`, `create_company_wallet_voucher`, `pay_period_fee`, `pay_utility_bill`. Phiếu máy lập (lặp định kỳ, sinh phí hàng loạt, hoa hồng, trả phòng) luôn ở Chưa chi.
- **Ngoại lệ còn giữ quyền:** tiền chia lợi nhuận (`profit.*`) và phiếu thu đang chờ vẫn đòi `income_expenses.approve` ở toà của phiếu; thiếu quyền thì báo «Tiền chia lợi nhuận phải do chủ công ty bấm Chi.». Phiếu lợi nhuận và phiếu lương đã trừ tiền phòng chỉ chi được từ đúng sổ đã ghi (`lockedCashbookId`). Phiếu đang bị khiếu nại không chi được.
- Không lập, không chi được phiếu rơi vào tháng đã chốt lợi nhuận **trước 12/2026**: nhờ chủ mở khoá tháng đó.
- **Chi nhiều phiếu:** hoa hồng của nhân viên hưởng lương bị tách khỏi lượt, chi riêng để chọn cách trả (`Trả qua lương` hay `Chi từ sổ quỹ`). Màn gửi kèm phiên bản từng phiếu (`expectedVersions`): phiếu nào vừa có người sửa, chi hay hoàn tác thì máy chủ nêu mã phiếu đó và không chi phiếu nào. Đã gửi thì phải đủ mỗi phiếu một dòng với hai số nguyên, sai thì từ chối (`22023`).
- **Phiếu lương của kỳ đã chốt** không chi quá số còn phải trả (thực nhận đã chốt − đã trả), dù bấm Chi ở màn nào hay do trợ lý AI lập (`app_private.thu_chi_vuot_luong_v1`): nút Chi mờ và câu báo nói còn được trả bao nhiêu. Số tiền chỉ hiện với người đọc được bảng lương đó (quản trị hệ thống, chủ công ty, chính người nhận); người khác nhận câu không có số. Kỳ chưa chốt thì máy chủ chưa có số thực nhận nên không so.

#### 4.2.5 Cảnh báo, không chặn

`app_private.thu_chi_ghi_canh_bao_v1` ghi vào `app_private.thu_chi_canh_bao` sau khi tiền đã vào sổ, hiện dấu tam giác trên phiếu và gửi tin.

- `VUOT_MUC`: khoản chi từ mức cảnh báo của công ty trở lên (công ty chính đang đặt 600.000đ; chưa đặt thì không nhắc theo số tiền), hoặc vượt cam kết / trần của tháng (§4.20).
- `HOA_HONG`: hoa hồng do người giữ sổ chi, không phải chủ công ty.
- Người nhận tin: chủ công ty và người có `income_expenses.approve` ở toà đó; phiếu lương và phiếu hạng mục hạn chế chỉ báo chủ. Chi nhiều phiếu gộp một tin.
- Chính chủ công ty bấm Chi thì không báo ai và không nhắc theo mức; vượt cam kết hoặc trần vẫn ghi trên phiếu. Bàn giao quỹ và `profit.*` không cảnh báo.

#### 4.2.6 Hoàn tác và Huỷ

**Hoàn tác** đưa phiếu Đã chi về Chưa chi, sổ để trống; tiền trở lại đúng sổ đã chi, ghi ngày hôm nay (`app_private.thu_chi_xet_hoan_tac_v1`). Người làm được: đang giữ sổ đó hoặc là chủ công ty; và có `income_expenses.reverse`, hoặc chính là người đã bấm Chi, hoặc là chủ.

Không hoàn tác được: phiếu thu; tiền hoàn khách theo hoá đơn; tiền hoàn cọc giữ chỗ; phiếu chia lợi nhuận (bốn loại này thì Huỷ rồi lập lại); phiếu đang ở phiên bàn giao; phiếu đã tính vào quỹ chung; dòng cấn trừ của hồ sơ trả phòng; sổ đã chốt qua ngày chi; tháng lợi nhuận đã chốt trước 12/2026.

**Huỷ** phiếu chi làm được cho người lập, người có `income_expenses.cancel` ở toà, hoặc chủ; phiếu đã chi thì còn phải đang giữ sổ đó hoặc là chủ (`app_private.thu_chi_xet_huy_v1`). Hai loại có luật riêng: phiếu **thu** chỉ người đã thu khoản đó hoặc chủ huỷ được; phiếu **chia lợi nhuận** đã chi cần quyền chi lợi nhuận và đang giữ đúng sổ đã chi, kể cả chủ. Hồ sơ gốc đổi theo trong cùng giao dịch, hộp Huỷ liệt kê trước các thay đổi:

| Phiếu | Khi huỷ |
|---|---|
| Lương | bảng lương giảm phần đã trả; phiếu thu tiền phòng đã trừ huỷ theo, hoá đơn nợ lại |
| Hoa hồng | khoản hoa hồng về chưa lập, lập lại từ hợp đồng |
| Hoàn khách trả phòng | khoản hoàn bỏ khỏi hồ sơ trả phòng; chỉ nhầm sổ, nhầm ảnh thì dùng Hoàn tác |
| Cặp bỏ cọc | huỷ cả cặp, hoá đơn bỏ cọc về chưa thu nên khách bị tính nợ lại; hợp đồng vẫn đã thanh lý và không ghi nhận bỏ cọc lần nữa được (cần quyền duyệt) |
| Chia lợi nhuận, tạm ứng, lương điều hành | số đã chia giảm lại; lần chốt hết hiệu lực |
| Phiếu thu của hoá đơn / cọc | hoá đơn nợ lại / số cọc đã đóng tính lại |
| Tiền hoàn cọc giữ chỗ | khách lại chờ hoàn cọc, hoàn lại ở trang Đặt cọc (loại này không có Hoàn tác) |
| Phiếu bàn giao quỹ | chỉ gửi yêu cầu huỷ, bên kia xác nhận mới huỷ |
| Phiếu lặp | phiếu con: kỳ đó không tự lập lại; phiếu gốc: dừng lịch lặp |

Không huỷ riêng được: phiếu cọc giữ chỗ đã xử lý, dòng ghi nhận của hồ sơ trả phòng, phiếu thu tiền phòng đã trừ vào lương (huỷ phiếu lương). Công ty bật **Chuẩn kế toán**: phiếu đã chi phải Hoàn tác trước rồi mới Huỷ. Phiếu đã vào sổ đã chốt hoặc tháng đã chốt lợi nhuận thì không huỷ được.

#### 4.2.7 Lợi nhuận theo tháng phát sinh

- Mốc ở một chỗ: `profit_unpaid_expense_since_v1()` = 12/2026. Điều kiện ở một chỗ: `profit_unpaid_expense_counted_v1` = phiếu CHI `UNAPPROVED` có `review_state` khác `CHANGES_REQUESTED` (cần rà).
- Từ kỳ 12/2026: phiếu chi Chưa chi trừ vào lợi nhuận tháng phát sinh và **không chặn chốt tháng**. Phiếu thu chờ và phiếu chi cần rà **vẫn chặn**. Bấm Chi sau khi tháng đã chốt không phải khoản phát sinh mới, số đã chia không đổi.
- Tháng đã chốt (từ 12/2026) vẫn Chi, Hoàn tác, thêm ảnh, chuyển hoa hồng sang trả qua lương được; sửa tiền, toà, kỳ, hạng mục và Huỷ vẫn khoá. Chi tiết chốt tháng ở `12-co-dong-loi-nhuan.md`.

#### 4.2.8 Ảnh chứng từ trong hộp Chi

Từ 03/10/2026: chọn ảnh là ô ảnh hiện ngay kèm %, ảnh tải lên kho
luôn (tối đa 3 ảnh cùng lúc), chỉ ghi lên phiếu khi bấm xác nhận. Mạng đứng thì máy tự tải lại, tối đa 3 lần trong 45
giây (ô ảnh ghi "Thử lại (2)"); vẫn hỏng thì ô ghi "Tải hỏng" kèm nút **Thử lại**, không phải chọn lại ảnh. Bấm xác
nhận lúc ảnh còn đang tải thì nút ghi "Đang chờ ảnh tải xong…" rồi tự chạy tiếp; còn ảnh hỏng thì dừng và báo. Đóng hộp
khi chưa chi thì ảnh vừa tải bị xoá. Ảnh chụp màn hình điện thoại (bill chuyển khoản) nén còn khoảng 10–50 KB, ảnh camera
giữ cạnh dài 1600 px; ảnh gốc tối đa 25MB, sau nén tối đa 5MB. Dưới ảnh vừa tải ghi cỡ và thời gian tải (vd "16 KB · 0,9s").
Không có ảnh thì dùng ảnh xác nhận cá nhân: «Không có ảnh? Dùng ảnh xác nhận của tôi».

#### 4.2.9 Sửa phiếu đã vào sổ

Phiếu Đã chi và Đã thu sửa được trong một bước, không phải Hoàn tác rồi Chi lại. Nút **Sửa** mở đúng biểu mẫu sửa phiếu; ô nào không sửa được thì khoá kèm lý do. Luật nằm ở `app_private.thu_chi_xet_sua_v1`, dùng chung cho nút (`edit` trong câu trả lời của `thu_chi_thao_tac_v1`) và lúc ghi.

- **Đổi số tiền, sổ quỹ, ngày chi (ngày thu):** trong cùng giao dịch, máy chủ ghi bút toán ngược cho lần cũ **đúng ngày của lần cũ** rồi ghi bút toán mới. Bút toán cũ không bị sửa, phiếu vẫn là một phiếu và vẫn Đã chi. Bắt buộc lý do và phiếu phải có ít nhất một ảnh, như Chi. Vượt mức chỉ cảnh báo.
- **Đổi phần khác** (tên, người nhận, ghi chú, hạng mục, toà, phòng, thêm ảnh): ghi thẳng lên phiếu, sổ quỹ không đổi, không hỏi lý do. Riêng hoa hồng lần nào cũng phải ghi lý do.
- **Ai đổi được tiền:** phiếu chi theo đúng luật Hoàn tác (§4.2.6); đổi sang sổ khác thì phải giữ cả sổ mới, hoặc là chủ công ty. Phiếu thu lập tay: đang giữ sổ đó, và có `income_expenses.reverse` hoặc chính mình đã ghi khoản thu; hoặc là chủ công ty.
- **Ai đổi được phần khác:** người lập, người giữ sổ, người có `income_expenses.edit` ở toà, chủ công ty. Người chỉ lập phiếu không đổi được hạng mục, toà, phòng. Ghi chú chỉ viết thêm vào sau phần cũ (trừ chủ); ảnh chỉ thêm, không gỡ.
- **Phiếu lập từ hồ sơ khác** (lương, hoa hồng, hoàn khách, cọc, chia lợi nhuận, hoá đơn, bàn giao, phí kỳ, điện nước): số tiền do hồ sơ gốc quyết định nên khoá, muốn đổi thì Hoàn tác hoặc Huỷ rồi làm lại ở hồ sơ đó. Phiếu chi loại này đổi được sổ và ngày khi Hoàn tác được; lương đã trừ tiền phòng thì không. Phiếu **thu** có hồ sơ gốc khoá cả ba. Tên, hạng mục, toà, phòng cũng theo hồ sơ gốc; riêng hoa hồng và tiền hoàn khách trả phòng sửa được tên, người nhận.
- **Hoa hồng môi giới của hợp đồng**. Admin theo quyền `is_admin()` được đổi **Từ tháng**, **Đến tháng** và **Hạch toán kết quả kinh doanh** khi phiếu ở Chưa chi (kể cả sau hoàn tác) hoặc Đã chi. Cần lý do ít nhất 8 ký tự. Máy chủ kiểm toàn bộ tháng thuộc kỳ cũ và kỳ mới ngay cả khi tắt hạch toán, lưu người sửa, lý do và giá trị trước/sau. Chỉ sửa hai mục này giữ nguyên hợp đồng, loại hạng mục, tiền và bút toán. Không áp dụng cho thưởng Sale, trả qua lương hay phiếu đã huỷ.
- **Vẫn chặn:** sổ đã chốt tới ngày cũ hoặc ngày mới, tháng đã chốt lợi nhuận, khoản có tiền thối hoặc làm tròn đi kèm.
- **Công tắc `OFF`:** đổi số tiền cần thêm quyền `income_expenses.approve`; quyền của chủ công ty theo luật cũ.
- Mỗi lần sửa là một dòng `income_expense_revisions` loại `EDIT_POSTED` có ảnh chụp trước và sau. Hai phiên bản phiếu gửi kèm là của lúc mở biểu mẫu; lệch thì `PT409`.

### 4.3 Khoá sổ (`income_expenses_check_lock`, migration `20260425000001`)

Trigger BEFORE INS/UPD/DEL: nếu sổ (`account_id`) có `lock_date` và ngày của phiếu ≤ `lock_date` → `RAISE EXCEPTION`. Bảo vệ kỳ đã chốt sổ. Từ 25/12/2026 ngày đem so lấy từ `app_private.thu_chi_ngay_vao_so_v1`: phiếu THU theo `voucher_date`; phiếu CHI theo **ngày ghi sổ**, chưa chi hoặc đã hoàn tác thì không có ngày để so. Vì vậy phiếu chi tháng 12 trả trong tháng 1 không bị ngày chốt sổ tháng 12 chặn. (Lưu ý: RPC sinh phiếu lặp bọc EXCEPTION quanh bước này để 1 phiếu dính khoá không làm hỏng cả lượt.)

### 4.4 View tồn quỹ `accounts_with_balance` (mới nhất: `20260527000004`)

`current_amount = initial_amount + Σ(INCOME APPROVED) − Σ(EXPENSE APPROVED) + Σ(change_amount khi sổ = change_account_id) + Σ(rounding_amount khi sổ = rounding_account_id)`, đều lọc `approval_status='APPROVED' AND deleted_at IS NULL`.

Lịch sử `security_invoker` (quan trọng vì quyết định view có áp RLS hay không):

- Bản đầu (`20260425000001`) tạo view **không có** `security_invoker` → chạy quyền owner.
- Cờ được bật qua `ALTER VIEW ... SET (security_invoker = true)` ở `20260506000004` (và set lại ở `20260512000003`, `20260514000051`).
- Bản hiện tại (`20260527000004`) dùng `CREATE OR REPLACE VIEW` **không kèm** `WITH (security_invoker...)` → Postgres **reset reloptions** → view quay lại **chạy quyền owner, BỎ QUA RLS**: mọi user authenticated thấy số dư mọi sổ (by-design — danh sách phiếu thì vẫn theo RLS, xem §4.9).

Bản `20260527000004` liệt kê cột tường minh nên view **không expose** `quick_default_building_id` (cột thêm sau ở `20260602000001`) — xem gotcha ở §2.6. **Bất biến**: sổ "X Thối"/"Làm tròn" không bị âm vì chỉ cộng metadata thối/làm tròn, không có phiếu chi thật.

### 4.5 Hạch toán kết quả kinh doanh / KQKD (migration `20260531000001` → mở rộng `20260613000000` → **item-level `20260702120000`**)

`recompute_ie_business_result(p_ie_id)` (SECURITY DEFINER) giờ tính **3 cột dẫn xuất** trong 1 pass:

- `counts_in_business_result = COALESCE(business_result_accounting, NOT has_deposit_item)` — cờ nhị phân (giữ cho filter/badge), `has_deposit_item` = phiếu có ≥1 item thuộc loại `is_deposit=TRUE`.
- `has_restricted_item` = phiếu có ≥1 item thuộc loại `is_restricted=TRUE` (nuôi RLS RESTRICTIVE §4.15).
- **`kqkd_amount`** (⚠️ mới 2026-07-02, migration `20260702120000_kqkd_item_level` — **chưa commit** cùng loạt FE working-tree, đã chạy theo pattern apply-qua-Management-API): phần tiền của phiếu tính vào KQKD ở mức **HẠNG MỤC**:
  `kqkd_amount = CASE business_result_accounting WHEN TRUE THEN total_amount WHEN FALSE THEN 0 ELSE GREATEST(total_amount − Σ(items is_deposit), 0) END`.
  Phiếu thuần doanh thu → = total; thuần cọc → 0; **TRỘN → chỉ phần không-cọc**; phiếu không item → total.
- Trigger: `ie_items_business_result` (AFTER INS/UPD/DEL `income_expense_items`) và `ie_business_result` (AFTER INSERT hoặc **UPDATE OF `business_result_accounting`, `total_amount`** — mở rộng để bắt cả RPC ghi thẳng total không qua items). Recompute chỉ `UPDATE` các cột dẫn xuất → không đệ quy.
- **Hệ quả nghiệp vụ của item-level**: 1 lần thu hoá đơn tháng đầu GỘP CỌC = **ĐÚNG 1 phiếu thu** (chứng từ khớp giao dịch thực) — phần cọc là hạng mục `is_deposit` trên CÙNG phiếu, báo cáo tự loại qua `kqkd_amount`. **Hết cơ chế tách phiếu A2** (`allocateDepositPortion` trong [invoiceHelpers.ts](src/lib/invoiceHelpers.ts) vẫn dùng để chia PHÒNG-TRƯỚC-CỌC-SAU trong cùng phiếu, không còn tách 2 phiếu). Các nơi đếm cọc cũng đổi sang **Σ item cọc** thay vì total của phiếu-có-item-cọc: `recompute_contract_deposit_paid`, `get_deposit_breakdown_v2`, `deposit_collected` trong `get_invoice_statistics_v2`.
- **Quy ước cọc loại khỏi P&L**: THU "Tiền cọc"/"Cọc giữ phòng", CHI "Hoàn trả thanh lý"/"Hoàn cọc thanh lý" → `is_deposit=TRUE`. **Giữ trong P&L**: THU "Tiền cọc khách bỏ" (forfeit = doanh thu), CHI "Hoàn tiền phòng thừa" → `is_deposit=FALSE`.
- Báo cáo Lợi nhuận/fa_* cộng `SUM(kqkd_amount)` (lọc `kqkd_amount > 0`); trang Thu chi KHÔNG lọc (vẫn là sổ dòng tiền đầy đủ, gồm cả cọc).

> **Lịch sử rò cọc vào doanh thu** (đã vá): thu cọc qua `/thu-tien` bulk hoặc `previous_debt` từng làm `counts_in_business_result=TRUE` → cọc thành doanh thu Phân bổ LN (T5–T6/2026 rò ~10.3tr + 6.3tr, đã sửa từng case). Item-level `kqkd_amount` xử lý tận gốc lớp bug này: phiếu trộn tự loại phần cọc, không phụ thuộc người thu tách phiếu đúng.

### 4.6 Phiếu lặp định kỳ (migration `20260603000010` + cron `...011`)

- `add_cycle(anchor, cycle, k)`: ngày kỳ thứ k tính từ anchor, **neo ngày-trong-tháng chống drift** (31/01 → 28/02 → 31/03 → 30/04, không tụt vĩnh viễn về 28).
- `generate_recurring_vouchers(p_user_id)` (SECURITY DEFINER) khoá các phiếu gốc đang lặp theo thứ tự mã và sinh từng kỳ đến hôm nay. Bảng riêng `app_private.recurring_voucher_periods` giữ ngày đến hạn gốc của mỗi kỳ, kể cả khi dời ngày, huỷ hoặc xoá mềm phiếu. Khi đổi chu kỳ, máy kiểm ngày đến hạn trong khoảng kỳ mới. Khoá chính gồm phiếu gốc, chu kỳ và đầu kỳ. Chỉ mục `uniq_ie_repeat_child_date` chỉ phục vụ tra cứu. Hai kỳ khác nhau có thể cùng ngày thực chi. Phiếu con không gắn hợp đồng hoặc hoá đơn. Nếu lập phiếu lỗi, máy hoàn tác cả dòng giữ kỳ để lần sau thử lại. Số lần còn lại và kỳ tiếp theo tính theo các kỳ con đã ghi.
- **Phiếu CHI lặp theo một đường thu chi (25/12/2026, công tắc §4.2.1):** phiếu gốc còn Chưa chi vẫn là lịch lặp đang chạy; phiếu con luôn sinh ở **Chưa chi**, sổ trống, không chép ảnh của kỳ trước (`repeat_auto_approve` chỉ còn tác dụng với phiếu THU). Phiếu con nghi trùng mang ghi chú «[Cần rà trước khi chi]» và `review_state = CHANGES_REQUESTED`: chưa tính vào lợi nhuận cho tới khi có người chi hoặc huỷ. Không sinh phiếu vào tháng đã chốt lợi nhuận theo luật cũ.
- `generate_recurring_vouchers_v2()`: wrapper RBAC — gọi v1 cho từng owner caller có quyền (super_admin = tất cả; staff = các owner trong `staff_assignments`). FE dùng v2 (nút "Sinh phiếu lặp lại").
- Tạo phiếu mẹ lặp lại, nhập Excel và lập phiếu tổng đều cần `income_expenses.create` ở từng toà. Hạng mục hạn chế còn cần `income_expenses.restricted_create` tại đó. Máy vẫn sinh các phiếu con của lịch đã có khi người lập bị cấm lập thêm. Quyền Chi phụ thuộc người giữ sổ và các chốt của sổ.
- `run_recurring_vouchers_job()` + pg_cron `recurring_vouchers_daily` (`0 18 * * *` UTC = 01:00 VN): gọi `generate_recurring_vouchers(NULL)` cho MỌI owner (không dùng v2 vì cron không có `auth.uid()`).

```mermaid
flowchart TD
    G["Phiếu GỐC (repeat_cycle≠NONE, APPROVED,<br/>hoặc phiếu chi Chưa chi)"] --> L{"k=1..240"}
    L -->|"v_target = add_cycle(gốc, cycle, k)"| C{"v_target ≤ CURRENT_DATE<br/>và còn lượt?"}
    C -->|Không| END["Dừng + cập nhật remaining/next_date"]
    C -->|Có| D{"Đã có con<br/>cùng ngày?"}
    D -->|Có| SKIP["Bỏ qua (idempotent)"] --> L
    D -->|Không| INS["INSERT phiếu con + copy items<br/>(contract_id=NULL, invoice_id=NULL)"] --> L
```

### 4.7 Verify (đã kiểm) — `verify_income_expense` (migration `20260528000009`)

Toggle "đã kiểm": nếu chưa kiểm → set `verified_*` với người + note; nếu đã kiểm → bỏ kiểm (chỉ chủ kiểm hoặc super admin). Caller phải có quyền xem phiếu (`is_super_admin`/`is_admin`/`can_access_building`/`is_account_shared_with_me`). Độc lập với `approval_status`.

> **Lệch với policy SELECT hiện tại**: check quyền trong RPC **thiếu nhánh `is_account_owner`** — policy `income_expenses_select_fund_member` (`20260601000001`, ra đời SAU RPC này) cho **chủ sổ** thấy phiếu ở toà ngoài RBAC, nhưng họ gọi verify sẽ bị `RAISE 'Không có quyền xem phiếu này'`.
>
> **Giới hạn UI**: nút "đánh dấu đã kiểm" + [IncomeExpenseVerifyDialog](src/components/income-expenses/IncomeExpenseVerifyDialog.tsx) **chỉ có ở desktop** — layout mobile của trang Thu chi không render dialog này (list mobile chỉ có `onView`).

### 4.8 Bổ sung chứng từ / ghi chú — chỉ thêm nội dung mới

Ở danh sách hoặc chi tiết phiếu, bấm biểu tượng **tài liệu có dấu cộng** — **Bổ sung chứng từ / ghi chú**. Admin cũng có nút này, tách khỏi biểu tượng bút **Sửa phiếu**.

- **Nội dung đã có:** ghi chú chỉ đọc; ảnh bấm để xem lớn, không có nút xoá.
- **Ảnh / chứng từ bổ sung:** chọn, kéo thả hoặc dán ảnh mới. Mỗi lần tối đa 20 tệp JPG, PNG, PDF. Ảnh tự nén trước khi tải (ảnh gốc tối đa 25MB, sau nén tối đa 5MB); PDF tối đa 5MB.
- **Ghi chú bổ sung:** nhập ở ô riêng. Có thể chỉ thêm ghi chú hoặc chỉ thêm ảnh; bấm **Lưu bổ sung**.
- Sau khi lưu, phần mới hiện dưới phần cũ, giữ xuống dòng và ghi **Người bổ sung: tên · ngày giờ**. Lần chỉ thêm ảnh cũng ghi rõ người bổ sung. Nội dung bổ sung đã lưu không sửa/xoá được.

Thao tác dùng được ở mọi trạng thái phiếu (chưa chi, đã chi, đã thu, đã huỷ) hoặc khi phiếu thuộc kỳ đã chốt, bao gồm phiếu bỏ/hoàn cọc. Người dùng vẫn cần quyền xem và bổ sung vào đúng phiếu; ảnh của phiếu hạn chế được bảo vệ theo quyền xem phiếu. Không thay đổi số tiền, sổ quỹ, ngày phiếu hoặc trạng thái. Ảnh bổ sung là một ảnh của phiếu: phiếu Chưa chi có ảnh rồi thì lúc bấm Chi không phải thêm nữa.

Phần bổ sung lưu riêng qua `append_income_expense_supplement_v1` trong `income_expense_supplements`, không cập nhật phiếu gốc. Ghi chú gốc còn được một số nghiệp vụ dùng để nhận diện giao dịch, nên được giữ nguyên từng nội dung. Các màn xem, bản in và ảnh hoàn cọc ghép thêm phần bổ sung khi hiển thị. Luồng ghi sổ vẫn dùng RPC `annotate_income_expense_v1` để thêm hoặc gỡ ảnh trước khi ghi sổ. Màn bổ sung không có ô đổi sổ quỹ.

### 4.9 RLS & hàm phân quyền sổ (migration `20260516000005`, `20260601000001`)

- `is_account_owner(p_account_id)` / `is_account_shared_with_me(p_account_id)`: 2 helper SECURITY DEFINER phá đệ quy RLS giữa `accounts` ↔ `account_shared_users`.
- Policy `income_expenses_select_fund_member` (`20260601000001`): **chủ sổ + người được chia sẻ thấy MỌI phiếu của sổ** (phủ cả `account_id`, `change_account_id`, `rounding_account_id`), bất kể RBAC toà nhà → để danh sách khớp số dư (view bỏ qua RLS). Đây là chủ ý: số dư có thể "rộng" hơn quyền toà nhà. (Lưu ý: chủ sổ thấy phiếu qua nhánh này nhưng KHÔNG verify được — §4.7; và ô lọc sổ quỹ không OR `rounding_account_id` — §5.1.)
- **Người lập luôn thấy phiếu của mình** (policy `income_expenses_select_maker`, 25/12/2026): phiếu Chưa chi để trống sổ nên đường xem theo sổ quỹ không thấy nó. Các lớp RESTRICTIVE (công ty, hạng mục hạn chế) vẫn áp lên trên.
- Toàn cảnh stack policy trên `income_expenses`/`income_expense_items` (`20260527000054` + additive): **SELECT** = `is_super_admin` OR `is_admin` OR `can_access_building(building_id)`; **INSERT/UPDATE/DELETE** = `is_super_admin` OR `can_do_on_building('income_expenses', create/edit/delete, building_id)` — **UPDATE không kiểm `approval_status`** (phiếu APPROVED không bất biến ở tầng DB, xem §5.1 #2). Additive: `*_all_buildings` (chỉ phiếu `user_id = auth.uid()` + cờ all_buildings, §4.13), `select_fund_member` (theo SỔ QUỸ, ở trên), `income_expenses_insert_shared` (`20260516000005`, được GIỮ khi dọn legacy — người được chia sẻ sổ INSERT phiếu của mình lên sổ đó: `user_id = auth.uid()` + `is_account_shared_with_me(account_id)`), và `income_expenses_select_shareholder` (`20260603000001` — cổ đông thấy phiếu gắn `shareholder_id` của mình). **Trên các policy permissive này còn 1 lớp RESTRICTIVE** (AND với TẤT CẢ, kể cả admin_all): ẩn phiếu/item thuộc hạng mục HẠN CHẾ với người thiếu quyền — xem §4.15. (Đợt tối ưu 2026-07-02 đã wrap các hàm trong policy thành `(SELECT fn())` initplan — không đổi ngữ nghĩa.)

### 4.10 Tiền thối & làm tròn (migration `20260512000001`, `20260527000061`)

- `change_amount`/`change_account_id`: số thối lại khách khi thu tiền mặt — **đã NET trong phiếu Thu** (`total_amount` là số ròng), sổ X Thối chỉ là ledger audit, không trừ tiền thật.
- `rounding_amount`/`rounding_account_id`: tiền thiếu < 10.000đ được "tha" → hoá đơn vẫn `PAID` (`recompute_invoice_for_id` coi residual < 10K là đủ, `paid_amount` giữ số thực thu). Sổ "Làm tròn tiền thiếu" gom log; tạo DUY NHẤT 1 sổ thuộc owner chính, staff dùng chung qua RLS.

### 4.11 Seed loại hoa hồng (migration `20260510000021`)

`seed_commission_expense_types(p_user_id)`: tạo 2 loại chi "Hoa hồng môi giới" + "Thưởng nóng Sale" cho user (idempotent). Trigger `on_auth_user_created_seed_commission_types` auto-seed khi user mới signup.

### 4.12 Gạch nợ qua hoá đơn — `settle_previous_debt_sources` (migration `20260527000051`)

> Lưu ý phân biệt: đây là trigger trên **`invoices`** (nợ cũ `previous_debt_sources`), khác với `auto_debt_config` (đối soát chuyển khoản). Khi hoá đơn chuyển `PAID`: với mỗi source `type=invoice` → mark hoá đơn nguồn `PAID`; `type=deposit` → cộng `contracts.deposit_paid`. Liên quan domain Hoá đơn/HĐ, nêu ở đây vì cùng họ "debt".

### 4.13 Quyền "Mọi toà nhà" — `income_expenses.all_buildings` (migration `20260603000002` + thu hẹp `...003`)

Cấp cho staff (vd kế toán) khả năng **ghi thu chi cho MỌI toà của owner**, CHỈ trong phạm vi module Thu chi — toà/phòng ở các module khác (HĐ, cư dân, hoá đơn…) vẫn khoá theo toà quản lý.

- **Cờ quyền** nằm trong JSONB permissions (role hoặc per-staff): `{"income_expenses": {"all_buildings": true}}`.
- **2 helper SECURITY DEFINER**: `ie_all_buildings_scope(building)` (cờ all_buildings + building thuộc owner của caller — per-owner, staff đa-owner không bị lộ toà của owner khác) và `can_ie_all_buildings(action, building)` (như trên + có quyền `{action}` create/edit/delete).
- **8 policy ADDITIVE** trên `income_expenses` + `income_expense_items` (OR-merge với RBAC cũ). **Đã thu hẹp** ở `20260603000003`: mọi policy all_buildings đều thêm điều kiện **`user_id = auth.uid()`** — staff chỉ thấy/sửa được phiếu xuyên toà **do chính mình tạo** (đủ cho `.insert().select()` = RETURNING + sửa phiếu mình); KHÔNG mở quyền xem/sửa phiếu của người khác. Phiếu ở toà quản lý vẫn đầy đủ qua RBAC cũ.
- **2 RPC SECURITY DEFINER cấp dropdown TOÀ/PHÒNG riêng cho form thu chi**: `ie_form_buildings()` (kèm cờ `managed` — toà quản lý, FE xếp lên đầu) và `ie_form_rooms(_building_id)` (`NULL` → mọi phòng caller được chọn, dùng cho ô nhập nhanh). Hai RPC **không đụng** `buildings_select_rbac`/`rooms_select_rbac` → phạm vi "thấy mọi toà" gói gọn trong form. Revoke anon, chỉ authenticated gọi được.
- **FE**: hook [useIncomeExpenseFormScope](src/hooks/useIncomeExpenseFormScope.ts) (`useIncomeExpenseFormBuildings`/`useIncomeExpenseFormRooms`) dùng cho [IncomeExpenseForm](src/components/income-expenses/IncomeExpenseForm.tsx), [IncomeExpenseBatchForm](src/components/income-expenses/IncomeExpenseBatchForm.tsx), [IncomeExpenseQuickCreateDialog](src/components/income-expenses/IncomeExpenseQuickCreateDialog.tsx).
- **Ô lọc & list KHÔNG nới**: filter toà/phòng của trang Thu chi vẫn dùng `useBuildings`/`useRooms` (RLS thường) → staff all_buildings **không thấy** toà mở rộng trong ô lọc; list hiện phiếu xuyên toà (phiếu mình tạo) nhưng **tên toà hiển thị "—"** vì join `buildings` bị RLS chặn trả null. Đây là by-design.
- Import Excel cũng map toà qua `useBuildings` (RLS thường) — không qua RPC all_buildings.

### 4.14 RPC `ensure_room_deposit_type` (⚠️ WIP — migration `20260608100000` chưa commit)

SECURITY DEFINER get-or-create loại thu **"Tiền cọc"** của chính caller (tái dùng helper `_termination_ensure_type`) rồi **ép `is_deposit = TRUE`** — vì FE chỉ đọc `is_deposit` (set DB-side), `useCreateIncomeExpenseType` không bật được cờ này. Phục vụ "Tạo cọc nhanh" ([QuickDepositModal](src/pages/phong-trong/QuickDepositModal.tsx), untracked) ở trang công khai Phòng trống `/r/:token`: phiếu cọc tạo ra kích `recompute_room_reservation` → `rooms.status = RESERVED`. Revoke anon, chỉ authenticated. Khi commit cần cập nhật mục §6.

### 4.15 Hạng mục thu/chi HẠN CHẾ — `is_restricted` (migration `20260613000000`)

Ẩn hạng mục nhạy cảm (vd "Quản Lý") khỏi nhân viên thường — **chặn THẬT ở DB (RLS), không chỉ ẩn UI**. Cơ chế 3 tầng:

1. Cờ `income_expense_types.is_restricted` (chủ bật/tắt từng hạng mục).
2. Cột suy diễn `income_expenses.has_restricted_item` (trigger maintain, tính chung trong `recompute_ie_business_result` §4.5; đổi cờ trên 1 hạng mục → trigger `ie_type_restricted_recompute` recompute set-based mọi phiếu đang dùng nó).
3. 2 quyền JSONB module `income_expenses`: **`restricted_create`** (thấy & chọn hạng mục hạn chế khi TẠO phiếu) và **`restricted_view`** (thấy & sửa PHIẾU hạn chế trong bảng) + **RLS RESTRICTIVE** (AND lên mọi policy permissive) trên cả 3 bảng: `income_expenses` (SELECT/UPDATE/DELETE: `has_restricted_item=false OR user_id=auth.uid() OR can_view_restricted_ie()`), `income_expense_items` (theo phiếu cha qua helper `ie_item_restricted_visible` — né đệ quy RLS; INSERT chặn gắn item hạn chế nếu thiếu `can_create_restricted_ie()`), `income_expense_types` (ẩn khỏi picker nếu không có A/B/không phải người tạo).

Helper `can_view_restricted_ie()`/`can_create_restricted_ie()` PHẢI trả true cho super_admin/admin (vì RESTRICTIVE AND cả policy admin); người tạo luôn thấy phiếu của mình. Đã bật trên prod cho hạng mục "Quản Lý".

**Người giữ tiền của sổ thấy mọi phiếu trong sổ đó** (migration `20261031120230`, chủ chốt 31/10/2026). Hai policy SELECT hạn chế có thêm một nhánh: phiếu có sổ chính, sổ thối hoặc sổ làm tròn thuộc `app_private.my_custodian_cashbook_ids_v1()` (possession `CUSTODIAN` còn hiệu lực, membership ACTIVE). Dòng phiếu đi theo phiếu cha qua `app_private.ie_in_my_custodian_cashbook_v1(uuid)`. Lý do: sổ cái (trang Sổ quỹ) vốn cho người giữ tiền đọc hết, nên trước đây số dư sổ đã trừ phiếu lương còn màn Thu chi thì thiếu phiếu đó. Người chỉ được xem sổ (`KNOWER`), `OPERATOR`, chủ sổ không giữ tiền và người nhận lương không được thấy thêm. Migration chỉ đổi policy SELECT; bốn policy UPDATE/DELETE hạn chế và `ie_item_restricted_visible` giữ nguyên.

Thao tác trên phiếu hạn chế người giữ tiền vừa thấy: chủ chốt 31/10/2026 giữ **theo quyền sẵn có**, không khoá thêm. Các RPC ghi là SECURITY DEFINER, mỗi RPC tự xét quyền:

| Thao tác | Người giữ tiền làm được khi | Xét cờ hạn chế |
|---|---|---|
| Đã kiểm (`verify_income_expense_v1`, bản cũ `verify_income_expense`) | có toà của phiếu hoặc possession ở sổ | Không |
| Chi (`thu_chi_chi_v1`) | giữ tiền đúng sổ, có ảnh | Không |
| Hoàn tác (`thu_chi_hoan_tac_v1`) | giữ tiền đúng sổ, và có `income_expenses.reverse` ở toà (vai Quản Lý Tòa hiện có) hoặc chính mình đã bấm Chi | Không |
| Thu một phiếu thu đang chờ | giữ tiền đúng sổ và có `income_expenses.approve` ở toà (vai Quản Lý Tòa hiện không có) | Không |
| Huỷ, Sửa (kể cả phiếu đã vào sổ), Chú thích, Bổ sung chứng từ, Dừng lặp | — | Có: vẫn chặn |

Các đường đọc khác vẫn theo luật cũ (ẩn hoặc che phiếu hạn chế với người giữ tiền không có `restricted_view`): danh sách phiếu khoá kỳ lợi nhuận (`profit_post_lock_vouchers_v1`, che mã và tên), `cash_flow_external_rows_v1`, `copilot_income_expense_search_v1` / `copilot_report_daily_cashbook_v1`, ô ghi nhanh (`ie_expense_vouchers_v1`), ô chọn và bộ lọc hạng mục (`income_expense_types_restricted_select`) và đường đọc của Hermes.

> ⚠️ **CAVEAT**: các RPC báo cáo P&L (`fa_*`, `monthly_building_profit`…) là SECURITY DEFINER **không lọc `has_restricted_item`** → số liệu phiếu hạn chế **vẫn lộ trong con số tổng** của báo cáo Lợi nhuận/Phân tích tài chính. "Ẩn thật" chỉ áp cho danh sách/tổng trang Thu chi.

### 4.16 Hạng mục "đặc biệt" ẩn khỏi báo cáo — `hide_in_report` (migration `20260627000002`)

Cờ `income_expense_types.hide_in_report` — khác hẳn `is_restricted`: **không đụng quyền/RLS**, chỉ là tuỳ chọn hiển thị FE. Dùng cho hạng mục kiểu "Tiền nhà" (trả chủ nhà) mà chủ không muốn thấy dòng trong báo cáo Phân bổ lợi nhuận:

- Toggle **"Ẩn hạng mục đặc biệt"** nằm trong popover **Cột** của trang Phân bổ LN ([ProfitDistributionReport](src/pages/reports/finance/ProfitDistributionReport.tsx), lưu per-user qua `useUiPrefBool("pd_hideSpecialTypes")`).
- **CHỈ ẩn DÒNG, giữ nguyên số TỔNG** (tổng thu/chi/LN không đổi — tránh hiểu nhầm "mất tiền").
- Khớp dòng theo **`type_id` HOẶC tên hạng mục** (DB có nhiều row trùng tên giữa các user — vd 2 "Tiền nhà").
- Bật/tắt cờ trên từng hạng mục: form inline ở [IncomeExpenseTypesPage](src/pages/settings/IncomeExpenseTypesPage.tsx) (checkbox trong `IncomeExpenseTypeForm` + `EditIncomeExpenseTypeDialog`).

### 4.17 Bàn giao tiền mặt — `create_cash_handover` / `confirm_cash_handover`

Tiến hoá qua 4 đợt: `20260610130000` (phiên 2 bước xác nhận) → `20260613100000` (batch) → **`20260619000001` gộp về 1 PHIẾU/bên** → **`20260701120000` NET-SWEEP** (bàn giao theo số dư ròng, e2b8c76).

**Luồng**: người giao chọn phiếu chưa bàn giao trong 1 sổ → `create_cash_handover(receiver, voucher_ids, note)` tạo phiên `PENDING` + snapshot `cash_handover_items` + gắn `income_expenses.handover_id` (guard `ie_handover_guard` chặn sửa/xoá/hoàn tác phiếu gốc) → người nhận đếm tiền theo danh sách → `confirm_cash_handover(handover_id, to_account_id?)` chuyển `CONFIRMED`. Huỷ cần **cả 2 bên** (1 bên yêu cầu, bên kia xác nhận — `confirm_cancel_handover` đảo cặp phiếu chuyển).

**Khi confirm** (từ `20260619000001`): tạo **ĐÚNG 1 phiếu CHI tổng** (sổ người giao) + **1 phiếu THU tổng** (sổ người nhận), mỗi phiếu mang **N hạng mục = N phiếu gốc** (loại thu/chi "Bàn giao tiền mặt"/"Nhận bàn giao tiền mặt", ngoài KQKD `business_result_accounting=FALSE`, toà = toà ảo Chung). Số dư: sổ giao về 0 (phiếu gốc +Σ, phiếu chuyển −Σ), sổ nhận +Σ; doanh thu chỉ đếm 1 lần ở phiếu gốc. Sổ nhận: truyền vào (phải của receiver) hoặc fallback sổ `"…Thu"` của receiver **ưu tiên `is_default`**.

- **NET-SWEEP** (`20260701120000`): 1 phiên gộp được **cả phiếu THU lẫn phiếu CHI** chưa bàn giao trong sổ — quản lý vừa thu vừa chi thì tiền thực cầm = số dư ròng (`total_amount = gross − expense`; mô hình cũ bó gross làm sổ âm). Phiếu chuyển mang **1 hạng mục GỘP = net** (CHECK `unit_price>=0` chặn item âm — chi tiết nằm ở notes + `cash_handover_items`). Kèm nới guard: được **nộp tiền cho CHỦ** (receiver ∈ super_admins) dù không cùng đội (`same_team`).
- **Chọn SỔ NGUỒN** (f1208e9): HandoverSheet cho chọn sổ muốn bàn giao (mặc định sổ "…Thu"; chọn được sổ ngân hàng "TK…" → **bật bàn giao chuyển khoản**, vd TKHIEP → TK939 của chủ — điều kiện: sổ nguồn phải đổi chủ về người giao, xem ghi chú 2026-07-01 đổi chủ TKHIEP sang NATHAN).
- **GOTCHA thứ tự trong `confirm_cash_handover`**: phải **gắn `handover_transfer_id` SAU khi nạp xong hạng mục** — trigger `auto_recalc_total_amount` cập nhật `total_amount` sau MỖI item, nếu phiếu đã bị `ie_handover_guard` khoá (`handover_transfer_id NOT NULL`) thì việc đổi total bị chặn `[HANDOVER_LOCKED]`.
- Phân biệt 2 cột đánh dấu: phiếu GỐC mang `handover_id` (khoá cứng); phiếu CHUYỂN mang `handover_transfer_id` — guard vẫn **cho phiếu THU chuyển đổi `handover_id`** để bàn giao tiếp lên cấp trên (chain); KHÔNG set `transfer_income_id` legacy vì sẽ chặn chain.

FE: [useCashHandovers](src/hooks/useCashHandovers.ts) + [HandoverSheet](src/components/thu-tien/HandoverSheet.tsx) (3 tab Bàn giao / Phiên chờ / Lịch sử — trong trang `/thu-tien`, §5.10).

### 4.18 Khôi phục phiếu đã huỷ + nhật ký thao tác (migration `20260630000004`, commit 0af18f1)

- `restore_income_expense(p_id)` (SECURITY DEFINER): **CHỈ super admin**. Phiếu CHI bằng tiền về **Chưa chi**, sổ quỹ chưa đổi cho tới khi bấm Chi (25/12/2026, công tắc §4.2.1); phiếu khác từ `CANCELLED` về `APPROVED`; nếu là phiếu THU mirror hoá đơn đã mất payment (huỷ phiếu xoá payment — §5.1 #4) → **tạo lại payment** (chặn trùng) để hoá đơn trở lại đã thu. Phiếu gắn bảng lương, phiên bàn giao hoặc chia lợi nhuận thì **không khôi phục riêng**, lập lại từ trang của nó. Ghi nhật ký `RESTORED`.
- `log_income_expense_action(p_id, action, note)`: helper ghi nhật ký cho luồng cũ; `thu_chi_huy_v1` và RPC restore tự ghi trong cùng giao dịch.
- `get_income_expense_history(p_id)`: đọc nhật ký 1 phiếu (SECURITY DEFINER, né RLS).
- UI: nút "Khôi phục phiếu (Super Admin)" trên phiếu CANCELLED mà máy chủ còn nhận (không phải `CANCELLED_AFTER_POSTING`, không gắn bảng lương, bàn giao, chia lợi nhuận) + khối "Nhật ký thao tác" trong [IncomeExpenseDetailDialog](src/components/income-expenses/IncomeExpenseDetailDialog.tsx) (có cả bản mobile `IncomeExpenseDetailMobile`).

### 4.19 Trả lương tự gạch nợ tiền phòng — cấn trừ vào lương (commit 9a06751)

Trong module Bảng lương quản lý (trang `/finance/salary` — chi tiết ở [17-luong-thuong.md](17-luong-thuong.md)): nhân viên ở phòng của hệ thống, khi trả lương có thể khấu trừ hoá đơn tiền phòng. Từ 25/12/2026 cả ba bước dưới nằm trong một giao dịch của `thu_chi_tra_luong_v1`; huỷ phiếu lương thì phiếu thu tiền phòng huỷ theo, hoá đơn nợ lại:

- Phiếu **CHI lương** (toà ảo Chung, `business_result_accounting=false`, gắn `salary_staff_id`) **TÁCH 2 dòng**: "Tiền thực nhận" + "Tiền phòng (khấu trừ) · HĐ …" ⇒ tổng phiếu chi = gross.
- Đồng thời tạo **1 payment `method='CT'`** (đọc lại `remaining_amount` tươi, cap ≤ còn nợ) đánh dấu hoá đơn phòng ĐÃ THU + **1 phiếu THU mirror** vào **CÙNG sổ quỹ** (`user_id` = chủ hoá đơn để khớp RLS, mirror pattern `useBulkRecordPayment`).
- Kết quả: sổ quỹ net = đúng tiền thực nhận (chi gross − thu tiền phòng); `salary_monthly.paid` chỉ cộng tiền thực nhận.

---

### 4.20 Bộ máy chi theo cam kết + sổ tiêu (migration `20260926082454` → `…170000`, 26/09/2026)

> Từ 25/12/2026 (công tắc `thu_chi.mot_duong.v1` bật, §4.2.1) bộ máy này **không còn giữ phiếu ở chờ duyệt**: mọi phiếu chi sinh ở Chưa chi, kết quả so cam kết / trần chỉ thành cảnh báo `VUOT_MUC` lúc chi (§4.2.5). Sổ cam kết và sổ tiêu vẫn chạy như dưới. Công tắc tắt thì bộ máy quyết như cũ.

- **Sổ cam kết** `app_private.spend_commitments`: chủ ký trước số tiền cho (toà × hạng mục × tháng);
  khởi tạo 12 tháng từ 10/2026 theo mức phí cố định chủ đã khai. Sửa qua `set_spend_commitment_v1` (chủ /
  super admin); tháng đã có khoản tiêu thì từ chối (không hồi tố).
- **Sổ tiêu** `app_private.spend_commitment_draws`: trigger `z60_spend_ledger_*` trên
  `income_expense_items` / `income_expenses` / `income_expense_types` đồng bộ theo TRẠNG THÁI —
  Chưa chi (`UNAPPROVED`) ⇒ `HOLD`, Đã chi (`APPROVED`) ⇒ `DRAW`, huỷ/xoá/đổi toà-kỳ-hạng mục ⇒ `RELEASE`. Phủ mọi đường ghi
  (form, Thanh toán, định kỳ, compat, chi, hoàn tác, huỷ, sửa phiếu). Khoá advisory theo bucket.
  `còn lại = cam kết − Σ(HOLD + DRAW)`.
- **Bóng lúc sinh**: constraint trigger deferred `zz_spend_shadow_birth` ghi `app_private.spend_decisions`
  ở COMMIT của transaction sinh phiếu (thực tế vs máy quyết + facts). Cổng writer chốt kết quả cho từng
  phiếu qua trigger `z59_spend_capture_gate`.
- **Luật trên hạng mục**: cột `income_expense_types.fee_category` (khoá phí, duy nhất theo org) +
  `spend_mode`; guard `zz_ie_type_rule_columns_guard` chỉ cho chủ công ty / super admin sửa khi ghi trực
  tiếp từ client (hàm hệ thống đi như cũ).
- **Cờ**: `spend.engine.v1` (OFF/SHADOW/ON) và `spend.cashbook_chi.v1` (G6 — người lập phải giữ sổ để
  chi; SHADOW chỉ cảnh báo). **Cả hai = `ON` từ 27/09/2026** (migration `20260926172614`, chủ bỏ kỳ chạy
  thử); công tắc theo bucket ở `app_private.spend_policy_switches`. Hậu kiểm:
  `app_private.spend_ledger_audit_v1()` phải trả 0 lệch.
- **Hạng mục công an = tiền công an**, không gồm làm tạm trú: `fee_type_matches('cong_an', …)` loại dòng
  có chữ "tạm trú" (27/09/2026).
- Màn chủ: `/settings/finance/cam-ket-chi`.

### 4.21 Danh mục chi chuẩn (migration `20261003151606` → `…151608` → `20261003152559`, 03/10/2026)

Trước 03/10 quản lý gõ hạng mục chi tự do ⇒ 77 hạng mục chi ở iHome, nhiều mục trùng nghĩa ("vệ sinh máy lạnh", "sửa máy lạnh", "Bảo trì điều hoà"…). Rà toàn bộ phiếu chi thật, chủ duyệt bộ **39 hạng mục có `rule_key`** (31 mục quản lý chọn được ở iHome); org DEMO nhận cùng bộ.

- **Không đụng phiếu cũ.** Mục cũ trùng nghĩa được **lưu trữ + gộp** (`archived_at`, `merged_into_id` trỏ mục gốc, gộp đúng MỘT bậc — trigger `a02_ie_type_merge_one_level`), không đổi `income_expense_type_id` hay nhãn KQKD của bất kỳ dòng phiếu nào. Đổi tên chỉ khi không đụng tên mà mã máy chủ tra theo tên (hoa hồng, tiền cọc, "vệ sinh máy lạnh"/"Vệ sinh máy giặt" của lô bảo trì `/thanh-toan` — hai mục này `manual_hidden` + trỏ gốc "Điện lạnh", không lưu trữ). Nhóm "HOA HỒNG" giữ nguyên (lương nhận hoa hồng theo nhóm).
- **Báo cáo cộng gộp.** `fa_type_breakdown` (Phân tích tài chính theo ngày phiếu, cả `business_performance_category_breakdown_v1`) và `copilot_report_expense_ratio_v1` cộng dòng theo `COALESCE(merged_into_id, id)` (`public.ie_type_report_root_v1`) ⇒ mục cũ và mục gốc ra một dòng. Tổng tiền không đổi (đo trên TEST: 77 → 38 dòng hạng mục chi, tổng khớp). **`fa_accrual_allocations` cố ý KHÔNG gộp**: nó là nguồn của chốt lợi nhuận (`_profit_close_preview_core_v2` đọc `type_id/type_name/category` của nó; review độc lập lo gộp ở đây làm tháng chốt mới "lệch nguồn" — thử trên TEST 04/10 không tái hiện được, vẫn giữ nguyên cho chắc); khối kiểm cuối migration `20261003152559` chặn ai đó gộp lại. Hệ quả: cùng màn Hiệu quả kinh doanh / Phân tích tài chính, chế độ "theo ngày phiếu" hiện mục cũ gộp vào mục gốc, còn chế độ "phân kỳ" (`fa_type_breakdown_accrual`) tách hai dòng. Bốn mục gốc mới chèn (Điện lạnh; Camera, wifi, cửa vân tay; Dụng cụ, đồ nghề; Diệt côn trùng, hoá chất) chưa có vai báo cáo tài chính ⇒ báo cáo hoà vốn xếp phiếu mới của chúng vào `unmapped_amount` tới khi chủ gán vai. Bản phân kỳ và báo cáo phía trình duyệt (Phân bổ lợi nhuận) vì thế còn hiện mục cũ và mục gốc thành hai dòng. Lưu ý: `source_hash` chứa cả tên + nhóm hạng mục, nên đổi tên/nhóm một hạng mục làm các tháng ĐÃ chốt có dòng của nó không còn "hiện hành" — đo 04/10/2026 production đã sẵn 0/30 tháng LOCKED hiện hành (18 đánh dấu stale, 12 lệch mã băm) từ trước bản này. Chỉ đường CLOSE/RECLOSE ghi lại `source_hash` (tính theo tên/nhóm hiện tại) ⇒ muốn chốt lại các tháng thì làm SAU khi áp migration này; về sau đổi tên/nhóm ở trang Loại thu chi cũng có hệ quả này (lưu trữ, gộp, từ khoá thì không — không nằm trong mã băm).
- **Ai tạo/sửa hạng mục.** Chỉ superadmin + chủ công ty (policy RESTRICTIVE §2.3; cột `internal_transfer`/`merged_into_id` còn được trigger `ie_type_rule_columns_guard` gác thêm). Quản lý chỉ chọn trong danh sách.
- **Ô chọn tay** (Thu chi, phiếu nhanh, nhập Excel, ô ghi nhanh) chỉ hiện mục chưa lưu trữ, không `system_only`, không `manual_hidden` (hàm chung `isPickableIeType` ở [ieTypeCatalog.ts](src/lib/ieTypeCatalog.ts)); phiếu cũ đang dùng mục đã lưu trữ vẫn hiện đúng tên khi sửa. Xếp theo `sort_order` rồi tên.
- **Hoa hồng / thưởng sale không lập tay ở Thu chi.** `ie_compat_insert_v2` (đường dự phòng khi `create_income_expense_v1` trả 0A000) nay từ chối hạng mục CHI `system_only` ở nhánh thường — lỗi 42501, HINT `ie_system_only_manual_blocked`, trang báo câu dễ hiểu. Năm đường lập hoa hồng hiện có (popup sau ký hợp đồng, "Tạo phiếu hoa hồng", "Tạo lại" ở Cần rà soát, ô thưởng ở form cọc, hỗ trợ tiền thuê/chuyển nhượng môi giới) ghi thẳng, không qua hàm này ⇒ giữ nguyên. `create_income_expense_v2` (không trang nào gọi, nhận nhãn KQKD bất kỳ) bị REVOKE khỏi `authenticated`.
- **HHMG** giữ riêng: hạng mục hạn chế (§4.15), chỉ chủ công ty + superadmin (và người được cấp `restricted_create`), không có trong ô ghi nhanh.
- **Chuyển tiền nội bộ** (`noi_bo`) và **Chia lợi nhuận cổ đông** mang `internal_transfer`: trigger `set_ie_item_accounting_class` ép dòng MỚI (hoặc dòng đổi sang hạng mục này) thành `INTERNAL` — không vào KQKD. Phiếu cũ giữ nguyên nhãn (chủ chốt phương án B: không sửa phiếu bàn giao cũ).
- `guard_reservation_deposit_type_v1` cho phép đổi các cột hiển thị/quản lý mới trên hạng mục cọc giữ chỗ đã dùng; `internal_transfer` vẫn bị chặn như mọi cột "bản chất".

## 5. Quy trình theo từng trang

### 5.1 `/income-expense` — Thu chi (trang chính)

File: [IncomeExpensePage.tsx](src/pages/payments/IncomeExpensePage.tsx). Mục đích: danh sách + lập/sửa phiếu, **Chi, Hoàn tác, Huỷ, Sửa mọi loại phiếu** (gồm lương, hoa hồng, trả phòng, cọc, hoá đơn, lợi nhuận), thống kê tổng thu/chi/chênh lệch, phiếu tổng, sinh phiếu lặp.

**Dữ liệu hiển thị**: `useIncomeExpenses` (list phiếu lẻ), `useIncomeExpenseBatches` (phiếu tổng), `useIncomeExpenseStats` (3 card). Toolbar có 2 view mode: "Phiếu lẻ" / "Phiếu tổng".

**Deep-link**: trang nhận query `?account_id=xxx` (từ trang Sổ quỹ → "xem thu chi") → preload filter sổ quỹ rồi xoá query khỏi URL (`replace: true`) — filter chip vẫn hiển thị. `/approvals` (màn Chờ duyệt đã bỏ 25/11/2026) chuyển về `/income-expense?approval_status=CHUA_CHI`; đường dẫn và bộ lọc lưu từ trước (`UNAPPROVED`, `APPROVED_UNPOSTED`, `REVERSED`, `layer=PENDING`) được `chuanHoaTrangThai` đưa về **Chưa chi**.

**Thẻ trạng thái** ([boLoc.ts](src/lib/thuChi/boLoc.ts)): Tất cả / Chưa chi (kèm số đếm) / Đã chi / Đã thu / Đã huỷ. Phiếu gắn sổ ảo (`accounts.is_virtual`, cột `phieu_noi_bo`) không nằm trong trang này; xem ở hồ sơ gốc (hợp đồng, thanh lý, lương) hoặc mở thẳng bằng đường dẫn. Danh sách, số đếm và ô tổng cùng đọc view `phieu_thu_chi_v1` (chỉ phiếu của công ty mình, kể cả với super admin), theo **ngày tiền vào sổ** (`ngay_tien`; phiếu chưa vào sổ thì là ngày phiếu). Màn chi tiết, phiếu tổng và bản in thêm dòng ngày tiền khi khác ngày phiếu. Ô tổng bỏ tiền chuyển giữa hai sổ của mình (`phieu_chuyen_so_v1`) nên khớp báo cáo Dòng tiền, trừ khi lọc riêng một sổ, một hạng mục hoặc một nhóm nguồn. Chọn Chưa chi thì tự bỏ lọc phiếu thu và lọc sổ quỹ, vì phiếu chưa chi chưa có sổ.

**Filter** (`IncomeExpenseFiltersBar` desktop / `IncomeExpenseFilterPanel` drawer): toà/phòng, sổ quỹ (không có sổ ảo), type, khoảng `ngay_tien`, trạng thái (đúng danh sách của hàng thẻ; mặc định Tất cả = `ALL_ACTIVE`, ẩn phiếu đã huỷ), loại hạng mục thu/chi (expand sibling), **Nhóm (Loại) hạng mục** (`type_category`), người tạo, `verified_status`, **kỳ áp dụng theo tháng** (`period_start/end_month` → overlap với item start/end), `amount_target`. Chi tiết:

- **Bộ lọc + search + viewMode GIỮ QUA F5** (commit 7fd2d3f): state qua `usePersistedState` sessionStorage key `"flt:income-expense:*"` — quy ước chung toàn app.
- **Toà = `BuildingFilterSelect`** (commit 3c3b7fa — ô lọc toà **phẳng, ĐƠN-chọn** toàn app, thay `BuildingMultiSelect` nhóm-theo-khu trước đó): state vẫn giữ shape mảng `filters.building_ids` nhưng chỉ 0/1 phần tử → hook `.in('building_id', ids)`. Nguồn toà của bar/panel/chips vẫn theo RLS thường — staff all_buildings KHÔNG thấy toà mở rộng ở đây (xem §4.13). `building_ids` nằm trong queryKey của `useIncomeExpenses` list/stats/batches; chip filter ([IncomeExpenseFilterChips](src/components/income-expenses/IncomeExpenseFilterChips.tsx)) hiện thẳng tên toà đã chọn. (`BuildingMultiSelect` chỉ còn cho scope/cấu hình, không dùng ở ô LỌC.)
- **Nhóm (Loại) hạng mục** (commit 2f0e6e9): lọc phiếu theo `income_expense_types.category` (vd "Lương", "Chia lợi nhuận") — lấy phiếu có ≥1 item thuộc hạng mục trong nhóm, match trực tiếp chuỗi category mọi user (không cần expand sibling); đi kèm ô Hạng mục thu/chi thì **GIAO** (phiếu vừa khớp hạng mục vừa thuộc nhóm). Dùng chung `_itemTypeFilter` inner-join trong [useIncomeExpenses](src/hooks/useIncomeExpenses.ts); dropdown SearchableSelect ở cả thanh lọc desktop lẫn drawer.
- **Phòng lọc gộp theo TÊN**: chọn 1 tên phòng → `room_ids` = mọi id phòng cùng tên xuyên toà.
- **Sổ quỹ**: OR `account_id` / `change_account_id` (bắt sổ Thối) — **KHÔNG OR `rounding_account_id`** → chọn sổ "Làm tròn tiền thiếu" ở ô lọc ra rỗng dù policy fund_member cho thấy phiếu; xem log làm tròn phải qua `/finance/refund-log` (§5.4).
- Drawer FilterPanel giữ draft local, chỉ commit khi bấm "Áp dụng".

**Lưu ý 3 card thống kê** ([incomeExpenseStatCards.ts](src/lib/incomeExpenseStatCards.ts)): số lớn chỉ tính tiền **đã vào sổ quỹ**, khớp cách tính tồn quỹ; số trong ngoặc là kết quả nếu chi hết các phiếu Chưa chi đang lọc.

**Ô tìm kiếm thông minh** (`parseSearchInput`): gõ toàn số → lọc theo `total_amount` ±5.000đ; gõ chữ → search **server-side** trên name/code/tenant_name (xem Edge case bên dưới).

**Thao tác chính**:

1. *Tạo phiếu lẻ* → `IncomeExpenseForm` (zod `incomeExpenseFormSchema`) → `useCreateIncomeExpense`: INSERT phiếu (set `repeat_next_date = addCycle(voucher_date, cycle, 1)` nếu có lặp) → INSERT items → trigger tự tính total + code + KQKD. Validate: phiếu thu bắt buộc `account_id`, phiếu chi thì không (để trống thì phiếu nằm ở Chưa chi, §4.2.4), ≥1 item, item có start≤end, nếu chọn chu kỳ mà không vô hạn thì `repeat_count ≥ 1`. Dropdown toà/phòng lấy từ RPC `ie_form_buildings`/`ie_form_rooms` (§4.13). ⚠️ Không transaction: nếu INSERT items lỗi (vd `type_id` của user khác bị policy chặn), phiếu đã insert vẫn tồn tại với `total_amount = 0` (chỉ toast, không cleanup). Chi tiết form:
   - Ô `payer_name` đổi nhãn theo loại phiếu (commit 102c02b): phiếu THU = **"Người gửi"**, phiếu CHI = "Tên người nhận" — luôn cùng dòng với ô Ngày (cả desktop + mobile).
   - **Auto-gắn HĐ**: chọn phòng có đúng 1 HĐ ACTIVE → tự điền `contract_id`. **NGOẠI LỆ phiếu CỌC** (commit 2ebb066): HĐ active đã đóng **ĐỦ cọc** (`deposit_paid ≥ total_deposit`) → mặc định "-- Không gắn HĐ --" (cọc mới gần như chắc của khách KẾ TIẾP — để phiếu cọc mồ côi cho trigger DB tự link khi HĐ mới được tạo; gắn nhầm HĐ cũ làm phồng `deposit_paid` + form HĐ mới báo thiếu cọc — vụ PT2607014). HĐ active còn THIẾU cọc vẫn auto-gắn (thu bổ sung của chính khách đó); giá trị đã auto-gắn được tự gỡ khi user thêm item cọc sau, HĐ do user tự chọn thì tôn trọng. Xem thêm [04-coc-giu-cho.md](04-coc-giu-cho.md).
2. *Sửa phiếu* → `useThuChiSua` ([useThuChiSua.ts](src/hooks/thu-chi/useThuChiSua.ts)) → RPC `thu_chi_sua_v1`. Phiếu Đã chi, Đã thu: §4.2.9. Phiếu Chưa chi, Chờ thu: cửa này chuyển cho `revise_pending_income_expense_v1` (đợt 1 sửa phiếu, 25/09/2026), luật như dưới:
   - **Ai / phiếu nào:** người lập hoặc người có quyền sửa thu chi ở toà (super admin đi thẳng); chỉ phiếu lập tay hoặc hoa hồng / trả khách thanh lý (hai loại sau giữ nguyên hạng mục, cho sửa tiền, sổ, ngày, người nhận, tên, ảnh, ghi chú. Riêng admin còn sửa được kỳ và cờ KQKD của hoa hồng môi giới như trên). Phiếu gắn hoá đơn, chia lợi nhuận, cặp bỏ cọc… sửa ở luồng gốc. Nút bút chì dùng `voucherEditAction` ([incomeExpenseRevision.ts](src/lib/incomeExpenseRevision.ts)), phiếu đã huỷ không sửa được. Phiếu chi không đổi sổ ở form sửa: ô ghi "Sổ quỹ (chọn lúc bấm Chi)".
   - **Form** chỉ gửi ô đã đổi so với ảnh chụp lúc mở (`buildRevisionPatch`), hạng mục chỉ gửi khi đổi; hạng mục chưa ghi kỳ giữ kỳ trống; phiếu chưa có sổ được giữ sổ trống (`incomeExpenseNoAccountFormSchema`).
   - **Lý do ≥ 8 ký tự** khi đổi Thu/Chi, toà, sổ quỹ (từ sổ này sang sổ khác), KQKD, hoặc số/loại/đơn giá/kỳ hạng mục (`requiresRevisionReason`, cùng luật máy chủ).
   - **Chống sửa chồng:** gửi `approval_version` lúc mở; lệch ⇒ `PT409` (HTTP 409), form khoá nút Lưu và bảo mở lại phiếu. Không dùng `40001` cho lỗi này: PostgREST coi 40001 là lỗi tuần tự hoá và tự chạy lại giao dịch mãi (đo trên TEST: treo 125 giây rồi 504, còn giữ khoá org).
   - **Đổi Thu ↔ Chi** cấp **mã mới** đúng tiền tố PT/PC từ bộ đếm chung (`app_private.next_voucher_code_v1`); mã cũ bỏ, không tái dùng.
   - Mỗi lần sửa một dòng `income_expense_revisions` (ai, lúc nào, lý do, ảnh chụp trước/sau) — hộp Chi hiện phiếu đã sửa mấy lần + bảng lúc lập → hiện tại, chi tiết phiếu có "Lịch sử sửa". Kênh cũ `ie_compat_update_pending_v2` chỉ còn tên/ghi chú/ảnh (nối thêm) của phiếu đã vào sổ.
   Để thêm mô tả hoặc ảnh ở mọi trạng thái, dùng nút **Bổ sung chứng từ / ghi chú** (§4.8), có cả với Admin. Nội dung cũ chỉ xem; nội dung mới được lưu riêng kèm người bổ sung và thời gian.
3. *Chi* (phiếu thu: *Thu*) → [IncomeExpensePostingDialog](src/components/income-expenses/IncomeExpensePostingDialog.tsx) → `useThuChiChi` → `thu_chi_chi_v1`. Tick nhiều phiếu Chưa chi rồi bấm **Chi N phiếu** (tối đa 60) → `useThuChiChiNhieu` → `thu_chi_chi_nhieu_v1`. Nút mờ hay sáng theo `thu_chi_thao_tac_v1`, kèm lý do của máy chủ. Luật ở §4.2.4, cảnh báo ở §4.2.5.
4. *Hoàn tác* → `useThuChiHoanTac` → `thu_chi_hoan_tac_v1`; *Huỷ* → `useThuChiHuy` → `thu_chi_huy_v1`: cùng một hộp ([VoucherReasonDialog](src/components/income-expenses/VoucherReasonDialog.tsx)), bắt buộc lý do từ 8 ký tự, nói trước hồ sơ gốc sẽ đổi gì. Mọi phần đổi theo nằm trong một giao dịch của máy chủ (§4.2.6).
5. *Khôi phục phiếu đã huỷ* → nút trên phiếu `CANCELLED` trong DetailDialog (chỉ hiện với super admin) → RPC `restore_income_expense` (§4.18): phiếu chi về Chưa chi, phiếu thu về đã thu + tái tạo payment nếu là phiếu mirror; khối "Nhật ký thao tác" (huỷ/khôi phục) hiển thị trong dialog chi tiết cả desktop lẫn mobile.
6. *Đánh dấu đã kiểm* → `useVerifyIncomeExpense` (RPC toggle) — **chỉ desktop** (§4.7).
7. *Sinh phiếu lặp lại* → `useGenerateRecurringVouchers` (RPC `generate_recurring_vouchers_v2`).
8. *Dừng lặp* → `useStopRecurring`: set `repeat_cycle='NONE'` + clear remaining/next_date (giữ con đã sinh).
9. *In* → điều hướng `/income-expense/print/:id`.
10. *Import Excel* (nút "Import", chỉ toolbar desktop) → [IncomeExpenseImportDialog](src/components/income-expenses/IncomeExpenseImportDialog.tsx) + `useImportIncomeExpenses`: mỗi dòng Excel = 1 phiếu + 1 item, validate bằng zod `excelImportRowSchema` ([incomeExpenseValidation.ts](src/lib/incomeExpenseValidation.ts)), map `building_name` trong file → `building_id` qua `useBuildings({includeVirtual:true})` (RLS thường). Insert **tuần tự per-row, không transaction** — đếm `successCount`/`failedCount`/`errors` từng dòng, dòng lỗi không rollback dòng đã vào.

**Tạo phiếu nhanh** (mở từ FAB mobile) → [IncomeExpenseQuickCreateDialog](src/components/income-expenses/IncomeExpenseQuickCreateDialog.tsx) + parser thuần [incomeExpenseQuickInput.ts](src/lib/incomeExpenseQuickInput.ts):

- Cú pháp 1 dòng: `(phòng) (tòa) (hạng mục) (ghi chú) (số tiền)` — vd `201 1392qt tiền điện tháng 5 200`.
- **Số tiền luôn ×1000** (`parseQuickAmount`): `200` hay `200k` đều = 200.000đ.
- Token phòng = `tn` → **phiếu cả toà** (`isBuildingWide`, không cần phòng).
- Hạng mục là chuỗi nhiều từ nên parser KHÔNG tự đoán ranh giới hạng-mục↔ghi-chú: dialog **khoá** hạng mục khi user chọn từ dropdown gợi ý (`lockedTypeId` + `categoryEndIndex`); chưa khoá thì `categorySearch` feed dropdown. Tạo hạng mục mới inline **bắt buộc chọn Nhóm** (category).
- **Tự chọn sổ quỹ**: theo `accounts.quick_default_building_id` khớp toà đã parse → fallback sổ `is_default` → sổ đầu tiên (đến khi user tự đổi).
- Submit → `useCreateIncomeExpense` với 1 item (qty 1 × amount), kỳ áp dụng = hôm nay. Toà/phòng từ RPC form scope (§4.13).

**Mobile** (`useIsMobile`): layout riêng — `IncomeExpenseStatsMobile`, `IncomeExpenseListMobile` (card, chỉ tap mở chi tiết), `IncomeExpenseFilterChips` (chip filter đang bật), `IncomeExpenseFilterPanel` dạng bottom-sheet, phân trang "Xem thêm", và `IncomeExpenseFAB` 4 hành động: tạo nhanh / phiếu thu / phiếu chi / phiếu tổng (⚠ `IncomeExpenseFAB`, `IncomeExpenseStatsMobile`, `IncomeExpenseListMobile` là dead code — không nơi nào import, đã xóa khỏi repo 02/09/2026; mô tả layout mobile đoạn này cần tái kiểm với UI thật). Mobile **không render** `IncomeExpenseVerifyDialog` (verify chỉ desktop).

**Edge case**: filter loại hạng mục phải expand sibling (per-user types) nếu không bỏ sót. **Search chữ giờ chạy SERVER-SIDE** (commit 9ad626d): `name`/`code` qua `ilike` trực tiếp; tên khách (bảng join) resolve trước `tenants.full_name ilike` → lấy `tenant_id` (limit 200) rồi OR `tenant_id.in.(...)` vào query; ký tự phá cú pháp `or()` của PostgREST (phẩy/ngoặc) bị strip. **`.range()` phân trang LUÔN áp dụng kể cả khi search** — hết cảnh "gõ 1 ký tự tải toàn bộ lịch sử về browser + đụng trần max-rows 1000". Sổ bị khoá → INSERT/UPDATE ném lỗi từ trigger.

```mermaid
sequenceDiagram
    participant U as User
    participant F as IncomeExpenseForm
    participant H as useCreateIncomeExpense
    participant DB as Postgres
    U->>F: Nhập phiếu + items, Lưu
    F->>F: zod validate (account_id, items, repeat)
    F->>H: mutate(formValues)
    H->>DB: INSERT income_expenses (repeat_next_date=addCycle k=1)
    DB-->>H: trigger auto_generate_voucher_code (PT/PC)
    H->>DB: INSERT income_expense_items
    DB-->>DB: trigger auto_calc_item_amount → amount
    DB-->>DB: trigger auto_recalc_total_amount → total_amount
    DB-->>DB: trigger ie_items_business_result → counts + kqkd_amount + has_restricted_item
    H-->>U: toast "Đã tạo" + invalidate
```

### 5.2 Phiếu tổng (batch) — trong cùng trang `/income-expense`

`useCreateIncomeExpenseBatch`: INSERT 1 batch + N phiếu con (1 hạng mục/phiếu, denormalize metadata chung; mỗi item có building_id/room_id riêng → 1 hạng mục = 1 phiếu 1 toà, dropdown từ RPC form scope §4.13) + N items + N junction. Rollback best-effort: nếu lỗi giữa chừng → soft-delete phiếu con đã tạo + xoá batch (vẫn có khe hở nếu chính rollback fail).

`useCancelIncomeExpenseBatch` (nút **Huỷ cả đợt**) huỷ lần lượt mọi phiếu con còn hiệu lực qua lõi Huỷ (§4.2.6), cả phiếu Chưa chi lẫn Đã chi, chung một lý do. Phiếu nào không huỷ được thì giữ nguyên và báo từng phiếu; bấm lại chỉ huỷ phần còn lại. Phiếu tổng còn có nút **Chi N phiếu** cho các phiếu con Chưa chi.

`useUpdateBatchAccount` đổi sổ quỹ cho các phiếu con **chưa vào sổ** của một đợt: mỗi phiếu là một lần sửa có lưu vết (`thu_chi_sua_v1`), chung một lý do. Đợt có phiếu đã vào sổ thì từ chối cả đợt trước khi ghi gì; phiếu đã huỷ bỏ qua. Phiếu chi Chưa chi để trống sổ nên đường này chủ yếu còn dùng cho phiếu thu. Hiển thị qua `useIncomeExpenseBatches` (group theo junction, tổng hợp building_names/total/has_approved/all_cancelled, apply filter ở mức batch).

### 5.3 `/income-expense/print/:id` — In phiếu A5

File: [IncomeExpensePrintPage.tsx](src/pages/payments/IncomeExpensePrintPage.tsx). `useVoucherForPrint` fetch phiếu + items + join building/room/account; auto `window.print()` sau 500ms. Layout A5, hiển thị mã phiếu, người nộp/nhận, TK nhận, hạng mục, tổng tiền.

### 5.4 `/finance/refund-log` — Sổ ghi nhận tiền thối / làm tròn

File: [RefundLogPage.tsx](src/pages/payments/RefundLogPage.tsx). Nhận `?account_id=`. `detectMode`: tên sổ = "Làm tròn tiền thiếu" → mode `rounding` (lọc `rounding_account_id`, cộng `rounding_amount`); ngược lại mode `refund` (lọc `change_account_id`, cộng `change_amount`). 3 card: tổng / số phiếu / TB. List hiển thị cột tiền thối (hoặc làm tròn) thay total, có link sang hoá đơn. Filter kỳ: tháng này/trước/năm nay/custom.

> ⚠️ **Quy ước resolve sổ bằng TÊN (magic string)**: `detectMode` so đúng chuỗi `"Làm tròn tiền thiếu"`; trang Thu tiền (§5.10) cũng tìm sổ theo tên (`…Thu` / `Chung` / trùng tên toà / `"Làm tròn tiền thiếu"`). **Đổi tên các sổ này là gãy âm thầm** (hiển thị sai mode / thu vào nhầm sổ) — không đổi tên khi chưa rà các điểm so tên.

### 5.5 `/finance/cashbooks` — Sổ quỹ

File: [CashbooksPage.tsx](src/pages/settings/finance/CashbooksPage.tsx). `useAccountsWithBalance` (đọc view, JS-merge `owner_name` từ profiles). Thao tác: thêm/sửa (`useCreateAccount`/`useUpdateAccount` — chỉ admin đổi `user_id` phụ trách), xoá mềm (`useDeleteAccount`), **Chốt sổ & bàn giao quỹ** (nghi thức hai bên — xem dưới), xem chi tiết, "xem thu chi" → deep-link `/income-expense?account_id=` (§5.1).

> ⚠️ **ĐÃ THAY TỪ ĐỢT 6 (30/07/2026)**: nút "khoá/mở khoá" tay và cặp hook `useLockAccount`/`useUnlockAccount` **đã bị xoá**. Khoá kỳ giờ là *kết quả* của nghi thức chốt hai bên, không phải một nút bấm một mình:
>
> - người ĐANG GIỮ sổ đề nghị → [CloseCashbookDialog](src/components/cashbooks/CloseCashbookDialog.tsx) 3 bước (dọn rào → đếm tiền/đọc sao kê → gõ `CHOT SO`), gọi `propose_cashbook_closing_v1`;
> - người NHẬN ký → [ConfirmCashbookClosingDialog](src/components/cashbooks/ConfirmCashbookClosingDialog.tsx) qua hộp thư [CashbookClosingInbox](src/components/cashbooks/CashbookClosingInbox.tsx), gọi `confirm_cashbook_closing_v1`; lệch số thì tự lập phiếu `cashbook.closing.diff` ngoài KQKD;
> - nguồn sự thật ngày khoá là `app_private.cashbook_closures` (append-only), `accounts.lock_date` chỉ còn là cache đọc nhanh;
> - **không ai mở lại được** — `lock_cashbook_period_v1(p_unlock => true)` luôn ném `[CASHBOOK_CLOSED]` và đã bị REVOKE khỏi `authenticated`.
>
> **Ai xem được số của một sổ** (migration `20261225115007`): số dư, số đếm, chênh lệch chỉ dành cho người giữ sổ (`CUSTODIAN`), chủ công ty và quản trị hệ thống, theo `public.so_xem_duoc_so_du_v1()`. Người chỉ biết sổ (`KNOWER`) hay chỉ đứng tên sổ thì không. Hai bên của lần chốt vẫn thấy đề nghị và biên bản của mình; người được mời ký đọc được số dư đúng ngày chốt khi đề nghị còn chờ. `cashbook_closing_monthly_status_v1` vẫn trả đủ sổ, riêng `balance_at_month_end` là NULL. Hàm mới trả số dư hay số đếm thì lọc bằng tập này; `ie_visible_cashbook_ids_v1` chỉ dùng cho phát sinh thu chi.
>
> **PA4 (31/07/2026)** thêm lực đẩy vận hành, không đổi nghi thức: thông báo họ **E6** (`E6a` nhắc chốt sau khi bàn giao được xác nhận · `E6b` gọi người ký · `E6c` gửi biên bản), deep-link `/finance/cashbooks?close=<id>` và `?confirm=<request_id>`, panel "còn N sổ chưa chốt tháng M" ở tab *Chốt LN tháng*, và RPC đọc `cashbook_closing_monthly_status_v1(p_organization_id, p_month)`. Người ký thứ hai: vai trò **Kế toán** (tạo sẵn, 0 người — chủ tự gán) + **Chủ sở hữu tổ chức**. Search theo name/code. Các mutation kiểm quyền qua RLS (`select("id")` rỗng → báo "không có quyền").

[CashbookForm](src/components/cashbooks/CashbookForm.tsx) gồm thêm:

- **"Tòa nhà mặc định khi tạo phiếu nhanh"** (`quick_default_building_id`, Select toà `useBuildings({includeVirtual:true})`) — dùng để Tạo phiếu nhanh tự chọn sổ theo toà (§5.1). ⚠️ **Bug đã biết**: trang edit truyền row từ view `accounts_with_balance` (view không expose cột này, §2.6/§4.4) → default form luôn `null` → **mỗi lần bấm Lưu khi sửa sổ là mất ngầm cấu hình toà→sổ**.
- **Khối "Người được phép sử dụng"** (sổ chia sẻ, §2.7) — [CashbookForm.tsx](../../src/components/cashbooks/CashbookForm.tsx). Quyền sửa danh sách: **owner của sổ hoặc admin**, VÀ phải có `cashbooks.share` (fallback legacy `cashbooks.edit`) — biến `canEditShared`.

  Cơ chế lưu danh sách **phụ thuộc access route của tổ chức sở hữu sổ**:
  - Org đã dùng route **canonical** (Finance V2) → dùng cặp vai trò **CUSTODIAN / KNOWER** qua `useCashbookAccessAdminV2`.
  - Còn lại (gồm mọi sổ MỚI chưa có org/id) → nhánh legacy.

  Hệ chia sẻ sổ đời đầu (`useAccountSharedUsers` / `useSyncAccountSharedUsers`) **đã bị xoá hẳn cả DB lẫn frontend** — đừng tìm lại hook đó.

### 5.6 `/settings/income-expense-types` — Loại thu chi

File: [IncomeExpenseTypesPage.tsx](src/pages/settings/IncomeExpenseTypesPage.tsx). CRUD `income_expense_types` (`useIncomeExpenseTypes` + create/update/delete). Form (zod `incomeExpenseTypeFormSchema` — [IncomeExpenseTypeForm](src/components/income-expense-types/IncomeExpenseTypeForm.tsx) inline + [EditIncomeExpenseTypeDialog](src/components/income-expense-types/EditIncomeExpenseTypeDialog.tsx)): name, type (Thu/Chi), **category bắt buộc** (combobox gõ-tạo-mới), description, is_default, cùng 2 cờ **`is_restricted`** (hạng mục hạn chế §4.15 — checkbox chỉ hiện/có hiệu lực với người có quyền quản lý hạn chế, `canManageRestricted`) và **`hide_in_report`** (hạng mục đặc biệt §4.16). Mỗi loại thuộc 1 user. Lưu ý form này KHÔNG có cờ `is_deposit` (cờ cọc set DB-side qua RPC/migration — §4.14).

Từ 03/10/2026 (danh mục chi chuẩn §4.21): **chỉ superadmin và chủ công ty** (`useCanManageIeTypes` = `useIsCompanyOwner` hoặc `useIsSuperAdmin`) thấy nút **Thêm loại**, nút sửa/xoá và các ô danh mục — người khác xem chỉ đọc kèm câu "Cần hạng mục mới? Báo chủ công ty thêm."; RLS §2.3 là hàng rào thật. Danh sách nhóm theo Chi/Thu rồi theo `category`, mục đã lưu trữ gập trong "Đã lưu trữ (N)" kèm "→ gộp vào …". Khối **Danh mục chuẩn** của form ([IeTypeCatalogFormFields](src/components/income-expense-types/IeTypeCatalogFormFields.tsx)): cụm từ hay nói (`keywords`), thứ tự trong ô chọn (`sort_order`), "Ẩn khỏi ô ghi nhanh (Ví cá nhân)" (`quick_entry_hidden`); khi sửa thêm "Lưu trữ" (`archived_at`) và "Gộp vào" (`merged_into_id`, cùng chiều thu/chi; mục đang là đích gộp của mục khác thì khoá ô này — gộp một bậc). Chỉ gửi cột người dùng đã đổi ([ieTypeCatalogDraft.ts](src/lib/ieTypeCatalogDraft.ts)). Các ô chọn hạng mục khác cũng chỉ cho chủ/superadmin "Thêm loại mới": [IncomeExpenseItemSelector](src/components/income-expenses/IncomeExpenseItemSelector.tsx) (ô tìm trống thì hiện theo nhóm; tìm theo tên lẫn từ khoá; mục đã lưu trữ chỉ hiện khi đang gắn trên phiếu, ghi "Đã lưu trữ — chỉ giữ cho phiếu cũ"), [IncomeExpenseQuickCreateDialog](src/components/income-expenses/IncomeExpenseQuickCreateDialog.tsx) / [QuickCategoryInput](src/components/income-expenses/QuickCategoryInput.tsx), nhập Excel ([IncomeExpenseImportDialog](src/components/income-expenses/IncomeExpenseImportDialog.tsx) giải tên mục đã lưu trữ sang mục gốc; lưu trữ mà chưa gộp ⇒ báo lỗi dòng). Lô bảo trì máy lạnh/máy giặt (`useCreateMaintenanceBatch`) không còn tự tạo hạng mục: thiếu "vệ sinh máy lạnh/giặt" thì báo nhờ chủ công ty tạo hoặc khôi phục.

### 5.7 `/settings/income-expense-templates` — Mẫu thu chi

File: [IncomeExpenseTemplatesPage.tsx](src/pages/settings/IncomeExpenseTemplatesPage.tsx). CRUD mẫu in + toggle default theo thu/chi (`useToggleDefaultTemplate`).

### 5.8 `/settings/categories/auto-debt` — Gạch nợ tự động

File: [AutoDebtPage.tsx](src/pages/settings/categories/AutoDebtPage.tsx). Dùng `CategoryCrudPage` generic. CRUD `auto_debt_config` (`bank_account`, `is_enabled`). Cấu hình đối soát chuyển khoản.

### 5.9 `/settings/categories/bank-accounts` — Tài khoản ngân hàng

File: [BankAccountsPage.tsx](src/pages/settings/categories/BankAccountsPage.tsx). Hiện là **PlaceholderPage** (chưa triển khai) — quản lý TK ngân hàng tách khỏi sổ quỹ.

### 5.10 `/thu-tien` — Thu tiền mặt mobile

File: [ThuTien.tsx](src/pages/ThuTien.tsx) + [src/components/thu-tien/](src/components/thu-tien/). Menu Tài chính → "Thu tiền". Route lazy-load, CSS cô lập (`thu-tien.css` scope `.tt-page`, font riêng — không kế thừa theme site). Trang mobile-first cho người đi thu tiền mặt từng phòng.

**UI**: chọn toà bằng `BuildingPills` (1-toà-active, từ `useBuildings()` RLS thường, mặc định toà đầu) + ô kỳ hoá đơn `billing_month` → **1 query hoá đơn/kỳ dùng chung** (commit 8190d18): `useThuTienInvoices(billing_month)` trong [useCollectionReport.ts](src/hooks/useCollectionReport.ts), queryKey `['invoices','thu-tien',month]` (root `invoices` giữ nguyên để mọi invalidate hiện có bắt được), select gọn cột — **đổi toà không refetch** (lọc toà client-side); mọi lọc còn lại cũng làm **client-side**: `TimeFilter` (tất cả / hôm nay / theo ngày — `DatePanel` 1 ngày hoặc khoảng), `StatusFilter` (chưa thu / đã thu / tất cả), `CollectSummaryBar` (đã thu / còn lại / số phòng). Lưới phòng `RoomCellGrid`: mỗi cell có nút **Thu đủ** (confirm dialog) và **Thu một phần** (drawer keypad `CollectDrawer`, điều hướng phòng trước/sau). `CollectionReport` = báo cáo thu (có thêm lựa chọn "Tất cả tòa"); menu trang còn có **[HandoverSheet](src/components/thu-tien/HandoverSheet.tsx) "Bàn giao tiền mặt"** (3 tab Bàn giao / Phiên chờ / Lịch sử, chọn được **SỔ NGUỒN** — mặc định sổ "…Thu", chọn sổ "TK…"/có bank_name để bàn giao chuyển khoản; luồng RPC ở §4.17) và link sang báo cáo `/reports/finance/thu-ban-giao` (§5.12).

**Quyền**: gate bằng `invoices.record_payment` (`useMyPermissions` + `can`) — không có quyền thì ẩn nút thu.

**Luồng thu** ([useQuickCollect](src/hooks/useQuickCollect.ts)): hỗ trợ **TM/TK/TT** (1-chạm mặc định TM; form nhiều dòng `lines` tách phương thức, cho thu dư → thối hoặc "nợ khách" `excess_amounts`) — bọc `useBulkRecordPayment` → adapter thử `record_invoice_payment_v4`, fallback có kiểm soát sang v3; mỗi sub-line ghi payment + voucher + item atomic với idempotency (`user_id` attribution = owner hoá đơn). Trigger/server tự cập nhật `paid_amount`/`status`; toàn batch vẫn có thể thành công một phần. Số tiền cap ≤ remaining.

- **sổ nhận tiền theo hình thức** (đợt 1 sửa phiếu, 25/09/2026 — máy chủ quyết, hook [useReceivingCashbooks.ts](src/hooks/useReceivingCashbooks.ts) đọc `get_receiving_cashbooks_v1`): **TM** = sổ tiền mặt riêng của NGƯỜI THU (`app_private.personal_cash_books`, chưa cài ⇒ chặn thu tiền mặt); **TK/TT** = danh sách sổ của toà (sổ mặc định `buildings.default_account_id_tk/tt` + sổ phụ `app_private.building_receiving_cashbooks`) giao với sổ người thu giữ/biết, rỗng ⇒ chặn. `record_invoice_collection_v5` từ chối sổ ngoài danh sách. Quy ước theo TÊN sổ ("…Thu"/"Chung"/trùng tên toà) đã bỏ.
- **Tiền thối**: sổ `"…Thối"` của chính user (`findOwnChangeAccount` — Hiển→Hiển Thối, Hiệp→Hiệp Thối).
- **Làm tròn tự động**: residual sau thu > 0 và < 10.000đ → đính `rounding_amount` + sổ `"Làm tròn tiền thiếu"` (tìm theo tên) lên phiếu → trigger mark hoá đơn `PAID` (§4.10).

### 5.11 `/reports/finance/ban-giao` — Báo cáo bàn giao & đối soát sổ (commit 0d40096, 2026-07-01)

File: [BanGiaoReport.tsx](src/pages/reports/finance/BanGiaoReport.tsx) + [useSettlementReport](src/hooks/useSettlementReport.ts). Quyền route `reports_finance.handover_report`; nút "Chốt số" thêm quyền `reports_finance.reconcile`. Cho CHỦ theo dõi theo TỪNG SỔ:

- RPC **`cashbook_settlement_report_v2(p_organization_id, p_from, p_to)`** (migration `20261225070946`; tự xét quyền `reports_finance.handover_report`, chỉ sổ của công ty đang chọn; bản cũ `cashbook_settlement_report(p_from, p_to)` gọi lại hàm này): mỗi sổ — thu thực / chi thực trong kỳ (**loại phiếu chuyển bàn giao**) · đã bàn giao cho chủ · **CÒN PHẢI NỘP = số dư hiện tại của sổ** + danh sách phiên bàn giao trong kỳ (thu − chi = thực nộp) + lần chốt số gần nhất.
- **Chốt số / đối soát** (`cashbook_reconciliations`, §2.10): dùng cho sổ chuyển khoản của chủ (tkHiep) — "chốt số" = đối soát, không dịch tiền. `system_balance` snapshot **theo NGÀY `as_of`** (`voucher_date <= as_of` — vá `20260701140000`, trước đó lấy nhầm số dư hôm nay). Có thể chốt 1 mình (chỉ chủ sổ/super admin) hoặc 2 phía (đề xuất → xác nhận); **đồng đội-không-phải-chủ KHÔNG tự chốt hộ** — bắt buộc chờ chủ sổ xác nhận.

### 5.12 `/reports/finance/thu-ban-giao` — Chu kỳ Thu → Bàn giao (commit 27418f9, 2026-07-01)

File: [BanGiaoCycleReport.tsx](src/pages/reports/finance/BanGiaoCycleReport.tsx) + [useCollectionCycleReport](src/hooks/useCollectionCycleReport.ts). Quyền route `reports_finance.collection_cycle` (quản lý xem của CHÍNH MÌNH; xem người khác cần admin/super admin — vá 75a4919 cho Nathan/Joey vào được). RPC **`manager_collection_cycle_report(p_manager_id, p_from, p_to)`** (migration `20260701160000`): gắn tiền đã thu vào các **mốc bàn giao**; mỗi mốc chốt lại số **CHƯA THU point-in-time** trên toàn bộ hoá đơn của các toà quản lý phụ trách (phạm vi = `staff_assignments` building ∪ `area_buildings` LIVE; full-scope/super admin = mọi toà thật, bỏ toà ảo). "Đã thu"/"chưa thu" theo TOÀ (khớp công nợ hoá đơn); "đã bàn giao" = `cash_handovers` net (giver = quản lý). Có link vào từ trang `/thu-tien`. Danh mục trang báo cáo tài chính: xem [13-bao-cao-dashboard-thong-bao.md](13-bao-cao-dashboard-thong-bao.md).

### 5.13 Ô ghi nhanh trong Ví cá nhân (trang `/chi-tieu` «Báo chi nhanh» đã bỏ 22/12/2026)

File: [EmbeddedQuickEntry](src/components/quick-entry/EmbeddedQuickEntry.tsx) + [useQuickEntryController](src/hooks/quick-entry/useQuickEntryController.ts) + [useQuickEntryFeed](src/hooks/quick-entry/useQuickEntryFeed.ts) + [DraftCard](src/components/quick-entry/DraftCard.tsx) + [QuickEntryComposer](src/components/quick-entry/QuickEntryComposer.tsx); bộ đọc thuần ở `src/lib/quickEntry/`. Ghi một khoản bằng **tin nhắn, giọng nói hoặc ảnh bill**: mỗi khoản thành một **thẻ nháp sửa được**, bấm **Lưu** mới ghi.

- **Trang riêng đã bỏ.** Chủ công ty bỏ trang «Báo chi nhanh» ngày 22/12/2026; đường dẫn cũ `/chi-tieu` chuyển về Thu chi. Nơi dùng còn lại là [Ví cá nhân](23-vi-ca-nhan.md) (`/finance/personal-wallet`), có nút **Cá nhân / Công ty**. Tên "Báo chi nhanh" còn trong chú thích mã, tên hàm SQL và cột `quick_entry_hidden` là chỉ ô ghi nhanh này. Ô chọn mô hình AI đi cùng trang cũ cũng đã bỏ: web không gửi mô hình, máy chủ tự chọn theo `QUICK_ENTRY_*_MODELS`.
- **Quyền.** Mở Ví cá nhân cần `personal_finance.view`. Lập phiếu công ty cần ví Công ty đã cài đặt và quyền `income_expenses.create` theo toà do màn Phân quyền quản lý. Ô «Mọi toà» chỉ mở rộng phạm vi khi đã có quyền lập ở ít nhất một nơi, và lệnh Cấm tại toà đích vẫn có hiệu lực. Ghi khoản cá nhân cần `personal_finance.create`. Máy kiểm ở `create_income_expense_v1` và `personal_finance_mutate`. Dữ liệu công ty chỉ tải khi có quyền lập phiếu chi.
- **Đọc.** Bộ đọc máy chạy trước và dựng thẻ ngay: số tiền ("50k", "1tr2", "một trăm hai mươi nghìn", "ba lít"), ngày ("hôm qua", "25/9"), kỳ ("tháng 9"), toà/phòng (kể cả đọc bằng lời — [spokenBuilding.ts](src/lib/quickEntry/spokenBuilding.ts): số nhà + chữ của mã, tên toà viết như mã "417LVT" khi mã chỉ là "417", hoặc **tên thường gọi** của toà trong bảng `building_common_names` — "Lê Văn Thọ", "một lẻ hai Lê Văn Thọ", khớp đúng từng từ; trang nạp qua `useBuildingCommonNames` (lọc công ty đang chọn; lỗi chỉ làm bộ dò yếu đi, không chặn trang); đọc: ai xem được toà, thêm/xoá: cần `buildings.edit`; chưa có màn hình nhập — 02/10/2026 đã điền sẵn 18 toà theo tên đường ở `street_address` (chủ duyệt; 403PVB/405PVB = Phạm Văn Bạch). Số ngay sau là đơn vị tiền/số lượng ("chín trăm năm mươi nghìn khoá cửa") thì chữ của mã suy từ các từ phía sau chỉ là đoán — gợi ý, không tự điền), mã khách hàng điện nước (`provider_code` ⇒ toà + hạng mục phí `fee_category`), hạng mục gợi ý. Đoạn đứng riêng CHỈ gồm từ báo tổng + số tiền ("…, tổng 320k") là dòng đối chiếu, không thành khoản — lệch cộng các dòng ⇒ cờ `total_mismatch`; "cộng" đứng một mình là cộng thêm, không phải từ tổng. Thẻ đã bỏ dòng (dấu `lines`) không nhận AI nữa vì câu gốc không còn khớp các dòng. Thẻ nào còn mơ hồ (thiếu tiền/toà, hạng mục chỉ đoán theo trùng chữ, hoặc chưa nhận ra loại thanh toán `paymentKind` để chọn ví) mới gọi AI qua hàm edge riêng `quick-entry` (đường `/chat/completions`, mô hình trên **9router**, chuỗi mặc định trong mã `cx/gpt-6.1-terra(low)` → `cx/gpt-6-luna(low)` từ 28/10/2026 (03–27/10 là `cx/gpt-5.6-terra(low)`) — secret `QUICK_ENTRY_READ_MODELS` đặt thì thắng; xem [supabase/functions/README.md](supabase/functions/README.md)) — **mỗi thẻ một lượt bằng chính đoạn câu của nó**, vì thẻ gom theo toà + phòng nên thứ tự dòng không trùng thứ tự câu. AI chỉ điền ô còn trống; ô người dùng đã sửa (`touched`) và ô khoá (`locked`: ngày nói rõ, hạng mục theo luật/cụm phí/mã khách hàng) không bao giờ bị đè. AI chỉ trả chỉ số hạng mục `cN` trong danh sách đã gửi và chuỗi nhắc toà/phòng — ID thật do bộ dò cục bộ tra.
- **Chọn hạng mục** (danh mục chi chuẩn §4.21, 03/10/2026). Danh sách gửi AI = đúng ô chọn của trang (bỏ mục lưu trữ, `manual_hidden`, `quick_entry_hidden`; bộ chuẩn còn 30 mục — "Vệ sinh tòa nhà định kỳ", "Quản Lý", hoa hồng môi giới, HHMG, thưởng nóng sale, lương/ứng lương, chia lợi nhuận không có ở đây), mỗi mục kèm "dùng cho" (`description`) và "hay nói" (`keywords`). Thứ tự quyết định: (1) mã khách hàng điện nước ⇒ hạng mục phí; (2) **lớp luật** — từ 23/10/2026 (Mốc 6 Thu chi) nằm ở hàm SQL dùng chung với Hermes `public.ie_category_suggest_v1` (migration `20261022024045`, cả bốn bước (1)–(4); trang gọi MỘT lần cho cả lô câu của tin rồi mới ghép thẻ; bản TypeScript `categoryRules.ts` / `suggestCategory` đã xoá) — luật chủ đặt neo theo `rule_key` (hoàn cọc / trả khách / nội bộ xét trước; ngay sau đó, từ 04/12/2026 theo lệnh chủ công ty (migration `20261204055228`), mọi phiếu CHI về máy lạnh / điều hoà, máy giặt, tủ lạnh / tủ đông / tủ mát hoặc sạc / bơm / nạp gas ⇒ "Điện lạnh" — kể cả tháo lắp, linh kiện, gas / ga (trừ gas bếp, bình gas, gas xe, bật lửa); câu có bán / thanh lý không vào "Điện lạnh" ("bán tự động" của máy giặt không tính là bán); câu có mua / sắm chỉ vào khi mọi chữ mua có tân ngữ trực tiếp là linh kiện, vật tư theo danh sách và thiết bị đứng sau, nhưng không đứng ngay sau từ nối (và, kèm, với, cùng — chen được số lượng và từ đệm theo / cả / lại / các / những) hay dấu phẩy / chấm phẩy / + / & / gạch có dấu cách hai bên ("mua ron tủ lạnh", "mua 2 cái tụ máy lạnh", "mua ống đồng 5 mét lắp máy lạnh", "mua ron, tụ máy giặt"; "mua máy lạnh + ống đồng", "mua ống đồng và máy lạnh", "mua vật tư, máy lạnh mới" giữ hạng mục cũ; remote / pin / điều khiển không phải linh kiện); không bao giờ là tiền / phí / đóng / chi điện, nước của thiết bị hay câu khớp mẫu ba luật dòng tiền (kể cả khi loại trừ của luật đó gạt ra); cụm thiết bị gõ không dấu trong câu có dấu vẫn khớp; công ty không có "Điện lạnh" dùng được thì bỏ qua; định nghĩa một chỗ `public.ie_dien_lanh_text_v1`, bảng kê phiếu chi Zalo dùng cùng hàm; mọi phiếu vệ sinh khác ⇒ "Dọn vệ sinh theo lượt", trừ vệ sinh bồn nước) rồi cụm "hay nói" khớp đúng MỘT mục, so có dấu; (3) cụm phí; (4) trùng chữ (đoán yếu, AI được thay). Đo trên 414 câu chi thật (fixture `__tests__/fixtures/cau-chi-that-2026-10.json`): luật chọn 293 câu (71%), sai 0 (đo trên chính bộ câu dùng để viết luật; luật dòng tiền có bộ câu phủ định canh — "bàn giao phòng", "trả cọc chủ nhà", "bàn giao tiền điện cho EVN" không khớp; "ứng … cho <người>" KHÔNG tự chọn nội bộ vì thợ/lao công/bảo vệ hay được gọi bằng tên; loại trừ người ngoài/việc làm thuê so cả bản không dấu; bản không dấu chỉ dùng khi cả câu gõ không dấu). **"Chuyển tiền nội bộ" và "Bổ sung hoàn cọc" chỉ KHOÁ khi có neo chắc chắn** (nội bộ: "kết sổ", "kết tiền resident/sổ/quỹ", "bàn giao về sổ"; hoàn cọc: "khách", "thanh lý", "hđ/hợp đồng", mã phòng) — khớp mà thiếu neo chỉ là gợi ý yếu (`rule_weak`: thẻ KHÔNG điền sẵn hạng mục — AI chọn; AI trả null/lỗi thì ô trống, người dùng phải chọn; ảnh bill cũng vậy), vì danh sách loại trừ người ngoài không bao giờ đủ ("chi hộ chị Hoa tiền đổ rác", "trả cọc lắp camera"). Neo nội bộ: "kết sổ", "kết tiền resident/sổ/quỹ", "bàn giao về sổ" (kèm tên khoản chi như "kết sổ điện nước" thì hạ xuống gợi ý), và đúng mẫu cả câu chủ hay ghi "bàn giao (tiền) (mã toà) (cho) a/anh <tên>", "chuyển tiền nhà dùm a <tên>" (chỉ "tiền nhà" — "chuyển tiền điện dùm a Long" là chi phí thật). Đoán trùng chữ vào hạng mục dòng tiền (nội bộ, hoàn cọc, trả tiền thừa, chia lợi nhuận) cũng thành `rule_weak` — không điền sẵn. Neo hoàn cọc: "khách" (không phải khách sạn/khách hàng), "thanh lý hđ", "phòng 302", mã phòng-toà; "hợp đồng" đứng riêng không là neo. Cụm phí cố định áp cùng loại trừ ("in giấy hợp đồng thuê nhà", "mua keo nút thang máy" không khoá). Trên fixture: 1/293 câu là gợi ý yếu; đo đầu-cuối qua `suggestCategory` (luật + cụm phí) khoá 292 câu, sai 0 — bộ vector vàng của lần đo đó (`__tests__/fixtures/goi-y-hang-muc-vang.json`) nay khoá hàm SQL (`infra/hermes-broker/ie-quick-entry-rules-sql.test.mjs`). Thẻ công ty **đã đủ tiền + toà + loại thanh toán, chỉ còn thiếu hạng mục** ⇒ hỏi AI bằng **câu lệnh rút gọn** (`buildCategoryOnlyMessages`: chỉ mô tả từng dòng, trả `{"categories":["cN"|null,…]}`, trần 1.000 token) — đo 02/10 trên 421 câu, từng mô hình chạy riêng: Terra low đúng 98,6%, trung vị 2,7 giây, không câu nào quá 5 giây; Luna low 97,6%, 1,8 giây. Thẻ còn thiếu tiền/toà vẫn dùng câu lệnh đầy đủ.
- **Ảnh bill.** Nén ≤360 KB (1600→1400→1280 px), AI đọc tổng/cửa hàng/ngày/từng món/kỳ/mã khách hàng. Dòng tiền âm (giảm giá, voucher) được nhận trong kết quả AI nhưng không thành dòng phiếu; tổng phải dương. Tổng các món lệch số thực trả (ship, giảm giá) ⇒ một dòng = số thực trả + cờ "kiểm lại". Ảnh khoản **công ty** tải lên `income-expense-attachments` làm chứng từ khi lưu; ảnh khoản **cá nhân** chỉ để AI đọc, không lưu.
- **Giọng nói** (chủ chốt 01/10: chuyển hoàn toàn qua OpenRouter). Mic luôn ghi âm trong trang (≤30 giây) rồi gửi `quick-entry /audio/transcriptions` ⇒ OpenRouter chép lời tiếng Việt (chuỗi mặc định `google/chirp-3` → `deepgram/nova-3` → `openai/whisper-1`; xếp hạng đo 01/10 trên 64 đoạn tiếng Việt sạch + ồn: chirp-3 64/64, nova-3 và whisper-1 62/64; `gpt-4o-transcribe` bị loại vì gặp tiếng ồn thì bịa câu tiếng khác mà vẫn trả 200). KHÔNG dùng nhận giọng của trình duyệt, kể cả khi trình duyệt có. Khi chép bằng `google/chirp-3`, máy chủ gửi kèm **cụm từ ưu tiên** (từ 02/10, chỉ người lập được phiếu chi công ty): mã + tên toà theo đúng nguồn ô chọn của trang (`ie_form_buildings`), tên phòng người đó xem được (bảng `rooms` qua RLS — `ie_form_rooms` quá chậm cho đường giọng nói), tên thường gọi của toà (bảng `building_common_names`, khi migration của bảng đã áp), tên hạng mục chi người đó dùng được và cuối cùng là từ khoá "hay nói" của chúng (đọc bằng JWT của họ, bỏ mục lưu trữ/ẩn — cần migration `20261003151606` đã áp, thiếu cột thì nguồn hạng mục rỗng; ≤900 cụm) — đo trên 5 câu giọng máy, máy chép ra "1392QT", "80DS3", "bắn foam" thay vì "1392 cute", "80 DS3", "bắn form"; `QUICK_ENTRY_STT_HINTS=off` tắt. Máy không ghi âm được hoặc giọng nói tắt cho phiên ⇒ gợi ý mic trên bàn phím. Dừng ghi âm tự gửi bản chữ cùng ảnh/nội dung đang chờ vào xử lý thẻ nháp; người dùng soát thẻ trước khi Lưu. Hủy ghi âm giữ phần ảnh/chữ trước đó. Không lưu âm thanh, không ghi log bản chữ.
- **Lưu phiếu công ty.** Tải ảnh MỘT lần (URL giữ trên thẻ) ⇒ `useCreateCompanyWalletVoucher` ⇒ RPC `create_company_wallet_voucher` (kiểm ví Công ty của đúng người và công ty, rồi mới gọi `create_income_expense_v1`) với khoá chống trùng cố định `qe-<id thẻ>`; cùng luật với phiếu lập tay (§4.2.4): có ảnh và ví gắn sổ mình đang giữ thì Đã chi, thiếu thì Chưa chi. Thẻ hiện đúng mã phiếu + trạng thái máy chủ trả. Kết quả **không rõ** (rớt mạng) ⇒ thẻ KHOÁ, chỉ cho "Gửi lại y nguyên" (cùng khoá, cùng URL ảnh); **23505** ⇒ "có thể đã lưu", chỉ cho kiểm tra hoặc bỏ thẻ; bị từ chối ⇒ sửa rồi lưu lại. Sổ quỹ đi theo **ví Công ty** người dùng chọn trên thẻ; Ví cá nhân KHÔNG dùng sổ mặc định `ie_default_cashbook_v1` (đường đó thuộc trang cũ, `useQuickEntryRefs` tắt khi `entrySource` là `personal_wallet`). Chưa chọn ví Công ty ⇒ thẻ nhắc "Chọn ví Công ty đã cài đặt." và không lưu được.
- **Lưu khoản cá nhân.** Thẻ chọn ví, loại Thu/Chi và danh mục cá nhân động. `personal_finance_mutate` lưu nguyên batch bằng UUID cố định đã giữ trên máy; mất mạng thì gửi lại cùng khóa/nội dung. Snapshot trả toàn bộ lịch sử của chủ ví, không cap-1000. Nháp cũ lưu dở được giữ để kiểm tra, không tự ghi lại dòng đã xác nhận hoặc đoán kết quả theo nội dung. Xem [Ví cá nhân](23-vi-ca-nhan.md).
- **Cảnh báo trùng kỳ** (`get_voucher_slot_warning_v1`) hiện trên thẻ công ty — chỉ cảnh báo, không chặn.
- **Giữ thẻ qua lần tải lại** (iPhone hay tải lại sau khi mở camera): localStorage `ihome:quick-entry:drafts:<người>:<công ty>:wallet`; nháp của Ví cá nhân không hết hạn (mốc 48 giờ chỉ áp cho nháp trang cũ, khoá không có đuôi `:wallet`, Ví không đọc). Giữ thẻ đang sửa/chưa rõ/có thể đã lưu, thẻ đang lưu lúc tải lại thành "chưa rõ"; ảnh công ty chưa tải lên giữ trên máy (`needsPhoto`) và chỉ gửi khi có chứng từ. Xem lại ở tab **Xem lại phiếu chưa lưu**. Mở trang thì dọn nháp của người khác trên cùng máy.
- **AI tắt cho phiên — tách hai kênh.** Không quyền / hết lượt ngày ⇒ tắt cả đọc lẫn giọng nói. Máy chủ báo tắt (thiếu khoá hoặc công tắc) và lỗi tạm thời 3 lần liền chỉ tắt **kênh bị lỗi**: 9router hỏng thì vẫn nói được, OpenRouter hết tiền thì vẫn đọc được chữ/ảnh. Nhập tay luôn chạy. Lỗi tạm thời ở tin chữ ⇒ nút "Thử AI lại" (chỉ đọc lại thẻ còn sửa được và còn chỗ cho AI giúp; hạng mục người dùng tự chọn coi là đã chắc). Đã tự ngắt vì ba lần lỗi thì nút vẫn gọi được: AI đọc được là bật lại cho cả phiên, lỗi thêm một lần là ngắt lại; câu chữ gửi trong lúc ngắt không gọi AI nhưng ghi rõ lý do và có nút này. Tắt hẳn (không quyền, hết lượt, máy chủ tắt) thì không hiện nút. Ảnh bill không có nút thử lại.
- **Công ty dùng AI.** Khôi phục lựa chọn đã lưu theo tài khoản trước khi yêu cầu chọn lại. Thiếu công ty (`organization_required`) là lỗi có thể khắc phục bằng ô chọn ngay tại phần ghi nhanh; không coi là thiếu quyền và không khóa AI cho phiên. Giữ ảnh/chữ đang soạn qua lần chọn công ty. Đổi tài khoản/công ty xóa trạng thái khóa AI cũ; phản hồi AI từ ngữ cảnh trước không khóa hoặc tự gửi nội dung vào ngữ cảnh mới. Máy chủ vẫn kiểm quyền và ghi lượt dùng theo công ty được chọn; dữ liệu ví cá nhân vẫn thuộc tài khoản.
- **Máy chủ** (`supabase/functions/quick-entry`): kiểm JWT, công ty, quyền `income_expenses.create` hoặc `personal_finance.create` (`get_my_permissions_v2` dưới JWT người gọi), công tắc `QUICK_ENTRY_MODE` (`off`/`pilot` = chỉ người có Copilot/`all`), trần 150 lượt/người/ngày giờ VN (đếm `task_id` trong `ai_usage_logs`, feature `quick_entry`, sau khi **giữ chỗ** bằng một dòng `pending` — gọi song song không cùng lọt trần; không ghi được dòng giữ chỗ thì không gọi AI). Mỗi lần thử một mô hình ghi một dòng `ai_usage_logs` (mô hình, độ trễ, chi phí OpenRouter `usage.cost`). Không đụng mã `llm-proxy`/`reserve_ai_usage`, không có migration — nhưng `reserve_ai_usage` cộng token/USD theo ngày của mọi dòng của người dùng (không lọc feature), nên dùng nhiều ô ghi nhanh có thể làm người đó chạm trần Copilot sớm hơn.
- **Chống trùng khi lưu**: phiếu công ty gửi khoá `qe-<id thẻ>` cho `create_company_wallet_voucher`; đường này không có nhánh compat. Khoản cá nhân: UUID/nội dung yêu cầu được giữ theo chủ ví trước khi gọi RPC; chỉ xóa khi đã có kết quả chắc chắn. Hai khoản nhập riêng dù giống nội dung vẫn có khóa riêng. Sửa/xóa kiểm phiên bản đã đọc và không âm thầm ghi đè.

---

### Bỏ cọc giữ chỗ chưa có hợp đồng

Thao tác **Xử lý bỏ cọc** trên phiếu thu cọc giữ nguyên chứng từ nhận tiền ban đầu. Phần giữ lại được chuyển thành doanh thu bằng cặp phiếu nội bộ cùng ngày xử lý: `reservation.forfeit_offset` là chi cọc ngoài KQKD; `reservation.forfeit_revenue` là thu doanh thu có hạng mục `PNL`. Cả hai có `NON_CASH` / `NOT_APPLICABLE`, không tạo dòng tiền quỹ.

Khoản hoàn sau chỉ là nghĩa vụ phải trả. Khi chọn **Hoàn tiền**, hệ thống tạo phiếu chi `reservation.refund` và chi luôn trong cùng giao dịch sau khi kiểm quyền và kỳ khóa. Phiếu hoàn có hạng mục `DEPOSIT`, không làm tăng chi phí KQKD. Hoàn ngay ghi tiền ra trong hôm nay; hoàn sau dùng ngày chi được chọn. Ghi nhận doanh thu và thực chi có thể thuộc hai ngày khác nhau.

Phiếu nguồn và cặp nội bộ được bảo vệ khỏi sửa tiền, đổi sổ, xóa hoặc dùng lại cho hợp đồng. Phiếu hoàn chi nhầm thì **Huỷ** (người giữ sổ đó và có quyền hoàn tác phiếu); khách lại ở trạng thái chờ hoàn, hoàn lại thì có phiếu mới. Chi tiết thao tác và ví dụ ở [Cọc giữ chỗ](04-coc-giu-cho.md).

## 6. Liên kết sang domain khác (vào / ra)

**Vào domain này (tiền đáp xuống thu chi):**

- **Hoá đơn / Thanh toán** (`payments` → `income_expenses.payment_id`, `invoice_id`): `RecordPaymentDialog`, bulk và `/thu-tien` cùng dùng `recordInvoicePaymentWithFallback` (v4 canonical → v3 coexistence). Một sub-line atomic gồm payment + phiếu thu + items + idempotency; bulk nhiều hoá đơn không phải một transaction. Bỏ một lần thu là **Huỷ** phiếu thu của lần đó bằng hộp Huỷ của Thu chi (`thu_chi_huy_v1`); chi tiết ở `07-hoa-don-thanh-toan.md`.
- **Hợp đồng / Thanh lý** (`contracts` → `contract_id`): phiếu cọc, hoa hồng (`useCreateCommissionVoucher` lập phiếu ở Chưa chi khi ký HĐ, người giữ sổ bấm Chi), hoàn/thối cọc khi thanh lý (sổ "CỌC (giữ hộ khách)" + chuyển khoản nội bộ sang sổ vận hành). Thanh lý move-out/bỏ cọc **gạch nợ AR bằng payments `method='CT'`** (không phải tiền mặt) + phiếu thu cấn trừ vào sổ ảo **"Cấn trừ thanh lý (nội bộ)" (TK000055)**, ngoài KQKD — để không phồng ô thống kê TM (xem enum §2 + [16-thanh-ly-hop-dong.md](16-thanh-ly-hop-dong.md)).
- **Lương** ([17-luong-thuong.md](17-luong-thuong.md)): phiếu chi lương gắn `salary_staff_id` (toà ảo Chung, ngoài KQKD); trả lương có thể **tự gạch nợ tiền phòng** — phiếu chi 2 dòng + payment `CT` + phiếu thu mirror cùng sổ (§4.19).
- **Cọc** (`is_deposit` types + `is_deposit` items): phiếu thu cọc / hoàn cọc; nguồn deposit_remaining và phân biệt KQKD. Phiếu cọc giữ chỗ (kể cả UNAPPROVED) kích `recompute_room_reservation` → `rooms.status = RESERVED` (domain Phòng).
- **Phòng trống công khai `/r/:token`** (⚠️ WIP chưa commit): "Tạo cọc nhanh" (QuickDepositModal) sẽ tạo phiếu thu cọc qua RPC `ensure_room_deposit_type` (§4.14) — cửa ngõ mới tạo phiếu từ domain Phòng trống.
- **Cổ đông** (`shareholders` → `shareholder_id`): `useCreateProfitDistribution` tạo phiếu chi chia lợi nhuận (EXPENSE, `business_result_accounting=false`, toà ảo "Chung" — `buildings.is_virtual=true`, vì `building_id` NOT NULL nên mọi phiếu hệ thống đều phải có toà, dù là toà ảo).

**Ra domain khác (thu chi cấp dữ liệu cho):**

- **Báo cáo dòng tiền** (`useCashFlowReport`): đọc bút toán của `income_expenses`, KHÔNG cộng thêm payments/expenses để tránh double-count. Báo cáo số dư từng ngày đã gỡ 22/12/2026; RPC `cashbook_opening_balance(p_before_date, p_building_id, p_account_id)` ([20260610110000](supabase/migrations/20260610110000_perf_indexes_cashbook_rpc.sql)) vẫn còn cho Hermes.
- **Báo cáo Lợi nhuận (P&L)**: cộng **`SUM(kqkd_amount)`** (item-level — phiếu trộn chỉ tính phần không-cọc, §4.5); từ kỳ 12/2026 gồm cả phiếu chi Chưa chi (§4.2.7); `counts_in_business_result` chỉ còn là cờ filter/badge. Phiếu hạng mục hạn chế **vẫn vào số tổng** (caveat §4.15).
- **Cổ đông / chia lợi nhuận**: phiếu EXPENSE không-KQKD gắn `shareholder_id`.
- **Báo cáo bàn giao / đối soát** (`/reports/finance/ban-giao`, `/reports/finance/thu-ban-giao` — §5.11–§5.12, danh mục ở [13-bao-cao-dashboard-thong-bao.md](13-bao-cao-dashboard-thong-bao.md)): đọc `cash_handovers` + `cashbook_reconciliations` + số dư sổ để chốt "còn phải nộp" và chu kỳ thu→bàn giao của quản lý.
- **Sổ quỹ → Tồn quỹ**: view `accounts_with_balance` là nguồn số dư cho dashboard tài chính — view chạy quyền owner (bỏ RLS, §4.4) nên mọi user authenticated thấy số dư mọi sổ (by-design).
- **Buildings**: `buildings.default_account_id_tk/tt` chọn sổ mặc định khi thu HĐ; `accounts.quick_default_building_id` ánh xạ toà→sổ cho Tạo phiếu nhanh; toà ảo "Chung" (`is_virtual`) hạch toán chi phí không thuộc toà thật.
