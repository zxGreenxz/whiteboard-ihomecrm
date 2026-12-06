// Phần thuần của Tải ảnh / Chia sẻ (roomImageShare.ts): chia lô ≤10, phân loại lỗi share,
// chọn đường giao ảnh theo máy, câu báo trung thực và hàm tải ảnh kiểm res.ok + content-type.
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_SHARE_FILES, anchorDoneMessage, chunkLots, classifyShareError, fetchImageFiles, isDesktopEnv, isInAppBrowser,
  lotButtonLabel, lotRangeLabel, partialMessage, pickImageDelivery, preparingMessage, shouldPrefetchImages, type DeviceEnv,
} from '../roomImageShare';

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

describe('chia lô tối đa 10 ảnh mỗi lần chia sẻ', () => {
  it('18 ảnh → 10 + 8', () => {
    expect(chunkLots(range(18)).map((l) => l.length)).toEqual([10, 8]);
    expect(chunkLots(range(18))[1]).toEqual([11, 12, 13, 14, 15, 16, 17, 18]);
  });
  it('11 ảnh → 10 + 1', () => expect(chunkLots(range(11)).map((l) => l.length)).toEqual([10, 1]));
  it('10 ảnh → đúng 1 lô', () => expect(chunkLots(range(10))).toEqual([range(10)]));
  it('0 ảnh → không lô nào; trần là 10 (Chromium kMaxSharedFileCount)', () => {
    expect(chunkLots([])).toEqual([]);
    expect(MAX_SHARE_FILES).toBe(10);
  });
  it('nhãn nút theo khoảng ảnh; Chia sẻ: lô đầu kèm thông tin', () => {
    expect(lotRangeLabel(0, 18)).toBe('1–10');
    expect(lotRangeLabel(1, 18)).toBe('11–18');
    expect(lotRangeLabel(1, 11)).toBe('11');
    expect(lotButtonLabel('download', 0, 18)).toBe('Lưu ảnh 1–10');
    expect(lotButtonLabel('download', 1, 18)).toBe('Lưu ảnh 11–18');
    expect(lotButtonLabel('share', 0, 18)).toBe('Gửi ảnh 1–10 + thông tin');
    expect(lotButtonLabel('share', 1, 18)).toBe('Gửi ảnh 11–18');
  });
});

describe('phân loại lỗi navigator.share — không bao giờ ra vòng «bấm lần nữa»', () => {
  const err = (name: string) => Object.assign(new Error(name), { name });
  it('AbortError = người dùng tự huỷ', () => {
    expect(classifyShareError(err('AbortError'), { ready: true, files: 5 })).toEqual({ kind: 'aborted', code: 'share_aborted' });
  });
  it('NotAllowedError khi ảnh đã sẵn và ≤10 tệp = bị từ chối THẬT', () => {
    expect(classifyShareError(err('NotAllowedError'), { ready: true, files: 10 })).toEqual({ kind: 'denied', code: 'share_denied' });
  });
  it('NotAllowedError khi lô quá 10 hoặc ảnh chưa sẵn → chia lô, mỗi lô một cú chạm mới', () => {
    expect(classifyShareError(err('NotAllowedError'), { ready: true, files: 18 }).kind).toBe('retry_lots');
    expect(classifyShareError(err('NotAllowedError'), { ready: false, files: 3 }).kind).toBe('retry_lots');
  });
  it('lỗi khác → failed kèm tên lỗi trong mã', () => {
    expect(classifyShareError(err('TypeError'), { ready: true, files: 2 })).toEqual({ kind: 'failed', code: 'share_failed:TypeError' });
    expect(classifyShareError('chuỗi lạ', { ready: true, files: 2 })).toEqual({ kind: 'failed', code: 'share_failed:unknown' });
  });
});

