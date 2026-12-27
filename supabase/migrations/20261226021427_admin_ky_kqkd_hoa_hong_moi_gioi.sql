-- Kỳ phân bổ và cờ KQKD của phiếu chi hoa hồng môi giới từ hợp đồng.
-- Dùng hai trình ghi hiện tại để giữ khoá phiên bản, lịch sử, quyền xem và chống gửi lặp.
-- Tách quyền hạch toán khỏi quyền thay hạng mục hoặc ghi tiền vào sổ.
CREATE OR REPLACE FUNCTION app_private.thu_chi_hach_toan_moi_gioi_v1(p_ie public.income_expenses)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $fn$
  SELECT COALESCE(p_ie.type = 'EXPENSE' AND p_ie.system_source = 'contract.commission'
    AND p_ie.commission_kind = 'broker' AND p_ie.contract_id IS NOT NULL AND p_ie.deleted_at IS NULL
    AND p_ie.posting_mode = 'CASHBOOK' AND p_ie.building_id IS NOT NULL
    AND ((p_ie.approval_status = 'UNAPPROVED' AND p_ie.posting_status = 'UNPOSTED')
      OR (p_ie.approval_status = 'APPROVED' AND p_ie.posting_status IN ('POSTED','UNPOSTED','REVERSED')))
    AND p_ie.invoice_id IS NULL AND p_ie.shareholder_id IS NULL AND p_ie.salary_staff_id IS NULL
    AND p_ie.reversal_of_income_expense_id IS NULL AND p_ie.handover_id IS NULL
    AND p_ie.handover_transfer_id IS NULL AND p_ie.profit_manager_id IS NULL
    AND public.is_admin() AND p_ie.organization_id = ANY(public.my_org_ids())
    AND public.can_access_building(p_ie.building_id), false)
$fn$;
REVOKE ALL ON FUNCTION app_private.thu_chi_hach_toan_moi_gioi_v1(public.income_expenses) FROM PUBLIC, anon, authenticated, service_role;

