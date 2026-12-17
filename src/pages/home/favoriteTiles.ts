/* =============================================================
   Mục hay dùng của Home launcher (mobile web-app + vỏ iOS cùng nạp trang này).

   Lựa chọn lưu ở `profiles.ui_preferences` (key bên dưới) qua
   useUiPreferences/useSetUiPreference ⇒ theo TỪNG NGƯỜI DÙNG và đồng bộ giữa
   trình duyệt, app đã cài, điện thoại khác. Giá trị là mảng `id` ô, đúng thứ tự
   hiển thị. Chưa từng lưu (không phải mảng) ⇒ dùng bộ mặc định.

   File này chỉ có phép tính thuần: không đọc quyền, không gọi mạng. Ô nào người
   dùng không còn quyền xem thì launcher đã lọc khỏi `visible` trước khi vào đây.
   ============================================================= */
import type { LauncherTile } from './launcherTiles';

/** Key trong profiles.ui_preferences. */
export const HOME_FAVORITES_PREF_KEY = 'home_favorites';

/** 2 hàng × 4 ô. */
export const HOME_FAVORITES_MAX = 8;

/**
 * Bộ mặc định theo thứ tự ưu tiên. Dài hơn 8 có chủ ý: người thiếu quyền vài
 * mục đầu vẫn được lấp đủ bằng các mục sau.
 */
export const DEFAULT_FAVORITE_IDS: readonly string[] = [
  'my-day',
  'thu-tien',
  'invoices',
  'meters',
  'contracts',
  'rooms',
  'customers',
  'chi-tieu',
  'cashbook',
  'sale-phong',
  'personal-tasks',
  'deposits',
  'map',
  'dashboard',
];

/**
 * Đọc giá trị đã lưu. `null` = chưa từng chọn (hoặc dữ liệu không phải mảng) ⇒
 * nơi gọi dùng bộ mặc định. Mảng rỗng là lựa chọn hợp lệ: người dùng đã bỏ hết.
 */
export function readSavedFavoriteIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item === 'string' && item) seen.add(item === 'tasks' ? 'my-day' : item);
  }
  return [...seen];
}

/** Các ô hiện trên dải, đúng thứ tự, tối đa HOME_FAVORITES_MAX; bỏ id lạ và ô không được xem. */
export function resolveFavoriteTiles(saved: string[] | null, visible: readonly LauncherTile[]): LauncherTile[] {
  const byId = new Map(visible.map((tile) => [tile.id, tile]));
  const out: LauncherTile[] = [];
  for (const id of saved ?? DEFAULT_FAVORITE_IDS) {
    const tile = byId.get(id);
    if (!tile || out.includes(tile)) continue;
    out.push(tile);
    if (out.length === HOME_FAVORITES_MAX) break;
  }
  return out;
}

/** Trần số id ghi lên máy chủ (bản nháp + mục đang ẩn) để dữ liệu không phình mãi. */
export const HOME_FAVORITES_STORED_MAX = 40;

/**
 * Giá trị ghi lên máy chủ = bản nháp + các mục ĐÃ LƯU mà lúc này người dùng không
 * thấy (đang ở công ty khác, quyền chưa nạp được, ô dành riêng chưa kịp hiện).
 * Tấm chọn chỉ bày ô đang thấy; ghi đúng bản nháp thì một lần «Lưu» lúc thiếu
 * quyền sẽ xoá hẳn các mục kia. Mục ẩn xếp sau bản nháp.
 *
 * Id lạ cũng giữ, có chủ ý: máy còn chạy bản web cũ chưa biết ô mới, lọc theo
 * danh mục của bản cũ là xoá mục người dùng vừa chọn trên máy khác.
 */
export function keepHiddenFavorites(
  draft: readonly string[],
  saved: readonly string[] | null,
  visibleIds: ReadonlySet<string>,
): string[] {
  const hidden = (saved ?? []).filter((id) => !visibleIds.has(id) && !draft.includes(id));
  return [...draft, ...hidden].slice(0, HOME_FAVORITES_STORED_MAX);
}

/** Thêm một mục vào cuối bản nháp; giữ nguyên nếu đã có hoặc đã đủ số ô. */
export function addFavorite(ids: readonly string[], id: string): string[] {
  if (ids.includes(id) || ids.length >= HOME_FAVORITES_MAX) return [...ids];
  return [...ids, id];
}

export function removeFavorite(ids: readonly string[], id: string): string[] {
  return ids.filter((x) => x !== id);
}

/** Đổi chỗ một mục với mục liền trước (-1) hoặc liền sau (+1); ở mép thì giữ nguyên. */
export function moveFavorite(ids: readonly string[], id: string, step: -1 | 1): string[] {
  const next = [...ids];
  const from = next.indexOf(id);
  const to = from + step;
  const other = next[to];
  if (from < 0 || other === undefined) return next;
  next[from] = other;
  next[to] = id;
  return next;
}
