import { useEffect,useId,useRef,useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { CurrencyInput } from "@/components/ui/currency-input";
import { MonthInput } from "@/components/ui/month-input";
import { DateInput } from "@/components/ui/date-input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Loader2 } from "lucide-react";

import { renewFormSchema } from "@/lib/contractValidation";
import type { RenewFormData } from "@/lib/contractValidation";
import type { ContractWithRelations } from "@/types/contract";
import { useRenewContract } from "@/hooks/useContractOperations";
import { isCommissionReasonValid, COMMISSION_REASON_MESSAGE, COMMISSION_REASON_MAX } from '@/lib/commissionAudit';
import { fetchRenewalEndDate, RENEWAL_QUICK_MONTHS } from '@/lib/contractRenewalEndDate';
import { defaultRentDate, firstRentMonth, displayRentMonth, previousRentMonth } from '@/lib/contract-lifecycle/renewalRent';
import { MissingAssetsNote } from './assets/MissingAssetsNote';

interface RenewDialogProps {
  lockPrice?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contract: ContractWithRelations;
}

export function RenewDialog({ open, onOpenChange, contract, lockPrice = false }: RenewDialogProps) {
  const renewContract = useRenewContract();
  const [noticeChoice,setNoticeChoice]=useState<''|'KEEP'|'CANCEL'>('');
  const noticeRequest=useRef<{intent:string;id:string}|null>(null);
  // Gia hạn nhanh: ngày mới do hàm SQL dùng chung tính (cùng luật với trợ lý Hermes), người dùng vẫn sửa được ô ngày.
  const [quickMonths,setQuickMonths]=useState<number|null>(null);
  const [quickError,setQuickError]=useState<string|null>(null);

  const form = useForm<RenewFormData>({
    resolver: zodResolver(renewFormSchema),
    defaultValues: {
      new_end_date: "",
      new_rent_price: contract.rent_price,
      new_deposit: contract.total_deposit,
      notes: "",
    },
  });

  const rentField = useId();
  const [rentFrom, setRentFrom] = useState('');
  const [rentMonth, setRentMonth] = useState('');
  const newRent = form.watch('new_rent_price');
  const changesPrice = !lockPrice && newRent !== undefined && newRent !== contract.rent_price;

  // Reset form when dialog opens or contract changes
  useEffect(() => {
    if (open) {
      setNoticeChoice(contract.expected_move_out_date?'':'KEEP');
      noticeRequest.current=null;
      const day = defaultRentDate(contract.end_date);
      setRentFrom(day);
      setRentMonth(firstRentMonth(day));
      form.reset({
        new_end_date: "",
        new_rent_price: contract.rent_price,
        new_deposit: contract.total_deposit,
        notes: "",
      });
    }
  }, [open, contract, form]);

  const onSubmit = (data: RenewFormData) => {
    if(!noticeChoice) return;
    if(!isCommissionReasonValid(data.notes)){form.setError('notes',{type:'validation',message:COMMISSION_REASON_MESSAGE});form.setFocus('notes');return;}
    const params={contractId:contract.id,expectedUpdatedAt:contract.updated_at,newEndDate:data.new_end_date,
      newRentPrice:lockPrice?contract.rent_price:data.new_rent_price,newDeposit:lockPrice?contract.total_deposit:data.new_deposit,notes:data.notes,noticeChoice,
      ...(changesPrice ? { rentEffectiveFrom: rentFrom, rentEffectiveMonth: rentMonth } : {}),
      noticeReason:data.notes!.trim()};
    const intent=JSON.stringify(params);if(noticeRequest.current?.intent!==intent)noticeRequest.current={intent,id:crypto.randomUUID()};
    renewContract.mutate(
      {...params,requestId:noticeRequest.current!.id},
      {
        onSuccess: () => {
          onOpenChange(false);
        },
      }
    );
  };

  const pickQuickMonths=async(months:number)=>{
    if(!contract.end_date)return;
    setQuickMonths(months);setQuickError(null);
    try{form.setValue('new_end_date',await fetchRenewalEndDate(contract.end_date,months),{shouldValidate:true,shouldDirty:true});}
    catch{setQuickError('Chưa tính được ngày mới, hãy chọn ngày bằng tay.');}
    finally{setQuickMonths(null);}
  };

  // Format current end date for display
  const currentEndDate = contract.end_date
    ? new Date(contract.end_date).toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" })
    : "—";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Gia hạn hợp đồng</DialogTitle>
          <DialogDescription>Kiểm tra hạn hợp đồng và báo dọn trước khi gia hạn.</DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            {contract.expected_move_out_date&&<div className="space-y-2 rounded border p-3 text-sm">
              <p>Đã báo dọn ngày {contract.expected_move_out_date.split('-').reverse().join('/')}.</p>
              <label className="space-y-1"><span>Khi gia hạn, bạn muốn giữ hay hủy báo dọn?</span><select aria-label="Giữ hoặc hủy báo dọn khi gia hạn" className="flex h-10 w-full rounded-md border bg-background px-3" value={noticeChoice} disabled={renewContract.isPending} onChange={event=>setNoticeChoice(event.target.value as typeof noticeChoice)}><option value="">Chọn cách xử lý báo dọn</option><option value="KEEP">Giữ ngày báo dọn hiện tại</option><option value="CANCEL">Hủy báo dọn · Khách tiếp tục ở</option></select></label>
            </div>}
            {/* Current end date (readonly) */}
            <div className="space-y-2">
              <label className="text-sm font-medium">Ngày kết thúc hiện tại</label>
              <Input value={currentEndDate} readOnly disabled className="bg-muted" />
            </div>

            {/* New end date */}
            <FormField
              control={form.control}
              name="new_end_date"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    Ngày kết thúc mới <span className="text-red-500">*</span>
                  </FormLabel>
                  <FormControl>
                    <DateInput
                      value={field.value || ""}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      name={field.name}
                    />
                  </FormControl>
                  <div className="flex flex-wrap gap-2">
                    {RENEWAL_QUICK_MONTHS.map(months=>(
                      <Button key={months} type="button" variant="outline" size="sm"
                        disabled={quickMonths!==null||renewContract.isPending||!contract.end_date}
                        onClick={()=>{void pickQuickMonths(months);}}>
                        {quickMonths===months&&<Loader2 className="h-3 w-3 mr-1 animate-spin" />}
                        +{months} tháng
                      </Button>
                    ))}
                  </div>
                  {quickError&&<p className="text-sm text-destructive">{quickError}</p>}
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* New rent price */}
            <FormField
              control={form.control}
              name="new_rent_price"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Giá thuê mới</FormLabel>
                  <FormControl>
                    <CurrencyInput
                      disabled={lockPrice}
                      placeholder="Giữ nguyên nếu không thay đổi"
                      value={field.value}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      name={field.name}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {changesPrice && (
              <fieldset className="space-y-3 rounded-md border p-3" disabled={renewContract.isPending}>
                <div className="space-y-1 text-sm font-medium">
                  <label htmlFor={rentField + '-date'}>Giá mới tính từ ngày nào</label>
                  <DateInput id={rentField + '-date'} required value={rentFrom} onChange={day => {
                    setRentFrom(day);
                    setRentMonth(firstRentMonth(day));
                  }} />
                </div>
                <div className="space-y-1 text-sm font-medium">
                  <label htmlFor={rentField + '-month'}>Hoá đơn đầu tiên tính giá mới</label>
                  <MonthInput id={rentField + '-month'} required value={rentMonth} onChange={setRentMonth} />
                </div>
                {rentMonth && <p className="text-sm text-muted-foreground" aria-live="polite">
                  Hoá đơn tháng {displayRentMonth(rentMonth)} tính giá mới. Hoá đơn tháng {displayRentMonth(previousRentMonth(rentMonth))} vẫn {contract.rent_price.toLocaleString('vi-VN')}đ.
                </p>}
              </fieldset>
            )}

            {/* New deposit */}
            <FormField
              control={form.control}
              name="new_deposit"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Tiền cọc mới</FormLabel>
                  <FormControl>
                    <CurrencyInput
                      disabled={lockPrice}
                      placeholder="Giữ nguyên nếu không thay đổi"
                      value={field.value}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      name={field.name}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Notes */}
            <FormField
              control={form.control}
              name="notes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Lý do gia hạn / thay đổi căn cứ hoa hồng *</FormLabel>
                  <FormControl>
                    <Textarea
                      placeholder="Ghi chú gia hạn..."
                      maxLength={COMMISSION_REASON_MAX}
                      rows={3}
                      {...field}
                    />
                  </FormControl>
                  <p className="text-xs text-muted-foreground">Ghi rõ nội dung đã thống nhất; lưu cùng người thực hiện, ngày giờ và giá trị trước/sau.</p>
                  <FormMessage />
                </FormItem>
              )}
            />

            <MissingAssetsNote contract={contract} />

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                Hủy
              </Button>
              <Button type="submit" disabled={renewContract.isPending||!noticeChoice||(changesPrice && (!rentFrom || !rentMonth))}>
                {renewContract.isPending && (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                )}
                Gia hạn
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
