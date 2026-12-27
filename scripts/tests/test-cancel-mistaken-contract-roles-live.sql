-- Chỉ qua test-env:thu-sql trên TEST DEMO, mọi quyền tạm chỉ trên toà QA vừa tạo, toàn bộ giao dịch tự lùi.
SET LOCAL statement_timeout='120s';
DO $acl$
DECLARE
  org constant uuid:='dddd0000-0000-4000-8000-000000000001';
  owner_qa uuid; staff_qa uuid[]; acting uuid; other_qa uuid; member_qa uuid;
  qa_building uuid:=gen_random_uuid(); bscope uuid; key_qa text; overr uuid;
  room_qa uuid; customer_qa uuid; answer_qa jsonb; contract_qa uuid; bill_qa uuid; stamp timestamptz;
  today_qa date:=public.org_today_v1(org); test_late boolean; i int;
  collector_qa uuid; book_qa uuid; collection_qa uuid; before_sum numeric; posted_sum numeric; final_sum numeric;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS(SELECT FROM public.organizations WHERE id=org AND is_demo)
    THEN RAISE EXCEPTION 'Chỉ chạy trên TEST DEMO'; END IF;
  SELECT m.user_id INTO STRICT owner_qa FROM public.organization_memberships m JOIN auth.users u ON u.id=m.user_id
    WHERE m.organization_id=org AND m.status='ACTIVE' AND m.member_type='OWNER' AND u.email='demo.chunha@username.ihomecrm.local';
  SELECT array_agg(m.user_id ORDER BY u.email) INTO staff_qa FROM public.organization_memberships m JOIN auth.users u ON u.id=m.user_id
    WHERE m.organization_id=org AND m.status='ACTIVE' AND u.email IN ('demo.quanly@username.ihomecrm.local','demo.quanly2@username.ihomecrm.local')
      AND NOT app_private.ie_actor_is_company_owner_v1(org,m.user_id);
  IF cardinality(staff_qa) IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Thiếu một trong hai nick quản lý DEMO'; END IF;
  INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward,street_address)
    VALUES(qa_building,org,owner_qa,'QA lập nhầm '||qa_building,'Hồ Chí Minh','','Phường kiểm thử','123 Kiểm thử');
  SELECT id INTO bscope FROM public.authorization_scopes WHERE organization_id=org AND scope_type='BUILDING' AND building_id=qa_building LIMIT 1;
  IF bscope IS NULL THEN
    INSERT INTO public.authorization_scopes(id,organization_id,scope_type,building_id) VALUES(gen_random_uuid(),org,'BUILDING',qa_building)
      RETURNING id INTO bscope;
  END IF;
  FOREACH acting IN ARRAY staff_qa LOOP
    SELECT id INTO STRICT member_qa FROM public.organization_memberships WHERE organization_id=org AND user_id=acting AND status='ACTIVE';
    FOREACH key_qa IN ARRAY ARRAY['buildings.view','contracts.create','contracts.view','thu_tien.collect','invoices.cancel','invoices.delete'] LOOP
      SELECT id INTO overr FROM public.member_permission_overrides
        WHERE organization_id=org AND membership_id=member_qa AND permission_key=key_qa AND scope_mode='SCOPED'
          AND effect=CASE WHEN key_qa LIKE 'invoices.%' THEN 'DENY' ELSE 'ALLOW' END AND revoked_at IS NULL;
      IF overr IS NULL THEN
        overr:=gen_random_uuid();
        INSERT INTO public.member_permission_overrides(id,organization_id,membership_id,permission_key,effect,reason,scope_mode)
        VALUES(overr,org,member_qa,key_qa,CASE WHEN key_qa LIKE 'invoices.%' THEN 'DENY' ELSE 'ALLOW' END,
            'QA kiểm quyền riêng trên toà vừa tạo trong giao dịch tự lùi','SCOPED');
      END IF;
      INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id) VALUES(org,overr,bscope);
    END LOOP;
  END LOOP;
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  -- 5. Người lập tự thu qua V5. 6. Quản lý khác thu, chỉ chủ được huỷ thay.
  FOR i IN 1..6 LOOP
    test_late:=i=4;
    acting:=CASE WHEN i=3 THEN owner_qa WHEN i=2 THEN staff_qa[2] ELSE staff_qa[1] END;
    other_qa:=CASE WHEN acting=staff_qa[1] THEN staff_qa[2] ELSE staff_qa[1] END;
    room_qa:=gen_random_uuid(); customer_qa:=gen_random_uuid();
    INSERT INTO public.rooms(id,building_id,organization_id,name,rent_price,deposit_amount,status)
      VALUES(room_qa,qa_building,org,'QA-'||i,2800000,0,'AVAILABLE');
    INSERT INTO public.customers(id,organization_id,user_id,full_name,phone)
      VALUES(customer_qa,org,owner_qa,'Khách thử','09'||lpad(floor(random()*100000000)::text,8,'0'));
    PERFORM set_config('request.jwt.claim.sub',acting::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',acting,'role','authenticated')::text,true);
    SET LOCAL ROLE authenticated;
    answer_qa:=public.create_contract_v2(jsonb_build_object('contract',jsonb_build_object(
       'room_id',room_qa,'signed_date',today_qa,'start_date',today_qa,'end_date',today_qa+90,
       'start_billing_date',today_qa,'end_billing_date',today_qa+5,'rent_price',2800000,'total_deposit',CASE WHEN i>=5 THEN 2800000 ELSE 0 END,
       'deposit_debt_mode',CASE WHEN i>=5 THEN 'FIRST_INVOICE' END,'payment_cycle','MONTHLY'),
       'customers',jsonb_build_array(jsonb_build_object('customer_id',customer_qa,'is_representative',true)),'services','[]'::jsonb,
       'first_invoice',jsonb_build_object('items',CASE WHEN i>=5 THEN
         '[{"type":"OTHER","accounting_class":"DEPOSIT","description":"Cọc","unit_price":2800000,"quantity":1}]'::jsonb
         ELSE '[{"type":"RENT","accounting_class":"REVENUE","description":"Tiền phòng","unit_price":2800000,"quantity":1}]'::jsonb END)),
       gen_random_uuid()::text);
    RESET ROLE;
    contract_qa:=(answer_qa#>>'{contract,id}')::uuid;
    bill_qa:=(answer_qa#>>'{invoice,id}')::uuid;
    IF i=1 THEN
      UPDATE public.invoices SET issue_date=today_qa-2,due_date=today_qa-1,status='OVERDUE'
        WHERE id=bill_qa AND organization_id=org AND contract_id=contract_qa AND paid_amount=0;
      IF NOT FOUND THEN RAISE EXCEPTION 'Thiếu tờ quá hạn của người lập'; END IF;
    END IF;
    IF test_late THEN
      INSERT INTO app_private.canonical_write_operations
        (organization_id,operation,subject_scope,actor_id,idempotency_key,payload_hash,subject_id,response_payload,created_at,completed_at)
      SELECT organization_id,operation,subject_scope,actor_id,gen_random_uuid()::text,payload_hash,subject_id,response_payload,
        now()-interval '25 hours',now()-interval '25 hours'
      FROM app_private.canonical_write_operations
        WHERE organization_id=org AND operation='contract.create.v2' AND subject_id=contract_qa;
      IF NOT FOUND THEN RAISE EXCEPTION 'Thiếu nhật ký lập hợp đồng'; END IF;
      UPDATE public.contracts SET created_at=now() WHERE id=contract_qa;
    END IF;
    IF i>=5 THEN
      collector_qa:=CASE WHEN i=5 THEN acting ELSE other_qa END;
      SELECT id INTO STRICT member_qa FROM public.organization_memberships
        WHERE organization_id=org AND user_id=collector_qa AND status='ACTIVE';
      SELECT a.id INTO STRICT book_qa FROM public.accounts a
        WHERE a.organization_id=org AND a.deleted_at IS NULL AND a.stopped_at IS NULL AND NOT a.is_virtual
        ORDER BY app_private.ie_has_cashbook_possession_v1(org,a.id,member_qa) DESC NULLS LAST,
          a.is_default DESC NULLS LAST,a.id LIMIT 1;
      IF NOT coalesce(app_private.ie_has_cashbook_possession_v1(org,book_qa,member_qa),false) THEN
        INSERT INTO public.cashbook_possession_bindings(organization_id,cashbook_id,membership_id,possession_kind,valid_from,granted_by,reason)
          VALUES(org,book_qa,member_qa,'KNOWER',now()-interval '1 day',owner_qa,'QA tự thu cọc và huỷ trong giao dịch tự lùi');
      END IF;
      UPDATE public.buildings SET default_account_id_tk=book_qa WHERE id=qa_building;
      SELECT coalesce(sum(l.signed_amount),0) INTO before_sum FROM public.income_expense_posting_lines l
        WHERE l.organization_id=org AND l.account_id=book_qa;
      PERFORM set_config('request.jwt.claim.sub',collector_qa::text,true);
      PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',collector_qa,'role','authenticated')::text,true);
      SET LOCAL ROLE authenticated;
      PERFORM public.record_invoice_collection_v5(bill_qa,today_qa,jsonb_build_array(jsonb_build_object(
        'payment_method','TK','gross_amount',2800000,'account_id',book_qa)),
        'REJECT',false,'Thu cọc hợp đồng thử',NULL,0,gen_random_uuid()::text);
      RESET ROLE;
      SELECT pc.id INTO STRICT collection_qa FROM public.invoice_payment_collections pc
        JOIN public.invoice_payment_tenders t ON t.collection_id=pc.id
        JOIN public.income_expenses v ON v.id=t.voucher_id
        WHERE pc.invoice_id=bill_qa AND pc.status='ACTIVE' AND pc.actor_id=collector_qa AND v.user_id=owner_qa;
      SELECT coalesce(sum(l.signed_amount),0) INTO posted_sum FROM public.income_expense_posting_lines l
        WHERE l.organization_id=org AND l.account_id=book_qa;
      IF posted_sum-before_sum<>2800000 THEN RAISE EXCEPTION 'Sai số vào sổ sau thu cọc'; END IF;
    END IF;
    SELECT updated_at INTO STRICT stamp FROM public.contracts WHERE id=contract_qa;
    PERFORM set_config('request.jwt.claim.sub',other_qa::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',other_qa,'role','authenticated')::text,true);
    SET LOCAL ROLE authenticated;
    BEGIN
      PERFORM public.cancel_mistaken_contract_v1(contract_qa,stamp,'Khác người lập',gen_random_uuid()::text,false);
      RAISE EXCEPTION 'Người khác huỷ được';
    EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
    PERFORM set_config('request.jwt.claim.sub',acting::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',acting,'role','authenticated')::text,true);
    IF acting<>owner_qa THEN
      BEGIN
        PERFORM public.cancel_invoice_with_credit_v1(bill_qa,gen_random_uuid()::text);
        RAISE EXCEPTION 'Lọt đường huỷ trực tiếp hoá đơn';
      EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;
    END IF;
    IF i=6 THEN
      BEGIN
        PERFORM public.cancel_mistaken_contract_v1(contract_qa,stamp,'Người khác đã thu',gen_random_uuid()::text,false);
        RAISE EXCEPTION 'Người lập huỷ được cọc của người khác';
      EXCEPTION WHEN SQLSTATE '55000' THEN IF SQLERRM NOT LIKE '%do người khác thu%' THEN RAISE; END IF; END;
      PERFORM set_config('request.jwt.claim.sub',owner_qa::text,true);
      PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',owner_qa,'role','authenticated')::text,true);
    END IF;
    IF test_late THEN
      BEGIN
        PERFORM public.cancel_mistaken_contract_v1(contract_qa,stamp,'Quá hạn',gen_random_uuid()::text,false);
        RAISE EXCEPTION 'Người lập tự huỷ sau 25 giờ';
      EXCEPTION WHEN SQLSTATE '42501' THEN IF SQLERRM NOT LIKE 'Quá 24 giờ%' THEN RAISE; END IF; END;
      PERFORM set_config('request.jwt.claim.sub',owner_qa::text,true);
      PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',owner_qa,'role','authenticated')::text,true);
    END IF;
    answer_qa:=public.cancel_mistaken_contract_v1(contract_qa,stamp,'Huỷ sau khi kiểm',gen_random_uuid()::text,false);
    RESET ROLE;
    IF i>=5 THEN
      SELECT coalesce(sum(l.signed_amount),0) INTO final_sum FROM public.income_expense_posting_lines l
        WHERE l.organization_id=org AND l.account_id=book_qa;
      IF final_sum<>before_sum OR NOT EXISTS(SELECT FROM public.invoice_payment_collections
        WHERE id=collection_qa AND status='REVERSED') THEN RAISE EXCEPTION 'Chưa hoàn tác đủ cọc V5 ca %',i; END IF;
    END IF;
    IF (answer_qa->>'cancelled')::boolean IS DISTINCT FROM true
       OR NOT EXISTS(SELECT FROM public.contracts WHERE id=contract_qa AND deleted_at IS NOT NULL AND status='ACTIVE' AND user_id=owner_qa)
       OR NOT EXISTS(SELECT FROM public.invoices WHERE id=bill_qa AND status='CANCELLED')
       OR NOT EXISTS(SELECT FROM public.rooms WHERE id=room_qa AND status='AVAILABLE') THEN RAISE EXCEPTION 'Sai kết quả kiểm quyền lần %',i; END IF;
  END LOOP;
  SET CONSTRAINTS ALL IMMEDIATE;
END $acl$;
