-- Hoá đơn đã huỷ thuộc một lần bỏ cọc chỉ được mở lại bằng «Lùi lại bỏ cọc».
-- Đặt ở trigger để mọi đường phục hồi đều qua, không sửa thân RPC đang được ghim md5.
CREATE OR REPLACE FUNCTION app_private.guard_forfeit_invoice_restore_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
BEGIN
  -- Chính lệnh lùi đang trả hoá đơn về số cũ.
  IF EXISTS (SELECT 1 FROM app_private.forfeit_reversal_gate g
      WHERE g.txid=pg_catalog.txid_current() AND g.contract_id=OLD.contract_id) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM app_private.contract_forfeit_snapshots s
      WHERE s.contract_id=OLD.contract_id AND s.organization_id=OLD.organization_id AND s.reversed_at IS NOT NULL
        AND OLD.id::text IN (s.writer_result#>>'{termination,settlement_invoice_id}',
                             s.writer_result#>>'{termination,extra_invoice_id}')) THEN
    RAISE EXCEPTION 'Hoá đơn này thuộc lần bỏ cọc đã lùi, không phục hồi được.'
      USING ERRCODE='P0001', HINT='job_rule:forfeit_invoice_restore';
  END IF;
  IF EXISTS (SELECT 1 FROM app_private.contract_forfeit_snapshots s
      WHERE s.contract_id=OLD.contract_id AND s.organization_id=OLD.organization_id AND s.reversed_at IS NULL
        AND s.after_state#>>ARRAY['invoices',OLD.id::text,'status']='CANCELLED'
        AND s.before_state#>>ARRAY['invoices',OLD.id::text,'status'] IS DISTINCT FROM 'CANCELLED') THEN
    RAISE EXCEPTION 'Hoá đơn này huỷ theo lần bỏ cọc. Muốn mở lại thì chủ bấm «Lùi lại bỏ cọc» trên hợp đồng.'
      USING ERRCODE='P0001', HINT='job_rule:forfeit_invoice_restore';
  END IF;
  RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION app_private.guard_forfeit_invoice_restore_v1() FROM PUBLIC,anon,authenticated,service_role;

DROP TRIGGER IF EXISTS a02_forfeit_invoice_restore_guard ON public.invoices;
CREATE TRIGGER a02_forfeit_invoice_restore_guard BEFORE UPDATE OF status ON public.invoices
  FOR EACH ROW WHEN (OLD.status='CANCELLED' AND NEW.status IS DISTINCT FROM 'CANCELLED')
  EXECUTE FUNCTION app_private.guard_forfeit_invoice_restore_v1();
