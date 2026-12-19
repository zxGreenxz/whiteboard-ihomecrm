// Nén ảnh trước khi tải — các ca đo được trên production 30/09/2026.
//
// Safari trên iPhone KHÔNG mã hoá được WebP: xin `image/webp` thì nó lặng lẽ trả
// PNG. Soi byte đầu hai file `IMG_2758.webp`, `IMG_1077.webp` trong kho
// income-expense-attachments: cả hai là PNG 740×1600 mang nhãn WebP. Với ảnh
// chụp camera, PNG thu nhỏ còn nặng hơn bản gốc nên hàm cũ trả nguyên ảnh gốc —
// 36 file JPEG 1,6–2,8 MB (vd 4032×3024) đã đi thẳng lên kho qua mạng điện thoại.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compressImage } from '../imageCompress';

interface FakeCtx {
  fillStyle: string;
  calls: string[];
  fillRect: (x: number, y: number, w: number, h: number) => void;
  drawImage: () => void;
}

/**
 * Giả OffscreenCanvas; `webp` = trình duyệt có mã hoá được WebP hay không.
 * `pngFallbackBytes` = cỡ PNG Safari trả về khi bị xin WebP (ảnh chụp camera
 * ~4 MB; ảnh chụp màn hình thu nhỏ ~225 KB như file thật trong kho).
 */
function installCanvas({ webp, pngFallbackBytes = 4_000_000 }: { webp: boolean; pngFallbackBytes?: number }) {
  const requested: string[] = [];
  const contexts: FakeCtx[] = [];
  vi.stubGlobal('createImageBitmap', async () => ({ width: 4032, height: 3024, close() {} }));
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) {}
    getContext() {
      const ctx: FakeCtx = {
        fillStyle: '',
        calls: [],
        fillRect() { ctx.calls.push(`fillRect:${ctx.fillStyle}`); },
        drawImage() { ctx.calls.push('drawImage'); },
      };
      contexts.push(ctx);
      return ctx;
    }
    async convertToBlob({ type }: { type: string }) {
      requested.push(type);
      // Safari: không hỗ trợ WebP ⇒ trả PNG (to hơn cả ảnh gốc với ảnh chụp camera).
      if (type === 'image/webp' && !webp) return new Blob([new Uint8Array(pngFallbackBytes)], { type: 'image/png' });
      return new Blob([new Uint8Array(250_000)], { type });
    }
  });
  return { requested, contexts };
}

