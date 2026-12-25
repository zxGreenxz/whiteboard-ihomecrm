import { describe, expect, it } from 'vitest';
import {
  classifyRooms, expiringModel, forfeitModel, landlordModel, lostRentModel, rentedModel, unpaidFeeModel, unpaidModel, unpaidVoucherModel,
  vacantModel, waitingContractModel, waitingDepositModel,
  type FeeSlot, type HoldFact, type InventoryRoom, type InvoiceFact, type MovementFact,
} from '../metrics';

const TODAY = '2026-12-23';
const MONTH = '2026-12';
const room = (id: string, over: Partial<InventoryRoom> = {}): InventoryRoom => ({
  id, buildingId: 'b1', buildingName: 'Toà A', name: id, price: 5_000_000, status: 'free', preparing: false, availableOn: null,
  depositHold: null, depositHeld: false, lockedBy: null, lockedOn: null, ...over,
});
const hold = (roomId: string, over: Partial<HoldFact> = {}): HoldFact => ({
  id: `h-${roomId}`, roomId, roomName: roomId, buildingId: 'b1', buildingName: 'Toà A', customer: 'Khách', received: 0,
  target: 5_000_000, holdUntil: null, heldOn: TODAY, ...over,
});
const deposit = (over: Partial<NonNullable<InventoryRoom['depositHold']>> = {}): NonNullable<InventoryRoom['depositHold']> =>
  ({ payerName: 'A', heldDays: 2, voucherCount: 1, source: 'hold', roomOccupied: false, ...over });
const stateOf = (rooms: InventoryRoom[], holds: HoldFact[] = []) =>
  Object.fromEntries(classifyRooms(rooms, holds, TODAY).map((item) => [item.id, item.state]));

describe('xếp phòng', () => {
  it('mỗi phòng đúng một tình trạng', () => {
    expect(stateOf([
      room('trong'), room('sap', { status: 'soon' }), room('o', { status: 'rented' }), room('khoa', { status: 'locked', lockedBy: 'LAN' }),
      room('coc', { status: 'rented', depositHold: deposit() }),
      room('hua', { status: 'rented', depositHold: deposit({ voucherCount: 0 }) }),
    ])).toEqual({ trong: 'trong', sap: 'sap-trong', o: 'dang-o', khoa: 'cho-coc', coc: 'cho-ky', hua: 'cho-coc' });
  });

  it('phiếu cọc cũ treo ở phòng đang có khách không phải khách chờ ký', () => {
    expect(stateOf([
      room('treo', { status: 'rented', depositHold: deposit({ source: 'voucher', roomOccupied: true }) }),
      room('trong', { status: 'rented', depositHold: deposit({ source: 'voucher' }) }),
      room('giu', { status: 'rented', depositHold: deposit({ roomOccupied: true }), depositHeld: true }),
    ])).toEqual({ treo: 'dang-o', trong: 'cho-ky', giu: 'cho-ky' });
  });

  it('đủ cọc là chờ ký, thiếu cọc hoặc chưa nhận đồng nào là chờ cọc', () => {
    expect(stateOf([room('a'), room('b'), room('c'), room('d')], [
      hold('a', { received: 5_000_000 }), hold('b', { received: 4_995_000 }), hold('c', { received: 2_000_000 }), hold('d', { target: null }),
    ])).toEqual({ a: 'cho-ky', b: 'cho-ky', c: 'cho-coc', d: 'cho-coc' });
  });

  it('giữ chỗ của phòng ngoài kho vẫn được đếm nhưng không tính là phòng trống', () => {
    const rooms = classifyRooms([room('a')], [hold('ngoai')], TODAY);
    expect(waitingDepositModel(rooms, null).value).toBe(1);
    expect(vacantModel(rooms, null, TODAY).value).toBe(1);
  });
});

