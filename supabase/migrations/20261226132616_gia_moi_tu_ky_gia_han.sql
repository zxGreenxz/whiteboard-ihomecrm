-- Giá hợp đồng đổi ngay. Trước kỳ áp dụng, hoá đơn lấy giá trước lần thay đổi sớm nhất còn chờ.
ALTER TABLE public.contract_extensions
  ADD COLUMN IF NOT EXISTS old_rent_price numeric,
  ADD COLUMN IF NOT EXISTS rent_effective_from date,
  ADD COLUMN IF NOT EXISTS rent_effective_month text CHECK (rent_effective_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');

-- Không để quyền cập nhật hồ sơ gia hạn trở thành đường ghi giá chờ ngoài luồng gia hạn.
CREATE OR REPLACE FUNCTION app_private.guard_renewal_price_v1()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF (TG_OP<>'INSERT' AND OLD.old_rent_price IS NOT NULL) OR
     (TG_OP<>'DELETE' AND (NEW.old_rent_price IS NOT NULL OR NEW.rent_effective_from IS NOT NULL OR NEW.rent_effective_month IS NOT NULL)) THEN
    RAISE EXCEPTION 'Cần dùng chức năng Gia hạn để thay đổi lịch áp giá.' USING ERRCODE='42501';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION app_private.guard_renewal_price_v1() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS a01_renewal_price_guard ON public.contract_extensions;
CREATE TRIGGER a01_renewal_price_guard BEFORE INSERT OR UPDATE OR DELETE ON public.contract_extensions
  FOR EACH ROW WHEN (current_user IN ('authenticated','anon')) EXECUTE FUNCTION app_private.guard_renewal_price_v1();

CREATE OR REPLACE FUNCTION app_private.first_new_rent_month_v1(p_day date)
RETURNS text LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $fn$
  SELECT to_char(p_day + CASE WHEN extract(day FROM p_day)<=6 THEN interval '0' ELSE interval '1 month' END,'YYYY-MM')
$fn$;
REVOKE ALL ON FUNCTION app_private.first_new_rent_month_v1(date) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION app_private.renewal_prior_rent_v1(p_org uuid,p_contract uuid,p_month text)
RETURNS numeric LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $fn$
  SELECT old_rent_price FROM public.contract_extensions
   WHERE organization_id=p_org AND contract_id=p_contract AND status='COMPLETED'
     AND old_rent_price IS NOT NULL AND rent_effective_month>p_month
   ORDER BY rent_effective_month,created_at,old_end_date,id LIMIT 1
$fn$;
REVOKE ALL ON FUNCTION app_private.renewal_prior_rent_v1(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;

DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.renew_contract_impl(uuid,date,numeric,numeric,text)', '2bd721b3a379bc66900405e964ced096', '5bfe4e0428ccba005f1bc849fabea6ee', ARRAY[
ARRAY[$v0a$  v_months   int;$v0a$, $v0b$  v_months   int;
  v_effective date;$v0b$],
ARRAY[$v1a$FROM contracts WHERE id = p_contract_id AND deleted_at IS NULL;$v1a$, $v1b$FROM contracts WHERE id = p_contract_id AND deleted_at IS NULL FOR UPDATE;$v1b$],
ARRAY[$v2a$  INSERT INTO contract_extensions ($v2a$, $v2b$  IF p_new_rent_price IS NOT NULL AND p_new_rent_price<>v_contract.rent_price THEN
    v_effective:=greatest(v_contract.end_date+1,public.org_today_v1(NULL));
  END IF;
  INSERT INTO contract_extensions (
    organization_id, old_rent_price, rent_effective_from, rent_effective_month,$v2b$],
ARRAY[$v3a$    v_contract.user_id, p_contract_id, 'UPDATE_EXISTING'$v3a$, $v3b$    v_contract.organization_id, CASE WHEN v_effective IS NOT NULL THEN v_contract.rent_price END,
    v_effective, app_private.first_new_rent_month_v1(v_effective),
    v_contract.user_id, p_contract_id, 'UPDATE_EXISTING'$v3b$]
    ]),
    ('app_private.apply_contract_notice_transition_v1(uuid,uuid,timestamp with time zone,text,text,uuid,text,jsonb)', '9251a264857dd276db9c07077a490062', '8e9bf610099cb0c47b325da8655be8d1', ARRAY[
ARRAY[$v0a$v_result_date date;$v0a$, $v0b$v_result_date date; v_effective date; v_month text; v_count int; v_existing uuid[];$v0b$],
ARRAY[$v1a$    v_result:=public.renew_contract(c.id,(p_core_args->>'new_end_date')::date,(p_core_args->>'new_rent_price')::numeric,(p_core_args->>'new_deposit')::numeric,p_core_args->>'notes');$v1a$, $v1b$    -- Hai lần gia hạn trong cùng giao dịch có thể cùng created_at, hạn cũ và hạn mới.
    v_existing:=ARRAY(SELECT id FROM public.contract_extensions
                       WHERE organization_id=p_org AND contract_id=c.id AND created_at=now());
    v_result:=public.renew_contract(c.id,(p_core_args->>'new_end_date')::date,(p_core_args->>'new_rent_price')::numeric,(p_core_args->>'new_deposit')::numeric,p_core_args->>'notes');
    IF p_core_args->>'rent_effective_from' IS NOT NULL OR p_core_args->>'rent_effective_month' IS NOT NULL THEN
      v_effective:=(p_core_args->>'rent_effective_from')::date;
      v_month:=p_core_args->>'rent_effective_month';
      IF v_effective IS NULL OR NOT isfinite(v_effective) OR v_month IS NULL OR v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN
        RAISE EXCEPTION 'Chọn ngày và tháng hoá đơn tính giá mới.' USING ERRCODE='22023';
      END IF;
      -- renew_contract_impl vừa thêm dòng này dưới khoá hợp đồng. Không sửa lịch sử gia hạn cũ.
      UPDATE public.contract_extensions SET rent_effective_from=v_effective, rent_effective_month=v_month
       WHERE contract_id=c.id AND organization_id=p_org AND status='COMPLETED' AND rent_price_changed
         AND old_end_date=c.end_date AND new_end_date=(p_core_args->>'new_end_date')::date
         AND old_rent_price=c.rent_price AND created_at=now() AND id<>ALL(v_existing);
      GET DIAGNOSTICS v_count=ROW_COUNT;
      IF v_count<>1 THEN RAISE EXCEPTION 'Không xác định được lần đổi giá vừa ghi.' USING ERRCODE='PT409'; END IF;
    ELSIF (p_core_args->>'new_rent_price')::numeric<>c.rent_price THEN
      -- v1 giữ ngày và tháng mặc định vừa được renew_contract_impl ghi.
      SELECT rent_effective_from,rent_effective_month INTO STRICT v_effective,v_month
        FROM public.contract_extensions
       WHERE organization_id=p_org AND contract_id=c.id AND status='COMPLETED' AND rent_price_changed
         AND created_at=now() AND id<>ALL(v_existing);
    END IF;
    IF v_effective IS NOT NULL THEN
      -- Chỉ sau khi có lịch cuối cùng, hạ độc lập hai mốc còn chờ. Giá trước đó vẫn là giá cũ nhất.
      UPDATE public.contract_extensions
         SET rent_effective_month=least(rent_effective_month,v_month),
             rent_effective_from=least(rent_effective_from,v_effective)
       WHERE organization_id=p_org AND contract_id=c.id AND status='COMPLETED' AND old_rent_price IS NOT NULL
         AND (rent_effective_month>v_month OR rent_effective_from>v_effective);
    END IF;$v1b$]
    ]),
    ('app_private.quote_room_transfer_rent_v1(uuid,uuid,date,numeric)', '65a05cffabd36ec1f22719f681585747', '16382ba06f4c8841db7b55e8c0fae928', ARRAY[
ARRAY[$v0a$  IF billable_move NOT BETWEEN from_day AND to_day THEN$v0a$, $v0b$  -- Tháng của dòng thuê đã lập có thể khác tháng chứa ngày chuyển.
  c.rent_price:=coalesce(app_private.renewal_prior_rent_v1(p_org,p_contract,selected_month),c.rent_price);
  new_rate:=coalesce(p_new_rent_price,c.rent_price);
  IF billable_move NOT BETWEEN from_day AND to_day THEN$v0b$]
    ]),
    ('app_private.transfer_room_finance_v1(uuid,uuid,numeric,date,text,numeric,text)', '7d00e120986b42a23079bd6a71d542e8', '2e9aa89e061d8087b7281df629aea277', ARRAY[
ARRAY[$v0a$prior_room,p_room,c.rent_price,coalesce(p_rent,c.rent_price),q);$v0a$, $v0b$prior_room,p_room,(q->>'old_rent')::numeric,(q->>'new_rent')::numeric,q);
  -- Bỏ trống thì giữ giá của kỳ chuyển và giữ nguyên lịch gia hạn.
  IF p_rent IS NOT NULL THEN
    UPDATE public.contract_extensions
       SET rent_effective_month=least(rent_effective_month,q->>'billing_month'),
           rent_effective_from=least(rent_effective_from,p_day)
     WHERE organization_id=org AND contract_id=p_contract AND status='COMPLETED' AND old_rent_price IS NOT NULL
       AND (rent_effective_month>q->>'billing_month' OR rent_effective_from>p_day);
  END IF;$v0b$]
    ]),
    ('public.auto_calculate_termination_financials()', '2be263528cf7232ae83379fa8b8a4394', '4cb169adc02ca744982caf013bd48b80', ARRAY[
ARRAY[$v0a$    v_daily_rate := v_contract.rent_price / v_days_in_month;$v0a$, $v0b$    v_daily_rate := coalesce((
      SELECT e.old_rent_price FROM public.contract_extensions e
        JOIN public.contracts c ON c.id=e.contract_id AND c.organization_id=e.organization_id
       WHERE e.contract_id=NEW.contract_id AND e.status='COMPLETED' AND e.old_rent_price IS NOT NULL
         AND e.rent_effective_from>NEW.actual_move_out_date
       ORDER BY e.rent_effective_from,e.created_at,e.old_end_date,e.id LIMIT 1
    ),v_contract.rent_price) / v_days_in_month;$v0b$]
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

CREATE OR REPLACE FUNCTION public.contract_rents_for_month_v1(p_building_id uuid, p_billing_month text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE org uuid; result jsonb;
BEGIN
  SELECT organization_id INTO org FROM public.buildings WHERE id=p_building_id AND deleted_at IS NULL;
  IF auth.uid() IS NULL OR NOT coalesce(org=ANY(public.my_org_ids()),false)
    OR NOT coalesce(public.can_access_building(p_building_id),false)
    OR NOT(coalesce(public.can_do_on_building('invoices','create',p_building_id),false)
       OR coalesce(public.can_do_on_building('invoices','view',p_building_id),false)) THEN
    RAISE EXCEPTION 'Không có quyền lập hoặc xem hóa đơn tại tòa nhà này' USING ERRCODE='42501';
  END IF;
  IF p_billing_month IS NULL OR p_billing_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'Tháng hóa đơn không hợp lệ' USING ERRCODE='22023';
  END IF;
  WITH prices AS MATERIALIZED (
    SELECT c.id,app_private.renewal_prior_rent_v1(org,c.id,p_billing_month) AS rent
      FROM public.contracts c JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=c.organization_id
     WHERE c.organization_id=org AND r.building_id=p_building_id AND c.deleted_at IS NULL
       AND r.deleted_at IS NULL)
  SELECT coalesce(jsonb_object_agg(id,rent) FILTER(WHERE rent IS NOT NULL),'{}'::jsonb) INTO result FROM prices;
  RETURN result;
END $function$;
REVOKE ALL ON FUNCTION public.contract_rents_for_month_v1(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.contract_rents_for_month_v1(uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.renew_contract_with_notice_v2(p_organization_id uuid, p_contract_id uuid, p_expected_updated_at timestamp with time zone, p_new_end_date date, p_notice_choice text, p_request_id uuid, p_new_rent_price numeric DEFAULT NULL::numeric, p_new_deposit numeric DEFAULT NULL::numeric, p_notes text DEFAULT NULL::text, p_notice_reason text DEFAULT NULL::text, p_rent_effective_from date DEFAULT NULL::date, p_rent_effective_month text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(p_organization_id=ANY(public.my_org_ids()),false) THEN RAISE EXCEPTION 'Không có quyền tổ chức' USING ERRCODE='42501'; END IF;
  RETURN app_private.apply_contract_notice_transition_v1(p_organization_id,p_contract_id,p_expected_updated_at,'RENEW',p_notice_choice,p_request_id,p_notice_reason,
    jsonb_build_object('new_end_date',p_new_end_date,'new_rent_price',p_new_rent_price,'new_deposit',p_new_deposit,'notes',p_notes,
      'rent_effective_from',p_rent_effective_from,'rent_effective_month',p_rent_effective_month));
END $function$;
REVOKE ALL ON FUNCTION public.renew_contract_with_notice_v2(uuid,uuid,timestamptz,date,text,uuid,numeric,numeric,text,text,date,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.renew_contract_with_notice_v2(uuid,uuid,timestamptz,date,text,uuid,numeric,numeric,text,text,date,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
