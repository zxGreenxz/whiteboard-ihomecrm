// Hoa hồng của nhân viên hưởng lương: app phải hỏi trả qua lương hay chi từ sổ quỹ (chủ chốt 22/12/2026).
import { describe, expect, it } from 'vitest';
import { canMoveCommissionToPayroll, commissionNeedsPayRoute, payrollStaffByName, settlementCommissionVoucher, type CommissionPayVoucher } from '@/lib/commissionPayRoute';
import type { SettlementRow } from '@/lib/contractSettlement';

const STAFF = [
  { staffId: 'a', displayName: 'Trần Văn Mẫu', alias: 'Nathan' },
  { staffId: 'b', displayName: 'JOEY', alias: null },
];
const phieu = (p: Partial<CommissionPayVoucher> = {}): CommissionPayVoucher => ({
  type: 'EXPENSE', organization_id: 'org', approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED', posting_mode: 'CASHBOOK',
  system_source: 'contract.commission', items: [], ...p,
});

describe('payrollStaffByName — cùng luật khớp tên với bảng lương', () => {
  it.each([['NATHAN', 'a'], [' nathan ', 'a'], ['mẫu', 'a'], ['Trần Văn Mẫu', 'a'], ['joey', 'b']])('%s ⇒ %s', (ten, id) => {
    expect(payrollStaffByName(STAFF, ten)?.staffId).toBe(id);
  });
  it('tên người ngoài, tên trống hoặc chưa có danh sách ⇒ không hỏi', () => {
    expect(payrollStaffByName(STAFF, 'Công ty môi giới', '', null, undefined)).toBeNull();
    expect(payrollStaffByName([], 'nathan')).toBeNull();
    expect(payrollStaffByName(undefined, 'nathan')).toBeNull();
  });
  it('xét lần lượt các ô tên trên phiếu', () => {
    expect(payrollStaffByName(STAFF, 'Công ty môi giới', 'Joey')?.staffId).toBe('b');
  });
});

describe('canMoveCommissionToPayroll — khớp điều kiện của máy chủ', () => {
  it.each([
    ['chờ duyệt, chưa chi', {}, true],
    ['chờ duyệt, phiếu tay có hạng mục hoa hồng', { system_source: null, items: [{ type_name: 'Hoa hồng', category: 'HOA HỒNG' }] }, true],
    ['đã duyệt, chưa chi', { approval_status: 'APPROVED' }, true],
    ['đã duyệt, đã hoàn tác lần chi', { approval_status: 'APPROVED', posting_status: 'REVERSED' }, true],
    ['đã duyệt, ĐÃ chi', { approval_status: 'APPROVED', posting_status: 'POSTED' }, false],
    ['đã duyệt ở sổ ảo của quản lý', { approval_status: 'APPROVED', posting_status: 'NOT_APPLICABLE', posting_mode: 'NON_CASH' }, false],
    ['đã huỷ', { approval_status: 'CANCELLED' }, false],
    ['nguồn khác hợp đồng', { system_source: 'reservation.sale_bonus', commission_kind: 'sale' }, false],
    ['không phải hoa hồng', { system_source: null }, false],
    ['chưa rõ công ty', { organization_id: null }, false],
  ] as [string, Partial<CommissionPayVoucher>, boolean][])('%s ⇒ %s', (_ten, p, mong) => {
    expect(canMoveCommissionToPayroll(phieu(p))).toBe(mong);
  });
});

it('dòng ở Hợp đồng & quyết toán: phiếu hoa hồng gõ tay (không dấu nguồn) cũng phải hỏi, hoàn khách thì không', () => {
  const dong = (p: Partial<SettlementRow>) => settlementCommissionVoucher({ voucherId: 'v', organizationId: 'org', recipientName: 'Nathan', systemSource: null, commissionKind: null,
    approvalStatus: 'UNAPPROVED', postingStatus: 'UNPOSTED', postingMode: 'CASHBOOK', ...p } as SettlementRow);
  expect(commissionNeedsPayRoute(dong({ kind: 'commission' }))).toBe(true);
  expect(commissionNeedsPayRoute(dong({ kind: 'refund' }))).toBe(false);
  expect(commissionNeedsPayRoute(dong({ kind: 'unknown' }))).toBe(false);
});

it('hỏi cách trả với mọi phiếu Chưa chi còn ở sổ thật, kể cả phiếu cũ đã duyệt hoặc đã hoàn tác lần chi', () => {
  expect(commissionNeedsPayRoute(phieu())).toBe(true);
  expect(commissionNeedsPayRoute(phieu({ approval_status: 'APPROVED' }))).toBe(true);
  expect(commissionNeedsPayRoute(phieu({ approval_status: 'APPROVED', posting_status: 'REVERSED' }))).toBe(true);
  expect(commissionNeedsPayRoute(phieu({ approval_status: 'APPROVED', posting_status: 'POSTED' }))).toBe(false);
  expect(commissionNeedsPayRoute(phieu({ approval_status: 'CANCELLED' }))).toBe(false);
  expect(commissionNeedsPayRoute(phieu({ posting_mode: 'NON_CASH', posting_status: 'NOT_APPLICABLE' }))).toBe(false);
  expect(commissionNeedsPayRoute(null)).toBe(false);
});
