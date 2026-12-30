import type { ReactNode } from 'react';
import { useProfitIncomeReview } from '@/hooks/useProfitIncomeReview';
import type { useProfitReminderSettings } from '@/hooks/useProfitReminderSettings';
import { buildRoomReview, type RoomReviewItem } from '@/lib/profitRoomReview';
import { formatCurrency } from '@/lib/utils';
import { formatISODateVN, monthEndOf, vnTodayISO } from '@/lib/vnDate';
import type { useProfitReportActions } from '@/pages/reports/finance/useProfitReportActions';

type Launch = (action: () => void) => void;
interface RoomGroup {
  key: `room-${string}`;
  title: string;
  hint: string;
  tone: 'warn' | 'neutral' | 'info';
  render: (launch: Launch) => ReactNode;
}

export interface ProfitRoomPanel {
  loading: boolean;
  groups: RoomGroup[];
}

interface Props {
  organizationId: string;
  period: string;
  buildings: readonly { id: string; name: string }[];
  actions: Pick<ReturnType<typeof useProfitReportActions>, 'closeActions' | 'openPayments'>;
  schedule: Pick<ReturnType<typeof useProfitReminderSettings>, 'data' | 'isLoading' | 'isError'> & { refetch?: () => unknown };
  invoicedIncomeRooms?: ReadonlySet<string>;
  children?: (panel: ProfitRoomPanel) => ReactNode;
}

