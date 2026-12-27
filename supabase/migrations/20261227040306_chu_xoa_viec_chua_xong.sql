-- 20261227040306_chu_xoa_viec_chua_xong
-- Chủ công ty xoá được mọi việc chưa xong, kể cả việc máy giao, việc chủ giao và việc đã quá hạn. Việc đã xong thì khoá
-- với mọi người (chủ chốt 27/12/2026).
--
-- Trước đây luật chặn xoá không hỏi ai đang bấm nên chặn cả chủ. Ngược lại, việc tự tạo không đặt hạn thì đã xong vẫn xoá được.
--
--   jobs_delete_guard_v1  chủ xoá thì ghi vào sổ nguồn ai xoá, ngày nào. Nhân viên giữ luật cũ, chỉ đổi câu báo.
--   work_spawn_v1         việc của nguồn vừa bị chủ xoá thì trong ngày không giao lại, giống lúc chủ đóng việc đang giữ.
DO $check$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = 'app_private.jobs_delete_guard_v1()'::regprocedure)
       NOT IN ('b1d37d343e707af8776abf227457811a', '9e67234f87c123f5e84931718f5b3dee') THEN
    RAISE EXCEPTION 'Thân hàm jobs_delete_guard_v1 đã thay đổi' USING ERRCODE = '55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc
       WHERE oid = 'app_private.work_spawn_v1(uuid,text,text,uuid,uuid,uuid,text,text,date,integer,jsonb)'::regprocedure)
       NOT IN ('a46cb8f784303381b541b5f0021d4418', '9d6b8f41ca1d7a65dc94e94099c9e721') THEN
    RAISE EXCEPTION 'Thân hàm work_spawn_v1 đã thay đổi' USING ERRCODE = '55000';
  END IF;
END
$check$;

CREATE OR REPLACE FUNCTION app_private.jobs_delete_guard_v1()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_today date;
BEGIN
  IF OLD.organization_id IS NULL OR NOT app_private.org_work_flag_v1(OLD.organization_id, 'postpone') THEN
    RETURN OLD;
  END IF;
  -- Bảng lương và lịch sử làm việc đọc thẳng việc đã xong, nên cả chủ cũng không xoá.
  IF OLD.status = 'COMPLETED' THEN
    RAISE EXCEPTION 'Việc đã xong không xoá được, vì bảng lương và lịch sử làm việc còn dùng tới.'
      USING ERRCODE = 'P0001', HINT = 'job_rule:delete_completed';
  END IF;
  v_today := public.org_today_v1(OLD.organization_id);
  IF COALESCE(app_private.ie_actor_is_company_owner_v1(OLD.organization_id, auth.uid()), false) THEN
    -- Giữ dấu ở sổ nguồn để máy không giao lại. Dùng SYSTEM_CLOSED: nguồn dọn phòng ghi CANCELLED thì máy mở lại.
    UPDATE public.job_sources
       SET state = 'SYSTEM_CLOSED', close_reason = 'OWNER_DELETED',
           meta = meta || jsonb_build_object('owner_deleted_on', to_char(v_today, 'YYYY-MM-DD'),
                                             'owner_deleted_by', auth.uid(), 'job_code', OLD.code)
     WHERE job_id = OLD.id;
    RETURN OLD;
  END IF;
  IF OLD.source_kind IN ('SYSTEM', 'OWNER') THEN
    RAISE EXCEPTION 'Việc máy giao hoặc chủ giao chỉ chủ mới xoá được. Làm xong thì bấm Xong; không làm được thì Dời hoặc báo chủ.'
      USING ERRCODE = 'P0001', HINT = 'job_rule:delete_assigned';
  END IF;
  IF OLD.deadline IS NOT NULL
     AND (OLD.deadline AT TIME ZONE app_private.org_timezone_v1(OLD.organization_id))::date <= v_today THEN
    RAISE EXCEPTION 'Việc đã tới hạn chỉ chủ mới xoá được. Làm xong thì bấm Xong, chưa làm được thì Dời.'
      USING ERRCODE = 'P0001', HINT = 'job_rule:delete_due';
  END IF;
  RETURN OLD;
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.work_spawn_v1(o uuid,kind text,k text,ref uuid,b uuid,r uuid,
 typ text,label text,d date,days_due int,details jsonb DEFAULT '{}')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 u uuid:=app_private.building_manager_v1(b); cfg jsonb:=app_private.org_work_settings_effective_v1(o);
 jt uuid; j uuid; sid uuid; due timestamptz; target date; held text; occupied int; cap int;
