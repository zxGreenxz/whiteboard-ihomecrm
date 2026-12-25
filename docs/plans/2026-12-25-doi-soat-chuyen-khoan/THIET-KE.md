# Đối soát chuyển khoản trong iHomeCRM · Thiết kế ngày 25/12/2026

## 1. KE-HOACH.md sai hoặc thiếu ở đâu?

Đã đối chiếu đặc tả, kế hoạch và mã ở `351b20d84`. Đây là commit gộp #736. Đầu nhánh `origin/claude/thu-chi-dot-2-3` tại `0f5c84fd7` có cùng Git tree `7958ff4ab`. Mốc chờ gộp ở dòng 110 của kế hoạch đã qua trong checkout này. Chưa có bằng chứng về việc phát hành, giải phóng TEST hay cấu hình đang chạy. Các phép đếm lịch sử ở dòng 5–19 chỉ mô tả mẫu. Bước này không đo lại dữ liệu thật.

Dòng ở cột trái thuộc bản kế hoạch ngày 25/12 ngoài repo. Tên tệp SQL không ghi thư mục thuộc `supabase/migrations/`. Mỗi dòng dưới đây chốt hệ quả cho các bước sau.

| Dòng | Sai hoặc thiếu | Bằng chứng và quyết định |
|---|---|---|
| 12–15, 64 | Suy quan hệ phiếu–payment luôn 1–1 từ mẫu. | `20260925083655_dong_duong_cu_sua_phieu.sql:691-719,745-746,800-852,940-942` ghi tender, chỉ ghi payment nếu đã phân bổ dương. Dòng TK cuối toàn tiền dư giữ hộ vẫn có phiếu. Dùng `tender.voucher_id`, `gross_amount` của TK và đợt đang hiệu lực. `20260721100000_invoice_collection_v5.sql:221-224` chỉ ràng buộc hai khóa khi khác NULL. |
| 14–15, 98–105 | Bỏ sót ảnh chung ở đợt, dễ hiểu nhầm ảnh trùng. | `20260925083655_dong_duong_cu_sua_phieu.sql:645-655,812-847` ghi ảnh đợt và sao ở vị trí 0. `src/hooks/useBulkRecordPayment.ts:150-154` xếp TM trước TK. Một chứng từ dùng chung trong đợt có một TK là một bằng chứng. |
| 17, 64 | Giữ mọi cọc, phiếu tay hoặc chỉ loại bàn giao sẽ lẫn dòng nội bộ và tiền mặt. | `20261125133852_unified_deposit_voucher_workflow.sql:179-193` không ghi phương thức ở đầu phiếu. `20261225070946_thu_chi_bao_cao_theo_tien_that.sql:46-85` loại cả đảo hai đầu, chuyển sổ, chênh chốt và hạng mục nội bộ. Hàm phân loại BANK còn nhận cả TT. Áp dụng §3, không suy TK từ tên sổ. |
| 23, 85, 93 | Có hóa đơn và thấy sổ chưa đủ quyền. | `20260925082815_so_nhan_tien.sql:138-194,202-213,244-278` có nhánh bỏ kiểm giữ sổ khi membership NULL. `20260925083655_dong_duong_cu_sua_phieu.sql:259-272,336-344,385-427` kiểm quyền thu hai lần, giữ/biết sổ và sổ nhận. `20261225064701_ngung_dung_so_quy.sql:163-174` loại sổ ngưng khi thu mới. |
| 23, 86–91 | Xem Thu chi, biết sổ, xem chứng từ và xem ngân hàng toàn hệ thống là các quyền khác nhau. | `20260928091816_align_voucher_detail_read.sql:35-62,70-84,126-141,166-170` dùng vai không vượt RLS. `20261009103855_bank_event_gmail_nguon_va_tom_tat.sql:79-87,160-172` dùng super admin và ghi vết. Tách bề mặt theo §4. |
| 33–34, 45, 89 | Tính hiệu lực khi đọc chưa giải phóng khóa duy nhất vật lý. Trường thay đổi có thể quay về giá trị cũ. | `20260915074716_hoa_don_guard_huy_no_keo_subtotal_ngay.sql:2307-2312,2343` đảo tại chỗ. `20260925082815_so_nhan_tien.sql:764-787` sửa sổ, phương thức và ghi revision. Kiểm cả đời bút toán và revision nghiệp vụ. Đóng hàng hết hiệu lực dưới khóa trước lần ghi tiếp. |
| 89 | Thiếu thứ tự khóa tương thích với #736. | `20261225063443_thu_va_hoan_tien_hoa_don.sql:265-277,332-350,379-415` lấy công ty trước đợt và hóa đơn, có nhánh payment cũ riêng. `supabase/baseline/schema.sql:3292-3309` yêu cầu lấy khóa tổ chức ở câu **trước** khi xét quyền ghi. |
| 42, 52, 56–59 | Khóa nguồn, đuôi tài khoản, mã tin và dấu số dư không định danh duy nhất một lần chuyển. | `20261009042140_bank_event_raw_inbox.sql:3-9,17-28` cho phép nguồn không có công ty, duy nhất theo nguồn và mã ngoài. `supabase/functions/_shared/bank-events-parse.ts:12-20,84-88,396-427` có đuôi và trường nullable, chưa trích mã tham chiếu có loại. Bỏ kết luận bằng hoặc khác số dư là đủ gộp hoặc tách. |
| 56–59, 73–74 | Chưa có hàng đợi chuẩn hóa hay lịch sử phủ nguồn. | `supabase/functions/bank-event-ingest/index.ts:13-30` trả biên nhận UTC sau RPC. `20261009103855_bank_event_gmail_nguon_va_tom_tat.sql:37-73,97-103` cập nhật lần liên lạc cả khi trùng, chỉ giữ nhịp gần nhất. `supabase/functions/bank-event-admin/index.ts:34-46,61-73` giải mã khi đọc. Không suy cả kỳ khỏe từ lần liên lạc cuối. |
| 85–87, 106–110 | Gắn nhãn sau phân trang không lọc hay đếm đúng. Ngày tiền có thể khác ngày ghi phiếu. | `20261225074512_doc_phieu_thu_chi.sql:57-73,93-106` dùng view theo RLS người gọi. `src/hooks/income-expenses/queries.ts:241-274,389-442,638` có bộ lọc sổ gồm cả sổ thối, đếm trước range, ô tổng riêng. Chọn tập đối soát riêng trên view, giữ nguyên trang thường. |
| 97–101 | Đường AI chung có thể đổi nhà cung cấp. Worker công việc có tập loại việc và phạm vi ảnh riêng. | `supabase/functions/_shared/ai-routing.ts:54-86`, `supabase/functions/ai-review-worker/index.ts:206-243,254-304,307-353`. Tách worker, khóa cặp cấu hình đích. `supabase/baseline/schema.sql:103607-103625`, `20261222074728_gian_lich_thu_lai_cham_ai.sql:71-78` yêu cầu người dùng thật cho dòng phí nền. |
| 47, 85, 100 | Hash File và URL không chứng minh quyền hay phiên bản chứng từ. Thu nhỏ ảnh chưa che dữ liệu. | `src/lib/receiptUpload.ts:40-58` có nhánh phục hồi, `src/lib/storage.ts:205-218` có nén lại. `src/hooks/useUploadPaymentReceipt.ts:59-69,96-129` chỉ bổ sung payment cũ, hai nơi có thể lệch. `src/lib/incomeExpenseSupplement.ts:29-42` phân biệt xác nhận nội bộ. `20260910042229_income_expense_supplements_v1.sql:171-199,253-291` có cả PDF và khóa object bổ sung. |
| 105 | Sau khi thu có thể không còn form hay ID từng dòng. | `src/hooks/useQuickCollect.ts:202-216,235-261` đi qua bulk. `src/hooks/useBulkRecordPayment.ts:96-103,130-134,275-306` trả mảng phẳng, nhánh khôi phục bỏ qua ID phiếu. `src/lib/pendingCollection.ts:90-97` chỉ khôi phục tới đợt. `src/hooks/useCollectionTenders.ts:201-208` lấy dòng đầu. Cần giải lại TK từ đợt và đặt nút ghép ngoài form. |

## 2. Phạm vi và dữ liệu

**Hai đầu dùng cùng một cặp.** Từ tiền vào tìm phiếu trước, rồi gợi ý phòng nếu thiếu phiếu. Từ dòng TK xem tiền vào lúc nhập, sau lưu và khi rà lịch sử. Chỉ hành động xác nhận riêng mới tạo liên kết. Không có tác vụ nào ở đây thu tiền, đổi sổ, duyệt, sửa số, hủy, gạch nợ, phân bổ hoặc xác minh chứng từ. Giữ nguyên V5, toàn bộ `thu_chi_*` và hai bảng tiền, không thêm trigger lên chúng.

Chốt mặc định cho bản thử. `enabled`, `confirm_enabled`, `ai_enabled` đều tắt, thiếu cài đặt cũng tắt. Hai cờ sau phụ thuộc cờ đầu. Dò đúng VND trong ±1 **ngày lịch** Việt Nam, ưu tiên cùng ngày, có thể thu hẹp cùng ngày hoặc mở tới ±3. Mức tìm gần là 0, 1.000, 5.000 hoặc 10.000 VND theo cấu hình, đây là ngưỡng thử. Chênh lệch chỉ để rà. Cảnh báo đối soát không thay đổi bất kỳ chặn thu hiện hành nào. Bản thử chỉ ghép 1–1 đúng tiền.

### Bảng đề xuất

Tất cả ở `app_private`, tiền nguyên VND dương kiểu `numeric(18,0)` với kiểm nguyên **trước** ép kiểu, ngày thu `date`, thời điểm `timestamptz`, ID `uuid`, phiên bản tăng `bigint`. Bảng nghiệp vụ có `organization_id NOT NULL` (viết gọn là O), FK tổ chức, trigger `autofill_org_strict` chỉ trên bảng mới, policy `*_hide_sandbox_admin` xử lý NULL và cách ly DEMO theo runbook. Điền O tường minh, xác minh từng FK cùng O, dùng khóa ghép `(O,id)` giữa các bảng mới. Quan hệ tới bảng hiện hữu thiếu khóa ghép phải kiểm trong hàm ghi, không thêm chỉ mục lên bảng tiền. Bật RLS, thu hồi mọi quyền trực tiếp kể cả sequence từ PUBLIC, anon, authenticated, service_role. Hai bảng kỹ thuật toàn cục không có cột O, nối theo nguồn hoặc mã việc, không cho người dùng đọc trực tiếp.

