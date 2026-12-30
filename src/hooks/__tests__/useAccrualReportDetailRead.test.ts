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

type Row = { itemId: string; typeName: string; buildingName: string | null; income: number; expense: number; voucherId: string; countedInProfit: boolean };
type KetQua = { totalIncome: number; totalExpense: number; pendingIncome: number; pendingExpense: number; pendingCount: number; rows: Row[] };
const run = (filters: Record<string, unknown> = {}, opts?: { businessResultOnly?: boolean }, month = '2026-09') =>
  (accrualQueryOptions(month, filters, opts) as unknown as { queryFn: () => Promise<KetQua> }).queryFn();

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
  it('ghi rõ thu nợ của tháng cũ và chỉ cộng một lần ở kỳ đã ghi', async () => {
    tra([phieu(1, { branch: 'INVOICE', type: 'INCOME', invoice_id: HD, name: 'Thu tiền phòng',
      invoice_month: '2026-08', profit_recognition_month: '2026-09' })]);
    const result = await run();
    expect(result.totalIncome).toBe(900);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ voucherName: 'Thu tiền phòng', debtInvoiceMonth: 8, income: 900 });
  });

  it('nếu máy trả nhầm phiếu đã ghi sang tháng khác thì không cộng nhầm', async () => {
    tra([phieu(1, { branch: 'INVOICE', type: 'INCOME', invoice_id: HD,
      invoice_month: '2026-09', profit_recognition_month: '2026-10' })]);
    await expect(run()).rejects.toThrow('Kỳ ghi nhận của phiếu khác tháng báo cáo');
  });

  it('hiển thị đúng hạng mục và tên tòa', async () => {
    tra([phieu(1)]);
    const result = await run();
    expect(result.totalExpense).toBe(900);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ typeName: 'Thu chi khác', buildingName: '950NK' });
  });

  it('chia kỳ nhiều tháng, chỉ lấy phần của tháng đang xem', async () => {
    tra([phieu(1, { items: [item(1, { start_date: '2026-08-01', end_date: '2026-10-31' })] })]);
    const result = await run();
    expect(result.totalExpense).toBe(300);
    expect(result.rows[0]).toMatchObject({ expense: 300, organizationId: ORG,
      originalAmount: 900, originalStart: '2026-08-01', originalEnd: '2026-10-31' });
  });

  it('không điền kỳ ghi nhận thay kỳ gốc còn trống của dòng chi', async () => {
    tra([phieu(1, { branch: 'INVOICE', invoice_id: HD, items: [item(1, { start_date: null, end_date: null })] })]);
    expect((await run()).rows[0]).toMatchObject({ expense: 900, startDate: '2026-09-01',
      endDate: '2026-09-30', originalAmount: 900, originalStart: null, originalEnd: null });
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

// Lợi nhuận theo tháng phát sinh: từ kỳ 12/2026 phiếu chi Chưa chi đã trừ vào lợi nhuận. Máy chủ quyết
// từng phiếu bằng cột counted_in_profit, web chỉ đọc.
describe('phần chưa nằm trong lợi nhuận theo counted_in_profit', () => {
  const ky = (thang: string, cuoi: string) => ({ start_date: `${thang}-01`, end_date: `${thang}-${cuoi}` });
  const docThang = async (thang: string, rows: unknown[]) => { tra(rows, { month: thang }); return run({}, undefined, thang); };
  const chuaChi = (n: number, thang: string, cuoi: string, patch: Record<string, unknown> = {}) =>
    phieu(n, { approval_status: 'UNAPPROVED', items: [item(n, ky(thang, cuoi))], ...patch });

  it('T11 (luật cũ): phiếu chi Chưa chi vẫn cộng vào tổng nhưng nằm ở phần chưa tính', async () => {
    const r = await docThang('2026-11', [
      chuaChi(1, '2026-11', '30', { counted_in_profit: false }),
      phieu(2, { counted_in_profit: true, items: [item(2, ky('2026-11', '30'))] }),
    ]);
    expect(r).toMatchObject({ totalExpense: 1800, pendingExpense: 900, pendingIncome: 0, pendingCount: 1 });
    expect(r.rows.map((x) => x.countedInProfit)).toEqual([false, true]);
  });

  it('T12 (luật mới): phiếu chi Chưa chi đã tính vào lợi nhuận, không còn phần chưa tính', async () => {
    const r = await docThang('2026-12', [chuaChi(1, '2026-12', '31', { counted_in_profit: true })]);
    expect(r).toMatchObject({ totalExpense: 900, pendingExpense: 0, pendingCount: 0 });
  });

  it('phiếu T12 bấm Chi trong T1 ⇒ số của tháng 12 không đổi đồng nào', async () => {
    const so = ({ rows, ...r }: KetQua) => ({ ...r, dong: rows.map((x) => [x.expense, x.countedInProfit]) });
    const truoc = await docThang('2026-12', [chuaChi(1, '2026-12', '31', { counted_in_profit: true })]);
    const sau = await docThang('2026-12', [phieu(1, { counted_in_profit: true, items: [item(1, ky('2026-12', '31'))] })]);
    expect(so(sau)).toEqual(so(truoc));
  });

  it('T12: phiếu thu chờ thu và phiếu chi đang cần rà vẫn nằm ngoài lợi nhuận', async () => {
    const r = await docThang('2026-12', [
      chuaChi(1, '2026-12', '31', { type: 'INCOME', counted_in_profit: false }),
      chuaChi(2, '2026-12', '31', { counted_in_profit: false }),
    ]);
    expect(r).toMatchObject({ pendingIncome: 900, pendingExpense: 900, pendingCount: 2 });
  });

  it('máy chủ chưa trả cột counted_in_profit ⇒ như cũ: chỉ phiếu đã duyệt được tính', async () => {
    const r = await docThang('2026-12', [chuaChi(1, '2026-12', '31'), phieu(2, { items: [item(2, ky('2026-12', '31'))] })]);
    expect(r).toMatchObject({ totalExpense: 1800, pendingExpense: 900, pendingCount: 1 });
    expect(r.rows.map((x) => x.countedInProfit)).toEqual([false, true]);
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
