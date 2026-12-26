import { useState, useCallback, lazy, Suspense } from "react";
import { lazyPhonePage } from "@/lib/lazyWithRetry";
import { usePhoneViewport } from "@/hooks/use-mobile";
import MainLayout from "@/components/layout/MainLayout";
import { Button } from "@/components/ui/button";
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
import { Gauge, Plus, FileSpreadsheet, Camera } from "lucide-react";
import { MeterReadingStats } from "@/components/meter-readings/MeterReadingStats";
import {
  MeterReadingFiltersBar,
  type MeterReadingFilters,
} from "@/components/meter-readings/MeterReadingFilters";
import MeterReadingList from "@/components/meter-readings/MeterReadingList";
import MeterReadingActions from "@/components/meter-readings/MeterReadingActions";
import MeterReadingForm from "@/components/meter-readings/MeterReadingForm";
import { useMeterReadingDialog } from "@/components/meter-readings/useMeterReadingDialog";
import MeterReadingImportDialog from "@/components/meter-readings/MeterReadingImportDialog";
import { QueryRegion } from '@/components/errors/QueryRegion';
import {
  useMeterReadingsList,
  useDeleteMeterReading,
  type MeterReadingDetailed,
} from "@/hooks/useMeterReadings";
import { usePagination } from "@/hooks/usePagination";
import { usePersistedState } from "@/hooks/usePersistedState";

const currentMonth = new Date().toISOString().slice(0, 7);
const MeterCaptureDialog = lazy(() => import('@/components/meter-readings/capture/MeterCaptureDialog'));

const MeterReadingsDesktop = () => {
  // --- Filters ---
  const [filters, setFilters] = usePersistedState<MeterReadingFilters>("flt:meter-readings:filters", {
    building_id: null,
    room_id: null,
    meter_type: null,
    month: currentMonth,
    status: null,
  });

  // --- Selection ---
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // --- Dialogs ---
  const { start, isFormOpen, setIsFormOpen } = useMeterReadingDialog(filters);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isCaptureOpen, setIsCaptureOpen] = useState(false);
  const [hasCaptureOpened, setHasCaptureOpened] = useState(false);
  const [editingReading, setEditingReading] =
    useState<MeterReadingDetailed | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);

  // --- Pagination ---
  const pagination = usePagination(20);

  // --- Data hooks ---
  const readingsQuery = useMeterReadingsList(
    {
      building_id: filters.building_id ?? undefined,
      room_id: filters.room_id ?? undefined,
      meter_type: filters.meter_type ?? undefined,
      month: filters.month || undefined,
      status: filters.status ?? undefined,
    },
    { page: pagination.page, pageSize: pagination.pageSize }
  );
  const { data: listResult, isLoading } = readingsQuery;

  const readings = listResult?.data ?? [];
  const totalCount = listResult?.totalCount ?? 0;

  // --- Mutation hooks ---
  const deleteMutation = useDeleteMeterReading();

  // --- Handlers ---
  const handleFiltersChange = useCallback(
    (newFilters: MeterReadingFilters) => {
      setFilters(newFilters);
      setSelectedIds([]);
      pagination.setPage(1);
    },
    [pagination]
  );

  const handleEdit = useCallback((reading: MeterReadingDetailed) => {
    setEditingReading(reading);
    setIsFormOpen(true);
  }, [setIsFormOpen]);

  const handleFormClose = useCallback((open: boolean) => {
    setIsFormOpen(open);
    if (!open) setEditingReading(null);
  }, [setIsFormOpen]);

  const handleDelete = useCallback((id: string) => {
    setDeleteTarget(id);
  }, []);

  const confirmDelete = useCallback(() => {
    if (deleteTarget) {
      deleteMutation.mutate(deleteTarget, {
        onSuccess: () => {
          setSelectedIds((prev) => prev.filter((id) => id !== deleteTarget));
        },
      });
    }
    setDeleteTarget(null);
  }, [deleteTarget, deleteMutation]);

  const handleClearSelection = useCallback(() => {
    setSelectedIds([]);
  }, []);

  return (
    <MainLayout title="Ghi chỉ số" subtitle="Tài chính → Ghi chỉ số" icon={Gauge}>
      {/* Chủ chốt 02/10/2026: nút, thẻ số (tự có khối xám), bộ lọc hiện ngay; chỉ danh sách
          chờ. Bộ lọc từng nằm trong vùng chờ: đổi lọc ⇒ cả bộ lọc thành khung chờ. */}
      <div className="space-y-4">
        {/* Header: Action buttons */}
        <div className="flex items-center justify-end gap-2">
          <Button variant="outline" onClick={() => { setHasCaptureOpened(true); setIsCaptureOpen(true); }}>
            <Camera className="h-4 w-4 mr-2" />Chụp đồng hồ / QR
          </Button>
          <Button variant="outline" onClick={() => setIsImportOpen(true)}>
            <FileSpreadsheet className="h-4 w-4 mr-2" />
            Import
          </Button>
          <Button onClick={() => setIsFormOpen(true)}>
            <Plus className="h-4 w-4 mr-2" />
            Thêm chỉ số
          </Button>
        </div>

        {/* Stats */}
        <MeterReadingStats
          buildingId={filters.building_id ?? undefined}
          month={filters.month}
        />

        {/* Filters */}
        <MeterReadingFiltersBar filters={filters} onChange={handleFiltersChange} />

        {/* Bulk Actions */}
        <MeterReadingActions
          selectedIds={selectedIds}
          onClearSelection={handleClearSelection}
        />

        {/* List */}
        <QueryRegion label="danh sách chỉ số công tơ" queries={[readingsQuery]} skeleton="table" rows={8}>
        <MeterReadingList
          readings={readings}
          isLoading={isLoading}
          selectedIds={selectedIds}
          onSelectionChange={setSelectedIds}
          onEdit={handleEdit}
          onDelete={handleDelete}
          pagination={pagination}
          totalCount={totalCount}
        />
        </QueryRegion>
      </div>

      {/* Form Dialog */}
      {hasCaptureOpened && <Suspense fallback={null}><MeterCaptureDialog open={isCaptureOpen} onOpenChange={setIsCaptureOpen} month={filters.month} /></Suspense>}
      <MeterReadingForm
        open={isFormOpen}
        onOpenChange={handleFormClose}
        reading={editingReading}
        start={start}
      />

      {/* Import Dialog */}
      <MeterReadingImportDialog
        open={isImportOpen}
        onOpenChange={setIsImportOpen}
      />

      {/* Single Delete Confirmation */}
      <AlertDialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Xác nhận xoá</AlertDialogTitle>
            <AlertDialogDescription>
              Bạn có chắc chắn muốn xoá chỉ số này không?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Hủy</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete} className="bg-red-600 hover:bg-red-700">
              Xoá
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </MainLayout>
  );
};

const MeterReadingsMobilePage = lazyPhonePage(() => import("./MeterReadingsMobilePage"));

export default function MeterReadingsPage() {
  const isPhone = usePhoneViewport();
  if (isPhone)
    return (
      <Suspense fallback={null}>
        <MeterReadingsMobilePage />
      </Suspense>
    );
  return <MeterReadingsDesktop />;
}
