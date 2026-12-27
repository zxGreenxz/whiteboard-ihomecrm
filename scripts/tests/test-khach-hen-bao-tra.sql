-- TEST DEMO only, npm run test-env:thu-sql -- <file>. Không dùng --ghi.
-- Fixture lấy từ scripts/tests/test-pass-deposit-notice.sql, chỉ dựng một phòng thử.
SET LOCAL statement_timeout = '100s';
SET LOCAL lock_timeout = '5s';
DO $probe$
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
  variant text; actual_date date; active_count integer; hold_count integer; conflicts integer; err text;
  stage text:='setup'; direction integer; diag text;
BEGIN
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
    move_in:=today+14;
    room := gen_random_uuid(); old_customer := gen_random_uuid(); new_customer := gen_random_uuid();
    INSERT INTO public.rooms(id, building_id, organization_id, name, rent_price, deposit_amount, status)
    VALUES (room, building, org, 'QA-pass-' || 'KH04' || '-' || left(room::text, 8), 2000000, old_deposit, 'AVAILABLE');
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
    receipt_key:='qa-kh04-'||room;
    testrow:=jsonb_build_object('type','INCOME','name','QA cọc sang phòng','room_id',room,'building_id',building,'contract_id',null,
      'account_id',account,'payer_name',null,'voucher_date',today-1,'business_result_accounting',false,'repeat_cycle','NONE','attachments','[]'::jsonb);
    SELECT jsonb_build_array(jsonb_build_object('income_expense_type_id',id,'quantity',1,'unit_price',old_deposit,
       'start_date',date_trunc('month',today)::date,'end_date',date_trunc('month',today)::date))
      INTO STRICT items FROM public.income_expense_types WHERE organization_id=org AND type='income' AND is_deposit AND archived_at IS NULL AND NOT coalesce(system_only,false) LIMIT 1;
    terms:=jsonb_build_object('channel','finance','expected_hold',NULL,'hold_until',move_in,'intended_move_in_on',move_in,'topup_due_on',least(move_in,today+2));
    stage:='set-initial';
    PERFORM public.set_contract_move_out_notice_v1(org,old_contract,old_updated_at,move_in-1,'QA initial');
    FOREACH variant IN ARRAY ARRAY['pre_keep','pre_cancel','pre_keep_price','pre_cancel_price'] LOOP
      stage:=variant;
      BEGIN
        SELECT updated_at INTO STRICT old_updated_at FROM public.contracts WHERE id=old_contract AND expected_move_out_date=move_in-1;
        PERFORM public.renew_contract_with_notice_v1(org,old_contract,old_updated_at,today+180,CASE WHEN variant LIKE '%keep%' THEN 'KEEP' ELSE 'CANCEL' END,gen_random_uuid(),
          CASE WHEN variant LIKE '%price' THEN 2000000 ELSE NULL END,CASE WHEN variant LIKE '%price' THEN old_deposit ELSE NULL END,'QA renewal','QA renewal');
        SET CONSTRAINTS ALL IMMEDIATE;
        RAISE NOTICE 'KH04 % accepted=true',variant;
        RAISE EXCEPTION 'Reset scenario' USING ERRCODE='P9098';
      EXCEPTION WHEN SQLSTATE 'P9098' THEN NULL;
      END;
    END LOOP;
    stage:='control-early';
    BEGIN
      PERFORM public.create_deposit_income_v1(org,receipt_key,testrow,items,terms||jsonb_build_object('intended_move_in_on',move_in-2));
      RAISE EXCEPTION 'Unexpected receipt before notice date' USING ERRCODE='P9001';
    EXCEPTION WHEN SQLSTATE 'PT409' THEN
      IF SQLERRM NOT LIKE 'Phòng đang thuê.%' THEN RAISE; END IF;
      RAISE NOTICE 'KH04 earlier_arrival_rejected=true';
    END;
    stage:='valid-receipt';
    response:=public.create_deposit_income_v1(org,receipt_key,testrow,items,terms);
    replay:=public.create_deposit_income_v1(org,receipt_key,testrow,items,terms);
    reservation_voucher:=(response->>'id')::uuid;
    IF reservation_voucher IS NULL OR response->>'reservation_id' IS NULL OR replay->>'id' IS DISTINCT FROM response->>'id' THEN RAISE EXCEPTION 'No receipt or duplicated' USING ERRCODE='P9002'; END IF;
    IF (SELECT approval_status FROM public.income_expenses WHERE id=reservation_voucher)='UNAPPROVED' THEN PERFORM public.approve_income_expense_v1(reservation_voucher); END IF;
    RESET ROLE;
    -- Chỉ ép kiểm ràng buộc SAU thao tác, không ép trigger dọn lý do chạy sớm.
    IF NOT EXISTS (SELECT 1 FROM public.income_expenses v JOIN public.reservation_receipts rr ON rr.source_voucher_id=v.id JOIN public.room_reservations r ON r.id=rr.reservation_id JOIN public.room_next_claims n ON n.reservation_id=r.id
        WHERE v.id=reservation_voucher AND v.organization_id=org AND v.room_id=room AND v.approval_status='APPROVED' AND v.contract_id IS NULL
          AND r.status='HOLD' AND r.intended_move_in_on=move_in AND n.status='LIVE') THEN RAISE EXCEPTION 'Missing live receipt' USING ERRCODE='P9003'; END IF;
    RAISE NOTICE 'KH04 valid_arrival_approved=true replay_same=true';
    FOREACH variant IN ARRAY ARRAY['renew_keep','renew_cancel','renew_keep_price','renew_cancel_price','stale','same_day','earlier','postpone','cancel'] LOOP
      stage:=variant;
      BEGIN
        SELECT updated_at INTO STRICT old_updated_at FROM public.contracts WHERE id=old_contract AND expected_move_out_date=move_in-1;
        SET LOCAL ROLE authenticated;
        IF variant LIKE 'renew%' THEN
          PERFORM public.renew_contract_with_notice_v1(org,old_contract,old_updated_at,today+180,CASE WHEN variant LIKE '%keep%' THEN 'KEEP' ELSE 'CANCEL' END,gen_random_uuid(),CASE WHEN variant LIKE '%price' THEN 2000000 ELSE NULL END,CASE WHEN variant LIKE '%price' THEN old_deposit ELSE NULL END,'QA renewal','QA renewal');
        ELSE
          PERFORM public.set_contract_move_out_notice_v1(org,old_contract,
            CASE WHEN variant='stale' THEN old_updated_at-interval '1 day' ELSE old_updated_at END,
            CASE variant WHEN 'cancel' THEN NULL WHEN 'same_day' THEN move_in WHEN 'earlier' THEN move_in-2 ELSE move_in+4 END,'QA change');
        END IF;
        RESET ROLE;
        SET CONSTRAINTS ALL IMMEDIATE;
        IF variant NOT IN ('renew_keep','renew_keep_price','same_day','earlier') THEN
          RAISE EXCEPTION 'Accepted conflicting or stale change' USING ERRCODE='P9004';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM public.contracts c WHERE c.id=old_contract
          AND c.expected_move_out_date=CASE variant WHEN 'same_day' THEN move_in WHEN 'earlier' THEN move_in-2 ELSE move_in-1 END
          AND c.end_date=CASE WHEN variant LIKE 'renew%' THEN today+180 ELSE today+60 END) THEN
          RAISE EXCEPTION 'Bad accepted state' USING ERRCODE='P9005'; END IF;
        RAISE NOTICE 'KH04 % accepted=true checked=true',variant;
        RAISE EXCEPTION 'Reset scenario' USING ERRCODE='P9098';
      EXCEPTION WHEN SQLSTATE 'P9098' THEN NULL;
        WHEN SQLSTATE 'PT409' THEN
          IF variant='stale' THEN
            IF SQLERRM NOT LIKE 'Notice snapshot changed%' THEN RAISE; END IF;
          ELSIF variant NOT IN ('renew_cancel','renew_cancel_price','postpone','cancel') OR SQLERRM NOT LIKE '[NOTICE_PAID_HOLD]%' THEN RAISE;
          END IF;
          RAISE NOTICE 'KH04 % rejected=true checked=true',variant;
      END;
      IF NOT EXISTS (SELECT 1 FROM public.contracts c WHERE c.id=old_contract AND c.expected_move_out_date=move_in-1 AND c.end_date=today+60)
         OR NOT EXISTS (SELECT 1 FROM public.room_next_claims n WHERE n.room_id=room AND n.status='LIVE')
      THEN RAISE EXCEPTION 'Lost contract or hold'; END IF;
    END LOOP;
    RAISE EXCEPTION 'Undo fixture' USING ERRCODE='P9099';
  EXCEPTION WHEN SQLSTATE 'P9099' THEN NULL;
    WHEN OTHERS THEN RAISE EXCEPTION 'KH04 setup failed at % code %',stage,SQLSTATE;
  END;
  IF EXISTS (SELECT 1 FROM public.rooms WHERE id=room) THEN RAISE EXCEPTION 'Fixture not rolled back'; END IF;
  RAISE NOTICE 'KH04 fixture_removed=true';
