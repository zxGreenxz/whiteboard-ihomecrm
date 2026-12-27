import { compactAmount as compact } from "@/lib/amountDisplay";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { LoadingState, SkeletonBar } from "@/components/loading/LoadingState";
import { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Plus, Search, ChevronDown, X, BarChart3 } from "lucide-react";
import "@/styles/mobileApp.css";
import "@/styles/financeMobile.css";
import { useInvoices } from "@/hooks/useInvoices";
import { useBuildings } from "@/hooks/useBuildings";
import { useRooms } from "@/hooks/useRooms";
import { useRoomIdsByCode } from "@/hooks/useRoomIdsByCode";
import { isRoomCodeQuery, resolveSearch } from "@/lib/roomCodeSearch";
import { invoiceStatisticsScope } from "@/lib/invoiceReadArgs";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionPages";
import { usePagination } from "@/hooks/usePagination";
import { usePersistedState } from "@/hooks/usePersistedState";
import { useOpenedOnce } from "@/lib/openedWith";
import { MOBILE_FIRST_PAGE_SIZE } from "@/lib/listPageSizes";
import { uniqueRoomNames } from "@/lib/roomSort";
import type {
  InvoiceFilters,
  InvoiceStatus,
  InvoiceWithRelations,
} from "@/types/invoice";
import type { BuildingWithRelations } from "@/types/building";
import type { RoomWithRelations } from "@/types/room";
import InvoiceStatsSummary, { type StatMethodKey } from "@/components/invoices/InvoiceStatsSummary";
import GenerateInvoiceDialog from "@/components/invoices/GenerateInvoiceDialog";
import ChangeBreakdownDialog from "@/components/invoices/ChangeBreakdownDialog";
import DepositBreakdownDialog from "@/components/invoices/DepositBreakdownDialog";
import InvoiceRoundingReportButton from "@/components/invoices/InvoiceRoundingReportButton";
import { InvoiceLossReportButton } from "@/components/invoices/InvoiceLoss";
import { useInvoiceLosses } from "@/hooks/useInvoiceLosses";

const fmtBillingMonth = (m: string | null | undefined) => {
  if (!m) return null;
  const [y, mo] = m.split("-");
  if (!y || !mo) return m;
  return `${parseInt(mo, 10)}/${y}`;
};

const STATUS: Record<
  InvoiceStatus,
  { label: string; c: string; bg: string; line: string }
> = {
  PAID: { label: "Đã thu", c: "#1f9d57", bg: "#e6f5ec", line: "#bfe6cd" },
  PARTIAL_PAID: { label: "Trả 1 phần", c: "#2563eb", bg: "#e7eefc", line: "#c9dafa" },
  OVERDUE: { label: "Quá hạn", c: "#d6453f", bg: "#fcebe9", line: "#f2c8c4" },
  APPROVED: { label: "Đã duyệt", c: "#0ea5e9", bg: "#e0f2fe", line: "#bae6fd" },
  DRAFT: { label: "Nháp", c: "#8a8377", bg: "#efece6", line: "#ddd8cd" },
  CANCELLED: { label: "Đã huỷ", c: "#8a8377", bg: "#efece6", line: "#ddd8cd" },
};

const STAT_TABS: { id: "all" | InvoiceStatus; label: string }[] = [
  { id: "all", label: "Tất cả" },
  { id: "PAID", label: "Đã thu" },
  { id: "PARTIAL_PAID", label: "Trả 1 phần" },
  { id: "OVERDUE", label: "Quá hạn" },
  { id: "DRAFT", label: "Nháp" },
];

/**
 * Hoá đơn — màn hình app full-screen trên mobile (web-app). Dựng theo handoff
 * Claude Design (ui_kits/mobile-app: InvoicesScreen) nối DỮ LIỆU THẬT (useInvoices
 * + lọc toà/phòng/trạng thái/tìm kiếm như desktop). Chạm hàng → /invoices/:id
 * (mở chi tiết mobile). Chạm tiêu đề → báo cáo (InvoiceStatsSummary). Nút ← về
 * trang chủ. Scope .cm-stage/.cm-app, ngoài MainLayout.
 */
