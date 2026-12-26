/** Mở trang nào trong khung nổi, và đặt sẵn bộ lọc của trang đó cho khớp ô vừa bấm. */
import { EMPTY_INCOME_EXPENSE_FILTERS } from '@/hooks/income-expenses/types';
import { resolveNotificationUrl } from '@/lib/notificationRoutes';
import type { PermsLike } from '@/lib/permissionCheck';
import { locTheoTrangThai } from '@/lib/thuChi/boLoc';
import { shiftMonth } from './format';
import { TILE_CATALOG, tileTarget } from './tileCatalog';
import { TILE_IDS, type BoardScope, type TileId, type TileModel } from './types';

export interface FramePlan {
  tileId: TileId;
  path: string;
  title: string;
}

/** Tham số trên thanh địa chỉ: `?mo=<ô>` và, khi mở thẳng một hồ sơ, `&trang=<đường dẫn>`. */
export const FRAME_TILE_PARAM = 'mo';
export const FRAME_PATH_PARAM = 'trang';

/** Chỉ nhận đường dẫn trong app; mọi thứ khác (địa chỉ ngoài, `//máy-lạ`) coi như không có. */
export function safeAppPath(value: string | null): string | null {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  return value;
}

/**
 * Hồ sơ riêng của một dòng, chỉ khi người xem vào được trang đó. Thiếu quyền mà vẫn mở thì trang tự đá về «/»,
 * khung đóng ngay và trông như nút hỏng; nơi gọi mở trang chính của ô thay vào.
 */
export function openablePath(path: string | undefined, perms: PermsLike): string | null {
  return path && resolveNotificationUrl(path, perms) === path ? path : null;
}

/** Các trang «nhà»: tới đây từ trong khung nghĩa là người dùng muốn quay về bảng. */
export function isBoardPath(pathname: string): boolean {
  return pathname === '/' || pathname === '/dashboard' || pathname === '/bang-chinh';
}

export function readFrame(params: URLSearchParams, perms: PermsLike): FramePlan | null {
  const tileId = TILE_IDS.find((id) => id === params.get(FRAME_TILE_PARAM));
  if (!tileId) return null;
  const target = tileTarget(perms, tileId);
  const path = safeAppPath(params.get(FRAME_PATH_PARAM));
  if (path) return { tileId, path, title: TILE_CATALOG[tileId].title };
  return target ? { tileId, path: target.path, title: target.title } : null;
}

/**
 * Bộ lọc các trang đang giữ trong sessionStorage (`usePersistedState`). Bấm ô «Phòng chưa thu tiền»
 * của tháng 11 thì trang Thu tiền phải mở đúng tháng 11, đúng nhóm chưa thu.
 */
