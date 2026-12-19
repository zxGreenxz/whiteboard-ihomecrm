import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lit, psql } from './lib.mjs';
import { assertTestLease, markTestCleanupRequired, withTestCleanup } from './lock.mjs';

const demo = 'dddd0000-0000-4000-8000-000000000001';
const testProject = 'hzulujxgonszuleqticb';

// The ordinary DEMO staff roles have no report access. Give each disposable
// actor analysis on one already-visible building for this spec only.
export async function withPerformanceReaders({ context, env, lease }, run) {
  const { test, cred, url } = context;
  assert.equal(cred.testRef, testProject);
  assert.equal(url, 'https://' + testProject + '.supabase.co');
  assert.equal(env.FLEET_TARGET_ENV, 'TEST');
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  const batch = /^ci-fleet-(.+)-chunha@example[.]invalid$/.exec(env.FLEET_EMAIL_CHUNHA)?.[1];
  assert.ok(uuid.test(batch), 'Disposable TEST batch required');
  const readers = ['QUANLY', 'KETOAN'].map(role => {
    const id = env['FLEET_USER_ID_' + role];
    const email = env['FLEET_EMAIL_' + role];
    assert.ok(uuid.test(id) && email === 'ci-fleet-' + batch + '-' + role.toLowerCase() + '@example.invalid',
      'Disposable TEST reader must belong to this batch');
    return { id, email, grant: randomUUID() };
  });
  const reason = 'TEST business performance ' + randomUUID();
  const owner = Symbol(reason);
  await assertTestLease(lease, test);
  markTestCleanupRequired(lease, test, owner, () => ({
    kind: 'business-performance', project: testProject, organizationId: demo,
    managerOverrideId: readers[0].grant, accountantOverrideId: readers[1].grant,
  }));
  try {
    psql(test, `BEGIN;
      SET LOCAL lock_timeout='5s';
      DO $fixture$
      DECLARE
        org constant uuid := ${lit(demo)};
        member_id uuid;
        selected_scope uuid;
        reader record;
      BEGIN
        FOR reader IN SELECT * FROM (VALUES ${readers.map(r =>
          `(${lit(r.id)}::uuid,${lit(r.email)},${lit(r.grant)}::uuid)`).join(',')}) x(actor_id,email,override_id)
        LOOP
          SELECT m.id INTO STRICT member_id
          FROM public.organization_memberships m
          JOIN auth.users u ON u.id=m.user_id
          JOIN public.organizations o ON o.id=m.organization_id
          WHERE o.id=org AND o.is_demo AND m.status='ACTIVE' AND m.member_type='STAFF'
            AND m.user_id=reader.actor_id AND u.email=reader.email AND u.deleted_at IS NULL;

          SELECT s.id INTO STRICT selected_scope
          FROM public.authorization_scopes s JOIN public.buildings b ON b.id=s.building_id
          WHERE s.organization_id=org AND s.scope_type='BUILDING'
            AND b.organization_id=org AND NOT b.is_virtual AND b.deleted_at IS NULL
            AND (SELECT allowed FROM app_private.authorize_tenant_action_v3(reader.actor_id,org,'buildings.view',b.id,NULL))
            AND NOT (SELECT allowed FROM app_private.authorize_tenant_action_v3(reader.actor_id,org,'income_expenses.restricted_view',b.id,NULL))
          ORDER BY b.id LIMIT 1;

          INSERT INTO public.member_permission_overrides(id,organization_id,membership_id,permission_key,effect,scope_mode,reason,expires_at)
            VALUES(reader.override_id,org,member_id,'reports_finance.analysis','ALLOW','SCOPED',${lit(reason)},now()+interval '30 minutes');
          INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id)
            VALUES(org,reader.override_id,selected_scope);
        END LOOP;
      END $fixture$;
      COMMIT;`);
    await run();
  } finally {
    await withTestCleanup(lease, test, async (held, runSql) => {
      await assertTestLease(held, test);
      const ids = readers.map(r => lit(r.grant)).join(',');
      const own = `x.organization_id=${lit(demo)} AND x.id IN (${ids}) AND x.reason=${lit(reason)}
        AND x.permission_key='reports_finance.analysis' AND x.effect='ALLOW'`;
      await runSql(`BEGIN;
        DELETE FROM public.member_override_scopes s USING public.member_permission_overrides x
          WHERE s.override_id=x.id AND s.organization_id=x.organization_id AND ${own};
        DELETE FROM public.member_permission_overrides x WHERE ${own};
        COMMIT;`);
      const remaining = await runSql(`SELECT count(*) FROM public.member_permission_overrides WHERE id IN (${ids});`);
      assert.equal(remaining.trim(), '0', 'TEST report grants remain');
    }, owner);
  }
}
