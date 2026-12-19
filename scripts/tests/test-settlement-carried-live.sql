-- TEST DEMO only. test-env:thu-sql starts a transaction and rolls it back.
-- Scalar amounts below are generated fixtures. No tenant or production data.
SET LOCAL statement_timeout = '90s';

DO $audit_exit_debt$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  deposit numeric;
  stage text;
  effective numeric; linked numeric; mode_short text; second_invoice uuid;
  extra_receipt numeric; nr int; old_left numeric; new_left numeric;
  ids uuid[]; prev_older boolean; ref_ok boolean;
  due constant numeric := 500000;
  today date := public.org_today_v1(org);
  boundary constant jsonb := '{"state":"VERIFIED","readings":[]}';
  actor uuid; building uuid; account uuid; collect_account uuid; collect_method text;
  scenario text; room uuid; customer uuid; contract uuid; invoice uuid;
  exit_case uuid; exit_version bigint; updated timestamptz; response jsonb; key text;
  current_debt numeric;
  amount_ct numeric; cash_refund_draft numeric;
  internal_revenue numeric; expected_ct numeric; expected_refund numeric;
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

  FOREACH scenario IN ARRAY ARRAY['same_time','control','missing_link','carried','carried_high_deposit','carried_keep_debt','partial','immediate'] LOOP
   BEGIN
    stage:='create-contract';
    deposit:=CASE WHEN scenario='carried_keep_debt' THEN 1100000 WHEN scenario='carried_high_deposit' THEN 2400000 ELSE 1800000 END;
    linked:=CASE WHEN scenario='control' THEN 0 ELSE due END;
    mode_short:=CASE WHEN scenario='carried_keep_debt' THEN 'DEBT' ELSE 'PAID' END;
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
    stage:='create-A';
    response:=public.create_invoice_v1(p_contract_id=>contract,p_building_id=>building,p_room_id=>room,
      p_billing_month=>to_char(today-interval '1 month','YYYY-MM'),p_issue_date=>today-32,p_due_date=>today-27,p_kind=>'MONTHLY',
      p_subtotal=>due,p_discount_amount=>0,p_total_amount=>due,p_previous_debt=>0,
      p_items=>jsonb_build_array(jsonb_build_object('type','OTHER','accounting_class','REVENUE','description','QA công nợ',
        'quantity',1,'coefficient',1,'unit_price',due,'amount',due,'sort_order',1)),p_idempotency_key=>gen_random_uuid()::text);
    invoice:=(response->>'invoice_id')::uuid;
    IF invoice IS NULL OR (SELECT i.status FROM public.invoices i WHERE i.id=invoice)::text IS DISTINCT FROM 'DRAFT' THEN
      RAISE EXCEPTION 'Invoice writer did not create a draft for %',scenario;
    END IF;
    -- now() cố định trong cùng transaction. Tạo khoảng cách kỳ A trước kỳ B cho dữ liệu thử.
    IF scenario<>'same_time' THEN
      stage:='separate-A-time';
      RESET ROLE;
      UPDATE public.invoices SET created_at=transaction_timestamp()-interval '30 days'
        WHERE id=invoice AND organization_id=org AND contract_id=contract AND status='DRAFT';
      IF NOT FOUND THEN RAISE EXCEPTION 'A date not set'; END IF;
      SET LOCAL ROLE authenticated;
    END IF;
    stage:='approve-A';
    IF public.bulk_approve_invoices_v1(ARRAY[invoice])<>1 THEN RAISE EXCEPTION 'approval failed'; END IF;
    stage:='create-B';
    response:=public.create_invoice_v1(p_contract_id=>contract,p_building_id=>building,p_room_id=>room,
      p_billing_month=>to_char(today,'YYYY-MM'),p_issue_date=>today,p_due_date=>today+5,p_kind=>'MONTHLY',
      p_subtotal=>1000000,p_discount_amount=>0,p_total_amount=>1000000+linked,p_previous_debt=>linked,
      p_previous_debt_sources=>(CASE WHEN scenario='missing_link' OR linked=0 THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('type','invoice','id',invoice,'amount',linked)) END),
      p_items=>jsonb_build_array(jsonb_build_object('type','OTHER','accounting_class','REVENUE','description','QA B',
        'quantity',1,'coefficient',1,'unit_price',1000000,'amount',1000000,'sort_order',1)),p_idempotency_key=>gen_random_uuid()::text);
    second_invoice:=(response->>'invoice_id')::uuid;
    stage:='exclude-draft';
    IF scenario='control' AND EXISTS (
      SELECT 1 FROM public.thu_tien_collection_v1(org,to_char(today,'YYYY-MM'),NULL,NULL,today,ARRAY[building])
      WHERE invoice_id=second_invoice
    ) THEN RAISE EXCEPTION 'Danh sách Thu tiền chứa nháp'; END IF;
    stage:='approve-B';
    IF second_invoice IS NULL OR public.bulk_approve_invoices_v1(ARRAY[second_invoice])<>1 THEN RAISE EXCEPTION 'approval failed'; END IF;
    IF scenario='control' AND NOT EXISTS (
      SELECT 1 FROM public.thu_tien_collection_v1(org,to_char(today,'YYYY-MM'),NULL,NULL,today,ARRAY[building])
      WHERE invoice_id=second_invoice AND summary_remaining=1000000
    ) THEN RAISE EXCEPTION 'Thiếu hóa đơn vừa duyệt'; END IF;
    IF scenario='partial' THEN
      PERFORM public.record_invoice_collection_v5(second_invoice,today,jsonb_build_array(jsonb_build_object(
        'payment_method',collect_method,'gross_amount',200000,'account_id',collect_account)),
        'REJECT',false,'QA partial',NULL,0,'qa-part-'||room::text);
    END IF;
    stage:='check-timestamps';
    SELECT (a.created_at<b.created_at), b.previous_debt_sources@>jsonb_build_array(jsonb_build_object('type','invoice','id',a.id,'amount',due))
      INTO STRICT prev_older,ref_ok FROM public.invoices a JOIN public.invoices b ON b.id=second_invoice WHERE a.id=invoice;
    RAISE NOTICE 'TC01 % A-older=%, source-linked=%',scenario,prev_older,ref_ok;
    stage:='confirm-return';
    SELECT c.updated_at INTO STRICT updated FROM public.contracts c WHERE c.id=contract;
    IF scenario<>'immediate' THEN
    response:=public.confirm_contract_return_v2(org,contract,updated,gen_random_uuid()::text,today,
      'NATURAL_EXPIRY','DEFERRED',NULL,boundary,'QA trả phòng và quyết toán sau',NULL);
    exit_case:=(response->>'id')::uuid; exit_version:=(response->>'version')::bigint;

    END IF;
    stage:='read-due';
    SELECT count(*),array_agg(i.id),sum(greatest(i.total_amount-i.paid_amount,0)) INTO nr,ids,current_debt
    FROM public.invoices i WHERE i.contract_id=contract AND i.deleted_at IS NULL AND i.status IN ('APPROVED','OVERDUE','PARTIAL_PAID');
    SELECT sum(effective_outstanding) INTO effective FROM public.invoice_effective_outstanding_v1(ids);
    RAISE NOTICE 'TC01 DEMO % open=%, nominal=%, effective=%, nominal net=%, effective net=%', scenario,nr,current_debt,effective,deposit-current_debt,deposit-effective;
    stage:='submit-effective';
    IF nr<>2 OR prev_older IS DISTINCT FROM (scenario<>'same_time') OR ref_ok IS DISTINCT FROM (scenario NOT IN ('control','missing_link')) THEN
      RAISE EXCEPTION 'wrong fixture';
    END IF;
    IF effective<current_debt AND scenario<>'immediate' THEN
      BEGIN
        PERFORM public.finalize_contract_exit_case_v1(org,exit_case,exit_version,'qa-eff-'||room::text,'NATURAL_EXPIRY',NULL,
          jsonb_build_object('deposit_refund',deposit,'outstanding_debt',current_debt,'excess_rent',0,'penalty_fee',0,
            'shortfall_mode',mode_short,'extra_charges','[]'::jsonb,'refund_items','[]'::jsonb));
        RAISE EXCEPTION 'Expected stale debt rejection';
      EXCEPTION WHEN SQLSTATE 'PT409' THEN
        IF SQLERRM NOT LIKE 'Công nợ%' THEN RAISE; END IF;
      END;
    END IF;
    current_debt:=effective;
    IF scenario NOT IN ('same_time','missing_link') AND current_debt IS DISTINCT FROM (CASE WHEN scenario='partial' THEN 1300000 ELSE 1500000 END) THEN
      RAISE EXCEPTION 'Unexpected quote';
    END IF;
    stage:='submit-preview';
    key:='qa-debt-finalize-'||room::text;
    IF scenario='immediate' THEN
      response:=public.confirm_contract_return_v2(org,contract,updated,key,today,'NATURAL_EXPIRY','IMMEDIATE',
        jsonb_build_object('deposit_refund',deposit,'outstanding_debt',current_debt,'excess_rent',0,'penalty_fee',0,
        'shortfall_mode','PAID','receipt_account_id',NULL,'extra_charges','[]'::jsonb,'refund_items','[]'::jsonb),
        boundary,'QA TC01 thanh lý ngay',NULL);
    ELSE
    response:=public.finalize_contract_exit_case_v1(org,exit_case,exit_version,key,'NATURAL_EXPIRY',NULL,
      jsonb_build_object('deposit_refund',deposit,'outstanding_debt',current_debt,'excess_rent',0,'penalty_fee',0,
        'shortfall_mode',mode_short,'receipt_account_id',CASE WHEN deposit<current_debt AND mode_short='PAID' THEN collect_account ELSE NULL END,
        'extra_charges','[]'::jsonb,'refund_items','[]'::jsonb));
    END IF;
    IF response->>'state' IS DISTINCT FROM 'FINALIZED' THEN RAISE EXCEPTION 'Expected finalized case'; END IF;
    RESET ROLE;
    stage:='verify-vouchers';
    SET CONSTRAINTS ALL IMMEDIATE;
    SELECT coalesce(sum(p.amount) FILTER(WHERE p.payment_method='CT'),0) INTO amount_ct
      FROM public.payments p WHERE p.invoice_id IN(invoice,second_invoice) AND p.reversed_at IS NULL;
    SELECT coalesce(sum(v.total_amount) FILTER(WHERE v.system_source='termination.refund' AND v.approval_status='UNAPPROVED'),0),
       coalesce(sum(v.total_amount) FILTER(WHERE v.system_source='termination.extra_receipt' AND v.approval_status='APPROVED'),0),
       coalesce(sum(v.total_amount) FILTER(WHERE v.system_source='termination.revenue' AND v.approval_status='APPROVED'),0)
       INTO cash_refund_draft,extra_receipt,internal_revenue FROM public.income_expenses v WHERE v.contract_id=contract AND v.deleted_at IS NULL;
    SELECT i.total_amount-i.paid_amount INTO STRICT old_left FROM public.invoices i WHERE i.id=invoice;
    SELECT i.total_amount-i.paid_amount INTO STRICT new_left FROM public.invoices i WHERE i.id=second_invoice;
    expected_ct := CASE WHEN mode_short='DEBT' THEN deposit ELSE effective END;
    expected_refund := greatest(deposit-effective,0);
    IF scenario IN ('same_time','missing_link') OR amount_ct IS DISTINCT FROM expected_ct OR cash_refund_draft IS DISTINCT FROM expected_refund
      OR extra_receipt<>0 OR internal_revenue IS DISTINCT FROM expected_ct
      OR old_left IS DISTINCT FROM (CASE WHEN mode_short='DEBT' THEN due ELSE 0 END)
      OR new_left IS DISTINCT FROM effective-expected_ct
      OR (SELECT sum(effective_outstanding) FROM public.invoice_effective_outstanding_v1(ids))
          IS DISTINCT FROM effective-expected_ct THEN
      RAISE EXCEPTION 'Unexpected balances';
    END IF;
    RAISE NOTICE 'PASS % CT=% refund=% receipt=% remaining=%',scenario,amount_ct,cash_refund_draft,extra_receipt,effective-expected_ct;
    RAISE EXCEPTION USING ERRCODE='ZX006',MESSAGE='discard demo transactions';
   EXCEPTION WHEN SQLSTATE 'ZX006' THEN NULL;
     WHEN OTHERS THEN
       IF scenario IN ('same_time','missing_link') AND stage='submit-preview' AND SQLSTATE='PT409' AND SQLERRM LIKE 'Công nợ chuyển kỳ%' THEN
         RAISE NOTICE 'PASS % requires review',scenario;
       ELSE
         RAISE EXCEPTION 'Failed % at % code %, reason %',scenario,stage,SQLSTATE,SQLERRM;
       END IF;
   END;
   IF EXISTS (SELECT FROM public.rooms WHERE id=room) THEN RAISE EXCEPTION 'Fixture not removed'; END IF;
  END LOOP;
END
$audit_exit_debt$;
