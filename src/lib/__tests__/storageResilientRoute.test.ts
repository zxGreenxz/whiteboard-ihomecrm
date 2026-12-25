// uploadFileDetailed + `resilient` (03/10/2026): ảnh chứng từ đi đường tải chịu mạng
// chập chờn thay cho lệnh storage-js một phát. Kiểm chỗ nối: đúng đường, đúng khoá
// sau nén, lỗi huỷ không bị bọc thành lỗi giao dịch, quá hạn sau khi đã tự tải lại
// thì mời tải lại (không bảo "đừng tải lại"), và 5 MB tính SAU khi nén.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ resilient: vi.fn(), storageUpload: vi.fn(), compress: vi.fn(async (f: File, _opts?: unknown) => f) }));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'u' } } } }) },
    storage: {
      from: () => ({
        upload: h.storageUpload,
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://kho.test/public/${path}` } }),
      }),
    },
  },
}));
vi.mock('../signedUrlBatcher', () => ({ createSignedUrlBatched: vi.fn() }));
vi.mock('../storage/r2Client', () => ({ uploadToR2: vi.fn(), signR2: vi.fn() }));
vi.mock('../storage/resilientUpload', () => ({ uploadResilient: h.resilient }));
// Ảnh nhỏ (dưới mức bỏ qua) nên không qua bước nén — chỉ kiểm phần đi đường tải.
vi.mock('../imageCompress', async importOriginal => ({ ...await importOriginal<typeof import('../imageCompress')>(), compressImage: h.compress }));

import { uploadIdImagesFromUrls } from '../customerExcelHelpers';
import { validateReceiptFile, uploadReceiptToStorage } from '../receiptUpload';
import { uploadFileDetailed } from '../storage';
import { FinancialWorkflowError } from '../financialWorkflowError';
import { UploadTimeoutError, UploadTooLargeError } from '../uploadDeadline';

const anh = (bytes = 10) => new File([new Uint8Array(bytes)], 'bill.png', { type: 'image/png' });

beforeEach(() => {
  h.resilient.mockReset();
  h.storageUpload.mockReset();
});

