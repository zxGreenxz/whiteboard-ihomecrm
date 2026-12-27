-- Công nợ không thu hồi được. Không biến nợ thành thanh toán hoặc sửa chứng từ gốc.
-- Khoá riêng cho mỗi đề nghị, giữ cả các lần bị từ chối và hết hiệu lực.
CREATE TABLE IF NOT EXISTS app_private.invoice_loss_requests (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  building_id uuid NOT NULL REFERENCES public.buildings(id),
  invoice_id uuid NOT NULL REFERENCES public.invoices(id),
  room_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  building_name text NOT NULL,
  room_name text NOT NULL,
  invoice_number text NOT NULL,
  billing_month text NOT NULL,
  amount numeric NOT NULL CHECK (amount > 0),
  paid numeric NOT NULL,
  revision integer NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  evidence text NOT NULL CHECK (length(btrim(evidence)) BETWEEN 1 AND 1500),
  requested_by uuid NOT NULL,
  requested_name text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','STALE')),
  reviewed_by uuid,
  reviewed_name text,
  reviewed_at timestamptz,
  review_note text,
  CHECK (reviewed_by IS DISTINCT FROM requested_by),
  CHECK ((status = 'PENDING') = (reviewed_at IS NULL)),
  CHECK ((status IN ('APPROVED','REJECTED')) = (reviewed_by IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS invoice_loss_active ON app_private.invoice_loss_requests(invoice_id)
  WHERE status IN ('PENDING','APPROVED');
CREATE INDEX IF NOT EXISTS invoice_loss_history ON app_private.invoice_loss_requests(organization_id, requested_at DESC);
ALTER TABLE app_private.invoice_loss_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.invoice_loss_requests FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_autofill_org ON app_private.invoice_loss_requests;
CREATE TRIGGER trg_autofill_org BEFORE INSERT ON app_private.invoice_loss_requests
  FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict();

-- Giao dịch thanh toán/sửa/huỷ có thể đi trước chủ duyệt. Chuyển quá hạn không đổi số nợ.
-- Khi đã duyệt, chặn cả phục hồi thường lẫn sửa/xoá làm thay đổi dấu vết.
CREATE OR REPLACE FUNCTION app_private.invoice_loss_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  state text;
  source_id uuid;
BEGIN
  -- Hóa đơn tháng đã đóng nợ vẫn chiếm kỳ của hợp đồng, kể cả khi đã thu một phần.
  IF NEW.kind='MONTHLY' AND NEW.status<>'CANCELLED' AND NEW.deleted_at IS NULL
     AND (TG_OP='INSERT' OR OLD.status='CANCELLED' OR OLD.deleted_at IS NOT NULL
       OR (NEW.kind,NEW.contract_id,NEW.billing_month) IS DISTINCT FROM (OLD.kind,OLD.contract_id,OLD.billing_month)) THEN
    PERFORM 1 FROM public.contracts WHERE id=NEW.contract_id AND organization_id=NEW.organization_id FOR KEY SHARE;
    IF EXISTS (SELECT 1 FROM app_private.invoice_loss_requests r
               JOIN public.invoices i ON i.id=r.invoice_id
               WHERE r.organization_id=NEW.organization_id AND r.contract_id=NEW.contract_id
                 AND r.billing_month=NEW.billing_month AND r.status='APPROVED' AND i.kind='MONTHLY') THEN
      RAISE EXCEPTION 'Kỳ này đã được chủ duyệt không thu hồi. Không được lập lại hóa đơn tháng.';
    END IF;
  END IF;
  -- Một hóa đơn đã hủy có thể được phục hồi sau khi chủ đóng nợ gốc.
  -- Khóa hóa đơn nguồn như khi xét duyệt, rồi đọc lại quyết định sau khóa.
  IF NEW.status <> 'CANCELLED' AND NEW.deleted_at IS NULL
     AND jsonb_typeof(NEW.previous_debt_sources)='array' AND NEW.previous_debt_sources<>'[]'::jsonb
     AND (TG_OP='INSERT' OR OLD.status='CANCELLED' OR OLD.deleted_at IS NOT NULL
          OR NEW.previous_debt_sources IS DISTINCT FROM OLD.previous_debt_sources) THEN
    FOR source_id IN
      SELECT i.id FROM public.invoices i
       WHERE i.organization_id=NEW.organization_id AND i.id IN (
         SELECT CASE WHEN s->>'id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN (s->>'id')::uuid END
         FROM jsonb_array_elements(NEW.previous_debt_sources) s WHERE s->>'type'='invoice'
       ) ORDER BY i.id FOR UPDATE
    LOOP
      IF EXISTS (SELECT 1 FROM app_private.invoice_loss_requests r
                 WHERE r.invoice_id=source_id AND r.status='APPROVED') THEN
        RAISE EXCEPTION 'Nợ gốc đã được duyệt không thu hồi. Không được đưa lại vào hóa đơn khác.';
      END IF;
      UPDATE app_private.invoice_loss_requests SET status='STALE',reviewed_at=now(),
        review_note='Khoản nợ đã chuyển sang hóa đơn khác.'
        WHERE invoice_id=source_id AND status='PENDING';
    END LOOP;
  END IF;
  IF TG_OP='INSERT' THEN RETURN NEW; END IF;
  SELECT r.status INTO state FROM app_private.invoice_loss_requests r
    WHERE r.invoice_id=OLD.id AND r.status IN ('PENDING','APPROVED');
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF state='APPROVED' THEN
    IF NEW.status <> 'CANCELLED' OR NEW.deleted_at IS NOT NULL
       OR (to_jsonb(NEW) - 'updated_at' - 'remaining_amount') IS DISTINCT FROM
          (to_jsonb(OLD) - 'updated_at' - 'remaining_amount') THEN
      RAISE EXCEPTION 'Chủ đã duyệt khoản không thu hồi được. Không được phục hồi hoặc thay đổi hóa đơn này.';
    END IF;
  ELSIF NEW.status NOT IN ('APPROVED','OVERDUE','PARTIAL_PAID') OR NEW.deleted_at IS NOT NULL
     OR (NEW.organization_id,NEW.building_id,NEW.room_id,NEW.contract_id,NEW.paid_amount,NEW.total_amount,
         NEW.adjustment_revision,NEW.adjustment_review_status,NEW.previous_debt,NEW.previous_debt_sources)
        IS DISTINCT FROM
        (OLD.organization_id,OLD.building_id,OLD.room_id,OLD.contract_id,OLD.paid_amount,OLD.total_amount,
         OLD.adjustment_revision,OLD.adjustment_review_status,OLD.previous_debt,OLD.previous_debt_sources) THEN
    UPDATE app_private.invoice_loss_requests SET status='STALE', reviewed_at=now(),
      review_note='Hóa đơn đã thay đổi. Kiểm tra lại số còn nợ trước khi đề nghị lại.'
      WHERE invoice_id=OLD.id AND status='PENDING';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION app_private.invoice_loss_guard_v1() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS invoice_loss_guard ON public.invoices;
CREATE TRIGGER invoice_loss_guard AFTER INSERT OR UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION app_private.invoice_loss_guard_v1();

-- Chỉ chủ được xem toàn bộ bằng chứng. Người khác xem đề nghị của mình và
-- nhãn đang chờ/đã đóng theo phạm vi hoá đơn được đọc.
CREATE OR REPLACE FUNCTION public.invoice_loss_report_v1(p_organization_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  actor uuid := auth.uid();
  is_owner boolean;
  result jsonb;
BEGIN
  IF actor IS NULL OR NOT coalesce(p_organization_id = ANY(public.my_org_ids()),false) THEN
    RAISE EXCEPTION 'Không có quyền xem công nợ của công ty này.' USING ERRCODE='42501';
  END IF;
  is_owner := app_private.is_org_owner_v1(p_organization_id,actor);
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',r.id,'invoice_id',r.invoice_id,'number',r.invoice_number,'month',r.billing_month,
    'building_id',r.building_id,'building',r.building_name,'room_id',r.room_id,'room',r.room_name,
    'amount',r.amount,'paid',r.paid,'status',r.status,'requested_at',r.requested_at,
    'requested_by',r.requested_by,'manager',r.requested_name,'reviewed_at',r.reviewed_at,
    'reviewer',r.reviewed_name,'mine',r.requested_by=actor,
    'reason',CASE WHEN is_owner OR r.requested_by=actor THEN r.reason END,
    'evidence',CASE WHEN is_owner OR r.requested_by=actor THEN r.evidence END,
    'note',CASE WHEN is_owner OR r.requested_by=actor THEN r.review_note END
  ) ORDER BY r.requested_at DESC,r.id),'[]'::jsonb) INTO result
  FROM app_private.invoice_loss_requests r
  JOIN public.invoices i ON i.id=r.invoice_id AND i.organization_id=r.organization_id AND i.building_id=r.building_id
  WHERE r.organization_id=p_organization_id AND public.can_access_building(r.building_id)
    AND app_private.can_v3('invoices.view',r.building_id)
    AND (is_owner OR r.requested_by=actor OR r.status IN ('APPROVED','PENDING'));
  RETURN jsonb_build_object('owner',is_owner,'rows',result);
END
$fn$;
REVOKE ALL ON FUNCTION public.invoice_loss_report_v1(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.invoice_loss_report_v1(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.invoice_loss_action_v1(
  p_organization_id uuid, p_invoice_id uuid, p_request_id uuid, p_action text,
  p_amount numeric, p_reason text, p_evidence text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  actor uuid := auth.uid();
  actor_name text;
  is_owner boolean;
  inv public.invoices%ROWTYPE;
  req app_private.invoice_loss_requests%ROWTYPE;
  contract_key uuid;
  due numeric;
  decision text;
BEGIN
  IF actor IS NULL OR NOT coalesce(p_organization_id = ANY(public.my_org_ids()),false) THEN
    RAISE EXCEPTION 'Không có quyền thực hiện.' USING ERRCODE='42501';
  END IF;
  IF p_request_id IS NULL OR p_action IS NULL OR p_action NOT IN ('REQUEST','APPROVE','REJECT')
     OR p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Đề nghị không hợp lệ.' USING ERRCODE='22023';
  END IF;
  is_owner := app_private.is_org_owner_v1(p_organization_id,actor);
  SELECT i.contract_id INTO contract_key FROM public.invoices i
    WHERE i.id=p_invoice_id AND i.organization_id=p_organization_id
      AND public.can_access_building(i.building_id) AND app_private.can_v3('invoices.view',i.building_id);
  IF NOT FOUND OR (p_action<>'REQUEST' AND NOT is_owner) THEN
    RAISE EXCEPTION 'Không có quyền xử lý đề nghị này.' USING ERRCODE='42501';
  END IF;
  -- Cùng thứ tự khoá với luồng thu/huỷ. Luôn kiểm lại phạm vi và số tiền sau khoá.
  PERFORM app_private.invoice_rent_support_lock_v1(p_invoice_id);
  PERFORM 1 FROM public.contracts c WHERE c.id=contract_key AND c.organization_id=p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Hợp đồng không hợp lệ.'; END IF;
  SELECT * INTO inv FROM public.invoices i WHERE i.id=p_invoice_id AND i.contract_id=contract_key
    AND i.organization_id=p_organization_id FOR UPDATE;
  IF NOT FOUND OR NOT coalesce(public.can_access_building(inv.building_id)
      AND app_private.can_v3('invoices.view',inv.building_id),false) THEN
    RAISE EXCEPTION 'Không có quyền trên hóa đơn này.' USING ERRCODE='42501';
  END IF;
  IF p_action='REQUEST' AND (is_owner OR NOT coalesce(
      app_private.can_v3('invoices.record_payment',inv.building_id) OR
      app_private.can_v3('invoices.edit',inv.building_id),false)) THEN
    RAISE EXCEPTION 'Chỉ quản lý có quyền thu tiền hoặc sửa hóa đơn được đề nghị.' USING ERRCODE='42501';
  END IF;
  SELECT full_name INTO actor_name FROM public.profiles WHERE id=actor;
  IF nullif(btrim(actor_name),'') IS NULL THEN RAISE EXCEPTION 'Không xác định được người thực hiện.'; END IF;
  SELECT * INTO req FROM app_private.invoice_loss_requests r WHERE r.id=p_request_id
    AND r.organization_id=p_organization_id AND r.invoice_id=inv.id AND r.building_id=inv.building_id FOR UPDATE;
  IF p_action='REQUEST' THEN
    IF nullif(btrim(p_reason),'') IS NULL OR nullif(btrim(p_evidence),'') IS NULL
       OR length(p_reason)>1000 OR length(p_evidence)>1500 THEN
      RAISE EXCEPTION 'Cần nhập lý do và bằng chứng đã liên hệ khách.';
    END IF;
    IF req.id IS NOT NULL THEN
      IF req.requested_by=actor AND req.amount=p_amount AND req.reason=btrim(p_reason) AND req.evidence=btrim(p_evidence) THEN
        RETURN jsonb_build_object('id',req.id,'status',req.status);
      END IF;
      RAISE EXCEPTION 'Mã đề nghị đã được sử dụng.';
    END IF;
    IF EXISTS (SELECT 1 FROM app_private.invoice_loss_requests WHERE invoice_id=inv.id AND status IN ('PENDING','APPROVED')) THEN
      RAISE EXCEPTION 'Hóa đơn đã có đề nghị đang chờ hoặc đã duyệt.';
    END IF;
  ELSE
    IF req.id IS NULL OR req.requested_by=actor OR NOT coalesce(app_private.is_org_owner_v1(p_organization_id,actor),false) THEN
      RAISE EXCEPTION 'Chỉ chủ công ty được duyệt đề nghị của người khác.' USING ERRCODE='42501';
    END IF;
    decision := CASE WHEN p_action='APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END;
    IF req.amount<>p_amount THEN RAISE EXCEPTION 'Số tiền đề nghị không khớp.'; END IF;
    IF req.status=decision AND req.reviewed_by=actor THEN
      RETURN jsonb_build_object('id',req.id,'status',req.status);
    END IF;
    IF req.status<>'PENDING' THEN RAISE EXCEPTION 'Đề nghị đã xử lý hoặc hết hiệu lực. Vui lòng tải lại.'; END IF;
    IF length(p_reason)>1000 OR (p_action='REJECT' AND nullif(btrim(p_reason),'') IS NULL) THEN
      RAISE EXCEPTION 'Hãy ghi lý do từ chối, tối đa 1.000 ký tự.';
    END IF;
  END IF;

  IF p_action<>'REJECT' THEN
    due := inv.total_amount - inv.paid_amount;
    IF inv.deleted_at IS NOT NULL OR inv.status NOT IN ('APPROVED','OVERDUE','PARTIAL_PAID')
       OR due IS DISTINCT FROM p_amount OR inv.paid_amount<0
       OR (p_action='APPROVE' AND (inv.paid_amount<>req.paid OR inv.adjustment_revision<>req.revision
           OR inv.room_id<>req.room_id OR inv.contract_id<>req.contract_id)) THEN
      RAISE EXCEPTION 'Số nợ hoặc hóa đơn đã thay đổi. Hãy tải lại để kiểm tra.';
    END IF;
    -- Không đóng riêng một mắt xích khi khoản nợ có thể vẫn thu ở một hoá đơn khác.
    IF inv.previous_debt<>0 OR inv.previous_debt_sources<>'[]'::jsonb OR EXISTS (
      SELECT 1 FROM public.invoices c CROSS JOIN LATERAL jsonb_array_elements(c.previous_debt_sources) s
      WHERE c.organization_id=inv.organization_id AND c.previous_debt_sources<>'[]'::jsonb
        AND c.deleted_at IS NULL AND c.status<>'CANCELLED' AND s->>'type'='invoice' AND lower(s->>'id')=inv.id::text
    ) THEN RAISE EXCEPTION 'Hóa đơn có nợ chuyển kỳ. Hãy đối chiếu và tách nợ chuyển kỳ trước.'; END IF;
    IF inv.rent_support_plan_revision IS NOT NULL OR inv.invoice_support_amount<>0 OR
       coalesce(inv.credit_discount_amount,0)<>0 OR inv.adjustment_review_status='PENDING'
       OR EXISTS (SELECT 1 FROM public.customer_credit_applications a WHERE a.invoice_id=inv.id) THEN
      RAISE EXCEPTION 'Cần đối chiếu điều chỉnh, hỗ trợ hoặc tiền dư liên kết trước khi đóng nợ.';
    END IF;
    PERFORM app_private.assert_invoice_credit_cancellable_v1(inv.id);
  END IF;
  IF p_action='REQUEST' THEN
    INSERT INTO app_private.invoice_loss_requests(id,organization_id,building_id,invoice_id,room_id,contract_id,
      building_name,room_name,invoice_number,billing_month,amount,paid,revision,reason,evidence,requested_by,requested_name)
      SELECT p_request_id,inv.organization_id,inv.building_id,inv.id,inv.room_id,inv.contract_id,
        b.name,rm.name,coalesce(inv.invoice_number,inv.id::text),inv.billing_month,due,inv.paid_amount,
        inv.adjustment_revision,btrim(p_reason),btrim(p_evidence),actor,actor_name
      FROM public.buildings b JOIN public.rooms rm ON rm.building_id=b.id
      WHERE b.id=inv.building_id AND rm.id=inv.room_id AND b.organization_id=p_organization_id AND rm.organization_id=p_organization_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Không xác định được phòng và tòa.'; END IF;
    decision := 'PENDING';
  ELSE
    -- Đóng theo trạng thái kết thúc đã được các báo cáo nợ loại trừ.
    -- Đánh dấu riêng trong cùng giao dịch, giữ nguyên tổng gốc, số đã thu và công tơ.
    IF decision='APPROVED' THEN
      UPDATE public.invoices SET status='CANCELLED' WHERE id=inv.id;
    END IF;
    UPDATE app_private.invoice_loss_requests SET status=decision,reviewed_by=actor,reviewed_name=actor_name,
      reviewed_at=now(),review_note=nullif(btrim(p_reason),'') WHERE id=req.id;
  END IF;
  RETURN jsonb_build_object('id',p_request_id,'status',decision);
END
$fn$;
REVOKE ALL ON FUNCTION public.invoice_loss_action_v1(uuid,uuid,uuid,text,numeric,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.invoice_loss_action_v1(uuid,uuid,uuid,text,numeric,text,text) TO authenticated;
