import { describe, expect, it } from 'vitest';
import { dueExpenseSchedules, reviewCommissions, reviewRecurringExpenses } from '../profitExpenseReview';
import type { CommissionCheckVoucher, CommissionVoucherCheck, ProfitCommissionCheck } from '../profitCommissionChecks';
import { FIXED_FEE_KINDS } from '../profitReportChecks';

const id = (n: number) => `01000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const org = id(1), building = id(2), roomId = id(3);
const scope = { organizationId: org, buildingIds: [building], period: '2028-02-01' };
const contract = {
  id: id(4), organization_id: org, contract_number: 'HD-MAU', status: 'ACTIVE',
  room_id: roomId, room: { id: roomId, name: 'P-MAU', building_id: building, building: null },
  start_date: '2028-02-29', signed_date: '2028-01-20',
};
const voucher: CommissionCheckVoucher = {
  id: id(5), code: 'PC-MAU', contract_id: null, room_id: roomId, organization_id: org, building_id: building,
  type: 'EXPENSE', commission_kind: 'broker', approval_status: 'UNAPPROVED', deleted_at: null,
  voucher_date: '2028-02-01', total_amount: 10, posting_status: 'UNPOSTED', active_posting_id_v2: null,
  system_source: null, invoice_id: null, invoice: null, business_result_accounting: null, items: [],
};
const linked = (n: number): CommissionVoucherCheck => ({
  voucher: { ...voucher, id: id(n), contract_id: contract.id, voucher_date: '2028-01-15' },
  status: 'unpaid', postedOn: null, conflict: false, periods: ['01/2028'],
});
const check = (state: ProfitCommissionCheck['state'], vouchers: CommissionVoucherCheck[] = []): ProfitCommissionCheck =>
  ({ contract, state, vouchers, reason: null, complete: true });
const review = (rows: ProfitCommissionCheck[], overrides: Partial<Parameters<typeof reviewCommissions>[1]> = {}) =>
  reviewCommissions(scope, { rows, orphans: [], completeVisibility: true, postingReadFailed: false, ...overrides });

describe('Hoa hồng theo hợp đồng', () => {
  it('tách phiếu chưa gắn khỏi hợp đồng thiếu phiếu, chỉ lấy một lần mỗi mã', () => {
    const row = check('MISSING');
    const { issues, errors } = review([row, row], { orphans: [voucher, voucher, { ...voucher, id: id(8), voucher_date: '2028-01-31' }] });
    expect(errors).toEqual([]);
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatchObject({ kind: 'commission', buildingId: building, roomId, roomName: 'P-MAU',
      contractId: contract.id, label: expect.stringMatching(/Chưa có phiếu hoa hồng/), detail: expect.stringContaining('HD-MAU') });
    expect(issues[0].voucherId).toBeUndefined();
    expect(issues[1]).toMatchObject({ kind: 'commission', buildingId: building, roomId, roomName: 'P-MAU',
      voucherId: voucher.id, label: expect.stringContaining('chưa gắn'), detail: expect.stringContaining('PC-MAU') });
    expect(issues[1].contractId).toBeUndefined();
    expect(issues[0].key).not.toBe(issues[1].key);
  });

  it('phiếu ở kỳ khác vẫn đủ để phát hiện trùng, giới hạn quyền chỉ nói số tối thiểu', () => {
    const row = check('DUPLICATE', [linked(6), linked(7)]);
    expect(review([row]).issues[0].label).toMatch(/2 phiếu.*trùng/);
    const result = review([row, check('MISSING')], { completeVisibility: false });
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].label).toContain('ít nhất 2');
    expect(result.errors.join()).toContain('quyền');
  });

  it('không báo lại phiếu chưa chi, miễn hoa hồng hoặc đã xử lý bằng hỗ trợ tiền thuê', () => {
    expect(review([check('ONE', [linked(6)]), check('NOT_APPLICABLE'), check('SETTLED_BY_SUPPORT')]))
      .toEqual({ issues: [], errors: [] });
  });

  it('tách nguồn trống, đọc bị hạn chế, chưa xác minh và lỗi ngày ghi sổ', () => {
    expect(review([])).toEqual({ issues: [], errors: [] });
    expect(review([], { completeVisibility: false }).errors.join()).toContain('quyền');
    const result = review([check('UNVERIFIED'), { ...check('MISSING'), complete: false }], { postingReadFailed: true });
    expect(result.issues).toEqual([]);
    expect(result.errors).toHaveLength(2);
    expect(result.errors.join()).toContain('ghi sổ');
  });

  it.each([
    { organization_id: id(9) }, { room_id: id(9) }, { room: { ...contract.room, building_id: id(9) } },
    { start_date: '2028-01-31' }, { start_date: '2028-03-01' },
  ])('không dùng hợp đồng sai phạm vi %j, kể cả để gán phòng cho phiếu rời', patch => {
    const result = review([{ ...check('MISSING'), contract: { ...contract, ...patch } }], { orphans: [voucher] });
    expect(result.issues).toEqual([]);
    expect(result.errors).toHaveLength(1);
  });

  it.each([{ organization_id: id(9) }, { building_id: id(9) }, { room_id: id(9) }, { voucher_date: null }])(
    'không hiển thị phiếu rời chưa xác minh được phạm vi %j', patch => {
      const result = review([check('NOT_APPLICABLE')], { orphans: [{ ...voucher, ...patch }] });
      expect(result.issues).toEqual([]);
      expect(result.errors).toHaveLength(1);
    });

  it('trạng thái chi chưa rõ không được suy thành phiếu thiếu hoặc đã kiểm xong', () => {
    const result = review([check('ONE', [{ ...linked(6), status: 'unknown' }])]);
    expect(result.errors).toHaveLength(1);
    expect(result.issues).toEqual([]);
  });

  it('không gộp phiếu của tòa khác vào số trùng của hợp đồng', () => {
    const other = linked(7);
    other.voucher.building_id = id(9);
    const result = review([check('DUPLICATE', [linked(6), other])]);
    expect(result.issues).toEqual([]);
    expect(result.errors).toHaveLength(1);
  });
});

const type = { organization_id: org, name: 'Bảo dưỡng máy bơm', category: null, fee_category: null };
const item = { accounting_class: 'PNL', expense_type: type };
const parent = {
  id: id(10), organization_id: org, building_id: building, code: 'GOC-MAU', repeat_next_date: '2028-02-15',
  repeat_remaining: 1, repeat_infinity: false, business_result_accounting: null, items: [item],
};
const due = (rows: unknown) => dueExpenseSchedules(scope, '2028-02-29', rows);
const child = { organization_id: org, building_id: building, repeat_parent_id: parent.id,
  items: [{ start_date: '2028-02-01', end_date: '2028-02-29' }] };

describe('Lịch chi có ngày đến hạn rõ ràng', () => {
  it('đối chiếu theo đúng phiếu gốc và kỳ, kể cả ngày thực chi đã dời', () => {
    const parents = due([parent, { ...parent, id: id(11), repeat_remaining: 0, repeat_infinity: true }]);
    const result = reviewRecurringExpenses(parents, [{ ...child, voucher_date: '2028-03-01' }]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ kind: 'expense', buildingId: building, voucherId: id(11),
      label: expect.stringContaining('đến hạn'), detail: expect.stringContaining('15/02/2028') });
    expect(result[0].detail).not.toMatch(/thiếu|chưa lập/i);
    expect(reviewRecurringExpenses([parents[0]], [{ ...child, items: [{ start_date: '2028-02-08', end_date: '2028-02-08' }] }])).toHaveLength(1);
    expect(reviewRecurringExpenses([parents[0]], [child, child])).toEqual([]);
  });

  it.each(FIXED_FEE_KINDS)('bỏ lịch có khoản cố định $key dù gộp nhiều dòng', ({ key }) => {
    expect(due([{ ...parent, items: [item, { ...item, expense_type: { ...type, fee_category: key } }] }])).toEqual([]);
  });
  it.each(['Tiền nhà', 'Tiền điện', 'Internet', 'HHMG', 'Thưởng nóng Sale'])('bỏ hạng mục %s chưa gắn khóa', name => {
    expect(due([{ ...parent, items: [{ ...item, expense_type: { ...type, name } }] }])).toEqual([]);
  });
  it('bỏ lịch hết lượt và khoản ngoài kết quả kinh doanh', () => {
    const deposit = { ...parent, items: [{ ...item, accounting_class: 'DEPOSIT' }] };
    expect(due([{ ...parent, repeat_remaining: 0 }, { ...parent, business_result_accounting: false }, deposit])).toEqual([]);
    expect(due([{ ...deposit, business_result_accounting: true }])).toHaveLength(1);
  });
  it.each([
    { organization_id: id(99) }, { building_id: id(99) }, { repeat_next_date: '2028-01-31' },
    { repeat_next_date: '2028-03-01' }, { repeat_next_date: null }, { items: [] },
    { items: [{ ...item, expense_type: null }] },
    { items: [{ ...item, expense_type: { ...type, organization_id: id(99) } }] },
  ])('không coi lịch thiếu dữ liệu hoặc sai phạm vi là danh sách rỗng %j', patch => {
    expect(() => due([{ ...parent, ...patch }])).toThrow();
  });
  it('không coi lỗi đọc phiếu con là thiếu phiếu', () => {
    const parents = due([parent]);
    expect(() => reviewRecurringExpenses(parents, null)).toThrow();
    expect(() => reviewRecurringExpenses(parents, [{ ...child, repeat_parent_id: id(99) }])).toThrow();
    expect(() => reviewRecurringExpenses(parents, [{ ...child, building_id: id(99) }])).toThrow();
    expect(() => reviewRecurringExpenses(parents, [{ ...child, organization_id: id(99) }])).toThrow();
  });
});