const cameraJpeg = () => new File([new Uint8Array(2_900_000)], 'image.jpg', { type: 'image/jpeg' });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('compressImage', () => {
  it('Safari không mã hoá được WebP: nén sang JPEG thay vì trả nguyên ảnh gốc 2,9 MB', async () => {
    const { requested } = installCanvas({ webp: false });
    const out = await compressImage(cameraJpeg());
    expect(out.type).toBe('image/jpeg');
    expect(out.name).toBe('image.jpg');
    expect(out.size).toBe(250_000);
    expect(requested).toContain('image/jpeg');
  });

  it('ảnh chụp màn hình: không bao giờ dán nhãn WebP lên byte PNG, ra JPEG đúng nhãn', async () => {
    installCanvas({ webp: false, pngFallbackBytes: 225_000 });
    const png = new File([new Uint8Array(900_000)], 'IMG_1083.png', { type: 'image/png' });
    const out = await compressImage(png);
    expect(out.type).not.toBe('image/webp');
    expect(out.name.endsWith('.webp')).toBe(false);
    expect(out.type).toBe('image/jpeg');
    expect(out.name).toBe('IMG_1083.jpg');
  });

  it('JPEG không có nền trong suốt: tô trắng TRƯỚC khi vẽ để ảnh PNG trong suốt không hoá đen', async () => {
    const { contexts } = installCanvas({ webp: false });
    const png = new File([new Uint8Array(900_000)], 'con-dau.png', { type: 'image/png' });
    await compressImage(png);
    const drawn = contexts.find((c) => c.calls.includes('drawImage'))!;
    expect(drawn.calls).toEqual(['fillRect:#fff', 'drawImage']);
  });

  it('trình duyệt mã hoá được WebP: giữ WebP như cũ, không tô nền', async () => {
    const { contexts } = installCanvas({ webp: true });
    const out = await compressImage(cameraJpeg());
    expect(out.type).toBe('image/webp');
    expect(out.name).toBe('image.webp');
    const drawn = contexts.find((c) => c.calls.includes('drawImage'))!;
    expect(drawn.calls).toEqual(['drawImage']);
  });

  it('giải mã theo đúng chiều ảnh: ảnh camera iPhone có cờ xoay EXIF 6, vẽ lại qua canvas là mất cờ', async () => {
    installCanvas({ webp: false });
    const decode = vi.fn(async () => ({ width: 4032, height: 3024, close() {} }));
    vi.stubGlobal('createImageBitmap', decode);
    const photo = cameraJpeg();
    await compressImage(photo);
    expect(decode).toHaveBeenCalledWith(photo, { imageOrientation: 'from-image' });
  });

  it('trình duyệt cũ chưa biết "from-image": ảnh JPEG giữ nguyên bản — giải mã theo mặc định cũ có thể bỏ cờ xoay', async () => {
    installCanvas({ webp: false });
    vi.stubGlobal('createImageBitmap', async (_f: File, opts?: { imageOrientation?: string }) => {
      if (opts?.imageOrientation) throw new TypeError("The provided value 'from-image' is not a valid enum value");
      return { width: 4032, height: 3024, close() {} };
    });
    const photo = cameraJpeg();
    await expect(compressImage(photo)).resolves.toBe(photo);
  });

  it('trình duyệt cũ chưa biết "from-image": ảnh PNG (không có cờ xoay) vẫn giải mã lại và nén', async () => {
    installCanvas({ webp: false, pngFallbackBytes: 225_000 });
    vi.stubGlobal('createImageBitmap', async (_f: File, opts?: { imageOrientation?: string }) => {
      if (opts?.imageOrientation) throw new TypeError("The provided value 'from-image' is not a valid enum value");
      return { width: 1290, height: 2796, close() {} };
    });
    const png = new File([new Uint8Array(900_000)], 'IMG_1083.png', { type: 'image/png' });
    const out = await compressImage(png);
    expect(out.type).toBe('image/jpeg');
    expect(out.name).toBe('IMG_1083.jpg');
  });

  // Chủ chốt 03/10/2026: bill chụp màn hình nén mạnh (1024 px, 0,5) vẫn đọc rõ trên bill
  // thật; ảnh camera chụp giấy tờ xuống 1024 px là mất chữ nhỏ ⇒ chỉ nén mạnh loại đầu.
  describe('ảnh chứng từ (profile evidence)', () => {
    function ghiCanvas(w: number, h: number) {
      // Ghi cỡ lúc TẠO: nén xong hàm trả bộ nhớ canvas (đặt width/height = 0).
      const sizes: Array<[number, number]> = [];
      const qualities: number[] = [];
      vi.stubGlobal('createImageBitmap', async () => ({ width: w, height: h, close() {} }));
      vi.stubGlobal('OffscreenCanvas', class {
        constructor(public width: number, public height: number) { sizes.push([width, height]); }
        getContext() { return { fillStyle: '', fillRect() {}, drawImage() {} }; }
        async convertToBlob({ type, quality }: { type: string; quality: number }) {
          if (this.width > 1) qualities.push(quality);
          return new Blob([new Uint8Array(30_000)], { type });
        }
      });
      const drawn = () => sizes.filter(([cw]) => cw > 1);
      return { drawn, qualities };
    }
    const png = (bytes: number) => new File([new Uint8Array(bytes)], 'Screenshot.png', { type: 'image/png' });

    it('ảnh chụp màn hình điện thoại (PNG dựng đứng): cạnh dài 1024 px, chất lượng 0,5', async () => {
      const { drawn, qualities } = ghiCanvas(1080, 2400);
      const out = await compressImage(png(900_000), { profile: 'evidence', touchDevice: true });
      expect(drawn()).toEqual([[461, 1024]]);
      expect(qualities).toEqual([0.5]);
      expect(out.size).toBe(30_000);
    });

    it('ảnh camera (JPEG) — kể cả chụp giấy tờ dọc: giữ 1600 px, chất lượng thường', async () => {
      const { drawn, qualities } = ghiCanvas(3024, 4032);
      await compressImage(new File([new Uint8Array(2_900_000)], 'image.jpg', { type: 'image/jpeg' }), { profile: 'evidence', touchDevice: true });
      expect(drawn()).toEqual([[1200, 1600]]);
      expect(qualities).toEqual([0.82]);
    });

    it('ảnh chụp màn hình máy tính (PNG nằm ngang, chữ nhỏ) và iPad (4:3): giữ 1600 px', async () => {
      const mayTinh = ghiCanvas(2560, 1440);
      await compressImage(png(900_000), { profile: 'evidence', touchDevice: true });
      expect(mayTinh.drawn()).toEqual([[1600, 900]]);
      const iPad = ghiCanvas(2048, 2732);
      await compressImage(png(900_000), { profile: 'evidence', touchDevice: true });
      expect(iPad.drawn()).toEqual([[1199, 1600]]);
    });

    it('bill PNG 100–200 KB vẫn được nén (mức bỏ qua của chứng từ là 48 KB, không phải 200 KB)', async () => {
      const { drawn } = ghiCanvas(1080, 2400);
      const out = await compressImage(png(150_000), { profile: 'evidence', touchDevice: true });
      expect(drawn()).toHaveLength(1);
      expect(out.size).toBe(30_000);
      const nho = png(40_000);
      await expect(compressImage(nho, { profile: 'evidence', touchDevice: true })).resolves.toBe(nho);
    });

    it('máy tính (không cảm ứng): ảnh dán Ctrl+V luôn là PNG, kể cả ảnh chụp giấy tờ — giữ 1600 px', async () => {
      const { drawn, qualities } = ghiCanvas(1080, 2400);
      await compressImage(png(900_000), { profile: 'evidence', touchDevice: false });
      expect(drawn()).toEqual([[720, 1600]]);
      expect(qualities).toEqual([0.82]);
    });

    it('ảnh chụp cuộn dài (1080×5000) không phải khổ màn hình: giữ 1600 px, không còn 221 px bề ngang', async () => {
      const { drawn } = ghiCanvas(1080, 5000);
      await compressImage(png(900_000), { profile: 'evidence', touchDevice: true });
      expect(drawn()).toEqual([[346, 1600]]);
    });

    it('không truyền profile: ảnh chụp màn hình vẫn nén mức cũ (các trang khác không đổi)', async () => {
      const { drawn, qualities } = ghiCanvas(1080, 2400);
      await compressImage(png(900_000));
      expect(drawn()).toEqual([[720, 1600]]);
      expect(qualities).toEqual([0.82]);
    });
  });

  // Ảnh giấy tờ hồ sơ tạm trú (04/12/2026): Cổng DVC không nhận WebP nên phải xin thẳng JPEG kể
  // cả trên trình duyệt mã hoá được WebP, và ảnh phải đủ nhẹ cho mạng di động 20–190 KB/giây.
  describe('ép định dạng, mức bỏ qua và cỡ muốn đạt (ảnh giấy tờ)', () => {
    /** Canvas giả: cỡ tệp ra phụ thuộc chất lượng xin, ghi lại từng lần mã hoá ảnh thật. */
    function ghiCanvas(sizeAt: (quality: number) => number) {
      const sizes: Array<[number, number]> = [];
      const encodes: Array<{ type: string; quality: number }> = [];
      const fills: string[] = [];
      const decode = vi.fn(async () => ({ width: 4032, height: 3024, close() {} }));
      vi.stubGlobal('createImageBitmap', decode);
      vi.stubGlobal('OffscreenCanvas', class {
        constructor(public width: number, public height: number) { sizes.push([width, height]); }
        getContext() {
          const ctx = { fillStyle: '', fillRect() { fills.push(ctx.fillStyle); }, drawImage() {} };
          return ctx;
        }
        async convertToBlob({ type, quality }: { type: string; quality: number }) {
          if (this.width > 1) encodes.push({ type, quality });
          return new Blob([new Uint8Array(this.width > 1 ? sizeAt(quality) : 1)], { type });
        }
      });
      return { encodes, fills, decode, drawn: () => sizes.filter(([w]) => w > 1), probes: () => sizes.filter(([w]) => w === 1).length };
    }
    const HO_SO = { maxEdge: 2000, quality: 0.8, format: 'image/jpeg', minBytes: 700 * 1024, targetBytes: 700 * 1024 } as const;

    it('`format: image/jpeg` trên trình duyệt có WebP: ra JPEG cạnh dài 2000 px, tô nền trắng, không dò WebP', async () => {
      const { encodes, fills, drawn, probes } = ghiCanvas(() => 520_000);
      const out = await compressImage(cameraJpeg(), HO_SO);
      expect(out.type).toBe('image/jpeg');
      expect(out.name).toBe('image.jpg');
      expect(out.size).toBe(520_000);
      expect(drawn()).toEqual([[2000, 1500]]);
      expect(encodes).toEqual([{ type: 'image/jpeg', quality: 0.8 }]);
      expect(fills).toEqual(['#fff']);
      expect(probes()).toBe(0);
    });

    it('`minBytes`: ảnh không lớn hơn mức này giữ nguyên byte, không giải mã', async () => {
      const { decode } = ghiCanvas(() => 100_000);
      const nho = new File([new Uint8Array(700 * 1024)], 'image.jpg', { type: 'image/jpeg' });
      await expect(compressImage(nho, HO_SO)).resolves.toBe(nho);
      expect(decode).not.toHaveBeenCalled();
      // Không truyền thì mức bỏ qua vẫn là 200 KB như cũ.
      const out = await compressImage(new File([new Uint8Array(300_000)], 'a.jpg', { type: 'image/jpeg' }), { format: 'image/jpeg' });
      expect(out.size).toBe(100_000);
    });

    it('`targetBytes`: bản đầu còn nặng thì mã hoá lại ở chất lượng thấp dần, dừng ngay khi đạt', async () => {
      const { encodes, drawn } = ghiCanvas((q) => (q >= 0.8 ? 900_000 : q >= 0.7 ? 650_000 : 500_000));
      const out = await compressImage(cameraJpeg(), HO_SO);
      expect(encodes.map((e) => e.quality)).toEqual([0.8, 0.7]);
      expect(out.size).toBe(650_000);
      // Không thu nhỏ thêm khung hình: chữ nhỏ trên giấy tờ cần đủ điểm ảnh.
      expect(drawn()).toEqual([[2000, 1500]]);
    });

    it('`targetBytes`: hết nấc vẫn chưa đạt thì nhận bản nhẹ nhất, miễn nhẹ hơn ảnh gốc', async () => {
      const { encodes } = ghiCanvas((q) => (q >= 0.8 ? 2_000_000 : q >= 0.7 ? 1_500_000 : 1_200_000));
      const out = await compressImage(cameraJpeg(), HO_SO);
      expect(encodes.map((e) => e.quality)).toEqual([0.8, 0.7, 0.6]);
      expect(out.size).toBe(1_200_000);
    });

    it('mã hoá ra còn nặng hơn ảnh gốc: giữ ảnh gốc', async () => {
      ghiCanvas(() => 3_500_000);
      const goc = cameraJpeg();
      await expect(compressImage(goc, HO_SO)).resolves.toBe(goc);
    });

    it('không truyền `targetBytes`: chỉ mã hoá một lần như cũ (các trang khác không đổi)', async () => {
      const { encodes } = ghiCanvas(() => 900_000);
      await compressImage(cameraJpeg(), { format: 'image/jpeg' });
      expect(encodes).toEqual([{ type: 'image/jpeg', quality: 0.82 }]);
    });
  });

  it('chọn nhiều ảnh: nén LẦN LƯỢT (giải mã cùng lúc nhiều ảnh 12–48 MP làm máy yếu kẹt)', async () => {
    installCanvas({ webp: true });
    const moGiai: Array<() => void> = [];
    let dangGiai = 0;
    let caoNhat = 0;
    vi.stubGlobal('createImageBitmap', () => {
      dangGiai += 1;
      caoNhat = Math.max(caoNhat, dangGiai);
      return new Promise((resolve) => {
        moGiai.push(() => {
          dangGiai -= 1;
          resolve({ width: 4032, height: 3024, close() {} });
        });
      });
    });
    const ba = [cameraJpeg(), cameraJpeg(), cameraJpeg()].map((f) => compressImage(f));
    for (let i = 0; i < 3; i++) {
      await vi.waitFor(() => expect(moGiai.length).toBe(i + 1));
      moGiai[i]();
    }
    await Promise.all(ba);
    expect(caoNhat).toBe(1);
  });

  it('ảnh đã bị gỡ khi tới lượt nén: bỏ lượt ngay, không giữ hàng đợi', async () => {
    installCanvas({ webp: true });
    const decode = vi.fn(async () => ({ width: 4032, height: 3024, close() {} }));
    vi.stubGlobal('createImageBitmap', decode);
    const ctl = new AbortController();
    ctl.abort();
    const goc = cameraJpeg();
    await expect(compressImage(goc, { signal: ctl.signal })).resolves.toBe(goc);
    expect(decode).not.toHaveBeenCalled();
  });

  it('bước nén bị treo: quá hạn thì trả ảnh gốc để việc tải vẫn đi tiếp, không kẹt "Đang tải..."', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('createImageBitmap', () => new Promise(() => {}));
    vi.stubGlobal('OffscreenCanvas', class {
      getContext() { return { drawImage() {}, fillRect() {} }; }
      async convertToBlob({ type }: { type: string }) { return new Blob([new Uint8Array(1)], { type }); }
    });
    const original = cameraJpeg();
    const pending = compressImage(original, { timeoutMs: 5_000 });
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toBe(original);
  });
});

it('HEIC chỉ gửi dưới dạng JPEG khi giải mã được, kể cả tệp nhỏ', async () => {
  installCanvas({ webp: true });
  const photo = new File(['test'], 'iphone.heic', { type: 'image/heic' });
  const jpg = await compressImage(photo);
  expect(jpg.type).toBe('image/jpeg');
  expect(jpg.name).toBe('iphone.jpg');
  vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('unsupported')));
  await expect(compressImage(photo)).resolves.toBe(photo);
});

it('huỷ khi giải mã chậm: dừng chờ, trả bộ nhớ khi có kết quả và không vẽ ảnh cũ', async () => {
  const { contexts } = installCanvas({ webp: true });
  let finish!: (image: { close: () => void }) => void;
  const decode = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  vi.stubGlobal('createImageBitmap', decode);
  const controller = new AbortController();
  const file = cameraJpeg();
  const done = compressImage(file, { signal: controller.signal });
  await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
  controller.abort();
  await expect(done).resolves.toBe(file);
  const close = vi.fn();
  finish({ close });
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(contexts.some(c => c.calls.includes('drawImage'))).toBe(false);
});
