// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { phieu, quyetDinh, viec } from '@/lib/materials/__tests__/mauKhoVatTu';
import { suggestJobMaterials } from '@/lib/materials/jobSuggest';
import type { FlowJob, FlowVoucher, MaterialFlowInbox } from '@/types/materialFlow';
import MaterialJobsToAnswer from '../MaterialJobsToAnswer';
import { useJobMaterialsAnswer } from '../useJobMaterialsAnswer';
import { chonVatTu, datLaiMayChu, giuCuaGhi, go, hien, mayChu } from './mayChuKhoGia';
import { nut } from './doHinhKho';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);
vi.mock('../MaterialSearchPicker', async () => ({ default: (await import('./mayChuKhoGia')).BoChonGia }));
vi.mock('@/lib/materials/jobSuggest', { spy: true });
vi.mock('../useJobMaterialsAnswer', { spy: true });

const khongGoiY = (id: string) => viec({ id, title: `thông cống ${id}` });
const tenNhom = 'Việc đã xong chưa ghi vật tư';
const moPhieu = vi.fn();

function danhSach(jobs: FlowJob[], vouchers: FlowVoucher[] = [], tong = jobs.length): MaterialFlowInbox {
  return {
    jobs, vouchers, settings: mayChu.caiDat,
    counts: { voucher_new: vouchers.length, voucher_waiting: 0, voucher_issue: 0, jobs: tong },
  };
}

function khung(inbox: MaterialFlowInbox, dangTai = false) {
  return <MaterialJobsToAnswer inbox={inbox} matchData={dangTai ? undefined : mayChu.danhMuc} onOpenVoucher={moPhieu} />;
}

function mo(jobs: FlowJob[], vouchers: FlowVoucher[] = []) {
  mayChu.viec = structuredClone(jobs);
  mayChu.phieu = structuredClone(vouchers);
  return hien(khung(danhSach(jobs, vouchers)));
}

function xacNhanNhom() {
  fireEvent.click(nut(document.body, /^Đánh dấu 2 việc/));
  const hop = screen.getByRole('alertdialog');
  expect(mayChu.goi.quyet).toHaveLength(0);
  fireEvent.click(nut(hop, 'Xác nhận'));
}

