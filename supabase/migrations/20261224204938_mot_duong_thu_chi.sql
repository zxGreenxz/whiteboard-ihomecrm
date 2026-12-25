-- =============================================================================
-- MỘT ĐƯỜNG THU CHI (25/12/2026): mỗi thao tác tiền có đúng MỘT hàm xử lý.
--
-- VÌ SAO
--   Cùng một việc "chi tiền" đang có nhiều cửa: Duyệt và chi, Ghi sổ phiếu đã duyệt, trang Đóng phí,
--   Trả lương. Cùng một việc "huỷ" có tám cửa, mỗi trang chỉ huỷ được phiếu của mình: phiếu lương phải
--   sang trang Lương, phiếu bỏ cọc sang hồ sơ thanh lý. Người giữ sổ đã chi tiền thật rồi mà phiếu vẫn
--   phải chờ duyệt.
--
-- LÀM GÌ
--   1. Bốn lõi dùng chung: Chi, Hoàn tác, Huỷ, Hỏi nút. Trang Thu chi là trang gốc, trang khác gọi cùng lõi.
--      Các RPC cũ còn được web đang chạy gọi thì thành vỏ mỏng quanh lõi.
--   2. Phiếu chi còn hai trạng thái: Chưa chi (sổ để trống) và Đã chi (đã vào sổ, có ảnh).
--   3. Vượt mức không chặn: phiếu vẫn ghi đủ, kèm cảnh báo cho người chi và báo cho chủ công ty.
--   4. Huỷ phiếu ở Thu chi thì hồ sơ gốc đổi theo (bảng lương về chưa trả, cặp bỏ cọc, quyết toán…).
--
-- CÔNG TẮC `thu_chi.mot_duong.v1`, tạo ở OFF. OFF: phiếu sinh như trước, Chi phiếu chờ vẫn đòi quyền duyệt.
--   Chín cửa cũ (Duyệt và chi, Ghi sổ, Hoàn tác, Huỷ) khi OFF chạy ĐÚNG thân cũ, giữ ở app_private.cu_<tên>. Hai chỗ dùng
--   chung nới hơn trước ngay cả khi OFF: ảnh đã gắn một phiếu dùng lại được cho phiếu khác, và người có quyền duyệt chi được
--   từ sổ khác với sổ ghi trên phiếu (tiền trừ đúng sổ đã chọn).
--   ON: luật mới. Lõi và RPC mới có mặt ở cả hai chế độ, web không phải hỏi công tắc.
--
-- THỨ TỰ: chạy SAU migration «lợi nhuận tính theo tháng phát sinh» (nó tạo hàm hỏi tháng đã chốt mà lõi Chi và Hoàn tác
--   dùng), chạy TRƯỚC migration «Hermes và Copilot theo cửa Chi mới».
--
-- AN TOÀN CHẠY LẠI: hàm mới CREATE OR REPLACE; hàm cũ vá có ghim md5 trước và sau, thân lạ thì dừng.
-- LÙI: đặt công tắc về OFF thì web bản cũ và Hermes chạy lại luật cũ ngay, không phải gỡ hàm. Web bản mới luôn gọi thu_chi_*,
--   nên muốn trở lại hẳn như trước thì lùi cả bản web.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

DO $kiem_truoc$
BEGIN
  IF to_regprocedure('app_private.ie_touches_old_closed_profit_v1(public.income_expenses, boolean)') IS NULL THEN
    RAISE EXCEPTION 'Phải chạy migration lợi nhuận theo tháng phát sinh trước: thiếu ie_touches_old_closed_profit_v1' USING ERRCODE = '55000';
  END IF;
END
$kiem_truoc$;

INSERT INTO app_private.server_feature_flags (feature_key, domain, risk_class, mode, reason)
VALUES ('thu_chi.mot_duong.v1', 'income_expense', 'MONEY', 'OFF',
        'Một đường thu chi: Chưa chi / Đã chi, vượt mức chỉ cảnh báo (chủ chốt 25/12/2026)')
ON CONFLICT (feature_key) DO NOTHING;

-- 0. GIỮ THÂN CŨ. Chín cửa dưới đây được viết lại ở phần sau; công tắc tắt thì chúng chạy lại đúng thân cũ, nên phải chép thân
--    cũ sang app_private.cu_<tên> trước. Ghim md5 cả thân cũ lẫn thân mới: có bản sửa nóng nào khác thì DỪNG, không đè mất.
--    Bỏ chín hàm cu_ này khi luật mới đã chạy ổn.
DO $giu_cua_cu$
DECLARE
  r record; v_oid oid; v_md5 text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('approve_and_post_income_expense_v2', 'jsonb', '342cdd182fd1687abd0290e3cd0f72e3', '5674241179718795dd5198326fe69a19'),
    ('post_approved_income_expense_v2', 'jsonb', 'c4a559f8572fba51044b15d22106a96a', '7f8485d5fe57db7e5ebbc3798f4cfc57'),
    ('reverse_posted_income_expense_v2', 'uuid, uuid, date, text, text', '45605e5347aabdc3ddb81721e6deb15e', 'e7e29f66135a260e91b1b4c87bb2ed29'),
    ('cancel_income_expense_flex_v1', 'uuid, text, bigint, bigint', '6b37f28d9e12608939da0728fad16e63', '818d7f3412c18b9357ac89dba1c85f44'),
    ('ie_compat_cancel_v2', 'uuid[], text', '2f6580707a607f6b557124bb9265fdf3', '5a35ac056c3342df8fd47278b3c53e3a'),
    ('cancel_unposted_income_expense_v2', 'uuid, bigint, bigint, text, text', 'ada77ccb7880ccd1b731fc6b5809e806', '733812254fc3c27e707890f41d8cf106'),
    ('cancel_income_expense_v1', 'uuid, text', 'cbc7d5f8595199ade1b6b4b15fd4f6f7', '680d8d435a59d18bcae3e870bde962b0'),
    ('cancel_utility_bill', 'uuid', '7b7d8336ab9e139d3b3c7fc56cdb860b', 'd5683abbcc38bd76a1b3dc5d01f3c394'),
    ('cancel_period_fee', 'uuid', 'd9228fba39493947c2114647eba1dfb3', '18e6b4a9f957d567159e7a2573126377')
  ) AS t(ten, tham_so, md5_cu, md5_moi) LOOP
    v_oid := pg_catalog.to_regprocedure(format('public.%I(%s)', r.ten, r.tham_so));
    IF v_oid IS NULL THEN RAISE EXCEPTION 'Thiếu hàm public.%', r.ten USING ERRCODE = '55000'; END IF;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    IF pg_catalog.to_regprocedure(format('app_private.%I(%s)', 'cu_' || r.ten, r.tham_so)) IS NOT NULL THEN
      IF v_md5 NOT IN (r.md5_cu, r.md5_moi) THEN
        RAISE EXCEPTION 'Thân public.% vừa có bản khác (%) — rà lại, không đè', r.ten, v_md5 USING ERRCODE = '55000';
      END IF;
      CONTINUE;
    END IF;
    IF v_md5 <> r.md5_cu THEN
      RAISE EXCEPTION 'Thân public.% không phải bản đã rà (đang có %, chờ %) — lấy lại định nghĩa rồi rà lại, không đè', r.ten, v_md5, r.md5_cu USING ERRCODE = '55000';
    END IF;
    EXECUTE replace(pg_catalog.pg_get_functiondef(v_oid), 'FUNCTION public.' || r.ten || '(', 'FUNCTION app_private.cu_' || r.ten || '(');
    EXECUTE format('REVOKE ALL ON FUNCTION app_private.%I(%s) FROM PUBLIC, anon, authenticated, service_role', 'cu_' || r.ten, r.tham_so);
  END LOOP;
END
$giu_cua_cu$;

