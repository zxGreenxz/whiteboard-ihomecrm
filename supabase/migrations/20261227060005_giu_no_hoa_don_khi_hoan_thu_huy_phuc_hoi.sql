-- Mở lại nợ nguồn khi hoàn thu. Chặn huỷ, xoá và phục hồi làm sai nợ hoặc cọc.
-- Chỉ chấp nhận thân đã duyệt hoặc bản vá này khi chạy lại.
DO $truoc$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(replace(prosrc,chr(13),'')) INTO v_md5 FROM pg_catalog.pg_proc
   WHERE oid=pg_catalog.to_regprocedure('app_private.reopen_invoice_sources_v1()');
  IF v_md5 IS NULL OR v_md5 NOT IN ('58b151f581cf24e41724d758c6feeafb','8a9e2845352bdd182d6fbbea3f16ddfd') THEN
    RAISE EXCEPTION 'Thiếu hàm mở nợ nguồn hoặc thân hàm đã đổi' USING ERRCODE='55000';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE
       (oid=pg_catalog.to_regprocedure('app_private.guard_invoice_cancel_carried_debt_v1()')
        AND md5(replace(prosrc,chr(13),''))<>'5317a9211d0bb95c90fde698b32aaa53')
    OR (oid=pg_catalog.to_regprocedure('app_private.guard_invoice_restore_debt_v1()')
        AND md5(replace(prosrc,chr(13),''))<>'89b7150a6afb93e1ac34635a77a6be3e')) THEN
    RAISE EXCEPTION 'Đã có chốt huỷ hoặc phục hồi khác bản này' USING ERRCODE='55000';
  END IF;
END $truoc$;

CREATE OR REPLACE FUNCTION app_private.reopen_invoice_sources_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE src uuid;
BEGIN
  IF coalesce(OLD.previous_debt,0)<=0 THEN RETURN NEW; END IF;
  -- Công tắc tắt: chỉ tính lại tờ cũ khi tiền ở tờ gánh bị lấy ra, hoặc tờ gánh bị huỷ/xoá.
  -- Điều chỉnh TĂNG một tờ gánh đã thu đủ thì khoản nợ cũ vẫn là đã trả.
  IF NOT app_private.collect_by_contract_enabled_v1(OLD.organization_id)
     AND NOT EXISTS (SELECT FROM app_private.contract_receipts r
       WHERE r.contract_id=OLD.contract_id AND r.organization_id=OLD.organization_id
         AND (r.reversing_xid=pg_current_xact_id_if_assigned() OR r.writing_xid=pg_current_xact_id_if_assigned()))
     AND NEW.status <> 'CANCELLED' AND NEW.deleted_at IS NULL
     AND coalesce(NEW.paid_amount,0) >= coalesce(OLD.paid_amount,0) THEN
    RETURN NEW;
  END IF;
  IF (OLD.status='PAID' AND OLD.deleted_at IS NULL)=(NEW.status='PAID' AND NEW.deleted_at IS NULL)
    OR (OLD.status<>'PAID' AND NEW.deleted_at IS NULL) THEN RETURN NEW; END IF;
  FOR src IN SELECT i.id FROM public.invoices i
    WHERE i.organization_id=OLD.organization_id AND i.id<>OLD.id AND i.deleted_at IS NULL
      AND EXISTS (SELECT FROM jsonb_array_elements(OLD.previous_debt_sources) x
        WHERE x->>'type'='invoice' AND x->>'id'=i.id::text)
    ORDER BY i.id
  LOOP
    PERFORM public.recompute_invoice_for_id(src);
  END LOOP;
  RETURN NEW;
END $function$;

-- Không cho huỷ hoặc xoá hoá đơn khi nợ của nó còn nằm trong một hoá đơn khác đang có hiệu lực.
-- Xét lúc chốt giao dịch: bỏ cọc huỷ cả chuỗi hoá đơn một lượt thì không vướng, không đường huỷ nào phải sửa thân.
CREATE OR REPLACE FUNCTION app_private.guard_invoice_cancel_carried_debt_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE v_carrier text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.invoices i
      WHERE i.id=NEW.id AND (i.status='CANCELLED' OR i.deleted_at IS NOT NULL)) THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(c.invoice_number||' ','')||'tháng '||c.billing_month INTO v_carrier FROM public.invoices c
   WHERE c.organization_id=NEW.organization_id AND c.contract_id=NEW.contract_id AND c.id<>NEW.id
     AND c.deleted_at IS NULL AND c.status<>'CANCELLED'
     AND c.previous_debt_sources
       @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('type','invoice','id',NEW.id::text))
   ORDER BY c.billing_month LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Nợ của hoá đơn này đã chuyển sang hoá đơn %. Huỷ hoá đơn đó trước.', v_carrier
      USING ERRCODE='PT409', HINT='job_rule:invoice_debt_carried';
  END IF;
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION app_private.guard_invoice_cancel_carried_debt_v1() FROM PUBLIC,anon,authenticated,service_role;

DROP TRIGGER IF EXISTS invoice_cancel_carried_debt_guard ON public.invoices;
CREATE CONSTRAINT TRIGGER invoice_cancel_carried_debt_guard AFTER UPDATE OF status,deleted_at ON public.invoices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN ((NEW.status='CANCELLED' AND OLD.status IS DISTINCT FROM 'CANCELLED') OR (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL))
  EXECUTE FUNCTION app_private.guard_invoice_cancel_carried_debt_v1();

