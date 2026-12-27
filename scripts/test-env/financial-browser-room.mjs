import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { request, signInTest } from '../test-voucher-detail-read-authz.mjs';
import { lit, psql, psqlJson } from './lib.mjs';
import { assertTestLease, markTestCleanupRequired, withTestCleanup } from './lock.mjs';
import { METER_DEMO_ORG, METER_TEST_REF as testRef } from './meter-capture-fixture.mjs';

import { withContractFinanceOrganization } from './financial-contract-organization.mjs';

const ieCreate = 'ie-create.spec.ts';
const depositScopes = new Map([
  [ieCreate, 'DEMO Toà B'],
  ['ie-income-auto-approve.spec.ts', 'DEMO Toà B'],
  ['ie-deposit-all-buildings.spec.ts', 'DEMO Toà D'],
]);
const revisionSpec = 'sua-phieu-dot-1.spec.ts';
export const financialRoomSpecs = new Set([
  ...depositScopes.keys(), revisionSpec, 'commission-voucher-per-section.spec.ts',
  'contract-create-linked-deposit.spec.ts', 'contract-create-then-commission.spec.ts',
]);

export function commissionNeedsReconciliation(roomId, organizationId) {
  const sqlRoom = lit(roomId), sqlOrg = lit(organizationId);
  const commissionInRoom = `(v.room_id=${sqlRoom} OR v.contract_id IN (SELECT id FROM public.contracts WHERE room_id=${sqlRoom}))
    AND (v.commission_kind IN ('broker','sale') OR v.system_source='contract.commission')`;
  return `EXISTS(SELECT FROM public.income_expenses v WHERE ${commissionInRoom}
    AND (v.organization_id IS DISTINCT FROM ${sqlOrg} OR (v.deleted_at IS NULL AND v.approval_status='APPROVED')))
    OR EXISTS(SELECT FROM public.income_expenses v JOIN public.income_expense_postings p ON p.voucher_id=v.id
      JOIN public.income_expense_posting_lines l ON l.posting_id=p.id WHERE ${commissionInRoom}
      GROUP BY v.id,l.account_id HAVING sum(l.signed_amount)<>0)`;
}

export async function withFinancialBrowserRoom(options, spec, run) {
  if (spec === 'contract-create-linked-deposit.spec.ts' || spec === 'contract-create-then-commission.spec.ts') {
    return withContractFinanceOrganization(options, variables => runRoom(
      {...options, env: {...options.env,...variables}}, spec, ids => run({...variables,...ids})
    ));
  }
  if (spec === ieCreate) {
    const {env} = options;
    assert.ok(env.FLEET_USER_ID_KETOAN && env.FLEET_USER_ID_KETOAN !== env.FLEET_USER_ID_CHUNHA);
    return runRoom({...options, env: {...env, FLEET_USER_ID_DEPOSIT_MAKER: env.FLEET_USER_ID_KETOAN,
      FLEET_EMAIL_DEPOSIT_MAKER: env.FLEET_EMAIL_KETOAN, FLEET_PASS_DEPOSIT_MAKER: env.FLEET_PASS_KETOAN}}, spec, run);
  }
  if (spec === 'ie-deposit-all-buildings.spec.ts') {
    const {env} = options;
    assert.ok(env.FLEET_USER_ID_QUANLY2);
    return runRoom({...options,env:{...env,FLEET_USER_ID_DEPOSIT_MAKER:env.FLEET_USER_ID_QUANLY2,
      FLEET_EMAIL_DEPOSIT_MAKER:env.FLEET_EMAIL_QUANLY2,FLEET_PASS_DEPOSIT_MAKER:env.FLEET_PASS_QUANLY2}},spec,run);
  }
  return runRoom(options, spec, run);
}

