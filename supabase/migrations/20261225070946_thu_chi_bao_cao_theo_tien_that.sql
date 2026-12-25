-- =============================================================================
-- THU CHI VÀ CÁC BÁO CÁO TIỀN CHỈ NÓI VỀ TIỀN THẬT (25/12/2026, Đợt 2)
--
-- VÌ SAO
--   Cùng một tháng, trang Thu chi, báo cáo Dòng tiền và báo cáo Bàn giao ra ba con số: Thu chi và Bàn giao lấy ngày GHI TRÊN
--   PHIẾU còn Dòng tiền lấy ngày TIỀN VÀO SỔ; tổng Thu chi cộng cả tiền chuyển giữa hai sổ của mình; bút toán nội bộ được đoán
--   theo nguồn phiếu nên tiền thật cũng bị giấu. «Tỷ lệ chi phí» cộng cả tiền cọc vào doanh thu, khác báo cáo Lợi nhuận.
--
-- LÀM GÌ
--   1. Ba câu hỏi về một phiếu, mỗi câu MỘT hàm, mọi nơi gọi chung (PostgREST đọc như cột tính sẵn của income_expenses):
--        phieu_noi_bo    phiếu gắn sổ ảo (accounts.is_virtual) → không có tiền ra vào. Phiếu Chưa chi (sổ trống) KHÔNG phải nội bộ.
--        ngay_tien       ngày tiền vào sổ nếu đã vào sổ, chưa thì ngày trên phiếu.
--        phieu_chuyen_so_v1  danh sách phiếu tiền đi giữa hai sổ của mình (bàn giao, chuyển nội bộ), cặp phiếu đảo kiểu cũ, chênh lệch chốt sổ:
--                        không phải thu hay chi với bên ngoài. CÙNG LUẬT với cash_flow_external_voucher_rows_v1 (Dòng tiền).
--   2. get_income_expense_layer_stats: nhánh p_posting (trang Thu chi) lọc theo ngay_tien và bỏ phieu_chuyen_so_v1, nên tổng tháng
--      bằng Dòng tiền. Đang lọc đúng một sổ, một hạng mục hay một nhóm nguồn thì cộng đủ, để khớp sổ đó. Báo cáo gọi hàm này mà
--      không gửi p_posting tính như cũ.
--   3. Bàn giao tiền (web và hai bản của trợ lý AI): đã thu, đã chi là tiền đã vào sổ, theo ngay_tien. Sổ được chọn theo CÀI
--      ĐẶT sổ nhận tiền (loai_so_doi_soat_v1), không theo tên sổ.
--   4. create_cash_handover chỉ nhận phiếu đã vào sổ.
--   5. Tỷ lệ chi phí (web, Hermes, trợ lý AI): doanh thu và chi phí lấy từ fa_accrual_allocations, bộ máy tính Lợi nhuận.
--   6. cashbook_list_v1 (Hermes) bỏ sổ ảo như danh sách Sổ quỹ trên web.
--   7. Phiếu Chưa chi hiện cho người giữ sổ có quyền xem Thu chi ở toà đó, kể cả khi họ không có quyền xem toà.
--
-- THỨ TỰ: chạy SAU 20261225065658_chot_so_cuoi_nam. Migration đó vá cùng năm hàm báo cáo dưới đây; ở đây nhận cả thân trước lẫn
--   thân sau bản vá đó.
-- AN TOÀN CHẠY LẠI: hàm mới CREATE OR REPLACE; hàm cũ vá có ghim md5 trước và sau, thân lạ thì dừng. Không đổi dữ liệu.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

-- ---------------------------------------------------------------------------
-- 1. BA CÂU HỎI VỀ MỘT PHIẾU
-- DEFINER vì người xem được phiếu có thể không xem được sổ ảo, bút toán hay hạng mục của nó; hàm chỉ trả đúng / sai, một ngày, hoặc
-- mã phiếu trong công ty của người hỏi.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.phieu_noi_bo(p_phieu public.income_expenses)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = p_phieu.account_id AND a.is_virtual);
END
$function$;

CREATE OR REPLACE FUNCTION public.ngay_tien(p_phieu public.income_expenses)
RETURNS date LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF p_phieu.posting_status IS DISTINCT FROM 'POSTED' OR p_phieu.active_posting_id_v2 IS NULL THEN RETURN p_phieu.voucher_date; END IF;
  RETURN COALESCE((SELECT x.posted_on FROM public.income_expense_postings x WHERE x.id = p_phieu.active_posting_id_v2), p_phieu.voucher_date);
END
$function$;

CREATE OR REPLACE FUNCTION public.phieu_chuyen_so_v1()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER ROWS 200 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH cong_ty AS MATERIALIZED (
    SELECT unnest(public.my_org_ids()) AS id
  ), loai AS MATERIALIZED (
    SELECT t.id FROM public.income_expense_types t LEFT JOIN public.income_expense_types g ON g.id = t.merged_into_id
     WHERE 'noi_bo' IN (t.rule_key, g.rule_key)
        OR public.nrm_vn(t.name) IN ('ban giao tien mat', 'nhan ban giao tien mat', 'chuyen tien noi bo', 'nhan tien noi bo')
        OR public.nrm_vn(g.name) IN ('ban giao tien mat', 'nhan ban giao tien mat', 'chuyen tien noi bo', 'nhan tien noi bo')
  )
  SELECT ie.id FROM public.income_expenses ie
   WHERE ie.organization_id IN (SELECT c.id FROM cong_ty c)
     AND (ie.handover_transfer_id IS NOT NULL OR ie.reversal_of_income_expense_id IS NOT NULL
          OR ie.system_source IN ('handover.transfer', 'cashbook.transfer', 'cashbook.closing.diff'))
  UNION
  SELECT dao.reversal_of_income_expense_id FROM public.income_expenses dao
   WHERE dao.reversal_of_income_expense_id IS NOT NULL AND dao.posting_status = 'POSTED'
     AND dao.organization_id IN (SELECT c.id FROM cong_ty c)
  UNION
  SELECT i.income_expense_id FROM public.income_expense_items i JOIN public.income_expenses ie ON ie.id = i.income_expense_id
   WHERE i.income_expense_type_id IN (SELECT l.id FROM loai l) AND ie.organization_id IN (SELECT c.id FROM cong_ty c);