describe('phòng trống và tiền bị mất', () => {
  const rooms = classifyRooms([room('1'), room('2', { price: null }), room('3', { preparing: true, price: 3_000_000 }), room('4', { status: 'rented' })], [], TODAY);
  it('đếm cả phòng đang chuẩn bị và nói riêng số đó', () => {
    const model = vacantModel(rooms, [], TODAY);
    expect([model.value, model.preparing]).toEqual([3, 1]);
    expect(model.today?.value).toBe(0);
  });
  it('phòng sắp trống đi riêng, phòng trống sớm đứng trước, không tính vào con số', () => {
    const model = vacantModel(classifyRooms([
      room('trong'), room('muon', { status: 'soon', availableOn: '2027-01-05' }), room('som', { status: 'soon', availableOn: '2026-12-31' }), room('chua', { status: 'soon' }),
    ], [], TODAY), [], TODAY);
    expect([model.value, model.rows.length]).toEqual([1, 1]);
    expect(model.soon?.map((item) => [item.id, item.hint])).toEqual([['room:som', 'còn 8 ngày'], ['room:muon', 'còn 13 ngày'], ['room:chua', undefined]]);
  });
  it('thiếu quyền xem hợp đồng thì bỏ phần hôm nay, không ghi 0', () => {
    expect(vacantModel(rooms, null, TODAY).today).toBeUndefined();
  });
  it('cộng giá niêm yết và nói rõ phòng chưa có giá', () => {
    const model = lostRentModel(rooms);
    expect(model.value).toBe(8_000_000);
    expect(model.note).toContain('1 phòng chưa có giá');
  });
});

it('chờ ký: giữ quá 14 ngày hoặc quá hạn là để quá lâu', () => {
  const rooms = classifyRooms([room('a'), room('b'), room('c')], [
    hold('a', { received: 5_000_000, heldOn: '2026-12-01' }), hold('b', { received: 5_000_000, heldOn: '2026-12-19', holdUntil: '2026-12-20' }), hold('c', { received: 5_000_000 }),
  ], TODAY);
  const model = waitingContractModel(rooms, TODAY);
  expect([model.value, model.overdue, model.today?.value]).toEqual([3, 2, 1]);
});

it('phiếu chưa chi: danh sách bị cắt thì không đếm phiếu để lâu và không chia theo toà', () => {
  const voucher = { id: 'v1', code: 'PC1', amount: 100, name: 'Rác', creator: null, buildingId: 'b1', buildingName: 'Toà A', date: '2026-12-01', createdOn: '2026-12-01' };
  const whole = unpaidVoucherModel([voucher], { count: 1, amount: 100 }, TODAY);
  const cut = unpaidVoucherModel([voucher], { count: 300, amount: 9_000 }, TODAY);
  const labels = (model: typeof whole) => model.facts.map((fact) => fact.label);
  expect(labels(whole)).toContain('Để hơn 7 ngày');
  expect(labels(cut)).not.toContain('Để hơn 7 ngày');
  expect([!!whole.groups, cut.groups, cut.today, cut.value]).toEqual([true, undefined, undefined, 300]);
});

it('cho thuê: một phòng ký hai lần chỉ đếm một, tháng đang xem khớp cột cuối', () => {
  const sign = (key: string, roomId: string, date: string): MovementFact => ({
    key, contractId: key, roomId, roomName: roomId, buildingId: 'b1', buildingName: 'Toà A', customer: 'K', date,
  });
  const model = rentedModel([sign('c1', 'r1', '2026-12-02'), sign('c2', 'r1', TODAY), sign('c3', 'r2', '2026-12-22')], 0, [{ month: '2026-11', rooms: 5 }], '2026-12', TODAY);
  expect(model.value).toBe(2);
  expect(model.trend?.map((point) => point.value)).toEqual([0, 0, 0, 0, 5, 2]);
  expect([model.today?.value, model.today?.yesterday]).toEqual([1, 1]);
});

it('bỏ cọc: chỉ đếm tháng đang xem, cộng tiền giữ lại', () => {
  const fact = (id: string, date: string) => ({ id, roomName: id, buildingId: 'b1', buildingName: 'Toà A', customer: 'K', date, kept: 1_000_000 });
  const model = forfeitModel([fact('1', TODAY), fact('2', '2026-12-01'), fact('3', '2026-11-30')], '2026-12', TODAY);
  expect([model.value, model.side?.value, model.today?.value]).toEqual([2, 2_000_000, 1]);
});

