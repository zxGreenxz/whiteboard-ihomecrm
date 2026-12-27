import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { USERS } from '../specs/auth';
import { queryTestFixture, testPublicApi } from './test-project-sql';
import { fixtureMarker, sqlLiteral, uuidLiteral } from '../../scripts/lib/v5-collection-harness.mjs';

const DEMO = 'dddd0000-0000-4000-8000-000000000001';
type Source = { type: string; id: string; amount: number };
type State = {
  status: string; total_amount: number; paid_amount: number;
  previous_debt: number; previous_debt_sources: Source[];
};
type Subject = {
  id: string; number: string; month: string; buildingId: string; contractId: string;
  marker: string; origin: string; read: () => Promise<State>;
};
type Options = { month: string; rent: number; draft?: boolean; contractId?: string; debtFrom?: Subject };
type Fixture = Subject & { actor: string; rent: number; draft: boolean; seed?: Promise<unknown> };
const owned = new WeakMap<Page, Map<string, Fixture>>();

// Khóa đúng chứng từ của lượt TEST, dọn hoá đơn mang nợ trước nguồn.
// Hoá đơn đã duyệt có cơ cấu tài chính bất biến. Xoá mềm qua RPC để giữ
// lịch sử và FK. Bất kỳ phát sinh tiền nào cũng phải dừng cả lượt dọn.
export async function cleanupTestInvoices({ page }: { page: Page }) {
  const items = owned.get(page);
  owned.delete(page);
  if (!items?.size) return;
  testPublicApi();
  const fixtures = [...items.values()].reverse();
  await Promise.all(fixtures.map(invoice => invoice.seed?.catch(() => undefined)));
  const actor = uuidLiteral(process.env.FLEET_USER_ID_CHUNHA);
  if (fixtures.some(invoice => invoice.actor !== actor)) throw new Error('Đã thay đổi chủ phiên TEST.');
  const rows = fixtures.map((invoice, n) =>
    `(${n},${uuidLiteral(invoice.id)},${sqlLiteral(invoice.marker)},${sqlLiteral(invoice.month)},${invoice.rent},${invoice.draft},${!!invoice.number})`);
  await queryTestFixture(`
    BEGIN;
    SET LOCAL lock_timeout='10s';
    DO $cleanup$
    DECLARE
      t record;
      inv public.invoices%ROWTYPE;
      receipt jsonb;
    BEGIN
      IF NOT EXISTS (SELECT FROM auth.users u JOIN public.organization_memberships m ON m.user_id=u.id
        WHERE u.id=${actor} AND u.email=${sqlLiteral(USERS.chunha)} AND u.deleted_at IS NULL
          AND m.organization_id='${DEMO}' AND m.status='ACTIVE') THEN
        RAISE EXCEPTION 'Chủ phiên DEMO không còn hợp lệ.';
      END IF;
      PERFORM set_config('request.jwt.claims',jsonb_build_object(
        'sub',${actor},'role','authenticated','email',${sqlLiteral(USERS.chunha)})::text,true);
      FOR t IN SELECT * FROM (VALUES ${rows.join(',')}) AS f(seq,id,marker,period,rent,draft,created) ORDER BY seq LOOP
        IF NOT t.created AND NOT EXISTS (SELECT FROM public.invoices WHERE id=t.id) THEN CONTINUE; END IF;
        PERFORM app_private.invoice_rent_support_lock_v1(t.id);
        SELECT * INTO inv FROM public.invoices WHERE id=t.id FOR UPDATE;
        IF NOT FOUND AND NOT t.created THEN CONTINUE; END IF;
        IF inv.id IS NULL OR inv.organization_id IS DISTINCT FROM '${DEMO}' OR inv.notes IS DISTINCT FROM t.marker
          OR inv.billing_month IS DISTINCT FROM t.period OR inv.kind IS DISTINCT FROM 'MONTHLY'
          OR inv.deleted_at IS NOT NULL OR inv.adjustment_revision<>0 OR inv.rent_support_plan_revision IS NOT NULL
          OR inv.subtotal IS DISTINCT FROM t.rent OR inv.paid_amount IS DISTINCT FROM 0 OR inv.paid_date IS NOT NULL
          OR inv.prepaid_amount<>0 OR inv.discount_amount<>0 OR inv.invoice_support_amount<>0
          OR (CASE WHEN t.draft THEN inv.status<>'DRAFT' ELSE inv.status NOT IN ('APPROVED','CANCELLED') END)
          OR EXISTS (SELECT FROM public.invoices WHERE organization_id=inv.organization_id AND notes=t.marker AND id<>t.id)
          OR EXISTS (SELECT FROM public.invoices WHERE contract_id=inv.contract_id AND deleted_at IS NULL
            AND status<>'CANCELLED' AND previous_debt_sources @> jsonb_build_array(jsonb_build_object('id',t.id)))
          OR EXISTS (SELECT FROM public.invoice_payment_collections WHERE invoice_id=t.id)
          OR EXISTS (SELECT FROM public.payments WHERE invoice_id=t.id)
          OR EXISTS (SELECT FROM public.income_expenses WHERE invoice_id=t.id)
          OR EXISTS (SELECT FROM public.customer_credit_applications WHERE invoice_id=t.id)
          OR EXISTS (SELECT FROM public.excess_amounts WHERE source_invoice_id=t.id)
          OR EXISTS (SELECT FROM public.finance_invoice_component_allocations WHERE invoice_id=t.id)
          OR EXISTS (SELECT FROM public.invoice_audit_log WHERE invoice_id=t.id AND action='UPDATE'
            AND actor_id IS DISTINCT FROM ${actor}) THEN
          RAISE EXCEPTION 'Hoá đơn thử khác phạm vi hoặc có phát sinh, cần đối chiếu.';
        END IF;
        -- Thao tác huỷ có thể đã thành công ngay trước khi bài kiểm hết giờ.
        IF inv.status='CANCELLED' THEN
          IF NOT EXISTS (SELECT FROM public.invoice_audit_log WHERE invoice_id=t.id AND entity='invoice'
            AND actor_id=${actor} AND action='UPDATE' AND before->>'status'='APPROVED' AND after->>'status'='CANCELLED') THEN
            RAISE EXCEPTION 'Chưa xác nhận thao tác huỷ của chủ phiên.';
          END IF;
          receipt := public.restore_invoice_with_credit_v1(t.id,'ui-restore-'||t.id);
          IF receipt->>'noop' IS DISTINCT FROM 'false' OR receipt#>>'{invoice,id}' IS DISTINCT FROM t.id::text
            OR receipt#>>'{invoice,status}' IS DISTINCT FROM 'APPROVED' THEN
            RAISE EXCEPTION 'Chưa phục hồi đúng hoá đơn thử.';
          END IF;
        END IF;
        receipt := public.soft_delete_invoice_with_credit_v1(t.id,'ui-clean-'||t.id);
        IF receipt->>'noop' IS DISTINCT FROM 'false' OR receipt->>'invoice_id' IS DISTINCT FROM t.id::text
          OR NOT EXISTS (SELECT FROM public.invoices i WHERE i.id=t.id AND i.organization_id=inv.organization_id
            AND i.notes=t.marker AND i.deleted_at IS NOT NULL AND i.paid_amount=0
            AND i.total_amount=inv.total_amount AND i.previous_debt_sources=inv.previous_debt_sources)
          OR NOT EXISTS (SELECT FROM public.invoice_audit_log WHERE invoice_id=t.id AND entity='invoice'
            AND actor_id=${actor} AND action='UPDATE' AND after->>'deleted_at' IS NOT NULL) THEN
          RAISE EXCEPTION 'Chưa xác nhận xoá mềm đúng hoá đơn thử.';
        END IF;
      END LOOP;
    END $cleanup$;
    COMMIT;`);
}

