import { describe, expect, it } from 'vitest';
import type { VacantRoomNote } from '@/hooks/reports/types';
import { buildProfitIncomeIssues, incomeInvoice, incomeRoom, rentInvoice } from '../profitIncomeReview';

const scope = { organization_id: 'org', building_id: 'house' };
const period = '2024-02-01';
const end = '2024-02-29';
const lease = {
  id: 'lease', status: 'ACTIVE', signed_date: '2024-01-15', start_date: '2024-01-16', start_billing_date: null,
  end_date: '2024-05-31', actual_end_date: null, expected_move_out_date: null, rent_price: 100, contract_terminations: [],
};
const room = (changes = {}) => incomeRoom.parse({
  ...scope, id: 'room', name: 'Phòng A', contracts: [{ ...lease, ...changes }],
});
const rent = (from_date: string | null, to_date: string | null) => ({ type: 'RENT', from_date, to_date });
const invoice = (id: string, changes = {}) => incomeInvoice.parse({
  ...scope, id, room_id: 'room', contract_id: 'lease', billing_month: '2024-02', kind: 'MONTHLY',
  status: 'APPROVED', adjustment_review_status: 'NONE', adjustment_revision: 0, remaining_amount: 100, total_amount: 100,
  paid_amount: 0, invoice_items: [rent(null, null)], ...changes,
});
const first = (to: string) => rentInvoice.parse({
  ...scope, id: 'first', billing_month: '2024-01', contract_id: 'lease', invoice_items: [rent('2024-01-16', to)],
});

type Data = Parameters<typeof buildProfitIncomeIssues>[0];
const review = (changes: Partial<Data> = {}) => buildProfitIncomeIssues({
  period, today: '2024-03-01', rentBuildingIds: ['house'], meterBuildingIds: ['house'],
  rooms: [room()], invoices: [], otherRent: [], ...changes,
});

