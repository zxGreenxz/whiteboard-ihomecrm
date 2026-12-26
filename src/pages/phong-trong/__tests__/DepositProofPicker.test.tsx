// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { compressImage } from '@/lib/imageCompress';
import DepositProofPicker from '../DepositProofPicker';

vi.mock('@/lib/imageCompress', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/imageCompress')>()),
  compressImage: vi.fn(),
}));

const onBusy = vi.fn();
const changed = vi.fn();
const source = new File(['original'], 'phone.heic', { type: 'image/heic' });
const jpeg = new File(['converted'], 'phone.jpg', { type: 'image/jpeg' });

function pdf(name: string, header = '%PDF-', size?: number) {
  const file = new File([header], name, { type: 'application/pdf' });
  // jsdom chưa hỗ trợ Blob.text().
  vi.spyOn(file, 'slice').mockReturnValue(Object.assign(new Blob(), { text: async () => header }));
  if (size) Object.defineProperty(file, 'size', { value: size });
  return file;
}

function Form({ kind }: { kind?: 'deposit' | 'transfer' }) {
  const [files, setFiles] = useState<File[]>([]);
  return <DepositProofPicker kind={kind} files={files} disabled={false} onBusy={onBusy}
    onChange={next => { setFiles(next); changed(next); }} />;
}

const choose = (...files: File[]) => fireEvent.change(screen.getByLabelText('Chọn tệp giấy cọc'), { target: { files } });

beforeEach(() => {
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() });
  vi.mocked(compressImage).mockResolvedValue(jpeg);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('giấy cọc gửi kèm đề nghị hoa hồng', () => {
  it('giữ riêng giấy cọc và biên nhận, kể cả khi một ô đủ bốn tệp', async () => {
    render(<><Form /><Form kind="transfer" /></>);
    expect(screen.getByText('Giấy cọc')).toBeTruthy();
    expect(screen.getByText('Biên nhận CK')).toBeTruthy();
    expect(screen.queryByText(/10 MB/)).toBeNull();
    const camera = screen.getByLabelText('Ảnh chụp biên nhận');
    expect(camera.getAttribute('capture')).toBe('environment');
    const click = vi.spyOn(camera, 'click');
    fireEvent.click(screen.getByRole('button', { name: 'Chụp biên nhận' }));
    expect(click).toHaveBeenCalledOnce();
    fireEvent.change(camera, { target: { files: [source] } });
    await screen.findByText('phone.jpg');
    const receipts = [pdf('ck2.pdf'), pdf('ck3.pdf'), pdf('ck4.pdf')];
    fireEvent.change(screen.getByLabelText('Chọn tệp biên nhận'), { target: { files: receipts } });
    await screen.findByText('ck4.pdf');
    expect(changed).toHaveBeenLastCalledWith([jpeg, ...receipts]);
    expect(screen.queryByRole('button', { name: 'Thêm biên nhận' })).toBeNull();
    choose(pdf('coc.pdf'));
    await screen.findByText('coc.pdf');
    fireEvent.click(screen.getByRole('button', { name: 'Gỡ biên nhận 1' }));
    expect(changed).toHaveBeenLastCalledWith(receipts);
    expect(screen.getByRole('button', { name: 'Thêm biên nhận' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Gỡ giấy cọc 1' })).toBeTruthy();
    expect(screen.getByText('coc.pdf')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Chọn tệp biên nhận'), {
      target: { files: [pdf('big.pdf', '%PDF-', 10 * 1024 * 1024 + 1)] },
    });
    expect((await screen.findByRole('alert')).textContent).toMatch(/biên nhận tối đa 10 MB/);
    expect(changed).toHaveBeenLastCalledWith(receipts);
  });

  it('chỉ giữ JPEG đã mã hóa lại, thêm PDF và thu hồi ảnh xem trước khi gỡ', async () => {
    render(<Form />);
    expect(screen.getByLabelText('Ảnh chụp giấy cọc').getAttribute('capture')).toBe('environment');
    choose(source);
    await screen.findByText('phone.jpg');
    expect(compressImage).toHaveBeenCalledWith(source, expect.objectContaining({ reencodeJpeg: true }));
    expect(changed.mock.calls[0][0][0]).toBe(jpeg);
    expect(onBusy.mock.calls).toEqual([[true], [false]]);
    const document = pdf('coc.pdf');
    fireEvent.drop(screen.getByRole('button', { name: 'Thêm giấy cọc' }), { dataTransfer: { files: [document] } });
    await screen.findByText('coc.pdf');
    expect(changed).toHaveBeenLastCalledWith([jpeg, document]);
    fireEvent.click(screen.getByRole('button', { name: 'Gỡ giấy cọc 1' }));
    expect(changed).toHaveBeenLastCalledWith([document]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test');
  });

  it('giữ tệp cũ khi ảnh mới không đọc được, bỏ cả lô chọn mới', async () => {
    render(<Form />);
    const kept = pdf('kept.pdf');
    choose(kept);
    await screen.findByText('kept.pdf');
    vi.mocked(compressImage).mockResolvedValueOnce(source);
    choose(pdf('new.pdf'), source);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Không đọc được ảnh/);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith([kept]);
    expect(onBusy).toHaveBeenLastCalledWith(false);
  });

  it('chặn sai loại, sai chữ ký PDF, vượt số tệp hoặc dung lượng', async () => {
    render(<Form />);
    const mb = 1024 * 1024;
    const max = pdf('max.pdf', '%PDF-', 10 * mb);
    const rejected: [File[], RegExp][] = [
      [[new File(['test'], 'test.svg', { type: 'image/svg+xml' })], /Chỉ nhận ảnh/],
      [[pdf('invalid.pdf', 'fake')], /PDF không hợp lệ/],
      [[max, max, max, max, max], /tối đa 4 tệp/],
      [[pdf('big.pdf', '%PDF-', 10 * mb + 1)], /tối đa 10 MB/],
      [[max, max, pdf('extra.pdf')], /tối đa 20 MB/],
    ];
    for (const [files, message] of rejected) {
      choose(...files);
      await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(message));
    }
    expect(changed).not.toHaveBeenCalled();
  });
});
