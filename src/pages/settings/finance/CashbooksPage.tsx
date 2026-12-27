import { QueryRegion } from '@/components/errors/QueryRegion';
import { useCallback, useState, lazy, Suspense } from "react";
import { lazyPhonePage } from "@/lib/lazyWithRetry";
import { useSearchParams } from "react-router-dom";
import { usePhoneViewport } from "@/hooks/use-mobile";
import MainLayout from "@/components/layout/MainLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import { ArrowLeftRight, Plus, Search, Wallet } from "lucide-react";
import {
  useCashbookClosingLabel,
  useAccountsWithBalance,
  useDeleteAccount,
  type AccountWithBalance,
} from "@/hooks/useAccounts";
import { usePagination } from "@/hooks/usePagination";
import { usePersistedState } from "@/hooks/usePersistedState";
import { useIsMobile } from "@/hooks/use-mobile";
import CashbookList from "@/components/cashbooks/CashbookList";
import CashbookListMobile from "@/components/cashbooks/CashbookListMobile";
import CashbookForm from "@/components/cashbooks/CashbookForm";
import CloseCashbookDialog from "@/components/cashbooks/CloseCashbookDialog";
import ReopenCashbookDialog from "@/components/cashbooks/ReopenCashbookDialog";
import ConfirmCashbookClosingDialog from "@/components/cashbooks/ConfirmCashbookClosingDialog";
import CashbookClosingInbox from "@/components/cashbooks/CashbookClosingInbox";
import CashbookYearEndClosing from "@/components/cashbooks/CashbookYearEndClosing";
import {
  useCashbookCloseConfirmers,
  useCashbookClosingDeepLink,
} from "@/hooks/useCashbookClosing";
import CashbookDetailDialog from "@/components/cashbooks/CashbookDetailDialog";
import ReceivingCashbookSettings from "@/components/cashbooks/ReceivingCashbookSettings";
import { useCanManageReceivingCashbooks } from "@/hooks/useCanManageReceivingCashbooks";
import { deferDialog } from "@/lib/deferDialog";

const ChuyenTienDialog = deferDialog(() => import("@/components/cashbooks/ChuyenTienDialog"));

// Tab "Sổ nhận tiền" (đợt 1 sửa phiếu) điều khiển bằng `?tab=` như Cài đặt chung,
// để câu báo "nhờ chủ công ty cài ở Sổ nhận tiền" trỏ thẳng vào được.
const TAB_DANH_SACH = "danh-sach";
const TAB_SO_NHAN_TIEN = "so-nhan-tien";

