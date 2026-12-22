// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomeExpenseWithRelations } from '@/hooks/useIncomeExpenses';

// Bộ thao tác dùng chung của Thu chi (máy tính, điện thoại, Báo cáo LN). Ghi máy chủ được thay bằng
// hàm giả để kiểm: đi ĐÚNG cửa nào, gửi phiên bản nào, khi nào chặn ở client, khi nào báo onChanged.
const m = vi.hoisted(() => ({
  cancelLegacy: vi.fn(), cancelFlex: vi.fn(), cancelIncome: vi.fn(), restore: vi.fn(), cancelBatch: vi.fn(),
  approveLegacy: vi.fn(), unapprove: vi.fn(), revise: vi.fn(), stopRecurring: vi.fn(),
  approveV2: vi.fn(), approveAndPost: vi.fn(), postApproved: vi.fn(), reverse: vi.fn(),
  selfCheck: vi.fn(),
  history: { isError: false, isLoading: false, data: [] as unknown[] | undefined },
  routes: { readSemantics: 'CANONICAL', workflow: 'CANONICAL', posting: 'CANONICAL', access: 'CANONICAL', accountingStandardStrict: false },
  flexRows: {} as Record<string, unknown>,
  incomeRows: {} as Record<string, unknown>,
  accounts: [] as Array<{ id: string; name: string; is_virtual: boolean }> | undefined,
  books: [] as Array<{ id: string; name: string }>,
  /** get_my_permissions_v2: chủ công ty nhận cờ __superadmin. */
  perms: { __superadmin: true } as Record<string, unknown>,
  /** E7 (profit_ledger_payout_detail_v1) của phiếu sổ tổng đang mở hộp Duyệt; data vắng = chưa đọc xong. */
  ledgerDetail: { data: undefined as unknown, isError: false },
  ledgerDetailIds: [] as Array<string | null | undefined>,
  invalidateLedger: vi.fn(),
  /** Nhân viên hưởng lương của công ty (commission_manager_options_v1). */
  staff: { data: [] as unknown[] | undefined, isError: false, refetch: vi.fn() },
  support: { data: null as unknown, isLoading: false } as { data: unknown; isLoading: boolean; isError?: boolean; refetch?: () => void },
  assign: vi.fn(), invalidateAssign: vi.fn(), toastError: vi.fn(), toastInfo: vi.fn(),
}));
const mutation = (fn: ReturnType<typeof vi.fn>) => ({ mutateAsync: fn, mutate: fn, isPending: false });

vi.mock('@/hooks/useIncomeExpenses', () => ({
  useCancelIncomeExpense: () => mutation(m.cancelLegacy),
  useRestoreIncomeExpense: () => mutation(m.restore),
  useApproveVoucher: () => mutation(m.approveLegacy),
  useUnapproveVoucher: () => mutation(m.unapprove),
  useStopRecurring: () => mutation(m.stopRecurring),
  useCancelIncomeExpenseBatch: () => mutation(m.cancelBatch),
}));
vi.mock('@/hooks/income-expenses/revisions', () => ({
  useIncomeExpenseRevisions: () => m.history,
  useReviseIncomeExpense: () => mutation(m.revise),
}));
vi.mock('@/hooks/income-expenses/selfApproveGate', () => ({
  checkSelfApproveBeforeApprove: (...args: unknown[]) => m.selfCheck(...args),
  useSelfApproveGate: () => ({ blocked: false, message: null }),
}));
vi.mock('sonner', () => ({ toast: { error: m.toastError, info: m.toastInfo, success: vi.fn() } }));
vi.mock('@/hooks/useCommissionManager', () => ({
  useCommissionManagerOptions: (org: string | null | undefined) => (org ? m.staff : { data: undefined, isError: false, refetch: vi.fn() }),
  useCommissionSupport: (_id: string, enabled: boolean) => (enabled ? m.support : { data: undefined, isLoading: false }),
  assignCommissionManager: (...args: unknown[]) => m.assign(...args),
  invalidateAfterCommissionAssign: (...args: unknown[]) => m.invalidateAssign(...args),
}));
vi.mock('@/hooks/useAccounts', () => ({ useAccounts: () => ({ data: m.accounts }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'u-1' } }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: m.perms }) }));
vi.mock('@/lib/financeV2Route', async (orig) => ({
  ...(await orig<typeof import('@/lib/financeV2Route')>()),
  useFinanceV2Routes: () => ({ getOrg: () => m.routes, isLoading: false }),
}));
vi.mock('@/hooks/income-expenses/financeV2Mutations', () => ({
  useApproveIncomeExpenseV2: () => mutation(m.approveV2),
  useApproveAndPostIncomeExpenseV2: () => mutation(m.approveAndPost),
  usePostApprovedIncomeExpenseV2: () => mutation(m.postApproved),
  useReversePostingV2: () => mutation(m.reverse),
  useCustodianCashbooksV2: () => ({ data: m.books, isError: false, refetch: vi.fn() }),
  useAttachPostingEvidence: () => vi.fn(),
  useRemovePostingAttachment: () => vi.fn(),
}));
// Hộp Duyệt đọc E7 cho phiếu sổ tổng — giả để KHÔNG có request thật nào rời bài kiểm.
vi.mock('@/hooks/profit-ledger/useProfitLedgerQueries', () => ({
  useProfitLedgerPayoutDetail: (id: string | null | undefined) => {
    m.ledgerDetailIds.push(id);
    return id ? m.ledgerDetail : { data: undefined, isError: false };
  },
}));
vi.mock('@/hooks/profit-ledger/useProfitLedgerMutations', () => ({
  invalidateProfitLedgerQueries: (...args: unknown[]) => m.invalidateLedger(...args),
}));
vi.mock('@/hooks/income-expenses/flexMutations', async (orig) => ({
  ...(await orig<typeof import('@/hooks/income-expenses/flexMutations')>()),
  useFlexCancelEligibility: () => ({ data: m.flexRows }),
  useCancelVoucherFlex: () => mutation(m.cancelFlex),
}));
vi.mock('@/hooks/income-expenses/incomeVoucherCancel', async (orig) => ({
  ...(await orig<typeof import('@/hooks/income-expenses/incomeVoucherCancel')>()),
  useIncomeCancelEligibility: () => ({ data: m.incomeRows }),
  useCancelIncomeVoucher: () => mutation(m.cancelIncome),
}));

import { useVoucherActions } from '@/hooks/income-expenses/useVoucherActions';

const phieu = (p: Partial<IncomeExpenseWithRelations> = {}): IncomeExpenseWithRelations => ({
  id: 'v-1', type: 'EXPENSE', approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED', approval_version: 3,
  posting_version: 2, account_id: 'acc-1', shareholder_id: null, attachments: [], organization_id: 'org-1',
  system_source: null, commission_kind: null, items: [], user_id: 'u-lap', building_id: 'b1', invoice_id: null,
  ...p,
} as IncomeExpenseWithRelations);

