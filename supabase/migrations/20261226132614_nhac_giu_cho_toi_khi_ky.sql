DO $check$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = 'app_private.work_other_v1(uuid,date)'::regprocedure)
       NOT IN ('45a989d5124972ce7150ac9501e58a3f', '0ea94ccc085dcfb4a8ddfa0fafc155d2') THEN
    RAISE EXCEPTION 'Thân hàm work_other_v1 đã thay đổi' USING ERRCODE = '55000';
  END IF;
END
$check$;

CREATE OR REPLACE FUNCTION app_private.work_other_v1(o uuid, d date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE x record; ids uuid[]:='{}'; j uuid; cfg jsonb:=app_private.org_work_settings_effective_v1(o)->'flags';
BEGIN
 FOR x IN
  WITH debt AS (
   SELECT i.building_id,min(i.due_date) due FROM public.invoices i JOIN public.invoice_effective_outstanding_v1(ARRAY(
     SELECT id FROM public.invoices WHERE organization_id=o AND deleted_at IS NULL AND remaining_amount>0 AND due_date<=d
      AND status::text IN ('APPROVED','PARTIAL_PAID','OVERDUE') AND (cfg->>'collection')::boolean)) e ON e.invoice_id=i.id
    WHERE i.organization_id=o AND e.effective_outstanding>0 GROUP BY i.building_id
  ), live AS (
   SELECT c.*,r.building_id FROM public.contracts c JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=o
    WHERE c.organization_id=o AND c.status='ACTIVE' AND c.actual_end_date IS NULL AND c.deleted_at IS NULL AND r.deleted_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM public.contract_exit_cases e WHERE e.contract_id=c.id AND e.state<>'CANCELLED')
  )
  SELECT 'REPAIR_REPORT' kind,'issue:'||i.id k,i.id ref,i.building_id b,i.room_id r,'sua_chua' typ,'Xử lý báo hư' label,
    (app_private.org_work_settings_effective_v1(o)->>'repair_days')::int days_due
    FROM public.issues i WHERE i.organization_id=o AND (cfg->>'repair')::boolean AND i.closed_at IS NULL AND i.resolved_at IS NULL
      AND upper(i.status::text) NOT IN ('CANCELLED','CLOSED','RESOLVED','REJECTED')
  UNION ALL SELECT 'COLLECT','collect:'||building_id||':'||due,building_id,building_id,NULL,'thu_no','Thu tiền đến hạn',0 FROM debt
  UNION ALL SELECT 'DEPOSIT','deposit:'||id,id,building_id,room_id,'bo_sung_coc','Nhắc bổ sung cọc',0 FROM live
    WHERE (cfg->>'deposit')::boolean AND deposit_remaining>=10000 AND coalesce(deposit_debt_mode,'DEBT')='DEBT' AND coalesce(deposit_topup_due_date,start_date)<=d
  UNION ALL SELECT 'ARRIVAL','arrival:'||id,id,building_id,room_id,'nhan_phong','Bàn giao nhận phòng',0 FROM live
    WHERE (cfg->>'arrival')::boolean AND start_date BETWEEN d-2 AND d
  UNION ALL SELECT 'RESIDENCE','residence:'||c.id,c.id,c.building_id,c.room_id,'tam_tru','Kiểm tra đăng ký tạm trú',1 FROM live c
    WHERE (cfg->>'residence')::boolean AND c.start_date<=d AND EXISTS(SELECT 1 FROM public.contract_customers cc WHERE cc.contract_id=c.id AND cc.organization_id=o
      AND NOT EXISTS(SELECT 1 FROM public.residence_registrations rr WHERE rr.organization_id=o AND rr.contract_id=c.id AND rr.customer_id=cc.customer_id AND rr.deleted_at IS NULL))
  UNION ALL SELECT 'RESERVATION','hold:'||id,id,building_id,room_id,'giu_cho',
    CASE WHEN hold_until<d THEN 'Giữ chỗ đã quá hạn' ELSE 'Kiểm tra giữ chỗ sắp hết' END,0
    FROM public.room_reservations
    WHERE organization_id=o AND (cfg->>'reservation')::boolean AND status='HOLD'
      AND hold_until IS NOT NULL AND hold_until<=app_private.org_next_workday_v1(o,d+1)
  UNION ALL SELECT 'METER','meter:'||m.id||':'||to_char(d,'YYYY-MM'),m.id,m.building_id,m.room_id,'dien_nuoc','Ghi điện nước còn thiếu',0 FROM public.meters m
    WHERE (cfg->>'meter')::boolean AND m.organization_id=o AND m.deleted_at IS NULL AND m.status='ACTIVE' AND d>=(date_trunc('month',d)+interval '1 month - 3 days')::date
      AND NOT EXISTS(SELECT 1 FROM public.meter_readings v WHERE v.meter_id=m.id AND v.organization_id=o AND v.deleted_at IS NULL AND v.settlement_month=to_char(d,'YYYY-MM'))
  UNION ALL SELECT 'NETWORK','net:'||id,id,building_id,NULL,'mat_mang','Kiểm tra toà mất mạng',0 FROM public.network_incidents
    WHERE (cfg->>'network')::boolean AND organization_id=o AND incident_type='ROUTER_UNREACHABLE' AND resolved_at IS NULL AND status='OPEN'
 LOOP
  IF x.kind='COLLECT' THEN
    SELECT s.source_key INTO x.k FROM public.job_sources s JOIN public.jobs a ON a.id=s.job_id
     WHERE s.organization_id=o AND s.source_type='COLLECT' AND s.source_ref_id=x.b AND s.state='OPEN' AND a.status='IN_PROGRESS' LIMIT 1;
    IF NOT FOUND THEN x.k:='collect:'||x.b||':'||d; END IF;
  ELSIF x.kind='RESERVATION' THEN
    -- Việc cũ có thể còn mã không ngày. Khi mở lại việc, nguồn có thể vẫn ghi DONE.
    SELECT s.source_key INTO x.k FROM public.job_sources s JOIN public.jobs a ON a.id=s.job_id AND a.organization_id=o
     WHERE s.organization_id=o AND s.source_type='RESERVATION' AND s.source_ref_id=x.ref
       AND a.status='IN_PROGRESS' ORDER BY a.created_at,a.id LIMIT 1;
    IF FOUND THEN
      UPDATE public.job_sources s SET state='OPEN',close_reason=NULL
       WHERE s.organization_id=o AND s.source_type='RESERVATION' AND s.source_key=x.k AND s.state<>'OPEN';
    ELSE
      IF EXISTS (SELECT 1 FROM public.job_sources s JOIN public.jobs a ON a.id=s.job_id AND a.organization_id=o
        WHERE s.organization_id=o AND s.source_type='RESERVATION' AND s.source_ref_id=x.ref
          AND a.status='COMPLETED' AND (a.system_close_reason IS NULL OR a.system_close_reason = 'OWNER_CLOSED')
          AND (a.completion_time AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=d) THEN
        CONTINUE;
      END IF;
      x.k:='hold:'||x.ref||':'||d;
      -- Gia hạn rồi rút hạn ngay trong ngày: mã đầu ngày có thể đã bị máy đóng.
      SELECT x.k||CASE WHEN count(*)=0 THEN '' ELSE ':'||count(*) END INTO x.k
        FROM public.job_sources s WHERE s.organization_id=o AND s.source_type='RESERVATION'
          AND s.source_ref_id=x.ref AND (s.source_key=x.k OR s.source_key LIKE x.k||':%');
    END IF;
  END IF;
  SELECT s.job_id INTO j FROM public.job_sources s WHERE s.organization_id=o AND s.source_type=x.kind AND s.source_key=x.k;
  IF NOT FOUND THEN j:=app_private.work_spawn_v1(o,x.kind,x.k,x.ref,x.b,x.r,x.typ,x.label,d,x.days_due); END IF;
  IF j IS NOT NULL THEN ids:=array_append(ids,j); END IF;
 END LOOP;
 FOR x IN SELECT s.id FROM public.job_sources s WHERE s.organization_id=o AND s.state='OPEN' AND NOT (s.job_id=ANY(ids))
    AND NOT (s.source_type='ARRIVAL' AND EXISTS(
      SELECT 1 FROM public.contracts c JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=o
      WHERE c.id=s.source_ref_id AND c.organization_id=o AND c.status='ACTIVE'
        AND c.actual_end_date IS NULL AND c.deleted_at IS NULL AND r.deleted_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM public.contract_exit_cases e WHERE e.contract_id=c.id AND e.state<>'CANCELLED')))
    AND NOT (s.source_type='METER' AND EXISTS(
      SELECT 1 FROM public.meters m WHERE m.id=s.source_ref_id AND m.organization_id=o
        AND m.deleted_at IS NULL AND m.status='ACTIVE' AND NOT EXISTS(
          SELECT 1 FROM public.meter_readings v WHERE v.meter_id=m.id AND v.organization_id=o
            AND v.deleted_at IS NULL AND s.source_key='meter:'||m.id||':'||v.settlement_month)))
    AND (cfg->>(CASE s.source_type WHEN 'REPAIR_REPORT' THEN 'repair' WHEN 'COLLECT' THEN 'collection' WHEN 'DEPOSIT' THEN 'deposit'
      WHEN 'ARRIVAL' THEN 'arrival' WHEN 'RESIDENCE' THEN 'residence' WHEN 'RESERVATION' THEN 'reservation' WHEN 'METER' THEN 'meter' WHEN 'NETWORK' THEN 'network' END))::boolean
 LOOP
    PERFORM app_private.turnover_close_source_v1(x.id,'SOURCE_GONE','SYSTEM_CLOSED','Nguồn đã xử lý');
 END LOOP;
END $function$;
