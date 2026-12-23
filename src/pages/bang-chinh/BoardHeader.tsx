import { ChevronLeft, ChevronRight } from 'lucide-react';
import { BuildingMultiSelect } from '@/components/buildings/BuildingMultiSelect';
import type { BuildingLite } from '@/lib/buildingGroups';
import { useRealtimeHealth, type RealtimeLinkState } from '@/lib/realtime/channelHealth';
import type { TileChange } from './changeTracker';
import { clockVN, monthTitle, shiftMonth } from './format';
import { TILE_CATALOG } from './tileCatalog';

const QUIET: Record<RealtimeLinkState, string> = {
  connected: 'Đang theo dõi, có gì thay đổi sẽ báo ngay ở đây',
  connecting: 'Đang nối để nhận thay đổi tức thời',
  interrupted: 'Mất kết nối tức thời, số có thể đổi chậm vài chục giây',
};

/** Dòng tin mới nhất của cả bảng; chưa có tin thì nói bảng đang theo dõi hay đang mất kết nối. */
function NewsLine({ latest, onOpen }: { latest: TileChange | null; onOpen: (change: TileChange) => void }) {
  const { state } = useRealtimeHealth();
  const title = latest ? TILE_CATALOG[latest.tileId].title : '';
  const said = latest ? `${latest.actor ? `${latest.actor}: ` : ''}${latest.text}` : '';
  return (
    <div className="bc-line">
      <i className="bc-dot" data-state={state !== 'connected' ? 'off' : latest && !latest.seen ? 'fresh' : undefined} aria-hidden="true" />
      {latest ? (
        <button type="button" onClick={() => onOpen(latest)} title={`Xem chi tiết ${title}`}>
          <time dateTime={new Date(latest.at).toISOString()}>{clockVN(latest.at)}</time>{' '}
          {latest.actor && <b>{latest.actor}: </b>}{latest.text}
        </button>
      ) : <span>{QUIET[state]}</span>}
      <span className="sr-only" role="status">{latest && !latest.seen ? `${title}. ${said}` : ''}</span>
    </div>
  );
}

export interface BoardHeaderProps {
  latest: TileChange | null;
  onNews: (change: TileChange) => void;
  month: string;
  /** Tháng chứa hôm nay. */
  thisMonth: string;
  onMonth: (month: string) => void;
  buildings: BuildingLite[];
  selectedIds: string[];
  onBuildings: (ids: string[]) => void;
  editing: boolean;
  /** null: chưa cho sắp xếp. */
  onArrange: (() => void) | null;
}

export function BoardHeader({
  latest, onNews, month, thisMonth, onMonth, buildings, selectedIds, onBuildings, editing, onArrange,
}: BoardHeaderProps) {
  return (
    <header className="bc-top">
      <h1>Bảng chính</h1>
      <NewsLine latest={latest} onOpen={onNews} />
      <div className="bc-tools">
        <div className="bc-month" role="group" aria-label="Tháng đang xem">
          <button type="button" onClick={() => onMonth(shiftMonth(month, -1))} aria-label="Tháng trước"><ChevronLeft aria-hidden="true" /></button>
          <span aria-live="polite">{monthTitle(month)}</span>
          {/* Hoá đơn tháng sau thường lập từ cuối tháng này, nên cho xem trước đúng một tháng. */}
          <button type="button" onClick={() => onMonth(shiftMonth(month, 1))} disabled={month > thisMonth} aria-label="Tháng sau"><ChevronRight aria-hidden="true" /></button>
        </div>
        <div className="bc-buildings">
          <BuildingMultiSelect value={selectedIds} onChange={onBuildings} buildings={buildings} align="end" aria-label="Chọn toà nhà" />
        </div>
        {!editing && <button type="button" className="bc-arrange" disabled={!onArrange} onClick={onArrange ?? undefined}>Sắp xếp ô</button>}
      </div>
    </header>
  );
}
