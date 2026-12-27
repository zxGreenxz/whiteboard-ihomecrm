import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runDisposableLocalClusterMatrix } from '../network-center-disposable-db.mjs';

function helper(sql, declaration, delimiter = '$fn$;') {
  const start = sql.indexOf(declaration);
  const end = sql.indexOf(delimiter, start);
  assert.ok(start >= 0 && end > start, `Missing authorization helper ${declaration}`);
  return sql.slice(start, end + delimiter.length);
}

test('fleet details uses the caller scope and matches single-building reads within bounds', async (t) => {
  const [migration, authorization, cutover, baseline, platform, proof] = await Promise.all([
    readFile(new URL('../../supabase/migrations/20261226114002_network_center_fleet_details.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../supabase/migrations/20261018044046_toi_uu_ham_quyen_rls_v1.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../supabase/migrations/20260725210000_cutover_helper_bodies.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../supabase/baseline/schema.sql', import.meta.url), 'utf8'),
    readFile(new URL('./network-center-camera-alerts-platform.sql', import.meta.url), 'utf8'),
    readFile(new URL('./network-center-fleet-details-runtime.sql', import.meta.url), 'utf8'),
  ]);
  // The platform bootstrap aliases can_access_building to network_center.view.
  // Load the separate buildings.view check and its tenant guards from source.
  const guards = [
    helper(baseline, 'CREATE FUNCTION app_private.is_actor_offboarded_v1()', '$$;'),
    ...['public.is_super_admin', 'public.is_admin', 'public.has_full_building_scope', 'public.my_org_ids',
      'public.demo_user_ids', 'app_private.scope_covers_v3',
      'app_private.authorized_scope_v3', 'app_private.authorized_scope_all_v3', 'app_private.can_v3',
      'app_private.buildings_for_v3', 'public.accessible_building_ids', 'public.can_access_building',
    ].map((name) => helper(authorization, `CREATE OR REPLACE FUNCTION ${name}(`)),
    helper(cutover, 'create or replace function public.can_do_on_building('),
    helper(cutover, 'create or replace function public.permitted_building_ids('),
    'ALTER TABLE public.buildings ENABLE ROW LEVEL SECURITY;',
    'GRANT SELECT ON public.buildings TO authenticated;',
    ...['buildings_hide_demo_admin', 'buildings_hide_sandbox_admin', 'buildings_select_rbac',
      'buildings_super_admin_all',
    ].map((name) => helper(baseline, `CREATE POLICY ${name} ON public.buildings `, ';')),
  ];

  const stats = await runDisposableLocalClusterMatrix({
    buildSql: ({ localProof }) => `
      DO $bind$ BEGIN
        IF NOT EXISTS (SELECT FROM app_private.network_center_disposable_proof
                       WHERE proof_nonce = '${localProof.proofNonce}') THEN
          RAISE EXCEPTION 'Wrong disposable target';
        END IF;
      END $bind$;
      BEGIN;
      SET LOCAL track_functions = 'all';
      ${platform}
      ${guards.join('\n')}
      CREATE TEMP TABLE original_helpers AS
        SELECT oid, proowner, proacl FROM pg_proc
        WHERE oid IN ('app_private.network_center_list_fleet_base_v1()'::regprocedure,
                      'app_private.network_center_require_view_v1(uuid)'::regprocedure);
      ${migration}
      ${migration}
      DO $acl$ BEGIN
        IF (SELECT count(*) FROM original_helpers o JOIN pg_proc p USING (oid)
            WHERE p.proowner = o.proowner AND p.proacl IS NOT DISTINCT FROM o.proacl) <> 2 THEN
          RAISE EXCEPTION 'Changed read helper identity or privileges';
        END IF;
      END $acl$;
      ${proof}
      ROLLBACK;
      SELECT 'FLEET_DETAILS_PROOF_OK';
    `,
    parseVerdict: (output) => {
      const lines = output.trim().split(/\r?\n/u);
      assert.equal(lines.at(-1), 'FLEET_DETAILS_PROOF_OK');
      const stats = lines.filter((line) => line.startsWith('FLEET_STATS='));
      assert.equal(stats.length, 2, 'Missing comparison with get_building');
      return stats.map((line) => JSON.parse(line.slice('FLEET_STATS='.length)));
    },
  });
  for (const sample of stats) {
    assert.ok(sample.batchBytes > 0 && sample.batchBytes < sample.singleBytes);
    assert.equal(sample.profiles.batch.calls.can_do_on_building, 24);
    assert.equal(sample.profiles.batch.calls.can_access_building, 24);
    assert.equal(sample.profiles.batch.calls.network_center_get_building_v1, 0);
    t.diagnostic(`24 buildings, disposable PostgreSQL only: ${JSON.stringify(sample)}`);
  }
});
