import { QueryRegion, type RegionQuery } from "@/components/errors/QueryRegion";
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
  Wallet,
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
  unallocatedReasonProblem,
  buildProfitCloseAdjustments,
  buildProfitPreviewAdjustments,
  describeTotalGroupExpansion,
  expandTotalGroupSelection,
  hasUnallocatedProfitResidual,
  mergeProfitCloseDrafts,
  normalizeUnallocatedDisposition,
  parseSignedAdjustment,
  reasonProblem,
  resolveCloseAction,
  resolveProfitCloseOrganizationId,
  unallocatedDispositionLabel,
  validateProfitCloseDrafts,
  RESET_REASON_SYSTEM_MESSAGE,
  UNALLOCATED_REASON_SYSTEM_MESSAGE,
  UNLOCK_REASON_SYSTEM_MESSAGE,
  type ProfitCloseDraftMap,
  type ProfitUnallocatedDisposition,
} from "@/lib/profitClose";
import { useCashbookMonthlyClosingStatus } from "@/hooks/useCashbookClosing";
import { useProfitLockChecks } from "@/hooks/useProfitLockChecks";
import { useProfitPostLock } from "@/hooks/useProfitPostLock";
import {
  POST_LOCK_HOW_TO_ADD,
  postLockByBuildingMonth,
  postLockCellKey,
  postLockLockTabLabel,
} from "@/lib/profitPostLock";
import {
  LANDLORD_OPERATED_LOCK_LABEL,
  lockPrecheckSignature,
  resolveLockPrecheck,
} from "@/lib/profitLockPrecheck";
import { FixedFeeIssueList } from "@/components/reports/ProfitReportChecks";
import { formatCurrency } from "@/lib/utils";
import { useProfitUnlockSalaryImpact } from "@/hooks/profit-ledger/useProfitLedgerQueries";
import { unlockImpactNeedsAcknowledge } from "@/lib/profitLedger/salaryReaders";
import { currentYear, periodOf, periodToLabel } from "./shareholderUtils";
import { ProfitSalaryImpactNotice, type SalaryImpactMode } from "./ProfitSalaryImpactNotice";

interface ProfitLockTabProps {
  organizations: ProfitCloseOrganizationScope[];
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

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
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
type ProfitRowField = "adjustmentAmount" | "adjustmentReason" | "unallocatedDisposition" | "unallocatedReason";
function rowErrorField(message: string): ProfitRowField {
  if (message.startsWith("Số điều chỉnh")) return "adjustmentAmount";
  if (message.includes("chưa phân bổ")) return message.includes("chọn") ? "unallocatedDisposition" : "unallocatedReason";
  return "adjustmentReason";
}

function shortHash(hash: string | null | undefined): string {
  return hash ? `${hash.slice(0, 8)}…${hash.slice(-6)}` : "—";
}

export default function ProfitLockTab({ organizations }: ProfitLockTabProps) {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const period = periodOf(year, month);
  const [organizationId, setOrganizationId] = useState("");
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
  const [confirmedScope, setConfirmedScope] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetGuard, setResetGuard] = useState<{
    organizationId: string;
    period: string;
    stateHash: string;
    snapshotIds: string[];
    /** null = cả kỳ, kể cả dòng legacy trên toà ảo/đã xoá. */
    targetBuildingIds: string[] | null;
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
    buildingIds: string[];
    buildingNames: string[];
  } | null>(null);
  const [unlockReason, setUnlockReason] = useState("");
  const unlockReasonLength = unlockReason.trim().length;
  const unlockReasonProblem = reasonProblem(unlockReason, 8, 1000);
  const unlockReasonValid = unlockReasonProblem === null;
  // Đã bấm "Chốt" ít nhất một lần trong phạm vi này: chỉ từ lúc đó mới hiện lỗi phần chưa
  // phân bổ — kiểm sống từ lúc mở trang làm cảnh báo/dòng lỗi bật tắt theo từng phím gõ.
  const [closeAttemptScope, setCloseAttemptScope] = useState<string | null>(null);
  const closeAttempted = closeAttemptScope === scopeKey;
  // Rà 21/10 F20: chữ ký tập cảnh báo chi cố định mà người chốt đã tick "đã xem".
  const [precheckAck, setPrecheckAck] = useState<string | null>(null);
  const selectedOrganization = organizations.find(
    (organization) => organization.organization_id === organizationId,
  );
  const canLock = selectedOrganization?.can_lock ?? false;
  const canUnlock = selectedOrganization?.can_unlock ?? false;

  // ── PA4: hai lưới an toàn trước khi chốt lợi nhuận ──────────────────
  //
  // (1) Sổ quỹ chưa chốt. Chốt LN mà sổ quỹ chưa ai đếm thì con số lợi nhuận
  //     chưa có ai đứng ra bảo đảm — và sau khi chia cho cổ đông thì phiếu của
  //     tháng đó bị TRIGGER khoá, muốn sửa phải mở khoá (xoá phân bổ, chốt lại).
  //     CẢNH BÁO MỀM theo quyết định của chủ: không bao giờ chặn tay chủ.
  const closingStatusQuery = useCashbookMonthlyClosingStatus(organizationId, period);
  //     Bốn nhóm, cố ý tách theo VIỆC CỦA AI. Đo trên trình duyệt: chủ mở hộp
  //     thoại chốt "Hiệp Thu" thì ăn blocker NO_CONFIRMER — sổ đó chốt được
  //     nhưng phải NATHAN đề nghị, chủ chỉ ký. Bày một nút "Chốt sổ" cho chủ ở
  //     đây là dẫn người ta vào cửa đóng.
  const cashbookGaps = useMemo(() => {
    const rows = closingStatusQuery.data ?? [];
    const open = rows.filter((r) => !r.covered && r.needs_closing);
    const waiting = open.filter((r) => r.has_pending_request);
    const rest = open.filter((r) => !r.has_pending_request);
    return {
      // đề nghị chờ ký — tách riêng phần chờ CHÍNH TÔI ký
      waiting,
      waitingMine: waiting.filter((r) => r.i_can_confirm),
      // tôi giữ sổ + tôi đề nghị được + có người khác ký được
      mine: rest.filter((r) => r.i_can_propose),
      // hệ đủ hai bên nhưng người phải bấm là NGƯỜI KHÁC
      others: rest.filter((r) => !r.i_can_propose && r.can_be_closed),
      // không chốt được vì chỉ MỘT người dính líu tới sổ — nhắc là vô nghĩa,
      // phải gán ai đó vào vai trò "Kế toán" trước
      noSigner: rest.filter((r) => !r.can_be_closed),
      total: open.length,
    };
  }, [closingStatusQuery.data]);

