import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {splitSqlStatements} from '../network-center-function-bodies.mjs';
import {canReadWeb,validWebRead,webSearch,webReadKey} from '../../infra/hermes-broker/web-read.mjs';
import {fullGrantBroker,FULL_GRANT_READ,FULL_GRANT_ACTION,FULL_GRANT_ORGANIZATION as organizationId,fullGrantId} from '../../infra/hermes-broker/full-grant-broker.fixture.mjs';
import {createActionCatalog} from '../../infra/hermes-broker/action-catalog.mjs';
import {createActionRuntime} from '../../infra/hermes-broker/action-runtime.mjs';
import {ACTION_PAGE_CATALOGS,PRODUCTION_ACTIONS} from '../../infra/hermes-broker/action-page-catalogs.mjs';
import {actionRequest} from '../../infra/hermes-broker/action-adapter.mjs';
import {webGuide} from '../../infra/hermes-broker/web-guide.mjs';
import {WEB_ORG_READ_KEYS} from '../../infra/hermes-broker/web-read.mjs';
import {HERMES_CAPABILITIES} from '../../infra/hermes-broker/capability-contract.mjs';
const catalog=createActionCatalog([...PRODUCTION_ACTIONS,...Object.values(ACTION_PAGE_CATALOGS).flat()]);

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const sample=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const org=sample(1),buildingId=sample(9);
const binding={connectionId:sample(4),tokenDigest:'test_only',expectedMembershipId:sample(15),expectedEpoch:2,
  expectedSessionRevision:3,expectedAuthorizationVersion:7,expectedPolicyVersion:4};
const cases=[
 ['web:buildings','areas.view','al',{id:sample(36),name:'Alpha',status:'ACTIVE'},[]],
 ['web:auto_debt','auto_debt.view','',{total:2,enabled:1},[]],
 ['web:dashboard','dashboard.view',buildingId,{buildingId,totalRooms:2,occupiedRooms:1,reservedRooms:1,expiringContracts30d:1},
   ['buildings.view','rooms.view','contracts.view']],
 ['web:dashboard:finance','dashboard.view_finance',buildingId,{buildingId,monthly:true,revenueThisMonth:20000,totalDebt:12},
   ['dashboard.view','buildings.view','invoices.view']],
 ['web:thu_tien','thu_tien.report',buildingId,{buildingId,monthly:true,invoiceCount:1,roundingCount:1,roundingAmount:50},
   ['buildings.view','thu_tien.view','invoices.view']],
];
test('Hermes reports, actual invoker projections and original RPC bodies',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec(read('./fixtures/hermes-web-forms/schema.sql'));
 await db.exec(read('./fixtures/hermes-web-reports/schema.sql'));
 for(const [filename,fn] of [
   ['20261021133823_hermes_action_foundation_v1.sql','app_private.hermes_action_binding_v1'],
   ['20261021190406_dashboard_total_debt_effective_outstanding_v1.sql','public.get_dashboard_summary'],
   ['20260908041231_invoice_actual_change_rounding_report.sql','public.get_invoice_rounding_report_v1']
 ]){
   const snippets=splitSqlStatements(read('../../supabase/migrations/'+filename)).filter(s=>s.includes('CREATE OR REPLACE FUNCTION '+fn+'('));
   assert.equal(snippets.length,1,fn);
   await db.exec(snippets[0]);
 }
 const migration=read('../../supabase/migrations/20261219153054_hermes_web_actions_v1.sql');
 const start=migration.indexOf('CREATE OR REPLACE FUNCTION app_private.hermes_forms_read_v1(');
 const end='GRANT EXECUTE ON FUNCTION public.hermes_web_read_v1(jsonb,text,text) TO authenticated;';
 const finish=migration.indexOf(end,start);
 assert.ok(start>=0 && finish>start);
 await db.exec(migration.slice(start,finish+end.length));
 const month=(await db.query("SELECT to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM') AS m")).rows[0].m;
 const call=async(key,search,setup='')=>{
   await db.exec('BEGIN');
   try{
     if(setup)await db.exec(setup);
     await db.exec('SET LOCAL ROLE authenticated');
     return (await db.query('SELECT public.hermes_web_read_v1($1,$2,$3) AS payload',[JSON.stringify(binding),key,search])).rows[0].payload;
   }finally{await db.exec('ROLLBACK')}
 };
 await t.test('Original template read remains available',async()=>{
  const out=await call('templates.view','Alpha');
  assert.equal(out.items.length,1);
  assert.ok(validWebRead(out,'templates.view',org,'Alpha'));
 });
 for(const [page,key,search,{monthly,...expected},extra] of cases)await t.test(key,async()=>{
   const readKeys=[key,...extra];
   assert.equal(webReadKey(page),key);
   assert.equal(webSearch(key,search),true);
   assert.ok(canReadWeb(readKeys,key));
   const out=await call(key,search);
   assert.deepEqual(out,{permission:key,organizationId:org,items:[{...expected,...(monthly?{month}:{})}]});
   assert.doesNotMatch(JSON.stringify(out),/NEVER_EXPOSE/);
   assert.ok(validWebRead(out,key,org,search));
   assert.ok(!validWebRead({...out,items:[{...out.items[0],account:'hidden'}]},key,org,search));
   assert.ok(!validWebRead(out,key,sample(3),search));
   if(search===buildingId){
     assert.ok(!validWebRead(out,key,org,sample(42)));
     await assert.rejects(call(key,sample(42)),{code:'42501'});
     await assert.rejects(call(key,''),{code:'22023'});
     await assert.rejects(call(key,buildingId,'UPDATE buildings SET deleted_at=now()'),{code:'42501'});
   }
   if(key==='areas.view'){
     assert.deepEqual(await call(key,''),out);
     assert.deepEqual((await call(key,'%')).items,[]);
   }
   for(const name of readKeys){
     assert.equal(canReadWeb(readKeys.filter(x=>x!==name),key),false);
     for(const sql of [
      "INSERT INTO deny VALUES('"+name+"')",
      "INSERT INTO deny VALUES('limited:"+name+"')",
      "UPDATE app_private.hermes_connections SET read_capabilities=array_remove(read_capabilities,'"+name+"')",
      "UPDATE app_private.hermes_org_policies SET read_capabilities=array_remove(read_capabilities,'"+name+"')",
      "UPDATE app_private.hermes_capabilities SET enabled=false WHERE capability='"+name+"'"
     ])await assert.rejects(call(key,search,sql),{code:'42501'});
   }
   for(const sql of ["INSERT INTO deny VALUES('super')","UPDATE app_private.hermes_org_policies SET scope_ids='{}'",
       "UPDATE authorization_scopes SET scope_type='BUILDING',building_id=sample_id(9)"])
     await assert.rejects(call(key,search,sql),{code:'42501'});
 });
});

