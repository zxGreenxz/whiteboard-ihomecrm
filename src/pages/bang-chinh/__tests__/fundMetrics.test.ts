import { describe, expect, it } from 'vitest';
import { diffTile, markOf } from '../changeTracker';
import {
  attendanceModel, cashModel, exitModel, holdingModel, materialModel, meterModel, networkModel, oldDebtModel, overdueModel, profitModel,
  salaryModel, uninvoicedModel, type CashbookFact, type DebtFact, type HolderFact, type JobFact, type SalaryFact, type SiteFact,
} from '../fundMetrics';

const TODAY = '2026-12-23';
const book = (id: string, balance: number | null, holder = 'LAN'): CashbookFact => ({ id, name: `Sổ ${id}`, holder, balance });

describe('tiền trong quỹ', () => {
  it('chỉ trừ khoản phải trả khỏi tiền công ty, nhóm người giữ không gộp sổ chủ nhà', () => {
    const model = cashModel([book('a', 300), book('b', -50), { ...book('c', 100), landlordBuilding: 'Toà thử' },
      { ...book('d', 40), landlordBuilding: 'Toà khác' }], { owed: { rent: 100, fees: 100, unknown: 0 }, today: null, before: null });
    expect(model.value).toBe(250);
    expect(model.groups?.map(g => g.value)).toEqual([250]);
    expect(model.side?.value).toBe(50);
    expect(model.landlord?.value).toBe(140);
    expect(model.facts).toContainEqual({ label: 'Tổng mọi sổ', value: '390 ₫' });
    expect(model.rows.map(row => row.group)).toEqual(['company','company','landlord','landlord']);
    expect(model.rows[2].detail).toContain('Toà thử');
    expect(cashModel([book('a', 100)], null).landlord).toBeUndefined();
  });
  const whole = { owed: { rent: 200, fees: 250, unknown: 1 }, today: { into: 70, out: 20 }, before: { into: 5, out: 0 } };
  it('cộng mọi sổ kể cả sổ âm, gộp theo người giữ, trừ khoản sắp trả và nói rõ còn khoản chưa có số tiền', () => {
    const model = cashModel([book('a', 300), book('b', -50), book('c', 100, 'MINH')], whole);
    expect(model.value).toBe(350);
    expect(model.groups?.map((group) => [group.label, group.value])).toEqual([['LAN', 250], ['MINH', 100]]);
    expect(model.side).toMatchObject({ value: -100, label: 'còn lại nếu trả hết tháng này, chưa kể 1 khoản chưa có số tiền' });
    expect(model.owed?.unknown).toBe(1);
    expect(model.today).toMatchObject({ value: 70 });
    expect(model.facts.slice(0, 4).map((fact) => fact.value)).toEqual(['70 ₫', '20 ₫', '5 ₫', '0 ₫']);
  });
  it('chỉ xem được vài sổ thì không đem trừ khoản phải trả và nói rõ là số của các sổ đó', () => {
    const model = cashModel([book('a', 300), book('b', null)], null);
    expect([model.value, model.rows.length, model.note]).toEqual([300, 1, 'trong 1 sổ bạn xem được, thiếu 1 sổ không được xem số dư']);
    expect([model.owed, model.side, model.today]).toEqual([undefined, undefined, undefined]);
    expect(model.idle).toBeTruthy();
  });
});

describe('quản lý đang cầm tiền', () => {
  const holder = (accountId: string, balance: number, lastHandover: string | null): HolderFact =>
    ({ accountId, book: accountId, holder: accountId, balance, lastHandover });
  const handover = (day: string, amount: number) => ({ id: day, giver: 'A', receiver: 'B', day, amount });
  it('chỉ cộng tiền dương, sổ âm vẫn nằm trong danh sách, quá bảy ngày thì nhắc', () => {
    const model = holdingModel([holder('a', 100, '2026-12-10'), holder('b', -30, null), holder('c', 40, TODAY), holder('d', 0, null)],
      [handover(TODAY, 12), handover('2026-12-22', 9)], 60, TODAY);
    expect(model.value).toBe(140);
    expect(model.rows.map((row) => [row.id, !!row.late])).toEqual([['holder:a', true], ['holder:c', false], ['holder:b', false]]);
    expect(model.today).toMatchObject({ value: 12, yesterday: 9 });
  });
});

