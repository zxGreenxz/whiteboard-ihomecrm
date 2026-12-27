import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { webRequirements } from '../../infra/hermes-broker/web-access.mjs';
import { WEB_ACTIONS_SPEC } from '../../infra/hermes-broker/web-action-spec.mjs';

const read = path => readFileSync(path, 'utf8').replaceAll('\r', '');
const migration = file => read('supabase/migrations/' + file + '.sql');
const web = migration('20261219153054_hermes_web_actions_v1');
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const sql = s => s.replace(/@(\d+)/g, (_, n) => id(n));
const fixture = name => sql(read('scripts/__tests__/fixtures/hermes-web/' + name + '.sql'));
const denied = (fn, code = '42501') => assert.rejects(fn, e => e.code === code);

function block(source, start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i);
  assert(i >= 0 && j > i, start);
  return source.slice(i, j + end.length) + '\n';
}
const fn = (source, name, end = '$fn$;') => block(source, 'CREATE OR REPLACE FUNCTION ' + name + '(', end);

test('Hermes web — directory, meter readings and asset events on baseline tables', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const baseline = read('supabase/baseline/schema.sql');
  const types = ['issue_priority', 'vehicle_type', 'asset_condition', 'pricing_type', 'fee_type', 'service_type', 'meter_type'];
  const tables = ['asset_warehouses', 'hotlines', 'materials', 'material_categories', 'job_types', 'job_groups', 'departments',
    'vehicles', 'assets', 'asset_categories', 'suppliers', 'services', 'service_quotas', 'service_quota_tiers', 'building_services',
    'asset_movements', 'asset_maintenance', 'meter_readings'];
  await db.exec(types.map(name => block(baseline, 'CREATE TYPE public.' + name + ' ', '\n);')).join('') +
    tables.map(name => block(baseline, 'CREATE TABLE public.' + name + ' ', '\n);')).join('') + fixture('directory') +
    fn(migration('20261126180450_xoa_chen_mot_giao_dich'), 'public.replace_service_quota_v1', '$function$;') +
    fn(web, 'app_private.hermes_directory_apply_v1', '$directory$;') + fn(web, 'app_private.hermes_extra_apply_v1', '$extra$;'));
  const [org, actor, buildingId, roomId, alien, department, group, category, supplier, materialCategory] =
    Array.from({ length: 10 }, (_, i) => id(i + 1));
  const query = async s => (await db.query(sql(s))).rows;
  const change = s => db.exec(sql(s));
  const seen = new Set();
  async function call(action, params, write = false, buildings = [buildingId], user = actor, company = org) {
    const spec = WEB_ACTIONS_SPEC.find(row => row.id === action);
    assert(['directory', 'extra'].includes(spec?.handler), action);
    seen.add(action);
    const rpc = spec.handler === 'directory' ? 'hermes_directory_apply_v1' : 'hermes_extra_apply_v1';
    return (await db.query('SELECT app_private.' + rpc + '($1,$2,$3::uuid[],$4,$5::jsonb,$6) AS result',
      [company, user, buildings, action, JSON.stringify(params), write])).rows[0].result;
  }
  async function without(key, run) {
    await db.query('INSERT INTO blocked VALUES ($1)', [key]);
    try { await denied(run); } finally { await db.exec('TRUNCATE blocked'); }
  }
  // On these tables the restrictive SELECT policy hides a demo owner's rows
  // from both admin roles, even when the actor supplies the exact UUID.
  async function checkDemoOwner(table, rowId, preview, writes) {
    const setOwner = value => db.query('UPDATE ' + table + ' SET user_id=$1 WHERE id=$2', [value, rowId]);
    await setOwner(id(99));
    for (const role of ['admin', 'superadmin']) {
      await db.query("SELECT set_config('fixture.access',$1,false)", [role]);
      await denied(preview);
      for (const write of writes) await denied(write);
    }
    await db.exec("SET fixture.access='member'");
    assert.ok((await preview()).before);
    await setOwner(actor);
  }
  const inputs = {
    warehouses: ['asset_warehouses', { name: 'Kho A', location: 'Vị trí 1' }],
    hotline: ['hotlines', { name: 'Số hỗ trợ', phoneNumber: '0000000000' }],
    materials: ['materials', { name: 'Dây', unit: 'm', categoryId: materialCategory, reorderLevel: 2 }],
    task_types: ['job_types', { name: 'Kiểm tra', jobGroupId: group, defaultDepartmentId: department, bonusAmount: 1500 }],
    vehicles: ['vehicles', { buildingId, roomId, ownerName: 'Người thử', vehicleName: 'Xe thử', vehicleType: 'MOTORBIKE', color: 'đỏ', licensePlate: 'DEMO' }],
    assets: ['assets', { buildingId, roomId, name: 'Tủ', categoryId: category, supplierId: supplier, quantity: 2, purchasePrice: 300, condition: 'GOOD' }],
    services: ['services', { buildingId, name: 'Điện', feeType: 'TIEN_DIEN', pricingType: 'DON_GIA_CO_DINH_DONG_HO', unitPrice: 3000 }],
    service_quotas: ['service_quotas', { name: 'Bậc điện', tiers: '0:50:2000,50:*:3000' }],
  };
  for (const [key, [table, item]] of Object.entries(inputs)) {
    await t.test(key + ' — create, edit, stale preview and delete', async () => {
      const soft = ['vehicles', 'assets', 'services', 'service_quotas', 'materials'].includes(key);
      const count = async () => (await query('SELECT count(*) n FROM ' + table + (soft ? ' WHERE deleted_at IS NULL' : '')))[0].n;
      const create = (patch = {}) => call(key + '.create', { ...item, ...patch }, true);
      const start = await count();
      assert.equal((await call(key + '.create', item)).before, null);
      assert.equal(await count(), start);
      await denied(() => call(key + '.create', item, true, [buildingId], alien));
      await denied(() => call(key + '.create', item, true, [buildingId], actor, alien));
      await denied(() => create({ userId: actor }), '22023');
      await without(key + '.create', create);
      if (item.buildingId) await denied(() => call(key + '.create', item, true, []));
      for (const field of ['roomId', 'categoryId', 'supplierId', 'defaultDepartmentId']) {
        if (item[field]) await denied(() => create({ [field]: alien }));
      }
      if (key === 'services') await denied(() => create({ quotaId: alien }));
      if (key === 'service_quotas') await denied(() => create({ tiers: '0:20:15,25:30:20' }), '22023');
      const { id: rowId } = await create();
      assert.equal(await count(), start + 1);
      const target = item.buildingId ? { id: rowId, buildingId } : { id: rowId };
      const edit = { ...target, [key === 'vehicles' ? 'vehicleName' : 'name']: 'Tên mới' };
      const update = () => call(key + '.edit', edit, true);
      const remove = () => call(key + '.delete', target, true);
      const setOrg = value => db.query('UPDATE ' + table + ' SET organization_id=$1 WHERE id=$2', [value, rowId]);
      await setOrg(alien);
      await denied(update);
      await setOrg(org);
      if (['materials', 'vehicles', 'assets', 'services'].includes(key)) {
        await checkDemoOwner(table, rowId, () => call(key + '.edit', edit), [update, remove]);
      }
      const old = await call(key + '.edit', edit);
      assert.equal(old.before.id, rowId);
      assert.ok(old.before.version);
      assert.equal((await update()).id, rowId);
      if (key === 'services') {
        await db.query('INSERT INTO building_services (organization_id,building_id,service_id) VALUES ($1,$2,$3)', [org, alien, rowId]);
        await denied(update);
        await db.query('DELETE FROM building_services WHERE building_id=$1', [alien]);
      }
      if (key === 'service_quotas') {
        const replace = (tiers, write = false) => call(key + '.edit', { id: rowId, tiers }, write);
        const tiers = '0:40:2200,40:*:5500';
        await denied(() => replace('0:*:200,50:*:300', true), '22023');
        await without('service_quotas.delete', () => replace(tiers, true));
        const initial = await replace(tiers);
        await change('UPDATE service_quota_tiers SET unit_price=unit_price+1');
        assert.notEqual((await replace(tiers)).before.version, initial.before.version);
        assert.equal((await replace(tiers, true)).id, rowId);
        assert.equal((await query('SELECT unit_price FROM service_quota_tiers WHERE tier_number=2'))[0].unit_price, '5500');
      }
      const current = await call(key + '.delete', target);
      assert.notEqual(current.before.version, old.before.version);
      assert.equal(current.title, 'Tên mới');
      await denied(() => call(key + '.edit', { ...edit, id: alien }, true));
      if (soft) await without(key + '.edit', remove);
      if (key === 'task_types') {
        await change("UPDATE job_types SET system_key='demo'");
        await denied(remove);
        await denied(update);
        await change('UPDATE job_types SET system_key=null');
      }
      assert.equal((await remove()).id, rowId);
      assert.equal(await count(), start);
      await denied(remove);
    });
  }

  await t.test('meter evidence, decimal limits, movement history, maintenance and same-building access', async () => {
    const edit = { id: id(20), currentReading: '12.25', notes: 'đã xác nhận', readingDate: '2026-12-02' };
    const del = { id: id(20) };
    const move = { assetId: id(21), roomId: id(15), movementDate: '2026-12-01', quantity: 1, reason: 'đổi phòng' };
    const maintain = { assetId: id(21), issueDescription: 'Thay dây', maintenanceDate: '2026-12-02', cost: 50000, assignToMe: true, status: 'PENDING' };
    for (const [action, params, keys] of [
      ['meter_readings.edit', edit, ['meter_readings.edit', 'meter_readings.view']],
      ['meter_readings.delete', del, ['meter_readings.delete', 'meter_readings.edit', 'meter_readings.view']],
      ['assets.move', move, ['assets.create', 'assets.move', 'assets.view', 'rooms.view']],
      ['assets.maintain', maintain, ['assets.create', 'assets.maintain', 'assets.view']],
    ]) {
      const p = await call(action, params);
      assert(p.before.version && p.title);
      await denied(() => call(action, params, true, [alien]));
      await denied(() => call(action, params, true, [buildingId], alien));
      await denied(() => call(action, params, true, [buildingId], actor, alien));
      await denied(() => call(action, { ...params, userId: alien }, true), '22023');
      for (const key of keys) await without(key, () => call(action, params, true));
    }
    assert.equal((await query('SELECT count(*) n FROM asset_movements'))[0].n, 0);
    assert.equal((await query('SELECT count(*) n FROM asset_maintenance'))[0].n, 0);
    assert.equal((await query('SELECT current_reading FROM meter_readings'))[0].current_reading, '11.00');
    for (const currentReading of ['9', '8.12', '12.005', '999999999', '-1']) {
      await denied(() => call('meter_readings.edit', { ...edit, currentReading }), '22023');
    }
    for (const n of [16, 18]) await denied(() => call('assets.move', { ...move, roomId: id(n) }));
    for (const invalid of [{ roomId }, { quantity: 3 }, { quantity: 0 }]) {
      await denied(() => call('assets.move', { ...move, ...invalid }), '22023');
    }
    for (const invalid of [{ cost: -1 }, { status: 'OPEN' }, { cost: 10000000000000 }]) {
      await denied(() => call('assets.maintain', { ...maintain, ...invalid }), '22023');
    }
    for (const evidence of ["meter_captures VALUES('@20')", "meter_capture_evidence_links VALUES(null,'@20')"]) {
      await change('INSERT INTO app_private.' + evidence);
      await denied(() => call('meter_readings.edit', edit));
      await denied(() => call('meter_readings.delete', del, true));
      await change('TRUNCATE app_private.meter_captures, app_private.meter_capture_evidence_links');
    }
    await checkDemoOwner('meter_readings', id(20), () => call('meter_readings.edit', edit),
      [() => call('meter_readings.edit', edit, true), () => call('meter_readings.delete', del, true)]);
    await checkDemoOwner('assets', id(21), () => call('assets.move', move),
      [() => call('assets.move', move, true), () => call('assets.maintain', maintain, true)]);
    const toMove = await call('assets.move', move);
    await change("UPDATE rooms SET name='102B' WHERE id='@15'");
    assert.notDeepEqual((await call('assets.move', move)).before, toMove.before);
    await call('assets.move', move, true);
    assert.deepEqual((await query('SELECT from_location,to_location,quantity FROM asset_movements'))[0],
      { from_location: '101', to_location: '102B', quantity: 1 });
    assert.equal((await query("SELECT room_id FROM assets WHERE id='@21'"))[0].room_id, roomId);
    await call('assets.maintain', maintain, true);
    assert.deepEqual((await query('SELECT assigned_to,cost,status FROM asset_maintenance'))[0],
      { assigned_to: actor, cost: '50000.00', status: 'PENDING' });
    const original = await call('meter_readings.edit', edit);
    await call('meter_readings.edit', edit, true);
    assert.notDeepEqual((await call('meter_readings.edit', edit)).before, original.before);
    assert.deepEqual((await query('SELECT current_reading,consumption,status,meter_image_url FROM meter_readings'))[0],
      { current_reading: '12.25', consumption: '2.25', status: 'APPROVED', meter_image_url: 'original' });
    await call('meter_readings.delete', del, true);
    await denied(() => call('meter_readings.delete', del));
    assert.equal((await query('SELECT count(*) n FROM meter_readings WHERE deleted_at IS NOT NULL'))[0].n, 1);
  });
  assert.deepEqual(seen, new Set(WEB_ACTIONS_SPEC.filter(s => ['directory', 'extra'].includes(s.handler)).map(s => s.id)));
});

