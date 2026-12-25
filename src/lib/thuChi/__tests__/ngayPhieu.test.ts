import { describe, expect, it } from 'vitest';
import { dongNgayTien, ngayHienPhieu, ngayMotDong } from '../ngayPhieu';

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
  it('màn chi tiết và bản in có dòng ngày tiền chỉ khi khác ngày trên phiếu', () => {
    const daChi = (ngay_tien: string) => ({ ngay_tien, voucher_date: '2026-11-05', posting_status: 'POSTED' });
    expect(dongNgayTien('EXPENSE', daChi('2026-12-20'))).toEqual({ label: 'Ngày tiền ra sổ', value: '20/12/2026' });
    expect(dongNgayTien('INCOME', daChi('2026-12-20'))).toEqual({ label: 'Ngày tiền vào sổ', value: '20/12/2026' });
    expect(dongNgayTien('EXPENSE', daChi('2026-11-05'))).toBeNull();
    expect(dongNgayTien('EXPENSE', { voucher_date: '2026-11-05' })).toBeNull();
  });
  it('phiếu tổng chi nhiều ngày thì liệt kê đủ, không kể phiếu con chưa vào sổ', () => {
    const con = (ngay_tien: string, posting_status: string) => ({ ngay_tien, voucher_date: '2026-11-05', posting_status });
    expect(dongNgayTien('EXPENSE', con('2026-12-22', 'POSTED'), con('2026-12-20', 'POSTED'), con('2026-12-20', 'POSTED'), con('2026-11-05', 'UNPOSTED')))
      .toEqual({ label: 'Ngày tiền ra sổ', value: '20/12/2026, 22/12/2026' });
  });
});
