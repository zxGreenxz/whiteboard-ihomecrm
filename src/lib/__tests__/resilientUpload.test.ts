// Đường tải chịu mạng điện thoại chập chờn (chủ chốt 03/10/2026). Kiểm phần lõi với
// mạng giả + đồng hồ giả: mạng đứng thì huỷ THẬT rồi tự tải lại; lần trước đã lên mà
// mất trả lời thì 409 + đúng cỡ = xong (đo trên TEST: 409 KeyAlreadyExists); máy chủ
// từ chối hẳn thì không tải lại; người dùng huỷ thì dừng ngay; hết hạn tổng thì báo.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const kho = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { storage: { from: () => ({ info: kho.info }) } } }));

import {
  CONNECT_MS,
  createJobPhotoSender,
  MAX_ATTEMPTS,
  PATIENT_STALL_MAX_MS,
  STALL_MS,
  patientResponseWaitMs,
  responseWaitMs,
  storedObjectSize,
  uploadResilient,
  UploadRejectedError,
  type SendRequest,
  type SendResult,
  type UploadDeps,
  type UploadProgress,
} from '../storage/resilientUpload';
import { isAbortError, patientUploadDeadlineMs, UploadTimeoutError } from '../uploadDeadline';

const FILE = new File([new Uint8Array(40_000)], 'bill.webp', { type: 'image/webp' });
const KEY = 'u1/1790000000000-abc123-bill.webp';

/** Một lần gửi giả: test quyết định nó nhích byte, xong, hỏng hay đứng im. */
type Kich = (req: SendRequest) => Promise<SendResult>;

const receiptFor = (req: SendRequest) => JSON.stringify({ Key: req.url.split('/storage/v1/object/')[1] });
const ok: Kich = async (req) => {
  req.onActivity({ loaded: 40_000, total: 40_100, done: false });
  req.onActivity({ loaded: 40_100, total: 40_100, done: true });
  return { status: 200, text: receiptFor(req) };
};
/** Mạng đứng: không bao giờ trả lời, chỉ dừng khi bị huỷ. */
const dungIm: Kich = (req) =>
  new Promise((_, reject) => {
    req.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });
const traLoi = (status: number, body: object): Kich => async () => ({ status, text: JSON.stringify(body) });

