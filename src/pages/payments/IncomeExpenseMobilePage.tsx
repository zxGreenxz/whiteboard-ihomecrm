import { BankBadge, LedgerSetup, LedgerTab } from "@/components/bank-reconcile/LedgerSlot";
import { useLedgerControls, useVoucherLabels } from "@/lib/bank-reconcile/useLedger";
import { useLedgerRoute } from "@/lib/bank-reconcile/useLedgerRoute";
import { compactAmount as compact } from "@/lib/amountDisplay";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { LoadingState } from "@/components/loading/LoadingState";
import { useIncomeExpenseDetail } from "@/hooks/income-expenses/detailRead";
import { useState, useEffect, useMemo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Plus,
  Search,
  Filter,
  TrendingUp,
  Wallet,
  Coins,
  FileText,
  ArrowLeftRight,
  Layers,
  Zap,
  Share2,
  History,
  X,
  Check,
  Banknote,
} from "lucide-react";
import "@/styles/mobileApp.css";
import "@/styles/financeMobile.css";
import {
  useIncomeExpenses,
  useIncomeExpenseStats,
  useIncomeExpenseUnposted,
  useIncomeExpenseBatches,
  EMPTY_INCOME_EXPENSE_FILTERS,
  type IncomeExpenseWithRelations,
  type IncomeExpenseFilters,
} from "@/hooks/useIncomeExpenses";
import { useRevisionCounts } from "@/hooks/income-expenses/revisions";
import { useVoucherDisplayNames } from "@/hooks/useVoucherDisplayNames";
import { usePagination } from "@/hooks/usePagination";
import { MOBILE_FIRST_PAGE_SIZE } from "@/lib/listPageSizes";
import { useRoomIdsByCode } from "@/hooks/useRoomIdsByCode";
import { isRoomCodeQuery, resolveSearch } from "@/lib/roomCodeSearch";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionPages";
import IncomeExpenseFilterPanel from "@/components/income-expenses/IncomeExpenseFilterPanel";
import IncomeExpenseFilterChips from "@/components/income-expenses/IncomeExpenseFilterChips";
import { laPhieuNoiBo } from "@/lib/voucherSources";
import { clearHint, pendingHint, statCardsForFilters, type StatCardValue } from "@/lib/incomeExpenseStatCards";
import { CHON_TRANG_THAI, chuKhongKhop, locTheoTrangThai, suaBoLoc, trangThaiDangLoc } from "@/lib/thuChi/boLoc";
import { trangThaiPhieu } from "@/lib/thuChi/hopDong";
import { ngayMotDong } from "@/lib/thuChi/ngayPhieu";
import { nguoiNhanPhieu } from "@/lib/thuChi/tenNguoi";
import { VoucherStatusTag } from "@/components/income-expenses/VoucherStatusBadge";
import { VoucherWarningMark } from "@/components/income-expenses/VoucherWarnings";
import IncomeExpenseDetailMobile from "@/components/income-expenses/IncomeExpenseDetailMobile";
import { loadInBackground } from "@/lib/chunkReload";
import { deferDialog } from "@/lib/deferDialog";
import IncomeExpenseBatchListMobile from "@/components/income-expenses/IncomeExpenseBatchListMobile";
import IncomeExpenseBatchDetailMobile from "@/components/income-expenses/IncomeExpenseBatchDetailMobile";
import PayViaBankAppSheet from "@/components/income-expenses/PayViaBankAppSheet";
import { usePersistedState } from "@/hooks/usePersistedState";
import { useVoucherFilters } from "@/hooks/income-expenses/useVoucherFilters";
// Thao tác trên phiếu + hộp xác nhận: một bộ dùng chung với trang máy tính và Báo cáo lợi nhuận.
import { useVoucherActions } from "@/hooks/income-expenses/useVoucherActions";
import VoucherActionDialogs from "@/components/income-expenses/VoucherActionDialogs";
import { MaterialReceiptSlot } from "@/components/materials/flow/MaterialFlowSlots";