-- ---------------------------------------------------------------------------
-- 1. HÀM PHỤ DÙNG CHUNG
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.thu_chi_mot_duong_v1(p_org uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
  SELECT p_org IS NOT NULL
     AND app_private.evaluate_feature_route('thu_chi.mot_duong.v1', p_org) = 'CANONICAL';
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_mot_duong_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Cửa cũ hỏi: phiếu này thuộc công ty còn tắt công tắc thì chạy thân cũ.
CREATE OR REPLACE FUNCTION app_private.thu_chi_theo_luat_cu_v1(p_ids uuid[])
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.income_expenses ie
                  WHERE ie.id = ANY (COALESCE(p_ids, '{}')) AND NOT app_private.thu_chi_mot_duong_v1(ie.organization_id));
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_theo_luat_cu_v1(uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- Người bấm: phải đăng nhập và đang là thành viên của công ty giữ phiếu.
CREATE OR REPLACE FUNCTION app_private.thu_chi_nguoi_bam_v1(p_org uuid)
 RETURNS TABLE(user_id uuid, membership_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_mid uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Bạn chưa đăng nhập.' USING ERRCODE = '42501';
  END IF;
  SELECT m.id INTO v_mid
    FROM public.organization_memberships m
   WHERE m.user_id = v_uid
     AND m.organization_id = p_org
     AND m.status = 'ACTIVE'
     AND COALESCE(m.valid_from, '-infinity'::timestamptz) <= now()
     AND (m.valid_to IS NULL OR m.valid_to > now())
   ORDER BY m.valid_from DESC
   LIMIT 1;
  IF v_mid IS NULL THEN
    RAISE EXCEPTION 'Bạn không còn là thành viên của công ty này.' USING ERRCODE = '42501';
  END IF;
  user_id := v_uid;
  membership_id := v_mid;
  RETURN NEXT;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_nguoi_bam_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Người này có đang GIỮ sổ THẬT này không. Cùng luật với assert_cashbook_access_v2(…,'CUSTODIAN',…), chỉ trả
-- lời có hay không để màn hình và luật sinh phiếu dùng được.
CREATE OR REPLACE FUNCTION app_private.thu_chi_giu_so_v1(p_org uuid, p_account uuid, p_actor uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.accounts a
      JOIN public.organization_memberships m
        ON m.organization_id = a.organization_id AND m.user_id = p_actor AND m.status = 'ACTIVE'
       AND COALESCE(m.valid_from, '-infinity'::timestamptz) <= now()
       AND (m.valid_to IS NULL OR m.valid_to > now())
      JOIN public.cashbook_possession_bindings b
        ON b.organization_id = a.organization_id AND b.cashbook_id = a.id AND b.membership_id = m.id
       AND b.possession_kind = 'CUSTODIAN'
       AND b.valid_from <= now() AND (b.valid_to IS NULL OR b.valid_to > now())
     WHERE a.id = p_account AND a.organization_id = p_org
       AND a.deleted_at IS NULL AND NOT a.is_virtual
       AND NOT app_private.finance_v2_has_covering_deny(p_org, m.id, a.id,
             ARRAY['cashbooks.post','income_expenses.create','income_expenses.reverse','income_expenses.cancel']));
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_giu_so_v1(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Tên gọi của phiếu trong câu báo: mã phiếu, không có mã thì tên phiếu.
CREATE OR REPLACE FUNCTION app_private.thu_chi_ten_phieu_v1(p_code text, p_name text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT COALESCE(NULLIF(btrim(p_code), ''), '«' || left(COALESCE(NULLIF(btrim(p_name), ''), 'phiếu chưa có mã'), 60) || '»');
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_ten_phieu_v1(text, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.thu_chi_tien_v1(p_amount numeric)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT replace(to_char(COALESCE(round(p_amount), 0), 'FM999G999G999G999G990'), ',', '.') || 'đ';
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_tien_v1(numeric) FROM PUBLIC, anon, authenticated, service_role;

-- Bút toán còn sống của một phiếu: đã ghi sổ và chưa bị đảo.
CREATE OR REPLACE FUNCTION app_private.thu_chi_but_toan_song_v1(p_voucher uuid)
 RETURNS public.income_expense_postings
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT p.*
    FROM public.income_expense_postings p
   WHERE p.voucher_id = p_voucher
     AND p.event_kind = 'POSTING'
     AND NOT EXISTS (SELECT 1 FROM public.income_expense_postings r WHERE r.voucher_id = p_voucher AND r.reversal_of_id = p.id)
   ORDER BY p.posting_generation DESC, p.created_at DESC
   LIMIT 1;
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_but_toan_song_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Phiếu đã có ảnh chưa: ảnh đính trên phiếu, hoặc ảnh từng gắn vào lần chi trước.
CREATE OR REPLACE FUNCTION app_private.thu_chi_co_anh_v1(p_voucher uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (
      SELECT 1 FROM public.income_expenses ie
       CROSS JOIN LATERAL jsonb_array_elements_text(
         CASE WHEN jsonb_typeof(ie.attachments) = 'array' THEN ie.attachments ELSE '[]'::jsonb END) u(url)
       WHERE ie.id = p_voucher AND btrim(u.url) <> '')
    OR EXISTS (
      SELECT 1 FROM public.income_expense_posting_evidence e
        JOIN public.income_expense_postings p ON p.id = e.posting_id
       WHERE p.voucher_id = p_voucher AND p.event_kind = 'POSTING');
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_co_anh_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Gom ảnh dùng cho MỘT lần chi.
--   Có p_evidence: đúng các chứng từ đó. Chứng từ đã dùng cho lần chi trước vẫn dùng lại được, miễn người
--   bấm là người tải ảnh hoặc xem được phiếu đang giữ ảnh.
--   Không có p_evidence: nhận mọi ảnh đang đính trên phiếu, rồi tới ảnh của lần chi trước.
-- Trả mảng rỗng khi không có ảnh nào dùng được; câu báo do người gọi quyết.
CREATE OR REPLACE FUNCTION app_private.thu_chi_gom_anh_v1(p_voucher uuid, p_evidence uuid[], p_actor uuid)
 RETURNS uuid[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ie   public.income_expenses;
  v_ids  uuid[] := '{}';
  v_nhan jsonb;
  v_sai  integer;
BEGIN
  SELECT * INTO v_ie FROM public.income_expenses WHERE id = p_voucher;
  IF NOT FOUND THEN RETURN v_ids; END IF;

  IF COALESCE(array_length(p_evidence, 1), 0) > 0 THEN
    SELECT array_agg(x.id ORDER BY x.thu_tu),
           count(*) FILTER (WHERE e.id IS NULL)
      INTO v_ids, v_sai
      FROM (SELECT DISTINCT ON (u.id) u.id, u.thu_tu
              FROM unnest(p_evidence) WITH ORDINALITY u(id, thu_tu) ORDER BY u.id, u.thu_tu) x
      LEFT JOIN public.finance_evidence_objects e
        ON e.id = x.id AND e.organization_id = v_ie.organization_id
       AND (e.state = 'FINALIZED'
            OR (e.state = 'ATTACHED'
                AND (e.uploader_user_id = p_actor
                     OR EXISTS (
                       SELECT 1 FROM public.income_expense_posting_evidence l
                         JOIN public.income_expense_postings p ON p.id = l.posting_id
                        WHERE l.evidence_id = e.id
                          AND (p.voucher_id = p_voucher OR app_private.ie_supplement_can_read_v1(p.voucher_id))))));
    IF v_sai > 0 THEN
      RAISE EXCEPTION 'Ảnh chứng từ chưa tải xong hoặc không dùng được. Tải lại ảnh rồi bấm Chi.' USING ERRCODE = '55000';
    END IF;
    RETURN COALESCE(v_ids, '{}');
  END IF;

  -- Ảnh đính trên phiếu: hàm sẵn có lo phần nhận ảnh mới và chặn mượn ảnh công ty khác.
  v_nhan := public.adopt_voucher_attachments_as_evidence_v2(p_voucher);
  SELECT COALESCE(array_agg(e.value::uuid), '{}') INTO v_ids
    FROM jsonb_array_elements_text(COALESCE(v_nhan->'evidence_ids', '[]'::jsonb)) e(value);
  -- Ảnh đã dùng cho lần chi trước (ATTACHED) không bị bỏ: chi lại sau khi hoàn tác không bắt chụp lại.
  SELECT v_ids || COALESCE(array_agg(DISTINCT e.id), '{}') INTO v_ids
    FROM jsonb_array_elements(COALESCE(v_nhan->'skipped', '[]'::jsonb)) s(value)
    CROSS JOIN LATERAL (
      SELECT split_part(substring(s.value->>'url' FROM '/storage/v1/object/public/(.*)$'), '?', 1) AS duong) d
    JOIN public.finance_evidence_objects e
      ON e.organization_id = v_ie.organization_id
     AND e.bucket_id = split_part(d.duong, '/', 1)
     AND e.object_name = substring(d.duong FROM length(split_part(d.duong, '/', 1)) + 2)
     AND e.state = 'ATTACHED'
   WHERE s.value->>'reason' = 'ATTACHED';
  IF COALESCE(array_length(v_ids, 1), 0) = 0 THEN
    SELECT COALESCE(array_agg(DISTINCT l.evidence_id), '{}') INTO v_ids
      FROM public.income_expense_posting_evidence l
      JOIN public.income_expense_postings p ON p.id = l.posting_id
      JOIN public.finance_evidence_objects e ON e.id = l.evidence_id AND e.state = 'ATTACHED'
     WHERE p.voucher_id = p_voucher AND p.event_kind = 'POSTING';
  END IF;
  RETURN v_ids;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_gom_anh_v1(uuid, uuid[], uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Mã lần bấm và lý do: kiểm một chỗ, báo bằng tiếng Việt thay cho lỗi ràng buộc của bảng.
CREATE OR REPLACE FUNCTION app_private.thu_chi_ma_lan_bam_v1(p_key text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_key text := btrim(COALESCE(p_key, ''));
BEGIN
  IF v_key = '' THEN
    RAISE EXCEPTION 'Thiếu mã lần bấm.' USING ERRCODE = '22023';
  END IF;
  -- Chừa chỗ cho đuôi «:reversal», «:chi» trong giới hạn 200 ký tự của bảng thao tác.
  IF v_key !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,179}$' THEN
    RAISE EXCEPTION 'Mã lần bấm không hợp lệ. Tải lại trang rồi bấm lại.' USING ERRCODE = '22023';
  END IF;
  RETURN v_key;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_ma_lan_bam_v1(text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.thu_chi_ly_do_v1(p_reason text, p_viec text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_ly_do text := btrim(COALESCE(p_reason, ''));
BEGIN
  IF char_length(v_ly_do) < 8 THEN
    RAISE EXCEPTION 'Phải ghi lý do %, ít nhất 8 ký tự, để còn đối soát về sau.', p_viec USING ERRCODE = '22023';
  END IF;
  IF char_length(v_ly_do) > 1000 THEN
    RAISE EXCEPTION 'Lý do dài quá 1.000 ký tự. Ghi ngắn lại.' USING ERRCODE = '22023';
  END IF;
  RETURN v_ly_do;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_ly_do_v1(text, text) FROM PUBLIC, anon, authenticated, service_role;

-- Mở một lần bấm. Cùng mã mà nội dung khác thì báo người dùng tải lại, không để lọt câu tiếng Anh của hàm nền.
CREATE OR REPLACE FUNCTION app_private.thu_chi_mo_lan_bam_v1(
  p_org uuid, p_operation text, p_voucher uuid, p_actor uuid, p_membership uuid, p_key text, p_hash text, p_xin_ghi boolean)
 RETURNS app_private.canonical_write_operations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
DECLARE
  v_cu app_private.canonical_write_operations;
BEGIN
  SELECT * INTO v_cu FROM app_private.canonical_write_operations o
   WHERE o.organization_id = p_org AND o.operation = p_operation AND o.subject_scope = p_voucher::text
     AND o.actor_id = p_actor AND o.idempotency_key = p_key;
  IF FOUND AND v_cu.payload_hash IS DISTINCT FROM p_hash THEN
    RAISE EXCEPTION 'Lần bấm này đã gửi với nội dung khác. Tải lại trang rồi bấm lại.' USING ERRCODE = '23505';
  END IF;
  RETURN app_private.finance_v2_begin_canonical_op(p_org, p_operation, p_voucher::text, p_actor, p_membership, p_key, p_hash,
           CASE WHEN p_xin_ghi THEN p_voucher END);
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_mo_lan_bam_v1(uuid, text, uuid, uuid, uuid, text, text, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- Khoá một phiếu để Chi hoặc Hoàn tác, và trả dòng phiếu đã khoá. Người ngoài công ty hoặc không xem được phiếu nhận
-- cùng một câu «Không tìm thấy phiếu» và chưa khoá gì.
-- Thứ tự: phiếu CHI khoá phiếu rồi tới công ty; phiếu THU khoá công ty rồi tới phiếu, vì các luồng thu tiền hoá đơn và
-- cọc đều giữ công ty trước khi đụng phiếu thu.
CREATE OR REPLACE FUNCTION app_private.thu_chi_khoa_phieu_v1(p_voucher uuid)
 RETURNS public.income_expenses
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ie public.income_expenses;
BEGIN
  SELECT * INTO v_ie FROM public.income_expenses ie WHERE ie.id = p_voucher AND ie.deleted_at IS NULL;
  IF NOT FOUND OR (auth.uid() IS NOT NULL AND NOT (v_ie.organization_id = ANY (public.my_org_ids()))) THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu.' USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1 FROM app_private.thu_chi_nguoi_bam_v1(v_ie.organization_id);
  IF NOT COALESCE(app_private.ie_supplement_can_read_v1(p_voucher), false) THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu.' USING ERRCODE = 'P0002';
  END IF;
  IF v_ie.type = 'INCOME' THEN PERFORM app_private.lock_org_for_decision_v1(v_ie.organization_id); END IF;
  SELECT * INTO v_ie FROM public.income_expenses ie WHERE ie.id = p_voucher AND ie.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu.' USING ERRCODE = 'P0002';
  END IF;
  IF v_ie.type <> 'INCOME' THEN PERFORM app_private.lock_org_for_decision_v1(v_ie.organization_id); END IF;
  RETURN v_ie;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_khoa_phieu_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Khoá mọi thứ mà việc HUỶ một phiếu sẽ đụng tới, theo một thứ tự duy nhất cho cả cửa mới lẫn cửa cũ:
--   cặp bỏ cọc: hai chân theo mã phiếu, rồi công ty;
--   phiếu THU: phòng (cọc chưa có hợp đồng), đợt thu, hoá đơn, công ty, rồi phiếu;
--   phiếu CHI: phiếu, hoá đơn tiền phòng đã trừ vào lương, rồi công ty.
-- Người ngoài công ty gọi thì không khoá gì.
CREATE OR REPLACE FUNCTION app_private.thu_chi_khoa_de_huy_v1(p_voucher uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ie public.income_expenses;
  v_doi uuid[];
BEGIN
  SELECT * INTO v_ie FROM public.income_expenses ie
   WHERE ie.id = p_voucher AND ie.deleted_at IS NULL AND ie.organization_id = ANY (public.my_org_ids());
  IF NOT FOUND THEN RETURN; END IF;
  SELECT ARRAY[f.revenue_voucher_id, f.offset_voucher_id] INTO v_doi
    FROM app_private.termination_forfeit_authorizations f
   WHERE f.revenue_voucher_id = p_voucher OR f.offset_voucher_id = p_voucher LIMIT 1;
  IF FOUND THEN
    PERFORM 1 FROM public.income_expenses ie WHERE ie.id = ANY (v_doi) ORDER BY ie.id FOR UPDATE;
  ELSIF v_ie.type = 'INCOME' THEN
    IF v_ie.contract_id IS NULL AND v_ie.room_id IS NOT NULL AND public.ie_has_deposit_item(p_voucher) THEN
      PERFORM 1 FROM public.rooms rm WHERE rm.id = v_ie.room_id AND rm.organization_id = v_ie.organization_id FOR NO KEY UPDATE;
    END IF;
    IF v_ie.payment_collection_id IS NOT NULL THEN
      PERFORM 1 FROM public.invoice_payment_collections c WHERE c.id = v_ie.payment_collection_id FOR UPDATE;
      PERFORM 1 FROM public.invoices i
        WHERE i.id = (SELECT c.invoice_id FROM public.invoice_payment_collections c WHERE c.id = v_ie.payment_collection_id) FOR UPDATE;
    END IF;
  ELSE
    PERFORM 1 FROM public.income_expenses ie WHERE ie.id = p_voucher FOR UPDATE;
    IF v_ie.salary_staff_id IS NOT NULL THEN
      PERFORM 1 FROM public.invoices i
        WHERE i.id = (SELECT t.invoice_id FROM app_private.thu_chi_phieu_tru_phong_v1(p_voucher) t) FOR UPDATE;
    END IF;
  END IF;
  PERFORM app_private.lock_org_for_decision_v1(v_ie.organization_id);
  PERFORM 1 FROM public.income_expenses ie WHERE ie.id = p_voucher FOR UPDATE;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_khoa_de_huy_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 1a. CẢNH BÁO — ghi trên phiếu và báo cho chủ công ty, không bao giờ chặn
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_private.thu_chi_canh_bao (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  voucher_id      uuid NOT NULL REFERENCES public.income_expenses(id) ON DELETE CASCADE,
  posting_id      uuid NOT NULL REFERENCES public.income_expense_postings(id) ON DELETE CASCADE,
  ma              text NOT NULL CHECK (ma IN ('VUOT_MUC', 'HOA_HONG')),
  noi_dung        text NOT NULL,
  so_tien         numeric NOT NULL,
  nguoi_chi       uuid NOT NULL,
  luc             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT thu_chi_canh_bao_moi_lan_chi_mot_loai UNIQUE (posting_id, ma)
);
CREATE INDEX IF NOT EXISTS thu_chi_canh_bao_phieu_idx ON app_private.thu_chi_canh_bao (voucher_id);
CREATE INDEX IF NOT EXISTS thu_chi_canh_bao_cong_ty_idx ON app_private.thu_chi_canh_bao (organization_id, luc DESC);
ALTER TABLE app_private.thu_chi_canh_bao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.thu_chi_canh_bao FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE app_private.thu_chi_canh_bao IS
  'Cảnh báo của từng lần chi (vượt mức, hoa hồng do người khác chi). Chỉ để xem lại và báo chủ, không chặn chi.';

-- Xét một lần chi vừa vào sổ. Trả mảng [{code, text}] để màn hình báo ngay. Lỗi ở đây không được làm hỏng lần chi.
CREATE OR REPLACE FUNCTION app_private.thu_chi_ghi_canh_bao_v1(p_voucher uuid, p_posting uuid, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ie     public.income_expenses;
  v_nguon  text;
  v_quyen  boolean;
  v_nguong numeric;
  v_kq     jsonb;
  v_ly_do  text;
  v_ma     text;
  v_chu    text;
  v_so     text;
  v_ten    text;
  v_nhan   uuid[];
  v_u      uuid;
  v_dot    text := pg_current_xact_id()::text;
  v_trong  boolean;
  v_day    boolean;
  v_tb     public.notifications;
  v_n      integer;
  v_tong   numeric;
  v_nho    jsonb := COALESCE(NULLIF(current_setting('ihome.thu_chi_bao_ai', true), ''), '{}')::jsonb;
  v_o      text;
BEGIN
  SELECT * INTO v_ie FROM public.income_expenses WHERE id = p_voucher;
  IF NOT FOUND OR v_ie.type <> 'EXPENSE' THEN RETURN '[]'::jsonb; END IF;
  v_nguon := COALESCE(v_ie.system_source, '');
  IF v_nguon LIKE 'handover.%' OR v_nguon LIKE 'profit.%' OR v_nguon LIKE 'invoice.collection%' THEN RETURN '[]'::jsonb; END IF;

  -- Chủ công ty tự chi thì không phải báo ai; khoản vượt trần vẫn ghi trên phiếu. Quản lý có quyền duyệt vẫn là người
  -- chi hộ, nên vẫn báo.
  v_quyen := COALESCE(public.is_super_admin(), false)
             OR COALESCE(app_private.ie_actor_is_company_owner_v1(v_ie.organization_id, p_actor), false);
  IF v_nguon = 'contract.commission' OR v_ie.commission_kind IS NOT NULL THEN
    IF v_quyen THEN RETURN '[]'::jsonb; END IF;
    v_ma := 'HOA_HONG';
    v_chu := 'Hoa hồng do người giữ sổ chi, không phải chủ công ty.';
  ELSE
    IF app_private.spend_route_v1(v_ie.organization_id) = 'CANONICAL' THEN
      v_kq := app_private.ie_spend_decide_v1(app_private.ie_spend_facts_v1(
                v_ie.organization_id, v_ie.building_id, 'EXPENSE', 'thu_chi.chi.v1', v_ie.system_source, v_ie.account_id,
                v_ie.voucher_date, app_private.spend_lines_of_voucher_v1(p_voucher), p_voucher, false, NULL));
      v_ly_do := v_kq->>'reason';
      IF COALESCE((v_kq->>'all_switched')::boolean, false) AND v_ly_do IN ('OVER_COMMITMENT', 'NO_COMMITMENT', 'OVER_CEILING', 'NO_CEILING') THEN
        v_ma := 'VUOT_MUC';
        v_chu := upper(left(app_private.spend_reason_vi_v1(v_ly_do), 1)) || substr(app_private.spend_reason_vi_v1(v_ly_do), 2) || '.';
      END IF;
    END IF;
    IF v_ma IS NULL AND NOT v_quyen THEN
      SELECT c.threshold INTO v_nguong FROM app_private.ie_auto_approve_config c WHERE c.organization_id = v_ie.organization_id;
      IF v_nguong IS NOT NULL AND v_ie.total_amount >= v_nguong THEN
        v_ma := 'VUOT_MUC';
        v_chu := format('Khoản chi từ mức %s trở lên.', app_private.thu_chi_tien_v1(v_nguong));
      END IF;
    END IF;
  END IF;
  IF v_ma IS NULL THEN RETURN '[]'::jsonb; END IF;
  INSERT INTO app_private.thu_chi_canh_bao (organization_id, voucher_id, posting_id, ma, noi_dung, so_tien, nguoi_chi)
  VALUES (v_ie.organization_id, p_voucher, p_posting, v_ma, v_chu, v_ie.total_amount, p_actor)
  ON CONFLICT (posting_id, ma) DO NOTHING;

  -- Gửi tin hỏng thì vẫn giữ dòng cảnh báo trên phiếu.
  BEGIN
    IF NOT v_quyen THEN
      SELECT a.name INTO v_so FROM public.accounts a WHERE a.id = v_ie.account_id;
      v_ten := COALESCE(app_private.notif_actor_label_v1(p_actor), 'Một người giữ sổ');
      -- Phiếu lương và phiếu có hạng mục hạn chế: chỉ báo chủ công ty.
      -- Chi cả loạt thì danh sách người nhận của một toà chỉ tính một lần trong giao dịch.
      v_o := concat_ws(':', v_dot, p_actor, v_ie.building_id, (v_ie.salary_staff_id IS NOT NULL OR COALESCE(v_ie.has_restricted_item, false)));
      IF v_nho ? v_o THEN
        SELECT COALESCE(array_agg(x.value::uuid), '{}') INTO v_nhan FROM jsonb_array_elements_text(v_nho->v_o) x(value);
      ELSE
        v_nhan := CASE WHEN v_ie.salary_staff_id IS NOT NULL OR COALESCE(v_ie.has_restricted_item, false) THEN '{}'::uuid[]
                       ELSE app_private.ie_approver_ids_v1(v_ie.organization_id, v_ie.building_id, ARRAY[p_actor]) END;
        SELECT COALESCE(array_agg(DISTINCT x.uid), '{}') INTO v_nhan
          FROM (SELECT unnest(v_nhan) AS uid
                UNION
                SELECT m.user_id FROM public.organization_memberships m
                 WHERE m.organization_id = v_ie.organization_id AND m.status = 'ACTIVE' AND m.user_id <> p_actor
                   AND app_private.ie_actor_is_company_owner_v1(v_ie.organization_id, m.user_id)) x
         WHERE x.uid IS NOT NULL;
        PERFORM set_config('ihome.thu_chi_bao_ai', (v_nho || jsonb_build_object(v_o, to_jsonb(v_nhan)))::text, true);
      END IF;
      FOREACH v_u IN ARRAY v_nhan LOOP
        SELECT g.g_in_app, g.g_push INTO v_trong, v_day FROM app_private.notify_gate_v1(v_u, v_ie.organization_id, 'E1', v_ie.total_amount) g;
        CONTINUE WHEN NOT COALESCE(v_trong, true);
        -- Chi nhiều phiếu trong một lần bấm thì gộp thành một tin.
        SELECT * INTO v_tb FROM public.notifications n
         WHERE n.user_id = v_u AND n.metadata->>'event' = 'THU_CHI_CANH_BAO' AND n.metadata->>'batch' = v_dot LIMIT 1;
        IF NOT FOUND THEN
          INSERT INTO public.notifications (user_id, organization_id, type, channel, status, subject, content, metadata, push_state)
          VALUES (v_u, v_ie.organization_id, 'APPROVAL_RESULT', 'IN_APP', 'PENDING',
            CASE WHEN v_ma = 'HOA_HONG' THEN 'Hoa hồng vừa được chi' ELSE 'Vừa có khoản chi vượt mức' END,
            format('%s chi %s từ sổ «%s»: %s. %s', v_ten, app_private.thu_chi_tien_v1(v_ie.total_amount), COALESCE(v_so, 'không rõ'),
                   concat_ws(' ', v_ie.code, left(v_ie.name, 80)), v_chu),
            jsonb_build_object('event', 'THU_CHI_CANH_BAO', 'batch', v_dot, 'count', 1, 'amount', v_ie.total_amount,
              'voucher_ids', jsonb_build_array(p_voucher), 'code', v_ie.code, 'warning', v_ma,
              'url', '/income-expense/voucher/' || p_voucher::text, 'actor_id', p_actor),
            CASE WHEN COALESCE(v_day, true) THEN 'QUEUED' ELSE 'SKIPPED' END);
        ELSE
          v_n := COALESCE((v_tb.metadata->>'count')::integer, 1) + 1;
          v_tong := COALESCE((v_tb.metadata->>'amount')::numeric, 0) + v_ie.total_amount;
          UPDATE public.notifications n
             SET subject = 'Vừa có các khoản chi cần xem lại',
                 content = format('%s chi %s phiếu cần xem lại từ sổ «%s», tổng %s.', v_ten, v_n, COALESCE(v_so, 'không rõ'), app_private.thu_chi_tien_v1(v_tong)),
                 metadata = n.metadata || jsonb_build_object('count', v_n, 'amount', v_tong, 'url', '/income-expense',
                              'voucher_ids', (n.metadata->'voucher_ids') || to_jsonb(p_voucher))
           WHERE n.id = v_tb.id;
        END IF;
      END LOOP;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'thu_chi_ghi_canh_bao_v1: không gửi được tin về phiếu %: % %', p_voucher, SQLSTATE, SQLERRM;
  END;
  RETURN jsonb_build_array(jsonb_build_object('code', v_ma, 'text', v_chu));
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'thu_chi_ghi_canh_bao_v1: bỏ qua cảnh báo của phiếu %: % %', p_voucher, SQLSTATE, SQLERRM;
  RETURN '[]'::jsonb;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_ghi_canh_bao_v1(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 1b. TRA CỨU PHIẾU LƯƠNG: trả cho kỳ nào, đã trừ tiền phòng bằng phiếu thu nào
-- ---------------------------------------------------------------------------

-- Dấu payout_voucher_id trên bảng lương chỉ giữ MỘT phiếu mới nhất, trong khi một kỳ có thể trả nhiều lần. Nguồn
-- đúng là dòng thao tác trả lương (mỗi lần trả một dòng, ghi rõ nhân viên và kỳ); hai cách còn lại là cho phiếu cũ.
CREATE OR REPLACE FUNCTION app_private.thu_chi_ky_luong_v1(p_voucher uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT COALESCE(
    (SELECT sm.id
       FROM app_private.canonical_write_operations o
       JOIN public.salary_monthly sm
         ON sm.staff_id::text = split_part(o.subject_scope, '|', 1)
        AND sm.period_month::text = split_part(o.subject_scope, '|', 2)
      WHERE o.organization_id = ie.organization_id AND o.operation = 'salary.payout.v1' AND o.subject_id = ie.id
      LIMIT 1),
    (SELECT sm.id FROM public.salary_monthly sm WHERE sm.payout_voucher_id = ie.id LIMIT 1),
    (SELECT sm.id
       FROM public.salary_monthly sm
      WHERE sm.staff_id = ie.salary_staff_id
        AND sm.period_month <= date_trunc('month', ie.voucher_date)::date
      ORDER BY sm.period_month DESC
      LIMIT 1))
    FROM public.income_expenses ie
   WHERE ie.id = p_voucher AND ie.salary_staff_id IS NOT NULL;
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_ky_luong_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Phiếu thu tiền phòng lập cùng lúc với phiếu lương (còn sống).
CREATE OR REPLACE FUNCTION app_private.thu_chi_phieu_tru_phong_v1(p_salary uuid)
 RETURNS TABLE(id uuid, payment_id uuid, invoice_id uuid, so_tien numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT thu.id, p.id, COALESCE(p.invoice_id, thu.invoice_id), thu.total_amount
    FROM public.income_expenses luong
    JOIN app_private.canonical_write_operations o
      ON o.organization_id = luong.organization_id AND o.operation = 'salary.payout.v1' AND o.subject_id = luong.id
    JOIN public.income_expenses thu
      ON thu.id = (o.response_payload #>> '{rent_offset,result,voucher_id}')::uuid
     AND thu.organization_id = luong.organization_id
    LEFT JOIN public.payments p ON p.id = (o.response_payload #>> '{rent_offset,result,payment_id}')::uuid
   WHERE luong.id = p_salary AND luong.salary_staff_id IS NOT NULL
     AND thu.deleted_at IS NULL AND thu.approval_status <> 'CANCELLED'
   LIMIT 1;
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_phieu_tru_phong_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Chiều ngược lại: phiếu thu này là phần tiền phòng trừ vào phiếu lương nào.
CREATE OR REPLACE FUNCTION app_private.thu_chi_luong_cua_phieu_tru_phong_v1(p_receipt uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT o.subject_id
    FROM public.income_expenses thu
    JOIN app_private.canonical_write_operations o
      ON o.organization_id = thu.organization_id AND o.operation = 'salary.payout.v1'
     AND o.response_payload #>> '{rent_offset,result,voucher_id}' = thu.id::text
   WHERE thu.id = p_receipt
   LIMIT 1;
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_luong_cua_phieu_tru_phong_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Phiếu có luồng sở hữu chỉ được đổi các cột vòng đời; sổ quỹ không nằm trong số đó. Hai lúc sổ được đổi: bấm Chi
-- (sổ phải đúng là sổ của bút toán vừa ghi) và hoàn tác (sổ về trống). Phiếu THU chỉ được nhận sổ một lần, khi đang để
-- trống sổ mà vào sổ. Ngoài các cột lõi Chi ghi, không cột nào đổi.
CREATE OR REPLACE FUNCTION app_private.thu_chi_doi_so_hop_le_v1(p_old public.income_expenses, p_new public.income_expenses)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT p_old.type = p_new.type
     AND (p_old.type = 'EXPENSE' OR (p_old.type = 'INCOME' AND p_old.account_id IS NULL AND p_new.account_id IS NOT NULL))
     AND (to_jsonb(p_old) - x.cot) IS NOT DISTINCT FROM (to_jsonb(p_new) - x.cot)
     AND CASE
           WHEN p_new.account_id IS NULL THEN
             p_new.approval_status = 'UNAPPROVED' AND p_new.posting_status = 'UNPOSTED' AND p_new.active_posting_id_v2 IS NULL
           ELSE
             p_new.approval_status = 'APPROVED' AND p_new.posting_status = 'POSTED'
             AND EXISTS (
               SELECT 1 FROM public.income_expense_postings p
                WHERE p.id = p_new.active_posting_id_v2 AND p.voucher_id = p_old.id
                  AND p.event_kind = 'POSTING' AND p.account_id = p_new.account_id
                  AND NOT EXISTS (SELECT 1 FROM public.income_expense_postings r WHERE r.voucher_id = p_old.id AND r.reversal_of_id = p.id))
         END
    FROM (SELECT ARRAY['account_id','approval_status','approved_by','approved_at','approval_version','review_state',
                       'review_version','posting_status','posting_mode','posting_version','active_posting_id_v2',
                       'posting_id','posted_at_v2','reversed_by_posting_id','updated_at'] AS cot) x;
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_doi_so_hop_le_v1(public.income_expenses, public.income_expenses) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 1c. LUẬT CỦA BA NÚT: Chi, Hoàn tác, Huỷ
--   Nút trên màn hình và hàm ghi hỏi CÙNG các hàm dưới đây, nên nút sáng thì bấm được, nút mờ thì câu lý do đúng
--   là câu máy chủ sẽ báo.
-- ---------------------------------------------------------------------------

-- Người bấm trong công ty này: vai trò, các sổ thật đang giữ, quyền trên từng toà. Tính một lần cho cả trang phiếu.
CREATE OR REPLACE FUNCTION app_private.thu_chi_ho_so_nguoi_v1(p_org uuid, p_buildings uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_uid   uuid := auth.uid();
  v_quyen jsonb := '{}'::jsonb;
  v_b     uuid;
  v_so    jsonb;
BEGIN
  FOR v_b IN SELECT DISTINCT b.id FROM unnest(p_buildings) b(id) LOOP
    v_quyen := v_quyen || jsonb_build_object(COALESCE(v_b::text, '-'), (
      SELECT jsonb_object_agg(k.loai, CASE WHEN v_b IS NULL
               THEN COALESCE((SELECT s.org_wide FROM app_private.authorized_scope_v3(k.khoa, p_org) s), false)
               ELSE COALESCE(app_private.can_v3(k.khoa, v_b, NULL), false) END)
        FROM (VALUES ('duyet', 'income_expenses.approve'), ('huy', 'income_expenses.cancel'),
                     ('dao', 'income_expenses.reverse')) k(loai, khoa)));
  END LOOP;
  SELECT COALESCE(jsonb_agg(DISTINCT b.cashbook_id), '[]'::jsonb) INTO v_so
    FROM public.organization_memberships m
    JOIN public.cashbook_possession_bindings b
      ON b.organization_id = m.organization_id AND b.membership_id = m.id AND b.possession_kind = 'CUSTODIAN'
     AND b.valid_from <= now() AND (b.valid_to IS NULL OR b.valid_to > now())
   WHERE m.organization_id = p_org AND m.user_id = v_uid AND m.status = 'ACTIVE'
     AND app_private.thu_chi_giu_so_v1(p_org, b.cashbook_id, v_uid);
  RETURN jsonb_build_object(
    'nguoi', v_uid,
    'super', COALESCE(public.is_super_admin(), false),
    'admin', COALESCE(public.is_admin(), false),
    'chu', COALESCE(app_private.is_org_owner_v1(p_org, v_uid), false),
    'han_che', COALESCE(public.can_view_restricted_ie(), false),
    'mot_duong', app_private.thu_chi_mot_duong_v1(p_org),
    'chuan_ke_toan', COALESCE(app_private.ie_accounting_strict_v1(p_org), false),
    'so', v_so,
    'quyen', v_quyen);
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_ho_so_nguoi_v1(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.thu_chi_co_quyen_v1(p_nguoi jsonb, p_building uuid, p_loai text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT COALESCE((p_nguoi->>'super')::boolean, false)
      OR COALESCE((p_nguoi #>> ARRAY['quyen', COALESCE(p_building::text, '-'), p_loai])::boolean, false);
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_co_quyen_v1(jsonb, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- Trạng thái theo cách người dùng gọi.
CREATE OR REPLACE FUNCTION app_private.thu_chi_trang_thai_v1(p_ie public.income_expenses)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE
    WHEN p_ie.deleted_at IS NOT NULL OR p_ie.approval_status = 'CANCELLED' THEN 'DA_HUY'
    -- Có bút toán sống thì tiền đang nằm trong một sổ thật, dù cột cách ghi sổ của phiếu cũ ghi «không tiền mặt»
    -- (phiếu cọc tạo trước tháng 9/2026).
    WHEN p_ie.posting_status = 'POSTED' AND p_ie.active_posting_id_v2 IS NOT NULL THEN CASE WHEN p_ie.type = 'EXPENSE' THEN 'DA_CHI' ELSE 'DA_THU' END
    WHEN COALESCE(p_ie.posting_mode, 'CASHBOOK') <> 'CASHBOOK' OR p_ie.posting_status = 'NOT_APPLICABLE' THEN 'GHI_NHAN'
    WHEN p_ie.posting_status = 'POSTED' THEN CASE WHEN p_ie.type = 'EXPENSE' THEN 'DA_CHI' ELSE 'DA_THU' END
    ELSE CASE WHEN p_ie.type = 'EXPENSE' THEN 'CHUA_CHI' ELSE 'CHO_THU' END END;
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_trang_thai_v1(public.income_expenses) FROM PUBLIC, anon, authenticated, service_role;

-- Vì sao phiếu này không đổi được theo thời gian: sổ đã chốt, đang trong phiên bàn giao, tháng đã chốt lợi nhuận.
CREATE OR REPLACE FUNCTION app_private.thu_chi_khoa_ky_v1(p_ie public.income_expenses, p_action text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_thang date;
  v_cau   text;
BEGIN
  BEGIN
    PERFORM app_private.assert_period_open_for_edit_v1(p_ie.id, p_action);
  EXCEPTION WHEN raise_exception THEN
    RETURN regexp_replace(SQLERRM, '^\[[A-Z_]+\]\s*', '');
  END;
  -- Công tắc tắt thì hàm trên so theo ngày phiếu, còn bút toán đảo vẫn ghi vào ngày ghi sổ.
  SELECT format('Sổ «%s» đã chốt tới ngày %s, không %s được nữa.', a.name, to_char(app_private.cashbook_closed_through_v1(a.id), 'DD/MM/YYYY'), p_action)
    INTO v_cau
    FROM public.income_expense_postings p JOIN public.accounts a ON a.id = p.account_id
   WHERE p.id = (app_private.thu_chi_but_toan_song_v1(p_ie.id)).id AND p.posted_on <= app_private.cashbook_closed_through_v1(a.id);
  IF v_cau IS NOT NULL THEN RETURN v_cau; END IF;
  v_thang := app_private.ie_profit_period_locked_month_v1(p_ie, true);
  IF v_thang IS NOT NULL THEN
    RETURN format('Tháng %s của toà %s đã chốt lợi nhuận, không %s được. Nhờ chủ công ty mở khoá tháng.',
      to_char(v_thang, 'MM/YYYY'), COALESCE((SELECT b.name FROM public.buildings b WHERE b.id = p_ie.building_id), '(không rõ)'), p_action);
  END IF;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_khoa_ky_v1(public.income_expenses, text) FROM PUBLIC, anon, authenticated, service_role;

-- Phiếu CHƯA CHI rơi vào tháng đã chốt lợi nhuận theo luật cũ (trước 12/2026): ở đó phiếu chưa chi chưa được tính, chi là
-- làm đổi số đã chia. Trả câu lý do, không vướng thì NULL. Xét như thể phiếu đã chi.
CREATE OR REPLACE FUNCTION app_private.thu_chi_thang_da_chot_v1(p_ie public.income_expenses, p_viec text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_thu public.income_expenses := p_ie;
BEGIN
  v_thu.approval_status := 'APPROVED';
  IF NOT app_private.ie_touches_old_closed_profit_v1(v_thu, false) THEN RETURN NULL; END IF;
  RETURN format('Tháng %s của toà %s đã chốt lợi nhuận, không %s được. Nhờ chủ công ty mở khoá tháng.',
    to_char(COALESCE(app_private.ie_profit_period_locked_month_v1(v_thu, false), p_ie.voucher_date), 'MM/YYYY'),
    COALESCE((SELECT b.name FROM public.buildings b WHERE b.id = p_ie.building_id), '(không rõ)'), p_viec);
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_thang_da_chot_v1(public.income_expenses, text) FROM PUBLIC, anon, authenticated, service_role;

-- Phiếu đã lấy làm căn cứ khoản ứng của cổ đông: hoặc chuyển số dư ứng đầu kỳ (guard_shareholder_opening_voucher_v1), hoặc
-- là chứng từ của một lần nhận ứng. Đổi phiếu thì khoản ứng còn lại mất căn cứ.
CREATE OR REPLACE FUNCTION app_private.thu_chi_la_can_cu_dau_ky_v1(p_ie public.income_expenses)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT EXISTS (SELECT 1 FROM app_private.shareholder_advance_receipt_sources s WHERE s.voucher_id = p_ie.id)
      OR (p_ie.shareholder_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM app_private.shareholder_profit_openings o
             WHERE o.organization_id = p_ie.organization_id AND o.shareholder_id = p_ie.shareholder_id
               AND o.reconciled_vouchers @> jsonb_build_array(jsonb_build_object('voucher_id', p_ie.id))));
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_la_can_cu_dau_ky_v1(public.income_expenses) FROM PUBLIC, anon, authenticated, service_role;

-- Phiếu nằm trong phiên bàn giao còn sống nào.
CREATE OR REPLACE FUNCTION app_private.thu_chi_phien_ban_giao_v1(p_ie public.income_expenses)
 RETURNS public.cash_handovers
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT h.* FROM public.cash_handovers h
   WHERE h.status <> 'CANCELLED'
     AND (h.id = p_ie.handover_transfer_id OR h.id = p_ie.handover_id)
   ORDER BY (h.id = p_ie.handover_transfer_id) DESC NULLS LAST, h.created_at DESC
   LIMIT 1;
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_phien_ban_giao_v1(public.income_expenses) FROM PUBLIC, anon, authenticated, service_role;

-- ── NÚT CHI ────────────────────────────────────────────────────────────────
-- Trả {allowed, reason, ma, lockedCashbookId, hasImage}. `ma` là mã lỗi khi hàm ghi từ chối.
CREATE OR REPLACE FUNCTION app_private.thu_chi_xet_chi_v1(p_ie public.income_expenses, p_nguoi jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_tt    text := app_private.thu_chi_trang_thai_v1(p_ie);
  v_mot   boolean := COALESCE((p_nguoi->>'mot_duong')::boolean, false);
  v_thu   boolean := p_ie.type <> 'EXPENSE';
  v_flow  text;
  v_so    uuid;
  v_ly_do text;
  v_ma    text := '55000';
BEGIN
  IF v_tt = 'DA_HUY' THEN
    v_ly_do := 'Phiếu đã huỷ.';
  ELSIF v_tt = 'GHI_NHAN' THEN
    v_ly_do := CASE WHEN p_ie.system_source = 'contract.commission' OR p_ie.commission_kind IS NOT NULL
                    THEN 'Hoa hồng này trả qua lương. Tiền ra theo phiếu lương nên không chi riêng.'
                    ELSE 'Phiếu ghi nhận nội bộ, không có tiền ra vào.' END;
  ELSIF v_tt IN ('DA_CHI', 'DA_THU') OR (app_private.thu_chi_but_toan_song_v1(p_ie.id)).id IS NOT NULL THEN
    v_ly_do := 'Phiếu đã nằm trong sổ quỹ.';
  ELSIF NOT (p_ie.approval_status = 'APPROVED'
             OR (p_ie.approval_status = 'UNAPPROVED' AND COALESCE(p_ie.review_state, 'PENDING') IN ('PENDING', 'CHANGES_REQUESTED'))) THEN
    v_ly_do := 'Phiếu đang bị khiếu nại, chưa ghi vào sổ được.';
  ELSIF COALESCE(p_ie.total_amount, 0) <= 0 THEN
    v_ly_do := 'Phiếu có số tiền 0đ.';
  ELSIF p_ie.posting_status = 'REVERSED' AND p_ie.system_source LIKE 'profit.%' THEN
    v_ly_do := 'Phiếu chia lợi nhuận đã hoàn tác. Huỷ phiếu này rồi lập phiếu mới.';
  ELSIF p_ie.posting_status = 'REVERSED' AND p_ie.system_source LIKE 'reservation.%' THEN
    v_ly_do := 'Tiền hoàn cọc giữ chỗ đã hoàn tác. Hoàn lại cho khách ở trang Đặt cọc.';
  END IF;
  IF v_ly_do IS NULL THEN
    SELECT o.flow_kind INTO v_flow FROM app_private.income_expense_flow_ownership o WHERE o.income_expense_id = p_ie.id;
    IF v_flow IS NOT NULL AND v_flow NOT IN ('CANONICAL_INCOME_EXPENSE', 'INVOICE_REFUND') THEN
      v_ly_do := 'Phiếu do luồng thu tiền hoá đơn giữ, không ghi sổ ở đây.';
      v_ma := '42501';
    END IF;
  END IF;
  -- Còn đòi quyền duyệt: phiếu THU đang chờ, tiền chia lợi nhuận, và mọi phiếu chờ khi công tắc đang tắt.
  IF v_ly_do IS NULL AND p_ie.approval_status = 'UNAPPROVED'
     AND (NOT v_mot OR v_thu OR COALESCE(p_ie.system_source, '') LIKE 'profit.%')
     AND NOT app_private.thu_chi_co_quyen_v1(p_nguoi, p_ie.building_id, 'duyet') THEN
    v_ly_do := CASE WHEN v_mot AND NOT v_thu THEN 'Tiền chia lợi nhuận phải do chủ công ty bấm Chi.'
                    ELSE 'Phiếu còn chờ duyệt và bạn không có quyền duyệt.' END;
    v_ma := '42501';
  END IF;
  IF v_ly_do IS NULL AND NOT v_thu AND p_ie.approval_status = 'UNAPPROVED' THEN
    v_ly_do := app_private.thu_chi_thang_da_chot_v1(p_ie, 'chi');
  END IF;
  IF v_ly_do IS NULL AND (p_ie.salary_staff_id IS NOT NULL OR p_ie.system_source LIKE 'profit.%') THEN
    v_so := app_private.thu_chi_so_bat_buoc_v1(p_ie.id);
  END IF;
  IF v_ly_do IS NULL AND jsonb_array_length(p_nguoi->'so') = 0 THEN
    v_ly_do := 'Bạn không giữ sổ quỹ nào nên không ghi được.';
    v_ma := '42501';
  ELSIF v_ly_do IS NULL AND v_so IS NOT NULL AND NOT (p_nguoi->'so') ? v_so::text THEN
    v_ly_do := format(CASE WHEN p_ie.salary_staff_id IS NOT NULL THEN 'Lương này đã trừ tiền phòng vào sổ «%s» nên phải do người giữ sổ đó chi.'
                           ELSE 'Phiếu chia lợi nhuận này lập cho sổ «%s» nên phải do người giữ sổ đó chi.' END,
                      (SELECT a.name FROM public.accounts a WHERE a.id = v_so));
    v_ma := '42501';
  END IF;
  RETURN jsonb_build_object('allowed', v_ly_do IS NULL, 'reason', v_ly_do, 'ma', v_ma,
                            'lockedCashbookId', v_so, 'hasImage', app_private.thu_chi_co_anh_v1(p_ie.id));
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_xet_chi_v1(public.income_expenses, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- ── NÚT HOÀN TÁC ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION app_private.thu_chi_xet_hoan_tac_v1(p_ie public.income_expenses, p_nguoi jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_mot   boolean := COALESCE((p_nguoi->>'mot_duong')::boolean, false);
  v_chu   boolean := COALESCE((p_nguoi->>'chu')::boolean, false) OR COALESCE((p_nguoi->>'super')::boolean, false);
  v_goc   public.income_expense_postings;
  v_flow  text;
  v_phien public.cash_handovers;
  v_khoa  date;
  v_ten   text;
  v_giu   boolean;
  v_ly_do text;
  v_ma    text := '55000';
  v_tru   numeric;
  v_ef    text[] := '{}';
BEGIN
  v_goc := app_private.thu_chi_but_toan_song_v1(p_ie.id);
  IF p_ie.deleted_at IS NOT NULL OR p_ie.approval_status <> 'APPROVED' OR p_ie.posting_status IS DISTINCT FROM 'POSTED' OR v_goc.id IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'Phiếu chưa vào sổ quỹ nên không có gì để hoàn tác.', 'ma', v_ma, 'effects', '[]'::jsonb);
  END IF;
  SELECT o.flow_kind INTO v_flow FROM app_private.income_expense_flow_ownership o WHERE o.income_expense_id = p_ie.id;
  v_phien := app_private.thu_chi_phien_ban_giao_v1(p_ie);
  SELECT a.name INTO v_ten FROM public.accounts a WHERE a.id = v_goc.account_id;
  v_khoa := app_private.cashbook_closed_through_v1(v_goc.account_id);
  v_giu := (p_nguoi->'so') ? v_goc.account_id::text;
  IF v_mot AND p_ie.type <> 'EXPENSE' THEN
    v_ly_do := 'Phiếu thu ghi nhầm thì Huỷ rồi lập lại.';
  ELSIF v_flow = 'INVOICE_REFUND' THEN
    v_ly_do := 'Tiền hoàn khách theo hoá đơn thì Huỷ rồi lập lại, không hoàn tác.';
  ELSIF v_flow IS NOT NULL AND v_flow <> 'CANONICAL_INCOME_EXPENSE' THEN
    v_ly_do := 'Phiếu do luồng thu tiền hoá đơn giữ. Dùng Huỷ.';
  ELSIF p_ie.reversal_of_income_expense_id IS NOT NULL THEN
    v_ly_do := 'Đây là phiếu ghi lại một lần thu đã huỷ, không hoàn tác riêng.';
  ELSIF v_phien.id IS NOT NULL THEN
    v_ly_do := format('Phiếu nằm trong phiên bàn giao %s. Huỷ phiên đó trước.', v_phien.code);
  ELSIF app_private.thu_chi_la_can_cu_dau_ky_v1(p_ie) THEN
    v_ly_do := 'Phiếu đã dùng làm căn cứ khoản ứng của cổ đông nên không hoàn tác được.';
  ELSIF COALESCE(p_ie.system_source, '') LIKE 'termination.%offset' THEN
    v_ly_do := 'Đây là dòng cấn trừ của hồ sơ trả phòng, đi cùng một phiếu thu. Muốn sửa thì sửa ở hồ sơ đó.';
  -- Chi lại sinh bút toán mới, mà liên kết quỹ chung ghim vào bút toán cũ: hoàn tác rồi chi lại là mất liên kết.
  ELSIF EXISTS (SELECT 1 FROM app_private.house_pool_expense_status h WHERE h.voucher_id = p_ie.id AND h.live) THEN
    v_ly_do := 'Phiếu đã tính vào quỹ chung nên không hoàn tác. Ghi nhầm thì Huỷ rồi lập phiếu mới.';
  ELSIF COALESCE(p_ie.system_source, '') LIKE 'profit.%' THEN
    v_ly_do := 'Phiếu chia lợi nhuận thì Huỷ rồi lập phiếu mới, không hoàn tác.';
  -- Mỗi lần hoàn cọc giữ chỗ lập một phiếu mới, nên đưa phiếu cũ về Chưa chi là để lại phiếu không ai chi được nữa.
  ELSIF COALESCE(p_ie.system_source, '') LIKE 'reservation.%' THEN
    v_ly_do := 'Tiền hoàn cọc giữ chỗ thì Huỷ rồi hoàn lại ở trang Đặt cọc, không hoàn tác.';
  ELSIF EXISTS (SELECT 1 FROM app_private.rent_support_source_aliases s WHERE s.organization_id = p_ie.organization_id AND s.alias_id = p_ie.id) THEN
    v_ly_do := 'Phiếu đang gắn khoản hỗ trợ tiền phòng. Xử lý ở hồ sơ hỗ trợ trước.';
  -- Công tắc tắt thì trigger khoá sổ còn so theo ngày phiếu, nên xét cả hai ngày.
  ELSIF v_khoa IS NOT NULL AND LEAST(v_goc.posted_on, app_private.thu_chi_ngay_vao_so_v1(p_ie)) <= v_khoa THEN
    v_ly_do := format('Sổ «%s» đã chốt tới ngày %s nên khoản này không hoàn tác được nữa.', v_ten, to_char(v_khoa, 'DD/MM/YYYY'));
  -- Tháng chốt lợi nhuận trước 12/2026 tính theo phiếu đã duyệt nên giữ khoá cũ. Từ 12/2026 phiếu chưa chi cũng được
  -- tính (migration lợi nhuận theo tháng phát sinh), nên hoàn tác không làm đổi số đã chốt.
  ELSIF app_private.ie_touches_old_closed_profit_v1(p_ie, true) THEN
    v_ly_do := format('Tháng %s của toà %s đã chốt lợi nhuận, không hoàn tác được. Nhờ chủ công ty mở khoá tháng.',
      to_char(COALESCE(app_private.ie_profit_period_locked_month_v1(p_ie, true), p_ie.voucher_date), 'MM/YYYY'),
      COALESCE((SELECT b.name FROM public.buildings b WHERE b.id = p_ie.building_id), '(không rõ)'));
  ELSIF NOT v_giu AND NOT (v_mot AND v_chu) THEN
    v_ly_do := format('Tiền ra từ sổ «%s». Người giữ sổ đó hoặc chủ công ty mới hoàn tác được.', v_ten);
    v_ma := '42501';
  ELSIF NOT app_private.thu_chi_co_quyen_v1(p_nguoi, p_ie.building_id, 'dao')
        AND NOT (v_mot AND (v_chu OR v_goc.posted_by_user_id = (p_nguoi->>'nguoi')::uuid)) THEN
    v_ly_do := CASE WHEN v_mot THEN 'Chỉ người đã bấm Chi hoặc chủ công ty hoàn tác được phiếu này.'
                    ELSE 'Bạn không có quyền hoàn tác phiếu ở toà này.' END;
    v_ma := '42501';
  END IF;
  -- Lương trừ tiền phòng: phiếu lương ra trọn số, tiền phòng vào lại cùng sổ bằng một phiếu thu vẫn còn sau khi hoàn tác.
  IF v_ly_do IS NULL AND p_ie.salary_staff_id IS NOT NULL THEN
    SELECT t.so_tien INTO v_tru FROM app_private.thu_chi_phieu_tru_phong_v1(p_ie.id) t;
    IF COALESCE(v_tru, 0) > 0 THEN
      v_ef := v_ef || format('Lương này đã trừ %s tiền phòng. Sổ «%s» nhận lại đủ %s trong khi tiền thật chỉ ra %s; khớp lại khi chi lại hoặc huỷ phiếu.',
        app_private.thu_chi_tien_v1(v_tru), v_ten, app_private.thu_chi_tien_v1(v_goc.gross_amount), app_private.thu_chi_tien_v1(v_goc.gross_amount - v_tru));
    END IF;
  END IF;
  RETURN jsonb_build_object('allowed', v_ly_do IS NULL, 'reason', v_ly_do, 'ma', v_ma, 'effects', to_jsonb(v_ef));
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_xet_hoan_tac_v1(public.income_expenses, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- ── NÚT HUỶ ────────────────────────────────────────────────────────────────
-- Một phiếu được huỷ theo cách nào, kéo theo gì, ai được huỷ. Trả
--   {allowed, reason, ma, mode, effects:[câu], kem:[{voucherId, code}]}
-- effects là những gì sẽ đổi khi bấm Huỷ, viết cho hộp xác nhận. kem là phiếu khác bị huỷ theo.
CREATE OR REPLACE FUNCTION app_private.thu_chi_xet_huy_v1(p_ie public.income_expenses, p_nguoi jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_nguoi  uuid := (p_nguoi->>'nguoi')::uuid;
  v_mot    boolean := COALESCE((p_nguoi->>'mot_duong')::boolean, false);
  v_chu    boolean := COALESCE((p_nguoi->>'chu')::boolean, false) OR COALESCE((p_nguoi->>'super')::boolean, false);
  v_nguon  text := COALESCE(p_ie.system_source, '');
  v_tt     text := app_private.thu_chi_trang_thai_v1(p_ie);
  v_mode   text := 'THUONG';
  v_ly_do  text;
  v_ma     text := '55000';
  v_ef     text[] := '{}';
  v_kem    jsonb := '[]'::jsonb;
  v_flow   text;
  v_goc    public.income_expense_postings;
  v_so_ten text;
  v_ma_sau text;
  v_phien  public.cash_handovers;
  v_id     uuid;
  r        record;
  v_phi    boolean := false;
  v_hh     boolean;
  v_duoc   boolean;
BEGIN
  IF v_tt = 'DA_HUY' THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'Phiếu đã huỷ.', 'ma', v_ma, 'mode', v_mode, 'effects', '[]'::jsonb, 'kem', v_kem);
  END IF;
  SELECT o.flow_kind INTO v_flow FROM app_private.income_expense_flow_ownership o WHERE o.income_expense_id = p_ie.id;
  v_goc := app_private.thu_chi_but_toan_song_v1(p_ie.id);
  IF v_goc.id IS NOT NULL THEN
    SELECT a.name INTO v_so_ten FROM public.accounts a WHERE a.id = v_goc.account_id;
    v_ef := v_ef || CASE WHEN p_ie.type = 'EXPENSE'
      THEN format('Trả lại %s vào sổ «%s».', app_private.thu_chi_tien_v1(v_goc.gross_amount), v_so_ten)
      ELSE format('Trừ %s khỏi sổ «%s».', app_private.thu_chi_tien_v1(v_goc.gross_amount), v_so_ten) END;
  ELSIF v_tt <> 'GHI_NHAN' THEN
    v_ef := v_ef || 'Phiếu chưa vào sổ quỹ nên số dư không đổi.'::text;
  END IF;

  -- 1. Phiếu ghi lại một lần thu đã huỷ: huỷ nó là đưa tiền đã trả khách quay lại sổ.
  IF p_ie.reversal_of_income_expense_id IS NOT NULL OR v_flow = 'INVOICE_COLLECTION_REVERSAL_V5' THEN
    v_ly_do := 'Đây là phiếu ghi lại một lần thu đã huỷ, không huỷ riêng.';

  -- 2. Phiếu bàn giao và phiếu nằm trong phiên bàn giao.
  ELSIF v_nguon = 'handover.transfer' OR p_ie.handover_transfer_id IS NOT NULL THEN
    v_mode := 'BAN_GIAO';
    v_phien := app_private.thu_chi_phien_ban_giao_v1(p_ie);
    IF v_phien.id IS NULL THEN
      v_ly_do := 'Phiên bàn giao của phiếu này không còn hiệu lực.';
    ELSIF v_nguoi NOT IN (v_phien.giver_id, v_phien.receiver_id) THEN
      v_ly_do := format('Chỉ người giao hoặc người nhận huỷ được phiên bàn giao %s.', v_phien.code);
      v_ma := '42501';
    ELSIF v_phien.cancel_requested_by IS NOT NULL THEN
      v_ly_do := format(CASE WHEN v_phien.cancel_requested_by = v_nguoi THEN 'Phiên bàn giao %s đang chờ người kia xác nhận huỷ.'
        ELSE 'Người kia đã xin huỷ phiên bàn giao %s. Mở trang Bàn giao tiền để xác nhận hoặc từ chối.' END, v_phien.code);
    ELSE
      v_ef := ARRAY[format('Gửi yêu cầu huỷ phiên bàn giao %s. Người kia xác nhận thì cả phiên mới huỷ và tiền mới về sổ cũ.', v_phien.code)];
    END IF;
    RETURN jsonb_build_object('allowed', v_ly_do IS NULL, 'reason', v_ly_do, 'ma', v_ma, 'mode', v_mode,
      'effects', CASE WHEN v_ly_do IS NULL THEN to_jsonb(v_ef) ELSE '[]'::jsonb END, 'kem', v_kem);
  ELSIF (app_private.thu_chi_phien_ban_giao_v1(p_ie)).id IS NOT NULL THEN
    v_phien := app_private.thu_chi_phien_ban_giao_v1(p_ie);
    v_ly_do := format('Phiếu nằm trong phiên bàn giao %s. Huỷ phiên đó trước.', v_phien.code);

  -- 3. Tiền phòng đã trừ vào một phiếu lương còn sống: huỷ riêng thì lương vẫn trừ mà hoá đơn lại nợ.
  ELSIF p_ie.type = 'INCOME' AND app_private.thu_chi_luong_cua_phieu_tru_phong_v1(p_ie.id) IS NOT NULL
        AND EXISTS (SELECT 1 FROM public.income_expenses l
                     WHERE l.id = app_private.thu_chi_luong_cua_phieu_tru_phong_v1(p_ie.id)
                       AND l.deleted_at IS NULL AND l.approval_status <> 'CANCELLED') THEN
    v_ly_do := format('Tiền phòng này trừ vào phiếu lương %s. Huỷ phiếu lương đó thì phiếu này huỷ theo.',
      -- Mã phiếu lương chỉ nói cho người xem được phiếu lương đó.
      COALESCE((SELECT app_private.thu_chi_ten_phieu_v1(l.code, l.name) FROM public.income_expenses l
        WHERE l.id = app_private.thu_chi_luong_cua_phieu_tru_phong_v1(p_ie.id) AND app_private.ie_supplement_can_read_v1(l.id)), 'của nhân viên'));

  -- 4. Cặp bỏ cọc.
  ELSIF EXISTS (SELECT 1 FROM app_private.termination_forfeit_authorizations f
                 WHERE f.revenue_voucher_id = p_ie.id OR f.offset_voucher_id = p_ie.id) THEN
    v_mode := 'BO_COC';
    SELECT CASE WHEN f.revenue_voucher_id = p_ie.id THEN f.offset_voucher_id ELSE f.revenue_voucher_id END INTO v_id
      FROM app_private.termination_forfeit_authorizations f
     WHERE f.revenue_voucher_id = p_ie.id OR f.offset_voucher_id = p_ie.id LIMIT 1;
    SELECT jsonb_agg(jsonb_build_object('voucherId', e.id, 'code', e.code)) INTO v_kem FROM public.income_expenses e WHERE e.id = v_id;
    v_ef := ARRAY['Huỷ cả hai phiếu của lần bỏ cọc: phiếu ghi doanh thu và phiếu cấn trừ.',
                  'Hoá đơn bỏ cọc về chưa thu nên khách bị tính nợ lại. Hợp đồng vẫn là đã thanh lý và không ghi nhận bỏ cọc lần nữa được.',
                  'Sổ quỹ không đổi vì bỏ cọc không có tiền ra vào.'];
    IF NOT app_private.thu_chi_co_quyen_v1(p_nguoi, p_ie.building_id, 'duyet') THEN
      v_ly_do := 'Huỷ lần bỏ cọc cần quyền duyệt phiếu ở toà này.';
      v_ma := '42501';
    END IF;

  -- 5. Các phiếu có hồ sơ riêng, tiền không ra vào sổ: sửa ở hồ sơ gốc.
  ELSIF v_nguon = 'reservation.refund' THEN
    v_mode := 'HOAN_KHACH';
    -- Phiếu cũ đã đảo tiền thì khoản cọc có thể đã hoàn bằng phiếu khác: huỷ nó không đổi gì ở trang Đặt cọc.
    IF p_ie.posting_status::text <> 'REVERSED' THEN
      v_ef := v_ef || 'Khách lại ở trạng thái chờ hoàn cọc. Hoàn lại ở trang Đặt cọc.'::text;
    END IF;
    -- Hồ sơ cọc giữ chỗ tự đòi người giữ sổ có quyền hoàn tác, chủ công ty cũng vậy (reservation_authorize_reversal_v1).
    IF NOT COALESCE((p_nguoi->'so') ? COALESCE(v_goc.account_id, p_ie.account_id)::text, false)
       OR NOT app_private.thu_chi_co_quyen_v1(p_nguoi, p_ie.building_id, 'dao') THEN
      v_ly_do := format('Tiền hoàn cọc giữ chỗ ra từ sổ «%s». Người giữ sổ đó và có quyền hoàn tác phiếu mới huỷ được.',
        COALESCE(v_so_ten, (SELECT a.name FROM public.accounts a WHERE a.id = p_ie.account_id)));
      v_ma := '42501';
    END IF;
  ELSIF v_nguon LIKE 'reservation.%' THEN
    v_ly_do := 'Dòng ghi nhận bỏ cọc giữ chỗ, không có tiền ra vào và không huỷ riêng.';
  ELSIF p_ie.type = 'INCOME' AND (EXISTS (SELECT 1 FROM public.reservation_settlement_vouchers x WHERE x.voucher_id = p_ie.id)
                               OR EXISTS (SELECT 1 FROM public.reservation_deposit_settlements s WHERE s.source_voucher_id = p_ie.id)) THEN
    v_ly_do := 'Cọc giữ chỗ này đã xử lý (hoàn khách hoặc bỏ cọc) nên không huỷ phiếu thu được.';
  ELSIF v_nguon LIKE 'exit.support%' THEN
    v_ly_do := 'Đây là phần cọc khách cũ hỗ trợ khách mới. Đảo số hỗ trợ ở hồ sơ trả phòng.';
  ELSIF v_tt = 'GHI_NHAN' AND (v_nguon LIKE 'termination.%' OR v_nguon LIKE 'adjustment.%' OR v_nguon LIKE 'backfill.%') THEN
    v_ly_do := 'Đây là dòng ghi nhận của hồ sơ trả phòng, không có tiền ra vào. Muốn sửa thì sửa ở hồ sơ đó.';
  -- Phiếu cũ có dòng cấn trừ nằm trong sổ thật: vẫn là một nửa của cặp cấn trừ, huỷ riêng thì hai sổ lệch nhau.
  ELSIF v_nguon LIKE 'termination.%offset' THEN
    v_ly_do := 'Đây là dòng cấn trừ của hồ sơ trả phòng, đi cùng một phiếu thu. Muốn sửa thì sửa ở hồ sơ đó.';

  -- 6. Tiền chia lợi nhuận.
  ELSIF v_nguon IN ('profit.ledger_payout', 'profit.manager_salary') THEN
    v_mode := 'LOI_NHUAN';
    v_ef := v_ef || 'Số đã chia của người nhận giảm lại đúng bằng phiếu này.'::text;
    IF p_ie.approval_status = 'UNAPPROVED' AND p_ie.user_id = v_nguoi THEN NULL;
    ELSIF NOT COALESCE(app_private.can_v3(
                 CASE WHEN p_ie.shareholder_id IS NOT NULL THEN 'shareholder_profit.distribute' ELSE 'shareholder_profit.pay_manager' END,
                 p_ie.building_id, p_ie.account_id), false) THEN
      v_ly_do := 'Bạn không có quyền huỷ phiếu chia lợi nhuận.';
      v_ma := '42501';
    ELSIF v_goc.id IS NOT NULL AND NOT (p_nguoi->'so') ? v_goc.account_id::text THEN
      v_ly_do := format('Tiền ra từ sổ «%s». Người giữ sổ đó mới huỷ được.', v_so_ten);
      v_ma := '42501';
    END IF;

  -- 7. Phiếu THU.
  ELSIF p_ie.type = 'INCOME' THEN
    v_mode := 'THU';
    SELECT * INTO r FROM public.can_cancel_income_voucher_v1(ARRAY[p_ie.id]) c LIMIT 1;
    IF NOT COALESCE(r.eligible, false) THEN
      v_ma := CASE WHEN r.reason_code = 'NOT_OWNER' THEN '42501' ELSE '55000' END;
      v_ly_do := CASE r.reason_code
        WHEN 'NOT_OWNER' THEN 'Chỉ người đứng tên phiếu thu này hoặc chủ công ty huỷ được.'
        WHEN 'LIFO_ORDER' THEN format('Hoá đơn này còn khoản thu mới hơn (%s). Huỷ khoản đó trước.', COALESCE(r.blocking_voucher_code, 'không rõ mã'))
        WHEN 'CREDIT_SPENT' THEN 'Tiền thừa của lần thu này đã cấn vào hoá đơn khác. Gỡ khoản cấn đó trước.'
        WHEN 'IS_REVERSAL' THEN 'Đây là phiếu ghi lại một lần thu đã huỷ, không huỷ riêng.'
        WHEN 'COUNTER_ALIVE' THEN format('Khoản thu này đã trả lại bằng phiếu chi %s nên không còn gì để huỷ.', COALESCE(r.blocking_voucher_code, ''))
        WHEN 'INVOICE_NO_PAYMENT' THEN 'Khoản thu này gắn hoá đơn mà thiếu dòng thanh toán. Huỷ ở hồ sơ hoá đơn hoặc hồ sơ trả phòng.'
        WHEN 'ALREADY_CANCELLED' THEN 'Lần thu này đã huỷ trước đó.'
        ELSE COALESCE(app_private.thu_chi_khoa_ky_v1(p_ie, 'huỷ'), 'Phiếu này không huỷ được.') END;
    ELSE
      IF r.mode = 'COLLECTION' THEN
        SELECT COALESCE(jsonb_agg(jsonb_build_object('voucherId', e.id, 'code', e.code) ORDER BY e.code), '[]'::jsonb) INTO v_kem
          FROM public.invoice_payment_tenders t
          JOIN public.income_expenses e ON e.id = t.voucher_id
         WHERE t.collection_id = p_ie.payment_collection_id AND e.payment_collection_id = p_ie.payment_collection_id AND e.id <> p_ie.id
           AND e.deleted_at IS NULL AND e.approval_status <> 'CANCELLED' AND e.reversal_of_income_expense_id IS NULL;
        IF jsonb_array_length(v_kem) > 0 THEN
          v_ef := v_ef || format('Lần thu này gồm %s phiếu, huỷ cùng nhau.', jsonb_array_length(v_kem) + 1);
        END IF;
      END IF;
      IF p_ie.invoice_id IS NOT NULL THEN
        v_ef := v_ef || 'Hoá đơn nợ lại số tiền này.'::text;
      ELSIF p_ie.contract_id IS NOT NULL THEN
        v_ef := v_ef || 'Số cọc đã thu của hợp đồng tính lại.'::text;
      END IF;
    END IF;

  ELSE
    -- 8. Phiếu CHI. Trước hết là những gì đổi theo, sau đó mới tới quyền.
    v_hh := v_nguon = 'contract.commission' OR p_ie.commission_kind IS NOT NULL;
    IF p_ie.salary_staff_id IS NOT NULL THEN
      v_mode := 'LUONG';
      SELECT sm.id, sm.period_month INTO r FROM public.salary_monthly sm WHERE sm.id = app_private.thu_chi_ky_luong_v1(p_ie.id);
      v_ef := v_ef || format('Bảng lương tháng %s của %s: phần đã trả giảm %s.',
        COALESCE(to_char(r.period_month, 'MM/YYYY'), '(không rõ)'),
        COALESCE(app_private.ie_actor_display_name_v1(p_ie.salary_staff_id), 'nhân viên'),
        app_private.thu_chi_tien_v1(COALESCE((SELECT sum(i.amount) FROM public.income_expense_items i
          WHERE i.income_expense_id = p_ie.id AND i.description LIKE 'Tiền thực nhận%'), p_ie.total_amount)));
      SELECT t.id, t.payment_id, t.invoice_id, t.so_tien, e.code, e.organization_id INTO r
        FROM app_private.thu_chi_phieu_tru_phong_v1(p_ie.id) t JOIN public.income_expenses e ON e.id = t.id;
      IF FOUND THEN
        v_kem := jsonb_build_array(jsonb_build_object('voucherId', r.id, 'code', r.code));
        v_ef := v_ef || format('Huỷ luôn phiếu thu tiền phòng %s (%s) đã trừ vào lương; hoá đơn đó nợ lại từng ấy.',
                               r.code, app_private.thu_chi_tien_v1(r.so_tien));
        SELECT e.code INTO v_ma_sau
          FROM public.invoice_payment_collections c
          JOIN public.invoice_payment_tenders t2 ON t2.collection_id = c.id
          JOIN public.income_expenses e ON e.id = t2.voucher_id
         WHERE c.invoice_id = r.invoice_id AND c.status = 'ACTIVE'
           AND c.created_at > (SELECT p.created_at FROM public.payments p WHERE p.id = r.payment_id)
         ORDER BY c.created_at DESC LIMIT 1;
        IF FOUND THEN
          v_ly_do := format('Hoá đơn tiền phòng đã thu thêm sau khi trừ lương (%s). Huỷ khoản thu đó trước.', v_ma_sau);
        ELSE
          v_ly_do := app_private.thu_chi_khoa_ky_v1((SELECT e FROM public.income_expenses e WHERE e.id = r.id), 'huỷ');
        END IF;
      END IF;
      IF v_ly_do IS NULL AND EXISTS (SELECT 1 FROM app_private.rent_support_salary_payments s
                                      WHERE s.organization_id = p_ie.organization_id AND s.salary_voucher_id = p_ie.id) THEN
        v_ly_do := 'Lần trả lương này gắn khoản hỗ trợ tiền phòng. Xử lý khoản hỗ trợ trước.';
      END IF;
    ELSIF v_hh THEN
      v_mode := 'HOA_HONG';
      v_ef := v_ef || 'Hoa hồng của hợp đồng này về chưa lập; lập lại được từ hợp đồng.'::text;
      IF v_tt = 'GHI_NHAN' AND EXISTS (
           SELECT 1 FROM public.salary_monthly sm
            WHERE sm.organization_id = p_ie.organization_id AND sm.status = 'LOCKED'
              AND sm.period_month = date_trunc('month', p_ie.voucher_date)::date
              AND COALESCE(sm.paid, 0) > 0) THEN
        v_ly_do := 'Hoa hồng này đã tính vào bảng lương đã chốt và đã trả. Mở lại bảng lương trước.';
      END IF;
    ELSIF v_nguon = 'termination.refund' THEN
      v_mode := 'HOAN_KHACH';
      v_ef := v_ef || CASE WHEN v_goc.id IS NOT NULL
        THEN 'Khoản hoàn cho khách bỏ khỏi hồ sơ trả phòng. Chỉ nhầm sổ hay nhầm ảnh thì dùng Hoàn tác rồi chi lại, đừng huỷ.'
        ELSE 'Khoản hoàn cho khách bỏ khỏi hồ sơ trả phòng. Muốn trả lại thì bấm Tạo bản sao trên phiếu này.' END::text;
    ELSIF v_flow = 'INVOICE_REFUND' THEN
      v_mode := 'HOAN_HOA_DON';
      v_ef := v_ef || 'Khoản tiền giữ để hoàn cho khách được nhả lại.'::text;
    ELSIF v_nguon = 'profit.house_pool_return' THEN
      v_mode := 'LOI_NHUAN';
      IF NOT v_chu THEN v_ly_do := 'Chỉ chủ công ty huỷ được phiếu này.'; v_ma := '42501'; END IF;
    END IF;
    IF v_flow IS NOT NULL AND v_flow NOT IN ('CANONICAL_INCOME_EXPENSE', 'INVOICE_REFUND') THEN
      v_ly_do := 'Phiếu do luồng thu tiền hoá đơn giữ, không huỷ riêng.';
      v_ma := '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM app_private.house_pool_expense_status h WHERE h.voucher_id = p_ie.id AND h.live) THEN
      v_ef := v_ef || 'Quỹ chung nhận lại phần đã trừ cho phiếu này.'::text;
    END IF;
    IF p_ie.repeat_parent_id IS NOT NULL THEN
      v_ef := v_ef || 'Phiếu lặp hằng tháng của kỳ này sẽ không tự lập lại.'::text;
    ELSIF COALESCE(p_ie.repeat_cycle, 'NONE') <> 'NONE' THEN
      v_ef := v_ef || 'Dừng luôn lịch lặp hằng tháng của phiếu này.'::text;
    END IF;

    -- Quyền. Đã chi thì tiền trả về một sổ thật, nên người huỷ phải đang giữ sổ đó hoặc là chủ công ty.
    IF v_ly_do IS NULL AND NOT v_chu THEN
      IF v_nguon IN ('utility.bill', 'fixed_fee', 'special_fee.v1') THEN
        v_phi := COALESCE((p_nguoi->>'admin')::boolean, false)
          OR EXISTS (SELECT 1 FROM public.buildings b WHERE b.id = p_ie.building_id AND b.user_id = v_nguoi)
          OR ((COALESCE(public.can_access_building(p_ie.building_id), false) OR COALESCE(public.ie_all_buildings_scope(p_ie.building_id), false))
              AND COALESCE(app_private.manager_collaboration_fee_auto_allowed_v1(p_ie.building_id), false));
      END IF;
      v_duoc := (p_ie.user_id = v_nguoi OR v_phi OR app_private.thu_chi_co_quyen_v1(p_nguoi, p_ie.building_id, 'huy'));
      IF NOT v_duoc THEN
        v_ly_do := 'Bạn không có quyền huỷ phiếu này. Nhờ người lập phiếu hoặc chủ công ty.';
        v_ma := '42501';
      ELSIF v_goc.id IS NOT NULL AND NOT (p_nguoi->'so') ? v_goc.account_id::text
            -- Công tắc tắt: người lập phiếu TAY được huỷ dù không giữ sổ, như trước. Phiếu máy sinh thì chưa bao giờ được.
            AND (v_mot OR NOT ((p_ie.user_id = v_nguoi AND v_nguon = '' AND NOT v_hh AND p_ie.salary_staff_id IS NULL) OR v_phi)) THEN
        v_ly_do := format('Tiền ra từ sổ «%s». Người giữ sổ đó hoặc chủ công ty mới huỷ được.', v_so_ten);
        v_ma := '42501';
      ELSIF COALESCE(p_ie.has_restricted_item, false) AND p_ie.user_id IS DISTINCT FROM v_nguoi
            AND NOT COALESCE((p_nguoi->>'han_che')::boolean, false) THEN
        v_ly_do := 'Phiếu có hạng mục hạn chế, bạn không có quyền huỷ.';
        v_ma := '42501';
      END IF;
    END IF;
    IF v_ly_do IS NULL AND v_goc.id IS NOT NULL AND COALESCE((p_nguoi->>'chuan_ke_toan')::boolean, false) THEN
      v_ly_do := 'Công ty đang bật Chuẩn kế toán: Hoàn tác trước rồi mới Huỷ.';
    END IF;
  END IF;

  IF v_ly_do IS NULL AND app_private.thu_chi_la_can_cu_dau_ky_v1(p_ie) THEN
    v_ly_do := 'Phiếu đã dùng làm căn cứ khoản ứng của cổ đông nên không huỷ được.';
    v_ma := '55000';
  END IF;
  IF v_ly_do IS NULL AND v_mode <> 'THU' THEN
    v_ly_do := app_private.thu_chi_khoa_ky_v1(p_ie, 'huỷ');
  END IF;
  RETURN jsonb_build_object('allowed', v_ly_do IS NULL, 'reason', v_ly_do, 'ma', v_ma, 'mode', v_mode,
                            'effects', CASE WHEN v_ly_do IS NULL THEN to_jsonb(v_ef) ELSE '[]'::jsonb END, 'kem', v_kem);
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_xet_huy_v1(public.income_expenses, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. CHI — cửa duy nhất đưa tiền của một phiếu vào sổ quỹ
-- ---------------------------------------------------------------------------

-- Phiếu nào phải chi từ đúng một sổ:
--   Lương đã trừ tiền phòng: phiếu thu tiền phòng nằm ở sổ nào thì phần lương chi từ đúng sổ đó, nếu không một sổ
--   thừa tiền phòng ảo còn sổ kia hụt đúng bằng ấy.
--   Chia lợi nhuận: sổ tổng ghi sẵn sổ quỹ lúc lập phiếu.
CREATE OR REPLACE FUNCTION app_private.thu_chi_so_bat_buoc_v1(p_voucher uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT COALESCE(
    (SELECT (app_private.thu_chi_but_toan_song_v1(t.id)).account_id FROM app_private.thu_chi_phieu_tru_phong_v1(p_voucher) t),
    (SELECT ie.account_id FROM public.income_expenses ie WHERE ie.id = p_voucher AND ie.system_source LIKE 'profit.%'));
$function$;

-- Lõi Chi. Chạy theo TRẠNG THÁI phiếu, không theo tên cửa gọi:
--   chưa duyệt chưa vào sổ ⇒ duyệt và ghi sổ trong một lần; đã duyệt chưa vào sổ, hoặc đã hoàn tác ⇒ ghi sổ.
-- Thứ tự khoá: phiếu và công ty (thu_chi_khoa_phieu_v1), rồi mới tới sổ quỹ và chứng từ.
--   p_vua_lap: phiếu lập trong cùng giao dịch này (trả lương); bỏ bước đòi phiếu đã nằm sẵn từ trước.
CREATE OR REPLACE FUNCTION app_private.thu_chi_chi_loi_v1(input jsonb, p_operation text DEFAULT NULL, p_vua_lap boolean DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_voucher   uuid   := NULLIF(COALESCE(input->>'voucherId', input->>'subjectId'), '')::uuid;
  v_so        uuid   := NULLIF(input->>'cashbookId', '')::uuid;
  v_ngay      date   := NULLIF(input->>'postedOn', '')::date;
  v_khoa      text;
  v_cho_duyet bigint := NULLIF(input->>'expectedApprovalVersion', '')::bigint;
  v_cho_so    bigint := NULLIF(input->>'expectedPostingVersion', '')::bigint;
  v_dinh      jsonb  := CASE WHEN jsonb_typeof(input->'attachmentUrls') = 'array' THEN input->'attachmentUrls' ELSE '[]'::jsonb END;
  v_anh       uuid[];
  v_uid       uuid;
  v_mid       uuid;
  v_ie        public.income_expenses;
  v_so_quy    public.accounts;
  v_op        app_private.canonical_write_operations;
  v_ten       text;
  v_bat       boolean;
  v_flow      text;
  v_hoa_hong  boolean;
  v_so_khoa   uuid;
  v_xet       jsonb;
  v_ctx       uuid;
  v_but_toan  uuid;
  v_duyet     bigint;
  v_ghi       bigint;
  v_giu_cho   app_private.invoice_refund_reservations;
  v_tra       jsonb;
BEGIN
  p_operation := COALESCE(p_operation, 'thu_chi.chi.v1');
  p_vua_lap := COALESCE(p_vua_lap, false);
  IF COALESCE(input->>'subjectKind', 'VOUCHER') <> 'VOUCHER' THEN
    RAISE EXCEPTION 'Chỉ chi được theo từng phiếu.' USING ERRCODE = '22023';
  END IF;
  IF v_voucher IS NULL THEN
    RAISE EXCEPTION 'Thiếu mã phiếu.' USING ERRCODE = '22023';
  END IF;
  v_khoa := app_private.thu_chi_ma_lan_bam_v1(input->>'idempotencyKey');
  IF v_so IS NULL THEN
    RAISE EXCEPTION 'Chọn sổ quỹ trước khi bấm Chi.' USING ERRCODE = '22023';
  END IF;
  IF v_ngay IS NULL THEN
    RAISE EXCEPTION 'Chọn ngày chi.' USING ERRCODE = '22023';
  END IF;

  v_ie := app_private.thu_chi_khoa_phieu_v1(v_voucher);
  SELECT r.user_id, r.membership_id INTO v_uid, v_mid FROM app_private.thu_chi_nguoi_bam_v1(v_ie.organization_id) r;
  v_op := app_private.thu_chi_mo_lan_bam_v1(v_ie.organization_id, p_operation, v_voucher, v_uid, v_mid, v_khoa, md5(input::text), true);
  v_ten := app_private.thu_chi_ten_phieu_v1(v_ie.code, v_ie.name);
  IF v_op.completed_at IS NOT NULL THEN
    -- Gửi lại một lần bấm đã xong mà sau đó phiếu đã hoàn tác hoặc huỷ: nói thật, không trả lời «đã chi» của lần cũ.
    IF v_op.response_payload ? 'postingId' AND v_ie.active_posting_id_v2::text IS DISTINCT FROM v_op.response_payload->>'postingId' THEN
      RAISE EXCEPTION '%: Lần chi này đã được hoàn tác hoặc huỷ sau đó. Tải lại trang để xem phiếu.', v_ten USING ERRCODE = 'PT409';
    END IF;
    DELETE FROM app_private.ie_transition_authorization WHERE income_expense_id = v_voucher AND xid = pg_current_xact_id();
    RETURN COALESCE(v_op.response_payload, '{}'::jsonb);
  END IF;

  v_bat := app_private.thu_chi_mot_duong_v1(v_ie.organization_id);

  IF EXISTS (SELECT 1 FROM public.income_expense_postings p
              WHERE p.organization_id = v_ie.organization_id AND p.idempotency_key = v_khoa || ':posting' AND p.voucher_id <> v_voucher) THEN
    RAISE EXCEPTION 'Lần bấm này đã dùng để chi phiếu khác. Tải lại trang rồi bấm lại.' USING ERRCODE = '23505';
  END IF;

  -- Trạng thái và quyền: cùng luật với nút Chi trên màn hình. Luật mới: ai giữ sổ thì chi được.
  v_xet := app_private.thu_chi_xet_chi_v1(v_ie, app_private.thu_chi_ho_so_nguoi_v1(v_ie.organization_id, ARRAY[v_ie.building_id]));
  IF NOT (v_xet->>'allowed')::boolean THEN
    RAISE EXCEPTION '%: %', v_ten, v_xet->>'reason' USING ERRCODE = v_xet->>'ma';
  END IF;
  IF (v_cho_duyet IS NOT NULL AND v_ie.approval_version <> v_cho_duyet)
     OR (v_cho_so IS NOT NULL AND v_ie.posting_version <> v_cho_so) THEN
    RAISE EXCEPTION '%: Phiếu vừa có người đổi. Tải lại rồi bấm Chi lần nữa.', v_ten USING ERRCODE = 'PT409';
  END IF;
  SELECT o.flow_kind INTO v_flow FROM app_private.income_expense_flow_ownership o WHERE o.income_expense_id = v_voucher;
  -- Còn phải duyệt (công tắc tắt, phiếu THU, tiền chia lợi nhuận): phiếu phải có sẵn từ trước, không vừa lập vừa duyệt.
  IF v_ie.approval_status = 'UNAPPROVED' AND NOT p_vua_lap AND v_flow IS DISTINCT FROM 'INVOICE_REFUND'
     AND (NOT v_bat OR v_ie.type <> 'EXPENSE' OR COALESCE(v_ie.system_source, '') LIKE 'profit.%') THEN
    PERFORM app_private.assert_committed_birth_boundary_v2(v_ie.birth_operation_id, v_voucher);
  END IF;

  -- Sổ quỹ: sổ thật của công ty, người bấm đang giữ, chưa chốt tới ngày chi.
  SELECT * INTO v_so_quy FROM public.accounts a
   WHERE a.id = v_so AND a.organization_id = v_ie.organization_id AND a.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sổ quỹ không còn dùng được. Chọn sổ khác.' USING ERRCODE = '42501';
  END IF;
  IF v_so_quy.is_virtual THEN
    RAISE EXCEPTION 'Sổ «%» là sổ nội bộ, không có tiền thật để chi. Chọn sổ khác.', v_so_quy.name USING ERRCODE = '42501';
  END IF;
  IF NOT app_private.thu_chi_giu_so_v1(v_ie.organization_id, v_so, v_uid) THEN
    RAISE EXCEPTION 'Bạn không giữ sổ «%» nên không ghi được vào sổ này.', v_so_quy.name USING ERRCODE = '42501';
  END IF;
  IF v_ngay > (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date THEN
    RAISE EXCEPTION 'Ngày chi % còn ở tương lai. Chọn hôm nay hoặc ngày trước đó.', to_char(v_ngay, 'DD/MM/YYYY') USING ERRCODE = '22023';
  END IF;
  IF v_ngay < (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - 366 THEN
    RAISE EXCEPTION 'Ngày chi cách đây hơn một năm. Xem lại ngày.' USING ERRCODE = '22023';
  END IF;
  IF NOT app_private.finance_v2_is_cashbook_period_open(v_ie.organization_id, v_so, v_ngay) THEN
    RAISE EXCEPTION 'Sổ «%» đã chốt tới ngày %. Chọn ngày chi sau ngày đó hoặc sổ khác.',
      v_so_quy.name, to_char(app_private.cashbook_closed_through_v1(v_so), 'DD/MM/YYYY') USING ERRCODE = '55000';
  END IF;
  v_so_khoa := (v_xet->>'lockedCashbookId')::uuid;
  IF v_so_khoa IS NOT NULL AND v_so_khoa <> v_so THEN
    RAISE EXCEPTION '%: Phiếu này phải chi từ đúng sổ «%».', v_ten,
      (SELECT a.name FROM public.accounts a WHERE a.id = v_so_khoa) USING ERRCODE = '55000';
  END IF;

  v_hoa_hong := app_private.is_commission_voucher_v1(v_voucher);
  -- Ảnh. attachmentUrls: ảnh vừa tải lên, máy chủ đính vào phiếu rồi nhận luôn làm chứng từ.
  IF v_dinh <> '[]'::jsonb THEN
    -- Sửa ảnh của phiếu hoa hồng phải có lý do trong lịch sử của nó; mỗi việc một dòng lịch sử, không gộp với lần chi.
    IF v_hoa_hong THEN
      v_ctx := app_private.begin_commission_reason_v1(v_voucher, v_ie.contract_id, v_ie.commission_kind, 'ANNOTATE', 'Đính ảnh lúc bấm Chi');
    END IF;
    PERFORM app_private.thu_chi_dinh_anh_v1(v_ie, v_dinh);
    DELETE FROM app_private.commission_reason_contexts WHERE context_id = v_ctx;
  END IF;
  SELECT COALESCE(array_agg(e.value::uuid), '{}') INTO v_anh
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(input->'evidenceIds') = 'array' THEN input->'evidenceIds' ELSE '[]'::jsonb END) e(value);
  v_anh := app_private.thu_chi_gom_anh_v1(v_voucher, v_anh, v_uid);
  IF COALESCE(array_length(v_anh, 1), 0) = 0 THEN
    RAISE EXCEPTION '%: Phiếu chưa có ảnh. Thêm ít nhất một ảnh rồi bấm Chi.', v_ten USING ERRCODE = '55000';
  END IF;

  v_duyet := v_ie.approval_version;
  IF v_ie.approval_status = 'UNAPPROVED' THEN
    v_duyet := v_duyet + 1;
    UPDATE public.income_expenses ie
       SET approval_status = 'APPROVED', approved_by = v_uid, approved_at = now(),
           review_state = 'RESOLVED', approval_version = v_duyet, updated_at = now()
     WHERE ie.id = v_voucher;
    UPDATE public.approval_requests ar
       SET state = 'APPROVED', outcome_kind = 'APPROVED', closed_by_membership_id = v_mid, closed_at = now()
     WHERE ar.organization_id = v_ie.organization_id
       AND ar.subject_type = 'INCOME_EXPENSE' AND ar.subject_id = v_voucher
       AND ar.state = 'PENDING_APPROVAL';
  END IF;
  -- Đọc lại: bút toán chụp approval_version và số tiền sau khi duyệt.
  SELECT * INTO v_ie FROM public.income_expenses ie WHERE ie.id = v_voucher;

  v_but_toan := app_private.finance_v2_post_manual_voucher(v_ie, v_uid, v_mid, v_so, v_ngay, v_anh, v_khoa);

  -- Chi lại sau khi hoàn tác thì lịch sử ghi rõ, lần chi đầu thì không cần lý do. Đã hoàn tác hay chưa xem ở bút toán, vì
  -- hoàn tác theo một đường đưa phiếu về đúng trạng thái như chưa chi lần nào.
  IF v_hoa_hong THEN
    v_ctx := app_private.begin_commission_reason_v1(v_voucher, v_ie.contract_id, v_ie.commission_kind, 'POST',
      CASE WHEN EXISTS (SELECT 1 FROM public.income_expense_postings p WHERE p.voucher_id = v_voucher AND p.event_kind = 'REVERSAL')
           THEN 'Chi lại sau khi hoàn tác' END);
  END IF;
  v_ghi := v_ie.posting_version + 1;
  UPDATE public.income_expenses ie
     SET active_posting_id_v2 = v_but_toan, posting_status = 'POSTED', posting_mode = COALESCE(ie.posting_mode, 'CASHBOOK'),
         account_id = v_so, reversed_by_posting_id = NULL,
         posting_id = v_but_toan, posted_at_v2 = now(), posting_version = v_ghi, updated_at = now()
   WHERE ie.id = v_voucher;
  DELETE FROM app_private.commission_reason_contexts WHERE context_id = v_ctx;

  -- Tiền hoàn cho khách theo hoá đơn: phần giữ chỗ hoàn tiền chuyển sang đã dùng.
  IF v_flow = 'INVOICE_REFUND' THEN
    SELECT * INTO v_giu_cho FROM app_private.invoice_refund_reservations r
     WHERE r.refund_voucher_id = v_voucher AND r.reservation_state = 'HELD' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION '%: Phiếu không còn khoản giữ để hoàn cho khách.', v_ten USING ERRCODE = '55000';
    END IF;
    PERFORM app_private.transition_invoice_refund_reservation_v2(
      v_ie.organization_id, v_giu_cho.id, 'CONSUMED', v_but_toan, v_giu_cho.state_version, 'Chi hoàn tiền cho khách');
  END IF;

  v_tra := jsonb_build_object('voucherId', v_voucher, 'postingId', v_but_toan,
                              'approvalStatus', 'APPROVED', 'postingStatus', 'POSTED',
                              'approvalVersion', v_duyet, 'postingVersion', v_ghi,
                              'warnings', CASE WHEN v_bat AND v_ie.type = 'EXPENSE'
                                               THEN app_private.thu_chi_ghi_canh_bao_v1(v_voucher, v_but_toan, v_uid) ELSE '[]'::jsonb END);
  PERFORM app_private.finance_v2_finish_canonical_op(
    v_ie.organization_id, p_operation, v_voucher::text, v_uid, v_khoa, v_voucher,
    v_tra, 'POSTED', v_ie.review_version, v_duyet, v_ghi);
  PERFORM app_private.finance_v2_log_event(v_ie.organization_id, p_operation, v_voucher, v_uid, v_khoa);
  -- Trả lại quyền ghi: để quên thì cầu tự ghi sổ im lặng với phiếu này tới hết giao dịch.
  DELETE FROM app_private.ie_transition_authorization WHERE income_expense_id = v_voucher AND xid = pg_current_xact_id();
  RETURN v_tra;
END
$function$;

-- Đính ảnh vừa tải vào phiếu trong lúc chi. Chỉ nhận ảnh CÓ THẬT trong hai kho ảnh thu chi, không phải ảnh của công ty khác.
CREATE OR REPLACE FUNCTION app_private.thu_chi_dinh_anh_v1(p_ie public.income_expenses, p_urls jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_o   jsonb;
  v_url text;
  v_moi jsonb;
  v_kho text;
  v_tep text;
  v_kieu text;
BEGIN
  FOR v_o IN SELECT u.value FROM jsonb_array_elements(p_urls) u(value) LOOP
    v_url := CASE WHEN jsonb_typeof(v_o) = 'string' THEN v_o #>> '{}' END;
    -- http chỉ dành cho máy phát triển; bản chạy thật luôn là https của kho Supabase.
    IF v_url IS NULL OR length(v_url) > 2048 OR v_url LIKE '%..%'
       OR v_url !~ '^(https://[a-z0-9-]+\.supabase\.co|http://(127\.0\.0\.1|localhost)(:[0-9]+)?)/storage/v1/object/public/(income-expense-attachments|payment-receipts)/[A-Za-z0-9][A-Za-z0-9._/%+=@~()-]*$' THEN
      RAISE EXCEPTION 'Đường dẫn ảnh không hợp lệ. Tải lại ảnh rồi bấm Chi.' USING ERRCODE = '22023';
    END IF;
    v_kho := substring(v_url FROM '/storage/v1/object/public/([^/]+)/');
    v_tep := substring(v_url FROM '/storage/v1/object/public/[^/]+/(.+)$');
    SELECT COALESCE(o.metadata->>'mimetype', 'image/') INTO v_kieu FROM storage.objects o WHERE o.bucket_id = v_kho AND o.name = v_tep;
    IF NOT FOUND OR v_kieu !~ '^(image/|application/pdf$)' OR EXISTS (
         SELECT 1 FROM app_private.storage_object_links l
          WHERE l.bucket_id = v_kho AND l.object_name = v_tep AND l.organization_id IS NOT NULL AND l.organization_id <> p_ie.organization_id) THEN
      RAISE EXCEPTION 'Ảnh chưa tải lên xong hoặc không dùng được. Tải lại ảnh rồi bấm Chi.' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  v_moi := app_private.ie_attachments_union_v1(COALESCE(p_ie.attachments, '[]'::jsonb), p_urls);
  IF v_moi = COALESCE(p_ie.attachments, '[]'::jsonb) THEN RETURN; END IF;
  IF jsonb_array_length(v_moi) > 20 THEN
    RAISE EXCEPTION 'Một phiếu giữ tối đa 20 ảnh.' USING ERRCODE = '22023';
  END IF;
  PERFORM app_private.begin_ie_flex_write_v1(p_ie.id, 'ANNOTATE');
  UPDATE public.income_expenses SET attachments = v_moi WHERE id = p_ie.id;
  PERFORM app_private.end_ie_flex_write_v1(p_ie.id);
END
$function$;

-- Bước cuối của MỌI cửa lập phiếu chi: vừa lập xong thì chi luôn, khi đủ ba điều: công tắc bật, có ảnh dùng được,
-- người lập giữ đúng sổ đã chọn và sổ chưa chốt tới ngày đó. Thiếu một điều thì trả NULL và phiếu nằm ở Chưa chi, vì việc lập phiếu vẫn đúng.
-- Riêng tháng đã chốt lợi nhuận theo luật cũ thì báo lỗi: phiếu lập ra sẽ không bao giờ chi được.
CREATE OR REPLACE FUNCTION app_private.thu_chi_chi_ngay_v1(p_voucher uuid, p_account uuid, p_posted_on date DEFAULT NULL)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ie   public.income_expenses;
  v_uid  uuid := auth.uid();
  v_ngay date;
  v_anh  uuid[];
  v_chot text;
BEGIN
  SELECT * INTO v_ie FROM public.income_expenses WHERE id = p_voucher;
  IF NOT FOUND OR v_ie.deleted_at IS NOT NULL OR v_ie.type <> 'EXPENSE'
     OR v_ie.approval_status <> 'UNAPPROVED' OR COALESCE(v_ie.review_state, 'PENDING') <> 'PENDING'
     OR COALESCE(v_ie.posting_status, 'UNPOSTED') <> 'UNPOSTED' OR COALESCE(v_ie.posting_mode, 'CASHBOOK') <> 'CASHBOOK'
     OR NOT app_private.thu_chi_mot_duong_v1(v_ie.organization_id) THEN
    RETURN NULL;
  END IF;
  v_chot := app_private.thu_chi_thang_da_chot_v1(v_ie, 'lập phiếu chi cho tháng đó');
  IF v_chot IS NOT NULL THEN
    RAISE EXCEPTION '%', v_chot USING ERRCODE = '55000';
  END IF;
  IF p_account IS NULL OR v_uid IS NULL OR COALESCE(v_ie.total_amount, 0) <= 0 THEN RETURN NULL; END IF;
  v_ngay := COALESCE(p_posted_on, v_ie.voucher_date);
  IF v_ngay IS NULL OR v_ngay > (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
     OR v_ngay < (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - 366
     OR NOT app_private.thu_chi_giu_so_v1(v_ie.organization_id, p_account, v_uid)
     OR NOT app_private.finance_v2_is_cashbook_period_open(v_ie.organization_id, p_account, v_ngay) THEN
    RETURN NULL;
  END IF;
  v_anh := app_private.thu_chi_gom_anh_v1(p_voucher, NULL, v_uid);
  IF COALESCE(array_length(v_anh, 1), 0) = 0 THEN RETURN NULL; END IF;
  RETURN (app_private.thu_chi_chi_loi_v1(jsonb_build_object(
            'voucherId', p_voucher, 'cashbookId', p_account, 'postedOn', v_ngay,
            'evidenceIds', to_jsonb(v_anh), 'idempotencyKey', 'lap:' || p_voucher::text))->>'postingId')::uuid;
END
$function$;

CREATE OR REPLACE FUNCTION public.thu_chi_chi_v1(input jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
  SELECT app_private.thu_chi_chi_loi_v1(input, 'thu_chi.chi.v1');
$function$;

-- Chi nhiều phiếu một lần, cùng sổ cùng ngày: tất cả cùng vào sổ hoặc không phiếu nào.
CREATE OR REPLACE FUNCTION public.thu_chi_chi_nhieu_v1(input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
 SET statement_timeout TO '60s'
AS $function$
DECLARE
  v_ids  uuid[];
  v_khoa text := app_private.thu_chi_ma_lan_bam_v1(input->>'idempotencyKey');
  v_id   uuid;
  v_kq   jsonb;
  v_ds   jsonb := '[]'::jsonb;
  v_da_chi uuid[];
  v_tong numeric := 0;
  v_thay numeric := NULLIF(input->>'expectedTotal', '')::numeric;   -- tổng tiền người bấm nhìn thấy trên hộp
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Bạn chưa đăng nhập.' USING ERRCODE = '42501';
  END IF;
  SELECT array_agg(DISTINCT e.value::uuid ORDER BY e.value::uuid) INTO v_ids
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(input->'voucherIds') = 'array' THEN input->'voucherIds' ELSE '[]'::jsonb END) e(value);
  IF COALESCE(array_length(v_ids, 1), 0) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'Mỗi lần chi được từ 1 tới 60 phiếu.' USING ERRCODE = '22023';
  END IF;
  IF length(v_khoa) > 120 THEN
    RAISE EXCEPTION 'Mã lần bấm dài quá 120 ký tự.' USING ERRCODE = '22023';
  END IF;
  -- Loạt đã chi xong thì mã lần bấm gắn với đúng danh sách phiếu đó: cùng mã mà danh sách khác là lần bấm khác.
  SELECT array_agg(o.subject_scope::uuid ORDER BY o.subject_scope::uuid) INTO v_da_chi
    FROM app_private.canonical_write_operations o
   WHERE o.organization_id = ANY (public.my_org_ids()) AND o.operation = 'thu_chi.chi.v1' AND o.actor_id = auth.uid()
     AND starts_with(o.idempotency_key, v_khoa || ':');
  IF v_da_chi IS NOT NULL AND v_da_chi <> v_ids THEN
    RAISE EXCEPTION 'Lần bấm này đã dùng để chi một danh sách phiếu khác. Tải lại trang rồi bấm lại.' USING ERRCODE = '23505';
  END IF;
  -- Khoá cả loạt theo cùng một thứ tự để hai lần bấm chồng nhau không chờ chéo. Phiếu thu khoá sau công ty, từng phiếu
  -- trong vòng dưới.
  PERFORM 1 FROM public.income_expenses ie
    WHERE ie.id = ANY (v_ids) AND ie.type = 'EXPENSE' AND ie.organization_id = ANY (public.my_org_ids()) ORDER BY ie.id FOR UPDATE;
  FOREACH v_id IN ARRAY v_ids LOOP
    v_kq := app_private.thu_chi_chi_loi_v1(
      (input - ARRAY['voucherIds', 'expectedTotal', 'expectedApprovalVersion', 'expectedPostingVersion'])
      || jsonb_build_object('voucherId', v_id, 'idempotencyKey', v_khoa || ':' || v_id::text),
      'thu_chi.chi.v1');
    v_ds := v_ds || jsonb_build_object('voucherId', v_id, 'postingId', v_kq->>'postingId', 'warnings', v_kq->'warnings');
  END LOOP;
  SELECT COALESCE(sum(ie.total_amount), 0) INTO v_tong FROM public.income_expenses ie WHERE ie.id = ANY (v_ids);
  -- Có phiếu vừa bị sửa tiền sau khi mở hộp: không phiếu nào được chi, người bấm xem lại số mới.
  IF v_thay IS NOT NULL AND v_thay <> v_tong THEN
    RAISE EXCEPTION 'Tổng tiền các phiếu vừa đổi từ % thành %. Tải lại rồi bấm lần nữa.', app_private.thu_chi_tien_v1(v_thay), app_private.thu_chi_tien_v1(v_tong)
      USING ERRCODE = 'PT409';
  END IF;
  RETURN jsonb_build_object('count', array_length(v_ids, 1), 'total', v_tong, 'results', v_ds);
END
$function$;

-- Hai cửa Chi cũ: web đang chạy và Hermes còn gọi. Giữ tên và tên thao tác để lần gửi lại của một lần bấm cũ vẫn
-- nhận đúng câu trả lời đã lưu; phần làm việc là lõi chung.
CREATE OR REPLACE FUNCTION public.approve_and_post_income_expense_v2(input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
BEGIN
  IF app_private.thu_chi_theo_luat_cu_v1(ARRAY[NULLIF(COALESCE(input->>'voucherId', input->>'subjectId'), '')::uuid]) THEN
    RETURN app_private.cu_approve_and_post_income_expense_v2(input);
  END IF;
  RETURN app_private.thu_chi_chi_loi_v1(input, 'income_expense.approve_and_post.v2');
END
$function$;

CREATE OR REPLACE FUNCTION public.post_approved_income_expense_v2(input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
BEGIN
  IF app_private.thu_chi_theo_luat_cu_v1(ARRAY[NULLIF(COALESCE(input->>'voucherId', input->>'subjectId'), '')::uuid]) THEN
    RETURN app_private.cu_post_approved_income_expense_v2(input);
  END IF;
  RETURN app_private.thu_chi_chi_loi_v1(input, 'income_expense.post.v2');
END
$function$;

REVOKE ALL ON FUNCTION app_private.thu_chi_so_bat_buoc_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.thu_chi_chi_loi_v1(jsonb, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.thu_chi_dinh_anh_v1(public.income_expenses, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.thu_chi_chi_ngay_v1(uuid, uuid, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.thu_chi_chi_v1(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.thu_chi_chi_nhieu_v1(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.thu_chi_chi_v1(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.thu_chi_chi_nhieu_v1(jsonb) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2a. VÒNG ĐỜI PHIẾU CHI: không còn bước Duyệt riêng, sổ để trống tới lúc chi
-- ---------------------------------------------------------------------------

-- Bốn cửa Duyệt cũ gọi hàm này trước khi duyệt. Phiếu CHI bằng tiền thì từ chối và chỉ sang nút Chi. Phiếu không ra
-- tiền từ sổ (hoa hồng trả qua lương, cấn trừ) vẫn duyệt như trước vì chốt lương và hồ sơ trả phòng cần dấu đó.
CREATE OR REPLACE FUNCTION app_private.thu_chi_chan_duyet_v1(p_voucher uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ie public.income_expenses;
BEGIN
  SELECT * INTO v_ie FROM public.income_expenses WHERE id = p_voucher AND deleted_at IS NULL;
  IF NOT FOUND OR v_ie.type <> 'EXPENSE' OR v_ie.approval_status <> 'UNAPPROVED'
     OR COALESCE(v_ie.posting_mode, 'CASHBOOK') <> 'CASHBOOK' OR v_ie.posting_status = 'NOT_APPLICABLE'
     OR EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = v_ie.account_id AND a.is_virtual)
     OR NOT app_private.thu_chi_mot_duong_v1(v_ie.organization_id)
     -- Người không xem được phiếu thì để cửa cũ trả lời như trước, không lộ là có phiếu.
     OR NOT COALESCE(app_private.ie_supplement_can_read_v1(p_voucher), false) THEN
    RETURN;
  END IF;
  RAISE EXCEPTION '%: Phiếu chi không còn bước Duyệt. Bấm Chi, chọn sổ và thêm ảnh là tiền vào sổ.',
    app_private.thu_chi_ten_phieu_v1(v_ie.code, v_ie.name) USING ERRCODE = '55000', HINT = 'thu_chi_khong_con_buoc_duyet';
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_chan_duyet_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Ngày mà tiền của phiếu nằm trong sổ quỹ, để so với ngày chốt sổ. Phiếu CHI tính theo ngày GHI SỔ, không theo ngày
-- phiếu: phiếu tháng 12 chi trong tháng 1 thì đụng sổ của tháng 1, chốt sổ tháng 12 không được chặn nó. Chưa chi hoặc đã
-- hoàn tác thì sổ không có đồng nào của phiếu, nên không có ngày để so.
CREATE OR REPLACE FUNCTION app_private.thu_chi_ngay_vao_so_v1(p_ie public.income_expenses)
 RETURNS date
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
BEGIN
  -- Công tắc tắt thì giữ luật cũ: so ngày chốt sổ với ngày phiếu.
  IF p_ie.type IS DISTINCT FROM 'EXPENSE' OR NOT app_private.thu_chi_mot_duong_v1(p_ie.organization_id) THEN RETURN p_ie.voucher_date; END IF;
  IF p_ie.posting_status = 'POSTED' THEN
    RETURN COALESCE((SELECT p.posted_on FROM public.income_expense_postings p WHERE p.id = p_ie.active_posting_id_v2), p_ie.voucher_date);
  END IF;
  IF p_ie.approval_status <> 'APPROVED' OR p_ie.posting_status = 'REVERSED'
     -- Đang ở giữa một lượt Chi: ngày ghi sổ do dòng bút toán tự kiểm (income_expense_posting_lines_check_lock).
     OR EXISTS (SELECT 1 FROM app_private.ie_transition_authorization tk
                 WHERE tk.income_expense_id = p_ie.id AND tk.xid = pg_current_xact_id()) THEN
    RETURN NULL;
  END IF;
  RETURN p_ie.voucher_date;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_ngay_vao_so_v1(public.income_expenses) FROM PUBLIC, anon, authenticated, service_role;

-- Phiếu CHI chưa chi thì sổ để trống: người chi chọn sổ lúc bấm Chi. Cửa lập phiếu nào còn gắn sẵn sổ cũng về trống.
-- Chừa ba loại: sổ nội bộ (hoa hồng trả qua lương, cấn trừ), phiếu chia lợi nhuận (sổ tổng ghi sẵn sổ) và cọc giữ chỗ.
CREATE OR REPLACE FUNCTION app_private.thu_chi_so_de_trong_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
BEGIN
  -- Lưu lại đúng sổ đang có thì để yên (phiếu chờ có sẵn sổ từ trước khi đổi luật).
  IF TG_OP = 'UPDATE' THEN
    IF NEW.account_id IS NOT DISTINCT FROM OLD.account_id AND NEW.approval_status IS NOT DISTINCT FROM OLD.approval_status THEN
      RETURN NEW;
    END IF;
  END IF;
  IF COALESCE(NEW.system_source, '') NOT LIKE 'profit.%' AND NEW.shareholder_id IS NULL AND NEW.profit_manager_id IS NULL
     AND COALESCE(NEW.system_source, '') NOT LIKE 'reservation.%'
     AND COALESCE(NEW.posting_mode, 'CASHBOOK') = 'CASHBOOK'
     AND COALESCE(NEW.posting_status, 'UNPOSTED') = 'UNPOSTED' AND NEW.active_posting_id_v2 IS NULL
     AND app_private.thu_chi_mot_duong_v1(NEW.organization_id)
     AND NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = NEW.account_id AND a.is_virtual) THEN
    NEW.account_id := NULL;
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_so_de_trong_v1() FROM PUBLIC, anon, authenticated, service_role;

-- Báo «n phiếu chưa chi»: đếm MỘT lần khi giao dịch xong, theo trạng thái cuối của phiếu. Lập rồi chi ngay thì không bắn
-- tin chờ; chi cả loạt 60 phiếu thì mỗi người chỉ được đếm lại một lần, thay vì 60 lần như trigger theo dòng.
CREATE OR REPLACE FUNCTION app_private.thu_chi_dem_chua_chi_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ie  public.income_expenses;
  v_tap text;
  v_da  text := COALESCE(current_setting('ihome.thu_chi_dem', true), '');
  v_khu text;
  v_ds  uuid[] := '{}';
  v_u   uuid;
BEGIN
  SELECT * INTO v_ie FROM public.income_expenses WHERE id = NEW.id;
  IF NOT FOUND OR NOT app_private.thu_chi_mot_duong_v1(v_ie.organization_id) THEN RETURN NULL; END IF;

  -- Dấu «đã đếm» gắn với đúng tập phiếu đang chờ: tập đổi (trigger bị gọi sớm giữa giao dịch) thì đếm lại từ đầu.
  SELECT pg_current_xact_id()::text || ':' || v_ie.organization_id::text || ':'
         || md5(COALESCE(string_agg(w.id::text || ':' || w.total_amount::text, ',' ORDER BY w.id), ''))
    INTO v_tap
    FROM public.income_expenses w
   WHERE w.organization_id = v_ie.organization_id AND w.approval_status = 'UNAPPROVED' AND w.deleted_at IS NULL;
  IF split_part(v_da, '|', 1) <> v_tap THEN v_da := v_tap || '|'; END IF;

  -- Người đang có dòng đếm mở: số của họ phải đúng, kể cả khi hàng chờ ngắn đi.
  IF position('|mo|' IN v_da) = 0 THEN
    v_da := v_da || 'mo|';
    SELECT COALESCE(array_agg(DISTINCT n.user_id), '{}') INTO v_ds
      FROM public.notifications n
     WHERE n.organization_id = v_ie.organization_id AND n.metadata->>'kind' = 'ie_pending' AND n.status IS DISTINCT FROM 'READ';
  END IF;
  -- Phiếu còn chưa chi: báo thêm người xem xét chi của toà đó, trừ người vừa bấm và người lập.
  v_khu := COALESCE(v_ie.building_id::text, '-') || '/' || COALESCE(v_ie.maker_user_id, v_ie.user_id)::text;
  IF v_ie.approval_status = 'UNAPPROVED' AND v_ie.deleted_at IS NULL AND position('|' || v_khu || '|' IN v_da) = 0 THEN
    v_da := v_da || v_khu || '|';
    BEGIN
      v_ds := v_ds || app_private.ie_approver_ids_v1(v_ie.organization_id, v_ie.building_id,
                        array_remove(ARRAY[auth.uid(), COALESCE(v_ie.maker_user_id, v_ie.user_id)], NULL));
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'thu_chi_dem_chua_chi_v1: không tìm được người nhận (phiếu %): % %', v_ie.id, SQLSTATE, SQLERRM;
    END;
  END IF;
  FOR v_u IN SELECT DISTINCT x.id FROM unnest(v_ds) x(id) WHERE x.id IS NOT NULL LOOP
    CONTINUE WHEN position('|u' || v_u::text || '|' IN v_da) > 0;
    v_da := v_da || 'u' || v_u::text || '|';
    BEGIN
      PERFORM app_private.notify_ie_pending_refresh_v1(v_ie.organization_id, v_u);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'thu_chi_dem_chua_chi_v1: bỏ qua người nhận % (phiếu %): % %', v_u, v_ie.id, SQLSTATE, SQLERRM;
    END;
  END LOOP;
  PERFORM set_config('ihome.thu_chi_dem', v_da, true);
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_dem_chua_chi_v1() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2b. VÁ CÁC HÀM ĐANG CHẠY
-- ---------------------------------------------------------------------------
-- Vá thân hàm đang chạy: ghim md5 trước và sau. Thân đã là bản mới thì bỏ qua, thân lạ thì DỪNG, không đè.
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Một ảnh dùng được cho nhiều lần chi: lần đầu là chứng từ gốc, các lần sau trỏ về lần đầu.
    ('app_private.finance_v2_post_manual_voucher(income_expenses,uuid,uuid,uuid,date,uuid[],text)', 'c516d30bef09cc9ee2c04ace60fb37bd', 'b25d15f642ef36f7f6861a967cfd5b88', ARRAY[
ARRAY[$v0a$  v_ev_count integer := 0;
BEGIN$v0a$,
$v0b$  v_ev_count integer := 0;
  v_goc uuid;
BEGIN$v0b$],
ARRAY[$v1a$       AND e.state = 'FINALIZED'
     FOR UPDATE;$v1a$,
$v1b$       AND e.state IN ('FINALIZED', 'ATTACHED')
     FOR UPDATE;$v1b$],
ARRAY[$v2a$    INSERT INTO public.income_expense_posting_evidence (
      id, organization_id, posting_id, evidence_id, relation_kind, created_at
    ) VALUES (
      gen_random_uuid(), p_ie.organization_id, v_posting_id, v_ev, 'ORIGINAL', now()
    );$v2a$,
$v2b$    SELECT l.id INTO v_goc FROM public.income_expense_posting_evidence l
     WHERE l.evidence_id = v_ev AND l.relation_kind = 'ORIGINAL';
    INSERT INTO public.income_expense_posting_evidence (
      id, organization_id, posting_id, evidence_id, relation_kind, inherited_from_link_id, created_at
    ) VALUES (
      gen_random_uuid(), p_ie.organization_id, v_posting_id, v_ev,
      CASE WHEN v_goc IS NULL THEN 'ORIGINAL' ELSE 'INHERITED_LEGACY_DELTA' END, v_goc, now()
    );$v2b$]
    ]),
    -- Phiếu lập tay để trống sổ tới lúc bấm Chi: cho lõi Chi gắn sổ và lõi Hoàn tác trả sổ về trống.
    ('app_private.guard_income_expense_owned_payload()', 'cd0b68b9f0777cc697828bae142c8cac', '8e0b026b52c3c8f2b6fef813af31ceee', ARRAY[
ARRAY[$v0a$    -- ALLOWLIST, not denylist. t5_08 widened: lifecycle metadata$v0a$,
$v0b$    -- 25/12/2026: sổ quỹ chỉ đổi ở hai lúc, bấm Chi và hoàn tác. Điều kiện nằm trọn trong hàm dưới.
    if new.account_id is distinct from old.account_id
       and app_private.thu_chi_doi_so_hop_le_v1(old, new) then
      return new;
    end if;

    -- ALLOWLIST, not denylist. t5_08 widened: lifecycle metadata$v0b$]
    ]),
    -- Form Thu chi: phiếu chi sinh ở Chưa chi rồi chi ngay khi đủ ảnh và người lập giữ sổ đã chọn.
    ('public.create_income_expense_v1(text,text,uuid,uuid,uuid,uuid,text,text,text,uuid,jsonb,boolean,text,date,jsonb,text)', '2a410d8a20e58251ec8fa5974078c00e', '54b6dfe6ec214b4e1a82db74b90a82e4', ARRAY[
ARRAY[$v0a$  v_spend_gate jsonb;  -- G5 26/09/2026: cổng bộ máy chi$v0a$,
$v0b$  v_spend_gate jsonb;  -- G5 26/09/2026: cổng bộ máy chi
  v_so_chon uuid := p_account_id;   -- 25/12/2026: sổ người lập đã chọn
  v_mot_duong boolean := false;     -- 25/12/2026: phiếu chi theo một đường thu chi$v0b$],
ARRAY[$v1a$  SELECT b.organization_id

    INTO v_org

    FROM public.buildings b$v1a$,
$v1b$  -- 25/12/2026: phiếu chi lập xong là chi ngay trong cùng lượt, bước chi khoá công ty kiểu độc quyền. Lấy đúng kiểu
  -- khoá đó từ đầu, nếu không hai người lưu cùng lúc cùng giữ khoá chia sẻ ở dưới rồi chờ chéo nhau.
  IF p_type = 'EXPENSE' THEN
    PERFORM app_private.lock_org_for_decision_v1(b.organization_id)
       FROM public.buildings b
      WHERE b.id = p_building_id AND app_private.thu_chi_mot_duong_v1(b.organization_id);
  END IF;

  SELECT b.organization_id

    INTO v_org

    FROM public.buildings b$v1b$],
ARRAY[$v2a$  IF p_account_id IS NOT NULL THEN

    SELECT a.user_id, a.lock_date$v2a$,
$v2b$  -- 25/12/2026: phiếu chi sinh ra để trống sổ. Sổ đã chọn chỉ dùng cho bước chi ngay ở cuối hàm.
  v_mot_duong := p_type = 'EXPENSE' AND app_private.thu_chi_mot_duong_v1(v_org);
  IF v_mot_duong THEN p_account_id := NULL; END IF;

  IF p_account_id IS NOT NULL THEN

    SELECT a.user_id, a.lock_date$v2b$],
ARRAY[$v3a$    'account_id', p_account_id,$v3a$,
$v3b$    'account_id', v_so_chon,$v3b$],
ARRAY[$v4a$      v_org, p_building_id, 'EXPENSE', 'create_income_expense_v1', NULL, p_account_id,$v4a$,
$v4b$      v_org, p_building_id, 'EXPENSE', 'create_income_expense_v1', NULL, v_so_chon,$v4b$],
ARRAY[$v5a$  THEN v_birth_status:='UNAPPROVED'; END IF;$v5a$,
$v5b$  THEN v_birth_status:='UNAPPROVED'; END IF;
  IF v_mot_duong THEN v_birth_status := 'UNAPPROVED'; END IF;$v5b$],
ARRAY[$v6a$    CASE WHEN v_birth_status = 'APPROVED'$v6a$,
$v6b$    CASE WHEN v_mot_duong THEN 'Lập phiếu chi'
         WHEN v_birth_status = 'APPROVED'$v6b$],
ARRAY[$v7a$         ELSE 'Tạo phiếu NHÁP chờ duyệt (hạng mục đặc biệt hoặc chi vượt ngưỡng)' END);$v7a$,
$v7b$         ELSE 'Tạo phiếu NHÁP chờ duyệt (hạng mục đặc biệt hoặc chi vượt ngưỡng)' END);

  -- 25/12/2026: lập và chi là một lần bấm khi đã có ảnh và người lập giữ sổ; thiếu một điều thì phiếu nằm ở Chưa chi.
  IF v_mot_duong THEN
    PERFORM app_private.thu_chi_chi_ngay_v1(v_row.id, v_so_chon);
    SELECT * INTO v_row FROM public.income_expenses WHERE id = v_row.id;
  END IF;$v7b$]
    ]),
    -- Cửa lập phiếu kiểu cũ: cùng luật sinh. Bản nháp của Copilot giữ nguyên.
    ('public.ie_compat_insert_v2(jsonb,jsonb)', '342adaf725191f931739db5ef8c54620', '4ff38778419cfcd340c9f5460ebc20fa', ARRAY[
ARRAY[$v0a$  v_item_amount      numeric;
BEGIN$v0a$,
$v0b$  v_item_amount      numeric;
  v_mot_duong        boolean := false;  -- 25/12/2026: phiếu chi theo một đường thu chi
  v_so_chon          uuid;              -- sổ người lập đã chọn
BEGIN$v0b$],
ARRAY[$v1a$  -- Preserve the existing possession guard for callers that select a book.$v1a$,
$v1b$  -- 25/12/2026: phiếu chi sinh ra để trống sổ; sổ đã chọn dùng cho bước chi ngay ở cuối hàm.
  v_mot_duong := NOT v_copilot_draft AND upper(COALESCE(p_row ->> 'type', '')) = 'EXPENSE'
                 AND app_private.thu_chi_mot_duong_v1(v_org);
  IF v_mot_duong THEN
    PERFORM app_private.lock_org_for_decision_v1(v_org);  -- cùng kiểu khoá với bước chi ngay
    v_so_chon := NULLIF(p_row ->> 'account_id', '')::uuid;
    p_row := p_row - 'account_id';
  END IF;

  -- Preserve the existing possession guard for callers that select a book.$v1b$],
ARRAY[$v2a$    'shareholder_id', 'profit_manager_id',$v2a$,
$v2b$    'shareholder_id', 'profit_manager_id',
    -- 25/12/2026: các cột nối phiếu với bảng lương, phiên bàn giao, dấu kiểm và bản đếm cũng chỉ do máy chủ ghi.
    'salary_staff_id', 'salary_role', 'handover_id', 'handover_transfer_id', 'reversal_of_income_expense_id',
    'cancellation_kind', 'verified_at', 'verified_by', 'verified_by_name', 'verified_note',
    'approval_version', 'posting_version', 'review_version',$v2b$],
ARRAY[$v3a$  RETURN jsonb_build_object(
    'id', v_id,$v3a$,
$v3b$  IF v_mot_duong THEN PERFORM app_private.thu_chi_chi_ngay_v1(v_id, v_so_chon); END IF;

  RETURN jsonb_build_object(
    'id', v_id,$v3b$]
    ]),
    -- Ví công ty: phiếu chưa chi để trống sổ là hợp lệ, và bấm lại vẫn tìm thấy phiếu đó.
    ('public.create_company_wallet_voucher(uuid,uuid,text,jsonb)', 'e0916f9ac9f73844c79fd38e33f2d01b', '87e20dcd31112a0d749a39a3fa25321d', ARRAY[
ARRAY[$v0a$voucher.account_id IS DISTINCT FROM wallet.account_id OR$v0a$,
$v0b$(voucher.account_id IS DISTINCT FROM wallet.account_id AND NOT (voucher.type='EXPENSE' AND voucher.account_id IS NULL)) OR$v0b$],
ARRAY[$v1a$  IF voucher.id IS NULL THEN RAISE EXCEPTION 'company_wallet_permission: voucher' USING ERRCODE='42501'; END IF;$v1a$,
$v1b$  -- 25/12/2026: phiếu chưa chi không nằm ở sổ nào nên danh sách theo sổ không thấy; người lập vẫn thấy phiếu của mình.
  IF voucher.id IS NULL THEN
   SELECT * INTO voucher FROM public.income_expenses v WHERE v.id=cached.voucher_id AND v.organization_id=p_organization_id
    AND v.deleted_at IS NULL AND v.account_id IS NULL AND v.user_id=u;
  END IF;
  IF voucher.id IS NULL THEN RAISE EXCEPTION 'company_wallet_permission: voucher' USING ERRCODE='42501'; END IF;$v1b$]
    ]),
    -- Đóng điện nước: cùng luật sinh. Vượt trần chỉ ghi lên phiếu, không giữ phiếu lại.
    ('public.pay_utility_bill(uuid,text,numeric,text,date,text,text,uuid,jsonb,uuid)', '3fd64608caa3be294693951acd03aca5', '808d8e1bdb5656049f4bd7feaf0a462a', ARRAY[
ARRAY[$v0a$  v_ceiling_verdict text;
BEGIN$v0a$,
$v0b$  v_ceiling_verdict text;
  v_mot_duong boolean := false;  -- 25/12/2026: một đường thu chi
BEGIN$v0b$],
ARRAY[$v1a$Nếu phiếu cũ đang chờ duyệt thì DUYỆT nó; nếu phiếu cũ sai thì HUỶ nó rồi đóng lại.$v1a$,
$v1b$Nếu phiếu cũ chưa chi thì bấm Chi phiếu đó; nếu phiếu cũ sai thì huỷ nó rồi đóng lại.$v1b$],
ARRAY[$v2a$THEN 'đang chờ duyệt' ELSE 'đã duyệt' END,$v2a$,
$v2b$THEN 'chưa chi' ELSE 'đã chi' END,$v2b$],
ARRAY[$v3a$  -- Sổ ghi chi (mặc định "…Thu" caller)
  IF p_account_id IS NOT NULL THEN$v3a$,
$v3b$  -- 25/12/2026: phiếu sinh ở Chưa chi, sổ để trống; sổ đã chọn dùng cho bước chi ngay ở cuối hàm.
  v_mot_duong := app_private.thu_chi_mot_duong_v1(v_org);
  IF v_mot_duong THEN
    PERFORM app_private.lock_org_for_decision_v1(v_org);  -- cùng kiểu khoá với bước chi ngay
    v_acc := NULL;
  -- Sổ ghi chi (mặc định "…Thu" caller)
  ELSIF p_account_id IS NOT NULL THEN$v3b$],
ARRAY[$v4a$    v_org, p_building_id, 'EXPENSE', 'pay_utility_bill', 'utility.bill', v_acc,$v4a$,
$v4b$    v_org, p_building_id, 'EXPENSE', 'pay_utility_bill', 'utility.bill', COALESCE(v_acc, p_account_id),$v4b$],
ARRAY[$v5a$  IF NOT app_private.manager_collaboration_fee_auto_allowed_v1(p_building_id) THEN$v5a$,
$v5b$  IF v_mot_duong OR NOT app_private.manager_collaboration_fee_auto_allowed_v1(p_building_id) THEN$v5b$],
ARRAY[$v6a$                 || ' — phiếu chuyển CHỜ DUYỆT.'$v6a$,
$v6b$                 || CASE WHEN v_mot_duong THEN '' ELSE ' — phiếu chuyển CHỜ DUYỆT.' END$v6b$],
ARRAY[$v7a$  SELECT code, total_amount INTO v_code, v_total FROM income_expenses WHERE id = v_voucher;$v7a$,
$v7b$  IF v_mot_duong THEN PERFORM app_private.thu_chi_chi_ngay_v1(v_voucher, p_account_id); END IF;

  SELECT code, total_amount, account_id INTO v_code, v_total, v_acc FROM income_expenses WHERE id = v_voucher;$v7b$],
ARRAY[$v8a$'Đóng ' || lower(v_type_nm) || ' (NCC) — kỳ '$v8a$,
$v8b$v_type_nm || ' (NCC) — kỳ '$v8b$],
ARRAY[$v9a$'Đóng ' || lower(v_type_nm) || ' kỳ '$v9a$,
$v9b$v_type_nm || ' kỳ '$v9b$],
ARRAY[$v10a$    'ceilingVerdict', v_ceiling_verdict,$v10a$,
$v10b$    'ceilingVerdict', v_ceiling_verdict,
    'posting_id', (SELECT ie.active_posting_id_v2 FROM income_expenses ie WHERE ie.id = v_voucher),$v10b$]
    ]),
    -- Đóng phí theo kỳ: cùng luật sinh; sổ là sổ người bấm chọn, không chọn thì sổ mặc định của ô phí.
    ('public.pay_period_fee(uuid,text,numeric,text,text,date,text,text,uuid,jsonb,boolean)', '6f04d52d042f929452339f8ec4f55d78', '3d27098dee143c5b33a2785bf4265910', ARRAY[
ARRAY[$v0a$  v_spend_gate jsonb;  -- G5 26/09/2026: cổng bộ máy chi$v0a$,
$v0b$  v_spend_gate jsonb;  -- G5 26/09/2026: cổng bộ máy chi
  v_mot_duong boolean := false;  -- 25/12/2026: một đường thu chi
  v_so_chon  uuid;               -- sổ sẽ chi ngay nếu người bấm giữ sổ đó$v0b$],
ARRAY[$v1a$Kỳ này đang có % phiếu đã duyệt, tổng %đ. Hãy duyệt/huỷ phiếu cũ, hoặc nhờ chủ tổ chức bấm.$v1a$,
$v1b$Kỳ này đang có % phiếu, tổng %đ. Hãy chi hoặc huỷ phiếu cũ, hoặc nhờ chủ tổ chức bấm.$v1b$],
ARRAY[$v2a$  -- Sổ ghi chi
  IF p_account_id IS NOT NULL THEN$v2a$,
$v2b$  -- 25/12/2026: phiếu sinh ở Chưa chi, sổ để trống. Sổ để chi ngay: sổ người bấm chọn, không chọn thì sổ mặc định của
  -- ô phí này; người bấm không giữ sổ đó thì phiếu nằm ở Chưa chi.
  v_mot_duong := app_private.thu_chi_mot_duong_v1(v_org);
  IF v_mot_duong THEN
    PERFORM app_private.lock_org_for_decision_v1(v_org);  -- cùng kiểu khoá với bước chi ngay
    v_so_chon := COALESCE(p_account_id, (SELECT fa.default_account_id FROM building_fee_accounts fa
                   WHERE fa.building_id = p_building_id AND fa.fee_category = p_category_key AND fa.deleted_at IS NULL LIMIT 1));
    IF NOT app_private.thu_chi_giu_so_v1(v_org, v_so_chon, auth.uid()) THEN v_so_chon := NULL; END IF;
  -- Sổ ghi chi
  ELSIF p_account_id IS NOT NULL THEN$v2b$],
ARRAY[$v3a$     NULL, v_acc, v_owner)$v3a$,
$v3b$     NULL, COALESCE(v_acc, v_so_chon), v_owner)$v3b$],
ARRAY[$v4a$    v_org, p_building_id, 'EXPENSE', 'pay_period_fee', 'fixed_fee', v_acc, v_vdate,$v4a$,
$v4b$    v_org, p_building_id, 'EXPENSE', 'pay_period_fee', 'fixed_fee', COALESCE(v_acc, v_so_chon), v_vdate,$v4b$],
ARRAY[$v5a$  IF COALESCE((v_spend_gate->>'enforce')::boolean, false) THEN
    IF v_spend_gate->>'status' = 'APPROVED' THEN$v5a$,
$v5b$  IF v_mot_duong THEN
    v_posting := app_private.thu_chi_chi_ngay_v1(v_voucher, v_so_chon);
  ELSIF COALESCE((v_spend_gate->>'enforce')::boolean, false) THEN
    IF v_spend_gate->>'status' = 'APPROVED' THEN$v5b$],
ARRAY[$v6a$  SELECT code, total_amount INTO v_code, v_total FROM income_expenses WHERE id = v_voucher;$v6a$,
$v6b$  SELECT code, total_amount INTO v_code, v_total FROM income_expenses WHERE id = v_voucher;
  IF v_mot_duong AND v_posting IS NOT NULL THEN v_acc := v_so_chon; END IF;$v6b$],
ARRAY[$v7a$    'status_note', CASE
      WHEN COALESCE((v_spend_gate->>'enforce')::boolean, false)$v7a$,
$v7b$    'status_note', CASE
      WHEN v_mot_duong AND v_posting IS NOT NULL THEN 'Đã chi và vào sổ quỹ.'
      WHEN v_mot_duong THEN 'Đã lưu phiếu, chưa chi. Chọn sổ, thêm ảnh rồi bấm Chi.'
      WHEN COALESCE((v_spend_gate->>'enforce')::boolean, false)$v7b$]
    ]),
    -- Nút trả tiền ở trang Đóng phí gọi đúng lõi Chi.
    ('public.pay_draft_fee_voucher(uuid,uuid,jsonb)', 'ec0dc136d1237987de684ab1c64551b6', '3ac7ddd69920b246dc284fbb8cd8c536', ARRAY[
ARRAY[$v0a$  v_code  text;
BEGIN$v0a$,
$v0b$  v_code  text;
  v_ie    public.income_expenses;
BEGIN$v0b$],
ARRAY[$v1a$    RAISE EXCEPTION 'Phiếu không ở trạng thái nháp (hiện: %)', v_st;
  END IF;$v1a$,
$v1b$    RAISE EXCEPTION 'Phiếu không ở trạng thái nháp (hiện: %)', v_st;
  END IF;

  -- 25/12/2026: một đường thu chi, cửa này chỉ còn chuyển lời cho lõi Chi.
  SELECT * INTO v_ie FROM income_expenses ie WHERE ie.id = p_voucher_id;
  IF app_private.thu_chi_mot_duong_v1(v_ie.organization_id) THEN
    PERFORM app_private.thu_chi_chi_loi_v1(jsonb_build_object(
      'voucherId', p_voucher_id, 'cashbookId', p_account_id,
      'postedOn', (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,
      'attachmentUrls', COALESCE(p_attachments, '[]'::jsonb),
      'idempotencyKey', 'phi:' || p_voucher_id::text || ':' || v_ie.approval_version::text || ':' || v_ie.posting_version::text));
    RETURN jsonb_build_object('ok', true, 'voucher_id', p_voucher_id, 'code', v_ie.code);
  END IF;$v1b$]
    ]),
    -- Máy không tự đưa tiền vào sổ nữa: người giữ sổ bấm Chi kèm ảnh.
    ('app_private.special_fee_approve_and_post_v1(uuid,text)', '6ca741e1ce9d789e97bb43cdf66b43de', 'ab99c867c35e0a12bf246f10e19bc283', ARRAY[
ARRAY[$v0a$  -- ══ (2) REPLAY — phải kiểm bút toán còn SỐNG, không chỉ còn con trỏ ══$v0a$,
$v0b$  -- 25/12/2026: một đường thu chi, tiền chỉ vào sổ khi người giữ sổ bấm Chi kèm ảnh.
  IF v_ie.active_posting_id_v2 IS NULL AND app_private.thu_chi_mot_duong_v1(v_ie.organization_id) THEN
    RETURN NULL;
  END IF;

  -- ══ (2) REPLAY — phải kiểm bút toán còn SỐNG, không chỉ còn con trỏ ══$v0b$]
    ]),
    -- Sinh phí hàng loạt: phiếu nằm ở Chưa chi.
    ('public.generate_special_fees_v1(text,uuid[],text,uuid)', 'f47adeb89d8aa0c274035ac05670961c', '9e762151ba99215484c654cfe2e94f41', ARRAY[
ARRAY[$v0a$    IF v_acc IS NOT NULL AND app_private.manager_collaboration_fee_auto_allowed_v1(r.building_id) THEN$v0a$,
$v0b$    IF v_acc IS NOT NULL AND NOT app_private.thu_chi_mot_duong_v1(v_org) AND app_private.manager_collaboration_fee_auto_allowed_v1(r.building_id) THEN$v0b$],
ARRAY[$v1a$    'note', CASE WHEN v_acc IS NULL$v1a$,
$v1b$    'note', CASE WHEN app_private.thu_chi_mot_duong_v1(v_org)
      THEN 'Phiếu sinh ra ở Chưa chi. Chọn sổ, thêm ảnh rồi bấm Chi.'
      WHEN v_acc IS NULL$v1b$]
    ]),
    -- Phiếu chi lặp hằng tháng sinh ở Chưa chi, không tự trừ sổ; phiếu nghi trùng chưa tính vào lợi nhuận tới khi có người xem.
    ('public.generate_recurring_vouchers(uuid)', '51a1859afc6a8f5d8f57003988cf8719', '975df63001a1c9650016f5c49adb04db', ARRAY[
ARRAY[$v0a$  v_tu_duyet   boolean;  -- 22/10/2026: phiếu cha cho tự duyệt VÀ không cần rà
BEGIN$v0a$,
$v0b$  v_tu_duyet   boolean;  -- 22/10/2026: phiếu cha cho tự duyệt VÀ không cần rà
  v_mot_duong  boolean;  -- 25/12/2026: phiếu chi lặp sinh ở Chưa chi, người giữ sổ bấm Chi
BEGIN
  -- 25/12/2026: khoá các phiếu cha theo mã trước vòng lặp, cùng thứ tự với nút Chi nhiều phiếu, để hai bên không chờ chéo.
  PERFORM 1 FROM income_expenses ie
    WHERE ie.repeat_cycle <> 'NONE' AND ie.deleted_at IS NULL AND ie.repeat_parent_id IS NULL
      AND ie.approval_status IN ('APPROVED', 'UNAPPROVED')
      AND (p_user_id IS NULL OR ie.user_id = p_user_id) AND (ie.repeat_infinity OR ie.repeat_count > 0)
    ORDER BY ie.id FOR NO KEY UPDATE;
$v0b$],
ARRAY[$v1a$      AND ie.approval_status = 'APPROVED'$v1a$,
$v1b$      -- 25/12/2026: phiếu gốc chưa chi vẫn là lịch lặp đang chạy.
      AND (ie.approval_status = 'APPROVED'
           OR (ie.type = 'EXPENSE' AND ie.approval_status = 'UNAPPROVED' AND app_private.thu_chi_mot_duong_v1(ie.organization_id)))$v1b$],
ARRAY[$v2a$    k := 1;
    LOOP$v2a$,
$v2b$    v_mot_duong := parent.type = 'EXPENSE' AND app_private.thu_chi_mot_duong_v1(parent.organization_id);
    k := 1;
    LOOP$v2b$],
ARRAY[$v3a$            v_can_ra := '[Cần rà trước khi duyệt] ' || v_can_ra
                        || ' Máy không tự duyệt, chưa ghi sổ quỹ.';$v3a$,
$v3b$            v_can_ra := CASE WHEN v_mot_duong THEN '[Cần rà trước khi chi] ' ELSE '[Cần rà trước khi duyệt] ' END || v_can_ra
                        || CASE WHEN v_mot_duong THEN ' Phiếu chưa vào sổ quỹ.' ELSE ' Máy không tự duyệt, chưa ghi sổ quỹ.' END;$v3b$],
ARRAY[$v4a$          v_tu_duyet := parent.repeat_auto_approve AND v_can_ra IS NULL;$v4a$,
$v4b$          v_tu_duyet := parent.repeat_auto_approve AND v_can_ra IS NULL AND NOT v_mot_duong;$v4b$],
ARRAY[$v5a$          IF v_can_ra IS NOT NULL THEN
            v_status := 'UNAPPROVED';$v5a$,
$v5b$          IF v_can_ra IS NOT NULL OR v_mot_duong THEN
            v_status := 'UNAPPROVED';$v5b$],
ARRAY[$v6a$            approval_status, approved_at, approved_by,$v6a$,
$v6b$            approval_status, review_state, approved_at, approved_by,$v6b$],
ARRAY[$v7a$            v_status,
            CASE WHEN v_status = 'APPROVED' THEN now() ELSE NULL END,$v7a$,
$v7b$            v_status,
            CASE WHEN v_mot_duong AND v_can_ra IS NOT NULL THEN 'CHANGES_REQUESTED' END,
            CASE WHEN v_status = 'APPROVED' THEN now() ELSE NULL END,$v7b$],
ARRAY[$v8a$            parent.attachments,$v8a$,
$v8b$            CASE WHEN v_mot_duong THEN '[]'::jsonb ELSE parent.attachments END,  -- ảnh của kỳ trước không phải chứng từ của kỳ này$v8b$],
ARRAY[$v9a$          WHERE ii.income_expense_id = parent.id;

          RETURN QUERY SELECT parent.id, v_child, v_target;$v9a$,
$v9b$          WHERE ii.income_expense_id = parent.id;

          -- Tháng đã chốt lợi nhuận theo luật cũ: không sinh phiếu không bao giờ chi được.
          IF v_mot_duong THEN
            PERFORM 1 FROM income_expenses x
             WHERE x.id = v_child AND app_private.thu_chi_thang_da_chot_v1(x, 'lập phiếu') IS NOT NULL;
            IF FOUND THEN RAISE EXCEPTION 'Tháng % đã chốt lợi nhuận', to_char(v_target, 'MM/YYYY'); END IF;
          END IF;

          RETURN QUERY SELECT parent.id, v_child, v_target;$v9b$]
    ]),
    -- Cửa duyệt cũ: phiếu chi bằng tiền thì chỉ sang nút Chi.
    ('public.approve_voucher(uuid)', '8845e061cebc9473992dd08f61952464', 'e72dd6e9a70f5acbd30e5e1c84712f82', ARRAY[
ARRAY[$v0a$  -- Câu 25 (chủ chốt 21/10/2026): phiếu CHI từ ngưỡng tự duyệt trở lên phải do người có
  -- quyền duyệt duyệt — người lập không có quyền duyệt không tự duyệt phiếu của mình.
  IF v_exists AND app_private.ie_self_approve_over_threshold_blocked_v1(voucher_id) THEN$v0a$,
$v0b$  -- 25/12/2026: phiếu chi bằng tiền không còn bước duyệt riêng.
  PERFORM app_private.thu_chi_chan_duyet_v1(voucher_id);

  -- Câu 25 (chủ chốt 21/10/2026): phiếu CHI từ ngưỡng tự duyệt trở lên phải do người có
  -- quyền duyệt duyệt — người lập không có quyền duyệt không tự duyệt phiếu của mình.
  IF v_exists AND app_private.ie_self_approve_over_threshold_blocked_v1(voucher_id) THEN$v0b$]
    ]),
    ('public.approve_income_expense_v1(uuid)', '2171fa6ecc4d8110c783320f333d52fa', '2475bc187950555b3662820d06851065', ARRAY[
ARRAY[$v0a$  -- t5_26: phiếu đang chờ engine → chỉ quyết qua màn Chờ duyệt$v0a$,
$v0b$  -- 25/12/2026: phiếu chi bằng tiền không còn bước duyệt riêng.
  perform app_private.thu_chi_chan_duyet_v1(v_row.id);

  -- t5_26: phiếu đang chờ engine → chỉ quyết qua màn Chờ duyệt$v0b$]
    ]),
    ('public.approve_income_expense_v2(uuid,bigint,text)', 'f22c6db558d841e8ab4f28a8a971dc17', '5fd64c7a4abaae15c57b71eb7a40c64a', ARRAY[
ARRAY[$v0a$  PERFORM app_private.assert_income_expense_flow_owner_v2(p_voucher, 'CANONICAL_INCOME_EXPENSE');$v0a$,
$v0b$  -- 25/12/2026: phiếu chi bằng tiền không còn bước duyệt riêng.
  PERFORM app_private.thu_chi_chan_duyet_v1(p_voucher);

  PERFORM app_private.assert_income_expense_flow_owner_v2(p_voucher, 'CANONICAL_INCOME_EXPENSE');$v0b$]
    ]),
    ('public.decide_owned_income_expense_v2(uuid,text,text,text)', '513ec6f541f0f70d7cab77aa0363fd41', '12619d8d1dad2ca964cc68526af05bf5', ARRAY[
ARRAY[$v0a$  -- Approver capability trong scope toà của phiếu (đồng bộ approve v2).$v0a$,
$v0b$  -- 25/12/2026: phiếu chi bằng tiền không còn bước duyệt riêng.
  IF p_decision = 'approve' THEN PERFORM app_private.thu_chi_chan_duyet_v1(p_voucher); END IF;

  -- Approver capability trong scope toà của phiếu (đồng bộ approve v2).$v0b$]
    ]),
    -- Bỏ duyệt một phiếu chi đã vào sổ chính là Hoàn tác: đi đúng lõi đó, cùng luật ai được làm.
    ('public.unapprove_voucher(uuid,bigint)', 'abfd2a6a428aed3b643a7324eec67676', '6a26a41ee95bc7ac13cceb433e620a6f', ARRAY[
ARRAY[$v0a$  UPDATE public.income_expenses ie$v0a$,
$v0b$  -- 25/12/2026: phiếu chi đã vào sổ thì bỏ duyệt chính là Hoàn tác.
  IF v_row.type = 'EXPENSE' AND v_row.posting_status = 'POSTED' AND app_private.thu_chi_mot_duong_v1(v_row.organization_id) THEN
    PERFORM app_private.thu_chi_hoan_tac_loi_v1(voucher_id, 'Bỏ duyệt phiếu chi', 'bo-duyet:' || voucher_id::text || ':' || v_row.posting_version::text);
    RETURN;
  END IF;

  UPDATE public.income_expenses ie$v0b$]
    ]),
    -- Khôi phục phiếu chi: về Chưa chi, người giữ sổ bấm Chi thì tiền mới vào sổ.
    ('public.restore_income_expense(uuid)', '9f79d45d428515a1fbfadde654cd4f4a', 'c22c329f08bad2820c6d3b99a34aec0b', ARRAY[
ARRAY[$v0a$  v_existing_payment uuid; v_actor_name text; v_note text; v_org uuid;$v0a$,
$v0b$  v_existing_payment uuid; v_actor_name text; v_note text; v_org uuid;
  v_mot boolean := false;  -- 25/12/2026: phiếu chi theo một đường thu chi$v0b$],
ARRAY[$v1a$  if v_rec.approval_status <> 'CANCELLED' then$v1a$,
$v1b$  -- 25/12/2026: phiếu có hồ sơ gốc đi kèm (bảng lương, phiên bàn giao, chia lợi nhuận) huỷ là hồ sơ đã đổi theo;
  -- dựng lại một mình phiếu thì hồ sơ lệch. Lập lại từ trang của nó.
  if exists (select 1 from public.income_expenses x where x.id = p_id and app_private.thu_chi_mot_duong_v1(x.organization_id)
              and (x.salary_staff_id is not null or x.handover_transfer_id is not null or coalesce(x.system_source, '') like 'profit.%')) then
    raise exception 'Phiếu này gắn với bảng lương, phiên bàn giao hoặc kỳ chia lợi nhuận. Lập lại từ trang đó, không khôi phục riêng.' using errcode = '55000';
  end if;
  if v_rec.approval_status <> 'CANCELLED' then$v1b$],
ARRAY[$v2a$  v_org := v_rec.organization_id;$v2a$,
$v2b$  v_org := v_rec.organization_id;
  v_mot := v_rec.type = 'EXPENSE' and app_private.thu_chi_mot_duong_v1(v_org)
           and exists (select 1 from public.income_expenses x where x.id = p_id and coalesce(x.posting_mode, 'CASHBOOK') = 'CASHBOOK');$v2b$],
ARRAY[$v3a$     set approval_status='APPROVED', approved_by=auth.uid(), approved_at=now()$v3a$,
$v3b$     set approval_status = case when v_mot then 'UNAPPROVED' else 'APPROVED' end,
         approved_by = case when v_mot then null else auth.uid() end,
         approved_at = case when v_mot then null else now() end,
         review_state = case when v_mot then 'PENDING' else review_state end$v3b$],
ARRAY[$v4a$      'CANCELLED', 'APPROVED', v_note);$v4a$,
$v4b$      'CANCELLED', case when v_mot then 'UNAPPROVED' else 'APPROVED' end, v_note);$v4b$]
    ]),
    -- Chốt lương: hoa hồng chưa chi phải được chọn cách trả trước, câu báo đúng với luật mới.
    ('public.lock_salary_month_v1(date,jsonb,text)', '0261d940a0fc8114b62a7c5fd5ef59da', 'f9294014117c693b7c4075b6db617d8b', ARRAY[
ARRAY[$v0a$       and ie.account_id is null
       and ie.id in ($v0a$,
$v0b$       and (ie.account_id is null
            or (app_private.thu_chi_mot_duong_v1(v_org) and coalesce(ie.posting_mode, 'CASHBOOK') = 'CASHBOOK'))
       and ie.id in ($v0b$],
ARRAY[$v1a$    if v_missing is not null then
      raise exception 'Các phiếu hoa hồng sau CHƯA CHỌN SỔ QUỸ — bổ sung rồi mới chốt được: %', v_missing$v1a$,
$v1b$    if v_missing is not null then
      if app_private.thu_chi_mot_duong_v1(v_org) then
        raise exception 'Hoa hồng chưa chi từ sổ quỹ và chưa chuyển sang trả qua lương: %. Chọn cách trả cho từng phiếu rồi chốt lương.', v_missing
          using errcode = '55000';
      end if;
      raise exception 'Các phiếu hoa hồng sau CHƯA CHỌN SỔ QUỸ — bổ sung rồi mới chốt được: %', v_missing$v1b$]
    ]),
    -- Số đã trả của kỳ lương: tra theo đúng lần trả, vì dấu trên bảng lương chỉ giữ phiếu mới nhất.
    ('app_private.accrue_salary_paid_on_approve()', '667cd45efb64fa01cab25038ad777dd0', '0bba9b5ecad60380d4f9aca4aec5c9bc', ARRAY[
ARRAY[$v0a$                 and it.description = 'Tiền thực nhận'),
             new.total_amount, 0)
      into v_take_home;

    -- KỲ LƯƠNG — nguồn đúng là DẤU payout_voucher_id do writer đóng lúc submit
    -- (chi-trước lương tháng sau: voucher_date KHÔNG suy ra được kỳ — bug bắt được
    -- test B2 2026-07-19: phiếu kỳ 08 trả ngày 19/07 bị gạch nhầm kỳ 06).
    -- Fallback heuristic theo voucher_date CHỈ cho phiếu legacy (không có dấu).
    select id into v_sm_id from public.salary_monthly
     where payout_voucher_id = new.id limit 1;
    if v_sm_id is null then
      select id into v_sm_id
        from public.salary_monthly
       where staff_id = new.salary_staff_id
         and period_month <= date_trunc('month', new.voucher_date)::date
       order by period_month desc
       limit 1;
    end if;$v0a$,
$v0b$                 and it.description LIKE 'Tiền thực nhận%'),
             new.total_amount, 0)
      into v_take_home;

    -- KỲ LƯƠNG — nguồn đúng là DẤU payout_voucher_id do writer đóng lúc submit
    -- (chi-trước lương tháng sau: voucher_date KHÔNG suy ra được kỳ — bug bắt được
    -- test B2 2026-07-19: phiếu kỳ 08 trả ngày 19/07 bị gạch nhầm kỳ 06).
    -- 25/12/2026: tra theo lần trả lương (canonical_write_operations), rồi tới dấu, cuối cùng mới đoán theo ngày.
    v_sm_id := app_private.thu_chi_ky_luong_v1(new.id);$v0b$],
ARRAY[$v1a$                 and it.description = 'Tiền thực nhận'),
             new.total_amount, 0)
      into v_take_home;
    -- Trừ trên CÙNG row nhánh cộng đã chọn: ưu tiên DẤU, fallback heuristic.
    -- KHÔNG xoá dấu (writer sở hữu linkage; trigger chỉ mirror tiền) — nhờ đó
    -- duyệt lại sau khi bỏ duyệt vẫn tìm đúng kỳ.
    select id into v_sm_id from public.salary_monthly
     where payout_voucher_id = new.id limit 1;
    if v_sm_id is null then
      select id into v_sm_id
        from public.salary_monthly
       where staff_id = new.salary_staff_id
         and period_month <= date_trunc('month', new.voucher_date)::date
       order by period_month desc
       limit 1;
    end if;$v1a$,
$v1b$                 and it.description LIKE 'Tiền thực nhận%'),
             new.total_amount, 0)
      into v_take_home;
    -- Trừ trên CÙNG row nhánh cộng đã chọn: ưu tiên DẤU, fallback heuristic.
    -- KHÔNG xoá dấu (writer sở hữu linkage; trigger chỉ mirror tiền) — nhờ đó
    -- duyệt lại sau khi bỏ duyệt vẫn tìm đúng kỳ.
    v_sm_id := app_private.thu_chi_ky_luong_v1(new.id);$v1b$]
    ]),
    -- Phiếu chi tháng 12 trả trong tháng 1 không bị ngày chốt sổ tháng 12 chặn.
    ('public.income_expenses_check_lock()', '4251fd5b78874cc574b9e2b85912efb2', 'adaa68fbe4a2dbe995904bd5ea9b9444', ARRAY[
ARRAY[$v0a$      SELECT CASE WHEN TG_OP <> 'INSERT' THEN OLD.account_id END          AS acct,
             CASE WHEN TG_OP <> 'INSERT' THEN OLD.voucher_date END        AS vdate
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'INSERT' THEN OLD.change_account_id END,
             CASE WHEN TG_OP <> 'INSERT' THEN OLD.voucher_date END
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'INSERT' THEN OLD.rounding_account_id END,
             CASE WHEN TG_OP <> 'INSERT' THEN OLD.voucher_date END
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'DELETE' THEN NEW.account_id END,
             CASE WHEN TG_OP <> 'DELETE' THEN NEW.voucher_date END
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'DELETE' THEN NEW.change_account_id END,
             CASE WHEN TG_OP <> 'DELETE' THEN NEW.voucher_date END
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'DELETE' THEN NEW.rounding_account_id END,
             CASE WHEN TG_OP <> 'DELETE' THEN NEW.voucher_date END$v0a$,
$v0b$      SELECT CASE WHEN TG_OP <> 'INSERT' THEN OLD.account_id END          AS acct,
             CASE WHEN TG_OP <> 'INSERT' THEN app_private.thu_chi_ngay_vao_so_v1(OLD) END        AS vdate
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'INSERT' THEN OLD.change_account_id END,
             CASE WHEN TG_OP <> 'INSERT' THEN app_private.thu_chi_ngay_vao_so_v1(OLD) END
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'INSERT' THEN OLD.rounding_account_id END,
             CASE WHEN TG_OP <> 'INSERT' THEN app_private.thu_chi_ngay_vao_so_v1(OLD) END
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'DELETE' THEN NEW.account_id END,
             CASE WHEN TG_OP <> 'DELETE' THEN app_private.thu_chi_ngay_vao_so_v1(NEW) END
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'DELETE' THEN NEW.change_account_id END,
             CASE WHEN TG_OP <> 'DELETE' THEN app_private.thu_chi_ngay_vao_so_v1(NEW) END
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'DELETE' THEN NEW.rounding_account_id END,
             CASE WHEN TG_OP <> 'DELETE' THEN app_private.thu_chi_ngay_vao_so_v1(NEW) END$v0b$]
    ]),
    ('public.income_expense_items_check_lock()', '18f94f643e8c3aa7d3b60806916224c3', 'af0311effc320985c575ec29b5379c67', ARRAY[
ARRAY[$v0a$             ie.voucher_date AS vdate$v0a$,
$v0b$             app_private.thu_chi_ngay_vao_so_v1(ie) AS vdate$v0b$]
    ]),
    ('app_private.assert_period_open_for_edit_v1(uuid,text)', '550afabb6b9683021cd95c17354e4156', 'ebd936685f01a1380ef561b75b3144cb', ARRAY[
ARRAY[$v0a$    IF v_lock IS NOT NULL AND v_row.voucher_date <= v_lock THEN$v0a$,
$v0b$    IF v_lock IS NOT NULL AND app_private.thu_chi_ngay_vao_so_v1(v_row) <= v_lock THEN$v0b$]
    ]),
    -- Tin cảnh báo chi đi theo cài đặt nhận tin của phiếu thu chi.
    ('app_private.notify_push_family_v1(jsonb)', '0bcdb5f5283641cced8b9c0e4895af3b', 'f5ee2359142e186fc42769511ba29bf4', ARRAY[
ARRAY[$v0a$    WHEN p_metadata->>'event' IN ('E1','E2','E2b','E2c','E3','E4','E5','E6a','E6b','E6c','JOB_BLOCKED') THEN p_metadata->>'event'$v0a$,
$v0b$    WHEN p_metadata->>'event' IN ('E1','E2','E2b','E2c','E3','E4','E5','E6a','E6b','E6c','JOB_BLOCKED') THEN p_metadata->>'event'
    WHEN p_metadata->>'event' = 'THU_CHI_CANH_BAO' THEN 'E1'$v0b$]
    ]),
    -- Phiếu chi: báo người lập khi phiếu được chi hoặc bị người khác huỷ; phần đếm phiếu chưa chi dời sang trigger hoãn.
    ('app_private.notify_ie_lifecycle_v1()', 'ce86f74d59d3b8f8f58e57019b172e96', '7d68092fa667847dfe829d9d47ff8a49', ARRAY[
ARRAY[$v0a$  v_cnt      int;
begin$v0a$,
$v0b$  v_cnt      int;
  v_mot      boolean := false;   -- 25/12/2026: phiếu chi theo một đường thu chi
begin$v0b$],
ARRAY[$v1a$  -- (c) phân loại chuyển trạng thái (TG_OP chỉ dùng được TRONG THÂN HÀM, không dùng ở WHEN — 42703)$v1a$,
$v1b$  v_mot := NEW.type = 'EXPENSE' and app_private.thu_chi_mot_duong_v1(v_org);

  -- (c) phân loại chuyển trạng thái (TG_OP chỉ dùng được TRONG THÂN HÀM, không dùng ở WHEN — 42703)$v1b$],
ARRAY[$v2a$    v_cancel   := NEW.approval_status = 'CANCELLED' and OLD.approval_status = 'UNAPPROVED';$v2a$,
$v2b$    v_cancel   := NEW.approval_status = 'CANCELLED'
                  and (OLD.approval_status = 'UNAPPROVED' or (v_mot and OLD.approval_status = 'APPROVED'));$v2b$],
ARRAY[$v3a$      v_subject := 'Phiếu đã được duyệt';
      v_content := 'Phiếu ' || coalesce(NEW.code,'—') || ' · ' || v_amount
                   || ' đ đã được ' || v_label || ' duyệt.';$v3a$,
$v3b$      v_subject := case when v_mot then 'Phiếu đã chi' else 'Phiếu đã được duyệt' end;
      v_content := 'Phiếu ' || coalesce(NEW.code,'—') || ' · ' || v_amount
                   || ' đ đã được ' || v_label || case when v_mot then ' chi.' else ' duyệt.' end;$v3b$],
ARRAY[$v4a$      v_subject := 'Phiếu bị huỷ khi đang chờ duyệt';$v4a$,
$v4b$      v_subject := case when not v_mot then 'Phiếu bị huỷ khi đang chờ duyệt'
                        when OLD.approval_status = 'APPROVED' then 'Phiếu đã chi bị huỷ' else 'Phiếu chưa chi bị huỷ' end;$v4b$],
ARRAY[$v5a$  -- (e) NGƯỜI DUYỆT — resolver. atav3 KHÔNG tham chiếu auth.uid() ở bất kỳ đâu nên dùng được$v5a$,
$v5b$  -- 25/12/2026: «n phiếu chưa chi» do trigger hoãn thu_chi_dem_chua_chi_v1 đếm một lần khi xong giao dịch.
  if v_mot then return null; end if;
  -- (e) NGƯỜI DUYỆT — resolver. atav3 KHÔNG tham chiếu auth.uid() ở bất kỳ đâu nên dùng được$v5b$]
    ]),
    -- Đổi lời «chờ bạn duyệt» thành «chưa chi».
    ('app_private.notify_ie_pending_refresh_v1(uuid,uuid)', '1d96f8fdbd23831183175b90983eb308', 'dfd26750c0a5592b3a022d1feb32db29', ARRAY[
ARRAY[$v0a$  v_push   boolean := true;
begin$v0a$,
$v0b$  v_push   boolean := true;
  v_mot    boolean := app_private.thu_chi_mot_duong_v1(p_org);  -- 25/12/2026
  v_thu    bigint  := 0;
begin$v0b$],
ARRAY[$v1a$      select ie.id, ie.total_amount, ie.building_id, ie.created_at$v1a$,
$v1b$      select ie.id, ie.total_amount, ie.building_id, ie.created_at, ie.type$v1b$],
ARRAY[$v2a$    select count(*), coalesce(sum(p.total_amount),0),
           coalesce(array_agg(p.id order by p.created_at), '{}'::uuid[])
      into v_n, v_sum, v_ids$v2a$,
$v2b$    select count(*), coalesce(sum(p.total_amount),0),
           coalesce(array_agg(p.id order by p.created_at), '{}'::uuid[]),
           count(*) filter (where p.type is distinct from 'EXPENSE')
      into v_n, v_sum, v_ids, v_thu$v2b$],
ARRAY[$v3a$          'Phiếu chờ bạn duyệt',
          v_n || ' phiếu đang chờ bạn duyệt · tổng '$v3a$,
$v3b$          case when not v_mot then 'Phiếu chờ bạn duyệt' when v_thu > 0 then 'Phiếu chưa vào sổ' else 'Phiếu chưa chi' end,
          v_n || case when not v_mot then ' phiếu đang chờ bạn duyệt · tổng ' when v_thu > 0 then ' phiếu chưa vào sổ · tổng ' else ' phiếu chưa chi · tổng ' end$v3b$],
ARRAY[$v4a$    content        = excluded.content,$v4a$,
$v4b$    subject        = excluded.subject,
    content        = excluded.content,$v4b$]
    ]),
    -- Khoá theo cùng thứ tự với lõi Huỷ; không mời huỷ phiếu đối ứng vì huỷ nó là đưa tiền đã trả khách quay lại sổ.
    ('public.cancel_income_voucher_v1(uuid,text)', '963eabbfb7a437c77c8533a23418c237', 'dcd0e6f3e1140a271d6e605944b9ef37', ARRAY[
ARRAY[$v0a$  PERFORM 1 FROM public.rooms rm JOIN public.income_expenses source
      ON rm.id=source.room_id AND rm.organization_id=source.organization_id
      WHERE source.id=p_voucher AND source.contract_id IS NULL AND source.type='INCOME'
        AND source.deleted_at IS NULL AND source.organization_id=ANY(public.my_org_ids())
        AND public.ie_has_deposit_item(source.id)
      FOR NO KEY UPDATE OF rm;
  IF FOUND THEN
    PERFORM app_private.lock_org_for_decision_v1(source.organization_id) FROM public.income_expenses source WHERE source.id=p_voucher;
  END IF;$v0a$,
$v0b$  PERFORM app_private.thu_chi_khoa_de_huy_v1(p_voucher);  -- 25/12/2026: phòng, đợt thu, hoá đơn, công ty, rồi phiếu$v0b$],
ARRAY[$v1a$Khoản thu này đã được hoàn tác bằng phiếu chi đối ứng % — huỷ phiếu đối ứng đó thay vì huỷ lại ở đây.$v1a$,
$v1b$Khoản thu này đã trả lại bằng phiếu chi % nên không còn gì để huỷ.$v1b$]
    ]),
    -- Huỷ phiếu đóng nhầm nay để lại dấu «Đã huỷ» chứ không xoá mềm, nên không tính phiếu đó nữa.
    ('public.delete_utility_account(uuid)', '4e80bbca8b8bad7b8d199a79a3cdf3e5', '03bbd16abe7498e31abc0cc09ea4fc83', ARRAY[
ARRAY[$v0a$WHERE utility_account_id = p_id AND deleted_at IS NULL)$v0a$,
$v0b$WHERE utility_account_id = p_id AND deleted_at IS NULL AND approval_status <> 'CANCELLED')$v0b$]
    ])
  ) AS t(ham, md5_cu, md5_moi, cap) LOOP
    v_oid := pg_catalog.to_regprocedure(r.ham);
    IF v_oid IS NULL THEN RAISE EXCEPTION 'Thiếu hàm %', r.ham USING ERRCODE = '55000'; END IF;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    CONTINUE WHEN v_md5 = r.md5_moi;
    IF v_md5 <> r.md5_cu THEN
      RAISE EXCEPTION 'Thân % không phải bản đã rà (đang có %, chờ %) — lấy lại định nghĩa rồi rà lại, không đè', r.ham, v_md5, r.md5_cu USING ERRCODE = '55000';
    END IF;
    v_def := replace(pg_catalog.pg_get_functiondef(v_oid), chr(13), '');
    FOR i IN 1 .. array_length(r.cap, 1) LOOP
      IF (length(v_def) - length(replace(v_def, r.cap[i][1], ''))) / length(r.cap[i][1]) <> 1 THEN
        RAISE EXCEPTION 'Đoạn neo % của % không xuất hiện đúng một lần', i, r.ham USING ERRCODE = '55000';
      END IF;
      v_def := replace(v_def, r.cap[i][1], r.cap[i][2]);
    END LOOP;
    EXECUTE v_def;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    IF v_md5 IS DISTINCT FROM r.md5_moi THEN
      RAISE EXCEPTION 'Sau khi vá, thân % không đúng bản mới (%)', r.ham, v_md5 USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$va_than_ham$;

-- ---------------------------------------------------------------------------
-- 3. HOÀN TÁC — đưa phiếu Đã chi về Chưa chi, tiền về lại đúng sổ
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.thu_chi_hoan_tac_loi_v1(
  p_voucher uuid, p_reason text, p_key text, p_expected_posting bigint DEFAULT NULL,
  p_posted_on date DEFAULT NULL, p_cashbook uuid DEFAULT NULL, p_operation text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ly_do text := left(btrim(COALESCE(p_reason, '')), 1000);
  v_ie    public.income_expenses;
  v_uid   uuid;
  v_mid   uuid;
  v_op    app_private.canonical_write_operations;
  v_xet   jsonb;
  v_ten   text;
  v_goc   public.income_expense_postings;
  v_ngay  date;
  v_dao   uuid := gen_random_uuid();
  v_ctx   uuid;
  v_ve    boolean;
  v_duyet bigint;
  v_ghi   bigint;
  v_tra   jsonb;
BEGIN
  p_operation := COALESCE(p_operation, 'thu_chi.hoan_tac.v1');
  IF p_voucher IS NULL THEN
    RAISE EXCEPTION 'Thiếu mã phiếu.' USING ERRCODE = '22023';
  END IF;
  p_key := app_private.thu_chi_ma_lan_bam_v1(p_key);
  IF v_ly_do = '' THEN
    RAISE EXCEPTION 'Ghi lý do hoàn tác.' USING ERRCODE = '22023';
  END IF;
  v_ie := app_private.thu_chi_khoa_phieu_v1(p_voucher);
  SELECT r.user_id, r.membership_id INTO v_uid, v_mid FROM app_private.thu_chi_nguoi_bam_v1(v_ie.organization_id) r;
  v_op := app_private.thu_chi_mo_lan_bam_v1(v_ie.organization_id, p_operation, p_voucher, v_uid, v_mid, p_key,
    md5(jsonb_build_object('v', p_voucher, 'cb', p_cashbook, 'on', p_posted_on, 'r', p_reason)::text), true);
  v_ten := app_private.thu_chi_ten_phieu_v1(v_ie.code, v_ie.name);
  IF v_op.completed_at IS NOT NULL THEN
    -- Gửi lại một lần hoàn tác đã xong mà phiếu đã được chi lại: nói thật, không trả lời «đã hoàn tác» của lần cũ.
    IF v_ie.posting_status = 'POSTED' THEN
      RAISE EXCEPTION '%: Phiếu đã được chi lại sau lần hoàn tác này. Tải lại trang để xem phiếu.', v_ten USING ERRCODE = 'PT409';
    END IF;
    DELETE FROM app_private.ie_transition_authorization WHERE income_expense_id = p_voucher AND xid = pg_current_xact_id();
    RETURN COALESCE(v_op.response_payload, '{}'::jsonb);
  END IF;

  v_xet := app_private.thu_chi_xet_hoan_tac_v1(v_ie, app_private.thu_chi_ho_so_nguoi_v1(v_ie.organization_id, ARRAY[v_ie.building_id]));
  IF NOT (v_xet->>'allowed')::boolean THEN
    RAISE EXCEPTION '%: %', v_ten, v_xet->>'reason' USING ERRCODE = v_xet->>'ma';
  END IF;
  IF p_expected_posting IS NOT NULL AND v_ie.posting_version <> p_expected_posting THEN
    RAISE EXCEPTION '%: Phiếu vừa có người đổi. Tải lại rồi bấm lần nữa.', v_ten USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO v_goc FROM public.income_expense_postings p
   WHERE p.id = (app_private.thu_chi_but_toan_song_v1(p_voucher)).id FOR UPDATE;
  IF p_cashbook IS NOT NULL AND p_cashbook <> v_goc.account_id THEN
    RAISE EXCEPTION '%: Tiền ra từ sổ khác với sổ đang chọn. Tải lại rồi bấm lần nữa.', v_ten USING ERRCODE = 'PT409';
  END IF;
  PERFORM 1 FROM public.accounts a WHERE a.id = v_goc.account_id FOR UPDATE;
  v_ngay := GREATEST(COALESCE(p_posted_on, (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date), v_goc.posted_on);
  IF NOT app_private.finance_v2_is_cashbook_period_open(v_ie.organization_id, v_goc.account_id, v_ngay) THEN
    RAISE EXCEPTION '%: Ngày % nằm trong kỳ sổ đã chốt.', v_ten, to_char(v_ngay, 'DD/MM/YYYY') USING ERRCODE = '55000';
  END IF;
  v_ctx := app_private.begin_existing_commission_reason_v1(p_voucher, 'REVERSE', p_reason);

  -- Bút toán gốc không bao giờ bị sửa: thêm một bút toán ngược, soi gương từng dòng.
  INSERT INTO public.income_expense_postings (
    id, organization_id, voucher_id, posting_subject_kind, posting_subject_id,
    direction, account_id, gross_amount, voucher_amount_snapshot, amount_basis,
    net_cash_effect, posted_on, posted_by_membership_id, posted_by_user_id,
    approval_version, event_kind, idempotency_key, source_kind, posting_generation,
    reversal_of_id, reversal_reason, created_at)
  VALUES (
    v_dao, v_goc.organization_id, v_goc.voucher_id, v_goc.posting_subject_kind, v_goc.posting_subject_id,
    v_goc.direction, v_goc.account_id, v_goc.gross_amount, v_goc.voucher_amount_snapshot, v_goc.amount_basis,
    -v_goc.net_cash_effect, v_ngay, v_mid, v_uid,
    v_goc.approval_version, 'REVERSAL', p_key || ':reversal', 'MANUAL', v_goc.posting_generation,
    v_goc.id, v_ly_do, now());
  INSERT INTO public.income_expense_posting_lines (id, organization_id, posting_id, account_id, line_kind, signed_amount, created_at)
  SELECT gen_random_uuid(), l.organization_id, v_dao, l.account_id, 'REVERSAL', -l.signed_amount, now()
    FROM public.income_expense_posting_lines l
   WHERE l.posting_id = v_goc.id;

  -- Về Chưa chi: sổ để trống, người chi lần sau chọn lại. Công tắc đang tắt thì giữ dấu duyệt như trước.
  v_ve := app_private.thu_chi_mot_duong_v1(v_ie.organization_id) AND v_ie.type = 'EXPENSE';
  v_ghi := v_ie.posting_version + 1;
  v_duyet := v_ie.approval_version + CASE WHEN v_ve THEN 1 ELSE 0 END;
  IF v_ve THEN
    UPDATE public.income_expenses ie
       SET approval_status = 'UNAPPROVED', approved_by = NULL, approved_at = NULL, approval_version = v_duyet,
           review_state = 'PENDING',
           posting_status = 'UNPOSTED', active_posting_id_v2 = NULL, posting_id = NULL, posted_at_v2 = NULL,
           reversed_by_posting_id = NULL, account_id = NULL, posting_version = v_ghi, updated_at = now()
     WHERE ie.id = p_voucher;
  ELSE
    UPDATE public.income_expenses ie
       SET active_posting_id_v2 = NULL, posting_status = 'REVERSED',
           reversed_by_posting_id = v_dao, posting_version = v_ghi, updated_at = now()
     WHERE ie.id = p_voucher;
  END IF;
  DELETE FROM app_private.commission_reason_contexts WHERE context_id = v_ctx;
  -- Một kỳ lương trả nhiều đợt: dấu «phiếu trả lương» chuyển về phiếu vừa hoàn tác để màn Lương mở đúng phiếu còn phải chi.
  IF v_ie.type = 'EXPENSE' AND v_ie.salary_staff_id IS NOT NULL THEN
    UPDATE public.salary_monthly sm SET payout_voucher_id = p_voucher, updated_at = now()
     WHERE sm.payout_voucher_id IS DISTINCT FROM p_voucher
       AND EXISTS (SELECT 1 FROM app_private.canonical_write_operations o
                    WHERE o.organization_id = v_ie.organization_id AND o.operation = 'salary.payout.v1' AND o.subject_id = p_voucher
                      AND sm.organization_id = o.organization_id AND o.subject_scope = sm.staff_id::text || '|' || sm.period_month::text);
  END IF;

  v_tra := jsonb_build_object('voucherId', p_voucher, 'reversalPostingId', v_dao,
                              'approvalStatus', CASE WHEN v_ve THEN 'UNAPPROVED' ELSE 'APPROVED' END,
                              'postingStatus', CASE WHEN v_ve THEN 'UNPOSTED' ELSE 'REVERSED' END,
                              'approvalVersion', v_duyet, 'postingVersion', v_ghi);
  PERFORM app_private.finance_v2_finish_canonical_op(
    v_ie.organization_id, p_operation, p_voucher::text, v_uid, p_key, p_voucher, v_tra, 'REVERSED',
    v_ie.review_version, v_duyet, v_ghi);
  PERFORM app_private.finance_v2_log_event(v_ie.organization_id, p_operation, p_voucher, v_uid, p_key);
  DELETE FROM app_private.ie_transition_authorization WHERE income_expense_id = p_voucher AND xid = pg_current_xact_id();
  RETURN v_tra;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_hoan_tac_loi_v1(uuid, text, text, bigint, date, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.thu_chi_hoan_tac_v1(input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
BEGIN
  RETURN app_private.thu_chi_hoan_tac_loi_v1(
    NULLIF(input->>'voucherId', '')::uuid, app_private.thu_chi_ly_do_v1(input->>'reason', 'hoàn tác'), input->>'idempotencyKey',
    NULLIF(input->>'expectedPostingVersion', '')::bigint);
END
$function$;
REVOKE ALL ON FUNCTION public.thu_chi_hoan_tac_v1(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.thu_chi_hoan_tac_v1(jsonb) TO authenticated, service_role;

-- Cửa hoàn tác cũ, web đang chạy còn gọi: cùng lõi, giữ tên thao tác để lần gửi lại nhận đúng câu trả lời đã lưu.
CREATE OR REPLACE FUNCTION public.reverse_posted_income_expense_v2(p_voucher uuid, p_cashbook uuid, p_posted_on date, p_reason text, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
BEGIN
  IF app_private.thu_chi_theo_luat_cu_v1(ARRAY[p_voucher]) THEN
    RETURN app_private.cu_reverse_posted_income_expense_v2(p_voucher, p_cashbook, p_posted_on, p_reason, p_idempotency_key);
  END IF;
  RETURN app_private.thu_chi_hoan_tac_loi_v1(p_voucher, p_reason, p_idempotency_key, NULL, p_posted_on, p_cashbook, 'income_expense.reverse.v2');
END
$function$;

-- ---------------------------------------------------------------------------
-- 4. HUỶ — cửa duy nhất cho mọi loại phiếu; hồ sơ gốc đổi theo trong cùng giao dịch
-- ---------------------------------------------------------------------------

-- Huỷ một lần trả lương: phiếu lương, phiếu thu tiền phòng đã trừ vào lương, nợ của hoá đơn và số đã trả trên bảng
-- lương phải về cùng nhau. Phiếu lương đã khoá và đã xét quyền ở người gọi.
CREATE OR REPLACE FUNCTION app_private.thu_chi_huy_luong_v1(p_voucher uuid, p_reason text, p_actor uuid, p_membership uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_thu  record;
  v_ky   uuid := app_private.thu_chi_ky_luong_v1(p_voucher);
  v_loi  jsonb;
  v_hd   uuid;
BEGIN
  SELECT * INTO v_thu FROM app_private.thu_chi_phieu_tru_phong_v1(p_voucher);
  IF v_thu.id IS NOT NULL THEN
    SELECT e.contract_id INTO v_hd FROM public.income_expenses e WHERE e.id = v_thu.id FOR UPDATE;
    PERFORM 1 FROM public.invoices i WHERE i.id = v_thu.invoice_id FOR UPDATE;
    PERFORM 1 FROM public.payments p WHERE p.id = v_thu.payment_id AND p.reversed_at IS NOT NULL;
    IF FOUND THEN
      RAISE EXCEPTION 'Khoản tiền phòng trừ vào lương này đã được hoàn tác riêng. Báo quản trị.' USING ERRCODE = '55000';
    END IF;
  END IF;
  PERFORM 1 FROM public.salary_monthly sm WHERE sm.id = v_ky FOR UPDATE;

  PERFORM app_private.begin_accounting_chain_write_v1();
  v_loi := app_private.cancel_income_voucher_core_v1(p_voucher, p_reason, p_actor, p_membership);
  IF v_thu.id IS NOT NULL THEN
    PERFORM app_private.cancel_income_voucher_core_v1(v_thu.id, p_reason, p_actor, p_membership);
    UPDATE public.payments SET reversed_at = COALESCE(reversed_at, clock_timestamp()), updated_at = now()
     WHERE id = v_thu.payment_id;
  END IF;
  PERFORM app_private.end_accounting_chain_write_v1();
  IF v_thu.invoice_id IS NOT NULL THEN
    PERFORM public.recompute_invoice_for_id(v_thu.invoice_id);
    SELECT COALESCE(v_hd, i.contract_id) INTO v_hd FROM public.invoices i WHERE i.id = v_thu.invoice_id;
    IF v_hd IS NOT NULL THEN PERFORM public.recompute_contract_deposit_paid(v_hd); END IF;
  END IF;

  -- Dấu «phiếu trả lương» của kỳ chuyển sang lần trả còn sống mới nhất, không còn thì để trống.
  UPDATE public.salary_monthly sm
     SET payout_voucher_id = (
           SELECT e.id FROM app_private.canonical_write_operations o
             JOIN public.income_expenses e ON e.id = o.subject_id AND e.deleted_at IS NULL AND e.approval_status <> 'CANCELLED'
            WHERE o.organization_id = sm.organization_id AND o.operation = 'salary.payout.v1'
              AND o.subject_scope = sm.staff_id::text || '|' || sm.period_month::text
            ORDER BY e.created_at DESC LIMIT 1),
         updated_at = now()
   WHERE sm.id = v_ky AND sm.payout_voucher_id = p_voucher;
  RETURN v_loi;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_huy_luong_v1(uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.thu_chi_huy_loi_v1(
  p_voucher uuid, p_reason text, p_key text, p_expected_approval bigint DEFAULT NULL,
  p_expected_posting bigint DEFAULT NULL, p_operation text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ly_do text := app_private.thu_chi_ly_do_v1(p_reason, 'huỷ');
  v_ie    public.income_expenses;
  v_uid   uuid;
  v_mid   uuid;
  v_op    app_private.canonical_write_operations;
  v_nguoi jsonb;
  v_xet   jsonb;
  v_ten   text;
  v_mode  text;
  v_loi   jsonb;
  v_ctx   uuid;
  v_giu   app_private.invoice_refund_reservations;
  v_cho   boolean := false;
  v_doi   boolean := true;
  v_hd    uuid;
  v_tra   jsonb;
BEGIN
  p_operation := COALESCE(p_operation, 'thu_chi.huy.v1');
  IF p_voucher IS NULL THEN
    RAISE EXCEPTION 'Thiếu mã phiếu.' USING ERRCODE = '22023';
  END IF;
  p_key := app_private.thu_chi_ma_lan_bam_v1(p_key);
  -- Đọc chưa khoá để biết người bấm có được thấy phiếu không; loại phiếu quyết thứ tự khoá ở bước sau.
  SELECT * INTO v_ie FROM public.income_expenses ie WHERE ie.id = p_voucher;
  IF NOT FOUND OR v_ie.deleted_at IS NOT NULL OR (auth.uid() IS NOT NULL AND NOT (v_ie.organization_id = ANY (public.my_org_ids()))) THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu.' USING ERRCODE = 'P0002';
  END IF;
  SELECT r.user_id, r.membership_id INTO v_uid, v_mid FROM app_private.thu_chi_nguoi_bam_v1(v_ie.organization_id) r;
  IF NOT COALESCE(app_private.ie_supplement_can_read_v1(p_voucher), false) THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu.' USING ERRCODE = 'P0002';
  END IF;
  v_ten := app_private.thu_chi_ten_phieu_v1(v_ie.code, v_ie.name);

  -- Phiếu bàn giao và phiếu chia lợi nhuận có hàm riêng tự khoá theo thứ tự của nó.
  IF COALESCE(v_ie.system_source, '') NOT IN ('profit.ledger_payout', 'profit.manager_salary') AND v_ie.handover_transfer_id IS NULL THEN
    PERFORM app_private.thu_chi_khoa_de_huy_v1(p_voucher);
    SELECT * INTO v_ie FROM public.income_expenses ie WHERE ie.id = p_voucher AND ie.deleted_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'Không tìm thấy phiếu.' USING ERRCODE = 'P0002'; END IF;
  END IF;
  -- Không xin quyền ghi (token) ở đây: từng nhánh dưới tự xin đúng cho phiếu của nó.
  v_op := app_private.thu_chi_mo_lan_bam_v1(v_ie.organization_id, p_operation, p_voucher, v_uid, v_mid, p_key,
    md5(jsonb_build_object('v', p_voucher, 'r', v_ly_do, 'a', p_expected_approval, 'p', p_expected_posting)::text), false);
  IF v_op.completed_at IS NOT NULL THEN
    RETURN COALESCE(v_op.response_payload, '{}'::jsonb);
  END IF;

  v_nguoi := app_private.thu_chi_ho_so_nguoi_v1(v_ie.organization_id, ARRAY[v_ie.building_id]);
  v_xet := app_private.thu_chi_xet_huy_v1(v_ie, v_nguoi);
  v_mode := v_xet->>'mode';
  IF v_ie.approval_status = 'CANCELLED' THEN
    v_doi := false;
  ELSIF NOT (v_xet->>'allowed')::boolean THEN
    RAISE EXCEPTION '%: %', v_ten, v_xet->>'reason' USING ERRCODE = v_xet->>'ma';
  ELSIF (p_expected_approval IS NOT NULL AND v_ie.approval_version <> p_expected_approval)
     OR (p_expected_posting IS NOT NULL AND v_ie.posting_version <> p_expected_posting) THEN
    RAISE EXCEPTION '%: Phiếu vừa có người đổi. Tải lại rồi bấm Huỷ lần nữa.', v_ten USING ERRCODE = 'PT409';
  ELSIF v_mode = 'BAN_GIAO' THEN
    PERFORM public.request_cancel_handover((app_private.thu_chi_phien_ban_giao_v1(v_ie)).id, v_ly_do);
    v_cho := true;
  ELSIF v_mode = 'BO_COC' THEN
    PERFORM public.set_termination_forfeit_status_v1(p_voucher, 'CANCELLED');
    -- Lật cặp bỏ cọc không ghi lý do ở đâu cả: ghi thêm cho cả hai chân.
    INSERT INTO app_private.income_expense_cancellations
      (income_expense_id, organization_id, cancelled_by, cancel_reason, cancellation_kind, created_at_snap, approved_at_snap, amount_snap, cashbook_snap)
    SELECT e.id, e.organization_id, v_uid, v_ly_do, 'CANCELLED_UNPOSTED', e.created_at, v_ie.approved_at, e.total_amount, e.account_id
      FROM public.income_expenses e
     WHERE e.id = p_voucher OR e.id IN (SELECT (k.value->>'voucherId')::uuid FROM jsonb_array_elements(v_xet->'kem') k(value))
    ON CONFLICT (income_expense_id) DO NOTHING;
  ELSIF v_mode = 'LOI_NHUAN' AND v_ie.system_source IN ('profit.ledger_payout', 'profit.manager_salary') THEN
    v_loi := public.profit_ledger_payout_cancel_v1(p_voucher, v_ly_do, left(regexp_replace(p_key, '[^A-Za-z0-9._:-]', '-', 'g'), 190) || ':ln', NULL);
  ELSIF v_mode = 'THU' THEN
    v_loi := public.cancel_income_voucher_v1(p_voucher, v_ly_do);
  ELSIF v_mode = 'LUONG' THEN
    v_loi := app_private.thu_chi_huy_luong_v1(p_voucher, v_ly_do, v_uid, v_mid);
  ELSE
    v_ctx := app_private.begin_existing_commission_reason_v1(p_voucher, 'CANCEL', v_ly_do);
    -- Hồ sơ cọc giữ chỗ khoá phiếu hoàn của nó: xin quyền ghi đúng lần này. Huỷ xong khách lại ở trạng thái chờ hoàn.
    IF v_ie.system_source = 'reservation.refund' THEN
      PERFORM app_private.reservation_authorize_reversal_v1(p_voucher,
        COALESCE((app_private.thu_chi_but_toan_song_v1(p_voucher)).account_id, v_ie.account_id));
      INSERT INTO app_private.reservation_settlement_write_tokens (settlement_id, xid)
      SELECT l.settlement_id, pg_current_xact_id() FROM public.reservation_settlement_vouchers l WHERE l.voucher_id = p_voucher
      ON CONFLICT DO NOTHING;
    END IF;
    v_loi := app_private.cancel_income_voucher_core_v1(p_voucher, v_ly_do, v_uid, v_mid);
    DELETE FROM app_private.reservation_settlement_write_tokens t
     USING public.reservation_settlement_vouchers l
     WHERE l.voucher_id = p_voucher AND t.settlement_id = l.settlement_id AND t.xid = pg_current_xact_id();
    DELETE FROM app_private.commission_reason_contexts WHERE context_id = v_ctx;
    IF v_mode = 'HOAN_HOA_DON' THEN
      SELECT * INTO v_giu FROM app_private.invoice_refund_reservations r
       WHERE r.refund_voucher_id = p_voucher AND r.reservation_state IN ('HELD', 'CONSUMED') FOR UPDATE;
      IF FOUND THEN
        PERFORM app_private.transition_invoice_refund_reservation_v2(
          v_ie.organization_id, v_giu.id, CASE WHEN v_giu.reservation_state = 'HELD' THEN 'RELEASED' ELSE 'REVERSED' END,
          (v_loi->>'reversal_posting_id')::uuid, v_giu.state_version, v_ly_do);
      END IF;
    END IF;
    UPDATE public.special_fee_claims c
       SET status = 'CANCELLED', cancelled_at = now(), cancelled_by = v_uid, cancel_reason = v_ly_do
     WHERE c.voucher_id = p_voucher AND c.status = 'GENERATED';
    IF v_ie.contract_id IS NOT NULL AND public.ie_has_deposit_item(p_voucher) THEN
      PERFORM public.recompute_contract_deposit_paid(v_ie.contract_id);
    END IF;
  END IF;
  IF v_doi AND NOT v_cho THEN
    -- Yêu cầu duyệt còn mở của phiếu không còn gì để duyệt.
    UPDATE public.approval_requests ar
       SET state = 'CANCELLED', outcome_kind = 'CANCELLED', outcome_reason = v_ly_do,
           closed_by_membership_id = v_mid, closed_at = now()
     WHERE ar.organization_id = v_ie.organization_id AND ar.subject_type = 'INCOME_EXPENSE'
       AND ar.subject_id = p_voucher AND ar.state = 'PENDING_APPROVAL';
  END IF;

  v_tra := jsonb_build_object(
    'voucherId', p_voucher, 'changed', v_doi, 'pending', v_cho, 'mode', v_mode,
    'effects', CASE WHEN v_doi THEN v_xet->'effects' ELSE '[]'::jsonb END,
    'alsoCancelled', CASE WHEN v_doi THEN v_xet->'kem' ELSE '[]'::jsonb END,
    'cancellationKind', v_loi->>'cancellation_kind', 'reversalPostingId', v_loi->>'reversal_posting_id');
  PERFORM app_private.finance_v2_finish_canonical_op(
    v_ie.organization_id, p_operation, p_voucher::text, v_uid, p_key, p_voucher, v_tra,
    CASE WHEN v_cho THEN 'PENDING' WHEN v_doi THEN 'CANCELLED' ELSE 'ALREADY_CANCELLED' END,
    v_ie.review_version, NULL, NULL);
  RETURN v_tra;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_huy_loi_v1(uuid, text, text, bigint, bigint, text) FROM PUBLIC, anon, authenticated, service_role;

-- Tiền phòng đã trừ vào một phiếu lương còn sống thì không gỡ riêng được, dù gỡ ở trang hoá đơn hay bằng cửa nào: gỡ
-- riêng thì hoá đơn nợ lại mà lương vẫn bị trừ. Huỷ phiếu lương là gỡ được cả hai.
CREATE OR REPLACE FUNCTION app_private.thu_chi_chan_go_tien_phong_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_luong text;
BEGIN
  SELECT app_private.thu_chi_ten_phieu_v1(l.code, l.name) INTO v_luong
    FROM app_private.canonical_write_operations o
    JOIN public.income_expenses l ON l.id = o.subject_id AND l.deleted_at IS NULL AND l.approval_status <> 'CANCELLED'
   WHERE o.organization_id = NEW.organization_id AND o.operation = 'salary.payout.v1'
     AND o.response_payload #>> '{rent_offset,result,payment_id}' = NEW.id::text
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Tiền phòng này trừ vào phiếu lương %. Huỷ phiếu lương đó thì hoá đơn nợ lại như cũ.', v_luong USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_chan_go_tien_phong_v1() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.thu_chi_huy_v1(input jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
  SELECT app_private.thu_chi_huy_loi_v1(
    NULLIF(input->>'voucherId', '')::uuid, input->>'reason', input->>'idempotencyKey',
    NULLIF(input->>'expectedApprovalVersion', '')::bigint, NULLIF(input->>'expectedPostingVersion', '')::bigint);
$function$;
REVOKE ALL ON FUNCTION public.thu_chi_huy_v1(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.thu_chi_huy_v1(jsonb) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4b. SÁU CỬA HUỶ CŨ — còn tab web cũ, Hermes và luồng khác gọi. Giữ tên, tham số và hình câu trả lời; phần làm
--     việc là lõi Huỷ ở trên. Hai cửa Đóng phí trước đây xoá mềm phiếu, nay để lại dấu «Đã huỷ» và bút toán đảo.
-- ---------------------------------------------------------------------------

-- Cửa cũ cho phép bỏ trống lý do. Hoa hồng thì luôn phải có lý do thật nên để nguyên cho lõi từ chối.
CREATE OR REPLACE FUNCTION app_private.thu_chi_ly_do_huy_v1(p_voucher uuid, p_reason text, p_mac_dinh text)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT CASE
    WHEN char_length(btrim(COALESCE(p_reason, ''))) >= 8 OR app_private.is_commission_voucher_v1(p_voucher) THEN p_reason
    WHEN btrim(COALESCE(p_reason, '')) <> '' THEN p_mac_dinh || ': ' || btrim(p_reason)
    ELSE p_mac_dinh END;
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_ly_do_huy_v1(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- Cửa cũ tự báo trạng thái phiếu trước khi vào lõi, nên phải hỏi trước: người bấm có được thấy phiếu này không.
CREATE OR REPLACE FUNCTION app_private.thu_chi_phai_thay_v1(p_voucher uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.income_expenses ie WHERE ie.id = p_voucher AND ie.organization_id = ANY (public.my_org_ids()))
     OR NOT COALESCE(app_private.ie_supplement_can_read_v1(p_voucher), false) THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu.' USING ERRCODE = 'P0002';
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_phai_thay_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.cancel_income_expense_flex_v1(p_voucher uuid, p_reason text, p_expected_approval_version bigint DEFAULT NULL, p_expected_posting_version bigint DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
DECLARE
  r jsonb;
BEGIN
  IF app_private.thu_chi_theo_luat_cu_v1(ARRAY[p_voucher]) THEN
    RETURN app_private.cu_cancel_income_expense_flex_v1(p_voucher, p_reason, p_expected_approval_version, p_expected_posting_version);
  END IF;
  r := app_private.thu_chi_huy_loi_v1(p_voucher, p_reason, 'flex:' || gen_random_uuid()::text,
         p_expected_approval_version, p_expected_posting_version, 'income_expense.cancel_flex.v1');
  IF COALESCE((r->>'pending')::boolean, false) THEN
    RETURN jsonb_build_object('id', p_voucher, 'changed', false, 'reason', 'đã gửi yêu cầu huỷ phiên bàn giao, chờ người kia xác nhận');
  ELSIF NOT (r->>'changed')::boolean THEN
    RETURN jsonb_build_object('id', p_voucher, 'changed', false, 'reason', 'đã huỷ trước đó');
  END IF;
  RETURN jsonb_build_object('id', p_voucher, 'changed', true, 'cancellation_kind', r->'cancellationKind',
                            'reversal_posting_id', r->'reversalPostingId');
END
$function$;

CREATE OR REPLACE FUNCTION public.ie_compat_cancel_v2(p_ids uuid[], p_reason text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_id   uuid;
  v_ie   public.income_expenses;
  v_done integer := 0;
BEGIN
  IF app_private.thu_chi_theo_luat_cu_v1(p_ids) THEN
    RETURN app_private.cu_ie_compat_cancel_v2(p_ids, p_reason);
  END IF;
  PERFORM 1 FROM public.income_expenses ie
    WHERE ie.id = ANY (COALESCE(p_ids, '{}')) AND ie.type = 'EXPENSE' AND ie.organization_id = ANY (public.my_org_ids()) ORDER BY ie.id FOR UPDATE;
  FOREACH v_id IN ARRAY COALESCE(p_ids, '{}') LOOP
    SELECT * INTO v_ie FROM public.income_expenses WHERE id = v_id AND deleted_at IS NULL;
    CONTINUE WHEN NOT FOUND;
    PERFORM app_private.thu_chi_phai_thay_v1(v_id);
    IF COALESCE(v_ie.posting_status, 'UNPOSTED') = 'POSTED' THEN
      RAISE EXCEPTION '%: Phiếu đã vào sổ quỹ. Huỷ ở trang Thu chi.', app_private.thu_chi_ten_phieu_v1(v_ie.code, v_ie.name) USING ERRCODE = '55000';
    END IF;
    PERFORM app_private.thu_chi_huy_loi_v1(v_id, app_private.thu_chi_ly_do_huy_v1(v_id, p_reason, 'Huỷ cả đợt, không ghi lý do'),
              'compat:' || gen_random_uuid()::text, NULL, NULL, 'income_expense.cancel_compat.v2');
    v_done := v_done + 1;
  END LOOP;
  RETURN jsonb_build_object('cancelled', v_done);
END
$function$;

CREATE OR REPLACE FUNCTION public.cancel_unposted_income_expense_v2(p_voucher uuid, p_expected_review_version bigint, p_expected_approval_version bigint, p_reason text, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ie public.income_expenses;
BEGIN
  IF app_private.thu_chi_theo_luat_cu_v1(ARRAY[p_voucher]) THEN
    RETURN app_private.cu_cancel_unposted_income_expense_v2(p_voucher, p_expected_review_version, p_expected_approval_version, p_reason, p_idempotency_key);
  END IF;
  PERFORM app_private.thu_chi_phai_thay_v1(p_voucher);
  SELECT * INTO v_ie FROM public.income_expenses WHERE id = p_voucher AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu.' USING ERRCODE = 'P0002';
  END IF;
  IF v_ie.posting_status = 'POSTED' OR v_ie.active_posting_id_v2 IS NOT NULL THEN
    RAISE EXCEPTION '%: Phiếu đã vào sổ quỹ. Huỷ ở trang Thu chi.', app_private.thu_chi_ten_phieu_v1(v_ie.code, v_ie.name) USING ERRCODE = '55000';
  END IF;
  IF v_ie.approval_status <> 'CANCELLED' AND p_expected_review_version IS NOT NULL AND v_ie.review_version <> p_expected_review_version THEN
    RAISE EXCEPTION '%: Phiếu vừa có người đổi. Tải lại rồi bấm Huỷ lần nữa.', app_private.thu_chi_ten_phieu_v1(v_ie.code, v_ie.name) USING ERRCODE = 'PT409';
  END IF;
  PERFORM app_private.thu_chi_huy_loi_v1(p_voucher, app_private.thu_chi_ly_do_huy_v1(p_voucher, p_reason, 'Huỷ phiếu'), p_idempotency_key,
            CASE WHEN v_ie.approval_status <> 'CANCELLED' THEN p_expected_approval_version END, NULL, 'income_expense.cancel_unposted.v2');
  RETURN (SELECT jsonb_build_object('voucherId', ie.id, 'approvalStatus', ie.approval_status, 'reviewState', ie.review_state,
                                    'reviewVersion', ie.review_version)
            FROM public.income_expenses ie WHERE ie.id = p_voucher);
END
$function$;

CREATE OR REPLACE FUNCTION public.cancel_income_expense_v1(p_voucher_id uuid, p_reason text DEFAULT NULL)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
BEGIN
  IF app_private.thu_chi_theo_luat_cu_v1(ARRAY[p_voucher_id]) THEN
    PERFORM app_private.cu_cancel_income_expense_v1(p_voucher_id, p_reason);
    RETURN;
  END IF;
  PERFORM app_private.thu_chi_huy_loi_v1(p_voucher_id, app_private.thu_chi_ly_do_huy_v1(p_voucher_id, p_reason, 'Huỷ, không ghi lý do'),
            'v1:' || gen_random_uuid()::text, NULL, NULL, 'income_expense.cancel.v1');
END
$function$;

CREATE OR REPLACE FUNCTION public.cancel_utility_bill(p_voucher_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ie public.income_expenses;
BEGIN
  IF app_private.thu_chi_theo_luat_cu_v1(ARRAY[p_voucher_id]) THEN
    RETURN app_private.cu_cancel_utility_bill(p_voucher_id);
  END IF;
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Bạn chưa đăng nhập' USING ERRCODE = '42501';
  END IF;
  PERFORM app_private.thu_chi_phai_thay_v1(p_voucher_id);
  SELECT * INTO v_ie FROM public.income_expenses ie WHERE ie.id = p_voucher_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Không tìm thấy phiếu' USING ERRCODE = 'P0002'; END IF;
  IF v_ie.deleted_at IS NOT NULL OR v_ie.approval_status = 'CANCELLED' THEN RAISE EXCEPTION 'Phiếu đã bị hủy trước đó'; END IF;
  IF v_ie.system_source IS DISTINCT FROM 'utility.bill' AND v_ie.system_source IS DISTINCT FROM 'fixed_fee' THEN
    RAISE EXCEPTION 'Phiếu này không phải phiếu Đóng tiền Điện nước';
  END IF;
  PERFORM app_private.thu_chi_huy_loi_v1(p_voucher_id, 'Huỷ ở trang Đóng điện nước', 'phi:' || gen_random_uuid()::text,
            NULL, NULL, 'utility_bill.cancel.v1');
  RETURN jsonb_build_object('ok', true, 'voucher_id', p_voucher_id);
END
$function$;

CREATE OR REPLACE FUNCTION public.cancel_period_fee(p_voucher_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ie public.income_expenses;
BEGIN
  IF app_private.thu_chi_theo_luat_cu_v1(ARRAY[p_voucher_id]) THEN
    RETURN app_private.cu_cancel_period_fee(p_voucher_id);
  END IF;
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Bạn chưa đăng nhập' USING ERRCODE = '42501';
  END IF;
  PERFORM app_private.thu_chi_phai_thay_v1(p_voucher_id);
  SELECT * INTO v_ie FROM public.income_expenses ie WHERE ie.id = p_voucher_id AND ie.type = 'EXPENSE';
  IF NOT FOUND THEN RAISE EXCEPTION 'Không tìm thấy phiếu' USING ERRCODE = 'P0002'; END IF;
  IF v_ie.deleted_at IS NOT NULL OR v_ie.approval_status = 'CANCELLED' THEN RAISE EXCEPTION 'Phiếu đã bị hủy trước đó'; END IF;
  -- Huỷ được từ trang này: phiếu lập ở trang (fixed_fee, utility.bill) hoặc phiếu có hạng mục phí cố định.
  IF v_ie.system_source IS DISTINCT FROM 'utility.bill' AND v_ie.system_source IS DISTINCT FROM 'fixed_fee' AND NOT EXISTS (
       SELECT 1
         FROM public.income_expense_items it
         JOIN public.income_expense_types t ON t.id = it.income_expense_type_id AND t.type = 'expense'
        WHERE it.income_expense_id = p_voucher_id
          AND EXISTS (SELECT 1 FROM unnest(ARRAY['tien_nha','dien','nuoc','internet','quan_ly','ve_sinh','cong_an','rac','thang_may']) k
                       WHERE public.fee_type_matches(k, t.category, t.name))) THEN
    RAISE EXCEPTION 'Phiếu này không thuộc hạng mục phí cố định — hủy ở trang Thu chi';
  END IF;
  IF EXISTS (SELECT 1 FROM public.income_expense_batch_items bi WHERE bi.income_expense_id = p_voucher_id) THEN
    RAISE EXCEPTION 'Phiếu thuộc phiếu tổng — hủy qua chi tiết phiếu tổng ở Thu chi';
  END IF;
  PERFORM app_private.thu_chi_huy_loi_v1(p_voucher_id, 'Huỷ ở trang Đóng phí', 'phi:' || gen_random_uuid()::text,
            NULL, NULL, 'period_fee.cancel.v1');
  RETURN jsonb_build_object('ok', true, 'voucher_id', p_voucher_id);
END
$function$;

-- ---------------------------------------------------------------------------
-- 5. HỎI NÚT — mỗi phiếu đang ở đâu, bấm được gì, vì sao không, và cảnh báo đã ghi
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.thu_chi_thao_tac_v1(p_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_org   record;
  v_ie    public.income_expenses;
  v_nguoi jsonb;
  v_kq    jsonb := '[]'::jsonb;
  v_chi   jsonb;
  v_ht    jsonb;
  v_huy   jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Bạn chưa đăng nhập.' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(array_length(p_ids, 1), 0) > 200 THEN
    RAISE EXCEPTION 'Mỗi lần hỏi tối đa 200 phiếu.' USING ERRCODE = '22023';
  END IF;
  FOR v_org IN
    SELECT ie.organization_id, array_agg(DISTINCT ie.building_id) AS toa
      FROM public.income_expenses ie
     WHERE ie.id = ANY (COALESCE(p_ids, '{}')) AND ie.organization_id = ANY (public.my_org_ids())
     GROUP BY ie.organization_id
  LOOP
    v_nguoi := app_private.thu_chi_ho_so_nguoi_v1(v_org.organization_id, v_org.toa);
    FOR v_ie IN
      SELECT ie.* FROM public.income_expenses ie
       WHERE ie.id = ANY (p_ids) AND ie.organization_id = v_org.organization_id AND ie.deleted_at IS NULL
         AND app_private.ie_supplement_can_read_v1(ie.id)
    LOOP
      v_chi := app_private.thu_chi_xet_chi_v1(v_ie, v_nguoi);
      v_ht  := app_private.thu_chi_xet_hoan_tac_v1(v_ie, v_nguoi);
      v_huy := app_private.thu_chi_xet_huy_v1(v_ie, v_nguoi);
      v_kq := v_kq || jsonb_build_object(
        'voucherId', v_ie.id,
        'state', app_private.thu_chi_trang_thai_v1(v_ie),
        -- Đi cùng bộ nút: web gửi lại đúng hai phiên bản này khi bấm, không dùng của dòng danh sách có thể chưa kịp tải lại.
        'approvalVersion', v_ie.approval_version, 'postingVersion', v_ie.posting_version, 'amount', v_ie.total_amount,
        'pay', jsonb_build_object('allowed', v_chi->'allowed', 'reason', v_chi->'reason',
                                  'lockedCashbookId', v_chi->'lockedCashbookId', 'hasImage', v_chi->'hasImage'),
        'undo', jsonb_build_object('allowed', v_ht->'allowed', 'reason', v_ht->'reason', 'effects', v_ht->'effects'),
        'cancel', jsonb_build_object('allowed', v_huy->'allowed', 'reason', v_huy->'reason', 'mode', v_huy->'mode', 'effects', v_huy->'effects'),
        'warnings', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('code', c.ma, 'text', c.noi_dung, 'at', c.luc) ORDER BY c.luc, c.ma)
            FROM app_private.thu_chi_canh_bao c
           WHERE c.voucher_id = v_ie.id AND c.posting_id = v_ie.active_posting_id_v2), '[]'::jsonb));
    END LOOP;
  END LOOP;
  RETURN v_kq;
END
$function$;
REVOKE ALL ON FUNCTION public.thu_chi_thao_tac_v1(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.thu_chi_thao_tac_v1(uuid[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. TRẢ LƯƠNG MỘT LẦN BẤM — lập phiếu lương rồi chi ngay bằng lõi Chi, trong cùng giao dịch
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.thu_chi_tra_luong_v1(input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_nv    uuid    := NULLIF(input->>'staffId', '')::uuid;
  v_ky    date    := NULLIF(input->>'periodMonth', '')::date;
  v_tien  numeric := NULLIF(input->>'takeHome', '')::numeric;
  v_so    uuid    := NULLIF(input->>'cashbookId', '')::uuid;
  v_ngay  date    := NULLIF(input->>'paidOn', '')::date;
  v_khoa  text    := app_private.thu_chi_ma_lan_bam_v1(input->>'idempotencyKey');
  v_hd    uuid    := NULLIF(input->>'rentInvoiceId', '')::uuid;
  v_phong numeric := COALESCE(NULLIF(input->>'rentAmount', '')::numeric, 0);
  v_lap   jsonb;
  v_phieu uuid;
  v_chi   jsonb;
  v_treo  text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Bạn chưa đăng nhập.' USING ERRCODE = '42501';
  END IF;
  IF v_nv IS NULL OR v_ky IS NULL THEN
    RAISE EXCEPTION 'Thiếu nhân viên hoặc kỳ lương.' USING ERRCODE = '22023';
  END IF;
  IF v_tien IS NULL OR v_tien <= 0 OR v_tien <> round(v_tien) THEN
    RAISE EXCEPTION 'Số tiền trả lương phải lớn hơn 0 và là số chẵn đồng.' USING ERRCODE = '22023';
  END IF;
  IF v_so IS NULL THEN
    RAISE EXCEPTION 'Chọn sổ quỹ trước khi trả lương.' USING ERRCODE = '22023';
  END IF;
  IF v_ngay IS NULL OR v_ngay > (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date THEN
    RAISE EXCEPTION 'Chọn ngày trả lương, hôm nay hoặc ngày trước đó.' USING ERRCODE = '22023';
  END IF;
  IF length(v_khoa) > 120 THEN
    RAISE EXCEPTION 'Mã lần bấm dài quá 120 ký tự.' USING ERRCODE = '22023';
  END IF;
  v_lap := public.salary_payout_v1(v_nv, date_trunc('month', v_ky)::date, v_tien, v_so, v_ngay,
             NULLIF(btrim(COALESCE(input->>'note', '')), ''), v_khoa,
             CASE WHEN v_phong > 0 THEN v_hd END, CASE WHEN v_hd IS NOT NULL AND v_phong > 0 THEN v_phong END)::jsonb;
  v_phieu := (v_lap->>'salary_voucher_id')::uuid;
  -- Kỳ này còn một phiếu lương chưa chi (thường là phiếu vừa hoàn tác) thì chi phiếu đó, không lập thêm: hai phiếu cùng chi
  -- được là trả lương hai lần. Gửi lại một lần trả đã xong thì không xét.
  SELECT app_private.thu_chi_ten_phieu_v1(e.code, e.name) INTO v_treo
    FROM app_private.canonical_write_operations o
    JOIN public.income_expenses e ON e.id = o.subject_id AND e.organization_id = o.organization_id
   WHERE o.organization_id = (SELECT m.organization_id FROM public.income_expenses m WHERE m.id = v_phieu AND app_private.thu_chi_trang_thai_v1(m) = 'CHUA_CHI')
     AND o.operation = 'salary.payout.v1'
     AND o.subject_scope = v_nv::text || '|' || date_trunc('month', v_ky)::date::text
     AND e.id <> v_phieu AND app_private.thu_chi_trang_thai_v1(e) = 'CHUA_CHI'
   ORDER BY e.created_at DESC LIMIT 1;
  IF v_treo IS NOT NULL THEN
    RAISE EXCEPTION 'Kỳ này còn phiếu lương chưa chi: %. Mở phiếu đó ở trang Thu chi rồi bấm Chi hoặc Huỷ, sau đó mới trả tiếp.', v_treo USING ERRCODE = '55000';
  END IF;
  v_chi := app_private.thu_chi_chi_loi_v1(jsonb_build_object(
             'voucherId', v_phieu, 'cashbookId', v_so, 'postedOn', v_ngay,
             'evidenceIds', COALESCE(input->'evidenceIds', '[]'::jsonb),
             'attachmentUrls', COALESCE(input->'attachmentUrls', '[]'::jsonb),
             'idempotencyKey', v_khoa || ':chi'), 'thu_chi.chi.v1', true);
  RETURN jsonb_build_object('voucherId', v_phieu, 'postingId', v_chi->>'postingId',
                            'rentOffset', (v_lap #>> '{rent_offset,collected}')::numeric);
END
$function$;
REVOKE ALL ON FUNCTION public.thu_chi_tra_luong_v1(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.thu_chi_tra_luong_v1(jsonb) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. TRIGGER
-- ---------------------------------------------------------------------------
-- a03: sau a00_*, a01_* (chuẩn hoá), trước a85 (cầu ghi sổ cũ).
DROP TRIGGER IF EXISTS a03_thu_chi_so_de_trong ON public.income_expenses;
CREATE TRIGGER a03_thu_chi_so_de_trong
  BEFORE INSERT OR UPDATE OF account_id, approval_status ON public.income_expenses
  FOR EACH ROW
  WHEN (NEW.type = 'EXPENSE' AND NEW.approval_status = 'UNAPPROVED' AND NEW.account_id IS NOT NULL)
  EXECUTE FUNCTION app_private.thu_chi_so_de_trong_v1();

DROP TRIGGER IF EXISTS zz_thu_chi_dem_chua_chi ON public.income_expenses;
CREATE CONSTRAINT TRIGGER zz_thu_chi_dem_chua_chi
  AFTER INSERT OR UPDATE OF approval_status, deleted_at ON public.income_expenses
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.type = 'EXPENSE')
  EXECUTE FUNCTION app_private.thu_chi_dem_chua_chi_v1();

-- Tên bắt đầu bằng a02 để chạy trước các trigger chốt sổ thanh toán (a05, a10).
DROP TRIGGER IF EXISTS a02_thu_chi_chan_go_tien_phong ON public.payments;
CREATE TRIGGER a02_thu_chi_chan_go_tien_phong
  BEFORE UPDATE OF reversed_at ON public.payments
  FOR EACH ROW
  WHEN (OLD.reversed_at IS NULL AND NEW.reversed_at IS NOT NULL)
  EXECUTE FUNCTION app_private.thu_chi_chan_go_tien_phong_v1();

-- ---------------------------------------------------------------------------
-- 8. AI XEM ĐƯỢC: người lập luôn thấy phiếu của mình
-- ---------------------------------------------------------------------------
-- Trước đây phiếu gắn sẵn sổ nên người giữ sổ thấy nó. Sổ để trống thì đường đó mất, và người lập không quản lý toà sẽ
-- không thấy phiếu mình vừa lập. Các luật chặn (công ty, hạng mục hạn chế, công ty thử) vẫn áp trên luật này.
DROP POLICY IF EXISTS income_expenses_select_maker ON public.income_expenses;
CREATE POLICY income_expenses_select_maker ON public.income_expenses
  AS PERMISSIVE FOR SELECT TO authenticated
  USING (deleted_at IS NULL AND user_id = (SELECT auth.uid()));

-- ---------------------------------------------------------------------------
-- 9. TỰ KIỂM TRƯỚC KHI KẾT THÚC: thiếu một thứ thì cả migration quay lui
-- ---------------------------------------------------------------------------
DO $kiem_sau$
DECLARE
  v_f    text;
  v_thieu text := '';
BEGIN
  FOREACH v_f IN ARRAY ARRAY[
    'public.thu_chi_chi_v1(jsonb)', 'public.thu_chi_chi_nhieu_v1(jsonb)', 'public.thu_chi_hoan_tac_v1(jsonb)',
    'public.thu_chi_huy_v1(jsonb)', 'public.thu_chi_thao_tac_v1(uuid[])', 'public.thu_chi_tra_luong_v1(jsonb)'] LOOP
    IF NOT has_function_privilege('authenticated', v_f, 'EXECUTE') THEN v_thieu := v_thieu || ' ' || v_f || ' (web chưa gọi được)'; END IF;
    IF has_function_privilege('anon', v_f, 'EXECUTE') THEN v_thieu := v_thieu || ' ' || v_f || ' (đang mở cho người chưa đăng nhập)'; END IF;
  END LOOP;
  -- Hàm trong app_private là ruột của các RPC trên, không ai được gọi thẳng.
  SELECT v_thieu || COALESCE(string_agg(' ' || p.oid::regprocedure::text || ' (ruột đang mở)', ''), '') INTO v_thieu
    FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'app_private'::regnamespace AND p.proname LIKE 'thu\_chi\_%'
     AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE')
          OR has_function_privilege('service_role', p.oid, 'EXECUTE'));
  IF (SELECT count(*) FROM pg_catalog.pg_trigger t
       WHERE t.tgrelid = 'public.income_expenses'::regclass AND t.tgenabled = 'O'
         AND t.tgname IN ('a03_thu_chi_so_de_trong', 'zz_thu_chi_dem_chua_chi')) <> 2 THEN
    v_thieu := v_thieu || ' trigger trên income_expenses';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid = 'public.payments'::regclass AND t.tgenabled = 'O'
                  AND t.tgname = 'a02_thu_chi_chan_go_tien_phong') THEN
    v_thieu := v_thieu || ' trigger giữ tiền phòng đã trừ vào lương';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = 'income_expenses'
                  AND policyname = 'income_expenses_select_maker') THEN
    v_thieu := v_thieu || ' luật người lập thấy phiếu của mình';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app_private.server_feature_flags WHERE feature_key = 'thu_chi.mot_duong.v1') THEN
    v_thieu := v_thieu || ' công tắc thu_chi.mot_duong.v1';
  END IF;
  IF v_thieu <> '' THEN RAISE EXCEPTION 'Chưa đủ:%', v_thieu USING ERRCODE = '55000'; END IF;
END
$kiem_sau$;

COMMIT;
