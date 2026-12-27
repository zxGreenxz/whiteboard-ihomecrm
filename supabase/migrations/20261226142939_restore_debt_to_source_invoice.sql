-- Chỉ cài công cụ nội bộ. Không tự chạy trên dữ liệu và không bật công tắc.
-- Không cấp EXECUTE cho API. Chạy thử được trong giao dịch READ ONLY.
CREATE TABLE IF NOT EXISTS app_private.invoice_debt_detach_snapshots (
  run_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  previous_debt numeric NOT NULL,
  previous_debt_sources jsonb NOT NULL,
  total_amount numeric NOT NULL,
  paid_amount numeric NOT NULL,
  revision_before bigint NOT NULL,
  status_before text NOT NULL,
  review_before text,
  detached_amount numeric NOT NULL CHECK (detached_amount > 0),
  kept_sources jsonb NOT NULL,
  checked_total numeric,
  PRIMARY KEY (run_id, invoice_id)
);
ALTER TABLE app_private.invoice_debt_detach_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.invoice_debt_detach_snapshots FROM PUBLIC,anon,authenticated,service_role;

-- Lưu cả kết quả để kịch bản lùi dừng khi tờ đã được sửa hay có phát sinh mới.
ALTER TABLE app_private.invoice_debt_detach_snapshots
  ADD COLUMN IF NOT EXISTS contract_debt_before numeric,
  ADD COLUMN IF NOT EXISTS invoice_after jsonb,
  ADD COLUMN IF NOT EXISTS reversed_at timestamptz;

