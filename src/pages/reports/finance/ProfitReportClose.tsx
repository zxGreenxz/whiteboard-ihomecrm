import { useEffect, useMemo, useState, type ReactNode, type SyntheticEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Lock, LockOpen } from "lucide-react";
import { Link } from "react-router-dom";
import ProfitLockTab from "@/components/shareholders/ProfitLockTab";
import { useOrganization } from "@/contexts/OrganizationContext";
import type { AccrualReportResult } from "@/hooks/useAccrualReport";
import { useBuildings } from "@/hooks/useBuildings";
import { useFeeConfigMatrix } from "@/hooks/useFeeConfigMatrix";
import { useProfitReviewRates } from "@/hooks/useProfitReminderSettings";
import { useIncomeExpenseTypes } from "@/hooks/useIncomeExpenseTypes";
import { useLandlordIhomeProfit, useLandlordOperations } from "@/hooks/useLandlordSettlement";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { usePersistedState } from "@/hooks/usePersistedState";
import type { ProfitCloseOrganizationScope } from "@/hooks/useShareholderProfit";
import { canUse } from "@/lib/permissionCheck";
import { settlementReportLink } from "@/lib/profitLockPrecheck";
import { NO_BUILDING_ID, orgBuildingsOf, profitScopeIds } from "@/lib/profitReportScope";
import { computeProfitReportChecks, type ProfitCheckBuilding } from "@/lib/profitReportChecks";
import { vnTodayISO } from "@/lib/vnDate";
import type { useProfitReportActions } from "./useProfitReportActions";

export type ReportProps = {
  closeOrganizations?: ProfitCloseOrganizationScope[];
  openClose?: boolean;
};

type ReportBuilding = ProfitCheckBuilding & {
  name: string;
  organization_id: string | null;
  hidden_fixed_expenses?: string[] | null;
};

function Retry({ children, retry }: { children: ReactNode; retry: () => unknown }) {
  return (
    <div role="alert" className="rounded-lg border border-destructive/30 bg-white p-3 text-sm">
      {children}{" "}
      <button type="button" className="font-semibold underline" onClick={() => void retry()}>Tải lại</button>
    </div>
  );
}

export function useProfitReportScope(storageKey: string, closeOrganizations: ProfitCloseOrganizationScope[]) {
  const [picked, setBuildingIds] = usePersistedState<string[]>(storageKey, []);
  const org = useOrganization();
  const { selectedOrganizationId } = org;
  const permissions = useMyPermissions();
  const perms = permissions.data;
  const catalog = useBuildings({ includeVirtual: true });
  const orgBuildings = useMemo(() => orgBuildingsOf<ReportBuilding>(catalog.data ?? [], selectedOrganizationId),
    [catalog.data, selectedOrganizationId]);
  const buildings = useMemo(() => orgBuildings.filter(b =>
    canUse(perms, "reports_finance", "profit_distribution", b.id) &&
    canUse(perms, "shareholder_profit", "view_building_totals", b.id)), [orgBuildings, perms]);

  // [] là chủ ý xem tất cả. Mất dù chỉ một toà đã chọn thì không tự bỏ nó hay nới ra cả công ty.
  const buildingIds = useMemo(() => Array.isArray(picked) ? picked : [NO_BUILDING_ID], [picked]);
  const loaded = !!selectedOrganizationId && !org.isLoading && !permissions.isLoading && catalog.isSuccess;
  const invalidFilter = loaded && (new Set(buildingIds).size !== buildingIds.length ||
    buildingIds.some(id => !buildings.some(b => b.id === id)));
  const scopeReady = loaded && !org.isError && !permissions.isError && !catalog.isError &&
    !invalidFilter && buildings.length > 0;
  const scopeIds = useMemo(() => scopeReady ? profitScopeIds(buildings, buildingIds) : [NO_BUILDING_ID],
    [scopeReady, buildings, buildingIds]);
  const singleBuilding = scopeReady && buildingIds.length === 1 ? buildings.find(b => b.id === buildingIds[0]) ?? null : null;
  const realBuildings = useMemo(() => buildings.filter(b => !b.is_virtual && scopeIds.includes(b.id)),
    [buildings, scopeIds]);
  const closeOrg = closeOrganizations.find(o =>
    o.organization_id === selectedOrganizationId && (o.can_lock || o.can_unlock));
  const types = useIncomeExpenseTypes("expense");
  const expenseTypes = useMemo(() => (types.data ?? []).filter(t =>
    !t.organization_id || t.organization_id === selectedOrganizationId), [types.data, selectedOrganizationId]);

  const failed = permissions.isError ? permissions : catalog.isError ? catalog : null;
  const scopeIssue = org.isError ? (
    <Retry retry={org.refetchOrganizations}>Chưa xác nhận được công ty đang chọn.</Retry>
  ) : failed ? (
    <Retry retry={failed.refetch}>Chưa xác nhận được danh sách toà nhà và quyền xem.</Retry>
  ) : invalidFilter ? (
    <p role="alert" className="rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm">
      Bộ lọc có toà không còn thuộc công ty hoặc ngoài quyền xem. Hãy chọn lại toà nhà để xem báo cáo.
    </p>
  ) : loaded && !buildings.length ? (
    <Retry retry={catalog.refetch}>Chưa có toà nhà được phép xem. Kiểm tra công ty và quyền xem báo cáo.</Retry>
  ) : null;

  return {
    selectedOrganizationId, perms, buildings, buildingIds, setBuildingIds, singleBuilding, realBuildings,
    scopeIds, scopeReady, invalidFilter, scopeIssue, closeOrg, expenseTypes, types,
    filtered: buildingIds.length > 0 || buildings.length !== orgBuildings.length,
  };
}