// Tạo giao dịch DEMO riêng. Không được chọn hoá đơn đang có trên danh sách để ghi.
export async function createTestInvoice(page: Page, opts: Options): Promise<Subject> {
  const { url: origin } = testPublicApi();
  const actor = uuidLiteral(process.env.FLEET_USER_ID_CHUNHA);
  const { month, rent, draft, debtFrom: source } = opts;
  const items = owned.get(page) ?? new Map<string, Fixture>();
  const contractId = opts.contractId ?? source?.contractId;
  if (process.env.TEST_ENV_ONLY !== '1' || process.env.FLEET_TARGET_ENV !== 'TEST' ||
      !process.env.EXPECTED_SOURCE_SHA || process.env.FLEET_ATTESTED_TEST_SHA !== process.env.EXPECTED_SOURCE_SHA ||
      !/^(?:demo\.)?ci-fleet-[a-f0-9-]{36}-chunha@example\.invalid$/.test(USERS.chunha) ||
      !/^2098-(0[1-9]|1[0-2])$/.test(month) || !Number.isSafeInteger(rent) || rent < 1 ||
      (source && (items.get(source.marker) !== source || contractId !== source.contractId || source.month >= month))) {
    throw new Error('Cần đúng phiên TEST, kỳ thử và chứng từ nguồn của bài này.');
  }
  const marker = fixtureMarker('ui-' + randomUUID());
  const sources = [];
  let debt = 0;
  if (source) {
    const before = await source.read();
    if (owned.get(page) !== items || before.status !== 'APPROVED' || before.paid_amount || before.previous_debt) throw new Error('Nguồn nợ thử không hợp lệ.');
    debt = before.total_amount;
    sources.push({ type: 'invoice', id: source.id, label: source.number, amount: debt });
  }
  const subject: Fixture = {
    actor, rent, draft: !!draft,
    id: randomUUID(), number: '', contractId: '', buildingId: '', marker, origin, month,
    async read() {
      const rows = await queryTestFixture<State>(`
        SELECT status, total_amount::int, paid_amount::int, previous_debt::int,
               COALESCE(previous_debt_sources,'[]'::jsonb) AS previous_debt_sources
        FROM public.invoices WHERE id=${uuidLiteral(subject.id)} AND notes=${sqlLiteral(marker)}
          AND organization_id='${DEMO}' AND deleted_at IS NULL`, true);
      if (rows.length !== 1) throw new Error('Không đọc lại được hoá đơn thử.');
      return rows[0];
    },
  };
  items.set(marker, subject);
  owned.set(page, items);
  const seed = queryTestFixture<{ id: string; number: string; contract_id: string; building_id: string }>(`
    BEGIN;
    SET LOCAL lock_timeout='10s';
    SELECT set_config('request.jwt.claims',jsonb_build_object(
      'sub',${actor},'role','authenticated','email',${sqlLiteral(USERS.chunha)})::text,true);
    WITH target AS (
      SELECT c.id, c.user_id, c.room_id, r.building_id
      FROM public.contracts c JOIN public.rooms r ON r.id=c.room_id
      JOIN public.buildings b ON b.id=r.building_id AND b.organization_id=c.organization_id
      JOIN public.organizations o ON o.id=c.organization_id AND o.is_demo
      JOIN public.organization_memberships m ON m.organization_id=o.id AND m.status='ACTIVE'
      JOIN auth.users u ON u.id=m.user_id AND u.email=${sqlLiteral(USERS.chunha)}
      WHERE u.id=${actor} AND c.organization_id='${DEMO}' AND c.status='ACTIVE' AND c.deleted_at IS NULL
        AND r.deleted_at IS NULL AND b.deleted_at IS NULL AND NOT b.is_virtual
        AND c.discounts->>'version' IS DISTINCT FROM '2'
        AND NOT EXISTS (SELECT FROM app_private.contract_rent_support_plans p
          WHERE p.organization_id=c.organization_id AND p.contract_id=c.id)
        ${contractId ? 'AND c.id=' + uuidLiteral(contractId) : ''}
        AND EXISTS (SELECT FROM app_private.authorize_tenant_action_v3(u.id,o.id,'thu_tien.collect',b.id,NULL) WHERE allowed)
        AND NOT EXISTS (SELECT FROM public.invoices i WHERE i.contract_id=c.id AND i.deleted_at IS NULL
          AND i.billing_month=${sqlLiteral(month)})
      ORDER BY EXISTS (SELECT FROM public.invoices i WHERE i.contract_id=c.id AND i.deleted_at IS NULL
        AND i.status IN ('APPROVED','PARTIAL_PAID','OVERDUE') AND i.total_amount>i.paid_amount), c.id
      LIMIT 1
    ), made AS (
      INSERT INTO public.invoices (id,organization_id,user_id,contract_id,building_id,room_id,kind,
        billing_month,issue_date,due_date,status,subtotal,total_amount,notes,previous_debt,previous_debt_sources)
      SELECT ${uuidLiteral(subject.id)},'${DEMO}',user_id,id,building_id,room_id,'MONTHLY',${sqlLiteral(month)},
        ${sqlLiteral(month+'-01')}::date,${sqlLiteral(month+'-10')}::date,'${draft ? 'DRAFT' : 'APPROVED'}',
        ${rent},${rent + debt},${sqlLiteral(marker)},${debt},${sqlLiteral(JSON.stringify(sources))}::jsonb FROM target
      RETURNING id,invoice_number,contract_id,building_id
    ), line AS (
      INSERT INTO public.invoice_items (invoice_id,organization_id,accounting_class,type,description,unit_price,quantity,coefficient,amount,sort_order)
      SELECT id,'${DEMO}','REVENUE','RENT','Tiền phòng TEST',${rent},1,1,${rent},1 FROM made RETURNING invoice_id
    )
    SELECT id,invoice_number AS number,contract_id,building_id FROM made JOIN line ON invoice_id=id;
    COMMIT;`);
  subject.seed = seed;
  const [created] = await seed;
  if (created?.id !== subject.id || !created.number) throw new Error('Chưa tạo được hoá đơn TEST trên hợp đồng DEMO.');
  Object.assign(subject, { number: created.number, contractId: created.contract_id, buildingId: created.building_id });
  const initial = await subject.read();
  if (initial.status !== (draft ? 'DRAFT' : 'APPROVED') || initial.total_amount !== rent + debt || initial.paid_amount !== 0) {
    throw new Error('Trạng thái ban đầu của hoá đơn TEST không khớp.');
  }
  return subject;
}