beforeEach(() => {
  datLaiMayChu();
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('MaterialJobsToAnswer', () => {
  it('chỉ xem vẫn thấy tên, nơi, ngày và món gợi ý, không có nút ghi hay kiểm tra', () => {
    const mot = viec({ voucher_ids: ['pc-1'] });
    const hai = viec({ ...khongGoiY('cv-2'), voucher_ids: ['pc-2'] });
    const phieuMo = phieu({ id: 'pc-2', code: 'PC-2', name: 'mua vòi nước bồn rửa' });
    const inbox = danhSach([mot, hai, khongGoiY('cv-3'), khongGoiY('cv-4')], [phieu(), phieuMo]);
    hien(<MaterialJobsToAnswer inbox={inbox} matchData={mayChu.danhMuc} onOpenVoucher={moPhieu} canCreate={false} />);
    const hang = screen.getAllByRole('listitem');
    expect(hang).toHaveLength(4);
    for (const chu of [mot.title, 'Toà 12AB', 'G03', 'xong 31/12/2026', 'bộ xả bồn rửa chén ×1']) {
      expect(hang[0].textContent).toContain(chu);
    }
    expect(hang[1].textContent).toContain('Phiếu PC-2 cần kiểm trước');
    expect(screen.queryAllByRole('button').map(n => n.textContent)).toEqual([]);
  });

  it('chuyển sang chỉ xem khi đang chọn món vẫn thấy cả gợi ý chưa tích', () => {
    const job = viec({
      voucher_ids: ['pc-1'],
      place_used: [{
        material_id: 'xa-chen', material_name: 'bộ xả bồn rửa chén', unit: 'cái', quantity: 1, usage_date: '2026-12-30', voucher_code: null,
      }],
    });
    const inbox = danhSach([job], [phieu()]);
    const { doi } = hien(khung(inbox));
    fireEvent.click(nut(document.body, 'Chọn món'));
    expect(screen.getByRole('checkbox', { name: 'bộ xả bồn rửa chén' }).getAttribute('aria-checked')).toBe('false');
    doi(<MaterialJobsToAnswer inbox={inbox} matchData={mayChu.danhMuc} onOpenVoucher={moPhieu} canCreate={false} />);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByRole('listitem').textContent).toContain('bộ xả bồn rửa chén ×1');
  });

  it('đánh dấu hàng loạt loại việc có phiếu cần kiểm và việc đã bỏ tích món từ phiếu', async () => {
    const canKiem = viec({ ...khongGoiY('cv-1'), voucher_ids: ['pc-1'] });
    const coMon = viec({ id: 'cv-2', voucher_ids: ['pc-2'] });
    mo([canKiem, coMon, khongGoiY('cv-3'), khongGoiY('cv-4')], [
      phieu({ name: 'mua vòi nước bồn rửa' }), phieu({ id: 'pc-2', code: 'PC-2' }),
    ]);
    const [mot, hai] = screen.getAllByRole('listitem');
    expect(nut(mot, 'Kiểm tra')).toBeTruthy();
    fireEvent.click(nut(hai, 'Chọn món'));
    fireEvent.click(within(hai).getByRole('checkbox', { name: 'bộ xả bồn rửa chén' }));
    fireEvent.click(nut(hai, 'Thu gọn'));
    expect(within(hai).queryByRole('button', { name: /^Lưu/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^Đánh dấu/ }).textContent).toContain('Đánh dấu 2 việc');
    xacNhanNhom();
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
    expect(mayChu.goi.quyet).toEqual([{ job_ids: ['cv-3', 'cv-4'], state: 'SKIP' }]);
    expect(screen.getAllByRole('listitem')).toEqual([mot, hai]);
  });

  it('đếm tổng và số đang hiện sau lưu, tải lại, đánh dấu nhóm và hoàn tác', async () => {
    const jobs = [viec({ voucher_ids: ['pc-1'] }), khongGoiY('cv-2'), khongGoiY('cv-3')];
    mayChu.viec = structuredClone(jobs);
    mayChu.phieu = [phieu()];
    const { doi } = hien(khung(danhSach(jobs, [phieu()], 75)));
    const tieuDe = () => screen.getByRole('heading').textContent;
    expect(tieuDe()).toBe(`${tenNhom} · 75, đang hiện 3`);
    fireEvent.click(nut(document.body, 'Lưu 1 món'));
    await waitFor(() => expect(tieuDe()).toBe(`${tenNhom} · 74, đang hiện 2`));
    doi(khung(danhSach([...jobs.slice(1), viec({ id: 'cv-4', title: 'thay bóng đèn' })], [], 74)));
    expect(tieuDe()).toBe(`${tenNhom} · 74, đang hiện 3`);
    xacNhanNhom();
    await waitFor(() => expect(tieuDe()).toBe(`${tenNhom} · 72, đang hiện 1`));
    act(() => mayChu.thongBao.at(-1)?.nut?.onClick());
    await waitFor(() => expect(tieuDe()).toBe(`${tenNhom} · 74, đang hiện 3`));
  });

  it('đếm đúng việc cần ghi, mỗi việc một hàng, hết việc thì ẩn cả nhóm', () => {
    const jobs = [viec(), viec({ id: 'khac', eligible: false }), viec({ id: 'bo', review: quyetDinh({ state: 'SKIP' }) })];
    const { doi, container } = mo(jobs);
    expect(screen.getByRole('heading', { name: `${tenNhom} · 1` })).toBeTruthy();
    expect(screen.getByRole('listitem').parentElement?.tagName).toBe('UL');
    doi(khung(danhSach(jobs.slice(1)), true));
    expect(container.childElementCount).toBe(0);
  });

  it('nút cao 44 px, hai cột trên điện thoại, một hàng từ 768 px', () => {
    mo([viec({ voucher_ids: ['pc-1'] }), khongGoiY('cv-2')], [phieu()]);
    const [coMon, trong] = screen.getAllByRole('listitem');
    for (const hang of [coMon, trong]) {
      const chon = nut(hang, 'Chọn món');
      expect(chon.parentElement?.className).toContain('grid-cols-2');
      expect(chon.parentElement?.className).toContain('md:flex');
      for (const n of within(hang).getAllByRole('button')) expect(n.classList.contains('h-11')).toBe(true);
    }
    expect(nut(coMon, 'Lưu 1 món')).toBeTruthy();
    expect(nut(coMon, 'Không dùng vật tư').className).toContain('max-md:col-span-2');
    expect(nut(trong, 'Không dùng vật tư').className).toContain('bg-primary');
    expect(within(trong).getAllByRole('button')).toHaveLength(2);
  });

  it('giữ món thêm và số lẻ qua thu gọn, mở lại rồi lưu', async () => {
    mo([khongGoiY('cv-1')]);
    const hang = screen.getByRole('listitem');
    fireEvent.click(nut(hang, 'Chọn món'));
    fireEvent.click(nut(hang, 'Thêm món'));
    chonVatTu(hang, 'dây điện');
    go(hang, 'Số lượng dây điện', '1,5');
    fireEvent.click(nut(hang, 'Thu gọn'));
    expect(hang.textContent).toContain('dây điện ×1,5');
    fireEvent.click(nut(hang, 'Chọn món'));
    fireEvent.click(nut(hang, /^Lưu 1 món/));
    await waitFor(() => expect(screen.queryByRole('listitem')).toBeNull());
    expect(mayChu.goi.viec[0]?.lines).toEqual([{ material_id: 'day-dien', quantity: 1.5 }]);
  });

  it('đổi ngày đúng lúc nửa đêm Việt Nam', () => {
    mo([viec({ completed_at: '2026-12-31T16:59:59Z' }), viec({ id: 'cv-2', completed_at: '2026-12-31T17:00:00Z' })]);
    const [truoc, sau] = screen.getAllByRole('listitem');
    expect(truoc.textContent).toContain('xong 31/12/2026');
    expect(sau.textContent).toContain('xong 01/01/2027');
  });

  it('ẩn ngay khi ghi thành công và hiện lại khi hook báo đã hoàn tác', async () => {
    const { container } = mo([khongGoiY('cv-1')]);
    const hoanTac = vi.mocked(useJobMaterialsAnswer).mock.calls[0][0].onUndone;
    fireEvent.click(nut(container, 'Không dùng vật tư'));
    await waitFor(() => expect(container.childElementCount).toBe(0));
    expect(hoanTac).toBeTypeOf('function');
    act(() => hoanTac?.());
    expect(screen.getByRole('listitem').textContent).toContain('thông cống');
  });

  it('hiện việc cần ghi lại theo danh sách mới của máy chủ', async () => {
    const jobs = [khongGoiY('cv-1'), khongGoiY('cv-2')];
    const { doi } = mo(jobs);
    fireEvent.click(nut(screen.getAllByRole('listitem')[0], 'Không dùng vật tư'));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    doi(khung(danhSach(jobs.slice(1))));
    doi(khung(danhSach(structuredClone(jobs))));
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('kiểm tra đúng phiếu trong hàng, nút cao từ 40 px', () => {
    mo([viec({ title: 'thông cống', voucher_ids: ['pc-1'] })], [phieu({ name: 'mua vòi nước bồn rửa' })]);
    const hang = screen.getByRole('listitem');
    expect(hang.textContent).toContain('Phiếu PC-1 cần kiểm trước');
    const kiem = nut(hang, 'Kiểm tra');
    expect(kiem.className).toMatch(/\bh-1[012]\b/);
    fireEvent.click(kiem);
    expect(moPhieu).toHaveBeenCalledExactlyOnceWith('pc-1');
  });

  it('hỏi một lần, chỉ bỏ việc chưa chọn món và hoàn tác đúng nhóm một lần', async () => {
    mo([khongGoiY('cv-1'), khongGoiY('cv-2'), khongGoiY('cv-3')]);
    const hang = screen.getAllByRole('listitem')[0];
    fireEvent.click(nut(hang, 'Chọn món'));
    fireEvent.click(nut(hang, 'Thêm món'));
    chonVatTu(hang, 'dây điện');
    fireEvent.click(nut(hang, 'Thu gọn'));
    xacNhanNhom();
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    const job_ids = ['cv-2', 'cv-3'];
    expect(mayChu.goi.quyet).toEqual([{ job_ids, state: 'SKIP' }]);
    const nutHoan = mayChu.thongBao.at(-1)?.nut;
    expect(nutHoan?.label).toBe('Hoàn tác');
    const tha = giuCuaGhi();
    act(() => {
      nutHoan?.onClick();
      nutHoan?.onClick();
    });
    await waitFor(() => expect(mayChu.goi.quyet).toHaveLength(2));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    tha();
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(3));
    expect(mayChu.goi.quyet[1]).toEqual({ job_ids, state: null });
  });

  it('hoàn tác nhóm thất bại thì báo lỗi và không hiện lại việc đã bỏ', async () => {
    mo([khongGoiY('cv-1'), khongGoiY('cv-2')]);
    xacNhanNhom();
    await waitFor(() => expect(screen.queryByRole('listitem')).toBeNull());
    mayChu.loiGhi = ['Kho đang bận.'];
    act(() => {
      mayChu.thongBao.at(-1)?.nut?.onClick();
    });
    await waitFor(() => expect(mayChu.thongBao.at(-1)).toMatchObject({ loai: 'loi', chu: expect.stringContaining('Kho đang bận') }));
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  it('chỉ tính lại gợi ý của việc có dữ liệu đổi', () => {
    const mot = viec({ voucher_ids: ['pc-1'] });
    const hai = khongGoiY('cv-2');
    const pc = phieu();
    const { doi } = mo([mot, hai], [pc]);
    expect(suggestJobMaterials).toHaveBeenCalledTimes(2);
    doi(khung(danhSach([mot, hai], [pc, phieu({ id: 'pc-2' })])));
    expect(suggestJobMaterials).toHaveBeenCalledTimes(2);
    doi(khung(danhSach([mot, hai], [phieu({ total_amount: 90_000 })])));
    expect(suggestJobMaterials).toHaveBeenCalledTimes(3);
    expect(vi.mocked(suggestJobMaterials).mock.lastCall?.[0].id).toBe('cv-1');
  });
});
