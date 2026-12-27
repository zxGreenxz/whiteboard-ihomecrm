import { describe, expect, it } from 'vitest';
import type { Resolver } from 'react-hook-form';
import { docDanhSachNut, type TrangThaiPhieu } from '../hopDong';
import { boLoiOKhoa, cauKhoaSua, chiOSuaDuoc, doiPhanTien, lyDoChuaSua, nutSuaDaVaoSo, type PhanTien } from '../suaPhieu';

const nut = (state: TrangThaiPhieu, edit?: unknown) => docDanhSachNut([
  { voucherId: 'v1', state, pay: { allowed: false }, undo: { allowed: true }, cancel: { allowed: true }, edit },
]).v1;

describe('nút Sửa của phiếu đã vào sổ', () => {
  it.each(['DA_CHI', 'DA_THU'] as const)('%s: sáng, hoặc mờ kèm lý do của máy chủ', state => {
    expect(nutSuaDaVaoSo(nut(state, { allowed: true }))).toEqual({ show: true, title: 'Sửa phiếu' });
    const chan = nut(state, { allowed: false, reason: 'Chỉ người giữ sổ mới sửa được.' });
    expect(nutSuaDaVaoSo(chan)).toEqual({ show: true, title: 'Sửa: Chỉ người giữ sổ mới sửa được.', disabled: true });
    expect(lyDoChuaSua(chan)).toBe('Chỉ người giữ sổ mới sửa được.');
    expect(lyDoChuaSua(nut(state, { allowed: false }))).toBe('Chưa sửa được phiếu này.');
  });
  it.each(['CHUA_CHI', 'CHO_THU', 'DA_HUY', 'GHI_NHAN'] as const)('%s: không phải việc của nút này', state => {
    const co = nut(state, { allowed: false, reason: 'x' });
    expect(nutSuaDaVaoSo(co).show).toBe(false);
    expect(lyDoChuaSua(co)).toBeNull();
  });
  it('máy chủ chưa trả lời hoặc chưa có cửa Sửa: không bày nút, không bịa lý do', () => {
    for (const chua of [undefined, nut('DA_CHI')]) {
      expect(nutSuaDaVaoSo(chua).show).toBe(false);
      expect(lyDoChuaSua(chua)).toBeNull();
    }
  });
});

it('dòng «Khoá …»: gộp các ô cùng lý do, giữ thứ tự ô trên biểu mẫu', () => {
  const luong = 'Số tiền theo bảng lương. Muốn đổi thì huỷ rồi trả lại lương.';
  expect(cauKhoaSua({ items: luong, amount: luong, place: 'Tháng 11 đã chốt lợi nhuận.' })).toEqual([
    `Khoá số tiền, hạng mục: ${luong}`, 'Khoá toà, phòng: Tháng 11 đã chốt lợi nhuận.',
  ]);
  expect(cauKhoaSua({})).toEqual([]);
});

it('đổi phần tiền: số tiền, sổ, ngày; ô trống và null là một, không so lẻ dưới một xu', () => {
  const goc: PhanTien = { tong: 500_000, so: 'a1', ngay: '2026-12-20' };
  expect(doiPhanTien(goc, { ...goc })).toBe(false);
  expect(doiPhanTien({ ...goc, tong: 0.3 }, { ...goc, tong: 0.1 + 0.2 })).toBe(false);
  expect(doiPhanTien({ ...goc, so: null }, { ...goc, so: '' })).toBe(false);
  for (const doi of [{ tong: 500_001 }, { so: 'a2' }, { ngay: '2026-12-21' }]) expect(doiPhanTien(goc, { ...goc, ...doi })).toBe(true);
});

it('chỉ gửi ô máy chủ nhận: bỏ khách, hợp đồng, Thu/Chi, KQKD do biểu mẫu tự đổi theo toà', () => {
  expect(chiOSuaDuoc({ building_id: 'b2', room_id: null, tenant_id: null, contract_id: null, type: 'INCOME', business_result_accounting: true }))
    .toEqual({ building_id: 'b2', room_id: null });
});

describe('boLoiOKhoa', () => {
  interface O { name: string; building_id: string; contract_id: string }
  const values: O = { name: '', building_id: '', contract_id: '' };
  const loi = (o: (keyof O)[]): Resolver<O> => async () => ({ values: {}, errors: Object.fromEntries(o.map(ten => [ten, { type: 'x', message: ten }])) });
  const options = { fields: {}, shouldUseNativeValidation: false };
  const chay = (o: (keyof O)[], khoa: string[]) => boLoiOKhoa(loi(o), nhom => khoa.includes(nhom))(values, undefined, options);
  it('phiếu cũ thiếu toà mà ô toà đang khoá: vẫn lưu được phần đang mở', async () => {
    await expect(chay(['building_id', 'contract_id'], ['place'])).resolves.toEqual({ values, errors: {} });
  });
  it('lỗi ở ô đang mở vẫn chặn, chỉ còn lỗi của ô đó', async () => {
    const ketQua = await chay(['building_id', 'name'], ['place']);
    expect(Object.keys(ketQua.errors)).toEqual(['name']);
    expect(ketQua.values).toEqual({});
  });
});