describe('Ngày tính tiền thuê', () => {
  it('đổi giá thuê, chứng từ hoặc tiền trên dòng đã tính phải rà lại dù cùng ngày thiếu', () => {
    const baseline = invoice('a', { invoice_items: [{ ...rent(period, '2024-02-09'), id: 'a1', amount: 50 }] });
    const across = first('2024-02-03');
    const facts = (current = baseline, previous = across, price = 100) =>
      review({ rooms: [room({ rent_price: price })], invoices: [current], otherRent: [previous] });
    const saved = facts();
    expect(saved).toHaveLength(2);
    for (const change of [facts(baseline, across, 101), facts({ ...baseline, id: 'b' }), facts(baseline, { ...across, id: 'c' }),
      facts({ ...baseline, invoice_items: [{ ...baseline.invoice_items[0], amount: 51 }] })]) {
      expect(change.map(i => i.detail)).toEqual(saved.map(i => i.detail));
      expect(change[0].basis).not.toBe(saved[0].basis);
      expect(change[1].basis).not.toBe(saved[1].basis);
    }
  });

  it('trừ hoá đơn đầu vắt tháng và các khoảng của cùng hợp đồng, kể cả sau khi đổi phòng', () => {
    const invoices = [invoice('middle', {
      status: 'PAID', room_id: 'previous', invoice_items: [rent('2024-02-08', '2024-02-20'), rent('2024-02-01', '2024-02-03')],
    })];
    const next = rentInvoice.parse({ ...first(end), id: 'next', billing_month: '2024-03',
      invoice_items: [rent('2024-02-21', '2024-03-01')] });
    const overlap = review({ invoices, otherRent: [first('2024-02-07'), next] });
    expect(overlap).toMatchObject([{ kind: 'rent', contractId: 'lease', label: 'Trùng ngày tính tiền thuê' }]);
    expect(overlap[0].detail).toContain('1–3 tháng 02/2024');
    const gap = review({ invoices, otherRent: [first('2024-02-05')] });
    expect(gap).toHaveLength(2);
    expect(gap[0]).toEqual(overlap[0]);
    expect(gap[1]).toMatchObject({ buildingId: 'house', roomName: 'Phòng A', contractId: 'lease', kind: 'rent' });
    expect(gap[1].detail).toContain('6–7, 21–29');
    expect(gap[1].key).not.toBe(gap[0].key);
  });

  it('chỉ báo ngày trùng của nhiều hoá đơn khác nhau trong khoảng tính tiền của hợp đồng', () => {
    const same = invoice('same', { status: 'PAID', invoice_items: [rent(null, null), rent(period, end)] });
    const rooms = [room({ start_billing_date: '2024-02-03', actual_end_date: '2024-02-28' })];
    expect(review({ rooms, invoices: [same, same, invoice('other', { contract_id: 'other' })] })).toEqual([]);
    const second = invoice('second', { status: 'PAID', invoice_items: [
      rent(period, '2024-02-03'), rent('2024-02-26', end),
    ] });
    expect(review({ rooms, invoices: [same, second] })).toMatchObject([
      { kind: 'rent', detail: expect.stringContaining('3, 26–28 tháng') },
    ]);
  });

  it('dòng không có khoảng chỉ phủ kỳ hoá đơn, không lấy tiền thuê của khách khác cùng phòng', () => {
    const old = { ...first(end), invoice_items: invoice('old').invoice_items };
    const invoices = [invoice('other', { contract_id: 'other', status: 'PAID' })];
    expect(review({ invoices, otherRent: [old] })[0].detail).toContain('1–29');
    expect(review({ invoices: [invoice('current', { status: 'PAID' })] })).toEqual([]);
  });

  it('rà dòng thuê trên hoá đơn chỉ có dịch vụ khi không được hoá đơn khác phủ', () => {
    const invoices = [invoice('service', { status: 'PAID', invoice_items: [] })];
    expect(review({ invoices })).toMatchObject([{ kind: 'rent', invoiceId: 'service' }]);
    expect(review({ invoices, otherRent: [first(end)] })).toEqual([]);
  });

  it.each([
    { status: 'DRAFT' }, { signed_date: null }, { signed_date: '2024-03-02' }, { rent_price: 0 },
    { start_billing_date: '2024-03-01' }, { actual_end_date: '2024-01-31' }, { status: 'TRANSFERRED' },
    { status: 'TERMINATED', actual_end_date: '2024-02-10', contract_terminations: [{
      status: 'COMPLETED', approved_at: '2024-02-11', actual_move_out_date: '2024-02-10', prorated_rent: 0, outstanding_debt: 0,
    }] },
  ])('không báo oan với hợp đồng %o', changes => {
    expect(review({ rooms: [room(changes)] })).toEqual([]);
  });

  it('cắt theo ngày bắt đầu tính tiền và ưu tiên ngày trả thật trước ngày dự kiến', () => {
    const fields = { start_date: '2024-02-04', start_billing_date: '2024-02-06', expected_move_out_date: '2024-02-20' };
    expect(review({ rooms: [room(fields)] })[0].detail).toContain('6–20');
    expect(review({ rooms: [room({ ...fields, actual_end_date: '2024-02-23' })] })[0].detail).toContain('6–23');
  });

  it('không kết luận thiếu khi chưa thấy đủ dữ liệu hoặc thiếu quyền', () => {
    expect(review({ invoices: undefined })).toEqual([]);
    expect(review({ otherRent: undefined })).toEqual([]);
    expect(review({ rooms: undefined })).toEqual([]);
    expect(review({ rentBuildingIds: [] })).toEqual([]);
    expect(() => incomeInvoice.parse({ ...invoice('broken'), invoice_items: null })).toThrow();
    expect(() => incomeRoom.parse({ ...room(), contracts: null })).toThrow();
  });
});

it('nợ theo từng hoá đơn chưa thu hoặc thu một phần, chỉnh sửa chờ rà có khoá riêng', () => {
  const effectiveDebt = new Map([['open', 100], ['partial', 20], ['overdue', 9], ['done', 0], ['other-month', 50]]);
  const issues = review({ effectiveDebt, otherRent: undefined, invoices: [
    invoice('open'), invoice('partial', { status: 'PARTIAL_PAID', remaining_amount: null, paid_amount: 30,
      adjustment_review_status: 'PENDING' }),
    invoice('overdue', { status: 'OVERDUE', remaining_amount: '9', paid_amount: '1' }),
    invoice('adjusted', { status: 'PAID', adjustment_review_status: 'PENDING' }),
    invoice('draft', { status: 'DRAFT' }), invoice('pending', { status: 'PENDING_APPROVAL' }),
    invoice('done', { remaining_amount: 0, adjustment_review_status: 'CHECKED' }),
    invoice('other-month', { billing_month: '2024-01', adjustment_review_status: 'PENDING' }),
  ] });
  expect(issues.map(i => [i.kind, i.invoiceId])).toEqual([
    ['debt', 'open'], ['debt', 'partial'], ['adjustment', 'partial'], ['debt', 'overdue'], ['adjustment', 'adjusted'],
  ]);
  expect(issues[0].label).toMatch(/nợ chưa thu/i);
  expect(issues[1].label).toContain('thu một phần');
  expect(issues[1].detail).toContain('20 đ');
  expect(issues[3].detail).toContain('9 đ');
  expect(new Set(issues.map(i => i.key)).size).toBe(issues.length);
});

