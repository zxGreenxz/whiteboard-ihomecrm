import { actionErrorMessage } from '@/lib/actionFeedback';
import { useEffect, useMemo, useRef, useState, lazy, Suspense } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import MainLayout from "@/components/layout/MainLayout";
import { ClipboardList, Plus, SlidersHorizontal, Search, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SkeletonBar } from "@/components/loading/LoadingState";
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
import { useJobs, useDeleteJob } from "@/hooks/useJobs";
import { useAuth } from "@/hooks/useAuth";
import { useIsMobile, usePhoneViewport } from "@/hooks/use-mobile";
import { usePagination } from "@/hooks/usePagination";
import { usePersistedState } from "@/hooks/usePersistedState";
import { paginateJobs } from "@/lib/jobValidation";
import { TaskStatusStats } from "@/components/tasks/TaskStatusStats";
import { TaskFiltersPanel } from "@/components/tasks/TaskFiltersPanel";
import TaskTable from "@/components/tasks/TaskTable";
import TaskSortMenu from "@/components/tasks/TaskSortMenu";
import TaskCreateDialog from "@/components/tasks/TaskCreateDialog";
import TaskDetailDialog from "@/components/tasks/TaskDetailDialog";
import TaskEditDialog from "@/components/tasks/TaskEditDialog";
import TaskNotesDialog from "@/components/tasks/TaskNotesDialog";
import TaskCompleteDialog from "@/components/tasks/TaskCompleteDialog";
import type { TaskFilters, JobWithRelations } from "@/types/jobs";
import { defaultTaskFilters } from "@/types/jobs";
import { sortJobs, defaultTaskSort, type TaskSort } from "@/lib/taskSort";

const TasksMobilePage = lazy(() => import("./TasksMobilePage"));

type TaskTab = "ALL" | "MINE" | "WATCHING";
type StatusFilter = "IN_PROGRESS" | "COMPLETED" | null;

// Mobile (≤767px): màn hình app full-screen riêng (TasksMobilePage), khởi tạo
// đồng bộ để không nháy/không mount query desktop. Desktop giữ nguyên bên dưới.
export default function TaskManagementPage({ onBack }: { onBack?: () => void }) {
  const [params] = useSearchParams();
  const isPhone = usePhoneViewport();
  // /tasks và mọi thông báo cũ đều mở đúng danh sách bên trong Hôm nay.
  if (!onBack) {
    const next = new URLSearchParams(params);
    next.set("phieu", "1");
    return <Navigate replace to={`/my-day?${next}`} />;
  }
  if (isPhone) {
    return (
      <Suspense fallback={null}>
        <TasksMobilePage onBack={onBack} />
      </Suspense>
    );
  }
  return <TaskManagementDesktopPage onBack={onBack} />;
}