// Real broker runtime with a fake read-only service.
{
const buildingId=fullGrantId('f');
const examples=[
 ['web:dashboard','dashboard.view',['buildings.view','rooms.view','contracts.view'],buildingId,
   {buildingId,totalRooms:5,occupiedRooms:1,reservedRooms:1,expiringContracts30d:1}],
 ['web:dashboard:finance','dashboard.view_finance',['dashboard.view','buildings.view','invoices.view'],buildingId,
   {buildingId,month:'2026-12',revenueThisMonth:100,totalDebt:2}],
 ['web:thu_tien','thu_tien.report',['buildings.view','thu_tien.view','invoices.view'],buildingId,
   {buildingId,month:'2026-12',invoiceCount:1,roundingCount:1,roundingAmount:5}],
 ['web:buildings','areas.view',[],'North',{id:fullGrantId('1'),name:'North',status:'ACTIVE'}],
 ['web:auto_debt','auto_debt.view',[],'',{total:7,enabled:3}],
];
for(const [page,permission,extra,search,item] of examples)test(page,async t=>{
  assert.ok(WEB_ORG_READ_KEYS.includes(permission));
  assert.equal(HERMES_CAPABILITIES[permission].resource,'organization_scope');
  const keys=[permission,...extra],guide=page==='web:dashboard:finance'?'web:dashboard':page;
  const key=guide===page?'lookup':'financeLookup';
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
    if(search===buildingId){
      override={buildingId:fullGrantId('e')};
      await assert.rejects(read({page,search}),{code:'backend_unavailable'});
      await assert.rejects(read({page,search:''}));
    }
  }
});
test('Report index never grants child reports',()=>{
 for(const page of ['reports_finance','reports_real_estate']){
   const nav=webGuide('web:'+page,[],[page+'.view']);
   assert.deepEqual(nav.queries,[]);
   assert.deepEqual(nav.reports,[]);
   assert.equal(nav.relatedSummary,undefined);
 }
 assert.equal(webGuide('web:reports_finance',[],['deposits.view']).relatedSummary.tool,'crm_read_deposits_held');
 assert.ok(webGuide('web:reports_real_estate',[],['reports_real_estate.vacant_rooms']).reports.includes('re_vacant_rooms'));
});
}
