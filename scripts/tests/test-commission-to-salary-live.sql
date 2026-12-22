-- npm run test-env:thu-sql -- scripts/tests/test-commission-to-salary-live.sql   (chế độ ROLLBACK)
-- Chỉ chạy trên ihomecrm-test, công ty DEMO, sau khi đã áp migration
-- 20261222054737_hoa_hong_da_duyet_chua_chi_chuyen_sang_tra_qua_luong
-- (hoặc dán migration — bỏ BEGIN/COMMIT — lên đầu cùng giao dịch).
--
-- Kiểm trên ĐỦ chồng trigger thật của income_expenses: phiếu hoa hồng ĐÃ DUYỆT CHƯA CHI chuyển sang trả qua lương khi
-- tháng lợi nhuận VÀ sổ quỹ đều đã chốt; cửa COMMISSION_TO_SALARY không cho đổi thứ gì khác; chốt lương từ chối khi
-- còn hoa hồng ở sổ thật chưa chi. RPC gọi dưới vai authenticated như PostgREST. Phiếu mẫu chèn thẳng (tắt trigger lúc
-- dựng), số tiền là số giả. Mọi thứ ROLLBACK.
SET LOCAL statement_timeout = '60s';

CREATE FUNCTION pg_temp.la(p_user uuid) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.jwt.claim.sub', p_user::text, true),
         set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  SELECT;
$f$;

