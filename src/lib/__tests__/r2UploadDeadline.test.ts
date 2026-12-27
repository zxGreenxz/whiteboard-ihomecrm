// uploadToR2 (ảnh phòng trống qua Worker) từng không có hạn chờ — cùng lớp lỗi
// "kẹt Đang tải... tới khi tắt app" như kho Supabase (30/09/2026). Khác Supabase,
// fetch tới Worker huỷ được thật: quá hạn thì abort request và báo lỗi rõ.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) } },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
});

async function loadR2() {
  vi.stubEnv('VITE_STORAGE_GATEWAY', 'https://storage.example.test');
  vi.stubEnv('VITE_R2_PUBLIC_BASE', 'https://img.example.test');
  vi.resetModules();
  const client = await import('../storage/r2Client');
  const deadline = await import('../uploadDeadline');
  return { ...client, ...deadline };
}

describe('uploadToR2', () => {
  it('request tới Worker kẹt: quá hạn thì huỷ request và báo UploadTimeoutError', async () => {
    const { uploadToR2, uploadDeadlineMs, UploadTimeoutError } = await loadR2();
    vi.useFakeTimers();
    let seenSignal: AbortSignal | undefined;
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      seenSignal = init.signal ?? undefined;
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    });
    const photo = new File([new Uint8Array(150_000)], 'clip.mp4', { type: 'video/mp4' });
    const settled = uploadToR2('room-sale-images', 'r/1-clip.mp4', photo).then(() => null, (e: unknown) => e);
    await vi.advanceTimersByTimeAsync(uploadDeadlineMs(photo.size));
    const loi = await settled;
    expect(loi).toBeInstanceOf(UploadTimeoutError);
    expect((loi as { ms?: number }).ms).toBe(20_000); // để câu báo nói đúng số giây đã chờ
    expect(seenSignal?.aborted).toBe(true);
  });

  it('video MP4: trả URL công khai như cũ', async () => {
    const { uploadToR2 } = await loadR2();
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 200 }));
    const photo = new File([new Uint8Array(10)], 'clip.mp4', { type: 'video/mp4' });
    await expect(uploadToR2('room-sale-images', 'r/1-clip.mp4', photo)).resolves.toBe(
      'https://img.example.test/room-sale-images/r/1-clip.mp4',
    );
  });
});

describe('R2 ảnh phòng qua PUT', () => {
  const bucket = 'room-sale-images';
  const key = 'u/a.jpg';
  const url = 'https://img.example.test/' + bucket + '/' + key;
  const file = new File(['abc'], 'a.jpg', { type: 'image/jpeg' });
  function setup(replies: Array<[number, object, number?]>) {
    const requests: Array<{ url: string; file: File }> = [];
    vi.stubGlobal('XMLHttpRequest', class {
      upload = { onload: vi.fn() };
      onload = vi.fn();
      onerror = vi.fn();
      onabort = vi.fn();
      status = 0;
      responseText = '';
      url = '';
      open(method: string, path: string) {
        expect(method).toBe('PUT');
        this.url = path;
      }
      setRequestHeader() {}
      abort() { this.onabort(); }
      send(body: File) {
        requests.push({ url: this.url, file: body });
        const [status, data, ms = 0] = replies.shift()!;
        this.upload.onload();
        this.status = status;
        this.responseText = JSON.stringify(data);
        setTimeout(() => status ? this.onload() : this.onerror(), ms);
      }
    });
    return requests;
  }

  it('chờ phản hồi 31 giây, chỉ PUT một lần và báo chờ biên nhận', async () => {
    const { uploadToR2 } = await loadR2();
    vi.useFakeTimers();
    const calls = setup([[200, { ok: true, url }, 31_000]]);
    const onProgress = vi.fn();
    const done = uploadToR2(bucket, key, file, { onProgress });
    await vi.advanceTimersByTimeAsync(31_000);
    await expect(done).resolves.toBe(url);
    expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ phase: 'waiting' }));
    expect(calls).toHaveLength(1);
  });

  it.each(['abc', 'xyz'])('mất phản hồi rồi 409: đối chiếu byte, kể cả cùng cỡ (%s)', async bytes => {
    const { uploadToR2 } = await loadR2();
    vi.useFakeTimers();
    const calls = setup([[0, {}], [409, {}]]);
    const read = vi.fn(async () => new Response(bytes));
    vi.stubGlobal('fetch', read);
    const done = uploadToR2(bucket, key, file).catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    if (bytes === 'abc') await expect(done).resolves.toBe(url);
    else await expect(done).resolves.toMatchObject({ statusCode: 409 });
    expect(calls).toHaveLength(2);
    expect(calls[0].file).toBe(file);
    expect(calls[1]).toEqual(calls[0]);
    expect(read).toHaveBeenCalledOnce();
  });

  it('đọc lại ảnh chậm 31 giây sau 409, lỗi đọc chỉ thử GET và không PUT thêm', async () => {
    const { uploadToR2 } = await loadR2();
    vi.useFakeTimers();
    const calls = setup([[0, {}], [409, {}]]);
    const read = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 31_000));
      return new Response('abc');
    });
    vi.stubGlobal('fetch', read);
    const done = uploadToR2(bucket, key, file);
    await vi.advanceTimersByTimeAsync(34_000);
    await expect(done).resolves.toBe(url);
    expect(read).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(2);
  });

  it('gỡ ảnh khi đang đối chiếu thì huỷ luôn lệnh đọc', async () => {
    const { uploadToR2 } = await loadR2();
    vi.useFakeTimers();
    const calls = setup([[0, {}], [409, {}]]);
    const cancel = new AbortController();
    const read = vi.fn((_url: string, _options: RequestInit) => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', read);
    const done = uploadToR2(bucket, key, file, { signal: cancel.signal }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2_000);
    cancel.abort();
    await expect(done).resolves.toMatchObject({ name: 'AbortError' });
    expect(read.mock.calls[0]?.[1].signal?.aborted).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('không chấp nhận URL sai, 200 rỗng, hoặc trùng ngay lần đầu', async () => {
    const { uploadToR2 } = await loadR2();
    vi.useFakeTimers();
    const calls = setup([[200, { ok: true, url: url + 'wrong' }], [200, {}], [200, {}], [409, {}]]);
    const read = vi.fn();
    vi.stubGlobal('fetch', read);
    const done = uploadToR2(bucket, key, file).catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    await expect(done).resolves.toMatchObject({ name: 'UploadTimeoutError' });
    const conflict = uploadToR2(bucket, key, file).catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    await expect(conflict).resolves.toMatchObject({ statusCode: 409 });
    expect(calls).toHaveLength(4);
    expect(read).not.toHaveBeenCalled();
  });
});