$function$;

COMMENT ON FUNCTION public.phieu_noi_bo(public.income_expenses) IS 'Phiếu gắn sổ ảo: bút toán nội bộ, không có tiền ra vào. Phiếu chưa có sổ thì không phải.';
COMMENT ON FUNCTION public.ngay_tien(public.income_expenses) IS 'Ngày tiền vào sổ quỹ; phiếu chưa vào sổ thì là ngày ghi trên phiếu.';
COMMENT ON FUNCTION public.phieu_chuyen_so_v1() IS 'Tiền đi giữa hai sổ của mình, cặp phiếu đảo kiểu cũ hoặc chênh lệch chốt sổ: không tính vào tổng thu, tổng chi. Cùng luật với app_private.cash_flow_external_voucher_rows_v1.';

-- Loại sổ của báo cáo Bàn giao: BANK = sổ nhận chuyển khoản đã cài cho toà nào đó hoặc có số tài khoản; CASH = sổ tiền mặt riêng
-- của người thu, hoặc sổ đã từng bàn giao; NULL = không phải sổ nhận tiền.
CREATE OR REPLACE FUNCTION app_private.loai_so_doi_soat_v1(p_account_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT CASE
    WHEN a.bank_name IS NOT NULL OR a.account_number IS NOT NULL
      OR EXISTS (SELECT 1 FROM app_private.building_receiving_cashbooks r WHERE r.account_id = a.id)
      OR EXISTS (SELECT 1 FROM public.buildings b WHERE b.deleted_at IS NULL AND a.id IN (b.default_account_id_tk, b.default_account_id_tt)) THEN 'BANK'
    WHEN EXISTS (SELECT 1 FROM app_private.personal_cash_books c WHERE c.account_id = a.id AND c.valid_to IS NULL)
      OR EXISTS (SELECT 1 FROM public.cash_handovers h WHERE h.from_account_id = a.id) THEN 'CASH'
  END
  FROM public.accounts a WHERE a.id = p_account_id AND NOT a.is_virtual;
$function$;

REVOKE ALL ON FUNCTION public.phieu_noi_bo(public.income_expenses), public.ngay_tien(public.income_expenses),
  public.phieu_chuyen_so_v1(), app_private.loai_so_doi_soat_v1(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.phieu_noi_bo(public.income_expenses), public.ngay_tien(public.income_expenses),
  public.phieu_chuyen_so_v1() TO authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.loai_so_doi_soat_v1(uuid) FROM authenticated, service_role;

-- Phiếu Chưa chi để TRỐNG sổ. Trước 25/12 người giữ sổ thấy phiếu nhờ sổ ghi sẵn trên phiếu; sổ trống thì chỉ còn đường «quyền
-- xem toà» (buildings.view), nên người giữ sổ có quyền xem Thu chi mà không có quyền xem toà thì bấm Chi được nhưng không thấy
-- phiếu. Luật này trả lại đúng phần đó. Các luật chặn (hạng mục hạn chế, công ty khác, dữ liệu thử) vẫn áp như cũ.
CREATE OR REPLACE FUNCTION app_private.toa_thay_phieu_chua_chi_v1()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT b.id
    FROM public.buildings b
   WHERE b.organization_id IN (
           SELECT a.organization_id FROM public.accounts a
            WHERE a.id IN (SELECT app_private.my_custodian_cashbook_ids_v1()) AND a.deleted_at IS NULL AND NOT a.is_virtual)
     AND b.id = ANY (app_private.buildings_for_v3('income_expenses.view'));
$function$;
REVOKE ALL ON FUNCTION app_private.toa_thay_phieu_chua_chi_v1() FROM PUBLIC, anon, service_role;
-- Luật RLS chạy bằng quyền người đọc nên họ phải gọi được hàm; họ không có USAGE trên schema app_private để gọi thẳng.
GRANT EXECUTE ON FUNCTION app_private.toa_thay_phieu_chua_chi_v1() TO authenticated;

DROP POLICY IF EXISTS income_expenses_select_chua_chi ON public.income_expenses;
CREATE POLICY income_expenses_select_chua_chi ON public.income_expenses FOR SELECT TO authenticated
  USING (deleted_at IS NULL AND type = 'EXPENSE' AND account_id IS NULL AND approval_status <> 'CANCELLED'
         AND building_id IN (SELECT app_private.toa_thay_phieu_chua_chi_v1()));

-- ---------------------------------------------------------------------------
-- 2. VÁ BA HÀM ĐANG CHẠY (ghim md5 trước và sau; mỗi đoạn neo xuất hiện đúng một lần)
-- ---------------------------------------------------------------------------
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Ô tổng thu, tổng chi của trang Thu chi.
    ('public.get_income_expense_layer_stats(uuid[],uuid[],uuid,text,date,date,text,uuid,numeric,numeric,text,uuid[],uuid[],text[],boolean,text[],boolean,text)', 'a025efce8f3c900c5403f2af8c7073a0', 'dad9a8bf40f53b80fd1978959cc9f22f', ARRAY[
ARRAY[$v0a$WITH base AS (
$v0a$,
$v0b$WITH base AS MATERIALIZED ( -- tính một lần: mỗi ô tổng bên dưới đều hỏi lại phiếu có phải nội bộ không
$v0b$],
ARRAY[$v1a$         COALESCE(a.is_virtual, FALSE) AS acc_virtual
  FROM public.income_expenses ie
  LEFT JOIN public.accounts a ON a.id = ie.account_id
$v1a$,
$v1b$         public.phieu_noi_bo(ie) AS acc_virtual
  FROM public.income_expenses ie
$v1b$],
ARRAY[$v2a$    AND (p_start_date IS NULL OR ie.voucher_date >= p_start_date)
    AND (p_end_date   IS NULL OR ie.voucher_date <= p_end_date)
$v2a$,
$v2b$    AND (p_start_date IS NULL OR CASE WHEN p_posting IS NULL THEN ie.voucher_date ELSE public.ngay_tien(ie) END >= p_start_date)
    AND (p_end_date   IS NULL OR CASE WHEN p_posting IS NULL THEN ie.voucher_date ELSE public.ngay_tien(ie) END <= p_end_date)
$v2b$],
ARRAY[$v3a$    AND (NOT p_kqkd_only OR ie.kqkd_amount > 0)
$v3a$,
$v3b$    AND (NOT p_kqkd_only OR ie.kqkd_amount > 0)
    -- Tổng chung chỉ là tiền với bên ngoài; đang lọc một sổ, một hạng mục hay một nhóm nguồn thì cộng đủ phiếu của bộ lọc đó.
    AND (p_posting IS DISTINCT FROM 'POSTED' OR p_account_id IS NOT NULL OR p_item_type_ids IS NOT NULL OR p_sources IS NOT NULL
         OR ie.id NOT IN (SELECT public.phieu_chuyen_so_v1()))
$v3b$]
    ]),
    -- Lập phiên bàn giao: chỉ nhận phiếu tiền đã vào sổ.
    ('public.create_cash_handover(uuid,uuid[],text)', '3ad1120e5bb1b6ef82d8fef9888a127f', 'cc9b92d5856df867c89c57b661e5db31', ARRAY[
ARRAY[$v0a$     AND type IN ('INCOME', 'EXPENSE') AND approval_status = 'APPROVED'
$v0a$,
$v0b$     AND type IN ('INCOME', 'EXPENSE') AND approval_status = 'APPROVED' AND posting_status = 'POSTED'
$v0b$],
ARRAY[$v1a$đã nằm trong phiên bàn giao khác / chưa duyệt)$v1a$,
$v1b$đã nằm trong phiên bàn giao khác / tiền chưa vào sổ)$v1b$]
    ]),
    -- Danh sách Sổ quỹ của Hermes.
    ('public.cashbook_list_v1(uuid,text)', '68b75ec7d6d2b0635bf6753a6cdee96f', 'f203404d94a9e9ca4cc34fe2fbedc081', ARRAY[
ARRAY[$v0a$  WHERE a.deleted_at IS NULL AND COALESCE(a.code,'') NOT ILIKE 'DEMO%'
$v0a$,
$v0b$  WHERE a.deleted_at IS NULL AND NOT COALESCE(a.is_virtual,false) AND COALESCE(a.code,'') NOT ILIKE 'DEMO%'
$v0b$]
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
-- 3. NĂM BÁO CÁO VIẾT LẠI TRỌN THÂN. Ghim ba thân: đang chạy, sau bản vá «chênh lệch chốt sổ» của 20261225065658, và bản mới.
-- ---------------------------------------------------------------------------
DO $ghim_than$
DECLARE
  r record; v_md5 text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.cashbook_settlement_report(date,date)', ARRAY['50d5c1fe2c026ee9680f519e53f2800f', '2197c9434c11400d688abdf717f48b5c', '35f07e255e4d8ac4eca4aa3d385d2ecb']),
    ('public.copilot_cashbook_settlement_v2(uuid,date,date)', ARRAY['bf2693ca904e8857f676e008b506411d', '96907ab61d85361169813eff6ef1efbc', '38d7e2a8d48eea78f0c2c6cdea79a45d']),
    ('public.copilot_report_handover_v1(uuid,date,date,integer)', ARRAY['ff363b6f2e2f9a65b16818815e5170d1', '2f1cedafd30f88252927a446e3294f1e', 'ac6d534baf87b4f377efcf80310b44f3']),
    ('public.real_estate_expense_ratio_v1(uuid,uuid[],date,date,text,uuid[])', ARRAY['e81232dc7f4c937f8ce35279db87d2a2', '80a29b6427291772bc6ddc8af4f41f4d', 'f32413117e10134c594d62a8cff500cb']),
    ('public.copilot_report_expense_ratio_v1(uuid,date,date,uuid,integer)', ARRAY['379dbadf262b1ca22ad2e30926d6ed12', '26eb1fbe7ebb82afde6d02e22df2ffa7', '87885dc3f72e018d6edef404f2deeaad'])
  ) AS t(ham, md5_ok) LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure(r.ham);
    IF v_md5 IS NULL OR NOT v_md5 = ANY (r.md5_ok) THEN
      RAISE EXCEPTION 'Thân % không phải bản đã rà (đang có %) — lấy lại định nghĩa rồi rà lại, không đè', r.ham, v_md5 USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$ghim_than$;

-- 3a. Báo cáo Bàn giao tiền trên web: đã thu, đã chi = tiền đã vào sổ trong kỳ, không kể tiền chuyển giữa hai sổ của mình.
CREATE OR REPLACE FUNCTION public.cashbook_settlement_report(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_accounts jsonb;
  v_sessions jsonb;
  v_recons   jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Bạn chưa đăng nhập' USING ERRCODE='42501'; END IF;

  WITH scope AS (
    SELECT a.id, a.name, a.user_id, a.bank_name,
           p.full_name AS owner_name,
           awb.current_amount
    FROM accounts a
    LEFT JOIN profiles p ON p.id = a.user_id
    LEFT JOIN accounts_with_balance awb ON awb.id = a.id
    WHERE a.deleted_at IS NULL
      AND NOT a.is_virtual          -- guard cờ ảo (M1): sổ bút toán không bao giờ vào đối soát két
      AND (public.is_super_admin() OR a.user_id = auth.uid() OR public.same_team(a.user_id))
      -- ORG_ISOLATION_ACCOUNTS: cùng hai luật RLS đang áp trên public.accounts.
      AND NOT (public.is_super_admin()
               AND a.organization_id = ANY(public.sandbox_org_ids()))
      AND NOT ((public.is_super_admin() OR public.is_admin())
               AND a.user_id = ANY(public.demo_user_ids()))
      AND app_private.loai_so_doi_soat_v1(a.id) IS NOT NULL
  )
  SELECT jsonb_agg(jsonb_build_object(
           'account_id', s.id,
           'name', s.name,
           'owner_name', s.owner_name,
           'is_bank', (app_private.loai_so_doi_soat_v1(s.id) = 'BANK'),
           'current_balance', COALESCE(s.current_amount, 0),
           'period_collected', COALESCE((
              SELECT sum(ie.total_amount) FROM income_expenses ie
               WHERE ie.account_id = s.id AND ie.type='INCOME'
                 AND ie.approval_status='APPROVED' AND ie.posting_status='POSTED' AND ie.deleted_at IS NULL
                 AND public.ngay_tien(ie) BETWEEN p_from AND p_to
                 AND ie.id NOT IN (SELECT public.phieu_chuyen_so_v1())), 0),
           'period_spent', COALESCE((
              SELECT sum(ie.total_amount) FROM income_expenses ie
               WHERE ie.account_id = s.id AND ie.type='EXPENSE'
                 AND ie.approval_status='APPROVED' AND ie.posting_status='POSTED' AND ie.deleted_at IS NULL
                 AND public.ngay_tien(ie) BETWEEN p_from AND p_to
                 AND ie.id NOT IN (SELECT public.phieu_chuyen_so_v1())), 0),
           'period_handed_over', COALESCE((
              SELECT sum(ch.total_amount) FROM cash_handovers ch
               WHERE ch.from_account_id = s.id AND ch.status='CONFIRMED'
                 AND ch.confirmed_at::date BETWEEN p_from AND p_to), 0),
           'last_reconciliation', (
              SELECT jsonb_build_object('as_of_date', r.as_of_date, 'system_balance', r.system_balance,
                       'counted_balance', r.counted_balance, 'diff', r.diff, 'status', r.status,
                       'confirmed_at', r.confirmed_at)
                FROM cashbook_reconciliations r
               WHERE r.account_id = s.id AND r.status='CONFIRMED'
               ORDER BY r.as_of_date DESC, r.confirmed_at DESC LIMIT 1)
         ) ORDER BY (app_private.loai_so_doi_soat_v1(s.id) = 'BANK'), s.name)
    INTO v_accounts FROM scope s;

  -- Phiên bàn giao trong kỳ mà tôi tham gia (RLS cash_handovers đã lọc; super admin thấy hết)
  SELECT jsonb_agg(jsonb_build_object(
           'code', ch.code, 'giver_name', ch.giver_name, 'receiver_name', ch.receiver_name,
           'gross', ch.gross_amount, 'expense', ch.expense_amount, 'net', ch.total_amount,
           'voucher_count', ch.voucher_count, 'status', ch.status,
           'confirmed_at', ch.confirmed_at, 'created_at', ch.created_at,
           'from_account', fa.name
         ) ORDER BY ch.confirmed_at DESC NULLS LAST, ch.created_at DESC)
    INTO v_sessions
    FROM cash_handovers ch
    LEFT JOIN accounts fa ON fa.id = ch.from_account_id
   WHERE ch.status = 'CONFIRMED'
     AND ch.confirmed_at::date BETWEEN p_from AND p_to
     AND (public.is_super_admin() OR ch.receiver_id = auth.uid() OR ch.giver_id = auth.uid());

  -- Lần chốt đối soát trong kỳ
  SELECT jsonb_agg(jsonb_build_object(
           'account_name', a.name, 'as_of_date', r.as_of_date,
           'system_balance', r.system_balance, 'counted_balance', r.counted_balance,
           'diff', r.diff, 'status', r.status, 'note', r.note, 'confirmed_at', r.confirmed_at
         ) ORDER BY r.as_of_date DESC)
    INTO v_recons
    FROM cashbook_reconciliations r
    JOIN accounts a ON a.id = r.account_id
   WHERE r.status = 'CONFIRMED'
     AND r.as_of_date BETWEEN p_from AND p_to
     AND (public.is_super_admin() OR a.user_id = auth.uid() OR public.same_team(a.user_id)
          OR r.proposed_by = auth.uid() OR r.counterparty_id = auth.uid());

  RETURN jsonb_build_object(
    'from', p_from, 'to', p_to,
    'accounts', COALESCE(v_accounts, '[]'::jsonb),
    'sessions', COALESCE(v_sessions, '[]'::jsonb),
    'reconciliations', COALESCE(v_recons, '[]'::jsonb));
END;
$function$;

-- 3b. Báo cáo Bàn giao của trợ lý AI, hai bản, cùng cách tính với web.
CREATE OR REPLACE FUNCTION public.copilot_cashbook_settlement_v2(p_organization_id uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_scope uuid[];
  v_accounts jsonb;
  v_sessions jsonb;
  v_recons jsonb;
BEGIN
  v_scope := app_private.copilot_scope_cashbooks_v1('cashbooks.view', p_organization_id);

  SELECT jsonb_agg(
    jsonb_build_object(
      'account_id', a.id,
      'name', a.name,
      'is_bank', (app_private.loai_so_doi_soat_v1(a.id) = 'BANK'),
      'current_balance', COALESCE(ab.current_amount, 0),
      'period_collected', COALESCE((
        SELECT sum(ie.total_amount)
        FROM public.income_expenses ie
        WHERE ie.account_id = a.id
          AND ie.type = 'INCOME'
          AND ie.approval_status = 'APPROVED'
          AND ie.posting_status = 'POSTED'
          AND ie.deleted_at IS NULL
          AND public.ngay_tien(ie) BETWEEN p_from AND p_to
          AND ie.id NOT IN (SELECT public.phieu_chuyen_so_v1())
      ), 0),
      'period_spent', COALESCE((
        SELECT sum(ie.total_amount)
        FROM public.income_expenses ie
        WHERE ie.account_id = a.id
          AND ie.type = 'EXPENSE'
          AND ie.approval_status = 'APPROVED'
          AND ie.posting_status = 'POSTED'
          AND ie.deleted_at IS NULL
          AND public.ngay_tien(ie) BETWEEN p_from AND p_to
          AND ie.id NOT IN (SELECT public.phieu_chuyen_so_v1())
      ), 0),
      'period_handed_over', COALESCE((
        SELECT sum(ch.total_amount)
        FROM public.cash_handovers ch
        WHERE ch.from_account_id = a.id
          AND ch.status = 'CONFIRMED'
          AND ch.confirmed_at::date BETWEEN p_from AND p_to
      ), 0),
      'last_reconciliation', (
        SELECT jsonb_build_object(
          'as_of_date', r.as_of_date,
          'system_balance', r.system_balance,
          'counted_balance', r.counted_balance,
          'diff', r.diff,
          'status', r.status,
          'confirmed_at', r.confirmed_at
        )
        FROM public.cashbook_reconciliations r
        WHERE r.account_id = a.id
          AND r.status = 'CONFIRMED'
        ORDER BY r.as_of_date DESC, r.confirmed_at DESC
        LIMIT 1
      )
    ) ORDER BY a.name
  )
  INTO v_accounts
  FROM public.accounts a
  LEFT JOIN public.accounts_with_balance ab ON ab.id = a.id
  WHERE a.id = ANY(v_scope)
    AND a.organization_id = p_organization_id
    AND a.deleted_at IS NULL
    AND NOT a.is_virtual
    AND app_private.loai_so_doi_soat_v1(a.id) IS NOT NULL
    AND NOT (public.is_super_admin() AND a.organization_id = ANY(public.sandbox_org_ids()))
    AND NOT (
      (public.is_super_admin() OR public.is_admin())
      AND a.user_id = ANY(public.demo_user_ids())
    );

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'code', ch.code,
      'gross', ch.gross_amount,
      'expense', ch.expense_amount,
      'net', ch.total_amount,
      'voucher_count', ch.voucher_count,
      'status', ch.status,
      'confirmed_at', ch.confirmed_at,
      'created_at', ch.created_at
    ) ORDER BY ch.confirmed_at DESC NULLS LAST, ch.created_at DESC
  ), '[]'::jsonb)
  INTO v_sessions
  FROM public.cash_handovers ch
  LEFT JOIN public.accounts fa ON fa.id = ch.from_account_id
  LEFT JOIN public.accounts ta ON ta.id = ch.to_account_id
  WHERE COALESCE(ch.organization_id, fa.organization_id) = p_organization_id
    AND ch.status = 'CONFIRMED'
    AND ch.confirmed_at::date BETWEEN p_from AND p_to
    AND ch.from_account_id = ANY(v_scope)
    AND (
      ch.giver_id = auth.uid()
      OR ch.receiver_id = auth.uid()
      OR public.is_admin()
      OR public.is_super_admin()
    )
    AND NOT fa.is_virtual
    AND NOT (
      public.is_super_admin()
      AND COALESCE(ch.organization_id, fa.organization_id) = ANY(public.sandbox_org_ids())
    )
    AND NOT (
      (public.is_super_admin() OR public.is_admin())
      AND (
        COALESCE(fa.user_id = ANY(public.demo_user_ids()), false)
        OR COALESCE(ta.user_id = ANY(public.demo_user_ids()), false)
      )
    );

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'as_of_date', r.as_of_date,
      'system_balance', r.system_balance,
      'counted_balance', r.counted_balance,
      'diff', r.diff,
      'status', r.status,
      'confirmed_at', r.confirmed_at
    ) ORDER BY r.as_of_date DESC
  ), '[]'::jsonb)
  INTO v_recons
  FROM public.cashbook_reconciliations r
  JOIN public.accounts a ON a.id = r.account_id
  WHERE COALESCE(r.organization_id, a.organization_id) = p_organization_id
    AND r.status = 'CONFIRMED'
    AND r.as_of_date BETWEEN p_from AND p_to
    AND r.account_id = ANY(v_scope)
    AND (
      a.user_id = auth.uid()
      OR r.proposed_by = auth.uid()
      OR r.counterparty_id = auth.uid()
      OR public.same_team(a.user_id)
      OR public.is_admin()
      OR public.is_super_admin()
    )
    AND NOT a.is_virtual
    AND NOT (
      public.is_super_admin()
      AND COALESCE(r.organization_id, a.organization_id) = ANY(public.sandbox_org_ids())
    )
    AND NOT (
      (public.is_super_admin() OR public.is_admin())
      AND a.user_id = ANY(public.demo_user_ids())
    );

  RETURN jsonb_build_object(
    'from', p_from,
    'to', p_to,
    'accounts', COALESCE(v_accounts, '[]'::jsonb),
    'sessions', v_sessions,
    'reconciliations', v_recons
  );
