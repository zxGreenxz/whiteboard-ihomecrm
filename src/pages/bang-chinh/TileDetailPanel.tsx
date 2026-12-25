import { useState } from 'react';
import { Check, ChevronRight, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { useMarkAsRead, type Notification } from '@/hooks/useNotifications';
import { dichThongBao, nhanHoThongBao } from '@/lib/notifications/notificationTarget';
import type { PermsLike } from '@/lib/permissionCheck';
import type { TileChange } from './changeTracker';
import { clockVN, formatCount, formatValue, fullMoney, shortMoney } from './format';
import { openablePath } from './framePlan';
import { MapLegend, RoomMap } from './TileForms';
import { TILE_CATALOG } from './tileCatalog';
import type { TileNotices } from './tileNotifications';
import type { TileReading } from './tileReadings';
import type { TileId, TileRow, TileToday } from './types';

const ROWS_FIRST = 30;
const TODAY_FIRST = 6;
const NOTICES_SHOWN = 12;

const dayVN = (iso: string) => new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date(iso));

function ChangeLog({ changes, fresh, perms, onOpenPath }: {
  changes: readonly TileChange[]; fresh: ReadonlySet<string>; perms: PermsLike; onOpenPath: (path: string) => void;
}) {
  if (!changes.length) return <p className="bc-empty">Chưa có thay đổi nào từ lúc bạn mở bảng.</p>;
  return (
    <ol className="bc-log">
      {changes.map((change) => {
        const path = openablePath(change.path, perms);
        return (<li key={change.key} data-fresh={!change.seen || fresh.has(change.key) || undefined}>
          <time dateTime={new Date(change.at).toISOString()}>{clockVN(change.at)}</time>
          <div>
            <p>{change.actor && <b>{change.actor}: </b>}{change.text}</p>
            {change.from !== change.to && (
              <small>{formatValue(change.kind, change.from, change.unit)} → {formatValue(change.kind, change.to, change.unit)}</small>
            )}
          </div>
          {path && (
            <button type="button" className="bc-mini" onClick={() => onOpenPath(path)} aria-label={`Mở ${change.text}`}>
              <ChevronRight aria-hidden="true" />
            </button>
          )}
        </li>);
      })}
    </ol>
  );
}

