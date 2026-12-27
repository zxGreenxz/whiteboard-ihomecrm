-- Sau khi ghép migration, chạy trong giao dịch tự hoàn tác của npm run test-env:thu-sql.
SET LOCAL statement_timeout='90s';
DO $test_renewal_rent$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  dep constant numeric := 4500000;
  actor uuid; building uuid; account uuid; today date := public.org_today_v1(org);
  effective date := (date_trunc('month',today) + interval '1 month')::date;
  room uuid := gen_random_uuid(); customer uuid := gen_random_uuid(); contract uuid; response jsonb;
  updated timestamptz; request uuid := gen_random_uuid(); period text; expected numeric; quoted numeric; billed uuid;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = org AND is_demo) THEN
    RAISE EXCEPTION 'Chỉ dành cho công ty DEMO trên TEST';
  END IF;
  SELECT m.user_id INTO STRICT actor FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
  WHERE m.organization_id = org AND m.member_type = 'OWNER' AND m.status = 'ACTIVE' AND u.email = 'demo.chunha@username.ihomecrm.local';
  SELECT id INTO STRICT building FROM public.buildings
  WHERE organization_id = org AND user_id = actor AND deleted_at IS NULL AND NOT coalesce(is_virtual, false) ORDER BY id LIMIT 1;
  SELECT id INTO STRICT account FROM public.accounts
  WHERE organization_id = org AND deleted_at IS NULL AND NOT coalesce(is_virtual, false) ORDER BY is_default DESC NULLS LAST, id LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub', actor::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', actor, 'role', 'authenticated')::text, true);


  INSERT INTO public.rooms(id, building_id, organization_id, name, rent_price, deposit_amount, status)
  VALUES (room, building, org, 'QA-rent-' || left(room::text, 8), 4500000, dep, 'AVAILABLE');
  INSERT INTO public.customers(id, organization_id, user_id, full_name, phone)
  VALUES (customer, org, actor, 'Khách gia hạn QA', '09' || lpad(floor(random()*100000000)::text, 8, '0'));
  SET LOCAL ROLE authenticated;
  response := public.create_contract_v2(jsonb_build_object(
    'contract', jsonb_build_object('room_id', room, 'signed_date', today-40, 'start_date', today-40, 'end_date', effective-1,
      'rent_price', 4500000, 'total_deposit', dep, 'payment_cycle', 'MONTHLY'),
    'customers', jsonb_build_array(jsonb_build_object('customer_id', customer, 'is_representative', true)), 'services', '[]'::jsonb,
    'deposit_receipts', jsonb_build_array(jsonb_build_object('account_id', account, 'received_date', today-40, 'amount', dep,
      'attachments', '[]'::jsonb))),gen_random_uuid()::text);
  contract := (response->'contract'->>'id')::uuid;
  SELECT c.updated_at INTO STRICT updated FROM public.contracts c WHERE c.id=contract;
  FOR i IN 1..2 LOOP
    PERFORM public.renew_contract_with_notice_v2(org,contract,updated,effective+180,'KEEP',request,4700000,dep,
      'Khách đồng ý điều chỉnh giá khi gia hạn',NULL,effective,to_char(effective,'YYYY-MM'));
  END LOOP;
  IF (SELECT count(*) FROM public.contract_extensions e WHERE e.contract_id=contract AND e.old_rent_price=4500000)<>1
     OR (SELECT c.rent_price FROM public.contracts c WHERE c.id=contract) IS DISTINCT FROM 4700000 THEN
    RAISE EXCEPTION 'Giá hoặc số lần gia hạn sai';
  END IF;
  BEGIN
    PERFORM public.renew_contract_with_notice_v2(org,contract,updated,effective+180,'KEEP',request,4700000,dep,
      'Khách đồng ý điều chỉnh giá khi gia hạn',NULL,effective+1,to_char(effective,'YYYY-MM'));
    RAISE EXCEPTION 'Đổi ngày cùng mã phải bị từ chối';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  FOR period,expected IN VALUES (to_char(today,'YYYY-MM'),4500000),(to_char(effective,'YYYY-MM'),4700000) LOOP
    SELECT coalesce((public.room_transfer_invoice_rents_v1(building,period)->>contract::text)::numeric,
      (public.contract_rents_for_month_v1(building,period)->>contract::text)::numeric,c.rent_price)
      INTO STRICT quoted FROM public.contracts c WHERE c.id=contract;
    IF quoted IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Giá sai ở kỳ %',period; END IF;
    response:=public.create_invoice_v1(p_contract_id=>contract,p_building_id=>building,p_room_id=>room,
      p_billing_month=>period,p_issue_date=>today,p_due_date=>today+5,p_kind=>'MONTHLY',
      p_subtotal=>quoted,p_discount_amount=>0,p_total_amount=>quoted,p_previous_debt=>0,
      p_items=>jsonb_build_array(jsonb_build_object('type','RENT','accounting_class','REVENUE','description','Tiền phòng QA',
        'quantity',1,'coefficient',1,'unit_price',quoted,'amount',quoted,'sort_order',1)),p_idempotency_key=>gen_random_uuid()::text);
    billed:=(response->>'invoice_id')::uuid;
    IF NOT EXISTS(SELECT 1 FROM public.invoice_items i WHERE i.invoice_id=billed AND i.type='RENT' AND i.amount=expected) THEN
      RAISE EXCEPTION 'Tờ đã ghi khác giá kỳ %',period;
    END IF;
  END LOOP;
  RESET ROLE;
END $test_renewal_rent$;
