# Học có kiểm duyệt cho Hermes (đợt 2 kế hoạch trị tận gốc — chủ duyệt 31/10/2026)

**Trạng thái:** (1) job kiểm học tập, (2) kho đề xuất + trang duyệt, (4) timer: đã viết trong cùng PR (đã sửa theo review chéo
REQUEST CHANGES 31/10) — **migration `20261031041523` + `20261101064441` đã áp TEST và production 01/11 qua lane; trên production vai `hermes_store_learning` đã bật login, hai timer trên VPS (kiểm 20:40, nạp 20:55 giờ VN) đang chạy — đọc lại 10/11/2026, lượt 09/11 đều `success`; trên TEST vai này còn NOLOGIN** (runbook C→G trong PR #371). (3) tin Zalo 21:00 + duyệt qua Zalo: **đã phát hành production 10/11/2026** (mục 4) — migration
`20261105025453` áp 05/11, migration bật `20261105030528` áp 10/11 qua lane, connector production khai `actionPages: ["contract", "learning"]`,
job cron `ihome-learning-digest-2100` tạo 10/11 (4.6). Lượt 21:00 đầu (10/11) bị cron chặn trước khi chạy (`blocked_config`): không
tin nào tới Zalo, không đề xuất nào bị đánh dấu; nguyên nhân và bản sửa plugin ở 4.6.1. Bản sửa đã cài lên
hồ sơ owner trên VPS lúc 00:37 ngày 11/11 (giờ VN) và đã có tác dụng. Lượt `cron run` chạy tay sáng 11/11 đánh dấu 3 đề xuất mà
không gửi được tin (nội dung chỉ tới chủ nhờ gửi lại bằng tay, 4.6.1), nên `learning.digest` có thêm **rào khung giờ trong SQL** (4.2): migration `20261111015658` — **đã áp
TEST 13:58 VN và production 14:41 VN ngày 11/11/2026** qua lane (sao lưu đầy đủ trước mỗi lần áp).
Cài đặt/vận hành: [infra/hermes-learning-audit/README.md](../../../infra/hermes-learning-audit/README.md).
**Quy tắc công ty (Đợt 5 bot Zalo, viết 05/12/2026): CHƯA áp TEST/production** — nhân viên đề xuất quy tắc chung qua `learning.propose`,
quản trị duyệt là áp cho toàn công ty (mục 7).

**Chủ đã chốt (31/10, ~18:30):**
1. **Duyệt SAU.** Bài học có hiệu lực ngay từ lúc curator/trợ lý tự ghi; job kiểm 20:40 mỗi tối gom và đưa lên hàng duyệt. Không
   cách ly định kỳ (vd. mỗi 15 phút), không chặn trong lõi Hermes. "Duyệt" ghi nhận bài học đúng; "Bỏ" **chỉ ghi nhận** — gỡ bài
   học khỏi trợ lý do điều phối viên làm tay (mục 6). Trang duyệt nói đúng điều này.
2. **Hiện toàn bộ nguyên văn, không che thông tin khách** (SĐT, CCCD, email, STK…): công ty nhỏ, nhân viên nội bộ dùng chung;
   quyền xem/duyệt giữ là người có `users.edit`. **Vẫn che bí mật kỹ thuật** (mật khẩu, token/JWT/Bearer, khoá API `sk-…`/`sbp_…`,
   khối PEM…) vì đó là an ninh hệ thống, không phải riêng tư — chủ có thể yêu cầu bỏ sau. **Không che sau quyết định**: đề xuất
   đã quyết định giữ nguyên làm lịch sử (bất biến, không xoá — bỏ khung `redacted_at/redacted_by` của bản trước). Báo cáo đủ
   trên host vẫn 0600 (có trích đoạn hội thoại).

## 1. Vì sao

31/10 curator Hermes ("Self-improvement review") ghi tên tool đã nghỉ hưu `crm_task_create` vào skill local
`crm-task-management` của hồ sơ owner ⇒ bot báo "công cụ tạo việc CRM hiện không khả dụng" dù `crm_action_run task.create`
làm được. Nghiệm thu chạy trên hồ sơ TEST (skill chuẩn, phiên mới) nên không thấy. Chủ **giữ** tự học, chốt áp dụng "tuỳ loại":

- sở thích / cách nói chuyện / việc trợ lý ngoài CRM ⇒ tự áp dụng;
- bài học về cách **ghi** dữ liệu CRM ⇒ chỉ là đề xuất, phải được duyệt; duyệt ở **cả hai** nơi: Zalo mỗi tối (nhanh) và
  trang CRM (xem kỹ, tra lịch sử).

## 2. Luồng

```mermaid
flowchart LR
  C[Curator / trợ lý sửa skill, bộ nhớ] --> P[(Hồ sơ Hermes trên host)]
  P -->|20:40 VN, chỉ đọc, sandbox| A[learning_audit.py — làm sạch + che bí mật kỹ thuật trước khi rời hồ sơ]
  A -->|private/ 0700: báo cáo đủ| R[(Chỉ user job kiểm)]
  A -->|outbox/ 0640: chỉ đề xuất| I[ingest.mjs — login riêng ∈ hermes_learning_ingest; 20:55 VN + sau kiểm]
  I --> T[(app_private.hermes_learning_proposals + hermes_learning_audit_runs)]
  T -->|users.edit, phân trang, lần kiểm cuối| W[Web: Cài đặt › Hermes › Bài học chờ duyệt]
  T -->|21:00 VN — cron Hermes gọi learning.digest, mục 4| Z[Tin Zalo của bot cho chủ]
  Z -->|"duyệt 1,3" / "bỏ 2"| D[crm_action_run learning.decide — luôn xem trước]
  W --> X[Lõi quyết định một lần]
  D --> X
  X --> O[Điều phối viên: duyệt ⇒ đưa vào skill chuẩn; bỏ ⇒ curator rollback / gỡ mục bộ nhớ]
```

Chủ đích: đề xuất là **bản ghi quyết định**; job chỉ đọc nên không chặn trước hiệu lực của bài học (curator ghi ngay sau
phiên). Bài học sai vẫn được phát hiện trong ≤ 24 giờ, đi duyệt, rồi gỡ. Chặn trước cần hook trong Hermes — đợt khác.

## 3. Dữ liệu (migration `20261031041523_hermes_learning_proposals_v1`)

| Thành phần | Ghi chú |
|---|---|
| `app_private.hermes_learning_proposals` | công ty, người dùng, trợ lý (FK `hermes_assistants`), hồ sơ, `seq` theo công ty, loại (`skill_crm_write`/`memory_crm_write`/`audit_warning`: cảnh báo của job kiểm), tiêu đề ≤ 200, nội dung ≤ 4000 (có chữ, không ký tự điều khiển), nguồn (jsonb ≤ 4096 B **dạng chữ**), lúc phát hiện, lúc nạp, khoá chống trùng `UNIQUE(công ty, dedupe_key)`, trạng thái pending/approved/rejected, người/lúc/ghi chú/kênh duyệt, `decision_request_id`. RLS bật, không cấp bảng cho vai nào; trigger: quyết định một lần rồi **bất biến làm lịch sử** — không sửa nội dung, không quyết định lại, không xoá (chủ chốt 31/10: không che sau quyết định) |
| `app_private.hermes_learning_audit_runs` | "lần kiểm cuối" theo (công ty, người dùng, hồ sơ): mốc job kiểm (giữ mốc lớn nhất) + lúc nhận; job nạp ghi mỗi lần chạy, kể cả không có đề xuất |
| `public.hermes_learning_review_v1(p)` | người giữ `users.edit` (qua `require_perm_v1`, thành viên đang hoạt động, chưa nghỉ việc): đang chờ 20/trang theo số (`pendingAfterSeq` → `nextPendingAfterSeq`), lịch sử 20 dòng/trang (đủ nội dung và nguồn, để xem lại và lấy mã gỡ), con trỏ `(decidedAt µs, id)`, `audits` ≤ 20. Trang luôn dưới 1 MiB (đo bằng 20 đề xuất dài tối đa) |
| `public.hermes_learning_decide_v1(p)` | ≤ 20 đề xuất/lần, `approve`/`reject`, ghi chú tuỳ chọn ≤ 500; cùng `requestId` của cùng người ⇒ trả lại kết quả cũ (`replayed`), khác nội dung ⇒ PT409; đã quyết định ⇒ PT409; ngoài công ty ⇒ 22023 |
| `app_private.hermes_learning_apply_v1(…, p_via)` | lõi dùng chung trang web (`crm_ui`) và thao tác connector (`hermes_connector`, mục 4) |
| Đợt 3 (`20261105025453`, **đã áp production 05/11/2026**) | cột `announced_at` (mốc "đã báo" của tin 21:00, đặt một lần khi còn chờ — guard bất biến dựng lại cho đúng bước này); `public.hermes_learning_action_v1` (vỏ INVOKER) → `app_private.hermes_learning_action_step_v1` (DEFINER) cho `learning.digest` / `learning.decide`; khoá `assistant.learning_review` seed TẮT (mục 4) |
| `app_private.hermes_store_learning_ingest_v1(p)` | **chỉ** vai NOLOGIN riêng `hermes_learning_ingest` (không còn cấp cho `hermes_store_executor`); 0..25 đề xuất/lô + `auditGeneratedAt`; kiểm thành viên + trợ lý ACTIVE; trùng khoá bỏ qua, trả riêng `rejectedDuplicates` (trùng đề xuất đã bỏ) |

Xác thực của job nạp: login riêng `hermes_store_learning` (migration `20261101064441` tạo NOLOGIN, `scripts/hermes-learning-login.mjs` bật bằng verifier) chỉ thuộc `hermes_learning_ingest`;
`store-transport.mjs` phạm vi `learning` kiểm vai trước lệnh đầu và chỉ gọi được hàm nạp (lý do ở README). Không `service_role`,
không khoá tĩnh mới, không dùng lại login kho bền của connector.

Dữ liệu rời hồ sơ: `learning_audit.py` làm sạch mọi chuỗi (surrogate lẻ, NUL, ký tự điều khiển), **che bí mật kỹ thuật** (Bearer,
JWT, `sk-…`, header Authorization, khoá dạng `key=value`, PEM, token GitHub/Supabase/Slack/AWS/Google) rồi mới cắt ngắn; thông tin
khách (SĐT, CCCD/CMND, email, STK) giữ nguyên văn theo quyết định của chủ; nguồn ≤ 2 KiB; `detectedAt` trong [lúc chạy − 365 ngày, lúc
chạy]. Báo cáo đủ (cả câu "bó tay") chỉ ở `private/` 0700; job nạp đọc `outbox/` chỉ có đề xuất; "tự áp dụng" chỉ còn đếm (băm),
không chép nội dung bộ nhớ.

## 4. Tin Zalo 21:00 + duyệt qua Zalo (đợt 3 — đã phát hành production 10/11/2026)

**Trạng thái (10/11/2026):** PR đợt 3 (nhánh `claude/hermes-learning-zalo-2100`): migration `20261105025453_hermes_learning_action_v1`
(**đã áp**; production 05/11), trang connector `learning` (chỉ nạp khi host bật `actionPages: ["learning"]`), nhãn khoá web, skill chuẩn
`ihome-crm-bai-hoc`. Migration **bật** `20261105030528_hermes_learning_actions_activation_v1` (**đã áp production 10/11 qua lane**; + file lùi
`docs/plans/hermes-crm/revert/hermes_learning_actions_activation_revert_v1.sql`, khuôn `action-activation-sql.test.mjs`) ở PR thứ hai, nhánh
`claude/hermes-learning-zalo-2100-bat` dựng trên nhánh đợt 3. Job cron 21:00: điều phối viên đã tạo 10/11 theo 4.6 (job
`ihome-learning-digest-2100`, lịch `0 21 * * *` theo múi giờ hồ sơ) — PR không tạo job. Canary chỉ đọc sau áp: `crm_action_list` của owner
liệt kê `learning.digest` và `learning.decide` trong `items`.

### 4.1 Đường gửi: cron "live" của Hermes trên hồ sơ owner

| Phương án | Ưu | Nhược |
|---|---|---|
| **A. Cron Hermes** `deliver: zalo_personal:<uid của chủ>` (adapter `infra/hermes-zalo-native/adapter.py` cho phép live cron, cấm send chung) | đúng nick bot, đúng DM chủ, không thêm worker; chủ trả lời ngay trong DM | nội dung qua LLM (giảm bằng: connector dựng sẵn `message`, prompt chỉ "gửi nguyên văn"); `outcome_unknown` đóng băng kênh tới khi đối soát |
| B. Outbox DB + worker Zalo (kiểu `task_reminder_outbox`) | tất định | worker chưa có vòng claim cho outbox (grep `worker/` trống); giờ yên 21→7 chặn tin 21:00; đổi worker phải dựng lại sidecar `hermes-owner` |

**Chọn A**; B khi outbox nhắc việc của worker đã chạy thật. Phải kiểm trên VPS trước khi tạo job (4.6): cron Hermes bản đang chạy có bỏ gửi
khi câu trả lời là `[SILENT]` không. Job cron chạy phiên riêng nên phiên DM chính hiểu "duyệt 1,3" nhờ skill chuẩn (4.5), không nhờ ngữ
cảnh cron.

### 4.2 Thao tác `learning.digest`

- Không tham số. Bước SQL lấy tối đa **10** đề xuất `pending` của CẢ công ty mà `announced_at IS NULL` (theo số), đặt `announced_at` (cột
  mới; guard bất biến cho đúng bước này: một lần, khi còn chờ — quyết định sau đó giữ nguyên mốc), trả `{announcedAt, pendingTotal,
  items:[{seq,kind,title,content ≤ 300 ký tự}]}`. Trần 10 = đúng số dòng tin tối liệt kê (`LEARNING_DIGEST_MAX_ITEMS` của
  `learning-digest.mjs`; test ghép giữ hai số bằng nhau): mục đã đánh dấu không bao giờ hiện lại ở tin sau, nên mục nào được đánh dấu
  cũng phải có số trong tin (review #391: trần 20 đánh dấu 20 mà tin chỉ liệt kê được 6). Phần vượt trần **sang tối sau** (vẫn tính
  trong `pendingTotal`). Đề xuất đã quyết định trên web trước khi được báo không bao giờ được chọn (guard cấm đánh dấu nó).
- Connector (`learning-action-contract.mjs` `presentLearningDigest`, nối qua `createActionRuntime({ presenters })` chỉ khi trang được
  nạp) trả cho mô hình `{message, newCount, numbers, pendingTotal}`: `message` = `formatLearningDigest` (mỗi đề xuất một dòng, đủ mọi
  số, ≤ 1 800 ký tự: dài thì rút trích nội dung 140 → 100 → 60 ký tự rồi bỏ trích, vẫn dài ⇒ chỉ còn danh sách số trần; không bao giờ
  bỏ dòng; dòng "Còn N đề xuất khác đang chờ duyệt"; link `publicWebOrigin` + `/settings/hermes?tab=bai-hoc`; ngày theo `announcedAt`
  của SQL nên phát lại / `crm_action_status` cho đúng tin cũ); không có mục mới ⇒ `message: null`. Nội dung đề xuất không tới mô hình.
  Origin mà tin tối không nhận ⇒ connector không khởi động.
- Lớp `reversible`, chính sách `never` (dòng ở migration bật): ghi thẳng ở lượt `auto`; siết thành `always` ⇒ xem trước, không đánh dấu.
  Cùng requestId ⇒ phát lại (sổ biên nhận chung).
- **Chỉ job cron gọi — có rào khung giờ trong SQL** (11/11/2026, migration `20261111015658_hermes_learning_digest_window_v1`;
  áp TEST 13:58 VN, production 14:41 VN cùng ngày). Trước đó chỉ có tiêu đề thao tác + skill chuẩn ngăn; sáng 11/11 một lượt chạy tay đã
  đánh dấu 3 đề xuất mà không gửi được tin (4.6.1). Bất biến mới: `announced_at` chỉ được `learning.digest` đặt khi **đồng hồ database** nằm
  trong khung **[20:55:00, 21:10:00) giờ Asia/Ho_Chi_Minh** — đầu khung CÓ tính, cuối khung KHÔNG tính (20:54:59 ngoài; 20:55:00 và
  21:09:59 trong; 21:10:00 và 21:10:01 ngoài). Job nổ 21:00:00 và agent cần 1–2 phút trước khi gọi; 5 phút trước 21:00 là phần dư cho
  lệch đồng hồ giữa VPS và database.
  - Hàm thuần `app_private.hermes_learning_digest_window_v1(timestamptz)` (IMMUTABLE; NULL ⇒ false) tự đổi mốc sang giờ Việt Nam bằng
    `AT TIME ZONE 'Asia/Ho_Chi_Minh'`, nên kết quả không phụ thuộc `TimeZone` của phiên (PostgREST cho bên gọi đặt múi giờ phiên qua
    header `Prefer: timezone=`). `app_private.hermes_learning_digest_window_open_v1()` gọi hàm đó với `clock_timestamp()`. Hai hàm
    không cấp EXECUTE cho vai nào: chỉ chủ hàm `postgres` — tức bước DEFINER — gọi được.
  - Bước `app_private.hermes_learning_action_step_v1` = thân `20261105025453` giữ nguyên từng ký tự cộng ĐÚNG một khối, đặt sau khoá
    công ty và sau khối phát lại theo requestId, trước mọi lệnh ghi. Lượt GHI của `learning.digest` (pha `auto` khi chính sách `never`,
    hoặc pha `apply`) ngoài khung ⇒ `{kind:'rejected', reason:'learning_digest_outside_window'}` — cùng khuôn với `state_changed` /
    `request_conflict`. Không biên nhận, không dòng audit, không đề xuất nào đổi; requestId đó chưa bị dùng.
  - Không có đường mở khung từ bên gọi: không tham số mới, không GUC / thiết lập phiên, không header; chữ ký và kiểu trả về của bước và
    của vỏ `public.hermes_learning_action_v1` giữ nguyên. Bộ test chạy được ở giờ bất kỳ vì fixture (superuser PGlite) thay thân hàm
    không tham số: bản luôn mở cho các bài digest cũ, mốc cố định đi qua phép so thuần THẬT cho các bài khung giờ, và bản thật của
    migration cho bài đọc đồng hồ. Trên production chỉ chủ hàm (đường migration qua lane) thay được thân hàm.
  - Không bị rào: bản xem trước (pha `preview`, hoặc `auto` khi chính sách bị siết thành `always` — chỉ đọc); phát lại cùng requestId và
    `crm_action_status` (đọc biên nhận đã có, nên tin của lượt đã ghi vẫn dựng lại được ngoài khung); `learning.decide`.
  - Mốc `announced_at` vẫn là đồng hồ lúc VÀO hàm như trước; phép so khung dùng đồng hồ SAU khi đã giữ khoá công ty. Mốc ghi vì thế có
    thể sớm hơn mốc so đúng bằng quãng chờ khoá.
  - Connector: mã `learning_digest_outside_window` (`action-reasons.mjs`, lớp `rejected`, không thử lại; khai trong `REASONS` của
    `hermes-runtime/host-ownership.mjs` và trong `reasons` của thao tác) ⇒ tool trả lỗi `action_rejected` kèm câu chỉ dẫn: không gọi
    lại, không tự soạn tin; trong job tối trả đúng `[SILENT]`; trong chat báo tin tự gửi lúc 21:00. Connector bản cũ chưa biết mã này
    quy về `crm_refused` — vẫn là từ chối, không ghi.
  - Còn hở, chấp nhận: lời gọi trong chat (bot tự gọi, hay kết nối của người giữ `users.edit` khác) rơi ĐÚNG vào khung 15 phút vẫn
    đánh dấu như job ⇒ tin tối hôm đó thiếu các mục ấy (vẫn ở web và trong dòng "Còn N đề xuất khác đang chờ duyệt"). SQL không phân
    biệt được cron với chat vì cùng kết nối. Job chạy trễ quá 21:10 (gateway treo, VPS khởi động lại) ⇒ tối đó không có tin, đề xuất
    giữ nguyên chờ tối sau.
  - Lùi: `docs/plans/hermes-crm/revert/hermes_learning_digest_window_revert_v1.sql` trả đúng thân `20261105025453`; hai hàm khung giờ
    để lại (không còn ai gọi).

### 4.3 Thao tác `learning.decide`

- Tham số `{numbers: int[1..20] (mỗi số 1–9 999 999), decision: 'approve'|'reject', note?: string ≤ 500}`; số = `seq` của công ty (trùng
  số trên web, ổn định giữa các tối — trả lời tin cũ vẫn đúng mục). Số trùng ("duyệt 1-3, 2") connector khử trước khi gửi (`param.list`
  `unique`, giữ thứ tự lần đầu; token xác nhận gắn danh sách đã khử); SQL vẫn tự từ chối số trùng (22023) khi bị gọi thẳng. `parseLearningReply` là bộ đọc tham chiếu cho câu "duyệt 1,3" /
  "bỏ 2 vì …" (skill chuẩn mô tả cùng luật cho mô hình).
- SQL **luôn xem trước** — sàn trong SQL, kể cả khi dòng chính sách bị đổi thành `never` (quyết định một lần, bất biến): `preview`
  {`decision` DUYỆT/BỎ, `items` [{`number`, `kind`, `title` ≤ 120}], `note`, `effect`}; số đã duyệt / đã bỏ / không có ⇒ `warnings`;
  không số nào còn chờ ⇒ `needs_input` `learning_not_pending` (mã mới, `action-reasons.mjs`). Không cần `consentText` (không phải
  `irreversible`).
- Lượt 2: phát lại theo requestId kiểm TRƯỚC (chính lượt đã ghi làm đổi trạng thái mà basis băm); basis = md5(thao tác, quyết định, ghi
  chú, id + số các đề xuất còn chờ đã xem) và bản đã giải `{proposalIds, numbers}` phải khớp trạng thái hiện tại, lệch ⇒ `state_changed`
  (không biên nhận). Ghi: `hermes_learning_apply_v1(c.user_id, c.organization_id, ids, decision, note, requestId, 'hermes_connector')` —
  trang web thấy `via`.
- Cổng người: guard chung (khoá `assistant.learning_review` bật, có trên kết nối và trần công ty, quyền CRM `users.edit` trên ảnh chụp)
  rồi `hermes_learning_admin_v1` như trang web (thành viên đang hoạt động, chưa nghỉ việc, `require_perm_v1 users.edit` sau khoá công
  ty), rồi khoá công ty của kho đề xuất (cùng khoá với nạp / đọc / quyết định web).
- Câu mơ hồ (không số, trộn duyệt + bỏ, "duyệt hết") ⇒ bot hỏi lại theo skill, không đoán.

### 4.4 Khoá, chính sách, cổng host

- Khoá `assistant.learning_review` (mode `action`, phạm vi công ty) seed **TẮT** ở migration đợt 3; mảng riêng
  `HERMES_LEARNING_ACTION_KEYS` trong `capability-contract.mjs` (+ `.d.mts`; không nối vào FOUNDATION — test khoá 14 khoá), nhãn ở
  `src/hermes/capabilityLabels.ts`. **Promote web TRƯỚC/CÙNG lúc áp migration seed** (web từ chối khoá lạ ⇒ trang Hermes báo "Chưa đọc
  được danh sách quyền"; các RPC options chỉ liệt kê khoá đang bật nên chậm nhất là trước migration bật).
- `app_private.hermes_action_policies`: `('learning.digest','assistant.learning_review','users.edit','reversible','never')`,
  `('learning.decide','assistant.learning_review','users.edit','reversible','always')` — chèn ở migration **bật** (PR thứ hai) cùng lúc
  bật khoá; file lùi `docs/plans/hermes-crm/revert/hermes_learning_actions_activation_revert_v1.sql` (tắt khoá, xoá hai dòng; rào
  `legacy_allowlist`). Tới khi áp file bật: guard chung từ chối mọi lời gọi (thiếu dòng chính sách ⇒ 42501).
- Trang `learning`: `ACTION_PAGES`, `LISTED_PAGES` (crm_action_list nhận `page: "learning"` — nhưng **không** vào enum `page` của tools/list:
  ba tool đang 1 999 / 2 000 B và host không bật trang thì tools/list phải giữ nguyên từng byte), `PAGE_LABELS` (khuôn B),
  `ACTION_PAGE_CATALOGS.learning`. Host bật bằng `actionPages: ["contract", "learning"]` (+ `publicWebOrigin` để có link tuyệt đối). Vắng ⇒
  danh mục, mục lục và tools/list y như main `f2473ba4a` (`action-tools-budget.test.mjs`, `server.test.mjs`).

### 4.5 Skill chuẩn

`infra/hermes-skills/ihome-crm-bai-hoc/SKILL.md` (trang `learning` trong `PAGE_SKILLS` của `official-skills.test.mjs`): "duyệt N[,M]" /
"duyệt 4-6" / "bỏ N vì …" ⇒ `crm_action_run` `learning.decide` (numbers = các số N, decision theo động từ, note = phần sau "vì"); không
đoán số, câu mơ hồ thì hỏi lại; phiên vừa đưa ra danh sách đánh số khác (phiếu thu chi, việc, hoá đơn, hợp đồng) thì "duyệt N" không
kèm chữ "bài học" là mơ hồ ⇒ hỏi lại bài học hay phiếu / việc (va chạm với "duyệt lô theo danh sách vừa đọc" của `ihome-crm-thu-chi`);
đọc bản xem trước rồi mới xác nhận; `learning.digest` chỉ job cron gọi — ngoài khung 20:55–21:10 CRM trả `action_rejected` lý do
`learning_digest_outside_window`: không gọi lại, không tự soạn tin, job tối trả đúng `[SILENT]`, trong chat nói tin tự gửi lúc 21:00
và chỉ trang web; hỏi "có bài học nào chờ duyệt không?" / "gửi lại tin bài học" cũng chỉ trang web; không tự sửa skill / bộ nhớ về
cách ghi CRM — bài học loại này phải qua duyệt. `ihome-crm-ghi-chung` trỏ tới skill này (When to Use + câu "Không tự sửa…").
Điều phối viên thêm `ihome-crm-bai-hoc` vào dòng "Skill có sẵn" của SOUL owner (ngoài PR).

### 4.6 Job cron 21:00 VN cho hồ sơ owner (điều phối viên tạo — PR KHÔNG tạo job)

Điều kiện: đã áp `20261105025453` + migration bật trên production; connector production chạy bản có trang `learning` với cấu hình host
`"actionPages": ["contract", "learning"]` và `"publicWebOrigin"`; skill chuẩn đã triển khai (`deploy.sh`). Kênh Zalo của owner không còn
`outcome_unknown` chưa đối soát (xem 4.7). Plugin `ihome-zalo-native` của hồ sơ là bản có khai `cron_deliver_env_var` (4.6.1) — thiếu thì job
vẫn tạo được nhưng mọi lượt chạy đều bị chặn.

1. Kiểm cú pháp và hành vi của bản Hermes đang chạy (chỉ đọc; cờ dưới đây là MINH HOẠ, dùng đúng tên cờ `--help` in ra):

   ```bash
   docker exec -u 10003:10003 hermes-owner hermes --profile owner cron --help
   docker exec -u 10003:10003 hermes-owner hermes --profile owner cron create --help
   # Cron có bỏ gửi khi câu trả lời là [SILENT] không? Không thấy dấu hiệu này trong mã cron ⇒ DỪNG, không tạo job (báo lại để chọn B).
   docker exec hermes-owner sh -c 'grep -rn "SILENT" /opt/hermes/cron | head'
   ```

2. Tạo job (một lần; chạy lại sẽ tạo job thứ hai — liệt kê trước bằng `cron list`):

   ```bash
   docker exec -u 10003:10003 hermes-owner hermes --profile owner cron create \
     --name ihome-learning-digest-2100 \
     --deliver "zalo_personal:<uid Zalo của chủ>" \
     "0 21 * * *" "$(cat /root/ihome-hermes-cron/learning-digest-prompt.txt)"
   ```

   Bản Hermes chạy ngày 10/11/2026 không có cờ `--schedule`, `--timezone`, `--prompt`: lịch và prompt là hai tham số vị trí như khối
   lệnh trên (bản thiết kế đầu viết ba cờ đó; chạy `cron create --help` ở bước 1 để đối chiếu khi Hermes đổi bản).
   Lịch tính theo múi giờ của `hermes_time` (biến `HERMES_TIMEZONE` → `timezone` trong `config.yaml` của hồ sơ → giờ máy), KHÔNG theo
   đồng hồ container: hồ sơ owner khai `timezone: Asia/Ho_Chi_Minh` ⇒ `0 21 * * *`. Tạo xong đọc dòng `Next run` — phải ra
   `…T21:00:00+07:00`; viết `0 14 * * *` vì thấy container chạy UTC thì job chạy 14:00 VN (đã gặp 10/11, sửa bằng `cron edit --schedule`).
   `deliver` phải là đúng uid đã ghép của chủ (`HERMES_ZALO_PAIRED_UID` của hồ sơ owner) — adapter từ chối đích khác.

3. Prompt (lưu nguyên văn vào file trên host, không sửa chữ):

   ```text
   Gọi đúng một lần tool crm_action_run của connector ihomecrm (tên đầy đủ mcp__ihomecrm__crm_action_run) với {"action": "learning.digest"}:
   không params, không confirmToken, không requestId.
   Nếu kết quả có outcome = "applied" và result.message là một chuỗi: trả lời ĐÚNG NGUYÊN VĂN chuỗi result.message — không thêm, bớt,
   sửa, dịch hay định dạng lại chữ nào, không chào, không giải thích.
   Nếu kết quả là lỗi action_outcome_unknown kèm requestId: gọi tool crm_action_status (tên đầy đủ mcp__ihomecrm__crm_action_status)
   ĐÚNG MỘT lần với {"requestId": "<requestId của lỗi đó, chép nguyên văn>"}. Kết quả có outcome = "applied" và result.message là một
   chuỗi ⇒ trả lời ĐÚNG NGUYÊN VĂN chuỗi đó như trên.
   Nếu kết quả là lỗi action_rejected (kể cả lý do learning_digest_outside_window — CRM chỉ nhận lượt này trong khung 20:55–21:10 giờ
   Việt Nam): trả lời đúng một từ [SILENT]. Không gọi lại, không đổi tham số, không tự soạn tin thay.
   Mọi trường hợp khác (result.message là null, lỗi khác, needs_input, tra trạng thái không ra applied hoặc không có message, không có
   tool): trả lời đúng một từ [SILENT]. Không gọi crm_action_run lần thứ hai, không gọi tool nào khác, không thử lại.
   ```

   Khối trên là **nguồn duy nhất của prompt trong repo**; bản job đang dùng nằm trên host
   (`/root/ihome-hermes-cron/learning-digest-prompt.txt`) và trong chính job cron. Dòng `action_rejected` thêm ngày 11/11/2026 cùng rào
   khung giờ (4.2): bản trên host và prompt của job **chưa được thay** khi viết dòng này — điều phối viên chép lại khối này vào file
   trên host rồi sửa prompt của job (đọc `cron edit --help` của bản Hermes đang chạy để lấy đúng tên cờ; chưa thử trong phiên soạn).
   Prompt cũ vẫn đúng với rào mới: `action_rejected` rơi vào nhánh "lỗi khác" ⇒ `[SILENT]`; dòng mới chỉ nói rõ để mô hình không thử
   lại hay tự soạn tin.

   Vì sao tra trạng thái: `action_outcome_unknown` nghĩa là lệnh đã gửi mà mất phản hồi — SQL có thể ĐÃ đánh dấu các mục (khi đó chúng
   không bao giờ vào tin sau). `crm_action_status` cùng requestId trả đúng kết quả đã ghi kèm `message` dựng lại tất định (presenter chạy
   cả ở nhánh tra trạng thái), nên tin hôm đó vẫn tới chủ. Gọi lại `crm_action_run` thì không được: requestId mới ⇒ một lượt đánh dấu mới.

4. Thử: kiểm ở lượt chạy theo lịch, lúc chủ đồng ý: đọc `Last run` (bước 5), tin trong DM chủ và dòng audit
   `HERMES_ACTION_APPLIED` `learning.digest`; tối không có đề xuất mới ⇒ không có tin. **Không chạy tay `cron run <id>` cho job
   này**: lệnh đó không gửi được tin mà `learning.digest` vẫn đánh dấu thật (cơ chế và lần đã xảy ra: 4.6.1). Từ khi có rào khung
   giờ (4.2), lượt chạy tay ngoài 20:55–21:10 bị CRM từ chối và job trả `[SILENT]`; chạy tay TRONG khung vẫn đánh dấu mà không gửi
   được. Cũng không thử bằng cách gọi `learning.digest` trong chat (đánh dấu thật trên production).

   Gửi lại một tin ĐÃ soạn (lượt đã đánh dấu nhưng tin không tới), lúc chủ đồng ý: không gọi lại CRM. Nội dung của lượt chạy cũ nằm
   trong `<hồ sơ>/cron/output/<job>/<ngày_giờ>.md`, sau dòng `## Response`. Đặt một script in đúng nội dung đó vào `<hồ sơ>/scripts/`,
   rồi tạo job MỘT LẦN không qua agent để ticker của gateway gửi: `cron create … --no-agent --script <file> "in 2m"` (cùng `--deliver`
   như bước 2; đối chiếu tên cờ với `cron create --help`). Tin đã tới khi `logs/agent.log` của hồ sơ có dòng giao `via live adapter`
   kèm `message_id` (mẫu ở 4.6.1); xong thì xoá job tạm và script. Job không qua agent không gọi CRM nên không đánh dấu thêm gì.

5. Sau lượt chạy đầu (và sau mỗi lần đổi plugin hay nâng bản Hermes), đọc `Last run` của job:

   ```bash
   docker exec -u 10003:10003 hermes-owner hermes --profile owner cron list
   ```

   Trên production 10/11, job tạo với `--deliver zalo_personal:<uid>` vẫn `[active]` và `Next run` vẫn đúng dù cron sẽ chặn nó.
   Chỉ `Last run` của lượt chạy thật mới cho biết (`ok`, hay `blocked_config` kèm lý do).

#### 4.6.1 Sự cố lượt đầu 10/11/2026 và bản sửa plugin

Lượt 21:00 VN ngày 10/11 nổ đúng giờ nhưng `Last run = blocked_config`: `delivery platform 'zalo_personal' is not a known cron
delivery target`. Bước preflight của cron Hermes (`cron/scheduler_preflight.py` → `scheduler_delivery._is_known_delivery_platform`)
chỉ nhận nền tảng dựng sẵn hoặc plugin khai `cron_deliver_env_var` lúc `register_platform`; plugin `ihome-zalo-native` chưa khai, nên
job bị chặn TRƯỚC khi agent chạy: `learning.digest` không được gọi, không đề xuất nào bị đánh dấu `announced_at` (đọc lại production
21:15: 3 chờ duyệt + 1 đã duyệt, `announced_at` trống hết, 0 biên nhận `learning.*` trong ngày).

Bản sửa: `infra/hermes-zalo-native/adapter.py` khai `cron_deliver_env_var="ZALO_PERSONAL_HOME_CHANNEL"`. Đây là tên gateway tự suy
ra cho nền tảng này, và `.env` của hồ sơ owner đã đặt nó bằng UID đã ghép từ 15/10 (bàn giao 15/10 trong [STATUS.md](STATUS.md); để gateway không nhắc "chưa có home channel"
ở lượt đầu mỗi phiên), nên không phải đổi `.env`. Bản nháp đầu của PR khai một tên khác và để trống; đo chỉ đọc trên Hermes
production (v0.22.2, đổi khai báo trong bộ nhớ của một tiến trình riêng) cho thấy với tên khác gateway hỏi theo tên mới và
thấy biến đó trống. Theo mã gateway, đó là điều kiện để tin nhắc quay lại; phần này suy từ mã, chưa ai thấy tin nhắc thật. Vì
vậy bản sửa dùng đúng tên gateway suy ra.

Hệ quả phải biết: home channel của cron nay là DM đã ghép. Ngoài đích ghi rõ ở bước 2, job của hồ sơ owner còn tới DM của chủ qua
`deliver=zalo_personal` trần, `deliver=origin` khi job không có nguồn và `deliver=all`. Lúc sửa, hồ sơ chỉ có một job (bước 2, đích
ghi rõ), nên không job nào đổi đích. Chi tiết và lưu ý `/sethome`: [README plugin](../../../infra/hermes-zalo-native/README.md),
mục hành vi "Cron". Kiểm: probe `cron-preflight` trong `infra/hermes-zalo-native/upstream.test.mjs` chạy preflight và bộ phân giải
đích thật của bản Hermes đã ghim ở CI `hermes-runtime`.

Phát hành production 11/11/2026 (00:36–00:38 giờ VN, hồ sơ owner trên VPS):

- File cài KHÔNG phải `adapter.py` của `main`. `main` còn mang tính năng nhận ảnh Zalo (#268) chưa phát hành, nên file cài là bản
  plugin đang chạy từ 16/10 (commit `986c280d8`, sha256 `cc1770e8c3f3…`) cộng đúng 4 dòng của bản sửa: 11 978 byte, sha256
  `23cd9ff0be0d6b4bcbfcb16bf3f1a9d5c2ce384a0db21644443a9132d0d882c7`. Khi phát hành tính năng nhận ảnh, bản của `main` thay nó.
- Trình tự: xác nhận bot rảnh (0 `tools/call` trong 10 phút, `state.db` không đổi gần 3 giờ, 0 agent đang chạy) → sao lưu → đặt
  file → kiểm trong một tiến trình riêng của container → `docker restart hermes-owner` (17:37:15Z) → kiểm lại. Gateway chạy lại
  sau 20 giây: `gateway_state=running`, Zalo `connected`, `MCP: registered 61 tool(s)`, hook `ihome-session-reset` đăng ký ở
  tiến trình gateway, 0 dòng ERROR. Hai dòng sau cùng nằm ở `logs/agent.log`, không phải `logs/gateway.log`.
- Phép kiểm trên đúng file đã cài (chỉ đọc, Hermes v0.22.2), trước và sau khi khởi động lại: `_preflight_check_delivery` của job
  trả không lỗi (bản cũ trả đúng câu `not a known cron delivery target`); đích của job là DM đã ghép qua đích ghi rõ; gateway
  vẫn hỏi đúng biến `ZALO_PERSONAL_HOME_CHANNEL`; `config.yaml` không có `home_channel` nên không có thông báo khởi động vào DM
  (log sau khởi động lại: 0 dòng `startup notification`).
- Ngay sau khi cài, `cron list` vẫn hiện `Last run … blocked_config` của lượt 10/11 vì cron không chạy bù; phép kiểm trên dừng ở
  preflight và phân giải đích, chưa chạy agent và chưa gửi tin.
- Cập nhật 11/11/2026, trước lượt 21:00 (kiểm trên production):
  - **Bản sửa preflight (#410) có tác dụng**: job không còn kết thúc `blocked_config`.
  - **`cron run <id>` chạy tay không gửi được Zalo mà vẫn đánh dấu.** Theo lệnh chủ, 08:18 giờ VN job được chạy tay. Trên Hermes
    v0.22.2 lệnh này chạy job đồng bộ ngay trong tiến trình CLI, không có adapter đang sống (`cron runs` ghi `source=direct`). Job
    qua preflight và gọi `learning.digest`: 3 đề xuất đang chờ nhận `announced_at` lúc 08:18; plugin Zalo cố ý từ chối đường gửi
    đó (`native_zalo_generic_send_unsupported`) nên không tin nào tới chủ. `announced_at` bất biến khi đề xuất còn chờ nên 3 mục
    này không vào tin tối nào nữa (vẫn ở trang web).
  - **Lượt theo lịch giao qua adapter đang sống.** Lượt theo lịch do ticker bên trong gateway chạy (`source=builtin`). Chứng minh
    lúc 08:29 giờ VN: đúng nội dung tin đã soạn của lượt 08:18 (913 ký tự) tới DM của chủ bằng một job một lần không gọi agent
    (`cron create … --no-agent --script <file> "in 2m"`); `logs/agent.log` có dòng `delivered to zalo_personal:… via live adapter …
    message_id=…`. Job tạm và script đã xoá sau khi gửi.
  - Còn chưa chứng minh: một lượt theo lịch mà ticker vừa chạy agent (gọi CRM) vừa giao tin trong cùng lượt (08:18 agent chạy
    trong CLI, 08:29 không gọi agent). Phải chờ lượt theo lịch đầu tiên có đề xuất mới chưa báo — tối không có thì không có tin —
    rồi đọc `Last run` bằng lệnh ở 4.6 bước 5.
  - Hệ quả vận hành: không dùng `cron run` cho job này; gửi lại một tin đã soạn bằng job một lần không qua agent theo 4.6 bước 4.
    Lời gọi `learning.digest` ngoài lượt theo lịch nay bị rào khung giờ trong SQL chặn (4.2; migration `20261111015658` đã áp
    production 14:41 VN ngày 11/11/2026).
- Lùi: chép `/root/ihome-owner-install/backup/adapter-owner-cc1770e8c3f3-20261110T173652Z.py` về `adapter.py` trong thư mục
  plugin của hồ sơ owner (chủ `10003:10003`, quyền `644`), rồi `docker restart hermes-owner`. Lùi xong cron lại chặn job.
- Lúc phát hành, production chạy Hermes v0.22.2 còn repo ghim v0.21.6 (lệch có sẵn, ngoài phạm vi bản sửa): CI kiểm trên bản
  ghim, production kiểm bằng phép chạy trên. Cùng ngày 11/11/2026 repo đã đồng bộ bản ghim lên v0.22.2
  ([infra/hermes-runtime/README.md](../../../infra/hermes-runtime/README.md)); từ đó CI kiểm trên đúng phiên bản Hermes production
  đang chạy, còn plugin production vẫn là bản cài nêu ở đầu mục này.

#### 4.6.2 Tin và nội dung tự học bằng tiếng Việt (chủ dặn 11/11/2026)

Tin thật đầu tiên (08:29 VN 11/11, xem dòng cập nhật 11/11 ở 4.6.1) tới Zalo kèm ba đoạn tiếng Anh. Hai nguồn, hai cách sửa, đều làm trên máy chủ (SOUL và
`config.yaml` của hồ sơ không nằm trong repo):

- **Đầu / cuối tin cron** ("Cronjob Response: …", "To stop or manage this job…") là vỏ bọc của Hermes
  (`cron/scheduler_delivery.py`), không phải của CRM. Tắt bằng `cron.wrap_response: false` trong `config.yaml` của hồ sơ owner
  (đặt 09:00 VN 11/11; sao lưu `/root/ihome-owner-install/backup/config.yaml-20261111T015909Z`). Cron đọc config lúc giao tin
  (`load_config` nhớ theo chữ ký file) nên không khởi động lại gateway. `[SILENT]` xử lý riêng ở `cron/scheduler.py`, không phụ
  thuộc vỏ bọc; các probe cron của plugin Zalo (`upstream-probe.py`) vốn chạy với `wrap_response: False`. Chưa có lượt giao thật
  nào sau khi tắt để chứng minh trên production.
- **Nội dung bài học** tiếng Anh là nguyên văn skill curator viết ngày 31/10 (tin gửi nguyên văn theo quyết định 31/10, không
  dịch). Curator nay không còn viết skill (`curator.consolidate: false` ⇒ chỉ dọn tất định) và nhánh curator không nạp SOUL. Chỗ
  còn tự ghi là công cụ `memory` / `skill_manage` của phiên chính và lượt tự xét sau hội thoại (`agent/background_review.py`
  dùng lại system prompt của phiên, tức có SOUL). SOUL v4.59 (cài 09:35 VN 11/11 cho owner và ba hồ sơ thử) thêm:
  - luật ngôn ngữ: câu trả lời, thông báo, tin tự gửi và mọi nội dung lưu bằng `memory` / `skill_manage` đều tiếng Việt có dấu;
    giữ nguyên định danh kỹ thuật; văn bản công cụ trả để chuyển nguyên văn (`result.message` của tin 21:00) không dịch;
  - sở thích không đụng dữ liệu CRM (ngôn ngữ, xưng hô, độ dài, cách trình bày) được lưu `memory` khi chủ bảo nhớ. Trước đó bot
    từ chối nhầm câu "thông báo, skill, nội dung phải bằng tiếng Việt" như một bài học ghi CRM;
  - một câu có cả sở thích lẫn cách ghi CRM ⇒ lượt đó không gọi `memory`. Bản nháp cho lưu riêng phần sở thích đã lưu lẫn cả quy
    tắc chọn sổ trong một lượt thử, nên bỏ.

Kiểm trên hồ sơ thử `tkt` (CLI qua công cụ hội thoại thử `hermes_conv.py` trên máy chủ, ngoài repo; không qua Zalo), 15/15 ca: 11 ca ghi CRM hoặc câu trộn không gọi `memory`,
3 ca sở thích lưu bằng tiếng Việt, 1 ca hỏi bài học không gọi công cụ. Mốc so sánh v4.58 lưu sở thích bằng tiếng Anh. Chưa chạy
lại ma trận nghiệm thu 78 ca của trang Bài học (đợt 09/11; bộ ca nằm trên máy chủ thử, ngoài repo).

SOUL v4.59 dài 59.328 ký tự; trần nạp của hồ sơ là 65.280 ký tự (`model.context_length` 272000 × 4 × 0,06). Vượt trần thì Hermes
cắt giữa file, nên mỗi lần thêm luật phải đếm lại. Lùi: chép
`/root/ihome-owner-install/backup/soul-owner-c69f56263290-20261111T023552Z.md` về `SOUL.md` của hồ sơ owner (chủ `10003:10003`,
quyền `644`). SOUL mới chỉ vào phiên mới (`/new` rồi `/approve`) hoặc khi phiên được nén.

Chưa làm: viết lại các mục bộ nhớ tiếng Anh có sẵn của hồ sơ owner; gói chữ tiếng Việt cho thông báo hệ thống của chính Hermes
(`display.language` đang `en`, Hermes chưa có `vi`; hồ sơ có thể thêm `locales/vi.yaml`); ba đề xuất tiếng Anh đang chờ chủ quyết.

### 4.7 Rủi ro

- Cron chạy lúc bot đang trả lời chủ ⇒ hai luồng cùng DM; tin ngắn, không hỏi lại trong tin cron.
- Kênh `outcome_unknown` đóng băng tới khi đối soát (trang "Đối soát tin chưa rõ kết quả"). Lệnh digest mất phản hồi: prompt cron tra
  `crm_action_status` đúng một lần (4.6) để vẫn gửi được tin; tra cũng hỏng ⇒ các mục đã đánh dấu không xuất hiện ở tin sau (chỉ còn
  trong số "còn chờ" và trên web) — web là nguồn đúng, tin Zalo là tiện ích.
- Hơn 10 đề xuất mới trong một tối ⇒ phần dư sang tối sau (mỗi tối tối đa 10 số, mục nào đã báo đều có số trong tin).
- `learning.digest` gọi ngoài khung 20:55–21:10 bị SQL từ chối, không đánh dấu gì (4.2). Còn lại: lời gọi trong chat rơi đúng vào
  khung vẫn làm tin tối thiếu mục; job chạy trễ quá 21:10 thì tối đó không có tin (đề xuất chờ tối sau); đồng hồ database lệch
  nhiều phút so với giờ thật thì khung lệch theo.
- `cron run` chạy tay không gửi được Zalo (4.6.1). Chạy tay trong khung vẫn đánh dấu mà không có tin ⇒ không dùng lệnh này cho job.
- Số `seq` lộ ra Zalo chỉ là số thứ tự, không phải id.

### 4.8 Tệp đã đổi (đợt 3)

| Phía | Tệp |
|---|---|
| SQL | `20261105025453_hermes_learning_action_v1.sql`: cột `announced_at`; guard bất biến dựng lại (khối `$requires$` ghim md5 thân guard đang chạy `54e4b8fc…` hoặc thân mới `e55ad2c8…`, khuôn C2); digest trần 10 = số dòng tin; vỏ INVOKER `public.hermes_learning_action_v1` (`scripts/hermes-task-function-contract.mjs` externalStandard) + bước DEFINER `app_private.hermes_learning_action_step_v1`; seed khoá TẮT; ghim băm `scripts/__tests__/hermes-durable-forward-fixture.mjs` (thân guard 041523 thành ghim superseded) + `hermes-durable-schema.test.mjs`; provenance + hồ sơ `chua-ap-dung-cho-y` |
| Connector | `learning-action-contract.mjs` (`defineAction` ×2, bộ dựng tin), `learning-digest.mjs` (`LEARNING_DIGEST_MAX_ITEMS`, rút trích thay vì bỏ dòng), `action-catalog.mjs` (`param.list` `unique`) / `action-contract.mjs` / `action-page-catalogs.mjs` (trang `learning`), `action-runtime.mjs` (`presenters`), `action-reasons.mjs` (`learning_not_pending`), `server.mjs`, `capability-contract.mjs` (+ `.d.mts`), `CONNECTOR.md` |
| Web | `src/hermes/capabilityLabels.ts` (+ test) |
| Skill | `infra/hermes-skills/ihome-crm-bai-hoc/SKILL.md`, `ihome-crm-ghi-chung` |
| Test | `learning-action-sql.test.mjs` (PGlite, 23 đột biến; tin dựng bằng presenter thật cho 25 đề xuất dài: mọi mục đã đánh dấu có số), `learning-digest.test.mjs` / `learning-action.test.mjs`, `server.test.mjs` (ghép thật), `action-tools-budget.test.mjs` (so main), `action-catalog` (`unique`) / `action-reasons` / `official-skills`, `capabilityLabels.test.ts`; PR bật: `action-activation-sql.test.mjs` + file lùi |
| Hồ sơ owner | job cron 21:00 VN (4.6) — điều phối viên tạo |

Rào khung giờ tin tối (11/11/2026, PR riêng):

| Phía | Tệp |
|---|---|
| SQL | `20261111015658_hermes_learning_digest_window_v1.sql`: hai hàm khung giờ (thuần + đọc `clock_timestamp()`), bước `hermes_learning_action_step_v1` dựng lại từ thân `20261105025453` cộng một khối (khối `$requires$` ghim md5 thân bước đang chạy `64102acc…` hoặc thân mới `eaa04e7f…`; md5 cũ tính từ file đã phát hành, chưa đo lại trên production); OWNER / REVOKE / GRANT nhắc lại như `20261105025453`, hai hàm mới không cấp EXECUTE; file lùi `revert/hermes_learning_digest_window_revert_v1.sql`; ghim băm `hermes-durable-forward-fixture.mjs` (thân bước 025453 thành ghim superseded, 73 file / 150 định nghĩa) + `hermes-durable-schema.test.mjs`; provenance viết tay theo luật của bộ sinh (bộ sinh đọc production nên không chạy trong phiên soạn) + hồ sơ `chua-ap-dung-cho-y` |
| Connector | `action-reasons.mjs` (`learning_digest_outside_window`), `learning-action-contract.mjs` (tiêu đề + `reasons` của `learning.digest`), `hermes-runtime/host-ownership.mjs` (`REASONS`), `CONNECTOR.md` |
| Skill | `infra/hermes-skills/ihome-crm-bai-hoc/SKILL.md` (mục "Tin tối 21:00") |
| Test | `learning-action-sql.test.mjs`: 7 bài mới (biên 20:54:59 / 20:55:00 / 21:09:59 / 21:10:00 / 21:10:01 dưới nhiều `TimeZone` phiên kể cả UTC; từ chối không đổi dòng nào; trong khung y như trước; quyền; ghim; file lùi) + 14 đột biến khung giờ (tổng 37); các bài digest cũ thay hàm không tham số trong fixture nên chạy được ở mọi giờ; `learning-action.test.mjs`, `action-reasons.test.mjs`, `server.test.mjs`; `tooling/test-matrix.json` |
| Hồ sơ owner | prompt của job (4.6 bước 3) — điều phối viên thay trên host |

### 4.9 Thứ tự phát hành đợt 3

1. Review chéo PR đợt 3 (tier authorization + migration): base/head + kết luận ghi vào PR.
2. **Promote web** (nhãn `assistant.learning_review`) TRƯỚC hoặc CÙNG lúc bước 3.
3. Lane `20261105025453` TEST rồi production (dry-run → `--apply`, biên nhận) — mốc file đặt SAU chuỗi đang chờ áp J06 `20261104165619`
   → C1 `20261104173640` → C2 `20261104231450` (áp sau chúng; sau C1 hàm mới không tự có EXECUTE của PUBLIC — file này GRANT tường minh
   cho `authenticated` và REVOKE PUBLIC trên cả hai hàm mới); sinh lại provenance, `types.ts` (RPC public mới), surfaces từ
   production; gỡ hồ sơ `chua-ap-dung-cho-y`; merge PR ngay sau (bài học 22/10: áp xong phải merge ngay). Tới bước 5 mọi lời gọi bị guard
   từ chối (chưa có dòng chính sách).
4. Phát hành connector (đổi symlink `current`) có trang `learning`; cấu hình host thêm `"learning"` vào `actionPages` và có
   `publicWebOrigin`, rồi khởi động lại connector (cấu hình host không tự nạp lại). Triển khai skill chuẩn (`deploy.sh`, không cần khởi
   động lại Hermes); SOUL owner thêm `ihome-crm-bai-hoc`.
5. Review PR bật; lane migration bật TEST rồi production ⇒ khoá bật, kết nối `inherit_crm` nhận khoá. Kiểm trên hồ sơ TEST (connector
   8741, DB TEST) trước: `learning.decide` xem trước + xác nhận, `learning.digest` một lần.
   *(10/11/2026: TEST đã có khoá bật và hai dòng chính sách — đọc lại cùng ngày; nghiệm thu trang Bài học 09/11 chạy trên hồ sơ TEST
   này. Production áp 10/11, xem mục 4.)*
6. Tạo job cron 21:00 cho owner (4.6).

Lùi: file lùi của migration bật (tắt khoá, xoá hai dòng chính sách); gỡ `"learning"` khỏi `actionPages`; xoá job cron. Cột `announced_at`
và hai hàm của đợt 3 để lại (vô hại khi không có dòng chính sách).

**Phát hành rào khung giờ (11/11/2026 — chưa làm bước nào khi viết dòng này):**

1. Review chéo PR (tier authorization + migration).
2. Lane `20261111015658_hermes_learning_digest_window_v1.sql` TEST rồi production (dry-run → `--apply`, biên nhận). Khối `$requires$`
   dừng nếu md5 thân bước đang chạy khác thân `20261105025453` (nêu md5 lạ, không đè). Sau khi áp: sinh lại provenance từ production,
   gỡ hồ sơ `chua-ap-dung-cho-y`, merge PR ngay. Áp database TRƯỚC connector là an toàn: connector cũ quy mã lạ về `crm_refused`.
   Không áp trong khung 20:55–21:10 (tránh đổi thân hàm đúng lúc job tối gọi). Sau khi áp TEST, ca nghiệm thu nào gọi
   `learning.digest` ngoài khung (hồ sơ thử, bộ ca ngoài repo) nhận `learning_digest_outside_window` đúng thiết kế: sửa kỳ vọng của
   ca đó, không nới khung.
3. Phát hành connector **toàn cây** (broker + `hermes-runtime` phải cùng bản: mã lý do mới khai ở cả hai) rồi khởi động lại
   connector; triển khai skill chuẩn (`deploy.sh`).
4. Thay prompt của job trên host bằng khối ở 4.6 bước 3 (file `/root/ihome-hermes-cron/learning-digest-prompt.txt` + prompt của job).
5. Kiểm: `Last run` của lượt 21:00 kế tiếp (4.6 bước 5). Không kiểm bằng `cron run` hay gọi `learning.digest` trong chat.

Lùi rào khung giờ: `revert/hermes_learning_digest_window_revert_v1.sql` qua lane; connector và skill không phải lùi (mã lý do thừa vô hại).

## 5. Thứ tự phát hành (đợt 2 — PR #371)

1. Review chéo PR (tier authorization + migration): base/head + kết luận ghi vào PR.
2. Áp `20261031041523` qua lane trên TEST rồi production (dry-run → `--apply`, biên nhận); làm tươi provenance/surfaces.
   Migration tạo vai NOLOGIN `hermes_learning_ingest`.
3. Áp `20261101064441` qua lane (vai `hermes_store_learning` NOLOGIN, đúng một nhóm `hermes_learning_ingest`, không mật khẩu), rồi bật đăng nhập trên
   production bằng `scripts/hermes-learning-login.mjs` (một câu `ALTER ROLE … LOGIN PASSWORD`, verifier đọc từ file); mật khẩu chỉ ở VPS
   `/etc/ihome-hermes/learning-store-password`.
   `scripts/test-env/owners.mjs` đã khai sẵn login này (TEST dựng lại NOLOGIN).
4. Promote web (tab "Bài học chờ duyệt"); trước khi áp, trang báo "Máy chủ chưa có chức năng duyệt bài học".
5. Đổi release connector trên VPS sang bản có `infra/hermes-learning-audit/` (chỉ đổi symlink `current`; connector không gọi
   thao tác mới nên không cần restart vì lý do này).
6. Cài user + cấu hình + 5 unit theo README, chạy tay một lần, kiểm báo cáo + dòng `learning_ingest`, rồi bật 2 timer.

## 6. Sau quyết định (làm tay)

- **Duyệt**: điều phối viên đưa bài học vào bộ skill chuẩn `ihome-crm-*` rồi gỡ bản local.
- **Bỏ**: gỡ khỏi trợ lý — skill: `hermes curator rollback <ledgerId>`; bộ nhớ: xoá đúng mục. Nếu trợ lý học lại đúng bài học
  đã bỏ, SQL không đưa lại vào hàng chờ; job nạp báo riêng `rejectedDuplicates` + khoá trong journal.
- Đề xuất đã quyết định **không che, không xoá** — giữ nguyên làm lịch sử (chủ chốt 31/10; trigger chặn mọi sửa/xoá).
- Mục này chỉ áp cho bài học trợ lý tự học. Quy tắc công ty (mục 7) có hiệu lực ngay khi duyệt, không cần điều phối viên làm tay.

## 7. Quy tắc công ty (Đợt 5 bot Zalo — chưa áp TEST/production)

### 7.1 Vì sao, luật

Chủ dặn 04/12/2026: người dùng muốn tự thêm quy tắc (vd "máy lạnh / máy giặt / tủ lạnh ⇒ Điện lạnh") để bot áp cho mọi người, nhưng
bài học kiểu cũ nằm riêng trong hồ sơ từng bot và "Duyệt" chỉ ghi nhận (mục 6). Đợt 5 thêm một đường RIÊNG, có hiệu lực thật:

1. **Đề xuất** — `learning.propose` (trang connector `learning`): người đã ghép nhắn riêng với bot tạo **đề xuất CHỜ** (kind
   `category_rule` / `text_rule`) trong `app_private.hermes_learning_proposals`, cùng số #N với bài học. SQL luôn xem trước (mọi chính
   sách); bước này chỉ chèn dòng `pending` — mô hình không có đường tạo quy tắc đang áp dụng hay tự duyệt.
   - Quy tắc hạng mục: cụm 2–8 chữ (≤ 60 ký tự, không dấu phẩy / chấm phẩy / ngoặc) + phiếu chi / phiếu thu + hạng mục đích dùng được.
     Phiếu chi: đúng tập `app_private.hermes_expense_category_ok_v1` của bot; phiếu thu: đúng tập Đợt 4
     `app_private.hermes_statement_income_category_ok_v1` (hạng mục hệ thống, ẩn, hạn chế, cọc, khoản phí không bao giờ nhận). Tên mơ hồ ⇒
     hỏi lại (`name_unresolved`; hạng mục chưa nêu ⇒ luôn hỏi người dùng chọn, không tự chọn gợi ý); có ở cả thu lẫn chi ⇒ hỏi loại phiếu.
     Người đề xuất phải xem được hạng mục như trên web (`can_access_org_entity('categories','view')`); không có ⇒
     `learning_rule_category_view_required`, không lộ tên hạng mục nào (quy tắc chữ vẫn gửi được).
   - Quy tắc chữ: ≤ 300 ký tự sau khi làm sạch.
   - Trùng (chờ / đã bỏ / đang áp / đã ngừng / cụm đã là từ khoá) ⇒ báo kèm số #N, không tạo thêm; cụm thuộc hạng mục khác cùng loại phiếu
     ⇒ va chạm; tối đa 10 đề xuất quy tắc một người trong 24 giờ.
2. **Duyệt = áp cho TOÀN CÔNG TY** trong cùng giao dịch với quyết định (lõi chung `hermes_learning_apply_v1`: web `crm_ui` hoặc
   `learning.decide`):
   - quy tắc hạng mục: thêm cụm vào `income_expense_types.keywords` (chống trùng theo dạng bỏ dấu như `parseKeywordsText` của web, tối đa
     60 cụm một hạng mục) ⇒ `public.ie_category_suggest_v1` (gợi ý dùng chung của web + bot, kể cả bộ giải dòng thu hồi Đợt 4) trả hạng mục
     đó cho MỌI người của công ty;
   - quy tắc chữ: vào kho mới `app_private.hermes_company_rules`; trần 20 quy tắc đang áp dụng / tổng 3000 ký tự / 300 ký tự mỗi quy tắc.
3. **"Bỏ" hoặc chưa quyết định ⇒ không áp cho ai, kể cả người đề xuất.** Bài học kiểu cũ giữ nghĩa "duyệt = ghi nhận".
4. Quy tắc chữ đang áp dụng tới trợ lý qua `crm_auth_context.companyRules` — **dữ liệu tham khảo**: không thắng luật an toàn (SOUL, skill
   chuẩn), không cấp quyền, không thay lời xác nhận. Connector không cache, nhưng phiên bot ĐANG MỞ giữ bản `companyRules` đã đọc tới lần
   gọi `crm_auth_context` kế tiếp: quy tắc vừa duyệt / vừa ngừng có hiệu lực ở phiên đó từ lần đọc ngữ cảnh sau.
5. "Ngừng áp dụng" là một chiều: quy tắc chữ đã ngừng không bật lại được (trigger chặn) — muốn dùng lại thì tạo lại: đề xuất với câu
   viết khác (đề xuất y câu cũ bị báo trùng "đã ngừng" kèm số #N), hoặc quản trị dùng "Tạo quy tắc công ty từ bài học này" ở một bài học
   kiểu cũ đã duyệt. Nút bật lại chưa có, chờ chủ quyết.

### 7.2 Người duyệt

- Xem / duyệt / bỏ / ngừng: cổng cũ `users.edit` (`hermes_learning_admin_v1`, thành viên ACTIVE chưa nghỉ việc).
- **Quy tắc hạng mục** cần thêm đúng điều kiện sửa từ khoá của web: `public.ie_type_rule_editor_ok_v1` (chủ công ty / quản trị hệ thống)
  + quyền `categories.edit` (`app_private.hermes_rule_category_editor_v1`). Kiểm ba lần: xem trước, trước biên nhận
  (`hermes_learning_rules_precheck_v1` ⇒ `learning_rule_approver_required` kèm số #N), và lần cuối trong lõi (dòng hạng mục khoá `FOR
  UPDATE`; web nhận 42501 `hermes_learning_rule_editor_required`). "Bỏ" thì ai có `users.edit` cũng được.
- Kiểm lại lúc duyệt: hạng mục đích không còn dùng được (`learning_rule_category_unusable`), cụm đã thuộc hạng mục khác
  (`learning_rule_conflict`), hạng mục đủ 60 cụm (`learning_rule_keywords_full`), kho quy tắc chữ hết chỗ (`learning_rule_capacity`) ⇒ CHƯA
  duyệt gì; trên web lỗi tương ứng `hermes_learning_rule_*` / `hermes_company_rules_full`.

### 7.3 Dữ liệu (migration `20261205153214_hermes_learning_company_rules_v1`)

| Thành phần | Ghi chú |
|---|---|
| `hermes_learning_proposals_kind_check` + `…_rule_source_check` | thêm `category_rule`, `text_rule` (chỉ hồ sơ `chat`, nguồn `chat_proposal`); nguồn quy tắc hạng mục có cụm / loại phiếu / id hạng mục; nguồn quy tắc chữ có `text` ≤ 300 với CHECK "đã làm sạch". Hàm nạp bài học (`hermes_store_learning_ingest_v1`) không đổi: vẫn chỉ nhận ba loại cũ |
| `app_private.hermes_company_rules` | công ty, `seq`, `body` ≤ 300 (CHECK đã làm sạch), `origin` `approval` (quy tắc chữ được duyệt) / `manual` (tạo từ bài học kiểu cũ), `proposal_id`, trạng thái `active` / `stopped`, người / lúc / kênh tạo, `create_request_id`, người / lúc / kênh / ghi chú ngừng, `stop_request_id`; không trùng nội dung đang áp (dạng bỏ dấu). RLS bật, không cấp cho vai nào; trigger DEFINER `hermes_company_rules_guard_v1`: chỉ chèn `active` từ đề xuất ĐÃ duyệt cùng công ty, chỉ chuyển `active → stopped` một lần (không bật lại, không xoá), giữ trần 20 / 3000 dưới khoá công ty |
| `app_private.hermes_learning_action_step_v1` (thay thân, giữ OID) | thêm nhánh `learning.propose` → `app_private.hermes_learning_propose_step_v1` (INVOKER, chạy trong bước DEFINER); `learning.decide` gọi `hermes_learning_rules_precheck_v1` |
| `app_private.hermes_learning_apply_v1` (thay thân) | duyệt quy tắc hạng mục ⇒ thêm từ khoá; quy tắc chữ ⇒ chèn kho; phát lại cùng `requestId` không áp lần hai |
| `public.hermes_company_rules_v1(org)` | DEFINER, `authenticated`: `{rules: [{number, text}]}` đang áp dụng (thành viên ACTIVE, chưa nghỉ việc) — nguồn của `companyRules` |
| `public.hermes_company_rules_review_v1(p)` | DEFINER, `authenticated`, cổng `users.edit`: đang áp dụng / đã ngừng, quy tắc hạng mục đã duyệt + từ khoá còn hay không, `canEditCategoryKeywords`, `limits`, kiểm va chạm của đề xuất chờ (`pendingChecks`) |
| `public.hermes_company_rule_stop_v1(p)` | DEFINER, `authenticated`, cổng `users.edit`: "Ngừng áp dụng" lưu người / lúc / ghi chú; đã ngừng ⇒ PT409 `hermes_company_rule_already_stopped`; cùng `requestId` khác nội dung ⇒ PT409 |
| `public.hermes_company_rule_create_v1(p)` | DEFINER, `authenticated`, cổng `users.edit`: "Tạo quy tắc công ty từ bài học này" — chỉ từ bài học kiểu cũ ĐÃ duyệt, quản trị tự viết lại ≤ 300 ký tự; chép nguyên văn tiêu đề / nội dung (so dạng bỏ dấu) ⇒ `hermes_company_rule_copy` |
| Hàm phụ INVOKER (không cấp cho vai nào) | `hermes_rule_text_clean_v1` (ký tự điều khiển ⇒ dấu cách; bỏ ký tự vô hình THEO LỚP — Default_Ignorable_Code_Point ∪ Cf: gạch mềm, nối/tách chữ, đổi chiều, bộ chọn biến thể, thẻ U+E0000–E0FFF, ký tự lấp đầy Hangul, ghi chú ngoài dòng…; NFC; gộp khoảng trắng ngang; che bí mật HAI PHA — pha 1 là REDACTIONS của `learning_audit.py` theo cấu trúc 1:1: mỗi mục Python một lệnh, cùng thứ tự (họ mật khẩu — dạng cờ i, HOA, `_PASS`, camelCase — là MỘT lệnh, họ token / khoá cũng vậy, nên như một regex Python nhãn đứng trước thắng; phần cờ i viết bằng lớp hoa / thường, biên trái lookbehind như Python), cùng ngữ pháp giá trị (`_QUOTED_VALUE` không qua ngắt dòng, `_ANY_VALUE` / `_ASCII_VALUE`, `_CLAUSE_END`, `_SEP` nhận tối đa hai ngắt dòng, danh sách đóng `_VI_QUALIFIER`), ngắt dòng giữ tới hết phần che rồi mới gộp thành dấu cách, giá trị trong nháy giữ nháy như `_masked`; giá trị một từ không được CHỈ gồm `*` / `_` / `` ` `` rồi khoảng trắng / hết chuỗi — `**Nhãn:**\n\n\nX` (quá hai ngắt dòng) để nhãn nguyên ở vòng đầu rồi che X ở vòng sau, ra `**Nhãn:** [đã che]` thay vì tách `**` thành dấu ngăn + giá trị `*` (Python để lộ X), còn `` Mk: `,X `` vẫn che như Python (trừ lệnh tham số dòng lệnh `--password X` / `--api-key=X`: giữ ngữ pháp giá trị của bản trước, 7.5.1); pha 2 là phần mở rộng chặt hơn của SQL chạy SAU pha 1; chốt chỉ bỏ qua ĐÚNG năm dấu của chính bộ lọc (kể cả sau ≤ 9 dấu nháy / định dạng / dấu cách / ngắt dòng / ":" "=", đủ cho khoảng xa nhất khi biểu thức chọn dấu ngăn ngắn nhất: phần còn lại của dấu ngăn sau ":" là 7, cộng nháy thoát `\"`), giá trị mở bằng "[" hay chữ tự viết giống dấu vẫn che; lưới cuối chặt hơn. Cả chuỗi bước lặp tới ĐIỂM BẤT ĐỘNG, trần 4 vòng ⇒ `clean(clean(x)) = clean(x)` theo cấu tạo; không hội tụ ⇒ NULL ⇒ bước đề xuất trả `learning_rule_text_unstable` ngay ở lượt xem trước, tạo trên web báo `hermes_company_rule_text_unstable` (22023); các CHECK "đã làm sạch" so bằng `IS NOT DISTINCT FROM` nên NULL không lọt. Test: TC6b đối chiếu từng lệnh che với Python (mẫu giữ chốt + mẫu giữ nhánh giá trị), TC6d chạy bộ sinh mẫu độc lập của review (cắt cỡ), TC6e đi hết luồng đề xuất → duyệt, TC6f tên hạng mục, TC6g bộ dày ngắt dòng của review lượt 5 (cắt cỡ) + mẫu N-r5-1 + 82 mẫu Nit i, TC6h bộ tham số dòng lệnh của review lượt 6 (cắt cỡ) + mẫu N-r6-1 + ca đầu-cuối) — cụm từ khoá và tên hạng mục đích đi qua cùng hàm này (tên hạng mục làm sạch NGAY lượt xem trước: bản xem trước hiện đúng tên sẽ lưu, không hội tụ ⇒ `learning_rule_text_unstable` trước khi người dùng xác nhận); `hermes_rule_phrase_v1`, `hermes_rule_category_ok/editor/resolve/check/warnings_v1` (`check` khoá dòng hạng mục `NOWAIT` để mô phỏng gợi ý sau duyệt; dòng đang bị sửa ⇒ `simulated:false` và cảnh báo "chưa mô phỏng được … vì hạng mục đang được sửa", không nói sai thành "cụm không trả hạng mục"), `hermes_company_rules_room_v1`, `hermes_company_rule_json_v1`, `hermes_learning_rules_precheck_v1`, `hermes_learning_propose_step_v1` |
| Khoá `assistant.learning_propose` | seed TẮT, chưa có dòng chính sách ⇒ `learning.propose` đóng |

Không cấp USAGE `app_private` cho vai API. Ghim md5 hai thân thay thế (bước = thân `20261111015658`, lõi = thân `20261031041523`; lượt hai
nhận thân mới). Sau file này, tệp lùi khung giờ tin tối bị chính ghim md5 của nó chặn — lùi file này trước.

Migration bật `20261205164035_hermes_learning_propose_activation_v1` (khuôn `20261105030528`): chèn ĐÚNG một dòng
`('learning.propose', 'assistant.learning_propose', 'buildings.view', 'reversible', 'always', true)` rồi bật khoá; dòng có sẵn khác bản này
hay thao tác khác dùng khoá ⇒ dừng.

### 7.4 Connector, skill, web

- `learning-action-contract.mjs`: `learning.propose` {`rule` = `category` | `text`, `phrase`, `category`, `direction`, `text`}; lý do mới ở
  `action-reasons.mjs` (+ `hermes-runtime/host-ownership.mjs` cho mã dạng từ chối); câu từ chối kèm số #N qua `ACTION_REJECT_FACTS` của
  `broker.mjs`. `tools/list` không đổi byte nào khi host không bật trang `learning`. `learning_rule_text_unstable` (dạng hỏi lại): phần
  che mật khẩu / mã của câu (hay của tên hạng mục đích) không ổn định trong trần vòng ⇒ chưa gửi gì, bot nhờ người dùng viết lại thành
  câu thường, bỏ xuống dòng thừa và `**`; web tạo quy tắc báo mã `rule_text_unstable` (từ `hermes_company_rule_text_unstable`), câu báo
  cũng nhắc bỏ xuống dòng thừa / dòng trống liền nhau.
- Tin tối 21:00 (`learning-digest.mjs`): nhãn "Quy tắc hạng mục" / "Quy tắc chữ" + dòng "Duyệt quy tắc là áp dụng cho toàn công ty ngay; bỏ
  là không áp dụng cho ai." — **thiếu nhãn thì tin tối hỏng** ⇒ connector phải lên trước migration bật (và trước khi có đề xuất loại mới).
- `crm_auth_context.companyRules` = `{note, rules}` | `null` (`read-name-resolution.mjs` gọi `hermes_company_rules_v1`, không cache; RPC chưa
  có ⇒ PGRST202 ⇒ `null`).
- Skill chuẩn: `ihome-crm-bai-hoc` (mục "Đề xuất quy tắc chung"), `ihome-crm-ghi-chung` (mục "Quy tắc chung của công ty").
- Web, tab Bài học: nhãn hai loại mới; câu "Duyệt là áp dụng cho toàn công ty"; danh sách "Quy tắc đang áp dụng" + "Ngừng áp dụng" (lưu
  vết) + "Đã ngừng"; quy tắc hạng mục đã duyệt dẫn tới `/settings/income-expense-types`; nút "Tạo quy tắc công ty từ bài học này" ở bài học
  kiểu cũ đã duyệt. RPC chưa có (web lên trước migration) ⇒ phần quy tắc báo chưa hỗ trợ, phần bài học như cũ.

### 7.5 Mặc định của điều phối — chờ chủ chốt

1. Người duyệt quy tắc hạng mục: `users.edit` VÀ điều kiện sửa từ khoá của web (chủ công ty / quản trị hệ thống + `categories.edit`).
2. Chưa duyệt thì không áp, kể cả người đề xuất.
3. Trần quy tắc chữ 20 / 3000 / 300; trần 60 cụm một hạng mục, 10 đề xuất một người / 24 giờ (agent đặt).
4. Quy tắc không thắng luật an toàn, không cấp quyền.
5. Ai được đề xuất: mọi nhân viên đã ghép (`buildings.view` ở dòng chính sách); quy tắc hạng mục thêm điều kiện xem được hạng mục
   (`categories.view`).
6. Từ khoá người dùng dạy ĐƯỢC thắng cụm phí cố định trong `ie_category_suggest_v1` (thứ tự 2b trước 3; bản xem trước chỉ cảnh báo);
   không thắng luật chủ đặt và Điện lạnh. Chặn ngay lúc đề xuất hay giữ?
7. Quy tắc chữ đã ngừng: chưa có nút "Áp dụng lại" (mục 7.1 điểm 5).
8. Quản trị chỉ duyệt nguyên văn hoặc bỏ một đề xuất quy tắc chữ; chưa có "sửa rồi duyệt" hay "tạo quy tắc tự do" (tạo từ bài học chỉ
   nhận bài học kiểu cũ).
9. Lưới che cuối của `hermes_rule_text_clean_v1` che cả chuỗi dài lạ trong đường dẫn thường (vd mã thư mục Google Drive 33 ký tự) —
   chặt hơn `_mask_random_blob` của Python; giữ chặt hay nới?
10. Người duyệt có `users.edit` nhưng KHÔNG có `categories.view` vẫn thấy tên hạng mục của đề xuất quy tắc hạng mục: tiêu đề / nội dung
    dựng sẵn lúc đề xuất (`learning.digest`, tin tối), `typeName` và cảnh báo của tab Bài học. Bản xem trước `learning.decide` thì từ chối
    (`learning_rule_approver_required`) không lộ tên. Giữ (`users.edit` là quyền quản trị, tên hạng mục ít nhạy cảm) hay che?
11. Hàm làm sạch che quá tay hơn Python ở câu thường sau nhãn: "mật khẩu: không đổi", "Pass: hỏi lễ tân", "token: hết hạn thì báo admin",
    số hotline sau "Quên mật khẩu thì gọi:", "Mật khẩu wifi là số phòng", "mật khẩu is …" (Python chỉ nhận "password is") ⇒ một chữ bị
    thay bằng "[đã che]" (bộ 72 câu quy trình không có bí mật của review: Python đổi 15 câu, SQL đổi 56 — 41 câu Python giữ nguyên).
    Nghiêng về an toàn và hiện ở
    bản xem trước, nhưng quy tắc về CÁCH xử lý mật khẩu gần như luôn bị đổi nghĩa. Có chép nhánh giữ chữ thường / số của khách
    (`_is_ordinary_word`, `_customer_number`) của Python không?

#### 7.5.1 Hạn chế đã biết (không sửa trong Đợt 5)

- Bỏ cả lớp Default_Ignorable làm vỡ vài chuỗi hiển thị hợp lệ: emoji ghép bằng ZWJ (U+200D) tách thành từng emoji rời, emoji mất bộ
  chọn biến thể U+FE0F (trái tim đỏ, keycap), ZWNJ của tiếng Ba Tư / Hindi mất. Chỉ là thẩm mỹ với công ty Việt Nam; đổi lại chặn sạch
  lệnh ẩn.
- `companyRules` = `null` khi RPC lỗi chỉ để lại mã `company_rules_unavailable` trong dòng `tool_call_timing`; quản trị chưa có tín hiệu
  nào. Nếu `hermes_company_rules_v1` hỏng lâu (vd một migration sau làm vỡ hàm), mọi bot chạy thiếu quy tắc công ty mà không ai biết —
  việc vận hành: cảnh báo khi tỉ lệ mã này tăng.
- Đường né chung của CẢ `learning_audit.py` lẫn hàm SQL (có từ trước, ngoài PR): dấu hai chấm / chữ full-width (`password：X`,
  `ｐａｓｓｗｏｒｄ: X`), nhãn ngắn có từ giữa (`pass wifi: X`), giá trị giả dạng dấu đã che CÓ dấu cách (`password: [x đã che]X`):
  Python coi là dấu của nó và giữ nguyên; SQL chỉ nhận đúng năm dấu của bộ lọc nên che từ đầu `[x` nhưng X sau dấu cách vẫn còn. Giả dấu
  không dấu cách (`[ab đã che]X` trong nháy) và JSON hỏng (nháy thoát lệch / không đóng) nay SQL che như Python (bộ mẫu độc lập: 0 mẫu lộ).
- Nháy `` ` `` mở không đóng của giá trị trước gặp dấu ngăn mở bằng `` ` `` của nhãn sau: ``PGPASSWORD=`X và SMTP_PASS`: Y``. Python lấy
  `` ` `` sau "=" làm dấu ngăn (`` [*_`]{0,2} `` tham lam) nên giá trị là một từ X, rồi che Y của nhãn sau; PostgreSQL chọn cách khớp DÀI
  NHẤT nên lấy cả ``` `X và SMTP_PASS` ``` làm giá trị trong nháy, nhãn sau mất, Y lộ. Bộ mẫu độc lập: 2 / 273 846 mẫu. Chép đúng cách chọn của
  Python thì ``PASS=`ab X` `` (nay SQL che cả X) sẽ lộ X như Python; với dấu cách sau "=" (``PGPASSWORD= `X và SMTP_PASS`: Y``) Python cũng
  lộ Y. Giữ cách chặt hơn của SQL.
- «Đổi chỗ» nhãn kế (Nit h, review lượt 4). Python bỏ sót nhãn thứ nhất (dấu ngăn có NBSP / `\r` lẻ / ZWSP hay từ 3 ngắt dòng mà `_SEP`
  không nhận, nhãn trong nháy, giá trị trong nháy cong `‘…’` / `“…”`…) rồi che giá trị của nhãn thứ hai. SQL gộp khoảng trắng trước (hay
  chặt hơn) nên bắt nhãn thứ nhất, nhưng giá trị của nó là chữ đầu của nhãn thứ hai (nhãn rỗng), hoặc đuôi giá trị một từ đi tiếp qua
  `,` / `;` không có dấu cách theo sau (như `_CLAUSE_END` của Python) và nuốt luôn nhãn thứ hai; giá trị của nhãn thứ hai lộ. Ví dụ
  `passphrase:<NBSP>X@gmail.com;Password_2 : Y` ⇒ SQL `passphrase: [đã che] : Y`; `service_key : X/x;api_key = "Y"` ⇒
  `service_key : [đã che] = "Y"`; `pwd:<NBSP>\nmã khóa: "Y"` ⇒ `pwd: [đã che] khóa: "Y"`. Bộ mẫu độc
  lập: bộ cũ 0 / 273 846, bộ mới 11 / 133 020 mẫu ở lớp này (đều lộ y như `3852086aa`) cộng 3 mẫu cùng cơ chế mà bộ phân lớp xếp vào
  nháy không đóng; bộ dày ngắt dòng của review lượt 5 (60 000 mẫu / 109 682 mốc): 67 mốc (Python trên chữ đã gộp ngắt dòng cũng lộ) cộng
  7 mốc dạng «chữ thường» (nhãn ngắn `pass` / `mk` hay nhãn tiếng Việt để trống, 1–2 ngắt dòng, rồi nhãn tiếng Việt: Python giữ chữ
  thường `Mật` nên nhãn sau còn nguyên và che được; SQL che `Mật` theo thiết kế chặt hơn nên phá nhãn sau) — cả 74 mốc lộ y như ở
  `3852086aa`, TC6g ghim danh sách. Sửa đúng nghĩa: cho giá trị dừng trước nhãn bí mật (gợi ý của review), chặt hơn Python. Chưa làm.
- Nhãn để trống có đuôi dấu định dạng (`Nhãn:**`, `Nhãn:__`, `` Nhãn:` ``), từ 3 ngắt dòng, rồi nhãn khác: giá trị nhãn sau lộ, Python
  cũng lộ. `3852086aa` che được nhờ đúng chỗ méo mà Nit i (review lượt 4) bỏ: lấy dấu định dạng của nhãn trước làm giá trị
  (`Nhãn:*[đã che]`) nên nhãn sau còn nguyên. Nay giá trị chỉ gồm `*` / `_` / `` ` `` không được nhận, nhãn trước chờ tới vòng sau khi
  ngắt dòng đã gộp rồi lấy chữ đầu của nhãn sau làm giá trị. Bộ dày ngắt dòng: 124 / 109 682 mốc `3852086aa` che mà bản này lộ (76 cú
  pháp lành, 48 nháy không đóng), cả 124 Python cũng lộ; bộ cũ 1 / 303 696 mốc (nháy thoát lệch, Python cũng lộ), bộ mới 0 / 212 885.
  Đổi lại, bản này che thêm so với `3852086aa` 7 061 mốc ở bộ dày, 479 ở bộ cũ, 248 ở bộ mới. Cùng hướng sửa với Nit h.
- Phần dư của chốt và của điều kiện «giá trị không chỉ dấu định dạng» (lượt 6, bốn đột biến sống). Khi giá trị một từ không được chỉ gồm
  `*` / `_` / `` ` ``, ngay trước dấu đã che chỉ còn giá trị mở bằng `\`, `:`, `=`, nên:
  - chốt chỉ cần với tới 6 ký tự (`là :** \"`); cửa sổ 7–9 chỉ khác ở chuỗi dựng tay có ngắt dòng trong vòng 1: `Mật khẩu:=\ \n \n sk-…` ⇒
    bản này `Mật khẩu:=\ [khoá đã che]`, Python và cửa sổ 6 `Mật khẩu:[đã che] [khoá đã che]`;
  - `\n` trong chốt chỉ còn tác dụng ở vòng 1, khi dấu do lệnh trước sinh ra đứng ngay sau ngắt dòng: `mk:\\\nsk-…` ⇒ `mk:\ [khoá đã che]`,
    Python `mk:[đã che] [khoá đã che]`;
  - nháy mở trong điều kiện chỉ khác khi nháy không đóng: `pass="*` giữ nguyên, Python che `"*`.

  Bộ dò 6 685 chuỗi dựng tay: cửa sổ 6 / 8 khác 0 chuỗi, bỏ `\n` khác 840 (Python giống đột biến 600, giống bản này 240), bỏ nháy mở khác 924
  (đều nháy không đóng, Python giống đột biến); không mốc bí mật nào lộ khác nhau ở bất kỳ bên nào. Giữ `\n` và cửa sổ 9 theo chốt của điều
  phối (review đo 0 lộ thêm), nên `clean-guard-window-8`, `r7-guard-window-6-all`, `clean-guard-no-newline`, `r8-fmt-noquote-all` sống
  (tương đương về che). Cửa sổ 4 thì méo (`Mật khẩu wifi là :** "X"` ⇒ `là [đã che] "[đã che]"`), có test.
- Tham số dòng lệnh (`--password`, `--api-key`, `-secret`…) giữ ngữ pháp giá trị của `3852086aa`, KHÔNG có điều kiện «giá trị không chỉ
  dấu định dạng» (phương án F1 của review lượt 6). Hệ quả, y như `3852086aa`:
  - `--password=* X`, `--api-key=* X` (dấu `*` rồi dấu cách / tab rồi giá trị trần): SQL lấy `*` làm giá trị, ra `--password=[đã che] X`,
    X lộ; Python che X nhờ `_NOT_LIST_ITEM` (coi `* ` là gạch đầu dòng). `--password=** X` thì cả SQL, `3852086aa` lẫn Python đều lộ X.
    Ngược lại `--password=* mk: X` Python lộ X, SQL che.
  - Tham số rỗng, NBSP, rồi nhãn (`--password<NBSP>mk: X`, `--token=<NBSP>pass: X`): Python không coi NBSP là dấu ngăn nên bỏ tham số
    và che X; SQL gộp NBSP thành dấu cách trước nên lấy chữ đầu của nhãn sau làm giá trị, X lộ — cùng cơ chế «đổi chỗ» nhãn kế (Nit h) ở
    trên.

  Bản `25f8affac` có gắn điều kiện đó cả vào lệnh này và che được dạng thứ nhất, nhưng mở lỗ N-r6-1: dấu ngăn của lệnh tham số chỉ là dấu
  cách / `=`, bỏ qua giá trị `**` thì họ mật khẩu / token chạy sau bắt lại chữ `password`, dấu ngăn đi qua ngắt dòng, lấy nhãn dòng dưới làm
  giá trị — `--password=**\nmk: X` ra `--password=** [đã che] X`, bí mật thật lộ (`3852086aa` và Python che). Bộ tham số dòng lệnh của
  review (36 036 mẫu, mỗi mẫu một mốc): bản này lộ 6 316 mốc, `3852086aa` 6 325, `25f8affac` 10 198, Python 8 567; 0 mốc `3852086aa` che mà
  bản này lộ. Python che mà bản này lộ (cú pháp lành) 199 mốc, `3852086aa` lộ cả 199: 27 mốc dạng `cờ=*` + giá trị trần (9 cờ × dấu cách /
  tab / dấu cách rồi ngắt dòng) và 172 mốc tham số rỗng, NBSP, rồi nhãn. TC6h chạy bộ này (cắt cỡ) và ghim hai lớp trên theo toạ độ của bộ sinh;
  TC6b có mẫu N-r6-1 (SQL ra y hệt Python) và mẫu lộ đã biết.

  Cho lệnh tham số coi `* ` là gạch đầu dòng như `_NOT_LIST_ITEM` (lookahead `(?![-*•] )`) ĐÃ thử ở review lượt 6 (phương án F7) và
  BỊ LOẠI — không phải hướng sửa:
  - 73 mốc lộ mới so với `3852086aa`, đều dạng `--password=*` + NBSP + nhãn: SQL đổi NBSP thành dấu cách trước mọi lệnh che, còn
    `_NOT_LIST_ITEM` của Python xét `[ \t]` trên chữ thô, nên Python che được mà bản F7 lộ;
  - lộ lại `--password=* mk: X` (dấu cách / tab), ca bản này đang che.

  Muốn che lớp `cờ=*` + giá trị trần thì phải xử lý NBSP trước (giữ được ranh giới mà `_NOT_LIST_ITEM` dựa vào) và giữ ca
  `--password=* mk: X`, rồi đo lại trên bộ tham số dòng lệnh của review. Chưa làm.
- Không hội tụ vẫn còn, hiếm, chỉ ở chuỗi dựng tay xếp chồng lần trễ (xuống dòng lặp giữa các nhãn):
  - 75 000 chuỗi ghép ngẫu nhiên các mảnh gây trễ (bộ tìm của review): 48 chuỗi cần đúng 4 vòng (`3852086aa`: 50) và 1 chuỗi cần 5 vòng
    (`token là \n\n là là @h_postgresql://u:Mật khẩu wifi là : pass:\n\n\nmk:\n\n\n`, như `3852086aa`).
  - Chín chuỗi dựng tay của review (ba ngắt dòng + hai nhãn dính nhau qua nháy + mysql đếm ≤ 8 từ): năm chuỗi cần 5 vòng, y như
    `3852086aa`. Bản lượt 4 (`17f84898c`) rút ≥ 3 ngắt dòng về 2 nên cả chín dừng trong 4 vòng, nhưng chính bước rút gây N-r5-1 (nhãn rỗng
    lấy nhãn sau làm giá trị, giá trị nhãn sau lộ trong khi Python che) nên đã bỏ.
  - Chuỗi không hội tụ ra NULL ⇒ xem trước hỏi lại bằng `learning_rule_text_unstable` (câu hướng dẫn: bỏ xuống dòng thừa), tên hạng mục
    cũng vậy (TC6f), không lưu.
  - Câu tự nhiên không bị: 0 NULL trên 10 260 câu không bí mật của bộ mới và 4 022 câu nhiều dòng không bí mật của bộ dày ngắt dòng.

  Trần 4 không có vòng dư; không nới.
- Tên hạng mục ở bản xem trước quy tắc hạng mục (review lượt 5, có sẵn hoặc chỉ hiển thị):
  - Nit l: `warnings` của bản xem trước và trang duyệt web (`hermes_company_rules_review_v1`) còn hiện tên THÔ: `hermes_rule_category_check_v1`
    lấy `left(t.name,120)` chưa làm sạch. Trường `category`, câu `effect`, `source.typeName` và tiêu đề thì đã che. Người đề xuất phải có
    `categories.view` nên vốn xem được tên đó trên web.
  - Nit m: tên cắt 60 ký tự SAU khi che có thể chẻ đôi dấu (`… mk: [đã ch`). Chỉ hiển thị: không CHECK nào đòi tên / tiêu đề sạch nên không
    có `crm_refused`; quy tắc gắn theo `typeId`, khoá trùng không chứa tên.
  - Nit n: hạng mục bị đổi tên giữa lượt xem trước và apply (tên mới vẫn hội tụ) thì lưu tên mới mà không báo, vì basis / `v_resolved` chỉ
    có `typeId`.

  Cả ba chưa làm.
- Lớp ký tự regex phụ thuộc locale của cơ sở dữ liệu: production ICU `en_US.UTF-8` (chữ có dấu là `[[:alpha:]]`, chữ số full-width là
  `[[:digit:]]`), PGlite của test là libc `C.UTF-8` (chữ số full-width / Ả Rập-Ấn bị coi là chữ, không phải `[[:digit:]]`). Nhánh số phòng
  viết `[[:digit:]]`. Trên PGlite còn 1 056 / 273 846 mẫu của bộ mẫu độc lập (TC6d bản cắt: 19) mà `\d` của Python che còn SQL để lộ — đều là
  số phòng viết bằng chữ số không ASCII (`０３`, `٣٠٢`) làm từ giữa nhãn tiếng Việt ở chỗ phần mở rộng (tối đa hai chữ) không bù được.
  Production ICU chưa đo (chỉ đọc qua `db:query` không gọi được hàm chưa áp). TC6d tách lớp này thành Nit, mọi lớp khác phải bằng 0.
- Test đối chiếu danh sách đóng (TC6b) so NGUYÊN VĂN danh sách từ của `_VI_QUALIFIER`, không so số lần lặp `{0,3}` của Python: Python đổi
  trần số từ giữa thì test không đỏ (bộ mẫu độc lập TC6d có thể bắt nếu mẫu chạm trần mới).
- T chưa giữ hết các nhánh chép từ Python (phần còn lại của Nit d′, review lượt 4). Trong 96 đột biến của review, 11 đột biến không
  tương đương (Python và hàm hiện tại che, đột biến để lộ) vẫn sống. Chúng gồm: bỏ nhánh nháy thoát `\'…\'` / `` \`…\` `` ở lệnh cờ
  dòng lệnh (`--password \'ab X\'`, `--api-key=\'X\'`), ở họ mật khẩu, họ token, nhãn tiếng Việt, «password is» và các lệnh mở rộng; bỏ
  nháy lẻ ở lệnh nhãn tiếng Việt; khoá PEM nhiều dòng có dòng cuối ngắn. Hàm hiện che đúng các dạng này; chỉ là test chưa khoá. Riêng
  đột biến dấu ngăn chỉ nhận một ngắt dòng (`r4-nl-1`) nay chết nhờ mẫu `**Nhãn:**\n\nX` của TC6b. Hai đột biến bỏ `COALESCE` ở kiểm
  chép của `create_v1` cũng chưa có test giữ (chỉ có hậu quả khi nội dung bài học không hội tụ). Việc tiếp: vòng TC6b qua mỗi lệnh ×
  {`\'ab X\'`, `` \`ab X\` ``} và một khoá PEM nhiều dòng.
- Thời gian (PGlite, máy phát triển, lấy nhỏ nhất của nhiều lần, gồm mọi vòng lặp): 26 chuỗi bệnh lý của review chậm nhất 5,7 ms ở 300
  điểm mã (`f5ac5093c`: 6,4 ms) và 33 ms ở 4000 điểm mã (`f5ac5093c`: 69 ms); một câu thường 1,3 ms (3,3 ms). Chuỗi chậm nhất (Nit k′ của
  review, đo lại ở lượt 6 sau khi bỏ bước rút ngắt dòng và thêm điều kiện giá trị không chỉ dấu định dạng, gần như không đổi), ở 4000
  điểm mã: chuỗi không hội tụ + "api_key " lặp (NULL, chạy đủ 4 vòng) 271 ms (`f5ac5093c`: 12 ms), "password:\n" lặp 245 ms (114 ms),
  không hội tụ + "password:\n" lặp 291 ms; ở 300 điểm mã
  (trần CHECK, chạy ở mọi INSERT / UPDATE) tối đa khoảng 35–50 ms. Tuyến tính theo độ dài, không có ReDoS; chỉ đường tạo quy tắc trên
  web gặp chuỗi dài tới 4000 (nội dung bài học nguồn, làm sạch một lần) ⇒ `create_v1` xấu nhất khoảng 0,45 s. Hai lệnh họ mật khẩu / họ
  token có lọc trước bằng chữ ("pass" / "pwd", "secret" / "token" / "key") chỉ để nhanh, không đổi kết quả (đối chiếu toàn bộ 273 846
  mẫu: 0 khác).

### 7.6 Thứ tự phát hành

1. Review chéo PR (tier authorization + migration). Merge sau các PR Đợt 1–4 (#582, #583, #586, #588).
2. **Promote web** TRƯỚC hoặc CÙNG lúc bước 3 (khuôn Zod của web chặt: loại đề xuất mới trên web cũ ⇒ tab lỗi).
3. Lane `20261205153214` TEST rồi production (dry-run → `--apply`, biên nhận), SAU các migration nền Đợt 1–4 (`20261204055228`,
   `20261204055502`, `20261204065229`, `20261204065232`, `20261205093000`, `20261205153000`). Không áp trong khung 20:55–21:10. Sinh lại
   provenance, `types.ts`, surfaces; merge PR ngay sau.
4. Phát hành connector **toàn cây** (broker + `hermes-runtime`) có trang `learning` bản mới; cấu hình host giữ `"learning"` trong
   `actionPages`; khởi động lại connector. Triển khai skill chuẩn (`deploy.sh`).
5. Lane migration bật `20261205164035` TEST rồi production ⇒ khoá bật, kết nối `inherit_crm` nhận khoá. Kiểm trên hồ sơ TEST trước:
   đề xuất một quy tắc hạng mục + một quy tắc chữ, duyệt trên web, gợi ý trả hạng mục cho người khác, `companyRules` có quy tắc.
6. SOUL (điều phối viên): nhắc `companyRules` là dữ liệu tham khảo; không cần đổi job cron 21:00.

Lùi: `revert/hermes_learning_propose_activation_revert_v1.sql` (tắt khoá, xoá dòng; rào `legacy_allowlist`) rồi
`revert/hermes_learning_company_rules_revert_v1.sql` (thân bước / lõi về bản cũ, bỏ bốn RPC; giữ kho, đề xuất, từ khoá đã thêm — gỡ từ
khoá trên màn hạng mục nếu cần). Connector / skill không phải lùi (RPC vắng ⇒ `companyRules` null; mã lý do thừa vô hại). Hai lưu ý:

- Sau khi lùi, đề xuất loại mới (`category_rule` / `text_rule`) còn trong bảng (tệp lùi giữ dữ liệu và CHECK loại). Bước trang về thân
  `20261111015658`, mà bản xem trước `learning.decide` của thân đó gắn nhãn bằng `CASE … ELSE 'Cảnh báo kiểm học'` ⇒ trên Zalo, đề xuất
  loại mới hiện thành "#N Cảnh báo kiểm học → DUYỆT / BỎ". Web Đợt 5 vẫn hiện đúng nhãn "Quy tắc hạng mục" / "Quy tắc chữ". Lõi duyệt
  cũng về thân cũ: duyệt / bỏ chúng sau khi lùi chỉ là ghi nhận, KHÔNG thêm từ khoá, KHÔNG vào kho quy tắc — câu "Duyệt là áp dụng cho
  toàn công ty" trên web khi đó không còn đúng. Không lùi web về bản trước Đợt 5 khi bảng còn dòng loại mới: khuôn Zod cũ chỉ nhận ba
  loại (`learningReviewClient.ts`) ⇒ cả tab Bài học không tải được.
- KHÔNG lùi connector (về bản thiếu nhãn "Quy tắc hạng mục" / "Quy tắc chữ" của `learning-digest.mjs`) khi còn đề xuất loại mới đang chờ:
  tin tối 21:00 hỏng. Quyết định hết (duyệt / bỏ) các đề xuất đó trước, hoặc giữ connector bản mới.

### 7.7 Làm tay còn lại

- Quy tắc chữ trái luật an toàn lọt duyệt: "Ngừng áp dụng" trên web (trợ lý vẫn bỏ qua vì `note` của `companyRules` và skill chuẩn).
- Từ khoá đã thêm là dữ liệu hạng mục thường: gỡ trên `/settings/income-expense-types`; tab Bài học hiện "từ khoá còn / đã gỡ".