function setup(vouchers: IncomeExpenseWithRelations[]) {
  const onChanged = vi.fn();
  const qc = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const hook = renderHook(() => useVoucherActions({ vouchers, onChanged }), { wrapper });
  return { ...hook, onChanged };
}

beforeEach(() => {
  for (const fn of [m.cancelLegacy, m.cancelFlex, m.cancelIncome, m.restore, m.cancelBatch, m.approveLegacy,
    m.unapprove, m.revise, m.stopRecurring, m.approveV2, m.approveAndPost, m.postApproved, m.reverse]) {
    fn.mockReset();
    fn.mockResolvedValue({});
  }
  m.selfCheck.mockReset();
  m.history = { isError: false, isLoading: false, data: [] };
  m.selfCheck.mockResolvedValue({ ok: true, reason: null, message: null });
  m.routes = { readSemantics: 'CANONICAL', workflow: 'CANONICAL', posting: 'CANONICAL', access: 'CANONICAL', accountingStandardStrict: false };
  m.flexRows = {};
  m.incomeRows = {};
  m.accounts = [];
  m.books = [];
  m.perms = { __superadmin: true };
  m.ledgerDetail = { data: e7(), isError: false };
  m.ledgerDetailIds = [];
  m.invalidateLedger.mockReset();
  m.staff = { data: [{ staffId: 'nv-1', displayName: 'Trần Văn Mẫu', alias: 'Nathan' }], isError: false, refetch: vi.fn() };
  m.support = { data: null, isLoading: false };
  for (const fn of [m.assign, m.invalidateAssign, m.toastError, m.toastInfo]) fn.mockReset();
  m.assign.mockResolvedValue({ voucher_id: 'v-1', manager_id: 'nv-1', account_id: 'so-ao', approval_version: 4, moved: true, lap_lai: false });
});

/** E7 của một phiếu tạm ứng cổ đông còn chờ duyệt, sổ tổng đang chạy thật (mặc định: người khác lập hộ). */
function e7(p: { route?: string; voucher?: Record<string, unknown>; subject?: Record<string, unknown>; makerKind?: string | null; now?: Record<string, unknown> } = {}) {
  return {
    organization_id: 'org-1',
    route: p.route ?? 'CANONICAL',
    voucher: {
      id: 'v-1', code: 'PC-9', voucher_date: '2026-11-20', amount: 300, approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED',
      system_source: 'profit.ledger_payout', account_id: 'acc-1', account_name: 'Quỹ tiền mặt', is_live: true,
      created_at: '2026-11-20T09:29:00Z', ...p.voucher,
    },
    subject: { kind: 'SHAREHOLDER', id: 'sh-1', name: 'Cổ đông 1', is_deleted: false, has_login: true, ...p.subject },
    at_create: p.makerKind === null ? null : {
      balance_before: 1000, within: 0, advance: 300, warnings: [], maker_kind: p.makerKind ?? 'CUSTODIAN_FOR_PAYEE',
      payout_kind: 'ADVANCE', payee_is_maker: false,
    },
    now: { balance_excluding_this: 1000, within: 0, advance: 300, ...p.now },
  };
}

const LY_DO = 'ghi nhầm số tiền';

