// Thanh «đã chọn N phiếu» phía trên danh sách Thu chi. Bấm Chi là mở hộp Chi nhiều phiếu: một sổ, một ngày, một ảnh.
import { Banknote } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { VoucherSelection } from '@/hooks/income-expenses/useVoucherSelection';
import type { VoucherActions } from '@/hooks/income-expenses/useVoucherActions';
import { CHI_NHIEU_TOI_DA } from '@/lib/thuChi/hopDong';
import { formatVND } from '@/lib/utils';

export function VoucherPayBar({ selection, actions, disabled }: {
  selection: VoucherSelection;
  actions: Pick<VoucherActions, 'pay'>;
  /** Danh sách đang đổi: chờ xong mới cho chi. */
  disabled?: boolean;
}) {
  const { selected, clear } = selection;
  if (!selected.length) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border bg-white p-3 text-sm">
      <span>Đã chọn <b>{selected.length}</b> phiếu, tổng <b>{formatVND(selected.reduce((sum, v) => sum + v.total_amount, 0))}</b></span>
      <Button size="sm" className="gap-1.5 bg-blue-600 hover:bg-blue-700" disabled={disabled} onClick={() => actions.pay(selected)}>
        <Banknote className="h-4 w-4" />Chi {selected.length} phiếu
      </Button>
      <Button size="sm" variant="ghost" onClick={clear}>Bỏ chọn</Button>
      {selected.length === CHI_NHIEU_TOI_DA && <span className="text-xs text-muted-foreground">Mỗi lần chi tối đa {CHI_NHIEU_TOI_DA} phiếu.</span>}
    </div>
  );
}
