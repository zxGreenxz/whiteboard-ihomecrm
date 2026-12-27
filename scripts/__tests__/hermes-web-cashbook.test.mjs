import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { WEB_ACTIONS_SPEC } from '../../infra/hermes-broker/web-action-spec.mjs';
import { WEB_ACTIONS } from '../../infra/hermes-broker/web-action-contract.mjs';
import { validateActionParams } from '../../infra/hermes-broker/action-catalog.mjs';
import { WEB_ID_SOURCES } from '../../infra/hermes-broker/web-id-sources.mjs';
import { W2B_REPORTS } from '../../infra/hermes-broker/wave2-b-contract.mjs';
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
const safe = value => assert.doesNotMatch(JSON.stringify(value), /0000999988887777|NEVER_EXPOSE|bank_account|bankAccount|account_number|accountNumber/);
const edit = { id:id(7),name:'Sổ Đà Nẵng' }, remove = { id:id(8) };
const badNames = ['0000999988887777','Sổ ０００１','Sổ ٣','Sổ₁','Sổ@Nhà','Sổ\nkhác','X'.repeat(81)];

test('Cashbook actions — broker accepts only a name or id and maps both to the existing report', () => {
  const specs = WEB_ACTIONS_SPEC.filter(x => x.id.startsWith('cashbooks.'));
  assert.deepEqual(specs.map(x => x.id).sort(),['cashbooks.delete','cashbooks.edit']);
  assert.ok(specs.every(x => x.scope === 'organization_scope'));
  assert.equal(W2B_REPORTS.cashbooks.permission,'cashbooks.view');
  assert.ok(W2B_REPORTS.cashbooks.fields.cashbookId);
  assert.match(migration('20261024120210_hermes_w2b_expense_max_amount_v1'), /'cashbookId',l[.]cashbook_id/);
  for (const [op,params] of [['edit',edit],['delete',remove]]) {
    const action = WEB_ACTIONS.find(a => a.id === 'web_cashbooks.' + op);
    assert.deepEqual(Object.keys(action.params).sort(),Object.keys(params).sort());
    const source = WEB_ID_SOURCES[action.id].id;
    assert.deepEqual([source.tool,source.report,source.key],['crm_read_report','cashbooks','cashbookId']);
    assert.deepEqual(validateActionParams(action,params),{ok:true,value:params});
    for (const data of [{accountNumber:'0000999988887777'},{userId:id(3)},{initialAmount:0},
      ...badNames.map(name => ({name}))]) {
      const out = validateActionParams(action,{...params,...data});
      assert.equal(out.ok,false);
      safe(out);
    }
  }
});

