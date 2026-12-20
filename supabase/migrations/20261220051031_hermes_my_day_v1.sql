-- Hôm nay: reuse the seven-field private read admission and the web reader of
-- each section. No generic RPC forwarding. The outer function retains RLS.
CREATE OR REPLACE FUNCTION app_private.hermes_day_access_v1(p_binding jsonb, p_target uuid, p_input jsonb, p_caller text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  me uuid := auth.uid();
  gate jsonb;
  org uuid;
  section text := p_input->>'section';
  day_key date;
  month_key date;
BEGIN
  IF me IS NULL OR p_caller IS DISTINCT FROM 'authenticated' OR p_target IS NULL THEN RAISE insufficient_privilege; END IF;
  gate := app_private.hermes_w2_scope_v1(p_binding,'report',
    '{"report":"tasks_board","params":{"query":null,"status":null,"kind":null,"fromDate":null,"toDate":null,"buildingId":null,"roomId":null,"staffId":null},"limit":1,"offset":0}'::jsonb,p_caller);
  org := (gate->>'organizationId')::uuid;
  -- Day records include work outside individual buildings. No partial overlays,
  -- legacy fixed grants, excluded read capabilities or impersonation.
  IF org IS NULL OR gate->>'report' IS DISTINCT FROM 'tasks_board'
    OR gate#>>'{ctx,permission}' IS DISTINCT FROM 'tasks.view'
    OR gate#>>'{ctx,userId}' IS DISTINCT FROM me::text
    OR gate#>>'{ctx,overlayOrg}' IS DISTINCT FROM 'true'
    OR NOT EXISTS(SELECT 1 FROM app_private.hermes_connections c WHERE c.id=(gate->>'connectionId')::uuid
      AND c.organization_id=org AND c.user_id=me AND c.permission_mode='inherit_crm'
      AND c.scope_mode='unrestricted' AND coalesce(cardinality(c.excluded_read),0)=0)
    OR NOT coalesce(app_private.org_active_member_v1(org,p_target),false)
    OR (p_target<>me AND NOT coalesce(app_private.ie_actor_is_company_owner_v1(org,me),false))
  THEN RAISE insufficient_privilege; END IF;
  IF section IN ('overview','route','journey','gps','calendar') THEN
    IF NOT coalesce(app_private.staff_day_can_view_v1(p_target),false)
       OR app_private.v5_salary_org_of_user_v1(p_target) IS DISTINCT FROM org THEN RAISE insufficient_privilege; END IF;
  END IF;
  -- The older attendance helpers aggregate by person, even after a company change.
  -- Check the full period as the definer so RLS cannot hide a conflicting row.
  day_key := coalesce((p_input->>'date')::date,public.org_today_v1(org));
  month_key := date_trunc('month',day_key)::date;
  IF NOT isfinite(day_key) OR day_key > public.org_today_v1(org) THEN RAISE invalid_parameter_value; END IF;
  IF section IN ('overview','calendar','journey') AND EXISTS (
    SELECT FROM public.salary_attendance_day a WHERE a.user_id=p_target
      AND a.work_date BETWEEN CASE WHEN section='journey' THEN day_key ELSE month_key END
        AND CASE WHEN section='journey' THEN day_key ELSE (month_key+interval '1 month - 1 day')::date END
      AND a.organization_id IS DISTINCT FROM org
  ) THEN RAISE insufficient_privilege; END IF;
  IF section='overview' AND EXISTS (SELECT FROM public.salary_streak_state s WHERE s.user_id=p_target
    AND s.period_month=month_key AND s.organization_id IS DISTINCT FROM org) THEN RAISE insufficient_privilege; END IF;
  IF section IN ('team','report') THEN
    IF NOT coalesce(app_private.ie_actor_is_company_owner_v1(org,me),false) OR EXISTS (
      SELECT FROM app_private.staff_day_member_ids_v1(org,day_key) m(user_id)
      JOIN public.salary_attendance_day a ON a.user_id=m.user_id
      WHERE a.work_date BETWEEN CASE WHEN section='team' THEN day_key ELSE month_key END AND day_key
        AND a.organization_id IS DISTINCT FROM org
    ) THEN RAISE insufficient_privilege; END IF;
  END IF;
  RETURN org;
END;
$$;
ALTER FUNCTION app_private.hermes_day_access_v1(jsonb,uuid,jsonb,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_day_access_v1(jsonb,uuid,jsonb,text) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION app_private.hermes_day_access_v1(jsonb,uuid,jsonb,text) TO authenticated;

CREATE OR REPLACE FUNCTION app_private.hermes_day_rows_v1(org uuid,p_domain text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  part text := p_input->>'section';
  target uuid := coalesce((p_input->>'userId')::uuid,auth.uid());
  today date;
  d date;
  first_row integer := (p_input->>'offset')::integer;
  page_size integer := (p_input->>'limit')::integer;
  doc jsonb;
  entries jsonb;
  fields text[];
  page jsonb;
  answer jsonb;
  n integer;
  buildings_in_scope uuid[];
BEGIN
  IF p_domain IS DISTINCT FROM 'my_day' OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
    OR p_input - ARRAY['section','userId','date','limit','offset'] <> '{}'::jsonb
    OR NOT coalesce(first_row BETWEEN 0 AND 100000 AND page_size BETWEEN 1 AND 40,false)
    OR part IS NULL OR part NOT IN ('overview','team','plan','jobs','route','journey','gps','book','blocks','gaps','scores','calendar','reviews','suggestions','report','calls','held','postponements')
    OR (part IN ('team','report','suggestions','held','postponements') AND p_input->>'userId' IS NOT NULL)
  THEN RAISE invalid_parameter_value; END IF;
  IF org IS NULL OR current_user <> 'authenticated' THEN RAISE insufficient_privilege; END IF;
  today := public.org_today_v1(org);
  d := coalesce((p_input->>'date')::date,today);
  IF today IS NULL OR NOT isfinite(d) OR d>today OR (part IN ('route','held','postponements') AND d<>today) THEN RAISE invalid_parameter_value; END IF;

  IF part IN ('overview','route','journey','calendar') THEN
    buildings_in_scope := ARRAY(SELECT b.id FROM public.buildings b
      WHERE b.organization_id=org AND b.id IN (SELECT public.accessible_building_ids()));
  END IF;
  IF part='overview' THEN
    doc := public.staff_day_summary_v1(target,d);
    IF NOT coalesce((doc#>>'{now,building_id}')::uuid=ANY(buildings_in_scope),false) THEN doc:=doc-'now'; END IF;
    entries := jsonb_build_array(jsonb_build_object('name',doc#>>'{user,name}','attendance',doc#>>'{day,status}',
      'source',doc#>>'{day,tick_source}','at',doc#>>'{day,ticked_at}',
      'building',(SELECT b.name FROM public.buildings b WHERE b.id=ANY(buildings_in_scope) AND b.name=doc#>>'{day,building_name}' LIMIT 1),
      'days',doc#>'{attend,ticked_days}','standard',doc#>'{attend,n_chuan}','streak',doc#>'{streak,current}',
      'open',(SELECT count(*) FROM public.jobs j WHERE j.organization_id=org AND j.assignee_id=target
        AND j.status='IN_PROGRESS' AND (j.building_id IS NULL OR j.building_id=ANY(buildings_in_scope))),
      'pending',(SELECT count(*) FROM jsonb_array_elements(doc->'pending_checks') e WHERE (e->>'building_id')::uuid=ANY(buildings_in_scope)),
      'inspecting',doc#>>'{now,building_name}','checked',doc#>'{now,items_done}','required',doc#>'{now,items_total}',
      'gps_ok',doc#>'{gps,counts,ok}','gps_missing',doc#>'{gps,counts,missing}'));
  ELSIF part='team' THEN
    doc := public.staff_day_team_v1(d,org);
    IF doc->>'organization_id' IS DISTINCT FROM org::text THEN RAISE insufficient_privilege; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('userId',e#>>'{user,id}','name',e#>>'{user,name}',
      'attendance',e#>>'{day,status}','inspecting',e#>>'{now,building_name}','visited',e->'visited_today',
      'due',e->'due_remaining','done',e->'jobs_done','payments',e->'payments','gps_missing',e#>'{gps,counts,missing}') ORDER BY pos),'[]')
      INTO entries FROM jsonb_array_elements(doc->'members') WITH ORDINALITY a(e,pos);
  ELSIF part IN ('plan','jobs') THEN
    doc := public.day_work_v1(org,jsonb_build_object('op','read','date',d,'who',target));
    IF doc->>'who' IS DISTINCT FROM target::text THEN RAISE insufficient_privilege; END IF;
    IF part='plan' THEN
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',r->>'id','day',i->>'day','title',r->>'title','assignee',r->>'assignee',
        'author',r->>'author','frequency',r->>'freq','minute',r->'first_min','urgent',r->'urgent',
        'state',i->>'state','note',i->>'note','at',i->>'happened') ORDER BY pos),'[]')
        INTO entries FROM jsonb_array_elements(doc->'items') WITH ORDINALITY a(i,pos)
          JOIN jsonb_array_elements(doc->'rules') b(r) ON r->>'id'=i->>'id'
        WHERE NOT coalesce(i->>'state'='reported' AND i->>'day'<>d::text AND
          ((i->>'happened')::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh')::date<>d,false);
    ELSE
      -- Match getTickets / hiddenFromDay, including created-by-me and follow-ups.
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',j.id,'code',j.code,'title',j.title,'deadline',j.deadline,
        'completed',j.completion_time,'status',j.status,
        'review',CASE WHEN j.status='COMPLETED' AND j.assignee_id<>j.user_id AND j.completion_time IS NOT NULL
          THEN CASE WHEN last_event.state IN ('redo','blocked') THEN last_event.state ELSE 'reported' END END,
        'result',coalesce(last_event.note,j.completion_description),'assignee',j.assignee_name,
        'assigneeId',j.assignee_id,'creatorId',j.user_id,'building',b.name,'room',r.name,'postponed',j.postpone_count,
        'source',j.source_kind,'priority',j.priority) ORDER BY j.deadline,j.id),'[]') INTO entries
      FROM public.jobs j LEFT JOIN public.job_types t ON t.id=j.job_type_id
        LEFT JOIN public.buildings b ON b.id=j.building_id AND b.organization_id=org
        LEFT JOIN public.rooms r ON r.id=j.room_id AND r.organization_id=org
        LEFT JOIN LATERAL (
          SELECT h->>'state' AS state,h->>'note' AS note FROM jsonb_array_elements(doc->'followups') f
            CROSS JOIN LATERAL jsonb_array_elements(f->'history') WITH ORDINALITY a(h,pos)
          WHERE f->>'id'=j.id::text AND f->>'author'=j.user_id::text AND f->>'assignee'=j.assignee_id::text
            AND (f->>'completed')::timestamptz=j.completion_time AND h->>'state'<>'review'
          ORDER BY pos LIMIT 1
        ) last_event ON true
      WHERE j.organization_id=org AND target IN (j.assignee_id,j.user_id)
        AND j.held_reason IS NULL AND j.system_close_reason IS NULL
        AND (NOT coalesce(j.source_kind='SYSTEM' AND t.system_key='kiem_tra_nha',false)
             OR target=auth.uid() AND doc->'owner'='true'::jsonb)
        AND ((j.deadline AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=d OR (j.completion_time AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=d
          OR (d=today AND j.status='IN_PROGRESS')
          OR EXISTS(SELECT FROM jsonb_array_elements(doc->'followups') f WHERE f->>'id'=j.id::text));
    END IF;
  ELSIF part='route' THEN
    SELECT coalesce(jsonb_agg(e ORDER BY pos),'[]') INTO entries
      FROM jsonb_array_elements(public.staff_day_route_v1(target)->'items') WITH ORDINALITY a(e,pos)
      WHERE (e->>'building_id')::uuid=ANY(buildings_in_scope);
    fields := ARRAY['building_id','building_name','priority_label','visited_today','reason','days_since_touch','days_since_full'];
  ELSIF part IN ('journey','gps') THEN
    doc := public.staff_day_journey_v1(target,d);
    IF part='journey' THEN
      SELECT coalesce(jsonb_agg(e ORDER BY pos),'[]') INTO entries
        FROM jsonb_array_elements(doc->'events') WITH ORDINALITY a(e,pos)
        WHERE ((e->>'building_id')::uuid=ANY(buildings_in_scope)
          OR (e->>'building_id' IS NULL AND e->>'kind'='job_done'))
        AND (e->>'kind'<>'job_done' OR EXISTS (SELECT FROM public.jobs j
          WHERE j.id=(e->>'job_id')::uuid AND j.assignee_id=target AND j.organization_id=org
            AND j.building_id IS NOT DISTINCT FROM (e->>'building_id')::uuid));
      fields := ARRAY['kind','at','building_name','room_name','type','status','title','counted','photo_count','dwell_seconds','geofence_status','distance_m','start_unverified','location_unverified'];
    ELSE
      entries := doc#>'{gps,slots}';
      fields := ARRAY['at','recorded_at','status','reason','is_mock','nearest_building_name','nearest_distance_m','accuracy_m'];
    END IF;
  ELSIF part='calendar' THEN
    doc := public.staff_day_calendar_v1(target,date_trunc('month',d)::date);
    -- A viewer can see buildings in multiple organizations. Rebuild the counts
    -- on the connection's buildings instead of reusing viewer-wide totals.
    WITH touches AS (
      SELECT s.session_date AS on_day,s.building_id,'s' AS src FROM public.inspection_sessions s
        WHERE s.user_id=target AND s.status<>'cancelled' AND s.building_id=ANY(buildings_in_scope)
          AND s.session_date>=date_trunc('month',d)::date AND s.session_date<date_trunc('month',d)+interval '1 month'
      UNION ALL
      SELECT public.vn_local_date(j.completion_time),j.building_id,'j' FROM public.jobs j
        WHERE j.organization_id=org AND j.assignee_id=target AND j.status='COMPLETED' AND j.system_close_reason IS NULL
          AND j.building_id=ANY(buildings_in_scope) AND j.completion_time>=date_trunc('month',d::timestamp) AT TIME ZONE 'Asia/Ho_Chi_Minh'
          AND j.completion_time<(date_trunc('month',d::timestamp)+interval '1 month') AT TIME ZONE 'Asia/Ho_Chi_Minh'
    ), daily AS (
      SELECT on_day,count(DISTINCT building_id) AS buildings,count(*) FILTER (WHERE src='s') AS sessions,
        count(*) FILTER (WHERE src='j') AS jobs FROM touches GROUP BY on_day
    ), pay AS (
      SELECT public.vn_local_date(c.created_at) AS on_day,count(*) AS payments FROM public.invoice_payment_collections c
        JOIN public.invoices i ON i.id=c.invoice_id WHERE c.actor_id=target AND c.status='ACTIVE' AND i.organization_id=org
        AND i.building_id=ANY(buildings_in_scope) AND c.created_at>=date_trunc('month',d::timestamp) AT TIME ZONE 'Asia/Ho_Chi_Minh'
        AND c.created_at<(date_trunc('month',d::timestamp)+interval '1 month') AT TIME ZONE 'Asia/Ho_Chi_Minh' GROUP BY 1
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('date',e->'date','kind',e->'kind','tick_source',e->'tick_source',
      'buildings',coalesce(x.buildings,0),'sessions',coalesce(x.sessions,0),'jobs',coalesce(x.jobs,0),
      'payments',coalesce(y.payments,0)) ORDER BY pos),'[]') INTO entries
      FROM jsonb_array_elements(doc->'days') WITH ORDINALITY a(e,pos)
      LEFT JOIN daily x ON x.on_day=(e->>'date')::date LEFT JOIN pay y ON y.on_day=(e->>'date')::date;
    fields := ARRAY['date','kind','tick_source','buildings','sessions','jobs','payments'];
  ELSIF part IN ('book','blocks','gaps','scores') THEN
    doc := public.work_book_v1(org,d,target);
    IF doc->>'person' IS DISTINCT FROM target::text THEN RAISE insufficient_privilege; END IF;
    entries := doc->(CASE WHEN part='book' THEN 'tasks' ELSE part END);
    fields := CASE part
      WHEN 'book' THEN ARRAY['id','building','room','title','deadline','source','end','updated','site','result','onsite','stage']
      WHEN 'blocks' THEN ARRAY['m','span','kind','explanation','detail']
      WHEN 'gaps' THEN ARRAY['minute','minutes','choice','note','building','accepted']
      ELSE ARRAY['day','mode','jobs','done','postponed','abandoned','factor','score_time','gap','private_minutes','minutes','evening_pending','appeal','reply','forgiven','locked'] END;
  ELSIF part='calls' THEN
    doc := public.staff_call_logs_v1(d,d,target);
    IF doc->>'organization_id' IS DISTINCT FROM org::text THEN RAISE insufficient_privilege; END IF;
    IF doc->'enabled' IS DISTINCT FROM 'true'::jsonb OR doc->'truncated' IS DISTINCT FROM 'false'::jsonb
      THEN RAISE EXCEPTION 'day_section_unavailable' USING ERRCODE='PT409'; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('at',e->>'started_at','type',e->>'type',
      'seconds',e->'duration_sec') ORDER BY pos),'[]') INTO entries
      FROM jsonb_array_elements(doc->'calls') WITH ORDINALITY a(e,pos) WHERE e->>'user_id'=target::text;
  ELSIF part IN ('held','postponements') THEN
    IF part='held' THEN
      doc := public.owner_review_queue_v1(org);
      entries := doc->'held_jobs';
      fields := ARRAY['code','title','held_reason','held_at','deadline','assignee_name','building_name','room_name','return_day'];
    ELSE
      doc := public.owner_postpone_queue_v1(org,14);
      entries := doc->'items';
      fields := ARRAY['job_code','job_title','building_name','room_name','actor_name','postpone_no','old_deadline','new_deadline',
        'reason_text','status','ai_verdict','review_state','owner_decision','created_at'];
    END IF;
    IF doc->>'organization_id' IS DISTINCT FROM org::text THEN RAISE insufficient_privilege; END IF;
  ELSIF part='report' THEN
    doc := public.staff_period_report_v1(date_trunc('month',d)::date,d,org);
    IF doc->>'organization_id' IS DISTINCT FROM org::text THEN RAISE insufficient_privilege; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('userId',e#>>'{user,id}','name',e#>>'{user,name}',
      'jobs',e#>'{metrics,jobs_total}','onTime',e#>'{metrics,jobs_on_time}','gps_missing',e#>'{metrics,gps_missing}',
      'flagged',e#>'{metrics,flagged}','overdue',e#>'{overdue,times}') ORDER BY pos),'[]') INTO entries
      FROM jsonb_array_elements(doc->'members') WITH ORDINALITY a(e,pos);
  ELSE
    doc := public.work_ai_board_v1(org,d,1);
    IF part='reviews' THEN
      SELECT coalesce(jsonb_agg(jsonb_build_object('day',e->>'day','kind',e->>'kind','name',e->>'name','building',e->>'building',
        'state',e->>'state','feedback',e->>'feedback','answer',left(e->>'answer',2000)) ORDER BY pos),'[]')
        INTO entries FROM jsonb_array_elements(doc->'reviews') WITH ORDINALITY a(e,pos) WHERE e->>'actor'=target::text;
    ELSE
      entries := doc->'suggestions';
      fields := ARRAY['title','reason','state','source_day','job'];
    END IF;
  END IF;
  IF jsonb_typeof(entries) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'day_section_unavailable' USING ERRCODE='PT409'; END IF;
  n := jsonb_array_length(entries);
  SELECT coalesce(jsonb_agg(CASE WHEN fields IS NULL THEN e ELSE
    (SELECT jsonb_object_agg(k,v) FROM jsonb_each(e) f(k,v) WHERE k=ANY(fields) AND jsonb_typeof(v) NOT IN ('array','object')) END
    ORDER BY pos),'[]') INTO page FROM jsonb_array_elements(entries) WITH ORDINALITY a(e,pos)
    WHERE pos>first_row AND pos<=first_row+page_size;
  answer := jsonb_build_object('organizationId',org,'domain','my_day','fetchedAt',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'userId',target,'section',part,'date',d,
    'offset',first_row,'total',n,'items',page,'nextOffset',CASE WHEN first_row+page_size<n THEN first_row+page_size END);
  IF octet_length(answer::text)>100000 THEN RAISE EXCEPTION 'day_page_too_large' USING ERRCODE='PT413'; END IF;
  RETURN answer;
END;
$$;
ALTER FUNCTION app_private.hermes_day_rows_v1(uuid,text,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_day_rows_v1(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION app_private.hermes_day_rows_v1(uuid,text,jsonb) TO authenticated;

-- Pre-resolve private names without granting USAGE on app_private.
CREATE OR REPLACE FUNCTION public.hermes_my_day_v1(p_binding jsonb,p_domain text,p_input jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  SELECT app_private.hermes_day_rows_v1(
    app_private.hermes_day_access_v1(p_binding,coalesce((p_input->>'userId')::uuid,auth.uid()),
      p_input,current_user::text),
    p_domain,p_input);
END;
ALTER FUNCTION public.hermes_my_day_v1(jsonb,text,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.hermes_my_day_v1(jsonb,text,jsonb) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION public.hermes_my_day_v1(jsonb,text,jsonb) TO authenticated;