type ManagedBuilding = { id: string; name: string; closed: boolean };

/** Chốt cần biết mô hình vận hành ngay cả khi báo cáo đang xem theo ngày phiếu. */
export function useProfitReportChecks(scope: ReturnType<typeof useProfitReportScope>, opts: {
  period: string;
  today: string;
  loading: boolean;
  checkFees: boolean;
  accrual?: AccrualReportResult;
}) {
  const { period, today, loading, checkFees, accrual } = opts;
  const { buildings, buildingIds, scopeIds, expenseTypes, closeOrg, types } = scope;
  const matrix = useFeeConfigMatrix(undefined, { enabled: checkFees });
  const base = useMemo(() => matrix.data?.filter(f => scopeIds.includes(f.buildingId)), [matrix.data, scopeIds]);
  const review = useProfitReviewRates(period, checkFees, base, scope.selectedOrganizationId, { rows: accrual?.rows, expenseTypes });
  const fees = {
    ...matrix,
    isLoading: matrix.isLoading || review.isLoading,
    isFetching: matrix.isFetching || review.isFetching,
    isError: matrix.isError || review.isError,
    refetch: () => { void matrix.refetch(); review.refetch(); },
  };
  const month = !loading && (checkFees || closeOrg || buildingIds.length) ? period : null;
  const landlord = useLandlordIhomeProfit(month, month);
  const matrixFailed = matrix.isError || matrix.fetchStatus === "paused";
  const typesFailed = types.isError || types.fetchStatus === "paused";
  const modelFailed = landlord.isError || landlord.fetchStatus === "paused";
  // Giữ bảng đang đọc khi chỉ tải lại nền cùng kỳ. Bước chốt vẫn phải đợi
  // rates.isFetching trong useProfitLockChecks trước khi nhận xác nhận.
  const rates = matrixFailed || (review.isError && !review.evidenceError) || fees.isLoading ? undefined : review.data;
  // Nguồn quyết toán chỉ trả đến tháng hiện tại. Rỗng ở kỳ sau không chứng minh là nhà thuê.
  const future = period > vnTodayISO();
  const rows = future || modelFailed || landlord.isPlaceholderData ? undefined : landlord.data;
  // Phân biệt chưa tải được nguồn chi với tổng tiền lệch thật. Không dùng cache cũ để báo đã kiểm đủ.
  const missingSources = [
    matrixFailed && "phí cố định",
    typesFailed && "danh mục chi",
    modelFailed && "mô hình vận hành",
    review.isError && (review.evidenceError ? "sổ và công tơ" : "mức chi theo tháng"),
  ].filter(Boolean);
  const feeReviewSource = checkFees && !future && missingSources.length ? missingSources.join(", ") : undefined;
  const feeReviewIssue = feeReviewSource ? "Chưa tải được " + feeReviewSource : undefined;
  const checkingFees = checkFees && !future && !feeReviewIssue && !!(
    fees.isLoading || types.isLoading || landlord.isLoading || landlord.isPlaceholderData);
  const managed = useMemo(() => new Map(rows?.filter(r => r.period_month === period)
    .map(r => [r.building_id, r.status] as const)), [rows, period]);
  const profitChecks = useMemo(() => {
    // Khi chưa xác nhận mô hình, không báo thiếu tiền nhà ở toà vận hành.
    if (!checkFees || !accrual || !rates || !rows || typesFailed || checkingFees) return null;
    return computeProfitReportChecks({
      rows: review.rows ?? accrual.rows, buildings, feeRates: rates, expenseTypes, scopeBuildingIds: scopeIds,
      period, organizationId: scope.selectedOrganizationId ?? undefined,
      skipRentBuildingIds: managed.keys(), today,
    });
  }, [checkFees, accrual, review.rows, rates, rows, typesFailed, checkingFees, buildings, expenseTypes, scopeIds, managed, today, period, scope.selectedOrganizationId]);
  return { fees, matrix, landlord, managed, profitChecks, future, feeReviewIssue, feeReviewSource, checkingFees };
}

