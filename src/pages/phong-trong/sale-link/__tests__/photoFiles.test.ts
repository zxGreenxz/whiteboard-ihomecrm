// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText, fetchMedia, fetchPhotos, inLots, isComputer, saveToDownloads, savingWay, shareFiles } from '../photoFiles';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Mobile Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36';

const fileOf = (type: string) => ({ ok: true, status: 200, blob: async () => new Blob(['tệp'], { type }) });
const photos = (count: number) => Array.from({ length: count }, (_, index) => ({ src: `https://anh.test/${index}.jpg`, name: `p${index}` }));

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([
  ['iPhone mở bằng Safari', IPHONE, 5, true, 'share'],
  ['iPhone mở trong Zalo', `${IPHONE} Zalo iOS/500`, 5, true, 'share'],
  ['iPad tự khai là máy Mac', MAC, 5, true, 'share'],
  ['iPhone quá cũ, không chia sẻ được tệp', IPHONE, 5, false, 'hold'],
  ['Android mở bằng Chrome', ANDROID, 5, true, 'files'],
  ['Android mở trong Zalo', `${ANDROID} Zalo android/500`, 5, false, 'hold'],
] as const)('%s: không phải máy tính, cách lưu đúng loại', (_, ua, touchPoints, sharesFiles, way) => {
  const device = { ua, touchPoints, sharesFiles };
  expect(savingWay(device)).toBe(way);
  expect(isComputer(device)).toBe(false);
});

it.each([
  ['Windows', WINDOWS, 0], ['Windows có màn cảm ứng', WINDOWS, 10], ['máy Mac', MAC, 0],
] as const)('%s: tải thẳng vào thư mục Tải về', (_, ua, touchPoints) => {
  const device = { ua, touchPoints, sharesFiles: true };
  expect(savingWay(device)).toBe('files');
  expect(isComputer(device)).toBe(true);
});

describe('lấy ảnh về', () => {
  it('đuôi tệp theo loại thật; kho không ghi loại thì theo đuôi đường dẫn', async () => {
    const fetchFile = vi.fn().mockResolvedValueOnce(fileOf('image/webp')).mockResolvedValueOnce(fileOf('application/octet-stream'));
    vi.stubGlobal('fetch', fetchFile);
    expect(await fetchMedia('https://anh.test/a.jpg', 'A-101-01')).toMatchObject({ name: 'A-101-01.webp', type: 'image/webp' });
    expect(await fetchMedia('https://anh.test/a.JPG?v=2', 'A-101-02')).toMatchObject({ name: 'A-101-02.jpg', type: 'image/jpeg' });
  });

  it('trang báo lỗi không lọt thành ảnh', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(fileOf('text/html')).mockResolvedValueOnce({ ...fileOf('image/jpeg'), ok: false, status: 404 }));
    await expect(fetchMedia('https://anh.test/a.jpg', 'a')).rejects.toThrow('Không phải ảnh');
    await expect(fetchMedia('https://anh.test/a.jpg', 'a')).rejects.toThrow('404');
  });

  it('mỗi lúc tối đa 4 ảnh; ảnh hỏng báo riêng, ảnh khác vẫn về đủ', async () => {
    let now = 0;
    let most = 0;
    vi.stubGlobal('fetch', vi.fn(async (src: string) => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 1));
      now--;
      if (src.endsWith('/3.jpg')) throw new TypeError('offline');
      return fileOf('image/jpeg');
    }));
    const got = new Map<number, string | null>();
    await fetchPhotos(photos(9), (index, file) => got.set(index, file && file.name));
    expect(most).toBe(4);
    expect(got.size).toBe(9);
    expect([...got].filter(([, name]) => !name)).toEqual([[3, null]]);
    expect(got.get(8)).toBe('p8.jpg');
  });

  it('đóng bảng giữa chừng thì thôi, không báo thêm ảnh nào', async () => {
    const stop = new AbortController();
    const fetchFile = vi.fn(async () => { stop.abort(); return fileOf('image/jpeg'); });
    vi.stubGlobal('fetch', fetchFile);
    const onPhoto = vi.fn();
    await fetchPhotos(photos(9), onPhoto, stop.signal);
    expect(onPhoto).not.toHaveBeenCalled();
    expect(fetchFile.mock.calls.length).toBeLessThanOrEqual(4);
  });
});

it('chia lượt 10 ảnh', () => {
  expect(inLots([...Array(23).keys()], 10).map((lot) => lot.length)).toEqual([10, 10, 3]);
  expect(inLots([], 10)).toEqual([]);
});

it('phân biệt người dùng tự đóng bảng chia sẻ với máy không nhận tệp', async () => {
  const share = vi.fn();
  vi.stubGlobal('navigator', { share });
  share.mockResolvedValueOnce(undefined);
  expect(await shareFiles([])).toBe('done');
  share.mockRejectedValueOnce(new DOMException('đóng', 'AbortError'));
  expect(await shareFiles([])).toBe('closed');
  share.mockRejectedValueOnce(new DOMException('chặn', 'NotAllowedError'));
  expect(await shareFiles([])).toBe('refused');
});

it('tải nhiều ảnh thì giữ đúng tên và thứ tự', async () => {
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:thu', revokeObjectURL: () => undefined }));
  await saveToDownloads([new File(['a'], 'A-101-01.jpg'), new File(['b'], 'A-101-02.jpg')]);
  expect(names).toEqual(['A-101-01.jpg', 'A-101-02.jpg']);
  expect(document.querySelector('a')).toBeNull();
});

describe('chép tin', () => {
  const clipboard = (writeText: () => Promise<void>) => Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

  it('khung web cũ chặn bộ nhớ tạm thì chép bằng cách cũ, không để lại ô nhập trên trang', async () => {
    clipboard(() => Promise.reject(new Error('chặn')));
    let copied = '';
    Object.defineProperty(document, 'execCommand', { value: () => { copied = document.querySelector('textarea')!.value; return true; }, configurable: true });
    expect(await copyText('tin gửi khách')).toBe(true);
    expect(copied).toBe('tin gửi khách');
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('máy không cho chép bằng cả hai cách thì nói thật', async () => {
    clipboard(() => Promise.reject(new Error('chặn')));
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true });
    expect(await copyText('tin')).toBe(false);
  });
});
