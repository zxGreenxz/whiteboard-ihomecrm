import { beforeAll, test, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { claimFixtureSql, safeMeterAiDiagnostic } from '../test-env/ci-meter-worker.mjs';
import { METER_DEMO_ORG, METER_TEST_REF } from '../test-env/meter-capture-fixture.mjs';
import { BrowserCaseFailure, recordBrowserReport, runFleetBrowserGroups } from '../ci-live-browser-fixtures.mjs';

const meter = '.e2e-fleet/specs/meter-capture-live.spec.ts';
const contract = '.e2e-fleet/specs/contract-return-note.spec.ts';
const recovery = '.e2e-fleet/specs/reservation-contract-recovery.spec.ts';
const deposit = '.e2e-fleet/specs/reservation-deposit-settlement.spec.ts';
const create = '.e2e-fleet/specs/ie-create.spec.ts';
const supplements = '.e2e-fleet/specs/income-expense-supplements.spec.ts';
const evidence = '.e2e-fleet/specs/reservation-settlement-evidence.spec.ts';

test('only complete allowlisted AI error categories may leave the TEST worker',()=>{
  expect(safeMeterAiDiagnostic('METER_CI_AI=HTTP_429')).toBe('HTTP_429');
  expect(safeMeterAiDiagnostic('METER_CI_AI=INVALID_SCHEMA')).toBe('INVALID_SCHEMA');
  for (const line of ['METER_CI_AI=HTTP_200','METER_CI_AI=HTTP_403 https://invalid.example',
    'METER_CI_AI=PRIVATE','METER_CI_AI=TIMEOUT\nextra','INFO METER_CI_AI=NETWORK','METER_CI_AI=OTHER\n']) {
    expect(safeMeterAiDiagnostic(line)).toBeNull();
  }
});

test.each([
  {name:'one independent spec',files:[contract],expected:[{files:[contract]}]},
  {name:'mixed plan',files:[deposit,meter,contract],expected:[
    {files:[deposit]},{files:[contract]},'prepare meter',{files:[meter],launcher:'worker'},
  ]},
  {name:'one lease per voucher spec before ordinary files and meter',
    files:[contract,create,meter,supplements,recovery,deposit,evidence],expected:[
      {files:[create]},{files:[supplements]},{files:[deposit]},{files:[evidence]},
      {files:[contract,recovery]},'prepare meter',{files:[meter],launcher:'worker'},
  ]},
  {name:'only the meter spec',files:[meter],expected:['prepare meter',{files:[meter],launcher:'worker'}]},
])('executes the exact browser selection for $name',async ({files,expected})=>{
  const events=[];
  await runFleetBrowserGroups(Object.freeze(files),
    async (selected,launcher)=>{
      await Promise.resolve();
      events.push(launcher ? {files:selected,launcher} : {files:selected});
    },
    async ()=>{ events.push('prepare meter'); return 'worker'; });
  expect(events).toEqual(expected);
});

test('a missing meter credential fails after independent specs finish',async ()=>{
  const events=[];
  const missingCredential=new Error('Missing TEST meter credential');
  await expect(runFleetBrowserGroups([meter,contract],
    async files=>{ events.push(files); },
    async ()=>{ events.push('prepare meter'); throw missingCredential; })).rejects.toBe(missingCredential);
  expect(events).toEqual([[contract],'prepare meter']);
});

test('a failed independent fixture or cleanup stops before meter preparation',async ()=>{
  const events=[];
  const cleanupFailure=new Error('Incomplete TEST cleanup', { cause: new BrowserCaseFailure([contract]) });
  await expect(runFleetBrowserGroups([contract,meter],
    async files=>{ events.push(files); throw cleanupFailure; },
    async ()=>{ events.push('prepare meter'); return 'worker'; })).rejects.toBe(cleanupFailure);
  expect(events).toEqual([[contract]]);
});

test('a reported case failure still fails the gate after the independent meter test', async () => {
  const groups = [];
  const failure = new BrowserCaseFailure([contract]);
  await expect(runFleetBrowserGroups([contract, meter], async files => {
    groups.push(files);
    if (files.includes(contract)) return failure;
  }, async () => 'worker')).rejects.toBe(failure);
  expect(groups).toEqual([[contract], [meter]]);
});

test('retains the case failure when meter preparation also fails', async () => {
  const failure = new BrowserCaseFailure([deposit]);
  const meterFailure = new Error('Missing TEST meter credential');
  await expect(runFleetBrowserGroups([deposit, meter], async () => failure,
    async () => { throw meterFailure; })).rejects.toMatchObject({errors: [failure, meterFailure]});
});

test.each([false, true])('resumes only unreported files on new leases (meter selected: %s)', async includeMeter => {
  const files = ['previous', 'passing sibling', 'failed fixture', 'next failed fixture', 'last file'];
  const plan = includeMeter ? [...files, meter] : files;
  const passed = new Set();
  const calls = [];
  const events = [];
  const row = (file, count) => ({file, tests: 1, passed: count, skipped: 0, flaky: 0});
  let failure;
  try {
    await runFleetBrowserGroups(plan, async group => {
      calls.push([...group]);
      const lease = calls.length;
      try {
        if (group.includes('previous')) {
          recordBrowserReport(group, ['previous'], [row('previous', 1)], 0, passed);
          recordBrowserReport(group, ['failed fixture', 'passing sibling'], [
            row('passing sibling', 1), row('failed fixture', 0),
          ], 1, passed);
        } else if (group.includes('next failed fixture')) {
          recordBrowserReport(group, ['next failed fixture'], [row('next failed fixture', 0)], 0, passed);
        } else {
          recordBrowserReport(group, group, group.map(file => row(file, 1)), 0, passed);
        }
      } catch (error) {
        if (error instanceof BrowserCaseFailure) return error;
        throw error;
      } finally {
        events.push('released '+lease);
      }
    }, async () => { events.push('prepare meter'); return 'worker'; });
  } catch (error) { failure = error; }
  expect(failure).toBeInstanceOf(AggregateError);
  expect(failure.errors.map(error => error.failedFiles)).toEqual([['failed fixture'], ['next failed fixture']]);
  expect(calls).toEqual([files, ['next failed fixture', 'last file'], ['last file'], ...(includeMeter ? [[meter]] : [])]);
  expect(events).toEqual(['released 1', 'released 2', 'released 3', ...(includeMeter ? ['prepare meter', 'released 4'] : [])]);
  expect([...passed]).toEqual(['previous', 'passing sibling', 'last file', ...(includeMeter ? [meter] : [])]);
});

test.each([
  {failed: [contract], reported: []},
  {failed: [], reported: [contract]},
  {failed: [contract], reported: [contract, contract]},
  {failed: [contract, contract], reported: [contract]},
  {failed: [contract], reported: [recovery]},
  {failed: [contract], reported: [contract, meter]},
])('invalid report coverage stops before acquiring another lease: %o', async ({failed, reported}) => {
  const failure = new BrowserCaseFailure(failed, reported);
  const events = [];
  await expect(runFleetBrowserGroups([contract, recovery, meter],
    async group => { events.push(group); return failure; },
    async () => { events.push('prepare meter'); return 'worker'; })).rejects.toThrow(/coverage/i);
  expect(events).toEqual([[contract, recovery]]);
});

test('an isolated voucher cannot report another lease as covered', async () => {
  const events = [];
  const failure = new BrowserCaseFailure([deposit], [deposit, contract]);
  await expect(runFleetBrowserGroups([contract, deposit, meter],
    async group => { events.push(group); return failure; },
    async () => { events.push('prepare meter'); return 'worker'; })).rejects.toThrow(/coverage/i);
  expect(events).toEqual([[deposit]]);
});

test('preserves earlier case failures and stops on infrastructure failure in a later lease', async () => {
  const first = new BrowserCaseFailure([contract]);
  const infrastructure = new Error('TEST lease or cleanup failed');
  const events = [];
  await expect(runFleetBrowserGroups([contract, recovery, meter], async group => {
    events.push(group);
    if (events.length === 1) return first;
    throw infrastructure;
  }, async () => { events.push('prepare meter'); return 'worker'; })).rejects.toMatchObject({errors: [first, infrastructure]});
  expect(events).toEqual([[contract, recovery], [recovery]]);
});

test('a case error thrown before verified lease release cannot authorize another group', async () => {
  const failure = new BrowserCaseFailure([contract]);
  const events = [];
  await expect(runFleetBrowserGroups([contract, recovery, meter],
    async group => { events.push(group); throw failure; },
    async () => { events.push('prepare meter'); return 'worker'; })).rejects.toBe(failure);
  expect(events).toEqual([[contract, recovery]]);
});

test('does not record a partial, repeated or abnormal process report', () => {
  const row = {file: contract, tests: 2, passed: 1, skipped: 0, flaky: 0};
  const passed = new Set();
  for (const [selection, result, exit] of [
    [[contract, deposit], [row], 1], [[contract], [{...row, tests: 0}], 1],
    [[contract], [row], 2], [[contract], [{...row, passed: 2}], 1],
    [[contract, contract], [row, row], 1], [[deposit], [{...row, file: deposit}], 1],
  ]) {
    let error;
    try { recordBrowserReport([contract], selection, result, exit, passed); }
    catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(BrowserCaseFailure);
    expect(passed.size).toBe(0);
  }
});

// Starting the PostgreSQL WASM runtime can exceed a test timeout on a shared runner.
let db;
beforeAll(async () => {
  db = await PGlite.create();
  return () => db.close();
}, 30_000);

test('TEST worker claims only the owned capture under the current lease, including when the public writer retires other expired jobs', async () => {
  const sha = '3'.repeat(40);
  const [actor,lease,captureId,other,meterId,contractId]=Array.from({length:6},()=>randomUUID());
  const migration=await readFile(new URL('../../supabase/migrations/20261022144130_meter_capture_evidence_v1.sql',import.meta.url),'utf8');
  const start=migration.indexOf('CREATE OR REPLACE FUNCTION public.meter_capture_claim_v1(');
  const end=migration.indexOf('CREATE OR REPLACE FUNCTION public.meter_capture_worker_context_v1',start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const claim=(expectedActor=actor,commit=sha,token=lease)=>db.exec(
    claimFixtureSql(commit,expectedActor,captureId,token).replace(/^\s*\\pset[^\n]*/gm,''));
  await db.exec(`CREATE SCHEMA test_env; CREATE SCHEMA app_private;
    CREATE TABLE test_env.danh_dau(ref text);
    CREATE TABLE test_env.active_run(singleton boolean,token uuid);
    CREATE TABLE test_env.meter_capture_fixtures(manifest jsonb,state text);
    CREATE TABLE app_private.meter_captures(id uuid,actor_id uuid,organization_id uuid,meter_id uuid,contract_id uuid,status text,media_received boolean,issues jsonb DEFAULT '[]',version integer DEFAULT 1);
    CREATE TABLE app_private.meter_capture_jobs(id uuid DEFAULT gen_random_uuid(),capture_id uuid,state text,created_at timestamptz DEFAULT clock_timestamp(),lease_token uuid,lease_until timestamptz,attempts integer DEFAULT 0,worker_id text);
    CREATE FUNCTION app_private.meter_capture_job_json_v1(uuid) RETURNS jsonb LANGUAGE sql AS $func$
      SELECT jsonb_build_object('jobId',j.id,'captureId',c.id,'organizationId',c.organization_id,'leaseToken',j.lease_token)
      FROM app_private.meter_capture_jobs j JOIN app_private.meter_captures c ON j.capture_id=c.id WHERE j.id=$1 $func$;
    `+migration.slice(start,end));
  await db.query('INSERT INTO test_env.danh_dau VALUES($1)',[METER_TEST_REF]);
  await db.query('INSERT INTO test_env.active_run VALUES(true,$1)',[lease]);
  await db.query("INSERT INTO test_env.meter_capture_fixtures VALUES($1,'ACTIVE')",[
    JSON.stringify({actorId:actor,organizationId:METER_DEMO_ORG,meterId,contractId,expectedBuildSha:sha,projectRef:METER_TEST_REF})]);
  await db.query("INSERT INTO app_private.meter_captures(id,actor_id,organization_id,meter_id,contract_id,status,media_received) VALUES($1,$2,$3,$4,$5,'QUEUED',true)",[captureId,actor,METER_DEMO_ORG,meterId,contractId]);
  await db.query("INSERT INTO app_private.meter_capture_jobs(capture_id,state) VALUES($1,'QUEUED')",[captureId]);
  const state=async id=>(await db.query('SELECT state FROM app_private.meter_capture_jobs WHERE capture_id=$1',[id])).rows[0]?.state;
  async function rejectsWithoutClaim(actorId,revision,token) {
    await expect(claim(actorId,revision,token)).rejects.toThrow('exclusive, owned TEST meter job');
    await db.exec('ROLLBACK');
    expect(await state(captureId)).toBe('QUEUED');
  }
  await rejectsWithoutClaim(randomUUID(),sha,lease);
  await rejectsWithoutClaim(actor,'4'.repeat(40),lease);
  await rejectsWithoutClaim(actor,sha,randomUUID());
  await db.query("INSERT INTO app_private.meter_capture_jobs(capture_id,state,attempts,lease_until) VALUES($1,'RUNNING',3,now()-interval '1 hour')",[other]);
  await rejectsWithoutClaim(actor,sha,lease);
  expect(await state(other)).toBe('RUNNING');
  await db.query("UPDATE app_private.meter_capture_jobs SET state='DONE' WHERE capture_id=$1",[other]);
  await claim();
  expect(await state(captureId)).toBe('RUNNING');
  expect(await state(other)).toBe('DONE');
  const receipt=await db.query('SELECT worker_id,attempts FROM app_private.meter_capture_jobs WHERE capture_id=$1',[captureId]);
  expect(receipt.rows).toEqual([{worker_id:'ci-meter-'+captureId,attempts:1}]);
});
