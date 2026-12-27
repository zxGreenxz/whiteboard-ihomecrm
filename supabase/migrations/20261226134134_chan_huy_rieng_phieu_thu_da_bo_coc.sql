-- Phần A. Bảo vệ phiếu gốc, kể cả ghi nhận qua cọc giữ chỗ có liên kết riêng.
CREATE INDEX IF NOT EXISTS income_expenses_payment_collection_forfeit_idx
  ON public.income_expenses(payment_collection_id) WHERE payment_collection_id IS NOT NULL;

CREATE OR REPLACE FUNCTION app_private.forfeit_deposit_contracts_v1(p_id uuid)
RETURNS TABLE(contract_id uuid, organization_id uuid)
LANGUAGE sql STABLE SET search_path TO 'pg_catalog'
AS $function$
  -- Một lần thu có thể tách tiền phòng và tiền cọc ra hai sổ.
  -- Hỏi trước hay ghi thật từ phiếu nào cũng phải xét cả lần thu.
  SELECT DISTINCT c.id, c.organization_id
    FROM public.income_expenses source
    JOIN public.income_expenses v ON v.organization_id=source.organization_id
     AND (v.id=source.id OR v.payment_collection_id=source.payment_collection_id)
    CROSS JOIN LATERAL (
      SELECT v.contract_id AS id
      UNION SELECT l.contract_id FROM public.contract_deposit_links l WHERE l.income_expense_id=v.id
    ) x JOIN public.contracts c ON c.id=x.id AND c.organization_id=v.organization_id
   WHERE source.id=p_id AND source.type='INCOME'
     AND v.type='INCOME' AND v.approval_status='APPROVED' AND v.deleted_at IS NULL
     AND EXISTS (
       SELECT 1 FROM public.income_expense_items i
       LEFT JOIN public.income_expense_types typ ON typ.id=i.income_expense_type_id
       WHERE i.income_expense_id=v.id AND (i.accounting_class='DEPOSIT' OR typ.is_deposit))
$function$;
REVOKE ALL ON FUNCTION app_private.forfeit_deposit_contracts_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.forfeit_deposit_block_v1(p_id uuid)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'pg_catalog'
AS $function$
  SELECT 'Hợp đồng này đã bỏ cọc, không huỷ riêng phiếu cọc được. Báo chủ.'::text
   WHERE EXISTS (
     SELECT 1 FROM app_private.forfeit_deposit_contracts_v1(p_id) c
     JOIN app_private.termination_forfeit_authorizations f
       ON f.contract_id=c.contract_id AND f.organization_id=c.organization_id
     JOIN public.income_expenses e ON e.id IN (f.revenue_voucher_id,f.offset_voucher_id)
      AND e.organization_id=f.organization_id
     WHERE p_id NOT IN (f.revenue_voucher_id,f.offset_voucher_id)
       AND e.deleted_at IS NULL AND e.approval_status<>'CANCELLED')
