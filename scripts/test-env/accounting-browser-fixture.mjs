import { randomUUID, randomInt } from 'node:crypto';
import assert from 'node:assert/strict';
import { withContractFinanceOrganization } from './financial-contract-organization.mjs';
import { assertTestLease } from './lock.mjs';
import { lit, psql } from './lib.mjs';

export async function withAccountingBrowserFixture(options, run, verifyBeforeClose) {
  return withContractFinanceOrganization(options, async actors => {
    const { context, lease } = options;
    await assertTestLease(lease, context.test);
    const org = actors.FLEET_CI_FINANCE_ORG_ID;
    const building = actors.FLEET_CI_ACCOUNTING_BUILDING;
    const owner = actors.FLEET_USER_ID_CHUNHA;
    assert.notEqual(org, 'dddd0000-0000-4000-8000-000000000001');
    // Each signed contract occupies its room. The two collection cases need separate customers and rooms.
    const fixtures = Array.from({ length: 2 }, () => {
      const room = randomUUID(), customer = randomUUID(), marker = lit('E2E-accounting-' + room);
      return `INSERT INTO public.rooms(id,organization_id,building_id,name,description,rent_price,deposit_amount,status)
          VALUES(${lit(room)},${lit(org)},${lit(building)},${marker},${marker},1000000,0,'AVAILABLE');
        INSERT INTO public.customers(id,organization_id,user_id,full_name,phone,id_number,notes)
          VALUES(${lit(customer)},${lit(org)},${lit(owner)},${lit('E2E-customer-'+customer)},
            ${lit('09'+String(randomInt(100000000)).padStart(8,'0'))},${lit('000'+String(randomInt(1000000000)).padStart(9,'0'))},${marker});`;
    });
    psql(context.test, `DO $setup$ BEGIN
      IF NOT EXISTS(SELECT FROM public.organizations o JOIN public.buildings b ON b.organization_id=o.id
        WHERE o.id=${lit(org)} AND o.is_demo AND o.slug=${lit('ci-finance-'+org)} AND o.created_by=${lit(owner)}
        AND b.id=${lit(building)} AND b.user_id=o.created_by) THEN RAISE EXCEPTION 'Unrecognized private accounting tenant'; END IF;
      ${fixtures.join('\n')}
    END $setup$;`);
    await run({ ...actors, FLEET_CI_ACCOUNTING_ORG: org });
  }, { collection: true, verifyBeforeClose });
}
