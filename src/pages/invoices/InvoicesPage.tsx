import { useState, useMemo, useCallback, useEffect, useRef, Suspense } from 'react';
import { lazyPhonePage } from '@/lib/lazyWithRetry';
import MainLayout from '@/components/layout/MainLayout';
import { LoadingState } from '@/components/loading/LoadingState';
import { usePagination, calculatePaginationInfo } from '@/hooks/usePagination';
import { usePersistedState } from '@/hooks/usePersistedState';
import { useOpenedOnce } from '@/lib/openedWith';
import { DataTablePagination } from '@/components/ui/data-table-pagination';
import { Receipt, AlertTriangle } from 'lucide-react';
import EmptyState from '@/components/ui/EmptyState';
import { Button } from '@/components/ui/button';
import { usePhoneViewport } from '@/hooks/use-mobile';

const InvoicesMobilePage = lazyPhonePage(() => import('./InvoicesMobilePage'));
import {
  useInvoices,
  useCancelInvoice,
  useBulkCancelInvoices,
  useCheckOverdueInvoices,
  useRestoreInvoice,
  useForceCancelInvoice,
} from '@/hooks/useInvoices';
import { useMyContext } from '@/hooks/useMyContext';
import { useAuth } from '@/hooks/useAuth';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { canUse } from '@/lib/permissionPages';
import { useRoomIdsByCode } from '@/hooks/useRoomIdsByCode';
import { isRoomCodeQuery, resolveSearch } from '@/lib/roomCodeSearch';
import { getInvoiceTitle } from '@/lib/invoiceUtils';
import { coTheConHoan } from '@/lib/invoiceRefundable';
import { useInvoiceRefundable } from '@/hooks/useInvoiceRefundable';
import type { InvoiceWithRelations, InvoiceFilters } from '@/types/invoice';

import InvoiceStatsSummary, { type StatMethodKey } from '@/components/invoices/InvoiceStatsSummary';
import InvoiceListFilters from '@/components/invoices/InvoiceListFilters';
import InvoiceListToolbar from '@/components/invoices/InvoiceListToolbar';
import InvoiceListTable from '@/components/invoices/InvoiceListTable';
import { useInvoiceColumnVisibility } from '@/components/invoices/invoiceListColumns';
import { deferDialog } from "@/lib/deferDialog";
const GenerateInvoiceDialog = deferDialog(() => import("@/components/invoices/GenerateInvoiceDialog"));
const RecordPaymentDialog = deferDialog(() => import("@/components/invoices/RecordPaymentDialog"));
const RecordRefundDialog = deferDialog(() => import("@/components/invoices/RecordRefundDialog"));
const EditInvoiceDialog = deferDialog(() => import("@/components/invoices/EditInvoiceDialog"));
const ExcelInvoiceDialog = deferDialog(() => import("@/components/invoices/ExcelInvoiceDialog"));
const BulkRecordPaymentDialog = deferDialog(() => import("@/components/invoices/BulkRecordPaymentDialog"));
const PaymentsSummaryDialog = deferDialog(() => import("@/components/invoices/PaymentsSummaryDialog"));
const InvoiceHistoryDialog = deferDialog(() => import("@/components/invoices/InvoiceHistoryDialog"));
const SuperAdminForceDeleteDialog = deferDialog(() => import("@/components/invoices/SuperAdminForceDeleteDialog"));
const InvoiceDetailModal = deferDialog(() => import("@/components/invoices/InvoiceDetailModal"));
const ChangeBreakdownDialog = deferDialog(() => import("@/components/invoices/ChangeBreakdownDialog"));
const DepositBreakdownDialog = deferDialog(() => import("@/components/invoices/DepositBreakdownDialog"));
import InvoiceRoundingReportButton from '@/components/invoices/InvoiceRoundingReportButton';
import { InvoiceLossReportButton } from '@/components/invoices/InvoiceLoss';
import { useInvoiceLosses } from '@/hooks/useInvoiceLosses';