| Bảng | Cột chính ngoài O | Ràng buộc và tra cứu |
|---|---|---|
| `bank_reconcile_settings` | Ba cờ, `days, max_delta, vision_model, rank_model, daily_limit, ai_actor, retention_days, revision, updated_by, updated_at` | PK O. Model thuộc danh sách máy chủ cho phép. AI cần giới hạn dương và người ủy quyền còn hiệu lực. |
| `bank_receivers` | `id, bank_code, account_tag, tail4, account_id, valid_from, valid_to, revision, verified_by, verified_at` | Một tài khoản nhận đã kiểm chứng, một sổ trong một khoảng nửa mở. Không lưu số đầy đủ. Cấm cùng định danh tài khoản trỏ nhiều O/sổ cùng lúc. |
| `bank_account_mappings` | `id, source_id, receiver_id, sender_rule, selector, single_account, valid_from, valid_to, revision, verified_by, revoked_at` | Nhiều nguồn cùng trỏ receiver. Kiểm chồng lấn theo nguồn trên **mọi** O dưới khóa nguồn, kể cả hai khoảng chưa đóng, NULL và luật bao trùm. |
| `bank_receiver_buildings` | `receiver_id, building_id, valid_from, valid_to, verified_by` | Khoảng nhà dùng sổ được xác nhận. Cho nhiều nhà chung sổ. Không dùng cấu hình hiện tại để tự điền quá khứ. |
| `bank_transaction_events` (toàn cục) | PK `event_id` FK inbox, `source_id, status, reason, bank_code, tail4, account_tag, parser_rev, map_rev, tx_id?, attempts, next_at, lease, lease_until` | Một tin tối đa một giao dịch. `tx_id` FK ID toàn cục, chỉ gán qua ánh xạ kiểm lại. Index việc chờ và nguồn/phiên bản. Trước phân loại chỉ giữ siêu dữ liệu cần cho quản trị. |
| `bank_source_windows` | `mapping_id, from_at, to_at, health, basis, last_seen_at, scanned_through, revision` | Đoạn thời gian liên tục, trạng thái ok/gap/unknown. Index ánh xạ và khoảng. Không coi thiếu dòng là khỏe. |
| `bank_transactions` | `id, receiver_id, account_id, direction=in, amount, bank_at?, occurred_at, received_at, effective_at, effective_day, time_basis, time_precision, payer_key?, ref_type?, ref_tag?, balance_tag?, group_id, status, revision` | Index `(O,account_id,effective_day,amount,id)` và theo thời gian/mã. Chỉ trường đã lọc, không lưu mô tả thô. Một mã mạnh trong miền duy nhất của ngân hàng chỉ có một bản chuẩn. |
| `bank_duplicate_groups` | `id, receiver_id, state, revision, decided_by, decided_at, reason_code` | Mỗi giao dịch có nhóm, kể cả nhóm một phần tử. Trạng thái single/suspect/merged/distinct. Giữ lịch sử quyết định gộp, tách trong audit. |
| `bank_reconcile_links` | `id, tx_id, group_id, voucher_id, tender_id?, payment_id?, snapshot, confirmed_by, confirmed_at, revision, closed_at?, closed_by?, close_reason?` | Ba unique riêng `(O,tx_id)`, `(O,voucher_id)`, `(O,group_id)` khi `closed_at IS NULL`. Giữ ID và ảnh chụp tối thiểu nếu phiếu bị xóa. Không cascade từ dữ liệu tiền. |
| `bank_payer_evidence` | `link_id, payer_key, account_id, contract_id, tenant_id, room_id, source, confirmed_at, forgotten_at?, forgotten_by?` | Một hàng mỗi link đủ căn cứ. Index `(O,account_id,payer_key,contract_id)`. Quên xóa khóa nhận diện trên hàng này, giữ vết hành động. |
| `bank_name_keys` | `account_id, entity_kind, entity_id, name_revision, key_version, name_tag` | Một dấu trên mỗi chủ thể và phiên bản tên trong O/sổ. Xóa khi mất liên hệ và ngừng dùng ngay khi revision thay đổi. |
| `bank_receipt_facts` | `id, content_tag, image_rev, model, prompt_rev, redact_rev, state, facts, expires_at` | Duy nhất theo O, nội dung chuẩn hóa và phiên bản bộ đọc. Chỉ dữ kiện đã kiểm, không byte, tên thô, URL hay phản hồi gốc. |
| `bank_receipt_bindings` | `id, fact_id?, object_id?, object_version?, voucher_id?, collection_id?, origin, draft_handle?, actor_id?, input_rev, expires_at?` | Một liên hệ mỗi nguồn ảnh/phiên bản. Nháp và tệp đã lưu tách biệt. Không cấp quyền theo hash. Index tra ngược ảnh được dùng lại. |
| `bank_reconcile_jobs` | `id, kind, scope, input_rev, actor_id, state, lease, lease_until, attempts, next_at, cursor, upper_bound, result, expires_at` | `scan, refresh, preview, receipt, rank`. Duy nhất một việc đang chạy theo O/loại/đầu vào. Index việc đến hạn. Kết quả AI có hạn, không lưu danh sách gợi ý làm sự thật. |
| `bank_reconcile_dispatch` (toàn cục) | `nonce, kind, expires_at` | Vé ngẫu nhiên một lần cho worker. Không chứa dữ liệu nghiệp vụ. |
| `bank_reconcile_requests` | `actor_id, operation, request_id, input_tag, result_id, revision, created_at` | Unique `(O,actor_id,operation,request_id)`. Mọi lệnh người dùng thay đổi trạng thái ghi cùng giao dịch DB. |
| `bank_reconcile_limits`, `bank_reconcile_audit` | Hạn mức theo người/hóa đơn/khung giờ hoặc công ty/ngày, dấu đầu vào. Audit gồm người, thao tác, ID, mã lý do, phiên bản trước/sau, giờ, request ID. | Cộng hạn mức nguyên tử. Audit chỉ thêm, không ghi tin, số tiền, tên, ảnh hoặc prompt. Việc toàn cục trước phân loại ghi mã hành động trong audit nguồn hiện có khi có người thao tác. |

Mã nhận diện tài khoản, tham chiếu, người chuyển và dấu số dư dùng HMAC tách miền và phiên bản khóa ở Edge. Mã tài khoản dùng chung trong phạm vi quản trị để phát hiện xung đột xuyên công ty. Các dấu khác ràng buộc O và sổ sau khi biết ánh xạ. Không dùng băm trần của giá trị dễ đoán. Đổi khóa theo đợt, đối chiếu hai phiên bản trong chuyển tiếp, không đếm tăng lịch sử. Không gửi khóa hoặc dấu này xuống trình duyệt. Cần chốt thời hạn lưu với chủ trước khi bật. Nháp hết hạn sau 10 phút, kết quả xếp hạng hết hạn sau 24 giờ hoặc ngay khi đầu vào thay đổi. Dọn dữ kiện quá hạn theo chính sách từng công ty, giữ riêng dấu vết liên kết theo kỳ lưu đã duyệt.

## 3. Lấy đúng dòng tiền và chứng từ

### Tập xét chung

Tính một hàng cho mỗi phiếu, không nhân bởi item, ảnh hoặc phân bổ. Kiểm cùng công ty từ phiếu tới tòa, phòng, hợp đồng, hóa đơn, đợt, sổ, bút toán và payment có liên quan. Nếu quan hệ cần thiết bị thiếu, sai O hoặc nhiều hơn một cách nối thì cô lập và cấm ghép. Kiểm trạng thái trước khi xét phương thức.

- Chỉ phiếu `INCOME` chưa xóa, chưa `CANCELLED`, ghi sổ `POSTED`, sổ thật, bút toán đang hoạt động `active_posting_id_v2` đúng phiếu, sổ, chiều thu và giá trị. Bỏ bút toán bị đảo. Thiếu căn cứ ghi sổ cũ thì hiện “Cần kiểm tra”. Phiếu chờ thu liên quan là cảnh báo đã có hồ sơ, không gợi ý thu lần nữa.
- Loại hai đầu đảo, chuyển sổ, chốt chênh, bàn giao và item nội bộ đúng luật `phieu_chuyen_so_v1()`. Hàm này phụ thuộc `my_org_ids()`. Đường nền phải xét cùng điều kiện bằng hàm riêng nhận O đã xác thực, kiểm tương đương bằng fixture, tránh tập trống do worker không có JWT người dùng. Không suy tài khoản nhận từ `change_account_id`, sổ làm tròn, tên hay loại phiếu.
- Nhánh có dấu V5 (`payment_collection_id`, tender, payment thuộc đợt hoặc nguồn V5) **không được rơi xuống nhánh khác** nếu nối lỗi.

| Nhánh | Nối và kiểm | Tiền và ngày dò |
|---|---|---|
| V5 | `invoice_payment_tenders t` theo `t.voucher_id=v.id`, `t.collection_id=v.payment_collection_id=c.id`, `c.invoice_id=v.invoice_id`, `c.status=ACTIVE`, chưa đảo, `t.payment_method=TK`, `t.account_id=v.account_id`. Đối chiếu ID payment hai phía kể cả NULL. Nếu có, kiểm cả tender, đợt, hóa đơn, phương thức, ngày, số nhận và chưa đảo. NULL chỉ hợp lệ khi không phân bổ, tiền giữ lại giải thích được bởi credit. | `t.gross_amount` với `change_amount=0`, bằng `retained_amount` và tổng phiếu, khớp `received_amount` nếu có. Dùng `c.collection_date`. Cấm cộng TM, TT, credit, rounding hoặc tổng hóa đơn lần nữa. |
| Payment cũ ngoài đợt | `v.payment_id=p.id` duy nhất, cùng hóa đơn, không có collection/tender, `payment_method=TK`, `reversed_at IS NULL`. Sổ thực trên phiếu. | `p.received_amount` dương đã kiểm với tổng và bút toán, `p.payment_date`. Thiếu số nhận thì chỉ đề nghị kiểm thủ công bằng tổng và bút toán, không tự thay bằng `amount`. |
| Cọc khi ký hoặc thu tay | Chỉ `contract.create.v2` hoặc nguồn NULL, không liên kết đường hóa đơn, có nhà và sổ đã xác minh cho ngày đó. Không nhận nguồn hệ thống chưa phân loại. | `v.total_amount` và `v.voucher_date`, đối chiếu bút toán. Ban đầu “Cần kiểm tra phương thức”. Chỉ cho người có quyền xác nhận 1–1 khi có báo có độc lập, đúng sổ/ngày/tiền, đủ bằng chứng chuyển khoản và khai rõ đã kiểm phương thức. Lưu bằng chứng trong link, không đổi phiếu. |

Ngày ghi sổ `posted_on`, ngày thực thu và giờ nhập là ba trường riêng. Lệch ngày giữa các bản ghi đáng lẽ cùng ngày thì hiển thị cảnh báo. Giữ sổ lịch sử cả khi tòa đã đổi mặc định hoặc sổ đã ngưng sau lần thu. Phải còn quyền đọc sổ, ánh xạ đúng tại giao dịch và chứng cứ thời gian hoạt động. Thiếu căn cứ thì chờ rà lại. Không mở thu mới bằng sổ đã ngưng.

### Ảnh

Lập tập chứng từ từ `invoice_payment_collections.receipt_image_url`, `payments.receipt_image_url`, `income_expenses.attachments` và `income_expense_supplements.attachments`. Tách ảnh xác nhận nội bộ như `incomeExpenseSupplement.ts`. Không mượn ảnh của phiếu anh em ngoài quyền. Đọc ảnh chung từ **đợt** có quyền, không lấy mặc định phiếu số 0. Đếm một lần theo object/version rồi nội dung. Một ảnh chung có nhiều dòng TK chưa xác định đích hoặc dùng ở nhiều đợt độc lập gây cảnh báo. Không coi PDF, ảnh lỗi hay nội dung chưa đọc là bill thành công. Tách bộ lọc “Có chứng từ ảnh” và trạng thái “Đọc được bill”.

## 4. Phân quyền và bề mặt SQL

### Phép kiểm dùng chung

| Ký hiệu | Điều kiện bắt buộc phía máy chủ |
|---|---|
| M | JWT hợp lệ, `auth.uid()`, O đang hoạt động trong `my_org_ids()`, đúng membership ACTIVE còn thời hạn. Hàng có tòa phải kiểm tòa thực thuộc O và `public.can_access_building(id)`. Kiểm riêng người được phép đọc từng khách, phòng, hợp đồng, hóa đơn. Không tin ID người dùng, tòa hoặc tên do client gửi. |
| C | M và hóa đơn thật nhìn thấy, chưa xóa, đúng trạng thái V5 cho thu, kiểm ngày bằng `org_today_v1`, số đã thu kỳ vọng còn đúng. Dùng `authorize_tenant_action_v3(actor,O,'thu_tien.collect',building,NULL)` rồi với sổ TK. Cả hai phải cho phép, thêm `ie_has_cashbook_possession_v1(O,book,member)` và `receiving_cashbook_allowed_v1(O,building,'TK',member,book)`. Membership không NULL. Sổ chưa xóa, chưa ngưng, không ảo. |
| P | M và phiếu nhìn thấy qua RLS cha, `app_private.ie_supplement_can_read_v1(voucher)` đúng, sổ của phiếu nhìn thấy. Không dùng `income_expenses.user_id` làm người thu. Chi tiết đầy đủ theo `read_income_expense_details_v1`, không xuất lại đầu phiếu thô trong API ngân hàng. |
| B | M và đọc được sổ thật cùng O, đang giữ/biết sổ (`CUSTODIAN` hoặc `KNOWER` còn hạn) hoặc chủ có quyền đọc sổ theo policy chủ. Quyền chủ không thay yêu cầu C khi thu mới. |
| V | P + B và có quyền thu theo tòa của hóa đơn đã lập hoặc có quyền rà soát R. Nhánh thu dùng phạm vi `thu_tien.collect` và possession hiện tại, **không** yêu cầu hóa đơn vẫn còn nợ hoặc sổ còn mặc định. Chỉ trả nhãn và dữ kiện tối thiểu trong ngữ cảnh phiếu. |
| R | B và chủ công ty theo `ie_actor_is_company_owner_v1(O,actor)` hoặc được cấp `bank_reconcile.review` trong O. Muốn duyệt danh sách sổ dùng chung phải có quyền trên toàn bộ nhà có thể nhận trong kỳ. Nếu thiếu, chỉ xem theo phiếu hoặc hóa đơn có quyền, không lộ danh sách/đếm phần còn lại. |
| G / U / F | R + P trên phiếu đích và lần lượt `bank_reconcile.confirm`, `bank_reconcile.unlink`, `bank_reconcile.forget` hoặc chủ đúng O. G/U/F cần `confirm_enabled`. Khi sổ đã đổi, kiểm cả sổ ảnh chụp và sổ hiện tại. G đòi phiếu đủ điều kiện ở §3. U/F có thể áp dụng cho liên kết cần rà, giữ nguyên quyền đọc. |
| A | Super admin qua JWT và `is_super_admin()`, chỉ quản lý nguồn/ánh xạ/trạng thái kỹ thuật toàn hệ thống. Chỉ thêm thông tin phiếu, phòng, người và công cụ ghép nếu đồng thời đủ quyền nghiệp vụ. |
| S | Chỉ `service_role` từ Edge nội bộ có vé hoặc lease hợp lệ, đúng loại việc, O và phiên bản. Không dùng làm quyền người thao tác hay thay JWT để mở trang. |

