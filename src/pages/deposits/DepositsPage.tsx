import { QueryRegion } from "@/components/errors/QueryRegion";
import { LoadingState } from "@/components/loading/LoadingState";
import { memo, useCallback, useState, useMemo, lazy, Suspense } from "react";
import { Link } from "react-router-dom";
import MainLayout from "@/components/layout/MainLayout";
import {
  Plus,
  Search,
  DollarSign,
  AlertTriangle,
  Ban,
  CheckCircle2,
} from "lucide-react";
import EmptyState from "@/components/ui/EmptyState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { VirtualTable, type MeasureRef } from "@/components/ui/virtual-table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { useQueryClient } from "@tanstack/react-query";
import {
  useReservationDeposits,
  useReservationDepositSummary,
  type ReservationDepositRow,
} from "@/hooks/useDeposits";
import {
  useHeldDeposits,
  useHeldDepositSummary,
  useDepositRefundsForfeits,
  useRefundForfeitSummary,
  useReservationDepositSettlementSummary,
  summarizeRefundForfeit,
  type HeldDepositRow,
  type RefundForfeitRow,
  type BuildingDepositSummary,
} from "@/hooks/useDepositDashboard";
import { BuildingFilterSelect } from "@/components/buildings/BuildingFilterSelect";
import { CreateDepositDialog } from "@/components/deposits/CreateDepositDialog";
import { useOnlyRoom } from "@/components/deposits/useOnlyRoom";
import {
  HoldDeadlineDialog,
  type HoldDeadlineTarget,
} from "@/components/deposits/HoldDeadlineDialog";
import {
  ContractFormDialog,
  type ContractPrefill,
} from "@/components/contracts/ContractFormDialog";
import { formatCurrency } from "@/lib/utils";
import { formatDate } from "@/lib/formatDate";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionPages";
import { usePersistedState } from "@/hooks/usePersistedState";
import { useReservationHoldDeadlines } from "@/hooks/useReservationHoldDeadlines";
import { useHopPhieu } from "@/components/thu-chi/useHopPhieu";
import { vnTodayISO } from "@/lib/vnDate";
import {
  buildDepositWorkQueue,
  countTasks, summarizeOpenHolds, tasksOfRoom,
  type DepositTask,
} from "@/lib/depositWorkQueue";
import { DepositWorkQueuePanel } from "./DepositWorkQueuePanel";
import {
  BuildingCoverageCard,
  RefundReconcileCard,
  ReservationBreakdownCard,
} from "./DepositSidePanel";
import { ReservationSettlementDialog } from "@/components/deposits/ReservationSettlementDialog";
import { ReservationPendingRefundList } from "@/components/deposits/ReservationPendingRefundList";
import { useCanManageReceivingCashbooks } from "@/hooks/useCanManageReceivingCashbooks";

const RoomReservationPanel = lazy(() => import('@/components/deposits/RoomReservationPanel').then(module => ({ default: module.RoomReservationPanel })));
const RoomSaleLocksPanel = lazy(() => import('@/components/deposits/RoomSaleLocksPanel').then(module => ({ default: module.RoomSaleLocksPanel })));
const DepositDebtPanel = lazy(() => import('@/components/deposits/DepositDebtPanel').then(module => ({ default: module.DepositDebtPanel })));

// Trạng thái phiếu giữ chỗ (theo phiếu thu cọc mồ côi).
const RESV_STATUS = {
  UNAPPROVED: { label: "Chờ thu", color: "bg-yellow-100 text-yellow-800" },
  APPROVED: { label: "Đang giữ chỗ", color: "bg-green-100 text-green-800" },
  CANCELLED: { label: "Đã huỷ", color: "bg-gray-100 text-gray-700" },
} as const;

/** Mảng rỗng ổn định cho bảng đang tải — tránh cấp `[]` mới mỗi render. */
const RONG: never[] = [];

/** Dòng tab "Đủ / Thiếu cọc" — memo cho bảng ảo hoá (xem VirtualTable). */
const ShortfallRow = memo(function ShortfallRow({
  r,
  index,
  measureRef,
}: {
  r: HeldDepositRow;
  index: number;
  measureRef: MeasureRef | undefined;
}) {
  return (
    <TableRow ref={measureRef} data-index={index}>
      <TableCell>{r.building_name}</TableCell>
      <TableCell>{r.room_name}</TableCell>
      <TableCell>
        <Link
          to={`/contracts/${r.contract_id}`}
          className="text-blue-600 hover:underline"
        >
          {r.customer_name}
        </Link>
      </TableCell>
      <TableCell className="text-right">{formatCurrency(r.total_deposit)}</TableCell>
      <TableCell className="text-right text-green-700">{formatCurrency(r.deposit_paid)}</TableCell>
      <TableCell className="text-right font-medium text-orange-600">
        {formatCurrency(r.deposit_remaining)}
      </TableCell>
      <TableCell>
        {r.state === "FIRST_INVOICE" ? (
          <Badge className="bg-blue-100 text-blue-700">Đã chọn hóa đơn đầu khi ký</Badge>
        ) : (
          <Badge className="bg-orange-100 text-orange-700">Nợ cọc</Badge>
        )}
      </TableCell>
      <TableCell>
        {r.deposit_topup_due_date
          ? formatDate(r.deposit_topup_due_date)
          : "—"}
      </TableCell>
    </TableRow>
  );
});

