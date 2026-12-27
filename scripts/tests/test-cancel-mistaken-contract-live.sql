-- Chỉ chạy bằng npm run test-env:thu-sql -- scripts/tests/test-cancel-mistaken-contract-live.sql (ROLLBACK).
-- Dùng các hàm ghi thật với JWT DEMO. Kiểm cả khoá trễ và chi tiết các phiếu trên cụm PG17 ở cancel-mistaken-contract-sql.test.mjs.
SET LOCAL statement_timeout='180s';
DO $qa$
DECLARE
  org constant uuid:='dddd0000-0000-4000-8000-000000000001';
  actor uuid; building uuid; book uuid; rm uuid; customer uuid; hd uuid; first_bill uuid;
  hold_id uuid; hold_revision bigint; hold_voucher uuid; doc uuid; draft uuid; parties jsonb;
  collect_account uuid; collect_method text; collection_id uuid;
  day date:=public.org_today_v1(org); stamp timestamptz; answer jsonb; payload jsonb; terms jsonb; key text;
  scenario text; before_revenue numeric; after_revenue numeric; before_sum numeric; actual_sum numeric; target numeric; fresh numeric; keep numeric;
  request_reason constant text:='Kiểm tra huỷ hợp đồng lập nhầm';
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS(SELECT FROM public.organizations WHERE id=org AND is_demo)
    THEN RAISE EXCEPTION 'Chỉ chạy trên TEST DEMO'; END IF;
  SELECT m.user_id INTO STRICT actor FROM public.organization_memberships m JOIN auth.users u ON u.id=m.user_id
    WHERE m.organization_id=org AND m.status='ACTIVE' AND m.member_type='OWNER'
      AND u.email='demo.chunha@username.ihomecrm.local' AND app_private.ie_actor_is_company_owner_v1(org,m.user_id);
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
  SELECT id INTO building FROM public.buildings WHERE organization_id=org AND user_id=actor
    AND deleted_at IS NULL AND NOT coalesce(is_virtual,false) AND NOT app_private.building_excluded_v1(id)
    ORDER BY (name='DEMO Toà A') DESC,id LIMIT 1;
  IF building IS NULL THEN
    INSERT INTO public.buildings(organization_id,user_id,name,province,district,ward,is_virtual)
      VALUES(org,actor,'QA đối chiếu cọc '||gen_random_uuid(),'QA','QA','QA',false) RETURNING id INTO building;
  END IF;
  SELECT id INTO STRICT book FROM public.accounts WHERE organization_id=org AND user_id=actor
    AND deleted_at IS NULL AND stopped_at IS NULL AND NOT is_virtual ORDER BY is_default DESC NULLS LAST,id LIMIT 1;
  SELECT method,(app_private.receiving_cashbook_ids_v1(org,building,method,m.id))[1] INTO collect_method,collect_account
    FROM public.organization_memberships m CROSS JOIN unnest(ARRAY['TK','TM']) AS method
    WHERE m.organization_id=org AND m.user_id=actor AND m.status='ACTIVE'
      AND cardinality(app_private.receiving_cashbook_ids_v1(org,building,method,m.id))>0 ORDER BY method LIMIT 1;
  IF collect_account IS NULL THEN
    SELECT 'TK',a.id INTO STRICT collect_method,collect_account FROM public.accounts a
      JOIN public.organization_memberships m ON m.organization_id=org AND m.user_id=actor AND m.status='ACTIVE'
      WHERE a.organization_id=org AND a.deleted_at IS NULL AND NOT coalesce(a.is_virtual,false)
        AND app_private.ie_has_cashbook_possession_v1(org,a.id,m.id)
      ORDER BY a.is_default DESC NULLS LAST,a.id LIMIT 1;
    UPDATE public.buildings SET default_account_id_tk=collect_account WHERE id=building;
  END IF;
  FOREACH scenario IN ARRAY ARRAY['normal','overdue','hold','both','draft','paid_deposit','paid_deposit_overdue','paid_mixed','paid_after_preview','legacy','late'] LOOP
    rm:=gen_random_uuid(); customer:=gen_random_uuid(); key:=gen_random_uuid()::text;
    hold_id:=NULL; hold_voucher:=NULL; hold_revision:=NULL;
    keep:=CASE WHEN scenario IN ('hold','both','draft') THEN 1000000 ELSE 0 END;
    target:=CASE WHEN scenario IN ('hold','draft') THEN keep ELSE 2800000 END;
    fresh:=CASE WHEN scenario IN ('paid_deposit','paid_deposit_overdue','paid_mixed') THEN 0 ELSE target-keep END;
    INSERT INTO public.rooms(id,building_id,organization_id,name,rent_price,deposit_amount,status)
      VALUES(rm,building,org,'QA-huy-'||rm,3200000,target,'AVAILABLE');
    INSERT INTO public.customers(id,organization_id,user_id,full_name,phone)
      VALUES(customer,org,actor,'Khách thử','09'||lpad(floor(random()*100000000)::text,8,'0'));
    SET LOCAL ROLE authenticated;
    IF keep>0 THEN
      answer:=public.create_deposit_income_v1(org,rm||'-hold',
        jsonb_build_object('type','INCOME','name','Cọc thử','room_id',rm,'building_id',building,'account_id',book,
          'payer_name','Khách thử','voucher_date',day,'amount',keep),'[]',jsonb_build_object('channel','reservation','expected_hold',NULL));
      hold_id:=(answer->>'reservation_id')::uuid; hold_voucher:=(answer->>'id')::uuid;
      hold_revision:=(public.get_contract_room_deposits_v1(org,rm)#>>'{hold,revision}')::bigint;
      IF hold_id IS NULL OR hold_voucher IS NULL OR hold_revision IS NULL THEN RAISE EXCEPTION 'Thiếu giữ chỗ'; END IF;
    END IF;
    RESET ROLE;
    SELECT coalesce(sum(x.amount),0) INTO before_revenue FROM public.income_expenses v
      JOIN public.income_expense_items x ON x.income_expense_id=v.id AND x.accounting_class='REVENUE'
      WHERE v.organization_id=org AND v.type='INCOME' AND v.approval_status='APPROVED' AND v.deleted_at IS NULL;
    SELECT coalesce(sum(l.signed_amount),0) INTO before_sum FROM public.income_expense_posting_lines l
      WHERE l.organization_id=org AND l.account_id IN (book,collect_account);
    terms:=jsonb_build_object('room_id',rm,'signed_date',day,'start_date',day,'end_date',day+90,
      'start_billing_date',day,'end_billing_date',day+5,'rent_price',3200000,'total_deposit',target,
      'payment_cycle','MONTHLY','discount_months',0,'discount_amount_per_month',0,'notes','');
    payload:=jsonb_build_object('contract',terms,'services','[]'::jsonb,
      'customers',jsonb_build_array(jsonb_build_object('customer_id',customer,'is_representative',true)),
      'first_invoice',jsonb_build_object('items','[{"type":"RENT","accounting_class":"REVENUE","description":"Tiền phòng","unit_price":3200000,"quantity":1}]'::jsonb));
    IF fresh>0 THEN payload:=payload||jsonb_build_object('deposit_receipts',jsonb_build_array(jsonb_build_object(
      'account_id',book,'received_date',day,'amount',fresh,'attachments','[]'::jsonb))); END IF;
    IF keep>0 THEN payload:=payload||jsonb_build_object('reservation_id',hold_id,'reservation_revision',hold_revision,
      'expected_room_deposit_amount',keep,'existing_deposit_voucher_ids',jsonb_build_array(hold_voucher)); END IF;
    IF scenario IN ('paid_deposit','paid_deposit_overdue','paid_mixed') THEN
      payload:=payload||jsonb_build_object('contract',terms||'{"deposit_debt_mode":"FIRST_INVOICE"}'::jsonb,
        'first_invoice',jsonb_build_object('items',CASE WHEN scenario='paid_mixed' THEN payload#>'{first_invoice,items}' ELSE '[]'::jsonb END ||
          '[{"type":"OTHER","accounting_class":"DEPOSIT","description":"Cọc","unit_price":2800000,"quantity":1}]'::jsonb));
    END IF;
    SET LOCAL ROLE authenticated;
    IF scenario='legacy' THEN
      RESET ROLE;
      -- Cũ, nhập từ nguồn ngoài, không có dấu người lập.
      hd:=gen_random_uuid();
      INSERT INTO public.contracts(id,user_id,organization_id,room_id,signed_date,start_date,end_date,status,
        rent_price,public_code,total_deposit,deposit_paid)
        VALUES(hd,actor,org,rm,day,day,day+90,'ACTIVE',3200000,gen_random_uuid()::text,target,0);
    ELSIF scenario='draft' THEN
      draft:=gen_random_uuid(); doc:=gen_random_uuid();
      SELECT jsonb_build_array(jsonb_build_object('id',id,'full_name',full_name,'phone',phone,'is_representative',true,'notes',NULL,'id_number',NULL))
        INTO parties FROM public.customers WHERE id=customer;
      PERFORM public.save_contract_draft(org,building,rm,jsonb_build_object('form',terms,'customers',parties,'services','[]'::jsonb,'use_custom_services',false),NULL,draft,NULL,gen_random_uuid());
      RESET ROLE;
      INSERT INTO public.contract_draft_documents(id,draft_id,revision,organization_id,building_id,document_path,template_path,document_sha256,template_sha256,template_snapshot,document_data,created_by)
        VALUES(doc,draft,1,org,building,'QA/'||doc,'QA/template/'||doc,repeat('a',64),repeat('b',64),'{}','{}',actor);
      SET LOCAL ROLE authenticated;
      answer:=public.sign_and_checkin_contract_draft_v1(org,draft,1,doc,repeat('a',64),gen_random_uuid(),day,true,true,'{"state":"VERIFIED","readings":[]}',
        jsonb_build_object('expected_room_deposit_amount',keep,'existing_deposit_voucher_ids',jsonb_build_array(hold_voucher)),hold_id,hold_revision,ARRAY[hold_voucher]);
      hd:=(answer->>'contract_id')::uuid;
    ELSE
      answer:=public.create_contract_v2(payload,gen_random_uuid()::text);
      hd:=(answer#>>'{contract,id}')::uuid;
    END IF;
    RESET ROLE;
    IF scenario='late' THEN
      INSERT INTO app_private.canonical_write_operations
        (organization_id,operation,subject_scope,actor_id,idempotency_key,payload_hash,subject_id,response_payload,created_at,completed_at)
      SELECT organization_id,operation,subject_scope,actor_id,gen_random_uuid()::text,payload_hash,subject_id,response_payload,
        now()-interval '25 hours',now()-interval '25 hours'
      FROM app_private.canonical_write_operations
        WHERE organization_id=org AND operation='contract.create.v2' AND subject_id=hd;
      IF NOT FOUND THEN RAISE EXCEPTION 'Thiếu nhật ký lập hợp đồng'; END IF;
      UPDATE public.contracts SET created_at=now() WHERE id=hd;
    END IF;
    SELECT updated_at INTO STRICT stamp FROM public.contracts WHERE id=hd;
    SELECT id INTO first_bill FROM public.invoices WHERE contract_id=hd AND deleted_at IS NULL LIMIT 1;
    IF scenario IN ('overdue','paid_deposit_overdue') THEN
      -- Dựng trạng thái sau lịch quá hạn chỉ trên tờ DEMO vừa lập, tránh chạy lịch toàn hệ thống.
      UPDATE public.invoices SET issue_date=day-2,due_date=day-1,status='OVERDUE'
        WHERE id=first_bill AND organization_id=org AND contract_id=hd AND paid_amount=0;
      IF NOT FOUND THEN RAISE EXCEPTION 'Không dựng được tờ quá hạn ca %',scenario; END IF;
    END IF;
    SET LOCAL ROLE authenticated;
    IF scenario='overdue' THEN
      BEGIN
        PERFORM public.cancel_invoice_with_credit_v1(first_bill,'mistake.'||key);
        RAISE EXCEPTION 'Lọt huỷ tờ quá hạn qua cửa chung';
      EXCEPTION WHEN SQLSTATE 'P0001' THEN IF SQLERRM NOT LIKE 'Không thể huỷ hoá đơn ở trạng thái này%' THEN RAISE; END IF; END;
    END IF;
    answer:=public.cancel_mistaken_contract_v1(hd,stamp,'',key,true);
    IF answer->'issues'<>'[]'::jsonb OR (answer->>'cancelled')::boolean THEN RAISE EXCEPTION 'Lỗi xem trước ca %',scenario; END IF;
    IF scenario IN ('paid_deposit','paid_deposit_overdue','paid_mixed','paid_after_preview') THEN
      PERFORM public.record_invoice_collection_v5(first_bill,day,jsonb_build_array(jsonb_build_object(
        'payment_method',collect_method,'gross_amount',CASE WHEN scenario IN ('paid_deposit','paid_deposit_overdue') THEN target ELSE 500000 END,'account_id',collect_account)),
        'REJECT',false,'Thu kiểm tra',NULL,0,gen_random_uuid()::text);
      IF scenario NOT IN ('paid_deposit','paid_deposit_overdue') THEN
        BEGIN
          PERFORM public.cancel_mistaken_contract_v1(hd,stamp,request_reason,key,false);
          RAISE EXCEPTION 'Lọt ca đã thu ngoài cọc';
        EXCEPTION WHEN SQLSTATE '55000' OR SQLSTATE 'PT409' THEN NULL; END;
        RESET ROLE;
        SELECT id INTO STRICT collection_id FROM public.invoice_payment_collections WHERE invoice_id=first_bill AND status='ACTIVE';
        SET LOCAL ROLE authenticated;
        PERFORM public.reverse_invoice_collection_v5(collection_id,day,'Lùi lần thu thử',gen_random_uuid()::text);
      END IF;
      RESET ROLE;
      SELECT updated_at INTO STRICT stamp FROM public.contracts WHERE id=hd;
      SET LOCAL ROLE authenticated;
    END IF;
    answer:=public.cancel_mistaken_contract_v1(hd,stamp,request_reason,key,false);
    IF NOT (answer->>'cancelled')::boolean OR answer IS DISTINCT FROM public.cancel_mistaken_contract_v1(hd,stamp,request_reason,key,false)
      THEN RAISE EXCEPTION 'Không lặp an toàn ca %',scenario; END IF;
    RESET ROLE;
    SET CONSTRAINTS ALL IMMEDIATE;
    SET CONSTRAINTS ALL DEFERRED;
    SELECT coalesce(sum(x.amount),0) INTO after_revenue FROM public.income_expenses v
      JOIN public.income_expense_items x ON x.income_expense_id=v.id AND x.accounting_class='REVENUE'
      WHERE v.organization_id=org AND v.type='INCOME' AND v.approval_status='APPROVED' AND v.deleted_at IS NULL;
    SELECT coalesce(sum(l.signed_amount),0) INTO actual_sum FROM public.income_expense_posting_lines l
      WHERE l.organization_id=org AND l.account_id IN (book,collect_account);
    IF actual_sum IS DISTINCT FROM before_sum OR after_revenue IS DISTINCT FROM before_revenue
      OR NOT EXISTS(SELECT FROM public.contracts WHERE id=hd AND deleted_at IS NOT NULL AND status='ACTIVE' AND deposit_paid=0)
      OR NOT EXISTS(SELECT FROM public.rooms WHERE id=rm AND status::text=CASE WHEN keep>0 THEN 'RESERVED' ELSE 'AVAILABLE' END)
      OR EXISTS(SELECT FROM public.contract_terminations WHERE contract_id=hd) OR EXISTS(SELECT FROM public.contract_exit_cases WHERE contract_id=hd)
      OR EXISTS(SELECT FROM public.invoices WHERE contract_id=hd AND status<>'CANCELLED')
      OR EXISTS(SELECT FROM public.income_expenses WHERE contract_id=hd AND deleted_at IS NULL AND approval_status<>'CANCELLED')
      OR (SELECT count(*) FROM app_private.mistaken_contract_cancellations WHERE contract_id=hd)<>1
      OR EXISTS(SELECT FROM app_private.mistaken_contract_gate WHERE txid=txid_current())
      THEN RAISE EXCEPTION 'Sai sổ, trạng thái hoặc còn doanh thu ca %',scenario; END IF;
    IF keep>0 THEN
      IF NOT EXISTS(SELECT FROM public.income_expenses WHERE id=hold_voucher AND contract_id IS NULL AND approval_status='APPROVED')
        OR NOT EXISTS(SELECT FROM public.room_next_claims WHERE reservation_id=hold_id AND status='LIVE' AND consumed_contract_id IS NULL)
        OR NOT EXISTS(SELECT FROM public.room_reservations WHERE id=hold_id AND status='HOLD' AND converted_contract_id IS NULL AND revision=hold_revision+2)
        THEN RAISE EXCEPTION 'Chưa trả giữ chỗ'; END IF;
      payload:=jsonb_set(payload,'{reservation_revision}',to_jsonb(hold_revision+2));
    END IF;
    IF scenario='draft' AND (NOT EXISTS(SELECT FROM public.contract_draft_signings WHERE contract_id=hd)
       OR EXISTS(SELECT FROM public.contract_meter_boundary_sets WHERE contract_id=hd)) THEN RAISE EXCEPTION 'Sai dấu ký nháp'; END IF;
    SET LOCAL ROLE authenticated;
    PERFORM public.create_contract_v2(payload,gen_random_uuid()::text);
    RESET ROLE;
  END LOOP;
END $qa$;
