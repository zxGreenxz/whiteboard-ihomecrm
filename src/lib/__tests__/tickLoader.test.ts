import { describe, expect, it, vi } from 'vitest';
import { createTickLoader } from '@/lib/tickLoader';

describe('createTickLoader', () => {
  it('gộp yêu cầu cùng khoá trong một nhịp thành một lần đọc, trả đúng phần của từng nơi', async () => {
    const load = vi.fn(async (reqs: readonly { ids: string; need: string }[]) => reqs.map((r) => `${r.ids}:${r.need}`));
    const read = createTickLoader<{ ids: string; need: string }, string>((r) => r.ids, load);
    const results = await Promise.all([
      read({ ids: 'a', need: '1' }), read({ ids: 'b', need: '2' }), read({ ids: 'a', need: '3' }),
    ]);
    expect(results).toEqual(['a:1', 'b:2', 'a:3']);
    expect(load.mock.calls.map(([reqs]) => reqs.length)).toEqual([2, 1]);
  });

  it('không phải cache: yêu cầu tới sau khi lệnh đã gửi thì đọc lại từ đầu', async () => {
    let version = 0;
    const load = vi.fn(async (reqs: readonly string[]) => {
      version += 1;
      const seen = version;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return reqs.map(() => seen);
    });
    const read = createTickLoader<string, number>((r) => r, load);
    const first = read('x');
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    const second = read('x'); // lệnh đầu còn đang bay
    expect(await first).toBe(1);
    expect(await second).toBe(2);
  });

  it('đọc lỗi thì mọi nơi trong nhóm nhận lỗi, nhịp sau đọc lại bình thường', async () => {
    const load = vi.fn<(reqs: readonly string[]) => Promise<string[]>>()
      .mockRejectedValueOnce(new Error('mất mạng')).mockImplementation(async (reqs) => [...reqs]);
    const read = createTickLoader<string, string>(() => 'g', load);
    const settled = await Promise.allSettled([read('a'), read('b')]);
    expect(settled.map((s) => s.status)).toEqual(['rejected', 'rejected']);
    expect(await read('c')).toBe('c');
  });

  it('trả thiếu kết quả thì báo lỗi, không để ai treo hay nhận nhầm phần của người khác', async () => {
    const read = createTickLoader<string, string>(() => 'g', async () => ['chỉ một']);
    const settled = await Promise.allSettled([read('a'), read('b')]);
    expect(settled.map((s) => s.status)).toEqual(['rejected', 'rejected']);
  });
});
