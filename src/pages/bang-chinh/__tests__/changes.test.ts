import { describe, expect, it, vi } from 'vitest';
import { CHANGES_KEPT, diffTile, markOf, pushChange, unseenSummary, type TileChange } from '../changeTracker';
import { movedText } from '../format';
import type { TileModel, TileRow } from '../types';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
import { describeActors, lockActors, voucherHands } from '../changeActors';

const model = (value: number, rows: TileRow[], over: Partial<TileModel> = {}): TileModel =>
  ({ kind: 'count', value, unit: 'phòng', note: '', rows, facts: [], ...over });
const row = (id: string, amount?: number): TileRow => ({ id, label: id, ...(amount === undefined ? {} : { amount }) });

describe('so hai lần đọc', () => {
  it.each(['tien-quy', 'loi-nhuan'] as const)('%s chỉ so cùng cách tách tiền chủ nhà', id => {
    const landlord = { label: 'Chủ nhà', companyLabel: 'Công ty', value: 85 };
    const old = markOf(model(100, []), 1);
    delete old.landlordSeparated;
    const split = model(15, [], { kind: 'money', landlord });
    expect(diffTile(id, old, split, 2)).toBeNull();
    expect(diffTile(id, markOf(split, 2), model(100, []), 3)).toBeNull();
    expect(diffTile(id, markOf(split, 2), { ...split, value: 16.5 }, 3)).toMatchObject({ from: 15, to: 16.5 });
  });
  it('không đổi gì thì không có tin', () => {
    expect(diffTile('phong-trong', markOf(model(1, [row('A')]), 1), model(1, [row('A')]), 2)).toBeNull();
  });
  it('đổi giá phòng trống là tin của ô tiền bị mất, không phải ô phòng trống', () => {
    const before = [row('A', 100)];
    const after = [row('A', 200)];
    expect(diffTile('phong-trong', markOf(model(1, before), 1), model(1, after), 2)).toBeNull();
    expect(diffTile('tien-mat', markOf(model(100, before, { kind: 'money' }), 1), model(200, after, { kind: 'money' }), 2)?.text).toContain('A đổi giá');
  });
  it('một phòng trống đi, một phòng khác vào: số giữ nguyên vẫn báo', () => {
    expect(diffTile('phong-trong', markOf(model(1, [row('A')]), 1), model(1, [row('B')]), 2)?.text).toBe('B vừa trống; A không còn trống');
  });
  it('phòng thu đủ khác với phòng không còn hoá đơn', () => {
    const mark = markOf(model(2, [row('A', 5), row('B', 5)]), 1);
    expect(diffTile('chua-thu', mark, model(0, [], { done: { A: [] } }), 2)?.text).toBe('A hết dư nợ; B không còn hoá đơn chờ thu');
  });
  it('không lấy hoá đơn còn lại hay đã trả từ trước làm chứng từ giảm dư nợ', () => {
    const a = { kind: 'invoice' as const, id: 'a' }, b = { kind: 'invoice' as const, id: 'b' };
    const first = markOf(model(1, [{ ...row('P', 100), refs: [a, b] }]), 1);
    const other = model(1, [{ ...row('P', 40), refs: [b], path: '/invoices/b' }]);
    const moved = diffTile('chua-thu', first, other, 2);
    expect(moved?.path).toBeUndefined();
    expect(moved?.refs).toEqual([]);
    const gone = model(0, [], { done: { P: [a] } });
    expect(diffTile('chua-thu', markOf(other, 2), gone, 3)?.refs).toEqual([]);
    const paid = model(0, [], { done: { P: [a, b] } });
    expect(diffTile('chua-thu', markOf(other, 2), paid, 3)?.refs).toEqual([b]);
    const partial = model(1, [{ ...row('P', 20), refs: [b], path: '/invoices/b' }]);
    expect(diffTile('chua-thu', markOf(other, 2), partial, 3)?.refs).toEqual([b]);
  });
  it('khoản vừa trả xong mang theo mã phiếu mới để tra ai trả', () => {
    const paid = diffTile('chi-phi', markOf(model(5, [row('A', 5)]), 1), model(0, [], { done: { A: [{ kind: 'voucher', id: 'v1' }] } }), 2);
    expect(paid?.refs).toEqual([{ kind: 'voucher', id: 'v1' }]);
  });
  it('danh sách bị cắt: dòng vào ra ở mép không thành tin giả', () => {
    const mark = markOf(model(200, [row('A')], { rowsTotal: 200 }), 1);
    expect(diffTile('phieu-duyet', mark, model(200, [row('B')], { rowsTotal: 200 }), 2)).toBeNull();
  });
});

