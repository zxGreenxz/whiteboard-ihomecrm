-- TEST / DEMO, sau migration sua_muc_coc_khi_tra_phong. Chạy bằng test-env:thu-sql, tự lùi toàn bộ.
SET LOCAL statement_timeout='180s';
DO $check$
DECLARE
  org constant uuid:='dddd0000-0000-4000-8000-000000000001';
  actor uuid; building uuid; book uuid; room uuid; customer uuid; hd uuid; ex uuid; duplicate_voucher uuid;
  day date:=public.org_today_v1(org); stamp timestamptz; answer jsonb; key uuid;
  scenario text; dep constant numeric:=2700000;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS(SELECT FROM public.organizations WHERE id=org AND is_demo)
    THEN RAISE EXCEPTION 'Chỉ chạy trên TEST DEMO'; END IF;
  SELECT m.user_id INTO STRICT actor FROM public.organization_memberships m JOIN auth.users u ON u.id=m.user_id
    WHERE m.organization_id=org AND m.status='ACTIVE' AND m.member_type='OWNER'
      AND u.email='demo.chunha@username.ihomecrm.local' AND app_private.ie_actor_is_company_owner_v1(org,m.user_id);
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
  SELECT id INTO building FROM public.buildings WHERE organization_id=org AND user_id=actor
    AND deleted_at IS NULL AND NOT coalesce(is_virtual,false) AND NOT app_private.building_excluded_v1(id) ORDER BY id LIMIT 1;
  IF building IS NULL THEN
    INSERT INTO public.buildings(organization_id,user_id,name,province,district,ward,is_virtual)
      VALUES(org,actor,'QA cọc '||gen_random_uuid(),'QA','QA','QA',false) RETURNING id INTO building;
  END IF;
  SELECT id INTO STRICT building FROM public.buildings b WHERE b.id=building AND b.organization_id=org AND b.user_id=actor
    AND b.deleted_at IS NULL AND NOT coalesce(b.is_virtual,false) AND NOT app_private.building_excluded_v1(b.id);
  SELECT id INTO STRICT book FROM public.accounts WHERE organization_id=org AND user_id=actor
    AND deleted_at IS NULL AND stopped_at IS NULL AND NOT is_virtual ORDER BY is_default DESC NULLS LAST,id LIMIT 1;
  IF NOT app_private.org_work_flag_v1(org,'turnover') THEN
    answer:=public.get_org_work_settings_v1(org);
    PERFORM public.set_org_work_settings_v1(org,'{"flags":{"autogen":true,"turnover":true}}'::jsonb,(answer->>'version')::bigint);
  END IF;
  FOREACH scenario IN ARRAY ARRAY['pending','duplicate','cancel','sale'] LOOP
    room:=gen_random_uuid(); customer:=gen_random_uuid(); key:=gen_random_uuid();
    INSERT INTO public.rooms(id,building_id,organization_id,name,rent_price,deposit_amount,status)
      VALUES(room,building,org,'QA-coc-'||room,3200000,dep,'AVAILABLE');
    INSERT INTO public.customers(id,organization_id,user_id,full_name,phone)
      VALUES(customer,org,actor,'Khách thử','09'||lpad(floor(random()*100000000)::text,8,'0'));
    SET LOCAL ROLE authenticated;
    answer:=public.create_contract_v2(jsonb_build_object(
      'contract',jsonb_build_object('room_id',room,'signed_date',day-2,'start_date',day-2,'end_date',day+90,
        'rent_price',3200000,'total_deposit',dep,'payment_cycle','MONTHLY'),
      'customers',jsonb_build_array(jsonb_build_object('customer_id',customer,'is_representative',true)),
      'services','[]'::jsonb,'deposit_receipts',CASE WHEN scenario='cancel' THEN '[]'::jsonb ELSE
        jsonb_build_array(jsonb_build_object('account_id',book,'received_date',day-2,'amount',dep,'attachments','[]'::jsonb)) END),
      gen_random_uuid()::text);
    hd:=(answer->'contract'->>'id')::uuid;
    RESET ROLE;
    IF scenario='duplicate' THEN
      SET LOCAL ROLE authenticated;
      answer:=public.create_deposit_income_v1(org,'qa-duplicate-'||hd,jsonb_build_object('type','INCOME','name','Cọc thử lần hai',
        'room_id',room,'contract_id',hd,'account_id',book,'payer_name','Khách thử','voucher_date',day,'amount',300000),'[]','{}');
      duplicate_voucher:=(answer->>'id')::uuid;
      IF answer->>'approval_status'='UNAPPROVED' THEN PERFORM public.approve_income_expense_v1(duplicate_voucher); END IF;
      RESET ROLE;
    ELSE
      UPDATE public.contracts SET total_deposit=0 WHERE id=hd;
    END IF;
    SELECT updated_at INTO STRICT stamp FROM public.contracts WHERE id=hd;
    SET LOCAL ROLE authenticated;
    answer:=public.confirm_contract_return_v2(org,hd,stamp,'qa-exit-'||hd,day,
      CASE WHEN scenario='sale' THEN 'EARLY_RETURN' ELSE 'FORFEIT' END,'DEFERRED',NULL,
      '{"state":"MISSING","reason":"QA chưa chốt số","readings":[]}','Kiểm tra tiền cọc trả phòng',
      CASE WHEN scenario='sale' THEN '{"early_reason":"SALE_ASSISTED","sale_name":"Sale thử"}'::jsonb END);
    ex:=(answer->>'id')::uuid;
    RESET ROLE;
    SET CONSTRAINTS z60_turnover_exit_jobs IMMEDIATE;
    SELECT updated_at INTO STRICT stamp FROM public.contracts WHERE id=hd;
    SET LOCAL ROLE authenticated;
    IF scenario='duplicate' THEN
      PERFORM public.thu_chi_huy_v1(jsonb_build_object('voucherId',duplicate_voucher,'reason','QA phiếu trùng','idempotencyKey',key));
      RESET ROLE;
      IF (SELECT deposit_paid FROM public.contracts WHERE id=hd) IS DISTINCT FROM dep THEN RAISE EXCEPTION 'Huỷ trùng sai cọc'; END IF;
      SET LOCAL ROLE authenticated;
      BEGIN
        PERFORM public.cancel_contract_exit_case_v1(ex,1,'QA đã huỷ phiếu');
        RAISE EXCEPTION 'Cho lùi sau khi đã huỷ phiếu';
      EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
    ELSE
      answer:=public.adjust_contract_deposit_commitment_v1(hd,stamp,dep,'QA sửa mức đã thoả thuận',key);
      IF public.adjust_contract_deposit_commitment_v1(hd,stamp,dep,'QA sửa mức đã thoả thuận',key) IS DISTINCT FROM answer
        THEN RAISE EXCEPTION 'Gửi lại sai biên nhận'; END IF;
    END IF;
    IF scenario='sale' THEN
      RESET ROLE;
      IF NOT EXISTS (SELECT FROM public.contract_exit_early_terms t
            WHERE t.exit_case_id=ex AND t.deposit_base=dep AND t.broker_fee=round(dep*0.5) AND t.version=2)
        OR (SELECT count(*) FROM app_private.contract_exit_early_term_events h
            WHERE h.exit_case_id=ex AND h.event='FEE_CHANGED' AND h.request_id=key
              AND (h.payload->>'before')::numeric=0 AND (h.payload->>'after')::numeric=round(dep*0.5))<>1 THEN
        RAISE EXCEPTION 'Phí môi giới chưa đổi theo mức cọc mới hoặc đã đổi hai lần';
      END IF;
    ELSIF scenario='cancel' THEN
      answer:=public.cancel_contract_exit_case_v1(ex,1,'QA trả nhầm');
      RESET ROLE;
      IF NOT EXISTS(SELECT FROM public.contracts WHERE id=hd AND status='ACTIVE' AND total_deposit=dep) THEN
        RAISE EXCEPTION 'Huỷ thanh lý không giữ mức cọc'; END IF;
    ELSE
      answer:=public.finalize_contract_exit_case_v1(org,ex,1,'qa-settle-'||ex,'FORFEIT',NULL,'{"extra_charges":[]}');
      RESET ROLE;
      IF answer->>'state' IS DISTINCT FROM 'FINALIZED' OR NOT EXISTS(SELECT FROM public.income_expenses WHERE contract_id=hd
        AND system_source='termination.forfeit_revenue' AND approval_status='APPROVED' AND total_amount=dep) THEN
        RAISE EXCEPTION 'Ghi sai số tiền bỏ cọc'; END IF;
      SET LOCAL ROLE authenticated;
      BEGIN
        PERFORM public.adjust_contract_deposit_commitment_v1(hd,stamp,dep+1,'QA hồ sơ đã chốt',gen_random_uuid());
        RAISE EXCEPTION 'Cho sửa sau quyết toán';
      EXCEPTION WHEN SQLSTATE '55000' THEN
        IF SQLERRM<>'Hồ sơ đã quyết toán, không sửa được tiền cọc.' THEN RAISE; END IF;
      END;
      RESET ROLE;
    END IF;
    RAISE NOTICE 'PASS %',scenario;
  END LOOP;
END
$check$;
