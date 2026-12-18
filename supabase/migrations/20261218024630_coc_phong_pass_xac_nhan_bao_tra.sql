-- Chỉ áp cho đợt giữ chỗ mới. Giữ nguyên chữ ký RPC, ACL, kiểm quyền và khoá
-- chống ghi trùng. Chạy cùng transaction với phiếu, không gọi báo trả từ trình duyệt.
DO $patch$
DECLARE
  x record;
  body text;
BEGIN
  FOR x IN SELECT * FROM (VALUES
    ('public.get_deposit_income_hold_v1(uuid,uuid)'::regprocedure,
      $a$RETURN jsonb_build_object('hold',result);$a$,
      $b$IF result IS NULL AND EXISTS (
      SELECT 1 FROM app_private.authorized_scope_v3('contracts.view',p_organization_id) s
      WHERE s.org_wide OR building=ANY(s.building_ids)
    ) THEN
      -- Không trả thông tin liên hệ của tin pass hay thông tin cá nhân của khách.
      RETURN jsonb_build_object('hold',NULL,'occupancy',(
        SELECT CASE WHEN count(*)=1 THEN (jsonb_agg(jsonb_build_object(
          'contract_id',c.id,'contract_updated_at',c.updated_at,
          'expected_move_out_date',c.expected_move_out_date,
          'listing_id',pl.id,'listing_updated_at',pl.updated_at,'avail_date',pl.avail_date,
          'can_confirm',c.status='ACTIVE' AND c.actual_end_date IS NULL AND pl.id IS NOT NULL
            AND coalesce(public.can_do_on_building('contracts','edit',building),false)
            AND coalesce(public.can_do_on_building('contracts','terminate',building),false)
        ))->0) END
        FROM public.contracts c LEFT JOIN public.room_pass_listings pl
          ON pl.room_id=c.room_id AND pl.organization_id=c.organization_id AND pl.building_id=building AND pl.active
        WHERE c.room_id=p_room_id AND c.organization_id=p_organization_id AND c.deleted_at IS NULL
          AND c.status IN ('ACTIVE','EXTENDED')
      ));
    END IF;
    RETURN jsonb_build_object('hold',result);$b$),
    ('app_private.write_deposit_income_v1(uuid,text,jsonb,jsonb,jsonb,uuid,uuid)'::regprocedure,
      $a$'deposit_target','notes','channel'))$a$,
      $b$'deposit_target','notes','channel','pass_notice'))$b$),
    ('app_private.write_deposit_income_v1(uuid,text,jsonb,jsonb,jsonb,uuid,uuid)'::regprocedure,
      $a$    IF p_legacy_hold IS NOT NULL THEN
      -- The enclosing historical RPC$a$,
      $b$    -- Chỉ tới đây sau khi xác thực phiếu và trong nhánh tạo mới của request_key.
    -- p_terms đầy đủ (kể cả pass_notice) đã được băm để chống phát lại sai nội dung.
    IF terms ? 'pass_notice' THEN
      DECLARE
        notice jsonb:=terms->'pass_notice';
        departure date:=(notice->>'move_out_on')::date;
        arrival date:=(terms->>'intended_move_in_on')::date;
        current_contract uuid;
      BEGIN
        IF jsonb_typeof(notice) IS DISTINCT FROM 'object' OR notice->'confirmed' IS DISTINCT FROM 'true'::jsonb
          OR terms->'expected_hold' IS DISTINCT FROM 'null'::jsonb OR terms ? 'expected_revision'
          OR ct IS NOT NULL OR p_legacy_hold IS NOT NULL OR p_cash_owner IS NOT NULL
          OR coalesce((p_row->>'batch_child')::boolean,false)
          OR departure IS NULL OR NOT isfinite(departure) OR arrival IS NULL OR NOT isfinite(arrival) OR arrival<departure THEN
          RAISE EXCEPTION 'Kiểm tra xác nhận chuyển đi và ngày vào của khách mới.' USING ERRCODE='22023';
        END IF;
        SELECT c.id INTO current_contract
        FROM public.contracts c JOIN public.room_pass_listings pl
          ON pl.room_id=c.room_id AND pl.organization_id=c.organization_id AND pl.building_id=rm.building_id
        WHERE c.id=(notice->>'contract_id')::uuid AND c.room_id=rm.id AND c.organization_id=p_organization_id
          AND c.deleted_at IS NULL AND c.status='ACTIVE' AND c.actual_end_date IS NULL
          AND c.expected_move_out_date IS NULL AND c.updated_at=(notice->>'contract_updated_at')::timestamptz
          AND pl.id=(notice->>'listing_id')::uuid AND pl.active
          AND pl.updated_at=(notice->>'listing_updated_at')::timestamptz
        FOR UPDATE OF c,pl;
        IF NOT FOUND OR EXISTS (SELECT 1 FROM public.room_next_claims n WHERE n.room_id=rm.id
          AND n.organization_id=p_organization_id AND n.status='LIVE')
          OR EXISTS (SELECT 1 FROM public.reservation_receipts rr WHERE rr.source_voucher_id=ie.id) THEN
          RAISE EXCEPTION 'Tin pass, hợp đồng hoặc lượt giữ chỗ đã thay đổi. Tải lại phòng để xác nhận.' USING ERRCODE='PT409';
        END IF;
        -- Hai RPC gốc kiểm lại quyền xem, sửa, thanh lý theo tòa, phiên bản và ghi lịch sử.
        PERFORM public.get_contract_move_out_notice_v1(p_organization_id,current_contract);
        PERFORM public.set_contract_move_out_notice_v1(p_organization_id,current_contract,
          (notice->>'contract_updated_at')::timestamptz,departure,'Xác nhận chuyển đi khi nhận cọc khách mới cho phòng pass');
      EXCEPTION WHEN insufficient_privilege THEN
        RAISE EXCEPTION 'Bạn không có quyền xác nhận chuyển đi tại tòa này.' USING ERRCODE='42501';
      END;
    END IF;
    IF p_legacy_hold IS NOT NULL THEN
      -- The enclosing historical RPC$b$),
    ('app_private.write_deposit_income_v1(uuid,text,jsonb,jsonb,jsonb,uuid,uuid)'::regprocedure,
      $a$hold:=app_private.attach_deposit_income_v1(ie.id,jsonb_build_object('expected_hold',NULL)||terms,actor);$a$,
      $b$hold:=app_private.attach_deposit_income_v1(ie.id,jsonb_build_object('expected_hold',NULL)||(terms-'pass_notice'),actor);
      IF terms ? 'pass_notice' AND hold IS NULL THEN
        RAISE EXCEPTION 'Chưa xác nhận được đích của phiếu thu cọc' USING ERRCODE='PT409';
      END IF;$b$)
  ) seams(fn,oldpart,newpart) LOOP
    body:=pg_get_functiondef(x.fn);
    IF strpos(body,x.newpart)>0 THEN CONTINUE; END IF;
    IF length(body)-length(replace(body,x.oldpart,''))<>length(x.oldpart) THEN
      RAISE EXCEPTION 'Unexpected deposit definition for %',x.fn;
    END IF;
    EXECUTE replace(body,x.oldpart,x.newpart);
  END LOOP;
END $patch$;
