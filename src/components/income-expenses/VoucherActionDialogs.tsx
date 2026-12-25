// Mọi hộp của bộ thao tác phiếu (useVoucherActions). Đặt một lần ở mỗi màn; Thu chi máy tính, điện thoại và Báo cáo lợi nhuận
// dùng đúng một bản nên một phiếu mở ở đâu cũng ra cùng một hộp.
import { useState, type ReactNode } from "react";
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
import { CommissionReasonField } from "@/components/income-expenses/CommissionReasonField";
import { VoucherReasonDialog } from "@/components/income-expenses/VoucherReasonDialog";
import { useCancelIncomeExpenseBatch, useRestoreIncomeExpense, type IncomeExpenseWithRelations } from "@/hooks/useIncomeExpenses";
import type { VoucherActions } from "@/hooks/income-expenses/useVoucherActions";
import { isCommissionReasonValid } from "@/lib/commissionAudit";
import { isCommissionVoucher } from "@/lib/commissionIntervention";
import { deferDialog } from "@/lib/deferDialog";
import { FinancialAlreadyRecordedError } from "@/lib/financialWorkflow";
import { duLyDo } from "@/lib/thuChi/hopDong";
import { voucherFailureMessage } from "@/lib/voucherFeedback";

const IncomeExpenseForm = deferDialog(() => import("@/components/income-expenses/IncomeExpenseForm"));
const IncomeExpenseQuickEditDialog = deferDialog(() => import("@/components/income-expenses/IncomeExpenseQuickEditDialog"));
const IncomeExpenseVerifyDialog = deferDialog(() => import("@/components/income-expenses/IncomeExpenseVerifyDialog"));
const IncomeExpensePostingDialog = deferDialog(() => import("@/components/income-expenses/IncomeExpensePostingDialog"));
const VoucherHistoryDialog = deferDialog(() => import("@/components/income-expenses/VoucherHistoryDialog"));

const KHONG_PHIEU: readonly IncomeExpenseWithRelations[] = [];