END
$function$;

CREATE OR REPLACE FUNCTION public.copilot_report_handover_v1(p_organization_id uuid, p_tu date DEFAULT NULL::date, p_den date DEFAULT NULL::date, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_cashbooks uuid[];
  v_report_cashbooks uuid[];
  v_allowed boolean;
  v_limit integer := least(greatest(coalesce(p_limit,20),1),50);
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not_permitted' USING ERRCODE='42501'; END IF;
  IF NOT app_private.copilot_page_flag_allows_v1('reports.finance',p_organization_id) THEN
    RAISE EXCEPTION 'copilot_feature_disabled' USING ERRCODE='42501';
  END IF;
  v_cashbooks := app_private.copilot_scope_cashbooks_v1('cashbooks.view',p_organization_id);
  -- A handover/account balance can span buildings. A scoped report DENY
  -- cannot be safely subtracted from it; require unrestricted report scope.
  SELECT s.org_wide,s.cashbook_ids INTO v_allowed,v_report_cashbooks
    FROM app_private.authorized_scope_v3('reports_finance.handover_report',p_organization_id) s;
  IF NOT coalesce(v_allowed,false) THEN RAISE EXCEPTION 'not_permitted' USING ERRCODE='42501'; END IF;
  p_tu := coalesce(p_tu,date_trunc('month',public.org_today_v1(p_organization_id))::date);
  p_den := coalesce(p_den,public.org_today_v1(p_organization_id));
  IF p_tu>p_den OR p_den-p_tu>1096 THEN RAISE EXCEPTION 'invalid_date_window' USING ERRCODE='22023'; END IF;
  WITH scope AS MATERIALIZED (
    SELECT a.id,a.name,coalesce(ab.current_amount,0) AS balance
    FROM public.accounts a LEFT JOIN public.accounts_with_balance ab ON ab.id=a.id
    WHERE a.organization_id=p_organization_id AND a.deleted_at IS NULL AND NOT a.is_virtual
      AND a.id=ANY(v_cashbooks) AND a.id=ANY(v_report_cashbooks)
      AND a.id IN (SELECT cashbook_id FROM app_private.ie_visible_cashbook_ids_v1())
      AND app_private.loai_so_doi_soat_v1(a.id) IS NOT NULL
  ), sessions AS MATERIALIZED (
    SELECT h.* FROM public.cash_handovers h JOIN scope a ON a.id=h.from_account_id
    JOIN public.accounts dest ON dest.id=h.to_account_id AND dest.organization_id=p_organization_id
    WHERE h.organization_id=p_organization_id AND h.status='CONFIRMED'
      AND h.confirmed_at::date BETWEEN p_tu AND p_den
  ), accounts AS (
    SELECT a.*,
      coalesce((SELECT sum(ie.total_amount) FROM public.income_expenses ie WHERE ie.account_id=a.id
        AND ie.organization_id=p_organization_id AND ie.type='INCOME' AND ie.approval_status='APPROVED'
        AND ie.posting_status='POSTED' AND ie.deleted_at IS NULL AND public.ngay_tien(ie) BETWEEN p_tu AND p_den
        AND ie.id NOT IN (SELECT public.phieu_chuyen_so_v1())),0) AS collected,
      coalesce((SELECT sum(ie.total_amount) FROM public.income_expenses ie WHERE ie.account_id=a.id
        AND ie.organization_id=p_organization_id AND ie.type='EXPENSE' AND ie.approval_status='APPROVED'
        AND ie.posting_status='POSTED' AND ie.deleted_at IS NULL AND public.ngay_tien(ie) BETWEEN p_tu AND p_den
        AND ie.id NOT IN (SELECT public.phieu_chuyen_so_v1())),0) AS spent,
      coalesce((SELECT sum(s.total_amount) FROM sessions s WHERE s.from_account_id=a.id),0) AS handed
    FROM scope a
  ), recons AS (
    SELECT r.*,a.name AS account_name FROM public.cashbook_reconciliations r JOIN scope a ON a.id=r.account_id
    WHERE r.organization_id=p_organization_id AND r.status='CONFIRMED' AND r.as_of_date BETWEEN p_tu AND p_den
    ORDER BY r.as_of_date DESC,r.id LIMIT v_limit
  )
  SELECT jsonb_build_object('gioi_han',v_limit,'tu',p_tu,'den',p_den,
    'tong_hop',jsonb_build_object('so_so_quy',count(*),'da_thu',coalesce(sum(collected),0),
      'da_chi',coalesce(sum(spent),0),'da_ban_giao',coalesce(sum(handed),0),'dang_giu',coalesce(sum(balance),0),
      'so_phien',(SELECT count(*) FROM sessions)),
    'so_quy',coalesce((SELECT jsonb_agg(jsonb_build_object('ten',a.name,'da_thu',a.collected,'da_chi',a.spent,
      'da_ban_giao',a.handed,'dang_giu',a.balance) ORDER BY a.name,a.id)
      FROM (SELECT * FROM accounts ORDER BY name,id LIMIT v_limit) a),'[]'::jsonb),
    'phien',coalesce((SELECT jsonb_agg(jsonb_build_object('ma',h.code,'ngay',h.confirmed_at,
      'thu',h.gross_amount,'chi',h.expense_amount,'rong',h.total_amount) ORDER BY h.confirmed_at DESC,h.id)
      FROM (SELECT * FROM sessions ORDER BY confirmed_at DESC,id LIMIT v_limit) h),'[]'::jsonb),
    'doi_soat',coalesce((SELECT jsonb_agg(jsonb_build_object('so_quy',r.account_name,'ngay',r.as_of_date,
      'so_he_thong',r.system_balance,'kiem_dem',r.counted_balance,'chenh_lech',r.diff) ORDER BY r.as_of_date DESC,r.id)
      FROM recons r),'[]'::jsonb)) INTO v_result FROM accounts;
  RETURN v_result;
END
$function$;

-- 3c. Tỷ lệ chi phí trên doanh thu (web và Hermes): cùng nguồn với báo cáo Lợi nhuận, tính theo tháng phát sinh. Tiền cọc, chuyển
--     sổ, chia lợi nhuận không phải doanh thu hay chi phí. Hạng mục hạn chế chỉ hiện với người có quyền xem.
CREATE OR REPLACE FUNCTION public.real_estate_expense_ratio_v1(p_organization_id uuid, p_building_ids uuid[], p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_category text DEFAULT NULL::text, p_restricted_building_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(row_kind text, building_id uuid, month text, category text, type_name text, amount numeric, organization_id uuid)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
#variable_conflict use_column
DECLARE v_to date; v_from date; v_han_che boolean;
BEGIN
  IF current_user<>'authenticated' OR auth.uid() IS NULL THEN RAISE EXCEPTION 'w2d_authenticated_only' USING ERRCODE='42501'; END IF;
  -- Khoá web của màn (RequirePermission reports_real_estate action=expense_ratio) khi web gọi thẳng; Hermes đã qua cổng.
  IF NOT COALESCE(public.can_access_org_entity('reports_real_estate','expense_ratio'),false) THEN RAISE EXCEPTION 'w2d_permission_denied' USING ERRCODE='42501'; END IF;
  v_to:=(date_trunc('month',COALESCE(p_to,public.org_today_v1(p_organization_id)))+interval '1 month'-interval '1 day')::date;
  v_from:=date_trunc('month',COALESCE(p_from,date_trunc('month',v_to)-interval '5 months'))::date;
  v_han_che:=COALESCE(public.can_view_restricted_ie(),false);
  RETURN QUERY
  WITH phan_bo AS (
    SELECT b.id AS building_id,to_char(f.month,'YYYY-MM') AS month,f.side,COALESCE(NULLIF(btrim(f.category),''),'(Chưa phân nhóm)') AS category,
      COALESCE(NULLIF(btrim(f.type_name),''),'(Không tên)') AS type_name,f.total_amount AS amount
    FROM public.buildings b CROSS JOIN LATERAL public.fa_type_breakdown_accrual(v_from,v_to,ARRAY[b.id]) f
    WHERE b.organization_id=p_organization_id AND b.deleted_at IS NULL AND (p_building_ids IS NULL OR b.id=ANY(p_building_ids))
      AND (f.type_id IS NULL OR v_han_che AND (p_restricted_building_ids IS NULL OR b.id=ANY(p_restricted_building_ids))
        OR NOT public.finance_type_restricted_v1(f.type_id,false)))
  SELECT y.row_kind,y.building_id,y.month,y.category,y.type_name,y.amount,p_organization_id FROM (
    SELECT 'revenue'::text row_kind,v.building_id,v.month,NULL::text category,NULL::text type_name,sum(v.amount) amount
    FROM phan_bo v WHERE v.side='INCOME' GROUP BY v.building_id,v.month
    UNION ALL
    SELECT 'expense',e.building_id,e.month,e.category,e.type_name,sum(e.amount) FROM phan_bo e
    WHERE e.side='EXPENSE' AND (p_category IS NULL OR e.category=p_category) GROUP BY e.building_id,e.month,e.category,e.type_name) y
  WHERE y.amount<>0
  ORDER BY y.row_kind DESC,y.building_id,y.month,y.category,y.type_name;
END $function$;

-- 3d. Tỷ lệ chi phí của trợ lý AI: cùng nguồn, tròn tháng.
CREATE OR REPLACE FUNCTION public.copilot_report_expense_ratio_v1(p_organization_id uuid, p_tu date DEFAULT NULL::date, p_den date DEFAULT NULL::date, p_building_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_buildings uuid[];
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_den date;
  v_tu date;
  v_thay_han_che boolean;
  v_tong_hop jsonb;
  v_thang jsonb;
  v_rows jsonb;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501';
  END IF;
  IF p_tu IS NOT NULL AND p_den IS NOT NULL AND p_tu > p_den THEN
    RAISE EXCEPTION 'invalid_date_window' USING ERRCODE = '22023';
  END IF;
  v_buildings := public.copilot_org_scope_buildings_v1('reports_real_estate.expense_ratio', p_organization_id);
  v_den := COALESCE(p_den, public.org_today_v1(p_organization_id));
  v_tu := COALESCE(p_tu, (date_trunc('month', v_den) - interval '5 months')::date);
  -- A6: a window wider than three years is refused instead of being answered.
  -- 1096 days = 3 calendar years plus one leap day.
  IF (v_den - v_tu) > 1096 THEN
    RAISE EXCEPTION 'invalid_date_window' USING ERRCODE = '22023';
  END IF;
  IF p_building_id IS NOT NULL THEN
    v_buildings := CASE WHEN p_building_id = ANY(v_buildings) THEN ARRAY[p_building_id] ELSE ARRAY[]::uuid[] END;
  END IF;
  -- Lợi nhuận tính theo tháng phát sinh, nên kỳ hỏi được làm tròn ra cả tháng.
  v_tu := date_trunc('month', v_tu)::date;
  v_den := (date_trunc('month', v_den) + interval '1 month' - interval '1 day')::date;
  -- Restricted categories need their own permission on top of this report.
  v_thay_han_che := public.can_view_restricted_ie();
  WITH phan_bo AS (
    SELECT to_char(f.month, 'YYYY-MM') AS ky, f.side, f.voucher_id, f.amount AS tien,
      COALESCE(NULLIF(btrim(COALESCE(t.category, f.category)), ''), '(chua phan nhom)') AS hang_muc,
      COALESCE(t_src.is_restricted, false) AND NOT v_thay_han_che AS bi_loai
    FROM public.fa_accrual_allocations(v_tu, v_den, v_buildings) f
    LEFT JOIN public.income_expense_types t_src ON t_src.id = f.type_id
    LEFT JOIN public.income_expense_types t ON t.id = COALESCE(t_src.merged_into_id, t_src.id) AND t.organization_id = p_organization_id
  ),
  ky_gop AS (
    SELECT p.ky,
      COALESCE(sum(p.tien) FILTER (WHERE p.side = 'INCOME'), 0) AS thu,
      COALESCE(sum(p.tien) FILTER (WHERE p.side = 'EXPENSE'), 0) AS chi
    FROM phan_bo p
    WHERE NOT p.bi_loai
    GROUP BY p.ky
  )
  SELECT
    jsonb_build_object(
      'tong_thu', COALESCE(sum(g.thu), 0),
      'tong_chi', COALESCE(sum(g.chi), 0),
      'ty_le_phan_tram', CASE WHEN COALESCE(sum(g.thu), 0) > 0
                              THEN round((COALESCE(sum(g.chi), 0) * 100) / sum(g.thu), 1)
                              ELSE NULL END,
      'phieu_han_che_bi_loai', (SELECT count(DISTINCT p.voucher_id) FROM phan_bo p WHERE p.bi_loai)
    ),
    COALESCE((
      SELECT jsonb_agg(
               jsonb_build_object(
                 'ky', g2.ky,
                 'thu', g2.thu,
                 'chi', g2.chi,
                 'ty_le_phan_tram', CASE WHEN g2.thu > 0 THEN round((g2.chi * 100) / g2.thu, 1) ELSE NULL END
               ) ORDER BY g2.ky
             )
      -- DESC inside the cap, ascending for display: cutting at `ORDER BY ky`
      -- would hand back the OLDEST months and drop the ones just asked about.
      FROM (SELECT * FROM ky_gop ORDER BY ky DESC LIMIT v_limit) g2
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object('hang_muc', h.hang_muc, 'chi', h.tien) ORDER BY h.tien DESC, h.hang_muc)
      FROM (
        SELECT p.hang_muc, sum(p.tien) AS tien
        FROM phan_bo p
        WHERE p.side = 'EXPENSE' AND NOT p.bi_loai
        GROUP BY p.hang_muc
        ORDER BY sum(p.tien) DESC, p.hang_muc
        LIMIT v_limit
      ) h
    ), '[]'::jsonb)
  INTO v_tong_hop, v_thang, v_rows
  FROM ky_gop g;
  RETURN jsonb_build_object(
    'gioi_han', v_limit,
    'so_luong', jsonb_array_length(v_rows),
    'tu', v_tu,
    'den', v_den,
    'tong_hop', v_tong_hop,
    'theo_thang', v_thang,
    'hang_muc', v_rows
  );
END
$function$;

-- ---------------------------------------------------------------------------
-- 4. TỰ KIỂM
-- ---------------------------------------------------------------------------
DO $tu_kiem$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.phieu_noi_bo(public.income_expenses)', true), ('public.ngay_tien(public.income_expenses)', true),
    ('public.phieu_chuyen_so_v1()', true), ('app_private.loai_so_doi_soat_v1(uuid)', false),
    ('app_private.toa_thay_phieu_chua_chi_v1()', true)
  ) AS t(ham, cho_goi) LOOP
    IF has_function_privilege('authenticated', r.ham, 'EXECUTE') IS DISTINCT FROM r.cho_goi OR has_function_privilege('anon', r.ham, 'EXECUTE') THEN
      RAISE EXCEPTION 'Quyền gọi % không đúng', r.ham USING ERRCODE = '55000';
    END IF;
  END LOOP;
  -- Phiếu Chưa chi (sổ trống) không bao giờ là phiếu nội bộ.
  IF EXISTS (SELECT 1 FROM public.income_expenses ie WHERE ie.account_id IS NULL AND public.phieu_noi_bo(ie)) THEN
    RAISE EXCEPTION 'Phiếu chưa có sổ bị coi là nội bộ' USING ERRCODE = '55000';
  END IF;
END
$tu_kiem$;

NOTIFY pgrst, 'reload schema';

COMMIT;
