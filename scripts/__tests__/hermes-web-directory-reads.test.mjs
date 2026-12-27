import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {splitSqlStatements} from '../network-center-function-bodies.mjs';
import {W2_DISABLED_KEYS} from '../../infra/hermes-broker/wave2-registry.mjs';
import {validWebRead,webSearch,canReadWeb,isWebRead,WEB_ORG_READ_KEYS} from '../../infra/hermes-broker/web-read.mjs';
import {fullGrantBroker,FULL_GRANT_READ,FULL_GRANT_ACTION,FULL_GRANT_ORGANIZATION as organizationId,fullGrantId} from '../../infra/hermes-broker/full-grant-broker.fixture.mjs';
import {createActionCatalog} from '../../infra/hermes-broker/action-catalog.mjs';
import {createActionRuntime} from '../../infra/hermes-broker/action-runtime.mjs';
import {ACTION_PAGE_CATALOGS,PRODUCTION_ACTIONS} from '../../infra/hermes-broker/action-page-catalogs.mjs';
import {actionRequest} from '../../infra/hermes-broker/action-adapter.mjs';
import {HERMES_CAPABILITIES} from '../../infra/hermes-broker/capability-contract.mjs';
const catalog=createActionCatalog([...PRODUCTION_ACTIONS,...Object.values(ACTION_PAGE_CATALOGS).flat()]);

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const sample=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const org=sample(1);
const binding={connectionId:sample(4),tokenDigest:'test_only',expectedMembershipId:sample(15),expectedEpoch:2,
 expectedSessionRevision:3,expectedAuthorizationVersion:7,expectedPolicyVersion:4};
