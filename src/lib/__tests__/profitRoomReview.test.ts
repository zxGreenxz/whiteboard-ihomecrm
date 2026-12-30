import { expect, it } from 'vitest';
import { buildRoomReview, incomeRoomsForPeriod, roomReminder, type RoomReviewSources } from '../profitRoomReview';
import { buildProfitIncomeIssues, incomeInvoice, incomeRoom } from '../profitIncomeReview';
import { buildVacantRoomNotes, type RoomNoteContractRow } from '../vacantRoomNotes';

const period = '2024-02-01';
const source = { organization_id: 'org', building_id: 'a' };
const room = incomeRoom.parse({ ...source, id: 'r', name: '201', contracts: [] });
const raw = { ...source, id: 'r', name: '201', status: 'VACANT', building_name: 'Nhà A' };
const history = { room_id: 'r', contract_number: 'HD01', id: 'c', status: 'TERMINATED', start_date: '2024-01-01',
  start_billing_date: '2024-01-01', end_date: '2024-06-01', actual_end_date: '2024-02-20' };
const next = { ...history, id: 'new', status: 'ACTIVE', start_date: '2024-02-28', start_billing_date: '2024-03-01', actual_end_date: null };
const notesOf = (contracts: RoomNoteContractRow[], status = 'VACANT') => buildVacantRoomNotes({
  contracts, rooms: [{ ...raw, status }], transfers: [], invoices: [], terminations: [],
}, '2024-02-29', true);

const inv = { ...source, room_id: 'r', contract_id: 'c', billing_month: '2024-02', status: 'APPROVED',
  kind: 'MONTHLY', total_amount: 500, paid_amount: 0, remaining_amount: 500, invoice_items: [],
  adjustment_review_status: 'NONE', adjustment_revision: 0 };

it('một phòng có hai hoá đơn, nợ chuyển kỳ chỉ tính ở kỳ gốc. Hoá đơn đang sửa vẫn có mục rà riêng', () => {
  const invoices = [
    incomeInvoice.parse({ ...inv, id: 'p', paid_amount: 300, status: 'PARTIAL_PAID', remaining_amount: 200,
      due_date: '2024-02-10', is_overdue: true, adjustment_review_status: 'PENDING' }),
    incomeInvoice.parse({ ...inv, id: 'u' }), incomeInvoice.parse({ ...inv, id: 'carry' }),
  ];
  const issues = buildProfitIncomeIssues({ period, today: '2024-02-15', rooms: [room], invoices,
    effectiveDebt: new Map([['p', 200], ['u', 400], ['carry', 0]]), rentBuildingIds: [], meterBuildingIds: [] });
  const result = buildRoomReview(period, '2024-02-15', [], issues, { rooms: [room], invoices, debtComplete: true });
  expect(result.debtRooms).toBe(1);
  expect(result.outstanding).toBe(600);
  expect(result.overdue).toBe(1);
  expect(result.debt.map(i => [i.label, i.amount])).toEqual([['Thu một phần', 200], ['Chưa thu', 400]]);
  expect(result.adjustment.map(i => i.invoiceId)).toEqual(['p']);
});

it('trống theo hồ sơ cuối tháng và thiếu biên bản là hai việc, phòng đã có khách mới không tính trống', () => {
  const show = (contracts: RoomNoteContractRow[], status?: string) => buildRoomReview(period, '2024-03-09', [], [], {
    rooms: [room], notes: notesOf(contracts, status), debtComplete: true });
  const vacancy = show([history]);
  expect(vacancy.vacant[0].detail).toContain('Trống 9 ngày từ 20/02');
  expect(vacancy.missing).toEqual([]);
  expect(vacancy.outstanding).toBe(0);
  for (const status of ['RESERVED', 'MAINTENANCE', 'UNAVAILABLE']) expect(show([history], status).vacant).toEqual([]);
  const rooms = [incomeRoom.parse({ ...room, contracts: [{ ...next, signed_date: '2024-02-28',
    expected_move_out_date: null, rent_price: 300, contract_terminations: null }] })];
  const changed = buildRoomReview(period, '2024-02-28', [], [], {
    rooms, notes: notesOf([history, next]), debtComplete: true });
  expect(changed.missing).toEqual([]);
  expect(changed.vacant).toEqual([]);
  expect(changed.futureBilling[0].detail).toContain('28/02/2024 · Tính tiền từ 01/03/2024');
});

it('chưa tới lịch chỉ theo dõi, quá ngày mới nhắc, chốt sớm vẫn rà đủ theo bộ kiểm riêng', () => {
  const notes = notesOf([{ ...next, start_date: period, start_billing_date: period }]);
  const rules = [{ buildingId: 'a', feeCategory: 'invoice', dueDay: 15 }, { buildingId: 'a', feeCategory: 'meter', dueDay: 31 }];
  const data: RoomReviewSources = { notes, rooms: [room], debtComplete: true };
  const meter = { kind: 'meter' as const, buildingId: 'a', key: '1', what: 'điện', label: '', detail: '' };
  const check = (today: string) => buildRoomReview(period, today, rules, [meter], data);
  expect(check('2024-02-15').waiting.map(row => row.label)).toEqual([
    'Chưa đến hạn lập hoá đơn tiền phòng', 'Chưa đến hạn ghi chỉ số điện',
  ]);
  expect(check('2024-02-16').missing).toHaveLength(1);
  expect(check('2024-02-29').meter).toHaveLength(0);
  expect(check('2024-02-29').waiting[0].detail).toContain('29/02/2024');
  expect(check('2024-03-01').meter).toHaveLength(1);
  expect(roomReminder(period, '2024-02-16', rules, 'other', 'invoice')).toMatchObject({ alert: false, label: 'Chưa ghi nhận' });
  expect(roomReminder(period, '2024-03-01', [], 'a', 'meter').alert).toBe(true);
  expect(roomReminder(period, '2024-02-15', undefined, 'a', 'invoice').timing).toContain('Chưa kiểm');
});

