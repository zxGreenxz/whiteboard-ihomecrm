import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { withContractFinanceOrganization } from './financial-contract-organization.mjs';
import { assertTestLease } from './lock.mjs';
import { lit, psql, psqlJson } from './lib.mjs';

// The base tenant has one building assigned to a temporary maker and an owner.
// Add ordinary-only, view-only and scoped receipt access at three unassigned buildings.
export function seedDepositBuildingScope(test, org, owner, maker, book) {
  const [base] = psqlJson(test, `SELECT b.id, b.name, a.name AS book_name, t.id AS deposit_type, t.name AS deposit_name
    FROM public.organizations o JOIN public.buildings b ON b.organization_id=o.id
    JOIN public.accounts a ON a.organization_id=o.id AND a.id=${lit(book)}
    JOIN public.income_expense_types t ON t.organization_id=o.id AND t.is_deposit
    WHERE o.id=${lit(org)} AND o.is_demo AND o.slug=${lit('ci-finance-'+org)} AND o.created_by=${lit(owner)}
      AND b.user_id=o.created_by AND NOT b.is_virtual`);
  assert.ok(base?.id, 'Private finance tenant, deposit type and cashbook required');
  const outside = randomUUID(), viewOnly = randomUUID(), granted = randomUUID(), ordinaryType = randomUUID();
  const rooms = [base.id, outside, viewOnly, granted].map(building => ({ building, id: randomUUID() }));
  const tag = 'E2E-scope-' + org;
  psql(test, `DO $seed$ DECLARE member uuid; permitted uuid; scope uuid; BEGIN
    SELECT id INTO STRICT member FROM public.organization_memberships
      WHERE organization_id=${lit(org)} AND user_id=${lit(maker)} AND member_type='STAFF' AND status='ACTIVE';
    INSERT INTO public.buildings(id,organization_id,user_id,name,code,province,district,ward) VALUES
      (${lit(outside)},${lit(org)},${lit(owner)},'Finance '||${lit(org)},${lit(outside)},'TEST','TEST','TEST'),
      (${lit(viewOnly)},${lit(org)},${lit(owner)},'View '||${lit(org)},${lit(viewOnly)},'TEST','TEST','TEST'),
      (${lit(granted)},${lit(org)},${lit(owner)},'Grant '||${lit(org)},${lit(granted)},'TEST','TEST','TEST');
    INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount,status) VALUES
      ${rooms.map(r=>`(${lit(r.id)},${lit(org)},${lit(r.building)},${lit('Room '+r.id)},1000000,150000,'AVAILABLE')`).join(',')};
    INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type,is_deposit)
      VALUES(${lit(ordinaryType)},${lit(org)},${lit(owner)},${lit('Thu thường '+org)},'income',false);
    UPDATE public.roles SET permissions=jsonb_set(permissions,'{income_expenses,all_buildings}','true')
      WHERE organization_id=${lit(org)} AND id IN (SELECT role_id FROM public.staff_assignments
        WHERE organization_id=${lit(org)} AND staff_id=${lit(maker)} AND building_id=${lit(base.id)});
    SELECT id INTO STRICT scope FROM public.authorization_scopes WHERE organization_id=${lit(org)} AND scope_type='ORGANIZATION';
    INSERT INTO public.member_permission_overrides(organization_id,membership_id,permission_key,effect,reason,scope_mode)
      VALUES(${lit(org)},member,'income_expenses.all_buildings','ALLOW',${lit(tag)},'ORGANIZATION') RETURNING id INTO permitted;
    INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id) VALUES(${lit(org)},permitted,scope);
    INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id)
      SELECT g.organization_id,g.id,s.id FROM public.member_permission_overrides g JOIN public.authorization_scopes s ON s.organization_id=g.organization_id
      WHERE g.membership_id=member AND g.effect='ALLOW' AND s.scope_type='BUILDING'
        AND ((s.building_id=${lit(outside)} AND g.permission_key IN ('income_expenses.view','income_expenses.create'))
          OR (s.building_id=${lit(viewOnly)} AND g.permission_key IN ('buildings.view','rooms.view','income_expenses.view'))
          OR (s.building_id=${lit(granted)} AND g.permission_key IN ('buildings.view','rooms.view','income_expenses.view','income_expenses.create')));
    IF EXISTS (SELECT FROM public.staff_assignments WHERE organization_id=${lit(org)} AND staff_id=${lit(maker)}
        AND (building_id=${lit(granted)} OR building_id IS NULL))
      OR (SELECT count(DISTINCT g.permission_key) FROM public.member_permission_overrides g
        JOIN public.member_override_scopes ms ON ms.organization_id=g.organization_id AND ms.override_id=g.id
        JOIN public.authorization_scopes s ON s.organization_id=ms.organization_id AND s.id=ms.scope_id
        WHERE g.organization_id=${lit(org)} AND g.membership_id=member AND g.effect='ALLOW'
          AND g.permission_key IN ('buildings.view','income_expenses.create') AND s.building_id=${lit(granted)}) <> 2
    THEN RAISE EXCEPTION 'Expected building-scoped view and create grants without a direct or global assignment'; END IF;
    -- The legacy all-buildings assignment can otherwise grant create even when V3 defaults to deny.
    SELECT id INTO STRICT scope FROM public.authorization_scopes
      WHERE organization_id=${lit(org)} AND scope_type='BUILDING' AND building_id=${lit(viewOnly)};
    INSERT INTO public.member_permission_overrides(organization_id,membership_id,permission_key,effect,reason,scope_mode)
      VALUES(${lit(org)},member,'income_expenses.create','DENY',${lit(tag)},'SCOPED') RETURNING id INTO permitted;
    INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id) VALUES(${lit(org)},permitted,scope);
  END $seed$;`);
  psql(test,`BEGIN;
    SELECT set_config('request.jwt.claim.sub',${lit(maker)},true);
    SET LOCAL ROLE authenticated;
    DO $scope$ BEGIN
      IF EXISTS (SELECT FROM (VALUES (${lit(base.id)}::uuid,true,true,true),(${lit(outside)}::uuid,false,true,false),
          (${lit(viewOnly)}::uuid,true,false,false),(${lit(granted)}::uuid,true,true,true)) expected(id,can_view,can_create,can_deposit)
        LEFT JOIN public.ie_form_buildings() b ON b.id=expected.id
        WHERE b.managed IS DISTINCT FROM expected.can_view OR
          public.can_ie_all_buildings('create',expected.id) IS DISTINCT FROM expected.can_create OR
          public.can_create_deposit_income_v1(${lit(org)},expected.id,${lit(book)}) IS DISTINCT FROM expected.can_deposit)
      THEN RAISE EXCEPTION 'Deposit fixture permissions do not match the four building scopes'; END IF;
    END $scope$; ROLLBACK;`);
  return { org, maker, book, bookName: base.book_name, deposit: base.deposit_name, ordinary: 'Thu thường '+org,
    rooms: rooms.map((r,index)=>({ ...r, buildingName: [base.name,'Finance '+org,'View '+org,'Grant '+org][index], name:'Room '+r.id })) };
}

