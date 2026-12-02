import assert from 'node:assert/strict';
import { signInTest } from '../test-voucher-detail-read-authz.mjs';
import { withAccountingBrowserFixture } from './accounting-browser-fixture.mjs';
import { lit, psql, psqlJson } from './lib.mjs';
import { assertTestLease } from './lock.mjs';

export async function withPartialCollectionFixture(options, run) {
  const {context,lease} = options;
  const db=context.test;
  // The private tenant holds all original and reversal postings after the run.
  let reconcile = '';
  const closingSql = org => `SET LOCAL lock_timeout='30s'; SET LOCAL statement_timeout='45s';
    -- Match record_invoice_collection_v5's lock order and wait for any uncommitted payment.
    SELECT id FROM public.invoices WHERE organization_id=${lit(org)} ORDER BY id FOR UPDATE;
    SELECT id FROM public.organizations WHERE id=${lit(org)} AND is_demo AND slug=${lit('ci-finance-'+org)} FOR UPDATE;
    ${reconcile}
    DO $verify$ BEGIN
      IF EXISTS(SELECT FROM public.invoice_payment_collections WHERE organization_id=${lit(org)} AND status='ACTIVE')
        OR EXISTS(SELECT l.account_id FROM public.income_expenses e JOIN public.income_expense_postings p ON p.voucher_id=e.id
          JOIN public.income_expense_posting_lines l ON l.posting_id=p.id WHERE e.organization_id=${lit(org)}
          AND e.payment_collection_id IS NOT NULL GROUP BY l.account_id HAVING sum(l.signed_amount)<>0)
      THEN RAISE EXCEPTION 'Unreconciled partial collection in the private TEST organization'; END IF;
    END $verify$;`;
  return withAccountingBrowserFixture(options,async actors=>{
    const org=actors.FLEET_CI_ACCOUNTING_ORG, building=actors.FLEET_CI_ACCOUNTING_BUILDING;
    const owner=actors.FLEET_USER_ID_CHUNHA, marker='E2E-keypad-'+org;
    const session=await signInTest(context,actors.FLEET_EMAIL_CHUNHA,actors.FLEET_PASS_CHUNHA);
    const {sub,role,aal}=JSON.parse(Buffer.from(session.access_token.split('.')[1],'base64url').toString());
    assert.equal(sub,owner);assert.equal(role,'authenticated');
    const assumeOwner=`SET LOCAL ROLE authenticated;
      SELECT set_config('request.jwt.claims',${lit(JSON.stringify({sub,role,aal}))},true);`;
    const [room]=psqlJson(db,`SELECT id,name FROM public.rooms WHERE organization_id=${lit(org)}
      AND building_id=${lit(building)} AND description='E2E-accounting-'||id ORDER BY id LIMIT 1`);
    const [customer]=psqlJson(db,`SELECT id FROM public.customers WHERE organization_id=${lit(org)}
      AND user_id=${lit(owner)} AND full_name='E2E-customer-'||id ORDER BY id LIMIT 1`);
    assert.ok(room && customer,'Expected private accounting room and customer');
    const ownedInvoice=`SELECT i.id,i.billing_month FROM public.invoices i JOIN public.contracts c ON c.id=i.contract_id
      WHERE c.organization_id=${lit(org)} AND i.organization_id=c.organization_id AND c.room_id=${lit(room.id)}
      AND c.notes=${lit(marker)} AND i.notes=${lit(marker)}`;
    reconcile=`${assumeOwner}
      DO $close$ DECLARE receipt record; BEGIN
        FOR receipt IN SELECT col.id FROM public.invoice_payment_collections col JOIN (${ownedInvoice}) i ON i.id=col.invoice_id
          WHERE col.organization_id=${lit(org)} AND col.status='ACTIVE' ORDER BY col.created_at DESC,col.id DESC LOOP
          PERFORM public.reverse_invoice_collection_v5(receipt.id,public.org_today_v1(${lit(org)}::uuid),
            'E2E hoàn tác khoản thu thử','e2e-keypad-reverse-'||receipt.id);
        END LOOP; END $close$; RESET ROLE; SELECT set_config('request.jwt.claims','{}',true);`;
    await assertTestLease(lease,db);
    psql(db,`BEGIN; SET LOCAL lock_timeout='10s'; SET LOCAL statement_timeout='30s'; ${assumeOwner}
      DO $seed$ DECLARE first_day date; last_day date; BEGIN
      first_day:=date_trunc('month',public.org_today_v1(${lit(org)}::uuid))::date;
      last_day:=(first_day+interval '1 month - 1 day')::date;
      PERFORM public.create_contract_v2(jsonb_build_object(
        'contract',jsonb_build_object('room_id',${lit(room.id)}::text,'signed_date',first_day,'start_date',first_day,
          'end_date',(first_day+interval '1 year - 1 day')::date,'start_billing_date',first_day,'end_billing_date',last_day,
          'rent_price',5239000,'total_deposit',0,'payment_cycle','MONTHLY','notes',${lit(marker)}),
        'customers',jsonb_build_array(jsonb_build_object('customer_id',${lit(customer.id)}::text,'is_representative',true)),
        'services','[]'::jsonb,'deposit_receipts','[]'::jsonb,'existing_deposit_voucher_ids','[]'::jsonb,
        'first_invoice',jsonb_build_object('issue_date',first_day,'due_date',last_day,'notes',${lit(marker)},'discount_amount',0,
          'items',jsonb_build_array(jsonb_build_object('type','RENT','accounting_class','REVENUE','quantity',1,
            'unit_price',5239000,'description','E2E thu tiền hai lần','from_date',first_day,'to_date',last_day)))),
        ${lit(marker)});
      END $seed$; COMMIT;`);
    const invoices=psqlJson(db,ownedInvoice);
    assert.equal(invoices.length,1,'Expected the single invoice of the signed TEST contract');
    await run({...actors,FLEET_KEYPAD_INVOICE:JSON.stringify({id:invoices[0].id,month:invoices[0].billing_month,
      org,building,room:room.name,marker})});
  },closingSql);
}
