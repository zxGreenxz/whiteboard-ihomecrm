// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { daDoc, datLaiMayChu, mayChu } from '@/components/materials/flow/__tests__/mayChuKhoGia';
import { banDocAi, phieu } from '@/lib/materials/__tests__/mauKhoVatTu';
import { readMaterialVoucher } from '@/lib/materials/aiVoucher';
import { useMaterialAiBatch, useMaterialVoucherAi } from '../useMaterialVoucherAi';
import type { FlowVoucher } from '@/types/materialFlow';

const server = vi.hoisted(() => ({ org: 'cty-a', save: vi.fn(), compress: vi.fn() }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: server.org }) }));
vi.mock('@/lib/storage', () => ({ createSignedUrlFromStored: async (path: string) => 'https://anh.test/' + path }));
vi.mock('@/lib/imageCompress', () => ({ compressImage: server.compress }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}));
vi.mock('@/lib/materials/flowApi', () => ({ saveMaterialAi: server.save }));

const dailyCap = 'Hôm nay đã dùng hết lượt đọc bằng AI.';
const answer = (note: string) => Response.json({ choices: [{ message: { content: JSON.stringify(banDocAi({ note })) } }] });
const failure = (code: string, status = 429) => Response.json({ error: { code } }, { status });
const jpeg = () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });
const image = vi.fn<(url: string) => Promise<Response>>();
const chat = vi.fn<(request: RequestInit) => Promise<Response>>();
let serial = 0;
const voucher = (overrides: Partial<FlowVoucher> = {}) => phieu({
  id: 'test-' + ++serial, name: 'mua phụ kiện lạ', attachments: [], ...overrides,
});
const open = (initialProps: FlowVoucher) => renderHook((item: FlowVoucher) => useMaterialVoucherAi(item, mayChu.danhMuc), { initialProps });

function pending<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>(resolve => { finish = resolve; });
  return { promise, finish };
}

function batch() {
  const client = new QueryClient();
  const refresh = vi.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(useMaterialAiBatch, { wrapper });
  const start = (items: FlowVoucher[]) => act(() => hook.result.current.start(items, mayChu.danhMuc));
  return { ...hook, start, refresh };
}

