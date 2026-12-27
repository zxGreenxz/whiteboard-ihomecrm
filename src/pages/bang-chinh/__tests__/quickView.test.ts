import { describe, expect, it } from 'vitest';
import type { Notification } from '@/hooks/useNotifications';
import type { PermissionScope, PermsLike } from '@/lib/permissionCheck';
import type { TileChange } from '../changeTracker';
import { exitModel, oldDebtModel, salaryModel, uninvoicedModel } from '../fundMetrics';
import { feeOf, journalOf, momentOf, rowAction, rowOpen, rowText, searchRows, usableFilters } from '../quickView';
import type { TileId, TileModel, TileRow } from '../types';

const TODAY = '2026-12-25';
const ID = '11111111-1111-4111-8111-111111111111';
const FULL: PermsLike = {
  rooms: { view: true }, sale_phong: { view: true, lock_room: true }, contracts: { view: true, renew: true, terminate: true }, invoices: { view: true, create: true },
  deposits: { view: true, edit: true, create: true, convert: true }, thu_tien: { view: true, collect: true }, income_expenses: { view: true, approve: true },
  tasks: { view: true }, network_center: { view: true }, meter_readings: { view: true, create: true }, reports_finance: { reconcile: true }, salary: { distribute: true },
};
/** Chỉ được xem, không được làm. */
const READER: PermsLike = {
  rooms: { view: true }, sale_phong: { view: true }, contracts: { view: true }, invoices: { view: true }, deposits: { view: true },
  thu_tien: { view: true }, income_expenses: { view: true }, tasks: { view: true }, network_center: { view: true }, meter_readings: { view: true },
};
const row = (id: string, over: Partial<TileRow> = {}): TileRow => ({ id, label: 'Toà A 101', buildingId: 'b1', ...over });
const act = (tileId: TileId, item: TileRow, perms = FULL, page = '/trang') => rowAction(tileId, item, perms, page);

describe('nút của dòng mở đúng việc', () => {
  it.each<[TileId, TileRow, string, string]>([
    ['het-han', row('exp:1', { path: `/contracts/${ID}` }), 'Gia hạn', 'Xem hợp đồng'],
    ['chua-thu', row('unpaid:1', { path: `/invoices/${ID}` }), 'Thu tiền', 'Xem hoá đơn'],
    ['phieu-duyet', row('voucher:1', { path: `/income-expense/voucher/${ID}`, code: 'PC1' }), 'Chi', 'Xem phiếu'],
    ['cho-coc', row(`hold:${ID}`, { group: 'giu-cho' }), 'Nhận cọc', 'Xem cọc'],
    ['cho-ky', row(`sign:${ID}`), 'Lập hợp đồng', 'Xem cọc'],
    ['dang-cam', row(`holder:${ID}`), 'Đối soát', 'Xem sổ'],
    ['luong', row(`salary:${ID}`, { group: 'da-chot' }), 'Trả lương', 'Xem lương'],
    ['cho-quyet-toan', row(`exit:${ID}`, { path: `/contracts/${ID}` }), 'Quyết toán', 'Xem hợp đồng'],
    ['no-cu', row('debt:1', { path: `/invoices/${ID}` }), 'Thu tiền', 'Xem hoá đơn'],
    ['chua-ghi-so', row(`meters:${ID}`), 'Ghi số', 'Xem chỉ số'],
    ['chua-lap-hd', row(`room:${ID}`), 'Lập hoá đơn', 'Xem hoá đơn'],
  ])('%s: có quyền làm thì ghi việc, chỉ được xem thì ghi Xem', (tileId, item, work, see) => {
    expect(act(tileId, item).label).toBe(work);
    expect(act(tileId, item, READER).label).toBe(see);
  });

  it('quyền chỉ ở toà khác thì không ghi việc', () => {
    const elsewhere: PermissionScope = { org_wide: false, building_ids: ['b2'] };
    const perms = { ...READER, thu_tien: { view: true, collect: elsewhere } } as PermsLike;
    expect(act('chua-thu', row('unpaid:1'), perms).label).toBe('Xem hoá đơn');
    expect(act('chua-thu', row('unpaid:1', { buildingId: 'b2' }), perms).label).toBe('Thu tiền');
  });

  it('Giữ chỗ chỉ khi mở trang Sale phòng, và không dành cho phòng sắp trống', () => {
    const free = row(`room:${ID}`, { group: 'o-ngay' });
    expect(act('phong-trong', free, FULL, '/sale-phong').label).toBe('Giữ chỗ');
    expect(act('phong-trong', free, FULL, '/rooms').label).toBe('Xem phòng');
    expect(act('phong-trong', { ...free, group: 'sap-trong' }, FULL, '/sale-phong').label).toBe('Xem phòng');
    expect(act('phong-trong', free, READER, '/sale-phong').label).toBe('Xem phòng');
    // Nút Cọc của trang Sale phòng hỏi quyền lập cọc, không phải quyền riêng của Sale phòng.
    const only = (perms: PermsLike) => act('phong-trong', free, { ...READER, ...perms }, '/sale-phong').label;
    expect(only({ deposits: { view: true, create: true } })).toBe('Giữ chỗ');
    expect(only({ sale_phong: { view: true, create_deposit: true } })).toBe('Xem phòng');
  });

  it('Nhận cọc cần cả quyền sửa lẫn quyền lập cọc', () => {
    const label = (deposits: Record<string, boolean>) => act('cho-coc', row(`hold:${ID}`, { group: 'giu-cho' }), { ...READER, deposits } as PermsLike).label;
    expect([label({ view: true, edit: true }), label({ view: true, edit: true, create: true })]).toEqual(['Xem cọc', 'Nhận cọc']);
  });

  it('phòng bỏ cọc: không mở được hồ sơ thì nút không hứa phiếu hay hợp đồng', () => {
    const lost = row('lost:1', { path: `/contracts/${ID}` });
    expect(act('bo-coc', lost).label).toBe('Xem hợp đồng');
    expect(act('bo-coc', lost, { deposits: { view: true } }).label).toBe('Xem cọc');
  });

  it('phòng khoá tạm thì tới trang Sale phòng, vì trang Cọc không có dòng của nó', () => {
    const { label, open } = act('cho-coc', row(`hold:${ID}`, { group: 'khoa-tam' }));
    expect([label, open.path, open.filters?.['flt:sale-phong:search']]).toEqual(['Xem phòng', '/sale-phong', 'Toà A 101']);
  });

  it('lương chưa chốt là số tạm tính nên không mời trả', () => {
    expect(act('luong', row(`salary:${ID}`, { group: 'chua-chot' })).label).toBe('Xem lương');
  });

  it('chi phí chưa có số tiền thì nút ghi Nhập số', () => {
    expect(act('chi-phi', row('fee:b1:rac', { amount: 100 })).label).toBe('Trả tiền');
    expect(act('chi-phi', row('fee:b1:rac')).label).toBe('Nhập số');
  });
});

