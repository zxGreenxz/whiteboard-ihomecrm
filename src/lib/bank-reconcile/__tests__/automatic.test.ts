// @vitest-environment node
import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import type { OcrLine } from '@/lib/ocr/parser';
import type { OcrScanner } from '@/lib/ocr/types';
import { readBillClock, readBillTime } from '../billTime';
import { batch, compareBills, pendingBills, type Batch } from '../automatic';
import { listenBills, registerBills } from '../billProgress';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), download: vi.fn(), getSession: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: mocks.rpc, auth: { getSession: mocks.getSession }, storage: { from: () => ({ download: mocks.download }) } },
}));
const line = (text: string, confidence = 0.99): OcrLine => ({ text, confidence, box: [[12, 30]] });
const expected = { amount: '974210', day: '2025-03-18' };
const direct = (stamp = '09:08 - 18/03/2025') => [
  '21:59', 'Chuyển tiền thành công!', '974,210 VND', stamp, 'MBBank',
  '150000123456', 'Nguyễn Văn Huy chuyển khoản',
].map(s => line(s));
const wrapped = () => [
  '14:45', 'Giao dịch thành công', '974.210 ₫', '18-03–2025 14:45:31',
  'VQRABC142/15', '0000123456', 'Quân đội', 'MBBank (MB)', 'Trần Thị Hà', 'chuyển tiền',
].map(s => line(s));
const hash = (v: string) => createHash('sha256').update(v).digest('hex');

it('chỉ gợi ý giờ của chi tiết có nhãn, không dùng ngày lọc hay giờ điện thoại để ghép', () => {
  const receipt = ['20:45', 'Từ ngày', '17/03/2025', 'Đến ngày', '19/03/2025', 'Chi tiết giao dịch',
    'Thời gian', '18/03/2025 09:08:43'].map(t => line(t));
  expect(readBillClock(receipt)).toEqual({ day: expected.day, time: '09:08:43' });
  expect(readBillTime(receipt, expected).status).toBe('unclear');
  expect(readBillClock(receipt.slice(0, 7))).toBeUndefined();
  expect(readBillClock([line('18/03/2025 09:08:43')])).toBeUndefined();
  expect(readBillClock([...receipt, line('18/03/2025 10:11:19')])).toBeUndefined();
  expect(readBillClock(direct('09:08 - 18/03/2025 - Mã giao dịch: #123456789'))).toEqual({ day: expected.day, time: '09:08' });
  expect(readBillClock(direct('09:08 PM 18/03/2025'))).toBeUndefined();
  expect(readBillClock(direct('18/03/2025'))).toBeUndefined();
});

it.each([
  ['18/03/202509:08:43', '09:08:43'],
  ['18 thg 3, 2025 lúc 9:08', '09:08'],
  ['18 tháng 03, 2025 lúc 09:08:43', '09:08:43'],
  ['18 Th3, 2025 lúc 09:08', '09:08'],
  ['09:08 Thứ Ba 18/03/2025', '09:08'],
  ['18/03/2025 09:08 • 86AC429DP', '09:08'],
  ['18/03/2025 09:08 · 65432109', '09:08'],
])('chỉ hiện giờ cho mẫu có ngày sát giờ, thứ hoặc mã tham chiếu %s', (s, time) => {
  expect(readBillClock(direct(s), expected.amount)).toEqual({ day: expected.day, time });
  expect(readBillTime(direct(s), expected).status).toBe('unclear');
});

