import { describe, expect, it } from 'vitest';
import { EMPTY_INCOME_EXPENSE_FILTERS, type IncomeExpenseFilters } from '@/hooks/income-expenses/types';
import {
  CHON_TRANG_THAI, chuKhongKhop, chuanHoaBoLoc, chuanHoaTrangThai, locTheoTrangThai, phieuTongKhop, suaBoLoc, trangThaiDangLoc, trangThaiPhieuTong,
  type ChonTrangThai,
} from '../boLoc';
import type { DongPhieu, ThuChiNut } from '../hopDong';

const chi = (posting_status: string, approval_status = 'APPROVED'): DongPhieu => ({ type: 'EXPENSE', posting_mode: 'CASHBOOK', approval_status, posting_status });
const chuaChi = chi('UNPOSTED', 'UNAPPROVED'), daChi = chi('POSTED'), daHuy = chi('UNPOSTED', 'CANCELLED');
const daThu: DongPhieu = { ...daChi, type: 'INCOME' }, choThu: DongPhieu = { ...chuaChi, type: 'INCOME' };
const noiBo: DongPhieu = { type: 'EXPENSE', posting_mode: 'NON_CASH', approval_status: 'APPROVED', posting_status: 'NOT_APPLICABLE' };

it('danh sách lựa chọn: đúng thứ tự, không còn chữ «duyệt»', () => {
  expect(CHON_TRANG_THAI.map(item => item.label)).toEqual(['Tất cả', 'Chưa chi', 'Đã chi', 'Đã thu', 'Đã huỷ', 'Nội bộ', 'Có cảnh báo']);
});
it('mỗi lựa chọn ghi vào bộ lọc rồi đọc lại đúng chính nó', () => {
  for (const { value } of CHON_TRANG_THAI) expect(trangThaiDangLoc(locTheoTrangThai(value))).toBe(value);
  expect(trangThaiDangLoc({})).toBe('TAT_CA');
});

describe('bộ lọc và đường dẫn của bản web cũ', () => {
  const ca: [unknown, unknown, ChonTrangThai][] = [
    ['UNAPPROVED', 'PENDING', 'CHUA_CHI'], ['UNAPPROVED', undefined, 'CHUA_CHI'], ['APPROVED_UNPOSTED', null, 'CHUA_CHI'], ['REVERSED', 'CASH', 'CHUA_CHI'],
    ['ALL_ACTIVE', 'PENDING', 'CHUA_CHI'], ['CANCELLED', 'CASH', 'DA_HUY'], ['CANCELLED', 'PENDING', 'DA_HUY'],
    ['APPROVED', 'CASH', 'TAT_CA'], ['POSTED', null, 'TAT_CA'], ['ALL_ACTIVE', undefined, 'TAT_CA'], ['ALL_ACTIVE', null, 'TAT_CA'],
    ['ALL_ACTIVE', 'INTERNAL', 'NOI_BO'], [undefined, 'INTERNAL', 'NOI_BO'], ['LA', 'LA', 'TAT_CA'],
    ['CHUA_CHI', undefined, 'CHUA_CHI'], ['DA_CHI', 'INTERNAL', 'DA_CHI'], ['DA_THU', 'CASH', 'DA_THU'], ['DA_HUY', null, 'DA_HUY'], ['CANH_BAO', 'CASH', 'CANH_BAO'],
  ];
  it.each(ca)('%s + %s thành %s', (status, layer, mong) => { expect(trangThaiDangLoc(chuanHoaTrangThai(status, layer))).toBe(mong); });
  it('chỉ đổi hai ô trạng thái, giữ nguyên các ô còn lại', () => {
    const cu = { building_ids: ['b1'], type: 'EXPENSE', approval_status: 'UNAPPROVED', layer: 'PENDING' } as unknown as IncomeExpenseFilters;
    expect(chuanHoaBoLoc(cu)).toEqual({ building_ids: ['b1'], type: 'EXPENSE', approval_status: 'CHUA_CHI', layer: 'CASH' });
  });
});

describe('suaBoLoc: không để hai ô ngược nhau làm danh sách trống', () => {
  const goc: IncomeExpenseFilters = { building_ids: ['b1'], type: null, account_id: null, ...locTheoTrangThai('TAT_CA') };
  it('thay đổi không ngược thì giữ nguyên mọi ô khác', () => {
    expect(suaBoLoc(goc, { creator_id: 'u1' })).toEqual({ ...goc, creator_id: 'u1' });
    expect(suaBoLoc({ ...goc, type: 'EXPENSE' }, locTheoTrangThai('CHUA_CHI'))).toEqual({ ...goc, type: 'EXPENSE', approval_status: 'CHUA_CHI', layer: 'CASH' });
  });
  it('vừa chọn trạng thái: bỏ loại phiếu ngược chiều; Chưa chi thì bỏ cả sổ', () => {
    expect(suaBoLoc({ ...goc, type: 'INCOME', account_id: 'a1' }, locTheoTrangThai('CHUA_CHI'))).toMatchObject({ approval_status: 'CHUA_CHI', type: null, account_id: null });
    expect(suaBoLoc({ ...goc, type: 'INCOME', account_id: 'a1' }, locTheoTrangThai('DA_CHI'))).toMatchObject({ approval_status: 'DA_CHI', type: null, account_id: 'a1' });
    expect(suaBoLoc({ ...goc, type: 'EXPENSE', account_id: 'a1' }, locTheoTrangThai('DA_THU'))).toMatchObject({ approval_status: 'DA_THU', type: null, account_id: 'a1' });
  });
  it('vừa chọn loại phiếu hoặc sổ: trạng thái ngược về Tất cả, ô vừa chọn được giữ', () => {
    const dangChuaChi = suaBoLoc(goc, locTheoTrangThai('CHUA_CHI'));
    expect(suaBoLoc(dangChuaChi, { type: 'INCOME' })).toMatchObject({ approval_status: 'ALL_ACTIVE', layer: 'CASH', type: 'INCOME' });
    expect(suaBoLoc(dangChuaChi, { account_id: 'a1' })).toMatchObject({ approval_status: 'ALL_ACTIVE', account_id: 'a1' });
    expect(suaBoLoc(dangChuaChi, { type: 'EXPENSE' })).toMatchObject({ approval_status: 'CHUA_CHI', type: 'EXPENSE' });
  });
});

