import assert from 'node:assert/strict';
import { WEB_ACTIONS_SPEC } from '../../infra/hermes-broker/web-action-spec.mjs';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/^\uFEFF/, '').replaceAll('\r', '');
const baseline = read('../../supabase/baseline/schema.sql');
const history = read('../../supabase/migrations/20261218103057_bo_sinh_viec_lich_su_doi_han.sql');
const delay = read('../../supabase/migrations/20261218120143_doi_viec_co_ly_do.sql');
const web = read('../../supabase/migrations/20261219153054_hermes_web_actions_v1.sql');
function block(source, from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert(start >= 0 && end > start, from);
  return source.slice(start, end + to.length) + '\n';
}
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [org, actor, building, , contract, job, request, staff, , other] = Array.from({length: 10}, (_, i) => uuid(i+1));
const sql = s => s.replace(/@(\d+)/g, (_, i) => uuid(Number(i)));

test('Private handover and owner-only postponement decisions with real SQL', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const exec = s => db.exec(sql(s));
  const row = async s => (await db.query(sql(s))).rows[0];
  await exec('CREATE SCHEMA app_private; CREATE SCHEMA auth; CREATE TABLE organizations(id uuid PRIMARY KEY);');
  await exec(['contract_status','payment_cycle'].map(x => block(baseline, 'CREATE TYPE public.' + x + ' ', '\n);')).join('') +
    ['contracts','asset_handovers','jobs'].map(x => block(baseline,'CREATE TABLE public.' + x + ' ', '\n);')).join('') +
    block(baseline,'CREATE FUNCTION public.set_user_id_from_auth()', '\n$$;') +
    block(baseline,'CREATE TRIGGER asset_handovers_set_user_id_audit ', ';') +
    'ALTER TABLE public.jobs ADD PRIMARY KEY(id), ADD COLUMN postpone_count integer DEFAULT 3 NOT NULL;\n' +
    read('fixtures/hermes-web/jobs.sql') +
    block(history,'CREATE TABLE IF NOT EXISTS public.job_deadline_changes (','\n);') +
    block(delay,'ALTER TABLE public.job_deadline_changes ADD COLUMN IF NOT EXISTS owner_note',"WHERE status = 'PENDING_OWNER';") +
    block(delay,'CREATE TABLE IF NOT EXISTS app_private.job_deadline_writer_xids (',"app_private.jobs_deadline_guard_v1('system');") +
    block(delay,'CREATE OR REPLACE FUNCTION app_private.job_expire_postpone_v1()', 'EXECUTE FUNCTION app_private.job_expire_postpone_v1();') +
    block(delay,'CREATE OR REPLACE FUNCTION public.decide_job_postpone_v1(', '\n$fn$;') +
    block(web, 'CREATE OR REPLACE FUNCTION app_private.hermes_next_tasks_apply_v1(', '$next_tasks$;') +
    block(web, 'REVOKE ALL ON FUNCTION app_private.hermes_next_tasks_apply_v1(', ';'));
  await exec(`INSERT INTO job_deadline_changes(id,organization_id,job_id,seq,old_deadline,new_deadline,kind,status,actor_id,reason_text)
  VALUES('@7','@1','@6',4,'2026-12-25 01:00Z','2026-12-26 01:00Z','POSTPONE','PENDING_OWNER','@8','private reason');`);
  await exec(block(baseline,'CREATE FUNCTION public.building_of_contract(', '\n$$;'));
  const handover = {id: contract, type:'CHECK_IN', date:'2026-12-23', items:'{"items":["1 bàn","2 ghế"]}'};
  const approval = {id:job,decision:'ACCEPT'};
  const call = async (action, params, write=false, user=actor, sites=[building], company=org) =>
    (await db.query('SELECT app_private.hermes_next_tasks_apply_v1($1,$2,$3::uuid[],$4,$5::jsonb,$6) AS r',
      [company,user,sites,action,JSON.stringify(params),write])).rows[0].r;
  const denied = (fn, code='42501') => assert.rejects(fn, {code});
  const hand = (p=handover, write=false) => call('contracts.handover',p,write);
  const approve = (p=approval, write=false) => call('tasks.approve',p,write);
  // Use transactions to revert the synthetic changes after each case.
  async function revert(change, fn) {
    await exec('BEGIN; ' + change);
    try { await fn(); } finally { await exec('ROLLBACK'); }
  }
  for (const [action, params, keys] of [
    ['contracts.handover',handover,['contracts.view','rooms.view','assets.view','assets.create','asset-policy']],
    ['tasks.approve',approval,['tasks.view','tasks.edit','owner','flag']]
  ]) {
    const spec = WEB_ACTIONS_SPEC.find(x => x.id === action);
    assert.equal(spec.scope, 'building');
    assert.deepEqual(Object.keys(params), Object.keys(spec.fields));
    for (const write of [false,true]) {
      for (const k of [...keys,'super','member','access',action,'buildings.view','scope.'+action])
        await revert("INSERT INTO blocked VALUES ('"+k+"');", () => denied(() => call(action,params,write)));
      await denied(() => call(action,params,write,other));
      await denied(() => call(action,params,write,actor,[other]));
      await denied(() => call(action,params,write,actor,[building],other));
      await denied(() => call(action,{...params,signedBy:actor},write),'22023');
      for (const change of ["UPDATE buildings SET user_id='@9'","UPDATE buildings SET is_virtual=true","UPDATE rooms SET deleted_at=now()",
        "UPDATE rooms SET organization_id='@10'","UPDATE buildings SET deleted_at=now()"])
        await revert(change, () => denied(() => call(action,params,write)));
    }
  }
  await denied(() => call('contracts.approve',handover,true),'22023');
  for (const change of ["UPDATE contracts SET user_id='@9'","UPDATE contracts SET status='DRAFT'","UPDATE contracts SET deleted_at=now()"])
    await revert(change, () => denied(() => hand()));
  for (const items of ['{}','not-json','{"items":[]}','{"items":[""]}','{"items":["TV"],"items":["2"]}','{"items":[{"signed":true}]}','{"items":["TV"],"signature":"fake"}'])
    await denied(() => hand({...handover,items},true),'22023');
  await denied(() => hand({...handover,type:'SIGN'},true),'22023');
  await denied(() => hand({...handover,date:'2026-02-30'},true),'22023');
  const h1 = await hand();
  assert.match(h1.title,/HD-1/);
  assert.equal((await row('SELECT count(*)::int n FROM asset_handovers')).n,0);
  await exec("UPDATE contracts SET notes='changed'");
  assert.notEqual((await hand()).before.version,h1.before.version);
  const written = await hand(handover,true);
  assert.deepEqual(await row('SELECT id,user_id,organization_id,contract_id,type,items,landlord_signature,tenant_signature FROM asset_handovers'),
    {id:written.id,user_id:actor,organization_id:org,contract_id:contract,type:'CHECK_IN',items:handover.items,landlord_signature:null,tenant_signature:null});
  await denied(() => hand(handover,true),'40001');
  await hand({...handover,type:'CHECK_OUT'},true);
  assert.equal((await row('SELECT count(*)::int n FROM asset_handovers')).n,2);

  for (const change of ["UPDATE jobs SET user_id='@9'","UPDATE job_deadline_changes SET actor_id='@2'",
      "UPDATE job_deadline_changes SET actor_id='@10'","UPDATE job_deadline_changes SET status='APPLIED'",
      "UPDATE job_deadline_changes SET kind='OWNER_SET'","UPDATE job_deadline_changes SET organization_id='@10'",
      "UPDATE jobs SET assignee_id='@2'; UPDATE job_deadline_changes SET actor_id='@2',status='PENDING_OWNER'"])
    await revert(change, () => denied(() => approve(approval,true)));
  await revert("UPDATE job_deadline_changes SET old_deadline=now()",() => denied(() => approve(approval,true),'40001'));
  await denied(() => approve({...approval,decision:'COMPLETE'},true),'22023');
  const a1 = await approve();
  assert.match(a1.title,/25\/12\/2026 08:00.*26\/12\/2026 08:00/);
  assert(!JSON.stringify(a1).includes('private reason'));
  assert.equal((await row('SELECT status FROM job_deadline_changes')).status,'PENDING_OWNER');
  await exec("UPDATE job_deadline_changes SET reason_text='revised reason'");
  assert.notEqual((await approve()).before.pending.version,a1.before.pending.version);
  for (const decision of ['REJECT','ACCEPT']) {
    await revert('',async () => {
      assert.equal((await approve({id:job,decision},true)).id,job);
      assert.deepEqual(await row('SELECT id,status,actor_id,owner_decided_by,owner_decision,reason_text FROM job_deadline_changes'),
        {id:request,status:decision==='ACCEPT'?'APPLIED':'REJECTED',actor_id:staff,owner_decided_by:actor,
          owner_decision:decision+'ED',reason_text:'revised reason'});
      assert.deepEqual(await row("SELECT status,postpone_count,deadline='2026-12-26 01:00Z' moved,completion_attachments,accepted_at FROM jobs"),
        {status:'IN_PROGRESS',postpone_count:decision==='ACCEPT'?4:3,moved:decision==='ACCEPT',completion_attachments:['proof'],accepted_at:null});
      await denied(() => approve(approval,true));
    });
  }
  assert.equal((await row("SELECT has_function_privilege('authenticated','app_private.hermes_next_tasks_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean)','execute') allowed")).allowed,false);
});