export default function InvoicesMobilePage() {
  const navigate = useNavigate();

  const [search, setSearch] = usePersistedState("flt:invoices-mb:search", "");
  const [debounced, setDebounced] = useState("");
  const [buildingId, setBuildingId] = usePersistedState("flt:invoices-mb:buildingId", "");
  const [roomName, setRoomName] = usePersistedState("flt:invoices-mb:roomName", "all");
  const [stat, setStat] = usePersistedState<"all" | InvoiceStatus>("flt:invoices-mb:stat", "all");
  // Trang đầu 15 (khớp MOBILE_FIRST_PAGE_SIZE prefetch từ màn chính — lệch là
  // trật cache key); "Tải thêm" vẫn nới +30.
  const [pageSize, setPageSize] = useState(MOBILE_FIRST_PAGE_SIZE);
  // Bảng chính mở trang này từ một phòng chưa có hoá đơn thì mở luôn hộp lập, chọn sẵn phòng và tháng.
  const start = useOpenedOnce("flt:invoices:new");
  const [createOpen, setCreateOpen] = useState(start !== null);
  const [reportOpen, setReportOpen] = useState(false);
  const [methodFilter, setMethodFilter] = usePersistedState<StatMethodKey | null>("flt:invoices-mb:method", null);
  const [changeOpen, setChangeOpen] = useState(false);
  const [depositOpen, setDepositOpen] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);

  const { data: buildingsData } = useBuildings();
  const buildings = useMemo(
    () =>
      (Array.isArray(buildingsData) ? buildingsData : []) as unknown as BuildingWithRelations[],
    [buildingsData],
  );
  const { data: roomsData } = useRooms();
  const roomOpts = useMemo(() => {
    const all = (Array.isArray(roomsData) ? roomsData : []) as RoomWithRelations[];
    return uniqueRoomNames(
      buildingId ? all.filter((r) => r.building_id === buildingId) : all,
    );
  }, [roomsData, buildingId]);

  // room_ids: mọi phòng cùng tên (gộp toà) — khớp cơ chế lọc theo TÊN phòng.
  const roomIds = useMemo(() => {
    if (roomName === "all") return undefined;
    const all = (Array.isArray(roomsData) ? roomsData : []) as RoomWithRelations[];
    return all
      .filter(
        (r) =>
          r.name === roomName && (!buildingId || r.building_id === buildingId),
      )
      .map((r) => r.id);
  }, [roomsData, roomName, buildingId]);

  // Tìm kiếm: ưu tiên MÃ PHÒNG → nếu không có phòng nào mới tìm theo số tiền /
  // số HĐ / tên khách. (debounced đã .trim() ở effect trên.)
  const roomCode = isRoomCodeQuery(debounced) ? debounced : null;
  const roomLookup = useRoomIdsByCode(
    roomCode,
    buildingId ? [buildingId] : undefined,
  );
  const resolvedSearch = resolveSearch(debounced, roomLookup.data);
  const effectiveRoomIds = resolvedSearch.roomIds ?? roomIds;

  const filters: InvoiceFilters = {
    building_id: buildingId || undefined,
    room_ids:
      effectiveRoomIds && effectiveRoomIds.length ? effectiveRoomIds : undefined,
    status: stat === "all" ? undefined : stat,
    payment_method: methodFilter ?? undefined,
    amount_target: resolvedSearch.amountTarget ?? undefined,
    search: resolvedSearch.text,
  };

  const { statsFilters, searchExcluded } = invoiceStatisticsScope(filters);

  const invoicesQuery = useInvoices(filters, {
    page: 1,
    pageSize,
  });
  const { data: result, isLoading } = invoicesQuery;
  const rows = (result?.data ?? []) as InvoiceWithRelations[];
  const totalCount = result?.count ?? 0;

  const { data: perms } = useMyPermissions();
  const canCreate = canUse(perms, "invoices", "create");
  const losses = useInvoiceLosses();

  return (
    <div className="cm-stage">
      <div className="cm-app">
        <div className="route route-anim">
          <div className="mtop">
            <button
              className="mback"
              onClick={() => navigate("/")}
              aria-label="Về trang chủ"
            >
              <ArrowLeft />
            </button>
            <div className="mtitle">
              <button className="mtitle-btn" onClick={() => setReportOpen(true)}>
                <h1>
                  Hoá đơn
                  <ChevronDown size={17} />
                </h1>
              </button>
              <p>{isLoading ? <SkeletonBar className="inline-block h-3 align-middle" style={{ width: "5rem" }} /> : <>{totalCount} hoá đơn</>}</p>
            </div>
            {canCreate && (
              <div className="mtop-act">
                <button className="mtop-btn" onClick={() => setCreateOpen(true)}>
                  <Plus />
                  Tạo
                </button>
              </div>
            )}
          </div>

          <div className="mbody">
            <div className="mb-3 flex flex-wrap gap-2">
              <InvoiceLossReportButton />
              <InvoiceRoundingReportButton buildingId={buildingId} />
            </div>
            <div className="lfilter">
              {STAT_TABS.map((t) => (
                <button
                  key={t.id}
                  className={"lchip" + (stat === t.id ? " on" : "")}
                  onClick={() => setStat(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="cm-filterbar">
              <select
                className="cm-select"
                value={buildingId}
                onChange={(e) => {
                  setBuildingId(e.target.value);
                  setRoomName("all");
                }}
                aria-label="Toà nhà"
              >
                <option value="">Tất cả toà</option>
                {buildings.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
              <select
                className="cm-select"
                value={roomName}
                onChange={(e) => setRoomName(e.target.value)}
                aria-label="Phòng"
              >
                <option value="all">Tất cả phòng</option>
                {roomOpts.map((rn) => (
                  <option key={rn} value={rn}>
                    {rn}
                  </option>
                ))}
              </select>
            </div>

            {/* Cùng control id với ô tìm của desktop (InvoiceListToolbar) — cùng
                ngữ nghĩa, hai biến thể không mount cùng lúc. Hai control desktop
                còn lại (`invoice.month-filter`, `invoice.status-filter`) KHÔNG có
                bản mobile tương đương: màn này không có bộ chọn tháng, còn hàng
                chip lọc là trạng thái THANH TOÁN (PAID/OVERDUE…) chứ không phải
                trạng thái duyệt/huỷ của desktop. Gán bừa sẽ khiến mô hình gửi
                giá trị không tồn tại — nên để trống và ghi nhận. */}
            <div className="cm-search">
              <Search />
              <input
                data-ai-safe="invoices.list.invoice.search"
                placeholder="Tìm mã phòng, số HĐ, tên khách, số tiền…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            <QueryRegion label="danh sách hóa đơn" queries={[invoicesQuery]} skeleton="list">
            {isLoading || resolvedSearch.pending ? (
              <LoadingState label="hoá đơn" variant="list" />
            ) : rows.length === 0 ? (
              <div className="stub">
                <p>Không có hoá đơn nào phù hợp bộ lọc.</p>
              </div>
            ) : (
              <div className="rowlist">
                {rows.map((inv) => {
                  const loss = losses.data?.latest.get(inv.id);
                  const remaining = (inv.total_amount || 0) - (inv.paid_amount || 0);
                  const status = inv.status === "OVERDUE" && remaining <= 0 && loss?.status !== 'APPROVED' ? "APPROVED" : inv.status;
                  const s = STATUS[status] ?? STATUS.DRAFT;
                  const cancelled = inv.status === "CANCELLED";
                  const bld = inv.building?.name?.trim();
                  const room = inv.room?.name?.trim();
                  const apt =
                    bld && room ? `${bld} - ${room}` : room || bld || "—";
                  const billing = fmtBillingMonth(inv.billing_month);
                  return (
                    <div
                      className={"lrow" + (cancelled ? " off" : "")}
                      key={inv.id}
                      onClick={() => navigate(`/invoices/${inv.id}`)}
                    >
                      <span className="lrow-bar" style={{ background: s.c }} />
                      <div className="lrow-body">
                        <div className="lrow-l1">
                          <span className="lrow-name">{apt}</span>
                          {status !== "APPROVED" && (
                            <span
                              className="pill"
                              style={{ color: s.c, background: s.bg, borderColor: s.line }}
                            >
                              <span className="bd" style={{ background: s.c }} />
                              {loss?.status === 'APPROVED' ? 'Không thu hồi được' : s.label}
                            </span>
                          )}
                        </div>
                        <div className="lrow-sub">
                          {loss?.status === 'PENDING' && 'Nợ chờ chủ duyệt · '}
                          {billing ? `Kỳ ${billing}` : "—"}
                          {inv.invoice_number ? ` · ${inv.invoice_number}` : ""}
                          {` · Đã thu ${compact(inv.paid_amount || 0)}`}
                        </div>
                      </div>
                      <div className="lrow-r">
                        <span className="lrow-amt">
                          {compact(inv.total_amount || 0)}
                          <small>₫</small>
                        </span>
                      </div>
                    </div>
                  );
                })}
                {totalCount > rows.length && (
                  <button
                    className="loadmore"
                    onClick={() => setPageSize((s) => s + 30)}
                  >
                    Tải thêm ({totalCount - rows.length})
                  </button>
                )}
              </div>
            )}
          </QueryRegion>
          </div>

          {/* Báo cáo hoá đơn — bottom sheet (dùng lại thống kê thật) */}
          {reportOpen && (
            <div className="sheet-ov" onClick={() => setReportOpen(false)}>
              <div className="sheet" onClick={(e) => e.stopPropagation()}>
                <div className="sheet-grab" />
                <div className="cmenu-hd">
                  <span className="cmenu-hd-t" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    <BarChart3 size={16} style={{ color: "var(--brand-600)" }} />
                    Báo cáo hoá đơn
                  </span>
                  <button
                    className="sheet-x"
                    style={{ marginLeft: "auto" }}
                    onClick={() => setReportOpen(false)}
                    aria-label="Đóng"
                  >
                    <X size={18} />
                  </button>
                </div>
                <div style={{ margin: "0 -18px" }}>
                  <InvoiceStatsSummary
                    roomLookup={roomCode ? roomLookup : undefined}
                    filters={statsFilters}
                    searchExcluded={searchExcluded}
                    activeMethod={methodFilter}
                    onMethodClick={(m) => {
                      setMethodFilter((prev) => (prev === m ? null : m));
                      setReportOpen(false);
                    }}
                    onShowChange={() => {
                      setReportOpen(false);
                      setChangeOpen(true);
                    }}
                    onShowDeposit={() => {
                      setReportOpen(false);
                      setDepositOpen(true);
                    }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <GenerateInvoiceDialog start={start} open={createOpen && canCreate} onOpenChange={setCreateOpen} />
      <ChangeBreakdownDialog open={changeOpen} onOpenChange={setChangeOpen} filters={statsFilters} />
      <DepositBreakdownDialog open={depositOpen} onOpenChange={setDepositOpen} filters={statsFilters} />
    </div>
  );
}