it('hoá đơn sửa tiếp thì số liệu của cảnh báo đổi theo, dù câu chữ như cũ', () => {
  const lan = (adjustment_revision: number, total_amount: number) => review({ otherRent: undefined, invoices: [
    invoice('sua', { status: 'PAID', adjustment_review_status: 'PENDING', adjustment_revision, total_amount })] })[0];
  const [mot, hai, cungTien] = [lan(1, 500), lan(2, 300), lan(2, 500)];
  expect(hai.detail).toBe(mot.detail);
  expect(new Set([mot.basis, hai.basis, cungTien.basis]).size).toBe(3);
});

it('không dùng dư nợ thô khi không có nguồn nợ thực hoặc khi toàn bộ dư nợ đã tính vào kỳ gốc', () => {
  const invoices = [invoice('carrier', { status: 'PARTIAL_PAID', paid_amount: 50, remaining_amount: 50,
    adjustment_review_status: 'PENDING' })];
  for (const effectiveDebt of [undefined, new Map([['carrier', 0]])]) {
    expect(review({ invoices, effectiveDebt })).toMatchObject([{ kind: 'adjustment', invoiceId: 'carrier' }]);
  }
});

const term = { status: 'COMPLETED', approved_at: '2024-03-01', actual_move_out_date: end,
  prorated_rent: '0', outstanding_debt: 0 };
const ended = { status: 'TERMINATED', actual_end_date: end };
const returns = { pending: new Map(), notes: new Map(), otherRent: undefined };

it('hồ sơ trả phòng đổi ngày, phiên bản hoặc giá không dùng xác nhận cũ dù cùng tháng, cùng loại', () => {
  const item = { roomId: 'room', month: '2024-02', kind: 'FORFEIT' as const, caseId: 'a', version: 1, moveOutOn: period };
  const basis = (changes = {}, rent_price = 100) => review({
    ...returns, rooms: [room({ rent_price })], pending: new Map([['lease', { ...item, ...changes }]]),
  })[0].basis;
  expect(new Set([basis(), basis({ caseId: 'b' }), basis({ version: 2 }), basis({ moveOutOn: end }), basis({}, 120)]).size).toBe(5);
});

it('thanh lý đã chốt tiền thuê và dư nợ bằng 0 chỉ miễn báo thiếu, vẫn rà ngày trùng', () => {
  const rooms = [room({ ...ended, contract_terminations: term })];
  const invoices = ['one', 'two'].map(id => invoice(id, {
    status: 'PAID', paid_amount: 100, remaining_amount: 0, invoice_items: [rent(period, '2024-02-03')],
  }));
  expect(review({ rooms, invoices })).toMatchObject([{
    label: 'Trùng ngày tính tiền thuê', contractId: 'lease', detail: expect.stringContaining('1–3 tháng 02/2024'),
  }]);
});

it('chuẩn hoá thanh lý null, object và mảng, vẫn từ chối thiếu trường hoặc tiền không hợp lệ', () => {
  expect(room({ contract_terminations: null }).contracts[0].contract_terminations).toEqual([]);
  for (const contract_terminations of [term, [term]]) {
    const r = room({ ...ended, contract_terminations });
    expect(r.contracts[0].contract_terminations).toEqual([{ ...term, prorated_rent: 0 }]);
    expect(review({ rooms: [r], pending: new Map() })).toEqual([]);
  }
  expect(() => room({ contract_terminations: undefined })).toThrow();
  expect(() => room({ contract_terminations: { ...term, outstanding_debt: '' } })).toThrow();
});

