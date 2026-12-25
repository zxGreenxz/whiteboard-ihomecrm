-- =============================================================================
-- CHI LƯƠNG KHÔNG VƯỢT SỐ CÒN PHẢI TRẢ, DÙ BẤM CHI Ở MÀN NÀO; CHI NHIỀU PHIẾU KIỂM TỪNG PHIẾU (25/12/2026, Đợt 2)
--
-- VÌ SAO
--   1. Trần trả lương (20261225071345) nằm trong thu_chi_tra_luong_v1, tức chỉ có ở nút Trả lương của trang Lương. Phiếu lương do trợ lý
--      AI lập thì để ở Chưa chi rồi được bấm Chi ở trang Thu chi (chi một, chi nhiều, bot): đường đó không so với số còn phải trả, nên chi
--      được quá thực nhận của kỳ.
--   2. Chi nhiều phiếu chỉ so TỔNG tiền trên hộp với tổng máy chủ thấy. Hai phiếu bị sửa bù nhau, hoặc phiếu bị đổi người nhận, thì tổng
--      không đổi: tiền ra theo nội dung người bấm chưa nhìn thấy. Chi một phiếu đã kiểm hai phiên bản của phiếu.
--
-- LÀM GÌ
--   1. app_private.thu_chi_vuot_luong_v1: phiếu trả lương vượt số còn lại của kỳ ĐÃ CHỐT thì trả câu nói còn được trả bao nhiêu. Cùng công
--      thức với trang Lương: thực nhận đã chốt − đã trả; phiếu trừ tiền phòng chỉ tính dòng thực nhận. thu_chi_xet_chi_v1 hỏi hàm này, nên
--      mọi đường Chi và nút Chi trên màn cùng một câu trả lời. Không xét: kỳ chưa chốt (máy chủ không có số thực nhận), phiếu ứng, thu hộ,
--      và phiếu lương cũ không có dấu ghi rõ kỳ (kỳ chỉ đoán được theo ngày). Số tiền chỉ nói với người đọc được bảng lương của người nhận;
--      người giữ sổ khác nhận câu không có số.
--   2. thu_chi_chi_nhieu_v1 nhận thêm expectedVersions: [{voucherId, expectedApprovalVersion, expectedPostingVersion}], chuyển đúng hai số
--      của từng phiếu cho lõi chi một phiếu. Phiếu nào đã đổi thì lõi nêu mã phiếu đó và cả lượt không chi. Đã gửi thì phải đủ mỗi phiếu một
--      dòng với hai số nguyên, sai thì từ chối (22023), không bỏ qua phép kiểm. Web cũ không gửi thì như cũ.
--
-- THỨ TỰ: chạy SAU 20261225064701 (thu_chi_xet_chi_v1 xét sổ đã ngưng) và 20261225071345 (số «đã trả» của kỳ lương).
-- AN TOÀN CHẠY LẠI: CREATE OR REPLACE; hàm cũ vá có ghim md5 trước và sau, thân lạ thì dừng; giữ chữ ký và ACL. Không đổi dữ liệu.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

-- ---------------------------------------------------------------------------
-- 1. PHIẾU TRẢ LƯƠNG VƯỢT SỐ CÒN LẠI CỦA KỲ
-- ---------------------------------------------------------------------------
-- Lõi chi khoá phiếu rồi khoá công ty trước khi hỏi, nên hai người chi hai phiếu của một kỳ thì người sau đọc được số người trước vừa trả.
CREATE OR REPLACE FUNCTION app_private.thu_chi_vuot_luong_v1(p_ie public.income_expenses)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_bang public.salary_monthly;
  v_tien numeric;
  v_con  numeric;
  v_thang text;
BEGIN
  IF p_ie.type <> 'EXPENSE' OR p_ie.salary_staff_id IS NULL OR p_ie.salary_role IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM app_private.canonical_write_operations o
                     WHERE o.organization_id = p_ie.organization_id AND o.operation = 'salary.payout.v1' AND o.subject_id = p_ie.id) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_bang FROM public.salary_monthly sm WHERE sm.id = app_private.thu_chi_ky_luong_v1(p_ie.id);
  IF v_bang.status IS DISTINCT FROM 'LOCKED' THEN RETURN NULL; END IF;
  v_thang := to_char(v_bang.period_month, 'MM/YYYY');
  -- Cùng số tiền mà accrue_salary_paid_on_approve cộng vào «đã trả».
  SELECT round(COALESCE((SELECT sum(it.amount) FROM public.income_expense_items it
                          WHERE it.income_expense_id = p_ie.id AND it.description LIKE 'Tiền thực nhận%'), p_ie.total_amount, 0))
    INTO v_tien;
  v_con := greatest(round(COALESCE(v_bang.take_home, 0) - COALESCE(v_bang.paid, 0)), 0);
  IF v_tien <= v_con THEN RETURN NULL; END IF;
  -- Ai đọc được số: đúng ba nhóm mà RLS của salary_monthly cho đọc (quản trị hệ thống, Chủ công ty của công ty đó, chính người nhận).
  IF (public.is_super_admin() OR v_bang.staff_id = auth.uid()
      OR v_bang.organization_id IN (SELECT app_private.my_company_owner_org_ids_v1())) IS NOT TRUE THEN
    RETURN format('Lương tháng %s của người này không còn đủ để trả phiếu này. Huỷ phiếu rồi trả đúng số còn lại ở trang Lương.', v_thang);
  END IF;
  IF round(COALESCE(v_bang.take_home, 0)) <= 0 THEN
    RETURN format('Lương tháng %s của người này đã chốt không có tiền thực nhận, nên không có khoản nào để trả. Huỷ phiếu này.', v_thang);
  END IF;
  IF v_con = 0 THEN
    RETURN format('Lương tháng %s của người này đã trả đủ, không còn khoản nào để trả. Huỷ phiếu này.', v_thang);
  END IF;
  RETURN format('Lương tháng %s của người này chỉ còn được trả %s, phiếu này trả %s. Huỷ phiếu rồi trả đúng số còn lại ở trang Lương.',
    v_thang, app_private.thu_chi_tien_v1(v_con), app_private.thu_chi_tien_v1(v_tien));
