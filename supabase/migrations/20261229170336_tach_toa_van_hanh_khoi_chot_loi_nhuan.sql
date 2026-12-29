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
  FOR spec IN SELECT * FROM (VALUES
    ('public._profit_current_state_v2(uuid,date)', '27753a314edf337a0fea0f04e813f94a', '9a59a9985e7ac308d9f64366cc4b8b6d', ARRAY[
      ARRAY[$a0$        'is_virtual', sr.building_is_virtual,$a0$,
$b0$        'is_virtual', sr.building_is_virtual,
        'is_settlement', EXISTS (
          SELECT FROM app_private.landlord_operations o
          WHERE o.organization_id=sr.organization_id AND o.building_id=sr.building_id
            AND o.effective_from<=sr.period_month
            AND (o.is_active OR (SELECT c.action FROM app_private.landlord_settlement_closes c
              WHERE c.organization_id=sr.organization_id AND c.building_id=sr.building_id
                AND c.period_month=sr.period_month ORDER BY c.revision DESC LIMIT 1)='CLOSE')
        ),$b0$]
    ]),
    ('public.shareholder_month_forecast_v1(uuid,date,uuid)', '4596f50efa9e13ba58a27f5e37e4b833', 'f2a1589ed74071e948c6b3f8b6277bfb', ARRAY[
      ARRAY[$a0$  WITH buildings AS MATERIALIZED ($a0$,
$b0$  -- Cùng phạm vi với xem trước chốt. Không phụ thuộc quyền xem quyết toán của cổ đông.
  WITH settlements AS MATERIALIZED (
    SELECT b.id
    FROM public.buildings b
    JOIN app_private.landlord_operations o ON o.organization_id=b.organization_id AND o.building_id=b.id
    LEFT JOIN LATERAL (
      SELECT c.action FROM app_private.landlord_settlement_closes c
      WHERE c.organization_id=o.organization_id AND c.building_id=o.building_id AND c.period_month=p_month
      ORDER BY c.revision DESC LIMIT 1
    ) last_close ON true
    WHERE b.organization_id=p_organization_id AND NOT b.is_virtual AND b.deleted_at IS NULL
      AND o.effective_from<=p_month AND (o.is_active OR last_close.action='CLOSE')
  ), buildings AS MATERIALIZED ($b0$],
      ARRAY[$a1$  ), salary_scope AS ($a1$,
$b1$      AND NOT EXISTS (SELECT FROM settlements op WHERE op.id=b.id)
  ), salary_scope AS MATERIALIZED ($b1$],
      ARRAY[$a2$SELECT DISTINCT other.building_id FROM public.profit_manager_salary_buildings own$a2$,
$b2$SELECT DISTINCT own.building_id AS visible_id,other.building_id FROM public.profit_manager_salary_buildings own$b2$],
      ARRAY[$a3$    JOIN public.profit_manager_salary_buildings other ON other.salary_id=s.id$a3$,
$b3$    JOIN public.profit_managers m ON m.id=s.manager_id AND m.organization_id=p_organization_id AND m.is_active AND m.deleted_at IS NULL
    JOIN public.profit_manager_salary_buildings other ON other.salary_id=s.id$b3$],
      ARRAY[$a4$      'total_rooms',s.total_rooms,$a4$,
$b4$      -- Chỉ báo cho nhà được xem chưa chốt, không trả tên hoặc mã nhà khác trong nhóm.
      'mixed_salary_group',EXISTS (SELECT FROM salary_scope g JOIN settlements op ON op.id=g.building_id WHERE g.visible_id=s.id),
      'total_rooms',s.total_rooms,$b4$]
    ]),
    ('app_private.guard_profit_month_lock_pending_v1()', '0d031fe87bee16d4e2e49c06fe352c6a', 'a5a586e870475c6aaa2edcb060f37516', ARRAY[
      ARRAY[$a0$      v_list || CASE WHEN v_n > 10 THEN ', …' ELSE '' END$a0$,
$b0$      CASE WHEN public.is_super_admin()
        THEN v_list || CASE WHEN v_n > 10 THEN ', …' ELSE '' END
        ELSE 'mở Thu chi để kiểm tra theo quyền' END$b0$]
    ]),
    ('public._profit_state_change_v2(text,uuid,date,text,text,uuid[],text)', 'd9ca5530f2a90ebed9baec67df1db448', '009b59396069d1224b81fbcd64302a8d', ARRAY[
      ARRAY[$a0$  IF p_operation = 'UNLOCK' AND EXISTS ($a0$,
$b0$  -- Bảo vệ cả đường gọi cũ, bao gồm yêu cầu đặt lại nhiều nhà.
  FOR v_building_id IN SELECT unnest(v_building_ids) ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('landlord_settlement:' || v_building_id::text,0));
  END LOOP;
  IF EXISTS (
    SELECT FROM app_private.landlord_operations o
    LEFT JOIN LATERAL (
      SELECT c.action FROM app_private.landlord_settlement_closes c
      WHERE c.organization_id=o.organization_id AND c.building_id=o.building_id AND c.period_month=p_period_month
      ORDER BY c.revision DESC LIMIT 1
    ) last_close ON true
    WHERE o.organization_id=p_organization_id AND o.building_id=ANY(v_building_ids)
      AND o.effective_from<=p_period_month AND (o.is_active OR last_close.action='CLOSE')
  ) THEN
    RAISE EXCEPTION 'Nhà vận hành hộ trong kỳ chỉ xử lý tại Quyết toán vận hành.' USING ERRCODE='55000';
  END IF;

  IF p_operation = 'UNLOCK' AND EXISTS ($b0$],
      ARRAY[$a1$  v_state_hash text;$a1$,
$b1$  v_state_hash text;
  v_expected_state text;$b1$],
      ARRAY[$a2$  IF v_expected_hash IS NOT NULL AND v_expected_hash !~ '^[0-9a-f]{32}$' THEN$a2$,
$b2$  -- Giữ hợp đồng hash nguồn cũ. Trình chốt mới truyền dấu trạng thái
  -- toàn kỳ, gồm cả phiên bản, để bảo vệ lần mở khoá đang xác nhận.
  IF p_operation='UNLOCK' AND v_expected_hash ~ '^state:[0-9a-f]{32}$' THEN
    v_expected_state := substr(v_expected_hash,7);
    v_expected_hash := NULL;
  END IF;
  IF v_expected_hash IS NOT NULL AND v_expected_hash !~ '^[0-9a-f]{32}$' THEN$b2$],
      ARRAY[$a3$    'expected_source_hash', v_expected_hash$a3$,
$b3$    'expected_source_hash', coalesce('state:'||v_expected_state,v_expected_hash)$b3$],
      ARRAY[$a4$  -- NULL intentionally means every current snapshot in the org/period,$a4$,
$b4$  IF v_expected_state IS NOT NULL AND v_expected_state IS DISTINCT FROM
    (public._profit_current_state_v2(p_organization_id,p_period_month)->>'state_hash') THEN
    RAISE EXCEPTION 'PROFIT_SOURCE_CONFLICT trạng thái kỳ đã đổi trước khi mở khoá'
      USING ERRCODE='PT409';
  END IF;

  -- NULL intentionally means every current snapshot in the org/period,$b4$]
    ]),
    ('public._profit_write_close_v2_base(text,uuid,date,text,text,text,uuid[],jsonb)', '91741fe340d354139bca715acbcae068', '211ee6882e5af9e1d9a0e3ac4adb0d47', ARRAY[
      ARRAY[$a0$  PERFORM public._profit_assert_authorized_v2($a0$,
$b0$  -- Trước FOR SHARE và khoá kỳ, cùng thứ tự với lõi phân bổ theo nhà.
  PERFORM app_private.lock_org_for_decision_v1(p_organization_id);
  PERFORM public._profit_assert_authorized_v2($b0$],
      ARRAY[$a1$    'unallocated_profit', COALESCE(sum((x.value->>'unallocated_profit')::numeric), 0)$a1$,
$b1$    'house_pool_amount', COALESCE(sum((x.value->>'house_pool_amount')::numeric), 0),
    'unallocated_profit', COALESCE(sum((x.value->>'unallocated_profit')::numeric), 0)$b1$],
      ARRAY[$a2$      revision_number
    ) VALUES ($a2$,
$b2$      revision_number, shareholder_percent_total, shareholder_allocated_amount,
      house_pool_amount, unallocated_profit, unallocated_disposition, unallocated_disposition_reason
    ) VALUES ($b2$],
      ARRAY[$a3$      v_revision
    )
    ON CONFLICT (building_id, period_month) DO UPDATE$a3$,
$b3$      v_revision,
      (v_row->>'shareholder_percent_total')::numeric,
      (v_row->>'shareholder_allocated_amount')::numeric,
      COALESCE((v_row->>'house_pool_amount')::bigint,0),
      (v_row->>'unallocated_profit')::numeric,
      CASE WHEN abs((v_row->>'unallocated_profit')::numeric)>=0.01 THEN 'RETAINED_EARNINGS' END,
      CASE WHEN abs((v_row->>'unallocated_profit')::numeric)>=0.01 THEN 'Tự động ghi phần lợi nhuận giữ lại theo tháng' END
    )
    ON CONFLICT (building_id, period_month) DO UPDATE$b3$],
      ARRAY[$a4$          revision_number = EXCLUDED.revision_number
    RETURNING pm.id INTO v_pm_id;$a4$,
$b4$          revision_number = EXCLUDED.revision_number,
          shareholder_percent_total = EXCLUDED.shareholder_percent_total,
          shareholder_allocated_amount = EXCLUDED.shareholder_allocated_amount,
          house_pool_amount = EXCLUDED.house_pool_amount,
          unallocated_profit = EXCLUDED.unallocated_profit,
          unallocated_disposition = EXCLUDED.unallocated_disposition,
          unallocated_disposition_reason = EXCLUDED.unallocated_disposition_reason
    RETURNING pm.id INTO v_pm_id;$b4$],
      ARRAY[$a5$        OR b.organization_id IS DISTINCT FROM p_organization_id
      )
  ) THEN
    RAISE EXCEPTION
      'Period contains legacy$a5$,
$b5$        OR b.organization_id IS DISTINCT FROM p_organization_id
      )
      -- Vẫn giữ nguyên bản cũ của nhà quyết toán kể cả khi nhà đã bị xoá mềm.
      AND NOT EXISTS (
        SELECT FROM app_private.landlord_operations o
        WHERE o.organization_id=p_organization_id AND o.building_id=pm.building_id
          AND b.organization_id=p_organization_id AND b.deleted_at IS NOT NULL
          AND o.effective_from<=p_period_month
          AND (o.is_active OR (SELECT c.action FROM app_private.landlord_settlement_closes c
            WHERE c.organization_id=o.organization_id AND c.building_id=o.building_id
              AND c.period_month=p_period_month ORDER BY c.revision DESC LIMIT 1)='CLOSE')
      )
  ) THEN
    RAISE EXCEPTION
      'Period contains legacy$b5$]
    ]),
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
    ('app_private.profit_preview_before_house_pool_v1(uuid,date,uuid[],jsonb,text,boolean)', 'd18891741a071eaf74469c39f6ded98e', '8bc08a8b033e1a251123560ec30fd774', ARRAY[
      ARRAY[$a0$  v_result jsonb;$a0$,
$b0$  v_result jsonb;
  v_settlements jsonb := '[]'::jsonb;
  v_pending jsonb := '[]'::jsonb;
  v_lock_id uuid;
  v_over text;
  v_schedules jsonb;
  v_full_view boolean;$b0$],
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
    -- Mọi nhà và sổ quỹ của phiếu phải thuộc phạm vi đọc ở chính công ty này.
    v_full_view := public.is_super_admin() OR EXISTS (
      SELECT FROM app_private.authorized_scope_v3('income_expenses.view',p_organization_id) normal
      CROSS JOIN app_private.authorized_scope_v3('income_expenses.restricted_view',p_organization_id) restricted
      WHERE normal.org_wide AND restricted.org_wide
    );
    SELECT coalesce(jsonb_agg(jsonb_build_object('building_id', ie.building_id, 'type', ie.type,
      'voucher_id', CASE WHEN v_full_view THEN ie.id END,
      'code', CASE WHEN v_full_view THEN nullif(ie.code,'') END
    ) ORDER BY ie.building_id,ie.voucher_date,ie.id),'[]'::jsonb)
    INTO v_pending
    FROM public.income_expenses ie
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

    -- Cùng mốc và số lượt với generate_recurring_vouchers. Dò cả lỗ hổng
    -- trước ngày lặp kế tiếp, giữ kỳ gốc dù người dùng đã dời ngày chi.
    IF v_full_view THEN
      WITH parents AS MATERIALIZED (
        SELECT p.id,p.building_id,p.repeat_cycle,p.repeat_count,p.repeat_infinity,p.voucher_date
        FROM public.income_expenses p
        WHERE p.organization_id=p_organization_id AND p.building_id=ANY(p_building_ids)
          AND p.deleted_at IS NULL AND p.type='EXPENSE' AND p.repeat_parent_id IS NULL
          AND p.commission_kind IS NULL AND p.business_result_accounting IS DISTINCT FROM false
          AND p.repeat_cycle IN ('WEEK','MONTH','QUARTER','YEAR') AND (p.repeat_infinity OR p.repeat_count>0)
          AND (p.approval_status='APPROVED' OR (p.approval_status='UNAPPROVED'
            AND app_private.thu_chi_mot_duong_v1(p_organization_id)))
      ), dates AS MATERIALIZED (
        SELECT p.*, k, public.add_cycle(p.voucher_date,p.repeat_cycle,k) AS due
        FROM parents p CROSS JOIN LATERAL generate_series(1,least(240,(v_period_end-p.voucher_date)/7+1)) k
      ), slots AS MATERIALIZED (
        SELECT d.*, date_trunc(lower(d.repeat_cycle),d.due)::date AS first_day
        FROM dates d
        WHERE d.due<=least(v_period_end,(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
          AND (d.repeat_infinity OR d.k<=d.repeat_count+1)
      ), occurrences AS (
        SELECT s.*, r.is_root, r.child_voucher_id, legacy.id AS legacy_id,
          count(*) FILTER (WHERE r.is_root AND legacy.id IS NULL) OVER (
            PARTITION BY s.id ORDER BY s.k ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
          ) AS skipped
        FROM slots s
        LEFT JOIN LATERAL (
          SELECT q.is_root,q.child_voucher_id FROM app_private.recurring_voucher_periods q
          WHERE q.parent_voucher_id=s.id AND q.organization_id=p_organization_id
            AND q.due_date>=s.first_day AND q.due_date<public.add_cycle(s.first_day,s.repeat_cycle,1)
          ORDER BY q.is_root,q.due_date,q.cycle LIMIT 1
        ) r ON true
        LEFT JOIN LATERAL (
          SELECT c.id FROM public.income_expenses c
          WHERE c.repeat_parent_id=s.id AND c.organization_id=p_organization_id AND c.voucher_date=s.due
            AND NOT EXISTS (SELECT FROM app_private.recurring_voucher_periods l WHERE l.child_voucher_id=c.id AND l.cycle<>'NONE')
          ORDER BY (c.deleted_at IS NULL AND c.approval_status IS DISTINCT FROM 'CANCELLED') DESC,c.created_at,c.id LIMIT 1
        ) legacy ON true
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object('building_id',o.building_id,'parent_id',o.id,
        'due_date',o.due,'child_id',child.id) ORDER BY o.building_id,o.id,o.due),'[]'::jsonb)
      INTO v_schedules FROM occurrences o
      LEFT JOIN public.income_expenses child ON child.id=coalesce(o.child_voucher_id,o.legacy_id)
        AND child.organization_id=p_organization_id AND child.building_id=o.building_id AND child.repeat_parent_id=o.id
        AND child.deleted_at IS NULL AND child.approval_status IN ('APPROVED','UNAPPROVED') AND child.type='EXPENSE'
      WHERE o.due>=p_period_month AND (o.repeat_infinity OR o.k-o.skipped<=o.repeat_count)
        AND (child.id IS NOT NULL OR (o.is_root IS NULL AND o.legacy_id IS NULL));
    END IF;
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
$b3$  -- Giữ nguyên dấu từng nhà dùng đối chiếu phát sinh. Dấu toàn kỳ kiểm thêm
  -- trạng thái và phiên bản để hai lần chốt lại cùng nguồn không ghi đè nhau.
  v_result := jsonb_set(v_result,'{source_hash}',to_jsonb(md5((v_result->>'source_hash') || coalesce((
    SELECT jsonb_agg(jsonb_build_array(b->>'building_id',b->>'current_status',b->>'current_revision_number')
      ORDER BY b->>'building_id')::text FROM jsonb_array_elements(v_result->'buildings') b
  ),'[]'))));
  RETURN v_result || jsonb_build_object('settlement_buildings',v_settlements,'blocking_vouchers',v_pending,'recurring_expenses',v_schedules);$b3$]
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

-- Các kỳ đã tồn tại cả hai loại chốt được giữ nguyên. Chỉ xét lần ghi mới.
CREATE OR REPLACE FUNCTION app_private.guard_settlement_profit_lock_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path TO pg_catalog AS $guard$
BEGIN
  IF NEW.action='CLOSE' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('landlord_settlement:' || NEW.building_id::text,0));
    IF EXISTS (SELECT FROM public.profit_monthly pm WHERE pm.organization_id=NEW.organization_id
      AND pm.building_id=NEW.building_id AND pm.period_month=NEW.period_month AND pm.status='LOCKED') THEN
      RAISE EXCEPTION 'Đã có bản chốt lợi nhuận cho nhà này trong tháng %. Đối chiếu lịch sử trước khi quyết toán.',
        to_char(NEW.period_month,'MM/YYYY') USING ERRCODE='55000';
    END IF;
  END IF;
  RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION app_private.guard_settlement_profit_lock_v1() FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE TRIGGER guard_settlement_profit_lock
BEFORE INSERT ON app_private.landlord_settlement_closes
FOR EACH ROW EXECUTE FUNCTION app_private.guard_settlement_profit_lock_v1();
