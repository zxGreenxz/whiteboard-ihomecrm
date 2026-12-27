-- Chỉ chặn khôi phục hợp đồng đã đảo giao dịch khi huỷ nhầm. Hợp đồng ẩn thông thường vẫn mở lại được.
-- Giữ VOLATILE để thấy vết huỷ vừa được ghi khi phiên khôi phục phải đợi khoá hợp đồng.
CREATE OR REPLACE FUNCTION app_private.guard_mistaken_contract_restore_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
BEGIN
  IF EXISTS(SELECT 1 FROM app_private.mistaken_contract_cancellations m WHERE m.contract_id=OLD.id) THEN
    RAISE EXCEPTION 'Hợp đồng đã huỷ vì lập nhầm, không khôi phục được. Hãy lập hợp đồng mới.' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $f$;
REVOKE ALL ON FUNCTION app_private.guard_mistaken_contract_restore_v1() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS guard_mistaken_contract_restore ON public.contracts;
CREATE TRIGGER guard_mistaken_contract_restore BEFORE UPDATE OF deleted_at ON public.contracts
  FOR EACH ROW WHEN (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION app_private.guard_mistaken_contract_restore_v1();

-- Khi có dấu lập, chỉ tờ đầu ghi trong dấu được huỷ cùng hợp đồng. Nếu lúc lập không có tờ đầu,
-- phải xử lý riêng mọi hoá đơn phát sinh. Hợp đồng cũ không có dấu vẫn giữ điều kiện dành cho chủ.
-- Mọi phiếu vẫn được xét như cũ. Phiếu người đang bấm không có quyền xem thì không nêu mã, phiếu chi độc lập thì không nhắc.
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.cancel_mistaken_contract_v1(uuid,timestamp with time zone,text,text,boolean)', '48c007d2fa4f3cc53b7aa6330122fa5f', '32b3e9b4ba1ff472016fa3cd80653a25', ARRAY[
ARRAY[$v0a$(first_invoice IS NOT NULL AND inv.id<>first_invoice)$v0a$, $v0b$(made_at IS NOT NULL AND inv.id IS DISTINCT FROM first_invoice)$v0b$],
ARRAY[$v1a$undo_ids uuid[]:='{}'; before_change jsonb;$v1a$, $v1b$undo_ids uuid[]:='{}'; can_read boolean; before_change jsonb;$v1b$],
ARRAY[$v2a$    issues:=array_append(issues,format('Huỷ phiếu hoa hồng %s trước.',row_change.code));$v2a$, $v2b$    can_read:=coalesce(app_private.ie_supplement_can_read_v1(row_change.id),false);
    issues:=array_append(issues,format('Huỷ phiếu hoa hồng %s trước.',CASE WHEN can_read THEN row_change.code ELSE '(ngoài quyền xem)' END));$v2b$],
ARRAY[$v3a$    ORDER BY ie.id FOR UPDATE LOOP
    IF v.commission_kind IS NOT NULL THEN$v3a$, $v3b$    ORDER BY ie.id FOR UPDATE LOOP
    can_read:=coalesce(app_private.ie_supplement_can_read_v1(v.id),false);
    IF NOT can_read THEN v.code:='(ngoài quyền xem)'; END IF;
    IF v.commission_kind IS NOT NULL THEN$v3b$],
ARRAY[$v4a$           WHERE item.income_expense_id=v.id AND item.accounting_class='DEPOSIT') THEN
      SELECT a.name INTO book$v4a$, $v4b$           WHERE item.income_expense_id=v.id AND item.accounting_class='DEPOSIT') THEN
      -- Phiếu chi độc lập không bị đụng tới, nên người không có quyền xem thì không nhắc.
      CONTINUE WHEN NOT can_read;
      SELECT a.name INTO book$v4b$]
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
