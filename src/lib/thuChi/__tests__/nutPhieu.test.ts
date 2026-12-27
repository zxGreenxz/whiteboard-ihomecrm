import { describe, expect, it } from 'vitest';
import type { ThuChiNut } from '../hopDong';
import { cacNutTien, cauChuaBamDuoc, chonChiDuoc, soBatBuoc, themVaoLuotChi } from '../nutPhieu';

const co = { allowed: true, reason: null };
const nut = (state: ThuChiNut['state'], p: { pay?: Partial<ThuChiNut['pay']>; undo?: Partial<ThuChiNut['undo']>; cancel?: Partial<ThuChiNut['cancel']> } = {}): ThuChiNut => ({
  voucherId: 'v', state, warnings: [],
  pay: { ...co, lockedCashbookId: null, hasImage: false, ...p.pay },
  undo: { ...co, ...p.undo },
  cancel: { ...co, mode: 'THUONG', effects: [], ...p.cancel },
});
const hien = (n: ThuChiNut) => Object.entries(cacNutTien(n)).filter(([, v]) => v.hien).map(([k]) => k);

describe('nút theo trạng thái, không theo loại phiếu', () => {
  it.each([
    ['CHUA_CHI', ['chi', 'huy']],
    ['CHO_THU', ['chi', 'huy']],
    ['DA_CHI', ['hoanTac', 'huy']],
    ['DA_HUY', []],
    ['GHI_NHAN', ['huy']],
  ] as const)('%s', (state, mong) => expect(hien(nut(state))).toEqual(mong));

  it('phiếu Đã thu chỉ có Hoàn tác khi máy chủ nói làm được', () => {
    expect(hien(nut('DA_THU'))).toEqual(['hoanTac', 'huy']);
    expect(hien(nut('DA_THU', { undo: { allowed: false, reason: 'Phiếu thu sai thì Huỷ rồi lập lại.' } }))).toEqual(['huy']);
  });

  it('máy chủ chưa trả lời thì không bày nút nào', () => {
    expect(Object.values(cacNutTien(undefined)).every(n => !n.hien)).toBe(true);
  });

  it('không bấm được thì nút vẫn hiện, mờ, kèm nguyên câu của máy chủ', () => {
    expect(cacNutTien(nut('DA_CHI', { undo: { allowed: false, reason: 'Sổ quỹ đã chốt tới 30/11.' } })).hoanTac)
      .toEqual({ hien: true, duoc: false, lyDo: 'Sổ quỹ đã chốt tới 30/11.' });
  });
});

it('câu dưới hàng nút: gộp các việc cùng một lý do, phiếu thu nói «thu»', () => {
  const chan = { allowed: false, reason: 'Kỳ lương tháng 11 đã chốt.' };
  expect(cauChuaBamDuoc(cacNutTien(nut('DA_CHI', { undo: chan, cancel: chan })), false)).toEqual(['Chưa hoàn tác, huỷ được: Kỳ lương tháng 11 đã chốt.']);
  expect(cauChuaBamDuoc(cacNutTien(nut('CHO_THU', { pay: chan })), true)).toEqual(['Chưa thu được: Kỳ lương tháng 11 đã chốt.']);
  expect(cauChuaBamDuoc(cacNutTien(nut('CHUA_CHI')), false)).toEqual([]);
});

it('câu dưới hàng nút có cả Sửa: cùng lý do với Hoàn tác, chỉ khác động từ, thì nói một lần', () => {
  const daChi = (undo: string | null) => cacNutTien(nut('DA_CHI', { undo: { allowed: !undo, reason: undo } }));
  expect(cauChuaBamDuoc(daChi('Chỉ người giữ sổ mới hoàn tác được.'), false, 'Chỉ người giữ sổ mới sửa được.')).toEqual(['Chưa hoàn tác, sửa được: Chỉ người giữ sổ mới hoàn tác được.']);
  expect(cauChuaBamDuoc(daChi(null), false, 'Sổ quỹ đã chốt tới 30/11.')).toEqual(['Chưa sửa được: Sổ quỹ đã chốt tới 30/11.']);
});

it('chỉ phiếu Chưa chi mà máy chủ cho Chi mới tick chọn được', () => {
  expect(chonChiDuoc(nut('CHUA_CHI'))).toBe(true);
  expect(chonChiDuoc(nut('CHO_THU'))).toBe(false);
  expect(chonChiDuoc(nut('CHUA_CHI', { pay: { allowed: false, reason: 'x' } }))).toBe(false);
  expect(chonChiDuoc(undefined)).toBe(false);
});

it('sổ bắt buộc của một lượt chi: một sổ thì khoá sổ đó, hai sổ thì không chi chung được', () => {
  const khoa = (id: string | null) => nut('CHUA_CHI', { pay: { lockedCashbookId: id } });
  expect(soBatBuoc([khoa(null), khoa(null)])).toEqual({ cashbookId: null, lech: false });
  expect(soBatBuoc([khoa('a'), khoa(null), khoa('a')])).toEqual({ cashbookId: 'a', lech: false });
  expect(soBatBuoc([khoa('a'), khoa('b')])).toEqual({ cashbookId: null, lech: true });
});

it('thêm vào lượt chi: không trùng phiếu, dừng ở 60', () => {
  const phieu = Array.from({ length: 70 }, (_, i) => ({ id: String(i) }));
  expect(themVaoLuotChi(phieu.slice(0, 2), phieu.slice(1, 3)).map(p => p.id)).toEqual(['0', '1', '2']);
  expect(themVaoLuotChi([], phieu)).toHaveLength(60);
});

it('chỉ chủ lùi bỏ cọc, không mở riêng thao tác hoàn tác cho phiếu ghi nhận', () => {
  const reason = 'Chỉ chủ lùi được bỏ cọc';
  const locked = nut('GHI_NHAN', { cancel: { mode: 'BO_COC', allowed: false, reason } });
  expect(hien(locked)).toEqual(['huy']);
  expect(cacNutTien(locked).huy).toEqual({ hien: true, duoc: false, lyDo: reason });
  expect(cacNutTien(nut('GHI_NHAN', { cancel: { mode: 'BO_COC' } })).huy.duoc).toBe(true);
});
