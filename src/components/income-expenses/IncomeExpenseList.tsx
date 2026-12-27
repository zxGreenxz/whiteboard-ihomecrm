import { useMemo, useState } from 'react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { VoucherMoneyButtons } from '@/components/income-expenses/VoucherMoneyButtons';
import { VoucherStatusBadge } from '@/components/income-expenses/VoucherStatusBadge';
import { VoucherWarningMark } from '@/components/income-expenses/VoucherWarnings';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { DataTablePagination } from '@/components/ui/data-table-pagination';
import EmptyState from '@/components/ui/EmptyState';
import { StorageImage } from '@/components/ui/storage-image';
import { ReceiptThumbnail } from '@/components/ui/receipt-thumbnail';
import { AttachmentLightbox } from '@/components/ui/attachment-lightbox';
import { openStoredFile } from '@/lib/storage';
import {
  calculatePaginationInfo,
  type PaginationState,
} from '@/hooks/usePagination';
import type { IncomeExpenseWithRelations } from '@/hooks/useIncomeExpenses';
import type { VoucherActions } from '@/hooks/income-expenses/useVoucherActions';
import type { VoucherSelection } from '@/hooks/income-expenses/useVoucherSelection';
import { useVoucherViewer } from '@/hooks/income-expenses/useVoucherViewer';
import { RevisionCountBadges } from '@/components/income-expenses/RevisionSummary';
import { useRevisionCounts } from '@/hooks/income-expenses/revisions';
import { useVoucherDisplayNames } from '@/hooks/useVoucherDisplayNames';
import { getVoucherDisplayAttachments } from '@/lib/incomeExpenseSupplement';
import {
  Eye,
  Receipt,
  Pencil,
  FilePlus2,
  BadgeCheck,
  FileText as FileIcon,
  Repeat,
  CalendarX,
  RotateCcw,
  CopyPlus,
  History,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
} from 'lucide-react';
import type { ChuTrong } from '@/lib/thuChi/boLoc';
import { trangThaiPhieu } from '@/lib/thuChi/hopDong';
import { nguoiNhanPhieu, nguoiTaoPhieu } from '@/lib/thuChi/tenNguoi';
import { chonChiDuoc } from '@/lib/thuChi/nutPhieu';
import { voucherActionAvailability } from '@/lib/voucherActionRules';
import { laPhieuNoiBo } from '@/lib/voucherSources';
import {
  groupReversalVouchers,
  groupNetAmount,
} from '@/lib/voucherReversalGrouping';
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from '@/components/ui/hover-card';
import { NgayPhieuCell } from './NgayPhieuCell';

interface IncomeExpenseListProps {
  bankLabel?: (id: string) => React.ReactNode;
  vouchers: IncomeExpenseWithRelations[];
  isLoading: boolean;
  onView: (voucher: IncomeExpenseWithRelations) => void;
  /** Bộ thao tác của màn đang đặt danh sách này. */
  actions: VoucherActions;
  /** Phiếu đang tick để Chi một lần. */
  selection: VoucherSelection;
  pagination: PaginationState;
  totalCount: number;
  /** Đang tìm hoặc đang lọc: danh sách trống thì nói câu này thay cho «chưa có phiếu». */
  khongKhop?: ChuTrong | null;
}

const formatVND = (amount: number): string => {
  return amount.toLocaleString('vi-VN') + ' đ';
};