const users='users.view',sale='sale_phong.view_analytics';
test('Hermes small organization projections',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec(read('./fixtures/hermes-web-forms/schema.sql'));
 await db.exec(read('./fixtures/hermes-web-directory-reads/schema.sql'));
 for(const [filename,...names] of [
   ['20261021133823_hermes_action_foundation_v1.sql','app_private.hermes_action_binding_v1'],
   ['20261218092724_lich_ngay_lam_va_cai_dat_cong_ty.sql','app_private.org_active_member_v1'],
   ['20260726020000_authz_admin_read_rpcs.sql','app_private.current_admin_org_v1','public.list_organization_members_v1'],
   ['20260902090518_pra_gate_view_analytics_theo_org.sql','app_private.pra_can_view_analytics_v1','public.pra_summary']
 ]){
   const statements=splitSqlStatements(read('../../supabase/migrations/'+filename));
   for(const fn of names){
     const sql=statements.filter(s=>s.toLowerCase().includes('create or replace function '+fn+'('));
     assert.equal(sql.length,1,fn);
     await db.exec(sql[0]);
   }
 }
 const migration=read('../../supabase/migrations/20261219153054_hermes_web_actions_v1.sql');
 const start=migration.indexOf('CREATE OR REPLACE FUNCTION app_private.hermes_forms_read_v1(');
 const end='GRANT EXECUTE ON FUNCTION public.hermes_web_read_v1(jsonb,text,text) TO authenticated;';
 const finish=migration.indexOf(end,start);
 assert.ok(start>=0 && finish>start);
 await db.exec(migration.slice(start,finish+end.length));
 const call=async(key,search='',setup='')=>{
   await db.exec('BEGIN');
   try{
     if(setup)await db.exec(setup);
     await db.exec('SET LOCAL ROLE authenticated');
     return (await db.query('SELECT public.hermes_web_read_v1($1,$2,$3) AS payload',[JSON.stringify(binding),key,search])).rows[0].payload;
   }finally{await db.exec('ROLLBACK')}
 };
 await t.test('Only expose in-scope membership IDs and eligible display names',async()=>{
   const out=await call(users);
   const first={membershipId:sample(15),name:'Alpha Demo'};
   const second={membershipId:sample(16),name:'Trần Văn Thử'};
   assert.deepEqual(out,{permission:users,organizationId:org,items:[first,second]});
   assert.ok(validWebRead(out,users,org));
   assert.deepEqual((await call(users,'Trần')).items,[second]);
   assert.deepEqual((await call(users,'demo')).items,[first]);
   assert.deepEqual((await call(users,'','INSERT INTO deny VALUES(\'admin\')')).items,[first]);
   for(const q of ['a@b','0900000000','ABC_DEF','%','x'.repeat(81)]){
     assert.ok(!webSearch(users,q));
     await assert.rejects(call(users,q),{code:'22023'});
   }
   for(const bad of [{userId:sample(2)},{email:'secret'},{name:'x@y'},{name:'123 456'},{name:'user_account'}])
     assert.ok(!validWebRead({...out,items:[{...first,...bad}]},users,org));
   const many=await call(users,'',`INSERT INTO organization_memberships(id,organization_id,user_id,status)
     SELECT sample_id(i),sample_id(1),sample_id(i+100),'ACTIVE' FROM generate_series(100,130) i;
     INSERT INTO profiles SELECT sample_id(i+100),'Many Members',NULL FROM generate_series(100,130) i`);
   assert.equal(many.items.length,20);
 });
 await t.test('Respect native directory permission and reject a different implicit admin company',async()=>{
   for(const sql of ["INSERT INTO deny VALUES('native:users.view')",
     "INSERT INTO organization_memberships VALUES(sample_id(27),sample_id(0),sample_id(2),'ACTIVE')"])
     await assert.rejects(call(users,'',sql),{code:'42501'});
 });
 await t.test('Seven Vietnam dates, exact organization, additive events only',async()=>{
   const out=await call(sale);
   const dates=(await db.query(`SELECT day::text AS "toDate",(day-6)::text AS "fromDate"
    FROM (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day) d`)).rows[0];
   assert.deepEqual(out,{permission:sale,organizationId:org,items:[
     {...dates,roomOpens:2,contactClicks:1,favorites:1,impressions:1,depositDialogs:1}]});
   assert.ok(validWebRead(out,sale,org));
   for(const bad of [{token:'hidden'},{roomOpens:-1},{fromDate:'2001-03-31'},{toDate:'2026-02-30'}])
     assert.ok(!validWebRead({...out,items:[{...out.items[0],...bad}]},sale,org));
   assert.equal((await call(sale,'',"DELETE FROM public_room_events WHERE organization_id=sample_id(1)")).items[0].roomOpens,0);
   await assert.rejects(call(sale,sample(9)),{code:'22023'});
 });
 await t.test('Refuse partial metrics, stale token associations, mixed tenants and denied owners',async()=>{
   for(const sql of ["UPDATE public_room_events SET token='secret_a' WHERE token='secret_other'",
     "DELETE FROM public_room_share_tokens WHERE token='secret_b'",
     "UPDATE public_room_events SET owner_id=sample_id(8) WHERE token='secret_a'",
     "UPDATE organization_memberships SET status='SUSPENDED' WHERE user_id=sample_id(7)",
     "UPDATE buildings SET deleted_at=now()",
     "INSERT INTO deny VALUES('admin')",
     `INSERT INTO public_room_events(token,organization_id,owner_id,session_id,event_type)
       SELECT 'many_'||i,sample_id(1),sample_id(7),'session','room_open' FROM generate_series(1,51) i`])
     await assert.rejects(call(sale,'',sql),{code:'42501'});
 });
 for(const [key,readKeys] of [[users,[users]],[sale,[sale,'sale_phong.view']]])await t.test(key+' overlay',async()=>{
   assert.ok(canReadWeb(readKeys,key));
   for(const name of readKeys){
     assert.equal(canReadWeb(readKeys.filter(x=>x!==name),key),false);
     for(const sql of [
       "INSERT INTO deny VALUES('"+name+"')",
       "INSERT INTO deny VALUES('limited:"+name+"')",
       "UPDATE app_private.hermes_connections SET read_capabilities=array_remove(read_capabilities,'"+name+"')",
       "UPDATE app_private.hermes_org_policies SET read_capabilities=array_remove(read_capabilities,'"+name+"')",
       "UPDATE app_private.hermes_capabilities SET enabled=false WHERE capability='"+name+"'"
     ])await assert.rejects(call(key,'',sql),{code:'42501'});
   }
   for(const sql of ["INSERT INTO deny VALUES('super')","UPDATE app_private.hermes_org_policies SET scope_ids='{}'",
     "UPDATE authorization_scopes SET scope_type='BUILDING',building_id=sample_id(9)"])
     await assert.rejects(call(key,'',sql),{code:'42501'});
 });
 await t.test('Do not enable disabled financial reports or reconciliation writes',async()=>{
   for(const key of ['reports_finance.handover_report','reports_finance.collection_cycle','reports_finance.reconcile']){
     if(!key.endsWith('.reconcile'))assert.ok(W2_DISABLED_KEYS.includes(key));
     assert.ok(!isWebRead(key));
     await assert.rejects(call(key),{code:'22023'});
   }
 });
});