it('lương: người chưa chốt vẫn tính vào số phải trả nhưng ghi rõ là tạm tính; chốt mà hết tiền là xong', () => {
  const person = (id: string, over: Partial<SalaryFact>): SalaryFact => ({ id, name: id, locked: true, takehome: 10, paid: 0, remaining: 10, ...over });
  const model = salaryModel([person('a', {}), person('b', { paid: 10, remaining: 0 }), person('c', { locked: false, remaining: 7 })], '2026-11');
  expect(model.value).toBe(17);
  expect(model.progress).toMatchObject({ done: 1, total: 3 });
  expect(model.rows.find((row) => row.id === 'salary:c')?.detail).toContain('tạm tính');
  expect(model.idle).toBe('Lương tháng 11, mới chốt 2 trên 3 người');
});

it('chờ quyết toán: chờ lâu đứng trước; danh sách bị cắt thì không chia theo toà', () => {
  const exit = (id: string, leftOn: string) => ({ id, contractId: id, roomName: id, buildingId: 'b', buildingName: 'Toà A', customer: 'Khách', leftOn });
  const model = exitModel([exit('1', TODAY), exit('2', '2026-12-10')], 2, TODAY);
  expect(model.rows.map((row) => [row.hint, row.late])).toEqual([['chờ 13 ngày', true], ['hôm nay', false]]);
  expect(model.today?.value).toBe(1);
  const cut = exitModel([exit('1', TODAY)], 300, TODAY);
  expect([cut.value, cut.rowsTotal, cut.groups, cut.today]).toEqual([300, 300, undefined, undefined]);
});

describe('nợ các tháng trước', () => {
  const debt = (id: string, month: string, owed: number, over: Partial<DebtFact> = {}): DebtFact =>
    ({ id, month, owed, roomId: 'r1', roomName: '101', buildingId: 'b', buildingName: 'Toà A', customer: 'AN', ...over });
  it('gộp theo phòng và khách, cột «Cũ hơn» ôm hết phần trước năm tháng gần nhất', () => {
    const model = oldDebtModel([
      debt('i1', '2026-11', 100), debt('i2', '2026-10', 50), debt('i3', '2026-03', 30), debt('i4', '2026-06', 20), debt('i5', '2026-11', 5, { customer: 'BINH' }),
    ], [], TODAY);
    expect([model.value, model.rows.length]).toEqual([205, 2]);
    expect(model.trend?.map((point) => [point.label, point.value])).toEqual([['Cũ hơn', 50], ['T7', 0], ['T8', 0], ['T9', 0], ['T10', 50], ['T11', 100 + 5]]);
    expect(model.trend?.reduce((all, point) => all + point.value, 0)).toBe(model.value);
  });
  it('không còn nợ cũ hơn thì đủ sáu tháng', () => {
    expect(oldDebtModel([debt('i1', '2026-06', 10)], [], TODAY).trend?.map((point) => point.label)).toEqual(['T6', 'T7', 'T8', 'T9', 'T10', 'T11']);
  });
});

it('lợi nhuận: toà lỗ đứng đầu, toà không có thu chi thì bỏ qua', () => {
  const row = (buildingId: string, income: number, expense: number) => ({ buildingId, buildingName: buildingId, income, expense });
  const model = profitModel([row('A', 100, 40), row('B', 10, 30), row('C', 0, 0)], '2026-12', TODAY);
  expect([model.value, model.rows.map((item) => item.label)]).toEqual([40, ['B', 'A']]);
  expect(model.pair?.map((item) => item.value)).toEqual([110, 70]);
});

it('tách lãi và lỗ đúng kỳ, giữ số thu chi cả toà và ghi tạm tính khi còn mở', () => {
  const building = { buildingId: 'a', buildingName: 'A', income: 100, expense: 36 };
  const share = { building_id: 'a', period_month: '2026-12-01', profit: 64, status: 'OPEN' as const,
    manager_share: 9.6, landlord_share: 54.4 };
  const m = profitModel([building], '2026-12', TODAY, [share, { ...share, building_id: 'b' }]);
  expect(m.value).toBeCloseTo(9.6);
  expect(m.landlord?.value).toBe(54.4);
  expect(m.landlord?.companyLabel).toContain('tạm tính');
  expect(m.rows[0].amount).toBe(64);
  expect(m.rows[0].detail).toMatch(/^Công ty được/);
  expect(m.pair?.map(p => p.value)).toEqual([100,36]);
  const loss = profitModel([{ ...building, expense: 110 }], '2026-12', TODAY,
    [{ ...share, profit: -10, manager_share: 0, landlord_share: -10 }]);
  expect(loss.value).toBe(0);
  expect(loss.landlord?.value).toBe(-10);
});

