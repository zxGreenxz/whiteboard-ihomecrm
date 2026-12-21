import type { QuickExpenseActions } from '@/hooks/income-expenses/useQuickExpense';
import { QuickExpenseBatchButton, QuickExpenseFeedback } from './QuickExpenseActions';
import {VoucherPartialError,voucherFailureMessage} from '@/lib/voucherFeedback';
import {getBatchAccountIssue} from '@/hooks/income-expenses/batch';
import {QueryRegion} from '@/components/errors/QueryRegion';
import { useVoucherWithBatch } from "@/hooks/useVoucherDetail";
import { useMemo, useState } from "react";
import { X, Ban, Layers, ChevronRight, Pencil, FileText } from "lucide-react";
import { format } from "date-fns";
import { formatPeriod } from "@/lib/monthPeriod";
import { StorageImage } from "@/components/ui/storage-image";
import { AttachmentLightbox } from "@/components/ui/attachment-lightbox";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { useAccounts } from "@/hooks/useAccounts";
import { useUpdateBatchAccount } from "@/hooks/useIncomeExpenses";
import { useVoucherCancelEligibility, type VoucherActions } from "@/hooks/income-expenses/useVoucherActions";
import type {
  IncomeExpenseBatchSummary,
  IncomeExpenseWithRelations,
} from "@/hooks/useIncomeExpenses";
import IncomeExpenseDetailMobile from "./IncomeExpenseDetailMobile";
import BatchAccountReasonDialog from "./BatchAccountReasonDialog";
import { VoucherSheetReadState } from "./VoucherReadState";
import { detailReadErrorMessage, useSheetStill } from "./voucherSheetState";

interface Props {
  quickExpense?: QuickExpenseActions;
  batch: IncomeExpenseBatchSummary;
  onClose: () => void;
  onCancelBatch?: (batchId: string) => void;
  onEditVoucher?: (voucher: IncomeExpenseWithRelations) => void;
  onCancelVoucher?: VoucherActions["cancel"];
  onApproveVoucher?: (voucher: IncomeExpenseWithRelations) => void;
}

const fmtVND = (n: number) => `${n.toLocaleString("vi-VN")} đ`;
const isPdf = (url: string) => /\.pdf(\?|$)/i.test(url);

/**
 * Chi tiết phiếu tổng — bottom-sheet warm-neutral, dựng cùng "ngôn ngữ Thu tiền".
 * Hiện thông tin đợt + đính kèm dùng chung + danh sách phiếu con; chạm phiếu con
 * → mở chi tiết phiếu (IncomeExpenseDetailMobile). Giữ nguyên nghiệp vụ của dialog
 * cũ: huỷ cả đợt, đổi sổ quỹ cả đợt (admin), sửa/huỷ/duyệt từng phiếu con.
 */