Căn cứ quyền sổ và chủ ở `20260730100000_ie_meta_write_hardening.sql:132-152`, `20260827140000_chu_cong_ty_doi_co_kqkd_phieu_bo_coc.sql:87-132` và `20260924012853_chu_cong_ty_doc_moi_so_quy.sql:59-87`. Kiểm tập chủ thực trên TEST, kể cả vai tự tạo và tài khoản nhiều công ty. Không dùng cờ chủ không gắn O. Đăng ký bốn khóa mới trong `permission_definitions` miền TENANT, phạm vi ORGANIZATION như `20261115063149_so_tong_loi_nhuan_nen.sql:110-126`, không cấp ngầm cho vai có sẵn. Kiểm quyền bằng v3 với đích sổ/tòa cụ thể để ràng buộc O, không hỏi quyền chung ở một công ty bất kỳ. Tôn trọng chặn khẩn cấp, DENY và hết hạn. Chủ được mặc định theo kiểm chủ trong đúng O, không bỏ qua chặn khẩn cấp và các điều kiện dữ liệu.

**Thực thi.** Schema công khai chỉ có RPC được cấp EXECUTE tường minh theo bảng dưới. REVOKE chữ ký đầy đủ trước GRANT, không overload, không cấp anon/PUBLIC. Cố định search_path `pg_catalog, pg_temp`, định danh đầy đủ mọi đối tượng. Hàm đọc danh sách và chi tiết chạy bằng vai chuyên đọc NOLOGIN, NOBYPASSRLS kế thừa authenticated với `row_security=on` như mẫu chi tiết phiếu, không thêm đặc quyền cho `ie_detail_reader`. Dùng hàm cầu riêng trả tập ID và trường được phép qua RLS cho hóa đơn, sổ, phiếu, khách, đợt và ảnh khi hàm ngoài có quyền cao. Hàm riêng chạy DEFINER chỉ nhận ID đã kiểm, tự kiểm lại phạm vi, tính tranh chấp trên cả O và chỉ trả phép chiếu tối thiểu. Không suy RLS còn hiệu lực từ `security_invoker` khi gọi view dưới vai vượt RLS.

Đọc thuần STABLE dùng `can_v3` theo tòa/sổ, đúng `auth.uid()`, cùng membership và điều kiện trên. Preview có hạn mức, xét quyền ghi, mọi hàm khóa hoặc ghi log dùng VOLATILE, gọi qua POST. Luôn khóa O trước `authorize_tenant_action_v3`. Chỉ cấp EXECUTE hàm riêng cho đúng vai gọi cần thiết. Giữ quyền đọc tin gốc và audit cũ nguyên vẹn.

### Chữ ký RPC người dùng

Mỗi tên dưới đây ở `public`, trả `jsonb`, cấp cho `authenticated` và kiểm quyền trên **mỗi lần** gọi. Tên đối số là khóa JSON PostgREST. Các trường giữa ngoặc nhọn ở hai cột cuối mô tả object JSON, dấu ? chỉ trường tùy chọn. UUID trong ví dụ là ký hiệu giả. Không nhận khóa thừa, ID bất hợp lệ, ngày ngoài cấu hình, tiền âm/lẻ, cursor sai phạm vi hay trường trạng thái do máy khách tự quyết.

| Chữ ký | Quyền | JSON vào | JSON ra trong `data` |
|---|---|---|---|
| `bank_rec_preview_v1(p_org uuid,p_input jsonb)` | C, VOLATILE | `{invoiceId,accountId,method:"TK",amount,day,expectedPaid,lineKey,draftHandle?,days?,delta?}` | `Match` đã thu gọn và `previewId` có hạn. Không có ID giao dịch thật cho người chỉ thu. |
| `bank_rec_collection_v1(p_org uuid,p_collection uuid,p_invoice uuid)` | M + kiểm RLS đợt, P + V từng phiếu, STABLE | Hai ID từ kết quả ghi hoặc phục hồi | `{collectionId,status,lines:[{tenderId,voucherId,match}]}` chỉ TK đủ quyền. Không yêu cầu hóa đơn còn nợ. |
| `bank_rec_vouchers_v1(p_org uuid,p_filter jsonb,p_cursor jsonb,p_limit int)` | V, STABLE | `{from,to,buildingIds?,roomIds?,accountId?,state?,hasImage?,amount?,days?,delta?,minDiff?,maxDiff?,verified?,source?,creatorId?,itemTypeIds?,period?,query?}` hoặc `{voucherIds}` | `{rows:[{voucherId,day,state,hasImage}],total,byState,amountTotal,next,asOf}` |
| `bank_rec_detail_v1(p_org uuid,p_voucher uuid,p_options jsonb)` | V, STABLE | `{days?,delta?}` | `{voucherId,match,proofs:[{proofId,origin,state}],canConfirm,canUnlink,canForget}`. Không trả URL. |
| `bank_rec_incoming_v1(p_org uuid,p_filter jsonb,p_cursor jsonb,p_limit int)` | R, STABLE | `{accountId,from,to,txId?,buildingId?,state?,amount?,days?,delta?}` | `{rows:[{txId,match,roomHints,canOpen}],total,byState,next,coverage}`. Chỉ có ID phiếu nếu P. |
| `bank_rec_confirm_v1(p_org uuid,p_request uuid,p_pair jsonb)` | G, VOLATILE | `{voucherId,txId,version,days,delta,manualProof?,reasonCode?,replaceLinkId?}` | `{linkId,voucherId,txId,state,revision,replayed}`. Thay cặp cần thêm U. |
| `bank_rec_unlink_v1(p_org uuid,p_request uuid,p_link uuid,p_revision bigint,p_reason text)` | U, VOLATILE | ID link và mã lý do bắt buộc | `{linkId,closedAt,revision,replayed}` |
| `bank_rec_forget_v1(p_org uuid,p_request uuid,p_link uuid,p_revision bigint,p_reason text)` | F, VOLATILE | ID căn cứ và lý do | `{linkId,forgotten,revision,replayed}`. Không gỡ phiếu. |
| `bank_rec_duplicates_v1(p_org uuid,p_request uuid,p_decision jsonb)` | Chủ + R và U trên mọi link bị ảnh hưởng, ghi ghép đã bật, VOLATILE | `{groupId,revision,decision,partitions,reasonCode}` | `{groups:[{id,revision,state}],replayed}`. Không tự gỡ cặp cũ. |
| `bank_rec_sources_v1(p_filter jsonb,p_cursor jsonb,p_limit int)` | A, VOLATILE do audit | `{sourceId?,eventIds?,onlyUnmapped?,from?,to?,catalogOrgId?}` | `{rows:[{sourceId,eventId?,bank,maskedTail,observationId,state,mappingId?,revision,health}],next}`. Dùng cả cho nhãn trên tin. |
| `bank_rec_map_v1(p_request uuid,p_change jsonb)` | A, VOLATILE | `{action,sourceId,observationId,orgId,accountId,receiverId?,selector,buildings,from,to?,revision,reasonCode}` hoặc `{action:"inspect",sourceId,from,to}` | `{mappingId,receiverId,revision,affectedRange,replayed}`. Tạo, đóng hoặc sửa bằng phiên bản. |
| `bank_rec_settings_v1(p_org uuid,p_request uuid,p_patch jsonb)` | M đọc cờ áp dụng cho mình. Chủ M hoặc A quản trị, VOLATILE | NULL cho cả request và patch khi đọc. Ghi `{revision,enabled?,confirmEnabled?,aiEnabled?,days?,maxDelta?,models?,dailyLimit?,retentionDays?}` | `{enabled,confirmEnabled,aiEnabled,days,maxDelta,revision}`. Chỉ quản trị thấy cấu hình đầy đủ. Chỉ chủ O có thể ủy quyền bật AI. |
| `bank_rec_scan_v1(p_org uuid,p_request uuid,p_input jsonb)` | R toàn phạm vi, VOLATILE | `{action:"start"/"pause"/"resume"/"status",accountId,from,to,jobId?}` | `{jobId,state,coverage,processed,remaining,next,errors}` đã lọc quyền, không đếm nguồn ngoài O. |
| `bank_rec_ai_v1(p_org uuid,p_request uuid,p_context jsonb)` | C với nháp, V với phiếu, R với tiền vào. VOLATILE | `{kind,previewId? OR voucherId? OR txId?,proofId?,version}` đúng một ngữ cảnh | `{jobId,state,version,expiresAt}`. Chỉ xếp việc đã lọc, không nhận prompt, đường dẫn hoặc danh sách ứng viên. |

Trạng thái `Match` gồm `state, version, coverage, candidates, reasons, missing, conflicts, link, ai`. Mỗi lý do có mã và nguồn `bank / receipt / crm`. Tiền trong JSON là chuỗi chữ số VND, chênh có dấu, ngày ISO, giờ kèm offset. `version` là mã đục do máy chủ lập cho đúng ngữ cảnh, người xem, tập tranh chấp và cấu hình, không phải chữ ký cấp quyền. Ví dụ hợp đồng preview bằng dữ liệu giả

```json
{
  "p_org": "<org>",
  "p_input": {
    "invoiceId": "<invoice>", "accountId": "<book>", "method": "TK",
    "amount": "123456", "expectedPaid": "0", "day": "2030-02-12", "lineKey": "row-a"
  }
}
```

```json
{
  "ok": true,
  "data": {
    "previewId": "<opaque>", "state": "suggested", "version": "<rev>",
    "coverage": {"state":"ok","from":"2030-02-11","to":"2030-02-12"},
    "candidates": [{"id":"c1","amount":"123456","delta":"0","at":"2030-02-12T09:32:00+07:00","book":"••••"}],
    "reasons": [{"source":"bank","code":"EXACT_AMOUNT"},{"source":"crm","code":"UNIQUE_BOTH"}],
    "missing": ["RECEIPT"], "conflicts": [], "link": null, "ai": {"state":"off"}
  }
}
```

Sau khi mở phiếu và đọc lại với quyền G, ví dụ xác nhận

```json
{
  "p_org":"<org>", "p_request":"<uuid>",
  "p_pair":{"voucherId":"<voucher>","txId":"<tx>","version":"<fresh-rev>","days":1,"delta":"0"}
}
```

```json
{"ok":true,"data":{"linkId":"<link>","voucherId":"<voucher>","txId":"<tx>","state":"linked","revision":1,"replayed":false}}
```

Dịch vụ typed chuẩn hóa lỗi thành `{"ok":false,"error":{"code":"STALE_INPUT","retry":"refresh"}}`. Phân biệt 22023 đầu vào, 42501 từ chối cả ID giả lẫn ngoài phạm vi, PT409 dữ kiện cũ/đã dùng/khóa lặp khác nội dung, PT429 quá hạn mức, lỗi nguồn và lỗi mạng. Không trả chi tiết SQL, số đếm ẩn hay lỗi chứa dữ liệu riêng. Chỉ trả `used` trong ngữ cảnh thực sự có quyền xem bằng chứng, không kèm ID phiếu đích nếu thiếu P.