-- p_dong là dòng đã chuẩn hoá và kiểm ngày ở trình ghi, NULL khi chỉ đổi cờ.
-- Kiểm cả kỳ cũ và kỳ đích, kể cả khi một bên không tính vào lợi nhuận.
CREATE OR REPLACE FUNCTION app_private.thu_chi_kiem_ky_moi_gioi_v1(
  p_ie public.income_expenses, p_dong jsonb, p_ly_do text
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE
  v_cu public.income_expense_items;
  v_moi jsonb;
  v_thang date;
BEGIN
  IF NOT app_private.thu_chi_hach_toan_moi_gioi_v1(p_ie) THEN
    RAISE EXCEPTION 'Chỉ admin được đổi kỳ phân bổ hoặc cách tính hoa hồng môi giới vào lợi nhuận.' USING ERRCODE='42501';
  END IF;
  PERFORM app_private.commission_reason_v1(p_ly_do, true);
  PERFORM app_private.assert_period_open_for_edit_v1(p_ie.id, 'sửa');
  -- Mỗi phiếu môi giới do hợp đồng lập có đúng một dòng. Không đoán cách ghép dòng nếu dữ liệu cũ khác cấu trúc.
  IF (SELECT count(*) FROM public.income_expense_items WHERE income_expense_id=p_ie.id) <> 1
     OR (p_dong IS NOT NULL AND jsonb_array_length(p_dong) <> 1) THEN
    RAISE EXCEPTION 'Phiếu môi giới phải có đúng một hạng mục gốc.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO STRICT v_cu FROM public.income_expense_items
   WHERE income_expense_id=p_ie.id AND organization_id=p_ie.organization_id FOR UPDATE;
  v_thang := app_private.profit_line_locked_month_v1(p_ie.building_id,p_ie.voucher_date,v_cu.start_date,v_cu.end_date);
  IF v_thang IS NOT NULL THEN PERFORM app_private.raise_profit_period_locked_v1(p_ie.building_id,v_thang); END IF;
  IF p_dong IS NOT NULL THEN
    v_moi := p_dong->0;
    IF (v_moi->>'t')::uuid IS DISTINCT FROM v_cu.income_expense_type_id
       OR (p_ie.approval_status='APPROVED' AND (
         (v_moi->>'q')::numeric IS DISTINCT FROM v_cu.quantity OR (v_moi->>'p')::numeric IS DISTINCT FROM v_cu.unit_price
         OR v_moi->>'d' IS DISTINCT FROM NULLIF(btrim(v_cu.description),''))) THEN
      RAISE EXCEPTION 'Giữ nguyên hạng mục gốc của phiếu hoa hồng.' USING ERRCODE='42501';
    END IF;
    v_thang := app_private.profit_line_locked_month_v1(p_ie.building_id,p_ie.voucher_date,(v_moi->>'s')::date,(v_moi->>'e')::date);
    IF v_thang IS NOT NULL THEN PERFORM app_private.raise_profit_period_locked_v1(p_ie.building_id,v_thang); END IF;
  END IF;
END
$fn$;
REVOKE ALL ON FUNCTION app_private.thu_chi_kiem_ky_moi_gioi_v1(public.income_expenses,jsonb,text) FROM PUBLIC, anon, authenticated, service_role;

-- Vá thân hàm đang chạy: ghim md5 trước và sau. Thân đã là bản mới thì bỏ qua, thân lạ thì DỪNG, không đè.
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.commission_reason_revise_before_v1(uuid,bigint,jsonb,jsonb,text,text)', '2579cf30c46826a4b96286164e786634', 'ae3263d1fb92ead2cd47c3460965ec71', ARRAY[
ARRAY[$v0a$    OR t_bra IS DISTINCT FROM v_row.business_result_accounting
    OR t_repeat_cycle$v0a$,
$v0b$    OR (t_bra IS DISTINCT FROM v_row.business_result_accounting
        AND NOT app_private.thu_chi_hach_toan_moi_gioi_v1(v_row))
    OR t_repeat_cycle$v0b$],
ARRAY[$v1a$  -- ── 10. Có gì đổi thật$v1a$,
$v1b$  -- So kỳ theo loại hạng mục, không chặn quyền sửa giá đã có của người lập.
  IF v_row.system_source='contract.commission' AND v_row.commission_kind='broker' AND (
    t_bra IS DISTINCT FROM v_row.business_result_accounting OR (v_items_changed AND
      (SELECT jsonb_agg(x - ARRAY['d','q','p'] ORDER BY x - ARRAY['d','q','p']) FROM jsonb_array_elements(v_old_norm) x)
      IS DISTINCT FROM
      (SELECT jsonb_agg(x - ARRAY['d','q','p'] ORDER BY x - ARRAY['d','q','p']) FROM jsonb_array_elements(v_new_norm) x))) THEN
    PERFORM app_private.thu_chi_kiem_ky_moi_gioi_v1(v_row, CASE WHEN v_items_changed THEN v_new_items END, v_reason);
  END IF;

  -- ── 10. Có gì đổi thật$v1b$]
    ]),
    ('app_private.thu_chi_xet_sua_v1(public.income_expenses,jsonb,jsonb)', 'b2e8bd1054cf56961c42830835f614f5', '2592717f52783e863335c51f722aeaf6', ARRAY[
ARRAY[$v0a$  ELSIF p_ie.posting_status IS DISTINCT FROM 'POSTED' THEN$v0a$,
$v0b$  ELSIF p_ie.approval_status='APPROVED' AND p_ie.posting_status IN ('REVERSED','UNPOSTED')
        AND p_ie.active_posting_id_v2 IS NULL AND app_private.thu_chi_hach_toan_moi_gioi_v1(p_ie) THEN
    -- Sau hoàn tác vẫn là Chưa chi. Chỉ mở kỳ và KQKD, các nhóm khác vẫn khoá.
    v_ly_do := app_private.thu_chi_khoa_ky_v1(p_ie, 'sửa');
    SELECT jsonb_object_agg(k, 'Chỉ sửa kỳ phân bổ và cách hạch toán.'::text), jsonb_object_agg(k, '55000'::text)
      INTO v_khoa, v_ma_nhom FROM unnest(ARRAY['amount','cashbook','date','items','place','content','images']) AS t(k);
    RETURN jsonb_build_object('allowed', v_ly_do IS NULL, 'reason', v_ly_do, 'ma', v_ma, 'locked', v_khoa, 'maNhom', v_ma_nhom,
      'brokerAccounting', v_ly_do IS NULL, 'needReason', true, 'postedOn', NULL, 'cashbookId', NULL);
  ELSIF p_ie.posting_status IS DISTINCT FROM 'POSTED' THEN$v0b$],
ARRAY[$v1a$    'needReason', v_ly_do IS NULL AND app_private.is_commission_voucher_v1(p_ie.id),$v1a$,
$v1b$    'brokerAccounting', v_ly_do IS NULL AND v_ky IS NULL AND app_private.thu_chi_hach_toan_moi_gioi_v1(p_ie),
    'needReason', v_ly_do IS NULL AND app_private.is_commission_voucher_v1(p_ie.id),$v1b$]
    ]),
    ('app_private.thu_chi_sua_loi_v1(jsonb)', '90ec67baf57b4cec289d3fb0a5ae5a3c', 'b6ca9ba8af8f714cdcfb4bcffe838eed', ARRAY[
ARRAY[$v0a$'account_id', 'voucher_date', 'attachments']) THEN$v0a$,
$v0b$'account_id', 'voucher_date', 'attachments', 'business_result_accounting']) THEN$v0b$],
ARRAY[$v1a$  IF jsonb_typeof(input->'items') IS DISTINCT FROM 'null' AND input ? 'items' AND v_goc.id IS NOT NULL THEN$v1a$,
$v1b$  IF v_patch ? 'business_result_accounting' THEN
    IF jsonb_typeof(v_patch->'business_result_accounting') <> 'boolean' OR NOT app_private.thu_chi_hach_toan_moi_gioi_v1(v_ie) THEN
      RAISE EXCEPTION 'Không được thay đổi cách hạch toán của phiếu này.' USING ERRCODE='42501';
    END IF;
    v_moi.business_result_accounting := (v_patch->>'business_result_accounting')::boolean;
  END IF;
  IF jsonb_typeof(input->'items') IS DISTINCT FROM 'null' AND input ? 'items'
     AND (v_goc.id IS NOT NULL OR app_private.thu_chi_hach_toan_moi_gioi_v1(v_ie)) THEN$v1b$],
