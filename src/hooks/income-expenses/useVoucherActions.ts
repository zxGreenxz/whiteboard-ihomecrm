// MỘT bộ xử lý thao tác trên một phiếu thu chi: Duyệt / Duyệt và Thu-Chi / Thu-Chi phiếu đã
// duyệt / Hoàn tác ghi sổ / Huỷ duyệt / Huỷ / Khôi phục / Bản sao / Sửa / Bổ sung / Đánh dấu đã
// kiểm / Lịch sử / Dừng lặp / Huỷ cả đợt. Hộp xác nhận đi kèm: VoucherActionDialogs.
//
// Dời nguyên từ IncomeExpensePage (28/10/2026). Trước đó trang Thu chi máy tính và trang điện
// thoại mỗi trang tự chép một bản và đã lệch nhau (điện thoại thiếu hàng rào chi cổ đông, thiếu
// Huỷ duyệt…). Chủ chốt: "đừng để phân mảnh mất sự thống nhất" — mọi màn mở phiếu (Thu chi hai
// khổ, Báo cáo lợi nhuận) dùng đúng bộ này; sửa luồng nào thì sửa Ở ĐÂY.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { assignCommissionManager, invalidateAfterCommissionAssign } from "@/hooks/useCommissionManager";
import { useCommissionPayCandidate } from "@/hooks/income-expenses/commissionPayRoute";
import { COMMISSION_PAYROLL_REASON, COMMISSION_PAY_ROUTE_REQUIRED, type CommissionPayRoute } from "@/lib/commissionPayRoute";
import { isCommissionVoucher } from "@/lib/commissionIntervention";
import { isCommissionReasonValid } from "@/lib/commissionAudit";
import { useIncomeExpenseRevisions, useReviseIncomeExpense } from "@/hooks/income-expenses/revisions";
import { checkSelfApproveBeforeApprove, useSelfApproveGate } from "@/hooks/income-expenses/selfApproveGate";
import { focusFirstError } from "@/lib/formErrors";
import { voucherFailureMessage } from "@/lib/voucherFeedback";
import { FinancialAlreadyRecordedError } from "@/lib/financialWorkflow";
import { useAccounts } from "@/hooks/useAccounts";
import { useAuth } from "@/hooks/useAuth";
import {
  useCancelIncomeExpense,
  useRestoreIncomeExpense,
  useApproveVoucher,
  useUnapproveVoucher,
  useStopRecurring,
  useCancelIncomeExpenseBatch,
  type IncomeExpenseWithRelations,
} from "@/hooks/useIncomeExpenses";
import { accountChangeNeedsReason, approvalEditPatch, REVISION_REASON_MIN } from "@/lib/incomeExpenseRevision";
// Finance V2 (route-aware §9.6/§12): duyệt-only / duyệt+ghi sổ atomic khi org CANONICAL.
import { useFinanceV2Routes, canWriteWorkflow, canWritePosting } from "@/lib/financeV2Route";
import {
  useApproveIncomeExpenseV2,
  useApproveAndPostIncomeExpenseV2,
  usePostApprovedIncomeExpenseV2,
  useReversePostingV2,
  useCustodianCashbooksV2,
  useAttachPostingEvidence,
  useRemovePostingAttachment,
} from "@/hooks/income-expenses/financeV2Mutations";
// Đợt 4: hỏi-trước can_flex_cancel_v1 + writer huỷ-một-nhát có CAS hai version.
import { useFlexCancelEligibility, useCancelVoucherFlex, flexCancelGate } from "@/hooks/income-expenses/flexMutations";
// ĐỢT A: phiếu THU đi cửa riêng cancel_income_voucher_v1 (huỷ ở đâu cũng được, tự liên kết
// hoá đơn). Phiếu CHI giữ nguyên thang cũ — hai đường tách hẳn.
import {
  useIncomeCancelEligibility,
  useCancelIncomeVoucher,
  voucherCancelDecision,
} from "@/hooks/income-expenses/incomeVoucherCancel";
// Đợt 2 sổ tổng: phiếu chi lợi nhuận / lương điều hành lập theo sổ tổng chỉ huỷ bằng hộp riêng có lý
// do (E6) và chỉ chi từ đúng sổ quỹ lúc lập.
import { isProfitLedgerVoucher, type ProfitPayoutCancelTarget } from "@/lib/profitLedger/vouchers";
import { ledgerApproveAndPostAllowed, ledgerApproveBlockReason, profitCancelTargetFromVoucher } from "@/lib/voucherActionRules";
import { useMyPermissions } from "@/hooks/useMyPermissions";
// Một đường duyệt (chủ chốt 25/11/2026): phiếu chi theo sổ tổng duyệt ngay ở hộp Duyệt của Thu chi — hộp đọc E7 để hiện
// số dư sổ tổng và khoá xác nhận khi máy chủ chắc chắn từ chối (trước đây chỉ màn Chờ duyệt làm việc này).
import { useProfitLedgerPayoutDetail } from "@/hooks/profit-ledger/useProfitLedgerQueries";
import { invalidateProfitLedgerQueries } from "@/hooks/profit-ledger/useProfitLedgerMutations";
import { ledgerApprovalGate } from "@/lib/profitLedger/approvalGate";
import { ledgerAwareVoucherFailure } from "@/lib/profitLedger/voucherFailure";

export interface VoucherActionsOptions {
  /**
   * Phiếu đang hiện ở màn gọi (trang danh sách Thu chi, hoặc đúng một phiếu ở Báo cáo).
   * Dùng để tra loại / phiên bản khi thao tác chỉ có id (huỷ, khôi phục, huỷ duyệt) và để
   * hỏi máy chủ TRƯỚC phiếu nào huỷ được.
   */
  vouchers: readonly IncomeExpenseWithRelations[];
  /**
   * Gọi sau mỗi thao tác đã ghi (hoặc có thể đã ghi: đóng form sửa / bản sao / bổ sung /
   * đánh dấu đã kiểm). Hook ghi của Thu chi đã tự làm mới khoá `income-expenses`; màn khác
   * dùng chỗ này để làm mới số riêng của nó.
   */
  onChanged?: () => void;
}