describe('chuKhongKhop: chữ của danh sách trống', () => {
  const rong = EMPTY_INCOME_EXPENSE_FILTERS;
  it('không tìm, không lọc thì đúng là chưa có phiếu', () => {
    expect(chuKhongKhop(rong, '')).toBeNull();
    expect(chuKhongKhop({ ...rong, building_ids: [] }, '   ')).toBeNull();
  });
  it('đang tìm hoặc đang lọc thì nói không khớp và chỉ chỗ của phiếu đã huỷ, phiếu nội bộ', () => {
    const mong = { tieuDe: 'Không thấy phiếu khớp', moTa: 'Phiếu đã huỷ và phiếu nội bộ nằm ở tab riêng: Đã huỷ, Nội bộ.' };
    expect(chuKhongKhop(rong, 'PC0001')).toEqual(mong);
    expect(chuKhongKhop({ ...rong, building_ids: ['b1'] }, '')).toEqual(mong);
    expect(chuKhongKhop({ ...rong, start_date: '2026-12-01' }, '')).toEqual(mong);
    expect(chuKhongKhop({ ...rong, ...locTheoTrangThai('CHUA_CHI') }, '')).toEqual(mong);
  });
  it('đang ở chính tab Đã huỷ hay Nội bộ thì không chỉ sang tab đó nữa', () => {
    for (const tab of ['DA_HUY', 'NOI_BO', 'CANH_BAO'] as const) {
      expect(chuKhongKhop({ ...rong, ...locTheoTrangThai(tab) }, 'x')).toEqual({ tieuDe: 'Không thấy phiếu khớp', moTa: 'Thử đổi chữ tìm hoặc bỏ bớt bộ lọc.' });
    }
  });
});

describe('phiếu tổng', () => {
  it('đã hỏi nút thì theo máy chủ: chi xong là Đã chi ngay', () => {
    const con = [{ ...chuaChi, id: 'a' }, { ...chuaChi, id: 'b' }];
    const nut = (state: ThuChiNut['state']) => ({ state }) as ThuChiNut;
    expect(trangThaiPhieuTong(con, { a: nut('DA_CHI'), b: nut('DA_CHI') })).toBe('DA_CHI');
    expect(trangThaiPhieuTong(con, { a: nut('DA_CHI') })).toBe('CHUA_CHI');
  });
  it('còn một phiếu con chưa chi thì cả phiếu tổng là Chưa chi; chỉ Đã huỷ khi mọi phiếu con đã huỷ', () => {
    expect(trangThaiPhieuTong([daChi, chuaChi, daHuy])).toBe('CHUA_CHI');
    expect(trangThaiPhieuTong([daChi, daHuy])).toBe('DA_CHI');
    expect(trangThaiPhieuTong([daThu, choThu])).toBe('CHO_THU');
    expect(trangThaiPhieuTong([daHuy, daHuy])).toBe('DA_HUY');
    expect(trangThaiPhieuTong([noiBo])).toBe('GHI_NHAN');
  });
  it('phiếu tổng chi dở có mặt ở cả Chưa chi lẫn Đã chi', () => {
    const dangDo = [daChi, chuaChi];
    const khop = (value: ChonTrangThai, con: DongPhieu[]) => phieuTongKhop(con, locTheoTrangThai(value));
    expect(CHON_TRANG_THAI.filter(item => khop(item.value, dangDo)).map(item => item.value)).toEqual(['TAT_CA', 'CHUA_CHI', 'DA_CHI']);
    expect(CHON_TRANG_THAI.filter(item => khop(item.value, [daHuy])).map(item => item.value)).toEqual(['DA_HUY']);
    expect(CHON_TRANG_THAI.filter(item => khop(item.value, [daChi, daHuy])).map(item => item.value)).toEqual(['TAT_CA', 'DA_CHI']);
    expect(khop('NOI_BO', [noiBo])).toBe(true);
    expect(phieuTongKhop([daHuy], {})).toBe(true);
  });
  it('Có cảnh báo: phiếu tổng có mặt khi một phiếu con có cảnh báo; chọn thì bỏ loại Phiếu thu, giữ khoảng ngày', () => {
    const loc = locTheoTrangThai('CANH_BAO');
    expect(phieuTongKhop([daChi, { ...daChi, co_canh_bao: true }], loc)).toBe(true);
    expect(phieuTongKhop([daChi, { ...daChi, co_canh_bao: false }], loc)).toBe(false);
    expect(suaBoLoc({ type: 'INCOME', start_date: '2026-12-01', end_date: '2026-12-31' }, loc))
      .toEqual({ type: null, start_date: '2026-12-01', end_date: '2026-12-31', approval_status: 'CANH_BAO', layer: 'CASH' });
  });
});