/** Theo toà và tháng của báo cáo, không thu hẹp theo ô tìm kiếm từng cột. */
export default function ProfitRoomReview({ organizationId, period, buildings, actions, schedule, invoicedIncomeRooms, children }: Props) {
  const review = useProfitIncomeReview({ organizationId, period, buildingIds: buildings.map(b => b.id),
    enabled: buildings.length > 0, preview: true });
  if (review.isLoading || schedule.isLoading) {
    if (children) return children({ loading: true, groups: [] });
    return <p role="status" className="text-xs text-muted-foreground">Đang rà hoá đơn, công nợ và phòng…</p>;
  }
  const today = vnTodayISO();
  const end = monthEndOf(period);
  const rows = review.roomSources && buildRoomReview(period, today, schedule.isError ? undefined : schedule.data,
    review.issues, review.roomSources, invoicedIncomeRooms);
  const names = new Map(buildings.map(b => [b.id, b.name]));
  const errors = [...review.errors];
  if (schedule.isError) errors.push('Chưa đọc được lịch lập hoá đơn và ghi chỉ số. Khi chốt vẫn kiểm đủ.');
  const groups: RoomGroup[] = [];
  const group = (key: RoomGroup['key'], title: string, list: RoomReviewItem[], hint: string, tone: RoomGroup['tone'] = 'warn') => {
    if (!list.length) return;
    groups.push({ key, title, hint, tone, render: launch => (
      <>
        <p className="border-t px-3 py-2 text-xs text-muted-foreground">{hint}</p>
        <ul className={children ? "divide-y border-t" : "max-h-[min(48vh,24rem)] divide-y overflow-y-auto border-t"}>
          {list.map(item => {
            const { onInvoice, onRoom } = actions.closeActions([item.buildingId]);
            const label = [names.get(item.buildingId), item.roomName && `Phòng ${item.roomName}`, item.number]
              .filter(Boolean).join(' · ');
            const { invoiceId, roomId } = item;
            return (
              <li key={item.key} className="break-words px-3 py-2 text-xs leading-5">
                <strong>{label}</strong>
                <p>{item.label}{item.amount !== undefined && <b> · Còn {formatCurrency(item.amount)}</b>}
                  {item.overdue && <span className="font-semibold text-red-700"> · Quá hạn</span>}</p>
                <p className="text-muted-foreground">{item.detail}</p>
                <div className="flex flex-wrap gap-x-3 font-semibold text-teal-800">
                  {invoiceId && onInvoice && <>
                    <button type="button" className="py-1 underline" onClick={() => launch(() => onInvoice(invoiceId))}>Xem hoá đơn</button>
                    {key !== 'room-draft' && <button type="button" className="py-1 underline" onClick={() => launch(() => actions.openPayments(invoiceId, item.buildingId))}>Các lần thu</button>}
                  </>}
                  {roomId && onRoom && <button type="button" className="py-1 underline"
                    onClick={() => launch(() => onRoom(roomId, item.roomName || '—'))}>Xem hợp đồng</button>}
                </div>
              </li>
            );
          })}
        </ul>
      </>
    ) });
  };
  const error = errors.length > 0 && (
    <div role="alert" className="basis-full rounded-md border border-amber-300 bg-amber-50 p-2 text-xs">
      <b>Chưa kiểm đủ. </b>{errors.join(' ')}{' '}
      <button type="button" className="font-semibold underline" onClick={() => {
        review.refresh();
        if (schedule.isError) void schedule.refetch?.();
      }}>Tải lại dữ liệu</button>
    </div>
  );
  if (error && children) groups.push({ key: 'room-error', title: 'Chưa kiểm đủ phòng và hoá đơn',
    hint: 'Xem nguồn dữ liệu cần tải lại', tone: 'warn', render: () => error });
  if (rows) {
    group('room-missing', `Thiếu hoá đơn · ${rows.missing.length} phòng`, rows.missing,
      'Đã đến kỳ tính tiền nhưng chưa thấy hoá đơn tháng. Kiểm tra ngày tính tiền trong hợp đồng và kỳ hoá đơn.');
    group('room-debt', [`Còn phải thu${rows.debtComplete ? '' : ' trong phần đã kiểm'}`, `${rows.debt.length} hoá đơn`,
      rows.debtRooms != null && `${rows.debtRooms} phòng`, formatCurrency(rows.outstanding),
      rows.overdue > 0 && `${rows.overdue} quá hạn`].filter(Boolean).join(' · '), rows.debt,
      'Dư nợ theo kỳ gốc sau khi đối chiếu nợ chuyển kỳ có liên kết. Phần còn nợ không cộng vào lợi nhuận.');
    group('room-draft', `Nháp hoặc chờ duyệt · ${rows.drafts.length} hoá đơn`, rows.drafts,
      'Đã lập hoá đơn. Kiểm tra và hoàn tất duyệt trước khi thu tiền.');
    group('room-adjustment', `Điều chỉnh chờ rà · ${rows.adjustment.length} hoá đơn`, rows.adjustment,
      'Kiểm tra bản sửa. Nếu còn nợ, số tiền chỉ tính ở mục Còn phải thu.');
    group('room-handover', `Trả phòng cần rà · ${rows.handover.length} hợp đồng`, rows.handover,
      'Mở Hợp đồng để kiểm tra biên bản hoặc hồ sơ Chờ quyết toán.');
    group('room-meter', `Thiếu chỉ số · ${rows.meter.length} công tơ`, rows.meter, 'Đã qua hạn ghi hoặc hết tháng. Kiểm tra kỳ chỉ số.');
    group('room-waiting', `Theo dõi lịch · ${rows.waiting.length} mục`, rows.waiting,
      'Chưa tính vào cảnh báo thiếu. Khi chốt vẫn rà đủ. Ngày lập hoá đơn khác hạn khách trả tiền.', 'neutral');
    group('room-vacant', `Vận hành · Trống cuối kỳ · ${rows.vacant.length} phòng`, rows.vacant,
      `Theo hợp đồng đến cuối kỳ ${formatISODateVN(end)}. Phòng có thể đã thu thanh lý trong tháng. Không tự tính thất thu.`, 'info');
    group('room-future', `Vận hành · Chưa đến kỳ tính tiền · ${rows.futureBilling.length} hợp đồng`, rows.futureBilling,
      'Đã có hợp đồng ở cuối kỳ, bắt đầu tính tiền từ kỳ sau.', 'info');
  }
  if (children) return children({ loading: false, groups });
  if (!groups.length && !error) return null;
  return (
    <section aria-label="Hoá đơn, công nợ và vận hành" className="my-2 flex min-w-0 flex-wrap items-start gap-2">
      {error}
      {groups.map(({ key, title, tone, render }) => {
        const color = tone === 'warn' ? 'text-amber-900 bg-amber-50' :
          tone === 'neutral' ? 'text-slate-700 bg-slate-50' : 'text-teal-900 bg-teal-50';
        return (
          <details key={key} className="min-w-0 flex-1 basis-full overflow-hidden rounded-lg border bg-background sm:basis-60">
            <summary className={`cursor-pointer break-words px-3 py-2 text-sm font-semibold ${color}`}>{title}</summary>
            {render(action => action())}
          </details>
        );
      })}
    </section>
  );
}
