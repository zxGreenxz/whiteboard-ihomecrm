import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lit, psql, psqlJson } from './lib.mjs';
import { withDemoBrowserActors } from './ci-browser-actors.mjs';
import { assertTestLease, markTestCleanupRequired, withTestCleanup } from './lock.mjs';
import { METER_TEST_REF } from './meter-capture-fixture.mjs';

// Historical canonical deposits require a maker assigned to the building by an owner.
// Give the two disposable users only this new TEST tenant. Keep signed accounting evidence
// in the closed tenant after the run, and retire the credentials and their memberships.
export async function withContractFinanceOrganization({context,lease},run,{collection=false,reverseVoucher=false,allowReverse=reverseVoucher,closingSql,virtualBuilding=false}={}) {
  if (virtualBuilding) assert.ok(!collection && !reverseVoucher && !allowReverse && !closingSql);
  assert.equal(context.cred.testRef,METER_TEST_REF);
  assert.equal(context.url,'https://'+METER_TEST_REF+'.supabase.co');
  const org=randomUUID(), building=randomUUID(), cashbook=randomUUID();
  const marker='ci-finance-'+org, sqlOrg=lit(org), tag=lit(marker);
  return withDemoBrowserActors(context,lease,async actors=>{
    const owner=actors.FLEET_USER_ID_CHUNHA, maker=actors.FLEET_USER_ID_DEPOSIT_MAKER;
    const member=randomUUID(), makerMember=randomUUID(), role=randomUUID();
    const {test}=context;
    const buildingScope=`(SELECT id FROM public.authorization_scopes WHERE organization_id=${sqlOrg}
      AND scope_type='BUILDING' AND building_id=${lit(building)})`;
    const bookScope=lit(randomUUID()), organizationScope=lit(randomUUID());
    const personalBook=lit(randomUUID()), personalScope=lit(randomUUID());
    const reporting=['reports_finance.profit_distribution','shareholder_profit.view_building_totals'];
    const actorAccess=virtualBuilding ? [
      [member,['buildings.view','rooms.view','categories.view','income_expenses.view','cashbooks.view']],
    ] : [
      [member,['buildings.view','rooms.view','categories.view','customers.view','contracts.view','contracts.create','contracts.edit',
        'contracts.terminate','deposits.view','deposits.create','income_expenses.view','income_expenses.create',
        'income_expenses.cancel','income_expenses.approve','invoices.view','invoices.create','invoices.edit',
        'cashbooks.view','thu_tien.collect',...(allowReverse?['income_expenses.reverse']:[]),
        ...(collection?['invoices.record_payment','thu_tien.undo','thu_tien.view',...reporting]:[])]],
      [makerMember,['buildings.view','rooms.view','categories.view','income_expenses.view','income_expenses.create','cashbooks.view']],
    ];
    const permissions=actorAccess.flatMap(([membership,keys])=>keys.map(key=>{
      const grant=lit(randomUUID());
      const orgOnly=key==='categories.view'||reporting.includes(key);
      const books=collection && membership===member?[bookScope,personalScope]:[bookScope];
      const scopes=orgOnly?[organizationScope]:key==='cashbooks.view'?books:['thu_tien.collect','thu_tien.undo'].includes(key)?[buildingScope,...books]:[buildingScope];
      return `INSERT INTO public.member_permission_overrides(id,organization_id,membership_id,permission_key,effect,reason,scope_mode)
        VALUES(${grant},${sqlOrg},${lit(membership)},${lit(key)},'ALLOW',${tag},${lit(orgOnly?'ORGANIZATION':'SCOPED')});
        INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id) VALUES
        ${scopes.map(scope=>'('+sqlOrg+','+grant+','+scope+')').join(',')};`;
    })).join('\n');
    const record=Symbol(marker);
    await assertTestLease(lease,test);
    markTestCleanupRequired(lease,test,record,()=>({
      kind:'contract-finance-org',project:METER_TEST_REF,organizationId:org,buildingId:building,
      cashbookId:cashbook,ownerId:owner,makerId:maker,
    }));
    try {
      psql(test,`BEGIN;
        DO $users$ BEGIN
          IF (SELECT count(*) FROM auth.users WHERE (id=${lit(owner)} AND email=${lit(actors.FLEET_EMAIL_CHUNHA)})
              OR (id=${lit(maker)} AND email=${lit(actors.FLEET_EMAIL_DEPOSIT_MAKER)}))<>2
            OR EXISTS(SELECT FROM public.organization_memberships WHERE user_id IN(${lit(owner)},${lit(maker)}))
          THEN RAISE EXCEPTION 'Expected two new unassigned TEST identities'; END IF;
        END $users$;
        INSERT INTO public.organizations(id,slug,name,is_demo,created_by) VALUES(${sqlOrg},${tag},${tag},true,${lit(owner)});
        INSERT INTO public.organization_memberships(id,organization_id,user_id,member_type,status,valid_from)
          VALUES(${lit(member)},${sqlOrg},${lit(owner)},'OWNER','ACTIVE',now()),
                (${lit(makerMember)},${sqlOrg},${lit(maker)},'STAFF','ACTIVE',now());
        INSERT INTO public.buildings(id,organization_id,user_id,name,code,province,district,ward,description,is_virtual)
          VALUES(${lit(building)},${sqlOrg},${lit(owner)},${virtualBuilding ? lit('Chung (Demo)') : tag},${tag},
            'TEST','TEST','TEST',${tag},${virtualBuilding ? 'TRUE' : 'DEFAULT'});
        ${virtualBuilding ? '' : `
        INSERT INTO public.roles(id,organization_id,user_id,name,description,permissions)
          VALUES(${lit(role)},${sqlOrg},${lit(owner)},${tag},${tag},'{"income_expenses":{"create":true}}');
        INSERT INTO public.staff_assignments(organization_id,user_id,staff_id,building_id,role_id)
          VALUES(${sqlOrg},${lit(owner)},${lit(maker)},${lit(building)},${lit(role)});`}
        INSERT INTO public.accounts(id,organization_id,user_id,name,code,description,initial_amount,is_virtual,is_default,initial_date)
          VALUES(${lit(cashbook)},${sqlOrg},${lit(owner)},${tag},${tag},${tag},0,false,false,current_date);
        INSERT INTO public.authorization_scopes(id,organization_id,scope_type,cashbook_id) VALUES(${bookScope},${sqlOrg},'CASHBOOK',${lit(cashbook)});
        INSERT INTO public.authorization_scopes(id,organization_id,scope_type) VALUES(${organizationScope},${sqlOrg},'ORGANIZATION');
        ${collection ? `INSERT INTO public.accounts(id,organization_id,user_id,name,code,description,initial_amount,is_virtual,is_default,initial_date)
          VALUES(${personalBook},${sqlOrg},${lit(owner)},'TM '||${tag},'TM-'||${tag},${tag},0,false,false,current_date);
          INSERT INTO public.authorization_scopes(id,organization_id,scope_type,cashbook_id)
            VALUES(${personalScope},${sqlOrg},'CASHBOOK',${personalBook});
          INSERT INTO public.cashbook_possession_bindings(organization_id,membership_id,cashbook_id,possession_kind,reason)
            VALUES(${sqlOrg},${lit(member)},${personalBook},'CUSTODIAN',${tag});
          INSERT INTO app_private.personal_cash_books(organization_id,membership_id,account_id,created_by)
            VALUES(${sqlOrg},${lit(member)},${personalBook},${lit(owner)});
          INSERT INTO public.income_expense_types(organization_id,user_id,name,type,is_deposit,is_default)
            VALUES(${sqlOrg},${lit(owner)},'Thu tiền hóa đơn','income',false,true),
              (${sqlOrg},${lit(owner)},'Tiền khách trả thừa','income',false,false);
          UPDATE public.buildings SET default_account_id_tt=${lit(cashbook)} WHERE id=${lit(building)} AND organization_id=${sqlOrg};` : ''}
        ${permissions}
        ${virtualBuilding ? '' : `
        INSERT INTO public.cashbook_possession_bindings(organization_id,membership_id,cashbook_id,possession_kind,reason)
          VALUES(${sqlOrg},${lit(member)},${lit(cashbook)},'CUSTODIAN',${tag}),
                (${sqlOrg},${lit(makerMember)},${lit(cashbook)},'KNOWER',${tag});
        INSERT INTO public.customers(id,organization_id,user_id,full_name,phone,notes)
          VALUES(${lit(randomUUID())},${sqlOrg},${lit(owner)},${tag},'0000000000',${tag});
        INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type,is_deposit)
          VALUES(${lit(randomUUID())},${sqlOrg},${lit(owner)},${tag},'income',true);`}
        COMMIT;`);
      if (allowReverse) {
        psql(test,`BEGIN; DO $preflight$ BEGIN
          IF (SELECT allowed FROM app_private.authorize_tenant_action_v3(
            ${lit(owner)},${sqlOrg},'income_expenses.reverse',${lit(building)},NULL)) IS DISTINCT FROM TRUE
            OR NOT EXISTS(SELECT FROM public.cashbook_possession_bindings WHERE organization_id=${sqlOrg}
              AND membership_id=${lit(member)} AND cashbook_id=${lit(cashbook)} AND possession_kind='CUSTODIAN')
          THEN RAISE EXCEPTION 'The TEST receipt must be reversible before it is created'; END IF;
          END $preflight$; ROLLBACK;`);
      }
      await run({...actors,FLEET_CI_FINANCE_ORG_ID:org,FLEET_CI_FINANCE_CASHBOOK:cashbook,
        ...(collection||virtualBuilding?{FLEET_CI_ACCOUNTING_BUILDING:building}:{})});
    } finally {
      await withTestCleanup(lease,test,async cleanup=>{
        await assertTestLease(cleanup,test);
        const existing=psqlJson(test,`SELECT slug,is_demo,created_by FROM public.organizations WHERE id=${sqlOrg}`);
        if (!existing.length) return;
        assert.deepEqual(existing,[{slug:marker,is_demo:true,created_by:owner}]);
        if (virtualBuilding) {
          const [state]=psqlJson(test,`SELECT EXISTS(SELECT FROM public.buildings WHERE id=${lit(building)}
            AND organization_id=${sqlOrg} AND is_virtual AND user_id=${lit(owner)} AND description=${tag}) AS owned,
            EXISTS(SELECT FROM public.income_expenses WHERE organization_id=${sqlOrg}) AS written`);
          assert.deepEqual(state, {owned:true,written:false}, 'Unexpected change in TEST filter fixture');
        }
        if (reverseVoucher) {
          const [state]=psqlJson(test,`SELECT
            (SELECT count(*)::int FROM public.income_expenses WHERE organization_id=${sqlOrg}) AS receipts,
            NOT EXISTS(SELECT FROM public.income_expenses WHERE organization_id=${sqlOrg}
              AND (name IS DISTINCT FROM ${lit('[E2E-CT] '+org)} OR approval_status IS DISTINCT FROM 'CANCELLED'
                OR posting_status IS NOT DISTINCT FROM 'POSTED')) AS closed,
            NOT EXISTS(SELECT l.account_id FROM public.income_expenses e
              JOIN public.income_expense_postings p ON p.voucher_id=e.id
              JOIN public.income_expense_posting_lines l ON l.posting_id=p.id
              WHERE e.organization_id=${sqlOrg} GROUP BY e.id,l.account_id HAVING sum(l.signed_amount)<>0) AS balanced`);
          assert.ok(state.receipts<=1 && state.closed && state.balanced,
            'Unreconciled TEST voucher; retain the organization and recovery record');
        }
        psql(test,`BEGIN;
          ${closingSql?.(org) ?? ''}
          DELETE FROM public.staff_assignments WHERE organization_id=${sqlOrg} AND building_id=${lit(building)} AND staff_id=${lit(maker)} AND role_id=${lit(role)};
          UPDATE public.organizations SET status='CLOSED' WHERE id=${sqlOrg} AND is_demo AND slug=${tag} AND created_by=${lit(owner)};
          COMMIT;`);
        assert.deepEqual(psqlJson(test,`SELECT status FROM public.organizations WHERE id=${sqlOrg}`),[{status:'CLOSED'}]);
      },record);
    }
  },{contractOrganization:org});
}