async function runRoom({ context, lease, env, directory }, spec, run) {
  const privateTenant = Boolean(env.FLEET_CI_FINANCE_ORG_ID);
  const demo = env.FLEET_CI_FINANCE_ORG_ID ?? METER_DEMO_ORG;
  assert.ok(financialRoomSpecs.has(spec));
  assert.equal(context.cred.testRef, testRef);
  assert.equal(context.url, 'https://' + testRef + '.supabase.co');
  const { test } = context;
  await assertTestLease(lease, test);
  const session = await signInTest(context, env.FLEET_EMAIL_CHUNHA, env.FLEET_PASS_CHUNHA);
  const actor = session.user.id;
  assert.equal(actor, env.FLEET_USER_ID_CHUNHA);
  const [scope] = psqlJson(test, `SELECT b.id, public.org_today_v1(b.organization_id)::text AS today
    FROM public.buildings b JOIN public.organizations o ON o.id=b.organization_id AND o.is_demo
    JOIN public.organization_memberships m ON m.organization_id=o.id
    WHERE o.id=${lit(demo)} AND m.user_id=${lit(actor)} AND m.member_type='OWNER' AND m.status='ACTIVE'
      AND b.deleted_at IS NULL AND NOT coalesce(b.is_virtual,false)
      ${depositScopes.has(spec) ? 'AND b.name='+lit(depositScopes.get(spec)) : ''} ORDER BY b.id LIMIT 1`);
  assert.ok(scope, 'The disposable owner needs a DEMO building on TEST');
  const room = randomUUID(), voucher = randomUUID(), marker = 'E2E-fin-' + room;
  const owner = Symbol(marker), writeState = { uncertain: false };
  const sqlRoom = lit(room), sqlOrg = lit(demo);
  const rpc = async (signal, name, args, signer = session) => {
    const result = await request({ ...context, signal, writeState }, signer.access_token, 'rpc/' + name, args);
    assert.ok(result.ok, name + ' returned HTTP ' + result.status);
    return result.json;
  };
  let ie;
  if (spec === ieCreate) {
    const options = psqlJson(test, `SELECT a.id AS cashbook, t.id AS category
      FROM public.accounts a JOIN public.income_expense_types t ON t.organization_id=a.organization_id
      WHERE a.organization_id=${sqlOrg} AND a.name='DEMO Quỹ tiền mặt' AND NOT a.is_virtual AND a.deleted_at IS NULL AND a.stopped_at IS NULL
        AND t.type='income' AND lower(t.name)='thu chi khác' AND NOT t.is_deposit AND NOT t.system_only AND NOT t.is_restricted
        AND t.archived_at IS NULL AND NOT t.manual_hidden AND NOT t.internal_transfer`);
    assert.equal(options.length, 1, 'Expected exactly one eligible TEST cashbook and ordinary income type');
    ie = {...options[0], directory: mkdtempSync(join(directory, 'ie-create-'))};
    writeFileSync(join(ie.directory, 'scope.json'), JSON.stringify({room, building: scope.id, cashbook: ie.cashbook,
      category: ie.category, org: demo, chunha: actor, ketoan: env.FLEET_USER_ID_KETOAN}), {flag:'wx'});
  }
  markTestCleanupRequired(lease, test, owner, () => ({
    kind: 'browser-finance', project: testRef, organizationId: demo, roomId: room, voucherId: voucher, ownerId: actor,
  }));
  try {
    psql(test, `INSERT INTO public.rooms(id,organization_id,building_id,name,description,rent_price,deposit_amount,status)
        VALUES(${sqlRoom},${sqlOrg},${lit(scope.id)},${lit(marker)},${lit(marker)},1000000,0,'AVAILABLE');`);
    if (spec === revisionSpec) {
      const [category] = psqlJson(test, `SELECT id FROM public.income_expense_types
        WHERE organization_id=${sqlOrg} AND type='expense'
          AND NOT coalesce(is_restricted,false) AND NOT coalesce(system_only,false) AND NOT coalesce(is_deposit,false)
        ORDER BY id LIMIT 1`);
      assert.ok(category, 'An ordinary DEMO expense type is required');
      await rpc(lease.signal, 'ie_compat_insert_v2', {
        p_row: { id: voucher, user_id: actor, name: marker, type: 'EXPENSE', building_id: scope.id, room_id: room,
          account_id: null, voucher_date: scope.today, repeat_cycle: 'NONE', attachments: [] },
        p_items: [{ income_expense_type_id: category.id, accounting_class: 'PNL',
          description: marker, quantity: 1, unit_price: 1000, start_date: scope.today, end_date: scope.today }],
      });
      const [created] = psqlJson(test, `SELECT id FROM public.income_expenses WHERE id=${lit(voucher)}
        AND organization_id=${sqlOrg} AND room_id=${sqlRoom} AND user_id=${lit(actor)}
        AND name=${lit(marker)} AND type='EXPENSE' AND approval_status='UNAPPROVED' AND deleted_at IS NULL`);
      assert.equal(created?.id, voucher, 'Expected the exact newly-created pending TEST voucher');
    }
    await run({ FLEET_CI_ROOM_ID: room, FLEET_CI_VOUCHER_ID: voucher,
      ...(ie ? {FLEET_CI_ACCOUNTING_BUILDING: scope.id, FLEET_CI_FINANCE_CASHBOOK: ie.cashbook,
        FLEET_CI_FINANCE_ORG_ID: demo, FLEET_IE_CREATE_JOURNAL: ie.directory} : {}) });
  } finally {
    await withTestCleanup(lease, test, async cleanup => {
      await assertTestLease(cleanup, test);
      const rooms = psqlJson(test, `SELECT organization_id,description FROM public.rooms WHERE id=${sqlRoom}`);
      if (rooms.length) {
        assert.deepEqual(rooms, [{ organization_id: demo, description: marker }]);
        const contracts = psqlJson(test, `SELECT id,organization_id,user_id,status,updated_at,
          (created_at >= (SELECT created_at FROM public.rooms WHERE id=${sqlRoom})) AS made_for_room,
          greatest(start_date,public.org_today_v1(organization_id))::text AS move_out
          FROM public.contracts WHERE room_id=${sqlRoom} AND deleted_at IS NULL`);
        assert.ok(((spec !== revisionSpec && !depositScopes.has(spec)) || contracts.length === 0) && contracts.length <= 1 && contracts.every(c => c.organization_id === demo && c.made_for_room),
          'Unexpected contract in the disposable room');
        if (privateTenant) {
          const [tenant] = psqlJson(test, `SELECT slug,is_demo,created_by FROM public.organizations WHERE id=${sqlOrg}`);
          assert.deepEqual(tenant, { slug: 'ci-finance-' + demo, is_demo: true, created_by: actor });
          assert.ok(contracts.every(contract => contract.user_id === actor), 'Only the private TEST owner may sign the fixture');
        }
        const unsafeCommission = commissionNeedsReconciliation(room, demo);
        const [commission] = psqlJson(test, `SELECT (${unsafeCommission}) AS needs_review`);
        assert.equal(commission.needs_review, false, 'Keep TEST lease: approved or posted commission needs reconciliation');
        for (const contract of (privateTenant ? [] : contracts)) {
          const evidence = psqlJson(test, `SELECT op.subject_id FROM app_private.canonical_write_operations op
            JOIN public.contracts c ON c.id=op.subject_id AND c.organization_id=op.organization_id
            WHERE op.organization_id=${sqlOrg} AND c.room_id=${sqlRoom} AND op.operation='contract.create.v2'
              AND op.subject_id=${lit(contract.id)} AND op.actor_id=${lit(actor)} AND op.completed_at IS NOT NULL
              AND op.subject_scope=c.room_id::text || '|' || c.start_date::text
              AND op.idempotency_key=${lit('e2e-comm-section-' + room)}`);
          assert.deepEqual(evidence, [{subject_id:contract.id}], 'Keep TEST lease: contract was not created by this fixture');
          if (!['ACTIVE','EXTENDED'].includes(contract.status)) continue;
          const [invoice] = psqlJson(test, `SELECT coalesce(sum(greatest(0,coalesce(total_amount,0)-coalesce(paid_amount,0))),0)::text AS debt
            FROM public.invoices WHERE contract_id=${lit(contract.id)} AND organization_id=${sqlOrg}
              AND deleted_at IS NULL AND status IN ('APPROVED','PARTIAL_PAID','OVERDUE')`);
          const closed = await rpc(cleanup.signal, 'confirm_contract_return_v2', {
            p_organization_id: demo, p_contract_id: contract.id, p_expected_contract_updated_at: contract.updated_at,
            p_idempotency_key: marker, p_actual_move_out_on: contract.move_out, p_initial_kind: 'EARLY_RETURN',
            p_settlement_mode: 'IMMEDIATE', p_return_note: marker, p_early_terms: { early_reason: 'LANDLORD_AGREEMENT' },
            p_meter_boundary: { state: 'MISSING', reason: 'Không có đồng hồ trong phòng kiểm thử', readings: [] },
            p_settlement: { deposit_refund: 0, outstanding_debt: Number(invoice.debt), penalty_fee: 0, excess_rent: 0,
              shortfall_mode: 'DEBT', refund_items: [], extra_charges: [], notes: marker },
          });
          assert.equal(closed?.state, 'FINALIZED', 'The TEST contract settlement must be final');
        }
        let confirmedIe, unresolvedIe;
        if (ie) {
          const issued = new Map();
          for (const [role, user] of [['chunha', actor], ['ketoan', env.FLEET_USER_ID_KETOAN]]) {
            const file = join(ie.directory, role);
            if (!existsSync(file)) continue;
            const key = readFileSync(file, 'utf8');
            assert.match(key, /^ie-create-[a-z0-9:._-]{8,160}$/i);
            if (!existsSync(file + '.denied')) issued.set(user, {key, name: 'E2E-ie-' + role + '-' + room});
          }
          const rows = psqlJson(test, `SELECT v.id,v.organization_id,v.user_id,v.room_id,v.building_id,v.name,v.type,v.account_id,
              v.contract_id,v.invoice_id,v.total_amount,op.idempotency_key
            FROM public.income_expenses v LEFT JOIN app_private.canonical_write_operations op ON op.organization_id=v.organization_id
              AND op.actor_id=v.user_id AND op.operation='income_expense.create_draft.v1' AND op.subject_id=v.id
              AND op.subject_scope=v.building_id::text AND op.completed_at IS NOT NULL
            WHERE v.room_id=${sqlRoom} OR (v.organization_id=${sqlOrg}
              AND v.name IN (${lit('E2E-ie-chunha-'+room)},${lit('E2E-ie-ketoan-'+room)}))`);
          assert.ok(new Set(rows.map(r => r.user_id)).size === rows.length && rows.every(v =>
            v.organization_id === demo && v.building_id === scope.id && v.room_id === room && v.account_id === ie.cashbook &&
            v.type === 'INCOME' && v.contract_id === null && v.invoice_id === null && Number(v.total_amount) === 123000 &&
            issued.has(v.user_id) && issued.get(v.user_id).key === v.idempotency_key && issued.get(v.user_id).name === v.name
          ), 'Unconfirmed TEST voucher identity. Retain the lease.');
          confirmedIe = new Set(rows.map(r => r.id));
          unresolvedIe = rows.length !== issued.size;
        }
        const owned = psqlJson(test, `SELECT id,type,organization_id,user_id,approval_status FROM public.income_expenses
          WHERE (room_id=${sqlRoom} OR contract_id IN (SELECT id FROM public.contracts WHERE room_id=${sqlRoom}))
          AND deleted_at IS NULL AND (approval_status='UNAPPROVED' OR
            (approval_status='APPROVED' AND (${privateTenant ? 'true' : 'contract_id IS NULL'})))`);
        if (ie) assert.ok(owned.every(v => confirmedIe.has(v.id)), 'Unexpected TEST voucher before cancellation');
        assert.ok(owned.every(v => v.organization_id === demo && (v.user_id === actor || (env.FLEET_USER_ID_DEPOSIT_MAKER && v.user_id === env.FLEET_USER_ID_DEPOSIT_MAKER))), 'Unexpected TEST voucher owner');
        const makerIncome = owned.some(v => v.type === 'INCOME' && v.user_id !== actor);
        const maker = makerIncome ? await signInTest(context, env.FLEET_EMAIL_DEPOSIT_MAKER, env.FLEET_PASS_DEPOSIT_MAKER) : null;
        if (maker) assert.equal(maker.user.id, env.FLEET_USER_ID_DEPOSIT_MAKER);
        for (const voucher of owned.filter(v => v.type === 'INCOME')) {
          const receipt = await rpc(cleanup.signal, 'cancel_income_voucher_v1', { p_voucher: voucher.id, p_reason: marker }, voucher.user_id === actor ? session : maker);
          assert.equal(receipt?.id, voucher.id);
          assert.equal(typeof receipt.changed, 'boolean');
        }
        const expenses = owned.filter(v => v.type === 'EXPENSE');
        assert.equal(expenses.length + owned.filter(v => v.type === 'INCOME').length, owned.length);
        if (expenses.length) await rpc(cleanup.signal, 'ie_compat_cancel_v2', { p_ids: expenses.map(v=>v.id), p_reason: marker });
        if (privateTenant && contracts.length) {
          const contractId = lit(contracts[0].id);
          // Retain the signed TEST contract and its reversal audit, as meter-capture fixtures do.
          // Unpaid invoices may be retired only after checking every payment and cashbook in this synthetic tenant.
          psql(test, `DO $retire$ BEGIN
            IF NOT EXISTS(SELECT FROM public.organizations WHERE id=${sqlOrg} AND is_demo AND slug=${lit('ci-finance-' + demo)} AND created_by=${lit(actor)})
              OR (SELECT count(*) FROM public.contracts WHERE organization_id=${sqlOrg}) <> 1
              OR NOT EXISTS(SELECT FROM public.contracts WHERE id=${contractId} AND organization_id=${sqlOrg} AND room_id=${sqlRoom} AND user_id=${lit(actor)} AND coalesce(deposit_paid,0)=0)
              OR EXISTS(SELECT FROM public.income_expense_posting_lines WHERE organization_id=${sqlOrg} GROUP BY account_id HAVING sum(signed_amount)<>0)
              OR EXISTS(SELECT FROM public.income_expenses WHERE organization_id=${sqlOrg} AND deleted_at IS NULL AND approval_status IS DISTINCT FROM 'CANCELLED')
              OR EXISTS(SELECT FROM public.invoices WHERE contract_id=${contractId} AND (organization_id IS DISTINCT FROM ${sqlOrg} OR room_id IS DISTINCT FROM ${sqlRoom} OR coalesce(paid_amount,0)<>0))
              OR EXISTS(SELECT FROM public.payments p JOIN public.invoices i ON i.id=p.invoice_id WHERE i.contract_id=${contractId})
              OR EXISTS(SELECT FROM public.contract_exit_cases WHERE contract_id=${contractId})
            THEN RAISE EXCEPTION 'Private TEST contract still has financial obligations'; END IF;
            UPDATE public.invoices SET deleted_at=coalesce(deleted_at,now()) WHERE contract_id=${contractId} AND organization_id=${sqlOrg} AND room_id=${sqlRoom};
            UPDATE public.contracts SET status='TERMINATED',actual_end_date=coalesce(actual_end_date,public.org_today_v1(organization_id))
              WHERE id=${contractId} AND organization_id=${sqlOrg} AND room_id=${sqlRoom} AND user_id=${lit(actor)} AND status IN ('ACTIVE','EXTENDED');
          END $retire$;`);
        }
        assert.ok(!unresolvedIe, 'Incomplete TEST voucher response. Retain the lease.');
        psql(test, `DO $cleanup$ BEGIN
          IF (${unsafeCommission})
            OR (${ie ? 'true' : 'false'} AND EXISTS(SELECT FROM public.income_expenses v
              WHERE v.room_id=${sqlRoom} AND (v.approval_status IS DISTINCT FROM 'CANCELLED' OR v.posting_status='POSTED')))
            OR (${depositScopes.has(spec) ? 'true' : 'false'} AND (
              EXISTS(SELECT FROM public.rooms WHERE id=${sqlRoom} AND status IS DISTINCT FROM 'AVAILABLE')
              OR EXISTS(SELECT FROM public.income_expenses v JOIN public.income_expense_postings p ON p.voucher_id=v.id
                JOIN public.income_expense_posting_lines l ON l.posting_id=p.id WHERE v.room_id=${sqlRoom}
                GROUP BY v.id,l.account_id HAVING sum(l.signed_amount)<>0)))
            OR EXISTS(SELECT FROM public.contracts WHERE room_id=${sqlRoom} AND deleted_at IS NULL AND status IN ('ACTIVE','EXTENDED'))
            OR EXISTS(SELECT FROM public.income_expenses WHERE (room_id=${sqlRoom}
              OR contract_id IN (SELECT id FROM public.contracts WHERE room_id=${sqlRoom}))
              AND deleted_at IS NULL AND (approval_status='UNAPPROVED' OR (approval_status='APPROVED' AND contract_id IS NULL)))
            OR EXISTS(SELECT FROM public.income_expenses WHERE id=${lit(voucher)} AND
              (organization_id IS DISTINCT FROM ${sqlOrg} OR room_id IS DISTINCT FROM ${sqlRoom}
               OR (approval_status IS DISTINCT FROM 'CANCELLED' AND deleted_at IS NULL)))
            OR EXISTS(SELECT FROM public.room_reservations WHERE room_id=${sqlRoom} AND status='HOLD')
            OR EXISTS(SELECT FROM public.room_next_claims WHERE room_id=${sqlRoom} AND status='LIVE')
          THEN RAISE EXCEPTION 'TEST room, reservation or voucher still active'; END IF;
          UPDATE public.rooms SET deleted_at=coalesce(deleted_at,now()) WHERE id=${sqlRoom}
            AND description=${lit(marker)} AND organization_id=${sqlOrg};
          IF NOT FOUND THEN RAISE EXCEPTION 'TEST room ownership changed'; END IF;
        END $cleanup$;`);
      }
      assert.ok(!writeState.uncertain, 'Keep the TEST lease for an uncertain financial write');
    }, owner);
  }
}
