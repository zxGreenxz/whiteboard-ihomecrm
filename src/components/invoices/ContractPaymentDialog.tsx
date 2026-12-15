import { useUnpaidInvoices } from '@/hooks/useContracts';
import { useInvoice } from '@/hooks/useInvoices';
import { dueOn, hasTransferredDebt } from '@/lib/contractCollection';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import type { InvoiceWithRelations } from '@/types/invoice';
import RecordPaymentDialog from './RecordPaymentDialog';

interface Props {
  open: boolean;
  invoice: InvoiceWithRelations | null;
  onOpenChange: (open: boolean) => void;
}

/** Mọi trang chọn hợp đồng bằng một hoá đơn. Luôn đọc lại tất cả kỳ, kể cả sau khi trả phòng. */
export default function ContractPaymentDialog(props: Props) {
  if (!props.open || !props.invoice) return null;
  if (!props.invoice.contract_id) return <RecordPaymentDialog {...props} />;
  return <ContractForm key={props.invoice.contract_id} {...props} invoice={props.invoice} />;
}

function ContractForm({ invoice, onOpenChange }: Props & { invoice: InvoiceWithRelations }) {
  const unpaid = useUnpaidInvoices(invoice.contract_id);
  const rows = unpaid.data?.filter(row => dueOn(row) > 0) ?? [];
  const first = rows[0];
  const detail = useInvoice(first?.id);
  const stale = rows.some(row => row.building_id !== invoice.building_id ||
    row.organization_id !== invoice.organization_id || row.contract_id !== invoice.contract_id);
  const problem = unpaid.isError || (first && detail.isError) || stale
    ? 'Không thể xác nhận đầy đủ công nợ. Đóng và tải lại trước khi thu.'
    : unpaid.data?.some(hasTransferredDebt)
      ? 'Hợp đồng có nợ đã chuyển kỳ. Cần đối chiếu hoá đơn gốc và các khoản giảm tay trước khi thu.'
      : unpaid.isSuccess && !first
        ? 'Hợp đồng không còn hoá đơn có thể thu.'
        : detail.isSuccess && (!detail.data || detail.data.id !== first?.id ||
          detail.data.total_amount !== first.total_amount || detail.data.paid_amount !== first.paid_amount)
          ? 'Số dư đã thay đổi. Đóng và tải lại để kiểm tra.' : null;
  if (problem || !detail.data || !first) return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>Thu theo hợp đồng</DialogTitle>
        <DialogDescription role={problem ? 'alert' : 'status'}>{problem ?? 'Đang kiểm tra các kỳ còn nợ…'}</DialogDescription>
      </DialogContent>
    </Dialog>
  );
  return <RecordPaymentDialog open onOpenChange={onOpenChange} invoice={detail.data} debts={rows} />;
}
