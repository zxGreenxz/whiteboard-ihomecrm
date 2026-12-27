// @vitest-environment jsdom
// =============================================================================
// AttachmentUpload — nút X chỉ xoá file khỏi kho khi file do CHÍNH lần mở
// form/hộp này tải lên (E1, chủ chốt 25/09/2026).
//
// Lỗi cũ: X luôn xoá file khỏi Storage. Form Sửa, form Tạo bản sao (dùng CHUNG
// URL ảnh với phiếu gốc) và hộp Duyệt đều nạp ảnh có sẵn vào đây — bấm X để bỏ
// ảnh khỏi form là làm phiếu gốc mất chứng từ.
// =============================================================================

import { useState } from 'react';
import { useAttachmentGuard } from '@/hooks/useAttachmentGuard';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({
  taiLen: vi.fn(),
  xoaFile: vi.fn(),
  list: vi.fn(),
  take: vi.fn(),
}));

vi.mock('@/lib/storage/photoStore', () => ({
  listPhotos: H.list, takeSavedPhoto: H.take,
  purgePhotos: async () => {}, savePhotos: async () => {}, removePhotos: async () => {},
}));
vi.mock('@/lib/storage', () => ({
  getPublicUrl: (bucket: string, path: string) => 'https://kho.test/storage/v1/object/public/' + bucket + '/' + path,
  uploadFile: (...a: unknown[]) => H.taiLen(...a),
  deleteFile: (...a: unknown[]) => H.xoaFile(...a),
}));
vi.mock('@/components/ui/storage-image', () => ({
  StorageImage: ({ value, alt }: { value: string; alt: string }) => <img src={value} alt={alt} />,
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/lib/storage/resilientUpload', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/storage/resilientUpload')>(), warmUploadConnection: vi.fn() }));

import { resumePhotos, startPhotoOwner } from '@/lib/storage/photoResume';
import type { SavedPhoto } from '@/lib/storage/photoStore';
import AttachmentUpload, { validateAttachmentFile } from '../AttachmentUpload';

const BUCKET = 'income-expense-attachments';
const KHO = `https://kho.test/storage/v1/object/public/${BUCKET}/`;
const USER = '00000000-0000-4000-8000-0000000000aa';
/** Ảnh của phiếu gốc — nằm đúng thư mục của người đang thao tác, như ngoài đời. */
const ANH_CU = `${KHO}${USER}/1758700000000-phieu-goc.png`;

function Khung({ dau, deleteOnRemove }: { dau: string[]; deleteOnRemove?: boolean }) {
  const [anh, setAnh] = useState(dau);
  return (
    <>
      <AttachmentUpload
        attachments={anh}
        onChange={setAnh}
        userId={USER}
        deleteOnRemove={deleteOnRemove}
      />
      <output data-testid="ds">{anh.join('|')}</output>
    </>
  );
}

const danhSach = () => screen.getByTestId('ds').textContent;

function nutGo(url: string) {
  const anh = screen.getAllByRole('img').find((i) => i.getAttribute('src') === url);
  if (!anh?.parentElement) throw new Error(`Không thấy ảnh ${url}`);
  return within(anh.parentElement).getByRole('button', { name: 'Gỡ tệp đính kèm' });
}

/** Chọn một ảnh mới qua ô chọn tệp; trả URL + đường dẫn mà kho đã nhận. */
async function taiAnhMoi() {
  const soLanTruoc = H.taiLen.mock.calls.length;
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, {
    target: { files: [new File(['x'], 'bien-lai.png', { type: 'image/png' })] },
  });
  await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(soLanTruoc + 1));
  const path = H.taiLen.mock.calls[soLanTruoc][1] as string;
  const url = `${KHO}${path}`;
  await waitFor(() => expect(danhSach()).toContain(url));
  return { url, path };
}