$function$;
REVOKE ALL ON FUNCTION app_private.forfeit_deposit_block_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.guard_forfeited_deposit_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
DECLARE source_id uuid; reason text;
BEGIN
  -- Huỷ tại chỗ và xoá mềm làm phiếu gốc rời tập đã thu. Đường kế toán
  -- giữ nguyên phiếu gốc và thêm phiếu đối ứng mang reversal_of_income_expense_id.
  IF TG_OP<>'INSERT' AND OLD.type='INCOME' AND OLD.approval_status='APPROVED' AND OLD.deleted_at IS NULL
     AND (TG_OP='DELETE' OR NEW.approval_status IS DISTINCT FROM OLD.approval_status
          OR (NEW.posting_status='REVERSED' AND OLD.posting_status IS DISTINCT FROM NEW.posting_status)
          OR NEW.deleted_at IS NOT NULL OR NEW.type IS DISTINCT FROM OLD.type) THEN
    source_id:=OLD.id;
  ELSIF TG_OP<>'DELETE' AND NEW.reversal_of_income_expense_id IS NOT NULL
     AND (TG_OP='INSERT' OR NEW.reversal_of_income_expense_id IS DISTINCT FROM OLD.reversal_of_income_expense_id
          OR (NEW.approval_status='APPROVED' AND OLD.approval_status IS DISTINCT FROM NEW.approval_status)
          OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)) THEN
    source_id:=NEW.reversal_of_income_expense_id;
  END IF;
  IF source_id IS NOT NULL THEN
    -- Đã cầm khoá phiếu: không đợi ngược thứ tự với lệnh bỏ cọc đang cầm khoá hợp đồng.
    PERFORM c.id FROM public.contracts c JOIN app_private.forfeit_deposit_contracts_v1(source_id) s
       ON c.id=s.contract_id ORDER BY c.id FOR NO KEY UPDATE OF c NOWAIT;
    reason:=app_private.forfeit_deposit_block_v1(source_id);
    IF reason IS NOT NULL THEN RAISE EXCEPTION '%',reason USING ERRCODE='55000'; END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION app_private.guard_forfeited_deposit_v1() FROM PUBLIC,anon,authenticated,service_role;

DROP TRIGGER IF EXISTS a00_forfeited_deposit_guard ON public.income_expenses;
CREATE TRIGGER a00_forfeited_deposit_guard BEFORE INSERT OR DELETE OR UPDATE OF approval_status,posting_status,deleted_at,type,reversal_of_income_expense_id
ON public.income_expenses FOR EACH ROW EXECUTE FUNCTION app_private.guard_forfeited_deposit_v1();

DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.can_cancel_income_voucher_v1(uuid[])', 'c8c3e8d98ac19b877442726aa79ea83b', 'ae7b4e44e1420aa003ee0aaef800750f', ARRAY[
ARRAY[$v0a$      v_block := app_private.period_block_code_v1(v_id);$v0a$, $v0b$      v_block := coalesce(app_private.forfeit_deposit_block_v1(v_id), app_private.period_block_code_v1(v_id));$v0b$]
    ]),
    ('app_private.thu_chi_xet_huy_v1(income_expenses,jsonb)', '25e858d8551f8790b1029028d0c449c2', '88664a9aee99297f5dfce842ec1eabfd', ARRAY[
ARRAY[$v0a$  SELECT o.flow_kind INTO v_flow FROM app_private.income_expense_flow_ownership o WHERE o.income_expense_id = p_ie.id;$v0a$, $v0b$  IF p_ie.type='INCOME' THEN
    v_ly_do:=app_private.forfeit_deposit_block_v1(p_ie.id);
    IF v_ly_do IS NOT NULL THEN
      RETURN jsonb_build_object('allowed',false,'reason',v_ly_do,'ma','55000','mode','THU','effects','[]'::jsonb,'kem',v_kem);
    END IF;
  END IF;
  SELECT o.flow_kind INTO v_flow FROM app_private.income_expense_flow_ownership o WHERE o.income_expense_id = p_ie.id;$v0b$]
    ]),
    ('public.can_reverse_collection_v1(uuid[])', 'cae9ed7f3533b576dff53d79a5ede9ff', '602cec0c46dcd9c3e8243ed6fa4733f5', ARRAY[
ARRAY[$v0a$    -- ĐỢT A: bỏ gate quyền/sổ-được-nhìn theo từng tender, khớp writer.$v0a$, $v0b$    SELECT app_private.forfeit_deposit_block_v1(t.voucher_id) INTO v_block
      FROM public.invoice_payment_tenders t WHERE t.collection_id=v_id
        AND app_private.forfeit_deposit_block_v1(t.voucher_id) IS NOT NULL LIMIT 1;
    IF v_block IS NOT NULL THEN
      collection_id:=v_id; mode:='BLOCKED'; reason_code:=v_block; RETURN NEXT; CONTINUE;
    END IF;

    -- ĐỢT A: bỏ gate quyền/sổ-được-nhìn theo từng tender, khớp writer.$v0b$]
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
