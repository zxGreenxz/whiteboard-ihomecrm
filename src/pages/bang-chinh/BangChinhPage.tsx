import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import MainLayout from '@/components/layout/MainLayout';
import { SkeletonBar, SlowNotice, useSlowFlag } from '@/components/loading/LoadingState';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useStaffViewer } from '@/hooks/staff-day/useStaffViewer';
import { useAuth } from '@/hooks/useAuth';
import { useBuildings } from '@/hooks/useBuildings';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { usePersistedState } from '@/hooks/usePersistedState';
import { useSetUiPreference, useUiPreferences } from '@/hooks/useUiPreferences';
import { friendlyError } from '@/lib/friendlyError';
import { NETWORK_CENTER_RUNTIME_MODE } from '@/lib/network-center/runtime';
import { compareBuildingNames } from '@/lib/roomSort';
import { vnTodayISO } from '@/lib/vnDate';
import { BoardHeader } from './BoardHeader';
import { BoardSettings } from './BoardSettings';
import { BOARD_PREF_KEY, changeTile, eachFace, onlyTiles, readBoard, writeBoard } from './boardPreferences';
import type { TileChange } from './changeTracker';
import { FRAME_PATH_PARAM, FRAME_TILE_PARAM, readFrame } from './framePlan';
import type { OpenRequest } from './quickView';
import { useSeesEveryBook } from './readingParts';
import { canSeeTile, TILE_CATALOG } from './tileCatalog';
import type { StepSide } from './TileDetailPanel';
import { TileHost } from './TileHost';
import { useTileNotifications } from './tileNotifications';
import { BOARD_FACES, TILE_IDS, type Board, type BoardFace, type BoardScope, type TileId } from './types';
import { useBoardChanges } from './useBoardChanges';
import { useHoldWatch } from './useHoldWatch';
import { useBeside, useShrink } from './useShrink';
import './bang-chinh.css';

/** Ô đếm phòng theo tình trạng: đổi khi có người giữ chỗ hoặc khoá phòng. */
const ROOM_TILES: ReadonlySet<TileId> = new Set<TileId>(['phong-trong', 'tien-mat', 'cho-coc', 'cho-ky']);
/** Đi kèm mục lịch sử do bảng tạo: đóng khung là lùi đúng một bước, và F5 vẫn mở đúng dòng vừa bấm. */
interface FrameState {
  bangChinh: true;
  request?: OpenRequest;
}

