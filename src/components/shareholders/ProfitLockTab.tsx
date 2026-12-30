import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { LoadingState, RefreshBar } from "@/components/loading/LoadingState";
import { focusFirstError } from "@/lib/formErrors";
import { profitActionErrorMessage } from "@/lib/profitFeedback";
import { useEffect, useMemo, useState, type ReactNode } from "react";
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
import { closeGroupMessage, useProfitCloseReview } from "@/hooks/useProfitCloseReview";
import { useProfitPostLock } from "@/hooks/useProfitPostLock";
import {
  POST_LOCK_HOW_TO_ADD,
  postLockByBuildingMonth,
  postLockCellKey,
  postLockLockTabLabel,
} from "@/lib/profitPostLock";
import { settlementReportLink } from "@/lib/profitLockPrecheck";
import { openTasks } from "@/lib/profitCloseTasks";
import { FEE_HISTORY_NOTE } from "@/lib/profitReportChecks";
import { isProfitHash } from "@/lib/profitReadModels";
import { formatCurrency } from "@/lib/utils";
import { addDaysISO, formatISODayMonth, monthEndOf } from "@/lib/vnDate";
import { useProfitUnlockSalaryImpact } from "@/hooks/profit-ledger/useProfitLedgerQueries";
import { unlockImpactNeedsAcknowledge } from "@/lib/profitLedger/salaryReaders";
import { currentYear, periodOf, periodToLabel } from "./shareholderUtils";
import { ProfitSalaryImpactNotice, type SalaryImpactMode } from "./ProfitSalaryImpactNotice";
import { CloseHouseDetail } from "./profit-close/CloseHouseDetail";
import { CloseHouseFilters, CloseHouseList, CloseState, type CloseFilter } from "./profit-close/CloseHouseList";
import type { CloseReviewActions } from "./profit-close/CloseTaskCard";
import "./profit-close/profitClose.css";