-- Hoá đơn đã huỷ còn chép nợ cũ hoặc tiền cọc: chỉ mở lại khi khoản đó vẫn chưa được trả hay chuyển sang hoá đơn khác.
-- Đặt ở trigger để mọi đường phục hồi đều qua, không sửa thân RPC đang được ghim md5.
CREATE OR REPLACE FUNCTION app_private.guard_invoice_restore_debt_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE v_other text; v_deposit numeric; v_used numeric; v_agreed numeric;
BEGIN
  -- Lệnh lùi bỏ cọc trả hoá đơn về đúng số cũ và tự đối chiếu.
  IF EXISTS (SELECT 1 FROM app_private.forfeit_reversal_gate g
      WHERE g.txid=pg_catalog.txid_current() AND g.contract_id=OLD.contract_id) THEN
    RETURN NEW;
  END IF;

  IF coalesce(OLD.previous_debt,0)>0 THEN
    IF app_private.collect_by_contract_enabled_v1(OLD.organization_id) THEN
      RAISE EXCEPTION 'Hoá đơn này còn chép nợ tháng cũ. Lập hoá đơn mới; nợ cũ thu ở chính tháng đó.'
        USING ERRCODE='P0001', HINT='job_rule:invoice_restore_debt';
    END IF;
    SELECT coalesce(c.invoice_number,c.billing_month) INTO v_other FROM public.invoices c
     WHERE c.organization_id=OLD.organization_id AND c.contract_id=OLD.contract_id AND c.id<>OLD.id
       AND c.deleted_at IS NULL AND c.status<>'CANCELLED'
       AND EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(OLD.previous_debt_sources) s
         WHERE s->>'type'='invoice' AND c.previous_debt_sources
           @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('type','invoice','id',s->>'id')))
     ORDER BY c.billing_month LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Nợ cũ trong hoá đơn này đã chuyển sang hoá đơn %. Lập hoá đơn mới thay vì phục hồi.', v_other
        USING ERRCODE='P0001', HINT='job_rule:invoice_restore_debt';
    END IF;
    SELECT coalesce(x.invoice_number,x.billing_month) INTO v_other
      FROM pg_catalog.jsonb_array_elements(OLD.previous_debt_sources) s
      JOIN public.invoices x ON x.id=(s->>'id')::uuid AND x.organization_id=OLD.organization_id
     WHERE s->>'type'='invoice' AND (x.deleted_at IS NOT NULL OR x.status='CANCELLED'
       OR (s->>'amount')::numeric-(coalesce(x.total_amount,0)-coalesce(x.paid_amount,0))>=0.01)
     ORDER BY x.billing_month LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Nợ cũ trong hoá đơn này đã được trả hoặc huỷ ở hoá đơn %. Lập hoá đơn mới thay vì phục hồi.', v_other
        USING ERRCODE='P0001', HINT='job_rule:invoice_restore_debt';
    END IF;
  END IF;

  v_deposit:=app_private.invoice_deposit_outstanding_v1(OLD.id,coalesce(OLD.total_amount,0)-coalesce(OLD.paid_amount,0));
  IF v_deposit>0 AND OLD.contract_id IS NOT NULL THEN
    SELECT coalesce(c.deposit_paid,0),coalesce(c.total_deposit,0) INTO v_used,v_agreed FROM public.contracts c WHERE c.id=OLD.contract_id;
    SELECT v_used+coalesce(sum(app_private.invoice_deposit_outstanding_v1(i.id,i.total_amount-coalesce(i.paid_amount,0))),0) INTO v_used
      FROM public.invoices i WHERE i.contract_id=OLD.contract_id AND i.id<>OLD.id AND i.deleted_at IS NULL
       AND i.status IN ('APPROVED','PARTIAL_PAID','OVERDUE') AND i.total_amount>coalesce(i.paid_amount,0);
    IF v_used+v_deposit>v_agreed THEN
      RAISE EXCEPTION 'Tiền cọc trong hoá đơn này đã thu hoặc đã nằm ở hoá đơn khác. Lập hoá đơn mới thay vì phục hồi.'
        USING ERRCODE='P0001', HINT='job_rule:invoice_restore_debt';
    END IF;
  END IF;
  RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION app_private.guard_invoice_restore_debt_v1() FROM PUBLIC,anon,authenticated,service_role;

DROP TRIGGER IF EXISTS a03_invoice_restore_debt_guard ON public.invoices;
CREATE TRIGGER a03_invoice_restore_debt_guard BEFORE UPDATE OF status ON public.invoices
  FOR EACH ROW WHEN (OLD.status='CANCELLED' AND NEW.status IS DISTINCT FROM 'CANCELLED')
  EXECUTE FUNCTION app_private.guard_invoice_restore_debt_v1();

DO $sau$
DECLARE
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('app_private.reopen_invoice_sources_v1()', '8a9e2845352bdd182d6fbbea3f16ddfd'),
    ('app_private.guard_invoice_cancel_carried_debt_v1()', '5317a9211d0bb95c90fde698b32aaa53'),
    ('app_private.guard_invoice_restore_debt_v1()', '89b7150a6afb93e1ac34635a77a6be3e')
  ) AS t(signature, expected) LOOP
    IF (SELECT md5(replace(prosrc,chr(13),'')) FROM pg_catalog.pg_proc
        WHERE oid=pg_catalog.to_regprocedure(f.signature)) IS DISTINCT FROM f.expected THEN
      RAISE EXCEPTION 'Thân hàm sau khi vá không khớp: %', f.signature USING ERRCODE='55000';
    END IF;
  END LOOP;
END $sau$;