/** Dòng tab "Hoàn / Bỏ cọc" — chú thích nghiệp vụ từng ô giữ nguyên từ bảng cũ. */
const RefundRow = memo(function RefundRow({
  r,
  index,
  measureRef,
}: {
  r: RefundForfeitRow;
  index: number;
  measureRef: MeasureRef | undefined;
}) {
  // Số tiền khách CÒN NỢ sau khi quyết toán (nợ > cọc) — nay
  // dùng cho CẢ hai loại: trước đây chỉ nhánh FORFEIT hiện
  // "còn nợ", nên hồ sơ trả phòng có net âm (vd −2.241.000)
  // bị clamp thành "Đã hoàn 0đ" (Slice −1 · §−1.7).
  const stillOwed = Math.max(0, -r.settlement_net);
  return (
    <TableRow ref={measureRef} data-index={index}>
      <TableCell>{formatDate(r.termination_date)}</TableCell>
      <TableCell>{r.building_name}</TableCell>
      <TableCell>{r.room_name}</TableCell>
      <TableCell>
        <Link to={`/contracts/${r.contract_id}`} className="text-blue-600 hover:underline">
          {r.customer_name}
        </Link>
      </TableCell>
      <TableCell>
        {r.kind === "FORFEIT" ? (
          <Badge className="bg-red-100 text-red-700">Bỏ cọc</Badge>
        ) : (
          <Badge className="bg-gray-100 text-gray-700">Hoàn cọc</Badge>
        )}
      </TableCell>
      <TableCell className="text-right">{formatCurrency(r.total_deposit)}</TableCell>
      <TableCell
        className="text-right text-muted-foreground"
        title="Tổng nợ khách khi thanh lý (tiền phòng nợ + phí) — KHÔNG trừ vào cọc"
      >
        {formatCurrency(r.total_deductions)}
      </TableCell>
      <TableCell
        className="text-right text-muted-foreground"
        title="contract_terminations.refund_amount (cột GENERATED) — net quyết toán theo HỒ SƠ, KHÔNG phải số phải trả khách. Âm = khách còn nợ thêm."
      >
        {formatCurrency(r.settlement_net)}
      </TableCell>
      <TableCell>
        {r.kind === "FORFEIT" ? (
          stillOwed > 0 ? (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-red-700">
              <AlertTriangle className="h-3.5 w-3.5" />
              Khách nợ {formatCurrency(stillOwed)}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <Ban className="h-3.5 w-3.5" /> Cọc thành doanh thu
            </span>
          )
        ) : r.refund_done ? (
          <div className="space-y-0.5">
            <span
              className="inline-flex items-center gap-1 text-xs text-green-700"
              title={
                r.posted_refund_codes.length
                  ? `Phiếu đã vào sổ: ${r.posted_refund_codes.join(", ")}`
                  : undefined
              }
            >
              <CheckCircle2 className="h-3.5 w-3.5" /> Đã hoàn{" "}
              {formatCurrency(r.posted_refund)}
            </span>
            {r.refund_drift !== 0 && (
              <p
                className="text-[11px] text-amber-700"
                title="Hồ sơ thanh lý và phiếu đã vào sổ nói hai số khác nhau — cần rà tay, KHÔNG tự sửa."
              >
                Lệch hồ sơ {formatCurrency(r.refund_drift)}
              </p>
            )}
          </div>
        ) : stillOwed > 0 ? (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-red-700">
            <AlertTriangle className="h-3.5 w-3.5" />
            Khách còn nợ {formatCurrency(stillOwed)}
          </span>
        ) : r.settlement_net > 0 ? (
          <span
            className="text-xs text-orange-600"
            title="Hồ sơ thanh lý ghi phải hoàn, nhưng chưa có phiếu chi nào đã vào sổ."
          >
            Chưa có phiếu hoàn ·{" "}
            {formatCurrency(r.settlement_net)} theo hồ sơ
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">
            Không phát sinh hoàn
          </span>
        )}
        {r.posted_refund_count > 1 && (
          <p role="alert" className="mt-1 text-xs font-medium text-amber-800">
            Có {r.posted_refund_count} phiếu hoàn đã vào sổ — cần rà soát trùng trước khi chi thêm.
            {r.posted_refund_codes.length > 0 && ` Phiếu: ${r.posted_refund_codes.join(", ")}.`}
          </p>
        )}
      </TableCell>
    </TableRow>
  );
});

interface ReservationRowProps {
  r: ReservationDepositRow;
  index: number;
  measureRef: MeasureRef | undefined;
  canConvert: boolean;
  canSettle: boolean;
  onConvert: (r: ReservationDepositRow) => void;
  onSettle: (voucherId: string) => void;
}

/** Dòng tab "Phiếu giữ chỗ". */
const ReservationRow = memo(function ReservationRow({
  r,
  index,
  measureRef,
  canConvert,
  canSettle,
  onConvert,
  onSettle,
}: ReservationRowProps) {
  const st = RESV_STATUS[r.approval_status];
  return (
    <TableRow ref={measureRef} data-index={index}>
      <TableCell className="font-mono text-xs text-muted-foreground">
        {r.code || "-"}
      </TableCell>
      <TableCell className="max-w-[260px] truncate" title={r.name}>
        {r.name || "-"}
      </TableCell>
      <TableCell>{r.building_name || "-"}</TableCell>
      <TableCell>{r.room_name || "—"}</TableCell>
      <TableCell className="text-muted-foreground">
        {r.payer_name || "-"}
      </TableCell>
      <TableCell className="text-right">{formatCurrency(r.total_amount)}</TableCell>
      <TableCell>{r.voucher_date ? formatDate(r.voucher_date) : "-"}</TableCell>
      <TableCell>
        {r.settlement ? <div className="space-y-1"><Badge variant="secondary">{r.settlement.retainedAmount === 0 ? (r.settlement.refundState === "PAID" ? "Đã hoàn cọc" : "Chờ hoàn cọc") : r.settlement.refundAmount > 0 ? "Đã bỏ cọc một phần" : "Đã bỏ cọc"}</Badge>{r.settlement.refundRemaining > 0 && <div className="text-xs text-amber-700">Chờ hoàn {formatCurrency(r.settlement.refundRemaining)}</div>}</div> : <Badge className={st?.color || ""}>{st?.label || r.approval_status}</Badge>}
      </TableCell>
      <TableCell>
        <div className="flex flex-wrap gap-2">
        {r.settlement_status === "UNSETTLED" && canConvert &&
          r.approval_status === "APPROVED" &&
          r.room_id && r.reservation_id && (
            <Button size="sm" onClick={() => onConvert(r)}>
              Tạo HĐ
            </Button>
          )}
        {r.settlement_status === "UNSETTLED" && canSettle && r.approval_status === "APPROVED" && (
          <Button size="sm" variant="outline" onClick={() => onSettle(r.id)}>Xử lý bỏ cọc</Button>
        )}
        </div>
      </TableCell>
    </TableRow>
  );
});

