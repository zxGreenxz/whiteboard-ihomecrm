// @vitest-environment jsdom
// Nghiệm thu «Vật tư đã dùng khi xong việc»: hook và phần tính thật, chỉ mạng, quyền, AI, thông báo là giả.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MaterialFlowChip from '@/components/materials/flow/MaterialFlowChip';
import MaterialJobsToAnswer from '@/components/materials/flow/MaterialJobsToAnswer';
import { JobMaterials } from '@/components/tasks/JobMaterials';
import { useMaterialFlowInbox, useMaterialMatchData } from '@/hooks/materials/useMaterialFlow';
import { duLieu, phieu, quyetDinh, viec } from '@/lib/materials/__tests__/mauKhoVatTu';
import { chonVatTu, datLaiMayChu, giuCuaGhi, go, hien, mayChu } from './mayChuKhoGia';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialVoucherAi', async () => (await import('./mayChuKhoGia')).aiGia);
vi.mock('@/hooks/materials/useMaterialFlow', async goc => ({
  ...(await goc<typeof import('@/hooks/materials/useMaterialFlow')>()), useMaterialFlowAccess: (await import('./mayChuKhoGia')).quyenGia,
}));
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);
vi.mock('@/components/materials/MaterialUsageSection', () => ({ default: () => <p>Hộp vật tư cũ</p> }));
vi.mock('../MaterialSearchPicker', async () => ({ default: (await import('./mayChuKhoGia')).BoChonGia }));
vi.mock('../VoucherReceiptDialog', async () => ({ default: (await import('./mayChuKhoGia')).BangNhapKhoGia }));

