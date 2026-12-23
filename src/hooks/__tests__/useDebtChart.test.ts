import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

type Row = { id: string; status: string; deleted_at: string | null; due_date: string | null; remaining_amount: number; building_id: string };
const h = vi.hoisted(() => ({
  rows: [] as Row[], effective: {} as Record<string, number>, calls: [] as string[],
  user: 'u1' as string | null, readError: null as unknown, rpcError: null as unknown, dropRpcRow: null as string | null,
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => options }));
vi.mock('@/lib/authSession', () => ({ getSessionUserId: async () => h.user }));
vi.mock('@/integrations/supabase/client', () => {
  const page = <T,>(rows: T[], from: number, to: number) => rows.slice(from, to + 1);
  return { supabase: {
    from: (table: string) => {
      let rows = [...h.rows]; let window: [number, number] = [0, 999];
      const b: Record<string, unknown> = {
        select: () => b,
        in: (col: keyof Row, values: unknown[]) => { rows = rows.filter(row => values.includes(row[col])); return b; },
        is: (col: keyof Row, value: null) => { rows = rows.filter(row => row[col] === value); return b; },
        gt: (col: keyof Row, value: number) => { rows = rows.filter(row => Number(row[col]) > value); return b; },
        eq: (col: keyof Row, value: unknown) => { rows = rows.filter(row => row[col] === value); return b; },
        order: () => b,
        range: (from: number, to: number) => { window = [from, to]; return b; },
        then: (done: (value: unknown) => unknown) => {
          h.calls.push(`${table}@${window[0]}`);
          return Promise.resolve(h.readError ? { data: null, error: h.readError } : { data: page(rows, ...window), error: null }).then(done);
        },
      };
      return b;
    },
    rpc: (name: string, args: { p_invoice_ids: string[] }) => {
      let window: [number, number] = [0, 999];
      const b: Record<string, unknown> = {
        order: () => b,
        range: (from: number, to: number) => { window = [from, to]; return b; },
        then: (done: (value: unknown) => unknown) => {
          h.calls.push(`${name}@${window[0]}`);
          const rows = args.p_invoice_ids.filter(id => id !== h.dropRpcRow).map(id => ({ invoice_id: id, effective_outstanding: h.effective[id] ?? 0 }));
          return Promise.resolve(h.rpcError ? { data: null, error: h.rpcError } : { data: page(rows, ...window), error: null }).then(done);
        },
      };
      return b;
    },
  } };
});
import { useDebtChart as debtChartQuery, type DebtData } from '../useDebtChart';

const run = (buildingId?: string | null) => (debtChartQuery(buildingId) as unknown as { queryFn: () => Promise<DebtData[]> }).queryFn();
const row = (id: string, over: Partial<Row> = {}): Row => ({ id, status: 'APPROVED', deleted_at: null, due_date: '2026-12-05', remaining_amount: 100, building_id: 'b1', ...over });
const total = (data: DebtData[]) => data.reduce((sum, month) => sum + month.debt, 0);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T03:00:00Z') });
  Object.assign(h, { rows: [], effective: {}, calls: [], user: 'u1', readError: null, rpcError: null, dropRpcRow: null });
});
afterEach(() => { vi.useRealTimers(); });

describe('biểu đồ công nợ theo tháng', () => {
  it('bỏ hoá đơn đã xoá, tính cả hoá đơn quá hạn', async () => {
    h.rows = [row('song'), row('xoa', { deleted_at: '2026-12-01T00:00:00Z' }), row('qua-han', { status: 'OVERDUE', due_date: '2026-09-05' }), row('huy', { status: 'CANCELLED' })];
    h.effective = { song: 100, xoa: 900, 'qua-han': 70, huy: 500 };
    const data = await run();
    expect(data.find(month => month.month === '12/2026')?.debt).toBe(100);
    expect(data.find(month => month.month === '09/2026')?.debt).toBe(70);
    expect(total(data)).toBe(170);
  });

  it('nợ đã kéo sang hoá đơn sau chỉ tính một lần', async () => {
    h.rows = [row('cu', { due_date: '2026-11-05' }), row('ganh', { remaining_amount: 250 })];
    h.effective = { cu: 0, ganh: 250 };
    expect(total(await run())).toBe(250);
  });

  it('nợ ngoài sáu tháng vào cột riêng nên tổng các cột bằng thẻ «Công nợ tổng»', async () => {
    h.rows = [row('lau', { status: 'OVERDUE', due_date: '2026-03-05' }), row('nay'), row('toi', { due_date: '2027-01-05' })];
    h.effective = { lau: 40, nay: 100, toi: 5 };
    const data = await run();
    expect(data.map(month => month.month)).toEqual(['Cũ hơn', '07/2026', '08/2026', '09/2026', '10/2026', '11/2026', '12/2026', 'Sắp tới']);
    expect([data[0].debt, data.at(-1)?.debt, total(data)]).toEqual([40, 5, 145]);
  });

  it('đủ sáu cột 0 khi không ai nợ, và không gọi hàm nợ thực', async () => {
    const data = await run();
    expect(data).toHaveLength(6);
    expect(total(data)).toBe(0);
    expect(h.calls.some(call => call.startsWith('invoice_effective'))).toBe(false);
  });

  it('lọc theo toà đang chọn và giữ khoá riêng cho từng toà', async () => {
    h.rows = [row('a'), row('b', { building_id: 'b2' })];
    h.effective = { a: 100, b: 30 };
    expect(total(await run('b2'))).toBe(30);
    expect((debtChartQuery('b2') as unknown as { queryKey: unknown[] }).queryKey).toEqual(['debt-chart', 'b2']);
    expect((debtChartQuery() as unknown as { queryKey: unknown[] }).queryKey).toEqual(['debt-chart', null]);
  });

  it('lỗi đọc hoặc thiếu dòng nợ thì báo lỗi, không vẽ thành 0', async () => {
    h.rows = [row('a'), row('b')];
    h.effective = { a: 100, b: 50 };
    h.dropRpcRow = 'b';
    await expect(run()).rejects.toThrow('Công nợ vừa thay đổi');
    h.dropRpcRow = null; h.rpcError = { code: '57014', message: 'canceling statement' };
    await expect(run()).rejects.toMatchObject({ code: '57014' });
    h.rpcError = null; h.readError = { code: '42501', message: 'denied' };
    await expect(run()).rejects.toMatchObject({ code: '42501' });
    h.readError = null; h.user = null;
    await expect(run()).rejects.toThrow('Not authenticated');
  });
});
