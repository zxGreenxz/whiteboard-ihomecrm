// @vitest-environment jsdom
// Đọc hạn trên ảnh hợp đồng: dùng lại hạn đã lưu, đọc ảnh khi chưa có, và
// KHÔNG bịa hạn khi ảnh mờ — lúc đó nút DVC phải quay về số tháng người dùng chọn.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({ sign: vi.fn(), luu: vi.fn() }));
vi.mock('@/lib/storage', () => ({
  createSignedUrlFromStored: boundary.sign,
  getPublicUrl: (b: string, p: string) => `https://x/${b}/${p}`,
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: vi.fn() }));
vi.mock('@/lib/residenceDossierFiles', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/residenceDossierFiles')>()),
  luuHanHopDong: boundary.luu,
}));

import { useLeaseTermOcr } from '@/hooks/useLeaseTermOcr';
import type { OcrScanner } from '@/lib/ocr/types';
import type { ResidenceDossierFile } from '@/lib/residenceDossierFiles';

const anh = (over: Partial<ResidenceDossierFile> = {}): ResidenceDossierFile => ({
  id: 'l1', kind: 'LEASE', organization_id: 'o', building_id: 'b', customer_id: 'c', contract_id: 'ct',
  bucket_id: 'residence-docs', object_name: 'u/l1.jpg', file_name: 'hopdong1.jpg', content_type: 'image/jpeg',
  size_bytes: 1, sort_order: 0, created_at: '2026-09-16T00:00:00Z',
  lease_term_from: null, lease_term_to: null, lease_term_source: null, ...over,
});

const dong = (texts: string[]) => texts.map((text) => ({ text, confidence: 0.99, box: [[0, 0], [1, 0], [1, 1], [0, 1]] as [number, number][] }));

function scannerGia(ket: unknown): { tao: () => OcrScanner; readText: ReturnType<typeof vi.fn> } {
  const readText = vi.fn().mockResolvedValue(ket);
  return { tao: () => ({ read: vi.fn(), readText, dispose: vi.fn() }) as unknown as OcrScanner, readText };
}

// Cố ý trả kết quả muộn dù tín hiệu đã huỷ để kiểm tra quyền sở hữu từng lượt.
function choDoc() {
  let xong!: () => void;
  const readText = vi.fn<OcrScanner['readText']>(() => new Promise((resolve) => {
    xong = () => resolve({ status: 'lines', size: { width: 10, height: 10 }, elapsedMs: 1,
      lines: dong(['Thời hạn mượn: 24 tháng (từ 14/09/2026 đến 14/09/2028)']) });
  }));
  return { scanner: { read: vi.fn(), readText, dispose: vi.fn() }, xong: () => xong() };
}

beforeEach(() => {
  boundary.sign.mockReset().mockResolvedValue('https://signed/anh.jpg');
  boundary.luu.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['x']) }));
});
afterEach(() => vi.unstubAllGlobals());