**Quy ước bộ lọc.** `from/to` ở màn hình là ngày VN bao gồm hai đầu, máy chủ chuyển sang khoảng nửa mở. Khoảng hiệu lực mapping dùng thời điểm ISO và cận trên loại trừ. `days` và `delta` là bán kính tìm kiếm, `minDiff/maxDiff` là lọc chênh có dấu trên cạnh đã tìm, không tham gia phân xử khi ghi. ID ứng viên tạm chỉ có nghĩa trong một phiên bản. `link` khi được xem gồm ID, revision, người và giờ xác nhận. Chỉ trả `txId` khi R, chỉ trả lý do đối thủ trong phần người xem được phép. `proofId` định danh một tệp trong danh sách chứng từ đọc riêng bằng JWT, không dùng làm vé tải tệp.

Ở chế độ catalog của `bank_rec_sources_v1`, A chỉ nhận các ID và nhãn tối thiểu của công ty, sổ, tòa hợp lệ để cấu hình, không có số dư hay thông tin khách. Lệnh `inspect` tạo việc kỹ thuật giới hạn theo nguồn và kỳ do A chọn, ghi request và audit nguồn, trả `{inspectionId,state}`. Giữ ID này trên các hàng event kỹ thuật để đọc tiến độ qua RPC nguồn và chống gửi lại trước khi biết O. Không tạo giao dịch nghiệp vụ khi chưa có O hoặc cờ đang tắt. Lệnh map chính dùng ID quan sát máy chủ, không nhận số tài khoản đầy đủ. Quyết định ghép/tách và lần khảo sát chỉ cho phép mã lý do theo danh mục.

Giới hạn thử cho C là 6 số tiền khác nhau mỗi hóa đơn/người/giờ, thêm trần 30 đầu vào khác nhau/người/giờ trong O gồm ngày, sổ và hóa đơn. Tính cả đường AI, dùng khóa nguyên tử ở máy chủ, truy vấn lặp cùng dữ kiện không tăng số khác nhau. Quá ngưỡng trả cảnh báo riêng, giữ luồng thu. Không cho người chỉ thu mở rộng mức lệch hoặc đọc số tiền gần, tên người chuyển, mã tham chiếu, tin gốc, số dư, đếm đối thủ hay thông tin ngoài phiếu. Không phân biệt “không có” với “ngoài quyền” qua lỗi hoặc tổng.

## 5. Nhận tin, chuẩn hóa và rà lịch sử

### Đường nền

1. Giữ nguyên xác thực nguồn, idempotency và mã trả của `bank-event-ingest`. Sau khi RPC đã commit và biên nhận hợp lệ, đăng ký tác vụ ngắn bằng `EdgeRuntime.waitUntil` nếu có, rồi trả ngay 201 accepted, 200 duplicate hoặc heartbeat với giờ UTC đuôi Z. Không chờ tách tin, không đụng handler lỗi chính. Tin trùng chỉ nhắc xử lý nếu thiếu, nhịp chỉ phục vụ giám sát. Không tạo trigger hay thay RPC ingest hiện có.
2. Mặc định chưa cấu hình thì không xử lý hộp thư. Super admin có thể chủ động yêu cầu khảo sát nguồn/khoảng ngày để lấy quan sát đã che qua trang nguồn trước khi có mapping. Sau đó chỉ nhặt tin nguồn đã bật cho đối soát, kể cả khi không mở trang. Nếu xác định được O đang tắt thì bỏ qua trước khi ghi giao dịch hoặc gọi AI. Không quét toàn bộ lịch sử khi bật.
3. Mỗi 5 phút, lịch SQL nội bộ kiểm việc đến hạn, tin sót bằng anti-join, bản tách/ánh xạ cũ, lease hết hạn và thay đổi phiếu/ảnh chờ. Chỉ gọi Edge khi có việc. Ghi cửa sổ sức khỏe từ nhịp nguồn, không cần gọi Edge để ghi nhịp. Dùng vé một lần như `20261218224742_hom_nay_gia_han_chuan_bi_phong_cham_ngay.sql:2098-2128,2161-2178`, địa chỉ từ cấu hình cố định **đúng môi trường**, không sao chép URL migration. Thiếu cấu hình hoặc pg_net/cron thì báo nguồn chưa sẵn sàng, không gọi sang đích khác.
4. Edge giải mã theo `supabase/functions/_shared/bank-events.ts:108-135` bằng keyId của bản ghi, AAD gồm externalId, deviceId, payloadHash. Kiểm lại loại, thiết bị, hash và schema. Dùng hàm mới bọc `summarizeBankPayload` giữ nguyên đầu ra cũ. Kiểm nguồn thực (kind, ca ghép thiết bị, người gửi/package/domain đã xác minh theo ngân hàng), không tin tên ngân hàng tìm thấy trong thân tin. Loại test, heartbeat, OTP, quảng cáo, thất bại, tiền ra, ngoại tệ, thiếu chiều, số không hợp lệ và kiểu tin không chắc. Không để chữ “nhận tiền” trong mô tả lật chiều. Chỉ tách mã có nhãn và loại được hỗ trợ. Mã thư, mã app, mã biên nhận, số điện thoại hoặc mã khách không phải tham chiếu ngân hàng.
5. Tách bốn mốc `bank_at` trong tin, `occurred_at` từ thiết bị hoặc ngày thư (`src/lib/bank-events/gmailScript.ts:157`), `received_at` lúc CRM nhận và giờ lập phiếu. Lấy `effective_at` theo hai mốc đầu theo thứ tự, lưu nguồn và độ chính xác. Nếu chỉ có giờ CRM hoặc các mốc có thể rơi vào hai mapping khác nhau thì chờ kiểm tra. Không lấy giờ email làm bằng chứng khớp giờ ngân hàng.
6. Tra nguồn → ngân hàng/người gửi → tài khoản → khoảng hiệu lực → O và sổ. Ưu tiên dấu đầy đủ đã kiểm, sau đó luật đuôi đã xác minh duy nhất. Đuôi trùng, ngân hàng trái ngược, nguồn có O khác, không biết tài khoản, thời gian chồng lấn hoặc chưa xác minh đều cách ly cho A. Thiếu đuôi chỉ xét nguồn đã xác nhận độc quyền một tài khoản, không có luật khác cùng kỳ hay dấu trái ngược. Không đồng nhất tài khoản ở hai nguồn chỉ theo đuôi. Không biết O thì tuyệt đối không lấy từ phiên CRM.
7. Hoàn tất chuẩn hóa trong một giao dịch. Kiểm lại map_rev, lease và phiên bản bộ tách. Ghi sự kiện, nhóm trùng và giao dịch chuẩn, đưa việc làm mới vào hàng chờ. Khi tin mới tới, tìm cả phiếu chờ và phòng bằng §6. Khi phiếu hoặc chứng từ thay đổi, gọi refresh từ ứng dụng sau thành công và đọc bù theo lô bằng lịch. Tính lại khi đọc ngay cả khi bỏ lỡ refresh. Dữ kiện nền chỉ gắn với phiên bản tương ứng.

**Độ phủ.** Theo dõi từng nguồn trên từng khoảng mapping. Dùng mốc im lặng 30 phút của `src/lib/bank-events/view.ts:109` cho tình trạng hiện tại, thêm kiểm quyền đọc SMS/notification theo kênh, nguồn tắt/thu hồi, mất nhịp, lỗi giải mã/tách không giải thích được, mapping mơ hồ và hàng đợi chưa đọc tới mốc tra. Lần thấy cuối hay hai tin đầu/cuối không chứng minh liên tục. Chỉ coi phủ khi có bằng chứng giám sát xuyên suốt hoặc khoảng đã được quản trị xác minh độc lập và đã đọc hết. Cắt cửa sổ ở hiện tại, không tính ngày tương lai. Với nhiều nguồn, mỗi tài khoản cần ít nhất một kênh đã xác minh bao phủ, không còn lỗi chưa xử lý có thể ảnh hưởng đến kết quả hoặc tạo đối thủ. Thiếu phủ phải hiển thị đoạn thiếu. Khi có báo có rõ vẫn được xem bằng chứng, không khẳng định duy nhất trong khoảng thiếu.

### Khử trùng và sửa ánh xạ

| Bằng chứng | Quyết định |
|---|---|
| Cùng `(source_id,external_id)` | Giữ quy tắc inbox. Cùng payload trả lại event cũ, khác payload là xung đột. Một event chỉ được tính một lần kể cả đọc bù. |
| Cùng tài khoản xác minh, chiều, tiền, cùng tham chiếu mạnh đúng loại và miền duy nhất, không có mâu thuẫn | Gắn thêm event vào một giao dịch. Domain tham chiếu có thể gồm ngân hàng, tài khoản và ngày nếu ngân hàng tái dùng mã theo ngày. Loại không rõ tính duy nhất chỉ là tín hiệu. |
| Hai mã mạnh phân biệt cùng loại đã xác minh, kể cả bằng tiền và cùng phút | Hai giao dịch riêng. Không lấy thời gian hoặc dấu số dư ghi đè hai mã khác nhau. Cùng mã nhưng trái sổ/tiền/ngày bất thường thì cô lập, không gộp. |
| Thiếu mã, cùng tài khoản, tiền và giờ sát nhau, kể cả cùng kênh | Giữ nguyên từng event và giao dịch. Lập nhóm nghi trùng theo thành phần liên thông. Mặc định ±5 phút theo giờ ngân hàng, mở rộng theo độ trễ kênh khi chỉ có giờ nhận, tối thiểu cùng ngày và qua biên ngày trong cửa sổ dò. Dấu số dư, tên, giờ chỉ tăng hoặc giảm nghi ngờ. Thiếu căn cứ phân biệt thì khóa cả nhóm, không ghép mới. |

Khóa theo O và receiver trước khi tìm cả nhóm, sắp ID khi gộp. Tái kiểm cả tin đến muộn. Nếu đã có link, giữ chỗ, hạ về “Cần kiểm tra”, dừng đóng góp lịch sử khi phát sinh xung đột. Nếu một tin nối hai nhóm đã có link thì đánh dấu cả hai bị phong tỏa trước, không chuyển group_id làm vỡ unique hoặc tự xóa cặp. Chủ rà bằng chứng độc lập, gỡ link sai ở lệnh riêng, rồi xác nhận `merge` (một chuẩn, các hàng kia thành alias) hoặc `split` (phân hoạch đủ ID, mỗi khoản thật có nhóm riêng). Lưu quyết định và phiên bản để lần đọc lại không gộp sai. Tin mới mâu thuẫn mở lại ca kiểm.

Sửa ánh xạ theo khoảng, đóng phiên bản trước, kiểm đè khoảng và cô lập phần bị tác động **ngay khi đổi**. Hủy việc, nhãn và quyền truy cập theo phiên bản cũ. Không chuyển link hoặc lịch sử sang công ty mới. Giao dịch từng có ghép thì khóa rà thủ công trước khi phân loại lại. Giữ audit cũ trong O gốc, không cho O mới thấy. Thay parser cũng không được tự đổi một cặp đã xác nhận.

### Rà nhiều trang

Chọn sổ và kỳ theo giờ Việt Nam, chốt mốc trên khi bắt đầu. Rà cả phía nguồn lẫn phía phiếu. Chọn giao dịch theo ngày hiệu lực, nhưng duyệt inbox theo `(received_at,id)` đến mốc trên, bao gồm tin gửi trễ. Quét cả liên hệ nguồn có thể phủ kỳ, tránh cắt theo ngày CRM nhận. Duyệt phiếu theo `(ngày thực thu,id)`, mở thêm biên ngày cho đối thủ. Xử lý lô 100, lưu cursor riêng mỗi pha, bộ lọc, revision, tiến độ và lỗi cùng transaction với kết quả từng lô. Dừng/tiếp tục kiểm lại quyền. Chạy lại lô khi mất lease không sinh bản sao. Thay mapping hoặc parser thì chạy lại phần ảnh hưởng, không tiếp tục cursor cũ mù quáng. Dùng lượt bù khi có ghi lùi ngày hoặc tin sau mốc trên. Trả khoảng nguồn thực, khoảng trước khi có tin là chưa kiểm được. Không giới hạn bởi 25 tin trên UI, không tự chạy hết production, không làm mới hàng loạt AI mặc định.

## 6. Một bộ dò SQL, hai chiều