it('bỏ cọc: có hợp đồng thì mở hợp đồng, chỉ có phiếu cọc thì mở phiếu', () => {
  const fact = { roomName: '1', buildingId: 'b1', buildingName: 'Toà A', customer: 'K', date: TODAY, kept: 1 };
  const model = forfeitModel([{ ...fact, id: 'a', contractId: 'c1', voucherId: 'v1' }, { ...fact, id: 'b', voucherId: 'v2' }, { ...fact, id: 'c' }], MONTH, TODAY);
  expect(Object.fromEntries(model.rows.map((item) => [item.id, item.path]))).toEqual({
    'forfeit:a': '/contracts/c1', 'forfeit:b': '/income-expense/voucher/v2', 'forfeit:c': undefined,
  });
});

it('hết hạn: dùng tổng thật của máy chủ chứ không phải số dòng đã tải', () => {
  const model = expiringModel({ rows: [], count: 11 }, { rows: [], count: 300 }, TODAY);
  expect([model.value, model.rowsTotal, model.overdue, model.today]).toEqual([311, 311, 11, undefined]);
  expect(model.facts.map((fact) => fact.label)).not.toContain('Quá hạn lâu nhất');
});

it('chưa thu tiền: phòng hai hoá đơn chỉ xong khi cả hai đã đủ', () => {
  const invoice = (id: string, roomId: string, over: Partial<InvoiceFact>): InvoiceFact => ({
    invoiceKind: 'MONTHLY', invoiceNumber: id, contractId: id, contractNumber: null,
    id, roomId, roomName: roomId, buildingId: 'b1', buildingName: 'Toà A', customer: 'K', remaining: 0, paid: 0, status: 'paid', payments: [], ...over,
  });
  const model = unpaidModel([
    invoice('i1', 'r1', { paid: 100, payments: [{ date: TODAY, amount: 100, method: 'TM' }] }),
    invoice('i2', 'r1', { status: 'partial', paid: 40, remaining: 60 }),
    invoice('i3', 'r2', {}),
  ], MONTH, TODAY);
  expect([model.value, model.side?.value, model.done]).toEqual([1, 60, { 'unpaid:r2': [{ kind: 'invoice', id: 'i3' }] }]);
  expect(model.rows[0]?.group).toBe('dong-thieu');
  expect(model.progress).toMatchObject({ done: 1, total: 2 });
  expect([model.today?.value, model.today?.rows[0]?.amount]).toEqual([1, 100]);
});

describe('khoản phải trả', () => {
  const slot = (over: Partial<FeeSlot>): FeeSlot => ({
    buildingId: 'b1', buildingName: 'Toà A', category: 'rac', categoryLabel: 'Rác', paid: 0, draft: 0, expected: null, notApplicable: false,
    voucherIds: [], payments: [], ...over,
  });
  it('phiếu nháp đứng trước số dự kiến, riêng điện nước thì ngược lại', () => {
    expect(unpaidFeeModel([slot({ draft: 200, expected: 100 })], [], MONTH, TODAY).value).toBe(200);
    expect(unpaidFeeModel([slot({ draft: 200, expected: 100, preferExpected: true })], [], MONTH, TODAY).value).toBe(100);
  });
  it('không áp dụng thì bỏ qua, chưa có số tiền thì nói là chưa có', () => {
    const model = unpaidFeeModel([slot({ notApplicable: true, expected: 999 }), slot({ category: 'net' })], [], MONTH, TODAY);
    expect(model.value).toBe(0);
    expect(model.note).toBe('1 khoản, 1 chưa có số tiền');
    expect(model.rows[0]?.amount).toBeUndefined();
  });
  it('bảo trì chưa chi tính vào còn phải trả, bảo trì đã trả hôm nay tính vào hôm nay', () => {
    const work = { buildingId: 'b1', buildingName: 'Toà A', date: TODAY };
    const model = unpaidFeeModel([], [{ ...work, id: 'w1', amount: 300, pending: true }, { ...work, id: 'w2', amount: 50, pending: false }], MONTH, TODAY);
    expect([model.value, model.today?.value]).toEqual([300, 50]);
  });
  it('tiền nhà: mỗi toà một khối, toà đã trả đứng trước', () => {
    const model = landlordModel([slot({ expected: 400 }), slot({ buildingId: 'b2', buildingName: 'Toà B', paid: 700, voucherIds: ['v7'] })], MONTH, TODAY);
    expect(model.done).toEqual({ 'rent:b2': [{ kind: 'voucher', id: 'v7' }] });
    expect([model.value, model.blocks?.map((block) => block.done)]).toEqual([400, [true, false]]);
  });
});
