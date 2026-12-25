import {CurrencyInput} from '@/components/ui/currency-input';
import {FinancialWorkflowError,workflowErrorMessage} from '@/lib/financialWorkflow';
import { focusFirstError } from '@/lib/formErrors';
import { invoiceFailureMessage } from '@/lib/invoiceFeedback';
import { voucherOutcomeUnknown } from '@/lib/voucherFeedback';
import { useEffect, useMemo, useState, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useRecordRefundRPC } from '@/hooks/useInvoicePayments';
import { useThuChiNut } from '@/hooks/thu-chi/useThuChiNut';
import { MoPhieu } from '@/components/thu-chi/MoPhieu';
import { NutPhieu } from '@/components/thu-chi/NutPhieu';
import { useHopPhieu } from '@/components/thu-chi/useHopPhieu';
import type { InvoiceWithRelations } from '@/types/invoice';
import { ArrowDownCircle, Loader2 } from 'lucide-react';

interface RecordRefundDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoice: InvoiceWithRelations | null;
}

const formSchema = z.object({
  amount: z.number().min(1, 'Số tiền phải > 0'),
  notes: z.string().optional(),
});
type FormData = z.infer<typeof formSchema>;

const formatCurrency = (n: number) =>
  new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(n);

const RecordRefundDialog = ({ open, onOpenChange, invoice }: RecordRefundDialogProps) => {
  const refund = useRecordRefundRPC();
  const formRef=useRef<HTMLFormElement>(null);
  const [submitError,setSubmitError]=useState<string|null>(null);
  const [reconcileRequired,setReconcileRequired]=useState(false);
  const [receipts,setReceipts]=useState<readonly {id:string;label:string}[]>([]);
  // Phiếu vừa lập còn Chưa chi: người giữ sổ bấm Chi ngay tại đây, bằng đúng hộp của trang Thu chi.
  const [vuaLap,setVuaLap]=useState<{id:string;code:string;amount:number}|null>(null);
  const hoiNut=useThuChiNut(useMemo(()=>vuaLap?[vuaLap.id]:[],[vuaLap]));
  const hop=useHopPhieu(()=>handleClose());
  useEffect(()=>{setSubmitError(null);setReconcileRequired(false);setReceipts([]);setVuaLap(null);},[invoice?.id]);
  // Phiếu hoàn tiền đã thu không thể vượt số đã thu. Máy chủ kiểm tiếp
  // các khoản HELD/CONSUMED ngay trong giao dịch, kể cả hai người cùng lập.
  const paid = Number(invoice?.paid_amount ?? 0);
  const outstanding = Math.max(0, paid - Number(invoice?.total_amount ?? 0));
  const limit = Math.max(0, Math.min(paid, outstanding));

  const {
    handleSubmit,
    register,
    setValue,
    watch,
    reset,
    setError,
    formState: { errors },
  } = useForm<FormData>({
    resolver: zodResolver(formSchema),
    shouldFocusError:false,
    defaultValues: {
      amount: 0,
      notes: '',
    },
  });

  useEffect(() => {
    if (open) reset({ amount: limit, notes: '' });
  }, [open, invoice?.id, limit, reset]);

  const handleClose = () => {
    reset();
    setVuaLap(null);
    onOpenChange(false);
  };

  const onSubmit = async (data: FormData) => {
    if (!invoice || reconcileRequired || !(limit > 0)) return;
    if (data.amount > limit) {
      setError('amount', { message: 'Số tiền vượt mức đã thu có thể đề nghị hoàn.' }, { shouldFocus: true });
      return;
    }
    setSubmitError(null);
    try {
    const receipt = await refund.mutateAsync({
      invoice_id: invoice.id,
      amount: data.amount,
      notes: data.notes,
    });
    setVuaLap({id:receipt.id,code:receipt.code,amount:data.amount});
    } catch(error) {
      setSubmitError(error instanceof FinancialWorkflowError?workflowErrorMessage(error,'lập phiếu hoàn trả'):invoiceFailureMessage(error,"lập phiếu hoàn trả"));
      if(error instanceof FinancialWorkflowError){setReceipts(error.completed);if(error.outcome!=='failure')setReconcileRequired(true);}
      else if(voucherOutcomeUnknown(error))setReconcileRequired(true);
    }
  };

  if (!invoice) return null;

  const watchedAmount = watch('amount');

  if (vuaLap) return (
    <>
      <Dialog open={open} onOpenChange={handleClose}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Đã lập phiếu hoàn trả</DialogTitle>
            <DialogDescription>
              Phiếu <MoPhieu voucherId={vuaLap.id} className="font-mono font-semibold text-primary underline">{vuaLap.code || 'vừa lập'}</MoPhieu>
              {' '}hoàn khách {formatCurrency(vuaLap.amount)}, chưa chi.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="items-center gap-2">
            <NutPhieu voucherId={vuaLap.id} organizationId={invoice.organization_id} hoi={hoiNut} hop={hop} chiThoi
              className="flex flex-wrap items-center gap-2" lyDoClassName="text-sm text-muted-foreground"
              chiClassName={buttonVariants({ className: 'order-last' })} huyClassName={buttonVariants({ variant: 'outline' })} />
            <Button type="button" variant="outline" onClick={handleClose}>Để sau</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {hop.hop}
    </>
  );

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-lg" onOpenAutoFocus={event => { if (limit > 0) { event.preventDefault(); formRef.current?.focus(); } }}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowDownCircle className="h-5 w-5 text-orange-600" />
            {limit > 0 ? 'Hoàn trả khách' : 'Đối chiếu khoản hoàn'}
          </DialogTitle>
          <DialogDescription>Hoá đơn: {invoice.invoice_number}</DialogDescription>
        </DialogHeader>

        <form ref={formRef} tabIndex={-1} noValidate onSubmit={handleSubmit(onSubmit,errors=>{void focusFirstError(errors,{root:formRef.current});})} className="space-y-4">
          <div className="bg-orange-50 border border-orange-200 p-4 rounded-md space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-gray-600">Tổng hoá đơn</span>
              <span className="font-medium text-red-600">
                {formatCurrency(invoice.total_amount || 0)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-600">Đã thu trên hóa đơn</span>
              <span className="font-medium">
                {formatCurrency(Math.max(0, paid))}
              </span>
            </div>
            <div className="flex justify-between border-t pt-2">
              <span className="font-medium">Chênh lệch trên hóa đơn</span>
              <span className="font-bold text-orange-700">
                {formatCurrency(outstanding)}
              </span>
            </div>
          </div>

          {!(limit > 0) ? (
            <>
              <p role="status">Không có tiền đã thu để lập phiếu hoàn. Hãy đối chiếu khoản âm với kế toán và kiểm tra phiếu chi liên quan trước khi xử lý.</p>
              <DialogFooter><Button type="button" variant="outline" onClick={handleClose}>Đóng</Button></DialogFooter>
            </>
          ) : (
          <>
          <div className="space-y-2">
            <Label htmlFor="refund-amount">Số tiền hoàn trả *</Label>
            <CurrencyInput
              id="refund-amount" name="amount" aria-invalid={!!errors.amount}
              value={watchedAmount}
              onChange={value=>setValue('amount',value,{shouldValidate:true,shouldDirty:true})}
              placeholder="0"
            />
            {errors.amount && (
              <p className="text-sm text-red-500">{errors.amount.message}</p>
            )}
          </div>

          <p className="text-xs text-muted-foreground">
            Phiếu lập xong là Chưa chi. Sổ quỹ và ảnh chọn lúc bấm Chi.
            Số được hoàn còn phụ thuộc các phiếu đã lập.
          </p>

          <div className="space-y-2">
            <Label htmlFor="notes">Ghi chú</Label>
            <Textarea id="notes" rows={2} {...register('notes')} />
          </div>

          {submitError && <p role="alert" className="text-sm text-destructive">{submitError}</p>}
          {receipts.map(receipt=><a key={receipt.id} className="block text-sm underline" href={`/income-expense/voucher/${encodeURIComponent(receipt.id)}`}>Mở phiếu {receipt.id}</a>)}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={handleClose}>
              Hủy
            </Button>
            <Button
              type="submit"
              className="bg-orange-600 hover:bg-orange-700"
              disabled={refund.isPending || reconcileRequired}
            >
              {refund.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Lập phiếu chi
            </Button>
          </DialogFooter>
          </>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default RecordRefundDialog;
