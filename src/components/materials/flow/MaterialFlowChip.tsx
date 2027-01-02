import { Package } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useMaterialFlowAccess, useMaterialFlowCounts } from '@/hooks/materials/useMaterialFlow';
import { formatQuantity } from '@/lib/materials/quantity';

/** Chip nhỏ trên màn Hôm nay. Query chỉ bật sau khi đã biết quyền để không làm chậm lần mở đầu. */
export default function MaterialFlowChip() {
  const access = useMaterialFlowAccess();
  const counts = useMaterialFlowCounts({ enabled: access.ready && access.canView });
  if (!access.ready || !access.canView || counts.isLoading || counts.isError) return null;

  const value = counts.data?.counts;
  if (!value) return null;
  const voucherCount = value.voucher_new + value.voucher_issue;
  const jobCount = value.jobs;
  if (voucherCount === 0 && jobCount === 0) return null;
  const parts = [
    voucherCount > 0 && `${formatQuantity(voucherCount)} phiếu`,
    jobCount > 0 && `${formatQuantity(jobCount)} việc`,
  ].filter(Boolean);
  const label = `Kho: ${parts.join(', ')}`;

  return (
    <Link
      to="/materials/inbox"
      className={[
        'inline-flex min-h-9 items-center justify-center gap-1 whitespace-nowrap rounded-xl border',
        'border-amber-200 bg-amber-50 px-2 text-xs font-medium text-amber-900',
        'hover:bg-amber-100 sm:px-3',
      ].join(' ')}
      aria-label={`${label} cần ghi`}
    >
      <Package size={15} className="max-sm:hidden" />
      <span>{label}<span className="max-sm:sr-only"> cần ghi</span></span>
    </Link>
  );
}
