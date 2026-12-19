-- Chủ yêu cầu rút đúng 183 phiếu phát sinh trước khi tắt ba nguồn ngày 19/12.
-- Dùng đường đóng hệ thống. Không xoá phiếu, không ghi nhân viên đã làm, không đổi cài đặt.
BEGIN;
DO $withdraw$
DECLARE
  company constant uuid := 'aaaa0000-0000-4000-8000-000000000001';
  batch_at constant timestamptz := '2026-12-19 08:00:00.526513+07';
  signature constant text := 'c66fb279edba5156b2ea17cd0be1bf8a';
  reason constant text := 'OWNER_CLOSED: Chủ rút đợt 08h ngày 19/12/2026 khi tắt thu tiền, báo sale và tạm trú';
  ids uuid[];
  actual text;
  r record;
BEGIN
  -- Không có lô trên môi trường dựng mới. Khoá cả nguồn và phiếu theo thứ tự cố định.
  SELECT array_agg(x.id ORDER BY x.id),
         md5(string_agg(x.id::text || ':' || x.source_type || ':' || x.job_id::text, ',' ORDER BY x.id))
    INTO ids, actual
    FROM (
      SELECT s.id, s.source_type, s.job_id
      FROM public.job_sources s JOIN public.jobs j ON j.id=s.job_id AND j.organization_id=s.organization_id
      WHERE s.organization_id=company AND s.source_type IN ('COLLECT','SALE_INFO','RESIDENCE')
        AND j.created_at=batch_at
      ORDER BY s.id FOR UPDATE OF s,j
    ) x;
  IF ids IS NULL THEN RETURN; END IF;
  IF cardinality(ids)<>183 OR actual IS DISTINCT FROM signature THEN
    RAISE EXCEPTION 'Danh sách phiếu khác đợt đã đối chiếu';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.job_sources s WHERE s.id=ANY(ids) AND s.state<>'SYSTEM_CLOSED') THEN RETURN; END IF;
  PERFORM 1 FROM public.org_work_settings WHERE organization_id=company FOR UPDATE;
  IF NOT FOUND OR app_private.org_work_flag_v1(company,'collection')
    OR app_private.org_work_flag_v1(company,'sale_info') OR app_private.org_work_flag_v1(company,'residence') THEN
    RAISE EXCEPTION 'Cần đủ ba nguồn đã tắt';
  END IF;
  FOR r IN SELECT s.id, s.state, s.meta, j.source_kind, j.status, j.postpone_count, j.updated_at,
                  j.completion_time, j.system_close_reason
           FROM public.job_sources s JOIN public.jobs j ON s.job_id=j.id AND j.organization_id=s.organization_id
           WHERE s.organization_id=company AND s.id=ANY(ids) ORDER BY s.id LOOP
    IF r.state<>'OPEN' OR r.meta?'attached_staff_job' OR r.source_kind IS DISTINCT FROM 'SYSTEM'
      OR r.status IS DISTINCT FROM 'IN_PROGRESS' OR r.updated_at IS DISTINCT FROM batch_at OR r.postpone_count<>0
      OR r.completion_time IS NOT NULL OR r.system_close_reason IS NOT NULL THEN
      RAISE EXCEPTION 'Đã có thao tác trên phiếu, dừng toàn bộ đợt';
    END IF;
    IF app_private.turnover_close_source_v1(r.id,'OWNER_CLOSED','SYSTEM_CLOSED',reason) IS DISTINCT FROM 'job_closed' THEN
      RAISE EXCEPTION 'Chưa rút được phiếu';
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.job_sources s JOIN public.jobs j ON s.job_id=j.id AND j.organization_id=s.organization_id
       WHERE s.organization_id=company AND s.id=ANY(ids) AND s.state='SYSTEM_CLOSED' AND s.close_reason=reason
         AND j.system_close_reason='OWNER_CLOSED' AND j.exclude_from_salary AND j.status='COMPLETED')<>183 THEN
    RAISE EXCEPTION 'Số phiếu rút không khớp';
  END IF;
END $withdraw$;
COMMIT;
