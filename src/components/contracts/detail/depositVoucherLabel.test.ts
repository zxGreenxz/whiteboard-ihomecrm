import { describe, expect, it } from 'vitest';
import { depositVoucherLabel, unpaidDeposit } from './depositVoucherLabel';
import type { ContractDepositVoucher } from './types';

const closed = { status: 'TERMINATED', deposit_remaining: 800_000 };
const offset: ContractDepositVoucher = {
  id: 'offset', code: null, total_amount: 800_000, deposit_amount: -800_000,
  voucher_date: '2026-01-01', approval_status: 'APPROVED', system_source: 'termination.forfeit_offset',
};

describe('Cọc trên hợp đồng đã bỏ cọc', () => {
  it('ghi rõ phần đã cấn và chỉ trừ khoản thực sự đã cấn', () => {
    expect(depositVoucherLabel(offset)).toContain('Cấn cọc khi bỏ cọc');
    expect(unpaidDeposit(closed, [offset])).toBe(0);
    expect(unpaidDeposit(closed, [{ ...offset, deposit_amount: -300_000 }])).toBe(500_000);
  });

  it.each(['CANCELLED', 'UNAPPROVED'])('không trừ phiếu %s', approval_status => {
    expect(unpaidDeposit(closed, [{ ...offset, approval_status }])).toBe(closed.deposit_remaining);
  });

  it('không trừ hai lần từ phiếu doanh thu hoặc trừ vào hợp đồng còn hiệu lực', () => {
    const revenue = { ...offset, id: 'revenue', system_source: 'termination.forfeit_revenue' };
    expect(unpaidDeposit(closed, [revenue])).toBe(closed.deposit_remaining);
    expect(unpaidDeposit({ ...closed, status: 'ACTIVE' }, [offset])).toBe(closed.deposit_remaining);
  });
});
