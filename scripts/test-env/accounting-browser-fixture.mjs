import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { METER_DEMO_ORG, METER_TEST_REF } from './meter-capture-fixture.mjs';
import { assertTestLease, markTestCleanupRequired, withTestCleanup } from './lock.mjs';
import { lit, psql } from './lib.mjs';

export async function withAccountingBrowserFixture({ context, lease, env }, run) {
  assert.equal(context.cred.testRef, METER_TEST_REF);
  assert.equal(context.url, 'https://' + METER_TEST_REF + '.supabase.co');
  const { test } = context;
  await assertTestLease(lease, test);
  const room = randomUUID(), customer = randomUUID(), actor = env.FLEET_USER_ID_CHUNHA;
  const marker = 'E2E-accounting-' + room;
  assert.match(env.FLEET_EMAIL_CHUNHA, /^ci-fleet-[0-9a-f-]{36}-chunha@example\.invalid$/);
  const cash = randomUUID(), cashId = lit(cash);
  const customerName = lit('E2E-customer-' + customer);
  const sqlRoom = lit(room), sqlCustomer = lit(customer), org = lit(METER_DEMO_ORG), owner = lit(actor), tag = lit(marker);
  const chooseBuilding = `SELECT b.id,m.id,a.id INTO STRICT building,member,tt_book FROM public.buildings b
    JOIN public.organizations o ON o.id=b.organization_id AND o.is_demo
    JOIN public.organization_memberships m ON m.organization_id=o.id AND m.member_type='OWNER' AND m.status='ACTIVE'
    JOIN auth.users u ON u.id=m.user_id AND u.deleted_at IS NULL
    JOIN public.accounts a ON a.id=b.default_account_id_tt AND a.organization_id=o.id AND a.deleted_at IS NULL AND NOT a.is_virtual
    WHERE o.id=${org} AND u.id=${owner} AND u.email=${lit(env.FLEET_EMAIL_CHUNHA)} AND m.revoked_at IS NULL
      AND NOT b.is_virtual AND b.deleted_at IS NULL
      AND (SELECT allowed FROM app_private.authorize_tenant_action_v3(m.user_id,o.id,'contracts.create',b.id,NULL))
      AND (SELECT allowed FROM app_private.authorize_tenant_action_v3(m.user_id,o.id,'invoices.create',b.id,NULL))
      AND (SELECT allowed FROM app_private.authorize_tenant_action_v3(m.user_id,o.id,'thu_tien.collect',b.id,a.id))
      AND (SELECT allowed FROM app_private.authorize_tenant_action_v3(m.user_id,o.id,'thu_tien.undo',b.id,a.id))
    ORDER BY b.name,b.id LIMIT 1`;
  const record = Symbol(marker);
  markTestCleanupRequired(lease, test, record, () => ({
    kind: 'accounting-browser', project: METER_TEST_REF, organizationId: METER_DEMO_ORG, ownerId: actor, roomId: room, customerId: customer, cashbookId: cash,
  }));
  try {
    psql(test, `DO $setup$ DECLARE building uuid; member uuid; tt_book uuid; BEGIN
      ${chooseBuilding};
      INSERT INTO public.accounts(id,organization_id,user_id,name,code,description,initial_amount,is_virtual,is_default,initial_date)
        VALUES(${cashId},${org},${owner},${tag},${tag},${tag},0,false,false,current_date);
      INSERT INTO public.cashbook_possession_bindings(organization_id,membership_id,cashbook_id,possession_kind,reason)
        VALUES(${org},member,${cashId},'CUSTODIAN',${tag});
      IF NOT app_private.ie_has_cashbook_possession_v1(${org},tt_book,member) THEN
        INSERT INTO public.cashbook_possession_bindings(organization_id,membership_id,cashbook_id,possession_kind,reason)
          VALUES(${org},member,tt_book,'KNOWER',${tag});
      END IF;
      INSERT INTO app_private.personal_cash_books(organization_id,membership_id,account_id,created_by)
        VALUES(${org},member,${cashId},${owner});
      INSERT INTO public.rooms (id,organization_id,building_id,name,description,rent_price,deposit_amount,status)
        VALUES (${sqlRoom},${org},building,${tag},${tag},1000000,0,'AVAILABLE');
      INSERT INTO public.customers (id,organization_id,user_id,full_name,phone,id_number,notes)
        VALUES (${sqlCustomer},${org},${owner},${customerName},${lit('09'+String(randomInt(100000000)).padStart(8,'0'))},
          ${lit('000'+String(randomInt(1000000000)).padStart(9,'0'))},${tag});
      END $setup$;`);
    await run({ FLEET_CI_ACCOUNTING_ROOM: room, FLEET_CI_ACCOUNTING_CUSTOMER: customer });
  } finally {
    await withTestCleanup(lease, test, async cleanup => {
      await assertTestLease(cleanup, test);
      psql(test, `DO $cleanup$ BEGIN
        IF NOT EXISTS(SELECT FROM public.rooms WHERE id=${sqlRoom})
          AND NOT EXISTS(SELECT FROM public.customers WHERE id=${sqlCustomer})
          AND NOT EXISTS(SELECT FROM public.accounts WHERE id=${cashId})
          AND NOT EXISTS(SELECT FROM public.cashbook_possession_bindings WHERE reason=${tag} AND organization_id=${org})
          AND NOT EXISTS(SELECT FROM app_private.personal_cash_books WHERE account_id=${cashId}) THEN RETURN; END IF;
        PERFORM id FROM public.rooms WHERE id=${sqlRoom} AND organization_id=${org} AND description=${tag}
          AND status='AVAILABLE' FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Unexpected accounting fixture room'; END IF;
        PERFORM id FROM public.customers WHERE id=${sqlCustomer} AND organization_id=${org} AND user_id=${owner}
          AND notes=${tag} AND full_name=${customerName} FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Unexpected accounting fixture customer'; END IF;
        IF EXISTS(SELECT FROM public.contracts WHERE room_id=${sqlRoom})
          OR EXISTS(SELECT FROM public.contract_customers WHERE customer_id=${sqlCustomer})
          OR EXISTS(SELECT FROM public.invoices WHERE room_id=${sqlRoom})
          OR EXISTS(SELECT FROM public.income_expenses WHERE room_id=${sqlRoom})
          OR EXISTS(SELECT FROM public.room_reservations WHERE room_id=${sqlRoom} AND status='HOLD')
          OR EXISTS(SELECT FROM public.room_next_claims WHERE organization_id=${org} AND room_id=${sqlRoom} AND status='LIVE')
          OR app_private.room_exit_hold_open_v1(${org},${sqlRoom}) IS NOT NULL
          OR app_private.room_sale_lock_open_id_v1(${org},${sqlRoom}) IS NOT NULL
          OR (CASE WHEN EXISTS(SELECT FROM public.rooms WHERE id=${sqlRoom} AND deleted_at IS NOT NULL)
                THEN app_private.reservation_room_availability_blockers_v1(${sqlRoom},NULL) - 'ROOM_UNAVAILABLE'
                ELSE app_private.reservation_room_availability_blockers_v1(${sqlRoom},NULL) END) IS DISTINCT FROM '[]'::jsonb
          THEN RAISE EXCEPTION 'Accounting fixture has outstanding records'; END IF;
        IF EXISTS(SELECT FROM public.income_expenses WHERE account_id=${cashId})
          OR EXISTS(SELECT FROM public.income_expense_posting_lines WHERE account_id=${cashId})
          THEN RAISE EXCEPTION 'Accounting cashbook still has entries'; END IF;
        UPDATE app_private.personal_cash_books SET valid_to=clock_timestamp() WHERE organization_id=${org}
          AND account_id=${cashId} AND created_by=${owner} AND valid_to IS NULL;
        UPDATE public.cashbook_possession_bindings SET valid_to=clock_timestamp() WHERE organization_id=${org}
          AND membership_id IN(SELECT id FROM public.organization_memberships WHERE organization_id=${org} AND user_id=${owner})
          AND reason=${tag} AND valid_to IS NULL;
        UPDATE public.accounts SET deleted_at=coalesce(deleted_at,now()) WHERE id=${cashId}
          AND organization_id=${org} AND user_id=${owner} AND description=${tag};
        IF NOT FOUND THEN RAISE EXCEPTION 'Unexpected accounting fixture cashbook'; END IF;
        UPDATE public.customers SET deleted_at=coalesce(deleted_at,now()) WHERE id=${sqlCustomer};
        UPDATE public.rooms SET deleted_at=coalesce(deleted_at,now()) WHERE id=${sqlRoom};
      END $cleanup$;`);
    }, record);
  }
}