it('gộp tin chưa xem từ con số cũ nhất tới số mới nhất, và giữ có hạn', () => {
  const change = (key: string, from: number, to: number, seen = false) => ({ key, from, to, seen }) as TileChange;
  expect(unseenSummary([change('c', 9, 8), change('b', 10, 9), change('a', 11, 10, true)])).toMatchObject({ count: 2, from: 10, to: 8 });
  expect(unseenSummary([change('a', 1, 2, true)])).toBeNull();
  let list: TileChange[] = [];
  for (let index = 0; index < CHANGES_KEPT + 5; index += 1) list = pushChange(list, change(String(index), 0, 1));
  expect(list).toHaveLength(CHANGES_KEPT);
});

it('viết phần chênh gọn, làm tròn trùng nhau thì ghi phần chênh', () => {
  expect(movedText('count', 10, 9)).toBe('10 → 9');
  expect(movedText('money', 12_500_000, 13_200_000)).toBe('12,5 → 13,2');
  expect(movedText('money', 900_000, 2_000_000)).toBe('900 nghìn → 2 triệu');
  expect(movedText('money', 250_150_000, 250_250_000)).toBe('tăng 100 nghìn');
});

describe('ai vừa làm', () => {
  it('ghi Bạn khi chỉ có mình, ghi số người khi nhiều', () => {
    expect(describeActors([{ id: 'me', name: 'AN' }], 'me')).toEqual({ name: 'Bạn', mine: true });
    expect(describeActors([{ id: 'j', name: 'LAN' }, { id: 'j', name: 'LAN' }, { id: 'n', name: 'MINH' }], 'me')).toEqual({ name: 'LAN và 1 người khác', mine: false });
    expect(describeActors([{ id: 'x', name: ' ' }], 'me')).toBeNull();
  });
  it('phiếu: lấy người duyệt và người lập trong đúng khoảng thời gian', () => {
    const at = '2026-12-23T00:10:00Z';
    const old = '2026-12-01T00:00:00Z';
    const voucher = (user_id: string, created_at: string, approved_by: string | null, approved_at: string | null, repeat_parent_id: string | null = null) =>
      ({ user_id, created_at, approved_by, approved_at, repeat_parent_id });
    const from = '2026-12-23T00:00:00Z';
    expect(voucherHands([voucher('lap', old, 'duyet', at)], from)).toEqual(['duyet']);
    expect(voucherHands([voucher('lap', at, null, null), voucher('lap2', old, 'duyet2', old)], from)).toEqual(['lap']);
    // Phiếu định kỳ: máy lập rồi tự duyệt thì không ghi tên ai; người duyệt tay sau đó thì có.
    expect(voucherHands([voucher('goc', at, 'goc', at, 'p')], from)).toEqual([]);
    expect(voucherHands([voucher('goc', at, 'duyet', '2026-12-23T02:00:00Z', 'p')], from)).toEqual(['duyet']);
  });
  it('khoá phòng: đúng phòng, đúng khoảng thời gian', () => {
    const lock = (room_id: string, locked_at: string) => ({ room_id, locked_at, locked_by: 'j', locked_by_name: 'LAN' });
    const lists = [{ server_now: '', locks: [lock('r1', '2026-12-23T00:10:00Z'), lock('r1', '2026-12-22T00:00:00Z'), lock('r2', '2026-12-23T00:10:00Z')] }] as never;
    expect(lockActors(lists, ['r1'], '2026-12-23T00:00:00Z')).toEqual([{ id: 'j', name: 'LAN' }]);
  });
});