-- Gọi cửa thật mà màn hình gọi; trả 'OK' hoặc 'SQLSTATE câu lỗi'. Lỗi thì mọi ghi của lượt gọi được lùi.
CREATE FUNCTION pg_temp.gan(p_voucher uuid, p_manager uuid, p_version bigint, p_key text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM public.intervene_commission_v1(p_voucher, 'ASSIGN_MANAGER', 'QA chuyển hoa hồng sang trả qua lương',
    jsonb_build_object('manager_id', p_manager, 'expected_approval_version', p_version, 'idempotency_key', p_key));
  RESET ROLE;
  RETURN 'OK';
EXCEPTION WHEN OTHERS THEN
  RESET ROLE;
  RETURN SQLSTATE || ' ' || SQLERRM;
END $f$;

-- p_da_tru = phần hoa hồng màn hình đã trừ khỏi tiền chuyển (sổ quỹ đã chi). p_them = người thứ hai trong cùng lượt chốt.
CREATE FUNCTION pg_temp.chot(p_month date, p_staff uuid, p_vouchers uuid[], p_total numeric, p_da_tru numeric, p_key text, p_them uuid DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE m jsonb;
BEGIN
  m := jsonb_build_array(jsonb_build_object(
    'staff_id', p_staff, 'base_salary', 0, 'work_bonus', 0, 'contract_bonus', 0, 'commission_total', p_total,
    'investment_profit', 0, 'adjustments_total', 0, 'advances_total', 70, 'room_rent', 30, 'gross_total', p_total + 100,
    'take_home', p_total - p_da_tru, 'paid', 0, 'commission_voucher_ids', to_jsonb(p_vouchers)));
  IF p_them IS NOT NULL THEN
    m := m || jsonb_build_array(jsonb_build_object('staff_id', p_them, 'gross_total', 500, 'take_home', 500, 'commission_voucher_ids', '[]'::jsonb));
  END IF;
  SET LOCAL ROLE authenticated;
  PERFORM public.lock_salary_month_v2(p_month, m, p_key);
  RESET ROLE;
  RETURN 'OK';
EXCEPTION WHEN OTHERS THEN
  RESET ROLE;
  RETURN SQLSTATE || ' ' || SQLERRM;
END $f$;

-- Mở cửa rồi thử một thay đổi tuỳ ý trên phiếu: phải bị từ chối.
CREATE FUNCTION pg_temp.thu_lach(p_voucher uuid, p_set text) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM app_private.begin_ie_flex_write_v1(p_voucher, 'COMMISSION_TO_SALARY');
  EXECUTE format('UPDATE public.income_expenses SET %s WHERE id = %L', p_set, p_voucher);
  RETURN 'OK';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ' ' || SQLERRM;
END $f$;

DO $test$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  chu uuid; ql uuid; ql2 uuid; nv uuid; mid uuid; bld uuid; bld_mo uuid; typ uuid; acc uuid; acc_mo uuid; so_ao uuid;
  thang date;
  v uuid[] := '{}';
  moi uuid; org_khac uuid; phieu_khac uuid;
  ten constant text[] := ARRAY['1 chưa chi', '2 đã hoàn tác', '3 đã chi', '4 bút toán sống', '5 chờ duyệt', '6 đã huỷ',
                               '7 đã ở sổ ảo', '8 chốt lương', '9 chờ duyệt ở sổ thật', '10 thử lách', '11 canonical thử lách',
                               '12 chờ duyệt sau khi chốt lương', '13 đã duyệt sau khi chốt lương'];
  tt text; pm text; ps text; acc_i uuid;
  r text;
  truoc jsonb; sau jsonb; ln_truoc jsonb; pt_truoc bigint; dt_truoc jsonb; dt_sau jsonb;
  n int; pass int := 0; i int; dat text; khoa1 text := 'qa-hhl-' || gen_random_uuid();
  c_mien constant text[] := ARRAY['account_id', 'posting_mode', 'posting_status', 'approval_version', 'updated_at'];
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.organizations WHERE id = org AND is_demo) THEN RAISE EXCEPTION 'Fixture requires TEST / DEMO'; END IF;
  IF to_regprocedure('app_private.ie_commission_to_salary_delta_ok_v1(public.income_expenses,public.income_expenses)') IS NULL THEN
    RAISE EXCEPTION 'Migration 20261222054737 chưa áp';
  END IF;
  SELECT id INTO STRICT chu FROM auth.users WHERE email = 'demo.chunha@username.ihomecrm.local';
  SELECT id INTO STRICT ql  FROM auth.users WHERE email = 'demo.quanly@username.ihomecrm.local';
  SELECT id INTO STRICT ql2 FROM auth.users WHERE email = 'demo.quanly2@username.ihomecrm.local';
  SELECT id INTO STRICT nv  FROM auth.users WHERE email = 'demo.sale@username.ihomecrm.local';
  SELECT id INTO STRICT mid FROM public.organization_memberships WHERE organization_id = org AND user_id = chu AND status = 'ACTIVE';
  SELECT id INTO STRICT bld FROM public.buildings WHERE organization_id = org AND deleted_at IS NULL AND NOT coalesce(is_virtual, false) ORDER BY id LIMIT 1;
  SELECT id INTO STRICT typ FROM public.income_expense_types WHERE organization_id = org AND upper(category) = 'HOA HỒNG' ORDER BY id LIMIT 1;
  SELECT id INTO STRICT acc FROM public.accounts WHERE organization_id = org AND deleted_at IS NULL AND NOT coalesce(is_virtual, false) ORDER BY id LIMIT 1;
  -- Toà và sổ KHÔNG chốt: cho phiếu chờ duyệt (9), để chốt lương chạm đúng phép kiểm mới chứ không vướng khoá kỳ.
  SELECT id INTO STRICT bld_mo FROM public.buildings WHERE organization_id = org AND deleted_at IS NULL AND NOT coalesce(is_virtual, false) AND id <> bld ORDER BY id LIMIT 1;
  SELECT id INTO STRICT acc_mo FROM public.accounts WHERE organization_id = org AND deleted_at IS NULL AND NOT coalesce(is_virtual, false) AND id <> acc
     AND app_private.cashbook_closed_through_v1(id) IS NULL ORDER BY id LIMIT 1;
  so_ao := app_private.salary_commission_book_v1(org);
  thang := date_trunc('month', public.vn_local_date(now()))::date - interval '1 month';

  -- ── Dựng phiếu mẫu (tắt trigger): ngày phiếu + kỳ hạng mục ở tháng trước ──
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.salary_monthly WHERE organization_id = org AND period_month = thang;
  FOR i IN 1..13 LOOP
    tt := CASE WHEN i IN (5, 9, 12) THEN 'UNAPPROVED' WHEN i = 6 THEN 'CANCELLED' ELSE 'APPROVED' END;
    pm := CASE WHEN i = 7 THEN 'NON_CASH' ELSE 'CASHBOOK' END;
    ps := CASE i WHEN 2 THEN 'REVERSED' WHEN 3 THEN 'POSTED' WHEN 7 THEN 'NOT_APPLICABLE' ELSE 'UNPOSTED' END;
    acc_i := CASE i WHEN 7 THEN so_ao WHEN 9 THEN acc_mo WHEN 12 THEN acc_mo ELSE acc END;
    INSERT INTO public.income_expenses (organization_id, user_id, building_id, account_id, type, name, code, payer_name,
           total_amount, voucher_date, approval_status, posting_mode, posting_status, review_state, system_source)
    VALUES (org, chu, CASE WHEN i IN (9, 12) THEN bld_mo ELSE bld END, acc_i, 'EXPENSE', 'QA hoa hồng ' || ten[i], 'QAHH' || i, 'QA', 1000 + i, thang + 9, tt, pm, ps,
            CASE WHEN tt = 'UNAPPROVED' THEN 'PENDING' ELSE 'RESOLVED' END, 'contract.commission')
    RETURNING id INTO moi;
    v := v || moi;
    INSERT INTO public.income_expense_items (income_expense_id, organization_id, income_expense_type_id, quantity, unit_price,
           amount, start_date, end_date, accounting_class)
    VALUES (moi, org, typ, 1, 1000 + i, 1000 + i, thang + 9, thang + 9, 'PNL');
    -- Phiếu 3 chỉ có dấu Đã chi trên đầu phiếu (như phiếu cũ trước sổ bút toán); phiếu 4 ngược lại.
    IF i IN (2, 4) THEN
      INSERT INTO public.income_expense_postings (organization_id, posting_subject_kind, posting_subject_id, voucher_id, direction,
             account_id, gross_amount, voucher_amount_snapshot, amount_basis, net_cash_effect, posted_on,
             posted_by_membership_id, posted_by_user_id, approval_version, event_kind, idempotency_key, source_kind, posting_generation)
      VALUES (org, 'VOUCHER', moi, moi, 'EXPENSE', acc, 1000 + i, 1000 + i, 'VOUCHER_TOTAL', -(1000 + i), thang + 9, mid, chu, 1,
              'POSTING', 'qa-post-' || moi, 'QA', 1);
      IF i = 2 THEN
        INSERT INTO public.income_expense_postings (organization_id, posting_subject_kind, posting_subject_id, voucher_id, direction,
               account_id, gross_amount, voucher_amount_snapshot, amount_basis, net_cash_effect, posted_on,
               posted_by_membership_id, posted_by_user_id, approval_version, event_kind, idempotency_key, source_kind,
               posting_generation, reversal_of_id)
        SELECT org, 'VOUCHER', moi, moi, 'EXPENSE', acc, 1002, 1002, 'VOUCHER_TOTAL', 1002, thang + 9, mid, chu, 1,
               'REVERSAL', 'qa-dao-' || moi, 'QA', 1, p.id FROM public.income_expense_postings p WHERE p.voucher_id = moi;
      END IF;
    END IF;
  END LOOP;
  -- Phiếu đã duyệt chưa chi của MỘT CÔNG TY KHÁC: câu lỗi chốt lương không được nêu mã của nó.
  SELECT organization_id INTO STRICT org_khac FROM public.buildings WHERE organization_id <> org AND deleted_at IS NULL ORDER BY id LIMIT 1;
  INSERT INTO public.income_expenses (organization_id, building_id, user_id, type, name, code, payer_name, total_amount, voucher_date, approval_status, posting_mode, posting_status, review_state)
  VALUES (org_khac, (SELECT id FROM public.buildings WHERE organization_id = org_khac AND deleted_at IS NULL ORDER BY id LIMIT 1), chu, 'EXPENSE', 'QA công ty khác', 'QAKHAC', 'QA', 1, thang + 9, 'APPROVED', 'CASHBOOK', 'UNPOSTED', 'RESOLVED') RETURNING id INTO phieu_khac;
  -- Phiếu 2 và 11 là canonical (guard niêm phong đang giữ).
  INSERT INTO app_private.income_expense_flow_ownership (income_expense_id, organization_id, writer_operation, payload_hash_value, maker_user_id, claimed_by_user_id)
  VALUES (v[2], org, 'QA', md5('qa2'), chu, chu), (v[11], org, 'QA', md5('qa11'), chu, chu);
  -- Người lập phiếu 10 là nhân viên không có quyền duyệt.
  UPDATE public.income_expenses SET user_id = nv WHERE id = v[10];
  -- Khoá tháng lợi nhuận của toà và chốt sổ quỹ thật.
  DELETE FROM public.profit_monthly WHERE organization_id = org AND period_month = thang;
  INSERT INTO public.profit_monthly (organization_id, user_id, building_id, period_month, status, locked_at, locked_by, source_hash, source_captured_at, is_stale,
         source_revenue, source_expense, source_net_profit)
  VALUES (org, chu, bld, thang, 'LOCKED', now(), chu, md5('qa'), now(), false, 0, 0, 0);
  UPDATE public.accounts SET lock_date = (thang + interval '1 month' - interval '1 day')::date WHERE id = acc;
  SET LOCAL session_replication_role = origin;

  IF NOT app_private.is_income_expense_flow_owned(v[2]) OR app_private.is_income_expense_flow_owned(v[1])
     OR NOT app_private.profit_month_locked_v1(bld, thang + 9) OR app_private.cashbook_closed_through_v1(acc) IS NULL
     OR app_private.ie_actor_is_company_owner_v1(org, nv) THEN
    RAISE EXCEPTION 'Tiền đề: phiếu 2 canonical, phiếu 1 legacy, tháng LN + sổ quỹ đã chốt, nhân viên không phải chủ';
  END IF;
  PERFORM pg_temp.la(chu);
  SELECT to_jsonb(pm0) INTO ln_truoc FROM public.profit_monthly pm0 WHERE pm0.building_id = bld AND pm0.period_month = thang;
  SELECT count(*) INTO pt_truoc FROM public.income_expense_postings;
  SELECT jsonb_agg(to_jsonb(f) ORDER BY to_jsonb(f)::text) INTO dt_truoc
    FROM public.fa_accrual_allocations(thang, (thang + interval '1 month' - interval '1 day')::date, ARRAY[bld]) f;

  -- S1 — phiếu legacy đã duyệt chưa chi (S1a) và phiếu canonical đã hoàn tác chi (S1b): chủ công ty chuyển được dù tháng
  --      lợi nhuận và sổ quỹ đã chốt; chỉ năm cột đổi, vẫn Đã duyệt, có dấu người nhận + lịch sử + sự kiện.
  FOR i IN 1..2 LOOP
    SELECT to_jsonb(ie) INTO truoc FROM public.income_expenses ie WHERE id = v[i];
    r := pg_temp.gan(v[i], ql, (truoc->>'approval_version')::bigint, khoa1 || i);
    IF r <> 'OK' THEN RAISE EXCEPTION 'S1.% không chuyển được: %', i, r; END IF;
    SELECT to_jsonb(ie) INTO sau FROM public.income_expenses ie WHERE id = v[i];
    IF (truoc - c_mien) IS DISTINCT FROM (sau - c_mien) OR sau->>'account_id' <> so_ao::text OR sau->>'posting_mode' <> 'NON_CASH'
       OR sau->>'posting_status' <> 'NOT_APPLICABLE' OR sau->>'approval_status' <> 'APPROVED'
       OR (sau->>'approval_version')::bigint <> (truoc->>'approval_version')::bigint + 1
       OR NOT EXISTS (SELECT 1 FROM app_private.commission_manager_links l WHERE l.voucher_id = v[i] AND l.manager_id = ql)
       OR (SELECT count(*) FROM public.income_expense_revisions x WHERE x.income_expense_id = v[i] AND x.changed_fields = ARRAY['account_id']) <> 1
       OR EXISTS (SELECT 1 FROM app_private.ie_flex_writer_xids w WHERE w.income_expense_id = v[i] AND w.transaction_id = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'S1.% kết quả sai: %', i, sau - 'attachments';
    END IF;
    pass := pass + 1;
  END LOOP;

  -- S2 — lợi nhuận đã chốt và bút toán không đổi một chữ.
  SELECT jsonb_agg(to_jsonb(f) ORDER BY to_jsonb(f)::text) INTO dt_sau
    FROM public.fa_accrual_allocations(thang, (thang + interval '1 month' - interval '1 day')::date, ARRAY[bld]) f;
  IF position(v[1]::text IN coalesce(dt_truoc::text, '')) = 0 OR dt_truoc IS DISTINCT FROM dt_sau
     OR ln_truoc IS DISTINCT FROM (SELECT to_jsonb(pm0) FROM public.profit_monthly pm0 WHERE pm0.building_id = bld AND pm0.period_month = thang)
     OR pt_truoc <> (SELECT count(*) FROM public.income_expense_postings) THEN
    RAISE EXCEPTION 'S2 lợi nhuận hoặc bút toán đổi sau khi chuyển (phiếu nằm trong số lợi nhuận: %, số lợi nhuận giữ nguyên: %)',
      position(v[1]::text IN coalesce(dt_truoc::text, '')) > 0, dt_truoc IS NOT DISTINCT FROM dt_sau;
  END IF;
  pass := pass + 1;

  -- S3 — gửi lại cùng khoá: kết quả cũ, không tăng phiên bản, không thêm lịch sử.
  SELECT approval_version INTO n FROM public.income_expenses WHERE id = v[1];
  r := pg_temp.gan(v[1], ql, n - 1, khoa1 || 1);
  IF r <> 'OK' OR (SELECT approval_version FROM public.income_expenses WHERE id = v[1]) <> n
     OR (SELECT count(*) FROM public.income_expense_revisions x WHERE x.income_expense_id = v[1]) <> 1 THEN
    RAISE EXCEPTION 'S3 gửi lại: %', r;
  END IF;
  pass := pass + 1;

  -- S4 — các phiếu KHÔNG được chuyển.
  FOREACH i IN ARRAY ARRAY[3, 4, 6, 7] LOOP
    SELECT to_jsonb(ie) INTO truoc FROM public.income_expenses ie WHERE id = v[i];
    r := pg_temp.gan(v[i], ql, (truoc->>'approval_version')::bigint, 'qa-tu-choi-' || i || '-' || gen_random_uuid());
    dat := CASE i WHEN 6 THEN '55000 Phiếu đã huỷ%' WHEN 7 THEN '55000 Phiếu đã duyệt và không chờ chi%' ELSE '55000 Phiếu đã chi từ sổ quỹ%' END;
    IF r NOT LIKE dat OR truoc IS DISTINCT FROM (SELECT to_jsonb(ie) FROM public.income_expenses ie WHERE id = v[i]) THEN
      RAISE EXCEPTION 'S4 phiếu % phải bị từ chối, nhận: %', ten[i], r;
    END IF;
    pass := pass + 1;
  END LOOP;

  -- S5 — phiếu CHỜ DUYỆT ở tháng đã chốt vẫn bị khoá kỳ như trước (cửa mới chỉ cho phiếu đã duyệt).
  r := pg_temp.gan(v[5], ql, NULL, 'qa-cho-duyet-' || gen_random_uuid());
  IF r NOT LIKE 'P0001 [CASHBOOK_CLOSED]%hãy lập phiếu mới ở kỳ hiện tại%' THEN RAISE EXCEPTION 'S5 phiếu chờ duyệt ở kỳ đã chốt: %', r; END IF;
  pass := pass + 1;

  -- S6 — người lập phiếu không có quyền duyệt: không chuyển được phiếu đã duyệt. Phiên bản cũ: PT409.
  PERFORM pg_temp.la(nv);
  r := pg_temp.gan(v[10], ql, NULL, 'qa-quyen-' || gen_random_uuid());
  IF r NOT LIKE '42501%' THEN RAISE EXCEPTION 'S6 người không có quyền duyệt: %', r; END IF;
  PERFORM pg_temp.la(chu);
  r := pg_temp.gan(v[10], ql, 999, 'qa-phien-ban-' || gen_random_uuid());
  IF r NOT LIKE 'PT409%' THEN RAISE EXCEPTION 'S6 phiên bản cũ: %', r; END IF;
  r := pg_temp.gan(v[10], nv, NULL, 'qa-khong-luong-' || gen_random_uuid());
  IF r NOT LIKE '22023%' THEN RAISE EXCEPTION 'S6 người không hưởng lương: %', r; END IF;
  pass := pass + 1;

  -- S7 — cửa đang mở vẫn chỉ nhận đúng một kiểu thay đổi, cho cả phiếu legacy lẫn canonical.
  FOREACH moi IN ARRAY ARRAY[v[10], v[11]] LOOP
    FOREACH dat IN ARRAY ARRAY[
      format('account_id = %L, posting_mode = ''NON_CASH'', posting_status = ''NOT_APPLICABLE'', approval_version = approval_version + 1, total_amount = total_amount + 1', so_ao),
      format('account_id = %L, posting_mode = ''NON_CASH'', posting_status = ''NOT_APPLICABLE'', approval_version = approval_version + 1, voucher_date = voucher_date + 40', so_ao),
      format('account_id = %L, posting_mode = ''NON_CASH'', posting_status = ''NOT_APPLICABLE'', approval_version = approval_version + 1, approval_status = ''UNAPPROVED''', so_ao),
      format('account_id = %L, posting_mode = ''NON_CASH'', posting_status = ''NOT_APPLICABLE'', approval_version = approval_version + 1, payer_name = ''khác''', so_ao),
      format('account_id = %L, posting_mode = ''NON_CASH'', posting_status = ''NOT_APPLICABLE'', approval_version = approval_version + 1, deleted_at = now()', so_ao),
      format('account_id = %L, posting_mode = ''NON_CASH'', posting_status = ''NOT_APPLICABLE''', so_ao),
      format('account_id = %L, approval_version = approval_version + 1', so_ao),
      'posting_mode = ''NON_CASH'', posting_status = ''NOT_APPLICABLE'', approval_version = approval_version + 1',
      format('account_id = %L, approval_version = approval_version + 1',
             (SELECT id FROM public.accounts WHERE organization_id = org AND id NOT IN (acc, so_ao) AND deleted_at IS NULL ORDER BY id LIMIT 1))
    ] LOOP
      r := pg_temp.thu_lach(moi, dat);
      IF r NOT LIKE '55000 commission to salary scope%' THEN RAISE EXCEPTION 'S7 lọt thay đổi [%]: %', dat, r; END IF;
    END LOOP;
  END LOOP;
  -- Không mở cửa thì đúng delta đó cũng bị khoá.
  BEGIN
    UPDATE public.income_expenses SET account_id = so_ao, posting_mode = 'NON_CASH', posting_status = 'NOT_APPLICABLE',
           approval_version = approval_version + 1 WHERE id = v[10];
    r := 'OK';
  EXCEPTION WHEN OTHERS THEN r := SQLSTATE; END;
  IF r = 'OK' THEN RAISE EXCEPTION 'S7 đổi sổ không qua cửa mà vẫn ghi được'; END IF;
  -- Cửa mở trên phiếu ĐÃ CHI / có bút toán sống / chờ duyệt: đúng delta cũng không nhận.
  FOREACH i IN ARRAY ARRAY[3, 4, 5, 6] LOOP
    r := pg_temp.thu_lach(v[i], format('account_id = %L, posting_mode = ''NON_CASH'', posting_status = ''NOT_APPLICABLE'', approval_version = approval_version + 1', so_ao));
    IF r NOT LIKE '55000 commission to salary scope%' THEN RAISE EXCEPTION 'S7 cửa nhận phiếu %: %', ten[i], r; END IF;
  END LOOP;
  pass := pass + 1;

  -- ── Chốt lương ── (DEMO không có toà ảo để xét quyền: dựng trong giao dịch thử)
  SET LOCAL session_replication_role = replica;
  IF NOT EXISTS (SELECT 1 FROM public.buildings WHERE organization_id = org AND is_virtual AND deleted_at IS NULL) THEN
    INSERT INTO public.buildings (organization_id, user_id, name, province, district, ward, is_virtual) VALUES (org, chu, 'QA toà ảo', 'QA', 'QA', 'QA', true);
  END IF;
  SET LOCAL session_replication_role = origin;

  -- S8 — còn phiếu đã duyệt chưa chi (8) và phiếu chờ duyệt ở sổ thật (9): từ chối, nêu mã; không chốt, không tự duyệt.
  r := pg_temp.chot(thang, ql, ARRAY[v[1], v[8]], 2009, 0, 'qa-chot-a-' || gen_random_uuid());
  IF r NOT LIKE '55000 Hoa hồng chưa chi từ sổ quỹ%QAHH8%' OR r LIKE '%QAHH1 %' THEN RAISE EXCEPTION 'S8a: %', r; END IF;
  r := pg_temp.chot(thang, ql, ARRAY[v[1], v[9]], 2010, 0, 'qa-chot-b-' || gen_random_uuid());
  IF r NOT LIKE '55000 Hoa hồng chưa chi từ sổ quỹ%QAHH9%' THEN RAISE EXCEPTION 'S8b còn phiếu chờ duyệt ở sổ thật: %', r; END IF;
  r := pg_temp.chot(thang, ql, ARRAY[v[1], phieu_khac], 1001, 0, 'qa-chot-c-' || gen_random_uuid());
  IF r NOT LIKE '22023 Phiếu hoa hồng % không thuộc công ty%' OR r LIKE '%QAKHAC%' THEN RAISE EXCEPTION 'S8c phiếu công ty khác: %', r; END IF;
  IF EXISTS (SELECT 1 FROM public.salary_monthly WHERE staff_id = ql AND period_month = thang AND status = 'LOCKED')
     OR (SELECT approval_status FROM public.income_expenses WHERE id = v[9]) <> 'UNAPPROVED'
     OR EXISTS (SELECT 1 FROM app_private.salary_commission_inclusions WHERE voucher_id = ANY (v)) THEN
    RAISE EXCEPTION 'S8 bị từ chối mà vẫn để lại dấu';
  END IF;
  pass := pass + 1;

  -- S9 — chuyển nốt phiếu 8 và phiếu CHỜ DUYỆT 9 (đường cũ: vẫn Chờ duyệt, chốt lương mới tự duyệt), rồi chốt được, kèm
  --      phiếu đã chi thật (3); gửi lại cùng khoá vẫn đạt.
  r := pg_temp.gan(v[8], ql, NULL, 'qa-chuyen-8-' || gen_random_uuid());
  IF r <> 'OK' THEN RAISE EXCEPTION 'S9 chuyển phiếu 8: %', r; END IF;
  r := pg_temp.gan(v[9], ql, NULL, 'qa-chuyen-9-' || gen_random_uuid());
  IF r <> 'OK' OR NOT EXISTS (SELECT 1 FROM public.income_expenses WHERE id = v[9] AND approval_status = 'UNAPPROVED' AND account_id = so_ao) THEN
    RAISE EXCEPTION 'S9 chuyển phiếu chờ duyệt 9: %', r; END IF;
  -- Trang cũ: vẫn trừ phiếu 8 (nay trả qua lương) ⇒ không ai trả; quên trừ phiếu 3 đã chi ⇒ trả hai lần. Cả hai bị từ chối.
  r := pg_temp.chot(thang, ql, ARRAY[v[1], v[3], v[8], v[9]], 4021, 2011, 'qa-chot-d-' || gen_random_uuid());
  IF r NOT LIKE '55000 Hoa hồng của % vừa đổi cách trả%' THEN RAISE EXCEPTION 'S9 trang cũ trừ thừa: %', r; END IF;
  r := pg_temp.chot(thang, ql, ARRAY[v[1], v[3], v[8], v[9]], 4021, 0, 'qa-chot-e-' || gen_random_uuid());
  IF r NOT LIKE '55000 Hoa hồng của % vừa đổi cách trả%' THEN RAISE EXCEPTION 'S9 quên trừ phiếu đã chi: %', r; END IF;
  -- Số sửa tay của dòng hoa hồng thay số phiếu (dòng mới nhất); bỏ sửa thì về số phiếu.
  INSERT INTO app_private.salary_line_overrides (organization_id, staff_id, period_month, line_key, line_label, computed_amount, amount, reason, request_key, request_hash, created_by)
  VALUES (org, ql, thang, 'sale:' || v[3], 'QA', 1003, 903, 'QA', 'qa-ov-1-' || v[3], md5('1'), chu);
  r := pg_temp.chot(thang, ql, ARRAY[v[1], v[3], v[8], v[9]], 3921, 1003, 'qa-chot-f-' || gen_random_uuid());
  IF r NOT LIKE '55000 Hoa hồng của % vừa đổi cách trả%' THEN RAISE EXCEPTION 'S9 số sửa tay: %', r; END IF;
  INSERT INTO app_private.salary_line_overrides (organization_id, staff_id, period_month, line_key, line_label, computed_amount, amount, reason, request_key, request_hash, created_by)
  VALUES (org, ql, thang, 'sale:' || v[3], 'QA', 1003, NULL, 'QA', 'qa-ov-2-' || v[3], md5('2'), chu);
  r := pg_temp.chot(thang, ql, ARRAY[v[1], v[3], v[8], v[9]], 3921, 903, 'qa-chot-h-' || gen_random_uuid());
  IF r NOT LIKE '55000 Hoa hồng của % vừa đổi cách trả%' THEN RAISE EXCEPTION 'S9 bỏ số sửa tay: %', r; END IF;
  INSERT INTO app_private.salary_line_overrides (organization_id, staff_id, period_month, line_key, line_label, computed_amount, amount, reason, request_key, request_hash, created_by)
  VALUES (org, ql, thang, 'sale:' || v[3], 'QA', 1003, 903, 'QA', 'qa-ov-3-' || v[3], md5('3'), chu);
  FOR i IN 1..2 LOOP
    r := pg_temp.chot(thang, ql, ARRAY[v[1], v[3], v[8], v[9]], 3921, 903, khoa1 || 'chot');
    IF r <> 'OK' OR (SELECT count(*) FROM app_private.salary_commission_inclusions WHERE voucher_id = ANY (v) AND staff_id = ql) <> 4
       OR (SELECT approval_status || posting_status FROM public.income_expenses WHERE id = v[9]) <> 'APPROVEDNOT_APPLICABLE'
       OR NOT EXISTS (SELECT 1 FROM public.salary_monthly WHERE staff_id = ql AND period_month = thang AND status = 'LOCKED') THEN
      RAISE EXCEPTION 'S9 chốt lần %: %', i, r;
    END IF;
  END LOOP;
  pass := pass + 1;

  -- S10 — lương kỳ đó đã chốt: không chuyển thêm phiếu nào vào (sẽ không ai trả).
  r := pg_temp.gan(v[10], ql, NULL, 'qa-sau-chot-' || gen_random_uuid());
  IF r NOT LIKE '55000 Lương kỳ%đã chốt%' THEN RAISE EXCEPTION 'S10 chuyển phiếu sau khi chốt lương: %', r; END IF;
  r := pg_temp.gan(v[12], ql, NULL, 'qa-sau-chot-cho-' || gen_random_uuid());
  IF r NOT LIKE '55000 Lương kỳ%đã chốt%' OR (SELECT account_id FROM public.income_expenses WHERE id = v[12]) <> acc_mo THEN
    RAISE EXCEPTION 'S10 chuyển phiếu CHỜ DUYỆT sau khi chốt lương: %', r; END IF;
  pass := pass + 1;

  -- S11 — người đã chốt có phiếu mới chưa chi: vẫn chốt được cho người khác, và phiếu mới KHÔNG bị ghi dấu "đã tính vào lương".
  -- Phiếu CHỜ DUYỆT của người đã chốt: v1 sẽ duyệt và sổ quỹ ra tiền ngay ⇒ từ chối, phiếu giữ nguyên.
  r := pg_temp.chot(thang, ql, ARRAY[v[1], v[3], v[8], v[9], v[12]], 4933, 903, 'qa-chot-i-' || gen_random_uuid(), ql2);
  IF r NOT LIKE '55000 Hoa hồng chưa chi từ sổ quỹ%QAHH12%'
     OR (SELECT approval_status || posting_status FROM public.income_expenses WHERE id = v[12]) <> 'UNAPPROVEDUNPOSTED' THEN
    RAISE EXCEPTION 'S11 tự chi phiếu chờ duyệt của người đã chốt: %', r; END IF;
  -- Cùng phiếu đó nhưng đã mang dấu của kỳ (từng chi rồi bị bỏ duyệt): vẫn từ chối.
  INSERT INTO app_private.salary_commission_inclusions (voucher_id, organization_id, period_month, staff_id, created_by)
  VALUES (v[12], org, thang, ql, chu);
  r := pg_temp.chot(thang, ql, ARRAY[v[1], v[3], v[8], v[9], v[12]], 4933, 903, 'qa-chot-k-' || gen_random_uuid(), ql2);
  IF r NOT LIKE '55000 Hoa hồng chưa chi từ sổ quỹ%QAHH12%' THEN RAISE EXCEPTION 'S11 phiếu có dấu bị bỏ duyệt: %', r; END IF;
  DELETE FROM app_private.salary_commission_inclusions WHERE voucher_id = v[12];
  r := pg_temp.chot(thang, ql, ARRAY[v[1], v[3], v[8], v[9], v[13]], 4934, 903, 'qa-chot-g-' || gen_random_uuid(), ql2);
  IF r <> 'OK' OR EXISTS (SELECT 1 FROM app_private.salary_commission_inclusions WHERE voucher_id = v[13])
     OR NOT EXISTS (SELECT 1 FROM public.salary_monthly WHERE staff_id = ql2 AND period_month = thang AND status = 'LOCKED' AND take_home = 500)
     OR (SELECT take_home FROM public.salary_monthly WHERE staff_id = ql AND period_month = thang) <> 3018 THEN
    RAISE EXCEPTION 'S11 chốt thêm người khi người trước đã chốt: %', r; END IF;
  pass := pass + 1;

  RAISE NOTICE 'ĐẠT % nhóm kiểm', pass;
END
$test$;
