-- Hôm nay. Công tắc theo công ty. Không chạy sinh việc, khoá tuần/tháng hay chụp lương khi cài.
BEGIN;
ALTER TABLE public.job_sources DROP CONSTRAINT IF EXISTS job_sources_source_type_check;
ALTER TABLE public.job_sources ADD CONSTRAINT job_sources_source_type_check CHECK(source_type IN (
  'INSPECTION_DUE','RENEWAL_ASK','OVERDUE_CLOSE','CLEAN_ROOM','ASK_CLEAN_PASS','DECOR','DECOR_BACKLOG',
  'REPAIR_REPORT','SALE_INFO','AI_REDO','COLLECT','DEPOSIT','ARRIVAL','RESIDENCE','RESERVATION','METER','NETWORK','CREW_REPAIR'));

CREATE OR REPLACE FUNCTION app_private.org_work_settings_defaults_v1()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT jsonb_build_object(
    'flags', jsonb_build_object(
      'autogen', false,
      'inspection_jobs', false,
      'morning_digest', false,
      'leave_auto_return', false,
      'postpone', false,
      'renewal_ask', false,
      'overdue_close', false,
      'turnover', false,
      'decor', false,
      'decor_backlog', false,
      'sale_info', false,
      'cleaning_portal', false,
      'ai_review', false,
      'collection',false,'repair',false,'arrival',false,'deposit',false,'reservation',false,'network',false,'meter',false,'residence',false),
    'renewal_ask_day', 10,
    'renewal_ask_overrides', jsonb_build_object('2027-02', '2027-02-15'),
    'postpone_max', 3,
    'postpone_window_days', 5,
    'overdue_close_days', 3,
    'cleaning_days', 1,
    'decor_days', 2,
    'repair_days', 2,
    'decor_mode', NULL,
    'decor_user_id', NULL,
    'decor_capacity_per_person_day', 2,
    'sale_info_same_day', true);
$function$;

