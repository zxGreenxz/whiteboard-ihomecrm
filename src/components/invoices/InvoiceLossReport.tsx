import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useInvoiceLosses, type InvoiceLoss } from '@/hooks/useInvoiceLosses';
import { InvoiceLossControl, lossDate, lossLabel, lossMoney } from './InvoiceLoss';

type View = 'PENDING' | 'APPROVED' | 'history';
const views: [View, string][] = [['PENDING','Chờ duyệt'], ['APPROVED','Đã duyệt'], ['history','Từ chối / Hết hiệu lực']];
const selectStyle = 'min-w-0 max-w-full rounded-md border border-input bg-background p-2 text-sm';
const monthFormat = new Intl.DateTimeFormat('sv-SE', {year:'numeric', month:'2-digit', timeZone:'Asia/Ho_Chi_Minh'});

export function filterLosses(rows: InvoiceLoss[], view: View, building: string, room: string, manager: string, month: string) {
  return rows.filter(row =>
    (view === 'history' ? row.status === 'REJECTED' || row.status === 'STALE' : row.status === view) &&
    (!building || row.building_id === building) && (!room || row.room_id === room) &&
    (!manager || row.requested_by === manager) &&
    (!month || monthFormat.format(new Date(row.reviewed_at || row.requested_at)) === month));
}

export default function InvoiceLossReport({close}: {close: () => void}) {
  const query = useInvoiceLosses();
  const [tab, setTab] = useState<View>();
  const [building, setBuilding] = useState('');
  const [room, setRoom] = useState('');
  const [manager, setManager] = useState('');
  const [month, setMonth] = useState('');
  const all = query.data?.rows ?? [];
  const pending = all.filter(x => x.status === 'PENDING').length;
  const view = tab ?? (pending ? 'PENDING' : 'APPROVED');
  const rows = filterLosses(all, view, building, room, manager, month);
  const buildings = new Map(all.map(row => [row.building_id, row.building]));
  const rooms = new Map(all.filter(row => !building || row.building_id === building)
    .map(row => [row.room_id, row.building + ' · ' + row.room]));
  const managers = new Map(all.map(row => [row.requested_by, row.manager]));
  const options = (map: Map<string,string>) => Array.from(map, ([id,name]) => <option key={id} value={id}>{name}</option>);
  const dateLabel = view === 'PENDING' ? 'Tháng đề nghị' : view === 'APPROVED' ? 'Tháng duyệt' : 'Tháng xử lý';
  return <Dialog open onOpenChange={open => {if (!open) close();}}>
    <DialogContent className="max-h-[94dvh] w-[calc(100%-1rem)] max-w-4xl gap-3 overflow-y-auto rounded-xl p-4 sm:p-6">
      <DialogHeader className="pr-6 text-left">
        <DialogTitle>Công nợ không thu hồi được</DialogTitle>
        <DialogDescription>{query.data?.owner ? 'Đề nghị tại các tòa được quản lý' : 'Các đề nghị của bạn'} · Chỉ khoản đã duyệt được tính vào tổng nợ không thu hồi.</DialogDescription>
      </DialogHeader>
      {query.isError ? <div role="alert">Không tải được đề nghị. <Button variant="outline" onClick={() => void query.refetch()}>Thử lại</Button></div>
      : !query.data ? <p role="status">Đang tải đề nghị…</p> : <>
        <div className="flex flex-wrap items-center gap-1">
          {views.map(([key,label]) => <Button key={key} size="sm" variant={key === view ? 'default' : 'outline'}
            aria-pressed={key === view} onClick={() => {setTab(key); setMonth('');}}>
            {label}{key === 'PENDING' && pending > 0 ? ' (' + pending + ')' : ''}
          </Button>)}
          <Button variant="ghost" size="icon" aria-label="Tải lại đề nghị" disabled={query.isFetching} onClick={() => void query.refetch()}>
            <RefreshCw className="size-4"/>
          </Button>
        </div>
        <div className="grid min-w-0 grid-cols-2 items-end gap-2 md:grid-cols-4">
          <select value={building} onChange={e => {setBuilding(e.target.value); setRoom('');}} aria-label="Tòa" className={selectStyle}>
            <option value="">Tất cả tòa</option>{options(buildings)}
          </select>
          <select value={room} onChange={e => setRoom(e.target.value)} aria-label="Phòng" className={selectStyle}>
            <option value="">Tất cả phòng</option>{options(rooms)}
          </select>
          {query.data.owner && <select value={manager} onChange={e => setManager(e.target.value)} aria-label="Quản lý" className={selectStyle}>
            <option value="">Tất cả quản lý</option>{options(managers)}
          </select>}
          <label className="col-span-2 min-w-0 text-xs md:col-span-1">{dateLabel}<Input type="month" value={month} onChange={e => setMonth(e.target.value)} /></label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted px-3 py-2" aria-live="polite">
          <span>{rows.length} đề nghị</span>
          {view !== 'history' && <span className="font-semibold">{view === 'APPROVED' ? 'Không thu hồi được' : 'Chờ duyệt'} · {lossMoney(rows.reduce((s,x) => s+x.amount,0))}</span>}
        </div>
        {!rows.length && <p className="py-5 text-center text-sm text-muted-foreground">Không có đề nghị phù hợp.</p>}
        {rows.map(row => <article key={row.id} className="min-w-0 space-y-2 border-b pb-3 text-sm [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div><b>{row.building} · Phòng {row.room}</b> · <a href={'/invoices/' + row.invoice_id} target="_blank" rel="noopener noreferrer" className="text-primary underline">{row.number}</a> · Kỳ {row.month}</div>
            <strong className="text-base tabular-nums">{lossMoney(row.amount)}</strong>
          </div>
          <p>{row.manager} đề nghị ngày {lossDate(row.requested_at)} · Đã thu {lossMoney(row.paid)}</p>
          <p className="whitespace-pre-wrap"><b>Lý do</b> · {row.reason}</p>
          <p className="whitespace-pre-wrap"><b>Bằng chứng</b> · {row.evidence}</p>
          {row.status === 'PENDING'
            ? <InvoiceLossControl owner={query.data.owner} canRequest={false} target={{row, invoiceId: row.invoice_id, number: row.number, amount:row.amount}} />
            : <p className="font-medium">{lossLabel[row.status]}{row.reviewer && ' · ' + row.reviewer}
              {row.reviewed_at && ' · ' + lossDate(row.reviewed_at)}{row.note && ' · ' + row.note}</p>}
        </article>)}
      </>}
    </DialogContent>
  </Dialog>;
}
