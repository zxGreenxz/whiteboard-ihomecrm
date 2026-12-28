import { beforeEach, expect, it, vi } from 'vitest';
import { useProfitReportInvoices as invoiceQueryOptions } from '../useProfitReportInvoices';

const mocks = vi.hoisted(() => ({ calls: [] as unknown[], reply: { data: null as unknown, error: null as unknown } }));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => options }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: async (name: string, args: unknown) => { mocks.calls.push([name, args]); return mocks.reply; },
} }));

type Options = { queryKey: unknown[]; enabled: boolean; queryFn: () => Promise<{ monthly: Map<string, unknown>; totals: Map<string, Record<string, unknown>>;
  firstDetails: Map<string, Record<string, unknown>>; rentPeriods: Map<string, Record<string, unknown>> }> };
const options = (scope: Parameters<typeof invoiceQueryOptions>[0]) => invoiceQueryOptions(scope) as unknown as Options;
const contract = { id: 'c1', start_billing_date: '2026-10-12', total_deposit: 3_000_000, deposit_paid: 1_000_000 };
const dauTien = { id: 'i1', total_amount: 5_000_000, paid_amount: 4_500_000, remaining_amount: 500_000, kind: 'MONTHLY', billing_month: '2026-10', notes: null,
  issue_date: '2026-10-12', contract, invoice_items: [
    { type: 'RENT', description: 'Tiền phòng', from_date: '2026-10-12', to_date: '2026-10-31', amount: 4_000_000 },
    { type: 'OTHER', description: 'Tiền cọc', from_date: null, to_date: null, amount: 1_000_000 }] };
const duThang = { ...dauTien, id: 'i2', contract: { ...contract, start_billing_date: '2026-01-01' },
  invoice_items: [{ type: 'RENT', description: 'Tiền phòng', from_date: '2026-10-01', to_date: '2026-10-31', amount: 5_000_000 }] };

beforeEach(() => { mocks.calls = []; mocks.reply = { data: [dauTien, duThang], error: null }; });

it('theo tháng: một lệnh cho cả công ty, khoá không phụ thuộc danh sách phiếu', async () => {
  const q = options({ organizationId: 'org1', month: '2026-10' });
  expect(q.queryKey).toEqual(['profit-report-invoices', 'month', 'org1', '2026-10']);
  const out = await q.queryFn();
  expect(mocks.calls).toEqual([['profit_report_invoices_v1', { p_organization_id: 'org1', p_month: '2026-10' }]]);
  expect([...out.totals.keys()]).toEqual(['i1', 'i2']);
  expect(out.totals.get('i1')).toMatchObject({ total_amount: 5_000_000, paid_amount: 4_500_000, remaining_amount: 500_000 });
});

it('chỉ ghép hợp đồng cho hoá đơn tháng có quyền đọc, không lấy ngày phát hành làm kỳ', async () => {
  mocks.reply.data = [{ ...duThang, issue_date: '2026-09-30' }, { ...duThang, id: 'fee', kind: 'SETTLEMENT' },
    { ...duThang, id: 'hidden', contract: null }];
  const out = await options({ invoiceIds: ['i2', 'fee', 'hidden'] }).queryFn();
  expect([...out.monthly]).toEqual([['i2', { contractId: 'c1', month: '2026-10' }]]);
});

it('hoá đơn tháng đầu: tiền phòng trước, cọc sau; chỉ hoá đơn không đủ ngày có kỳ', async () => {
  const out = await options({ organizationId: 'org1', month: '2026-10' }).queryFn();
  expect([...out.firstDetails.keys()]).toEqual(['i1']);
  expect(out.firstDetails.get('i1')).toMatchObject({ rentFrom: '2026-10-12', rentTo: '2026-10-31', rentServiceTotal: 4_000_000,
    rentServicePaid: 4_000_000, invoicePaid: 4_500_000, invoiceTotal: 5_000_000, depositInInvoice: 1_000_000, depositPaid: 1_000_000, depositTotal: 3_000_000 });
  expect([...out.rentPeriods.values()]).toEqual([{ invoiceId: 'i1', rentFrom: '2026-10-12', rentTo: '2026-10-31' }]);
});

it('theo id: khoá không đổi khi danh sách đảo hoặc trùng; rỗng thì không hỏi', async () => {
  expect(options({ invoiceIds: ['i2', 'i1', 'i2', ''] }).queryKey).toEqual(['profit-report-invoices', 'ids', ['i1', 'i2']]);
  expect(options({ invoiceIds: [] }).enabled).toBe(false);
  expect(options({ organizationId: null, month: '2026-10' }).enabled).toBe(false);
  await options({ invoiceIds: ['i1'] }).queryFn();
  expect(mocks.calls).toEqual([['profit_report_invoices_v1', { p_invoice_ids: ['i1'] }]]);
});

it.each([['lỗi máy chủ', null, { message: 'x' }], ['trả rỗng không phải danh sách', null, null], ['số tiền hỏng', [{ ...dauTien, paid_amount: null }], null]])(
  '%s thì ném lỗi, không thành 0 đồng', async (_ten, data, error) => {
    mocks.reply = { data, error };
    await expect(options({ invoiceIds: ['i1'] }).queryFn()).rejects.toBeTruthy();
  });