/**
 * Một ô của dải KPI (bản 2a): chấm màu + nhãn in hoa + số to.
 *
 * Bốn ô nằm trên MỘT dải liền thay vì bốn thẻ rời — bốn con số này chỉ có nghĩa
 * khi đọc cạnh nhau (đang giữ ↔ cần thu ↔ còn thiếu), tách thành thẻ rời làm
 * mất đúng phép so sánh đó.
 */
function KpiCell({
  label,
  value,
  dot,
  valueClass = "",
  first = false,
}: {
  label: string;
  value: string;
  dot: string;
  valueClass?: string;
  first?: boolean;
}) {
  return (
    // `min-w-0` + `flex-1`: bốn ô chia đều chỗ còn lại và CO ĐƯỢC. Thiếu nó thì
    // số tiền đầy đủ (1.129.600.000 đ) giữ nguyên bề rộng, đẩy khối bên phải
    // xuống dòng hai và để lại một mảng trống giữa dải KPI.
    <div className={"min-w-0 flex-1 " + (first ? "pr-6" : "border-l pl-6 pr-6")}>
      <div className="flex items-center gap-1.5">
        <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
        <span className="text-[11px] font-bold uppercase tracking-[0.07em] text-muted-foreground">
          {label}
        </span>
      </div>
      <div
        className={`mt-0.5 truncate text-[21px] font-extrabold tracking-tight ${valueClass}`}
        title={value}
      >
        {value}
      </div>
    </div>
  );
}

