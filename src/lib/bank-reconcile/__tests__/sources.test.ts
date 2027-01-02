import { beforeEach, expect, it, vi } from 'vitest';
import { bindAccount, bindSource, cancelSource, catalog, changeBook, inspect, periods, type Mapping } from '../sources';
import { bank } from '../service';
import { limited } from '../queries';

const transport = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: (name: string, args: object) => ({ abortSignal: () => transport(name, args) }),
} }));
const id = () => crypto.randomUUID();
const response = (data: unknown) => ({ data: { ok: true, data }, error: null });
const org = id(), sourceId = id(), receiverId = id(), book = id(), other = id();
const signal = new AbortController().signal;
const channels = ['app', 'sms'].map(channel => ({ channel, observationId: id(), senderRule: 'mau' }));
const account = { sourceId, accountKey: id(), observationId: channels[0].observationId, channels, active: true,
  bankCode: 'Mẫu', tail4: '0001', firstDay: '2026-10-11', n: 4, status: 'unmapped', mappingId: null, receiverId: null,
  books: [{ accountId: book, label: 'Sổ A', k: 3 }, { accountId: other, label: 'Sổ B', k: 1 }] };
const page = { rows: [account], mappings: [], next: null, remaining: 2, inspecting: 1, paused: 0, errors: 0 };
const ok = response({ receiverId, queued: 0, replayed: false });
beforeEach(() => transport.mockReset().mockResolvedValue(ok));

it('chia đúng 90 ngày tính cả hai đầu, kiểm từng nguồn', async () => {
  const spans = [{ from: '2026-10-09', to: '2027-01-06' }, { from: '2027-01-07', to: '2027-01-07' }];
  expect(periods('2027-01-07')).toEqual(spans);
  await inspect([sourceId, id()], '2027-01-07')(signal);
  expect(transport).toHaveBeenCalledTimes(4);
  expect(transport.mock.calls[1][1].x).toEqual({ sourceId, action: 'inspect', ...spans[1] });
});

it('không cộng đôi tiến độ trang sau, không gộp theo đuôi, cộng K rồi xếp lại', async () => {
  const next = { token: 'opaque', id: id() };
  transport.mockResolvedValueOnce(response({ ...page, next }))
    .mockResolvedValueOnce(response({ ...page, rows: [{ ...account, accountKey: id() }] }))
    .mockResolvedValueOnce(response({ ...page, rows: [{ ...account, firstDay: '2027-01-07',
      books: [{ accountId: other, label: 'Sổ B', k: 4 }] }] }));
  const data = await catalog(org, '2027-01-07', signal);
  expect(data.remaining).toBe(4);
  expect(data.rows).toHaveLength(2);
  expect(data.rows[0]).toMatchObject({ n: 8, firstDay: account.firstDay });
  expect(data.rows[0].books[0]).toMatchObject({ accountId: other, k: 5 });
  expect(data.rows[0].channels).toHaveLength(2);
  expect(transport.mock.calls[1][1].c).toEqual(next);
});

it('ghép tay không giả tin, thử lại cùng mã và chỉ gỡ đúng phiên bản chờ', async () => {
  const from = '2026-12-25';
  const choices = [{ accountId: book, label: 'Sổ mẫu', k: 0 }];
  transport.mockResolvedValueOnce(response({ ...page, rows: [], books: choices }));
  expect((await catalog(org, from, signal)).books).toEqual(choices);
  const job = bindSource(org, sourceId, book, from);
  transport.mockClear().mockRejectedValueOnce(new TypeError());
  await expect(job(signal)).rejects.toThrow();
  await job(signal);
  expect(transport.mock.calls[1]).toEqual(transport.mock.calls[0]);
  expect(transport.mock.calls[0][1].x).toEqual({ action: 'manual', orgId: org, accountId: book,
    sourceId, from, reason: 'verified', rev: 0, singleAccount: true });
  const mappingId = id();
  await cancelSource(org, { sourceId, mappingId, receiverId, accountId: book, label: 'Mẫu', bankCode: '@manual',
    tail4: null, channel: 'app', senderRule: '@manual', observationId: null, singleAccount: true, rev: 1,
    from: from + 'T00:00:00+07:00', to: null, seenAt: null, gap: null })(signal);
  expect(transport.mock.calls[2][1].x).toEqual({ action: 'revoke', reason: 'wrong_source', orgId: org,
    accountId: book, sourceId, mappingId, rev: 1 });
});

it('gắn đủ kênh, thử lại sau mất mạng với cùng mã, chỉ xác nhận nguồn duy nhất nếu thiếu đuôi', async () => {
  transport.mockResolvedValueOnce(response(page));
  const [row] = (await catalog(org, '2026-12-25', signal)).rows;
  expect(() => bindAccount(org, { ...row, tail4: null }, book, false)).toThrow();
  transport.mockClear().mockResolvedValueOnce(ok).mockRejectedValueOnce(new TypeError());
  const job = bindAccount(org, row, book, false);
  await expect(job(signal)).rejects.toThrow();
  await job(signal);
  expect(transport.mock.calls.slice(2)).toEqual(transport.mock.calls.slice(0, 2));
  expect(transport.mock.calls[0][1].x).toMatchObject({ ...channels[0], from: row.firstDay, singleAccount: false });
  expect(transport.mock.calls[1][1].x).toMatchObject({ ...channels[1], receiverId, accountId: book });
});

it('đổi sổ thu hồi các kênh cũ trước khi gắn lại, ngừng gắn chỉ đóng cùng thời điểm', async () => {
  const maps: Mapping[] = (['sms', 'app'] as const).map(channel => ({
    sourceId, mappingId: id(), receiverId, accountId: book, label: 'A', bankCode: 'Mẫu', tail4: '0001',
    channel, senderRule: 'mau', observationId: id(), singleAccount: false, rev: 2, seenAt: null, gap: null,
    from: '2026-10-11T00:00:00+07:00', to: null,
  }));
  await changeBook(org, maps, other)(signal);
  expect(transport.mock.calls.map(c => c[1].x.action)).toEqual(['revoke', 'revoke', 'bind', 'bind']);
  expect(transport.mock.calls[2][1].x).not.toHaveProperty('receiverId');
  expect(transport.mock.calls[3][1].x).toMatchObject({ receiverId, accountId: other });
  transport.mockClear();
  await changeBook(org, maps)(signal);
  expect(transport.mock.calls.map(c => c[1].x.action)).toEqual(['close', 'close']);
  expect(transport.mock.calls[0][1].x.to).toBe(transport.mock.calls[1][1].x.to);
});

it('kết quả sai kiểu không trở thành cho phép hoặc gợi ý', async () => {
  transport.mockResolvedValueOnce(response({ enabled: 'false' })).mockResolvedValueOnce(response({ lines: [{}] }));
  await expect(bank.enabled(org)).rejects.toMatchObject({ code: 'invalid' });
  await expect(bank.detail(org, { collectionId: id(), invoiceId: id() })).rejects.toMatchObject({ code: 'invalid' });
});

it.each([10, 30])('kiểm số lượt và tối đa hai yêu cầu đang dò cho %i phòng', async n => {
  let peak = 0, active = 0;
  const probe = vi.fn(async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 1));
    active--;
  });
  await Promise.all(Array.from({ length: n }, () => limited(signal, probe)));
  expect(peak).toBe(2);
  expect(probe).toHaveBeenCalledTimes(n);
});
