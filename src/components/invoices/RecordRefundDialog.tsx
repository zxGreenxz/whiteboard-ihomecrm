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
import { QueryRegion } from '@/components/errors/QueryRegion';
import { useInvoiceRefundable } from '@/hooks/useInvoiceRefundable';
import { useRecordRefundRPC } from '@/hooks/useInvoicePayments';
import { coTheConHoan } from '@/lib/invoiceRefundable';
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
  // Trần là số máy chủ trả, đã trừ phiếu hoàn còn sống và phần giữ làm tiền thừa. Hai người cùng lập thì máy chủ xét lại lúc ghi.
  const paid = Number(invoice?.paid_amount ?? 0);
  const hoiHoan = !!invoice && coTheConHoan(invoice);
  const conHoan = useInvoiceRefundable(useMemo(() => (open && hoiHoan && invoice ? [invoice.id] : []), [open, hoiHoan, invoice]));
  const phan = invoice ? conHoan.data?.[invoice.id] : undefined;
  const limit = phan?.refundable ?? 0;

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
    if (open) reset({ amount: 0, notes: '' });
  }, [open, invoice?.id, reset]);
  // Số máy chủ đổi giữa chừng thì chỉ thay số tiền, giữ ghi chú đang gõ.
  useEffect(() => {
    if (open) setValue('amount', limit);
  }, [open, invoice?.id, limit, setValue]);

  const handleClose = () => {
    reset();
    setVuaLap(null);
    onOpenChange(false);
  };

  const onSubmit = async (data: FormData) => {
    if (!invoice || reconcileRequired || !(limit > 0)) return;
    if (data.amount > limit) {
      setError('amount', { message: `Hoá đơn này chỉ còn hoàn được ${formatCurrency(limit)}.` }, { shouldFocus: true });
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
          <DialogFooter className="flex-row flex-wrap items-center gap-2 sm:space-x-0">
            {/* «contents» để nút Chi và nút Để sau cùng nằm một hàng; câu lý do chiếm riêng một dòng ở trên. */}
            <NutPhieu voucherId={vuaLap.id} organizationId={invoice.organization_id} hoi={hoiNut} hop={hop} chiThoi
              className="contents" lyDoClassName="order-first basis-full text-sm text-muted-foreground"
              chiClassName={buttonVariants({ className: 'order-last min-h-11 flex-1 sm:min-h-10 sm:flex-none' })}
              huyClassName={buttonVariants({ variant: 'outline', className: 'min-h-11 flex-1 sm:min-h-10 sm:flex-none' })} />
            <Button type="button" variant="outline" className="min-h-11 flex-1 sm:min-h-10 sm:flex-none" onClick={handleClose}>Để sau</Button>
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
            {hoiHoan ? 'Hoàn trả khách' : 'Đối chiếu khoản hoàn'}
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
            {phan && phan.credited > 0 && (
              <div className="flex justify-between">
                <span className="text-gray-600">Đã tính vào tiền thừa của khách</span>
                <span className="font-medium">{formatCurrency(phan.credited)}</span>
              </div>
            )}
            {phan && phan.pending + phan.refunded > 0 && (
              <div className="flex justify-between">
                <span className="text-gray-600">Đã lập phiếu hoàn</span>
                <span className="font-medium">{formatCurrency(phan.pending + phan.refunded)}</span>
              </div>
            )}
            {phan && (
              <div className="flex justify-between border-t pt-2">
                <span className="font-medium">Còn hoàn được</span>
                <span className="font-bold text-orange-700">{formatCurrency(limit)}</span>
              </div>
            )}
          </div>

          {hoiHoan && !conHoan.data ? (
            <QueryRegion label="số tiền còn hoàn được của hoá đơn" queries={[conHoan]} skeleton="detail" rows={2}><></></QueryRegion>
          ) : !(limit > 0) && !submitError ? (
            <>
              <p role="status">{hoiHoan
                ? 'Hoá đơn này không còn tiền dư để hoàn.'
                : 'Không có tiền đã thu để lập phiếu hoàn. Hãy đối chiếu khoản âm với kế toán và kiểm tra phiếu chi liên quan trước khi xử lý.'}</p>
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
              disabled={refund.isPending || reconcileRequired || !(limit > 0)}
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
