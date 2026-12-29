-- Công việc chung qua Hermes. Chỉ task.create với generalTask=true được phép bỏ tòa và phòng.
-- Giữ nguyên RLS và đường ghi dưới JWT của người dùng. Không đổi RPC, dữ liệu cũ, hạn mức hoặc biên nhận.
-- Chỉ thay các đoạn dưới trong ba thân đã đối chiếu trên TEST và production, dừng nếu thân hoặc quyền khác.
DO $change$
DECLARE
  f record;
  proc regprocedure;
  body text;
  current_hash text;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('app_private.hermes_task_resolve_core_v1(jsonb,text,jsonb)',
     '3ca074bbadcf365e24dfcb5e132ca919','d01f1dd0fff065766a22c5d4929870ae',false),
    ('app_private.hermes_task_action_prepare_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb,jsonb)',
     'a0c37bc2ae80ac6c997ec2da37cddf62','61423f4aefa193c140eb226a09279684',true),
    ('app_private.hermes_task_action_finish_v1(jsonb,text,jsonb)',
     '6a9ad71cdc880001faeaa1070f637528','cbe7158c5b381680f91dc0f695408355',true)
  ) AS functions(signature,old_hash,new_hash,is_definer) LOOP
    proc:=to_regprocedure(f.signature);
    SELECT md5(p.prosrc),pg_get_functiondef(p.oid) INTO current_hash,body
      FROM pg_proc p WHERE p.oid=proc AND p.prosecdef=f.is_definer
        AND p.proconfig=ARRAY[CASE WHEN f.is_definer THEN 'search_path=pg_catalog, public, app_private' ELSE 'search_path=pg_catalog, public' END]
        AND p.provolatile=CASE WHEN f.is_definer THEN 'v'::"char" ELSE 's'::"char" END
        AND pg_get_userbyid(p.proowner)='postgres' AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
        AND has_function_privilege('authenticated',p.oid,'EXECUTE')
        AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
        AND NOT has_function_privilege('service_role',p.oid,'EXECUTE');
    IF NOT FOUND OR current_hash NOT IN (f.old_hash,f.new_hash) THEN
      RAISE EXCEPTION 'hermes_general_task_dependency_invalid: %',f.signature;
    END IF;
    CONTINUE WHEN current_hash=f.new_hash;

    IF proc='app_private.hermes_task_resolve_core_v1(jsonb,text,jsonb)'::regprocedure THEN
      body:=replace(body,
        $old$  v_i integer; v_rooms integer; v_roomamb jsonb; v_rkey text;$old$,
        $new$  v_i integer; v_rooms integer; v_roomamb jsonb; v_rkey text;
  v_general boolean:=p_action='task.create' AND (p_params->'generalTask' IS NOT DISTINCT FROM 'true'::jsonb);$new$);
      body:=replace(body,
        $old$  v_org:=(p_ctx->>'organizationId')::uuid;$old$,
        $new$  IF p_params ? 'generalTask' AND (p_action<>'task.create' OR jsonb_typeof(p_params->'generalTask')<>'boolean')
     OR (v_general AND (p_params ?| ARRAY['buildingName','roomName','_template','_assignee'])) THEN
    RETURN jsonb_build_object('status','invalid','reason','invalid_params');
  END IF;
  v_org:=(p_ctx->>'organizationId')::uuid;$new$);
      body:=replace(body,
        $old$      IF v_item ? '_template' THEN$old$,
        $new$      IF v_general THEN
        -- Chỉ bỏ qua bước tìm địa điểm khi người dùng đã chọn việc chung.
        v_res:=jsonb_build_object('status','resolved');
      ELSIF v_item ? '_template' THEN$new$);
      body:=replace(body,
        $old$        IF v_job->>'status'='resolved' THEN v_job:=v_job->'jobType'; END IF;
      END IF;
      IF v_type IS NULL OR v_job ? 'status' THEN$old$,
        $new$        IF v_job->>'status'='resolved' THEN v_job:=v_job->'jobType';
        ELSIF v_general THEN v_one:=v_job; EXIT one; END IF;
      END IF;
      -- Việc chung có thể không có loại. Không tự gắn loại có thưởng theo từ trong tiêu đề.
      IF NOT v_general AND (v_type IS NULL OR v_job ? 'status') THEN$new$);
      body:=replace(body,
        $old$v_title:=CASE WHEN v_tfold=''$old$,
        $new$v_title:=CASE WHEN v_job IS NULL OR v_tfold=''$new$);
      body:=replace(body,
        $old$'roomMissing',jsonb_typeof(v_res->'room') IS DISTINCT FROM 'object' AND NOT v_whole,$old$,
        $new$'roomMissing',NOT v_general AND jsonb_typeof(v_res->'room') IS DISTINCT FROM 'object' AND NOT v_whole,$new$);
    ELSIF proc='app_private.hermes_task_action_prepare_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb,jsonb)'::regprocedure THEN
      body:=replace(body,
        $old$  v_receipt app_private.hermes_action_receipts; v_chosen boolean:=false;$old$,
        $new$  v_general boolean:=p_params->'generalTask' IS NOT DISTINCT FROM 'true'::jsonb;
  v_binding jsonb;
  v_receipt app_private.hermes_action_receipts; v_chosen boolean:=false;$new$);
      body:=replace(body,
        $old$  v_org:=(ctx->>'organizationId')::uuid; v_actor:=auth.uid();$old$,
        $new$  v_org:=(ctx->>'organizationId')::uuid; v_actor:=auth.uid();
  IF v_general THEN
    -- Scope của CRM và giao hai tập phạm vi phải cho phép toàn tổ chức, kể cả lượt xác nhận.
    -- Không suy ra quyền này từ số tòa đang xem được.
    IF p_params ?| ARRAY['buildingName','roomName','_template','_assignee'] THEN
      RETURN jsonb_build_object('kind','needs_input','reason','invalid_params');
    END IF;
    PERFORM app_private.lock_org_for_decision_v1(v_org);
    v_binding:=app_private.hermes_action_binding_v1(p_binding);
    IF NOT EXISTS(SELECT 1 FROM app_private.authorized_scope_v3('tasks.create',v_org) s WHERE s.org_wide)
      OR NOT EXISTS(SELECT 1 FROM public.authorization_scopes o
        WHERE o.organization_id=v_org AND o.scope_type='ORGANIZATION'
          AND o.cashbook_id IS NULL AND o.area_id IS NULL AND o.building_id IS NULL
          AND (v_binding->'connectionScopes') ? o.id::text AND (v_binding->'policyScopes') ? o.id::text) THEN
      RETURN jsonb_build_object('kind','rejected','reason','not_allowed');
    END IF;
  END IF;$new$);
      body:=replace(body,
        $old$    IF p_resolution->'personMissing'='true'::jsonb THEN$old$,
        $new$    IF v_general THEN v:=v||jsonb_build_object('generalTask',true); END IF;
    IF p_resolution->'personMissing'='true'::jsonb THEN$new$);
      body:=replace(body,
        $old$  IF v_building IS NULL OR v_type IS NULL OR v_assignee IS NULL OR v_deadline IS NULL$old$,
        $new$  IF v_general IS DISTINCT FROM (v->'generalTask' IS NOT DISTINCT FROM 'true'::jsonb)
    OR (v_general AND (v->'buildingId' IS DISTINCT FROM 'null'::jsonb OR v->'roomId' IS DISTINCT FROM 'null'::jsonb
      OR v->'wholeBuilding' IS DISTINCT FROM 'false'::jsonb OR v->'roomMissing' IS DISTINCT FROM 'false'::jsonb
      OR v->'assigneeSuggested' IS DISTINCT FROM 'false'::jsonb
      OR (v_type IS NULL) IS DISTINCT FROM (NULLIF(btrim(p_params->>'jobType'),'') IS NULL))) THEN
    RETURN jsonb_build_object('kind','rejected','reason','state_changed');
  END IF;
  IF (NOT v_general AND (v_building IS NULL OR v_type IS NULL)) OR v_assignee IS NULL OR v_deadline IS NULL$new$);
      body:=replace(body,
        $old$  IF NOT (v_building IN (SELECT jsonb_array_elements_text(ctx->'buildingIds')::uuid))$old$,
        $new$  IF NOT v_general THEN
    IF NOT (v_building IN (SELECT jsonb_array_elements_text(ctx->'buildingIds')::uuid))$new$);
      body:=replace(body,
        $old$  SELECT j.name INTO v_type_name FROM public.job_types j$old$,
        $new$  END IF;
  IF v_type IS NOT NULL THEN
    SELECT j.name INTO v_type_name FROM public.job_types j$new$);
      body:=replace(body,
        $old$  IF NOT COALESCE(app_private.hermes_task_assignee_member_v1(v_assignee,v_org),false)$old$,
        $new$  END IF;
  IF NOT COALESCE(app_private.hermes_task_assignee_member_v1(v_assignee,v_org),false)$new$);
      body:=replace(body,
        $old$  IF p_phase<>'preview' THEN PERFORM pg_advisory_xact_lock(hashtextextended('hermes_task_dup:'||v_org::text||':'||v_building::text,0)); END IF;
  v_dups:=public.job_open_duplicates_v1(v_org,v_building,v_room,v_type);
  IF v_assignee<>v_actor THEN$old$,
        $new$  IF p_phase<>'preview' THEN PERFORM pg_advisory_xact_lock(hashtextextended('hermes_task_dup:'||v_org::text||':'||COALESCE(v_building::text,'general'),0)); END IF;
  IF v_general THEN
    -- Không có địa điểm để so trùng. Chỉ đối chiếu cùng nội dung do mình giao cho cùng người trong công ty này.
    SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY d.id),'[]'::jsonb) INTO v_dups
    FROM (SELECT j.id,j.code,j.title,j.assignee_id AS "assigneeId",j.deadline FROM public.jobs j
      WHERE j.organization_id=v_org AND j.user_id=v_actor AND j.assignee_id=v_assignee AND j.status='IN_PROGRESS'
        AND (v_actor=v_assignee OR public.can_access_org_entity('tasks','view'))
        AND j.building_id IS NULL AND j.room_id IS NULL AND public.hermes_name_fold_v1(j.title)=public.hermes_name_fold_v1(v->>'title')
      ORDER BY j.created_at DESC,j.id LIMIT 5) d;
  ELSE
    v_dups:=public.job_open_duplicates_v1(v_org,v_building,v_room,v_type);
  END IF;
  IF v_assignee<>v_actor AND NOT v_general THEN$new$);
      body:=replace(body,
        $old$  IF p_phase='apply' AND p_expected_basis IS DISTINCT FROM v_basis THEN$old$,
        $new$  IF v_general THEN v_basis:=md5(jsonb_build_array(v_basis,p_params,v_assignee_name,v_type_name)::text); END IF;
  IF p_phase='apply' AND p_expected_basis IS DISTINCT FROM v_basis THEN$new$);
      body:=replace(body,
        $old$    v_confirm:=p_phase='preview' OR$old$,
        $new$    v_confirm:=v_general OR p_phase='preview' OR$new$);
      body:=replace(body,
        $old$      v_place:='toà '||v_building_name||CASE WHEN v_room IS NOT NULL THEN ', phòng '||v_room_name ELSE ', cả toà' END;$old$,
        $new$      v_place:=CASE WHEN v_general THEN 'việc chung (không gắn tòa)'
        ELSE 'toà '||v_building_name||CASE WHEN v_room IS NOT NULL THEN ', phòng '||v_room_name ELSE ', cả toà' END END;$new$);
      body:=replace(body,
        $old$        ||format('Tạo việc ''%s'' (loại %s%s) — %s — giao %s — hạn %s — ưu tiên %s.',v->>'title',v_type_name,
          CASE WHEN v->'jobTypeGuessed'='true'::jsonb THEN ', tự chọn theo nội dung' ELSE '' END,v_place,v_who,$old$,
        $new$        ||format('Tạo việc ''%s''%s — %s — giao %s — hạn %s — ưu tiên %s.',v->>'title',
          CASE WHEN v_type IS NULL THEN '' ELSE format(' (loại %s%s)',v_type_name,
            CASE WHEN v->'jobTypeGuessed'='true'::jsonb THEN ', tự chọn theo nội dung' ELSE '' END) END,v_place,v_who,$new$);
      body:=replace(body,
        $old$'wholeBuilding',v_room IS NULL,'jobType',v_type_name$old$,
        $new$'generalTask',CASE WHEN v_general THEN true END,'wholeBuilding',NOT v_general AND v_room IS NULL,'jobType',v_type_name$new$);
      body:=replace(body,
        $old$'assigneeManagesBuilding',v_manages,$old$,
        $new$'assigneeManagesBuilding',CASE WHEN NOT v_general THEN v_manages END,$new$);
      body:=replace(body,
        $old$đang mở ở chỗ này (giao %s, hạn %s) — vẫn tạo thêm?$old$,
        $new$đang mở'||CASE WHEN v_general THEN '' ELSE ' ở chỗ này' END||' (giao %s, hạn %s) — vẫn tạo thêm?$new$);
    ELSIF proc='app_private.hermes_task_action_finish_v1(jsonb,text,jsonb)'::regprocedure THEN
      body:=replace(body,
        $old$    'text',format('Đã tạo việc %s ''%s'' — toà %s%s — giao %s — hạn %s.',v_job.code,v_job.title,v_building,
      CASE WHEN v_room IS NOT NULL THEN ', phòng '||v_room ELSE ', cả toà' END,$old$,
        $new$    'text',format('Đã tạo việc %s ''%s'' — %s — giao %s — hạn %s.',v_job.code,v_job.title,
      CASE WHEN v_job.building_id IS NULL THEN 'việc chung (không gắn tòa)'
        ELSE 'toà '||v_building||CASE WHEN v_room IS NOT NULL THEN ', phòng '||v_room ELSE ', cả toà' END END,$new$);
      body:=replace(body,
        $old$'wholeBuilding',v_job.room_id IS NULL,$old$,
        $new$'generalTask',CASE WHEN v_job.building_id IS NULL THEN true END,
      'wholeBuilding',v_job.building_id IS NOT NULL AND v_job.room_id IS NULL,$new$);
    END IF;
    EXECUTE body;
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid=proc) IS DISTINCT FROM f.new_hash THEN
      RAISE EXCEPTION 'hermes_general_task_verification_failed: %',f.signature;
    END IF;
  END LOOP;
END $change$;
