import { useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Pencil, Plus } from 'lucide-react';
import {
  usePendingUiPreferenceSaves,
  useSetUiPreference,
  useUiPreferences,
} from '@/hooks/useUiPreferences';
import { reloadBustingChunkCache } from '@/lib/chunkReload';
import { retryImport } from '@/lib/lazyWithRetry';
import type { FavoritesSheetProps } from './FavoritesSheet';
import type { LauncherSection, LauncherTile } from './launcherTiles';
import {
  HOME_FAVORITES_MAX,
  HOME_FAVORITES_PREF_KEY,
  keepHiddenFavorites,
  readSavedFavoriteIds,
  resolveFavoriteTiles,
} from './favoriteTiles';

interface LauncherFavoritesProps {
  /** Các phân mục ĐÃ lọc theo quyền, đúng thứ tự launcher đang hiện. */
  sections: LauncherSection[];
  /** Quyền chưa nạp xong ⇒ chưa biết ô nào được hiện. */
  loading: boolean;
  /** Vẽ ô y như lưới bên dưới (phần tử trả về phải có `key`). */
  renderTile: (tile: LauncherTile) => ReactNode;
}

type SheetComponent = ComponentType<FavoritesSheetProps>;

// Tấm chọn kéo theo thư viện hộp thoại, nên chỉ nạp khi người dùng sắp mở; mã
// tải đầu của Trang chủ di động không gánh nó. Giữ ở mức module để lần mở sau
// có ngay, kể cả khi dải đã bị gỡ rồi vẽ lại.
let sheetReady: SheetComponent | null = null;
let sheetLoading: Promise<SheetComponent> | null = null;
const loadSheet = (): Promise<SheetComponent> => {
  sheetLoading ??= retryImport(() => import('./FavoritesSheet')).then(
    (module) => {
      sheetReady = module.default;
      return module.default;
    },
    (error: unknown) => {
      // Không giữ lời hứa đã hỏng: lần bấm sau phải được tải lại.
      sheetLoading = null;
      throw error;
    },
  );
  return sheetLoading;
};
/** Tải trước khi ngón tay vừa chạm nút, để lúc nhả ra tấm đã gần sẵn. */
const warmSheet = () => {
  loadSheet().catch(() => {
    /* Tải trước chỉ để nhanh hơn; hỏng thì lúc bấm mở, openEditor tải lại và báo lỗi. */
  });
};

/**
 * Dải «Hay dùng» trên trang chủ di động, ngay dưới hai thẻ số liệu (chủ chốt
 * vị trí này 09/12/2026): tối đa 2 hàng × 4 ô do người dùng tự
 * chọn và sắp xếp. Chưa chọn lần nào thì hiện bộ mặc định theo quyền.
 */
