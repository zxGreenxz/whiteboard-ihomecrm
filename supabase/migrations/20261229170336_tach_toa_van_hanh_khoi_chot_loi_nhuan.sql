-- Chốt theo mô hình của từng kỳ. Không sửa bản chốt, phân bổ, quyết định hay phiếu cũ.
-- Chỉ thay những đoạn có digest đã xác minh. Lõi ghi từ 20261116015253 đối chiếu đủ
-- từng nhà trước khi ghi. Lớp góp theo nhà 20261126015743 chạy sau khi tách mô hình.
-- Điều kiện phiếu chờ khớp trigger 20261226132617, kể cả mốc 12/2026 và tháng thu nợ.
DO $migration$
DECLARE
  spec record;
  target regprocedure;
  definition text;
  digest text;
  edit text[];
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid=
      'public._profit_write_close_v2_base(text,uuid,date,text,text,text,uuid[],jsonb)'::regprocedure)
      <> '91741fe340d354139bca715acbcae068'
    OR (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid=
      'app_private.guard_profit_month_lock_pending_v1()'::regprocedure)
      <> '0d031fe87bee16d4e2e49c06fe352c6a' THEN
    RAISE EXCEPTION 'Cần đối chiếu lại nguồn tính lợi nhuận, phiếu chờ và phạm vi ghi' USING ERRCODE='55000';
  END IF;
  FOR spec IN SELECT * FROM (VALUES
    ('public._profit_close_preview_core_v2(uuid,date,uuid[],jsonb,text,boolean)', '0d3f928b5cde70b49093c1c6ca0de68d', '2f5263255dbb73a2ec3c7dadd6f0759b', ARRAY[
      ARRAY[$a0$        split := app_private.house_pool_split_v1(rule,row_data->'shareholder_allocations',(row_data->>'distributable_profit')::numeric);$a0$,
$b0$        BEGIN
          split := app_private.house_pool_split_v1(rule,row_data->'shareholder_allocations',(row_data->>'distributable_profit')::numeric);
        EXCEPTION WHEN SQLSTATE 'PT409' THEN
          RAISE EXCEPTION 'Nhà % · %. Mở Cổ đông & tỷ lệ để đối chiếu phần góp theo nhà.',
            row_data->>'building_name', SQLERRM USING ERRCODE='PT409';
        END;$b0$],
      ARRAY[$a1$      row_data := row_data || split;$a1$,
$b1$      -- Giữ nguyên tỷ lệ trả trực tiếp, tách tỷ lệ góp để giao diện hiển thị tổng.
      row_data := row_data || split || jsonb_build_object('house_pool_percent',2*rule.share_percent);$b1$]
    ]),
    ('app_private.profit_preview_before_house_pool_v1(uuid,date,uuid[],jsonb,text,boolean)', 'd18891741a071eaf74469c39f6ded98e', 'a65cbaf2695f05ffd17b8a9072204735', ARRAY[
      ARRAY[$a0$  v_result jsonb;$a0$,
$b0$  v_result jsonb;
  v_settlements jsonb := '[]'::jsonb;
  v_pending jsonb := '[]'::jsonb;
  v_lock_id uuid;
  v_over text;$b0$],
      ARRAY[$a1$  p_adjustments := COALESCE(p_adjustments, '[]'::jsonb);$a1$,
$b1$  -- Sau kiểm tổ chức, quyền và phạm vi từng nhà, trước điều chỉnh, tỷ lệ và lương.
  -- Dùng cùng khoá với thao tác đổi cấu hình và chốt quyết toán vận hành.
  IF p_lock_sources THEN
    FOR v_lock_id IN SELECT unnest(p_building_ids) ORDER BY 1 LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('landlord_settlement:' || v_lock_id::text, 0));
    END LOOP;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'building_id',b.id, 'building_name',b.name, 'closed',coalesce(last_close.action='CLOSE',false)
  ) ORDER BY b.id),'[]'::jsonb)
  INTO v_settlements
  FROM public.buildings b
  JOIN app_private.landlord_operations o ON o.building_id=b.id AND o.organization_id=b.organization_id
  LEFT JOIN LATERAL (
    SELECT c.action FROM app_private.landlord_settlement_closes c
    WHERE c.organization_id=o.organization_id AND c.building_id=o.building_id
      AND c.period_month=p_period_month ORDER BY c.revision DESC LIMIT 1
  ) last_close ON true
  WHERE b.organization_id=p_organization_id AND b.id=ANY(p_building_ids)
    AND o.effective_from<=p_period_month AND (o.is_active OR last_close.action='CLOSE');
  p_building_ids := ARRAY(
    SELECT bid FROM unnest(p_building_ids) bid
    WHERE NOT EXISTS (SELECT FROM jsonb_array_elements(v_settlements) s WHERE s->>'building_id'=bid::text)
    ORDER BY bid
  );

  -- Không đưa thông tin phiếu vào dấu nguồn tài chính. Trigger vẫn kiểm lại lúc ghi.
  -- Chỉ trả mã phiếu cho người có toàn quyền xem và đọc được cả phiếu hạn chế.
  IF NOT p_lock_sources THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('building_id', ie.building_id, 'type', ie.type,
      'voucher_id', CASE WHEN a.full_view THEN ie.id END,
      'code', CASE WHEN a.full_view THEN nullif(ie.code,'') END
    ) ORDER BY ie.building_id,ie.voucher_date,ie.id),'[]'::jsonb)
    INTO v_pending
    FROM public.income_expenses ie
    CROSS JOIN (SELECT (public.is_super_admin() OR public.is_admin()) AND public.can_view_restricted_ie() AS full_view) a
    WHERE ie.organization_id=p_organization_id AND ie.building_id=ANY(p_building_ids)
      AND ie.approval_status='UNAPPROVED' AND ie.deleted_at IS NULL
      AND (
        (ie.voucher_date>=p_period_month AND ie.voucher_date<p_period_month+interval '1 month')
        OR (ie.business_result_accounting IS DISTINCT FROM false
          AND coalesce(ie.profit_recognition_month,app_private.ie_invoice_month_v1(ie.invoice_id)) IS NULL
          AND EXISTS (
            SELECT FROM public.income_expense_items i
            JOIN public.income_expense_types t ON t.id=i.income_expense_type_id
            CROSS JOIN LATERAL app_private.profit_line_months_v1(ie.voucher_date,i.start_date,i.end_date) AS m(m)
            WHERE i.income_expense_id=ie.id AND (ie.business_result_accounting IS TRUE OR i.accounting_class='PNL')
              AND m.m=p_period_month))
        OR (p_period_month>=public.profit_unpaid_expense_since_v1() AND ie.type='EXPENSE'
          AND ie.business_result_accounting IS DISTINCT FROM false
          AND coalesce(ie.profit_recognition_month,app_private.ie_invoice_month_v1(ie.invoice_id))=p_period_month)
      )
      AND NOT (p_period_month>=public.profit_unpaid_expense_since_v1()
        AND public.profit_unpaid_expense_counted_v1(ie.type,ie.approval_status,ie.review_state));
  END IF;

  p_adjustments := COALESCE(p_adjustments, '[]'::jsonb);$b1$],
      ARRAY[$a2$  IF EXISTS (
    SELECT 1
    FROM public.building_shareholders bs
    JOIN public.shareholders sh
      ON sh.id = bs.shareholder_id
     AND sh.organization_id = p_organization_id
     AND sh.is_active
     AND sh.deleted_at IS NULL
    WHERE bs.building_id = ANY(p_building_ids)
      AND bs.organization_id = p_organization_id
    GROUP BY bs.building_id
    HAVING sum(bs.percent) > 100
  ) THEN
    RAISE EXCEPTION 'Shareholder percentages exceed 100 for a building'
      USING ERRCODE = '23514';
  END IF;$a2$,
$b2$  SELECT string_agg(x.name || ' (' || x.pct || '%)', ', ' ORDER BY x.name)
    INTO v_over
  FROM (
    SELECT b.id, b.name, sum(bs.percent) AS pct
    FROM public.building_shareholders bs
    JOIN public.buildings b ON b.id=bs.building_id AND b.organization_id=p_organization_id
    JOIN public.shareholders sh ON sh.id=bs.shareholder_id AND sh.organization_id=p_organization_id
      AND sh.is_active AND sh.deleted_at IS NULL
    WHERE bs.building_id=ANY(p_building_ids) AND bs.organization_id=p_organization_id
    GROUP BY b.id,b.name HAVING sum(bs.percent)>100
  ) x;
  IF v_over IS NOT NULL THEN
    RAISE EXCEPTION 'Tỷ lệ cổ đông vượt 100%% tại %. Mở Cổ đông & tỷ lệ để sửa.', v_over
      USING ERRCODE='23514';
  END IF;$b2$],
      ARRAY[$a3$  RETURN v_result;$a3$,
$b3$  RETURN v_result || jsonb_build_object('settlement_buildings',v_settlements,'blocking_vouchers',v_pending);$b3$]
    ]),
    ('public._profit_write_close_v2(text,uuid,date,text,text,text,uuid[],jsonb)', '065491c430350556057009c36d45b810', '8f6836c8d5abab70663f69aa00bc80bc', ARRAY[
      ARRAY[$a0$      IF v_disposition NOT IN ('RETAINED_EARNINGS', 'CARRY_FORWARD') THEN
        RAISE EXCEPTION
          'Building % has unallocated profit %; choose RETAINED_EARNINGS or CARRY_FORWARD',
          v_building_id, v_unallocated
          USING ERRCODE = '22023';
      END IF;
      IF char_length(COALESCE(v_disposition_reason, '')) NOT BETWEEN 8 AND 500 THEN
        RAISE EXCEPTION 'Unallocated disposition reason must contain 8..500 characters'
          USING ERRCODE = '22023';
      END IF;$a0$,
$b0$      -- Chốt mới và chốt lại giữ nguyên số có dấu sau lương và phân bổ.
      -- Không đổi quyết định của bản chốt cũ khi gửi lại cùng mã yêu cầu.
      IF v_disposition IS NOT NULL AND v_disposition <> 'RETAINED_EARNINGS' THEN
        RAISE EXCEPTION 'Chỉ ghi phần lợi nhuận giữ lại. Tải lại báo cáo trước khi chốt.' USING ERRCODE='22023';
      END IF;
      v_disposition := 'RETAINED_EARNINGS';
      v_disposition_reason := 'Tự động ghi phần lợi nhuận giữ lại theo tháng';$b0$],
      ARRAY[$a1$  IF (v_result->>'idempotent_replay')::boolean THEN RETURN public._profit_enrich_unallocated_v3(v_result,p_adjustments); END IF;$a1$,
$b1$  IF NOT coalesce((v_result->>'idempotent_replay')::boolean,false) THEN$b1$],
      ARRAY[$a2$
  RETURN public._profit_enrich_unallocated_v3(v_result, p_adjustments);$a2$,
$b2$
  END IF;

  -- Gửi lại cũng đọc quyết định của chính lần ghi, kể cả khi khách không gửi
  -- lựa chọn. Không suy diễn từ số dư hiện tại sau khi đã mở khoá hoặc chốt lại.
  RETURN jsonb_set(v_result,'{buildings}',coalesce((
    SELECT jsonb_agg(r.value || jsonb_build_object(
      'unallocated_disposition',d.disposition,'unallocated_disposition_reason',d.reason
    ) ORDER BY r.ord)
    FROM jsonb_array_elements(v_result->'buildings') WITH ORDINALITY AS r(value,ord)
    LEFT JOIN public.profit_unallocated_decisions d
      ON d.organization_id=p_organization_id AND d.run_id=(v_result->>'run_id')::uuid
        AND d.building_id=(r.value->>'building_id')::uuid AND d.period_month=p_period_month
  ),'[]'::jsonb));$b2$]
    ])
  ) AS changes(signature, before_hash, after_hash, edits) LOOP
    target := spec.signature::regprocedure;
    SELECT md5(prosrc), pg_catalog.pg_get_functiondef(oid) INTO STRICT digest, definition
    FROM pg_catalog.pg_proc WHERE oid=target;
    IF digest=spec.after_hash THEN CONTINUE; END IF;
    IF digest<>spec.before_hash THEN
      RAISE EXCEPTION 'Thân hàm % đã đổi', target USING ERRCODE='55000';
    END IF;
    FOREACH edit SLICE 1 IN ARRAY spec.edits LOOP
      IF cardinality(string_to_array(definition,edit[1]))<>2 THEN
        RAISE EXCEPTION 'Không xác định được đoạn cần đổi trong %', target;
      END IF;
      definition := replace(definition,edit[1],edit[2]);
    END LOOP;
    EXECUTE definition;
    IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid=target)<>spec.after_hash THEN
      RAISE EXCEPTION 'Sai kết quả cập nhật %',target;
    END IF;
  END LOOP;
