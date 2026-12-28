-- Báo cáo công việc 1–7 ngày. Giữ nguyên đường vào BEGIN ATOMIC của my_day,
-- quyền thực thi và các mục cũ. Không thêm RPC hoặc quyền USAGE trên app_private.
DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
  anchor text;
  replacement text;
BEGIN
  IF has_schema_privilege('authenticated','app_private','USAGE')
    OR has_schema_privilege('anon','app_private','USAGE')
  THEN RAISE EXCEPTION 'Hermes private schema is exposed' USING ERRCODE='55000'; END IF;

  FOR r IN SELECT * FROM (VALUES
    ('public.hermes_my_day_v1(jsonb,text,jsonb)',false,'sql','search_path=pg_catalog,public'),
    ('app_private.hermes_day_access_v1(jsonb,uuid,jsonb,text)',true,'plpgsql','search_path=pg_catalog'),
    ('app_private.hermes_day_rows_v1(uuid,text,jsonb)',false,'plpgsql','search_path=pg_catalog')
  ) AS t(signature,expected_definer,lang,path) LOOP
    fn := pg_catalog.to_regprocedure(r.signature);
    IF NOT EXISTS (
      SELECT FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid=p.prolang
      WHERE p.oid=fn AND p.proowner='postgres'::regrole AND p.prosecdef=r.expected_definer
        AND p.provolatile='v' AND l.lanname=r.lang AND (r.lang<>'sql' OR p.prosqlbody IS NOT NULL)
        AND replace(array_to_string(p.proconfig,','),' ','')=r.path
        AND has_function_privilege('authenticated',fn,'EXECUTE')
        AND NOT has_function_privilege('anon',fn,'EXECUTE')
        AND NOT has_function_privilege('service_role',fn,'EXECUTE')
        AND NOT EXISTS (SELECT FROM aclexplode(p.proacl) a
          WHERE a.grantee NOT IN (p.proowner,'authenticated'::regrole))
    ) THEN RAISE EXCEPTION 'Unexpected privileges or function attributes for %', r.signature USING ERRCODE='55000'; END IF;
  END LOOP;

  FOR r IN SELECT * FROM (VALUES
    ('app_private.hermes_day_access_v1(jsonb,uuid,jsonb,text)', '2c3a28a5cae8de4f724fba7c0eccee34', '547086cc3e1e66aa4fc2f8d197ac545c', ARRAY[
ARRAY[$v0a$  gate := app_private.hermes_w2_scope_v1(p_binding,'report',$v0a$,
$v0b$  IF section='task_period' THEN
    IF p_target IS DISTINCT FROM me OR p_input - ARRAY['section','fromDate','date','limit','offset'] <> '{}'::jsonb
      OR jsonb_typeof(p_input->'fromDate') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_input->'date') IS DISTINCT FROM 'string'
      OR p_input->>'fromDate' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      OR p_input->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      OR jsonb_typeof(p_input->'limit') IS DISTINCT FROM 'number'
      OR jsonb_typeof(p_input->'offset') IS DISTINCT FROM 'number'
      OR p_input->>'limit' !~ '^([1-9]|[1-3][0-9]|40)$'
      OR p_input->>'offset' !~ '^([0-9]{1,5}|100000)$'
    THEN RAISE invalid_parameter_value; END IF;
    BEGIN
      period_start := (p_input->>'fromDate')::date;
      day_key := (p_input->>'date')::date;
    EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
      RAISE invalid_parameter_value;
    END;
    IF day_key-period_start NOT BETWEEN 0 AND 6 OR day_key > public.vn_local_date(now())
    THEN RAISE invalid_parameter_value; END IF;

    -- Both calls take the original report branch, including owner, tasks.view,
    -- overlay, inherited CRM rights and the binding checks at each endpoint.
    org := app_private.hermes_day_access_v1(p_binding,me,
      jsonb_build_object('section','report','date',period_start),p_caller);
    IF org IS NULL OR org IS DISTINCT FROM app_private.hermes_day_access_v1(p_binding,me,
      jsonb_build_object('section','report','date',day_key),p_caller)
    THEN RAISE insufficient_privilege; END IF;

    -- The UI uses the roster at day_key. A person may join between endpoints,
    -- so the previous month's tail must also be checked against that roster.
    IF EXISTS (
      SELECT FROM app_private.staff_day_member_ids_v1(org,day_key) m(user_id)
      JOIN public.salary_attendance_day a ON a.user_id=m.user_id
      WHERE a.work_date BETWEEN period_start AND day_key AND a.organization_id IS DISTINCT FROM org
    ) THEN RAISE insufficient_privilege; END IF;
    RETURN org;
  END IF;
  gate := app_private.hermes_w2_scope_v1(p_binding,'report',$v0b$],
ARRAY[$v1a$  month_key date;$v1a$,
$v1b$  month_key date;
  period_start date;$v1b$]
    ]),
    ('app_private.hermes_day_rows_v1(uuid,text,jsonb)', '767d1242928adc5e8f31cd3e1049b53f', 'd55e51add5064700df526ad717947837', ARRAY[
ARRAY[$v2a$    OR p_input - ARRAY['section','userId','date','limit','offset'] <> '{}'::jsonb$v2a$,
$v2b$    OR p_input - (CASE WHEN part='task_period' THEN ARRAY['section','fromDate','date','limit','offset']
                       ELSE ARRAY['section','userId','date','limit','offset'] END) <> '{}'::jsonb$v2b$],
ARRAY[$v3a$'suggestions','report','calls','held','postponements')$v3a$,
$v3b$'suggestions','report','task_period','calls','held','postponements')$v3b$],
ARRAY[$v4a$  ELSIF part='report' THEN$v4a$,
$v4b$  ELSIF part='task_period' THEN
    -- Only the pre-bound public invoker may resolve this private reader.
    IF has_schema_privilege('app_private','USAGE') OR auth.uid() IS NULL OR target IS DISTINCT FROM auth.uid()
    THEN RAISE insufficient_privilege; END IF;
    doc := public.staff_period_report_v1((p_input->>'fromDate')::date,d,org);
    IF doc->>'organization_id' IS DISTINCT FROM org::text THEN RAISE insufficient_privilege; END IF;
    IF doc->'from' IS DISTINCT FROM p_input->'fromDate' OR doc->'to' IS DISTINCT FROM p_input->'date'
      OR doc->'measured_to' IS DISTINCT FROM p_input->'date'
      OR doc->'as_of' IS DISTINCT FROM to_jsonb(now())
      OR jsonb_typeof(doc->'members') IS DISTINCT FROM 'array'
    THEN RAISE EXCEPTION 'day_section_unavailable' USING ERRCODE='PT409'; END IF;

    -- Do not return a partial document if the UI reader changes its contract.
    IF EXISTS (
      SELECT FROM jsonb_array_elements(doc->'members') AS a(e)
      WHERE jsonb_typeof(e#>'{user,id}') IS DISTINCT FROM 'string'
        OR coalesce(jsonb_typeof(e#>'{user,name}'),'null') NOT IN ('string','null')
        OR jsonb_typeof(e#>'{metrics,jobs_total}') IS DISTINCT FROM 'number'
        OR jsonb_typeof(e#>'{metrics,jobs_on_time}') IS DISTINCT FROM 'number'
        OR e#>>'{metrics,jobs_total}' !~ '^[0-9]+$' OR e#>>'{metrics,jobs_on_time}' !~ '^[0-9]+$'
        OR e#>'{metrics,jobs_on_time}' > e#>'{metrics,jobs_total}'
    ) THEN RAISE EXCEPTION 'day_section_unavailable' USING ERRCODE='PT409'; END IF;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'userId',(e#>>'{user,id}')::uuid,'name',left(e#>>'{user,name}',200),
      'jobs_total',e#>'{metrics,jobs_total}','jobs_done_ontime',e#>'{metrics,jobs_on_time}')
      ORDER BY (e#>>'{user,id}')::uuid),'[]'),count(DISTINCT (e#>>'{user,id}')::uuid)
      INTO entries,n FROM jsonb_array_elements(doc->'members') AS a(e);
    IF n<>jsonb_array_length(entries) THEN RAISE EXCEPTION 'day_section_unavailable' USING ERRCODE='PT409'; END IF;
  ELSIF part='report' THEN$v4b$],
ARRAY[$v5a$  IF octet_length(answer::text)>100000 THEN$v5a$,
$v5b$  IF part='task_period' THEN
    -- All pages cover the same ordered projection. Neither clock nor page
    -- parameters nor unrelated metrics are part of its fingerprint.
    answer := answer || jsonb_build_object(
      'period',jsonb_build_object('from',doc->'from','to',doc->'to',
        'measured_to',doc->'measured_to','as_of',answer->'fetchedAt'),
      'digest',encode(sha256(convert_to(jsonb_build_array(
        org,doc->'from',doc->'to',doc->'measured_to',entries)::text,'UTF8')),'hex'));
  END IF;
  IF octet_length(answer::text)>100000 THEN$v5b$]
    ])
  ) AS t(signature, before_hash, after_hash, edits) LOOP
    fn := pg_catalog.to_regprocedure(r.signature);
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid = fn;
    CONTINUE WHEN body_hash = r.after_hash;
    IF body_hash IS DISTINCT FROM r.before_hash THEN
      RAISE EXCEPTION 'Thiếu hàm hoặc thân hàm đã đổi: %', r.signature USING ERRCODE='55000';
    END IF;
    ddl := replace(pg_catalog.pg_get_functiondef(fn),chr(13),'');
    FOR i IN 1..array_length(r.edits,1) LOOP
      anchor := replace(r.edits[i][1],chr(13),'');
      replacement := replace(r.edits[i][2],chr(13),'');
      IF length(ddl)-length(replace(ddl,anchor,'')) <> length(anchor) THEN
        RAISE EXCEPTION 'Đoạn neo % của % không xuất hiện đúng một lần',i,r.signature USING ERRCODE='55000';
      END IF;
      ddl := replace(ddl,anchor,replacement);
    END LOOP;
    EXECUTE ddl;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid = fn;
    IF body_hash IS DISTINCT FROM r.after_hash THEN
      RAISE EXCEPTION 'Thân hàm sau khi vá không khớp: %', r.signature USING ERRCODE='55000';
    END IF;
  END LOOP;
END
$va_than_ham$;