function deps(kichBan: Kich[], over: Partial<UploadDeps> = {}) {
  const sent: SendRequest[] = [];
  const d: UploadDeps = {
    send: (req) => {
      sent.push(req);
      const k = kichBan.shift();
      if (!k) throw new Error('gửi quá số lần trong kịch bản');
      return k(req);
    },
    getToken: vi.fn(async () => 'token-phien'),
    storedSize: vi.fn(async () => null),
    remove: vi.fn(async () => undefined),
    baseUrl: 'https://kho.test',
    apiKey: 'khoa-cong-khai',
    isOnline: () => true,
    waitOnline: vi.fn(async () => undefined),
    ...over,
  };
  return { d, sent };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('uploadResilient', () => {
  it('mở lại trang đối chiếu được ảnh đã lưu thì không gửi thêm lần nào', async () => {
    const { d, sent } = deps([], { storedSize: async () => FILE.size });
    const result = await uploadResilient('job-attachments', KEY, FILE, { patient: true, resume: true }, d);
    expect(result).toMatchObject({ path: KEY, attempts: 0 });
    expect(sent).toHaveLength(0);
  });

  it('khôi phục từ máy không nhận nhầm ảnh khác và không dọn khoá cũ', async () => {
    const { d, sent } = deps([], { storedSize: async () => FILE.size + 1 });
    await expect(uploadResilient('job-attachments', KEY, FILE, { resume: true }, d)).rejects.toMatchObject({ statusCode: 409 });
    expect(sent).toHaveLength(0);
    expect(d.remove).not.toHaveBeenCalled();
  });

  it('chuyển ứng dụng ba phút, quay lại chỉ gửi tiếp đúng khoá khi lần đầu bị ngắt', async () => {
    const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('document', page);
    try {
      const { d, sent } = deps([dungIm, ok]);
      const result = uploadResilient('job-attachments', KEY, FILE, { patient: true }, d);
      await vi.advanceTimersByTimeAsync(100);
      page.visibilityState = 'hidden';
      page.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(180_000);
      expect(sent).toHaveLength(1);
      page.visibilityState = 'visible';
      page.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(result).resolves.toMatchObject({ path: KEY, attempts: 2 });
      expect(sent[1].url).toBe(sent[0].url);
    } finally { vi.unstubAllGlobals(); }
  });

  it('kho đã nhận ảnh khi iPhone tắt màn hình thì mở lại chỉ đọc biên nhận', async () => {
    const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('document', page);
    try {
      const { d, sent } = deps([dungIm], { storedSize: vi.fn(async () => FILE.size) });
      const result = uploadResilient('job-attachments', KEY, FILE, { patient: true }, d);
      await vi.advanceTimersByTimeAsync(100);
      page.visibilityState = 'hidden';
      page.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(180_000);
      expect(sent).toHaveLength(1);
      page.visibilityState = 'visible';
      page.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(result).resolves.toMatchObject({ path: KEY, attempts: 1 });
      expect(sent).toHaveLength(1);
      expect(d.storedSize).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllGlobals(); }
  });

  it('gửi đúng multipart như storage-js: khoá, phiên, x-upsert=false; báo % và xong ngay lần đầu', async () => {
    const { d, sent } = deps([ok]);
    const tien: UploadProgress[] = [];
    const kq = await uploadResilient('income-expense-attachments', KEY, FILE, { onProgress: (p) => tien.push(p) }, d);
    expect(kq).toMatchObject({ path: KEY, attempts: 1 });
    expect(sent[0].url).toBe('https://kho.test/storage/v1/object/income-expense-attachments/u1/1790000000000-abc123-bill.webp');
    expect(sent[0].headers).toEqual({ apikey: 'khoa-cong-khai', Authorization: 'Bearer token-phien', 'x-upsert': 'false' });
    expect(sent[0].body.get('cacheControl')).toBe('31536000');
    expect(sent[0].body.get('')).toBeInstanceOf(File);
    expect(tien.map((p) => p.phase)).toEqual(['sending', 'waiting']);
    expect(d.remove).not.toHaveBeenCalled();
  });

  it('chưa có phiên: dùng khoá công khai làm Bearer (như supabase-js), để máy chủ tự từ chối theo quyền', async () => {
    const { d, sent } = deps([ok], { getToken: async () => null });
    await uploadResilient('b', KEY, FILE, {}, d);
    expect(sent[0].headers.Authorization).toBe('Bearer khoa-cong-khai');
  });

  it('không nối được (không nhích byte nào): quá CONNECT_MS thì huỷ THẬT lần đó rồi tải lại', async () => {
    const { d, sent } = deps([dungIm, ok]);
    const p = uploadResilient('b', KEY, FILE, {}, d);
    await vi.advanceTimersByTimeAsync(CONNECT_MS - 1);
    expect(sent).toHaveLength(1);
    expect(sent[0].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(500); // nghỉ trước lần 2
    await expect(p).resolves.toMatchObject({ attempts: 2 });
  });

  it('đang gửi thì đứng: không nhích byte nào STALL_MS là tải lại (nhích đều thì không bị cắt)', async () => {
    const nhichRoiDung: Kich = (req) => {
      req.onActivity({ loaded: 1_000, total: 40_100, done: false });
      return dungIm(req);
    };
    const { d, sent } = deps([nhichRoiDung, ok]);
    const p = uploadResilient('b', KEY, FILE, {}, d);
    await vi.advanceTimersByTimeAsync(STALL_MS - 1);
    expect(sent[0].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toMatchObject({ attempts: 2 });
  });

  it('gửi xong mà chờ trả lời quá lâu: tải lại; hạn chờ có tính thời gian đẩy tệp ở mạng yếu', async () => {
    const guiXongRoiDung: Kich = (req) => {
      req.onActivity({ loaded: 40_100, total: 40_100, done: true });
      return dungIm(req);
    };
    const { d, sent } = deps([guiXongRoiDung, ok]);
    const p = uploadResilient('b', KEY, FILE, {}, d);
    const han = responseWaitMs(FILE.size);
    expect(han).toBeGreaterThan(8_000);
    await vi.advanceTimersByTimeAsync(han - 1);
    expect(sent[0].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toMatchObject({ attempts: 2 });
  });

  it('rớt mạng (lỗi mạng) rồi máy chủ 503: tải lại tới lần thứ ba thì được', async () => {
    const rot: Kich = async () => { throw new TypeError('Network request failed'); };
    const { d } = deps([rot, traLoi(503, { statusCode: '503', message: 'busy' }), ok]);
    const tien: UploadProgress[] = [];
    const p = uploadResilient('b', KEY, FILE, { onProgress: (x) => tien.push(x) }, d);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(p).resolves.toMatchObject({ attempts: 3 });
    expect(tien.filter((x) => x.phase === 'retrying').map((x) => x.attempt)).toEqual([2, 3]);
  });

  it('lượt CUỐI không bị cắt vì "đứng": mạng rất yếu mà vẫn nhích thì chạy tới hạn tổng, khỏi tải lại từ 0', async () => {
    const chamMaVanToi: Kich = (req) =>
      new Promise((resolve, reject) => {
        req.onActivity({ loaded: 1_000, total: 40_100, done: false });
        // Đứng 10 giây (quá STALL_MS) rồi mới xong.
        const t = setTimeout(() => resolve({ status: 200, text: receiptFor(req) }), 10_000);
        req.signal.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('a', 'AbortError')); });
      });
    const { d, sent } = deps([dungIm, dungIm, chamMaVanToi]);
    const p = uploadResilient('b', KEY, FILE, {}, d);
    await vi.advanceTimersByTimeAsync(CONNECT_MS * 2 + 2_000 + 10_000);
    await expect(p).resolves.toMatchObject({ attempts: 3 });
    expect(sent[2].signal.aborted).toBe(false);
  });

  it('lấy phiên bị treo (auth-js chờ khoá không giới hạn): mỗi lượt chỉ chờ CONNECT_MS, hết lượt thì báo — không treo "0%" mãi', async () => {
    const { d, sent } = deps([], { getToken: () => new Promise<string | null>(() => {}) });
    const p = uploadResilient('b', KEY, FILE, {}, d).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(CONNECT_MS * 3 + 2_000);
    expect(await p).toBeInstanceOf(UploadTimeoutError);
    expect(sent).toHaveLength(0);
  });

  it('gỡ ảnh đúng lúc đang lấy phiên: dừng ngay, KHÔNG gửi tệp đi', async () => {
    const ctl = new AbortController();
    const { d, sent } = deps([ok], { getToken: () => new Promise<string | null>(() => {}) });
    const p = uploadResilient('b', KEY, FILE, { signal: ctl.signal }, d).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(100);
    ctl.abort();
    expect(isAbortError(await p)).toBe(true);
    expect(sent).toHaveLength(0);
  });

  it('409 ngay lượt đầu: không nhận vơ dù trùng cỡ', async () => {
    const storedSize = vi.fn(async () => FILE.size);
    const { d } = deps([traLoi(400, { statusCode: '409', error: 'Duplicate' })], { storedSize });
    await expect(uploadResilient('b', KEY, FILE, {}, d)).rejects.toMatchObject({ statusCode: 409 });
    expect(storedSize).not.toHaveBeenCalled();
  });

  it('409 mà chưa đọc được cỡ (mạng chập chờn): hỏi lại ở lượt sau rồi mới kết luận', async () => {
    const rot: Kich = async () => { throw new TypeError('Network request failed'); };
    const trung = traLoi(400, { statusCode: '409', error: 'Duplicate' });
    const storedSize = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(FILE.size);
    const { d } = deps([rot, trung, trung], { storedSize });
    const p = uploadResilient('b', KEY, FILE, {}, d);
    await vi.advanceTimersByTimeAsync(2_500);
    await expect(p).resolves.toMatchObject({ attempts: 3 });
    expect(storedSize).toHaveBeenCalledTimes(2);
  });

  it('navigator.onLine báo sai (WebView/VPN): chỉ chờ có mạng 3 giây rồi vẫn gửi', async () => {
    const waitOnline = vi.fn((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const { d, sent } = deps([ok], { isOnline: () => false, waitOnline });
    const p = uploadResilient('b', KEY, FILE, {}, d);
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(p).resolves.toMatchObject({ attempts: 1 });
    expect(waitOnline).toHaveBeenCalledWith(3_000, expect.any(AbortSignal));
    expect(sent).toHaveLength(1);
  });

  it('lần trước đã lên mà mất trả lời: lần sau nhận 409, kho có đúng cỡ tệp ⇒ coi là xong, không tạo bản trùng', async () => {
    const lenRoiMatTraLoi: Kich = async () => { throw new TypeError('Network request failed'); };
    const storedSize = vi.fn(async () => FILE.size);
    const { d } = deps(
      [lenRoiMatTraLoi, traLoi(400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' })],
      { storedSize },
    );
    const p = uploadResilient('income-expense-attachments', KEY, FILE, {}, d);
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toMatchObject({ path: KEY, attempts: 2 });
    expect(storedSize).toHaveBeenCalledWith('income-expense-attachments', KEY);
    expect(d.remove).not.toHaveBeenCalled();
  });

  it('409 mà cỡ trong kho khác: KHÔNG nhận nhầm tệp khác', async () => {
    const rot: Kich = async () => { throw new TypeError('Network request failed'); };
    const { d } = deps(
      [rot, traLoi(400, { statusCode: '409', error: 'Duplicate' })],
      { storedSize: async () => 12 },
    );
    const p = uploadResilient('b', KEY, FILE, {}, d).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(500);
    expect(await p).toMatchObject({ statusCode: 409 });
  });

  it('máy chủ từ chối hẳn (quyền): không tải lại, ném lỗi có mã', async () => {
    const { d, sent } = deps([
      traLoi(400, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' }),
    ]);
    const loi = await uploadResilient('b', KEY, FILE, {}, d).catch((e: unknown) => e);
    expect(loi).toBeInstanceOf(UploadRejectedError);
    expect(loi).toMatchObject({ statusCode: 403 });
    expect(sent).toHaveLength(1);
  });

  it('phiên hết hạn đúng lúc gửi: lấy phiên mới rồi tải lại', async () => {
    const { d } = deps([traLoi(400, { statusCode: '403', error: 'Unauthorized', message: 'jwt expired' }), ok]);
    const p = uploadResilient('b', KEY, FILE, {}, d);
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toMatchObject({ attempts: 2 });
    expect(d.getToken).toHaveBeenCalledTimes(2);
  });

  it('mất mạng: chờ có mạng lại rồi mới gửi tiếp, không đốt lượt tải', async () => {
    let online = false;
    const waitOnline = vi.fn(async () => { online = true; });
    const rot: Kich = async () => { throw new TypeError('Network request failed'); };
    const { d } = deps([rot, ok], { isOnline: () => online, waitOnline });
    const tien: UploadProgress[] = [];
    const p = uploadResilient('b', KEY, FILE, { onProgress: (x) => tien.push(x) }, d);
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toMatchObject({ attempts: 2 });
    expect(waitOnline).toHaveBeenCalled();
    expect(tien.some((x) => x.phase === 'offline')).toBe(true);
  });

  it('người dùng huỷ giữa chừng: dừng ngay, ném AbortError, dọn khoá phòng lần gửi đã kịp lên', async () => {
    const ctl = new AbortController();
    const { d, sent } = deps([dungIm]);
    const p = uploadResilient('b', KEY, FILE, { signal: ctl.signal }, d);
    await vi.advanceTimersByTimeAsync(100);
    ctl.abort();
    const loi = await p.catch((e: unknown) => e);
    expect(isAbortError(loi)).toBe(true);
    expect(sent[0].signal.aborted).toBe(true);
    expect(sent).toHaveLength(1);
    expect(d.remove).toHaveBeenCalledWith('b', KEY);
  });

  it(`mạng đứng cả ${MAX_ATTEMPTS} lượt: lượt cuối chờ tới hạn tổng 45 giây rồi báo đúng số giây, dọn lần gửi dở`, async () => {
    const { d, sent } = deps([dungIm, dungIm, dungIm]);
    const p = uploadResilient('b', KEY, FILE, {}, d).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(45_000);
    const loi = await p;
    expect(loi).toBeInstanceOf(UploadTimeoutError);
    expect(sent).toHaveLength(MAX_ATTEMPTS);
    expect((loi as UploadTimeoutError).ms).toBe(45_000);
    expect(d.remove).toHaveBeenCalledWith('b', KEY);
  });

  // Kho residence-docs chỉ cho đọc tệp khi đã có dòng hồ sơ ⇒ chưa hỏi được cỡ để đối chiếu.
  // Khoá mang đuôi ngẫu nhiên của riêng lần tải, kho chỉ ghi nhận tệp khi đã nhận trọn thân:
  // gửi LẠI mà trùng khoá nghĩa là chính tệp này đã lên ở lần trước. Trước 04/12/2026 ca này
  // ném lỗi, người dùng phải chụp lại dù ảnh đã nằm trong kho.
  it('kho tạm trú chỉ cho đọc sau khi gắn hồ sơ: gửi lại nhận 409 ⇒ tệp đã lên, trả `unverified` cho nơi gọi đối chiếu sau', async () => {
    const lostResponse: Kich = async () => { throw new TypeError('network error'); };
    const { d, sent } = deps([lostResponse, traLoi(409, {})]);
    const p = uploadResilient('residence-docs', KEY, FILE, { readableBeforeAttach: false }, d);
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toMatchObject({ path: KEY, attempts: 2, unverified: true });
    expect(sent).toHaveLength(2);
    expect(d.storedSize).not.toHaveBeenCalled();
    expect(d.remove).not.toHaveBeenCalled();
  });

  it('kho tạm trú: 409 ngay lần gửi ĐẦU vẫn là chuyện lạ — từ chối, không nhận vơ', async () => {
    const { d } = deps([traLoi(409, {})]);
    await expect(uploadResilient('residence-docs', KEY, FILE, { readableBeforeAttach: false }, d))
      .rejects.toMatchObject({ statusCode: 409 });
  });

  it('kho đọc được ngay: 409 đúng cỡ là xong hẳn, không mang cờ `unverified`', async () => {
    const rot: Kich = async () => { throw new TypeError('Network request failed'); };
    const { d } = deps([rot, traLoi(400, { statusCode: '409', error: 'Duplicate' })], { storedSize: async () => FILE.size });
    const p = uploadResilient('b', KEY, FILE, {}, d);
    await vi.advanceTimersByTimeAsync(500);
    expect(await p).not.toHaveProperty('unverified');
  });
  it('mất mạng thật (gửi lỗi và máy báo mất mạng): chờ có mạng tới hạn tổng, không gửi dồn 3 lượt vô ích', async () => {
    const rot: Kich = async () => { throw new TypeError('Network request failed'); };
    const waitOnline = vi.fn((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const { d, sent } = deps([rot], { isOnline: () => false, waitOnline });
    const p = uploadResilient('b', KEY, FILE, {}, d).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(46_000);
    const loi = await p;
    expect(loi).toBeInstanceOf(UploadTimeoutError);
    expect(sent).toHaveLength(1);
    // ≈ hạn tổng 45 giây (đồng hồ giả tính vài nhịp 0 ms thành 1 ms).
    expect((loi as UploadTimeoutError).ms).toBeGreaterThanOrEqual(45_000);
    expect((loi as UploadTimeoutError).ms).toBeLessThan(45_100);
  });

  it('đi qua vùng mất sóng 15 giây (thang máy): có mạng lại thì tự tải tiếp, không đốt lượt', async () => {
    let online = true;
    const rotRoiMatSong: Kich = async () => {
      online = false;
      throw new TypeError('Network request failed');
    };
    const waitOnline = vi.fn((ms: number) => new Promise<void>((r) => {
      setTimeout(() => { online = true; r(); }, Math.min(ms, 15_000));
    }));
    const tien: UploadProgress[] = [];
    const { d, sent } = deps([rotRoiMatSong, ok], { isOnline: () => online, waitOnline });
    const p = uploadResilient('b', KEY, FILE, { onProgress: (x) => tien.push(x) }, d);
    await vi.advanceTimersByTimeAsync(15_500);
    await expect(p).resolves.toMatchObject({ attempts: 2 }); // 2 lần gửi thật
    expect(sent).toHaveLength(2);
    expect(tien.some((x) => x.phase === 'offline')).toBe(true);
  });

  it('mất sóng đúng lúc chờ trả lời mà máy chủ ĐÃ lưu: có mạng lại, gửi lại nhận 409 đúng cỡ ⇒ xong, không báo "từ chối"', async () => {
    let online = true;
    const daLuuMaMatTraLoi: Kich = async () => {
      online = false;
      throw new TypeError('Network request failed');
    };
    const waitOnline = vi.fn((ms: number) => new Promise<void>((r) => {
      setTimeout(() => { online = true; r(); }, Math.min(ms, 10_000));
    }));
    const storedSize = vi.fn(async () => FILE.size);
    const { d } = deps(
      [daLuuMaMatTraLoi, traLoi(400, { statusCode: '409', error: 'Duplicate' })],
      { isOnline: () => online, waitOnline, storedSize },
    );
    const p = uploadResilient('b', KEY, FILE, {}, d);
    await vi.advanceTimersByTimeAsync(10_500);
    await expect(p).resolves.toMatchObject({ path: KEY, attempts: 2 });
    expect(storedSize).toHaveBeenCalledWith('b', KEY);
    expect(d.remove).not.toHaveBeenCalled();
  });

  it('máy chủ lỗi 5xx cả 3 lượt: báo máy chủ lỗi, không đổ cho mạng chậm', async () => {
    const loi500 = traLoi(500, { statusCode: '500', message: 'internal' });
    const { d } = deps([loi500, loi500, loi500]);
    const p = uploadResilient('b', KEY, FILE, {}, d).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2_000);
    const loi = await p;
    expect(loi).toBeInstanceOf(UploadRejectedError);
    expect(loi).toMatchObject({ statusCode: 500 });
  });
});

// Đường "kiên nhẫn" (04/12/2026) cho ảnh giấy tờ gửi nguyên byte. Đo log biên production
// 28/11–04/12 (97 lượt tải ≥150 KB): đường gửi lên tới Cloudflare Hong Kong trung vị 117 KB/giây
// trên Viettel, 1/10 số lượt ≤21 KB/giây — ảnh hồ sơ tạm trú 2,8 MB gửi hàng chục giây mà không
// hề đứng; hạn 60 giây cắt oan lượt còn đang nhích byte.
describe('uploadResilient — đường kiên nhẫn (`patient`)', () => {
  /** Ảnh hồ sơ sau khi thu về JPEG (~0,5 MB) và ảnh gốc 12 MP của iPhone. */
  const PHOTO = new File([new Uint8Array(520_000)], 'ct01.jpg', { type: 'image/jpeg' });
  const ORIGINAL = new File([new Uint8Array(2_870_000)], 'image.jpg', { type: 'image/jpeg' });

  /**
   * Mạng giả: cứ `gapMs` nhích một ít byte; tới `stopAtMs` thì đứng hẳn; tới `sentAtMs` thì
   * giao hết byte, `replyMs` sau đó máy chủ trả 200. `firstNow` = nhích ngay lúc bắt đầu gửi.
   */
  function mang(o: { gapMs: number; total: number; stopAtMs?: number; sentAtMs?: number; replyMs?: number; firstNow?: boolean }): Kich {
    return (req) => new Promise((resolve, reject) => {
      const timers: ReturnType<typeof setTimeout>[] = [];
      const step = Math.max(1, Math.floor(o.total / 1_000));
      let loaded = 0;
      const nhich = () => {
        loaded += step;
        req.onActivity({ loaded, total: o.total, done: false });
      };
      if (o.firstNow) nhich();
      const tick = setInterval(nhich, o.gapMs);
      if (o.stopAtMs !== undefined) timers.push(setTimeout(() => clearInterval(tick), o.stopAtMs + 1));
      if (o.sentAtMs !== undefined) {
        timers.push(setTimeout(() => {
          clearInterval(tick);
          req.onActivity({ loaded: o.total, total: o.total, done: true });
          const traLoi200 = () => resolve({ status: 200, text: receiptFor(req) });
          // Đồng hồ giả tính hẹn 0 ms đặt giữa nhịp thành 1 ms ⇒ trả lời ngay thì gọi thẳng.
          if (o.replyMs) timers.push(setTimeout(traLoi200, o.replyMs));
          else traLoi200();
        }, o.sentAtMs));
      }
      req.signal.addEventListener('abort', () => {
        clearInterval(tick);
        timers.forEach(clearTimeout);
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  }

  it('hạn tổng 90 giây cho ảnh dưới 1 MB, thêm 65 giây mỗi MB vượt — đủ cho mạng ~20 KB/giây', () => {
    expect(patientUploadDeadlineMs(PHOTO.size)).toBe(90_000);
    expect(patientUploadDeadlineMs(ORIGINAL.size)).toBe(220_000);
    // Ảnh gốc 2,87 MB ở 21 KB/giây (mức của 1/10 số lượt chậm nhất đo được) vẫn kịp.
    expect(ORIGINAL.size / 21_000 * 1_000).toBeLessThan(patientUploadDeadlineMs(ORIGINAL.size));
  });

  it('mạng chậm mà vẫn nhích (7 giây mới báo byte một lần): KHÔNG cắt, gửi một lần là xong; đường thường thì cắt oan', async () => {
    const cham = () => mang({ gapMs: 7_000, total: PHOTO.size, sentAtMs: 70_000 });
    const kienNhan = deps([cham()]);
    const p = uploadResilient('residence-docs', KEY, PHOTO, { patient: true }, kienNhan.d);
    await vi.advanceTimersByTimeAsync(70_000);
    await expect(p).resolves.toMatchObject({ attempts: 1, path: KEY });
    expect(kienNhan.sent[0].signal.aborted).toBe(false);

    // Cùng mạng đó trên đường thường: byte đầu ở giây 7, im 6 giây ⇒ bị cắt ở giây 13.
    const thuong = deps([cham(), ok]);
    const q = uploadResilient('b', KEY, PHOTO, {}, thuong.d);
    await vi.advanceTimersByTimeAsync(7_000 + STALL_MS);
    expect(thuong.sent[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    await q;
  });

  it('mạng đứng thật khi mới gửi được vài giây: vẫn cắt sau STALL_MS và tự tải lại như đường thường', async () => {
    const { d, sent } = deps([mang({ gapMs: 1_000, total: PHOTO.size, firstNow: true, stopAtMs: 0 }), ok]);
    const p = uploadResilient('residence-docs', KEY, PHOTO, { patient: true }, d);
    await vi.advanceTimersByTimeAsync(STALL_MS - 1);
    expect(sent[0].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toMatchObject({ attempts: 2 });
  });

  it('đã gửi 30 giây rồi mới đứng: chờ tới PATIENT_STALL_MAX_MS rồi mới bỏ — cắt là gửi lại từ byte 0', async () => {
    const { d, sent } = deps([mang({ gapMs: 2_000, total: PHOTO.size, stopAtMs: 30_000 }), ok]);
    const p = uploadResilient('residence-docs', KEY, PHOTO, { patient: true }, d);
    await vi.advanceTimersByTimeAsync(30_000 + PATIENT_STALL_MAX_MS - 1);
    expect(sent[0].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toMatchObject({ attempts: 2 });
  });

  it('trình duyệt báo "đã giao hết byte" sớm rồi mới đẩy dần lên mạng: chờ trả lời đủ lâu cho mạng ~16 KB/giây', async () => {
    // Giao hết ngay, 30 giây sau máy chủ mới trả lời. Đường thường chỉ chờ ~24 giây.
    expect(responseWaitMs(PHOTO.size)).toBeLessThan(30_000);
    expect(patientResponseWaitMs(PHOTO.size)).toBeGreaterThan(30_000);
    const { d, sent } = deps([mang({ gapMs: 1_000, total: PHOTO.size, sentAtMs: 0, replyMs: 30_000 })]);
    const p = uploadResilient('residence-docs', KEY, PHOTO, { patient: true }, d);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).resolves.toMatchObject({ attempts: 1 });
    expect(sent).toHaveLength(1);
  });

  // Máy báo "đã giao hết byte" ngay (cả tệp nằm trong bộ đệm) trên mạng chậm hơn mức giả định
  // 16 KB/giây: lần 1 bị cắt ở mốc chờ trả lời. Cắt lần 2 ở cùng mốc thì hỏng y hệt rồi hết
  // hạn 90 giây — nên mốc này chỉ cắt một lần, lần gửi sau chờ tới hạn tổng.
  it('đã bị cắt một lần khi chờ trả lời: lần gửi sau KHÔNG cắt ở mốc đó nữa — mạng ~12 KB/giây vẫn xong ở lần 2', async () => {
    const dayCham = () => mang({ gapMs: 1_000, total: PHOTO.size, sentAtMs: 0, replyMs: 43_300 });
    const { d, sent } = deps([dayCham(), dayCham()]);
    const p = uploadResilient('residence-docs', KEY, PHOTO, { patient: true }, d);
    await vi.advanceTimersByTimeAsync(patientResponseWaitMs(PHOTO.size) - 1);
    expect(sent[0].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent[0].signal.aborted).toBe(true);
    // Nghỉ 0,5 giây rồi gửi lần 2; lần này chờ quá mốc cũ (40,5 giây) vẫn không bị cắt.
    await vi.advanceTimersByTimeAsync(500 + 43_300 + 10);
    await expect(p).resolves.toMatchObject({ attempts: 2 });
    expect(sent).toHaveLength(2);
    expect(sent[1].signal.aborted).toBe(false);
  });

  it('giao hết byte rồi mất trả lời mà kho ĐÃ lưu: cắt ở mốc chờ, gửi lại nhận 409 ⇒ `unverified`, không hỏi cỡ, không dọn khoá', async () => {
    const guiXongRoiIm = mang({ gapMs: 1_000, total: PHOTO.size, sentAtMs: 0, replyMs: 10 * 60_000 });
    const { d, sent } = deps([guiXongRoiIm, traLoi(409, {})]);
    const p = uploadResilient('residence-docs', KEY, PHOTO, { patient: true, readableBeforeAttach: false }, d);
    await vi.advanceTimersByTimeAsync(patientResponseWaitMs(PHOTO.size));
    expect(sent[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toMatchObject({ path: KEY, attempts: 2, unverified: true });
    expect(d.storedSize).not.toHaveBeenCalled();
    expect(d.remove).not.toHaveBeenCalled();
  });

  it('nhịp báo byte thưa (3 giây một lần) rồi đứng: khoảng lặng được phép = 3 lần nhịp đã thấy, không cắt ở STALL_MS', async () => {
    // Nhích ở giây 3 và 6 rồi đứng. Chỉ theo thời gian đã gửi (6 giây) thì cắt ở giây 12;
    // theo nhịp đã thấy (3 × 3 giây) thì tới giây 15 mới cắt.
    const { d, sent } = deps([mang({ gapMs: 3_000, total: PHOTO.size, stopAtMs: 6_000 }), ok]);
    const p = uploadResilient('residence-docs', KEY, PHOTO, { patient: true }, d);
    await vi.advanceTimersByTimeAsync(6_000 + 9_000 - 1);
    expect(sent[0].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toMatchObject({ attempts: 2 });
  });

  it('người dùng huỷ giữa lượt kiên nhẫn: dừng ngay, ném AbortError, dọn khoá', async () => {
    const ctl = new AbortController();
    const { d, sent } = deps([mang({ gapMs: 2_000, total: PHOTO.size })]);
    const p = uploadResilient('residence-docs', KEY, PHOTO, { patient: true, signal: ctl.signal }, d);
    await vi.advanceTimersByTimeAsync(10_000);
    ctl.abort();
    const loi = await p.catch((e: unknown) => e);
    expect(isAbortError(loi)).toBe(true);
    expect(sent[0].signal.aborted).toBe(true);
    expect(sent).toHaveLength(1);
    expect(d.remove).toHaveBeenCalledWith('residence-docs', KEY);
  });

  it('gửi mất 20 giây thì chờ trả lời ít nhất chừng đó nữa: phần còn trong bộ đệm của máy cũng đi chậm như vậy', async () => {
    const { d, sent } = deps([mang({ gapMs: 4_000, total: FILE.size, sentAtMs: 20_000, replyMs: 25_000 })]);
    const p = uploadResilient('residence-docs', KEY, FILE, { patient: true }, d);
    await vi.advanceTimersByTimeAsync(45_000);
    await expect(p).resolves.toMatchObject({ attempts: 1 });
    expect(sent[0].signal.aborted).toBe(false);
  });

  it('mạng chết hẳn, chưa byte nào đi: bỏ cuộc ở đúng mốc của đường thường (45 giây), không bắt chờ hết 90 giây', async () => {
    const { d, sent } = deps([dungIm, dungIm, dungIm]);
    const p = uploadResilient('residence-docs', KEY, PHOTO, { patient: true }, d).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(45_000);
    const loi = await p;
    expect(loi).toBeInstanceOf(UploadTimeoutError);
    expect((loi as UploadTimeoutError).ms).toBe(45_000);
    expect(sent).toHaveLength(MAX_ATTEMPTS);
    expect(d.remove).toHaveBeenCalledWith('residence-docs', KEY);
  });

  it('trình duyệt không báo tiến độ (chưa thấy byte nào) mà lượt cuối vẫn xong trước mốc đường thường: được nhận', async () => {
    // Hai lượt đầu im 8 giây thì cắt; lượt cuối bắt đầu ở giây 18, máy chủ trả lời ở giây 40.
    const xongMuon: Kich = (req) => new Promise((resolve, reject) => {
      const t = setTimeout(() => resolve({ status: 200, text: receiptFor(req) }), 22_000);
      req.signal.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('a', 'AbortError')); });
    });
    const { d, sent } = deps([dungIm, dungIm, xongMuon]);
    const p = uploadResilient('residence-docs', KEY, PHOTO, { patient: true }, d);
    await vi.advanceTimersByTimeAsync(40_000);
    await expect(p).resolves.toMatchObject({ attempts: 3 });
    expect(sent[2].signal.aborted).toBe(false);
  });

  it('đã từng thấy byte đi mà lượt cuối im hẳn: 20 giây là bỏ, không ngồi tới hết hạn tổng', async () => {
    const nhichRoiDung = mang({ gapMs: 1_000, total: PHOTO.size, firstNow: true, stopAtMs: 0 });
    const { d, sent } = deps([nhichRoiDung, dungIm, dungIm]);
    const p = uploadResilient('residence-docs', KEY, PHOTO, { patient: true }, d).catch((e: unknown) => e);
    // Lượt 1 cắt ở giây 6; nghỉ 0,5; lượt 2 im 8 giây, cắt ở 14,5; nghỉ 1,5; lượt 3 từ giây 16.
    await vi.advanceTimersByTimeAsync(16_000 + PATIENT_STALL_MAX_MS - 1);
    expect(sent).toHaveLength(3);
    expect(sent[2].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const loi = await p;
    expect(loi).toBeInstanceOf(UploadTimeoutError);
    expect((loi as UploadTimeoutError).ms).toBe(16_000 + PATIENT_STALL_MAX_MS);
    expect((loi as UploadTimeoutError).ms).toBeLessThan(patientUploadDeadlineMs(PHOTO.size));
  });

  it('còn nhích byte tới hết hạn tổng 90 giây: báo quá hạn đúng số giây, KHÔNG gửi lại từ đầu lần nào', async () => {
    const { d, sent } = deps([mang({ gapMs: 5_000, total: PHOTO.size })]);
    const p = uploadResilient('residence-docs', KEY, PHOTO, { patient: true }, d).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(90_100);
    const loi = await p;
    expect(loi).toBeInstanceOf(UploadTimeoutError);
    expect((loi as UploadTimeoutError).ms).toBeGreaterThanOrEqual(90_000);
    expect((loi as UploadTimeoutError).ms).toBeLessThan(90_100);
    expect(sent).toHaveLength(1);
    expect(d.remove).toHaveBeenCalledWith('residence-docs', KEY);
  });

  it('ảnh gốc 2,87 MB ở ~60 KB/giây (48 giây, đúng mạng Viettel 04/12): trước bị cắt ở giây 60 sát nút, nay xong một lần', async () => {
    const { d, sent } = deps([mang({ gapMs: 500, total: ORIGINAL.size, sentAtMs: 48_000, replyMs: 600 })]);
    const p = uploadResilient('residence-docs', KEY, ORIGINAL, { patient: true }, d);
    await vi.advanceTimersByTimeAsync(48_600);
    await expect(p).resolves.toMatchObject({ attempts: 1 });
    expect(sent).toHaveLength(1);
  });
});

describe('storedObjectSize', () => {
  it('trả cỡ tệp trong kho; kho báo lỗi hoặc không có cỡ thì null (chưa đối chiếu được)', async () => {
    kho.info.mockResolvedValueOnce({ data: { size: 362_376 }, error: null });
    await expect(storedObjectSize('residence-docs', KEY)).resolves.toBe(362_376);
    kho.info.mockResolvedValueOnce({ data: null, error: { message: 'Object not found' } });
    await expect(storedObjectSize('residence-docs', KEY)).resolves.toBeNull();
    kho.info.mockResolvedValueOnce({ data: {}, error: null });
    await expect(storedObjectSize('residence-docs', KEY)).resolves.toBeNull();
  });

  // Lệnh hỏi cỡ không tự có hạn (lấy phiên chờ khoá, mạng đứng thì fetch treo). Nơi gọi sau khi
  // gắn dòng hồ sơ không bọc hạn riêng — treo ở đây là ô ảnh quay mãi dù ảnh đã vào hồ sơ.
  it('lệnh hỏi treo: quá CONNECT_MS thì trả null, không treo người gọi', async () => {
    kho.info.mockReturnValueOnce(new Promise(() => {}));
    let ketQua: number | null | 'chua' = 'chua';
    const p = storedObjectSize('residence-docs', KEY).then((v) => { ketQua = v; });
    await vi.advanceTimersByTimeAsync(CONNECT_MS - 1);
    expect(ketQua).toBe('chua');
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(ketQua).toBeNull();
  });

  // storage-js chỉ gói lỗi mạng/lỗi kho vào `error`. Lỗi ngoài dự kiến thì nó ném — không được
  // đổi thành null ("chưa đối chiếu được") ở đây, kẻo che mất lỗi thật.
  it('lỗi ngoài dự kiến của lệnh hỏi: để nổi lên, không nuốt thành null', async () => {
    kho.info.mockRejectedValueOnce(new TypeError('lỗi lập trình trong lớp kho'));
    await expect(storedObjectSize('residence-docs', KEY)).rejects.toThrow('lỗi lập trình trong lớp kho');
  });
});

describe('ảnh công việc — giữ đúng một tệp cho tới khi kho xác nhận', () => {
  const key = 'user/jobs/job/1790000000000-dau.jpg';
  const file = new File([new Uint8Array(242_334)], 'anh.jpg', { type: 'image/jpeg' });
  const receipt = traLoi(200, { Key: 'job-attachments/' + key });
  const loi = traLoi(503, {});
  const trung = traLoi(400, { statusCode: 409 });
  const wait = async () => { await vi.runAllTimersAsync(); };

  it('đường truyền vẫn nhích trong 31 giây: không cắt ở giây 20, chỉ gửi một lần', async () => {
    const { d, sent } = deps([async req => {
      for (let i = 1; i <= 8; i++) {
        await new Promise(resolve => setTimeout(resolve, 3900));
        req.onActivity({ loaded: Math.round(i * file.size / 8), total: file.size, done: i === 8 });
      }
      return receipt(req);
    }]);
    const report = vi.fn();
    const upload = createJobPhotoSender(key, file, d);
    const done = upload(report, new AbortController().signal);
    await wait();
    await expect(done).resolves.toMatchObject({ path: key });
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ phase: 'waiting' }));
    expect(sent).toHaveLength(1);
    expect(sent[0].signal.aborted).toBe(false);
  });

  it('đã gửi hết vào bộ đệm nhưng 31 giây sau mới có biên nhận: chỉ gửi một lần', async () => {
    const { d, sent } = deps([async req => {
      req.onActivity({ loaded: file.size, total: file.size, done: true });
      await new Promise(resolve => setTimeout(resolve, 31_000));
      return receipt(req);
    }]);
    const done = createJobPhotoSender(key, file, d)(vi.fn(), new AbortController().signal);
    await wait();
    await expect(done).resolves.toMatchObject({ path: key });
    expect(sent[0].signal.aborted).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('không dùng phản hồi 200 rỗng hoặc sai khoá để xác nhận ảnh', async () => {
    const { d } = deps([traLoi(200, {}), traLoi(200, { Key: 'khac' }), traLoi(200, {})]);
    const failed = expect(createJobPhotoSender(key, file, d)(vi.fn(), new AbortController().signal)).rejects.toThrow();
    await wait();
    await failed;
    expect(d.remove).not.toHaveBeenCalled();
  });

  it('mất phản hồi, kho báo trùng lần hai: đối chiếu cỡ rồi nhận đúng ảnh', async () => {
    const { d, sent } = deps([dungIm, trung], { storedSize: vi.fn(async () => file.size) });
    const done = createJobPhotoSender(key, file, d)(vi.fn(), new AbortController().signal);
    await wait();
    await expect(done).resolves.toMatchObject({ path: key });
    expect(sent).toHaveLength(2);
    expect(d.storedSize).toHaveBeenCalledWith('job-attachments', key);
  });

  it('hết lượt rồi kho mới thấy ảnh: bấm gửi lại chỉ đối chiếu, không xoá hoặc gửi thêm', async () => {
    const { d, sent } = deps([loi, loi, loi]);
    const upload = createJobPhotoSender(key, file, d);
    const failed = expect(upload(vi.fn(), new AbortController().signal)).rejects.toThrow();
    await wait();
    await failed;
    expect(d.remove).not.toHaveBeenCalled();
    vi.mocked(d.storedSize).mockResolvedValue(file.size);
    await expect(upload(vi.fn(), new AbortController().signal)).resolves.toMatchObject({ path: key });
    expect(d.storedSize).toHaveBeenCalledWith('job-attachments', key);
    expect(sent).toHaveLength(3);
  });

  it('kho chưa thấy ảnh: bấm gửi lại dùng đúng đường dẫn và byte cũ, cấm ghi đè', async () => {
    const { d, sent } = deps([dungIm, dungIm, dungIm, receipt]);
    const upload = createJobPhotoSender(key, file, d);
    const failed = expect(upload(vi.fn(), new AbortController().signal)).rejects.toThrow(UploadTimeoutError);
    await wait();
    await failed;
    await expect(upload(vi.fn(), new AbortController().signal)).resolves.toMatchObject({ path: key });
    expect(sent).toHaveLength(4);
    expect(new Set(sent.map(r => r.url)).size).toBe(1);
    for (const r of sent) {
      expect(r.headers['x-upsert']).toBe('false');
      expect(r.body.get('')).toBe(file);
    }
    expect(d.remove).not.toHaveBeenCalled();
  });

  it('không nhận tệp đã có ngay lần đầu, kể cả khi bấm lại và cùng cỡ', async () => {
    const { d } = deps([trung, trung], { storedSize: vi.fn(async () => file.size) });
    const upload = createJobPhotoSender(key, file, d);
    for (let i = 0; i < 2; i++)
      await expect(upload(vi.fn(), new AbortController().signal)).rejects.toMatchObject({ statusCode: 409 });
    expect(d.storedSize).not.toHaveBeenCalled();
  });

  it('đối chiếu gặp lỗi bất thường: giữ ảnh, không gửi tiếp', async () => {
    const { d, sent } = deps([loi, loi, loi]);
    const upload = createJobPhotoSender(key, file, d);
    const failed = expect(upload(vi.fn(), new AbortController().signal)).rejects.toThrow();
    await wait();
    await failed;
    vi.mocked(d.storedSize).mockRejectedValue(new Error('Lỗi tra cứu'));
    await expect(upload(vi.fn(), new AbortController().signal)).rejects.toThrow('Lỗi tra cứu');
    expect(d.remove).not.toHaveBeenCalled();
    expect(sent).toHaveLength(3);
  });

  it('không nhận tệp khác cỡ khi thử lại, không xoá ảnh', async () => {
    const { d } = deps([loi, loi, loi]);
    const upload = createJobPhotoSender(key, file, d);
    const failed = expect(upload(vi.fn(), new AbortController().signal)).rejects.toThrow();
    await wait();
    await failed;
    vi.mocked(d.storedSize).mockResolvedValue(file.size - 1);
    await expect(upload(vi.fn(), new AbortController().signal)).rejects.toMatchObject({ statusCode: 409 });
    expect(d.remove).not.toHaveBeenCalled();
  });
});

it('WebKit đẩy 392 KB vào bộ đệm rồi 11 giây sau mới báo tiếp vẫn chỉ gửi một lượt', async () => {
  const file = new File([new Uint8Array(533688)], 'phong.jpg', { type: 'image/jpeg' });
  const { d, sent } = deps([async req => {
    req.onActivity({ loaded: 392610, total: file.size, done: false });
    await new Promise(resolve => setTimeout(resolve, 11_000));
    req.onActivity({ loaded: file.size, total: file.size, done: true });
    await new Promise(resolve => setTimeout(resolve, 20_000));
    return { status: 200, text: receiptFor(req) };
  }]);
  const done = uploadResilient('customer-images', KEY, file, { patient: true }, d);
  await vi.advanceTimersByTimeAsync(31_000);
  await expect(done).resolves.toMatchObject({ path: KEY, attempts: 1 });
  expect(sent[0].signal.aborted).toBe(false);
});

it('hết phiên rồi trùng khoá không chứng minh tệp đã lưu, kể cả trùng cỡ', async () => {
  const { d } = deps([traLoi(401, { message: 'jwt expired' }), traLoi(409, {})], {
    storedSize: vi.fn(async () => FILE.size),
  });
  const done = uploadResilient('b', KEY, FILE, { patient: true }, d).catch((e: unknown) => e);
  await vi.runAllTimersAsync();
  await expect(done).resolves.toMatchObject({ statusCode: 409 });
  expect(d.storedSize).not.toHaveBeenCalled();
});
