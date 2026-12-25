// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettlementActions } from '@/hooks/useSettlementActions';
import { DAU_CAN_BO_SUNG, DAU_DA_BO_SUNG, type SettlementRow } from '@/lib/contractSettlement';

const H = vi.hoisted(() => ({ quyen: new Set<string>(), perms: {} as object | undefined, supplement: vi.fn(), revise: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: H.perms }) }));
vi.mock('@/lib/permissionPages', () => ({ canUse: (_p: unknown, _page: string, action: string) => H.quyen.has(action) }));
vi.mock('@/hooks/income-expenses/supplements', () => ({
  useAppendIncomeExpenseSupplement: () => ({ mutateAsync: H.supplement, isPending: false }),
}));
vi.mock('@/hooks/income-expenses/revisions', () => ({
  reviseIncomeExpense: H.revise,
  VOUCHER_QUERY_KEYS: [['income-expenses']],
}));

const row = (patch: Partial<SettlementRow> = {}): SettlementRow => ({
  key: 'v', voucherId: 'v', organizationId: 'org', status: 'unpaid', approvalStatus: 'UNAPPROVED',
  postingStatus: 'UNPOSTED', postingMode: 'CASHBOOK', validationState: 'ready',
  supplementPending: false, approvalVersion: 3, ...patch,
} as SettlementRow);
const run = (rows: SettlementRow[]) => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
  return renderHook(() => useSettlementActions(rows), { wrapper });
};
beforeEach(() => {
  H.quyen = new Set(['edit']); H.perms = {};
  H.supplement.mockReset().mockResolvedValue({});
  H.revise.mockReset().mockResolvedValue({ id: 'v', changed: true, approval_version: 4, changed_fields: [] });
});

describe('việc làm được trên một dòng', () => {
  const kha = (r: SettlementRow) => run([r]).result.current.availabilityOf(r);
  it('phiếu Chưa chi: sửa người nhận và yêu cầu bổ sung; đang có yêu cầu thì báo đã bổ sung', () => {
    expect(kha(row())).toEqual({ editRecipient: true, requestSupplement: true, markSupplementDone: false });
    expect(kha(row({ supplementPending: true }))).toEqual({ editRecipient: true, requestSupplement: false, markSupplementDone: true });
  });
  it('phiếu đã duyệt kiểu cũ vẫn là Chưa chi nhưng không sửa được người nhận nữa', () => {
    expect(kha(row({ approvalStatus: 'APPROVED' }))).toEqual({ editRecipient: false, requestSupplement: true, markSupplementDone: false });
  });
  it.each(['paid', 'noncash', 'cancelled', 'unknown'] as const)('phiếu %s: không còn việc nào', (status) => {
    expect(kha(row({ status }))).toEqual({ editRecipient: false, requestSupplement: false, markSupplementDone: false });
  });
  it('chưa đọc được quyền thì không đoán là có; chỉ có quyền sửa phiếu nháp thì chỉ sửa người nhận', () => {
    H.perms = undefined;
    expect(kha(row()).editRecipient).toBe(false);
    H.perms = {}; H.quyen = new Set(['edit_draft']);
    expect(kha(row())).toEqual({ editRecipient: true, requestSupplement: false, markSupplementDone: false });
  });
});

describe('sửa người nhận', () => {
  it('đi cửa sửa phiếu có lưu vết, patch thưa + phiên bản đang xem', async () => {
    const { result } = run([row()]);
    await result.current.editRecipient({ voucherId: 'v', payerName: 'Anh Tư' });
    expect(H.revise).toHaveBeenCalledWith({
      voucherId: 'v', expectedApprovalVersion: 3, patch: { payer_name: 'Anh Tư' },
    });
  });
  it('không đổi ô nào ⇒ không gọi máy chủ; phiếu lạ ⇒ từ chối', async () => {
    const { result } = run([row()]);
    await result.current.editRecipient({ voucherId: 'v' });
    await expect(result.current.editRecipient({ voucherId: 'khac', payerName: 'X' })).rejects.toThrow();
    expect(H.revise).not.toHaveBeenCalled();
  });
});

it('ghi chú bổ sung mang dấu ở đầu; trống thì không gửi', async () => {
  const { result } = run([row()]);
  await result.current.requestSupplement({ voucherId: 'v', noiDung: ' thiếu ảnh ', idempotencyKey: 'k1' });
  await result.current.markSupplementDone({ voucherId: 'v', noiDung: 'đã đính', idempotencyKey: 'k2' });
  expect(H.supplement.mock.calls.map(([a]) => a.note)).toEqual([`${DAU_CAN_BO_SUNG} thiếu ảnh`, `${DAU_DA_BO_SUNG} đã đính`]);
  await expect(result.current.requestSupplement({ voucherId: 'v', noiDung: '  ', idempotencyKey: 'k3' })).rejects.toThrow();
  expect(H.supplement).toHaveBeenCalledTimes(2);
});
