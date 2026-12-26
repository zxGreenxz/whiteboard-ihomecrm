import { useId } from 'react';
import { Loader2, ScanLine } from 'lucide-react';
import { Button } from '@/components/ui/button';

export type BillStep = 'idle' | 'preparing' | 'reading';

export function SendBillButton({ number, step, onSend }: {
  number?: number;
  step: BillStep;
  onSend: () => void;
}) {
  const warning = useId();
  const busy = step !== 'idle';
  return (
    <div className='min-w-0 space-y-2 rounded-lg border bg-background p-2'>
      <p id={warning} className='whitespace-normal text-xs leading-5 text-muted-foreground'>
        <strong className='font-medium text-foreground'>9router sẽ nhận toàn bộ ảnh bill</strong>, kể cả số dư, số tài khoản, mã QR hoặc OTP nếu có.
      </p>
      <Button type='button' variant='outline' disabled={busy} aria-describedby={warning}
        className='h-auto min-h-11 w-full max-w-full gap-2 whitespace-normal px-3 py-2 sm:w-auto'
        onClick={onSend}>
        {busy ? <Loader2 aria-hidden className='size-4 shrink-0 motion-safe:animate-spin' />
          : <ScanLine aria-hidden className='size-4 shrink-0' />}
        <span aria-live='polite'>
          {step === 'preparing' ? 'Đang chuẩn bị ảnh…' : step === 'reading' ? 'AI đang đọc ảnh…'
            : 'Gửi cả ảnh bill' + (number ? ' ' + number : '') + ' cho AI'}
        </span>
      </Button>
    </div>
  );
}