// Ba hộp lập phiếu chỉ gắn từ lần mở đầu, như trang máy tính: lúc đóng chúng từng kéo hai danh sách phòng của mọi toà.
const IncomeExpenseForm = deferDialog(() => import("@/components/income-expenses/IncomeExpenseForm"));
const IncomeExpenseQuickCreateDialog = deferDialog(() => import("@/components/income-expenses/IncomeExpenseQuickCreateDialog"));
const ChuyenTienDialog = deferDialog(() => import("@/components/cashbooks/ChuyenTienDialog"));
const IncomeExpenseBatchForm = deferDialog(() => import("@/components/income-expenses/IncomeExpenseBatchForm"));
/** Mở bảng chọn loại phiếu là sắp cần một trong ba hộp: tải mã luôn lúc người dùng còn đang chọn. Đợi cả ba xong mới hết lượt
 * nền (allSettled): dừng ở mảnh hỏng đầu tiên thì mảnh hỏng thứ hai bị coi là hỏng thật và kéo cả trang tải lại. */
const preloadCreateDialogs = () => void loadInBackground(() => Promise.allSettled([
  import("@/components/income-expenses/IncomeExpenseForm"),
  import("@/components/income-expenses/IncomeExpenseQuickCreateDialog"),
  import("@/components/income-expenses/IncomeExpenseBatchForm"),
]));

const EMPTY_FILTERS: IncomeExpenseFilters = EMPTY_INCOME_EXPENSE_FILTERS;

function countActiveFilters(f: IncomeExpenseFilters): number {
  return [
    f.type,
    (f.building_ids?.length ?? 0) > 0 || undefined,
    f.account_id,
    f.cash_book_id,
    f.income_type_id,
    f.expense_type_id,
    f.type_category,
    f.approval_status && f.approval_status !== "ALL_ACTIVE" ? true : undefined,
    f.start_date || f.end_date || undefined,
    f.period_start_month || f.period_end_month || undefined,
    f.verified_status,
    f.creator_id,
    f.source_group,
    f.room_id || (f.room_ids?.length ?? 0) > 0 || undefined,
  ].filter(Boolean).length;
}

/**
 * Thu chi — màn hình app full-screen trên mobile (web-app). Dựng theo handoff
 * Claude Design (ui_kits/mobile-app: CashbookScreen) nhưng nối DỮ LIỆU THẬT:
 * useIncomeExpenses + useIncomeExpenseStats + bộ lọc/đợt như desktop; chi tiết
 * phiếu mở bottom-sheet warm-neutral (IncomeExpenseDetailMobile). Nút ← về trang
 * chủ. Scope .cm-stage/.cm-app, ngoài MainLayout.
 */