const XA_CHEN = 'bộ xả bồn rửa chén';
const nut = (khung: HTMLElement, ten: string | RegExp) => within(khung).getByRole('button', { name: ten });
const khongCo = (khung: HTMLElement, ten: string | RegExp) => expect(within(khung).queryByRole('button', { name: ten })).toBeNull();
const oTich = (khung: HTMLElement, ten: string) => within(khung).getByRole('checkbox', { name: ten });
const dangTich = (o: HTMLElement) => o instanceof HTMLInputElement ? o.checked : o.getAttribute('aria-checked') === 'true';
const thongBao = () => mayChu.thongBao.map(t => t.chu);

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe('màn «Đã hoàn thành công việc»', () => {
  const xong = vi.fn();
  const ban = vi.fn();
  beforeEach(() => { xong.mockReset(); ban.mockReset(); });

  const man = (id = 'cv-1') => (
    <JobMaterials id={id} onDone={xong} onBusyChange={ban} doneButton={<button type="button" onClick={xong}>Xong</button>} />
  );
  const mo = async (id = 'cv-1') => {
    const ket = hien(man(id));
    return { ...ket, vung: await screen.findByRole('region', { name: 'Vật tư đã dùng' }) };
  };
  /** Việc có phiếu chi mua cho đúng phòng, chưa nhập kho. */
  const coPhieu = (thay: Parameters<typeof phieu>[0] = {}, viecThay: Parameters<typeof viec>[0] = {}) => {
    mayChu.phieu = [phieu(thay)];
    mayChu.viec = [viec({ voucher_ids: ['pc-1'], ...viecThay })];
  };

  it('đang tải: một dòng trạng thái và «Để sau», không có nút chính nào để bấm nhầm', async () => {
    coPhieu();
    const { container } = hien(man());
    expect(screen.getByRole('status').textContent).toMatch(/Đang tìm vật tư đã dùng/);
    expect(within(container).getAllByRole('button').map(n => n.textContent?.trim())).toEqual(['Để sau']);
    fireEvent.click(nut(container, 'Để sau'));
    expect(xong).toHaveBeenCalledOnce();
    expect(mayChu.goi.viec).toEqual([]);
    expect(mayChu.goi.quyet).toEqual([]);
  });

  it('có phiếu chi mua cho phòng: tích sẵn, một chạm vừa nhập kho vừa ghi cho việc rồi đóng màn', async () => {
    coPhieu();
    const { vung } = await mo();
    expect(dangTich(oTich(vung, XA_CHEN))).toBe(true);
    expect(vung.textContent).toMatch(/PC-1/);
    expect(vung.textContent).not.toMatch(/sẽ âm|kho còn/i);
    expect(vung.textContent).not.toContain(viec().title);
    fireEvent.click(nut(vung, 'Lưu 1 món và xong'));
    await waitFor(() => expect(xong).toHaveBeenCalledOnce());
    expect(mayChu.goi.viec).toHaveLength(1);
    expect(mayChu.goi.viec[0]).toMatchObject({
      job_id: 'cv-1', lines: [{ material_id: 'xa-chen', quantity: 1 }],
      receive: [{ voucher_id: 'pc-1', expected_total: 80_000, lines: [{ material_id: 'xa-chen', use: { target: 'JOB', job_id: 'cv-1' } }] }],
    });
    expect(thongBao()).toEqual(['Đã ghi 1 món cho việc này']);
    expect(mayChu.phieu[0]?.receipt?.code).toBe('PN-1');
  });

  it('chỉ có một nút chính; các nút còn lại là phụ', async () => {
    coPhieu();
    const { vung, container } = await mo();
    khongCo(container, 'Xong');
    khongCo(container, /Thêm \/ sửa vật tư/);
    nut(vung, 'Để sau');
    khongCo(vung, 'Không dùng vật tư');
    fireEvent.click(oTich(vung, XA_CHEN));
    nut(vung, 'Không dùng vật tư');
    khongCo(vung, /^Lưu/);
  });

  it('bỏ tích hết rồi bấm «Không dùng vật tư»: chỉ đánh dấu việc, phiếu chi vẫn còn đó', async () => {
    coPhieu();
    const { vung } = await mo();
    fireEvent.click(oTich(vung, XA_CHEN));
    fireEvent.click(nut(vung, 'Không dùng vật tư'));
    await waitFor(() => expect(xong).toHaveBeenCalledOnce());
    expect(mayChu.goi.quyet).toEqual([expect.objectContaining({ job_ids: ['cv-1'], state: 'SKIP' })]);
    expect(mayChu.goi.viec).toEqual([]);
    expect(mayChu.phieu[0]?.receipt).toBeNull();
    expect(thongBao()).toEqual(['Đã ghi: không dùng vật tư']);
  });

  it('«Để sau» đóng màn mà không ghi gì', async () => {
    coPhieu();
    const { vung } = await mo();
    fireEvent.click(nut(vung, 'Để sau'));
    expect(xong).toHaveBeenCalledOnce();
    expect([...mayChu.goi.viec, ...mayChu.goi.quyet]).toEqual([]);
  });

  it('món mới chưa có trong danh mục vẫn lưu được; máy chủ tạo món', async () => {
    coPhieu({ name: 'mua đệm cao su gắn cửa' }, { title: 'sửa cửa toilet kêu' });
    const { vung } = await mo();
    expect(vung.textContent).toMatch(/đệm cao su gắn cửa/i);
    const luu = nut(vung, 'Lưu 1 món và xong') as HTMLButtonElement;
    expect(luu.disabled).toBe(false);
    fireEvent.click(luu);
    await waitFor(() => expect(xong).toHaveBeenCalledOnce());
    expect(mayChu.goi.viec[0]?.receive[0]?.lines[0]).toMatchObject({ material_id: null, use: { target: 'JOB', job_id: 'cv-1' } });
  });

  it('bấm vào chữ của hàng cũng tích; hàng chưa tích thì ẩn phần số lượng cho gọn', async () => {
    mayChu.viec = [viec({ title: 'thay bóng đèn nhà vệ sinh' })];
    const { vung } = await mo();
    const chu = () => {
      const thay = within(vung).getAllByText('bóng đèn')[0];
      if (!thay) throw new Error('không thấy tên món');
      return thay;
    };
    expect(dangTich(oTich(vung, 'bóng đèn'))).toBe(true);
    fireEvent.click(chu());
    expect(dangTich(oTich(vung, 'bóng đèn'))).toBe(false);
    khongCo(vung, 'Thêm 1 bóng đèn');
    expect(within(vung).queryByLabelText('Số lượng bóng đèn')).toBeNull();
    fireEvent.click(chu());
    expect(dangTich(oTich(vung, 'bóng đèn'))).toBe(true);
    fireEvent.click(nut(vung, 'Thêm 1 bóng đèn'));
    expect((within(vung).getByLabelText('Số lượng bóng đèn') as HTMLInputElement).value).toBe('2');
    nut(vung, 'Lưu 1 món và xong');
  });

  it('không lặp lại toà, phòng, ngày, người làm: đầu màn «Đã hoàn thành» đã có', async () => {
    coPhieu();
    const { vung } = await mo();
    expect(vung.textContent).not.toMatch(/Toà 12AB|Người Hai|31\/12\/2026|người làm/i);
  });

  it('món lấy từ kho: nói còn bao nhiêu, thiếu thì báo sẽ âm; số lẻ gõ dấu phẩy hay dấu chấm đều nhận', async () => {
    mayChu.viec = [viec({ title: 'thay bóng đèn nhà vệ sinh' })];
    const { vung } = await mo();
    expect(vung.textContent).toMatch(/kho còn 3/i);
    expect(vung.textContent).not.toMatch(/sẽ âm/i);
    go(vung, 'Số lượng bóng đèn', '5');
    expect(vung.textContent).toMatch(/sẽ âm 2/i);
    go(vung, 'Số lượng bóng đèn', '0,5');
    expect(vung.textContent).not.toMatch(/sẽ âm/i);
    fireEvent.click(nut(vung, 'Lưu 1 món và xong'));
    await waitFor(() => expect(xong).toHaveBeenCalledOnce());
    expect(mayChu.goi.viec[0]).toMatchObject({ lines: [{ material_id: 'bong-den', quantity: 0.5 }], receive: [] });
  });

  it('kho hết sạch vẫn lưu được, chỉ cảnh báo', async () => {
    mayChu.viec = [viec({ title: 'sửa thay acquy cửa vân tay' })];
    const { vung } = await mo();
    expect(vung.textContent).toMatch(/kho còn 0, sẽ âm 1/i);
    fireEvent.click(nut(vung, 'Lưu 1 món và xong'));
    await waitFor(() => expect(mayChu.goi.viec).toHaveLength(1));
  });

  it.each(['0', '-1', ''])('số lượng «%s»: báo ngay ở hàng đó và không gửi', async chu => {
    mayChu.viec = [viec({ title: 'thay bóng đèn nhà vệ sinh' })];
    const { vung } = await mo();
    go(vung, 'Số lượng bóng đèn', chu);
    fireEvent.click(nut(vung, /^Lưu 1 món/));
    expect(within(vung).getByText(/số lượng/i)).toBeTruthy();
    await act(async () => { await Promise.resolve(); });
    expect(mayChu.goi.viec).toEqual([]);
    expect(xong).not.toHaveBeenCalled();
  });

  it('không có gợi ý vẫn thêm được món từ kho; chọn trùng thì không thêm hàng', async () => {
    mayChu.viec = [viec({ title: 'thông cống nhà tắm' })];
    const { vung } = await mo();
    nut(vung, 'Không dùng vật tư');
    fireEvent.click(nut(vung, 'Thêm món'));
    chonVatTu(vung, 'dây điện');
    expect(dangTich(oTich(vung, 'dây điện'))).toBe(true);
    nut(vung, 'Bỏ dây điện');
    fireEvent.click(nut(vung, 'Thêm món'));
    chonVatTu(vung, 'dây điện');
    expect(within(vung).getAllByRole('checkbox', { name: 'dây điện' })).toHaveLength(1);
    fireEvent.click(nut(vung, 'Thêm món'));
    chonVatTu(vung, 'băng keo lụa');
    fireEvent.click(nut(vung, 'Bỏ băng keo lụa'));
    expect(within(vung).queryByRole('checkbox', { name: 'băng keo lụa' })).toBeNull();
    go(vung, 'Số lượng dây điện', '12.5');
    fireEvent.click(nut(vung, 'Lưu 1 món và xong'));
    await waitFor(() => expect(mayChu.goi.viec).toHaveLength(1));
    expect(mayChu.goi.viec[0]).toMatchObject({ lines: [{ material_id: 'day-dien', quantity: 12.5 }], receive: [] });
  });

  it('chọn đúng món đang có hàng chưa tích thì tích hàng đó', async () => {
    mayChu.viec = [viec({ title: 'thay bóng đèn nhà vệ sinh' })];
    const { vung } = await mo();
    fireEvent.click(oTich(vung, 'bóng đèn'));
    fireEvent.click(nut(vung, 'Thêm món'));
    chonVatTu(vung, 'bóng đèn');
    expect(within(vung).getAllByRole('checkbox', { name: 'bóng đèn' }).map(dangTich)).toEqual([true]);
  });

  it('phiếu chi còn mơ hồ: có hàng «cần kiểm trước», mở được bảng nhập kho, không khoá các món khác', async () => {
    coPhieu({ name: 'mua vòi nước bồn rửa' }, { title: 'thay bóng đèn nhà vệ sinh' });
    const { vung } = await mo();
    expect(vung.textContent).toMatch(/Phiếu PC-1 cần kiểm trước/);
    expect((nut(vung, 'Lưu 1 món và xong') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(nut(vung, 'Kiểm tra'));
    const bang = await screen.findByRole('dialog', { name: 'Nhập kho' });
    expect(bang.textContent).toContain('Đang mở pc-1');
  });

  it('kiểm phiếu xong thì hàng nhắc biến mất, lựa chọn đang sửa vẫn giữ', async () => {
    coPhieu({ name: 'mua vòi nước bồn rửa' }, { title: 'thay bóng đèn nhà vệ sinh' });
    const { vung, queryClient } = await mo();
    go(vung, 'Số lượng bóng đèn', '2');
    fireEvent.click(nut(vung, 'Kiểm tra'));
    const bang = await screen.findByRole('dialog', { name: 'Nhập kho' });
    mayChu.viec = [viec({ title: 'thay bóng đèn nhà vệ sinh', voucher_ids: [] })];
    fireEvent.click(within(bang).getByRole('button', { name: 'Xong bảng giả' }));
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['material-flow'] }); });
    await waitFor(() => expect(screen.getByRole('region', { name: 'Vật tư đã dùng' }).textContent).not.toMatch(/cần kiểm trước/));
    const sau = screen.getByRole('region', { name: 'Vật tư đã dùng' });
    expect((within(sau).getByLabelText('Số lượng bóng đèn') as HTMLInputElement).value).toBe('2');
  });

  it('dữ liệu nền tải lại không đặt lại hàng đang sửa', async () => {
    mayChu.viec = [viec({ title: 'thay bóng đèn nhà vệ sinh' })];
    const { vung, queryClient } = await mo();
    fireEvent.click(nut(vung, 'Thêm món'));
    chonVatTu(vung, 'dây điện');
    go(vung, 'Số lượng dây điện', '3');
    fireEvent.click(oTich(vung, 'bóng đèn'));
    mayChu.danhMuc = duLieu({ job_history: [{ title: 'thay bóng đèn', type_id: 'loai-sua', used_on: '2026-12-01', items: [{ material_id: 'bong-den', quantity: 2 }] }] });
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['material-flow'] }); });
    const sau = screen.getByRole('region', { name: 'Vật tư đã dùng' });
    expect(dangTich(oTich(sau, 'bóng đèn'))).toBe(false);
    expect((within(sau).getByLabelText('Số lượng dây điện') as HTMLInputElement).value).toBe('3');
    nut(sau, 'Lưu 1 món và xong');
  });

  it('đổi sang việc khác thì làm lại từ đầu', async () => {
    mayChu.viec = [viec({ title: 'thay bóng đèn nhà vệ sinh' }), viec({ id: 'cv-2', code: 'CV-2', title: 'sửa thay T cầu rỉ nước' })];
    const { vung, doi } = await mo();
    go(vung, 'Số lượng bóng đèn', '7');
    doi(man('cv-2'));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Vật tư đã dùng' })).getByRole('checkbox', { name: 'T cầu' })).toBeTruthy());
    const sau = screen.getByRole('region', { name: 'Vật tư đã dùng' });
    expect(within(sau).queryByRole('checkbox', { name: 'bóng đèn' })).toBeNull();
    fireEvent.click(nut(sau, 'Lưu 1 món và xong'));
    await waitFor(() => expect(mayChu.goi.viec).toHaveLength(1));
    expect(mayChu.goi.viec[0]).toMatchObject({ job_id: 'cv-2', lines: [{ material_id: 't-cau', quantity: 1 }] });
  });

  it('bấm đúp chỉ gửi một lần; đang lưu thì khoá và báo bận', async () => {
    coPhieu();
    const { vung } = await mo();
    const tha = giuCuaGhi();
    const luu = nut(vung, 'Lưu 1 món và xong');
    fireEvent.click(luu);
    fireEvent.click(luu);
    await waitFor(() => expect(ban).toHaveBeenLastCalledWith(true));
    expect(mayChu.goi.viec).toHaveLength(1);
    expect((nut(vung, 'Để sau') as HTMLButtonElement).disabled).toBe(true);
    expect(xong).not.toHaveBeenCalled();
    await act(async () => { tha(); await Promise.resolve(); });
    await waitFor(() => expect(xong).toHaveBeenCalledOnce());
    expect(ban).toHaveBeenLastCalledWith(false);
    expect(mayChu.goi.viec).toHaveLength(1);
  });

  it('lưu lỗi: hiện câu lỗi, giữ lựa chọn; bấm lại giữ mã, đổi nội dung phiếu thì mã mới', async () => {
    coPhieu({ name: 'mua T Cầu + băng keo lụa' }, { title: 'sửa T cầu rỉ nước' });
    mayChu.loiGhi = ['Kho đang bận, thử lại sau.', 'Kho đang bận, thử lại sau.'];
    const { vung } = await mo();
    if (!dangTich(oTich(vung, 'băng keo lụa'))) fireEvent.click(oTich(vung, 'băng keo lụa'));
    fireEvent.click(nut(vung, 'Lưu 2 món và xong'));
    expect((await within(vung).findByRole('alert')).textContent).toContain('Kho đang bận, thử lại sau.');
    expect(xong).not.toHaveBeenCalled();
    expect(dangTich(oTich(vung, 'T cầu'))).toBe(true);
    await waitFor(() => expect((nut(vung, 'Lưu 2 món và xong') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(nut(vung, 'Lưu 2 món và xong'));
    await waitFor(() => expect(mayChu.goi.viec).toHaveLength(2));
    await waitFor(() => expect((nut(vung, 'Lưu 2 món và xong') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(oTich(vung, 'băng keo lụa'));
    fireEvent.click(nut(vung, 'Lưu 1 món và xong'));
    await waitFor(() => expect(xong).toHaveBeenCalledOnce());
    const ma = mayChu.goi.viec.map(g => g.receive[0]?.request_id);
    expect(ma[0]).toBeTruthy();
    expect(ma[1]).toBe(ma[0]);
    expect(ma[2]).toBeTruthy();
    expect(ma[2]).not.toBe(ma[0]);
  });

  it('việc đã ghi vật tư: liệt kê, «Xong» là nút chính, «Sửa» mở hộp sẵn có', async () => {
    mayChu.viec = [viec({ used: [{ material_id: 'xa-chen', material_name: XA_CHEN, unit: 'cái', quantity: 1 }] })];
    const { vung, container } = await mo();
    expect(vung.textContent).toMatch(/bộ xả bồn rửa chén\s*×\s*1/);
    expect(within(container).getAllByRole('button', { name: 'Xong' })).toHaveLength(1);
    khongCo(container, 'Không dùng vật tư');
    fireEvent.click(nut(container, 'Sửa'));
    expect(await screen.findByText('Hộp vật tư cũ')).toBeTruthy();
  });

  describe('giữ nguyên cách cũ', () => {
    const nhuCu = async () => {
      const { container } = hien(man());
      const suaVatTu = await within(container).findByRole('button', { name: 'Thêm / sửa vật tư' });
      nut(container, 'Xong');
      khongCo(container, 'Để sau');
      expect(screen.queryByRole('region', { name: 'Vật tư đã dùng' })).toBeNull();
      fireEvent.click(suaVatTu);
      expect(await screen.findByText('Hộp vật tư cũ')).toBeTruthy();
      expect(screen.getByRole('dialog', { name: 'Vật tư công việc' })).toBeTruthy();
    };
    it('loại việc không theo dõi', async () => { mayChu.viec = [viec({ eligible: false })]; await nhuCu(); });
    it('không có quyền ghi kho', async () => { coPhieu(); mayChu.quyen = { ...mayChu.quyen, canCreate: false }; await nhuCu(); });
    it('không đọc được việc', async () => { coPhieu(); mayChu.loiDoc = Array(6).fill('Mất mạng.'); await nhuCu(); });
    it('không đọc được danh mục', async () => { coPhieu(); mayChu.loiDanhMuc = Array(6).fill('Mất mạng.'); await nhuCu(); });
    it('máy chủ không trả việc này', async () => { mayChu.viec = []; await nhuCu(); });
  });
});

describe('phần việc trong tab «Cần ghi»', () => {
  const moPhieu = vi.fn();
  beforeEach(() => moPhieu.mockReset());

  function Khung({ coDanhMuc = true }: { coDanhMuc?: boolean }) {
    const inbox = useMaterialFlowInbox();
    const match = useMaterialMatchData({ enabled: coDanhMuc });
    if (!inbox.data || (coDanhMuc && !match.data)) return <p>chờ</p>;
    return <div data-testid="khung"><MaterialJobsToAnswer inbox={inbox.data} matchData={match.data} onOpenVoucher={moPhieu} /></div>;
  }
  const mo = async (coDanhMuc = true) => {
    const ket = hien(<Khung coDanhMuc={coDanhMuc} />);
    return { ...ket, khung: await screen.findByTestId('khung') };
  };
  const hang = (chu: string): HTMLElement => {
    const thay = screen.getAllByRole('listitem').find(x => x.textContent?.includes(chu));
    if (!thay) throw new Error(`không có hàng «${chu}»`);
    return thay;
  };
  const boViec = () => {
    mayChu.phieu = [phieu()];
    mayChu.viec = [
      viec({ voucher_ids: ['pc-1'], completed_at: '2026-12-30T18:30:00Z' }),
      viec({ id: 'cv-2', code: 'CV-2', title: 'thông cống nhà tắm', room_name: 'G04' }),
      viec({ id: 'cv-3', code: 'CV-3', title: 'sửa decor phòng', room_name: 'G05' }),
    ];
  };

  it('mỗi việc một hàng gọn: tên, nơi, ngày xong theo giờ Việt Nam, người làm, món gợi ý', async () => {
    boViec();
    await mo();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    const mot = hang('bộ xả bồn rửa chén bị rỉ nước');
    for (const chu of [/Toà 12AB/, /G03/, /xong 31\/12/, /Người Hai/, /bộ xả bồn rửa chén ×\s?1/]) expect(mot.textContent).toMatch(chu);
    nut(mot, 'Lưu 1 món');
    nut(mot, 'Không dùng vật tư');
    const hai = hang('thông cống');
    expect(hai.textContent).toMatch(/Chưa có gợi ý/);
    nut(hai, 'Không dùng vật tư');
    khongCo(hai, /^Lưu/);
  });

  it('lưu ngay tại hàng: nhập phiếu chi, ghi cho việc, hàng biến mất', async () => {
    boViec();
    await mo();
    fireEvent.click(nut(hang('bộ xả bồn rửa chén bị rỉ nước'), 'Lưu 1 món'));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
    expect(mayChu.goi.viec).toEqual([expect.objectContaining({ job_id: 'cv-1', lines: [{ material_id: 'xa-chen', quantity: 1 }] })]);
    expect(mayChu.goi.viec[0]?.receive).toHaveLength(1);
    expect(thongBao()).toEqual(['Đã ghi 1 món cho việc này']);
  });

  it('bấm đúp ở hàng chỉ gửi một lần', async () => {
    boViec();
    await mo();
    const tha = giuCuaGhi();
    const luu = nut(hang('bộ xả bồn rửa chén bị rỉ nước'), 'Lưu 1 món');
    fireEvent.click(luu);
    fireEvent.click(luu);
    await act(async () => { tha(); await Promise.resolve(); });
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
    expect(mayChu.goi.viec).toHaveLength(1);
  });

  it('«Không dùng vật tư» chỉ đánh dấu đúng việc đó', async () => {
    boViec();
    await mo();
    fireEvent.click(nut(hang('thông cống'), 'Không dùng vật tư'));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
    expect(mayChu.goi.quyet).toEqual([expect.objectContaining({ job_ids: ['cv-2'], state: 'SKIP' })]);
  });

  it('«Chọn món» mở rộng tại chỗ, thêm món rồi lưu; có «Thu gọn», không có «Để sau»', async () => {
    boViec();
    await mo();
    fireEvent.click(nut(hang('thông cống'), 'Chọn món'));
    const khoi = hang('thông cống');
    nut(khoi, 'Thu gọn');
    khongCo(khoi, 'Để sau');
    fireEvent.click(nut(khoi, 'Thêm món'));
    chonVatTu(khoi, 'dây điện');
    fireEvent.click(nut(hang('thông cống'), /^Lưu 1 món/));
    await waitFor(() => expect(mayChu.goi.viec).toHaveLength(1));
    expect(mayChu.goi.viec[0]).toMatchObject({ job_id: 'cv-2', lines: [{ material_id: 'day-dien', quantity: 1 }], receive: [] });
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
  });

  it('lỗi lưu hiện ngay ở hàng đó, việc vẫn còn', async () => {
    boViec();
    mayChu.loiGhi = ['Kho đang bận, thử lại sau.'];
    await mo();
    fireEvent.click(nut(hang('bộ xả bồn rửa chén bị rỉ nước'), 'Lưu 1 món'));
    expect((await within(hang('bộ xả bồn rửa chén bị rỉ nước')).findByRole('alert')).textContent).toContain('Kho đang bận');
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('phiếu chi cần kiểm thì mở được bảng nhập kho', async () => {
    mayChu.phieu = [phieu({ name: 'mua vòi nước bồn rửa' })];
    mayChu.viec = [viec({ title: 'thông cống nhà tắm', voucher_ids: ['pc-1'] })];
    await mo();
    if (!within(hang('thông cống')).queryByRole('button', { name: 'Kiểm tra' })) fireEvent.click(nut(hang('thông cống'), 'Chọn món'));
    expect(hang('thông cống').textContent).toMatch(/Phiếu PC-1 cần kiểm trước/);
    fireEvent.click(nut(hang('thông cống'), 'Kiểm tra'));
    expect(moPhieu).toHaveBeenCalledWith('pc-1');
  });

  it('đánh dấu hàng loạt: hỏi lại một lần, chỉ gồm việc không có món tích sẵn', async () => {
    boViec();
    const { khung } = await mo();
    fireEvent.click(nut(khung, 'Đánh dấu 2 việc không có gợi ý là không dùng vật tư'));
    const hop = await screen.findByRole('alertdialog');
    expect(mayChu.goi.quyet).toEqual([]);
    const dongY = within(hop).getAllByRole('button').filter(n => !/hu[ỷy]|hủy|đóng|quay lại|để sau|thôi/i.test(n.textContent ?? ''));
    expect(dongY).toHaveLength(1);
    fireEvent.click(dongY[0] as HTMLElement);
    await waitFor(() => expect(mayChu.goi.quyet).toHaveLength(1));
    expect(mayChu.goi.quyet[0]?.state).toBe('SKIP');
    expect([...(mayChu.goi.quyet[0]?.job_ids ?? [])].sort()).toEqual(['cv-2', 'cv-3']);
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
  });

  it('chỉ một việc không có gợi ý thì không cần nút hàng loạt', async () => {
    boViec();
    mayChu.viec = mayChu.viec.slice(0, 2);
    const { khung } = await mo();
    khongCo(khung, /^Đánh dấu/);
  });

  it('danh mục chưa tới vẫn trả lời «Không dùng vật tư» được', async () => {
    mayChu.viec = [viec({ title: 'thông cống nhà tắm' })];
    await mo(false);
    fireEvent.click(nut(hang('thông cống'), 'Không dùng vật tư'));
    await waitFor(() => expect(mayChu.goi.quyet).toEqual([expect.objectContaining({ job_ids: ['cv-1'], state: 'SKIP' })]));
  });

  it('danh mục chưa tới thì chưa biết việc nào có gợi ý: không cho đánh dấu hàng loạt, không nói «Chưa có gợi ý»', async () => {
    boViec();
    const { khung } = await mo(false);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    khongCo(khung, /^Đánh dấu/);
    expect(khung.textContent).not.toMatch(/Chưa có gợi ý/);
  });

  it('«Không dùng vật tư» hỏng thì báo ngay ở hàng đó, không báo ở cuối danh sách', async () => {
    boViec();
    mayChu.loiGhi = ['Kho đang bận, thử lại sau.'];
    await mo();
    fireEvent.click(nut(hang('thông cống'), 'Không dùng vật tư'));
    expect((await within(hang('thông cống')).findByRole('alert')).textContent).toContain('Kho đang bận');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('mở rộng một việc thì đầu khối vẫn cho biết là việc nào, ở đâu', async () => {
    boViec();
    await mo();
    fireEvent.click(nut(hang('thông cống'), 'Chọn món'));
    expect(hang('thông cống').textContent).toMatch(/G04/);
    expect(within(hang('thông cống')).getAllByText('thông cống nhà tắm')).toHaveLength(1);
  });

  it('không còn việc nào thì không hiện gì', async () => {
    const { khung } = await mo();
    expect(khung.childElementCount).toBe(0);
  });
});

describe('chip ở Hôm nay', () => {
  const chip = async () => {
    hien(<MaterialFlowChip />);
    return screen.findByRole('link', { name: /Kho:/ });
  };
  const khongHien = async () => {
    const { container } = hien(<MaterialFlowChip />);
    await act(async () => { await new Promise(xong => { setTimeout(xong, 30); }); });
    expect(container.childElementCount).toBe(0);
  };

  it('đếm phiếu mới và phiếu có vấn đề, không đếm phiếu đang chờ hàng', async () => {
    mayChu.phieu = [phieu(), phieu({ id: 'pc-2', review: quyetDinh({ state: 'WAITING' }) }), phieu({ id: 'pc-3', issue: 'CANCELLED' })];
    mayChu.viec = [viec()];
    const lienKet = await chip();
    expect(lienKet.textContent).toMatch(/Kho: 2 phiếu, 1 việc cần ghi/);
    expect(lienKet.getAttribute('href')).toBe('/materials/inbox');
    expect(mayChu.goi.doc).toEqual([{ limit: 0 }]);
  });

  it('phần nào không có thì bỏ phần đó', async () => {
    mayChu.viec = [viec()];
    expect((await chip()).textContent).toMatch(/Kho: 1 việc cần ghi/);
    cleanup();
    datLaiMayChu();
    mayChu.phieu = [phieu()];
    expect((await chip()).textContent).toMatch(/Kho: 1 phiếu cần ghi/);
  });

  it('không có gì cần ghi, chỉ có phiếu chờ hàng, hoặc không có quyền thì ẩn', async () => {
    await khongHien();
    cleanup();
    mayChu.phieu = [phieu({ review: quyetDinh({ state: 'WAITING' }) })];
    await khongHien();
    cleanup();
    mayChu.phieu = [phieu()];
    mayChu.quyen = { ...mayChu.quyen, canView: false, canCreate: false };
    mayChu.goi.doc = [];
    await khongHien();
    expect(mayChu.goi.doc).toEqual([]);
  });
});
