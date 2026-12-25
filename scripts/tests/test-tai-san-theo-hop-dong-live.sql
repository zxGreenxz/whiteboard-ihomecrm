-- npm run test-env:thu-sql -- scripts/tests/test-tai-san-theo-hop-dong-live.sql (ROLLBACK)
-- Tài sản dính liền với hợp đồng: tạo thẳng, ký từ nháp, chuyển phòng, trả phòng, huỷ thanh lý nhầm, quyền, bất biến.
-- Chỉ chạy trên TEST, dữ liệu DEMO.
SET LOCAL statement_timeout = '100s';
DO $test$
DECLARE
  org constant uuid := 'dddd0000-0000-4000-8000-000000000001';
  boundary constant jsonb := '{"state":"VERIFIED","readings":[]}';
  photo constant text := 'https://anh.example.test/storage/v1/object/public/income-expense-attachments/qa/ban.jpg';
  actor uuid; outsider uuid; building uuid; room uuid; room_b uuid; tenant uuid; phone text; day date := public.org_today_v1(org);
  tu_lanh uuid; giuong uuid; k text; c public.contracts%ROWTYPE; h public.asset_handovers%ROWTYPE; e public.contract_exit_cases%ROWTYPE;
  payload jsonb; terms jsonb; parties jsonb; items jsonb; r jsonb; r2 jsonb; draft uuid; doc uuid; req uuid; transfer uuid; n integer; row_text text;
