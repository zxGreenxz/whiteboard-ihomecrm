import type { QuickExpenseActions } from '@/hooks/income-expenses/useQuickExpense';
import { QuickExpenseBatchButton, QuickExpenseFeedback } from './QuickExpenseActions';
import {VoucherPartialError,voucherFailureMessage} from '@/lib/voucherFeedback';
import {getBatchAccountIssue} from '@/hooks/income-expenses/batch';
import {QueryRegion} from '@/components/errors/QueryRegion';
import { useVoucherWithBatch } from "@/hooks/useVoucherDetail";
import { useState, useEffect, useMemo } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Ban,
  FileText,
  Eye,
  Layers,
  Pencil,
} from 'lucide-react';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { StorageImage } from '@/components/ui/storage-image';
import { AttachmentLightbox } from '@/components/ui/attachment-lightbox';
import type {
  IncomeExpenseBatchSummary,
  IncomeExpenseWithRelations,
} from '@/hooks/useIncomeExpenses';
import { useUpdateBatchAccount } from '@/hooks/useIncomeExpenses';
import { useVoucherCancelEligibility, type VoucherActions } from '@/hooks/income-expenses/useVoucherActions';
import { useAccounts } from '@/hooks/useAccounts';
import { format } from 'date-fns';
import { formatPeriod } from '@/lib/monthPeriod';
import { useIsMobile } from '@/hooks/use-mobile';
import IncomeExpenseDetailDialog from './IncomeExpenseDetailDialog';
import BatchAccountReasonDialog from './BatchAccountReasonDialog';
import { VoucherDialogReadState } from './VoucherReadState';
import { detailReadErrorMessage } from './voucherSheetState';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface Props {
  quickExpense?: QuickExpenseActions;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  batch: IncomeExpenseBatchSummary | null;
  onCancel?: (batchId: string) => void;
  /** Mở form sửa cho 1 phiếu con trong đợt (Super Admin). */
  onEditVoucher?: (voucher: IncomeExpenseWithRelations) => void;
  /** Huỷ 1 phiếu con riêng lẻ (khác với huỷ cả đợt). */
  onCancelVoucher?: VoucherActions["cancel"];
  /** Duyệt 1 phiếu con (nếu còn nháp). */
  onApproveVoucher?: (voucher: IncomeExpenseWithRelations) => void;
}

const formatVND = (n: number) => `${n.toLocaleString('vi-VN')} đ`;
const isPdf = (url: string) =>
  url.toLowerCase().endsWith('.pdf') || url.includes('.pdf');