ARRAY[$v2a$  IF v_so IS DISTINCT FROM v_goc.account_id THEN$v2a$,
$v2b$  IF v_moi.business_result_accounting IS DISTINCT FROM v_ie.business_result_accounting THEN
    v_doi := v_doi || 'business_result_accounting'::text;
    v_ke := v_ke || 'hạch toán kết quả kinh doanh'::text;
  END IF;
  IF v_so IS DISTINCT FROM v_goc.account_id THEN$v2b$],
ARRAY[$v3a$  FOREACH v_k IN ARRAY v_nhom LOOP$v3a$,
$v3b$  IF 'business_result_accounting' = ANY(v_doi) OR ('items' = ANY(v_nhom)
      AND v_ie.system_source='contract.commission' AND v_ie.commission_kind='broker') THEN
    IF NOT COALESCE((v_xet->>'brokerAccounting')::boolean,false) THEN
      RAISE EXCEPTION '%', COALESCE(v_xet->>'reason',v_xet#>>'{locked,items}','Không được sửa kỳ và cách hạch toán.')
        USING ERRCODE='42501';
    END IF;
    PERFORM app_private.thu_chi_kiem_ky_moi_gioi_v1(v_ie, v_hm->'dong', input->>'reason');
    -- Chỉ thay ngày trên chính dòng đã kiểm, không mở quyền thay thế hạng mục.
    v_nhom := array_remove(v_nhom, 'items') || 'brokerAccounting'::text;
  END IF;
  FOREACH v_k IN ARRAY v_nhom LOOP$v3b$],
ARRAY[$v4a$  IF 'items' = ANY (v_nhom) THEN$v4a$,
$v4b$  IF 'brokerAccounting' = ANY(v_nhom) AND 'items' = ANY(v_doi) THEN
    UPDATE public.income_expense_items
       SET start_date=(v_hm#>>'{dong,0,s}')::date, end_date=(v_hm#>>'{dong,0,e}')::date
     WHERE income_expense_id=v_voucher AND organization_id=v_ie.organization_id;
  ELSIF 'items' = ANY (v_nhom) THEN$v4b$],
ARRAY[$v5a$  -- Một lệnh ghi duy nhất lên đầu phiếu:$v5a$,
$v5b$  IF 'business_result_accounting' = ANY(v_doi) THEN
    UPDATE public.income_expenses SET business_result_accounting=v_moi.business_result_accounting WHERE id=v_voucher;
  END IF;
  -- Một lệnh ghi duy nhất lên đầu phiếu:$v5b$],
ARRAY[$v6a$  VALUES (v_ie.organization_id, v_voucher, v_lan, 'EDIT_POSTED', v_uid,$v6a$,
$v6b$  VALUES (v_ie.organization_id, v_voucher, v_lan, CASE WHEN v_ie.posting_status='POSTED' THEN 'EDIT_POSTED' ELSE 'EDIT_PENDING' END, v_uid,$v6b$],
ARRAY[$v7a$    left(format('Sửa phiếu %s lần %s: %s', CASE WHEN v_ie.type = 'EXPENSE' THEN 'đã chi' ELSE 'đã thu' END,$v7a$,
$v7b$    left(format('Sửa phiếu %s lần %s: %s', CASE WHEN v_ie.posting_status <> 'POSTED' THEN 'chưa chi' WHEN v_ie.type = 'EXPENSE' THEN 'đã chi' ELSE 'đã thu' END,$v7b$]
    ]),
    ('app_private.ie_revise_scope_delta_guard()', 'c4cd7086f659a792eabe708212a76107', 'ee1e46718a07371f31de155ba3be3844', ARRAY[
ARRAY[$v0a$    IF OLD.approval_status IS DISTINCT FROM 'APPROVED' OR OLD.posting_status IS DISTINCT FROM 'POSTED'$v0a$,
$v0b$    IF OLD.approval_status='APPROVED' AND app_private.thu_chi_hach_toan_moi_gioi_v1(OLD) THEN
      IF OLD.posting_status IN ('UNPOSTED','REVERSED') AND OLD.active_posting_id_v2 IS NULL THEN
        v_cho_doi := ARRAY['business_result_accounting','counts_in_business_result','kqkd_amount','approval_version','updated_at'];
        IF (to_jsonb(OLD) - v_cho_doi) IS DISTINCT FROM (to_jsonb(NEW) - v_cho_doi) THEN
          RAISE EXCEPTION 'Phiếu hoa hồng chưa chi chỉ được điều chỉnh kỳ và hạch toán.' USING ERRCODE='55000';
        END IF;
        RETURN NEW;
      END IF;
      v_cho_doi := v_cho_doi || 'business_result_accounting'::text;
    END IF;
    IF OLD.approval_status IS DISTINCT FROM 'APPROVED' OR OLD.posting_status IS DISTINCT FROM 'POSTED'$v0b$]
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
