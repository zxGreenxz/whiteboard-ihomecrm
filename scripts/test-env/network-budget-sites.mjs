import assert from 'node:assert/strict';
import { assertTestLease } from './lock.mjs';
import { psqlJson } from './lib.mjs';

export const networkBudgetSpec = '.e2e-fleet/specs/network-center-request-budget.spec.ts';

// Read the TEST copy of the company's inventory. The browser still enforces each reader's scope.
export async function networkBudgetSites(context, lease) {
  assert.equal(context.cred.testRef, 'hzulujxgonszuleqticb');
  await assertTestLease(lease, context.test);
  const [sites] = psqlJson(context.test, `WITH sites AS (
    SELECT b.id, s.building_id IS NOT NULL AS configured,
      EXISTS (SELECT FROM public.network_devices d JOIN public.network_interfaces i
        ON i.device_id=d.id AND i.building_id=b.id AND i.organization_id=b.organization_id
        WHERE d.building_id=b.id AND d.organization_id=b.organization_id
          AND d.device_kind='MIKROTIK' AND d.is_active) AS has_interfaces
    FROM public.buildings b
    JOIN public.organizations o ON o.id=b.organization_id
    LEFT JOIN public.network_site_settings s ON s.building_id=b.id AND s.organization_id=b.organization_id
    WHERE o.id='aaaa0000-0000-4000-8000-000000000001' AND o.status='ACTIVE' AND NOT o.is_demo
      AND b.deleted_at IS NULL AND NOT b.is_virtual
  ) SELECT array_agg(id ORDER BY id) FILTER (WHERE NOT configured) AS empty,
    array_agg(id ORDER BY id) FILTER (WHERE configured AND has_interfaces) AS monitored FROM sites`);
  assert.ok(sites.empty?.length, 'Greenx TEST lacks a building without Network Center settings');
  assert.ok(sites.monitored?.length, 'Greenx TEST lacks a configured router with recorded interfaces');
  return { FLEET_NC_EMPTY_SITES: sites.empty.join(','), FLEET_NC_MONITORED_SITES: sites.monitored.join(',') };
}