it('so thứ với ngày trên ảnh và từ chối số giờ không rõ', () => {
  expect(readBillClock(direct('09:08 Thứ Hai 18/03/2025'), expected.amount)).toBeUndefined();
  expect(readBillClock(direct('09:08 Chủ nhật 16/03/2025'))).toEqual({ day: '2025-03-16', time: '09:08' });
  expect(readBillClock(direct('18/03/202509:08:99'))).toBeUndefined();
  expect(readBillClock(direct('18/03/202509:08 - 09:09'))).toBeUndefined();
  expect(readBillClock(direct('18/03/202509:08 PM'))).toBeUndefined();
  expect(readBillClock(direct('31 thg 2, 2025 lúc 9:08'))).toBeUndefined();
  expect(readBillClock(direct('18 thg 3, 2025 lúc 9:08 PM'))).toBeUndefined();
  expect(readBillClock(direct('18 thg 3, 2025'))).toBeUndefined();
  expect(readBillClock([line('18 thg 3, 2025 lúc 9:08')])).toBeUndefined();
  expect(readBillClock([...direct(), line('18 thg 3, 2025 lúc 9:08')])).toBeUndefined();
});

it('khi thiếu tiêu đề chỉ gợi ý nếu có dấu hiệu chuyển khoản và tiền in gần giờ', () => {
  const bill = ['17:32', 'Nội dung', '974.210', '09:08 - 18/03/2025 - Mã giao dịch: #12345678'].map(t => line(t));
  expect(readBillClock(bill, expected.amount)).toEqual({ day: expected.day, time: '09:08' });
  expect(readBillTime(bill, expected).status).toBe('unclear');
  expect(readBillClock(bill, '974211')).toBeUndefined();
  // Dòng giờ còn in rõ nhãn “Mã giao dịch”, kể cả khi không có dòng “Nội dung”.
  const referenced = bill.slice(2);
  expect(readBillClock(referenced, expected.amount)).toEqual({ day: expected.day, time: '09:08' });
  expect(readBillTime(referenced, expected).status).toBe('unclear');
  expect(readBillClock([bill[2], line('09:08 - 18/03/2025')], expected.amount)).toBeUndefined();
  for (const extra of ['Ngày tạo', 'Từ ngày 18/03/2025', 'Đang xử lý', 'Hết hạn', '09:07']) {
    expect(readBillClock([...bill, line(extra)], expected.amount)).toBeUndefined();
  }
  bill[2] = line('974210');
  expect(readBillClock(bill, expected.amount)).toBeUndefined();
  bill[2] = line('974.210', 0.66);
  expect(readBillClock(bill, expected.amount)).toBeUndefined();
});

it('lấy giờ ngay cạnh ngày sau dòng thành công, không lấy giờ điện thoại', () => {
  expect(readBillTime(direct(), expected)).toEqual({
    status: 'success', amount: expected.amount, at: '2025-03-18T09:08', account: '150000123456', payer: 'NGUYEN VAN HUY',
  });
  expect(readBillTime(wrapped(), expected)).toMatchObject({
    status: 'success', at: '2025-03-18T14:45:31', account: '150000123456', payer: 'TRAN THI HA',
  });
  expect(readBillTime(direct('Thời gian giao dịch: 18/03/2025 9:08:04'), expected))
    .toMatchObject({ status: 'success', at: '2025-03-18T09:08:04' });
});

it.each(['18/03/2025', '18/03/2025 10:67', '31/02/2025 18:02', '18/03/2025 09:08:99',
  'Giờ tạo 18/03/2025 09:08', '09:08 PM 18/03/2025', '09:08 18/03/2025 09:09', '9:8 18/03/2025'])(
  'dừng khi không có dấu thời gian đáng tin cậy %s', s => {
    expect(readBillTime(direct(s), expected).status).toBe('unclear');
  });

it.each(['Không thành công', 'Đã hủy', 'Huỷ', 'Đang xử lý', 'Chờ xác nhận', 'Lệnh hẹn giờ', 'Hoàn tiền',
  'Thanh toán thành công', '974 210 đ', 'Tổng tiền 999.999 VND', '09:08', '01/01/2025', 'Đỗ Văn Em chuyển khoản'])(
  'dừng khi có thông tin mâu thuẫn %s', s => {
    expect(readBillTime([...direct(), line(s)], expected).status).toBe('unclear');
  });

