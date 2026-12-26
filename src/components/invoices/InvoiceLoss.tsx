import { lazy, Suspense, useState } from 'react';
import { Ban, FileClock } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useInvoiceLossAction, useInvoiceLosses, type InvoiceLoss, type LossAction } from '@/hooks/useInvoiceLosses';

const Report = lazy(() => import('./InvoiceLossReport'));
export const lossLabel = {
  PENDING: 'Chờ chủ duyệt', APPROVED: 'Không thu hồi được',
  REJECTED: 'Đã từ chối', STALE: 'Hết hiệu lực',
};
export const lossMoney = (value: number) => value.toLocaleString('vi-VN') + ' ₫';
export const lossDate = (value: string) => new Date(value).toLocaleDateString('vi-VN', {timeZone: 'Asia/Ho_Chi_Minh'});

export function InvoiceLossReportButton() {
  const [open, setOpen] = useState(false);
  const query = useInvoiceLosses();
  const count = query.data?.rows.filter(row => row.status === 'PENDING').length;
  return <>
    <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
      <FileClock className="mr-2 size-4" />Nợ không thu hồi
      {!!count && <span className="ml-2 rounded-full bg-amber-100 px-2 text-amber-900">{count} chờ duyệt</span>}
    </Button>
    {open && <Suspense fallback={<span role="status">Đang mở báo cáo…</span>}><Report close={() => setOpen(false)} /></Suspense>}
  </>;
}

interface Target {
  invoiceId: string;
  number: string;
  amount: number;
  row?: InvoiceLoss;
}

export function InvoiceLossControl({target, owner, canRequest}: {
  target: Target; owner: boolean; canRequest: boolean;
}) {
  const [action, setAction] = useState<LossAction>();
  const {row} = target;
  const pending = row?.status === 'PENDING';
  if (row?.status === 'APPROVED') return <span className="text-sm font-medium">Đã đóng nợ {lossMoney(row.amount)} · {row.reviewer}</span>;
  if (!pending && !canRequest && !row) return null;
  return <div className="flex flex-wrap items-center gap-2 text-sm">
    {row && <span className="max-w-full break-words text-amber-800">{lossLabel[row.status]} · {lossMoney(row.amount)}{row.note && ' · ' + row.note}</span>}
    {pending && owner && !row.mine && <Button size="sm" onClick={() => setAction('APPROVE')}>Xem và duyệt</Button>}
    {!owner && !pending && canRequest && <Button variant="outline" size="sm" onClick={() => setAction('REQUEST')}>
      <Ban className="mr-2 size-4" />Không thu hồi được
    </Button>}
    {action && <LossForm target={target} initialAction={action} close={() => setAction(undefined)} />}
  </div>;
}

function LossForm({target, initialAction, close}: {target: Target; initialAction: LossAction; close: () => void}) {
  // Giữ nguyên số tiền và mã lượt khi dữ liệu phía sau hộp được tải lại.
  const [{row, amount, invoiceId, number}] = useState(target);
  const [action, setAction] = useState(initialAction);
  const [requestId] = useState(() => action === 'REQUEST' ? crypto.randomUUID() : row?.id);
  const mutation = useInvoiceLossAction();
  const request = action === 'REQUEST';
  const reject = action === 'REJECT';
  const schema = z.object({
    reason: z.string().trim().max(1000).refine(value => !!value || action === 'APPROVE', 'Cần ghi rõ lý do.'),
    evidence: z.string().trim().max(1500).refine(value => !!value || !request, 'Cần ghi lại bằng chứng liên hệ khách.'),
  });
  const form = useForm<z.infer<typeof schema>>({resolver: zodResolver(schema), defaultValues: {reason: '', evidence: ''}});
  const submit = form.handleSubmit(values => {
    if (!requestId || mutation.isPending) return;
    mutation.mutate({requestId, invoiceId, amount, action, ...values}, {onSuccess: close});
  });
  return <Dialog open onOpenChange={value => { if (!value && !mutation.isPending) close(); }}>
    <DialogContent className="max-h-[92dvh] w-[calc(100%-1rem)] overflow-y-auto rounded-xl sm:max-w-lg">
      <DialogHeader className="pr-6">
        <DialogTitle>{request ? 'Đề nghị đóng nợ không thu hồi được' : reject ? 'Từ chối đề nghị' : 'Duyệt nợ không thu hồi được'}</DialogTitle>
        <DialogDescription>{number} · {lossMoney(amount)}</DialogDescription>
      </DialogHeader>
      {!request && row && <div className="space-y-2 whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-sm">
        <p className="font-semibold">{row.building} · Phòng {row.room} · {row.manager} · {lossDate(row.requested_at)}</p>
        <p>Đã thu {lossMoney(row.paid)} · Còn nợ {lossMoney(row.amount)}</p>
        <p><b>Lý do</b> · {row.reason}</p>
        <p><b>Bằng chứng</b> · {row.evidence}</p>
      </div>}
      <p className="text-sm">{request ? 'Hóa đơn vẫn còn nợ trong lúc chờ. Đề nghị hết hiệu lực khi số nợ thay đổi.'
        : reject ? 'Quản lý sẽ thấy lý do từ chối. Công nợ vẫn được theo dõi.'
        : 'Sau khi duyệt, khoản này rời danh sách phải thu và không thể phục hồi như hóa đơn hủy. Giữ nguyên tiền đã thu, tiền cọc và chỉ số điện. Không tạo phiếu thu chi.'}</p>
      <form onSubmit={submit} className="space-y-4">
        {(request || reject) && <label className="block space-y-1 text-sm font-medium">
          {request ? 'Lý do không thu hồi được' : 'Lý do từ chối'}
          <Textarea {...form.register('reason')} maxLength={1000} required />
          {form.formState.errors.reason && <span role="alert" className="text-destructive">{form.formState.errors.reason.message}</span>}
        </label>}
        {request && <label className="block space-y-1 text-sm font-medium">
          Bằng chứng liên hệ khách
          <Textarea {...form.register('evidence')} maxLength={1500} required placeholder="Ngày liên hệ, phản hồi của khách hoặc đường dẫn chứng từ nội bộ" />
          {form.formState.errors.evidence && <span role="alert" className="text-destructive">{form.formState.errors.evidence.message}</span>}
        </label>}
        {mutation.isError && <div className="text-sm text-destructive" role="alert">{mutation.error.message}</div>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={mutation.isPending} onClick={close}>Đóng</Button>
          {!request && <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => {
            setAction(reject ? 'APPROVE' : 'REJECT'); form.reset(); mutation.reset();
          }}>{reject ? 'Quay lại' : 'Từ chối'}</Button>}
          <Button type="submit" disabled={mutation.isPending || !requestId} variant={request ? 'default' : 'destructive'}>
            {mutation.isPending ? 'Đang xử lý…' : request ? 'Gửi chủ duyệt' : reject ? 'Xác nhận từ chối' : 'Duyệt và đóng nợ'}
          </Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
