import { useRef, useState } from 'react';
import { useContractMeterBoundaries, useReviseContractMeterBoundaries } from '@/hooks/useContractMeterBoundaries';
import type { ContractMeterBoundarySet, MeterBoundaryInput } from '@/lib/contractMeterBoundaries';
import type { ContractExitCase } from '@/lib/contractExitCases';
import { hasUnconfirmedResponse } from '@/lib/operationOutcome';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/loading/LoadingState';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ContractMeterBoundaryFields } from './ContractMeterBoundaryFields';

type ExitContext = Pick<ContractExitCase, 'state' | 'current_kind'>;
// Bằng chứng chỉ hàm đồng bộ của server ghi (20261008025958; form nhập tay không có ô bằng chứng):
// giờ đo không biết, server chỉ ghi giới hạn cuối ngày trả phòng ⇒ hiện ngày trả phòng, không hiện giờ.
const SETTLEMENT_EVIDENCE = 'Chỉ số chốt khi quyết toán';
const dayOf = (iso: string) => iso.split('-').reverse().join('/');

/** Số đang ghi ở mốc REVIEW, gửi lại nguyên văn: server coi là đã đối soát. */
function currentReadings(value: ContractMeterBoundarySet): MeterBoundaryInput | null {
  const readings = value.readings.flatMap(row => row.reading === null || !row.measured_at ? []
    : [{ meterId: row.meter_id, reading: row.reading, measuredAt: new Date(row.measured_at).toISOString(), evidence: row.evidence }]);
  return readings.length && readings.length === value.readings.length ? { state: 'VERIFIED', readings } : null;
}

function missingNote(exit?: ExitContext) {
  if (exit?.current_kind === 'FORFEIT') return 'Bỏ cọc: cọc đã cấn mọi khoản nên không cần số điện chốt. Số đầu của khách sau do quản lý nhập khi làm hợp đồng mới.';
  if (exit?.state === 'PENDING') return 'Số điện cuối nhập ở bước quyết toán (Tiền điện chốt số). Có tiền điện thì quyết toán xong mốc này tự lấy số đó; không thì bổ sung ở đây sau khi quyết toán.';
  return 'Đã quyết toán nhưng chưa có chỉ số chốt. Bấm “Bổ sung / sửa chỉ số” để nhập số đồng hồ lúc khách trả phòng.';
}

