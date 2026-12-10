-- Bảng kê phiếu chi Zalo — review #612 Nit A (10/12/2026): bảng kê chỉ có MỘT dòng chi và không có dòng thu hồi ⇒ LUÔN bản xem trước + «ok».
--   Vì sao: kênh cấp mã lệnh bảng kê cho mọi tin lập phiếu chi kèm 1–6 ảnh; một hoá đơn lẻ 2–6 ảnh mà mô hình đi nhầm sang
--   expense.statement_create và tự điền totals (kể cả totals.paid) thì thân 20261209144613 coi là «khớp» và ghi phiếu ngay, không ai «ok»
--   (lệnh MỘT ảnh đã bị ép xem trước từ review #612 C1; khe còn lại là 2–6 ảnh, có từ Đợt 3a với 2 ảnh).
--   Sửa: đúng MỘT điều kiện ở cổng xem trước của bước ghi app_private.hermes_statement_write_v1 — items dài 1 và không có incomes ⇒ không
--   tự ghi, bất kể số ảnh và totals; ghi sau «ok» do worker ghi nhận cho đúng ảnh chụp hiện tại (đường «ok» của Đợt 3 / 3a, không đổi).
--   Không đổi: điều kiện khớp, luật dính, câu hỏi tên / hạng mục / sổ, khoá kỳ, nghi trùng, quyền, kế hoạch gắn (bound_params / bound_input),
--   khuôn bản xem trước / biên nhận, mã đợt và huỷ đợt. Bảng từ hai dòng chi, hoặc một dòng chi kèm dòng thu hồi, khớp số ⇒ tự ghi như cũ.
-- THỨ TỰ ÁP: sau 20261209144613_hermes_statement_batch_cancel_v1. Chỉ thay thân một hàm (dựng từ thân production md5 77190efe…);
-- không đổi bảng, chữ ký, quyền, dữ liệu. Ghim md5 thân đang chạy sau 20261209144613 hoặc thân của chính file ⇒ áp lại được (idempotent).
-- SQL mới chạy đúng với connector / worker / adapter đang chạy (2c1e732e8): bản xem trước của bảng một dòng cùng khuôn mọi bản xem trước
-- khác, connector dựng tin xem trước tất định, worker ghi nhận «ok» như cũ. Không cần phát hành connector cùng lúc.
-- Lùi: KHÔNG áp lại tệp cũ; viết MỘT migration tiến mới dựng lại thân 20261209144613 của bước ghi (ghim md5 thân của tệp này). Lệnh đã có
-- bản xem trước theo luật này vẫn chờ «ok» sau khi lùi (dấu dính preview_code) — không ghi sai gì.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';

DO $requires$
DECLARE pins constant text[][]:=ARRAY[
  ARRAY['app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb)','77190efea4a42d392956077f32191150','5b0334da086462284d25ca4d6dbc1598'],
  ARRAY['app_private.hermes_statement_photos_ok_v1(jsonb)','5fbe44f2d1bf317126cc25e8dda990fe','5fbe44f2d1bf317126cc25e8dda990fe'],
  ARRAY['app_private.hermes_statement_plan_v1(jsonb)','0d6b5fe92971ab67624889fcf79f66fd','0d6b5fe92971ab67624889fcf79f66fd'],
  ARRAY['app_private.hermes_store_bind_expense_statement_v1(jsonb)','59ecea12073218587b3c2999c8601184','59ecea12073218587b3c2999c8601184'],
  ARRAY['app_private.hermes_statement_context_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)','9a672199347a3affc1b7c9b80a54301a','9a672199347a3affc1b7c9b80a54301a'],
  ARRAY['app_private.hermes_statement_income_resolve_v1(uuid,uuid[],jsonb,jsonb,uuid[])','fae36f26d48fd8e66849e3cd6c579dce','fae36f26d48fd8e66849e3cd6c579dce'],
  ARRAY['app_private.hermes_statement_income_types_v1(uuid)','dcffee954b7ec908bf8689754577c2b7','dcffee954b7ec908bf8689754577c2b7'],
  ARRAY['app_private.hermes_statement_income_right_v1(uuid,uuid,uuid,uuid[])','209423439ac48e2f599237ca96011c4e','209423439ac48e2f599237ca96011c4e'],
  ARRAY['app_private.hermes_statement_income_category_ok_v1(uuid,uuid)','3629cdd191c054becd55639258dc3855','3629cdd191c054becd55639258dc3855'],
  ARRAY['public.hermes_zalo_expense_statement_preview_sent_v1(uuid,uuid,uuid,text,text,text,bigint)','7443192e535505a2b43c3d54a79e7fab','7443192e535505a2b43c3d54a79e7fab'],
  ARRAY['public.hermes_zalo_expense_statement_consent_v1(uuid,uuid,uuid,text,text,bigint,text,bigint,text,text)','05728f2e5826a19d928ad886b4c8f44f','05728f2e5826a19d928ad886b4c8f44f'],
  ARRAY['public.hermes_zalo_expense_statement_draft_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb,jsonb)','9aa0a9dc4caccd548eab563f5e10271c','9aa0a9dc4caccd548eab563f5e10271c'],
  ARRAY['public.hermes_zalo_expense_statement_order_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb)','2f3d93445c93ab0ce1e65b639aefaa07','2f3d93445c93ab0ce1e65b639aefaa07'],
  ARRAY['app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean)','9890c2eb5e36507484a79e466e2b4a0b','9890c2eb5e36507484a79e466e2b4a0b'],
  ARRAY['app_private.hermes_statement_date_said_v1(text,date,text)','2727a55f49dfbd34afe1948f28371336','2727a55f49dfbd34afe1948f28371336']];
  i int; wrapper text;
BEGIN
  IF to_regclass('app_private.hermes_expense_statement_orders') IS NULL OR to_regclass('app_private.hermes_action_receipts') IS NULL
    OR to_regprocedure('app_private.hermes_action_receipt_begin_v1(jsonb,text,uuid,jsonb)') IS NULL
    OR to_regprocedure('app_private.hermes_action_receipt_finish_v1(jsonb,text,uuid,jsonb,text,text)') IS NULL
    OR to_regprocedure('app_private.hermes_expense_reason_v1(text,text,text)') IS NULL
    -- Cột của Đợt 3 / 3a / 3b mà bước ghi đọc và ghi (bản xem trước + «ok», luật dính, mã đợt).
    OR (SELECT count(*) FROM pg_attribute WHERE attrelid='app_private.hermes_expense_statement_orders'::regclass AND NOT attisdropped
      AND attname IN ('preview_code','preview_line','preview_snapshot','consent_code','consented_at','confirm_required','review_required',
        'bound_params','bound_input','asked_rows','batch_code','batch_vouchers','written_at','cancelled_at'))<>14 THEN
    RAISE EXCEPTION 'hermes_statement_single_row_preview_dependency_invalid'; END IF;
  FOR i IN 1..array_length(pins,1) LOOP
    IF COALESCE((SELECT md5(replace(p.prosrc,chr(13),'')) FROM pg_proc p WHERE p.oid=to_regprocedure(pins[i][1])),'') NOT IN (pins[i][2],pins[i][3])
      THEN RAISE EXCEPTION 'hermes_statement_single_row_preview_body_drift'; END IF;
  END LOOP;
  -- Vỏ bảng kê không đổi (20261209083407): bối cảnh → lõi giải → giải thu hồi → bước ghi.
  SELECT pg_get_functiondef(p.oid) INTO wrapper FROM pg_proc p
    WHERE p.oid=to_regprocedure('public.hermes_expense_statement_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)') AND p.prosqlbody IS NOT NULL AND NOT p.prosecdef;
  IF wrapper IS NULL OR position('hermes_statement_context_v1' IN wrapper)=0 OR position('hermes_statement_income_resolve_v1' IN wrapper)=0
    OR position('problems' IN wrapper)=0 OR position('hermes_statement_write_v1' IN wrapper)=0 THEN RAISE EXCEPTION 'hermes_statement_single_row_preview_body_drift'; END IF;
END $requires$;

-- Bước ghi (thay thân 20261209144613): thêm đúng một điều kiện ở cổng xem trước (tìm «Nit A» trong thân); mọi dòng khác giữ nguyên byte.
CREATE OR REPLACE FUNCTION app_private.hermes_statement_write_v1(p_binding jsonb,p_request_id uuid,p_params jsonb,p_upload_id uuid,context jsonb,resolution jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE org uuid:=(context->>'organizationId')::uuid; actor uuid:=auth.uid(); action constant text:='expense.statement_create';
  plan jsonb; item jsonb; target jsonb; f jsonb; saved public.income_expenses; stored storage.objects; stage_name text; issuer text;
  verified_refs jsonb:='[]'; vouchers jsonb:='[]'; result jsonb; receipt jsonb; n int; failed_item int; amount numeric; con text;
  source_rows jsonb; lock_facts jsonb; why text; o app_private.hermes_expense_statement_orders; prior record; dups jsonb:='[]';
  shown jsonb; shown_rows jsonb:='[]'; label_key text; label_value text; snapshot jsonb; new_code text; new_line text; voucher_day date;
  has_incomes boolean:=false; income_mode text; n_items int; base jsonb; cashbook_id uuid; income_items jsonb:='[]'; income_rows jsonb:='[]';
  income_vouchers jsonb:='[]'; income_total numeric:=0; lock_items jsonb; usable_names jsonb; asked jsonb;
  matched boolean; expense_total numeric; recovered_total numeric; net numeric; pick_problems jsonb:='[]'; asked_now int[]; gaps jsonb:='[]';
  batch_snapshot jsonb; new_batch text; seen jsonb;
BEGIN
  IF context->>'kind' IS DISTINCT FROM 'ready' THEN RETURN context; END IF;
  -- Đợt 3b: đợt đã huỷ ⇒ lệnh gốc không bao giờ ghi lại. Hàm gắn đã chặn; gọi lại bằng grant cũ thì context phát lại biên nhận gốc (không ghi
  -- gì). Chốt phòng thủ này chỉ chạy khi lệnh đã huỷ mà không còn biên nhận (review #612 Nit 6: đột biến bỏ chốt này là tương đương).
  IF EXISTS(SELECT 1 FROM app_private.hermes_expense_statement_orders x WHERE x.order_id=p_request_id AND x.cancelled_at IS NOT NULL) THEN
    RETURN jsonb_build_object('kind','rejected','reason','statement_cancelled'); END IF;
  -- MỌI nhánh từ chối / hỏi lại TRƯỚC khi ghi đặt needs_resolution (lô chưa có phiếu nào) ⇒ lệnh mới kèm cùng hai ảnh làm mới được lệnh.
  -- Bất biến: lệnh đã có biên nhận không bao giờ được làm mới (hàm nhận lệnh kiểm biên nhận), nên lô đã ghi không gắn được kế hoạch mới.
  -- Đợt 3a, review #609 N1 + N2 (người điều phối chốt 09/12/2026): đối chiếu SỐ chỉ cần kế hoạch, không cần bản giải ⇒ làm TRƯỚC mọi nhánh,
  -- kể cả câu hỏi tên. Số liệu KHỚP ⇔ số dòng, tổng chi, khoản thu hồi (= −totals.offset; không có dòng thu hồi ⇒ 0) và thực trả (chi − thu
  -- hồi) ĐỌC trên ảnh đều có và bằng đúng tổng của các dòng; thiếu số nào (mô hình đọc không được ⇒ null) là chưa khớp. Chưa khớp ⇒ gaps nêu
  -- từng chỗ [{key, read, rows}] (câu hỏi tên của lượt này nêu luôn) và BẬT NGAY dấu dính review_required (xem cổng xem trước bên dưới).
  plan:=app_private.hermes_statement_plan_v1(p_params);
  -- Review #612 C1: lệnh MỘT ảnh không thể có ảnh chuyển khoản riêng ⇒ «thực trả» mô hình điền không có chứng từ ⇒ số đọc dùng để so (seen)
  -- bỏ paid (đọc không được) ⇒ chưa khớp ⇒ bản xem trước + «ok» + dấu dính. Kế hoạch (plan: bản ghi bound_params / preview_snapshot, totals
  -- trả về) giữ nguyên tham số; connector đã bỏ paid y hệt (normalizeExpenseStatementInput) nên totals trả về khớp tham số của nó.
  IF plan IS NOT NULL THEN
    seen:=CASE WHEN jsonb_array_length(plan->'photos')<2 THEN (plan->'totals')-'paid' ELSE plan->'totals' END;
    n_items:=jsonb_array_length(plan->'items');
    SELECT COALESCE(sum((v->>'amount')::numeric),0) INTO expense_total FROM jsonb_array_elements(plan->'items') v;
    SELECT COALESCE(sum((v->>'amount')::numeric),0) INTO recovered_total FROM jsonb_array_elements(COALESCE(plan->'incomes','[]'::jsonb)) v;
    net:=expense_total-recovered_total;
    matched:=COALESCE((seen->>'count')::numeric=n_items AND (seen->>'expense')::numeric=expense_total
      AND (seen->>'offset')::numeric=-recovered_total AND (seen->>'paid')::numeric=net,false);
    IF NOT matched THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object('key',g.k,'read',seen->g.k,'rows',g.v) ORDER BY g.i),'[]'::jsonb) INTO gaps
        FROM (VALUES (1,'count',n_items::numeric),(2,'expense',expense_total),(3,'offset',-recovered_total),(4,'paid',net)) g(i,k,v)
        WHERE (seen->>g.k)::numeric IS DISTINCT FROM g.v;
      UPDATE app_private.hermes_expense_statement_orders SET review_required=true WHERE order_id=p_request_id;
    END IF;
  END IF;
  -- Đợt 3a (09/12/2026): vỏ gom MỌI chỗ vướng tên / hạng mục / sổ của cả bảng vào problems (mỗi chỗ kèm item) ⇒ MỘT câu hỏi; các dòng bảng kê
  -- vừa hỏi nhớ ở asked_rows để tin kết quả nêu lại.
  IF resolution->>'status' IS DISTINCT FROM 'resolved' THEN
    IF resolution->>'status'='unresolved' THEN
      -- Giải lại từng dòng không ra chỗ nào (vướng chỉ ở mức cả lô) ⇒ một chỗ như cũ, không kèm problems rỗng. Đúng MỘT chỗ ⇒ khuôn một
      -- chỗ của bản trước Đợt 3a (chỗ đó, kèm item): connector bản trước chỉ nhận khuôn này (cửa sổ phát hành: migration áp trước connector).
      IF jsonb_typeof(resolution->'problems') IS DISTINCT FROM 'array' OR jsonb_array_length(resolution->'problems')=0 THEN
        resolution:=resolution-'problems';
      ELSIF jsonb_array_length(resolution->'problems')=1 THEN
        resolution:=jsonb_build_object('status',resolution->'status')||(resolution->'problems'->0); END IF;
      SELECT array_agg(DISTINCT z.s) INTO asked_now FROM (
        SELECT CASE WHEN y.k<=jsonb_array_length(plan->'items') THEN (plan->'items'->(y.k-1)->>'sourceRow')::int
          ELSE (plan->'incomes'->(y.k-jsonb_array_length(plan->'items')-1)->>'sourceRow')::int END s
        FROM (SELECT (x->>'item')::int k FROM jsonb_array_elements(COALESCE(resolution->'problems',jsonb_build_array(resolution))) x WHERE x ? 'item') y) z WHERE z.s IS NOT NULL;
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true,
        asked_rows=ARRAY(SELECT DISTINCT r FROM unnest(COALESCE(asked_rows,'{}'::int[])||COALESCE(asked_now,'{}'::int[])) r ORDER BY r) WHERE order_id=p_request_id;
      -- Review #609 N2: số cũng chưa khớp ⇒ kèm gaps (connector nêu chỗ lệch và báo trước lượt sau là bản xem trước + «ok»). Khớp ⇒ không có
      -- khoá gaps (đúng khuôn của bản trước). Connector bản trước không bao giờ gửi kế hoạch lệch số, trừ ca không có dòng thu hồi mà
      -- totals.offset âm (connector đó chỉ kiểm offset khi có dòng thu hồi).
      RETURN (resolution-'status')||jsonb_build_object('kind','needs_input','reason','name_unresolved')
        ||CASE WHEN jsonb_array_length(gaps)>0 THEN jsonb_build_object('gaps',gaps) ELSE '{}'::jsonb END; END IF;
    UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
    RETURN jsonb_build_object('kind','rejected','reason',COALESCE(resolution->>'reason','not_allowed'));
  END IF;
  has_incomes:=COALESCE(plan ? 'incomes',false);
  -- Đợt 4: dòng thu hồi đã giải phải khớp ĐÚNG kế hoạch (cùng số dòng, cùng số dòng bảng kê theo thứ tự); kế hoạch không có dòng thu hồi thì
  -- bản giải không được có.
  IF plan IS NULL OR jsonb_typeof(resolution#>'{resolved,items}') IS DISTINCT FROM 'array'
    OR jsonb_array_length(resolution#>'{resolved,items}')<>jsonb_array_length(plan->'items')
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(resolution#>'{resolved,items}') v
      WHERE v->>'voucherDate' IS DISTINCT FROM resolution#>>'{resolved,items,0,voucherDate}')
    OR (COALESCE((resolution->'resolved') ? 'incomes',false) IS DISTINCT FROM has_incomes)
    OR (has_incomes AND (jsonb_typeof(resolution#>'{resolved,incomes}') IS DISTINCT FROM 'array'
      OR jsonb_array_length(resolution#>'{resolved,incomes}')<>jsonb_array_length(plan->'incomes')
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(plan->'incomes') WITH ORDINALITY x(v,i)
        WHERE (resolution#>'{resolved,incomes}')->(x.i::int-1)->'sourceRow' IS DISTINCT FROM x.v->'sourceRow'))) THEN
    UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
    RETURN jsonb_build_object('kind','rejected','reason','invalid_params');
  END IF;
  FOR n IN 0..jsonb_array_length(plan->'items')-1 LOOP
    target:=resolution#>'{resolved,items}'->n; item:=context->'items'->n;
    IF NOT COALESCE((context->'buildingIds') ? (target->>'buildingId'),false) OR target->>'typeId' IS NULL
      OR NOT COALESCE(app_private.hermes_expense_category_ok_v1(org,(target->>'typeId')::uuid),false)
      OR ((target ? 'roomId') AND NOT EXISTS(SELECT 1 FROM public.rooms r WHERE r.id=(target->>'roomId')::uuid AND r.building_id=(target->>'buildingId')::uuid
        AND r.organization_id=org AND r.deleted_at IS NULL))
      OR target->>'cashbookId' IS NULL OR target->>'voucherDate' IS NULL OR target->>'periodStart' IS NULL OR target->>'periodEnd' IS NULL THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','rejected','reason','not_allowed');
    END IF;
    IF NOT COALESCE(app_private.hermes_expense_cashbook_ok_v1(org,actor,(target->>'cashbookId')::uuid),false) THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','rejected','reason','cashbook_not_held');
    END IF;
    -- Đợt 3a: hạng mục người gửi nêu khác hạng mục đã giải ⇒ gom vào câu hỏi chung (kèm số khoản), không hỏi từng dòng.
    IF item ? 'category' AND public.hermes_name_fold_v1(item->>'category') IS DISTINCT FROM public.hermes_name_fold_v1(target->>'typeName') THEN
      pick_problems:=pick_problems||jsonb_build_array(jsonb_build_object('field','category','wanted',item->>'category',
        'why','ambiguous','candidates',jsonb_build_array(jsonb_build_object('name',left(target->>'typeName',120))),'more',false,'item',n+1)); CONTINUE; END IF;
    -- Nghi trùng (05/12/2026, Đợt 3): phiếu đang hiệu lực LẬP trong 60 ngày qua (created_at) của MỌI người lập trong công ty, ở đúng toà của
    -- dòng (toà thuộc buildingIds của người gửi), cùng phòng, sổ, số tiền, nội dung, hạng mục. Không chặn: nêu trong bản xem trước, người gửi
    -- trả lời «ok» là vẫn lập. Mã phiếu và ngày lập chỉ nêu khi người gửi là người lập phiếu cũ hoặc được xem phiếu ở phạm vi đó (quyền
    -- income_expenses.view của CRM theo toà / sổ / toàn công ty); không thì chỉ nêu số dòng nghi trùng.
    SELECT ie.code,ie.voucher_date,ie.created_at,ie.user_id,ie.building_id,ie.account_id INTO prior FROM public.income_expenses ie
      WHERE ie.organization_id=org AND ie.type='EXPENSE' AND ie.deleted_at IS NULL AND ie.approval_status<>'CANCELLED'
        AND ie.created_at>=now()-interval '60 days' AND (context->'buildingIds') ? ie.building_id::text
        AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
        AND ie.account_id=(target->>'cashbookId')::uuid
        AND ie.total_amount=(item->>'amount')::numeric AND public.hermes_name_fold_v1(ie.name)=public.hermes_name_fold_v1(item->>'content')
        AND EXISTS(SELECT 1 FROM public.income_expense_items line WHERE line.income_expense_id=ie.id AND line.income_expense_type_id=(target->>'typeId')::uuid
          AND line.amount=(item->>'amount')::numeric)
      ORDER BY ie.created_at DESC,ie.id LIMIT 1;
    IF FOUND THEN
      IF prior.user_id=actor OR EXISTS(SELECT 1 FROM app_private.authorized_scope_v3('income_expenses.view',org) s
          WHERE s.org_wide OR prior.building_id=ANY(s.building_ids) OR prior.account_id=ANY(s.cashbook_ids)) THEN
        dups:=dups||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow','code',COALESCE(NULLIF(left(btrim(prior.code),120),''),'(chưa có mã)'),
          'voucherDate',to_char(COALESCE(prior.voucher_date,(prior.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),'YYYY-MM-DD')));
      ELSE
        dups:=dups||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow'));
      END IF;
      -- Đợt 3b (review #609 L2-4): bật dấu dính NGAY khi gặp nghi trùng ⇒ các nhánh trả sớm phía sau (phòng thủ not_allowed /
      -- cashbook_not_held, dòng thu hồi ngoài toà) không bỏ sót dấu.
      UPDATE app_private.hermes_expense_statement_orders SET review_required=true WHERE order_id=p_request_id;
    END IF;
    -- Dòng của bản xem trước: tên đã giải (không ký tự điều khiển, ≤ 200 ký tự).
    shown:=jsonb_build_object('sourceRow',item->'sourceRow','amount',item->'amount');
    FOREACH label_key IN ARRAY ARRAY['building','room','content','category','cashbook'] LOOP
      label_value:=CASE label_key WHEN 'building' THEN target->>'buildingName'
        WHEN 'room' THEN CASE WHEN target->>'roomId' IS NOT NULL THEN COALESCE(target->>'roomName','') END
        WHEN 'content' THEN item->>'content' WHEN 'category' THEN target->>'typeName' ELSE target->>'cashbookName' END;
      CONTINUE WHEN label_value IS NULL AND label_key='room';
      shown:=shown||jsonb_build_object(label_key,COALESCE(NULLIF(btrim(left(regexp_replace(COALESCE(label_value,''),'[[:cntrl:]]+',' ','g'),200)),''),'(chưa đặt tên)'));
    END LOOP;
    shown_rows:=shown_rows||jsonb_build_array(shown);
  END LOOP;
  -- Đợt 3a: n_items, matched, gaps đã tính ở đầu hàm (kế hoạch hợp lệ ⇒ có đủ).
  -- Đợt 4: dòng thu hồi ⇒ phiếu THU vào ĐÚNG sổ (một sổ) và ngày lập / kỳ của các phiếu chi trong bảng.
  -- Đợt 3a: các dòng chi ở nhiều sổ mà có dòng thu hồi ⇒ câu hỏi MỘT sổ cho cả bảng gom cùng các câu hỏi hạng mục (không số khoản); hạng mục
  -- THU của dòng thu hồi xét sau khi có sổ (quyền lập phiếu thu theo sổ).
  IF has_incomes AND (SELECT count(DISTINCT v->>'cashbookId') FROM jsonb_array_elements(resolution#>'{resolved,items}') v)<>1 THEN
      pick_problems:=pick_problems||jsonb_build_array(jsonb_build_object('field','cashbook','wanted','','why','unspecified',
        'candidates',(SELECT COALESCE(jsonb_agg(jsonb_build_object('name',x.name) ORDER BY x.name),'[]'::jsonb) FROM (
          SELECT DISTINCT COALESCE(NULLIF(btrim(left(regexp_replace(COALESCE(v->>'cashbookName',''),'[[:cntrl:]]+',' ','g'),120)),''),'(chưa đặt tên)') name
            FROM jsonb_array_elements(resolution#>'{resolved,items}') v ORDER BY 1 LIMIT 8) x),
        'more',(SELECT count(DISTINCT v->>'cashbookId') FROM jsonb_array_elements(resolution#>'{resolved,items}') v)>8));
  ELSIF has_incomes THEN
    base:=resolution#>'{resolved,items,0}'; cashbook_id:=(base->>'cashbookId')::uuid;
    FOR n IN 0..jsonb_array_length(plan->'incomes')-1 LOOP
      target:=resolution#>'{resolved,incomes}'->n;
      IF NOT COALESCE((context->'buildingIds') ? (target->>'buildingId'),false)
        OR ((target ? 'roomId') AND NOT EXISTS(SELECT 1 FROM public.rooms r WHERE r.id=(target->>'roomId')::uuid AND r.building_id=(target->>'buildingId')::uuid
          AND r.organization_id=org AND r.deleted_at IS NULL)) THEN
        UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
        RETURN jsonb_build_object('kind','rejected','reason','not_allowed');
      END IF;
    END LOOP;
    -- Thiếu quyền lập phiếu thu ở sổ / toà (theo hàm ghi web) ⇒ không chặn: «ok» chỉ lập phiếu chi, khoản thu hồi lập trên web.
    income_mode:=CASE WHEN COALESCE(app_private.hermes_statement_income_right_v1(org,actor,cashbook_id,
      ARRAY(SELECT DISTINCT (v->>'buildingId')::uuid FROM jsonb_array_elements(resolution#>'{resolved,incomes}') v)),false) THEN 'create' ELSE 'skipped' END;
    FOR n IN 0..jsonb_array_length(plan->'incomes')-1 LOOP
      target:=resolution#>'{resolved,incomes}'->n; item:=plan->'incomes'->n;
      income_total:=income_total+(item->>'amount')::numeric;
      IF income_mode='create' THEN
        -- Hỏi hạng mục THU, hoặc hạng mục đã giải không qua hàm kiểm (bản giải lệch tập bước ghi) ⇒ hỏi lại ĐÚNG dòng thu hồi, chỉ với hạng mục
        -- THU dùng được của công ty (review #588 N1): ứng viên của bộ giải lọc qua hàm kiểm, không còn ứng viên thì các hạng mục dùng được.
        IF target ? 'pick' OR target->>'typeId' IS NULL
          OR NOT COALESCE(app_private.hermes_statement_income_category_ok_v1(org,(target->>'typeId')::uuid),false) THEN
          UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
          SELECT COALESCE(jsonb_agg(left(t.name,120) ORDER BY t.sort_order NULLS LAST,t.name,t.id),'[]'::jsonb) INTO usable_names
            FROM public.income_expense_types t WHERE t.organization_id=org AND app_private.hermes_statement_income_category_ok_v1(org,t.id);
          IF target ? 'pick' THEN
            SELECT COALESCE(jsonb_agg(x.c ORDER BY x.i),'[]'::jsonb) INTO asked
              FROM jsonb_array_elements(COALESCE(target#>'{pick,candidates}','[]'::jsonb)) WITH ORDINALITY x(c,i) WHERE usable_names ? (x.c->>'name');
            IF jsonb_array_length(asked)=jsonb_array_length(COALESCE(target#>'{pick,candidates}','[]'::jsonb)) THEN
              pick_problems:=pick_problems||jsonb_build_array((target->'pick')||jsonb_build_object('item',n_items+n+1)); CONTINUE;
            END IF;
          ELSE
            asked:='[]'::jsonb;
          END IF;
          IF jsonb_array_length(asked)=0 THEN
            SELECT COALESCE(jsonb_agg(jsonb_build_object('name',x.v) ORDER BY x.i),'[]'::jsonb) INTO asked
              FROM jsonb_array_elements_text(usable_names) WITH ORDINALITY x(v,i) WHERE x.i<=8;
          END IF;
          pick_problems:=pick_problems||jsonb_build_array(jsonb_build_object('field','category',
            'wanted',COALESCE(target#>>'{pick,wanted}',left(btrim(item->>'category'),200),''),
            'why',COALESCE(target#>>'{pick,why}',CASE WHEN item ? 'category' THEN 'not_visible' ELSE 'unspecified' END),
            'candidates',asked,'more',jsonb_array_length(usable_names)>jsonb_array_length(asked),'item',n_items+n+1)); CONTINUE;
        END IF;
        IF item ? 'category' AND public.hermes_name_fold_v1(item->>'category') IS DISTINCT FROM public.hermes_name_fold_v1(target->>'typeName') THEN
          pick_problems:=pick_problems||jsonb_build_array(jsonb_build_object('field','category','wanted',item->>'category',
            'why','ambiguous','candidates',jsonb_build_array(jsonb_build_object('name',left(target->>'typeName',120))),'more',false,'item',n_items+n+1)); CONTINUE; END IF;
        -- Nghi trùng như dòng chi, trên phiếu THU đang hiệu lực (cùng toà, phòng, sổ, số tiền, nội dung, hạng mục; 60 ngày theo created_at).
        SELECT ie.code,ie.voucher_date,ie.created_at,ie.user_id,ie.building_id,ie.account_id INTO prior FROM public.income_expenses ie
          WHERE ie.organization_id=org AND ie.type='INCOME' AND ie.deleted_at IS NULL AND ie.approval_status<>'CANCELLED'
            AND ie.created_at>=now()-interval '60 days' AND (context->'buildingIds') ? ie.building_id::text
            AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
            AND ie.account_id=cashbook_id
            AND ie.total_amount=(item->>'amount')::numeric AND public.hermes_name_fold_v1(ie.name)=public.hermes_name_fold_v1(item->>'content')
            AND EXISTS(SELECT 1 FROM public.income_expense_items line WHERE line.income_expense_id=ie.id AND line.income_expense_type_id=(target->>'typeId')::uuid
              AND line.amount=(item->>'amount')::numeric)
          ORDER BY ie.created_at DESC,ie.id LIMIT 1;
        IF FOUND THEN
          IF prior.user_id=actor OR EXISTS(SELECT 1 FROM app_private.authorized_scope_v3('income_expenses.view',org) s
              WHERE s.org_wide OR prior.building_id=ANY(s.building_ids) OR prior.account_id=ANY(s.cashbook_ids)) THEN
            dups:=dups||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow','code',COALESCE(NULLIF(left(btrim(prior.code),120),''),'(chưa có mã)'),
              'voucherDate',to_char(COALESCE(prior.voucher_date,(prior.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),'YYYY-MM-DD'))||CASE WHEN item ? 'part' THEN jsonb_build_object('part',item->'part') ELSE '{}'::jsonb END);
          ELSE
            dups:=dups||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow')||CASE WHEN item ? 'part' THEN jsonb_build_object('part',item->'part') ELSE '{}'::jsonb END);
          END IF;
          UPDATE app_private.hermes_expense_statement_orders SET review_required=true WHERE order_id=p_request_id;
        END IF;
        income_items:=income_items||jsonb_build_array(jsonb_build_object('voucherDate',base->'voucherDate','periodStart',base->'periodStart',
          'periodEnd',base->'periodEnd','buildingId',target->'buildingId','buildingName',target->'buildingName','roomId',target->'roomId',
          'typeId',target->'typeId','cashbookId',base->'cashbookId','cashbookName',base->'cashbookName'));
      END IF;
      shown:=jsonb_build_object('sourceRow',item->'sourceRow','amount',item->'amount')||CASE WHEN item ? 'part' THEN jsonb_build_object('part',item->'part') ELSE '{}'::jsonb END;
      FOREACH label_key IN ARRAY ARRAY['building','room','content','category','cashbook'] LOOP
        CONTINUE WHEN label_key='category' AND income_mode<>'create';
        label_value:=CASE label_key WHEN 'building' THEN target->>'buildingName'
          WHEN 'room' THEN CASE WHEN target->>'roomId' IS NOT NULL THEN COALESCE(target->>'roomName','') END
          WHEN 'content' THEN item->>'content' WHEN 'category' THEN target->>'typeName' ELSE base->>'cashbookName' END;
        CONTINUE WHEN label_value IS NULL AND label_key='room';
        shown:=shown||jsonb_build_object(label_key,COALESCE(NULLIF(btrim(left(regexp_replace(COALESCE(label_value,''),'[[:cntrl:]]+',' ','g'),200)),''),'(chưa đặt tên)'));
      END LOOP;
      income_rows:=income_rows||jsonb_build_array(shown);
    END LOOP;
  END IF;
  -- Review #609 N1: nghi trùng phiếu đã có hay thiếu quyền lập phiếu thu đã phát hiện ở lượt này ⇒ cũng bật dấu dính (số lệch đã bật ở đầu
  -- hàm), kể cả khi lượt này còn trả câu hỏi hạng mục / sổ hay từ chối vì kỳ đã chốt: lượt sau của lệnh luôn qua bản xem trước + «ok».
  IF jsonb_array_length(dups)>0 OR COALESCE(income_mode,'')='skipped' THEN
    UPDATE app_private.hermes_expense_statement_orders SET review_required=true WHERE order_id=p_request_id; END IF;
  -- Đợt 3a: mọi câu hỏi hạng mục (dòng chi nêu hạng mục khác bản giải, dòng thu hồi chưa chọn được hạng mục THU) gom thành MỘT needs_input.
  IF jsonb_array_length(pick_problems)>0 THEN
      SELECT array_agg(DISTINCT z.s) INTO asked_now FROM (
        SELECT CASE WHEN y.k<=jsonb_array_length(plan->'items') THEN (plan->'items'->(y.k-1)->>'sourceRow')::int
          ELSE (plan->'incomes'->(y.k-jsonb_array_length(plan->'items')-1)->>'sourceRow')::int END s
        FROM (SELECT (x->>'item')::int k FROM jsonb_array_elements(pick_problems) x WHERE x ? 'item') y) z WHERE z.s IS NOT NULL;
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true,
        asked_rows=ARRAY(SELECT DISTINCT r FROM unnest(COALESCE(asked_rows,'{}'::int[])||COALESCE(asked_now,'{}'::int[])) r ORDER BY r) WHERE order_id=p_request_id;
    -- Một chỗ ⇒ khuôn một chỗ như bản trước (connector bản trước không nhận khoá problems); từ hai chỗ ⇒ kèm problems. Số chưa khớp ⇒ kèm
    -- gaps (review #609 N2, như nhánh câu hỏi tên ở đầu hàm).
    RETURN (pick_problems->0)||jsonb_build_object('kind','needs_input','reason','name_unresolved')
      ||CASE WHEN jsonb_array_length(pick_problems)>1 THEN jsonb_build_object('problems',pick_problems) ELSE '{}'::jsonb END
      ||CASE WHEN jsonb_array_length(gaps)>0 THEN jsonb_build_object('gaps',gaps) ELSE '{}'::jsonb END;
  END IF;
  -- Kiểm trước khoá chốt lợi nhuận theo ngày phiếu và sổ quỹ đã chốt cho MỌI dòng sẽ ghi (kể cả dòng thu hồi sẽ thành phiếu thu), nêu theo số
  -- dòng bảng kê (từ chối cứng, kể cả lệnh chờ xác nhận).
  SELECT jsonb_agg(x.value->'sourceRow' ORDER BY x.ordinality) INTO source_rows FROM jsonb_array_elements(plan->'items') WITH ORDINALITY x;
  lock_items:=resolution#>'{resolved,items}';
  IF income_mode='create' THEN
    lock_items:=lock_items||income_items;
    source_rows:=source_rows||(SELECT jsonb_agg(x.value->'sourceRow' ORDER BY x.ordinality) FROM jsonb_array_elements(plan->'incomes') WITH ORDINALITY x);
  END IF;
  lock_facts:=app_private.hermes_expense_lock_facts_v1(lock_items,source_rows,'row',false);
  IF lock_facts IS NOT NULL THEN
    UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
    RETURN jsonb_build_object('kind','rejected','reason','period_locked','facts',lock_facts);
  END IF;
  -- 05/12/2026 (Đợt 3): lệnh chờ xác nhận, hoặc lô có dòng nghi trùng, chỉ ghi khi đã có lời xác nhận của ĐÚNG mã đang hiệu lực, chưa quá
  -- 15 phút. Mỗi lần gọi dựng lại ảnh chụp (kế hoạch, từng dòng đã giải gồm ngày lập kể cả mặc định hôm nay, kỳ, toà / phòng / hạng mục / sổ
  -- theo id, các dòng hiện ra, tập nghi trùng). Ảnh chụp khác bản đã lưu ⇒ mã mới, dòng xác nhận mới, xoá tin xem trước đã ghi nhận và lời
  -- xác nhận (mã cũ hết hiệu lực); như cũ ⇒ giữ mã. Lô đúng mẫu đã gặp nghi trùng chuyển hẳn sang chờ xác nhận.
  -- Đợt 4: ảnh chụp thêm dòng thu hồi đã giải (toà / phòng / hạng mục theo id), các dòng hiện ra và chế độ (lập phiếu thu / thiếu quyền).
  -- Đợt 3a (phương án A, chủ chốt 09/12/2026): bỏ hai luật cũ (lệnh chờ xác nhận, có dòng thu hồi). Tự ghi ngay khi số liệu KHỚP, không dòng nào
  -- nghi trùng và người gửi lập được phiếu thu cho mọi dòng thu hồi; thiếu một điều ⇒ bản xem trước + «ok» như Đợt 3 (lệnh chuyển sang chờ
  -- xác nhận). Mọi cửa trên (lệnh worker cấp, toà / hạng mục / sổ, quyền, khoá kỳ) đã qua ở cả hai đường.
  -- Review #609 N1 (LUẬT DÍNH, người điều phối chốt 09/12/2026): máy chủ đã phát hiện cho lệnh này một lý do bắt phải có người xem (số lệch /
  -- chưa khớp, nghi trùng phiếu đã có, thiếu quyền lập phiếu thu) ⇒ MỌI kế hoạch gửi sau của lệnh, kể cả kế hoạch nay đủ bốn điều, chỉ ghi
  -- sau «ok» của đúng ảnh chụp hiện tại. Dấu = lệnh đã có bản xem trước (preview_code, kể cả bản xem trước dựng trước migration này) hoặc
  -- review_required (bật ở đầu hàm khi số chưa khớp, ở trên khi nghi trùng / thiếu quyền phiếu thu). Chỉ tin lệnh MỚI của người gửi làm mới
  -- lệnh mới xoá dấu: hàm nhận lệnh lỏng (draft_v1) xoá preview_code + bound_params, hàm gắn xoá review_required ở lần gắn đầu sau đó.
  SELECT * INTO o FROM app_private.hermes_expense_statement_orders WHERE order_id=p_request_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('kind','rejected','reason','not_allowed'); END IF;
  -- Review #612 Nit A (10/12/2026): bảng kê chỉ có MỘT dòng chi và không có dòng thu hồi (một hoá đơn lẻ 2–6 ảnh mà mô hình đi nhầm sang
  -- bảng kê rồi tự điền totals) ⇒ KHÔNG bao giờ tự ghi, bất kể số ảnh và totals: luôn bản xem trước + «ok» của đúng ảnh chụp hiện tại, như
  -- phiếu lẻ của expense.create. Xét theo kế hoạch đang gửi (n_items, has_incomes), không bật review_required: bản xem trước vừa dựng đã là
  -- dấu dính (preview_code); lệnh chưa tới cổng này (còn câu hỏi tên / hạng mục) mà kế hoạch gửi lại có từ hai dòng chi thì xét như cũ.
  -- Số khớp ⇒ bản xem trước không có chỗ lệch (gaps rỗng); kế hoạch gắn (bound_params / bound_input) và ảnh chụp không đổi khuôn.
  IF NOT matched OR (n_items=1 AND NOT has_incomes) OR jsonb_array_length(dups)>0 OR COALESCE(income_mode,'')='skipped' OR o.preview_code IS NOT NULL
    OR COALESCE(o.review_required,false) THEN
    snapshot:=jsonb_build_object('plan',plan,'rows',shown_rows,'duplicates',dups,'items',(SELECT jsonb_agg(jsonb_build_object('voucherDate',v->'voucherDate',
      'periodStart',v->'periodStart','periodEnd',v->'periodEnd','buildingId',v->'buildingId','roomId',v->'roomId','typeId',v->'typeId',
      'cashbookId',v->'cashbookId') ORDER BY x.i) FROM jsonb_array_elements(resolution#>'{resolved,items}') WITH ORDINALITY x(v,i)));
    IF has_incomes THEN
      snapshot:=snapshot||jsonb_build_object('incomeMode',income_mode,'incomeRows',income_rows,'incomes',(SELECT jsonb_agg(jsonb_build_object(
        'buildingId',v->'buildingId','roomId',v->'roomId','typeId',CASE WHEN income_mode='create' THEN v->'typeId' END) ORDER BY x.i)
        FROM jsonb_array_elements(resolution#>'{resolved,incomes}') WITH ORDINALITY x(v,i)));
    END IF;
    IF o.preview_code IS NULL OR o.preview_line IS NULL OR o.preview_snapshot IS DISTINCT FROM snapshot THEN
      -- Mã: "XT-" + 6 ký tự ngẫu nhiên từ bảng không nhầm lẫn (bỏ 0/O, 1/I/L, 2/Z, 5/S, 8/B, G).
      SELECT 'XT-'||string_agg(substr('ACDEFHJKMNPQRTUVWXY34679',1+get_byte(g.r,s.k)%24,1),'' ORDER BY s.k) INTO new_code
        FROM (SELECT decode(replace(gen_random_uuid()::text,'-',''),'hex') r) g CROSS JOIN generate_series(0,5) s(k);
      voucher_day:=(resolution#>>'{resolved,items,0,voucherDate}')::date;
      -- Dòng xác nhận do máy chủ dựng (mô hình chép NGUYÊN VĂN vào cuối tin xem trước; worker ghi nhận tin có đúng dòng này). Đợt 4: có dòng thu
      -- hồi ⇒ thêm số phiếu thu, tổng thu và số thực trả (lập phiếu thu), hoặc số khoản thu hồi lập trên web (thiếu quyền).
      new_line:='Trả lời "ok" vào tin này để lập '||jsonb_array_length(plan->'items')||' phiếu chi, tổng '
        ||regexp_replace(expense_total::text,'(\d)(?=(\d{3})+$)','\1.','g')||' đ'
        ||CASE WHEN income_mode='create' THEN ' và '||jsonb_array_length(plan->'incomes')||' phiếu thu, tổng '
          ||regexp_replace(income_total::text,'(\d)(?=(\d{3})+$)','\1.','g')||' đ, thực trả '
          ||regexp_replace(net::text,'(\d)(?=(\d{3})+$)','\1.','g')||' đ' ELSE '' END
        ||', ngày lập '||to_char(voucher_day,'DD/MM/YYYY')
        ||CASE WHEN plan ? 'period' THEN ', kỳ '||substr(plan->>'period',6,2)||'/'||substr(plan->>'period',1,4) ELSE '' END
        ||CASE WHEN jsonb_array_length(dups)>0 THEN ', kể cả '||jsonb_array_length(dups)||' dòng nghi trùng' ELSE '' END
        ||CASE WHEN income_mode='skipped' THEN ', '||jsonb_array_length(plan->'incomes')||' khoản thu hồi lập trên web' ELSE '' END||' · mã '||new_code;
      -- Cổng trên không đọc confirm_required nữa, nhưng vẫn đặt: hàm ghi nhận tin xem trước (preview_sent_v1) và hàm ghi nhận «ok» (consent_v1,
      -- 20261205093000) chỉ nhận lệnh có confirm_required — xoá cờ này thì không «ok» nào được ghi nhận.
      UPDATE app_private.hermes_expense_statement_orders SET confirm_required=true,needs_resolution=false,preview_snapshot=snapshot,preview_code=new_code,
        preview_line=new_line,previewed_at=clock_timestamp(),preview_message=NULL,preview_sent_ms=NULL,consent_message=NULL,consent_ms=NULL,
        consented_at=NULL,consent_code=NULL WHERE order_id=o.order_id;
    ELSIF o.consent_code IS DISTINCT FROM o.preview_code OR o.consented_at IS NULL OR o.consented_at<=clock_timestamp()-interval '15 minutes' THEN
      -- Cùng ảnh chụp, chưa có lời xác nhận còn hạn ⇒ cùng mã, cùng dòng. Lời xác nhận quá 15 phút bị xoá cùng tin xem trước đã ghi nhận
      -- (người dùng phải thấy lại bản xem trước và trả lời lại).
      new_line:=o.preview_line;
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=false,
        preview_message=CASE WHEN o.consent_code IS NULL THEN preview_message END,
        preview_sent_ms=CASE WHEN o.consent_code IS NULL THEN preview_sent_ms END,
        consent_message=NULL,consent_ms=NULL,consented_at=NULL,consent_code=NULL WHERE order_id=o.order_id;
    END IF;
    IF new_line IS NOT NULL THEN
      RETURN jsonb_build_object('kind','preview','preview',jsonb_build_object('voucherCount',jsonb_array_length(plan->'items'),'totals',plan->'totals',
        'voucherDate',to_char((resolution#>>'{resolved,items,0,voucherDate}')::date,'YYYY-MM-DD'),'rows',shown_rows,'duplicates',dups,'line',new_line)
        ||CASE WHEN has_incomes THEN jsonb_build_object('incomes',income_rows,'incomeTotal',income_total,'incomeMode',income_mode) ELSE '{}'::jsonb END);
    END IF;
  END IF;
  PERFORM 1 FROM public.rooms r WHERE r.id IN (SELECT (v->>'roomId')::uuid FROM jsonb_array_elements(lock_items) v) ORDER BY r.id FOR SHARE NOWAIT;
  PERFORM 1 FROM public.accounts a WHERE a.id IN (SELECT (v->>'cashbookId')::uuid FROM jsonb_array_elements(lock_items) v) ORDER BY a.id FOR SHARE NOWAIT;
  issuer:=auth.jwt()->>'iss';
  IF issuer IS NULL OR issuer !~ '^https://[a-z0-9-]+[.]supabase[.]co/auth/v1$' THEN RAISE EXCEPTION 'hermes_storage_origin_invalid' USING ERRCODE='22023'; END IF;
  BEGIN
    FOR f IN SELECT value FROM jsonb_array_elements(plan->'photos') LOOP
      stage_name:=actor::text||'/hermes-'||p_request_id::text||'-'||p_upload_id::text||'-'||(f->>'sha256')||
        CASE f->>'mime' WHEN 'image/jpeg' THEN '.jpg' WHEN 'image/png' THEN '.png' ELSE '.webp' END;
      SELECT obj.* INTO stored FROM storage.objects obj WHERE obj.bucket_id='income-expense-attachments' AND obj.name=stage_name FOR UPDATE NOWAIT;
      IF NOT FOUND OR COALESCE(stored.owner_id,stored.owner::text) IS DISTINCT FROM actor::text OR stored.archived_at IS NOT NULL
        OR COALESCE(stored.is_delete_marker,false) OR stored.metadata->>'mimetype' IS DISTINCT FROM f->>'mime'
        OR stored.metadata->>'size' IS DISTINCT FROM f->>'bytes' OR stored.user_metadata->>'sha256' IS DISTINCT FROM f->>'sha256'
        THEN RAISE EXCEPTION 'hermes_statement_bad_media' USING ERRCODE='HP001'; END IF;
      UPDATE app_private.storage_object_links l SET organization_id=org,derivation='HERMES_VOUCHER_PHOTO'
        WHERE l.bucket_id=stored.bucket_id AND l.object_name=stage_name AND l.owner_user_id=actor AND l.organization_id IS NULL;
      PERFORM 1 FROM app_private.storage_object_links l WHERE l.bucket_id=stored.bucket_id AND l.object_name=stage_name
        AND l.owner_user_id=actor AND l.organization_id=org FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'hermes_statement_bad_media' USING ERRCODE='HP001'; END IF;
      verified_refs:=verified_refs||jsonb_build_array(left(issuer,-8)||'/storage/v1/object/public/income-expense-attachments/'||stage_name);
    END LOOP;
    receipt:=app_private.hermes_action_receipt_begin_v1(p_binding,action,p_request_id,plan);
    IF receipt->>'state'='replay' THEN RETURN receipt->'result'; END IF;
    IF receipt->>'state' IS DISTINCT FROM 'new' THEN RAISE EXCEPTION 'hermes_statement_outcome_unknown' USING ERRCODE='PT409'; END IF;
    FOR n IN 0..jsonb_array_length(plan->'items')-1 LOOP
      failed_item:=n+1;
      target:=resolution#>'{resolved,items}'->n; item:=plan->'items'->n; amount:=(item->>'amount')::numeric;
      saved:=public.create_income_expense_v1('EXPENSE',item->>'content',(target->>'buildingId')::uuid,(target->>'roomId')::uuid,NULL,NULL,
        item->>'payee',NULL,NULL,(target->>'cashbookId')::uuid,verified_refs,NULL,NULL,(target->>'voucherDate')::date,
        jsonb_build_array(jsonb_build_object('income_expense_type_id',target->>'typeId','description',NULL,'quantity',1,'unit_price',amount,
          'start_date',target->>'periodStart','end_date',target->>'periodEnd')),
        'hermes-statement:'||p_request_id::text||':'||(item->>'sourceRow'));
      SELECT ie.* INTO saved FROM public.income_expenses ie WHERE ie.id=saved.id AND ie.organization_id=org AND ie.user_id=actor
        AND ie.type='EXPENSE' AND ie.deleted_at IS NULL AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
        AND ie.total_amount=amount AND ie.attachments=verified_refs AND ie.code IS NOT NULL AND ie.approval_status IS NOT NULL AND ie.posting_status IS NOT NULL;
      IF NOT FOUND OR EXISTS(SELECT 1 FROM jsonb_array_elements(vouchers) v WHERE v->>'voucherId'=saved.id::text)
        THEN RAISE EXCEPTION 'hermes_statement_incomplete' USING ERRCODE='HS002'; END IF;
      vouchers:=vouchers||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow','voucherId',saved.id,'code',saved.code,'amount',amount,
        'building',target->>'buildingName','approvalStatus',saved.approval_status,'postingStatus',saved.posting_status,'photoCount',jsonb_array_length(plan->'photos')));
    END LOOP;
    -- Đợt 4: phiếu THU của dòng thu hồi, cùng giao dịch, qua ĐÚNG hàm ghi web (duyệt / ghi sổ / khoá kỳ / sổ chốt / mã như web), không khách,
    -- không hợp đồng, cùng sổ, cùng ngày lập / kỳ, cùng hai ảnh; khoá idempotency theo số dòng bảng kê (không trùng số dòng chi).
    IF income_mode='create' THEN
      FOR n IN 0..jsonb_array_length(plan->'incomes')-1 LOOP
        failed_item:=n_items+n+1; -- dòng thu hồi đánh số tiếp sau các dòng chi ⇒ connector nêu đúng incomes#k
        target:=income_items->n; item:=plan->'incomes'->n; amount:=(item->>'amount')::numeric;
        saved:=public.create_income_expense_v1('INCOME',item->>'content',(target->>'buildingId')::uuid,(target->>'roomId')::uuid,NULL,NULL,
          NULL,NULL,NULL,cashbook_id,verified_refs,NULL,NULL,(target->>'voucherDate')::date,
          jsonb_build_array(jsonb_build_object('income_expense_type_id',target->>'typeId','description',NULL,'quantity',1,'unit_price',amount,
            'start_date',target->>'periodStart','end_date',target->>'periodEnd')),
          'hermes-statement:'||p_request_id::text||':'||(item->>'sourceRow')||CASE WHEN item ? 'part' THEN ':'||(item->>'part') ELSE '' END);
        SELECT ie.* INTO saved FROM public.income_expenses ie WHERE ie.id=saved.id AND ie.organization_id=org AND ie.user_id=actor
          AND ie.type='INCOME' AND ie.deleted_at IS NULL AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
          AND ie.account_id=cashbook_id AND ie.contract_id IS NULL AND ie.tenant_id IS NULL
          AND ie.total_amount=amount AND ie.attachments=verified_refs AND ie.code IS NOT NULL AND ie.approval_status IS NOT NULL AND ie.posting_status IS NOT NULL;
        IF NOT FOUND OR EXISTS(SELECT 1 FROM jsonb_array_elements(vouchers||income_vouchers) v WHERE v->>'voucherId'=saved.id::text)
          THEN RAISE EXCEPTION 'hermes_statement_incomplete' USING ERRCODE='HS002'; END IF;
        income_vouchers:=income_vouchers||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow','voucherId',saved.id,'code',saved.code,
          'amount',amount,'building',target->>'buildingName','approvalStatus',saved.approval_status,'postingStatus',saved.posting_status,'photoCount',jsonb_array_length(plan->'photos'))||CASE WHEN item ? 'part' THEN jsonb_build_object('part',item->'part') ELSE '{}'::jsonb END);
      END LOOP;
    END IF;
    -- Đợt 3b: mã đợt (BK- + 6 ký tự của bảng không nhầm lẫn, duy nhất trong công ty) và ảnh chụp phiên bản từng phiếu NGAY sau khi lập:
    -- huỷ đợt chỉ huỷ khi không ai duyệt / chi / sửa / huỷ phiếu nào của đợt từ lúc này (expense.statement_cancel).
    SELECT jsonb_agg(jsonb_build_object('id',ie.id,'type',ie.type,'code',ie.code,'amount',ie.total_amount,
        'approvalVersion',ie.approval_version,'postingVersion',ie.posting_version) ORDER BY x.i) INTO batch_snapshot
      FROM jsonb_array_elements(vouchers||income_vouchers) WITH ORDINALITY x(v,i) JOIN public.income_expenses ie ON ie.id=(x.v->>'voucherId')::uuid;
    LOOP
      SELECT 'BK-'||string_agg(substr('ACDEFHJKMNPQRTUVWXY34679',1+get_byte(g.r,s.k)%24,1),'' ORDER BY s.k) INTO new_batch
        FROM (SELECT decode(replace(gen_random_uuid()::text,'-',''),'hex') r) g CROSS JOIN generate_series(0,5) s(k);
      EXIT WHEN NOT EXISTS(SELECT 1 FROM app_private.hermes_expense_statement_orders x WHERE x.organization_id=org AND x.batch_code=new_batch);
    END LOOP;
    UPDATE app_private.hermes_expense_statement_orders SET batch_code=new_batch,batch_vouchers=batch_snapshot,written_at=clock_timestamp()
      WHERE order_id=p_request_id;
    result:=jsonb_build_object('kind','applied','link','/income-expense','result',jsonb_build_object('uploadId',p_upload_id,'batchCode',new_batch,
      'voucherCount',jsonb_array_length(vouchers),'photoCount',jsonb_array_length(plan->'photos'),'totals',plan->'totals','vouchers',vouchers,
      -- Đợt 3a: tin kết quả do connector dựng nêu sổ quỹ và các dòng vừa hỏi thêm.
      'cashbooks',(SELECT jsonb_agg(DISTINCT COALESCE(NULLIF(btrim(left(regexp_replace(COALESCE(v->>'cashbookName',''),'[[:cntrl:]]+',' ','g'),120)),''),
        '(chưa đặt tên)')) FROM jsonb_array_elements(resolution#>'{resolved,items}') v))
      ||CASE WHEN cardinality(o.asked_rows)>0 THEN jsonb_build_object('askedRows',to_jsonb(o.asked_rows)) ELSE '{}'::jsonb END
      ||CASE income_mode WHEN 'create' THEN jsonb_build_object('incomeMode','create','incomeVouchers',income_vouchers)
        WHEN 'skipped' THEN jsonb_build_object('incomeMode','skipped','incomesSkipped',jsonb_array_length(plan->'incomes')) ELSE '{}'::jsonb END);
    RETURN app_private.hermes_action_receipt_finish_v1(p_binding,action,p_request_id,result);
  EXCEPTION WHEN SQLSTATE 'HP001' THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','rejected','reason','evidence_required');
    WHEN SQLSTATE 'HS002' THEN RAISE EXCEPTION 'hermes_statement_incomplete' USING ERRCODE='PT409';
    WHEN OTHERS THEN
      IF SQLSTATE IN ('40001','40P01','55P03','57014','PT409') THEN RAISE; END IF;
      GET STACKED DIAGNOSTICS con=CONSTRAINT_NAME;
      why:=app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULLIF(con,''));
      -- Hàm ghi web vẫn báo kỳ đã chốt ⇒ đọc lại dữ kiện khoá của cả bảng (kỳ của phiếu được duyệt chỉ xét khi lỗi là khoá lợi nhuận).
      IF why='period_locked' THEN
        lock_facts:=app_private.hermes_expense_lock_facts_v1(lock_items,source_rows,'row',position('[PROFIT_LOCKED]' IN SQLERRM)>0);
      END IF;
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      IF lock_facts IS NOT NULL THEN RETURN jsonb_build_object('kind','rejected','reason','period_locked','facts',lock_facts); END IF;
      RETURN jsonb_strip_nulls(jsonb_build_object('kind','rejected','reason',why,'item',failed_item));
  END;
END $fn$;

ALTER FUNCTION app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb) TO authenticated;

DO $check$
DECLARE roles constant text[]:=ARRAY['anon','authenticated','service_role','hermes_store_executor'];
  v_fn pg_catalog.pg_proc; r text;
BEGIN
  SELECT * INTO v_fn FROM pg_catalog.pg_proc WHERE oid='app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb)'::regprocedure;
  IF md5(replace(v_fn.prosrc,chr(13),''))<>'5b0334da086462284d25ca4d6dbc1598' OR v_fn.provolatile<>'v' OR NOT v_fn.prosecdef
    OR replace(COALESCE(array_to_string(v_fn.proconfig,','),''),'"','')<>'search_path=pg_catalog' OR pg_catalog.pg_get_userbyid(v_fn.proowner)<>'postgres'
    -- Vỏ INVOKER vẫn gắn OID của đúng bước ghi này (CREATE OR REPLACE giữ OID).
    OR NOT EXISTS(SELECT 1 FROM pg_depend WHERE classid='pg_proc'::regclass AND objid='public.hermes_expense_statement_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)'::regprocedure
      AND refobjid=v_fn.oid) THEN
    RAISE EXCEPTION 'hermes_statement_single_row_preview_catalog_invalid'; END IF;
  FOREACH r IN ARRAY roles LOOP
    IF has_function_privilege(r,'app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb)','EXECUTE')<>(r='authenticated')
      OR has_table_privilege(r,'app_private.hermes_expense_statement_orders','SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'hermes_statement_single_row_preview_acl_invalid'; END IF;
  END LOOP;
  IF has_schema_privilege('authenticated','app_private','USAGE') OR has_schema_privilege('anon','app_private','USAGE') THEN
    RAISE EXCEPTION 'hermes_statement_single_row_preview_acl_invalid'; END IF;
END $check$;
COMMIT;
NOTIFY pgrst,'reload schema';
