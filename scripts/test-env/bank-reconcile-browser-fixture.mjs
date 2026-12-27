import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { withContractFinanceOrganization } from './financial-contract-organization.mjs';
import { assertTestLease } from './lock.mjs';
import { lit, psql } from './lib.mjs';

// Mapping excludes DEMO. Only the newly allocated, empty CI tenant can be used.
// Restore DEMO even if Playwright exits before its finally block. The outer lease
// closes the tenant and retires both users, preserving signed accounting evidence.
export async function withBankReconcileFixture(options, run) {
  const { context: { test }, lease } = options;
  return withContractFinanceOrganization(options, async actors => {
    await assertTestLease(lease, test);
    const id = actors.FLEET_CI_FINANCE_ORG_ID;
    const org = lit(id), owner = lit(actors.FLEET_USER_ID_CHUNHA);
    const maker = lit(actors.FLEET_USER_ID_DEPOSIT_MAKER), building = lit(actors.FLEET_CI_ACCOUNTING_BUILDING);
    const source = randomUUID(), tag = lit('ci-finance-' + id);
    const guard = `id=${org} AND slug=${tag} AND created_by=${owner} AND status='ACTIVE'`;
    assert.notEqual(id, 'dddd0000-0000-4000-8000-000000000001');
    psql(test, `DO $fixture$ BEGIN
      UPDATE public.organizations SET is_demo=false WHERE ${guard} AND is_demo
        AND NOT EXISTS (SELECT FROM public.invoices WHERE organization_id=${org})
        AND NOT EXISTS (SELECT FROM public.income_expenses WHERE organization_id=${org})
        AND NOT EXISTS (SELECT FROM app_private.bank_event_sources WHERE organization_id=${org});
      IF NOT FOUND THEN RAISE EXCEPTION 'Not a fresh bank fixture'; END IF;
    END $fixture$;`);
    try {
      await run({ ...actors, FLEET_CI_BANK_SOURCE: source });
    } finally {
      await assertTestLease(lease, test);
      psql(test, `DO $cleanup$ BEGIN
        UPDATE public.organizations SET is_demo=true WHERE ${guard};
        IF NOT FOUND THEN RAISE EXCEPTION 'Wrong reconciliation fixture'; END IF;
        UPDATE app_private.bank_event_sources SET enabled=false,revoked_at=clock_timestamp()
          WHERE id=${lit(source)} AND organization_id=${org} AND created_by=${owner};
        IF FOUND THEN
          UPDATE app_private.bank_event_credentials SET revoked_at=clock_timestamp()
            WHERE source_id=${lit(source)} AND revoked_at IS NULL;
          UPDATE app_private.bank_source_mappings SET revoked_at=clock_timestamp(),rev=rev+1
            WHERE organization_id=${org} AND source_id=${lit(source)} AND revoked_at IS NULL;
          UPDATE app_private.bank_transaction_events SET paused=true, ticket=NULL,ticket_until=NULL,
            lease=NULL,lease_until=NULL,prepared=NULL,state='queued'
            WHERE source_id=${lit(source)} AND state IN ('queued','running');
        END IF;
        UPDATE public.staff_assignments SET building_id=${building}
          WHERE organization_id=${org} AND staff_id=${maker} AND building_id<>${building};
        UPDATE app_private.bank_settings SET enabled=false,confirm_enabled=false,ai_enabled=false,rev=rev+1
          WHERE organization_id=${org} AND enabled;
      END $cleanup$;`);
    }
  }, { collection: true, allowReverse: true });
}
