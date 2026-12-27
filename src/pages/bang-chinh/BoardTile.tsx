import { useEffect, useRef, type CSSProperties } from 'react';
import { ChevronRight, CircleAlert, X } from 'lucide-react';
import { RefreshBar, SkeletonBar, SlowNotice, useSlowFlag } from '@/components/loading/LoadingState';
import { unseenSummary, type TileChange } from './changeTracker';
import { clockVN, formatCount, formatValue, moneyParts, movedText } from './format';
import { MapLegend, TileFormView } from './TileForms';
import { formBeside, SIZE_SPAN, TILE_CATALOG } from './tileCatalog';
import type { TileReading } from './tileReadings';
import { useRollingNumber } from './useRollingNumber';
import type { TileLayout, TileModel, TileToday, ValueKind } from './types';

/** Con số lớn. Khi đổi thì chạy từ số cũ tới số mới để mắt bắt được. */
function Figure({ kind, value, words }: { kind: ValueKind; value: number; words: string }) {
  const shown = useRollingNumber(value);
  const { text, unit } = kind === 'money' ? moneyParts(shown) : { text: formatCount(Math.round(shown)), unit: '' };
  return <p className="bc-figure" data-kind={kind}><strong>{text}</strong><span>{[unit, words].filter(Boolean).join(' ')}</span></p>;
}

/** Hôm qua chỉ đáng nhắc khi hôm qua có chuyện. */
const todayLine = ({ what, kind, yesterday }: TileToday): string =>
  yesterday ? `${what}, hôm qua ${formatValue(kind, yesterday)}` : what;

export interface BoardTileProps {
  tile: TileLayout;
  reading: TileReading;
  changes: readonly TileChange[];
  /** Thông báo chưa đọc thuộc về ô này. */
  unread: number;
  /** Tên trang mở ra khi bấm nửa dưới. */
  pageTitle: string;
  onOpen: () => void;
  onDetail: () => void;
  /** Có khi đang thêm bớt ô: ô chỉ để xem trước, không mở trang, và có nút X để ẩn. */
  onHide?: () => void;
  /** Ngăn xem nhanh đang mở đúng ô này. */
  open: boolean;
}

/** Nửa trên: hôm nay có gì. Có tin chưa xem thì cả nửa này đổi vàng và nói thẳng ai vừa làm gì. */
function TodayHalf({ model, reading, news, title, unseen, onDetail, preview, open }: {
  model: TileModel | null;
  reading: TileReading;
  news: ReturnType<typeof unseenSummary>;
  title: string;
  unseen: number;
  onDetail: () => void;
  preview: boolean;
  open: boolean;
}) {
  const today = model?.today;
  const spoken = [
    `Xem nhanh ${title}`,
    today ? `hôm nay ${formatValue(today.kind, today.value)} ${today.what}` : null,
    unseen ? `${formatCount(unseen)} tin chưa xem` : null,
  ].filter(Boolean).join(', ');
  return (
    <div className="bc-half bc-today">
      <button type="button" className="bc-hit" onClick={onDetail} disabled={preview} aria-label={spoken} aria-expanded={open} />
      {today ? <Figure kind={today.kind} value={today.value} words="hôm nay" />
        : reading.todayPending || !model ? !reading.error && <SkeletonBar className="ld-appear h-6 w-28" /> : null}
      {news ? (
        <p className="bc-news">
          <time dateTime={new Date(news.latest.at).toISOString()}>{clockVN(news.latest.at)}</time>{' '}
          {news.latest.actor && <b>{news.latest.actor}: </b>}{news.latest.text}
        </p>
      ) : model && <p className="bc-what">{today ? todayLine(today) : model.idle ?? 'Bấm để xem nhanh'}</p>}
      {!preview && (
        <span className="bc-look" aria-hidden="true">
          {unseen > 0 ? <span className="bc-pill">{unseen > 99 ? '99+' : unseen} tin</span> : <><span>Xem<span> nhanh</span></span><ChevronRight /></>}
        </span>
      )}
    </div>
  );
}

