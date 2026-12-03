#!/usr/bin/env node
// Run the affected browser specs on an attested local build connected to Supabase TEST.
// The same fixture runner owns setup, browser execution, lease release and cleanup as in CI.
// npm run with-cred -- node scripts/e2e-fleet-bien-nhan.mjs [--base origin/production]
// --plan lists the suites without credentials. --spec adds a spec, --only runs just the named specs.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { khopGlob } from './check-risk-classifier.mjs';
import { isDeferredTest } from './lib/deferred-modules.mjs';
import { planFromGit } from './lib/gate-plan.mjs';
import { LOCAL_E2E_SUITES, LOCAL_E2E_EVIDENCE_DIR, TEST_SUPABASE_REF, VOUCHER_JWT_CASES, createLocalE2eReceipt,
  classifyTarget, gitFleetResolver, summarizePlaywrightReport, validateLocalE2eReceipt } from './lib/gate-e2e-local-evidence.mjs';
import { resolveRunAgent, worktreeDirt } from './lib/e2e-fleet-runner.mjs';
import { chromeBuildEnv } from './test-env/chrome.mjs';
import { credential } from './test-env/lib.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8', stdio: ['ignore','pipe','pipe']});
const dirty = () => worktreeDirt(git);
const meter = '.e2e-fleet/specs/meter-capture-live.spec.ts';

function args(argv) {
  const result = { base: 'origin/production', specs: [], plan: false, only: false };
  for (let i=0; i<argv.length; i++) {
    if (argv[i] === '--plan') result.plan = true;
    else if (argv[i] === '--only') result.only = true;
    else if (argv[i] === '--base') result.base = argv[++i];
    else if (argv[i] === '--spec') result.specs.push(String(argv[++i] ?? '').replaceAll('\\','/'));
    else throw new Error('Tham số không hiểu: '+argv[i]);
  }
  assert.ok(result.base && (!result.only || result.specs.length), '--only cần --spec, --base cần ref');
  return result;
}

function selections(plan, opts) {
  const matrix = JSON.parse(git('show','HEAD:tooling/test-matrix.json')).suites;
  const groups = new Map(LOCAL_E2E_SUITES.map(id => [id,new Set()]));
  if (!opts.only) {
    for (const item of plan.suiteSelections) {
      if (groups.has(item.id)) for (const file of item.files) groups.get(item.id).add(file);
    }
  }
  for (const file of opts.specs) {
    const owner = matrix.find(s => groups.has(s.id) && s.includes.some(g=>khopGlob(file,g))
      && !(s.excludes ?? []).some(g=>khopGlob(file,g)));
    assert.ok(owner && !isDeferredTest(file), 'Spec không thuộc suite local đang hoạt động: '+file);
    git('cat-file','-e','HEAD:'+file);
    groups.get(owner.id).add(file);
  }
  const runs = [];
  for (const suite of ['voucher-detail-read-test','e2e-fleet']) {
    const files=groups.get(suite);
    if (!files) continue;
    const ordinary = [...files].filter(f=>f!==meter).sort();
    if (ordinary.length) runs.push({suite,files:ordinary});
  }
  // Meter needs Docker, scoped AI credentials and its own lease. Record verified ordinary specs separately.
  if (groups.get('e2e-fleet')?.has(meter)) runs.push({suite:'e2e-fleet',files:[meter]});
  return runs;
}

