import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { WEB_ACTIONS_SPEC } from '../../infra/hermes-broker/web-action-spec.mjs';
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').replaceAll('\r', '');
const migration = name => read('../../supabase/migrations/' + name + '.sql');
const web = migration('20261219153054_hermes_web_actions_v1');
const activation = migration('20261219153814_hermes_web_actions_activation_v1');
const baseline = read('../../supabase/baseline/schema.sql');
const base = migration('20261021133823_hermes_action_foundation_v1');
const id = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const fixture = name => read('fixtures/hermes-web/' + name + '.sql').replace(/@(\d+)/g, (_, n) => id(n));
function block(source, start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i);
  assert(i >= 0 && j > i, start);
  return source.slice(i, j + end.length) + '\n';
}
const fn = (source, name) => block(source, 'CREATE OR REPLACE FUNCTION ' + name + '(', '$fn$;');
const safe = value => assert.doesNotMatch(JSON.stringify(value), /0000999988887777|NEVER_EXPOSE|bank_account|bankAccount|matching_rules|matchingRules/);
test('Auto debt — private state changes, disabled-only removal and redacted receipts', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const query = async (s, args) => (await db.query(s, args)).rows[0].r;
  const actions = WEB_ACTIONS_SPEC.filter(x => x.id.startsWith('auto_debt.'));
  assert.deepEqual(actions.map(x => x.id).sort(), ['auto_debt.delete', 'auto_debt.edit']);
  for (const entry of actions) {
    assert.equal(entry.scope, 'organization_scope');
    assert.deepEqual(Object.keys(entry.fields).sort(), entry.id.endsWith('.edit') ? ['enabled','id'] : ['id']);
  }
  await db.exec(fixture('directory').split('-- Additional CRM')[0].replace('FROM blocked', 'FROM public.blocked') +
    fixture('step').replace("'warehouses.create',true", "'auto_debt.edit',true,'auto_debt.delete',true,'warehouses.create',true") +
    block(baseline,'CREATE TABLE public.auto_debt_config (','\n);') + fixture('auto') +
    block(baseline,'CREATE FUNCTION public.current_visible_owner_ids()', '$$;') +
    block(baseline,'CREATE FUNCTION public.can_access_org_entity(', '$$;') +
    base.slice(base.indexOf('CREATE TABLE IF NOT EXISTS app_private.hermes_action_policies'), base.indexOf('-- Khoá thử (D6)')) +
    ['reason','guard','receipt_begin','receipt_finish'].map(name => fn(base,'app_private.hermes_action_' + name + '_v1')).join('') +
    fn(migration('20261021132433_hermes_write_name_resolve_v1'),'public.hermes_name_fold_v1'));
  await db.exec(fixture('lookup-dependencies').replace(/^CREATE TABLE public[.]auto_debt_config.*$/m, ''));
  await db.exec(web);
  await db.exec(activation);
  let transactional = false;
  const call = async (op, params, request = 50, basis = null) => {
    await db.exec('SET ROLE authenticated');
    try {
      const out = await query('SELECT public.hermes_web_action_v1($1,$2,$3,$4,$5,$6,$7) r',
        [{connectionId:id(6)}, 'web_auto_debt.' + op, basis ? 'apply' : 'preview', id(request), params, basis ? {} : null, basis]);
      safe(out);
      return out;
    } finally { if (!transactional) await db.exec('RESET ROLE'); }
  };
  const find = async (search, op='edit') => (await call(op,{lookupField:'id',search})).items;
  const edit = {id:id(20),enabled:false};
  const remove = {id:id(21)};
  const blocked = async (patch, run) => {
    await db.exec('BEGIN;' + patch);
    transactional = true;
    try {
      let out;
      try { out = await run(); } catch (e) { assert.equal(e.code, '42501'); return; }
      assert.equal(out.kind, 'rejected');
    } finally { transactional = false; await db.exec('ROLLBACK'); }
  };
  await t.test('No account field passes through the action contract or lookup', async () => {
    assert.deepEqual((await find('gạch nợ')).map(x => x.id), [id(20),id(21)]);
    assert.deepEqual((await find('đang bật')).map(x => x.id), [id(20)]);
    assert.deepEqual((await find('đã tắt','delete')).map(x => x.id), [id(21)]);
    assert.deepEqual(await find('đang bật','delete'), []);
    assert.equal((await find('02/09/2026'))[0].id,id(20));
    assert.equal((await find('2026-09-01'))[0].id,id(21));
    assert.equal((await find(id(20)))[0].id,id(20));
    for (const input of [{...edit,bankAccount:'not-accepted'}, {...edit,matchingRules:{}}, {...edit,userId:id(2)}, {...edit,enabled:1}])
      await assert.rejects(()=>call('edit',input),{code:'22023'});
    await assert.rejects(()=>find('123456789'),{code:'22023'});
    assert.equal(await query('SELECT count(*)::int r FROM app_private.hermes_action_receipts'),0);
  });
  await t.test('Scope, owner, active membership, immutable rules and deletion floor', async () => {
    for (const n of [22,23,24,25,26]) {
      assert.equal((await call('edit',{id:id(n),enabled:true})).kind,'rejected');
      assert.equal((await call('delete',{id:id(n)})).kind,'rejected');
    }
    assert.equal((await call('delete',{id:id(20)})).kind,'rejected');
    assert.equal((await call('edit',{...edit,enabled:true})).kind,'rejected');
    for (const [op,params] of [['edit',edit],['delete',remove]]) {
      for (const patch of [
        "UPDATE app_private.hermes_org_policies SET read_capabilities='{}'",
        "UPDATE app_private.hermes_connections SET action_capabilities='{}'",
        "UPDATE authorization_scopes SET scope_type='BUILDING', building_id='" + id(3) + "'",
        "UPDATE organization_memberships SET revoked_at=now()",
        ...['auto_debt.view','auto_debt.'+op].flatMap(key => ['', 'rls.', 'v3.'].map(prefix =>
          "INSERT INTO blocked VALUES ('"+prefix+key+"')"))
      ]) {
        await blocked(patch, ()=>call(op,params));
        await blocked(patch, ()=>call(op,{lookupField:'id',search:'gạch nợ'}));
      }
    }
  });
  await t.test('CAS invalidates a stale preview, then toggles and deletes with replay protection', async () => {
    const stale = await call('edit',edit,50);
    assert.equal(stale.kind,'preview');
    assert.equal(stale.confirm,'required');
    await db.exec("UPDATE auto_debt_config SET updated_at=clock_timestamp() WHERE id='" + id(20) + "'");
    assert.equal((await call('edit',edit,50,stale.basis)).kind,'rejected');
    for (const [op,params,req] of [['edit',edit,51],['edit',{...edit,enabled:true},52],['delete',remove,53]]) {
      const preview = await call(op,params,req);
      assert.equal(preview.kind,'preview');
      const done = await call(op,params,req,preview.basis);
      assert.equal(done.kind,'applied');
      assert.equal(done.result.id,params.id);
      assert.deepEqual(await call(op,params,req,preview.basis),done);
      if (op==='edit') assert.equal(await query('SELECT is_enabled r FROM auto_debt_config WHERE id=$1',[params.id]),params.enabled);
    }
    assert.equal(await query('SELECT count(*)::int r FROM auto_debt_config WHERE id=$1',[id(21)]),0);
    assert.equal(await query("SELECT count(*)::int r FROM auto_debt_config WHERE bank_account='0000999988887777'"),6);
    const receipts = await query('SELECT jsonb_agg(r) r FROM app_private.hermes_action_receipts r');
    const audit = await query('SELECT jsonb_agg(event) r FROM web_audit');
    assert.equal(receipts.length,4);
    assert.equal(audit.length,4);
    safe(receipts);
    safe(audit);
  });
});
