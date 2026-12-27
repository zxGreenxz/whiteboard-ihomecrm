-- Chỉ chạy nội bộ trong một giao dịch, sau khi tắt thu theo hợp đồng.
-- Trước tệp này gọi SELECT set_config('app.debt_detach_run_id', <mã lượt gỡ>::text, true).
-- Dừng nếu tờ đã đổi. Lập phiên bản ngược, giữ bản chụp và toàn bộ lịch sử thu.
DO $undo$
DECLARE
  run uuid:=nullif(current_setting('app.debt_detach_run_id',true),'')::uuid;
  org uuid;
  con uuid;
  actor uuid;
  snap app_private.invoice_debt_detach_snapshots%ROWTYPE;
  inv public.invoices%ROWTYPE;
  doc jsonb;
  restored jsonb;
  old_debt numeric;
  expected numeric;
  n integer:=0;
BEGIN
  SELECT s.organization_id INTO org FROM app_private.invoice_debt_detach_snapshots s WHERE s.run_id=run LIMIT 1;
  IF org IS NULL OR EXISTS(SELECT FROM app_private.invoice_debt_detach_snapshots s
      WHERE s.run_id=run AND s.organization_id<>org) THEN
    RAISE EXCEPTION 'Chưa có mã lượt gỡ hợp lệ.' USING ERRCODE='22023',HINT='job_rule:debt_undo_run';
  END IF;
  PERFORM app_private.lock_org_for_decision_v1(org);
  PERFORM 1 FROM app_private.server_feature_flags
    WHERE feature_key='thu_tien.no_o_to_cu.v1' AND mode='OFF' FOR UPDATE;
  IF NOT FOUND OR app_private.collect_by_contract_enabled_v1(org)
    OR EXISTS(SELECT FROM app_private.server_feature_flag_canary_orgs WHERE feature_key='thu_tien.no_o_to_cu.v1') THEN
    RAISE EXCEPTION 'Tắt thu theo hợp đồng trước khi lùi gỡ nợ.' USING ERRCODE='PT409',HINT='job_rule:debt_undo_flag';
  END IF;
  SELECT m.user_id INTO actor
    FROM public.organization_memberships m
    JOIN public.role_bindings b ON b.organization_id=m.organization_id AND b.membership_id=m.id
    JOIN public.organization_roles r ON r.id=b.role_id AND r.organization_id=b.organization_id
   WHERE m.organization_id=org AND m.status='ACTIVE' AND m.member_type='OWNER' AND m.revoked_at IS NULL
     AND r.status='ACTIVE' AND r.is_system AND r.system_key='TENANT_OWNER'
     AND m.valid_from<=now() AND (m.valid_to IS NULL OR m.valid_to>now())
     AND (b.valid_from IS NULL OR b.valid_from<=now()) AND (b.valid_to IS NULL OR b.valid_to>now())
     AND m.activated_at IS NOT NULL
   ORDER BY m.activated_at,m.user_id LIMIT 1;
  IF actor IS NULL THEN
    RAISE EXCEPTION 'Không có chủ công ty đang có hiệu lực để ghi nhận lần lùi.'
      USING ERRCODE='PT409',HINT='job_rule:debt_undo_owner';
  END IF;
  FOR con IN SELECT DISTINCT s.contract_id FROM app_private.invoice_debt_detach_snapshots s
             WHERE s.run_id=run ORDER BY s.contract_id
  LOOP
    PERFORM 1 FROM public.contracts WHERE organization_id=org AND id=con FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Không còn hợp đồng của lượt gỡ.' USING ERRCODE='PT409',HINT='job_rule:debt_undo_contract';
    END IF;
    PERFORM 1 FROM public.invoices i WHERE i.organization_id=org AND i.contract_id=con ORDER BY i.id FOR UPDATE;
    SELECT s.contract_debt_before,coalesce(s.checked_total,s.contract_debt_before) INTO old_debt,expected
      FROM app_private.invoice_debt_detach_snapshots s WHERE s.run_id=run AND s.contract_id=con LIMIT 1;
    IF app_private.contract_open_debt_v1(org,con) IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'Công nợ đã thay đổi từ lúc gỡ. Cần đối chiếu trước khi lùi.'
        USING ERRCODE='PT409',HINT='job_rule:debt_undo_before';
    END IF;
    FOR snap IN SELECT s.* FROM app_private.invoice_debt_detach_snapshots s
      WHERE s.run_id=run AND s.contract_id=con ORDER BY s.created_at DESC,s.invoice_id FOR UPDATE
    LOOP
      SELECT i.* INTO inv FROM public.invoices i
        WHERE i.id=snap.invoice_id AND i.contract_id=con AND i.organization_id=org AND i.deleted_at IS NULL;
      IF NOT FOUND OR snap.reversed_at IS NOT NULL OR snap.invoice_after IS NULL
         OR snap.contract_debt_before IS DISTINCT FROM old_debt THEN
        RAISE EXCEPTION 'Thiếu ảnh hoá đơn hoặc lượt gỡ đã được lùi.'
          USING ERRCODE='PT409',HINT='job_rule:debt_undo_snapshot';
      END IF;
      doc:=to_jsonb(inv)||jsonb_build_object('items',coalesce((
        SELECT jsonb_agg(to_jsonb(t) ORDER BY t.sort_order,t.created_at,t.id)
          FROM public.invoice_items t WHERE t.invoice_id=inv.id AND t.organization_id=org),'[]'::jsonb));
      IF doc IS DISTINCT FROM snap.invoice_after THEN
        RAISE EXCEPTION 'Hoá đơn đã thay đổi từ lúc gỡ. Không thể lùi tự động.'
          USING ERRCODE='PT409',HINT='job_rule:debt_undo_changed';
      END IF;
      IF snap.status_before IN ('APPROVED','PARTIAL_PAID','OVERDUE') THEN
        PERFORM app_private.sync_finance_invoice_components_v1(inv.id);
        restored:=doc||jsonb_build_object('previous_debt',snap.previous_debt,
          'previous_debt_sources',snap.previous_debt_sources,'total_amount',snap.total_amount,
          'adjustment_revision',inv.adjustment_revision+1,'adjustment_review_status','PENDING',
          'remaining_amount',snap.total_amount-snap.paid_amount,'status',snap.status_before);
        INSERT INTO public.invoice_adjustments(organization_id,invoice_id,revision,idempotency_key,
            request_fingerprint,reason,before_snapshot,after_snapshot,before_total,after_total,delta,adjusted_by)
          VALUES(org,inv.id,inv.adjustment_revision+1,'undo-detach-'||run||'-'||inv.id,
            md5(jsonb_build_array(doc,restored)::text),'Lùi lần trả nợ về hoá đơn gốc',doc,restored,
            inv.total_amount,snap.total_amount,snap.detached_amount,actor);
        UPDATE public.invoices SET previous_debt=snap.previous_debt,previous_debt_sources=snap.previous_debt_sources,
          total_amount=snap.total_amount,adjustment_revision=inv.adjustment_revision+1,
          adjustment_review_status='PENDING',updated_at=clock_timestamp() WHERE id=inv.id;
        PERFORM app_private.sync_finance_invoice_components_v1(inv.id);
        IF app_private.invoice_component_manifest_matches_v1(inv.id) IS DISTINCT FROM true THEN
          RAISE EXCEPTION 'Phân bổ kế toán chưa khớp sau khi lùi.' USING ERRCODE='PT409',HINT='job_rule:debt_undo_manifest';
        END IF;
        PERFORM public.recompute_invoice_for_id(inv.id);
      ELSE
        UPDATE public.invoices SET previous_debt=snap.previous_debt,previous_debt_sources=snap.previous_debt_sources,
          total_amount=snap.total_amount,updated_at=clock_timestamp() WHERE id=inv.id;
      END IF;
      UPDATE app_private.invoice_debt_detach_snapshots SET reversed_at=clock_timestamp()
        WHERE run_id=run AND invoice_id=inv.id;
      n:=n+1;
    END LOOP;
    IF app_private.contract_open_debt_v1(org,con) IS DISTINCT FROM old_debt THEN
      RAISE EXCEPTION 'Tổng nợ không khớp ảnh trước khi gỡ. Dừng toàn bộ lượt lùi.'
        USING ERRCODE='PT409',HINT='job_rule:debt_undo_after';
    END IF;
  END LOOP;
  RAISE NOTICE 'Đã lùi % hoá đơn của lượt %',n,run;
END $undo$;
