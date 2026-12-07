-- Hermes học có kiểm duyệt, Đợt 5 bot Zalo: QUY TẮC CÔNG TY (docs/plans/hermes-crm/HOC-CO-KIEM-DUYET.md mục 7).
-- VẤN ĐỀ. Người dùng muốn dạy bot một lần cho cả công ty ("từ nay <cụm> vào hạng mục <X>", hay một quy tắc ngắn). Bài học kiểu cũ (skill /
--   bộ nhớ / cảnh báo kiểm học) chỉ ở trợ lý của một người; duyệt chỉ là ghi nhận, không áp cho ai.
-- LUẬT MỚI.
--  1. Thao tác learning.propose (trang connector "learning"): người đã ghép nhắn riêng tạo ĐỀ XUẤT CHỜ (kind category_rule / text_rule)
--     trong app_private.hermes_learning_proposals. SQL LUÔN xem trước (mọi chính sách); mô hình không có đường nào tạo quy tắc đang áp dụng
--     hay tự duyệt: bước này chỉ chèn dòng 'pending'. Trùng (chờ / đã bỏ / đang áp / đã có sẵn) ⇒ báo, không tạo thêm; tối đa 10 đề xuất
--     quy tắc một người trong 24 giờ.
--     - Quy tắc hạng mục: cụm 2–8 chữ (≤ 60 ký tự, không dấu phẩy / chấm phẩy / ngoặc) + phiếu chi / phiếu thu + hạng mục đích dùng được.
--       Phiếu chi dùng đúng tập app_private.hermes_expense_category_ok_v1 của bot; phiếu thu dùng đúng tập Đợt 4
--       app_private.hermes_statement_income_category_ok_v1 (hạng mục luồng hệ thống, ẩn, hạn chế, cọc, khoản phí không bao giờ nhận). Tên mơ
--       hồ ⇒ hỏi lại (name_unresolved field category); có ở cả thu lẫn chi ⇒ hỏi loại phiếu. Người đề xuất phải xem được hạng mục như
--       trên web (can_access_org_entity('categories','view')); không có ⇒ learning_rule_category_view_required, không lộ tên hạng mục nào.
--     - Quy tắc chữ: ≤ 300 ký tự sau khi làm sạch.
--  2. Duyệt = áp cho TOÀN CÔNG TY trong CÙNG giao dịch với quyết định (lõi chung hermes_learning_apply_v1: web crm_ui hoặc learning.decide).
--     - Quy tắc hạng mục: thêm cụm vào income_expense_types.keywords (chống trùng theo dạng bỏ dấu như parseKeywordsText của web, tối đa 60
--       cụm một hạng mục) ⇒ public.ie_category_suggest_v1 (gợi ý dùng chung của web + bot) trả hạng mục đó cho MỌI người. Người duyệt cần
--       users.edit (cổng cũ) VÀ đúng điều kiện sửa từ khoá của web: public.ie_type_rule_editor_ok_v1 (chủ công ty / quản trị hệ thống) +
--       quyền categories.edit. Kiểm ở xem trước, trước biên nhận, và lần cuối trong lõi (dòng hạng mục khoá FOR UPDATE).
--     - Quy tắc chữ: vào kho MỚI app_private.hermes_company_rules (đang áp dụng / đã ngừng, ai duyệt, lúc nào, từ đề xuất nào). Trần 20 quy
--       tắc đang áp dụng, tổng 3000 ký tự, mỗi quy tắc 300 — trigger guard giữ trần dưới khoá công ty.
--     - "Bỏ" hoặc chưa quyết định ⇒ không áp cho ai, kể cả người đề xuất. Bài học kiểu cũ giữ nghĩa "duyệt = ghi nhận".
--  3. public.hermes_company_rules_v1(org): quy tắc chữ đang áp dụng cho crm_auth_context (thành viên ACTIVE, chưa nghỉ việc).
--  4. Web tab Bài học: public.hermes_company_rules_review_v1 (danh sách đang áp dụng / đã ngừng, quy tắc hạng mục đã duyệt + từ khoá còn hay
--     không, kiểm va chạm của đề xuất chờ), public.hermes_company_rule_stop_v1 ("Ngừng áp dụng", lưu vết người / lúc / ghi chú),
--     public.hermes_company_rule_create_v1 ("Tạo quy tắc công ty từ bài học này": chỉ từ bài học kiểu cũ ĐÃ duyệt, quản trị tự viết lại ≤ 300
--     ký tự, không chép nguyên văn). Cả ba qua cổng users.edit như trang Bài học.
-- LÀM SẠCH. app_private.hermes_rule_text_clean_v1 (IMMUTABLE; lặp tới điểm bất động ⇒ chạy lại không đổi, không hội tụ ⇒ NULL): ký tự
--   điều khiển / ngắt dòng ⇒ dấu cách (ngắt dòng giữ tới hết phần che), bỏ mọi ký tự vô hình theo lớp Unicode (Default_Ignorable_Code_Point ∪ Cf: đổi chiều, cô lập chiều, thẻ U+E00xx, chọn biến thể, chữ đệm …), NFC, gộp
--   khoảng trắng, che bí mật theo từng mẫu REDACTIONS của infra/hermes-learning-audit/learning_audit.py (khoá riêng PEM, authorization /
--   cookie, bearer, JWT, sk-/rk-/pk-, token nhà cung cấp, mật khẩu trong chuỗi kết nối, curl -u, mysql -p, sshpass -p, --password / --api-key,
--   nhãn kiểu biến / khoá JSON / camelCase như DB_PASSWORD=, PGPASSWORD=, "password":, dbPassword:, API_TOKEN=, *_key=, nhãn mật khẩu / token /
--   mã khoá tiếng Việt, nhãn ngắn pass / mk có ":" hoặc "="; lưới cuối CHẶT hơn bản Python: chuỗi ≥ 32 ký tự lẫn hoa-thường hoặc lẫn chữ-số
--   đều che). Cột body của kho và source.text của đề xuất quy tắc chữ có CHECK "đã làm sạch" (IS NOT DISTINCT FROM: NULL không lọt) ⇒
--   không đường nào ghi chữ chưa che.
-- INVOKER / DEFINER.
--   DEFINER (chủ postgres): bước trang có sẵn (thay thân, giữ OID), lõi quyết định có sẵn (thay thân), trigger guard của kho mới (kiểm nguồn /
--   trần đọc được bảng đề xuất kể cả khi ai đó có quyền ghi thẳng), và bốn RPC public mới (vai API không có quyền bảng nào trong app_private;
--   mỗi hàm tự kiểm thành viên ACTIVE đúng công ty + chưa nghỉ việc — hermes_member_v1 / hermes_learning_admin_v1 — trước khi đọc dòng nào).
--   INVOKER: mọi hàm phụ mới (không cấp EXECUTE cho vai nào; chỉ chạy bên trong các hàm DEFINER ở trên nên quyền là của chủ hàm). Không cấp
--   USAGE app_private cho vai API.
-- KHOÁ. assistant.learning_propose seed TẮT, chưa có dòng chính sách ⇒ learning.propose đóng (guard chung). Bật ở migration riêng
--   20261205164035_hermes_learning_propose_activation_v1.sql SAU khi connector có trang learning bản mới + web đã promote.
-- THỨ TỰ PHÁT HÀNH. Promote web (nhãn khoá, hai loại đề xuất mới, RPC mới; RPC chưa có ⇒ PGRST202 xử lý êm) TRƯỚC hoặc CÙNG lúc áp file này;
--   connector (learning.propose, nhãn loại mới của tin tối, companyRules của crm_auth_context) trước migration bật; rồi skill / SOUL.
-- Ghim md5 hai thân thay thế: bước = thân 20261111015658 (đo từ file đã phát hành), lõi = thân 20261031041523; lượt hai (idempotent) chấp
--   nhận thân mới. Lệch ⇒ dừng, nêu md5 lạ, không đè. Sau file này, tệp lùi khung giờ tin tối (hermes_learning_digest_window_revert_v1.sql)
--   bị chính ghim md5 của nó chặn — lùi file này trước (docs/plans/hermes-crm/revert/hermes_learning_company_rules_revert_v1.sql).
-- Chưa áp TEST/production.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';

DO $requires$
DECLARE v_step text; v_apply text;
BEGIN
  IF to_regclass('app_private.hermes_learning_proposals') IS NULL OR to_regclass('app_private.hermes_action_receipts') IS NULL
    OR to_regclass('app_private.hermes_capabilities') IS NULL OR to_regclass('app_private.hermes_assistants') IS NULL
    OR to_regclass('public.income_expense_types') IS NULL OR to_regclass('public.organizations') IS NULL
    OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.income_expense_types') AND attname='keywords' AND NOT attisdropped)
    OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid=to_regclass('app_private.hermes_learning_proposals')
      AND conname='hermes_learning_proposals_kind_check')
    OR to_regprocedure('public.hermes_learning_action_v1(jsonb,text,text,uuid,jsonb,jsonb,text)') IS NULL
    OR to_regprocedure('app_private.hermes_learning_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text)') IS NULL
    OR to_regprocedure('app_private.hermes_action_guard_v1(jsonb,text)') IS NULL
    OR to_regprocedure('app_private.hermes_action_receipt_begin_v1(jsonb,text,uuid,jsonb)') IS NULL
    OR to_regprocedure('app_private.hermes_action_receipt_finish_v1(jsonb,text,uuid,jsonb,text,text)') IS NULL
    OR to_regprocedure('app_private.hermes_action_reason_v1(text,text,text)') IS NULL
    OR to_regprocedure('app_private.hermes_learning_admin_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.hermes_learning_apply_v1(uuid,uuid,uuid[],text,text,uuid,text)') IS NULL
    OR to_regprocedure('app_private.hermes_learning_result_v1(uuid,uuid[],text,boolean)') IS NULL
    OR to_regprocedure('app_private.hermes_learning_digest_window_open_v1()') IS NULL
    OR to_regprocedure('app_private.hermes_member_v1(uuid,uuid)') IS NULL
    OR to_regprocedure('app_private.is_actor_offboarded_v1()') IS NULL
    OR to_regprocedure('app_private.hermes_request_v1(jsonb,text[])') IS NULL
    OR to_regprocedure('app_private.hermes_uuid_v1(jsonb)') IS NULL
    OR to_regprocedure('app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid)') IS NULL
    OR to_regprocedure('app_private.hermes_expense_category_ok_v1(uuid,uuid)') IS NULL
    OR to_regprocedure('app_private.hermes_statement_income_category_ok_v1(uuid,uuid)') IS NULL
    OR to_regprocedure('public.ie_category_suggest_v1(uuid,jsonb,text,boolean)') IS NULL
    OR to_regprocedure('public.ie_quick_text_v1(text,boolean)') IS NULL
    OR to_regprocedure('public.ie_type_rule_editor_ok_v1(uuid)') IS NULL
    OR to_regprocedure('public.can_access_org_entity(text,text)') IS NULL
    OR to_regprocedure('public.hermes_name_fold_v1(text)') IS NULL THEN
    RAISE EXCEPTION 'hermes_learning_company_rules_dependency_missing'; END IF;
  SELECT md5(replace(p.prosrc,chr(13),'')) INTO v_step FROM pg_catalog.pg_proc p
    WHERE p.oid=to_regprocedure('app_private.hermes_learning_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text)');
  IF v_step IS NULL OR v_step NOT IN ('eaa04e7f508280eeaf11d386ce2a8309','b1174b6d4fb2fddae06a3ad065910885') THEN
    RAISE EXCEPTION 'hermes_learning_action_step_body_drift: %',COALESCE(v_step,'missing'); END IF;
  SELECT md5(replace(p.prosrc,chr(13),'')) INTO v_apply FROM pg_catalog.pg_proc p
    WHERE p.oid=to_regprocedure('app_private.hermes_learning_apply_v1(uuid,uuid,uuid[],text,text,uuid,text)');
  IF v_apply IS NULL OR v_apply NOT IN ('21e827007498bc4f82e8244ede61df40','62815a705ed1cdbbc16dd64b9786f74f') THEN
    RAISE EXCEPTION 'hermes_learning_apply_body_drift: %',COALESCE(v_apply,'missing'); END IF;