-- Tờ nháp và chờ duyệt có thể gánh nợ dù chưa được thu.
CREATE OR REPLACE FUNCTION app_private.contract_open_debt_v1(p_org uuid, p_contract uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $debt$
  SELECT coalesce(sum(x.effective_outstanding_at_carrier),0)
    FROM public.invoice_effective_outstanding_v1(ARRAY(
      SELECT i.id FROM public.invoices i
       WHERE i.organization_id=p_org AND i.contract_id=p_contract AND i.deleted_at IS NULL
         AND i.status IN ('DRAFT','PENDING_APPROVAL','APPROVED','PARTIAL_PAID','OVERDUE')
         AND NOT EXISTS (SELECT FROM app_private.invoice_loss_requests l
             WHERE l.organization_id=p_org AND l.invoice_id=i.id AND l.status='APPROVED')
    )) x
$debt$;
REVOKE ALL ON FUNCTION app_private.contract_open_debt_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Một tờ chỉ được xử lý riêng cùng tổng nợ đã đối chiếu. Không sửa phiếu thu cũ.
DROP FUNCTION IF EXISTS app_private.detach_carried_invoice_debt_v1(uuid,boolean,uuid,numeric);
CREATE OR REPLACE FUNCTION app_private.detach_carried_invoice_debt_v1(
  p_org uuid, p_apply boolean DEFAULT false, p_invoice uuid DEFAULT NULL, p_checked_total numeric DEFAULT NULL,
  p_skip_contracts uuid[] DEFAULT ARRAY[]::uuid[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $detach$
DECLARE
  run uuid:=gen_random_uuid();
  planned_sources jsonb;
  held_by uuid;
  skip_contract boolean;
  actor uuid;
  con uuid;
  inv public.invoices%ROWTYPE;
  src public.invoices%ROWTYPE;
  source jsonb;
  source_id uuid;
  charge numeric;
  copied numeric;
  kept jsonb;
  reasons jsonb;
  detached numeric;
  detail jsonb;
  reason text;
  before_debt numeric;
  after_debt numeric;
  next_total numeric;
  non_revenue numeric;
  paid_into_debt boolean;
  item_rows jsonb;
  doc jsonb;
  is_issued boolean;
  matched boolean:=false;
  lines jsonb:='[]';
  stamp text:='Nợ tháng trước trở về hoá đơn gốc';
BEGIN
  IF p_org IS NULL OR p_apply IS NULL OR p_skip_contracts IS NULL OR array_position(p_skip_contracts,NULL) IS NOT NULL
     OR (p_invoice IS NULL)<>(p_checked_total IS NULL)
     OR p_checked_total::text IN ('NaN','Infinity','-Infinity') THEN
    RAISE EXCEPTION 'Cần công ty. Khi chọn một tờ, cần cả tổng nợ hợp đồng đã đối chiếu.' USING ERRCODE='22023', HINT='job_rule:debt_detach_arguments';
  END IF;
  IF p_apply THEN
    PERFORM app_private.lock_org_for_decision_v1(p_org);
    SELECT m.user_id INTO actor
      FROM public.organization_memberships m
      JOIN public.role_bindings b ON b.organization_id=m.organization_id AND b.membership_id=m.id
      JOIN public.organization_roles r ON r.id=b.role_id AND r.organization_id=b.organization_id
     WHERE m.organization_id=p_org AND m.status='ACTIVE' AND m.member_type='OWNER' AND m.revoked_at IS NULL
       AND r.status='ACTIVE' AND r.is_system AND r.system_key='TENANT_OWNER'
       AND m.valid_from<=now() AND (m.valid_to IS NULL OR m.valid_to>now())
       AND (b.valid_from IS NULL OR b.valid_from<=now()) AND (b.valid_to IS NULL OR b.valid_to>now())
       AND m.activated_at IS NOT NULL
     ORDER BY m.activated_at, m.user_id LIMIT 1;
    IF actor IS NULL THEN
      RAISE EXCEPTION 'Không có chủ công ty đang có hiệu lực để ghi nhận lần gỡ nợ.'
        USING ERRCODE='PT409', HINT='job_rule:debt_detach_owner';
    END IF;
  END IF;
  FOR con IN
    SELECT DISTINCT i.contract_id FROM public.invoices i
     WHERE i.organization_id=p_org AND i.deleted_at IS NULL AND i.contract_id IS NOT NULL
       AND (p_invoice IS NULL OR i.id=p_invoice) AND i.previous_debt>0
       AND i.status IN ('DRAFT','PENDING_APPROVAL','APPROVED','PARTIAL_PAID','OVERDUE')
     ORDER BY i.contract_id
  LOOP
    planned_sources:='{}';
    skip_contract:=con=ANY(p_skip_contracts);
    IF p_apply AND NOT skip_contract THEN
      PERFORM 1 FROM public.contracts c WHERE c.id=con AND c.organization_id=p_org FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Không tìm thấy hợp đồng trong công ty.' USING ERRCODE='PT409', HINT='job_rule:debt_detach_contract'; END IF;
      PERFORM 1 FROM public.invoices i WHERE i.contract_id=con AND i.organization_id=p_org ORDER BY i.id FOR UPDATE;
    END IF;
    before_debt:=app_private.contract_open_debt_v1(p_org,con);
    FOR inv IN
      SELECT i.* FROM public.invoices i
       WHERE i.organization_id=p_org AND i.contract_id=con AND i.deleted_at IS NULL
         AND i.status IN ('DRAFT','PENDING_APPROVAL','APPROVED','PARTIAL_PAID','OVERDUE')
         AND (p_invoice IS NULL OR i.id=p_invoice) AND i.previous_debt>0
       ORDER BY i.created_at DESC, i.id DESC
    LOOP
      matched:=true;
      detached:=0; copied:=0; kept:='[]'; reasons:='[]';
      detail:=jsonb_build_object('contract_id',con,'invoice_id',inv.id,'billing_month',inv.billing_month,
        'status',inv.status,'previous_debt',inv.previous_debt,'total_amount',inv.total_amount,'before_contract',before_debt);
      -- Tờ mới đã xét được đọc theo danh sách nguồn sẽ giữ. Vì vậy bản chỉ đọc và
      -- lượt áp có cùng quyết định, kể cả khi chỉ được phép xử lý một tờ.
      SELECT c.id INTO held_by FROM public.invoices c
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(planned_sources->c.id::text,
          CASE WHEN jsonb_typeof(c.previous_debt_sources)='array' THEN c.previous_debt_sources ELSE '[]'::jsonb END)) ref
       WHERE c.organization_id=p_org AND c.contract_id=con AND c.deleted_at IS NULL
         AND c.created_at>inv.created_at AND c.status IN ('DRAFT','PENDING_APPROVAL','APPROVED','PARTIAL_PAID','OVERDUE')
         AND ref->>'type'='invoice' AND lower(ref->>'id')=inv.id::text
       ORDER BY c.created_at DESC,c.id DESC LIMIT 1;
      IF skip_contract OR held_by IS NOT NULL THEN
        reason:=CASE WHEN skip_contract THEN 'Hợp đồng đang chờ, không gỡ'
                     ELSE 'Tờ mới hơn vẫn đang gánh nợ của tờ này' END;
        IF p_apply AND p_invoice IS NOT NULL THEN
          RAISE EXCEPTION '%',reason USING ERRCODE='PT409', HINT='job_rule:debt_detach_held';
        END IF;
        lines:=lines||jsonb_build_array(detail||jsonb_build_object('detach',0,'after_total',inv.total_amount,
          'review',jsonb_build_array(jsonb_build_object('reason',reason,'carrier_id',held_by))));
        CONTINUE;
      END IF;
      -- V5 thu doanh thu (gồm cả nợ hoá đơn cũ) trước cọc và khoản nội bộ.
      -- Nếu tiền đã tới phần nợ đó, gỡ ra sẽ đổi loại tiền đã ghi trên phiếu.
      SELECT coalesce(sum(t.amount),0) INTO non_revenue
        FROM public.invoice_items t WHERE t.invoice_id=inv.id AND t.accounting_class IN ('DEPOSIT','NON_PNL');
      -- Nguồn cọc đã nằm trong previous_debt, chỉ trừ các dòng riêng trên tờ này.
      paid_into_debt:=coalesce(inv.paid_amount,0)>inv.total_amount-inv.previous_debt-non_revenue;
      IF paid_into_debt AND p_invoice IS NOT NULL THEN
        RAISE EXCEPTION 'Tiền đã thu đang tính vào nợ cũ. Kiểm tra lại trước khi gỡ.'
          USING ERRCODE='PT409', HINT='job_rule:debt_detach_overpaid';
      END IF;
      FOR source IN SELECT value FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(inv.previous_debt_sources)='array' THEN inv.previous_debt_sources ELSE '[]'::jsonb END)
      LOOP
        reason:=NULL;
        source_id:=CASE WHEN source->>'type'='invoice' AND source->>'id' ~*
          '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' THEN (source->>'id')::uuid END;
        charge:=CASE WHEN source->>'amount' ~ '^[0-9]+([.][0-9]+)?$' THEN (source->>'amount')::numeric END;
        SELECT i.* INTO src FROM public.invoices i WHERE i.id=source_id AND i.contract_id=con
          AND i.organization_id=p_org AND i.created_at<inv.created_at AND i.deleted_at IS NULL;
        IF NOT FOUND OR coalesce(charge,0)<=0 THEN
          reason:='Chưa xác định được tờ gốc hoặc số đã chép';
        ELSIF 1 < (
          SELECT count(*) FROM public.invoices c
            CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.previous_debt_sources)='array'
              THEN c.previous_debt_sources ELSE '[]'::jsonb END) ref
           WHERE c.organization_id=p_org AND c.contract_id=con AND c.deleted_at IS NULL
             AND c.created_at>src.created_at AND c.status IN ('DRAFT','PENDING_APPROVAL','APPROVED','PARTIAL_PAID','OVERDUE')
             AND ref->>'type'='invoice' AND lower(ref->>'id')=src.id::text
        ) THEN
          reason:='Một nguồn được chép nhiều lần trên các tờ đang mở';
        ELSIF paid_into_debt THEN
          reason:=CASE WHEN non_revenue>0 THEN 'Tờ có cọc hoặc khoản nội bộ, tiền đã thu đang tính vào nợ cũ'
                       ELSE 'Tờ gánh đã thu lấn vào nợ cũ' END;
        ELSIF EXISTS (SELECT FROM app_private.invoice_loss_requests l WHERE l.organization_id=p_org
                   AND l.invoice_id IN (src.id,inv.id) AND l.status='APPROVED') THEN
          reason:='Nợ đã đóng, cần kiểm tra riêng';
        ELSIF p_invoice IS NULL AND src.status NOT IN ('APPROVED','PARTIAL_PAID','OVERDUE') THEN
          reason:='Tờ nguồn không còn mở';
        ELSIF p_invoice IS NULL AND coalesce(src.remaining_amount,0)<charge THEN
          reason:='Tờ nguồn còn thiếu ít hơn số đã chép';
        END IF;
        copied:=copied+coalesce(charge,0);
        IF reason IS NULL THEN
          detached:=detached+charge;
        ELSE
          kept:=kept||jsonb_build_array(source);
          reasons:=reasons||jsonb_build_array(jsonb_build_object('source_id',source_id,'month',src.billing_month,
            'copied',charge,'remaining',src.remaining_amount,'reason',reason));
        END IF;
      END LOOP;
      IF copied IS DISTINCT FROM inv.previous_debt THEN
        detached:=0;
        reasons:=reasons||jsonb_build_array(jsonb_build_object('reason','Tổng nguồn không khớp số nợ đã chép'));
      END IF;
      IF detached>0 THEN
        planned_sources:=planned_sources||jsonb_build_object(inv.id::text,kept);
      END IF;
      next_total:=inv.total_amount-detached;
      IF detached>0 AND next_total<coalesce(inv.paid_amount,0) THEN
        RAISE EXCEPTION 'Sau khi gỡ, tổng hoá đơn thấp hơn số đã thu. Kiểm tra lại trước khi gỡ.'
          USING ERRCODE='PT409', HINT='job_rule:debt_detach_overpaid';
      END IF;
      lines:=lines||jsonb_build_array(detail||jsonb_build_object('detach',detached,'after_total',next_total,'review',reasons));
      IF p_apply AND p_invoice IS NOT NULL AND detached=0 THEN
        RAISE EXCEPTION 'Chưa có nguồn hợp lệ để gỡ trên tờ được chọn.' USING ERRCODE='PT409', HINT='job_rule:debt_detach_source';
      END IF;
      IF NOT p_apply OR detached=0 THEN CONTINUE; END IF;
      is_issued:=inv.status IN ('APPROVED','PARTIAL_PAID','OVERDUE');
      INSERT INTO app_private.invoice_debt_detach_snapshots(
        run_id,organization_id,contract_id,invoice_id,actor_id,previous_debt,previous_debt_sources,
        total_amount,paid_amount,revision_before,status_before,review_before,detached_amount,kept_sources,checked_total)
      VALUES(run,p_org,con,inv.id,actor,inv.previous_debt,inv.previous_debt_sources,inv.total_amount,
        coalesce(inv.paid_amount,0),inv.adjustment_revision,inv.status,inv.adjustment_review_status,detached,kept,p_checked_total);
      IF is_issued THEN
        PERFORM app_private.sync_finance_invoice_components_v1(inv.id);
        SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.sort_order,t.created_at,t.id),'[]'::jsonb)
          INTO item_rows FROM public.invoice_items t WHERE t.invoice_id=inv.id AND t.organization_id=p_org;
        doc:=to_jsonb(inv)||jsonb_build_object('items',item_rows);
        INSERT INTO public.invoice_adjustments(organization_id,invoice_id,revision,idempotency_key,
          request_fingerprint,reason,before_snapshot,after_snapshot,before_total,after_total,delta,adjusted_by)
        VALUES(p_org,inv.id,inv.adjustment_revision+1,'detach-'||run||'-'||inv.id,
          md5(jsonb_build_object('from',doc,'kept',kept,'total',next_total)::text),stamp,doc,
          doc||jsonb_build_object('previous_debt',inv.previous_debt-detached,'previous_debt_sources',kept,
            'total_amount',next_total,'adjustment_revision',inv.adjustment_revision+1,
            'remaining_amount',next_total-coalesce(inv.paid_amount,0),'adjustment_review_status','PENDING'),
          inv.total_amount,next_total,-detached,actor);
        UPDATE public.invoices SET previous_debt=inv.previous_debt-detached, previous_debt_sources=kept,
          total_amount=next_total, adjustment_revision=inv.adjustment_revision+1,
          adjustment_review_status='PENDING',updated_at=clock_timestamp() WHERE id=inv.id;
        PERFORM app_private.sync_finance_invoice_components_v1(inv.id);
        IF app_private.invoice_component_manifest_matches_v1(inv.id) IS DISTINCT FROM true THEN
          RAISE EXCEPTION 'Phân bổ kế toán chưa khớp hoá đơn sau khi gỡ nợ.' USING ERRCODE='PT409', HINT='job_rule:debt_detach_manifest';
        END IF;
        PERFORM public.recompute_invoice_for_id(inv.id);
      ELSE
        UPDATE public.invoices SET previous_debt=inv.previous_debt-detached, previous_debt_sources=kept,
          total_amount=next_total,updated_at=clock_timestamp() WHERE id=inv.id;
      END IF;
      UPDATE app_private.invoice_debt_detach_snapshots s
         SET contract_debt_before=before_debt,
             invoice_after=to_jsonb(i)||jsonb_build_object('items',coalesce((
               SELECT jsonb_agg(to_jsonb(t) ORDER BY t.sort_order,t.created_at,t.id)
                 FROM public.invoice_items t WHERE t.invoice_id=i.id AND t.organization_id=p_org),'[]'::jsonb))
        FROM public.invoices i WHERE s.run_id=run AND s.invoice_id=inv.id AND i.id=s.invoice_id;
    END LOOP;
    IF p_apply AND NOT skip_contract THEN
      after_debt:=app_private.contract_open_debt_v1(p_org,con);
      IF after_debt IS DISTINCT FROM coalesce(p_checked_total,before_debt) THEN
        RAISE EXCEPTION 'Tổng nợ hợp đồng % không khớp. Dừng toàn bộ lượt.',con USING ERRCODE='PT409', HINT='job_rule:debt_detach_total';
      END IF;
    END IF;
  END LOOP;
  IF p_invoice IS NOT NULL AND NOT matched THEN
    RAISE EXCEPTION 'Không có tờ đang gánh nợ phù hợp trong công ty.' USING ERRCODE='22023', HINT='job_rule:debt_detach_carrier';
  END IF;
  RETURN jsonb_build_object('applied',p_apply,'run_id',CASE WHEN p_apply THEN run END,'rows',lines);
