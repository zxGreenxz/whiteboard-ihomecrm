import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { LoadingState, RefreshBar } from "@/components/loading/LoadingState";
import { focusFirstError } from "@/lib/formErrors";
import { profitActionErrorMessage } from "@/lib/profitFeedback";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  CalendarClock,
  Lock,
  LockOpen,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
} from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ProfitHubSlot } from "@/pages/reports/finance/ProfitHubShell";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useCloseProfitPeriod,
  useProfitClosePreview,
  useProfitCloseState,
  useProfitTotalGroupPeers,
  useResetProfitPeriod,
  useUnlockProfitMonth,
  type ProfitCloseOrganizationScope,
  type ProfitClosePreviewRow,
} from "@/hooks/useShareholderProfit";
import {
  DEFAULT_UNALLOCATED_DISPOSITION,
  buildProfitCloseAdjustments,
  buildProfitPreviewAdjustments,
  describeTotalGroupExpansion,
  expandTotalGroupSelection,
  hasUnallocatedProfitResidual,
  mergeProfitCloseDrafts,
  parseSignedAdjustment,
  reasonProblem,
  resolveCloseAction,
  resolveProfitCloseOrganizationId,
  unallocatedDispositionLabel,
  validateProfitCloseDrafts,
  RESET_REASON_SYSTEM_MESSAGE,
  UNLOCK_REASON_SYSTEM_MESSAGE,
  type ProfitCloseDraftMap,
} from "@/lib/profitClose";
import { useProfitLockChecks } from "@/hooks/useProfitLockChecks";
import { useProfitPostLock } from "@/hooks/useProfitPostLock";
import {
  POST_LOCK_HOW_TO_ADD,
  postLockByBuildingMonth,
  postLockCellKey,
  postLockLockTabLabel,
} from "@/lib/profitPostLock";
import {
  closeReviewIssues,
  settlementReportLink,
  lockPrecheckSignature,
  resolveLockPrecheck,
} from "@/lib/profitLockPrecheck";
import { ProfitCloseChecks, blockingMessage, type CloseReviewActions } from "./ProfitCloseChecks";
import { isProfitHash } from "@/lib/profitReadModels";
import { FixedFeeIssueList } from "@/components/reports/ProfitReportChecks";
import { formatCurrency } from "@/lib/utils";
import { useProfitUnlockSalaryImpact } from "@/hooks/profit-ledger/useProfitLedgerQueries";
import { unlockImpactNeedsAcknowledge } from "@/lib/profitLedger/salaryReaders";
import { currentYear, periodOf, periodToLabel } from "./shareholderUtils";
import { ProfitSalaryImpactNotice, type SalaryImpactMode } from "./ProfitSalaryImpactNotice";

interface ProfitLockTabProps {
  organizations: ProfitCloseOrganizationScope[];
  report?: CloseReviewActions & {
    organizationId: string;
    period: string;
    buildingIds: readonly string[];
    filtered: boolean;
    partialView: boolean;
    blocked?: boolean;
  };
}

// Preview hiện tại luôn đủ số; bản chốt cũ có thể chưa lưu chi tiết nguồn.
type ProfitLockDisplayRow = Omit<ProfitClosePreviewRow, "revenue" | "expense"> & {
  revenue: number | null;
  expense: number | null;
};

interface FormState {
  scopeKey: string;
  drafts: ProfitCloseDraftMap;
  dirty: Record<string, true>;
}

function SignedAdjustmentInput({
  value,
  onChange,
  label,
  name,
  error,
}: {
  value: number;
  onChange: (value: number) => void;
  label: string;
  name: string;
  error?: string;
}) {
  const [text, setText] = useState(Number.isFinite(value) ? String(value) : "");
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused && Number.isFinite(value)) setText(String(value));
  }, [focused, value]);

  return (
    <Input
      type="text"
      inputMode="decimal"
      value={text}
      onFocus={() => setFocused(true)}
      onChange={(event) => {
        const next = event.target.value;
        setText(next);
        onChange(parseSignedAdjustment(next));
      }}
      onBlur={() => {
        setFocused(false);

      }}
      name={name}
      aria-invalid={!!error}
      aria-describedby={error ? `${name}-error` : undefined}
      className="text-right font-mono"
      aria-label={label}
    />
  );
}

/** Vùng chọn gợi ý: mọi nhà CHƯA chốt; tháng đã chốt hết thì toàn bộ nhà đã chốt. */
function defaultSelectionIds(rows: readonly { building_id: string; current_snapshot?: { status: string } | null }[]): string[] {
  const unlocked = rows
    .filter((row) => row.current_snapshot?.status !== "LOCKED")
    .map((row) => row.building_id);
  return (unlocked.length > 0 ? unlocked : rows.map((row) => row.building_id)).sort();
}

/** Ô của dòng mà câu lỗi đang nói tới — cùng quy ước với focusCloseRows. */
type ProfitRowField = "adjustmentAmount" | "adjustmentReason";
function rowErrorField(message: string): ProfitRowField {
  if (message.startsWith("Số điều chỉnh")) return "adjustmentAmount";
  return "adjustmentReason";
}

function shortHash(hash: string | null | undefined): string {
  return hash ? `${hash.slice(0, 8)}…${hash.slice(-6)}` : "—";
}