export async function withDepositBuildingScopeFixture(options, run) {
  let fixture;
  return withContractFinanceOrganization(options, async actors => {
    const { context, lease } = options;
    await assertTestLease(lease, context.test);
    fixture = seedDepositBuildingScope(context.test, actors.FLEET_CI_FINANCE_ORG_ID, actors.FLEET_USER_ID_CHUNHA,
      actors.FLEET_USER_ID_DEPOSIT_MAKER, actors.FLEET_CI_FINANCE_CASHBOOK);
    await run({ ...actors, FLEET_EMAIL_QUANLY:actors.FLEET_EMAIL_DEPOSIT_MAKER, FLEET_PASS_QUANLY:actors.FLEET_PASS_DEPOSIT_MAKER,
      FLEET_DEPOSIT_BUILDING_SCOPE:JSON.stringify(fixture) });
    assertDepositBuildingReceipts(context.test, fixture);
    await assertTestLease(lease, context.test);
    const invoiceTest = await readFile(new URL('../tests/test-invoice-deposit-receipt-access.sql', import.meta.url), 'utf8');
    const scope = { org: fixture.org, owner: actors.FLEET_USER_ID_CHUNHA,
      building: actors.FLEET_CI_ACCOUNTING_BUILDING, book: fixture.book };
    assert.equal(scope.building, fixture.rooms[0].building);
    psql(context.test, `BEGIN;
      SET LOCAL statement_timeout='60s';
      SELECT set_config('test_env.deposit_invoice_fixture',${lit(JSON.stringify(scope))},true);
      ${invoiceTest}
      ROLLBACK;`, { timeoutMs: 90_000 });
    console.log('Đã đối soát thu tiền phòng và thu cọc hóa đơn trong giao dịch hoàn tác của tổ chức thử riêng.');
  }, { collection: true, closingSql(org) {
    if (!fixture) return '';
    assert.equal(fixture.org,org);
    return closeDepositBuildingScopeSql(fixture);
  } });
}