const LauncherFavorites = ({ sections, loading, renderTile }: LauncherFavoritesProps) => {
  const prefs = useUiPreferences();
  const savePref = useSetUiPreference({ inlineError: true });
  // Đọc từ kho lệnh chung: lệnh lưu phát ra trước khi rời Trang chủ vẫn được tính
  // khi quay lại, nên không mở được lệnh thứ hai chạy đua với nó.
  const pendingSaves = usePendingUiPreferenceSaves(HOME_FAVORITES_PREF_KEY);
  const [editing, setEditing] = useState(false);
  const [Sheet, setSheet] = useState<SheetComponent | null>(() => sheetReady);
  // Mã tấm chọn tải hỏng. Trình duyệt nhớ lần tải hỏng của một module cho tới khi
  // tải lại trang, nên bấm mở lần nữa cũng vô ích: lối ra duy nhất là tải lại.
  const [sheetError, setSheetError] = useState<{ cause: unknown } | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const rootRef = useRef<HTMLElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const visible = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const visibleIds = useMemo(() => new Set(visible.map((t) => t.id)), [visible]);

  if (loading || prefs.isLoading) {
    return (
      <div className="fav" aria-hidden="true">
        <div className="fav-hd"><span className="sk sk-lbl-sec" /></div>
        <div className="lgrid">
          {Array.from({ length: HOME_FAVORITES_MAX }).map((_, i) => (
            <div className="sk-tile" key={i}>
              <span className="sk sk-ic" />
              <span className="sk sk-lbl" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Chỉ cho sửa khi đã đọc được lựa chọn hiện tại: lưu đè lên thứ chưa đọc được
  // là xoá mất mục người dùng đã chọn ở máy khác.
  const canEdit = prefs.data !== undefined;
  const readFailed = prefs.isError && !canEdit;
  // Mạng rớt trước khi đọc xong: lệnh đọc nằm chờ, không lỗi cũng không có dữ liệu.
  const readWaiting = !canEdit && !readFailed && prefs.fetchStatus === 'paused';
  const saved = prefs.data ? readSavedFavoriteIds(prefs.data[HOME_FAVORITES_PREF_KEY]) : null;
  const tiles = resolveFavoriteTiles(saved, visible);
  const defaultIds = resolveFavoriteTiles(null, visible).map((t) => t.id);
  const hasMore = visible.length > tiles.length;
  const saving = pendingSaves.length > 0;
  const waitingForNetwork = pendingSaves.some(Boolean);
  const opening = editing && !Sheet;

  const openEditor = (opener: HTMLElement) => {
    openerRef.current = opener;
    // Tấm vẽ TRONG khung .hl-app để phủ đúng vùng app và giữ token màu của launcher.
    setHost(rootRef.current?.closest<HTMLElement>('.hl-app') ?? null);
    setSheetError(null);
    setEditing(true);
    if (Sheet) return;
    if (sheetReady) {
      const Loaded = sheetReady;
      setSheet(() => Loaded);
      return;
    }
    loadSheet().then(
      (Loaded) => setSheet(() => Loaded),
      (cause: unknown) => {
        setEditing(false);
        setSheetError({ cause });
      },
    );
  };

  /** Sau khi tấm đóng: về nút vừa mở tấm; nút đó đã biến mất thì về nút còn lại của dải. */
  const returnFocus = () => {
    const opener = openerRef.current;
    const target = opener?.isConnected
      ? opener
      : rootRef.current?.querySelector<HTMLElement>('.fav-edit, .fav-empty, .fav-add');
    target?.focus();
  };

  return (
    <section className="fav" aria-label="Mục hay dùng" aria-busy={opening || undefined} ref={rootRef}>
      <div className="fav-hd">
        <p className="fav-lbl">Hay dùng</p>
        {canEdit && tiles.length > 0 ? (
          <button
            type="button"
            className="fav-edit"
            aria-label="Sửa mục hay dùng"
            onPointerDown={warmSheet}
            onClick={(event) => openEditor(event.currentTarget)}
          >
            <span><Pencil aria-hidden="true" />Sửa</span>
          </button>
        ) : null}
      </div>

      {tiles.length > 0 ? (
        <div className="lgrid">
          {tiles.map(renderTile)}
          {canEdit && hasMore && tiles.length < HOME_FAVORITES_MAX ? (
            <button
              type="button"
              className="tile fav-add"
              aria-label="Thêm mục hay dùng"
              onPointerDown={warmSheet}
              onClick={(event) => openEditor(event.currentTarget)}
            >
              <span className="fav-add-ic"><Plus aria-hidden="true" /></span>
              <span className="tile-lbl">Thêm</span>
            </button>
          ) : null}
        </div>
      ) : canEdit ? (
        <button
          type="button"
          className="fav-empty"
          onPointerDown={warmSheet}
          onClick={(event) => openEditor(event.currentTarget)}
        >
          <Plus aria-hidden="true" />Chọn mục hay dùng
        </button>
      ) : null}

      {readFailed ? (
        <div className="fav-err" role="alert">
          <span>Chưa tải được mục bạn đã chọn.</span>
          <button type="button" onClick={() => void prefs.refetch()}>Thử lại</button>
        </div>
      ) : null}
      {sheetError ? (
        <div className="fav-err" role="alert">
          <span>Chưa mở được tấm chọn mục. Kiểm tra mạng rồi tải lại trang.</span>
          <button type="button" onClick={() => reloadBustingChunkCache(sheetError.cause)}>Tải lại</button>
        </div>
      ) : null}
      {/* Vùng báo có sẵn từ đầu, chỉ đổi chữ: trình đọc màn hình mới đọc lên. */}
      <div role="status">
        {readWaiting ? (
          <p className="fav-err plain">
            Đang mất mạng nên chưa tải được mục bạn đã chọn. Tạm hiện bộ mặc định.
          </p>
        ) : waitingForNetwork && !editing ? (
          <p className="fav-err plain">
            Lựa chọn mới chưa lưu được vì đang mất mạng. Giữ ứng dụng mở, sẽ tự lưu khi có mạng lại.
          </p>
        ) : null}
      </div>

      {editing && canEdit && Sheet ? (
        <Sheet
          host={host}
          sections={sections}
          initialIds={tiles.map((t) => t.id)}
          defaultIds={defaultIds}
          saving={saving}
          waitingForNetwork={waitingForNetwork}
          onSave={async (ids) => {
            await savePref.mutateAsync({
              key: HOME_FAVORITES_PREF_KEY,
              value: keepHiddenFavorites(ids, saved, visibleIds),
            });
          }}
          onClose={() => setEditing(false)}
          onReturnFocus={returnFocus}
        />
      ) : null}
    </section>
  );
};

export default LauncherFavorites;
