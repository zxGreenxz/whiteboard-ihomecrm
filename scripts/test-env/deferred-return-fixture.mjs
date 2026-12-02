import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { lit, psql, psqlJson } from './lib.mjs';
import { assertTestLease, markTestCleanupRequired, withTestCleanup } from './lock.mjs';

const demo = 'dddd0000-0000-4000-8000-000000000001';
const testRef = 'hzulujxgonszuleqticb';

export async function withDeferredReturnFixture({context,lease,directory,env},run) {
  const {test,cred}=context;
  assert.equal(cred.testRef,testRef);
  await assertTestLease(lease,test);
  const actor=env.FLEET_USER_ID_CHUNHA;
  assert.match(actor,/^[0-9a-f-]{36}$/);
  const [scope]=psqlJson(test,`SELECT b.id FROM public.buildings b
    JOIN public.organizations o ON o.id=b.organization_id AND o.is_demo
    JOIN public.organization_memberships m ON m.organization_id=o.id AND m.user_id=${lit(actor)}
    WHERE b.organization_id=${lit(demo)} AND b.deleted_at IS NULL AND NOT coalesce(b.is_virtual,false)
      AND m.member_type='OWNER' AND m.status='ACTIVE' ORDER BY b.id LIMIT 1`);
  assert.ok(scope,'DEMO owner and building required');
  const contract=randomUUID(), room=randomUUID(), marker='E2E-return-'+contract;
  const path=join(directory,marker+'.json');
  await writeFile(path,JSON.stringify({target:testRef,contract}));
  const owner=Symbol(marker);
  markTestCleanupRequired(lease,test,owner,()=>({
    kind:'deferred-return',project:testRef,organizationId:demo,contractId:contract,roomId:room,
  }));
  try {
    psql(test,`BEGIN;
      INSERT INTO public.rooms(id,organization_id,building_id,name,description,rent_price,deposit_amount,status)
        VALUES(${lit(room)},${lit(demo)},${lit(scope.id)},${lit(marker)},${lit(marker)},1000000,0,'AVAILABLE');
      INSERT INTO public.contracts(id,organization_id,user_id,room_id,signed_date,start_date,end_date,rent_price,total_deposit,deposit_paid,payment_cycle,notes,status)
        SELECT ${lit(contract)},${lit(demo)},${lit(actor)},${lit(room)},d.today-1,d.today-1,d.today+90,1000000,0,0,'MONTHLY',${lit(marker)},'ACTIVE'
        FROM (SELECT public.org_today_v1(${lit(demo)}) AS today) d;
      COMMIT;`);
    await run({LIFECYCLE_FIXTURE_FILE:path});
  } finally {
    await withTestCleanup(lease,test,async cleanupLease=>{
      await assertTestLease(cleanupLease,test);
      psql(test,`BEGIN; SET LOCAL lock_timeout='5s';
        DO $guard$ BEGIN
          IF EXISTS(SELECT 1 FROM public.rooms WHERE id=${lit(room)} AND (organization_id<>${lit(demo)} OR description IS DISTINCT FROM ${lit(marker)}))
            OR EXISTS(SELECT 1 FROM public.contracts WHERE id=${lit(contract)} AND (room_id IS DISTINCT FROM ${lit(room)} OR organization_id<>${lit(demo)} OR user_id<>${lit(actor)} OR notes NOT LIKE ${lit(marker+'%')} OR COALESCE(deposit_paid,0)<>0))
            OR EXISTS(SELECT 1 FROM public.income_expenses WHERE room_id=${lit(room)} OR contract_id=${lit(contract)})
            OR EXISTS(SELECT 1 FROM public.invoices WHERE contract_id=${lit(contract)}) THEN
            RAISE EXCEPTION 'Unexpected financial record or ownership in TEST return fixture';
          END IF;
        END $guard$;
        SELECT set_config('request.jwt.claim.sub',${lit(actor)},true),
          set_config('request.jwt.claims',jsonb_build_object('sub',${lit(actor)},'role','authenticated')::text,true);
        DO $retire$ DECLARE c public.contract_exit_cases; t public.contract_exit_early_terms; BEGIN
          SELECT * INTO c FROM public.contract_exit_cases WHERE organization_id=${lit(demo)} AND contract_id=${lit(contract)};
          IF c.id IS NULL THEN
            DELETE FROM public.contracts WHERE id=${lit(contract)} AND room_id=${lit(room)};
            DELETE FROM public.rooms WHERE id=${lit(room)} AND description=${lit(marker)};
          ELSE
            IF c.state='PENDING' THEN
              SELECT * INTO t FROM public.contract_exit_early_terms WHERE exit_case_id=c.id;
              IF t.new_contract_id IS NOT NULL THEN RAISE EXCEPTION 'Unexpected recipient of TEST fixture'; END IF;
              IF t.early_reason IS DISTINCT FROM 'LANDLORD_AGREEMENT' THEN
                PERFORM public.set_contract_exit_early_terms_v1(${lit(demo)},c.id,coalesce(t.version,0),gen_random_uuid(),'LANDLORD_AGREEMENT',NULL,'Dọn fixture TEST độc lập');
              END IF;
              SELECT * INTO STRICT c FROM public.contract_exit_cases WHERE id=c.id;
              PERFORM public.finalize_contract_exit_case_v1(${lit(demo)},c.id,c.version,${lit(marker+'-retire')},c.current_kind,NULL,
                '{"deposit_refund":0,"outstanding_debt":0,"shortfall_mode":"PAID","extra_charges":[],"refund_items":[]}'::jsonb);
            END IF;
            IF NOT EXISTS(SELECT 1 FROM public.contract_exit_cases e WHERE e.id=c.id AND e.state='FINALIZED') THEN RAISE EXCEPTION 'Incomplete TEST return'; END IF;
            -- Retain the final handover audit. Remove the synthetic room from active inventory.
            UPDATE public.rooms SET deleted_at=coalesce(deleted_at,now()) WHERE id=${lit(room)} AND description=${lit(marker)};
          END IF;
        END $retire$;
        COMMIT;`);
    },owner);
  }
}
