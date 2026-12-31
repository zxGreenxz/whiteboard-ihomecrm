// @vitest-environment jsdom
// Nghiệm thu ô «Dùng cho» và «Dùng ngay» của bảng «Nhập kho»: chữ trên màn luôn là nơi và số sẽ được ghi, kể cả khi việc đã
// rời danh sách gợi ý; «Dùng bản AI» ra đúng bản AI.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import VoucherReceiptDialog from '@/components/materials/flow/VoucherReceiptDialog';
import { banDocAi, dongAi, duLieu, phieu, quyetDinh, viecGan } from '@/lib/materials/__tests__/mauKhoVatTu';
import { buildReceiptDraft } from '@/lib/materials/receiptDraft';
import type { FlowReceipt, FlowReceiptLine, FlowVoucher } from '@/types/materialFlow';
import { chonDungCho, datAi, datLaiMayChu, dungCho, go, hien, mayChu } from './mayChuKhoGia';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialVoucherAi', async () => (await import('./mayChuKhoGia')).aiGia);
vi.mock('@/hooks/materials/useMaterialFlow', async goc => ({
  ...(await goc<typeof import('@/hooks/materials/useMaterialFlow')>()), useMaterialFlowAccess: (await import('./mayChuKhoGia')).quyenGia,
}));
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/components/ui/storage-image', () => {
  const StorageImage = ({ value, alt }: { value?: string | null; alt?: string }) => <img alt={alt ?? ''} src={value ?? ''} />;
  return { StorageImage, default: StorageImage };
});

const bang = () => screen.getByRole('dialog', { name: 'Nhập kho' });
const mon = (so: number) => within(bang()).getByRole('group', { name: `Món ${so}` });
const nut = (ten: string | RegExp) => within(bang()).getByRole('button', { name: ten }) as HTMLButtonElement;
const o = (so: number, nhan: string) => (within(mon(so)).queryByLabelText(nhan) as HTMLInputElement | null)?.value ?? null;
const cacNoiDung = (so: number) => [...(within(mon(so)).getByLabelText('Dùng cho') as HTMLSelectElement).options].map(x => x.textContent ?? '');
const mo = async (p: FlowVoucher) => {
  mayChu.phieu = [p];
  const ket = hien(<VoucherReceiptDialog voucherIds={[p.id]} open onOpenChange={vi.fn()} />);
  await waitFor(() => expect(within(bang()).queryAllByRole('group', { name: /^Món \d+$/ }).length).toBeGreaterThan(0));
  return ket;
};
const ghi = async (ten: string | RegExp) => {
  fireEvent.click(nut(ten));
  await waitFor(() => expect(mayChu.goi.nhap).toHaveLength(1));
  return mayChu.goi.nhap[0]?.lines[0];
};
const daNhap = (dong: Partial<FlowReceiptLine> = {}): FlowReceipt => ({
  purchase_id: 'pn-cu', code: 'PN-CU', purchase_date: '2026-12-31', vendor_name: null, notes: null, outside_amount: 0, voucher_total: 80_000,
  created_by_name: 'Người Một', created_at: '2026-12-31T05:00:00Z',
  lines: [{
    id: 'd-1', material_id: 'xa-chen', material_name: 'bộ xả bồn rửa chén', unit: 'cái', quantity: 1, unit_price: 80_000, line_total: 80_000,
    source_text: null, used_quantity: 1, used_added: 1, used_job_id: 'cv-xa', used_job_title: 'việc xong trễ', used_at_place: false, ...dong,
  }],
});

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe('việc đã ghi mà không còn trong danh sách gợi ý', () => {
  it('phiếu đã nhập: vẫn hiện đúng việc, lưu lại vẫn ghi cho việc đó', async () => {
    await mo(phieu({ jobs: [viecGan()], receipt: daNhap() }));
    expect(dungCho(mon(1))).toBe('Việc: việc xong trễ');
    go(mon(1), 'Số lượng', '2');
    expect((await ghi('Lưu thay đổi'))?.use).toEqual({ target: 'JOB', job_id: 'cv-xa', quantity: 2 });
  });

  it('lỡ đổi sang «Cất vào kho» thì vẫn chọn lại được việc cũ', async () => {
    await mo(phieu({ jobs: [viecGan()], receipt: daNhap() }));
    chonDungCho(mon(1), /^Cất vào kho/);
    expect(dungCho(mon(1))).toBe('Cất vào kho');
    chonDungCho(mon(1), /việc xong trễ/);
    expect((await ghi('Lưu thay đổi'))?.use).toEqual({ target: 'JOB', job_id: 'cv-xa', quantity: 1 });
  });

  it('việc còn trong danh sách thì chỉ hiện một lần', async () => {
    await mo(phieu({ jobs: [viecGan()], receipt: daNhap({ used_job_id: 'cv-1', used_job_title: viecGan().title }) }));
    expect(cacNoiDung(1).filter(chu => chu.startsWith('Việc'))).toEqual([expect.stringMatching(/^Việc: sửa thay bộ xả .*\(G03\)$/)]);
  });

  it('việc của cả toà thì ghi mã toà thay cho phòng', async () => {
    await mo(phieu({ room_id: null, room_name: null, jobs: [viecGan({ room_id: null, room_name: null })] }));
    expect(cacNoiDung(1).filter(chu => chu.startsWith('Việc'))).toEqual([expect.stringMatching(/^Việc: sửa thay bộ xả .*\(12AB\)$/)]);
  });

  it('phiếu chờ hàng: nháp đã chọn việc nay không còn trong danh sách thì nói là việc đã chọn trước đó, và ghi cho việc đó', async () => {
    const nhap = buildReceiptDraft(phieu({ jobs: [viecGan()] }), duLieu(), null);
    expect(nhap.lines[0]?.use).toMatchObject({ target: 'JOB', job_id: 'cv-1' });
    await mo(phieu({ jobs: [], review: quyetDinh({ state: 'WAITING', draft: nhap }) }));
    expect(dungCho(mon(1))).toBe('Việc đã chọn trước đó');
    expect((await ghi(/^Nhập kho 1 món/))?.use).toMatchObject({ target: 'JOB', job_id: 'cv-1' });
  });

  it('đang sửa dở thì việc rời danh sách: ô không được âm thầm đổi thành «Cất vào kho»', async () => {
    const { queryClient } = await mo(phieu({ jobs: [viecGan()] }));
    go(mon(1), 'Số lượng', '2');
    expect(dungCho(mon(1))).toMatch(/^Việc: sửa thay bộ xả/);
    mayChu.phieu = [phieu({ jobs: [] })];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['material-flow'] });
    });
    await waitFor(() => expect(cacNoiDung(1).some(chu => chu.startsWith('Việc: sửa thay bộ xả'))).toBe(false));
    expect(dungCho(mon(1))).toBe('Việc đã chọn trước đó');
    expect((await ghi(/^Nhập kho 1 món/))?.use).toEqual({ target: 'JOB', job_id: 'cv-1', quantity: 2 });
  });
});

