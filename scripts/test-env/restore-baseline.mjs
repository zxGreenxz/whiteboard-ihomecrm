import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {batBuocDichTest,credential,ketNoi,kiemCongCu,psql,psqlJson} from './lib.mjs';
import {withTestLock} from './lock.mjs';
const read=name=>readFileSync('supabase/baseline/'+name,'utf8').replaceAll('\r\n','\n');
const manifest=JSON.parse(read('manifest.json'));
const dump=read('schema.sql');
const hash=createHash('sha256').update(dump).digest('hex');
assert.equal(hash,manifest.sha256);
assert.equal(hash,'349d9ec723e494c14b1bc4316bbc7769f8b2b99a0ae88208a02d866d43fa4248');
const rolesHash=createHash('sha256').update(read('roles.sql')).digest('hex');
assert.equal(rolesHash,'a66bc5a150444a9cbb0b6c63b2ad4b9a728bc07cb29cf245fb3b8ee3c89b9268');
// Immutable pg_dump. Restore in a fresh namespace per application schema.
// Supabase maintains these platform objects. Do not change their live subscriptions.
const prefix='restore_'+randomBytes(6).toString('hex')+'_';
const parts=dump.split(/^--\n-- Name: [^\n]+; Type: ([^;]+); Schema: [^\n]*\n--\n/gm);
const selected=[];
for(let i=1;i<parts.length;i+=2){
 const kind=parts[i],sql=parts[i+1].trim();
 if(['EXTENSION','EVENT TRIGGER','PUBLICATION','PUBLICATION TABLE'].includes(kind)||/^COMMENT ON EXTENSION/.test(sql))continue;
 assert.ok(!/^\\/m.test(sql)&&!sql.includes('$ihome_drill$'));
 selected.push(sql.replace(/\b(public|app_private|demo_snapshot|api|clone_org)\b(?=\.|;|,|')/g,prefix+'$1'));
}
assert.ok(selected.length>6600);
// rooms.name_sort invokes room_sort_key which needs natural_sort_key during table creation.
const fn=selected.findIndex(s=>s.includes('CREATE FUNCTION '+prefix+'public.natural_sort_key('));
assert.ok(fn>0);
const [sortKey]=selected.splice(fn,1);
selected.splice(selected.findIndex(s=>s.includes('CREATE FUNCTION '+prefix+'public.room_sort_key(')),0,sortKey);
// Bound each SPI parse tree on the small TEST instance. Keep a single rollback boundary.
const batches=[];
for(let offset=0;offset<selected.length;offset+=80){
 const chunk=selected.slice(offset,offset+80).join('\n');
 assert.ok(!chunk.includes('$application_ddl$'));
 batches.push('DO $ihome_drill$ BEGIN EXECUTE $application_ddl$'+chunk+'$application_ddl$; END $ihome_drill$;');
}
const names=['api','app_private','clone_org','demo_snapshot','public'].map(n=>"'"+prefix+n+"'").join(',');
const roles=[...read('roles.sql').matchAll(/CREATE ROLE (\w+) NOLOGIN/g)].map(m=>"'"+m[1]+"'");
assert.equal(roles.length,7);
const ext=[...dump.matchAll(/^CREATE EXTENSION IF NOT EXISTS "?([\w-]+)"? WITH/gm)].map(m=>"'"+m[1]+"'");
assert.equal(ext.length,8);
kiemCongCu();
const cred=credential();
let receipt;
assert.equal(cred.testRef,'hzulujxgonszuleqticb');
const {test}=await ketNoi(cred);
await batBuocDichTest(cred,test);
await withTestLock({cred,test},async()=>{
 const [platform]=psqlJson(test,"select current_setting('server_version_num') as version, (select count(*) from pg_roles where rolname in ("+roles+")) as roles,(select count(*) from pg_extension where extname in ("+ext+")) as extensions, to_regclass('auth.users') is not null as auth");
 console.log(platform);
 assert.equal(platform.extensions,8);assert.ok(platform.auth);
 const before="select count(*) as n from pg_namespace where nspname in ("+names+")";
 assert.equal(psqlJson(test,before)[0].n,0);
 const q=String.raw`\pset tuples_only on
\pset format unaligned
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='20s';
SET LOCAL transaction_timeout='150s';
SET LOCAL check_function_bodies=false;
SET LOCAL search_path='';
SET LOCAL client_min_messages=warning;
${read('roles.sql')}
CREATE SCHEMA ${prefix}public;
${batches.join("\n")}
WITH ns AS (SELECT oid FROM pg_namespace WHERE nspname IN (${names})), c AS (SELECT * FROM pg_class WHERE relnamespace IN (SELECT oid FROM ns))
SELECT json_build_object('tables',count(*) filter(where relkind in ('r','p')),'views',count(*) filter(where relkind='v'),
'functions',(select count(*) from pg_proc where pronamespace in (select oid from ns) and prokind='f'),
'policies',(select count(*) from pg_policy where polrelid in (select oid from c)),
'triggers',(select count(*) from pg_trigger where tgrelid in (select oid from c) and not tgisinternal and tgconstraint=0),
'indexes',(select count(*) from pg_index where indrelid in (select oid from c) and not exists(select from pg_constraint where conindid=indexrelid and contype in ('u','p','x'))),
'partitions',count(*) filter(where relispartition),'public',(select count(*) from c where relkind in ('r','p') and relnamespace='${prefix}public'::regnamespace)) FROM c;
ROLLBACK;
`;
 const result=psql(test,q,{dungKhiLoi:true,timeoutMs:190000});
 if(result.status||!result.stdout.trim())throw Error(result.stderr.split('CONTEXT:')[0].slice(0,340));
 const counts=JSON.parse(result.stdout.trim());
 console.log(hash,counts);
 assert.equal(psqlJson(test,before)[0].n,0);
 assert.equal(psqlJson(test,"select count(*) as n from pg_roles where rolname in ("+roles+")")[0].n,platform.roles);
 console.log('rollback verified');
 for(const [name,n] of Object.entries(manifest.counts))assert.equal(counts[name],n,name);
 assert.equal(counts.partitions,0);
 assert.equal(counts.public,manifest.tablesBySchema.public);
 receipt={
   date:new Date().toISOString().slice(0,10), target:'Supabase ihomecrm-test', project:cred.testRef,
   version:platform.version, sha256:hash, rolesSha256:rolesHash,
   scope:'Application schemas in isolated namespaces, existing Supabase Auth and extensions, transactional roles, no publication or platform event trigger changes',
   result:{tablesRestored:counts.tables,tablesInPublicSchema:counts.public,functionsRestored:counts.functions,
     policiesRestored:counts.policies,viewsRestored:counts.views,indexesRestored:counts.indexes,
     triggersRestored:counts.triggers,runtimePartitionsLeaked:counts.partitions},
   errors:{total:0},rollbackVerified:true,
 };
},{waitForLockMs:900000});
if (process.argv.includes('--write')) {
  assert.ok(receipt?.rollbackVerified);
  manifest.status='Verified application schema restore on Supabase TEST in isolated namespaces';
  manifest.knownIssues=['Data, production ACLs and platform-managed objects require separate verification.'];
  manifest.restoreDrill=receipt;
  writeFileSync('supabase/baseline/manifest.json', JSON.stringify(manifest,null,2)+'\n');
}