BEGIN
 IF NOT app_private.org_is_workday_v1(o,d) OR NOT EXISTS(
   SELECT 1 FROM public.buildings h WHERE h.organization_id=o AND h.id=b AND h.deleted_at IS NULL
    AND NOT coalesce(h.is_virtual,false) AND NOT app_private.building_excluded_v1(b)) THEN RETURN NULL; END IF;
 IF r IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.rooms z WHERE z.organization_id=o AND z.building_id=b AND z.id=r AND z.deleted_at IS NULL) THEN RETURN NULL; END IF;
 SELECT job_id INTO j FROM public.job_sources WHERE organization_id=o AND source_type=kind AND source_key=k;
 IF FOUND THEN RETURN j; END IF;
 -- Chủ vừa xoá việc của nguồn này thì hôm nay không giao lại. Nhắc giữ chỗ và thu tiền đổi mã theo ngày nên mã cũ không chặn được.
 IF EXISTS (SELECT 1 FROM public.job_sources s WHERE s.organization_id=o AND s.source_type=kind AND s.source_ref_id=ref
   AND s.close_reason='OWNER_DELETED' AND s.meta->>'owner_deleted_on'=to_char(d,'YYYY-MM-DD')) THEN RETURN NULL; END IF;
 IF typ='decor' THEN
   IF cfg->>'decor_mode' IS NULL THEN RETURN NULL; END IF;
   IF cfg->>'decor_mode'='SINGLE' THEN u:=(cfg->>'decor_user_id')::uuid; END IF;
 END IF;
 IF u IS NOT NULL AND NOT coalesce(app_private.org_active_member_v1(o,u) AND app_private.duty_can_view_v1(u,b),false) THEN u:=NULL; END IF;
 IF u IS NULL THEN held:='UNASSIGNED';
 ELSIF app_private.staff_on_leave_v1(u,d) THEN held:='LEAVE'; END IF;
 jt:=app_private.job_system_type_id_v1(o,typ);
 IF jt IS NULL THEN
   IF typ IN ('sua_chua','decor','hoi_gia_han','chot_hd_qua_han','bao_sale') THEN
     RAISE EXCEPTION 'Thiếu loại việc hệ thống %',typ;
   END IF;
   INSERT INTO public.job_types(organization_id,user_id,name,system_key,standard_minutes,on_site,is_active,counts_for_salary,bonus_amount)
   VALUES(o,app_private.job_system_actor_v1(o),label,typ,CASE WHEN typ='nhan_phong' THEN 45 ELSE 15 END,typ IN ('thu_no','dien_nuoc','nhan_phong'),false,false,0) RETURNING id INTO jt;
 END IF;
 IF r IS NOT NULL THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('turnover:room:'||r::text,0));
   SELECT x.id INTO j FROM public.jobs x WHERE x.organization_id=o AND x.room_id=r AND x.job_type_id=jt
    AND x.source_kind<>'SYSTEM' AND x.status='IN_PROGRESS' AND x.system_close_reason IS NULL
    AND NOT EXISTS(SELECT 1 FROM public.job_sources z WHERE z.job_id=x.id) ORDER BY x.created_at LIMIT 1 FOR UPDATE;
 END IF;
 sid:=app_private.job_source_claim_v1(o,kind,k,ref,d,details||jsonb_build_object('room_id',r,'building_id',b));
 IF sid IS NULL THEN RETURN NULL; END IF;
 IF j IS NOT NULL THEN
  UPDATE public.job_sources SET job_id=j,state='OPEN',meta=meta||'{"attached_staff_job":true}' WHERE id=sid;
  RETURN j;
 END IF;
 due:=app_private.turnover_due_v1(o,d,days_due);
 target:=(due AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
 IF typ='decor' AND u IS NOT NULL THEN
   cap:=least(3,greatest(2,(cfg->>'decor_capacity_per_person_day')::int));
   PERFORM pg_advisory_xact_lock(hashtextextended('decor:'||u,0));
   FOR i IN 1..366 LOOP
     SELECT count(*) INTO occupied FROM public.jobs x WHERE x.organization_id=o AND x.assignee_id=u AND x.job_type_id=jt
      AND (x.deadline AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=target AND x.system_close_reason IS NULL;
     EXIT WHEN occupied<cap AND NOT app_private.staff_on_leave_v1(u,target);
     IF i=366 THEN RAISE EXCEPTION 'Chưa xếp được lịch decor'; END IF;
     target:=app_private.org_next_workday_v1(o,target+1);
   END LOOP;
 END IF;
 IF target IS NULL THEN RAISE EXCEPTION 'Chưa có ngày làm việc'; END IF;
 due:=(target+time '17:00') AT TIME ZONE 'Asia/Ho_Chi_Minh';
 SELECT label||coalesce(' · '||z.name,'')||' · '||h.name INTO label FROM public.buildings h LEFT JOIN public.rooms z ON z.id=r WHERE h.id=b;
 RETURN app_private.job_create_system_v1(sid,jt,label,b,r,u,due,'NORMAL',NULL,held,NULL);
END $fn$;