beforeEach(() => {
  H.taiLen.mockReset().mockImplementation(
    async (bucket: string, path: string) =>
      `https://kho.test/storage/v1/object/public/${bucket}/${path}`,
  );
  H.xoaFile.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

it('không tải chứng từ trống lên kho và cho phép chọn tệp khác sau khi bỏ lỗi', async () => {
  render(<Khung dau={[]} />);
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [
    new File([], 'trong.pdf', { type: 'application/pdf' }),
    new File([], 'trong.png', { type: 'image/png' }),
  ] } });
  await waitFor(() => expect(screen.getAllByText(/Tệp trống/)).toHaveLength(2));
  expect(H.taiLen).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: /Thử lại/ })).toBeNull();
  fireEvent.click(screen.getAllByRole('button', { name: 'Bỏ khỏi danh sách chờ' })[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Bỏ khỏi danh sách chờ' }));
  expect(screen.queryByText(/Tệp trống/)).toBeNull();
  await taiAnhMoi();
  expect(H.taiLen).toHaveBeenCalledOnce();
});

it('hiển thị ảnh có .pdf trong tên và nhận ra PDF viết hoa có tham số', () => {
  const image = KHO + 'bien-lai.pdf.png';
  render(<Khung dau={[image, KHO + 'phieu.PDF?version=2']} />);
  const pictures = screen.getAllByRole('img');
  expect(pictures).toHaveLength(1);
  expect(pictures[0].getAttribute('src')).toBe(image);
});

