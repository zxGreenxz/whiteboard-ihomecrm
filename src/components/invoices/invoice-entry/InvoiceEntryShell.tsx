import {useEffect,useRef,type FormEventHandler} from 'react';
import {focusFirstError} from '@/lib/formErrors';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { InvoiceEntryDesktop } from './InvoiceEntryDesktop';
import { InvoiceEntryMobile } from './InvoiceEntryMobile';
import type { InvoiceEntryProps } from './types';

interface Props extends InvoiceEntryProps {
  open: boolean;
  confirmationOpen?: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
}

/**
 * Vỏ chung của bộ nhập liệu hoá đơn: desktop mở Dialog 900px, điện thoại
 * (≤767px) mở màn hình app full-screen (.cm-stage/.cm-app). Dữ liệu và
 * submit do hộp thoại cha giữ; ở đây chỉ chọn biến thể và bọc <form>.
 */
export function InvoiceEntryShell({ open, confirmationOpen, onOpenChange, onSubmit, ...entry }: Props) {
  const isPhone = usePhoneViewport();
  const formRoot=useRef<HTMLFormElement>(null);
  useEffect(()=>{
    if(entry.ctl.submitCount && entry.ctl.errors) void focusFirstError(entry.ctl.errors,{root:formRoot.current,order:['contract_id','billing_month','issue_date','due_date','rent_price','occupants','prev_reading','current_reading','electric_amount','water_amount','pdv_amount','custom_items','discount_amount']});
  },[entry.ctl.submitCount,entry.ctl.errors]);
  if (!open) return null;

  if (isPhone) {
    // sheet-ov: dấu hiệu để copilot.css ẩn nút Copilot nổi trong lúc màn hình này mở.
    return (
      <div
        className="cm-stage ien-stage sheet-ov"
        // Khi hỏi lại, đưa form (z-index 60) xuống dưới nền và hộp xác nhận Radix (50).
        style={confirmationOpen ? { zIndex: 49 } : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={entry.header.title}
      >
        <div className="cm-app">
          <form ref={formRoot} onSubmit={onSubmit} className="ien-form" noValidate>
            <InvoiceEntryMobile {...entry} />
          </form>
        </div>
      </div>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideClose
        className="block w-[calc(100vw-1rem)] max-w-[900px] gap-0 overflow-hidden rounded-xl border-[hsl(210_20%_88%)] p-0 shadow-[0_10px_30px_-12px_rgba(15,42,30,.18)]"
      >
        <DialogTitle className="sr-only">{entry.header.title}</DialogTitle>
        <DialogDescription className="sr-only">{entry.header.lockNote}</DialogDescription>
        <form ref={formRoot} onSubmit={onSubmit} className="max-h-[92vh] overflow-y-auto" noValidate>
          <InvoiceEntryDesktop {...entry} />
        </form>
      </DialogContent>
    </Dialog>
  );
}
