import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { WEB_ACTIONS_SPEC } from '../../infra/hermes-broker/web-action-spec.mjs';
import { WEB_ID_SOURCES } from '../../infra/hermes-broker/web-id-sources.mjs';
import { DOMAIN_READS } from '../../infra/hermes-broker/domain-contract.mjs';
import { W2 } from '../../infra/hermes-broker/wave2-registry.mjs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r', '');
const migration = name => read('../../supabase/migrations/' + name + '.sql');
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const sql = s => s.replace(/@(\d+)/g, (_, n) => id(n));
function block(source, start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i);
  assert(i >= 0 && j > i, start);
  return source.slice(i, j + end.length) + '\n';
}
const fn = (source, name) => block(source, 'CREATE OR REPLACE FUNCTION ' + name + '(', '$fn$;');
const denied = (run, code = '42501') => assert.rejects(run, e => e.code === code);

test('Every web UUID has exactly one source with the advertised output key', () => {
  const uuids = WEB_ACTIONS_SPEC.flatMap(({ id, fields }) => Object.keys(fields)
    .filter(key => fields[key][0] === 'uuid').map(key => 'web_' + id + '.' + key));
  const mapped = [];
  for (const [action, fields] of Object.entries(WEB_ID_SOURCES)) {
    for (const [field, { tool, report, page, key }] of Object.entries(fields)) {
      mapped.push(action + '.' + field);
      if (tool === 'lookup') assert.equal(key, 'id');
      else if (tool === 'crm_action_list') {
        assert(['web_templates.edit', 'web_templates.delete'].includes(action));
        assert.deepEqual([page, field, key], ['web:templates', 'id', 'id']);
      } else {
        assert(tool.startsWith('crm_read_'));
        const source = tool === 'crm_read_report' ? W2.reports[report] : DOMAIN_READS[tool.slice('crm_read_'.length)];
        assert(Object.hasOwn(source.fields, key), action + '.' + field);
      }
    }
  }
  assert.deepEqual(mapped.sort(), uuids.sort());
  for (const op of ['edit', 'delete']) assert.equal(WEB_ID_SOURCES['web_templates.' + op].id.tool, 'crm_action_list');
  assert.equal(WEB_ID_SOURCES['web_tasks.approve'].id.tool, 'crm_read_tasks');
  assert.equal(WEB_ID_SOURCES['web_contracts.handover'].id.tool, 'crm_read_contracts');
  assert.equal(WEB_ID_SOURCES['web_deposits.edit'].id.tool, 'lookup');
  assert.equal(WEB_ID_SOURCES['web_leads.convert'].voucherId.tool, 'crm_read_income_expenses');
});