END $probe$;


-- TEST DEMO only, npm run test-env:thu-sql -- <file>. Không dùng --ghi.
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';
DO $probe$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  actor uuid; b1 uuid; b2 uuid; r1 uuid:=gen_random_uuid(); l1 uuid:=gen_random_uuid();
  ctrl integer; seen integer; n integer; delta integer; stage text:='setup';
  date_local constant text:='2027-01-12T09:30';
BEGIN
  BEGIN
    IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.organizations WHERE id = org AND is_demo
    ) THEN RAISE EXCEPTION 'Requires TEST and DEMO'; END IF;
    SELECT m.user_id INTO STRICT actor
    FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
    WHERE m.organization_id = org AND m.member_type = 'OWNER' AND m.status = 'ACTIVE'
      AND u.email = 'demo.chunha@username.ihomecrm.local';
    SELECT id INTO STRICT b1 FROM public.buildings
      WHERE organization_id = org AND user_id = actor AND deleted_at IS NULL AND NOT coalesce(is_virtual,false) ORDER BY id LIMIT 1;
    SELECT id INTO b2 FROM public.buildings
      WHERE organization_id = org AND user_id = actor AND id<>b1 AND deleted_at IS NULL AND NOT coalesce(is_virtual,false) ORDER BY id LIMIT 1;
    PERFORM set_config('request.jwt.claim.sub', actor::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', actor, 'role','authenticated')::text, true);
    INSERT INTO public.rooms(id, building_id, organization_id, name, rent_price, deposit_amount, status)
    VALUES (r1,b1,org,'QA-KH08-'||left(r1::text,8),2000000,1000000,'AVAILABLE');
    SET LOCAL ROLE authenticated;
    stage:='new';
    INSERT INTO public.leads(id, organization_id,user_id,building_id,room_id,customer_name,phone,source,appointment_date,status) VALUES
      (l1,org,actor,b1,r1,'QA khách hẹn','09'||lpad(floor(random()*100000000)::text,8,'0'),'PHONE',date_local::timestamptz,'B1_LEAD');
    SET CONSTRAINTS ALL IMMEDIATE;
    SELECT count(*),max(extract(epoch from (appointment_date - '2027-01-12T09:30+07:00'::timestamptz))/60)::integer INTO ctrl,delta
      FROM public.leads WHERE id=l1 AND deleted_at IS NULL AND room_id=r1 AND building_id=b1 AND status='B1_LEAD';
    IF ctrl<>1 THEN RAISE EXCEPTION 'Invalid control'; END IF;
    RAISE NOTICE 'KH07 DB_session_local_vs_UTC_plus7_minutes=%',delta;
    UPDATE public.leads SET appointment_date='2027-01-12T09:30+07:00'::timestamptz WHERE id=l1;
    SELECT max(extract(epoch from (appointment_date - '2027-01-12T09:30+07:00'::timestamptz))/60)::integer INTO delta FROM public.leads WHERE id=l1;
    IF delta IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'Timezone mismatch'; END IF;
    stage:='converted';
    UPDATE public.leads SET status='CONVERTED' WHERE id=l1;
    IF NOT FOUND OR public.get_lead_deposit_income_v1(org,l1) IS NOT NULL THEN RAISE EXCEPTION 'Consultation must not create receipt'; END IF;
    stage:='building';
    IF b2 IS NULL THEN RAISE EXCEPTION 'Requires 2 buildings'; END IF;
    UPDATE public.leads SET building_id=b2, room_id=NULL WHERE id=l1;
    IF NOT FOUND THEN RAISE EXCEPTION 'Valid lead denied'; END IF;
    UPDATE public.leads SET building_id=b1, room_id=r1 WHERE id=l1;
    IF NOT FOUND THEN RAISE EXCEPTION 'Valid lead denied'; END IF;
    BEGIN
      UPDATE public.leads SET building_id=b2, room_id=r1 WHERE id=l1;
      RAISE EXCEPTION 'Wrong building accepted';
    EXCEPTION WHEN SQLSTATE '22023' THEN
      IF SQLERRM NOT LIKE 'Căn hộ không còn thuộc%' THEN RAISE; END IF;
    END;
    stage:='delete';
    UPDATE public.leads SET deleted_at=now() WHERE id=l1 AND deleted_at IS NULL;
    IF NOT FOUND OR EXISTS (SELECT 1 FROM public.leads WHERE id=l1 AND deleted_at IS NULL) THEN RAISE EXCEPTION 'Delete failed'; END IF;
    UPDATE public.leads SET notes='QA' WHERE id=l1;
    IF FOUND THEN RAISE EXCEPTION 'Deleted lead editable'; END IF;
    RAISE NOTICE 'KH05-08 assertions=passed';
    RESET ROLE;
    RAISE EXCEPTION 'Undo fixture' USING ERRCODE='P9099';
  EXCEPTION WHEN SQLSTATE 'P9099' THEN NULL;
    WHEN OTHERS THEN RAISE EXCEPTION 'KH05-08 stage=% code=%',stage,SQLSTATE;
  END;
  IF EXISTS (SELECT 1 FROM public.rooms WHERE id=r1) OR EXISTS (SELECT 1 FROM public.leads WHERE id=l1) THEN RAISE EXCEPTION 'Fixture not rolled back'; END IF;
  RAISE NOTICE 'KH05-08 fixture_removed=true';
END $probe$;

-- KH-04 chiều sửa lịch B. Chỉ chạy trên TEST DEMO có hoàn tác.
DO $khb$
DECLARE
  org constant uuid:='dddd0000-0000-4000-8000-000000000001';
  actor uuid; building uuid; account uuid; room uuid:=gen_random_uuid(); customer uuid:=gen_random_uuid();
  today date:=public.org_today_v1(org); departure date:=today+13; original date:=today+14;
  contract_a uuid; revision_a timestamptz; hold uuid; rev bigint; voucher uuid;
  payload jsonb; items jsonb; terms jsonb; result jsonb; again jsonb; changes jsonb;
  stage text:='setup'; dest date; req text;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM test_env.danh_dau)
     OR NOT EXISTS(SELECT 1 FROM public.organizations WHERE id=org AND is_demo)
    THEN RAISE EXCEPTION 'Requires TEST DEMO'; END IF;
  BEGIN
    SELECT m.user_id INTO STRICT actor FROM public.organization_memberships m JOIN auth.users u ON u.id=m.user_id
      WHERE m.organization_id=org AND m.member_type='OWNER' AND m.status='ACTIVE'
        AND u.email='demo.chunha@username.ihomecrm.local';
    SELECT id INTO STRICT building FROM public.buildings WHERE organization_id=org AND user_id=actor
      AND deleted_at IS NULL AND NOT coalesce(is_virtual,false) ORDER BY id LIMIT 1;
    SELECT id INTO STRICT account FROM public.accounts WHERE organization_id=org AND deleted_at IS NULL
      AND NOT coalesce(is_virtual,false) ORDER BY is_default DESC NULLS LAST,id LIMIT 1;
    INSERT INTO public.authorization_scopes(organization_id,scope_type,building_id)
      VALUES(org,'BUILDING',building) ON CONFLICT DO NOTHING;
    WITH demo_role AS (
      INSERT INTO public.organization_roles(organization_id,name,is_system,status)
        VALUES(org,'QA arrival '||gen_random_uuid(),false,'ACTIVE') RETURNING id
    ), permissions AS (
      INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
        SELECT org,r.id,k,'ALLOW' FROM demo_role r
        CROSS JOIN unnest(ARRAY['income_expenses.create','income_expenses.restricted_create','income_expenses.approve','deposits.view','deposits.edit','deposits.create']) k
    ), binding AS (
      INSERT INTO public.role_bindings(organization_id,membership_id,role_id,valid_from)
        SELECT org,(SELECT m.id FROM public.organization_memberships m
          WHERE m.organization_id=org AND m.user_id=actor AND m.status='ACTIVE'),r.id,now() FROM demo_role r RETURNING id
    )
    INSERT INTO public.role_binding_scopes(organization_id,role_binding_id,scope_id)
      SELECT org,b.id,s.id FROM binding b CROSS JOIN public.authorization_scopes s
      WHERE s.organization_id=org AND s.scope_type='BUILDING' AND s.building_id=building;
    PERFORM set_config('request.jwt.claim.sub',actor::text,true),
      set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
    INSERT INTO public.rooms(id,building_id,organization_id,name,rent_price,deposit_amount,status)
      VALUES(room,building,org,'QA-B-'||left(room::text,8),2000000,1000000,'AVAILABLE');
    INSERT INTO public.customers(id,organization_id,user_id,full_name,phone)
      VALUES(customer,org,actor,'QA A','09'||lpad(floor(random()*100000000)::text,8,'0'));
    SET LOCAL ROLE authenticated;
    SELECT jsonb_build_array(jsonb_build_object('income_expense_type_id',id,'quantity',1,'unit_price',1000000,
      'start_date',date_trunc('month',today)::date,'end_date',date_trunc('month',today)::date))
      INTO STRICT items FROM public.income_expense_types WHERE organization_id=org AND type='income'
        AND is_deposit AND archived_at IS NULL AND NOT coalesce(system_only,false) LIMIT 1;
    payload:=jsonb_build_object('type','INCOME','name','QA B','room_id',room,'building_id',building,'contract_id',null,
      'account_id',account,'payer_name',null,'voucher_date',today-1,'business_result_accounting',false,'repeat_cycle','NONE','attachments','[]'::jsonb);
    terms:=jsonb_build_object('channel','finance','expected_hold',NULL,'hold_until',original,'intended_move_in_on',original,'topup_due_on',today+2);

    stage:='vacant';
    BEGIN
      result:=public.create_deposit_income_v1(org,'qa-khb-'||room,payload,items,terms);
      hold:=(result->>'reservation_id')::uuid;
      RESET ROLE;
      SELECT revision INTO STRICT rev FROM public.room_reservations WHERE id=hold;
      SET LOCAL ROLE authenticated;
      result:=public.update_room_reservation_v1(org,hold,rev,gen_random_uuid()::text,'UPDATE','{"intended_move_in_on":null}',NULL);
      IF result->>'intended_move_in_on' IS NOT NULL OR (result->>'revision')::bigint IS DISTINCT FROM rev+1 THEN RAISE EXCEPTION 'bad vacant'; END IF;
      SET CONSTRAINTS ALL IMMEDIATE;
      RAISE SQLSTATE 'ZA001';
    EXCEPTION WHEN SQLSTATE 'ZA001' THEN RAISE NOTICE 'KH-B vacant clear_allowed=true'; END;

    stage:='occupy';
    result:=public.create_contract_v2(jsonb_build_object(
      'contract',jsonb_build_object('room_id',room,'signed_date',today-30,'start_date',today-30,'end_date',today+60,
        'rent_price',2000000,'total_deposit',1000000,'payment_cycle','MONTHLY'),
      'customers',jsonb_build_array(jsonb_build_object('customer_id',customer,'is_representative',true)),
      'services','[]'::jsonb,'deposit_receipts',jsonb_build_array(jsonb_build_object('account_id',account,
        'received_date',today,'attachments','[]'::jsonb,'amount',1000000))),gen_random_uuid()::text);
    contract_a:=(result->'contract'->>'id')::uuid;
    SELECT updated_at INTO STRICT revision_a FROM public.contracts WHERE id=contract_a;
    PERFORM public.set_contract_move_out_notice_v1(org,contract_a,revision_a,departure,'QA A');
    stage:='no_receipt';
    BEGIN
      result:=public.create_room_reservation_v1(org,gen_random_uuid()::text,jsonb_build_object(
        'room_id',room,'customer_id',customer,'intended_move_in_on',original,'hold_until',original));
      hold:=(result->>'id')::uuid;
      rev:=(result->>'revision')::bigint;
      result:=public.update_room_reservation_v1(org,hold,rev,gen_random_uuid()::text,'UPDATE','{"intended_move_in_on":null}',NULL);
      IF result->>'intended_move_in_on' IS NOT NULL OR (result->>'revision')::bigint IS DISTINCT FROM rev+1 THEN RAISE EXCEPTION 'bad unpaid'; END IF;
      SET CONSTRAINTS ALL IMMEDIATE;
      RAISE SQLSTATE 'ZA001';
    EXCEPTION WHEN SQLSTATE 'ZA001' THEN RAISE NOTICE 'KH-B no_receipt clear_allowed=true'; END;

    stage:='paid';
    result:=public.create_deposit_income_v1(org,'qa-khb-'||room,payload,items,terms);
    hold:=(result->>'reservation_id')::uuid;
    voucher:=(result->>'id')::uuid;
    IF (SELECT approval_status FROM public.income_expenses WHERE id=voucher)='UNAPPROVED' THEN PERFORM public.approve_income_expense_v1(voucher); END IF;
    RESET ROLE;
    SELECT r.revision INTO STRICT rev FROM public.room_reservations r
      JOIN public.room_next_claims n ON n.reservation_id=r.id AND n.status='LIVE'
      JOIN public.reservation_receipts rr ON rr.reservation_id=r.id
      JOIN public.income_expenses v ON v.id=rr.source_voucher_id AND v.id=voucher
      WHERE r.id=hold AND r.status='HOLD' AND r.organization_id=org AND r.room_id=room AND r.intended_move_in_on=original
        AND v.deleted_at IS NULL AND v.approval_status='APPROVED' AND NOT app_private.reservation_deposit_is_settled_v1(v.id);

    FOREACH stage IN ARRAY ARRAY['before','clear','same_day','after','stale','other_org','notes','unchanged','repair'] LOOP
      BEGIN
        -- Mô phỏng lịch cũ xung đột ngay trên lượt thử, hoàn tác sau từng ca.
        IF stage IN ('notes','unchanged','repair') THEN
          UPDATE public.room_reservations SET intended_move_in_on=departure-1 WHERE id=hold AND organization_id=org;
        END IF;
        dest:=CASE stage WHEN 'same_day' THEN departure WHEN 'repair' THEN departure WHEN 'after' THEN original+1
          WHEN 'clear' THEN NULL ELSE departure-1 END;
        changes:=CASE stage WHEN 'notes' THEN '{"notes":"QA"}'::jsonb
          ELSE jsonb_build_object('hold_until',original+3,'intended_move_in_on',dest) END;
        req:=gen_random_uuid()::text;
        SET LOCAL ROLE authenticated;
        result:=public.update_room_reservation_v1(CASE WHEN stage='other_org' THEN gen_random_uuid() ELSE org END,
          hold,CASE WHEN stage='stale' THEN rev+1 ELSE rev END,req,'UPDATE',changes,NULL);
        IF stage IN ('before','clear','stale','other_org') THEN RAISE EXCEPTION 'invalid edit accepted'; END IF;
        again:=public.update_room_reservation_v1(org,hold,rev,req,'UPDATE',changes,NULL);
        RESET ROLE;
        SET CONSTRAINTS ALL IMMEDIATE;
        IF again IS DISTINCT FROM result OR (result->>'revision')::bigint IS DISTINCT FROM rev+1
          OR NOT EXISTS (SELECT 1 FROM public.room_reservations r WHERE r.id=hold AND r.status='HOLD'
            AND r.intended_move_in_on=dest AND r.revision=rev+1 AND (stage<>'notes' OR r.notes='QA'))
          OR NOT EXISTS (SELECT 1 FROM public.contracts c WHERE c.id=contract_a AND c.status='ACTIVE' AND c.expected_move_out_date=departure)
          THEN RAISE EXCEPTION 'unexpected state'; END IF;
        RAISE NOTICE 'KH-B % accepted=true replay_same=true',stage;
        RAISE SQLSTATE 'ZA001';
      EXCEPTION WHEN SQLSTATE 'ZA001' THEN NULL;
        WHEN SQLSTATE 'PT409' THEN
          IF NOT ((stage IN ('before','clear') AND SQLERRM LIKE 'Phòng đang thuê.%')
             OR (stage='stale' AND SQLERRM LIKE 'Giữ chỗ đã thay đổi%')) THEN RAISE; END IF;
          RAISE NOTICE 'KH-B % rejected=true code=PT409',stage;
        WHEN insufficient_privilege THEN
          IF stage<>'other_org' THEN RAISE; END IF;
          RAISE NOTICE 'KH-B other_org rejected=true code=42501';
      END;
      IF NOT EXISTS(SELECT 1 FROM public.room_reservations WHERE id=hold AND revision=rev AND intended_move_in_on=original)
        THEN RAISE EXCEPTION 'bad reset'; END IF;
    END LOOP;
    RAISE SQLSTATE 'ZA002';
  EXCEPTION WHEN SQLSTATE 'ZA002' THEN NULL;
    WHEN OTHERS THEN RAISE EXCEPTION 'KH-B failed stage=% code=%',stage,SQLSTATE;
  END;
  IF EXISTS(SELECT 1 FROM public.rooms WHERE id=room) OR EXISTS(SELECT 1 FROM public.room_reservations WHERE id=hold)
    OR EXISTS(SELECT 1 FROM public.contracts WHERE id=contract_a) OR EXISTS(SELECT 1 FROM public.income_expenses WHERE id=voucher)
    THEN RAISE EXCEPTION 'KH-B fixture retained'; END IF;
  RAISE NOTICE 'KH-B fixture_removed=true';
END $khb$;