describe('Huỷ — đi đúng MỘT trong ba cửa như Thu chi', () => {
  it('phiếu THU ⇒ cửa riêng (cancel_income_voucher_v1); xong ⇒ báo làm mới, đóng hộp', async () => {
    const thu = phieu({ type: 'INCOME', approval_status: 'APPROVED', posting_status: 'POSTED' });
    const { result, onChanged } = setup([thu]);
    act(() => result.current.cancel('v-1', 'INCOME'));
    act(() => result.current.dialogs.cancel.setReason(LY_DO));
    await act(async () => { await result.current.dialogs.cancel.confirm(); });
    expect(m.cancelIncome).toHaveBeenCalledWith({ voucherId: 'v-1', reason: LY_DO });
    expect(m.cancelFlex).not.toHaveBeenCalled();
    expect(m.cancelLegacy).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(result.current.anyOpen).toBe(false);
  });

  it('phiếu CHI máy chủ cho huỷ nhanh ⇒ writer flex kèm HAI phiên bản (chống huỷ đè)', async () => {
    m.flexRows = { 'v-1': { id: 'v-1', eligible: true, reason_code: null } };
    const { result } = setup([phieu()]);
    act(() => result.current.cancel('v-1', 'EXPENSE'));
    act(() => result.current.dialogs.cancel.setReason(LY_DO));
    await act(async () => { await result.current.dialogs.cancel.confirm(); });
    expect(m.cancelFlex).toHaveBeenCalledWith({ voucherId: 'v-1', reason: LY_DO, expectedApprovalVersion: 3, expectedPostingVersion: 2 });
  });

  it('phiếu CHI chưa có câu trả lời của máy chủ ⇒ thang huỷ cũ', async () => {
    const { result } = setup([phieu()]);
    act(() => result.current.cancel('v-1', 'EXPENSE'));
    act(() => result.current.dialogs.cancel.setReason(LY_DO));
    await act(async () => { await result.current.dialogs.cancel.confirm(); });
    expect(m.cancelLegacy).toHaveBeenCalledWith({ id: 'v-1', reason: LY_DO });
  });

  it('lý do dưới 8 ký tự ⇒ chặn ở client, không gọi máy chủ', async () => {
    const { result, onChanged } = setup([phieu()]);
    act(() => result.current.cancel('v-1', 'EXPENSE'));
    act(() => result.current.dialogs.cancel.setReason('ngắn'));
    await act(async () => { await result.current.dialogs.cancel.confirm(); });
    expect(m.cancelLegacy).not.toHaveBeenCalled();
    expect(result.current.dialogs.reasonError).toBe('cancelReason');
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('máy chủ nói không huỷ được (tháng đã chốt) ⇒ hộp biết trước, kèm lý do', () => {
    m.flexRows = { 'v-1': { id: 'v-1', eligible: false, reason_code: 'PROFIT_LOCKED' } };
    const { result } = setup([phieu()]);
    act(() => result.current.cancel('v-1', 'EXPENSE'));
    expect(result.current.dialogs.cancel.gate.canCancel).toBe(false);
    expect(result.current.dialogs.cancel.gate.reason).toMatch(/chốt lợi nhuận/);
  });
});

describe('Huỷ phiếu con từ Phiếu tổng', () => {
  const chi = phieu({ approval_status: 'APPROVED', posting_status: 'POSTED', approval_version: 9, posting_version: 7 });
  const thu = { ...chi, type: 'INCOME' as const };
  const flex = { 'v-1': { id: 'v-1', eligible: true, reason_code: null } };
  const income = { id: 'v-1', eligible: true, reason_code: null, mode: 'COLLECTION' as const, blocking_voucher_code: null };

  it('phiếu CHI đã ghi sổ giữ cảnh báo và cả hai phiên bản khi danh sách trống rồi tải lại', async () => {
    const list: IncomeExpenseWithRelations[] = [];
    const { result, rerender } = setup(list);
    act(() => result.current.cancel(chi.id, chi.type, chi, { cancelEligibility: flex, incomeCancelEligibility: undefined }));
    expect(result.current.dialogs.cancel.posted).toBe(true);
    list.push(phieu({ approval_version: 10, posting_version: 8 }));
    rerender();
    expect(result.current.dialogs.cancel.posted).toBe(true);
    act(() => result.current.dialogs.cancel.setReason(LY_DO));
    await act(async () => { await result.current.dialogs.cancel.confirm(); });
    expect(m.cancelFlex).toHaveBeenCalledWith({ voucherId: chi.id, reason: LY_DO, expectedApprovalVersion: 9, expectedPostingVersion: 7 });
    expect(m.cancelLegacy).not.toHaveBeenCalled();
    expect(m.cancelIncome).not.toHaveBeenCalled();
    expect(result.current.dialogs.cancel.posted).toBe(false);
  });

  it('phiếu THU giữ cảnh báo huỷ cả đợt và chỉ đi cửa thu', async () => {
    const { result } = setup([]);
    act(() => result.current.cancel(thu.id, thu.type, thu, { cancelEligibility: flex, incomeCancelEligibility: { 'v-1': income } }));
    expect(result.current.dialogs.cancel).toMatchObject({ posted: true, isIncome: true, gate: { mode: 'COLLECTION' } });
    act(() => result.current.dialogs.cancel.setReason(LY_DO));
    await act(async () => { await result.current.dialogs.cancel.confirm(); });
    expect(m.cancelIncome).toHaveBeenCalledWith({ voucherId: thu.id, reason: LY_DO });
    expect(m.cancelFlex).not.toHaveBeenCalled();
    expect(m.cancelLegacy).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'CHI đang đợi', row: chi, cancelEligibility: undefined, incomeCancelEligibility: undefined },
    { label: 'THU đang đợi', row: thu, cancelEligibility: flex, incomeCancelEligibility: undefined },
    { label: 'CHI thiếu phiên bản', row: { ...chi, posting_version: undefined }, cancelEligibility: flex, incomeCancelEligibility: undefined },
    { label: 'CHI bị khoá', row: chi, cancelEligibility: { 'v-1': { id: 'v-1', eligible: false, reason_code: 'PROFIT_LOCKED' as const } }, incomeCancelEligibility: undefined },
    { label: 'THU bị khoá', row: thu, cancelEligibility: flex, incomeCancelEligibility: { 'v-1': { ...income, eligible: false, reason_code: 'NOT_OWNER' as const } } },
  ])('$label không dùng quyền từ danh sách lẻ hoặc gửi lệnh thiếu phiên bản', async ({ row, cancelEligibility, incomeCancelEligibility }) => {
    m.flexRows = flex;
    m.incomeRows = { 'v-1': income };
    const { result } = setup([phieu()]);
    act(() => result.current.cancel(row.id, row.type, row as IncomeExpenseWithRelations, { cancelEligibility, incomeCancelEligibility }));
    expect(result.current.dialogs.cancel.gate.canCancel).toBe(false);
    act(() => result.current.dialogs.cancel.setReason(LY_DO));
    await act(async () => { await result.current.dialogs.cancel.confirm(); });
    expect(m.cancelIncome).not.toHaveBeenCalled();
    expect(m.cancelFlex).not.toHaveBeenCalled();
    expect(m.cancelLegacy).not.toHaveBeenCalled();
  });
});

describe('Duyệt', () => {
  it('tổ chức ghi sổ kiểu mới ⇒ "Chỉ duyệt" qua approve v2 đúng phiên bản, không sửa phiếu', async () => {
    const { result, onChanged } = setup([phieu()]);
    act(() => result.current.approve(phieu()));
    expect(result.current.dialogs.approve.v2ApproveOnly).toBe(true);
    await act(async () => { await result.current.dialogs.approve.confirm(); });
    expect(m.approveV2).toHaveBeenCalledWith({ voucherId: 'v-1', expectedApprovalVersion: 3 });
    expect(m.revise).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('kiểu cũ có đổi sổ ⇒ bắt lý do; đủ lý do ⇒ sửa phiếu rồi duyệt ĐÚNG phiên bản vừa sửa', async () => {
    m.routes = { readSemantics: 'LEGACY', workflow: 'LEGACY', posting: 'LEGACY', access: 'LEGACY', accountingStandardStrict: true };
    m.accounts = [{ id: 'acc-1', name: 'Sổ A', is_virtual: false }, { id: 'acc-2', name: 'Sổ B', is_virtual: false }];
    m.revise.mockResolvedValue({ approval_version: 4, changed: true });
    const { result } = setup([phieu()]);
    act(() => result.current.approve(phieu()));
    act(() => result.current.dialogs.approve.setAccountId('acc-2'));
    expect(result.current.dialogs.approve.needsReason).toBe(true);
    await act(async () => { await result.current.dialogs.approve.confirm(); });
    expect(m.revise).not.toHaveBeenCalled();
    act(() => result.current.dialogs.approve.setReason('đổi sang sổ đúng của toà'));
    await act(async () => { await result.current.dialogs.approve.confirm(); });
    expect(m.revise).toHaveBeenCalledWith(expect.objectContaining({ voucherId: 'v-1', expectedApprovalVersion: 3, patch: { account_id: 'acc-2' } }));
    expect(m.approveLegacy).toHaveBeenCalledWith({ id: 'v-1', expectedApprovalVersion: 4 });
  });

  it('lưu đổi sổ xong nhưng lịch sử lỗi thì không duyệt tiếp phiên bản đã sửa', async () => {
    m.routes = { readSemantics: 'LEGACY', workflow: 'LEGACY', posting: 'LEGACY', access: 'LEGACY', accountingStandardStrict: true };
    m.accounts = [{ id: 'acc-1', name: 'Sổ A', is_virtual: false }, { id: 'acc-2', name: 'Sổ B', is_virtual: false }];
    let finish!: () => void;
    m.revise.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ approval_version: 4, changed: true });
    }));
    const { result, rerender, onChanged } = setup([phieu()]);
    act(() => result.current.approve(phieu()));
    act(() => result.current.dialogs.approve.setAccountId('acc-2'));
    act(() => result.current.dialogs.approve.setReason(LY_DO));
    let work!: Promise<void>;
    await act(async () => { work = result.current.dialogs.approve.confirm(); });
    expect(m.revise).toHaveBeenCalledTimes(1);
    m.history = { isLoading: false, isError: true, data: [] };
    rerender();
    await act(async () => { finish(); await work; });
    expect(m.approveLegacy).not.toHaveBeenCalled();
    expect(result.current.dialogs.actionError).toMatch(/Đã lưu.*Tải lại/);
    expect(result.current.dialogs.blockedVoucherId).toBe('v-1');
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('ngừng duyệt khi mất lịch sử trong lúc xác nhận quyền tự duyệt', async () => {
    const { result, rerender } = setup([phieu()]);
    act(() => result.current.approve(phieu()));
    let release!: () => void;
    m.selfCheck.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({ ok: true });
    }));
    let work!: Promise<void>;
    act(() => { work = result.current.dialogs.approve.confirm(); });
    m.history = { isLoading: false, isError: true, data: [] };
    rerender();
    await act(async () => { release(); await work; });
    expect(m.approveV2).not.toHaveBeenCalled();
    expect(result.current.anyOpen).toBe(true);
  });

  it('chờ lịch sử trước khi duyệt và chặn gửi nếu lịch sử lỗi trong lúc tải ảnh', async () => {
    m.history = { isLoading: true, isError: false, data: undefined };
    const { result, rerender } = setup([phieu()]);
    act(() => result.current.approve(phieu()));
    await act(async () => { await result.current.dialogs.approve.confirm(); });
    await act(async () => { await result.current.dialogs.approve.openApproveAndPost(); });
    expect(m.selfCheck).not.toHaveBeenCalled();
    expect(m.approveV2).not.toHaveBeenCalled();
    expect(result.current.dialogs.approveAndPost.open).toBe(false);
    m.history = { isLoading: false, isError: false, data: [] };
    rerender();
    await act(async () => { await result.current.dialogs.approve.openApproveAndPost(); });
    expect(result.current.dialogs.approveAndPost.open).toBe(true);
    const submit = result.current.dialogs.approveAndPost.submit;
    m.history = { isLoading: false, isError: true, data: [] };
    rerender();
    await expect(submit({ subjectId: 'v-1' } as Parameters<typeof submit>[0])).rejects.toThrow(/lịch sử/);
    expect(m.approveAndPost).not.toHaveBeenCalled();
  });

  it('cổng tự duyệt chưa kiểm được ⇒ báo lỗi, KHÔNG ghi gì', async () => {
    m.selfCheck.mockResolvedValue({ ok: false, reason: 'unverified', message: 'Chưa kiểm được quyền tự duyệt.' });
    const { result, onChanged } = setup([phieu()]);
    act(() => result.current.approve(phieu()));
    await act(async () => { await result.current.dialogs.approve.confirm(); });
    expect(m.approveV2).not.toHaveBeenCalled();
    expect(result.current.dialogs.actionError).toBe('Chưa kiểm được quyền tự duyệt.');
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('chi cổ đông kiểu cũ: chỉ cho chọn sổ thật, sổ ảo đang gắn bị bỏ trống để buộc chọn lại', () => {
    m.routes = { readSemantics: 'LEGACY', workflow: 'LEGACY', posting: 'LEGACY', access: 'LEGACY', accountingStandardStrict: true };
    m.accounts = [{ id: 'acc-ao', name: 'Sổ ảo', is_virtual: true }, { id: 'acc-1', name: 'Sổ A', is_virtual: false }];
    const coDong = phieu({ shareholder_id: 'sh-1', account_id: 'acc-ao' });
    const { result } = setup([coDong]);
    act(() => result.current.approve(coDong));
    expect(result.current.dialogs.approve.isShareholderPayout).toBe(true);
    expect(result.current.dialogs.approve.accounts.map((a) => a.id)).toEqual(['acc-1']);
    expect(result.current.dialogs.approve.accountId).toBe('');
  });
});