CREATE TABLE IF NOT EXISTS app_private.work_sale_marks (
 org uuid NOT NULL, room uuid PRIMARY KEY, cycle uuid NOT NULL DEFAULT gen_random_uuid(), entered date NOT NULL
);
CREATE TABLE IF NOT EXISTS app_private.work_decor_seed (
 org uuid PRIMARY KEY, first_day date NOT NULL
);
CREATE TABLE IF NOT EXISTS app_private.work_room_state (
 org uuid NOT NULL, room uuid PRIMARY KEY, stage text NOT NULL CHECK(stage IN ('CLEAN','DECOR','READY','OCCUPIED')),
 job uuid, changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION app_private.work_ask_day_v1(o uuid,d date)
RETURNS date LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT app_private.org_next_workday_v1(o,coalesce((s->'renewal_ask_overrides'->>to_char(d,'YYYY-MM'))::date,
    date_trunc('month',d)::date+(s->>'renewal_ask_day')::int-1))
 FROM (SELECT app_private.org_work_settings_effective_v1(o) s) x
$fn$;

-- Một nguồn chỉ được mở một lần. Nếu đã có việc tay cùng phòng và loại, giữ người nhận cũ.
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

CREATE OR REPLACE FUNCTION app_private.work_end_renewal_v1(o uuid,cid uuid,until_day date,why text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE x record;
BEGIN
 FOR x IN SELECT s.id FROM public.job_sources s JOIN public.jobs j ON j.id=s.job_id
  WHERE s.source_type IN ('RENEWAL_ASK','OVERDUE_CLOSE') AND s.organization_id=o AND s.source_ref_id=cid
    AND j.status='IN_PROGRESS' AND s.state='OPEN' AND (until_day IS NULL OR s.meta->>'end_date' IS DISTINCT FROM until_day::text)
 LOOP
   PERFORM app_private.turnover_close_source_v1(x.id,why,'SYSTEM_CLOSED',why);
 END LOOP;
END $fn$;

CREATE OR REPLACE FUNCTION app_private.work_contract_changed_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF TG_TABLE_NAME='contracts' THEN
   IF NEW.parent_contract_id IS NOT NULL AND NEW.status='ACTIVE' AND NEW.deleted_at IS NULL THEN
    PERFORM app_private.work_end_renewal_v1(NEW.organization_id,NEW.parent_contract_id,NULL,'RENEWED');
   END IF;
   IF TG_OP='UPDATE' THEN
     IF NEW.expected_move_out_date IS NOT NULL THEN
      PERFORM app_private.work_end_renewal_v1(NEW.organization_id,NEW.id,NULL,'MOVE_OUT_NOTICE');
     ELSIF NEW.status<>'ACTIVE' OR NEW.deleted_at IS NOT NULL OR NEW.actual_end_date IS NOT NULL THEN
      PERFORM app_private.work_end_renewal_v1(NEW.organization_id,NEW.id,NULL,'EXIT_CASE');
     ELSIF OLD.end_date IS DISTINCT FROM NEW.end_date THEN
      PERFORM app_private.work_end_renewal_v1(NEW.organization_id,NEW.id,NEW.end_date,'RENEWED');
     END IF;
   END IF;
 ELSIF TG_TABLE_NAME='contract_extensions' THEN
   IF NEW.status='COMPLETED' THEN PERFORM app_private.work_end_renewal_v1(NEW.organization_id,NEW.contract_id,NEW.new_end_date,'RENEWED'); END IF;
 ELSE
   PERFORM app_private.work_end_renewal_v1(NEW.organization_id,NEW.contract_id,NULL,'EXIT_CASE');
 END IF;
 RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS work_contract_changed ON public.contracts;
CREATE TRIGGER work_contract_changed AFTER INSERT OR UPDATE OF status,end_date,expected_move_out_date,deleted_at,actual_end_date,parent_contract_id ON public.contracts
 FOR EACH ROW EXECUTE FUNCTION app_private.work_contract_changed_v1();
DROP TRIGGER IF EXISTS work_contract_changed ON public.contract_extensions;
CREATE TRIGGER work_contract_changed AFTER INSERT OR UPDATE OF status ON public.contract_extensions
 FOR EACH ROW EXECUTE FUNCTION app_private.work_contract_changed_v1();
DROP TRIGGER IF EXISTS work_contract_changed ON public.contract_exit_cases;
CREATE TRIGGER work_contract_changed AFTER INSERT ON public.contract_exit_cases
 FOR EACH ROW EXECUTE FUNCTION app_private.work_contract_changed_v1();

CREATE OR REPLACE FUNCTION app_private.work_renewals_v1(o uuid,d date)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s record; x record; n int:=0; cfg jsonb:=app_private.org_work_settings_effective_v1(o); ask date:=app_private.work_ask_day_v1(o,d); kind text;
BEGIN
 FOR s IN SELECT z.*, c.expected_move_out_date,c.end_date, c.status, c.deleted_at,c.actual_end_date FROM public.job_sources z
    LEFT JOIN public.contracts c ON c.id=z.source_ref_id AND c.organization_id=z.organization_id
    WHERE z.organization_id=o AND z.state='OPEN' AND z.source_type IN ('RENEWAL_ASK','OVERDUE_CLOSE')
 LOOP
  IF s.expected_move_out_date IS NOT NULL THEN PERFORM app_private.work_end_renewal_v1(o,s.source_ref_id,NULL,'MOVE_OUT_NOTICE');
  ELSIF s.status IS DISTINCT FROM 'ACTIVE' OR s.actual_end_date IS NOT NULL OR s.deleted_at IS NOT NULL
     OR EXISTS(SELECT 1 FROM public.contract_exit_cases e WHERE e.contract_id=s.source_ref_id AND e.organization_id=o AND e.state<>'CANCELLED')
    THEN PERFORM app_private.work_end_renewal_v1(o,s.source_ref_id,NULL,'EXIT_CASE');
  ELSIF s.end_date::text IS DISTINCT FROM s.meta->>'end_date' OR EXISTS(
   SELECT 1 FROM public.contracts c WHERE c.parent_contract_id=s.source_ref_id AND c.organization_id=o AND c.status='ACTIVE' AND c.deleted_at IS NULL)
    THEN PERFORM app_private.work_end_renewal_v1(o,s.source_ref_id,NULL,'RENEWED'); END IF;
 END LOOP;
 IF NOT app_private.org_is_workday_v1(o,d) THEN RETURN 0; END IF;
 FOR x IN SELECT c.id,c.room_id,c.end_date,r.building_id FROM public.contracts c JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=o
  WHERE c.organization_id=o AND c.status='ACTIVE' AND c.deleted_at IS NULL AND c.actual_end_date IS NULL AND c.expected_move_out_date IS NULL
    AND c.end_date<date_trunc('month',d)+interval '1 month' AND (c.end_date<d OR d>=ask)
    AND NOT EXISTS(SELECT 1 FROM public.contracts v WHERE v.organization_id=o AND v.parent_contract_id=c.id AND v.status='ACTIVE' AND v.deleted_at IS NULL)
    AND NOT EXISTS(SELECT 1 FROM public.contract_extensions z WHERE z.organization_id=o AND z.contract_id=c.id AND z.old_end_date=c.end_date AND z.status='COMPLETED')
    AND NOT EXISTS(SELECT 1 FROM public.contract_exit_cases e WHERE e.organization_id=o AND e.contract_id=c.id AND e.state<>'CANCELLED')
    AND NOT EXISTS(SELECT 1 FROM public.job_sources z JOIN public.jobs j ON j.id=z.job_id WHERE z.organization_id=o AND z.source_ref_id=c.id
      AND z.source_type IN ('RENEWAL_ASK','OVERDUE_CLOSE') AND z.state='OPEN' AND j.status='IN_PROGRESS')
   ORDER BY c.id FOR SHARE OF c
 LOOP
   kind:=CASE WHEN x.end_date<d THEN 'OVERDUE_CLOSE' ELSE 'RENEWAL_ASK' END;
   IF NOT app_private.org_work_flag_v1(o,lower(kind)) THEN CONTINUE; END IF;
   IF app_private.work_spawn_v1(o,kind,'contract:'||x.id||':'||x.end_date,x.id,x.building_id,x.room_id,
      CASE WHEN x.end_date<d THEN 'chot_hd_qua_han' ELSE 'hoi_gia_han' END,
      CASE WHEN x.end_date<d THEN 'Chốt hợp đồng quá hạn' ELSE 'Hỏi gia hạn' END,d,
      CASE WHEN x.end_date<d THEN (cfg->>'overdue_close_days')::int ELSE 0 END,jsonb_build_object('end_date',x.end_date)) IS NOT NULL THEN n:=n+1; END IF;
 END LOOP;
 RETURN n;
END $fn$;

-- Hoàn tất qua hành động hợp đồng hoặc quyết định có cần dọn. Không nhận nút Xong chung.
CREATE OR REPLACE FUNCTION app_private.work_action_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF OLD.status='IN_PROGRESS' AND NEW.status='COMPLETED' AND NEW.system_close_reason IS NULL
  AND OLD.source_kind='SYSTEM' AND EXISTS(SELECT 1 FROM public.job_sources s
   WHERE s.organization_id=OLD.organization_id AND s.job_id=OLD.id AND s.state='OPEN'
    AND s.source_type IN ('RENEWAL_ASK','OVERDUE_CLOSE','ASK_CLEAN_PASS')) THEN
   RAISE EXCEPTION 'Mở Sổ ngày để xử lý đúng nghiệp vụ' USING ERRCODE='PT409';
 END IF;
 RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS work_action_guard ON public.jobs;
CREATE TRIGGER work_action_guard BEFORE UPDATE OF status ON public.jobs
 FOR EACH ROW EXECUTE FUNCTION app_private.work_action_guard_v1();


-- Vòng đời chuẩn bị tách khỏi tiền cọc, giữ phòng và hồ sơ thanh lý.
CREATE OR REPLACE FUNCTION app_private.work_rooms_v1(o uuid,d date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 cfg jsonb:=app_private.org_work_settings_effective_v1(o);
 sale boolean:=app_private.org_work_flag_v1(o,'sale_info');
 decor boolean:=app_private.org_work_flag_v1(o,'decor'); backlog boolean:=false;
 x record; z record; prep record; cycle_id uuid; jid uuid; ready boolean; offered boolean;
BEGIN
 IF decor AND app_private.org_work_flag_v1(o,'decor_backlog') AND cfg->>'decor_mode' IS NOT NULL
    AND app_private.org_is_workday_v1(o,d) THEN
   INSERT INTO app_private.work_decor_seed(org,first_day) VALUES(o,d) ON CONFLICT DO NOTHING;
   backlog:=FOUND;
 END IF;
 FOR x IN SELECT r.id,r.building_id,r.status,
  EXISTS(SELECT 1 FROM public.contracts c WHERE c.organization_id=o AND c.room_id=r.id AND c.deleted_at IS NULL AND c.status='ACTIVE'
    AND c.actual_end_date IS NULL AND NOT EXISTS(SELECT 1 FROM public.contract_exit_cases e WHERE e.contract_id=c.id AND e.state<>'CANCELLED')) AS occupied,
  EXISTS(SELECT 1 FROM public.room_pass_listings l WHERE l.organization_id=o AND l.room_id=r.id AND l.active) AS passing
  FROM public.rooms r JOIN public.buildings h ON h.id=r.building_id AND h.organization_id=o
  WHERE r.organization_id=o AND r.deleted_at IS NULL AND h.deleted_at IS NULL AND NOT coalesce(h.is_virtual,false)
   AND NOT app_private.building_excluded_v1(h.id) ORDER BY r.id
 LOOP
   IF sale THEN
     SELECT f.status_public IN ('free','soon','locked','pass') OR x.passing
       OR app_private.room_sale_lock_open_id_v1(o,x.id) IS NOT NULL OR app_private.room_exit_hold_open_v1(o,x.id) IS NOT NULL
       INTO offered FROM app_private.room_sale_workflow_fact_v1(x.id,o,x.status::text,x.passing,30) f;
     IF offered THEN
       INSERT INTO app_private.work_sale_marks(org,room,entered) VALUES(o,x.id,d) ON CONFLICT DO NOTHING;
       SELECT m.cycle INTO cycle_id FROM app_private.work_sale_marks m WHERE m.room=x.id AND m.org=o;
       PERFORM app_private.work_spawn_v1(o,'SALE_INFO','room:'||x.id||':'||cycle_id,x.id,x.building_id,x.id,
         'bao_sale','Cập nhật thông tin phòng báo sale',d,0);
     ELSE
       DELETE FROM app_private.work_sale_marks WHERE org=o AND room=x.id;
       FOR z IN SELECT id FROM public.job_sources WHERE organization_id=o AND source_type='SALE_INFO' AND source_ref_id=x.id AND state='OPEN'
       LOOP PERFORM app_private.turnover_close_source_v1(z.id,'SOURCE_GONE','SYSTEM_CLOSED','Không còn chào phòng'); END LOOP;
     END IF;
   END IF;
   IF x.occupied THEN
     -- Hợp đồng còn hiệu lực của ca báo trả không phải là khách mới.
     FOR z IN SELECT s.id FROM public.job_sources s JOIN public.jobs j ON j.id=s.job_id
       WHERE s.organization_id=o AND s.source_type IN ('CLEAN_ROOM','DECOR','DECOR_BACKLOG') AND s.state='OPEN' AND j.status='IN_PROGRESS'
        AND j.room_id=x.id AND EXISTS(SELECT 1 FROM public.contracts c WHERE c.organization_id=o AND c.room_id=x.id AND c.status='ACTIVE'
          AND c.start_date<=d AND c.actual_end_date IS NULL AND c.deleted_at IS NULL AND c.id::text IS DISTINCT FROM s.meta->>'contract_id'
          AND NOT EXISTS(SELECT 1 FROM public.contract_exit_cases e WHERE e.contract_id=c.id AND e.state<>'CANCELLED'))
     LOOP PERFORM app_private.turnover_close_source_v1(z.id,'NEW_TENANT','SYSTEM_CLOSED','Khách mới nhận phòng'); END LOOP;
     UPDATE app_private.work_room_state SET stage='OCCUPIED',changed_at=now() WHERE room=x.id AND org=o AND stage<>'OCCUPIED';
     CONTINUE;
   END IF;
   SELECT s.id,s.source_type,j.id jid,j.status,j.completion_time,j.deadline INTO prep
    FROM public.job_sources s JOIN public.jobs j ON j.id=s.job_id AND j.organization_id=o
    WHERE j.room_id=x.id AND s.organization_id=o AND s.source_type IN ('CLEAN_ROOM','DECOR','DECOR_BACKLOG') AND s.state IN ('OPEN','DONE')
     AND j.system_close_reason IS NULL AND NOT EXISTS(SELECT 1 FROM app_private.work_room_state w WHERE w.org=o AND w.room=x.id AND w.stage='OCCUPIED' AND w.changed_at>s.created_at)
    ORDER BY s.created_at DESC, s.source_type='DECOR' DESC, s.id DESC LIMIT 1;
   ready:=prep.jid IS NOT NULL AND prep.status='COMPLETED';
   jid:=NULL;
   IF decor AND ((ready AND prep.source_type='CLEAN_ROOM') OR (backlog AND prep.jid IS NULL AND x.status NOT IN ('MAINTENANCE','RESERVED'))) THEN
     jid:=app_private.work_spawn_v1(o,CASE WHEN ready THEN 'DECOR' ELSE 'DECOR_BACKLOG' END,
       CASE WHEN ready THEN 'clean:'||prep.id ELSE 'room:'||x.id||':'||to_char(d,'YYYY-MM') END,
       coalesce(prep.id,x.id),x.building_id,x.id,'decor','Decor phòng',d,(cfg->>'decor_days')::int);
   END IF;
   IF coalesce(jid,prep.jid) IS NOT NULL THEN
     INSERT INTO app_private.work_room_state AS w(org,room,stage,job) VALUES(o,x.id,
       CASE WHEN jid IS NOT NULL THEN 'DECOR' WHEN ready THEN 'READY' WHEN prep.source_type='CLEAN_ROOM' THEN 'CLEAN' ELSE 'DECOR' END,coalesce(jid,prep.jid))
      ON CONFLICT(room) DO UPDATE SET stage=excluded.stage,job=excluded.job,changed_at=now()
      WHERE (w.stage,w.job) IS DISTINCT FROM (excluded.stage,excluded.job);
   END IF;
 END LOOP;
END $fn$;

-- Các nguồn ngoài hợp đồng. Mỗi nguồn có khoá và dấu hiệu tự kết thúc riêng.
CREATE OR REPLACE FUNCTION app_private.work_other_v1(o uuid,d date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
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
  UNION ALL SELECT 'RESERVATION','hold:'||id,id,building_id,room_id,'giu_cho','Kiểm tra giữ chỗ sắp hết',0 FROM public.room_reservations
    WHERE organization_id=o AND (cfg->>'reservation')::boolean AND status='HOLD' AND hold_until<=now()+interval '1 day' AND hold_until>now()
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
  END IF;
  SELECT s.job_id INTO j FROM public.job_sources s WHERE s.organization_id=o AND s.source_type=x.kind AND s.source_key=x.k;
  IF NOT FOUND THEN j:=app_private.work_spawn_v1(o,x.kind,x.k,x.ref,x.b,x.r,x.typ,x.label,d,x.days_due); END IF;
  IF j IS NOT NULL THEN ids:=array_append(ids,j); END IF;
 END LOOP;
 FOR x IN SELECT s.id FROM public.job_sources s WHERE s.organization_id=o AND s.state='OPEN' AND NOT (s.job_id=ANY(ids))
    AND (cfg->>(CASE s.source_type WHEN 'REPAIR_REPORT' THEN 'repair' WHEN 'COLLECT' THEN 'collection' WHEN 'DEPOSIT' THEN 'deposit'
      WHEN 'ARRIVAL' THEN 'arrival' WHEN 'RESIDENCE' THEN 'residence' WHEN 'RESERVATION' THEN 'reservation' WHEN 'METER' THEN 'meter' WHEN 'NETWORK' THEN 'network' END))::boolean
 LOOP
    PERFORM app_private.turnover_close_source_v1(x.id,'SOURCE_GONE','SYSTEM_CLOSED','Nguồn đã xử lý');
 END LOOP;
END $fn$;


-- Link do chủ phát hành, lưu băm. Tải ảnh qua quyền INSERT chỉ cho một đường dẫn ngẫu nhiên còn hạn.
CREATE TABLE IF NOT EXISTS app_private.work_crew_link (
 crew uuid PRIMARY KEY REFERENCES public.cleaning_crews(id),org uuid NOT NULL,hash bytea NOT NULL UNIQUE,
 expires timestamptz NOT NULL,issuer uuid NOT NULL,issued timestamptz NOT NULL DEFAULT now(),used_day date,used int NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS app_private.work_crew_file (
 name text PRIMARY KEY,org uuid NOT NULL,crew uuid NOT NULL,hash bytea NOT NULL,job uuid NOT NULL,
 expires timestamptz NOT NULL,consumed_at timestamptz,action text,note text
);
CREATE INDEX IF NOT EXISTS work_crew_file_by_job ON app_private.work_crew_file(job,consumed_at);
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 VALUES('cleaning-evidence','cleaning-evidence',false,5242880,ARRAY['image/jpeg','image/png','image/webp'])
 ON CONFLICT (id) DO NOTHING;
DO $verify$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM storage.buckets WHERE id='cleaning-evidence' AND NOT public AND file_size_limit<=5242880)
  THEN RAISE EXCEPTION 'Kiểm tra kho ảnh vệ sinh'; END IF;
END $verify$;

CREATE OR REPLACE FUNCTION public.crew_link_v1(p_org uuid,p_crew uuid,p_issue boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE u uuid:=auth.uid(); token text:=gen_random_uuid()::text||gen_random_uuid()::text; exp timestamptz:=now()+interval '30 days';
BEGIN
 IF NOT coalesce(u IS NOT NULL AND p_org=ANY(public.my_org_ids()) AND app_private.org_active_member_v1(p_org,u)
    AND app_private.ie_actor_is_company_owner_v1(p_org,u),false) THEN RAISE insufficient_privilege; END IF;
 PERFORM 1 FROM public.cleaning_crews WHERE organization_id=p_org AND id=p_crew AND (is_active OR NOT p_issue) FOR UPDATE;
 IF NOT FOUND OR p_issue IS NULL THEN RAISE insufficient_privilege; END IF;
 DELETE FROM app_private.work_crew_link WHERE org=p_org AND crew=p_crew;
 IF NOT p_issue THEN RETURN '{"revoked":true}'; END IF;
 IF NOT app_private.org_work_flag_v1(p_org,'cleaning_portal') THEN RAISE EXCEPTION 'Cổng chưa bật'; END IF;
 INSERT INTO app_private.work_crew_link(org,crew,hash,expires,issuer)
  VALUES(p_org,p_crew,sha256(convert_to(token,'UTF8')),exp,u);
 RETURN jsonb_build_object('token',token,'expires',exp);
END $fn$;

CREATE OR REPLACE FUNCTION app_private.work_crew_job_v1(o uuid,c uuid,jid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT EXISTS(SELECT 1 FROM public.job_sources s JOIN public.jobs j ON j.id=s.job_id AND j.organization_id=o
 JOIN public.building_duties b ON b.building_id=j.building_id AND b.organization_id=o AND NOT b.excluded
 JOIN public.cleaning_crews cc ON cc.id=c AND cc.organization_id=o AND cc.is_active
 WHERE s.organization_id=o AND s.source_type='CLEAN_ROOM' AND s.state='OPEN' AND s.job_id=jid
 AND b.cleaning_crew_id=c AND j.source_kind='SYSTEM' AND j.status='IN_PROGRESS' AND j.assignee_id IS NULL AND j.held_reason='UNASSIGNED'
 AND app_private.org_work_flag_v1(o,'cleaning_portal')
 AND NOT EXISTS(SELECT 1 FROM public.contracts ct WHERE ct.room_id=j.room_id AND ct.organization_id=o AND ct.deleted_at IS NULL
  AND ct.status='ACTIVE' AND ct.start_date<=public.org_today_v1(o) AND ct.actual_end_date IS NULL
  AND NOT EXISTS(SELECT 1 FROM public.contract_exit_cases e WHERE e.contract_id=ct.id AND e.state<>'CANCELLED')))
$fn$;
CREATE OR REPLACE FUNCTION app_private.work_read_photo_v1(p_path text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT auth.uid() IS NOT NULL AND EXISTS(SELECT 1 FROM app_private.work_crew_file f
  WHERE f.name=p_path AND f.consumed_at IS NOT NULL AND f.org=ANY(public.my_org_ids()) AND app_private.org_active_member_v1(f.org,auth.uid())
    AND app_private.ie_actor_is_company_owner_v1(f.org,auth.uid()))
$fn$;

DROP POLICY IF EXISTS work_crew_only ON storage.objects;
CREATE POLICY work_crew_only ON storage.objects AS RESTRICTIVE FOR INSERT TO anon,authenticated WITH CHECK (bucket_id<>'cleaning-evidence');
DROP POLICY IF EXISTS work_crew_see ON storage.objects;
CREATE POLICY work_crew_see ON storage.objects FOR SELECT TO authenticated USING (bucket_id='cleaning-evidence' AND app_private.work_read_photo_v1(name));
DROP POLICY IF EXISTS work_crew_scope ON storage.objects;
CREATE POLICY work_crew_scope ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated USING (bucket_id<>'cleaning-evidence' OR app_private.work_read_photo_v1(name));
DROP POLICY IF EXISTS work_crew_private ON storage.objects;
CREATE POLICY work_crew_private ON storage.objects AS RESTRICTIVE FOR SELECT TO anon USING (bucket_id<>'cleaning-evidence');
DROP POLICY IF EXISTS work_crew_keep ON storage.objects;
CREATE POLICY work_crew_keep ON storage.objects AS RESTRICTIVE FOR DELETE TO anon,authenticated USING(bucket_id<>'cleaning-evidence');
DROP POLICY IF EXISTS work_crew_immutable ON storage.objects;
CREATE POLICY work_crew_immutable ON storage.objects AS RESTRICTIVE FOR UPDATE TO anon,authenticated USING(bucket_id<>'cleaning-evidence') WITH CHECK(bucket_id<>'cleaning-evidence');

CREATE OR REPLACE FUNCTION public.crew_work_v1(p_token text,p_action text,p_job uuid DEFAULT NULL,p_path text DEFAULT NULL,p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 l app_private.work_crew_link%ROWTYPE; n text; v date:=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date; src uuid;
 f app_private.work_crew_file%ROWTYPE; answer jsonb;
BEGIN
 IF coalesce(length(p_token),0)<>72 THEN RAISE insufficient_privilege; END IF;
 UPDATE app_private.work_crew_link SET used=CASE WHEN used_day=v THEN used+1 ELSE 1 END,used_day=v
  WHERE hash=sha256(convert_to(p_token,'UTF8')) AND expires>now() AND (used_day IS DISTINCT FROM v OR used<600) RETURNING * INTO l;
 IF NOT FOUND OR NOT app_private.org_work_flag_v1(l.org,'cleaning_portal') OR NOT EXISTS(
   SELECT 1 FROM public.cleaning_crews c WHERE c.organization_id=l.org AND c.id=l.crew AND c.is_active)
 THEN RAISE insufficient_privilege; END IF;
 IF p_action='upcoming' THEN
   SELECT jsonb_agg(jsonb_build_object('building',b.name,'room',r.name,'due',c.expected_move_out_date)
           ORDER BY c.expected_move_out_date,b.name,r.name) INTO answer
     FROM public.contracts c JOIN public.rooms r ON r.organization_id=l.org AND r.id=c.room_id AND r.deleted_at IS NULL
      JOIN public.buildings b ON b.organization_id=l.org AND b.id=r.building_id AND b.deleted_at IS NULL
      JOIN public.building_duties bd ON bd.organization_id=l.org AND bd.building_id=b.id AND bd.cleaning_crew_id=l.crew
    WHERE c.organization_id=l.org AND c.status='ACTIVE' AND c.deleted_at IS NULL AND c.actual_end_date IS NULL
     AND c.expected_move_out_date BETWEEN v AND v+6 AND NOT bd.excluded AND NOT app_private.building_excluded_v1(b.id)
     AND NOT EXISTS(SELECT 1 FROM public.contract_exit_cases ec WHERE ec.organization_id=l.org AND ec.contract_id=c.id AND ec.state<>'CANCELLED');
   RETURN coalesce(answer,'[]'::jsonb);
 END IF;
 IF p_action='list' THEN
   SELECT jsonb_agg(jsonb_build_object('id',j.id,'building',b.name,'room',r.name,'due',(j.deadline AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
      ORDER BY j.deadline,b.name,r.name) INTO answer
   FROM public.jobs j JOIN public.rooms r ON r.id=j.room_id AND r.organization_id=l.org AND r.deleted_at IS NULL
    JOIN public.buildings b ON b.id=j.building_id AND b.organization_id=l.org AND b.deleted_at IS NULL
   WHERE j.organization_id=l.org AND j.status='IN_PROGRESS' AND j.held_reason='UNASSIGNED' AND app_private.work_crew_job_v1(l.org,l.crew,j.id);
   RETURN coalesce(answer,'[]'::jsonb);
 END IF;
 IF p_action IN ('finish','issue') THEN
   SELECT * INTO f FROM app_private.work_crew_file WHERE name=p_path AND job=p_job AND org=l.org AND crew=l.crew AND hash=l.hash FOR UPDATE;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   IF f.consumed_at IS NOT NULL AND f.action=p_action THEN RETURN '{"ok":true}'; END IF;
 END IF;
 SELECT s.id INTO src FROM public.job_sources s JOIN public.jobs j ON s.job_id=j.id AND j.organization_id=l.org
  JOIN public.building_duties b ON b.building_id=j.building_id AND b.organization_id=l.org
  WHERE s.job_id=p_job AND s.organization_id=l.org AND s.source_type='CLEAN_ROOM' AND b.cleaning_crew_id=l.crew FOR UPDATE OF s,j,b;
 IF NOT FOUND OR NOT app_private.work_crew_job_v1(l.org,l.crew,p_job) THEN RAISE insufficient_privilege; END IF;
 IF p_action='photo' THEN
   IF coalesce(auth.role(),'')<>'service_role' THEN RAISE insufficient_privilege; END IF;
   n:=gen_random_uuid()::text||'/'||gen_random_uuid()::text||'.jpg';
   INSERT INTO app_private.work_crew_file(org,crew,hash,job,name,expires) VALUES(l.org,l.crew,l.hash,p_job,n,now()+interval '15 minutes');
   RETURN jsonb_build_object('path',n);
 END IF;
 IF p_action IS NULL OR p_action NOT IN ('finish','issue') OR f.consumed_at IS NOT NULL OR f.expires<=now() OR NOT EXISTS(
   SELECT 1 FROM storage.objects WHERE bucket_id='cleaning-evidence' AND name=p_path AND (metadata->>'size')::bigint BETWEEN 10 AND 5242880
    AND metadata->>'mimetype' IN ('image/jpeg','image/webp','image/png')) THEN RAISE insufficient_privilege; END IF;
 IF p_action='issue' AND coalesce(length(btrim(p_note)),0) NOT BETWEEN 2 AND 400 THEN RAISE EXCEPTION 'Cần mô tả'; END IF;
 UPDATE app_private.work_crew_file SET consumed_at=now(),action=p_action,note=CASE WHEN p_action='issue' THEN btrim(p_note) END WHERE name=p_path;
 IF p_action='finish' THEN
   UPDATE public.jobs SET status='COMPLETED',completion_time=NULL,held_reason=NULL,held_at=NULL,exclude_from_salary=true,
     completion_description='Bên vệ sinh xác nhận qua cổng ảnh' WHERE id=p_job AND organization_id=l.org;
   UPDATE public.job_sources SET state='DONE',meta=meta||jsonb_build_object('cleaning_crew_id',l.crew,'cleaned_on',v) WHERE id=src;
 ELSE
   UPDATE public.job_sources SET meta=meta||jsonb_build_object('crew_reported_at',now()) WHERE id=src;
 END IF;
 RETURN '{"ok":true}';
END $fn$;

-- Một phiếu sửa cho mỗi việc vệ sinh có báo hư. Quét lại vào ngày làm nếu báo trong ngày nghỉ.
CREATE OR REPLACE FUNCTION app_private.work_crew_repairs_v1(o uuid,d date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE x record; cfg jsonb:=app_private.org_work_settings_effective_v1(o);
BEGIN
 IF NOT app_private.org_is_workday_v1(o,d) THEN RETURN; END IF;
 FOR x IN SELECT DISTINCT ON (j.id) j.id,j.building_id,j.room_id,f.note FROM app_private.work_crew_file f
   JOIN public.jobs j ON j.organization_id=o AND j.id=f.job
   WHERE f.org=o AND f.action='issue' AND f.consumed_at IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM public.job_sources s WHERE s.organization_id=o AND s.source_type='CREW_REPAIR' AND s.source_ref_id=f.job)
   ORDER BY j.id,f.consumed_at
 LOOP
   PERFORM app_private.work_spawn_v1(o,'CREW_REPAIR','repair:'||x.id,x.id,x.building_id,x.room_id,'sua_chua',
    'Sửa sau vệ sinh · '||left(x.note,80),d,(cfg->>'repair_days')::int);
 END LOOP;
END $fn$;


-- Luật phiên bản. Không có người áp dụng khi vừa phát hành. Chỉ người chủ được thêm phiên bản.
CREATE TABLE IF NOT EXISTS app_private.work_rules (
 org uuid NOT NULL,rev bigint NOT NULL,first_day date NOT NULL CHECK(first_day>='2027-01-25'),
 mode text NOT NULL CHECK(mode IN ('off','trial','live')), people uuid[] NOT NULL, threshold int NOT NULL CHECK(threshold BETWEEN 30 AND 120),
 starts int NOT NULL DEFAULT 540 CHECK(starts BETWEEN 360 AND 720 AND starts%15=0),
 ends int NOT NULL DEFAULT 1020 CHECK(ends BETWEEN 870 AND 1260 AND ends%15=0),
 standards jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(standards)='object'),
 CHECK(ends-starts>=300),actor uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(org,rev),
 CHECK(mode<>'live' OR (first_day>='2027-03-01' AND extract(day from first_day)=1))
);
CREATE TABLE IF NOT EXISTS app_private.work_evening (
 org uuid NOT NULL,person uuid NOT NULL,day date NOT NULL,buildings uuid[] NOT NULL,checked boolean,answer text,
 PRIMARY KEY(org,person,day)
);
CREATE TABLE IF NOT EXISTS app_private.work_gaps (
 org uuid NOT NULL,person uuid NOT NULL,day date NOT NULL,minute int NOT NULL,minutes int NOT NULL,
 choice text, note text,building uuid,accepted boolean,updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(org,person,day,minute)
);
CREATE TABLE IF NOT EXISTS app_private.work_alerts (
 org uuid NOT NULL,person uuid NOT NULL,day date NOT NULL,topic text NOT NULL, PRIMARY KEY(org,person,day,topic)
);
CREATE TABLE IF NOT EXISTS app_private.work_weeks (
 org uuid NOT NULL,monday date NOT NULL,locked_by uuid NOT NULL,locked_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(org,monday)
);
CREATE TABLE IF NOT EXISTS app_private.work_scores (
 org uuid NOT NULL,person uuid NOT NULL,day date NOT NULL,rev bigint NOT NULL,mode text NOT NULL, score_time timestamptz NOT NULL DEFAULT now(),
 jobs int NOT NULL,done int NOT NULL,postponed int NOT NULL,abandoned int NOT NULL,factor numeric NOT NULL CHECK(factor BETWEEN 0 AND 1),
 gap int NOT NULL,private_minutes int NOT NULL,minutes int NOT NULL,evening_pending boolean NOT NULL,appeal text,reply text,forgiven boolean,
 PRIMARY KEY(org,person,day),FOREIGN KEY(org,rev) REFERENCES app_private.work_rules(org,rev)
);
CREATE TABLE IF NOT EXISTS app_private.work_results (
 org uuid NOT NULL,person uuid NOT NULL,day date NOT NULL,job uuid NOT NULL,result text NOT NULL CHECK(result IN ('DONE','POSTPONED','ABANDONED','EXCLUDED')),
 PRIMARY KEY(org,person,day,job)
);
CREATE TABLE IF NOT EXISTS app_private.work_route_orders (
 org uuid NOT NULL,person uuid NOT NULL,day date NOT NULL,stops uuid[] NOT NULL,reason text NOT NULL,PRIMARY KEY(org,person,day)
);

CREATE OR REPLACE FUNCTION app_private.work_rule_v1(o uuid,d date)
RETURNS SETOF app_private.work_rules LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT * FROM app_private.work_rules w WHERE w.org=o AND w.first_day<=d ORDER BY w.first_day DESC,w.rev DESC LIMIT 1
$fn$;

-- Mỗi ô 15 phút chứa loại chứng cứ, không trả số điện thoại, số tiền hay toạ độ. Một lần nghỉ trong đoạn dài nhất.
CREATE OR REPLACE FUNCTION app_private.work_blocks_v1(o uuid,u uuid,d date,as_of timestamptz)
RETURNS TABLE(m int,span int,kind text,proof text[],explanation text,detail text,accepted boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 WITH shift AS (
  SELECT coalesce(r.starts,540) st,coalesce(r.ends,1020) en
   FROM (VALUES(1)) AS seed(v) LEFT JOIN app_private.work_rule_v1(o,d) r ON r.mode<>'off' AND u=ANY(r.people)
 ),bounds AS (
  SELECT st,(d::timestamp+make_interval(mins=>st)) AT TIME ZONE 'Asia/Ho_Chi_Minh' AS lo,least(as_of,
   (d::timestamp+make_interval(mins=>en-CASE WHEN EXISTS(SELECT 1 FROM app_private.work_evening v WHERE v.org=o AND v.person=u AND v.day=d)
      THEN 120 ELSE 0 END)) AT TIME ZONE 'Asia/Ho_Chi_Minh') AS hi FROM shift
 ), ev AS MATERIALIZED (
  SELECT (d+(e->>0)::time) AT TIME ZONE 'Asia/Ho_Chi_Minh' ts,e->>1 k
  FROM jsonb_array_elements(app_private.work_ai_day_v1(o,u,d)->'events') e
  UNION ALL SELECT j.completion_time,'job_done' FROM public.jobs j,bounds b WHERE j.organization_id=o AND j.assignee_id=u
   AND j.completion_time>=b.lo AND j.completion_time<b.hi AND j.system_close_reason IS NULL
  UNION ALL SELECT a.started_at,'call' FROM app_private.staff_call_logs a,bounds b WHERE a.organization_id=o AND a.user_id=u
    AND a.started_at>=b.lo AND a.started_at<b.hi AND a.duration_sec>0
  UNION ALL SELECT a.happened,'day_action' FROM app_private.day_actions a WHERE a.organization_id=o AND a.actor=u AND a.work_day=d
 ), gps AS MATERIALIZED (
  SELECT p.slot_at,p.nearest_building_id bid,lag(p.nearest_building_id) OVER(ORDER BY p.slot_at) prior,
   lag(p.slot_at) OVER(ORDER BY p.slot_at) prev
  FROM app_private.gps_checkin_pings p,bounds b WHERE p.organization_id=o AND p.user_id=u AND p.slot_at>=b.lo AND p.slot_at<b.hi
   AND p.fix_status='fresh' AND NOT coalesce(p.is_mock,false) AND p.nearest_distance_m<=100 AND p.accuracy_m<=100
 ), slots AS (
   SELECT (extract(epoch FROM t-b.lo)/60)::int+b.st i,coalesce(array_agg(DISTINCT e.k ORDER BY e.k) FILTER(WHERE e.k IS NOT NULL),'{}') evidence,
    EXISTS(SELECT 1 FROM gps p WHERE p.slot_at>=t AND p.slot_at<t+interval '15 minutes' AND p.bid<>p.prior AND p.slot_at-p.prev<=interval '30 minutes') travel
    FROM bounds b CROSS JOIN LATERAL generate_series(b.lo,b.hi-interval '15 minutes',interval '15 minutes') t
    LEFT JOIN ev e ON e.ts>=t AND e.ts<t+interval '15 minutes' GROUP BY t,b.lo,b.st
 ), series AS (
   SELECT *,CASE WHEN cardinality(evidence)>0 THEN CASE WHEN EXISTS(SELECT 1 FROM unnest(evidence) k WHERE k LIKE 'crm_%') THEN 'office' ELSE 'work' END
      WHEN travel THEN 'travel' ELSE 'gap' END class FROM slots
 ), run AS (
   SELECT *,i-15*row_number() OVER(PARTITION BY class ORDER BY i) grp FROM series
 ), lunch AS (
   SELECT min(i) st FROM run WHERE class='gap' GROUP BY grp HAVING count(*)>=6 ORDER BY count(*) DESC,min(i) LIMIT 1
 ), final AS (
   SELECT *,CASE WHEN i>=(SELECT st FROM lunch) AND i<(SELECT st+90 FROM lunch) THEN 'break' ELSE class END category FROM run
 ), grouped AS (
   SELECT min(i) mark,count(*)::int*15 duration,category FROM (
    SELECT *,i-15*row_number() OVER(PARTITION BY category ORDER BY i) g FROM final
   ) parts GROUP BY category,g
 )
 SELECT q.mark,q.duration,q.category,ARRAY(SELECT DISTINCT unnest(f.evidence) FROM final f WHERE f.i>=q.mark AND f.i<q.mark+q.duration),
   v.choice,v.note,v.accepted FROM grouped q LEFT JOIN app_private.work_gaps v ON q.category='gap' AND v.org=o AND v.person=u AND v.day=d AND v.minute=q.mark
   ORDER BY q.mark
$fn$;

CREATE OR REPLACE FUNCTION app_private.work_evening_proof_v1(o uuid,u uuid,d date)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT EXISTS(SELECT 1 FROM app_private.work_evening v WHERE v.org=o AND v.person=u AND v.day=d AND (
   EXISTS(SELECT 1 FROM public.income_expenses e JOIN public.invoice_payment_tenders t ON t.organization_id=o AND t.voucher_id=e.id
     JOIN public.invoice_payment_collections c ON c.organization_id=o AND c.id=t.collection_id
     WHERE e.organization_id=o AND c.actor_id=u AND t.payment_method='TM' AND e.building_id=ANY(v.buildings)
      AND e.created_at>=(d+time '17:00') AT TIME ZONE 'Asia/Ho_Chi_Minh' AND e.created_at<(d+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
      AND e.deleted_at IS NULL AND ((e.collect_distance_m<=100 AND e.collect_lat IS NOT NULL AND e.collect_lng IS NOT NULL)
        OR EXISTS(SELECT 1 FROM app_private.gps_checkin_pings p WHERE p.organization_id=o AND p.user_id=u AND p.nearest_building_id=e.building_id
          AND p.slot_at BETWEEN e.created_at-interval '15 minutes' AND e.created_at+interval '15 minutes'
          AND p.fix_status='fresh' AND p.nearest_distance_m<=100 AND p.accuracy_m<=100 AND NOT coalesce(p.is_mock,false))))))
$fn$;

CREATE OR REPLACE FUNCTION app_private.work_alert_v1(o uuid,u uuid,d date,k text,msg text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE inside boolean; push_ok boolean;
BEGIN
 INSERT INTO app_private.work_alerts(org,person,day,topic) VALUES(o,u,d,k) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT g.g_in_app,g.g_push INTO inside,push_ok FROM app_private.notify_gate_v1(u,o,'E4',NULL) g;
 IF coalesce(inside,true) OR coalesce(push_ok,false) THEN
 INSERT INTO public.notifications(organization_id,user_id,type,channel,status,subject,content,metadata,push_state)
  VALUES(o,u,'ACTION_REQUIRED','IN_APP','PENDING','Hôm nay',msg,
   jsonb_build_object('event','WORK_DAY','url','/my-day/so-ngay','work_day',d,'topic',k),
   CASE WHEN push_ok THEN 'QUEUED' END);
 END IF;
END $fn$;

CREATE OR REPLACE FUNCTION app_private.work_gaps_v1(o uuid,u uuid,d date,as_of timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE x record; v int; missing int:=0; boss uuid; active int[]:='{}';
BEGIN
 SELECT threshold INTO v FROM app_private.work_rule_v1(o,d) WHERE mode<>'off' AND u=ANY(people);
 IF NOT FOUND OR NOT app_private.org_is_workday_v1(o,d) OR app_private.staff_on_leave_v1(u,d) THEN RETURN; END IF;
 FOR x IN SELECT * FROM app_private.work_blocks_v1(o,u,d,as_of) WHERE kind='gap' LOOP
   IF x.explanation IS NULL OR x.accepted IS FALSE THEN missing:=missing+x.span; END IF;
   IF x.span>=v THEN
    active:=array_append(active,x.m);
    INSERT INTO app_private.work_gaps(org,person,day,minute,minutes) VALUES(o,u,d,x.m,x.span)
     ON CONFLICT(org,person,day,minute) DO UPDATE SET minutes=excluded.minutes;
    IF x.explanation IS NULL AND (as_of AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=d THEN
      PERFORM app_private.work_alert_v1(o,u,d,'gap:'||x.m,'Có khoảng chưa rõ trong ngày. Mở Hôm nay để bổ sung trước hết ngày.');
    END IF;
   END IF;
 END LOOP;
 UPDATE app_private.work_gaps SET minutes=0 WHERE org=o AND person=u AND day=d AND NOT minute=ANY(active) AND minutes>0;
 IF missing>=120 THEN
   FOR boss IN SELECT user_id FROM public.organization_memberships m WHERE m.organization_id=o AND m.status='ACTIVE'
      AND app_private.ie_actor_is_company_owner_v1(o,m.user_id)
   LOOP PERFORM app_private.work_alert_v1(o,boss,d,'review:'||u,'Có nhân viên trống từ hai giờ sau khi trừ giờ nghỉ. Mở Cả đội để xem.'); END LOOP;
 END IF;
END $fn$;

CREATE OR REPLACE FUNCTION app_private.work_outcomes_v1(o uuid,u uuid,d date)
RETURNS TABLE(job uuid,result text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 WITH span AS (SELECT d::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' lo,(d+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' hi)
 SELECT j.id,CASE
   WHEN j.held_reason IS NOT NULL OR j.system_close_reason IS NOT NULL THEN 'EXCLUDED'
   WHEN j.completion_time>=lo AND j.completion_time<hi THEN 'DONE'
   WHEN ch.owner_decision='REJECTED' OR ch.status='REJECTED' THEN 'ABANDONED'
   WHEN ch.status IN ('PENDING_OWNER','APPLIED') AND ch.new_deadline>=hi THEN 'POSTPONED'
   WHEN coalesce(future.old_deadline,j.deadline)<hi AND (j.completion_time IS NULL OR j.completion_time>=hi) THEN 'ABANDONED'
   ELSE 'EXCLUDED' END
 FROM public.jobs j CROSS JOIN span
 LEFT JOIN LATERAL(SELECT c.* FROM public.job_deadline_changes c
   WHERE c.organization_id=o AND c.job_id=j.id AND c.kind='POSTPONE' AND c.old_deadline>=lo AND c.old_deadline<hi AND c.created_at<hi
   ORDER BY c.created_at DESC,c.seq DESC LIMIT 1) ch ON true
 LEFT JOIN LATERAL(SELECT c.old_deadline FROM public.job_deadline_changes c
   WHERE c.organization_id=o AND c.job_id=j.id AND c.created_at>=hi AND c.status='APPLIED'
   ORDER BY c.created_at,c.seq LIMIT 1) future ON true
 WHERE j.organization_id=o AND j.assignee_id=u AND j.created_at<hi AND (j.completion_time IS NULL OR j.completion_time>=lo)
   AND (coalesce(future.old_deadline,j.deadline)<hi OR j.completion_time<hi OR ch.id IS NOT NULL);
$fn$;

CREATE OR REPLACE FUNCTION app_private.work_day_factor_v1(total int,missed int)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path='' AS $fn$
 SELECT CASE WHEN total=0 THEN 1 ELSE (total-missed)::numeric/total END
$fn$;

-- Chấm ngày riêng với bảng lương. Giữ thời điểm chấm đầu tiên và chu vi giải trình khi tính lại.
CREATE OR REPLACE FUNCTION app_private.work_score_v1(o uuid,u uuid,d date)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 rule app_private.work_rules%ROWTYPE; lo timestamptz:=d::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'; hi timestamptz:=lo+interval '24 hours';
 total int; completed int; delayed int; missed int; gap_m int; personal int; worked int; evening_pending boolean;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('work-week:'||o||':'||date_trunc('week',d)::date,0));
 SELECT * INTO rule FROM app_private.work_rule_v1(o,d) WHERE mode<>'off' AND u=ANY(people);
 IF NOT FOUND OR NOT app_private.org_active_member_v1(o,u)
   OR EXISTS(SELECT 1 FROM app_private.work_weeks w WHERE w.org=o AND w.monday=date_trunc('week',d)::date)
   OR EXISTS(SELECT 1 FROM app_private.work_scores w WHERE w.org=o AND w.person=u AND w.day=d AND w.reply IS NOT NULL)
 THEN RETURN false; END IF;
 IF app_private.staff_on_leave_v1(u,d) OR NOT app_private.org_is_workday_v1(o,d) THEN
   DELETE FROM app_private.work_scores WHERE org=o AND person=u AND day=d;
   DELETE FROM app_private.work_results WHERE org=o AND person=u AND day=d;
   RETURN false;
 END IF;
 -- Dùng hạn tại cuối ngày và dấu vết dời. Không đếm cả hạn cũ và mới trong cùng ngày.
 DELETE FROM app_private.work_results WHERE org=o AND person=u AND day=d;
 INSERT INTO app_private.work_results(org,person,day,job,result)
 SELECT o,u,d,x.job,x.result FROM app_private.work_outcomes_v1(o,u,d) x;
 SELECT count(*) FILTER(WHERE result<>'EXCLUDED'),count(*) FILTER(WHERE result='DONE'),
   count(*) FILTER(WHERE result='POSTPONED'),count(*) FILTER(WHERE result='ABANDONED')
 INTO total,completed,delayed,missed FROM app_private.work_results WHERE org=o AND person=u AND day=d;
 SELECT coalesce(sum(span) FILTER(WHERE kind='gap' AND (explanation IS NULL OR accepted IS FALSE)),0),
   coalesce(sum(span) FILTER(WHERE kind='gap' AND explanation='private' AND accepted IS DISTINCT FROM false),0),
   coalesce(sum(span) FILTER(WHERE kind IN ('travel','office','work') OR (explanation IN ('travel','customer','office') AND accepted IS TRUE)),0)
 INTO gap_m,personal,worked FROM app_private.work_blocks_v1(o,u,d,hi);
 UPDATE app_private.work_evening SET checked=app_private.work_evening_proof_v1(o,u,d) WHERE org=o AND person=u AND day=d;
 evening_pending:=EXISTS(SELECT 1 FROM app_private.work_evening WHERE org=o AND person=u AND day=d AND NOT checked AND answer IS NULL);
 IF evening_pending THEN
   PERFORM app_private.work_alert_v1(o,u,d,'evening','Chưa thấy mốc thu tối tại toà đã chọn. Vui lòng xác nhận lại.');

 END IF;
 INSERT INTO app_private.work_scores(org,person,day,rev,mode,jobs,done,postponed,abandoned,factor,gap,private_minutes,minutes,evening_pending)
 VALUES(o,u,d,rule.rev,CASE WHEN d<'2027-03-01' THEN 'trial' ELSE rule.mode END,total,completed,delayed,missed,
   app_private.work_day_factor_v1(total,missed),gap_m,personal,worked,evening_pending)
 ON CONFLICT(org,person,day) DO UPDATE SET jobs=excluded.jobs,done=excluded.done,postponed=excluded.postponed,
 abandoned=excluded.abandoned,factor=excluded.factor,gap=excluded.gap,private_minutes=excluded.private_minutes,minutes=excluded.minutes,
 evening_pending=excluded.evening_pending;
 RETURN true;
END $fn$;
CREATE OR REPLACE FUNCTION app_private.work_rescore_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d date; u uuid;
BEGIN
 IF NEW.kind='POSTPONE' AND NEW.owner_decision IS DISTINCT FROM OLD.owner_decision THEN
  d:=(NEW.old_deadline AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  SELECT j.assignee_id INTO u FROM public.jobs j WHERE j.organization_id=NEW.organization_id AND j.id=NEW.job_id;
  IF EXISTS(SELECT 1 FROM app_private.work_scores w WHERE w.org=NEW.organization_id AND w.person=u AND w.day=d) THEN
    PERFORM app_private.work_score_v1(NEW.organization_id,u,d);
  END IF;
 END IF;
 RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS work_rescore ON public.job_deadline_changes;
CREATE TRIGGER work_rescore AFTER UPDATE OF owner_decision ON public.job_deadline_changes FOR EACH ROW EXECUTE FUNCTION app_private.work_rescore_v1();

CREATE OR REPLACE FUNCTION app_private.work_clock_v1()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 local_now timestamp:=now() AT TIME ZONE 'Asia/Ho_Chi_Minh'; today date:=local_now::date;
 x record; v uuid; d date;
BEGIN
 IF to_regclass('test_env.danh_dau') IS NOT NULL OR NOT pg_try_advisory_xact_lock(hashtextextended('work_clock',0)) THEN RETURN; END IF;
 FOR x IN SELECT DISTINCT org FROM app_private.work_rules LOOP
  BEGIN
   -- Hỏi lại trước. Chỉ cộng 120 phút chưa rõ khi hết hạn một ngày mà không có phản hồi.
   FOR v IN UPDATE app_private.work_scores w SET gap=w.gap+120,evening_pending=false
     WHERE w.org=x.org AND w.day=today-2 AND w.evening_pending AND w.reply IS NULL
       AND NOT EXISTS(SELECT 1 FROM app_private.work_weeks a WHERE a.org=x.org AND a.monday=date_trunc('week',w.day)::date)
     RETURNING w.person
   LOOP
     PERFORM app_private.work_alert_v1(x.org,p.user_id,today-2,'review:'||v,'Cần đối chiếu hai giờ về sớm với minh chứng thu tối.')
      FROM public.organization_memberships p WHERE p.organization_id=x.org AND p.status='ACTIVE' AND app_private.ie_actor_is_company_owner_v1(x.org,p.user_id);
   END LOOP;
   IF local_now::time BETWEEN time '06:00' AND time '21:15' THEN
     FOR v IN SELECT unnest(people) FROM app_private.work_rule_v1(x.org,today) WHERE mode<>'off' LOOP
       IF app_private.org_active_member_v1(x.org,v) THEN PERFORM app_private.work_gaps_v1(x.org,v,today,now()); END IF;
     END LOOP;
   ELSIF local_now::time>=time '00:40' AND local_now::time<time '06:00' THEN
     FOR d IN SELECT today-i FROM generate_series(1,7) i LOOP
       FOR v IN SELECT unnest(people) FROM app_private.work_rule_v1(x.org,d) WHERE mode<>'off' LOOP
         IF NOT EXISTS (SELECT 1 FROM app_private.work_scores w WHERE w.org=x.org AND w.person=v AND w.day=d) THEN
           PERFORM app_private.work_score_v1(x.org,v,d);
         END IF;
       END LOOP;
     END LOOP;
   END IF;
  EXCEPTION WHEN OTHERS THEN
   PERFORM app_private.job_autogen_log_error_v1(x.org,'WORK_DAY',now(),SQLSTATE,'Lỗi tính ngày',NULL);
  END;
 END LOOP;
END $fn$;
DO $clock$ BEGIN
 IF to_regnamespace('cron') IS NOT NULL AND to_regclass('test_env.danh_dau') IS NULL THEN
   PERFORM cron.schedule('work-clock','0,15,30,40,45 * * * *','SELECT app_private.work_clock_v1()');
 END IF;
END $clock$;

-- Một phép tính duy nhất cho các màn lương và bảng so sánh. Không thay thưởng ký hợp đồng.
CREATE OR REPLACE FUNCTION app_private.work_pay_v1(u uuid,m date,preview boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 WITH p AS (
  SELECT app_private.v5_salary_org_of_user_v1(u) o,date_trunc('month',m)::date start_day
 ), cfg AS (
  SELECT p.*,app_private.v5_n_chuan_for_org_v1(start_day,u,o) n,
    (app_private.v5_salary_config_for_org_v1(o)->'attendance_v5'->>'budget')::numeric budget FROM p
 ), weights AS (
  SELECT a.work_date,coalesce(w.factor,1) weight
  FROM public.salary_attendance_day a JOIN cfg c ON a.user_id=u AND a.work_date>=c.start_day AND a.work_date<c.start_day+interval '1 month'
  LEFT JOIN app_private.work_scores w ON w.org=c.o AND w.person=u AND w.day=a.work_date AND (preview OR w.mode='live')
  WHERE a.status='ticked' AND (a.organization_id=c.o OR a.organization_id IS NULL)
 )
 SELECT jsonb_build_object('n',n,'budget',budget,'equivalent',coalesce((SELECT sum(weight) FROM weights),0),
    'amount',CASE WHEN n>0 THEN round(budget/n*least(n,coalesce((SELECT sum(weight) FROM weights),0))) ELSE 0 END)
 FROM cfg
$fn$;
CREATE OR REPLACE FUNCTION app_private.work_is_live_v1(u uuid,m date)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT CASE WHEN m<'2027-03-01' THEN false ELSE EXISTS(
   SELECT 1 FROM app_private.work_rule_v1(app_private.v5_salary_org_of_user_v1(u),date_trunc('month',m)::date)
     WHERE mode='live' AND u=ANY(people)) END
$fn$;
CREATE OR REPLACE FUNCTION app_private.work_streak_v1(u uuid,d date)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT CASE WHEN d<'2027-03-01' THEN NULL ELSE (
   SELECT CASE WHEN w.forgiven THEN NULL WHEN w.abandoned>0 THEN 'break' WHEN w.gap>=120 OR w.private_minutes>0 THEN 'pause' ELSE NULL END
   FROM app_private.work_scores w WHERE w.person=u AND w.day=d AND w.mode='live' AND w.org=app_private.v5_salary_org_of_user_v1(u)
 ) END
$fn$;


CREATE OR REPLACE FUNCTION public.work_record_v1(p_org uuid,p_action text,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 u uuid:=auth.uid(); own boolean; today date:=public.org_today_v1(p_org); d date:=coalesce((p_data->>'day')::date,today);
 target uuid:=coalesce((p_data->>'person')::uuid,u); note text:=nullif(left(btrim(p_data->>'note'),500),'');
 mark int:=(p_data->>'minute')::int; b uuid:=(p_data->>'building')::uuid; choice text:=p_data->>'choice';
 ok boolean:=(p_data->>'accept')::boolean; arr uuid[]; latest bigint; mx date; rev bigint; m date; rule record;
BEGIN
 IF NOT coalesce(u IS NOT NULL AND p_org=ANY(public.my_org_ids()) AND app_private.org_active_member_v1(p_org,u),false) THEN RAISE insufficient_privilege; END IF;
 own:=coalesce(app_private.ie_actor_is_company_owner_v1(p_org,u),false);
 IF (NOT own AND target<>u) OR NOT app_private.org_active_member_v1(p_org,target) THEN RAISE insufficient_privilege; END IF;
 IF p_action='rules' THEN
  IF NOT own THEN RAISE insufficient_privilege; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('work-rule:'||p_org,0));
  SELECT coalesce(max(w.rev),0),max(first_day) INTO latest,mx FROM app_private.work_rules w WHERE org=p_org;
  IF (p_data->>'rev')::bigint IS DISTINCT FROM latest THEN RAISE EXCEPTION 'Cấu hình đã đổi' USING ERRCODE='PT409'; END IF;
  SELECT array_agg(DISTINCT id::uuid) INTO arr FROM jsonb_array_elements_text(p_data->'people') id;
  IF d<today OR d<'2027-01-25' OR d<mx OR (d=today AND latest>0) OR
    (choice='live' AND (d<'2027-03-01' OR d<=today OR extract(day FROM d)<>1 OR (p_data->>'confirmed') IS DISTINCT FROM 'true'))
    OR (choice<>'off' AND arr IS NULL)
    OR EXISTS(SELECT 1 FROM unnest(arr) x WHERE NOT coalesce(app_private.org_active_member_v1(p_org,x),false)
       OR app_private.ie_actor_is_company_owner_v1(p_org,x)
       OR EXISTS(SELECT 1 FROM app_private.work_rules w WHERE w.org<>p_org AND w.mode='live' AND choice='live' AND x=ANY(w.people)))
    OR (EXISTS(SELECT 1 FROM app_private.work_rules WHERE org=p_org AND mode='live' AND first_day<=d) AND extract(day FROM d)<>1)
  THEN RAISE EXCEPTION 'Chọn đúng thành viên và mốc áp dụng' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_each_text(p_data->'standards') t WHERE key NOT IN
     ('kiem_tra_nha','sua_chua','nhan_phong','tam_tru','hoi_gia_han','ve_sinh','decor')
     OR value IS NULL OR value !~ '^[0-9]{1,3}$' OR value::int NOT BETWEEN 1 AND 480)
   THEN RAISE EXCEPTION 'Thời lượng không hợp lệ'; END IF;
  INSERT INTO app_private.work_rules(org,rev,first_day,mode,people,threshold,actor,starts,ends,standards)
   VALUES(p_org,latest+1,d,choice,coalesce(arr,'{}'),(p_data->>'threshold')::int,u,coalesce((p_data->>'starts')::int,540),
     coalesce((p_data->>'ends')::int,1020),coalesce(p_data->'standards','{}'));
 ELSIF p_action IN ('evening','route') THEN
  IF target<>u OR d<>today OR NOT app_private.org_is_workday_v1(p_org,d) OR app_private.staff_on_leave_v1(u,d) THEN RAISE insufficient_privilege; END IF;
  SELECT array_agg(id::uuid ORDER BY ord) INTO arr FROM jsonb_array_elements_text(p_data->'buildings') WITH ORDINALITY AS a(id,ord);
  IF (arr IS NULL AND p_action='route') OR cardinality(arr)<>(SELECT count(DISTINCT x) FROM unnest(arr) x)
    OR EXISTS(SELECT 1 FROM unnest(arr) x WHERE NOT EXISTS(
      SELECT 1 FROM public.buildings h WHERE h.organization_id=p_org AND h.deleted_at IS NULL AND h.id=x
        AND app_private.duty_can_view_v1(u,h.id) AND NOT app_private.building_excluded_v1(h.id))) THEN RAISE insufficient_privilege; END IF;
  IF p_action='evening' THEN
   IF (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::time>=coalesce((SELECT time '00:00'+make_interval(mins=>ends-120) FROM app_private.work_rule_v1(p_org,d)),time '15:00') OR NOT EXISTS(
     SELECT 1 FROM app_private.work_rule_v1(p_org,d) WHERE u=ANY(people) AND mode<>'off') THEN RAISE insufficient_privilege; END IF;
   DELETE FROM app_private.work_evening WHERE org=p_org AND person=u AND day=d;
   IF arr IS NOT NULL THEN INSERT INTO app_private.work_evening(org,person,day,buildings) VALUES(p_org,u,d,arr); END IF;
  ELSE
   IF note IS NULL THEN RAISE EXCEPTION 'Thiếu lý do'; END IF;
   INSERT INTO app_private.work_route_orders(org,person,day,stops,reason) VALUES(p_org,u,d,arr,note)
   ON CONFLICT(org,person,day) DO UPDATE SET stops=excluded.stops,reason=excluded.reason;
  END IF;
 ELSE
  m:=date_trunc('week',d)::date;
  PERFORM pg_advisory_xact_lock(hashtextextended('work-week:'||p_org||':'||m,0));
  IF EXISTS(SELECT 1 FROM app_private.work_weeks w WHERE w.org=p_org AND monday=m) THEN RAISE EXCEPTION 'Tuần đã chốt' USING ERRCODE='PT409'; END IF;
  IF p_action='lock' THEN
   IF NOT own OR m+7>today OR NOT EXISTS(SELECT 1 FROM app_private.work_scores WHERE org=p_org AND day BETWEEN m AND m+6)
    OR EXISTS(SELECT 1 FROM app_private.work_scores WHERE org=p_org AND day BETWEEN m AND m+6 AND
       (score_time+interval '24 hours'>now() OR (appeal IS NOT NULL AND reply IS NULL)))
    OR EXISTS(SELECT 1 FROM public.job_deadline_changes c WHERE c.organization_id=p_org AND c.kind='POSTPONE' AND
      (c.old_deadline AT TIME ZONE 'Asia/Ho_Chi_Minh')::date BETWEEN m AND m+6 AND c.owner_decision IS NULL AND
      (c.status='PENDING_OWNER' OR (c.status='APPLIED' AND c.ai_verdict IS DISTINCT FROM 'hop_ly')))
    THEN RAISE EXCEPTION 'Chưa hết hạn hoặc còn yêu cầu cần xử lý' USING ERRCODE='PT409'; END IF;
   INSERT INTO app_private.work_weeks(org,monday,locked_by) VALUES(p_org,m,u);
  ELSIF p_action='gap' AND u=target AND today=d AND choice IN ('travel','customer','office','break','private') THEN
   IF choice='customer' AND NOT EXISTS(SELECT 1 FROM public.buildings h WHERE h.id=b AND h.organization_id=p_org AND h.deleted_at IS NULL
      AND app_private.duty_can_view_v1(u,b) AND NOT app_private.building_excluded_v1(b)) THEN RAISE insufficient_privilege; END IF;
   UPDATE app_private.work_gaps SET choice=p_data->>'choice',note=nullif(left(btrim(p_data->>'note'),500),''),
     building=CASE WHEN p_data->>'choice'='customer' THEN b END,updated_at=now()
     WHERE org=p_org AND person=u AND day=d AND minute=mark AND minutes>0 AND accepted IS NULL;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  ELSIF p_action='review_gap' AND own AND ok IS NOT NULL THEN
   UPDATE app_private.work_gaps g SET accepted=ok,updated_at=now() WHERE g.org=p_org AND g.person=target AND g.day=d
     AND g.minute=mark AND g.choice IS NOT NULL AND g.accepted IS NULL AND g.minutes>0;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   IF d<today THEN PERFORM app_private.work_score_v1(p_org,target,d); END IF;
  ELSIF p_action='appeal' AND target=u AND note IS NOT NULL THEN
   UPDATE app_private.work_scores SET appeal=note WHERE org=p_org AND person=u AND day=d AND appeal IS NULL AND now()<score_time+interval '24 hours';
   IF NOT FOUND THEN RAISE EXCEPTION 'Đã hết hạn hoặc đã gửi' USING ERRCODE='PT409'; END IF;
  ELSIF p_action='reply' AND own AND ok IS NOT NULL AND note IS NOT NULL THEN
   UPDATE app_private.work_scores SET reply=note,forgiven=ok,
    factor=CASE WHEN ok THEN 1 ELSE factor END WHERE org=p_org AND person=target AND day=d AND appeal IS NOT NULL AND reply IS NULL;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  ELSIF p_action='confirm_evening' AND u=target AND d=today-1 AND note IS NOT NULL THEN
   UPDATE app_private.work_evening SET answer=note WHERE org=p_org AND person=u AND day=d AND checked IS FALSE AND answer IS NULL;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   UPDATE app_private.work_scores SET evening_pending=false WHERE org=p_org AND person=u AND day=d;
  ELSE RAISE insufficient_privilege; END IF;
 END IF;
 RETURN '{"ok":true}';
END $fn$;

CREATE OR REPLACE FUNCTION app_private.work_load_v1(o uuid,u uuid,d date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 WITH rule AS (SELECT * FROM app_private.work_rule_v1(o,d) WHERE mode<>'off' AND u=ANY(people)), a AS (
  SELECT count(*) FILTER(WHERE j.status='IN_PROGRESS' AND j.deadline<(d+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh') open,
    coalesce(sum(coalesce(((SELECT standards FROM rule)->>t.system_key)::int,t.standard_minutes,15)) FILTER(WHERE j.status='IN_PROGRESS'
     AND (j.deadline IS NULL OR j.deadline<(d+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')),0) duration,
    count(DISTINCT j.building_id) FILTER(WHERE j.status='IN_PROGRESS' AND coalesce(t.on_site,true)
     AND (j.deadline IS NULL OR j.deadline<(d+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')) stops,
    count(*) FILTER(WHERE j.source_kind='SELF' AND j.completion_time BETWEEN j.created_at AND j.created_at+interval '5 minutes'
      AND (j.completion_time AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=d) quick,
    count(*) FILTER(WHERE (j.completion_time AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=d) done
  FROM public.jobs j LEFT JOIN public.job_types t ON t.id=j.job_type_id
   WHERE j.organization_id=o AND j.assignee_id=u AND j.system_close_reason IS NULL AND j.held_reason IS NULL
 )
 SELECT to_jsonb(a)||jsonb_build_object('start',coalesce((SELECT starts FROM rule),540),
   'end',coalesce((SELECT ends FROM rule),1020),'minutes',duration+greatest(stops-1,0)*15,
   'delayed',(SELECT count(DISTINCT job_id) FROM public.job_deadline_changes WHERE organization_id=o AND actor_id=u AND status='APPLIED' AND kind='POSTPONE' AND (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=d),
   'gap',coalesce((SELECT sum(minutes) FROM app_private.work_gaps WHERE org=o AND person=u AND day=d AND (choice IS NULL OR accepted IS FALSE)),0),
   'previous',(SELECT jsonb_build_object('done',done,'jobs',jobs,'abandoned',abandoned) FROM app_private.work_scores w WHERE w.org=o AND w.person=u AND w.day=d-1))
 FROM a
$fn$;

CREATE OR REPLACE FUNCTION public.work_book_v1(p_org uuid,p_day date,p_user uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 viewer uuid:=auth.uid(); u uuid:=coalesce(p_user,viewer); own boolean; d date:=p_day;
 m date:=date_trunc('month',d)::date; today date:=public.org_today_v1(p_org);
BEGIN
 IF NOT coalesce(viewer IS NOT NULL AND p_org=ANY(public.my_org_ids()) AND app_private.org_active_member_v1(p_org,viewer)
    AND app_private.org_active_member_v1(p_org,u) AND d IS NOT NULL AND d<=today,false) THEN RAISE insufficient_privilege; END IF;
 own:=coalesce(app_private.ie_actor_is_company_owner_v1(p_org,viewer),false);
 IF NOT own AND viewer<>u THEN RAISE insufficient_privilege; END IF;
 RETURN jsonb_build_object('owner',own,'day',d,'person',u,'load',app_private.work_load_v1(p_org,u,d),
   'people',coalesce((SELECT jsonb_agg(jsonb_build_object('id',mm.user_id,'name',coalesce(p.full_name,'Thành viên'),
     'load',app_private.work_load_v1(p_org,mm.user_id,d),'boss',app_private.ie_actor_is_company_owner_v1(p_org,mm.user_id)) ORDER BY p.full_name)
     FROM public.organization_memberships mm LEFT JOIN public.profiles p ON p.id=mm.user_id WHERE own AND mm.organization_id=p_org AND mm.status='ACTIVE'),'[]'::jsonb),
   'rules',CASE WHEN own THEN coalesce((SELECT jsonb_agg(to_jsonb(w) ORDER BY w.rev DESC) FROM app_private.work_rules w WHERE org=p_org),'[]'::jsonb) ELSE '[]'::jsonb END,
   'enabled',EXISTS(SELECT 1 FROM app_private.work_rule_v1(p_org,d) WHERE mode<>'off' AND u=ANY(people)),
   'buildings',coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'name',b.name) ORDER BY b.name) FROM public.buildings b
    WHERE b.organization_id=p_org AND b.deleted_at IS NULL AND NOT app_private.building_excluded_v1(b.id)
     AND (own OR app_private.duty_can_view_v1(u,b.id))),'[]'::jsonb),
   'evening',(SELECT to_jsonb(v) FROM app_private.work_evening v WHERE org=p_org AND person=u AND day=d),
   'route',(SELECT to_jsonb(v) FROM app_private.work_route_orders v WHERE org=p_org AND person=u AND day=d),
   'blocks',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.m) FROM app_private.work_blocks_v1(p_org,u,d,now()) x),'[]'::jsonb),
   'gaps',coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.minute) FROM app_private.work_gaps v WHERE org=p_org AND person=u AND day=d AND minutes>0),'[]'::jsonb),
   'scores',coalesce((SELECT jsonb_agg(to_jsonb(w)||jsonb_build_object('locked',EXISTS(SELECT 1 FROM app_private.work_weeks week WHERE week.org=p_org AND week.monday=date_trunc('week',w.day)::date)) ORDER BY w.day DESC)
     FROM app_private.work_scores w WHERE org=p_org AND person=u AND day BETWEEN d-30 AND d),'[]'::jsonb),
   'pay',CASE WHEN app_private.v5_can_view_salary_v1(u) AND app_private.v5_salary_org_of_user_v1(u)=p_org
     THEN jsonb_build_object('preview',app_private.work_pay_v1(u,m,true),'current',app_private.v5_month_money_for_user_v1(u,m),'live',app_private.work_is_live_v1(u,m)) END,
   'tasks',coalesce((SELECT jsonb_agg(jsonb_build_object('id',j.id,'building',b.name,'site',j.building_id,'room',r.name,'title',j.title,'deadline',j.deadline,
      'source',s.source_type,'reference',s.source_ref_id,'end',s.meta->>'end_date','updated',j.updated_at,'result',z.result,'onsite',coalesce(t.on_site,true),
      'stage',w.stage,'system',j.source_kind) ORDER BY array_position(ro.stops,j.building_id),b.name,j.deadline)
     FROM public.jobs j LEFT JOIN public.job_sources s ON s.organization_id=p_org AND s.job_id=j.id
     LEFT JOIN public.job_types t ON t.id=j.job_type_id AND t.organization_id=p_org
     LEFT JOIN public.buildings b ON b.id=j.building_id AND b.organization_id=p_org
     LEFT JOIN public.rooms r ON r.id=j.room_id AND r.organization_id=p_org
     LEFT JOIN app_private.work_room_state w ON w.room=j.room_id AND w.org=p_org
     LEFT JOIN app_private.work_route_orders ro ON ro.org=p_org AND ro.person=u AND ro.day=d
     LEFT JOIN app_private.work_results z ON z.org=p_org AND z.person=u AND z.day=d AND z.job=j.id
     WHERE j.organization_id=p_org AND j.assignee_id=u AND (own OR j.building_id IS NULL OR app_private.duty_can_view_v1(u,j.building_id))
       AND (z.job IS NOT NULL OR (d=today AND j.status='IN_PROGRESS' AND j.held_reason IS NULL AND j.system_close_reason IS NULL))
    ),'[]'::jsonb),
   'crews',coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'name',c.display_name,'expires',l.expires) ORDER BY c.display_name)
     FROM public.cleaning_crews c LEFT JOIN app_private.work_crew_link l ON l.org=p_org AND l.crew=c.id
     WHERE own AND c.organization_id=p_org AND c.is_active),'[]'::jsonb),
   'photos',coalesce((SELECT jsonb_agg(jsonb_build_object('name',f.name,'note',f.note,'action',f.action,'title',j.title,'date',f.consumed_at)
      ORDER BY f.consumed_at DESC) FROM app_private.work_crew_file f JOIN public.jobs j ON j.id=f.job AND j.organization_id=p_org
       WHERE own AND f.org=p_org AND f.consumed_at IS NOT NULL AND (f.consumed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date BETWEEN d-6 AND d),'[]'::jsonb),
   'exits',coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'version',e.version,'title',e.building_name||' · '||e.room_name,'day',e.actual_move_out_on)
     ORDER BY e.created_at DESC) FROM public.contract_exit_cases e WHERE own AND e.organization_id=p_org AND e.state='PENDING'
       AND EXISTS(SELECT 1 FROM app_private.contract_exit_pre_states q WHERE q.case_id=e.id)),'[]'::jsonb)
 );
END $fn$;
CREATE OR REPLACE FUNCTION app_private.job_autogen_run_v1(p_org uuid, p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '200ms'
AS $function$
DECLARE
  v_out jsonb;
  v_step jsonb;
  v_state text;
  v_msg text;
  v_ctx text;
BEGIN
  IF p_org IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION 'job_autogen_run_args' USING ERRCODE = '22023';
  END IF;
  IF NOT app_private.org_work_flag_v1(p_org, 'autogen') THEN
    RETURN jsonb_build_object('organization_id', p_org, 'enabled', false);
  END IF;
  -- Một lượt / công ty tại một thời điểm: lượt khác đang chạy ⇒ bỏ qua công ty này, lượt sau làm (không đợi).
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('job_autogen_v1:' || p_org::text, 0)) THEN
    RETURN jsonb_build_object('organization_id', p_org, 'enabled', true, 'skipped', 'busy');
  END IF;
  v_out := jsonb_build_object('organization_id', p_org, 'enabled', true,
    'day', (p_now AT TIME ZONE app_private.org_timezone_v1(p_org))::date);

  BEGIN
    v_out := v_out || jsonb_build_object('HOLIDAY_SHIFT',
      jsonb_build_object('shifted', app_private.job_holiday_shift_v1(p_org, p_now)));
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
    PERFORM app_private.job_autogen_log_error_v1(p_org, 'HOLIDAY_SHIFT', p_now, v_state, v_msg, v_ctx);
    v_out := v_out || jsonb_build_object('HOLIDAY_SHIFT', jsonb_build_object('error', v_state));
  END;

  IF app_private.org_work_flag_v1(p_org, 'inspection_jobs') THEN
    BEGIN
      v_out := v_out || jsonb_build_object('INSPECTION_DUE', app_private.job_autogen_inspection_due_v1(p_org, p_now));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
      PERFORM app_private.job_autogen_log_error_v1(p_org, 'INSPECTION_DUE', p_now, v_state, v_msg, v_ctx);
      v_out := v_out || jsonb_build_object('INSPECTION_DUE', jsonb_build_object('error', v_state));
    END;
  END IF;

  IF app_private.org_work_flag_v1(p_org, 'turnover') THEN
    BEGIN
      v_out := v_out || jsonb_build_object('TURNOVER', app_private.job_autogen_turnover_v1(p_org, p_now));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
      PERFORM app_private.job_autogen_log_error_v1(p_org, 'TURNOVER', p_now, v_state, v_msg, v_ctx);
      v_out := v_out || jsonb_build_object('TURNOVER', jsonb_build_object('error', v_state));
    END;
  END IF;

  -- Lỗi một nhóm giữ nguyên kết quả nhóm khác, có nhật ký và thử lại lượt sau.
  DECLARE
    cfg jsonb:=app_private.org_work_settings_effective_v1(p_org)->'flags';
    d date:=(p_now AT TIME ZONE app_private.org_timezone_v1(p_org))::date;
    part text;
  BEGIN
   FOREACH part IN ARRAY ARRAY['RENEWAL','ROOM','OTHER','CREW'] LOOP
    BEGIN
     IF part='RENEWAL' AND ((cfg->>'renewal_ask')::boolean OR (cfg->>'overdue_close')::boolean) THEN
       v_out:=v_out||jsonb_build_object('RENEWAL',app_private.work_renewals_v1(p_org,d));
     ELSIF part='ROOM' AND ((cfg->>'sale_info')::boolean OR (cfg->>'decor')::boolean OR (cfg->>'turnover')::boolean) THEN
       PERFORM app_private.work_rooms_v1(p_org,d);
     ELSIF part='CREW' AND (cfg->>'cleaning_portal')::boolean THEN
       PERFORM app_private.work_crew_repairs_v1(p_org,d);
     ELSIF part='OTHER' AND EXISTS(SELECT 1 FROM jsonb_each_text(cfg) WHERE key IN ('collection','repair','arrival','deposit','reservation','network','meter','residence') AND value='true') THEN
       PERFORM app_private.work_other_v1(p_org,d);
     END IF;
    EXCEPTION WHEN OTHERS THEN
     GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
     PERFORM app_private.job_autogen_log_error_v1(p_org,part,p_now,v_state,v_msg,v_ctx);
     v_out:=v_out||jsonb_build_object(part,jsonb_build_object('error',v_state));
    END;
   END LOOP;
  END;
  BEGIN
    v_out := v_out || jsonb_build_object('LEAVE', app_private.job_leave_sweep_v1(p_org, p_now));
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
    PERFORM app_private.job_autogen_log_error_v1(p_org, 'LEAVE', p_now, v_state, v_msg, v_ctx);
    v_out := v_out || jsonb_build_object('LEAVE', jsonb_build_object('error', v_state));
  END;

  IF app_private.org_work_flag_v1(p_org, 'morning_digest') THEN
    BEGIN
      v_out := v_out || jsonb_build_object('MORNING_DIGEST', app_private.job_morning_digest_v1(p_org, p_now));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
      PERFORM app_private.job_autogen_log_error_v1(p_org, 'MORNING_DIGEST', p_now, v_state, v_msg, v_ctx);
      v_out := v_out || jsonb_build_object('MORNING_DIGEST', jsonb_build_object('error', v_state));
    END;
  END IF;

  RETURN v_out;
END
$function$;
CREATE OR REPLACE FUNCTION app_private.lifecycle_reminder_sources_v1(p_org uuid)
 RETURNS TABLE(source_family text, source_id uuid, building_id uuid, revision text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  WITH d AS MATERIALIZED (SELECT public.org_today_v1(p_org) AS today)
  SELECT 'NOTICE',c.id,b.id,c.updated_at::text FROM d, public.contracts c
    JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=c.organization_id
    JOIN public.buildings b ON b.id=r.building_id AND b.organization_id=c.organization_id
    WHERE c.organization_id=p_org AND c.status='ACTIVE' AND c.actual_end_date IS NULL AND c.deleted_at IS NULL
      AND r.deleted_at IS NULL AND b.deleted_at IS NULL AND c.expected_move_out_date<=d.today
  UNION ALL
  SELECT 'TURNOVER',t.id,b.id,t.epoch::text||':'||t.version::text FROM d, public.room_turnovers t
    JOIN public.rooms r ON r.id=t.room_id AND r.organization_id=t.organization_id
    JOIN public.buildings b ON b.id=r.building_id AND b.organization_id=t.organization_id
    WHERE t.organization_id=p_org AND t.status='PENDING' AND r.deleted_at IS NULL AND b.deleted_at IS NULL
      AND (t.expected_ready_on IS NULL OR t.expected_ready_on<=d.today)
  UNION ALL
  SELECT 'EXIT',e.id,e.building_id,e.version::text FROM public.contract_exit_cases e
    WHERE e.organization_id=p_org AND e.state='PENDING'
  UNION ALL
  -- Hoá đơn còn nợ: quá hạn (kể cả trạng thái OVERDUE) hoặc đến hạn trong 3 ngày tới. "Còn nợ" dùng CÔNG THỨC
  -- CHUNG public.invoice_effective_outstanding_v1 (20261021183549) trên tập hoá đơn đã phát hành còn nợ của công
  -- ty: nợ cũ đã kéo sang hoá đơn sau (previous_debt_sources) tính MỘT lần ở hoá đơn phát sinh gốc (tuổi nợ theo
  -- hạn gốc) và được trừ khỏi hoá đơn gánh — hoá đơn gánh chỉ đếm khi còn phát sinh mới. Revision kèm số nợ hiệu
  -- lực để vân tay sweep đổi khi có hoá đơn gánh mới.
  SELECT CASE WHEN i.due_date<d.today THEN 'INVOICE_OVERDUE' ELSE 'INVOICE_DUE' END,
         i.id,b.id,i.updated_at::text||':'||eo.effective_outstanding::text FROM d, public.invoices i
    JOIN public.buildings b ON b.id=i.building_id AND b.organization_id=i.organization_id
    JOIN public.invoice_effective_outstanding_v1(ARRAY(
           SELECT x.id FROM public.invoices x
            WHERE x.organization_id=p_org AND x.deleted_at IS NULL AND x.remaining_amount>0
              AND x.status::text IN ('APPROVED','PARTIAL_PAID','OVERDUE'))) eo ON eo.invoice_id=i.id
    WHERE i.organization_id=p_org AND i.deleted_at IS NULL AND b.deleted_at IS NULL AND eo.effective_outstanding>0
      AND NOT EXISTS (SELECT 1 FROM public.job_sources sw JOIN public.jobs jw ON jw.id=sw.job_id AND jw.organization_id=p_org WHERE sw.organization_id=p_org AND sw.state='OPEN' AND jw.status='IN_PROGRESS' AND sw.source_type IN ('COLLECT') AND sw.source_ref_id=b.id)
      AND ((i.status::text IN ('APPROVED','PARTIAL_PAID','OVERDUE') AND i.due_date<d.today)
        OR (i.status::text IN ('APPROVED','PARTIAL_PAID') AND i.due_date BETWEEN d.today AND d.today+3))
  UNION ALL
  SELECT 'CONTRACT_EXPIRING',c.id,b.id,c.updated_at::text FROM d, public.contracts c
    JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=c.organization_id
    JOIN public.buildings b ON b.id=r.building_id AND b.organization_id=c.organization_id
    WHERE c.organization_id=p_org AND c.status='ACTIVE' AND c.actual_end_date IS NULL AND c.deleted_at IS NULL
      AND r.deleted_at IS NULL AND b.deleted_at IS NULL AND c.end_date<=d.today+30
     AND NOT app_private.building_excluded_v1(b.id) AND NOT EXISTS (SELECT 1 FROM public.job_sources sw JOIN public.jobs jw ON jw.id=sw.job_id AND jw.organization_id=p_org WHERE sw.organization_id=p_org AND sw.state='OPEN' AND jw.status='IN_PROGRESS' AND sw.source_type IN ('RENEWAL_ASK','OVERDUE_CLOSE') AND sw.source_ref_id=c.id)
  UNION ALL
  SELECT 'DEPOSIT_SHORTFALL',c.id,b.id,c.updated_at::text FROM public.contracts c
    JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=c.organization_id
    JOIN public.buildings b ON b.id=r.building_id AND b.organization_id=c.organization_id
    WHERE c.organization_id=p_org AND c.status='ACTIVE' AND c.actual_end_date IS NULL AND c.deleted_at IS NULL
      AND r.deleted_at IS NULL AND b.deleted_at IS NULL AND c.deposit_remaining>=10000
      AND NOT EXISTS (SELECT 1 FROM public.job_sources sw JOIN public.jobs jw ON jw.id=sw.job_id AND jw.organization_id=p_org WHERE sw.organization_id=p_org AND sw.state='OPEN' AND jw.status='IN_PROGRESS' AND sw.source_type IN ('DEPOSIT') AND sw.source_ref_id=c.id)
      AND (c.deposit_debt_mode IS NULL OR c.deposit_debt_mode='DEBT');
$function$;
CREATE OR REPLACE FUNCTION public.v5_route_candidates(p_user uuid)
 RETURNS TABLE(building_id uuid, building_name text, cluster_id text, latitude double precision, longitude double precision, street_address text, ward text, district text, province text, public_map_url text, last_touch_date date, last_full_date date, days_since_touch integer, days_since_full integer, vacant_rooms bigint, rooms_total bigint, expiring_contracts bigint, open_jobs bigint, score numeric, priority_bucket integer, priority_label text, touch_sla_days integer, full_interval_days integer, checked_today boolean, last_full_by_name text, color text, reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- inspection-cycle-346-v1
-- building-duties-workday-v1
DECLARE
  v_org uuid := app_private.v5_salary_org_of_user_v1(p_user);
  v_cfg JSONB := public.get_salary_v5_config(v_org);
  v_cycle boolean := v_org='aaaa0000-0000-4000-8000-000000000001'::uuid
    AND p_user IN (SELECT app_private.staff_day_member_ids_v1(v_org,public.vn_local_date(now())));
  v_sla INT := COALESCE((v_cfg->'coverage_v5'->>'sla_days')::int, 4);
  v_sla_hot INT := COALESCE((v_cfg->'coverage_v5'->>'sla_hot_days')::int, 3);
  v_full_interval INT := CASE WHEN v_cycle THEN LEAST(6, COALESCE((v_cfg->'coverage_v5'->>'full_interval_days')::int, 6))
    ELSE COALESCE((v_cfg->'coverage_v5'->>'full_interval_days')::int, 7) END;
  v_today DATE := public.vn_local_date(now());
  -- Chủ nhật, ngày lễ của công ty: không toà nào đến hạn trong ngày.
  v_workday boolean := COALESCE(app_private.org_is_workday_v1(v_org, public.vn_local_date(now())), true);
  -- Người đang phụ trách ít nhất một toà (không loại trừ) thì tuyến theo building_duties; ai không phụ trách toà nào
  -- (chủ, tài khoản thấy mọi toà, người ngoài đội) giữ ĐÚNG phạm vi cũ của thân production.
  v_has_duty boolean := EXISTS (SELECT 1 FROM public.building_duties d WHERE d.organization_id = v_org AND d.manager_user_id = p_user AND NOT d.excluded);
BEGIN
  RETURN QUERY
  WITH legacy_scope AS (
    SELECT sa.building_id
    FROM public.staff_assignments sa
    WHERE sa.staff_id = p_user
      AND sa.building_id IS NOT NULL
    UNION
    SELECT ab.building_id
    FROM public.staff_assignments sa
    JOIN public.area_buildings ab ON ab.area_id = sa.area_id
    WHERE sa.staff_id = p_user
      AND sa.area_id IS NOT NULL
    UNION
    SELECT b.id
    FROM public.staff_assignments sa
    JOIN public.buildings b ON b.user_id = sa.user_id
    WHERE sa.staff_id = p_user
      AND sa.building_id IS NULL
      AND sa.area_id IS NULL
  ), scope AS (
    -- Không phụ trách toà nào: phạm vi cũ nguyên vẹn.
    SELECT l.building_id
    FROM legacy_scope l
    WHERE NOT v_has_duty
    UNION
    -- Toà đã giao: chỉ người phụ trách (building_duties, cùng nguồn với app_private.building_manager_v1).
    SELECT d.building_id
    FROM public.building_duties d
    WHERE v_has_duty
      AND d.organization_id = v_org
      AND d.manager_user_id = p_user
      AND NOT d.excluded
      AND app_private.duty_can_view_v1(p_user, d.building_id)
    UNION
    -- Người phụ trách, toà chưa giao hoặc chưa có dòng: giữ phạm vi cũ. Toà loại trừ hoặc đã giao người khác: bỏ.
    SELECT l.building_id
    FROM legacy_scope l
    WHERE v_has_duty
      AND NOT EXISTS (
      SELECT 1 FROM public.building_duties d
      WHERE d.organization_id = v_org AND d.building_id = l.building_id
        AND (d.excluded OR d.manager_user_id IS NOT NULL))
  ), base AS (
    SELECT
      bc.building_id,
      bc.building_name,
      bc.cluster_id,
      b.latitude::double precision AS latitude,
      b.longitude::double precision AS longitude,
      b.street_address,
      b.ward,
      b.district,
      b.province,
      b.public_map_url,
      bc.last_touch_date,
      bc.last_full_date,
      bc.days_since_touch::int AS d_touch,
      bc.days_since_full::int AS d_full,
      CASE
        WHEN jsonb_typeof(
          v_cfg->'coverage_v5'->'building_overrides'->bc.building_id::text
        ) = 'object'
        THEN v_cfg->'coverage_v5'->'building_overrides'->bc.building_id::text
        ELSE '{}'::jsonb
      END AS building_override,
      bc.vacant_rooms,
      bc.rooms_total,
      (SELECT COUNT(*)
       FROM public.contracts c
       JOIN public.rooms r ON r.id = c.room_id
       WHERE r.building_id = bc.building_id
         AND r.deleted_at IS NULL
         AND c.status = 'ACTIVE'
         AND c.deleted_at IS NULL
         AND c.end_date BETWEEN v_today AND v_today + 30) AS expiring,
      (SELECT COUNT(*)
       FROM public.jobs j
       WHERE j.building_id = bc.building_id
      AND NOT EXISTS(SELECT 1 FROM public.job_types wk WHERE wk.id=j.job_type_id AND wk.organization_id=j.organization_id AND wk.on_site IS FALSE) AND j.held_reason IS NULL
         AND j.status = 'IN_PROGRESS') AS open_jobs,
      lf.full_by_name
    FROM public.building_coverage bc
    JOIN scope s ON s.building_id = bc.building_id
    JOIN public.buildings b ON b.id = bc.building_id
    LEFT JOIN LATERAL (
      SELECT p.full_name AS full_by_name
      FROM public.inspection_sessions ins
      LEFT JOIN public.profiles p ON p.id = ins.user_id
      WHERE ins.building_id = bc.building_id
        AND ins.type = 'FULL'
        AND ins.status = 'passed'
      ORDER BY ins.session_date DESC, ins.ended_at DESC NULLS LAST,
               ins.started_at DESC, ins.id DESC
      LIMIT 1
    ) lf ON true
    WHERE bc.rooms_total > 0 AND (NOT coalesce(v_cycle,false) OR b.organization_id=v_org)
      AND b.deleted_at IS NULL
      AND COALESCE(b.is_virtual, false) = false
      AND b.status = 'ACTIVE'
  ), resolved AS (
    SELECT
      x.*,
      CASE
        WHEN jsonb_typeof(x.building_override->'is_hot') = 'boolean'
        THEN (x.building_override->>'is_hot')::boolean
        ELSE x.vacant_rooms > 0
      END AS is_hot,
      CASE
        WHEN jsonb_typeof(x.building_override->'sla_days') = 'number' THEN
          CASE
            WHEN (x.building_override->>'sla_days')::numeric >= 1
              AND (x.building_override->>'sla_days')::numeric <= 2147483647
              AND trunc((x.building_override->>'sla_days')::numeric)
                = (x.building_override->>'sla_days')::numeric
            THEN (x.building_override->>'sla_days')::int
          END
      END AS override_sla,
      -- Số ngày tới hạn FULL của kỳ này: hạn rơi Chủ nhật / ngày lễ thì sang ngày làm kế tiếp.
      CASE
        WHEN x.last_full_date IS NULL THEN v_full_interval
        ELSE GREATEST(v_full_interval, COALESCE(
          app_private.org_next_workday_v1(v_org, x.last_full_date + v_full_interval) - x.last_full_date,
          v_full_interval))
      END AS full_days
    FROM base x
  ), classified AS (
    SELECT
      x.*,
      COALESCE(
        x.override_sla,
        CASE WHEN x.is_hot THEN v_sla_hot ELSE v_sla END
      ) AS effective_sla,
      CASE WHEN v_cycle AND v_workday AND x.d_full BETWEEN 4 AND x.full_days-1 THEN
        CASE
          WHEN EXISTS (SELECT 1 FROM app_private.full_visit_notes n WHERE n.organization_id=v_org
            AND n.actor=p_user AND n.building_id=x.building_id AND n.work_day=v_today AND n.early) THEN 'full_tomorrow'
          WHEN EXISTS (SELECT 1 FROM app_private.full_visit_notes n WHERE n.organization_id=v_org
            AND n.actor=p_user AND n.building_id=x.building_id AND n.work_day=v_today-1 AND n.early) THEN 'full_return'
          WHEN EXISTS (
            SELECT 1 FROM public.jobs j WHERE j.organization_id=v_org AND j.building_id=x.building_id
      AND NOT EXISTS(SELECT 1 FROM public.job_types wk WHERE wk.id=j.job_type_id AND wk.organization_id=j.organization_id AND wk.on_site IS FALSE) AND j.held_reason IS NULL
              AND j.assignee_id=p_user AND (
                (j.status='IN_PROGRESS' AND (j.deadline IS NULL OR public.vn_local_date(j.deadline)<=v_today))
                OR (j.status='COMPLETED' AND j.system_close_reason IS NULL
                    AND public.vn_local_date(j.completion_time)=v_today))
          ) OR EXISTS (
            SELECT 1 FROM app_private.day_plans a
            WHERE a.organization_id=v_org AND a.assignee=p_user
              AND app_private.day_due_v1(a,v_today)
              AND length(btrim(x.building_name))>0
              AND strpos(' '||regexp_replace(lower(a.title),'[^[:alnum:]]+',' ','g')||' ',
                ' '||regexp_replace(lower(btrim(x.building_name)),'[^[:alnum:]]+',' ','g')||' ')>0
              AND NOT EXISTS (SELECT 1 FROM app_private.day_actions z
                WHERE z.organization_id=v_org AND z.plan=a.id AND z.work_day=v_today AND z.state='cancelled')
          ) OR EXISTS (
            -- Ưu tiên người thực thu trên đợt V5. Tiền mặt là cơ hội ghép lịch,
            -- không cấp dấu ghé hoặc công khi thiếu GPS. Không gợi ý dựa vào chuyển khoản từ xa.
            SELECT 1 FROM public.income_expenses ie
            LEFT JOIN public.invoice_payment_collections pay ON pay.id=ie.payment_collection_id AND pay.organization_id=v_org
            LEFT JOIN public.invoices inv ON inv.id=pay.invoice_id AND inv.organization_id=v_org
            WHERE ie.organization_id=v_org AND ie.deleted_at IS NULL AND ie.reversal_of_income_expense_id IS NULL
              AND coalesce(ie.building_id,inv.building_id,(SELECT rm.building_id FROM public.rooms rm
                WHERE rm.id=coalesce(ie.room_id,inv.room_id) AND rm.organization_id=v_org))=x.building_id
              AND ie.created_at >= (v_today::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
              AND ie.created_at < ((v_today+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
              AND ((ie.payment_collection_id IS NULL AND ie.user_id=p_user AND ie.collect_geofence_status='ok')
                OR (pay.actor_id=p_user AND pay.status='ACTIVE' AND (
                  ie.collect_geofence_status='ok' OR (ie.collect_geofence_status IS DISTINCT FROM 'out_of_range'
                    AND pay.collection_date=v_today AND EXISTS (SELECT 1 FROM public.invoice_payment_tenders tender
                      WHERE tender.organization_id=v_org AND tender.collection_id=pay.id AND tender.voucher_id=ie.id
                        AND tender.payment_method='TM')))))
          ) OR EXISTS (
            SELECT 1 FROM app_private.gps_checkin_pings g WHERE g.organization_id=v_org AND g.user_id=p_user
              AND g.nearest_building_id=x.building_id AND g.nearest_distance_m<=70 AND NOT g.is_mock
              AND g.fix_status='fresh' AND public.vn_local_date(g.recorded_at)=v_today
          ) OR EXISTS (
            SELECT 1 FROM public.inspection_sessions s WHERE s.building_id=x.building_id AND s.user_id=p_user
              AND s.session_date=v_today AND s.status IN ('open','presence','quick_done')
          ) THEN 'full_bundle'
        END
      END AS paired,

      ROUND(
        LEAST(COALESCE(x.d_touch, 999), 60) * (1 + x.rooms_total / 20.0)
        + CASE WHEN x.is_hot THEN 10 ELSE 0 END
        + LEAST(5 * x.expiring, 10)
        + CASE WHEN x.open_jobs > 0 THEN 15 ELSE 0 END,
        1
      ) AS risk_score
    FROM resolved x
  ), prioritized AS (
    SELECT
      c.*,
      CASE
        WHEN c.last_full_date = v_today THEN 4
        WHEN c.last_full_date IS NULL OR c.d_full >= c.full_days THEN CASE WHEN v_workday THEN 0 ELSE 2 END
        WHEN c.paired IN ('full_bundle','full_return') THEN 1
        WHEN c.last_touch_date IS NULL OR c.d_touch >= c.effective_sla THEN CASE WHEN v_workday THEN 1 ELSE 2 END
        WHEN c.paired='full_tomorrow' THEN 3
        WHEN c.d_full >= GREATEST(c.full_days - 1, 0)
          OR c.d_touch >= GREATEST(c.effective_sla - 1, 0) THEN 2
        ELSE 3
      END AS bucket
    FROM classified c
  )
  SELECT
    p.building_id,
    p.building_name,
    p.cluster_id,
    p.latitude,
    p.longitude,
    p.street_address,
    p.ward,
    p.district,
    p.province,
    p.public_map_url,
    p.last_touch_date,
    p.last_full_date,
    p.d_touch,
    p.d_full,
    p.vacant_rooms,
    p.rooms_total,
    p.expiring,
    p.open_jobs,
    p.risk_score,
    p.bucket,
    CASE
      WHEN p.bucket=0 AND v_cycle THEN 'mandatory_full'
      WHEN p.bucket=0 THEN CASE WHEN p.last_full_date IS NULL THEN 'never_full' ELSE 'full_overdue' END
      WHEN p.paired IS NOT NULL THEN p.paired
      WHEN v_cycle AND p.d_full=p.full_days-1 AND p.bucket=2 THEN 'full_upcoming'
      WHEN p.bucket=1 THEN 'visit_due'
      WHEN p.bucket=2 THEN 'due_soon'
      WHEN p.bucket=4 THEN 'checked_today'
      ELSE 'fresh'
    END,
    p.effective_sla,
    p.full_days,
    COALESCE(p.last_full_date = v_today, false),
    p.full_by_name,
    CASE WHEN p.bucket IN (0, 1) THEN 'red' WHEN p.bucket = 2 THEN 'yellow' ELSE 'green' END,
    TRIM(BOTH ' ·' FROM CONCAT_WS(' · ',
      CASE WHEN p.last_full_date IS NULL THEN 'Chưa từng kiểm tra FULL'
           ELSE p.d_full || ' ngày chưa kiểm tra FULL' END,
      CASE WHEN p.last_touch_date IS NULL THEN 'Chưa có lần ghé được ghi nhận'
           WHEN p.last_touch_date IS DISTINCT FROM p.last_full_date
             THEN p.d_touch || ' ngày từ lần ghé gần nhất' END,
      CASE WHEN p.vacant_rooms > 0 THEN p.vacant_rooms || ' phòng đang chào khách' END,
      CASE WHEN p.expiring > 0 THEN p.expiring || ' HĐ sắp đáo hạn' END,
      CASE WHEN p.open_jobs > 0 THEN 'có việc đang mở' END
    ))
  FROM prioritized p
  ORDER BY
    p.bucket,
    CASE WHEN p.paired IN ('full_bundle','full_return') THEN 0 ELSE 1 END,
    CASE WHEN p.bucket = 0 OR p.paired IS NOT NULL THEN p.d_full ELSE p.d_touch END DESC NULLS FIRST,
    p.risk_score DESC,
    p.building_name,
    p.building_id;
END;
$function$;
CREATE OR REPLACE FUNCTION app_private.staff_day_events_v1(p_user uuid, p_date date, p_buildings uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  WITH bounds AS (
    SELECT (p_date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh') AS t0,
           ((p_date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh') AS t1
  ),
  counted AS (
    SELECT first_tick.ref_id
    FROM public.salary_attendance_day sad
    CROSS JOIN LATERAL (
      SELECT x->>'ref_id' AS ref_id
      FROM jsonb_array_elements(sad.evidence) x
      WHERE x ? 'source'
      ORDER BY (x->>'at')::timestamptz
      LIMIT 1
    ) first_tick
    WHERE sad.user_id = p_user AND sad.work_date = p_date AND sad.status = 'ticked'
  ),
  -- Phiên «có mặt» bị job đêm đổi thành `expired` mà giữ `fail_reasons`: với người xem nó vẫn là
  -- có mặt, chỉ phiên mở rồi bỏ mới là hết giờ. `complete_inspection` không ghi `ended_at` cho
  -- phiên có mặt, nên giờ xong lấy theo ảnh cuối và thời gian ở toà.
  sess AS (
    SELECT s.id, s.building_id, s.type,
           CASE WHEN s.status = 'expired' AND s.fail_reasons IS NOT NULL THEN 'presence' ELSE s.status END AS status,
           s.started_at,
           -- `ended_at` của phiên `expired` là lúc bấm hoàn tất ở ngày sau, không phải lúc rời toà.
           CASE WHEN s.status = 'expired' THEN NULL ELSE s.ended_at END AS ended_at,
           s.dwell_seconds,
           s.condition_note, s.fail_reasons, s.spawned_job_id, s.checklist,
           b.name AS building_name,
           b.latitude::double precision AS lat,
           b.longitude::double precision AS lng,
           (SELECT max(prev.session_date)
            FROM public.inspection_sessions prev
            WHERE prev.building_id = s.building_id
              AND prev.type = 'FULL'
              AND prev.status = 'passed'
              AND prev.session_date < p_date) AS prev_full_date
    FROM public.inspection_sessions s
    JOIN public.buildings b ON b.id = s.building_id
    WHERE s.user_id = p_user
      AND s.session_date = p_date
      AND s.status <> 'cancelled'
      AND s.building_id = ANY (p_buildings)
  ),
  photos AS (
    SELECT p.session_id,
           min(p.created_at) AS first_at,
           max(p.created_at) AS last_at,
           jsonb_agg(jsonb_build_object(
             'path', p.storage_path,
             'slot', p.slot,
             'label', (SELECT c->>'label'
                       FROM sess s2, jsonb_array_elements(s2.checklist) c
                       WHERE s2.id = p.session_id AND c->>'key' = p.slot
                       LIMIT 1),
             'geofence_status', p.geofence_status,
             'distance_m', p.distance_m,
             'lat', p.lat,
             'lng', p.lng
           ) ORDER BY p.created_at) AS items
    FROM public.inspection_photos p
    WHERE p.session_id IN (SELECT id FROM sess)
    GROUP BY p.session_id
  ),
  events AS (
    SELECT s.started_at AS at, 1 AS ord, jsonb_build_object(
      'kind', 'session_open',
      'at', s.started_at,
      'session_id', s.id,
      'building_id', s.building_id,
      'building_name', s.building_name,
      'lat', s.lat,
      'lng', s.lng,
      'type', s.type,
      'status', s.status,
      'prev_full_date', s.prev_full_date
    ) AS e
    FROM sess s

    UNION ALL
    SELECT ph.first_at, 2, jsonb_build_object(
      'kind', 'session_photos',
      'at', ph.first_at,
      'session_id', s.id,
      'building_id', s.building_id,
      'building_name', s.building_name,
      'lat', s.lat,
      'lng', s.lng,
      'photos', ph.items
    )
    FROM sess s
    JOIN photos ph ON ph.session_id = s.id

    UNION ALL
    SELECT finish.at, 3, jsonb_build_object(
      'kind', 'session_done',
      'at', finish.at,
      'session_id', s.id,
      'building_id', s.building_id,
      'building_name', s.building_name,
      'lat', s.lat,
      'lng', s.lng,
      'type', s.type,
      'status', s.status,
      'dwell_seconds', s.dwell_seconds,
      'condition_note', s.condition_note,
      'fail_reasons', to_jsonb(s.fail_reasons),
      'spawned_job_id', s.spawned_job_id,
      'counted', s.id::text IN (SELECT ref_id FROM counted)
    )
    FROM sess s
    LEFT JOIN photos ph ON ph.session_id = s.id
    CROSS JOIN LATERAL (
      SELECT COALESCE(
        s.ended_at,
        GREATEST(ph.last_at, s.started_at + make_interval(secs => COALESCE(s.dwell_seconds, 0)))
      ) AS at
    ) finish
    WHERE s.status IN ('passed', 'quick_done', 'presence')

    UNION ALL
    SELECT j.completion_time, 4, jsonb_build_object(
      'kind', 'job_done',
      'at', j.completion_time,
      'job_id', j.id,
      'title', j.title,
      'building_id', j.building_id,
      'building_name', b.name,
      'lat', j.completion_lat,
      'lng', j.completion_lng,
      'distance_m', round(j.completion_distance_m),
      'geofence_status', j.completion_geofence_status,
      'photo_count', GREATEST(
        CASE WHEN jsonb_typeof(j.completion_attachments) = 'array'
             THEN jsonb_array_length(j.completion_attachments) ELSE 0 END,
        CASE WHEN jsonb_typeof(j.attachments) = 'array'
             THEN jsonb_array_length(j.attachments) ELSE 0 END
      ),
      'counted', j.id::text IN (SELECT ref_id FROM counted)
    )
    FROM public.jobs j
    LEFT JOIN public.buildings b ON b.id = j.building_id
    CROSS JOIN bounds
    WHERE j.assignee_id = p_user
      AND NOT EXISTS(SELECT 1 FROM public.job_types wk WHERE wk.id=j.job_type_id AND wk.organization_id=j.organization_id AND wk.on_site IS FALSE)
      AND j.status = 'COMPLETED'
      AND j.system_close_reason IS NULL
      AND j.completion_time >= bounds.t0
      AND j.completion_time < bounds.t1
      AND (j.building_id IS NULL OR j.building_id = ANY (p_buildings))

    UNION ALL
    SELECT c.created_at, 5, jsonb_build_object(
      'kind', 'payment',
      'at', c.created_at,
      'collection_id', c.id,
      'building_id', i.building_id,
      'building_name', b.name,
      'room_name', r.name,
      'methods', (SELECT jsonb_agg(DISTINCT t.payment_method)
                  FROM public.invoice_payment_tenders t
                  WHERE t.collection_id = c.id),
      'lat', gps.collect_lat,
      'lng', gps.collect_lng,
      'distance_m', gps.collect_distance_m,
      'geofence_status', gps.collect_geofence_status
    )
    FROM public.invoice_payment_collections c
    JOIN public.invoices i ON i.id = c.invoice_id
    JOIN public.buildings b ON b.id = i.building_id
    LEFT JOIN public.rooms r ON r.id = i.room_id
    LEFT JOIN LATERAL (
      SELECT ie.collect_lat, ie.collect_lng, ie.collect_distance_m, ie.collect_geofence_status
      FROM public.invoice_payment_tenders t
      JOIN public.income_expenses ie ON ie.id = t.voucher_id
      WHERE t.collection_id = c.id
        AND ie.collect_geofence_status IS NOT NULL
      LIMIT 1
    ) gps ON true
    CROSS JOIN bounds
    WHERE c.actor_id = p_user
      AND c.status = 'ACTIVE'
      AND c.created_at >= bounds.t0
      AND c.created_at < bounds.t1
      AND i.building_id = ANY (p_buildings)
  )
  SELECT COALESCE(jsonb_agg(e ORDER BY at, ord), '[]'::jsonb) FROM events;
$function$;

CREATE OR REPLACE VIEW public.building_coverage WITH (security_invoker=true) AS
 WITH touches AS (
         SELECT j.building_id,
            vn_local_date(COALESCE(j.completion_time, j.created_at)) AS d,
            'job'::text AS src
           FROM jobs j
          WHERE j.status = 'COMPLETED'::text AND j.system_close_reason IS NULL AND NOT EXISTS(SELECT 1 FROM public.job_types wk WHERE wk.id=j.job_type_id AND wk.organization_id=j.organization_id AND wk.on_site IS FALSE) AND (jsonb_typeof(COALESCE(j.completion_attachments, '[]'::jsonb)) = 'array'::text AND jsonb_array_length(COALESCE(j.completion_attachments, '[]'::jsonb)) > 0 OR jsonb_typeof(COALESCE(j.attachments, '[]'::jsonb)) = 'array'::text AND jsonb_array_length(COALESCE(j.attachments, '[]'::jsonb)) > 0)
        UNION ALL
         SELECT s.building_id,
            s.session_date,
            'inspection'::text AS text
           FROM inspection_sessions s
          WHERE s.status = ANY (ARRAY['passed'::text, 'quick_done'::text, 'presence'::text])
        UNION ALL
         SELECT ie.building_id,
            vn_local_date(ie.created_at) AS vn_local_date,
            'payment'::text AS text
           FROM income_expenses ie
          WHERE ie.collect_geofence_status = 'ok'::text AND ie.building_id IS NOT NULL
        ), fulls AS (
         SELECT s.building_id,
            max(s.session_date) AS last_full_date
           FROM inspection_sessions s
          WHERE s.type = 'FULL'::text AND s.status = 'passed'::text
          GROUP BY s.building_id
        ), jobs30 AS (
         SELECT j.building_id,
            count(*) AS jobs_30d
           FROM jobs j
          WHERE j.status = 'COMPLETED'::text AND j.system_close_reason IS NULL AND NOT EXISTS(SELECT 1 FROM public.job_types wk WHERE wk.id=j.job_type_id AND wk.organization_id=j.organization_id AND wk.on_site IS FALSE) AND COALESCE(j.completion_time, j.created_at) >= (now() - '30 days'::interval)
          GROUP BY j.building_id
        )
 SELECT b.id AS building_id,
    b.name AS building_name,
    b.cluster_id,
    ( SELECT count(*) AS count
           FROM rooms r
          WHERE r.building_id = b.id) AS rooms_total,
    ( SELECT count(*) AS count
           FROM rooms r
          WHERE r.building_id = b.id AND r.status = 'AVAILABLE'::room_status) AS vacant_rooms,
    COALESCE(j30.jobs_30d, 0::bigint) AS jobs_30d,
    t.last_touch_date,
    f.last_full_date,
    vn_local_date(now()) - t.last_touch_date AS days_since_touch,
    vn_local_date(now()) - f.last_full_date AS days_since_full
   FROM buildings b
     LEFT JOIN ( SELECT touches.building_id,
            max(touches.d) AS last_touch_date
           FROM touches
          GROUP BY touches.building_id) t ON t.building_id = b.id
     LEFT JOIN fulls f ON f.building_id = b.id
     LEFT JOIN jobs30 j30 ON j30.building_id = b.id;
CREATE OR REPLACE FUNCTION app_private.v5_month_money_for_user_v1(p_user uuid, p_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_org UUID := app_private.v5_salary_org_of_user_v1(p_user);
  v_cfg JSONB := app_private.v5_salary_config_for_org_v1(v_org);
  v_month DATE := date_trunc('month', p_month)::date;
  v_n INT; v_rate NUMERIC; v_ticked INT;
  v_budget NUMERIC := (v_cfg->'attendance_v5'->>'budget')::numeric;
  v_sbudget NUMERIC := (v_cfg->'streak_v5'->>'budget')::numeric;
  v_soft JSONB := v_cfg->'attendance_v5'->'soft_floor';
  v_attend NUMERIC; v_streak NUMERIC; v_banked JSONB;
BEGIN
  -- Tổ chức chưa seed v5 thì KHÔNG có bộ luật để tính. Trả khung số 0 kèm
  -- `configured=false` thay vì để NULL lan qua mọi phép cộng — NULL ở đây là
  -- cách "mất trắng lương" im lặng (xem chú thích resolveSalaryEngine trong
  -- src/lib/managerSalary.ts). Trước bản vá này trường hợp đó không tồn tại vì
  -- mọi tổ chức đều mượn cấu hình của công ty thật; chính điều đó là lỗ hổng.
  IF v_cfg IS NULL THEN
    RETURN jsonb_build_object(
      'month', v_month, 'n_chuan', 0, 'day_rate', 0,
      'ticked_days', 0,
      'attend_amount', 0, 'attend_budget', 0,
      'streak_amount', 0, 'streak_budget', 0,
      'banked', '[]'::jsonb,
      'total', 0,
      'configured', false
    );
  END IF;

  v_n := app_private.v5_n_chuan_for_org_v1(v_month, p_user, v_org);
  v_rate := CASE WHEN v_n > 0 THEN v_budget / v_n ELSE 0 END;
  SELECT COUNT(*) INTO v_ticked FROM public.salary_attendance_day
  WHERE user_id = p_user AND status = 'ticked'
    AND work_date >= v_month AND work_date < (v_month + INTERVAL '1 month')::date;
  v_attend := ROUND(v_rate * LEAST(v_ticked, v_n));
  IF COALESCE((v_soft->>'enabled')::boolean, false) AND v_ticked >= (v_soft->>'at_days')::int THEN
    v_attend := GREATEST(v_attend, (v_soft->>'amount')::numeric);
  END IF;
  v_attend := LEAST(v_attend, v_budget);
     IF app_private.work_is_live_v1(p_user,v_month) THEN v_attend:=(app_private.work_pay_v1(p_user,v_month,false)->>'amount')::numeric; END IF;
  SELECT COALESCE(milestones_banked, '[]'::jsonb) INTO v_banked
  FROM public.salary_streak_state WHERE user_id = p_user AND period_month = v_month;
  v_banked := COALESCE(v_banked, '[]'::jsonb);
  SELECT COALESCE(SUM((b->>'delta')::numeric), 0) INTO v_streak FROM jsonb_array_elements(v_banked) b;
  v_streak := LEAST(v_streak, v_sbudget);
  RETURN jsonb_build_object(
    'month', v_month, 'n_chuan', v_n, 'day_rate', ROUND(v_rate),
    'ticked_days', v_ticked,
    'attend_amount', v_attend, 'attend_budget', v_budget,
    'streak_amount', v_streak, 'streak_budget', v_sbudget,
    'banked', v_banked,
    'total', v_attend + v_streak,
    'configured', true
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_my_day_summary()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_today DATE := public.vn_local_date(now());
  v_month DATE := date_trunc('month', v_today)::date;
  v_cfg JSONB := public.get_salary_v5_config();
  v_bank_from DATE := COALESCE((v_cfg->'system_v5'->>'shield_bank_from')::date, DATE '2026-09-01');
  v_sad public.salary_attendance_day;
  v_streak JSONB;
  v_n INT; v_rate NUMERIC; v_ticked INT;
  v_pending JSONB;
  v_leave_rate INT := COALESCE((v_cfg->'attendance_v5'->>'paid_leave_days_per_month')::int, 1);
  v_quota INT; v_used INT;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Chưa đăng nhập'; END IF;

  SELECT * INTO v_sad FROM public.salary_attendance_day WHERE user_id = v_uid AND work_date = v_today;
  v_streak := public.v5_recompute_streak(v_uid, v_month); -- lazy-touch: luon tuoi khi mo man

  v_n := public.v5_n_chuan(v_month, v_uid);
  v_rate := CASE WHEN v_n > 0 THEN (v_cfg->'attendance_v5'->>'budget')::numeric / v_n ELSE 0 END;
  SELECT COUNT(*) INTO v_ticked FROM public.salary_attendance_day
  WHERE user_id = v_uid AND status = 'ticked' AND work_date >= v_month AND work_date < (v_month + INTERVAL '1 month')::date;

  -- cac toa dang no check-sau-thu-tien hom nay
  SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('building_id', e->>'building_id',
           'building_name', (SELECT name FROM public.buildings b WHERE b.id = (e->>'building_id')::uuid))), '[]'::jsonb)
    INTO v_pending
  FROM public.salary_attendance_day sad, jsonb_array_elements(sad.evidence) e
  WHERE sad.user_id = v_uid AND sad.work_date = v_today AND sad.status = 'pending_check'
    AND e->>'kind' = 'pending_check';

  IF v_today >= v_bank_from THEN
    -- V5.1: phep tich luy theo NAM — so du = LEAST(12, so-thang-da-troi × rate) − da dung trong nam
    v_quota := LEAST(12, EXTRACT(month FROM v_today)::int * v_leave_rate);
    SELECT COUNT(*) INTO v_used FROM public.salary_attendance_day
    WHERE user_id = v_uid AND status IN ('leave_approved','pending_leave')
      AND work_date >= date_trunc('year', v_today)::date
      AND work_date < (date_trunc('year', v_today) + INTERVAL '1 year')::date;
  ELSE
    v_quota := v_leave_rate;
    SELECT COUNT(*) INTO v_used FROM public.salary_attendance_day
    WHERE user_id = v_uid AND status IN ('leave_approved','pending_leave')
      AND work_date >= v_month AND work_date < (v_month + INTERVAL '1 month')::date;
  END IF;

  RETURN jsonb_build_object(
    'today', jsonb_build_object('date', v_today, 'status', COALESCE(v_sad.status, 'pending'),
                                'tick_source', v_sad.tick_source),
    'attend', jsonb_build_object('n_chuan', v_n, 'day_rate', ROUND(v_rate),
                                 'ticked_days', v_ticked,
                                 'tam_tinh', CASE WHEN app_private.work_is_live_v1(v_uid,v_month) THEN (app_private.work_pay_v1(v_uid,v_month,false)->>'amount')::numeric ELSE ROUND(v_rate * LEAST(v_ticked, v_n)) END,
                                 'budget', (v_cfg->'attendance_v5'->>'budget')::numeric),
    'streak', v_streak,
    'pending_checks', v_pending,
    'leave', jsonb_build_object('quota', v_quota, 'used', v_used, 'left', GREATEST(v_quota - v_used, 0)),
    'stage', v_cfg->'system_v5'->>'stage',
    'as_of', now()
  );
END; $function$;
CREATE OR REPLACE FUNCTION public.v5_tick_attendance(p_user uuid, p_date date, p_source text, p_ref uuid, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_cfg JSONB;
  v_month DATE := date_trunc('month', p_date)::date;
  v_already BOOLEAN := false;
  v_n INT;
  v_rate NUMERIC;
  v_ticked INT;
  v_streak JSONB;
BEGIN
  IF p_source NOT IN ('JOB','FULL','PAYMENT','MANUAL_DEVICE_ISSUE') THEN
    RAISE EXCEPTION 'tick_source không hợp lệ: %', p_source;
  END IF;
  -- Clamp ngày (20260720190000): ngày công không được ở tương lai, và không
  -- được ghi vào kỳ lương đã chốt (snapshot đã đóng băng → sẽ lệch sổ).
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'Ngày chấm công không được rỗng.';
  END IF;
  IF p_date > public.vn_local_date(now()) THEN
    RAISE EXCEPTION 'Không thể chấm công cho ngày tương lai (%).', p_date;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.salary_monthly sm
    WHERE sm.staff_id = p_user AND sm.period_month = v_month AND sm.locked_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Kỳ lương % đã chốt — không thể thêm ngày công.', to_char(v_month, 'MM/YYYY');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('v5_tick' || p_user::text || p_date::text));

  INSERT INTO public.salary_attendance_day (user_id, work_date, status, tick_source, evidence)
  VALUES (p_user, p_date, 'ticked', p_source,
          jsonb_build_array(jsonb_build_object('at', now(), 'source', p_source, 'ref_id', p_ref, 'note', p_note)))
  ON CONFLICT (user_id, work_date) DO UPDATE SET
    -- ngày đã ticked: chỉ append evidence (binary — không double);
    -- pending*/neutral → nâng thành ticked; voided/flagged/expired/leave_approved GIỮ NGUYÊN (xử qua đường riêng)
    status = CASE WHEN salary_attendance_day.status IN ('pending','pending_check','pending_leave','neutral')
                  THEN 'ticked' ELSE salary_attendance_day.status END,
    tick_source = CASE WHEN salary_attendance_day.status IN ('pending','pending_check','pending_leave','neutral')
                       THEN p_source ELSE salary_attendance_day.tick_source END,
    evidence = salary_attendance_day.evidence ||
               jsonb_build_array(jsonb_build_object('at', now(), 'source', p_source, 'ref_id', p_ref, 'note', p_note)),
    updated_at = now();

  SELECT status <> 'ticked' OR tick_source <> p_source INTO v_already
  FROM public.salary_attendance_day WHERE user_id = p_user AND work_date = p_date;

  -- gỡ thông báo treo pending_check của ngày này (nếu có) khi đã tick
  UPDATE public.notifications SET status = 'READ'
  WHERE user_id = p_user AND (metadata->>'v5') = 'pending_check' AND (metadata->>'date') = p_date::text
    AND status <> 'READ';

  -- cập nhật chuỗi (recompute từ SAD — nguồn sự thật duy nhất)
  v_streak := public.v5_recompute_streak(p_user, v_month);

  v_cfg := public.get_salary_v5_config();
  v_n := public.v5_n_chuan(v_month, p_user);
  v_rate := CASE WHEN v_n > 0 THEN (v_cfg->'attendance_v5'->>'budget')::numeric / v_n ELSE 0 END;
  SELECT COUNT(*) INTO v_ticked FROM public.salary_attendance_day
  WHERE user_id = p_user AND status = 'ticked'
    AND work_date >= v_month AND work_date < (v_month + INTERVAL '1 month')::date;

  RETURN jsonb_build_object(
    'ticked', true,
    'already_ticked_today', (SELECT status = 'ticked' FROM public.salary_attendance_day
                             WHERE user_id = p_user AND work_date = p_date) AND v_ticked > 0,
    'work_date', p_date, 'source', p_source,
    'n_chuan', v_n, 'day_rate', ROUND(v_rate), 'ticked_days', v_ticked,
    'attend_tam_tinh', CASE WHEN app_private.work_is_live_v1(p_user,v_month) THEN (app_private.work_pay_v1(p_user,v_month,false)->>'amount')::numeric ELSE ROUND(v_rate * LEAST(v_ticked, v_n)) END,
    'streak', v_streak
  );
EXCEPTION WHEN OTHERS THEN
  INSERT INTO public.salary_award_errors(staff_id, fn_name, source_id, error_text, payload)
  VALUES (p_user, 'v5_tick_attendance', p_ref, SQLERRM,
          jsonb_build_object('date', p_date, 'source', p_source));
  RAISE;
END; $function$;
CREATE OR REPLACE FUNCTION public.v5_recompute_streak(p_user uuid, p_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_cfg JSONB := public.get_salary_v5_config();
  v_bank_from DATE := COALESCE((v_cfg->'system_v5'->>'shield_bank_from')::date, DATE '2026-09-01');
  v_today DATE := public.vn_local_date(now());
  v_start DATE := date_trunc('month', p_month)::date;
  v_month_end DATE := (v_start + INTERVAL '1 month')::date - 1;
  v_end DATE := LEAST(v_month_end, v_today);
  v_reset DATE;
  v_free_cap INT := COALESCE((v_cfg->'streak_v5'->>'shields_free')::int, 1);
  v_sun_pt NUMERIC := COALESCE((v_cfg->'streak_v5'->>'sunday_point')::numeric, 0.5);
  v_bank JSONB; v_perfect INT; v_sunday NUMERIC;
  v_free INT; v_cur INT := 0; v_best INT := 0; v_breaks INT := 0;
  v_d DATE; v_status TEXT; v_is_workday BOOLEAN;
  v_owner UUID := (SELECT user_id FROM public.super_admins ORDER BY created_at LIMIT 1);
  v_n INT; v_miles JSONB;
  v_banked JSONB := '[]'::jsonb; v_prev_banked JSONB;
  v_last_active DATE; v_milestone JSONB; i INT; v_at INT;
  -- Org của nhân viên: membership duy-nhất-một-org (ACTIVE), rơi về profiles.
  -- User đa-tổ-chức không suy được thì để NULL — đoán bừa tệ hơn để trống.
  v_org UUID := COALESCE(
    (SELECT CASE WHEN count(DISTINCT m.organization_id) = 1
                 THEN min(m.organization_id::text)::uuid END
       FROM public.organization_memberships m
      WHERE m.user_id = p_user AND m.status = 'ACTIVE'),
    (SELECT p.organization_id FROM public.profiles p WHERE p.id = p_user));
BEGIN
  IF v_start < v_bank_from THEN
    RETURN public.v5_recompute_streak_legacy(p_user, p_month);
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('v5_sss' || p_user::text || v_start::text));
  SELECT milestones_banked, reset_from_date INTO v_prev_banked, v_reset
  FROM public.salary_streak_state WHERE user_id = p_user AND period_month = v_start;
  v_prev_banked := COALESCE(v_prev_banked, '[]'::jsonb);

  v_bank := public.v5_shield_bank(p_user, v_start);
  v_perfect := (v_bank->>'perfect')::int;
  v_sunday := (v_bank->>'sunday')::numeric;
  v_free := v_free_cap;

  v_n := public.v5_n_chuan(v_start, p_user);
  v_miles := public.public_v5_effective_milestones(
    COALESCE(v_cfg->'streak_v5'->'milestones', '[4,8,13,18,23,"n_top"]'::jsonb),
    COALESCE(v_cfg->'streak_v5'->'deltas', '[300000,400000,500000,500000,400000,400000]'::jsonb), v_n);

  v_d := v_start;
  WHILE v_d <= v_end LOOP
    IF v_reset IS NOT NULL AND v_d < v_reset THEN
      v_cur := 0; v_d := v_d + 1; CONTINUE;
    END IF;
    v_is_workday := EXTRACT(dow FROM v_d) <> 0
      AND NOT EXISTS (SELECT 1 FROM public.salary_holidays h WHERE h.user_id = v_owner AND h.holiday_date = v_d);
    SELECT status INTO v_status FROM public.salary_attendance_day
      WHERE user_id = p_user AND work_date = v_d;
    IF v_d>=DATE '2027-03-01' THEN
      CASE app_private.work_streak_v1(p_user,v_d)
        WHEN 'break' THEN v_cur:=0; v_breaks:=v_breaks+1; v_d:=v_d+1; CONTINUE;
        WHEN 'pause' THEN v_d:=v_d+1; CONTINUE;
        ELSE NULL;
      END CASE;
    END IF;
    IF EXTRACT(dow FROM v_d) = 0 AND v_status = 'ticked' THEN
      v_sunday := v_sunday + v_sun_pt;   -- diem CN tich ngay khi xay ra (dung duoc trong thang)
    END IF;
    IF NOT v_is_workday OR v_status IN ('leave_approved','pending_leave') THEN
      NULL; -- bac cau: CN / le / phep (ke ca phep dang cho)
    ELSIF v_status = 'ticked' THEN
      v_cur := v_cur + 1; v_best := GREATEST(v_best, v_cur);
      v_last_active := v_d;
    ELSIF v_d < v_today THEN
      v_breaks := v_breaks + 1;
      IF v_free > 0 THEN v_free := v_free - 1;             -- lop 1: mien phi (1/thang)
      ELSIF v_perfect > 0 THEN v_perfect := v_perfect - 1; -- lop 2: thang-hoan-hao
      ELSIF v_sunday >= 1 THEN v_sunday := v_sunday - 1;   -- lop 3: diem CN (1 ngay = 1.0)
      ELSE v_cur := 0; END IF;                             -- het 3 lop → dut
    END IF;
    v_d := v_d + 1;
  END LOOP;

  FOR i IN 0 .. jsonb_array_length(v_miles) - 1 LOOP
    v_milestone := v_miles->i;
    v_at := COALESCE((v_milestone->>'at')::int, (v_milestone->>'milestone')::int);
    IF v_at <= v_best THEN
      v_banked := v_banked || jsonb_build_array(jsonb_build_object(
        'milestone', v_at, 'delta', (v_milestone->>'delta')::numeric,
        'top', (v_milestone->>'milestone') = 'n_top',
        'banked_at', COALESCE((SELECT (b->>'banked_at') FROM jsonb_array_elements(v_prev_banked) b
                               WHERE (b->>'milestone') = v_at::text LIMIT 1), now()::text)));
    END IF;
  END LOOP;

  INSERT INTO public.salary_streak_state AS s
    (user_id, period_month, current_streak, best_streak, milestones_banked, breaks_no_leave,
     shields_free_left, shields_reserve, shields_reserve_used, sim_cap2,
     shields_perfect, sunday_points, last_active_date, reset_from_date, updated_at, organization_id)
  VALUES (p_user, v_start, v_cur, v_best, v_banked, v_breaks,
          v_free, 0, 0, '{}'::jsonb,
          v_perfect, v_sunday, v_last_active, v_reset, now(), v_org)
  ON CONFLICT (user_id, period_month) DO UPDATE SET
    current_streak = EXCLUDED.current_streak, best_streak = EXCLUDED.best_streak,
    milestones_banked = EXCLUDED.milestones_banked, breaks_no_leave = EXCLUDED.breaks_no_leave,
    shields_free_left = EXCLUDED.shields_free_left,
    shields_perfect = EXCLUDED.shields_perfect, sunday_points = EXCLUDED.sunday_points,
    sim_cap2 = EXCLUDED.sim_cap2, last_active_date = EXCLUDED.last_active_date, updated_at = now(),
    organization_id = COALESCE(s.organization_id, EXCLUDED.organization_id);

  RETURN jsonb_build_object(
    'current', v_cur, 'best', v_best, 'breaks_no_leave', v_breaks,
    'shields_free_left', v_free,
    'shields_perfect_left', v_perfect,
    'sunday_points_left', v_sunday,
    'shields_reserve_left', v_perfect, -- tuong thich UI cu trong luc deploy
    'banked', v_banked,
    'next', (SELECT jsonb_build_object(
               'milestone', COALESCE((mm->>'at')::int,(mm->>'milestone')::int),
               'delta', (mm->>'delta')::numeric,
               'days_to_go', COALESCE((mm->>'at')::int,(mm->>'milestone')::int) - v_cur)
             FROM jsonb_array_elements(v_miles) mm
             WHERE COALESCE((mm->>'at')::int,(mm->>'milestone')::int) > v_best
             ORDER BY COALESCE((mm->>'at')::int,(mm->>'milestone')::int) LIMIT 1)
  );
END; $function$;
CREATE OR REPLACE FUNCTION public.v5_shield_bank(p_user uuid, p_upto date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_cfg JSONB := public.get_salary_v5_config();
  v_from DATE := COALESCE((v_cfg->'system_v5'->>'shield_bank_from')::date, DATE '2026-09-01');
  v_cap INT := COALESCE((v_cfg->'streak_v5'->>'perfect_shield_cap')::int, 3);
  v_sun NUMERIC := COALESCE((v_cfg->'streak_v5'->>'sunday_point')::numeric, 0.5);
  v_free_cap INT := COALESCE((v_cfg->'streak_v5'->>'shields_free')::int, 1);
  v_today DATE := public.vn_local_date(now());
  v_owner UUID := (SELECT user_id FROM public.super_admins ORDER BY created_at LIMIT 1);
  v_perfect INT := COALESCE((SELECT perfect_seed FROM public.salary_shield_seed WHERE user_id = p_user), 0);
  v_sunday NUMERIC := 0;
  v_m DATE; v_d DATE; v_mend DATE; v_reset DATE;
  v_free INT; v_miss INT; v_leave INT;
  v_status TEXT; v_is_workday BOOLEAN;
BEGIN
  v_m := v_from;
  WHILE v_m < date_trunc('month', p_upto)::date LOOP
    v_mend := (v_m + INTERVAL '1 month')::date - 1;
    SELECT reset_from_date INTO v_reset FROM public.salary_streak_state
      WHERE user_id = p_user AND period_month = v_m;
    v_free := v_free_cap; v_miss := 0; v_leave := 0;
    v_d := v_m;
    WHILE v_d <= LEAST(v_mend, v_today) LOOP
      IF v_reset IS NOT NULL AND v_d < v_reset THEN v_d := v_d + 1; CONTINUE; END IF;
      v_is_workday := EXTRACT(dow FROM v_d) <> 0
        AND NOT EXISTS (SELECT 1 FROM public.salary_holidays h WHERE h.user_id = v_owner AND h.holiday_date = v_d);
      SELECT status INTO v_status FROM public.salary_attendance_day
        WHERE user_id = p_user AND work_date = v_d;
      IF v_d>=DATE '2027-03-01' THEN
      CASE app_private.work_streak_v1(p_user,v_d)
        WHEN 'break' THEN v_miss:=v_miss+1; v_d:=v_d+1; CONTINUE;
        WHEN 'pause' THEN v_d:=v_d+1; CONTINUE;
        ELSE NULL;
      END CASE;
    END IF;
    IF EXTRACT(dow FROM v_d) = 0 AND v_status = 'ticked' THEN
        v_sunday := v_sunday + v_sun;                    -- diem CN, tich theo thoi gian thuc
      ELSIF v_is_workday AND v_status IN ('leave_approved','pending_leave') THEN
        v_leave := v_leave + 1;                          -- phep: trung tinh, nhung mat suat lop 2
      ELSIF v_is_workday AND v_status = 'ticked' THEN
        NULL;
      ELSIF v_is_workday AND v_d < v_today THEN
        v_miss := v_miss + 1;                            -- lo → tieu free → perfect → sunday
        IF v_free > 0 THEN v_free := v_free - 1;
        ELSIF v_perfect > 0 THEN v_perfect := v_perfect - 1;
        ELSIF v_sunday >= 1 THEN v_sunday := v_sunday - 1;
        END IF;                                          -- het sach: chuoi thang do dut (bank khong am)
      END IF;
      v_d := v_d + 1;
    END LOOP;
    IF v_mend < v_today AND v_miss = 0 AND v_leave = 0 THEN
      v_perfect := LEAST(v_cap, v_perfect + 1);          -- thang hoan hao 100%
    END IF;
    v_m := (v_m + INTERVAL '1 month')::date;
  END LOOP;
  RETURN jsonb_build_object('perfect', v_perfect, 'sunday', v_sunday);
END; $function$;

ALTER TABLE app_private.work_ai_queue DROP CONSTRAINT IF EXISTS work_ai_queue_kind_check;
ALTER TABLE app_private.work_ai_queue ADD CONSTRAINT work_ai_queue_kind_check CHECK(kind IN ('photo','day','zalo','reason'));
CREATE OR REPLACE FUNCTION app_private.work_queue_reasons_v1()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 INSERT INTO app_private.work_ai_queue(org,actor,kind,work_day,ref)
 SELECT c.organization_id,c.actor_id,'reason',(c.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,c.id
  FROM public.job_deadline_changes c WHERE c.kind='POSTPONE' AND c.status IN ('APPLIED','PENDING_OWNER')
   AND c.actor_id IS NOT NULL AND c.owner_decision IS NULL AND c.ai_verdict IS NULL AND c.created_at>now()-interval '14 days'
   AND app_private.org_work_flag_v1(c.organization_id,'ai_review')
   AND app_private.org_active_member_v1(c.organization_id,c.actor_id)
 ON CONFLICT(org,kind,ref,work_day) DO NOTHING;
END $fn$;
CREATE OR REPLACE FUNCTION app_private.work_ai_eligible_v1(q app_private.work_ai_queue)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 SELECT CASE WHEN q.kind='reason' THEN app_private.org_active_member_v1(q.org,q.actor)
 AND app_private.org_work_flag_v1(q.org,'ai_review') AND EXISTS(SELECT 1 FROM public.job_deadline_changes c WHERE c.organization_id=q.org
  AND c.id=q.ref AND c.kind='POSTPONE' AND c.status IN ('APPLIED','PENDING_OWNER') AND c.actor_id=q.actor AND c.owner_decision IS NULL AND c.ai_verdict IS NULL)
 ELSE coalesce(app_private.org_active_member_v1(q.org,q.actor) AND EXISTS(
    SELECT 1 FROM app_private.work_ai_settings s WHERE s.org=q.org AND
     CASE q.kind WHEN 'day' THEN s.timeline WHEN 'photo' THEN s.photos
      WHEN 'zalo' THEN s.zalo AND EXISTS(SELECT 1 FROM app_private.work_ai_accounts a
        JOIN public.zalo_accounts z ON z.id=a.account AND z.organization_id=a.org
        WHERE a.account=q.account AND a.org=q.org AND a.manager=q.actor AND a.binding=q.binding)
      ELSE false END),false) END
$function$;
CREATE OR REPLACE FUNCTION app_private.work_ai_tick_v1()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
 local_now timestamp:=now() AT TIME ZONE 'Asia/Ho_Chi_Minh'; cfg record; ticket uuid; n int;
BEGIN
 IF to_regclass('test_env.danh_dau') IS NOT NULL OR NOT pg_try_advisory_xact_lock(hashtextextended('work_ai_tick',0)) THEN RETURN; END IF;
 IF extract(minute FROM local_now)::int % 15=0 THEN
   PERFORM app_private.work_queue_reasons_v1();
 END IF;
 IF NOT EXISTS(SELECT 1 FROM app_private.work_ai_settings WHERE timeline OR photos OR zalo)
   AND NOT EXISTS(SELECT 1 FROM app_private.work_ai_queue WHERE kind='reason' AND state IN ('pending','running')) THEN RETURN; END IF;
 DELETE FROM app_private.work_ai_dispatch WHERE expires<=now();
 UPDATE app_private.work_ai_queue SET state='failed',lease=NULL WHERE state='running' AND attempts>=4 AND available_at<=now();
 IF extract(minute FROM local_now)::int % 15 = 0 THEN
   FOR cfg IN SELECT * FROM app_private.work_ai_settings WHERE timeline OR photos OR zalo LOOP
     BEGIN
       IF cfg.photos THEN PERFORM app_private.work_ai_enqueue_v1(cfg.org,local_now::date,'photo'); END IF;
       IF local_now::time>=time '01:00' AND local_now::time<time '06:00' THEN
         PERFORM app_private.work_ai_enqueue_v1(cfg.org,local_now::date-1,'night');
       END IF;
     EXCEPTION WHEN OTHERS THEN
       PERFORM app_private.job_autogen_log_error_v1(cfg.org,'WORK_AI',now(),SQLSTATE,'Lỗi xếp hàng đánh giá',NULL);
     END;
   END LOOP;
 END IF;
 SELECT count(*) INTO n FROM (SELECT 1 FROM app_private.work_ai_queue x
   WHERE x.state IN ('pending','running') AND x.available_at<=now() AND x.attempts<4
     AND app_private.work_ai_eligible_v1(x)
     AND (SELECT count(*) FROM public.ai_usage_logs l WHERE l.organization_id=x.org AND l.feature='work_ai_'||x.kind
       AND l.created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
        < CASE x.kind WHEN 'photo' THEN 200 WHEN 'day' THEN 60 ELSE 240 END LIMIT 3) ready;
 FOR i IN 1..n LOOP
   INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '90 seconds') RETURNING nonce INTO ticket;
   PERFORM net.http_post(url:='https://tryymsxyyckgbrmmvozx.supabase.co/functions/v1/ai-review-worker',
     headers:=jsonb_build_object('Content-Type','application/json','x-work-dispatch',ticket::text),
     body:='{}'::jsonb,timeout_milliseconds:=60000);
 END LOOP;
END $function$;
CREATE OR REPLACE FUNCTION public.work_ai_claim_v1(p_nonce uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
 q app_private.work_ai_queue%ROWTYPE; payload jsonb; token uuid:=gen_random_uuid(); jobs jsonb;
BEGIN
 DELETE FROM app_private.work_ai_dispatch WHERE nonce=p_nonce AND expires>now();
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT x.* INTO q FROM app_private.work_ai_queue x
 WHERE x.state IN ('pending','running') AND x.available_at<=now() AND x.attempts<4
  AND app_private.work_ai_eligible_v1(x)
  AND (SELECT count(*) FROM public.ai_usage_logs l WHERE l.organization_id=x.org AND l.feature='work_ai_'||x.kind
       AND l.created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
        < CASE x.kind WHEN 'photo' THEN 200 WHEN 'day' THEN 60 ELSE 240 END
 ORDER BY x.attempts,x.queued_at,x.id LIMIT 1 FOR UPDATE OF x SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF q.kind='reason' THEN
   SELECT jsonb_build_object('reason',c.reason_text,'group',c.reason_group,'number',c.seq,'urgent',j.priority='URGENT',
     'delay_days',public.vn_local_date(c.new_deadline)-public.vn_local_date(c.old_deadline))
    INTO payload FROM public.job_deadline_changes c JOIN public.jobs j ON j.organization_id=q.org AND j.id=c.job_id
    WHERE c.id=q.ref AND c.organization_id=q.org AND c.actor_id=q.actor AND c.owner_decision IS NULL;
 ELSIF q.kind='day' THEN
   payload:=app_private.work_ai_day_v1(q.org,q.actor,q.work_day);
 ELSIF q.kind='photo' THEN
   SELECT jsonb_build_object('path',p.storage_path,'user',s.user_id,'session',s.id,'area',p.slot) INTO payload
    FROM public.inspection_photos p JOIN public.inspection_sessions s ON s.id=p.session_id AND s.organization_id=p.organization_id
    WHERE p.id=q.ref AND p.organization_id=q.org AND s.user_id=q.actor AND s.type='FULL' AND s.status='passed'
      AND s.building_id=q.building AND p.slot=q.area;
 ELSE
   SELECT jsonb_agg(jsonb_build_object('i',array_position(q.source_ids,m.id),'thread',t.thread_no,
       'side',m.direction,'time',to_char(m.sent_at AT TIME ZONE 'Asia/Ho_Chi_Minh','HH24:MI'),'body',m.body)
       ORDER BY m.conversation_id,m.sent_at,m.id) INTO payload
   FROM public.zalo_messages m JOIN (
     SELECT id,dense_rank() OVER (ORDER BY conversation_id) thread_no FROM public.zalo_messages
     WHERE organization_id=q.org AND account_id=q.account AND id=ANY(q.source_ids)
   ) t ON t.id=m.id JOIN public.zalo_conversations c ON c.id=m.conversation_id AND c.account_id=m.account_id AND c.organization_id=m.organization_id
    WHERE m.organization_id=q.org AND m.account_id=q.account AND m.hidden_at IS NULL AND m.msg_type='text'
      AND coalesce(m.status,'') NOT IN ('failed','deleted','recalled','revoked');
   SELECT coalesce(jsonb_agg(j.title),'[]'::jsonb) INTO jobs FROM
     (SELECT title FROM public.jobs WHERE organization_id=q.org AND assignee_id=q.actor AND system_close_reason IS NULL
       AND (status='IN_PROGRESS' OR completion_time>now()-interval '7 days') ORDER BY created_at DESC LIMIT 100) j;
   IF payload IS NOT NULL THEN payload:=jsonb_build_object('messages',payload,'existing',jobs); END IF;
 END IF;
 IF payload IS NULL THEN
   UPDATE app_private.work_ai_queue SET state='cancelled',lease=NULL WHERE id=q.id;
   RETURN NULL;
 END IF;
 UPDATE app_private.work_ai_queue SET state='running',lease=token,attempts=attempts+1,
    available_at=now()+interval '3 minutes',metrics=CASE WHEN q.kind='day' THEN payload END WHERE id=q.id;
 RETURN jsonb_build_object('id',q.id,'lease',token,'kind',q.kind,'input',payload);
END $function$;
CREATE OR REPLACE FUNCTION public.work_ai_finish_v1(p_id uuid, p_lease uuid, p_reply jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
 q app_private.work_ai_queue%ROWTYPE; res jsonb:=p_reply->'result'; d jsonb; src uuid; t text; answer jsonb;
 ok boolean:=false; m text:=left(coalesce(p_reply->>'model','unavailable'),180); why text;
BEGIN
 SELECT * INTO q FROM app_private.work_ai_queue WHERE id=p_id AND state='running' AND lease=p_lease AND available_at>now() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT app_private.work_ai_eligible_v1(q) THEN
   UPDATE app_private.work_ai_queue SET state='cancelled',lease=NULL WHERE id=p_id;
   RETURN false;
 END IF;
 IF q.kind='zalo' AND jsonb_typeof(res->'items')='array' AND jsonb_array_length(res->'items')<=50 THEN
   -- Một quản lý có thể có nhiều nick. So trùng trong cùng giao dịch giữa các lô đó.
   PERFORM pg_advisory_xact_lock(hashtextextended('ai_suggest:'||q.org||':'||q.actor,0));
   FOR d IN SELECT value FROM jsonb_array_elements(res->'items') LOOP
     IF coalesce(d->>'i','') !~ '^[1-9][0-9]?$' THEN CONTINUE; END IF;
     src:=q.source_ids[(d->>'i')::int]; t:=left(btrim(d->>'title'),160); why:=left(btrim(d->>'why'),240);
     IF src IS NULL OR coalesce(length(t),0)<3 OR coalesce(length(why),0)<2 THEN CONTINUE; END IF;
     IF NOT EXISTS(SELECT 1 FROM public.zalo_messages WHERE id=src AND account_id=q.account AND organization_id=q.org
         AND hidden_at IS NULL AND coalesce(status,'') NOT IN ('failed','deleted','recalled','revoked')) THEN CONTINUE; END IF;
     IF EXISTS (SELECT 1 FROM public.jobs WHERE organization_id=q.org AND assignee_id=q.actor
       AND (status='IN_PROGRESS' OR completion_time>now()-interval '7 days') AND lower(btrim(title))=lower(t))
       OR EXISTS(SELECT 1 FROM app_private.work_ai_suggestions WHERE org=q.org AND actor=q.actor AND lower(title)=lower(t)
          AND (state='new' OR created_at>now()-interval '7 days')) THEN CONTINUE; END IF;
     INSERT INTO app_private.work_ai_suggestions(queued,org,actor,account,binding,source,title,reason)
      VALUES(q.id,q.org,q.actor,q.account,q.binding,src,t,why) ON CONFLICT DO NOTHING;
   END LOOP;
   answer:=jsonb_build_object('count',(SELECT count(*) FROM app_private.work_ai_suggestions WHERE queued=p_id));
   ok:=true;
 ELSIF q.kind='reason' AND res->>'verdict' IN ('hop_ly','can_xem','khong_hop_ly') AND length(btrim(res->>'note')) BETWEEN 3 AND 900 THEN
   UPDATE public.job_deadline_changes SET ai_verdict=res->>'verdict',ai_note=res->>'note',ai_at=now(),ai_model=m,ai_prompt_version='work-reason-v1'
    WHERE id=q.ref AND organization_id=q.org AND actor_id=q.actor AND owner_decision IS NULL AND ai_verdict IS NULL
     AND status IN ('APPLIED','PENDING_OWNER');
   ok:=FOUND;
   answer:=jsonb_build_object('verdict',res->>'verdict');
 ELSIF q.kind IN ('photo','day') AND length(btrim(res->>'note')) BETWEEN 3 AND 900 AND
    ((q.kind='day' AND res->>'verdict' IN ('on_track','attention','insufficient'))
      OR (q.kind='photo' AND res->>'verdict' IN ('pass','redo','unclear'))) THEN
   answer:=jsonb_build_object('verdict',res->>'verdict','note',res->>'note','action',left(res->>'action',240));
   ok:=true;
 END IF;
 INSERT INTO public.ai_usage_logs(organization_id,user_id,provider,model,feature,status,prompt_tokens,completion_tokens,latency_ms)
 VALUES(q.org,q.actor,left(coalesce(p_reply->>'provider','unavailable'),50),m,'work_ai_'||q.kind,
   CASE WHEN ok THEN 'ok' ELSE 'upstream_error' END,coalesce((p_reply->>'prompt')::int,0),coalesce((p_reply->>'completion')::int,0),coalesce((p_reply->>'ms')::int,0));
 UPDATE app_private.work_ai_queue SET state=CASE WHEN ok THEN 'done' WHEN attempts>=4 THEN 'failed' ELSE 'pending' END,
   result=answer,model=m,reviewed_at=CASE WHEN ok THEN now() END,lease=NULL,
   available_at=now()+(interval '5 minutes'*attempts) WHERE id=p_id;
 RETURN ok;
END $function$;
CREATE OR REPLACE FUNCTION public.work_ai_board_v1(p_org uuid, p_day date, p_days integer DEFAULT 7)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE u uuid:=auth.uid(); own boolean; lo date:=p_day-p_days+1; cfg app_private.work_ai_settings%ROWTYPE;
BEGIN
 IF u IS NULL OR NOT coalesce(p_org=ANY(public.my_org_ids()) AND app_private.org_active_member_v1(p_org,u),false) THEN
   RAISE EXCEPTION 'Không có quyền trong công ty.' USING ERRCODE='42501';
 END IF;
 IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 31 OR p_day IS NULL OR p_day>public.org_today_v1(p_org) THEN
   RAISE EXCEPTION 'Khoảng ngày không hợp lệ.' USING ERRCODE='22023';
 END IF;
 own:=coalesce(app_private.ie_actor_is_company_owner_v1(p_org,u),false);
 SELECT * INTO cfg FROM app_private.work_ai_settings WHERE org=p_org;
 RETURN jsonb_build_object('owner',own,'revision',coalesce(cfg.revision,0),
  'settings',jsonb_build_object('zalo',coalesce(cfg.zalo,false),'photos',coalesce(cfg.photos,false),'timeline',coalesce(cfg.timeline,false)),
  'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',z.id,'name',z.name,'status',z.status,'manager',a.manager,'mine',coalesce(a.manager=u,false))
    ORDER BY z.name,z.id) FROM public.zalo_accounts z LEFT JOIN app_private.work_ai_accounts a ON a.org=z.organization_id AND a.account=z.id
     WHERE z.organization_id=p_org AND (own OR a.manager=u)),'[]'::jsonb),
  'people',coalesce((SELECT jsonb_agg(jsonb_build_object('id',m.user_id,'name',coalesce(p.full_name,'Thành viên')) ORDER BY p.full_name,m.user_id)
     FROM public.organization_memberships m LEFT JOIN public.profiles p ON p.id=m.user_id
     WHERE own AND m.organization_id=p_org AND m.status='ACTIVE'),'[]'::jsonb),
  'buildings',coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'name',b.name) ORDER BY b.name)
     FROM public.buildings b WHERE b.organization_id=p_org AND b.deleted_at IS NULL AND NOT app_private.building_excluded_v1(b.id)
       AND b.id IN (SELECT public.accessible_building_ids())),'[]'::jsonb),
  'reviews',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'kind',x.kind,'name',p.full_name,'actor',x.actor,'day',x.work_day,
    'building',h.name,'area',x.area,'state',x.state,'answer',x.result,'metrics',x.metrics,'feedback',x.feedback,'redo',x.redo_job,
    'image',CASE WHEN x.kind='photo' AND x.state='done' THEN ph.storage_path END) ORDER BY x.work_day DESC,x.queued_at DESC,x.id)
    FROM app_private.work_ai_queue x LEFT JOIN public.profiles p ON p.id=x.actor
    LEFT JOIN public.buildings h ON h.id=x.building AND h.organization_id=x.org
    LEFT JOIN public.inspection_photos ph ON ph.id=x.ref AND ph.organization_id=x.org AND x.kind='photo'
    WHERE x.org=p_org AND x.work_day BETWEEN lo AND p_day AND (own OR x.actor=u) AND x.state<>'cancelled' AND x.kind<>'reason'
     AND (x.kind<>'photo' OR (own OR app_private.duty_can_view_v1(u,x.building)))
     AND (x.kind<>'zalo' OR EXISTS(SELECT 1 FROM app_private.work_ai_accounts a WHERE a.org=p_org AND a.binding=x.binding AND a.manager=x.actor))
    ),'[]'::jsonb),
  'suggestions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'account',z.name,'source_day',q.work_day,
      'title',s.title,'reason',s.reason,'state',s.state,'job',s.job) ORDER BY s.created_at DESC)
     FROM app_private.work_ai_suggestions s JOIN app_private.work_ai_accounts a ON a.account=s.account AND a.org=s.org AND a.manager=s.actor AND a.binding=s.binding
     JOIN public.zalo_accounts z ON z.id=s.account AND z.organization_id=s.org
     JOIN public.zalo_messages msg ON msg.id=s.source AND msg.account_id=s.account AND msg.organization_id=s.org
     JOIN app_private.work_ai_queue q ON q.id=s.queued AND q.org=s.org
     WHERE s.org=p_org AND s.actor=u AND (s.state='new' OR q.work_day BETWEEN lo AND p_day)
       AND msg.hidden_at IS NULL AND coalesce(msg.status,'') NOT IN ('failed','recalled','deleted','revoked')),'[]'::jsonb),
  'stats',coalesce((SELECT jsonb_agg(to_jsonb(v)) FROM (
    SELECT s.state,coalesce(s.dismiss_reason,'') reason,count(*) n FROM app_private.work_ai_suggestions s
      JOIN app_private.work_ai_queue q ON q.org=s.org AND q.id=s.queued
      WHERE own AND s.org=p_org AND q.work_day BETWEEN lo AND p_day GROUP BY 1,2) v),'[]'::jsonb)
 );
END $function$;
CREATE OR REPLACE FUNCTION public.owner_postpone_queue_v1(p_org uuid, p_days integer DEFAULT 14)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_days integer := LEAST(GREATEST(COALESCE(p_days, 14), 1), 60);
  v_since timestamptz;
  v_max integer;
BEGIN
  IF v_uid IS NULL OR p_org IS NULL
     OR NOT COALESCE(app_private.ie_actor_is_company_owner_v1(p_org, v_uid), false) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty xem được hộp duyệt lý do dời.' USING ERRCODE = '42501', HINT = 'job_rule:owner_only';
  END IF;
  v_since := pg_catalog.now() - pg_catalog.make_interval(days => v_days);
  v_max := COALESCE((app_private.org_work_settings_effective_v1(p_org)->>'postpone_max')::integer, 3);

  RETURN (
    WITH rows AS (
      SELECT c.id, c.job_id, c.seq, c.old_deadline, c.new_deadline, c.reason_group, c.reason_text, c.actor_id, c.status,
             c.owner_decision, c.owner_note, c.owner_decided_at, c.ai_verdict, c.ai_note, c.created_at,
             j.code AS job_code, j.title AS job_title, j.status AS job_status, j.deadline AS job_deadline,
             j.original_deadline, j.postpone_count, j.assignee_id, j.building_id, j.room_id,
             b.name AS building_name, r.name AS room_name, pa.full_name AS actor_name,
             (SELECT count(*) FROM public.job_deadline_changes c2
               WHERE c2.job_id = c.job_id AND c2.kind = 'POSTPONE' AND (c2.seq = c.seq OR (c2.seq < c.seq AND c2.status = 'APPLIED'))) AS postpone_no,
             CASE WHEN c.status = 'PENDING_OWNER' THEN 'FOURTH_REQUEST'
                  WHEN c.status = 'APPLIED' AND c.owner_decision IS NULL AND c.ai_verdict IS DISTINCT FROM 'hop_ly' THEN 'WAITING_REVIEW'
                  ELSE 'DONE' END AS review_state
        FROM public.job_deadline_changes c
        JOIN public.jobs j ON j.id = c.job_id
        LEFT JOIN public.buildings b ON b.id = j.building_id
        LEFT JOIN public.rooms r ON r.id = j.room_id
        LEFT JOIN public.profiles pa ON pa.id = c.actor_id
       WHERE c.organization_id = p_org AND j.organization_id = p_org AND c.kind = 'POSTPONE'
         AND (c.status = 'PENDING_OWNER' OR c.created_at >= v_since))
    SELECT jsonb_build_object(
      'organization_id', p_org,
      'version', 1,
      'today', public.org_today_v1(p_org),
      'days', v_days,
      'postpone_max', v_max,
      'items', COALESCE(jsonb_agg(jsonb_build_object(
        'change_id', x.id, 'job_id', x.job_id, 'job_code', x.job_code, 'job_title', x.job_title,
        'job_status', x.job_status, 'building_id', x.building_id, 'building_name', x.building_name,
        'room_id', x.room_id, 'room_name', x.room_name, 'assignee_id', x.assignee_id, 'actor_id', x.actor_id,
        'actor_name', x.actor_name, 'seq', x.seq, 'postpone_no', x.postpone_no, 'postpone_count', x.postpone_count,
        'old_deadline', x.old_deadline, 'new_deadline', x.new_deadline, 'job_deadline', x.job_deadline,
        'original_deadline', x.original_deadline, 'reason_group', x.reason_group, 'reason_text', x.reason_text,
        'status', x.status, 'review_state', x.review_state, 'owner_decision', x.owner_decision,
        'owner_note', x.owner_note, 'owner_decided_at', x.owner_decided_at, 'ai_verdict', x.ai_verdict,
        'ai_note', x.ai_note, 'created_at', x.created_at)
        ORDER BY (x.review_state = 'FOURTH_REQUEST') DESC, (x.review_state = 'WAITING_REVIEW') DESC, x.created_at DESC,
                 x.id), '[]'::jsonb))
      FROM rows x);
END
$function$;
ALTER TABLE app_private.work_sale_marks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.work_sale_marks FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE app_private.work_decor_seed ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.work_decor_seed FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE app_private.work_room_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.work_room_state FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE app_private.work_crew_link ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.work_crew_link FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE app_private.work_crew_file ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.work_crew_file FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE app_private.work_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.work_rules FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE app_private.work_evening ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.work_evening FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE app_private.work_gaps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.work_gaps FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE app_private.work_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.work_alerts FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE app_private.work_weeks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.work_weeks FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE app_private.work_scores ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.work_scores FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE app_private.work_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.work_results FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE app_private.work_route_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.work_route_orders FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_ask_day_v1(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_spawn_v1(uuid,text,text,uuid,uuid,uuid,text,text,date,int,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_end_renewal_v1(uuid,uuid,date,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_contract_changed_v1() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_renewals_v1(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_action_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_rooms_v1(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_other_v1(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.crew_link_v1(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.crew_link_v1(uuid,uuid,boolean) TO authenticated;
REVOKE ALL ON FUNCTION app_private.work_crew_job_v1(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_read_photo_v1(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION app_private.work_read_photo_v1(text) TO authenticated;
REVOKE ALL ON FUNCTION public.crew_work_v1(text,text,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.crew_work_v1(text,text,uuid,text,text) TO anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_crew_repairs_v1(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_rule_v1(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_blocks_v1(uuid,uuid,date,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_evening_proof_v1(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_alert_v1(uuid,uuid,date,text,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_gaps_v1(uuid,uuid,date,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_outcomes_v1(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_day_factor_v1(int,int) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_score_v1(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_rescore_v1() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_clock_v1() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_pay_v1(uuid,date,boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_is_live_v1(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.work_streak_v1(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.work_record_v1(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.work_record_v1(uuid,text,jsonb) TO authenticated;
REVOKE ALL ON FUNCTION app_private.work_load_v1(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.work_book_v1(uuid,date,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.work_book_v1(uuid,date,uuid) TO authenticated;
REVOKE ALL ON FUNCTION app_private.work_queue_reasons_v1() FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