describe('AttachmentUpload — X chỉ xoá file tải lên trong lần mở này (E1)', () => {
  it('chặn lưu đến khi mọi vùng đính kèm đã tải xong, xử lý lỗi hoặc gỡ dòng', async () => {
    function Form({ second }: { second: boolean }) {
      const { attachmentsBlocked, trackAttachment } = useAttachmentGuard();
      const props = { attachments: [], onChange: vi.fn(), userId: USER, onPendingChange: trackAttachment };
      return <>
        <AttachmentUpload {...props} />
        {second && <AttachmentUpload {...props} />}
        <button disabled={attachmentsBlocked}>Lưu phiếu</button>
      </>;
    }
    const view = render(<Form second />);
    const save = screen.getByText('Lưu phiếu') as HTMLButtonElement;
    const inputs = document.querySelectorAll('input[type=file]');
    let finish!: (url: string) => void;
    H.taiLen.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
    const choose = (i: number, file: File) => fireEvent.change(inputs[i]!, { target: { files: [file] } });
    const invalid = new File(['x'], 'test.exe', { type: 'application/octet-stream' });
    choose(0, new File(['a'], 'a.png', { type: 'image/png' }));
    expect(save.disabled).toBe(true);
    choose(1, invalid);
    await screen.findByText('Bỏ khỏi danh sách chờ');
    await act(async () => finish('a.png'));
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByText('Bỏ khỏi danh sách chờ'));
    expect(save.disabled).toBe(false);
    choose(1, invalid);
    await screen.findByText('Bỏ khỏi danh sách chờ');
    expect(save.disabled).toBe(true);
    view.rerender(<Form second={false} />);
    expect(save.disabled).toBe(false);
  });

  it('đang gỡ tệp mới thì khóa lưu, chờ xóa xong và giữ các tệp của phiếu vừa nạp', async () => {
    const pending = vi.fn();
    const changed = vi.fn();
    const form = (attachments: string[]) => (
      <AttachmentUpload attachments={attachments} onChange={changed} userId={USER} onPendingChange={pending} />
    );
    const { rerender } = render(form([]));
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } });
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    const [url] = changed.mock.calls[0][0] as string[];
    rerender(form([url]));
    let finish!: () => void;
    H.xoaFile.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    fireEvent.click(nutGo(url));
    expect(pending).toHaveBeenLastCalledWith(true);
    expect(input.disabled).toBe(true);
    rerender(form([ANH_CU, url]));
    await act(async () => finish());
    expect(changed).toHaveBeenLastCalledWith([ANH_CU]);
    expect(pending).toHaveBeenLastCalledWith(false);
  });

  it('thử lại khi đã đầy không làm mất các tệp khác đang chờ', async () => {
    render(<AttachmentUpload attachments={[ANH_CU]} maxFiles={1} userId={USER} onChange={vi.fn()} />);
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    expect(input.accept).toContain('image/heic');
    const files = ['a.png', 'b.png'].map(name => new File(['x'], name, { type: 'image/png' }));
    fireEvent.change(input, { target: { files } });
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại a.png' }));
    expect(screen.getByRole('button', { name: 'Thử lại b.png' })).toBeTruthy();
    expect(H.taiLen).not.toHaveBeenCalled();
  });

  it('giữ tệp và lỗi có tên khi xóa kho thất bại', async () => {
    render(<Khung dau={[]} />);
    const { url } = await taiAnhMoi();
    H.xoaFile.mockRejectedValueOnce(new Error('permission denied for bucket private'));
    fireEvent.click(nutGo(url));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Chưa xóa được'));
    expect(danhSach()).toContain(url);
    expect(screen.getByRole('alert').textContent).not.toContain('bucket');
  });
  it('tải một phần giữ tên tệp lỗi và chỉ thử lại tệp đó', async () => {
    render(<Khung dau={[]} />);
    H.taiLen.mockRejectedValueOnce(new Error('R2 upload failed: secret SQL'));
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [
      new File(['a'], 'loi.png', { type: 'image/png' }),
      new File(['b'], 'duoc.png', { type: 'image/png' }),
    ] } });
    await waitFor(() => expect(screen.getByText(/Đã tải 1\/2 tệp/)).toBeTruthy());
    expect(screen.getByRole('alert').textContent).toContain('loi.png');
    expect(screen.getByRole('alert').textContent).not.toMatch(/secret|SQL|R2/);
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại loi.png' }));
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(3));
    expect(H.taiLen.mock.calls[2][2].name).toBe('loi.png');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Thử lại loi.png' })).toBeNull());
  });
  it('X trên ảnh có sẵn chỉ gỡ khỏi danh sách của form, KHÔNG xoá file trong kho', async () => {
    render(<Khung dau={[ANH_CU]} />);
    fireEvent.click(nutGo(ANH_CU));
    await waitFor(() => expect(danhSach()).toBe(''));
    expect(H.xoaFile).not.toHaveBeenCalled();
  });

  it('keep: ảnh của phiếu đã vào sổ không có nút X, ảnh khác vẫn gỡ được', () => {
    render(<AttachmentUpload attachments={[ANH_CU, `${KHO}moi.jpg`]} onChange={vi.fn()} userId="u1" keep={[ANH_CU]} />);
    expect(document.querySelectorAll('img')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /[Xx]o[áa]|[Gg]ỡ/ })).toHaveLength(1);
  });

  it('X trên ảnh vừa tải trong lần mở này xoá đúng file đó khỏi kho, ảnh cũ còn nguyên', async () => {
    render(<Khung dau={[ANH_CU]} />);
    const { url, path } = await taiAnhMoi();
    expect(path.startsWith(`${USER}/`)).toBe(true);

    fireEvent.click(nutGo(url));
    await waitFor(() => expect(H.xoaFile).toHaveBeenCalledWith(BUCKET, path));
    expect(H.xoaFile).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(danhSach()).toBe(ANH_CU));
  });

  it('lần mở sau coi ảnh tải ở lần trước là ảnh có sẵn (không xoá)', async () => {
    const lanDau = render(<Khung dau={[]} />);
    const { url } = await taiAnhMoi();
    lanDau.unmount();

    render(<Khung dau={[url]} />);
    fireEvent.click(nutGo(url));
    await waitFor(() => expect(danhSach()).toBe(''));
    expect(H.xoaFile).not.toHaveBeenCalled();
  });

  it('deleteOnRemove={false} giữ nghĩa cũ: X không bao giờ xoá file, kể cả ảnh vừa tải', async () => {
    render(<Khung dau={[]} deleteOnRemove={false} />);
    const { url } = await taiAnhMoi();
    fireEvent.click(nutGo(url));
    await waitFor(() => expect(danhSach()).toBe(''));
    expect(H.xoaFile).not.toHaveBeenCalled();
  });
});

