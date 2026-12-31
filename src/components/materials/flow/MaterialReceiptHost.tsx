import { useEffect, useMemo, useState } from "react";
import { onMaterialReceiptRequest } from "@/lib/materials/receiptRequest";
import { useMaterialFlowAccess, useMaterialFlowVouchers } from "@/hooks/materials/useMaterialFlow";
import { deferDialog } from "@/lib/deferDialog";

const VoucherReceiptDialog = deferDialog(() => import("./VoucherReceiptDialog"));

export interface MaterialReceiptHostProps {
  formClosed?: boolean;
}

export default function MaterialReceiptHost({ formClosed = true }: MaterialReceiptHostProps) {
  const access = useMaterialFlowAccess();
  const [queue, setQueue] = useState<string[]>([]);
  const canOpen = formClosed && access.ready && access.canCreate && queue.length > 0;
  const query = useMaterialFlowVouchers(queue, { enabled: canOpen });
  const dialogIds = useMemo(() => {
    if (!canOpen || !query.data) return [];
    const eligible = new Set(query.data.vouchers
      .filter((voucher) => voucher.eligible && !voucher.receipt && !voucher.review?.state)
      .map((voucher) => voucher.id));
    return queue.filter((id) => eligible.has(id));
  }, [canOpen, query.data, queue]);

  useEffect(() => onMaterialReceiptRequest((request) => {
    setQueue((current) => [...new Set([...current, ...request.voucherIds])]);
  }), []);

  if (!canOpen || dialogIds.length === 0) return null;
  return (
    <VoucherReceiptDialog
      voucherIds={dialogIds}
      open
      onOpenChange={(next) => {
        if (!next) setQueue([]);
      }}
    />
  );
}
