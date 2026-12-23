import { beforeEach, expect, it, vi } from 'vitest';
import { hasCompleteCommissionVisibility, readProfitCommissionChecks } from '@/hooks/useProfitCommissionChecks';
import type { CommissionCheckContract, CommissionCheckVoucher } from '@/lib/profitCommissionChecks';

const server = vi.hoisted(() => ({
  reply: { data: null as unknown, error: null as unknown }, calls: [] as { name: string; args: Record<string, unknown> }[],
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: (name: string, args: Record<string, unknown>) => ({ abortSignal: () => { server.calls.push({ name, args }); return Promise.resolve(server.reply); } }),
} }));

const ORG = '10000000-0000-4000-8000-000000000001';
const OTHER_ORG = '10000000-0000-4000-8000-000000000002';
const BUILDING = '20000000-0000-4000-8000-000000000001';
const CONTRACT = '30000000-0000-4000-8000-000000000001';
const ROOM = '40000000-0000-4000-8000-000000000001';
const POSTING = '50000000-0000-4000-8000-000000000001';
const v = (n: number) => `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scope = { organizationId: ORG, buildingIds: [BUILDING], month: '2026-11' };
const contract: CommissionCheckContract = { id: CONTRACT, organization_id: ORG, contract_number: 'DEMO',
  start_date: '2026-11-03', signed_date: '2026-10-25', status: 'ACTIVE', room_id: ROOM,
  room: { id: ROOM, name: '101', building_id: BUILDING, building: { name: 'Tòa thử' } } };
const voucher: CommissionCheckVoucher = { id: v(1), organization_id: ORG, contract_id: CONTRACT, code: 'DEMO-PC',
  room_id: ROOM, building_id: BUILDING, type: 'EXPENSE', deleted_at: null, total_amount: 50,
  voucher_date: '2026-09-03', commission_kind: 'broker', system_source: null, approval_status: 'APPROVED', posting_status: 'POSTED',
  active_posting_id_v2: POSTING, business_result_accounting: null, invoice_id: null, invoice: null, items: [] };
const followups = (ids: string[], total = ids.length) => ({ rows: ids.map(id => ({ contract_id: id, contract_number: 'DEMO', building_id: BUILDING,
  building_name: 'Tòa thử', room_name: '101', kind: 'broker', state: 'PENDING', last_reason: null, last_at: null, last_actor: null,
  attempted_amount: null, can_manage: true, voucher_id: null, voucher_code: null, voucher_status: null, events: [] })),
  total, counts_by_kind: { all: total, broker: total, sale: 0 } });
const reply = (patch: Record<string, unknown> = {}) => { server.reply = { data: { permissions: { __superadmin: true }, restricted: true, contracts: [contract],
  vouchers: [voucher], followups: [followups([CONTRACT])], postings: [], ...patch }, error: null }; };
const run = () => readProfitCommissionChecks(scope, new AbortController().signal);
beforeEach(() => { server.calls = []; reply(); });

it('reads everything in one request scoped to the exact org, buildings and month', async () => {
  const result = await run();
  expect(server.calls).toEqual([{ name: 'profit_commission_checks_read_v1', args: { p_organization_id: ORG, p_building_ids: [BUILDING],
    p_month: '2026-11', p_room_id: undefined, p_contract_id: undefined } }]);
  expect(result.rows).toHaveLength(1); expect(result.rows[0].vouchers).toHaveLength(1);
  expect(result.rows[0].vouchers[0].voucher.voucher_date).toBe('2026-09-03');
  expect(result.rows[0].vouchers[0].postedOn).toBeNull();
  expect(result.postingReadFailed).toBe(true);
});
it('never infers a link from a matching room: surfaces the unlinked voucher separately', async () => {
  reply({ vouchers: [{ ...voucher, contract_id: null }] });
  const result = await run(); expect(result.rows[0].state).toBe('MISSING'); expect(result.orphans).toHaveLength(1);
  expect(result.postingReadFailed).toBe(false);
});
it('an unlinked voucher that is not a broker commission is not an orphan', async () => {
  reply({ vouchers: [{ ...voucher, contract_id: null, commission_kind: null }] });
  expect((await run()).orphans).toEqual([]);
});
it('counts a duplicate beyond the first 1,000 vouchers', async () => {
  reply({ vouchers: Array.from({ length: 1001 }, (_, i) => ({ ...voucher, id: v(i) })) });
  const result = await run(); expect(result.rows[0].vouchers).toHaveLength(1001); expect(result.rows[0].state).toBe('DUPLICATE');
});
it('fails closed when the request fails', async () => {
  server.reply = { data: null, error: { message: 'offline' } }; await expect(run()).rejects.toBeTruthy();
});
it.each(['contracts', 'vouchers', 'followups', 'postings', 'restricted'])('fails closed when %s is missing', async key => {
  reply({ [key]: undefined }); await expect(run()).rejects.toThrow();
});
it.each<[string, Record<string, unknown>]>([
  ['an incomplete follow-up page', { followups: [followups([CONTRACT], 2)] }],
  ['a follow-up of another contract', { followups: [followups(['30000000-0000-4000-8000-000000000009'])] }],
  ['a voucher of another contract', { vouchers: [{ ...voucher, contract_id: '30000000-0000-4000-8000-000000000009' }] }],
  ['a voucher of another organization', { vouchers: [{ ...voucher, organization_id: OTHER_ORG }] }],
  ['a contract of another organization', { contracts: [{ ...contract, organization_id: OTHER_ORG }] }],
])('rejects %s', async (_name, patch) => { reply(patch); await expect(run()).rejects.toThrow(); });
it('keeps voucher identity when posting rows are inaccessible', async () => {
  reply({ postings: null }); const result = await run();
  expect(result.rows[0].state).toBe('ONE'); expect(result.rows[0].vouchers[0].postedOn).toBeNull(); expect(result.postingReadFailed).toBe(true);
});
it('warns when a successful posting read returns only part of the requested payment dates', async () => {
  reply({ vouchers: [voucher, { ...voucher, id: v(2), active_posting_id_v2: '50000000-0000-4000-8000-000000000002' }],
    postings: [{ id: POSTING, posted_on: '2026-10-02' }] });
  const result = await run();
  expect(result.postingReadFailed).toBe(true);
  expect(result.rows[0].vouchers.map(row => row.postedOn)).toEqual(['2026-10-02', null]);
});
it('scoped or restricted visibility never turns an empty result into confirmed absence', async () => {
  reply({ restricted: false, vouchers: [] });
  expect((await run()).rows[0].state).toBe('UNVERIFIED');
  const full = { org_wide: true, building_ids: [] };
  expect(hasCompleteCommissionVisibility({ contracts: { view: full }, buildings: { view: full }, income_expenses: { view: full } }, true)).toBe(true);
  expect(hasCompleteCommissionVisibility({ contracts: { view: full }, buildings: { view: full }, income_expenses: { view: { ...full, org_wide: false, building_ids: [BUILDING] } } }, true)).toBe(false);
});