END
$migration$;

-- Chiều ngược lại: không chuyển hồi tố tháng đã chốt chung sang mô hình vận hành.
-- Cấu hình đang dùng trước thay đổi vẫn chỉnh được ghi chú và các điều khoản.
CREATE OR REPLACE FUNCTION app_private.guard_landlord_profit_period_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path TO pg_catalog AS $guard$
DECLARE
  until_month date;
  first_locked date;
BEGIN
  IF NOT NEW.is_active THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.is_active THEN
    IF NEW.effective_from>=OLD.effective_from THEN RETURN NEW; END IF;
    until_month := OLD.effective_from;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('landlord_settlement:' || NEW.building_id::text,0));
  SELECT min(pm.period_month) INTO first_locked
  FROM public.profit_monthly pm
  WHERE pm.organization_id=NEW.organization_id AND pm.building_id=NEW.building_id
    AND pm.status='LOCKED' AND pm.period_month>=NEW.effective_from
    AND (until_month IS NULL OR pm.period_month<until_month);
  IF first_locked IS NOT NULL THEN
    RAISE EXCEPTION 'Nhà này đã chốt lợi nhuận tháng %. Kiểm tra kỳ áp dụng trước khi chuyển sang quyết toán vận hành.',
      to_char(first_locked,'MM/YYYY') USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION app_private.guard_landlord_profit_period_v1() FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE TRIGGER guard_landlord_profit_period
AFTER INSERT OR UPDATE OF effective_from,is_active ON app_private.landlord_operations
FOR EACH ROW EXECUTE FUNCTION app_private.guard_landlord_profit_period_v1();
