-- CI truyền đúng tổ chức, chủ sở hữu, tòa và sổ đã tạo cho lượt này; loopback hỗ trợ seed ba hành trình.
-- Dùng cùng một hóa đơn để phân biệt thu tiền phòng và thu đến phần cọc.
DO $test$
DECLARE
  org uuid; actor uuid; member_id uuid; building uuid; book uuid; scope_id uuid;
  room uuid := gen_random_uuid(); customer uuid := gen_random_uuid(); denied uuid;
  contract uuid; invoice uuid; result jsonb; test_day date;
  rent constant numeric := 200000; deposit constant numeric := 100000;
  receipt_key text := gen_random_uuid()::text;
  fixture jsonb := nullif(current_setting('test_env.deposit_invoice_fixture',true),'')::jsonb;
  loopback boolean := current_database() LIKE 'exit_journeys_%' AND inet_server_addr() <<= inet '127.0.0.0/8';
BEGIN
  IF fixture IS NOT NULL AND (to_regclass('test_env.danh_dau') IS NOT NULL OR loopback) THEN
    SELECT o.id INTO STRICT org FROM public.organizations o WHERE o.id=(fixture->>'org')::uuid
      AND o.is_demo AND o.status='ACTIVE' AND o.slug='ci-finance-'||o.id AND o.created_by=(fixture->>'owner')::uuid;
  ELSIF fixture IS NULL AND loopback AND to_regclass('test_env.danh_dau') IS NULL THEN
    SELECT id INTO STRICT org FROM public.organizations WHERE is_demo AND slug='loopback-'||id;
  ELSE
    RAISE EXCEPTION 'Cần tổ chức tài chính do lượt TEST cấp hoặc database hành trình loopback';
  END IF;
  SELECT m.user_id,m.id INTO STRICT actor,member_id FROM public.organization_memberships m
    WHERE m.organization_id=org AND m.member_type='OWNER' AND m.status='ACTIVE'
      AND (fixture IS NULL OR m.user_id=(fixture->>'owner')::uuid) ORDER BY m.activated_at,m.id LIMIT 1;
  SELECT b.id INTO STRICT building FROM public.buildings b WHERE b.organization_id=org
    AND b.user_id=actor AND NOT b.is_virtual AND b.deleted_at IS NULL
    AND (fixture IS NULL OR b.id=(fixture->>'building')::uuid) ORDER BY b.id LIMIT 1;
  SELECT a.id INTO STRICT book FROM public.accounts a JOIN public.cashbook_possession_bindings p
    ON p.cashbook_id=a.id AND p.organization_id=a.organization_id AND p.membership_id=member_id
    WHERE a.organization_id=org AND a.deleted_at IS NULL AND NOT a.is_virtual AND p.possession_kind='CUSTODIAN'
      AND p.valid_from<=now() AND (p.valid_to IS NULL OR p.valid_to>now())
      AND (fixture IS NULL OR (a.id=(fixture->>'book')::uuid AND a.user_id=actor)) ORDER BY a.is_default DESC NULLS LAST,a.id LIMIT 1;
  IF fixture IS NULL AND loopback THEN
    -- Seed ba hành trình chỉ cần hạng mục cọc. Bổ sung loại thu còn thiếu trong giao dịch thử.
    INSERT INTO public.income_expense_types(organization_id,user_id,name,type,is_deposit)
      SELECT org,actor,'Thu tiền hóa đơn','income',false WHERE NOT EXISTS(
        SELECT FROM public.income_expense_types t WHERE t.organization_id=org AND lower(t.type)='income' AND NOT t.is_deposit);
  END IF;
  UPDATE public.buildings SET default_account_id_tk=book WHERE id=building;
  test_day := public.org_today_v1(org);
  INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount,status)
    VALUES (room,org,building,'QA quyền cọc '||room,rent,deposit,'AVAILABLE');
  INSERT INTO public.customers(id,organization_id,user_id,full_name,phone)
    VALUES (customer,org,actor,'Khách thử quyền lập phiếu','09'||lpad(floor(random()*100000000)::text,8,'0'));
  PERFORM set_config('request.jwt.claim.sub', actor::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',actor,'role','authenticated')::text,true);
  SET LOCAL ROLE authenticated;
  result := public.create_contract_v2(jsonb_build_object(
    'contract',jsonb_build_object('room_id',room,'signed_date',test_day,'start_date',test_day,'end_date',test_day+100,
      'rent_price',rent,'total_deposit',deposit,'payment_cycle','MONTHLY','deposit_debt_mode','FIRST_INVOICE'),
    'customers',jsonb_build_array(jsonb_build_object('customer_id',customer,'is_representative',true)),
    'services','[]'::jsonb,'deposit_receipts','[]'::jsonb,'first_invoice',jsonb_build_object('items',jsonb_build_array(
      jsonb_build_object('type','RENT','accounting_class','REVENUE','description','Tiền phòng','unit_price',rent,'quantity',1),
      jsonb_build_object('type','OTHER','accounting_class','DEPOSIT','description','Tiền cọc','unit_price',deposit,'quantity',1)))),
    gen_random_uuid()::text);
  contract := (result->'contract'->>'id')::uuid;
  invoice := (result->'invoice'->>'id')::uuid;
  IF invoice IS NULL OR contract IS NULL OR (result->'invoice'->>'total_amount')::numeric IS DISTINCT FROM rent+deposit THEN
    RAISE EXCEPTION 'Fixture phải có đúng cả tiền phòng và cọc chưa thu';
  END IF;
  IF EXISTS(SELECT FROM public.invoices i WHERE i.id=invoice AND i.status='DRAFT') THEN
    PERFORM public.bulk_approve_invoices_v1(ARRAY[invoice]);
  END IF;
  RESET ROLE;
  SELECT s.id INTO STRICT scope_id FROM public.authorization_scopes s
    WHERE s.organization_id=org AND s.building_id=building AND s.scope_type='BUILDING';
  INSERT INTO public.member_permission_overrides(organization_id,membership_id,permission_key,effect,reason,scope_mode)
    VALUES(org,member_id,'income_expenses.create','DENY','QA phạm vi cọc','SCOPED') RETURNING id INTO denied;
  INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id) VALUES(org,denied,scope_id);
  SET LOCAL ROLE authenticated;
  IF public.can_create_deposit_income_v1(org,building,book) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Khoản cọc cần bị từ chối'; END IF;
  BEGIN
    PERFORM public.record_invoice_collection_v5(invoice,test_day,jsonb_build_array(
      jsonb_build_object('payment_method','TK','gross_amount',rent+deposit,'account_id',book)),
      'REJECT',false,NULL,NULL,0,receipt_key);
    RAISE EXCEPTION 'Đã cho thu cả cọc khi thiếu quyền lập phiếu';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Không có quyền lập phiếu thu cọc tại tòa này' THEN RAISE; END IF;
  END;
  RESET ROLE;
  IF (SELECT i.paid_amount FROM public.invoices i WHERE i.id=invoice) IS DISTINCT FROM 0::numeric
    OR EXISTS(SELECT FROM public.invoice_payment_collections c WHERE c.invoice_id=invoice)
    OR EXISTS(SELECT FROM public.income_expenses v WHERE v.invoice_id=invoice)
    THEN RAISE EXCEPTION 'Lần thu bị từ chối phải rollback toàn bộ phiếu và số đã thu'; END IF;
  SET LOCAL ROLE authenticated;
  PERFORM public.record_invoice_collection_v5(invoice,test_day,jsonb_build_array(
    jsonb_build_object('payment_method','TK','gross_amount',rent,'account_id',book)),
    'REJECT',false,NULL,NULL,0,gen_random_uuid()::text);
  RESET ROLE;
  IF (SELECT i.paid_amount FROM public.invoices i WHERE i.id=invoice) IS DISTINCT FROM rent
    OR public.contract_deposit_paid_derived(contract) IS DISTINCT FROM 0::numeric
    THEN RAISE EXCEPTION 'Thiếu quyền thu cọc vẫn thu được đúng phần tiền phòng'; END IF;
  UPDATE public.member_permission_overrides SET revoked_at=clock_timestamp() WHERE id=denied;
  SET LOCAL ROLE authenticated;
  IF public.can_create_deposit_income_v1(org,building,book) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Fixture chưa được lập phiếu sau khi gỡ từ chối'; END IF;
  PERFORM public.record_invoice_collection_v5(invoice,test_day,jsonb_build_array(
    jsonb_build_object('payment_method','TK','gross_amount',deposit,'account_id',book)),
    'REJECT',false,NULL,NULL,rent,receipt_key);
  RESET ROLE;
  IF (SELECT i.paid_amount FROM public.invoices i WHERE i.id=invoice AND i.status='PAID') IS DISTINCT FROM rent+deposit
    OR public.contract_deposit_paid_derived(contract) IS DISTINCT FROM deposit
    OR (SELECT count(*) FROM public.invoice_payment_collections c WHERE c.invoice_id=invoice)<>2
    THEN RAISE EXCEPTION 'Hai lượt thu hợp lệ phải tất toán hóa đơn và hạch toán cọc đúng một lần'; END IF;
  RAISE NOTICE 'Đạt: từ chối cả lần thu có cọc, chỉ thu tiền phòng, thu nốt cọc khi đủ quyền và đối soát sổ.';
END
$test$;