it('công tơ: chỉ đếm công tơ chưa ghi; chỉ số của công tơ đã bỏ không tính vào hôm nay', () => {
  const meter = (id: string, buildingId = 'b1') => ({ id, type: 'ELECTRICITY', buildingId, buildingName: buildingId, roomId: id });
  const model = meterModel([meter('1'), meter('2'), meter('3', 'b2')], [{ meterId: '1', day: TODAY }, { meterId: '3', day: '2026-12-22' }, { meterId: 'bo', day: TODAY }], TODAY);
  expect([model.value, model.progress?.done, model.today?.value, model.today?.yesterday]).toEqual([1, 2, 1, 1]);
  expect(Object.keys(model.done ?? {})).toEqual(['meters:b2']);
  // Toà chỉ còn thiếu nước thì hộp ghi số mở ra ở mục nước.
  const kinds = meterModel([meter('1'), { ...meter('2'), type: 'WATER' }, { ...meter('3', 'b2'), type: 'WATER' }], [], TODAY);
  expect(kinds.rows.map((item) => [item.buildingId, item.group])).toEqual([['b1', 'dien'], ['b2', 'nuoc']]);
});

it('lập xong hoá đơn của một phòng là tin «đã lập», không phải «không còn phải lập»', () => {
  const room = (roomId: string, made: boolean) => ({ roomId, roomName: roomId, buildingId: 'b', buildingName: 'A', made });
  const before = uninvoicedModel([room('1', false), room('2', false)], 0, '2026-12');
  const after = uninvoicedModel([room('1', true), room('2', false)], 1, '2026-12');
  expect(diffTile('chua-lap-hd', markOf(before, 1), after, 2)?.text).toBe('Đã lập hoá đơn A 1');
});

it('việc quá hạn: trễ hơn ba ngày thì nhắc; việc chưa tới hạn không nằm trong danh sách', () => {
  const job = (id: string, dueOn: string, overdue: boolean, held = false): JobFact => ({ id, title: id, dueOn, overdue, held, assignee: '', buildingId: null, buildingName: '' });
  const model = overdueModel([job('a', '2026-12-18', true), job('b', '2026-12-22', true), job('c', '2026-12-30', false), job('e', '2026-12-01', false, true)], [{ id: 'd', title: 'd', done: true }], TODAY);
  expect(model.rows.map((row) => [row.label, row.hint, row.late])).toEqual([['a', 'trễ 5 ngày', true], ['b', 'trễ 1 ngày', false]]);
  expect(model.today).toMatchObject({ value: 1, what: 'việc đến hạn, xong 1' });
  expect(model.facts.slice(2)).toEqual([{ label: 'Đang làm, chưa tới hạn', value: '1' }, { label: 'Đang tạm hoãn', value: '1' }]);
});

it('mạng: chỉ đếm toà mất hẳn, toà chập chờn vẫn nằm trong danh sách; mất rồi có lại thành tin', () => {
  const site = (buildingId: string, state: SiteFact['state']): SiteFact =>
    ({ buildingId, buildingName: buildingId, state, seenOn: TODAY, seenAt: '08:15', incidents: state === 'on' ? 0 : 1, maintenance: false });
  const down = networkModel([site('A', 'on'), site('B', 'off'), site('C', 'weak')], TODAY);
  expect([down.value, down.note, down.rows.map((row) => row.label)]).toEqual([1, 'B, từ 08:15', ['B', 'C']]);
  const up = networkModel([site('A', 'on'), site('B', 'on'), site('C', 'weak')], TODAY);
  expect(diffTile('mat-mang', markOf(down, 1), up, 2)?.text).toBe('B có mạng trở lại');
});

it('điểm danh: người nghỉ không tính là thiếu', () => {
  const person = (id: string, state: 'co' | 'chua' | 'nghi') => ({ id, name: id, state, at: null, note: '' });
  const model = attendanceModel([person('a', 'co'), person('b', 'chua'), person('c', 'nghi')]);
  expect([model.value, model.progress?.total, model.today?.value]).toEqual([1, 2, 1]);
});

it('vật tư: loại hết sạch đứng trước', () => {
  const item = (id: string, left: number, orderAt: number) => ({ id, name: id, unit: 'cái', left, orderAt });
  const model = materialModel([item('bóng đèn', 3, 5), item('vòi nước', 0, 2)]);
  expect([model.value, model.rows[0]?.label]).toEqual([2, 'vòi nước']);
});
