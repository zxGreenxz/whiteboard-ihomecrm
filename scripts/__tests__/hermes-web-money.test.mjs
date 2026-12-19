import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { splitSqlStatements } from '../network-center-function-bodies.mjs';
import { WEB_ACTIONS_SPEC } from '../../infra/hermes-broker/web-action-spec.mjs';
import { WEB_ACTIONS } from '../../infra/hermes-broker/web-action-contract.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const migration = name => read('../../supabase/migrations/' + name);
const base = migration('20260603000001_shareholder_profit_module.sql');
const ledger = migration('20261004212309_personal_finance_wallets.sql');
const cards = migration('20261008164757_company_wallets_and_payment_kinds.sql');
const actions = WEB_ACTIONS_SPEC.filter(d => d.handler === 'more');
const helpers = splitSqlStatements(migration('20261219153054_hermes_web_actions_v1.sql'))
  .filter(s => s.includes('CREATE OR REPLACE FUNCTION app_private.hermes_more_apply_v1('));
const [org, owner, other, outside] = [1,2,3,4].map(n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0'));

test('Hermes personal: real transaction RPC, owner and selected organization grants', async t => {
  assert.equal(helpers.length, 1);
  assert.deepEqual(actions.map(d => d.id), ['personal_finance.create', 'personal_finance.edit', 'personal_finance.delete']);
  for (const d of actions) {
    assert.equal(d.scope, 'self');
    assert.equal(WEB_ACTIONS.find(a => a.id === 'web_' + d.id)?.class, 'money');
  }
  // Only the org and permission lookups are simulated. Run the real ledger tables,
  // actor-scoped write RPC, version checks, receipt handling and Hermes helper.
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
    CREATE SCHEMA app_private; CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    INSERT INTO auth.users VALUES ('${owner}'), ('${other}');
    CREATE TABLE deny(k text);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT '${owner}'::uuid$$;
    CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql AS $$SELECT ARRAY['${org}'::uuid,'${outside}'::uuid]$$;
    CREATE FUNCTION public.get_my_permissions() RETURNS jsonb LANGUAGE sql AS $$
      SELECT CASE WHEN EXISTS(SELECT 1 FROM deny WHERE k='ui') THEN '{}'::jsonb
        WHEN EXISTS(SELECT 1 FROM deny WHERE k='root') THEN '{"__superadmin":true}'::jsonb
        ELSE '{"personal_finance":{"view":true,"create":true,"edit":true,"delete":true}}'::jsonb END$$;
    CREATE FUNCTION app_private.org_active_member_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$
      SELECT NOT EXISTS (SELECT 1 FROM deny WHERE k='inactive')$$;
    CREATE FUNCTION app_private.lock_org_for_decision_v1(uuid) RETURNS void LANGUAGE sql AS $$SELECT$$;
    CREATE FUNCTION app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid) RETURNS TABLE(allowed boolean)
      LANGUAGE sql AS $$SELECT NOT EXISTS (SELECT 1 FROM deny WHERE k=$3)$$;
    CREATE FUNCTION app_private.authorized_scope_v3(text,uuid) RETURNS TABLE(org_wide boolean)
      LANGUAGE sql AS $$SELECT $2='${org}'::uuid AND NOT EXISTS (SELECT 1 FROM deny WHERE k='limited:'||$1)$$;
    ${base.slice(base.indexOf('CREATE TABLE IF NOT EXISTS public.personal_transactions'),base.indexOf('CREATE INDEX IF NOT EXISTS idx_personal_txn_user_date'))}
    ${ledger.slice(ledger.indexOf('CREATE TABLE IF NOT EXISTS public.personal_wallets'))}
    ${cards.slice(0,cards.indexOf('CREATE TABLE IF NOT EXISTS public.company_wallets'))}
    SELECT public.personal_finance_bootstrap();
    INSERT INTO personal_wallets(user_id,name) VALUES ('${other}','Foreign');
    INSERT INTO personal_transactions(id,user_id,type,amount) VALUES ('${other}','${other}','INCOME',5);
    ${helpers[0]};
  `);
  const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
  const { id: walletId } = await one('SELECT id FROM personal_wallets WHERE is_default');
  const { id: foreignWallet } = await one("SELECT id FROM personal_wallets WHERE name='Foreign'");
  const sample = { walletId, type:'EXPENSE', categoryName:'Ăn uống', date:'2026-11-17', amount:50000, description:'Lunch' };
  const snapshot = () => one('SELECT (SELECT jsonb_agg(t ORDER BY t.id) FROM personal_transactions t) txns, (SELECT count(*) FROM personal_finance_requests) receipts');
  let id;
  for (const d of actions) await t.test(d.id, async () => {
    const verb = d.id.split('.')[1];
    const params = {create:sample, edit:{id,amount:75000,description:'Updated'}, delete:{id}}[verb];
    for (const [key, [, required]] of Object.entries(d.fields)) if (required) assert.ok(key in params, key);
    const call = async (write, {company=org,actor=owner,changes={}}={}) => (await one(
      'SELECT app_private.hermes_more_apply_v1($1,$2,ARRAY[]::uuid[],$3,$4,$5) AS result',
      [company,actor,d.id,JSON.stringify({...params,...changes}),write])).result;
    const before = await snapshot();
    const preview = await call(false);
    assert.ok(preview.before.version);
    assert.deepEqual(await snapshot(),before);
    for (const k of ['inactive','ui',d.id,'personal_finance.view','limited:'+d.id,'limited:personal_finance.view']) {
      await db.query('INSERT INTO deny VALUES($1)',[k]);
      await assert.rejects(call(false),{code:'42501'});
      await assert.rejects(call(true),{code:'42501'});
      await db.exec('DELETE FROM deny');
    }
    await db.exec("INSERT INTO deny VALUES('root')");
    await assert.rejects(call(true,{company:outside}),{code:'42501'});
    await db.exec('DELETE FROM deny');
    await assert.rejects(call(true,{actor:other}),{code:'42501'});
    await assert.rejects(call(true,{changes:{userId:other}}),{code:'22023'});
    if (verb==='create') {
      for (const changes of [{walletId:foreignWallet},{categoryName:'Missing'},{type:'INCOME'}])
        await assert.rejects(call(true,{changes}),{code:'42501'});
    } else {
      await assert.rejects(call(true,{changes:{id:other}}),{code:'42501'});
    }
    if (verb!=='delete') {
      for (const changes of [{amount:0},{amount:1.5},{amount:1000000000001},{date:'1899-01-01'},{description:'👩'.repeat(251)}])
        await assert.rejects(call(true,{changes}),{code:'22023'});
    }
    await db.exec('UPDATE personal_wallets SET hidden=true');
    await assert.rejects(call(true),{code:'42501'});
    await db.exec('UPDATE personal_wallets SET hidden=false; UPDATE personal_categories SET hidden=true');
    await assert.rejects(call(true),{code:'42501'});
    await db.exec('UPDATE personal_categories SET hidden=false');
    assert.deepEqual(await snapshot(),before);
    const result=await call(true);
    assert.equal(result.title,preview.title);
    if (verb==='create') id=result.id;
    assert.equal(result.id,id);
    const row=await one('SELECT * FROM personal_transactions WHERE id=$1',[id]);
    assert.equal(row.user_id,owner);
    assert.equal(row.wallet_id,walletId);
    assert.equal(row.version,{create:1,edit:2,delete:3}[verb]);
    assert.equal(Number(row.amount),verb==='create'?50000:75000);
    assert.equal(row.description,verb==='create'?'Lunch':'Updated');
    assert.equal(!!row.deleted_at,verb==='delete');
    assert.equal((await snapshot()).receipts,before.receipts+1);
    if (verb==='delete') await assert.rejects(call(true),{code:'42501'});
    const foreign = await one('SELECT * FROM personal_transactions WHERE user_id=$1', [other]);
    assert.equal(foreign.version,1);
    assert.equal(foreign.deleted_at,null);
  });
});
