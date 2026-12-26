import { memo, useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { PermsLike } from '@/lib/permissionCheck';
import { CollectionBuildingScope } from '@/hooks/useThuTienBuildings';
import { BoardTile } from './BoardTile';
import { FloatingFrame } from './FloatingFrame';
import { formatValue } from './format';
import { filtersFor, primeFilters, type FramePlan } from './framePlan';
import type { OpenRequest } from './quickView';
import { TileDetailPanel, type StepSide } from './TileDetailPanel';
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

const pageOf = (path: string): string => path.split('?', 1)[0] ?? path;

const prime = (filters: Record<string, unknown>) => ({ filters, restore: primeFilters(filters) });

/** Trả lại bộ lọc cũ khi khung đóng. Phải đứng SAU khung: trang trong khung cũng có phần dọn riêng ghi vào bộ lọc của nó. */
function PutFiltersBack({ filters, restore }: ReturnType<typeof prime>) {
  useEffect(() => {
    let putBack = restore;
    // Gõ địa chỉ khác khi khung còn mở thì trang bị gỡ mà không chạy phần dọn: trả bộ lọc ngay lúc rời. F5 thì khung tự đặt lại.
    const leave = () => putBack();
    // Bấm lùi về đây thì trình duyệt có thể đưa lại nguyên trang với khung còn mở: đặt lại bộ lọc để lúc đóng còn trả được.
    const comeBack = (event: PageTransitionEvent) => { if (event.persisted) putBack = primeFilters(filters); };
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', comeBack);
    return () => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', comeBack);
      leave();
    };
  }, [filters, restore]);
  return null;
}

function TileFrame({ plan, main, request, scope, model, behind, closeLabel, onClose }: {
  plan: FramePlan;
  /** Mở trang chính của ô, không phải một hồ sơ lẻ: chỉ khi đó mới đặt sẵn bộ lọc. */
  main: boolean;
  /** Dòng vừa bấm trong ngăn xem nhanh muốn trang hiện gì. */
  request: OpenRequest | undefined;
  scope: BoardScope;
  model: TileModel | null;
  behind: RefObject<HTMLElement>;
  closeLabel: string;
  onClose: () => void;
}) {
  // Trang đọc bộ lọc ngay lượt vẽ đầu, nên phải đặt trước khi trang dựng; đóng khung thì trả lại như cũ.
  const [primed] = useState(() => {
    if (!main && !request?.filters) return null;
    const near = request?.building ? { ...scope, selectedIds: [request.building], scopeIds: [request.building] } : scope;
    return prime({ ...(main ? filtersFor(plan.tileId, near, model) : {}), ...request?.filters });
  });
  return (
    <>
      <CollectionBuildingScope.Provider value={main && plan.tileId === 'chua-thu' ? scope.scopeIds : null}>
        <FloatingFrame
          plan={plan} figure={model ? formatValue(model.kind, model.value, model.unit) : null} behind={behind}
          closeLabel={closeLabel} onClose={onClose}
        />
      </CollectionBuildingScope.Provider>
      {primed && <PutFiltersBack {...primed} />}
    </>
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
  /** Có khung nổi, hoặc ngăn xem nhanh trên màn hẹp, đang che bảng. */
  covered: boolean;
  /** Có khung nổi đang mở, của ô này hay của ô khác. */
  framed: boolean;
  /** Khung nổi của ô này, nếu đang mở. */
  plan: FramePlan | null;
  /** Khung nổi đó mở từ dòng nào của ngăn; bỏ trống khi mở từ ô. */
  request: OpenRequest | undefined;
  /** Chỗ dựng ngăn xem nhanh, cạnh bảng; null là ngăn không mở ở ô này. */
  slot: HTMLElement | null;
  /** Ô đứng trước, đứng sau trên bảng và ngăn được mở từ nút nào; chỉ có khi ngăn đang mở ở ô này. */
  before?: TileId;
  after?: TileId;
  from?: StepSide;
  /** Gốc của cả trang, phần nằm dưới khung nổi. */
  root: RefObject<HTMLElement>;
  onOpen: (id: TileId, request?: OpenRequest) => void;
  onDetail: (id: TileId, from?: StepSide) => void;
  onCloseDetail: () => void;
  onCloseFrame: () => void;
}

/** Một ô và mọi thứ mở ra từ nó. Số liệu nằm ở đây nên một ô đổi số không bắt cả bảng vẽ lại. */
export const TileHost = memo(function TileHost({
  tile, scope, perms, board, notices, onHide, covered, framed, plan, request, slot, before, after, from, root,
  onOpen, onDetail, onCloseDetail, onCloseFrame,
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
        tile={tile} reading={reading} changes={changes} unread={notices.unread} pageTitle={pageTitle} open={slot !== null}
        onOpen={() => onOpen(tile.id)} onDetail={() => onDetail(tile.id)} onHide={onHide && (() => onHide(tile.id))}
      />
      {slot && createPortal(
        <TileDetailPanel
          tileId={tile.id} reading={reading} changes={changes} notices={notices} perms={perms} today={scope.today}
          page={target?.path ?? ''} pageTitle={pageTitle} before={before ?? tile.id} after={after ?? tile.id} from={from} covered={framed}
          onOpen={(request) => onOpen(tile.id, request)} onGo={onDetail} onSeen={() => markSeen(tile.id)} onClose={onCloseDetail}
        />,
        slot,
      )}
      {plan && (
        <TileFrame
          key={plan.path} plan={plan} main={!!target && pageOf(plan.path) === pageOf(target.path)} request={request} scope={scope} model={reading.model}
          behind={root} closeLabel={slot ? 'Đóng trang này' : 'Về bảng chính'} onClose={onCloseFrame}
        />
      )}
    </>
  );
});
