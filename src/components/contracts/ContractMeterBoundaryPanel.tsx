import { useCallback, useRef, useState } from 'react';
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
type EnteredReadings = Extract<MeterBoundaryInput, { state: 'VERIFIED' }>;
// Bằng chứng chỉ hàm đồng bộ của server ghi (20261008025958; form nhập tay không có ô bằng chứng):
// giờ đo không biết, server chỉ ghi giới hạn cuối ngày trả phòng ⇒ hiện ngày trả phòng, không hiện giờ.
const SETTLEMENT_EVIDENCE = 'Chỉ số chốt khi quyết toán';
const dayOf = (iso: string) => iso.split('-').reverse().join('/');

/** Số đang ghi ở mốc REVIEW, gửi lại nguyên văn: server coi là đã đối soát. */
function currentReadings(value: ContractMeterBoundarySet): EnteredReadings | null {
  const readings = value.readings.flatMap(row => row.reading === null || !row.measured_at ? []
    : [{ meterId: row.meter_id, reading: row.reading, measuredAt: new Date(row.measured_at).toISOString(), evidence: row.evidence }]);
  return readings.length && readings.length === value.readings.length ? { state: 'VERIFIED', readings } : null;
}

/** Dấu của mọi số người dùng đang xem, kể cả số chốt trên hoá đơn, không kể thứ tự dòng: biết mốc có đổi trong lúc đang đối soát không. */
const markOf = (value: ContractMeterBoundarySet) => JSON.stringify(value.readings
  .map(row => [row.meter_id, row.reading, row.measured_at, row.evidence ?? null, row.settlement_reading ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));

const minuteOf = (iso: string) => Math.floor(new Date(iso).getTime() / 60_000);

/** Cùng số, nhưng dòng nào người dùng gõ giờ đo khác giờ đang ghi thì theo giờ gõ (ô chỉ có tới phút); bằng chứng cũ đi với giờ cũ nên bỏ. */
function withTypedTime(current: EnteredReadings, typedTime: (row: EnteredReadings['readings'][number]) => string | undefined): EnteredReadings {
  return { ...current, readings: current.readings.map(row => {
    const measuredAt = typedTime(row);
    return measuredAt && minuteOf(measuredAt) !== minuteOf(row.measuredAt) ? { ...row, measuredAt, evidence: null } : row;
  }) };
}

/**
 * Cùng luật với máy chủ (`revise_contract_meter_boundary_set_v1`): mốc «Cần đối soát» nhận lại đúng các số nó đang ghi thì thành «Đã
 * kiểm tra», không kể giờ đo và bằng chứng.
 */
function repeatsCurrentNumbers(value: ContractMeterBoundarySet, input: MeterBoundaryInput): boolean {
  return value.state === 'REVIEW' && input.state === 'VERIFIED' && value.readings.length > 0 && value.readings.length === input.readings.length
    && value.readings.every(row => row.reading !== null && input.readings.some(next => next.meterId === row.meter_id && next.reading === row.reading));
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
  const [timeTyped, setTimeTyped] = useState(false);
  const enter = useCallback((next: MeterBoundaryInput | null, typed: boolean) => { setBoundary(next); setTimeTyped(typed); }, []);
  const [reason, setReason] = useState('');
  // Bộ số người dùng thấy lúc bấm «Đã đối soát» (`seen`, `base`) và bộ sẽ gửi (`send`): mốc đổi sau lúc đó thì không gửi.
  const [confirming, setConfirming] = useState<{ seen: string; base: EnteredReadings; send: EnteredReadings } | null>(null);
  // Lần bấm Lưu vừa rồi chưa gửi vì máy chủ đang ghi đúng các số đó; chỉ hiện khi nội dung còn nguyên như lúc bấm, và chỉ đúng với bản của máy chủ lúc đó.
  const [notice, setNotice] = useState<{ content: string; version: string } | null>(null);
  // Yêu cầu chưa có trả lời. Bấm lại với đúng nội dung đó thì gửi y nguyên, kể cả phiên bản LÚC GỬI: mạng trở lại là trang đọc
  // phiên bản mới, và gửi cùng số theo phiên bản mới thì máy chủ hiểu là «đã đối soát» rồi gỡ cảnh báo.
  const request = useRef<{ content: string; key: string; expectedRevision: number; uncertain: boolean } | null>(null);
  // Khu này chỉ có khi đã có mốc bàn giao → chờ thì không vẽ gì (chủ chốt 02/10/2026).
  if (query.isPending) return <LoadingState label="chỉ số bàn giao" variant="none" />;
  if (query.isError) return <p role="alert" className="text-sm">Không tải được chỉ số bàn giao. <Button variant="link" onClick={() => void query.refetch()}>Thử lại</Button></p>;
  const value = query.data;
  if (!value) return null;
  const forfeitWithoutReading = value.state === 'MISSING' && exit?.current_kind === 'FORFEIT';
  const matches = value.readings.length > 0 && value.readings.every(row =>
    row.settlement_reading != null && row.settlement_reading === row.reading);
  const differs = value.readings.some(row => row.settlement_reading != null && row.settlement_reading !== row.reading);
  const current = currentReadings(value);
  const seen = markOf(value);
  const version = `${value.revision}|${seen}`;
  // Hết «Cần đối soát» thì máy chủ cũng thôi trả số chốt: xét việc này trước, kẻo tưởng có người vừa sửa số.
  const settled = mode === 'reconcile' && value.state !== 'REVIEW';
  const changedMeanwhile = mode === 'reconcile' && !settled && confirming?.seen !== seen;
  const payload = mode !== 'reconcile' ? boundary : settled || changedMeanwhile ? null : confirming?.send ?? null;
  const content = JSON.stringify({ setId: value.id, reason: reason.trim(), boundary: payload });
  const open = (next: 'edit' | 'reconcile') => {
    // Chỉ lấy giờ của lần nhập đang mở: đã bấm Hủy thì thứ gõ lúc đó không còn dùng.
    const typed = mode === 'edit' && timeTyped && boundary?.state === 'VERIFIED' ? boundary.readings : [];
    setConfirming(next === 'reconcile' && current
      ? { seen, base: current, send: withTypedTime(current, row => typed.find(item => item.meterId === row.meterId)?.measuredAt) } : null);
    setBoundary(null); setTimeTyped(false); setReason(''); setNotice(null); request.current = null; setMode(next);
  };
  // Dòng nào máy chủ vẫn ghi đúng số và giờ như lúc trước thì còn theo giờ người dùng đã gõ.
  const reconcileNew = () => confirming && current && setConfirming({ seen, base: current, send: withTypedTime(current, row =>
    confirming.base.readings.some(old => old.meterId === row.meterId && old.reading === row.reading && old.measuredAt === row.measuredAt)
      ? confirming.send.readings.find(item => item.meterId === row.meterId)?.measuredAt : undefined) });
  const newTime = mode === 'reconcile' && payload?.state === 'VERIFIED' && payload.readings.find(row => current?.readings.some(old => old.meterId === row.meterId && old.measuredAt !== row.measuredAt))?.measuredAt;
  const save = async () => {
    if (!payload || !reason.trim()) return;
    if (request.current?.content !== content) {
      // Yêu cầu MỚI. Lần bấm trước có thể đã lưu mà mất phản hồi, nên không gửi thứ làm mốc tự đổi trạng thái đối soát.
      if (mode === 'edit' && repeatsCurrentNumbers(value, payload)) { setNotice({ content, version }); return; }
      request.current = { content, key: crypto.randomUUID(), expectedRevision: value.revision, uncertain: false };
    }
    const sent = request.current;
    try {
      await revise.mutateAsync({ setId: value.id, expectedRevision: sent.expectedRevision, reason: reason.trim(), boundary: payload, idempotencyKey: sent.key });
      request.current = null; setMode('idle'); setReason('');
    } catch (error) {
      // Hook báo lỗi, chữ đang nhập vẫn giữ. Từ chối rõ thì lần bấm sau là yêu cầu mới, TRỪ khi một lần trước của yêu cầu này còn chưa
      // rõ: lời từ chối vì quyền hay phiên không nói gì về lần đó. PT409 thì nói: máy chủ tra mã yêu cầu trước khi so phiên bản.
      if (hasUnconfirmedResponse(error)) sent.uncertain = true;
      else if (!sent.uncertain || (error as { code?: unknown } | null)?.code === 'PT409') request.current = null;
    }
  };
  return <div className="space-y-2 border-t pt-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">Chỉ số lúc trả phòng · {value.state === 'VERIFIED' ? 'Đã kiểm tra' : forfeitWithoutReading ? 'Không cần số chốt' : value.state === 'MISSING' ? 'Chờ bổ sung' : 'Cần đối soát'}</h3>
      {/* Còn chờ quyết toán: số cuối nhập một lần ở bước quyết toán, mốc tự lấy số đó. */}
      {canEdit && mode === 'idle' && exit?.state !== 'PENDING' && <div className="flex flex-wrap gap-2">
        {value.state === 'REVIEW' && !!current && <Button size="sm" variant={differs ? 'outline' : 'default'} onClick={() => open('reconcile')}>Đã đối soát, giữ số này</Button>}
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
    {newTime && <p className="text-muted-foreground">Giờ đo sẽ đổi theo lần nhập vừa rồi: {new Date(newTime).toLocaleString('vi-VN')}.</p>}
    {mode !== 'idle' && <div className="space-y-3">
      {mode === 'edit' && <ContractMeterBoundaryFields roomId={roomId} disabled={revise.isPending} onChange={enter} />}
      <div className="space-y-1"><Label htmlFor={`meter-reason-${contractId}`}>{mode === 'reconcile' ? 'Đã đối soát thế nào' : 'Lý do bổ sung / sửa'}</Label>
        <Input id={`meter-reason-${contractId}`} value={reason} disabled={revise.isPending} onChange={event => setReason(event.target.value)} /></div>
      {settled && <p role="alert" className="text-amber-700">Chỉ số này không còn chờ đối soát, có thể do lần bấm trước đã lưu. Bấm Hủy để xem trạng thái hiện tại.</p>}
      {changedMeanwhile && <div role="alert" className="space-y-2 text-amber-700">
        <p>Chỉ số vừa được sửa trong lúc bạn đang đối soát. Xem lại số ở trên và hoá đơn trước khi xác nhận.</p>
        {current && <Button type="button" size="sm" variant="outline" onClick={reconcileNew}>Đối soát theo số mới</Button>}
      </div>}
      {notice?.content === content && <div role="alert" className="space-y-2 text-amber-700">
        {notice.version !== version ? <p>Mốc này vừa thay đổi, có thể do người khác sửa. Xem lại số ở trên và hoá đơn. Bấm Lưu nếu vẫn muốn ghi số đang nhập.</p> : <>
          <p>Máy chủ đã có đúng các số này và đang chờ đối soát, có thể do lần bấm trước đã lưu. Máy chưa gửi gì thêm, vì lưu lại cùng số nghĩa là đã đối soát xong. Kiểm tra hoá đơn rồi thì bấm nút dưới; chưa kiểm tra thì bấm Hủy.</p>
          <Button type="button" size="sm" variant="outline" onClick={() => open('reconcile')}>Đã đối soát, giữ số này</Button></>}
      </div>}
      <div className="flex justify-end gap-2"><Button variant="outline" disabled={revise.isPending} onClick={() => setMode('idle')}>Hủy</Button>
        <Button disabled={!payload || !reason.trim() || revise.isPending} onClick={() => void save()}>
          {revise.isPending ? 'Đang lưu…' : mode === 'reconcile' ? 'Xác nhận đã đối soát' : 'Lưu chỉ số đã kiểm tra'}</Button></div>
    </div>}
    {!!value.history.length && <details><summary className="cursor-pointer">Lịch sử bổ sung ({value.history.length})</summary>
      <ul className="mt-2 space-y-1">{value.history.map(row => <li key={row.revision}>Lần {row.revision} · {row.reason} · {new Date(row.changed_at).toLocaleString('vi-VN')}</li>)}</ul>
    </details>}
  </div>;
}
