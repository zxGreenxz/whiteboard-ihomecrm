import { describe, expect, it } from 'vitest';
import { ngayHienPhieu, ngayMotDong } from '../ngayPhieu';

describe('ngày hiện trên dòng Thu chi', () => {
  it('chỉ nhắc ngày ghi trên phiếu khi tiền vào sổ ngày khác', () => {
    expect(ngayHienPhieu({ ngay_tien: '2026-12-20', voucher_date: '2026-11-05' })).toEqual({ chinh: '20/12/2026', ghi: '05/11/2026' });
    expect(ngayHienPhieu({ ngay_tien: '2026-12-20', voucher_date: '2026-12-20' })).toEqual({ chinh: '20/12/2026', ghi: null });
    expect(ngayMotDong({ ngay_tien: '2026-12-20', voucher_date: '2026-11-05' })).toBe('20/12/2026 (ghi 05/11/2026)');
  });
  it('danh sách khác không mang ngày tiền thì hiện ngày phiếu như cũ', () => {
    expect(ngayMotDong({ voucher_date: '2026-11-05' })).toBe('05/11/2026');
    expect(ngayMotDong({ voucher_date: null })).toBe('—');
  });
});