describe('trang mở ra lọc sẵn đúng dòng', () => {
  const filters = (tileId: TileId, item: TileRow) => act(tileId, item).open.filters;
  it('theo toà, loại phí, mã phiếu', () => {
    for (const tileId of ['chua-thu', 'loi-nhuan'] as const) expect(act(tileId, row('x:1')).open).toEqual({ building: 'b1' });
    expect(filters('phieu-duyet', row('voucher:1', { code: 'PC1' }))).toEqual({ 'flt:income-expense:search': 'PC1', 'flt:income-expense-mb:search': 'PC1' });
    expect(filters('chi-phi', row('fee:b1:rac'))).toEqual({ 'flt:thu-tien:fee-cat': 'rac', 'flt:thu-tien:fee-bld': 'b1' });
    expect(filters('chu-nha', row('rent:b1'))).toEqual({ 'flt:thu-tien:fee-cat': 'tien_nha', 'flt:thu-tien:fee-bld': 'b1' });
  });
  it('điện và nước vào chung một mục của trang Thanh toán, phiếu bảo trì vào mục bảo trì', () => {
    for (const fee of ['dien', 'nuoc']) expect(filters('chi-phi', row(`fee:b1:${fee}`))?.['flt:thu-tien:fee-cat']).toBe('dien_nuoc');
    expect(feeOf(row('work:9'))).toBe('bao_tri');
  });
  it('món nợ cũ mở tháng gần nhất còn nợ, lương mở đúng người, sổ quỹ tìm đúng tên', () => {
    const debt = (id: string, month: string) => ({ id, month, owed: 5, roomId: 'r', roomName: '101', buildingId: 'b1', buildingName: 'Toà A', customer: 'Khách' });
    const [owing] = oldDebtModel([debt('i1', '2026-08'), debt('i2', '2026-11')], [], TODAY).rows;
    expect(owing && act('no-cu', owing).open).toEqual({ building: 'b1', filters: { 'flt:thu-tien:month': '2026-11', 'flt:thu-tien:invoice': 'i2' } });
    const [person] = salaryModel([{ id: ID, name: 'Lan', locked: true, takehome: 9, paid: 0, remaining: 9 }], '2026-11').rows;
    expect(person && filters('luong', person)).toEqual({ 'flt:salary-manager:tab': 'people', 'flt:salary-manager:person': ID });
    expect(filters('tien-quy', row('book:1', { label: 'Sổ TK (An, Bình)' }))).toMatchObject({ 'flt:cashbooks:search': 'Sổ TK', 'flt:cashbooks:book': '1' });
  });
  it('cọc mở đúng phòng, sổ đang cầm mở đúng sổ, điểm danh mở đúng người', () => {
    const room = { 'flt:deposits:room': ID, 'flt:deposits:room-name': 'Toà A 101' };
    expect(filters('cho-coc', row(`hold:${ID}`, { group: 'giu-cho' }))).toEqual(room);
    expect(filters('cho-ky', row(`sign:${ID}`))).toEqual(room);
    expect(filters('dang-cam', row(`holder:${ID}`))).toEqual({ 'flt:rpt-ban-giao:account': ID });
    expect(act('diem-danh', row(`staff:${ID}`)).open).toEqual({ path: `/my-day/nguoi/${ID}` });
  });
  it('ghi số và lập hoá đơn mở sẵn hộp nhập; chỉ được xem thì không', () => {
    expect(act('chua-ghi-so', row('meters:b1', { group: 'dien' })).open).toEqual({ building: 'b1', filters: { 'flt:meter-readings:new': 'ELECTRICITY' } });
    expect(filters('chua-ghi-so', row('meters:b1', { group: 'nuoc' }))).toEqual({ 'flt:meter-readings:new': 'WATER' });
    const [unmade] = uninvoicedModel([{ roomId: 'r1', roomName: '101', buildingId: 'b1', buildingName: 'Toà A', made: false }], 0, '2026-11').rows;
    expect(unmade && filters('chua-lap-hd', unmade)).toEqual({ 'flt:invoices:new': 'b1:r1:2026-11' });
    for (const tileId of ['chua-ghi-so', 'chua-lap-hd'] as const) expect(act(tileId, row('x:1'), READER).open).toEqual({ building: 'b1' });
  });
  it('khách chờ quyết toán mở hợp đồng, việc quá hạn mở đúng việc, toà mất mạng mở đúng toà', () => {
    const [left] = exitModel([{ id: 'e1', contractId: ID, roomName: '101', buildingId: 'b1', buildingName: 'Toà A', customer: 'Khách', leftOn: TODAY }], 1, TODAY).rows;
    expect(left && act('cho-quyet-toan', left).open).toEqual({ path: `/contracts/${ID}` });
    expect(rowOpen('qua-han', row(`job:${ID}`), FULL, '/tasks')).toEqual({ path: `/tasks?job=${ID}` });
    expect(rowOpen('mat-mang', row(`site:${ID}`), FULL, '/network-center')).toEqual({ path: `/network-center/buildings/${ID}` });
  });
  it('bấm tên mở hồ sơ; không được xem hồ sơ thì tới cùng chỗ với nút', () => {
    const item = row(`room:${ID}`, { group: 'o-ngay' });
    expect(rowOpen('phong-trong', item, FULL, '/sale-phong')).toEqual({ path: `/rooms/${ID}` });
    const saleOnly: PermsLike = { sale_phong: { view: true, lock_room: true } };
    expect(rowOpen('phong-trong', item, saleOnly, '/sale-phong')).toEqual(act('phong-trong', item, saleOnly, '/sale-phong').open);
  });
  it('khoản chi phí có đúng một phiếu thì tên mở phiếu đó', () => {
    const one = row('fee:b1:rac', { refs: [{ kind: 'voucher', id: ID }] });
    expect(rowOpen('chi-phi', one, FULL, '/trang')).toEqual({ path: `/income-expense/voucher/${ID}` });
    expect(rowOpen('chi-phi', { ...one, refs: [...one.refs ?? [], { kind: 'voucher', id: 'v2' }] }, FULL, '/trang').path).toBeUndefined();
  });
});