Hàm nội bộ dự kiến `app_private.bank_rec_match_v1(p_org uuid,p_subject jsonb,p_window jsonb) → jsonb` nhận đúng một đích draft, voucher hoặc tx đã kiểm từ RPC. Chỉ owner hàm gọi, không mở cho trình duyệt. Tách hàm cùng schema `bank_rec_receipts_v1(p_org uuid,p_book uuid,p_from date,p_to date)` trả tập dòng §3 và `bank_rec_link_state_v1(p_org uuid,p_link uuid)` trả hiệu lực §7. Danh sách tính tập hợp theo sổ và khoảng một lần, không gọi RPC mạng từng dòng. Tái dùng cùng quan hệ ứng viên trong hàm đơn, lô, lịch sử và ghi.

```text
dò(đích, O, cửa_sổ, người_xem)
  dựng lại đích từ DB, kiểm quyền và công tắc
  nếu có link hiện hành → trả linked hoặc review_held theo hiệu lực
  V := phiếu §3 và nháp TK nếu có, giữ riêng các phiếu đang chờ
  T := khoản vào đã xác minh theo §5, giữ riêng khoản đã dùng, nghi trùng và bị giữ
  lập cạnh (v,t) khi cùng O, đúng sổ thực và mapping tại t,
       abs(ngày_VN(t) - ngày_thu(v)) <= days, abs(t.tiền - v.tiền) <= delta
  với từng cạnh có liên quan, mở đủ láng giềng của cả v và t
       không cắt theo phòng, trang, người xem, cursor hoặc biên kỳ đang chọn
       xét cả đối thủ ở phía bên kia rìa cửa sổ
  tách cạnh đã dùng khỏi tập còn trống nhưng giữ cảnh báo used
  tính dấu hiệu, mâu thuẫn, thiếu và chênh = tiền vào - tiền thực chuyển trên phiếu
  nếu có đối ứng bị giữ, tranh chấp, thiếu phủ ảnh hưởng hoặc cần phân bổ → review
  nếu đúng tiền, rõ sổ, không mâu thuẫn, cả hai đầu trống và
       (duy nhất hai chiều hoặc phân biệt mạnh với mọi đối thủ hai phía) → suggested
  nếu còn cạnh, có hồ sơ chờ, chứng từ mâu thuẫn hoặc nghi trùng → review
  nếu chỉ còn đối ứng đã ghép → used
  nếu dò từ phiếu và chưa đủ độ phủ → unavailable
  nếu dò từ phiếu và đủ phủ, không thấy cạnh → not_seen
  nếu dò từ tiền vào, chưa có phiếu → no_voucher kèm roomHints hoặc room_unknown
  kiểm quyền lại trên từng kết quả, lược trường và lý do, mới đếm và phân trang
```

**So bằng chứng.** Không tự ghép ở bất kỳ nhánh nào. Mã ngân hàng cùng loại khớp và đặc thù được ưu tiên. Kế đến là giờ bill đã thành công trùng phút ngân hàng đúng ngày, đúng tiền, đúng đích và chỉ phân biệt được một khoản. Giờ nhập CRM gần nhất không phá hòa. Tên rõ, lịch sử, kỳ và nợ chỉ hỗ trợ xếp thứ tự. So sánh theo từng tiêu chí có nguồn, không cộng điểm tùy ý. Khi hòa giữ tất cả lựa chọn. Mã đối nghịch cùng loại, sai tài khoản, sai tiền, ngày bill cũ, giờ lệch, bill chờ/thất bại, dùng lại, thiếu quan hệ sổ hoặc một cạnh có bằng chứng cạnh tranh chưa giải quyết đều phải nói rõ. Thiếu mã/tên/ảnh là thiếu, không tự coi là trái ngược. AI xếp hạng không nâng trạng thái. Dữ kiện đọc ảnh đã kiểm có thể giúp luật xác định ưu tiên khi đối chiếu với tin ngân hàng độc lập.

**Thứ tự đặc biệt.** Cặp đang giữ và trạng thái đã dùng luôn kiểm trước kết luận âm. Chỉ trả `no_voucher` khi truy vấn phiếu hoàn tất, không có phiếu liên quan kể cả phiếu ẩn. Nếu đối thủ nằm ngoài quyền, chỉ hiện “Cần kiểm tra thêm”, không cho biết lượng, tòa, tên, bill hay mở thu mới từ đó. Khả năng một khoản cho nhiều phiếu hoặc ngược lại (ví dụ tổng nhiều dòng cùng kỳ và có cùng căn cứ người chuyển) chỉ đưa rà thủ công. Không tự chọn tổ hợp theo tổng bằng nhau, không ghi link phân bổ.

**Gợi ý phòng.** Chuẩn hóa NFC, chữ thường, bỏ dấu và đổi đ, thu gọn khoảng trắng, bỏ cụm chuyển tiền mặc định theo ranh giới từ, giữ phần tên đủ rõ. Bỏ chuỗi chỉ có số, từ chung, tên viết tắt mơ hồ. So với tên người nộp, khách, người trên bill và lịch sử có nguồn riêng. Để SQL so được với `payer_key` mà không giữ nội dung tin, Edge tạo dấu cùng miền cho tên đã lọc của đúng tập đích cùng O/sổ, lưu chỉ mục riêng `bank_name_keys`. Chỉ xét bản còn đúng revision. Khi chưa có chỉ mục, cho dò bằng tiền/ngày và lịch sử đã có, không bịa kết quả khớp tên.

Chọn các tòa dùng sổ **tại ngày chuyển**. Xét phòng qua hợp đồng của chính khách theo ngày bắt đầu, kết thúc thực tế nếu có, hạn và trạng thái có chứng cứ tại ngày đó. Không ưu tiên hợp đồng đã hết cho tiền mới, không gán người mới vào lịch sử cũ. Thiếu lịch sử cấu hình hay tranh ngày giao phòng thì báo mơ hồ. Xếp trước quan hệ người chuyển đã xác nhận còn hiệu lực, sau đó tên khớp kèm nợ phù hợp. Dùng `max(total_amount - paid_amount, 0)` của hóa đơn còn thu được như V5 (`20260925083655_dong_duong_cu_sua_phieu.sql:438-449`), không cộng lại nợ mang sang. Kỳ chỉ hỗ trợ, cho phép nợ cũ, sớm, một phần và dư. Không lấy nợ hiện tại làm nợ lịch sử nếu không dựng lại được thời điểm đó. Chỉ cùng tiền không chọn phòng. Một người trả nhiều phòng thì giữ nhiều quan hệ, nhiều người cùng phòng cũng vậy.

## 7. Xác nhận, thứ tự khóa và phục hồi

### Ba trạng thái của một link chưa đóng

| Hiệu lực suy tại thời điểm đọc | Điều kiện | Tác động |
|---|---|---|
| Đang khớp | Phiếu, đợt, phương thức TK hoặc thu độc lập đã kiểm, posting, O, sổ, số tiền và giao dịch vẫn đúng ảnh chụp | Hai chiều hiện đã ghép, người và giờ xác nhận. Giữ chỗ cả hai đầu, tính vào lịch sử. |
| Hết hiệu lực | Có bằng chứng hủy, đảo đợt/payment, xóa phiếu hoặc bút toán bị đảo dứt điểm | Loại tức thì khỏi kết quả đang ghép và lịch sử. Hiện giao dịch có thể dùng lại nếu qua các chốt khác. Đóng hàng vật lý trước khi tái dùng. |
| Đang giữ để rà | Đổi tiền, ngày, sổ, TK sang phương thức khác, thay bút toán, sai quan hệ khách, mất bằng chứng ánh xạ, mâu thuẫn nhóm hoặc chưa thể xác định hiệu lực | Giữ cả hai đầu, không học. Báo cần kiểm tra cho người có quyền, phải gỡ hoặc xác nhận lại sau khi khắc phục. |

Ảnh chụp chứa ID nguồn nghiệp vụ, O, sổ, phiếu, posting và thế hệ, phương thức, ngày, số thực chuyển, hợp đồng/phòng/khách, mã revision nghiệp vụ liên quan, giao dịch và phiên bản ánh xạ. Theo dõi cả revision đổi phương thức để phát hiện đổi đi rồi đổi lại. Thay ảnh, thêm ghi chú, đổi tên hiển thị hoặc cấu hình cửa sổ không tự hủy link. Cảnh báo bill mới xuất hiện bên cạnh link, không thay căn cứ đã xác nhận. Không dùng đơn thuần `updated_at`. Không thấy một hàng do RLS **không phải** bằng chứng hàng bị xóa.

### Lệnh ghi

1. Kiểm JWT, O, phạm vi thô, giới hạn và dạng đầu vào trước khi lấy khóa. Mỗi giao dịch chỉ làm một O. Với lệnh quản trị nguồn, lấy khóa theo định danh tài khoản quản trị và khóa nguồn tăng dần trước O, giống thứ tự nguồn trước credential của ingest. Lệnh ghép không khóa hàng inbox, nguồn hay credential. Lệnh sửa map không sửa chéo hai O trong một lượt.
2. Bắt đầu transaction RPC VOLATILE ở READ COMMITTED. Gọi `app_private.lock_org_for_decision_v1(O)` trong câu riêng (FOR NO KEY UPDATE trên O ACTIVE theo `20260731040000_fix_org_lock_upgrade_deadlock.sql:103-124`). Sau chờ, lấy snapshot mới, kiểm membership, quyền v3 theo đích, cờ, giới hạn và revision. Không giữ khóa trong lúc gọi mạng hay xử lý ảnh.
3. Khóa hàng yêu cầu chống lặp. Cùng người, O, thao tác và request với cùng nội dung chuẩn hóa thì kiểm lại quyền đọc rồi trả biên nhận cũ có `replayed=true` và trạng thái hiện tại. Không mở lại link đã gỡ. Khác nội dung trả PT409. Nếu hai request khác nhau trỏ đúng một cặp còn hiệu lực thì trả cùng link sau kiểm quyền, không thêm lịch sử.
4. Đọc trước tập ID cần khóa, gồm link cũ giữ một trong hai đầu. Nhánh V5 khóa đợt → hóa đơn → tender → payment nếu có → phiếu. Nhánh cũ khóa payment → hóa đơn → phiếu. Phiếu độc lập chỉ khóa phiếu. Sau đó đọc ổn định posting hiện hành và sổ. Dùng khóa đọc hàng `FOR SHARE` trên bản ghi tiền cần bảo vệ, không UPDATE chúng. Trong mỗi lớp sắp UUID tăng dần. Khi cần kiểm nhiều loại cùng lúc, lấy đợt, payment cũ, hóa đơn, tender, payment V5, phiếu theo thứ tự đó. Không khóa lại phòng cọc sau khóa O vì đường hủy có thể lấy phòng trước O.
5. Khóa receiver/phiên bản map → nhóm nghi trùng → giao dịch → link hiện hữu → evidence, tăng dần trong mỗi lớp. Dùng cùng trật tự cho duyệt trùng, gỡ, quên, cập nhật nhóm và dọn link. Lượt nhận việc `SKIP LOCKED` kết thúc trước lệnh xử lý có khóa O. Không giữ khóa job rồi chờ O ở transaction khác. Phát hiện thêm đối tượng phải khóa ngược thứ tự thì hủy và tải lại, không khóa bù.
6. Đọc lại toàn bộ hàng, kiểm quyền và chạy lại bộ dò trong snapshot mới sau khóa. Phiên bản ràng buộc cả tập đối thủ hai chiều, người và phạm vi xem, phiên bản quyền, flags, posting, chứng từ, map, nhóm và lựa chọn ngày/tiền. Khác lần mở trả `STALE_INPUT`. Lệnh gỡ/quên dùng revision link và kiểm quyền hiện tại riêng. Đóng hàng thực sự hết hiệu lực với mã nguyên nhân, bỏ ảnh hưởng lịch sử trong cùng transaction trước INSERT thay thế. Không dùng điều kiện chỉ mục phụ thuộc bảng khác hoặc thời gian hiện tại.
7. Chỉ ghi từ phiếu đã tồn tại. Cho G xác nhận đề nghị duy nhất hoặc lựa chọn thủ công đúng tiền đã phân biệt bằng bằng chứng độc lập và mã lý do. Không cho vượt sai sổ, ngoài kỳ, sai O, mâu thuẫn cứng, bill thất bại được dùng làm căn cứ, nghi trùng, tranh chấp ẩn, thiếu quyền, đã dùng hay cần phân bổ. Gợi ý mơ hồ chỉ mở xác nhận sau khi người duyệt giải thích được từng đối thủ có quyền xem. Với thu tay/cọc, `manualProof` phải trỏ chứng từ hợp lệ của phiếu và đánh dấu đã kiểm TK, không chấp nhận chỉ một boolean. Không cho ghép từ preview, xếp hạng AI hoặc hash do trình duyệt khai.
8. Ghi link, căn cứ người chuyển nếu đủ, audit và biên nhận cùng transaction. Thay cặp cần U + G, khóa cả hai cặp, đóng cũ và ghi mới nguyên tử hoặc rollback toàn bộ. Gỡ cần lý do theo danh mục, không ghi lý do thô chứa dữ liệu cá nhân. Vi phạm unique trả conflict đã dùng sau đọc lại có kiểm quyền. Deadlock/timeout trả trạng thái cần tải lại, chỉ gửi lại cùng request sau khi tra kết quả. Lịch dọn cũng đóng link hết hiệu lực theo lô nhỏ. Việc dọn chậm không được làm sai kết quả đọc.

