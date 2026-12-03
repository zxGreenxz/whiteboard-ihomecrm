import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { lit, psql } from './lib.mjs';
import { assertTestLease, markTestCleanupRequired, withTestCleanup } from './lock.mjs';

const demo = 'dddd0000-0000-4000-8000-000000000001';
const testRef = 'hzulujxgonszuleqticb';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function customerVehicleScope(marker, ownerId) {
  assert.match(marker, uuid);
  assert.match(ownerId, uuid);
  const digits = String(parseInt(marker.slice(0, 8), 16) % 100_000_000).padStart(8, '0');
  return { marker, ownerId, organizationId: demo, name: '[E2E-CTVEH] KH ' + marker,
    phone: '09' + digits, plate: '59W-' + digits.slice(-5) };
}

export function readCustomerVehicleJournal(directory) {
  const entries = readdirSync(directory).filter(entry => entry !== 'scope.json');
  const customerIds = [];
  const vehicleCustomers = [];
  for (const entry of entries) {
    const parts = entry.split('.');
    assert.equal(parts.length, 2);
    assert.match(parts[1], uuid);
    if (parts[0] === 'customer') customerIds.push(parts[1]);
    else if (parts[0] === 'vehicle') vehicleCustomers.push(parts[1]);
    else throw new Error('Unexpected customer vehicle journal entry');
  }
  assert.ok(vehicleCustomers.every(id => customerIds.includes(id)), 'Vehicle write without a journaled customer');
  return { customerIds, vehicleCustomers };
}

export function archiveCustomerVehicleSql(scope, customerId, vehicleSent) {
  assert.match(customerId, uuid);
  const { name, phone, plate, ownerId } = customerVehicleScope(scope.marker, scope.ownerId);
  const id = lit(customerId);
  return `BEGIN;
    SET LOCAL lock_timeout='5s';
    SELECT set_config('request.jwt.claim.sub',${lit(ownerId)},true),
      set_config('request.jwt.claims',jsonb_build_object('sub',${lit(ownerId)},'role','authenticated')::text,true);
    DO $cleanup$ DECLARE customer public.customers%ROWTYPE; vehicle public.vehicles%ROWTYPE;
    BEGIN
      SELECT * INTO STRICT customer FROM public.customers WHERE id=${id} FOR UPDATE;
      IF (customer.organization_id,customer.user_id,customer.full_name,customer.phone,customer.status_v2::text)
        IS DISTINCT FROM (${lit(demo)}::uuid,${lit(ownerId)}::uuid,${lit(name)},${lit(phone)},'WALK_IN'::text) OR
        EXISTS (SELECT 1 FROM public.contract_customers WHERE customer_id=${id})
      THEN RAISE EXCEPTION 'Unexpected customer scope or linked contract'; END IF;
      IF ${vehicleSent ? 'true' : 'false'} THEN
        -- STRICT intentionally retains the TEST lease for a missing or duplicate in-flight vehicle write.
        SELECT * INTO STRICT vehicle FROM public.vehicles WHERE customer_id=${id} FOR UPDATE;
        IF (vehicle.organization_id,vehicle.user_id,vehicle.license_plate,vehicle.vehicle_name,vehicle.color,vehicle.vehicle_type::text)
          IS DISTINCT FROM (${lit(demo)}::uuid,${lit(ownerId)}::uuid,${lit(plate)},'SH Mode'::text,'Nâu'::text,'MOTORBIKE'::text)
        THEN RAISE EXCEPTION 'Unexpected vehicle scope'; END IF;
        UPDATE public.vehicles SET deleted_at=now() WHERE id=vehicle.id AND deleted_at IS NULL;
      ELSIF EXISTS (SELECT 1 FROM public.vehicles WHERE customer_id=${id}) THEN
        RAISE EXCEPTION 'Unjournaled vehicle on disposable customer';
      END IF;
      IF customer.deleted_at IS NULL THEN PERFORM public.soft_delete_customer(${id}); END IF;
      IF NOT EXISTS (SELECT 1 FROM public.customers WHERE id=${id} AND deleted_at IS NOT NULL)
        OR EXISTS (SELECT 1 FROM public.vehicles WHERE customer_id=${id} AND deleted_at IS NULL)
      THEN RAISE EXCEPTION 'Unverified TEST customer or vehicle archive'; END IF;
    END $cleanup$;
    COMMIT;`;
}

export async function withCustomerVehicleFixture({ context, lease, env, directory }, run) {
  const { test, cred } = context;
  assert.equal(cred.testRef, testRef);
  assert.equal(context.url, 'https://' + testRef + '.supabase.co');
  await assertTestLease(lease, test);
  const scope = customerVehicleScope(randomUUID(), env.FLEET_USER_ID_CHUNHA);
  const journal = await mkdtemp(join(directory, 'customer-vehicle-'));
  await writeFile(join(journal, 'scope.json'), JSON.stringify(scope), {flag:'wx',mode:0o600});
  const owner = Symbol('customer-vehicle');
  markTestCleanupRequired(lease,test,owner,()=>({kind:'customer-vehicle',project:testRef,organizationId:demo,
    ownerId:scope.ownerId,markerId:scope.marker,...readCustomerVehicleJournal(journal)}));
  try {
    await run({ FLEET_CUSTOMER_VEHICLE_JOURNAL: journal });
  } finally {
    await withTestCleanup(lease,test,async cleanupLease=>{
      await assertTestLease(cleanupLease,test);
      const {customerIds,vehicleCustomers}=readCustomerVehicleJournal(journal);
      for (const id of customerIds) psql(test,archiveCustomerVehicleSql(scope,id,vehicleCustomers.includes(id)));
    },owner);
  }
}