test('Cashbooks — real metadata and archive RPCs, receipt guard, scoped authorization and no bank details',async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const query = async (s,args) => (await db.query(s,args)).rows[0].r;
  await db.exec(fixture('directory').split('-- Additional CRM')[0].replace('FROM blocked', 'FROM public.blocked') +
    fixture('step').replace("'warehouses.create',true", "'cashbooks.edit',true,'cashbooks.delete',true,'warehouses.create',true") +
    block(baseline,'CREATE TABLE public.accounts (','\n);') + fixture('cashbook') +
    block(baseline,'CREATE FUNCTION public.update_cashbook_metadata_v1(', '$$;') +
    block(baseline,'CREATE FUNCTION public.archive_cashbook_v1(', '$$;') +
    fn(migration('20260724160000_finance_v2_cashbook_visibility_flags'),'public.list_cashbook_visibility_v2') +
    base.slice(base.indexOf('CREATE TABLE IF NOT EXISTS app_private.hermes_action_policies'), base.indexOf('-- Khoá thử (D6)')) +
    ['reason','guard','receipt_begin','receipt_finish'].map(name => fn(base,'app_private.hermes_action_' + name + '_v1')).join('') +
    fn(migration('20261021132433_hermes_write_name_resolve_v1'),'public.hermes_name_fold_v1'));
  await db.exec(fixture('lookup-dependencies'));
  await db.exec(web);
  await db.exec(activation);
  let transactional = false;
  const call = async (op, params, request = 50, basis = null) => {
    await db.exec('SET ROLE authenticated');
    try {
      const out = await query('SELECT public.hermes_web_action_v1($1,$2,$3,$4,$5,$6,$7) r',
        [{connectionId:id(6)}, 'web_cashbooks.' + op, basis ? 'apply' : 'preview', id(request), params, basis ? {} : null, basis]);
      safe(out);
      return out;
    } finally { if (!transactional) await db.exec('RESET ROLE'); }
  };
  const blocked = async (patch, run) => {
    await db.exec('BEGIN;' + patch);
    transactional = true;
    try {
      let out;
      try { out = await run(); } catch (e) { assert.equal(e.code, '42501'); return; }
      assert.equal(out.kind, 'rejected');
    } finally { transactional = false; await db.exec('ROLLBACK'); }
  };
  await t.test('Invalid data must fail before receipt insertion, even for direct calls',async () => {
    for (const data of [{accountNumber:'0000999988887777'},{initialAmount:0},{userId:id(3)},
      ...badNames.map(name => ({name}))]) {
      await assert.rejects(()=>call('edit',{...edit,...data},40,'a'.repeat(64)),{code:'22023'});
    }
    await assert.rejects(()=>call('delete',{...remove,name:'Trống'}),{code:'22023'});
    assert.equal(await query('SELECT count(*)::int r FROM app_private.hermes_action_receipts'),0);
  });
  await t.test('Both actions enforce company, membership, read, write, organization scope, visibility and per-book decisions',async () => {
    for (const [op,params] of [['edit',edit],['delete',remove]]) {
      for (const n of [9,11,12,13,75]) assert.equal((await call(op,{...params,id:id(n)})).kind,'rejected');
      for (const patch of [
        "UPDATE app_private.hermes_org_policies SET read_capabilities='{}'",
        "UPDATE app_private.hermes_connections SET read_capabilities='{}'",
        "UPDATE app_private.hermes_connections SET action_capabilities='{}'",
        "UPDATE app_private.hermes_org_policies SET action_capabilities='{}'",
        "UPDATE authorization_scopes SET scope_type='CASHBOOK', cashbook_id='"+params.id+"'",
        'UPDATE organization_memberships SET revoked_at=now()',
        'UPDATE organization_memberships SET valid_to=now()',
        ...['cashbooks.view','cashbooks.'+op].flatMap(k => [k,k+':'+params.id].map(g =>
          "INSERT INTO blocked VALUES ('"+g+"')"))
      ]) await blocked(patch,()=>call(op,params));
    }
  });
  await t.test('Archive refuses non-zero opening, pending closure, use as a receiving account and any posting reference',async () => {
    for (const change of ['initial_amount=100','initial_amount=-1','is_default=true','lock_date=current_date',
      "quick_default_building_id='"+id(3)+"'"]) {
      await blocked('UPDATE public.accounts SET '+change+" WHERE id='"+remove.id+"'",()=>call('delete',remove));
    }
    await blocked("INSERT INTO blocked VALUES('frozen')",()=>call('delete',remove));
    await blocked("INSERT INTO app_private.cashbook_closure_requests VALUES('"+remove.id+"','PENDING')",()=>call('delete',remove));
    for (const col of ['default_account_id_tk','default_account_id_tt']) {
      await blocked('UPDATE public.buildings SET '+col+"='"+remove.id+"'",()=>call('delete',remove));
    }
    // Each simplified reference in this fixture must independently block archive.
    const references = [...fixture('cashbook').matchAll(/^CREATE TABLE ((?:app_private|public)\.[a-z_]+)\(([^\n]+)\);/gm)];
    assert.equal(references.length,15);
    for (const [,name,cols] of references) {
      if (name.endsWith('closure_requests')) continue;
      for (const column of cols.split(',').filter(c => c.endsWith(' uuid'))) {
        await blocked('INSERT INTO '+name+'('+column.split(' ')[0]+") VALUES('"+remove.id+"')",()=>call('delete',remove));
      }
    }
  });
  await t.test('A changed book invalidates consent. A valid edit preserves metadata, archive soft-deletes and both replay safely',async () => {
    const snapshot = () => query("SELECT to_jsonb(a) - ARRAY['name','updated_at'] r FROM public.accounts a WHERE id=$1",[edit.id]);
    const before = await snapshot();
    const stale = await call('edit',edit,50);
    assert.equal(stale.kind,'preview');
    assert.equal(await query('SELECT name r FROM public.accounts WHERE id=$1',[edit.id]),'NEVER_EXPOSE');
    await db.query('UPDATE public.accounts SET updated_at=clock_timestamp() WHERE id=$1',[edit.id]);
    assert.equal((await call('edit',edit,50,stale.basis)).kind,'rejected');
    for (const [op,params,req,code] of [['edit',edit,51,'TK123456'],['delete',remove,52,'TK111111']]) {
      const preview = await call(op,params,req);
      assert.equal(preview.kind,'preview');
      assert.equal(preview.confirm,'required');
      assert.equal(preview.preview.target,'Sổ quỹ '+code);
      const done = await call(op,params,req,preview.basis);
      assert.equal(done.kind,'applied');
      assert.equal(done.result.id,params.id);
      assert.deepEqual(await call(op,params,req,preview.basis),done);
    }
    assert.equal(await query('SELECT name r FROM public.accounts WHERE id=$1',[edit.id]),edit.name);
    assert.deepEqual(await snapshot(),before);
    assert.equal(await query('SELECT deleted_at IS NOT NULL r FROM public.accounts WHERE id=$1',[remove.id]),true);
    assert.equal((await call('delete',remove,53)).kind,'rejected');
    const receipts = await query('SELECT jsonb_agg(r) r FROM app_private.hermes_action_receipts r');
    const audit = await query('SELECT jsonb_agg(event) r FROM web_audit');
    assert.equal(receipts.length,3);
    assert.equal(audit.length,3);
    safe(receipts);
    safe(audit);
  });
});
