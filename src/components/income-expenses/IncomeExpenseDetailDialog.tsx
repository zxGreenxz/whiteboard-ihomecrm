import { LedgerDetail } from "@/components/bank-reconcile/LedgerSlot";
import {QueryRegion} from '@/components/errors/QueryRegion';
import { RefreshBar } from '@/components/loading/LoadingState';
import { useIncomeExpenseDetail } from "@/hooks/income-expenses/detailRead";
import { hasCompleteVoucherDetail } from "@/lib/incomeExpenseDetailRead";
import { useState, useEffect, useMemo } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  Printer,
  FileText,
  Pencil,
  FilePlus2,
  ExternalLink,
  Banknote,
  RotateCcw,
  History,
  CopyPlus,
  BadgeCheck,
  CalendarX,
} from "lucide-react";
import { PayViaBankAppSheet } from "@/components/income-expenses/PayViaBankAppSheet";
import {
  VoucherNote,
  coGhiChuHeThong,
} from "@/components/income-expenses/VoucherNote";
import { supabase } from "@/integrations/supabase/client";
import { batBuoc } from "@/lib/queryGuard";
import type { IncomeExpenseWithRelations } from "@/hooks/useIncomeExpenses";
import { kqkdStatusLabel } from "@/lib/kqkd";
import { useIncomeExpenseHistory } from "@/hooks/useIncomeExpenses";
import type { VoucherActions } from "@/hooks/income-expenses/useVoucherActions";
import { useVoucherViewer } from "@/hooks/income-expenses/useVoucherViewer";
import { useThuChiNut } from "@/hooks/thu-chi/useThuChiNut";
import { useReservationSettlementForVoucher } from "@/hooks/useReservationSettlement";
import { canUse } from "@/lib/permissionPages";
import { AUDIT_TONE_CLASSES, auditActionLabel } from "@/lib/incomeExpenseRevision";
import { trangThaiPhieu } from "@/lib/thuChi/hopDong";
import { dongNgayTien } from "@/lib/thuChi/ngayPhieu";
import { nguoiNhanPhieu, nguoiTaoPhieu } from "@/lib/thuChi/tenNguoi";
import { voucherActionAvailability } from "@/lib/voucherActionRules";
import { VoucherMoneyButtons, VoucherMoneyNotes } from "@/components/income-expenses/VoucherMoneyButtons";
import { VoucherStatusBadge } from "@/components/income-expenses/VoucherStatusBadge";
import { RevisionHistory, VoucherRevisionBadges } from "@/components/income-expenses/RevisionSummary";
import { CollectionMethodAction } from "@/components/income-expenses/CollectionMethodAction";
import { CommissionManagerAction } from "./CommissionManagerAction";
import { getVoucherDisplayAttachments } from '@/lib/incomeExpenseSupplement';
import { StorageImage } from "@/components/ui/storage-image";
import { isPdfAttachment } from "@/lib/postingEvidenceItems";
import { AttachmentLightbox } from "@/components/ui/attachment-lightbox";
import { ReservationSettlementDetails } from "@/components/deposits/ReservationSettlementDetails";
import { format } from "date-fns";
import { formatPeriod } from "@/lib/monthPeriod";
import { useIsMobile } from "@/hooks/use-mobile";
import { formatVND } from "@/lib/utils";
import { ReservationSettlementDialog } from "@/components/deposits/ReservationSettlementDialog";
import { VoucherDialogReadState } from "@/components/income-expenses/VoucherReadState";
import { detailReadErrorMessage, voucherDetailView } from "@/components/income-expenses/voucherSheetState";
import { VoucherMaterialSlot } from "@/components/materials/flow/MaterialFlowSlots";

