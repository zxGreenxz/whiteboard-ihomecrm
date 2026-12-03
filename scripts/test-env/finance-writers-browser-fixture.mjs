import assert from 'node:assert/strict';
import { withContractFinanceOrganization } from './financial-contract-organization.mjs';
import { signInTest } from '../test-voucher-detail-read-authz.mjs';
import { lit, psqlJson } from './lib.mjs';
import { assertTestLease } from './lock.mjs';

export async function withFinanceWritersBrowserFixture({context,lease}, run) {
  let orgId, bookId, ownerId, knowerId, claims;
  const closingSql = org => {
    // If browser preparation never completed it could not have written a voucher.
    const verify = `DO $verify$ BEGIN
      IF EXISTS(SELECT FROM public.income_expenses v WHERE v.organization_id=${lit(org)}
          AND (v.name IS NULL OR v.name NOT LIKE '[E2E-WS] %' OR v.approval_status IS DISTINCT FROM 'CANCELLED'))
        OR EXISTS(SELECT p.voucher_id, l.account_id FROM public.income_expense_postings p
          JOIN public.income_expense_posting_lines l ON l.posting_id=p.id
          WHERE p.organization_id=${lit(org)} GROUP BY p.voucher_id,l.account_id HAVING sum(l.signed_amount)<>0)
      THEN RAISE EXCEPTION 'Unreconciled finance writers TEST fixture'; END IF;
    END $verify$;`;
    if (!claims) return verify;
    assert.equal(org,orgId);
    return `SET LOCAL lock_timeout='30s'; SET LOCAL statement_timeout='45s';
      SELECT id FROM public.income_expenses WHERE organization_id=${lit(org)} ORDER BY id FOR UPDATE;
      SELECT id FROM public.organizations WHERE id=${lit(org)} AND is_demo AND slug=${lit('ci-finance-'+org)} FOR UPDATE;
      SET LOCAL ROLE authenticated;
      SELECT set_config('request.jwt.claims',${lit(JSON.stringify(claims))},true);
      DO $close$ DECLARE v record; BEGIN
        FOR v IN SELECT id,name,account_id,approval_status,posting_status,user_id FROM public.income_expenses
          WHERE organization_id=${lit(org)} ORDER BY id LOOP
          IF v.name IS NULL OR v.name NOT LIKE '[E2E-WS] %' OR v.user_id IS NULL OR v.user_id NOT IN (${lit(ownerId)},${lit(knowerId)})
            OR (v.account_id IS NOT NULL AND v.account_id<>${lit(bookId)}) THEN
            RAISE EXCEPTION 'Unexpected voucher in the private finance writers TEST tenant'; END IF;
          IF v.posting_status='POSTED' THEN
            PERFORM public.reverse_posted_income_expense_v2(v.id,v.account_id,public.org_today_v1(${lit(org)}::uuid),
              'Đóng phiếu thử quyền ghi sổ','e2e-writers-reverse-'||v.id);
          END IF;
          IF v.approval_status IS DISTINCT FROM 'CANCELLED' THEN
            PERFORM public.ie_compat_cancel_v2(ARRAY[v.id],'Đóng phiếu thử quyền ghi sổ');
          END IF;
        END LOOP;
      END $close$;
      RESET ROLE;
      ${verify}`;
  };

  return withContractFinanceOrganization({context,lease}, async actors => {
    orgId = actors.FLEET_CI_FINANCE_ORG_ID;
    bookId = actors.FLEET_CI_FINANCE_CASHBOOK;
    ownerId = actors.FLEET_USER_ID_CHUNHA;
    knowerId = actors.FLEET_USER_ID_DEPOSIT_MAKER;
    await assertTestLease(lease,context.test);
    const bindings = psqlJson(context.test,`SELECT m.user_id,b.possession_kind FROM public.organization_memberships m
      JOIN public.cashbook_possession_bindings b ON b.membership_id=m.id AND b.organization_id=m.organization_id
      WHERE m.organization_id=${lit(orgId)} AND m.status='ACTIVE' AND b.cashbook_id=${lit(bookId)}
        AND b.valid_from<=now() AND (b.valid_to IS NULL OR b.valid_to>now()) ORDER BY b.possession_kind`);
    assert.deepEqual(bindings,[{user_id:ownerId,possession_kind:'CUSTODIAN'},{user_id:knowerId,possession_kind:'KNOWER'}]);
    const session = await signInTest(context,actors.FLEET_EMAIL_CHUNHA,actors.FLEET_PASS_CHUNHA);
    const {sub,role,aal} = JSON.parse(Buffer.from(session.access_token.split('.')[1],'base64url').toString());
    assert.equal(sub,ownerId);
    assert.equal(role,'authenticated');
    claims = {sub,role,aal};
    await run({...actors,FLEET_EMAIL_QUANLY:actors.FLEET_EMAIL_DEPOSIT_MAKER,
      FLEET_PASS_QUANLY:actors.FLEET_PASS_DEPOSIT_MAKER,FLEET_USER_ID_QUANLY:knowerId});
  },{collection:true,allowReverse:true,closingSql});
}
