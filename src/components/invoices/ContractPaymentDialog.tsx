import { useContractDebts } from '@/hooks/useContractDebts';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import type { InvoiceWithRelations } from '@/types/invoice';
import RecordPaymentDialog from './RecordPaymentDialog';

interface Props {
  open: boolean;
  invoice: InvoiceWithRelations | null;
  onOpenChange: (open: boolean) => void;
}

export default function ContractPaymentDialog(props: Props) {
  const { open, invoice, onOpenChange } = props;
  const { rows, loading, failed, refreshing, refreshFailed, retry } =
    useContractDebts(invoice?.organization_id, [invoice?.contract_id], open);
  if (!invoice) return null;
  const issue = failed || refreshFailed ? 'Chưa đọc đủ công nợ. Thử lại trước khi thu.'
    : loading || refreshing ? 'Đang kiểm tra các kỳ còn nợ…'
    : rows?.length === 0 ? 'Hợp đồng không còn hoá đơn có thể thu.' : undefined;
  if (failed || loading) return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>Ghi nhận thanh toán</DialogTitle>
        <DialogDescription role={failed ? 'alert' : 'status'}>{issue}</DialogDescription>
        <button type="button" className="underline" onClick={() => void retry()}>Thử lại</button>
      </DialogContent>
    </Dialog>
  );
  // Một lần đọc lại không được gỡ cảnh báo kết quả thu chưa xác định.
  return <RecordPaymentDialog key={invoice.id} {...props} debts={rows}
    debtIssue={issue} retryDebts={refreshFailed ? retry : undefined} />;
}