function testProcessEnv(cred, head) {
  // with-cred may also supply production credentials. Pass only OS settings, the public TEST build and TEST fixture keys.
  const env = { ...chromeBuildEnv(cred,head), TEST_ENV_ONLY:'1', TEST_SUPABASE_REF:cred.testRef,
    TEST_SUPABASE_POOLER_HOST:cred.testPoolerHost, TEST_SUPABASE_DB_PASSWORD:cred.testDbPassword,
    TEST_SUPABASE_SECRET_KEY:cred.testSecretKey, TEST_SUPABASE_PUBLISHABLE_KEY:cred.testPublishableKey,
    TEST_ENV_PASSWORD_SEED:cred.passwordSeed };
  for (const key of ['PLAYWRIGHT_BROWSERS_PATH','FLEET_METER_FFMPEG','TEST_METER_CAPTURE_WORKER_TOKEN',
    'TEST_METER_CAPTURE_AI_KEY','TEST_METER_CAPTURE_AI_BASE_URL','TEST_METER_CAPTURE_AI_MODEL']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function outsideRepo(path) {
  const from = relative(realpathSync(root), realpathSync(path));
  return isAbsolute(from) || from === '..' || from.startsWith('..\\') || from.startsWith('../');
}

export function officialResult(directory, run, head) {
  const summary = JSON.parse(readFileSync(join(directory,run.suite+'-finished.json'),'utf8'));
  assert.equal(summary.suite,run.suite);
  assert.equal(summary.testedSha,head);
  assert.equal(summary.targetSupabaseRef,TEST_SUPABASE_REF);
  const target = classifyTarget(summary.targetOrigin);
  assert.equal(target?.kind,'loopback');
  assert.ok(Array.isArray(summary.reports));
  const specs = [], digests = [];
  let playwright;
  if (summary.jwtFailed > 0) {
    assert.equal(run.suite,'voucher-detail-read-test');
    assert.equal(summary.reports.length,0,'Browser should not run after failed JWT cases');
    assert.ok(Number.isInteger(summary.jwtFailed) && Number.isInteger(summary.jwtCases) && summary.jwtCases >= 0);
    assert.equal(summary.jwtCases + summary.jwtFailed,VOUCHER_JWT_CASES);
    // The JWT prerequisite failed after cleanup. Report zero executed browser cases, never a fabricated failure.
    for (const file of run.files) specs.push({file,tests:0,passed:0,failed:0,skipped:0,flaky:0});
    playwright=JSON.parse(readFileSync(join(root,'node_modules','@playwright','test','package.json'),'utf8')).version;
  } else assert.ok(summary.reports.length,'Missing terminal Playwright reports');
  for (const name of summary.reports) {
    assert.match(name,/^[a-f0-9-]{36}\.json$/);
    const bytes = readFileSync(join(directory,name));
    const report = JSON.parse(bytes);
    assert.ok(report.config?.version && !(report.errors ?? []).length);
    if (playwright) assert.equal(report.config.version,playwright);
    playwright = report.config.version;
    specs.push(...summarizePlaywrightReport(report));
    digests.push({file:name,sha256:createHash('sha256').update(bytes).digest('hex')});
  }
  assert.deepEqual(specs.map(s=>s.file).sort(), [...run.files].sort());
  if (run.suite === 'voucher-detail-read-test') {
    if (!summary.jwtFailed) assert.equal(summary.jwtCases,VOUCHER_JWT_CASES);
    const name = 'voucher-jwt.md';
    digests.push({file:name,sha256:createHash('sha256').update(readFileSync(join(directory,name))).digest('hex')});
  } else assert.equal(summary.jwtCases,0);
  const manifest = JSON.stringify(digests,null,2)+'\n';
  writeFileSync(join(directory,'report-digests.json'),manifest,{flag:'wx'});
  return { target, targetSupabaseRef:summary.targetSupabaseRef, targetBuildSha:summary.testedSha,
    jwtCases:summary.jwtCases, specs, reportSha256:createHash('sha256').update(manifest).digest('hex'),
    runner:{node:process.version,playwright} };
}

function main() {
  const opts=args(process.argv.slice(2));
  const head=git('rev-parse','HEAD').trim(), base=git('rev-parse','--verify',opts.base+'^{commit}').trim();
  const plan=planFromGit({root,mode:'commit',base,head,environment:'local',localEvidence:false});
  const runs=selections(plan,opts);
  if (opts.plan) { console.log(JSON.stringify({head,base,suites:runs},null,2)); return 0; }
  if (!runs.length) { console.log('Dải nguồn này không có suite trình duyệt cần chạy.'); return 0; }
  assert.deepEqual(dirty(),[],'Checkout toàn bộ repo phải sạch trước khi kiểm.');
  if (process.env.EXPECTED_SOURCE_SHA) assert.equal(process.env.EXPECTED_SOURCE_SHA,head);
  const cred=credential();
  assert.equal(cred.testRef,TEST_SUPABASE_REF);
  const env=testProcessEnv(cred,head);
  const agent=resolveRunAgent();
  assert.ok(agent,'FLEET_AGENT không hợp lệ');
  const gitUser=git('config','user.name').trim();
  const { fleetTreeOf,resolveCommit }=gitFleetResolver(git,head);
  const fleetTree=fleetTreeOf(head);
  const reportRoot=resolve(process.env.FLEET_REPORT_DIR || join(homedir(),'ihomecrm-backups','e2e-fleet-reports'));
  mkdirSync(reportRoot,{recursive:true});
  assert.ok(outsideRepo(reportRoot),'FLEET_REPORT_DIR phải nằm ngoài repo.');
  const buildRoot=mkdtempSync(join(tmpdir(),'ihome-local-browser-build-'));
  const receipts=[];
  let code=0;
  try {
    for (const run of runs) {
      assert.deepEqual(dirty(),[]);
      assert.equal(git('rev-parse','HEAD').trim(),head);
      const runId=randomUUID(), directory=join(reportRoot,runId);
      mkdirSync(directory);
      writeFileSync(join(directory,'plan.json'),JSON.stringify({...plan,suiteSelections:[{id:run.suite,files:run.files}]}),{flag:'wx'});
      const startedAt=new Date().toISOString();
      console.log(`Chạy ${run.suite} (${run.files.length} spec), SHA ${head.slice(0,12)}.`);
      const child=spawnSync(process.execPath,['scripts/ci-live-browser.mjs','--suite',run.suite,...run.files],{cwd:root,
        env:{...env,IHOME_LOCAL_BROWSER_RUN_DIR:directory,IHOME_LOCAL_BROWSER_BUILD_DIR:buildRoot},stdio:'inherit',windowsHide:true});
      const completedAt=new Date().toISOString();
      assert.equal(git('rev-parse','HEAD').trim(),head);
      assert.deepEqual(dirty(),[],'Checkout đổi trong khi chạy.');
      if (![0,1].includes(child.status) || !existsSync(join(directory,run.suite+'-finished.json'))) {
        console.error(`Suite ${run.suite} chưa có kết quả đầy đủ sau cleanup. Bằng chứng local: ${directory}`);
        code=3;
        break;
      }
      const result=officialResult(directory,run,head);
      const receipt=createLocalE2eReceipt({...result,suiteId:run.suite,fleetTree,commit:head,actor:{gitUser,agent},
        runId,startedAt,completedAt,runOk:child.status===0});
      const checked=validateLocalE2eReceipt(receipt,{planFleetTree:fleetTree,resolveCommit});
      if (receipt.status==='passed') assert.ok(checked.valid,checked.problems.join('; '));
      else code=1;
      receipts.push(receipt);
      console.log(`${run.suite}: ${receipt.status}, report riêng ${directory}.`);
    }
  } catch (error) {
    // Preserve completed groups only if the final checkout verification below still succeeds.
    console.error(error.message);
    code=3;
  } finally {
    rmSync(buildRoot,{recursive:true,force:true});
  }
  assert.equal(git('rev-parse','HEAD').trim(),head);
  assert.deepEqual(dirty(),[]);
  const out=join(root,LOCAL_E2E_EVIDENCE_DIR);
  mkdirSync(out,{recursive:true});
  for (const receipt of receipts) {
    const name=receipt.completedAt.slice(0,10)+'-'+head.slice(0,12)+'-'+receipt.runId.slice(0,8)+'.json';
    writeFileSync(join(out,name),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
    console.log('Biên nhận: '+LOCAL_E2E_EVIDENCE_DIR+'/'+name);
  }
  return code;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.exitCode=main(); } catch(error) { console.error(error.message); process.exitCode=3; }
}
