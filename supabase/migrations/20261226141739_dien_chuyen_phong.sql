-- Bước A. Giữ đường cũ cho đến khi phát hành web gửi số điện (B) rồi mới bật C.
-- Không hồi tố. Các khoản tồn còn nguyên khi tắt chặn đường cũ.
CREATE TABLE IF NOT EXISTS app_private.room_transfer_electric_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  contract_id uuid NOT NULL REFERENCES public.contracts(id),
  transfer_date date NOT NULL,
  room_id uuid NOT NULL REFERENCES public.rooms(id),
  room_name text NOT NULL,
  meter_id uuid NOT NULL REFERENCES public.meters(id),
  reading_id uuid NOT NULL UNIQUE REFERENCES public.meter_readings(id) DEFERRABLE INITIALLY DEFERRED,
  previous_reading numeric(10,2) NOT NULL CHECK (previous_reading >= 0),
  current_reading numeric(10,2) NOT NULL CHECK (current_reading >= previous_reading),
  unit_price numeric(15,2) NOT NULL CHECK (unit_price >= 0),
  amount numeric(15,2) GENERATED ALWAYS AS (round((current_reading - previous_reading) * unit_price)) STORED,
  invoice_id uuid REFERENCES public.invoices(id) ON DELETE SET NULL,
  actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  request_id uuid NOT NULL,
  UNIQUE(request_id,meter_id)
);
CREATE INDEX IF NOT EXISTS idx_transfer_electric_contract ON app_private.room_transfer_electric_charges(organization_id,contract_id);
CREATE INDEX IF NOT EXISTS idx_transfer_electric_invoice ON app_private.room_transfer_electric_charges(invoice_id) WHERE invoice_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS app_private.room_transfer_electric_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charge_id uuid NOT NULL REFERENCES app_private.room_transfer_electric_charges(id),
  actor_id uuid NOT NULL,
  reason text NOT NULL,
  previous_value numeric NOT NULL,
  corrected_value numeric NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Chỉ tồn tại trong lúc gọi lõi, sau khi kiểm quyền và kiểm yêu cầu phát lại.
