import { describe, expect, it } from 'vitest';
import { recurringExpenseTypes, reviewCommissions, reviewRecurringExpenses } from '../profitExpenseReview';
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

  it('đổi phiếu hoặc đổi tiền hoa hồng thì số liệu của cảnh báo đổi theo, đổi thứ tự thì không', () => {
    const basis = (...vouchers: CommissionVoucherCheck[]) => review([check('DUPLICATE', vouchers)]).issues[0].basis;
    const hai = basis(linked(6), linked(7));
    expect(basis(linked(7), linked(6))).toBe(hai);
    expect(basis(linked(6), linked(8))).not.toBe(hai);
    expect(basis(linked(6), { ...linked(7), voucher: { ...linked(7).voucher, total_amount: 99 } })).not.toBe(hai);
    const roi = (total_amount: number) => review([check('ONE', [linked(6)])], { orphans: [{ ...voucher, total_amount }] }).issues[0].basis;
    expect(roi(10)).not.toBe(roi(20));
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
    expect(result.errors).toHaveLength(1);
    expect(result.errors.join()).toContain('xác minh');
    expect(review([check('ONE', [linked(6)])], { postingReadFailed: true })).toEqual({ issues: [], errors: [] });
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

const type = { id: id(20), organization_id: org, name: 'Bảo dưỡng máy bơm', category: null, fee_category: null };
const internet = { ...type, id: id(21), name: 'Internet', fee_category: 'internet' };
const item = { accounting_class: 'PNL', income_expense_type_id: type.id, amount: 100, start_date: null, end_date: null };
const fixed = { ...item, income_expense_type_id: internet.id };
const parent = {
  id: id(10), organization_id: org, building_id: building, code: 'GOC-MAU', repeat_parent_id: null,
  voucher_date: '2028-01-15', business_result_accounting: null, items: [item],
};
const child = { ...parent, id: id(11), repeat_parent_id: parent.id, voucher_date: '2028-02-15' };
const due = { building_id: building, parent_id: parent.id, due_date: '2028-02-15', child_id: null };
const withChild = { ...due, child_id: child.id };
const recurring = (rows: unknown, schedules: Parameters<typeof reviewRecurringExpenses>[2] = [due],
  types: unknown = [type, internet]) =>
  reviewRecurringExpenses(org, building, schedules, rows, recurringExpenseTypes(org, types));

describe('Lịch chi theo từng lần lặp của bộ sinh', () => {
  it('cùng gốc, mỗi lần lặp đối chiếu riêng kể cả khi dời ngày chi nhưng vẫn phân bổ vào tháng 2', () => {
    const earlier = { ...due, due_date: '2028-02-08' };
    const allocated = { ...item, start_date: '2028-02-29', end_date: '2028-03-31' };
    const result = recurring([parent, { ...child, voucher_date: '2028-03-01', items: [allocated] }], [earlier, withChild]);
    expect(result.unverified).toBe(false);
    expect(result.issues).toMatchObject([{ kind: 'expense', buildingId: building, voucherId: parent.id,
      key: `recurring:${parent.id}:2028-02-08`, detail: expect.stringContaining('08/02/2028') }]);
    expect(recurring([parent], [earlier, due]).issues).toHaveLength(2);
  });

  it('dời ngày chi sang tháng 3 khi không có đủ kỳ phân bổ thì tháng 2 chưa khớp', () => {
    for (const line of [item, { ...item, start_date: '2028-02-01' }, { ...item, end_date: '2028-02-29' }]) {
      const moved = { ...child, voucher_date: '2028-03-01', items: [line] };
      expect(recurring([parent, moved], [withChild]).issues).toMatchObject([{
        label: 'Hạng mục chi định kỳ chưa khớp', detail: expect.stringContaining('ngày chi'),
      }]);
    }
  });

  it('dời kỳ phân bổ sang tháng 3 dù ngày chi và mã bảo dưỡng vẫn đúng thì tháng 2 chưa khớp', () => {
    const march = { ...item, start_date: '2028-03-01', end_date: '2028-03-31' };
    const moved = { ...child, items: [march, fixed] };
    const result = recurring([parent, moved], [withChild]);
    expect(result.unverified).toBe(false);
    expect(result.issues).toMatchObject([{
      label: 'Hạng mục chi định kỳ chưa khớp', detail: expect.stringContaining(type.name),
    }]);
    expect(result.issues[0].detail).toContain('kỳ phân bổ');
    expect(result.issues[0].detail).toContain('02/2028');
    expect(recurring([parent, { ...child, items: [march, item] }], [withChild]).issues).toEqual([]);
  });

  it('không tính hạng mục có phần phân bổ bằng 0 trong tháng cần chốt', () => {
    const rounded = { ...item, amount: '1', start_date: '2028-01-31', end_date: '2028-02-29' };
    for (const line of [rounded, { ...item, amount: 0 }]) {
      expect(recurring([parent, { ...child, items: [line] }], [withChild]).issues).toHaveLength(1);
    }
  });

  it.each(FIXED_FEE_KINDS)('lọc riêng dòng $key và phát hiện hạng mục còn thiếu trên phiếu con', ({ key }) => {
    const types = [type, { ...internet, name: 'Tên khác', fee_category: key }];
    const mixed = { ...parent, items: [fixed, item] };
    expect(recurring([{ ...parent, items: [fixed] }], [due], types).issues).toEqual([]);
    expect(recurring([mixed], [due], types).issues).toHaveLength(1);
    const result = recurring([mixed, { ...child, items: [fixed] }], [withChild], types);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].label).toContain('chưa khớp');
    expect(result.issues[0].detail).toContain(type.name);
    expect(result.issues[0].detail).not.toContain('Tên khác');
    expect(recurring([mixed, child], [withChild], types)).toEqual({ issues: [], unverified: false });
  });

  it('khi công ty đã gắn khóa, dòng cùng tên khác mã vẫn cần đối chiếu', () => {
    const sameName = { ...type, name: 'Internet' };
    expect(recurring([parent], [due], [sameName]).issues).toEqual([]);
    expect(recurring([parent, { ...child, items: [fixed] }], [withChild], [sameName, internet]).issues).toHaveLength(1);
  });
  it('một dòng con không thể khớp hai dòng gốc cùng mã', () => {
    expect(recurring([{ ...parent, items: [item, item] }, child], [withChild]).issues).toHaveLength(1);
  });
  it.each(['Tiền nhà', 'Tiền điện', 'Internet', 'HHMG', 'Thưởng nóng Sale'])('bỏ hạng mục %s chưa gắn khóa', name => {
    expect(recurring([parent], [due], [{ ...type, name }]).issues).toEqual([]);
  });
  it('xét kết quả kinh doanh theo từng dòng và ưu tiên cờ của phiếu', () => {
    const deposit = { ...item, accounting_class: 'DEPOSIT' };
    expect(recurring([{ ...parent, items: [fixed, deposit] }]).issues).toEqual([]);
    expect(recurring([{ ...parent, business_result_accounting: false }]).issues).toEqual([]);
    expect(recurring([{ ...parent, items: [deposit], business_result_accounting: true }]).issues).toHaveLength(1);
    expect(recurring([parent, { ...child, business_result_accounting: false }], [withChild]).issues).toHaveLength(1);
  });
  it.each([{ organization_id: id(99) }, { building_id: id(99) }, { items: [] }, { items: [{ ...item, income_expense_type_id: null }] }])(
    'không coi phiếu sai phạm vi hoặc thiếu dữ liệu là danh sách rỗng %j', patch => {
      expect(() => recurring([{ ...parent, ...patch }])).toThrow();
      expect(() => recurring([parent, { ...child, ...patch }], [withChild])).toThrow();
    });
  it('không nhận lịch khác tòa hoặc danh mục khác công ty', () => {
    expect(() => recurring([parent], [{ ...due, building_id: id(9) }])).toThrow();
    expect(() => recurring([parent], [due], [{ ...type, organization_id: id(9) }])).toThrow();
  });
  it('phiếu bị ẩn hoặc sai liên kết không được suy thành thiếu chi', () => {
    const unknown = { issues: [], unverified: true };
    expect(recurring([])).toEqual(unknown);
    expect(recurring([parent], [withChild])).toEqual(unknown);
    expect(recurring([parent, { ...child, repeat_parent_id: id(99) }], [withChild])).toEqual(unknown);
    expect(recurring([parent], [due], [])).toEqual(unknown);
    expect(recurring([parent, { ...child, items: [fixed] }], [withChild], [type])).toEqual(unknown);
    expect(recurring([{ ...parent, repeat_parent_id: id(99) }])).toEqual(unknown);
  });
});