END
$detach$;
REVOKE ALL ON FUNCTION app_private.detach_carried_invoice_debt_v1(uuid,boolean,uuid,numeric,uuid[])
  FROM PUBLIC,anon,authenticated,service_role;

-- Sau phần 2 và điện chuyển phòng. Giữ nguyên mọi phân bổ và phiếu thu lịch sử.
DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.adjust_invoice_v2(uuid,jsonb,numeric,text,text,text,bigint,numeric,timestamp with time zone,text)', 'b4c16c48bd2d08cddcb07442a56ecaa9', 'bf241c43132edf9afa37640a7a5e017a', ARRAY[
ARRAY[$v0a$  FOR coverage IN SELECT old_c.component_kind,sum(a.amount) AS amount FROM public.finance_invoice_component_allocations a
    JOIN public.invoice_payment_collections c ON c.id=a.collection_id AND c.status='ACTIVE'
    JOIN public.finance_invoice_components old_c ON old_c.id=a.component_id WHERE a.invoice_id=p_invoice_id GROUP BY old_c.component_kind LOOP
    IF coverage.amount>coalesce((SELECT amount FROM public.finance_invoice_components c WHERE c.manifest_id=manifest AND c.component_kind=coverage.component_kind),0) THEN$v0a$,
$v0b$  -- Phân bổ cũ không sửa được. Nợ đã gỡ và tiền tháng đều thuộc phần doanh thu.
  FOR coverage IN
    SELECT CASE WHEN old_c.component_kind='CARRIED_INVOICE_DEBT' THEN 'CURRENT_CHARGE'
                ELSE old_c.component_kind END AS component_kind, sum(a.amount) AS amount
      FROM public.finance_invoice_component_allocations a
      JOIN public.invoice_payment_collections c ON c.id=a.collection_id AND c.status='ACTIVE'
      JOIN public.finance_invoice_components old_c ON old_c.id=a.component_id
     WHERE a.invoice_id=p_invoice_id GROUP BY 1 LOOP
    IF coverage.amount>coalesce((SELECT sum(c.amount) FROM public.finance_invoice_components c
      WHERE c.manifest_id=manifest AND CASE WHEN c.component_kind='CARRIED_INVOICE_DEBT' THEN 'CURRENT_CHARGE'
        ELSE c.component_kind END=coverage.component_kind),0) THEN$v0b$]
    ]),
    ('app_private.allocate_finance_collection_components_v1(uuid)', 'a2be26eb7c1240a650a39ad7f835e724', '3bb06ddf0fcd045bcdba3804843bb0ad', ARRAY[
ARRAY[$v0a$    IF component.component_kind='CURRENT_CHARGE' THEN covered:=covered+legacy_pnl; END IF;$v0a$,
$v0b$    IF component.component_kind='CURRENT_CHARGE' THEN
      -- Chỉ tính vào tiền tháng phần đã phân bổ vượt nợ hoá đơn còn giữ trên phiên bản này.
      covered:=covered+legacy_pnl+greatest(
        coalesce((SELECT sum(a.amount) FROM public.finance_invoice_component_allocations a
          JOIN public.invoice_payment_collections c ON c.id=a.collection_id AND c.status='ACTIVE'
          JOIN public.finance_invoice_components o ON o.id=a.component_id
         WHERE a.invoice_id=collection.invoice_id AND a.collection_id<>p_collection_id
           AND o.component_kind='CARRIED_INVOICE_DEBT'),0)
        -coalesce((SELECT sum(c.amount) FROM public.finance_invoice_components c
          WHERE c.manifest_id=manifest AND c.component_kind='CARRIED_INVOICE_DEBT'),0),0);
    END IF;$v0b$]
    ]),
    ('app_private.guard_invoice_debt_v1()', '649dd9f5b8d8d5898f227706b7ce7f0c', 'd01d788c3ef0c2ab06d3c447d3cc8276', ARRAY[
ARRAY[$v0a$       WHERE n->>'type'=o->>'type' AND n->>'id'=o->>'id'$v0a$,
$v0b$       WHERE n->>'type'=o->>'type'
         AND (n->>'id') IS NOT DISTINCT FROM (o->>'id')
         AND (n->>'contract_id') IS NOT DISTINCT FROM (o->>'contract_id')$v0b$]
    ])
  ) AS t(signature, before_hash, after_hash, edits) LOOP
    fn := pg_catalog.to_regprocedure(r.signature);
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid=fn;
    CONTINUE WHEN body_hash = r.after_hash;
    IF body_hash IS DISTINCT FROM r.before_hash THEN
      RAISE EXCEPTION 'Thiếu hàm hoặc thân hàm đã đổi: %', r.signature USING ERRCODE='55000';
    END IF;
    ddl := replace(pg_catalog.pg_get_functiondef(fn), chr(13), '');
    FOR i IN 1 .. array_length(r.edits, 1) LOOP
      IF (length(ddl) - length(replace(ddl,r.edits[i][1],''))) / length(r.edits[i][1]) <> 1 THEN
        RAISE EXCEPTION 'Đoạn neo % của % không xuất hiện đúng một lần', i, r.signature USING ERRCODE='55000';
      END IF;
      ddl := replace(ddl,r.edits[i][1],r.edits[i][2]);
    END LOOP;
    EXECUTE ddl;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid=fn;
    IF body_hash IS DISTINCT FROM r.after_hash THEN
      RAISE EXCEPTION 'Thân hàm sau khi vá không khớp: %', r.signature USING ERRCODE='55000';
    END IF;
  END LOOP;
END
$va_than_ham$;
