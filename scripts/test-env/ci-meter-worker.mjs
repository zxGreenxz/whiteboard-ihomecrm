import assert from 'node:assert/strict';
import {execFile,execFileSync,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {credential,ketNoi,lit,psql,psqlJson} from './lib.mjs';
import {METER_TEST_REF,METER_TEST_ORG} from './meter-capture-fixture.mjs';

const exec = promisify(execFile);
const origin = 'https://'+METER_TEST_REF+'.supabase.co';
const gateway = origin+'/functions/v1/meter-capture-worker';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const self = fileURLToPath(import.meta.url);

export function safeMeterAiDiagnostic(line) {
  const match = /^METER_CI_AI=(HTTP_[3-5]\d\d|TIMEOUT|NETWORK|INVALID_JSON|CONFIG|SUBSCRIPTION|REDIRECT|SIZE|MODEL_MISMATCH|INCOMPLETE|INVALID_SCHEMA|INVALID_FRAME|INVALID_VALUE|WRONG_REGISTER|AMBIGUOUS|OTHER)$/.exec(line);
  return match && match[0] === line ? match[1] : null;
}

function imageTag(sha) {
  assert.match(sha,/^[0-9a-f]{40}$/);
  assert.equal(sha,execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim());
  return 'ihomecrm-meter-ci:'+sha;
}

export async function prepareMeterWorker(sha,env) {
  assert.equal(env.TEST_ENV_ONLY,'1');
  assert.equal(env.TEST_SUPABASE_REF,METER_TEST_REF);
  assert.ok(env.TEST_METER_CAPTURE_WORKER_TOKEN?.length>=32,'The scoped TEST meter worker token is required for meter-capture-live');
  assert.ok(env.TEST_METER_CAPTURE_AI_KEY&&env.TEST_METER_CAPTURE_AI_BASE_URL,'Configure the TEST meter vision endpoint and key for the live reader');
  const ai = new URL(env.TEST_METER_CAPTURE_AI_BASE_URL);
  assert.ok(ai.protocol==='https:'&&!ai.username&&!ai.password&&!ai.search&&!ai.hash,'Invalid TEST vision endpoint');
  // Validate the worker bearer through a read of a nonexistent lease. This cannot claim from the queue.
  const probe = await fetch(gateway+'/worker/media',{method:'POST',redirect:'error',signal:AbortSignal.timeout(45_000),
    headers:{authorization:'Bearer '+env.TEST_METER_CAPTURE_WORKER_TOKEN,'content-type':'application/json'},
    body:JSON.stringify({jobId:randomUUID(),leaseToken:randomUUID(),mediaId:randomUUID()})});
  assert.equal(probe.status,409,'TEST meter bearer and gateway must return the missing-lease response');
  assert.equal((await probe.json()).error,'PT409');
  const tag = imageTag(sha);
  await exec('docker',['build','--platform','linux/amd64','--label','org.opencontainers.image.revision='+sha,'--tag',tag,'infra/meter-capture-worker'],
    {timeout:20*60_000,maxBuffer:16*1024*1024});
  return self;
}

function assertImage(sha) {
  const tag = imageTag(sha);
  const label = execFileSync('docker',['image','inspect','--format','{{index .Config.Labels "org.opencontainers.image.revision"}}',tag],{encoding:'utf8'}).trim();
  assert.equal(label,sha,'Meter image does not match the tested commit');
  return tag;
}

export function claimFixtureSql(sha,actor,id,leaseToken) {
  assert.match(sha,/^[0-9a-f]{40}$/);
  assert.match(id,uuid);
  assert.match(actor,uuid);
  assert.match(leaseToken,uuid);
  // The public writer also retires exhausted leases. Reject all live foreign jobs before invoking it.
  // The table locks exclude concurrent insertion/claim between this check and the verified commit.
  return `BEGIN;
    SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
    LOCK TABLE app_private.meter_capture_jobs,app_private.meter_captures IN SHARE ROW EXCLUSIVE MODE;
    CREATE TEMP TABLE ci_meter_claim(receipt jsonb) ON COMMIT DROP;
    DO $guard$ DECLARE job jsonb; BEGIN
      IF NOT EXISTS(SELECT FROM test_env.active_run WHERE singleton AND token=${lit(leaseToken)})
        OR NOT EXISTS(SELECT FROM test_env.danh_dau WHERE ref=${lit(METER_TEST_REF)})
        OR NOT EXISTS(SELECT 1 FROM app_private.meter_captures c JOIN test_env.meter_capture_fixtures f
          ON f.manifest->>'meterId'=c.meter_id::text AND f.manifest->>'actorId'=c.actor_id::text
          AND f.manifest->>'contractId'=c.contract_id::text AND f.manifest->>'organizationId'=c.organization_id::text
          WHERE c.id=${lit(id)} AND c.actor_id=${lit(actor)} AND c.organization_id=${lit(METER_TEST_ORG)} AND c.status='QUEUED' AND c.media_received
            AND f.state='ACTIVE' AND f.manifest->>'projectRef'=${lit(METER_TEST_REF)} AND f.manifest->>'expectedBuildSha'=${lit(sha)})
        OR EXISTS(SELECT FROM app_private.meter_capture_jobs WHERE capture_id<>${lit(id)} AND state IN ('QUEUED','RUNNING'))
      THEN RAISE EXCEPTION 'An exclusive, owned TEST meter job is required'; END IF;
      job:=public.meter_capture_claim_v1('ci-meter-'||${lit(id)});
      IF job->>'captureId' IS DISTINCT FROM ${lit(id)} OR job->>'organizationId' IS DISTINCT FROM ${lit(METER_TEST_ORG)}
        OR job->>'leaseToken' IS NULL THEN RAISE EXCEPTION 'Meter claim does not match the fixture'; END IF;
      INSERT INTO ci_meter_claim VALUES(job);
    END $guard$;
    \\pset tuples_only on
    \\pset format unaligned
    SELECT receipt FROM ci_meter_claim;
    COMMIT;`;
}

async function runOwnedJob(id) {
  const env = process.env;
  assert.equal(env.TEST_ENV_ONLY,'1');
  assert.equal(env.TEST_SUPABASE_REF,METER_TEST_REF);
  const sha=env.EXPECTED_SOURCE_SHA, actor=env.CI_METER_FIXTURE_ACTOR;
  const tag=assertImage(sha);
  const {test}=await ketNoi(credential());
  const job=JSON.parse(psql(test,claimFixtureSql(sha,actor,id,env.CI_METER_TEST_LEASE)).stdout.trim());
  const workerEnv={...env,METER_CAPTURE_API_BASE_URL:gateway,METER_CAPTURE_WORKER_TOKEN:env.TEST_METER_CAPTURE_WORKER_TOKEN,
    METER_CAPTURE_AI_BASE_URL:env.TEST_METER_CAPTURE_AI_BASE_URL,METER_CAPTURE_AI_KEY:env.TEST_METER_CAPTURE_AI_KEY,
    METER_CAPTURE_AI_MODEL:env.TEST_METER_CAPTURE_AI_MODEL||'cx/gpt-6.1-sol'};
  const python='import json,sys; from worker import Gateway,process; from domain import validate_job; process(Gateway(), validate_job(json.load(sys.stdin)))';
  await new Promise((resolve,reject)=>{
    const container=spawn('docker',['run','--rm','-i','--init','--platform','linux/amd64','--read-only','--user','10001:10001',
      '--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','96','--memory','4g','--cpus','2',
      '--tmpfs','/tmp:size=1073741824,mode=1777,noexec,nosuid',
      '-e','METER_CAPTURE_CI_DIAGNOSTICS=1',
      ...['METER_CAPTURE_API_BASE_URL','METER_CAPTURE_WORKER_TOKEN','METER_CAPTURE_AI_BASE_URL','METER_CAPTURE_AI_KEY','METER_CAPTURE_AI_MODEL'].flatMap(key=>['-e',key]),
      tag,'python','-c',python],{env:workerEnv,stdio:['pipe','pipe','ignore'],windowsHide:true});
    const output = createInterface({input:container.stdout,crlfDelay:Infinity});
    output.on('line',line=>{
      const code = safeMeterAiDiagnostic(line);
      if (code) console.log('TEST meter AI diagnostic ' + code);
    });
    container.once('error',reject);
    container.once('close',code=>code===0?resolve():reject(new Error('The TEST meter worker failed to complete its job')));
    container.stdin.on('error',reject);
    container.stdin.end(JSON.stringify(job));
  });
  const rows=psqlJson(test,'SELECT state FROM app_private.meter_capture_jobs WHERE id='+lit(job.jobId)+' AND capture_id='+lit(id));
  assert.deepEqual(rows,[{state:'DONE'}]);
}

if (process.argv[1]===self) {
  assert.equal(process.argv[2],'--capture');
  await runOwnedJob(process.argv[3]);
}