describe('uploadFileDetailed — đường chịu mạng chập chờn', () => {
  it('ảnh chụp phiếu lớn nén một lần, truyền tiến độ thật và giữ chính sách ảnh màn hình', async () => {
    const onProgress = vi.fn();
    const camera = new File([new Uint8Array(1500000)], 'bill.jpg', { type: 'image/jpeg' });
    const signal = new AbortController().signal;
    h.compress.mockClear();
    h.resilient.mockResolvedValue({ path: 'u/bill.webp', attempts: 1, elapsedMs: 100 });
    await uploadReceiptToStorage(camera, undefined, onProgress, signal);
    expect(h.resilient).toHaveBeenCalledWith('payment-receipts', expect.any(String), camera, expect.objectContaining({ onProgress, signal }));
    expect(h.compress).toHaveBeenCalledExactlyOnceWith(camera, expect.objectContaining({ profile: 'evidence', quality: 0.77 }));
    await uploadReceiptToStorage(anh(1500000), undefined, onProgress);
    expect(h.compress.mock.calls.at(-1)?.[1]).not.toHaveProperty('quality');
  });

  it('có `resilient` thì đi đường mới (không gọi storage-js), trả URL + số đo', async () => {
    const signal = new AbortController().signal;
    h.resilient.mockResolvedValue({ path: 'u/k-bill.png', attempts: 2, elapsedMs: 640 });
    const out = await uploadFileDetailed('income-expense-attachments', 'u/k-bill.png', anh(), {
      imagePolicy: 'evidence',
      resilient: { signal },
    });
    expect(h.storageUpload).not.toHaveBeenCalled();
    expect(h.resilient).toHaveBeenCalledWith('income-expense-attachments', 'u/k-bill.png', expect.any(File), { signal, patient: true });
    expect(out).toMatchObject({ url: 'https://kho.test/public/u/k-bill.png', path: 'u/k-bill.png', stats: { attempts: 2, uploadMs: 640 } });
  });

  // 04/12/2026: ảnh giấy tờ gửi nguyên byte (hồ sơ tạm trú, CCCD) nặng hơn ảnh đã nén nhiều lần;
  // trên mạng 20–190 KB/giây phải đi đường không cắt lượt còn nhích byte.
  it('ảnh giấy tờ gửi nguyên byte (`identity-original`) đi đường kiên nhẫn; ảnh đã nén cũng chờ được phản hồi muộn', async () => {
    const onProgress = vi.fn();
    const cccd = new File([new Uint8Array(10)], 'cccd.jpg', { type: 'image/jpeg' });
    h.resilient.mockResolvedValue({ path: 'u/cccd.jpg', attempts: 1, elapsedMs: 10 });
    const out = await uploadFileDetailed('customer-images', 'u/cccd.jpg', cccd, { imagePolicy: 'identity-original', resilient: { onProgress } });
    expect(h.resilient).toHaveBeenLastCalledWith('customer-images', 'u/cccd.jpg', cccd, { onProgress, patient: true });
    expect(out).not.toHaveProperty('unverified');

    h.resilient.mockResolvedValue({ path: 'u/k-bill.png', attempts: 1, elapsedMs: 10 });
    await uploadFileDetailed('income-expense-attachments', 'u/k-bill.png', anh(), { imagePolicy: 'evidence', resilient: { onProgress } });
    expect(h.resilient).toHaveBeenLastCalledWith('income-expense-attachments', 'u/k-bill.png', expect.any(File), { onProgress, patient: true });
  });

  it('gửi lại nhận 409 ở kho chưa cho đọc tệp: đưa cờ `unverified` ra cho nơi gọi đối chiếu', async () => {
    h.resilient.mockResolvedValue({ path: 'u/ct01.jpg', attempts: 2, elapsedMs: 900, unverified: true });
    const ct01 = new File([new Uint8Array(10)], 'ct01.jpg', { type: 'image/jpeg' });
    const out = await uploadFileDetailed('residence-docs', 'u/ct01.jpg', ct01, {
      imagePolicy: 'identity-original', resilient: { readableBeforeAttach: false },
    });
    expect(h.resilient).toHaveBeenCalledWith('residence-docs', 'u/ct01.jpg', ct01, { readableBeforeAttach: false, patient: true });
    expect(out).toMatchObject({ path: 'u/ct01.jpg', size: 10, type: 'image/jpeg', unverified: true });
  });

  it('không truyền `resilient`: các trang khác vẫn đi storage-js như cũ', async () => {
    h.storageUpload.mockImplementation(async (path: string) => ({ data: { path }, error: null }));
    await uploadFileDetailed('customer-images', 'u/a.png', anh());
    expect(h.resilient).not.toHaveBeenCalled();
    expect(h.storageUpload).toHaveBeenCalledTimes(1);
  });

  it('người dùng huỷ: AbortError đi thẳng ra, không bọc thành lỗi giao dịch', async () => {
    h.resilient.mockRejectedValue(new DOMException('huỷ', 'AbortError'));
    const loi = await uploadFileDetailed('b', 'u/a.png', anh(), { resilient: {} }).catch((e: unknown) => e);
    expect(loi).toBeInstanceOf(DOMException);
    expect((loi as DOMException).name).toBe('AbortError');
  });

  it('hết lượt tự tải lại: lỗi "failure" mời Thử lại, giữ UploadTimeoutError làm nguyên nhân', async () => {
    h.resilient.mockRejectedValue(new UploadTimeoutError(27_000));
    const loi = await uploadFileDetailed('b', 'u/a.png', anh(), { resilient: {} }).catch((e: unknown) => e);
    expect(loi).toBeInstanceOf(FinancialWorkflowError);
    expect(loi).toMatchObject({ outcome: 'failure' });
    expect((loi as FinancialWorkflowError).message).toMatch(/quá 27 giây chưa tải xong tệp\. Chưa xác nhận được tệp\. Bấm Thử lại/);
    expect((loi as FinancialWorkflowError).message).not.toMatch(/không tải lại/);
    expect((loi as FinancialWorkflowError).cause).toBeInstanceOf(UploadTimeoutError);
  });

  it('trả kèm ĐÚNG tệp đã nằm trong kho (để đường lùi không phải tải ảnh gốc)', async () => {
    h.resilient.mockResolvedValue({ path: 'u/a.png', attempts: 1, elapsedMs: 10 });
    const goc = anh();
    const out = await uploadFileDetailed('b', 'u/a.png', goc, { resilient: {} });
    expect(out.file).toBe(goc); // compressImage giả trả nguyên tệp
  });

  it('máy chủ lưu trữ lỗi 5xx cả 3 lượt: "failure" mời Thử lại, không bảo "đừng tải lại"', async () => {
    const { UploadRejectedError } = await import('../uploadDeadline');
    h.resilient.mockRejectedValue(new UploadRejectedError(503, 'Máy chủ lưu trữ đang lỗi'));
    const loi = await uploadFileDetailed('b', 'u/a.png', anh(), { resilient: {} }).catch((e: unknown) => e);
    expect(loi).toBeInstanceOf(FinancialWorkflowError);
    expect(loi).toMatchObject({ outcome: 'failure' });
    expect((loi as FinancialWorkflowError).message).toMatch(/Bấm Thử lại/);
    expect((loi as FinancialWorkflowError).message).not.toMatch(/không tải lại/);
  });

  it('ảnh bị gỡ trong lúc chờ nén (hàng đợi trả ảnh gốc to): báo huỷ, KHÔNG báo nhầm "quá 5 MB"', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const loi = await uploadFileDetailed('b', 'u/a.png', anh(6 * 1024 * 1024), {
      resilient: { signal: ctl.signal },
      maxBytes: 5 * 1024 * 1024,
    }).catch((e: unknown) => e);
    expect((loi as DOMException).name).toBe('AbortError');
    expect(loi).not.toBeInstanceOf(UploadTooLargeError);
    expect(h.resilient).not.toHaveBeenCalled();
  });

  it('5 MB tính SAU khi nén: vượt thì từ chối trước khi gửi byte nào', async () => {
    const loi = await uploadFileDetailed('b', 'u/a.png', anh(6 * 1024 * 1024), {
      resilient: {},
      maxBytes: 5 * 1024 * 1024,
    }).catch((e: unknown) => e);
    expect(loi).toBeInstanceOf(UploadTooLargeError);
    expect(h.resilient).not.toHaveBeenCalled();
  });
});

