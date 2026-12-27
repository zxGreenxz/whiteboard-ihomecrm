// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ results: [] as unknown[], query: vi.fn(), rpc: vi.fn(), organization: "org-A" }));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => options }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: mocks.organization }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc, from: (...args: unknown[]) => mocks.query(...args) } }));
import { useVacantRoomsReport, useTerminationsReport, useExpenseRatioReport, useRenewalsTransfersReport } from '../realEstateReports';
beforeEach(() => {
  mocks.results = []; mocks.organization = "org-A"; mocks.rpc.mockReset();
  mocks.query.mockImplementation(() => {
    const result = mocks.results.shift();
    const chain = new Proxy({}, { get: (_, name) => name === 'then' ? Promise.resolve(result).then.bind(Promise.resolve(result)) : () => chain });
    return chain;
  });
});
function rpcPages(rows: unknown[], error: unknown = null) {
  const pages = [rows, []];
  const builder = { order: () => builder, range: async () => ({ data: error ? null : pages.shift(), error }) };
  mocks.rpc.mockReturnValue(builder);
}
const run = (query: unknown) => (query as { queryFn: () => Promise<unknown> }).queryFn();
describe('required estate report sources', () => {
  it('loads all pages of signed and legacy events with a stable order and organization-scoped cache', async () => {
    const sample = { kind: 'TRANSFER', event_id: 'signed', event_date: '2026-11-20', customer_name: 'Khách mới', rent_price: 4200000 };
    const pages = [[sample], [{ ...sample, event_id: 'legacy' }], []];
    const order = vi.fn(), range = vi.fn();
    mocks.rpc.mockImplementation(() => {
      const builder = { order, range };
      order.mockReturnValue(builder);
      range.mockResolvedValue({ data: pages.shift(), error: null });
      return builder;
    });
    const { result, rerender, unmount } = renderHook(() => useRenewalsTransfersReport('2026-11-01', '2026-11-30') as unknown as {
      queryKey: unknown[]; queryFn: () => Promise<Array<{id: string; date: string; customer: string}>>;
    });
    const query = result.current;
    expect(await query.queryFn()).toMatchObject([
      {id:'TRANSFER-signed',date:'2026-11-20',customer:'Khách mới'}, {id:'TRANSFER-legacy'},
    ]);
    expect(mocks.rpc).toHaveBeenCalledWith('real_estate_renewals_transfers_v1', {
      p_organization_id: 'org-A', p_building_ids: null, p_from: '2026-11-01', p_to: '2026-11-30',
    });
    expect(order.mock.calls.slice(0,4).map(call => call[0])).toEqual(['event_date','kind','contract_number','event_id']);
    expect(range.mock.calls.map(call => call[0])).toEqual([0,1,2]);
    mocks.organization = 'org-B';
    rerender();
    expect(result.current.queryKey).not.toEqual(query.queryKey);
    unmount();
  });

  it('rejects missing ended contracts instead of calculating vacancy with absent dates', async () => {
    const error = { code: 'XX000' };
    mocks.results = [{ data: [] }, { data: [] }, { data: null, error }];
    await expect(run(useVacantRoomsReport())).rejects.toBe(error);
  });
  it('rejects failed termination details instead of filling unknown types', async () => {
    const error = { code: '42501' };
    mocks.results = [{ data: [{ id: 'c', status: 'TERMINATED' }] }, { data: null, error }];
    await expect(run(useTerminationsReport())).rejects.toBe(error);
  });
  // Doanh thu và chi phí đến từ máy tính lợi nhuận qua một hàm máy chủ; web chỉ gộp các hàng theo toà.
  it('expense ratio sums the profit-engine rows across buildings, months without rows stay at zero', async () => {
    const row = (row_kind: string, building_id: string, month: string, amount: number, category: string | null = null, type_name: string | null = null) =>
      ({ row_kind, building_id, month, amount, category, type_name, organization_id: 'org-A' });
    rpcPages([
      row('revenue', 'a', '2026-09', 600000), row('revenue', 'b', '2026-09', 400000),
      row('expense', 'a', '2026-09', 150000, 'Vận hành', 'Điện'), row('expense', 'b', '2026-09', 50000, 'Vận hành', 'Điện'),
      row('expense', 'b', '2026-09', 100000, 'Nhà', 'Tiền nhà'),
    ]);
    const report = await run(useExpenseRatioReport(new Date(2026, 7, 10), new Date(2026, 8, 30)));
    expect(mocks.rpc).toHaveBeenCalledWith('real_estate_expense_ratio_v1', {
      p_organization_id: 'org-A', p_building_ids: null, p_from: '2026-08-01', p_to: '2026-09-30', p_category: undefined,
    });
    expect(report).toMatchObject({
      summary: { totalRevenue: 1000000, totalExpense: 300000, avgRatio: 30, peakMonth: '2026-09' },
      byMonth: [
        { month: '2026-08', revenue: 0, totalExpense: 0, ratio: null },
        { month: '2026-09', revenue: 1000000, totalExpense: 300000, expensesByCategory: { 'Vận hành': 200000, 'Nhà': 100000 } },
      ],
      byTypeName: [{ typeName: 'Điện', total: 200000 }, { typeName: 'Tiền nhà', total: 100000 }],
    });
  });
  it('expense ratio stops on a server error instead of showing zero totals', async () => {
    const error = { code: '42501' };
    rpcPages([], error);
    await expect(run(useExpenseRatioReport(new Date(2026, 8, 1), new Date(2026, 8, 30)))).rejects.toBeTruthy();
  });
});
