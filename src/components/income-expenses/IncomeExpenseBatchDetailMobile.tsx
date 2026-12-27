import {VoucherPartialError,voucherFailureMessage} from '@/lib/voucherFeedback';
import {getBatchAccountIssue} from '@/hooks/income-expenses/batch';
import {QueryRegion} from '@/components/errors/QueryRegion';
import { useVoucherWithBatch } from "@/hooks/useVoucherDetail";
import { useMemo, useState } from "react";
import { X, Ban, Layers, ChevronRight, Pencil, FileText } from "lucide-react";
import { format } from "date-fns";
import { formatPeriod } from "@/lib/monthPeriod";
import { StorageImage } from "@/components/ui/storage-image";
import { isPdfAttachment } from "@/lib/postingEvidenceItems";
import { AttachmentLightbox } from "@/components/ui/attachment-lightbox";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { useAccounts } from "@/hooks/useAccounts";
import { useUpdateBatchAccount } from "@/hooks/useIncomeExpenses";
import type { VoucherActions } from "@/hooks/income-expenses/useVoucherActions";
import { useThuChiNut } from "@/hooks/thu-chi/useThuChiNut";
import { trangThaiPhieuTong } from "@/lib/thuChi/boLoc";
import { trangThaiPhieu } from "@/lib/thuChi/hopDong";
import { dongNgayTien } from "@/lib/thuChi/ngayPhieu";
import { VoucherBatchPayButton } from "./VoucherMoneyButtons";
import { VoucherStatusTag } from "./VoucherStatusBadge";
import { VoucherWarningMark } from "./VoucherWarnings";
import type {
  IncomeExpenseBatchSummary,
  IncomeExpenseWithRelations,
} from "@/hooks/useIncomeExpenses";
import IncomeExpenseDetailMobile from "./IncomeExpenseDetailMobile";
import BatchAccountReasonDialog from "./BatchAccountReasonDialog";
import { VoucherSheetReadState } from "./VoucherReadState";
import { detailReadErrorMessage, useSheetStill } from "./voucherSheetState";

interface Props {
  batch: IncomeExpenseBatchSummary;
  onClose: () => void;
  /** Bộ thao tác của màn đang đặt tấm này. */
  actions: VoucherActions;
}

const fmtVND = (n: number) => `${n.toLocaleString("vi-VN")} đ`;

/**
 * Chi tiết phiếu tổng — bottom-sheet warm-neutral, dựng cùng "ngôn ngữ Thu tiền".
 * Hiện thông tin đợt + đính kèm dùng chung + danh sách phiếu con; chạm phiếu con
 * → mở chi tiết phiếu (IncomeExpenseDetailMobile). Cùng việc với hộp máy tính: chi các
 * phiếu chưa chi, huỷ cả đợt, đổi sổ quỹ cả đợt (admin), sửa phiếu con.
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
  actions,
  still = false,
}: Props & { still?: boolean }) {
  const [child, setChild] = useState<IncomeExpenseWithRelations | null>(null);
  // Phiếu con không nằm trong trang danh sách, nên tấm này tự hỏi các nút tiền của chúng.
  const { data: nut } = useThuChiNut(useMemo(() => batch.vouchers.map((v) => v.id), [batch]));
  // Xem ảnh đính kèm dùng chung ngay trên trang (overlay), KHÔNG mở tab mới.
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const { data: isAdmin = false } = useIsAdmin();
  const accountsQuery=useAccounts({ keep: batch.vouchers[0]?.account_id });
  const {data:accounts=[]}=accountsQuery;
  const updateBatchAccount = useUpdateBatchAccount();
  const [changeError,setChangeError]=useState<unknown>(null);
  const issue=changeError||getBatchAccountIssue(batch?.id??"");
  // Đợt 6: đổi sổ cả đợt tự chạy lại ở lần bấm sau (bỏ qua phiếu đã đúng sổ), nên lần chưa rõ kết quả không khoá nút; câu báo vẫn hiện.
  // Sổ vừa chọn, chờ người dùng gõ lý do rồi mới đổi cả đợt.
  const [pendingAccountId, setPendingAccountId] = useState<string | null>(null);

  const isExpense = batch.type === "EXPENSE";
  const ngayTien = dongNgayTien(batch.type, ...batch.vouchers);
  const accent = isExpense ? "#d6453f" : "#1f9d57";

  const allSameAccount =
    batch.vouchers.length > 0 &&
    batch.vouchers.every((v) => v.account_id === batch.vouchers[0].account_id);
  // Chỉ đổi sổ cả đợt khi chưa phiếu nào chi (mỗi phiếu một lần sửa có lưu vết).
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
        </div>
        {!batch.all_cancelled && (
          <div className="vd-money">
            <VoucherBatchPayButton look="sheet" batch={batch} actions={actions} nut={nut} />
            <button
              type="button"
              style={{ background: "#f97316" }}
              onClick={() => {
                actions.cancelBatch(batch.id);
                onClose();
              }}
            >
              <Ban size={16} aria-hidden="true" />
              Huỷ cả đợt
            </button>
          </div>
        )}

        <div className="vd-table">
          <div className="vd-row">
            <div className="vd-row-l">Tên đợt</div>
            <div className="vd-row-v">
              <b>{batch.name}</b>
              <VoucherStatusTag state={trangThaiPhieuTong(batch.vouchers, nut)} className="vd-tag" />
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
                  disabled={updateBatchAccount.isPending}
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
                  {accounts.filter((a) => !a.is_virtual || a.id === batch.vouchers[0]?.account_id).map((a) => (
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
          {ngayTien && <Row {...ngayTien} />}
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

        <div className="vd-sec">
          <span className="vd-sec-t">Các phiếu trong đợt ({batch.voucher_count})</span>
        </div>
        <div className="bchild-list">
          {batch.vouchers.map((v) => {
            const cancelled = v.approval_status === "CANCELLED";
            const canEditInline = v.approval_status === "UNAPPROVED" || isAdmin;
            const itemName = v.items[0]?.type_name ?? "";
            const itemPeriod = formatPeriod(v.items[0]?.start_date, v.items[0]?.end_date);
            const vAccent = v.type === "INCOME" ? "#1f9d57" : "#d6453f";
            return (
              <div className={"bchild" + (cancelled ? " off" : "")} key={v.id}>
                <div className="bchild-main" onClick={() => setChild(v)}>
                  <div className="bchild-l1">
                    <span className={"bchild-code" + (cancelled ? " off" : "")}>{v.code}</span>
                    <VoucherStatusTag state={trangThaiPhieu(v, nut?.[v.id])} phieu={v} className="vd-tag" />
                    <VoucherWarningMark canhBao={nut?.[v.id]?.warnings} />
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
                      onClick={() => {
                        onClose();
                        actions.edit(v);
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
          voucher={child}
          previewVoucher={child}
          onClose={() => setChild(null)}
          // Sửa phiếu con thì đóng luôn phiếu tổng; các hộp khác mở chồng lên, đóng xong vẫn còn phiếu tổng để làm tiếp.
          actions={{ ...actions, edit: (v) => { onClose(); actions.edit(v); } }}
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
        blocked={accountsQuery.isError||accountsQuery.isLoading}
        completedIds={issue instanceof VoucherPartialError?issue.completedIds:[]}
        onConfirm={(reason) => {
          if (!pendingAccountId) return;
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
