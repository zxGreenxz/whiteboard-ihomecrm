import { BankBadge, LedgerSetup, LedgerTab } from "@/components/bank-reconcile/LedgerSlot";
import { useLedgerControls, useVoucherLabels } from "@/lib/bank-reconcile/useLedger";
import { useLedgerRoute } from "@/lib/bank-reconcile/useLedgerRoute";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { LoadingState } from "@/components/loading/LoadingState";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionPages";
import { useIncomeExpenseDetail } from "@/hooks/income-expenses/detailRead";
import { useState, useCallback, useEffect, useMemo, useRef, Suspense } from "react";
import { lazyPhonePage } from "@/lib/lazyWithRetry";
import MainLayout from "@/components/layout/MainLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Plus, Upload, Search, Receipt, ListFilter, RefreshCcw, ChevronDown, Layers, FileText, ArrowLeftRight } from "lucide-react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IncomeExpenseStats } from "@/components/income-expenses/IncomeExpenseStats";
import { IncomeExpenseFiltersBar } from "@/components/income-expenses/IncomeExpenseFilters";
import IncomeExpenseFilterPanel from "@/components/income-expenses/IncomeExpenseFilterPanel";
import IncomeExpenseList from "@/components/income-expenses/IncomeExpenseList";
import { VoucherPayBar } from "@/components/income-expenses/VoucherPayBar";
import { deferDialog } from "@/lib/deferDialog";
const IncomeExpenseForm = deferDialog(() => import("@/components/income-expenses/IncomeExpenseForm"));
const ChuyenTienDialog = deferDialog(() => import("@/components/cashbooks/ChuyenTienDialog"));
const IncomeExpenseDetailDialog = deferDialog(() => import("@/components/income-expenses/IncomeExpenseDetailDialog"));
const IncomeExpenseImportDialog = deferDialog(() => import("@/components/income-expenses/IncomeExpenseImportDialog"));
const IncomeExpenseBatchForm = deferDialog(() => import("@/components/income-expenses/IncomeExpenseBatchForm"));
import IncomeExpenseBatchList from "@/components/income-expenses/IncomeExpenseBatchList";
const IncomeExpenseBatchDetailDialog = deferDialog(() => import("@/components/income-expenses/IncomeExpenseBatchDetailDialog"));
import {
  useIncomeExpenses,
  useIncomeExpenseStats,
  useIncomeExpenseUnposted,
  useGenerateRecurringVouchers,
  useIncomeExpenseBatches,
  EMPTY_INCOME_EXPENSE_FILTERS,
  type IncomeExpenseWithRelations,
} from "@/hooks/useIncomeExpenses";
import type { IncomeExpenseFilters } from "@/hooks/useIncomeExpenses";
import { usePagination } from "@/hooks/usePagination";
import { usePhoneViewport } from "@/hooks/use-mobile";
import { useRoomIdsByCode } from "@/hooks/useRoomIdsByCode";
import { isRoomCodeQuery, resolveSearch } from "@/lib/roomCodeSearch";
import { usePersistedState } from "@/hooks/usePersistedState";
import { statCardsForFilters } from "@/lib/incomeExpenseStatCards";
import { CHON_TRANG_THAI, chuKhongKhop, locTheoTrangThai, suaBoLoc, trangThaiDangLoc, type ChonTrangThai } from "@/lib/thuChi/boLoc";
import { useVoucherFilters } from "@/hooks/income-expenses/useVoucherFilters";
import { useVoucherSelection } from "@/hooks/income-expenses/useVoucherSelection";
// Thao tác trên phiếu + hộp xác nhận: một bộ dùng chung với trang điện thoại và Báo cáo lợi nhuận.
import { useVoucherActions } from "@/hooks/income-expenses/useVoucherActions";
import { MaterialReceiptSlot } from "@/components/materials/flow/MaterialFlowSlots";
import VoucherActionDialogs from "@/components/income-expenses/VoucherActionDialogs";

const IncomeExpenseMobilePage = lazyPhonePage(() => import("./IncomeExpenseMobilePage"));

