import { memo, useEffect, useRef, useState, type RefObject } from 'react';
import type { PermsLike } from '@/lib/permissionCheck';
import { BoardTile } from './BoardTile';
import { FloatingFrame } from './FloatingFrame';
import { formatValue } from './format';
import { filtersFor, primeFilters, type FramePlan } from './framePlan';
import { TileDetailPanel } from './TileDetailPanel';
import { tileTarget } from './tileCatalog';
import type { TileNotices } from './tileNotifications';
import { TILE_READINGS, type TileReading } from './tileReadings';
import type { BoardScope, TileId, TileLayout, TileModel } from './types';
import type { BoardChanges } from './useBoardChanges';

/** Việc chính mình vừa làm thì bảng báo đủ lâu để nhìn thấy kết quả rồi tự thôi. */
const OWN_NEWS_MS = 12_000;

/** Đổi khi và chỉ khi có một lần đọc xong mang số mới (hoặc cùng số nhưng đọc lại). */
function fingerprint({ model, updatedAt, refreshing, stale }: TileReading): string | null {
  if (!model || refreshing || stale) return null;
  return `${updatedAt}|${model.value}|${model.rows.map((row) => `${row.id}:${row.amount ?? ''}`).join()}`;
}

function TileFrame({ plan, main, scope, model, behind, onClose }: {
  plan: FramePlan;
  /** Mở trang chính của ô, không phải một hồ sơ lẻ: chỉ khi đó mới đặt sẵn bộ lọc. */
  main: boolean;
  scope: BoardScope;
  model: TileModel | null;
  behind: RefObject<HTMLElement>;
  onClose: () => void;
}) {
  // Trang đọc bộ lọc ngay lượt vẽ đầu, nên phải đặt trước khi trang dựng; đóng khung thì trả lại như cũ.
  const [restore] = useState(() => (main ? primeFilters(filtersFor(plan.tileId, scope, model)) : null));
  useEffect(() => () => restore?.(), [restore]);
  return (
    <FloatingFrame
      plan={plan} figure={model ? formatValue(model.kind, model.value, model.unit) : null} behind={behind} onClose={onClose}
    />
  );
}

export interface TileHostProps {
  tile: TileLayout;
  scope: BoardScope;
  perms: PermsLike;
  board: BoardChanges;
  notices: TileNotices;
  /** Có khi đang thêm bớt ô. */
  onHide?: (id: TileId) => void;
  /** Có khung nổi hoặc khung chi tiết đang che bảng. */
  covered: boolean;
  /** Khung nổi của ô này, nếu đang mở. */
  plan: FramePlan | null;
  /** Những tin chưa xem lúc mở khung chi tiết; null là khung chi tiết không mở. */
  detail: ReadonlySet<string> | null;
  /** Gốc của cả trang, phần nằm dưới khung nổi. */
  root: RefObject<HTMLElement>;
  onOpen: (id: TileId, path?: string) => void;
  onDetail: (id: TileId) => void;
  onCloseDetail: () => void;
  onCloseFrame: () => void;
}

/** Một ô và mọi thứ mở ra từ nó. Số liệu nằm ở đây nên một ô đổi số không bắt cả bảng vẽ lại. */
export const TileHost = memo(function TileHost({
  tile, scope, perms, board, notices, onHide, covered, plan, detail, root, onOpen, onDetail, onCloseDetail, onCloseFrame,
}: TileHostProps) {
  // Mỗi TileHost gắn với đúng một ô suốt đời nó (key theo ô), nên hook được chọn không bao giờ đổi.
  const useReading = TILE_READINGS[tile.id];
  const reading = useReading(scope);
  const changes = board.changesOf(tile.id);
  const target = tileTarget(perms, tile.id);
  const { report, markSeen } = board;

  const model = useRef(reading.model);
  model.current = reading.model;
  const print = fingerprint(reading);
  useEffect(() => {
    if (print !== null && model.current) report(tile.id, model.current, Date.now());
  }, [print, report, tile.id]);

  const unseen = changes.filter((change) => !change.seen);
  const ownNews = !covered && unseen.length > 0 && unseen.every((change) => change.mine) ? unseen[0]?.key : undefined;
  useEffect(() => {
    if (!ownNews) return;
    const timer = setTimeout(() => markSeen(tile.id), OWN_NEWS_MS);
    return () => clearTimeout(timer);
  }, [markSeen, ownNews, tile.id]);

  const pageTitle = target?.title ?? '';
  return (
    <>
      <BoardTile
        tile={tile} reading={reading} changes={changes} unread={notices.unread} pageTitle={pageTitle}
        onOpen={() => onOpen(tile.id)} onDetail={() => onDetail(tile.id)} onHide={onHide && (() => onHide(tile.id))}
      />
      {detail && (
        <TileDetailPanel
          tileId={tile.id} reading={reading} changes={changes} fresh={detail} notices={notices} perms={perms} pageTitle={pageTitle}
          onOpenPage={() => onOpen(tile.id)} onOpenPath={(path) => onOpen(tile.id, path)} onClose={onCloseDetail}
        />
      )}
      {plan && (
        <TileFrame
          key={plan.path} plan={plan} main={plan.path === target?.path} scope={scope} model={reading.model}
          behind={root} onClose={onCloseFrame}
        />
      )}
    </>
  );
});