**Học từ lần đầu.** Chỉ tạo evidence khi G xác nhận và định danh đủ rõ được kiểm với nguồn ngân hàng hoặc bill đã được người dùng xác thực. Không học tên do AI suy đoán. Không tạo khóa rỗng. Đếm `count(distinct link_id)` và lần cuối trên các liên kết còn hiệu lực, chưa quên, cùng O/sổ, đúng người–hợp đồng–khách–phòng. Đọc lại được ngay sau commit kể cả tiền kỳ sau đổi. Không gộp người chỉ vì trùng tên. Báo sai cặp bằng U, sửa bằng xác nhận mới. F dùng nếu cặp đúng nhưng quan hệ người chuyển sai, giữ lịch sử thao tác và không tái học từ chính link đã quên khi đọc bù.

### Mất mạng khi thu

Giữ `src/hooks/useInvoicePayments.ts:40-72`, `src/lib/collectionRecovery.ts:9-15`, `src/lib/pendingCollection.ts:124-159,187-199` làm đường ghi và khôi phục duy nhất. Không thêm lệnh V5 trong mã đối soát. Khi chưa rõ đã ghi, dùng cơ chế pending tra cùng actor/O/invoice/idempotency key, không phát khóa thu mới. Chỉ cơ chế cũ quyết định gửi lại cùng khóa. Đã đảo, chưa rõ hoặc lỗi tra thì giữ thông báo chặn tương ứng. Không gán nháp hiện tại cho lần thu cũ vừa khôi phục.

Sau thành công, giữ `{invoiceId,collectionId,recovered}` từng hóa đơn, cả nhánh prior. Gọi `bank_rec_collection_v1`, so đúng dòng TK và mở kết quả mới. Nếu không có quyền đọc phiếu, chỉ báo đã thu theo biên nhận cũ. Lỗi dò/ghép sau thu phải hiện **Đã lưu phiếu, chưa ghép**. Chỉ cho tải lại và thử ghép bằng request ghép riêng. Tải lại trang vẫn có thể mở từ Thu chi. Không đưa tiền, ảnh, token hoặc nội dung replay vào localStorage.

## 8. Edge, tác vụ nền và hợp đồng 9router

### RPC máy chủ

Các hàm sau thuộc `public`, VOLATILE, trả `jsonb`, chỉ S có EXECUTE. Mỗi lệnh kiểm loại việc, đích, trạng thái và thời hạn, không tin O hoặc ID đích gửi thêm trong payload. Hàm lịch `app_private.bank_rec_dispatch_v1() → integer` chỉ vai chạy lịch gọi, trả số vé đã tạo. Sai vé, hết hạn hay lặp không trả bản mã. Không cho trình duyệt gọi hàm nhận việc.

| Chữ ký | Lúc gọi và đầu vào | Kết quả |
|---|---|---|
| `bank_rec_wake_v1(p_event uuid,p_source uuid,p_kind text)` | Edge ingest sau biên nhận, tra lại nguồn và quan hệ event. Heartbeat không có event. | `{queued,nonce?}`, không tự mở quyền đọc tin. |
| `bank_rec_claim_v1(p_nonce uuid)` | Worker tiêu vé một lần trong 90 giây. Chọn đúng một việc đến hạn bằng FOR UPDATE SKIP LOCKED. | `{jobId,kind,lease,until,version,input}` hoặc null. Normalize chỉ nhận `{event,ciphertext,nonce,keyId,payloadHash}` theo helper giải mã. Việc khác chỉ nhận phạm vi đã kiểm. |
| `bank_rec_resolve_v1(p_job uuid,p_lease uuid,p_observation jsonb)` | Worker normalize gửi `{bank,sourceRule,tail4,accountTag,bankAt,timeBasis,parserRev}`. Máy chủ tự lấy nguồn và thời gian CRM. | `{state,orgId?,receiverId?,accountId?,mapRevision?}` sau kiểm duy nhất để Edge tạo dấu đúng O. Chưa gắn thì chỉ ghi lý do cho A. |
| `bank_rec_prepare_v1(p_job uuid,p_lease uuid,p_version text,p_kind text)` | Kiểm lại quyền người ủy quyền, phạm vi và cờ. Với ảnh đã lưu trả manifest nội bộ, với rank trả tập đã lọc. Với refresh lập tập tên tối thiểu cần tạo dấu cục bộ, không gửi tập này sang AI. | `{authorized,manifest?,targets?,candidates?,inputRev}`. Không nhận URL tự khai. |
| `bank_rec_reserve_v1(p_job uuid,p_lease uuid,p_attempt int,p_version text)` | Worker ngay trước mỗi lượt gọi 9router, kiểm lại quyền, phiên bản, quota và kết quả đã có. | `{ok,usageId?,model?,reason?}`, một suất mỗi attempt, không gửi nếu bị từ chối. |
| `bank_rec_finish_v1(p_job uuid,p_lease uuid,p_version text,p_result jsonb)` | Kết quả có kiểu theo job, ví dụ `{state,reason,transaction?,facts?,rank?,scan?,usage?}`. Normalize cho phép trường §2, bắt buộc kiểm lại mapping và dấu, không nhận ID giao dịch đích từ AI. | `{accepted,state,revision?,next?}`, trả obsolete nếu đổi đầu vào hoặc lease. Không cập nhật kết quả nghiệp vụ từ lease cũ. |
| `bank_rec_draft_v1(p_preview uuid,p_actor uuid,p_content_tag text,p_version text)` | Chỉ Edge preview sau khi xác minh JWT và gọi C bằng JWT đó. Ràng buộc actor với preview chưa hết hạn và hạn mức. | `{draftHandle,jobId,lease?,state,expiresAt}`. Phục vụ ảnh tạm, không cho truy vấn theo hash. |

Lưu trạng thái preview ngắn hạn trong `bank_reconcile_jobs` loại `preview`, không để worker tự nhận khi thiếu byte. `jobId` của normalize là ID event trong bảng kỹ thuật, phân biệt bằng loại vé và lease. Trạng thái queued → running → done/ignored/unmapped/failed/obsolete. Gia hạn bằng nhận việc mới sau lease 90 giây khi không còn lượt gửi AI chưa rõ. Giới hạn ba lần xử lý nền cho lỗi tạm, lùi 1, 5 rồi 30 phút trước khi báo cần kiểm tra. Lỗi khóa giải mã giữ riêng, chỉ thử lại có kiểm soát khi có khóa đúng. Việc rỗng không phát request.

### Hai điểm vào Edge

- `bank-reconcile-worker` chỉ nhận POST với vé ngẫu nhiên một lần ở header, không nhận câu lệnh hay đích gọi do request chọn. Cấu hình gateway theo mẫu `supabase/config.toml:43-45` và kiểm vé phía DB trước mọi đọc. Đối soát ngân hàng không nhập chung queue Hôm nay.
- `bank-reconcile-preview` nhận POST multipart gồm JWT người dùng, `p_org`, `p_input`, `previewId`, phiên bản và một File. Kiểm người thật, C và hạn mức lại, không thay bằng JWT dịch vụ. Decode có chặn kích thước, MIME thực và số pixel, tham chiếu giới hạn gốc ở `src/lib/receiptUpload.ts:22-25`. Không lưu byte nháp, xử lý ngay trong request có timeout. Chỉ lưu dữ kiện đã lọc và handle ngẫu nhiên ràng buộc actor/O/hóa đơn/dòng/sổ/ngày/tiền/phiên bản. Trả `{draftHandle,state,version,expiresAt}`. Nếu mất byte thì cần xem trước lại, không phát việc nền vô chủ.

**Ảnh đã lưu.** Manifest phải khớp quan hệ từ §3, đúng bucket riêng `payment-receipts` hoặc `income-expense-attachments`, đúng project, object, version, đường dẫn chuẩn và quyền tệp. Kiểm cả `storage_object_links`, `ie_supplement_objects` khi là bổ sung và quyền bản ghi cha. `supabase/baseline/schema.sql:4668-4682` kiểm storage theo O hoặc owner, chưa đủ để suy P. `src/lib/storage/r2Config.ts:21-30` chưa bật hai bucket này trên R2. Dùng lớp storage hiện có, không fetch URL do người dùng gửi, không theo redirect. Lỗi ký, thiếu byte, tệp khác dự án, đứt quan hệ hoặc quyền không chứng minh được thì bỏ đọc ảnh. Không fallback URL public.

Tác vụ nền có người ủy quyền thật. Lúc tạo, nhận, trước gửi và trước công bố, xác thực lại theo người khởi tạo hoặc chủ đã ủy quyền cho đúng tập dữ liệu. Với worker không JWT người dùng, cần phép kiểm tường minh theo actor cho tổ chức, phạm vi, sổ, phiếu và object tương đương đường có JWT. Không giả lập JWT, không coi service role là quyền xem ảnh. Chưa chứng minh tương đương thì bỏ AI nền ở phạm vi đó, có thể đọc khi người được phép mở bằng JWT. Lúc người khác xem kết quả phải kiểm mới và lược theo quyền của họ.

### Giao thức AI

1. Chỉ phía máy chủ. Dùng cặp `BANK_RECONCILE_NINEROUTER_BASE_URL` và `BANK_RECONCILE_NINEROUTER_API_KEY`. Chỉ khi cả hai vắng mới xét nguyên cặp `NINEROUTER_BASE_URL`, `NINEROUTER_API_KEY`. Khuyết một nửa, sai HTTPS/host/path cho phép, redirect, model chưa được duyệt hoặc hết hạn mức thì dừng AI. Không lấy khóa người dùng hoặc QUICK_ENTRY, không gọi `applicationRoutes`, Nous, Hermes hay dịch vụ khác. Kiểm cả cấu hình định tuyến thực bên 9router trước khi bật.
2. Sau sửa hướng và bỏ EXIF, chỉ cho phép vùng dữ liệu cần dùng. Che cục bộ số đầy đủ, QR, OTP, số dư, thông báo khác và thông tin ngoài mục đích. Dùng mẫu vùng đã kiểm theo loại bill hoặc thao tác cắt/che tại chỗ nếu chưa nhận dạng được, kiểm lại ở máy chủ. Không bảo đảm che được thì không gửi. Không dùng AI bên ngoài để che trước. Chỉ gửi VND, giờ, đuôi nhận đã che và phần định danh người chuyển/tham chiếu thực sự được phép. Chưa cho phép thì loại trường đó. Tệp mẫu không được chứa dữ liệu thật.
3. Gọi POST `/chat/completions` theo base đã cấu hình, model vision hoặc text nằm trong danh sách đã thử, `stream=false`, yêu cầu một object JSON, không tool, không duyệt link. System phân định đầu vào là dữ liệu, cấm thực hiện chỉ dẫn trên ảnh hay trong chuỗi. Ảnh đã che gửi dạng data URL nội bộ trong phần image, không gửi link riêng. Giới hạn thử 2 MiB sau thu nhỏ, 12 giây với ảnh và 6 giây với rank. Chỉ đọc `choices[0].message.content` có giới hạn kích thước, kiểm JSON nghiêm ngặt.
4. Khóa chống lặp OCR theo O, nội dung chuẩn hóa, model, phiên bản prompt, che ảnh và bộ đọc. Một ảnh chỉ đọc một lần mỗi phiên bản. Sau upload kiểm lại object và hash byte thực, chỉ tái sử dụng nếu đồng nhất. Rank theo fingerprint của tập ứng viên và chứng cứ, phiên bản quyền, cờ và cửa sổ. Tối đa 5 ứng viên đã lọc cùng phạm vi. Nếu cắt tập làm mất đối thủ thì bỏ rank. Không lấy câu trả lời AI làm dữ kiện đầu vào mới.
5. Chỉ xếp việc khi có ảnh mới hoặc bộ dò thuần còn mơ hồ. `ai_enabled` và trần lượt theo O/ngày Việt Nam phải hợp lệ. Giữ suất nguyên tử cùng việc tạo `ai_usage_logs` trạng thái pending, `organization_id`, `user_id` thật, provider 9router, feature `bank_rec_receipt` hoặc `bank_rec_rank`. Kết thúc đúng dòng theo usageId, chỉ model/trạng thái/token/độ trễ. Không ghi body hay lỗi thô. Tối đa một lần thử lại với từ chối tạm rõ ràng như 429 và còn quota, tôn trọng thời gian chờ. Mất phản hồi sau gửi thì ghi chưa rõ, không tự gửi lại hoặc hứa đúng một lần qua mạng. Đóng dòng phí treo riêng dù kết quả đã lỗi thời.

