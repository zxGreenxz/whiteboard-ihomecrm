import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, CircleAlert, ExternalLink, Search, X } from 'lucide-react';
import { SkeletonBar, SlowNotice, useSlowFlag } from '@/components/loading/LoadingState';
import { useMarkAsRead } from '@/hooks/useNotifications';
import { canUse, type PermsLike } from '@/lib/permissionCheck';
import type { TileChange } from './changeTracker';
import { formatCount, formatValue, fullMoney, moneyParts, monthTitle } from './format';
import { openablePath } from './framePlan';
import { QuickFigure } from './QuickFigure';
import { Moment, QuickJournal } from './QuickJournal';
import { QuickList, QuickNumbers } from './QuickList';
import { journalOf, type OpenRequest } from './quickView';
import { MapLegend, RoomMap } from './TileForms';
import { TILE_CATALOG } from './tileCatalog';
import type { TileNotices } from './tileNotifications';
import type { TileReading } from './tileReadings';
import type { TileId, TileModel, TileRow } from './types';

type Part = 'danh-sach' | 'so-do' | 'nhat-ky' | 'so-lieu';
/** Tới ô này bằng nút nào của ngăn: tiêu điểm ở lại đúng nút đó để bấm tiếp. */
export type StepSide = 'truoc' | 'sau';

/** Danh sách dài hơn mức này thì mới cần ô tìm. */
const SEARCH_FROM = 12;