function SettlementLinks({ buildings, organizationId, period }: {
  buildings: ManagedBuilding[];
  organizationId: string;
  period: string;
}) {
  // Cùng nguồn quyền với trang đích. Vai trò ở công ty khác không mở được liên kết ở đây.
  const operations = useLandlordOperations();
  if (operations.isError) return <Retry retry={operations.refetch}>Chưa kiểm tra được quyền xem quyết toán vận hành.</Retry>;
  return (
    <div className="flex flex-col gap-2 text-sm">
      {buildings.map(b => {
        const allowed = operations.data?.can_manage && operations.data.operations.some(o =>
          o.organization_id === organizationId && o.building_id === b.id && o.effective_from <= period);
        return (
          <div key={b.id} className="flex flex-wrap items-center gap-2">
            <span>{b.name} · {b.closed ? "Đã quyết toán" : "Chưa quyết toán"}</span>
            {allowed && <Link className="font-semibold text-emerald-800 underline" to={settlementReportLink(b.id, period)}>
              Xem quyết toán vận hành
            </Link>}
          </div>
        );
      })}
    </div>
  );
}

type Source = {
  isError: boolean;
  fetchStatus?: string;
  isEnabled?: boolean;
  isLoading?: boolean;
  isFetching?: boolean;
  isPlaceholderData?: boolean;
  refetch: () => unknown;
};

// Hộp xác nhận dùng portal, nằm ngoài vùng tác dụng của inert trong DOM.
function blockCloseAction(event: SyntheticEvent) {
  event.preventDefault();
  event.stopPropagation();
}