it('không lấy ngày phiếu làm kỳ hoá đơn, không nhận nhầm phòng, toà, năm hoặc phiếu không thu tiền', () => {
  const invoices = [incomeInvoice.parse({ ...inv, id: 'hd' })];
  const row = { roomId: 'r', buildingId: 'a', amount: 100, invoiceId: 'hd' };
  for (const changed of [{ roomId: 'other' }, { buildingId: 'other' }, { invoiceId: 'old' },
    { debtInvoiceMonth: 1 }, { amount: 0 }]) {
    expect(incomeRoomsForPeriod([{ ...row, ...changed }], period, invoices).invoicedIncomeRooms.size).toBe(0);
  }
  expect(incomeRoomsForPeriod([row], '2025-02-01', invoices).invoicedIncomeRooms.size).toBe(0);
  expect(incomeRoomsForPeriod([row], period, undefined).invoicedIncomeRooms.size).toBe(0);
  expect(incomeRoomsForPeriod([{ ...row, invoiceId: null }], period, invoices))
    .toEqual({ anyIncomeRooms: new Set(['r']), invoicedIncomeRooms: new Set() });
});

it('kỳ phân bổ nhận đúng khoản khi chưa tải hoặc thiếu quyền xem hoá đơn, vẫn loại nợ cũ và đối chiếu khi có dữ liệu', () => {
  const row = { roomId: 'r', buildingId: 'a', invoiceId: 'hd', amount: 100 };
  const valid = { anyIncomeRooms: new Set(['r']), invoicedIncomeRooms: new Set(['r']) };
  const empty = { anyIncomeRooms: new Set(), invoicedIncomeRooms: new Set() };
  for (const invoices of [undefined, []]) {
    expect(incomeRoomsForPeriod([row], period, invoices, true)).toEqual(valid);
    expect(incomeRoomsForPeriod([{ ...row, debtInvoiceMonth: 1 }], period, invoices, true)).toEqual(empty);
    expect(incomeRoomsForPeriod([row], period, invoices, false)).toEqual(empty);
  }
  const invoice = incomeInvoice.parse({ ...inv, id: 'hd' });
  expect(incomeRoomsForPeriod([row], period, [invoice], true)).toEqual(valid);
  for (const changed of [{ room_id: 'other' }, { building_id: 'other' }, { billing_month: '2023-02' }]) {
    expect(incomeRoomsForPeriod([row], period, [{ ...invoice, ...changed }], true)).toEqual(empty);
  }
});

it('không nhắc thiếu khi dòng thu trong kỳ đã gắn hoá đơn, vẫn giữ nợ phải thu', () => {
  const notes = notesOf([{ ...next, start_date: period, start_billing_date: period }]);
  const invoices = [incomeInvoice.parse({ ...inv, id: 'hd' })];
  const issues = buildProfitIncomeIssues({ period, today: '2024-03-01', rooms: [room], invoices,
    effectiveDebt: new Map([['hd', 500]]), rentBuildingIds: [], meterBuildingIds: [] });
  const data = { notes, rooms: [room], invoices, debtComplete: true };
  expect(buildRoomReview(period, '2024-03-01', [], issues, data).missing).toHaveLength(1);
  const { invoicedIncomeRooms } = incomeRoomsForPeriod(['old', 'hd'].map(invoiceId =>
    ({ roomId: 'r', buildingId: 'a', amount: 100, invoiceId })), period, invoices);
  const result = buildRoomReview(period, '2024-03-01', [], issues, data, invoicedIncomeRooms);
  expect(result.missing).toEqual([]);
  expect(result.outstanding).toBe(500);
  expect(buildRoomReview(period, period, [], issues, data, invoicedIncomeRooms).waiting).toEqual([]);
});

it('mỗi hoá đơn nháp hoặc chờ duyệt được rà riêng, không cộng nợ, không lộ tên phòng thiếu quyền', () => {
  const invoices = [incomeInvoice.parse({ ...inv, id: 'draft', status: 'DRAFT' }),
    incomeInvoice.parse({ ...inv, id: 'wait', status: 'PENDING_APPROVAL', room_id: 'other' })];
  const issues = buildProfitIncomeIssues({ period, today: period, rooms: [room], invoices,
    effectiveDebt: new Map([['draft', 500], ['wait', 500]]), rentBuildingIds: [], meterBuildingIds: [] });
  const result = buildRoomReview(period, period, [], issues, { rooms: [room], invoices, debtComplete: true });
  expect(result.drafts.map(d => [d.invoiceId, d.label, d.roomName])).toEqual([
    ['draft', 'Hoá đơn nháp', '201'], ['wait', 'Hoá đơn chờ duyệt', undefined],
  ]);
  expect(result.debt).toEqual([]);
  expect(result.outstanding).toBe(0);
});
