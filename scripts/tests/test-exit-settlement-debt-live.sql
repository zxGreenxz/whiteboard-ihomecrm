-- TEST DEMO only. test-env:thu-sql starts a transaction and rolls it back.
-- Scalar amounts below are generated fixtures. No tenant or production data.
SET LOCAL statement_timeout = '90s';

DO $audit_exit_debt$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  deposit constant numeric := 1000000;
  due constant numeric := 400000;
  today date := public.org_today_v1(org);
  boundary constant jsonb := '{"state":"VERIFIED","readings":[]}';
  actor uuid; building uuid; account uuid; collect_account uuid; collect_method text;
  scenario text; room uuid; customer uuid; contract uuid; invoice uuid;
  exit_case uuid; exit_version bigint; updated timestamptz; response jsonb; key text;
  snapshot_debt numeric; current_debt numeric; due_on_db numeric; invoice_state text;
  amount_ct numeric; amount_collected numeric; actual_refund numeric; cash_refund_draft numeric;
  internal_revenue numeric; expected_ct numeric; expected_refund numeric; expected_real_payment numeric;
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
  SELECT 'TK',(app_private.receiving_cashbook_ids_v1(org,building,'TK',m.id))[1] INTO collect_method,collect_account
    FROM public.organization_memberships m WHERE m.organization_id=org AND m.user_id=actor AND m.status='ACTIVE';
  IF collect_account IS NULL THEN
    SELECT 'TM',(app_private.receiving_cashbook_ids_v1(org,building,'TM',m.id))[1] INTO collect_method,collect_account
      FROM public.organization_memberships m WHERE m.organization_id=org AND m.user_id=actor AND m.status='ACTIVE';
  END IF;
  IF collect_account IS NULL THEN
    -- Same rollback-only DEMO setup as scripts/tests/test-exit-support-live.sql.
    SELECT 'TK',a.id INTO STRICT collect_method,collect_account FROM public.accounts a
      JOIN public.organization_memberships m ON m.organization_id=org AND m.user_id=actor AND m.status='ACTIVE'
      WHERE a.organization_id=org AND a.deleted_at IS NULL AND NOT coalesce(a.is_virtual,false)
        AND app_private.ie_has_cashbook_possession_v1(org,a.id,m.id)
      ORDER BY a.is_default DESC NULLS LAST,a.id LIMIT 1;
    UPDATE public.buildings SET default_account_id_tk=collect_account WHERE id=building;
  END IF;
  -- Make the same create writer return DRAFT for every case; control exactly when staff approve it.
  UPDATE public.organization_invoice_settings SET auto_approve_invoice=false WHERE organization_id=org;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing DEMO invoice setting'; END IF;

  FOREACH scenario IN ARRAY ARRAY['control','approved_after_preview','paid_after_preview','still_draft'] LOOP
    room:=gen_random_uuid(); customer:=gen_random_uuid();
    INSERT INTO public.rooms(id,building_id,organization_id,name,rent_price,deposit_amount,status)
      VALUES(room,building,org,'QA-debt-'||room::text,2000000,deposit,'AVAILABLE');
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
    IF scenario IN ('control','paid_after_preview') AND public.bulk_approve_invoices_v1(ARRAY[invoice])<>1 THEN
      RAISE EXCEPTION 'Initial approval failed for %',scenario;
    END IF;
    SELECT c.updated_at INTO STRICT updated FROM public.contracts c WHERE c.id=contract;
    response:=public.confirm_contract_return_v2(org,contract,updated,gen_random_uuid()::text,today,
      'NATURAL_EXPIRY','DEFERRED',NULL,boundary,'QA trả phòng và quyết toán sau',NULL);
    exit_case:=(response->>'id')::uuid; exit_version:=(response->>'version')::bigint;

    -- Read once using the actual status filter in useUnpaidInvoices, before the operator submits.
    SELECT coalesce(sum(i.total_amount-i.paid_amount),0) INTO snapshot_debt FROM public.invoices i
      WHERE i.contract_id=contract AND i.deleted_at IS NULL AND i.status IN ('APPROVED','OVERDUE','PARTIAL_PAID');
    IF scenario='approved_after_preview' THEN
      IF public.bulk_approve_invoices_v1(ARRAY[invoice])<>1 THEN RAISE EXCEPTION 'Late approval failed'; END IF;
    ELSIF scenario='paid_after_preview' THEN
      PERFORM public.record_invoice_collection_v5(invoice,today,jsonb_build_array(jsonb_build_object(
        'payment_method',collect_method,'gross_amount',due,'account_id',collect_account)),
        'REJECT',false,'QA thu tiền sau lúc đọc công nợ',NULL,0,'debt-audit-pay-'||room::text);
    END IF;
    SELECT coalesce(sum(i.total_amount-i.paid_amount),0) INTO current_debt FROM public.invoices i
      WHERE i.contract_id=contract AND i.deleted_at IS NULL AND i.status IN ('APPROVED','OVERDUE','PARTIAL_PAID');
    SELECT i.status::text,i.total_amount-i.paid_amount INTO STRICT invoice_state,due_on_db FROM public.invoices i WHERE i.id=invoice;
    IF snapshot_debt<>(CASE WHEN scenario IN ('control','paid_after_preview') THEN due ELSE 0 END)
      OR current_debt<>(CASE WHEN scenario IN ('control','approved_after_preview') THEN due ELSE 0 END)
      THEN RAISE EXCEPTION 'Fixture preview differs, % snapshot=% current=%',scenario,snapshot_debt,current_debt; END IF;

    key:='qa-debt-finalize-'||room::text;
    IF snapshot_debt <> current_debt THEN
      BEGIN
        PERFORM public.finalize_contract_exit_case_v1(org,exit_case,exit_version,key,'NATURAL_EXPIRY',NULL,
          jsonb_build_object('deposit_refund',deposit,'outstanding_debt',snapshot_debt,'excess_rent',0,'penalty_fee',0,
            'shortfall_mode','PAID','extra_charges','[]'::jsonb,'refund_items','[]'::jsonb));
        RAISE EXCEPTION 'Stale settlement was accepted for %',scenario;
      EXCEPTION WHEN SQLSTATE 'PT409' THEN
        IF position('Công nợ' in SQLERRM)=0 THEN RAISE; END IF;
      END;
      IF (public.get_contract_exit_case_v1(org,exit_case)->>'state') IS DISTINCT FROM 'PENDING'
        OR EXISTS(SELECT 1 FROM public.payments WHERE invoice_id=invoice AND payment_method='CT') THEN
        RAISE EXCEPTION 'Stale settlement left partial writes for %',scenario;
      END IF;
    END IF;
    response:=public.finalize_contract_exit_case_v1(org,exit_case,exit_version,key,'NATURAL_EXPIRY',NULL,
      jsonb_build_object('deposit_refund',deposit,'outstanding_debt',current_debt,'excess_rent',0,'penalty_fee',0,
        'shortfall_mode','PAID','extra_charges','[]'::jsonb,'refund_items','[]'::jsonb));
    IF response->>'state' IS DISTINCT FROM 'FINALIZED' THEN RAISE EXCEPTION 'Expected finalized case'; END IF;
    RESET ROLE;
    SELECT coalesce(sum(p.amount) FILTER(WHERE p.payment_method='CT'),0),coalesce(sum(p.received_amount),0)
      INTO amount_ct,amount_collected FROM public.payments p WHERE p.invoice_id=invoice;
    SELECT t.refund_amount INTO STRICT actual_refund FROM public.contract_terminations t WHERE t.contract_id=contract AND t.status='COMPLETED';
    SELECT coalesce(sum(v.total_amount) FILTER(WHERE v.system_source='termination.refund' AND v.approval_status='UNAPPROVED'),0),
      coalesce(sum(v.total_amount) FILTER(WHERE v.system_source='termination.revenue' AND v.approval_status='APPROVED'),0)
      INTO cash_refund_draft,internal_revenue FROM public.income_expenses v WHERE v.contract_id=contract AND v.deleted_at IS NULL;
    expected_ct:=current_debt;
    expected_refund:=deposit-current_debt;
    expected_real_payment:=CASE WHEN scenario='paid_after_preview' THEN due ELSE 0 END;
    RAISE NOTICE '%: before-submit invoice-state=%, snapshot=%, current collectible debt=%, unpaid invoice=%, settlement CT=%, cash collected=%, deposit applied=%, refund obligation=%, pending refund voucher=%, due to customer from current collectible debt=%',
      scenario,invoice_state,snapshot_debt,current_debt,due_on_db,amount_ct,amount_collected,internal_revenue,actual_refund,cash_refund_draft,deposit-current_debt;
    IF amount_ct<>expected_ct OR amount_collected<>expected_real_payment OR actual_refund IS DISTINCT FROM expected_refund
      OR cash_refund_draft<>expected_refund OR internal_revenue<>current_debt THEN
      RAISE EXCEPTION 'Observed allocation differs from expected audit fixture for %, inspect preceding notice',scenario;
    END IF;
  END LOOP;
END
$audit_exit_debt$;
