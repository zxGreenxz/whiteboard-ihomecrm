import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { testConnection, runHarness } from './test-voucher-detail-read-authz.mjs';
import { assertSuite } from './test-env/receipt.mjs';
import { chromeBuildEnv, serveChromeBuild, validateChromeTarget } from './test-env/chrome.mjs';
import { matKhauTest } from './test-env/hau-ky.mjs';
import { prepareMeterWorker } from './test-env/ci-meter-worker.mjs';
import { networkBudgetSites, networkBudgetSpec } from './test-env/network-budget-sites.mjs';
import { withDemoBrowserActors } from './test-env/ci-browser-actors.mjs';
import { assertTestLease, withTestLock } from './test-env/lock.mjs';
import { isDeferredTest } from './lib/deferred-modules.mjs';
import { probeTarget, verifyTestTarget } from './lib/e2e-fleet-runner.mjs';
import { summarizePlaywrightReport, TEST_SUPABASE_REF } from './lib/gate-e2e-local-evidence.mjs';
import { meterSpec, BrowserCaseFailure, recordBrowserReport, runFleetBrowserGroups, withLiveBrowserFixtures } from './ci-live-browser-fixtures.mjs';
import { verifyCandidateSchema } from './lib/ci-live-browser-schema.mjs';
import { saveIncompleteBrowserFixture } from './lib/ci-live-browser-recovery.mjs';

const exec = promisify(execFile);
const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();
const [flag, suite, ...files] = process.argv.slice(2);
const voucher = '.e2e-fleet/specs/voucher-detail-read-scope.spec.ts';
assert.equal(flag, '--suite');
assert.ok(['voucher-detail-read-test','e2e-fleet'].includes(suite));
assert.ok(files.length > 0 && new Set(files).size === files.length);
assert.ok(files.every(file => /^\.e2e-fleet\/specs\/[a-zA-Z0-9/_-]+\.spec\.ts$/.test(file) && !isDeferredTest(file)));
if (suite === 'voucher-detail-read-test') assert.deepEqual(files,[voucher]);
else assert.ok(!files.includes(voucher));
assert.equal(process.env.TEST_ENV_ONLY, '1');
const plan = JSON.parse(await readFile('.gate-evidence/plan.json', 'utf8'));
const sha = git('rev-parse','HEAD');
assert.equal(plan.snapshot.head,sha);
assert.equal(plan.snapshot.tree,git('rev-parse','HEAD^{tree}'));
assert.deepEqual(files, plan.suiteSelections.find(item => item.id === suite)?.files);
const connection = await testConnection();
assert.equal(connection.cred.testRef,TEST_SUPABASE_REF);
const testOrigin = validateChromeTarget(connection.cred,sha);
const temp = await mkdtemp(join(tmpdir(),'ihome-live-browser-'));
const out = join(temp, 'dist');
const viteEnv = { ...chromeBuildEnv(connection.cred,sha), VITE_NETWORK_CENTER_MODE: 'production' };
const passed = new Set();
// Each of these fixtures creates its own users, cashbooks and organization on TEST.
const isolatedFinanceSpecs = new Set([
  '.e2e-fleet/specs/accounting-chain.spec.ts',
  '.e2e-fleet/specs/invoice-collection-v5.spec.ts',
  '.e2e-fleet/specs/payment-collection-regression.spec.ts',
  '.e2e-fleet/specs/chung-tu-la-anh-dinh-kem.spec.ts',
]);

function browserPasswords(seed) {
  const actors = {
    FLEET_PASS_SYSADMIN:'nguyentamca165@gmail.com', FLEET_PASS_TEST_CHU:'nguyentam@username.ihomecrm.local',
    FLEET_PASS_TEST_QUANLY:'joey@username.ihomecrm.local', FLEET_PASS_TEST_HETHONG:'nguyentamca165@gmail.com',
  };
  return Object.fromEntries(Object.entries(actors).map(([key,email]) => [key,matKhauTest(seed,email)]));
}

