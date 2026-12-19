-- TEST DEMO only. test-env:thu-sql starts a transaction and rolls it back.
-- Scalar amounts below are generated fixtures. No tenant or production data.
SET LOCAL statement_timeout = '90s';

DO $refund_note$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  deposit numeric;
  due constant numeric := 500000;
  today date := public.org_today_v1(org);
  actor uuid; building uuid; account uuid; collect_account uuid; collect_method text;
  room uuid; customer uuid; contract uuid; invoice uuid; response jsonb;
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

   BEGIN
    deposit:=1800000;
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
      RAISE EXCEPTION 'Invoice writer did not create a draft';
    END IF;
    IF public.bulk_approve_invoices_v1(ARRAY[invoice])<>1 THEN RAISE EXCEPTION 'approval failed'; END IF;
    PERFORM public.record_invoice_collection_v5(invoice,today,jsonb_build_array(jsonb_build_object(
        'payment_method',collect_method,'gross_amount',350000,'account_id',collect_account)),
        'REJECT',false,'TC05 demo',NULL,0,'qa-part-'||room::text);
    RESET ROLE;
    IF (public.get_public_latest_invoice_by_contract(contract)#>>'{invoice,business_date}')::date
      IS DISTINCT FROM public.org_today_v1(org) THEN RAISE EXCEPTION 'Sai ngày hóa đơn'; END IF;
    SET LOCAL ROLE authenticated;
    response:=public.create_invoice_refund_obligation_v2(p_invoice_id=>invoice,p_amount=>170000,p_reason=>'QA reason',p_idempotency_key=>'qa-refund-'||room::text);
    IF response->>'replayed' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Thiếu phiếu mới'; END IF;
    response:=public.create_invoice_refund_obligation_v2(p_invoice_id=>invoice,p_amount=>170000,p_reason=>'QA repeated',p_idempotency_key=>'qa-refund-'||room::text);
    IF response->>'replayed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Lập phiếu trùng'; END IF;
    BEGIN
      PERFORM public.create_invoice_refund_obligation_v2(p_invoice_id=>invoice,p_amount=>180001,p_reason=>'QA limit',p_idempotency_key=>'qa-over-'||room::text);
      RAISE EXCEPTION 'Cho hoàn quá số đã thu sau khi giữ chỗ';
    EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
    END;
    RESET ROLE;
    SET CONSTRAINTS ALL IMMEDIATE;
    IF NOT EXISTS (SELECT FROM public.income_expenses v WHERE v.id=(response->>'refundVoucherId')::uuid
         AND v.invoice_id=invoice AND v.organization_id=org AND v.approval_status='UNAPPROVED' AND v.account_id IS NULL
         AND v.voucher_date=today AND v.recognition_date=today
         AND v.notes LIKE '%QA reason' AND v.notes NOT LIKE '%QA repeated%' AND v.total_amount=170000)
       OR (SELECT count(*) FROM public.income_expenses v WHERE v.invoice_id=invoice AND v.system_source='invoice.refund')<>1
      THEN RAISE EXCEPTION 'Sai nội dung/chứng từ'; END IF;
    RAISE EXCEPTION USING ERRCODE='ZX006',MESSAGE='discard';
   EXCEPTION WHEN SQLSTATE 'ZX006' THEN RAISE NOTICE 'PASS ngày tổ chức, hoàn chờ duyệt, lý do, gửi lại một lần không đổi phiếu';
   END;
   IF EXISTS (SELECT FROM public.rooms WHERE id=room) THEN RAISE EXCEPTION 'Fixture remains'; END IF;
END
$refund_note$;
