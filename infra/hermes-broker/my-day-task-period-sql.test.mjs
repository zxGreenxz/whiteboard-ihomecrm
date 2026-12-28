import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { domainInput, domainResult } from './domain-contract.mjs';

const migration = file => readFileSync(new URL('../../supabase/migrations/' + file, import.meta.url), 'utf8');
const base = migration('20261220051031_hermes_my_day_v1.sql');
const patch = migration('20261227200203_hermes_my_day_task_period_v1.sql');
const id = n => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const userId = id('1'), organizationId = id('2'), starter = id('3'), other = id('4');
const identity = { row: { userId, organizationId } };
const binding = { connectionId: id('5'), tokenDigest: 'a'.repeat(64), expectedEpoch: 1,
  expectedSessionRevision: 1, expectedPolicyVersion: 0, expectedMembershipId: id('6'), expectedAuthorizationVersion: 1 };
const domain = 'my_day', date = '2024-05-05';
const report = domainInput(domain, { section: 'report', date });
const week = domainInput(domain, { section: 'task_period', fromDate: '2024-04-29', date });

// The two migrations run verbatim. Synthetic scope + UI dependencies model the
// admission decision and report shape, not production JWTs, payroll or job SQL.
const fixture = `
  CREATE ROLE anon;
  CREATE ROLE authenticated;
  CREATE ROLE service_role;
  CREATE ROLE hermes_store_executor;
  CREATE SCHEMA auth;
  CREATE SCHEMA app_private;
  GRANT USAGE ON SCHEMA auth TO authenticated;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${userId}'::uuid $$;
  CREATE FUNCTION public.vn_local_date(timestamptz) RETURNS date LANGUAGE sql STABLE AS
    $$ SELECT ($1 AT TIME ZONE 'Asia/Ho_Chi_Minh')::date $$;
  CREATE FUNCTION public.org_today_v1(uuid) RETURNS date LANGUAGE sql STABLE AS
    $$ SELECT public.vn_local_date(now()) $$;

  CREATE TABLE app_private.hermes_connections (
    id uuid, organization_id uuid, user_id uuid, permission_mode text, scope_mode text,
    excluded_read text[], tasks_view boolean, overlay_org boolean
  );
  INSERT INTO app_private.hermes_connections VALUES
    ('${binding.connectionId}', '${organizationId}', '${userId}', 'inherit_crm', 'unrestricted', '{}', true, true);
  CREATE FUNCTION app_private.hermes_w2_scope_v1(jsonb,text,jsonb,text) RETURNS jsonb LANGUAGE plpgsql AS $$
  BEGIN
    IF $1 IS DISTINCT FROM '${JSON.stringify(binding)}'::jsonb OR $2 <> 'report'
      OR $3->>'report' IS DISTINCT FROM 'tasks_board' OR $4 <> 'authenticated'
      OR NOT EXISTS (SELECT FROM app_private.hermes_connections WHERE tasks_view)
    THEN RAISE insufficient_privilege; END IF;
    RETURN (SELECT jsonb_build_object('connectionId',id,'organizationId',organization_id,'report','tasks_board',
      'ctx',jsonb_build_object('permission','tasks.view','userId',user_id,'overlayOrg',overlay_org))
      FROM app_private.hermes_connections);
  END $$;

  CREATE TABLE app_private.roster(org uuid, person uuid, label text, joined date, owner_flag boolean);
  INSERT INTO app_private.roster VALUES
    ('${organizationId}', '${userId}', 'An', '2024-01-01', true),
    ('${organizationId}', '${starter}', 'Bình', '2024-05-02', false),
    ('${other}', '${id('7')}', 'Ngoài công ty', '2024-01-01', true);
  CREATE FUNCTION app_private.org_active_member_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS
    $$ SELECT EXISTS (SELECT FROM app_private.roster WHERE org=$1 AND person=$2) $$;
  CREATE FUNCTION app_private.ie_actor_is_company_owner_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS
    $$ SELECT owner_flag FROM app_private.roster WHERE org=$1 AND person=$2 $$;
  CREATE FUNCTION app_private.staff_day_member_ids_v1(uuid,date) RETURNS SETOF uuid LANGUAGE sql AS
    $$ SELECT person FROM app_private.roster WHERE org=$1 AND joined<=$2 $$;

  CREATE TABLE public.salary_attendance_day(user_id uuid, work_date date, organization_id uuid);
  ALTER TABLE public.salary_attendance_day ENABLE ROW LEVEL SECURITY;
  GRANT SELECT ON public.salary_attendance_day TO authenticated;
  CREATE POLICY own_org ON public.salary_attendance_day FOR SELECT TO authenticated
    USING (organization_id='${organizationId}');
  CREATE TABLE public.salary_streak_state(user_id uuid, period_month date, organization_id uuid);
  CREATE TABLE app_private.fixture_jobs(person uuid, work_date date, on_time boolean);
  INSERT INTO app_private.fixture_jobs VALUES
    ('${userId}','2024-04-28',false), ('${userId}','2024-04-29',true), ('${userId}','2024-04-30',false),
    ('${userId}','2024-05-05',true), ('${userId}','2024-05-06',true), ('${starter}','2024-05-03',false);

  -- The UI uses the roster at the end of the period. Return the opposite order
  -- from the new API and extra private fields that must never appear there.
  CREATE FUNCTION public.staff_period_report_v1(p_from date,p_to date,p_org uuid DEFAULT NULL)
    RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  DECLARE members jsonb;
  BEGIN
    IF NOT coalesce(app_private.ie_actor_is_company_owner_v1(p_org,auth.uid()),false)
    THEN RAISE insufficient_privilege; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'user', jsonb_build_object('id',r.person,'name',r.label),
      'metrics',jsonb_build_object('jobs_total',j.total,'jobs_on_time',j.done,'gps_missing',4,'flagged',2),
      'overdue',jsonb_build_object('times',3), 'review',jsonb_build_object('note','riêng tư'))
      ORDER BY r.person DESC),'[]') INTO members
    FROM app_private.roster r CROSS JOIN LATERAL (
      SELECT count(*) total, count(*) FILTER (WHERE on_time) done FROM app_private.fixture_jobs
      WHERE person=r.person AND work_date BETWEEN p_from AND p_to
    ) j WHERE r.org=p_org AND r.joined<=p_to;
    RETURN jsonb_build_object('organization_id',p_org,'from',p_from,'to',p_to,'measured_to',p_to,
      'is_month',false,'as_of',now(),'members',members)
      || coalesce(nullif(current_setting('fixture.override',true),'')::jsonb,'{}'::jsonb);
  END $$;
  REVOKE ALL ON FUNCTION public.staff_period_report_v1(date,date,uuid) FROM PUBLIC,anon,service_role;
  GRANT EXECUTE ON FUNCTION public.staff_period_report_v1(date,date,uuid) TO authenticated;
`;