// Chủ chốt 03/10/2026: tải nhanh và chịu mạng chập chờn — đi đường tải mới (có %,
// tự tải lại, huỷ thật), giới hạn 5 MB tính SAU khi nén, chọn nhiều tải song song.
describe('AttachmentUpload — tải nhanh, chịu mạng chập chờn', () => {
  type TuyChon = { imagePolicy?: string; maxBytes?: number; resilient?: { signal?: AbortSignal; onProgress?: (p: unknown) => void } };
  const chon = (files: File[]) =>
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files } });
  const anh = (ten: string) => new File(['x'], ten, { type: 'image/png' });

  it('kho ảnh thu chi: ảnh camera gốc 8 MB không bị từ chối oan — 5 MB tính SAU khi nén', () => {
    const nenTruoc = { compressFirst: true };
    expect(validateAttachmentFile({ type: 'image/jpeg', size: 8 * 1024 * 1024 }, nenTruoc)).toBeNull();
    expect(validateAttachmentFile({ type: 'image/jpeg', size: 26 * 1024 * 1024 }, nenTruoc)).toBe('Ảnh gốc tối đa 25MB');
    expect(validateAttachmentFile({ type: 'application/pdf', size: 6 * 1024 * 1024 }, nenTruoc)).toBe('Kích thước file tối đa 5MB');
    expect(validateAttachmentFile({ type: 'image/heic', size: 1 }, nenTruoc)).toBeNull();
    // Kho khác (ảnh công việc…) giữ luật cũ: 5 MB trên tệp gốc.
    expect(validateAttachmentFile({ type: 'image/jpeg', size: 8 * 1024 * 1024 })).toBe('Kích thước file tối đa 5MB');
  });

  it('ảnh công việc cũng chịu mạng chậm và giữ thứ tự', async () => {
    const xong: Array<() => void> = [];
    H.taiLen.mockImplementation((_b: string, path: string) =>
      new Promise<string>((r) => { xong.push(() => r(`${KHO}${path}`)); }));
    render(
      <AttachmentUpload attachments={[]} onChange={() => {}} userId={USER} bucket="job-attachments" />,
    );
    chon([anh('cua.png'), anh('tuong.png')]);
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(1));
    expect(H.taiLen.mock.calls[0][3]).toMatchObject({ imagePolicy: 'default', resilient: { signal: expect.any(AbortSignal) } });
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(H.taiLen).toHaveBeenCalledTimes(1);
    act(() => xong[0]());
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(2));
    act(() => xong[1]());
  });

  it('ảnh sau nén vẫn quá 5 MB: báo rõ lý do, KHÔNG mời "Thử lại" vô ích', async () => {
    const { UploadTooLargeError } = await import('@/lib/uploadDeadline');
    H.taiLen.mockRejectedValueOnce(new UploadTooLargeError(6 * 1024 * 1024, 5 * 1024 * 1024));
    render(<Khung dau={[]} />);
    chon([anh('to.png')]);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('sau khi nén vẫn lớn hơn 5MB'));
    expect(screen.queryByRole('button', { name: 'Thử lại to.png' })).toBeNull();
  });

  it('tải bằng đường chịu mạng chập chờn: nén kiểu chứng từ, chặn 5 MB sau nén, có %', async () => {
    let bao: ((p: unknown) => void) | undefined;
    let xong: (url: string) => void = () => {};
    H.taiLen.mockImplementationOnce((_b: string, path: string, _f: File, o: TuyChon) => {
      bao = o.resilient?.onProgress;
      return new Promise<string>((r) => { xong = () => r(`${KHO}${path}`); });
    });
    render(<Khung dau={[]} />);
    chon([anh('bill.png')]);
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(1));
    expect(H.taiLen.mock.calls[0][3]).toMatchObject({ imagePolicy: 'evidence', maxBytes: 5 * 1024 * 1024 });
    act(() => bao?.({ loaded: 30, total: 100, attempt: 1, phase: 'sending' }));
    await screen.findByText('Đang gửi ảnh 30%…');
    act(() => xong(''));
    await waitFor(() => expect(danhSach()).not.toBe(''));
  });

  it('chọn 4 ảnh: tải cùng lúc tối đa 3, danh sách giữ đúng thứ tự đã chọn', async () => {
    const xong: Array<() => void> = [];
    H.taiLen.mockImplementation((_b: string, path: string) =>
      new Promise<string>((r) => { xong.push(() => r(`${KHO}${path}`)); }));
    render(<Khung dau={[]} />);
    chon(['a.png', 'b.png', 'c.png', 'd.png'].map(anh));
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(3));
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(H.taiLen).toHaveBeenCalledTimes(3);
    act(() => xong[1]());
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(4));
    act(() => { xong[0](); xong[2](); xong[3](); });
    await waitFor(() => expect(danhSach()!.split('|')).toHaveLength(4));
    const thuTu = danhSach()!.split('|').map((u) => u.replace(/^.*-/, ''));
    expect(thuTu).toEqual(['a.png', 'b.png', 'c.png', 'd.png']);
    // Tên tệp có đuôi ngẫu nhiên: tải song song cùng mili-giây không trùng khoá.
    const khoa = H.taiLen.mock.calls.map((c) => c[1] as string);
    expect(new Set(khoa).size).toBe(4);
  });

  it('phiếu nạp xong ảnh cũ trong lúc ảnh mới còn đang tải: giữ cả hai', async () => {
    let xong = () => {};
    H.taiLen.mockImplementationOnce((_b: string, path: string) => new Promise<string>((r) => { xong = () => r(`${KHO}${path}`); }));
    const nhan = vi.fn();
    const ve = (ds: string[]) => <AttachmentUpload attachments={ds} onChange={nhan} userId={USER} />;
    const { rerender } = render(ve([]));
    chon([anh('moi.png')]);
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(1));
    rerender(ve([ANH_CU]));
    act(() => xong());
    await waitFor(() => expect(nhan).toHaveBeenCalledTimes(1));
    expect(nhan.mock.calls[0]![0]).toEqual([ANH_CU, expect.stringContaining('moi.png')]);
  });

  it('đóng form khi đang tải: huỷ THẬT lệnh tải, không thêm ảnh mồ côi', async () => {
    let tin: AbortSignal | undefined;
    H.taiLen.mockImplementationOnce((_b: string, _p: string, _f: File, o: TuyChon) => {
      tin = o.resilient?.signal;
      return new Promise<string>((_, reject) => {
        tin?.addEventListener('abort', () => reject(new DOMException('huỷ', 'AbortError')));
      });
    });
    const { unmount } = render(<Khung dau={[]} />);
    chon([anh('bill.png')]);
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(1));
    unmount();
    expect(tin?.aborted).toBe(true);
  });
});