test('Web lookup — private projections, live CRM scope and authenticated preview only', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const baseline = read('../../supabase/baseline/schema.sql');
  const base = migration('20261021133823_hermes_action_foundation_v1');
  const tables = ['areas', 'floors', 'material_categories', 'asset_categories', 'job_groups', 'departments', 'suppliers', 'service_quotas'];
  await db.exec(tables.map(name => block(baseline, 'CREATE TABLE public.' + name + ' ', '\n);')).join('') +
    sql(read('fixtures/hermes-web/lookup.sql')) +
    block(base, 'CREATE TABLE IF NOT EXISTS app_private.hermes_action_policies(', 'FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;') +
    fn(base, 'app_private.hermes_action_guard_v1') +
    fn(migration('20261014000503_hermes_optional_org_policy_v1'), 'app_private.hermes_effective_org_policy_v1') +
    fn(migration('20261021132433_hermes_write_name_resolve_v1'), 'public.hermes_name_fold_v1'));
  await db.exec(read('fixtures/hermes-web/lookup-dependencies.sql'));
  await db.exec(migration('20261219153054_hermes_web_actions_v1'));
  await db.exec(migration('20261219153814_hermes_web_actions_activation_v1'));
  await db.exec(sql("INSERT INTO app_private.hermes_connections SELECT '@88','@1','@2'," +
    "array_agg(capability) FILTER(WHERE mode='read'),array_agg(capability) FILTER(WHERE mode='action'),ARRAY['@90','@91']::uuid[] " +
    "FROM app_private.hermes_capabilities WHERE enabled; INSERT INTO app_private.hermes_org_policies " +
    "SELECT organization_id,read_capabilities,action_capabilities,scope_ids,true,1 FROM app_private.hermes_connections"));
  const call = async (action, field, search, buildings = [3], actor = 2, org = 1) =>
    (await db.query('SELECT app_private.hermes_web_lookup_v1($1,$2,$3::uuid[],$4,$5,$6) r',
      [id(org), id(actor), buildings.map(id), action, field, search])).rows[0].r;
  const rpc = async (action, params, phase = 'preview') => {
    await db.exec('SET ROLE authenticated');
    try {
      return (await db.query('SELECT public.hermes_web_action_v1($1,$2,$3,$4,$5,$6,$7) r',
        [{ connectionId: id(88) }, action, phase, id(92), params, phase === 'apply' ? {} : null, phase === 'apply' ? 'a'.repeat(64) : null])).rows[0].r;
    } finally { await db.exec('RESET ROLE'); }
  };
  await db.exec(sql("INSERT INTO public.zalo_message_templates VALUES ('@81','@1','Mẫu chung',true,NULL,'{}');" +
    "INSERT INTO public.auto_debt_config VALUES ('@1',NULL,false,'@83','@5',now(),'{}','former owner');" +
    "INSERT INTO public.auto_debt_config VALUES ('@1',NULL,false,'@82','@2',now(),'{}','secret')"));
  const samples = {
    'chat_zalo.id': ['mau', 81], 'auto_debt.id': ['tat', 82],
    'materials.categoryId': ['ong', 70], 'assets.categoryId': ['den', 72], 'task_types.jobGroupId': ['ky thuat', 74],
    'task_types.defaultDepartmentId': ['kinh', 76], 'deposits.id': ['101 t01', 20], 'areas.id': ['khu A', 50], 'categories.id': ['tang 2 t01', 60],
  };
  for (const [action, fields] of Object.entries(WEB_ID_SOURCES)) {
    const permission = action.slice('web_'.length);
    for (const [field, { tool }] of Object.entries(fields)) {
      if (tool !== 'lookup') {
        await denied(() => call(permission, field, 'abc'), '22023');
        continue;
      }
      const [search, expected] = samples[permission.split('.')[0] + '.' + field];
      const rows = await call(permission, field, search);
      assert.equal(rows.length, 1, action + '.' + field);
      assert.deepEqual(Object.keys(rows[0]).sort(), ['id', 'title']);
      assert.equal(rows[0].id, id(expected));
      assert(!rows[0].title.includes('secret'));
      assert.deepEqual(await rpc(action, { lookupField: field, search }), { kind: 'matches', items: rows });
    }
  }
  const sample = ['deposits.edit', 'id', '101'];
  const args = { lookupField: 'id', search: '101' };
  const holds = (params = args, phase) => rpc('web_deposits.edit', params, phase);
  assert.equal((await holds({ ...args, search: 'tòa T01 phòng 101' })).items[0].id, id(20));
  assert.equal((await holds({ ...args, search: 'Bắc 101' })).items[0].id, id(20));
  assert.deepEqual((await holds({ ...args, search: 'T0 101' })).items, []);
  await db.exec(sql("BEGIN;UPDATE rooms SET name='1101' WHERE id='@10';UPDATE rooms SET name='101A' WHERE id='@11'"));
  assert.deepEqual((await holds()).items, []);
  await db.exec('ROLLBACK');
  assert.deepEqual(await call('categories.edit', 'id', 'tầng 1'), []);
  assert.equal((await call('categories.edit', 'id', 'tầng 2 tòa Bắc'))[0].id, id(60));
  // Optional organization references require the organization's explicit scope
  // and CRM-wide access. An unlinked asset/service still needs only its building.
  const linked = [
    ['web_assets.create', { buildingId: id(4), categoryId: id(72), name: 'Đèn', quantity: 1, condition: 'GOOD', purchasePrice: 20 },
      { supplierId: id(80) }, 'suppliers.view'],
    ['web_services.create', { buildingId: id(4), name: 'Điện', feeType: 'TIEN_DIEN', pricingType: 'DON_GIA_CO_DINH_DONG_HO', unitPrice: 3000 },
      { quotaId: id(81) }, 'service_quotas.view'],
    ['web_categories.edit', { lookupField: 'id', search: 'Tầng 2 T02' }, null, 'categories.view'],
  ];
  for (const [action, baseParams, extra, permission] of linked) {
    const params = { ...baseParams, ...extra };
    assert.equal((await rpc(action, params)).kind, extra ? 'preview' : 'matches');
    for (const patch of [
      "UPDATE app_private.hermes_connections SET scope_ids=ARRAY['@91']::uuid[]",
      "UPDATE app_private.hermes_org_policies SET scope_ids=ARRAY['@91']::uuid[]",
      "INSERT INTO limited VALUES ('" + permission + "')",
    ]) {
      await db.exec(sql('BEGIN;' + patch));
      try {
        if (extra) assert.equal((await rpc(action, baseParams)).kind, 'preview');
        await db.exec('SET LOCAL ROLE authenticated');
        await denied(() => db.query('SELECT public.hermes_web_action_v1($1,$2,$3,$4,$5)',
          [{ connectionId: id(88) }, action, 'preview', id(92), params]));
      } finally { await db.exec('ROLLBACK'); }
    }
  }
  async function deniedPreview(patch, action, params) {
    await db.exec(sql('BEGIN;' + patch + '; SET LOCAL ROLE authenticated'));
    try {
      await denied(() => db.query('SELECT public.hermes_web_action_v1($1,$2,$3,$4,$5)',
        [{ connectionId: id(88) }, action, 'preview', id(92), params]));
    } finally { await db.exec('ROLLBACK'); }
  }
  // A known UUID must not bypass the admin demo/sandbox restrictions in the step.
  const asset = linked[0][1];
  await deniedPreview("UPDATE buildings SET user_id='@8' WHERE id IN ('@3','@4')", 'web_assets.create', asset);
  await deniedPreview(
    "CREATE OR REPLACE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql AS 'SELECT true';" +
    "CREATE OR REPLACE FUNCTION public.sandbox_org_ids() RETURNS uuid[] LANGUAGE sql AS 'SELECT ARRAY[''@1'']::uuid[]'",
    'web_assets.create', asset);
  // Both reservation previews disclose a room name, so they need the same
  // reads as the reservation lookup even if the caller supplies the ID.
  for (const action of ['web_deposits.edit', 'web_deposits.delete']) {
    for (const permission of ['rooms.view', 'buildings.view']) {
      await deniedPreview("UPDATE app_private.hermes_connections SET read_capabilities=array_remove(read_capabilities,'" + permission + "')",
        action, action.endsWith('.edit') ? { id: id(20), holdUntil: '2026-12-25' } : { id: id(20) });
    }
  }
  await denied(() => holds(args, 'apply'), '22023');
  await denied(() => holds({ ...args, id: id(20) }), '22023');
  await denied(() => holds({ ...args, lookupField: 'holdUntil' }), '22023');
  for (const patch of [
    "UPDATE app_private.hermes_connections SET read_capabilities=array_remove(read_capabilities,'rooms.view')",
    "UPDATE app_private.hermes_org_policies SET read_capabilities=array_remove(read_capabilities,'buildings.view')",
    "UPDATE app_private.hermes_connections SET action_capabilities=ARRAY['deposits.edit']",
    "UPDATE app_private.hermes_org_policies SET enabled=false",
  ]) {
    await deniedPreview(patch, 'web_deposits.edit', args);
  }
  await db.exec(sql("BEGIN;UPDATE app_private.hermes_connections SET scope_ids=ARRAY['@91']::uuid[]"));
  assert.deepEqual((await holds()).items.map(r => r.id), [id(21)]);
  await db.exec('ROLLBACK');
  await denied(() => call(...sample, []));
  await denied(() => call(...sample, [3], 8));
  await denied(() => call(...sample, [3], 2, 9));
  for (const term of [null, '', '    ', 'a\nb', 'x'.repeat(101)]) await denied(() => call('assets.edit', 'categoryId', term), '22023');
  for (const term of ['%', '_', 'secret']) assert.deepEqual(await call('deposits.edit', 'id', term), []);
  assert.deepEqual((await call(...sample, [3, 4])).map(r => r.id), [20, 21].map(id));
  assert.deepEqual((await call('categories.edit', 'id', 'tang', [3, 4, 5, 6, 7])).map(r => r.id), [60, 61].map(id));
  assert.deepEqual((await call('areas.delete', 'id', 'khu', [3, 4, 5, 6, 7])).map(r => r.id), [50, 51].map(id));
  for (const [key, input] of [
    ['deposits.view', sample], ['rooms.view', sample], ['buildings.view', sample], ['deposits.edit', sample],
    ['buildings.edit', ['categories.edit', 'id', '2']], ['tasks.view', ['task_types.edit', 'jobGroupId', 'ky']],
    ['areas.view', ['areas.edit', 'id', 'khu']], ['materials.create', ['materials.create', 'categoryId', 'ong']],
    ['assets.view', ['assets.create', 'categoryId', 'den']],
  ]) {
    for (const table of ['blocked', 'limited']) {
      await db.query('INSERT INTO ' + table + ' VALUES ($1)', [key]);
      await denied(() => call(...input));
      await db.exec('TRUNCATE ' + table);
    }
  }
  for (const patch of ["status='SUSPENDED'", 'valid_to=now()', "valid_from=now()+interval '1 hour'", 'revoked_at=now()']) {
    await db.exec('BEGIN; UPDATE organization_memberships SET ' + patch);
    await denied(() => call(...sample));
    await db.exec('ROLLBACK');
  }
  await db.exec(sql("INSERT INTO asset_categories(organization_id,user_id,name) SELECT '@1','@2','Đèn '||i FROM generate_series(1,10) i"));
  const many = await call('assets.create', 'categoryId', 'den');
  assert.equal(many.length, 5);
  assert.equal(many[0].id, id(72));
  const meta = (await db.query("SELECT proacl::text,provolatile,prosecdef FROM pg_proc WHERE proname='hermes_web_lookup_v1'")).rows[0];
  assert.equal(meta.provolatile, 's');
  assert.equal(meta.prosecdef, false);
  assert.equal(meta.proacl, '{postgres=X/postgres}');
});
