import { LedgerDetail } from "@/components/bank-reconcile/LedgerSlot";
import {QueryRegion} from '@/components/errors/QueryRegion';
import { RefreshBar } from '@/components/loading/LoadingState';
import { useIncomeExpenseDetail } from "@/hooks/income-expenses/detailRead";
import { hasCompleteVoucherDetail } from "@/lib/incomeExpenseDetailRead";
import { useNavigate } from "react-router-dom";
import { ReservationSettlementDetails } from "@/components/deposits/ReservationSettlementDetails";
import { useQuery } from "@tanstack/react-query";
import {
  X,
  Pencil,
  FilePlus2,
  Printer,
  ChevronRight,
  Banknote,
  FileText,
  RotateCcw,
  History,
  CopyPlus,
  BadgeCheck,
  CalendarX,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { batBuoc } from "@/lib/queryGuard";
import { StorageImage } from "@/components/ui/storage-image";
import { isPdfAttachment } from "@/lib/postingEvidenceItems";
import { AttachmentLightbox } from "@/components/ui/attachment-lightbox";
import { formatPeriod } from "@/lib/monthPeriod";
import { kqkdStatusLabel } from "@/lib/kqkd";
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
import { VoucherStatusTag } from "@/components/income-expenses/VoucherStatusBadge";
import { RevisionHistory, VoucherRevisionBadges } from "@/components/income-expenses/RevisionSummary";
import { CollectionMethodAction } from "@/components/income-expenses/CollectionMethodAction";
import { CommissionManagerAction } from "./CommissionManagerAction";
import { getVoucherDisplayAttachments } from '@/lib/incomeExpenseSupplement';
import PayViaBankAppSheet from "@/components/income-expenses/PayViaBankAppSheet";
import { VoucherMaterialSlot } from "@/components/materials/flow/MaterialFlowSlots";
import {
  VoucherNote,
  coGhiChuHeThong,
} from "@/components/income-expenses/VoucherNote";
import {
  useIncomeExpenseHistory,
  type IncomeExpenseWithRelations,
} from "@/hooks/useIncomeExpenses";
import { ReservationSettlementDialog } from "@/components/deposits/ReservationSettlementDialog";
import { VoucherSheetReadState } from "@/components/income-expenses/VoucherReadState";
import { detailReadErrorMessage, useSheetStill, voucherDetailView } from "@/components/income-expenses/voucherSheetState";

interface Props {
  openBankVoucher?: (id: string) => void;
  voucher?: IncomeExpenseWithRelations;
  voucherId?: string;
  /** Tổ chức của dòng vừa bấm — chỉ để tải chi tiết song song (loadIncomeExpenseDetail). */
  organizationIdHint?: string | null;
  /** Dòng danh sách vừa bấm: hiện ngay làm bản xem trước, nút khoá tới khi bản đọc mới về. */
  previewVoucher?: IncomeExpenseWithRelations | null;
  onClose: () => void;
  /** Bộ thao tác của màn đang đặt tấm này. Không đưa thì chỉ để xem. */
  actions?: VoucherActions;
}

const fmtVND = (n: number) => `${n.toLocaleString("vi-VN")} đ`;
const fmtBillingMonth = (m: string | null | undefined) => {
  const match = /^(\d{4})-(\d{2})$/.exec(m ?? "");
  return match ? `${match[2]}/${match[1]}` : m ?? "";
};

const REPEAT_LABEL: Record<string, string> = {
  WEEK: "Hàng tuần",
  MONTH: "Hàng tháng",
  QUARTER: "Hàng quý",
  YEAR: "Hàng năm",
};

/**
 * Chi tiết phiếu thu/chi — bottom-sheet warm-neutral, dựng theo handoff Claude
 * Design (ui_kits/mobile-app: VoucherDetailSheet). Nối dữ liệu THẬT
 * (IncomeExpenseWithRelations), cùng bộ nút với IncomeExpenseDetailDialog. Hiển thị trong khung .cm-app.
 */
export function IncomeExpenseDetailMobile(props: Props) {
  const detail = useIncomeExpenseDetail(
    props.voucherId ?? props.voucher?.id,
    true,
    props.organizationIdHint ?? props.previewVoucher?.organization_id ?? props.voucher?.organization_id,
    props.previewVoucher,
  );
  const view = voucherDetailView(detail, (data) => hasCompleteVoucherDetail(data as IncomeExpenseWithRelations | null));
  const still = useSheetStill(view.show ? "content" : "state");
  if (!view.show) {
    const message = detail.isFetching ? "Đang tải chi tiết phiếu…" : detail.isSuccess && !detail.data ? "Phiếu không còn khả dụng hoặc bạn không còn quyền xem." : detailReadErrorMessage(detail.error, "Không tải được đầy đủ chi tiết phiếu.");
    return (
      <VoucherSheetReadState
        title="THÔNG TIN THU/CHI"
        loading={detail.isFetching}
        message={message}
        onRetry={() => void detail.refetch()}
        onClose={props.onClose}
        still={still}
      />
    );
  }
  return <IncomeExpenseDetailMobileContent {...props} voucher={detail.data!} still={still} locked={view.locked} />;
}

function IncomeExpenseDetailMobileContent({
  voucher: v,
  onClose,
  actions,
  still = false,
  openBankVoucher,
  locked = false,
}: Props & { voucher: IncomeExpenseWithRelations; still?: boolean; locked?: boolean }) {
  const navigate = useNavigate();
  const attachments = getVoucherDisplayAttachments(v);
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
  // Xem ảnh đính kèm ngay trên trang (overlay), KHÔNG mở tab mới.
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const viewer = useVoucherViewer();
  const hoiNut = useThuChiNut(useMemo(() => [v.id], [v.id]));
  const isSettlementLeg = v.system_source?.startsWith("reservation.") ?? false;
  const needsSettlementLookup = isSettlementLeg || (v.type === "INCOME" && !v.contract_id && v.items.some((item) => item.is_deposit));
  const settlement = useReservationSettlementForVoucher(v.id, needsSettlementLookup);
  /** Phiếu không thuộc hồ sơ xử lý cọc nào. */
  const chuaXuLyCoc = !isSettlementLeg && (!needsSettlementLookup || (settlement.isSuccess && !settlement.data));
  const canSettleReservation = chuaXuLyCoc && v.type === "INCOME" && !v.contract_id &&
    v.approval_status === "APPROVED" && v.items.some((item) => item.is_deposit) &&
    canUse(viewer.perms, "deposits", "refund") && canUse(viewer.perms, "income_expenses", "approve");
  const historyQuery = useIncomeExpenseHistory(v.id);
  const history=historyQuery.data??[];

  const invoiceId = v.invoice_id ?? null;
  const relatedInvoiceQuery = useQuery({
    meta:{errorDisplay:"inline",label:"hoá đơn liên quan"},
    queryKey: ["ie-related-invoice", invoiceId],
    enabled: !!invoiceId,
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

  const isCancelled = v.approval_status === "CANCELLED";
  const isExpense = v.type === "EXPENSE";
  const ngayTien = dongNgayTien(v.type, v);
  const accent = v.type === "INCOME" ? "#1f9d57" : "#d6453f";
  // Chi, Hoàn tác, Huỷ: máy chủ trả lời từng phiếu. Các nút còn lại: src/lib/voucherActionRules.ts.
  const nut = hoiNut.data?.[v.id] ?? actions?.nut?.[v.id];
  const can = voucherActionAvailability(v, viewer, nut);
  /** Mở một hộp thao tác rồi đóng tấm chi tiết. */
  const mo = (open: () => void) => () => { open(); onClose(); };
  const isVerified = !!v.verified_at;

  const Row = ({
    label,
    value,
    mono,
    /** Bỏ cột nhãn, cho giá trị chiếm trọn bề ngang (ô Ghi chú trên điện thoại). */
    full,
  }: {
    label: string;
    value: React.ReactNode;
    mono?: boolean;
    full?: boolean;
  }) => (
    <div className={full ? "vd-row vd-row-full" : "vd-row"}>
      {full ? null : <div className="vd-row-l">{label}</div>}
      <div
        className="vd-row-v"
        style={mono ? { fontFamily: "var(--mono)", fontSize: 13 } : undefined}
      >
        {value || "—"}
      </div>
    </div>
  );

  return (
    // stopPropagation: khi sheet này lồng trong sheet khác (vd phiếu con trong
    // chi tiết phiếu tổng), chạm nền KHÔNG được nổi bọt lên overlay cha → tránh
    // đóng luôn cả 2 lớp. Dialog portal vẫn nổi bọt theo cây React; chỉ chạm
    // trực tiếp nền này mới đóng chi tiết, không đóng khi thao tác dialog con.
    <div className={still ? "sheet-ov sheet-still" : "sheet-ov"} onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        {/* Đọc lại phiếu: vạch mảnh mép trên thay chữ "Đang cập nhật…" (chủ chốt 02/10/2026). */}
        <RefreshBar active={locked} label="Đang cập nhật phiếu" />
        <div className="sheet-grab" />
        <div className="vd-hd">
          <span className="vd-hd-t">THÔNG TIN THU/CHI</span>
          <button className="sheet-x" onClick={onClose} aria-label="Đóng">
            <X size={18} />
          </button>
        </div>

        <QueryRegion label="nhật ký phiếu" queries={[historyQuery]} skeleton="none"><></></QueryRegion>
        {invoiceId&&<QueryRegion label="hoá đơn liên quan" queries={[relatedInvoiceQuery]} skeleton="none"><></></QueryRegion>}
        {/* Chủ chốt 30/09/2026: nội dung hiện ngay (bản xem trước / làm mới ngầm) nhưng
            MỌI nút thao tác khoá tới khi bản đọc mới về — fieldset disabled khoá cả nút của
            component con (Đổi hình thức thu, gán QL…). Ngoài fieldset chỉ còn phần CHỈ ĐỂ
            XEM: nút Đóng, Thử lại của vùng đọc phụ, ô ảnh đính kèm, lịch sử. */}
        <fieldset className="vd-lock" disabled={locked}>
        <div className="vd-sec">
          <span className="vd-sec-t">Thông tin chung</span>
          <div className="vd-acts">
            {actions && (
              <>
                {can.edit.show && (chuaXuLyCoc || v.posting_status === 'POSTED') && (
                  <button className="vd-act" style={{ background: "#f59e0b" }} disabled={can.edit.disabled} aria-label={can.edit.title} title={can.edit.title} onClick={mo(() => actions.edit(v))}>
                    <Pencil size={15} />
                  </button>
                )}
                {can.annotate && (
                  <button className="vd-act" style={{ background: "#0284c7" }} aria-label="Bổ sung chứng từ / ghi chú" onClick={mo(() => actions.quickEdit(v))}>
                    <FilePlus2 size={15} />
                  </button>
                )}
                {can.restore && (
                  <button className="vd-act" style={{ background: "#16a34a" }} aria-label="Khôi phục" onClick={mo(() => actions.restore(v))}>
                    <RotateCcw size={15} />
                  </button>
                )}
                {can.copy && (
                  <button className="vd-act" style={{ background: "#2563eb" }} aria-label="Tạo bản sao" onClick={mo(() => actions.copy(v))}>
                    <CopyPlus size={15} />
                  </button>
                )}
                {can.verify && (
                  <button
                    className="vd-act"
                    style={{ background: isVerified ? "#059669" : "#a1a1aa" }}
                    aria-label={isVerified ? "Đã kiểm tra" : "Đánh dấu đã kiểm tra"}
                    title={isVerified ? `Đã kiểm bởi ${v.verified_by_name ?? ""}${v.verified_note ? " — " + v.verified_note : ""}` : undefined}
                    onClick={mo(() => actions.verify(v))}
                  >
                    <BadgeCheck size={15} />
                  </button>
                )}
                <button className="vd-act" style={{ background: "#64748b" }} aria-label="Xem lịch sử phiếu" onClick={mo(() => actions.history(v))}>
                  <History size={15} />
                </button>
                {can.stopRecurring && (
                  <button className="vd-act" style={{ background: "#71717a" }} aria-label="Dừng lặp lại" onClick={mo(() => actions.stopRecurring(v.id))}>
                    <CalendarX size={15} />
                  </button>
                )}
              </>
            )}
            <button
              className="vd-act"
              style={{ background: "#3b82f6" }}
              aria-label="In"
              onClick={() =>
                window.open(
                  `/income-expense/print/${v.id}`,
                  "_blank",
                  "noopener,width=900,height=1000",
                )
              }
            >
              <Printer size={15} />
            </button>
          </div>
        </div>

        {actions && <VoucherMoneyButtons look="sheet" voucher={v} nut={nut} actions={actions} onPressed={onClose} />}
        <VoucherMoneyNotes voucher={v} nut={nut} coNut={!!actions} docHong={hoiNut.isError} onRetry={() => void hoiNut.refetch()} />

        <div className="vd-table">
          <div className="vd-row">
            <div className="vd-row-l">Mã phiếu</div>
            <div className="vd-row-v">
              <b>{v.code}</b>
              <VoucherStatusTag state={trangThaiPhieu(v, nut)} phieu={v} className="vd-tag" />
              <VoucherRevisionBadges voucherId={v.id} />
            </div>
          </div>
          <Row label="Tên" value={v.name} />
          <div className="vd-row">
            <div className="vd-row-l">Số tiền</div>
            <div className="vd-row-v" style={{ color: accent, fontWeight: 700 }}>
              {v.type === "INCOME" ? "+" : "−"}
              {fmtVND(v.total_amount)}
            </div>
          </div>
          <Row label="Sổ quỹ" value={v.account_name} />
          <Row
            label="Tòa nhà"
            value={
              v.building_name
                ? `${v.building_name}${v.room_name ? " / " + v.room_name : ""}`
                : "—"
            }
          />
          {v.invoice_id && (
            <div className="vd-row">
              <div className="vd-row-l">Hoá đơn liên quan</div>
              <div className="vd-row-v">
                <button
                  className="vd-link"
                  onClick={() => {
                    onClose();
                    navigate(`/invoices/${v.invoice_id}`);
                  }}
                >
                  {relatedInvoice
                    ? relatedInvoice.invoice_number ||
                      (relatedInvoice.billing_month
                        ? `Hoá đơn kỳ ${fmtBillingMonth(relatedInvoice.billing_month)}`
                        : "Xem hoá đơn")
                    : "Xem hoá đơn"}
                  <ChevronRight size={13} />
                </button>
              </div>
            </div>
          )}
          {/* Khoản thu hoá đơn kiểu mới: hình thức thu + nút đổi (đợt 1 sửa phiếu). */}
          <CollectionMethodAction
            voucher={v}
            row={(label, value) => <Row label={label} value={value} />}
            locked={locked}
          />
          <Row
            label={isExpense ? "Người nhận" : "Người nộp"}
            value={nguoiNhanPhieu(v)}
          />
          {/* Phiếu hoa hồng chưa chi: chọn quản lý nhận để trả qua lương. */}
          <CommissionManagerAction
            voucher={v}
            row={(label, value) => <Row label={label} value={value} />}
            locked={locked}
          />
          {isExpense && v.receive_bank_account && (
            <Row label="Số TK nhận" value={v.receive_bank_account} mono />
          )}
          {isExpense && v.receive_bank_name && (
            <Row label="Ngân hàng nhận" value={v.receive_bank_name} />
          )}
          <Row
            label="Thời gian"
            value={
              v.voucher_date ? format(new Date(v.voucher_date), "dd-MM-yyyy") : "—"
            }
            mono
          />
          {ngayTien && <Row {...ngayTien} mono />}
          <Row
            label="Ngày tạo"
            value={
              v.created_at
                ? format(new Date(v.created_at), "dd-MM-yyyy HH:mm")
                : "—"
            }
            mono
          />
          <Row label="Người tạo" value={nguoiTaoPhieu(v)} />
          {v.repeat_cycle && v.repeat_cycle !== "NONE" && (
            <Row
              label="Lặp lại"
              value={
                <span>
                  {REPEAT_LABEL[v.repeat_cycle] || v.repeat_cycle}
                  {v.repeat_infinity
                    ? " · vô hạn"
                    : v.repeat_count
                      ? ` · ${v.repeat_count} lần`
                      : ""}
                  {v.repeat_next_date
                    ? ` · kế tiếp ${format(new Date(v.repeat_next_date), "dd-MM-yyyy")}`
                    : ""}
                </span>
              }
            />
          )}
          <Row label="Hạch toán KQKD" value={kqkdStatusLabel(v)} />
          {(v.notes || coGhiChuHeThong(v)) && (
            <Row
              label="Ghi chú"
              full
              value={<VoucherNote voucher={v} fallbackNotes={v.notes} />}
            />
          )}
        </div>

        {v.type === 'EXPENSE' && <VoucherMaterialSlot voucherId={v.id} typeIds={v.items.map(item => item.income_expense_type_id)} />}
        {settlement.data && <ReservationSettlementDetails key={settlement.data.id} settlement={settlement.data} />}
        {needsSettlementLookup && settlement.error && <p role="alert" className="text-sm text-destructive">Không tải được thông tin xử lý cọc. <button className="underline" onClick={() => void settlement.refetch()}>Thử lại</button></p>}

        {isExpense && !isCancelled && v.receive_bank_account && (
          <button className="vd-pay" onClick={() => setPaySheetOpen(true)}>
            <Banknote size={16} />
            Chi tiền qua app ngân hàng
          </button>
        )}

        {v.items.length === 0 && <p>Phiếu này không có hạng mục (dữ liệu cũ hoặc phiếu hệ thống).</p>}
        {v.items && v.items.length > 0 && (
          <>
            <div className="vd-sec">
              <span className="vd-sec-t">Hạng mục</span>
            </div>
            <div className="vd-table">
              {v.items.map((it) => (
                <div className="vd-irow" key={it.id}>
                  <div className="vd-irow-l">
                    {it.type_name}
                    {it.description ? (
                      <span className="vd-irow-desc"> — {it.description}</span>
                    ) : null}
                    {formatPeriod(it.start_date, it.end_date) ? (
                      <div className="cd-pay-sub" style={{ marginTop: 3 }}>
                        Kỳ: {formatPeriod(it.start_date, it.end_date)}
                      </div>
                    ) : null}
                  </div>
                  <div className="vd-irow-amt">{fmtVND(Number(it.amount))}</div>
                </div>
              ))}
            </div>
          </>
        )}

        </fieldset>

        {/* Chỉ để xem — không khoá: mạng chậm vẫn mở được ảnh bill trong lúc chờ bản mới. */}
        {!locked && <LedgerDetail voucher={v} attachments={attachments}
            viewImage={setLightboxIdx} open={openBankVoucher} />}

        {attachments.length > 0 && (
          <>
            <div className="vd-sec">
              <span className="vd-sec-t">Đính kèm</span>
            </div>
            <div className="vd-atts">
              {attachments.map((url, idx) => (
                <button
                  type="button"
                  key={url}
                  className="vd-att"
                  onClick={() => setLightboxIdx(idx)}
                  title="Xem ảnh / tệp"
                >
                  {isPdfAttachment(url) ? (
                    <FileText size={26} />
                  ) : (
                    <StorageImage value={url} alt="Đính kèm" loading="lazy" />
                  )}
                </button>
              ))}
            </div>
          </>
        )}

        {/* Từng lần sửa phiếu khi chưa chi, và lần đổi hình thức thu */}
        <div className="px-1 pt-3">
          <RevisionHistory voucherId={v.id} />
        </div>

        {history.length > 0 && (
          <>
            <div className="vd-sec">
              <span className="vd-sec-t">
                <History size={14} style={{ marginRight: 5, verticalAlign: -2 }} />
                Lịch sử thao tác
              </span>
            </div>
            <div className="vd-table">
              {history.map((h) => {
                // Nhãn theo đúng hành động (trước đây mọi thứ ≠ Khôi phục đều là "Huỷ phiếu").
                const nhan = auditActionLabel(h.action);
                return (
                  <div className="vd-irow" key={h.id}>
                    <div className="vd-irow-l">
                      <span className={`vd-tag ${AUDIT_TONE_CLASSES[nhan.tone]}`}>
                        {nhan.label}
                      </span>
                      <span style={{ marginLeft: 8 }}>{h.actor_name || "—"}</span>
                      {h.note ? (
                        <div className="vd-irow-desc" style={{ marginTop: 3 }}>
                          {h.note}
                        </div>
                      ) : null}
                    </div>
                    <div
                      className="vd-irow-amt"
                      style={{ fontFamily: "var(--mono)", fontSize: 12, fontWeight: 400 }}
                    >
                      {h.created_at
                        ? format(new Date(h.created_at), "dd-MM-yyyy HH:mm")
                        : ""}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
        {canSettleReservation && (
          <fieldset className="vd-lock" disabled={locked}>
            <button className="vd-pay" onClick={() => setSettlementOpen(true)}>Xử lý bỏ cọc</button>
          </fieldset>
        )}
      </div>

      <PayViaBankAppSheet
        open={paySheetOpen}
        onOpenChange={setPaySheetOpen}
        voucher={v}
      />

      {/* Đọc lại ⇒ UNMOUNT hộp (như main), không chỉ đóng: hộp tự chặn đóng khi đang tải
          ảnh/đang gửi; đóng từ ngoài sẽ đi vòng chốt đó và lần tải dở về muộn ghi vào form
          vừa reset. Ngoài lúc đọc lại vẫn giữ instance — cờ "kết quả chưa rõ" sống theo nó. */}
      {canSettleReservation && !locked && <ReservationSettlementDialog voucherId={v.id} open={settlementOpen} onOpenChange={setSettlementOpen} />}

      <AttachmentLightbox
        attachments={attachments}
        index={lightboxIdx}
        onIndexChange={setLightboxIdx}
      />
    </div>
  );
}

export default IncomeExpenseDetailMobile;