END $requires$;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- 1. Làm sạch + che bí mật (IMMUTABLE: dùng trong CHECK). Lặp tới điểm bất động nên chạy lại trên kết quả không đổi gì; không hội tụ
--    trong trần vòng ⇒ NULL (người gọi từ chối bằng mã riêng).
CREATE OR REPLACE FUNCTION app_private.hermes_rule_text_clean_v1(p_text text)
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE v text; v_prev text; v_round integer; m text[];
BEGIN
  IF p_text IS NULL THEN RETURN NULL; END IF;
  -- ĐIỂM BẤT ĐỘNG. Một vòng = mọi bước dưới đây (bỏ ký tự lạ, NFC, che bí mật, lưới cuối, gộp khoảng trắng). Lặp tới khi một vòng không
  -- đổi gì rồi trả đúng chuỗi đó ⇒ clean(clean(x)) = clean(x) với MỌI x hội tụ, theo cấu tạo, không dựa vào từng biểu thức (CHECK
  -- "đã làm sạch" của đề xuất và của kho cần đúng tính chất này). Trần 4 vòng: bộ mẫu độc lập của review (273 846 mẫu) dừng ở vòng 1
  -- (không đổi gì) 47 374 mẫu, vòng 2 226 465 mẫu, vòng 3 chỉ 7 mẫu (vòng 1 che trên chữ còn ngắt dòng như Python, gộp ngắt dòng cuối vòng
  -- ghép ra một giá trị trong nháy mới cho vòng 2); vòng cuối luôn chỉ xác nhận không đổi. KHÔNG có vòng dư: chuỗi cố ý xếp chồng lần trễ
  -- (xuống dòng lặp giữa các nhãn) có khi cần đúng 4 vòng, có khi 5 vòng trở lên ⇒ NULL, bị từ chối ở lượt xem trước chứ không lưu sai (số
  -- đo ở mục 7.5.1 của HOC-CO-KIEM-DUYET.md). Trần cố định giữ thời gian xấu nhất của CHECK trong giới hạn (≤ 4 lần một vòng).
  -- Không hội tụ trong trần ⇒ NULL: bước đề xuất trả learning_rule_text_unstable ở lượt xem trước, tạo trên web báo
  -- hermes_company_rule_text_unstable; CHECK so bằng IS NOT DISTINCT FROM nên NULL không lọt.
  v:=p_text;
  FOR v_round IN 1..4 LOOP
    v_prev:=v;
    -- Ngắt dòng "\r\n" ⇒ "\n" (như \r?\n của Python); ký tự điều khiển khác (C0 trừ "\n", DEL, C1) và ngắt dòng / đoạn Unicode ⇒ dấu cách.
    -- "\n" GIỮ tới hết phần che (Python che trên chữ còn ngắt dòng: giá trị không vượt qua "\n"), gộp thành dấu cách ở cuối vòng.
    v:=replace(v,chr(13)||chr(10),chr(10));
    v:=regexp_replace(v,'[\u0001-\u0009\u000B-\u001F\u007F-\u009F\u2028\u2029]',' ','g');
    -- Ký tự vô hình bỏ hẳn, theo LỚP của Unicode (không liệt kê lẻ): mọi Default_Ignorable_Code_Point — gạch nối mềm, CGJ, chữ đệm Hangul,
    -- chọn biến thể (kể cả bổ sung), dấu định dạng chiều / cô lập chiều / nối / ngăn U+200B–200F, U+202A–202E, U+2060–206F, BOM, thẻ
    -- U+E0000–E0FFF, định dạng nhạc, U+FFF0–FFF8 — cùng phần còn lại của lớp Cf (dấu số Ả Rập / Syriac, chú thích liên dòng U+FFF9–FFFB,
    -- định dạng chữ Kaithi / chữ tượng hình Ai Cập). Bỏ TRƯỚC khi dựng NFC: ký tự đứng giữa chữ và dấu không làm chuỗi sạch lệch NFC.
    v:=regexp_replace(v,'[\u00AD\u034F\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFB\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0000-\U000E0FFF]','','g');
    v:=normalize(v,NFC);
    -- Khoảng trắng ngang (mọi White_Space trừ "\n") gộp thành một dấu cách.
    v:=regexp_replace(v,'[ \u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]+',' ','g');
    -- Che bí mật: HAI PHA. Pha 1 = REDACTIONS của infra/hermes-learning-audit/learning_audit.py, MỖI mục Python là MỘT lệnh ở đây, cùng thứ
    -- tự: họ mật khẩu (dạng có cờ i, HOA, _PASS, camelCase) là một lệnh, họ token / khoá (có cờ i, HOA, camelCase, hậu tố _key) là một lệnh
    -- — như một regex của Python, nhãn ĐỨNG TRƯỚC thắng; phần có cờ i viết bằng lớp hoa / thường (lệnh không cờ i), biên trái là lookbehind
    -- như Python. Ngữ pháp giá trị của Python: trong nháy = _QUOTED_VALUE (không qua "\n"), một từ = _ANY_VALUE (họ mật khẩu, "password
    -- is", pass / mk, nhãn tiếng Việt) hay _ASCII_VALUE (họ token / khoá, "token là / của"), dấu phẩy / chấm phẩy dừng giá trị như
    -- _CLAUSE_END, dấu ngăn = _SEP (nhận tối đa hai ngắt dòng sau ":" "="); giá trị trong nháy giữ nháy ("X" ⇒ "[đã che]") như _masked.
    -- Không có nhánh giữ số của khách / chữ thường của _mask_short_label / _mask_vi_label nên chặt hơn. Pha 2 = phần mở rộng chặt hơn của
    -- SQL, chạy SAU pha 1 nên không nuốt nhãn mà Python che. Chốt: chỉ ĐÚNG năm dấu của chính bộ lọc ("[đã che]", "[khoá đã che]",
    -- "[khoá riêng đã che]", "[JWT đã che]", "[chuỗi lạ đã che]") không che lại, kể cả sau tối đa 9 dấu nháy / định dạng / dấu cách / ngắt
    -- dòng / ":" "=" — đủ cho khoảng xa nhất từ chỗ chốt tới dấu khi biểu thức chọn dấu ngăn ngắn nhất (ngay sau ":" / "="): phần còn lại của
    -- dấu ngăn "[*_`]{0,2} ?(?:\n ?){0,2}" = 7 + nháy thoát \" = 9 (nhánh "là :" chỉ tới 6), nên "**Mật khẩu:** X", "**Mật khẩu:**\n\nX",
    -- 'x:** \"X\"' ra đúng dạng chỉ che giá trị ngay vòng đầu; chữ tự viết giống dấu ("[ab đã che]X") hay giá trị mở bằng "[" vẫn che. Test
    -- đối chiếu cùng bộ mẫu qua hai bên: learning-company-rules-sql.test.mjs "TC6b" (mỗi lệnh che có mẫu giữ chốt và nhánh giá trị), "TC6d"
    -- (bộ mẫu độc lập của review).
    v:=regexp_replace(v,'-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[A-Za-z0-9+/= \n-]*','[khoá riêng đã che]','g');
    v:=regexp_replace(v,'(^|[^[:alnum:]_])((?:proxy-)?authorization|(?:set-)?cookie)( *[:=] *)[^ \n][^\n]*','\1\2\3[đã che]','gi');
    v:=regexp_replace(v,'(^|[^[:alnum:]_])(bearer)( +)[A-Za-z0-9._~+/=-]{8,}','\1\2\3[đã che]','gi');
    v:=regexp_replace(v,'(^|[^A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}','\1[JWT đã che]','g');
    v:=regexp_replace(v,'(^|[^A-Za-z0-9])(?:sk|rk|pk)[-_][A-Za-z0-9_-]{16,}','\1[khoá đã che]','g');
    v:=regexp_replace(v,'(^|[^A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sbp_[A-Za-z0-9]{20,}|sb_(?:secret|publishable)_[A-Za-z0-9_-]{10,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|hc_[A-Za-z0-9_-]{43,}|CFPAT-[A-Za-z0-9_-]{20,}|vcp_[A-Za-z0-9_-]{20,}|[0-9]{6,12}:AA[A-Za-z0-9_-]{30,})','\1[khoá đã che]','g');
    -- Chuỗi kết nối postgresql://u:PASS@host.
    v:=regexp_replace(v,'([a-z][a-z0-9+.-]{1,30}://[^ \n/:@]{0,128}:)(?![\\*_`"'':= \n]{0,9}\[(?:khoá |khoá riêng |JWT |chuỗi lạ )?đã che\])[^ \n/@]{1,255}@','\1[đã che]@','gi');
    -- curl -u / --user tên:mật khẩu; mysql … -pMẬTKHẨU; sshpass -p MẬTKHẨU.
    v:=regexp_replace(v,'(^|[ \n])((?:-u|--user)(?: +|=)["'']?[^ \n:"'']{1,128}:)(?![\\*_`"'':= \n]{0,9}\[(?:khoá |khoá riêng |JWT |chuỗi lạ )?đã che\])[^ \n"'']+','\1\2[đã che]','g');
    v:=regexp_replace(v,'(^|[ \n])((?:mysql|mariadb|mysqldump|mysqladmin)(?: [^ \n]+){0,8} -p)(?![\\*_`"'':= \n]{0,9}\[(?:khoá |khoá riêng |JWT |chuỗi lạ )?đã che\])[^ \n"'']+','\1\2[đã che]','g');
    v:=regexp_replace(v,'(^|[ \n])(sshpass +-p *)(?![\\*_`"'':= \n]{0,9}\[(?:khoá |khoá riêng |JWT |chuỗi lạ )?đã che\])[^ \n"'']+','\1\2[đã che]','g');
    -- Giá trị sau nhãn (mọi lệnh từ đây tới hết phần mở rộng): trong nháy như _QUOTED_VALUE (có dấu cách, không qua "\n"; dấu thoát bên
    -- trong "a\"b"; nháy thoát \"X\" của JSON nằm trong chuỗi, bên trong được có nháy thường; gạch chéo lẻ ngay trước nháy đóng), giữ nháy
    -- như _masked, hoặc một từ. Dấu phẩy / chấm phẩy chỉ kết thúc từ khi sau nó là khoảng trắng, hết chuỗi hay nhãn thông tin khách
    -- ("DB_PASSWORD=X,mã khoá: …", "mật khẩu: X,CCCD: …") — như _CLAUSE_END ("Abc,def123" là MỘT mật khẩu); lệnh không cờ i viết nhãn
    -- khách bằng lớp hoa / thường. Họ token / khoá: giá trị chỉ ký tự ASCII và phải dừng trước khoảng trắng / nháy / dấu phẩy như
    -- _ASCII_VALUE ("token: X,mật khẩu: Y" ⇒ X dừng ở dấu phẩy). Giá trị một từ sau NHÃN không được CHỈ gồm * / _ / ` (dấu định dạng
    -- của chính nhãn) rồi khoảng trắng / hết chuỗi: "**Mật khẩu wifi:**\n\n\nX" (giá trị quá hai ngắt dòng) thì không tách "**" thành dấu
    -- ngăn + giá trị "*" nữa, nhãn để nguyên ở vòng này và che X ở vòng sau khi ngắt dòng đã gộp thành dấu cách (Python để lộ X); "Mk: `,X"
    -- (dấu phẩy liền sau, giá trị đi tiếp như _CLAUSE_END) vẫn che như Python.
    -- Tham số dòng lệnh --password X, --api-key=X: KHÔNG có điều kiện trên. Dấu ngăn của lệnh này chỉ là dấu cách / "=": bỏ qua giá trị
    -- "**" thì họ mật khẩu / token chạy sau bắt lại chính chữ "password" với dấu ngăn qua ngắt dòng và lấy nhãn dòng dưới làm giá trị
    -- ("--password=**\nmk: X" lộ X). Giữ ngữ pháp giá trị như 3852086aa: "--password=* X" lộ X như 3852086aa (Python che nhờ
    -- _NOT_LIST_ITEM; mục 7.5.1 của HOC-CO-KIEM-DUYET.md).
    v:=regexp_replace(v,'(^|[ \n])(--?[a-z0-9-]{0,30}(?:password|passwd|secret|token|api-?key)(?: +|=))(?![\\*_`"'':= \n]{0,9}\[(?:khoá |khoá riêng |JWT |chuỗi lạ )?đã che\])(?:(")(?:(?:[^"\\\n]|\\[^\n])+\\?|\\)"|(\\")(?:(?:[^\\\n]|\\[^"\n])+\\?|\\)\\"|('')(?:(?:[^''\\\n]|\\[^\n])+\\?|\\)''|(\\'')(?:(?:[^\\\n]|\\[^''\n])+\\?|\\)\\''|(`)(?:(?:[^`\\\n]|\\[^\n])+\\?|\\)`|(\\`)(?:(?:[^\\\n]|\\[^`\n])+\\?|\\)\\`|["''`]?(?:[^ \n,;"''`<>]|[,;](?![ \n]|$)(?!(?:cccd|cmnd|cmt|sđt|sdt|đt|dt|stk|tk|e-?mail|mail|mã|ma)(?:[ \n:=]|$)))+)','\1\2\3\4\5\6\7\8[đã che]\3\4\5\6\7\8','gi');
    -- Họ mật khẩu, MỘT lệnh: DB_PASSWORD=x, "password": "x", x-db-pwd: x | PGPASSWORD=x (HOA) | X_PASS=x | dbPassword: x (camelCase).
    -- Lọc trước chỉ để nhanh, không đổi kết quả: mọi nhãn của họ chứa "pass" hay "pwd" (lớp hoa / thường ASCII) — thiếu thì lệnh không khớp.
    IF v ~* '(pass|pwd)' THEN
    v:=regexp_replace(v,'((?:(?<![A-Za-z0-9])(?:[A-Za-z0-9]{1,40}[_-]){0,4}(?:[pP][aA][sS][sS][wW][oO][rR][dD]|[pP][aA][sS][sS][wW][dD]|[pP][wW][dD]|[pP][aA][sS][sS][pP][hH][rR][aA][sS][eE])(?:[_-][A-Za-z0-9]{1,40}){0,2}|(?<![A-Za-z0-9])[A-Z0-9]{1,40}(?:PASSWORD|PASSWD|PWD)|(?<![A-Za-z0-9_])[A-Z0-9_]{1,40}_PASS|(?<![A-Za-z0-9_])[a-z][a-zA-Z0-9]{0,40}(?:Password|Passwd|Pwd|Passphrase)) ?[\\"''`*_]{0,3} ?[:=][*_`]{0,2} ?(?:\n ?){0,2})(?![\\*_`"'':= \n]{0,9}\[(?:khoá |khoá riêng |JWT |chuỗi lạ )?đã che\])(?:(")(?:(?:[^"\\\n]|\\[^\n])+\\?|\\)"|(\\")(?:(?:[^\\\n]|\\[^"\n])+\\?|\\)\\"|('')(?:(?:[^''\\\n]|\\[^\n])+\\?|\\)''|(\\'')(?:(?:[^\\\n]|\\[^''\n])+\\?|\\)\\''|(`)(?:(?:[^`\\\n]|\\[^\n])+\\?|\\)`|(\\`)(?:(?:[^\\\n]|\\[^`\n])+\\?|\\)\\`|(?!["''`]?[*_`]*(?:[ \n]|$))["''`]?(?:[^ \n,;"''`<>]|[,;](?![ \n]|$)(?!(?:[cC][cC][cC][dD]|[cC][mM][nN][dD]|[cC][mM][tT]|[sS][đĐ][tT]|[sS][dD][tT]|[đĐ][tT]|[dD][tT]|[sS][tT][kK]|[tT][kK]|[eE]-?[mM][aA][iI][lL]|[mM][aA][iI][lL]|[mM][ãÃ]|[mM][aA])(?:[ \n:=]|$)))+)','\1\2\3\4\5\6\7[đã che]\2\3\4\5\6\7','g');
    END IF;
    -- Họ token / khoá, MỘT lệnh: API_TOKEN=x, client_secret: x | GHTOKEN=x (HOA) | authToken: x (camelCase) | "service_role_key": "x".
    -- Lọc trước chỉ để nhanh: mọi nhãn của họ chứa "secret", "token" hay "key" (kể cả api key, ApiKey, hậu tố _key). Nhánh hậu tố _key:
    -- danh sách loại trừ của _KEY_SUFFIX (lookahead "(?!(?:dedupe|…)_key)" ở đầu nhãn) viết thành điều kiện ngay sau gạch dưới đầu tiên —
    -- tương đương vì đoạn đầu là cả cụm chữ / số từ biên trái tới gạch dưới đó; PostgreSQL chạy lookahead ở đầu nhãn tại MỌI vị trí (chậm
    -- ~40 lần trên văn bản thường), sau gạch dưới thì chỉ ở chỗ có gạch dưới.
    IF v ~* '(secret|token|key)' THEN
    v:=regexp_replace(v,'((?:(?<![A-Za-z0-9])(?:[A-Za-z0-9]{1,40}[_-]){0,4}(?:[aA][pP][iI][ _-]?[kK][eE][yY]|[cC][lL][iI][eE][nN][tT][_-]?[sS][eE][cC][rR][eE][tT]|[sS][eE][cC][rR][eE][tT][ _-]?[kK][eE][yY]|[sS][eE][cC][rR][eE][tT]|[aA][cC][cC][eE][sS][sS][_-]?[tT][oO][kK][eE][nN]|[rR][eE][fF][rR][eE][sS][hH][_-]?[tT][oO][kK][eE][nN]|[aA][uU][tT][hH][_-]?[tT][oO][kK][eE][nN]|[tT][oO][kK][eE][nN]|[aA][cC][cC][eE][sS][sS][_-]?[kK][eE][yY]|[pP][rR][iI][vV][aA][tT][eE][_-]?[kK][eE][yY])(?:[_-][A-Za-z0-9]{1,40}){0,2}|(?<![A-Za-z0-9])[A-Z0-9]{1,40}(?:SECRET|TOKEN)|(?<![A-Za-z0-9_])[a-z][a-zA-Z0-9]{0,40}(?:Secret|ApiKey|Token)|(?<![A-Za-z0-9_-])[A-Za-z0-9]{1,40}_(?:(?![kK][eE][yY])|(?<!(?:^|[^A-Za-z0-9])(?:[dD][eE][dD][uU][pP][eE]|[iI][dD][eE][mM][pP][oO][tT][eE][nN][cC][yY]|[pP][rR][iI][mM][aA][rR][yY]|[fF][oO][rR][eE][iI][gG][nN]|[sS][oO][rR][tT]|[cC][aA][cC][hH][eE]|[rR][eE][qQ][uU][eE][sS][tT]|[pP][aA][rR][tT][iI][tT][iI][oO][nN]|[uU][nN][iI][qQ][uU][eE]|[gG][rR][oO][uU][pP]|[mM][aA][pP])_))(?:[A-Za-z0-9]{1,40}_){0,4}[kK][eE][yY]) ?[\\"''`*_]{0,3} ?[:=][*_`]{0,2} ?(?:\n ?){0,2})(?![\\*_`"'':= \n]{0,9}\[(?:khoá |khoá riêng |JWT |chuỗi lạ )?đã che\])(?:(")(?:(?:[^"\\\n]|\\[^\n])+\\?|\\)"|(\\")(?:(?:[^\\\n]|\\[^"\n])+\\?|\\)\\"|('')(?:(?:[^''\\\n]|\\[^\n])+\\?|\\)''|(\\'')(?:(?:[^\\\n]|\\[^''\n])+\\?|\\)\\''|(`)(?:(?:[^`\\\n]|\\[^\n])+\\?|\\)`|(\\`)(?:(?:[^\\\n]|\\[^`\n])+\\?|\\)\\`|(?!["''`]?[*_`]*(?:[ \n]|$))["''`]?(?:[-!#-&(-+.-:=?-_a-~]|[,;](?![ \n]|$)(?!(?:[cC][cC][cC][dD]|[cC][mM][nN][dD]|[cC][mM][tT]|[sS][đĐ][tT]|[sS][dD][tT]|[đĐ][tT]|[dD][tT]|[sS][tT][kK]|[tT][kK]|[eE]-?[mM][aA][iI][lL]|[mM][aA][iI][lL]|[mM][ãÃ]|[mM][aA])(?:[ \n:=]|$)))+(?=[ \n"''`<>,;]|$))','\1\2\3\4\5\6\7[đã che]\2\3\4\5\6\7','g');
    END IF;
    -- "DB_PASSWORD is X": như Python, trước "password is" chỉ cần không phải chữ / số (gạch dưới được); "is :" / "is =" che giá trị.
    v:=regexp_replace(v,'(^|[^A-Za-z0-9])((?:password|passwd|pwd|passphrase) +is +(?:[:=][*_`]{0,2} ?)?)(?![\\*_`"'':= \n]{0,9}\[(?:khoá |khoá riêng |JWT |chuỗi lạ )?đã che\])(?:(")(?:(?:[^"\\\n]|\\[^\n])+\\?|\\)"|(\\")(?:(?:[^\\\n]|\\[^"\n])+\\?|\\)\\"|('')(?:(?:[^''\\\n]|\\[^\n])+\\?|\\)''|(\\'')(?:(?:[^\\\n]|\\[^''\n])+\\?|\\)\\''|(`)(?:(?:[^`\\\n]|\\[^\n])+\\?|\\)`|(\\`)(?:(?:[^\\\n]|\\[^`\n])+\\?|\\)\\`|(?!["''`]?[*_`]*(?:[ \n]|$))["''`]?(?:[^ \n,;"''`<>]|[,;](?![ \n]|$)(?!(?:cccd|cmnd|cmt|sđt|sdt|đt|dt|stk|tk|e-?mail|mail|mã|ma)(?:[ \n:=]|$)))+)','\1\2\3\4\5\6\7\8[đã che]\3\4\5\6\7\8','gi');
    -- "token là X" (_VI_IS; "là :" che giá trị), "Token của Vercel: X", "token của vercel.com: X" — giá trị ASCII như _ASCII_VALUE.
    v:=regexp_replace(v,'(^|[^[:alnum:]_-])(token(?: +(?:là|la) +(?:[:=][*_`]{0,2} ?)?| của [^ \n:=]{1,30} ?[\\"''`*_]{0,3} ?[:=][*_`]{0,2} ?(?:\n ?){0,2}))(?![\\*_`"'':= \n]{0,9}\[(?:khoá |khoá riêng |JWT |chuỗi lạ )?đã che\])(?:(")(?:(?:[^"\\\n]|\\[^\n])+\\?|\\)"|(\\")(?:(?:[^\\\n]|\\[^"\n])+\\?|\\)\\"|('')(?:(?:[^''\\\n]|\\[^\n])+\\?|\\)''|(\\'')(?:(?:[^\\\n]|\\[^''\n])+\\?|\\)\\''|(`)(?:(?:[^`\\\n]|\\[^\n])+\\?|\\)`|(\\`)(?:(?:[^\\\n]|\\[^`\n])+\\?|\\)\\`|(?!["''`]?[*_`]*(?:[ \n]|$))["''`]?(?:[-!#-&(-+.-:=?-_a-~]|[,;](?![ \n]|$)(?!(?:cccd|cmnd|cmt|sđt|sdt|đt|dt|stk|tk|e-?mail|mail|mã|ma)(?:[ \n:=]|$)))+(?=[ \n"''`<>,;]|$))','\1\2\3\4\5\6\7\8[đã che]\3\4\5\6\7\8','gi');
    -- Nhãn ngắn pass / mk: chỉ khi đứng riêng và có ":" hoặc "=" ("pass phòng", "mk là chủ nhà" không phải mật khẩu); chạy TRƯỚC
    -- nhãn tiếng Việt như Python: "Mật khẩu wifi: X,pass: Y" thì Y đã che trước khi nhãn tiếng Việt lấy "X,pass:" làm giá trị.
    v:=regexp_replace(v,'(^|[^[:alnum:]_-])((?:pass|mk) ?[\\"''`*_]{0,3} ?[:=][*_`]{0,2} ?(?:\n ?){0,2})(?![\\*_`"'':= \n]{0,9}\[(?:khoá |khoá riêng |JWT |chuỗi lạ )?đã che\])(?:(")(?:(?:[^"\\\n]|\\[^\n])+\\?|\\)"|(\\")(?:(?:[^\\\n]|\\[^"\n])+\\?|\\)\\"|('')(?:(?:[^''\\\n]|\\[^\n])+\\?|\\)''|(\\'')(?:(?:[^\\\n]|\\[^''\n])+\\?|\\)\\''|(`)(?:(?:[^`\\\n]|\\[^\n])+\\?|\\)`|(\\`)(?:(?:[^\\\n]|\\[^`\n])+\\?|\\)\\`|(?!["''`]?[*_`]*(?:[ \n]|$))["''`]?(?:[^ \n,;"''`<>]|[,;](?![ \n]|$)(?!(?:cccd|cmnd|cmt|sđt|sdt|đt|dt|stk|tk|e-?mail|mail|mã|ma)(?:[ \n:=]|$)))+)','\1\2\3\4\5\6\7\8[đã che]\3\4\5\6\7\8','gi');
    -- Nhãn tiếng Việt: đúng _VI_LABEL + (_SEP | _VI_IS) của Python, ở đúng chỗ của Python (sau pass / mk): "mật khẩu wifi: X", "mật khẩu
    -- phòng 302: X", "mã khoá cửa là X"; từ giữa chỉ danh sách đóng _VI_QUALIFIER (\d ⇒ [[:digit:]]; test TC6b đối chiếu), tối đa ba từ. Chặt hơn Python một
    -- chỗ: "là :" / "là =" (Python che dấu ":" và để lộ giá trị) thì che giá trị, giữ dấu.
    v:=regexp_replace(v,'(^|[^[:alnum:]_])((?:mật[ _-]?khẩu|mat[ _-]?khau|mã[ _-]?kho[áa]|mã[ _-]?khóa|ma[ _-]?khoa)(?: (?:wifi|wi-fi|admin|root|db|database|server|vps|router|modem|camera|mail|email|gmail|zalo|crm|mạng|cửa|phòng|toà|tòa|tầng|tk|[[:digit:]]{1,4}[A-Za-z]{0,4})){0,3}(?: ?[\\"''`*_]{0,3} ?[:=][*_`]{0,2} ?(?:\n ?){0,2}| +(?:là|la) +(?:[:=][*_`]{0,2} ?)?))(?![\\*_`"'':= \n]{0,9}\[(?:khoá |khoá riêng |JWT |chuỗi lạ )?đã che\])(?:(")(?:(?:[^"\\\n]|\\[^\n])+\\?|\\)"|(\\")(?:(?:[^\\\n]|\\[^"\n])+\\?|\\)\\"|('')(?:(?:[^''\\\n]|\\[^\n])+\\?|\\)''|(\\'')(?:(?:[^\\\n]|\\[^''\n])+\\?|\\)\\''|(`)(?:(?:[^`\\\n]|\\[^\n])+\\?|\\)`|(\\`)(?:(?:[^\\\n]|\\[^`\n])+\\?|\\)\\`|(?!["''`]?[*_`]*(?:[ \n]|$))["''`]?(?:[^ \n,;"''`<>]|[,;](?![ \n]|$)(?!(?:cccd|cmnd|cmt|sđt|sdt|đt|dt|stk|tk|e-?mail|mail|mã|ma)(?:[ \n:=]|$)))+)','\1\2\3\4\5\6\7\8[đã che]\3\4\5\6\7\8','gi');
    -- PHẦN MỞ RỘNG của SQL (chặt hơn Python), chạy SAU mọi lệnh tương đương Python nên không nuốt nhãn mà Python che: nhãn tiếng Anh có từ giữa
    -- ("password wifi: X", "secret là X"), tối đa hai chữ bất kỳ giữa nhãn và dấu ("mật khẩu mới: X"), "is" sau nhãn tiếng Việt.
    v:=regexp_replace(v,'(^|[^[:alnum:]_])((?:password|passwd|pwd|passphrase|secret|token|api[ _-]?key|access[ _-]?key|private[ _-]?key|client[ _-]?secret|mật[ _-]?khẩu|mat[ _-]?khau|mã[ _-]?kho[áa]|mã[ _-]?khóa|ma[ _-]?khoa)(?:(?: [[:alpha:]]{1,12}){0,2}|(?: (?:wifi|wi-fi|admin|root|db|database|server|vps|router|modem|camera|mail|email|gmail|zalo|crm|mạng|cửa|phòng|toà|tòa|tầng|tk|[[:digit:]]{1,4}[A-Za-z]{0,4})){0,3})(?: ?[\\"''`*_]{0,3} ?[:=][*_`]{0,2} ?(?:\n ?){0,2}| +(?:là|la|is) +))(?![\\*_`"'':= \n]{0,9}\[(?:khoá |khoá riêng |JWT |chuỗi lạ )?đã che\])(?:(")(?:(?:[^"\\\n]|\\[^\n])+\\?|\\)"|(\\")(?:(?:[^\\\n]|\\[^"\n])+\\?|\\)\\"|('')(?:(?:[^''\\\n]|\\[^\n])+\\?|\\)''|(\\'')(?:(?:[^\\\n]|\\[^''\n])+\\?|\\)\\''|(`)(?:(?:[^`\\\n]|\\[^\n])+\\?|\\)`|(\\`)(?:(?:[^\\\n]|\\[^`\n])+\\?|\\)\\`|(?!["''`]?[*_`]*(?:[ \n]|$))(?:[^ \n,;]|[,;](?![ \n]|$)(?!(?:cccd|cmnd|cmt|sđt|sdt|đt|dt|stk|tk|e-?mail|mail|mã|ma)(?:[ \n:=]|$)))+)','\1\2\3\4\5\6\7\8[đã che]\3\4\5\6\7\8','gi');
    -- Lưới cuối (chặt hơn bản Python): chuỗi liền ≥ 32 ký tự lẫn hoa-thường hoặc lẫn chữ-số.
    FOR m IN SELECT regexp_matches(v,'(?:^|[^A-Za-z0-9+/_=-])([A-Za-z0-9+/_=-]{32,})','g') LOOP
      IF (m[1] ~ '[A-Z]' AND m[1] ~ '[a-z]') OR (m[1] ~ '[A-Za-z]' AND m[1] ~ '[0-9]') THEN
        v:=replace(v,m[1],'[chuỗi lạ đã che]');
      END IF;
    END LOOP;
    -- Gộp mọi khoảng trắng còn lại (kể cả "\n" giữ trong lúc che) thành một dấu cách.
    v:=btrim(regexp_replace(v,'[ \n]+',' ','g'));
    IF v=v_prev THEN RETURN v; END IF;
  END LOOP;
  RETURN NULL;
END $fn$;

-- 2. Cụm của quy tắc hạng mục: làm sạch, bỏ ngoặc kép bao ngoài và dấu câu cuối, chữ thường; 2–60 ký tự, 2–8 chữ theo public.ie_quick_text_v1
--    (đúng cách gợi ý dùng chung đếm chữ của một từ khoá: cụm 1 chữ không bao giờ được gợi ý dùng); không dấu phẩy / xuống dòng (web tách
--    từ khoá theo đó), không ngoặc, không chuỗi đã che. Sai ⇒ NULL.
CREATE OR REPLACE FUNCTION app_private.hermes_rule_phrase_v1(p_text text)
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE v text; v_words integer;
BEGIN
  v:=app_private.hermes_rule_text_clean_v1(p_text);
  IF v IS NULL THEN RETURN NULL; END IF;
  v:=lower(btrim(regexp_replace(v,'^["“”«»''‘’]+|["“”«»''‘’.!?…]+$','','g')));
  IF char_length(v) NOT BETWEEN 2 AND 60 OR v !~ '[[:alpha:]]' OR v ~ '[][,;{}<>|\\"“”«»]' THEN RETURN NULL; END IF;
  v_words:=cardinality(array_remove(string_to_array(btrim(public.ie_quick_text_v1(v,false)),' '),''));
  IF v_words NOT BETWEEN 2 AND 8 THEN RETURN NULL; END IF;
  RETURN v;
END $fn$;

-- 3. Hạng mục đích dùng được: phiếu chi = tập của bot (hermes_expense_category_ok_v1), phiếu thu = tập Đợt 4 (hermes_statement_income_category_ok_v1).
CREATE OR REPLACE FUNCTION app_private.hermes_rule_category_ok_v1(p_org uuid,p_type uuid,p_direction text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $fn$
  SELECT COALESCE(CASE p_direction
    WHEN 'expense' THEN app_private.hermes_expense_category_ok_v1(p_org,p_type)
    WHEN 'income' THEN app_private.hermes_statement_income_category_ok_v1(p_org,p_type) END,false)
$fn$;

-- 4. Người đang đăng nhập sửa được từ khoá hạng mục như trên web: policy RESTRICTIVE ie_type_rule_editor_ok_v1 (chủ công ty / quản trị hệ thống)
--    + quyền categories.edit (policy cập nhật của web). Chỉ trả lời về chính auth.uid().
CREATE OR REPLACE FUNCTION app_private.hermes_rule_category_editor_v1(p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $fn$
  SELECT auth.uid() IS NOT NULL AND p_org IS NOT NULL AND COALESCE(public.ie_type_rule_editor_ok_v1(p_org),false)
    AND COALESCE((SELECT bool_or(a.allowed) FROM app_private.authorize_tenant_action_v3(auth.uid(),p_org,'categories.edit',NULL,NULL) a),false)
$fn$;

-- 5. Giải tên hạng mục đích (hạng mục chưa lưu trữ của công ty; theo loại phiếu nếu đã nêu): trùng hẳn tên ⇒ tên chứa chuỗi đã nêu ⇒ mọi từ
--    đã nêu có trong tên + nhóm. Kết quả: resolved {typeId,name,direction}; unresolved (khuôn hermes_write_name_resolve_v1, chỉ tên hạng mục
--    DÙNG ĐƯỢC, ≤ 8); not_allowed (chỉ trúng hạng mục luồng hệ thống / ẩn / hạn chế); direction (trúng cả thu lẫn chi ⇒ hỏi loại phiếu).
CREATE OR REPLACE FUNCTION app_private.hermes_rule_category_resolve_v1(p_org uuid,p_direction text,p_name text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE v_wanted text:=public.hermes_name_fold_v1(app_private.hermes_rule_text_clean_v1(p_name)); v_rows jsonb; v_hits jsonb; v_usable jsonb;
  v_dirs text[]; v_words text[];
BEGIN
  IF p_org IS NULL OR (p_direction IS NOT NULL AND p_direction NOT IN ('expense','income')) THEN
    RAISE EXCEPTION 'hermes_action_invalid' USING ERRCODE='22023'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'name',left(t.name,120),'dir',lower(t.type),'fold',public.hermes_name_fold_v1(t.name),
      'all',' '||public.hermes_name_fold_v1(t.name||' '||COALESCE(t.category,''))||' ',
      'ok',app_private.hermes_rule_category_ok_v1(p_org,t.id,lower(t.type))) ORDER BY t.sort_order NULLS LAST,t.name,t.id),'[]'::jsonb) INTO v_rows
    FROM public.income_expense_types t WHERE t.organization_id=p_org AND t.archived_at IS NULL AND lower(t.type) IN ('expense','income')
      AND (p_direction IS NULL OR lower(t.type)=p_direction);
  SELECT COALESCE(jsonb_agg(r),'[]'::jsonb) INTO v_usable FROM jsonb_array_elements(v_rows) r WHERE (r->>'ok')::boolean;
  IF COALESCE(v_wanted,'')='' THEN
    RETURN jsonb_build_object('status','unresolved','field','category','wanted','','why','unspecified',
      'candidates',(SELECT COALESCE(jsonb_agg(jsonb_build_object('name',x->>'name')),'[]'::jsonb) FROM (SELECT x FROM jsonb_array_elements(v_usable) x LIMIT 8) s),
      'more',jsonb_array_length(v_usable)>8);
  END IF;
  SELECT jsonb_agg(r) INTO v_hits FROM jsonb_array_elements(v_rows) r WHERE r->>'fold'=v_wanted;
  IF v_hits IS NULL AND char_length(v_wanted)>=2 THEN
    SELECT jsonb_agg(r) INTO v_hits FROM jsonb_array_elements(v_rows) r WHERE strpos(r->>'fold',v_wanted)>0;
  END IF;
  IF v_hits IS NULL THEN
    v_words:=array_remove(string_to_array(v_wanted,' '),'');
    IF cardinality(v_words)>0 THEN
      SELECT jsonb_agg(r) INTO v_hits FROM jsonb_array_elements(v_rows) r
        WHERE NOT EXISTS(SELECT 1 FROM unnest(v_words) w WHERE strpos(r->>'all',' '||w||' ')=0);
    END IF;
  END IF;
  IF v_hits IS NULL THEN
    RETURN jsonb_build_object('status','unresolved','field','category','wanted',left(btrim(p_name),200),'why','not_visible',
      'candidates',(SELECT COALESCE(jsonb_agg(jsonb_build_object('name',x->>'name')),'[]'::jsonb) FROM (SELECT x FROM jsonb_array_elements(v_usable) x LIMIT 8) s),
      'more',jsonb_array_length(v_usable)>8);
  END IF;
  SELECT array_agg(DISTINCT h->>'dir') INTO v_dirs FROM jsonb_array_elements(v_hits) h;
  IF cardinality(v_dirs)>1 THEN RETURN jsonb_build_object('status','direction'); END IF;
  SELECT jsonb_agg(h) INTO v_usable FROM jsonb_array_elements(v_hits) h WHERE (h->>'ok')::boolean;
  IF v_usable IS NULL THEN RETURN jsonb_build_object('status','not_allowed'); END IF;
  IF jsonb_array_length(v_usable)=1 THEN
    RETURN jsonb_build_object('status','resolved','typeId',v_usable->0->>'id','name',v_usable->0->>'name','direction',v_dirs[1]);
  END IF;
  RETURN jsonb_build_object('status','unresolved','field','category','wanted',left(btrim(p_name),200),'why','ambiguous',
    'candidates',(SELECT COALESCE(jsonb_agg(jsonb_build_object('name',x->>'name')),'[]'::jsonb) FROM (SELECT x FROM jsonb_array_elements(v_usable) x LIMIT 8) s),
    'more',jsonb_array_length(v_usable)>8);
END $fn$;

-- 6. Va chạm của một quy tắc hạng mục: cụm đã có ở hạng mục đích (present), đúng cụm này ở hạng mục khác cùng loại phiếu (conflicts — duyệt bị
--    từ chối), cụm chứa nhau trọn chữ (overlaps — chỉ cảnh báo), gợi ý hiện tại (before) và sau khi thêm (after). after = mô phỏng: thêm cụm
--    trong một khối con rồi RAISE để lùi khối đó (biến plpgsql giữ giá trị); dòng hạng mục đang bị khoá ⇒ after NULL, simulated false (không
--    chờ; cảnh báo nói đúng nguyên nhân).
CREATE OR REPLACE FUNCTION app_private.hermes_rule_category_check_v1(p_org uuid,p_direction text,p_type uuid,p_phrase text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE v_key text:=public.hermes_name_fold_v1(p_phrase); v_pb text:=public.ie_quick_text_v1(p_phrase,true); v_name text; v_present boolean;
  v_count integer; v_conflicts jsonb; v_overlaps jsonb; v_before jsonb; v_after jsonb; v_items jsonb:=jsonb_build_array(jsonb_build_object('text',p_phrase));
  v_simulated boolean:=true;
BEGIN
  SELECT left(t.name,120),EXISTS(SELECT 1 FROM unnest(COALESCE(t.keywords,'{}'::text[])) k WHERE public.hermes_name_fold_v1(k)=v_key),
      COALESCE(cardinality(t.keywords),0) INTO v_name,v_present,v_count
    FROM public.income_expense_types t WHERE t.id=p_type AND t.organization_id=p_org;
  SELECT jsonb_agg(x.name ORDER BY x.name) INTO v_conflicts FROM (SELECT DISTINCT left(t.name,120) name FROM public.income_expense_types t
    WHERE t.organization_id=p_org AND lower(t.type)=p_direction AND t.id<>p_type AND t.archived_at IS NULL
      AND EXISTS(SELECT 1 FROM unnest(COALESCE(t.keywords,'{}'::text[])) k WHERE public.hermes_name_fold_v1(k)=v_key)) x;
  SELECT jsonb_agg(x.name ORDER BY x.name) INTO v_overlaps FROM (SELECT DISTINCT left(t.name,120) name FROM public.income_expense_types t
    WHERE t.organization_id=p_org AND lower(t.type)=p_direction AND t.id<>p_type AND t.archived_at IS NULL
      AND EXISTS(SELECT 1 FROM unnest(COALESCE(t.keywords,'{}'::text[])) k WHERE public.hermes_name_fold_v1(k)<>v_key AND btrim(public.ie_quick_text_v1(k,true))<>''
        AND (strpos(public.ie_quick_text_v1(k,true),v_pb)>0 OR strpos(v_pb,public.ie_quick_text_v1(k,true))>0)) LIMIT 3) x;
  v_before:=public.ie_category_suggest_v1(p_org,v_items,p_direction,false)->0;
  BEGIN
    PERFORM 1 FROM public.income_expense_types WHERE id=p_type AND organization_id=p_org FOR UPDATE NOWAIT;
    IF NOT COALESCE(v_present,true) THEN
      UPDATE public.income_expense_types SET keywords=COALESCE(keywords,'{}'::text[])||p_phrase WHERE id=p_type AND organization_id=p_org;
    END IF;
    v_after:=public.ie_category_suggest_v1(p_org,v_items,p_direction,false)->0;
    RAISE EXCEPTION 'hermes_rule_simulation' USING ERRCODE='HR001';
  EXCEPTION WHEN SQLSTATE 'HR001' THEN NULL;
    WHEN lock_not_available THEN v_after:=NULL; v_simulated:=false;
  END;
  RETURN jsonb_build_object('typeName',v_name,'present',COALESCE(v_present,false),'keywordCount',COALESCE(v_count,0),'simulated',v_simulated,
    'conflicts',COALESCE(v_conflicts,'[]'::jsonb),'overlaps',COALESCE(v_overlaps,'[]'::jsonb),
    'before',CASE WHEN jsonb_typeof(v_before)='object' THEN jsonb_build_object('typeId',v_before->>'typeId','reason',v_before->>'reason',
      'typeName',(SELECT left(t.name,120) FROM public.income_expense_types t WHERE t.id::text=v_before->>'typeId')) END,
    'after',CASE WHEN jsonb_typeof(v_after)='object' THEN jsonb_build_object('typeId',v_after->>'typeId','reason',v_after->>'reason',
      'typeName',(SELECT left(t.name,120) FROM public.income_expense_types t WHERE t.id::text=v_after->>'typeId')) END,
    'afterOk',COALESCE(v_after->>'typeId'=p_type::text AND v_after->>'reason'='rule',false));
END $fn$;

-- 7. Câu cảnh báo (≤ 300 ký tự mỗi câu) cho một quy tắc hạng mục, từ kết quả (6).
CREATE OR REPLACE FUNCTION app_private.hermes_rule_category_warnings_v1(p_check jsonb,p_phrase text,p_prefix text)
RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
  SELECT COALESCE(jsonb_agg(to_jsonb(left(w,300)) ORDER BY o),'[]'::jsonb) FROM (
    SELECT 1 o,COALESCE(p_prefix,'')||'Hạng mục «'||left(p_check->>'typeName',60)||'» đã có sẵn cụm «'||left(p_phrase,60)||'»; duyệt không thêm từ khoá nào.' w
      WHERE (p_check->>'present')::boolean
    UNION ALL
    SELECT 2,COALESCE(p_prefix,'')||'Sau khi duyệt, nội dung có cụm «'||left(p_phrase,60)||'» tự gợi ý «'||left(p_check->>'typeName',60)
      ||'» cho mọi người trong công ty.'||CASE WHEN p_check#>>'{before,typeName}' IS NOT NULL AND p_check#>>'{before,typeId}'<>p_check#>>'{after,typeId}'
        THEN ' Hiện đang gợi ý «'||left(p_check#>>'{before,typeName}',60)||'».' ELSE '' END
      WHERE NOT (p_check->>'present')::boolean AND (p_check->>'afterOk')::boolean
    UNION ALL
    SELECT 3,COALESCE(p_prefix,'')||'Sau khi duyệt, cụm «'||left(p_phrase,60)||'» vẫn chưa tự gợi ý «'||left(p_check->>'typeName',60)
      ||'» vì luật có sẵn hoặc hạng mục khác cùng khớp'||CASE WHEN p_check#>>'{after,typeName}' IS NOT NULL
        THEN ' (đang ra «'||left(p_check#>>'{after,typeName}',60)||'»)' ELSE '' END||'.'
      WHERE NOT (p_check->>'present')::boolean AND NOT (p_check->>'afterOk')::boolean AND COALESCE((p_check->>'simulated')::boolean,true)
    UNION ALL
    -- Dòng hạng mục đang bị người khác khoá (NOWAIT): chưa mô phỏng được, không đoán nguyên nhân.
    SELECT 3,COALESCE(p_prefix,'')||'Chưa mô phỏng được gợi ý sau khi duyệt cho cụm «'||left(p_phrase,60)||'» vì hạng mục «'
      ||left(p_check->>'typeName',60)||'» đang được sửa; xem lại sau.'
      WHERE NOT (p_check->>'present')::boolean AND NOT COALESCE((p_check->>'simulated')::boolean,true)
    UNION ALL
    SELECT 4,COALESCE(p_prefix,'')||'Cụm gần với từ khoá của «'||left((SELECT string_agg(left(x,60),'», «') FROM jsonb_array_elements_text(p_check->'overlaps') x),200)||'».'
      WHERE jsonb_array_length(COALESCE(p_check->'overlaps','[]'::jsonb))>0) s
$fn$;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- 8. Kho đề xuất: hai loại mới; nguồn của loại mới đúng khuôn (quy tắc chữ đã làm sạch); chỉ mục cho giới hạn tần suất. Bước nạp của host
--    (hermes_store_learning_ingest_v1) không đổi: vẫn chỉ nhận ba loại cũ.
DO $kind$
BEGIN
  IF pg_get_constraintdef((SELECT c.oid FROM pg_constraint c WHERE c.conrelid='app_private.hermes_learning_proposals'::regclass
      AND c.conname='hermes_learning_proposals_kind_check')) NOT LIKE '%text_rule%' THEN
    ALTER TABLE app_private.hermes_learning_proposals DROP CONSTRAINT hermes_learning_proposals_kind_check;
    ALTER TABLE app_private.hermes_learning_proposals ADD CONSTRAINT hermes_learning_proposals_kind_check
      CHECK (kind IN ('skill_crm_write','memory_crm_write','audit_warning','category_rule','text_rule'));
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='app_private.hermes_learning_proposals'::regclass
      AND conname='hermes_learning_proposals_rule_source_check') THEN
    ALTER TABLE app_private.hermes_learning_proposals ADD CONSTRAINT hermes_learning_proposals_rule_source_check CHECK (
      kind NOT IN ('category_rule','text_rule') OR (profile='chat' AND source->>'type'='chat_proposal' AND (
        (kind='category_rule' AND source->>'rule'='category' AND source->>'direction' IN ('expense','income')
          AND jsonb_typeof(source->'phrase')='string' AND jsonb_typeof(source->'typeId')='string')
        OR (kind='text_rule' AND source->>'rule'='text' AND jsonb_typeof(source->'text')='string'
          AND char_length(source->>'text') BETWEEN 1 AND 300
          AND app_private.hermes_rule_text_clean_v1(source->>'text') IS NOT DISTINCT FROM source->>'text'))));
  END IF;
END $kind$;
CREATE INDEX IF NOT EXISTS hermes_learning_proposals_rule_rate ON app_private.hermes_learning_proposals(organization_id,user_id,ingested_at)
  WHERE kind IN ('category_rule','text_rule');

-- 9. Kho quy tắc chữ của công ty. Chỉ chèn ở trạng thái đang áp dụng, từ đề xuất ĐÃ DUYỆT cùng công ty (approval: quy tắc chữ; manual: bài
--    học kiểu cũ); một lần duy nhất active → stopped; không xoá; trần 20 quy tắc / 3000 ký tự dưới khoá công ty.
CREATE TABLE IF NOT EXISTS app_private.hermes_company_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  seq bigint NOT NULL CHECK (seq BETWEEN 1 AND 9007199254740990),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 300 AND body ~ '[[:alpha:]]'
    AND app_private.hermes_rule_text_clean_v1(body) IS NOT DISTINCT FROM body),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','stopped')),
  origin text NOT NULL CHECK (origin IN ('approval','manual')),
  proposal_id uuid NOT NULL REFERENCES app_private.hermes_learning_proposals(id),
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_via text NOT NULL CHECK (created_via IN ('crm_ui','hermes_connector')),
  create_request_id uuid NOT NULL,
  stopped_by uuid REFERENCES auth.users(id),
  stopped_at timestamptz,
  stopped_via text CHECK (stopped_via IS NULL OR stopped_via='crm_ui'),
  stop_request_id uuid,
  stop_note text CHECK (stop_note IS NULL OR (char_length(stop_note) BETWEEN 1 AND 500 AND stop_note ~ '[^[:space:]]'
    AND stop_note !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]')),
  UNIQUE (organization_id,seq),
  CHECK ((status='active')=(stopped_by IS NULL AND stopped_at IS NULL AND stopped_via IS NULL AND stop_request_id IS NULL)),
  CHECK (status='stopped' OR stop_note IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS hermes_company_rules_approval ON app_private.hermes_company_rules(proposal_id) WHERE origin='approval';
CREATE UNIQUE INDEX IF NOT EXISTS hermes_company_rules_active_proposal ON app_private.hermes_company_rules(organization_id,proposal_id) WHERE status='active';
CREATE UNIQUE INDEX IF NOT EXISTS hermes_company_rules_active_body ON app_private.hermes_company_rules(organization_id,public.hermes_name_fold_v1(body))
  WHERE status='active';
CREATE UNIQUE INDEX IF NOT EXISTS hermes_company_rules_manual_request ON app_private.hermes_company_rules(created_by,create_request_id) WHERE origin='manual';
CREATE UNIQUE INDEX IF NOT EXISTS hermes_company_rules_stop_request ON app_private.hermes_company_rules(stopped_by,stop_request_id)
  WHERE stop_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS hermes_company_rules_live ON app_private.hermes_company_rules(organization_id,seq) WHERE status='active';
ALTER TABLE app_private.hermes_company_rules OWNER TO postgres;
ALTER TABLE app_private.hermes_company_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.hermes_company_rules FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor,hermes_learning_ingest;

-- Còn chỗ cho thêm p_add_count quy tắc / p_add_chars ký tự đang áp dụng (trần 20 / 3000).
CREATE OR REPLACE FUNCTION app_private.hermes_company_rules_room_v1(p_org uuid,p_add_count integer,p_add_chars integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,app_private AS $fn$
  SELECT count(*)+COALESCE(p_add_count,0)<=20 AND COALESCE(sum(char_length(r.body)),0)+COALESCE(p_add_chars,0)<=3000
    FROM app_private.hermes_company_rules r WHERE r.organization_id=p_org AND r.status='active'
$fn$;

CREATE OR REPLACE FUNCTION app_private.hermes_company_rules_guard_v1()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE v_kind text; v_status text; v_org uuid;
BEGIN
  IF TG_OP='INSERT' THEN
    -- Cùng khoá với đề xuất / quyết định của công ty: trần đếm trên ảnh chụp sau khoá.
    PERFORM pg_advisory_xact_lock(hashtextextended('hermes-learning:'||NEW.organization_id::text,0));
    SELECT p.kind,p.status,p.organization_id INTO v_kind,v_status,v_org FROM app_private.hermes_learning_proposals p WHERE p.id=NEW.proposal_id;
    IF NEW.status<>'active' OR v_org IS DISTINCT FROM NEW.organization_id OR v_status IS DISTINCT FROM 'approved'
      OR (NEW.origin='approval' AND v_kind IS DISTINCT FROM 'text_rule')
      OR (NEW.origin='manual' AND v_kind NOT IN ('skill_crm_write','memory_crm_write','audit_warning')) THEN
      RAISE EXCEPTION 'hermes_company_rule_source_invalid' USING ERRCODE='22023'; END IF;
    IF NOT app_private.hermes_company_rules_room_v1(NEW.organization_id,1,char_length(NEW.body)) THEN
      RAISE EXCEPTION 'hermes_company_rules_full' USING ERRCODE='22023'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP<>'UPDATE' OR OLD.status<>'active' OR NEW.status<>'stopped'
    OR (NEW.id,NEW.organization_id,NEW.seq,NEW.body,NEW.origin,NEW.proposal_id,NEW.created_by,NEW.created_at,NEW.created_via,NEW.create_request_id)
      IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.seq,OLD.body,OLD.origin,OLD.proposal_id,OLD.created_by,OLD.created_at,OLD.created_via,OLD.create_request_id)
    THEN RAISE EXCEPTION 'hermes_company_rules_immutable' USING ERRCODE='55000'; END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS hermes_company_rules_guard ON app_private.hermes_company_rules;
CREATE TRIGGER hermes_company_rules_guard BEFORE INSERT OR UPDATE OR DELETE ON app_private.hermes_company_rules
  FOR EACH ROW EXECUTE FUNCTION app_private.hermes_company_rules_guard_v1();

CREATE OR REPLACE FUNCTION app_private.hermes_company_rule_json_v1(r app_private.hermes_company_rules)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $fn$
  SELECT jsonb_build_object('id',r.id,'number',r.seq,'text',r.body,'status',r.status,'origin',r.origin,'proposalId',r.proposal_id,
    'proposalNumber',(SELECT p.seq FROM app_private.hermes_learning_proposals p WHERE p.id=r.proposal_id),
    'createdBy',r.created_by,'createdByName',(SELECT left(p.full_name,120) FROM public.profiles p WHERE p.id=r.created_by),
    'createdAt',to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'via',r.created_via,
    'stoppedBy',r.stopped_by,'stoppedByName',(SELECT left(p.full_name,120) FROM public.profiles p WHERE p.id=r.stopped_by),
    'stoppedAt',to_char(r.stopped_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'stopNote',r.stop_note)
$fn$;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- 10. Kiểm trước khi DUYỆT một lô có quy tắc công ty (xem trước + trước biên nhận của learning.decide): người duyệt quy tắc hạng mục, hạng mục
--     đích còn dùng được, không va chạm, còn chỗ từ khoá; quy tắc chữ còn chỗ trong trần. NULL = qua; không thì kết quả rejected của bước.
CREATE OR REPLACE FUNCTION app_private.hermes_learning_rules_precheck_v1(p_org uuid,p_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE v_numbers text; v_unusable text; v_conflict text; v_full text; v_count integer; v_chars integer;
BEGIN
  SELECT string_agg('#'||p.seq,', ' ORDER BY p.seq) INTO v_numbers FROM app_private.hermes_learning_proposals p
    WHERE p.organization_id=p_org AND p.id=ANY(p_ids) AND p.kind='category_rule';
  IF v_numbers IS NOT NULL AND NOT app_private.hermes_rule_category_editor_v1(p_org) THEN
    RETURN jsonb_build_object('kind','rejected','reason','learning_rule_approver_required','facts',jsonb_build_object('numbers',v_numbers));
  END IF;
  SELECT string_agg('#'||p.seq,', ' ORDER BY p.seq) FILTER (WHERE NOT app_private.hermes_rule_category_ok_v1(p_org,(p.source->>'typeId')::uuid,p.source->>'direction')),
      string_agg('#'||p.seq,', ' ORDER BY p.seq) FILTER (WHERE EXISTS(SELECT 1 FROM public.income_expense_types t
        WHERE t.organization_id=p_org AND lower(t.type)=p.source->>'direction' AND t.id::text<>p.source->>'typeId' AND t.archived_at IS NULL
          AND EXISTS(SELECT 1 FROM unnest(COALESCE(t.keywords,'{}'::text[])) k WHERE public.hermes_name_fold_v1(k)=public.hermes_name_fold_v1(p.source->>'phrase')))),
      string_agg('#'||p.seq,', ' ORDER BY p.seq) FILTER (WHERE EXISTS(SELECT 1 FROM public.income_expense_types t
        WHERE t.id::text=p.source->>'typeId' AND t.organization_id=p_org AND COALESCE(cardinality(t.keywords),0)>=60
          AND NOT EXISTS(SELECT 1 FROM unnest(t.keywords) k WHERE public.hermes_name_fold_v1(k)=public.hermes_name_fold_v1(p.source->>'phrase'))))
    INTO v_unusable,v_conflict,v_full
    FROM app_private.hermes_learning_proposals p WHERE p.organization_id=p_org AND p.id=ANY(p_ids) AND p.kind='category_rule';
  IF v_unusable IS NOT NULL THEN
    RETURN jsonb_build_object('kind','rejected','reason','learning_rule_category_unusable','facts',jsonb_build_object('numbers',v_unusable)); END IF;
  IF v_conflict IS NOT NULL THEN
    RETURN jsonb_build_object('kind','rejected','reason','learning_rule_conflict','facts',jsonb_build_object('numbers',v_conflict)); END IF;
  IF v_full IS NOT NULL THEN
    RETURN jsonb_build_object('kind','rejected','reason','learning_rule_keywords_full','facts',jsonb_build_object('numbers',v_full)); END IF;
  -- Quy tắc chữ trùng một quy tắc đang áp dụng không chiếm thêm chỗ (lõi bỏ qua, quy tắc đã có hiệu lực).
  SELECT count(*),COALESCE(sum(char_length(p.source->>'text')),0) INTO v_count,v_chars FROM app_private.hermes_learning_proposals p
    WHERE p.organization_id=p_org AND p.id=ANY(p_ids) AND p.kind='text_rule' AND NOT EXISTS(SELECT 1 FROM app_private.hermes_company_rules r
      WHERE r.organization_id=p_org AND r.status='active' AND public.hermes_name_fold_v1(r.body)=public.hermes_name_fold_v1(p.source->>'text'));
  IF v_count>0 AND NOT app_private.hermes_company_rules_room_v1(p_org,v_count,v_chars) THEN
    RETURN jsonb_build_object('kind','rejected','reason','learning_rule_capacity');
  END IF;
  RETURN NULL;
END $fn$;

-- 11. learning.propose (bước con của bước trang, gọi TRƯỚC cổng users.edit): guard chung với learning.propose → trợ lý ACTIVE của chính người
--     dùng → khoá công ty → phát lại → tham số → giải hạng mục / làm sạch → trùng → tần suất → LUÔN xem trước; lượt apply tính lại mọi thứ,
--     so bản đã giải + basis rồi chèn ĐÚNG một đề xuất 'pending'.
CREATE OR REPLACE FUNCTION app_private.hermes_learning_propose_step_v1(p_binding jsonb,p_phase text,p_request_id uuid,p_params jsonb,
  p_resolved jsonb,p_expected_basis text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE ctx jsonb; v_org uuid; v_user uuid; v_assistant uuid; v_rule text; v_phrase text; v_direction text; v_text text; v_res jsonb;
  v_type uuid; v_type_name text; v_check jsonb; v_key text; v_dedupe text; v_prior app_private.hermes_learning_proposals; v_state text;
  v_basis text; v_resolved jsonb; v_input jsonb; v_begin jsonb; v_outcome jsonb; v_constraint text; v_warnings jsonb:='[]'::jsonb;
  v_seq bigint; v_title text; v_content text; v_source jsonb; v_dir_label text; v_preview jsonb; v_active bigint;
  v_now timestamptz:=clock_timestamp();
BEGIN
  IF p_phase IS NULL OR p_phase NOT IN ('preview','auto','apply') OR p_request_id IS NULL OR p_params IS NULL OR jsonb_typeof(p_params)<>'object'
    OR (p_phase='apply' AND (p_resolved IS NULL OR jsonb_typeof(p_resolved)<>'object' OR p_expected_basis IS NULL))
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_params) k WHERE k NOT IN ('rule','phrase','direction','category','text'))
    OR EXISTS(SELECT 1 FROM jsonb_each(p_params) e WHERE jsonb_typeof(e.value) NOT IN ('string','null'))
    OR (p_params->>'direction' IS NOT NULL AND p_params->>'direction' NOT IN ('expense','income')) THEN
    RAISE EXCEPTION 'hermes_action_invalid' USING ERRCODE='22023'; END IF;
  ctx:=app_private.hermes_action_guard_v1(p_binding,'learning.propose');
  -- userId của guard = c.user_id mà hermes_action_binding_v1 (20261021133823) đã buộc bằng auth.uid() (khác ⇒ 42501) ⇒ không so lại.
  v_org:=(ctx->>'organizationId')::uuid; v_user:=(ctx->>'userId')::uuid;
  SELECT a.id INTO v_assistant FROM app_private.hermes_assistants a WHERE a.organization_id=v_org AND a.user_id=v_user AND a.state='ACTIVE';
  IF v_assistant IS NULL THEN RAISE EXCEPTION 'hermes_action_denied' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hermes-learning:'||v_org::text,0));
  -- Biên nhận chỉ giữ bản ĐÃ làm sạch (lượt apply chỉ mở biên nhận khi p_resolved = bản tính lại): chữ thô người dùng gõ (có thể lẫn
  -- mật khẩu / token) không vào kho nào.
  v_input:=jsonb_build_object('resolved',p_resolved);
  IF p_phase='apply' AND EXISTS(SELECT 1 FROM app_private.hermes_action_receipts WHERE organization_id=v_org AND user_id=v_user AND request_id=p_request_id) THEN
    v_begin:=app_private.hermes_action_receipt_begin_v1(p_binding,'learning.propose',p_request_id,v_input);
    IF v_begin->>'state'='replay' THEN RETURN v_begin->'result'; END IF;
    IF v_begin->>'state'='conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
    RAISE EXCEPTION 'hermes_action_outcome_unknown' USING ERRCODE='PT409';
  END IF;

  v_rule:=p_params->>'rule';
  IF v_rule IS NULL OR v_rule NOT IN ('category','text')
    OR (v_rule='text' AND (p_params->>'text' IS NULL OR p_params->>'phrase' IS NOT NULL OR p_params->>'direction' IS NOT NULL OR p_params->>'category' IS NOT NULL))
    OR (v_rule='category' AND (p_params->>'phrase' IS NULL OR p_params->>'text' IS NOT NULL)) THEN
    RETURN CASE WHEN p_phase='apply' THEN jsonb_build_object('kind','rejected','reason','state_changed')
      ELSE jsonb_build_object('kind','needs_input','reason','learning_rule_incomplete') END;
  END IF;
  IF v_rule='text' THEN
    v_text:=app_private.hermes_rule_text_clean_v1(p_params->>'text');
    -- NULL = làm sạch không hội tụ trong trần vòng: từ chối ngay lượt xem trước, không để CHECK "đã làm sạch" của bảng ném lỗi sau khi người
    -- dùng đã xác nhận. Bản xem trước hiện đúng v_text, là chuỗi sẽ lưu.
    IF v_text IS NULL THEN
      RETURN CASE WHEN p_phase='apply' THEN jsonb_build_object('kind','rejected','reason','state_changed')
        ELSE jsonb_build_object('kind','needs_input','reason','learning_rule_text_unstable') END;
    END IF;
    IF char_length(v_text) NOT BETWEEN 1 AND 300 OR v_text !~ '[[:alpha:]]' THEN
      RETURN CASE WHEN p_phase='apply' THEN jsonb_build_object('kind','rejected','reason','state_changed')
        ELSE jsonb_build_object('kind','needs_input','reason','learning_rule_text_invalid') END;
    END IF;
    v_key:=public.hermes_name_fold_v1(v_text);
    v_dedupe:=encode(sha256(convert_to('text_rule|'||v_key,'UTF8')),'hex');
    v_resolved:=jsonb_build_object('rule','text','text',v_text,'dedupeKey',v_dedupe);
  ELSE
    -- Tên / ứng viên hạng mục chỉ tới người xem được hạng mục trên web (policy income_expense_types_select_rbac:
    -- public.can_access_org_entity('categories','view'), luật bộ giải dòng thu hồi Đợt 4 chịu qua RLS). Bước này chạy dưới chủ hàm DEFINER
    -- (bỏ qua RLS) nên kiểm tường minh, TRƯỚC mọi phép đọc tên; quy tắc chữ không cần quyền này.
    IF NOT COALESCE(public.can_access_org_entity('categories','view'),false) THEN
      RETURN CASE WHEN p_phase='apply' THEN jsonb_build_object('kind','rejected','reason','state_changed')
        ELSE jsonb_build_object('kind','needs_input','reason','learning_rule_category_view_required') END;
    END IF;
    v_phrase:=app_private.hermes_rule_phrase_v1(p_params->>'phrase');
    IF v_phrase IS NULL THEN
      RETURN CASE WHEN p_phase='apply' THEN jsonb_build_object('kind','rejected','reason','state_changed')
        ELSE jsonb_build_object('kind','needs_input','reason','learning_rule_phrase_invalid') END;
    END IF;
    v_res:=app_private.hermes_rule_category_resolve_v1(v_org,p_params->>'direction',p_params->>'category');
    IF v_res->>'status' IS DISTINCT FROM 'resolved' THEN
      IF p_phase='apply' THEN RETURN jsonb_build_object('kind','rejected','reason','state_changed'); END IF;
      IF v_res->>'status'='unresolved' THEN RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved')||(v_res-'status'); END IF;
      IF v_res->>'status'='direction' THEN RETURN jsonb_build_object('kind','needs_input','reason','learning_rule_direction_ambiguous'); END IF;
      RETURN jsonb_build_object('kind','needs_input','reason','learning_rule_category_not_allowed');
    END IF;
    v_type:=(v_res->>'typeId')::uuid; v_direction:=v_res->>'direction';
    -- Tên hạng mục làm sạch NGAY lượt xem trước (bản xem trước hiện đúng tên sẽ lưu); không hội tụ ⇒ từ chối bằng learning_rule_text_unstable
    -- trước khi người dùng xác nhận, không để lượt apply hỏng NOT NULL rồi ra crm_refused.
    v_type_name:=left(app_private.hermes_rule_text_clean_v1(v_res->>'name'),60);
    IF v_type_name IS NULL THEN
      RETURN CASE WHEN p_phase='apply' THEN jsonb_build_object('kind','rejected','reason','state_changed')
        ELSE jsonb_build_object('kind','needs_input','reason','learning_rule_text_unstable') END;
    END IF;
    v_key:=public.hermes_name_fold_v1(v_phrase);
    v_dedupe:=encode(sha256(convert_to('category_rule|'||v_direction||'|'||v_key,'UTF8')),'hex');
    v_resolved:=jsonb_build_object('rule','category','phrase',v_phrase,'direction',v_direction,'typeId',v_type,'dedupeKey',v_dedupe);
  END IF;

  -- Trùng: đề xuất cùng khoá (chờ / đã bỏ / đã duyệt — còn hiệu lực hay đã ngừng), hay quy tắc / từ khoá đang có hiệu lực.
  SELECT * INTO v_prior FROM app_private.hermes_learning_proposals p WHERE p.organization_id=v_org AND p.dedupe_key=v_dedupe;
  IF v_prior.id IS NOT NULL THEN
    v_state:=CASE v_prior.status WHEN 'pending' THEN 'pending' WHEN 'rejected' THEN 'rejected'
      ELSE CASE WHEN (v_prior.kind='text_rule' AND EXISTS(SELECT 1 FROM app_private.hermes_company_rules r WHERE r.proposal_id=v_prior.id AND r.status='active'))
          OR (v_prior.kind='category_rule' AND EXISTS(SELECT 1 FROM public.income_expense_types t WHERE t.id::text=v_prior.source->>'typeId'
            AND t.organization_id=v_org AND EXISTS(SELECT 1 FROM unnest(COALESCE(t.keywords,'{}'::text[])) k WHERE public.hermes_name_fold_v1(k)=v_key)))
        THEN 'active' ELSE 'retired' END END;
    RETURN jsonb_build_object('kind','rejected','reason','learning_rule_duplicate','facts',jsonb_build_object('state',v_state,'number','#'||v_prior.seq));
  END IF;
  IF v_rule='text' THEN
    SELECT p.seq INTO v_active FROM app_private.hermes_company_rules r JOIN app_private.hermes_learning_proposals p ON p.id=r.proposal_id
      WHERE r.organization_id=v_org AND r.status='active' AND public.hermes_name_fold_v1(r.body)=v_key;
    IF v_active IS NOT NULL THEN
      RETURN jsonb_build_object('kind','rejected','reason','learning_rule_duplicate','facts',jsonb_build_object('state','active','number','#'||v_active));
    END IF;
  ELSE
    v_check:=app_private.hermes_rule_category_check_v1(v_org,v_direction,v_type,v_phrase);
    IF (v_check->>'present')::boolean THEN
      RETURN jsonb_build_object('kind','rejected','reason','learning_rule_duplicate','facts',jsonb_build_object('state','keyword'));
    END IF;
    IF jsonb_array_length(v_check->'conflicts')>0 THEN RETURN jsonb_build_object('kind','rejected','reason','learning_rule_conflict'); END IF;
  END IF;
  -- Giới hạn tần suất: 10 đề xuất quy tắc một người trong 24 giờ.
  IF (SELECT count(*) FROM app_private.hermes_learning_proposals p WHERE p.organization_id=v_org AND p.user_id=v_user
      AND p.kind IN ('category_rule','text_rule') AND p.ingested_at>v_now-interval '24 hours')>=10 THEN
    RETURN jsonb_build_object('kind','rejected','reason','learning_rule_rate_limited');
  END IF;

  v_basis:=md5(jsonb_build_array('learning.propose',v_resolved)::text);
  IF p_phase<>'apply' THEN
    v_dir_label:=CASE v_direction WHEN 'expense' THEN 'phiếu chi' WHEN 'income' THEN 'phiếu thu' END;
    v_preview:=CASE v_rule WHEN 'category' THEN jsonb_build_object('action','learning.propose','rule','category','phrase',v_phrase,
        'direction',v_dir_label,'category',v_type_name,
        'status','Đề xuất chờ quản trị duyệt; chưa áp dụng cho ai, kể cả người đề xuất.',
        'effect','Nếu được duyệt: nội dung có cụm «'||left(v_phrase,60)||'» tự gợi ý hạng mục «'||left(v_type_name,60)||'» cho '||v_dir_label
          ||' của mọi người trong công ty.')
      ELSE jsonb_build_object('action','learning.propose','rule','text','text',v_text,
        'status','Đề xuất chờ quản trị duyệt; chưa áp dụng cho ai, kể cả người đề xuất.',
        'effect','Nếu được duyệt: trợ lý của mọi người trong công ty nhận quy tắc này làm dữ liệu tham khảo; quy tắc không thắng luật an toàn và không cấp thêm quyền.') END;
    IF v_rule='category' THEN
      v_warnings:=app_private.hermes_rule_category_warnings_v1(v_check,v_phrase,NULL);
    END IF;
    RETURN jsonb_build_object('kind','preview','basis',v_basis,'confirm','required','resolved',v_resolved,'preview',v_preview,'warnings',v_warnings);
  END IF;
  IF p_expected_basis IS DISTINCT FROM v_basis OR p_resolved IS DISTINCT FROM v_resolved THEN
    RETURN jsonb_build_object('kind','rejected','reason','state_changed'); END IF;

  v_begin:=app_private.hermes_action_receipt_begin_v1(p_binding,'learning.propose',p_request_id,v_input);
  IF v_begin->>'state'='replay' THEN RETURN v_begin->'result'; END IF;
  IF v_begin->>'state'='conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
  IF v_begin->>'state' IS DISTINCT FROM 'new' THEN RAISE EXCEPTION 'hermes_action_outcome_unknown' USING ERRCODE='PT409'; END IF;
  BEGIN
    IF v_rule='category' THEN
      v_dir_label:=CASE v_direction WHEN 'expense' THEN 'phiếu chi' ELSE 'phiếu thu' END;
      v_title:=left('Cụm «'||v_phrase||'» → '||v_type_name||' ('||v_dir_label||')',200);
      v_content:='Từ nay, nội dung có cụm «'||v_phrase||'» gợi ý hạng mục «'||v_type_name||'» cho '||v_dir_label||' của mọi người trong công ty.';
      v_source:=jsonb_build_object('type','chat_proposal','rule','category','phrase',v_phrase,'direction',v_direction,'typeId',v_type,'typeName',v_type_name);
    ELSE
      v_title:='Quy tắc chữ: '||CASE WHEN char_length(v_text)>120 THEN left(v_text,119)||'…' ELSE v_text END;
      v_content:=v_text;
      v_source:=jsonb_build_object('type','chat_proposal','rule','text','text',v_text);
    END IF;
    SELECT COALESCE(max(seq),0)+1 INTO v_seq FROM app_private.hermes_learning_proposals WHERE organization_id=v_org;
    INSERT INTO app_private.hermes_learning_proposals(organization_id,user_id,assistant_id,profile,seq,kind,title,content,source,detected_at,dedupe_key)
      VALUES(v_org,v_user,v_assistant,'chat',v_seq,CASE v_rule WHEN 'category' THEN 'category_rule' ELSE 'text_rule' END,v_title,v_content,v_source,v_now,v_dedupe);
    v_outcome:=jsonb_build_object('kind','applied','link','/settings/hermes?tab=bai-hoc','result',jsonb_build_object('number',v_seq,'rule',v_rule,
      'status','pending','note','Đã gửi quản trị duyệt; CHƯA áp dụng cho ai, kể cả người đề xuất.'));
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001','40P01','55P03','PT409') THEN RAISE; END IF;
    GET STACKED DIAGNOSTICS v_constraint=CONSTRAINT_NAME;
    v_outcome:=jsonb_build_object('kind','rejected','reason',app_private.hermes_action_reason_v1(SQLSTATE,SQLERRM,NULLIF(v_constraint,'')));
    RETURN app_private.hermes_action_receipt_finish_v1(p_binding,'learning.propose',p_request_id,v_outcome,SQLSTATE,SQLERRM);
  END;
  RETURN app_private.hermes_action_receipt_finish_v1(p_binding,'learning.propose',p_request_id,v_outcome);
END $fn$;

-- 12. Bước trang (thay thân 20261111015658, giữ chữ ký ⇒ giữ OID mà vỏ public.hermes_learning_action_v1 gắn): learning.propose chuyển ngay
--     sang (11) TRƯỚC cổng users.edit; learning.decide thêm nhãn hai loại mới, câu "Duyệt là áp dụng cho toàn công ty", cảnh báo của quy tắc
--     hạng mục và kiểm (10) ở xem trước + trước biên nhận. learning.digest giữ nguyên.
CREATE OR REPLACE FUNCTION app_private.hermes_learning_action_step_v1(p_binding jsonb,p_action text,p_phase text,p_request_id uuid,
  p_params jsonb,p_resolved jsonb,p_expected_basis text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE ctx jsonb; v_org uuid; v_actor uuid; v_now timestamptz:=clock_timestamp(); v_ids uuid[]; v_seqs bigint[]; v_numbers bigint[];
  v_decision text; v_note text; v_basis text; v_items jsonb; v_total bigint; v_input jsonb; v_write boolean; v_begin jsonb; v_outcome jsonb;
  v_constraint text; v_warnings jsonb:='[]'::jsonb; v_approved text; v_rejected text; v_missing text; v_precheck jsonb; v_rules boolean;
  v_old boolean; v_rule record;
BEGIN
  -- Đợt 5: learning.propose có cổng riêng (guard chung với chính sách của nó; ai đã ghép cũng đề xuất được), không qua cổng users.edit.
  IF p_action='learning.propose' THEN
    RETURN app_private.hermes_learning_propose_step_v1(p_binding,p_phase,p_request_id,p_params,p_resolved,p_expected_basis);
  END IF;
  -- NULL không bao giờ lọt: NOT IN với NULL cho NULL (không RAISE), nên mọi tham số bắt buộc kiểm IS NULL trước.
  IF p_action IS NULL OR p_action NOT IN ('learning.digest','learning.decide') OR p_phase IS NULL OR p_phase NOT IN ('preview','auto','apply')
    OR p_request_id IS NULL OR p_params IS NULL OR jsonb_typeof(p_params)<>'object'
    OR (p_phase='apply' AND (p_resolved IS NULL OR jsonb_typeof(p_resolved)<>'object' OR p_expected_basis IS NULL))
    OR (p_action='learning.digest' AND EXISTS(SELECT 1 FROM jsonb_object_keys(p_params))) THEN
    RAISE EXCEPTION 'hermes_action_invalid' USING ERRCODE='22023'; END IF;
  -- learning.decide: số = seq của công ty (trùng số trên web và tin tối), 1–20 số khác nhau tối đa 7 chữ số; decision; note tuỳ chọn.
  IF p_action='learning.decide' THEN
    IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_params) k WHERE k NOT IN ('numbers','decision','note'))
      OR jsonb_typeof(p_params->'numbers') IS DISTINCT FROM 'array' OR jsonb_array_length(p_params->'numbers') NOT BETWEEN 1 AND 20
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_params->'numbers') e WHERE jsonb_typeof(e)<>'number' OR e::text !~ '^[1-9][0-9]{0,6}$')
      OR jsonb_typeof(p_params->'decision') IS DISTINCT FROM 'string' OR p_params->>'decision' NOT IN ('approve','reject')
      OR (p_params ? 'note' AND jsonb_typeof(p_params->'note') NOT IN ('string','null'))
      OR char_length(COALESCE(p_params->>'note',''))>500 OR COALESCE(p_params->>'note','') ~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]' THEN
      RAISE EXCEPTION 'hermes_action_invalid' USING ERRCODE='22023'; END IF;
    SELECT array_agg(DISTINCT (e::text)::bigint ORDER BY (e::text)::bigint) INTO v_numbers FROM jsonb_array_elements(p_params->'numbers') e;
    IF cardinality(v_numbers)<>jsonb_array_length(p_params->'numbers') THEN RAISE EXCEPTION 'hermes_action_invalid' USING ERRCODE='22023'; END IF;
    v_decision:=p_params->>'decision';
    v_note:=NULLIF(regexp_replace(COALESCE(p_params->>'note',''),'^[[:space:]]+|[[:space:]]+$','','g'),'');
  END IF;
  ctx:=app_private.hermes_action_guard_v1(p_binding,p_action);
  v_org:=(ctx->>'organizationId')::uuid;
  -- Cùng cổng người với trang web Bài học chờ duyệt; người duyệt là chính người của kết nối.
  v_actor:=app_private.hermes_learning_admin_v1(v_org);
  IF v_actor IS DISTINCT FROM (ctx->>'userId')::uuid THEN RAISE EXCEPTION 'hermes_action_denied' USING ERRCODE='42501'; END IF;
  -- Cùng khoá với nạp, đọc và quyết định của web: số thứ tự, trạng thái và biên nhận đọc trên cùng một ảnh (hai lời gọi cùng requestId
  -- đi tuần tự: lời gọi sau thấy biên nhận của lời gọi trước).
  PERFORM pg_advisory_xact_lock(hashtextextended('hermes-learning:'||v_org::text,0));
  v_input:=CASE p_action WHEN 'learning.decide' THEN jsonb_build_object('params',p_params,'resolved',p_resolved) ELSE jsonb_build_object('params',p_params) END;
  -- Lượt có thể ghi: lượt 2, hoặc auto của digest khi chính sách là reversible + never (siết thành always ⇒ xem trước, không đánh dấu).
  v_write:=p_phase='apply' OR (p_action='learning.digest' AND p_phase='auto'
    AND COALESCE(ctx->>'actionClass'='reversible' AND ctx->>'confirm'='never',false));
  -- Lượt ghi đã có biên nhận ⇒ phát lại / xung đột TRƯỚC mọi phép so trạng thái: chính lượt đã ghi làm đổi trạng thái mà basis băm.
  IF v_write AND EXISTS(SELECT 1 FROM app_private.hermes_action_receipts WHERE organization_id=v_org AND user_id=v_actor AND request_id=p_request_id) THEN
    v_begin:=app_private.hermes_action_receipt_begin_v1(p_binding,p_action,p_request_id,v_input);
    IF v_begin->>'state'='replay' THEN RETURN v_begin->'result'; END IF;
    IF v_begin->>'state'='conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
    RAISE EXCEPTION 'hermes_action_outcome_unknown' USING ERRCODE='PT409';
  END IF;
  -- Khung giờ tin tối (20261111015658): lượt GHI của learning.digest chỉ được nhận khi đồng hồ database nằm trong khung
  -- [20:55:00, 21:10:00) giờ Asia/Ho_Chi_Minh. Ngoài khung ⇒ từ chối TRƯỚC khi mở biên nhận: không đánh dấu, không biên nhận, không
  -- đổi dòng nào. Đặt SAU khối phát lại: requestId đã có biên nhận chỉ trả lại kết quả cũ, không bao giờ đặt announced_at.
  IF v_write AND p_action='learning.digest' AND app_private.hermes_learning_digest_window_open_v1() IS NOT TRUE THEN
    RETURN jsonb_build_object('kind','rejected','reason','learning_digest_outside_window');
  END IF;

  IF p_action='learning.digest' THEN
    -- Trần 10 = số dòng tin tối liệt kê được (LEARNING_DIGEST_MAX_ITEMS): mục được đánh dấu không bao giờ hiện lại ở tin sau. Chỉ đề xuất
    -- còn chờ: đề xuất đã quyết định trên web trước khi được báo thì guard cấm đánh dấu — chọn nó sẽ làm hỏng mọi tin tối sau.
    SELECT COALESCE(array_agg(c.id ORDER BY c.seq),'{}'::uuid[]) INTO v_ids FROM (SELECT r.id,r.seq FROM app_private.hermes_learning_proposals r
      WHERE r.organization_id=v_org AND r.status='pending' AND r.announced_at IS NULL ORDER BY r.seq LIMIT 10) c;
    v_basis:=md5(jsonb_build_array(p_action,to_jsonb(v_ids))::text);
    IF p_phase='apply' AND p_expected_basis IS DISTINCT FROM v_basis THEN RETURN jsonb_build_object('kind','rejected','reason','state_changed'); END IF;
    IF NOT v_write THEN
      RETURN jsonb_build_object('kind','preview','basis',v_basis,'resolved','{}'::jsonb,'confirm','required',
        'preview',jsonb_build_object('action',p_action,'newCount',cardinality(v_ids)),'warnings','[]'::jsonb);
    END IF;
  ELSE
    SELECT COALESCE(array_agg(r.id ORDER BY r.seq),'{}'::uuid[]),COALESCE(array_agg(r.seq ORDER BY r.seq),'{}'::bigint[]) INTO v_ids,v_seqs
      FROM app_private.hermes_learning_proposals r WHERE r.organization_id=v_org AND r.seq=ANY(v_numbers) AND r.status='pending';
    -- basis = đúng tập đề xuất còn chờ người dùng đã xem (id theo số) + quyết định + ghi chú; đổi giữa hai lượt ⇒ lệch.
    v_basis:=md5(jsonb_build_array(p_action,v_decision,v_note,to_jsonb(v_ids),to_jsonb(v_seqs))::text);
    IF p_phase='apply' THEN
      IF cardinality(v_ids)=0 OR p_expected_basis IS DISTINCT FROM v_basis OR p_resolved->'proposalIds' IS DISTINCT FROM to_jsonb(v_ids)
        OR p_resolved->'numbers' IS DISTINCT FROM to_jsonb(v_seqs) THEN
        RETURN jsonb_build_object('kind','rejected','reason','state_changed'); END IF;
      -- Đợt 5: kiểm lại quy tắc công ty TRƯỚC biên nhận (trạng thái có thể đã đổi từ lúc xem trước).
      IF v_decision='approve' THEN
        v_precheck:=app_private.hermes_learning_rules_precheck_v1(v_org,v_ids);
        IF v_precheck IS NOT NULL THEN RETURN v_precheck; END IF;
      END IF;
    ELSE
      IF cardinality(v_ids)=0 THEN RETURN jsonb_build_object('kind','needs_input','reason','learning_not_pending'); END IF;
      IF v_decision='approve' THEN
        v_precheck:=app_private.hermes_learning_rules_precheck_v1(v_org,v_ids);
        IF v_precheck IS NOT NULL THEN RETURN v_precheck; END IF;
      END IF;
      SELECT string_agg('#'||r.seq,', ' ORDER BY r.seq) FILTER (WHERE r.status='approved'),
        string_agg('#'||r.seq,', ' ORDER BY r.seq) FILTER (WHERE r.status='rejected') INTO v_approved,v_rejected
        FROM app_private.hermes_learning_proposals r WHERE r.organization_id=v_org AND r.seq=ANY(v_numbers);
      SELECT string_agg('#'||n,', ' ORDER BY n) INTO v_missing FROM unnest(v_numbers) n
        WHERE NOT EXISTS(SELECT 1 FROM app_private.hermes_learning_proposals r WHERE r.organization_id=v_org AND r.seq=n);
      IF v_approved IS NOT NULL THEN v_warnings:=v_warnings||to_jsonb('Đã duyệt trước đó, không đổi được: '||v_approved||'.'); END IF;
      IF v_rejected IS NOT NULL THEN v_warnings:=v_warnings||to_jsonb('Đã bỏ trước đó, không đổi được: '||v_rejected||'.'); END IF;
      IF v_missing IS NOT NULL THEN v_warnings:=v_warnings||to_jsonb('Không có đề xuất số: '||v_missing||'.'); END IF;
      SELECT COALESCE(bool_or(r.kind IN ('category_rule','text_rule')),false),COALESCE(bool_or(r.kind NOT IN ('category_rule','text_rule')),false)
        INTO v_rules,v_old FROM app_private.hermes_learning_proposals r WHERE r.organization_id=v_org AND r.id=ANY(v_ids);
      -- Quy tắc hạng mục được duyệt: gợi ý trước / sau, cụm gần từ khoá khác (tối đa 7 câu; cả mảng ≤ 10).
      IF v_decision='approve' THEN
        FOR v_rule IN SELECT r.seq,r.source FROM app_private.hermes_learning_proposals r WHERE r.organization_id=v_org AND r.id=ANY(v_ids)
            AND r.kind='category_rule' ORDER BY r.seq LOOP
          EXIT WHEN jsonb_array_length(v_warnings)>=10;
          v_warnings:=v_warnings||(SELECT COALESCE(jsonb_agg(w),'[]'::jsonb) FROM (SELECT w FROM jsonb_array_elements(
            app_private.hermes_rule_category_warnings_v1(app_private.hermes_rule_category_check_v1(v_org,v_rule.source->>'direction',
              (v_rule.source->>'typeId')::uuid,v_rule.source->>'phrase'),v_rule.source->>'phrase','#'||v_rule.seq||': ')) w
            LIMIT 10-jsonb_array_length(v_warnings)) x);
        END LOOP;
      END IF;
      RETURN jsonb_build_object('kind','preview','basis',v_basis,'confirm','required',
        'resolved',jsonb_build_object('proposalIds',to_jsonb(v_ids),'numbers',to_jsonb(v_seqs)),
        'preview',jsonb_build_object('action',p_action,'decision',CASE v_decision WHEN 'approve' THEN 'DUYỆT' ELSE 'BỎ' END,
          'items',(SELECT jsonb_agg(jsonb_build_object('number',r.seq,
            'kind',CASE r.kind WHEN 'skill_crm_write' THEN 'Skill' WHEN 'memory_crm_write' THEN 'Bộ nhớ' WHEN 'category_rule' THEN 'Quy tắc hạng mục'
              WHEN 'text_rule' THEN 'Quy tắc chữ' ELSE 'Cảnh báo kiểm học' END,
            'title',left(r.title,120)) ORDER BY r.seq) FROM app_private.hermes_learning_proposals r WHERE r.organization_id=v_org AND r.id=ANY(v_ids)),
          'note',v_note,
          'effect',CASE
            WHEN v_decision='approve' AND v_rules THEN 'Duyệt là áp dụng cho toàn công ty ngay: quy tắc hạng mục thêm cụm vào từ khoá của hạng mục đích, quy tắc chữ vào danh sách quy tắc đang áp dụng.'
              ||CASE WHEN v_old THEN ' Bài học kiểu cũ trong lô chỉ được ghi nhận.' ELSE '' END
            WHEN v_decision='approve' THEN 'Duyệt chỉ ghi nhận bài học đúng; điều phối viên đưa vào hướng dẫn chuẩn.'
            WHEN v_rules THEN 'Bỏ là không áp dụng cho ai, kể cả người đề xuất.'
              ||CASE WHEN v_old THEN ' Bài học kiểu cũ vẫn ở trợ lý tới khi điều phối viên gỡ.' ELSE '' END
            ELSE 'Bỏ chỉ ghi nhận quyết định; bài học vẫn ở trợ lý tới khi điều phối viên gỡ.' END),
        'warnings',v_warnings);
    END IF;
  END IF;

  v_begin:=app_private.hermes_action_receipt_begin_v1(p_binding,p_action,p_request_id,v_input);
  IF v_begin->>'state'='replay' THEN RETURN v_begin->'result'; END IF;
  IF v_begin->>'state'='conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
  IF v_begin->>'state' IS DISTINCT FROM 'new' THEN RAISE EXCEPTION 'hermes_action_outcome_unknown' USING ERRCODE='PT409'; END IF;
  BEGIN
    IF p_action='learning.digest' THEN
      UPDATE app_private.hermes_learning_proposals SET announced_at=v_now WHERE organization_id=v_org AND id=ANY(v_ids);
      SELECT count(*) INTO v_total FROM app_private.hermes_learning_proposals WHERE organization_id=v_org AND status='pending';
      SELECT COALESCE(jsonb_agg(jsonb_build_object('seq',r.seq,'kind',r.kind,'title',r.title,'content',left(r.content,300)) ORDER BY r.seq),'[]'::jsonb)
        INTO v_items FROM app_private.hermes_learning_proposals r WHERE r.organization_id=v_org AND r.id=ANY(v_ids);
      v_outcome:=jsonb_build_object('kind','applied','link','/settings/hermes?tab=bai-hoc','result',jsonb_build_object(
        'announcedAt',to_char(v_now AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'pendingTotal',v_total,'items',v_items));
    ELSE
      PERFORM app_private.hermes_learning_apply_v1(v_actor,v_org,v_ids,v_decision,p_params->>'note',p_request_id,'hermes_connector');
      v_outcome:=jsonb_build_object('kind','applied','link','/settings/hermes?tab=bai-hoc','result',jsonb_build_object(
        'decision',v_decision,'numbers',to_jsonb(v_seqs),'count',cardinality(v_ids)));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- Lỗi tạm (tranh chấp, deadlock, chờ khoá, ngữ cảnh đổi) KHÔNG chốt biên nhận: cả giao dịch lùi, cùng requestId gọi lại được.
    IF SQLSTATE IN ('40001','40P01','55P03','PT409') THEN RAISE; END IF;
    GET STACKED DIAGNOSTICS v_constraint=CONSTRAINT_NAME;
    v_outcome:=jsonb_build_object('kind','rejected','reason',app_private.hermes_action_reason_v1(SQLSTATE,SQLERRM,NULLIF(v_constraint,'')));
    RETURN app_private.hermes_action_receipt_finish_v1(p_binding,p_action,p_request_id,v_outcome,SQLSTATE,SQLERRM);
  END;
  RETURN app_private.hermes_action_receipt_finish_v1(p_binding,p_action,p_request_id,v_outcome);
END $fn$;

-- 13. Lõi quyết định dùng chung (thay thân 20261031041523): như cũ, thêm — khi DUYỆT — áp hiệu lực của quy tắc công ty trong CÙNG giao dịch:
--     quy tắc hạng mục ⇒ kiểm lần cuối (người sửa được từ khoá, hạng mục còn dùng được, không trùng hạng mục khác, < 60 cụm) trên dòng hạng mục
--     đã khoá rồi nối cụm (chưa có thì mới nối); quy tắc chữ ⇒ một dòng 'approval' trong kho (đã có quy tắc đang áp dụng cùng nội dung thì
--     thôi). Lỗi ⇒ cả quyết định lùi. Phát lại cùng requestId trả kết quả cũ TRƯỚC mọi phép áp (không áp hai lần).
CREATE OR REPLACE FUNCTION app_private.hermes_learning_apply_v1(p_actor uuid,p_org uuid,p_ids uuid[],p_decision text,p_note text,
  p_request uuid,p_via text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE v_note text:=NULLIF(regexp_replace(COALESCE(p_note,''),'^[[:space:]]+|[[:space:]]+$','','g'),''); v_ids uuid[]; v_prior uuid[];
  v_status text; v_count integer;
  v_now timestamptz:=clock_timestamp(); v_rule app_private.hermes_learning_proposals; v_keywords text[]; v_found boolean;
BEGIN
  IF p_actor IS NULL OR p_org IS NULL OR p_request IS NULL OR p_via IS NULL OR p_via NOT IN ('crm_ui','hermes_connector')
    OR p_decision IS NULL OR p_decision NOT IN ('approve','reject') OR p_ids IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 20
    OR array_position(p_ids,NULL) IS NOT NULL
    OR (v_note IS NOT NULL AND (char_length(v_note)>500 OR v_note ~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'))
    THEN RAISE EXCEPTION 'hermes_learning_invalid' USING ERRCODE='22023'; END IF;
  SELECT array_agg(DISTINCT x ORDER BY x) INTO v_ids FROM unnest(p_ids) x;
  IF cardinality(v_ids)<>cardinality(p_ids) THEN RAISE EXCEPTION 'hermes_learning_invalid' USING ERRCODE='22023'; END IF;
  v_status:=CASE p_decision WHEN 'approve' THEN 'approved' ELSE 'rejected' END;
  -- Cùng khoá với lúc nạp: số thứ tự, đọc lại và quyết định của một công ty đi tuần tự.
  PERFORM pg_advisory_xact_lock(hashtextextended('hermes-learning:'||p_org::text,0));
  SELECT array_agg(id ORDER BY id) INTO v_prior FROM app_private.hermes_learning_proposals
    WHERE decided_by=p_actor AND decision_request_id=p_request;
  IF v_prior IS NOT NULL THEN
    IF v_prior=v_ids AND NOT EXISTS(SELECT 1 FROM app_private.hermes_learning_proposals WHERE decided_by=p_actor
        AND decision_request_id=p_request AND (organization_id<>p_org OR status<>v_status
          OR decision_note IS DISTINCT FROM v_note OR decision_via<>p_via))
      THEN RETURN app_private.hermes_learning_result_v1(p_org,v_ids,p_decision,true); END IF;
    RAISE EXCEPTION 'hermes_learning_request_reused' USING ERRCODE='PT409';
  END IF;
  SELECT count(*) INTO v_count FROM (SELECT id FROM app_private.hermes_learning_proposals
    WHERE organization_id=p_org AND id=ANY(v_ids) FOR UPDATE) locked;
  IF v_count<>cardinality(v_ids) THEN RAISE EXCEPTION 'hermes_learning_not_found' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM app_private.hermes_learning_proposals WHERE organization_id=p_org AND id=ANY(v_ids) AND status<>'pending')
    THEN RAISE EXCEPTION 'hermes_learning_already_decided' USING ERRCODE='PT409'; END IF;
  UPDATE app_private.hermes_learning_proposals SET status=v_status,decided_by=p_actor,decided_at=v_now,decision_note=v_note,
    decision_via=p_via,decision_request_id=p_request WHERE organization_id=p_org AND id=ANY(v_ids);
  -- Đợt 5: duyệt quy tắc công ty = áp cho toàn công ty ngay, cùng giao dịch.
  IF v_status='approved' THEN
    FOR v_rule IN SELECT * FROM app_private.hermes_learning_proposals WHERE organization_id=p_org AND id=ANY(v_ids)
        AND kind IN ('category_rule','text_rule') ORDER BY seq LOOP
      IF v_rule.kind='category_rule' THEN
        IF NOT app_private.hermes_rule_category_editor_v1(p_org) THEN
          RAISE EXCEPTION 'hermes_learning_rule_editor_required' USING ERRCODE='42501'; END IF;
        SELECT t.keywords INTO v_keywords FROM public.income_expense_types t
          WHERE t.id=(v_rule.source->>'typeId')::uuid AND t.organization_id=p_org FOR UPDATE;
        v_found:=FOUND;
        IF NOT v_found OR NOT app_private.hermes_rule_category_ok_v1(p_org,(v_rule.source->>'typeId')::uuid,v_rule.source->>'direction') THEN
          RAISE EXCEPTION 'hermes_learning_rule_category_unusable' USING ERRCODE='22023'; END IF;
        IF EXISTS(SELECT 1 FROM public.income_expense_types t WHERE t.organization_id=p_org AND lower(t.type)=v_rule.source->>'direction'
            AND t.id<>(v_rule.source->>'typeId')::uuid AND t.archived_at IS NULL
            AND EXISTS(SELECT 1 FROM unnest(COALESCE(t.keywords,'{}'::text[])) k WHERE public.hermes_name_fold_v1(k)=public.hermes_name_fold_v1(v_rule.source->>'phrase'))) THEN
          RAISE EXCEPTION 'hermes_learning_rule_conflict' USING ERRCODE='22023'; END IF;
        IF NOT EXISTS(SELECT 1 FROM unnest(COALESCE(v_keywords,'{}'::text[])) k WHERE public.hermes_name_fold_v1(k)=public.hermes_name_fold_v1(v_rule.source->>'phrase')) THEN
          IF COALESCE(cardinality(v_keywords),0)>=60 THEN RAISE EXCEPTION 'hermes_learning_rule_keywords_full' USING ERRCODE='22023'; END IF;
          UPDATE public.income_expense_types SET keywords=COALESCE(keywords,'{}'::text[])||(v_rule.source->>'phrase')
            WHERE id=(v_rule.source->>'typeId')::uuid AND organization_id=p_org;
        END IF;
      ELSIF NOT EXISTS(SELECT 1 FROM app_private.hermes_company_rules r WHERE r.organization_id=p_org AND r.status='active'
          AND public.hermes_name_fold_v1(r.body)=public.hermes_name_fold_v1(v_rule.source->>'text')) THEN
        INSERT INTO app_private.hermes_company_rules(organization_id,seq,body,origin,proposal_id,created_by,created_via,create_request_id)
          VALUES(p_org,(SELECT COALESCE(max(r.seq),0)+1 FROM app_private.hermes_company_rules r WHERE r.organization_id=p_org),
            v_rule.source->>'text','approval',v_rule.id,p_actor,p_via,p_request);
      END IF;
    END LOOP;
  END IF;
  RETURN app_private.hermes_learning_result_v1(p_org,v_ids,p_decision,false);
END $fn$;

-- ---------------------------------------------------------------------------------------------------------------------------------------
-- 14. crm_auth_context: quy tắc chữ đang áp dụng của công ty (thành viên ACTIVE, chưa nghỉ việc; công ty khác ⇒ 42501 ở hermes_member_v1).
CREATE OR REPLACE FUNCTION public.hermes_company_rules_v1(p_organization_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE v_user uuid:=auth.uid();
BEGIN
  IF v_user IS NULL OR auth.role() IS DISTINCT FROM 'authenticated' OR p_organization_id IS NULL THEN
    RAISE EXCEPTION 'hermes_company_rules_denied' USING ERRCODE='42501'; END IF;
  PERFORM app_private.hermes_member_v1(v_user,p_organization_id);
  IF app_private.is_actor_offboarded_v1() THEN RAISE EXCEPTION 'hermes_company_rules_denied' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('rules',(SELECT COALESCE(jsonb_agg(jsonb_build_object('number',r.seq,'text',r.body) ORDER BY r.seq),'[]'::jsonb)
    FROM app_private.hermes_company_rules r WHERE r.organization_id=p_organization_id AND r.status='active'));
END $fn$;

-- 15. Web tab Bài học (cổng users.edit như hermes_learning_review_v1).
CREATE OR REPLACE FUNCTION public.hermes_company_rules_review_v1(p jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE v_org uuid; v_active jsonb; v_stopped jsonb; v_category jsonb; v_checks jsonb:='[]'::jsonb; v_row record; v_check jsonb;
  v_count bigint; v_chars bigint;
BEGIN
  PERFORM app_private.hermes_request_v1(p,ARRAY['organizationId']);
  v_org:=app_private.hermes_uuid_v1(p->'organizationId');
  PERFORM app_private.hermes_learning_admin_v1(v_org);
  PERFORM pg_advisory_xact_lock(hashtextextended('hermes-learning:'||v_org::text,0));
  SELECT COALESCE(jsonb_agg(app_private.hermes_company_rule_json_v1(r) ORDER BY r.seq),'[]'::jsonb),count(*),COALESCE(sum(char_length(r.body)),0)
    INTO v_active,v_count,v_chars FROM app_private.hermes_company_rules r WHERE r.organization_id=v_org AND r.status='active';
  SELECT COALESCE(jsonb_agg(app_private.hermes_company_rule_json_v1(r) ORDER BY r.stopped_at DESC,r.id DESC),'[]'::jsonb) INTO v_stopped
    FROM (SELECT * FROM app_private.hermes_company_rules WHERE organization_id=v_org AND status='stopped' ORDER BY stopped_at DESC,id DESC LIMIT 20) r;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('proposalId',x.id,'number',x.seq,'phrase',x.source->>'phrase','direction',x.source->>'direction',
      'typeId',x.source->>'typeId','typeName',COALESCE((SELECT left(t.name,120) FROM public.income_expense_types t WHERE t.id::text=x.source->>'typeId'
        AND t.organization_id=v_org),x.source->>'typeName'),
      'keywordPresent',EXISTS(SELECT 1 FROM public.income_expense_types t WHERE t.id::text=x.source->>'typeId' AND t.organization_id=v_org
        AND EXISTS(SELECT 1 FROM unnest(COALESCE(t.keywords,'{}'::text[])) k WHERE public.hermes_name_fold_v1(k)=public.hermes_name_fold_v1(x.source->>'phrase'))),
      'decidedAt',to_char(x.decided_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'decidedByName',(SELECT left(pp.full_name,120) FROM public.profiles pp WHERE pp.id=x.decided_by)) ORDER BY x.decided_at DESC,x.id DESC),'[]'::jsonb)
    INTO v_category FROM (SELECT * FROM app_private.hermes_learning_proposals WHERE organization_id=v_org AND kind='category_rule' AND status='approved'
      ORDER BY decided_at DESC,id DESC LIMIT 50) x;
  FOR v_row IN SELECT r.id,r.seq,r.source FROM app_private.hermes_learning_proposals r WHERE r.organization_id=v_org AND r.status='pending'
      AND r.kind='category_rule' ORDER BY r.seq LIMIT 20 LOOP
    v_check:=app_private.hermes_rule_category_check_v1(v_org,v_row.source->>'direction',(v_row.source->>'typeId')::uuid,v_row.source->>'phrase');
    v_checks:=v_checks||jsonb_build_array(jsonb_build_object('proposalId',v_row.id,'number',v_row.seq,
      'usable',COALESCE(app_private.hermes_rule_category_ok_v1(v_org,(v_row.source->>'typeId')::uuid,v_row.source->>'direction'),false),
      'present',COALESCE(v_check->'present','false'::jsonb),'conflicts',v_check->'conflicts','overlaps',v_check->'overlaps',
      'warnings',app_private.hermes_rule_category_warnings_v1(v_check,v_row.source->>'phrase',NULL)));
  END LOOP;
  RETURN jsonb_build_object('organizationId',v_org,'canEditCategoryKeywords',app_private.hermes_rule_category_editor_v1(v_org),
    'limits',jsonb_build_object('maxRules',20,'maxChars',3000,'maxRuleChars',300,'activeCount',v_count,'activeChars',v_chars),
    'activeRules',v_active,'stoppedRules',v_stopped,'categoryRules',v_category,'pendingChecks',v_checks);
END $fn$;

-- 16. "Ngừng áp dụng": một lần, có lưu vết (ai, lúc nào, ghi chú); phát lại cùng requestId trả kết quả cũ.
CREATE OR REPLACE FUNCTION public.hermes_company_rule_stop_v1(p jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE v_org uuid; v_actor uuid; v_rule uuid; v_request uuid; v_note text; v_row app_private.hermes_company_rules;
BEGIN
  PERFORM app_private.hermes_request_v1(p,ARRAY['organizationId','ruleId','requestId','note']);
  IF (p->'note'<>'null'::jsonb AND jsonb_typeof(p->'note') IS DISTINCT FROM 'string') THEN
    RAISE EXCEPTION 'hermes_learning_invalid' USING ERRCODE='22023'; END IF;
  v_org:=app_private.hermes_uuid_v1(p->'organizationId'); v_rule:=app_private.hermes_uuid_v1(p->'ruleId');
  v_request:=app_private.hermes_uuid_v1(p->'requestId');
  v_note:=NULLIF(regexp_replace(COALESCE(p->>'note',''),'^[[:space:]]+|[[:space:]]+$','','g'),'');
  IF v_note IS NOT NULL AND (char_length(v_note)>500 OR v_note ~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]') THEN
    RAISE EXCEPTION 'hermes_learning_invalid' USING ERRCODE='22023'; END IF;
  v_actor:=app_private.hermes_learning_admin_v1(v_org);
  PERFORM pg_advisory_xact_lock(hashtextextended('hermes-learning:'||v_org::text,0));
  SELECT * INTO v_row FROM app_private.hermes_company_rules WHERE stopped_by=v_actor AND stop_request_id=v_request;
  IF v_row.id IS NOT NULL THEN
    IF v_row.id=v_rule AND v_row.organization_id=v_org AND v_row.stop_note IS NOT DISTINCT FROM v_note THEN
      RETURN jsonb_build_object('organizationId',v_org,'replayed',true,'rule',app_private.hermes_company_rule_json_v1(v_row)); END IF;
    RAISE EXCEPTION 'hermes_company_rule_request_reused' USING ERRCODE='PT409';
  END IF;
  SELECT * INTO v_row FROM app_private.hermes_company_rules WHERE id=v_rule AND organization_id=v_org FOR UPDATE;
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'hermes_company_rule_not_found' USING ERRCODE='22023'; END IF;
  IF v_row.status<>'active' THEN RAISE EXCEPTION 'hermes_company_rule_already_stopped' USING ERRCODE='PT409'; END IF;
  UPDATE app_private.hermes_company_rules SET status='stopped',stopped_by=v_actor,stopped_at=clock_timestamp(),stopped_via='crm_ui',
    stop_request_id=v_request,stop_note=v_note WHERE id=v_rule RETURNING * INTO v_row;
  RETURN jsonb_build_object('organizationId',v_org,'replayed',false,'rule',app_private.hermes_company_rule_json_v1(v_row));
END $fn$;

-- 17. "Tạo quy tắc công ty từ bài học này": bài học kiểu cũ ĐÃ duyệt (duyệt vẫn chỉ là ghi nhận), quản trị tự viết lại ≤ 300 ký tự; trùng
--     nguyên văn tiêu đề / nội dung bài học, hay chép một đoạn ≥ 80 ký tự của nội dung ⇒ từ chối. Phát lại cùng requestId trả kết quả cũ.
CREATE OR REPLACE FUNCTION public.hermes_company_rule_create_v1(p jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE v_org uuid; v_actor uuid; v_proposal uuid; v_request uuid; v_body text; v_key text; v_content text; v_row app_private.hermes_company_rules;
  v_source app_private.hermes_learning_proposals;
BEGIN
  PERFORM app_private.hermes_request_v1(p,ARRAY['organizationId','proposalId','text','requestId']);
  IF jsonb_typeof(p->'text') IS DISTINCT FROM 'string' OR char_length(p->>'text')>2000 THEN
    RAISE EXCEPTION 'hermes_company_rule_text_invalid' USING ERRCODE='22023'; END IF;
  v_org:=app_private.hermes_uuid_v1(p->'organizationId'); v_proposal:=app_private.hermes_uuid_v1(p->'proposalId');
  v_request:=app_private.hermes_uuid_v1(p->'requestId');
  v_actor:=app_private.hermes_learning_admin_v1(v_org);
  PERFORM pg_advisory_xact_lock(hashtextextended('hermes-learning:'||v_org::text,0));
  v_body:=app_private.hermes_rule_text_clean_v1(p->>'text');
  SELECT * INTO v_row FROM app_private.hermes_company_rules WHERE created_by=v_actor AND create_request_id=v_request AND origin='manual';
  IF v_row.id IS NOT NULL THEN
    IF v_row.proposal_id=v_proposal AND v_row.organization_id=v_org AND v_row.body=v_body THEN
      RETURN jsonb_build_object('organizationId',v_org,'replayed',true,'rule',app_private.hermes_company_rule_json_v1(v_row)); END IF;
    RAISE EXCEPTION 'hermes_company_rule_request_reused' USING ERRCODE='PT409';
  END IF;
  SELECT * INTO v_source FROM app_private.hermes_learning_proposals WHERE id=v_proposal AND organization_id=v_org FOR SHARE;
  IF v_source.id IS NULL OR v_source.status<>'approved' OR v_source.kind NOT IN ('skill_crm_write','memory_crm_write','audit_warning') THEN
    RAISE EXCEPTION 'hermes_company_rule_source_invalid' USING ERRCODE='22023'; END IF;
  -- Làm sạch không hội tụ trong trần vòng ⇒ lỗi riêng (trang nói cách viết lại), trước CHECK "đã làm sạch" của kho.
  IF v_body IS NULL THEN RAISE EXCEPTION 'hermes_company_rule_text_unstable' USING ERRCODE='22023'; END IF;
  IF char_length(v_body) NOT BETWEEN 1 AND 300 OR v_body !~ '[[:alpha:]]' THEN
    RAISE EXCEPTION 'hermes_company_rule_text_invalid' USING ERRCODE='22023'; END IF;
  v_key:=public.hermes_name_fold_v1(v_body);
  -- Nội dung bài học nguồn (≤ 4000 ký tự) làm sạch MỘT lần; làm sạch không hội tụ ⇒ so trên nguyên văn, không bỏ qua kiểm chép.
  v_content:=public.hermes_name_fold_v1(COALESCE(app_private.hermes_rule_text_clean_v1(v_source.content),v_source.content));
  IF v_key=public.hermes_name_fold_v1(COALESCE(app_private.hermes_rule_text_clean_v1(v_source.title),v_source.title))
    OR v_key=v_content OR (char_length(v_key)>=80 AND strpos(v_content,v_key)>0) THEN
    RAISE EXCEPTION 'hermes_company_rule_copy' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM app_private.hermes_company_rules r WHERE r.organization_id=v_org AND r.status='active'
      AND (public.hermes_name_fold_v1(r.body)=v_key OR r.proposal_id=v_proposal)) THEN
    RAISE EXCEPTION 'hermes_company_rule_duplicate' USING ERRCODE='22023'; END IF;
  IF NOT app_private.hermes_company_rules_room_v1(v_org,1,char_length(v_body)) THEN
    RAISE EXCEPTION 'hermes_company_rules_full' USING ERRCODE='22023'; END IF;
  INSERT INTO app_private.hermes_company_rules(organization_id,seq,body,origin,proposal_id,created_by,created_via,create_request_id)
    VALUES(v_org,(SELECT COALESCE(max(r.seq),0)+1 FROM app_private.hermes_company_rules r WHERE r.organization_id=v_org),
      v_body,'manual',v_proposal,v_actor,'crm_ui',v_request) RETURNING * INTO v_row;
  RETURN jsonb_build_object('organizationId',v_org,'replayed',false,'rule',app_private.hermes_company_rule_json_v1(v_row));
END $fn$;

-- 18. Khoá Hermes của learning.propose: seed TẮT, không dòng chính sách (migration bật riêng).
DO $seed$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM app_private.hermes_capabilities WHERE capability='assistant.learning_propose') THEN
    INSERT INTO app_private.hermes_capabilities(capability,mode,enabled) VALUES('assistant.learning_propose','action',false);
  END IF;
END $seed$;

ALTER FUNCTION app_private.hermes_rule_text_clean_v1(text) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_rule_phrase_v1(text) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_rule_category_ok_v1(uuid,uuid,text) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_rule_category_editor_v1(uuid) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_rule_category_resolve_v1(uuid,text,text) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_rule_category_check_v1(uuid,text,uuid,text) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_rule_category_warnings_v1(jsonb,text,text) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_company_rules_room_v1(uuid,integer,integer) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_company_rules_guard_v1() OWNER TO postgres;
ALTER FUNCTION app_private.hermes_company_rule_json_v1(app_private.hermes_company_rules) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_learning_rules_precheck_v1(uuid,uuid[]) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_learning_propose_step_v1(jsonb,text,uuid,jsonb,jsonb,text) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_learning_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_learning_apply_v1(uuid,uuid,uuid[],text,text,uuid,text) OWNER TO postgres;
ALTER FUNCTION public.hermes_company_rules_v1(uuid) OWNER TO postgres;
ALTER FUNCTION public.hermes_company_rules_review_v1(jsonb) OWNER TO postgres;
ALTER FUNCTION public.hermes_company_rule_stop_v1(jsonb) OWNER TO postgres;
ALTER FUNCTION public.hermes_company_rule_create_v1(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_rule_text_clean_v1(text),app_private.hermes_rule_phrase_v1(text),
  app_private.hermes_rule_category_ok_v1(uuid,uuid,text),app_private.hermes_rule_category_editor_v1(uuid),
  app_private.hermes_rule_category_resolve_v1(uuid,text,text),app_private.hermes_rule_category_check_v1(uuid,text,uuid,text),
  app_private.hermes_rule_category_warnings_v1(jsonb,text,text),app_private.hermes_company_rules_room_v1(uuid,integer,integer),
  app_private.hermes_company_rules_guard_v1(),app_private.hermes_company_rule_json_v1(app_private.hermes_company_rules),
  app_private.hermes_learning_rules_precheck_v1(uuid,uuid[]),app_private.hermes_learning_propose_step_v1(jsonb,text,uuid,jsonb,jsonb,text),
  app_private.hermes_learning_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text),
  app_private.hermes_learning_apply_v1(uuid,uuid,uuid[],text,text,uuid,text),
  public.hermes_company_rules_v1(uuid),public.hermes_company_rules_review_v1(jsonb),public.hermes_company_rule_stop_v1(jsonb),
  public.hermes_company_rule_create_v1(jsonb)
  FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor,hermes_learning_ingest;
-- Như 20261105025453: vỏ INVOKER chạy dưới authenticated cần EXECUTE trên đúng bước DEFINER nó gắn OID. Bốn RPC mới cho authenticated (web +
-- connector chạy bằng JWT người dùng). Mọi hàm phụ: không vai nào.
GRANT EXECUTE ON FUNCTION app_private.hermes_learning_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hermes_company_rules_v1(uuid),public.hermes_company_rules_review_v1(jsonb),
  public.hermes_company_rule_stop_v1(jsonb),public.hermes_company_rule_create_v1(jsonb) TO authenticated;

DO $check$
DECLARE v_helpers regprocedure[]:=ARRAY['app_private.hermes_rule_text_clean_v1(text)','app_private.hermes_rule_phrase_v1(text)',
  'app_private.hermes_rule_category_ok_v1(uuid,uuid,text)','app_private.hermes_rule_category_editor_v1(uuid)',
  'app_private.hermes_rule_category_resolve_v1(uuid,text,text)','app_private.hermes_rule_category_check_v1(uuid,text,uuid,text)',
  'app_private.hermes_rule_category_warnings_v1(jsonb,text,text)','app_private.hermes_company_rules_room_v1(uuid,integer,integer)',
  'app_private.hermes_company_rule_json_v1(app_private.hermes_company_rules)','app_private.hermes_learning_rules_precheck_v1(uuid,uuid[])',
  'app_private.hermes_learning_propose_step_v1(jsonb,text,uuid,jsonb,jsonb,text)']::regprocedure[];
  v_rpcs regprocedure[]:=ARRAY['public.hermes_company_rules_v1(uuid)','public.hermes_company_rules_review_v1(jsonb)',
  'public.hermes_company_rule_stop_v1(jsonb)','public.hermes_company_rule_create_v1(jsonb)']::regprocedure[];
  v_secret text:='ghp_'||repeat('Ab1',10);
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='app_private.hermes_company_rules'::regclass)
    OR EXISTS(SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role','hermes_store_executor','hermes_learning_ingest']) r(role_name)
      WHERE has_table_privilege(r.role_name::name,'app_private.hermes_company_rules','SELECT,INSERT,UPDATE,DELETE'))
    -- Hàm phụ: INVOKER, chủ postgres, không vai API / runtime nào và không PUBLIC được EXECUTE.
    OR (SELECT count(*) FROM pg_proc WHERE oid=ANY(v_helpers) AND NOT prosecdef AND proowner='postgres'::regrole)<>cardinality(v_helpers)
    OR EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
      WHERE (p.oid=ANY(v_helpers) OR p.oid='app_private.hermes_company_rules_guard_v1()'::regprocedure) AND a.grantee<>p.proowner)
    -- RPC mới: DEFINER, chủ postgres, chỉ authenticated (+ chủ hàm).
    OR (SELECT count(*) FROM pg_proc WHERE oid=ANY(v_rpcs) AND prosecdef AND proowner='postgres'::regrole)<>4
    OR EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
      WHERE p.oid=ANY(v_rpcs) AND a.grantee NOT IN (p.proowner,'authenticated'::regrole))
    OR EXISTS(SELECT 1 FROM unnest(v_rpcs) f WHERE NOT has_function_privilege('authenticated',f,'EXECUTE'))
    -- Bước trang: DEFINER, vỏ vẫn gắn OID, chỉ authenticated.
    OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='app_private.hermes_learning_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text)'::regprocedure AND prosecdef)
    OR NOT EXISTS(SELECT 1 FROM pg_depend WHERE classid='pg_proc'::regclass
      AND objid='public.hermes_learning_action_v1(jsonb,text,text,uuid,jsonb,jsonb,text)'::regprocedure
      AND refobjid='app_private.hermes_learning_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text)'::regprocedure)
    OR has_function_privilege('anon','app_private.hermes_learning_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text)','EXECUTE')
    OR has_function_privilege('service_role','app_private.hermes_learning_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text)','EXECUTE')
    OR has_function_privilege('authenticated','app_private.hermes_learning_apply_v1(uuid,uuid,uuid[],text,text,uuid,text)','EXECUTE')
    OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='app_private.hermes_company_rules'::regclass AND tgname='hermes_company_rules_guard'
      AND NOT tgisinternal AND tgenabled='O')
    OR (SELECT count(*) FROM app_private.hermes_capabilities WHERE capability='assistant.learning_propose' AND mode='action')<>1
    OR EXISTS(SELECT 1 FROM app_private.hermes_action_policies WHERE action='learning.propose' OR capability='assistant.learning_propose')
    -- Làm sạch: che token, ký tự điều khiển, lặp lại không đổi; cụm hợp lệ / sai.
    OR app_private.hermes_rule_text_clean_v1('mật khẩu: abc '||v_secret)<>'mật khẩu: [đã che] [khoá đã che]'
    OR app_private.hermes_rule_text_clean_v1(app_private.hermes_rule_text_clean_v1('mật khẩu: abc '||v_secret))<>'mật khẩu: [đã che] [khoá đã che]'
    OR app_private.hermes_rule_text_clean_v1(' a'||chr(10)||chr(9)||'b'||chr(8203)||'c ')<>'a bc'
    -- Lớp vô hình: cô lập chiều, thẻ Unicode, chọn biến thể, chú thích liên dòng; nhãn biến môi trường HOA.
    OR app_private.hermes_rule_text_clean_v1('a'||chr(8294)||chr(917569)||'b'||chr(65039)||chr(65529)||'c')<>'abc'
    OR app_private.hermes_rule_text_clean_v1('PGPASSWORD='||repeat('x7',4))<>'PGPASSWORD=[đã che]'
    -- Điểm bất động + chốt nhìn qua dấu cách: dạng markdown / "là :" ra đúng dạng; hai nhãn liền nhau qua dấu phẩy không cách.
    OR app_private.hermes_rule_text_clean_v1('**Mật khẩu wifi:** '||repeat('x7',4))<>'**Mật khẩu wifi:** [đã che]'
    OR app_private.hermes_rule_text_clean_v1('Mật khẩu wifi là : '||repeat('x7',4))<>'Mật khẩu wifi là : [đã che]'
    OR app_private.hermes_rule_text_clean_v1('DB_PASSWORD=x7,mã khoá: '||repeat('7',8))<>'DB_PASSWORD=[đã che],mã khoá: [đã che]'
    OR app_private.hermes_rule_phrase_v1('"Máy Giặt Hư."') IS DISTINCT FROM 'máy giặt hư'
    OR app_private.hermes_rule_phrase_v1('một') IS NOT NULL OR app_private.hermes_rule_phrase_v1('a, b c') IS NOT NULL THEN
    RAISE EXCEPTION 'hermes_learning_company_rules_check_failed'; END IF;
END $check$;

COMMIT;
NOTIFY pgrst,'reload schema';