END
$function$;

REVOKE ALL ON FUNCTION app_private.thu_chi_vuot_luong_v1(public.income_expenses) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION app_private.thu_chi_vuot_luong_v1(public.income_expenses) IS 'Phiếu trả lương vượt số còn phải trả của kỳ đã chốt: câu báo, kèm số còn được trả nếu người hỏi đọc được bảng lương đó. Còn trong hạn hoặc không xét được thì NULL.';

-- ---------------------------------------------------------------------------
-- 2. NÚT CHI, LÕI CHI VÀ CHI NHIỀU PHIẾU
-- ---------------------------------------------------------------------------
-- Vá thân hàm đang chạy: ghim md5 trước và sau. Thân đã là bản mới thì bỏ qua, thân lạ thì DỪNG, không đè.
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Xét sau cùng: chỉ người đang được phép chi phiếu này mới nhận câu báo về lương.
    ('app_private.thu_chi_xet_chi_v1(income_expenses,jsonb)', '65be7087b5ecbc3440a122260e645eaa', '0847214596cf0020140440d005035409', ARRAY[
ARRAY[$v0a$  RETURN jsonb_build_object('allowed', v_ly_do IS NULL, 'reason', v_ly_do, 'ma', v_ma,
$v0a$,
$v0b$  IF v_ly_do IS NULL AND p_ie.salary_staff_id IS NOT NULL THEN
    v_ly_do := app_private.thu_chi_vuot_luong_v1(p_ie);
  END IF;
  RETURN jsonb_build_object('allowed', v_ly_do IS NULL, 'reason', v_ly_do, 'ma', v_ma,
$v0b$]
    ]),
    ('public.thu_chi_chi_nhieu_v1(jsonb)', 'bb39a8cbfd4b6622bb0f0dd4e05465f1', '982cd30bcf857d285830b3a44c56dd2b', ARRAY[
ARRAY[$v0a$   -- tổng tiền người bấm nhìn thấy trên hộp
$v0a$,
$v0b$   -- tổng tiền người bấm nhìn thấy trên hộp
  v_ban  jsonb;   -- phiên bản từng phiếu người bấm nhìn thấy, tra theo mã phiếu
  v_ma   text[];
$v0b$],
ARRAY[$v1a$    RAISE EXCEPTION 'Mã lần bấm dài quá 120 ký tự.' USING ERRCODE = '22023';
  END IF;
$v1a$,
$v1b$    RAISE EXCEPTION 'Mã lần bấm dài quá 120 ký tự.' USING ERRCODE = '22023';
  END IF;
  -- Đã gửi phiên bản thì phải đủ: mỗi phiếu trong lượt đúng một dòng, hai phiên bản là số nguyên. Bỏ qua dòng hỏng là bỏ mất phép kiểm.
  -- Web bản cũ không gửi: đầu vào của lõi, và mã băm lần bấm, y như trước.
  IF input ? 'expectedVersions' THEN
    SELECT array_agg(d.ma ORDER BY d.ma COLLATE "C"), jsonb_object_agg(d.ma, d.hai_so) FILTER (WHERE d.ma IS NOT NULL) INTO v_ma, v_ban
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(input->'expectedVersions') = 'array' THEN input->'expectedVersions' ELSE '[]'::jsonb END) e(value)
      CROSS JOIN LATERAL (SELECT
        CASE WHEN jsonb_typeof(e.value->'expectedApprovalVersion') = 'number' AND e.value->>'expectedApprovalVersion' ~ '^[0-9]{1,18}$'
              AND jsonb_typeof(e.value->'expectedPostingVersion') = 'number' AND e.value->>'expectedPostingVersion' ~ '^[0-9]{1,18}$'
             THEN lower(e.value->>'voucherId') END AS ma,
        jsonb_build_object('expectedApprovalVersion', e.value->'expectedApprovalVersion', 'expectedPostingVersion', e.value->'expectedPostingVersion') AS hai_so) d;
    IF v_ma IS DISTINCT FROM v_ids::text[] THEN
      RAISE EXCEPTION 'Danh sách phiếu gửi lên chưa hợp lệ. Tải lại trang rồi chi lại.' USING ERRCODE = '22023';
    END IF;
  END IF;
$v1b$],
ARRAY[$v2a$      (input - ARRAY['voucherIds', 'expectedTotal', 'expectedApprovalVersion', 'expectedPostingVersion'])
$v2a$,
$v2b$      (input - ARRAY['voucherIds', 'expectedTotal', 'expectedVersions', 'expectedApprovalVersion', 'expectedPostingVersion'])
      || COALESCE(v_ban->v_id::text, '{}'::jsonb)
$v2b$]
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
-- 3. TỰ KIỂM
-- ---------------------------------------------------------------------------
DO $tu_kiem$
BEGIN
  IF has_function_privilege('authenticated', 'app_private.thu_chi_vuot_luong_v1(public.income_expenses)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.thu_chi_chi_nhieu_v1(jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.thu_chi_chi_nhieu_v1(jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Quyền gọi hàm chi không đúng' USING ERRCODE = '55000';
  END IF;
END
$tu_kiem$;

COMMIT;
