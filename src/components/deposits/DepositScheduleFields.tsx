import { useEffect, useState } from 'react';
import { DateInput } from '@/components/ui/date-input';
import type { useDepositPassNotice } from '@/hooks/useDepositPassNotice';
import { CalendarCheck } from 'lucide-react';

export type DepositSchedule = {
  holdUntil: string;
  moveIn: string;
  topup: string;
};

export const emptyDepositSchedule: DepositSchedule = { holdUntil: '', moveIn: '', topup: '' };

export function addDepositDays(date: string, days: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const result = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(result.getTime())) return '';
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

export function DepositScheduleFields({ value, voucherDate, onChange, disabled = false, targetHold, destinationChanged, pass }: {
  pass?: ReturnType<typeof useDepositPassNotice>;
  destinationChanged?: boolean;
  targetHold?: {id:string; payer?:string|null} | null;
  value: DepositSchedule;
  voucherDate: string;
  onChange: (value: DepositSchedule) => void;
  disabled?: boolean;
}) {
  const [moveInEdited, setMoveInEdited] = useState(Boolean(value.moveIn && value.moveIn !== value.holdUntil));
  useEffect(()=>{
    if(value.moveIn && value.moveIn!==value.holdUntil)setMoveInEdited(true);
  },[value.moveIn,value.holdUntil]);
  const [offset, setOffset] = useState<number | null>(null);
  useEffect(() => {
    if (offset === null || !voucherDate) return;
    const next = addDepositDays(voucherDate, offset);
    if (next && next !== value.topup) onChange({ ...value, topup: next });
  }, [offset, voucherDate, value, onChange]);

  const occupancy = pass?.occupancy;
  const fmt = (day: string) => day.split('-').reverse().join('/');
  return <fieldset disabled={disabled} className="grid min-w-0 gap-3">
    {destinationChanged && <p role="alert" className="text-sm text-destructive">Lượt giữ chỗ đã đổi. Mở lại phiếu để chọn đúng lượt thu.</p>}
    {!destinationChanged && targetHold !== undefined && <p className="text-sm" role="status">{targetHold
      ? `Phiếu này bổ sung vào lượt đang giữ${targetHold.payer ? ' · '+targetHold.payer : ''}.`
      : 'Phiếu này mở lượt giữ chỗ mới. Các phiếu cũ chưa xác định lượt được đối chiếu riêng.'}</p>}
    {pass && occupancy && !targetHold && !destinationChanged && (
      occupancy.expected_move_out_date
        ? <p className="text-sm">Khách đang thuê đã báo trả ngày <b>{fmt(occupancy.expected_move_out_date)}</b>. Khách mới có thể vào từ ngày này.</p>
        : occupancy.listing_id && occupancy.listing_updated_at && occupancy.can_confirm
          ? <section aria-label="Xác nhận chuyển đi khi nhận cọc" className="grid gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
            <div className="flex items-center gap-2 font-semibold"><CalendarCheck className="h-4 w-4" />Phòng đang pass · Chưa báo trả</div>
            <p>{occupancy.avail_date && <>Ngày trống trên tin pass là <b>{fmt(occupancy.avail_date)}</b>. </>}Kiểm tra ngày khách cũ bàn giao trước khi nhận cọc.</p>
            <label className="grid max-w-xs gap-1 font-medium">Ngày dự kiến chuyển đi
              <DateInput aria-label="Ngày dự kiến chuyển đi" name="pass_move_out_on" value={pass.departure} onChange={pass.changeDate} />
            </label>
            <label className="flex items-start gap-2 font-medium">
              <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-primary" disabled={!pass.departure}
                checked={pass.confirmed} onChange={event => {
                  pass.confirm(event.target.checked);
                  if (event.target.checked && !value.moveIn) onChange({...value, moveIn: pass.departure});
                }} />
              Xác nhận khách cũ dự kiến chuyển đi{pass.departure && ' ngày ' + fmt(pass.departure)}
            </label>
            <p className="text-xs">Ngày chuyển đi chỉ được ghi khi lưu phiếu thành công. Hợp đồng cũ vẫn hiệu lực.</p>
          </section>
          : <p className="text-sm text-amber-800 dark:text-amber-300">{pass.error}</p>
    )}
    <div className="grid grid-cols-2 gap-2">
      <label className="grid gap-1 text-sm">Giữ chỗ đến
        <DateInput aria-label="Giữ chỗ đến" name="hold_until" value={value.holdUntil} onChange={holdUntil => onChange({
          ...value, holdUntil, moveIn: moveInEdited ? value.moveIn : holdUntil,
        })} />
      </label>
      <label className="grid gap-1 text-sm">Ngày dự kiến vào
        <DateInput aria-label="Ngày dự kiến vào" name="intended_move_in_on" value={value.moveIn} onChange={moveIn => {
          setMoveInEdited(true);
          onChange({ ...value, moveIn });
        }} />
      </label>
    </div>
    {pass && (pass.confirmed || occupancy?.expected_move_out_date) && pass.error &&
      <p role="alert" className="text-sm text-destructive">{pass.error}</p>}
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid w-36 gap-1 text-sm">Ngày bổ sung cọc
        <DateInput aria-label="Ngày bổ sung cọc" name="topup_due_date" value={value.topup} onChange={topup => {
          setOffset(null);
          onChange({ ...value, topup });
        }} />
      </label>
      <div className="flex flex-wrap gap-1" aria-label="Chọn nhanh từ ngày phiếu">
        {[3, 4, 5, 6, 7].map(days => <button key={days} type="button" disabled={!voucherDate || disabled}
          aria-label={'Sau ngày phiếu ' + days + ' ngày'} aria-pressed={offset === days}
          className="min-h-9 rounded border px-2 text-sm aria-pressed:bg-secondary"
          onClick={() => {
            setOffset(days);
            onChange({ ...value, topup: addDepositDays(voucherDate, days) });
          }}>{days}N</button>)}
      </div>
    </div>
    {value.holdUntil && value.topup > value.holdUntil && <p className="text-xs text-muted-foreground">
      Hạn bổ sung sau ngày giữ chỗ. Phòng vẫn được giữ đến khi quản lý xử lý.
    </p>}
  </fieldset>;
}