const isImageUrl = (url: string): boolean =>
  /\.(jpe?g|png|gif|webp|bmp|avif)(\?|#|$)/i.test(url);

interface AttachmentPreviewProps {
  urls: string[];
}

// Thumbnail nhỏ ảnh đính kèm + hover hiện kích thước thật. Nếu có nhiều file,
// chỉ hiện cái đầu — chi tiết đầy đủ vẫn xem được trong dialog chi tiết.
const AttachmentPreview = ({ urls }: AttachmentPreviewProps) => {
  // Xem ảnh ngay trên trang (overlay lightbox), KHÔNG mở tab mới làm mất trang.
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  if (!urls || urls.length === 0) return null;
  const first = urls[0];
  const isImg = isImageUrl(first);
  const extra = urls.length - 1;

  if (!isImg) {
    return (
      <button
        type="button"
        className="ml-1 inline-flex items-center gap-0.5 text-zinc-500 hover:text-zinc-700"
        title="Mở file đính kèm"
        onClick={(e) => {
          e.stopPropagation();
          openStoredFile(first);
        }}
      >
        <FileIcon className="h-4 w-4" />
        {extra > 0 && <span className="text-[10px]">+{extra}</span>}
      </button>
    );
  }

  return (
    <>
      <HoverCard openDelay={120} closeDelay={80}>
        <HoverCardTrigger asChild>
          <button
            type="button"
            className="ml-1 inline-flex items-center"
            title="Bấm để xem lớn"
            onClick={(e) => {
              e.stopPropagation();
              setLightboxIdx(0);
            }}
          >
            <ReceiptThumbnail
              value={first}
              alt="Đính kèm"
              className="h-7 w-7 rounded border border-zinc-200 object-cover hover:ring-2 hover:ring-blue-300"
            />
            {extra > 0 && (
              <span className="ml-0.5 text-[10px] text-muted-foreground">
                +{extra}
              </span>
            )}
          </button>
        </HoverCardTrigger>
        <HoverCardContent
          side="left"
          align="center"
          className="p-1 w-auto max-w-[480px]"
        >
          <StorageImage
            value={first}
            alt="Đính kèm full-size"
            loading="eager"
            className="max-h-[420px] max-w-[460px] object-contain rounded"
          />
        </HoverCardContent>
      </HoverCard>

      <AttachmentLightbox
        attachments={urls}
        index={lightboxIdx}
        onIndexChange={setLightboxIdx}
      />
    </>
  );
};

const IncomeExpenseList = ({
  vouchers,
  isLoading,
  onView,
  bankLabel,
  actions,
  selection,
  pagination,
  totalCount,
  khongKhop,
}: IncomeExpenseListProps) => {
  const paginationInfo = useMemo(
    () => calculatePaginationInfo(pagination.page, pagination.pageSize, totalCount),
    [pagination.page, pagination.pageSize, totalCount],
  );
  const viewer = useVoucherViewer();
  // Tick được đúng những phiếu bấm Chi được.
  const chiDuoc = vouchers.filter((v) => chonChiDuoc(actions.nut?.[v.id]));
  const dangTick = new Set(selection.selected.map((v) => v.id));
  const soDaTick = chiDuoc.filter((v) => dangTick.has(v.id)).length;
  // --- Gộp ẩn phiếu đối ứng DI SẢN vào dòng phiếu gốc (plan Đợt 5) ---
  // Trước Đợt 5 mỗi lần hoàn tác khoản thu là sinh thêm một phiếu chi riêng, nên
  // lịch sử cũ có hai dòng rời rạc cho cùng một nghiệp vụ. Phiếu đã sinh thì
  // KHÔNG xoá được (flow-owned, bất biến), nên chỉ gom được ở đây.
  const [openReversals, setOpenReversals] = useState<Record<string, boolean>>({});
  // Dấu "Đã sửa N lần": câu riêng, không làm chậm câu đọc danh sách.
  const voucherIds = useMemo(() => vouchers.map((v) => v.id), [vouchers]);
  const { data: revisionCounts } = useRevisionCounts(voucherIds);
  // Tên hiển thị (chủ chốt 23/10/2026): "Thu tiền theo HĐ INV-…" ⇒ tên hoá đơn; bảng có cột Toà/Phòng
  // nên không chèn tên phòng vào tên. Cột name trong DB giữ nguyên (tooltip hiện tên gốc).
  const displayNameOf = useVoucherDisplayNames(vouchers, { includeRoom: false });
  const displayRows = useMemo(() => {
    const rows: Array<{
      voucher: IncomeExpenseWithRelations;
      /** Số phiếu đối ứng đang gộp ẩn dưới dòng này (0 = dòng thường). */
      reversalCount: number;
      /** Tiền ròng của cả cụm sau bù trừ — chỉ tính khi có gộp. */
      netAmount: number;
      /** Dòng con: chính là phiếu đối ứng đang được mở ra xem. */
      nested: boolean;
    }> = [];
    for (const group of groupReversalVouchers(vouchers)) {
      const reversalCount = group.reversals.length;
      rows.push({
        voucher: group.anchor,
        reversalCount,
        netAmount: reversalCount > 0 ? groupNetAmount(group) : 0,
        nested: false,
      });
      if (reversalCount > 0 && openReversals[group.anchor.id]) {
        for (const reversal of group.reversals) {
          rows.push({
            voucher: reversal,
            reversalCount: 0,
            netAmount: 0,
            nested: true,
          });
        }
      }
    }
    return rows;
  }, [vouchers, openReversals]);

  if (isLoading) {
    return (
      <div className="space-y-2">
        {[1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }

  if (vouchers.length === 0) {
    return (
      <EmptyState
        icon={Receipt}
        title={khongKhop?.tieuDe ?? 'Chưa có phiếu thu/chi nào'}
        description={khongKhop?.moTa ?? 'Hãy thêm phiếu đầu tiên để bắt đầu quản lý thu chi'}
      />
    );
  }

  return (
    <div className="bg-white rounded-lg border border-zinc-200 overflow-hidden">
      <Table className="[&_th]:border-r [&_th]:border-b [&_th]:border-zinc-200 [&_td]:border-r [&_td]:border-b [&_td]:border-zinc-200 [&_tr>*:last-child]:border-r-0 [&_tbody_tr:last-child>td]:border-b-0">
        <TableHeader>
          <TableRow>
            <TableHead className="w-10">
              <Checkbox
                aria-label="Chọn mọi phiếu chưa chi trên trang này"
                disabled={!chiDuoc.length}
                checked={soDaTick === 0 ? false : soDaTick === chiDuoc.length ? true : 'indeterminate'}
                onCheckedChange={(checked) => selection.toggle(chiDuoc, checked === true)}
              />
            </TableHead>
            <TableHead>Thao tác</TableHead>
            <TableHead>Tên</TableHead>
            <TableHead className="text-right">Số tiền</TableHead>
            <TableHead>Tòa nhà</TableHead>
            <TableHead>Ngày thu/chi</TableHead>
            <TableHead>Người nhận/trả</TableHead>
            <TableHead>Người tạo</TableHead>
            <TableHead>Sổ quỹ</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {displayRows.map(({ voucher, reversalCount, netAmount, nested }) => {
            const isCancelled = voucher.approval_status === 'CANCELLED';
            const isVerified = !!voucher.verified_at;
            const nut = actions.nut?.[voucher.id];
            const can = voucherActionAvailability(voucher, viewer, nut);
            const state = trangThaiPhieu(voucher, nut);
            const isInternal = laPhieuNoiBo(voucher);

            const rowClass = [
              isCancelled ? 'opacity-60' : '',
              isInternal && !isCancelled ? 'bg-muted/40' : '',
              isVerified && !isCancelled && !isInternal ? 'bg-emerald-50/70 hover:bg-emerald-50' : '',
              // Dòng con (phiếu đối ứng đang mở ra xem) — lùi vào, nền xám nhạt.
              nested ? 'bg-zinc-50/80' : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <TableRow key={voucher.id} data-testid={`voucher-row-${voucher.id}`} className={rowClass}>
                <TableCell>
                  {state === 'CHUA_CHI' && (
                    <Checkbox
                      aria-label={`Chọn phiếu ${voucher.code || voucher.name}`}
                      title={nut?.pay.reason ?? undefined}
                      disabled={!chonChiDuoc(nut)}
                      checked={dangTick.has(voucher.id)}
                      onCheckedChange={(checked) => selection.toggle([voucher], checked === true)}
                    />
                  )}
                </TableCell>
                {/* Thao tác */}
                <TableCell>
                  <div className="flex items-center gap-1">
                    {/* Xem chi tiết */}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-blue-500 hover:text-blue-600 hover:bg-blue-50"
                      onClick={() => onView(voucher)}
                      title="Xem chi tiết"
                    >
                      <Eye className="h-4 w-4" />
                    </Button>

                    <VoucherMoneyButtons look="row" voucher={voucher} nut={nut} actions={actions} />

                    {/* Đánh dấu đã kiểm */}
                    {can.verify && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className={
                          isVerified
                            ? 'h-8 w-8 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50'
                            : 'h-8 w-8 text-zinc-400 hover:text-emerald-600 hover:bg-emerald-50'
                        }
                        onClick={() => actions.verify(voucher)}
                        title={
                          isVerified
                            ? `Đã kiểm bởi ${voucher.verified_by_name ?? ''}${voucher.verified_note ? ' — ' + voucher.verified_note : ''}`
                            : 'Đánh dấu đã kiểm tra'
                        }
                      >
                        <BadgeCheck className="h-4 w-4" />
                      </Button>
                    )}

                    {/* Sửa phiếu (có lưu vết) / đổi cờ KQKD phiếu bỏ cọc. Nút mờ không nhận chuột nên câu giải thích ở khung ngoài. */}
                    {can.edit.show && (
                      <span title={can.edit.title} className="inline-flex shrink-0">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-amber-600 hover:text-amber-700 hover:bg-amber-50"
                          disabled={can.edit.disabled}
                          onClick={() => actions.edit(voucher)}
                          aria-label={can.edit.title}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                      </span>
                    )}

                    {/* Bổ sung độc lập với quyền/trạng thái sửa phiếu. */}
                    {can.annotate && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-sky-600 hover:text-sky-700 hover:bg-sky-50"
                        onClick={() => actions.quickEdit(voucher)}
                        title="Bổ sung chứng từ / ghi chú"
                        aria-label="Bổ sung chứng từ / ghi chú"
                      >
                        <FilePlus2 className="h-4 w-4" />
                      </Button>
                    )}

                    {/* Lịch sử phiếu: ai lập, ai chi, ai huỷ, vì sao và đổi những gì. */}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-slate-500 hover:text-slate-700 hover:bg-slate-100"
                      onClick={() => actions.history(voucher)}
                      title="Xem lịch sử phiếu"
                    >
                      <History className="h-4 w-4" />
                    </Button>

                    {/* Tạo bản sao từ phiếu đã huỷ: mở form tạo mới prefill
                        toàn bộ thông tin (kể cả hình ảnh) — sửa nhanh chỗ sai
                        rồi lưu thành phiếu mới. Thay cho "sửa" phiếu canonical
                        (bất biến sau khi tạo). */}
                    {can.copy && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-blue-600 hover:text-blue-700 hover:bg-blue-50"
                        onClick={() => actions.copy(voucher)}
                        title="Tạo bản sao (phiếu mới với thông tin phiếu này)"
                      >
                        <CopyPlus className="h-4 w-4" />
                      </Button>
                    )}

                    {/* Khôi phục phiếu đã huỷ — chỉ super admin */}
                    {can.restore && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-green-600 hover:text-green-700 hover:bg-green-50"
                        onClick={() => actions.restore(voucher)}
                        title="Khôi phục phiếu (Super Admin)"
                      >
                        <RotateCcw className="h-4 w-4" />
                      </Button>
                    )}

                    {/* Dừng lặp lại — chỉ phiếu GỐC đang lặp, chưa huỷ; quyền sửa ở toà */}
                    {can.stopRecurring && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-orange-500 hover:text-orange-600 hover:bg-orange-50"
                          onClick={() => actions.stopRecurring(voucher.id)}
                          title="Dừng lặp lại (giữ phiếu + các phiếu đã sinh)"
                        >
                          <CalendarX className="h-4 w-4" />
                        </Button>
                      )}

                    {/* Ảnh đính kèm — thumbnail + hover xem full-size */}
                    <AttachmentPreview urls={getVoucherDisplayAttachments(voucher)} />

                    {/* Tên người kiểm — hiện ở cuối ô thao tác khi đã kiểm */}
                    {isVerified && voucher.verified_by_name && (
                      <span
                        className="ml-1 inline-flex items-center gap-1 text-xs text-emerald-700 whitespace-nowrap"
                        title={
                          voucher.verified_note
                            ? `Ghi chú: ${voucher.verified_note}`
                            : 'Đã kiểm'
                        }
                      >
                        <BadgeCheck className="h-3.5 w-3.5" />
                        {voucher.verified_by_name}
                      </span>
                    )}
                  </div>
                </TableCell>

                {/* Tên một dòng riêng, các nhãn xuống dòng dưới: phiếu nhiều nhãn không ép mất tên. */}
                <TableCell className="max-w-[260px]">
                  <div className="flex items-center gap-2 min-w-0">
                    {/* Dòng con: mũi tên lùi vào cho thấy nó thuộc dòng trên */}
                    {nested && (
                      <CornerDownRight
                        className="h-3.5 w-3.5 shrink-0 ml-3 text-zinc-400"
                        aria-hidden
                      />
                    )}
                    {(() => {
                      const shown = displayNameOf(voucher);
                      return (
                        <span
                          className={`truncate ${isCancelled ? 'line-through' : ''}`}
                          title={shown !== voucher.name ? `${shown} (${voucher.name})` : shown}
                          data-testid="voucher-display-name"
                        >
                          {shown}
                        </span>
                      );
                    })()}
                  </div>
                  <div className={`mt-1 flex flex-wrap items-center gap-1 ${nested ? 'pl-8' : ''}`} data-testid="voucher-badges">
                    {/* Nhãn cho chính phiếu đối ứng khi mở ra xem */}
                    {nested && (
                      <Badge
                        variant="secondary"
                        className="shrink-0 bg-zinc-200 text-zinc-700 hover:bg-zinc-200"
                      >
                        Phiếu đối ứng
                      </Badge>
                    )}
                    {/* Gộp ẩn: nút thu gọn/mở phiếu đối ứng di sản của dòng này */}
                    {reversalCount > 0 && (
                      <button
                        type="button"
                        className="shrink-0 inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-700 hover:bg-amber-100"
                        aria-expanded={!!openReversals[voucher.id]}
                        title={
                          openReversals[voucher.id]
                            ? 'Thu gọn phiếu đối ứng'
                            : `Xem ${reversalCount} phiếu đối ứng đã hoàn tác phiếu này`
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenReversals((prev) => ({
                            ...prev,
                            [voucher.id]: !prev[voucher.id],
                          }));
                        }}
                      >
                        {openReversals[voucher.id] ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                        Phiếu đối ứng
                        {reversalCount > 1 ? ` (${reversalCount})` : ''}
                      </button>
                    )}
                    <VoucherStatusBadge state={state} phieu={voucher} className="shrink-0" />
                    {bankLabel?.(voucher.id)}
                    <VoucherWarningMark canhBao={nut?.warnings} />
                    {/* Đợt 1 sửa phiếu: dấu cho biết phiếu đã bị sửa */}
                    <RevisionCountBadges
                      editCount={revisionCounts?.[voucher.id]?.edit ?? 0}
                      methodChangeCount={revisionCounts?.[voucher.id]?.method ?? 0}
                    />
                    {/* Phiếu gốc đang lặp */}
                    {voucher.repeat_cycle &&
                      voucher.repeat_cycle !== 'NONE' &&
                      !voucher.repeat_parent_id && (
                        <Badge
                          variant="secondary"
                          className="shrink-0 gap-1 bg-blue-100 text-blue-700 hover:bg-blue-100"
                        >
                          <Repeat className="h-3 w-3" />
                          Lặp lại
                        </Badge>
                      )}
                    {/* Phiếu con tự động sinh */}
                    {voucher.repeat_parent_id && (
                      <Badge
                        variant="secondary"
                        className="shrink-0 bg-sky-100 text-sky-700 hover:bg-sky-100"
                      >
                        Tự động
                      </Badge>
                    )}
                  </div>
                </TableCell>

                {/* Số tiền (có dấu + màu) */}
                <TableCell className="whitespace-nowrap text-right">
                  {/* B4: bút toán nội bộ hiển thị trung tính (không +/- xanh đỏ) */}
                  {isInternal && !isCancelled ? (
                    <span className="text-slate-500 font-medium">
                      {formatVND(voucher.total_amount)}
                    </span>
                  ) : (
                    <span
                      className={
                        voucher.type === 'INCOME'
                          ? 'text-green-600 font-medium'
                          : 'text-red-600 font-medium'
                      }
                    >
                      {voucher.type === 'INCOME' ? '+' : '-'}
                      {formatVND(voucher.total_amount)}
                    </span>
                  )}
                  {/* Có gộp phiếu đối ứng: nói rõ còn lại BAO NHIÊU sau bù trừ.
                      Số gốc ở trên KHÔNG bị sửa — ba thẻ tổng của trang lấy từ
                      RPC server nên vẫn cộng đủ cả hai phiếu như trước. */}
                  {reversalCount > 0 && (
                    <div
                      className="text-[11px] text-muted-foreground"
                      title="Số tiền còn lại sau khi trừ phiếu đối ứng"
                    >
                      ròng {netAmount >= 0 ? '+' : '-'}
                      {formatVND(Math.abs(netAmount))}
                    </div>
                  )}
                </TableCell>

                {/* Tòa nhà + Phòng (sub-line) */}
                <TableCell>
                  {voucher.building_name ? (
                    <div className="flex flex-col leading-tight">
                      <span>{voucher.building_name}</span>
                      {voucher.room_name && (
                        <span className="text-xs text-muted-foreground">
                          {voucher.room_name}
                        </span>
                      )}
                    </div>
                  ) : (
                    '—'
                  )}
                </TableCell>

                {/* Ngày thu/chi */}
                <TableCell>
                  <NgayPhieuCell phieu={voucher} />
                </TableCell>

                {/* Người nhận/trả */}
                <TableCell>{nguoiNhanPhieu(voucher) ?? '—'}</TableCell>

                {/* Người tạo */}
                <TableCell>{nguoiTaoPhieu(voucher) ?? '—'}</TableCell>

                {/* Tài khoản */}
                <TableCell>{voucher.account_name || '—'}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      {/* Phân trang */}
      <DataTablePagination
        paginationInfo={paginationInfo}
        onPageChange={pagination.setPage}
        onPageSizeChange={pagination.setPageSize}
        showPageSizeSelector
        showItemCount
      />
    </div>
  );
};

export default IncomeExpenseList;
