-- TEST DEMO only. Run via test-env:thu-sql in its default rollback transaction.
SET LOCAL statement_timeout = '150s';
DO $audit$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  actor uuid; building uuid; book uuid; rm uuid; hold_id uuid; voucher uuid; sid uuid;
  day date; old_customer uuid; old_contract uuid; old_version timestamptz; old_case uuid; term_version bigint;
  sc record; item_no int; source_ids uuid[]; expected_refund numeric; mode text;
  row_data jsonb; terms jsonb; result jsonb; preview jsonb; pay_input jsonb; replay jsonb;
  input jsonb; original_amount numeric := 600000; expected_revenue numeric; actual_cash numeric;
  actual_revenue numeric; actual_refund_count int; source_hash text; value_hash text;
  transfer_open boolean; sale_status text; failures text[] := '{}';
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (SELECT 1 FROM public.organizations WHERE id=org AND is_demo) THEN
    RAISE EXCEPTION 'Audit requires isolated TEST / DEMO';
  END IF;
  day := public.org_today_v1(org);
  SELECT m.user_id INTO STRICT actor FROM public.organization_memberships m JOIN auth.users u ON u.id=m.user_id
    WHERE m.organization_id=org AND m.member_type='OWNER' AND m.status='ACTIVE' AND u.email='demo.chunha@username.ihomecrm.local';
  SELECT id INTO STRICT building FROM public.buildings WHERE organization_id=org AND user_id=actor
    AND deleted_at IS NULL AND NOT coalesce(is_virtual,false) ORDER BY id LIMIT 1;
  SELECT a.id INTO STRICT book FROM public.accounts a JOIN public.cashbook_possession_bindings bind ON bind.organization_id=a.organization_id AND bind.cashbook_id=a.id
    JOIN public.organization_memberships m ON m.id=bind.membership_id AND m.organization_id=org AND m.user_id=actor AND m.status='ACTIVE'
    WHERE a.organization_id=org AND a.deleted_at IS NULL AND NOT coalesce(a.is_virtual,false) AND bind.possession_kind='CUSTODIAN'
      AND bind.valid_from<=now() AND (bind.valid_to IS NULL OR bind.valid_to>now())
    ORDER BY (a.user_id=actor) DESC, a.is_default DESC NULLS LAST, a.id LIMIT 1;
  WITH test_role AS (
    INSERT INTO public.roles(organization_id,user_id,name,permissions)
    VALUES(org,actor,'QA reservation audit '||gen_random_uuid(),'{"income_expenses":{"create":true,"restricted_create":true,"approve":true}}'::jsonb) RETURNING id
  ) INSERT INTO public.staff_assignments(organization_id,user_id,staff_id,role_id,building_id) SELECT org,actor,actor,id,building FROM test_role;
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);

  FOR sc IN SELECT * FROM (VALUES
    ('retain-all','NONE',0,1,NULL::text),
    ('refund-all-now','NOW',600000,1,NULL),
    ('partial-now','NOW',200000,1,NULL),
    ('partial-later-then-pay','LATER',200000,1,NULL),
    ('two-receipts','LATER',200000,2,NULL),
    ('self-found-prospect-abandons','NONE',0,1,'SELF_FOUND'),
    ('sale-assisted-prospect-abandons','NONE',0,1,'SALE_ASSISTED')
  ) s(label,refund_mode,refund,num_receipts,early_reason) LOOP
    BEGIN
      rm:=gen_random_uuid(); source_ids:='{}'::uuid[]; hold_id:=NULL; old_contract:=NULL; old_case:=NULL;
      INSERT INTO public.rooms(id,building_id,organization_id,name,rent_price,deposit_amount,status)
        VALUES(rm,building,org,'QA-coc-'||left(rm::text,8),2000000,600000,'AVAILABLE');
      IF sc.early_reason IS NOT NULL THEN
        old_customer:=gen_random_uuid();
        INSERT INTO public.customers(id,organization_id,user_id,full_name,phone) VALUES(old_customer,org,actor,'Khách cũ QA','09'||lpad(floor(random()*100000000)::text,8,'0'));
        SET LOCAL ROLE authenticated;
        result:=public.create_contract_v2(jsonb_build_object(
          'contract',jsonb_build_object('room_id',rm,'signed_date',day-30,'start_date',day-30,'end_date',day+60,'rent_price',2000000,'total_deposit',600000,'payment_cycle','MONTHLY'),
          'customers',jsonb_build_array(jsonb_build_object('customer_id',old_customer,'is_representative',true)),
          'services','[]'::jsonb,'deposit_receipts',jsonb_build_array(jsonb_build_object('amount',600000,'account_id',book,'received_date',day,'attachments','[]'::jsonb))),gen_random_uuid()::text);
        old_contract:=(result->'contract'->>'id')::uuid;
        SELECT updated_at INTO STRICT old_version FROM public.contracts WHERE id=old_contract;
        result:=public.confirm_contract_return_v2(org,old_contract,old_version,gen_random_uuid()::text,day,'EARLY_RETURN','DEFERRED',NULL,
          '{"state":"VERIFIED","readings":[]}'::jsonb,'QA nhận bàn giao',jsonb_strip_nulls(jsonb_build_object('early_reason',sc.early_reason,'sale_name',CASE WHEN sc.early_reason='SALE_ASSISTED' THEN 'Sale QA' END)));
        old_case:=(result->>'id')::uuid;
        RESET ROLE;
        IF app_private.room_exit_hold_open_v1(org,rm) IS DISTINCT FROM old_case OR old_case IS NULL THEN RAISE EXCEPTION 'missing active transfer hold'; END IF;
      END IF;
      FOR item_no IN 1..sc.num_receipts LOOP
        SET LOCAL ROLE authenticated;
        row_data:=jsonb_build_object('type','INCOME','room_id',rm,'account_id',book,'payer_name','Khách nhận QA','name','QA cọc '||item_no,'voucher_date',day,'amount',original_amount);
        terms:=jsonb_build_object('channel','finance','expected_hold',hold_id,'intended_move_in_on',day);
        result:=public.create_deposit_income_v1(org,'audit-'||rm||'-'||item_no,row_data,'[]'::jsonb,terms);
        voucher:=(result->>'id')::uuid;
        IF item_no=1 THEN hold_id:=(result->>'reservation_id')::uuid; END IF;
        IF voucher IS NULL OR hold_id IS NULL OR (result->>'reservation_id')::uuid IS DISTINCT FROM hold_id THEN RAISE EXCEPTION 'wrong hold on receipt creation'; END IF;
        IF result->>'approval_status'='UNAPPROVED' THEN PERFORM public.approve_income_expense_v1(voucher); END IF;
        source_ids:=array_append(source_ids,voucher);
        RESET ROLE;
      END LOOP;
      FOR item_no IN 1..sc.num_receipts LOOP
        voucher:=source_ids[item_no];
        expected_refund:=CASE WHEN item_no=1 THEN sc.refund ELSE 0 END;
        mode:=CASE WHEN item_no=1 THEN sc.refund_mode ELSE 'NONE' END;
        expected_revenue:=original_amount-expected_refund;
        SELECT md5(jsonb_build_array(v.total_amount,v.voucher_date,v.kqkd_amount,v.contract_id,v.account_id,v.approval_status)::text)
          INTO STRICT source_hash FROM public.income_expenses v WHERE id=voucher AND organization_id=org;
        SET LOCAL ROLE authenticated;
        preview:=public.preview_reservation_settlement_v1(voucher);
        IF preview->>'canSettle' IS DISTINCT FROM 'true' OR (preview->>'depositAmount')::numeric IS DISTINCT FROM original_amount THEN
          RAISE EXCEPTION 'preview not eligible, blockers %',preview->'blockers'; END IF;
        IF old_contract IS NOT NULL AND NOT (preview->'roomBlockers' ? 'UNRELATED_HOLD') THEN RAISE EXCEPTION 'preview omitted transfer hold'; END IF;
        IF old_contract IS NULL AND preview->'roomBlockers' ? 'UNRELATED_HOLD' THEN RAISE EXCEPTION 'preview counted its own claim'; END IF;
        input:=jsonb_build_object('voucherId',voucher,'refundAmount',expected_refund,'refundMode',mode,'settlementDate',day,
          'reasonCode','NO_SHOW','reasonText','','basisFingerprint',preview->>'fingerprint','idempotencyKey',gen_random_uuid()::text,'refundAccountId',CASE WHEN mode='NOW' THEN book END);
        result:=public.settle_reservation_deposit_v1(input);
        sid:=(result->>'id')::uuid;
        replay:=public.settle_reservation_deposit_v1(input);
        IF sid IS NULL OR replay->>'id' IS DISTINCT FROM result->>'id' OR (result->>'retainedAmount')::numeric IS DISTINCT FROM expected_revenue
          OR (result->>'refundAmount')::numeric IS DISTINCT FROM expected_refund
          OR result->>'refundState' IS DISTINCT FROM (CASE mode WHEN 'LATER' THEN 'PENDING' WHEN 'NOW' THEN 'PAID' ELSE 'NOT_REQUIRED' END) THEN
          RAISE EXCEPTION 'split, refund state or replay mismatch'; END IF;
        IF (public.preview_reservation_settlement_v1(voucher)->>'canSettle') IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'settlement still available'; END IF;
        IF mode='LATER' THEN
          IF (result->>'refundRemaining')::numeric IS DISTINCT FROM expected_refund OR result->>'refundVoucherId' IS NOT NULL THEN RAISE EXCEPTION 'deferred refund booked early'; END IF;
          pay_input:=jsonb_build_object('settlementId',sid,'accountId',book,'paidOn',day,'idempotencyKey',gen_random_uuid()::text);
          result:=public.pay_reservation_refund_v1(pay_input);
          replay:=public.pay_reservation_refund_v1(pay_input);
          IF result->>'refundState' IS DISTINCT FROM 'PAID' OR (result->>'refundRemaining')::numeric IS DISTINCT FROM 0
            OR replay->>'refundVoucherId' IS DISTINCT FROM result->>'refundVoucherId' THEN RAISE EXCEPTION 'deferred payment or replay mismatch'; END IF;
        END IF;
        RESET ROLE;
        SELECT md5(jsonb_build_array(v.total_amount,v.voucher_date,v.kqkd_amount,v.contract_id,v.account_id,v.approval_status)::text)
          INTO STRICT value_hash FROM public.income_expenses v WHERE id=voucher AND organization_id=org;
        SELECT coalesce(sum(p.net_cash_effect),0) INTO actual_cash FROM public.income_expense_postings p
          WHERE p.organization_id=org AND p.event_kind='POSTING' AND NOT EXISTS(SELECT 1 FROM public.income_expense_postings z WHERE z.reversal_of_id=p.id)
            AND (p.voucher_id=voucher OR EXISTS(SELECT 1 FROM public.reservation_settlement_vouchers l WHERE l.settlement_id=sid AND l.voucher_id=p.voucher_id));
        SELECT coalesce(sum(v.kqkd_amount),0),count(*) FILTER(WHERE l.kind='REFUND') INTO actual_revenue,actual_refund_count
          FROM public.reservation_settlement_vouchers l JOIN public.income_expenses v ON v.id=l.voucher_id AND v.organization_id=org WHERE l.settlement_id=sid;
        IF actual_cash IS DISTINCT FROM original_amount-expected_refund OR actual_revenue IS DISTINCT FROM expected_revenue
          OR source_hash IS DISTINCT FROM value_hash OR actual_refund_count<>(CASE WHEN expected_refund>0 THEN 1 ELSE 0 END)
          OR (SELECT count(*) FROM public.reservation_settlement_vouchers WHERE settlement_id=sid AND kind IN ('REVENUE','OFFSET'))<>(CASE WHEN expected_revenue>0 THEN 2 ELSE 0 END) THEN
          RAISE EXCEPTION 'effective cash/revenue, count or source mismatch'; END IF;
        IF (EXISTS(SELECT 1 FROM public.room_next_claims WHERE organization_id=org AND reservation_id=hold_id AND status='LIVE')) IS DISTINCT FROM (item_no<sc.num_receipts) THEN
          RAISE EXCEPTION 'wrong claim status after settlement'; END IF;
      END LOOP;
      IF NOT EXISTS(SELECT 1 FROM public.room_reservations WHERE id=hold_id AND organization_id=org AND status='CANCELLED') THEN RAISE EXCEPTION 'hold was not closed'; END IF;
      IF old_contract IS NOT NULL THEN
        transfer_open:=app_private.room_exit_hold_open_v1(org,rm) IS NOT DISTINCT FROM old_case;
        SELECT s.status_public INTO STRICT sale_status FROM public.rooms r CROSS JOIN LATERAL app_private.room_sale_workflow_fact_v1(r.id,org,r.status::text,false,7) s WHERE r.id=rm;
        IF NOT transfer_open OR NOT EXISTS(SELECT 1 FROM public.contract_exit_cases WHERE id=old_case AND state='PENDING') OR
          (SELECT c.deposit_paid FROM public.contracts c WHERE c.id=old_contract) IS DISTINCT FROM 600000 THEN RAISE EXCEPTION 'old transfer or deposit mutated'; END IF;
        RAISE NOTICE 'OBSERVED % sale status=%, transfer hold open=%, settlement.roomReleased=%, blockers=%',sc.label,sale_status,transfer_open,result->>'roomReleased',result->'roomBlockers';
        IF sale_status IN ('free','soon') OR result->>'roomReleased' IS DISTINCT FROM 'false'
          OR NOT (result->'roomBlockers' ? 'UNRELATED_HOLD') THEN RAISE EXCEPTION 'settlement omitted active transfer hold'; END IF;
        SELECT version INTO STRICT term_version FROM public.contract_exit_early_terms WHERE organization_id=org AND exit_case_id=old_case;
        SET LOCAL ROLE authenticated;
        PERFORM public.reopen_contract_exit_hold_v1(org,old_case,term_version,gen_random_uuid(),'QA khách nhận đã bỏ cọc');
        result:=(public.get_reservation_settlements_v1(ARRAY[building],NULL,NULL,50,voucher)->'rows')->0;
        RESET ROLE;
        SELECT s.status_public INTO STRICT sale_status FROM public.rooms r CROSS JOIN LATERAL app_private.room_sale_workflow_fact_v1(r.id,org,r.status::text,false,7) s WHERE r.id=rm;
        IF result->>'roomReleased' IS DISTINCT FROM 'true' OR result->'roomBlockers' IS DISTINCT FROM '[]'::jsonb
          OR sale_status NOT IN ('free','soon') THEN RAISE EXCEPTION 'room stayed held after transfer reopened'; END IF;
      ELSIF result->>'roomReleased' IS DISTINCT FROM 'true' OR result->'roomBlockers' IS DISTINCT FROM '[]'::jsonb THEN
        RAISE EXCEPTION 'last source settled but the ordinary room was not released';
      END IF;
      RAISE NOTICE 'PASS %: receipt, settlement, replay, ledger and room claim',sc.label;
    EXCEPTION WHEN OTHERS THEN
      failures:=array_append(failures,sc.label||' ['||SQLSTATE||'] '||SQLERRM);
      RAISE NOTICE 'FAIL % [%] %',sc.label,SQLSTATE,SQLERRM;
    END;
  END LOOP;
  IF cardinality(failures)>0 THEN RAISE EXCEPTION 'Reservation audit failures: %',array_to_string(failures,' / '); END IF;
END $audit$;
