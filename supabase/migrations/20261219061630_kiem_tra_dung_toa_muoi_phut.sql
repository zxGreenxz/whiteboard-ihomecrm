-- Kiểm tra nhanh và đầy đủ đều xác minh GPS tại hai đầu. Chỉ FULL chờ 600 giây.
-- Giữ nguyên ảnh, phiếu, ngày công và cấu hình lương đã lưu.
DO $requires$
BEGIN
  IF COALESCE((SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.v5_building_reqs(uuid)')), '') NOT IN ('d9dfac407b083bfc5ff74da01d1bd2e1', '18c875cd488352969be89950b7456911') THEN
    RAISE EXCEPTION 'Thân hàm public.v5_building_reqs đã thay đổi, cần đối chiếu';
  END IF;
  IF COALESCE((SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.start_inspection(uuid,text,uuid,double precision,double precision,double precision,text)')), '') NOT IN ('b981eaa8dfa958a6f42a9259084b3bb7', '850e41b60018c2c4cff99fca5198615a') THEN
    RAISE EXCEPTION 'Thân hàm public.start_inspection đã thay đổi, cần đối chiếu';
  END IF;
  IF COALESCE((SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.complete_inspection(uuid,text)')), '') <> '73163255d7274a4bc7c809f21caab6ed'
     AND COALESCE((SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.complete_inspection(uuid,text,double precision,double precision,double precision,text)')), '') <> '4ece69c4733f0796b1e1a2916136139d' THEN
    RAISE EXCEPTION 'Thân hàm public.complete_inspection đã thay đổi, cần đối chiếu';
  END IF;
  -- TEST còn bản ngay trước bộ lọc việc ngoài tòa. Đã đối chiếu đúng một dòng khác.
  IF COALESCE((SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('app_private.staff_day_events_v1(uuid,date,uuid[])')), '') NOT IN ('6bec5394813254364a7c9f6d2254585a', '087b80527711903a494c9e3083cb4cde', '8d49a93d571e7be0cd16f70b13332169') THEN
    RAISE EXCEPTION 'Thân hàm app_private.staff_day_events_v1 đã thay đổi, cần đối chiếu';
  END IF;
END $requires$;

CREATE OR REPLACE FUNCTION app_private.require_inspection_location_v1(
  p_building uuid, p_lat double precision, p_lng double precision,
  p_accuracy_m double precision, p_gps_state text
) RETURNS integer
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_b public.buildings;
  v_radius int := COALESCE((public.get_acceptance_geofence_config()->>'radius_m')::int, 70);
  v_dist int;
  v_reason text;
BEGIN
  SELECT * INTO v_b FROM public.buildings WHERE id = p_building AND deleted_at IS NULL;
  IF NOT FOUND OR v_b.latitude IS NULL OR v_b.longitude IS NULL
     OR v_b.latitude NOT BETWEEN -90 AND 90 OR v_b.longitude NOT BETWEEN -180 AND 180
     OR (v_b.latitude = 0 AND v_b.longitude = 0) THEN
    v_reason := 'no_coords';
  ELSIF p_gps_state IS NULL THEN
    v_reason := 'not_sent';
  ELSIF p_gps_state <> 'ok' OR p_lat IS NULL OR p_lng IS NULL
        OR p_lat NOT BETWEEN -90 AND 90 OR p_lng NOT BETWEEN -180 AND 180
        OR (p_lat = 0 AND p_lng = 0) OR p_accuracy_m IS NULL OR p_accuracy_m < 0 THEN
    v_reason := 'no_gps';
  ELSIF p_accuracy_m > v_radius THEN
    v_reason := 'inaccurate';
  ELSE
    v_dist := public.v5_distance_m(p_lat, p_lng, v_b.latitude, v_b.longitude);
    IF v_dist <= v_radius THEN RETURN v_dist; END IF;
    v_reason := 'out_of_range';
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = 'P0001',
    MESSAGE = CASE v_reason
      WHEN 'out_of_range' THEN format('Bạn đang cách tòa %s m. Hãy đến trong phạm vi %s m rồi thử lại.', v_dist, v_radius)
      WHEN 'no_coords' THEN 'Tòa này chưa có tọa độ hợp lệ. Hãy báo quản lý cập nhật vị trí tòa.'
      WHEN 'inaccurate' THEN format('Định vị chưa đủ chính xác. Ra chỗ thoáng và thử lại khi sai số không quá %s m.', v_radius)
      WHEN 'not_sent' THEN 'Hãy tải lại ứng dụng để gửi vị trí kiểm tra nhà.'
      ELSE 'Chưa lấy được vị trí. Hãy bật định vị, ra chỗ thoáng rồi thử lại.'
    END,
    DETAIL = jsonb_build_object('reason', v_reason, 'distance_m', v_dist, 'radius_m', v_radius,
      'accuracy_m', p_accuracy_m)::text,
    HINT = 'full_start_location';
END;
$function$;
REVOKE ALL ON FUNCTION app_private.require_inspection_location_v1(uuid,double precision,double precision,double precision,text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.v5_building_reqs(p_building uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_cfg JSONB := public.get_salary_v5_config();
  v_cov JSONB := COALESCE(v_cfg->'coverage_v5', '{}'::jsonb);
  v_rooms INT;
  v_idx INT;
  v_break0 INT := 9;
  v_break1 INT := 19;
  v_photos INT := (ARRAY[7, 10, 12])[1];
  v_items INT := (ARRAY[7, 10, 12])[1];
  v_random INT := 1;
  v_ov JSONB;
  v_override BOOLEAN := false;
  v_skip JSONB := '[]'::jsonb;
BEGIN
  -- Phòng đang có (bỏ phòng đã xoá mềm), cùng cách đếm với danh sách việc.
  SELECT COUNT(*) INTO v_rooms FROM public.rooms WHERE building_id = p_building AND deleted_at IS NULL;
  IF jsonb_typeof(v_cov->'size_breaks'->0) = 'number' THEN v_break0 := (v_cov->'size_breaks'->>0)::numeric::int; END IF;
  IF jsonb_typeof(v_cov->'size_breaks'->1) = 'number' THEN v_break1 := (v_cov->'size_breaks'->>1)::numeric::int; END IF;
  v_idx := CASE WHEN v_rooms <= v_break0 THEN 0 WHEN v_rooms <= v_break1 THEN 1 ELSE 2 END;

  v_photos := (ARRAY[7, 10, 12])[v_idx + 1];
  v_items := (ARRAY[7, 10, 12])[v_idx + 1];
  IF jsonb_typeof(v_cov->'photos_min'->v_idx) = 'number' THEN v_photos := (v_cov->'photos_min'->>v_idx)::numeric::int; END IF;
  IF jsonb_typeof(v_cov->'items_min'->v_idx) = 'number' THEN v_items := (v_cov->'items_min'->>v_idx)::numeric::int; END IF;
  IF jsonb_typeof(v_cov->'random_min') = 'number' THEN v_random := (v_cov->>'random_min')::numeric::int; END IF;

  -- Mức riêng của toà (`building_overrides.<toà>`): khoá nào là số thì thay mức theo cỡ toà, khoá thiếu
  -- hay sai kiểu giữ mức theo cỡ. Chỉ đọc ở đây để danh sách việc, mức chụp lúc mở phiên, chấm phiên và
  -- nâng QUICK lên FULL cùng ra một số. Kẹp [0, 1000] trước khi đổi sang số nguyên.
  v_ov := v_cov->'building_overrides'->p_building::text;
  IF jsonb_typeof(v_ov) = 'object' THEN
    IF jsonb_typeof(v_ov->'items_min') = 'number' THEN
      v_items := LEAST(GREATEST((v_ov->>'items_min')::numeric, 0), 1000)::int;
      v_override := true;
    END IF;
    IF jsonb_typeof(v_ov->'photos_min') = 'number' THEN
      v_photos := LEAST(GREATEST((v_ov->>'photos_min')::numeric, 0), 1000)::int;
      v_override := true;
    END IF;
    IF jsonb_typeof(v_ov->'skip') = 'array' THEN
      SELECT COALESCE(jsonb_agg(e), '[]'::jsonb) INTO v_skip
      FROM jsonb_array_elements(v_ov->'skip') e WHERE jsonb_typeof(e) = 'string';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'rooms', v_rooms, 'size_idx', v_idx,
    'photos_min', GREATEST(v_photos, 0),
    'dwell_min_seconds', 600,
    'items_min', GREATEST(v_items, 0),
    'random_min', GREATEST(v_random, 0),
    'override', v_override,
    'skip', v_skip,
    'start_gps_required', true
  );
END; $function$;

CREATE OR REPLACE FUNCTION public.start_inspection(
  p_building uuid,
  p_type text DEFAULT 'FULL'::text,
  p_paired_income_expense_id uuid DEFAULT NULL::uuid,
  p_lat double precision DEFAULT NULL::double precision,
  p_lng double precision DEFAULT NULL::double precision,
  p_accuracy_m double precision DEFAULT NULL::double precision,
  p_gps_state text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_today DATE := public.vn_local_date(now());
  v_sess public.inspection_sessions;
  v_found BOOLEAN;
  v_reqs JSONB;
  v_checklist JSONB;
  v_dist INT;
  v_restart BOOLEAN;
  v_items_required INT;
  v_items_core INT;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Chưa đăng nhập'; END IF;
  IF p_type IS NULL OR p_type NOT IN ('FULL','QUICK') THEN RAISE EXCEPTION 'type không hợp lệ'; END IF;
  IF NOT COALESCE(public.can_access_building(p_building), false) THEN
    RAISE EXCEPTION 'Không có quyền truy cập tòa nhà'
      USING ERRCODE = '42501';
  END IF;
  IF p_paired_income_expense_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.income_expenses ie
    WHERE ie.id = p_paired_income_expense_id
      AND ie.deleted_at IS NULL
      AND ie.building_id = p_building
      AND ie.collect_geofence_status = 'ok'
      AND (ie.user_id = v_uid OR public.is_admin())
  ) THEN
    RAISE EXCEPTION 'Phiếu thu ghép không hợp lệ'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('v5_insp' || v_uid::text || p_building::text || v_today::text));

  -- Mọi lần mở, kể cả nối lại và nâng cấp, đều phải đo tại chính tòa đang chọn.
  v_dist := app_private.require_inspection_location_v1(p_building,p_lat,p_lng,p_accuracy_m,p_gps_state);

  -- RESUME đúng phiên đang dở cùng ngày cùng toà (open/presence) — không tạo phiên mới
  SELECT * INTO v_sess FROM public.inspection_sessions
  WHERE user_id = v_uid AND building_id = p_building AND session_date = v_today
    AND status IN ('open','presence')
    AND (type = p_type OR p_type = 'FULL')  -- "Nâng cấp lên FULL": resume phiên QUICK thành FULL
  ORDER BY (type = p_type) DESC, started_at DESC LIMIT 1 FOR UPDATE;
  v_found := FOUND;
  v_restart := NOT v_found OR v_sess.type <> p_type
    OR v_sess.start_geofence_status IS DISTINCT FROM 'ok' OR v_sess.start_checked_at IS NULL;
  v_reqs := public.v5_building_reqs(p_building);
  IF p_type = 'FULL' AND (NOT v_found OR v_sess.type = 'QUICK') THEN
    v_checklist := public.v5_checklist_for_building(p_building, v_today, 'FULL');
    SELECT count(*) FILTER (WHERE c->'required' = 'true'::jsonb),
           count(*) FILTER (WHERE c->>'kind' IN ('floor', 'fixed', 'random'))
    INTO v_items_required, v_items_core
    FROM jsonb_array_elements(v_checklist) c;
    v_reqs := v_reqs || jsonb_build_object(
      -- Mục nào ✓ cũng phải có ảnh: số ảnh không nhỏ hơn số mục bắt buộc thực tế.
      'photos_min', GREATEST((v_reqs->>'photos_min')::int, v_items_required),
      'items_required', v_items_required,
      'items_core', v_items_core,
      'random_count', (SELECT count(*) FROM jsonb_array_elements(v_checklist) c WHERE c->>'kind' = 'random'),
      'items_short', GREATEST((v_reqs->>'items_min')::int - v_items_core, 0),
      'rules', 'floors_v1'
    );

  ELSIF p_type = 'QUICK' THEN
    v_reqs := v_reqs || jsonb_build_object('dwell_min_seconds', 0, 'photos_min', 2);
    v_checklist := CASE WHEN v_found THEN v_sess.checklist
                        ELSE public.v5_checklist_for_building(p_building, v_today, p_type) END;
  ELSE
    -- Giữ checklist, mức ảnh và ảnh đã chụp khi nối lại phiên cũ.
    v_checklist := v_sess.checklist;
    v_reqs := COALESCE(v_sess.reqs, v_reqs) || jsonb_build_object('dwell_min_seconds',600,'start_gps_required',true);
  END IF;

  IF v_found THEN
    UPDATE public.inspection_sessions
    SET type = p_type, checklist = v_checklist, reqs = v_reqs,
        paired_income_expense_id = COALESCE(paired_income_expense_id, p_paired_income_expense_id),
        -- Không lấy thời gian QUICK hoặc thời gian mở từ xa làm thời gian FULL.
        started_at = CASE WHEN v_sess.type <> p_type THEN now() ELSE started_at END,
        dwell_seconds = CASE WHEN v_restart THEN 0 ELSE dwell_seconds END,
        start_lat = CASE WHEN v_restart THEN p_lat ELSE start_lat END,
        start_lng = CASE WHEN v_restart THEN p_lng ELSE start_lng END,
        start_accuracy_m = CASE WHEN v_restart THEN p_accuracy_m ELSE start_accuracy_m END,
        start_distance_m = CASE WHEN v_restart THEN v_dist ELSE start_distance_m END,
        start_geofence_status = 'ok',
        start_checked_at = CASE WHEN v_restart THEN now() ELSE start_checked_at END,
        status = 'open', updated_at = now()
    WHERE id = v_sess.id RETURNING * INTO v_sess;
  ELSE
    INSERT INTO public.inspection_sessions
      (user_id, building_id, type, session_date, checklist, paired_income_expense_id,
       random_item_key, reqs, start_lat, start_lng, start_accuracy_m, start_distance_m,
       start_geofence_status, start_checked_at)
    VALUES (v_uid, p_building, p_type, v_today, v_checklist, p_paired_income_expense_id,
            NULL, v_reqs, p_lat, p_lng, p_accuracy_m, v_dist, 'ok', now())
    RETURNING * INTO v_sess;
  END IF;

  RETURN jsonb_build_object(
    'session_id', v_sess.id, 'type', v_sess.type, 'status', v_sess.status,
    'session_date', v_sess.session_date, 'checklist', v_sess.checklist,
    'reqs', v_reqs, 'photos_count', v_sess.photos_count, 'dwell_seconds', GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - GREATEST(v_sess.started_at, v_sess.start_checked_at))))::int),
    'started_at', GREATEST(v_sess.started_at, v_sess.start_checked_at), 'server_now', now(),
    'start_check', CASE WHEN v_sess.start_geofence_status IS NOT NULL THEN jsonb_build_object(
      'status', v_sess.start_geofence_status, 'distance_m', v_sess.start_distance_m,
      'accuracy_m', round(v_sess.start_accuracy_m::numeric),
      'enforced', COALESCE((v_reqs->>'start_gps_required')::boolean, false)) END,
    'slot_counts', COALESCE(
      (SELECT jsonb_object_agg(t.slot, t.n)
       FROM (SELECT slot, COUNT(*)::int AS n FROM public.inspection_photos
             WHERE session_id = v_sess.id GROUP BY slot) t),
      '{}'::jsonb)
  );
EXCEPTION WHEN OTHERS THEN
  -- Ghi nhật ký lỗi không được che lỗi gốc: người dùng nhiều công ty làm trigger tự điền tổ chức
  -- của salary_award_errors báo 23502, thay mất câu hướng dẫn vị trí.
  BEGIN
    INSERT INTO public.salary_award_errors(staff_id, fn_name, source_id, error_text, payload)
    VALUES (v_uid, 'start_inspection', p_building, SQLERRM, jsonb_build_object('type', p_type));
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RAISE;
END;
$function$;

DROP FUNCTION IF EXISTS public.complete_inspection(uuid,text);

CREATE OR REPLACE FUNCTION public.complete_inspection(p_session uuid, p_condition_note text DEFAULT 'OK'::text,
  p_lat double precision DEFAULT NULL, p_lng double precision DEFAULT NULL,
  p_accuracy_m double precision DEFAULT NULL, p_gps_state text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_sess public.inspection_sessions;
  v_reqs JSONB;
  v_dist INT;
  v_missing TEXT[] := '{}';
  v_dwell_total INT;
  v_photos_ok INT;
  v_geo_ok BOOLEAN;
  v_pass BOOLEAN;
  v_tick JSONB := NULL;
  v_spawned UUID := NULL;
  v_pending_b BOOLEAN := false;
  it JSONB;
BEGIN
  SELECT * INTO v_sess FROM public.inspection_sessions WHERE id = p_session FOR UPDATE;
  IF NOT FOUND OR v_uid IS NULL OR v_sess.user_id IS DISTINCT FROM v_uid THEN RAISE EXCEPTION 'Phiên không hợp lệ'; END IF;
  IF NOT COALESCE(public.can_access_building(v_sess.building_id), false) THEN
    RAISE EXCEPTION 'Không có quyền truy cập tòa nhà' USING ERRCODE = '42501';
  END IF;
  IF v_sess.status NOT IN ('open','presence') THEN
    RETURN jsonb_build_object('status', v_sess.status, 'message', 'Phiên đã đóng trước đó');
  END IF;
  -- Ân hạn qua nửa đêm (20260720190000): phiên bắt đầu 23:50 hoàn thành 00:10 KHÔNG
  -- được rơi vào khoảng trống. Ngày công tính theo session_date (ngày nhân viên
  -- thực sự có mặt), miễn là chưa quá 4 giờ kể từ lúc bắt đầu.
  IF v_sess.session_date <> public.vn_local_date(now())
     AND now() - v_sess.started_at > INTERVAL '4 hours' THEN
    UPDATE public.inspection_sessions SET status='expired', ended_at=now(), updated_at=now() WHERE id = p_session;
    RETURN jsonb_build_object('status','expired','message','Phiên đã quá hạn — hôm nay là cơ hội mới');
  END IF;

  v_dist := app_private.require_inspection_location_v1(v_sess.building_id,p_lat,p_lng,p_accuracy_m,p_gps_state);
  IF v_sess.start_geofence_status IS DISTINCT FROM 'ok' OR v_sess.start_checked_at IS NULL THEN
    RAISE EXCEPTION 'Hãy đóng và mở lại lượt kiểm tra tại tòa để xác nhận vị trí bắt đầu.'
      USING DETAIL = '{"reason":"reopen"}', HINT = 'full_start_location';
  END IF;
  -- Không cộng giờ phiên khác, không làm tròn 599,9 giây thành 600.
  v_dwell_total := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM
    (now() - GREATEST(v_sess.started_at, v_sess.start_checked_at))))::int);
  v_reqs := COALESCE(v_sess.reqs, public.v5_building_reqs(v_sess.building_id)) ||
    jsonb_build_object('dwell_min_seconds', CASE WHEN v_sess.type = 'FULL' THEN 600 ELSE 0 END,
                       'start_gps_required', true, 'last_location_check', now(), 'end_distance_m', v_dist);
  UPDATE public.inspection_sessions SET dwell_seconds = v_dwell_total, reqs = v_reqs,
    updated_at = now() WHERE id = p_session;

  SELECT COUNT(*) INTO v_photos_ok FROM public.inspection_photos WHERE session_id = p_session;
  SELECT EXISTS (SELECT 1 FROM public.inspection_photos WHERE session_id = p_session AND geofence_status = 'ok')
    INTO v_geo_ok;

  IF v_sess.type = 'QUICK' THEN
    v_pass := v_photos_ok >= 2 AND v_geo_ok;
    IF NOT v_pass THEN
      IF v_photos_ok < 2 THEN v_missing := array_append(v_missing, 'Còn ' || (2 - v_photos_ok) || ' ảnh nữa'); END IF;
      IF NOT v_geo_ok THEN v_missing := array_append(v_missing, 'Cần ≥1 ảnh trong bán kính toà'); END IF;
    END IF;
  ELSE
    -- Mỗi mục bắt buộc (từng tầng, sân thượng, nhà xe, mục ngẫu nhiên, phòng trống) phải đã đánh dấu
    -- xong VÀ có ít nhất 1 ảnh của chính mục đó trong phiên, chụp từ giờ bắt đầu của phiên.
    FOR it IN SELECT * FROM jsonb_array_elements(v_sess.checklist) LOOP
      IF (it->>'required')::boolean AND (
           NOT COALESCE((it->>'done')::boolean, false)
           OR NOT EXISTS (SELECT 1 FROM public.inspection_photos ph
                          WHERE ph.session_id = p_session AND ph.slot = it->>'key'
                            AND ph.created_at >= v_sess.started_at)) THEN
        v_missing := array_append(v_missing, it->>'label');
      END IF;
    END LOOP;
    IF v_photos_ok < (v_reqs->>'photos_min')::int THEN
      v_missing := array_append(v_missing, 'Còn ' || ((v_reqs->>'photos_min')::int - v_photos_ok) || ' ảnh nữa');
    END IF;
    IF v_dwell_total < (v_reqs->>'dwell_min_seconds')::int THEN
      v_missing := array_append(v_missing,
        'Ở lại thêm ' || CEIL(((v_reqs->>'dwell_min_seconds')::int - v_dwell_total) / 60.0) || ' phút nữa');
    END IF;
    IF NOT v_geo_ok THEN v_missing := array_append(v_missing, 'Cần ≥1 ảnh trong bán kính toà'); END IF;
    v_pass := COALESCE(array_length(v_missing, 1), 0) = 0;
  END IF;

  IF v_pass AND v_sess.type = 'FULL' AND p_condition_note IS NOT NULL AND p_condition_note <> 'OK' THEN
    INSERT INTO public.jobs (user_id, title, description, building_id, status, priority, assignee_id)
    VALUES (v_uid, 'Sửa chữa từ kiểm tra nhà', p_condition_note, v_sess.building_id, 'IN_PROGRESS', 'NORMAL', v_uid)
    RETURNING id INTO v_spawned;
  END IF;

  IF v_pass THEN
    UPDATE public.inspection_sessions SET
      status = CASE WHEN type = 'FULL' THEN 'passed' ELSE 'quick_done' END,
      condition_note = p_condition_note, spawned_job_id = v_spawned,
      ended_at = now(), fail_reasons = NULL, updated_at = now()
    WHERE id = p_session;

    IF v_sess.type = 'FULL' THEN
      v_tick := public.v5_tick_attendance(v_uid, v_sess.session_date, 'FULL', p_session, NULL);
    ELSE
      SELECT EXISTS (
        SELECT 1 FROM public.salary_attendance_day sad
        WHERE sad.user_id = v_uid AND sad.work_date = v_sess.session_date AND sad.status = 'pending_check'
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(sad.evidence) e
                      WHERE e->>'kind' = 'pending_check' AND e->>'building_id' = v_sess.building_id::text)
      ) INTO v_pending_b;
      IF v_pending_b THEN
        v_tick := public.v5_tick_attendance(v_uid, v_sess.session_date, 'PAYMENT', p_session, 'check-sau-thu-tiền');
      END IF;
    END IF;

    RETURN jsonb_build_object('status', CASE WHEN v_sess.type='FULL' THEN 'passed' ELSE 'quick_done' END,
                              'spawned_job_id', v_spawned, 'tick', v_tick,
                              'dwell_total_seconds', v_dwell_total);
  ELSE
    UPDATE public.inspection_sessions SET
      status = 'presence',
      condition_note = p_condition_note, fail_reasons = v_missing, updated_at = now()
    WHERE id = p_session;
    RETURN jsonb_build_object('status', 'presence', 'missing', to_jsonb(v_missing),
      'message', 'Còn ' || COALESCE(array_length(v_missing,1),0) || ' mục nữa là đủ công hôm nay',
      'dwell_total_seconds', v_dwell_total);
  END IF;
EXCEPTION WHEN OTHERS THEN
  BEGIN
    INSERT INTO public.salary_award_errors(staff_id, fn_name, source_id, error_text, payload)
    VALUES (v_uid, 'complete_inspection', p_session, SQLERRM, NULL);
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  RAISE;
END; $function$;

REVOKE ALL ON FUNCTION public.complete_inspection(uuid,text,double precision,double precision,double precision,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_inspection(uuid,text,double precision,double precision,double precision,text) TO authenticated, service_role;
COMMENT ON COLUMN public.inspection_sessions.reqs IS
  'Quy tắc ảnh của phiên, thời gian tối thiểu và mốc xác nhận vị trí cuối cùng.';
COMMENT ON COLUMN public.inspection_sessions.start_geofence_status IS
  'Vị trí lúc bắt đầu kiểm tra đầy đủ hoặc nhanh. Phiên mới chỉ mở khi đúng tòa.';

-- Hành trình nhân viên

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
  -- Giữ nguyên bản ghi cũ. Chỉ hiển thị có mặt khi có bằng chứng tại tòa.
  sess AS (
    SELECT s.id, s.building_id, s.type,
           CASE WHEN s.status = 'expired' AND s.fail_reasons IS NOT NULL THEN 'presence' ELSE s.status END AS status,
           s.started_at,
           -- `ended_at` của phiên `expired` là lúc bấm hoàn tất ở ngày sau, không phải lúc rời toà.
           CASE WHEN s.status = 'expired' THEN NULL ELSE s.ended_at END AS ended_at,
           s.start_geofence_status IS DISTINCT FROM 'ok' AS start_unverified,
           CASE WHEN s.start_geofence_status IS DISTINCT FROM 'ok' AND s.status IN ('presence','expired')
                THEN 0 ELSE s.dwell_seconds END AS dwell_seconds,
           COALESCE((s.reqs->>'last_location_check')::timestamptz,
                    CASE WHEN s.status = 'presence' THEN s.updated_at END) AS attempted_at,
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
           bool_or(p.geofence_status = 'ok') AS has_location,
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
      'start_unverified', s.start_unverified,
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
      'start_unverified', s.start_unverified,
      'location_unverified', s.status = 'presence' AND s.start_unverified AND NOT COALESCE(ph.has_location, false),
      'condition_note', s.condition_note,
      'fail_reasons', to_jsonb(s.fail_reasons),
      'spawned_job_id', s.spawned_job_id,
      'counted', s.id::text IN (SELECT ref_id FROM counted)
    )
    FROM sess s
    LEFT JOIN photos ph ON ph.session_id = s.id
    CROSS JOIN LATERAL (
      SELECT COALESCE(
        s.ended_at, s.attempted_at, ph.last_at, s.started_at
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

NOTIFY pgrst, 'reload schema';