/** Ngày hôm nay theo giờ Việt Nam, tự sang ngày mới khi bảng mở qua đêm. */
function useToday(): string {
  const [today, setToday] = useState(() => vnTodayISO());
  useEffect(() => {
    const check = () => setToday(vnTodayISO());
    const timer = window.setInterval(check, 30_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return today;
}

interface OpenDetail {
  id: TileId;
  from?: StepSide;
}

function BoardSkeleton({ onRetry }: { onRetry: () => void }) {
  const slow = useSlowFlag(true);
  return (
    <div className="bc-grid ld-appear" role="status" aria-label="Đang tải bảng chính">
      {Array.from({ length: 9 }, (_, index) => (
        <div className="bc-tile" key={index} style={{ '--bc-w': 1, '--bc-h': 1 } as CSSProperties}>
          <div className="bc-box">
            <div className="bc-half bc-today"><SkeletonBar className="h-6 w-28" /></div>
            <div className="bc-half bc-now"><SkeletonBar className="h-11 w-24" /></div>
          </div>
          <div className="bc-name"><SkeletonBar className="h-4 w-32" /></div>
        </div>
      ))}
      {slow && <div className="bc-slow"><SlowNotice onRetry={onRetry} /></div>}
    </div>
  );
}

function Message({ text, action, onAction }: { text: string; action?: string; onAction?: () => void }) {
  return (
    <div className="bc-message">
      <p>{text}</p>
      {action && <button type="button" className="bc-primary" onClick={onAction}>{action}</button>}
    </div>
  );
}

function BoardView({ root }: { root: RefObject<HTMLDivElement> }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const today = useToday();
  const { selectedOrganizationId, isLoading: organizationLoading } = useOrganization();
  const { data: user } = useAuth();
  const permissions = useMyPermissions();
  const buildingList = useBuildings();
  const preferences = useUiPreferences();
  const savePreference = useSetUiPreference({ inlineError: true });
  const notifications = useTileNotifications();
  const perms = permissions.data;

  // ── Phạm vi đang xem ──
  const thisMonth = today.slice(0, 7);
  const [chosenMonth, setChosenMonth] = useState<string | null>(null);
  const month = chosenMonth ?? thisMonth;
  const [pickedIds, setPickedIds] = usePersistedState<string[]>('flt:bang-chinh:buildings', []);
  const buildings = useMemo(() => (buildingList.data ?? [])
    .filter((building) => building.organization_id === selectedOrganizationId)
    .map((building) => ({
      id: String(building.id), name: String(building.name), hasElevator: building.has_elevator === true,
      area_ids: (building.area_ids ?? []) as string[],
    }))
    .sort((a, b) => compareBuildingNames(a.name, b.name)), [buildingList.data, selectedOrganizationId]);
  const selectedIds = useMemo(() => {
    const known = new Set(buildings.map((building) => building.id));
    return pickedIds.filter((id) => known.has(id));
  }, [buildings, pickedIds]);
  const scope = useMemo((): BoardScope => ({
    organizationId: selectedOrganizationId ?? '', month, buildings, selectedIds,
    scopeIds: selectedIds.length ? selectedIds : buildings.map((building) => building.id), today,
  }), [buildings, month, selectedIds, selectedOrganizationId, today]);
  const scopeKey = [user?.id, selectedOrganizationId, month, selectedIds.length ? [...selectedIds].sort().join(',') : 'all'].join(':');
  const board = useBoardChanges(scopeKey, user?.id ?? '');

  // ── Bố cục ──
  const { canView: seesTeam } = useStaffViewer();
  const seesEveryBook = useSeesEveryBook();
  const allowed = useMemo(() => {
    const gates = { team: seesTeam, everyBook: seesEveryBook, network: NETWORK_CENTER_RUNTIME_MODE === 'production' };
    return new Set(TILE_IDS.filter((id) => canSeeTile(perms, id, gates)));
  }, [perms, seesEveryBook, seesTeam]);
  const savedValue = preferences.data?.[BOARD_PREF_KEY];
  const everything = useMemo(() => readBoard(savedValue), [savedValue]);
  const saved = useMemo(() => eachFace((side) => onlyTiles(everything[side], allowed)), [allowed, everything]);
  const [draft, setDraft] = useState<Board | null>(null);
  const layouts = draft ?? saved;
  const shown = useMemo(() => new Set(BOARD_FACES.flatMap((side) => layouts[side].tiles.filter((tile) => !tile.hidden).map((tile) => tile.id))), [layouts]);

  // ── Khung nổi: nằm trên địa chỉ trang để nút lùi của trình duyệt cũng đóng được ──
  const plan = useMemo(() => {
    const wanted = readFrame(params, perms);
    return wanted && shown.has(wanted.tileId) ? wanted : null;
  }, [params, perms, shown]);

  // ── Mặt đang xem ── Mở thẳng địa chỉ của một ô thì bảng phải đứng ở mặt có ô đó, đóng khung ra vẫn đứng đấy.
  const faces = useMemo(() => BOARD_FACES.filter((side) => saved[side].tiles.length > 0), [saved]);
  const [chosenFace, setChosenFace] = usePersistedState<BoardFace>('flt:bang-chinh:face', 'phong');
  const planFace = plan ? TILE_CATALOG[plan.tileId].face : null;
  useEffect(() => { if (planFace) setChosenFace(planFace); }, [planFace, setChosenFace]);
  const face = planFace ?? (faces.includes(chosenFace) ? chosenFace : faces[0] ?? 'phong');
  const layout = layouts[face];
  const visible = useMemo(() => layout.tiles.filter((tile) => !tile.hidden), [layout]);

  // ── Thêm bớt ô ──
  const { stage, style: shrunk } = useShrink(draft !== null);
  const beside = useBeside(stage);
  const saveDraft = () => {
    if (!draft) return;
    // Ô người này không có quyền xem vẫn giữ nguyên trong bản lưu, để khi được cấp quyền thì còn đúng chỗ.
    const full = eachFace((side) => ({
      ...draft[side], tiles: [...draft[side].tiles, ...everything[side].tiles.filter((tile) => !allowed.has(tile.id))],
    }));
    savePreference.mutate({ key: BOARD_PREF_KEY, value: writeBoard(full, savedValue) }, { onSuccess: () => setDraft(null) });
  };
  const edit = () => { closeDetail(); savePreference.reset(); setDraft(saved); };
  const hide = useCallback((id: TileId) => {
    const side = TILE_CATALOG[id].face;
    setDraft((now) => now && { ...now, [side]: changeTile(now[side], id, { hidden: true }) });
  }, []);

  const [detail, setDetail] = useState<OpenDetail | null>(null);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const watched = useRef<TileId | null>(null);
  const leaving = useRef<TileId | null>(null);
  const { changesOf, markSeen } = board;
  // Ngăn xem nhanh vẫn mở phía sau: làm xong một dòng, đóng khung là về đúng danh sách để làm dòng kế.
  const open = useCallback((id: TileId, request?: OpenRequest) => {
    const next = new URLSearchParams({ [FRAME_TILE_PARAM]: id });
    if (request?.path) next.set(FRAME_PATH_PARAM, request.path);
    markSeen(id);
    const state: FrameState = { bangChinh: true, request };
    navigate({ search: `?${next.toString()}` }, { state });
  }, [markSeen, navigate]);
  const frameState = location.state as Partial<FrameState> | null;
  const openedHere = frameState?.bangChinh === true;
  // Bấm X đúng lúc trang bên trong cũng tự quay về bảng thì chỉ được lùi MỘT bước.
  const closing = useRef(false);
  useEffect(() => { closing.current = false; }, [plan]);
  const closeFrame = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    if (openedHere) navigate(-1);
    else navigate({ search: '' }, { replace: true });
  }, [navigate, openedHere]);

  // ── Ngăn xem nhanh: tin mới tính là đã xem khi bấm «Đã xem», đóng ngăn hoặc sang ô khác ──
  const openDetail = useCallback((id: TileId, from?: StepSide) => {
    if (watched.current && watched.current !== id) markSeen(watched.current);
    watched.current = id;
    setChosenFace(TILE_CATALOG[id].face);
    setDetail({ id, from });
  }, [markSeen, setChosenFace]);
  const closeDetail = useCallback(() => {
    if (!watched.current) return;
    markSeen(watched.current);
    leaving.current = watched.current;
    watched.current = null;
    setDetail(null);
  }, [markSeen]);
  // Đóng ngăn thì tiêu điểm về đúng ô vừa xem.
  useEffect(() => {
    if (detail || !leaving.current) return;
    stage.current?.querySelector<HTMLElement>(`[data-tile="${leaving.current}"] .bc-hit`)?.focus({ preventScroll: true });
    leaving.current = null;
  }, [detail, stage]);
  // Ngăn đi cùng ô của nó: sang mặt kia thì ô không còn trên bảng nên ngăn cũng đóng.
  const orphaned = detail !== null && !visible.some((tile) => tile.id === detail.id);
  useEffect(() => { if (orphaned) closeDetail(); }, [closeDetail, orphaned]);

  useHoldWatch(selectedOrganizationId, visible.some((tile) => ROOM_TILES.has(tile.id)));

  const latest = [...shown].reduce<TileChange | null>((newest, id) => {
    const first = changesOf(id)[0];
    return first && (!newest || first.at > newest.at) ? first : newest;
  }, null);

  // ── Vẽ ──
  const reload = () => {
    if (permissions.isError || !permissions.data) void permissions.refetch();
    if (buildingList.isError || !buildingList.data) void buildingList.refetch();
    if (!preferences.data) void preferences.refetch();
  };
  const failure = permissions.error ?? buildingList.error;
  const loading = organizationLoading || !user || permissions.isLoading || buildingList.isLoading || preferences.isLoading;
  // Chưa đọc được bản đã lưu mà cho thêm bớt thì lần Lưu tới sẽ đè mất nó.
  const canEdit = !loading && !!preferences.data;
  const content = () => {
    if (loading) return <BoardSkeleton onRetry={reload} />;
    if (!selectedOrganizationId) return <Message text="Chọn công ty ở góc trên thanh bên trái, bảng sẽ hiện số của công ty đó." />;
    if (failure && (!permissions.data || !buildingList.data)) {
      return <Message text={friendlyError(failure, 'Chưa mở được bảng chính').title} action="Tải lại" onAction={reload} />;
    }
    if (allowed.size === 0) {
      return <Message text="Tài khoản này chưa được xem chỉ số nào trên bảng. Nhờ chủ công ty mở quyền xem Phòng, Hợp đồng, Cọc hoặc Thu tiền." />;
    }
    if (buildings.length === 0) return <Message text="Chưa có toà nhà nào để theo dõi. Thêm toà nhà ở mục Toà nhà, bảng sẽ tự có số." />;
    if (visible.length === 0) {
      return <Message text="Mọi ô của mặt này đang ẩn. Bấm Thêm bớt ô để đưa ô trở lại." action={canEdit && !draft ? 'Thêm bớt ô' : undefined} onAction={edit} />;
    }
    return (
      <div className="bc-grid" style={{ '--bc-columns': layout.columns } as CSSProperties}>
        {visible.map((tile, index) => {
          const quick = detail?.id === tile.id;
          const at = (step: number) => (quick ? visible[(index + step + visible.length) % visible.length]?.id : undefined);
          const own = plan?.tileId === tile.id;
          return (
            <TileHost
              key={tile.id} tile={tile} scope={scope} perms={perms} board={board} notices={notifications.of(tile.id)}
              onHide={draft ? hide : undefined} covered={plan !== null || (detail !== null && !beside)} framed={plan !== null} root={root}
              plan={own ? plan : null} request={own ? frameState?.request : undefined}
              slot={quick ? slot : null} before={at(-1)} after={at(1)} from={quick ? detail.from : undefined}
              onOpen={open} onDetail={openDetail} onCloseDetail={closeDetail} onCloseFrame={closeFrame}
            />
          );
        })}
      </div>
    );
  };
  return (
    <div className="bc-stage" ref={stage} data-editing={draft ? '' : undefined} data-beside={beside ? '' : undefined}>
      <div className="bc-scroll" style={shrunk}>
        <BoardHeader
          faces={faces} face={face} onFace={setChosenFace} latest={latest} onNews={draft ? null : (change) => openDetail(change.tileId)}
          month={month} thisMonth={thisMonth} onMonth={(next) => setChosenMonth(next === thisMonth ? null : next)}
          buildings={buildings} selectedIds={selectedIds} onBuildings={setPickedIds}
          editing={draft !== null} onEdit={canEdit ? edit : null}
        />
        {content()}
      </div>
      <div className="bc-slot" ref={setSlot} />
      {draft && (
        <BoardSettings
          faces={faces} face={face} onFace={setChosenFace} draft={draft} saved={saved} saving={savePreference.isPending}
          error={savePreference.error ? friendlyError(savePreference.error, 'Chưa lưu được bảng').title : null}
          onChange={(next) => setDraft({ ...draft, [face]: next })} onSave={saveDraft} onCancel={() => setDraft(null)}
        />
      )}
    </div>
  );
}

export default function BangChinhPage() {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div ref={root} className="bc-root">
      <MainLayout fullBleed title="Bảng chính">
        <BoardView root={root} />
      </MainLayout>
    </div>
  );
}