export default function IncomeExpenseMobilePage() {
  const navigate = useNavigate();

  const [search, setSearch] = usePersistedState("flt:income-expense-mb:search", "");
  const [debounced, setDebounced] = useState(() => search);
  // Trang đầu 15 (khớp MOBILE_FIRST_PAGE_SIZE prefetch từ màn chính — lệch là
  // trật cache key); "Tải thêm" vẫn nới +50.
  const pagination = usePagination(MOBILE_FIRST_PAGE_SIZE);
  // Giữ qua F5; đường dẫn mở sẵn bộ lọc (Sổ quỹ, thông báo) vẫn thắng. Cùng một hook với trang máy tính.
  const [filters, setFilters] = useVoucherFilters("flt:income-expense-mb:filters", pagination.setPage);
  const { access, ownerScope } = useLedgerControls();
  const { section, setSection } = useLedgerRoute();
  const inLedger = section !== null && !!access;
  const [viewMode, setViewMode] = usePersistedState<"individual" | "batch">("flt:income-expense-mb:viewMode", "individual");
  const [filterOpen, setFilterOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  const [detailVoucherId, setDetailVoucherId] = useState<string | null>(null);
  // Dòng danh sách vừa bấm: hiện NGAY làm bản xem trước (nút khoá tới khi bản đọc
  // mới về — chủ chốt 30/09/2026), và cho biết tổ chức để đọc song song. Không thay kiểm quyền.
  const [detailPreview, setDetailPreview] = useState<IncomeExpenseWithRelations | null>(null);
  const detailOrgHint = detailPreview?.organization_id ?? null;
  const setDetailVoucher = useCallback((value: IncomeExpenseWithRelations | null) => {
    setDetailVoucherId(value?.id ?? null);
    setDetailPreview(value);
  }, []);
  const selectedDetail = useIncomeExpenseDetail(detailVoucherId, true, detailOrgHint);
  // 'idle' = không đang đọc và không tạm dừng vì mất mạng (lúc đó dữ liệu có thể đã cũ).
  const detailVoucher = selectedDetail.isSuccess && selectedDetail.fetchStatus === "idle" ? selectedDetail.data ?? null : null;
  const [shareVoucher, setShareVoucher] =
    useState<IncomeExpenseWithRelations | null>(null);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isQuickOpen, setIsQuickOpen] = useState(false);
  const [isBatchFormOpen, setIsBatchFormOpen] = useState(false);
  const [isTransferOpen, setIsTransferOpen] = useState(false);
  const [formType, setFormType] = useState<"INCOME" | "EXPENSE">("INCOME");
  const [detailBatchId, setDetailBatchId] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 350);
    return () => clearTimeout(t);
  }, [search]);

  const buildingIds = filters.building_ids ?? [];
  const trimmedSearch = debounced.trim();
  const roomCode = isRoomCodeQuery(trimmedSearch) ? trimmedSearch : null;
  const { data: roomLookup } = useRoomIdsByCode(
    roomCode,
    buildingIds.length ? buildingIds : undefined,
  );
  const parsed = resolveSearch(debounced, roomLookup);
  const effectiveFilters: IncomeExpenseFilters = {
    ...filters,
    building_ids: buildingIds.length ? buildingIds : undefined,
    building_id: buildingIds.length === 1 ? buildingIds[0] : null,
    amount_target: parsed.amountTarget,
    room_ids: parsed.roomIds ?? filters.room_ids,
  };

  // Hai danh sách dùng chung bộ lọc. Chỉ đọc danh sách đang xem.
  const listQuery = useIncomeExpenses(
    effectiveFilters,
    { page: pagination.page, pageSize: pagination.pageSize },
    parsed.text,
    { enabled: viewMode === "individual", keepPreviousData: true, inlineErrors: true },
  );
  const { data: listResult, isLoading } = listQuery;
  const batchQuery = useIncomeExpenseBatches(
      effectiveFilters,
      { page: pagination.page, pageSize: pagination.pageSize },
      parsed.text,
      // Chỉ fetch Phiếu tổng khi đang xem tab đó (đồng bộ với bản desktop).
      { enabled: viewMode === "batch", inlineErrors: true },
    );
  const { data: batchResult, isLoading: isBatchLoading } = batchQuery;
  const statsQuery = useIncomeExpenseStats(effectiveFilters, { keepPreviousData: true, inlineErrors: true });
  const { data: stats, isLoading: isStatsLoading } = statsQuery;

  const activeListQuery = viewMode === "individual" ? listQuery : batchQuery;
  // Không cho mở phiếu hay gửi QR từ bộ lọc cũ trong lúc chờ danh sách mới.
  const waitingForList = activeListQuery.isPlaceholderData || search !== debounced || parsed.pending;
  const khongKhop = chuKhongKhop(filters, debounced);
  const listVouchers = viewMode === "individual" && !listQuery.isPlaceholderData ? listResult?.data : undefined;
  const vouchers = useMemo(() => listVouchers ?? [], [listVouchers]);
  // Dấu "Đã sửa N lần": câu riêng, không làm chậm câu đọc danh sách.
  const { data: revisionCounts } = useRevisionCounts(vouchers.map((x) => x.id));
  // Tên hiển thị (chủ chốt 23/10/2026): thẻ đã có dòng "toà - phòng" nên không chèn phòng vào tên.
  const displayNameOf = useVoucherDisplayNames(vouchers, { includeRoom: false });
  // Khi bấm Xem thêm, duy trì các lô nhãn đã đọc trong lúc chờ trang nối dài.
  // Không dùng lại bản xem trước để vẽ dòng hoặc nhận thao tác.
  const [appending, setAppending] = useState(false);
  useEffect(() => {
    if (!listQuery.isPlaceholderData) setAppending(false);
  }, [listQuery.isPlaceholderData]);
  const keepLabels = appending && listQuery.isPlaceholderData && viewMode === "individual"
    && search === debounced && !parsed.pending;
  const labels = useVoucherLabels(inLedger || (waitingForList && !keepLabels) ? null : access,
    keepLabels ? listResult?.data ?? [] : vouchers, true);
  const openBankVoucher = (id: string) => {
    setDetailPreview(null);
    setDetailVoucherId(id);
  };
  const totalCount = listResult?.totalCount ?? 0;
  const batches = batchResult?.data ?? [];
  const batchTotalCount = batchResult?.totalCount ?? 0;
  const detailBatch =
    detailBatchId !== null
      ? batches.find((b) => b.id === detailBatchId) ?? null
      : null;

  const { data: unposted } = useIncomeExpenseUnposted(effectiveFilters);
  const trangThai = trangThaiDangLoc(filters);
  const cards = statCardsForFilters(filters, stats, unposted);
  const positive = cards.difference.value >= 0;
  /** Số trong ngoặc: gồm cả phiếu chưa chi. Hết phiếu chờ ở thẻ này thì thay số bằng ✓. */
  const renderPendingSub = (card: StatCardValue, className: string, label: string) => {
    if (isStatsLoading || !cards.showPending) return null;
    if (card.hasPending) {
      return <span className={className} title={pendingHint(label)}>({compact(card.withPending)})</span>;
    }
    return (
      <span className={className} style={{ color: "#10b981" }} title={clearHint(label)}>
        <Check aria-hidden="true" />
        <span className="sr-only">{clearHint(label)}</span>
      </span>
    );
  };

  const { data: perms } = useMyPermissions();
  const canCreate = canUse(perms, "income_expenses", "create");

  // Mọi thao tác trên phiếu (chi, hoàn tác, huỷ, khôi phục…) + hộp xác nhận: một bộ dùng chung với trang máy tính và Báo cáo
  // lợi nhuận. Phiếu đang mở chi tiết cũng được hỏi trước các nút dù không nằm trong trang danh sách.
  const actionVouchers = useMemo(() => {
    const list = listVouchers ?? [];
    return detailVoucher && !list.some((x) => x.id === detailVoucher.id) ? [...list, detailVoucher] : list;
  }, [listVouchers, detailVoucher]);
  const actions = useVoucherActions({ vouchers: actionVouchers });

  const activeCount = useMemo(() => countActiveFilters(filters), [filters]);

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
              <h1>Thu chi</h1>
              <p className={canCreate ? "max-[419px]:hidden" : undefined}>Tài chính → Thu chi</p>
            </div>
            <div className="mtop-act">
              <button type="button" className="mtop-btn ghost" aria-label="Chuyển tiền nội bộ" onClick={() => setIsTransferOpen(true)}>
                <ArrowLeftRight className="max-[369px]:hidden" />
                <span>Chuyển<span className="max-[359px]:hidden"> tiền</span></span>
              </button>
              {canCreate && (
                <button className="mtop-btn" onClick={() => { preloadCreateDialogs(); setCreateOpen(true); }}>
                  <Plus />
                  Phiếu
                </button>
              )}
            </div>
          </div>

          <div className="mbody">
            {!inLedger && <>
            {/* Tìm kiếm + nút lọc */}
            <div className="tksearch">
              <div className="tksearch-in">
                <Search />
                <input
                  placeholder="Theo mã phòng, mã phiếu, tên, số tiền…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <button
                className={"tkfbtn" + (activeCount ? " act" : "")}
                onClick={() => setFilterOpen(true)}
                aria-label="Lọc dữ liệu"
              >
                <Filter size={17} />
                {activeCount ? <span className="fbadge">{activeCount}</span> : null}
              </button>
            </div>

            {/* Chỉ số tổng thu / tổng chi / chênh lệch */}
            <QueryRegion label="thống kê thu chi" queries={[statsQuery]} skeleton="cards" rows={2}>
            <div className="iestats">
              <div className="iestat">
                <span className="iestat-l">
                  <TrendingUp style={{ color: "#10b981" }} />
                  TỔNG THU
                </span>
                <span className="iestat-v" style={{ color: "#10b981" }}>
                  {isStatsLoading ? "…" : compact(cards.income.value)}
                </span>
                {renderPendingSub(cards.income, "iestat-sub", "Tổng thu")}
              </div>
              <div className="iestat">
                <span className="iestat-l">
                  <Wallet style={{ color: "#ef4444" }} />
                  TỔNG CHI
                </span>
                <span className="iestat-v" style={{ color: "#ef4444" }}>
                  {isStatsLoading ? "…" : compact(cards.expense.value)}
                </span>
                {renderPendingSub(cards.expense, "iestat-sub", "Tổng chi")}
              </div>
              <div className={"iediff" + (positive ? " pos" : " neg")}>
                <span className="iediff-l">
                  <Coins />
                  THU − CHI
                </span>
                <span
                  className="iediff-v"
                  style={{ color: positive ? "#10b981" : "#ef4444" }}
                >
                  {positive ? "+" : ""}
                  {isStatsLoading ? "…" : compact(cards.difference.value)}
                </span>
                {renderPendingSub(cards.difference, "iediff-sub", "Thu − chi")}
              </div>
            </div>

            </QueryRegion>
            <div className="ieseg ieseg-scroll" style={{ marginTop: 8 }}>
              {CHON_TRANG_THAI.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={trangThai === value}
                  className={"ieseg-b" + (trangThai === value ? " on" : "")}
                  onClick={() => setFilters(suaBoLoc(filters, locTheoTrangThai(value)))}
                >
                  {label}
                  {value === "CHUA_CHI" && unposted?.chuaChi.count ? ` (${unposted.chuaChi.count})` : ""}
                </button>
              ))}
            </div>

            {/* Chip bộ lọc đang áp dụng */}
            <IncomeExpenseFilterChips
              filters={filters}
              emptyFilters={EMPTY_FILTERS}
              onChange={setFilters}
            />

            </>}
            {/* Phiếu lẻ / Phiếu tổng */}
            <div className="ieseg">
              <button
                className={"ieseg-b" + (!inLedger && viewMode === "individual" ? " on" : "")}
                onClick={() => {
                  setSection(null);
                  setViewMode("individual");
                  setDebounced(search);
                  pagination.setPage(1);
                }}
              >
                Phiếu lẻ
              </button>
              <button
                className={"ieseg-b" + (!inLedger && viewMode === "batch" ? " on" : "")}
                onClick={() => {
                  setSection(null);
                  setViewMode("batch");
                  setDebounced(search);
                  pagination.setPage(1);
                }}
              >
                Phiếu tổng
              </button>
              {access && <button type="button" className={'ieseg-b' + (inLedger ? ' on' : '')}
                aria-pressed={inLedger} onClick={() => setSection(section ?? "phieu-thu")}>Đối soát</button>}
            </div>

            <LedgerSetup owner={ownerScope} enabled={!!access} />
            {inLedger ? <LedgerTab access={access} open={openBankVoucher} /> :
            <QueryRegion label="danh sách phiếu thu chi" queries={[activeListQuery]} skeleton="list">
        {waitingForList ? (
          <LoadingState label="danh sách phiếu thu chi" variant="list" onRetry={() => void activeListQuery.refetch()} />
        ) : viewMode === "individual" ? (
              isLoading ? (
                <LoadingState label="phiếu" variant="list" />
              ) : vouchers.length === 0 ? (
                <div className="stub">
                  {khongKhop ? (
                    <>
                      <p style={{ fontWeight: 700, color: "var(--ink-2)" }}>{khongKhop.tieuDe}</p>
                      <p style={{ marginTop: 4 }}>{khongKhop.moTa}</p>
                    </>
                  ) : (
                    <p>Chưa có phiếu nào. Tạo phiếu mới qua nút (+).</p>
                  )}
                </div>
              ) : (
                <div className="rowlist">
                  {vouchers.map((v) => {
                    const inc = v.type === "INCOME";
                    const nut = actions.nut?.[v.id];
                    const state = trangThaiPhieu(v, nut);
                    const nguoiNhan = nguoiNhanPhieu(v);
                    const cancelled = state === "DA_HUY";
                    // Bút toán nội bộ: trung tính, không xanh/đỏ như tiền thật.
                    const internal = laPhieuNoiBo(v);
                    const accent = internal
                      ? "#94a3b8"
                      : inc
                        ? "#10b981"
                        : "#ef4444";
                    const canShareQR =
                      v.type === "EXPENSE" &&
                      !cancelled &&
                      !!v.receive_bank_account;
                    return (
                      <div
                        className="vch"
                        key={v.id}
                        onClick={() => setDetailVoucher(v)}
                        style={{
                          borderLeftColor: accent,
                          opacity: cancelled ? 0.6 : 1,
                        }}
                      >
                        <div className="vch-l1">
                          <div className="vch-tags">
                            <span className="lrow-code">{v.code}</span>
                            <span
                              className="vch-chip"
                              style={{
                                color: inc ? "#047857" : "#b91c1c",
                                background: inc ? "#d1fae5" : "#fee2e2",
                              }}
                            >
                              {inc ? "Phiếu thu" : "Phiếu chi"}
                            </span>
                            <VoucherStatusTag state={state} phieu={v} />
                            <BankBadge state={labels.get(v.id)} />
                            <VoucherWarningMark canhBao={nut?.warnings} />
                            {!cancelled && v.verified_at && (
                              <span
                                className="vch-tag"
                                style={{ color: "#047857", background: "#d1fae5" }}
                              >
                                Đã đối chiếu
                              </span>
                            )}
                            {/* Đợt 1 sửa phiếu: dấu đã sửa khi chưa chi / đã đổi
                                hình thức thu — chạm phiếu để xem đổi gì. */}
                            {(revisionCounts?.[v.id]?.edit ?? 0) > 0 && (
                              <span
                                className="vch-tag"
                                style={{ color: "#92400e", background: "#fef3c7" }}
                              >
                                Đã sửa {revisionCounts?.[v.id]?.edit} lần
                              </span>
                            )}
                            {(revisionCounts?.[v.id]?.method ?? 0) > 0 && (
                              <span
                                className="vch-tag"
                                style={{ color: "#5b21b6", background: "#ede9fe" }}
                              >
                                Đổi HT thu {revisionCounts?.[v.id]?.method} lần
                              </span>
                            )}
                          </div>
                          <span className="vch-amt" style={{ color: accent }}>
                            {internal ? "" : inc ? "+" : "−"}
                            {compact(v.total_amount)}
                          </span>
                        </div>
                        <div className="vch-name">
                          <b data-testid="voucher-display-name">{displayNameOf(v)}</b>
                          {nguoiNhan && (
                            <span className="vch-payer"> · {nguoiNhan}</span>
                          )}
                        </div>
                        <div className="vch-l3">
                          <div className="vch-meta">
                            {ngayMotDong(v)}
                            {v.account_name ? ` · ${v.account_name}` : ""}
                            {v.building_name ? ` · ${v.building_name}` : ""}
                            {v.room_name ? ` - ${v.room_name}` : ""}
                          </div>
                          <div className="ml-auto flex shrink-0 items-center gap-2">
                          {nut?.state === "CHUA_CHI" && nut.pay.allowed && (
                            <button
                              type="button"
                              className="vch-qr vch-pay"
                              aria-label={`Chi phiếu ${v.code}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                actions.pay([v]);
                              }}
                            >
                              <Banknote size={18} />
                            </button>
                          )}
                          {/* Đợt 4 (parity desktop): lịch sử phiếu — mốc
                              lập/duyệt/huỷ + lý do + nhật ký trước/sau. Với
                              phiếu đã huỷ đây là chỗ đối soát duy nhất. */}
                          <button
                            className="vch-qr"
                            aria-label="Xem lịch sử phiếu"
                            onClick={(e) => {
                              e.stopPropagation();
                              actions.history(v);
                            }}
                          >
                            <History size={18} />
                          </button>
                          {canShareQR && (
                            <button
                              className="vch-qr"
                              aria-label="Gửi/lưu QR chuyển khoản"
                              onClick={(e) => {
                                e.stopPropagation();
                                setShareVoucher(v);
                              }}
                            >
                              <Share2 size={18} />
                            </button>
                          )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  {totalCount > vouchers.length && (
                    <button
                      className="loadmore"
                      onClick={() => {
                        setAppending(true);
                        pagination.setPageSize(pagination.pageSize + 50);
                      }}
                    >
                      Xem thêm ({totalCount - vouchers.length})
                    </button>
                  )}
                </div>
              )
            ) : (
              <IncomeExpenseBatchListMobile
                actions={actions}
                batches={batches}
                isLoading={isBatchLoading}
                onView={setDetailBatchId}
                totalCount={batchTotalCount}
                onLoadMore={() =>
                  pagination.setPageSize(pagination.pageSize + 50)
                }
                khongKhop={khongKhop}
              />
            )}
        </QueryRegion>}
          </div>

          {/* Chi tiết phiếu — bottom sheet */}
          {detailVoucherId && (
            <IncomeExpenseDetailMobile
              voucherId={detailVoucherId}
              organizationIdHint={detailOrgHint}
              previewVoucher={detailPreview}
              openBankVoucher={openBankVoucher}
              voucher={detailVoucher ?? undefined}
              onClose={() => setDetailVoucher(null)}
              actions={actions}
            />
          )}

          {/* Chi tiết phiếu tổng — bottom sheet */}
          {detailBatch && (
            <IncomeExpenseBatchDetailMobile
              batch={detailBatch}
              onClose={() => setDetailBatchId(null)}
              actions={actions}
            />
          )}

          {/* Menu tạo phiếu — bottom sheet */}
          {createOpen && (
            <div className="sheet-ov" onClick={() => setCreateOpen(false)}>
              <div className="sheet" onClick={(e) => e.stopPropagation()}>
                <div className="sheet-grab" />
                <div className="cmenu-hd">
                  <span className="cmenu-hd-t">Tạo phiếu mới</span>
                  <button
                    className="sheet-x"
                    style={{ marginLeft: "auto" }}
                    onClick={() => setCreateOpen(false)}
                    aria-label="Đóng"
                  >
                    <X size={18} />
                  </button>
                </div>
                <div className="cmenu">
                  <button
                    className="cmenu-opt"
                    onClick={() => {
                      setCreateOpen(false);
                      setFormType("INCOME");
                      setIsFormOpen(true);
                    }}
                  >
                    <span
                      className="cmenu-ic"
                      style={{ background: "#d1fae5", color: "#047857" }}
                    >
                      <TrendingUp size={19} />
                    </span>
                    <span className="cmenu-tx">
                      <span className="cmenu-t">Phiếu thu</span>
                      <span className="cmenu-s">Ghi nhận một khoản thu</span>
                    </span>
                  </button>
                  <button
                    className="cmenu-opt"
                    onClick={() => {
                      setCreateOpen(false);
                      setFormType("EXPENSE");
                      setIsFormOpen(true);
                    }}
                  >
                    <span
                      className="cmenu-ic"
                      style={{ background: "#fee2e2", color: "#b91c1c" }}
                    >
                      <Wallet size={19} />
                    </span>
                    <span className="cmenu-tx">
                      <span className="cmenu-t">Phiếu chi</span>
                      <span className="cmenu-s">Ghi nhận một khoản chi</span>
                    </span>
                  </button>
                  <button
                    className="cmenu-opt"
                    onClick={() => {
                      setCreateOpen(false);
                      setIsQuickOpen(true);
                    }}
                  >
                    <span
                      className="cmenu-ic"
                      style={{ background: "#e8f3ec", color: "#1a6645" }}
                    >
                      <Zap size={19} />
                    </span>
                    <span className="cmenu-tx">
                      <span className="cmenu-t">Tạo nhanh</span>
                      <span className="cmenu-s">Nhập gọn vài trường cơ bản</span>
                    </span>
                  </button>
                  <button
                    className="cmenu-opt"
                    onClick={() => {
                      setCreateOpen(false);
                      setFormType("EXPENSE");
                      setIsBatchFormOpen(true);
                    }}
                  >
                    <span
                      className="cmenu-ic"
                      style={{ background: "#e7eefc", color: "#2563eb" }}
                    >
                      <Layers size={19} />
                    </span>
                    <span className="cmenu-tx">
                      <span className="cmenu-t">Phiếu tổng</span>
                      <span className="cmenu-s">Gom nhiều phiếu thành một đợt</span>
                    </span>
                  </button>
                  <button
                    className="cmenu-opt"
                    onClick={() => {
                      setCreateOpen(false);
                      setIsTransferOpen(true);
                    }}
                  >
                    <span
                      className="cmenu-ic"
                      style={{ background: "#e7eefc", color: "#2563eb" }}
                    >
                      <ArrowLeftRight size={19} />
                    </span>
                    <span className="cmenu-tx">
                      <span className="cmenu-t">Chuyển tiền</span>
                      <span className="cmenu-s">Từ sổ này sang sổ khác</span>
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Bộ lọc (bottom sheet desktop-style — dùng lại panel thật) */}
      <IncomeExpenseFilterPanel
        open={filterOpen}
        onOpenChange={setFilterOpen}
        filters={filters}
        emptyFilters={EMPTY_FILTERS}
        onApply={setFilters}
        side="bottom"
      />

      {/* Dialog tạo / sửa phiếu (dùng lại logic desktop) */}
      <IncomeExpenseQuickCreateDialog
        open={isQuickOpen}
        onOpenChange={setIsQuickOpen}
        defaultType="EXPENSE"
      />
      <IncomeExpenseForm
        open={isFormOpen}
        onOpenChange={setIsFormOpen}
        voucher={null}
        defaultType={formType}
      />
      <MaterialReceiptSlot formClosed={!isFormOpen && !isBatchFormOpen && !isQuickOpen} />
      <ChuyenTienDialog open={isTransferOpen} onOpenChange={setIsTransferOpen} />
      <IncomeExpenseBatchForm
        open={isBatchFormOpen}
        onOpenChange={setIsBatchFormOpen}
        defaultType={formType}
      />
      {shareVoucher && (
        <PayViaBankAppSheet
          open
          onOpenChange={(o) => {
            if (!o) setShareVoucher(null);
          }}
          voucher={shareVoucher}
        />
      )}
      {/* Hộp xác nhận + form của mọi thao tác phiếu — một bản dùng chung với trang máy tính
          và Báo cáo lợi nhuận (useVoucherActions). */}
      <VoucherActionDialogs actions={actions} />
    </div>
  );
}