interface ProfitLockTabProps {
  organizations: ProfitCloseOrganizationScope[];
  report?: CloseReviewActions & {
    organizationId: string;
    period: string;
    buildingIds: readonly string[];
    filtered: boolean;
    partialView: boolean;
    blocked?: boolean;
    feeHistoryShown?: boolean;
    /** Các nhà quyết toán riêng trong cùng bộ lọc. */
    settlements?: ReactNode;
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

/** Một hoặc hai nhà thì gọi tên, nhiều hơn thì đếm. */
function houseNames(rows: readonly { building_name: string }[]): string {
  return rows.length > 0 && rows.length <= 2 ? rows.map((row) => row.building_name).join(" và ") : `${rows.length} nhà`;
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
  // Màn chính đi theo từng nhà. Bảng số dùng để so các nhà và cho thao tác trên nhiều nhà tự chọn.
  const [view, setView] = useState<"nha" | "bang">("nha");
  const [focusId, setFocusId] = useState("");
  // Khung hẹp chỉ đủ chỗ cho một trong hai: danh sách nhà hoặc nhà đang mở.
  const [page, setPage] = useState<"list" | "house">("list");
  const [filter, setFilter] = useState<CloseFilter>("all");
  const [adjustId, setAdjustId] = useState("");
  // Lý do thuộc về đúng tập nhà đã mở hộp. Mở lại cho cùng tập thì còn, sang nhà khác thì trống.
  const [overallReason, setOverallReason] = useState("");
  const [confirmIds, setConfirmIds] = useState<string[]>([]);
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
  // Nguồn chưa kiểm được: người chốt phải nhận là đã tự đối chiếu đúng những phần này.
  const [errorsAck, setErrorsAck] = useState("");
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
  const peerAccessDenied = peersQuery.isError && (peersQuery.error as {code?:string} | null)?.code === "42501";
  const review = useProfitCloseReview({
    organizationId, period, rows: baseRows, preview, peers: totalGroupPeers, peerAccessDenied, enabled: canLock,
  });
  const houseView = canLock && !mixedState && baseRows.length > 0 && view === "nha";
  const focusedId = baseRows.some((row) => row.building_id === focusId) ? focusId : "";
  const focusHouse = review.houses.get(focusedId);
  /** Tập nhà ghi cùng một lượt, kèm việc còn lại của chúng. */
  const scopeOf = (ids: readonly string[]) => {
    const scopeRows = baseRows.filter((row) => ids.includes(row.building_id));
    const scopeIds = scopeRows.map((row) => row.building_id);
    const houses = scopeIds.flatMap((id) => review.houses.get(id) ?? []);
    const missing = expandTotalGroupSelection(scopeIds, totalGroupPeers).added;
    return {
      rows: scopeRows, ids: scopeIds, houses, action: resolveCloseAction(scopeRows), missing,
      open: houses.filter((house) => openTasks(house.tasks).length > 0),
      groupMessage: !missing.length ? "" : closeGroupMessage(scopeIds, baseRows, totalGroupPeers, preview)
        || `Chọn đủ nhóm lương. Còn thiếu ${describeTotalGroupExpansion(scopeIds, missing, totalGroupPeers)?.peerNames ?? "nhà cùng nhóm"}.`,
    };
  };
  // Mở khoá, đặt lại và chốt đều nhắm vào tập này: nhà đang mở cùng nhóm lương của nó, hoặc các nhà đã đánh dấu ở bảng số.
  const active = scopeOf(houseView ? focusHouse?.scope ?? [focusedId] : selectedIds);
  const selectedRows = active.rows;
  // Nhà đang chọn mà đã LOCKED — phạm vi của "Mở khoá" (UNLOCK đòi snapshot
  // đang LOCKED).
  const selectedLockedRows = selectedRows.filter((row) => row.current_snapshot?.status === "LOCKED");
  const selectedLockedIds = selectedLockedRows.map((row) => row.building_id);
  // Nhà đang chọn CÓ snapshot — phạm vi của "Đặt lại" (xoá cả dòng DRAFT).
  const currentByBuilding = new Map(state?.rows.map(row => [row.building_id, row]));
  const resetRows = mixedState ? outOfScopeRows : selectedRows.filter(row =>
    row.current_snapshot && currentByBuilding.get(row.building_id)?.is_settlement === false);
  const resetIds = resetRows.map(row => row.building_id).sort();
  const closeAction = active.action;
  // Hộp xác nhận giữ đúng tập nhà lúc mở, không chạy theo nhà đang xem hay vùng chọn.
  const confirming = scopeOf(confirmIds);
  const recloseMode = confirming.action === "RECLOSE";
  const recloseIds = confirming.ids.join(",");
  // Không tự đổi phạm vi đã xác nhận khi có bản xem trước mới hoặc người khác chốt cùng lúc.
  const signatureOf = (scope: ReturnType<typeof scopeOf>) => JSON.stringify([
    scopeKey, state?.state_hash, preview?.source_hash, scope.action, scope.ids, previewAdjustmentsKey,
    scope.houses.map(house => [house.id, house.tasks.map(t => [t.key, t.stamp, t.mark?.at])]),
    scope.rows.map(r => [r.current_snapshot?.locked_at, r.unallocated_profit, r.management_salary])]);
  const [confirmedScope, setConfirmedScope] = useState("");
  const changedWhileConfirming = confirmOpen && confirmedScope !== signatureOf(confirming);
  const limits = [...review.errors, ...confirming.houses.flatMap(house => house.incompleteFees.length
    ? [`${house.name} chưa kiểm đủ căn cứ cho ${house.incompleteFees.join(", ")}.`] : [])];
  const errorsKey = JSON.stringify([confirming.ids, limits]);
  const errorsAcked = !limits.length || errorsAck === errorsKey;
  // Việc mới hiện ra trong lúc hộp đang mở: phải quay lại xử lý, không xác nhận lướt trong hộp.
  const reopened = confirming.open.length > 0 || !!confirming.groupMessage;
  const hasInvalidResidualDisposition = (scopeRows: readonly ProfitLockDisplayRow[]) => scopeRows.some(row =>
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
      return { mode: "RECLOSE", organizationId, periodMonth: period, buildingIds: recloseIds.split(",") };
    }
    return null;
  }, [unlockOpen, unlockGuard, resetOpen, resetGuard, confirmOpen, recloseMode, organizationId, period, recloseIds]);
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
    setFocusId("");
    setPage("list");
    setAdjustId("");
    setOverallReason("");
    setConfirmIds([]);
    setRowErrors({});
    setSelectionError("");
    setPreviewSourceError('');
    setOverallReasonError(null);
  }, [scopeKey]);

  // Mở sẵn nhà còn phiếu phải xử lý, rồi giữ nguyên nhà đó khi việc của nó xong dần. Khai SAU effect đổi phạm vi, nếu
  // không nó bị xoá ngay trong cùng lần commit và không mở nhà nào.
  useEffect(() => {
    if (focusedId || !baseRows.length) return;
    const open = baseRows.filter((row) => row.current_snapshot?.status !== "LOCKED");
    const first = open.find((row) => preview?.blocking_vouchers.some((v) => v.building_id === row.building_id)) ?? open[0] ?? baseRows[0];
    setFocusId(first.building_id);
  }, [focusedId, baseRows, preview]);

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

  // Có gì để "Bỏ chỉnh sửa": đã động vào vùng chọn, hoặc đã sửa nháp của phạm vi này.
  const hasLocalEdits =
    (selection.scopeKey === scopeKey && selection.touched) ||
    (form.scopeKey === scopeKey && Object.keys(form.dirty).length > 0);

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

  const openHouse = (id: string, focus = false) => {
    setView("nha");
    setFocusId(id);
    setPage("house");
    setTimeout(() => {
      const panel = document.getElementById("profit-close-house");
      if (!panel) return;
      // Khung hẹp giấu danh sách khi mở nhà, nên nút vừa bấm mất focus.
      if (focus || !document.activeElement?.matches(".pc-house") || !document.activeElement.getClientRects().length) panel.focus({ preventScroll: true });
      const { top } = panel.getBoundingClientRect();
      if (top < 0 || top > window.innerHeight * 0.7) panel.scrollIntoView?.({ block: "start" });
    }, 0);
  };
  const focusCloseRows = (errors: Record<string, string>) => {
    if (houseView) {
      const id = Object.keys(errors)[0];
      setFocusId(id);
      setPage("house");
      setAdjustId(id);
    }
    void focusFirstError(Object.fromEntries(Object.entries(errors).map(([id, message]) => [
      `${id}:${rowErrorField(message)}`, message,
    ])));
  };
  const openCloseConfirmation = (ids: readonly string[]) => {
    if (writesBlocked || refreshingScope || mixedState) return;
    const scope = scopeOf(ids);
    setSelectionError('');
    if (scope.open.length) {
      openHouse(scope.open[0].id, true);
      return;
    }
    setActionError('');
    const problem = scope.groupMessage ? scope.groupMessage
      : scope.action === "EMPTY" ? 'Chọn ít nhất một nhà để chốt'
      : scope.action === "MIXED" ? 'Vùng chọn đang lẫn nhà đã chốt và nhà chưa chốt — tách làm hai lượt' : '';
    if (problem) {
      setSelectionError(problem);
      void focusFirstError({ profitBuildings: problem });
      return;
    }
    const validation = validateProfitCloseDrafts(scope.ids, activeDrafts, {
      reclose: false, overallReason: "", unallocatedProfitByBuilding,
    });
    setRowErrors(validation.rowErrors);
    if (!validation.valid) {
      focusCloseRows(validation.rowErrors);
      return;
    }
    if (hasInvalidResidualDisposition(scope.rows)) return;
    if (previewInputPending || previewQuery.isFetching || previewStale) {
      toast.info("Đang cập nhật preview theo điều chỉnh mới nhất");
      return;
    }
    if (!preview?.source_hash) {
      const message='Chưa xác nhận được dữ liệu nguồn. Tải lại số liệu trước khi chốt.';
      setPreviewSourceError(message);void focusFirstError({profitPreviewSource:message});
      return;
    }
    // Mỗi lần mở hộp phải xác nhận lại phần máy chưa kiểm được (không nhớ từ lượt trước).
    setErrorsAck("");
    setOverallReasonError(null);
    if (scope.ids.join() !== confirmIds.join()) setOverallReason("");
    setConfirmIds(scope.ids);
    setConfirmedScope(signatureOf(scope));
    setConfirmOpen(true);
  };

  const closeBlocked = writesBlocked || refreshingScope || previewStale || previewInputPending || closeMutation.isPending;
  const canConfirm = !closeBlocked && canLock && !mixedState && (confirming.action === "CLOSE" || recloseMode) &&
    !changedWhileConfirming && !reopened && !review.checking && errorsAcked && !hasInvalidResidualDisposition(confirming.rows) && !impactBlocks;

  const confirmClose = async () => {
    if (!preview || !canConfirm || previewQuery.isFetching) return;
    setActionError('');
    const validation = validateProfitCloseDrafts(confirming.ids, activeDrafts, {
      reclose: recloseMode, overallReason, unallocatedProfitByBuilding,
    });
    setOverallReasonError(validation.overallReasonError);
    if (validation.overallReasonError) {
      void focusFirstError({ overallReason: validation.overallReasonError });
      return;
    }
    if (!validation.valid) {
      setRowErrors(validation.rowErrors);
      setConfirmOpen(false);
      focusCloseRows(validation.rowErrors);
      return;
    }
    try {
      await closeMutation.mutateAsync({
        organizationId,
        periodMonth: period,
        buildingIds: confirming.ids,
        adjustments: buildProfitCloseAdjustments(
          confirming.ids,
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
      const written = new Set(confirming.ids);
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
  const monthName = `tháng ${Number(period.slice(5, 7))}`;
  const nextMonthDay = formatISODayMonth(addDaysISO(monthEndOf(period), 1));
  const houses = [...review.houses.values()];
  const staleIds = new Set(rows.filter(row => row.current_snapshot?.status === "LOCKED" && row.is_stale).map(row => row.building_id));
  // Số đang gõ dở (NaN) thì giữ số máy chủ, không in "NaN ₫".
  const shownAfter = (row: ProfitLockDisplayRow) => {
    const amount = activeDrafts[row.building_id]?.adjustmentAmount ?? row.current_snapshot?.adjustment_amount ?? 0;
    return Number.isFinite(amount) ? row.computed_profit + amount - row.management_salary : row.distributable_profit;
  };
  const refreshAll = () => {
    void stateQuery.refetch();
    if (canLock) { void previewQuery.refetch(); void peersQuery.refetch(); review.refresh(); }
  };
  const readyIds = houses.filter(house => house.state === "xong" || house.state === "thieu").map(house => house.id);
  const settlements = report ? report.settlements : separate.length > 0 && (
    <div className="flex flex-col gap-2">
      {separate.map(row => (
        <div className="flex flex-wrap items-center gap-2" key={row.building_id}>
          <strong>{row.building_name}</strong>
          <Badge variant={row.closed ? "default" : "secondary"}>{row.closed ? "Đã quyết toán" : "Chưa quyết toán"}</Badge>
          {review.operatedBuildingIds.has(row.building_id) && (
            <Link className="underline underline-offset-2" to={settlementReportLink(row.building_id, period)}>Xem quyết toán vận hành</Link>
          )}
        </div>
      ))}
    </div>
  );
  const settlementBox = settlements && (
    <div className="pc-aside">
      <strong>Quyết toán riêng, không chốt ở đây</strong>
      {settlements}
    </div>
  );
  const adjustmentFields = (row: ProfitLockDisplayRow) => {
    const draft = activeDrafts[row.building_id] ?? { adjustmentAmount: 0, adjustmentReason: "" };
    const rowError = rowErrors[row.building_id];
    const field = rowError && rowErrorField(rowError);
    return {
      amount: (
        <SignedAdjustmentInput
          value={draft.adjustmentAmount}
          onChange={(value) => updateDraft(row.building_id, { adjustmentAmount: value })}
          label={`Điều chỉnh lợi nhuận ${row.building_name}`}
          name={`${row.building_id}:adjustmentAmount`}
          error={field === "adjustmentAmount" ? rowError : undefined}
        />
      ),
      reason: (
        <Input
          name={`${row.building_id}:adjustmentReason`}
          value={draft.adjustmentReason}
          onChange={(event) => updateDraft(row.building_id, { adjustmentReason: event.target.value })}
          placeholder={draft.adjustmentAmount === 0 ? "Không bắt buộc" : "Lý do (ít nhất 8 ký tự)"}
          maxLength={500}
          aria-invalid={field === "adjustmentReason"}
          aria-describedby={field === "adjustmentReason" ? `${row.building_id}:adjustmentReason-error` : undefined}
          aria-label={`Lý do điều chỉnh ${row.building_name}`}
        />
      ),
      error: rowError && <p role="alert" id={`${row.building_id}:${field}-error`} className="text-xs text-destructive">{rowError}</p>,
    };
  };

  /** Nhà đang mở: số tiền, việc cần làm và thanh chốt ở chân. */
  const houseDetail = () => {
    const row = rows.find(item => item.building_id === focusedId);
    if (!row || !focusHouse) return null;
    const { state: houseState, locked, name } = focusHouse;
    const open = openTasks(focusHouse.tasks).length;
    const waiting = houseState === "cho" ? active.open.find(house => house.id !== focusHouse.id) : undefined;
    const start = houses.indexOf(focusHouse);
    const next = waiting ?? [...houses.slice(start + 1), ...houses.slice(0, start)].find(house => !house.locked);
    const stale = staleIds.has(row.building_id);
    const canCloseNow = (locked ? stale && active.action === "RECLOSE" && !active.open.length && !active.groupMessage : houseState === "xong" || houseState === "thieu");
    const [title, hint] = locked
      ? [`${name} đã chốt ${monthName}`, !stale ? "Các nhà khác vẫn xử lý và chốt bình thường."
        : active.open.length ? `Số liệu nguồn đã đổi. Xem xong các mục của ${active.open.map(house => house.name).join(", ")} thì chốt lại được.`
        : active.groupMessage ? `Số liệu nguồn đã đổi. ${active.groupMessage}`
        : "Số liệu nguồn đã đổi sau lúc chốt."]
      : houseState === "chan" ? [`Chưa chốt được: còn ${open} mục phải làm`, "Làm mục Phải xử lý trước, rồi tới các mục còn lại."]
      : houseState === "kiem" ? ["Đang kiểm tra nhà này", "Đối chiếu xong thì biết nhà này còn gì phải làm."]
      : houseState === "xem" ? [`Còn ${open} mục chưa đối chiếu`, "Sửa cho đúng, hoặc xác nhận giữ nguyên từng mục, thì chốt được."]
      : houseState === "cho" && waiting ? [`${name} đã xong, ${waiting.name} còn ${openTasks(waiting.tasks).length} mục`, ""]
      : houseState === "thieu" ? ["Không còn mục nào, nhưng máy chưa kiểm đủ", "Bạn tự đối chiếu phần còn thiếu rồi xác nhận trong hộp chốt."]
      : ["Đã xong, chốt được", "Chỉ khoá phiếu của nhà này, các nhà khác vẫn sửa được."];
    const label = postLockLockTabLabel(postLockCells.get(postLockCellKey(row.building_id, period)));
    const fields = adjustmentFields(row);
    const percent = row.shareholder_percent_total + (row.house_pool_percent ?? 0);
    const draft = activeDrafts[row.building_id];
    return (
      <CloseHouseDetail
        key={focusHouse.id}
        house={focusHouse}
        stale={stale}
        numbers={{
          revenue: row.revenue, expense: row.expense, salary: row.management_salary,
          adjustment: draft && Number.isFinite(draft.adjustmentAmount) ? draft.adjustmentAmount : row.adjustment_amount,
          after: shownAfter(row), percent, kept: row.unallocated_profit,
          shared: row.shareholder_allocated_amount + (row.house_pool_amount ?? 0),
        }}
        postLock={locked && label ? `${label}. ${POST_LOCK_HOW_TO_ADD}.` : null}
        adjustment={isEditing && (!locked || stale) && <>
          <label>Số điều chỉnh (âm là trừ){fields.amount}</label>
          <label>Lý do{fields.reason}</label>
          {fields.error}
        </>}
        adjustmentOpen={adjustId === row.building_id || !!rowErrors[row.building_id]}
        onAdjustment={() => setAdjustId(id => id === row.building_id ? "" : row.building_id)}
        actions={reportBlocked ? undefined : report}
        busy={review.checking || reportBlocked}
        onMark={(tasks, kept) => review.mark({ buildingId: row.building_id, tasks, kept })}
        onBack={() => {
          setPage("list");
          setTimeout(() => document.querySelector<HTMLElement>('.pc-house[aria-pressed="true"]')?.focus(), 0);
        }}
        footer={
          <div className="pc-foot">
            <div className="pc-foot__text">
              <strong>{title}</strong>
              {!locked && focusHouse.mateNames.length > 0
                ? `${[name, ...focusHouse.mateNames].join(" và ")} chia chung lương điều hành nên phải chốt cùng lúc.` : hint}
            </div>
            <div className="pc-foot__acts">
              {next && (
                <button type="button" className="pc-btn" onClick={() => openHouse(next.id, true)}>
                  {waiting ? "Sang " : "Nhà tiếp theo: "}{next.name}
                </button>
              )}
              {locked && hasSnapshots && canUnlock && (
                <button type="button" className="pc-btn pc-btn--danger" onClick={openUnlockConfirmation}
                  disabled={!canOpenUnlock || unlockMutation.isPending || resetMutation.isPending || closeMutation.isPending}>
                  Mở khoá {houseNames(selectedLockedRows)}
                </button>
              )}
              {(!locked || stale) && (
                <button type="button" className="pc-btn pc-btn--main" onClick={() => openCloseConfirmation(active.ids)}
                  disabled={closeBlocked || review.checking || !canCloseNow}>
                  {locked ? "Chốt lại " : "Chốt "}{houseNames(active.rows)}
                </button>
              )}
            </div>
          </div>
        }
      />
    );
  };
  // Nhắc lại ở hộp xác nhận: mục đã chọn giữ nguyên, và các điều nên biết dù chưa ai bấm xem.
  const asIs = confirming.houses.flatMap(house => house.tasks.filter(task => task.mark || task.level === 3).map(task => ({ house, task })));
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
            {houseView && <p className="text-xs text-muted-foreground">Chọn một nhà, xử lý từng mục của nhà đó, rồi chốt.</p>}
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
            onClick={refreshAll}
            disabled={
              !organizationId ||
              previewQuery.isFetching ||
              stateQuery.isFetching ||
              closeMutation.isPending ||
              resetMutation.isPending
            }
          >
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${previewQuery.isFetching || stateQuery.isFetching ? "animate-spin" : ""}`} />
            {canLock ? "Tải lại và kiểm tra lại" : "Tải lại số nguồn"}
          </Button>

          {/* Luôn đứng chỗ (chỉ xám khi chưa có gì để bỏ): trước đây nút chỉ mọc ra sau lần
              tick đầu ⇒ đẩy các nút bên cạnh; và bấm xong vùng chọn về 0 nhà, không gieo lại. */}
          {canLock && !houseView && (
            <Button
              className="ph-control ph-control--strong"
              onClick={() => {
                setSelection({ scopeKey, ids: defaultSelectionIds(baseRows), touched: false });
                resetDraftsFromPreview();
              }}
              disabled={closeMutation.isPending || !hasLocalEdits}
            >
              Bỏ chỉnh sửa
            </Button>
          )}

          {houseView && houses.some(house => !house.locked) && (
            <Button
              className="ph-btn-primary"
              onClick={() => openCloseConfirmation(readyIds)}
              disabled={closeBlocked || review.checking || !readyIds.length}
            >
              <Lock className="mr-1.5 h-3.5 w-3.5" />
              {readyIds.length ? `Chốt ${readyIds.length} nhà đã xong` : "Chưa có nhà nào xong"}
            </Button>
          )}
          {canLock && !mixedState && rows.length > 0 && !houseView && (
            <Button
              className="ph-btn-primary"
              onClick={() => openCloseConfirmation(selectedIds)}
              disabled={closeBlocked || hasInvalidResidualDisposition(selectedRows) || (review.checking && !active.open.length)}
              title={
                active.open.length ? active.open.map(house => `${house.name}: ${openTasks(house.tasks)[0].title}`).join("\n") :
                active.groupMessage || (closeAction === "MIXED"
                  ? "Vùng chọn đang lẫn nhà đã chốt và nhà chưa chốt — chốt và chốt lại là hai thao tác khác nhau, phải tách làm hai lượt."
                  : undefined)
              }
            >
              <Lock className="mr-1.5 h-3.5 w-3.5" />
              {active.open.length ? `Còn ${active.open.length} nhà chưa xong, mở nhà đầu tiên` : closeAction === "RECLOSE"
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
          {hasSnapshots && canUnlock && !houseView && (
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

          {hasSnapshots && canUnlock && !houseView && (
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
      {review.marksFailed && (
        <p role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive">
          Chưa tải được các mục đã xác nhận, nên chưa chốt được.{" "}
          <button type="button" className="font-semibold underline" onClick={review.refresh}>Tải lại</button>
        </p>
      )}
      {review.historyIncomplete && !report?.feeHistoryShown && (
        <p role="note" className="text-xs text-muted-foreground">{FEE_HISTORY_NOTE}</p>
      )}
      {canLock && !mixedState && review.errors.length > 0 && (
        <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <strong>Có phần máy chưa kiểm được</strong>
          {review.errors.map(message => <p key={message}>{message}</p>)}
        </div>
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
              : houseView ? " Mở từng nhà có nhãn Số đã đổi, xem lại rồi bấm Chốt lại để ghi theo số mới."
                : " Chọn những nhà đó rồi bấm “Chốt lại” để ghi theo số mới."}
          </AlertDescription>
        </Alert>
      )}

      {!houseView && settlementBox}

      {/* Theo quyền chốt, không theo vùng chọn: trước đây tick/bỏ tick (EMPTY/MIXED) làm cảnh
          báo này hiện/ẩn và đẩy cả bảng lên xuống. */}
      {monthNotEnded && canLock && rows.length > 0 && !mixedState && (
        <p className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900">
          <strong>{monthName.replace("t", "T")} chưa hết, nên chốt từ ngày {nextMonthDay}.</strong>{" "}
          Phiếu ghi sau khi chốt sẽ bị khoá, muốn ghi tiếp phải mở khoá, mất phần đã chia và chốt lại.
          Trong lúc chờ, bạn xử lý trước các mục của từng nhà.
        </p>
      )}

      {canLock && !mixedState && rows.length > 0 && (
        <div className="pc">
          <div className="pc-tools">
            {houseView ? <CloseHouseFilters houses={houses} filter={filter} onFilter={(value) => { setFilter(value); setPage("list"); }} />
              : <p className="pc-filters">Đánh dấu nhà cần thao tác. Bấm trạng thái của một nhà để xem các mục của nhà đó.</p>}
            <div className="pc-views" role="group" aria-label="Cách xem">
              <button type="button" aria-pressed={houseView} onClick={() => setView("nha")}>Từng nhà</button>
              <button type="button" aria-pressed={!houseView} onClick={() => setView("bang")}>Bảng số</button>
            </div>
          </div>
          {houseView && (
            <div className="relative">
              <RefreshBar active={(review.checking || previewInputPending || previewQuery.isFetching) && !dataLoading} label="Đang kiểm tra lại số liệu chốt" />
              <div className="pc-split" data-page={page}>
                <CloseHouseList
                  houses={houses} filter={filter} focusId={focusedId} staleIds={staleIds} onPick={openHouse}
                  amounts={new Map(rows.map(row => [row.building_id, shownAfter(row)]))}
                >
                  {settlementBox}
                </CloseHouseList>
                {houseDetail()}
              </div>
            </div>
          )}
        </div>
      )}

      {!houseView && (rows.length > 0 || !separate.length) && <div className="ph-card">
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
                  const allocatedPercent = row.shareholder_percent_total + (row.house_pool_percent ?? 0);
                  const house = review.houses.get(row.building_id);
                  // Chỉ nhà ĐANG CHỌN mới sửa được điều chỉnh: nhà không chọn thì
                  // số nhập vào cũng không được ghi, bày ô trống là mời gõ vào hư không.
                  const rowEditable = isEditing && rowSelected;
                  const draft = activeDrafts[row.building_id] ?? {
                    adjustmentAmount: row.current_snapshot?.adjustment_amount ?? 0,
                    adjustmentReason: row.current_snapshot?.adjustment_reason ?? "",
                  };
                  const fields = adjustmentFields(row);
                  const displayedDistributable = shownAfter(row);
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
                        {house && !mixedState && (
                          <button type="button" className="mt-1" onClick={() => openHouse(row.building_id, true)}
                            aria-label={`Xem các mục của ${row.building_name}`} title={openTasks(house.tasks).map(task => task.title).join("\n") || undefined}>
                            <CloseState house={house} />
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
                            {fields.amount}
                            {fields.reason}
                            {fields.error}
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

      {!houseView && <div className="ph-grid-2-lock">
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
      </div>}
      </>
      </QueryRegion>
      </div>

      <AlertDialog open={confirmOpen && !reportBlocked} onOpenChange={setConfirmOpen}>
        <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {recloseMode ? "Chốt lại" : "Chốt"} lợi nhuận {monthName}/{period.slice(0, 4)} cho {houseNames(confirming.rows)}?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                {confirming.rows.length > 2 && <p><strong>{confirming.rows.map((row) => row.building_name).join(" · ")}</strong></p>}
                <p>Chỉ ghi {houseNames(confirming.rows)}, theo đủ thu chi trong kỳ. Chốt xong, muốn sửa số tiền hoặc kỳ của phiếu phải mở khoá và ghi lý do. Phiếu chưa chi vẫn bấm Chi được.</p>
                {recloseMode && <p>Chốt lại sẽ thay số hiện tại và lưu phiên bản cũ.</p>}
                {recloseMode && confirming.rows.some(r => r.current_snapshot?.unallocated_disposition === "CARRY_FORWARD") && (
                  <p className="font-medium text-amber-700">Bản cũ có khoản chuyển kỳ sau. Khi chốt lại, phần dư mới sẽ vào Quỹ lợi nhuận.</p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 rounded-lg bg-muted p-3 text-sm tabular-nums">
            <dt className="font-semibold">Lợi nhuận sau lương</dt>
            <dd className="text-right font-semibold">{formatCurrency(confirming.rows.reduce((sum, row) => sum + row.distributable_profit, 0))}</dd>
            <dt>Chia cổ đông</dt>
            <dd className="text-right">{formatCurrency(confirming.rows.reduce((sum, row) => sum + row.shareholder_allocated_amount + (row.house_pool_amount ?? 0), 0))}</dd>
            <dt>Phần lợi nhuận giữ lại</dt>
            <dd className="text-right">{formatCurrency(confirming.rows.reduce((sum, row) => sum + row.unallocated_profit, 0))}</dd>
          </dl>
          <div className="space-y-2 text-sm" data-testid="profit-lock-precheck">
            {asIs.length > 0 ? (
              <div>
                <strong>{asIs.length} mục giữ nguyên khi chốt</strong>
                <ul className="mt-1 max-h-36 list-disc space-y-0.5 overflow-y-auto pl-5 text-muted-foreground">
                  {asIs.map(({ house, task }) => (
                    <li key={house.id + task.key}>{house.name}: {task.title}{task.mark?.answer ? ` (${task.mark.answer})` : ""}</li>
                  ))}
                </ul>
              </div>
            ) : !review.checking && !limits.length && !reopened && (
              <p className="text-muted-foreground">Không còn mục nào cần xem ở {houseNames(confirming.rows)}.</p>
            )}
            {review.checking && <p role="status" className="text-muted-foreground">Đang kiểm tra lại các nhà sắp chốt…</p>}
            {limits.length > 0 && (
              <label className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900">
                <Checkbox
                  checked={errorsAcked}
                  onCheckedChange={(value) => setErrorsAck(value === true ? errorsKey : "")}
                  aria-label="Đã tự đối chiếu phần máy chưa kiểm được"
                  disabled={closeMutation.isPending}
                />
                <span className="max-h-36 overflow-y-auto"><strong>Chưa kiểm đủ · </strong>{limits.join(" ")} Tôi đã tự đối chiếu phần này.</span>
              </label>
            )}
            {monthNotEnded && (
              <p className="rounded-md bg-amber-50 p-2 font-medium text-amber-900">
                {monthName.replace("t", "T")} chưa hết. Phiếu ghi sau lúc chốt sẽ bị khoá. Muốn sửa phải mở khoá, phần đã chia cho cổ đông bị xoá và phải chốt lại.
              </p>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="profit-close-reason">{recloseMode ? "Lý do chốt lại" : "Ghi chú lần chốt (không bắt buộc)"}</Label>
            <Textarea
              id="profit-close-reason"
              name="overallReason"
              value={overallReason}
              onChange={(event) => {
                setOverallReason(event.target.value);
                setOverallReasonError(null);
              }}
              rows={2}
              maxLength={1000}
              placeholder={recloseMode ? "Bắt buộc: vì sao cần thay số đã chốt" : undefined}
              disabled={closeMutation.isPending}
              aria-invalid={!!overallReasonError}
              aria-describedby={overallReasonError ? "overallReason-error" : undefined}
            />
            {overallReasonError && <p role="alert" id="overallReason-error" className="text-sm text-destructive">{overallReasonError}</p>}
          </div>
          {reopened ? (
            <p role="alert" className="text-sm text-destructive">
              {confirming.groupMessage || `${confirming.open[0].name} vừa có mục mới phải xem: ${openTasks(confirming.open[0].tasks)[0].title}. Đóng hộp này để xử lý.`}
            </p>
          ) : changedWhileConfirming && <p role="alert" className="text-sm text-destructive">Dữ liệu hoặc phạm vi chốt đã thay đổi. Đóng hộp thoại và kiểm tra lại trước khi chốt.</p>}
          {recloseMode && impactNotice}
          {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={closeMutation.isPending}>Để sau</AlertDialogCancel>
            <AlertDialogAction onClick={(event)=>{event.preventDefault();void confirmClose();}} disabled={!canConfirm}>
              {closeMutation.isPending ? "Đang xử lý…" : `${recloseMode ? "Chốt lại" : "Chốt"} ${houseNames(confirming.rows)}`}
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
