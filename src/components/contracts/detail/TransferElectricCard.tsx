import { useRef, useState } from 'react';
import { friendlyError } from '@/lib/friendlyError';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useTransferCharges, correctTransferReading } from '@/hooks/useRoomTransferElectric';
import { type TransferCharge, transferNumberError } from '@/lib/roomTransferElectric';

type Props = { contractId: string; buildingId: string; canCorrect: boolean };

export function TransferElectricCard({ contractId, buildingId, canCorrect }: Props) {
  const charges = useTransferCharges(buildingId, true, contractId);
  const client = useQueryClient();
  const [editing, setEditing] = useState<TransferCharge>();
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  async function save() {
    if (!editing || busy.current) return;
    const invalid = transferNumberError(value, editing.previous_reading);
    if (invalid) return setError(invalid);
    if (Number(value) === editing.current_reading || !reason.trim()) return setError('Nhập số cuối mới và lý do sửa số.');
    busy.current = true;
    setSaving(true);
    try {
      await correctTransferReading(editing.id, editing.current_reading, Number(value), reason.trim());
      setEditing(undefined);
      for (const key of ['room-transfer-electric', 'room-transfer-meters', 'meter-readings', 'meters']) {
        void client.invalidateQueries({ queryKey: [key] });
      }
    } catch (e) {
      setError(friendlyError(e, 'Chưa xác nhận sửa số. Tải lại hợp đồng và kiểm tra chỉ số mới nhất.', {
        operation: 'sửa số điện phòng cũ', financial: true,
      }).description);
      void charges.refetch();
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  if (!buildingId) return null;
  if (charges.isError) return <p role="alert">Chưa tải được điện phòng cũ. <button type="button" className="underline" onClick={() => void charges.refetch()}>Tải lại</button></p>;
  if (!charges.data?.length) return null;
  return <section className="space-y-2 rounded-lg border bg-background p-3 text-sm" aria-label="Điện phòng cũ">
    <h3 className="font-semibold">Điện phòng cũ</h3>
    {charges.data.map(item => <div key={item.id} className="space-y-2 border-t pt-2">
      <p>Phòng {item.room_name} · {item.transfer_date.split('-').reverse().join('/')}</p>
      <p>{item.previous_reading.toLocaleString('vi-VN')} → {item.current_reading.toLocaleString('vi-VN')} · {item.unit_price.toLocaleString('vi-VN')} đ/số</p>
      <p className="font-medium">{item.amount.toLocaleString('vi-VN')} đ · {item.invoiced ? 'Đã lên hóa đơn' : item.amount ? 'Chờ lập hóa đơn' : 'Không thu'}</p>
      {canCorrect && (item.invoiced ? <p className="text-muted-foreground">Muốn sửa số, cần hủy hóa đơn trước.</p>
        : item.id === editing?.id ? <>
          <label className="block">Số cuối mới<Input type="number" step="any" inputMode="decimal" disabled={saving} value={value} onChange={e => setValue(e.target.value)} /></label>
          <label className="block">Lý do sửa số<Input maxLength={1000} disabled={saving} value={reason} onChange={e => setReason(e.target.value)} /></label>
          {error && <p role="alert" className="text-destructive">{error}</p>}
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={saving} onClick={() => void save()}>Lưu số mới</Button>
            <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setEditing(undefined)}>Hủy</Button>
          </div>
        </> : <Button size="sm" type="button" variant="outline" disabled={saving} onClick={() => {
          setEditing(item); setValue(String(item.current_reading)); setReason(''); setError('');
        }}>Sửa số</Button>)}
    </div>)}
  </section>;
}
