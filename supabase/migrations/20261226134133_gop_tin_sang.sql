DO $check$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid='app_private.org_work_settings_defaults_v1()'::regprocedure)
      NOT IN ('5cadb002cb1da4284c3c746757ef14b9', '8abb15135bce5f6989076179b560c42d') THEN
    RAISE EXCEPTION 'Thân hàm org_work_settings_defaults_v1 đã thay đổi' USING ERRCODE = '55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid='app_private.notify_push_family_v1(jsonb)'::regprocedure)
      NOT IN ('f5ee2359142e186fc42769511ba29bf4', '88c3b1204079766d6031c6a065bfdd28') THEN
    RAISE EXCEPTION 'Thân hàm notify_push_family_v1 đã thay đổi' USING ERRCODE = '55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid='app_private.job_morning_digest_v1(uuid,timestamptz)'::regprocedure)
      NOT IN ('f200c3bf71bf443dc0b1ea3e7491e660', '14a9fec210e9cc1e8955e42ce425bd3d') THEN
    RAISE EXCEPTION 'Thân hàm job_morning_digest_v1 đã thay đổi' USING ERRCODE = '55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid='public.lifecycle_reminder_sweep_v1(uuid)'::regprocedure)
      NOT IN ('fcf7e82347572041174351a4488b0632', '66f4d12ff044683bac50d1b83aac0dcf') THEN
    RAISE EXCEPTION 'Thân hàm lifecycle_reminder_sweep_v1 đã thay đổi' USING ERRCODE = '55000';
  END IF;
END
$check$;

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
      'morning_merge', false,
      'morning_merge_push', false,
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

CREATE OR REPLACE FUNCTION app_private.notify_push_family_v1(p_metadata jsonb)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE
    WHEN p_metadata->>'event' IN ('E1','E2','E2b','E2c','E3','E4','E5','E6a','E6b','E6c','JOB_BLOCKED') THEN p_metadata->>'event'
    WHEN p_metadata->>'event' = 'THU_CHI_CANH_BAO' THEN 'E1'
    -- Lúc lấy hàng đợi, kiểm lại cổng và khung giờ của phần đã cho phép đẩy tin.
    WHEN p_metadata->>'event'='MORNING_JOBS' AND p_metadata->'merged'='true'::jsonb
      AND p_metadata->>'push_family' IN ('E4','LIFECYCLE','BILLING','CONTRACT_EXPIRY','DEPOSIT')
      THEN p_metadata->>'push_family'
    WHEN p_metadata->>'event' IN ('HERMES_TASK','MORNING_JOBS','WORK_DAY') THEN 'E4'
    WHEN p_metadata->>'event'='EXIT_HOLD_EXPIRED' THEN 'EXIT_HOLD'
    WHEN p_metadata ? 'bonus_kind' THEN 'BONUS'
    ELSE CASE p_metadata->>'v5'
      WHEN 'pending_check' THEN 'CHECK' WHEN 'digest' THEN 'ROUTE'
      WHEN 'device_issue' THEN 'DEVICE' WHEN 'device_issue_result' THEN 'DEVICE'
      WHEN 'leave_request' THEN 'LEAVE' WHEN 'leave_result' THEN 'LEAVE'
      WHEN 'appeal' THEN 'ATTENDANCE' WHEN 'flagged' THEN 'ATTENDANCE' WHEN 'verdict' THEN 'ATTENDANCE'
      WHEN 'camera_alert' THEN 'CAMERA' WHEN 'hermes_schedule' THEN 'HERMES_SCHEDULE'
      WHEN 'zalo_canh_gac' THEN 'ZALO' END
    END;
$function$;

