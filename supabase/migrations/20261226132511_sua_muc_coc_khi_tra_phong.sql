-- Sửa riêng mức cọc đã thoả thuận, không thay đổi số thu, chứng từ hay phiên bản hồ sơ.
CREATE TABLE IF NOT EXISTS app_private.contract_deposit_adjustments (
  organization_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  request_key uuid NOT NULL,
  contract_id uuid NOT NULL,
  exit_case_id uuid,
  expected_updated_at timestamptz NOT NULL,
  old_total numeric,
  new_total numeric NOT NULL,
  paid numeric,
  reason text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  result jsonb NOT NULL,
  PRIMARY KEY (organization_id, actor_id, request_key)
);
ALTER TABLE app_private.contract_deposit_adjustments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.contract_deposit_adjustments FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.guard_terminated_deposit_v1()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF OLD.status='TERMINATED' AND NEW.total_deposit IS DISTINCT FROM OLD.total_deposit THEN
    RAISE EXCEPTION 'Hợp đồng đã trả phòng. Mở hồ sơ trả phòng để sửa tiền cọc.' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION app_private.guard_terminated_deposit_v1() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS a01_contract_deposit_commitment_guard ON public.contracts;
CREATE TRIGGER a01_contract_deposit_commitment_guard BEFORE UPDATE OF total_deposit ON public.contracts
  FOR EACH ROW WHEN (current_user IN ('authenticated', 'anon'))
  EXECUTE FUNCTION app_private.guard_terminated_deposit_v1();