const examples=[
 ['web:users','users.view',[],'Demo',{membershipId:fullGrantId('f'),name:'Alpha Demo'}],
 ['web:sale_phong:analytics','sale_phong.view_analytics',['sale_phong.view'],'',
   {fromDate:'2026-12-13',toDate:'2026-12-19',roomOpens:1,impressions:1,contactClicks:2,favorites:3,depositDialogs:4}],
];
for(const [page,permission,extra,search,item] of examples)test(page,async t=>{
  assert.ok(WEB_ORG_READ_KEYS.includes(permission));
  assert.equal(HERMES_CAPABILITIES[permission].resource,'organization_scope');
  const keys=[permission,...extra],guide=page==='web:sale_phong:analytics'?'web:sale_phong':page;
  const key=guide===page?'lookup':'analyticsLookup';
  const calls=[];
  let override={};
  const service={
    async prepareAction(_token,r){calls.push(actionRequest(catalog,r.op,r));return Object.freeze({})},
    async finalizeAction(){return {permission,organizationId,items:[{...item,...override}]}}
  };
  const actions=createActionRuntime({catalog,service});
  for(const missing of [...keys,null]){
    const {broker,token}=fullGrantBroker(t,undefined,{actions,withoutAction:FULL_GRANT_ACTION,
       withoutRead:FULL_GRANT_READ.filter(k=>k===missing||!keys.includes(k))});
    const read=async args=>JSON.parse((await broker.callTool(token,'crm_action_list',args)).content[0].text);
    if(missing && keys.length===1){
      await assert.rejects(read({page:guide}),{code:'tool_not_available'});
      await assert.rejects(read({page,search}),e=>['forbidden','tool_not_available'].includes(e.code));
      continue;
    }
    const dir=await read({page:guide});
    assert.deepEqual(dir.actions,[]);
    if(missing){
      assert.equal(dir[key],undefined);
      await assert.rejects(read({page,search}),e=>['forbidden','tool_not_available'].includes(e.code));
      continue;
    }
    assert.equal(dir[key].page,page);
    assert.equal(calls.length,0);
    assert.deepEqual(await read({page,search}),{permission,organizationId,items:[item]});
    assert.deepEqual(calls,[{op:permission,search}]);
    override={extra:'hidden'};
    await assert.rejects(read({page,search}),{code:'backend_unavailable'});
    override=permission==='users.view'?{name:'secret@example.invalid'}:{roomOpens:-5};
    await assert.rejects(read({page,search}),{code:'backend_unavailable'});
    const before=calls.length;
    await assert.rejects(read({page,search:permission==='users.view'?'0900000000':'one-building'}));
    assert.equal(calls.length,before);
  }
});