function runPlaywright(args, env, signal) {
  return new Promise((resolve,reject) => {
    signal.throwIfAborted();
    const child = spawn(process.execPath,['node_modules/@playwright/test/cli.js', ...args], {env,stdio:'ignore',windowsHide:true});
    const abort = () => child.kill('SIGTERM');
    signal.addEventListener('abort',abort,{once:true});
    child.once('error',reject);
    child.once('close',(code,term) => {
      signal.removeEventListener('abort',abort);
      if (signal.aborted) reject(signal.reason);
      else if (term) reject(new Error('Playwright stopped by '+term));
      else resolve(code);
    });
  });
}

async function buildAttestedPreview(directory,env,port) {
  await exec(process.execPath,['node_modules/vite/bin/vite.js','build','--outDir',directory],{env,timeout:360_000,maxBuffer:8*1024*1024});
  const preview = await serveChromeBuild(directory,testOrigin,port);
  try {
    const probe = await probeTarget({origin:preview.origin,fetchText:async url=>{
      const response = await fetch(url,{redirect:'error'});
      assert.equal(response.ok,true);
      return response.text();
    }});
    assert.equal(probe.buildSha,sha);
    const target = verifyTestTarget(probe);
    assert.ok(target.ok,target.problem);
    assert.equal(target.ref,TEST_SUPABASE_REF);
    return preview;
  } catch(error) {
    await preview.close();
    throw error;
  }
}