interface Props {
  openBankVoucher?: (id: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  voucher: IncomeExpenseWithRelations | null;
  voucherId?: string | null;
  /** Tổ chức của dòng vừa bấm — chỉ để tải chi tiết song song (loadIncomeExpenseDetail). */
  organizationIdHint?: string | null;
  /** Dòng danh sách vừa bấm: hiện ngay làm bản xem trước, nút khoá tới khi bản đọc mới về. */
  previewVoucher?: IncomeExpenseWithRelations | null;
  /** Bộ thao tác của màn đang đặt hộp. Không đưa thì hộp chỉ để xem. */
  actions?: VoucherActions;
}

// "2026-05" → "05/2026" (nhãn kỳ hoá đơn)
const fmtBillingMonth = (m: string | null | undefined) => {
  const match = /^(\d{4})-(\d{2})$/.exec(m ?? "");
  return match ? `${match[2]}/${match[1]}` : m ?? "";
};

const Row = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div className="grid grid-cols-[180px_1fr] border-b border-zinc-200 last:border-b-0">
    <div className="px-4 py-2.5 bg-zinc-50 text-sm text-muted-foreground border-r border-zinc-200">
      {label}
    </div>
    <div className="px-4 py-2.5 text-sm">{value || "—"}</div>
  </div>
);

const SectionTitle = ({ children }: { children: React.ReactNode }) => (
  <h3 className="text-sm font-semibold text-foreground mb-2 mt-4 first:mt-0">
    {children}
  </h3>
);

export function IncomeExpenseDetailDialog(props: Props) {
  const detail = useIncomeExpenseDetail(
    props.voucherId ?? props.voucher?.id,
    props.open,
    props.organizationIdHint ?? props.previewVoucher?.organization_id ?? props.voucher?.organization_id,
    props.previewVoucher,
  );
  const view = voucherDetailView(detail, (data) => hasCompleteVoucherDetail(data as IncomeExpenseWithRelations | null));
  if (!props.open || (!props.voucherId && !props.voucher)) return null;
  if (!view.show) {
    const message = detail.isFetching ? "Đang tải chi tiết phiếu…" : detail.isSuccess && !detail.data ? "Phiếu không còn khả dụng hoặc bạn không còn quyền xem." : detailReadErrorMessage(detail.error, "Không tải được đầy đủ chi tiết phiếu.");
    return (
      <VoucherDialogReadState
        title="Chi tiết phiếu"
        loading={detail.isFetching}
        message={message}
        onRetry={() => void detail.refetch()}
        onClose={() => props.onOpenChange(false)}
      />
    );
  }
  return <IncomeExpenseDetailDialogContent {...props} voucher={detail.data!} locked={view.locked} />;
}