describe('ô «Dùng ngay»', () => {
  it('xoá trống rồi giảm số mua còn 1: là dùng hết 1, vẫn nhập được', async () => {
    await mo(phieu({ name: 'mua 3 bóng đèn', total_amount: 84_000, jobs: [viecGan()] }));
    chonDungCho(mon(1), /^Tại G03/);
    go(mon(1), 'Dùng ngay', '');
    go(mon(1), 'Số lượng', '1');
    expect(await ghi(/^Nhập kho 1 món/)).toMatchObject({ quantity: 1, use: { target: 'PLACE', quantity: 1 } });
  });

  it('đang dùng 2 trong 3, xoá trống rồi giảm số mua còn 1: cũng là dùng hết 1', async () => {
    await mo(phieu({ name: 'mua 3 bóng đèn', total_amount: 84_000, jobs: [viecGan()] }));
    chonDungCho(mon(1), /^Tại G03/);
    go(mon(1), 'Dùng ngay', '2');
    go(mon(1), 'Dùng ngay', '');
    go(mon(1), 'Số lượng', '1');
    expect(await ghi(/^Nhập kho 1 món/)).toMatchObject({ quantity: 1, use: { target: 'PLACE', quantity: 1 } });
  });

  it('mua 1 mà chỉ dùng 0,5: phải thấy số 0,5 và sửa được', async () => {
    await mo(phieu({ jobs: [viecGan()], receipt: daNhap({ used_quantity: 0.5, used_added: 0.5 }) }));
    expect(o(1, 'Dùng ngay')).toBe('0,5');
    go(mon(1), 'Dùng ngay', '0,25');
    expect((await ghi('Lưu thay đổi'))?.use).toMatchObject({ job_id: 'cv-xa', quantity: 0.25 });
  });

  it('mua 1 dùng 1 thì không cần hỏi', async () => {
    await mo(phieu({ jobs: [viecGan()], receipt: daNhap() }));
    expect(o(1, 'Dùng ngay')).toBeNull();
  });
});

describe('«Dùng bản AI» ở phiếu đang chờ hàng', () => {
  it('ra bản AI vừa đọc, không quay lại nháp đã lưu; nhập được ngay', async () => {
    const goc = phieu({ name: 'mua 3 bóng đèn', total_amount: 84_000 });
    await mo({ ...goc, review: quyetDinh({ state: 'WAITING', draft: { ...buildReceiptDraft(goc, duLieu(), null), suggested: 'waiting' } }) });
    go(mon(1), 'Số lượng', '9');
    act(() => datAi('pc-1', { status: 'done', reading: banDocAi({
      doc_kind: 'shopee_order', lines: [dongAi({ text: 'bóng đèn', source: 'image', material_id: 'bong-den', quantity: 7, line_total: 84_000 })],
    }) }));
    expect(o(1, 'Số lượng')).toBe('9');
    fireEvent.click(nut('Dùng bản AI'));
    expect(o(1, 'Số lượng')).toBe('7');
    expect(within(bang()).queryByRole('button', { name: 'Dùng bản AI' })).toBeNull();
    go(mon(1), 'Số lượng', '8');
    fireEvent.click(nut('Dùng bản AI'));
    expect(o(1, 'Số lượng')).toBe('7');
    expect(await ghi(/^Nhập kho 1 món/)).toMatchObject({ material_id: 'bong-den', quantity: 7, line_total: 84_000 });
  });
});
