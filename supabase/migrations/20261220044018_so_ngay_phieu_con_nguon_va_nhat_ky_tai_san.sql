-- Sổ ngày và nhật ký tài sản. Thay nguyên hàm, giữ chữ ký và quyền các hàm đã có.
-- Không sửa dữ liệu lịch sử, cách tính điểm, công thức tiền hoặc chính sách lương.
-- Khoảng thời gian chỉ giới hạn lúc mở phiếu. Khi quá hạn, giữ phiếu đến khi
-- nguồn mất hiệu lực hoặc đã có chỉ số đúng kỳ. Không tạo lại việc đã đóng.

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
END $fn$;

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
   jsonb_build_object('event','WORK_DAY','url','/my-day/so-ngay?tab=timeline&day='||d||'&person='||
     CASE WHEN k LIKE 'review:%' THEN split_part(k,':',2) ELSE u::text END||'&org='||o,'work_day',d,'topic',k),
   CASE WHEN push_ok THEN 'QUEUED' END);
 END IF;
END $fn$;

CREATE OR REPLACE FUNCTION app_private.work_gaps_v1(o uuid,u uuid,d date,as_of timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE x record; v int; missing int:=0; boss uuid; active int[]:='{}';
BEGIN
 SELECT threshold INTO v FROM app_private.work_rule_v1(o,d) WHERE mode<>'off' AND u=ANY(people);
 IF NOT FOUND OR NOT app_private.org_is_workday_v1(o,d) OR app_private.staff_on_leave_v1(u,d) THEN RETURN; END IF;
 -- Giữ ngưỡng nhắc cho từng khoảng. Mốc 120 phút là mốc tạm dừng chuỗi
 -- của work_streak_v1. Cho phép giải thích cả các khoảng ngắn góp vào mốc đó.
 -- Tính trên toàn bộ khoảng trống để việc giải thích một ô không làm mất các ô còn lại.
 FOR x IN SELECT b.*,sum(b.span) OVER () AS total_gap
   FROM app_private.work_blocks_v1(o,u,d,as_of) b WHERE b.kind='gap' LOOP
   IF x.explanation IS NULL OR x.accepted IS FALSE THEN missing:=missing+x.span; END IF;
   IF x.span>=v OR x.total_gap>=120 OR x.explanation IS NOT NULL THEN
    active:=array_append(active,x.m);
    INSERT INTO app_private.work_gaps(org,person,day,minute,minutes) VALUES(o,u,d,x.m,x.span)
     ON CONFLICT(org,person,day,minute) DO UPDATE SET minutes=excluded.minutes;
    IF x.explanation IS NULL AND (as_of AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=d THEN
      PERFORM app_private.work_alert_v1(o,u,d,CASE WHEN x.span>=v THEN 'gap:'||x.m ELSE 'gap:total' END,'Có khoảng chưa rõ trong ngày. Mở Hôm nay để bổ sung trước hết ngày.');
    END IF;
   END IF;
 END LOOP;
 UPDATE app_private.work_gaps SET minutes=0 WHERE org=o AND person=u AND day=d AND NOT minute=ANY(active) AND minutes>0;
 IF missing>=120 THEN
   FOR boss IN SELECT user_id FROM public.organization_memberships m WHERE m.organization_id=o AND m.status='ACTIVE'
      AND app_private.ie_actor_is_company_owner_v1(o,m.user_id)
   LOOP PERFORM app_private.work_alert_v1(o,boss,d,'review:'||u,'Có nhân viên trống từ hai giờ sau khi trừ giờ nghỉ. Mở Sổ ngày để xem.'); END LOOP;
 END IF;
END $fn$;

-- Phụ thuộc migration KPI 20261220021257. Giữ work_items_v1, lịch, việc trả
-- lại, cách đếm và quyền đọc của hai hàm đang chạy. Chỉ đổi hai vị trí.
DO $ql650$
DECLARE
  part record;
  src text;
BEGIN
  IF to_regprocedure('app_private.work_items_v1(uuid,uuid,date)') IS NULL
     OR to_regprocedure('app_private.work_outcomes_v1(uuid,uuid,date)') IS NULL THEN
    RAISE EXCEPTION 'Thiếu nguồn KPI của migration 20261220021257';
  END IF;
  FOR part IN SELECT * FROM (VALUES
    ('app_private.work_load_v1(uuid,uuid,date)'::regprocedure,
     $old$'end',coalesce((SELECT ends FROM rule),1020)$old$,
     $new$'end',coalesce((SELECT ends FROM rule),1020)-CASE WHEN EXISTS(
     SELECT 1 FROM app_private.work_evening e WHERE e.org=o AND e.person=u AND e.day=d) THEN 120 ELSE 0 END$new$),
    ('public.work_book_v1(uuid,date,uuid)'::regprocedure,
     $old$   'gaps',coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.minute) FROM app_private.work_gaps v$old$,
     $new$   'week_locked',EXISTS(SELECT 1 FROM app_private.work_weeks w WHERE w.org=p_org AND w.monday=date_trunc('week',d)::date),
   'pending_gaps',CASE WHEN own THEN coalesce((
     SELECT jsonb_agg(jsonb_build_object('person',g.person,'day',g.day,'minutes',g.minutes,'minute',g.minute) ORDER BY g.day,g.person,g.minute)
     FROM app_private.work_gaps g WHERE g.org=p_org AND g.day BETWEEN date_trunc('week',d)::date AND date_trunc('week',d)::date+6
      AND g.minutes>0 AND g.choice IS NOT NULL AND g.accepted IS NULL
   ),'[]'::jsonb) ELSE '[]'::jsonb END,
   'gaps',coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.minute) FROM app_private.work_gaps v$new$)
  ) AS edits(fn, original, edited)
  LOOP
    src := replace(pg_get_functiondef(part.fn),chr(13),'');
    IF position('app_private.work_items_v1(' IN src)=0 OR
       (part.fn='public.work_book_v1(uuid,date,uuid)'::regprocedure AND
         (position('ihome-work-2012' IN src)=0 OR position('''calendar''' IN src)=0)) THEN
      RAISE EXCEPTION 'Hàm % chưa có bản KPI của 20261220021257',part.fn;
    END IF;
    IF position(part.edited IN src)>0 THEN CONTINUE; END IF;
    IF length(src)-length(replace(src,part.original,''))<>length(part.original)
       OR (part.fn='app_private.work_load_v1(uuid,uuid,date)'::regprocedure AND position('app_private.work_evening' IN src)>0)
       OR (part.fn='public.work_book_v1(uuid,date,uuid)'::regprocedure AND
           (position('''pending_gaps''' IN src)>0 OR position('''week_locked''' IN src)>0)) THEN
      RAISE EXCEPTION 'Khác định nghĩa % khi tích hợp Sổ ngày',part.fn;
    END IF;
    EXECUTE replace(src,part.original,part.edited);
  END LOOP;