describe('chữ trên dòng', () => {
  const model = (value: number): TileModel => ({ kind: 'money', value, unit: '', note: '', rows: [], facts: [] });
  it('tiền bị mất nói phần trăm và số tiền mỗi ngày', () => {
    expect(rowText('tien-mat', row('room:1', { amount: 3_000_000 }), model(12_000_000), TODAY)).toMatchObject({ sub: '25% số tiền mất', share: 25, hint: '100 nghìn mỗi ngày' });
  });
  it('sắp hết hạn nói đúng ngày', () => {
    expect(rowText('het-han', row('exp:1', { days: 7, hint: 'còn 7 ngày' }), model(1), TODAY)).toMatchObject({ figure: '01/01', hint: 'còn 7 ngày' });
  });
});

describe('lọc nhanh và tìm', () => {
  const labels = (tileId: TileId, rows: TileRow[]) => usableFilters(tileId, rows).map((filter) => filter.label);
  it('nhóm trống không có nút, còn một nhóm thì bỏ cả hàng nút', () => {
    const paid = row('unpaid:1', { group: 'dong-thieu' });
    const none = row('unpaid:2', { group: 'chua-dong' });
    expect(labels('chua-thu', [paid, none])).toEqual(['Tất cả', 'Chưa đóng', 'Đóng thiếu']);
    expect(labels('chua-thu', [none])).toEqual([]);
    expect(labels('phong-trong', [row('room:1', { group: 'o-ngay' }), row('room:2', { group: 'sap-trong' })])).toEqual(['Đang trống', 'Ở ngay', 'Sắp trống']);
  });
  it('mỗi hợp đồng sắp hết hạn nằm đúng một nhóm', () => {
    const rows = [row('exp:1', { days: -3, late: true }), row('exp:2', { days: 0 }), row('exp:3', { days: 7 }), row('exp:4', { days: 8 })];
    const [, ...groups] = usableFilters('het-han', rows);
    expect(groups.map((group) => rows.filter(group.match).map((item) => item.id))).toEqual([['exp:1'], ['exp:2', 'exp:3'], ['exp:4']]);
  });
  it('gõ không dấu, gõ nhiều chữ, gõ mã phiếu đều ra', () => {
    const rows = [row('1', { label: '950NK PARIS 5', detail: 'Hoà' }), row('2', { label: 'Đường Láng 101', code: 'PC2612001' })];
    const found = (text: string) => searchRows(rows, text).map((item) => item.id);
    expect([found('hoa'), found('950 paris'), found('duong lang'), found('pc2612'), found('  '), found('paris 101')]).toEqual([['1'], ['1'], ['2'], ['2'], ['1', '2'], []]);
  });
});

