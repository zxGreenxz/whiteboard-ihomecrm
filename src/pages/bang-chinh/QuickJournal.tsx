import { useState } from 'react';
import { Check, ChevronRight } from 'lucide-react';
import { formatCount, formatValue, fullMoney } from './format';
import { momentOf, type JournalEntry, type OpenRequest } from './quickView';
import type { TileRow, TileToday } from './types';

const ENTRIES_FIRST = 20;

export function Moment({ at, today }: { at: number; today: string }) {
  const { day, clock } = momentOf(at, today);
  return <time dateTime={new Date(at).toISOString()}>{day && <>{day}<br /></>}{clock}</time>;
}

function Entry({ entry, today, onOpen, onRead }: {
  entry: JournalEntry; today: string; onOpen: (entry: JournalEntry) => void; onRead: (id: string) => void;
}) {
  const { noticeId } = entry;
  const said = (
    <>
      <Moment at={entry.at} today={today} />
      <span>
        <span>{entry.who && <b>{entry.who}: </b>}{entry.text}</span>
        {entry.note && <small>{entry.note}</small>}
      </span>
    </>
  );
  return (
    <li data-fresh={entry.fresh || undefined}>
      {entry.path
        ? <button type="button" className="bc-q-entry" onClick={() => onOpen(entry)}>{said}<ChevronRight aria-hidden="true" /></button>
        : <div className="bc-q-entry">{said}</div>}
      {noticeId && entry.fresh && (
        <button type="button" className="bc-q-read" aria-label={`Đánh dấu đã đọc: ${entry.text}`} title="Đánh dấu đã đọc" onClick={() => onRead(noticeId)}>
          <Check aria-hidden="true" />
        </button>
      )}
    </li>
  );
}

/** Việc của hôm nay, rồi mọi thay đổi và thông báo của ô, mới nhất trước. */
export function QuickJournal({ entries, todayPart, today, onOpenRow, onOpen, onRead }: {
  entries: readonly JournalEntry[];
  /** Từng dòng đứng sau con số «Hôm nay». */
  todayPart: TileToday | undefined;
  today: string;
  onOpenRow: (row: TileRow) => void;
  onOpen: (request: OpenRequest) => void;
  onRead: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  const rows = todayPart?.rows ?? [];
  const shown = all ? entries : entries.slice(0, ENTRIES_FIRST);
  const open = (entry: JournalEntry) => {
    if (entry.noticeId && entry.fresh) onRead(entry.noticeId);
    if (entry.path) onOpen({ path: entry.path });
  };
  return (
    <div className="bc-q-body">
      {todayPart && rows.length > 0 && (
        <section className="bc-q-today-rows" aria-label="Hôm nay">
          <h3>Hôm nay: {formatValue(todayPart.kind, todayPart.value)} {todayPart.what}</h3>
          <ul className="bc-q-rows">
            {rows.map((row) => (
              <li key={row.id}>
                <button type="button" className="bc-q-row" onClick={() => onOpenRow(row)}>
                  <span><b>{row.label}</b>{row.detail && <small>{row.detail}</small>}</span>
                  <span>{row.amount !== undefined ? <b>{fullMoney(row.amount)}</b> : row.hint && <small>{row.hint}</small>}</span>
                  <ChevronRight aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {shown.length > 0 && (
        <ol className="bc-q-journal" aria-label="Thay đổi và thông báo">
          {shown.map((entry) => <Entry key={entry.key} entry={entry} today={today} onOpen={open} onRead={onRead} />)}
        </ol>
      )}
      {entries.length > shown.length && (
        <button type="button" className="bc-more" onClick={() => setAll(true)}>Xem thêm {formatCount(entries.length - shown.length)} dòng</button>
      )}
      {entries.length === 0 && rows.length === 0 && <p className="bc-empty">Chưa có thay đổi hay thông báo nào của ô này.</p>}
    </div>
  );
}