END $ql650$;

CREATE OR REPLACE FUNCTION public.v5_tick_attendance(p_user uuid, p_date date, p_source text, p_ref uuid, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_cfg JSONB;
  v_month DATE := date_trunc('month', p_date)::date;
  v_already BOOLEAN;
  v_is_ticked BOOLEAN;
  v_before NUMERIC;
  v_after NUMERIC;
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

  -- Đo thay đổi thực tế ngay trong khoá chấm công. Không dùng đơn giá
  -- ngày để suy số tăng khi đã đủ công, áp sàn hoặc có hệ số ngày.
  SELECT status='ticked' INTO v_already FROM public.salary_attendance_day
  WHERE user_id=p_user AND work_date=p_date FOR UPDATE;
  IF NOT coalesce(v_already,false) THEN
    v_before:=(app_private.v5_month_money_for_user_v1(p_user,v_month)->>'attend_amount')::numeric;
  END IF;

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
    updated_at = now()
  RETURNING status='ticked' INTO v_is_ticked;

  IF v_is_ticked AND NOT coalesce(v_already,false) THEN
    v_after:=(app_private.v5_month_money_for_user_v1(p_user,v_month)->>'attend_amount')::numeric;
  END IF;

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
    'ticked', v_is_ticked,
    'already_ticked_today', v_is_ticked,
    'newly_ticked', v_is_ticked AND NOT coalesce(v_already,false),
    'attend_delta', coalesce(v_after-v_before,0),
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

CREATE OR REPLACE FUNCTION public.staff_period_review_set_v2(
  p_org uuid,
  p_user uuid,
  p_from date,
  p_to date,
  p_rating text,
  p_note text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $fn$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_org uuid;
  v_note text := NULLIF(btrim(p_note), '');
  v_at timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL OR NOT coalesce(p_org=ANY(public.my_org_ids()),false) THEN
    RAISE insufficient_privilege;
  END IF;
  v_org := app_private.staff_day_viewer_org_v1(p_org);

  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 92
    OR (p_rating IS NOT NULL AND p_rating NOT IN ('A', 'B', 'C'))
    OR char_length(COALESCE(v_note, '')) > 2000
    OR NOT EXISTS (
      SELECT 1 FROM public.organization_memberships m
      WHERE m.user_id = p_user AND m.organization_id = v_org AND m.status = 'ACTIVE'
    ) THEN
    RAISE EXCEPTION 'staff_period_review_invalid' USING ERRCODE = '22023';
  END IF;

  INSERT INTO app_private.staff_period_reviews AS r (
    organization_id, user_id, period_from, period_to, rating, note, updated_by
  ) VALUES (v_org, p_user, p_from, p_to, p_rating, v_note, v_uid)
  ON CONFLICT (organization_id, user_id, period_from, period_to) DO UPDATE
    SET rating = EXCLUDED.rating, note = EXCLUDED.note,
        updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp()
  RETURNING r.updated_at INTO v_at;

  RETURN jsonb_build_object('organization_id', v_org, 'user_id', p_user, 'rating', p_rating, 'note', v_note, 'updated_at', v_at);
END;
$fn$;

REVOKE ALL ON FUNCTION public.staff_period_review_set_v2(uuid,uuid,date,date,text,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.staff_period_review_set_v2(uuid,uuid,date,date,text,text) TO authenticated;

-- Bản cũ không truyền công ty. Chỉ nhận khi người gọi có đúng một công ty đang hoạt động.
CREATE OR REPLACE FUNCTION public.staff_period_review_set_v1(
  p_user uuid, p_from date, p_to date, p_rating text, p_note text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $fn$
DECLARE
  orgs uuid[] := public.my_org_ids();
BEGIN
  IF cardinality(orgs) IS DISTINCT FROM 1 THEN RAISE insufficient_privilege; END IF;
  RETURN public.staff_period_review_set_v2(orgs[1],p_user,p_from,p_to,p_rating,p_note);
END;
$fn$;

-- Sổ phụ không cập nhật vị trí hiện tại. Tên phòng là ảnh chụp của mã
-- người dùng đã chọn (nguồn có thể là kho). Giữ RLS của tài sản và phòng.
CREATE OR REPLACE FUNCTION app_private.asset_movement_validate_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE
  total integer;
BEGIN
  SELECT a.quantity INTO total FROM public.assets a
    WHERE a.id=NEW.asset_id AND a.organization_id=NEW.organization_id AND a.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  IF NEW.quantity IS NULL OR NEW.quantity<1 OR NEW.quantity>total THEN
    RAISE EXCEPTION 'Số lượng di chuyển không hợp lệ' USING ERRCODE='23514';
  END IF;
  IF NEW.from_room_id IS NOT NULL AND NEW.from_room_id=NEW.to_room_id THEN
    RAISE EXCEPTION 'Phòng nguồn và đích trùng nhau' USING ERRCODE='23514';
  END IF;
  IF NEW.from_room_id IS NOT NULL THEN
    SELECT r.name INTO NEW.from_location FROM public.rooms r WHERE r.id=NEW.from_room_id
      AND r.organization_id=NEW.organization_id AND r.deleted_at IS NULL;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  END IF;
  IF NEW.to_room_id IS NOT NULL THEN
    SELECT r.name INTO NEW.to_location FROM public.rooms r WHERE r.id=NEW.to_room_id
      AND r.organization_id=NEW.organization_id AND r.deleted_at IS NULL;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  END IF;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION app_private.asset_movement_validate_v1() FROM PUBLIC,anon,authenticated,service_role;
-- Chạy sau trg_autofill_org_strict.
DROP TRIGGER IF EXISTS z90_asset_movement_validate ON public.asset_movements;
CREATE TRIGGER z90_asset_movement_validate
BEFORE INSERT OR UPDATE OF asset_id,from_room_id,to_room_id,quantity,from_location,to_location
ON public.asset_movements FOR EACH ROW EXECUTE FUNCTION app_private.asset_movement_validate_v1();

NOTIFY pgrst, 'reload schema';
