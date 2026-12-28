// CHI NGAY phiếu vừa lập ở hộp chốt chi lợi nhuận cổ đông, chi lương điều hành và tạm ứng lợi nhuận.
//
// Lệnh lập phiếu (shareholder_profit_settle_v1, manager_salary_payout_v1, shareholder_profit_advance_v1) đã LƯU phiếu ở
// Chưa chi trong giao dịch riêng. Người bấm giữ sổ quỹ của phiếu thì hook chi luôn ĐÚNG phiếu đó bằng cửa Chi chung của
// trang Thu chi (useThuChiChi), kèm ảnh chứng từ. Không giữ sổ hoặc thiếu quyền thì chỉ lập phiếu: phiếu nằm ở Chưa chi, chủ công
// ty bấm Chi sau. Hook KHÔNG tự toast: hộp nói theo trạng thái thật.

import { useCallback, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { DeferredEvidenceError, useDeferredPostingEvidence, type DeferredPostingEvidence } from '@/hooks/income-expenses/deferredPostingEvidence';
import { withDetailReadDeadline } from '@/hooks/income-expenses/detailRead';
import { useCustodianCashbooksV2 } from '@/hooks/income-expenses/financeV2Mutations';
import { invalidateProfitLedgerQueries } from '@/hooks/profit-ledger/useProfitLedgerMutations';
import { useInvalidateMoney } from '@/hooks/thu-chi/lamMoi';
import { useThuChiChi } from '@/hooks/thu-chi/useThuChiChi';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { FinancialWorkflowError } from '@/lib/financialWorkflowError';
import { loadIncomeExpenseDetails } from '@/lib/incomeExpenseDetailRpc';
import { canUse } from '@/lib/permissionCheck';
import { ledgerAwareVoucherFailure, profitLedgerMachineCode } from '@/lib/profitLedger/voucherFailure';
import type { ThuChiCanhBao } from '@/lib/thuChi/hopDong';
import { payoutPostAllowedAsPayee } from '@/lib/voucherActionRules';
import { beforeWrite } from '@/lib/beforeWrite';
import { voucherOutcomeUnknown } from '@/lib/voucherFeedback';

/** Khoá quyền chi của loại chủ thể: cổ đông ⇒ distribute, lương điều hành ⇒ pay_manager. */
export type OwnerPayoutRight = 'distribute' | 'pay_manager';

/** Chi luôn được từ sổ đã chọn hay không. `vuong` null: chi luôn; có chữ: chỉ lập phiếu, vì lý do đó. */
export interface OwnerPayoutCheck {
  vuong: string | null;
}

export interface OwnerPayoutTarget {
  voucherId: string;
  /** Công ty của phiếu: khoá chống gửi trùng gắn theo công ty này. */
  organizationId: string;
  /** Sổ quỹ đã chọn lúc lập (phiếu chia lợi nhuận chỉ chi được từ sổ này). */
  accountId: string;
  /** Ngày chi đã chọn lúc lập = ngày tiền ra khỏi sổ ('YYYY-MM-DD'). */
  postedOn: string;
}

/**
 * Lỗi dừng có câu cho người dùng (đọc lại phiếu không khớp…); lỗi máy chủ đi nguyên văn để hộp dịch.
 * `retryable` false: bấm Chi lại ở hộp vẫn ra đúng lỗi này (phiếu đã huỷ, sổ trên phiếu khác sổ đã chọn).
 */
export class OwnerPayoutStateError extends Error {
  override readonly name = 'OwnerPayoutStateError';
  constructor(message: string, readonly retryable = true) { super(message); }
}

/**
 * Lần chi hỏng, bấm lại ở hộp còn ý nghĩa không:
 *   RETRY: làm lại được (phiếu vừa đổi, máy chủ bận, thêm ảnh…);
 *   BLOCKED: từ chối vì quyền, người nhận không được tự chi, hoặc phiếu không còn chi được. Phiếu vẫn ở Chưa chi;
 *   RECONCILE: chưa rõ kết quả, phải mở phiếu ở trang Thu chi xem trước.
 */
export type OwnerPayoutFailureKind = 'RETRY' | 'BLOCKED' | 'RECONCILE';

export interface OwnerPayoutStepFailure {
  message: string;
  kind: OwnerPayoutFailureKind;
}

const codeOf = (error: unknown): string =>
  error && typeof error === 'object' ? String((error as { code?: unknown }).code ?? '') : '';

/** Từ chối chắc chắn vì quyền (42501), kể cả khi nằm trong `cause` của một lần từ chối chắc chắn. */
function isPermissionRejection(error: unknown): boolean {
  if (codeOf(error) === '42501') return true;
  return error instanceof FinancialWorkflowError && error.outcome === 'failure' && codeOf(error.cause) === '42501';
}

/** Bấm Chi lại ở hộp được không: từ chối vì quyền hoặc chưa rõ kết quả thì khoá. */
export function ownerPayoutCanResume(failure: OwnerPayoutStepFailure | null): boolean {
  return failure?.kind === 'RETRY';
}

export function describeOwnerPayoutFailure(error: unknown): OwnerPayoutStepFailure {
  if (error instanceof OwnerPayoutStateError) return { message: error.message, kind: error.retryable ? 'RETRY' : 'BLOCKED' };
  if (error instanceof DeferredEvidenceError) return { message: error.message, kind: 'RETRY' };
  const message = ledgerAwareVoucherFailure(error, 'chi phiếu');
  if (voucherOutcomeUnknown(error)) return { message, kind: 'RECONCILE' };
  if (profitLedgerMachineCode(error) === 'PROFIT_LEDGER_PAYEE_SELF_POST' || isPermissionRejection(error)) return { message, kind: 'BLOCKED' };
  return { message, kind: 'RETRY' };
}

export interface OwnerPayoutPosting {
  evidence: DeferredPostingEvidence;
  /** Sổ này chi luôn được không; undefined: đang tải quyền hoặc danh sách sổ, chưa biết. */
  xet: (accountId: string | null | undefined) => OwnerPayoutCheck | undefined;
  cashbooksError: boolean;
  retryCashbooks: () => void;
  /** Gắn ảnh rồi chi đúng phiếu vừa lập. Trả các cảnh báo của lần chi (tiền vẫn đã vào sổ). */
  complete: (target: OwnerPayoutTarget) => Promise<readonly ThuChiCanhBao[]>;
  /** Đang gửi lệnh Chi. */
  pending: boolean;
}

export function useOwnerPayoutPosting(open: boolean, right: OwnerPayoutRight): OwnerPayoutPosting {
  const queryClient = useQueryClient();
  const lamMoiTien = useInvalidateMoney();
  const evidence = useDeferredPostingEvidence(open);
  const cashbooks = useCustodianCashbooksV2(open);
  const { data: perms } = useMyPermissions();
  // Máy chủ còn đòi quyền duyệt thu chi ở toà của phiếu với riêng tiền chia lợi nhuận. Hộp không biết mã toà trước khi lập (toà ảo
  // «Chung») nên hỏi «có quyền duyệt ở đâu đó»; máy chủ là chốt cuối.
  const canApprove = canUse(perms, 'income_expenses', 'approve');
  const postAllowedAsPayee = payoutPostAllowedAsPayee(perms, right);
  const chi = useThuChiChi({ scope: 'target', deferFeedback: true });
  const { mutateAsync: chiAsync } = chi;
  const { commitTo } = evidence;

  const custodianIds = useMemo(
    () => (cashbooks.data ? new Set(cashbooks.data.map((book) => book.id)) : null),
    [cashbooks.data],
  );
  const permsReady = !!perms;
  const xet = useCallback((accountId: string | null | undefined): OwnerPayoutCheck | undefined => {
    // Quyền chưa tải xong = chưa biết, không phải "không có quyền".
    if (!permsReady) return undefined;
    if (!canApprove) return { vuong: 'Tiền chia lợi nhuận phải do chủ công ty bấm Chi.' };
    if (!accountId || !custodianIds) return undefined;
    if (!custodianIds.has(accountId)) return { vuong: 'Bạn không giữ sổ này.' };
    if (!postAllowedAsPayee) return { vuong: `Quyền chi ${right === 'distribute' ? 'lợi nhuận' : 'lương điều hành'} của bạn chưa phủ cả công ty.` };
    return { vuong: null };
  }, [permsReady, custodianIds, canApprove, postAllowedAsPayee, right]);

  const { refetch } = cashbooks;
  const retryCashbooks = useCallback(() => { void refetch(); }, [refetch]);

  const complete = useCallback(async (target: OwnerPayoutTarget): Promise<readonly ThuChiCanhBao[]> => {
    try {
      // Mới đọc lại phiếu, chưa gắn ảnh cũng chưa gửi lệnh Chi: mất mạng ở đây thì bấm Chi lại được.
      const [detail] = await beforeWrite('chi phiếu', () => withDetailReadDeadline(loadIncomeExpenseDetails(target.organizationId, [target.voucherId])));
      if (!detail || detail.id !== target.voucherId || detail.organization_id !== target.organizationId) {
        throw new OwnerPayoutStateError('Chưa đọc lại được phiếu vừa lập. Bấm lại, hoặc mở phiếu ở trang Thu chi.');
      }
      if (detail.approval_status === 'CANCELLED') throw new OwnerPayoutStateError('Phiếu vừa lập đã bị huỷ, không chi được nữa.', false);
      // Người khác vừa chi, hoặc lượt trước đã xong mà chưa nhận được kết quả: không gửi lại.
      if (detail.posting_status === 'POSTED') return [];
      if (detail.account_id !== target.accountId) {
        throw new OwnerPayoutStateError('Sổ quỹ trên phiếu khác sổ đã chọn lúc lập. Mở phiếu ở trang Thu chi.', false);
      }
      const evidenceIds = await commitTo(target.voucherId, target.organizationId);
      if (evidenceIds.length === 0) throw new OwnerPayoutStateError('Chưa có ảnh nào tính là chứng từ. Thêm ảnh rồi bấm lại.');
      const ketQua = await chiAsync({
        voucherId: target.voucherId,
        cashbookId: target.accountId,
        postedOn: target.postedOn,
        evidenceIds,
        expectedApprovalVersion: detail.approval_version,
        expectedPostingVersion: detail.posting_version,
        organizationId: target.organizationId,
      });
      return ketQua.warnings;
    } finally {
      // Đổi số dư sổ tổng lẫn sổ quỹ: làm mới cả hai phía, kể cả khi hỏng giữa chừng.
      invalidateProfitLedgerQueries(queryClient);
      lamMoiTien();
    }
  }, [chiAsync, commitTo, lamMoiTien, queryClient]);

  return {
    evidence,
    xet,
    cashbooksError: cashbooks.isError,
    retryCashbooks,
    complete,
    pending: chi.isPending || evidence.committing,
  };
}