function IncomeExpenseDetailDialogContent({
  open,
  onOpenChange,
  voucher,
  actions,
  openBankVoucher,
  locked = false,
}: Props & { locked?: boolean }) {
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [paySheetOpen, setPaySheetOpen] = useState(false);
  const [settlementOpen, setSettlementOpen] = useState(false);
  // Tấm chi qua app / hộp bỏ cọc nằm NGOÀI fieldset khoá nút. Phiếu đọc lại (realtime,
  // Thử lại) ⇒ đóng chúng: QR không được đứng trên số liệu có thể vừa đổi / phiếu vừa
  // huỷ. Trước 30/09 phần nội dung unmount lúc đọc lại nên chúng tự đóng.
  useEffect(() => {
    if (!locked) return;
    setPaySheetOpen(false);
    setSettlementOpen(false);
  }, [locked]);
  const isMobile = useIsMobile();
  const viewer = useVoucherViewer();
  const hoiNut = useThuChiNut(useMemo(() => (voucher ? [voucher.id] : []), [voucher]));

  // Nhật ký thao tác (huỷ / khôi phục) — chỉ tải khi mở dialog.
  const historyQuery = useIncomeExpenseHistory(
    voucher?.id ?? null,
    open
  );

  const history=historyQuery.data??[];

  // Deep-link sang hoá đơn liên quan (phiếu thu sinh từ thanh toán hoá đơn).
  // Query nhỏ chỉ chạy khi mở dialog và phiếu có invoice_id.
  const invoiceId = voucher?.invoice_id ?? null;
  const relatedInvoiceQuery = useQuery({
    meta:{errorDisplay:"inline",label:"hoá đơn liên quan"},
    queryKey: ["ie-related-invoice", invoiceId],
    enabled: open && !!invoiceId,
    queryFn: async (): Promise<{
      id: string;
      invoice_number: string | null;
      billing_month: string | null;
    } | null> => {
      const { data, error } = await supabase
        .from("invoices")
        .select("id, invoice_number, billing_month")
        .eq("id", batBuoc(invoiceId, "invoice_id"))
        .maybeSingle();
      if (error) throw error;
      return data ?? null;
    },
  });

  const relatedInvoice=relatedInvoiceQuery.data;
  const attachments = getVoucherDisplayAttachments(voucher ?? {});
  const [settlementLightboxOpen, setSettlementLightboxOpen] = useState(false);
  const isLightboxOpen = lightboxIdx !== null || settlementLightboxOpen;

  useEffect(() => {
    if (!open) { setLightboxIdx(null); setSettlementLightboxOpen(false); }
  }, [open]);

  const isSettlementLeg = voucher?.system_source?.startsWith("reservation.") ?? false;
  const needsSettlementLookup = isSettlementLeg || !!(voucher?.type === "INCOME" && !voucher.contract_id && voucher.items.some((item) => item.is_deposit));
  const settlement = useReservationSettlementForVoucher(voucher?.id ?? null, open && needsSettlementLookup);
  /** Phiếu không thuộc hồ sơ xử lý cọc nào. */
  const chuaXuLyCoc = !isSettlementLeg && (!needsSettlementLookup || (settlement.isSuccess && !settlement.data));

  if (!voucher) return null;

  const isCancelled = voucher.approval_status === "CANCELLED";
  const isExpense = voucher.type === "EXPENSE";
  const ngayTien = dongNgayTien(voucher.type, voucher);
  // Chi, Hoàn tác, Huỷ: máy chủ trả lời từng phiếu. Các nút còn lại: src/lib/voucherActionRules.ts.
  const nut = hoiNut.data?.[voucher.id] ?? actions?.nut?.[voucher.id];
  const can = voucherActionAvailability(voucher, viewer, nut);
  /** Mở một hộp thao tác rồi đóng hộp chi tiết. */
  const mo = (open: () => void) => () => { open(); onOpenChange(false); };
  const isVerified = !!voucher.verified_at;
  const canSettleReservation = chuaXuLyCoc && voucher.type === "INCOME" && !voucher.contract_id &&
    voucher.approval_status === "APPROVED" && voucher.items.some((item) => item.is_deposit) &&
    canUse(viewer.perms, "deposits", "refund") && canUse(viewer.perms, "income_expenses", "approve");

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className={
            isMobile
              ? "max-w-full w-full h-[95vh] !top-auto !bottom-0 !left-0 !translate-x-0 !translate-y-0 rounded-t-2xl rounded-b-none p-4 overflow-y-auto data-[state=open]:!slide-in-from-bottom data-[state=closed]:!slide-out-to-bottom"
              : "sm:max-w-[680px] max-h-[90vh] overflow-y-auto"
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
          {/* Đọc lại phiếu (realtime / bản mới sau khi mở): vạch mảnh mép trên thay cho chữ
              "Đang cập nhật…" — chủ chốt 02/10/2026; nút thao tác vẫn khoá theo `locked`. */}
          <RefreshBar active={locked} label="Đang cập nhật phiếu" />
          {isMobile && (
            <div className="absolute top-2 left-1/2 -translate-x-1/2 w-10 h-1 bg-zinc-300 rounded-full" />
          )}
          <DialogHeader
            className={`flex flex-row items-center justify-between border-b pb-3 ${
              isMobile ? "pt-3" : ""
            }`}
          >
            <DialogTitle className="text-primary uppercase tracking-wide">
              Thông tin thu/chi
            </DialogTitle>
            <DialogDescription className="sr-only">
              Xem nội dung phiếu, chứng từ đính kèm và lịch sử xử lý.
            </DialogDescription>
          </DialogHeader>

          <QueryRegion label="nhật ký phiếu" queries={[historyQuery]} skeleton="none"><></></QueryRegion>
          {invoiceId&&<QueryRegion label="hoá đơn liên quan" queries={[relatedInvoiceQuery]} skeleton="none"><></></QueryRegion>}
          {/* Chủ chốt 30/09/2026: nội dung hiện ngay (bản xem trước / làm mới ngầm) nhưng
              MỌI nút thao tác khoá tới khi bản đọc mới về. Ngoài fieldset chỉ còn phần CHỈ
              ĐỂ XEM: nút đóng, Thử lại của vùng đọc phụ, ô ảnh đính kèm, lịch sử. `grid
              gap-4` giữ khoảng cách như khi các khối là con trực tiếp của DialogContent. */}
          <fieldset className="m-0 grid min-w-0 gap-4 border-0 p-0" disabled={locked}>
          {/* Section header với action buttons bên phải */}
          <div className="flex items-center justify-between mt-1">
            <SectionTitle>Thông tin chung</SectionTitle>
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {actions && (
                <>
                  <VoucherMoneyButtons look="dialog" voucher={voucher} nut={nut} actions={actions} onPressed={() => onOpenChange(false)} />
                  {can.edit.show && (chuaXuLyCoc || voucher.posting_status === 'POSTED') && (
                    <span title={can.edit.title} className="inline-flex shrink-0">
                      <Button size="icon" className="h-8 w-8 bg-amber-500 hover:bg-amber-600" disabled={can.edit.disabled} aria-label={can.edit.title} onClick={mo(() => actions.edit(voucher))}>
                        <Pencil className="h-4 w-4 text-white" />
                      </Button>
                    </span>
                  )}
                  {can.annotate && (
                    <Button
                      size="icon"
                      className="h-8 w-8 bg-sky-600 hover:bg-sky-700"
                      title="Bổ sung chứng từ / ghi chú"
                      aria-label="Bổ sung chứng từ / ghi chú"
                      onClick={mo(() => actions.quickEdit(voucher))}
                    >
                      <FilePlus2 className="h-4 w-4 text-white" />
                    </Button>
                  )}
                  {can.restore && (
                    <Button size="icon" className="h-8 w-8 bg-green-600 hover:bg-green-700" title="Khôi phục phiếu (Super Admin)" onClick={mo(() => actions.restore(voucher))}>
                      <RotateCcw className="h-4 w-4 text-white" />
                    </Button>
                  )}
                  {can.copy && (
                    <Button size="icon" className="h-8 w-8 bg-blue-600 hover:bg-blue-700" title="Tạo bản sao (phiếu mới với thông tin phiếu này)" onClick={mo(() => actions.copy(voucher))}>
                      <CopyPlus className="h-4 w-4 text-white" />
                    </Button>
                  )}
                  {can.verify && (
                    <Button
                      size="icon"
                      className={isVerified ? "h-8 w-8 bg-emerald-600 hover:bg-emerald-700" : "h-8 w-8 bg-zinc-400 hover:bg-emerald-600"}
                      title={isVerified
                        ? `Đã kiểm bởi ${voucher.verified_by_name ?? ""}${voucher.verified_note ? " — " + voucher.verified_note : ""}`
                        : "Đánh dấu đã kiểm tra"}
                      onClick={mo(() => actions.verify(voucher))}
                    >
                      <BadgeCheck className="h-4 w-4 text-white" />
                    </Button>
                  )}
                  <Button size="icon" className="h-8 w-8 bg-slate-500 hover:bg-slate-600" title="Xem lịch sử phiếu" onClick={mo(() => actions.history(voucher))}>
                    <History className="h-4 w-4 text-white" />
                  </Button>
                  {can.stopRecurring && (
                    <Button size="icon" className="h-8 w-8 bg-zinc-500 hover:bg-zinc-600" title="Dừng lặp lại (giữ phiếu + các phiếu đã sinh)" onClick={mo(() => actions.stopRecurring(voucher.id))}>
                      <CalendarX className="h-4 w-4 text-white" />
                    </Button>
                  )}
                </>
              )}
              <Button
                size="icon"
                variant="default"
                className="h-8 w-8 bg-blue-500 hover:bg-blue-600"
                title="In phiếu"
                onClick={() =>
                  window.open(
                    `/income-expense/print/${voucher.id}`,
                    "_blank",
                    "noopener,width=900,height=1000"
                  )
                }
              >
                <Printer className="h-4 w-4 text-white" />
              </Button>
            </div>
          </div>

          <VoucherMoneyNotes voucher={voucher} nut={nut} coNut={!!actions} docHong={hoiNut.isError} onRetry={() => void hoiNut.refetch()} />
          {/* Bảng key-value */}
          <div className="rounded-md border border-zinc-200 overflow-hidden">
            <Row
              label="Mã phiếu"
              value={
                <div className="flex items-center gap-2">
                  <span className="font-medium">{voucher.code}</span>
                  <VoucherStatusBadge state={trangThaiPhieu(voucher, nut)} phieu={voucher} />
                  <VoucherRevisionBadges voucherId={voucher.id} />
                </div>
              }
            />
            <Row label="Tên" value={voucher.name} />
            <Row
              label="Số tiền"
              value={
                <span
                  className={
                    voucher.type === "INCOME"
                      ? "text-green-600 font-medium"
                      : "text-red-600 font-medium"
                  }
                >
                  {voucher.type === "INCOME" ? "+" : "-"}
                  {formatVND(voucher.total_amount)}
                </span>
              }
            />
            <Row label="Sổ quỹ" value={voucher.account_name} />
            <Row
              label="Tòa nhà"
              value={
                voucher.building_name
                  ? `${voucher.building_name}${
                      voucher.room_name ? " / " + voucher.room_name : ""
                    }`
                  : "—"
              }
            />
            {voucher.invoice_id && (
              <Row
                label="Hoá đơn liên quan"
                value={
                  <Link
                    to={`/invoices/${voucher.invoice_id}`}
                    onClick={() => onOpenChange(false)}
                    className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-700 hover:underline font-medium"
                    title="Mở trang chi tiết hoá đơn"
                  >
                    {relatedInvoice
                      ? relatedInvoice.invoice_number ||
                        (relatedInvoice.billing_month
                          ? `Hoá đơn kỳ ${fmtBillingMonth(relatedInvoice.billing_month)}`
                          : "Xem hoá đơn")
                      : "Xem hoá đơn"}
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Link>
                }
              />
            )}
            {/* Khoản thu hoá đơn kiểu mới: hình thức thu + nút đổi (đợt 1 sửa phiếu). */}
            <CollectionMethodAction
              voucher={voucher}
              row={(label, value) => <Row label={label} value={value} />}
              locked={locked}
            />
            <Row
              label={isExpense ? "Người nhận" : "Người nộp"}
              value={nguoiNhanPhieu(voucher)}
            />
            {/* Phiếu hoa hồng chưa chi: chọn quản lý nhận để trả qua lương. */}
            <CommissionManagerAction
              voucher={voucher}
              row={(label, value) => <Row label={label} value={value} />}
              locked={locked}
            />
            {isExpense && voucher.receive_bank_account && (
              <Row label="Số TK nhận" value={voucher.receive_bank_account} />
            )}
            {isExpense && voucher.receive_bank_name && (
              <Row label="Ngân hàng nhận" value={voucher.receive_bank_name} />
            )}
            <Row
              label="Thời gian"
              value={
                voucher.voucher_date
                  ? format(new Date(voucher.voucher_date), "dd-MM-yyyy")
                  : "—"
              }
            />
            {ngayTien && <Row {...ngayTien} />}
            <Row
              label="Ngày tạo"
              value={
                voucher.created_at
                  ? format(new Date(voucher.created_at), "dd-MM-yyyy HH:mm")
                  : "—"
              }
            />
            <Row label="Người tạo" value={nguoiTaoPhieu(voucher)} />
            {voucher.repeat_cycle && voucher.repeat_cycle !== "NONE" && (
              <Row
                label="Lặp lại"
                value={
                  <span>
                    {{
                      WEEK: "Hàng tuần",
                      MONTH: "Hàng tháng",
                      QUARTER: "Hàng quý",
                      YEAR: "Hàng năm",
                    }[voucher.repeat_cycle as string] || voucher.repeat_cycle}
                    {voucher.repeat_infinity
                      ? " · vô hạn"
                      : voucher.repeat_count
                      ? ` · ${voucher.repeat_count} lần`
                      : ""}
                    {voucher.repeat_next_date
                      ? ` · kế tiếp ${format(
                          new Date(voucher.repeat_next_date),
                          "dd-MM-yyyy"
                        )}`
                      : ""}
                  </span>
                }
              />
            )}
            {voucher.repeat_parent_id && (
              <Row
                label="Phiếu gốc"
                value={
                  <span className="text-xs text-muted-foreground">
                    Tự động lập từ phiếu cha
                  </span>
                }
              />
            )}
            <Row
              label="Hạch toán kết quả kinh doanh"
              value={kqkdStatusLabel(voucher)}
            />
            {(voucher.notes || coGhiChuHeThong(voucher)) && (
              <Row
                label="Ghi chú"
                value={
                  <VoucherNote
                    voucher={voucher}
                    fallbackNotes={voucher.notes}
                    enabled={open}
                  />
                }
              />
            )}
          </div>

          {voucher.type === "EXPENSE" && <VoucherMaterialSlot voucherId={voucher.id} typeIds={voucher.items.map(item => item.income_expense_type_id)} />}
          {/* Chi tiền qua app ngân hàng — mobile, phiếu chi có STK người nhận */}
          {settlement.data && <ReservationSettlementDetails key={settlement.data.id} settlement={settlement.data} onImageOpenChange={setSettlementLightboxOpen} />}
          {needsSettlementLookup && settlement.error && <p role="alert" className="text-sm text-destructive">Không tải được thông tin xử lý cọc. <button className="underline" onClick={() => void settlement.refetch()}>Thử lại</button></p>}
          {isMobile && isExpense && !isCancelled && voucher.receive_bank_account && (
            <Button
              className="w-full bg-emerald-600 hover:bg-emerald-700 text-white"
              onClick={() => setPaySheetOpen(true)}
            >
              <Banknote className="h-4 w-4 mr-2" />
              Chi tiền qua app ngân hàng
            </Button>
          )}

          {/* Hạng mục */}
          {voucher.items.length === 0 && <p className="text-sm text-muted-foreground">Phiếu này không có hạng mục (dữ liệu cũ hoặc phiếu hệ thống).</p>}
          {voucher.items && voucher.items.length > 0 && (
            <>
              <SectionTitle>Hạng mục</SectionTitle>
              <div className="rounded-md border border-zinc-200 overflow-hidden">
                {voucher.items.map((item, idx) => (
                  <div
                    key={item.id}
                    className={`grid grid-cols-[1fr_180px] ${
                      idx > 0 ? "border-t border-zinc-200" : ""
                    }`}
                  >
                    <div className="px-4 py-2.5 text-sm border-r border-zinc-200">
                      {item.type_name}
                      {item.description ? (
                        <span className="text-muted-foreground ml-1">
                          — {item.description}
                        </span>
                      ) : null}
                      {formatPeriod(item.start_date, item.end_date) ? (
                        <div className="text-xs text-muted-foreground mt-0.5">
                          Kỳ: {formatPeriod(item.start_date, item.end_date)}
                        </div>
                      ) : null}
                    </div>
                    <div className="px-4 py-2.5 text-sm text-right">
                      {formatVND(Number(item.amount))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          </fieldset>

          {/* Đính kèm — chỉ để xem, không khoá: mạng chậm vẫn mở được ảnh trong lúc chờ bản mới. */}
          {!locked && <LedgerDetail voucher={voucher} attachments={attachments}
            viewImage={setLightboxIdx} open={openBankVoucher} />}

          {attachments.length > 0 && (
            <>
              <SectionTitle>Đính kèm</SectionTitle>
              <div className="flex flex-wrap gap-3">
                {attachments.map((url, idx) => (
                  <button
                    type="button"
                    key={url}
                    onClick={() => setLightboxIdx(idx)}
                    className="group relative w-24 h-24 rounded-md border border-zinc-200 overflow-hidden bg-zinc-50 hover:border-primary hover:shadow-md transition-all cursor-zoom-in"
                    title="Click để xem lớn"
                  >
                    {isPdfAttachment(url) ? (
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

          {/* Từng lần sửa phiếu khi chưa chi, và lần đổi hình thức thu */}
          <div className="mt-4">
            <RevisionHistory voucherId={voucher.id} />
          </div>

          {/* Nhật ký thao tác (huỷ / khôi phục / duyệt / sửa …) */}
          {history.length > 0 && (
            <>
              <SectionTitle>
                <span className="inline-flex items-center gap-1.5">
                  <History className="h-4 w-4" />
                  Lịch sử thao tác
                </span>
              </SectionTitle>
              <div className="rounded-md border border-zinc-200 overflow-hidden divide-y divide-zinc-200">
                {history.map((h) => {
                  // Trước 25/09 mọi sự kiện không phải "Khôi phục" đều hiện "Huỷ phiếu"
                  // (kể cả Duyệt); nay nhãn theo đúng hành động.
                  const nhan = auditActionLabel(h.action);
                  return (
                    <div key={h.id} className="flex items-start gap-2 px-4 py-2.5">
                      <span
                        className={`shrink-0 mt-0.5 px-2 py-0.5 text-xs rounded ${AUDIT_TONE_CLASSES[nhan.tone]}`}
                      >
                        {nhan.label}
                      </span>
                      <div className="text-sm min-w-0">
                        <div className="text-foreground">
                          {h.actor_name || "—"}
                          <span className="text-muted-foreground">
                            {" · "}
                            {h.created_at
                              ? format(
                                  new Date(h.created_at),
                                  "dd-MM-yyyy HH:mm"
                                )
                              : ""}
                          </span>
                        </div>
                        {h.note && (
                          <div className="text-xs text-muted-foreground mt-0.5">
                            {h.note}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
          {canSettleReservation && (
            <fieldset className="m-0 min-w-0 border-0 p-0" disabled={locked}>
              <Button variant="outline" className="mt-4 w-full" onClick={() => setSettlementOpen(true)}>Xử lý bỏ cọc</Button>
            </fieldset>
          )}
        </DialogContent>
      </Dialog>

      {/* Đọc lại ⇒ UNMOUNT hộp (như main), không chỉ đóng: hộp tự chặn đóng khi đang tải
          ảnh/đang gửi; đóng từ ngoài sẽ đi vòng chốt đó và lần tải dở về muộn ghi vào form
          vừa reset. Ngoài lúc đọc lại vẫn giữ instance — cờ "kết quả chưa rõ" sống theo nó. */}
      {canSettleReservation && !locked && <ReservationSettlementDialog voucherId={voucher.id} open={settlementOpen} onOpenChange={setSettlementOpen} />}

      {/* Sheet chọn app ngân hàng để chi tiền */}
      <PayViaBankAppSheet
        open={paySheetOpen}
        onOpenChange={setPaySheetOpen}
        voucher={voucher}
      />

      {/* Lightbox xem ảnh/PDF — overlay tại chỗ, không mở tab mới */}
      <AttachmentLightbox
        attachments={attachments}
        index={lightboxIdx}
        onIndexChange={setLightboxIdx}
      />
    </>
  );
}

export default IncomeExpenseDetailDialog;