export function assertDepositBuildingReceipts(test, fixture) {
  const rows = psqlJson(test, `SELECT v.room_id,v.total_amount::integer AS amount,r.status AS room_state,
      t.is_deposit FROM public.income_expenses v
    LEFT JOIN public.rooms r ON r.id=v.room_id AND r.organization_id=v.organization_id
    LEFT JOIN public.income_expense_items i ON i.income_expense_id=v.id AND i.organization_id=v.organization_id
    LEFT JOIN public.income_expense_types t ON t.id=i.income_expense_type_id AND t.organization_id=v.organization_id
    WHERE v.organization_id=${lit(fixture.org)} ORDER BY v.total_amount`);
  assert.deepEqual(rows,[{room_id:fixture.rooms[1].id,amount:100000,room_state:'AVAILABLE',is_deposit:false},
    {room_id:fixture.rooms[0].id,amount:150000,room_state:'RESERVED',is_deposit:true},
    {room_id:fixture.rooms[3].id,amount:175000,room_state:'RESERVED',is_deposit:true}],
    'Exactly one ordinary receipt and both permitted deposits, and zero denied receipts');
}

export function closeDepositBuildingScopeSql(fixture) {
  const { org } = fixture;
  const ownerCheck=`organization_id=${lit(org)} AND user_id=${lit(fixture.maker)} AND type='INCOME' AND account_id=${lit(fixture.book)}
    AND (building_id,room_id,name,total_amount) IN (
      (${lit(fixture.rooms[0].building)},${lit(fixture.rooms[0].id)},${lit('Cọc '+org)},150000),
      (${lit(fixture.rooms[1].building)},${lit(fixture.rooms[1].id)},${lit('Thu thường '+org)},100000),
      (${lit(fixture.rooms[3].building)},${lit(fixture.rooms[3].id)},${lit('Cọc qua quyền '+org)},175000))`;
  return `DO $close$ DECLARE receipt record; BEGIN
    IF EXISTS (SELECT FROM public.income_expenses WHERE organization_id=${lit(org)} AND (${ownerCheck}) IS NOT TRUE) THEN
      RAISE EXCEPTION 'Unexpected private fixture receipt; retain its evidence'; END IF;
    PERFORM set_config('request.jwt.claim.sub',${lit(fixture.maker)},true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',${lit(fixture.maker)},'role','authenticated','aal','aal1')::text,true);
    SET LOCAL ROLE authenticated;
    FOR receipt IN SELECT id FROM public.income_expenses WHERE ${ownerCheck} AND approval_status<>'CANCELLED' LOOP
      PERFORM public.cancel_income_voucher_v1(receipt.id,'Đóng phiếu kiểm thử phạm vi'); END LOOP;
    RESET ROLE;
    IF EXISTS(SELECT FROM public.income_expenses WHERE organization_id=${lit(org)} AND approval_status<>'CANCELLED')
      OR EXISTS(SELECT FROM public.income_expenses v JOIN public.income_expense_postings p ON p.voucher_id=v.id
        JOIN public.income_expense_posting_lines l ON l.posting_id=p.id WHERE v.organization_id=${lit(org)}
        GROUP BY v.id,l.account_id HAVING sum(l.signed_amount)<>0)
      OR EXISTS(SELECT FROM public.rooms WHERE organization_id=${lit(org)} AND status IS DISTINCT FROM 'AVAILABLE') THEN
      RAISE EXCEPTION 'Unreconciled receipt or room in private fixture'; END IF;
  END $close$;`;
}