afterEach(() => vi.unstubAllGlobals());

it('cho ảnh hoá đơn 8MB qua bước nén, từ chối nếu sau nén vẫn quá 5MB', async () => {
  const raw = anh(8 * 1024 * 1024);
  expect(validateReceiptFile(raw)).toBeNull();
  expect(validateReceiptFile(anh(26 * 1024 * 1024))).toMatch(/25MB/);
  await expect(uploadReceiptToStorage(raw)).rejects.toBeInstanceOf(UploadTooLargeError);
  expect(h.resilient).not.toHaveBeenCalled();
});

it('HEIC chưa đổi được sang JPEG thì không gửi nhầm byte dưới đuôi jpg', async () => {
  const file = new File(['heic'], 'a.heic', { type: 'image/heic' });
  await expect(uploadFileDetailed('avatars', 'u/a.jpg', file, { resilient: {} })).rejects.toThrow(/HEIC/);
  expect(h.resilient).not.toHaveBeenCalled();
});

it('Excel giữ nguyên byte, đường dẫn nhận diện mặt thẻ, không ghi đè khi nhập lại', async () => {
  const bytes = new Uint8Array([255, 216, 255, 0, 1, 2]);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } })));
  const urls = ['https://example.test/a.jpg?size=large', 'https://example.test/b.jpg'];
  const first = await uploadIdImagesFromUrls('c', urls);
  expect(first.front).toContain('/u/id-cards/c/front-');
  expect(first.back).toContain('/u/id-cards/c/back-');
  expect(first.front).toMatch(/\.jpg$/);
  const again = await uploadIdImagesFromUrls('c', urls);
  expect(again.front).not.toBe(first.front);
  expect(h.resilient).toHaveBeenCalledTimes(4);
  for (const [, , file, options] of h.resilient.mock.calls) {
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
    expect(options.patient).toBe(true);
  }
});
