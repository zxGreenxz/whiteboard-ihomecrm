-- Nhịp vận hành 3/4/6. Chỉ FULL đạt đổi ngày gốc của tòa. Không ghi jobs, công, cấu hình lương.
-- Nhật ký báo vướng tách riêng, không cho nhân viên ghi đè ngày đến hạn.
CREATE TABLE IF NOT EXISTS app_private.full_visit_notes (
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  building_id uuid NOT NULL REFERENCES public.buildings(id),
  actor uuid NOT NULL,
  work_day date NOT NULL,
  note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 300),
  early boolean NOT NULL,
  PRIMARY KEY(organization_id, actor, work_day, building_id)
);
ALTER TABLE app_private.full_visit_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.full_visit_notes FROM PUBLIC, anon, authenticated, service_role;
DROP POLICY IF EXISTS full_visit_notes_hide_sandbox_admin ON app_private.full_visit_notes;
CREATE POLICY full_visit_notes_hide_sandbox_admin ON app_private.full_visit_notes AS RESTRICTIVE
  FOR ALL TO authenticated USING (NOT coalesce(public.is_super_admin() AND organization_id=ANY(public.sandbox_org_ids()), false))
  WITH CHECK (NOT coalesce(public.is_super_admin() AND organization_id=ANY(public.sandbox_org_ids()), false));

-- Không đổi chữ ký, quyền, bộ lọc sẵn có. Dừng nếu thân hàm khác bản đã kiểm.
DO $patch$
DECLARE
  target regprocedure;
  original text;
  src text;
  body text;
  entry record;
