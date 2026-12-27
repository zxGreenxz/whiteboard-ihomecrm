import { beforeEach, expect, it, vi } from 'vitest';
import { useProfitVerification as verificationQueryOptions, type ProfitVerificationData } from '../useProfitVerification';

const mocks = vi.hoisted(() => ({ calls: [] as [string, Record<string, unknown>][], reply: { data: null as unknown, error: null as unknown } }));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => options }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: async (name: string, args: Record<string, unknown>) => { mocks.calls.push([name, args]); return mocks.reply; },
} }));

type Options = Parameters<typeof verificationQueryOptions>[0];
const read = (over: Partial<Options> = {}) => (verificationQueryOptions({
  ym: '2026-09', buildingIds: ['b1'], pnlOnly: true, accrualMode: true, ...over,
}) as unknown as { queryFn: () => Promise<ProfitVerificationData> }).queryFn();

const stats = (over: Record<string, number> = {}) => ({ cash_income: 0, cash_expense: 0, internal_income: 0, internal_expense: 0,
  pending_income: 0, pending_expense: 0, pending_count: 0, pending_total: 0, ...over });
const goi = {
  approved: stats({ cash_income: 1000, cash_expense: 400, pending_count: 2, pending_total: 30, pending_income: 10, pending_expense: 20 }),
  kqkd: stats({ cash_income: 900, cash_expense: 350, pending_income: 10, pending_expense: 20 }),
  cancelled: stats({ cash_income: 5, cash_expense: 6 }),
  engine: [{ building_id: 'b1', building_name: 'Toà A', revenue: '910', expense: 370 }, { building_id: 'b1', building_name: 'Toà A', revenue: 90, expense: 30 }],
};

beforeEach(() => { mocks.calls = []; mocks.reply = { data: goi, error: null }; });

// Không-KQKD = mọi khoản đã duyệt (gồm phiếu chưa chọn sổ) − KQKD: 1010 − 900 và 420 − 350.
it('một lệnh cho bốn lượt thống kê; engine cộng dồn theo toà', async () => {
  const out = await read();
  expect(mocks.calls).toEqual([['profit_report_verification_v1', expect.objectContaining({
    p_month: '2026-09', p_building_ids: ['b1'], p_type: undefined, p_pnl_only: true, p_accrual: true })]]);
  expect(out).toMatchObject({ nonKqkdIncome: 110, nonKqkdExpense: 70, noBookCount: 2, noBookTotal: 30, noBookIncome: 10, noBookExpense: 20,
    cancelled: { income: 5, expense: 6 } });
  expect(out.fa).toMatchObject({ income: 1000, expense: 400 });
  expect([...(out.fa?.byBuilding ?? [])]).toEqual([['b1', { name: 'Toà A', income: 1000, expense: 400 }]]);
});

it('tắt KQKD hoặc dồn tích thì không có số engine; lọc một chiều gửi đúng loại', async () => {
  mocks.reply = { data: { ...goi, kqkd: null, engine: null }, error: null };
  expect(await read({ pnlOnly: false, voucherType: 'INCOME' })).toMatchObject({ fa: null, nonKqkdIncome: 0, nonKqkdExpense: 0 });
  expect(mocks.calls[0]?.[1]).toMatchObject({ p_type: 'INCOME', p_pnl_only: false });
});

it.each<[string, unknown]>([
  ['thiếu dòng đã duyệt', { ...goi, approved: null }],
  ['thiếu dòng KQKD', { ...goi, kqkd: null }],
  ['engine không phải danh sách', { ...goi, engine: null }],
  ['engine có số hỏng', { ...goi, engine: [{ building_id: 'b1', building_name: 'Toà A', revenue: null, expense: 1 }] }],
])('%s: báo chưa tải được, không thành 0 đồng', async (_ten, data) => {
  mocks.reply = { data, error: null };
  await expect(read()).rejects.toBeTruthy();
});
