-- TEST + DEMO only. Run with test-env:thu-sql (ROLLBACK).
DO $check$ BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL THEN RAISE EXCEPTION 'Requires TEST'; END IF;
END $check$;

-- Fail the last update only after seeing the new receipt, hold AND notice event.
CREATE FUNCTION pg_temp.fail_after_notice() RETURNS trigger LANGUAGE plpgsql AS $trigger$
DECLARE cid uuid:=nullif(current_setting('qa.fail_after_notice',true),'')::uuid;
BEGIN
  IF cid IS NOT NULL AND NEW.organization_id='dddd0000-0000-4000-8000-000000000001'
     AND NEW.request_key LIKE 'qa-pass-%' AND NEW.voucher_id IS NOT NULL AND NEW.reservation_id IS NOT NULL
     AND EXISTS(SELECT 1 FROM public.contracts WHERE id=cid AND expected_move_out_date IS NOT NULL)
     AND EXISTS(SELECT 1 FROM public.contract_move_out_notice_events WHERE contract_id=cid)
     AND EXISTS(SELECT 1 FROM public.reservation_receipts WHERE source_voucher_id=NEW.voucher_id AND reservation_id=NEW.reservation_id)
  THEN RAISE EXCEPTION 'QA late failure' USING ERRCODE='P9041'; END IF;
  RETURN NEW;
END $trigger$;
CREATE TRIGGER qa_pass_late_failure AFTER UPDATE ON app_private.deposit_income_requests
  FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_after_notice();

SET LOCAL statement_timeout = '180s';

