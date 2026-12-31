import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  useMaterialFlowAccess,
  useMaterialFlowCounts,
  useMaterialFlowVouchers,
} from "@/hooks/materials/useMaterialFlow";
import type { FlowReceiptLine, FlowVoucher } from "@/types/materialFlow";
import { deferDialog } from "@/lib/deferDialog";
import { formatDate } from "@/lib/formatDate";
import { formatQuantity } from "@/lib/materials/quantity";
import { formatVND } from "@/lib/utils";
import { useReceiptSave } from "./useReceiptSave";

const VoucherReceiptDialog = deferDialog(
  () => import("./VoucherReceiptDialog"),
);
export interface VoucherMaterialBlockProps {
  voucherId: string;
  typeIds: readonly (string | null | undefined)[];
  voucher?: FlowVoucher | null;
}

const usageLabel = (line: FlowReceiptLine, voucher: FlowVoucher): string => {
  if (line.used_job_title) return `dùng cho ${line.used_job_title}`;
  if (line.used_at_place) return `dùng tại ${voucher.room_name ?? voucher.building_code ?? voucher.building_name ?? "đây"}`;
  return "cất kho";
};

const actionClass = "h-11 w-full md:w-auto";

function reviewMessage(review: FlowVoucher["review"]) {
  if (review?.state === "SKIP") return "Đã đánh dấu không phải vật tư";
  if (review?.state !== "WAITING") return null;
  return review.expected_on ? `Hàng chưa về, dự kiến ${formatDate(review.expected_on)}` : "Hàng chưa về";
}

interface RemoveReceiptProps {
  voucherId: string;
  purchaseId: string;
  canDelete: boolean;
}

function RemoveReceipt({ voucherId, purchaseId, canDelete }: RemoveReceiptProps) {
  const { remove } = useReceiptSave();
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const changeOpen = (next: boolean) => {
    if (removing) return;
    setError(null);
    setOpen(next);
  };

  const confirm = async () => {
    if (removing || !canDelete) return;
    setRemoving(true);
    setError(null);
    try {
      await remove({ voucherId, purchaseId });
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Chưa gỡ được vật tư khỏi kho.");
    } finally {
      setRemoving(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={changeOpen}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="outline" className={actionClass} disabled={!canDelete || removing}>
          Gỡ khỏi kho
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Gỡ vật tư khỏi kho?</AlertDialogTitle>
          <AlertDialogDescription>
            Hệ thống sẽ trả lại phần tồn và phần đã ghi dùng ngay của phiếu này.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-col gap-2 md:flex-row-reverse">
          <Button type="button" className={actionClass} disabled={!canDelete || removing} onClick={confirm}>
            Gỡ khỏi kho
          </Button>
          <AlertDialogCancel className="mt-0 h-11" disabled={removing}>Huỷ</AlertDialogCancel>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function VoucherMaterialBlock({
  voucherId,
  typeIds,
  voucher: provided = null,
}: VoucherMaterialBlockProps) {
  const access = useMaterialFlowAccess();
  const counts = useMaterialFlowCounts({
    enabled: access.ready && access.canView,
  });
  const tracked = Boolean(
    counts.data?.settings.voucher_type_ids.some((id) => typeIds.includes(id)),
  );
  const query = useMaterialFlowVouchers([voucherId], {
    enabled: tracked && access.canView,
  });
  const voucher =
    provided ??
    query.data?.vouchers.find((item) => item.id === voucherId) ??
    null;
  const [open, setOpen] = useState(false);
  if (!access.ready || !access.canView || !tracked || !voucher?.eligible) return null;

  const { receipt, issue, review } = voucher;
  if (!receipt && voucher.approval_status === "CANCELLED") return null;
  const message = receipt ? null : reviewMessage(review);
  const changed = issue === "AMOUNT_CHANGED";
  return (
    <>
      <Card className="mt-4" data-testid="voucher-material-block">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Kho vật tư</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {!receipt ? (
            <>
              {message && <p className="text-sm text-muted-foreground">{message}</p>}
              <Button type="button" className={actionClass} disabled={!access.canCreate} onClick={() => setOpen(true)}>
                {review?.state === "WAITING" ? "Hàng đã về" : "Nhập kho"}
              </Button>
            </>
          ) : (
            <div className="space-y-2">
              <p className="text-sm font-medium">Phiếu nhập {receipt.code}</p>
              {receipt.lines.map((line) => (
                <p key={line.id} className="break-words border-t pt-2 text-sm">
                  {line.material_name} ×{formatQuantity(line.quantity)} · {usageLabel(line, voucher)}
                </p>
              ))}
              {changed && (
                <p className="text-sm text-amber-700">
                  Phiếu chi đổi từ {formatVND(receipt.voucher_total)} thành {formatVND(voucher.total_amount)}
                </p>
              )}
              {issue === "CANCELLED" ? (
                <RemoveReceipt key={receipt.purchase_id} voucherId={voucher.id} purchaseId={receipt.purchase_id} canDelete={access.canDelete} />
              ) : (
                <Button type="button" variant="outline" className={actionClass} disabled={!access.canEdit} onClick={() => setOpen(true)}>
                  {changed ? "Sửa lại" : "Sửa"}
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>
      <VoucherReceiptDialog
        voucherIds={[voucher.id]}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}
