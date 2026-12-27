import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { toast } from 'sonner';
import { lamMoiThuChi } from '@/hooks/thu-chi/lamMoi';
import { reverseForfeit, type ReverseForfeitInput, type ReverseForfeitReceipt } from '@/lib/reverseForfeitApi';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';

const money = (amount: number) => amount.toLocaleString('vi-VN') + 'đ';

function errorText(error: unknown, writing: boolean) {
  const e = z.object({ code: z.string(), message: z.string() }).safeParse(error);
  if (e.success && ['55000', '42501', '22023', 'PT409', '23505'].includes(e.data.code)) return e.data.message;
  return writing ? 'Chưa rõ kết quả. Bấm lại để đối chiếu đúng lần vừa gửi.' : 'Không tải được số liệu. Đóng rồi thử lại.';
}

interface Props { contractId: string; room?: string | null }
export function ReverseForfeitButton({ contractId, room }: Props) {
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ReverseForfeitReceipt>();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const lock = useRef(false);
  const attempt = useRef<ReverseForfeitInput | null>(null);
  const run = async (write: boolean) => {
    if (lock.current || (write && (!preview || !reason.trim()))) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      if (!write) {
        setOpen(true);
        setPreview(undefined);
        const current = await reverseForfeit({ p_contract_id: contractId, p_check_only: true, p_reason: null, p_key: null });
        if (attempt.current?.p_contract_id !== contractId || !attempt.current.p_key?.startsWith('undo:' + current.snapshotId + ':')) {
          attempt.current = null;
        }
        setReason(attempt.current?.p_reason ?? '');
        setPreview(current);
        return;
      }
      attempt.current ??= {
        p_contract_id: contractId, p_check_only: false, p_reason: reason.trim(),
        p_key: 'undo:' + preview!.snapshotId + ':' + crypto.randomUUID(),
      };
      const result = await reverseForfeit(attempt.current);
      attempt.current = null;
      setOpen(false);
      toast.success(result.immediate ? 'Đã lùi bỏ cọc, hợp đồng về đang ở.' : 'Đã lùi bỏ cọc, hồ sơ về chờ quyết toán.');
      lamMoiThuChi(cache);
    } catch (e) {
      const alreadyReversed = z.object({ code: z.literal('PT409'), hint: z.literal('job_rule:forfeit_already_reversed') });
      if (alreadyReversed.safeParse(e).success) {
        attempt.current = null;
        setOpen(false);
        toast.info('Lần bỏ cọc này đã được lùi rồi.');
        lamMoiThuChi(cache);
        return;
      }
      setError(errorText(e, write));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return <>
    <Button variant="outline" onClick={() => void run(false)} disabled={busy}>Lùi lại bỏ cọc</Button>
    <Dialog open={open} onOpenChange={value => { if (!lock.current) setOpen(value); }}>
      <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Lùi lại bỏ cọc{room ? ' · ' + room : ''}</DialogTitle>
          <DialogDescription>Kiểm tra tiền cọc, doanh thu và các hoá đơn trước khi xác nhận.</DialogDescription>
        </DialogHeader>
        {preview && <>
          <div className="space-y-2 text-sm">
            <p>{preview.immediate ? 'Hợp đồng về đang ở.' : 'Khách vẫn đã trả phòng. Hồ sơ về chờ quyết toán.'}</p>
            <dl className="space-y-1 rounded-md bg-muted p-3 tabular-nums">
              <div className="flex justify-between gap-3"><dt>Cọc trả về</dt><dd>{money(preview.deposit)}</dd></div>
              <div className="flex justify-between gap-3"><dt>Doanh thu giảm</dt><dd>{money(preview.revenue)}</dd></div>
              {preview.credit > 0 && <div className="flex justify-between gap-3"><dt>Tiền dư trả lại</dt><dd>{money(preview.credit)}</dd></div>}
              {preview.debts.map(debt => <div key={debt.id} className="flex justify-between gap-3">
                <dt className="break-all">{debt.code || 'Hoá đơn'} nợ lại</dt><dd>{money(debt.due)}</dd>
              </div>)}
            </dl>
            <p>Sổ quỹ không đổi.</p>
          </div>
          <label className="space-y-1 text-sm font-medium">Lý do lùi bỏ cọc
            <Textarea value={reason} onChange={e => setReason(e.target.value)} disabled={busy || !!attempt.current} maxLength={1000} required />
          </label>
        </>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>Đóng</Button>
          {preview && <Button disabled={busy || !reason.trim()} onClick={() => void run(true)}>
            {busy ? 'Đang xử lý…' : attempt.current ? 'Đối chiếu lần vừa gửi' : 'Xác nhận lùi bỏ cọc'}
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