export default function ProfitLockTab({ organizations, report }: ProfitLockTabProps) {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const period = report?.period ?? periodOf(year, month);
  const reportBlocked = report?.blocked === true;
  const [localOrganizationId, setOrganizationId] = useState("");
  const organizationId = report?.organizationId ?? localOrganizationId;
  const scopeKey = `${organizationId}:${period}`;
  const [form, setForm] = useState<FormState>({ scopeKey: "", drafts: {}, dirty: {} });
  // Vùng chọn nhà để chốt. `touched` phân biệt "người dùng tự chọn" với "hệ tự
  // gợi ý" — chỉ gieo lại mặc định khi người dùng chưa động vào.
  const [selection, setSelection] = useState<{
    scopeKey: string;
    ids: string[];
    touched: boolean;
  }>({ scopeKey: "", ids: [], touched: false });
  const [overallReason, setOverallReason] = useState("");
  const [selectionError, setSelectionError] = useState("");
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [overallReasonError, setOverallReasonError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetGuard, setResetGuard] = useState<{
    organizationId: string;
    period: string;
    stateHash: string;
    snapshotIds: string[];
    targetBuildingIds: string[];
    buildingNames: string[];
    signature: string;
  } | null>(null);
  const [reasonErrors,setReasonErrors] = useState<Record<string,string>>({});
  const [actionError,setActionError] = useState('');
  const [previewSourceError,setPreviewSourceError]=useState('');
  const [resetReason, setResetReason] = useState("");
  // Rà 21/10 F60: ngoài độ dài 8–1000, lý do không được là nguyên câu báo lỗi của màn.
  const resetReasonProblem = reasonProblem(resetReason, 8, 1000);
  const resetReasonValid = resetReasonProblem === null;
  // Mở khoá: chụp phạm vi lúc mở hộp (như resetGuard) — preview/state tải lại
  // nền không được đổi tập nhà dưới tay người đang gõ lý do.
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [unlockGuard, setUnlockGuard] = useState<{
    organizationId: string;
    period: string;
    expectedStateHash: string;
    buildingIds: string[];
    buildingNames: string[];
    signature: string;
  } | null>(null);
  const [unlockReason, setUnlockReason] = useState("");
  const unlockReasonLength = unlockReason.trim().length;
  const unlockReasonProblem = reasonProblem(unlockReason, 8, 1000);
  const unlockReasonValid = unlockReasonProblem === null;
  // Rà 21/10 F20: chữ ký tập cảnh báo chi cố định mà người chốt đã tick "đã xem".
  const [precheckAck, setPrecheckAck] = useState<string | null>(null);
  const selectedOrganization = organizations.find(
    (organization) => organization.organization_id === organizationId,
  );
  const canLock = selectedOrganization?.can_lock ?? false;
  const canUnlock = selectedOrganization?.can_unlock ?? false;

  // Đối chiếu số dư thuộc trang Sổ quỹ, độc lập với chốt theo kỳ phân bổ.
  const monthNotEnded = useMemo(
    () => period >= periodOf(now.getFullYear(), now.getMonth() + 1),
    // `now` tạo mới mỗi lần render nhưng chỉ dùng để lấy tháng hiện tại.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [period],
  );

  useEffect(() => {
    setOrganizationId((current) =>
      resolveProfitCloseOrganizationId(organizations, current),
    );
  }, [organizations]);

  const activeDrafts = useMemo(
    () => (form.scopeKey === scopeKey ? form.drafts : {}),
    [form.drafts, form.scopeKey, scopeKey],
  );
  // Preview chỉ nhận SỐ điều chỉnh (xem buildProfitPreviewAdjustments): gõ lý do hay chọn
  // cách xử lý phần chưa phân bổ không còn đổi khoá preview ⇒ không tải lại, không giật.
  // So bằng chuỗi để mảng mới cùng nội dung không reset debounce/khoá.
  const previewAdjustmentsKey = useMemo(
    () => JSON.stringify(buildProfitPreviewAdjustments(activeDrafts)),
    [activeDrafts],
  );
  // Debounce gắn với phạm vi: đổi tổ chức/tháng thì KHÔNG mang số điều chỉnh của phạm vi cũ
  // sang 300 ms đầu (trước đây gọi preview của công ty mới với toà công ty cũ ⇒ lỗi 22023,
  // hoặc tháng mới bị gieo cách xử lý của tháng cũ).
  const debouncedPreviewInput = useDebouncedValue(
    JSON.stringify([scopeKey, previewAdjustmentsKey]),
    300,
  );
  const debouncedAdjustmentsKey = useMemo(() => {
    const [debouncedScope, debouncedKey] = JSON.parse(debouncedPreviewInput) as [string, string];
    return debouncedScope === scopeKey ? debouncedKey : "[]";
  }, [debouncedPreviewInput, scopeKey]);
  const previewInputPending = previewAdjustmentsKey !== debouncedAdjustmentsKey;
  const debouncedAdjustments = useMemo(
    () => JSON.parse(debouncedAdjustmentsKey) as ReturnType<typeof buildProfitPreviewAdjustments>,
    [debouncedAdjustmentsKey],
  );
  const previewQuery = useProfitClosePreview(
    organizationId,
    period,
    debouncedAdjustments,
    null,
    canLock,
  );
  const stateQuery = useProfitCloseState(organizationId, period);
  const state = stateQuery.data?.organization_id === organizationId && stateQuery.data.period_month === period
    ? stateQuery.data : undefined;
  // Lưới thứ hai cho placeholderData của preview: số của tổ chức/tháng khác không bao giờ
  // được hiện hay nạp vào nháp của lựa chọn hiện tại.
  const preview =
    canLock && previewQuery.data &&
    previewQuery.data.organization_id === organizationId &&
    previewQuery.data.period_month === period
      ? previewQuery.data
      : undefined;
  const visibleIds = useMemo(() => report ? new Set(report.buildingIds) : null, [report?.buildingIds]);
  // Phải biết mô hình của cả kỳ, kể cả nhà đã xoá hoặc nằm ngoài bộ lọc.
  // Danh sách quyết toán theo quyền xem nhà có thể thiếu cả hai nhóm này.
  const modelsReady = !!state && state.rows.every(row => typeof row.is_settlement === "boolean");
  const stateReady = modelsReady && isProfitHash(state?.state_hash) && !stateQuery.isPlaceholderData;
  const operatedInState = useMemo(() => new Set(
    state?.rows.filter(row => row.is_settlement).map(row => row.building_id),
  ), [state]);
  const previewRows = useMemo(() => (preview?.rows ?? []).filter(row =>
    !operatedInState.has(row.building_id) && (!visibleIds || visibleIds.has(row.building_id))),
  [preview, visibleIds, operatedInState]);
  const separate = (preview?.settlement_buildings ?? []).filter(r => !visibleIds || visibleIds.has(r.building_id));
  const unlockOnly = canUnlock && !canLock && !!organizationId;
  const stateRows = useMemo<ProfitLockDisplayRow[]>(
    () => (unlockOnly ? state?.rows ?? [] : []).filter(r =>
      !r.is_virtual && !r.building_deleted && (!visibleIds || visibleIds.has(r.building_id))
      && !operatedInState.has(r.building_id)).map((row): ProfitLockDisplayRow => ({
      building_id: row.building_id,
      building_name: row.building_name,
      house_pool_amount: row.house_pool_amount,
      revenue: row.source_revenue,
      expense: row.source_expense,
      computed_profit: row.computed_profit,
      adjustment_amount: row.adjustment_amount,
      management_salary: row.management_salary,
      distributable_profit: row.distributable_profit,
      shareholder_percent_total: row.shareholder_percent_total,
      shareholder_allocated_amount: row.shareholder_allocated_amount,
      // Chuyển kỳ chỉ thuộc cột bản chốt cũ, không vào tổng giữ lại của tháng.
      unallocated_profit: row.unallocated_disposition === "CARRY_FORWARD" ? 0 : row.unallocated_profit,
      unallocated_disposition: row.unallocated_disposition,
      unallocated_disposition_reason: row.unallocated_disposition_reason,
      source_hash: row.source_hash,
      is_stale: row.is_stale,
      stale_reason: row.stale_reason,
      delta_profit: 0,
      shareholder_allocations: [],
      manager_allocations: [],
      current_snapshot: {
        id: row.id,
        house_pool_amount: row.house_pool_amount,
        status: row.status,
        computed_profit: row.computed_profit,
        adjustment_amount: row.adjustment_amount,
        adjustment_reason: row.adjustment_reason,
        adjusted_profit: row.adjusted_profit,
        management_salary: row.management_salary,
        distributable_profit: row.distributable_profit,
        shareholder_percent_total: row.shareholder_percent_total,
        shareholder_allocated_amount: row.shareholder_allocated_amount,
        unallocated_profit: row.unallocated_profit,
        unallocated_disposition: row.unallocated_disposition,
        unallocated_disposition_reason: row.unallocated_disposition_reason,
        source_hash: row.source_hash,
        locked_at: row.locked_at,
      },
    })),
    [state, visibleIds, operatedInState, unlockOnly],
  );
  // Người chỉ có quyền mở khoá không tải preview ⇒ đếm theo bảng ĐANG HIỂN THỊ (baseRows),
  // không theo previewRows (trước đây luôn rỗng ⇒ "Đã chốt toàn bộ" sai, không bao giờ báo lệch nguồn).
  const statusRows: ProfitLockDisplayRow[] = canLock ? previewRows : stateRows;
  const hasLocked = statusRows.some((row) => row.current_snapshot?.status === "LOCKED");
  const hasUnlocked = statusRows.some((row) => row.current_snapshot?.status !== "LOCKED");
  const sourceStale = statusRows.some(row => row.current_snapshot?.status === "LOCKED" && row.is_stale);
  const hasAnyLockedSnapshot = hasLocked;
  const hasSnapshots = (state?.snapshot_count ?? 0) > 0;
  // Snapshot vận hành cần bảo tồn, kể cả khi toà đã xoá. Chỉ các bản
  // chốt chung ngoài phạm vi mới cần đặt lại trước khi tiếp tục chốt.
  const outOfScopeRows = (state?.rows ?? []).filter(row =>
    row.is_settlement === false && (row.is_virtual || row.building_deleted));
  const mixedState = outOfScopeRows.length > 0;
  const peersQuery = useProfitTotalGroupPeers(canLock ? organizationId : undefined);
  const totalGroupPeers = useMemo(() => peersQuery.data ?? {}, [peersQuery.data]);
  const unallocatedProfitByBuilding = useMemo(
    () =>
      Object.fromEntries(
        previewRows.map((row) => [row.building_id, row.unallocated_profit]),
      ),
    [previewRows],
  );
  // Người chỉ có quyền mở khoá không tải preview — vẫn phải chọn được nhà để mở
  // khoá / đặt lại, nên vùng chọn bám vào bảng ĐANG HIỂN THỊ.
  const baseRows = canLock ? previewRows : stateRows;
  // Chỉ những nhà ĐANG CHỌN mới là tập ghi. Mọi kiểm tra bên dưới soi đúng tập
  // này — trước đây soi cả 18 nhà nên một nhà thiếu lý do là chặn hết.
  const selectedIds = useMemo(() => {
    if (selection.scopeKey !== scopeKey) return [];
    const known = new Set(baseRows.map((row) => row.building_id));
    return selection.ids.filter((id) => known.has(id));
  }, [baseRows, scopeKey, selection]);
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedRows = useMemo(
    () => baseRows.filter((row) => selectedIdSet.has(row.building_id)),
    [baseRows, selectedIdSet],
  );
  // Nhà đang chọn mà đã LOCKED — phạm vi của "Mở khoá" (UNLOCK đòi snapshot
  // đang LOCKED).
  const selectedLockedRows = useMemo(
    () => selectedRows.filter((row) => row.current_snapshot?.status === "LOCKED"),
    [selectedRows],
  );
  const selectedLockedIds = useMemo(
    () => selectedLockedRows.map((row) => row.building_id),
    [selectedLockedRows],
  );
  // Nhà đang chọn CÓ snapshot — phạm vi của "Đặt lại" (xoá cả dòng DRAFT).
  const currentByBuilding = new Map(state?.rows.map(row => [row.building_id, row]));
  const resetRows = mixedState ? outOfScopeRows : selectedRows.filter(row =>
    row.current_snapshot && currentByBuilding.get(row.building_id)?.is_settlement === false);
  const resetIds = resetRows.map(row => row.building_id).sort();
  const targetBuildingIds = useMemo(
    () => selectedRows.map((row) => row.building_id),
    [selectedRows],
  );
  const lockChecks = useProfitLockChecks({
    organizationId,
    period,
    targetBuildingIds,
    recurringExpenses: preview?.recurring_expenses,
    enabled: canLock,
  });
  const blockers = (preview?.blocking_vouchers ?? []).filter(v => selectedIdSet.has(v.building_id));
  // Người được cấp riêng quyền chốt có thể thiếu quyền xem cấu hình nhóm.
  // SQL vẫn bắt chọn đầy đủ nhóm ở thời điểm ghi.
  const peerAccessDenied = peersQuery.isError && (peersQuery.error as {code?:string} | null)?.code === "42501";
  const reviewErrors = [...(lockChecks.errors ?? [])];
  if (peerAccessDenied) reviewErrors.push("Chưa có quyền xem nhóm lương. Máy chủ sẽ kiểm tra lại nhóm khi chốt.");
  const reviewIssues = canLock ? closeReviewIssues(selectedRows, lockChecks.checks, lockChecks.rows, lockChecks.issues) : [];
  const precheck = resolveLockPrecheck({
    otherIssues: reviewIssues.filter(i => !i.fee).length,
    hasTargets: targetBuildingIds.length > 0,
    isLoading: lockChecks.isLoading,
    isError: lockChecks.isError || peerAccessDenied,
    checks: lockChecks.checks,
  });
  const precheckSignature = JSON.stringify([
    lockPrecheckSignature(targetBuildingIds, lockChecks.checks, precheck.status), reviewIssues, reviewErrors,
  ]);
  const precheckAcked = !precheck.needsAck || precheckAck === precheckSignature;
  const closeAction = useMemo(
    () => resolveCloseAction(selectedRows),
    [selectedRows],
  );
  const recloseMode = closeAction === "RECLOSE";
  // Không tự đổi phạm vi đã xác nhận khi có bản xem trước mới hoặc người khác chốt cùng lúc.
  const closeSignature = JSON.stringify([scopeKey, state?.state_hash, preview?.source_hash, closeAction, targetBuildingIds, previewAdjustmentsKey,
    blockers, selectedRows.map(r => [r.current_snapshot?.locked_at, r.unallocated_profit, r.management_salary])]);
  const [confirmedScope, setConfirmedScope] = useState("");
  const changedWhileConfirming = confirmOpen && confirmedScope !== closeSignature;
  const missingPeers = expandTotalGroupSelection(targetBuildingIds, totalGroupPeers).added;
  const missingManaged = (preview?.settlement_buildings ?? []).filter(r => missingPeers.includes(r.building_id));
  const missingNames = (preview?.rows ?? []).filter(r => missingPeers.includes(r.building_id)).map(r => r.building_name);
  const group = describeTotalGroupExpansion(targetBuildingIds, missingPeers, totalGroupPeers);
  const rule = group?.ruleLabels ? " “" + group.ruleLabels + "”" : "";
  const groupMessage = !missingPeers.length ? "" : missingManaged.length
    ? "Nhóm lương" + rule + " gồm cả nhà vận hành hộ " + missingManaged.map(r => r.building_name).join(", ")
      + ". Tách quy tắc lương trong Cổ đông & tỷ lệ trước khi chốt."
    : "Chọn đủ nhóm lương" + rule + ". Còn thiếu " + (missingNames.join(", ") || group?.peerNames || "nhà cùng nhóm")
      + ". Mở bộ lọc Tất cả toà nhà, rồi chọn các nhà cùng nhóm.";
  const mustFix = !!groupMessage || blockers.length > 0;
  const focusReview = () => {
    const panel = document.getElementById("profit-close-checks");
    panel?.focus();
    panel?.scrollIntoView?.({ block: "center" });
  };
  const hasInvalidResidualDisposition = selectedRows.some(row =>
    hasUnallocatedProfitResidual(row.unallocated_profit) &&
    activeDrafts[row.building_id]?.unallocatedDisposition !== DEFAULT_UNALLOCATED_DISPOSITION);
  const isEditing =
    canLock && stateReady && !mixedState && (closeAction === "CLOSE" || closeAction === "RECLOSE");
  const rows = baseRows;
  // Rà 21/10 F06 (chủ chốt 22/10/2026): toà×tháng đã chốt có khoản tạo/duyệt SAU lúc chốt
  // (vd thu tiền hoá đơn của tháng đó) ⇒ nhãn "chưa cộng". Lỗi tải ⇒ không nhãn (Báo cáo LN
  // vẫn nêu ở thanh kiểm chứng).
  const lockedRowIds = useMemo(
    () => rows.filter((row) => row.current_snapshot?.status === "LOCKED").map((row) => row.building_id).sort(),
    [rows],
  );
  const postLockQuery = useProfitPostLock({
    from: period,
    to: period,
    buildingIds: lockedRowIds,
    enabled: lockedRowIds.length > 0,
  });
  const postLockCells = useMemo(() => postLockByBuildingMonth(postLockQuery.data), [postLockQuery.data]);
  const dataLoading = stateQuery.isLoading || (canLock && (previewQuery.isLoading || peersQuery.isLoading));
  const displayedHash = canLock ? preview?.source_hash : state?.state_hash;
  const closeMutation = useCloseProfitPeriod();
  const resetMutation = useResetProfitPeriod();
  const unlockMutation = useUnlockProfitMonth();
  // D2.11: trước khi Mở khoá / Đặt lại / Chốt lại tháng đã chốt — ai đã nhận phần lợi nhuận này qua
  // lương, sổ tổng của ai đổi (E14). Đang tải / lỗi ⇒ khoá nút (đóng an toàn); có mục ⇒ phải tick.
  const impactScope = useMemo((): {
    mode: SalaryImpactMode;
    organizationId: string;
    periodMonth: string;
    /** null = mọi toà của kỳ. */
    buildingIds: string[] | null;
  } | null => {
    if (unlockOpen && unlockGuard) {
      return { mode: "UNLOCK", organizationId: unlockGuard.organizationId, periodMonth: unlockGuard.period, buildingIds: unlockGuard.buildingIds };
    }
    if (resetOpen && resetGuard) {
      return { mode: "RESET", organizationId: resetGuard.organizationId, periodMonth: resetGuard.period, buildingIds: resetGuard.targetBuildingIds };
    }
    // Chốt lại thay phân bổ của tháng ĐÃ chốt (cùng rủi ro với mở khoá — audit Đợt 2 D2.11).
    if (confirmOpen && recloseMode && organizationId) {
      return { mode: "RECLOSE", organizationId, periodMonth: period, buildingIds: targetBuildingIds };
    }
    return null;
  }, [unlockOpen, unlockGuard, resetOpen, resetGuard, confirmOpen, recloseMode, organizationId, period, targetBuildingIds]);
  const impactQuery = useProfitUnlockSalaryImpact({
    organizationId: impactScope?.organizationId ?? null,
    periodMonth: impactScope?.periodMonth ?? null,
    buildingIds: impactScope?.buildingIds ?? null,
    enabled: !!impactScope,
  });
  const impact = impactScope ? impactQuery.data : undefined;
  // Chốt lại: chỉ bắt tick khi đã có người nhận phần này qua lương (phân bổ được ghi lại, không mất).
  const impactNeedsAck = !!impact && (impactScope?.mode === "RECLOSE"
    ? impact.paid_via_salary.length > 0
    : unlockImpactNeedsAcknowledge(impact));
  const impactSignature = impact && impactScope
    ? `${impactScope.mode}:${JSON.stringify([impact.paid_via_salary, impact.ledger_effects])}`
    : null;
  const [impactAck, setImpactAck] = useState<string | null>(null);
  // Mỗi lần mở hộp phải tick lại (không nhớ từ lượt trước); số đổi ⇒ chữ ký đổi ⇒ tick lại.
  useEffect(() => { setImpactAck(null); }, [unlockOpen, resetOpen, confirmOpen]);
  const impactAcked = !impactNeedsAck || (impactSignature !== null && impactAck === impactSignature);
  const impactBlocks = !!impactScope && (!impact || impactQuery.isError || impactQuery.isFetching || !impactAcked);
  const impactNotice = impactScope ? (
    <ProfitSalaryImpactNotice
      mode={impactScope.mode}
      query={impactQuery}
      needsAck={impactNeedsAck}
      acked={impactAcked && impactNeedsAck}
      onAckChange={(acked) => setImpactAck(acked ? impactSignature : null)}
      disabled={closeMutation.isPending || resetMutation.isPending || unlockMutation.isPending}
    />
  ) : null;
  const querySources = [stateQuery, ...(canLock ? [previewQuery] : []),
    ...(canLock && !peerAccessDenied ? [peersQuery] : [])];
  const sourceUnavailable = querySources.some(query=>query.isError);
  // Đợt 6: chốt, chốt lại, mở khoá và đặt lại tự đối chiếu ở lần bấm sau (gửi lại đúng mã của lần chưa rõ kết quả, máy chủ
  // trả kết quả cũ), nên kết quả CHƯA RÕ không còn khoá nút tới khi tải lại trang; câu báo của lượt trước vẫn hiện.
  // Preview đang là số của lượt điều chỉnh trước (đang tính lại, hoặc mất mạng ⇒ fetch 'paused'
  // nên isFetching=false): không cho mở/ xác nhận chốt trên số cũ.
  const previewStale = canLock && Boolean(previewQuery.isPlaceholderData);
  useEffect(()=>{setActionError('');setReasonErrors({});},[scopeKey]);
  // Kiểm ngay trong lần render nhận dữ liệu mới và cả khi gửi. Huỷ hộp cũ để
  // phạm vi đổi rồi trở lại cũng không dùng lại lý do hay xác nhận trước đó.
  const refreshingScope = stateQuery.isFetching || stateQuery.fetchStatus === "paused" ||
    (canLock && (previewQuery.isFetching || previewQuery.fetchStatus === "paused"));
  const writesBlocked = reportBlocked || !stateReady || sourceUnavailable || dataLoading;
  const scopeReady = !writesBlocked && canUnlock && state?.can_unlock && state.snapshot_ids.length > 0 &&
    (!canLock || (!!preview && !previewStale && !previewInputPending));
  // Hai nguồn có thể hoàn tất khác lúc. Không lấy hash mới để đặt lại bản cũ còn trên bảng.
  const selectionCurrent = !canLock || selectedRows.every(row => {
    const current = currentByBuilding.get(row.building_id);
    const snapshot = row.current_snapshot;
    return !snapshot || (current?.id === snapshot.id && current.status === snapshot.status &&
      current.locked_at === snapshot.locked_at && current.is_settlement === false && !current.building_deleted && !current.is_virtual);
  });
  const scopeSignature = JSON.stringify([
    scopeKey, canLock, state?.state_hash, state?.snapshot_ids, preview?.source_hash, [...operatedInState], mixedState, report?.filtered,
    selectedRows.map(row => [row.building_id, row.current_snapshot?.id, row.current_snapshot?.status, row.current_snapshot?.locked_at]),
    resetIds,
  ]);
  const unlockScopeReady = scopeReady && selectionCurrent && selectedLockedIds.length > 0;
  const resetScopeReady = scopeReady && resetIds.length > 0 && (mixedState ? !report?.filtered : selectionCurrent);
  const unlockValid = unlockScopeReady && unlockGuard?.signature === scopeSignature;
  const resetValid = resetScopeReady && resetGuard?.signature === scopeSignature;
  const canOpenUnlock = unlockScopeReady && !refreshingScope;
  const canOpenReset = resetScopeReady && !refreshingScope;
  useEffect(() => {
    if (reportBlocked) return;
    if (unlockOpen && !unlockValid && !unlockMutation.isPending) {
      setUnlockOpen(false);
      setUnlockGuard(null);
      setUnlockReason("");
      toast.info("Dữ liệu hoặc phạm vi mở khoá đã thay đổi. Kiểm tra lại trước khi tiếp tục.");
    }
    if (resetOpen && !resetValid && !resetMutation.isPending) {
      setResetOpen(false);
      setResetGuard(null);
      setResetReason("");
      toast.info("Dữ liệu hoặc phạm vi đặt lại đã thay đổi. Kiểm tra lại trước khi tiếp tục.");
    }
  }, [reportBlocked, unlockOpen, unlockValid, unlockMutation.isPending, resetOpen, resetValid, resetMutation.isPending]);

  // Mã phiếu chỉ lấy từ preview được phân quyền, không lấy từ lỗi trigger.
  const closeErrorMessage: string | null =
    closeMutation.isError &&
    closeMutation.variables?.organizationId === organizationId &&
    closeMutation.variables?.periodMonth === period
      ? profitActionErrorMessage(closeMutation.error,"chốt lợi nhuận")
      : null;

  useEffect(() => {
    if (reportBlocked || !preview) return;
    setForm((previous) => {
      const sameScope = previous.scopeKey === scopeKey;
      const dirty = sameScope ? previous.dirty : {};
      const drafts = mergeProfitCloseDrafts(
        previewRows.map((row) => ({
          buildingId: row.building_id,
          locked: row.current_snapshot?.status === "LOCKED",
          snapshotAdjustmentAmount: row.current_snapshot?.adjustment_amount,
          snapshotAdjustmentReason: row.current_snapshot?.adjustment_reason,
          // Lần chốt mới tự ghi phần còn lại theo tháng. Cách xử lý cũ chỉ để xem ở bản đã chốt.
          unallocatedDisposition: DEFAULT_UNALLOCATED_DISPOSITION,
          unallocatedDispositionReason: "Tự động ghi phần lợi nhuận giữ lại theo tháng",
        })),
        sameScope ? previous.drafts : {},
        new Set(Object.keys(dirty)),
      );
      return { scopeKey, drafts, dirty };
    });
  }, [preview, previewRows, scopeKey, reportBlocked]);

  // Đổi phạm vi ⇒ bỏ vùng chọn, lý do, lỗi và hộp thoại của phạm vi cũ. Effect này PHẢI khai
  // trước effect gieo vùng chọn: cùng một lần commit, nếu chạy sau thì nó xoá mất vùng chọn vừa
  // gieo (quay lại tháng đã có cache ⇒ "0/N nhà", nút Mở khoá/Đặt lại xám).
  useEffect(() => {
    setSelection({ scopeKey: "", ids: [], touched: false });
    setOverallReason("");
    setRowErrors({});
    setSelectionError("");
    setPreviewSourceError('');
    setOverallReasonError(null);
  }, [scopeKey]);

  // Hộp xác nhận nằm ngoài bảng qua portal. Khi báo cáo tạm ẩn bảng,
  // bỏ xác nhận cũ nhưng giữ điều chỉnh, ghi chú và vùng chọn cùng kỳ.
  useEffect(() => {
    setConfirmOpen(false);
    setConfirmedScope("");
    setResetOpen(false);
    setResetGuard(null);
    setResetReason("");
    setUnlockOpen(false);
    setUnlockGuard(null);
    setUnlockReason("");
  }, [scopeKey, reportBlocked]);

  // Gợi ý vùng chọn: mặc định là mọi nhà CHƯA chốt; tháng đã chốt hết thì gợi ý
  // toàn bộ nhà đã chốt (đúng cảm giác nút "Chốt lại tháng" cũ). Người dùng động
  // vào rồi thì thôi, không gieo đè.
  useEffect(() => {
    if (reportBlocked || baseRows.length === 0) return;
    setSelection((previous) => {
      if (previous.scopeKey === scopeKey && previous.touched) return previous;
      return { scopeKey, ids: defaultSelectionIds(baseRows), touched: false };
    });
  }, [baseRows, scopeKey, reportBlocked]);

  // Nguồn đã xác nhận lại (preview có hash) ⇒ bỏ câu "Chưa xác nhận được dữ liệu nguồn".
  useEffect(() => {
    if (preview?.source_hash) setPreviewSourceError("");
  }, [preview?.source_hash]);

  // Đổi giữa chốt lần đầu ↔ chốt lại: lỗi "Lý do chốt lại" của chế độ cũ không còn nghĩa.
  useEffect(() => {
    setOverallReasonError(null);
  }, [recloseMode]);

  const updateDraft = (
    buildingId: string,
    patch: Partial<ProfitCloseDraftMap[string]>,
  ) => {
    setForm((previous) => {
      const drafts = previous.scopeKey === scopeKey ? previous.drafts : {};
      const current = drafts[buildingId] ?? {
        adjustmentAmount: 0,
        adjustmentReason: "",
        unallocatedDisposition: DEFAULT_UNALLOCATED_DISPOSITION,
        unallocatedDispositionReason: "",
      };
      return {
        scopeKey,
        drafts: {
          ...drafts,
          [buildingId]: { ...current, ...patch },
        },
        dirty: {
          ...(previous.scopeKey === scopeKey ? previous.dirty : {}),
          [buildingId]: true,
        },
      };
    });
    // Chỉ xoá lỗi của đúng ô vừa sửa (sửa ô lý do không được xoá lỗi "Số điều chỉnh…" chưa sửa).
    // Đổi số điều chỉnh cũng gỡ lỗi lý do điều chỉnh vì luật lý do phụ thuộc số (0 ⇒ không bắt buộc).
    const touched = new Set<ProfitRowField>();
    if ("adjustmentAmount" in patch) touched.add("adjustmentAmount").add("adjustmentReason");
    if ("adjustmentReason" in patch) touched.add("adjustmentReason");
    setRowErrors((previous) => {
      const message = previous[buildingId];
      if (!message || !touched.has(rowErrorField(message))) return previous;
      const next = { ...previous };
      delete next[buildingId];
      return next;
    });
  };

  // Bật/tắt một nhà. Nhóm TOTAL_GROUP đi cả cụm theo CẢ HAI chiều: bật một nhà
  // thì kéo cả nhóm vào, tắt một nhà thì đẩy cả nhóm ra. Bỏ một nửa nhóm lại
  // trong vùng chọn chỉ để server ném [TOTAL_GROUP_KHONG_DU] sau khi người dùng
  // đã gõ xong lý do cho từng nhà.
  // Tính vùng chọn mới từ vùng chọn ĐANG HIỂN THỊ rồi mới báo toast — không gọi toast trong
  // updater của setState (StrictMode chạy updater hai lần ⇒ toast hai lần).
  const toggleBuilding = (buildingId: string, checked: boolean) => {
    const base = selectedIds;
    setSelectionError("");
    if (checked) {
      const { buildingIds, added } = expandTotalGroupSelection(
        [...base, buildingId],
        totalGroupPeers,
      );
      const entry = describeTotalGroupExpansion(
        [buildingId],
        added,
        totalGroupPeers,
      );
      setSelection({ scopeKey, ids: buildingIds, touched: true });
      if (entry && added.length > 0) {
        toast.info(
          `Đã chọn thêm ${entry.peerNames} — lương điều hành “${entry.ruleLabels}” chia theo lợi nhuận của cả nhóm nên các nhà này phải chốt cùng lúc.`,
        );
      }
      return;
    }
    const drop = new Set([
      buildingId,
      ...(totalGroupPeers[buildingId]?.peerIds ?? []),
    ]);
    const remaining = base.filter((id) => !drop.has(id));
    setSelection({ scopeKey, ids: [...remaining].sort(), touched: true });
    if (drop.size > 1 && remaining.length !== base.length - 1) {
      const entry = totalGroupPeers[buildingId];
      if (entry) {
        toast.info(
          `Đã bỏ chọn cả nhóm ${entry.peerNames} — lương điều hành “${entry.ruleLabels}” không chốt lẻ được.`,
        );
      }
    }
  };

  const toggleAll = (checked: boolean) => {
    setSelectionError("");
    setSelection({
      scopeKey,
      ids: checked ? baseRows.map((row) => row.building_id).sort() : [],
      touched: true,
    });
  };

  // Có gì để "Bỏ chỉnh sửa": đã động vào vùng chọn, đã sửa nháp của phạm vi này, hoặc đã gõ ghi chú.
  const hasLocalEdits =
    (selection.scopeKey === scopeKey && selection.touched) ||
    (form.scopeKey === scopeKey && Object.keys(form.dirty).length > 0) ||
    overallReason.trim() !== "";

  const resetDraftsFromPreview = () => {
    if (!preview) return;
    setForm({
      scopeKey,
      drafts: mergeProfitCloseDrafts(
        previewRows.map((row) => ({
          buildingId: row.building_id,
          locked: row.current_snapshot?.status === "LOCKED",
          snapshotAdjustmentAmount: row.current_snapshot?.adjustment_amount,
          snapshotAdjustmentReason: row.current_snapshot?.adjustment_reason,
          // Lần chốt mới tự ghi phần còn lại theo tháng. Cách xử lý cũ chỉ để xem ở bản đã chốt.
          unallocatedDisposition: DEFAULT_UNALLOCATED_DISPOSITION,
          unallocatedDispositionReason: "Tự động ghi phần lợi nhuận giữ lại theo tháng",
        })),
        {},
        new Set(),
      ),
      dirty: {},
    });
    setRowErrors({});
    setSelectionError("");
    setPreviewSourceError('');
    setOverallReasonError(null);
  };

  const focusCloseRows = (errors: Record<string, string>, overallError?: string | null) => {
    const fields = Object.fromEntries(Object.entries(errors).map(([id, message]) => [
      `${id}:${rowErrorField(message)}`, message,
    ]));
    void focusFirstError({ ...fields, ...(overallError ? { overallReason: overallError } : {}) });
  };
  const openCloseConfirmation = () => {
    if (writesBlocked || refreshingScope || mixedState) return;
    if (mustFix) {
      focusReview();
      return;
    }
    setActionError('');
    if (closeAction === "EMPTY") {
      const message = 'Chọn ít nhất một nhà để chốt';
      setSelectionError(message);
      void focusFirstError({ profitBuildings: message });
      return;
    }
    if (closeAction === "MIXED") {
      const message = 'Vùng chọn đang lẫn nhà đã chốt và nhà chưa chốt — tách làm hai lượt';
      setSelectionError(message);
      void focusFirstError({ profitBuildings: message });
      return;
    }
    setSelectionError('');
    const validation = validateProfitCloseDrafts(targetBuildingIds, activeDrafts, {
      reclose: recloseMode,
      overallReason,
      unallocatedProfitByBuilding,
    });
    setRowErrors(validation.rowErrors);
    setOverallReasonError(validation.overallReasonError);
    if (!validation.valid) {
      focusCloseRows(validation.rowErrors, validation.overallReasonError);
      return;
    }
    if (hasInvalidResidualDisposition) return;
    if (previewInputPending || previewQuery.isFetching || previewStale) {
      toast.info("Đang cập nhật preview theo điều chỉnh mới nhất");
      return;
    }
    if (!preview?.source_hash) {
      const message='Chưa xác nhận được dữ liệu nguồn. Tải lại số liệu trước khi chốt.';
      setPreviewSourceError(message);void focusFirstError({profitPreviewSource:message});
      return;
    }
    // Mỗi lần mở hộp phải tick lại "đã xem" cảnh báo chi cố định (không nhớ từ lượt trước).
    setPrecheckAck(null);
    setConfirmedScope(closeSignature);
    setConfirmOpen(true);
  };

  const confirmClose = async () => {
    if (!preview || writesBlocked || refreshingScope) return;
    // Lưới mềm F20: đang dò thì chờ; còn cảnh báo thì phải tick "đã xem" (không chặn cứng).
    if (mustFix || precheck.blocksConfirm || !precheckAcked) return;
    // D2.11: chốt lại tháng đã trả qua lương — chờ kiểm xong + tick "tôi hiểu".
    if (impactBlocks) return;
    setActionError('');
    if (changedWhileConfirming || hasInvalidResidualDisposition || missingPeers.length > 0 ||
      previewStale || previewInputPending || previewQuery.isFetching || closeMutation.isPending || !isEditing) return;
    try {
      await closeMutation.mutateAsync({
        organizationId,
        periodMonth: period,
        buildingIds: targetBuildingIds,
        adjustments: buildProfitCloseAdjustments(
          targetBuildingIds,
          activeDrafts,
          unallocatedProfitByBuilding,
        ),
        expectedSourceHash: preview.source_hash,
        reason: overallReason,
        reclose: recloseMode,
      });
      setConfirmOpen(false);
      setOverallReason("");
      // Chỉ nhà vừa ghi về theo số đã chốt; nháp của nhà KHÔNG chọn giữ nguyên.
      const written = new Set(targetBuildingIds);
      setForm((previous) => ({
        ...previous,
        dirty: Object.fromEntries(
          Object.entries(previous.dirty).filter(([id]) => !written.has(id)),
        ) as Record<string, true>,
      }));
    } catch(error) {
      setActionError(profitActionErrorMessage(error,'thay đổi trạng thái chốt lợi nhuận'));
    }
  };

  const confirmReset = async () => {
    if (!resetGuard || !resetValid || refreshingScope || resetMutation.isPending || impactBlocks) return;
    if(!resetReasonValid){setReasonErrors({resetReason:resetReasonProblem==='SYSTEM_MESSAGE'?RESET_REASON_SYSTEM_MESSAGE:'Nhập lý do đặt lại từ 8 đến 1000 ký tự.'});await focusFirstError({resetReason:'invalid'});return;}
    setReasonErrors({}); setActionError('');
    try {
      await resetMutation.mutateAsync({
        organizationId: resetGuard.organizationId,
        periodMonth: resetGuard.period,
        expectedStateHash: resetGuard.stateHash,
        expectedSnapshotIds: resetGuard.snapshotIds,
        reason: resetReason,
        targetBuildingIds: resetGuard.targetBuildingIds,
      });
      const resetTargets = resetGuard.targetBuildingIds;
      setResetOpen(false);
      setResetGuard(null);
      setResetReason("");
      setOverallReason("");
      setForm((previous) => ({
        ...previous,
        dirty: Object.fromEntries(
          Object.entries(previous.dirty).filter(([id]) => !resetTargets.includes(id)),
        ) as Record<string, true>,
      }));
    } catch(error) {
      setActionError(profitActionErrorMessage(error,'thay đổi trạng thái chốt lợi nhuận'));
    }
  };

  const openUnlockConfirmation = () => {
    if (!state || !canOpenUnlock) return;
    setActionError("");
    setReasonErrors({});
    setUnlockGuard({
      organizationId,
      period,
      expectedStateHash: state.state_hash,
      buildingIds: selectedLockedRows.map((row) => row.building_id).sort(),
      buildingNames: selectedLockedRows.map((row) => row.building_name),
      signature: scopeSignature,
    });
    setUnlockOpen(true);
  };

  const confirmUnlock = async () => {
    if (!unlockGuard || !unlockValid || refreshingScope || unlockMutation.isPending || impactBlocks) return;
    if(!unlockReasonValid){setReasonErrors({unlockReason:unlockReasonProblem==='SYSTEM_MESSAGE'?UNLOCK_REASON_SYSTEM_MESSAGE:'Nhập lý do mở khóa từ 8 đến 1000 ký tự.'});await focusFirstError({unlockReason:'invalid'});return;}
    setReasonErrors({}); setActionError('');
    try {
      await unlockMutation.mutateAsync({
        organizationId: unlockGuard.organizationId,
        periodMonth: unlockGuard.period,
        expectedStateHash: unlockGuard.expectedStateHash,
        buildingIds: unlockGuard.buildingIds,
        reason: unlockReason,
      });
      setUnlockOpen(false);
      setUnlockGuard(null);
      setUnlockReason("");
    } catch(error) { setActionError(profitActionErrorMessage(error,'mở khóa lợi nhuận')); }
  };

  const staleCount = rows.filter(
    (row) => row.current_snapshot?.status === "LOCKED" && row.is_stale,
  ).length;
  // Sau mở khoá, nháp còn số phân bổ cũ để tra cứu. Chỉ cộng bản đã chốt khi xem lịch sử.
  const totalRows = canLock ? rows : rows.filter(row => row.current_snapshot?.status === "LOCKED");
  const totalDistributable = totalRows.reduce(
    (sum, row) => sum + row.distributable_profit,
    0,
  );
  const totalShareholderAllocated = totalRows.reduce(
    (sum, row) => sum + row.shareholder_allocated_amount + (row.house_pool_amount ?? 0),
    0,
  );
  const carryForward = !canLock ? totalRows.filter(row => row.current_snapshot?.unallocated_disposition === "CARRY_FORWARD") : [];
  const totalUnallocated = totalRows.reduce(
    (sum, row) => sum + row.unallocated_profit,
    0,
  );
  const hasAnyResidual = totalRows.some((row) =>
    hasUnallocatedProfitResidual(row.unallocated_profit),
  );
  const shareholderTotals = useMemo(() => {
    const totals = new Map<string, { name: string; amount: number }>();
    for (const row of rows) {
      for (const allocation of row.shareholder_allocations) {
        const current = totals.get(allocation.shareholder_id);
        totals.set(allocation.shareholder_id, {
          name: allocation.shareholder_name,
          amount: (current?.amount ?? 0) + allocation.amount,
        });
      }
    }
    return [...totals.entries()]
      .map(([id, value]) => ({ id, ...value }))
      .filter((row) => row.amount !== 0)
      .sort((a, b) => a.name.localeCompare(b.name, "vi"));
  }, [rows]);
  const managerTotals = useMemo(() => {
    const totals = new Map<string, { name: string; amount: number }>();
    for (const row of rows) {
      for (const allocation of row.manager_allocations) {
        const current = totals.get(allocation.manager_id);
        totals.set(allocation.manager_id, {
          name: allocation.manager_name,
          amount: (current?.amount ?? 0) + allocation.amount,
        });
      }
    }
    return [...totals.entries()]
      .map(([id, value]) => ({ id, ...value }))
      .filter((row) => row.amount !== 0)
      .sort((a, b) => a.name.localeCompare(b.name, "vi"));
  }, [rows]);
  const years = [currentYear() + 1, currentYear(), currentYear() - 1, currentYear() - 2];
  // Đang tải số của tổ chức/tháng vừa chọn: ô KPI hiện khối xám, không in "0 đ" giả.
  // KPI hero nằm ngoài QueryRegion ⇒ tự gác: chỉ in số khi đủ nguồn của đúng tổ chức/tháng.
  // Đang tải ⇒ khối xám; lỗi/chưa chọn tổ chức ⇒ "—" (không in "0 đ" như số thật).
  const kpiPending = !!organizationId && dataLoading;
  const kpiReady =
    !!organizationId && !dataLoading && !sourceUnavailable && !!state && (!canLock || !!preview);
  const kpiMoney = (value: number) =>
    kpiReady
      ? formatCurrency(value)
      : kpiPending
        ? <Skeleton className="mt-1 h-6 w-28" aria-hidden="true" />
        : "—";

  // ---- Dải KPI trên hero (thiết kế Claude Design tab "Chốt LN tháng") ----
  const lockedRowCount = rows.filter((row) => row.current_snapshot?.status === "LOCKED").length;
  const organizationName =
    organizations.find((o) => o.organization_id === organizationId)?.organization_name ?? "—";
  const residualNote = totalRows.filter(row => hasUnallocatedProfitResidual(row.unallocated_profit))
    .map(row => row.building_name);

  return (
    <>
      {!report && <ProfitHubSlot name="kpis">
        <div className="ph-kpi ph-kpi--flex">
          <div className="ph-kpi__label">Kỳ chốt</div>
          <div className="ph-kpi__row" style={{ marginTop: 3 }}>
            <div className="ph-kpi__value" style={{ marginTop: 0 }}>{periodToLabel(period)}</div>
            {!kpiReady ? null : hasAnyLockedSnapshot && !hasUnlocked ? (
              <div className="ph-pill-mint">✓ Đã chốt toàn bộ</div>
            ) : hasAnyLockedSnapshot ? (
              <div className="ph-state ph-state--lg ph-state--warn">Chốt một phần</div>
            ) : (
              <div className="ph-state ph-state--lg ph-state--muted">Chưa chốt</div>
            )}
            {kpiReady && sourceStale && <div className="ph-state ph-state--lg ph-state--danger">Đã lệch nguồn</div>}
          </div>
          <div className="ph-kpi__sub">
            {kpiReady ? `${lockedRowCount}/${rows.length} nhà` : "—"} · {organizationName}
          </div>
        </div>
        <div className="ph-kpi__div" />
        <div className="ph-kpi ph-kpi--flex">
          <div className="ph-kpi__label">Tổng quỹ sau lương</div>
          <div className="ph-kpi__value ph-kpi__value--mint">{kpiMoney(totalDistributable)}</div>
          <div className="ph-kpi__sub">LN tự tính + điều chỉnh − lương ĐH</div>
        </div>
        <div className="ph-kpi__div" />
        <div className="ph-kpi ph-kpi--flex">
          <div className="ph-kpi__label">Đã phân bổ cổ đông</div>
          <div className="ph-kpi__value">{kpiMoney(totalShareholderAllocated)}</div>
          <div className="ph-kpi__sub">theo tỷ lệ từng nhà</div>
        </div>
        <div className="ph-kpi__div" />
        <div className="ph-kpi ph-kpi--flex">
          <div className="ph-kpi__label">Phần lợi nhuận giữ lại</div>
          <div className={`ph-kpi__value${hasAnyResidual ? " ph-kpi__value--gold" : " ph-kpi__value--mint"}`}>
            {kpiMoney(totalUnallocated)}
          </div>
          <div className="ph-kpi__sub" title={residualNote.join(" · ")}>
            {!kpiReady ? "—" : residualNote.length > 0 ? residualNote[0] : carryForward.length ? "Có khoản chuyển kỳ sau" : "Đã phân bổ hết"}
            {kpiReady && residualNote.length > 1 ? ` (+${residualNote.length - 1})` : ""}
          </div>
        </div>
        <div className="ph-kpi" style={{ marginLeft: "auto", textAlign: "right" }}>
          <div className="ph-kpi__label">{canLock ? "Source hash" : "Snapshot state hash"}</div>
          <div className="ph-hash" title={displayedHash}>{shortHash(displayedHash)}</div>
        </div>
      </ProfitHubSlot>}

      <div className="ph-stack">
      <div className="ph-toolbar">
        {report ? (
          <div>
            <h3 className="font-semibold">Chốt lợi nhuận · {periodToLabel(period)}</h3>
            <p className="text-xs text-muted-foreground">{organizationName} · {report.filtered ? "Theo nhà đang lọc" : "Các nhà thuê để cho thuê lại"}</p>
            {report.partialView && <p className="text-xs text-amber-700">Chốt đủ thu và chi tính kết quả kinh doanh theo kỳ của cả nhà, kể cả những dòng đang ẩn do bộ lọc.</p>}
          </div>
        ) : <>
        <Select value={organizationId} onValueChange={setOrganizationId}>
          <SelectTrigger className="ph-control" aria-label="Chọn tổ chức">
            <SelectValue placeholder="Chọn tổ chức" />
          </SelectTrigger>
          <SelectContent>
            {organizations.map((organization) => (
              <SelectItem
                key={organization.organization_id}
                value={organization.organization_id}
              >
                {organization.organization_name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={String(month)} onValueChange={(value) => setMonth(Number(value))}>
          <SelectTrigger className="ph-control" aria-label="Chọn tháng"><SelectValue /></SelectTrigger>
          <SelectContent>
            {Array.from({ length: 12 }, (_, index) => index + 1).map((value) => (
              <SelectItem key={value} value={String(value)}>Tháng {value}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={String(year)} onValueChange={(value) => setYear(Number(value))}>
          <SelectTrigger className="ph-control" aria-label="Chọn năm"><SelectValue /></SelectTrigger>
          <SelectContent>
            {years.map((value) => (
              <SelectItem key={value} value={String(value)}>{value}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        </>}

        <div className="ph-toolbar__push" style={{ gap: 8 }}>
          <Button
            className="ph-control ph-control--strong"
            onClick={() => {
              void stateQuery.refetch();
              if (canLock) { void previewQuery.refetch(); void peersQuery.refetch(); lockChecks.refresh?.(); }
            }}
            disabled={
              !organizationId ||
              previewQuery.isFetching ||
              stateQuery.isFetching ||
              closeMutation.isPending ||
              resetMutation.isPending
            }
          >
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${previewQuery.isFetching || stateQuery.isFetching ? "animate-spin" : ""}`} />
            Tải lại số nguồn
          </Button>

          {/* Luôn đứng chỗ (chỉ xám khi chưa có gì để bỏ): trước đây nút chỉ mọc ra sau lần
              tick đầu ⇒ đẩy các nút bên cạnh; và bấm xong vùng chọn về 0 nhà, không gieo lại. */}
          {canLock && (
            <Button
              className="ph-control ph-control--strong"
              onClick={() => {
                setSelection({ scopeKey, ids: defaultSelectionIds(baseRows), touched: false });
                setOverallReason("");
                resetDraftsFromPreview();
              }}
              disabled={closeMutation.isPending || !hasLocalEdits}
            >
              Bỏ chỉnh sửa
            </Button>
          )}

          {canLock && !mixedState && rows.length > 0 && (
            <Button
              className="ph-btn-primary"
              onClick={openCloseConfirmation}
              disabled={
                writesBlocked || hasInvalidResidualDisposition ||
                refreshingScope || previewStale ||
                previewInputPending ||
                closeMutation.isPending
              }
              title={
                mustFix ? groupMessage || blockingMessage(blockers[0]) :
                closeAction === "MIXED"
                  ? "Vùng chọn đang lẫn nhà đã chốt và nhà chưa chốt — chốt và chốt lại là hai thao tác khác nhau, phải tách làm hai lượt."
                  : undefined
              }
            >
              <Lock className="mr-1.5 h-3.5 w-3.5" />
              {mustFix ? "Xem mục phải xử lý" : closeAction === "RECLOSE"
                ? `Chốt lại ${selectedIds.length} nhà đã chọn`
                : closeAction === "MIXED"
                  ? "Vùng chọn lẫn nhà đã chốt và chưa chốt"
                  : `Chốt ${selectedIds.length} nhà đã chọn`}
            </Button>
          )}

          {/* MỞ KHOÁ — đi `profit_unlock_v2` qua hộp xác nhận BẮT BUỘC ghi lý
              do (8–1000 ký tự, lưu vào profit_close_runs + profit_close_revisions
              cùng người mở). Máy chủ kiểm tra hash trạng thái toàn kỳ. Hậu
              quả KHÔNG nhẹ: XOÁ `profit_allocations` + `profit_manager_allocations`,
              đặt `management_salary = 0` rồi lật snapshot về DRAFT — sửa xong
              phải chốt lại. Từ 25/09/2026 khoá tháng là TUYỆT ĐỐI: mọi phiếu có
              ngày trong tháng đã chốt bị khoá với mọi người, kể cả chủ công ty,
              nên đây là đường duy nhất để sửa phiếu của tháng đó. */}
          {hasSnapshots && canUnlock && (
            <Button
              className="ph-control"
              onClick={openUnlockConfirmation}
              // Không tự nới về "mọi nhà đang khoá" khi chưa tick gì: nút này
              // XOÁ phần đã phân bổ, nên phạm vi phải do người dùng nói ra.
              disabled={
                unlockMutation.isPending ||
                resetMutation.isPending ||
                closeMutation.isPending || !canOpenUnlock
              }
              title={
                selectedLockedIds.length === 0
                  ? "Chưa tick nhà nào đang ở trạng thái Đã chốt. Tick những nhà cần sửa phiếu rồi bấm lại."
                  : "Gỡ khoá để sửa phiếu của các nhà đang chọn — phải ghi lý do, lý do được lưu lại. LƯU Ý: phần đã phân bổ cho cổ đông và quản lý của những nhà đó sẽ bị XOÁ, snapshot về Nháp — phải chốt lại sau khi sửa xong."
              }
            >
              <LockOpen className="mr-1.5 h-3.5 w-3.5" />
              Mở khoá {selectedLockedIds.length} nhà đã chọn
            </Button>
          )}

          {hasSnapshots && canUnlock && (
            <Button
              className="ph-control ph-control--danger"
              onClick={() => {
                if (!state || !canOpenReset) return;
                setResetGuard({
                  organizationId,
                  period,
                  stateHash: state.state_hash,
                  snapshotIds: [...state.snapshot_ids],
                  targetBuildingIds: resetIds,
                  buildingNames: resetRows.map(row => row.building_name),
                  signature: scopeSignature,
                });
                setActionError("");
                setReasonErrors({});
                setResetOpen(true);
              }}
              disabled={
                !canOpenReset || unlockMutation.isPending ||
                resetMutation.isPending ||
                closeMutation.isPending
              }
              title={
                mixedState
                  ? "Chỉ đặt lại bản chốt trên toà ảo hoặc đã xoá khi đã bỏ lọc nhà."
                  : resetIds.length === 0
                    ? "Chưa tick nhà nào đang có snapshot. Tick những nhà cần bỏ snapshot rồi bấm lại."
                    : undefined
              }
            >
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              {mixedState
                ? `Đặt lại ${resetIds.length} nhà ảo hoặc đã xoá`
                : `Đặt lại ${resetIds.length} nhà đã chọn`}
            </Button>
          )}
        </div>
      </div>

      {!organizationId && organizations.length > 1 && (
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Chọn tổ chức cần thao tác</AlertTitle>
          <AlertDescription>
            Tài khoản có quyền ở nhiều tổ chức. Preview, snapshot, chốt và đặt lại
            chỉ tải sau khi chọn rõ một tổ chức.
          </AlertDescription>
        </Alert>
      )}

      {/* Chỉ vùng số liệu chờ/báo lỗi — thanh chọn tổ chức/tháng/năm luôn đứng yên (trước
          đây QueryRegion bọc cả tab: đổi tổ chức là cả thanh chọn biến thành khung xương). */}
      {canLock && previewQuery.isError && (
        <p role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive">
          {profitActionErrorMessage(previewQuery.error, "tải được số chốt tháng")}
        </p>
      )}
      <QueryRegion label="số liệu chốt lợi nhuận" queries={organizationId ? querySources : []} skeleton="table" rows={8}>
      <>

      {state && !modelsReady && (
        <p role="alert" className="rounded-md border p-3 text-sm">
          Chưa xác định đủ mô hình từng nhà trong tháng. Bạn chỉ có thể xem số liệu. Hãy tải lại số nguồn trước khi thao tác.
        </p>
      )}
      {canLock && selectedRows.length > 0 && !mixedState && (
        <ProfitCloseChecks
          buildings={selectedRows} blockers={blockers} groupMessage={groupMessage} issues={reviewIssues}
          loading={lockChecks.isLoading || !!previewQuery.isFetching}
          errors={reviewErrors} actions={report}
          refresh={() => {
            setPrecheckAck(null);
            lockChecks.refresh?.();
            void previewQuery.refetch();
            void stateQuery.refetch();
            void peersQuery.refetch();
          }}
        />
      )}
      {previewSourceError&&<div role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive"><p>{previewSourceError}</p><Button type="button" variant="outline" data-field-name="profitPreviewSource" onClick={()=>void previewQuery.refetch()}>Tải lại số liệu</Button></div>}
      {selectionError && <p role="alert" id="profitBuildings-error" className="text-sm text-destructive">{selectionError}</p>}
      {closeErrorMessage && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Chưa chốt được lợi nhuận {periodToLabel(period)}</AlertTitle>
          <AlertDescription>{closeErrorMessage}</AlertDescription>
        </Alert>
      )}

      {mixedState && (
        <Alert variant="destructive">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>Tháng còn snapshot của toà đã xoá hoặc toà ảo</AlertTitle>
          <AlertDescription>
            {report?.filtered ? "Bỏ lọc nhà để kiểm tra các bản chốt cũ trước khi đặt lại."
              : resetIds.length ? "Kiểm tra và đặt lại riêng các bản chốt này trước khi chốt tiếp. Các nhà khác vẫn giữ nguyên."
              : "Không có bản chốt nào có thể đặt lại ở đây. Nhà vận hành hộ trong kỳ chỉ xử lý tại Quyết toán vận hành."}
          </AlertDescription>
        </Alert>
      )}

      {hasLocked && staleCount > 0 && (
        <Alert variant="destructive">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>Số đã chốt không còn khớp nguồn hiện tại</AlertTitle>
          <AlertDescription>
            {staleCount} nhà đã thay đổi dữ liệu hoặc cấu hình sau lần chốt gần nhất.
            {mixedState
              ? " Cần đặt lại các snapshot legacy trước khi chốt mới."
              : " Chọn những nhà đó rồi bấm “Chốt lại” để ghi theo số mới; hệ thống kiểm source hash lần nữa khi ghi."}
          </AlertDescription>
        </Alert>
      )}

      {separate.length > 0 && (
        <div className="ph-card ph-card__pad">
          <div className="ph-card__title">Vận hành cho chủ nhà · {periodToLabel(period)}</div>
          <p className="ph-card__note">Các nhà này quyết toán riêng, không chia cổ đông hoặc cộng vào phần lợi nhuận giữ lại.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {separate.map(row => (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm" key={row.building_id}>
                <strong>{row.building_name}</strong>
                <Badge variant={row.closed ? "default" : "secondary"}>{row.closed ? "Đã quyết toán" : "Chưa quyết toán"}</Badge>
                {lockChecks.operatedBuildingIds.has(row.building_id) && (
                  <Link className="underline underline-offset-2" to={settlementReportLink(row.building_id, period)}>Xem quyết toán vận hành</Link>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Theo quyền chốt, không theo vùng chọn: trước đây tick/bỏ tick (EMPTY/MIXED) làm cảnh
          báo này hiện/ẩn và đẩy cả bảng lên xuống. */}
      {monthNotEnded && canLock && rows.length > 0 && !mixedState && (
        <Alert className="border-amber-300 bg-amber-50 text-amber-900 [&>svg]:text-amber-600">
          <CalendarClock className="h-4 w-4" />
          <AlertTitle>{periodToLabel(period)} chưa kết thúc</AlertTitle>
          <AlertDescription>
            Chốt bây giờ là chốt trên số liệu còn thiếu những ngày chưa tới, và mọi
            phiếu ghi sau đó sẽ bị khoá — muốn ghi tiếp phải “Mở khoá tháng”, mà mở
            khoá thì <strong>xoá phần đã phân bổ</strong> và phải chốt lại. Nên đợi qua
            ngày cuối tháng rồi chốt một lần.
          </AlertDescription>
        </Alert>
      )}

      {(rows.length > 0 || !separate.length) && <div className="ph-card">
        <div className="ph-card__head" style={{ alignItems: "flex-start" }}>
          <div>
            <div className="ph-card__title">Thuê để cho thuê lại · {periodToLabel(period)}</div>
            <div className="ph-card__note">
              Quỹ lợi nhuận ghi phần còn lại sau lương và phân bổ cổ đông. Khoản góp theo nhà đã nằm trong phần phân bổ.
            </div>
          </div>
          <div className="ph-card__push">
            {hasAnyLockedSnapshot && !hasUnlocked ? (
              <span className="ph-state ph-state--lg">Đã chốt toàn bộ</span>
            ) : hasAnyLockedSnapshot ? (
              <span className="ph-state ph-state--lg ph-state--warn">Chốt một phần</span>
            ) : (
              <span className="ph-state ph-state--lg ph-state--muted">Chưa chốt</span>
            )}
            {sourceStale && <span className="ph-state ph-state--lg ph-state--danger">Đã lệch nguồn</span>}
            <span style={{ fontFamily: "var(--ph-mono)", fontSize: 10.5, color: "var(--ph-ink-4)" }}>
              hash {shortHash(displayedHash)}
            </span>
          </div>
        </div>
        <div className="relative">
          {/* Đang đọc lại preview sau khi sửa điều chỉnh: số giữ nguyên, chỉ vạch mảnh mép
              trên thay cho chữ "Đang kiểm tra lại…" từng ô (chủ chốt 02/10/2026). Nút chốt
              vẫn chặn tới khi preview mới về (xem openCloseConfirmation). */}
          <RefreshBar active={(previewInputPending || previewQuery.isFetching) && !dataLoading} label="Đang kiểm tra lại số liệu chốt" />
          <div className="ph-tblwrap">
            <Table>
              <TableHeader>
                <TableRow>
                  {/* Checkbox dùng chung vẽ CÙNG một dấu ✓ cho `checked` lẫn
                      `indeterminate` (xem src/components/ui/checkbox.tsx —
                      Indicator không phân biệt trạng thái). Chọn 4/18 nhà mà
                      trông y hệt chọn hết là nói dối người dùng đúng chỗ nguy
                      hiểm nhất, nên tô nhạt riêng cho indeterminate và in thẳng
                      số đếm bên dưới. Không sửa component dùng chung vì nó nằm
                      trên hàng chục màn khác. */}
                  <TableHead className="w-[52px]">
                    <Checkbox
                      className="data-[state=indeterminate]:bg-primary/40 data-[state=indeterminate]:text-primary-foreground"
                      checked={
                        rows.length > 0 && selectedIds.length === rows.length
                          ? true
                          : selectedIds.length > 0
                            ? "indeterminate"
                            : false
                      }
                      onCheckedChange={(value) => toggleAll(value === true)}
                      disabled={rows.length === 0}
                      aria-label="Chọn tất cả nhà"
                      data-field-name="profitBuildings"
                      aria-invalid={!!selectionError}
                      aria-describedby={selectionError ? 'profitBuildings-error' : undefined}
                    />
                    <p className="mt-1 text-[10px] font-normal leading-tight text-muted-foreground">
                      {selectedIds.length}/{rows.length}
                    </p>
                  </TableHead>
                  <TableHead className="min-w-[150px]">Nhà</TableHead>
                  <TableHead className="text-right">Doanh thu</TableHead>
                  <TableHead className="text-right">Chi phí</TableHead>
                  <TableHead className="text-right">LN tự tính</TableHead>
                  <TableHead className="min-w-[220px]">Điều chỉnh có dấu</TableHead>
                  <TableHead className="text-right">Lương điều hành</TableHead>
                  <TableHead className="text-right">Sau lương</TableHead>
                  <TableHead className="text-right">Tỷ lệ CĐ</TableHead>
                  <TableHead className="text-right">Đã phân bổ</TableHead>
                  <TableHead className="min-w-[140px] text-right">Phần lợi nhuận giữ lại</TableHead>
                  <TableHead className="min-w-[180px]">Bản đã chốt</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {dataLoading && (
                  <TableRow>
                    <TableCell colSpan={12} className="py-2">
                      <LoadingState label="preview canonical" variant="table" rows={5} />
                    </TableCell>
                  </TableRow>
                )}
                {!dataLoading && rows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={12} className="py-8 text-center text-muted-foreground">
                      Không có nhà trong phạm vi được phép của tháng này
                    </TableCell>
                  </TableRow>
                )}
                {rows.map((row) => {
                  const rowLocked = row.current_snapshot?.status === "LOCKED";
                  const rowSelected = selectedIdSet.has(row.building_id);
                  const blocked = blockers.filter(v => v.building_id === row.building_id);
                  const allocatedPercent = row.shareholder_percent_total + (row.house_pool_percent ?? 0);
                  const review = reviewIssues.filter(i => i.buildingId === row.building_id);
                  // Chỉ nhà ĐANG CHỌN mới sửa được điều chỉnh: nhà không chọn thì
                  // số nhập vào cũng không được ghi, bày ô trống là mời gõ vào hư không.
                  const rowEditable = isEditing && rowSelected;
                  const draft = activeDrafts[row.building_id] ?? {
                    adjustmentAmount: row.current_snapshot?.adjustment_amount ?? 0,
                    adjustmentReason: row.current_snapshot?.adjustment_reason ?? "",
                  };
                  const rowError = rowErrors[row.building_id];
                  const amountError = rowError?.startsWith('Số điều chỉnh') ? rowError : undefined;
                  // Số đang gõ dở (NaN) thì giữ số máy chủ, không in "NaN ₫".
                  const displayedDistributable = Number.isFinite(draft.adjustmentAmount)
                    ? row.computed_profit + draft.adjustmentAmount - row.management_salary
                    : row.distributable_profit;
                  return (
                    <TableRow
                      key={row.building_id}
                      className={
                        row.is_stale
                          ? "bg-red-50/40"
                          : rowSelected
                            ? undefined
                            : "opacity-60"
                      }
                    >
                      <TableCell className="align-top">
                        <Checkbox
                          checked={rowSelected}
                          onCheckedChange={(value) =>
                            toggleBuilding(row.building_id, value === true)
                          }
                          aria-label={`Chọn ${row.building_name}`}
                        />
                        {totalGroupPeers[row.building_id] && (
                          <p
                            className="mt-1 text-[10px] leading-tight text-muted-foreground"
                            title={`Lương điều hành “${totalGroupPeers[row.building_id].ruleLabels}” chia theo lợi nhuận của cả nhóm: ${totalGroupPeers[row.building_id].peerNames}`}
                          >
                            nhóm
                          </p>
                        )}
                      </TableCell>
                      <TableCell className="align-top font-medium">
                        <div>{row.building_name}</div>
                        {(blocked.length > 0 || review.length > 0) && (
                          <button type="button" className={blocked.length ? "text-xs text-destructive underline" : "text-xs text-amber-700 underline"}
                            onClick={focusReview} title={[...blocked.map(blockingMessage), ...review.map(i => i.label + " · " + i.detail)].join("\n")}>
                            {blocked.length ? "Phải xử lý · " + blocked.length : "Cần rà · " + review.length}
                          </button>
                        )}
                        {rowLocked && (() => {
                          const label = postLockLockTabLabel(postLockCells.get(postLockCellKey(row.building_id, period)));
                          return label ? (
                            <p
                              className="mt-1 max-w-[220px] text-[11px] font-normal leading-snug text-amber-700"
                              data-testid="post-lock-label"
                              title={`${label} — lập hoặc ghi nhận sau lúc chốt nên không nằm trong số đã chốt. ${POST_LOCK_HOW_TO_ADD}.`}
                            >
                              {label}
                            </p>
                          ) : null;
                        })()}
                        <div className="mt-1 flex flex-wrap gap-1">
                          {row.is_stale && <Badge variant="destructive">Cũ</Badge>}
                          {row.is_stale && (
                            <Badge
                              variant="outline"
                              title={row.stale_reason ?? "Snapshot không còn khớp nguồn hiện tại"}
                            >
                              Δ {row.delta_profit > 0 ? "+" : ""}{formatCurrency(row.delta_profit)}
                            </Badge>
                          )}
                        </div>
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          Hash <span className="font-mono" title={row.source_hash}>{shortHash(row.source_hash)}</span>
                        </p>
                      </TableCell>
                      <TableCell className="align-top text-right tabular-nums text-emerald-600">
                        {row.revenue === null ? <span title="Bản chốt cũ chưa lưu doanh thu nguồn">Chưa lưu</span> : formatCurrency(row.revenue)}
                      </TableCell>
                      <TableCell className="align-top text-right tabular-nums text-red-600">
                        {row.expense === null ? <span title="Bản chốt cũ chưa lưu chi phí nguồn">Chưa lưu</span> : formatCurrency(row.expense)}
                      </TableCell>
                      <TableCell className="align-top text-right tabular-nums">
                        {formatCurrency(row.computed_profit)}
                      </TableCell>
                      <TableCell className="align-top">
                        {rowEditable ? (
                          <div className="space-y-2">
                            <SignedAdjustmentInput
                              value={draft.adjustmentAmount}
                              onChange={(value) =>
                                updateDraft(row.building_id, {
                                  adjustmentAmount: value,
                                })
                              }
                              label={`Điều chỉnh lợi nhuận ${row.building_name}`}
                              name={`${row.building_id}:adjustmentAmount`}
                              error={amountError}
                            />
                            <Input
                              name={`${row.building_id}:adjustmentReason`}
                              value={draft.adjustmentReason}
                              onChange={(event) =>
                                updateDraft(row.building_id, {
                                  adjustmentReason: event.target.value,
                                })
                              }
                              placeholder={draft.adjustmentAmount === 0 ? "Không bắt buộc" : "Lý do (ít nhất 8 ký tự)"}
                              maxLength={500}
                              aria-invalid={!!rowError && !amountError}
                              aria-describedby={rowError && !amountError ? `${row.building_id}:adjustmentReason-error` : undefined}
                              aria-label={`Lý do điều chỉnh ${row.building_name}`}
                            />
                            {rowError && (
                              <p role="alert" id={`${row.building_id}:${amountError ? 'adjustmentAmount' : 'adjustmentReason'}-error`} className="text-xs text-destructive">{rowError}</p>
                            )}
                          </div>
                        ) : (
                          <div className="text-right">
                            <p className={`font-medium tabular-nums ${draft.adjustmentAmount < 0 ? "text-red-600" : draft.adjustmentAmount > 0 ? "text-emerald-600" : ""}`}>
                              {draft.adjustmentAmount > 0 ? "+" : ""}{formatCurrency(Number.isFinite(draft.adjustmentAmount) ? draft.adjustmentAmount : 0)}
                            </p>
                            {draft.adjustmentReason && (
                              <p className="mt-1 text-xs text-muted-foreground">{draft.adjustmentReason}</p>
                            )}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="align-top text-right tabular-nums text-orange-600">
                        {formatCurrency(row.management_salary)}
                      </TableCell>
                      <TableCell className={`align-top text-right font-semibold tabular-nums ${displayedDistributable < 0 ? "text-red-600" : ""}`}>
                        {formatCurrency(displayedDistributable)}
                      </TableCell>
                      <TableCell className="align-top text-right tabular-nums">
                        <span
                          className={
                            allocatedPercent > 100.0001
                              ? "text-red-600"
                              : allocatedPercent < 99.9999
                                ? "text-amber-700"
                                : "text-emerald-700"
                          }
                        >
                          {allocatedPercent.toLocaleString("vi-VN", { maximumFractionDigits: 4 })}%
                        </span>
                        {row.house_pool_percent === undefined && !!row.house_pool_amount && (
                          <p className="text-xs text-muted-foreground">Chưa tính tỷ lệ góp theo nhà</p>
                        )}
                        {!!row.house_pool_percent && (
                          <p className="text-xs text-muted-foreground">
                            Trong đó góp theo nhà {row.house_pool_percent.toLocaleString("vi-VN", { maximumFractionDigits: 4 })}%
                          </p>
                        )}
                      </TableCell>
                      <TableCell className="align-top text-right font-medium tabular-nums">
                        {formatCurrency(row.shareholder_allocated_amount + (row.house_pool_amount ?? 0))}
                        {!!row.house_pool_amount && (
                          <p className="text-xs text-muted-foreground">Trong đó ghi riêng {formatCurrency(row.house_pool_amount)}</p>
                        )}
                      </TableCell>
                      <TableCell className="align-top text-right font-semibold tabular-nums">
                        {formatCurrency(row.unallocated_profit)}
                      </TableCell>
                      <TableCell className="align-top">
                        {row.current_snapshot ? (
                          <div className="space-y-1 text-sm">
                            <div className="flex items-center justify-between gap-2">
                              {rowLocked ? (
                                <Badge className="bg-emerald-600">Đã chốt</Badge>
                              ) : (
                                <Badge variant="outline">Chưa chốt</Badge>
                              )}
                              <span className="font-medium tabular-nums">
                                {formatCurrency(row.current_snapshot.distributable_profit)}
                              </span>
                            </div>
                            <p className="text-xs text-muted-foreground">
                              Đã phân bổ: {formatCurrency(row.current_snapshot.shareholder_allocated_amount + (row.current_snapshot.house_pool_amount ?? 0))}
                            </p>
                            {hasUnallocatedProfitResidual(row.current_snapshot.unallocated_profit) && (
                              <p className="text-xs text-amber-700">
                                Còn {formatCurrency(row.current_snapshot.unallocated_profit)} · {unallocatedDispositionLabel(row.current_snapshot.unallocated_disposition)}
                              </p>
                            )}
                            <p className="text-[11px] text-muted-foreground">
                              Hash <span className="font-mono" title={row.current_snapshot.source_hash ?? undefined}>{shortHash(row.current_snapshot.source_hash)}</span>
                            </p>
                          </div>
                        ) : (
                          <Badge variant="outline">Chưa có</Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>

          {rows.length > 0 && (
            <div className="ph-grid-3" style={{ borderTop: "1px solid var(--ph-line)", background: "#FAFBFA", padding: "12px 18px" }}>
              <div>
                <div style={{ fontSize: 10.5, color: "var(--ph-ink-4)", fontWeight: 600 }}>Tổng quỹ sau lương</div>
                <div className={`ph-lock-total${totalDistributable < 0 ? " bad" : ""}`}>
                  {formatCurrency(totalDistributable)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 10.5, color: "var(--ph-ink-4)", fontWeight: 600 }}>Đã phân bổ cho cổ đông</div>
                <div className="ph-lock-total">{formatCurrency(totalShareholderAllocated)}</div>
              </div>
              <div>
                <div style={{ fontSize: 10.5, color: "var(--ph-ink-4)", fontWeight: 600 }}>Phần lợi nhuận giữ lại</div>
                <div className={`ph-lock-total${hasAnyResidual ? " warn" : " ok"}`}>
                  {formatCurrency(totalUnallocated)}
                </div>
                {carryForward.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    Chuyển kỳ sau {formatCurrency(carryForward.reduce((sum, row) => sum + (row.current_snapshot?.unallocated_profit ?? 0), 0))}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      </div>}

      <div className="ph-grid-2-lock">
        {managerTotals.length > 0 && (
          <div className="ph-card ph-card__pad">
            <div className="ph-card__title">Lương điều hành theo preview</div>
            <div className="ph-grid-2" style={{ marginTop: 12, gap: 10 }}>
              {managerTotals.map((manager) => (
                <div key={manager.id} className="ph-tile">
                  <div className="ph-tile__label">{manager.name}</div>
                  <div className="ph-tile__value ph-tile__value--expense">
                    {formatCurrency(manager.amount)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {shareholderTotals.length > 0 && (
          <div className="ph-card ph-card__pad">
            <div className="ph-card__title">Xem trước chia cho cổ đông — {periodToLabel(period)}</div>
            <div className="ph-grid-4" style={{ marginTop: 12 }}>
              {shareholderTotals.map((shareholder) => (
                <div key={shareholder.id} className="ph-tile">
                  <div className="ph-tile__label">{shareholder.name}</div>
                  <div className="ph-tile__value">{formatCurrency(shareholder.amount)}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {isEditing && selectedIds.length > 0 && (
        <div className="ph-card ph-card__pad">
          <div className="ph-card__title">
            {recloseMode ? "Lý do chốt lại" : "Ghi chú lần chốt"}
          </div>
          <div>
            <Textarea
              className="ph-note-box"
              name="overallReason"
              value={overallReason}
              onChange={(event) => {
                setOverallReason(event.target.value);
                setOverallReasonError(null);
              }}
              rows={3}
              maxLength={1000}
              placeholder={
                recloseMode
                  ? "Bắt buộc: mô tả vì sao cần thay snapshot đã chốt"
                  : "Không bắt buộc cho lần chốt đầu"
              }
              aria-invalid={!!overallReasonError}
              aria-describedby={overallReasonError ? "overallReason-error" : undefined}
            />
            {overallReasonError && (
              <p role="alert" id="overallReason-error" className="mt-1 text-xs text-destructive">{overallReasonError}</p>
            )}
          </div>
        </div>
      )}
      </>
      </QueryRegion>
      </div>

      <AlertDialog open={confirmOpen && !reportBlocked} onOpenChange={setConfirmOpen}>
        <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {recloseMode
                ? `Chốt lại ${targetBuildingIds.length} nhà của ${periodToLabel(period)}?`
                : `Chốt ${targetBuildingIds.length} nhà của ${periodToLabel(period)}?`}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                <p>
                  {periodToLabel(period)} · <strong>{selectedRows.map((row) => row.building_name).join(" · ")}</strong>.
                  Chỉ ghi các nhà đang chọn, theo đủ thu chi trong kỳ.
                </p>
                <p>Phân bổ cổ đông <strong>{formatCurrency(selectedRows.reduce((sum, row) => sum + row.shareholder_allocated_amount + (row.house_pool_amount ?? 0), 0))}</strong>
                  {" · "}Phần lợi nhuận giữ lại <strong>{formatCurrency(selectedRows.reduce((sum, row) => sum + row.unallocated_profit, 0))}</strong>
                </p>
                <p>Chốt xong, muốn sửa số tiền hoặc kỳ của phiếu phải mở khoá và ghi lý do. Phiếu chưa chi vẫn có thể bấm Chi.</p>
                {recloseMode && selectedRows.some(r => r.current_snapshot?.unallocated_disposition === "CARRY_FORWARD") && (
                  <p className="font-medium text-amber-700">Bản cũ có khoản chuyển kỳ sau. Khi chốt lại, phần dư mới sẽ vào Quỹ lợi nhuận.</p>
                )}
                {recloseMode && (
                  <p>
                    Chốt lại sẽ thay số hiện tại và lưu phiên bản cũ. Lý do chốt lại là <strong>{overallReason.trim()}</strong>
                  </p>
                )}
                {monthNotEnded && (
                  <p className="font-medium text-amber-700">
                    {periodToLabel(period)} CHƯA KẾT THÚC. Phiếu ghi sau lúc chốt sẽ bị
                    khoá; mở khoá thì mất phần đã phân bổ và phải chốt lại. Nên đợi hết
                    tháng.
                  </p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {mustFix && <p role="alert">{groupMessage || blockingMessage(blockers[0])}</p>}
          <div className="space-y-2 text-sm" data-testid="profit-lock-precheck">
            {precheck.status === "loading" && (
              <p className="text-muted-foreground">Đang dò chi cố định và các khoản thu chi của các nhà sắp chốt…</p>
            )}
            {precheck.status === "error" && (
              <p className="font-medium text-amber-700">
                {reviewErrors.join(" ") || "Chưa dò được chi cố định của các nhà sắp chốt."} Kiểm tra thủ công trước khi xác nhận.
              </p>
            )}
            {precheck.status === "clean" && lockChecks.checks && (
              <p className="text-muted-foreground">
                Đã dò chi cố định {lockChecks.checks.fixedFees.checkedBuildingCount} nhà: không thấy khoản thiếu hay trùng
                (theo kỳ phân bổ, gồm phiếu chưa chi, chỉ KQKD, so với mức khai ở Phí cố định theo toà).
              </p>
            )}
            {precheck.needsAck && reviewIssues.length > 0 && (
              <div className="max-h-48 space-y-2 overflow-y-auto">
                {!!lockChecks.checks?.fixedFees.issues.length && (
                  <>
                    <p>Còn {lockChecks.checks.fixedFees.issues.length} khoản chi cố định thiếu hoặc có thể trùng.</p>
                    <FixedFeeIssueList checks={lockChecks.checks} />
                  </>
                )}
                {reviewIssues.filter(i => !i.fee).map(i => (
                  <div key={[i.buildingId, i.kind, i.key].join(":")} className="rounded border p-2">
                    <strong>{selectedRows.find(r => r.building_id === i.buildingId)?.building_name}
                      {i.roomName && " · Phòng " + i.roomName} · {i.label}</strong>
                    <p>{i.detail}</p>
                  </div>
                ))}
              </div>
            )}
            {precheck.needsAck && (
              <label className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900">
                <Checkbox
                  checked={precheckAcked}
                  onCheckedChange={(value) => setPrecheckAck(value === true ? precheckSignature : null)}
                  aria-label={reviewIssues.some(i => !i.fee) || reviewErrors.length ? "Đã rà các mục trước khi chốt" : "Đã xem cảnh báo chi cố định"}
                  disabled={closeMutation.isPending}
                />
                <span>
                  Tôi đã đối chiếu các mục trên và xác nhận số chốt.
                </span>
              </label>
            )}
          </div>
          {changedWhileConfirming && <p role="alert">Dữ liệu hoặc phạm vi chốt đã thay đổi. Đóng hộp thoại và kiểm tra lại trước khi chốt.</p>}
          {recloseMode && impactNotice}
          {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={closeMutation.isPending}>Huỷ</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event)=>{event.preventDefault();void confirmClose();}}
              disabled={
                closeMutation.isPending || writesBlocked || !isEditing ||
                previewInputPending ||
                refreshingScope ||
                previewStale ||
                changedWhileConfirming || mustFix || hasInvalidResidualDisposition ||
                precheck.blocksConfirm ||
                !precheckAcked ||
                impactBlocks
              }
            >
              {closeMutation.isPending
                ? "Đang xử lý…"
                : recloseMode
                  ? `Chốt lại ${targetBuildingIds.length} nhà`
                  : `Chốt ${targetBuildingIds.length} nhà`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={resetOpen && !reportBlocked} onOpenChange={setResetOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Đặt lại {resetGuard?.targetBuildingIds.length} nhà của {periodToLabel(period)}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {mixedState ? "Chỉ bỏ bản chốt hiện tại của nhà ảo hoặc đã xoá " : "Chỉ bỏ bản chốt hiện tại của "}
              <strong>{resetGuard?.buildingNames.join(" · ")}</strong>. Các nhà khác vẫn giữ nguyên.{" "}
              Lịch sử các lần chốt vẫn được lưu. Máy chủ kiểm tra lại toàn tháng trước khi ghi.
              Nếu trạng thái đã đổi, bạn cần tải lại số liệu.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1">
            <Textarea
              name="resetReason" aria-invalid={!!reasonErrors.resetReason} aria-describedby={reasonErrors.resetReason ? "reset-reason-error" : undefined}
              value={resetReason}
              onChange={(event) => {
                setResetReason(event.target.value);
                setReasonErrors((previous) => (previous.resetReason ? { ...previous, resetReason: "" } : previous));
              }}
              rows={3}
              maxLength={1000}
              placeholder="Bắt buộc: lý do đặt lại"
              aria-label="Lý do đặt lại"
            />
            {reasonErrors.resetReason && <p id="reset-reason-error" className="text-sm text-destructive">{reasonErrors.resetReason}</p>}
            {!resetReasonValid && !reasonErrors.resetReason && (
              <p className="text-xs text-muted-foreground">
                {resetReasonProblem === "SYSTEM_MESSAGE"
                  ? "Lý do đang chép câu báo lỗi của hệ thống — ghi lý do thật."
                  : "Lý do cần có 8–1000 ký tự."}
              </p>
            )}
          </div>
          {impactNotice}
          {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={resetMutation.isPending}>Huỷ</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event)=>{event.preventDefault();void confirmReset();}}
              disabled={resetMutation.isPending || !resetValid || refreshingScope || impactBlocks}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {resetMutation.isPending
                ? "Đang đặt lại…"
                : `Đặt lại ${resetGuard?.targetBuildingIds.length} nhà`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={unlockOpen && !reportBlocked}
        onOpenChange={(open) => {
          // Đang gửi thì không cho đóng — đóng giữa chừng là mất câu trả lời.
          if (!open && unlockMutation.isPending) return;
          setUnlockOpen(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Mở khoá {unlockGuard?.buildingIds.length ?? 0} nhà của{" "}
              {periodToLabel(unlockGuard?.period ?? period)}?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                <p>
                  Mở khoá để sửa, lập hoặc huỷ phiếu có ngày trong tháng này của:{" "}
                  <strong>{unlockGuard?.buildingNames.join(" · ")}</strong>.
                </p>
                <p className="font-medium text-amber-700">
                  Phần đã phân bổ cho cổ đông và lương điều hành của những nhà này sẽ bị
                  XOÁ, bản chốt về Nháp — sửa xong phải chốt lại.
                </p>
                <p>Lý do được lưu lại cùng người mở khoá trong lịch sử chốt lợi nhuận.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1">
            <Label htmlFor="profit-unlock-reason">Lý do mở khoá</Label>
            <Textarea
              id="profit-unlock-reason" name="unlockReason" aria-describedby={reasonErrors.unlockReason ? "unlock-reason-error" : undefined}
              value={unlockReason}
              onChange={(event) => {
                setUnlockReason(event.target.value);
                setReasonErrors((previous) => (previous.unlockReason ? { ...previous, unlockReason: "" } : previous));
              }}
              rows={3}
              maxLength={1000}
              placeholder="Bắt buộc: vì sao cần mở khoá (vd: sửa phiếu PC… nhập sai số tiền)"
              aria-invalid={!!reasonErrors.unlockReason || (unlockReason.length > 0 && !unlockReasonValid)}
              disabled={unlockMutation.isPending}
            />
            {reasonErrors.unlockReason && <p id="unlock-reason-error" className="text-sm text-destructive">{reasonErrors.unlockReason}</p>}
            <p
              className={`text-xs ${unlockReasonValid ? "text-muted-foreground" : "text-amber-700"}`}
            >
              {unlockReasonLength}/1000 ký tự
              {unlockReasonValid
                ? ""
                : unlockReasonProblem === "SYSTEM_MESSAGE"
                  ? " — lý do đang chép câu báo lỗi của hệ thống, ghi lý do thật."
                  : " — lý do cần có 8–1000 ký tự."}
            </p>
          </div>
          {impactNotice}
          {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={unlockMutation.isPending}>Huỷ</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                // Giữ hộp mở tới khi máy chủ trả lời: lỗi thì còn nguyên lý do để thử lại.
                event.preventDefault();
                void confirmUnlock();
              }}
              disabled={unlockMutation.isPending || !unlockValid || refreshingScope || impactBlocks}
            >
              {unlockMutation.isPending
                ? "Đang mở khoá…"
                : `Mở khoá ${unlockGuard?.buildingIds.length ?? 0} nhà`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
