// @vitest-environment jsdom
// Nghiệm thu bước tự mở bảng «Nhập kho» ngay sau khi lập phiếu chi.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MaterialReceiptHost from '@/components/materials/flow/MaterialReceiptHost';
import { phieu, quyetDinh } from '@/lib/materials/__tests__/mauKhoVatTu';
import { onMaterialReceiptRequest, requestMaterialReceipt } from '@/lib/materials/receiptRequest';
import { datLaiMayChu, hien, mayChu } from './mayChuKhoGia';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialFlow', async goc => ({
  ...(await goc<typeof import('@/hooks/materials/useMaterialFlow')>()), useMaterialFlowAccess: (await import('./mayChuKhoGia')).quyenGia,
}));
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);
vi.mock('../VoucherReceiptDialog', async () => ({ default: (await import('./mayChuKhoGia')).BangNhapKhoGia }));

const bang = () => screen.queryByRole('dialog', { name: 'Nhập kho' });
const nghi = () => act(async () => { await new Promise(xong => { setTimeout(xong, 40); }); });
const yeuCau = (...voucherIds: string[]) => act(async () => { requestMaterialReceipt({ voucherIds }); await Promise.resolve(); });

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe('khung tự mở', () => {
  it('đứng yên khi chưa có phiếu mới: không gọi máy chủ, không hiện gì', async () => {
    const { container } = hien(<MaterialReceiptHost formClosed />);
    await nghi();
    expect(mayChu.goi.doc).toEqual([]);
    expect(container.childElementCount).toBe(0);
  });

  it('form còn mở thì chờ; đóng hẳn mới hỏi máy chủ một lần và mở đúng phiếu cần nhập', async () => {
    mayChu.phieu = [
      phieu(), phieu({ id: 'pc-2', eligible: false }), phieu({ id: 'pc-3', review: quyetDinh({ state: 'SKIP' }) }), phieu({ id: 'pc-4', name: 'mua bóng đèn' }),
    ];
    const { doi } = hien(<MaterialReceiptHost formClosed={false} />);
    await yeuCau('pc-1', 'pc-2', 'pc-3', 'pc-4');
    await nghi();
    expect(mayChu.goi.doc).toEqual([]);
    expect(bang()).toBeNull();
    doi(<MaterialReceiptHost formClosed />);
    await waitFor(() => expect(bang()).not.toBeNull());
    expect(bang()?.textContent).toContain('Đang mở pc-1, pc-4');
    await nghi();
    expect(mayChu.goi.doc).toHaveLength(1);
    expect(mayChu.goi.doc[0]?.voucherIds).toEqual(['pc-1', 'pc-2', 'pc-3', 'pc-4']);
  });

  it('đóng rồi lập phiếu khác thì mở lại cho phiếu mới', async () => {
    mayChu.phieu = [phieu(), phieu({ id: 'pc-2' })];
    hien(<MaterialReceiptHost formClosed />);
    await yeuCau('pc-1');
    await waitFor(() => expect(bang()?.textContent).toContain('Đang mở pc-1'));
    fireEvent.click(within(bang() as HTMLElement).getByRole('button', { name: 'Đóng bảng giả' }));
    await waitFor(() => expect(bang()).toBeNull());
    await nghi();
    expect(bang()).toBeNull();
    await yeuCau('pc-2');
    await waitFor(() => expect(bang()?.textContent).toContain('Đang mở pc-2'));
  });

  it('hai phiếu lập liền nhau khi form chưa đóng: không rơi phiếu nào', async () => {
    mayChu.phieu = [phieu(), phieu({ id: 'pc-2' })];
    const { doi } = hien(<MaterialReceiptHost formClosed={false} />);
    await yeuCau('pc-1');
    await yeuCau('pc-2');
    doi(<MaterialReceiptHost formClosed />);
    await waitFor(() => expect(bang()?.textContent).toMatch(/Đang mở pc-1, pc-2/));
  });

  it('phiếu không thuộc loại theo dõi, đã nhập hoặc đã quyết: không mở', async () => {
    mayChu.phieu = [phieu({ eligible: false }), phieu({ id: 'pc-2', review: quyetDinh({ state: 'WAITING' }) })];
    hien(<MaterialReceiptHost formClosed />);
    await yeuCau('pc-1', 'pc-2');
    await waitFor(() => expect(mayChu.goi.doc).toHaveLength(1));
    await nghi();
    expect(bang()).toBeNull();
  });

  it('không có quyền ghi kho thì không gọi máy chủ', async () => {
    mayChu.phieu = [phieu()];
    mayChu.quyen = { ...mayChu.quyen, canCreate: false };
    hien(<MaterialReceiptHost formClosed />);
    await yeuCau('pc-1');
    await nghi();
    expect(mayChu.goi.doc).toEqual([]);
    expect(bang()).toBeNull();
  });

  it('máy chủ lỗi thì im lặng: phiếu chi đã lập xong, phiếu vẫn nằm ở «Cần ghi»', async () => {
    mayChu.phieu = [phieu()];
    mayChu.loiDoc = Array(6).fill('Mất mạng.');
    hien(<MaterialReceiptHost formClosed />);
    await yeuCau('pc-1');
    await nghi();
    expect(bang()).toBeNull();
    expect(mayChu.thongBao).toEqual([]);
  });
});

describe('lời báo «vừa lập phiếu chi»', () => {
  it('bỏ mã trống và mã lặp; danh sách trống thì không báo', () => {
    const nhan = vi.fn();
    const go = onMaterialReceiptRequest(nhan);
    requestMaterialReceipt({ voucherIds: ['a', 'a', '', 'b'] });
    requestMaterialReceipt({ voucherIds: [''] });
    requestMaterialReceipt({ voucherIds: [] });
    expect(nhan.mock.calls).toEqual([[{ voucherIds: ['a', 'b'] }]]);
    go();
    requestMaterialReceipt({ voucherIds: ['c'] });
    expect(nhan).toHaveBeenCalledOnce();
  });

  it('không ai nghe, hoặc nơi nghe hỏng, thì việc lập phiếu chi không bị ảnh hưởng', () => {
    expect(() => requestMaterialReceipt({ voucherIds: ['a'] })).not.toThrow();
    const go = onMaterialReceiptRequest(() => { throw new Error('hỏng'); });
    expect(() => requestMaterialReceipt({ voucherIds: ['a'] })).not.toThrow();
    go();
  });
});
