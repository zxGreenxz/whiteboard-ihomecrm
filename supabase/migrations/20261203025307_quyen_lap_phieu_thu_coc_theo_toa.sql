-- Quyết định trên đúng tòa/sổ được chọn. Các writer vẫn tự kiểm quyền giữ chỗ, ký,
-- hạng mục hạn chế và quyền sử dụng sổ. Không dùng hàm này để quét danh mục tòa.
CREATE OR REPLACE FUNCTION public.can_create_deposit_income_v1(
  p_organization_id uuid, p_building_id uuid, p_account_id uuid DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE actor uuid := auth.uid(); granted boolean; reason text;
BEGIN
  IF actor IS NULL OR p_building_id IS NULL
    OR NOT coalesce(p_organization_id = ANY(public.my_org_ids()),false)
    OR (public.is_super_admin() AND coalesce(p_organization_id = ANY(public.sandbox_org_ids()),false))
    OR NOT EXISTS (SELECT FROM public.buildings WHERE id=p_building_id AND organization_id=p_organization_id AND deleted_at IS NULL)
    OR (p_account_id IS NOT NULL AND NOT EXISTS (SELECT FROM public.accounts WHERE id=p_account_id AND organization_id=p_organization_id AND deleted_at IS NULL))
  THEN RETURN false; END IF;

  -- Đây là quyết định đọc. Giữ phiên bản quyền qua câu lệnh kế tiếp, cùng mode
  -- mà authorize_tenant_action_v3 dùng, tránh nâng khóa SHARE của writer V1.
  PERFORM 1 FROM public.organizations WHERE id=p_organization_id AND status='ACTIVE' FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT coalesce(public.can_access_building(p_building_id),false) THEN RETURN false; END IF;
  SELECT a.allowed,a.decision_reason INTO granted,reason FROM app_private.authorize_tenant_action_v3(
    actor,p_organization_id,'income_expenses.create',p_building_id,p_account_id) a;
  IF granted THEN RETURN true; END IF;
  -- V3 gồm quyền cộng tác. Chỉ dùng quyền phân công cũ khi V3 chưa cấp quyền.
  -- DENY tường minh trên tòa hoặc sổ, thu hồi thành viên và cấm khẩn cấp đều chặn.
  IF reason IS DISTINCT FROM 'DEFAULT_DENY' THEN RETURN false; END IF;
  RETURN coalesce(app_private.authorize_income_expense_on_building(actor,p_organization_id,'create',p_building_id),false);
END $fn$;
REVOKE ALL ON FUNCTION public.can_create_deposit_income_v1(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.can_create_deposit_income_v1(uuid,uuid,uuid) TO authenticated;

-- Form thu cọc đã chọn tòa và sổ. Dùng lại phép đọc hiện hành để số tiền vẫn chỉ
-- hiện khi có deposits.view. Lời gọi hai tham số của giữ chỗ không thu tiền giữ quyền cũ.
CREATE OR REPLACE FUNCTION public.get_deposit_income_hold_v2(p_organization_id uuid,p_room_id uuid,p_account_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE building uuid; result jsonb;
BEGIN
  SELECT building_id INTO building FROM public.rooms WHERE id=p_room_id AND organization_id=p_organization_id AND deleted_at IS NULL;
  IF building IS NULL OR auth.uid() IS NULL OR NOT coalesce(p_organization_id=ANY(public.my_org_ids()),false)
    OR (public.is_super_admin() AND coalesce(p_organization_id=ANY(public.sandbox_org_ids()),false))
    OR NOT coalesce(public.can_access_building(building),false)
    OR NOT public.can_create_deposit_income_v1(p_organization_id,building,p_account_id) THEN
    RAISE EXCEPTION 'Không có quyền nhận cọc tại phòng này' USING ERRCODE='42501'; END IF;
  SELECT jsonb_build_object('id',h.id,'revision',h.revision,'payer',h.customer_hint,'hold_until',h.hold_until,
    'intended_move_in_on',h.intended_move_in_on,'topup_due_on',h.topup_due_on,'deposit_target',h.deposit_target,
    'received_amount',CASE WHEN coalesce(public.can_do_on_building('deposits','view',building),false) THEN
      (SELECT coalesce(sum(p.amount),0) FROM app_private.reservation_receipt_projection_v1(h.id) p WHERE p.received AND NOT p.released) END)
    INTO result FROM public.room_reservations h JOIN public.room_next_claims c ON c.reservation_id=h.id
    WHERE h.room_id=p_room_id AND h.organization_id=p_organization_id AND c.status='LIVE' AND h.status='HOLD';
  RETURN jsonb_build_object('hold',result);
END $fn$;
REVOKE ALL ON FUNCTION public.get_deposit_income_hold_v2(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_deposit_income_hold_v2(uuid,uuid,uuid) TO authenticated;

-- Các API phiếu dùng chung nhận cả phiếu thường. Xác định dòng cọc bằng hạng mục
-- thực hoặc phân loại mà writer nhận. Kiểm đúng phòng/HĐ kể cả ở đường compat cũ.
CREATE OR REPLACE FUNCTION app_private.assert_manual_deposit_income_scope_v1(
  p_org uuid, p_building uuid, p_account uuid, p_room uuid, p_contract uuid,
  p_side text, p_items jsonb, p_v2 boolean
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE category_key text := CASE WHEN p_v2 THEN 'typeId' ELSE 'income_expense_type_id' END;
        class_key text := CASE WHEN p_v2 THEN 'accountingClass' ELSE 'accounting_class' END;
BEGIN
  IF p_side IS DISTINCT FROM 'INCOME' OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN RETURN; END IF;
  IF NOT EXISTS (
    SELECT FROM jsonb_array_elements(p_items) j
    LEFT JOIN public.income_expense_types t ON t.id=nullif(j->>category_key,'')::uuid
    WHERE t.is_deposit OR j->>class_key='DEPOSIT'
  ) THEN RETURN; END IF;
  IF NOT public.can_create_deposit_income_v1(p_org,p_building,p_account)
    OR (p_room IS NOT NULL AND NOT EXISTS (SELECT FROM public.rooms r
      WHERE r.id=p_room AND r.organization_id=p_org AND r.building_id=p_building AND r.deleted_at IS NULL))
    OR (p_contract IS NOT NULL AND NOT EXISTS (SELECT FROM public.contracts c
      JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=c.organization_id
      WHERE c.id=p_contract AND c.organization_id=p_org AND c.deleted_at IS NULL
        AND r.building_id=p_building AND r.deleted_at IS NULL AND (p_room IS NULL OR r.id=p_room)))
  THEN RAISE EXCEPTION 'Không có quyền lập phiếu thu cọc tại tòa này' USING ERRCODE='42501'; END IF;
END $fn$;
REVOKE ALL ON FUNCTION app_private.assert_manual_deposit_income_scope_v1(uuid,uuid,uuid,uuid,uuid,text,jsonb,boolean)
  FROM PUBLIC,anon,authenticated,service_role;

-- Khi sửa phiếu chờ duyệt, chỉ việc thêm tiền cọc hoặc chuyển đích thu cọc
-- phát sinh quyết định quyền mới. Mô tả, ảnh và giảm số cọc dùng quyền sửa hiện hành.
CREATE OR REPLACE FUNCTION app_private.assert_revised_deposit_income_scope_v1(
  p_org uuid,p_voucher uuid,p_building uuid,p_account uuid,p_room uuid,p_contract uuid,
  p_old_side text,p_new_items jsonb,p_target_changed boolean
) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE old_count integer; old_total numeric; new_count integer; new_total numeric;
BEGIN
  SELECT count(*),coalesce(sum(i.quantity*i.unit_price),0) INTO old_count,old_total
    FROM public.income_expense_items i LEFT JOIN public.income_expense_types t ON t.id=i.income_expense_type_id
    WHERE i.organization_id=p_org AND i.income_expense_id=p_voucher AND p_old_side='INCOME'
      AND (i.accounting_class='DEPOSIT' OR t.is_deposit);
  IF p_new_items IS NULL THEN
    new_count:=old_count; new_total:=old_total;
  ELSE
    -- t/q/p là ba trường đã được writer xác thực và chuẩn hóa để lưu.
    SELECT count(*),coalesce(sum((j->>'q')::numeric*(j->>'p')::numeric),0) INTO new_count,new_total
      FROM jsonb_array_elements(p_new_items) j JOIN public.income_expense_types t ON t.id=(j->>'t')::uuid
      WHERE t.is_deposit;
  END IF;
  IF new_count>0 AND (p_target_changed OR old_count=0 OR new_total>old_total) THEN
    PERFORM app_private.assert_manual_deposit_income_scope_v1(p_org,p_building,p_account,p_room,p_contract,
      'INCOME','[{"accounting_class":"DEPOSIT"}]'::jsonb,false);
  END IF;
END $fn$;
REVOKE ALL ON FUNCTION app_private.assert_revised_deposit_income_scope_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,jsonb,boolean)
  FROM PUBLIC,anon,authenticated,service_role;

-- Giữ nguyên chữ ký, ACL và thân writer hiện hành. Bổ sung ngay trước khi ghi,
-- sau khi đã suy tổ chức. Mỗi điểm chèn phải xuất hiện đúng một lần.
DO $patch$
DECLARE target record; definition text;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('app_private.write_deposit_income_v1(uuid,text,jsonb,jsonb,jsonb,uuid,uuid)'::regprocedure,
     $anchor$  IF coalesce(terms->>'channel','finance') IN ('reservation','sale') THEN$anchor$,
     $guard$  IF NOT public.can_create_deposit_income_v1(p_organization_id,rm.building_id,book) THEN
    RAISE EXCEPTION 'Không có quyền lập phiếu thu cọc tại tòa này' USING ERRCODE='42501';
  END IF;$guard$),
    ('public.create_income_expense_v1(text,text,uuid,uuid,uuid,uuid,text,text,text,uuid,jsonb,boolean,text,date,jsonb,text)'::regprocedure,
     $anchor$  v_can_create_on_building :=$anchor$,
     $guard$  PERFORM app_private.assert_manual_deposit_income_scope_v1(v_org,p_building_id,p_account_id,p_room_id,p_contract_id,p_type,p_items,false);$guard$),
    ('public.ie_compat_insert_v2(jsonb,jsonb)'::regprocedure,
     $anchor$  IF (p_row ->> 'account_id') IS NOT NULL AND NOT v_copilot_draft THEN$anchor$,
     $guard$  PERFORM app_private.assert_manual_deposit_income_scope_v1(v_org,(p_row->>'building_id')::uuid,(p_row->>'account_id')::uuid,
    (p_row->>'room_id')::uuid,(p_row->>'contract_id')::uuid,p_row->>'type',v_items,false);$guard$),
    ('public.create_income_expense_v2(jsonb)'::regprocedure,
     $anchor$  v_op := app_private.finance_v2_begin_canonical_op($anchor$,
     $guard$  PERFORM app_private.assert_manual_deposit_income_scope_v1(v_org,v_building,v_cashbook,(payload->>'roomId')::uuid,NULL,v_type,payload->'items',true);$guard$),
    ('app_private.commission_reason_revise_before_v1(uuid,bigint,jsonb,jsonb,text,text)'::regprocedure,
     $anchor$  v_before := app_private.ie_revision_snapshot_v1(p_voucher);$anchor$,
     $guard$  IF t_type='INCOME' AND (v_items_money_changed OR v_changed && ARRAY['type','building_id','room_id','contract_id','account_id']) THEN
    PERFORM app_private.assert_revised_deposit_income_scope_v1(v_org,p_voucher,t_building,t_account,t_room,t_contract,
      v_row.type,CASE WHEN v_items_money_changed THEN v_new_items END,v_changed && ARRAY['type','building_id','room_id','contract_id','account_id']);
  END IF;$guard$),
    ('public.record_invoice_collection_v5(uuid,date,jsonb,text,boolean,text,text,numeric,text)'::regprocedure,
     $anchor$    v_deposit_covered := v_deposit_covered + v_line_deposit;$anchor$,
     $guard$    IF v_line_deposit > 0 AND NOT public.can_create_deposit_income_v1(v_org,v_invoice.building_id,v_account_id) THEN
      RAISE EXCEPTION 'Không có quyền lập phiếu thu cọc tại tòa này' USING ERRCODE='42501';
    END IF;$guard$)
  ) AS points(fn,anchor,guard) LOOP
    definition := replace(pg_get_functiondef(target.fn),chr(13),'');
    IF strpos(definition,target.guard||chr(10)||target.anchor)>0 THEN CONTINUE; END IF;
    IF cardinality(string_to_array(definition,target.anchor))<>2 OR strpos(definition,target.guard)>0 THEN
      RAISE EXCEPTION 'Thân hàm % khác phiên bản đã đối chiếu',target.fn USING ERRCODE='55000';
    END IF;
    EXECUTE replace(definition,target.anchor,target.guard||chr(10)||target.anchor);
  END LOOP;
END $patch$;
