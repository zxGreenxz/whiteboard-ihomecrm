import type { FlowVoucher, ReceiptDraftLine } from "@/types/materialFlow";
import { formatQuantity } from "@/lib/materials/quantity";

export default function ReceiptUsedMessage({ line, voucher }: { line: ReceiptDraftLine; voucher: FlowVoucher }) {
  const jobId = line.use?.target === "JOB" ? line.use.job_id : null;
  const job = jobId ? voucher.jobs.find((item) => item.id === jobId) : null;
  const used = job?.used.find((item) => item.material_id === line.material_id);
  // Chỉ tính phần ghi tay: phần do chính phiếu này cấp thì vẫn phải trừ kho.
  const manual = used?.manual_quantity ?? 0;
  const needed = line.use?.target === "JOB" ? line.use.quantity : 0;
  if (!job || manual <= 0 || needed <= 0) return null;
  const unit = used?.unit ?? "cái";
  const message = needed <= manual
    ? "không trừ thêm"
    : `chỉ trừ thêm ${formatQuantity(needed - manual)} ${unit}`;
  return <p className="text-xs text-muted-foreground">Việc này đã ghi {formatQuantity(manual)} {unit}, {message}</p>;
}