const Row = ({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) => (
  <div className="grid grid-cols-[180px_1fr] border-b border-zinc-200 last:border-b-0">
    <div className="px-4 py-2.5 bg-zinc-50 text-sm text-muted-foreground border-r border-zinc-200">
      {label}
    </div>
    <div className="px-4 py-2.5 text-sm">{value || '—'}</div>
  </div>
);

const SectionTitle = ({ children }: { children: React.ReactNode }) => (
  <h3 className="text-sm font-semibold text-foreground mb-2 mt-4 first:mt-0">
    {children}
  </h3>
);

export function IncomeExpenseBatchDetailDialog(props:Props) {
  const detail=useVoucherWithBatch(props.open ? props.batch?.vouchers[0]?.id : undefined);
  if(!props.open || !props.batch) return null;
  if(detail.isFetching || !detail.isFetchedAfterMount || !detail.isSuccess || !detail.data?.batch || detail.data.batch.id!==props.batch.id) return <VoucherDialogReadState title="Chi tiết đợt" loading={detail.isFetching} message={detail.isFetching ? "Đang tải chi tiết đợt…" : detailReadErrorMessage(detail.error, "Không tải được đầy đủ phiếu trong đợt hoặc bạn không còn quyền xem.")} onRetry={()=>void detail.refetch()} onClose={()=>props.onOpenChange(false)}/>;
  return <IncomeExpenseBatchDetailContent {...props} batch={detail.data.batch}/>;
}
function IncomeExpenseBatchDetailContent({
  open,
  onOpenChange,
  batch,
  onCancel,
  onEditVoucher,
  onCancelVoucher,
  onApproveVoucher,
  quickExpense,
}: Props) {
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [childVoucher, setChildVoucher] =
    useState<IncomeExpenseWithRelations | null>(null);
  // Phiếu con không nằm trong trang danh sách ⇒ tự hỏi máy chủ phiếu này huỷ được không.
  const childList = useMemo(() => (childVoucher ? [childVoucher] : []), [childVoucher]);
  const childCancel = useVoucherCancelEligibility(childList);
  const isMobile = useIsMobile();
  const { data: isAdmin = false } = useIsAdmin();
  const accountsQuery=useAccounts();
  const {data:accounts=[]}=accountsQuery;
  const updateBatchAccount = useUpdateBatchAccount();
  const quickBusy = !!(quickExpense?.busy || quickExpense?.collecting);
  const [changeError,setChangeError]=useState<unknown>(null);
  const issue=changeError||getBatchAccountIssue(batch?.id??"");
  // Đợt 6: đổi sổ cả đợt tự chạy lại ở lần bấm sau (bỏ qua phiếu đã đúng sổ), nên lần chưa rõ kết quả không khoá nút; câu báo vẫn hiện.
  // Sổ vừa chọn, chờ người dùng gõ lý do rồi mới đổi cả đợt.
  const [pendingAccountId, setPendingAccountId] = useState<string | null>(null);

  // Tất cả phiếu con cùng sổ quỹ và phiếu còn hiệu lực đều Chờ duyệt? Nếu có,
  // admin được đổi sổ quỹ cả đợt (mỗi phiếu một lần sửa có lưu vết).
  const allSameAccount =
    !!batch &&
    batch.vouchers.length > 0 &&
    batch.vouchers.every((v) => v.account_id === batch.vouchers[0].account_id);
  const allPending =
    !!batch &&
    batch.vouchers.every((v) => v.approval_status !== 'APPROVED');
  const sharedAccountId = allSameAccount ? batch?.vouchers[0]?.account_id ?? null : null;
  const canEditAccount =
    isAdmin && allSameAccount && allPending && !!batch && !batch.all_cancelled;

  const attachments = batch?.attachments ?? [];
  const isLightboxOpen = lightboxIdx !== null;

  useEffect(() => {
    if (!open) setLightboxIdx(null);
  }, [open]);

  if (!batch) return null;

  const isExpense = batch.type === 'EXPENSE';

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className={
            isMobile
              ? 'max-w-full w-full h-[95vh] !top-auto !bottom-0 !left-0 !translate-x-0 !translate-y-0 rounded-t-2xl rounded-b-none p-4 overflow-y-auto'
              : 'sm:max-w-[820px] max-h-[90vh] overflow-y-auto'
          }
          onPointerDownOutside={(e) => {
            if (isLightboxOpen) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (isLightboxOpen) e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            if (isLightboxOpen) e.preventDefault();
          }}
        >
          {isMobile && (
            <div className="absolute top-2 left-1/2 -translate-x-1/2 w-10 h-1 bg-zinc-300 rounded-full" />
          )}
          <DialogHeader
            className={`flex flex-row items-center justify-between border-b pb-3 ${
              isMobile ? 'pt-3' : ''
            }`}
          >
            <DialogTitle className="text-primary uppercase tracking-wide flex items-center gap-2">
              <Layers className="h-4 w-4" />
              Chi tiết phiếu tổng
            </DialogTitle>
          </DialogHeader>

          <div className="flex items-center justify-between mt-1">
            <SectionTitle>Thông tin chung</SectionTitle>
            <div className="flex items-center gap-2">
              <QuickExpenseBatchButton batch={batch} quick={quickExpense} />
              {batch.has_approved && onCancel && (
                <Button
                  size="sm"
                  variant="default"
                  className="h-8 bg-orange-500 hover:bg-orange-600 text-white"
                  title="Huỷ cả đợt"
                  disabled={quickBusy}
                  onClick={() => {
                    onCancel(batch.id);
                    onOpenChange(false);
                  }}
                >
                  <Ban className="h-4 w-4 mr-1" />
                  Huỷ cả đợt
                </Button>
              )}
            </div>
          </div>
          {quickExpense && <QuickExpenseFeedback quick={quickExpense} />}

          <div className="rounded-md border border-zinc-200 overflow-hidden">
            <Row
              label="Tên đợt"
              value={
                <div className="flex items-center gap-2">
                  <span className="font-medium">{batch.name}</span>
                  {batch.all_cancelled && (
                    <Badge
                      variant="secondary"
                      className="bg-red-100 text-red-700"
                    >
                      Đã huỷ toàn bộ
                    </Badge>
                  )}
                </div>
              }
            />
            <Row
              label="Tổng tiền"
              value={
                <span
                  className={
                    batch.type === 'INCOME'
                      ? 'text-green-600 font-medium'
                      : 'text-red-600 font-medium'
                  }
                >
                  {batch.type === 'INCOME' ? '+' : '-'}
                  {formatVND(batch.total_amount)}
                </span>
              }
            />
            <Row
              label="Số phiếu trong đợt"
              value={`${batch.voucher_count} phiếu (${batch.building_names.length} tòa nhà)`}
            />
            <Row
              label="Sổ quỹ"
              value={
                canEditAccount && sharedAccountId ? (
                  <Select
                    value={sharedAccountId}
                    onValueChange={(value) => {
                      if (value && value !== sharedAccountId) {
                        setPendingAccountId(value);
                      }
                    }}
                    disabled={updateBatchAccount.isPending || quickBusy}
                  >
                    <SelectTrigger className="h-8 w-[280px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {accounts.map((a) => (
                        <SelectItem key={a.id} value={a.id}>
                          {a.name}
                          {a.bank_name ? ` (${a.bank_name})` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  batch.account_name
                )
              }
            />
            <Row
              label={isExpense ? 'Người nhận' : 'Người nộp'}
              value={batch.payer_name}
            />
            <Row
              label="Ngày"
              value={
                batch.voucher_date
                  ? format(new Date(batch.voucher_date), 'dd-MM-yyyy')
                  : '—'
              }
            />
            <Row
              label="Ngày tạo"
              value={
                batch.created_at
                  ? format(new Date(batch.created_at), 'dd-MM-yyyy HH:mm')
                  : '—'
              }
            />
            <Row label="Người tạo" value={batch.creator_name} />
            <Row
              label="Hạch toán KQKD"
              value={
                ((batch.vouchers?.[0]?.counts_in_business_result ?? true)
                  ? 'Có hạch toán'
                  : 'Không hạch toán') +
                (batch.business_result_accounting == null ? ' (tự động)' : ' (override)')
              }
            />
            {batch.notes && <Row label="Ghi chú" value={batch.notes} />}
          </div>

          {/* Đính kèm chung */}
          {batch.attachments && batch.attachments.length > 0 && (
            <>
              <SectionTitle>Đính kèm (dùng chung)</SectionTitle>
              <div className="flex flex-wrap gap-3">
                {batch.attachments.map((url, idx) => (
                  <button
                    type="button"
                    key={url}
                    onClick={() => setLightboxIdx(idx)}
                    className="group relative w-24 h-24 rounded-md border border-zinc-200 overflow-hidden bg-zinc-50 hover:border-primary hover:shadow-md transition-all cursor-zoom-in"
                  >
                    {isPdf(url) ? (
                      <div className="flex items-center justify-center w-full h-full">
                        <FileText className="h-10 w-10 text-muted-foreground" />
                      </div>
                    ) : (
                      <StorageImage
                        value={url}
                        alt="Đính kèm"
                        className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-110"
                      />
                    )}
                  </button>
                ))}
              </div>
            </>
          )}

          {/* Danh sách phiếu con */}
          <SectionTitle>Các phiếu trong đợt ({batch.voucher_count})</SectionTitle>
          <div className="rounded-md border border-zinc-200 overflow-hidden">
            <div className="grid grid-cols-[110px_1fr_120px_140px_100px] bg-zinc-50 text-xs font-medium text-muted-foreground">
              <div className="px-3 py-2 border-r border-zinc-200">Mã</div>
              <div className="px-3 py-2 border-r border-zinc-200">
                Tòa / Phòng / Loại
              </div>
              <div className="px-3 py-2 border-r border-zinc-200 text-right">
                Số tiền
              </div>
              <div className="px-3 py-2 border-r border-zinc-200">
                Trạng thái
              </div>
              <div className="px-3 py-2 text-center">Thao tác</div>
            </div>
            {batch.vouchers.map((v) => {
              const isCancelled = v.approval_status === 'CANCELLED';
              const isUnapproved = v.approval_status === 'UNAPPROVED';
              const canEditInline = (isUnapproved || isAdmin) && !!onEditVoucher;
              const itemName = v.items[0]?.type_name ?? '';
              const itemPeriod = formatPeriod(
                v.items[0]?.start_date,
                v.items[0]?.end_date,
              );
              return (
                <div
                  key={v.id}
                  className={`grid grid-cols-[110px_1fr_120px_140px_100px] border-t border-zinc-200 text-sm ${
                    isCancelled ? 'opacity-60' : ''
                  }`}
                >
                  <div
                    className={`px-3 py-2 border-r border-zinc-200 font-medium ${
                      isCancelled ? 'line-through' : ''
                    }`}
                  >
                    {v.code}
                  </div>
                  <div className="px-3 py-2 border-r border-zinc-200">
                    <div className="leading-tight">
                      <div>
                        {v.building_name}
                        {v.room_name ? ` / ${v.room_name}` : ''}
                      </div>
                      {itemName && (
                        <div className="text-xs text-muted-foreground">
                          {itemName}
                        </div>
                      )}
                      {itemPeriod && (
                        <div className="text-xs text-muted-foreground">
                          Kỳ: {itemPeriod}
                        </div>
                      )}
                    </div>
                  </div>
                  <div
                    className={`px-3 py-2 border-r border-zinc-200 text-right ${
                      v.type === 'INCOME'
                        ? 'text-green-600'
                        : 'text-red-600'
                    } font-medium`}
                  >
                    {v.type === 'INCOME' ? '+' : '-'}
                    {formatVND(v.total_amount)}
                  </div>
                  <div className="px-3 py-2 border-r border-zinc-200">
                    {isCancelled ? (
                      <Badge
                        variant="secondary"
                        className="bg-red-100 text-red-700"
                      >
                        Đã huỷ
                      </Badge>
                    ) : (
                      <Badge
                        variant="default"
                        className="bg-green-100 text-green-800"
                      >
                        Đã ghi nhận
                      </Badge>
                    )}
                  </div>
                  <div className="px-3 py-2 flex items-center justify-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-blue-500 hover:text-blue-600 hover:bg-blue-50"
                      onClick={() => setChildVoucher(v)}
                      title="Xem chi tiết phiếu"
                    >
                      <Eye className="h-4 w-4" />
                    </Button>
                    {canEditInline && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-amber-600 hover:text-amber-700 hover:bg-amber-50"
                        disabled={quickBusy}
                        onClick={() => {
                          onOpenChange(false);
                          onEditVoucher?.(v);
                        }}
                        title={
                          isUnapproved
                            ? 'Sửa phiếu chờ duyệt'
                            : 'Sửa phiếu (Super Admin)'
                        }
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>

      {/* Detail dialog cho phiếu con */}
      <IncomeExpenseDetailDialog
        quickExpense={quickExpense}
        open={!!childVoucher}
        onOpenChange={(o) => {
          if (!o) setChildVoucher(null);
        }}
        voucher={childVoucher}
        previewVoucher={childVoucher}
        cancelEligibility={childCancel.cancelEligibility}
        incomeCancelEligibility={childCancel.incomeCancelEligibility}
        onEdit={
          onEditVoucher
            ? (v) => {
                setChildVoucher(null);
                onOpenChange(false);
                onEditVoucher(v);
              }
            : undefined
        }
        onCancel={
          onCancelVoucher && !(childVoucher?.type === "INCOME" ? childCancel.checkingIncome : childCancel.checkingFlex)
            ? (id, _type, row) => {
                if (!childVoucher || !row || row.id !== id || childVoucher.id !== id ||
                    row.organization_id !== childVoucher.organization_id || row.type !== childVoucher.type) return;
                setChildVoucher(null);
                onCancelVoucher(id, row.type, row, childCancel);
              }
            : undefined
        }
        onApprove={
          onApproveVoucher
            ? (v) => {
                setChildVoucher(null);
                onApproveVoucher(v);
              }
            : undefined
        }
      />

      {/* Lightbox xem ảnh/PDF — overlay tại chỗ, không mở tab mới */}
      <AttachmentLightbox
        attachments={attachments}
        index={lightboxIdx}
        onIndexChange={setLightboxIdx}
      />

      <QueryRegion label="sổ quỹ để đổi cả đợt" queries={[accountsQuery]} skeleton="none">{null}</QueryRegion>
      {issue&&<div role="alert" className="text-sm text-destructive">{voucherFailureMessage(issue,"đổi sổ quỹ cả đợt")}</div>}
      <BatchAccountReasonDialog
        open={!!pendingAccountId}
        onOpenChange={(o) => {
          if (!o) setPendingAccountId(null);
        }}
        fromName={batch.account_name}
        toName={accounts.find((a) => a.id === pendingAccountId)?.name ?? null}
        voucherCount={batch.vouchers.filter((v) => v.approval_status !== 'CANCELLED').length}
        pending={updateBatchAccount.isPending}
        error={issue?voucherFailureMessage(issue,"đổi sổ quỹ cả đợt"):null}
        blocked={accountsQuery.isError||accountsQuery.isLoading||quickBusy}
        completedIds={issue instanceof VoucherPartialError?issue.completedIds:[]}
        onConfirm={(reason) => {
          if (!pendingAccountId || quickBusy) return;
          updateBatchAccount.mutate(
            { batchId: batch.id, accountId: pendingAccountId, reason },
            { onSuccess: () => {setChangeError(null);setPendingAccountId(null);},onError:error=>setChangeError(error) },
          );
        }}
      />
    </>
  );
}

export default IncomeExpenseBatchDetailDialog;