DO $exit_support_test$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  actor uuid;
  building uuid;
  account uuid;
  today date := public.org_today_v1(org);
  boundary constant jsonb := '{"state":"VERIFIED","readings":[]}';
  old_deposit constant numeric:=1000000;
  scenario record; move_in date; items jsonb; terms jsonb; testrow jsonb; receipt_key text;
  sale_status text; pass_on boolean; room uuid; old_customer uuid; new_customer uuid;
  old_contract uuid; new_contract uuid; exit_case uuid; exit_version bigint; old_updated_at timestamptz;
  occupancy jsonb; reason text; bad jsonb; before_count integer;
  response jsonb;
  replay jsonb;
  deposit_receipt jsonb;
  claims text;
  reservation jsonb; reservation_voucher uuid;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.organizations WHERE id = org AND is_demo
  ) THEN
    RAISE EXCEPTION 'Requires the marked TEST database and DEMO organization';
  END IF;
  IF to_regprocedure('public.reverse_contract_exit_support_v1(uuid,uuid,bigint,uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'Migration 20261124154554 chưa áp lên TEST';
  END IF;

  SELECT m.user_id INTO STRICT actor
  FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
  WHERE m.organization_id = org AND m.member_type = 'OWNER' AND m.status = 'ACTIVE'
    AND u.email = 'demo.chunha@username.ihomecrm.local';
  SELECT id INTO STRICT building FROM public.buildings
  WHERE organization_id = org AND user_id = actor AND deleted_at IS NULL AND NOT coalesce(is_virtual, false) ORDER BY id LIMIT 1;
  SELECT id INTO STRICT account FROM public.accounts
  WHERE organization_id = org AND deleted_at IS NULL AND NOT coalesce(is_virtual, false)
  ORDER BY is_default DESC NULLS LAST, id LIMIT 1;

  INSERT INTO public.authorization_scopes(organization_id,scope_type,building_id)
    VALUES(org,'BUILDING',building) ON CONFLICT DO NOTHING;
  WITH demo_role AS (
    INSERT INTO public.organization_roles(organization_id,name,is_system,status)
      VALUES(org,'QA deposits '||gen_random_uuid(),false,'ACTIVE') RETURNING id
  ), permissions AS (
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT org,r.id,k,'ALLOW' FROM demo_role r
      CROSS JOIN unnest(ARRAY['income_expenses.create','income_expenses.restricted_create','income_expenses.approve']) k
  ), binding AS (
    INSERT INTO public.role_bindings(organization_id,membership_id,role_id,valid_from)
      SELECT org,(SELECT m.id FROM public.organization_memberships m
        WHERE m.organization_id=org AND m.user_id=actor AND m.status='ACTIVE'),r.id,now() FROM demo_role r RETURNING id
  )
  INSERT INTO public.role_binding_scopes(organization_id,role_binding_id,scope_id)
    SELECT org,b.id,s.id FROM binding b CROSS JOIN public.authorization_scopes s
    WHERE s.organization_id=org AND s.scope_type='BUILDING' AND s.building_id=building;
  claims := jsonb_build_object('sub', actor, 'role', 'authenticated')::text;
  PERFORM set_config('request.jwt.claim.sub', actor::text, true);
  PERFORM set_config('request.jwt.claims', claims, true);
  deposit_receipt := jsonb_build_object('account_id', account, 'received_date', today, 'attachments', '[]'::jsonb);
  FOR scenario IN SELECT * FROM (VALUES
    ('future','SELF_FOUND',today+14),('self','SELF_FOUND',today),('sale','SALE_ASSISTED',today)
  ) AS cases(label,early_reason,arrival)
  LOOP
    move_in:=scenario.arrival;
    room := gen_random_uuid(); old_customer := gen_random_uuid(); new_customer := gen_random_uuid();
    INSERT INTO public.rooms(id, building_id, organization_id, name, rent_price, deposit_amount, status)
    VALUES (room, building, org, 'QA-pass-' || scenario.label || '-' || left(room::text, 8), 2000000, old_deposit, 'AVAILABLE');
    INSERT INTO public.customers(id, organization_id, user_id, full_name, phone) VALUES
      (old_customer, org, actor, 'Khách cũ QA', '09' || lpad(floor(random()*100000000)::text, 8, '0')),
      (new_customer, org, actor, 'Khách nhận QA', '08' || lpad(floor(random()*100000000)::text, 8, '0'));

    SET LOCAL ROLE authenticated;
    response := public.create_contract_v2(jsonb_build_object(
      'contract', jsonb_build_object('room_id', room, 'signed_date', today-30, 'start_date', today-30,
        'end_date', today+60, 'rent_price', 2000000, 'total_deposit', old_deposit, 'payment_cycle', 'MONTHLY'),
      'customers', jsonb_build_array(jsonb_build_object('customer_id', old_customer, 'is_representative', true)),
      'services', '[]'::jsonb, 'deposit_receipts', jsonb_build_array(deposit_receipt || jsonb_build_object('amount', old_deposit))
    ), gen_random_uuid()::text);
    old_contract := (response->'contract'->>'id')::uuid;
    SELECT updated_at INTO STRICT old_updated_at FROM public.contracts WHERE id = old_contract;
    PERFORM public.upsert_room_pass_listing(NULL,room,'DEMO',NULL,'QA pass',NULL,true,move_in,true);
    IF (SELECT expected_move_out_date FROM public.contracts WHERE id=old_contract) IS NOT NULL THEN RAISE EXCEPTION 'pass auto notice'; END IF;
    receipt_key:='qa-pass-'||room;
    testrow:=jsonb_build_object('type','INCOME','name','QA cọc sang phòng','room_id',room,'building_id',building,'contract_id',null,
      'account_id',account,'payer_name',null,'voucher_date',today-1,'business_result_accounting',false,'repeat_cycle','NONE','attachments','[]'::jsonb);
    SELECT jsonb_build_array(jsonb_build_object('income_expense_type_id',id,'quantity',1,'unit_price',old_deposit,
       'start_date',date_trunc('month',today)::date,'end_date',date_trunc('month',today)::date))
      INTO STRICT items FROM public.income_expense_types WHERE organization_id=org AND type='income' AND is_deposit AND archived_at IS NULL AND NOT coalesce(system_only,false) LIMIT 1;
    terms:=jsonb_build_object('channel','finance','expected_hold',NULL,'hold_until',move_in,'intended_move_in_on',move_in,'topup_due_on',least(move_in,today+2));
    BEGIN
      PERFORM public.create_deposit_income_v1(org,receipt_key,testrow,items,terms);
      RAISE EXCEPTION 'pass without notice accepted';
    EXCEPTION WHEN SQLSTATE 'PT409' THEN
      IF SQLERRM NOT LIKE 'Phòng đang thuê.%' THEN RAISE; END IF;
      RAISE NOTICE 'PASS %: pass only, blocked %: %',scenario.label,SQLSTATE,SQLERRM;
    END;
    IF public.get_own_deposit_income_v1(org,receipt_key) IS NOT NULL OR (public.get_deposit_income_hold_v1(org,room)->'hold') IS DISTINCT FROM 'null'::jsonb
      OR EXISTS (SELECT 1 FROM public.income_expenses WHERE room_id=room AND contract_id IS NULL) THEN RAISE EXCEPTION 'failed transaction left receipt or hold'; END IF;
    occupancy:=public.get_deposit_income_hold_v1(org,room)->'occupancy';
    IF (occupancy->>'can_confirm')::boolean IS DISTINCT FROM true OR occupancy->>'avail_date' IS DISTINCT FROM move_in::text
       OR (occupancy->>'contract_id')::uuid IS DISTINCT FROM old_contract THEN RAISE EXCEPTION 'wrong pass snapshot %',occupancy; END IF;
    terms:=terms||jsonb_build_object('pass_notice',(occupancy-'avail_date'-'expected_move_out_date'-'can_confirm')||
      jsonb_build_object('confirmed',true,'move_out_on',move_in));
    FOREACH bad IN ARRAY ARRAY[
      jsonb_set(terms,'{pass_notice,confirmed}','false'),
      jsonb_set(terms,'{pass_notice,contract_id}',to_jsonb(gen_random_uuid())),
      jsonb_set(terms,'{pass_notice,contract_updated_at}',to_jsonb(now()-interval '1 day')),
      jsonb_set(terms,'{pass_notice,listing_id}',to_jsonb(gen_random_uuid())),
      jsonb_set(terms,'{pass_notice,listing_updated_at}',to_jsonb(now()-interval '1 day')),
      terms||jsonb_build_object('intended_move_in_on',move_in-1),
      terms||jsonb_build_object('expected_hold',gen_random_uuid())
    ] LOOP
      BEGIN
        PERFORM public.create_deposit_income_v1(org,receipt_key,testrow,items,bad);
        RAISE EXCEPTION 'invalid confirmation accepted';
      EXCEPTION WHEN SQLSTATE 'PT409' OR SQLSTATE '22023' THEN
        IF SQLERRM NOT LIKE 'Tin pass,%' AND SQLERRM NOT LIKE 'Kiểm tra xác nhận%' THEN RAISE; END IF;
      END;
    END LOOP;
    BEGIN
      PERFORM public.create_deposit_income_v1(org,receipt_key,testrow||jsonb_build_object('contract_id',old_contract),items,terms);
      RAISE EXCEPTION 'contract topup changed departure';
    EXCEPTION WHEN SQLSTATE '22023' THEN IF SQLERRM NOT LIKE 'Kiểm tra xác nhận%' THEN RAISE; END IF;
    END;
    BEGIN
      PERFORM public.create_deposit_income_v1(gen_random_uuid(),receipt_key,testrow,items,terms);
      RAISE EXCEPTION 'foreign organization accepted';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    RESET ROLE;
    SELECT count(*) INTO before_count FROM public.income_expenses WHERE room_id=room;
    PERFORM set_config('qa.fail_after_notice',old_contract::text,true);
    SET LOCAL ROLE authenticated;
    BEGIN
      PERFORM public.create_deposit_income_v1(org,receipt_key,testrow,items,terms);
      RAISE EXCEPTION 'late failure not reached';
    EXCEPTION WHEN SQLSTATE 'P9041' THEN GET STACKED DIAGNOSTICS reason=MESSAGE_TEXT; END;
    RESET ROLE;
    PERFORM set_config('qa.fail_after_notice','',true);
    IF reason IS DISTINCT FROM 'QA late failure' OR NOT EXISTS(SELECT 1 FROM public.contracts WHERE id=old_contract AND expected_move_out_date IS NULL AND updated_at=old_updated_at)
      OR EXISTS(SELECT 1 FROM public.contract_move_out_notice_events WHERE contract_id=old_contract)
      OR EXISTS(SELECT 1 FROM public.room_reservations WHERE room_id=room)
      OR EXISTS(SELECT 1 FROM public.room_next_claims WHERE room_id=room)
      OR EXISTS(SELECT 1 FROM app_private.deposit_income_requests WHERE request_key=receipt_key)
      OR before_count<>(SELECT count(*) FROM public.income_expenses WHERE room_id=room) THEN RAISE EXCEPTION 'partial write after failure'; END IF;
    RAISE NOTICE 'PASS %: rejected stale/invalid, injected failure after notice and voucher rolled back both plus history, claim and key',scenario.label;
    SET LOCAL ROLE authenticated;
    response:=public.create_deposit_income_v1(org,receipt_key,testrow,items,terms);
    replay:=public.create_deposit_income_v1(org,receipt_key,testrow,items,terms);
    reservation_voucher:=(response->>'id')::uuid;
    IF reservation_voucher IS NULL OR response->>'reservation_id' IS NULL OR replay->>'id' IS DISTINCT FROM response->>'id' THEN RAISE EXCEPTION 'missing receipt or duplicate'; END IF;
    IF (SELECT approval_status FROM public.income_expenses WHERE id=reservation_voucher)='UNAPPROVED' THEN
      PERFORM public.approve_income_expense_v1(reservation_voucher);
    END IF;
    RESET ROLE;
    IF (SELECT count(*) FROM public.contract_move_out_notice_events WHERE contract_id=old_contract AND new_date=move_in)<>1
       OR NOT EXISTS(SELECT 1 FROM public.contracts WHERE id=old_contract AND expected_move_out_date=move_in AND status='ACTIVE' AND deposit_paid=old_deposit AND actual_end_date IS NULL)
       OR (SELECT count(*) FROM public.income_expenses WHERE room_id=room AND contract_id IS NULL AND id=reservation_voucher AND total_amount=old_deposit AND approval_status='APPROVED')<>1
       OR NOT EXISTS(SELECT 1 FROM public.room_reservations WHERE id=(response->>'reservation_id')::uuid AND status='HOLD' AND intended_move_in_on=move_in)
       THEN RAISE EXCEPTION 'receipt linked to wrong contract or invalid hold'; END IF;
    SELECT EXISTS (SELECT 1 FROM public.room_pass_listings WHERE room_id=room AND active) INTO pass_on;
    SELECT status_public INTO sale_status FROM app_private.room_sale_workflow_fact_v1(room,org,(select status::text from public.rooms where id=room),pass_on,30);
    IF sale_status IS DISTINCT FROM 'rented' THEN RAISE EXCEPTION 'still for sale while reserved'; END IF;
    RAISE NOTICE 'PASS %: early arrival blocked, arrival on notice date % accepted (%), one receipt after retry, old deposit intact, sale status %',scenario.label,move_in,response->>'approval_status',sale_status;
    IF scenario.label='future' THEN CONTINUE; END IF;
    SET LOCAL ROLE authenticated;
    SELECT updated_at INTO STRICT old_updated_at FROM public.contracts WHERE id=old_contract;
    response := public.confirm_contract_return_v2(org, old_contract, old_updated_at, gen_random_uuid()::text,
      today, 'EARLY_RETURN', 'DEFERRED', NULL, boundary, 'QA đã bàn giao',
      jsonb_strip_nulls(jsonb_build_object('early_reason', scenario.early_reason,
        'sale_name', CASE WHEN scenario.early_reason = 'SALE_ASSISTED' THEN 'Sale QA' END)));
    exit_case := (response->>'id')::uuid;
    exit_version := (response->>'version')::bigint;
    response:=public.get_contract_room_deposits_v1(org,room);
    reservation:=response->'hold';
    IF jsonb_array_length(response->'vouchers') IS DISTINCT FROM 1 OR (response->'vouchers'->0->>'received')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'invalid credit after departure'; END IF;
    response:=public.create_contract_v2(jsonb_build_object(
      'contract',jsonb_build_object('room_id',room,'signed_date',today,'start_date',today,'end_date',today+90,'rent_price',2100000,'total_deposit',old_deposit,'payment_cycle','MONTHLY'),
      'customers',jsonb_build_array(jsonb_build_object('customer_id',new_customer,'is_representative',true)),
      'services','[]'::jsonb,'deposit_receipts','[]'::jsonb,'existing_deposit_voucher_ids',jsonb_build_array(reservation_voucher),
      'expected_room_deposit_amount',old_deposit,'reservation_id',reservation->>'id','reservation_revision',(reservation->>'revision')::bigint
    ),'qa-pass-new-'||room::text);
    new_contract:=(response->'contract'->>'id')::uuid;
    RESET ROLE;
    IF (response->>'deposit_paid')::numeric IS DISTINCT FROM old_deposit OR (response->>'deposit_shortfall')::numeric IS DISTINCT FROM 0
      OR (SELECT contract_id FROM public.income_expenses WHERE id=reservation_voucher) IS DISTINCT FROM new_contract
      OR NOT EXISTS (SELECT 1 FROM public.contract_exit_early_terms WHERE exit_case_id=exit_case AND new_contract_id=new_contract)
      OR NOT EXISTS (SELECT 1 FROM public.contract_exit_cases WHERE id=exit_case AND state='PENDING')
      OR (SELECT count(*) FROM public.income_expenses WHERE room_id=room AND type='INCOME' AND contract_id=new_contract AND public.ie_has_deposit_item(id))<>1
      OR EXISTS (SELECT 1 FROM public.room_next_claims WHERE room_id=room AND status='LIVE') THEN RAISE EXCEPTION 'wrong transfer'; END IF;
    SELECT EXISTS (SELECT 1 FROM public.room_pass_listings WHERE room_id=room AND active) INTO pass_on;
    SELECT status_public INTO sale_status FROM app_private.room_sale_workflow_fact_v1(room,org,(select status::text from public.rooms where id=room),pass_on,30);
    RAISE NOTICE 'PASS %: handover, new contract received exactly one existing deposit, linked transfer, old settlement pending. Pass listing active=%, sales status=%',scenario.label,pass_on,sale_status;
  END LOOP;
  SET CONSTRAINTS ALL IMMEDIATE;
END $exit_support_test$;
DROP TRIGGER qa_pass_late_failure ON app_private.deposit_income_requests;