export function BoardTile({ tile, reading, changes, unread, pageTitle, onOpen, onDetail, onHide, open }: BoardTileProps) {
  const spec = TILE_CATALOG[tile.id];
  const { model } = reading;
  const words = model?.landlord?.companyLabel ?? spec.now;
  const preview = !!onHide;
  const news = unseenSummary(changes);
  const slow = useSlowFlag(!model && !reading.error);
  const span = SIZE_SPAN[tile.size];
  const titleId = `bc-ten-${tile.id}`;
  const moved = news && news.from !== news.to ? movedText(news.latest.kind, news.from, news.to) : null;
  const article = useRef<HTMLElement>(null);

  // Mỗi thay đổi mới lật lại đúng một lượt, kể cả khi ô đang vàng sẵn từ tin trước.
  const newest = news?.latest.key;
  useEffect(() => {
    const node = article.current;
    if (!node || !newest) return;
    node.classList.remove('bc-flip');
    void node.offsetWidth;
    node.classList.add('bc-flip');
  }, [newest]);

  // Mở ngăn thì bảng thu hẹp và các ô xếp lại: ô đang xem phải còn trong tầm mắt.
  useEffect(() => {
    if (!open) return;
    const show = () => article.current?.scrollIntoView?.({ block: 'nearest' });
    show();
    // Đầu bảng còn xếp lại thêm một nhịp sau khi bảng đã hẹp, đẩy ô lệch đi vài chục điểm ảnh.
    const timer = setTimeout(show, 200);
    return () => clearTimeout(timer);
  }, [open]);

  return (
    <article
      ref={article}
      className="bc-tile"
      data-tile={tile.id}
      data-tone={spec.tone}
      data-size={tile.size}
      data-form={tile.form}
      data-news={news ? '' : undefined}
      data-open={open ? '' : undefined}
      aria-labelledby={titleId}
      style={{ '--bc-w': span.cols, '--bc-h': span.rows } as CSSProperties}
    >
      {onHide && <button type="button" className="bc-x" onClick={onHide} aria-label={`Ẩn ô ${spec.title}`} title={`Ẩn ô ${spec.title}`}><X aria-hidden="true" /></button>}
      <div className="bc-box">
        <RefreshBar active={!!model && reading.refreshing && reading.stale} label={`Đang cập nhật ${spec.title}`} />
        <TodayHalf
          model={model} reading={reading} news={news} title={spec.title}
          unseen={(news?.count ?? 0) + unread} onDetail={onDetail} preview={preview} open={open}
        />
        <div className="bc-half bc-now" data-beside={formBeside(tile.form, tile.size) || undefined}>
          <button
            type="button" className="bc-hit" onClick={onOpen} disabled={preview} title={`Mở ${pageTitle}`}
            aria-label={`Mở ${pageTitle}${model ? `, ${formatValue(model.kind, model.value)} ${words}` : ''}`}
          />
          {model ? (
            <>
              <div className="bc-main">
                <Figure kind={model.kind} value={model.value} words={words} />
                {moved ? <p className="bc-moved">{moved}</p> : <p className="bc-note">{model.note}</p>}
                {reading.stale && (
                  <p className="bc-stale"><CircleAlert aria-hidden="true" /> <span>Chưa cập nhật được<span>, đang hiện số lần trước</span></span></p>
                )}
                {tile.form === 'so-do' && <MapLegend map={model.map ?? []} />}
              </div>
              <TileFormView id={tile.id} form={tile.form} model={model} size={tile.size} />
            </>
          ) : reading.error ? (
            <div className="bc-error" role="alert">
              <p>{reading.error}</p>
              <button type="button" onClick={reading.retry}>Tải lại</button>
            </div>
          ) : (
            <div className="bc-loading ld-appear" role="status" aria-label={`Đang tải ${spec.title}`}>
              <SkeletonBar className="h-11 w-24" />
              <SkeletonBar className="h-4 w-40" />
              {slow && <SlowNotice onRetry={reading.retry} />}
            </div>
          )}
        </div>
      </div>
      <h2 className="bc-name" id={titleId}>
        {spec.marker && <i className="bc-cell" data-state={spec.marker} aria-hidden="true" />}{spec.title}
      </h2>
    </article>
  );
}