function NoticeList({ notices, perms, onOpenPath }: { notices: TileNotices; perms: PermsLike; onOpenPath: (path: string) => void }) {
  const markRead = useMarkAsRead();
  const [all, setAll] = useState(false);
  if (!notices.list.length) return <p className="bc-empty">Không có thông báo nào thuộc ô này.</p>;
  const sorted = [...notices.list].sort((a, b) => Number(a.status === 'READ') - Number(b.status === 'READ'));
  const shown = all ? sorted : sorted.slice(0, NOTICES_SHOWN);
  const open = (notice: Notification) => {
    if (notice.status !== 'READ') markRead.mutate(notice.id);
    const path = dichThongBao(notice, perms);
    if (path) onOpenPath(path);
    else toast.info('Thông báo này không gắn với trang nào.');
  };
  return (
    <>
      <ul className="bc-notices">
        {shown.map((notice) => (
          <li key={notice.id} data-fresh={notice.status !== 'READ' || undefined}>
            <button type="button" onClick={() => open(notice)}>
              <b>{notice.subject?.trim() || nhanHoThongBao(notice) || 'Thông báo'}</b>
              <span>{notice.content}</span>
              <time dateTime={notice.created_at}>{dayVN(notice.created_at)}</time>
            </button>
            {notice.status !== 'READ' && (
              <button type="button" className="bc-mini" aria-label="Đánh dấu đã đọc" title="Đánh dấu đã đọc" onClick={() => markRead.mutate(notice.id)}>
                <Check aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {sorted.length > shown.length && (
        <button type="button" className="bc-more" onClick={() => setAll(true)}>Xem thêm {formatCount(sorted.length - shown.length)} thông báo</button>
      )}
    </>
  );
}

function RowButtons({ rows, limit, onOpen }: { rows: readonly TileRow[]; limit: number; onOpen: (row: TileRow) => void }) {
  return (
    <ul className="bc-details">
      {rows.slice(0, limit).map((row) => (
        <li key={row.id}>
          <button type="button" onClick={() => onOpen(row)}>
            <span className="bc-row-name"><b>{row.label}</b>{row.detail && <small>{row.detail}</small>}</span>
            <span className="bc-row-figure" data-late={row.late || undefined}>
              {row.amount !== undefined && <b>{fullMoney(row.amount)}</b>}
              {row.hint && <small>{row.hint}</small>}
            </span>
            <ChevronRight aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function TodaySection({ today, onOpen }: { today: TileToday; onOpen: (row: TileRow) => void }) {
  const [all, setAll] = useState(false);
  return (
    <section>
      <h3>Hôm nay</h3>
      <p className="bc-panel-today">
        <strong>{formatValue(today.kind, today.value)}</strong> {today.what}
        {today.yesterday !== undefined && <small>Hôm qua {formatValue(today.kind, today.yesterday)}</small>}
      </p>
      {today.rows.length > 0 && <RowButtons rows={today.rows} limit={all ? today.rows.length : TODAY_FIRST} onOpen={onOpen} />}
      {today.rows.length > TODAY_FIRST && !all && (
        <button type="button" className="bc-more" onClick={() => setAll(true)}>Xem thêm {formatCount(today.rows.length - TODAY_FIRST)} dòng</button>
      )}
    </section>
  );
}

export interface TileDetailPanelProps {
  tileId: TileId;
  reading: TileReading;
  changes: readonly TileChange[];
  /** Những tin chưa xem lúc mở khung, để vẫn thấy dòng nào mới sau khi đã tính là đã xem. */
  fresh: ReadonlySet<string>;
  notices: TileNotices;
  perms: PermsLike;
  pageTitle: string;
  onOpenPage: () => void;
  onOpenPath: (path: string) => void;
  onClose: () => void;
}

export function TileDetailPanel({
  tileId, reading, changes, fresh, notices, perms, pageTitle, onOpenPage, onOpenPath, onClose,
}: TileDetailPanelProps) {
  const spec = TILE_CATALOG[tileId];
  const { model } = reading;
  const [limit, setLimit] = useState(ROWS_FIRST);
  const rows = model?.rows ?? [];
  const beyond = Math.max(0, (model?.rowsTotal ?? rows.length) - rows.length);
  const groups = model?.groups ?? [];
  const groupsBy = model?.groupsBy;
  const openRow = (row: TileRow) => {
    const path = openablePath(row.path, perms);
    if (path) onOpenPath(path);
    else onOpenPage();
  };
  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent className="bc-panel" side="right">
        <div className="bc-panel-top">
          <SheetTitle className="bc-panel-title">{spec.title}</SheetTitle>
          {model && <p className="bc-panel-figure">{formatValue(model.kind, model.value, model.unit)}</p>}
          <SheetDescription className="bc-panel-meaning">{spec.meaning}</SheetDescription>
          <button type="button" className="bc-primary" onClick={onOpenPage}>
            <ExternalLink aria-hidden="true" /> Mở trang {pageTitle}
          </button>
        </div>

        {model?.today && <TodaySection today={model.today} onOpen={openRow} />}

        <section>
          <h3>Vừa thay đổi</h3>
          <ChangeLog changes={changes} fresh={fresh} perms={perms} onOpenPath={onOpenPath} />
        </section>

        <section>
          <h3>Thông báo{notices.unread > 0 && <span className="bc-pill">{notices.unread}</span>}</h3>
          <NoticeList notices={notices} perms={perms} onOpenPath={onOpenPath} />
        </section>

        {model ? (
          <>
            <section>
              <h3>Chỉ số</h3>
              <dl className="bc-facts">
                {model.facts.map((fact) => <div key={fact.label}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}
              </dl>
            </section>

            {(model.map?.length ?? 0) > 0 && (
              <section className="bc-panel-map">
                <h3>Sơ đồ phòng</h3>
                <RoomMap map={model.map ?? []} />
                <MapLegend map={model.map ?? []} />
              </section>
            )}

            {rows.length > 0 && (
              <section>
                <h3>Danh sách <small>{formatCount(model.rowsTotal ?? rows.length)}</small></h3>
                <RowButtons rows={rows} limit={limit} onOpen={openRow} />
                {rows.length > limit && (
                  <button type="button" className="bc-more" onClick={() => setLimit(rows.length)}>
                    Xem thêm {formatCount(rows.length - limit)} dòng
                  </button>
                )}
                {rows.length <= limit && beyond > 0 && (
                  <p className="bc-empty">Còn {formatCount(beyond)} dòng nữa, mở trang {pageTitle} để xem hết.</p>
                )}
              </section>
            )}

            {(model.meters?.length ?? 0) > 0 && (
              <section>
                <h3>Theo loại phí</h3>
                <table className="bc-table">
                  <thead><tr><th scope="col">Loại phí</th><th scope="col">Đã trả</th><th scope="col">Còn phải trả</th></tr></thead>
                  <tbody>
                    {model.meters?.map((meter) => (
                      <tr key={meter.id}><th scope="row">{meter.label}</th><td>{meter.done}/{meter.total}</td><td>{shortMoney(meter.due)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}

            {groups.length > 1 && (
              <section>
                <h3>Theo {groupsBy ? groupsBy.toLocaleLowerCase('vi') : 'toà nhà'}</h3>
                <table className="bc-table">
                  <thead><tr><th scope="col">{groupsBy ?? 'Toà'}</th><th scope="col">{model.groupsKind === 'money' ? 'Số tiền' : 'Số lượng'}</th></tr></thead>
                  <tbody>
                    {groups.map((group) => (
                      <tr key={group.id}><th scope="row">{group.label}</th><td>{model.groupsKind === 'money' ? fullMoney(group.value) : formatCount(group.value)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}
          </>
        ) : (
          <p className="bc-empty">{reading.error ?? 'Số liệu đang được tải.'}</p>
        )}
      </SheetContent>
    </Sheet>
  );
}