let server, networkDemo;
try {
  for (const file of ['scripts/qr/build-wechat-wasm.mjs','scripts/ocr/build-assets.mjs']) {
    await exec(process.execPath,[file],{env:viteEnv,timeout:240_000,maxBuffer:8*1024*1024});
  }
  server = await buildAttestedPreview(out,viteEnv,5197);
  if (files.includes('.e2e-fleet/specs/network-center.spec.ts')) {
    networkDemo = await buildAttestedPreview(join(temp,'network-demo'),{
      ...viteEnv, NODE_ENV:'development', VITE_NETWORK_CENTER_MODE:'demo',
    });
  }
  const base = server.origin;
  const runGroup = (groupFiles,meterWorker) => withTestLock(connection,async lease => {
    await verifyCandidateSchema({plan,git,test:connection.test});
    const browserEnv = {...process.env, ...browserPasswords(connection.cred.passwordSeed), FLEET_BASE_URL:base,
      ...(networkDemo ? {FLEET_NETWORK_DEMO_URL:networkDemo.origin} : {}),
      FLEET_TARGET_ENV:'TEST', FLEET_WORKERS:'1', EXPECTED_SOURCE_SHA:sha, FLEET_EXPECT_BUILD_SHA:sha, FLEET_EXPECT_SHA:sha,
      FLEET_ATTESTED_TEST_SHA:sha, NODE_OPTIONS:'--import='+pathToFileURL(resolve('scripts/lib/ci-live-browser-network.mjs')).href, SUPABASE_PROJECT_REF:TEST_SUPABASE_REF, SUPABASE_URL:testOrigin,
      SUPABASE_ANON_KEY:connection.cred.testPublishableKey };
    if (meterWorker) {
      browserEnv.METER_LIVE_WORKER_LAUNCHER=meterWorker;
      browserEnv.CI_METER_TEST_LEASE=await assertTestLease(lease,connection.test);
    }
    delete browserEnv.TEST_SUPABASE_SECRET_KEY;
    browserEnv.FLEET_MAIN_EMAIL = 'nguyentam@username.ihomecrm.local';
    browserEnv.FLEET_MAIN_PASS = browserEnv.FLEET_PASS_TEST_CHU;
    async function run(selected, fixtureEnv = {}) {
      assert.ok(selected.length && new Set(selected).size === selected.length
        && selected.every(file => groupFiles.includes(file) && !passed.has(file)));
      assert.ok(!Object.keys(fixtureEnv).some(key => ['FLEET_BASE_URL','EXPECTED_SOURCE_SHA','TEST_SUPABASE_REF','SUPABASE_URL','SUPABASE_PROJECT_REF'].includes(key)));
      await assertTestLease(lease,connection.test);
      const report = join(temp,randomUUID()+'.json');
      const publicTestEnv = {...browserEnv,...fixtureEnv,PLAYWRIGHT_JSON_OUTPUT_FILE:report,PLAYWRIGHT_JSON_OUTPUT_NAME:report};
      delete publicTestEnv.CI_METER_TEST_LEASE;
      delete publicTestEnv.METER_CAPTURE_AI_KEY;
      delete publicTestEnv.TEST_METER_CAPTURE_AI_KEY;
      delete publicTestEnv.METER_CAPTURE_WORKER_TOKEN;
      delete publicTestEnv.TEST_METER_CAPTURE_WORKER_TOKEN;
      delete publicTestEnv.TEST_SUPABASE_SECRET_KEY;
      const code = await runPlaywright(['test','--config','.e2e-fleet/playwright.config.ts',...selected,'--workers=1','--retries=0','--reporter=list,json','--output',join(temp,'pw-out')],
        publicTestEnv,lease.signal);
      const reportJson = JSON.parse(await readFile(report,'utf8'));
      assert.equal(reportJson.errors?.length ?? 0,0,'Playwright setup failed');
      const actual = summarizePlaywrightReport(reportJson, ({file: failedFile, ordinal, line}) => {
        // The repository is public. Print only planned paths and numeric case coordinates.
        if (selected.includes(failedFile)) console.log(`${failedFile}${line ? ':' + line : ''} case ${ordinal} failed`);
      });
      recordBrowserReport(groupFiles,selected,actual,code,passed);
      await assertTestLease(lease,connection.test);
    }
    if (suite === 'voucher-detail-read-test') {
      assert.ok(connection.cred.testSecretKey,'TEST fixture administrator key required');
      assertSuite(await runHarness({context:connection,lease,reportPath:join(temp,'voucher-jwt.md')}),33);
      await run(groupFiles);
    } else {
      try {
        if (groupFiles.includes(networkBudgetSpec)) {
          await run([networkBudgetSpec], await networkBudgetSites(connection, lease));
        }
        const isolatedFiles = groupFiles.filter(file => isolatedFinanceSpecs.has(file) || file === meterSpec);
        if (isolatedFiles.length) {
          await withLiveBrowserFixtures({files:isolatedFiles,context:connection,lease,directory:temp,env:browserEnv},run);
        }
        const remaining = groupFiles.filter(file => file !== networkBudgetSpec && !isolatedFiles.includes(file));
        if (remaining.length) await withDemoBrowserActors(connection,lease,async actors => {
          Object.assign(browserEnv,actors);
          await withLiveBrowserFixtures({files:remaining,context:connection,lease,directory:temp,env:browserEnv},run);
        },{profitOwner:remaining.includes('.e2e-fleet/specs/profit-ledger.spec.ts')});
      } catch (error) {
        // Require normal lease verification and release after fixture teardown before continuing.
        if (error instanceof BrowserCaseFailure) return error;
        throw error;
      }
    }
    assert.ok(groupFiles.every(file=>passed.has(file)),'Incomplete browser fixture group');
  },{
    waitForLockMs: 20 * 60_000,
    saveIncompleteFixture:record=>saveIncompleteBrowserFixture(record,resolve('.gate-evidence/live-browser-tests/recovery')),
  });
  if (suite === 'voucher-detail-read-test') await runGroup(files);
  else await runFleetBrowserGroups(files,runGroup,()=>prepareMeterWorker(sha,process.env));
  assert.deepEqual([...passed].sort(),[...files].sort(),'Incomplete browser fixture execution');
} finally {
  await Promise.all([server?.close(),networkDemo?.close()]);
  await rm(temp,{recursive:true,force:true});
}
