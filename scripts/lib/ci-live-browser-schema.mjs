import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildTransaction} from '../apply-reviewed-migration.mjs';
import {bam, danhGiaMienTruPinned} from '../check-forward-migration-idempotent.mjs';
import {PROD_REF, psql, SET_CHUAN} from '../test-env/lib.mjs';
import {sqlVanTay} from '../test-env/van-tay.mjs';

// Only this reviewed pair may replay the DDL between its version guard and its postconditions.
const guarded = '20261227060005_giu_no_hoa_don_khi_hoan_thu_huy_phuc_hoi.sql';
const successor = '20261227060028_mo_lai_no_khi_hoan_sau_tang.sql';

export function withoutLeadingGuard(source) {
  // Keep the comments, all DDL and $sau$ byte for byte. No other $truoc$ is allowed.
  const first = /^((?:[ \t]*(?:--[^\r\n]*)?\r?\n)*[ \t]*)DO \$truoc\$[\s\S]*?END \$truoc\$;/.exec(source);
  assert.ok(first && source.split('$truoc$').length === 3,'Expected exactly one leading DO $truoc$ block');
  return first[1]+source.slice(first[0].length);
}

async function replayDebtPair(migrations,test,run,read) {
  const pins = JSON.parse(read('supabase/migration-policy.json','utf8')).idempotencyExceptions.filter(pin=>pin.file===guarded);
  const [entry] = pins;
  assert.ok(pins.length===1 && entry.supersededBy?.file===successor,'Missing or ambiguous 060005/060028 pin');
  const order = [...migrations.keys()];
  assert.ok(order.indexOf(successor)>order.indexOf(guarded),'060028 must follow 060005 in the candidate');

  const original = migrations.get(guarded);
  const digest = bam(original.source);
  assert.equal(digest,entry.sha256,'Refusing to probe 060005 with a different sha256');
  const replay = withoutLeadingGuard(original.source);
  // Ask psql for the full stderr (the throwing wrapper truncates it), but still stop on the first error.
  // Exit 3 is a script error with ON_ERROR_STOP. A connection or client failure is never evidence.
  const probe = '\\set VERBOSITY verbose\n\\set ON_ERROR_STOP on\n'+original.checked;
  const {status,stderr} = await run(test,probe,{dungKhiLoi:false,timeoutMs:240_000});
  const error = /^(?:psql:<stdin>:\d+: )?ERROR: +([0-9A-Z]{5}): ([^\r\n]+)(?:\r?\n(?:CONTEXT|LOCATION):[^\r\n]*)*\r?\n?$/.exec(stderr);
  assert.ok(status===0 || (status===3 && error),'Unexpected psql result probing 060005 on TEST');
  const result = danhGiaMienTruPinned({
    entry,file:guarded,digest,queryOk:status===0,actualProjectRef:PROD_REF,
    failureText:error ? JSON.stringify({code:error[1],message:error[2]}) : '',
    // Check the successor bytes actually included in the transaction, and both production receipts.
    root:'.',read:(path,encoding)=>path.replaceAll('\\','/')==='supabase/migrations/'+successor
      ? migrations.get(successor).source : read(path,encoding),
  });
  assert.ok(result.ok,result.vi);
  original.checked = buildTransaction(replay,{rollback:true});
}

// A forward migration that still changes the catalog is absent (or out of date) on TEST.
// Compare inside one rolled-back transaction while the caller holds the shared TEST lease.
export async function verifyCandidateSchema({plan,git,test}) {
  const production = git('rev-parse','--verify','refs/remotes/origin/production^{commit}');
  const base = git('merge-base',production,plan.snapshot.head);
  assert.match(base,/^[0-9a-f]{40}$/);
  const changes = git('diff','--name-status','--no-renames',base,plan.snapshot.head,'--','supabase/migrations');
  if (!changes) return;
  const query = await buildCandidateSchemaQuery(changes,{test});
  psql(test,query,{timeoutMs:240_000});
}

export async function buildCandidateSchemaQuery(changes,{test,run=psql,read=readFileSync}={}) {
  const catalog = sqlVanTay();
  const fingerprint = "SELECT md5(string_agg(k||':'||v,E'\\n' ORDER BY k,v)) AS digest FROM ("+catalog+") catalog";
  const migrations = new Map();
  for (const line of changes.split(/\r?\n/)) {
    const [status,file] = line.split('\t');
    assert.ok(status === 'A' && /^supabase\/migrations\/[0-9]{14}_[a-zA-Z0-9_]+\.sql$/.test(file),'Only additive forward migration files can attest a candidate');
    const name = file.slice('supabase/migrations/'.length);
    assert.ok(!migrations.has(name),'Duplicate candidate migration');
    const source = read(file,'utf8');
    assert.ok(!/^\s*\\/m.test(source),'psql meta-command in candidate migration');
    // The reviewed migration runner validates SQL-level transaction boundaries before composing the dry run.
    const checked = buildTransaction(source,{rollback:true});
    migrations.set(name,{source,checked});
  }
  if (migrations.has(guarded)) await replayDebtPair(migrations,test,run,read);
  const body = Array.from(migrations.values(),({checked})=>checked.slice('BEGIN;'.length,-'ROLLBACK;'.length));
  const before = SET_CHUAN+'\nCREATE TEMP TABLE browser_schema_before AS '+fingerprint+';\nSET LOCAL search_path=public,extensions;\n';
  const compare = '\n'+SET_CHUAN+'\nDO $ci_schema$ BEGIN IF (SELECT digest FROM pg_temp.browser_schema_before) IS DISTINCT FROM ('+fingerprint+
    ") THEN RAISE EXCEPTION 'TEST schema differs from the candidate migrations; stage the reviewed files on TEST before rerunning'; END IF; END $ci_schema$;";
  return buildTransaction(before+body.join('\n')+compare,{rollback:true});
}
