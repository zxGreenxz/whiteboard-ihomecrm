// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compressImage } from '@/lib/imageCompress';
import { printedHolder, readVietQR } from '../saleBankQRData';
import SaleBankQR from '../SaleBankQR';

// Mã tự tạo với STK giả; CRC tính độc lập bằng binascii.crc_hqx.
const plain = '00020101021138540010A00000072701240006970436011000001234000208QRIBFTTA53037045802VN630403AD';
const named = '00020101021138540010A00000072701240006970422011000001234000208QRIBFTTA53037045802VN5914NGUYEN VAN MAU630414D4';
const bankData = { bank: 'Vietcombank', account: '0000123400' };
const line = (text: string, confidence = 0.99) => ({ text, confidence, box: [] });
const mock = vi.hoisted(() => ({ scan: vi.fn(), readText: vi.fn(), disposeQR: vi.fn(), disposeOCR: vi.fn() }));
vi.mock('@/lib/qr/client', () => ({ createQrScanner: () => ({ scan: mock.scan, dispose: mock.disposeQR }) }));
vi.mock('@/lib/ocr/client', () => ({ createOcrScanner: () => ({ readText: mock.readText, dispose: mock.disposeOCR }) }));
vi.mock('@/lib/imageCompress', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/imageCompress')>()), compressImage: vi.fn(),
}));

describe('Thông tin nhận hoa hồng từ VietQR', () => {
  it('đọc số tài khoản kèm số 0 ở đầu và tên nếu có', () => {
    expect(readVietQR(plain)).toEqual(bankData);
    expect(readVietQR(named)).toEqual({ bank: 'MB Bank', account: '0000123400', holder: 'NGUYEN VAN MAU' });
  });

  it.each([
    'https://example.invalid/qr',
    plain.replace('3400', '3456'),
    '00020101021138540010A00000072701240006970436011000001234000208QRIBFTTC53037045802VN6304F3EE', // chuyển đến thẻ
    '00020101021138540010A00000072701240006999999011000001234000208QRIBFTTA53037045802VN6304257E', // BIN lạ
    '00020101021138680010A0000007270138000697043601100000123400011000009876540208QRIBFTTA53037045802VN63048F5F', // lặp STK
  ])('bỏ qua link, mã sai CRC, số thẻ, BIN lạ và mã mơ hồ #%#', text => {
    expect(readVietQR(text)).toBeUndefined();
  });

  it('không đoán tên từ chữ không nhãn, mờ, mất chữ, hoặc nhiều người', () => {
    expect(printedHolder([line('NGUYỄN VĂN MẪU'), line('Chủ TK: MINH AN', 0.56),
      { ...line('Tên người nhận: AN BÌNH'), truncated: true }])).toBeUndefined();
    expect(printedHolder([line('Chủ TK: MINH AN'), line('Người thụ hưởng: AN BÌNH')])).toBeUndefined();
  });
});

const change = vi.fn();
const busy = vi.fn();
const source = new File(['example'], 'qr.png', { type: 'image/png' });
const jpeg = new File(['jpeg'], 'qr.jpg', { type: 'image/jpeg' });
const choose = (file = source) => fireEvent.change(screen.getByLabelText('Chọn ảnh QR nhận hoa hồng'), { target: { files: [file] } });
function Form() {
  const [file, setFile] = useState<File>();
  return <SaleBankQR file={file} onChange={(next, data) => { setFile(next); change(next, data); }} onBusy={busy} />;
}

describe('Đính kèm ảnh QR', () => {
  beforeEach(() => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:qr'), revokeObjectURL: vi.fn() });
    vi.stubGlobal('fetch', vi.fn());
    vi.mocked(compressImage).mockResolvedValue(jpeg);
    mock.scan.mockResolvedValue({ status: 'decoded', candidates: [{ text: plain }] });
    mock.readText.mockResolvedValue({ status: 'lines', lines: [line('Tên chủ tài khoản: Nguyễn Văn Mẫu')] });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('đọc JPEG đã nén, lấy tên từ nhãn rõ trên ảnh rồi có thể gỡ ảnh', async () => {
    render(<Form />);
    choose();
    await screen.findByRole('status');
    expect(compressImage).toHaveBeenCalledWith(source, expect.objectContaining({ reencodeJpeg: true }));
    expect(mock.scan).toHaveBeenCalledWith(jpeg, expect.objectContaining({ mode: 'image' }));
    expect(mock.readText).toHaveBeenCalledWith(jpeg, expect.anything());
    expect(change).toHaveBeenCalledWith(jpeg, { ...bankData, holder: 'Nguyễn Văn Mẫu' });
    expect(busy.mock.calls).toEqual([[true], [false]]);
    expect(mock.disposeQR).toHaveBeenCalledOnce();
    expect(mock.disposeOCR).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Gỡ ảnh QR' }));
    expect(change).toHaveBeenLastCalledWith(undefined, undefined);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:qr');
  });

  it('không chạy OCR khi QR có tên', async () => {
    mock.scan.mockResolvedValueOnce({ status: 'decoded', candidates: [{ text: named }] });
    render(<Form />);
    choose();
    await screen.findByRole('status');
    expect(mock.readText).not.toHaveBeenCalled();
    expect(change).toHaveBeenCalledWith(jpeg, expect.objectContaining({ holder: 'NGUYEN VAN MAU' }));
  });

  it('bỏ qua khi OCR chậm vẫn có STK và ngân hàng', async () => {
    mock.readText.mockImplementationOnce((_: File, { signal }: { signal: AbortSignal }) =>
      new Promise(resolve => signal.addEventListener('abort', () => resolve({ status: 'cancelled' }))));
    render(<Form />);
    choose();
    fireEvent.click(await screen.findByRole('button', { name: 'Bỏ qua' }));
    await screen.findByRole('status');
    expect(change).toHaveBeenCalledWith(jpeg, bankData);
    expect(busy).toHaveBeenLastCalledWith(false);
  });

  it('giữ ảnh nếu nhiều QR hoặc bộ đọc lỗi, không mở liên kết trong ảnh', async () => {
    mock.scan.mockResolvedValueOnce({ status: 'decoded', candidates: [{ text: plain }, { text: named }] })
      .mockRejectedValueOnce(new Error('QR unavailable')).mockResolvedValueOnce({ status: 'decoded', candidates: [{ text: 'https://example.invalid/' }] });
    render(<Form />);
    for (let i = 1; i <= 3; i++) {
      choose();
      await waitFor(() => expect(change).toHaveBeenCalledTimes(i));
      expect(change).toHaveBeenLastCalledWith(jpeg, undefined);
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(mock.readText).not.toHaveBeenCalled();
  });

  it('không nhận ảnh quá 10 MB hoặc tệp gốc chưa mã hóa lại', async () => {
    render(<Form />);
    choose(Object.defineProperty(new File(['q'], 'a.png', { type: 'image/png' }), 'size', { value: 10 * 1024 * 1024 + 1 }));
    expect(screen.getByRole('alert').textContent).toContain('10 MB');
    expect(compressImage).not.toHaveBeenCalled();
    vi.mocked(compressImage).mockResolvedValueOnce(source);
    choose();
    await screen.findByText(/Không mở được ảnh/);
    expect(mock.scan).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  });
});
