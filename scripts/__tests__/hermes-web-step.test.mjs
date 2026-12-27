import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { WEB_ACTIONS_SPEC } from '../../infra/hermes-broker/web-action-spec.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').replaceAll('\r', '');
const migrate = name => read('../../supabase/migrations/' + name + '.sql');
const deploy = migrate('20261219153054_hermes_web_actions_v1');
const activate = migrate('20261219153814_hermes_web_actions_activation_v1');
const base = migrate('20261021133823_hermes_action_foundation_v1');
const id = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const fixture = name => read('fixtures/hermes-web/' + name + '.sql').replace(/@(\d+)/g, (_, n) => id(n));
function foundation(name) {
  const start = base.indexOf('CREATE OR REPLACE FUNCTION app_private.hermes_action_' + name + '_v1(');
  assert.ok(start >= 0);
  return base.slice(start, base.indexOf('$fn$;', start) + 5);
}

test('v11 publishes exactly the closed catalog, authenticated preview, compare-and-swap and replay', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const query = async (sql, args) => (await db.query(sql, args)).rows[0]?.r;
  await db.exec(fixture('directory').split('-- Additional CRM')[0] + fixture('step') +
    base.slice(base.indexOf('CREATE TABLE IF NOT EXISTS app_private.hermes_action_policies'), base.indexOf('-- Khoá thử (D6)')) +
    ['reason', 'guard', 'receipt_begin', 'receipt_finish'].map(foundation).join('\n'));
  await db.exec(read('fixtures/hermes-web/lookup-dependencies.sql'));
  await db.exec(deploy);
  await db.exec(deploy);
  assert.deepEqual(await query('select app_private.hermes_web_catalog_v1() r'),
    Object.fromEntries(WEB_ACTIONS_SPEC.map(row => ['web_' + row.id, row])));
  assert.equal(await query("select count(*)::int r from app_private.hermes_capabilities where enabled and mode='action'"), 0);
  await db.exec(activate);
  await db.exec(activate);
  assert.equal(await query('select count(*)::int r from app_private.hermes_action_policies'), WEB_ACTIONS_SPEC.length);
  assert.equal(await query("select count(*)::int r from app_private.hermes_action_policies where not private_only or confirm<>'always'"), 0);
  const call = async (params, { action = 'web_warehouses.create', phase = 'preview', request = 100, basis = null,
    transaction = false, binding = { connectionId: id(6) } } = {}) => {
    await db.exec('set role authenticated');
    try {
      return await query('select public.hermes_web_action_v1($1,$2,$3,$4,$5,$6,$7) r',
        [binding, action, phase, id(request), params, basis ? {} : null, basis]);
    } finally { if (!transaction) await db.exec('reset role'); }
  };
  const denial = (promise, code = '42501') => assert.rejects(promise, err => err.code === code);
  const args = { name: 'Kho 5' };
  await denial(call(args, { binding: { connectionId: id(7) } }));
  await denial(call({ ...args, userId: id(2) }), '22023');
  await denial(call({ name: null }), '22023');
  await denial(call({ name: 12 }), '22023');
  await denial(call(args, { phase: 'auto' }), '22023');
  await denial(call(args, { phase: 'apply' }), '22023');
  const preview = await call(args);
  assert.equal(preview.kind, 'preview');
  assert.equal(preview.confirm, 'required');
  assert.deepEqual(preview.preview.params, args);
  const count = () => query('select count(*)::int r from asset_warehouses');
  assert.equal(await count(), 0);
  const ok = { phase: 'apply', basis: preview.basis };
  for (const sql of [
    "update app_private.hermes_connections set read_capabilities='{}'",
    "update app_private.hermes_connections set action_capabilities='{}'",
    "update app_private.hermes_org_policies set scope_ids='{}'",
    "update app_private.hermes_org_policies set read_capabilities='{}'",
    "update app_private.hermes_org_policies set enabled=false",
    "update authorization_scopes set building_id='" + id(3) + "'",
    "update authorization_scopes set organization_id='" + id(4) + "'",
    "update app_private.hermes_capabilities set enabled=false where capability='warehouses.view'",
    "insert into blocked values ('warehouses.create')",
    "insert into blocked values ('warehouses.view')",
  ]) {
    await db.exec('begin; ' + sql);
    try { await denial(call(args, { ...ok, transaction: true })); } finally { await db.exec('rollback'); }
  }
  assert.equal(await count(), 0);
  // A busy target must not burn a request ID. Retry the exact same request.
  await db.exec(`CREATE FUNCTION public.busy_warehouse() RETURNS trigger LANGUAGE plpgsql AS $busy$
    BEGIN RAISE lock_not_available; END $busy$;
    CREATE TRIGGER simulate_busy BEFORE INSERT ON asset_warehouses FOR EACH ROW EXECUTE FUNCTION public.busy_warehouse();`);
  await denial(call(args, ok), '55P03');
  assert.equal(await query('select count(*)::int r from app_private.hermes_action_receipts'), 0);
  await db.exec('drop trigger simulate_busy on asset_warehouses');
  const result = await call(args, ok);
  assert.equal(result.kind, 'applied', JSON.stringify(result));
  assert.deepEqual(await call(args, ok), result);
  assert.equal((await call({ name: 'Kho 6' }, ok)).reason, 'request_conflict');
  assert.equal((await call(args, { ...ok, request: 200 })).reason, 'state_changed');
  assert.equal(await count(), 1);
  const data = { id: result.result.id, name: 'Kho mới' };
  const edit = { action: 'web_warehouses.edit', request: 101 };
  const first = await call(data, edit);
  assert.equal(first.kind, 'preview');
  await db.exec("update asset_warehouses set name='Đã sửa'");
  const stale = await call(data, { ...edit, phase: 'apply', basis: first.basis });
  assert.equal(stale.reason, 'state_changed');
  assert.equal(await query('select name r from asset_warehouses'), 'Đã sửa');
  assert.equal(await query("select count(*)::int r from web_audit where event='HERMES_ACTION_APPLIED'"), 1);
  assert.equal(await query("select count(*)::int r from app_private.hermes_action_receipts where state='started'"), 0);

  // Production triggers, including the version bump caused by the new building's own scope.
  const baseline = read('../../supabase/baseline/schema.sql');
  const building = migrate('20260915145105_buildings_insert_v3');
  const trigger = 'CREATE OR REPLACE FUNCTION app_private.sinh_authorization_scope_toa_v1()';
  const bump = 'CREATE FUNCTION app_private.bump_org_authorization_version()';
  await db.exec(baseline.slice(baseline.indexOf(bump), baseline.indexOf('$$;', baseline.indexOf(bump)) + 3) +
    building.slice(building.indexOf(trigger), building.indexOf('$f$;', building.indexOf(trigger)) + 4) +
    'CREATE TRIGGER z90_sinh_authorization_scope AFTER INSERT ON buildings FOR EACH ROW EXECUTE FUNCTION app_private.sinh_authorization_scope_toa_v1();' +
    'CREATE TRIGGER a10_bump_authz_version AFTER INSERT ON authorization_scopes FOR EACH ROW EXECUTE FUNCTION app_private.bump_org_authorization_version();');
  const shared = migrate('20261125034429_sale_phong_theo_cong_ty');
  const ownership = shared.indexOf('CREATE OR REPLACE FUNCTION app_private.buildings_nguoi_dung_ten_theo_cong_ty_v1()');
  const owner = shared.indexOf('CREATE OR REPLACE FUNCTION app_private.org_building_owner_v1(');
  await db.query('update public.buildings set user_id=$1', [id(99)]);
  await db.exec(shared.slice(owner, shared.indexOf('$fn$;', owner) + 5) +
    shared.slice(ownership, shared.indexOf('$fn$;', ownership) + 5) +
    'CREATE TRIGGER buildings_t1_nguoi_dung_ten_theo_cong_ty BEFORE INSERT ON buildings FOR EACH ROW EXECUTE FUNCTION app_private.buildings_nguoi_dung_ten_theo_cong_ty_v1();');
  const opts = { action: 'web_buildings.create', request: 201, binding: { connectionId: id(6), expectedAuthorizationVersion: 7 } };
  const newSite = { name: 'Tòa thử nghiệm' };
  const before = await call(newSite, opts);
  assert.equal(before.kind, 'preview', JSON.stringify(before));
  const after = await call(newSite, { ...opts, phase: 'apply', basis: before.basis });
  assert.equal(after.kind, 'applied', JSON.stringify(after));
  assert.equal(await query('select authorization_version::int r from organizations'), 8);
  assert.equal(await query('select user_id r from buildings where id=$1', [after.result.id]), id(99));
  assert.equal(await query('select count(*)::int r from authorization_scopes where building_id=$1', [after.result.id]), 1);
  const again = { ...opts, request: 202, binding: { connectionId: id(6), expectedAuthorizationVersion: 8 } };
  const extra = { name: 'Không được tạo' };
  const shown = await call(extra, again);
  await db.exec('CREATE TRIGGER double_bump AFTER INSERT ON authorization_scopes FOR EACH ROW EXECUTE FUNCTION app_private.bump_org_authorization_version()');
  const drifted = await call(extra, { ...again, phase: 'apply', basis: shown.basis });
  assert.equal(drifted.reason, 'state_changed');
  assert.equal(await query('select authorization_version::int r from organizations'), 8);
  assert.equal(await query('select count(*)::int r from buildings where name=$1', [extra.name]), 0);
});