export function useProfitReportClose({
  scope, period, openClose, partialView, mobile, loading, reportError, postLockError, checks, sources, actions,
}: {
  scope: ReturnType<typeof useProfitReportScope>;
  period: string;
  openClose: boolean;
  partialView: boolean;
  mobile?: boolean;
  loading: boolean;
  reportError: boolean;
  postLockError: boolean;
  checks: ReturnType<typeof useProfitReportChecks>;
  sources: { invoices: Source; rooms: Source; returns: Source; parts: Source };
  actions: ReturnType<typeof useProfitReportActions>;
}) {
  const client = useQueryClient();
  const [panel, setPanel] = useState<"initial" | "open" | "hidden">(openClose ? "open" : "initial");
  useEffect(() => { if (openClose) setPanel("open"); }, [openClose]);
  const { closeOrg, scopeReady, realBuildings, selectedOrganizationId } = scope;
  const { landlord, managed, matrix, future } = checks;
  const required: [string, Source][] = [
    ["khoản phát sinh sau chốt", {
      isError: postLockError,
      refetch: () => client.invalidateQueries({ queryKey: ["profit-post-lock", period, period] }),
    }],
    ["danh mục chi", scope.types], ["phí cố định", matrix], ["hoá đơn", sources.invoices],
    ["trạng thái trả phòng", sources.returns], ["ghi chú phòng", sources.rooms], ["chi tiết khoản thu", sources.parts],
  ];
  const failed = required.find(([, q]) => q.isEnabled !== false && (q.isError || q.fetchStatus === "paused"));
  const pending = required.some(([, q]) => q.isEnabled !== false && (q.isLoading || q.isFetching || q.isPlaceholderData));
  const modelUnavailable = landlord.isError || landlord.fetchStatus === "paused";
  const modelReady = !!landlord.data && !modelUnavailable && !landlord.isPlaceholderData && !landlord.isFetching;
  const blocked = loading || reportError || !modelReady || !!failed || pending;

  // Chỉ giữ bảng đã mở trong đúng phạm vi. Không lấy tập nhà tạm thời để khởi tạo lại vùng chọn.
  const scopeKey = scopeReady && closeOrg && !future && panel !== "initial"
    ? `${selectedOrganizationId}:${period}:${[...scope.scopeIds].sort().join(",")}` : null;
  const leaseKey = realBuildings.filter(b => !managed.has(b.id)).map(b => b.id).sort().join(",");
  const [mounted, setMounted] = useState<{ scopeKey: string; leaseKey: string } | null>(null);
  useEffect(() => {
    if (!scopeKey) setMounted(null);
    else if (!blocked) setMounted({ scopeKey, leaseKey });
  }, [scopeKey, leaseKey, blocked]);
  const activeKey = blocked ? (mounted?.scopeKey === scopeKey ? mounted.leaseKey : "") : leaseKey;
  const leaseIds = useMemo(() => activeKey ? activeKey.split(",") : [], [activeKey]);

  if (!scopeReady || !selectedOrganizationId) return {};
  if (!realBuildings.length) return closeOrg
    ? { content: <p className="text-sm">Toà ảo không chốt lợi nhuận. Chọn toà nhà thực để tiếp tục.</p> }
    : {};
  if (future) return closeOrg
    ? { content: <p className="text-sm">Chưa thể chốt lợi nhuận cho tháng tương lai.</p> }
    : {};
  const operated = realBuildings.filter(b => managed.has(b.id))
    .map(b => ({ id: b.id, name: b.name, closed: managed.get(b.id) === "CLOSED" }));
  const settlements = operated.length > 0 && (
    <SettlementLinks buildings={operated} organizationId={selectedOrganizationId} period={period} />
  );
  if (!loading && !reportError && modelReady && !leaseKey) return { content: settlements };
  if (!closeOrg) return {};
  const issue = loading || reportError ? null : modelUnavailable ? (
    <Retry retry={landlord.refetch}>Chưa xác định được nhà vận hành. Tải lại mô hình vận hành trước khi chốt.</Retry>
  ) : failed ? (
    <Retry retry={failed[1].refetch}>Chưa tải được {failed[0]}. Cần tải đủ dữ liệu trước khi chốt hoặc mở khoá.</Retry>
  ) : null;
  if (!leaseIds.length) return { content: issue };

  const expanded = panel === "open";
  const Icon = closeOrg.can_lock ? Lock : LockOpen;
  const label = closeOrg.can_lock ? "Chốt lợi nhuận tháng" : "Mở khoá tháng";
  const report = panel !== "initial" && {
    organizationId: selectedOrganizationId, period, buildingIds: leaseIds,
    filtered: scope.filtered, partialView, blocked,
    feeHistoryShown: !mobile && !!checks.profitChecks?.fixedFees.historyIncomplete,
    settlements: !blocked && settlements,
    // Trên điện thoại màn Lợi nhuận không có tab này.
    sharesHref: !mobile && canUse(scope.perms, "shareholder_profit", "manage_shareholders")
      ? "/reports/finance/profit-distribution?tab=config" : undefined,
    ...(!blocked && actions.closeActions(leaseIds)),
  };
  return {
    control: !blocked && (
      <button
        type="button"
        className={mobile ? "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#1a6645] text-sm font-bold text-white" : "ph-btn-primary"}
        aria-controls="profit-month-close"
        aria-expanded={expanded}
        onClick={() => setPanel(expanded ? "hidden" : "open")}
      >
        <Icon className="h-4 w-4" aria-hidden />
        {expanded ? "Thu gọn bảng chốt" : label}
      </button>
    ),
    content: (<>
      {issue}
      {blocked && expanded && !issue && !reportError && <p role="status">Đang cập nhật dữ liệu chốt tháng…</p>}
      <section id="profit-month-close" aria-label={label} hidden={!expanded || blocked} aria-busy={blocked}
        {...(blocked && { inert: "", onClickCapture: blockCloseAction, onSubmitCapture: blockCloseAction })}
        className={mobile ? "ph !m-0 !min-h-0 max-h-[85dvh] w-full min-w-0 overflow-auto rounded-xl border p-3 pb-0 [&_.ph-card__foot]:flex-wrap" : "min-w-0"}>
        {report && (
          <ProfitLockTab
            key={`${scopeKey}:${activeKey}`}
            organizations={[closeOrg]}
            report={report}
          />
        )}
      </section>
    </>),
  };
}