CREATE OR REPLACE FUNCTION public.adjust_contract_deposit_commitment_v1(
  p_contract_id uuid, p_expected_updated_at timestamptz, p_new_total numeric, p_reason text, p_key uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  actor uuid := auth.uid();
  org uuid;
  building uuid;
  c public.contracts%ROWTYPE;
  e public.contract_exit_cases%ROWTYPE;
  prior app_private.contract_deposit_adjustments%ROWTYPE;
  terms public.contract_exit_early_terms%ROWTYPE;
  half_base numeric;
  next_fee numeric;
  clean_reason text := regexp_replace(p_reason, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  previous_fp text;
  old_amount numeric;
  receipt jsonb;
BEGIN
  SELECT organization_id INTO org FROM public.contracts WHERE id=p_contract_id AND deleted_at IS NULL;
  IF actor IS NULL OR NOT coalesce(org=ANY(public.my_org_ids()),false) THEN
    RAISE EXCEPTION 'Không có quyền sửa tiền cọc của hợp đồng này.' USING ERRCODE='42501';
  END IF;
  IF p_key IS NULL OR clean_reason IS NULL OR length(clean_reason) NOT BETWEEN 5 AND 2000 THEN
    RAISE EXCEPTION 'Cần mã yêu cầu và lý do từ 5 đến 2.000 ký tự.' USING ERRCODE='22023';
  END IF;
  IF p_new_total IS NULL OR p_new_total NOT BETWEEN 0 AND 9007199254740991 OR p_new_total<>trunc(p_new_total) THEN
    RAISE EXCEPTION 'Nhập mức cọc là số nguyên từ 0 trở lên.' USING ERRCODE='22023';
  END IF;
  PERFORM app_private.lock_org_for_decision_v1(org);
  SELECT * INTO c FROM public.contracts WHERE id=p_contract_id AND organization_id=org AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Hợp đồng đã thay đổi. Tải lại để kiểm tra.' USING ERRCODE='PT409'; END IF;
  SELECT * INTO e FROM public.contract_exit_cases WHERE contract_id=c.id AND organization_id=org FOR UPDATE;
  SELECT building_id INTO building FROM public.rooms WHERE id=c.room_id AND organization_id=org;
  IF building IS NULL OR NOT coalesce(public.can_access_building(building),false) THEN
    RAISE EXCEPTION 'Không có quyền xem toà nhà này.' USING ERRCODE='42501';
  END IF;
  IF e.state='FINALIZED' THEN
    RAISE EXCEPTION 'Hồ sơ đã quyết toán, không sửa được tiền cọc.' USING ERRCODE='55000';
  ELSIF c.status='TERMINATED' AND e.state='PENDING' AND e.building_id=building THEN
    IF NOT coalesce(app_private.ie_actor_is_company_owner_v1(org,actor),false) THEN
      RAISE EXCEPTION 'Chỉ chủ sửa được khi khách đã trả phòng.' USING ERRCODE='42501';
    END IF;
  ELSIF c.status IN ('ACTIVE','EXTENDED') AND e.id IS NULL THEN
    PERFORM app_private.require_building_perm_v1(building,'sửa tiền cọc','contracts.edit');
  ELSE
    RAISE EXCEPTION 'Hợp đồng này không còn ở trạng thái được sửa tiền cọc.' USING ERRCODE='55000';
  END IF;

  SELECT * INTO prior FROM app_private.contract_deposit_adjustments
    WHERE organization_id=org AND actor_id=actor AND request_key=p_key;
  IF FOUND THEN
    IF prior.contract_id<>c.id OR prior.expected_updated_at IS DISTINCT FROM p_expected_updated_at
      OR prior.new_total<>p_new_total OR prior.reason<>clean_reason THEN
      RAISE EXCEPTION 'Mã yêu cầu đã dùng cho thông tin khác.' USING ERRCODE='23505';
    END IF;
    RETURN prior.result;
  END IF;
  IF p_expected_updated_at IS NULL OR c.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Vừa có người đổi hợp đồng. Tải lại để kiểm tra.' USING ERRCODE='PT409';
  END IF;
  old_amount:=c.total_deposit;
  previous_fp:=md5((to_jsonb(c)-'{status,actual_end_date,updated_at,commission_change_reason}'::text[])::text);
  UPDATE public.contracts SET total_deposit=p_new_total, updated_at=clock_timestamp()
    WHERE id=c.id AND organization_id=org RETURNING * INTO STRICT c;
  -- Cùng công thức với cancel_contract_exit_case_v1. Dấu đã lệch vì nghiệp vụ khác phải giữ nguyên.
  IF e.id IS NOT NULL THEN
    UPDATE app_private.contract_exit_pre_states
      SET contract_fp=md5((to_jsonb(c)-'{status,actual_end_date,updated_at,commission_change_reason}'::text[])::text)
      WHERE case_id=e.id AND contract_id=c.id AND room_id=c.room_id AND contract_fp=previous_fp;
  END IF;
  IF e.state='PENDING' THEN
    SELECT * INTO terms FROM public.contract_exit_early_terms
      WHERE exit_case_id=e.id AND contract_id=c.id AND organization_id=org
        AND early_reason='SALE_ASSISTED' AND fee_applied_at IS NULL FOR UPDATE;
    IF FOUND THEN
      -- Phí mặc định có thể được tính trước hoặc sau lúc cấn cọc cho khách nhận phòng.
      half_base:=round(terms.deposit_base * 0.5);
      next_fee:=terms.broker_fee;
      IF terms.broker_fee IN (least(half_base,greatest(coalesce(c.deposit_paid,0),0)),
                              least(half_base,greatest(coalesce(c.deposit_paid,0)+terms.support_amount,0))) THEN
        next_fee:=least(round(c.total_deposit * 0.5),greatest(coalesce(c.deposit_paid,0),0));
      END IF;
      UPDATE public.contract_exit_early_terms
        SET deposit_base=c.total_deposit,broker_fee=next_fee,version=version+1,updated_at=clock_timestamp()
        WHERE exit_case_id=terms.exit_case_id;
      PERFORM app_private.contract_exit_early_term_event_v1(terms.exit_case_id,'FEE_CHANGED',clean_reason,
        p_key,md5(jsonb_build_object('contract',c.id,'total',p_new_total,'reason',clean_reason)::text),
        jsonb_build_object('before',terms.broker_fee,'after',next_fee,
                           'deposit_base_before',terms.deposit_base,'deposit_base_after',c.total_deposit));
    END IF;
  END IF;
  receipt:=jsonb_build_object('id',c.id,'total_deposit',c.total_deposit,'deposit_paid',c.deposit_paid,'updated_at',c.updated_at);
  INSERT INTO app_private.contract_deposit_adjustments(
    organization_id, actor_id, request_key, contract_id, exit_case_id, expected_updated_at, old_total, new_total, paid, reason, result
  ) VALUES (org,actor,p_key,c.id,e.id,p_expected_updated_at,old_amount,c.total_deposit,c.deposit_paid,clean_reason,receipt);
  RETURN receipt;
END
$fn$;
REVOKE ALL ON FUNCTION public.adjust_contract_deposit_commitment_v1(uuid,timestamptz,numeric,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.adjust_contract_deposit_commitment_v1(uuid,timestamptz,numeric,text,uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
