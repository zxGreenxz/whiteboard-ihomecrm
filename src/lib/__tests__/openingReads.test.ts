import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOpeningRead } from '@/lib/openingReads';

afterEach(() => { vi.useRealTimers(); });

describe('createOpeningRead', () => {
  it('mỗi nơi nhận lại lần đọc lúc mở app đúng một lần', async () => {
    const opening = createOpeningRead<string>();
    opening.remember('u1', Promise.resolve('hồ sơ'));
    expect(await opening.take('u1', 'profile')).toBe('hồ sơ');
    expect(await opening.take('u1', 'ui')).toBe('hồ sơ');
    expect(opening.take('u1', 'profile')).toBeNull(); // làm mới ⇒ hỏi server
  });

  it('không đưa cho người khác, người chưa đăng nhập, hay khi quá 30 giây', () => {
    vi.useFakeTimers();
    const opening = createOpeningRead<string>();
    opening.remember('u1', Promise.resolve('x'));
    expect(opening.take('u2', 'profile')).toBeNull();
    expect(opening.take(null, 'profile')).toBeNull();
    vi.advanceTimersByTime(30_001);
    expect(opening.take('u1', 'profile')).toBeNull();
  });

  it('ghi xong thì không ai nhận bản đọc trước lúc ghi', () => {
    const opening = createOpeningRead<string>();
    opening.remember('u1', Promise.resolve('cũ'));
    opening.forget();
    expect(opening.take('u1', 'profile')).toBeNull();
  });

  it('lần đọc hỏng bị bỏ, lần đọc mới không bị lần cũ xoá', async () => {
    const opening = createOpeningRead<string>();
    const failed = Promise.reject(new Error('mất mạng'));
    opening.remember('u1', failed);
    opening.remember('u1', Promise.resolve('mới'));
    await failed.catch(() => undefined);
    expect(await opening.take('u1', 'profile')).toBe('mới');
    opening.remember('u1', Promise.reject(new Error('mất mạng')));
    await Promise.resolve();
    await Promise.resolve();
    expect(opening.take('u1', 'ui')).toBeNull();
  });
});

describe('share — nơi nào hỏi trước cũng chỉ tốn một lệnh', () => {
  it.each([['company', 'profile', 'ui'], ['ui', 'company', 'profile']])('thứ tự %s → %s → %s', async (...order) => {
    const opening = createOpeningRead<string>();
    const read = vi.fn(async () => 'hồ sơ');
    expect(await Promise.all(order.map((consumer) => opening.share('u1', consumer, read)))).toEqual(['hồ sơ', 'hồ sơ', 'hồ sơ']);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('từ lần thứ hai mỗi nơi tự hỏi server, không để lại bản đọc giữa phiên cho ai', async () => {
    const opening = createOpeningRead<string>();
    const read = vi.fn(async () => `lần ${read.mock.calls.length}`);
    await opening.share('u1', 'profile', read);
    expect(await opening.share('u1', 'profile', read)).toBe('lần 2');
    expect(await opening.share('u1', 'ui', read)).toBe('lần 1');
    expect(await opening.share('u1', 'ui', read)).toBe('lần 3');
  });

  it('ghi xong đọc lại luôn hỏi server; đổi người thì đọc của người mới', async () => {
    const opening = createOpeningRead<string>();
    await opening.share('u1', 'profile', async () => 'cũ');
    opening.forget();
    expect(await opening.share('u1', 'ui', async () => 'mới')).toBe('mới');
    expect(await opening.share('u2', 'profile', async () => 'người khác')).toBe('người khác');
    expect(await opening.share('u2', 'ui', async () => 'thừa')).toBe('người khác');
  });

  it('lần đọc chung hỏng thì nơi sau tự đọc, không nhận lỗi của nơi trước', async () => {
    const opening = createOpeningRead<string>();
    let fail!: (error: Error) => void;
    const first = opening.share('u1', 'profile', () => new Promise<string>((_resolve, reject) => { fail = reject; }));
    const second = opening.share('u1', 'ui', async () => 'tự đọc');
    fail(new Error('mất mạng'));
    await expect(first).rejects.toThrow('mất mạng');
    expect(await second).toBe('tự đọc');
  });
});
