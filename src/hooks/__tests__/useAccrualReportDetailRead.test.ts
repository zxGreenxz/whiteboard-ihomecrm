import { beforeEach, describe, expect, it, vi } from 'vitest';
// useQuery is replaced by an options collector below; invoke the query factory.
import { useAccrualMonthReport as accrualQueryOptions } from '../useAccrualReport';

const mocks = vi.hoisted(() => ({
  calls: [] as { name: string; args: Record<string, unknown> }[],
  reply: { data: null as unknown, error: null as unknown },
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => options }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: async (name: string, args: Record<string, unknown>) => { mocks.calls.push({ name, args }); return mocks.reply; },
} }));

const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [ORG, TOA, LOAI, HD] = [1, 2, 3, 4].map(u);
const item = (n: number, patch: Record<string, unknown> = {}) => ({ id: u(900 + n), income_expense_type_id: LOAI, type_name: 'Thu chi khác',
  category: 'Khác', is_deposit: false, accounting_class: 'PNL', amount: 900, quantity: 1, unit_price: 900,
  start_date: '2026-09-01', end_date: '2026-09-30', ...patch });
const phieu = (n: number, patch: Record<string, unknown> = {}) => ({ branch: 'PERIOD', id: u(100 + n), organization_id: ORG, code: `PC${n}`,
  name: 'Chi phí', type: 'EXPENSE', voucher_date: '2026-09-22', approval_status: 'APPROVED', business_result_accounting: null,
  building_id: TOA, building_name: '950NK', room_id: null, room_name: null, invoice_id: null, total_amount: 900,
  expected_item_count: 1, items_complete: true, issues: [], items: [item(n)], ...patch });
const trong = (n: number, patch: Record<string, unknown> = {}) => phieu(n, { branch: 'DATED', expected_item_count: 0, items: [], ...patch });
const tra = (rows: unknown[], patch: Record<string, unknown> = {}) => { mocks.reply = { data: { month: '2026-09', expected: rows.length, rows, ...patch }, error: null }; };

type Row = { itemId: string; typeName: string; buildingName: string | null; income: number; expense: number; voucherId: string };
const run = (filters: Record<string, unknown> = {}, opts?: { businessResultOnly?: boolean }) =>
  (accrualQueryOptions('2026-09', filters, opts) as unknown as {
    queryFn: () => Promise<{ totalIncome: number; totalExpense: number; rows: Row[] }>;
  }).queryFn();

beforeEach(() => { mocks.calls = []; tra([]); });

describe('một lệnh đọc cả tháng', () => {
  it('gửi đúng một lệnh với đủ bộ lọc', async () => {
    await run({ building_ids: [TOA], room_id: u(50), type: 'EXPENSE', approval_status: 'ALL_ACTIVE' }, { businessResultOnly: true });
    expect(mocks.calls).toEqual([{ name: 'profit_report_month_rows_v1', args: { p_month: '2026-09', p_building_ids: [TOA], p_room_ids: [u(50)],
      p_type: 'EXPENSE', p_approval: 'ALL_ACTIVE', p_business_result_only: true } }]);
  });

  it('một toà nằm ngoài danh sách toà thì không khớp phiếu nào, không thành "mọi toà"', async () => {
    await run({ building_ids: [TOA], building_id: u(77) });
    expect(mocks.calls[0].args.p_building_ids).toEqual(['00000000-0000-0000-0000-000000000000']);
  });
});

describe('báo cáo dùng chi tiết phiếu đầy đủ', () => {
  it('hiển thị đúng hạng mục và tên tòa', async () => {
    tra([phieu(1)]);
    const result = await run();
    expect(result.totalExpense).toBe(900);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ typeName: 'Thu chi khác', buildingName: '950NK' });
  });

  it('chia kỳ nhiều tháng, chỉ lấy phần của tháng đang xem', async () => {
    tra([phieu(1, { items: [item(1, { start_date: '2026-08-01', end_date: '2026-10-31' })] })]);
    expect((await run()).totalExpense).toBe(300);
  });

  it('phiếu gắn hoá đơn cộng trọn vào tháng hoá đơn, bỏ hạng mục cọc', async () => {
    tra([phieu(1, { branch: 'INVOICE', type: 'INCOME', invoice_id: HD, voucher_date: '2026-10-03', total_amount: 1400, expected_item_count: 2,
      items: [item(1), item(2, { amount: 500, is_deposit: true, accounting_class: 'NON_PNL' })] })]);
    const result = await run({}, { businessResultOnly: true });
    expect(result.totalIncome).toBe(900);
    expect(result.rows.map((r) => r.itemId)).toEqual([u(901)]);
  });

  it('giữ total_amount của phiếu thực sự không có hạng mục', async () => {
    tra([trong(1)]);
    const result = await run();
    expect(result.totalExpense).toBe(900);
    expect(result.rows[0]).toMatchObject({ typeName: 'Không có hạng mục', buildingName: '950NK' });
  });

  it('phiếu chỉ có ngày trong tháng mà hạng mục thuộc kỳ khác thì không cộng', async () => {
    tra([phieu(1, { branch: 'DATED', items: [item(1, { start_date: '2026-11-01', end_date: '2026-11-30' })] })]);
    expect(await run()).toMatchObject({ totalExpense: 0, rows: [] });
  });
});

describe('thiếu dữ liệu thì báo lỗi, không cộng thiếu', () => {
  it('lỗi máy chủ', async () => {
    const error = new Error('Network unavailable');
    mocks.reply = { data: null, error };
    await expect(run()).rejects.toBe(error);
  });

  it.each([
    ['thiếu phiếu so với số máy chủ đếm', [phieu(1)], { expected: 2 }],
    ['trùng phiếu', [phieu(1), phieu(1)], {}],
    ['sai tháng', [phieu(1)], { month: '2026-08' }],
    ['hạng mục bị che', [trong(1, { items_complete: false })], {}],
    ['đếm hạng mục không khớp', [phieu(1, { expected_item_count: 2 })], {}],
    ['có vấn đề máy chủ nêu', [phieu(1, { issues: ['TYPE_MISSING'] })], {}],
    ['có toà mà mất tên toà', [phieu(1, { building_name: null })], {}],
    ['số tiền hỏng', [phieu(1, { items: [item(1, { amount: null })] })], {}],
    ['nhánh hoá đơn mà không có hoá đơn', [phieu(1, { branch: 'INVOICE' })], {}],
  ])('%s', async (_ten, rows, patch) => {
    tra(rows, patch);
    await expect(run()).rejects.toThrow(/Không tải đủ/);
  });
});