test('hermes_my_day_v1: report cũ và task_period qua đúng vai trò authenticated', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  // Every scenario resets both data changes and SET LOCAL ROLE, including SQL errors.
  async function isolated(setup, operation) {
    await db.exec('BEGIN');
    try {
      if (setup) await db.exec(setup);
      return await operation();
    } finally {
      await db.exec('ROLLBACK');
    }
  }
  const invoke = (input, { setup = '', role = 'authenticated', credentials = binding } = {}) =>
    isolated(setup, async () => {
      await db.exec(`SET LOCAL ROLE ${role}`);
      return (await db.query('SELECT public.hermes_my_day_v1($1::jsonb,$2,$3::jsonb) AS doc',
        [JSON.stringify(credentials), domain, JSON.stringify(input)])).rows[0].doc;
    });
  const read = async (input, opts) => {
    const doc = await invoke(input, opts);
    assert.deepEqual(domainResult(domain, doc, identity, input), doc);
    return doc;
  };
  const acl = async () => (await db.query(`
    SELECT proname, prosecdef, pg_get_userbyid(proowner) AS owner,
      ARRAY(SELECT pg_get_userbyid(a.grantee) FROM aclexplode(proacl) a ORDER BY 1) AS grants,
      has_function_privilege('authenticated',p.oid,'EXECUTE') AS allowed,
      has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('service_role',p.oid,'EXECUTE')
        OR has_function_privilege('hermes_store_executor',p.oid,'EXECUTE') AS excess
    FROM pg_proc p WHERE proname IN ('hermes_my_day_v1','hermes_day_access_v1','hermes_day_rows_v1')
    ORDER BY proname`)).rows;
  await db.exec(fixture);
  await db.exec(base);
  const old = await read(report);
  assert.deepEqual(old.items, [
    { userId: starter, name: 'Bình', jobs: 1, onTime: 0, gps_missing: 4, flagged: 2, overdue: 3 },
    { userId, name: 'An', jobs: 1, onTime: 1, gps_missing: 4, flagged: 2, overdue: 3 },
  ]);
  await assert.rejects(invoke(week), { code: '22023' });
  const before = await acl();
  assert.deepEqual(before, ['hermes_day_access_v1','hermes_day_rows_v1','hermes_my_day_v1'].map(proname => ({
    proname, prosecdef: proname === 'hermes_day_access_v1', owner: 'postgres',
    grants: ['authenticated','postgres'], allowed: true, excess: false,
  })));
  await db.exec(base);
  await db.exec(patch);
  const after = await read(week);
  await db.exec(patch);

  await t.test('Áp lặp giữ dữ liệu tháng trước đây, digest tuần và quyền từng hàm', async () => {
    assert.deepEqual(await acl(), before);
    const monthly = await read(report);
    assert.deepEqual({ ...monthly, fetchedAt: old.fetchedAt }, old);
    assert.equal((await read(week)).digest, after.digest);
    assert.deepEqual((await db.query(`SELECT has_schema_privilege('authenticated','app_private','USAGE') AS member,
      has_schema_privilege('anon','app_private','USAGE') AS anon`)).rows[0], { member: false, anon: false });
    for (const role of ['anon','service_role','hermes_store_executor']) {
      await assert.rejects(invoke(week, { role }), { code: '42501' });
    }
    await assert.rejects(isolated('SET LOCAL ROLE authenticated', () =>
      db.query(`SELECT app_private.hermes_day_rows_v1($1,'my_day',$2)`, [organizationId, JSON.stringify(week)])),
      { code: '42501' });
  });

  await t.test('Tuần vắt tháng, số liệu hai đầu, thứ tự và dấu nhận diện toàn bộ các trang', async () => {
    assert.deepEqual(after.period, { from: week.fromDate, to: date, measured_to: date, as_of: after.fetchedAt });
    assert.deepEqual(after.items, [
      { userId, name: 'An', jobs_total: 3, jobs_done_ontime: 2 },
      { userId: starter, name: 'Bình', jobs_total: 1, jobs_done_ontime: 0 },
    ]);
    const first = { ...week, limit: 1 };
    for (const offset of [0,1,2]) {
      const page = await read({ ...first, offset });
      assert.deepEqual(page.items, after.items.slice(offset, offset + 1));
      assert.equal(page.digest, after.digest);
      assert.equal(page.nextOffset, offset === 0 ? 1 : null);
    }
    const changed = await read(first, { setup: `UPDATE app_private.fixture_jobs SET on_time=true WHERE person='${starter}'` });
    assert.deepEqual(changed.items, after.items.slice(0,1));
    assert.notEqual(changed.digest, after.digest);
    const one = await read({ ...week, fromDate: date });
    assert.deepEqual(one.items.map(r => r.jobs_total), [1,0]);
    assert.notEqual(one.digest, after.digest);
  });

  await t.test('Cả connector lẫn RPC từ chối kỳ sai và mọi userId, kể cả null hoặc chính chủ', async () => {
    for (const change of [{ fromDate:'2024-04-28' }, { fromDate:'2024-05-06' }, { fromDate:'2024-04-31' },
      { fromDate:'2024-4-29' }, { fromDate:null }, { date:null }, { date:'9999-12-31', fromDate:'9999-12-30' },
      { userId }, { userId:starter }, { userId:null }, { limit:41 }, { offset:-1 }, { organizationId }]) {
      const invalid = { ...week, ...change };
      assert.throws(() => domainInput(domain, invalid));
      await assert.rejects(invoke(invalid), { code:'22023' }, JSON.stringify(change));
    }
    await assert.rejects(invoke({ ...report, fromDate:week.fromDate }), { code:'22023' });
  });

  await t.test('Từ chối sau khi mất quyền chủ, tasks.view, tòa, kết nối hoặc phiên hợp lệ', async () => {
    for (const setup of [
      'UPDATE app_private.roster SET owner_flag=false',
      'UPDATE app_private.hermes_connections SET tasks_view=false',
      'UPDATE app_private.hermes_connections SET overlay_org=false',
      "UPDATE app_private.hermes_connections SET scope_mode='buildings'",
      "UPDATE app_private.hermes_connections SET permission_mode='fixed'",
      "UPDATE app_private.hermes_connections SET excluded_read=ARRAY['tasks.view']",
    ]) await assert.rejects(invoke(week, { setup }), { code:'42501' }, setup);
    await assert.rejects(invoke(week, { credentials: { ...binding, expectedEpoch:2 } }), { code:'42501' });
  });

  await t.test('Người mới ngày 2/5 có chấm công ngoài công ty ngày 30/4, kể cả khi RLS ẩn', async () => {
    const attendance = (who, day, org) =>
      `INSERT INTO public.salary_attendance_day VALUES ('${who}','${day}','${org}')`;
    const setup = attendance(starter,'2024-04-30',other);
    await isolated(setup, async () => {
      await db.exec('SET LOCAL ROLE authenticated');
      assert.equal((await db.query('SELECT FROM public.salary_attendance_day')).rows.length, 0);
    });
    for (const endpoint of [week.fromDate,date]) await read({ ...report, date:endpoint }, { setup });
    await assert.rejects(invoke(week, { setup }), { code:'42501' });
    await read(week, { setup:attendance(starter,'2024-04-30',organizationId) });
    await read(week, { setup:attendance(starter,'2024-04-28',other) });
    await assert.rejects(invoke(week, { setup:attendance(userId,'2024-04-20',other) }), { code:'42501' });
  });

  await t.test('Thay đổi dữ liệu nguồn bất hợp lệ không tạo báo cáo một phần', async () => {
    const member = { user:{ id:userId, name:'An' }, metrics:{ jobs_total:1,jobs_on_time:1 } };
    for (const override of [{ organization_id:other }, { from:'2024-04-30' }, { to:'2024-05-04' },
      { measured_to:'2024-05-04' }, { as_of:null }, { members:null }, { members:[member,member] },
      { members:[member,{ user:{ id:starter }, metrics:{ jobs_total:1, jobs_on_time:2 } }] }]) {
      const setup = `SET LOCAL fixture.override = '${JSON.stringify(override)}'`;
      await assert.rejects(invoke({ ...week, limit:1 }, { setup }),
        { code:override.organization_id ? '42501' : 'PT409' });
    }
  });

  await t.test('Áp lặp dừng khi quyền USAGE, EXECUTE hay thân hàm bị lệch', async () => {
    for (const setup of [
      'GRANT USAGE ON SCHEMA app_private TO authenticated',
      'GRANT EXECUTE ON FUNCTION public.hermes_my_day_v1(jsonb,text,jsonb) TO service_role',
      `DO $mut$ BEGIN EXECUTE replace(pg_get_functiondef(
        'app_private.hermes_day_access_v1(jsonb,uuid,jsonb,text)'::regprocedure),
        'gate jsonb;', 'gate jsonb; -- changed'); END $mut$`,
    ]) await assert.rejects(isolated(setup, () => db.exec(patch)), { code:'55000' });
    assert.deepEqual(await acl(), before);
  });
});
