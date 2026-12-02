import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {buildTransaction} from '../apply-reviewed-migration.mjs';
import {psql, SET_CHUAN} from '../test-env/lib.mjs';
import {sqlVanTay} from '../test-env/van-tay.mjs';

// A forward migration that still changes the catalog is absent (or out of date) on TEST.
// Compare inside one rolled-back transaction while the caller holds the shared TEST lease.
export async function verifyCandidateSchema({plan,git,test}) {
  const production = git('rev-parse','--verify','refs/remotes/origin/production^{commit}');
  const base = git('merge-base',production,plan.snapshot.head);
  assert.match(base,/^[0-9a-f]{40}$/);
  const changes = git('diff','--name-status','--no-renames',base,plan.snapshot.head,'--','supabase/migrations');
  if (!changes) return;
  const catalog = sqlVanTay();
  const fingerprint = "SELECT md5(string_agg(k||':'||v,E'\\n' ORDER BY k,v)) AS digest FROM ("+catalog+") catalog";
  const body = [];
  for (const line of changes.split(/\r?\n/)) {
    const [status,file] = line.split('\t');
    assert.ok(status === 'A' && /^supabase\/migrations\/[0-9]{14}_[a-zA-Z0-9_]+\.sql$/.test(file),'Only additive forward migration files can attest a candidate');
    const source = await readFile(file,'utf8');
    assert.ok(!/^\s*\\/m.test(source),'psql meta-command in candidate migration');
    // The reviewed migration runner validates SQL-level transaction boundaries before composing the dry run.
    const checked = buildTransaction(source,{rollback:true});
    body.push(checked.slice('BEGIN;'.length,-'ROLLBACK;'.length));
  }
  const before = SET_CHUAN+'\nCREATE TEMP TABLE browser_schema_before AS '+fingerprint+';\nSET LOCAL search_path=public,extensions;\n';
  const compare = '\n'+SET_CHUAN+'\nDO $ci_schema$ BEGIN IF (SELECT digest FROM pg_temp.browser_schema_before) IS DISTINCT FROM ('+fingerprint+
    ") THEN RAISE EXCEPTION 'TEST schema differs from the candidate migrations; stage the reviewed files on TEST before rerunning'; END IF; END $ci_schema$;";
  const query = buildTransaction(before+body.join('\n')+compare,{rollback:true});
  psql(test,query,{timeoutMs:240_000});
}
