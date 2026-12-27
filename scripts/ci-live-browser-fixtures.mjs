import { configureVoucherActors } from './test-env/ci-browser-actors.mjs';
import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { readdirSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { financialRoomSpecs, withFinancialBrowserRoom } from './test-env/financial-browser-room.mjs';
import { withContractFinanceOrganization } from './test-env/financial-contract-organization.mjs';
import { withBankReconcileFixture } from './test-env/bank-reconcile-browser-fixture.mjs';
import { withAccountingBrowserFixture } from './test-env/accounting-browser-fixture.mjs';
import { withVoucherEvidenceBrowserFixture } from './test-env/voucher-evidence-browser-fixture.mjs';
import { withFinanceWritersBrowserFixture } from './test-env/finance-writers-browser-fixture.mjs';
import { withPartialCollectionFixture } from './test-env/partial-collection-fixture.mjs';
import { withDeferredReturnFixture } from './test-env/deferred-return-fixture.mjs';
import { withCustomerVehicleFixture } from './test-env/customer-vehicle-fixture.mjs';
import { withPersonalFinanceBrowserFixtures } from './test-personal-finance-browser.mjs';
import { METER_DEMO_ORG } from './test-env/meter-capture-fixture.mjs';
import { withMeterCaptureBrowserFixture } from './test-env/meter-capture-live.mjs';
import { withContractDraftSigningFixture, withDraftDeleteFixture } from './test-env/contract-draft-sign-fixture.mjs';
import { withProfitLedgerBrowserFixture } from './test-env/profit-ledger-browser-fixture.mjs';
import { withRentSupportBrowserFixture } from './test-env/rent-support-browser-fixture.mjs';
import { assertTestLease, markTestCleanupRequired, withTestCleanup } from './test-env/lock.mjs';

export const isVoucherActorSpec = file => [
  'finance-v2.spec.ts','ie-create.spec.ts','ie-income-auto-approve.spec.ts','ie-deposit-all-buildings.spec.ts','income-voucher-cancel.spec.ts',
  // useSoMinhGiu giao các sổ đang giữ với useAccounts. Phiên demo.* mới thấy sổ mã DEMO.
  'income-expense-supplements.spec.ts','reservation-deposit-settlement.spec.ts','reservation-settlement-evidence.spec.ts',
].includes(basename(file));

const meterSpec = '.e2e-fleet/specs/meter-capture-live.spec.ts';
export const profitReportSpecs = new Set([
  '.e2e-fleet/specs/profit-ledger.spec.ts', '.e2e-fleet/specs/profit-hub-redesign.spec.ts',
]);
const reservationSpecs = new Set(['contract-settlement-supplements.spec.ts','income-expense-supplements.spec.ts',
  'reservation-deposit-settlement.spec.ts','reservation-contract-recovery.spec.ts','reservation-settlement-evidence.spec.ts']);

export class BrowserCaseFailure extends Error {
  constructor(failedFiles, reportedFiles = failedFiles) {
    super('Missing, skipped, flaky or failed browser cases in ' + failedFiles.join(', '));
    this.failedFiles = failedFiles;
    this.reportedFiles = reportedFiles;
  }
}

export function recordBrowserReport(groupFiles, selected, actual, code, passed) {
  assert.ok(selected.length && new Set(selected).size === selected.length
    && selected.every(file => groupFiles.includes(file) && !passed.has(file)), 'Invalid browser file selection');
  assert.deepEqual(actual.map(item => item.file).sort(), [...selected].sort(), 'Playwright did not run the exact planned files');
  assert.ok(actual.every(item => item.tests > 0), 'Missing planned browser cases');
  const failedFiles = actual.filter(item => item.passed !== item.tests).map(item => item.file);
  assert.ok(code === 0 || (code === 1 && failedFiles.length > 0), 'Playwright process failed');
  for (const item of actual) {
    console.log(item.file + ' ' + item.passed + '/' + item.tests + ' passed, ' + item.skipped + ' skipped, ' + item.flaky + ' flaky');
    if (item.passed === item.tests) passed.add(item.file);
  }
  if (failedFiles.length) {
    // Include earlier fixture callbacks in this lease and every file in this report.
    throw new BrowserCaseFailure(failedFiles, groupFiles.filter(file => passed.has(file) || selected.includes(file)));
  }
}

export async function runFleetBrowserGroups(files, runGroup, prepareMeter) {
  const failures = [];
  // A returned case failure means the lease verified its token and released cleanly.
  // A rejected group means we cannot start another worker, even if teardown mentions a case failure.
  async function run(group, launcher) {
    const failure = await runGroup(group, launcher);
    if (failure === undefined) return [];
    assert.ok(failure instanceof BrowserCaseFailure, 'Unexpected browser group result');
    const { failedFiles, reportedFiles } = failure;
    const reported = new Set(reportedFiles);
    assert.ok(reported.size === reportedFiles.length && reportedFiles.every(file => group.includes(file))
      && failedFiles.length > 0 && new Set(failedFiles).size === failedFiles.length
      && failedFiles.every(file => reported.has(file)), 'Invalid browser case failure coverage');
    failures.push(failure);
    return group.filter(file => !reported.has(file));
  }
  try {
    // Separate leases give each voucher role fresh credentials and retire its grants before the next file.
    const isolated = files.filter(isVoucherActorSpec);
    for (const file of isolated) await run([file]);
    let remaining = files.filter(file => file !== meterSpec && !isolated.includes(file));
    while (remaining.length) remaining = await run(remaining);
    if (files.includes(meterSpec)) {
      const launcher = await prepareMeter();
      assert.ok(launcher,'TEST meter worker preparation did not return a launcher');
      await run([meterSpec],launcher);
    }
  } catch (error) {
    failures.push(error);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Browser test groups failed');
}

/** One attested preview and lease. Keep every disposable fixture alive only for its own spec. */
export async function withLiveBrowserFixtures({files,context,lease,directory,env},run) {
  assert.equal(context.cred.testRef,'hzulujxgonszuleqticb');
  assert.equal(env.FLEET_TARGET_ENV,'TEST');
  await assertTestLease(lease,context.test);
  configureVoucherActors(context,env,files);
  const base={context,lease,directory,env};
  const ordinary=[];
  for (const file of files) {
    const spec=basename(file);
    if (financialRoomSpecs.has(spec)) {
      await withFinancialBrowserRoom(base,spec,variables=>run([file],variables));
    } else if (spec==='ie-filter-virtual-building.spec.ts') {
      await withContractFinanceOrganization(base, actors => run([file], actors), {virtualBuilding:true});
    } else if (spec==='bank-reconcile.spec.ts') {
      await withBankReconcileFixture(base,variables=>run([file],variables));
    } else if (spec==='accounting-chain.spec.ts' || spec==='invoice-collection-v5.spec.ts') {
      await withAccountingBrowserFixture(base,variables=>run([file],variables));
    } else if (spec==='finance-writers-scope.spec.ts') {
      await withFinanceWritersBrowserFixture(base,variables=>run([file],variables));
    } else if (spec==='payment-collection-regression.spec.ts') {
      await withPartialCollectionFixture(base,variables=>run([file],variables));
    } else if (spec==='chung-tu-la-anh-dinh-kem.spec.ts') {
      await withVoucherEvidenceBrowserFixture(base,variables=>run([file],variables));
    } else if (spec==='contract-create-customer-vehicles.spec.ts') {
      await withCustomerVehicleFixture(base,variables=>run([file],variables));
    } else if (spec==='contract-moveout-deferred.spec.ts') {
      await withDeferredReturnFixture(base,variables=>run([file],variables));
    } else if (spec==='contract-draft-delete.spec.ts') {
      await withDraftDeleteFixture(base,variables=>run([file],variables));
    } else if (spec==='personal-finance-real.spec.ts') {
      await withPersonalFinanceBrowserFixtures(base,variables=>run([file],variables));
    } else if (spec==='contract-draft-sign-storage.spec.ts') {
      await withContractDraftSigningFixture(base,variables=>run([file],variables));
    } else if (spec==='meter-capture-live.spec.ts') {
      const options={...base,organizationId:METER_DEMO_ORG,env:{...env,
        METER_TEST_ACTOR_EMAIL:env.FLEET_EMAIL_CHUNHA,
        METER_FIXTURE_ACTOR_PASSWORD:env.FLEET_PASS_CHUNHA,
      }};
      await withMeterCaptureBrowserFixture(options,variables=>run([file],Object.fromEntries(
        ['FLEET_METER_LIVE','FLEET_METER_FFMPEG','FLEET_PASS_TEST_CHU','FLEET_METER_FIXTURE_MANIFEST',
          'METER_FIXTURE_LIFECYCLE_URL','METER_FIXTURE_LIFECYCLE_TOKEN'].map(key=>[key,variables[key]]))));
    } else if (profitReportSpecs.has(file)) {
      await withProfitLedgerBrowserFixture(base,variables=>run([file],variables));
    } else if (spec==='rent-support-schedule.spec.ts') {
      await withRentSupportBrowserFixture(base,variables=>run([file],variables));
    } else {
      ordinary.push(file);
    }
  }
  if (!ordinary.length) return;
  if (!ordinary.some(file=>reservationSpecs.has(basename(file)))) {
    await run(ordinary,{FLEET_RESERVATION_LIVE:'1'});
    return;
  }
  const journal = await mkdtemp(join(directory,'reservation-journal-'));
  const owner = Symbol('reservation settlement');
  const pending = () => readdirSync(journal).map(entry => {
    const parts = entry.split('.');
    assert.equal(parts.length,2,'Unexpected reservation journal entry');
    return {roomId:parts[0],markerId:parts[1]};
  });
  markTestCleanupRequired(lease,context.test,owner,()=>({
    kind:'reservation-settlement',project:context.cred.testRef,organizationId:METER_DEMO_ORG,
    ownerId:env.FLEET_USER_ID_CHUNHA,rooms:pending(),
  }));
  try {
    await run(ordinary,{FLEET_RESERVATION_LIVE:'1',FLEET_RESERVATION_JOURNAL:journal,FLEET_RESERVATION_OWNER_ID:env.FLEET_USER_ID_CHUNHA});
  } finally {
    await withTestCleanup(lease,context.test,async cleanupLease=>{
      await assertTestLease(cleanupLease,context.test);
      assert.equal(pending().length,0,'Unverified reservation fixture cleanup; retain TEST lease and recovery IDs');
    },owner);
  }
}