function TaskManagementDesktopPage({ onBack }: { onBack: () => void }) {
  const { data: authUser } = useAuth();
  const isMobile = useIsMobile();
  const [searchParams, setSearchParams] = useSearchParams();
  // State management
  const [searchQuery, setSearchQuery] = usePersistedState("flt:tasks:search", "");
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = usePersistedState<TaskFilters>("flt:tasks:filters", defaultTaskFilters);
  const [appliedFilters, setAppliedFilters] = usePersistedState<TaskFilters>("flt:tasks:applied", defaultTaskFilters);
  const [activeTab, setActiveTab] = usePersistedState<TaskTab>("flt:tasks:tab", "ALL");
  // Mặc định chỉ hiển thị phiếu chưa hoàn thành (đang làm + trễ hẹn).
  // Click vào stat card sẽ chuyển sang IN_PROGRESS hoặc COMPLETED.
  const [statusFilter, setStatusFilter] = usePersistedState<StatusFilter>("flt:tasks:status", "IN_PROGRESS");
  const [sort, setSort] = usePersistedState<TaskSort>("flt:tasks:sort", defaultTaskSort);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [selectedJob, setSelectedJob] = useState<JobWithRelations | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isNotesOpen, setIsNotesOpen] = useState(false);
  const [completeTarget, setCompleteTarget] = useState<JobWithRelations | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const pagination = usePagination(isMobile ? 50 : 20);

  // Data hooks

  const { data: allJobs = [], isLoading, isError, error, refetch } = useJobs(appliedFilters);
  const deleteJob = useDeleteJob();

  // ── Deep-link `/tasks?job=<uuid>` (thông báo "Việc mới được giao cho bạn") ──
  // useJobs kéo HẾT dòng trong cửa sổ (fetchAllRows), phân trang 20 là
  // client-side ⇒ chỉ cần tìm trong allJobs rồi mở dialog chi tiết; không cần
  // hook mới. Việc nằm ngoài cửa sổ 90 ngày (hoặc bị bộ lọc đã lưu cắt) thì
  // báo nhẹ chứ không để người dùng bấm vào một trang im lặng.
  const handledJobParamRef = useRef<string | null>(null);
  useEffect(() => {
    const jobId = searchParams.get("job");
    if (!jobId) {
      handledJobParamRef.current = null;
      return;
    }
    // Chưa tải xong / lỗi mạng: giữ nguyên param, effect chạy lại khi có dữ liệu.
    if (isLoading || isError) return;
    if (handledJobParamRef.current === jobId) return;
    handledJobParamRef.current = jobId;

    const job = (allJobs as JobWithRelations[]).find((j) => j.id === jobId) ?? null;
    if (job) {
      setSelectedJob(job);
      setIsDetailOpen(true);
    } else {
      toast.info("Không tìm thấy công việc trong danh sách đang xem", {
        description: "Việc có thể đã quá 90 ngày hoặc bị bộ lọc hiện tại loại ra.",
      });
    }

    const next = new URLSearchParams(searchParams);
    next.delete("job");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, allJobs, isLoading, isError]);

  const myUserId = authUser?.id ?? null;
  const q = searchQuery.trim().toLowerCase();

  // Gom 5 lượt .filter() trên allJobs (tab + 2 đếm tab + trạng thái + tìm kiếm)
  // vào 1 useMemo — trước đây chạy lại mỗi render (mỗi phím gõ, mở/đóng dialog).
  const { tabFiltered, tabCounts, searchFiltered } = useMemo(() => {
    const jobs = allJobs as JobWithRelations[];

    // Tab filter
    // - MINE: phiếu mà mình là người thực hiện (assignee_id = me)
    // - WATCHING: phiếu KHÔNG giao cho mình (mình đang theo dõi/giám sát).
    //   Super admin thấy hết qua RLS bypass nên tab này bao gồm cả phiếu do user khác tạo.
    //   Staff thường chỉ thấy phiếu mình tạo/được giao → tab này tự thu hẹp về "mình tạo cho người khác".
    const isAssignedToMe = (job: JobWithRelations) =>
      !!myUserId &&
      (job.assignee_id === myUserId || job.profiles?.id === myUserId);
    const isWatching = (job: JobWithRelations) => !!myUserId && !isAssignedToMe(job);

    const tabFiltered = jobs.filter((job) => {
      if (activeTab === "MINE") return isAssignedToMe(job);
      if (activeTab === "WATCHING") return isWatching(job);
      return true;
    });

    const tabCounts = {
      ALL: jobs.length,
      MINE: jobs.filter(isAssignedToMe).length,
      WATCHING: jobs.filter(isWatching).length,
    };

    // Status filter (từ stat card click)
    const statusFiltered = tabFiltered.filter((job) => {
      if (statusFilter === null) return true;
      return job.status === statusFilter;
    });

    // Search filter: title + code + assignee (cả tên có profile và tên text)
    const searchFiltered = q
      ? statusFiltered.filter((job) => {
          const assigneeName = (
            job.profiles?.full_name ||
            job.assignee_name ||
            ""
          ).toLowerCase();
          return (
            job.title.toLowerCase().includes(q) ||
            job.code.toLowerCase().includes(q) ||
            assigneeName.includes(q)
          );
        })
      : statusFiltered;

    return { tabFiltered, tabCounts, searchFiltered };
  }, [allJobs, myUserId, activeTab, statusFilter, q]);

  // Sắp xếp SAU khi lọc, TRƯỚC khi cắt trang — nếu không thì mỗi trang tự sắp
  // riêng và người dùng thấy thứ tự vỡ khi lật trang.
  const sortedJobs = useMemo(() => sortJobs(searchFiltered, sort), [searchFiltered, sort]);

  // Client-side pagination
  const { data: paginatedData, total: totalCount } = paginateJobs(
    sortedJobs,
    pagination.page,
    pagination.pageSize
  );

  // Handlers
  const handleViewDetail = (job: JobWithRelations) => {
    setSelectedJob(job);
    setIsDetailOpen(true);
  };

  const handleRequestComplete = (job: JobWithRelations) => {
    setCompleteTarget(job);
  };

  const handleEdit = (job: JobWithRelations) => {
    setSelectedJob(job);
    setIsDetailOpen(false);
    setIsEditOpen(true);
  };

  const handleAddNotes = (job: JobWithRelations) => {
    setSelectedJob(job);
    setIsDetailOpen(false);
    setIsNotesOpen(true);
  };

  const handleDelete = (id: string) => {
    setDeleteTarget(id);
  };

  const handleConfirmDelete = () => {
    if (deleteTarget) {
      deleteJob.mutate(deleteTarget);
      setDeleteTarget(null);
    }
  };

  const handleApplyFilters = () => {
    setAppliedFilters(filters);
    pagination.setPage(1);
  };

  const handleClearFilters = () => {
    setFilters(defaultTaskFilters);
    setAppliedFilters(defaultTaskFilters);
    pagination.setPage(1);
  };

  const handleSearchChange = (query: string) => {
    setSearchQuery(query);
    pagination.setPage(1);
  };

  const handleSortChange = (next: TaskSort) => {
    setSort(next);
    pagination.setPage(1);
  };

  const handleStatusCardClick = (status: "IN_PROGRESS" | "COMPLETED") => {
    setStatusFilter((prev) => (prev === status ? null : status));
    pagination.setPage(1);
  };

  // Shared dialogs (desktop + mobile)
  const dialogs = (
    <>
      <TaskCreateDialog
        open={isCreateOpen}
        onOpenChange={setIsCreateOpen}
        onSuccess={() => setIsCreateOpen(false)}
      />
      <TaskDetailDialog
        open={isDetailOpen}
        onOpenChange={(open) => {
          setIsDetailOpen(open);
          if (!open) setSelectedJob(null);
        }}
        job={selectedJob}
        gateAutoInspection
        onComplete={() => {
          if (selectedJob) handleRequestComplete(selectedJob);
        }}
        onEdit={() => {
          if (selectedJob) handleEdit(selectedJob);
        }}
        onAddNotes={() => {
          if (selectedJob) handleAddNotes(selectedJob);
        }}
        onDelete={
          isMobile
            ? () => {
                if (selectedJob) {
                  setIsDetailOpen(false);
                  handleDelete(selectedJob.id);
                }
              }
            : undefined
        }
      />
      <TaskEditDialog
        open={isEditOpen}
        onOpenChange={(open) => {
          setIsEditOpen(open);
          if (!open) setSelectedJob(null);
        }}
        job={selectedJob}
        onSuccess={() => {
          setIsEditOpen(false);
          setSelectedJob(null);
        }}
      />
      <TaskNotesDialog
        open={isNotesOpen}
        onOpenChange={(open) => {
          setIsNotesOpen(open);
          if (!open) setSelectedJob(null);
        }}
        job={selectedJob}
        onSuccess={() => {
          setIsNotesOpen(false);
          setSelectedJob(null);
        }}
      />
      <TaskCompleteDialog
        open={!!completeTarget}
        onOpenChange={(open) => {
          if (!open) setCompleteTarget(null);
        }}
        job={completeTarget}
        onSuccess={() => {
          setCompleteTarget(null);
          setIsDetailOpen(false);
          setSelectedJob(null);
        }}
      />
      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Xác nhận xoá</AlertDialogTitle>
            <AlertDialogDescription>
              Bạn có chắc chắn muốn xoá công việc này không?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Huỷ</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDelete}
              className="bg-red-500 hover:bg-red-600 text-white"
            >
              Xoá
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );

  // ============== DESKTOP LAYOUT ==============
  return (
    <MainLayout
      title="Hôm nay · Tất cả phiếu"
      subtitle="Tra cứu, lọc và xử lý công việc"
      icon={ClipboardList}
    >
      <Button variant="outline" className="mb-3" onClick={onBack}>← Về bảng Hôm nay</Button>
      {/* Tabs — match Resident "Tất cả / Việc của tôi / Đang theo dõi" */}
      <div className="flex items-center gap-1 mb-4 border-b">
        {([
          ["ALL", "Tất cả"],
          ["MINE", "Việc của tôi"],
          ["WATCHING", "Đang theo dõi"],
        ] as const).map(([key, label]) => {
          const active = activeTab === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => {
                setActiveTab(key as TaskTab);
                pagination.setPage(1);
              }}
              className={`relative px-4 py-2 text-sm font-medium transition-colors flex items-center gap-2 ${
                active
                  ? "text-primary border-b-2 border-primary -mb-px"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {label}
              <span
                className={`inline-flex items-center rounded-full px-1.5 text-xs ${
                  active
                    ? "bg-red-100 text-red-600"
                    : "bg-zinc-100 text-zinc-600"
                }`}
              >
                {/* Đang tải lần đầu: vạch xám thay vì "0" — chủ chốt 02/10/2026. */}
                {isLoading ? (
                  <span className="ld-appear inline-flex py-1" aria-hidden="true">
                    <SkeletonBar className="h-2.5" style={{ width: '0.9rem' }} />
                  </span>
                ) : tabCounts[key]}
              </span>
            </button>
          );
        })}
      </div>

      {/* Stats */}
      <TaskStatusStats
              jobs={tabFiltered}
              activeFilter={statusFilter}
              onFilterChange={handleStatusCardClick}
              loading={isLoading}
            />

      {/* Toolbar */}
      <div className="flex items-center justify-between mt-4 mb-4">
        <div className="flex items-center gap-2 min-w-0 flex-1 mr-3">
          <div className="relative flex-1 min-w-0 max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Tìm theo mã, công việc, người thực hiện..."
              value={searchQuery}
              onChange={(e) => handleSearchChange(e.target.value)}
              className="pl-9 h-9"
            />
          </div>
          <TaskSortMenu value={sort} onChange={handleSortChange} />
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            className="h-9 w-9"
            onClick={() => setShowFilters(!showFilters)}
          >
            <SlidersHorizontal className="h-4 w-4" />
          </Button>
          <Button
            className="bg-green-600 hover:bg-green-700 text-white"
            onClick={() => setIsCreateOpen(true)}
          >
            <Plus className="h-4 w-4 mr-1" />
            Thêm công việc
          </Button>
        </div>
      </div>

      {/* Filters Panel (collapsible) */}
      {showFilters && (
        <div className="mb-4">
          <TaskFiltersPanel
            filters={filters}
            onChange={setFilters}
            onApply={handleApplyFilters}
            onClear={handleClearFilters}
          />
        </div>
      )}

      {/* Table */}
      {isError ? (
        <div className="p-8 flex flex-col items-center gap-3 text-center border rounded-lg bg-white">
          <AlertTriangle className="h-10 w-10 text-destructive" />
          <div className="font-medium">Không tải được danh sách công việc</div>
          <div className="text-sm text-muted-foreground max-w-md break-words">
            {actionErrorMessage(error,"Chưa tải được danh sách công việc")}
          </div>
          <Button variant="outline" onClick={() => refetch()}>Thử lại</Button>
        </div>
      ) : (
        <TaskTable
          data={paginatedData}
          isLoading={isLoading}
          onViewDetail={handleViewDetail}
          onComplete={handleRequestComplete}
          onEdit={handleEdit}
          onAddNotes={handleAddNotes}
          onDelete={handleDelete}
          pagination={{
            page: pagination.page,
            pageSize: pagination.pageSize,
            onPageChange: pagination.setPage,
            onPageSizeChange: pagination.setPageSize,
          }}
          totalCount={totalCount}
        />
      )}

      {dialogs}
    </MainLayout>
  );
}
