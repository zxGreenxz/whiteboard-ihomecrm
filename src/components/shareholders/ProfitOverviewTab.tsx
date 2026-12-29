import { QueryRegion } from "@/components/errors/QueryRegion";
import { useMemo, useState } from "react";
import { HandCoins } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatCurrency } from "@/lib/utils";
import { ProfitHubSlot } from "@/pages/reports/finance/ProfitHubShell";
import { DonutBreakdown, HBars, MiniBars } from "./profitCharts";
import { currentYear } from "./shareholderUtils";
import { useMyShareholder, useShareholders } from "@/hooks/useShareholders";
import { useProfitOverviewCoverage } from "@/hooks/useProfitOverviewCoverage";
import { allocationsForLocks, useOverviewLockedProfit } from "@/hooks/useLockedProfitSplit";
import { ProfitRetainedFund } from "./ProfitRetainedFund";
import { lockedSplitTitle, splitOpenNetByMonthEnd } from "@/lib/profitOverviewCoverage";
import { ProfitCoverageCard } from "./ProfitCoverageCard";
import {
  useProfitMonthly,
  useProfitAllocations,
  useShareholderDistributions,
  computeShareholderSummary,
} from "@/hooks/useShareholderProfit";
import { useShareholderProfitLedger, useShareholderProfitPositions } from "@/hooks/profit-ledger/useProfitLedgerQueries";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionPages";
import { isProfitLedgerForbidden } from "@/lib/profitLedger/errors";
import type { ShareholderLedgerRow } from "@/lib/profitLedger/ledgerReaders";
import { ownerLedgerMode, summarizeShareholderLedger } from "@/lib/profitLedger/ownerLedgerView";
import type { ShareholderPositionRow } from "@/lib/profitLedger/positionReaders";
import {
  POSITION_EXPLAIN, POSITION_LABELS, positionsForLedgerRows, summarizeLedgerRowPositions, UNPAID_NEGATIVE_NOTE,
} from "@/lib/profitLedger/positionView";
import { profitLedgerRouteState } from "@/lib/profitLedger/route";
import { ownerSelfAdvanceSubject, selfAdvanceBlockedNote, shareholderOrganizationId } from "@/lib/profitLedger/selfView";
import ProfitDistributeDialog from "./ProfitDistributeDialog";
import { SharedFundEntry } from "./SharedFundEntry";
import ProfitSelfAdvanceDialog from "./ProfitSelfAdvanceDialog";
import { ManagerLedgerSection } from "./ManagerLedgerSection";
import { ProfitLedgerMarkerDialog, type ProfitLedgerMarkerSubject } from "./ProfitLedgerMarkerDialog";
import { ProfitLedgerReadError, ProfitLedgerRouteBanner } from "./ProfitLedgerRouteBanner";
import { ShareholderLedgerSheet } from "./ShareholderLedgerSheet";
import { ShareholderLedgerTable } from "./ShareholderLedgerTable";
import { useOrganization } from "@/contexts/OrganizationContext";

const ALL = "all";