function Head({ tileId, before, after, onGo, onClose }: Pick<TileDetailPanelProps, 'tileId' | 'before' | 'after' | 'onGo' | 'onClose'>) {
  const spec = TILE_CATALOG[tileId];
  const step = (side: StepSide, to: TileId) => {
    const label = `${side === 'truoc' ? 'Ô trước' : 'Ô sau'}: ${TILE_CATALOG[to].title}`;
    return (
      <button type="button" data-step={side} aria-label={label} title={label} onClick={() => onGo(to, side)}>
        {side === 'truoc' ? <ChevronLeft aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
      </button>
    );
  };
  return (
    <header className="bc-q-head">
      <h2 id="bc-ngan-ten">{spec.marker && <i className="bc-cell" data-state={spec.marker} aria-hidden="true" />}{spec.title}</h2>
      {before !== tileId && <>{step('truoc', before)}{step('sau', after)}</>}
      <button type="button" className="bc-q-close" aria-label="Đóng xem nhanh" title="Đóng" onClick={onClose}><X aria-hidden="true" /></button>
    </header>
  );
}

function Figures({ tileId, model, todayPending, onToday }: { tileId: TileId; model: TileModel; todayPending: boolean; onToday: () => void }) {
  const { text, unit } = model.kind === 'money' ? moneyParts(model.value) : { text: formatCount(model.value), unit: '' };
  const { today } = model;
  const told = today && (
    <>
      <span>Hôm nay</span>
      <strong>{formatValue(today.kind, today.value)}</strong>
      <span>{today.what}{today.yesterday ? `, hôm qua ${formatValue(today.kind, today.yesterday)}` : ''}</span>
    </>
  );
  return (
    <div className="bc-q-figures">
      <div>
        {model.unpaid ? <>
          <p className="bc-q-note">{monthTitle(model.unpaid.month)} · {text} phòng · {formatCount(model.unpaid.invoices.length)} hoá đơn</p>
          <p className="bc-debt-total">{fullMoney(model.side?.value ?? 0)} <span>còn nợ</span></p>
          <p className="bc-q-note">{TILE_CATALOG[tileId].meaning}</p>
        </> : <>
          <p className="bc-q-big"><strong>{text}</strong><span>{[unit, model.landlord?.companyLabel ?? TILE_CATALOG[tileId].now].filter(Boolean).join(' ')}</span></p>
          <p className="bc-q-note">{model.note}</p>
        </>}
      </div>
      {/* Có gì trong ngày thì bấm vào xem được là những dòng nào. */}
      {told ? today.rows.length > 0
        ? <button type="button" className="bc-q-today" onClick={onToday} title="Xem từng dòng của hôm nay">{told}</button>
        : <div className="bc-q-today">{told}</div>
        : todayPending ? <div className="bc-q-today"><SkeletonBar className="ld-appear h-6 w-28" /></div>
          : model.idle && <div className="bc-q-today"><span>{model.idle}</span></div>}
    </div>
  );
}

function Loading({ reading, title }: { reading: TileReading; title: string }) {
  const slow = useSlowFlag(!reading.error);
  if (reading.error) {
    return (
      <div className="bc-q-body bc-error" role="alert">
        <p>{reading.error}</p>
        <button type="button" onClick={reading.retry}>Tải lại</button>
      </div>
    );
  }
  return (
    <div className="bc-q-body bc-loading ld-appear" role="status" aria-label={`Đang tải ${title}`}>
      <SkeletonBar className="h-11 w-32" /><SkeletonBar className="h-4 w-48" />
      <SkeletonBar className="h-14 w-full" /><SkeletonBar className="h-14 w-full" /><SkeletonBar className="h-14 w-full" />
      {slow && <SlowNotice onRetry={reading.retry} />}
    </div>
  );
}

export interface TileDetailPanelProps {
  tileId: TileId;
  reading: TileReading;
  changes: readonly TileChange[];
  notices: TileNotices;
  perms: PermsLike;
  today: string;
  /** Trang chính mở ra từ ô này. */
  page: string;
  pageTitle: string;
  before: TileId;
  after: TileId;
  from: StepSide | undefined;
  /** Đang có khung nổi che ngăn: phím Esc là của khung đó. */
  covered: boolean;
  onOpen: (request?: OpenRequest) => void;
  onGo: (id: TileId, from: StepSide) => void;
  onSeen: () => void;
  onClose: () => void;
}

/** Ngăn xem nhanh của một ô, nằm cạnh bảng: xem, lọc rồi vào thẳng việc của từng dòng mà bảng vẫn thấy được. */
export function TileDetailPanel({
  tileId, reading, changes, notices, perms, today, page, pageTitle, before, after, from, covered, onOpen, onGo, onSeen, onClose,
}: TileDetailPanelProps) {
  const spec = TILE_CATALOG[tileId];
  const { model } = reading;
  const markRead = useMarkAsRead();
  const [part, setPart] = useState<Part>('danh-sach');
  const [fee, setFee] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    const target = from && panel.current?.querySelector<HTMLElement>(`[data-step="${from}"]`);
    (target || panel.current)?.focus({ preventScroll: true });
  }, [from]);
  useEffect(() => {
    if (covered) return;
    // Hộp chọn đang mở nhận Esc trước và báo là đã xử lý; chỉ khi không ai dùng thì Esc mới đóng ngăn.
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) onClose(); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [covered, onClose]);

  const entries = useMemo(() => journalOf(changes, notices, perms), [changes, notices, perms]);
  const fresh = entries.filter((entry) => entry.fresh);
  const newest = fresh[0];
  // Nút vừa bấm sẽ biến mất cùng tin: tiêu điểm về đầu ngăn để người dùng bàn phím không bị rơi ra ngoài.
  const read = (ids: string | readonly string[]) => {
    if (ids.length) markRead.mutate(ids);
    panel.current?.focus({ preventScroll: true });
  };
  const seeAll = () => {
    onSeen();
    read(fresh.flatMap((entry) => entry.noticeId ?? []));
  };
  const openRow = (row: TileRow) => {
    const path = model?.unpaid && !canUse(perms, 'invoices', 'view', row.buildingId) ? null : openablePath(row.path, perms);
    onOpen(path ? { path } : undefined);
  };

  const rowCount = model ? model.unpaid?.invoices.length ?? model.rowsTotal ?? model.rows.length : 0;
  const listed = model ? model.unpaid?.invoices.length ?? model.rows.length + (model.soon?.length ?? 0) : 0;
  const parts: { id: Part; label: string; count?: number }[] = [
    { id: 'danh-sach', label: model?.unpaid ? 'Hoá đơn' : 'Danh sách', count: rowCount },
    ...(tileId === 'phong-trong' && model?.map?.length ? [{ id: 'so-do' as const, label: 'Sơ đồ' }] : []),
    { id: 'nhat-ky', label: 'Nhật ký', count: entries.length + (model?.today?.rows.length ?? 0) },
    { id: 'so-lieu', label: 'Số liệu' },
  ];
  const content = (shown: TileModel) => {
    switch (part) {
      case 'danh-sach':
        return (
          <QuickList
            tileId={tileId} model={shown} today={today} perms={perms} page={page} pageTitle={pageTitle} fee={fee} searching={searching} onOpen={onOpen}
          />
        );
      case 'so-do':
        return <div className="bc-q-body bc-q-map"><MapLegend map={shown.map ?? []} /><RoomMap map={shown.map ?? []} /></div>;
      case 'nhat-ky':
        return (
          <QuickJournal
            entries={entries} todayPart={shown.today} today={today} onOpenRow={openRow} onOpen={onOpen} onRead={read}
          />
        );
      case 'so-lieu':
        return <QuickNumbers tileId={tileId} model={shown} />;
    }
  };
  return (
    <section className="bc-quick" ref={panel} tabIndex={-1} aria-labelledby="bc-ngan-ten">
      <Head tileId={tileId} before={before} after={after} onGo={onGo} onClose={onClose} />
      <div className="bc-q-scroll">
        {model ? (
          <>
            <Figures tileId={tileId} model={model} todayPending={reading.todayPending} onToday={() => setPart('nhat-ky')} />
            {reading.stale && (
              <p className="bc-stale bc-q-stale"><CircleAlert aria-hidden="true" /> <span>Chưa cập nhật được, đang hiện số lần trước</span></p>
            )}
            <QuickFigure
              tileId={tileId} model={model} today={today} fee={fee} onFee={(id) => { setFee(id); setPart('danh-sach'); }}
            />
            {newest && (
              <div className="bc-q-news">
                <button type="button" onClick={() => setPart('nhat-ky')} title="Xem nhật ký">
                  <Moment at={newest.at} today={today} />
                  <span>
                    <span>{newest.who && <b>{newest.who}: </b>}{newest.text}</span>
                    {newest.noticeId && newest.note && <small>{newest.note}</small>}
                    {fresh.length > 1 && <small>và {formatCount(fresh.length - 1)} tin nữa</small>}
                  </span>
                </button>
                <button type="button" className="bc-q-seen" onClick={seeAll}>Đã xem</button>
              </div>
            )}
            <div className="bc-q-parts">
              <div role="group" aria-label="Phần của ngăn">
                {parts.map((item) => (
                  <button type="button" key={item.id} aria-pressed={part === item.id} onClick={() => setPart(item.id)}>
                    {item.label}{!!item.count && <span>{formatCount(item.count)}</span>}
                  </button>
                ))}
              </div>
              {part === 'danh-sach' && listed > SEARCH_FROM && (
                <button type="button" className="bc-q-find" aria-pressed={searching} onClick={() => setSearching(!searching)}>
                  <Search aria-hidden="true" /> Tìm
                </button>
              )}
            </div>
            {content(model)}
          </>
        ) : <Loading reading={reading} title={spec.title} />}
      </div>
      <footer className="bc-q-foot">
        <button type="button" className="bc-primary" onClick={() => onOpen()}><ExternalLink aria-hidden="true" /> Mở trang {pageTitle}</button>
      </footer>
    </section>
  );
}