export function filtersFor(tileId: TileId, scope: BoardScope, model: TileModel | null): Record<string, unknown> {
  const only = scope.selectedIds.length === 1 ? scope.selectedIds[0] : undefined;
  // `undefined` là gỡ bộ lọc đó: còn sót một ô tìm kiếm cũ là trang hiện thiếu mà không ai rõ vì sao.
  const deposits = {
    'flt:deposits:buildingIds': scope.selectedIds, 'flt:deposits:status': undefined, 'flt:deposits:search': undefined,
    'flt:deposits:onlyShort': undefined, 'flt:deposits:mfilter': undefined,
  };
  const contracts = (stat: 'ALL' | 'EXPIRED' | 'EXPIRING') => ({
    'flt:contracts:stat': stat, 'flt:contracts:lifecycle': 'ACTIVE', 'flt:contracts:buildingIds': scope.selectedIds,
    'flt:contracts:month': undefined, 'flt:contracts:room': undefined, 'flt:contracts:search': undefined,
    'flt:contracts-mb:stat': stat, 'flt:contracts-mb:buildingId': only,
    'flt:contracts-mb:roomName': undefined, 'flt:contracts-mb:search': undefined,
  });
  switch (tileId) {
    case 'chua-thu':
      return {
        'flt:thu-tien:month': scope.month, 'flt:thu-tien:status': 'unpaid', 'flt:thu-tien:time': 'all',
        'flt:thu-tien:buildingId': only,
      };
    case 'chi-phi':
      return { 'flt:thu-tien:month': scope.month, 'flt:thu-tien:fee-cat': 'overview', 'flt:thu-tien:fee-bld': only };
    case 'chu-nha':
      return { 'flt:thu-tien:month': scope.month, 'flt:thu-tien:fee-cat': 'tien_nha', 'flt:thu-tien:fee-bld': only };
    case 'cho-coc':
    case 'cho-ky':
      return { ...deposits, 'flt:deposits:view': 'work', 'flt:deposits:mview': 'work' };
    case 'bo-coc':
      return { ...deposits, 'flt:deposits:view': 'ledger', 'flt:deposits:tab': 'refunds' };
    case 'cho-thue':
      return contracts('ALL');
    case 'het-han':
      return contracts(model?.overdue ? 'EXPIRED' : 'EXPIRING');
    case 'tien-mat':
      return { 'flt:rpt-vacant-rooms:buildingId': only, 'flt:rpt-vacant-rooms:floorId': undefined };
    case 'phong-trong':
      // Trang Sale phòng xếp phòng đang chuẩn bị vào nhóm riêng: có phòng như vậy thì mở nhóm rộng hơn cho đủ.
      return {
        'flt:sale-phong:status': model?.preparing ? 'open' : 'free', 'flt:sale-phong:building': only, 'flt:sale-phong:search': undefined,
      };
    case 'phieu-duyet': {
      // Đặt trọn bộ lọc chứ không mở bằng `?approval_status=`: tham số đó giữ nguyên toà, ngày, người lập đang lọc dở.
      const filters = { ...EMPTY_INCOME_EXPENSE_FILTERS, ...locTheoTrangThai('CHUA_CHI'), building_ids: scope.selectedIds };
      return Object.fromEntries(['flt:income-expense', 'flt:income-expense-mb'].flatMap((page) => [
        [`${page}:filters`, filters], [`${page}:search`, undefined], [`${page}:viewMode`, undefined],
      ]));
    }
    case 'tien-quy':
      return { 'flt:cashbooks:searchQuery': undefined, 'flt:cashbooks:search': undefined };
    case 'dang-cam':
      return { 'flt:rpt-ban-giao:dateRange': undefined };
    case 'luong':
      return { 'flt:salary-manager:period': `${shiftMonth(scope.month, -1)}-01`, 'flt:salary-manager:tab': 'overview', 'flt:salary-manager:person': undefined };
    case 'cho-quyet-toan':
      // Máy tính mở thẳng thẻ quyết toán (`?tab=exits`). Điện thoại không có thẻ đó: khách chờ nằm trong nhóm Đã thanh lý.
      return { ...contracts('ALL'), 'flt:contracts-mb:stat': 'TERMINATED' };
    case 'no-cu': {
      // Trang Thu tiền xem từng tháng một: mở tháng cũ gần nhất còn nợ.
      const newest = model?.trend?.filter((point) => point.value > 0).at(-1)?.month;
      return {
        'flt:thu-tien:month': newest && /^\d{4}-\d{2}$/.test(newest) ? newest : shiftMonth(scope.today.slice(0, 7), -1),
        'flt:thu-tien:status': 'unpaid', 'flt:thu-tien:time': 'all', 'flt:thu-tien:buildingId': only,
      };
    }
    case 'loi-nhuan': {
      const [year, month] = scope.month.split('-');
      return {
        'flt:rpt-profit-dist:month': `${month}-${year}`, 'flt:rpt-profit-dist-mb:ym': { m: Number(month), y: Number(year) },
        ...Object.fromEntries(['flt:rpt-profit-dist', 'flt:rpt-profit-dist-mb'].flatMap((page) => [
          [`${page}:buildingIds`, scope.selectedIds], [`${page}:pnlOnly`, undefined], [`${page}:accrualMode`, undefined],
        ])),
        'flt:rpt-profit-dist:roomId': undefined, 'flt:rpt-profit-dist:voucherType': undefined,
      };
    }
    case 'chua-ghi-so':
      return { 'flt:meter-readings:filters': { month: scope.month, building_id: only ?? null } };
    case 'chua-lap-hd':
      return {
        'flt:invoices:filters': { billing_month: scope.month, ...(scope.selectedIds.length ? { building_ids: scope.selectedIds } : {}) },
        'flt:invoices:search': undefined, 'flt:invoices-mb:search': undefined, 'flt:invoices-mb:buildingId': only,
        'flt:invoices-mb:roomName': undefined, 'flt:invoices-mb:stat': undefined, 'flt:invoices-mb:method': undefined,
      };
    case 'qua-han':
      return Object.fromEntries(['flt:tasks', 'flt:tasks-mb'].flatMap((page) => [
        [`${page}:status`, 'IN_PROGRESS'], [`${page}:filters`, undefined], [`${page}:applied`, undefined],
        [`${page}:search`, undefined], [`${page}:tab`, undefined],
      ]));
    case 'mat-mang':
    case 'diem-danh':
      return {};
    case 'vat-tu':
      return { 'flt:materials:stockTab': 'low', 'flt:materials:search': undefined, 'flt:materials:category': undefined };
  }
}

/** Bộ lọc gốc cất ở đây suốt lúc khung đang mở, để bấm F5 giữa chừng vẫn trả lại được. */
const KEPT_FILTERS = 'bang-chinh:bo-loc-goc';

function putBack(): void {
  const kept = sessionStorage.getItem(KEPT_FILTERS);
  if (kept === null) return;
  sessionStorage.removeItem(KEPT_FILTERS);
  for (const [key, value] of Object.entries(JSON.parse(kept) as Record<string, string | null>)) {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  }
}

/**
 * Đặt bộ lọc trước khi trang dựng, trả về hàm trả lại đúng bộ lọc cũ khi đóng khung: xem nhanh từ
 * bảng không được làm mất bộ lọc người dùng đang để ở trang thật. Gọi lại nhiều lần vẫn nhớ đúng bản gốc.
 */
export function primeFilters(filters: Record<string, unknown>): () => void {
  let kept = '';
  try {
    putBack();
    kept = JSON.stringify(Object.fromEntries(Object.keys(filters).map((key) => [key, sessionStorage.getItem(key)])));
    sessionStorage.setItem(KEPT_FILTERS, kept);
    for (const [key, value] of Object.entries(filters)) {
      if (value === undefined) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify(value));
    }
  } catch { /* Bộ nhớ phiên bị chặn: trang mở với bộ lọc mặc định của nó. */ }
  return () => {
    // Khung khác đã kịp mở và cất bản gốc của nó thì để khung đó tự trả lại.
    try { if (sessionStorage.getItem(KEPT_FILTERS) === kept) putBack(); } catch { /* Như trên. */ }
  };
}