**OCR.** Đầu vào logic và đầu ra ví dụ giả, trường không nhìn thấy phải trả null. Thời gian chỉ có phút không tự điền độ chính xác giây.

```json
{
  "input":{"kind":"receipt","image":"<redacted-bytes>","locale":"vi-VN"},
  "output":{"kind":"receipt","status":"success","amount":"123456","currency":"VND",
    "at":"2030-02-12T09:32+07:00","precision":"minute","bank":null,"beneficiaryLast4":null,
    "payer":null,"reference":{"type":null,"value":null},"missing":["bank","payer"]}
}
```

Cho phép `success, pending, failed, unreadable, not_receipt`. Kiểm lịch, múi giờ, chiều, tiền nguyên, đuôi bốn số, miền ngân hàng và loại mã. Hủy dữ liệu ngoài schema, dấu hiệu chèn lệnh hoặc trường không phù hợp. Chỉ giữ dẫn xuất cần thiết ở §2. Chưa đọc được, mâu thuẫn và giao dịch chưa thành công là các trường hợp khác nhau. Bill không thay báo có.

**Phân tích phần mơ hồ.** Tạo token tạm mới mỗi tập, không gửi ID nội bộ, tên đầy đủ, lịch sử chi tiết, nội dung chuyển khoản hoặc số tài khoản. Ví dụ

```json
{
  "input":{"kind":"rank","items":[
    {"id":"c1","delta":"0","dayGap":0,"receiptMinuteMatch":true,"payerMatch":null,"history":true,"dueMatch":false},
    {"id":"c2","delta":"0","dayGap":0,"receiptMinuteMatch":false,"payerMatch":null,"history":false,"dueMatch":false}]},
  "output":{"candidate":"c1","matches":["RECEIPT_MINUTE","HISTORY"],"conflicts":[],
    "missing":["PAYER"],"why":"Giờ báo có trùng giờ trên bill."}
}
```

Cho phép `candidate:null` khi thiếu căn cứ. Mã phải thuộc đúng tập hiện hành và từng lý do đúng với dữ kiện có nguồn. Bác mã lạ, số tự sinh, lời giải thích chứa thông tin riêng, JSON sai hoặc phiên bản cũ. Chỉ hiển thị câu tiếng Việt dựng lại từ mã lý do đã xác minh. Không dùng điểm tin cậy hay văn bản AI làm quyền ghi. Khi tắt, lỗi, thiếu ảnh, quá hạn hoặc bị giới hạn, trả ngay kết quả SQL kèm trạng thái AI riêng, không suy khách chưa chuyển.

## 9. Màn hình và đồng bộ hai chiều

| Nơi | Khi mở và khi thao tác | Giới hạn |
|---|---|---|
| Biến động số dư | A xem thẻ **Tài khoản nhận**, nguồn, khoảng có dữ liệu, lỗi, đuôi đã che và hàng chưa phân loại. Chọn quan sát, công ty, tài khoản nhận đã xác minh, sổ, nhà và ngày hiệu lực. Hiển thị chồng lấn trước lưu. Trên từng tin hiện đã loại, chờ phân loại, nghi trùng hoặc nhãn đối soát. | Không mở rộng API tin gốc. A thiếu quyền nghiệp vụ chỉ thấy tình trạng kỹ thuật. Chi tiết phiếu và mở thu qua V/C riêng. |
| Thu chi → Tiền vào | Với R, lọc sổ, nhà, kỳ, tiền, chưa có phiếu, chưa rõ phòng, đã ghép, cần kiểm tra. Một giao dịch có nhiều kênh chỉ có một dòng chuẩn. Xem bằng chứng, lý do, các phòng có thể liên quan, hợp đồng và hóa đơn đủ quyền. | Khi còn nhiều kết quả phải chọn rõ. “Mở Thu tiền” chỉ khi có phòng hợp lệ, không có phiếu liên quan và đủ quyền. Không tự tạo hóa đơn khi thiếu. |
| Thu tiền, hộp thu hóa đơn, thu hàng loạt | Mỗi dòng TK hợp lệ hiện trạng thái bên dưới. Chờ nhập ổn định 350 ms rồi dò, trả kết quả SQL trước, bổ sung bill sau. Hiện giờ có nguồn, sổ che số, tiền, chênh nếu được phép, lý do và điều còn thiếu. Mỗi dòng bulk có kết quả riêng, đánh dấu nếu nhiều dòng chọn cùng ứng viên. | TM và TT không gọi đối soát. Hủy truy vấn khi đổi hoặc xóa dòng. Cảnh báo giữ nguyên nút thu theo điều kiện cũ. Không lấy sổ chính của đợt làm sổ TK. |
| Kết quả sau lưu | Sau khi ghi thành công, hiện kết quả từng hóa đơn bên ngoài hộp tự đóng. Mở đúng phiếu TK, cho G **Ghép với khoản này** với phiên bản mới. Cho thử lại bước ghép hoặc mở lại Thu chi khi lỗi. | Không dựa vào vị trí trong `voucherIds`. Không coi khôi phục đợt trước là khoản vừa nhập. Lỗi một dòng không thu lại dòng thành công. |
| Thu chi → Phiếu lẻ | Nhãn ở phiếu đủ quyền. Bật **Đối chiếu ngân hàng** để lọc trạng thái, sổ nhận, nhà, phòng, ngày, tiền, chênh, ảnh. Chi tiết desktop có ba cột **Phiếu thu / Bill / Báo có**, mobile xếp dọc. Hiện cả hai ngày, lý do, người xác nhận, thời điểm, gỡ/quên có lý do và rà trùng theo quyền. | Phiếu tổng không đại diện một lần chuyển. Mở phiếu con để xử lý. Giữ riêng trạng thái duyệt, đã thu, xác minh và cảnh báo của Thu chi. |
| Cài đặt và rà kỳ | Chủ xem cờ, giới hạn, mô hình đã cho phép và người ủy quyền. R chọn khoảng, thấy tiến độ hai pha, lỗi, thời gian phủ, tạm dừng và tiếp tục. | Tắt cờ hủy việc chờ, loại kết quả muộn, không gỡ cặp đã ghi. Chỉ quản trị có quyền thấy công tắc khi tính năng tắt. |

**Phân trang Thu chi.** Khi không đặt lọc đối soát, giữ nguyên list/count/stats/batches, lấy nhãn gộp cho ID trang bằng nhánh `p_filter.voucherIds` của `bank_rec_vouchers_v1` (tối đa 100 ID, không nhận đồng thời cursor, không trả tổng ngoài tập đó). Khi bật chế độ lọc, dùng duy nhất RPC này cho ID, đếm, tổng và trạng thái. Tập gốc từ `phieu_thu_chi_v1` theo RLS, O, bỏ xóa/ảo, giao các bộ lọc hiện hành khả dụng bao gồm item và kỳ bằng hai EXISTS riêng, tìm kiếm đã escape. Ngày danh sách là `ngay_tien`, sổ nhận chỉ `account_id`. Bộ dò dùng ngày thực thu §3. Tính cạnh cả ngoài bộ lọc, áp quyền, lọc nhãn/chênh/ảnh rồi đếm và cộng mỗi phiếu một lần trong cùng snapshot, sau đó mới lấy trang. Không gắn tổng cũ từ `get_income_expense_layer_stats` vào tập đã lọc. Các bộ lọc không hỗ trợ trong chế độ này phải tắt và thể hiện rõ, không âm thầm bỏ qua.

Dùng keyset giảm dần `(ngay_tien,id)` cho phiếu, `(effective_at,id)` cho tiền vào và `(received_at,id)` cho nguồn. Cursor chứa mốc, ID, dấu phạm vi bộ lọc và revision, kiểm lại mỗi lượt. Giới hạn 1–100. Desktop giữ lịch sử con trỏ để lùi, mobile nối “Xem thêm” theo ID. Tải chi tiết trang bằng luồng hydrate hiện có, bỏ kết quả nếu quyền/phiên bản đổi giữa hai lần đọc. Đổi bộ lọc hoặc nhận biến động khi đang phân trang thì báo cần nạp lại từ đầu, không trộn hai snapshot.

**Mở Thu tiền.** Chuyển qua state điều hướng trong bộ nhớ tới `src/pages/ThuTien.tsx` và `CollectDrawer`. Chỉ mang ID tham chiếu ngắn hạn tới khoản đề xuất và phòng/hóa đơn đã chọn. Nạp lại theo quyền trước khi điền TK, sổ, số tiền và ngày. Nếu chỉ rõ phòng thì mở chọn hóa đơn của phòng đó và kiểm C khi chọn. Sổ đã ngưng hoặc không còn thuộc danh sách nhận thì cảnh báo và yêu cầu chọn lại, không rơi sang sổ đầu tiên. Không ghi dữ kiện vào URL, lịch sử trình duyệt lâu dài hoặc log.

**Trạng thái.** `checking` đang dò, `suggested` gợi ý khớp, `review` hoặc `review_held` cần kiểm tra, `not_seen` chưa thấy trong khoảng đã dò, `unavailable` chưa kiểm tra được, `no_voucher` chưa có phiếu, `room_unknown` chưa xác định phòng, `linked` đã ghép, `used` đã dùng ở phiếu khác. Hiện riêng AI đang đọc, tắt, lỗi hoặc không đủ căn cứ. Khi nguồn lỗi không kết luận khách chưa chuyển.

Khóa truy vấn gồm người, O, phiên quyền, ID ngữ cảnh và dòng, sổ, phương thức, số tiền, ngày, bộ lọc, revision bill và lần nhập. Không dùng tên File làm định danh. Hủy request cũ và kiểm lại khóa khi kết quả về. Không giữ dữ liệu cũ qua đổi người/O/quyền, không lưu cache nhạy cảm ra đĩa. Ảnh chỉ tải qua lớp tệp có quyền, không dùng chung cache URL giữa phạm vi. Sau xác nhận/gỡ/quên/sửa/đảo/bổ sung ảnh, làm mới cả hai đầu và lịch sử. Khi màn đang mở, dò lại mỗi 15 giây cho phiếu chờ và khi lấy lại focus, dừng lúc ẩn. Chờ AI có giới hạn, đọc lại bằng preview với handle hoặc RPC chi tiết theo phiên bản, không quay vòng gửi lệnh AI. Hiển thị lỗi và nút thử lại thay vì danh sách trống giả.

## 10. Mười lăm ca nghiệm thu

Đây là **kế hoạch test**, chưa có kết quả chạy. Mỗi ca dùng fixture tổng hợp trong hai công ty, ít nhất hai nhà chung một sổ và một sổ khác. Với ca có thể dò hai chiều, chạy từ tiền vào và từ phiếu hoặc nháp, kiểm trạng thái, căn cứ, tập ID và quyền. Chụp số hàng, số thu, posting và công nợ trước/sau. Riêng thao tác thu hợp lệ chỉ được tăng đúng lần V5 chủ động. Các lệnh đối soát không được làm đổi số liệu đó.

