-- Kế hoạch vận hành theo người. Tách khỏi jobs và sổ công: không tạo phiếu, không ghi lương.
-- Một lịch / người nhận. Lần đến hạn được suy ra cả khi nhân viên không mở máy.
CREATE TABLE IF NOT EXISTS app_private.day_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  created_by uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  phone text NOT NULL CHECK (phone ~ '^\+?[0-9]{8,15}$'),
  trade text NOT NULL CHECK (length(btrim(trade)) BETWEEN 1 AND 80),
  UNIQUE (organization_id, phone),
  UNIQUE (organization_id, id)
);
CREATE TABLE IF NOT EXISTS app_private.day_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  author uuid NOT NULL,
  assignee uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  contact uuid,
  urgent boolean NOT NULL DEFAULT false,
  starts date NOT NULL,
  freq text NOT NULL CHECK (freq IN ('once','daily','weekly','monthly')),
  step int NOT NULL CHECK (step >= 1 AND step <= CASE freq WHEN 'daily' THEN 365 WHEN 'weekly' THEN 52 ELSE 1 END),
  slot int NOT NULL CHECK (slot >= 1 AND slot <= CASE freq WHEN 'monthly' THEN 31 WHEN 'weekly' THEN 7 ELSE 1 END),
  first_min int NOT NULL CHECK (first_min BETWEEN 0 AND 1439),
  times int NOT NULL CHECK (times BETWEEN 1 AND 20),
  gap int NOT NULL CHECK (gap BETWEEN 1 AND 1440),
  CHECK (first_min + (times-1)*gap < 1440),
  skipped datemultirange NOT NULL DEFAULT '{}',
  paused_from date,
  stopped_from date,
  revision int NOT NULL DEFAULT 0,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, contact) REFERENCES app_private.day_contacts(organization_id, id)
);
CREATE INDEX IF NOT EXISTS day_plans_person ON app_private.day_plans (organization_id, assignee, starts);
CREATE TABLE IF NOT EXISTS app_private.day_actions (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  actor uuid NOT NULL,
  plan uuid,
  work_day date NOT NULL,
  state text NOT NULL CHECK (state IN ('confirmed','blocked','reported','done','redo','approved','cancelled')),
  note text NOT NULL DEFAULT '' CHECK (length(note)<=500),
  happened timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((state='confirmed') = (plan IS NULL)),
  FOREIGN KEY (organization_id,plan) REFERENCES app_private.day_plans(organization_id,id)
);
CREATE INDEX IF NOT EXISTS day_actions_latest ON app_private.day_actions(plan,work_day,seq DESC);
CREATE UNIQUE INDEX IF NOT EXISTS day_confirm_once ON app_private.day_actions(organization_id,actor,work_day) WHERE plan IS NULL;