BEGIN
  IF to_regclass('test_env.danh_dau') IS NULL OR NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = org AND is_demo) THEN
    RAISE EXCEPTION 'Chỉ chạy trên TEST với công ty DEMO'; END IF;
  SELECT m.user_id INTO STRICT actor FROM public.organization_memberships m JOIN auth.users u ON u.id = m.user_id
   WHERE m.organization_id = org AND m.status = 'ACTIVE' AND m.member_type = 'OWNER' AND u.email = 'demo.chunha@username.ihomecrm.local';
  SELECT m.user_id INTO STRICT outsider FROM public.organization_memberships m
   WHERE m.status = 'ACTIVE' AND m.organization_id <> org AND NOT EXISTS (SELECT 1 FROM public.organization_memberships x WHERE x.user_id = m.user_id AND x.organization_id = org)
     AND NOT EXISTS (SELECT 1 FROM public.super_admins s WHERE s.user_id = m.user_id) ORDER BY m.user_id LIMIT 1;
  SELECT id INTO STRICT building FROM public.buildings WHERE organization_id = org AND user_id = actor AND deleted_at IS NULL AND NOT coalesce(is_virtual, false) ORDER BY id LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub', actor::text, true), set_config('request.jwt.claims', jsonb_build_object('sub', actor, 'role', 'authenticated')::text, true);

  FOREACH k IN ARRAY ARRAY['hom-nay','tuong-lai','trong','nhap','khong-khai'] LOOP
    room := gen_random_uuid(); tenant := gen_random_uuid(); tu_lanh := gen_random_uuid(); giuong := gen_random_uuid(); phone := '09' || lpad(floor(random()*100000000)::text, 8, '0');
    INSERT INTO public.rooms(id, building_id, organization_id, name, rent_price, deposit_amount, status) VALUES (room, building, org, 'QA-ts-' || room, 1000000, 0, 'AVAILABLE');
    INSERT INTO public.customers(id, organization_id, user_id, full_name, phone) VALUES (tenant, org, actor, 'Khách QA tài sản', phone);
    INSERT INTO public.assets(id, organization_id, user_id, building_id, room_id, name, quantity, condition) VALUES
      (tu_lanh, org, actor, building, room, 'Tủ lạnh', 1, 'GOOD'), (giuong, org, actor, building, room, 'Giường', 1, 'GOOD');
    items := jsonb_build_array(
      jsonb_build_object('asset_id', tu_lanh, 'name', 'Tủ lạnh', 'quantity', 1, 'unit', 'cái', 'condition', 'FAIR', 'note', 'trầy cửa'),
      jsonb_build_object('asset_id', NULL, 'name', ' giường ', 'quantity', 2, 'condition', 'GOOD'),
      jsonb_build_object('name', 'Rèm cửa', 'quantity', 3, 'unit', 'bộ', 'condition', 'NEW'));
    terms := jsonb_build_object('room_id', room, 'signed_date', day, 'start_date', CASE WHEN k = 'tuong-lai' THEN day + 5 ELSE day END, 'end_date', day + 90, 'rent_price', 1000000,
      'total_deposit', 0, 'payment_cycle', 'MONTHLY', 'start_billing_date', CASE WHEN k = 'tuong-lai' THEN day + 5 ELSE day END, 'end_billing_date', day + 10, 'discount_months', 0, 'discount_amount_per_month', 0, 'notes', '');
    payload := jsonb_build_object('contract', terms, 'customers', jsonb_build_array(jsonb_build_object('customer_id', tenant, 'is_representative', true)), 'services', '[]'::jsonb,
      'expected_room_deposit_amount', 0, 'existing_deposit_voucher_ids', '[]'::jsonb);
    IF k IN ('hom-nay','tuong-lai') THEN payload := payload || jsonb_build_object('assets', items, 'asset_photos', jsonb_build_array(photo));
    ELSIF k = 'trong' THEN payload := payload || '{"assets":[],"asset_photos":[]}'::jsonb; END IF;
    req := gen_random_uuid();
    SET LOCAL ROLE authenticated;
    IF k = 'nhap' THEN
      draft := gen_random_uuid(); doc := gen_random_uuid();
      parties := jsonb_build_array(jsonb_build_object('id', tenant, 'full_name', 'Khách QA tài sản', 'phone', phone, 'is_representative', true, 'notes', NULL, 'id_number', NULL));
      BEGIN
        PERFORM public.save_contract_draft(org, building, room, jsonb_build_object('form', terms, 'customers', parties, 'services', '[]'::jsonb, 'use_custom_services', false,
          'assets', '[{"name":"","quantity":1}]'::jsonb), NULL, draft, NULL, gen_random_uuid());
        RAISE EXCEPTION 'Nháp nhận món không tên';
      EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
      PERFORM public.save_contract_draft(org, building, room, jsonb_build_object('form', terms, 'customers', parties, 'services', '[]'::jsonb, 'use_custom_services', false, 'assets', items),
        NULL, draft, NULL, gen_random_uuid());
      RESET ROLE;
      INSERT INTO public.contract_draft_documents(id, draft_id, revision, organization_id, building_id, document_path, template_path, document_sha256, template_sha256, template_snapshot, document_data, created_by)
        VALUES (doc, draft, 1, org, building, 'QA/' || doc, 'QA/template/' || doc, repeat('a', 64), repeat('b', 64), '{}', '{}', actor);
      SET LOCAL ROLE authenticated;
      r := public.sign_and_checkin_contract_draft_v1(org, draft, 1, doc, repeat('a', 64), req, day, true, true, boundary,
        jsonb_build_object('expected_room_deposit_amount', 0, 'existing_deposit_voucher_ids', '[]'::jsonb), NULL, NULL, NULL);
      RESET ROLE;
      SELECT * INTO STRICT c FROM public.contracts WHERE id = (r->>'contract_id')::uuid;
    ELSE
      r := public.create_contract_v2(payload, req::text); r2 := public.create_contract_v2(payload, req::text);
      RESET ROLE;
      IF (r->'contract'->>'id') IS DISTINCT FROM (r2->'contract'->>'id') THEN RAISE EXCEPTION 'Bấm lại tạo hợp đồng thứ hai'; END IF;
      SELECT * INTO STRICT c FROM public.contracts WHERE id = (r->'contract'->>'id')::uuid;
    END IF;
    SELECT count(*) INTO n FROM public.asset_handovers WHERE contract_id = c.id;
    IF k IN ('trong','khong-khai') THEN
      IF n <> 0 OR (SELECT count(*) FROM public.assets WHERE room_id = room) <> 2 THEN RAISE EXCEPTION '% không được sinh biên bản', k; END IF;
      RAISE NOTICE 'ĐẠT tạo hợp đồng: %', k; CONTINUE;
    END IF;
    IF n <> 1 THEN RAISE EXCEPTION '%: cần đúng một biên bản, có %', k, n; END IF;
    SELECT * INTO STRICT h FROM public.asset_handovers WHERE contract_id = c.id;
    IF h.type <> (CASE WHEN k = 'tuong-lai' THEN 'AGREED' ELSE 'CHECK_IN' END) OR h.handover_date <> c.start_date OR h.room_id <> room OR h.building_id <> building
      OR h.user_id <> actor OR h.organization_id <> org OR h.customer_name <> 'Khách QA tài sản' OR h.room_name <> 'QA-ts-' || room OR h.building_name IS NULL
      OR jsonb_typeof(h.items) <> 'object' OR jsonb_array_length(h.items->'items') <> 3 OR h.photos <> (CASE WHEN k = 'nhap' THEN '[]'::jsonb ELSE jsonb_build_array(photo) END) THEN
      RAISE EXCEPTION '%: bản chụp sai %', k, to_jsonb(h); END IF;
    IF k = 'tuong-lai' THEN
      -- Khách chưa nhận phòng: kho tài sản của phòng còn nguyên.
      IF (SELECT string_agg(name || quantity || condition, ',' ORDER BY name) FROM public.assets WHERE room_id = room) <> 'Giường1GOOD,Tủ lạnh1GOOD'
        OR h.items->'items'->2->>'asset_id' IS NOT NULL THEN RAISE EXCEPTION 'AGREED không được đổi kho tài sản'; END IF;
      SET LOCAL ROLE authenticated;
      BEGIN
        PERFORM public.record_asset_handover_v1(org, c.id, room, 'CHECK_IN', day + 5, items, gen_random_uuid());
        RAISE EXCEPTION 'Nhận biên bản ngày tương lai';
      EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
      RESET ROLE;
      RAISE NOTICE 'ĐẠT tạo hợp đồng: %', k; CONTINUE;
    END IF;
    IF (SELECT count(*) FROM public.assets WHERE room_id = room) <> 3
      OR NOT EXISTS (SELECT 1 FROM public.assets WHERE id = tu_lanh AND condition = 'FAIR' AND quantity = 1)
      OR NOT EXISTS (SELECT 1 FROM public.assets WHERE id = giuong AND quantity = 2)
      OR (h.items->'items'->1->>'asset_id')::uuid <> giuong
      OR NOT EXISTS (SELECT 1 FROM public.assets WHERE id = (h.items->'items'->2->>'asset_id')::uuid AND name = 'Rèm cửa' AND quantity = 3 AND condition = 'NEW' AND building_id = building) THEN
      RAISE EXCEPTION '%: kho tài sản không theo biên bản nhận', k; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.asset_handovers x WHERE x.items @> jsonb_build_object('items', jsonb_build_array(jsonb_build_object('asset_id', tu_lanh)))) THEN
      RAISE EXCEPTION 'Không tra được lịch sử theo món'; END IF;
    RAISE NOTICE 'ĐẠT tạo hợp đồng: %', k;
    IF k = 'nhap' THEN CONTINUE; END IF;

    -- Biên bản là bản chụp: đồ trong phòng đổi thì biên bản cũ không đổi.
    row_text := h.items::text;
    UPDATE public.assets SET name = 'Tủ lạnh mới', condition = 'BROKEN' WHERE id = tu_lanh;
    IF (SELECT x.items::text FROM public.asset_handovers x WHERE x.id = h.id) <> row_text THEN RAISE EXCEPTION 'Biên bản đổi theo kho'; END IF;
    BEGIN
      UPDATE public.asset_handovers SET notes = 'sửa' WHERE id = h.id; RAISE EXCEPTION 'Sửa được biên bản đã ghi';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    SET LOCAL ROLE authenticated;
    BEGIN
      INSERT INTO public.asset_handovers(contract_id, type, handover_date, items) VALUES (c.id, 'CHECK_IN', day, '{}'); RAISE EXCEPTION 'Web chèn thẳng được';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
      DELETE FROM public.asset_handovers WHERE id = h.id; RAISE EXCEPTION 'Web xoá thẳng được';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
      PERFORM public.record_asset_handover_v1(org, c.id, room, 'CHECK_OUT', day, items, gen_random_uuid()); RAISE EXCEPTION 'Lập biên bản trả khi khách còn thuê';
    EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
    BEGIN
      PERFORM public.record_asset_handover_v1(org, c.id, room, 'CHECK_IN', day, items || jsonb_build_array(items->0), gen_random_uuid()); RAISE EXCEPTION 'Nhận một món hai lần';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
    BEGIN
      PERFORM public.record_asset_handover_v1(org, c.id, room, 'CHECK_IN', day, items, gen_random_uuid(), '["https://anh.example.test/khac/a.jpg"]'); RAISE EXCEPTION 'Nhận ảnh ngoài kho';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
    BEGIN
      PERFORM public.record_asset_handover_v1(org, c.id, room, 'CHECK_IN', day, '[]', gen_random_uuid()); RAISE EXCEPTION 'Nhận biên bản rỗng';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;

    -- Người công ty khác: không thấy, không ghi, không huỷ.
    PERFORM set_config('request.jwt.claim.sub', outsider::text, true), set_config('request.jwt.claims', jsonb_build_object('sub', outsider, 'role', 'authenticated')::text, true);
    IF EXISTS (SELECT 1 FROM public.asset_handovers WHERE id = h.id) THEN RAISE EXCEPTION 'Công ty khác đọc được biên bản'; END IF;
    BEGIN
      PERFORM public.record_asset_handover_v1(org, c.id, room, 'CHECK_IN', day, items, gen_random_uuid()); RAISE EXCEPTION 'Công ty khác ghi được';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
      PERFORM public.void_asset_handover_v1(org, h.id, 'phá'); RAISE EXCEPTION 'Công ty khác huỷ được';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    PERFORM set_config('request.jwt.claim.sub', actor::text, true), set_config('request.jwt.claims', jsonb_build_object('sub', actor, 'role', 'authenticated')::text, true);

    -- Lập lại biên bản nhận, bấm hai lần cùng mã, rồi huỷ.
    req := gen_random_uuid(); items := jsonb_build_array(jsonb_build_object('asset_id', tu_lanh, 'name', 'Tủ lạnh', 'quantity', 1, 'condition', 'GOOD'));
    r := public.record_asset_handover_v1(org, c.id, room, 'CHECK_IN', day, items, req, jsonb_build_array(photo), ' sửa lại ');
    r2 := public.record_asset_handover_v1(org, c.id, room, 'CHECK_IN', day, items, req, jsonb_build_array(photo), ' sửa lại ');
    IF r->>'id' IS DISTINCT FROM r2->>'id' OR r ? 'request_hash' OR r->>'notes' <> 'sửa lại' THEN RAISE EXCEPTION 'Bấm lại không trả về đúng biên bản: %', r; END IF;
    BEGIN
      PERFORM public.record_asset_handover_v1(org, c.id, room, 'CHECK_IN', day, items, req, '[]', 'khác'); RAISE EXCEPTION 'Dùng lại mã cho nội dung khác';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
      PERFORM public.void_asset_handover_v1(org, (r->>'id')::uuid, '  '); RAISE EXCEPTION 'Huỷ không cần lý do';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
    r2 := public.void_asset_handover_v1(org, (r->>'id')::uuid, 'lập nhầm');
    IF r2->>'voided_at' IS NULL OR r2->>'void_reason' <> 'lập nhầm' OR (r2->>'voided_by')::uuid <> actor THEN RAISE EXCEPTION 'Huỷ biên bản sai'; END IF;
    RESET ROLE;
    BEGIN
      UPDATE public.asset_handovers SET voided_at = NULL, voided_by = NULL, void_reason = NULL WHERE id = (r->>'id')::uuid; RAISE EXCEPTION 'Bỏ huỷ được';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    RAISE NOTICE 'ĐẠT bản chụp, quyền, bấm lại, huỷ biên bản';

    -- Trợ lý Hermes chèn 6 cột với items là chuỗi JSON: phòng, toà, tên khách tự điền.
    INSERT INTO public.asset_handovers(organization_id, user_id, contract_id, type, handover_date, items) VALUES (org, actor, c.id, 'CHECK_IN', day - 1, to_jsonb('{"items":["1 bàn"]}'::text)) RETURNING * INTO h;
    IF h.room_id <> room OR h.building_id <> building OR h.customer_name IS NULL OR h.photos <> '[]' THEN RAISE EXCEPTION 'Dòng của Hermes thiếu phòng'; END IF;

    -- Chuyển phòng: trả đồ ở phòng cũ, nhận ở phòng mới.
    room_b := gen_random_uuid();
    INSERT INTO public.rooms(id, building_id, organization_id, name, rent_price, deposit_amount, status) VALUES (room_b, building, org, 'QA-ts-moi-' || room_b, 1000000, 0, 'AVAILABLE');
    SET LOCAL ROLE authenticated;
    BEGIN
      PERFORM public.record_asset_handover_v1(org, c.id, room_b, 'CHECK_IN', day, items, gen_random_uuid()); RAISE EXCEPTION 'Nhận phòng không thuộc hợp đồng';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
    RESET ROLE;
    INSERT INTO public.contract_transfers(organization_id, contract_id, transfer_type, status, old_room_id, new_room_id, user_id, transfer_date, approved_at)
      VALUES (org, c.id, 'ROOM_CHANGE', 'COMPLETED', room, room_b, actor, day, now()) RETURNING id INTO transfer;
    UPDATE public.contracts SET room_id = room_b, commission_change_reason = 'QA chuyển phòng thử nghiệm' WHERE id = c.id;
    SET LOCAL ROLE authenticated;
    r := public.record_asset_handover_v1(org, c.id, room, 'CHECK_OUT', day, jsonb_build_array(
      jsonb_build_object('asset_id', tu_lanh, 'name', 'Tủ lạnh', 'quantity', 1, 'condition', 'BROKEN', 'result', 'DAMAGED'),
      jsonb_build_object('asset_id', giuong, 'name', 'Giường', 'quantity', 2, 'result', 'MISSING', 'affected_quantity', 1)), gen_random_uuid());
    r2 := public.record_asset_handover_v1(org, c.id, room_b, 'CHECK_IN', day, '[{"name":"Bàn","quantity":1}]', gen_random_uuid());
    BEGIN
      PERFORM public.record_asset_handover_v1(org, c.id, room, 'CHECK_IN', day, items, gen_random_uuid()); RAISE EXCEPTION 'Nhận lại phòng cũ';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
    RESET ROLE;
    IF (r->>'transfer_id')::uuid IS DISTINCT FROM transfer OR (r2->>'transfer_id')::uuid IS DISTINCT FROM transfer OR (r->>'room_id')::uuid <> room OR (r2->>'room_id')::uuid <> room_b
      OR (r->'items'->'items'->0->>'affected_quantity')::int <> 1 OR (r->'items'->'items'->1->>'affected_quantity')::int <> 1 OR r->'items'->'items'->1->>'result' <> 'MISSING' THEN
      RAISE EXCEPTION 'Biên bản chuyển phòng sai % %', r, r2; END IF;
    RAISE NOTICE 'ĐẠT chuyển phòng';

    -- Trả phòng, lập biên bản trả, huỷ thanh lý nhầm.
    r := public.get_org_work_settings_v1(org);
    PERFORM public.set_org_work_settings_v1(org, '{"flags":{"autogen":true,"turnover":true}}'::jsonb, (r->>'version')::bigint);
    SELECT * INTO c FROM public.contracts WHERE id = c.id;
    BEGIN
      SET LOCAL ROLE authenticated;
      PERFORM public.confirm_contract_return_v1(org, c.id, c.updated_at, 'qa:' || gen_random_uuid(), day, 'NATURAL_EXPIRY', 'DEFERRED', NULL, NULL, 'QA');
      RESET ROLE;
      SELECT * INTO STRICT e FROM public.contract_exit_cases WHERE contract_id = c.id;
      SET LOCAL ROLE authenticated;
      r := public.record_asset_handover_v1(org, c.id, room_b, 'CHECK_OUT', day, '[{"name":"Bàn","quantity":1,"result":"OK"}]', gen_random_uuid());
      BEGIN
        PERFORM public.record_asset_handover_v1(org, c.id, room_b, 'CHECK_IN', day, items, gen_random_uuid()); RAISE EXCEPTION 'Nhận phòng sau khi đã trả';
      EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
      RESET ROLE;
      IF (r->>'exit_case_id')::uuid IS DISTINCT FROM e.id OR r->>'transfer_id' IS NOT NULL THEN RAISE EXCEPTION 'Biên bản trả không nối hồ sơ: %', r; END IF;
      RAISE NOTICE 'ĐẠT biên bản trả phòng';
    END;
    SET LOCAL ROLE authenticated;
    BEGIN
      PERFORM public.cancel_contract_exit_case_v1(e.id, e.version, 'QA huỷ nhầm');
      n := 1;
    EXCEPTION WHEN SQLSTATE '55000' THEN
      n := 0; RAISE NOTICE 'BỎ QUA huỷ thanh lý qua RPC: %', SQLERRM;
    END;
    RESET ROLE;
    IF n = 1 THEN
      SELECT * INTO STRICT h FROM public.asset_handovers WHERE id = (r->>'id')::uuid;
      IF h.voided_at IS NULL OR h.void_reason <> 'Huỷ thanh lý nhầm' OR h.voided_by <> actor THEN RAISE EXCEPTION 'Biên bản trả còn hiệu lực sau khi huỷ thanh lý'; END IF;
      IF EXISTS (SELECT 1 FROM public.asset_handovers x WHERE x.contract_id = c.id AND x.type = 'CHECK_IN' AND x.room_id = room_b AND x.voided_at IS NOT NULL) THEN RAISE EXCEPTION 'Huỷ lan sang biên bản nhận'; END IF;
      RAISE NOTICE 'ĐẠT huỷ thanh lý nhầm';
    END IF;
  END LOOP;
END
$test$;