CREATE OR REPLACE FUNCTION app_private.job_morning_digest_v1(p_org uuid, p_now timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tz constant text := app_private.org_timezone_v1(p_org);
  v_local constant timestamp := p_now AT TIME ZONE app_private.org_timezone_v1(p_org);
  v_day constant date := (p_now AT TIME ZONE app_private.org_timezone_v1(p_org))::date;
  v_end timestamptz;
  r record;
  v_in boolean;
  v_push boolean;
  v_id uuid;
  v_sent integer := 0;
  v_skipped integer := 0;
  v_workday boolean; v_push_enabled boolean; v_push_family text;
  v_family text; v_src jsonb; v_all_b uuid[]; v_ok uuid[]; v_cache jsonb:='{}';
  v_items jsonb; v_payload jsonb; v_counts jsonb; v_total numeric;
  v_content text; v_route text; v_lines text; v_title text;
  v_jobs integer; v_n integer; v_largest integer; v_scope uuid[];
  v_summary text; v_short text; v_label text;
BEGIN
  IF v_local::time < time '07:00' OR v_local::time >= time '11:00' THEN
    RETURN jsonb_build_object('skipped', 'outside_window');
  END IF;
  IF app_private.org_work_flag_v1(p_org,'autogen')
     AND app_private.org_work_flag_v1(p_org,'morning_digest')
     AND app_private.org_work_flag_v1(p_org,'morning_merge') THEN
    PERFORM app_private.lock_org_for_decision_v1(p_org);
    -- Nối phòng và số tiền một lần trên tập nguồn của công ty. Các lần in dưới đây
    -- vẫn lọc đúng tập toà cho từng người, từng họ. Không lấy tên khách hay tiêu đề việc.
    v_src:=app_private.lifecycle_reminder_sources_json_v1(p_org);
    WITH src AS MATERIALIZED (
      SELECT x->>'f' f, (x->>'id')::uuid id, (x->>'b')::uuid b, x raw
        FROM jsonb_array_elements(v_src) x
    ), debt AS MATERIALIZED (
      SELECT eo.invoice_id, eo.effective_outstanding
        FROM public.invoice_effective_outstanding_v1(
          ARRAY(SELECT s.id FROM src s WHERE s.f IN ('INVOICE_DUE','INVOICE_OVERDUE'))) eo
    )
    SELECT coalesce(jsonb_agg(s.raw||jsonb_build_object(
      'room',coalesce(z.name,e.room_name), 'building',h.name,
      'amount',CASE WHEN s.f='DEPOSIT_SHORTFALL' THEN c.deposit_remaining ELSE a.effective_outstanding END,
      'days',CASE s.f
        WHEN 'NOTICE' THEN c.expected_move_out_date
        WHEN 'CONTRACT_EXPIRING' THEN c.end_date
        WHEN 'TURNOVER' THEN coalesce(t.expected_ready_on,(t.created_at AT TIME ZONE v_tz)::date)
        WHEN 'EXIT' THEN (e.created_at AT TIME ZONE v_tz)::date
        ELSE i.due_date END - v_day
      )),'[]') INTO v_src
      FROM src s JOIN public.buildings h ON h.id=s.b AND h.organization_id=p_org
      LEFT JOIN public.contracts c ON s.f IN ('NOTICE','CONTRACT_EXPIRING','DEPOSIT_SHORTFALL') AND c.id=s.id AND c.organization_id=p_org
      LEFT JOIN public.room_turnovers t ON s.f='TURNOVER' AND t.id=s.id AND t.organization_id=p_org
      LEFT JOIN public.contract_exit_cases e ON s.f='EXIT' AND e.id=s.id AND e.organization_id=p_org
      LEFT JOIN public.invoices i ON s.f IN ('INVOICE_DUE','INVOICE_OVERDUE') AND i.id=s.id AND i.organization_id=p_org
      LEFT JOIN debt a ON a.invoice_id=i.id
      LEFT JOIN public.rooms z ON z.id=coalesce(c.room_id,t.room_id,e.room_at_handover_id,i.room_id)
        AND z.organization_id=p_org AND z.building_id=s.b;
    v_all_b:=ARRAY(SELECT DISTINCT (x->>'b')::uuid FROM jsonb_array_elements(v_src) x);
    v_workday:=coalesce(app_private.org_is_workday_v1(p_org,v_day),true);
    v_end:=(v_day+1)::timestamp AT TIME ZONE v_tz;
    v_push_enabled:=app_private.org_work_flag_v1(p_org,'morning_merge_push');
    FOR r IN SELECT DISTINCT m.user_id FROM public.organization_memberships m
      WHERE m.organization_id=p_org AND m.status='ACTIVE' ORDER BY m.user_id
    LOOP
      IF NOT app_private.org_active_member_v1(p_org,r.user_id)
        OR EXISTS (SELECT 1 FROM public.notifications n WHERE n.organization_id=p_org AND n.user_id=r.user_id
          AND n.metadata->>'event'='MORNING_JOBS' AND n.metadata->>'date'=to_char(v_day,'YYYY-MM-DD')) THEN
        v_skipped:=v_skipped+1;
        CONTINUE;
      END IF;
      v_content:=NULL; v_route:=NULL; v_largest:=0; v_jobs:=0; v_push_family:=NULL; v_counts:='{}';
      v_summary:=NULL; v_short:=NULL;
      -- Xét cả toà chưa có việc cần nhắc. Người phụ trách một toà như vậy
      -- vẫn không được nhận nhắc từ toà khác dù có quyền xem toàn công ty.
      v_scope:=v_all_b;
      IF NOT app_private.ie_actor_is_company_owner_v1(p_org,r.user_id) THEN
        SELECT coalesce(array_agg(d.building_id),v_all_b) INTO v_scope
          FROM public.building_duties d
          WHERE d.organization_id=p_org AND d.manager_user_id=r.user_id
            AND app_private.building_manager_v1(d.building_id)=r.user_id;
      END IF;
      FOREACH v_family IN ARRAY ARRAY['JOBS','NOTICE','TURNOVER','EXIT','INVOICE_DUE',
                                       'INVOICE_OVERDUE','CONTRACT_EXPIRING','DEPOSIT_SHORTFALL'] LOOP
        IF v_family='JOBS' THEN
          CONTINUE WHEN NOT v_workday OR app_private.staff_on_leave_v1(r.user_id,v_day);
          SELECT g.g_in_app,g.g_push INTO v_in,v_push FROM app_private.notify_gate_v1(r.user_id,p_org,'E4',NULL) g;
          CONTINUE WHEN NOT coalesce(v_in,false);
          -- Phần việc theo người được giao, như khi tắt gộp.
          SELECT jsonb_agg(jsonb_build_object('id',j.id,'room',z.name,'building',h.name,
                   'days',(j.deadline AT TIME ZONE v_tz)::date-v_day)) INTO v_items
            FROM public.jobs j
            LEFT JOIN public.rooms z ON z.id=j.room_id AND z.organization_id=p_org
              AND (j.building_id IS NULL OR j.building_id=z.building_id)
            LEFT JOIN public.buildings h ON h.id=coalesce(j.building_id,z.building_id) AND h.organization_id=p_org
            WHERE j.organization_id=p_org AND j.status='IN_PROGRESS' AND j.held_reason IS NULL
              AND j.assignee_id=r.user_id AND j.deadline<v_end;
          CONTINUE WHEN v_items IS NULL;
          v_title:='Việc của bạn'; v_jobs:=jsonb_array_length(v_items); v_route:='/my-day';
        ELSE
          CONTINUE WHEN NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_src) x WHERE x->>'f'=v_family);
          SELECT g.g_in_app,g.g_push INTO v_in,v_push FROM app_private.notify_gate_v1(
            r.user_id,p_org,app_private.lifecycle_family_event_v1(v_family),NULL) g;
          CONTINUE WHEN NOT coalesce(v_in,false);
          SELECT c.allowed,c.cache INTO v_ok,v_cache
            FROM app_private.lifecycle_allowed_cached_v1(r.user_id,p_org,v_family,v_scope,v_cache) c;
          v_payload:=app_private.lifecycle_reminder_payload_from_v1(v_family,v_src,v_ok);
          CONTINUE WHEN v_payload IS NULL;
          SELECT jsonb_agg(x) INTO v_items FROM jsonb_array_elements(v_src) x
            WHERE x->>'f'=v_family AND (x->>'b')::uuid=ANY(v_ok);
          v_title:=v_payload->>'title';
          IF v_jobs=0 AND jsonb_array_length(v_items)>v_largest THEN
            v_route:=v_payload->>'url';
            v_largest:=jsonb_array_length(v_items);
          END IF;
        END IF;
        -- Tiền tính trên toàn bộ phần. Chỉ ba dòng đầu đi vào nội dung.
        v_n:=jsonb_array_length(v_items);
        v_counts:=v_counts||jsonb_build_object(v_family,v_n);
        -- Cùng điều kiện với trigger chèn chuông. Không cho một họ chỉ bật đẩy nuốt cả tin.
        IF v_push_enabled AND v_in AND v_push AND v_push_family IS NULL THEN
          v_push_family:=CASE WHEN v_family='JOBS' THEN 'E4'
                              ELSE app_private.lifecycle_family_event_v1(v_family) END;
        END IF;
        WITH items AS (
          SELECT (x->>'amount')::numeric amount,(x->>'days')::integer days,
            nullif(concat_ws(' · ',nullif(x->>'building',''),nullif(x->>'room','')),'') place,
            row_number() OVER (ORDER BY (x->>'days')::integer,(x->>'amount')::numeric DESC,x->>'id') rn
          FROM jsonb_array_elements(v_items) x
        )
        SELECT sum(amount),string_agg(
          '• '||CASE WHEN place IS NULL OR place~'[0-9]([ +.()-]*[0-9]){8}' THEN
                       CASE WHEN v_family='JOBS' THEN 'Việc cần làm' ELSE 'Phòng' END
                     ELSE left(regexp_replace(place,'[[:cntrl:]]',' ','g'),72) END||' · '||
          CASE WHEN amount IS NOT NULL THEN replace(to_char(round(amount),'FM999,999,999,999,999,999,990'),',','.')||' đ'
               WHEN days<0 THEN CASE WHEN v_family='EXIT' THEN 'chờ ' ELSE 'quá ' END||(-days)||' ngày'
               WHEN days>0 THEN 'còn '||days||' ngày' ELSE 'hôm nay' END,
          E'\n' ORDER BY rn) FILTER (WHERE rn<=3)
        INTO v_total,v_lines FROM items;
        -- Hàng đẩy chỉ lấy 180 ký tự đầu. Dòng rút gọn vẫn kể đủ các phần
        -- khi nhiều họ cùng có số tiền dài. Chi tiết bên dưới giữ nguyên.
        v_label:=CASE v_family
          WHEN 'JOBS' THEN 'việc' WHEN 'NOTICE' THEN 'báo đi'
          WHEN 'TURNOVER' THEN 'dọn phòng' WHEN 'EXIT' THEN 'trả phòng'
          WHEN 'INVOICE_DUE' THEN 'hoá đơn tới hạn' WHEN 'INVOICE_OVERDUE' THEN 'hoá đơn quá hạn'
          WHEN 'CONTRACT_EXPIRING' THEN 'hợp đồng sắp hết' WHEN 'DEPOSIT_SHORTFALL' THEN 'thiếu cọc'
        END;
        v_summary:=concat_ws(' · ',v_summary,v_n||' '||v_label||
          CASE WHEN v_family IN ('INVOICE_DUE','INVOICE_OVERDUE') AND v_total IS NOT NULL
            THEN ' '||replace(to_char(round(v_total),'FM999,999,999,999,999,999,990'),',','.')||' đ' ELSE '' END);
        v_short:=concat_ws(' · ',v_short,v_n||' '||CASE v_family
          WHEN 'INVOICE_DUE' THEN 'tờ tới hạn' WHEN 'INVOICE_OVERDUE' THEN 'tờ quá hạn'
          WHEN 'CONTRACT_EXPIRING' THEN 'HĐ sắp hết' ELSE v_label END);
        v_content:=concat_ws(E'\n\n',v_content,v_title||' ('||v_n||')'||
          CASE WHEN v_total IS NULL THEN '' ELSE ' · '||replace(to_char(round(v_total),'FM999,999,999,999,999,999,990'),',','.')||' đ' END
          ||E'\n'||v_lines||CASE WHEN v_n>3 THEN E'\nvà '||(v_n-3)||' mục khác' ELSE '' END);
      END LOOP;
      IF v_content IS NULL THEN
        v_skipped:=v_skipped+1;
        CONTINUE;
      END IF;
      v_content:=(CASE WHEN length(v_summary)<=180 THEN v_summary ELSE v_short END)||E'\n\n'||v_content;
      INSERT INTO public.notifications(organization_id,user_id,type,channel,status,subject,content,metadata,push_state)
      VALUES (p_org,r.user_id,'ACTION_REQUIRED','IN_APP','PENDING','Tin sáng '||to_char(v_day,'DD/MM'),v_content,
        jsonb_build_object('event','MORNING_JOBS','merged',true,'date',to_char(v_day,'YYYY-MM-DD'),
                           'url',v_route,'count',v_jobs,'sections',v_counts)
          ||CASE WHEN v_push_family IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('push_family',v_push_family) END,
        CASE WHEN v_push_family IS NOT NULL THEN 'QUEUED' END)
      ON CONFLICT (user_id,organization_id,((metadata->>'date'))) WHERE (metadata->>'event')='MORNING_JOBS'
      DO NOTHING RETURNING id INTO v_id;
      IF v_id IS NULL THEN
        v_skipped:=v_skipped+1;
        CONTINUE;
      END IF;
      v_sent:=v_sent+1;
      UPDATE public.notifications n SET status='CANCELLED',
        metadata=n.metadata||jsonb_build_object('cancelled_reason','SUPERSEDED','cancelled_at',p_now,
                                                 'cancelled_by','job_morning_digest_v1')
        WHERE n.organization_id=p_org AND n.user_id=r.user_id AND n.status='PENDING'
          AND n.metadata->>'event'='MORNING_JOBS' AND n.metadata->>'merged'='true'
          AND n.metadata->>'date'<to_char(v_day,'YYYY-MM-DD');
    END LOOP;
    RETURN jsonb_build_object('sent',v_sent,'skipped',v_skipped);
  END IF;
  IF NOT COALESCE(app_private.org_is_workday_v1(p_org, v_day), true) THEN
    RETURN jsonb_build_object('skipped', 'day_off');
  END IF;
  v_end := ((v_day + 1)::timestamp AT TIME ZONE v_tz);

  FOR r IN
    SELECT j.assignee_id AS user_id,
           count(*)::integer AS total,
           count(*) FILTER (WHERE j.deadline >= (v_day::timestamp AT TIME ZONE v_tz))::integer AS due_today
      FROM public.jobs j
     WHERE j.organization_id = p_org
       AND j.status = 'IN_PROGRESS'
       AND j.held_reason IS NULL
       AND j.assignee_id IS NOT NULL
       AND j.deadline IS NOT NULL
       AND j.deadline < v_end
     GROUP BY j.assignee_id
     ORDER BY j.assignee_id
  LOOP
    IF NOT app_private.org_active_member_v1(p_org, r.user_id) OR app_private.staff_on_leave_v1(r.user_id, v_day)
      OR EXISTS (SELECT 1 FROM public.notifications n
                  WHERE n.user_id = r.user_id AND n.organization_id = p_org
                    AND n.metadata->>'event' = 'MORNING_JOBS' AND n.metadata->>'date' = to_char(v_day, 'YYYY-MM-DD')) THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    BEGIN
      SELECT g.g_in_app, g.g_push INTO v_in, v_push FROM app_private.notify_gate_v1(r.user_id, p_org, 'E4', NULL) g;
    EXCEPTION WHEN OTHERS THEN
      v_in := true;
      v_push := true;
    END;
    IF NOT COALESCE(v_in, true) THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    v_id := NULL;
    INSERT INTO public.notifications (organization_id, user_id, type, channel, status, subject, content, metadata,
                                      push_state)
    VALUES (p_org, r.user_id, 'ACTION_REQUIRED', 'IN_APP', 'PENDING',
            'Hôm nay bạn có ' || r.total || ' việc',
            CASE WHEN r.total = r.due_today THEN r.total || ' việc đến hạn hôm nay. Mở Hôm nay để xem.'
                 WHEN r.due_today = 0 THEN r.total || ' việc đã quá hạn. Mở Hôm nay để xem.'
                 ELSE r.due_today || ' việc đến hạn hôm nay, ' || (r.total - r.due_today)
                      || ' việc đã quá hạn. Mở Hôm nay để xem.' END,
            jsonb_build_object('event', 'MORNING_JOBS', 'date', to_char(v_day, 'YYYY-MM-DD'), 'url', '/my-day',
                               'count', r.total, 'due_today', r.due_today, 'overdue', r.total - r.due_today),
            CASE WHEN COALESCE(v_push, true) THEN 'QUEUED' END)
    ON CONFLICT (user_id, organization_id, ((metadata->>'date'))) WHERE (metadata->>'event') = 'MORNING_JOBS'
    DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN
      v_sent := v_sent + 1;
    ELSE
      v_skipped := v_skipped + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('sent', v_sent, 'skipped', v_skipped);