-- Chỉ RPC được thao tác, chặn truy cập trực tiếp qua PostgREST.
REVOKE ALL ON app_private.day_plans, app_private.day_actions, app_private.day_contacts FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE app_private.day_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.day_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.day_actions ENABLE ROW LEVEL SECURITY;
DO $policies$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['day_plans','day_contacts','day_actions'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON app_private.%I', t || '_hide_sandbox_admin', t);
    EXECUTE format('CREATE POLICY %I ON app_private.%I AS RESTRICTIVE FOR ALL TO authenticated
      USING (NOT COALESCE(public.is_super_admin() AND organization_id=ANY(public.sandbox_org_ids()),false))
      WITH CHECK (NOT COALESCE(public.is_super_admin() AND organization_id=ANY(public.sandbox_org_ids()),false))', t || '_hide_sandbox_admin',t);
  END LOOP;
END $policies$;

CREATE OR REPLACE FUNCTION app_private.day_due_v1(r app_private.day_plans, d date)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT d >= r.starts AND (r.stopped_from IS NULL OR d < r.stopped_from)
    AND (r.paused_from IS NULL OR d < r.paused_from) AND NOT (r.skipped @> d)
    AND CASE r.freq
      WHEN 'once' THEN d=r.starts
      WHEN 'daily' THEN (d-r.starts)%r.step=0
      WHEN 'weekly' THEN extract(isodow FROM d)=r.slot AND ((d-r.starts)/7)%r.step=0
      WHEN 'monthly' THEN extract(day FROM d)=least(r.slot, extract(day FROM date_trunc('month',d::timestamp)+interval '1 month - 1 day'))
      ELSE false END
$$;
REVOKE ALL ON FUNCTION app_private.day_due_v1(app_private.day_plans,date) FROM PUBLIC, anon, authenticated, service_role;

-- Không nhận actor/role/ngày hiện tại từ trình duyệt. Mọi thao tác khoá hàng lịch và kiểm phiên bản.
CREATE OR REPLACE FUNCTION public.day_work_v1(p_org uuid, p jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  me uuid := auth.uid();
  owner_ok boolean;
  team uuid[];
  today date;
  who uuid := coalesce((p->>'who')::uuid,me);
  d date := (p->>'date')::date;
  op text := p->>'op';
  memo text := btrim(coalesce(p->>'note',''));
  r app_private.day_plans;
  prev app_private.day_actions;
  target uuid;
  targets uuid[];
  ids uuid[] := '{}';
  new_id uuid;
  result jsonb;
BEGIN
  IF me IS NULL OR p_org IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.organization_memberships m
    WHERE m.organization_id=p_org AND m.user_id=me AND m.status='ACTIVE'
  ) OR coalesce(public.is_super_admin() AND p_org=ANY(public.sandbox_org_ids()),false) THEN
    RAISE EXCEPTION 'day_denied' USING ERRCODE='42501';
  END IF;
  today := public.org_today_v1(p_org);
  owner_ok := coalesce(app_private.ie_actor_is_company_owner_v1(p_org,me),false);
  team := ARRAY(SELECT x FROM app_private.staff_day_member_ids_v1(p_org,today) x WHERE x IS NOT NULL);
  IF today IS NULL OR (NOT owner_ok AND NOT (me=ANY(team)))
     OR (who<>me AND (NOT owner_ok OR NOT (who=ANY(team)))) THEN
    RAISE EXCEPTION 'day_denied' USING ERRCODE='42501';
  END IF;

  IF op='read' THEN
    d := coalesce(d,today);
    IF NOT isfinite(d) OR d>today+3660 THEN RAISE EXCEPTION 'day_date'; END IF;
    WITH visible AS MATERIALIZED (
      SELECT a.* FROM app_private.day_plans a WHERE a.organization_id=p_org AND
        (a.assignee=who OR (who=me AND owner_ok AND a.author=me AND a.assignee=ANY(team)))
    ), occurrences AS (
      SELECT a.id, a.starts+n AS day, e.seq, CASE WHEN e.state='approved' THEN
          (SELECT z.note FROM app_private.day_actions z WHERE z.plan=a.id AND z.work_day=a.starts+n AND z.state='reported' ORDER BY z.seq DESC LIMIT 1)
          ELSE e.note END AS note, e.happened, coalesce(e.state,'open') AS state
      FROM visible a
      CROSS JOIN LATERAL generate_series(
        CASE WHEN d=today THEN 0 ELSE d-a.starts END,
        CASE WHEN a.freq='once' THEN least(0,d-a.starts) ELSE d-a.starts END
      ) n
      LEFT JOIN LATERAL (
        SELECT z.* FROM app_private.day_actions z WHERE z.plan=a.id AND z.work_day=a.starts+n
        ORDER BY z.seq DESC LIMIT 1
      ) e ON true
      WHERE app_private.day_due_v1(a,a.starts+n)
        -- Báo kết quả kết thúc lần việc ngay. Chỉ việc được trả lại mới trở thành việc tồn.
        AND (a.starts+n=d OR coalesce(e.state,'open') NOT IN ('reported','approved','done','cancelled')
             OR (e.happened AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=d)
    )
    SELECT jsonb_build_object(
      'today',today,'who',who,'owner',owner_ok,
      'members',CASE WHEN owner_ok THEN ARRAY(SELECT app_private.staff_day_user_v1(u) FROM unnest(team) u WHERE u<>me) ELSE '{}'::jsonb[] END,
      'contacts',ARRAY(SELECT jsonb_build_object('id',c.id,'name',c.name,'trade',c.trade,'phone',c.phone)
        FROM app_private.day_contacts c WHERE c.organization_id=p_org ORDER BY c.name),
      'summary',(SELECT z.note FROM app_private.day_actions z WHERE z.organization_id=p_org AND z.actor=who AND z.work_day=d AND z.plan IS NULL),
      'confirmed',(SELECT z.happened FROM app_private.day_actions z WHERE z.organization_id=p_org AND z.actor=who AND z.work_day=d AND z.plan IS NULL),
      'rules',ARRAY(SELECT to_jsonb(a)-'skipped'-'organization_id' FROM visible a
        WHERE (a.freq<>'once' AND a.stopped_from IS NULL) OR a.id IN (SELECT o.id FROM occurrences o)),
      'items',ARRAY(SELECT to_jsonb(o) FROM occurrences o)
    ) INTO result;
    RETURN result;
  END IF;

  IF op='contact' THEN
    INSERT INTO app_private.day_contacts(organization_id,created_by,name,phone,trade)
    VALUES(p_org,me,btrim(p->>'name'),p->>'phone',btrim(p->>'trade')) RETURNING id INTO new_id;
    RETURN jsonb_build_object('saved',true,'id',new_id);
  END IF;

  IF op='confirm' THEN
    IF d IS DISTINCT FROM today OR NOT EXISTS (
      SELECT 1 FROM app_private.day_plans a WHERE a.organization_id=p_org AND a.assignee=me
        AND app_private.day_due_v1(a,today) AND NOT EXISTS (
          SELECT 1 FROM app_private.day_actions z WHERE z.plan=a.id AND z.work_day=today AND z.state='cancelled')
    ) AND memo='' THEN RAISE EXCEPTION 'day_plan_required'; END IF;
    INSERT INTO app_private.day_actions(organization_id,actor,work_day,state,note)
    VALUES(p_org,me,today,'confirmed',memo);
    RETURN jsonb_build_object('saved',true);
  END IF;

  IF op IN ('create','replace') THEN
    IF d IS NULL OR d<today OR d>today+3660 THEN RAISE EXCEPTION 'day_date'; END IF;
    IF op='replace' THEN
      SELECT * INTO r FROM app_private.day_plans a WHERE a.id=(p->>'id')::uuid
        AND a.organization_id=p_org AND a.author=me AND a.stopped_from IS NULL FOR UPDATE;
      IF NOT FOUND OR r.freq='once' OR r.paused_from IS NOT NULL OR r.revision IS DISTINCT FROM (p->>'revision')::int OR d<>greatest(today+1,r.starts) THEN
        RAISE EXCEPTION 'day_stale' USING ERRCODE='PT409';
      END IF;
      UPDATE app_private.day_plans SET stopped_from=d, revision=revision+1 WHERE id=r.id;
      targets := ARRAY[r.assignee];
    ELSE
      targets := ARRAY(SELECT DISTINCT value::uuid FROM jsonb_array_elements_text(p->'targets'));
      IF cardinality(targets)=0 THEN targets:=ARRAY[me]; END IF;
    END IF;
    FOREACH target IN ARRAY targets LOOP
      IF target IS NULL OR (target<>me AND (NOT owner_ok OR NOT (target=ANY(team)))) THEN
        RAISE EXCEPTION 'day_denied' USING ERRCODE='42501';
      END IF;
      INSERT INTO app_private.day_plans(organization_id,author,assignee,title,contact,urgent,starts,freq,step,slot,first_min,times,gap)
      VALUES(p_org,me,target,btrim(p->>'title'),(p->>'contact')::uuid,(p->>'urgent')::boolean,d,p->>'freq',
        (p->>'step')::int,(p->>'slot')::int,(p->>'first_min')::int,(p->>'times')::int,(p->>'gap')::int)
      RETURNING id INTO new_id;
      ids := array_append(ids,new_id);
    END LOOP;
    RETURN jsonb_build_object('saved',true,'ids',ids);
  END IF;

  SELECT * INTO r FROM app_private.day_plans a WHERE a.id=(p->>'id')::uuid AND a.organization_id=p_org
    AND (a.assignee=me OR (owner_ok AND a.author=me AND a.assignee=ANY(team))) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'day_denied' USING ERRCODE='42501'; END IF;
  IF op IN ('pause','resume','stop') THEN
    IF r.author<>me OR r.freq='once' THEN RAISE EXCEPTION 'day_denied' USING ERRCODE='42501'; END IF;
    IF r.stopped_from IS NOT NULL OR r.revision IS DISTINCT FROM (p->>'revision')::int
       OR (op='resume' AND r.paused_from IS NULL) OR (op='pause' AND r.paused_from IS NOT NULL)
      THEN RAISE EXCEPTION 'day_stale' USING ERRCODE='PT409'; END IF;
    UPDATE app_private.day_plans SET revision=revision+1,
      paused_from=CASE op WHEN 'pause' THEN today+1 WHEN 'resume' THEN NULL ELSE paused_from END,
      skipped=CASE WHEN op='resume' AND paused_from<today THEN skipped+datemultirange(daterange(paused_from,today)) ELSE skipped END,
      stopped_from=CASE WHEN op='stop' THEN today+1 ELSE stopped_from END WHERE id=r.id;
    RETURN jsonb_build_object('saved',true);
  END IF;
  IF d IS NULL OR d>today OR NOT app_private.day_due_v1(r,d) THEN RAISE EXCEPTION 'day_date'; END IF;
  IF op IN ('done','reported') AND NOT EXISTS (
    SELECT 1 FROM app_private.day_actions z WHERE z.actor=me AND z.organization_id=p_org AND z.work_day=today AND z.plan IS NULL
  ) THEN RAISE EXCEPTION 'day_confirm_first' USING ERRCODE='PT409'; END IF;
  SELECT * INTO prev FROM app_private.day_actions z WHERE z.plan=r.id AND z.work_day=d ORDER BY z.seq DESC LIMIT 1;
  IF prev.seq IS DISTINCT FROM (p->>'seq')::bigint OR prev.state IN ('done','cancelled') THEN
    RAISE EXCEPTION 'day_stale' USING ERRCODE='PT409';
  END IF;
  IF NOT coalesce((
    (me=r.assignee AND coalesce(prev.state,'open') IN ('open','blocked','redo') AND
      (op='blocked' OR (op='done' AND r.author=me) OR (op='reported' AND r.author<>me)))
    OR (me=r.author AND owner_ok AND me<>r.assignee AND prev.state IN ('reported','approved') AND op='redo')
    OR (me=r.author AND op='cancelled' AND coalesce(prev.state,'open') IN ('open','blocked','redo'))
  ),false) THEN RAISE EXCEPTION 'day_denied' USING ERRCODE='42501'; END IF;
  IF (op IN ('blocked','reported','redo','cancelled') OR (op='done' AND r.contact IS NOT NULL)) AND memo='' THEN
    RAISE EXCEPTION 'day_note_required';
  END IF;
  INSERT INTO app_private.day_actions(organization_id,actor,plan,work_day,state,note)
    VALUES(p_org,me,r.id,d,op,memo);
  RETURN jsonb_build_object('saved',true);
END $fn$;
ALTER FUNCTION public.day_work_v1(uuid,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.day_work_v1(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.day_work_v1(uuid,jsonb) TO authenticated;