it.each(['chuyển khoản hộ', 'chuyển tiền giúp', 'thanh toán tiền nhà giùm', 'nộp tiền phòng hộ', 'ck thay', 'chuyển tiền cho'])(
  'chuyển hộ có thể thuộc phòng khác, phải dừng dù đã có tên khách trên ảnh (%s)', s => {
    expect(readBillTime([...direct(), line(s + ' P201')], expected).status).toBe('unclear');
    const bill = direct();
    bill[6].text = 'Nguyễn Văn Huy chuyển khoản';
    expect(readBillTime([...bill, line('hộ Trần Thị Mơ P201')], expected).status).toBe('unclear');
  });

it('phân biệt mẫu MB in lại tiền thanh toán với hai lệnh và số tiền mâu thuẫn', () => {
  const bill = direct();
  bill.splice(5, 0, line('9', 0.53));
  bill.push(line('Số tiền thanh toán'), line('974,210 VND'));
  expect(readBillTime(bill, expected).status).toBe('success');
  bill[bill.length - 1] = line('974,211 VND');
  expect(readBillTime(bill, expected).status).toBe('unclear');
  expect(readBillTime([...direct(), line('974,210 VND')], expected).status).toBe('unclear');
  bill[5] = line('OCB');
  bill[bill.length - 1] = line('974,210 VND');
  expect(readBillTime(bill, expected).status).toBe('unclear');
});

it('chặn ảnh cắt, thiếu tên hay tài khoản, sai tiền, sai ngày và số đoán từ chữ OCR', () => {
  for (const i of [1, 2, 3, 4, 5, 6]) {
    for (const change of [{ truncated: true }, { confidence: 0.79 }, { reverse: true }, { text: '' }]) {
      const lines = direct();
      Object.assign(lines[i], change);
      expect(readBillTime(lines, expected).status).toBe('unclear');
    }
  }
  for (const [i, text] of [[2, '974.2I0 VND'], [4, 'Ngân hàng khác'], [5, '****3456']] as const) {
    const lines = direct();
    lines[i].text = text;
    expect(readBillTime(lines, expected).status).toBe('unclear');
  }
  expect(readBillTime(direct(), { ...expected, amount: '974211' }).status).toBe('different');
  expect(readBillTime(direct(), { ...expected, day: '2025-03-19' }).status).toBe('different');
});

const scope = { actor: crypto.randomUUID(), org: crypto.randomUUID(), permissions: 4 };
const group: Batch = { key: hash('v1'), ...expected, minutes: ['09:08', '14:45'],
  items: ['one.jpg', 'two.png'].map(file => ({ id: crypto.randomUUID(), bucket: 'payment-receipts', path: 'private/' + file })) };
const signal = () => new AbortController().signal;
const reader = (first = direct(), second = wrapped()): OcrScanner => ({
  read: vi.fn(), dispose: vi.fn(),
  readText: vi.fn().mockResolvedValueOnce({ status: 'lines', lines: first }).mockResolvedValueOnce({ status: 'lines', lines: second }),
});
const reply = (data: object) => ({ abortSignal: async () => ({ data: { ok: true, data } }) });
const imageOf = (s: string) => ({ data: new Blob([s], { type: 'image/png' }) });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockReturnValue(reply({ state: 'linked' }));
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: scope.actor } } } });
  mocks.download.mockImplementation(async (path: string) => imageOf(path));
});

it('lọc cả nhóm có đường dẫn lạ, không lấy riêng phiếu dễ ghép', async () => {
  const bad = ['../a.jpg', 'same/%2e%2e/file.jpg', 'out.pdf', 'a\\b.png', 'a.jpg?token=1'].map(path => ({
    ...group, items: [group.items[0], { ...group.items[1], path }],
  }));
  for (const v of bad) expect(batch.safeParse(v).success).toBe(false);
  mocks.rpc.mockReturnValue(reply({ rows: [...bad, group] }));
  expect(await pendingBills(scope, signal())).toEqual([group]);
  expect(mocks.download).not.toHaveBeenCalled();
});