describe('chọn đường giao ảnh theo máy', () => {
  const ua = {
    zaloIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Zalo iOS/24.05',
    zaloAndroid: 'Mozilla/5.0 (Linux; Android 13; SM-A536E; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120 Mobile Safari/537.36 Zalo android/12100689',
    fb: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/450.0]',
    webview: 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0 Mobile Safari/537.36',
    safari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    chromeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
    ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  };
  const env = (over: Partial<DeviceEnv>): DeviceEnv => ({ ua: ua.safari, finePointer: false, maxTouchPoints: 5, canShareFiles: false, canShareText: false, ...over });

  it('nhận ra webview trong app (Zalo, Facebook, WebView Android), không nhầm Safari/Chrome', () => {
    for (const u of [ua.zaloIos, ua.zaloAndroid, ua.fb, ua.webview]) expect(isInAppBrowser(u), u).toBe(true);
    for (const u of [ua.safari, ua.chromeWin, ua.ipad]) expect(isInAppBrowser(u), u).toBe(false);
  });
  it('máy tính = chuột + không phải điện thoại/webview; iPad giả UA Mac vẫn là cảm ứng', () => {
    expect(isDesktopEnv({ ua: ua.chromeWin, finePointer: true, maxTouchPoints: 0 })).toBe(true);
    expect(isDesktopEnv({ ua: ua.ipad, finePointer: true, maxTouchPoints: 5 })).toBe(false);
    expect(isDesktopEnv({ ua: ua.zaloAndroid, finePointer: true, maxTouchPoints: 0 })).toBe(false);
  });
  it('điện thoại chia sẻ được tệp → share_files (cả Tải ảnh lẫn Chia sẻ)', () => {
    expect(pickImageDelivery('download', env({ canShareFiles: true }))).toBe('share_files');
    expect(pickImageDelivery('share', env({ canShareFiles: true }))).toBe('share_files');
  });
  it('webview / điện thoại không chia sẻ được tệp → màn «Lưu ảnh», không bao giờ <a download>', () => {
    expect(pickImageDelivery('download', env({ ua: ua.zaloIos }))).toBe('save_view');
    expect(pickImageDelivery('download', env({ ua: ua.zaloAndroid, finePointer: true }))).toBe('save_view');
    expect(pickImageDelivery('share', env({ ua: ua.webview }))).toBe('save_view');
  });
  it('máy tính: Tải ảnh luôn tải về thư mục; Chia sẻ không có tệp thì gửi chữ', () => {
    const desk = env({ ua: ua.chromeWin, finePointer: true, maxTouchPoints: 0 });
    expect(pickImageDelivery('download', desk)).toBe('anchor');
    expect(pickImageDelivery('download', { ...desk, canShareFiles: true })).toBe('anchor');
    expect(pickImageDelivery('share', desk)).toBe('text');
    expect(pickImageDelivery('share', { ...desk, canShareFiles: true })).toBe('share_files');
  });
  it('tải sẵn: không khi Tiết kiệm dữ liệu hoặc 2g/slow-2g', () => {
    expect(shouldPrefetchImages(undefined)).toBe(true);
    expect(shouldPrefetchImages({ effectiveType: '4g' })).toBe(true);
    expect(shouldPrefetchImages({ effectiveType: '3g' })).toBe(true);
    expect(shouldPrefetchImages({ saveData: true, effectiveType: '4g' })).toBe(false);
    expect(shouldPrefetchImages({ effectiveType: '2g' })).toBe(false);
    expect(shouldPrefetchImages({ effectiveType: 'slow-2g' })).toBe(false);
  });
});

describe('câu báo trung thực', () => {
  it('<a download> chỉ báo «đã gửi lệnh tải», không báo «đã tải»', () => {
    expect(anchorDoneMessage(11, 11)).toBe('Đã gửi lệnh tải 11 ảnh — kiểm tra thư mục Tải về');
    expect(anchorDoneMessage(16, 18)).toBe('Đã gửi lệnh tải 16/18 ảnh — kiểm tra thư mục Tải về');
    expect(anchorDoneMessage(0, 18)).toBe('Không tải được ảnh');
    expect(anchorDoneMessage(11, 11)).not.toMatch(/Đã tải/);
  });
  it('tiến độ và báo thiếu', () => {
    expect(preparingMessage(7, 18)).toBe('Đang chuẩn bị 7/18 ảnh');
    expect(partialMessage(16, 18)).toBe('Tải được 16/18 ảnh');
    expect(partialMessage(18, 18)).toBeNull();
  });
});

describe('fetchImageFiles', () => {
  const image = (type = 'image/jpeg') => new Response(new Blob(['x'], { type }), { status: 200, headers: { 'content-type': type } });
  const name = (i: number, ext: string) => `Toa-101-${String(i + 1).padStart(2, '0')}.${ext}`;

  it('bỏ HTTP lỗi và trang không phải ảnh (404 JSON), giữ đúng thứ tự, đếm thiếu', async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.endsWith('/2.jpg')) return new Response('{"error":"not found"}', { status: 404, headers: { 'content-type': 'application/json' } });
      if (u.endsWith('/3.jpg')) return new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } });
      if (u.endsWith('/4.jpg')) throw new TypeError('Failed to fetch');
      return image(u.endsWith('/5.jpg') ? 'image/png' : 'image/jpeg');
    }) as unknown as typeof fetch;
    const progress: number[] = [];
    const res = await fetchImageFiles(['/1.jpg', '/2.jpg', '/3.jpg', '/4.jpg', '/5.jpg'], { fileName: name, fetchImpl, onProgress: (d) => progress.push(d) });
    expect(res.total).toBe(5);
    expect(res.failed).toBe(3);
    expect(res.files.map((f) => f.name)).toEqual(['Toa-101-01.jpg', 'Toa-101-05.png']);
    expect(res.files.map((f) => f.type)).toEqual(['image/jpeg', 'image/png']);
    expect(progress).toEqual([1, 2, 3, 4, 5]);
  });

  it('tải tối đa 4 ảnh cùng lúc', async () => {
    let active = 0;
    let peak = 0;
    const fetchImpl = vi.fn(async () => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return image();
    }) as unknown as typeof fetch;
    const res = await fetchImageFiles(range(18).map((i) => `/${i}.jpg`), { fileName: name, fetchImpl });
    expect(res.files).toHaveLength(18);
    expect(peak).toBe(4);
  });

  it('huỷ giữa chừng thì dừng tải các ảnh còn lại', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async () => { controller.abort(); return image(); }) as unknown as typeof fetch;
    const res = await fetchImageFiles(range(10).map((i) => `/${i}.jpg`), { fileName: name, fetchImpl, signal: controller.signal, concurrency: 1 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(res.files).toHaveLength(1);
    expect(res.failed).toBe(9);
  });
});