test('Hermes v11 options — preserve v10 projections and intersect CRM, company and connection scopes', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('CREATE SCHEMA app_private;' + fn(web, 'app_private.hermes_web_catalog_v1') +
    fixture('options') +
    fn(migration('20261014000503_hermes_optional_org_policy_v1'), 'app_private.hermes_effective_org_policy_v1') +
    fn(migration('20261021133823_hermes_action_foundation_v1'), 'public.hermes_action_capabilities_v1') +
    block(web, 'CREATE OR REPLACE FUNCTION app_private.hermes_web_requirements_v1(', 'public.hermes_web_capabilities_v1(uuid) TO authenticated;'));
  const dependencies = await db.query('SELECT key,r.* FROM jsonb_each(app_private.hermes_web_catalog_v1()) ' +
    "CROSS JOIN LATERAL app_private.hermes_web_requirements_v1(value->>'id') r");
  assert.equal(dependencies.rows.length, WEB_ACTIONS_SPEC.length);
  for (const { key, required_read, extra_action } of dependencies.rows) {
    const needed = webRequirements(key);
    assert.deepEqual(required_read.sort(), [...needed.read].sort(), key);
    assert.deepEqual(extra_action.sort(), [...needed.action].sort(), key);
  }
  const rpc = { org: 'hermes_org_policy_options_v11', connection: 'hermes_connection_options_v11', context: 'hermes_connection_context_v11' };
  const result = async (kind = 'connection') => (await db.query('SELECT public.' + rpc[kind] + '($1) AS r',
    [id(kind === 'context' ? 31 : 2)])).rows[0].r;
  async function check(s, run) {
    await db.exec('BEGIN;' + sql(s) + '; SET LOCAL ROLE authenticated');
    try { await run(); } finally { await db.exec('ROLLBACK'); }
  }
  const missing = (list, key) => assert(!list.includes(key), key);
  const legacy = ['deposits.edit', 'rooms.edit'];
  const self = [...legacy, 'notifications.edit'];
  const orgReads = ['areas.view', 'templates.view', 'settings.view', 'sale_phong.view',
    'dashboard.view', 'dashboard.view_finance', 'thu_tien.report', 'auto_debt.view', 'users.view', 'sale_phong.view_analytics'];
  const buildings = [...legacy, 'assets.create', 'buildings.edit', 'contracts.handover', 'deposits.delete', 'deposits.reschedule',
    'notifications.edit', 'rooms.delete', 'tasks.approve', 'vehicles.delete'];
  const all = [...legacy, ...[...buildings.slice(2), 'areas.delete', 'areas.edit', 'categories.edit', 'task_types.create',
    'vehicles.edit', 'warehouses.create', 'templates.edit', 'templates.delete', 'settings.create', 'settings.edit', 'sale_phong.manage_settings'].sort()];
  const capabilities = async () => (await db.query('SELECT public.hermes_web_capabilities_v1($1) AS r', [id(2)])).rows[0].r.permissions;
  for (const role of ['anon', 'service_role', 'authenticated', 'hermes_store_executor']) {
    for (const f of ['app_private.hermes_web_options_v1(jsonb,text)', 'app_private.hermes_web_requirements_v1(text)',
      'public.hermes_web_capabilities_v1(uuid)', ...Object.values(rpc).map(k => 'public.' + k + '(uuid)')]) {
      const { rows } = await db.query("SELECT has_function_privilege($1,$2,'EXECUTE') AS ok", [role, f]);
      assert.equal(rows[0].ok, role === 'authenticated' && f.startsWith('public.'));
    }
  }
  await check('', async () => {
    const o = await result('org'), c = await result(), ctx = await result('context');
    for (const r of [o.choices, c, ctx.effective]) {
      assert.deepEqual(r.action, all);
      assert.deepEqual(r.read.slice(-orgReads.length), orgReads);
      for (const key of orgReads) assert.equal(r.read.filter(k => k === key).length, 1);
    }
    assert.deepEqual(o.policy.action, legacy);
    assert.equal(ctx.legacyField, 'preserved');
    assert.deepEqual(c.scopes.map(s => s.scopeId), [12, 11, 14].map(id));
    assert.equal(c.scopes[0].label, 'original');
    assert.deepEqual(c.scopes[1], { scopeId: id(11), scopeType: 'ORGANIZATION', areaId: null, cashbookId: null,
      buildingId: null, label: 'Toàn tổ chức' });
    assert.equal(c.scopes[2].areaId, id(8));
  });
  await check('', async () => {
    const caps = await capabilities();
    for (const key of orgReads) assert.deepEqual(caps[key], { allowed: true, companyEnabled: true, buildingIds: [] });
    for (const key of ['templates.delete', 'settings.create', 'settings.edit', 'sale_phong.manage_settings'])
      assert.deepEqual(caps[key], { allowed: true, companyEnabled: true, buildingIds: [] });
    for (const key of ['tasks.approve', 'contracts.handover'])
      assert.deepEqual(caps[key], { allowed: true, companyEnabled: true, buildingIds: [id(3)] });
    assert.deepEqual(caps['warehouses.create'], { allowed: true, companyEnabled: true, buildingIds: [] });
    assert.deepEqual(caps['vehicles.delete'], { allowed: true, companyEnabled: true, buildingIds: [id(3)] });
    assert.deepEqual(caps['notifications.edit'], { allowed: true, companyEnabled: true, buildingIds: [] });
    assert.equal(caps['rooms.edit'], undefined);
    assert.equal(caps['deposits.edit'], undefined);
    assert.equal(caps['deposits.reschedule'].allowed, true);
  });
  for (const [key, target] of [
    ['categories.view', 'categories.edit'], ['tasks.view', 'task_types.create'],
    ['warehouses.view', 'warehouses.create'], ...orgReads.map(k => [k, k]),
    ['templates.edit', 'templates.delete'], ['templates.view', 'templates.edit'], ['settings.view', 'settings.create'],
    ['settings.view', 'settings.edit'], ['sale_phong.view', 'sale_phong.manage_settings'],
  ]) {
    await check("UPDATE mock_rights SET org_wide=false,building_ids=array['@3']::uuid[] WHERE k='" + key + "'", async () => {
      const c = await result();
      const ctx = (await result('context')).effective;
      missing(orgReads.includes(target) ? c.read : c.action, target);
      missing(orgReads.includes(target) ? ctx.read : ctx.action, target);
      assert.equal((await capabilities())[target].allowed, false);
    });
  }
  await check("DELETE FROM authorization_scopes WHERE id='@11'", async () => {
    missing((await result()).action, 'categories.edit');
    const caps = await capabilities();
    for (const key of orgReads) assert.equal(caps[key].allowed, false);
    assert.equal(caps['warehouses.create'].allowed, false);
    assert.equal(caps['categories.edit'].allowed, false);
    assert.equal(caps['vehicles.delete'].allowed, true);
  });
  await check("UPDATE mock_base SET doc=jsonb_set(doc,'{restrictions,read}',(doc#>'{restrictions,read}')-'tasks.view') WHERE kind='context'",
    async () => missing((await result('context')).effective.action, 'task_types.create'));
  for (const sid of [null, 13, 15, 16, 17, 18, 19, 20, 21, 22, 12, 14]) {
    const scopes = sid ? [id(sid)] : [];
    await check("UPDATE mock_base SET doc=jsonb_set(doc,'{scopeIds}','" + JSON.stringify(scopes) + "')", async () => {
      const ctx = await result('context');
      assert.deepEqual(ctx.effective.action, [12, 14].includes(sid) ? [...buildings, 'vehicles.edit'] : self);
      for (const key of orgReads) missing(ctx.effective.read, key);
    });
  }
  for (const path of ['companyCeilings', 'restrictions']) {
    for (const k of ['read', 'action']) {
      await check("UPDATE mock_base SET doc=jsonb_set(doc,'{" + path + ',' + k + "}','[]')", async () => {
        assert.deepEqual((await result('context')).effective.action, legacy);
      });
    }
    for (const table of ['areas', 'vehicles', 'rooms', 'templates']) {
      const field = "'{" + path + ",action}'";
      await check("UPDATE mock_base SET doc=jsonb_set(doc," + field + ',(doc#>' + field + ")-'" + table + ".edit') WHERE kind='context'",
        async () => missing((await result('context')).effective.action, table + '.delete'));
    }
  }
  for (const k of ['rooms.view', 'buildings.view']) {
    await check("UPDATE mock_rights SET org_wide=false,building_ids=array['@4']::uuid[] WHERE k='" + k + "'", async () => {
      const caps = await capabilities();
      const offers = (await result()).action;
      for (const action of ['deposits.reschedule', 'deposits.delete']) {
        missing(offers, action);
        assert.equal(caps[action].allowed, false);
      }
    });
    await check("UPDATE mock_base SET doc=jsonb_set(doc,'{restrictions,read}',(doc#>'{restrictions,read}')-'" + k + "') WHERE kind='context'", async () => {
      const actions = (await result('context')).effective.action;
      missing(actions, 'deposits.reschedule');
      missing(actions, 'deposits.delete');
      assert(actions.includes('deposits.edit'));
    });
  }
  for (const condition of ['SET LOCAL fixture.owner=off', 'SET LOCAL fixture.postpone=off']) {
    await check(condition, async () => {
      missing((await result()).action, 'tasks.approve');
      missing((await result('context')).effective.action, 'tasks.approve');
      assert.deepEqual((await capabilities())['tasks.approve'], { allowed: false, companyEnabled: true, buildingIds: [] });
    });
  }
  for (const [key, action] of [['tasks.edit', 'tasks.approve'], ['assets.create', 'contracts.handover']]) {
    await check("UPDATE mock_rights SET org_wide=false,building_ids=array['@4']::uuid[] WHERE k='" + key + "'", async () => {
      missing((await result()).action, action);
      assert.equal((await capabilities())[action].allowed, false);
    });
    await check("UPDATE mock_base SET doc=jsonb_set(doc,'{restrictions,action}',(doc#>'{restrictions,action}')-'" + key + "') WHERE kind='context'",
      async () => missing((await result('context')).effective.action, action));
  }
  for (const key of orgReads) {
    await check("UPDATE mock_base SET doc=jsonb_set(doc,'{restrictions,read}',(doc#>'{restrictions,read}')-'" + key + "') WHERE kind='context'", async () => {
      const effective = (await result('context')).effective;
      assert.deepEqual(effective.read.filter(k => orgReads.includes(k)), orgReads.filter(k => k !== key));
      if (key === 'sale_phong.view_analytics') assert.deepEqual(effective.action, all, 'analytics has no effect on managing settings');
      else assert(!effective.action.some(k => k.split('.')[0] === key.split('.')[0]));
    });
  }
  // rooms.edit is a Sale capability, absent from hermes_action_policies even when enabled.
  for (const [kind, path] of [['connection', 'action'], ['context', 'effective,action']]) {
    await check("UPDATE mock_base SET doc=jsonb_set(doc,'{" + path + "}','[\"deposits.edit\"]') WHERE kind='" + kind + "'", async () => {
      const ctx = await result(kind);
      missing((ctx.effective ?? ctx).action, 'rooms.delete');
    });
  }
  for (const [k, target] of [
    ['warehouses.create', 'warehouses.create'], ['warehouses.view', 'warehouses.create'],
    ['vehicles.edit', 'vehicles.delete'], ['vehicles.view', 'vehicles.delete'], ['rooms.edit', 'rooms.delete'],
  ]) {
    await check("UPDATE mock_rights SET org_wide=false,building_ids=array['@4']::uuid[] WHERE k='" + k + "'",
      async () => missing((await result()).action, target));
  }
  await check("DELETE FROM mock_rights WHERE k='notifications.view'", async () => missing((await result('context')).effective.action, 'notifications.edit'));
  await check("DELETE FROM mock_rights WHERE k='deposits.edit'", async () => {
    const c = await result();
    missing(c.action, 'deposits.reschedule');
    assert(c.action.includes('deposits.edit'));
  });
  await check("UPDATE app_private.hermes_capabilities SET enabled=false WHERE capability IN ('areas.view','vehicles.delete','rooms.edit')", async () => {
    const c = await result(), o = await result('org');
    missing(c.action, 'areas.delete');
    missing(c.action, 'rooms.delete');
    missing(o.choices.action, 'vehicles.delete');
    missing(o.choices.read, 'areas.view');
  });
  await check("UPDATE mock_rights SET org_wide=false,building_ids=array['@4']::uuid[] WHERE k='vehicles.edit'", async () => {
    const caps = await capabilities();
    assert.deepEqual(caps['vehicles.delete'], { allowed: false, companyEnabled: true, buildingIds: [] });
  });
  await check("INSERT INTO app_private.hermes_org_policies SELECT '@2',array['vehicles.view','rooms.view','buildings.view']," +
    "array['vehicles.edit','vehicles.delete','rooms.delete','rooms.edit'],array['@13']::uuid[],true,0", async () => {
    const caps = await capabilities();
    assert.equal(caps['vehicles.delete'].allowed, false);
    assert.equal(caps['rooms.delete'].allowed, false);
  });
  const policy = "INSERT INTO app_private.hermes_org_policies SELECT '@2',array['areas.view','warehouses.view','rooms.view','buildings.view']," +
    "array['warehouses.create','vehicles.delete','notifications.edit','rooms.delete'],array['@11']::uuid[],true,0;";
  await check(policy, async () => assert.deepEqual((await result()).action, [...legacy, 'warehouses.create']));
  for (const changes of ["scope_ids='{}'", 'enabled=false']) {
    await check(policy + 'UPDATE app_private.hermes_org_policies SET ' + changes, async () =>
      assert.deepEqual((await result('context')).effective.action, legacy));
  }
  await check("UPDATE mock_base SET doc=doc||'{\"enabled\":false}'", async () => assert.deepEqual((await result()).action, legacy));
  await check("DELETE FROM mock_rights WHERE k='users.edit'", () => denied(() => result('org')));
  await check("SET LOCAL fixture.role='service_role'", () => denied(() => result()));
  await check("UPDATE mock_base SET doc=doc||'{\"userId\":\"@99\"}'", () => denied(() => result('context')));
  for (const k of ['membershipId', 'authorizationVersion', 'policyVersion']) {
    await check("UPDATE mock_base SET doc=doc||'{\"" + k + "\":99}'", () => denied(() => result(), 'PT409'));
  }
});
