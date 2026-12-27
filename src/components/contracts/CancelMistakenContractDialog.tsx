import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { cancelMistakenContract, type CancellationAnswer, type CancellationRequest } from '@/lib/contract-lifecycle/cancelMistakenContract';
import type { ContractWithRelations } from '@/types/contract';

const voucherLabel = {
  KEEP: 'Giữ phiếu giữ chỗ', KEEP_EXPENSE: 'Giữ nguyên phiếu chi', REVERSE: 'Hoàn tác lần thu', CANCEL: 'Huỷ phiếu cọc lúc ký',
};
type Props = {
  open: boolean; onOpenChange: (open: boolean) => void; contract: ContractWithRelations; onCancelled?: () => void;
};
const unresolved = 'Chưa xác minh được kết quả huỷ. Bấm kiểm tra lại kết quả để đối chiếu cùng yêu cầu.';

export function CancelMistakenContractDialog(props: Props) {
  if (!props.open) return null;
  return <Cancellation key={props.contract.id} {...props} />;
}

function Cancellation({ contract, onOpenChange, onCancelled }: Props) {
  const client = useQueryClient();
  const [preview, setPreview] = useState<CancellationAnswer>();
  const [issue, setIssue] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState<CancellationRequest>();
  const busy = useRef(false);
  const [version] = useState(contract.updated_at);
  const [key] = useState(() => crypto.randomUUID());
  const changed = version !== contract.updated_at;
  const read = useCallback(async () => {
    if (!version) { setIssue('Thiếu phiên bản hợp đồng. Đóng hộp và tải lại.'); return; }
    setPreview(undefined);
    setIssue('');
    const response = await cancelMistakenContract({
      p_contract_id: contract.id, p_expected_updated_at: version, p_reason: '', p_key: key, p_check_only: true,
    }).catch(() => {
      // Chưa đọc được bản xem trước nên chỉ cho tải lại, chưa cho xác nhận huỷ.
      return null;
    });
    if (response?.value) setPreview(response.value);
    else setIssue(response?.issue || 'Chưa tải được các khoản cần đối chiếu.');
  }, [contract.id, key, version]);
  useEffect(() => { void read(); }, [read]);

  const ready = !!(version && !changed && preview && !preview.issues.length && Array.from(reason.trim()).length >= 8 && !issue);
  const confirm = async () => {
    if (busy.current || (!ready && !retry)) return;
    const request = retry ?? { p_contract_id: contract.id, p_expected_updated_at: version!,
      p_reason: reason.trim(), p_key: key, p_check_only: false };
    busy.current = true;
    setSaving(true);
    try {
      const response = await cancelMistakenContract(request).catch(() => {
        // Máy chủ có thể đã huỷ trước khi mất kết nối. Giữ mã yêu cầu để đối chiếu lại.
        return null;
      });
      if (!response) { setIssue(unresolved); setRetry(request); return; }
      setRetry(undefined);
      if (!response.value) { setIssue(response.issue); return; }
      for (const group of ['contracts','contract-settlement','contract-exit-early-terms','rooms','room-reservations',
        'rooms-with-contracts','room-active-contract','room-detail-contracts','room-detail-tenants','building-detail-contracts',
        'sale-room-inventory','deposits','asset-handovers','invoices','income-expenses','accounts','cashbook','customer-residence']) {
        void client.invalidateQueries({ queryKey: [group] });
      }
      toast.success(response.value.reserved ? 'Đã huỷ hợp đồng và giữ lại cọc giữ chỗ.' : 'Đã huỷ hợp đồng và trả phòng về trạng thái trống.');
      onOpenChange(false);
      onCancelled?.();
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  return <Dialog open onOpenChange={value => { if (!busy.current) onOpenChange(value); }}>
    <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Huỷ hợp đồng lập nhầm</DialogTitle>
        <DialogDescription>Phòng {contract.room?.name} · {contract.contract_number || 'Hợp đồng mới'}. Chỉ dùng khi lập nhầm và chưa thu gì ngoài cọc.</DialogDescription>
      </DialogHeader>
      {!issue && !preview && <p role="status">Đang đối chiếu hoá đơn và phiếu cọc…</p>}
      {preview && <div className="min-w-0 space-y-3 text-sm">
        {preview.invoices.length > 0 && <p>Huỷ hoá đơn {preview.invoices.join(', ')}.</p>}
        {preview.actions.map((item, index) => <div key={index} className="rounded-md border p-3">
          <b>{voucherLabel[item.kind]} {item.code}</b>
          <p className="break-words">{item.book || 'Chưa rõ sổ'} · {item.kind === 'KEEP' || item.kind === 'KEEP_EXPENSE' ? 'Giữ nguyên' : 'Trừ'} {item.amount.toLocaleString('vi-VN')}đ</p>
        </div>)}
        <p className="rounded-md bg-amber-50 p-3 text-amber-950">Nếu khách đã đưa tiền thật thì ghi lại khi lập hợp đồng đúng.</p>
        {preview.will_relink && <p>Lập lại hợp đồng đúng trong 3 ngày thì hồ sơ khách cũ tự nối lại.</p>}
        {preview.signed_draft && <p>Nháp đã ký vẫn được lưu. Khi ký lại, hãy lập nháp mới.</p>}
        {preview.issues.map((message, index) => <p key={index} role="alert" className="text-destructive">{message}</p>)}
        {preview.issues.length === 0 && <label className="block font-medium">Lý do huỷ (ít nhất 8 ký tự)
          <Textarea className="mt-1" required minLength={8} maxLength={1000} value={reason} disabled={saving || !!retry}
            onChange={event => setReason(event.target.value)} />
        </label>}
      </div>}
      {(issue || changed) && <p role="alert" className="text-sm text-destructive">{issue || 'Hợp đồng đã thay đổi. Đóng hộp và tải lại.'}</p>}
      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>Đóng</Button>
        {issue && !changed && !retry
          ? <Button type="button" onClick={() => void read()}>Tải lại</Button>
          : <Button type="button" variant="destructive" disabled={saving || (!ready && !retry)} onClick={() => void confirm()}>
            {saving ? 'Đang kiểm tra…' : retry ? 'Kiểm tra lại kết quả' : 'Xác nhận huỷ'}
          </Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