const DepositsDesktop = () => {
  const queryClient = useQueryClient();
  const [tab, setTab] = usePersistedState("flt:deposits:tab", "overview");
  // Hai pill của bản 2a: bàn xử lý ("work") vs sổ cọc đầy đủ ("ledger" — chính
  // là bốn tab cũ, KHÔNG bỏ tab nào).
  const [view, setView] = usePersistedState<"work" | "ledger">("flt:deposits:view", "work");
  // Nợ Tâm: chỉ chủ công ty xem (cùng cờ với sổ nhận tiền); máy chủ tự kiểm lại.
  const { allowed: canSeeDebt } = useCanManageReceivingCashbooks();
  const { data: perms } = useMyPermissions();
  const canCreateDeposit = canUse(perms, "deposits", "create");
  const canConvertDeposit = canUse(perms, "deposits", "convert");
  const canReceiveDeposit = canUse(perms, "deposits", "edit");
  // Phiếu thu cọc đang Chờ thu: đúng hộp của trang Thu chi (chọn sổ, bấm Thu là tiền vào sổ).
  const { chi: moHopThu, hop: hopThu } = useHopPhieu();
  const [deadlineTarget, setDeadlineTarget] = useState<HoldDeadlineTarget | null>(null);
  const [settlementVoucherId, setSettlementVoucherId] = useState<string | null>(null);
  const canSettleDeposit = canUse(perms, "deposits", "refund") && canUse(perms, "income_expenses", "approve");

  // Bộ lọc toà nhà dùng chung cho mọi tab ([] = tất cả toà).
  const [buildingIds, setBuildingIds] = usePersistedState<string[]>("flt:deposits:buildingIds", []);

  // Tab "Phiếu giữ chỗ".
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [resvContractOpen, setResvContractOpen] = useState(false);
  const [resvPrefill, setResvPrefill] = useState<ContractPrefill | null>(null);
  const [statusFilter, setStatusFilter] = usePersistedState<string>("flt:deposits:status", "ALL");
  const [searchQuery, setSearchQuery] = usePersistedState("flt:deposits:search", "");
  const [onlyShort, setOnlyShort] = usePersistedState("flt:deposits:onlyShort", false);
  const onlyRoom = useOnlyRoom();

  const heldDepositsQuery = useHeldDeposits();
  const { data: held = [], isLoading: heldLoading } = heldDepositsQuery;
  const depositRefundsForfeitsQuery = useDepositRefundsForfeits();
  const { data: refunds = [], isLoading: refundsLoading } = depositRefundsForfeitsQuery;
  // Cọc giữ chỗ — nguồn thống nhất từ income_expenses (lọc toà server-side).
  const reservationDepositsQuery = useReservationDeposits(buildingIds);
  const { data: reservations = [], isLoading: resvLoading } = reservationDepositsQuery;

  // Tổng/KPI: RPC SQL aggregate (miễn nhiễm cap-1000) — thay client-reduce trên
  // danh sách (hụt tổng khi HĐ/phiếu > 1000). Danh sách chi tiết vẫn dùng row
  // hooks (đã phân trang) cho bảng.
  const heldDepositSummaryQuery = useHeldDepositSummary(buildingIds);
  const { data: heldAgg = [] } = heldDepositSummaryQuery;
  // Hạn phải làm hợp đồng (bảng reservation_hold_deadlines). Chưa tải xong thì
  // `holdDeadlines` rỗng ⇒ chưa phiếu nào bị xếp "quá hạn làm HĐ" — thà thiếu
  // một nhóm trong nửa giây còn hơn tô đỏ nhầm.
  const reservationHoldDeadlinesQuery = useReservationHoldDeadlines();
  const { data: holdTerms = {} } = reservationHoldDeadlinesQuery;
  const reservationDepositSummaryQuery = useReservationDepositSummary(buildingIds);
  const { data: resvSummary } = reservationDepositSummaryQuery;
  // KPI "Đã hoàn cọc" = TIỀN THẬT ĐÃ RA KHỎI KÉT (quyết định của chủ 30/07,
  // §1ter.1) ⇒ phải lấy từ server, xem khối chú thích ở `refundKpi` bên dưới.
  const refundForfeitSummaryQuery = useRefundForfeitSummary(buildingIds);
  const { data: rfSummary } = refundForfeitSummaryQuery;
  const reservationDepositSettlementSummaryQuery = useReservationDepositSettlementSummary(buildingIds);
  const { data: reservationSettlementSummary } = reservationDepositSettlementSummaryQuery;

  // Lọc theo toà nhà (client-side) cho dashboard.
  const heldFiltered = useMemo(
    () =>
      buildingIds.length === 0
        ? held
        : held.filter((r) => buildingIds.includes(r.building_id)),
    [held, buildingIds],
  );
  const refundsFiltered = useMemo(
    () =>
      buildingIds.length === 0
        ? refunds
        : refunds.filter((r) => buildingIds.includes(r.building_id)),
    [refunds, buildingIds],
  );

  const byBuilding = useMemo<BuildingDepositSummary[]>(
    () =>
      heldAgg.map((r) => ({
        building_id: r.building_id,
        building_name: r.building_name,
        contractCount: r.contractCount,
        expected: r.expected,
        held: r.held,
        shortfall: r.shortfallAll,
        fullCount: r.fullCount,
        shortCount: r.shortCount + r.firstInvoiceCount, // state !== FULL
      })),
    [heldAgg],
  );

  // Tổng cột của BẢNG tab "Hoàn / Bỏ cọc" — KHÔNG phải ô KPI "Đã hoàn cọc".
  //
  // Bảng liệt kê theo `contract_terminations`, nên nó chỉ cộng được phần phiếu
  // hoàn NỐI ĐƯỢC hồ sơ thanh lý: org thật 4.302.000đ / 2 dòng. Nhưng tiền THẬT
  // đã rời két là 28.039.100đ / 10 phiếu — 8 phiếu (23.737.100đ) không có dòng
  // thanh lý nào để mà hiện. QUYẾT ĐỊNH CỦA CHỦ 30/07 (§1ter.1): ô KPI phải nói
  // TIỀN ĐÃ RA KÉT, tức 28.039.100đ, còn phần mồ côi hiện thành DÒNG CẢNH BÁO
  // ngay dưới ô. Lấy 4.302.000đ làm KPI là khai THIẾU 23,7 triệu — đúng phương
  // án chủ đã bác. Vì vậy `refundKpi` chỉ còn dùng để đối chiếu với
  // `rfSummary.linkedTotal` (hai đường tính khác nhau phải ra cùng số) và cho
  // KPI "Đã bỏ cọc" (= tổng cột "Cọc gốc" của các dòng bỏ cọc).
  const refundKpi = useMemo(
    () => summarizeRefundForfeit(refundsFiltered),
    [refundsFiltered],
  );

  // CHỈ tin ô KPI của server khi nó ĐỐI CHIẾU ĐƯỢC: linked + orphan = total.
  // Thân hàm `get_refund_forfeit_summary` bản Slice −1 bảo đảm đẳng thức này theo
  // cấu trúc (đã kiểm trên prod: 4.302.000 + 23.737.100 = 28.039.100). Thân hàm
  // CŨ chỉ trả 4 khoá và cộng cột GENERATED (8.290.000đ / 3 lần) nên linked =
  // orphan = 0 nên đẳng thức vỡ. Nhờ vậy nếu migration chưa được apply mà bản FE
  // này đã lên, ô KPI KHÔNG nhảy sang con số thổi phồng 8.290.000đ: nó lùi về
  // tổng cột của bảng như trước. Không có dữ liệu thì cả ba đều 0 — hai đường
  // cho cùng một số, vô hại.
  const rfReconciles =
    !!rfSummary &&
    Math.round(rfSummary.linkedTotal + rfSummary.orphanTotal) ===
      Math.round(rfSummary.refundTotal);

  // Chỉ bóc tách cọc / không-phải-cọc khi hai phần cộng lại ĐÚNG bằng tổng, và
  // phần không phải cọc thật sự khác 0. Server chưa apply 20260822113000 trả
  // thiếu khoá ⇒ cả hai phần = 0 ⇒ đẳng thức vỡ (trừ khi tổng cũng 0) ⇒ dòng tự
  // ẩn. Cùng lối phòng thủ với rfReconciles: thà không hiện còn hơn hiện số sai.
  const refundSplitOk =
    rfReconciles &&
    rfSummary!.refundNonDepositTotal > 0 &&
    Math.round(rfSummary!.refundDepositTotal + rfSummary!.refundNonDepositTotal) ===
      Math.round(rfSummary!.refundTotal);

  // KPI cọc đang giữ — từ RPC aggregate (không client-reduce trên danh sách bị cap-1000).
  const kpi = useMemo(() => {
    const held_ = heldAgg.reduce((s, r) => s + r.held, 0);
    const expected = heldAgg.reduce((s, r) => s + r.expected, 0);
    const shortfall = heldAgg.reduce((s, r) => s + r.shortfallShort, 0);
    const shortCount = heldAgg.reduce((s, r) => s + r.shortCount, 0); // chỉ state SHORT
    return {
      held_,
      expected,
      shortfall,
      shortCount,
      // Tiền hoàn ĐÃ RA KÉT — gồm CẢ phiếu không nối được hồ sơ thanh lý (D2).
      refundTotal: (rfReconciles ? rfSummary!.refundTotal : refundKpi.refundTotal) + (reservationSettlementSummary?.refundPaidAmount ?? 0),
      refundCount: (rfReconciles ? rfSummary!.refundCount : refundKpi.refundCount) + (reservationSettlementSummary?.refundPaidCount ?? 0),
      forfeitTotal: refundKpi.forfeitTotal + (reservationSettlementSummary?.retainedAmount ?? 0),
      forfeitCount: refundKpi.forfeitCount + (reservationSettlementSummary?.retainedCount ?? 0),
    };
  }, [heldAgg, refundKpi, rfSummary, rfReconciles, reservationSettlementSummary]);

  // Giữ chỗ đang giữ (phiếu thu cọc mồ côi đã duyệt) — RPC aggregate.
  const openHolds=useMemo(()=>summarizeOpenHolds(reservations),[reservations]);
  const holdingAmount=openHolds.paid;

  const shortfallRows = useMemo(() => {
    const rows = heldFiltered.filter((r) => r.state !== "FULL");
    return onlyShort ? rows.filter((r) => r.state === "SHORT") : rows;
  }, [heldFiltered, onlyShort]);

  // Tab giữ chỗ — lọc theo trạng thái + search (toà đã lọc server-side).
  // useMemo: trước đây lọc lại mỗi render trên toàn bộ phiếu, kể cả khi chỉ
  // mở/đóng dialog.
  const filteredReservations = useMemo(
    () =>
      reservations.filter((r) => {
        if (statusFilter !== "ALL" && r.approval_status !== statusFilter)
          return false;
        if (!searchQuery) return true;
        const search = searchQuery.toLowerCase();
        return (
          r.code?.toLowerCase().includes(search) ||
          r.name?.toLowerCase().includes(search) ||
          r.payer_name?.toLowerCase().includes(search) ||
          r.room_name?.toLowerCase().includes(search)
        );
      }),
    [reservations, statusFilter, searchQuery],
  );

  // Ba thẻ đếm theo trạng thái ở tab giữ chỗ — một lượt duyệt thay cho ba `.filter`.
  const resvStatusCounts = useMemo(() => {
    const counts: Record<keyof typeof RESV_STATUS, number> = {
      UNAPPROVED: 0,
      APPROVED: 0,
      CANCELLED: 0,
    };
    for (const r of reservations) {
      if (r.approval_status in counts) counts[r.approval_status] += 1;
    }
    return counts;
  }, [reservations]);

  // "Tạo HĐ" từ phiếu giữ chỗ: mở form HĐ prefill phòng; KHÔNG truyền depositId
  // (phiếu cọc mồ côi tự gắn vào HĐ qua trigger trg_contract_link_orphan_deposits).
  const handleConvertReservation = useCallback((r: ReservationDepositRow) => {
    if (!r.room_id) return;
    setResvPrefill({ buildingId: r.building_id, roomId: r.room_id });
    setResvContractOpen(true);
  }, []);

  // ── Hàng đợi "Cần xử lý" (bản 2a) ──────────────────────────────────────
  // `today` lấy theo GIỜ VN, không theo giờ máy: xem `vnTodayISO`.
  const workQueue = useMemo(
    () =>
      buildDepositWorkQueue({
        today: vnTodayISO(),
        held: heldFiltered,
        flagUnlinked:true, reservations:reservations.filter(v=>!v.reservation_id),
        holdTerms,
      }),
    [heldFiltered, reservations, holdTerms],
  );
  const shownQueue = onlyRoom.id ? tasksOfRoom(workQueue, onlyRoom.id) : workQueue;
  const todoCount = useMemo(() => countTasks(workQueue)+openHolds.count, [workQueue,openHolds.count]);
  const ledgerCount = heldFiltered.length + reservations.length;

  // Callback ổn định để dòng/thẻ memo không dựng lại theo mỗi render của trang.
  const handleReceiveTask = useCallback(
    (task: DepositTask) => { if (task.voucherId) moHopThu({ id: task.voucherId }); },
    [moHopThu],
  );

  const handleEditDeadline = useCallback(
    (task: DepositTask) => {
      if (!task.voucherId || !canUse(perms, "deposits", "edit", task.buildingId)) return;
      const terms = holdTerms[task.voucherId];
      setDeadlineTarget({
        voucherId: task.voucherId,
        buildingId: task.buildingId,
        label: `P.${task.roomName} · ${task.buildingName}${task.code ? ` · ${task.code}` : ""}`,
        holdUntil: terms?.holdUntil ?? null,
        topupDueDate: terms?.topupDueDate ?? null,
        depositTarget: terms?.depositTarget ?? null,
        paidAmount: task.paidAmount,
        receivedFactStatus: task.receivedFactStatus,
      });
    },
    [holdTerms, perms],
  );

  const handleCreateContractFromTask = useCallback((task: DepositTask) => {
    if (!task.roomId) return;
    setResvPrefill({ buildingId: task.buildingId, roomId: task.roomId });
    setResvContractOpen(true);
  }, []);

  return (
    <MainLayout>
      <div className="p-6 space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h1 className="text-3xl font-bold">Quản lý Cọc</h1>
            <p className="text-muted-foreground mt-1">
              Theo dõi cọc toàn hệ thống: đủ/thiếu cọc, hoàn cọc, bỏ cọc, phiếu
              giữ chỗ
            </p>
          </div>
          <div className="flex items-end gap-3">
            {/* Bộ lọc toà nhà (1 toà hoặc tất cả) — dùng chung mọi màn */}
            <BuildingFilterSelect
              value={buildingIds}
              onChange={setBuildingIds}
              className="w-[280px]"
              aria-label="Lọc theo toà nhà"
            />
            {canCreateDeposit && (
              <Button onClick={() => setCreateDialogOpen(true)}>
                <Plus className="w-4 h-4 mr-2" />
                Tạo đặt cọc
              </Button>
            )}
          </div>
        </div>

        {/* Màn tiền: dải KPI cộng từ nhiều nguồn nên vẫn chờ đủ tám nguồn (thiếu một nguồn
            không được thành số 0); lúc chờ là khối xám dạng thẻ số (chủ chốt 02/10/2026). */}
        <QueryRegion label="cọc và kỳ hạn xử lý" queries={[heldDepositsQuery, depositRefundsForfeitsQuery, reservationDepositsQuery, heldDepositSummaryQuery, reservationHoldDeadlinesQuery, reservationDepositSummaryQuery, refundForfeitSummaryQuery, reservationDepositSettlementSummaryQuery]} skeleton="cards" rows={4}>
        {onlyRoom.bar ?? (<>
        {/* ===== DẢI KPI — luôn hiện, không nằm trong tab nào ===== */}
        <Card className="flex flex-wrap items-center gap-y-4 px-5 py-4">
          <KpiCell
            first
            label="Cọc đang giữ"
            value={formatCurrency(kpi.held_)}
            dot="bg-emerald-500"
            valueClass="text-emerald-600"
          />
          <KpiCell
            label="Cần thu theo HĐ"
            value={formatCurrency(kpi.expected)}
            dot="bg-foreground"
          />
          <KpiCell
            label={`Còn thiếu · ${kpi.shortCount} HĐ`}
            value={formatCurrency(kpi.shortfall)}
            dot="bg-orange-500"
            valueClass="text-orange-600"
          />
          <KpiCell
            label={`Giữ chỗ chờ ký · ${openHolds.ready} đợt`}
            value={formatCurrency(holdingAmount)}
            dot="bg-blue-500"
            valueClass="text-blue-600"
          />
          <div className="flex w-full shrink-0 flex-col gap-1.5 border-t pt-3 text-xs text-muted-foreground 2xl:w-[300px] 2xl:border-l 2xl:border-t-0 2xl:pl-6 2xl:pt-0">
            <span>
              Đã hoàn cọc (tiền đã ra khỏi két){" "}
              <strong className="text-foreground">{formatCurrency(kpi.refundTotal)}</strong> ·{" "}
              {kpi.refundCount} khoản
            </span>
            <span>
              Đã bỏ cọc <strong className="text-red-600">{formatCurrency(kpi.forfeitTotal)}</strong> ·{" "}
              {kpi.forfeitCount} nghiệp vụ
            </span>
            {rfReconciles && (rfSummary?.orphanCount ?? 0) > 0 && (
              <span className="inline-flex items-start gap-1.5 rounded-md bg-red-50 px-2 py-1.5 font-semibold leading-snug text-red-600">
                <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
                {rfSummary!.orphanCount} phiếu hoàn (
                {formatCurrency(rfSummary!.orphanTotal)}) chưa nối hồ sơ — rà tay
              </span>
            )}
          </div>
        </Card>
        {reservationSettlementSummary && <Card className="grid gap-3 p-4 text-sm sm:grid-cols-3"><div><span className="text-muted-foreground">Doanh thu bỏ cọc giữ chỗ</span><div className="font-bold">{formatCurrency(reservationSettlementSummary.retainedAmount)} · {reservationSettlementSummary.retainedCount} phiếu</div></div><div><span className="text-muted-foreground">Phải hoàn khách</span><div className="font-bold text-amber-700">{formatCurrency(reservationSettlementSummary.refundPendingAmount)} · {reservationSettlementSummary.refundPendingCount} khoản</div></div><div><span className="text-muted-foreground">Đã hoàn khách</span><div className="font-bold text-emerald-700">{formatCurrency(reservationSettlementSummary.refundPaidAmount)} · {reservationSettlementSummary.refundPaidCount} khoản</div></div></Card>}
        <ReservationPendingRefundList buildingIds={buildingIds} />

        {/* ===== HAI PILL: bàn xử lý ↔ sổ cọc đầy đủ ===== */}
        <div className="flex max-w-2xl gap-3">
          <button
            type="button"
            onClick={() => setView("work")}
            aria-pressed={view === "work"}
            className={
              "h-11 flex-1 rounded-xl text-sm font-bold transition " +
              (view === "work"
                ? "bg-primary text-primary-foreground shadow"
                : "bg-card text-foreground shadow-sm hover:bg-accent")
            }
          >
            Cần xử lý · {todoCount}
          </button>
          <button
            type="button"
            onClick={() => setView("ledger")}
            aria-pressed={view === "ledger"}
            className={
              "h-11 flex-1 rounded-xl text-sm font-semibold transition " +
              (view === "ledger"
                ? "bg-primary text-primary-foreground shadow"
                : "bg-card text-foreground shadow-sm hover:bg-accent")
            }
          >
            Sổ cọc đầy đủ · {ledgerCount}
          </button>
        </div>
        </>)}

        <Suspense fallback={null}>
          <RoomSaleLocksPanel roomId={onlyRoom.id ?? undefined} />
        </Suspense>

        <Suspense fallback={<LoadingState label="hồ sơ giữ chỗ" rows={2} />}>
          <RoomReservationPanel roomId={onlyRoom.id ?? undefined} buildingIds={buildingIds} rows={reservations} balances={held} onContract={canConvertDeposit?(buildingId,roomId)=>{setResvPrefill({buildingId,roomId});setResvContractOpen(true);}:undefined} onReceive={canReceiveDeposit?v=>moHopThu({id:v.id}):undefined}/>
        </Suspense>

        {/* ===== BÀN XỬ LÝ ===== */}
        {view === "work" && (!onlyRoom.id || shownQueue.length > 0) && (
          <div className="flex flex-col items-start gap-4 xl:flex-row">
            <div className="min-w-0 flex-[1.9]">
              <DepositWorkQueuePanel
                groups={shownQueue}
                isLoading={heldLoading || resvLoading}
                ledgerCount={ledgerCount}
                onOpenLedger={() => { onlyRoom.clear(); setView("ledger"); }}
                actions={{
                  onCreateContract: handleCreateContractFromTask,
                  onReceive: handleReceiveTask,
                  onEditDeadline: handleEditDeadline,
                  canEditDeadline: task => canUse(perms, "deposits", "edit", task.buildingId),
                  canCreateContract: canConvertDeposit,
                  canReceive: canReceiveDeposit,
                }}
              />
            </div>
            {!onlyRoom.id && <div className="flex w-full flex-col gap-4 xl:w-auto xl:flex-1">
              <ReservationBreakdownCard
                reservations={reservations}
                onOpenHolds={() => {
                  setView("ledger");
                  setTab("holds");
                }}
              />
              <BuildingCoverageCard rows={byBuilding} />
              <RefundReconcileCard summary={rfSummary} reconciles={rfReconciles} />
            </div>}
          </div>
        )}

        {/* ===== SỔ CỌC ĐẦY ĐỦ — nguyên bốn tab cũ ===== */}
        {view === "ledger" && (
        <Tabs value={tab === "debt" && !canSeeDebt ? "overview" : tab} onValueChange={setTab} className="space-y-4">
          <TabsList className="flex-wrap h-auto">
            <TabsTrigger value="overview">Tổng quan</TabsTrigger>
            <TabsTrigger value="rooms">Đủ / Thiếu cọc</TabsTrigger>
            <TabsTrigger value="refunds">Hoàn / Bỏ cọc</TabsTrigger>
            <TabsTrigger value="holds">Phiếu giữ chỗ</TabsTrigger>
            {canSeeDebt && <TabsTrigger value="debt">Nợ Tâm</TabsTrigger>}
          </TabsList>

          {canSeeDebt && (
            <TabsContent value="debt">
              <Suspense fallback={<LoadingState label="nợ Tâm theo toà" variant="table" rows={6} />}><DepositDebtPanel /></Suspense>
            </TabsContent>
          )}

          {/* ===== TAB 1: TỔNG QUAN ===== */}
          <TabsContent value="overview" className="space-y-4">
            {/* Ô KPI mang nhãn "Đã hoàn cọc" nhưng phiếu termination.refund CỐ Ý
                gom mọi khoản trả lại khách — hoàn tiền thừa (credit) từ lâu, và
                hoàn tiền phòng ngày không ở từ 22/08/2026. Không bóc ra thì nhãn
                nói quá về cọc. Chỉ hiện khi hai phần cộng lại ĐÚNG bằng tổng:
                server chưa apply 20260822113000 sẽ trả 0/0 và dòng này tự ẩn. */}
            {refundSplitOk && (
              <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-[13px] text-sky-900">
                Trong ô <strong>Đã hoàn cọc</strong>:{" "}
                <strong>{formatCurrency(rfSummary!.refundDepositTotal)}</strong> là
                tiền cọc,{" "}
                <strong>{formatCurrency(rfSummary!.refundNonDepositTotal)}</strong>{" "}
                <em>không phải cọc</em> (tiền thừa khách trả dư · tiền phòng ngày
                khách không ở). Phần không phải cọc{" "}
                <strong>tính vào lãi lỗ</strong>, khác tiền cọc là tiền giữ hộ.
              </div>
            )}
            {/* Dòng cảnh báo BẮT BUỘC của §1ter.1: ô KPI đếm tiền ĐÃ RA KÉT, còn
                bảng "Hoàn / Bỏ cọc" chỉ liệt kê được phiếu nối được hồ sơ thanh
                lý. Không hiện phần chênh ra đây thì ô KPI lại nói khác cái bảng
                ngay bên dưới nó. GHI NHẬN, KHÔNG tự sửa dữ liệu. */}
            {rfReconciles && (rfSummary?.orphanCount ?? 0) > 0 && (
              <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
                <span className="inline-flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    Trong đó <strong>{formatCurrency(rfSummary!.orphanTotal)}</strong>{" "}
                    ({rfSummary!.orphanCount} phiếu) đã ra khỏi két nhưng{" "}
                    <strong>KHÔNG có hồ sơ thanh lý</strong> — bảng "Hoàn / Bỏ cọc"
                    bên dưới chỉ liệt kê được{" "}
                    {formatCurrency(rfSummary!.linkedTotal)} (
                    {rfSummary!.linkedVoucherCount > 0
                      ? `${rfSummary!.linkedVoucherCount} phiếu · `
                      : ""}
                    {rfSummary!.linkedCount} hồ sơ). Ghi nhận để rà tay, hệ thống
                    KHÔNG tự sửa.
                  </span>
                </span>
              </div>
            )}

            <Card>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Toà nhà</TableHead>
                    <TableHead className="text-right">Số HĐ</TableHead>
                    <TableHead className="text-right">Cọc cần thu</TableHead>
                    <TableHead className="text-right">Đang giữ</TableHead>
                    <TableHead className="text-right">Thiếu cọc</TableHead>
                    <TableHead className="text-right">Đủ / Thiếu</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {heldLoading ? (
                    <TableRow>
                      <TableCell colSpan={6}>
                        <LoadingState label="cọc theo toà nhà" variant="table" rows={4} />
                      </TableCell>
                    </TableRow>
                  ) : byBuilding.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                        Không có hợp đồng đang hiệu lực
                      </TableCell>
                    </TableRow>
                  ) : (
                    byBuilding.map((b) => (
                      <TableRow key={b.building_id || b.building_name}>
                        <TableCell className="font-medium">{b.building_name}</TableCell>
                        <TableCell className="text-right">{b.contractCount}</TableCell>
                        <TableCell className="text-right">{formatCurrency(b.expected)}</TableCell>
                        <TableCell className="text-right text-green-700">{formatCurrency(b.held)}</TableCell>
                        <TableCell className={`text-right ${b.shortfall > 0 ? "text-orange-600 font-medium" : ""}`}>
                          {formatCurrency(b.shortfall)}
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="text-green-700">{b.fullCount}</span>
                          {" / "}
                          <span className={b.shortCount > 0 ? "text-orange-600" : ""}>{b.shortCount}</span>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </Card>
          </TabsContent>

          {/* ===== TAB 2: ĐỦ / THIẾU CỌC THEO PHÒNG ===== */}
          <TabsContent value="rooms" className="space-y-3">
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant={onlyShort ? "default" : "outline"}
                onClick={() => setOnlyShort((v) => !v)}
              >
                {onlyShort ? "Đang lọc: chỉ thiếu cọc" : "Chỉ hiện thiếu cọc"}
              </Button>
              <span className="text-sm text-muted-foreground">
                {shortfallRows.length} hợp đồng còn thiếu cọc
              </span>
            </div>
            <Card>
              <VirtualTable
                rows={heldLoading ? RONG : shortfallRows}
                header={
                  <TableRow>
                    <TableHead>Toà nhà</TableHead>
                    <TableHead>Phòng</TableHead>
                    <TableHead>Khách hàng</TableHead>
                    <TableHead className="text-right">Cần thu</TableHead>
                    <TableHead className="text-right">Đã thu</TableHead>
                    <TableHead className="text-right">Còn thiếu</TableHead>
                    <TableHead>Trạng thái</TableHead>
                    <TableHead>Hẹn bổ sung</TableHead>
                  </TableRow>
                }
                emptyRow={
                  <TableRow>
                    <TableCell colSpan={8} className={heldLoading ? undefined : "text-center py-8 text-muted-foreground"}>
                      {heldLoading ? <LoadingState label="cọc theo phòng" variant="table" rows={4} /> : "Tất cả hợp đồng đã thu đủ cọc 🎉"}
                    </TableCell>
                  </TableRow>
                }
                renderRow={(r, index, measureRef) => (
                  <ShortfallRow key={r.contract_id} r={r} index={index} measureRef={measureRef} />
                )}
              />
            </Card>
          </TabsContent>

          {/* ===== TAB 3: HOÀN / BỎ CỌC ===== */}
          <TabsContent value="refunds" className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Bỏ cọc = khách mất cọc, cọc thành doanh thu. "Tổng nợ tất toán" là
              tổng nợ khách khi thanh lý (tiền phòng + phí),{" "}
              <strong>không trừ vào cọc</strong>; nếu nợ &gt; cọc thì khách còn
              nợ thêm.{" "}
              <strong>"Đã hoàn"</strong> chỉ hiện khi tiền đã thực sự ra khỏi két
              — tức phiếu chi hoàn cọc ở trạng thái <strong>Đã chi</strong>.
              Hồ sơ thanh lý ghi số phải hoàn mà chưa có phiếu vào sổ thì hiện{" "}
              <strong>"Chưa có phiếu hoàn"</strong>, không phải tick xanh.
            </p>
            <Card>
              <VirtualTable
                rows={refundsLoading ? RONG : refundsFiltered}
                header={
                  <TableRow>
                    <TableHead>Ngày</TableHead>
                    <TableHead>Toà nhà</TableHead>
                    <TableHead>Phòng</TableHead>
                    <TableHead>Khách hàng</TableHead>
                    <TableHead>Loại</TableHead>
                    <TableHead className="text-right">Cọc gốc</TableHead>
                    <TableHead className="text-right">Tổng nợ tất toán</TableHead>
                    <TableHead className="text-right">
                      Net quyết toán (lịch sử)
                    </TableHead>
                    <TableHead>Tiền đã ra khỏi két</TableHead>
                  </TableRow>
                }
                emptyRow={
                  <TableRow>
                    <TableCell colSpan={9} className={refundsLoading ? undefined : "text-center py-8 text-muted-foreground"}>
                      {refundsLoading ? <LoadingState label="hoàn / bỏ cọc" variant="table" rows={4} /> : "Chưa có hợp đồng thanh lý nào"}
                    </TableCell>
                  </TableRow>
                }
                renderRow={(r, index, measureRef) => (
                  <RefundRow key={r.id} r={r} index={index} measureRef={measureRef} />
                )}
              />
            </Card>
          </TabsContent>

          {/* ===== TAB 4: PHIẾU GIỮ CHỖ ===== */}
          <TabsContent value="holds" className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Cọc giữ chỗ trước hợp đồng — gộp mọi nguồn (trang Phòng trống,
              Thu-chi, nút "Tạo đặt cọc"). Khi ký hợp đồng, phiếu cọc tự gắn vào
              HĐ và rời danh sách này.
            </p>

            <div className="grid grid-cols-3 gap-4">
              {(
                Object.entries(RESV_STATUS) as [
                  keyof typeof RESV_STATUS,
                  (typeof RESV_STATUS)[keyof typeof RESV_STATUS],
                ][]
              ).map(([key, config]) => {
                const count = resvStatusCounts[key];
                return (
                  <Card key={key} className="p-4">
                    <div className="space-y-2">
                      <p className="text-sm text-muted-foreground">{config.label}</p>
                      <p className="text-2xl font-bold">{count}</p>
                    </div>
                  </Card>
                );
              })}
            </div>

            <div className="flex gap-4">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground w-4 h-4" />
                <Input
                  placeholder="Tìm mã, nội dung, người nộp, phòng..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-9"
                />
              </div>
              <SearchableSelect
                value={statusFilter}
                onValueChange={setStatusFilter}
                className="w-[200px]"
                placeholder="Lọc theo trạng thái"
                options={[
                  { value: "ALL", label: "Tất cả" },
                  ...Object.entries(RESV_STATUS).map(([key, config]) => ({
                    value: key,
                    label: config.label,
                  })),
                ]}
              />
            </div>

            <Card>
              <VirtualTable
                rows={resvLoading ? RONG : filteredReservations}
                header={
                  <TableRow>
                    <TableHead>Mã</TableHead>
                    <TableHead>Nội dung</TableHead>
                    <TableHead>Toà nhà</TableHead>
                    <TableHead>Phòng</TableHead>
                    <TableHead>Người nộp</TableHead>
                    <TableHead className="text-right">Số tiền</TableHead>
                    <TableHead>Ngày</TableHead>
                    <TableHead>Trạng thái</TableHead>
                    <TableHead>Thao tác</TableHead>
                  </TableRow>
                }
                emptyRow={
                  resvLoading ? (
                    <TableRow>
                      <TableCell colSpan={9}><LoadingState label="phiếu giữ chỗ" variant="table" rows={4} /></TableCell>
                    </TableRow>
                  ) : (
                    <TableRow>
                      <TableCell colSpan={9}>
                        {reservations.length === 0 && statusFilter === "ALL" && !searchQuery ? (
                          <EmptyState
                            icon={DollarSign}
                            title="Chưa có phiếu giữ chỗ nào"
                            description="Tạo cọc giữ chỗ từ trang Phòng trống, Thu-chi, hoặc nút Tạo đặt cọc"
                            actionLabel={canCreateDeposit ? "Tạo đặt cọc" : undefined}
                            onAction={canCreateDeposit ? () => setCreateDialogOpen(true) : undefined}
                          />
                        ) : (
                          <div className="text-center py-8 text-muted-foreground">
                            Không tìm thấy phiếu giữ chỗ nào
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  )
                }
                renderRow={(r, index, measureRef) => (
                  <ReservationRow
                    key={r.id}
                    r={r}
                    index={index}
                    measureRef={measureRef}
                    canConvert={canConvertDeposit}
                    canSettle={canSettleDeposit}
                    onConvert={handleConvertReservation}
                    onSettle={setSettlementVoucherId}
                  />
                )}
              />
            </Card>
          </TabsContent>
        </Tabs>
        )}

        </QueryRegion>
        {/* Dialogs */}
        <CreateDepositDialog open={createDialogOpen} onOpenChange={setCreateDialogOpen} />
        {hopThu}
        <ReservationSettlementDialog voucherId={settlementVoucherId} open={!!settlementVoucherId} onOpenChange={(next) => !next && setSettlementVoucherId(null)} />
        <HoldDeadlineDialog
          target={deadlineTarget && canUse(perms, "deposits", "edit", deadlineTarget.buildingId) ? deadlineTarget : null}
          onOpenChange={(open) => !open && setDeadlineTarget(null)}
        />
        {resvPrefill && (
          <ContractFormDialog
            open={resvContractOpen}
            onOpenChange={setResvContractOpen}
            prefill={resvPrefill}
            onCreated={() =>
              queryClient.invalidateQueries({ queryKey: ["reservation-deposits"] })
            }
          />
        )}
      </div>
    </MainLayout>
  );
};

export default DepositsDesktop;
