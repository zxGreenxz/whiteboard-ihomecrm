// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { duLieu, phieu, quyetDinh, viec } from '@/lib/materials/__tests__/mauKhoVatTu';
import { suggestJobMaterials } from '@/lib/materials/jobSuggest';
import type { FlowJob, FlowVoucher } from '@/types/materialFlow';
import JobMaterialsAnswer from '../JobMaterialsAnswer';
import { useJobMaterialsAnswer } from '../useJobMaterialsAnswer';
import { datLaiMayChu, hien, mayChu } from './mayChuKhoGia';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);

const xong = vi.fn();
const daHoanTac = vi.fn();

function Khoi({ job, vouchers }: { job: FlowJob; vouchers: FlowVoucher[] }) {
  const { materials } = mayChu.danhMuc;
  const suggestions = suggestJobMaterials(job, vouchers, mayChu.danhMuc);
  const answer = useJobMaterialsAnswer({ job, suggestions, materials, vouchers, disabled: false, onDone: xong, onUndone: daHoanTac });
  return <JobMaterialsAnswer job={job} suggestions={suggestions} materials={materials} vouchers={vouchers} answer={answer} onLater={vi.fn()} />;
}

const nut = (ten: string | RegExp) => screen.getByRole('button', { name: ten });
function mo(job: Partial<FlowJob> = {}, vouchers: FlowVoucher[] = []) {
  mayChu.viec = [viec({ voucher_ids: vouchers.map(v => v.id), ...job })];
  mayChu.phieu = vouchers;
  return hien(<Khoi job={mayChu.viec[0]!} vouchers={vouchers} />);
}

beforeEach(() => { datLaiMayChu(); xong.mockReset(); daHoanTac.mockReset(); });
afterEach(cleanup);

describe('ghi «Không dùng vật tư»', () => {
  const boQua = async () => {
    const ket = mo({ title: 'thông cống' });
    fireEvent.click(nut('Không dùng vật tư'));
    await waitFor(() => expect(xong).toHaveBeenCalledOnce());
    return ket;
  };

  it('đánh dấu đúng việc, thông báo có «Hoàn tác»; bấm hai lần chỉ gửi một, kể cả khi khối đã đóng', async () => {
    const { unmount } = await boQua();
    expect(mayChu.goi.quyet).toEqual([{ job_ids: ['cv-1'], state: 'SKIP' }]);
    const bao = mayChu.thongBao[0];
    expect(bao).toMatchObject({ loai: 'duoc', chu: 'Đã ghi: không dùng vật tư', nut: { label: 'Hoàn tác' } });
    unmount();
    await act(async () => { bao?.nut?.onClick(); bao?.nut?.onClick(); });
    await waitFor(() => expect(daHoanTac).toHaveBeenCalledOnce());
    expect(mayChu.goi.quyet.slice(1)).toEqual([{ job_ids: ['cv-1'], state: null }]);
    expect(mayChu.viec[0]?.review).toBeNull();
  });

  it('hoàn tác hỏng thì báo, bấm lại được', async () => {
    await boQua();
    const hoanTac = mayChu.thongBao[0]!.nut!.onClick;
    mayChu.loiGhi = ['Kho đang bận, thử lại sau.'];
    await act(async () => hoanTac());
    await waitFor(() => expect(mayChu.thongBao[1]).toMatchObject({ loai: 'loi', chu: 'Kho đang bận, thử lại sau.' }));
    expect(daHoanTac).not.toHaveBeenCalled();
    await act(async () => hoanTac());
    await waitFor(() => expect(daHoanTac).toHaveBeenCalledOnce());
  });

  it('ghi món thì báo số món, không có «Hoàn tác»', async () => {
    mo({}, [phieu()]);
    fireEvent.click(nut('Lưu 1 món và xong'));
    await waitFor(() => expect(xong).toHaveBeenCalledOnce());
    expect(mayChu.thongBao).toEqual([{ loai: 'duoc', chu: 'Đã ghi 1 món cho việc này', moTa: '', nut: null }]);
    expect(mayChu.goi.quyet).toEqual([]);
  });

  it('việc đã ghi không dùng vật tư mở lại thì chỉ hiện trạng thái và nút Ghi lại', async () => {
    mo({ title: 'thông cống', review: quyetDinh({ state: 'SKIP' }) });
    expect(screen.getByText('Đã ghi: không dùng vật tư')).toBeTruthy();
    expect(nut('Ghi lại')).toBeTruthy();
    expect(nut('Xong')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(nut('Ghi lại'));
    expect(nut('Không dùng vật tư')).toBeTruthy();
    fireEvent.click(nut('Không dùng vật tư'));
    await waitFor(() => expect(xong).toHaveBeenCalledOnce());
  });

});

describe('một món đã dùng', () => {
  const motMon = () => { mo({ title: 'thay bóng đèn' }); return screen.getByRole('textbox', { name: 'Số lượng bóng đèn' }); };

  it('gõ «1», «1,», «1,5» rồi lưu ra 1,5; bấm «Bớt 1» khi còn 1 thì bỏ tích', async () => {
    const o = motMon();
    for (const chu of ['1', '1,', '1,5']) fireEvent.change(o, { target: { value: chu } });
    fireEvent.click(nut('Lưu 1 món và xong'));
    await waitFor(() => expect(mayChu.goi.viec[0]?.lines[0]?.quantity).toBe(1.5));
    cleanup();
    motMon();
    fireEvent.click(nut('Bớt 1 bóng đèn'));
    expect(screen.getByRole('checkbox', { name: 'bóng đèn' }).getAttribute('aria-checked')).toBe('false');
    expect(nut('Không dùng vật tư')).toBeTruthy();
  });

  it('đang gõ dở mà bấm nút thêm bớt thì ô hiện số mới ngay', () => {
    const o = motMon() as HTMLInputElement;
    fireEvent.change(o, { target: { value: '3' } });
    fireEvent.click(nut('Thêm 1 bóng đèn'));
    expect(o.value).toBe('4');
    fireEvent.change(o, { target: { value: '1,5' } });
    fireEvent.click(nut('Bớt 1 bóng đèn'));
    expect(o.value).toBe('1');
  });

  it('số tồn và số âm viết kiểu Việt', () => {
    mayChu.danhMuc = duLieu({ materials: duLieu().materials.map(m => (m.name === 'bóng đèn' ? { ...m, on_hand: 1.2 } : m)) });
    const o = motMon();
    fireEvent.change(o, { target: { value: '1,5' } });
    expect(screen.getByText('Kho còn 1,2, sẽ âm 0,3')).toBeTruthy();
  });

  it('Esc đóng bộ chọn món, cả ở «Đổi món» lẫn «Thêm món»', () => {
    motMon();
    for (const ten of ['Đổi món', 'Thêm món']) {
      fireEvent.click(nut(ten));
      fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
      expect(screen.queryByRole('combobox')).toBeNull();
    }
  });

  it('bấm vào chữ của hàng thì tích đúng hàng đó, dù màn có hai khối cùng món', () => {
    mo({ title: 'thay bóng đèn' });
    hien(<Khoi job={viec({ id: 'cv-2', title: 'thay bóng đèn' })} vouchers={[]} />);
    const [mot, hai] = screen.getAllByRole('region', { name: 'Vật tư đã dùng' });
    fireEvent.click(within(hai!).getByText('bóng đèn'));
    const tich = (vung: HTMLElement) => within(vung).getByRole('checkbox', { name: 'bóng đèn' }).getAttribute('aria-checked');
    expect([tich(mot!), tich(hai!)]).toEqual(['true', 'false']);
  });
});
