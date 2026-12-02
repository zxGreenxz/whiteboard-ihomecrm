import assert from 'node:assert/strict';
import { signInTest } from '../test-voucher-detail-read-authz.mjs';
import { withContractFinanceOrganization } from './financial-contract-organization.mjs';
import { lit, psql } from './lib.mjs';
import { assertTestLease } from './lock.mjs';

export async function withVoucherEvidenceBrowserFixture(options, run) {
  return withContractFinanceOrganization(options, async actors => {
    const {context, lease} = options;
    const org = actors.FLEET_CI_FINANCE_ORG_ID;
    const owner = actors.FLEET_USER_ID_CHUNHA;
    const building = actors.FLEET_CI_ACCOUNTING_BUILDING;
    const book = actors.FLEET_CI_FINANCE_CASHBOOK;
    const name = '[E2E-CT] ' + org;
    const session = await signInTest(context, actors.FLEET_EMAIL_CHUNHA, actors.FLEET_PASS_CHUNHA);
    const {sub, role, aal} = JSON.parse(Buffer.from(session.access_token.split('.')[1], 'base64url').toString());
    assert.equal(sub, owner);
    assert.equal(role, 'authenticated');
    const begin = `BEGIN; SET LOCAL lock_timeout='10s'; SET LOCAL statement_timeout='30s';
      SELECT pg_advisory_xact_lock(hashtextextended(${lit(org)},0));
      SET LOCAL ROLE authenticated;
      SELECT set_config('request.jwt.claims',${lit(JSON.stringify({sub,role,aal}))},true);`;
    const scope = `organization_id=${lit(org)} AND building_id=${lit(building)}
      AND account_id=${lit(book)} AND user_id=${lit(owner)} AND name=${lit(name)}`;
    try {
      await assertTestLease(lease,context.test);
      // Creation and reversal commit together. A lost reply cannot leave the seed posted.
      psql(context.test,`${begin}
        DO $seed$ DECLARE category uuid; voucher uuid; BEGIN
          SELECT id INTO STRICT category FROM public.income_expense_types WHERE organization_id=${lit(org)}
            AND type='income' AND is_default AND NOT is_deposit;
          PERFORM public.ie_compat_insert_v2(jsonb_build_object('user_id',${lit(owner)}::text,'creator_name','E2E Fleet',
            'type','INCOME','name',${lit(name)},'organization_id',${lit(org)}::text,'building_id',${lit(building)}::text,
            'account_id',${lit(book)}::text,'attachments','[]'::jsonb,'repeat_cycle','NONE','repeat_infinity',false,
            'repeat_count',0,'repeat_auto_approve',true,'repeat_remaining',0,'voucher_date',current_date),
            jsonb_build_array(jsonb_build_object('income_expense_type_id',category,'accounting_class','PNL',
              'description','E2E ảnh chứng từ','quantity',1,'unit_price',33000)));
          SELECT id INTO STRICT voucher FROM public.income_expenses WHERE ${scope} AND approval_status='APPROVED' AND posting_status='POSTED';
          PERFORM public.reverse_posted_income_expense_v2(voucher,${lit(book)}::uuid,current_date,'E2E chuẩn bị thu lại',
            ${lit('e2e-prepare-'+org)});
        END $seed$; COMMIT;`);
      await run({...actors,FLEET_EVIDENCE_VOUCHER_NAME:name});
    } finally {
      // The same marker is known even when the browser never received the voucher ID.
      await assertTestLease(lease,context.test);
      psql(context.test,`${begin}
        DO $close$ DECLARE v record; BEGIN
          IF NOT EXISTS(SELECT FROM public.income_expenses WHERE ${scope}) THEN RETURN; END IF;
          SELECT id,approval_status,posting_status INTO STRICT v FROM public.income_expenses WHERE ${scope};
          IF v.posting_status='POSTED' THEN
            PERFORM public.reverse_posted_income_expense_v2(v.id,${lit(book)}::uuid,current_date,'E2E thu hồi phiếu',
              ${lit('e2e-cleanup-'+org)});
          END IF;
          IF v.approval_status<>'CANCELLED' THEN
            PERFORM public.ie_compat_cancel_v2(ARRAY[v.id],'E2E đóng phiếu thử');
          END IF;
        END $close$; COMMIT;`);
    }
  },{collection:true,reverseVoucher:true});
}