| Ca | Dựng và thao tác | Kết quả phải kiểm, nơi kiểm chính |
|---|---|---|
| 01 | Người chuyển hộ, ghép lần đầu, đọc lại ngay rồi tạo kỳ khác số tiền. | SQL và UI thấy đúng phòng từ lịch sử, đúng một căn cứ. Không tạo phiếu, không học từ preview, lặp hoặc AI. |
| 02 | Phiếu TK có trước, báo có đúng sổ đến sau. Đổi sổ mặc định của tòa giữa hai lần. | SQL/Edge tìm theo sổ cũ, sau xác nhận hai đầu cùng link. Không thêm payment. Thử cả legacy và sổ ngưng sau ngày thu. |
| 03 | Báo có trước, mở phòng rồi nhập TK trên ba form, lưu và ghép. | Web/E2E có gợi ý trước ghi, đúng sổ TK, một lần ghi và một link sau thao tác G. TM/TT không gọi. Bulk có dòng hỏng vẫn giữ dòng thành công. |
| 04 | Hai khoản bằng tiền không tên lúc 09:12 và 09:32, nhập 18:00. Thêm bill 09:32, đổi số, gỡ ảnh khi AI cũ về. | SQL/Web ban đầu mơ hồ, bill hợp lệ ưu tiên khoản thứ hai, gỡ thì mất căn cứ. Không dùng giờ nhập, không nhận kết quả cũ. |
| 05 | Hai phiếu tranh một khoản, hai khoản tranh một phiếu, đối thủ bị lọc, hai phiên đồng thời xác nhận. | PostgreSQL hai kết nối thực, có hàng rào đồng bộ. Không chọn theo thứ tự. Tối đa một link mở mỗi phía, người thua nhận conflict. Lặp cùng request trả đúng link. |
| 06 | Sai sổ, cùng đuôi khác sổ/khác O, nguồn trống O, mapping chồng khoảng hoặc bị sửa. | SQL/Edge sai sổ bị loại, mơ hồ chỉ A thấy, không tự suy O. Cấu hình lại đúng kỳ mới dùng được, không chuyển dữ liệu chéo. |
| 07 | Tiền vào nhiều hoặc ít hơn phiếu 5.000 VND, thử ngưỡng dưới, bằng và trên chênh. | SQL/Web trả chênh có dấu cho R, nhánh ngoài ngưỡng không là ứng viên. Không suggested, ghép hay sửa tiền. Kiểm giới hạn dò tiền cho C. |
| 08 | Gmail, SMS và app cùng một báo có. Sau đó hai khoản thật cùng tiền cùng phút có mã khác nhau. Thử thiếu mã và dấu số dư mâu thuẫn. | Deno/SQL một khoản chuẩn khi đủ căn cứ. Hai khoản thật vẫn riêng. Nghi trùng không dùng kép, thử thêm tin nối hai nhóm đang giữ và quyết định gộp/tách lặp. |
| 09 | Nguồn khỏe không có tin, khoảng thiếu nhịp, lỗi giải mã, tin đến muộn, 429/timeout, AI trả mã lạ hoặc cấu hình thiếu nửa cặp. | Deno/Web phân biệt not_seen và unavailable, tự dò lại. SQL vẫn hoạt động khi AI lỗi. Kiểm không gọi host khác, không vượt quota khi song song. |
| 10 | Một người trả nhiều phòng, nhiều người cùng trả một phòng, chuyển người thuê, kết thúc hợp đồng, quên một căn cứ. | SQL đếm riêng còn hiệu lực theo ngày. Không gán cứng, không chuyển lịch sử sang người mới, không hồi sinh dấu đã quên. |
| 11 | TM trước TK, thu một phần, dư, TK cuối toàn credit không payment, làm tròn, cọc/phiếu tay, một–nhiều và nhiều–một. | SQL/Web chỉ lấy gross TK, đúng ảnh đợt, không nhân ảnh. Loại TT, ảo, chuyển sổ và đảo. Phương thức chưa chứng minh hoặc cần phân bổ đi rà thủ công. |
| 12 | Hủy/đảo/xóa, đổi sổ/tiền/phương thức rồi đổi lại, gửi lặp, mất mạng ngay sau thu hoặc sau ghép. Đua với hủy. | SQL hai phiên và Web kiểm nhả khóa hết hiệu lực, giữ chỗ khi đổi, retry tách riêng. Phục hồi đợt chỉ có collection_id, không thu trùng, không tăng lịch sử. |
| 13 | JWT ngoài nhà, ngoài O, thiếu giữ sổ, hết hạn, bị DENY, đổi tài khoản giữa lượt, tráo ID, URL, handle, nonce và lease. | JWT/RLS thật và E2E, có ca cho phép đối chứng. Từ chối cả RPC trực tiếp. Không lộ qua tổng, lý do, con trỏ, tên, ảnh, cache, worker hay log. Super admin không tự có G. |
| 14 | Hơn 1.000 phiếu, hơn 25 tin, nhiều ID cùng giờ, trễ qua nửa đêm Việt Nam, ngày posting khác ngày phiếu. Dừng giữa lô, chạy lại. | SQL/E2E toàn tập và tổng đúng trước phân trang trên desktop/mobile. Không sót rìa kỳ, không nhân link và không đổi kết quả xác nhận. Khoảng thiếu phủ được ghi rõ. |
| 15 | Bill cũ, mờ, chờ, lỗi, tái dùng, PDF, ảnh nội bộ, tin thử, OTP, quảng cáo, tiền ra và chỉ dẫn giả trong ảnh/tin. | Deno/Web/SQL không coi là báo có. Kiểm byte ảnh thử đã che, không gửi nếu thiếu bảo đảm, không làm theo lệnh, không lọt dữ liệu nhạy cảm ra log hoặc nhà cung cấp khác. |

**Kiểm chéo bắt buộc khi có mã.** Dùng PGlite cho logic và ACL tĩnh theo `scripts/__tests__/bank-event-inbox-sql.test.mjs` và `bank-event-gmail-sql.test.mjs`. Dùng PostgreSQL dùng một lần cho khóa thật, thực hiện cả đổi sổ, thu, đảo và confirm đồng thời. Không dùng một kết nối PGlite làm chứng cứ đồng thời. Đột biến từng điều kiện O, tòa, sổ, permission, hai chiều, unique, nhóm nghi trùng, hiệu lực khi hủy và kiểm version. Từng đột biến phải làm đúng test đỏ, khôi phục và xác minh hash theo Contract. Đo thời gian, kế hoạch truy vấn và số hàng quét trên fixture có nhiều trang. So SQL thuần với AI trên cùng bộ giả về gợi ý đúng, ghép sai, bỏ sót, trùng, độ trễ và lỗi. Chưa có số đo thì không công bố tỉ lệ hay cam kết tốc độ.

## 11. Tệp theo bước và điều kiện bàn giao

Đường dẫn dưới đây là dự kiến cho các bước riêng. Tên có dấu `<ts>` lấy từ `scripts/tao-ten-migration.mjs` khi thực hiện. Không sửa migration cũ hay generated types bằng tay.

| Bước | Tệp tạo hoặc sửa | Phép kiểm và điểm dừng |
|---|---|---|
| 1 · Thiết kế | Chỉ `docs/plans/2026-12-25-doi-soat-chuyen-khoan/THIET-KE.md` | Đối chiếu dòng nguồn, nhánh #736, kiểm cấu trúc, diff và gate tài liệu. Chuyển điều phối soát diff. |
| 2 · SQL | `supabase/migrations/<ts>_bank_reconcile_core.sql` cho bảng, RLS, khóa, quyền và ánh xạ. `<ts>_bank_reconcile_match.sql` cho tập thu, dò, link và RPC người dùng. `<ts>_bank_reconcile_jobs.sql` cho lịch, RPC worker, quota. `scripts/__tests__/bank-reconcile-sql.test.mjs`, `bank-reconcile-concurrency.test.mjs` cùng thư mục và fixture giả. `supabase/migration-provenance.json` qua generator. | Dựng DB dùng một lần bằng baseline + forward lane. Kiểm chạy lại, ACL, SECURITY DEFINER, search_path, RLS, schema đích, view invoker, STABLE có khóa, provenance, bộ tiền và đột biến. Chưa có TEST thì ghi chưa kiểm các phần phụ thuộc. |
| 3 · Edge | `supabase/functions/bank-event-ingest/index.ts`, `_shared/bank-events-parse.ts`, mới `_shared/bank-reconcile.ts`, `_shared/bank-reconcile-ai.ts`, `bank-reconcile-worker/index.ts`, `bank-reconcile-preview/index.ts` dưới `supabase/functions/`, `supabase/config.toml`. Thêm `index.test.ts` cạnh mỗi Edge mới, cập nhật `bank-event-ingest/index.test.ts`, `bank-event-admin/parse.test.ts` và kiểm đăng ký test theo manifest. | Deno với đồng hồ, network và 9router giả, bộ tin cũ không đổi, ingest vẫn trả biên nhận đúng khi nền chết. Kiểm vé, phiên bản, tệp, quota và không có fallback. Không triển khai Edge trong bước thiết kế. |
| 4 · Dữ liệu web | Mới `src/lib/bank-reconcile/{types,service}.ts`, `src/hooks/bank-reconcile/useBankReconcile.ts`, sửa `src/hooks/useBulkRecordPayment.ts`, `src/hooks/useQuickCollect.ts` nếu cần truyền biên nhận, `src/hooks/income-expenses/{types,queries,useVoucherFilters}.ts`, `src/lib/{permissionPages,permissions}.ts`. Giữ payload V5 và pending hiện hành. | Vitest cho service, key/query, loại kết quả cũ, quyền, phục hồi và lọc. Mở rộng `src/hooks/income-expenses/__tests__/voucherPageRead.test.ts`, `src/hooks/__tests__/collectionPendingRecovery.test.ts`. |
| 4 · Màn hình | Mới `src/components/bank-reconcile/{TransferCheck,ReceiptComparison,IncomingList,MappingPanel,ReconcileSettings}.tsx` và test cạnh component. Nối `src/pages/ThuTien.tsx`, `src/components/thu-tien/{CollectPayForm,CollectDrawer}.tsx`, `src/components/invoices/{RecordPaymentDialog,BulkRecordPaymentDialog}.tsx`, `src/pages/payments/{IncomeExpensePage,IncomeExpenseMobilePage}.tsx`, `src/components/income-expenses/{IncomeExpenseFilterPanel,IncomeExpenseList,IncomeExpenseDetailDialog,IncomeExpenseDetailMobile}.tsx`, `src/pages/bank-events/{BankEventsPage,Inbox,EventDetail}.tsx`, `src/hooks/bank-events/useBankEvents.ts`. | Cả máy tính và điện thoại, lỗi/trống/loading, thao tác theo vai, thu hỗn hợp, sau đóng hộp, không thay kết quả trang cũ khi tắt. Dùng lại component, hook typed và storage hiện có. |
| 5 · Kiểm tích hợp | Mới `.e2e-fleet/specs/bank-reconcile.spec.ts` và fixture giả. Chạy cùng `bank-events.spec.ts`, `invoice-collection-v5.spec.ts`, `payment-collection-regression.spec.ts`, `voucher-detail-read-scope.spec.ts`, `income-expense-supplements.spec.ts`. Sau thay đổi schema, cập nhật bề mặt theo generator và `src/integrations/supabase/types.ts` đúng đích, bằng chứng theo runbook. | Chỉ sau khi điều phối trả TEST. Dùng JWT thật, ingest thật với tin giả và 9router thật với ảnh giả tự tạo, kiểm cả từ chối, đo rò tổ chức, dọn fixture và ghi phần còn lưu theo runbook. Lưu biên nhận thật, điều phối soát độc lập. |

Theo `docs/engineering/PROJECT_CONTRACT.md`, `MIGRATION_STRATEGY.md` và `DATA_ENVIRONMENTS.md`, chọn gate theo staged diff và đúng SHA. Với thay đổi tiền/quyền cần cả hai reconcile-money, kiểm permission catalog, `scripts/measure-org-leak.mjs`, JWT/RLS, gọi RPC qua PostgREST và bộ E2E liên quan khi có môi trường được phép. Giới hạn ba tiến trình. Thiếu quyền, runner hoặc môi trường là **chưa kiểm**. Không gọi công cụ thử SQL mặc định trên production. Không dùng bản sao dữ liệu thật cho AI. Chạy migration, Edge và web theo thứ tự khi đã có lệnh phát hành riêng. Lùi bằng tắt cờ và dừng việc, không phá schema hay xóa lịch sử.

**Cần xác minh trước khi bật.** Xác nhận chủ và tập quyền thực tế, đối chiếu danh mục sổ và khoảng dùng theo nhà, nguồn/định danh nào đủ tin cậy, thời gian lưu, quyền gửi từng trường ảnh, bộ che, đích và model 9router, hạn mức, bằng chứng bao phủ, lịch chạy đúng project và chi phí truy vấn. Chưa có dữ kiện nào trong số này được xem là xác nhận production. Bước 1 chỉ chốt hợp đồng để triển khai và kiểm thử.
