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
  status: 'APPROVED', adjustment_review_status: 'NONE', remaining_amount: 100, total_amount: 100,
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
  it('trừ hoá đơn đầu vắt tháng và các khoảng của cùng hợp đồng, kể cả sau khi đổi phòng', () => {
    const invoices = [invoice('middle', {
      status: 'PAID', room_id: 'previous', invoice_items: [rent('2024-02-08', '2024-02-20'), rent('2024-02-01', '2024-02-03')],
    })];
    const next = rentInvoice.parse({ ...first(end), id: 'next', billing_month: '2024-03',
      invoice_items: [rent('2024-02-21', '2024-03-01')] });
    expect(review({ invoices, otherRent: [first('2024-02-07'), next] })).toEqual([]);
    const gap = review({ invoices, otherRent: [first('2024-02-05')] });
    expect(gap).toHaveLength(1);
    expect(gap[0]).toMatchObject({ buildingId: 'house', roomName: 'Phòng A', contractId: 'lease', kind: 'rent' });
    expect(gap[0].detail).toContain('6–7, 21–29');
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
  const issues = review({ invoices: [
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
  expect(issues[1].detail).toContain('70 đ');
  expect(issues[3].detail).toContain('9 đ');
  expect(new Set(issues.map(i => i.key)).size).toBe(issues.length);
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
    { ...meter, id: 'outside', buildingId: 'outside' }], readings: [{ meterId: 'power', day: end }] };
  const current = review({ today: end, rooms: [], meters });
  expect(current).toMatchObject([{ kind: 'meter', detail: expect.stringContaining('nước') }]);
  expect(current[0].detail).toContain('chưa đến ngày ghi');
  expect(review({ rooms: [], meters })[0].label).toMatch(/thiếu chỉ số/i);
});