describe('Huỷ duyệt / Khôi phục / đóng form / Dừng lặp', () => {
  it('huỷ duyệt phiếu hoa hồng bắt lý do 8–2000 ký tự', async () => {
    const hoaHong = phieu({ approval_status: 'APPROVED', system_source: 'contract.commission' });
    const { result } = setup([hoaHong]);
    act(() => result.current.unapprove('v-1'));
    expect(result.current.dialogs.unapprove.needsReason).toBe(true);
    await act(async () => { await result.current.dialogs.unapprove.confirm(); });
    expect(m.unapprove).not.toHaveBeenCalled();
    act(() => result.current.dialogs.unapprove.setReason('khách đổi người nhận hoa hồng'));
    await act(async () => { await result.current.dialogs.unapprove.confirm(); });
    expect(m.unapprove).toHaveBeenCalledWith({ id: 'v-1', reason: 'khách đổi người nhận hoa hồng' });
  });

  it('khôi phục phiếu thường không cần lý do; xong ⇒ báo làm mới', async () => {
    const { result, onChanged } = setup([phieu({ approval_status: 'CANCELLED' })]);
    act(() => result.current.restore('v-1'));
    await act(async () => { await result.current.dialogs.restore.confirm(); });
    expect(m.restore).toHaveBeenCalledWith({ id: 'v-1', reason: undefined });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('đóng form sửa / bản sao / bổ sung / đánh dấu đã kiểm ⇒ báo làm mới; đóng lịch sử thì không', () => {
    const { result, onChanged } = setup([phieu()]);
    for (const [open, close] of [
      ['edit', 'closeEdit'], ['copy', 'closeCopy'], ['quickEdit', 'closeQuickEdit'], ['verify', 'closeVerify'],
    ] as const) {
      act(() => result.current[open](phieu()));
      expect(result.current.anyOpen).toBe(true);
      act(() => result.current.dialogs[close]());
      expect(result.current.anyOpen).toBe(false);
    }
    expect(onChanged).toHaveBeenCalledTimes(4);
    act(() => result.current.history(phieu()));
    act(() => result.current.dialogs.closeHistory());
    expect(onChanged).toHaveBeenCalledTimes(4);
  });

  it('dừng lặp lại ghi ngay (như danh sách); báo làm mới khi máy chủ XÁC NHẬN, lỗi thì không', async () => {
    let xong: (v: unknown) => void = () => {};
    m.stopRecurring.mockImplementation(() => new Promise((resolve) => { xong = resolve; }));
    const { result, onChanged } = setup([phieu()]);
    act(() => result.current.stopRecurring('v-1'));
    expect(m.stopRecurring).toHaveBeenCalledWith('v-1');
    expect(onChanged).not.toHaveBeenCalled();
    await act(async () => { xong({ id: 'v-1', changed: true }); });
    expect(onChanged).toHaveBeenCalledTimes(1);
    m.stopRecurring.mockRejectedValue(new Error('hết quyền'));
    await act(async () => { result.current.stopRecurring('v-1'); });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('sổ quỹ chưa tải: hộp Duyệt KHÔNG xoá lý do người dùng đang gõ khi render lại', () => {
    m.accounts = undefined;
    const { result, rerender } = setup([phieu()]);
    act(() => result.current.approve(phieu()));
    act(() => result.current.dialogs.approve.setReason('lý do đang gõ dở'));
    rerender();
    rerender();
    expect(result.current.dialogs.approve.reason).toBe('lý do đang gõ dở');
  });
});

describe('Hoàn tác / Duyệt và Chi / Chi phiếu đã duyệt / Huỷ cả đợt', () => {
  it('hoàn tác: gửi đúng sổ của bút toán + lý do; phiếu hoa hồng thì bắt lý do 8–2000 ký tự', async () => {
    const daChi = phieu({ approval_status: 'APPROVED', posting_status: 'POSTED' });
    const { result, onChanged } = setup([daChi]);
    act(() => result.current.reverse(daChi));
    act(() => result.current.dialogs.reverse.setReason('chi nhầm sổ'));
    await act(async () => { await result.current.dialogs.reverse.confirm(); });
    expect(m.reverse).toHaveBeenCalledWith({ voucherId: 'v-1', cashbookId: 'acc-1', reason: 'chi nhầm sổ', isCommission: false });
    expect(onChanged).toHaveBeenCalledTimes(1);

    const hoaHong = phieu({ approval_status: 'APPROVED', posting_status: 'POSTED', system_source: 'contract.commission' });
    act(() => result.current.reverse(hoaHong));
    await act(async () => { await result.current.dialogs.reverse.confirm(); });
    expect(m.reverse).toHaveBeenCalledTimes(1);
    expect(result.current.dialogs.actionError).toMatch(/lý do hoàn tác hoa hồng/);
  });

  it('Duyệt và Chi (hộp ghi sổ) xong ⇒ đóng cả hộp duyệt lẫn hộp ghi sổ, báo làm mới', async () => {
    const { result, onChanged } = setup([phieu()]);
    act(() => result.current.approve(phieu()));
    await act(async () => { await result.current.dialogs.approve.openApproveAndPost(); });
    expect(result.current.dialogs.approveAndPost.open).toBe(true);
    const input = { subjectId: 'v-1' } as Parameters<typeof result.current.dialogs.approveAndPost.submit>[0];
    await act(async () => { await result.current.dialogs.approveAndPost.submit(input); });
    expect(m.approveAndPost).toHaveBeenCalledWith(input);
    expect(result.current.dialogs.approveAndPost.open).toBe(false);
    expect(result.current.anyOpen).toBe(false);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('Chi phiếu đã duyệt: lỗi máy chủ để hộp ghi sổ tự báo (không nuốt), không báo làm mới', async () => {
    const daDuyet = phieu({ approval_status: 'APPROVED' });
    m.postApproved.mockRejectedValue(new Error('không giữ sổ'));
    const { result, onChanged } = setup([daDuyet]);
    act(() => result.current.postApproved(daDuyet));
    const input = { subjectId: 'v-1' } as Parameters<typeof result.current.dialogs.postApproved.submit>[0];
    await expect(result.current.dialogs.postApproved.submit(input)).rejects.toThrow('không giữ sổ');
    expect(result.current.anyOpen).toBe(true);
    expect(onChanged).not.toHaveBeenCalled();
  });

  // Đợt 5: bấm lại thì đọc lại phiếu còn hiệu lực của đợt và chỉ huỷ phần còn, nên không khoá đợt tới khi tải lại trang.
  it('huỷ cả đợt chưa xong hết ⇒ báo số phiếu, không khoá thao tác tiếp trên đợt, vẫn báo làm mới', async () => {
    m.cancelBatch.mockResolvedValue({ count: 2, failures: [{ id: 'x' }] });
    const { result, onChanged } = setup([]);
    act(() => result.current.cancelBatch('b-1'));
    act(() => result.current.dialogs.cancelBatch.setReason('nhập trùng cả đợt'));
    await act(async () => { await result.current.dialogs.cancelBatch.confirm(); });
    expect(m.cancelBatch).toHaveBeenCalledWith({ batchId: 'b-1', reason: 'nhập trùng cả đợt' });
    expect(result.current.dialogs.actionError).toMatch(/Đã huỷ 2 phiếu; 1 phiếu chưa hoàn tất/);
    expect(result.current.dialogs.blockedVoucherId).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});

// Đợt 2 sổ tổng: phiếu chi lợi nhuận / lương điều hành lập theo sổ tổng chỉ huỷ bằng hộp riêng có lý do (E6)
// và chỉ chi từ đúng sổ quỹ lúc lập (chốt F1 ACCOUNT_LOCKED).
describe('Phiếu chi theo sổ tổng', () => {
  const soTong = (p: Partial<IncomeExpenseWithRelations> = {}) => phieu({
    system_source: 'profit.ledger_payout', code: 'PC-9', name: 'Chia lợi nhuận: Cổ đông 1', total_amount: 300,
    account_name: 'Quỹ tiền mặt', ...p,
  });

  it('Huỷ ⇒ mở hộp sổ tổng với đúng trạng thái đang thấy; KHÔNG đi thang huỷ thường; hộp tính vào anyOpen', () => {
    const v = soTong({ approval_status: 'APPROVED', posting_status: 'POSTED' });
    const { result } = setup([]);
    // Phiếu mở từ màn khác (không nằm trong `vouchers`): vẫn nhận ra nhờ phiếu đi kèm lời gọi.
    act(() => result.current.cancel('v-1', 'EXPENSE', v));
    expect(result.current.dialogs.cancel.target).toBeNull();
    expect(result.current.dialogs.profitCancel.target).toEqual({
      voucherId: 'v-1', organizationId: 'org-1', kind: 'SHAREHOLDER', code: 'PC-9', amount: 300,
      approvalStatus: 'APPROVED', postingStatus: 'POSTED', subjectName: 'Chia lợi nhuận: Cổ đông 1', accountName: 'Quỹ tiền mặt',
    });
    expect(result.current.anyOpen).toBe(true);
    act(() => result.current.dialogs.profitCancel.close());
    expect(result.current.anyOpen).toBe(false);
    expect(m.cancelFlex).not.toHaveBeenCalled();
    expect(m.cancelLegacy).not.toHaveBeenCalled();
  });

  it('chỉ có mã phiếu (danh sách cũ gọi hai tham số) ⇒ tra trong trang; lương điều hành ⇒ MANAGER', () => {
    const { result } = setup([soTong({ system_source: 'profit.manager_salary' })]);
    act(() => result.current.cancel('v-1', 'EXPENSE'));
    expect(result.current.dialogs.profitCancel.target?.kind).toBe('MANAGER');
    expect(result.current.dialogs.cancel.target).toBeNull();
  });

  it('phiếu nguồn cũ (profit.distribution) vẫn đi thang huỷ thường', () => {
    const { result } = setup([]);
    act(() => result.current.cancel('v-1', 'EXPENSE', soTong({ system_source: 'profit.distribution' })));
    expect(result.current.dialogs.cancel.target).toBe('v-1');
    expect(result.current.dialogs.profitCancel.target).toBeNull();
  });

  it('huỷ xong (hộp báo onCancelled) ⇒ báo làm mới màn gọi', () => {
    const { result, onChanged } = setup([]);
    act(() => result.current.dialogs.profitCancel.onCancelled());
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('Chi phiếu đã duyệt: hộp Thu/Chi chỉ chào ĐÚNG sổ lúc lập; không giữ sổ đó ⇒ rỗng; phiếu thường chào mọi sổ đang giữ', () => {
    m.books = [{ id: 'acc-1', name: 'Quỹ tiền mặt' }, { id: 'acc-2', name: 'Ngân hàng' }];
    const daDuyet = soTong({ approval_status: 'APPROVED', posting_status: 'UNPOSTED' });
    const { result } = setup([daDuyet]);
    act(() => result.current.postApproved(daDuyet));
    expect(result.current.dialogs.postApproved.cashbookLocked).toBe(true);
    expect(result.current.dialogs.postApproved.cashbookOptions.map((b) => b.id)).toEqual(['acc-1']);
    act(() => result.current.dialogs.postApproved.close());
    act(() => result.current.postApproved({ ...daDuyet, account_id: 'acc-khac' }));
    expect(result.current.dialogs.postApproved.cashbookOptions).toEqual([]);
    act(() => result.current.dialogs.postApproved.close());
    act(() => result.current.postApproved(phieu({ approval_status: 'APPROVED' })));
    expect(result.current.dialogs.postApproved.cashbookLocked).toBe(false);
    expect(result.current.dialogs.postApproved.cashbookOptions.map((b) => b.id)).toEqual(['acc-1', 'acc-2']);
  });

  // 19/11/2026: chủ tự duyệt phiếu sổ tổng mình lập ngay ở Thu chi ⇒ "Duyệt và Chi…" cũng khoá đúng sổ lúc lập.
  it('Duyệt và Chi phiếu sổ tổng: hộp ghi sổ chỉ chào ĐÚNG sổ lúc lập; không giữ sổ đó ⇒ rỗng; phiếu thường chào mọi sổ đang giữ', () => {
    m.books = [{ id: 'acc-1', name: 'Quỹ tiền mặt' }, { id: 'acc-2', name: 'Ngân hàng' }];
    const choDuyet = soTong();
    const { result } = setup([choDuyet]);
    act(() => result.current.approve(choDuyet));
    expect(result.current.dialogs.approveAndPost.cashbookLocked).toBe(true);
    expect(result.current.dialogs.approveAndPost.cashbookOptions.map((b) => b.id)).toEqual(['acc-1']);
    act(() => result.current.dialogs.approve.close());
    act(() => result.current.approve({ ...choDuyet, account_id: 'acc-khac' }));
    expect(result.current.dialogs.approveAndPost.cashbookOptions).toEqual([]);
    act(() => result.current.dialogs.approve.close());
    act(() => result.current.approve(phieu()));
    expect(result.current.dialogs.approveAndPost.cashbookLocked).toBe(false);
    expect(result.current.dialogs.approveAndPost.cashbookOptions.map((b) => b.id)).toEqual(['acc-1', 'acc-2']);
  });

  // Chủ chốt 25/11/2026 — duyệt MỘT đường ở Thu chi: hộp Duyệt làm việc màn Chờ duyệt từng làm cho phiếu sổ tổng.
  describe('Duyệt phiếu sổ tổng ngay ở hộp Duyệt của Thu chi', () => {
    it('chỉ đọc E7 cho phiếu sổ tổng; phiếu thường không đọc, không bị khoá', () => {
      const { result } = setup([phieu()]);
      act(() => result.current.approve(phieu()));
      expect(m.ledgerDetailIds.every((id) => id == null)).toBe(true);
      expect(result.current.dialogs.approve.ledger).toEqual({ isLedger: false, blocked: false, viewerReason: null });
      act(() => result.current.dialogs.approve.close());
      act(() => result.current.approve(soTong()));
      expect(m.ledgerDetailIds).toContain('v-1');
      expect(result.current.dialogs.approve.ledger.isLedger).toBe(true);
    });

    it('người khác lập (ca 3 phiếu tạm ứng kẹt 25/11): chủ duyệt được ⇒ gửi approve v2 đúng phiên bản, làm mới sổ tổng, báo làm mới', async () => {
      const choDuyet = soTong({ maker_user_id: 'u-giu-so' });
      const { result, onChanged } = setup([choDuyet]);
      act(() => result.current.approve(choDuyet));
      expect(result.current.dialogs.approve.ledger).toEqual({ isLedger: true, blocked: false, viewerReason: null });
      await act(async () => { await result.current.dialogs.approve.confirm(); });
      expect(m.approveV2).toHaveBeenCalledWith({ voucherId: 'v-1', expectedApprovalVersion: 3 });
      expect(m.invalidateLedger).toHaveBeenCalledTimes(1);
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(result.current.anyOpen).toBe(false);
    });

    it.each([
      { data: undefined, isError: false },
      { data: undefined, isError: true },
      { data: e7(), isError: true },
    ])('chưa đọc được số dư sổ tổng ⇒ khoá cả hai lệnh duyệt, kể cả khi cache còn dữ liệu', async (detail) => {
      m.ledgerDetail = detail;
      const choDuyet = soTong({ maker_user_id: 'u-giu-so' });
      const { result } = setup([choDuyet]);
      act(() => result.current.approve(choDuyet));
      expect(result.current.dialogs.approve.ledger.blocked).toBe(true);
      await act(async () => { await result.current.dialogs.approve.confirm(); });
      await act(async () => { await result.current.dialogs.approve.openApproveAndPost(); });
      expect(m.approveV2).not.toHaveBeenCalled();
      expect(m.selfCheck).not.toHaveBeenCalled();
      expect(result.current.dialogs.approveAndPost.open).toBe(false);
    });

    it.each(['FROZEN', 'LEGACY'])('luồng duyệt %s ⇒ khoá phiếu sổ tổng, không chạy lệnh duyệt cũ', async (workflow) => {
      m.routes.workflow = workflow;
      const voucher = soTong({ maker_user_id: 'u-giu-so' });
      const { result } = setup([voucher]);
      act(() => result.current.approve(voucher));
      expect(result.current.dialogs.approve.ledger.blocked).toBe(true);
      expect(result.current.dialogs.approve.ledger.viewerReason).toMatch(/luồng duyệt thu chi/i);
      await act(async () => { await result.current.dialogs.approve.confirm(); });
      await act(async () => { await result.current.dialogs.approve.openApproveAndPost(); });
      expect(result.current.dialogs.approveAndPost.open).toBe(false);
      expect(m.revise).not.toHaveBeenCalled();
      expect(m.approveLegacy).not.toHaveBeenCalled();
      expect(m.approveV2).not.toHaveBeenCalled();
    });

    it('máy chủ chắc chắn từ chối (sổ tổng đóng băng, phiếu chết, người nhận đã xoá, lương điều hành vượt) ⇒ khoá', () => {
      const choDuyet = soTong({ maker_user_id: 'u-giu-so' });
      for (const detail of [
        e7({ route: 'FROZEN' }),
        e7({ voucher: { is_live: false } }),
        e7({ voucher: { approval_status: 'APPROVED' } }),
        e7({ subject: { is_deleted: true } }),
        e7({ subject: { kind: 'MANAGER' }, now: { advance: 50, within: 250 } }),
      ]) {
        m.ledgerDetail = { data: detail, isError: false };
        const { result, unmount } = setup([choDuyet]);
        act(() => result.current.approve(choDuyet));
        expect(result.current.dialogs.approve.ledger.blocked).toBe(true);
        // Lý do của sổ tổng nằm trong thẻ số dư — không phải lý do của người xem.
        expect(result.current.dialogs.approve.ledger.viewerReason).toBeNull();
        unmount();
      }
    });

    it.each(['OWNER', 'CUSTODIAN_ADVANCE', 'CUSTODIAN_FOR_PAYEE'] as const)(
      'người có đủ quyền tự duyệt phiếu tạm ứng đã lập dưới vai trò %s', async (makerKind) => {
        m.ledgerDetail = { data: e7({ makerKind }), isError: false };
        const voucher = soTong({ maker_user_id: 'u-1' });
        const { result } = setup([voucher]);
        act(() => result.current.approve(voucher));
        expect(result.current.dialogs.approve.ledger).toEqual({ isLedger: true, blocked: false, viewerReason: null });
        await act(async () => { await result.current.dialogs.approve.confirm(); });
        expect(m.approveV2).toHaveBeenCalledTimes(1);
      },
    );

    it('thiếu quyền duyệt thu chi ở toà của phiếu ⇒ khoá kèm lý do (máy chủ đòi cả hai quyền)', () => {
      m.perms = { shareholder_profit: { distribute: { org_wide: true, building_ids: [] } } };
      const choDuyet = soTong({ maker_user_id: 'u-giu-so' });
      const { result } = setup([choDuyet]);
      act(() => result.current.approve(choDuyet));
      expect(result.current.dialogs.approve.ledger.blocked).toBe(true);
      expect(result.current.dialogs.approve.ledger.viewerReason).toMatch(/Cần thêm quyền duyệt thu chi ở toà của phiếu/);
    });

    it('máy chủ từ chối bằng mã chốt sổ tổng (quyền đã bị thu hồi) ⇒ hộp báo câu của sổ tổng, không phải câu chung', async () => {
      m.approveV2.mockRejectedValue(Object.assign(new Error('PROFIT_LEDGER_APPROVE_FORBIDDEN: cần quyền chi lợi nhuận'), { code: '42501' }));
      const choDuyet = soTong({ maker_user_id: 'u-giu-so' });
      const { result, onChanged } = setup([choDuyet]);
      act(() => result.current.approve(choDuyet));
      await act(async () => { await result.current.dialogs.approve.confirm(); });
      expect(result.current.dialogs.actionError).toMatch(/Bạn không có quyền duyệt khoản này/);
      expect(result.current.anyOpen).toBe(true);
      expect(m.invalidateLedger).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
    });

    it('số dư mất trong lúc tải ảnh ⇒ chặn cả hàm gửi đã nhận trước đó', async () => {
      const voucher = soTong({ maker_user_id: 'u-giu-so' });
      const { result, rerender } = setup([voucher]);
      act(() => result.current.approve(voucher));
      await act(async () => { await result.current.dialogs.approve.openApproveAndPost(); });
      const submit = result.current.dialogs.approveAndPost.submit;
      const input = { subjectId: voucher.id } as Parameters<typeof submit>[0];
      m.ledgerDetail = { data: e7(), isError: true };
      rerender();
      expect(result.current.dialogs.approveAndPost.blockReason).toMatch(/số dư/);
      await expect(submit(input)).rejects.toThrow(/số dư/);
      expect(m.approveAndPost).not.toHaveBeenCalled();
    });

    it('"Duyệt và Chi…" phiếu sổ tổng xong ⇒ làm mới sổ tổng; phiếu thường thì không', async () => {
      const choDuyet = soTong({ maker_user_id: 'u-giu-so' });
      const { result } = setup([choDuyet]);
      act(() => result.current.approve(choDuyet));
      await act(async () => { await result.current.dialogs.approve.openApproveAndPost(); });
      expect(result.current.dialogs.approveAndPost.open).toBe(true);
      const input = { subjectId: 'v-1' } as Parameters<typeof result.current.dialogs.approveAndPost.submit>[0];
      await act(async () => { await result.current.dialogs.approveAndPost.submit(input); });
      expect(m.invalidateLedger).toHaveBeenCalledTimes(1);
      act(() => result.current.approve(phieu()));
      await act(async () => { await result.current.dialogs.approve.openApproveAndPost(); });
      await act(async () => { await result.current.dialogs.approveAndPost.submit(input); });
      expect(m.invalidateLedger).toHaveBeenCalledTimes(1);
    });
  });

  // Review chéo 19/11: người lập có thể chính là người nhận — máy chủ chỉ cho tự Chi khi quyền chi phủ CẢ CÔNG TY.
  it('"Duyệt và Chi…" phiếu sổ tổng chỉ chào khi quyền chi đúng loại phủ cả công ty (cùng luật hộp chốt); phiếu thường như cũ', () => {
    const choDuyet = soTong();
    m.perms = { shareholder_profit: { distribute: { org_wide: false, building_ids: ['toa-ao'] } } };
    const { result, rerender } = setup([choDuyet]);
    act(() => result.current.approve(choDuyet));
    expect(result.current.dialogs.approve.v2ApproveOnly).toBe(true);
    expect(result.current.dialogs.approve.v2ApproveAndPost).toBe(false);
    act(() => result.current.dialogs.approve.close());
    act(() => result.current.approve(phieu()));
    expect(result.current.dialogs.approve.v2ApproveAndPost).toBe(true);
    act(() => result.current.dialogs.approve.close());
    m.perms = { shareholder_profit: { distribute: { org_wide: true, building_ids: [] } } };
    rerender();
    act(() => result.current.approve(choDuyet));
    expect(result.current.dialogs.approve.v2ApproveAndPost).toBe(true);
    act(() => result.current.dialogs.approve.close());
    // Lương điều hành xét quyền chi lương điều hành, không phải quyền chi lợi nhuận.
    act(() => result.current.approve(soTong({ system_source: 'profit.manager_salary' })));
    expect(result.current.dialogs.approve.v2ApproveAndPost).toBe(false);
  });
});

describe('duyệt hoa hồng của nhân viên hưởng lương — hỏi cách trả (22/12/2026)', () => {
  const hoaHong = (p: Partial<IncomeExpenseWithRelations> = {}) => phieu({ system_source: 'contract.commission', posting_mode: 'CASHBOOK', payer_name: 'NATHAN', ...p });
  const mo = (v = hoaHong()) => {
    const s = setup([v]);
    act(() => s.result.current.approve(v));
    return s;
  };
  const duyet = (s: ReturnType<typeof mo>) => act(async () => { await s.result.current.dialogs.approve.confirm(); });
  const chon = (s: ReturnType<typeof mo>, route: 'PAYROLL' | 'CASHBOOK') => act(() => s.result.current.dialogs.approve.payRoute.setValue(route));

  it('chưa chọn ⇒ không duyệt, không chuyển, báo ở đúng câu hỏi (cả Chỉ duyệt lẫn Duyệt và Chi)', async () => {
    const s = mo();
    expect(s.result.current.dialogs.approve.payRoute).toMatchObject({ staff: { staffId: 'nv-1' }, value: null, blockReason: null });
    await duyet(s);
    expect(s.result.current.dialogs.reasonError).toBe('approvePayRoute');
    await act(async () => { await s.result.current.dialogs.approve.openApproveAndPost(); });
    expect(s.result.current.dialogs.approveAndPost.open).toBe(false);
    expect(m.selfCheck).not.toHaveBeenCalled();
    expect(m.assign).not.toHaveBeenCalled();
    expect(m.approveV2).not.toHaveBeenCalled();
  });

  it('trả qua lương ⇒ chuyển phiếu TRƯỚC, rồi duyệt đúng phiên bản vừa chuyển', async () => {
    const s = mo();
    chon(s, 'PAYROLL');
    await duyet(s);
    expect(m.assign).toHaveBeenCalledWith(expect.objectContaining({ voucherId: 'v-1', managerId: 'nv-1', expectedVersion: 3 }));
    expect(String(m.assign.mock.calls[0][0].reason).length).toBeGreaterThanOrEqual(8);
    expect(m.approveV2).toHaveBeenCalledWith({ voucherId: 'v-1', expectedApprovalVersion: 4 });
    expect(m.assign.mock.invocationCallOrder[0]).toBeLessThan(m.approveV2.mock.invocationCallOrder[0]);
    expect(m.invalidateAssign).toHaveBeenCalled();
    expect(s.result.current.dialogs.approve.target).toBeNull();
  });

  it('trả qua lương ⇒ không mở được hộp Chi từ sổ quỹ', async () => {
    const s = mo();
    chon(s, 'PAYROLL');
    await act(async () => { await s.result.current.dialogs.approve.openApproveAndPost(); });
    expect(s.result.current.dialogs.approveAndPost.open).toBe(false);
  });

  it('chi từ sổ quỹ ⇒ duyệt như cũ, không chuyển phiếu', async () => {
    const s = mo();
    chon(s, 'CASHBOOK');
    await duyet(s);
    expect(m.assign).not.toHaveBeenCalled();
    expect(m.approveV2).toHaveBeenCalledWith({ voucherId: 'v-1', expectedApprovalVersion: 3 });
  });

  it('chuyển phiếu lỗi ⇒ KHÔNG duyệt, báo lỗi trong hộp', async () => {
    m.assign.mockRejectedValue(new Error('Không có quyền'));
    const s = mo();
    chon(s, 'PAYROLL');
    await duyet(s);
    expect(m.approveV2).not.toHaveBeenCalled();
    expect(s.result.current.dialogs.actionError).toBeTruthy();
    expect(s.result.current.dialogs.approve.target).not.toBeNull();
    expect(s.onChanged).toHaveBeenCalled();
  });

  it('đã chuyển mà duyệt lỗi ⇒ đóng hộp bản cũ, báo rõ phiếu đã chuyển nhưng chưa duyệt', async () => {
    m.approveV2.mockRejectedValue(new Error('lỗi duyệt'));
    const s = mo();
    chon(s, 'PAYROLL');
    await duyet(s);
    expect(String(m.toastError.mock.calls[0][0])).toContain('đã chuyển sang trả qua lương nhưng chưa duyệt');
    expect(s.result.current.dialogs.approve.target).toBeNull();
    expect(s.onChanged).toHaveBeenCalled();
  });

  it('đóng hộp khi đang chuyển ⇒ không duyệt ngầm, báo phiếu đã chuyển', async () => {
    let xong!: (v: unknown) => void;
    m.assign.mockReturnValue(new Promise((r) => { xong = r; }));
    const s = mo();
    chon(s, 'PAYROLL');
    let cho!: Promise<unknown>;
    await act(async () => { cho = s.result.current.dialogs.approve.confirm(); await Promise.resolve(); await Promise.resolve(); });
    act(() => s.result.current.dialogs.approve.close());
    await act(async () => { xong({ approval_version: 4 }); await cho; });
    expect(m.approveV2).not.toHaveBeenCalled();
    expect(String(m.toastInfo.mock.calls[0][0])).toContain('chưa duyệt');
  });

  it('công ty luồng cũ: trả qua lương ⇒ chuyển rồi duyệt, không lưu đổi sổ quỹ chọn trong hộp', async () => {
    m.routes = { ...m.routes, workflow: 'LEGACY', posting: 'LEGACY' };
    m.accounts = [{ id: 'acc-1', name: 'A', is_virtual: false }, { id: 'acc-2', name: 'B', is_virtual: false }];
    const s = mo();
    act(() => s.result.current.dialogs.approve.setAccountId('acc-2'));
    chon(s, 'PAYROLL');
    await duyet(s);
    expect(m.revise).not.toHaveBeenCalled();
    expect(m.assign).toHaveBeenCalledTimes(1);
    expect(m.approveLegacy).toHaveBeenCalledWith({ id: 'v-1', expectedApprovalVersion: 4 });
  });

  it('chưa đọc được danh sách nhân viên hưởng lương ⇒ chưa cho duyệt, có đường thử lại', async () => {
    m.staff = { data: undefined, isError: true, refetch: vi.fn() };
    const s = mo();
    expect(s.result.current.dialogs.approve.payRoute).toMatchObject({ staff: null, failed: true });
    await duyet(s);
    expect(m.approveV2).not.toHaveBeenCalled();
    s.result.current.dialogs.approve.payRoute.retry();
    expect(m.staff.refetch).toHaveBeenCalled();
  });

  it('chưa đọc được phiếu có hỗ trợ tiền nhà hay không ⇒ chưa cho duyệt, thử lại đúng phần lỗi', async () => {
    const refetch = vi.fn();
    m.support = { data: undefined, isLoading: false, isError: true, refetch };
    const s = mo();
    expect(s.result.current.dialogs.approve.payRoute).toMatchObject({ staff: null, failed: true });
    await duyet(s);
    expect(m.approveV2).not.toHaveBeenCalled();
    s.result.current.dialogs.approve.payRoute.retry();
    expect(refetch).toHaveBeenCalled();
    expect(m.staff.refetch).not.toHaveBeenCalled();
  });

  it('phiếu có hỗ trợ tiền nhà ⇒ theo đúng người hưởng đã xác nhận, không khớp tên', () => {
    m.support = { data: { staff_id: null }, isLoading: false };
    expect(mo().result.current.dialogs.approve.payRoute.staff).toBeNull();
    m.support = { data: { staff_id: 'nv-1' }, isLoading: false };
    expect(mo(hoaHong({ payer_name: 'Tên khác' })).result.current.dialogs.approve.payRoute.staff).toMatchObject({ staffId: 'nv-1' });
  });

  it.each([
    ['môi giới bên ngoài', { payer_name: 'Công ty môi giới' }],
    ['phiếu đã ở sổ ảo của quản lý', { posting_mode: 'NON_CASH' as const, posting_status: 'NOT_APPLICABLE' as const }],
    ['phiếu chi thường cùng tên người nhận', { system_source: null }],
  ])('%s ⇒ không hỏi, duyệt như cũ', async (_ten, p) => {
    const s = mo(hoaHong(p));
    expect(s.result.current.dialogs.approve.payRoute.staff).toBeNull();
    await duyet(s);
    expect(m.assign).not.toHaveBeenCalled();
    expect(m.approveV2).toHaveBeenCalledWith({ voucherId: 'v-1', expectedApprovalVersion: 3 });
  });
});
