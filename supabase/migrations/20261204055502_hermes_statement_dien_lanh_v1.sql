-- Bảng kê phiếu chi Zalo (04/12/2026): dòng không ghi hạng mục (hoặc ghi chung "điện máy") nhận hạng mục dịch vụ bảng kê của công ty theo
-- CÙNG định nghĩa "thiết bị điện lạnh" với gợi ý hạng mục — public.ie_dien_lanh_text_v1 (20261204055228_ie_quick_entry_shared_rules_v4). Trước
-- đây dòng phải vừa nhắc máy lạnh / máy giặt / điều hoà VỪA có sửa / bảo trì / vệ sinh / vs, nên "thay ron tủ lạnh", "tháo - lắp máy lạnh",
-- "sạc gas", "thay tụ máy giặt" rơi ra (chủ công ty dặn: máy lạnh, máy giặt, tủ lạnh đều là Điện lạnh). Hạng mục áp vẫn là hạng mục dịch vụ
-- bảng kê công ty đã cấu hình; dòng ghi hạng mục cụ thể giữ nguyên. Chỉ thay thân (bỏ biến không còn dùng); chữ ký, VOLATILE, DEFINER,
-- search_path, chủ hàm và ACL giữ nguyên. Ghim md5 thân đang chạy (20261203070952, đo production 04/12/2026) hoặc thân của chính file ⇒ áp
-- lại được. Không ghi dữ liệu. Idempotent.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';

DO $requires$
BEGIN
  IF to_regprocedure('public.ie_dien_lanh_text_v1(text)') IS NULL OR to_regprocedure('public.hermes_name_fold_v1(text)') IS NULL THEN
    RAISE EXCEPTION 'hermes_statement_dien_lanh_dependency_invalid'; END IF;
  IF COALESCE((SELECT md5(replace(p.prosrc,chr(13),'')) FROM pg_proc p WHERE p.oid=to_regprocedure('app_private.hermes_statement_context_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)')),'')
      NOT IN ('529d2657db57c6e169d433fdbc051ced','10fbc105a7fbb9d6190b6084251a51cd') THEN
    RAISE EXCEPTION 'hermes_statement_dien_lanh_body_drift'; END IF;
END $requires$;

