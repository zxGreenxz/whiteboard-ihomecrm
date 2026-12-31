import { useEffect, useState } from "react";
import { onMaterialReceiptRequest } from "@/lib/materials/receiptRequest";
import { useMaterialFlowAccess, useMaterialFlowVouchers } from "@/hooks/materials/useMaterialFlow";
import ReceiptDialogLoader from "./ReceiptDialogLoader";

export interface MaterialReceiptHostProps {
  formClosed?: boolean;
}

export default function MaterialReceiptHost({ formClosed = true }: MaterialReceiptHostProps) {
  const access = useMaterialFlowAccess();
  const [queue, setQueue] = useState<string[]>([]);
  const [activeIds, setActiveIds] = useState<string[] | null>(null);
  const [paused, setPaused] = useState(false);
  const canOpen = !paused && formClosed && access.ready && access.canCreate && queue.length > 0;
  const query = useMaterialFlowVouchers(queue, { enabled: canOpen && activeIds === null });

  useEffect(() => {
    if (!canOpen || activeIds || query.isFetching) return;
    if (query.isError) {
      // Giữ phiếu cho lần lập tiếp theo, tránh bật bảng khi màn khác làm mới kho.
      setPaused(true);
      return;
    }
    if (!query.data) return;
    const { start_date } = query.data.settings;
    const eligible = new Set(query.data.vouchers
      .filter((voucher) => voucher.eligible && voucher.voucher_date >= start_date && !voucher.receipt && !voucher.review?.state)
      .map((voucher) => voucher.id));
    const next = queue.filter((id) => eligible.has(id));
    setQueue((current) => current.filter((id) => eligible.has(id) || !queue.includes(id)));
    // Không phiếu nào phải nhập kho thì để trống, phiếu lập sau mới mở được.
    if (next.length > 0) setActiveIds(next);
  }, [activeIds, canOpen, query.data, query.isError, query.isFetching, queue]);

  useEffect(() => onMaterialReceiptRequest((request) => {
    setPaused(false);
    setQueue((current) => [...new Set([...current, ...request.voucherIds])]);
  }), []);

  if (!canOpen || !activeIds) return null;
  return (
    <ReceiptDialogLoader
      voucherIds={activeIds}
      open
      onOpenChange={(next) => {
        if (!next) {
          const closed = new Set(activeIds);
          setQueue((current) => current.filter((id) => !closed.has(id)));
          setActiveIds(null);
        }
      }}
    />
  );
}