const EMPTY_FILTERS: IncomeExpenseFilters = EMPTY_INCOME_EXPENSE_FILTERS;

const IncomeExpenseDesktopPage = () => {
  const { data: perms } = useMyPermissions();
  const canCreate = canUse(perms, "income_expenses", "create");
  const pagination = usePagination(20);
  // setPage là useCallback ổn định, còn `pagination` là object MỚI mỗi render —
  // đưa cả object vào deps effect dưới là reset trang mỗi render.
  const { setPage } = pagination;
  // Giữ qua F5; đường dẫn mở sẵn bộ lọc (Sổ quỹ, thông báo) vẫn thắng.
  const [filters, setFilters] = useVoucherFilters("flt:income-expense:filters", setPage);

  const [searchQuery, setSearchQuery] = usePersistedState("flt:income-expense:search", "");
  // Search đẩy xuống server (list + stats RPC + rooms-lookup) → debounce 350ms
  // như mobile để mỗi phím không bắn đồng thời list + RPC stats; input vẫn hiển
  // thị searchQuery nên gõ phản hồi tức thì. Khởi tạo từ giá trị khôi phục để
  // F5 không fetch 2 lần.
  const [debouncedSearch, setDebouncedSearch] = useState(() => searchQuery);
  const { access, ownerScope } = useLedgerControls();
  const { section, setSection } = useLedgerRoute();
  const inLedger = section !== null && !!access;
  const [viewMode, setViewMode] = usePersistedState<"individual" | "batch">("flt:income-expense:viewMode", "individual");
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isBatchFormOpen, setIsBatchFormOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isTransferOpen, setIsTransferOpen] = useState(false);
  const [isFilterPanelOpen, setIsFilterPanelOpen] = useState(false);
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
  const [detailBatchId, setDetailBatchId] = useState<string | null>(null);
  const [formType, setFormType] = useState<"INCOME" | "EXPENSE">("INCOME");

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchQuery), 350);
    return () => clearTimeout(t);
  }, [searchQuery]);

  // Về trang 1 khi GIÁ TRỊ DEBOUNCED đổi, KHÔNG phải mỗi phím: chỉ debouncedSearch
  // vào queryKey, nên setPage(1) ngay trong handler gõ bắn thêm 1 request key
  // trung gian (trang 1 + từ khoá CŨ) hoàn toàn phí. Bỏ qua lần chạy đầu để
  // không xoá trang đang xem khi khôi phục search từ sessionStorage.
  const searchPageResetRef = useRef(false);
  useEffect(() => {
    if (!searchPageResetRef.current) {
      searchPageResetRef.current = true;
      return;
    }
    setPage(1);
  }, [debouncedSearch, setPage]);

  // Tìm kiếm: ưu tiên MÃ PHÒNG → nếu không có phòng nào mới tìm theo số tiền
  // (±5.000đ) hoặc tên/mã phiếu như cũ.
  const buildingIds = filters.building_ids ?? [];
  const trimmedSearch = debouncedSearch.trim();
  const roomCode = isRoomCodeQuery(trimmedSearch) ? trimmedSearch : null;
  const { data: roomLookup } = useRoomIdsByCode(
    roomCode,
    buildingIds.length ? buildingIds : undefined
  );
  const parsedSearch = resolveSearch(debouncedSearch, roomLookup);

  const effectiveFilters: IncomeExpenseFilters = {
    ...filters,
    building_ids: buildingIds.length ? buildingIds : undefined,
    // Tương thích: useIncomeExpenseBatches (Phiếu tổng) chưa đọc building_ids —
    // chọn đúng 1 toà thì truyền kèm building_id đơn để view đó vẫn lọc được
    // (với list/stats, building_ids ưu tiên nên không đổi kết quả).
    building_id: buildingIds.length === 1 ? buildingIds[0] : null,
    amount_target: parsedSearch.amountTarget,
    // Tìm theo mã phòng → ghi đè bộ lọc phòng (nếu có) bằng các phòng khớp.
    room_ids: parsedSearch.roomIds ?? filters.room_ids,
  };

  // Hai danh sách dùng chung bộ lọc. Chỉ đọc danh sách đang xem.
  const listQuery = useIncomeExpenses(
    effectiveFilters,
    { page: pagination.page, pageSize: pagination.pageSize },
    parsedSearch.text,
    { enabled: viewMode === "individual", keepPreviousData: true, inlineErrors: true }
  );
  const { data: listResult, isLoading } = listQuery;

  const batchQuery = useIncomeExpenseBatches(
      effectiveFilters,
      { page: pagination.page, pageSize: pagination.pageSize },
      parsedSearch.text,
      // Chỉ fetch Phiếu tổng khi đang xem tab đó — đỡ 1 query nặng mỗi lần
      // tải trang ở tab Phiếu lẻ (mặc định).
      { enabled: viewMode === "batch", inlineErrors: true }
    );
  const { data: batchResult, isLoading: isBatchLoading } = batchQuery;

  const activeListQuery = viewMode === "individual" ? listQuery : batchQuery;
  // Khi bật lại một danh sách đã đổi bộ lọc lúc ẩn, placeholder vẫn mang
  // trạng thái thành công. Không dùng các dòng cũ cho thao tác hoặc tra quyền.
  const waitingForList = activeListQuery.isPlaceholderData || searchQuery !== debouncedSearch || parsedSearch.pending;
  const khongKhop = chuKhongKhop(filters, debouncedSearch);
  const listVouchers = viewMode === "individual" && !listQuery.isPlaceholderData ? listResult?.data : undefined;
  const vouchers = listVouchers ?? [];
  const labels = useVoucherLabels(inLedger || waitingForList ? null : access, vouchers);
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

  const statsQuery = useIncomeExpenseStats(effectiveFilters, { keepPreviousData: true, inlineErrors: true });
  const { data: stats, isLoading: isStatsLoading } = statsQuery;
  const { data: unposted } = useIncomeExpenseUnposted(effectiveFilters);
  const trangThai = trangThaiDangLoc(filters);

  const generateRecurringMutation = useGenerateRecurringVouchers();
  // Mọi thao tác trên phiếu (chi, hoàn tác, huỷ, sửa…) và hộp của chúng: một bộ dùng chung với trang điện thoại và Báo cáo
  // lợi nhuận. Phiếu đang mở chi tiết cũng được hỏi trước các nút dù không nằm trong trang danh sách.
  const actionVouchers = useMemo(() => {
    const list = listVouchers ?? [];
    return detailVoucher && !list.some((v) => v.id === detailVoucher.id) ? [...list, detailVoucher] : list;
  }, [listVouchers, detailVoucher]);
  const selection = useVoucherSelection(JSON.stringify([effectiveFilters, searchQuery, viewMode]), actionVouchers);
  const actions = useVoucherActions({ vouchers: actionVouchers, onChanged: selection.clear });

  // Chỉ cập nhật ô nhập; reset trang do effect trên debouncedSearch lo.
  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearchQuery(e.target.value);
    },
    [setSearchQuery]
  );

  const handleAddVoucher = useCallback(() => {
    setFormType("INCOME");
    setIsFormOpen(true);
  }, []);

  const handleAddIncome = useCallback(() => {
    setFormType("INCOME");
    setIsFormOpen(true);
  }, []);

  const handleAddExpense = useCallback(() => {
    setFormType("EXPENSE");
    setIsFormOpen(true);
  }, []);

  const handleAddBatch = useCallback((type: "INCOME" | "EXPENSE" = "EXPENSE") => {
    setFormType(type);
    setIsBatchFormOpen(true);
  }, []);

  const handleView = useCallback((voucher: IncomeExpenseWithRelations) => {
    setDetailVoucher(voucher);
  }, [setDetailVoucher]);

  const handleViewBatch = useCallback((batchId: string) => {
    setDetailBatchId(batchId);
  }, []);

  const handleFormClose = useCallback((open: boolean) => {
    setIsFormOpen(open);
  }, []);

  const handleViewModeChange = useCallback(
    (v: string) => {
      setSection(v === "ledger" ? "phieu-thu" : null);
      if (v === "ledger") return;
      setViewMode(v as "individual" | "batch");
      setDebouncedSearch(searchQuery);
      setPage(1);
    },
    [searchQuery, setPage, setViewMode, setSection]
  );

  // ============== DESKTOP LAYOUT ==============
  return (
    <MainLayout title="Thu chi" subtitle="Tài chính → Thu chi" icon={Receipt}>
      <div className="space-y-4">
        {!inLedger && <>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button>
                  <Plus className="h-4 w-4 mr-2" />
                  Thêm phiếu
                  <ChevronDown className="h-4 w-4 ml-1" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                <DropdownMenuItem onClick={handleAddVoucher}>
                  <FileText className="h-4 w-4 mr-2" />
                  Thêm phiếu lẻ
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => handleAddBatch("EXPENSE")}>
                  <Layers className="h-4 w-4 mr-2" />
                  Thêm phiếu tổng
                  <span className="ml-auto text-[10px] text-muted-foreground">
                    Gom nhiều tòa
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setIsTransferOpen(true)}>
                  <ArrowLeftRight className="h-4 w-4 mr-2" />
                  Chuyển tiền
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button variant="outline" onClick={() => setIsTransferOpen(true)}>
            <ArrowLeftRight className="h-4 w-4 mr-2" />
            Chuyển tiền nội bộ
          </Button>
          {canCreate && (
            <Button variant="outline" onClick={() => setIsImportOpen(true)}>
              <Upload className="h-4 w-4 mr-2" />
              Import
            </Button>
          )}
          <Button
            variant="outline"
            onClick={() => generateRecurringMutation.mutate()}
            disabled={generateRecurringMutation.isPending}
            title="Sinh các phiếu thu/chi định kỳ đã đến hạn"
          >
            <RefreshCcw className="h-4 w-4 mr-2" />
            {generateRecurringMutation.isPending
              ? "Đang sinh..."
              : "Sinh phiếu lặp lại"}
          </Button>
          <Button
            variant="outline"
            onClick={() => setIsFilterPanelOpen(true)}
            title="Lọc dữ liệu"
          >
            <ListFilter className="h-4 w-4 mr-2" />
            Lọc dữ liệu
          </Button>
        </div>

        <IncomeExpenseFiltersBar
          filters={filters}
          onChange={setFilters}
        />

        <QueryRegion label="thống kê thu chi" queries={[statsQuery]} skeleton="cards" rows={3}>
        <IncomeExpenseStats
          cards={statCardsForFilters(filters, stats, unposted)}
          isLoading={isStatsLoading}
        />
        </QueryRegion>

        </>}
        {/* View mode toggle + Search */}
        <div className="flex flex-wrap items-center gap-2">
          <Tabs value={inLedger ? "ledger" : viewMode} onValueChange={handleViewModeChange}>
            <TabsList>
              <TabsTrigger value="individual" className="gap-1.5">
                <FileText className="h-4 w-4" />
                Phiếu lẻ
              </TabsTrigger>
              <TabsTrigger value="batch" className="gap-1.5">
                <Layers className="h-4 w-4" />
                Phiếu tổng (gom nhóm)
              </TabsTrigger>
              {access && <TabsTrigger value="ledger">Đối soát</TabsTrigger>}
            </TabsList>
          </Tabs>
          <LedgerSetup owner={ownerScope} enabled={!!access} />
          {!inLedger && <>
          <Tabs value={trangThai} onValueChange={(v) => setFilters(suaBoLoc(filters, locTheoTrangThai(v as ChonTrangThai)))}>
            <TabsList>
              {CHON_TRANG_THAI.map(({ value, label }) => (
                <TabsTrigger key={value} value={value} className="gap-1">
                  {label}
                  {value === "CHUA_CHI" && !!unposted?.chuaChi.count && (
                    <span className="rounded-full bg-amber-200 px-1.5 text-[11px] tabular-nums">{unposted.chuaChi.count}</span>
                  )}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <div className="relative flex-1 max-w-md ml-auto">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Tìm mã phòng, tên/mã phiếu hoặc số tiền (±5.000đ)..."
              value={searchQuery}
              onChange={handleSearchChange}
              className="pl-9"
            />
            {parsedSearch.mode === "room" && (
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5">
                mã phòng
              </span>
            )}
            {parsedSearch.mode === "amount" && (
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5">
                ±5.000đ
              </span>
            )}
          </div>
          </>}
        </div>

        {inLedger ? <LedgerTab access={access} open={openBankVoucher} /> : <>
        <VoucherPayBar selection={selection} actions={actions} disabled={waitingForList} />
        <QueryRegion label="danh sách phiếu thu chi" queries={[activeListQuery]} skeleton="table" rows={8}>
        {waitingForList ? (
          <LoadingState label="danh sách phiếu thu chi" variant="table" rows={8} onRetry={() => void activeListQuery.refetch()} />
        ) : viewMode === "individual" ? (
          <IncomeExpenseList
            vouchers={vouchers}
            bankLabel={id => <BankBadge state={labels.get(id)} />}
            isLoading={isLoading}
            onView={handleView}
            actions={actions}
            selection={selection}
            pagination={pagination}
            totalCount={totalCount}
            khongKhop={khongKhop}
          />
        ) : (
          <IncomeExpenseBatchList
            batches={batches}
            isLoading={isBatchLoading}
            onView={handleViewBatch}
            actions={actions}
            onEdit={handleViewBatch}
            pagination={pagination}
            totalCount={batchTotalCount}
            khongKhop={khongKhop}
          />
        )}
        </QueryRegion>
        </>}
      </div>

      <IncomeExpenseForm
        open={isFormOpen}
        onOpenChange={handleFormClose}
        voucher={null}
        defaultType={formType}
      />
      <MaterialReceiptSlot formClosed={!isFormOpen && !isBatchFormOpen} />
      <IncomeExpenseBatchForm
        open={canCreate && isBatchFormOpen}
        onOpenChange={setIsBatchFormOpen}
        defaultType={formType}
      />
      <IncomeExpenseDetailDialog
        open={!!detailVoucherId}
        onOpenChange={(o) => {
          if (!o) setDetailVoucher(null);
        }}
        voucherId={detailVoucherId}
        organizationIdHint={detailOrgHint}
        previewVoucher={detailPreview}
        openBankVoucher={openBankVoucher}
        voucher={detailVoucher}
        actions={actions}
      />
      <IncomeExpenseBatchDetailDialog
        open={!!detailBatch}
        onOpenChange={(o) => {
          if (!o) setDetailBatchId(null);
        }}
        batch={detailBatch}
        actions={actions}
      />
      <ChuyenTienDialog open={isTransferOpen} onOpenChange={setIsTransferOpen} />
      <IncomeExpenseImportDialog
        open={canCreate && isImportOpen}
        onOpenChange={setIsImportOpen}
      />
      <IncomeExpenseFilterPanel
        open={isFilterPanelOpen}
        onOpenChange={setIsFilterPanelOpen}
        filters={filters}
        emptyFilters={EMPTY_FILTERS}
        onApply={setFilters}
        side="right"
      />

      {/* Hộp xác nhận + form của mọi thao tác phiếu — một bản dùng chung (useVoucherActions). */}
      <VoucherActionDialogs actions={actions} />
    </MainLayout>
  );
};

// Mobile (≤767px): trang app full-screen riêng (warm-neutral) — khởi tạo đồng bộ
// từ matchMedia để không nháy desktop / không mount query nặng trên điện thoại.
export default function IncomeExpensePage() {
  const isPhone = usePhoneViewport();
  return isPhone ? (
    <Suspense fallback={null}>
      <IncomeExpenseMobilePage />
    </Suspense>
  ) : <IncomeExpenseDesktopPage />;
}
