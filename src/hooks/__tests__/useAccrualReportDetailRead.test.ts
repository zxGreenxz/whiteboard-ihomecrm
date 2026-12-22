import { beforeEach, describe, expect, it, vi } from 'vitest';
// useQuery is replaced by an options collector below; invoke the query factory.
import { useAccrualMonthReport as accrualQueryOptions } from '../useAccrualReport';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  rows: { nonInvoice: [] as Record<string, unknown>[], invoice: [] as Record<string, unknown>[] },
  cap: 1000,
  calls: 0,
  transportError: false,
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => options }));
vi.mock('@/hooks/income-expenses/detailRead', () => ({ loadIncomeExpenseDetails: mocks.load }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  // Hai nguồn: phiếu gắn hoá đơn, và MỘT truy vấn cho phiếu không gắn hoá đơn (có kỳ giao tháng, hoặc lập trong tháng).
  from: () => {
    let selected = '';
    let counted = false;
    const builder = {
      select: (value: string, options?: { count?: string }) => { selected = value; counted = options?.count === 'exact'; return builder; },
      is: () => builder, or: () => builder, in: () => builder, eq: () => builder,
      not: () => builder, gte: () => builder, lte: () => builder, order: () => builder,
      range: async (from: number, to: number) => {
        mocks.calls += 1;
        if (mocks.transportError) return { data: null, error: new Error('Network unavailable') };
        const source = selected.includes('invoice:invoices') ? mocks.rows.invoice : mocks.rows.nonInvoice;
        return { data: source.slice(from, Math.min(to + 1, from + mocks.cap)), error: null, count: counted ? source.length : null };
      },
    };
    return builder;
  },
} }));

const base = (id = 'v1') => ({ id, organization_id: 'org1', name: 'Chi phí', type: 'EXPENSE',
  voucher_date: '2026-09-22', approval_status: 'APPROVED', building_id: 'b1', building: null,
  room_id: null, invoice_id: null, total_amount: 900, business_result_accounting: null, items: [] });
const full = (id = 'v1') => ({ ...base(id), building_name: '950NK',
  detail_read: { complete: true, expected_item_count: 1 },
  items: [{ id: `${id}-item`, income_expense_type_id: 't1', type_name: 'Thu chi khác', category: 'Khác',
    is_deposit: false, accounting_class: 'PNL', amount: 900, quantity: 1, unit_price: 900,
    start_date: '2026-09-01', end_date: '2026-09-30' }] });

/** Phiếu ứng viên kèm kỳ của một hạng mục, như quan hệ nhúng `items` trả về. */
const withItem = (id: string, start: string | null, end: string | null, voucherDate = '2026-09-22') =>
  ({ ...base(id), voucher_date: voucherDate, items: [{ id: `${id}-item`, start_date: start, end_date: end }] });

const run = () => (accrualQueryOptions('2026-09', {}) as unknown as {
  queryFn: () => Promise<{ totalExpense: number; rows: { typeName: string; buildingName: string | null }[] }>;
}).queryFn();

beforeEach(() => {
  mocks.rows = { nonInvoice: [], invoice: [] };
  mocks.calls = 0;
  mocks.cap = 1000;
  mocks.transportError = false;
  mocks.load.mockReset().mockImplementation(async (_org: string, ids: string[]) => ids.map(id => full(id)));
});

describe('báo cáo dùng chi tiết phiếu đầy đủ', () => {
  it('lỗi tải danh sách phải báo chưa đủ dữ liệu', async () => {
    mocks.transportError = true;
    await expect(run()).rejects.toThrow('Network unavailable');
    expect(mocks.load).not.toHaveBeenCalled();
  });
  it('hiển thị đúng hạng mục và tên tòa khi quan hệ nhúng bị thiếu nhãn', async () => {
    mocks.rows.nonInvoice = [{ ...base(), items: [{ id: 'v1-item', amount: 900, start_date: null, end_date: null }] }];
    const result = await run();
    expect(result.totalExpense).toBe(900);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ typeName: 'Thu chi khác', buildingName: '950NK' });
    expect(mocks.load).toHaveBeenCalledWith('org1', ['v1']);
  });

  it('không biến lỗi đọc hạng mục thành phiếu không có hạng mục', async () => {
    mocks.rows.nonInvoice = [base()];
    mocks.load.mockRejectedValue(new Error('Không tải đủ chi tiết phiếu'));
    await expect(run()).rejects.toThrow('Không tải đủ chi tiết phiếu');
  });

  it('giữ total_amount của phiếu thực sự không có hạng mục', async () => {
    mocks.rows.nonInvoice = [base()];
    mocks.load.mockResolvedValue([{ ...base(), building_name: '950NK',
      detail_read: { complete: true, expected_item_count: 0 } }]);
    const result = await run();
    expect(result.totalExpense).toBe(900);
    expect(result.rows[0]).toMatchObject({ typeName: 'Không có hạng mục', buildingName: '950NK' });
  });

  it('không bỏ sót trang khi server trả ít hơn kích thước yêu cầu', async () => {
    mocks.cap = 1;
    mocks.rows.nonInvoice = [withItem('v1', '2026-09-01', '2026-09-30'), withItem('v2', '2026-09-01', '2026-09-30')];
    expect((await run()).totalExpense).toBe(1800);
  });

  it.each([
    { approval_status: 'CANCELLED' }, { building_id: 'b2' }, { room_id: 'r2' }, { invoice_id: 'invoice-new' },
  ])('không dùng phiếu đã đổi phạm vi trong lúc đọc: %j', async (change) => {
    mocks.rows.nonInvoice = [withItem('v1', '2026-09-01', '2026-09-30')];
    mocks.load.mockResolvedValue([{ ...full(), ...change }]);
    await expect(run()).rejects.toThrow('Phiếu đã thay đổi trong lúc tải báo cáo');
  });

  it('mở báo cáo chỉ tốn hai lệnh chọn phiếu, không đọc thêm trang rỗng', async () => {
    mocks.rows.nonInvoice = [withItem('v1', '2026-09-01', '2026-09-30')];
    await run();
    expect(mocks.calls).toBe(2);
  });

  it('phiếu lập tháng khác nhưng hạng mục có kỳ giao tháng vẫn được tính', async () => {
    mocks.rows.nonInvoice = [withItem('v1', '2026-09-01', '2026-09-30', '2026-08-02')];
    mocks.load.mockResolvedValue([{ ...full(), voucher_date: '2026-08-02' }]);
    expect((await run()).totalExpense).toBe(900);
  });

  it('phiếu lập trong tháng nhưng mọi hạng mục thuộc kỳ khác thì không tính vào tháng này', async () => {
    mocks.rows.nonInvoice = [withItem('v1', '2026-08-01', '2026-08-31')];
    const other = full();
    mocks.load.mockResolvedValue([{ ...other, items: [{ ...other.items[0], start_date: '2026-08-01', end_date: '2026-08-31' }] }]);
    const result = await run();
    expect(result.totalExpense).toBe(0);
    expect(result.rows).toHaveLength(0);
  });
});