/**
 * Hỏi máy chủ TRƯỚC phiếu nào huỷ được — MỘT chỗ cho trang Thu chi và hộp phiếu con của Phiếu
 * tổng (phiếu con không nằm trong trang danh sách nên trang không hỏi hộ được; thiếu câu trả lời
 * thì nút Huỷ rơi về luật quyền chung và ẩn với người lập phiếu không có quyền huỷ).
 */
export function useVoucherCancelEligibility(vouchers: readonly IncomeExpenseWithRelations[]) {
  // Đợt 4 — can_flex_cancel_v1. Danh sách id phải dựng bằng useMemo: queryKey băm từ mảng đã
  // sort, mảng mới mỗi render vẫn cùng key nhưng effect của react-query thì chạy lại vô ích.
  const flexCancelIds = useMemo(
    () => vouchers.filter((v) => v.approval_status !== "CANCELLED").map((v) => v.id),
    [vouchers],
  );
  const { data: cancelEligibility, isFetching: checkingFlex } = useFlexCancelEligibility(flexCancelIds);

  // ĐỢT A: phiếu THU hỏi reader riêng (can_cancel_income_voucher_v1) — nó biết cả thứ tự LIFO
  // của đợt thu lẫn tiền thừa đã cấn đi đâu, những thứ reader của phiếu chi không có khái niệm.
  const incomeCancelIds = useMemo(
    () => vouchers.filter((v) => v.type === "INCOME" && v.approval_status !== "CANCELLED").map((v) => v.id),
    [vouchers],
  );
  const { data: incomeCancelEligibility, isFetching: checkingIncome } = useIncomeCancelEligibility(incomeCancelIds);
  return { cancelEligibility, incomeCancelEligibility, checkingFlex, checkingIncome };
}

type ChildCancelEligibility = Pick<ReturnType<typeof useVoucherCancelEligibility>, "cancelEligibility" | "incomeCancelEligibility">;