it('hiện giờ đúng ảnh khi bill đầu chưa đủ thông tin, không gửi xác nhận riêng bill sau', async () => {
  const show = vi.fn();
  const partial = direct().slice(0, 4);
  expect(await compareBills(scope, group, reader(partial, wrapped()), signal(), show)).toBe('unclear');
  expect(show.mock.calls).toEqual([
    [group.items[0].id, { day: expected.day, time: '09:08' }],
    [group.items[1].id, { day: expected.day, time: '14:45:31' }],
  ]);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('gửi một lần sau khi hợp lệ cả nhóm, không gửi ảnh, đường dẫn, tên, số tài khoản đầy đủ hay mã báo có', async () => {
  expect(await compareBills(scope, group, reader(), signal())).toBe('linked');
  expect(mocks.download).toHaveBeenCalledWith(group.items[0].path, {}, expect.objectContaining({ cache: 'no-store', redirect: 'error' }));
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
  expect(mocks.rpc).toHaveBeenCalledWith('bank_rec_ai_v1', {
    o: scope.org, x: { kind: 'bill_confirm', actorId: scope.actor, voucherId: group.items[0].id, version: group.key,
      bills: group.items.map((item, i) => ({
        voucherId: item.id, status: 'success', amount: expected.amount, bank: 'MB', tail: '3456',
        photo: hash(item.path), accountTag: hash('MB:150000123456'), payerTag: hash(i ? 'TRAN THI HA' : 'NGUYEN VAN HUY'),
        at: i ? '2025-03-18T14:45:31' : '2025-03-18T09:08',
      })),
    },
  });
});

it('không gửi khi lệch một phút, trùng phút, ảnh lặp, sai định dạng hay một bill mờ', async () => {
  for (const minutes of [['09:09', '14:45'], ['09:08', '09:08', '14:45']]) {
    expect(await compareBills(scope, { ...group, minutes }, reader(), signal())).toBe('different');
  }
  expect(await compareBills(scope, group, reader(direct(), direct()), signal())).toBe('review');
  expect(await compareBills(scope, group, reader(direct(), []), signal())).toBe('unclear');
  mocks.download.mockResolvedValueOnce({ data: new Blob(['bad'], { type: 'text/html' }) });
  expect(await compareBills(scope, group, reader(), signal())).toBe('unclear');
  mocks.download.mockResolvedValue(imageOf('repeated'));
  expect(await compareBills(scope, group, reader(), signal())).toBe('review');
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('dừng ngay khi người dùng đổi phiên giữa lúc đọc hoặc rời công ty', async () => {
  const scanner = reader();
  scanner.readText = vi.fn().mockImplementationOnce(async () => {
    mocks.getSession.mockResolvedValue({ data: { session: { user: { id: crypto.randomUUID() } } } });
    return { status: 'lines', lines: direct() };
  });
  await expect(compareBills(scope, group, scanner, signal())).rejects.toMatchObject({ code: '42501' });
  const c = new AbortController();
  c.abort();
  await expect(compareBills(scope, group, reader(), c.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(mocks.download).toHaveBeenCalledTimes(1);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('mở phiếu trước khi bộ đọc sẵn sàng vẫn ưu tiên, trạng thái không lẫn quyền hay người khác', () => {
  const onState = vi.fn(), wake = vi.fn();
  const unregister = listenBills(scope, ['first'], onState);
  const first = registerBills(scope, wake);
  expect(wake).toHaveBeenLastCalledWith(['first']);
  first.emit('unrelated', 'reading');
  const other = registerBills({ ...scope, permissions: 7 }, vi.fn());
  other.emit('first', 'linked');
  first.stop();
  first.emit('first', 'linked');
  expect(onState).not.toHaveBeenCalled();
  const next = registerBills(scope, wake);
  next.emit('first', 'reading');
  expect(onState).toHaveBeenCalledExactlyOnceWith('first', 'reading');
  unregister?.();
  next.emit('first', 'linked');
  expect(onState).toHaveBeenCalledTimes(1);
  other.stop();
  next.stop();
});