CREATE OR REPLACE FUNCTION app_private.hermes_statement_context_v1(p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,
  p_resolved jsonb,p_expected_basis text,p_upload_id uuid,p_grant text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE plan jsonb:=app_private.hermes_statement_plan_v1(p_params); o app_private.hermes_expense_statement_orders;
  ctx jsonb; creation jsonb; photo_scope jsonb; org uuid; prior jsonb; input_rows jsonb:='[]'; item jsonb;
  service_category text; ids jsonb; needed constant text[]:=ARRAY['income_expenses.create','income_expenses.add_photo','income_expenses.statement_create'];
BEGIN
  IF p_action IS DISTINCT FROM 'expense.statement_create' OR p_phase IS DISTINCT FROM 'auto' OR p_resolved IS NOT NULL OR p_expected_basis IS NOT NULL
    OR p_upload_id IS NULL OR plan IS NULL OR p_request_id::text IS DISTINCT FROM plan->>'orderId' OR COALESCE(p_grant,'') !~ '^[0-9a-f]{64}$'
    THEN RETURN jsonb_build_object('kind','rejected','reason','invalid_params'); END IF;
  PERFORM set_config('lock_timeout','3s',true);
  ctx:=app_private.hermes_action_guard_v1(p_binding,p_action);
  creation:=app_private.hermes_expense_scope_v1(p_binding,'expense.create');
  photo_scope:=app_private.hermes_action_guard_v1(p_binding,'expense.attach_photos');
  org:=(ctx->>'organizationId')::uuid;
  SELECT * INTO o FROM app_private.hermes_expense_statement_orders WHERE order_id=p_request_id FOR UPDATE;
  IF NOT FOUND OR o.organization_id<>org OR o.user_id IS DISTINCT FROM auth.uid() OR o.connection_id::text IS DISTINCT FROM p_binding->>'connectionId'
    OR o.connection_epoch::text IS DISTINCT FROM p_binding->>'expectedEpoch' OR o.grant_key IS DISTINCT FROM p_grant
    OR o.photos IS DISTINCT FROM plan->'photos' OR NOT EXISTS(SELECT 1 FROM app_private.hermes_org_policies po
      WHERE po.organization_id=org AND po.enabled AND needed<@po.action_capabilities)
    OR NOT EXISTS(SELECT 1 FROM app_private.hermes_zalo_bindings x WHERE x.id=o.binding_id AND x.state='ACTIVE'
      AND x.epoch=o.binding_epoch AND x.connection_id=o.connection_id AND x.connection_epoch=o.connection_epoch FOR SHARE)
    THEN RETURN jsonb_build_object('kind','rejected','reason','not_allowed'); END IF;
  IF o.bound_params IS DISTINCT FROM plan THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
  IF EXISTS (SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=org AND r.user_id=auth.uid() AND r.request_id=p_request_id) THEN
    prior:=app_private.hermes_action_receipt_begin_v1(p_binding,p_action,p_request_id,plan);
    IF prior->>'state'='replay' THEN RETURN prior->'result'; END IF;
    IF prior->>'state'='conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
    RAISE EXCEPTION 'hermes_statement_outcome_unknown' USING ERRCODE='PT409';
  END IF;
  IF o.expires_at <=clock_timestamp() THEN RETURN jsonb_build_object('kind','rejected','reason','evidence_required'); END IF;
  SELECT COALESCE(jsonb_agg(x),'[]') INTO ids FROM jsonb_array_elements_text(ctx->'buildingIds') x
    WHERE (creation->'buildingIds') ? x AND (photo_scope->'buildingIds') ? x;
  SELECT t.name INTO service_category FROM app_private.hermes_statement_service_categories x
    JOIN public.income_expense_types t ON t.id=x.category_id AND t.organization_id=x.organization_id
    WHERE x.organization_id=org AND app_private.hermes_expense_category_ok_v1(org,t.id);
  FOR item IN SELECT value FROM jsonb_array_elements(plan->'items') LOOP
    -- 04/12/2026: cùng định nghĩa "thiết bị điện lạnh" với gợi ý hạng mục (máy lạnh / điều hoà / máy giặt / tủ lạnh / tủ đông / tủ mát,
    -- sạc / bơm / nạp gas; trừ mua / bán / thanh lý chính thiết bị và tiền điện / nước của thiết bị) — không còn đòi sửa / bảo trì / vệ sinh.
    IF (NOT item ? 'category' OR public.hermes_name_fold_v1(item->>'category')='dien may')
      AND public.ie_dien_lanh_text_v1(item->>'content') THEN
      IF service_category IS NULL THEN
        UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=o.order_id;
        RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved','field','category',
          'wanted',COALESCE(item->>'category',item->>'content'),'why','not_visible','candidates','[]'::jsonb,'more',false); END IF;
      item:=item||jsonb_build_object('category',service_category);
    END IF;
    input_rows:=input_rows||jsonb_build_array(item);
  END LOOP;
  RETURN jsonb_build_object('kind','ready','organizationId',org,'buildingIds',ids,'items',input_rows);
END $fn$;

DO $check$
DECLARE v_fn pg_catalog.pg_proc;
BEGIN
  SELECT * INTO v_fn FROM pg_catalog.pg_proc WHERE oid='app_private.hermes_statement_context_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)'::regprocedure;
  IF md5(replace(v_fn.prosrc,chr(13),''))<>'10fbc105a7fbb9d6190b6084251a51cd' OR NOT v_fn.prosecdef OR v_fn.provolatile<>'v'
    OR COALESCE(array_to_string(v_fn.proconfig,','),'')<>'search_path=pg_catalog' OR pg_catalog.pg_get_userbyid(v_fn.proowner)<>'postgres'
    OR NOT has_function_privilege('authenticated','app_private.hermes_statement_context_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)','EXECUTE')
    OR has_function_privilege('anon','app_private.hermes_statement_context_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)','EXECUTE')
    OR has_schema_privilege('authenticated','app_private','USAGE') OR has_schema_privilege('anon','app_private','USAGE') THEN
    RAISE EXCEPTION 'hermes_statement_dien_lanh_catalog_invalid'; END IF;
END $check$;
COMMIT;
