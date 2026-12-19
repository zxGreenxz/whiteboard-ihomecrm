import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { WEB_ACTIONS_SPEC } from '../../infra/hermes-broker/web-action-spec.mjs';
import { splitSqlStatements } from '../network-center-function-bodies.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const statements = splitSqlStatements(read('../../supabase/migrations/20261219153054_hermes_web_actions_v1.sql'));
const handlers = ['operations', 'property', 'building'];
const [org, actor, A, B, roomId, id, voucherId, unusedRoom, emptySite] =
  Array.from({ length: 9 }, (_, i) => '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'));

const samples = {
  'tasks.complete': { id, note: 'Done' },
  'customers.edit': { id, notes: 'Changed' },
  'customers.delete': { id },
  'leads.edit': { id, notes: 'Changed' },
  'leads.delete': { id },
  'leads.convert': { id, voucherId },
  'meters.edit': { id, locationNote: 'Changed' },
  'meters.delete': { id },
  'deposits.edit': { id, holdUntil: '2030-01-12' },
  'deposits.delete': { id },
  'rooms.create': { buildingId: A, name: '201', floor: 2, rentPrice: 100, depositAmount: 50 },
  'meters.create': { buildingId: A, roomId, code: 'M2', meterType: 'ELECTRICITY', initialReading: 0 },
  'areas.create': { name: 'South' },
  'areas.edit': { id, name: 'North 2' },
  'areas.delete': { id },
  'notifications.edit': { id },
  'notifications.delete': { id: voucherId },
  'buildings.create': { name: 'New', code: 'T1' },
  'buildings.edit': { id: A, name: 'Renamed' },
  'buildings.delete': { id: emptySite },
  'categories.create': { buildingId: A, floor: 3, name: 'Third' },
  'categories.edit': { id, name: 'Second 2' },
  'categories.delete': { id },
  'rooms.delete': { id: unusedRoom },
};
const extraGrants = {
  'leads.delete': ['leads.edit'], 'meters.delete': ['meters.edit'],
  'leads.convert': ['leads.edit', 'income_expenses.view', 'deposits.view'],
  'meters.create': ['rooms.view', 'services.view'], 'rooms.create': ['buildings.view'],
  'areas.delete': ['areas.edit', 'no_org'], 'areas.edit': ['no_org'], 'areas.create': ['no_org'],
  'buildings.create': ['no_org'], 'buildings.delete': ['rooms.view', 'buildings.edit'],
  'categories.create': ['buildings.create', 'buildings.view'],
  'categories.edit': ['buildings.edit', 'buildings.view'],
  'categories.delete': ['buildings.delete', 'buildings.view', 'rooms.view'],
  'rooms.delete': ['rooms.edit', 'buildings.view'],
};
const blockedStates = {
  'tasks.complete': 'UPDATE job_types SET photo_required=true',
  'deposits.delete': 'INSERT INTO receipts VALUES(false)',
  'meters.delete': 'INSERT INTO meter_readings VALUES(sample_id(6),NULL)',
  'customers.delete': "INSERT INTO contracts VALUES(sample_id(6),NULL,'ACTIVE'); INSERT INTO contract_customers VALUES(sample_id(6),sample_id(6))",
  'leads.delete': "UPDATE leads SET status='CONVERTED'",
  'leads.convert': 'UPDATE income_expenses SET building_id=sample_id(4)',
  'areas.delete': 'INSERT INTO staff_assignments VALUES(sample_id(6))',
  'meters.create': "INSERT INTO services VALUES(sample_id(5),sample_id(1),'TIEN_DIEN','Electricity','ELEC',false)",
  'buildings.delete': 'INSERT INTO staff_assignments(building_id) VALUES(sample_id(9))',
  'categories.delete': 'UPDATE rooms SET floor=2',
  'rooms.delete': 'INSERT INTO deposits VALUES(sample_id(8))',
};

