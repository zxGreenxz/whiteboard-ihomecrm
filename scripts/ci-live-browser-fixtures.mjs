import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { readdirSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { financialRoomSpecs, withFinancialBrowserRoom } from './test-env/financial-browser-room.mjs';
import { withAccountingBrowserFixture } from './test-env/accounting-browser-fixture.mjs';
import { withVoucherEvidenceBrowserFixture } from './test-env/voucher-evidence-browser-fixture.mjs';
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

const meterSpec = '.e2e-fleet/specs/meter-capture-live.spec.ts';
const reservationSpecs = new Set(['contract-settlement-supplements.spec.ts','income-expense-supplements.spec.ts',
  'reservation-deposit-settlement.spec.ts','reservation-contract-recovery.spec.ts','reservation-settlement-evidence.spec.ts']);

export class BrowserCaseFailure extends Error {
  constructor(files) {
    super('Missing, skipped, flaky or failed browser cases in ' + files.join(', '));
  }
}

export async function runFleetBrowserGroups(files, runGroup, prepareMeter) {
  const independentFiles = files.filter(file => file !== meterSpec);
  const includesMeter = files.includes(meterSpec);
  let caseFailure;
  if (independentFiles.length) {
    try {
      await runGroup(independentFiles);
    } catch (error) {
      // The fixture and lease wrappers replace the original error if cleanup or release fails.
      if (!includesMeter || !(error instanceof BrowserCaseFailure)) throw error;
      caseFailure = error;
    }
  }
  if (!includesMeter) return;
  try {
    const launcher = await prepareMeter();
    assert.ok(launcher,'TEST meter worker preparation did not return a launcher');
    await runGroup([meterSpec],launcher);
  } catch (error) {
    if (caseFailure) throw new AggregateError([caseFailure, error], 'Both browser test groups failed');
    throw error;
  }
  if (caseFailure) throw caseFailure;
}

/** One attested preview and lease. Keep every disposable fixture alive only for its own spec. */
export async function withLiveBrowserFixtures({files,context,lease,directory,env},run) {
  assert.equal(context.cred.testRef,'hzulujxgonszuleqticb');
  assert.equal(env.FLEET_TARGET_ENV,'TEST');
  await assertTestLease(lease,context.test);
  const base={context,lease,directory,env};
  const ordinary=[];
  for (const file of files) {
    const spec=basename(file);
    if (financialRoomSpecs.has(spec)) {
      await withFinancialBrowserRoom(base,spec,variables=>run([file],variables));
    } else if (spec==='accounting-chain.spec.ts' || spec==='invoice-collection-v5.spec.ts') {
      await withAccountingBrowserFixture(base,variables=>run([file],variables));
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
    } else if(spec==='profit-ledger.spec.ts') {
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