export function useVoucherActions({ vouchers, onChanged }: VoucherActionsOptions) {
  const queryClient = useQueryClient();
  const onChangedRef = useRef(onChanged);
  useEffect(() => { onChangedRef.current = onChanged; }, [onChanged]);
  const changed = useCallback(() => { onChangedRef.current?.(); }, []);

  const [editingVoucher, setEditingVoucher] = useState<IncomeExpenseWithRelations | null>(null);
  // Tạo bản sao từ phiếu đã huỷ: mở form TẠO MỚI prefill toàn bộ (kể cả ảnh).
  const [copyVoucher, setCopyVoucher] = useState<IncomeExpenseWithRelations | null>(null);
  const [quickEditVoucher, setQuickEditVoucher] = useState<IncomeExpenseWithRelations | null>(null);
  const [verifyVoucher, setVerifyVoucher] = useState<IncomeExpenseWithRelations | null>(null);
  // Đợt 4: màn đọc lại mốc lập/duyệt/huỷ + nhật ký thay đổi trước/sau.
  const [historyVoucher, setHistoryVoucher] = useState<IncomeExpenseWithRelations | null>(null);
  // Giữ đúng trạng thái và hai phiên bản người dùng đã xem khi bấm Huỷ. Hộp phiếu con
  // đóng ngay sau khi bấm, còn danh sách lẻ có thể trống hoặc tải lại trong lúc xác nhận.
  const [cancelSelection, setCancelSelection] = useState<{
    id: string;
    type?: string | null;
    voucher?: IncomeExpenseWithRelations;
    childEligibility?: ChildCancelEligibility;
  } | null>(null);
  const cancelTarget = cancelSelection?.id ?? null;
  // Phiếu chi theo sổ tổng: hộp huỷ riêng (ProfitPayoutCancelDialog), không đi thang huỷ thường.
  const [profitCancelTarget, setProfitCancelTarget] = useState<ProfitPayoutCancelTarget | null>(null);
  // Huỷ phiếu ĐÃ CHI: cảnh báo hoàn-tác-tiền + lý do (ghi vào reversal).
  const [cancelReason, setCancelReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [blockedVoucherId, setBlockedVoucherId] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<string | null>(null);
  const [approveTarget, setApproveTarget] = useState<IncomeExpenseWithRelations | null>(null);
  const approveHistoryQuery = useIncomeExpenseRevisions(approveTarget?.id);
  const approveHistoryBlocked = !!approveTarget && (approveHistoryQuery.isError || approveHistoryQuery.isLoading || approveHistoryQuery.data === undefined);
  // Câu 25: hộp xác nhận là MỘT chỗ cho mọi nơi bấm Duyệt (dòng danh sách, hộp chi tiết, hộp đợt).
  const approveSelfGate = useSelfApproveGate(approveTarget?.id, !!approveTarget);
  // Đang hỏi lại cổng ngay trước khi lưu/duyệt ⇒ khoá các nút của hộp, không bấm hai lần lúc chờ.
  const [selfApproveChecking, setSelfApproveChecking] = useState(false);
  // Duyệt phiếu: cho bổ sung/đổi sổ quỹ + đính kèm ngay trước khi ghi vào tồn quỹ.
  const [approveAccountId, setApproveAccountId] = useState<string>("");
  const [approveAttachments, setApproveAttachments] = useState<string[]>([]);
  // Đổi từ sổ này sang sổ khác ngay trước khi duyệt = một lần sửa phiếu ⇒ cần lý do.
  const [approveReason, setApproveReason] = useState("");
  // Hoa hồng của nhân viên hưởng lương (chủ chốt 22/12/2026): người duyệt chọn trả qua lương hay chi từ sổ quỹ,
  // không chọn sẵn. "Qua lương" = chuyển phiếu sang sổ ảo của quản lý TRƯỚC rồi mới duyệt.
  const commissionPay = useCommissionPayCandidate(approveTarget);
  const [approvePayRoute, setApprovePayRoute] = useState<CommissionPayRoute | null>(null);
  const [movingToPayroll, setMovingToPayroll] = useState(false);
  useEffect(() => { setApprovePayRoute(null); }, [approveTarget?.id]);
  const payrollStaff = commissionPay.staff;
  const viaPayroll = !!payrollStaff && approvePayRoute === "PAYROLL";
  const [unapproveTarget, setUnapproveTarget] = useState<string | null>(null);
  // V2: mở Posting dialog "Duyệt và Chi/Thu" (chỉ khi route CANONICAL).
  const [approveAndPostOpen, setApproveAndPostOpen] = useState(false);
  // V2 §12.3: Thu/Chi phiếu ĐÃ DUYỆT-CHƯA GHI SỔ (CUSTODIAN, không cần quyền duyệt).
  const [postApprovedTarget, setPostApprovedTarget] = useState<IncomeExpenseWithRelations | null>(null);
  // Mô hình 2 nút: HOÀN TÁC phiếu đã ghi sổ (kèm lý do).
  const [reverseTarget, setReverseTarget] = useState<IncomeExpenseWithRelations | null>(null);
  const [reverseReason, setReverseReason] = useState("");
  const [cancelBatchTarget, setCancelBatchTarget] = useState<string | null>(null);
  const [lifecycleReason, setLifecycleReason] = useState("");
  const [batchCancelReason, setBatchCancelReason] = useState("");
  useEffect(() => { setLifecycleReason(""); setActionError(null); }, [restoreTarget]);
  useEffect(() => { setBatchCancelReason(""); setActionError(null); }, [cancelBatchTarget]);

  const cancelMutation = useCancelIncomeExpense();
  const flexCancelMutation = useCancelVoucherFlex();
  const cancelIncomeMutation = useCancelIncomeVoucher();
  const restoreMutation = useRestoreIncomeExpense();
  const cancelBatchMutation = useCancelIncomeExpenseBatch();
  const approveMutation = useApproveVoucher();
  const unapproveMutation = useUnapproveVoucher();
  const reviseMutation = useReviseIncomeExpense();
  const stopRecurringMutation = useStopRecurring();

  // Mảng rỗng CỐ ĐỊNH khi sổ quỹ chưa về: `= []` mới mỗi lần render làm effect nạp hộp Duyệt chạy lại
  // liên tục, xoá cả lý do người dùng đang gõ (review độc lập 28/10/2026).
  const { data: accountsData } = useAccounts();
  const accounts = useMemo(() => accountsData ?? [], [accountsData]);
  const { data: authUser } = useAuth();
  // Dán ảnh trong hộp thoại Thu/Chi = đính ảnh lên phiếu rồi nhận nó làm chứng từ — nhờ vậy ảnh
  // hiện luôn ở dòng thu chi (chủ báo 27/08/2026).
  const attachPostingEvidence = useAttachPostingEvidence();
  const removePostingAttachment = useRemovePostingAttachment();

  // Finance V2 route-aware (§9.6): org CANONICAL → duyệt-only không đổi tồn quỹ, "Duyệt và
  // Chi/Thu" đi qua Posting dialog atomic. Mặc định LEGACY giữ flow cũ.
  const v2Routes = useFinanceV2Routes();
  const approveOrgRoutes = v2Routes.getOrg(
    (approveTarget as { organization_id?: string } | null)?.organization_id ?? null,
  );
  const v2ApproveOnly = canWriteWorkflow(approveOrgRoutes);
  // Phiếu chi sổ tổng (chủ tự duyệt phiếu mình lập, có thể chính mình là người nhận): "Duyệt và Chi…" chỉ khi được Chi kể
  // cả khi là người nhận — cùng luật hộp chốt (quyền chi phủ cả công ty), không hứa nút máy chủ sẽ từ chối.
  const { data: myPerms } = useMyPermissions();
  const v2ApproveAndPost = v2ApproveOnly && canWritePosting(approveOrgRoutes)
    && (!approveTarget || ledgerApproveAndPostAllowed(approveTarget, myPerms));
  const approveV2Mutation = useApproveIncomeExpenseV2();
  const approveAndPostV2Mutation = useApproveAndPostIncomeExpenseV2();
  const postApprovedV2Mutation = usePostApprovedIncomeExpenseV2();
  const reversePostingV2Mutation = useReversePostingV2();
  const { data: custodianBooks = [], isError: cashbookError, refetch: retryCashbooks } = useCustodianCashbooksV2(
    approveAndPostOpen || !!postApprovedTarget,
  );
  // Phiếu chi theo sổ tổng chỉ chi được từ ĐÚNG sổ quỹ đã chọn lúc lập (chốt F1 ACCOUNT_LOCKED): hộp
  // Thu/Chi chỉ chào sổ đó, và chỉ khi người bấm đang giữ nó.
  const postApprovedLedger = !!postApprovedTarget && isProfitLedgerVoucher(postApprovedTarget.system_source);
  const postApprovedBooks = useMemo(
    () => (postApprovedLedger ? custodianBooks.filter((book) => book.id === postApprovedTarget?.account_id) : custodianBooks),
    [postApprovedLedger, custodianBooks, postApprovedTarget?.account_id],
  );
  // Duyệt phiếu sổ tổng ngay ở Thu chi: "Duyệt và Chi…" cũng chỉ chi từ ĐÚNG sổ lúc lập, như nút Chi.
  const approveLedger = !!approveTarget && isProfitLedgerVoucher(approveTarget.system_source);
  const approveAndPostBooks = useMemo(
    () => (approveLedger ? custodianBooks.filter((book) => book.id === approveTarget?.account_id) : custodianBooks),
    [approveLedger, custodianBooks, approveTarget?.account_id],
  );
  // Hộp Duyệt của phiếu sổ tổng đọc E7 (cùng cache với thẻ số dư ProfitLedgerApprovalNote) và KHOÁ xác nhận khi: chưa
  // thấy số dư; máy chủ chắc chắn từ chối (sổ tổng chưa bật / đóng băng, phiếu chết, người nhận đã xoá, lương điều hành
  // vượt — ledgerApprovalGate); hoặc người xem thiếu quyền duyệt tại toà của phiếu. Máy chủ vẫn là chốt cuối.
  const approveLedgerDetail = useProfitLedgerPayoutDetail(approveLedger ? approveTarget?.id : null);
  const ledgerDetail = approveLedgerDetail.isError ? undefined : approveLedgerDetail.data;
  const approveLedgerGate = approveLedger && ledgerDetail ? ledgerApprovalGate(ledgerDetail) : null;
  const workflowBlockReason = approveLedger && !v2ApproveOnly ? "Luồng duyệt thu chi của công ty chưa mở cho phiếu sổ tổng." : null;
  const approveLedgerViewerReason = workflowBlockReason ?? (approveLedger && approveTarget
    ? ledgerApproveBlockReason(approveTarget, myPerms)
    : null);
  const approveLedgerReason = approveLedgerViewerReason ?? approveLedgerGate?.blockReason
    ?? (approveLedger && !approveLedgerGate ? "Chưa đọc được số dư sổ tổng của phiếu." : null);
  const approveLedgerBlocked = !!approveLedgerReason;
  const approvalBlockReason = approveLedgerReason
    ?? (approveHistoryBlocked ? "Chưa đọc được lịch sử sửa phiếu. Kiểm tra lại trước khi duyệt." : null)
    ?? commissionPay.blockReason;
  const postBlockReason = approvalBlockReason
    ?? (approveLedger && !v2ApproveAndPost ? "Chưa thể duyệt và chi từ sổ quỹ này." : null)
    ?? (viaPayroll ? "Hoa hồng trả qua lương không chi từ sổ quỹ." : null);
  // Sau khi chờ cổng tự duyệt hoặc tải chứng từ, kiểm lại đúng phiếu và trạng thái mới nhất trước khi ghi.
  const approvalState = useRef({ id: approveTarget?.id, approvalBlockReason, postBlockReason });
  useLayoutEffect(() => {
    approvalState.current = { id: approveTarget?.id, approvalBlockReason, postBlockReason };
    return () => { approvalState.current.id = undefined; };
  }, [approveTarget?.id, approvalBlockReason, postBlockReason]);

  const { cancelEligibility, incomeCancelEligibility } = useVoucherCancelEligibility(vouchers);

  // Phiếu đang huỷ có ĐÃ GHI SỔ không (đổi lời cảnh báo + ô lý do).
  const cancelTargetVoucher = cancelSelection?.voucher;
  const unapproveTargetVoucher = vouchers.find((v) => v.id === unapproveTarget);
  const unapproveNeedsReason = !!unapproveTarget && (!unapproveTargetVoucher || isCommissionVoucher(unapproveTargetVoucher));
  const restoreTargetVoucher = vouchers.find((v) => v.id === restoreTarget);
  const restoreNeedsReason = !!restoreTarget && (!restoreTargetVoucher || isCommissionVoucher(restoreTargetVoucher));
  const cancelTargetPosted = cancelTargetVoucher?.posting_status === "POSTED";
  const cancelTargetIsIncome = cancelSelection?.type === "INCOME";
  // Phiếu con dùng đúng câu trả lời ở hộp chi tiết, kể cả khi trang lẻ cũng có cùng id.
  const eligibility = cancelSelection?.childEligibility ?? { cancelEligibility, incomeCancelEligibility };
  const incomeRow = cancelTarget ? eligibility.incomeCancelEligibility?.[cancelTarget] : undefined;
  const flexRow = cancelTarget ? eligibility.cancelEligibility?.[cancelTarget] : undefined;
  const decision = voucherCancelDecision({
    type: cancelSelection?.type,
    income: incomeRow,
    flexGate: flexCancelGate(flexRow),
  });
  const missingChildData = cancelSelection?.childEligibility && (
    (cancelTargetIsIncome ? incomeRow : flexRow)?.id !== cancelTarget ||
    (decision.useFlexWriter && (cancelTargetVoucher?.approval_version == null || cancelTargetVoucher.posting_version == null))
  );
  const cancelTargetGate = missingChildData
    ? { ...decision, canCancel: false, reason: "Chưa đủ dữ liệu để huỷ. Vui lòng mở lại phiếu." }
    : decision;

  const isShareholderPayout = !!approveTarget?.shareholder_id;
  const approvalAccounts = isShareholderPayout ? accounts.filter((account) => !account.is_virtual) : accounts;

  // Nạp giá trị hiện tại của phiếu mỗi khi mở hộp thoại duyệt.
  useEffect(() => {
    if (approveTarget) {
      const currentAccount = accounts.find((account) => account.id === approveTarget.account_id);
      setApproveAccountId(
        approveTarget.shareholder_id && currentAccount?.is_virtual ? "" : approveTarget.account_id ?? "",
      );
      setApproveAttachments(approveTarget.attachments ?? []);
      setApproveReason("");
      setActionError(null); setReasonError(null);
    }
  }, [accounts, approveTarget]);
  // Trả qua lương: phiếu rời sổ quỹ nên sổ chọn trong hộp không còn nghĩa — không lưu đổi sổ.
  const approveBookId = viaPayroll ? approveTarget?.account_id ?? "" : approveAccountId;
  const approveNeedsReason = !!approveTarget && (
    accountChangeNeedsReason(approveTarget.account_id, approveBookId) ||
    (isCommissionVoucher(approveTarget) && Object.keys(approvalEditPatch(approveTarget, { account_id: approveBookId, attachments: approveAttachments })).length > 0)
  );
  const approveReasonOk = approveReason.trim().length >= REVISION_REASON_MIN;

  // ── Mở hộp ────────────────────────────────────────────────────────────────
  const edit = useCallback((voucher: IncomeExpenseWithRelations) => { setEditingVoucher(voucher); }, []);
  const quickEdit = useCallback((voucher: IncomeExpenseWithRelations) => { setQuickEditVoucher(voucher); }, []);
  const verify = useCallback((voucher: IncomeExpenseWithRelations) => { setVerifyVoucher(voucher); }, []);
  const history = useCallback((voucher: IncomeExpenseWithRelations) => { setHistoryVoucher(voucher); }, []);
  const copy = useCallback((voucher: IncomeExpenseWithRelations) => { setCopyVoucher(voucher); }, []);
  const approve = useCallback((voucher: IncomeExpenseWithRelations) => { setApproveTarget(voucher); }, []);
  const postApproved = useCallback((voucher: IncomeExpenseWithRelations) => { setPostApprovedTarget(voucher); }, []);
  const reverse = useCallback((voucher: IncomeExpenseWithRelations) => { setReverseTarget(voucher); }, []);
  const unapprove = useCallback((id: string) => {
    setLifecycleReason(""); setActionError(null);
    setUnapproveTarget(id);
  }, []);
  // `voucher`: phiếu đang bấm (dòng danh sách / hộp chi tiết) — phiếu mở từ hộp đợt hay màn khác có thể
  // không nằm trong `vouchers`. Phiếu sổ tổng KHÔNG BAO GIỜ rơi về thang huỷ thường.
  const cancel = useCallback((id: string, type?: string | null, voucher?: IncomeExpenseWithRelations, childEligibility?: ChildCancelEligibility) => {
    if ((voucher && voucher.id !== id) || (childEligibility && !voucher)) return;
    const row = voucher ?? vouchers.find((v) => v.id === id);
    if (row && isProfitLedgerVoucher(row.system_source)) {
      setProfitCancelTarget(profitCancelTargetFromVoucher(row));
      return;
    }
    setCancelSelection({ id, type: row?.type ?? type, voucher: row, childEligibility });
  }, [vouchers]);
  const restore = useCallback((id: string) => { setRestoreTarget(id); }, []);
  const cancelBatch = useCallback((batchId: string) => { setCancelBatchTarget(batchId); }, []);
  // Ghi ngay (không hộp xác nhận, như danh sách). Chờ promise chứ không dùng onSuccess của lượt gọi:
  // hộp chi tiết đóng ngay sau bấm nên màn gọi (vd Báo cáo LN) có thể đã gỡ, TanStack bỏ callback đó.
  // Lỗi đã được hook báo bằng toast.
  const { mutateAsync: stopRecurringAsync } = stopRecurringMutation;
  const stopRecurring = useCallback((id: string) => {
    void stopRecurringAsync(id).then(changed, () => undefined);
  }, [stopRecurringAsync, changed]);

  // ── Xác nhận ──────────────────────────────────────────────────────────────

  /** Hoa hồng của nhân viên hưởng lương mà chưa chọn cách trả ⇒ báo lỗi ở đúng câu hỏi, chưa làm gì. */
  const missingPayRoute = useCallback(() => {
    if (!payrollStaff || approvePayRoute) return false;
    setReasonError("approvePayRoute");
    void focusFirstError({ approvePayRoute: COMMISSION_PAY_ROUTE_REQUIRED });
    return true;
  }, [payrollStaff, approvePayRoute]);

  /**
   * Chuyển phiếu sang trả qua lương rồi trả phiên bản mới để duyệt tiếp. null = dừng (đã báo). Chuyển xong mà hộp đã
   * đóng thì KHÔNG duyệt: báo rõ phiếu đang ở đâu.
   */
  const moveToPayroll = useCallback(async (target: IncomeExpenseWithRelations, version: number): Promise<number | null> => {
    if (!payrollStaff) return null;
    setMovingToPayroll(true);
    try {
      const moved = await assignCommissionManager({
        voucherId: target.id, managerId: payrollStaff.staffId, expectedVersion: version, reason: COMMISSION_PAYROLL_REASON,
      });
      if (approvalState.current.id === target.id) return moved.approval_version;
      toast.info("Phiếu đã chuyển sang trả qua lương nhưng chưa duyệt. Mở lại phiếu để duyệt.");
    } catch (error) {
      setActionError(voucherFailureMessage(error, "chuyển phiếu sang trả qua lương"));
    } finally {
      setMovingToPayroll(false);
    }
    // Chuyển lỗi có thể là đã ghi mà mất phản hồi ⇒ vẫn làm mới danh sách và bảng lương.
    void invalidateAfterCommissionAssign(queryClient);
    changed();
    return null;
  }, [payrollStaff, queryClient, changed]);

  /** Đã chuyển sang trả qua lương nhưng bước duyệt hỏng: hộp đang giữ bản cũ của phiếu ⇒ đóng, mở lại là bản mới. */
  const movedButNotApproved = useCallback((error: unknown) => {
    setApproveTarget(null);
    toast.error(`Phiếu đã chuyển sang trả qua lương nhưng chưa duyệt xong. ${voucherFailureMessage(error, "duyệt phiếu")} Mở lại phiếu để duyệt tiếp.`);
    void invalidateAfterCommissionAssign(queryClient);
    changed();
  }, [queryClient, changed]);

  // Nếu người dùng đổi sổ quỹ hoặc thêm/bớt ảnh thì lưu trước — qua cửa sửa phiếu có lưu vết
  // (revise_pending_income_expense_v1) — rồi duyệt ĐÚNG phiên bản vừa sửa. Phiếu bị người khác
  // sửa giữa chừng ⇒ máy chủ trả 40001, không duyệt nhầm.
  const confirmApprove = useCallback(async () => {
    const target = approveTarget;
    if (!target) return;
    if (blockedVoucherId === target.id || approvalBlockReason || missingPayRoute()) return;
    if (!v2ApproveOnly && approveNeedsReason && !approveReasonOk) {
      setReasonError("approveReason");
      void focusFirstError({ approveReason: "Nhập lý do thay đổi có ít nhất 8 ký tự." });
      return;
    }
    setActionError(null);
    // Câu 25: hỏi lại máy chủ NGAY TRƯỚC khi lưu đổi sổ/ảnh hay duyệt — bị chặn thì không lưu gì
    // (bị chặn: ghi chú trong hộp tự hiện từ cache cổng; chưa kiểm được: báo lỗi ở đây).
    setSelfApproveChecking(true);
    const selfCheck = await checkSelfApproveBeforeApprove(queryClient, target.id);
    setSelfApproveChecking(false);
    if (approvalState.current.id !== target.id || approvalState.current.approvalBlockReason) return;
    if (!selfCheck.ok) {
      if (selfCheck.reason === "unverified") setActionError(selfCheck.message);
      return;
    }
    // V2 CANONICAL: duyệt-only qua RPC canonical — KHÔNG đổi tồn quỹ, không quick-update sổ/ảnh
    // (posting fields thuộc Posting dialog, §12.3). Không có fallback legacy.
    if (v2ApproveOnly) {
      let version = (target as { approval_version?: number }).approval_version ?? 1;
      if (viaPayroll) {
        const moved = await moveToPayroll(target, version);
        if (moved == null) return;
        version = moved;
      }
      try {
        await approveV2Mutation.mutateAsync({ voucherId: target.id, expectedApprovalVersion: version });
        if (viaPayroll) void invalidateAfterCommissionAssign(queryClient);
        // Duyệt phiếu sổ tổng đổi số dư sổ tổng: làm mới cả các màn sổ tổng.
        if (isProfitLedgerVoucher(target.system_source)) invalidateProfitLedgerQueries(queryClient);
        setApproveTarget(null);
        changed();
      } catch (error) {
        if (viaPayroll) { movedButNotApproved(error); return; }
        // Lỗi chốt sổ tổng (PROFIT_LEDGER_…) ra câu riêng; lỗi khác như cũ.
        // Đợt 5: duyệt V2 gửi lại đúng mã ở lần bấm sau (máy chủ trả kết quả cũ), nên không khoá phiếu tới khi tải lại trang.
        setActionError(ledgerAwareVoucherFailure(error, "duyệt phiếu"));
      }
      return;
    }
    const patch = approvalEditPatch(target, {
      account_id: approveBookId || null,
      attachments: approveAttachments,
    });
    let revisionSaved = false;
    let movedToPayroll = false;
    try {
      let version = target.approval_version;
      if (Object.keys(patch).length > 0) {
        const revised = await reviseMutation.mutateAsync({
          voucherId: target.id,
          expectedApprovalVersion: version,
          patch,
          reason: approveReason.trim() || null,
          silent: true,
        });
        version = revised.approval_version;
        revisionSaved = revised.changed !== false;
        if (approvalState.current.id !== target.id) {
          if (revisionSaved) changed();
          return;
        }
        if (approvalState.current.approvalBlockReason) {
          throw new Error(approvalState.current.approvalBlockReason);
        }
      }
      if (viaPayroll) {
        const moved = await moveToPayroll(target, version);
        if (moved == null) {
          if (revisionSaved) setBlockedVoucherId(target.id);
          return;
        }
        version = moved;
        movedToPayroll = true;
      }
      await approveMutation.mutateAsync({ id: target.id, expectedApprovalVersion: version });
      if (movedToPayroll) void invalidateAfterCommissionAssign(queryClient);
      setApproveTarget(null);
      changed();
    } catch (error) {
      if (movedToPayroll) { movedButNotApproved(error); return; }
      setActionError(revisionSaved
        ? `Đã lưu thay đổi của phiếu nhưng chưa hoàn tất duyệt. ${voucherFailureMessage(error, "duyệt phiếu")} Tải lại phiếu trước khi tiếp tục.`
        : voucherFailureMessage(error, "duyệt phiếu"));
      // Đã lưu sửa đổi thì hộp đang giữ phiên bản cũ: phải tải lại phiếu. Duyệt chưa rõ kết quả thì lần bấm sau tự đối chiếu.
      if (revisionSaved) setBlockedVoucherId(target.id);
      if (revisionSaved) changed();
    }
  }, [
    approveTarget,
    approveBookId,
    approveAttachments,
    viaPayroll, missingPayRoute, moveToPayroll, movedButNotApproved,
    approveReason,
    approveNeedsReason, approveReasonOk, blockedVoucherId, approvalBlockReason,
    approveMutation,
    reviseMutation,
    v2ApproveOnly,
    approveV2Mutation,
    queryClient,
    changed,
  ]);

  // "Duyệt và Thu/Chi…": kiểm cổng tự duyệt trước khi mở hộp ghi sổ (hộp đó nhận chứng từ
  // trước khi duyệt).
  const openApproveAndPost = useCallback(async () => {
    if (!approveTarget || postBlockReason || missingPayRoute()) return;
    setSelfApproveChecking(true);
    const selfCheck = await checkSelfApproveBeforeApprove(queryClient, approveTarget.id);
    setSelfApproveChecking(false);
    if (approvalState.current.id !== approveTarget.id || approvalState.current.postBlockReason) return;
    if (!selfCheck.ok) {
      if (selfCheck.reason === "unverified") setActionError(selfCheck.message);
      return;
    }
    setApproveAndPostOpen(true);
  }, [approveTarget, postBlockReason, missingPayRoute, queryClient]);

  const confirmUnapprove = async () => {
    if (!unapproveTarget || unapproveMutation.isPending) return;
    if (unapproveNeedsReason && !isCommissionReasonValid(lifecycleReason)) { setActionError("Nhập lý do bỏ duyệt từ 8 đến 2.000 ký tự."); return; }
    try {
      await unapproveMutation.mutateAsync({ id: unapproveTarget, reason: unapproveNeedsReason ? lifecycleReason : undefined });
      setUnapproveTarget(null);
      changed();
    } catch (error) {
      // Đợt 5: máy đã kết luận phiếu «đã ở trạng thái …» (hook đã báo): đóng hộp đang giữ ảnh cũ và làm mới, vì bỏ duyệt
      // không xét trạng thái hiện tại nên bấm lại sẽ lên phiên bản phiếu thêm lần nữa.
      if (error instanceof FinancialAlreadyRecordedError) { setUnapproveTarget(null); changed(); return; }
      setActionError(voucherFailureMessage(error, "bỏ duyệt phiếu"));
    }
  };

  const confirmRestore = async () => {
    if (!restoreTarget || restoreMutation.isPending) return;
    if (restoreNeedsReason && !isCommissionReasonValid(lifecycleReason)) { setActionError("Nhập lý do khôi phục từ 8 đến 2.000 ký tự."); return; }
    try {
      await restoreMutation.mutateAsync({ id: restoreTarget, reason: restoreNeedsReason ? lifecycleReason : undefined });
      setRestoreTarget(null);
      changed();
    } catch (error) {
      if (error instanceof FinancialAlreadyRecordedError) { setRestoreTarget(null); changed(); return; }
      setActionError(voucherFailureMessage(error, "khôi phục phiếu"));
    }
  };

  const confirmCancel = async () => {
    if (!cancelTarget || blockedVoucherId === cancelTarget || !cancelTargetGate.canCancel) return;
    const reason = cancelReason.trim();
    if (reason.length < 8) {
      setReasonError("cancelReason"); void focusFirstError({ cancelReason: "Nhập lý do huỷ có ít nhất 8 ký tự." }); return;
    }
    setActionError(null);
    try {
      if (cancelTargetGate.useIncomeDoor) await cancelIncomeMutation.mutateAsync({ voucherId: cancelTarget, reason });
      else if (cancelTargetGate.useFlexWriter && cancelTargetVoucher) await flexCancelMutation.mutateAsync({ voucherId: cancelTarget, reason, expectedApprovalVersion: cancelTargetVoucher.approval_version ?? null, expectedPostingVersion: cancelTargetVoucher.posting_version ?? null });
      else await cancelMutation.mutateAsync({ id: cancelTarget, reason });
      setCancelSelection(null); setCancelReason("");
      changed();
    } catch (error) {
      // Đợt 5: ba cửa huỷ tự đối chiếu ở lần bấm sau (huỷ đường cũ chỉ chạy bước còn thiếu), nên không khoá phiếu.
      setActionError(voucherFailureMessage(error, "huỷ phiếu"));
    }
  };

  const confirmCancelBatch = async () => {
    if (!cancelBatchTarget || blockedVoucherId === cancelBatchTarget) return;
    if (!isCommissionReasonValid(batchCancelReason)) { setActionError("Nhập lý do huỷ cả đợt từ 8 đến 2.000 ký tự."); return; }
    setActionError(null);
    try {
      const result = await cancelBatchMutation.mutateAsync({ batchId: cancelBatchTarget, reason: batchCancelReason });
      if (result.failures?.length) {
        // Bấm lại thì đọc lại phiếu còn hiệu lực của đợt và chỉ huỷ phần còn (đợt 5), nên không khoá đợt.
        setActionError(`Đã huỷ ${result.count} phiếu; ${result.failures.length} phiếu chưa hoàn tất. Kiểm tra từng phiếu trong đợt trước khi thao tác tiếp.`);
        changed();
        return;
      }
      setCancelBatchTarget(null);
      changed();
    } catch (error) {
      setActionError(voucherFailureMessage(error, "huỷ đợt phiếu"));
    }
  };

  const confirmReverse = async () => {
    if (!reverseTarget?.account_id || blockedVoucherId === reverseTarget.id) return;
    if (isCommissionVoucher(reverseTarget) && !isCommissionReasonValid(reverseReason)) { setActionError("Nhập lý do hoàn tác hoa hồng từ 8 đến 2.000 ký tự."); return; }
    setActionError(null);
    try {
      await reversePostingV2Mutation.mutateAsync({ voucherId: reverseTarget.id, cashbookId: reverseTarget.account_id, reason: reverseReason.trim() || null, isCommission: isCommissionVoucher(reverseTarget) });
      setReverseTarget(null); setReverseReason("");
      changed();
    } catch (error) {
      setActionError(voucherFailureMessage(error, "hoàn tác thu/chi"));
    }
  };

  // ── Đóng hộp ──────────────────────────────────────────────────────────────
  // Form sửa / bản sao / bổ sung / đánh dấu đã kiểm tự lưu bên trong: đóng = có thể đã ghi.
  const closeEdit = useCallback(() => { setEditingVoucher(null); changed(); }, [changed]);
  const closeCopy = useCallback(() => { setCopyVoucher(null); changed(); }, [changed]);
  const closeQuickEdit = useCallback(() => { setQuickEditVoucher(null); changed(); }, [changed]);
  const closeVerify = useCallback(() => { setVerifyVoucher(null); changed(); }, [changed]);
  const closeHistory = useCallback(() => { setHistoryVoucher(null); }, []);
  const closeCancel = useCallback(() => { setCancelSelection(null); setCancelReason(""); }, []);
  const closeProfitCancel = useCallback(() => { setProfitCancelTarget(null); }, []);
  const closeRestore = useCallback(() => { setRestoreTarget(null); }, []);
  const closeApprove = useCallback(() => { setApproveTarget(null); }, []);
  const closeUnapprove = useCallback(() => { setUnapproveTarget(null); }, []);
  const closeReverse = useCallback(() => { setReverseTarget(null); setReverseReason(""); }, []);
  const closePostApproved = useCallback(() => { setPostApprovedTarget(null); }, []);
  const closeCancelBatch = useCallback(() => { setCancelBatchTarget(null); }, []);

  // profitCancelTarget phải có mặt: màn Báo cáo LN đóng hẳn khi không còn hộp nào mở (audit_C D2.3).
  const anyOpen = !!(editingVoucher || copyVoucher || quickEditVoucher || verifyVoucher || historyVoucher ||
    cancelTarget || profitCancelTarget || restoreTarget || approveTarget || unapproveTarget || reverseTarget ||
    postApprovedTarget || cancelBatchTarget);

  return {
    // Mở hộp — truyền thẳng cho danh sách / hộp chi tiết / hộp đợt.
    edit, quickEdit, verify, history, copy, approve, postApproved, reverse, unapprove, cancel, restore,
    cancelBatch, stopRecurring,
    // Câu trả lời trước của máy chủ cho nút Huỷ (danh sách + hộp chi tiết dùng chung).
    cancelEligibility, incomeCancelEligibility,
    /** Có hộp nào của bộ này đang mở (màn ngoài Thu chi dùng để biết lúc đóng hẳn). */
    anyOpen,
    // ── Phần dưới chỉ VoucherActionDialogs dùng ──
    dialogs: {
      authUserId: authUser?.id ?? null,
      actionError, reasonError, setReasonError, blockedVoucherId,
      editingVoucher, closeEdit,
      copyVoucher, closeCopy,
      quickEditVoucher, closeQuickEdit,
      verifyVoucher, closeVerify,
      historyVoucher, closeHistory,
      cancel: {
        target: cancelTarget, close: closeCancel, confirm: confirmCancel,
        posted: cancelTargetPosted, isIncome: cancelTargetIsIncome, gate: cancelTargetGate,
        reason: cancelReason, setReason: setCancelReason,
        pending: flexCancelMutation.isPending || cancelIncomeMutation.isPending || cancelMutation.isPending,
      },
      /** Hộp huỷ phiếu chi theo sổ tổng (E6). Hook ghi đã tự làm mới sổ tổng + Thu chi. */
      profitCancel: { target: profitCancelTarget, close: closeProfitCancel, onCancelled: changed },
      restore: {
        target: restoreTarget, close: closeRestore, confirm: confirmRestore,
        needsReason: restoreNeedsReason, reason: lifecycleReason, setReason: setLifecycleReason,
        pending: restoreMutation.isPending,
      },
      unapprove: {
        target: unapproveTarget, close: closeUnapprove, confirm: confirmUnapprove,
        needsReason: unapproveNeedsReason, reason: lifecycleReason, setReason: setLifecycleReason,
        pending: unapproveMutation.isPending,
      },
      approve: {
        target: approveTarget, close: closeApprove, confirm: confirmApprove, openApproveAndPost,
        v2ApproveOnly, v2ApproveAndPost, selfGate: approveSelfGate, selfChecking: selfApproveChecking,
        historyBlocked: approveHistoryBlocked, accounts: approvalAccounts, isShareholderPayout,
        accountId: approveAccountId, setAccountId: setApproveAccountId,
        attachments: approveAttachments, setAttachments: setApproveAttachments,
        needsReason: approveNeedsReason, reason: approveReason, setReason: setApproveReason,
        pending: approveMutation.isPending || reviseMutation.isPending || approveV2Mutation.isPending || movingToPayroll,
        /** Hoa hồng của nhân viên hưởng lương: hộp hỏi cách trả; `blockReason` = chưa biết người nhận là ai. */
        payRoute: {
          staff: payrollStaff, value: approvePayRoute, viaPayroll,
          setValue: (route: CommissionPayRoute) => { setApprovePayRoute(route); setReasonError(null); },
          cashbookBlocked: commissionPay.cashbookBlocked, blockReason: commissionPay.blockReason, failed: commissionPay.failed, retry: commissionPay.retry,
        },
        /**
         * Phiếu chi theo sổ tổng: hộp hiện thẻ số dư sổ tổng; `blocked` khoá "Chỉ duyệt" và "Duyệt và Chi…";
         * `viewerReason` = vì sao NGƯỜI XEM không duyệt được (lý do của sổ tổng đã nằm trong thẻ số dư).
         */
        ledger: { isLedger: approveLedger, blocked: approveLedgerBlocked, viewerReason: approveLedgerViewerReason },
      },
      approveAndPost: {
        open: approveAndPostOpen, setOpen: setApproveAndPostOpen,
        /** Sổ chào trong hộp Duyệt và Thu/Chi; phiếu sổ tổng: chỉ sổ lúc lập (rỗng nếu không giữ sổ đó). */
        cashbookOptions: approveAndPostBooks, cashbookLocked: approveLedger, blockReason: postBlockReason,
        submit: async (input: Parameters<typeof approveAndPostV2Mutation.mutateAsync>[0]) => {
          const { id, postBlockReason: reason } = approvalState.current;
          if (id !== input.subjectId) throw new Error("Phiếu đang duyệt đã thay đổi. Mở lại phiếu để kiểm tra.");
          if (reason) throw new Error(reason);
          await approveAndPostV2Mutation.mutateAsync(input);
          if (approveLedger) invalidateProfitLedgerQueries(queryClient);
          setApproveAndPostOpen(false);
          setApproveTarget(null);
          changed();
        },
        pending: approveAndPostV2Mutation.isPending,
      },
      postApproved: {
        target: postApprovedTarget, close: closePostApproved,
        /** Sổ chào trong hộp Thu/Chi; phiếu sổ tổng: chỉ sổ lúc lập (rỗng nếu không giữ sổ đó). */
        cashbookOptions: postApprovedBooks, cashbookLocked: postApprovedLedger,
        submit: async (input: Parameters<typeof postApprovedV2Mutation.mutateAsync>[0]) => {
          await postApprovedV2Mutation.mutateAsync(input);
          setPostApprovedTarget(null);
          changed();
        },
        pending: postApprovedV2Mutation.isPending,
      },
      reverse: {
        target: reverseTarget, close: closeReverse, confirm: confirmReverse,
        reason: reverseReason, setReason: setReverseReason, pending: reversePostingV2Mutation.isPending,
      },
      cancelBatch: {
        target: cancelBatchTarget, close: closeCancelBatch, confirm: confirmCancelBatch,
        reason: batchCancelReason, setReason: setBatchCancelReason,
      },
      posting: {
        custodianBooks, cashbookError, retryCashbooks, attachPostingEvidence, removePostingAttachment,
      },
    },
  };
}

export type VoucherActions = ReturnType<typeof useVoucherActions>;