// A SQL statement executed without a row change still counts as a write.
test('Hermes web: private operation previews, scoped grants and writes', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(read('./fixtures/hermes-web-ops/schema.sql'));
  const trigger = splitSqlStatements(read('../../supabase/migrations/20260915145105_buildings_insert_v3.sql'))
    .filter(s => /CREATE OR REPLACE FUNCTION app_private\.sinh_authorization_scope_toa_v1\(|CREATE TRIGGER z90_sinh_authorization_scope/.test(s));
  assert.equal(trigger.length, 2);
  for (const statement of trigger) await db.exec(statement);
  for (const handler of handlers) {
    const prefix = 'CREATE OR REPLACE FUNCTION app_private.hermes_' + handler + '_apply_v1(';
    const matches = statements.filter(s => s.includes(prefix));
    assert.equal(matches.length, 1, prefix);
    await db.exec(matches[0]);
  }
  const cases = WEB_ACTIONS_SPEC.filter(d => handlers.includes(d.handler));
  assert.deepEqual(cases.map(d => d.id).sort(), Object.keys(samples).sort());
  const tables = ['jobs', 'customers', 'leads', 'meters', 'room_reservations', 'areas', 'area_buildings',
    'notifications', 'buildings', 'floors', 'rooms'];
  const aliases = { tasks: 'jobs', deposits: 'room_reservations', categories: 'floors' };
  await db.exec(`
    CREATE TABLE writes (tbl text);
    CREATE TABLE changed (tbl text, id uuid);
    CREATE FUNCTION observe_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN INSERT INTO writes VALUES(TG_TABLE_NAME); RETURN NULL; END $$;
    CREATE FUNCTION observe_row() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD IS DISTINCT FROM NEW THEN INSERT INTO changed VALUES(TG_TABLE_NAME,coalesce(NEW.id,OLD.id)); END IF;
      RETURN NULL;
    END $$;
    ${tables.filter(tbl => tbl !== 'area_buildings').map(tbl =>
      'CREATE TRIGGER changed AFTER INSERT OR UPDATE OR DELETE ON ' + tbl +
      ' FOR EACH ROW EXECUTE FUNCTION observe_row();').join('\n')}
    ${tables.map(tbl => 'CREATE TRIGGER trace AFTER INSERT OR UPDATE OR DELETE ON ' + tbl +
      ' FOR EACH STATEMENT EXECUTE FUNCTION observe_write();').join('\n')}
  `);
  const writes = async () => (await db.query('SELECT tbl FROM writes ORDER BY tbl')).rows.map(r => r.tbl);
  for (const d of cases) await t.test(d.id, async () => {
    const args = samples[d.id];
    for (const [key, [, required]] of Object.entries(d.fields)) if (required) assert.ok(key in args, key);
    const call = async (write, { who = actor, company = org, buildings = [A, B, emptySite], changes = {} } = {}) =>
      (await db.query(`SELECT app_private.hermes_${d.handler}_apply_v1($1,$2,$3::uuid[],$4,$5,$6) AS result`,
        [company, who, buildings, d.id, JSON.stringify({ ...args, ...changes }), write])).rows[0].result;
    const reject = async (opts, code = '42501', setup = '', write = true) => {
      await db.exec('SAVEPOINT blocked');
      if (setup) await db.exec(setup);
      await assert.rejects(call(write, opts), { code });
      await db.exec('ROLLBACK TO blocked; RELEASE blocked');
    };
    await db.exec('BEGIN');
    try {
      const preview = await call(false);
      assert.ok(preview.title);
      if (!d.id.endsWith('.create')) assert.ok(preview.before.version);
      assert.deepEqual(await writes(), []);
      await reject({ who: B });
      await reject({ company: B });
      await reject({}, '42501', "INSERT INTO deny VALUES('super'),('sandbox')");
      if (d.scope === 'building' && d.id !== 'buildings.delete') {
        await reject({}, '42501', "INSERT INTO deny VALUES('admin'),('site')");
      }
      const demoTable = { customers: 'customers', tasks: 'jobs', leads: 'leads', meters: 'meters',
        buildings: 'buildings', areas: 'areas' }[d.id.split('.')[0]];
      if (demoTable && !d.id.endsWith('.create')) {
        const setup = `INSERT INTO deny VALUES('admin'); UPDATE ${demoTable} SET user_id=sample_id(10)`;
        await reject({}, '42501', setup, false);
        await reject({}, '42501', setup);
      }
      if (d.id === 'areas.delete' || d.id === 'buildings.delete') {
        const column = d.id === 'areas.delete' ? 'area_id' : 'building_id';
        for (const link of ['role_binding_scopes', 'member_override_scopes']) {
          const setup = `INSERT INTO ${link} SELECT organization_id,id FROM authorization_scopes WHERE ${column} IS NOT NULL`;
          await reject({}, '22023', setup, false);
          await reject({}, '22023', setup);
        }
      }
      if (d.id.startsWith('customers.')) {
        for (const setup of [
          // Still globally visible through another company.
          "UPDATE organization_memberships SET status='INACTIVE' WHERE organization_id=sample_id(1)",
          // Active in this company but outside the list of visible owners.
          'UPDATE customers SET user_id=sample_id(11)',
        ]) {
          await reject({}, '42501', setup);
          await reject({}, '42501', setup, false);
        }
      }
      if (d.scope === 'building') await reject({ buildings: [B] });
      if (d.scope === 'self') await reject({}, '42501', 'UPDATE notifications SET user_id=sample_id(4)');
      if (d.id.startsWith('areas.')) {
        // Org-wide v3 is insufficient for direct web INSERT/UPDATE. Soft-delete
        // and clearing area_buildings require legacy edit, including role overrides.
        const missing = d.id === 'areas.create' ? 'create' : 'edit';
        for (const setup of [
          'DELETE FROM staff_assignments',
          'UPDATE staff_assignments SET building_id=sample_id(3)',
          'UPDATE staff_assignments SET organization_id=sample_id(4)',
          'UPDATE roles SET organization_id=sample_id(4)',
          "UPDATE staff_assignments SET permissions='{}'",
          `UPDATE roles SET permissions=permissions #- '{areas,${missing}}'`,
        ]) {
          await reject({}, '42501', setup, false);
          await reject({}, '42501', setup);
        }
        if (d.id !== 'areas.create') await reject({ buildings: [A] });
      }
      for (const grant of [d.id, d.id.split('.')[0] + '.view', ...(extraGrants[d.id] ?? [])]) {
        await db.query('INSERT INTO deny VALUES($1)', [grant]);
        await reject({});
        await db.exec('DELETE FROM deny');
      }
      if (blockedStates[d.id]) await reject({}, '22023', blockedStates[d.id]);
      if (d.id === 'leads.convert') await reject({ changes: { voucherId: B } });
      if (d.id === 'rooms.create') await reject({ changes: { floor: 3 } }, '22023');
      if (d.id === 'meters.create') await reject({ changes: { buildingId: B } });
      if (d.id === 'categories.create') await reject({ changes: { floor: 0 } }, '22023');
      if (d.id === 'rooms.delete') await reject({ changes: { id: roomId } }, '22023');
      const result = await call(true);
      assert.ok(result.id);
      if (args.id) assert.equal(result.id, args.id);
      assert.equal(result.title, preview.title);
      const module = d.id.split('.')[0];
      const tbl = aliases[module] ?? module;
      assert.deepEqual((await db.query('SELECT * FROM changed')).rows, [{ tbl, id: result.id }]);
      assert.deepEqual(await writes(), d.id === 'areas.delete' ? ['area_buildings', 'areas'] : [tbl]);
      if (d.id.endsWith('.create')) await reject({}, '22023');
      if (d.id === 'buildings.create') {
        // The standard trigger gives every new building a scope, even if nobody is assigned.
        const scope = await db.query('SELECT id FROM authorization_scopes WHERE building_id=$1', [result.id]);
        assert.equal(scope.rows.length, 1);
        const { rows } = await db.query(
          "SELECT app_private.hermes_building_apply_v1($1,$2,$3::uuid[],'buildings.delete',$4,true) AS result",
          [org, actor, [result.id], JSON.stringify({ id: result.id })]);
        assert.equal(rows[0].result.id, result.id);
        assert.equal((await db.query('SELECT id FROM buildings WHERE id=$1 AND deleted_at IS NOT NULL', [result.id])).rows.length, 1);
        assert.deepEqual((await db.query('SELECT id FROM authorization_scopes WHERE building_id=$1', [result.id])).rows, scope.rows);
      }
    } finally {
      await db.exec('ROLLBACK');
    }
  });
});