it('nhật ký gộp thay đổi với thông báo, mới nhất trước, tin đã xem không còn mới', () => {
  const change = (key: string, at: string, seen: boolean): TileChange => ({
    key, tileId: 'chua-thu', at: Date.parse(at), since: 0, text: 'vừa thu tiền', kind: 'count', unit: 'phòng', from: 18, to: 17, refs: [], seen,
  });
  const notice = (id: string, at: string, status: string) => ({
    id, type: 'OVERDUE_INVOICE', status, subject: 'Hoá đơn quá hạn', content: 'Phòng 101', created_at: at, metadata: {},
  }) as unknown as Notification;
  const entries = journalOf(
    [change('c1', '2026-12-25T02:00:00Z', false), change('c2', '2026-12-23T02:00:00Z', true)],
    { list: [notice('n1', '2026-12-24T02:00:00Z', 'PENDING'), notice('n2', '2026-12-22T02:00:00Z', 'READ')], unread: 1 }, FULL,
  );
  expect(entries.map((entry) => [entry.key, entry.fresh, entry.noticeId])).toEqual([
    ['c1', true, undefined], ['n1', true, 'n1'], ['c2', false, undefined], ['n2', false, 'n2'],
  ]);
  expect(entries[0]?.note).toBe('18 phòng → 17 phòng');
  const old = { ...change('c3', '2026-12-25T03:00:00Z', false), path: `/invoices/${ID}`, actor: 'Người thu cũ' };
  const limited = { invoices: { view: { org_wide: false, building_ids: ['b2'] } } };
  const [entry] = journalOf([old], { list: [], unread: 0 }, limited);
  expect(entry?.path).toBeNull();
  expect(entry?.who).toBeUndefined();
});

it('giờ ghi theo Việt Nam: qua nửa đêm ở Hà Nội là ngày mới', () => {
  expect(momentOf(Date.parse('2026-12-24T17:30:00Z'), TODAY)).toEqual({ clock: '00:30' });
  expect(momentOf(Date.parse('2026-12-24T16:30:00Z'), TODAY)).toEqual({ day: '24/12', clock: '23:30' });
});