CREATE TABLE IF NOT EXISTS app_private.room_transfer_electric_context (
  transaction_id bigint PRIMARY KEY,
  actor_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  request_id uuid NOT NULL,
  readings jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS app_private.room_transfer_electric_enforcement (
  singleton boolean PRIMARY KEY CHECK (singleton), required boolean NOT NULL
);
-- Chỉ yêu cầu gửi đủ khoản sau khi web mới đã phục vụ. Khi lùi vẫn kiểm từng mã có gửi.
ALTER TABLE app_private.room_transfer_electric_enforcement ADD COLUMN IF NOT EXISTS require_charges boolean NOT NULL DEFAULT false;
INSERT INTO app_private.room_transfer_electric_enforcement(singleton,required) VALUES(true,false) ON CONFLICT DO NOTHING;
REVOKE ALL ON TABLE app_private.room_transfer_electric_enforcement, app_private.room_transfer_electric_charges, app_private.room_transfer_electric_corrections,
  app_private.room_transfer_electric_context FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.invoice_items ADD COLUMN IF NOT EXISTS room_transfer_electric_charge_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoice_item_transfer_electric
  ON public.invoice_items(invoice_id,room_transfer_electric_charge_id) WHERE room_transfer_electric_charge_id IS NOT NULL;

-- Làm mốc chuyển phòng cùng ngày với hoá đơn ghi sớm. Cùng quy tắc xếp với số đầu hoá đơn.
CREATE OR REPLACE FUNCTION app_private.room_transfer_meters_v1(p_org uuid,p_room uuid)
RETURNS TABLE(meter_id uuid,meter_name text,previous_reading numeric,reading_id uuid,eff date,qr boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT m.id,coalesce(nullif(m.name,''),m.code)::text,coalesce(last_value.current_reading,m.initial_reading,0),
    last_value.id,last_value.eff,
    EXISTS(SELECT FROM app_private.meter_capture_profiles p WHERE p.meter_id=m.id AND p.organization_id=p_org AND p.revoked_at IS NULL)
  FROM public.meters m
  LEFT JOIN LATERAL (
    SELECT mr.id,mr.current_reading,LEAST(mr.reading_date,(mr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) eff
    FROM public.meter_readings mr WHERE mr.meter_id=m.id AND mr.organization_id=p_org AND mr.deleted_at IS NULL AND mr.status='APPROVED'
    ORDER BY LEAST(mr.reading_date,(mr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) DESC, mr.created_at DESC, mr.id DESC LIMIT 1
  ) last_value ON true
  WHERE m.organization_id=p_org AND m.room_id=p_room AND m.status='ACTIVE' AND m.deleted_at IS NULL AND m.meter_type::text='ELECTRICITY'
  ORDER BY m.id
$function$;

-- Cùng thứ tự ưu tiên của resolveInvoicePricing. Dùng hợp đồng đầy đủ tại máy chủ
-- để cả danh sách rút gọn và trang chi tiết tính trên cùng giá trước chuyển.
CREATE OR REPLACE FUNCTION app_private.room_transfer_electric_price_v1(p_org uuid,p_contract uuid,p_room uuid)
RETURNS numeric LANGUAGE sql STABLE SET search_path=pg_catalog AS $price$
  WITH rates AS (
    SELECT 1 AS priority,cs.created_at,cs.id,cs.unit_price,cs.service_id
    FROM public.contract_services cs
    WHERE cs.organization_id=p_org AND cs.contract_id=p_contract
    UNION ALL
    SELECT 2,bs.created_at,bs.id,bs.unit_price_override,bs.service_id
    FROM public.building_services bs JOIN public.rooms r ON r.building_id=bs.building_id AND r.organization_id=p_org
    WHERE r.id=p_room AND bs.organization_id=p_org AND bs.is_active
  )
  SELECT coalesce((
    SELECT coalesce(p.unit_price,s.unit_price) FROM rates p
    JOIN public.services s ON s.id=p.service_id AND s.organization_id=p_org AND s.deleted_at IS NULL
    WHERE s.fee_type::text='TIEN_DIEN' OR (s.fee_type IS NULL AND
      (s.name ILIKE '%điện%' OR s.pricing_type::text='DON_GIA_CO_DINH_DONG_HO'))
    ORDER BY p.priority, CASE WHEN p.priority=1 THEN p.created_at END,
      p.created_at DESC,p.id LIMIT 1
  ),3500)
$price$;
REVOKE ALL ON FUNCTION app_private.room_transfer_electric_price_v1(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.room_transfer_meters_v1(p_contract_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE org uuid; b uuid; room uuid; result jsonb;
BEGIN
  SELECT c.organization_id,r.building_id,c.room_id INTO org,b,room FROM public.contracts c
    JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=c.organization_id
    WHERE c.id=p_contract_id AND c.deleted_at IS NULL;
  IF auth.uid() IS NULL OR NOT coalesce(org=ANY(public.my_org_ids()),false)
    OR NOT coalesce(public.can_access_building(b),false) OR NOT coalesce(public.can_do_on_building('contracts','edit',b),false) THEN
    RAISE EXCEPTION 'Không có quyền thao tác hợp đồng tại tòa nhà này' USING ERRCODE='42501', HINT='job_rule:transfer_permission';
  END IF;
  PERFORM app_private.require_building_perm_v1(b,'chuyển phòng','contracts.transfer');
  SELECT coalesce(jsonb_agg(to_jsonb(m)||jsonb_build_object('unit_price',app_private.room_transfer_electric_price_v1(org,p_contract_id,room)) ORDER BY m.meter_id),'[]'::jsonb) INTO result FROM app_private.room_transfer_meters_v1(org,room) m;
  RETURN result;
END $function$;

-- Giữ số đầu đã duyệt nếu trigger cũ tự điền theo một chỉ số chưa duyệt.
-- Chặn sửa tay, xoá mềm và tự gắn tiền tố CPH để né kiểm trùng.
CREATE OR REPLACE FUNCTION app_private.protect_room_transfer_reading_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE c app_private.room_transfer_electric_charges%ROWTYPE;
BEGIN
  SELECT * INTO c FROM app_private.room_transfer_electric_charges WHERE reading_id=CASE WHEN TG_OP='INSERT' THEN NEW.id ELSE OLD.id END;
  IF NOT FOUND THEN
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    IF coalesce(NEW.reading_code,'') LIKE 'CPH%' THEN RAISE EXCEPTION 'Mã dành riêng cho chuyển phòng' USING ERRCODE='PT409', HINT='job_rule:transfer_reading_prefix'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Không thể xoá số chốt chuyển phòng' USING ERRCODE='PT409', HINT='job_rule:transfer_reading_delete'; END IF;
  IF TG_OP='INSERT' THEN NEW.previous_reading:=c.previous_reading; END IF;
  IF ROW(NEW.id,NEW.organization_id,NEW.contract_id,NEW.meter_id,NEW.room_id,NEW.previous_reading,NEW.current_reading,
         NEW.reading_date,NEW.status::text,NEW.reading_code,NEW.deleted_at IS NULL)
    IS DISTINCT FROM ROW(c.reading_id,c.organization_id,c.contract_id,c.meter_id,c.room_id,c.previous_reading,c.current_reading,
         c.transfer_date,'APPROVED'::text,'CPH'||replace(c.reading_id::text,'-',''),true) THEN
    RAISE EXCEPTION 'Sửa số điện phòng cũ tại hợp đồng đã chuyển' USING ERRCODE='PT409', HINT='job_rule:transfer_reading_edit';
  END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS zz_protect_room_transfer_reading ON public.meter_readings;
CREATE TRIGGER zz_protect_room_transfer_reading BEFORE INSERT OR UPDATE OR DELETE ON public.meter_readings
  FOR EACH ROW EXECUTE FUNCTION app_private.protect_room_transfer_reading_v1();

CREATE OR REPLACE FUNCTION app_private.capture_room_transfer_electric_v1(p_org uuid,p_contract uuid,p_room uuid,p_day date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $function$
DECLARE ctx app_private.room_transfer_electric_context%ROWTYPE; m record; j jsonb; nr int:=0; rid uuid; price numeric; last_number numeric;
BEGIN
  DELETE FROM app_private.room_transfer_electric_context WHERE transaction_id=txid_current()
    AND actor_id=auth.uid() AND contract_id=p_contract RETURNING * INTO ctx;
  IF NOT FOUND THEN
    -- A: các bản web chưa gửi chỉ số vẫn hoạt động. C bật điều kiện phía dưới.
    IF (SELECT required FROM app_private.room_transfer_electric_enforcement WHERE singleton)
      AND EXISTS(SELECT FROM app_private.room_transfer_meters_v1(p_org,p_room)) THEN
      RAISE EXCEPTION 'Chuyển phòng trên web để nhập số điện phòng cũ' USING ERRCODE='22023', HINT='job_rule:transfer_requires_web';
    END IF;
    RETURN;
  END IF;
  IF jsonb_typeof(ctx.readings) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Cần nhập số điện phòng cũ' USING ERRCODE='22023', HINT='job_rule:transfer_readings';
  END IF;
  PERFORM id FROM public.meters WHERE room_id=p_room AND organization_id=p_org AND deleted_at IS NULL ORDER BY id FOR UPDATE;
  FOR m IN SELECT * FROM app_private.room_transfer_meters_v1(p_org,p_room) LOOP
    nr:=nr+1;
    IF m.qr THEN RAISE EXCEPTION 'Đồng hồ dùng QR, cần chốt bằng ảnh ở Ghi chỉ số' USING ERRCODE='PT409', HINT='job_rule:transfer_qr'; END IF;
    SELECT value INTO j FROM jsonb_array_elements(ctx.readings) WHERE value->>'meter_id'=m.meter_id::text;
    IF NOT FOUND OR jsonb_typeof(j->'current_reading') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'Nhập số cuối ngày chuyển của đồng hồ %',m.meter_name USING ERRCODE='22023', HINT='job_rule:transfer_reading_end';
    END IF;
    IF m.eff>p_day THEN
      RAISE EXCEPTION 'Đồng hồ đã ghi số % ngày %. Chọn ngày chuyển từ %.',
        translate(rtrim(to_char(m.previous_reading,'FM999,999,990.99'),'.'),',.','.,'),to_char(m.eff,'DD/MM'),to_char(m.eff,'DD/MM')
        USING ERRCODE='PT409', HINT='job_rule:transfer_later_reading';
    END IF;
    IF m.previous_reading IS DISTINCT FROM (j->>'previous_reading')::numeric
      OR m.reading_id IS DISTINCT FROM (j->>'reading_id')::uuid THEN
      RAISE EXCEPTION 'Số đầu đã thay đổi. Tải lại để kiểm tra.' USING ERRCODE='PT409', HINT='job_rule:transfer_reading_start';
    END IF;
    IF jsonb_typeof(j->'unit_price') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'Thiếu đơn giá điện phòng cũ' USING ERRCODE='22023', HINT='job_rule:transfer_price_missing';
    END IF;
    price:=(j->>'unit_price')::numeric; last_number:=(j->>'current_reading')::numeric;
    IF price<0 OR price<>round(price,2) OR price>9999999999999.99 THEN
      RAISE EXCEPTION 'Đơn giá điện phòng cũ không hợp lệ' USING ERRCODE='22023', HINT='job_rule:transfer_price_invalid';
    END IF;
    IF price IS DISTINCT FROM app_private.room_transfer_electric_price_v1(p_org,p_contract,p_room) THEN
      RAISE EXCEPTION 'Đơn giá điện phòng cũ đã đổi. Mở lại hộp chuyển phòng để kiểm tra.'
        USING ERRCODE='PT409', HINT='job_rule:transfer_electric_price';
    END IF;
    IF last_number<m.previous_reading OR last_number<>round(last_number,2) OR last_number>99999999.99 THEN
      RAISE EXCEPTION 'Số cuối phải từ số đầu trở lên và có tối đa hai số lẻ' USING ERRCODE='22023', HINT='job_rule:transfer_reading_bounds';
    END IF;
    rid:=gen_random_uuid();
    INSERT INTO app_private.room_transfer_electric_charges(organization_id,contract_id,transfer_date,room_id,room_name,
      meter_id,reading_id,previous_reading,current_reading,unit_price,actor_id,request_id)
      SELECT p_org,p_contract,p_day,p_room,r.name,m.meter_id,rid,m.previous_reading,last_number,price,auth.uid(),ctx.request_id
      FROM public.rooms r WHERE r.id=p_room AND r.organization_id=p_org;
    INSERT INTO public.meter_readings(id,organization_id,user_id,contract_id,meter_id,reading_code,reading_date,previous_reading,
      current_reading,status,approved_by,approved_at,created_at)
      VALUES(rid,p_org,auth.uid(),p_contract,m.meter_id,'CPH'||replace(rid::text,'-',''),p_day,m.previous_reading,
        last_number,'APPROVED',auth.uid(),now(),clock_timestamp());
  END LOOP;
  IF nr<>jsonb_array_length(ctx.readings) THEN RAISE EXCEPTION 'Danh sách đồng hồ đã đổi. Tải lại để kiểm tra.' USING ERRCODE='PT409', HINT='job_rule:transfer_meter_list'; END IF;
END $function$;


-- Từng tờ có thể chỉ ghi tờ ngay trước. UNION dừng cả khi nguồn nợ lặp hoặc tạo vòng.
CREATE OR REPLACE FUNCTION app_private.room_transfer_electric_carriers_v1(p_invoice public.invoices)
RETURNS SETOF public.invoices LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $function$
  WITH RECURSIVE g(id) AS (
    SELECT p_invoice.id
    UNION
    SELECT y.id FROM g JOIN public.invoices y ON y.organization_id=p_invoice.organization_id
      AND y.contract_id=p_invoice.contract_id
      AND y.previous_debt_sources @> jsonb_build_array(jsonb_build_object('type','invoice','id',g.id)))
  SELECT y.* FROM g JOIN public.invoices y ON y.id=g.id WHERE g.id<>p_invoice.id AND y.deleted_at IS NULL
$function$;
REVOKE ALL ON FUNCTION app_private.room_transfer_electric_carriers_v1(public.invoices)
  FROM PUBLIC,anon,authenticated,service_role;

-- Tiền dư đã trừ và tiền thu qua tờ gánh nợ không cộng vào paid_amount của tờ gốc.
CREATE OR REPLACE FUNCTION app_private.room_transfer_electric_paid_v1(p_invoice public.invoices)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $function$
  WITH carriers AS (
    SELECT y.id,y.paid_amount FROM app_private.room_transfer_electric_carriers_v1(p_invoice) y)
  SELECT coalesce(p_invoice.paid_amount,0)>0
    OR EXISTS (SELECT FROM carriers y WHERE y.paid_amount>0)
    OR EXISTS (SELECT FROM public.customer_credit_applications a
      WHERE a.organization_id=p_invoice.organization_id AND a.reversed_at IS NULL AND a.amount>0
        AND (a.invoice_id=p_invoice.id OR a.invoice_id IN (SELECT y.id FROM carriers y)))
$function$;
REVOKE ALL ON FUNCTION app_private.room_transfer_electric_paid_v1(public.invoices) FROM PUBLIC,anon,authenticated,service_role;

-- Khi huỷ tờ gốc, tờ gánh nợ còn hiệu lực vẫn giữ khoản điện dù chưa thu tiền.
-- Riêng gợi ý bỏ cọc chỉ loại khoản đã trả vì tờ gánh nợ chưa thu cũng sẽ bị huỷ.
CREATE OR REPLACE FUNCTION app_private.room_transfer_electric_done_v1(p_invoice public.invoices)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $function$
  SELECT (p_invoice.deleted_at IS NULL AND (p_invoice.status<>'CANCELLED'
    OR app_private.room_transfer_electric_paid_v1(p_invoice)
    OR EXISTS (SELECT FROM app_private.invoice_loss_requests l
      WHERE l.organization_id=p_invoice.organization_id AND l.invoice_id=p_invoice.id AND l.status='APPROVED')))
    OR EXISTS (SELECT FROM app_private.room_transfer_electric_carriers_v1(p_invoice) y
      WHERE y.status IN ('APPROVED','OVERDUE','PARTIAL_PAID','PAID'))
$function$;
REVOKE ALL ON FUNCTION app_private.room_transfer_electric_done_v1(public.invoices) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.room_transfer_electric_charges_v1(p_building_id uuid,p_contract_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE org uuid; result jsonb;
BEGIN
  SELECT organization_id INTO org FROM public.buildings WHERE id=p_building_id AND deleted_at IS NULL;
  IF auth.uid() IS NULL OR NOT coalesce(org=ANY(public.my_org_ids()),false)
    OR NOT coalesce(public.can_access_building(p_building_id),false)
    OR NOT (coalesce(public.can_do_on_building('invoices','create',p_building_id),false)
      OR coalesce(public.can_do_on_building('invoices','view',p_building_id),false)
      OR (p_contract_id IS NOT NULL AND (coalesce(public.can_do_on_building('contracts','edit',p_building_id),false)
         OR coalesce(public.can_do_on_building('contracts','view',p_building_id),false)
         OR coalesce(public.can_do_on_building('contracts','terminate',p_building_id),false)))) THEN
    RAISE EXCEPTION 'Không có quyền xem điện phòng cũ tại tòa nhà này' USING ERRCODE='42501', HINT='job_rule:transfer_view_permission';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id',e.id,'contract_id',e.contract_id,'transfer_date',e.transfer_date,'room_name',e.room_name,
      'previous_reading',e.previous_reading,'current_reading',e.current_reading,'unit_price',e.unit_price,
      'amount',e.amount,'invoiced',i.id IS NOT NULL,
      'cancelled_on_forfeit',coalesce(i.status IN ('APPROVED','OVERDUE','PARTIAL_PAID','CANCELLED')
        AND NOT app_private.room_transfer_electric_paid_v1(i)
        AND NOT EXISTS (SELECT FROM app_private.invoice_loss_requests l
          WHERE l.organization_id=org AND l.invoice_id=i.id AND l.status='APPROVED'),false)) ORDER BY e.transfer_date,e.created_at,e.id),'[]'::jsonb)
    INTO result FROM app_private.room_transfer_electric_charges e
    JOIN public.contracts c ON c.id=e.contract_id AND c.organization_id=org AND c.deleted_at IS NULL
    JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=org AND r.building_id=p_building_id
    LEFT JOIN public.invoices i ON i.id=e.invoice_id AND app_private.room_transfer_electric_done_v1(i)
    WHERE e.organization_id=org AND (e.contract_id=p_contract_id OR (p_contract_id IS NULL AND i.id IS NULL AND e.amount>0));
  RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.correct_room_transfer_electric_v1(p_charge_id uuid,p_expected numeric,p_current numeric,p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $function$
DECLARE org uuid; b uuid; prior uuid; cid uuid; c app_private.room_transfer_electric_charges%ROWTYPE; ok boolean;
BEGIN
  SELECT e.organization_id,e.contract_id INTO org,cid FROM app_private.room_transfer_electric_charges e WHERE e.id=p_charge_id;
  IF auth.uid() IS NULL OR NOT coalesce(org=ANY(public.my_org_ids()),false) THEN
    RAISE EXCEPTION 'Không có quyền sửa số chốt' USING ERRCODE='42501', HINT='job_rule:transfer_correction_permission';
  END IF;
  PERFORM app_private.lock_org_for_decision_v1(org);
  SELECT r.building_id INTO b FROM public.contracts k JOIN public.rooms r ON r.id=k.room_id AND r.organization_id=org
   WHERE k.organization_id=org AND k.id=cid AND k.deleted_at IS NULL FOR UPDATE OF k;
  SELECT * INTO STRICT c FROM app_private.room_transfer_electric_charges WHERE id=p_charge_id FOR UPDATE;
  SELECT building_id INTO prior FROM public.rooms WHERE id=c.room_id AND organization_id=org;
  FOR prior IN SELECT DISTINCT unnest(ARRAY[prior,b]) LOOP
    SELECT allowed INTO ok FROM app_private.authorize_tenant_action_v3(auth.uid(),org,'contracts.edit',prior,NULL);
    IF prior IS NULL OR NOT coalesce(public.can_access_building(prior),false)
      OR NOT coalesce(public.can_do_on_building('contracts','edit',prior),false) OR NOT coalesce(ok,false) THEN
      RAISE EXCEPTION 'Không có quyền sửa số chốt tại tòa nhà này' USING ERRCODE='42501', HINT='job_rule:transfer_correction_building';
    END IF;
    PERFORM app_private.require_building_perm_v1(prior,'sửa số chuyển phòng','contracts.transfer');
  END LOOP;
  IF EXISTS(SELECT FROM public.invoices i WHERE i.id=c.invoice_id AND app_private.room_transfer_electric_done_v1(i) FOR UPDATE) THEN
    RAISE EXCEPTION 'Điện phòng cũ đã lên hóa đơn. Phải hủy hóa đơn đó trước khi sửa số.' USING ERRCODE='PT409', HINT='job_rule:transfer_billed';
  END IF;
  IF nullif(btrim(p_reason),'') IS NULL OR length(p_reason)>1000 OR p_current IS NULL OR p_current<c.previous_reading
    OR p_current<>round(p_current,2) OR p_current>99999999.99 OR p_current=c.current_reading THEN
    RAISE EXCEPTION 'Nhập số cuối mới hợp lệ và lý do sửa số điện' USING ERRCODE='22023', HINT='job_rule:transfer_correction_reason';
  END IF;
  PERFORM id FROM public.meters WHERE organization_id=org AND id=c.meter_id FOR UPDATE;
  IF EXISTS(SELECT FROM app_private.meter_capture_profiles WHERE organization_id=org AND meter_id=c.meter_id AND revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Đồng hồ dùng QR, cần chốt bằng ảnh ở Ghi chỉ số' USING ERRCODE='PT409', HINT='job_rule:transfer_qr';
  END IF;
  IF c.current_reading IS DISTINCT FROM p_expected OR NOT EXISTS(
    SELECT FROM app_private.room_transfer_meters_v1(org,c.room_id) WHERE meter_id=c.meter_id AND reading_id=c.reading_id) THEN
    RAISE EXCEPTION 'Số đã đổi hoặc có chỉ số mới hơn. Kiểm tra lại tại Ghi chỉ số.' USING ERRCODE='PT409', HINT='job_rule:transfer_correction_stale';
  END IF;
  INSERT INTO app_private.room_transfer_electric_corrections(charge_id,actor_id,reason,previous_value,corrected_value)
    VALUES(c.id,auth.uid(),btrim(p_reason),c.current_reading,p_current);
  UPDATE app_private.room_transfer_electric_charges SET current_reading=p_current,invoice_id=NULL WHERE id=c.id;
  UPDATE public.meter_readings SET current_reading=p_current,approved_by=auth.uid(),approved_at=now()
    WHERE id=c.reading_id AND contract_id=c.contract_id AND meter_id=c.meter_id AND current_reading=c.current_reading AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Chỉ số đã thay đổi' USING ERRCODE='PT409', HINT='job_rule:transfer_correction_race'; END IF;
END $function$;

-- Khoá khoản chờ và xác nhận chính dòng đã ghi, kể cả khi web gửi danh sách rỗng.
CREATE OR REPLACE FUNCTION app_private.claim_room_transfer_electric_v1(p_contract uuid,p_invoice uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE c app_private.room_transfer_electric_charges%ROWTYPE; org uuid; n int:=0;
BEGIN
  SELECT organization_id INTO org FROM public.contracts WHERE id=p_contract FOR UPDATE;
  IF p_invoice IS NOT NULL AND NOT EXISTS(SELECT FROM public.invoices i WHERE i.id=p_invoice
    AND i.contract_id=p_contract AND i.organization_id=org AND i.deleted_at IS NULL AND i.status<>'CANCELLED') THEN
    RAISE EXCEPTION 'Hóa đơn khác hợp đồng' USING ERRCODE='PT409', HINT='job_rule:transfer_invoice_contract';
  END IF;
  FOR c IN SELECT e.* FROM app_private.room_transfer_electric_charges e WHERE e.organization_id=org AND e.contract_id=p_contract
      AND e.amount>0 ORDER BY e.id FOR UPDATE LOOP
    IF EXISTS(SELECT FROM public.invoices i WHERE i.id=c.invoice_id AND app_private.room_transfer_electric_done_v1(i)) THEN
      CONTINUE;
    END IF;
    IF NOT (SELECT require_charges FROM app_private.room_transfer_electric_enforcement WHERE singleton)
       AND NOT EXISTS (SELECT FROM public.invoice_items it WHERE it.invoice_id=p_invoice AND it.room_transfer_electric_charge_id=c.id) THEN
      CONTINUE;
    END IF;
    IF p_invoice IS NULL OR NOT EXISTS(SELECT FROM public.invoice_items it WHERE it.invoice_id=p_invoice
      AND it.room_transfer_electric_charge_id=c.id AND it.type='OTHER' AND it.amount=c.amount
      AND it.accounting_class='REVENUE' AND it.unit_price=c.amount AND it.quantity=1 AND it.coefficient=1 AND it.service_id IS NULL
      AND it.previous_reading IS NULL AND it.current_reading IS NULL) THEN
      RAISE EXCEPTION 'Thiếu hoặc sai tiền điện phòng cũ. Tải lại để kiểm tra.' USING ERRCODE='PT409', HINT='job_rule:transfer_invoice_amount';
    END IF;
    UPDATE app_private.room_transfer_electric_charges SET invoice_id=p_invoice WHERE id=c.id;
    n:=n+1;
  END LOOP;
  IF n<>(SELECT count(*) FROM public.invoice_items WHERE invoice_id=p_invoice AND room_transfer_electric_charge_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Điện phòng cũ đã được tính hoặc khác hợp đồng. Tải lại để kiểm tra.' USING ERRCODE='PT409', HINT='job_rule:transfer_invoice_reused';
  END IF;
END $function$;

-- Không phục hồi hoá đơn cũ sau khi sửa số hoặc chuyển khoản sang tờ khác.
CREATE OR REPLACE FUNCTION app_private.guard_room_transfer_electric_restore_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF OLD.status='CANCELLED' AND NEW.status<>'CANCELLED' AND NEW.deleted_at IS NULL
     AND to_regclass('app_private.forfeit_reversal_gate') IS NOT NULL THEN
    -- S7 đã huỷ tờ thu thêm. Trả khoản về tờ có dòng điện, kể cả khi
    -- chỉ khôi phục tờ gánh nợ. Khoản mới ở bước bỏ cọc tự trở về chờ.
    UPDATE app_private.room_transfer_electric_charges c SET invoice_id=root.id
    FROM app_private.forfeit_reversal_gate g
    JOIN app_private.contract_forfeit_snapshots s ON s.id=g.snapshot_id AND s.contract_id=g.contract_id
    JOIN public.invoices released ON released.id=(s.writer_result#>>'{termination,extra_invoice_id}')::uuid
    JOIN public.invoices root ON root.contract_id=g.contract_id AND root.organization_id=s.organization_id AND root.id<>released.id
      AND (root.id=NEW.id OR ((root.status='CANCELLED' OR root.deleted_at IS NOT NULL) AND EXISTS (
        SELECT FROM app_private.room_transfer_electric_carriers_v1(root) y WHERE y.id=NEW.id)))
    JOIN public.invoice_items it ON it.invoice_id=root.id
    WHERE g.txid=txid_current() AND g.actor=auth.uid() AND g.contract_id=NEW.contract_id
      AND s.organization_id=NEW.organization_id AND s.before_state->'invoices' ? NEW.id::text
      AND released.status='CANCELLED' AND NOT app_private.room_transfer_electric_done_v1(released)
      AND released.contract_id=g.contract_id AND released.organization_id=s.organization_id
      AND c.invoice_id=released.id AND c.id=it.room_transfer_electric_charge_id AND c.amount=it.amount
      AND c.organization_id=s.organization_id AND c.contract_id=g.contract_id;
  END IF;
  IF (OLD.status='CANCELLED' OR OLD.deleted_at IS NOT NULL) AND NEW.status<>'CANCELLED' AND NEW.deleted_at IS NULL
    AND EXISTS(SELECT 1 FROM public.invoices root JOIN public.invoice_items it ON it.invoice_id=root.id
      JOIN app_private.room_transfer_electric_charges c ON c.id=it.room_transfer_electric_charge_id
      WHERE (root.id=NEW.id OR ((root.status='CANCELLED' OR root.deleted_at IS NOT NULL) AND root.contract_id=NEW.contract_id AND root.organization_id=NEW.organization_id
          AND EXISTS (SELECT FROM app_private.room_transfer_electric_carriers_v1(root) y WHERE y.id=NEW.id)))
        AND (c.invoice_id IS DISTINCT FROM root.id OR c.amount IS DISTINCT FROM it.amount)) THEN
    RAISE EXCEPTION 'Điện phòng cũ đã thay đổi. Không thể khôi phục hóa đơn này.' USING ERRCODE='PT409', HINT='job_rule:transfer_restore';
  END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS guard_transfer_electric_restore ON public.invoices;
CREATE TRIGGER guard_transfer_electric_restore BEFORE UPDATE OF status,deleted_at ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_room_transfer_electric_restore_v1();

-- Hai đường sửa chứng từ đều xoá rồi chèn lại. So với khoản đã gắn sau
-- khi đã ghi đủ các dòng, kể cả khi người gọi yêu cầu kiểm ràng buộc ngay.
CREATE OR REPLACE FUNCTION app_private.guard_room_transfer_electric_item_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF TG_OP='UPDATE' AND OLD.room_transfer_electric_charge_id IS DISTINCT FROM NEW.room_transfer_electric_charge_id THEN
    RAISE EXCEPTION 'Không thể đổi mã khoản điện phòng cũ' USING ERRCODE='PT409', HINT='job_rule:transfer_item_key';
  END IF;
  IF OLD.room_transfer_electric_charge_id IS NOT NULL AND EXISTS(
    SELECT FROM public.invoices i WHERE i.id=OLD.invoice_id AND app_private.room_transfer_electric_done_v1(i))
    AND NOT EXISTS (
      SELECT FROM public.invoice_items it JOIN app_private.room_transfer_electric_charges c
        ON c.id=it.room_transfer_electric_charge_id AND c.invoice_id=it.invoice_id
      JOIN public.invoices i ON i.id=c.invoice_id AND i.contract_id=c.contract_id AND i.organization_id=c.organization_id
      WHERE it.invoice_id=OLD.invoice_id AND c.id=OLD.room_transfer_electric_charge_id
        AND it.type='OTHER' AND it.accounting_class='REVENUE' AND it.unit_price=c.amount AND it.amount=c.amount
        AND it.quantity=1 AND it.coefficient=1 AND it.previous_reading IS NULL AND it.current_reading IS NULL AND it.service_id IS NULL
    ) THEN
    RAISE EXCEPTION 'Hủy hóa đơn trước khi thay đổi điện phòng cũ' USING ERRCODE='PT409', HINT='job_rule:transfer_item_changed';
  END IF;
  RETURN NULL;
END $function$;
DROP TRIGGER IF EXISTS guard_transfer_electric_item ON public.invoice_items;
CREATE CONSTRAINT TRIGGER guard_transfer_electric_item AFTER DELETE OR UPDATE OF amount,type,unit_price,quantity,coefficient,
  previous_reading,current_reading,service_id,invoice_id,room_transfer_electric_charge_id,accounting_class ON public.invoice_items
  DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION app_private.guard_room_transfer_electric_item_v1();

CREATE OR REPLACE FUNCTION public.transfer_room_with_notice_v3(p_organization_id uuid, p_contract_id uuid, p_expected_updated_at timestamp with time zone, p_new_room_id uuid, p_transfer_date date, p_request_id uuid, p_electric jsonb, p_new_rent_price numeric DEFAULT NULL::numeric, p_notes text DEFAULT NULL::text, p_notice_reason text DEFAULT NULL::text, p_new_deposit numeric DEFAULT NULL::numeric, p_quote_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  IF p_quote_key IS NULL OR p_quote_key !~ '^[0-9a-f]{32}$' THEN RAISE EXCEPTION 'Cần kiểm tra số tiền trước khi chuyển phòng' USING ERRCODE='22023', HINT='job_rule:transfer_quote'; END IF;
  RETURN app_private.apply_contract_notice_transition_v1(p_organization_id,p_contract_id,p_expected_updated_at,'TRANSFER_ROOM','CANCEL',
    p_request_id,p_notice_reason,jsonb_build_object('new_room_id',p_new_room_id,'new_rent_price',p_new_rent_price,
    'transfer_date',p_transfer_date,'notes',p_notes,'new_deposit',p_new_deposit,'quote_key',p_quote_key,'electric',p_electric));
END $function$;

REVOKE ALL ON FUNCTION app_private.room_transfer_meters_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.room_transfer_meters_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.room_transfer_meters_v1(uuid) TO authenticated;
REVOKE ALL ON FUNCTION app_private.protect_room_transfer_reading_v1() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.capture_room_transfer_electric_v1(uuid,uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.room_transfer_electric_charges_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.room_transfer_electric_charges_v1(uuid,uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.correct_room_transfer_electric_v1(uuid,numeric,numeric,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.correct_room_transfer_electric_v1(uuid,numeric,numeric,text) TO authenticated;
REVOKE ALL ON FUNCTION app_private.claim_room_transfer_electric_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.guard_room_transfer_electric_restore_v1() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.guard_room_transfer_electric_item_v1() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.transfer_room_with_notice_v3(uuid,uuid,timestamptz,uuid,date,uuid,jsonb,numeric,text,text,numeric,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.transfer_room_with_notice_v3(uuid,uuid,timestamptz,uuid,date,uuid,jsonb,numeric,text,text,numeric,text) TO authenticated;

DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.apply_contract_notice_transition_v1(uuid,uuid,timestamp with time zone,text,text,uuid,text,jsonb)', '8e9bf610099cb0c47b325da8655be8d1', 'e275b1f8e0fa737bd6efbf6fcc889aa8', ARRAY[
ARRAY[$v0a$    v_result:=app_private.transfer_room_finance_v1$v0a$, $v0b$    IF p_core_args ? 'electric' THEN
      INSERT INTO app_private.room_transfer_electric_context(transaction_id,actor_id,contract_id,request_id,readings)
        VALUES(txid_current(),auth.uid(),c.id,p_request,p_core_args->'electric');
    END IF;
    v_result:=app_private.transfer_room_finance_v1$v0b$]
    ]),
    ('app_private.transfer_room_finance_v1(uuid,uuid,numeric,date,text,numeric,text)', '2e9aa89e061d8087b7281df629aea277', 'b5bd0c287f594b3822e0e54646a0cade', ARRAY[
ARRAY[$v0a$  ctx:=app_private.begin_commission_reason_v1$v0a$, $v0b$  PERFORM app_private.capture_room_transfer_electric_v1(org,p_contract,prior_room,p_day);
  ctx:=app_private.begin_commission_reason_v1$v0b$]
    ]),
    ('public.meter_readings_plan_v1(uuid,date,jsonb,boolean)', '8ebc2df2fc882b06024114d0a242392b', '98fc398024d55d99b5bd5fb056815f96', ARRAY[
ARRAY[$v0a$        AND mr.settlement_month=v_month AND COALESCE(mr.reading_code,'') NOT LIKE 'TLY%' AND mr.boundary_id IS NULL AND NOT (mr.reading_date>p_reading_date AND (mr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date<p_reading_date);$v0a$, $v0b$        AND mr.settlement_month=v_month AND COALESCE(mr.reading_code,'') NOT LIKE 'TLY%' AND COALESCE(mr.reading_code,'') NOT LIKE 'CPH%' AND mr.boundary_id IS NULL AND NOT (mr.reading_date>p_reading_date AND (mr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date<p_reading_date);$v0b$],
ARRAY[$v1a$            AND COALESCE(mr.reading_code,'') NOT LIKE 'TLY%' AND mr.boundary_id IS NULL AND NOT (mr.reading_date>p_reading_date AND (mr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date<p_reading_date)$v1a$, $v1b$            AND COALESCE(mr.reading_code,'') NOT LIKE 'TLY%' AND COALESCE(mr.reading_code,'') NOT LIKE 'CPH%' AND mr.boundary_id IS NULL AND NOT (mr.reading_date>p_reading_date AND (mr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date<p_reading_date)$v1b$],
ARRAY[$v2a$        AND mr.status='APPROVED' AND COALESCE(mr.reading_code,'') NOT LIKE 'TLY%' AND (v_ex IS NULL OR mr.id<>v_ex)$v2a$, $v2b$        AND mr.status='APPROVED' AND COALESCE(mr.reading_code,'') NOT LIKE 'TLY%' AND COALESCE(mr.reading_code,'') NOT LIKE 'CPH%' AND (v_ex IS NULL OR mr.id<>v_ex)$v2b$],
ARRAY[$v3a$              AND mr.deleted_at IS NULL AND mr.settlement_month=v_month AND COALESCE(mr.reading_code,'') NOT LIKE 'TLY%' AND mr.boundary_id IS NULL$v3a$, $v3b$              AND mr.deleted_at IS NULL AND mr.settlement_month=v_month AND COALESCE(mr.reading_code,'') NOT LIKE 'TLY%' AND COALESCE(mr.reading_code,'') NOT LIKE 'CPH%' AND mr.boundary_id IS NULL$v3b$]
    ]),
    ('app_private.create_invoice_rent_support_core_v1(uuid,uuid,uuid,text,date,date,text,numeric,numeric,numeric,numeric,jsonb,text,numeric,text,boolean,jsonb,uuid,text,numeric,text,jsonb,boolean)', '61f75b0d8306583f8e35d66ac7a491be', '1b4e169748d60484cbe4d0f8b0b12eb0', ARRAY[
ARRAY[$v0a$items whitelist 12 field client$v0a$, $v0b$items whitelist 12 field client + mã khoản điện phòng cũ$v0b$],
ARRAY[$v1a$from_date, to_date, sort_order, accounting_class)$v1a$, $v1b$from_date, to_date, sort_order, accounting_class, room_transfer_electric_charge_id)$v1b$],
ARRAY[$v2a$coalesce(it->>'accounting_class','REVENUE')$v2a$, $v2b$coalesce(it->>'accounting_class','REVENUE'), nullif(it->>'room_transfer_electric_charge_id','')::uuid$v2b$],
ARRAY[$v3a$  PERFORM app_private.invoice_rent_support_items_close_v1$v3a$, $v3b$  PERFORM app_private.claim_room_transfer_electric_v1(p_contract_id,v_invoice);
  PERFORM app_private.invoice_rent_support_items_close_v1$v3b$]
    ]),
    ('public._termination_apply_extra_charges(uuid,jsonb,date,uuid,uuid)', 'e2c1de5beb5d55377346412618cf654c', '811c94019b01b80371a05ffb2e2d1d9a', ARRAY[
ARRAY[$v0a$previous_reading, current_reading, sort_order)$v0a$, $v0b$previous_reading, current_reading, sort_order, room_transfer_electric_charge_id)$v0b$],
ARRAY[$v1a$v_prev, v_curr, v_sort);$v1a$, $v1b$v_prev, v_curr, v_sort, nullif(rec.j->>'room_transfer_electric_charge_id','')::uuid);$v1b$]
    ]),
    ('public.terminate_contract_forfeit_impl(uuid,date,jsonb)', 'cf6132f968dbaaa9824f43d7147ec834', '0ecb7a6a19eb0c74a1ea86e6060b7e21', ARRAY[
ARRAY[$v0a$    PERFORM public.recompute_invoice_for_id(v_extra_inv);
  END IF;$v0a$, $v0b$    PERFORM public.recompute_invoice_for_id(v_extra_inv);
  END IF;
  PERFORM app_private.claim_room_transfer_electric_v1(p_contract_id,v_extra_inv);$v0b$]
    ]),
    ('public.terminate_contract_move_out_impl(uuid,date,numeric,numeric,numeric,numeric,text,jsonb,text,uuid,jsonb)', '30220cd020f595cbfbae58a504158f4b', 'cd14dfe71b9444e2001e8e7aa0efc594', ARRAY[
ARRAY[$v0a$    PERFORM public._termination_apply_extra_charges(v_settle_inv, p_extra_charges, p_move_out_date, v_contract.user_id, p_contract_id);
  END IF;$v0a$, $v0b$    PERFORM public._termination_apply_extra_charges(v_settle_inv, p_extra_charges, p_move_out_date, v_contract.user_id, p_contract_id);
  END IF;
  PERFORM app_private.claim_room_transfer_electric_v1(p_contract_id,v_settle_inv);$v0b$]
    ]),
    ('app_private.normalize_invoice_adjustment_items_v2(jsonb,uuid)', '02b6785468ac4fe866d7bacc84a90703', '66fa060104ea090a6827549db549cb7f', ARRAY[
ARRAY[$v0a$'sort_order','accounting_class'))$v0a$, $v0b$'sort_order','accounting_class','room_transfer_electric_charge_id'))$v0b$],
ARRAY[$v1a$'sort_order',coalesce((x->>'sort_order')::integer,idx)));$v1a$, $v1b$'sort_order',coalesce((x->>'sort_order')::integer,idx))
        || CASE WHEN nullif(x->>'room_transfer_electric_charge_id','') IS NULL THEN '{}'::jsonb
                ELSE jsonb_build_object('room_transfer_electric_charge_id',(x->>'room_transfer_electric_charge_id')::uuid) END);$v1b$]
    ]),
    ('app_private.work_other_v1(uuid,date)', '0ea94ccc085dcfb4a8ddfa0fafc155d2', 'cc28544144f5c879aa18d4a1f942fc16', ARRAY[
ARRAY[$v0a$AND v.settlement_month=to_char(d,'YYYY-MM')$v0a$, $v0b$AND coalesce(v.reading_code,'') !~ '^(CPH|TLY)' AND v.settlement_month=to_char(d,'YYYY-MM')$v0b$],
ARRAY[$v1a$AND s.source_key='meter:'||m.id||':'||v.settlement_month$v1a$, $v1b$AND coalesce(v.reading_code,'') !~ '^(CPH|TLY)' AND s.source_key='meter:'||m.id||':'||v.settlement_month$v1b$]
    ]),
    ('public.adjust_invoice_v2(uuid,jsonb,numeric,text,text,text,bigint,numeric,timestamp with time zone,text)', 'a13ea8e677cd1c59eee6e0bc88f784f6', 'b4c16c48bd2d08cddcb07442a56ecaa9', ARRAY[
ARRAY[$v0a$  SELECT sum((v->>'amount')::numeric) INTO v_subtotal$v0a$, $v0b$  -- Những bản web cũ và invoice_adjustment_build_v1 chỉ gửi id dòng.
  IF EXISTS (SELECT FROM jsonb_array_elements(items) line
      WHERE line ? 'room_transfer_electric_charge_id' AND NOT EXISTS (
        SELECT FROM public.invoice_items old WHERE old.invoice_id=p_invoice_id AND old.id=(line->>'id')::uuid
          AND old.room_transfer_electric_charge_id=(line->>'room_transfer_electric_charge_id')::uuid)) THEN
    RAISE EXCEPTION 'Không thể đổi mã khoản điện phòng cũ' USING ERRCODE='PT409', HINT='job_rule:transfer_item_key';
  END IF;
  SELECT jsonb_agg(CASE WHEN old.room_transfer_electric_charge_id IS NULL THEN line
      ELSE line||jsonb_build_object('room_transfer_electric_charge_id',old.room_transfer_electric_charge_id) END ORDER BY ord)
    INTO items FROM jsonb_array_elements(items) WITH ORDINALITY t(line,ord)
    LEFT JOIN public.invoice_items old ON old.id=(line->>'id')::uuid AND old.invoice_id=p_invoice_id;
  SELECT sum((v->>'amount')::numeric) INTO v_subtotal$v0b$],
ARRAY[$v1a$sort_order,accounting_class)$v1a$, $v1b$sort_order,accounting_class,room_transfer_electric_charge_id)$v1b$],
ARRAY[$v2a$(x->>'sort_order')::integer,x->>'accounting_class');$v2a$, $v2b$(x->>'sort_order')::integer,x->>'accounting_class',(x->>'room_transfer_electric_charge_id')::uuid);$v2b$],
ARRAY[$v3a$  SET CONSTRAINTS public.meter_capture_invoice_items_consistent DEFERRED;$v3a$, $v3b$  SET CONSTRAINTS public.meter_capture_invoice_items_consistent DEFERRED;
  SET CONSTRAINTS public.guard_transfer_electric_item DEFERRED;$v3b$],
ARRAY[$v4a$  PERFORM app_private.invoice_rent_support_items_close_v1(p_invoice_id);$v4a$, $v4b$  SET CONSTRAINTS public.guard_transfer_electric_item IMMEDIATE;
  PERFORM app_private.invoice_rent_support_items_close_v1(p_invoice_id);$v4b$]
    ]),
    ('public.get_meters_without_readings(uuid,uuid,uuid,text,text)', 'dedd7aa987631b514979be98488b4216', '07df40d3223f841026a50d4f69810d17', ARRAY[
ARRAY[$v0a$AND mr.settlement_month = p_month$v0a$, $v0b$AND mr.settlement_month = p_month
        AND coalesce(mr.reading_code,'') !~ '^(CPH|TLY)'$v0b$]
    ]),
    ('public.update_invoice_v1(uuid,uuid,uuid,uuid,text,date,date,numeric,numeric,numeric,numeric,jsonb,numeric,text,boolean,jsonb,uuid,text,jsonb)', '1caf02b84ce13557a8076a017713a7ba', '30e00ed768d17fb373557c315f258dcf', ARRAY[
ARRAY[$v0a$    IF it ? 'accounting_class' THEN$v0a$, $v0b$    IF nullif(it->>'room_transfer_electric_charge_id','') IS NOT NULL AND NOT EXISTS (
      SELECT FROM public.invoice_items old WHERE old.invoice_id=p_invoice_id
        AND old.room_transfer_electric_charge_id=(it->>'room_transfer_electric_charge_id')::uuid
        AND (nullif(it->>'id','') IS NULL OR old.id=(it->>'id')::uuid)
    ) THEN
      RAISE EXCEPTION 'Không thể đổi mã khoản điện phòng cũ' USING ERRCODE='PT409', HINT='job_rule:transfer_item_key';
    END IF;
    IF v_match IS NOT NULL THEN
      it:=it||jsonb_build_object('room_transfer_electric_charge_id',
        (SELECT old.room_transfer_electric_charge_id FROM public.invoice_items old WHERE old.id=v_match));
    END IF;
    IF it ? 'accounting_class' THEN$v0b$],
ARRAY[$v1a$from_date, to_date, sort_order, accounting_class)$v1a$, $v1b$from_date, to_date, sort_order, accounting_class, room_transfer_electric_charge_id)$v1b$],
ARRAY[$v2a$coalesce(it->>'accounting_class','REVENUE')$v2a$, $v2b$coalesce(it->>'accounting_class','REVENUE'), nullif(it->>'room_transfer_electric_charge_id','')::uuid$v2b$],
ARRAY[$v3a$  SET CONSTRAINTS public.meter_capture_invoice_items_consistent DEFERRED;$v3a$, $v3b$  SET CONSTRAINTS public.meter_capture_invoice_items_consistent DEFERRED;
  SET CONSTRAINTS public.guard_transfer_electric_item DEFERRED;$v3b$],
ARRAY[$v4a$  PERFORM app_private.invoice_rent_support_items_close_v1(p_invoice_id);$v4a$, $v4b$  SET CONSTRAINTS public.guard_transfer_electric_item IMMEDIATE;
  PERFORM app_private.invoice_rent_support_items_close_v1(p_invoice_id);$v4b$]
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
