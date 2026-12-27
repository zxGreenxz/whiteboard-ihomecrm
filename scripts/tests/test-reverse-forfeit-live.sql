-- npm run test-env:thu-sql -- scripts/tests/test-reverse-forfeit-live.sql
-- Chỉ công ty DEMO ở TEST. Trình chạy bắt buộc cuộn lại giao dịch.
SET LOCAL statement_timeout='180s';

DO $reverse_forfeit_test$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  deposit constant numeric := 2800000;
  due constant numeric := 400000;
  today date := public.org_today_v1(org);
  boundary constant jsonb := '{"state":"VERIFIED","readings":[]}';
  actor uuid; building uuid; account uuid; scenario text; room uuid; customer uuid; contract uuid; invoice uuid;
  updated timestamptz; response jsonb; confirmed jsonb; before_contract public.contracts; before_invoice public.invoices;
  before_room public.rooms; first_leg uuid; second_leg uuid; target uuid; key text; exit_case uuid;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS(
    SELECT 1 FROM public.organizations WHERE id=org AND is_demo) THEN
    RAISE EXCEPTION 'Requires marked TEST database and DEMO organization';
  END IF;
  SELECT m.user_id INTO STRICT actor FROM public.organization_memberships m JOIN auth.users u ON u.id=m.user_id
    WHERE m.organization_id=org AND m.member_type='OWNER' AND m.status='ACTIVE'
      AND u.email='demo.chunha@username.ihomecrm.local';
  SELECT b.id INTO STRICT building FROM public.buildings b WHERE b.organization_id=org AND b.user_id=actor
    AND b.deleted_at IS NULL AND NOT coalesce(b.is_virtual,false) ORDER BY b.id LIMIT 1;
  SELECT a.id INTO STRICT account FROM public.accounts a WHERE a.organization_id=org AND a.deleted_at IS NULL
    AND NOT coalesce(a.is_virtual,false) ORDER BY a.is_default DESC NULLS LAST,a.id LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);

  UPDATE public.organization_invoice_settings SET auto_approve_invoice=false WHERE organization_id=org;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing DEMO invoice setting'; END IF;
  FOREACH scenario IN ARRAY ARRAY['immediate','deferred','revenue','offset'] LOOP
    room:=gen_random_uuid(); customer:=gen_random_uuid();
    INSERT INTO public.rooms(id,building_id,organization_id,name,rent_price,deposit_amount,status)
      VALUES(room,building,org,'QA-reverse-'||room::text,2000000,deposit,'AVAILABLE');
    INSERT INTO public.customers(id,organization_id,user_id,full_name,phone) VALUES
      (customer,org,actor,'Khách QA công nợ','09'||lpad(floor(random()*100000000)::text,8,'0'));
    SET LOCAL ROLE authenticated;
    response:=public.create_contract_v2(jsonb_build_object(
      'contract',jsonb_build_object('room_id',room,'signed_date',today-40,'start_date',today-40,
        'end_date',today,'rent_price',2000000,'total_deposit',deposit,'payment_cycle','MONTHLY'),
      'customers',jsonb_build_array(jsonb_build_object('customer_id',customer,'is_representative',true)),
      'services','[]'::jsonb,'deposit_receipts',jsonb_build_array(jsonb_build_object('account_id',account,
        'received_date',today-40,'amount',deposit,'attachments','[]'::jsonb))),gen_random_uuid()::text);
    contract:=(response->'contract'->>'id')::uuid;
    response:=public.create_invoice_v1(p_contract_id=>contract,p_building_id=>building,p_room_id=>room,
      p_billing_month=>to_char(today,'YYYY-MM'),p_issue_date=>today,p_due_date=>today+5,p_kind=>'MONTHLY',
      p_subtotal=>due,p_discount_amount=>0,p_total_amount=>due,p_previous_debt=>0,
      p_items=>jsonb_build_array(jsonb_build_object('type','OTHER','accounting_class','REVENUE','description','QA công nợ',
        'quantity',1,'coefficient',1,'unit_price',due,'amount',due,'sort_order',1)),p_idempotency_key=>gen_random_uuid()::text);
    invoice:=(response->>'invoice_id')::uuid;
    IF invoice IS NULL OR (SELECT i.status FROM public.invoices i WHERE i.id=invoice)::text IS DISTINCT FROM 'DRAFT' THEN
      RAISE EXCEPTION 'Invoice writer did not create a draft for %',scenario;
    END IF;
    IF public.bulk_approve_invoices_v1(ARRAY[invoice])<>1 THEN
      RAISE EXCEPTION 'Initial approval failed for %',scenario;
    END IF;

    SELECT * INTO STRICT before_invoice FROM public.invoices WHERE id=invoice;
    SELECT * INTO STRICT before_contract FROM public.contracts WHERE id=contract;
    SELECT * INTO STRICT before_room FROM public.rooms WHERE id=room;
    updated:=before_contract.updated_at;
    IF scenario='deferred' THEN
      response:=public.confirm_contract_return_v2(org,contract,updated,gen_random_uuid()::text,today,
        'NATURAL_EXPIRY','DEFERRED',NULL,boundary,'QA trả phòng và quyết toán sau',NULL);
      exit_case:=(response->>'id')::uuid;
      response:=public.finalize_contract_exit_case_v1(org,exit_case,(response->>'version')::bigint,
        gen_random_uuid()::text,'FORFEIT','QA chọn bỏ cọc','{"extra_charges":[]}');
    ELSE
      response:=public.confirm_contract_return_v2(org,contract,updated,gen_random_uuid()::text,today,
        'FORFEIT','IMMEDIATE','{"extra_charges":[]}',boundary,'QA bỏ cọc quyết toán ngay',NULL);
    END IF;
    RESET ROLE;
    SELECT f.revenue_voucher_id,f.offset_voucher_id INTO STRICT first_leg,second_leg
      FROM app_private.termination_forfeit_authorizations f WHERE f.contract_id=contract AND f.organization_id=org;
    SET LOCAL ROLE authenticated;
    response:=public.reverse_contract_forfeit_v1(contract,NULL,NULL,true);
    IF response->>'checkOnly'<>'true' OR (response->>'deposit')::numeric IS DISTINCT FROM deposit
       OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(response->'debts') d WHERE d->>'id'=invoice::text AND (d->>'due')::numeric=due)
       THEN RAISE EXCEPTION 'Preview mismatch for %',scenario; END IF;
    key:='undo:'||(response->>'snapshotId')||':'||gen_random_uuid();
    IF scenario IN ('offset','revenue') THEN
      target:=CASE scenario WHEN 'offset' THEN second_leg ELSE first_leg END;
      confirmed:=public.thu_chi_huy_v1(jsonb_build_object('voucherId',target,'reason','QA lùi lại bỏ cọc','idempotencyKey',gen_random_uuid()::text));
      IF confirmed->>'mode' IS DISTINCT FROM 'BO_COC' THEN RAISE EXCEPTION 'Wrong route for %',scenario; END IF;
    ELSE
      confirmed:=public.reverse_contract_forfeit_v1(contract,'QA lùi lại bỏ cọc',key,false);
      IF confirmed IS DISTINCT FROM public.reverse_contract_forfeit_v1(contract,'QA lùi lại bỏ cọc',key,false)
        THEN RAISE EXCEPTION 'Replay mismatch for %',scenario; END IF;
    END IF;
    RESET ROLE;
    IF NOT EXISTS(SELECT 1 FROM public.invoices i WHERE i.id=invoice
      AND (i.total_amount,i.paid_amount,i.status,i.notes) IS NOT DISTINCT FROM
          (before_invoice.total_amount,before_invoice.paid_amount,before_invoice.status,before_invoice.notes))
      OR NOT EXISTS(SELECT 1 FROM public.contracts c WHERE c.id=contract AND c.deposit_paid=before_contract.deposit_paid
        AND c.total_deposit=before_contract.total_deposit AND c.status::text=CASE WHEN scenario='deferred' THEN 'TERMINATED' ELSE before_contract.status::text END)
      OR (SELECT count(*) FROM public.income_expenses v WHERE v.id IN(first_leg,second_leg) AND v.approval_status='CANCELLED')<>2
      OR (SELECT count(*) FROM app_private.income_expense_cancellations x WHERE x.income_expense_id IN(first_leg,second_leg))<>2
      OR EXISTS(SELECT 1 FROM public.contract_terminations x WHERE x.contract_id=contract)
      OR EXISTS(SELECT 1 FROM app_private.termination_forfeit_authorizations x WHERE x.contract_id=contract)
      OR NOT EXISTS(SELECT 1 FROM app_private.forfeit_reversal_archive x WHERE x.contract_id=contract)
      THEN RAISE EXCEPTION 'Amounts or documents differ after reversal: %',scenario; END IF;
    IF scenario='deferred' THEN
      IF NOT EXISTS(SELECT 1 FROM public.contract_exit_cases WHERE id=exit_case AND state='PENDING' AND legacy_termination_id IS NULL)
        THEN RAISE EXCEPTION 'Did not restore PENDING'; END IF;
    ELSIF EXISTS(SELECT 1 FROM public.contract_exit_cases WHERE contract_id=contract)
          OR NOT EXISTS(SELECT 1 FROM public.rooms r WHERE r.id=room AND r.status=before_room.status) THEN
      RAISE EXCEPTION 'Did not restore room for %',scenario;
    END IF;
  END LOOP;
END $reverse_forfeit_test$;