it('đang lấy ảnh đã khôi phục thì khoá lưu, nhận ảnh xong bỏ lỗi cũ và không cho gắn hai lần', async () => {
  H.taiLen.mockRejectedValueOnce(new Error('offline'));
  const busy = vi.fn();
  const change = vi.fn();
  const close = startPhotoOwner(USER, 'org');
  const original = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  URL.createObjectURL = () => 'blob:mock';
  URL.revokeObjectURL = vi.fn();
  const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    render(<AttachmentUpload userId={USER} attachments={[]} onChange={change} onUploadingChange={busy} />);
    fireEvent.change(document.querySelector('input[type=file]')!, { target: {
      files: [new File(['a'], 'loi.png', { type: 'image/png' })],
    } });
    await screen.findByRole('button', { name: 'Thử lại loi.png' });
    const ticket = H.taiLen.mock.calls[0][3].ticket as SavedPhoto;
    const ready = { ...ticket, ready: true };
    vi.stubGlobal('indexedDB', {});
    H.list.mockResolvedValueOnce([ready]);
    let accept!: () => void;
    H.take.mockImplementationOnce(() => new Promise<SavedPhoto>(resolve => { accept = () => resolve(ready); }));
    await act(async () => { await resumePhotos(); });
    fireEvent.click(screen.getByRole('button', { name: 'Dùng ảnh đã tải' }));
    await waitFor(() => expect(H.take).toHaveBeenCalledOnce());
    expect(busy).toHaveBeenLastCalledWith(true);
    expect(screen.queryByText('Dùng ảnh đã tải')).toBeNull();
    expect(change).not.toHaveBeenCalled();
    await act(async () => { accept(); });
    expect(busy).toHaveBeenLastCalledWith(false);
    expect(change).toHaveBeenCalledOnce();
    expect(change).toHaveBeenCalledWith([KHO + ticket.path]);
    expect(screen.queryByRole('button', { name: 'Thử lại loi.png' })).toBeNull();
    expect(H.taiLen).toHaveBeenCalledOnce();
  } finally {
    cleanup();
    close?.();
    vi.unstubAllGlobals();
    warn.mockRestore();
    URL.createObjectURL = original;
    URL.revokeObjectURL = revoke;
  }
});