export function ContractMeterBoundaryPanel({ contractId, roomId, canEdit, exit }: { contractId: string; roomId: string; canEdit: boolean; exit?: ExitContext }) {
  const query = useContractMeterBoundaries(contractId, 'MOVE_OUT');
  const revise = useReviseContractMeterBoundaries();
  const [mode, setMode] = useState<'idle' | 'edit' | 'reconcile'>('idle');
  const [boundary, setBoundary] = useState<MeterBoundaryInput | null>(null);
  const [reason, setReason] = useState('');
  // Yêu cầu chưa có trả lời. Bấm lại với đúng nội dung đó thì gửi y nguyên, kể cả phiên bản LÚC GỬI: mạng trở lại là trang đọc
  // phiên bản mới, và gửi cùng số theo phiên bản mới thì máy chủ hiểu là «đã đối soát» rồi gỡ cảnh báo.
  const request = useRef<{ content: string; key: string; expectedRevision: number } | null>(null);
  // Khu này chỉ có khi đã có mốc bàn giao → chờ thì không vẽ gì (chủ chốt 02/10/2026).
  if (query.isPending) return <LoadingState label="chỉ số bàn giao" variant="none" />;
  if (query.isError) return <p role="alert" className="text-sm">Không tải được chỉ số bàn giao. <Button variant="link" onClick={() => void query.refetch()}>Thử lại</Button></p>;
  const value = query.data;
  if (!value) return null;
  const forfeitWithoutReading = value.state === 'MISSING' && exit?.current_kind === 'FORFEIT';
  const matches = value.readings.length > 0 && value.readings.every(row =>
    row.settlement_reading != null && row.settlement_reading === row.reading);
  const differs = value.readings.some(row => row.settlement_reading != null && row.settlement_reading !== row.reading);
  const payload = mode === 'reconcile' ? currentReadings(value) : boundary;
  const open = (next: 'edit' | 'reconcile') => { setBoundary(null); setReason(''); request.current = null; setMode(next); };
  const save = async () => {
    if (!payload || !reason.trim()) return;
    const content = JSON.stringify({ setId: value.id, reason: reason.trim(), boundary: payload });
    if (request.current?.content !== content) request.current = { content, key: crypto.randomUUID(), expectedRevision: value.revision };
    const { key, expectedRevision } = request.current;
    try {
      await revise.mutateAsync({ setId: value.id, expectedRevision, reason: reason.trim(), boundary: payload, idempotencyKey: key });
      setMode('idle'); setReason('');
    } catch (error) {
      // Hook báo lỗi, chữ đang nhập vẫn giữ. Máy chủ đã từ chối rõ (ví dụ mốc vừa đổi) thì lần bấm sau là yêu cầu mới.
      if (!hasUnconfirmedResponse(error)) request.current = null;
    }
  };
  return <div className="space-y-2 border-t pt-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">Chỉ số lúc trả phòng · {value.state === 'VERIFIED' ? 'Đã kiểm tra' : forfeitWithoutReading ? 'Không cần số chốt' : value.state === 'MISSING' ? 'Chờ bổ sung' : 'Cần đối soát'}</h3>
      {/* Còn chờ quyết toán: số cuối nhập một lần ở bước quyết toán, mốc tự lấy số đó. */}
      {canEdit && mode === 'idle' && exit?.state !== 'PENDING' && <div className="flex flex-wrap gap-2">
        {value.state === 'REVIEW' && !!currentReadings(value) && <Button size="sm" variant={differs ? 'outline' : 'default'} onClick={() => open('reconcile')}>Đã đối soát, giữ số này</Button>}
        <Button size="sm" variant={differs ? 'default' : 'outline'} onClick={() => open('edit')}>Bổ sung / sửa chỉ số</Button>
      </div>}
    </div>
    {value.state === 'MISSING' && <p className="text-muted-foreground">{missingNote(exit)}</p>}
    {value.state === 'REVIEW' && <p className="text-amber-700">{matches
      ? 'Số đã nhập khớp số chốt khi quyết toán. Kiểm tra lại trước khi xác nhận giữ số này.'
      : 'Số bổ sung chưa khớp số đã tính tiền khi quyết toán. Hãy kiểm tra hoá đơn và nhập số cuối trên công tơ. Lượng điện tiêu thụ là hiệu giữa số cuối và số đầu.'}</p>}
    <ul className="space-y-1">{value.readings.map(row => <li key={row.id}>
      {row.meter_type === 'ELECTRICITY' ? 'Điện' : row.meter_type === 'WATER' ? 'Nước' : 'Đồng hồ'} · {row.meter_code || row.meter_id.slice(0, 8)}:
      {' '}<strong>{row.reading === null ? 'Chưa có số' : row.reading.toLocaleString('vi-VN')}</strong>
      {row.measured_at && <span className="text-muted-foreground"> · {row.evidence?.startsWith(SETTLEMENT_EVIDENCE)
        ? `chốt khi quyết toán, ngày ${dayOf(value.effective_on)}`
        : `đo ${new Date(row.measured_at).toLocaleString('vi-VN')}`}</span>}
      {row.settlement_reading != null && <span className="block font-medium">
        Số chốt khi quyết toán ngày {dayOf(value.effective_on)} · {row.settlement_reading.toLocaleString('vi-VN')}
      </span>}
    </li>)}</ul>
    {mode === 'reconcile' && differs && <p role="alert" className="text-amber-700">
      Bạn đang giữ số đã nhập khác số chốt. Thao tác này không sửa hoá đơn.
    </p>}
    {mode !== 'idle' && <div className="space-y-3">
      {mode === 'edit' && <ContractMeterBoundaryFields roomId={roomId} disabled={revise.isPending} onChange={setBoundary} />}
      <div className="space-y-1"><Label htmlFor={`meter-reason-${contractId}`}>{mode === 'reconcile' ? 'Đã đối soát thế nào' : 'Lý do bổ sung / sửa'}</Label>
        <Input id={`meter-reason-${contractId}`} value={reason} disabled={revise.isPending} onChange={event => setReason(event.target.value)} /></div>
      <div className="flex justify-end gap-2"><Button variant="outline" disabled={revise.isPending} onClick={() => setMode('idle')}>Hủy</Button>
        <Button disabled={!payload || !reason.trim() || revise.isPending} onClick={() => void save()}>
          {revise.isPending ? 'Đang lưu…' : mode === 'reconcile' ? 'Xác nhận đã đối soát' : 'Lưu chỉ số đã kiểm tra'}</Button></div>
    </div>}
    {!!value.history.length && <details><summary className="cursor-pointer">Lịch sử bổ sung ({value.history.length})</summary>
      <ul className="mt-2 space-y-1">{value.history.map(row => <li key={row.revision}>Lần {row.revision} · {row.reason} · {new Date(row.changed_at).toLocaleString('vi-VN')}</li>)}</ul>
    </details>}
  </div>;
}
