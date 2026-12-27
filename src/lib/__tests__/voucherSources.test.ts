// Hai nguồn phiếu của sổ tổng lợi nhuận (Đợt 1): thiếu dòng trong VOUCHER_SOURCES thì Thu chi gọi phiếu
// là "Nhập tay" và bộ lọc nhóm không tìm thấy.
import { describe, expect, it } from 'vitest';
import {
  NGUON_NGOAI_TONG, VOUCHER_GROUPS, VOUCHER_SOURCES, isInternalSource, laPhieuNoiBo, voucherSourceGroup, voucherSourceLabel,
} from '../voucherSources';

const sourcesOfGroup = (group: string) => Object.entries(VOUCHER_SOURCES).filter(([, m]) => m.group === group).map(([k]) => k);

it('phiếu trả tiền dư trong nhóm Hoá đơn', () => {
  expect(voucherSourceLabel('customer_credit.refund')).toBe('Trả lại tiền dư cho khách');
  expect(voucherSourceGroup('customer_credit.refund')).toBe('Hoá đơn');
});

it('tiền dư trừ vào hoá đơn chỉ ghi nhận doanh thu, không cộng lại vào tổng Thu', () => {
  const source = 'customer_credit.recognition';
  expect(voucherSourceLabel(source)).toBe('Tiền dư trừ vào hoá đơn');
  expect(voucherSourceGroup(source)).toBe('Hoá đơn');
  expect(NGUON_NGOAI_TONG).toContain(source);
  expect(NGUON_NGOAI_TONG).not.toContain('customer_credit.refund');
});

describe('nguồn phiếu sổ tổng lợi nhuận', () => {
  it('profit.ledger_payout: "Chia lợi nhuận cổ đông", nhóm "Chia lợi nhuận", không nội bộ', () => {
    expect(voucherSourceLabel('profit.ledger_payout')).toBe('Chia lợi nhuận cổ đông');
    expect(voucherSourceGroup('profit.ledger_payout')).toBe('Chia lợi nhuận');
    expect(isInternalSource('profit.ledger_payout')).toBe(false);
  });
  it('profit.manager_salary: "Lương điều hành", nhóm "Lương" (cùng nhóm phiếu lương điều hành cũ), không nội bộ', () => {
    expect(voucherSourceLabel('profit.manager_salary')).toBe('Lương điều hành');
    expect(voucherSourceGroup('profit.manager_salary')).toBe('Lương');
    expect(voucherSourceGroup('profit.manager_salary')).toBe(voucherSourceGroup('salary.manager'));
    expect(isInternalSource('profit.manager_salary')).toBe(false);
  });
  it('bộ lọc nhóm tìm được phiếu mới cùng phiếu cũ', () => {
    expect(sourcesOfGroup('Chia lợi nhuận')).toEqual(expect.arrayContaining(['profit.distribution', 'profit.ledger_payout']));
    expect(sourcesOfGroup('Lương')).toEqual(expect.arrayContaining(['salary.manager', 'profit.manager_salary']));
    expect(VOUCHER_GROUPS).toEqual(expect.arrayContaining(['Chia lợi nhuận', 'Lương']));
  });
  it('phiếu trên sổ thật là TIỀN THẬT, đã chi hay chưa chi (không nhập tay, không nội bộ)', () => {
    for (const source of ['profit.ledger_payout', 'profit.manager_salary']) {
      for (const posting_status of ['POSTED', 'UNPOSTED']) {
        expect(laPhieuNoiBo({ type: 'EXPENSE', approval_status: 'APPROVED', posting_status, system_source: source, account_is_virtual: false }), source).toBe(false);
      }
      expect(voucherSourceLabel(source)).not.toBe('Nhập tay');
    }
  });
  it.each([
    ['invoice.collection.v5', 'Thu tiền hoá đơn', 'Hoá đơn'],
    ['invoice.collection.reverse.v5', 'Hoàn tác thu tiền hoá đơn', 'Hoá đơn'],
    ['invoice.refund', 'Hoàn tiền hoá đơn', 'Hoá đơn'],
    ['contract.create.v2', 'Thu cọc hợp đồng', 'Cọc'],
    ['exit.support_out', 'Chuyển cọc đi', 'Cọc'],
    ['exit.support_in', 'Nhận chuyển cọc', 'Cọc'],
    ['termination.rent_refund_offset', 'Hoàn tiền phòng cấn công nợ (nội bộ)', 'Thanh lý'],
    ['termination.rent_refund_revenue', 'Doanh thu thanh lý (khoản hoàn cấn nợ)', 'Thanh lý'],
    ['profit.house_pool_return', 'Hoàn quỹ chung cho người góp', 'Chia lợi nhuận'],
    ['fixed_fee', 'Đóng phí theo kỳ', 'Vận hành'],
    ['cashbook.transfer', 'Chuyển tiền giữa hai sổ', 'Bàn giao'],
  ])('%s do máy lập nên không gọi là Nhập tay: %s', (source, label, group) => {
    expect([voucherSourceLabel(source), voucherSourceGroup(source)]).toEqual([label, group]);
  });
  it('phiếu chênh lệch chốt sổ nằm trên sổ thật nhưng ngoài tổng Thu, Chi', () => {
    expect(laPhieuNoiBo({ type: 'INCOME', approval_status: 'APPROVED', posting_status: 'POSTED', system_source: 'cashbook.closing.diff', account_is_virtual: false })).toBe(true);
  });
});