const CashbooksDesktop = () => {
  const isMobile = useIsMobile();
  const pagination = usePagination(isMobile ? 50 : 10);
  const [searchQuery, setSearchQuery] = usePersistedState("flt:cashbooks:searchQuery", "");
  const [searchInput, setSearchInput] = usePersistedState("flt:cashbooks:search", "");

  const accountsQuery = useAccountsWithBalance({
    page: pagination.page,
    pageSize: pagination.pageSize,
    searchQuery,
  });
  const {data,isLoading} = accountsQuery;
  const rows = data?.data ?? [];
  const totalCount = data?.totalCount ?? 0;

  const deleteMut = useDeleteAccount();

  const [formOpen, setFormOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [editing, setEditing] = useState<AccountWithBalance | null>(null);
  // Đợt 6 — nghi thức chốt & bàn giao thay cho khoá/mở khoá tay.
  const [closeOpen, setCloseOpen] = useState(false);
  const [closeTarget, setCloseTarget] = useState<AccountWithBalance | null>(null);
  const [reopenTarget, setReopenTarget] = useState<AccountWithBalance | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [detailAcc, setDetailAcc] = useState<AccountWithBalance | null>(null);

  const handleAdd = useCallback(() => {
    setEditing(null);
    setFormOpen(true);
  }, []);

  const handleView = useCallback((acc: AccountWithBalance) => {
    setDetailAcc(acc);
  }, []);

  const handleEdit = useCallback((acc: AccountWithBalance) => {
    setEditing(acc);
    setFormOpen(true);
  }, []);

  // ── PA4 deep-link từ thông báo ──────────────────────────────────────
  // `?close=<id>` (E6a "đã bàn giao xong — chốt sổ?") và `?confirm=<id>` (E6b).
  const [deepLinkBookId, setDeepLinkBookId] = useState<string | null>(null);
  const [confirmRequestId, setConfirmRequestId] = useState<string | null>(null);

  useCashbookClosingDeepLink({
    onClose: useCallback((id: string) => {
      setCloseTarget(null);
      setDeepLinkBookId(id);
      setCloseOpen(true);
    }, []),
    onConfirm: useCallback((id: string) => setConfirmRequestId(id), []),
  });

  const closeBookId = closeTarget?.id ?? deepLinkBookId;
  const closeBook = closeTarget ?? rows.find((row) => row.id === deepLinkBookId);
  const { data: label } = useCashbookClosingLabel(!closeBook && !isLoading ? deepLinkBookId : null);
  const closeBookMeta = closeBook ?? label;

  const { data: confirmers } = useCashbookCloseConfirmers(closeBookId ?? null);

  const handleClose = useCallback((acc: AccountWithBalance) => {
    setDeepLinkBookId(null);
    setCloseTarget(acc);
    setCloseOpen(true);
  }, []);

  const confirmDelete = useCallback(async () => {
    if (!deleteId) return;
    await deleteMut.mutateAsync(deleteId);
    setDeleteId(null);
  }, [deleteId, deleteMut]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSearchQuery(searchInput.trim());
    pagination.setPage(1);
  };

  // Chỉ chủ công ty / super admin thấy tab "Sổ nhận tiền" (cờ hiển thị — RPC mới
  // là hàng rào). Người khác mở `?tab=so-nhan-tien` vẫn chỉ thấy danh sách sổ.
  const { allowed: canManageReceiving } = useCanManageReceivingCashbooks();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab =
    canManageReceiving && searchParams.get("tab") === TAB_SO_NHAN_TIEN ? TAB_SO_NHAN_TIEN : TAB_DANH_SACH;
  const handleTabChange = (value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value === TAB_SO_NHAN_TIEN) next.set("tab", value);
    else next.delete("tab");
    // replace: đổi tab không đẻ thêm mục lịch sử — bấm Back phải rời trang.
    setSearchParams(next, { replace: true });
  };

  const danhSachSoQuy = (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={handleAdd}>
          <Plus className="h-4 w-4 mr-2" />
          Thêm sổ quỹ
        </Button>
        <Button variant="outline" onClick={() => setTransferOpen(true)}>
          <ArrowLeftRight className="h-4 w-4 mr-2" />
          Chuyển tiền nội bộ
        </Button>
        <CashbookYearEndClosing />

        <form
          onSubmit={handleSearchSubmit}
          className="relative min-w-48 flex-1 max-w-sm ml-auto"
        >
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Tìm theo mã hoặc tên sổ quỹ..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="pl-9"
          />
        </form>
      </div>

      <CashbookClosingInbox autoOpenRequestId={confirmRequestId} />

      <QueryRegion label="danh sách và số dư sổ quỹ" queries={[accountsQuery]} skeleton="table" rows={8}>
      <CashbookList
        rows={rows}
        isLoading={isLoading}
        totalCount={totalCount}
        pagination={pagination}
        onView={handleView}
        onEdit={handleEdit}
        onDelete={(id) => setDeleteId(id)}
        onClose={handleClose}
        onReopen={setReopenTarget}
      />
      </QueryRegion>
    </div>
  );

  return (
    <MainLayout
      title="Sổ quỹ"
      subtitle="Tài chính → Sổ quỹ"
      icon={Wallet}
    >
      {isMobile ? (
        <div className="-mx-4 -my-4 sm:-mx-6 sm:-my-6 bg-zinc-50 min-h-[calc(100vh-120px)]">
          <form
            onSubmit={handleSearchSubmit}
            className="px-3 pt-3 flex items-center gap-2"
          >
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Tìm mã hoặc tên sổ quỹ..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="pl-9 h-10 bg-white"
              />
            </div>
          </form>

          <div className="px-3 pt-3 space-y-3">
            <CashbookYearEndClosing className="w-full" />
            <CashbookClosingInbox autoOpenRequestId={confirmRequestId} />
          </div>

          <QueryRegion label="danh sách và số dư sổ quỹ" queries={[accountsQuery]} skeleton="list" rows={5}>
          <CashbookListMobile
            rows={rows}
            isLoading={isLoading}
            onView={handleView}
            onEdit={handleEdit}
            onDelete={(id) => setDeleteId(id)}
            onClose={handleClose}
            onReopen={setReopenTarget}
          />
          </QueryRegion>

          {totalCount > pagination.pageSize && (
            <div className="px-3 pb-2 text-center text-xs text-muted-foreground">
              {rows.length} / {totalCount} sổ quỹ
              {pagination.page * pagination.pageSize < totalCount && (
                <button
                  className="ml-2 text-blue-600 font-medium"
                  onClick={() => pagination.setPage(pagination.page + 1)}
                >
                  Xem thêm →
                </button>
              )}
            </div>
          )}

          {/* Mobile FAB */}
          <button
            type="button"
            aria-label="Thêm sổ quỹ"
            onClick={handleAdd}
            className="fixed right-4 z-40 w-14 h-14 rounded-full bg-blue-600 text-white shadow-xl grid place-items-center active:scale-95 transition-transform"
            style={{ bottom: "calc(72px + env(safe-area-inset-bottom, 0px))" }}
          >
            <Plus className="h-6 w-6" />
          </button>
        </div>
      ) : canManageReceiving ? (
        <Tabs value={activeTab} onValueChange={handleTabChange} className="space-y-4">
          <TabsList>
            <TabsTrigger value={TAB_DANH_SACH}>Danh sách sổ quỹ</TabsTrigger>
            <TabsTrigger value={TAB_SO_NHAN_TIEN}>Sổ nhận tiền</TabsTrigger>
          </TabsList>
          <TabsContent value={TAB_DANH_SACH} className="mt-0">
            {danhSachSoQuy}
          </TabsContent>
          <TabsContent value={TAB_SO_NHAN_TIEN} className="mt-0">
            <ReceivingCashbookSettings />
          </TabsContent>
        </Tabs>
      ) : (
        danhSachSoQuy
      )}

      <CashbookDetailDialog
        open={!!detailAcc}
        onOpenChange={(o) => {
          if (!o) setDetailAcc(null);
        }}
        account={detailAcc}
        onEdit={handleEdit}
        onDelete={(id) => setDeleteId(id)}
        onReopenHistory={setReopenTarget}
      />

      <ReopenCashbookDialog
        open={!!reopenTarget}
        onOpenChange={(open) => { if (!open) setReopenTarget(null); }}
        cashbookId={reopenTarget?.id ?? null}
        cashbookName={reopenTarget?.name}
      />

      <ChuyenTienDialog open={transferOpen} onOpenChange={setTransferOpen} />
      <CashbookForm
        open={formOpen}
        onOpenChange={(o) => {
          setFormOpen(o);
          if (!o) setEditing(null);
        }}
        account={editing}
      />

      <CloseCashbookDialog
        open={closeOpen}
        onOpenChange={(o) => {
          setCloseOpen(o);
          if (!o) {
            setCloseTarget(null);
            setDeepLinkBookId(null);
          }
        }}
        cashbookId={closeBookId ?? null}
        cashbookName={closeBookMeta?.name ?? null}
        bankName={closeBookMeta?.bank_name ?? null}
        candidates={confirmers ?? []}
      />

      <AlertDialog
        open={!!deleteId}
        onOpenChange={(o) => {
          if (!o) setDeleteId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Xác nhận xoá sổ quỹ</AlertDialogTitle>
            <AlertDialogDescription>
              Bạn đang thực hiện thao tác xoá sổ quỹ.
              Việc này có thể ảnh hưởng đến các phiếu thu/chi đang gắn vào
              sổ quỹ này. Bạn có chắc chắn muốn xoá không?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Huỷ</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleteMut.isPending} onClick={(event) => {event.preventDefault(); void confirmDelete().catch(() => { /* useDeleteAccount owns feedback; keep confirmation open. */ });}}
              className="bg-red-600 hover:bg-red-700"
            >
              Xoá
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </MainLayout>
  );
};

const BankCashbooks = lazy(() => import("./BankCashbooks"));
const CashbooksMobilePage = lazyPhonePage(() => import("./CashbooksMobilePage"));

export default function CashbooksPage() {
  const isPhone = usePhoneViewport();
  const [params] = useSearchParams();
  if (params.get("tab") === "ngan-hang") {
    return <Suspense fallback={<div role="status">Đang tải sổ ngân hàng…</div>}><BankCashbooks /></Suspense>;
  }
  if (isPhone)
    return (
      <Suspense fallback={null}>
        <CashbooksMobilePage />
      </Suspense>
    );
  return <CashbooksDesktop />;
}