  // (2) Tháng chưa kết thúc. Thói quen hiện tại là chốt từ giữa tháng (07/2026
  //     chốt đủ 17/17 nhà từ 20/07) — kéo theo tháng bị khoá khi còn đang ghi
  //     phiếu, rồi phải bấm "Mở khoá tháng" liên tục.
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
  const state = stateQuery.data;
  // Lưới thứ hai cho placeholderData của preview: số của tổ chức/tháng khác không bao giờ
  // được hiện hay nạp vào nháp của lựa chọn hiện tại.
  const preview =
    previewQuery.data &&
    previewQuery.data.organization_id === organizationId &&
    previewQuery.data.period_month === period
      ? previewQuery.data
      : undefined;
  const previewRows = useMemo(() => preview?.rows ?? [], [preview]);
  const stateRows = useMemo<ProfitLockDisplayRow[]>(
    () => (state?.rows ?? []).map((row): ProfitLockDisplayRow => ({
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
      unallocated_profit: row.unallocated_profit,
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
    [state],
  );
  // Người chỉ có quyền mở khoá không tải preview ⇒ đếm theo bảng ĐANG HIỂN THỊ (baseRows),
  // không theo previewRows (trước đây luôn rỗng ⇒ "Đã chốt toàn bộ" sai, không bao giờ báo lệch nguồn).
  const statusRows: ProfitLockDisplayRow[] = canLock ? previewRows : stateRows;
  const hasLocked = statusRows.some((row) => row.current_snapshot?.status === "LOCKED");
  const hasUnlocked = statusRows.some((row) => row.current_snapshot?.status !== "LOCKED");
  const sourceStale = canLock
    ? Boolean(preview?.is_stale)
    : stateRows.some((row) => row.current_snapshot?.status === "LOCKED" && row.is_stale);
  const hasAnyLockedSnapshot = (state?.locked_count ?? 0) > 0;
  const hasSnapshots = (state?.snapshot_count ?? 0) > 0;
  // Nhà đã chốt xen nhà chưa chốt giờ là trạng thái BÌNH THƯỜNG — đó chính là
  // cái mà chốt-theo-từng-nhà tạo ra. Chỉ còn snapshot trên toà ảo/đã xoá mới là
  // hỏng thật và vẫn phải "Đặt lại".
  const mixedState = Boolean(state?.has_out_of_scope_snapshots);
  const peersQuery = useProfitTotalGroupPeers(organizationId);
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
  const selectedSnapshotBuildingIds = useMemo(
    () =>
      selectedRows
        .filter((row) => row.current_snapshot)
        .map((row) => row.building_id),
    [selectedRows],
  );
  const targetBuildingIds = useMemo(
    () => selectedRows.map((row) => row.building_id),
    [selectedRows],
  );
  // Rà 21/10 F20 + F07: bộ dò chi cố định cho đúng các nhà sắp chốt (chỉ tải khi chốt
  // được) và danh sách toà vận hành cho chủ nhà (lỗi/không quyền ⇒ im lặng, không nhãn).
  const lockChecks = useProfitLockChecks({
    organizationId,
    period,
    targetBuildingIds,
    enabled: canLock,
  });
  const precheck = resolveLockPrecheck({
    hasTargets: targetBuildingIds.length > 0,
    isLoading: lockChecks.isLoading,
    isError: lockChecks.isError,
    checks: lockChecks.checks,
  });
  const precheckSignature = lockPrecheckSignature(targetBuildingIds, lockChecks.checks, precheck.status);
  const closeScope = JSON.stringify([organizationId, period, targetBuildingIds, preview?.source_hash, precheckSignature]);
  const changes = preview?.changes?.filter(row => targetBuildingIds.includes(row.building_id)) ?? [];
  const precheckAcked = !precheck.needsAck || precheckAck === precheckSignature;
  const closeAction = useMemo(
    () => resolveCloseAction(selectedRows),
    [selectedRows],
  );
  const recloseMode = closeAction === "RECLOSE";
  const invalidResidualRows = useMemo(
    () =>
      selectedRows.filter((row) => {
        if (!hasUnallocatedProfitResidual(row.unallocated_profit)) return false;
        const draft = activeDrafts[row.building_id];
        const disposition = normalizeUnallocatedDisposition(
          draft?.unallocatedDisposition ?? row.unallocated_disposition,
        );
        const reason = (
          draft?.unallocatedDispositionReason ??
          row.unallocated_disposition_reason ??
          ""
        ).trim();
        // Lý do không bắt buộc; đã ghi thì 8–500 ký tự VÀ không phải nguyên câu báo lỗi
        // (F60 — cùng luật validateProfitCloseDrafts).
        return !disposition || unallocatedReasonProblem(reason) !== null;
      }),
    [activeDrafts, selectedRows],
  );
  const hasInvalidResidualDisposition = invalidResidualRows.length > 0;
  const isEditing =
    canLock && !mixedState && (closeAction === "CLOSE" || closeAction === "RECLOSE");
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
  const dataLoading = stateQuery.isLoading || (canLock && previewQuery.isLoading);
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
  const querySources = [stateQuery,peersQuery,...(canLock ? [previewQuery] : [])];
  // Vùng số liệu chờ luôn cả lượt tải ĐẦU của trạng thái sổ quỹ: cảnh báo vàng "còn N sổ
  // quỹ chưa chốt" nằm trên bảng, về sau bảng thì chèn vào và đẩy cả bảng xuống. Chỉ mượn
  // trạng thái "đang tải lần đầu" — lỗi của nó vẫn báo riêng ở vùng "trạng thái chốt sổ quỹ".
  const closingStatusFirstLoad: RegionQuery = {
    data: closingStatusQuery.data ?? null,
    status: "success",
    fetchStatus: "idle",
    isLoading: Boolean(closingStatusQuery.isLoading),
    isError: false,
    error: null,
    refetch: () => closingStatusQuery.refetch?.(),
  };
  const regionSources: RegionQuery[] = [...querySources, closingStatusFirstLoad];
  const sourceUnavailable = querySources.some(query=>query.isError);
  // Đợt 6: chốt, chốt lại, mở khoá và đặt lại tự đối chiếu ở lần bấm sau (gửi lại đúng mã của lần chưa rõ kết quả, máy chủ
  // trả kết quả cũ), nên kết quả CHƯA RÕ không còn khoá nút tới khi tải lại trang; câu báo của lượt trước vẫn hiện.
  // Preview đang là số của lượt điều chỉnh trước (đang tính lại, hoặc mất mạng ⇒ fetch 'paused'
  // nên isFetching=false): không cho mở/ xác nhận chốt trên số cũ.
  const previewStale = canLock && Boolean(previewQuery.isPlaceholderData);
  useEffect(()=>{setActionError('');setReasonErrors({});},[scopeKey]);
  // Lỗi của lượt chốt gần nhất (đúng tổ chức + tháng đang xem), in NGUYÊN VĂN câu
  // máy chủ. Toast chỉ sống vài giây, mà câu 55000 "Còn N phiếu chờ duyệt trong
  // tháng … của toà …: PC…, PC… — duyệt hoặc huỷ trước khi chốt." liệt kê đúng
  // những phiếu phải xử lý trước khi chốt lại.
  const closeErrorMessage: string | null =
    closeMutation.isError &&
    closeMutation.variables?.organizationId === organizationId &&
    closeMutation.variables?.periodMonth === period
      ? profitActionErrorMessage(closeMutation.error,"chốt lợi nhuận")
      : null;

  useEffect(() => {
    if (!preview) return;
    setForm((previous) => {
      const sameScope = previous.scopeKey === scopeKey;
      const dirty = sameScope ? previous.dirty : {};
      const drafts = mergeProfitCloseDrafts(
        preview.rows.map((row) => ({
          buildingId: row.building_id,
          locked: row.current_snapshot?.status === "LOCKED",
          snapshotAdjustmentAmount: row.current_snapshot?.adjustment_amount,
          snapshotAdjustmentReason: row.current_snapshot?.adjustment_reason,
          unallocatedDisposition:
            row.unallocated_disposition ??
            row.current_snapshot?.unallocated_disposition,
          unallocatedDispositionReason:
            row.unallocated_disposition_reason ??
            row.current_snapshot?.unallocated_disposition_reason,
        })),
        sameScope ? previous.drafts : {},
        new Set(Object.keys(dirty)),
      );
      return { scopeKey, drafts, dirty };
    });
  }, [preview, scopeKey]);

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
    setConfirmOpen(false);
    setResetOpen(false);
    setResetGuard(null);
    setResetReason("");
    setUnlockOpen(false);
    setUnlockGuard(null);
    setUnlockReason("");
    setCloseAttemptScope(null);
  }, [scopeKey]);

  // Gợi ý vùng chọn: mặc định là mọi nhà CHƯA chốt; tháng đã chốt hết thì gợi ý
  // toàn bộ nhà đã chốt (đúng cảm giác nút "Chốt lại tháng" cũ). Người dùng động
  // vào rồi thì thôi, không gieo đè.
  useEffect(() => {
    if (baseRows.length === 0) return;
    setSelection((previous) => {
      if (previous.scopeKey === scopeKey && previous.touched) return previous;
      return { scopeKey, ids: defaultSelectionIds(baseRows), touched: false };
    });
  }, [baseRows, scopeKey]);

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
    if ("unallocatedDisposition" in patch) touched.add("unallocatedDisposition");
    if ("unallocatedDispositionReason" in patch) touched.add("unallocatedReason");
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
        preview.rows.map((row) => ({
          buildingId: row.building_id,
          locked: row.current_snapshot?.status === "LOCKED",
          snapshotAdjustmentAmount: row.current_snapshot?.adjustment_amount,
          snapshotAdjustmentReason: row.current_snapshot?.adjustment_reason,
          unallocatedDisposition:
            row.unallocated_disposition ??
            row.current_snapshot?.unallocated_disposition,
          unallocatedDispositionReason:
            row.unallocated_disposition_reason ??
            row.current_snapshot?.unallocated_disposition_reason,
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
  const reportResidualRows = () => {
    const errors = Object.fromEntries(invalidResidualRows.map(row => [row.building_id, !normalizeUnallocatedDisposition(activeDrafts[row.building_id]?.unallocatedDisposition ?? row.unallocated_disposition) ? 'Phần chưa phân bổ phải chọn Giữ lại hoặc Chuyển kỳ sau' : unallocatedReasonProblem(activeDrafts[row.building_id]?.unallocatedDispositionReason ?? row.unallocated_disposition_reason ?? '') === 'SYSTEM_MESSAGE' ? UNALLOCATED_REASON_SYSTEM_MESSAGE : 'Lý do xử lý phần chưa phân bổ phải có 8–500 ký tự']));
    setRowErrors(errors);
    focusCloseRows(errors);
  };
  const openCloseConfirmation = () => {
    if(sourceUnavailable) return;
    setCloseAttemptScope(scopeKey);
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
    if (hasInvalidResidualDisposition) {
      reportResidualRows();
      return;
    }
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
    setConfirmedScope(closeScope);
    setConfirmOpen(true);
  };

  const confirmClose = async () => {
    if (confirmedScope !== closeScope || previewInputPending || previewQuery.isFetching || previewStale) {
      setConfirmOpen(false);
      toast.info("Nguồn hoặc phạm vi đã đổi. Xem lại trước khi chốt.");
      return;
    }
    if (!preview || sourceUnavailable) return;
    // Lưới mềm F20: đang dò thì chờ; còn cảnh báo thì phải tick "đã xem" (không chặn cứng).
    if (precheck.blocksConfirm || !precheckAcked) return;
    // D2.11: chốt lại tháng đã trả qua lương — chờ kiểm xong + tick "tôi hiểu".
    if (impactBlocks) return;
    setActionError('');
    if (hasInvalidResidualDisposition) {
      setConfirmOpen(false);
      reportResidualRows();
      return;
    }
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
      setCloseAttemptScope(null);
    } catch(error) {
      setActionError(profitActionErrorMessage(error,'thay đổi trạng thái chốt lợi nhuận'));
    }
  };

  const confirmReset = async () => {
    if (!resetGuard || sourceUnavailable || impactBlocks) return;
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
        dirty: resetTargets === null
          ? {}
          : Object.fromEntries(
              Object.entries(previous.dirty).filter(([id]) => !resetTargets.includes(id)),
            ) as Record<string, true>,
      }));
    } catch(error) {
      setActionError(profitActionErrorMessage(error,'thay đổi trạng thái chốt lợi nhuận'));
    }
  };

  const openUnlockConfirmation = () => {
    if (selectedLockedRows.length === 0) return;
    setActionError("");
    setReasonErrors({});
    setUnlockGuard({
      organizationId,
      period,
      buildingIds: selectedLockedRows.map((row) => row.building_id).sort(),
      buildingNames: selectedLockedRows.map((row) => row.building_name),
    });
    setUnlockOpen(true);
  };

  const confirmUnlock = async () => {
    if (!unlockGuard || sourceUnavailable || impactBlocks) return;
    if(!unlockReasonValid){setReasonErrors({unlockReason:unlockReasonProblem==='SYSTEM_MESSAGE'?UNLOCK_REASON_SYSTEM_MESSAGE:'Nhập lý do mở khóa từ 8 đến 1000 ký tự.'});await focusFirstError({unlockReason:'invalid'});return;}
    setReasonErrors({}); setActionError('');
    try {
      await unlockMutation.mutateAsync({
        organizationId: unlockGuard.organizationId,
        periodMonth: unlockGuard.period,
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
  const totalDistributable = rows.reduce(
    (sum, row) => sum + row.distributable_profit,
    0,
  );
  const totalShareholderAllocated = rows.reduce(
    (sum, row) => sum + row.shareholder_allocated_amount,
    0,
  );
  const totalUnallocated = rows.reduce(
    (sum, row) => sum + row.unallocated_profit,
    0,
  );
  const hasAnyResidual = rows.some((row) =>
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
  // Lúc XEM: nhà người dùng đã sửa thì theo nháp; chưa động vào thì ưu tiên giá trị ĐÃ LƯU
  // (kể cả chốt kiểu cũ LEGACY_RETAINED_UNALLOCATED) rồi mới tới mặc định "Giữ lại" của nháp.
  const dirtyDraftIds: Record<string, true> = form.scopeKey === scopeKey ? form.dirty : {};
  const shownDisposition = (row: (typeof rows)[number]) => {
    const drafted = activeDrafts[row.building_id]?.unallocatedDisposition ?? null;
    const stored =
      row.unallocated_disposition ??
      row.current_snapshot?.unallocated_disposition ??
      null;
    return dirtyDraftIds[row.building_id] ? drafted ?? stored : stored ?? drafted;
  };
  const residualNote = rows
    .filter((row) => hasUnallocatedProfitResidual(row.unallocated_profit))
    .map(
      (row) =>
        `${unallocatedDispositionLabel(shownDisposition(row))} · ${row.building_name}`,
    );

  return (
    <>
      <ProfitHubSlot name="kpis">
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
          <div className="ph-kpi__label">Chưa phân bổ</div>
          <div className={`ph-kpi__value${hasAnyResidual ? " ph-kpi__value--gold" : " ph-kpi__value--mint"}`}>
            {kpiMoney(totalUnallocated)}
          </div>
          <div className="ph-kpi__sub" title={residualNote.join(" · ")}>
            {!kpiReady ? "—" : residualNote.length > 0 ? residualNote[0] : "Đã phân bổ hết"}
            {kpiReady && residualNote.length > 1 ? ` (+${residualNote.length - 1})` : ""}
          </div>
        </div>
        <div className="ph-kpi" style={{ marginLeft: "auto", textAlign: "right" }}>
          <div className="ph-kpi__label">{canLock ? "Source hash" : "Snapshot state hash"}</div>
          <div className="ph-hash" title={displayedHash}>{shortHash(displayedHash)}</div>
        </div>
      </ProfitHubSlot>

      <div className="ph-stack">
      <div className="ph-toolbar">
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

        <div className="ph-toolbar__push" style={{ gap: 8 }}>
          <Button
            className="ph-control ph-control--strong"
            onClick={() => {
              void stateQuery.refetch();
              if (canLock) void previewQuery.refetch();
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
                setCloseAttemptScope(null);
                resetDraftsFromPreview();
              }}
              disabled={closeMutation.isPending || !hasLocalEdits}
            >
              Bỏ chỉnh sửa
            </Button>
          )}

          {canLock && !mixedState && (
            <Button
              className="ph-btn-primary"
              onClick={openCloseConfirmation}
              disabled={
                sourceUnavailable || dataLoading ||
                previewQuery.isFetching ||
                previewStale ||
                stateQuery.isFetching ||
                previewInputPending ||
                closeMutation.isPending
              }
              title={
                closeAction === "MIXED"
                  ? "Vùng chọn đang lẫn nhà đã chốt và nhà chưa chốt — chốt và chốt lại là hai thao tác khác nhau, phải tách làm hai lượt."
                  : undefined
              }
            >
              <Lock className="mr-1.5 h-3.5 w-3.5" />
              {closeAction === "RECLOSE"
                ? `Chốt lại ${selectedIds.length} nhà đã chọn`
                : closeAction === "MIXED"
                  ? "Vùng chọn lẫn nhà đã chốt và chưa chốt"
                  : `Chốt ${selectedIds.length} nhà đã chọn`}
            </Button>
          )}

          {/* MỞ KHOÁ — đi `profit_unlock_v2` qua hộp xác nhận BẮT BUỘC ghi lý
              do (8–1000 ký tự, lưu vào profit_close_runs + profit_close_revisions
              cùng người mở). Không CAS source hash như "Đặt lại" vì mỗi nhà một
              hash; nhà nào không còn LOCKED thì máy chủ từ chối cả lượt. Hậu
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
                closeMutation.isPending || sourceUnavailable ||
                previewStale ||
                selectedLockedIds.length === 0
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
                if (!state?.state_hash || state.snapshot_ids.length === 0) return;
                if (!mixedState && selectedSnapshotBuildingIds.length === 0) return;
                setResetGuard({
                  organizationId,
                  period,
                  stateHash: state.state_hash,
                  snapshotIds: [...state.snapshot_ids],
                  // Dòng legacy nằm trên toà ảo/đã xoá KHÔNG có mặt trong preview
                  // nên không tick được. Nếu chỉ đặt lại theo vùng chọn thì cảnh
                  // báo đỏ "phải đặt lại các dòng đó" trở thành lời khuyên không
                  // có nút bấm — nên trường hợp này quay về đặt lại CẢ KỲ, đúng
                  // hành vi cũ, và nhãn nút nói rõ điều đó.
                  targetBuildingIds: mixedState
                    ? null
                    : [...selectedSnapshotBuildingIds].sort(),
                });
                setActionError("");
                setReasonErrors({});
                setResetOpen(true);
              }}
              disabled={
                !state?.state_hash ||
                state.snapshot_ids.length === 0 ||
                (!mixedState && selectedSnapshotBuildingIds.length === 0) ||
                previewStale ||
                resetMutation.isPending ||
                closeMutation.isPending
              }
              title={
                mixedState
                  ? "Tháng còn dòng chốt trên toà ảo/đã xoá — những dòng đó không hiện trong bảng nên phải đặt lại cả kỳ."
                  : selectedSnapshotBuildingIds.length === 0
                    ? "Chưa tick nhà nào đang có snapshot. Tick những nhà cần bỏ snapshot rồi bấm lại."
                    : undefined
              }
            >
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              {mixedState
                ? "Đặt lại cả tháng (gồm dòng legacy)"
                : `Đặt lại ${selectedSnapshotBuildingIds.length} nhà đã chọn`}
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
      <QueryRegion label="số liệu chốt lợi nhuận" queries={organizationId ? regionSources : []} skeleton="table" rows={8}>
      <>

      {previewSourceError&&<div role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive"><p>{previewSourceError}</p><Button type="button" variant="outline" data-field-name="profitPreviewSource" onClick={()=>void previewQuery.refetch()}>Tải lại số liệu</Button></div>}
      {selectionError && <p role="alert" id="profitBuildings-error" className="text-sm text-destructive">{selectionError}</p>}
      {organizationId && <QueryRegion label="trạng thái chốt sổ quỹ" queries={[closingStatusQuery]} skeleton="none"><></></QueryRegion>}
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
            Đây KHÔNG phải chuyện nhà đã chốt xen nhà chưa chốt — cái đó bình thường.
            Tháng này còn dòng chốt nằm trên toà ảo hoặc toà đã xoá, tức dữ liệu
            legacy ngoài phạm vi preview. Phải “Đặt lại” các dòng đó trước khi chốt
            tiếp, nếu không con số đem chia không đối chiếu được với nguồn.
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

      {/* PA4 lưới 1 — sổ quỹ chưa chốt. Mềm: liệt kê + dẫn đường, không chặn. */}
      {cashbookGaps.total > 0 && (
        <Alert className="border-amber-300 bg-amber-50 text-amber-900 [&>svg]:text-amber-600">
          <Wallet className="h-4 w-4" />
          <AlertTitle>
            Còn {cashbookGaps.total} sổ quỹ chưa chốt hết {periodToLabel(period)}
          </AlertTitle>
          <AlertDescription>
            <div className="space-y-2">
              <p>
                Chốt lợi nhuận trước khi đếm quỹ nghĩa là con số đem chia chưa có ai
                ký nhận. Chốt từng sổ trước rồi hãy chốt tháng.
              </p>
              {cashbookGaps.mine.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium">Bạn chốt được ngay:</span>
                  {cashbookGaps.mine.map((r) => (
                    <Link
                      key={r.cashbook_id}
                      to={`/finance/cashbooks?close=${r.cashbook_id}`}
                      className="rounded border border-amber-400 bg-white/70 px-1.5 py-0.5 text-xs font-medium underline-offset-2 hover:underline"
                      title={
                        r.closed_through
                          ? `Đã chốt tới ${r.closed_through}`
                          : "Chưa chốt lần nào"
                      }
                    >
                      {r.cashbook_name}
                    </Link>
                  ))}
                </div>
              )}
              {cashbookGaps.waitingMine.length > 0 && (
                <p>
                  <span className="font-medium">Chờ BẠN ký:</span>{" "}
                  {cashbookGaps.waitingMine.map((r) => r.cashbook_name).join(" · ")} —
                  mở <Link to="/finance/cashbooks" className="underline">Sổ quỹ</Link> để
                  đếm lại và ký nhận.
                </p>
              )}
              {cashbookGaps.waiting.length > cashbookGaps.waitingMine.length && (
                <p>
                  <span className="font-medium">Chờ người khác ký:</span>{" "}
                  {cashbookGaps.waiting
                    .filter((r) => !r.i_can_confirm)
                    .map((r) => r.cashbook_name)
                    .join(" · ")}{" "}
                  — đã có đề nghị, nhắc người nhận vào ký.
                </p>
              )}
              {cashbookGaps.others.length > 0 && (
                <p>
                  <span className="font-medium">Chờ người giữ sổ đề nghị:</span>{" "}
                  {cashbookGaps.others.map((r) => r.cashbook_name).join(" · ")} — nghi
                  thức đòi người ký <em>khác</em> người đề nghị, nên bạn không tự chốt
                  các sổ này; người đang giữ sổ phải đề nghị rồi bạn ký.
                </p>
              )}
              {cashbookGaps.noSigner.length > 0 && (
                <p>
                  <span className="font-medium">Chưa có người ký:</span>{" "}
                  {cashbookGaps.noSigner.map((r) => r.cashbook_name).join(" · ")} — các
                  sổ này chỉ một người dính tới nên không ai ký nhận được. Gán một người
                  vào vai trò <strong>Kế toán</strong> (Cài đặt → Thành viên, phạm vi{" "}
                  <em>toàn tổ chức</em>) là chốt được ngay.
                </p>
              )}
            </div>
          </AlertDescription>
        </Alert>
      )}

      {/* PA4 lưới 2 — đừng chốt tháng còn đang chạy. */}
      {/* Theo quyền chốt, không theo vùng chọn: trước đây tick/bỏ tick (EMPTY/MIXED) làm cảnh
          báo này hiện/ẩn và đẩy cả bảng lên xuống. */}
      {monthNotEnded && canLock && !mixedState && (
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

      <div className="ph-card">
        <div className="ph-card__head" style={{ alignItems: "flex-start" }}>
          <div>
            <div className="ph-card__title">Lợi nhuận theo nhà — {periodToLabel(period)}</div>
            <div className="ph-card__note">
              Công thức: <b>LN tự tính + Điều chỉnh − Lương điều hành = Quỹ sau lương</b> → tách phần
              đã phân bổ cổ đông và phần chưa phân bổ.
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
                  <TableHead className="text-right">Quỹ sau lương</TableHead>
                  <TableHead className="text-right">Tỷ lệ CĐ</TableHead>
                  <TableHead className="text-right">Đã phân bổ</TableHead>
                  <TableHead className="min-w-[260px]">Phần chưa phân bổ</TableHead>
                  <TableHead className="min-w-[180px]">Snapshot hiện tại</TableHead>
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
                  // Chỉ nhà ĐANG CHỌN mới sửa được điều chỉnh: nhà không chọn thì
                  // số nhập vào cũng không được ghi, bày ô trống là mời gõ vào hư không.
                  const rowEditable = isEditing && rowSelected;
                  const draft = activeDrafts[row.building_id] ?? {
                    adjustmentAmount: row.current_snapshot?.adjustment_amount ?? 0,
                    adjustmentReason: row.current_snapshot?.adjustment_reason ?? "",
                    unallocatedDisposition:
                      normalizeUnallocatedDisposition(
                        row.unallocated_disposition ??
                        row.current_snapshot?.unallocated_disposition,
                      ) ?? DEFAULT_UNALLOCATED_DISPOSITION,
                    unallocatedDispositionReason:
                      row.unallocated_disposition_reason ??
                      row.current_snapshot?.unallocated_disposition_reason ??
                      "",
                  };
                  const viewDisposition = shownDisposition(row);
                  const rowError = rowErrors[row.building_id];
                  const dispositionError = rowError?.includes("chưa phân bổ");
                  const amountError = rowError?.startsWith('Số điều chỉnh') ? rowError : undefined;
                  const hasResidual = hasUnallocatedProfitResidual(
                    row.unallocated_profit,
                  );
                  const normalizedDraftDisposition =
                    normalizeUnallocatedDisposition(
                      draft.unallocatedDisposition,
                    );
                  // Cùng luật validateProfitCloseDrafts: để trống được; đã ghi thì 8–500 ký tự và
                  // không chép câu báo lỗi (F60).
                  const dispositionReasonProblem = unallocatedReasonProblem(
                    draft.unallocatedDispositionReason,
                  );
                  // Chỉ báo đỏ sau lần bấm "Chốt" đầu tiên (xem closeAttempted) — báo từ lúc mở
                  // trang thì dòng chữ lỗi hiện/ẩn theo từng phím, dòng cao thấp liên tục.
                  const dispositionInvalid =
                    closeAttempted &&
                    hasResidual &&
                    (!normalizedDraftDisposition || dispositionReasonProblem !== null);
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
                        {/* Rà 21/10 F07: chỉ nhãn, không đổi số. */}
                        {lockChecks.operatedBuildingIds.has(row.building_id) && (
                          <p
                            className="mt-1 max-w-[220px] text-[11px] font-normal leading-snug text-amber-700"
                            data-testid="landlord-operated-label"
                          >
                            {LANDLORD_OPERATED_LOCK_LABEL}
                          </p>
                        )}
                        {rowLocked && (() => {
                          const label = postLockLockTabLabel(postLockCells.get(postLockCellKey(row.building_id, period)));
                          return label ? (
                            <p
                              className="mt-1 max-w-[220px] text-[11px] font-normal leading-snug text-amber-700"
                              data-testid="post-lock-label"
                              title={`${label} — tạo/duyệt sau lúc chốt nên không nằm trong số đã chốt. ${POST_LOCK_HOW_TO_ADD}.`}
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
                              aria-invalid={!!rowError && !dispositionError && !amountError}
                              aria-describedby={rowError && !dispositionError && !amountError ? `${row.building_id}:adjustmentReason-error` : undefined}
                              aria-label={`Lý do điều chỉnh ${row.building_name}`}
                            />
                            {rowError && !dispositionError && (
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
                            row.shareholder_percent_total > 100.0001
                              ? "text-red-600"
                              : row.shareholder_percent_total < 99.9999
                                ? "text-amber-700"
                                : "text-emerald-700"
                          }
                        >
                          {row.shareholder_percent_total.toLocaleString("vi-VN", { maximumFractionDigits: 4 })}%
                        </span>
                      </TableCell>
                      <TableCell className="align-top text-right font-medium tabular-nums">
                        {formatCurrency(row.shareholder_allocated_amount)}
                        {row.house_pool_amount !== undefined && (
                          <p className="text-xs text-muted-foreground">Góp quỹ chung {formatCurrency(row.house_pool_amount)}</p>
                        )}
                      </TableCell>
                      <TableCell className="align-top">
                        <div className="space-y-2">
                          <p className={`font-semibold tabular-nums ${hasResidual ? "text-amber-700" : "text-emerald-700"}`}>
                            {formatCurrency(row.unallocated_profit)}
                          </p>
                          {hasResidual ? rowEditable ? (
                            <>
                              <Select
                                value={draft.unallocatedDisposition ?? DEFAULT_UNALLOCATED_DISPOSITION}
                                onValueChange={(value) =>
                                  updateDraft(row.building_id, {
                                    unallocatedDisposition:
                                      value as ProfitUnallocatedDisposition,
                                  })
                                }
                              >
                                <SelectTrigger data-field-name={`${row.building_id}:unallocatedDisposition`} aria-invalid={dispositionInvalid && !normalizedDraftDisposition} aria-describedby={dispositionInvalid?`${row.building_id}:unallocatedError`:undefined} aria-label={`Cách xử lý phần chưa phân bổ ${row.building_name}`}>
                                  <SelectValue placeholder="Chọn cách xử lý" />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="RETAINED_EARNINGS">Giữ lại lợi nhuận</SelectItem>
                                  <SelectItem value="CARRY_FORWARD">Chuyển kỳ sau</SelectItem>
                                </SelectContent>
                              </Select>
                              <Input
                                name={`${row.building_id}:unallocatedReason`}
                                value={draft.unallocatedDispositionReason}
                                onChange={(event) =>
                                  updateDraft(row.building_id, {
                                    unallocatedDispositionReason: event.target.value,
                                  })
                                }
                                placeholder="Lý do xử lý (không bắt buộc)"
                                maxLength={500}
                                aria-invalid={dispositionInvalid}
                                aria-describedby={dispositionInvalid?`${row.building_id}:unallocatedError`:undefined}
                                aria-label={`Lý do xử lý phần chưa phân bổ ${row.building_name}`}
                              />
                              {dispositionInvalid && (
                                <p role="alert" id={`${row.building_id}:unallocatedError`} className="text-xs text-destructive">
                                  {dispositionError
                                    ? rowError
                                    : !normalizedDraftDisposition
                                      ? "Chọn cách xử lý phần chưa phân bổ"
                                      : dispositionReasonProblem === "SYSTEM_MESSAGE"
                                        ? UNALLOCATED_REASON_SYSTEM_MESSAGE
                                        : "Lý do xử lý phải có 8–500 ký tự"}
                                </p>
                              )}
                            </>
                          ) : (
                            <div className="space-y-1 text-xs">
                              {/* Lúc xem hiện giá trị đã lưu (kể cả chốt kiểu cũ LEGACY_RETAINED_UNALLOCATED);
                                  khi SỬA, nháp đổi giá trị cũ thành mặc định "Giữ lại lợi nhuận". */}
                              <Badge variant={viewDisposition ? "secondary" : "destructive"}>
                                {unallocatedDispositionLabel(viewDisposition)}
                              </Badge>
                              {draft.unallocatedDispositionReason && (
                                <p className="text-muted-foreground">{draft.unallocatedDispositionReason}</p>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-emerald-700">Đã phân bổ hết</span>
                          )}
                        </div>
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
                              Đã phân bổ: {formatCurrency(row.current_snapshot.shareholder_allocated_amount)}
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
                <div style={{ fontSize: 10.5, color: "var(--ph-ink-4)", fontWeight: 600 }}>Chưa phân bổ</div>
                <div className={`ph-lock-total${hasAnyResidual ? " warn" : " ok"}`}>
                  {formatCurrency(totalUnallocated)}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Dưới bảng và chỉ sau lần bấm "Chốt" đầu: đặt trên bảng + kiểm sống thì mỗi phím gõ
          tới ký tự thứ 8 của lý do làm cảnh báo biến mất/hiện lại, kéo ô đang gõ lên xuống.
          Phép chặn chốt (validate + nút trong hộp) không đổi. */}
      {isEditing && closeAttempted && hasInvalidResidualDisposition && (
        <Alert variant="destructive">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>Lý do xử lý phần lợi nhuận còn dư chưa hợp lệ</AlertTitle>
          <AlertDescription>
            {invalidResidualRows.length} nhà ĐANG CHỌN còn phần chưa phân bổ từ 0,01đ
            trở lên: {invalidResidualRows.map((row) => row.building_name).join(" · ")}.
            Lý do không bắt buộc — để trống ô lý do, hoặc ghi đủ 8–500 ký tự
            cho từng nhà, hoặc bỏ chọn chúng để chốt các nhà còn lại trước.
          </AlertDescription>
        </Alert>
      )}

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

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {recloseMode
                ? `Chốt lại ${targetBuildingIds.length} nhà của ${periodToLabel(period)}?`
                : `Chốt ${targetBuildingIds.length} nhà của ${periodToLabel(period)}?`}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                <p>
                  Server tính lại doanh thu, chi phí, lương điều hành và phân bổ cổ đông
                  trên TOÀN THÁNG, nhưng chỉ GHI {targetBuildingIds.length} nhà đang chọn:{" "}
                  <strong>{selectedRows.map((row) => row.building_name).join(" · ")}</strong>.
                  Các nhà còn lại giữ nguyên, phiếu thu-chi của chúng vẫn sửa được.
                </p>
                <p>
                  Chốt xong, MỌI phiếu có ngày trong {periodToLabel(period)} của những nhà
                  này bị khoá với tất cả mọi người, kể cả chủ công ty — muốn sửa phải mở
                  khoá tháng và ghi lý do. Nhà còn phiếu Chờ duyệt trong tháng thì máy chủ
                  không cho chốt.
                </p>
                {recloseMode && (
                  <p>
                    Thao tác này tạo revision mới và thay snapshot hiện tại. Lý do: <strong>{overallReason.trim()}</strong>
                  </p>
                )}
                <p>
                  Source hash dự kiến: <span className="font-mono">{shortHash(preview?.source_hash)}</span>.
                  Nếu dữ liệu nguồn đổi trước lúc ghi, server sẽ từ chối để bạn tải preview mới.
                </p>
                {monthNotEnded && (
                  <p className="font-medium text-amber-700">
                    {periodToLabel(period)} CHƯA KẾT THÚC. Phiếu ghi sau lúc chốt sẽ bị
                    khoá; mở khoá thì mất phần đã phân bổ và phải chốt lại. Nên đợi hết
                    tháng.
                  </p>
                )}
                {cashbookGaps.total > 0 && (
                  <p className="font-medium text-amber-700">
                    Còn {cashbookGaps.total} sổ quỹ chưa chốt hết tháng này — số lợi
                    nhuận đem chia chưa có ai đếm quỹ và ký nhận.
                  </p>
                )}
                {selectedRows.some((row) => lockChecks.operatedBuildingIds.has(row.building_id)) && (
                  <p className="font-medium text-amber-700">
                    Có toà vận hành cho chủ nhà trong lượt chốt:{" "}
                    {selectedRows
                      .filter((row) => lockChecks.operatedBuildingIds.has(row.building_id))
                      .map((row) => row.building_name)
                      .join(" · ")}{" "}
                    — LN chốt là của cả toà, chưa trừ phần chủ nhà (xem tab Quyết toán vận hành).
                  </p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {/* Rà 21/10 F20: dò chi cố định cho đúng các nhà sắp chốt — lưới MỀM, tick là chốt được. */}
          {changes.length > 0 && <details className="text-sm">
            <summary className="cursor-pointer font-medium">So với bản chốt gần nhất · {changes.length} dòng</summary>
            <p>Chi trong tháng là phiếu đã duyệt theo ngày chi. Đối chiếu lương và kỳ đã trả trước khi chi phần chênh lệch.</p>
            <ul className="max-h-52 space-y-2 overflow-auto py-2">
              {changes.map(change => <li key={[change.building_id, change.kind, change.ref].join('/')}>
                {previewRows.find(r => r.building_id === change.building_id)?.building_name} · {change.kind} · {change.caption}
                <small className="block break-all">{change.ref}</small>
                {change.kind !== "Chi trong tháng" && <>{formatCurrency(change.prior)} → </>}
                {formatCurrency(change.current_value)}
              </li>)}
            </ul>
          </details>}
          <div className="space-y-2 text-sm" data-testid="profit-lock-precheck">
            {precheck.status === "loading" && (
              <p className="text-muted-foreground">Đang dò chi cố định của các nhà sắp chốt…</p>
            )}
            {precheck.status === "error" && (
              <p className="font-medium text-amber-700">
                Chưa dò được chi cố định của các nhà sắp chốt (lỗi tải dữ liệu hoặc không thấy toà) —
                kiểm tay tiền nhà, điện, nước… trước khi chốt.
              </p>
            )}
            {precheck.status === "clean" && lockChecks.checks && (
              <p className="text-muted-foreground">
                Đã dò chi cố định {lockChecks.checks.fixedFees.checkedBuildingCount} nhà: không thấy khoản thiếu hay trùng
                (theo kỳ phân bổ, gồm phiếu chờ duyệt, chỉ KQKD, so với mức khai ở Phí cố định theo toà).
              </p>
            )}
            {precheck.status === "issues" && lockChecks.checks && (
              <>
                <p className="font-medium text-amber-700">
                  Còn {precheck.issueCount} khoản chi cố định thiếu hoặc có thể trùng ở các nhà sắp chốt — chốt
                  bây giờ thì lợi nhuận đem chia có thể sai. Cơ sở dò: theo kỳ phân bổ, gồm phiếu chờ duyệt, chỉ KQKD,
                  so với mức khai ở Phí cố định theo toà.
                </p>
                <div className="max-h-56 overflow-y-auto">
                  <FixedFeeIssueList checks={lockChecks.checks} />
                </div>
              </>
            )}
            {precheck.needsAck && (
              <label className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900">
                <Checkbox
                  checked={precheckAcked}
                  onCheckedChange={(value) => setPrecheckAck(value === true ? precheckSignature : null)}
                  aria-label="Đã xem cảnh báo chi cố định"
                  disabled={closeMutation.isPending}
                />
                <span>
                  Tôi đã xem {precheck.status === "error" ? "cảnh báo chưa dò được chi cố định" : "các khoản thiếu / có thể trùng ở trên"} và vẫn muốn chốt.
                </span>
              </label>
            )}
          </div>
          {recloseMode && impactNotice}
          {(closingStatusQuery.isError || closingStatusQuery.isLoading) && <p className="text-sm text-amber-700">Chưa xác nhận được trạng thái chốt sổ quỹ. Kiểm tra sổ quỹ trước khi xác nhận thao tác lợi nhuận.</p>}
          {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={closeMutation.isPending}>Huỷ</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event)=>{event.preventDefault();void confirmClose();}}
              disabled={
                closeMutation.isPending || sourceUnavailable ||
                previewInputPending ||
                previewQuery.isFetching ||
                previewStale ||
                hasInvalidResidualDisposition ||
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

      <AlertDialog open={resetOpen} onOpenChange={setResetOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {resetGuard?.targetBuildingIds
                ? `Đặt lại ${resetGuard.targetBuildingIds.length} nhà của ${periodToLabel(period)}?`
                : `Đặt lại CẢ THÁNG ${periodToLabel(period)}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {resetGuard?.targetBuildingIds
                ? "Thao tác này bỏ snapshot hiện tại của những nhà đang chọn để chốt mới từ đầu."
                : "Thao tác này bỏ TOÀN BỘ snapshot của tháng, kể cả dòng legacy nằm trên toà ảo hoặc toà đã xoá — đó chính là thứ đang chặn không cho chốt tiếp."}{" "}
              Lịch sử revision vẫn được lưu phục vụ kiểm toán. Server vẫn kiểm trạng
              thái TOÀN THÁNG trước khi ghi, nên nếu ai đó vừa chốt hoặc mở khoá nhà
              khác thì thao tác này bị từ chối để bạn tải lại.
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
          {(closingStatusQuery.isError || closingStatusQuery.isLoading) && <p className="text-sm text-amber-700">Chưa xác nhận được trạng thái chốt sổ quỹ. Kiểm tra sổ quỹ trước khi xác nhận thao tác lợi nhuận.</p>}
          {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={resetMutation.isPending}>Huỷ</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event)=>{event.preventDefault();void confirmReset();}}
              disabled={resetMutation.isPending || sourceUnavailable || impactBlocks}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {resetMutation.isPending
                ? "Đang đặt lại…"
                : resetGuard?.targetBuildingIds
                  ? `Đặt lại ${resetGuard.targetBuildingIds.length} nhà`
                  : "Đặt lại cả tháng"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={unlockOpen}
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
          {(closingStatusQuery.isError || closingStatusQuery.isLoading) && <p className="text-sm text-amber-700">Chưa xác nhận được trạng thái chốt sổ quỹ. Kiểm tra sổ quỹ trước khi xác nhận thao tác lợi nhuận.</p>}
          {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={unlockMutation.isPending}>Huỷ</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                // Giữ hộp mở tới khi máy chủ trả lời: lỗi thì còn nguyên lý do để thử lại.
                event.preventDefault();
                void confirmUnlock();
              }}
              disabled={unlockMutation.isPending || sourceUnavailable || impactBlocks}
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