export function IncomeExpenseBatchDetailMobile(props: Props) {
  const detail = useVoucherWithBatch(props.batch.vouchers[0]?.id);
  const batchData = detail.data?.batch;
  const ready = !detail.isFetching && detail.isFetchedAfterMount && detail.isSuccess && !!batchData && batchData.id === props.batch.id;
  const still = useSheetStill(ready ? "content" : "state");
  if (!ready || !batchData) {
    return (
      <VoucherSheetReadState
        title="CHI TIẾT PHIẾU TỔNG"
        loading={detail.isFetching}
        message={detail.isFetching ? "Đang tải chi tiết đợt…" : detailReadErrorMessage(detail.error, "Không tải được đầy đủ phiếu trong đợt hoặc bạn không còn quyền xem.")}
        onRetry={() => void detail.refetch()}
        onClose={props.onClose}
        still={still}
      />
    );
  }
  return <IncomeExpenseBatchDetailContent {...props} batch={batchData} still={still} />;
}
function IncomeExpenseBatchDetailContent({
  batch,
  onClose,
  onCancelBatch,
  onEditVoucher,
  onCancelVoucher,
  onApproveVoucher,
  quickExpense,
  still = false,
}: Props & { still?: boolean }) {
  const [child, setChild] = useState<IncomeExpenseWithRelations | null>(null);
  // Phiếu con không nằm trong trang danh sách ⇒ tự hỏi máy chủ phiếu này huỷ được không.
  const childList = useMemo(() => (child ? [child] : []), [child]);
  const childCancel = useVoucherCancelEligibility(childList);
  // Xem ảnh đính kèm dùng chung ngay trên trang (overlay), KHÔNG mở tab mới.
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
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

  const isExpense = batch.type === "EXPENSE";
  const accent = isExpense ? "#d6453f" : "#1f9d57";

  const allSameAccount =
    batch.vouchers.length > 0 &&
    batch.vouchers.every((v) => v.account_id === batch.vouchers[0].account_id);
  // Chỉ đổi sổ cả đợt khi phiếu còn hiệu lực đều Chờ duyệt (mỗi phiếu một lần sửa có lưu vết).
  const allPending = batch.vouchers.every((v) => v.approval_status !== "APPROVED");
  const sharedAccountId = allSameAccount ? batch.vouchers[0]?.account_id ?? null : null;
  const canEditAccount = isAdmin && allSameAccount && allPending && !batch.all_cancelled;

  const Row = ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div className="vd-row">
      <div className="vd-row-l">{label}</div>
      <div className="vd-row-v">{value || "—"}</div>
    </div>
  );

  return (
    // stopPropagation cho nhất quán với sheet con (chống nổi bọt khi lồng sheet).
    <div className={still ? "sheet-ov sheet-still" : "sheet-ov"} onClick={(e) => { e.stopPropagation(); onClose(); }}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grab" />
        <div className="vd-hd">
          <span className="vd-hd-t" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Layers size={15} />
            CHI TIẾT PHIẾU TỔNG
          </span>
          <button className="sheet-x" onClick={onClose} aria-label="Đóng">
            <X size={18} />
          </button>
        </div>

        <div className="vd-sec">
          <span className="vd-sec-t">Thông tin chung</span>
          <div className="vd-acts">
            <QuickExpenseBatchButton batch={batch} quick={quickExpense} />
            {batch.has_approved && onCancelBatch && (
              <button
                className="vd-act"
                style={{ background: "#f97316" }}
                aria-label="Huỷ cả đợt"
                title="Huỷ cả đợt"
                disabled={quickBusy}
                onClick={() => {
                  onCancelBatch(batch.id);
                  onClose();
                }}
              >
                <Ban size={15} />
              </button>
            )}
          </div>
        </div>
        {quickExpense && <QuickExpenseFeedback quick={quickExpense} />}

        <div className="vd-table">
          <div className="vd-row">
            <div className="vd-row-l">Tên đợt</div>
            <div className="vd-row-v">
              <b>{batch.name}</b>
              {batch.all_cancelled && (
                <span className="vd-tag" style={{ color: "#b91c1c", background: "#fee2e2" }}>
                  Đã huỷ toàn bộ
                </span>
              )}
            </div>
          </div>
          <div className="vd-row">
            <div className="vd-row-l">Tổng tiền</div>
            <div className="vd-row-v" style={{ color: accent, fontWeight: 700 }}>
              {isExpense ? "−" : "+"}
              {fmtVND(batch.total_amount)}
            </div>
          </div>
          <Row
            label="Số phiếu trong đợt"
            value={`${batch.voucher_count} phiếu (${batch.building_names.length} toà nhà)`}
          />
          <div className="vd-row">
            <div className="vd-row-l">Sổ quỹ</div>
            <div className="vd-row-v">
              {canEditAccount && sharedAccountId ? (
                <select
                  className="vd-accsel"
                  value={sharedAccountId}
                  disabled={updateBatchAccount.isPending || quickBusy}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (value && value !== sharedAccountId) {
                      setPendingAccountId(value);
                    }
                  }}
                  style={{
                    height: 34,
                    maxWidth: "100%",
                    borderRadius: 8,
                    border: "1px solid var(--line)",
                    background: "var(--surface-2)",
                    padding: "0 8px",
                    fontFamily: "var(--font)",
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: "var(--ink)",
                  }}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                      {a.bank_name ? ` (${a.bank_name})` : ""}
                    </option>
                  ))}
                </select>
              ) : (
                batch.account_name || "—"
              )}
            </div>
          </div>
          <Row label={isExpense ? "Người nhận" : "Người nộp"} value={batch.payer_name} />
          <Row
            label="Ngày"
            value={batch.voucher_date ? format(new Date(batch.voucher_date), "dd-MM-yyyy") : "—"}
          />
          <Row
            label="Ngày tạo"
            value={batch.created_at ? format(new Date(batch.created_at), "dd-MM-yyyy HH:mm") : "—"}
          />
          <Row label="Người tạo" value={batch.creator_name} />
          <Row
            label="Hạch toán KQKD"
            value={
              ((batch.vouchers?.[0]?.counts_in_business_result ?? true)
                ? "Có hạch toán"
                : "Không hạch toán") +
              (batch.business_result_accounting == null ? " (tự động)" : " (override)")
            }
          />
          {batch.notes && <Row label="Ghi chú" value={batch.notes} />}
        </div>

        {batch.attachments && batch.attachments.length > 0 && (
          <>
            <div className="vd-sec">
              <span className="vd-sec-t">Đính kèm (dùng chung)</span>
            </div>
            <div className="vd-atts">
              {batch.attachments.map((url, idx) => (
                <button
                  type="button"
                  key={url}
                  className="vd-att"
                  onClick={() => setLightboxIdx(idx)}
                  title="Xem ảnh / tệp"
                >
                  {isPdf(url) ? (
                    <FileText size={26} />
                  ) : (
                    <StorageImage value={url} alt="Đính kèm" loading="lazy" />
                  )}
                </button>
              ))}
            </div>
          </>
        )}

        <div className="vd-sec">
          <span className="vd-sec-t">Các phiếu trong đợt ({batch.voucher_count})</span>
        </div>
        <div className="bchild-list">
          {batch.vouchers.map((v) => {
            const cancelled = v.approval_status === "CANCELLED";
            const unapproved = v.approval_status === "UNAPPROVED";
            const canEditInline = (unapproved || isAdmin) && !!onEditVoucher;
            const itemName = v.items[0]?.type_name ?? "";
            const itemPeriod = formatPeriod(v.items[0]?.start_date, v.items[0]?.end_date);
            const vAccent = v.type === "INCOME" ? "#1f9d57" : "#d6453f";
            return (
              <div className={"bchild" + (cancelled ? " off" : "")} key={v.id}>
                <div className="bchild-main" onClick={() => setChild(v)}>
                  <div className="bchild-l1">
                    <span className={"bchild-code" + (cancelled ? " off" : "")}>{v.code}</span>
                    {cancelled ? (
                      <span className="vd-tag" style={{ color: "#b91c1c", background: "#fee2e2" }}>
                        Đã huỷ
                      </span>
                    ) : unapproved ? (
                      <span className="vd-tag" style={{ color: "#b45309", background: "#fef3c7" }}>
                        Chờ duyệt
                      </span>
                    ) : null}
                  </div>
                  <div className="bchild-loc">
                    {v.building_name}
                    {v.room_name ? ` / ${v.room_name}` : ""}
                  </div>
                  {(itemName || itemPeriod) && (
                    <div className="bchild-sub">
                      {itemName}
                      {itemName && itemPeriod ? " · " : ""}
                      {itemPeriod ? `Kỳ: ${itemPeriod}` : ""}
                    </div>
                  )}
                </div>
                <div className="bchild-r">
                  <span className="bchild-amt" style={{ color: vAccent }}>
                    {v.type === "INCOME" ? "+" : "−"}
                    {fmtVND(v.total_amount)}
                  </span>
                  {canEditInline ? (
                    <button
                      className="bchild-edit"
                      aria-label="Sửa phiếu"
                      disabled={quickBusy}
                      title={unapproved ? "Sửa phiếu chờ duyệt" : "Sửa phiếu (Super Admin)"}
                      onClick={() => {
                        onClose();
                        onEditVoucher?.(v);
                      }}
                    >
                      <Pencil size={14} />
                    </button>
                  ) : (
                    <ChevronRight size={16} style={{ color: "var(--ink-faint)" }} onClick={() => setChild(v)} />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Chi tiết phiếu con — sheet chồng lên */}
      {child && (
        <IncomeExpenseDetailMobile
          quickExpense={quickExpense}
          voucher={child}
          previewVoucher={child}
          cancelEligibility={childCancel.cancelEligibility}
          incomeCancelEligibility={childCancel.incomeCancelEligibility}
          onClose={() => setChild(null)}
          onEdit={
            onEditVoucher
              ? (v) => {
                  setChild(null);
                  onClose();
                  onEditVoucher(v);
                }
              : undefined
          }
          onCancel={
            onCancelVoucher && !(child.type === "INCOME" ? childCancel.checkingIncome : childCancel.checkingFlex)
              ? (id, _type, row) => {
                  if (!row || row.id !== id || child.id !== id ||
                      row.organization_id !== child.organization_id || row.type !== child.type) return;
                  setChild(null);
                  onCancelVoucher(id, row.type, row, childCancel);
                }
              : undefined
          }
          onApprove={
            onApproveVoucher
              ? (v) => {
                  setChild(null);
                  onApproveVoucher(v);
                }
              : undefined
          }
        />
      )}

      <AttachmentLightbox
        attachments={batch.attachments ?? []}
        index={lightboxIdx}
        onIndexChange={setLightboxIdx}
      />

      <QueryRegion label="sổ quỹ để đổi cả đợt" queries={[accountsQuery]} skeleton="none">{null}</QueryRegion>
      {!!issue&&<div role="alert" className="text-sm text-destructive">{voucherFailureMessage(issue,"đổi sổ quỹ cả đợt")}</div>}
      <BatchAccountReasonDialog
        open={!!pendingAccountId}
        onOpenChange={(o) => {
          if (!o) setPendingAccountId(null);
        }}
        fromName={batch.account_name}
        toName={accounts.find((a) => a.id === pendingAccountId)?.name ?? null}
        voucherCount={batch.vouchers.filter((v) => v.approval_status !== "CANCELLED").length}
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
    </div>
  );
}

export default IncomeExpenseBatchDetailMobile;