const InvoicesDesktopPage = () => {
  const losses = useInvoiceLosses();
  // Filters — giữ qua F5 trong cùng tab (sessionStorage)
  const [filters, setFilters] = usePersistedState<InvoiceFilters>('flt:invoices:filters', {});

  // ctx chỉ còn dùng cho isSuper (restore/force-cancel). Cơ chế khoá staff vào
  // khu vực theo quy ước ngầm username = area.name (lockedAreaId) đã GỠ:
  // scope dữ liệu của staff vốn do RLS per-building quyết định; BuildingMultiSelect
  // (nguồn useBuildings đã bị RLS cắt) tự nhiên chỉ hiện toà staff được quản.
  const { data: ctx } = useMyContext();
  const { data: perms } = useMyPermissions();
  const canCreate = canUse(perms, 'invoices', 'create');
  const canEdit = canUse(perms, 'invoices', 'edit');
  // Gôm nút Xoá về nút Huỷ (09/2026): nhận cả hai quyền trong giai đoạn chuyển
  // tiếp — role cũ chỉ có invoices.delete vẫn thấy nút Huỷ, không ai mất nút.
  // (Ở DB cả hai RPC đều chỉ guard invoices.edit trên toà.)
  const canCancel =
    canUse(perms, 'invoices', 'cancel') || canUse(perms, 'invoices', 'delete');
  const canRecordPayment = canUse(perms, 'invoices', 'record_payment');

  // Search
  const [searchQuery, setSearchQuery] = usePersistedState('flt:invoices:search', '');
  // Search đẩy xuống server (list + rooms-lookup) → debounce 350ms như mobile
  // để không bắn query mỗi phím; input vẫn hiển thị searchQuery nên gõ phản hồi
  // tức thì. Khởi tạo từ giá trị khôi phục để F5 không fetch 2 lần.
  const [debouncedSearch, setDebouncedSearch] = useState(() => searchQuery.trim());
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchQuery.trim()), 350);
    return () => clearTimeout(t);
  }, [searchQuery]);

  // Pagination
  const { page, pageSize, setPage, setPageSize } = usePagination(20);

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

  // Selection
  const [cancelResults,setCancelResults]=useState<{id:string;message:string;outcomeUnknown:boolean}[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Column visibility (persisted in localStorage)
  const { visibility: columnVisibility, toggle: toggleColumn, reset: resetColumns } =
    useInvoiceColumnVisibility();

  // Dialog states
  // Bảng chính mở trang này từ một phòng chưa có hoá đơn thì mở luôn hộp lập, chọn sẵn phòng và tháng.
  const start = useOpenedOnce('flt:invoices:new');
  const [createDialogOpen, setCreateDialogOpen] = useState(start !== null);
  const [excelModeDialogOpen, setExcelModeDialogOpen] = useState(false);
  const [bulkPayDialogOpen, setBulkPayDialogOpen] = useState(false);
  const [paymentDialogOpen, setPaymentDialogOpen] = useState(false);
  // Chốt lúc bấm nút: lập xong phiếu hoàn thì số còn hoàn về 0, hộp đang mở không được đổi sang thu tiền.
  const [hopHoan, setHopHoan] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [paymentsSummaryOpen, setPaymentsSummaryOpen] = useState(false);
  const [historyDialogOpen, setHistoryDialogOpen] = useState(false);
  const [selectedInvoice, setSelectedInvoice] = useState<InvoiceWithRelations | null>(null);
  const [forceDeleteTarget, setForceDeleteTarget] = useState<InvoiceWithRelations | null>(null);

  // Modal xem chi tiết — mở ngay tại trang để KHÔNG mất bộ lọc đang dò.
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [detailInvoice, setDetailInvoice] = useState<InvoiceWithRelations | null>(null);

  // Modal thống kê khi bấm thẻ Tiền Thối / Cọc đã thu.
  const [changeModalOpen, setChangeModalOpen] = useState(false);
  const [depositModalOpen, setDepositModalOpen] = useState(false);

  // Tìm kiếm: ưu tiên MÃ PHÒNG → nếu không có phòng nào mới tìm theo số tiền
  // (±5.000đ) hoặc số HĐ / tên khách.
  const roomCode = isRoomCodeQuery(debouncedSearch) ? debouncedSearch : null;
  const lookupBuildingIds = filters.building_ids?.length
    ? filters.building_ids
    : filters.building_id
      ? [filters.building_id]
      : undefined;
  const { data: roomLookup } = useRoomIdsByCode(roomCode, lookupBuildingIds);
  const resolvedSearch = resolveSearch(debouncedSearch, roomLookup);

  // Merge search into filters
  const effectiveFilters: InvoiceFilters = {
    ...filters,
    room_ids: resolvedSearch.roomIds ?? filters.room_ids,
    amount_target: resolvedSearch.amountTarget ?? undefined,
    search: resolvedSearch.text,
  };

  // Data fetching

  const {
    data: invoicesData,
    isLoading: isLoadingRaw,
    isError,
    error,
    refetch,
  } = useInvoices(effectiveFilters, { page, pageSize });
  const isLoading = isLoadingRaw || resolvedSearch.pending;
  const invoices = invoicesData?.data ?? [];
  const totalCount = invoicesData?.count ?? 0;
  const { data: phanHoan } = useInvoiceRefundable(useMemo(
    () => (canRecordPayment ? (invoicesData?.data ?? []).filter(coTheConHoan).map((invoice) => invoice.id) : []),
    [canRecordPayment, invoicesData]));
  const refundableIds = useMemo(
    () => new Set(Object.entries(phanHoan ?? {}).filter(([, phan]) => phan.refundable > 0).map(([invoiceId]) => invoiceId)),
    [phanHoan]);

  // Mutations
  const cancelMutation = useCancelInvoice();
  const bulkCancelMutation = useBulkCancelInvoices();
  const restoreMutation = useRestoreInvoice();
  const forceCancelMutation = useForceCancelInvoice();

  // Không chặn danh sách khi kiểm tra nền. Đổi công ty vẫn kiểm đúng phạm vi
  // nếu trang giữ nguyên sau khi đổi.
  const { data: actor } = useAuth();
  const { selectedOrganizationId } = useOrganization();
  const { mutate: checkOverdue } = useCheckOverdueInvoices();
  useEffect(() => {
    if (actor?.id && selectedOrganizationId) {
      checkOverdue({ actorId: actor.id, organizationId: selectedOrganizationId });
    }
  }, [actor?.id, selectedOrganizationId, checkOverdue]);

  // Pagination info
  const paginationInfo = useMemo(
    () => calculatePaginationInfo(page, pageSize, totalCount),
    [page, pageSize, totalCount],
  );

  // Statistics filters (derived from invoice filters) — phải truyền đủ
  // để stats cập nhật cùng với bảng khi user đổi bộ lọc.
  const statsFilters = useMemo(
    () => ({
      building_id: filters.building_id,
      building_ids: filters.building_ids,
      room_id:
        filters.room_ids?.length === 1
          ? filters.room_ids[0]
          : filters.room_ids?.length
            ? undefined
            : filters.room_id,
      // [A1] invoice_statistics_v3 (như v2) loại hoá đơn CANCELLED khỏi mọi tổng,
      // TRỪ khi được hỏi đích danh. Bảng dưới lọc theo view_status, nên phải
      // dịch view "Đã huỷ" thành p_status=CANCELLED — nếu không, chọn tab đó
      // sẽ ra bảng đầy hoá đơn nhưng thẻ thống kê toàn số 0.
      status:
        filters.status ??
        (filters.view_status === 'cancelled'
          ? ('CANCELLED' as InvoiceWithRelations['status'])
          : undefined),
      start_date: filters.date_range?.start,
      end_date: filters.date_range?.end,
      billing_month: filters.billing_month,
      payment_status: filters.payment_status,
    }),
    [filters],
  );

  // Handlers
  const handleFiltersChange = useCallback(
    (newFilters: InvoiceFilters) => {
      setFilters(newFilters);
      setPage(1);
      setSelectedIds([]);
    },
    [setPage],
  );

  // Chỉ cập nhật ô nhập; reset trang do effect trên debouncedSearch lo.
  const handleSearch = useCallback(
    (query: string) => {
      setSearchQuery(query);
    },
    [setSearchQuery],
  );

  // Bấm thẻ phương thức (TM/TK/TT/Cấn trừ) → lọc bảng theo method; bấm lại = bỏ lọc.
  const handleMethodCardClick = useCallback(
    (method: StatMethodKey) => {
      setFilters((prev) => ({
        ...prev,
        payment_method: prev.payment_method === method ? undefined : method,
      }));
      setPage(1);
      setSelectedIds([]);
    },
    [setPage],
  );

  const handleToggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }, []);

  const handleToggleSelectAll = useCallback(() => {
    const selectableIds = invoices
      .filter((inv) => inv.status !== 'CANCELLED' && (inv.paid_amount ?? 0) === 0)
      .map((inv) => inv.id);
    setSelectedIds((prev) => (prev.length === selectableIds.length ? [] : selectableIds));
  }, [invoices]);

  const handleEdit = useCallback((invoice: InvoiceWithRelations) => {
    setSelectedInvoice(invoice);
    setEditDialogOpen(true);
  }, []);

  const handleCancel = useCallback(
    (invoice: InvoiceWithRelations) => {
      if (confirm('Huỷ hoá đơn này? Hoá đơn sẽ chuyển vào mục "Đã huỷ" và có thể phục hồi khi cần.')) {
        cancelMutation.mutate(invoice.id);
      }
    },
    [cancelMutation],
  );

  const handleRecordPayment = useCallback((invoice: InvoiceWithRelations) => {
    setSelectedInvoice(invoice);
    setHopHoan(refundableIds.has(invoice.id));
    setPaymentDialogOpen(true);
  }, [refundableIds]);

  const handleViewDetail = useCallback((invoice: InvoiceWithRelations) => {
    setDetailInvoice(invoice);
    setDetailModalOpen(true);
  }, []);

  const handleViewHistory = useCallback(
    (invoice: InvoiceWithRelations) => {
      setSelectedInvoice(invoice);
      setHistoryDialogOpen(true);
    },
    [],
  );

  const handleViewPayments = useCallback(
    (invoice: InvoiceWithRelations) => {
      setSelectedInvoice(invoice);
      setPaymentsSummaryOpen(true);
    },
    [],
  );

  const handleRestore = useCallback(
    (invoice: InvoiceWithRelations) => {
      if (confirm(`Phục hồi hoá đơn ${invoice.invoice_number} về trạng thái Đã duyệt?`)) {
        restoreMutation.mutate(invoice.id);
      }
    },
    [restoreMutation],
  );

  const handleForceCancel = useCallback((invoice: InvoiceWithRelations) => {
    setForceDeleteTarget(invoice);
  }, []);

  const handleConfirmForceCancel = useCallback(() => {
    if (!forceDeleteTarget) return;
    forceCancelMutation.mutate(forceDeleteTarget.id, {
      onSuccess: () => setForceDeleteTarget(null),
    });
  }, [forceDeleteTarget, forceCancelMutation]);

  const handleBulkCancel = useCallback(() => {
    if (selectedIds.length === 0) return;
    if (confirm(`Huỷ ${selectedIds.length} hoá đơn đã chọn? Chúng sẽ chuyển vào mục "Đã huỷ" và có thể phục hồi khi cần.`)) {
      bulkCancelMutation.mutate(selectedIds, {
        onSuccess: result => {
          setCancelResults(result.failures);
          // Hoá đơn chưa rõ kết quả vẫn được chọn: lần bấm sau đọc trạng thái từng hoá đơn rồi mới huỷ tiếp.
          setSelectedIds(ids=>ids.filter(id=>!result.completedIds.includes(id)));
        },
      });
    }
  }, [selectedIds, bulkCancelMutation]);

  return (
    <MainLayout
      title="Quản lý Hoá đơn"
      subtitle="Quản lý hoá đơn và thanh toán"
      icon={Receipt}
    >
      <>
          {/* Statistics — bấm thẻ phương thức để lọc bảng theo TM/TK/TT/Cấn trừ */}
          <InvoiceStatsSummary
            filters={statsFilters}
            activeMethod={filters.payment_method ?? null}
            onMethodClick={handleMethodCardClick}
            onShowChange={() => setChangeModalOpen(true)}
            onShowDeposit={() => setDepositModalOpen(true)}
          />

          {/* Filters */}
          <InvoiceListFilters filters={filters} onFiltersChange={handleFiltersChange} />
          <div className="mb-3 flex flex-wrap justify-end gap-2">
            <InvoiceLossReportButton />
            <InvoiceRoundingReportButton billingMonth={filters.billing_month} buildingId={filters.building_id || (filters.building_ids?.length === 1 ? filters.building_ids[0] : undefined)} />
          </div>

          {/* Toolbar */}
          <InvoiceListToolbar
            selectedCount={selectedIds.length}
            searchQuery={searchQuery}
            onSearch={handleSearch}
            onAdd={() => setCreateDialogOpen(true)}
            onExcelMode={() => setExcelModeDialogOpen(true)}
            onBulkRecordPayment={() => setBulkPayDialogOpen(true)}
            onBulkCancel={handleBulkCancel}
            columnVisibility={columnVisibility}
            onToggleColumn={toggleColumn}
            onResetColumns={resetColumns}
            canCreate={canCreate}
            canRecordPayment={canRecordPayment}
            canCancel={canCancel}
          />

          {cancelResults.length>0 && <div role="alert" className="rounded border p-3 text-sm">{cancelResults.map(item=><p key={item.id}><a href={`/invoices/${item.id}`} className="underline">Mở hóa đơn</a>: {item.message}</p>)}</div>}
          {/* Table */}
          <div className="bg-white rounded-lg border">
            {isLoading ? (
              <LoadingState label="dữ liệu" variant="table" rows={8} className="px-2" onRetry={() => void refetch()} />
            ) : isError ? (
              // Phân biệt LỖI (RLS/timeout/5xx) vs RỖNG THẬT: trước đây hook nuốt lỗi
              // và rơi vào EmptyState "Chưa có hoá đơn" GIẢ. Nay hiện lỗi + nút thử lại.
              <div className="p-8 flex flex-col items-center gap-3 text-center">
                <AlertTriangle className="h-10 w-10 text-destructive" />
                <div className="font-medium">Không tải được danh sách hoá đơn</div>
                <div className="text-sm text-muted-foreground max-w-md break-words">
                  Chưa đủ dữ liệu để hiển thị hóa đơn. Tải lại danh sách để kiểm tra.
                </div>
                <Button variant="outline" onClick={() => refetch()}>Thử lại</Button>
              </div>
            ) : invoices.length === 0 ? (
              <EmptyState
                icon={Receipt}
                title="Chưa có hoá đơn nào"
                description="Hãy tạo hoá đơn đầu tiên để bắt đầu quản lý"
              />
            ) : (
              <>
                <InvoiceListTable
                  losses={losses.data?.latest}
                  invoices={invoices}
                  selectedIds={selectedIds}
                  onToggleSelect={handleToggleSelect}
                  onToggleSelectAll={handleToggleSelectAll}
                  onEdit={handleEdit}
                  onCancel={handleCancel}
                  onRecordPayment={handleRecordPayment}
                  onViewDetail={handleViewDetail}
                  onViewPayments={handleViewPayments}
                  onViewHistory={handleViewHistory}
                  // Phục hồi mở cho ai có quyền huỷ (RPC chỉ đòi invoices.edit)
                  // — bài học vụ Joey 31/08: tự bấm nhầm phải tự cứu được.
                  onRestore={losses.isSuccess && (ctx?.isSuper || canCancel) ? handleRestore : undefined}
                  onForceCancel={ctx?.isSuper ? handleForceCancel : undefined}
                  isSuper={!!ctx?.isSuper}
                  columnVisibility={columnVisibility}
                  canEdit={canEdit}
                  canCancel={canCancel}
                  canRecordPayment={canRecordPayment}
                  refundableIds={refundableIds}
                />
                <DataTablePagination
                  paginationInfo={paginationInfo}
                  onPageChange={setPage}
                  onPageSizeChange={setPageSize}
                  showPageSizeSelector
                  showItemCount
                />
              </>
            )}
          </div>
        </>

      {/* Dialogs */}
      <GenerateInvoiceDialog
        start={start}
        open={createDialogOpen && canCreate}
        onOpenChange={setCreateDialogOpen}
      />

      {selectedInvoice && (() => {
        const total = selectedInvoice.total_amount || 0;
        const paid = selectedInvoice.paid_amount || 0;
        const isRefund = total < 0 || paid > total || hopHoan;
        return isRefund ? (
          <RecordRefundDialog
            open={paymentDialogOpen}
            onOpenChange={setPaymentDialogOpen}
            invoice={selectedInvoice}
          />
        ) : (
          <RecordPaymentDialog
            open={paymentDialogOpen}
            onOpenChange={setPaymentDialogOpen}
            invoice={selectedInvoice}
          />
        );
      })()}

      {selectedInvoice && (
        <EditInvoiceDialog
          open={editDialogOpen}
          onOpenChange={setEditDialogOpen}
          invoice={selectedInvoice}
        />
      )}

      <ExcelInvoiceDialog
        open={excelModeDialogOpen}
        onOpenChange={setExcelModeDialogOpen}
      />

      <BulkRecordPaymentDialog
        open={bulkPayDialogOpen}
        onOpenChange={setBulkPayDialogOpen}
      />

      <PaymentsSummaryDialog
        open={paymentsSummaryOpen}
        onOpenChange={setPaymentsSummaryOpen}
        invoice={selectedInvoice}
      />

      <InvoiceHistoryDialog
        open={historyDialogOpen}
        onOpenChange={setHistoryDialogOpen}
        invoice={selectedInvoice}
      />

      <SuperAdminForceDeleteDialog
        open={!!forceDeleteTarget}
        onOpenChange={(open) => {
          if (!open) setForceDeleteTarget(null);
        }}
        invoice={forceDeleteTarget}
        onConfirm={handleConfirmForceCancel}
        isPending={forceCancelMutation.isPending}
      />

      {/* Xem chi tiết hoá đơn — modal full-screen (giữ nguyên bộ lọc danh sách) */}
      <InvoiceDetailModal
        invoiceId={detailInvoice?.id ?? null}
        title={detailInvoice ? getInvoiceTitle(detailInvoice) : ''}
        open={detailModalOpen}
        onOpenChange={setDetailModalOpen}
      />

      {/* Thống kê tiền thối / cọc — theo phạm vi lọc hiện tại */}
      <ChangeBreakdownDialog
        open={changeModalOpen}
        onOpenChange={setChangeModalOpen}
        filters={statsFilters}
      />
      <DepositBreakdownDialog
        open={depositModalOpen}
        onOpenChange={setDepositModalOpen}
        filters={statsFilters}
      />
    </MainLayout>
  );
};

// Mobile (≤767px): trang app full-screen riêng (warm-neutral).
export default function InvoicesPage() {
  const isPhone = usePhoneViewport();
  if (isPhone) {
    return (
      <Suspense fallback={null}>
        <InvoicesMobilePage />
      </Suspense>
    );
  }
  return <InvoicesDesktopPage />;
}
