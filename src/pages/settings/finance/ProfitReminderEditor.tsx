import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FEE_KINDS } from '@/hooks/useFeeConfigMatrix';
import { useProfitReminderSettings, useSaveAlertRule, type ProfitReminderSetting } from '@/hooks/useProfitReminderSettings';
import { actionErrorMessage } from '@/lib/actionFeedback';
import { formatISODateVN, monthEndOf } from '@/lib/vnDate';

const kinds = [...FEE_KINDS, { key: 'invoice', label: 'Lập hóa đơn' }, { key: 'meter', label: 'Ghi chỉ số' }];
type Scope = { orgId: string; buildingId: string; month: string };

export default function ProfitReminderEditor(props: Scope) {
  const [open, setOpen] = useState(false);
  return <details className="rounded-lg border p-3 text-sm" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">Cảnh báo lợi nhuận · Lịch nhắc và mức đối chiếu</summary>
    {open && <RulePanel {...props} />}
  </details>;
}

function RulePanel({ orgId, buildingId, month }: Scope) {
  const source = useProfitReminderSettings(month, true, orgId, buildingId);
  const [fee, setFee] = useState<string>('tien_nha');
  const current = source.data?.find(r => r.feeCategory === fee);
  if (source.isLoading) return <p role="status">Đang đọc quy tắc…</p>;
  if (source.isError || !current) return <p role="alert">Chưa tải được quy tắc theo kỳ. <Button variant="link" onClick={() => void source.refetch()}>Tải lại</Button></p>;
  const history = source.history?.filter(r => r.feeCategory === fee) ?? [];
  return <div className="mt-3 space-y-3">
    {!current.locked && <p>Áp dụng từ tháng <strong>{month}</strong> cho tòa đang chọn đến khi có phiên bản mới. Chỉ thay đổi nhắc việc trên báo cáo. Phiếu tự lập và điều kiện chốt giữ nguyên.</p>}
    <label className="block">Hạng mục cần nhắc
      <select value={fee} className="mt-1 flex h-10 w-full rounded-md border bg-background px-3" onChange={e => setFee(e.target.value)}>
        {kinds.map(k => <option key={k.key} value={k.key}>{k.label}</option>)}
      </select>
    </label>
    <EffectiveRule month={month} current={current} />
    {!current.locked && (source.canManage ?
      <RuleForm key={[orgId,buildingId,month,fee,current.ruleId].join(':')} orgId={orgId} buildingId={buildingId} month={month} current={current} reload={source.refetch} refreshing={source.isFetching} /> :
        <p>Bạn không có quyền sửa quy tắc này.</p>)}
    {source.canManage && <details><summary className="cursor-pointer">Lịch sử thay đổi mọi kỳ · {history.length}</summary>
      {!history.length && <p className="text-muted-foreground">Chưa lưu phiên bản riêng cho khoản này.</p>}
      <ul className="max-h-64 divide-y overflow-y-auto">{history.map((r, i) => <li key={r.at + i} className="py-2">
        <b>Từ {r.month.slice(0, 7)}</b> · {r.dueDay ? 'Hạn ngày ' + r.dueDay : 'Chưa đặt ngày'}
        {fee !== 'invoice' && fee !== 'meter' && <> · {r.applicable == null ? 'Theo tòa' : r.applicable ? 'Bật' : 'Tắt'} · {r.suggestedAmount?.toLocaleString('vi-VN') ?? 'Theo giá gợi ý'}</>}
        <p className="break-words">{r.reason}</p>
        <small>{r.by || 'Người có quyền'} · {new Date(r.at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</small>
      </li>)}</ul>
    </details>}
  </div>;
}

function EffectiveRule({ month, current }: { month: string; current: ProfitReminderSetting }) {
  if (current.historyIncomplete && current.locked) return <p role="status">Tháng {month} đã chốt. Bản cũ chưa lưu đầy đủ căn cứ. Không thể xác nhận quy tắc tại thời điểm chốt.</p>;
  const { feeCategory, dueDay, basis } = current;
  const schedule = feeCategory === 'invoice' || feeCategory === 'meter';
  const day = dueDay && Math.min(dueDay, Number(monthEndOf(month).slice(-2)));
  const labels = { SUGGESTION: 'Gợi ý', PUBLISHED: 'Giá công bố', COMMITMENT: 'Cam kết tháng', CEILING: 'Trần điện nước' };
  const amount = basis === 'SUGGESTION' ? current.defaultAmount : current.amount;
  const restricted = (basis === 'COMMITMENT' || basis === 'CEILING') && !current.canReadLimits;
  return <div role="status" className="space-y-1 rounded-md bg-muted p-3">
    <p>{current.locked ? <><strong>Căn cứ khi chốt tháng {month}</strong> · Chọn kỳ khác để thay đổi.</>
      : <strong>Đang áp dụng cho tháng {month}</strong>}</p>
    {current.historyIncomplete && <p>Chưa lưu đầy đủ lịch sử trước kỳ này. Hãy kiểm tra lại mức và phạm vi của tòa.</p>}
    <p>{day ? 'Hạn ' + formatISODateVN(month + '-' + String(day).padStart(2, '0')) : 'Chưa đặt lịch nhắc'}
      {!schedule && <> · Nhắc thiếu phiếu {current.notApplicable ? 'tắt' : 'bật'} · {
        !basis || basis === 'UNVERIFIED' || restricted ? 'Chưa xác minh được mức đối chiếu' :
          amount != null && amount > 0 ? labels[basis] + ' ' + amount.toLocaleString('vi-VN') + ' đ' : 'Chưa có mức đối chiếu'
      }</>}</p>
    {!schedule && basis === 'COMMITMENT' && !restricted && (current.publishedAmount || current.defaultAmount) ?
      <p>{current.publishedAmount ? 'Giá công bố' : 'Gợi ý kiểm tra thiếu'} {(
        current.publishedAmount ?? current.defaultAmount)?.toLocaleString('vi-VN')} đ</p> : null}
  </div>;
}

function RuleForm({ orgId, buildingId, month, current, reload, refreshing }: Scope & {
  current: ProfitReminderSetting; reload: () => unknown; refreshing: boolean;
}) {
  const save = useSaveAlertRule(orgId, buildingId, month);
  const isSchedule = current.feeCategory === 'invoice' || current.feeCategory === 'meter';
  const [day, setDay] = useState(String(current.dueDay ?? ''));
  const [amount, setAmount] = useState(String(current.suggestedAmount ?? ''));
  const [active, setActive] = useState(current.applicable == null ? 'inherit' : current.applicable ? 'yes' : 'no');
  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState('');
  const [conflict, setConflict] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending || conflict || !reason.trim()) return;
    if (day && (!/^\d{1,2}$/.test(day) || +day < 1 || +day > 31)) return setFailure('Ngày cần từ 1 đến 31.');
    if (amount && (!/^\d{1,15}$/.test(amount) || +amount <= 0)) return setFailure('Giá cần là số đồng nguyên dương.');
    setFailure('');
    try {
      await save.mutateAsync({
        feeCategory: current.feeCategory, dueDay: day ? Number(day) : null, ruleId: current.ruleId,
        suggestedAmount: isSchedule || !amount ? null : Number(amount),
        applicable: isSchedule || active === 'inherit' ? null : active === 'yes', reason: reason.trim(),
      });
      toast.success('Đã lưu quy tắc cảnh báo từ tháng ' + month);
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error && error.code === 'PT409') {
        setConflict(true);
        return setFailure('Quy tắc vừa được người khác thay đổi. Tải lại để rà phiên bản mới trước khi sửa.');
      }
      setFailure(actionErrorMessage(error, 'Không lưu được quy tắc. Tải lại trước khi thử lại.'));
    }
  };
  return <form onSubmit={submit} className="space-y-3">
    <div className="grid gap-3 sm:grid-cols-3">
      <label>Hạn lập trong tháng
        <Input type="number" min={1} max={31} step={1} placeholder="Chưa đặt" value={day} onChange={e => setDay(e.target.value)} />
      </label>
      {!isSchedule && <>
        <label>Nhắc thiếu phiếu
          <select value={active} className="flex h-10 w-full rounded-md border bg-background px-3" onChange={e => setActive(e.target.value)}>
            <option value="inherit">Theo cài đặt tòa</option><option value="yes">Bật</option><option value="no">Tắt</option>
          </select>
        </label>
        <label>Mức gợi ý cho báo cáo (đ)
          <Input inputMode="numeric" value={amount} maxLength={15} placeholder="Theo giá gợi ý" onChange={e => setAmount(e.target.value)} />
        </label>
      </>}
    </div>
    <p className="text-xs text-muted-foreground">Qua ngày đã chọn mới nhắc. Tháng ngắn dùng ngày cuối tháng. Để trống thì rà khi hết tháng hoặc khi chốt. Khi chốt sớm vẫn rà đủ.
      {!isSchedule && ' Giá công bố, cam kết hoặc trần có hiệu lực được ưu tiên. Tắt nhắc thiếu vẫn rà phiếu đã phát sinh.'}</p>
    <label className="block">Lý do thay đổi<Input required value={reason} maxLength={300} onChange={e => setReason(e.target.value)} /></label>
    {failure && <p role="alert" className="text-destructive">{failure}</p>}
    {conflict && <Button type="button" variant="outline" disabled={refreshing} onClick={() => void reload()}>Tải lại quy tắc</Button>}
    <Button type="submit" disabled={save.isPending || conflict || !reason.trim()}>{save.isPending ? 'Đang lưu…' : 'Lưu từ tháng ' + month}</Button>
  </form>;
}