it('rà ngày cuối tháng kể cả khi đã có hoá đơn, bỏ biên bản huỷ và ưu tiên đúng hồ sơ chờ', () => {
  const rooms = [room({ ...ended, contract_terminations: { ...term, status: 'CANCELLED' } })];
  const input = { ...returns, rooms, invoices: [invoice('last', { status: 'PAID' })] };
  expect(review(input)).toMatchObject([{ kind: 'return', contractId: 'lease', label: 'Chưa có biên bản thanh lý',
    detail: expect.stringContaining('29/02') }]);
  const pending = new Map([['lease', { roomId: 'room', month: '2024-02', kind: 'FORFEIT' as const }]]);
  expect(review({ ...input, pending })).toMatchObject([{ label: 'Trả phòng chờ quyết toán' }]);
  expect(review({ ...input, pending: undefined })).toEqual([]);
  expect(review({ ...input, rentBuildingIds: [] })).toEqual([]);
  expect(review({ ...returns, rooms: [room({ status: 'EXPIRED', end_date: end })] })).toHaveLength(1);
  expect(review({ ...returns, rooms: [room({ ...ended, end_date: end, actual_end_date: '2024-03-01' })] })).toEqual([]);
  expect(review({ ...returns, rooms: [room({ end_date: end })] })).toEqual([]);
});

it('biên bản cuối tháng chưa duyệt chỉ cần rà nếu chưa có hoá đơn, không đoán khi đọc hoá đơn lỗi', () => {
  const rooms = [room({ ...ended, contract_terminations: { ...term, status: 'PENDING', approved_at: null } })];
  expect(review({ ...returns, rooms })).toMatchObject([{ label: 'Thanh lý chưa hoàn tất' }]);
  expect(review({ ...returns, rooms, invoices: [invoice('final', { status: 'PAID' })] })).toEqual([]);
  expect(review({ ...returns, rooms, invoices: undefined })).toEqual([]);
});

it('khớp hồ sơ chờ quyết toán theo phòng, hợp đồng và tháng, kể cả ngày cuối tháng', () => {
  const note = (contractId: string, missingTermination: boolean): VacantRoomNote => ({
    kind: 'ended_unsettled', roomId: 'room', roomName: 'A', buildingId: 'house', buildingName: 'B',
    contractId, endedOn: '2024-02-15', missingTermination,
  });
  const notes = new Map([['one', note('one', true)], ['two', note('two', true)], ['three', note('three', false)]]);
  const item = { roomId: 'room', month: '2024-02', kind: 'FORFEIT' as const };
  const pending = new Map([['one', item], ['last', item], ['two', { ...item, month: '2024-01' }],
    ['three', { ...item, roomId: 'elsewhere' }]]);
  const issues = review({ pending, notes, otherRent: undefined });
  expect(issues.map(i => [i.contractId, i.label])).toEqual([
    ['one', 'Trả phòng chờ quyết toán'], ['last', 'Trả phòng chờ quyết toán'],
    ['two', 'Chưa có biên bản thanh lý'], ['three', 'Thanh lý chưa hoàn tất'],
  ]);
  expect(review({ notes, pending: undefined, otherRent: undefined })).toEqual([]);
});

it('chỉ báo công tơ trong phạm vi chưa có chỉ số, thận trọng tới hết ngày cuối tháng', () => {
  const meter = { id: 'power', roomId: 'room', buildingId: 'house', type: 'ELECTRICITY' };
  const meters = { meters: [meter, { ...meter, id: 'water', type: 'WATER', roomId: null },
    { ...meter, id: 'march', installationDate: '2024-03-01' },
    { ...meter, id: 'outside', buildingId: 'outside' }], readings: [{ meterId: 'power', day: end }] };
  const current = review({ today: end, rooms: [], meters });
  expect(current).toMatchObject([{ kind: 'meter', detail: expect.stringContaining('nước') }]);
  expect(current[0].detail).toContain('chưa đến ngày ghi');
  expect(review({ rooms: [], meters })[0].label).toMatch(/thiếu chỉ số/i);
  const dates = [end, null, '2024-03-01'].map((installationDate, i) => ({ ...meter, id: String(i), installationDate }));
  expect(review({ rooms: [], meters: { meters: dates, readings: [] } }).map(i => i.key))
    .toEqual(['2024-02:house:meter:0', '2024-02:house:meter:1']);
});
