import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {splitSqlStatements} from '../network-center-function-bodies.mjs';
import { WEB_ACTIONS_SPEC } from '../../infra/hermes-broker/web-action-spec.mjs';

import { validWebRead, webReadKey } from '../../infra/hermes-broker/web-read.mjs';

const read = path => readFileSync(new URL(path,import.meta.url),'utf8');
const source = splitSqlStatements(read('../../supabase/migrations/20261125034429_sale_phong_theo_cong_ty.sql'));
const actions = WEB_ACTIONS_SPEC.filter(d => d.handler === 'forms');
const migration = read('../../supabase/migrations/20261219153054_hermes_web_actions_v1.sql');
const sqlBlock = (fn, last) => {
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION app_private.' + fn + '(');
  const end = migration.indexOf(last, start);
  assert.ok(start >= 0 && end > start, 'Missing SQL for ' + fn);
  return migration.slice(start, end + last.length);
};
const sample = i => '00000000-0000-4000-8000-'+String(i).padStart(12,'0');
const [org,actor,other,connectionId] = [1,2,3,4].map(sample);
const binding = {connectionId,tokenDigest:'test_only',expectedMembershipId:sample(15),expectedEpoch:2,
  expectedSessionRevision:3,expectedAuthorizationVersion:7,expectedPolicyVersion:4};
const args = {
  'templates.edit':{id:sample(10),name:'New name'},
  'templates.delete':{id:sample(10)},
  'settings.create':{enabled:false},
  'settings.edit':{enabled:true},
  'sale_phong.manage_settings':{soonDays:45}
};
test('Hermes web forms: actor settings, templates and Sale RPC with synthetic grants', async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec(read('./fixtures/hermes-web-forms/schema.sql'));
 for (const name of ['org_building_owner_v1','sale_org_permission_v1','sale_org_wide_permission_v1',
   'public_room_settings_json_v1','get_public_room_settings_v1','save_public_room_settings_v1']){
   const fn=source.filter(s=>s.includes('CREATE OR REPLACE FUNCTION app_private.'+name+'(')||s.includes('CREATE OR REPLACE FUNCTION public.'+name+'('));
   assert.equal(fn.length,1,name);
   await db.exec(fn[0]);
 }
 const bindingFn = splitSqlStatements(read('../../supabase/migrations/20261021133823_hermes_action_foundation_v1.sql'))
    .find(s=>s.includes('CREATE OR REPLACE FUNCTION app_private.hermes_action_binding_v1('));
 assert.ok(bindingFn);
 await db.exec(bindingFn);
 // Keep BEGIN ATOMIC, function owners and actual read grants in this test.
 await db.exec(sqlBlock('hermes_forms_apply_v1', '$forms$;'));
 await db.exec(sqlBlock('hermes_forms_read_v1', 'GRANT EXECUTE ON FUNCTION public.hermes_web_read_v1(jsonb,text,text) TO authenticated;'));
 const one=async(sql,params=[])=>(await db.query(sql,params)).rows[0];
 for(const role of ['anon','service_role','hermes_store_executor','authenticated']){
   for(const name of ['app_private.hermes_forms_read_v1','public.hermes_web_read_v1']){
     const {allowed}=await one("SELECT has_function_privilege($1,$2,'EXECUTE') allowed",[role,name+'(jsonb,text,text)']);
     assert.equal(allowed,role==='authenticated');
   }
 }
 const snapshot=()=>one('SELECT (SELECT jsonb_agg(t ORDER BY t.id) FROM document_templates t) templates,(SELECT jsonb_agg(s ORDER BY s.id) FROM settings s) settings,(SELECT jsonb_agg(p ORDER BY p.owner_id) FROM public_room_settings p) sale');
 const readRows=async (key,search='',b=binding)=>(await one('SELECT public.hermes_web_read_v1($1,$2,$3) AS result',[JSON.stringify(b),key,search])).result;
 const reject=async (call,setup='',code='42501')=>{
   await db.exec('BEGIN');
   try{
     if(setup)await db.exec(setup);
     await assert.rejects(call(),{code});
   }finally{await db.exec('ROLLBACK')}
 };
 await t.test('The invoker can only call the guarded read entry point with allowed inputs',async()=>{
   await db.exec('BEGIN; SET LOCAL ROLE authenticated');
   try{
     const out=await readRows('templates.view','T1');
     assert.equal(out.items.length,1);
     assert.deepEqual(out.items[0],{name:'Alpha',code:'T1',id:sample(10),type:'lease_contract',isDefault:false});
   }finally{await db.exec('ROLLBACK')}
   for(const [key,term] of [['templates.delete',''],['settings.view','abc'],['sale_phong.view',' '],
      ['templates.view','a'.repeat(101)],['templates.view','abc\n'],['templates.view',null]])
     await reject(()=>readRows(key,term),'','22023');
 });
 for(const key of ['templates.view','settings.view','sale_phong.view'])await t.test(key,async()=>{
   const before=await snapshot();
   const out=await readRows(key);
   assert.equal(webReadKey('web:'+key.split('.')[0]),key);
   assert.equal(validWebRead(out,key,org),true);
   assert.equal(validWebRead(out,key,other),false);
   assert.equal(validWebRead({...out,items:[{...out.items[0],content:'unexpected'}]},key,org),false);
   assert.equal(out.permission,key);
   assert.equal(out.organizationId,org);
   assert.doesNotMatch(JSON.stringify(out),/NEVER_EXPOSE|Private|Foreign/);
   if(key==='templates.view'){
     assert.equal(out.items.length,2);
     assert.equal((await readRows(key,'T1')).items[0].id,sample(10));
     assert.equal((await readRows(key,'%')).items.length,0);
     await reject(()=>readRows(key),"INSERT INTO deny VALUES ('rls')");
   }
   if(key==='settings.view')assert.deepEqual(out.items,[{stored:false,showExpiringContracts:true}]);
   if(key==='sale_phong.view')assert.deepEqual(out.items,[{stored:true,soonDays:30}]);
   for(const setup of ["UPDATE app_private.hermes_org_policies SET enabled=false",
    "UPDATE app_private.hermes_org_policies SET read_capabilities='{}'",
    "UPDATE app_private.hermes_connections SET read_capabilities='{}'",
    "UPDATE app_private.hermes_connections SET scope_ids=ARRAY[sample_id(9)]",
    "UPDATE app_private.hermes_org_policies SET scope_ids='{}'",
    "UPDATE app_private.hermes_capabilities SET enabled=false",
    "UPDATE app_private.hermes_sessions SET provider_session_id=sample_id(8)",
    "UPDATE authorization_scopes SET scope_type='BUILDING',building_id=sample_id(9)",
    ...['session','inactive','super','offboarded','limited:'+key,key].map(k=>"INSERT INTO deny VALUES('"+k+"')")])
     await reject(()=>readRows(key),setup);
   for(const k of ['expectedPolicyVersion','expectedAuthorizationVersion','expectedEpoch','expectedSessionRevision'])
     await reject(()=>readRows(key,'',{...binding,[k]:99}),'','PT409');
   await reject(()=>readRows(key,'',{...binding,expectedMembershipId:other}),'','PT409');
   assert.deepEqual(await snapshot(),before);
 });
 assert.deepEqual(actions.map(a=>a.id).sort(),Object.keys(args).sort());
 // Exercise creation before edit and rename before deletion, independent of catalog order.
 for(const id of Object.keys(args))await t.test(id,async()=>{
   const d=actions.find(item=>item.id===id);
   assert.equal(d.scope,'organization_scope');
   assert.deepEqual(Object.keys(d.fields).sort(),Object.keys(args[id]).sort());
   const params=args[d.id];
   const run=async (write,{company=org,who=actor,patch={}}={})=>(await one(
    "SELECT app_private.hermes_forms_apply_v1($1,$2,'{}'::uuid[],$3,$4,$5) AS result",
    [company,who,d.id,JSON.stringify({...params,...patch}),write])).result;
   const initial=await snapshot();
   const preview=await run(false);
   assert.ok(preview.title);
   assert.doesNotMatch(JSON.stringify(preview),/NEVER_EXPOSE/);
   assert.deepEqual(await snapshot(),initial);
   await reject(()=>run(true,{company:other}));
   await reject(()=>run(true,{who:other}));
   await reject(()=>run(true,{patch:{userId:other}}),'','22023');
   const required=[d.id,d.id.split('.')[0]+'.view',...(d.id==='templates.delete'?['templates.edit']:[])];
   for(const k of ['super','inactive',...required,...required.map(x=>'limited:'+x)]){
     await reject(()=>run(false),"INSERT INTO deny VALUES('"+k+"')");
     await reject(()=>run(true),"INSERT INTO deny VALUES('"+k+"')");
   }
   if(d.id.startsWith('templates.')){
     await reject(()=>run(true,{patch:{id:sample(11)}}),'','22023');
     for(const n of [12,13])await reject(()=>run(true,{patch:{id:sample(n)}}));
     await reject(()=>run(true),"INSERT INTO deny VALUES('rls')");
     await reject(()=>run(true),"INSERT INTO deny VALUES('admin')");
     if(d.id==='templates.delete')for(const link of [
       'UPDATE buildings SET contract_template_id=sample_id(10)','INSERT INTO rooms VALUES(sample_id(10))',
       'INSERT INTO contracts VALUES(null,sample_id(10))','INSERT INTO invoices VALUES(sample_id(10))'])
       await reject(()=>run(true),link,'22023');
   }
   if(d.id==='settings.create')await reject(()=>run(true),"INSERT INTO settings(organization_id,user_id,key,value) VALUES(sample_id(1),sample_id(2),'contract_show_expiring_status','true')",'40001');
   if(d.id==='settings.edit')await reject(()=>run(true),"DELETE FROM settings WHERE user_id=sample_id(2)",'40001');
   if(d.id==='settings.create')await reject(()=>run(true),"INSERT INTO settings(organization_id,user_id,key,value) VALUES(sample_id(3),sample_id(2),'contract_show_expiring_status','true')");
   if(d.id==='settings.edit')await reject(()=>run(true),"UPDATE settings SET organization_id=sample_id(3)");
   if(d.id==='sale_phong.manage_settings'){
    for(const soonDays of [-1,1.5,366,30])await reject(()=>run(true,{patch:{soonDays}}),'','22023');
    await reject(()=>run(true),'UPDATE public_room_settings SET organization_id=sample_id(3)');
    await reject(()=>run(true),'UPDATE hotlines SET is_active=false','22023');
    await reject(()=>run(true),"UPDATE public_room_settings SET sale_policy=' padded '",'22023');
    await reject(()=>run(true),'INSERT INTO buildings VALUES(sample_id(12),sample_id(1),sample_id(2))');
   }
   assert.deepEqual(await snapshot(),initial);
   const saved=await run(true);
   assert.ok(saved.id);
   assert.equal(saved.title,preview.title);
   const current=await snapshot();
   assert.notDeepEqual(current,initial);
   if(d.id==='templates.edit')assert.equal((await readRows('templates.view','T1')).items[0].name,params.name);
   if(d.id==='templates.delete')assert.deepEqual((await readRows('templates.view','T1')).items,[]);
   if(d.id.startsWith('settings.'))assert.deepEqual((await readRows('settings.view')).items,[{stored:true,showExpiringContracts:params.enabled}]);
   if(d.id==='sale_phong.manage_settings')assert.deepEqual((await readRows('sale_phong.view')).items,[{stored:true,soonDays:params.soonDays}]);
   if(d.id==='templates.edit')assert.equal(current.templates.find(x=>x.id===sample(10)).name,params.name);
   if(d.id==='templates.delete')assert.ok(current.templates.find(x=>x.id===sample(10)).deleted_at);
   if(d.id.startsWith('settings.'))assert.equal(current.settings.find(x=>x.user_id===actor).value,params.enabled);
   if(d.id==='sale_phong.manage_settings'){
     const {updated_at,...record}=current.sale[0];
     assert.deepEqual({...record,updated_at:initial.sale[0].updated_at},{...initial.sale[0],soon_days:45});
   }
 });
});