describe('useLeaseTermOcr', () => {
  it('đọc hạn trên ảnh rồi lưu lại để lần sau khỏi đọc', async () => {
    const gia = scannerGia({ status: 'lines', size: { width: 10, height: 10 }, elapsedMs: 1,
      lines: dong(['Thời hạn mượn: 24 tháng (từ 14/09/2026 đến 14/09/2028)']) });
    const { result } = renderHook(() => useLeaseTermOcr(anh(), true, gia.tao));
    await waitFor(() => expect(result.current.trangThai).toBe('xong'));
    expect(result.current.han).toMatchObject({ from: '14/09/2026', to: '14/09/2028' });
    await waitFor(() => expect(boundary.luu).toHaveBeenCalledWith('l1', '14/09/2026', '14/09/2028'));
  });

  it('đã có hạn lưu sẵn thì không đọc ảnh nữa', async () => {
    const gia = scannerGia({ status: 'lines', size: { width: 1, height: 1 }, elapsedMs: 1, lines: [] });
    const { result } = renderHook(() => useLeaseTermOcr(anh({ lease_term_from: '2026-09-14', lease_term_to: '2028-09-14' }), true, gia.tao));
    await waitFor(() => expect(result.current.han).toEqual({ from: '14/09/2026', to: '14/09/2028', nguon: 'cap-ngay' }));
    expect(gia.readText).not.toHaveBeenCalled();
    expect(boundary.sign).not.toHaveBeenCalled();
  });

  it('ảnh không đọc được thì báo rõ và KHÔNG bịa hạn', async () => {
    const gia = scannerGia({ status: 'lines', size: { width: 1, height: 1 }, elapsedMs: 1, lines: dong(['HỢP ĐỒNG CHO THUÊ, MƯỢN, Ở NHỜ']) });
    const { result } = renderHook(() => useLeaseTermOcr(anh(), true, gia.tao));
    await waitFor(() => expect(result.current.trangThai).toBe('khong-doc-duoc'));
    expect(result.current.han).toBeNull();
    expect(boundary.luu).not.toHaveBeenCalled();
  });

  it('hạn đã qua thì coi như không đọc được', async () => {
    const gia = scannerGia({ status: 'lines', size: { width: 1, height: 1 }, elapsedMs: 1,
      lines: dong(['Thời hạn mượn: 12 tháng (từ 01/01/2020 đến 01/01/2021)']) });
    const { result } = renderHook(() => useLeaseTermOcr(anh(), true, gia.tao));
    await waitFor(() => expect(result.current.trangThai).toBe('khong-doc-duoc'));
    expect(result.current.han).toBeNull();
  });

  it('không có ảnh hợp đồng thì nằm im', async () => {
    const gia = scannerGia({ status: 'lines', size: { width: 1, height: 1 }, elapsedMs: 1, lines: [] });
    const { result } = renderHook(() => useLeaseTermOcr(undefined, true, gia.tao));
    expect(result.current.trangThai).toBe('nghi');
    expect(gia.readText).not.toHaveBeenCalled();
  });

  it('tải ảnh hỏng thì báo lỗi, không kẹt ở trạng thái đang đọc', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    const gia = scannerGia({ status: 'lines', size: { width: 1, height: 1 }, elapsedMs: 1, lines: [] });
    const { result } = renderHook(() => useLeaseTermOcr(anh(), true, gia.tao));
    await waitFor(() => expect(result.current.trangThai).toBe('loi'));
  });

  it.each(['đổi ảnh có hạn', 'gỡ ảnh', 'mất quyền'] as const)('%s giữa lúc đang đọc thì huỷ lượt cũ và không lưu kết quả muộn', async (tinhHuong) => {
    const cu = choDoc();
    const initialProps: { file?: ResidenceDossierFile; allowed: boolean } = { file: anh(), allowed: true };
    const { result, rerender } = renderHook(
      ({ file, allowed }: typeof initialProps) => useLeaseTermOcr(file, allowed, () => cu.scanner),
      { initialProps },
    );
    await waitFor(() => expect(cu.scanner.readText).toHaveBeenCalledOnce());
    const daLuu = anh({ id: 'l2', lease_term_from: '2027-01-03', lease_term_to: '2029-01-03' });
    rerender({ file: tinhHuong === 'gỡ ảnh' ? undefined : daLuu, allowed: tinhHuong !== 'mất quyền' });
    await act(async () => cu.xong());
    expect(cu.scanner.dispose).toHaveBeenCalledOnce();
    expect(boundary.luu).not.toHaveBeenCalled();
    if (tinhHuong === 'đổi ảnh có hạn') {
      expect(result.current.han).toMatchObject({ from: '03/01/2027', to: '03/01/2029' });
    } else {
      expect(result.current).toMatchObject({ han: null, trangThai: 'nghi' });
      act(() => result.current.docLai());
      expect(boundary.sign).toHaveBeenCalledOnce();
    }
  });

  it('lượt cũ hoàn tất sau khi đọc lại không dừng bộ đọc mới', async () => {
    const cu = choDoc(), moi = choDoc();
    const tao = vi.fn().mockReturnValueOnce(cu.scanner).mockReturnValueOnce(moi.scanner);
    const { result, unmount } = renderHook(() => useLeaseTermOcr(anh(), true, tao));
    await waitFor(() => expect(cu.scanner.readText).toHaveBeenCalledOnce());
    act(() => result.current.docLai());
    await waitFor(() => expect(moi.scanner.readText).toHaveBeenCalledOnce());
    await act(async () => cu.xong());
    expect(moi.scanner.dispose).not.toHaveBeenCalled();
    expect(result.current.trangThai).toBe('dang-doc');
    expect(boundary.luu).not.toHaveBeenCalled();
    await act(async () => moi.xong());
    expect(result.current.trangThai).toBe('xong');
    expect(boundary.luu).toHaveBeenCalledOnce();
    unmount();
    expect(moi.scanner.dispose).toHaveBeenCalledOnce();
    expect(cu.scanner.dispose).toHaveBeenCalledOnce();
  });

  it('bỏ qua URL ký trả muộn nếu đã bỏ quyền', async () => {
    let ky!: (url: string) => void;
    boundary.sign.mockImplementationOnce(() => new Promise<string>((resolve) => { ky = resolve; }));
    const { result, rerender } = renderHook((allowed) => useLeaseTermOcr(anh(), allowed), { initialProps: true });
    const docLai = result.current.docLai;
    rerender(false);
    await act(async () => ky('https://signed/anh.jpg'));
    act(() => docLai());
    expect(boundary.sign).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('ngừng trước khi tạo bộ đọc nếu đóng màn hình trong lúc tải ảnh', async () => {
    let xong!: (blob: Blob) => void;
    const blob = vi.fn(() => new Promise<Blob>((resolve) => { xong = resolve; }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob }));
    const tao = vi.fn(() => choDoc().scanner);
    const { unmount } = renderHook(() => useLeaseTermOcr(anh(), true, tao));
    await waitFor(() => expect(blob).toHaveBeenCalledOnce());
    unmount();
    await act(async () => xong(new Blob(['x'])));
    expect(tao).not.toHaveBeenCalled();
  });

  it('cập nhật ngày bắt đầu đã sửa tay dù ngày kết thúc không thay đổi', () => {
    const { result, rerender } = renderHook((from: string) => useLeaseTermOcr(anh({
      lease_term_from: from, lease_term_to: '2029-01-03',
    })), { initialProps: '2027-01-03' });
    rerender('2027-02-03');
    expect(result.current.han?.from).toBe('03/02/2027');
    expect(boundary.sign).not.toHaveBeenCalled();
  });

  it('giải phóng bộ đọc ngay cả khi đọc lỗi', async () => {
    const cu = choDoc();
    cu.scanner.readText.mockRejectedValueOnce(new Error('lỗi đọc'));
    const { result } = renderHook(() => useLeaseTermOcr(anh(), true, () => cu.scanner));
    await waitFor(() => expect(result.current.trangThai).toBe('loi'));
    expect(cu.scanner.dispose).toHaveBeenCalledOnce();
  });
});
