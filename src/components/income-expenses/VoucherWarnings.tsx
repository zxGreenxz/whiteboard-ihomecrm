// Cảnh báo của máy chủ về một phiếu (chi vượt mức, hoa hồng do người khác chi…). Chỉ để nói cho biết: không chặn nút nào.
import { AlertTriangle } from 'lucide-react';
import { gopCau, type ThuChiCanhBao } from '@/lib/thuChi/hopDong';
import { cn } from '@/lib/utils';

/** Dải vàng trong hộp chi tiết và hộp Chi, hiện nguyên văn từng câu. */
export function VoucherWarnings({ canhBao, className }: { canhBao: readonly ThuChiCanhBao[] | undefined; className?: string }) {
  if (!canhBao?.length) return null;
  return (
    <div role="note" aria-label="Cảnh báo của phiếu" className={cn('flex gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800', className)}>
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
        {canhBao.map(item => <p key={`${item.code}:${item.text}`}>{item.text}</p>)}
      </div>
    </div>
  );
}

/** Dấu nhỏ trên một dòng danh sách; mở phiếu để đọc đủ câu. */
export function VoucherWarningMark({ canhBao, className }: { canhBao: readonly ThuChiCanhBao[] | undefined; className?: string }) {
  if (!canhBao?.length) return null;
  const cau = `Cảnh báo: ${gopCau(canhBao.map(item => item.text))}`;
  return (
    <span role="img" aria-label={cau} title={cau} className={cn('inline-flex shrink-0 align-middle text-amber-600', className)}>
      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
    </span>
  );
}