export default function ProfitOverviewTab() {
  // Sổ tổng (E1/E10) theo công ty đang chọn; biểu đồ + ma trận vẫn đọc phân bổ như cũ.
  const { selectedOrganizationId, organization } = useOrganization();
  const [year, setYear] = useState(currentYear());
  const [month, setMonth] = useState<string>(ALL); // "all" | "1".."12"
  const [shId, setShId] = useState<string>(ALL); // "all" | shareholder_id
  const [distOpen, setDistOpen] = useState(false);
  const [distShareholder, setDistShareholder] = useState<string | null>(null);
  const [entriesFor, setEntriesFor] = useState<{ id: string; name: string } | null>(null);
  const [markerFor, setMarkerFor] = useState<ProfitLedgerMarkerSubject | null>(null);
  const [selfAdvanceOpen, setSelfAdvanceOpen] = useState(false);

  const permissions = useMyPermissions();
  const { data: perms } = permissions;
  const canDistribute = canUse(perms, "shareholder_profit", "distribute");
  const canPayManager = canUse(perms, "shareholder_profit", "pay_manager");
  // Chủ đồng thời là cổ đông của ĐÚNG công ty đang xem và có quyền tạm ứng ⇒ nút "Chi tạm ứng cho tôi" (cùng điều
  // kiện của tab tự xem / tab "Tạm ứng LN"). Hồ sơ cổ đông chưa tải / lỗi ⇒ không hiện (không hiện rồi mới báo lỗi).
  const { data: myShareholder } = useMyShareholder();
  const canAdvanceOwn = canUse(perms, "shareholder_profit", "advance_own_cashbook");
  const selfAdvanceMe = useMemo(
    () => ownerSelfAdvanceSubject(myShareholder, canAdvanceOwn, selectedOrganizationId),
    [myShareholder, canAdvanceOwn, selectedOrganizationId]
  );

  const shareholdersQuery = useShareholders();
  const shareholders = useMemo(
    () => (shareholdersQuery.data ?? []).filter(s => selectedOrganizationId && shareholderOrganizationId(s) === selectedOrganizationId),
    [shareholdersQuery.data, selectedOrganizationId]
  );
  const profitMonthlyQuery = useProfitMonthly();
  const { buildingsQuery, profitMonthly, lockedSplit, retained, fundRows, splitMessage } = useOverviewLockedProfit(
    profitMonthlyQuery, selectedOrganizationId, permissions.isError || permissions.isPlaceholderData ? undefined : perms
  );
  const { data: buildings = [] } = buildingsQuery;
  const allocationsQuery = useProfitAllocations();
  const allocations = useMemo(
    () => allocationsForLocks(allocationsQuery.data ?? [], profitMonthly),
    [allocationsQuery.data, profitMonthly]
  );
  // Cách tính cũ (phiếu chi theo cổ đông) — số đầu trang khi sổ tổng còn đang xem thử.
  const distributionsQuery = useShareholderDistributions();
  const { data: distributions = [] } = distributionsQuery;

  // Sổ tổng lợi nhuận cổ đông (E1) — lỗi hiện tại chỗ trong khối sổ tổng, không chặn cả tab.
  const ledgerQuery = useShareholderProfitLedger(selectedOrganizationId);
  const ledger = ledgerQuery.data;
  const ledgerRows = useMemo<readonly ShareholderLedgerRow[]>(() => ledger?.shareholders ?? [], [ledger]);
  const routeState = profitLedgerRouteState(ledger?.route);
  const ledgerForbidden = ledgerQuery.isError && isProfitLedgerForbidden(ledgerQuery.error);
  const kpiMode = ownerLedgerMode({
    organizationId: selectedOrganizationId,
    route: ledger?.route,
    hasLedger: !!ledger,
    loading: ledgerQuery.isLoading,
    forbidden: ledgerForbidden,
  });
  // Vị thế từng cổ đông (R1): "Lợi nhuận chưa chi" và "Tạm ứng đang có". Lỗi hiện tại chỗ trong khối sổ tổng;
  // chưa có số thì ô hiện "…" / "—", không bao giờ hiện 0 thay cho số chưa đọc được.
  const positionsQuery = useShareholderProfitPositions(selectedOrganizationId, { enabled: !!ledger });
  const positions = useMemo<readonly ShareholderPositionRow[] | null>(
    () => positionsQuery.data?.shareholders ?? null,
    [positionsQuery.data]
  );

  const buildingName = (id: string) => buildings.find((b: any) => b.id === id)?.name ?? "—";
  const monthOf = (period?: string) => Number((period ?? "").slice(5, 7));

  // Chỉ tính phần của cổ đông CÒN HIỆU LỰC: phân bổ/phiếu chi gắn cổ đông đã xoá
  // (vd "Green") không được cộng vào tổng — nếu không "Tổng được chia" sẽ phồng
  // hơn tổng từng cổ đông đang hiển thị. (shareholders đã loại deleted_at.)
  // hermes-parity:begin shareholder-profit — Hermes chép vùng này, xem infra/hermes-broker/web-parity.json
  const activeIds = useMemo(() => new Set(shareholders.map((s) => s.id)), [shareholders]);
  const allocActive = useMemo(
    () => allocations.filter((a) => activeIds.has(a.shareholder_id)),
    [allocations, activeIds]
  );
  const distActive = useMemo(
    () => distributions.filter((d) => activeIds.has(d.shareholder_id)),
    [distributions, activeIds]
  );
  // hermes-parity:end shareholder-profit

  // ---- Phân bổ (đã GẮN % cổ đông) lọc theo năm + cổ đông ----
  // Charts/bảng lấy từ profit_allocations (amount = LN nhà × % cổ đông) thay vì
  // adjusted_profit thô của profit_monthly → đúng phần CỔ ĐÔNG ĐƯỢC CHIA.
  // hermes-parity:begin shareholder-profit
  const allocYear = useMemo(
    () =>
      allocActive.filter(
        (a) =>
          (a.period_month ?? "").startsWith(String(year)) &&
          (shId === ALL || a.shareholder_id === shId)
      ),
    [allocActive, year, shId]
  );
  // hermes-parity:end shareholder-profit

  // Thêm lọc tháng (cho biểu đồ cơ cấu theo nhà + bảng).
  const allocScoped = useMemo(
    () => allocYear.filter((a) => month === ALL || monthOf(a.period_month) === Number(month)),
    [allocYear, month]
  );

  const buildingIdsInYear = useMemo(
    () => Array.from(new Set(allocScoped.map((a) => a.building_id).filter(Boolean) as string[])),
    [allocScoped]
  );

  const cell = (bid: string, m: number) => {
    const rows = allocYear.filter((a) => a.building_id === bid && monthOf(a.period_month) === m);
    return rows.length ? rows.reduce((s, a) => s + a.amount, 0) : undefined;
  };

  // ---- Charts (số ĐƯỢC CHIA) ----
  const monthlyChart = useMemo(
    () =>
      Array.from({ length: 12 }, (_, i) => {
        const m = i + 1;
        const profit = allocYear
          .filter((a) => monthOf(a.period_month) === m)
          .reduce((s, a) => s + a.amount, 0);
        return { label: `T${m}`, value: profit, empty: profit === 0 };
      }),
    [allocYear]
  );
  // Tô đậm tháng đang xem (bộ lọc tháng) hoặc tháng hiện tại khi xem cả năm.
  const highlightMonth =
    month !== ALL
      ? Number(month) - 1
      : year === currentYear()
        ? new Date().getMonth()
        : undefined;

  const byBuildingChart = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of allocScoped) {
      if (!a.building_id) continue;
      m.set(a.building_id, (m.get(a.building_id) ?? 0) + a.amount);
    }
    return [...m.entries()]
      .map(([bid, value]) => ({ name: buildingName(bid), value }))
      .filter((x) => x.value !== 0)
      .sort((a, b) => b.value - a.value);
  }, [allocScoped]);

  // ---- KPI: settlement luỹ kế, lọc theo cổ đông ----
  // hermes-parity:begin shareholder-profit
  const summary = useMemo(
    () => computeShareholderSummary(shareholders.map((s) => s.id), allocActive, distActive),
    [shareholders, allocActive, distActive]
  );
  // hermes-parity:end shareholder-profit

  // ---- Sổ tổng (E1) lọc theo cổ đông đang chọn: số đầu trang khi sổ tổng chạy (SHADOW trở đi) ----
  const ledgerScoped = useMemo(
    () => (shId === ALL ? ledgerRows : ledgerRows.filter((row) => row.shareholder_id === shId)),
    [ledgerRows, shId]
  );
  const ledgerSum = useMemo(() => summarizeShareholderLedger(ledgerScoped), [ledgerScoped]);
  // Hai con số đầu trang: tổng vị thế (R1) của ĐÚNG các dòng bảng "Sổ tổng theo cổ đông" đang hiện (cùng tập với dòng
  // Tổng của bảng; R1 có thể kèm cổ đông đã xoá mà E1 không liệt kê), theo cổ đông đang lọc; null = chưa có đủ số.
  const positionSum = useMemo(() => summarizeLedgerRowPositions(ledgerScoped, positions), [ledgerScoped, positions]);
  const positionsPending = !positions && !positionsQuery.isError;
  // Đã có vị thế mà thiếu số của một dòng đang hiện: tổng không đúng ⇒ "—" kèm lý do (bảng cũng hiện "—").
  const positionGapNote = positions && !positionSum ? "thiếu số của một cổ đông trong bảng" : "chưa tải được";
  // Biểu đồ "Lợi nhuận chưa chi theo cổ đông": cùng các dòng của bảng (không lọc theo cổ đông, như bảng).
  const ledgerPositions = useMemo(() => positionsForLedgerRows(ledgerRows, positions)?.listed ?? null, [ledgerRows, positions]);
  const selfAdvanceNote = selfAdvanceBlockedNote(ledger?.route);
  // Hộp mốc: kèm tháng đã chốt chi gần nhất (nếu đã đọc được vị thế) để nhắc trước khi mốc sớm hơn tháng đó.
  const openMarker = (row: ShareholderLedgerRow) => setMarkerFor({
    id: row.shareholder_id,
    name: row.name,
    marker: row.marker,
    lastSettledThroughMonth: positions?.find((p) => p.shareholder_id === row.shareholder_id)?.last_settled_through_month ?? null,
  });

  const monthFilter = month === ALL ? null : Number(month);
  const coverageData = useProfitOverviewCoverage(year, monthFilter, profitMonthlyQuery.data);

  const totals = useMemo(() => {
    // Tổng LN đã chốt = toàn bộ LN doanh nghiệp đã khoá (KHÔNG theo cổ đông — là gốc trước chia).
    // hermes-parity:begin shareholder-profit
    const lockedProfit = profitMonthly
      .filter((p) => p.status === "LOCKED")
      .reduce((s, p) => s + p.adjusted_profit, 0);
    // hermes-parity:end shareholder-profit
    // Được chia / Đã ứng / Còn lại = luỹ kế, lọc theo cổ đông đang chọn (đã loại cổ đông xoá).
    // hermes-parity:begin shareholder-profit
    const allocF = allocActive.filter((a) => shId === ALL || a.shareholder_id === shId);
    const distF = distActive.filter((d) => shId === ALL || d.shareholder_id === shId);
    const accrued = allocF.reduce((s, a) => s + a.amount, 0);
    const paid = distF.reduce((s, d) => s + d.total_amount, 0);
    return { lockedProfit, accrued, paid, remaining: accrued - paid };
    // hermes-parity:end shareholder-profit
  }, [profitMonthly, allocActive, distActive, shId]);

  // Biểu đồ theo cổ đông: sổ tổng chạy ⇒ "Lợi nhuận chưa chi" của vị thế (R1) của đúng các dòng bảng sổ tổng
  // (chưa đọc được thì để trống, không vẽ 0); còn xem thử thì giữ cách tính cũ (cùng số đầu trang).
  const remainingChart = useMemo(
    () =>
      (kpiMode === "LEDGER"
        ? (ledgerPositions ?? []).map((row) => ({ name: row.name, value: row.unpaid_profit }))
        : shareholders.map((s) => ({ name: s.name, value: summary[s.id]?.remaining ?? 0 })))
        .filter((x) => x.value !== 0)
        .sort((a, b) => b.value - a.value),
    [kpiMode, ledgerPositions, shareholders, summary]
  );
  const remainingHolders = remainingChart.length;

  const years = [currentYear() + 1, currentYear(), currentYear() - 1, currentYear() - 2];
  const shName = shId === ALL ? null : shareholders.find((s) => s.id === shId)?.name ?? null;
  const scopeLabel = shName ? ` · ${shName}` : "";
  const monthsToShow =
    month === ALL ? Array.from({ length: 12 }, (_, i) => i + 1) : [Number(month)];
  const grandTotal = allocYear.reduce((s, a) => s + a.amount, 0);
  const payRatio = lockedSplit && totals.lockedProfit > 0 ? Math.round((totals.accrued / totals.lockedProfit) * 100) : null;

  return (
    <QueryRegion label="lợi nhuận và cấu hình phân bổ" queries={[shareholdersQuery, buildingsQuery, profitMonthlyQuery, allocationsQuery, distributionsQuery]} skeleton="table" rows={6}>
    <>
      <ProfitHubSlot name="kpis">
        {/* Lưới đều (U3, 18/11): 6 cột khi khung đủ rộng, 3 × 2 khi không; nhãn mọi ô thẳng hàng. Vạch ngăn do CSS vẽ. */}
        <div className="ph-kpi-grid" data-testid="owner-kpi-grid">
        <div className="ph-kpi-grid__in">
        <div className="ph-kpi ph-kpi--flex" title={lockedSplit ? lockedSplitTitle(lockedSplit, formatCurrency) : undefined}>
          <div className="ph-kpi__label">Tổng LN đã chốt (luỹ kế)</div>
          <div className="ph-kpi__value">{lockedSplit ? formatCurrency(totals.lockedProfit) : "—"}</div>
          <div className="ph-kpi__sub">{splitMessage ?? "trước chia cổ đông · đã loại tòa vận hành"}</div>
          {lockedSplit && coverageData.coverage && (
            <div className="ph-kpi__sub ph-kpi__sub--gold">
              LN chưa chốt {month === ALL ? `năm ${year}` : `T${month}/${year}`}: ≈
              {formatCurrency(
                splitOpenNetByMonthEnd(coverageData.coverage, year, coverageData.today).ended
              )}{" "}
              (ước tính, trước chia)
            </div>
          )}
        </div>
        {/* Các ô số của cổ đông luôn CÙNG MỘT GỐC: sổ tổng chạy ⇒ Được chia / Đã chi đọc E1 (sau mốc, gồm cổ
            đông đã xoá còn số), "Lợi nhuận chưa chi" / "Tạm ứng đang có" đọc vị thế (R1); còn xem thử ⇒ ba ô
            Được chia / Đã ứng / Còn phải trả theo cách tính cũ (vùng parity). */}
        <div className="ph-kpi ph-kpi--flex" data-testid="kpi-allocated">
          {kpiMode === "LEDGER" ? (
            <>
              <div className="ph-kpi__label">
                {shName ? `Được chia (sau mốc) · ${shName}` : "Được chia (sau mốc)"}
              </div>
              <div className="ph-kpi__value ph-kpi__value--mint">{formatCurrency(ledgerSum.allocated)}</div>
              <div className="ph-kpi__sub">các tháng đã chốt sau mốc · theo sổ tổng</div>
            </>
          ) : kpiMode === "LEGACY" ? (
            <>
              <div className="ph-kpi__label">
                {shName ? `Được chia · ${shName}` : "Tổng được chia cổ đông"}
              </div>
              <div className="ph-kpi__value ph-kpi__value--mint">{lockedSplit ? formatCurrency(totals.accrued) : "—"}</div>
              <div className="ph-kpi__sub">
                {!lockedSplit ? splitMessage : payRatio !== null ? `${payRatio}% LN đã chốt` : "theo tỷ lệ từng nhà"}
              </div>
            </>
          ) : (
            <>
              <div className="ph-kpi__label">Được chia</div>
              <div className="ph-kpi__value">
                {kpiMode === "PENDING" ? <Skeleton className="h-6 w-24 bg-white/20" aria-label="Đang tải sổ tổng" /> : "—"}
              </div>
              {kpiMode === "ERROR" && <div className="ph-kpi__sub">chưa tải được sổ tổng</div>}
            </>
          )}
        </div>
        {kpiMode === "LEDGER" ? (
          <>
            <div className="ph-kpi ph-kpi--flex" data-testid="kpi-paid">
              <div className="ph-kpi__label">Đã chi</div>
              <div className="ph-kpi__value ph-kpi__value--gold">{formatCurrency(ledgerSum.approved)}</div>
              <div className="ph-kpi__sub">
                chưa chi {formatCurrency(ledgerSum.pending)} · qua lương {formatCurrency(ledgerSum.viaSalary)}
              </div>
            </div>
            {/* Hai con số của vị thế (R1). Chưa đọc được ⇒ "—" / khung chờ, không hiện 0. */}
            <div className="ph-kpi ph-kpi--flex" data-testid="kpi-remaining" title={positionSum?.hasNegativeUnpaid ? UNPAID_NEGATIVE_NOTE : undefined}>
              <div className="ph-kpi__label">{POSITION_LABELS.unpaid}</div>
              <div className={`ph-kpi__value${positionSum && positionSum.unpaid < 0 ? " ph-kpi__value--peach" : ""}`}>
                {positionSum
                  ? formatCurrency(positionSum.unpaid)
                  : positionsPending ? <Skeleton className="h-6 w-24 bg-white/20" aria-label="Đang tải lợi nhuận chưa chi" /> : "—"}
              </div>
              {positionSum ? (
                <>
                  <div className="ph-kpi__sub ph-kpi__sub--mint">{positionSum.unpaidCount} cổ đông còn lợi nhuận chưa chi</div>
                  {positionSum.cashPending !== 0 && (
                    <div className="ph-kpi__sub ph-kpi__sub--gold">phiếu chưa chi {formatCurrency(positionSum.cashPending)}</div>
                  )}
                  {positionSum.hasNegativeUnpaid && (
                    <div className="ph-kpi__sub ph-kpi__sub--peach">có cổ đông âm — đã chi nhiều hơn phần được chia</div>
                  )}
                </>
              ) : !positionsPending && <div className="ph-kpi__sub">{positionGapNote}</div>}
            </div>
            <div className="ph-kpi ph-kpi--flex" data-testid="kpi-advance">
              <div className="ph-kpi__label">{POSITION_LABELS.advance}</div>
              <div className="ph-kpi__value ph-kpi__value--gold">
                {positionSum
                  ? formatCurrency(positionSum.advance)
                  : positionsPending ? <Skeleton className="h-6 w-24 bg-white/20" aria-label="Đang tải tạm ứng đang có" /> : "—"}
              </div>
              {positionSum ? (
                <div className={`ph-kpi__sub${positionSum.advancePending !== 0 ? " ph-kpi__sub--gold" : ""}`}>
                  {positionSum.advancePending !== 0
                    ? `chưa chi ${formatCurrency(positionSum.advancePending)}`
                    : "chưa khấu trừ"}
                </div>
              ) : !positionsPending && <div className="ph-kpi__sub">{positionGapNote}</div>}
            </div>
          </>
        ) : kpiMode === "LEGACY" ? (
          <>
            <div className="ph-kpi ph-kpi--flex" data-testid="kpi-paid">
              <div className="ph-kpi__label">Đã ứng / đã chia</div>
              <div className="ph-kpi__value ph-kpi__value--gold">{formatCurrency(totals.paid)}</div>
              <div className="ph-kpi__sub">đã chi qua phiếu</div>
            </div>
            <div className="ph-kpi ph-kpi--flex" data-testid="kpi-remaining">
              <div className="ph-kpi__label">Còn phải trả</div>
              <div className="ph-kpi__value">{lockedSplit ? formatCurrency(totals.remaining) : "—"}</div>
              <div className="ph-kpi__sub ph-kpi__sub--mint">{lockedSplit ? `${remainingHolders} cổ đông còn số dư` : splitMessage}</div>
              <div className="ph-kpi__sub ph-kpi__sub--gold">cách tính cũ — sổ tổng đang xem thử</div>
            </div>
          </>
        ) : (
          <>
            <div className="ph-kpi ph-kpi--flex" data-testid="kpi-paid">
              <div className="ph-kpi__label">Đã chi</div>
              <div className="ph-kpi__value">
                {kpiMode === "PENDING" ? <Skeleton className="h-6 w-24 bg-white/20" aria-label="Đang tải sổ tổng" /> : "—"}
              </div>
              {kpiMode === "ERROR" && <div className="ph-kpi__sub">chưa tải được sổ tổng</div>}
            </div>
            <div className="ph-kpi ph-kpi--flex" data-testid="kpi-remaining">
              <div className="ph-kpi__label">{POSITION_LABELS.unpaid}</div>
              <div className="ph-kpi__value">
                {kpiMode === "PENDING" ? <Skeleton className="h-6 w-24 bg-white/20" aria-label="Đang tải sổ tổng" /> : "—"}
              </div>
              {kpiMode === "ERROR" && <div className="ph-kpi__sub">chưa tải được sổ tổng</div>}
            </div>
          </>
        )}
        <div className="ph-kpi ph-kpi--flex">
          <div className="ph-kpi__label">Quỹ lợi nhuận (luỹ kế)</div>
          <div className={`ph-kpi__value${retained !== null && retained < 0 ? " ph-kpi__value--peach" : ""}`}>
            {retained === null ? "—" : formatCurrency(retained)}
          </div>
          <div className="ph-kpi__sub">{splitMessage ?? "lợi nhuận giữ lại sau phân bổ"}</div>
        </div>
        </div>
        </div>
      </ProfitHubSlot>

      <div className="ph-stack">
        <div className="ph-toolbar">
          <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
            <SelectTrigger className="ph-control" aria-label="Chọn năm"><SelectValue /></SelectTrigger>
            <SelectContent>{years.map((y) => <SelectItem key={y} value={String(y)}>Năm {y}</SelectItem>)}</SelectContent>
          </Select>
          <Select value={month} onValueChange={setMonth}>
            <SelectTrigger className="ph-control" aria-label="Chọn tháng"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Cả năm</SelectItem>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                <SelectItem key={m} value={String(m)}>Tháng {m}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={shId} onValueChange={setShId}>
            <SelectTrigger className="ph-control" aria-label="Chọn cổ đông">
              <SelectValue placeholder="Cổ đông" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Tất cả cổ đông</SelectItem>
              {shareholders.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
            </SelectContent>
          </Select>
          {(selfAdvanceMe || canDistribute) && (
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {canDistribute && selectedOrganizationId && organization?.id === selectedOrganizationId && organization.memberType === "OWNER" && (
                <SharedFundEntry key={selectedOrganizationId} organizationId={selectedOrganizationId} onSettle={id => { setDistShareholder(id); setDistOpen(true); }} />
              )}
              {/* Chủ đồng thời là cổ đông có quyền tạm ứng: tự ứng cho mình (cùng hộp của màn tự xem). */}
              {selfAdvanceMe && (
                <Button
                  className="ph-control ph-control--strong"
                  disabled={selfAdvanceNote !== null}
                  title={selfAdvanceNote ?? undefined}
                  onClick={() => setSelfAdvanceOpen(true)}
                >
                  <HandCoins className="h-4 w-4" />Chi tạm ứng cho tôi
                </Button>
              )}
              {canDistribute && (
                <Button
                  className="ph-btn-primary"
                  disabled={!ledger || !routeState.canPayShareholder}
                  title={ledger && !routeState.canPayShareholder ? routeState.banner ?? undefined : undefined}
                  onClick={() => { setDistShareholder(shId === ALL ? null : shId); setDistOpen(true); }}
                >
                  ＋ Chi lợi nhuận
                </Button>
              )}
            </div>
          )}
        </div>

        {fundRows && <ProfitRetainedFund rows={fundRows} buildings={buildings} year={year} monthFilter={monthFilter} />}
        <ProfitCoverageCard data={coverageData} year={year} monthFilter={monthFilter} />

        {!lockedSplit ? <div className="ph-empty">{splitMessage}</div> : <>
        {/* Biểu đồ (số ĐƯỢC CHIA cho cổ đông) */}
        <div className="ph-grid-2">
          <div className="ph-card ph-card__pad">
            <div className="ph-card__title">LN được chia theo tháng — {year}{scopeLabel}</div>
            <MiniBars
              data={monthlyChart}
              highlight={highlightMonth}
              footnote="Đơn vị: triệu ₫ · số ĐƯỢC CHIA cho cổ đông (đã trừ lương điều hành)"
            />
          </div>

          <div className="ph-card ph-card__pad">
            <div className="ph-card__title">
              Cơ cấu LN được chia theo nhà — {year}{month === ALL ? "" : ` · T${month}`}{scopeLabel}
            </div>
            <DonutBreakdown data={byBuildingChart} caption="ĐƯỢC CHIA" />
          </div>
        </div>

        {/* Ma trận Nhà × Tháng (số ĐƯỢC CHIA) */}
        <div className="ph-card">
          <div className="ph-card__head">
            <div className="ph-card__title">LN được chia Nhà × Tháng — {year}{scopeLabel}</div>
          </div>
          {buildingIdsInYear.length === 0 ? (
            <div className="ph-empty">
              Chưa có phần chia cho cổ đông trong {month === ALL ? `năm ${year}` : `tháng ${month}/${year}`}.
            </div>
          ) : (
            <div className="ph-tbl__scroll">
              <table className="ph-tbl">
                <thead>
                  <tr>
                    <th style={{ width: 70 }}>Tháng</th>
                    {buildingIdsInYear.map((bid) => (
                      <th key={bid} className="num">{buildingName(bid)}</th>
                    ))}
                    <th className="num">Tổng chia</th>
                  </tr>
                </thead>
                <tbody>
                  {monthsToShow.map((m) => {
                    const rowTotal = buildingIdsInYear.reduce((s, bid) => s + (cell(bid, m) ?? 0), 0);
                    if (rowTotal === 0 && !buildingIdsInYear.some((bid) => cell(bid, m) != null)) return null;
                    return (
                      <tr key={m} className={m === (highlightMonth ?? -1) + 1 ? "is-current" : undefined}>
                        <td className="name">T{m}</td>
                        {buildingIdsInYear.map((bid) => {
                          const v = cell(bid, m);
                          return (
                            <td key={bid} className="num">
                              {v == null ? <span style={{ color: "var(--ph-ink-4)" }}>—</span> : formatCurrency(v)}
                            </td>
                          );
                        })}
                        <td className="num strong">{formatCurrency(rowTotal)}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td>Σ {year}</td>
                    {buildingIdsInYear.map((bid) => (
                      <td key={bid} className="num">
                        {formatCurrency(
                          monthsToShow.reduce((s, m) => s + (cell(bid, m) ?? 0), 0)
                        )}
                      </td>
                    ))}
                    <td className="num" style={{ fontWeight: 800, color: "var(--ph-green-d)" }}>
                      {formatCurrency(grandTotal)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>

        </>}

        {/* Sổ tổng theo cổ đông: mốc, được chia sau mốc, đã chi, chưa chi, qua lương (E1) + lợi nhuận chưa chi,
            tạm ứng đang có (R1). */}
        <div className="ph-card" data-testid="shareholder-ledger-card">
          <div className="ph-card__head">
            <div className="ph-card__title">
              Sổ tổng theo cổ đông
              {ledger && !routeState.ledgerReady && (
                <span className="ph-state ph-state--warn" style={{ marginLeft: 8 }}>xem thử</span>
              )}
            </div>
            {ledger && !routeState.ledgerReady && (
              <div className="ph-card__note">Số đầu trang vẫn tính theo cách cũ cho tới khi bật sổ tổng.</div>
            )}
          </div>
          <div style={{ padding: "0 18px" }}>
            <ProfitLedgerRouteBanner route={ledger?.route} className="mb-3" />
          </div>
          {!selectedOrganizationId ? (
            <div className="ph-empty">Chọn công ty để xem sổ tổng lợi nhuận.</div>
          ) : ledgerQuery.isError ? (
            <div style={{ padding: "0 18px 14px" }}>
              <ProfitLedgerReadError error={ledgerQuery.error} onRetry={() => { void ledgerQuery.refetch(); }} />
            </div>
          ) : !ledger ? (
            <div style={{ padding: "0 18px 14px" }}>
              <Skeleton className="h-28 w-full" aria-label="Đang tải sổ tổng lợi nhuận" />
            </div>
          ) : (
            <>
              {positionsQuery.isError && (
                <div style={{ padding: "0 18px 12px" }} data-testid="ledger-positions-error">
                  <ProfitLedgerReadError error={positionsQuery.error} onRetry={() => { void positionsQuery.refetch(); }} />
                </div>
              )}
              <ShareholderLedgerTable
                rows={ledgerRows}
                positions={positions}
                positionsPending={positionsPending}
                routeState={routeState}
                canDistribute={canDistribute}
                selectedId={shId === ALL ? null : shId}
                onSelect={(id) => setShId(id ?? ALL)}
                onOpenEntries={(row) => setEntriesFor({ id: row.shareholder_id, name: row.name })}
                onPay={(row) => { setDistShareholder(row.shareholder_id); setDistOpen(true); }}
                onMarker={openMarker}
              />
            </>
          )}
        </div>

        <div className="ph-card ph-card__pad">
          <div className="ph-card__title">{kpiMode === "LEDGER" ? `${POSITION_LABELS.unpaid} theo cổ đông` : "Còn lại theo cổ đông"}</div>
          {kpiMode === "LEDGER" || lockedSplit ? <HBars data={remainingChart} /> : <p>{splitMessage}</p>}
          <div className="ph-hint">
            {kpiMode === "LEDGER"
              ? POSITION_EXPLAIN
              : "Số còn phải trả = được chia luỹ kế − đã ứng/đã chia (cách tính cũ)"}
          </div>
        </div>

        {/* Lương điều hành theo sổ (E10): được nhận sau mốc − đã trả − chưa chi = còn lại. */}
        <ManagerLedgerSection organizationId={selectedOrganizationId} canPayManager={canPayManager} variant="desktop" />
      </div>

      {/* Hộp CHỐT chi lợi nhuận: chủ chọn "chốt đến hết tháng", máy tính số — không nhập tay số tiền. */}
      <ProfitDistributeDialog
        open={distOpen}
        onOpenChange={setDistOpen}
        organizationId={selectedOrganizationId}
        ledgerRows={ledger?.shareholders}
        defaultShareholderId={distShareholder}
        onReviewSalary={(shareholderId) => {
          setDistOpen(false);
          const row = ledgerRows.find((r) => r.shareholder_id === shareholderId);
          setEntriesFor({ id: shareholderId, name: row?.name ?? "" });
        }}
        onSetMarker={routeState.canSetMarker ? (shareholderId) => {
          const row = ledgerRows.find((r) => r.shareholder_id === shareholderId);
          if (!row) return;
          setDistOpen(false);
          openMarker(row);
        } : undefined}
      />
      <ShareholderLedgerSheet
        open={!!entriesFor}
        onOpenChange={(next) => { if (!next) setEntriesFor(null); }}
        organizationId={selectedOrganizationId}
        shareholder={entriesFor}
        route={ledger?.route}
        canDistribute={canDistribute}
      />
      <ProfitLedgerMarkerDialog
        open={!!markerFor}
        onOpenChange={(next) => { if (!next) setMarkerFor(null); }}
        organizationId={selectedOrganizationId}
        subjectKind="SHAREHOLDER"
        subject={markerFor}
      />
      {selfAdvanceMe && (
        <ProfitSelfAdvanceDialog
          open={selfAdvanceOpen}
          onOpenChange={setSelfAdvanceOpen}
          organizationId={selectedOrganizationId}
          me={selfAdvanceMe}
        />
      )}
    </>
    </QueryRegion>
  );
}
