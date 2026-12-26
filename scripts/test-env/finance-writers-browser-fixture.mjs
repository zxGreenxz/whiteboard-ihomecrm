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
          AND (v.type IS DISTINCT FROM 'INCOME' OR v.name IS NULL OR v.name NOT LIKE '[E2E-WS] %'
            OR v.approval_status IS DISTINCT FROM 'CANCELLED' OR v.posting_status='POSTED'))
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
      ${claims.map(actor=>`SELECT set_config('request.jwt.claims',${lit(JSON.stringify(actor))},true);
      DO $close$ DECLARE v record; BEGIN
        FOR v IN SELECT id,type,name,account_id,approval_status,approval_version,posting_version,user_id FROM public.income_expenses
          WHERE organization_id=${lit(org)} AND user_id=auth.uid() ORDER BY id LOOP
          IF v.type IS DISTINCT FROM 'INCOME' OR v.name IS NULL OR v.name NOT LIKE '[E2E-WS] %' OR v.user_id IS NULL OR v.user_id NOT IN (${lit(ownerId)},${lit(knowerId)})
            OR (v.account_id IS NOT NULL AND v.account_id<>${lit(bookId)}) THEN
            RAISE EXCEPTION 'Unexpected voucher in the private finance writers TEST tenant'; END IF;
          IF v.approval_status IS DISTINCT FROM 'CANCELLED' THEN
            PERFORM public.thu_chi_huy_v1(jsonb_build_object(
              'voucherId',v.id,'reason','Đóng phiếu thử quyền ghi sổ','idempotencyKey','e2e-writers-cancel-'||v.id,
              'expectedApprovalVersion',v.approval_version,'expectedPostingVersion',v.posting_version));
          END IF;
        END LOOP;
      END $close$;`).join('\n')}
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
    // Phiếu thu do chính người thu huỷ. Không dùng Hoàn tác và không cấp thêm quyền cho tài khoản TEST.
    async function loginClaims(key,expectedId) {
      const session = await signInTest(context,actors['FLEET_EMAIL_'+key],actors['FLEET_PASS_'+key]);
      const {sub,role,aal} = JSON.parse(Buffer.from(session.access_token.split('.')[1],'base64url').toString());
      assert.equal(sub,expectedId);
      assert.equal(role,'authenticated');
      return {sub,role,aal};
    }
    claims = [await loginClaims('DEPOSIT_MAKER',knowerId),await loginClaims('CHUNHA',ownerId)];
    await run({...actors,FLEET_EMAIL_QUANLY:actors.FLEET_EMAIL_DEPOSIT_MAKER,
      FLEET_PASS_QUANLY:actors.FLEET_PASS_DEPOSIT_MAKER,FLEET_USER_ID_QUANLY:knowerId});
  },{collection:true,allowReverse:true,closingSql});
}