END
$function$;

CREATE OR REPLACE FUNCTION public.lifecycle_reminder_sweep_v1(p_organization_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_families constant text[] := ARRAY['NOTICE','TURNOVER','EXIT','INVOICE_DUE','INVOICE_OVERDUE','CONTRACT_EXPIRING','DEPOSIT_SHORTFALL'];
  v_org record; u record; family text; payload jsonb; gate record; delivery uuid; notif uuid; today date;
  inserted integer:=0; org_inserted integer; missing jsonb; local_now timestamp; existing_delivery record;
  has_sources boolean; v_event text; v_type public.notification_type; v_day text; cancelled integer:=0; v_n integer;
  v_now timestamptz; v_src jsonb; v_present text[]; v_fp jsonb; v_authz bigint; v_fpr text; v_same boolean;
  v_had boolean; skipped integer:=0; v_all_b uuid[]; v_ok uuid[]; v_cache jsonb; v_recipients jsonb;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('lifecycle_reminder_sweep_v1')::bigint) THEN RETURN jsonb_build_object('inserted',0,'busy',true); END IF;
  FOR v_org IN SELECT id FROM public.organizations WHERE status='ACTIVE' AND (p_organization_id IS NULL OR id=p_organization_id) ORDER BY id LOOP
    local_now:=clock_timestamp() AT TIME ZONE app_private.org_timezone_v1(v_org.id);
    IF extract(hour FROM local_now)<8 THEN CONTINUE; END IF;
    PERFORM app_private.lock_org_for_decision_v1(v_org.id);
    today:=public.org_today_v1(v_org.id); v_day:=to_char(today,'YYYY-MM-DD'); org_inserted:=0; missing:='[]';
    -- Các tin cũ đã đọc và mọi sự kiện tức thời vẫn giữ nguyên.
    IF app_private.org_work_flag_v1(v_org.id,'autogen')
       AND app_private.org_work_flag_v1(v_org.id,'morning_digest')
       AND app_private.org_work_flag_v1(v_org.id,'morning_merge')
       -- Hết khung tin sáng mà chưa có tin nào thì đường cũ nhắc thay.
       AND (local_now::time < time '11:00' OR EXISTS (
         SELECT 1 FROM public.notifications n WHERE n.organization_id=v_org.id
           AND n.metadata->>'event'='MORNING_JOBS' AND n.metadata->>'date'=v_day)) THEN
      UPDATE public.notifications n SET status='CANCELLED',
        metadata=n.metadata||jsonb_build_object('cancelled_reason','SUPERSEDED','cancelled_at',clock_timestamp(),
          'cancelled_by','lifecycle_reminder_sweep_v1')
        WHERE n.organization_id=v_org.id AND n.status='PENDING'
          AND n.metadata ? 'delivery_id' AND n.metadata->>'source_family'=ANY(v_families)
          AND n.metadata->>'day' IS DISTINCT FROM v_day;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      cancelled:=cancelled+v_n;
      INSERT INTO app_private.lifecycle_reminder_runs(organization_id,inserted,no_recipient_families,status)
        VALUES(v_org.id,0,'[]'::jsonb,'OK');
      CONTINUE;
    END IF;
    v_recipients:='{}'; v_cache:='{}';
    -- Một lượt quét nguồn cho cả 7 họ + vân tay nguồn theo họ + mọi toà có nguồn.
    v_src:=app_private.lifecycle_reminder_sources_json_v1(v_org.id);
    SELECT COALESCE(array_agg(q.f),'{}'),COALESCE(jsonb_object_agg(q.f,q.fp),'{}') INTO v_present,v_fp FROM (
      SELECT x->>'f' AS f,md5(string_agg((x->>'id')||'@'||COALESCE(x->>'r',''),',' ORDER BY (x->>'id')::uuid)) AS fp
        FROM jsonb_array_elements(v_src) x GROUP BY x->>'f') q;
    v_all_b:=ARRAY(SELECT DISTINCT (x->>'b')::uuid FROM jsonb_array_elements(v_src) x WHERE x->>'b' IS NOT NULL);
    SELECT o.authorization_version INTO v_authz FROM public.organizations o WHERE o.id=v_org.id;
    -- Người ngoài, họ trong: tập toà được phép của một người tính một lần cho mọi họ (v_cache).
    FOR u IN SELECT DISTINCT m.user_id FROM public.organization_memberships m WHERE m.organization_id=v_org.id AND m.status='ACTIVE' ORDER BY m.user_id LOOP
      FOREACH family IN ARRAY v_families LOOP
        v_event:=app_private.lifecycle_family_event_v1(family);
        v_type:=app_private.lifecycle_family_type_v1(family);
        has_sources:=family=ANY(v_present);
        SELECT * INTO gate FROM app_private.lifecycle_gate_v2(u.user_id,v_org.id,family);
        -- Đã tính hôm nay với CÙNG nguồn (id+revision), cùng authorization_version của công ty (đổi quyền/membership
        -- ⇒ tăng) và cùng cổng ⇒ kết quả không thể khác: bỏ qua phần đắt (kiểm quyền theo toà).
        v_fpr:=COALESCE(v_fp->>family,'-')||':'||COALESCE(v_authz::text,'-')||':'||gate.in_app::text||':'||gate.push::text;
        v_same:=NULL; v_had:=NULL;
        SELECT (st.reminder_day=today AND st.fingerprint=v_fpr),st.had_payload INTO v_same,v_had
          FROM app_private.lifecycle_reminder_sweep_state st
          WHERE st.organization_id=v_org.id AND st.user_id=u.user_id AND st.source_family=family;
        IF COALESCE(v_same,false) THEN
          IF v_had THEN v_recipients:=v_recipients||jsonb_build_object(family,COALESCE((v_recipients->>family)::integer,0)+1); END IF;
          skipped:=skipped+1;
          CONTINUE;
        END IF;
        payload:=NULL;
        IF has_sources THEN
          SELECT c.allowed,c.cache INTO v_ok,v_cache FROM app_private.lifecycle_allowed_cached_v1(u.user_id,v_org.id,family,v_all_b,v_cache) c;
          payload:=app_private.lifecycle_reminder_payload_from_v1(family,v_src,v_ok);
        END IF;
        INSERT INTO app_private.lifecycle_reminder_sweep_state(organization_id,user_id,source_family,reminder_day,fingerprint,had_payload,updated_at)
          VALUES(v_org.id,u.user_id,family,today,v_fpr,payload IS NOT NULL,clock_timestamp())
          ON CONFLICT(organization_id,user_id,source_family) DO UPDATE
            SET reminder_day=excluded.reminder_day,fingerprint=excluded.fingerprint,had_payload=excluded.had_payload,
                updated_at=excluded.updated_at;
        v_now:=clock_timestamp();
        IF payload IS NULL THEN
          -- Dòng hôm nay theo nguồn hiện tại kể cả khi việc đã hết hoặc người nhận mất phạm vi toà (chỉ ghi khi đổi).
          UPDATE public.notifications n SET content='Không còn việc cần kiểm tra trong danh sách.',
            metadata=COALESCE(n.metadata,'{}')||jsonb_build_object('count',0,'sources','[]'::jsonb)
            FROM app_private.lifecycle_reminder_deliveries d
            WHERE d.organization_id=v_org.id AND d.user_id=u.user_id AND d.reminder_day=today
              AND d.source_family=family AND n.id=d.notification_id
              AND (n.metadata->>'count' IS DISTINCT FROM '0' OR n.content IS DISTINCT FROM 'Không còn việc cần kiểm tra trong danh sách.');
          -- Về 0 ⇒ mọi dòng CHƯA ĐỌC của họ này (mọi ngày) thành CANCELLED. READ giữ nguyên — không xoá cờ đã đọc.
          UPDATE public.notifications n SET status='CANCELLED',
            metadata=COALESCE(n.metadata,'{}')||jsonb_build_object('cancelled_reason','SOURCE_RESOLVED','cancelled_at',v_now,
              'cancelled_by','lifecycle_reminder_sweep_v1')
            WHERE n.user_id=u.user_id AND n.organization_id=v_org.id AND n.status='PENDING'
              AND n.metadata ? 'delivery_id' AND n.metadata->>'source_family'=family;
          GET DIAGNOSTICS v_n = ROW_COUNT; cancelled:=cancelled+v_n;
          CONTINUE;
        END IF;
        v_recipients:=v_recipients||jsonb_build_object(family,COALESCE((v_recipients->>family)::integer,0)+1);
        IF NOT gate.in_app THEN
          -- Tắt trong app (cá nhân, công ty hoặc cadence OFF) ⇒ dòng CHƯA ĐỌC của họ này (mọi ngày) thành CANCELLED;
          -- READ giữ nguyên. Không có dòng chuông mới; push (nếu còn bật) vẫn theo delivery.
          UPDATE public.notifications n SET status='CANCELLED',
            metadata=COALESCE(n.metadata,'{}')||jsonb_build_object('cancelled_reason','PREFERENCE_DISABLED','cancelled_at',v_now,
              'cancelled_by','lifecycle_reminder_sweep_v1')
            WHERE n.user_id=u.user_id AND n.organization_id=v_org.id AND n.status='PENDING'
              AND n.metadata ? 'delivery_id' AND n.metadata->>'source_family'=family;
          GET DIAGNOSTICS v_n = ROW_COUNT; cancelled:=cancelled+v_n;
        END IF;
        INSERT INTO app_private.lifecycle_reminder_deliveries(organization_id,user_id,reminder_day,source_family,push_status,last_error)
          VALUES(v_org.id,u.user_id,today,family,CASE WHEN gate.push THEN 'PENDING' ELSE 'DISABLED' END,
            CASE WHEN gate.push THEN NULL ELSE 'Organization/personal push preference disabled or cadence DIGEST/OFF' END)
          ON CONFLICT(organization_id,user_id,reminder_day,source_family) DO NOTHING RETURNING id INTO delivery;
        IF delivery IS NULL THEN
          SELECT id,notification_id INTO existing_delivery FROM app_private.lifecycle_reminder_deliveries
            WHERE organization_id=v_org.id AND user_id=u.user_id AND reminder_day=today AND source_family=family FOR UPDATE;
          delivery:=existing_delivery.id; notif:=existing_delivery.notification_id;
        ELSE
          notif:=NULL;
          org_inserted:=org_inserted+1;
        END IF;
        CONTINUE WHEN NOT gate.in_app;
        IF notif IS NOT NULL THEN
          -- Cập nhật số đếm/tham chiếu, KHÔNG reset cờ đã đọc, KHÔNG đẻ thêm push. Dòng do chính sweep huỷ vì về 0
          -- (SOURCE_RESOLVED) hay vì người nhận tắt trong app (PREFERENCE_DISABLED) mà nay còn việc và đã bật lại
          -- trong ngày ⇒ mở lại PENDING. Chỉ ghi khi có gì đổi.
          UPDATE public.notifications n SET type=v_type,
            subject=payload->>'title',content=payload->>'body',
            status=CASE WHEN n.status='CANCELLED' AND n.metadata->>'cancelled_reason' IN ('SOURCE_RESOLVED','PREFERENCE_DISABLED')
                        THEN 'PENDING'::public.notification_status ELSE n.status END,
            metadata=(CASE WHEN n.status='CANCELLED' AND n.metadata->>'cancelled_reason' IN ('SOURCE_RESOLVED','PREFERENCE_DISABLED')
                           THEN COALESCE(n.metadata,'{}')-'cancelled_reason'-'cancelled_at'-'cancelled_by'
                           ELSE COALESCE(n.metadata,'{}') END)
              ||jsonb_build_object('event',v_event,'source_family',family,'day',today,
              'url',payload->>'url','count',payload->'count','sources',payload->'sources','delivery_id',delivery)
            WHERE n.id=notif
              AND (n.type IS DISTINCT FROM v_type OR n.subject IS DISTINCT FROM payload->>'title'
                OR n.content IS DISTINCT FROM payload->>'body' OR n.metadata->'sources' IS DISTINCT FROM payload->'sources'
                OR n.metadata->>'event' IS DISTINCT FROM v_event
                OR (n.status='CANCELLED' AND n.metadata->>'cancelled_reason' IN ('SOURCE_RESOLVED','PREFERENCE_DISABLED')));
          CONTINUE;
        END IF;
        -- Chưa có dòng chuông hôm nay (delivery mới, hoặc delivery có từ lúc tắt trong app nay bật lại): dòng ngày mới
        -- thay dòng chưa đọc của ngày trước cùng họ.
        UPDATE public.notifications n SET status='CANCELLED',
          metadata=COALESCE(n.metadata,'{}')||jsonb_build_object('cancelled_reason','SUPERSEDED','cancelled_at',v_now,
            'cancelled_by','lifecycle_reminder_sweep_v1')
          WHERE n.user_id=u.user_id AND n.organization_id=v_org.id AND n.status='PENDING'
            AND n.metadata ? 'delivery_id' AND n.metadata->>'source_family'=family
            AND n.metadata->>'day' IS DISTINCT FROM v_day;
        GET DIAGNOSTICS v_n = ROW_COUNT; cancelled:=cancelled+v_n;
        INSERT INTO public.notifications(user_id,organization_id,type,channel,subject,content,metadata,status,push_state)
          VALUES(u.user_id,v_org.id,v_type,'IN_APP',payload->>'title',payload->>'body',
            jsonb_build_object('event',v_event,'source_family',family,'day',today,'url',payload->>'url','count',payload->'count','sources',payload->'sources','delivery_id',delivery),'PENDING',NULL)
          RETURNING id INTO notif;
        UPDATE app_private.lifecycle_reminder_deliveries SET notification_id=notif,inbox_recorded_at=clock_timestamp() WHERE id=delivery;
      END LOOP;
    END LOOP;
    FOREACH family IN ARRAY v_families LOOP
      IF family=ANY(v_present) AND COALESCE((v_recipients->>family)::integer,0)=0 THEN missing:=missing||jsonb_build_array(family); END IF;
    END LOOP;
    INSERT INTO app_private.lifecycle_reminder_runs(organization_id,inserted,no_recipient_families,status)
      VALUES(v_org.id,org_inserted,missing,CASE WHEN missing='[]'::jsonb THEN 'OK' ELSE 'NO_RECIPIENT' END);
    inserted:=inserted+org_inserted;
  END LOOP;
  RETURN jsonb_build_object('inserted',inserted,'cancelled',cancelled,'unchanged',skipped);
END $function$;
