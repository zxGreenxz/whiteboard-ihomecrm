-- Chạy bằng scripts/test-env/thu-sql.mjs ở chế độ ROLLBACK.
SET LOCAL statement_timeout='75s';
DO $test$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  actor uuid;
  building uuid;
  book uuid;
  room uuid;
  agreement uuid;
  opened_at timestamptz;
  row_count integer;
  scenario text;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.organizations WHERE id=org AND is_demo
  ) THEN RAISE EXCEPTION 'Fixture requires TEST / DEMO'; END IF;
  SELECT m.user_id INTO STRICT actor FROM public.organization_memberships m JOIN auth.users u ON u.id=m.user_id
    WHERE m.organization_id=org AND m.status='ACTIVE' AND m.member_type='OWNER' AND u.email='demo.chunha@username.ihomecrm.local';
  SELECT id INTO STRICT building FROM public.buildings WHERE organization_id=org AND user_id=actor
    AND deleted_at IS NULL AND NOT coalesce(is_virtual,false) ORDER BY id LIMIT 1;
  SELECT id INTO STRICT book FROM public.accounts WHERE organization_id=org AND deleted_at IS NULL
    AND NOT coalesce(is_virtual,false) ORDER BY is_default DESC NULLS LAST,id LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);

  -- Không có cổng của RPC huỷ nhầm, mọi đường xoá tay vẫn bị chặn bên dưới.
  IF to_regclass('app_private.mistaken_contract_gate') IS NOT NULL THEN
    IF has_table_privilege('authenticated','app_private.mistaken_contract_gate','INSERT') OR
       has_function_privilege('authenticated','app_private.cancel_unpaid_invoice_core_v1(uuid,text,uuid,boolean)','EXECUTE') OR
       EXISTS(SELECT FROM app_private.mistaken_contract_gate WHERE txid=txid_current())
      THEN RAISE EXCEPTION 'Cổng huỷ nhầm không được mở ngoài RPC'; END IF;
  END IF;

  FOREACH scenario IN ARRAY ARRAY['active','extended','deposit','closed-voucher','signed-file','clean-expired','stale-edit'] LOOP
    room := gen_random_uuid();
    agreement := gen_random_uuid();
    INSERT INTO public.rooms(id,building_id,organization_id,name,rent_price,deposit_amount,status)
      VALUES(room,building,org,'QA edit/delete '||room,1000000,1000000,'AVAILABLE');
    INSERT INTO public.contracts(id,user_id,organization_id,room_id,signed_date,start_date,end_date,status,
      rent_price,public_code,total_deposit,deposit_paid,contract_file_url,updated_at)
      VALUES(agreement,actor,org,room,current_date-90,current_date-90,current_date+90,
        CASE scenario WHEN 'active' THEN 'ACTIVE' WHEN 'extended' THEN 'EXTENDED' ELSE 'EXPIRED' END::public.contract_status,
        1000000,gen_random_uuid()::text,1000000,0,
        CASE scenario WHEN 'signed-file' THEN 'fixture/signed.pdf' END,transaction_timestamp()-interval '1 day')
      RETURNING updated_at INTO opened_at;
    IF scenario='deposit' THEN
      -- Số dư nhập lịch sử; tạo HĐ mới sẽ tự tính lại deposit_paid từ sổ cọc.
      UPDATE public.contracts SET deposit_paid=200000 WHERE id=agreement;
      IF (SELECT deposit_paid FROM public.contracts WHERE id=agreement) IS DISTINCT FROM 200000
        THEN RAISE EXCEPTION 'Expected nonzero legacy balance'; END IF;
    ELSIF scenario='closed-voucher' THEN
      INSERT INTO public.income_expenses(user_id,organization_id,type,name,building_id,room_id,contract_id,account_id,voucher_date,total_amount,approval_status)
        VALUES(actor,org,'INCOME','QA chứng từ lịch sử',building,room,agreement,book,current_date,100000,'UNAPPROVED');
    END IF;
    SET LOCAL ROLE authenticated;
    IF scenario='stale-edit' THEN
      UPDATE public.contracts SET notes='Lượt sửa 1' WHERE id=agreement AND updated_at=opened_at AND deleted_at IS NULL;
      GET DIAGNOSTICS row_count = ROW_COUNT;
      IF row_count<>1 THEN RAISE EXCEPTION 'First edit did not match opening version'; END IF;
      UPDATE public.contracts SET notes='Lượt sửa cũ' WHERE id=agreement AND updated_at=opened_at AND deleted_at IS NULL;
      GET DIAGNOSTICS row_count = ROW_COUNT;
      IF row_count<>0 OR (SELECT notes FROM public.contracts WHERE id=agreement) IS DISTINCT FROM 'Lượt sửa 1'
        THEN RAISE EXCEPTION 'Stale form overwrote signed contract'; END IF;
    ELSIF scenario='clean-expired' THEN
      UPDATE public.contracts SET deleted_at=clock_timestamp() WHERE id=agreement AND deleted_at IS NULL;
      GET DIAGNOSTICS row_count = ROW_COUNT;
      IF row_count<>1 THEN RAISE EXCEPTION 'Expected eligible legacy contract to be hidden'; END IF;
    ELSE
      BEGIN
        UPDATE public.contracts SET deleted_at=clock_timestamp() WHERE id=agreement;
        RAISE EXCEPTION 'Unexpected delete on %',scenario;
      EXCEPTION WHEN SQLSTATE '55000' THEN
        IF SQLERRM NOT IN ('Hợp đồng đang hiệu lực. Hãy xử lý qua luồng trả phòng hoặc thanh lý.',
          'Hợp đồng có tiền cọc, chứng từ hoặc hồ sơ nghiệp vụ liên quan. Cần giữ hợp đồng để đối chiếu.')
          THEN RAISE; END IF;
      END;
      IF NOT EXISTS(SELECT 1 FROM public.contracts WHERE id=agreement AND deleted_at IS NULL)
        THEN RAISE EXCEPTION 'Lost contract in %',scenario; END IF;
    END IF;
    RESET ROLE;
    RAISE NOTICE 'PASS edit/delete %',scenario;
  END LOOP;
END
$test$;