/** Khung hộp hỏi một câu rồi ghi. Đang ghi thì không cho đóng: chưa biết đã xong hay chưa. */
function HopHoi({ tieuDe, moTa, nut, mauNut, dangGui, loi, onClose, onConfirm, children }: {
  tieuDe: string;
  moTa: string;
  nut: string;
  mauNut: string;
  dangGui: boolean;
  loi: string | null;
  onClose: () => void;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  return (
    <AlertDialog open onOpenChange={(next) => { if (!next && !dangGui) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tieuDe}</AlertDialogTitle>
          <AlertDialogDescription>{moTa}</AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        {loi && <p role="alert" className="text-sm text-destructive">{loi}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={dangGui}>Đóng</AlertDialogCancel>
          <AlertDialogAction className={mauNut} disabled={dangGui} onClick={(event) => { event.preventDefault(); onConfirm(); }}>
            {dangGui ? "Đang ghi…" : nut}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function RestoreDialog({ voucher, onClose, onDone }: { voucher: IncomeExpenseWithRelations; onClose: () => void; onDone: () => void }) {
  const restore = useRestoreIncomeExpense();
  const canLyDo = isCommissionVoucher(voucher);
  const [lyDo, setLyDo] = useState("");
  const [loi, setLoi] = useState<string | null>(null);

  const confirm = async () => {
    if (restore.isPending) return;
    if (canLyDo && !isCommissionReasonValid(lyDo)) { setLoi("Nhập lý do khôi phục từ 8 đến 2.000 ký tự."); return; }
    setLoi(null);
    try {
      await restore.mutateAsync({ id: voucher.id, reason: canLyDo ? lyDo : undefined });
      onDone();
    } catch (error) {
      // Máy đối chiếu thấy phiếu đã khôi phục từ trước (hook đã báo): đóng hộp đang giữ ảnh cũ và làm mới.
      if (error instanceof FinancialAlreadyRecordedError) { onDone(); return; }
      setLoi(voucherFailureMessage(error, "khôi phục phiếu"));
    }
  };

  return (
    <HopHoi
      tieuDe="Khôi phục phiếu"
      moTa={voucher.type === "INCOME"
        ? "Phiếu có hiệu lực trở lại và tính vào sổ quỹ như trước khi huỷ. Phiếu thu của hoá đơn thì khoản thanh toán trên hoá đơn cũng trở lại."
        : "Phiếu trở về Chưa chi. Sổ quỹ chưa đổi cho tới khi bấm Chi."}
      nut="Khôi phục"
      mauNut="bg-green-600 hover:bg-green-700"
      dangGui={restore.isPending}
      loi={loi}
      onClose={onClose}
      onConfirm={() => void confirm()}
    >
      {canLyDo && <CommissionReasonField id="restore-reason" label="Lý do khôi phục phiếu" value={lyDo} onChange={setLyDo} />}
    </HopHoi>
  );
}

function CancelBatchDialog({ batchId, onClose, onDone, onChanged }: { batchId: string; onClose: () => void; onDone: () => void; onChanged: () => void }) {
  const cancelBatch = useCancelIncomeExpenseBatch();
  const [lyDo, setLyDo] = useState("");
  const [loi, setLoi] = useState<string | null>(null);

  const confirm = async () => {
    if (cancelBatch.isPending) return;
    if (!duLyDo(lyDo) || lyDo.trim().length > 1000) { setLoi("Nhập lý do huỷ cả đợt từ 8 đến 1.000 ký tự."); return; }
    setLoi(null);
    try {
      const result = await cancelBatch.mutateAsync({ batchId, reason: lyDo });
      if (result.failures?.length) {
        // Bấm lại chỉ huỷ các phiếu còn hiệu lực của đợt, nên giữ hộp mở.
        setLoi(`Đã huỷ ${result.count} phiếu, còn ${result.failures.length} phiếu chưa huỷ được. Xem từng phiếu trong đợt để biết vì sao.`);
        onChanged();
        return;
      }
      onDone();
    } catch (error) {
      setLoi(voucherFailureMessage(error, "huỷ đợt phiếu"));
    }
  };

  return (
    <HopHoi
      tieuDe="Huỷ cả đợt"
      moTa="Huỷ từng phiếu trong đợt. Phiếu đã chi thì tiền trở lại sổ quỹ. Phiếu đã huỷ vẫn còn trong lịch sử."
      nut="Huỷ cả đợt"
      mauNut="bg-red-600 hover:bg-red-700"
      dangGui={cancelBatch.isPending}
      loi={loi}
      onClose={onClose}
      onConfirm={() => void confirm()}
    >
      <CommissionReasonField id="cancel-batch-reason" label="Lý do huỷ cả đợt" value={lyDo} onChange={setLyDo} />
    </HopHoi>
  );
}

export function VoucherActionDialogs({ actions }: { actions: VoucherActions }) {
  const { current, close, done, changed } = actions.dialogs;
  const voucherOf = (kind: "edit" | "copy" | "quickEdit" | "verify" | "history") => (current?.kind === kind ? current.voucher : null);
  // Bốn hộp này tự lưu bên trong: đóng là có thể đã ghi.
  const dongForm = (next: boolean) => { if (!next) done(); };

  return (
    <>
      <IncomeExpenseForm open={current?.kind === "edit"} onOpenChange={dongForm} voucher={voucherOf("edit")} />
      {/* Bản sao của phiếu đã huỷ: form tạo mới, điền sẵn mọi ô kể cả ảnh. */}
      <IncomeExpenseForm
        open={current?.kind === "copy"}
        onOpenChange={dongForm}
        voucher={null}
        copyFrom={voucherOf("copy")}
        defaultType={voucherOf("copy")?.type}
      />
      <IncomeExpenseQuickEditDialog open={current?.kind === "quickEdit"} onOpenChange={dongForm} voucher={voucherOf("quickEdit")} />
      <IncomeExpenseVerifyDialog open={current?.kind === "verify"} onOpenChange={dongForm} voucher={voucherOf("verify")} />
      <VoucherHistoryDialog open={current?.kind === "history"} onOpenChange={(next) => { if (!next) close(); }} voucher={voucherOf("history")} />
      <IncomeExpensePostingDialog
        open={current?.kind === "pay"}
        onOpenChange={(next) => { if (!next) close(); }}
        vouchers={current?.kind === "pay" ? current.vouchers : KHONG_PHIEU}
        onDone={done}
      />
      {(current?.kind === "cancel" || current?.kind === "undo") && (
        <VoucherReasonDialog
          key={`${current.kind}:${current.voucher.id}`}
          viec={current.kind === "cancel" ? "HUY" : "HOAN_TAC"}
          voucher={current.voucher}
          onClose={close}
          onDone={done}
        />
      )}
      {current?.kind === "restore" && <RestoreDialog key={current.voucher.id} voucher={current.voucher} onClose={close} onDone={done} />}
      {current?.kind === "cancelBatch" && <CancelBatchDialog key={current.batchId} batchId={current.batchId} onClose={close} onDone={done} onChanged={changed} />}
    </>
  );
}

export default VoucherActionDialogs;
