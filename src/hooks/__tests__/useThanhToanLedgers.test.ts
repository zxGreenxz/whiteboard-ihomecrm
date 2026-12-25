// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { suyTrangThai } from '@/lib/thuChi/hopDong';
import { useDepositLedgerSummary, type DepositLedgerRow } from '../useThanhToanLedgers';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));

const phieu = (amount: number, approval_status: string, posting_status: string | null): DepositLedgerRow => ({
  id: `${approval_status}-${posting_status}`, code: null, amount, voucherDate: null, buildingName: 'A', roomName: null,
  contractNumber: null, accountName: null, trangThai: suyTrangThai({ type: 'INCOME', approval_status, posting_status }),
});

it('mỗi phiếu cọc nằm ở đúng một thẻ, kể cả phiếu đã duyệt mà chưa vào sổ', () => {
  const rows = [
    phieu(1, 'APPROVED', 'POSTED'), phieu(10, 'APPROVED', 'NOT_APPLICABLE'),
    phieu(100, 'UNAPPROVED', 'UNPOSTED'), phieu(1000, 'APPROVED', 'UNPOSTED'),
  ];
  expect(renderHook(() => useDepositLedgerSummary(rows)).result.current)
    .toEqual({ total: 4, posted: 1, postedN: 1, virtual: 10, virtualN: 1, pending: 1100, pendingN: 2 });
});