BEGIN
  FOR entry IN SELECT * FROM (VALUES
    ('public.v5_route_candidates(uuid)','6daa65abf2d8165f2c5fd830109fae38'),
    ('public.day_work_v1(uuid,jsonb)','7ef0027e53f5d62e44573a77ca8fea0a'),
    ('public.staff_day_team_v1(date,uuid)','1e764116e034ed5df64aeb21fd3db6ab'),
    ('public.staff_period_report_v1(date,date,uuid)','19731c7f7c9c5ad3074508e95fb0ab23')
  ) AS t(sig, expected) LOOP
    target := entry.sig::regprocedure;
    SELECT replace(prosrc,chr(13),''),replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT body,original
    FROM pg_proc WHERE oid=target;
    IF position('-- inspection-cycle-346-v1' IN body)>0 THEN CONTINUE; END IF;
    -- TEST còn bản thử 29/11, có bộ lọc vai trò riêng. Chỉ đổi lịch, giữ nguyên scope của mỗi đích.
    IF md5(body)<>entry.expected THEN
      IF target='public.v5_route_candidates(uuid)'::regprocedure AND md5(body)='d71c77a59ff1ddcf19fb57ee81f1253f' THEN
        original := replace(original,'LEAST(4, v_full_interval)','v_full_interval');
        original := replace(original,$old$WHEN p.mandatory THEN 'mandatory_full' $old$,'');
        original := replace(original,'v_org uuid := app_private.v5_salary_org_of_user_v1(p_user);','');
        original := replace(original,'public.get_salary_v5_config(v_org);','public.get_salary_v5_config(app_private.v5_salary_org_of_user_v1(p_user));');
      ELSIF target='public.staff_day_team_v1(date,uuid)'::regprocedure AND md5(body)='626bf68e6490b8c4256c10581ce93a97' THEN
        original := replace(original,$old$WHERE r->>'priority_label' = 'mandatory_full'
         OR (NOT (r->>'visited_today')::boolean AND ($old$,$new$WHERE NOT (r->>'visited_today')::boolean
        AND ($new$);
        original := replace(original,$old$        ))
    ), '[]'::jsonb);$old$,$new$        )
    ), '[]'::jsonb);$new$);
      ELSE
        RAISE EXCEPTION 'Unexpected function %',target;
      END IF;
    END IF;
    src := replace(original, E'\nDECLARE', E'\n-- inspection-cycle-346-v1\nDECLARE');
    IF target='public.v5_route_candidates(uuid)'::regprocedure THEN
      -- Mốc vận hành độc lập với lương. Giữ nhịp ngắn hơn nếu đã cấu hình.
      src := replace(src,'v_cfg JSONB := public.get_salary_v5_config(app_private.v5_salary_org_of_user_v1(p_user));',
        $new$v_org uuid := app_private.v5_salary_org_of_user_v1(p_user);
  v_cfg JSONB := public.get_salary_v5_config(v_org);
  v_cycle boolean := v_org='aaaa0000-0000-4000-8000-000000000001'::uuid
    AND p_user IN (SELECT app_private.staff_day_member_ids_v1(v_org,public.vn_local_date(now())));$new$);
      src := replace(src, $old$v_full_interval INT := COALESCE((v_cfg->'coverage_v5'->>'full_interval_days')::int, 7);$old$,
        $new$v_full_interval INT := CASE WHEN v_cycle THEN LEAST(6, COALESCE((v_cfg->'coverage_v5'->>'full_interval_days')::int, 6))
    ELSE COALESCE((v_cfg->'coverage_v5'->>'full_interval_days')::int, 7) END;$new$);
      src := replace(src,'bc.rooms_total > 0','bc.rooms_total > 0 AND (NOT coalesce(v_cycle,false) OR b.organization_id=v_org)');
      -- Chỉ ghép việc của người đi tòa. Lịch tự nhập dùng mã tòa nguyên từ, không khớp một phần.
      src := replace(src,') AS effective_sla,',$new$) AS effective_sla,
      CASE WHEN v_cycle AND x.d_full BETWEEN 4 AND v_full_interval-1 THEN
        CASE
          WHEN EXISTS (SELECT 1 FROM app_private.full_visit_notes n WHERE n.organization_id=v_org
            AND n.actor=p_user AND n.building_id=x.building_id AND n.work_day=v_today AND n.early) THEN 'full_tomorrow'
          WHEN EXISTS (SELECT 1 FROM app_private.full_visit_notes n WHERE n.organization_id=v_org
            AND n.actor=p_user AND n.building_id=x.building_id AND n.work_day=v_today-1 AND n.early) THEN 'full_return'
          WHEN EXISTS (
            SELECT 1 FROM public.jobs j WHERE j.organization_id=v_org AND j.building_id=x.building_id
              AND j.assignee_id=p_user AND (
                (j.status='IN_PROGRESS' AND (j.deadline IS NULL OR public.vn_local_date(j.deadline)<=v_today))
                OR (j.status='COMPLETED' AND public.vn_local_date(j.completion_time)=v_today))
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
$new$);
      src := replace(src,'WHEN c.last_touch_date IS NULL OR c.d_touch >= c.effective_sla THEN 1',
        $new$WHEN c.paired IN ('full_bundle','full_return') THEN 1
        WHEN c.last_touch_date IS NULL OR c.d_touch >= c.effective_sla THEN 1
        WHEN c.paired='full_tomorrow' THEN 3$new$);
      src := replace(src,$old$CASE p.bucket
      WHEN 0 THEN CASE WHEN p.last_full_date IS NULL THEN 'never_full' ELSE 'full_overdue' END
      WHEN 1 THEN 'visit_due'$old$,
        $new$CASE
      WHEN p.bucket=0 AND v_cycle THEN 'mandatory_full'
      WHEN p.bucket=0 THEN CASE WHEN p.last_full_date IS NULL THEN 'never_full' ELSE 'full_overdue' END
      WHEN p.paired IS NOT NULL THEN p.paired
      WHEN v_cycle AND p.d_full=v_full_interval-1 AND p.bucket=2 THEN 'full_upcoming'
      WHEN p.bucket=1 THEN 'visit_due'$new$);
      src := replace(src,$old$WHEN 2 THEN 'due_soon'
      WHEN 4 THEN 'checked_today'$old$,$new$WHEN p.bucket=2 THEN 'due_soon'
      WHEN p.bucket=4 THEN 'checked_today'$new$);
      src := replace(src,'CASE WHEN p.bucket = 0 THEN p.d_full ELSE p.d_touch END',
        $new$CASE WHEN p.paired IN ('full_bundle','full_return') THEN 0 ELSE 1 END,
    CASE WHEN p.bucket = 0 OR p.paired IS NOT NULL THEN p.d_full ELSE p.d_touch END$new$);
      IF src NOT LIKE '%AS paired,%' OR src NOT LIKE '%p.bucket=4%' OR src NOT LIKE '%THEN ''mandatory_full''%' OR src NOT LIKE '%LEAST(6,%' THEN RAISE EXCEPTION 'route patch'; END IF;
    ELSIF target='public.day_work_v1(uuid,jsonb)'::regprocedure THEN
      src := replace(src,$old$IF op='read' THEN$old$,$new$IF op='full_note' THEN
    IF who<>me OR d IS DISTINCT FROM today OR length(memo) NOT BETWEEN 1 AND 300
      OR p_org<>'aaaa0000-0000-4000-8000-000000000001'::uuid OR NOT (me=ANY(team))
      OR p_org IS DISTINCT FROM app_private.v5_salary_org_of_user_v1(me) THEN
      RAISE EXCEPTION 'day_denied' USING ERRCODE='42501';
    END IF;
    INSERT INTO app_private.full_visit_notes(organization_id,actor,work_day,building_id,note,early)
    SELECT p_org,me,today,c.building_id,memo,c.priority_bucket<>0
    FROM public.v5_route_candidates(me) c
    JOIN public.buildings b ON b.id=c.building_id AND b.organization_id=p_org
    WHERE c.building_id=(p->>'building')::uuid AND public.can_access_building(c.building_id)
      AND c.priority_label IN ('mandatory_full','full_bundle')
      AND (p->>'last_full')::date IS NOT DISTINCT FROM c.last_full_date;
    IF NOT FOUND THEN RAISE EXCEPTION 'day_stale' USING ERRCODE='PT409'; END IF;
    RETURN jsonb_build_object('saved',true);
  END IF;
  IF op='read' THEN$new$);
      src := replace(src,$old$'summary',(SELECT z.note$old$,$new$'full_notes',ARRAY(SELECT jsonb_build_object('building',n.building_id,'note',n.note)
        FROM app_private.full_visit_notes n WHERE n.organization_id=p_org AND n.actor=who AND n.work_day=d
          AND public.can_access_building(n.building_id)),
      'summary',(SELECT z.note$new$);
      IF src NOT LIKE '%''full_notes''%' OR src NOT LIKE '%op=''full_note''%' THEN RAISE EXCEPTION 'day patch'; END IF;
    ELSIF target='public.staff_day_team_v1(date,uuid)'::regprocedure THEN
      src := replace(src,$old$'due_remaining', ($old$,$new$'full_required', CASE WHEN v_org='aaaa0000-0000-4000-8000-000000000001'::uuid THEN
        (SELECT count(*) FROM jsonb_array_elements(v_route) r WHERE r->>'priority_label'='mandatory_full') END,
      'full_combined', CASE WHEN v_org='aaaa0000-0000-4000-8000-000000000001'::uuid THEN
        (SELECT count(*) FROM jsonb_array_elements(v_route) r WHERE r->>'priority_label' IN ('full_bundle','full_return')) END,
      'full_notes', ARRAY(SELECT jsonb_build_object('building',b.name,'note',n.note,'early',n.early)
        FROM app_private.full_visit_notes n JOIN public.buildings b ON b.id=n.building_id AND b.organization_id=v_org
        WHERE n.organization_id=v_org AND n.actor=v_member.user_id AND n.work_day=v_date AND b.id=ANY(v_buildings)),
      'due_remaining', ($new$);
      src := replace(src,$old$WHERE NOT (r->>'visited_today')::boolean
        AND ($old$,$new$WHERE (r->>'priority_label'='mandatory_full' AND (r->>'days_since_full')::int > (r->>'full_interval_days')::int)
        OR NOT (r->>'visited_today')::boolean AND ($new$);
      src := replace(src,$old$(r->>'last_touch_date' IS NULL
                  OR (r->>'days_since_touch')::int > (r->>'touch_sla_days')::int) AS is_touch$old$,
        $new$(r->>'priority_label' IS DISTINCT FROM 'mandatory_full' OR (r->>'days_since_full')::int <= (r->>'full_interval_days')::int)
                 AND (r->>'last_touch_date' IS NULL OR (r->>'days_since_touch')::int > (r->>'touch_sla_days')::int) AS is_touch$new$);
      IF src NOT LIKE '%''full_required''%' OR src NOT LIKE '%OR NOT (r->>''visited_today'')%' OR src NOT LIKE '%IS DISTINCT FROM ''mandatory_full''%' THEN RAISE EXCEPTION 'team patch'; END IF;
    ELSE
      -- Mỗi tòa một lần ở ngày thứ 7 của chu kỳ, cả khi đã kiểm bù. Không tính hồi tố.
      src := replace(src,$old$'full_passed', v_sess.full_passed,$old$,$new$'full_late_cycles', CASE WHEN v_org='aaaa0000-0000-4000-8000-000000000001'::uuid AND v_to>=date '2026-12-18' THEN (
          SELECT count(DISTINCT (s.building_id,s.session_date))
          FROM public.inspection_sessions s
          WHERE s.type='FULL' AND s.status='passed' AND s.building_id=ANY(v_buildings)
            AND s.building_id IN (SELECT (r->>'building_id')::uuid FROM jsonb_array_elements(v_route) r)
            AND s.session_date+7 BETWEEN greatest(p_from,date '2026-12-18') AND v_to
            AND NOT EXISTS (SELECT 1 FROM public.inspection_sessions z WHERE z.type='FULL' AND z.status='passed'
              AND z.building_id=s.building_id AND z.session_date BETWEEN s.session_date+1 AND s.session_date+6)
        ) END,
        'full_passed', v_sess.full_passed,$new$);
      IF src NOT LIKE '%''full_late_cycles''%' THEN RAISE EXCEPTION 'report patch'; END IF;
    END IF;
    IF src=original OR src NOT LIKE '%-- inspection-cycle-346-v1%' THEN RAISE EXCEPTION 'patch failed %',target; END IF;
    EXECUTE src;
  END LOOP;
END $patch$;