beforeEach(() => {
  datLaiMayChu();
  server.org = 'cty-a';
  server.save.mockReset().mockResolvedValue(undefined);
  server.compress.mockReset().mockImplementation(() => jpeg().blob());
  image.mockReset().mockImplementation(async () => jpeg());
  chat.mockReset().mockImplementation(async () => answer('mới'));
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (url.startsWith('https://anh.test/')) return image(url);
    if (!url.includes('/quick-entry/chat/completions')) throw new Error('Sai địa chỉ');
    return chat(init);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('đọc một phiếu', () => {
  it('ảnh đầu hỏng khi đổi sang dữ liệu gửi AI thì thử ảnh kế', async () => {
    server.compress.mockResolvedValueOnce({ size: 1, arrayBuffer: async () => { throw new Error('Ảnh hỏng'); } });
    const { result } = open(voucher({ attachments: ['hong.jpg', 'duoc.jpg'] }));
    await waitFor(() => expect(result.current.status).not.toBe('reading'));
    expect(image).toHaveBeenCalledTimes(2);
    expect(chat.mock.calls[0]?.[0].body).toContain('image_url');
    expect(result.current.status).toBe('done');
  });

  it('không ảnh nào mở được thì gửi tên phiếu và bỏ phần ảnh', async () => {
    image.mockRejectedValueOnce(new Error('Mất mạng')).mockResolvedValueOnce(new Response(null, { status: 404 }));
    const { result } = open(voucher({ attachments: ['mot.jpg', 'hai.jpg'] }));
    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(image).toHaveBeenCalledTimes(2);
    expect(chat.mock.calls[0]?.[0].body).toContain('mua phụ kiện lạ');
    expect(chat.mock.calls[0]?.[0].body).not.toContain('image_url');
  });

  it('quá 60 giây báo lỗi, Đọc lại được và không lưu câu trả lời trễ', async () => {
    vi.useFakeTimers();
    const late = pending<Response>();
    chat.mockReturnValueOnce(late.promise);
    const { result } = open(voucher());
    await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
    expect(result.current.status).toBe('reading');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(result.current.status).toBe('failed');
    expect(result.current.error).toMatch(/60 giây/);
    expect(chat.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    await act(async () => { result.current.retry(); });
    expect(result.current.reading?.note).toBe('mới');
    await act(async () => late.finish(answer('trễ')));
    expect(server.save).toHaveBeenCalledTimes(1);
    expect(result.current.reading?.note).toBe('mới');
  });

  it('đóng rồi mở giữa lúc đọc vẫn nhận cùng kết quả', async () => {
    const held = pending<Response>();
    chat.mockReturnValueOnce(held.promise);
    const item = voucher();
    const first = open(item);
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    first.unmount();
    const next = open({ ...item });
    await act(async () => held.finish(answer('đọc nốt')));
    expect(next.result.current.reading?.note).toBe('đọc nốt');
    expect(chat).toHaveBeenCalledTimes(1);
    expect(server.save).toHaveBeenCalledTimes(1);
  });

  it('lô và hai bảng cùng cần một phiếu chỉ đọc và lưu một lần', async () => {
    const held = pending<Response>();
    chat.mockReturnValueOnce(held.promise);
    const item = voucher();
    const run = batch();
    run.start([item]);
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    const first = open(item);
    const second = open({ ...item });
    await act(async () => held.finish(answer('chung')));
    expect(first.result.current.reading?.note).toBe('chung');
    expect(second.result.current.reading?.note).toBe('chung');
    expect(run.result.current.done).toBe(1);
    expect(chat).toHaveBeenCalledTimes(1);
    expect(server.save).toHaveBeenCalledTimes(1);
  });

  it.each([{ name: 'mua món khác' }, { total_amount: 90_000 }])('đổi %j thì bỏ bản cũ của cùng mã phiếu', async change => {
    const item = voucher();
    const { result, rerender } = open(daDoc(item, banDocAi({ note: 'cũ' })));
    expect(result.current.reading?.note).toBe('cũ');
    rerender({ ...daDoc(item, banDocAi({ note: 'cũ' })), ...change });
    expect(result.current.reading).toBeNull();
    await waitFor(() => expect(result.current.reading?.note).toBe('mới'));
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('đổi công ty giữa lượt không nhận kết quả của công ty trước dù trùng mã và nội dung', async () => {
    const held = pending<Response>();
    chat.mockReturnValueOnce(held.promise);
    const item = voucher();
    const { result, rerender } = open(item);
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    server.org = 'cty-b';
    await act(async () => rerender(item));
    await act(async () => held.finish(answer('công ty cũ')));
    expect(result.current.reading?.note).toBe('mới');
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it('bỏ phiếu cũ nhất không còn người nghe sau 200 phiếu', async () => {
    const active = voucher();
    const first = open(active);
    await waitFor(() => expect(first.result.current.status).toBe('done'));
    const items = Array.from({ length: 200 }, () => voucher());
    const read = (item: FlowVoucher) => readMaterialVoucher(item, mayChu.danhMuc, server.org);
    for (const item of items) await read(item);
    await read(active);
    await read(items[1]!);
    expect(chat).toHaveBeenCalledTimes(201);
    await read(items[0]!);
    expect(chat).toHaveBeenCalledTimes(202);
    first.unmount();
    await read(voucher());
    await read(active);
    expect(chat).toHaveBeenCalledTimes(204);
  });

  it.each(['not_permitted', 'not_entitled', 'organization_required', 'quick_entry_disabled'])('tắt khi gặp %s', async code => {
    chat.mockResolvedValueOnce(failure(code, 403));
    const { result } = open(voucher());
    await waitFor(() => expect(result.current.status).not.toBe('reading'));
    expect(result.current).toMatchObject({ status: 'off', error: null, reading: null });
  });

  it('hết lượt trong ngày thì báo rõ', async () => {
    chat.mockResolvedValueOnce(failure('quick_entry_daily_cap'));
    const { result } = open(voucher());
    await waitFor(() => expect(result.current.status).toBe('failed'));
    expect(result.current.error).toBe(dailyCap);
  });
});

describe('đọc hàng loạt', () => {
  it('tính lỗi lưu vào lô, đọc lại chỉ lưu bản cũ và không lưu trùng khi đã thành công', async () => {
    const item = voucher();
    server.save.mockRejectedValueOnce(new Error('Mất mạng'));
    const { start, result } = batch();
    start([item]);
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(result.current).toMatchObject({ done: 1, failed: 1 });
    start([{ ...item }]);
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(result.current).toMatchObject({ done: 1, failed: 0 });
    const again = await readMaterialVoucher(item, mayChu.danhMuc, server.org);
    expect(await again.savePromise).toBe(true);
    expect(chat).toHaveBeenCalledTimes(1);
    expect(server.save).toHaveBeenCalledTimes(2);
    expect(server.save.mock.calls[1]).toEqual(server.save.mock.calls[0]);
  });

  it('hai lượt thử lưu cùng phiếu dùng chung kết quả và cùng một lần lưu', async () => {
    const item = voucher();
    const read = () => readMaterialVoucher(item, mayChu.danhMuc, server.org);
    server.save.mockRejectedValueOnce(new Error('Mất mạng'));
    expect(await (await read()).savePromise).toBe(false);
    const held = pending<void>();
    server.save.mockReturnValueOnce(held.promise);
    const [first, second] = await Promise.all([read(), read()]);
    expect(first.savePromise).toBe(second.savePromise);
    held.finish();
    expect(await first.savePromise).toBe(true);
    expect(server.save).toHaveBeenCalledTimes(2);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('bấm Đọc lại sau khi lưu hỏng vẫn giữ bản đọc trên màn và không tốn lượt AI', async () => {
    server.save.mockRejectedValueOnce(new Error('Mất mạng'));
    const { result } = open(voucher());
    await waitFor(() => expect(result.current.status).toBe('done'));
    const reading = result.current.reading;
    await act(async () => result.current.retry());
    expect(server.save).toHaveBeenCalledTimes(2);
    expect(chat).toHaveBeenCalledTimes(1);
    expect(result.current.reading).toBe(reading);
  });

  it('Dừng không mở phiếu thứ ba, vẫn lưu đủ hai phiếu rồi mới tải lại', async () => {
    const requests = [pending<Response>(), pending<Response>()];
    const save = pending<void>();
    server.save.mockReturnValue(save.promise);
    requests.forEach(request => chat.mockReturnValueOnce(request.promise));
    const { start, result, refresh } = batch();
    start([voucher(), voucher(), voucher()]);
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    act(() => result.current.stop());
    expect(result.current.running).toBe(false);
    await act(async () => requests.forEach(request => request.finish(answer('đọc nốt'))));
    expect(server.save).toHaveBeenCalledTimes(2);
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => save.finish());
    expect(refresh).toHaveBeenCalledWith({ queryKey: ['material-flow'] });
    expect(chat).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({ running: false, done: 2, total: 3, failed: 0, error: null });
  });

  it('hết lượt thì dừng, giữ lý do và xóa lỗi khi chạy lô mới', async () => {
    chat.mockResolvedValueOnce(failure('daily_quota')).mockResolvedValueOnce(failure('daily_token_quota'));
    const { start, result } = batch();
    start([voucher(), voucher(), voucher()]);
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(chat).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBe(dailyCap);
    start([voucher()]);
    expect(result.current.error).toBeNull();
    await waitFor(() => expect(result.current.done).toBe(1));
  });

  it('chưa bật AI thì dừng lô, lỗi giới hạn tạm thời thì đọc tiếp', async () => {
    chat.mockResolvedValueOnce(failure('not_entitled', 403)).mockResolvedValueOnce(failure('not_permitted', 403));
    const { start, result } = batch();
    start([voucher(), voucher(), voucher()]);
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(chat).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBeNull();
    chat.mockResolvedValueOnce(failure('rate_limited'));
    start([voucher(), voucher(), voucher()]);
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(result.current).toMatchObject({ done: 3, failed: 1, error: null });
  });

  it('đổi công ty khi đang đọc lô thì bỏ tiến độ và lỗi cũ, không hỏi tiếp', async () => {
    const held = pending<void>();
    chat.mockImplementation(async () => {
      await held.promise;
      return answer('công ty cũ');
    });
    const { start, result, rerender } = batch();
    start([voucher(), voucher(), voucher()]);
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    server.org = 'cty-b';
    rerender();
    await act(async () => held.finish());
    expect(chat).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({ running: false, total: 0, done: 0, failed: 0, error: null });
  });
});
