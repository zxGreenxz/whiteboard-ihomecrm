import { canUse, type PermsLike } from '@/lib/permissionCheck';
import type { ActionKey } from '@/lib/permissions';
import type { RoomState, TileForm, TileId, TileSize } from './types';

/** Một trang đứng sau ô: trang đầu tiên người xem có quyền sẽ mở trong khung nổi. */
export interface TileTarget {
  path: string;
  title: string;
  module: string;
  action: ActionKey;
}

export type TileTone = 'toi' | 'trang' | 'nhat';

export interface TileSpec {
  id: TileId;
  title: string;
  /** Chữ đi liền sau con số ở nửa dưới: «10 phòng đang trống». */
  now: string;
  /** Màu tình trạng phòng đứng trước tên ô, cùng màu với sơ đồ phòng. */
  marker?: RoomState;
  /** Giải thích một câu trong khung chi tiết: con số này đếm cái gì. */
  meaning: string;
  tone: TileTone;
  /** Dạng đầu tiên là dạng mặc định, và phải đứng được trong đúng một ô. */
  forms: readonly TileForm[];
  /** Theo tháng đang chọn, hay luôn là «bây giờ». */
  monthly: boolean;
  /** Quyền đọc số liệu; đủ một trong các quyền này là thấy ô. */
  reads: readonly { module: string; action: ActionKey }[];
  targets: readonly TileTarget[];
}

const SALE_PAGE: TileTarget = { path: '/sale-phong', title: 'Sale phòng', module: 'sale_phong', action: 'view' };
const ROOMS_PAGE: TileTarget = { path: '/rooms', title: 'Phòng', module: 'rooms', action: 'view' };
const DEPOSITS_PAGE: TileTarget = { path: '/deposits', title: 'Cọc', module: 'deposits', action: 'view' };
const PAY_PAGE: TileTarget = { path: '/thanh-toan', title: 'Thanh toán', module: 'thu_tien', action: 'collect' };
const INVENTORY_READS = [
  { module: 'sale_phong', action: 'view' as const },
  { module: 'rooms', action: 'view' as const },
];

export const TILE_CATALOG: Record<TileId, TileSpec> = {
  'phong-trong': {
    id: 'phong-trong', title: 'Phòng trống', now: 'phòng đang trống', marker: 'trong', tone: 'toi', monthly: false,
    meaning: 'Phòng chưa có khách ở, chưa ai giữ chỗ và không bị khoá tạm.',
    forms: ['the-phong', 'thanh-toa', 'so-do', 'con-so'],
    reads: INVENTORY_READS, targets: [SALE_PAGE, ROOMS_PAGE],
  },
  'tien-mat': {
    id: 'tien-mat', title: 'Tiền bị mất', now: 'mỗi tháng', tone: 'trang', monthly: false,
    meaning: 'Tổng giá niêm yết một tháng của các phòng đang trống.',
    forms: ['thanh-toa', 'danh-sach', 'con-so'],
    reads: INVENTORY_READS,
    targets: [
      { path: '/reports/real-estate/vacant', title: 'Phòng trống theo toà', module: 'reports_real_estate', action: 'vacant_rooms' },
      { path: '/reports/real-estate/occupancy', title: 'Tỷ lệ lấp đầy', module: 'reports_real_estate', action: 'occupancy' },
      SALE_PAGE, ROOMS_PAGE,
    ],
  },
  'cho-thue': {
    id: 'cho-thue', title: 'Phòng cho thuê trong tháng', now: 'phòng', marker: 'dang-o', tone: 'nhat', monthly: true,
    meaning: 'Phòng có hợp đồng ký mới trong tháng, không tính gia hạn.',
    forms: ['cot-thang', 'the-phong', 'con-so'],
    reads: [{ module: 'contracts', action: 'view' }],
    targets: [{ path: '/contracts', title: 'Hợp đồng', module: 'contracts', action: 'view' }],
  },
  'cho-coc': {
    id: 'cho-coc', title: 'Phòng chờ cọc', now: 'phòng đang chờ', marker: 'cho-coc', tone: 'trang', monthly: false,
    meaning: 'Phòng đã giữ hoặc khoá cho khách nhưng chưa nhận đủ tiền cọc.',
    forms: ['the-phong', 'danh-sach', 'con-so'],
    reads: [{ module: 'deposits', action: 'view' }], targets: [DEPOSITS_PAGE],
  },
  'cho-ky': {
    id: 'cho-ky', title: 'Phòng chờ ký hợp đồng', now: 'phòng đang chờ', marker: 'cho-ky', tone: 'trang', monthly: false,
    meaning: 'Phòng đã nhận cọc giữ chỗ nhưng chưa lập hợp đồng.',
    forms: ['danh-sach', 'the-phong', 'con-so'],
    reads: [{ module: 'deposits', action: 'view' }], targets: [DEPOSITS_PAGE],
  },
  'bo-coc': {
    id: 'bo-coc', title: 'Phòng bỏ cọc', now: 'phòng trong tháng', tone: 'nhat', monthly: true,
    meaning: 'Khách bỏ cọc trong tháng, gồm cả bỏ hợp đồng và bỏ giữ chỗ.',
    forms: ['con-so', 'the-phong', 'danh-sach'],
    reads: [{ module: 'deposits', action: 'view' }], targets: [DEPOSITS_PAGE],
  },
  'het-han': {
    id: 'het-han', title: 'Hợp đồng sắp hết hạn', now: 'hợp đồng', tone: 'trang', monthly: false,
    meaning: 'Hợp đồng hết hạn trong 30 ngày tới, cộng hợp đồng đã quá hạn mà chưa gia hạn hay thanh lý.',
    forms: ['truc-ngay', 'danh-sach', 'the-phong', 'con-so'],
    reads: [{ module: 'contracts', action: 'view' }],
    targets: [
      { path: '/contracts', title: 'Hợp đồng', module: 'contracts', action: 'view' },
      { path: '/reports/real-estate/expiring', title: 'Hợp đồng sắp hết hạn', module: 'reports_real_estate', action: 'expiring' },
    ],
  },
  'chua-thu': {
    id: 'chua-thu', title: 'Phòng chưa thu tiền', now: 'phòng còn thiếu', tone: 'trang', monthly: true,
    meaning: 'Phòng có hoá đơn trong tháng mà chưa thu đủ.',
    forms: ['vong', 'tien-do', 'thanh-toa', 'the-phong', 'con-so'],
    reads: [{ module: 'thu_tien', action: 'view' }],
    targets: [{ path: '/thu-tien', title: 'Thu tiền', module: 'thu_tien', action: 'view' }],
  },
  'phieu-duyet': {
    id: 'phieu-duyet', title: 'Phiếu chờ duyệt', now: 'phiếu đang chờ', tone: 'nhat', monthly: false,
    meaning: 'Phiếu thu, phiếu chi đã lập nhưng chưa ai duyệt, tính mọi tháng.',
    forms: ['con-so', 'danh-sach'],
    reads: [{ module: 'income_expenses', action: 'view' }],
    targets: [{
      path: '/income-expense?approval_status=UNAPPROVED&layer=PENDING', title: 'Phiếu thu chi',
      module: 'income_expenses', action: 'view',
    }],
  },
  'chi-phi': {
    id: 'chi-phi', title: 'Chi phí chưa trả', now: 'còn phải trả', tone: 'trang', monthly: true,
    meaning: 'Điện, nước, internet, quản lý, vệ sinh, rác, công an, thang máy và bảo trì của tháng còn chưa chi.',
    forms: ['tung-loai', 'thanh-toa', 'con-so'],
    reads: [{ module: 'thu_tien', action: 'collect' }], targets: [PAY_PAGE],
  },
  'chu-nha': {
    id: 'chu-nha', title: 'Chưa trả chủ nhà', now: 'còn phải trả', tone: 'nhat', monthly: true,
    meaning: 'Tiền nhà của tháng chưa trả cho chủ toà.',
    forms: ['tien-do', 'danh-sach', 'vong', 'con-so'],
    reads: [{ module: 'thu_tien', action: 'collect' }], targets: [PAY_PAGE],
  },
};

const ANY_SIZE: readonly TileSize[] = ['nho', 'rong', 'cao', 'lon'];
/** Cỡ ô chứa nổi mỗi dạng. Sơ đồ vẽ từng phòng một nên chỉ vừa ô lớn nhất. */
export const FORM_SIZES: Record<TileForm, readonly TileSize[]> = {
  'so-do': ['lon'],
  'thanh-toa': ANY_SIZE,
  'cot-thang': ANY_SIZE,
  'danh-sach': ANY_SIZE,
  'tung-loai': ANY_SIZE,
  'the-phong': ANY_SIZE,
  'tien-do': ANY_SIZE,
  vong: ANY_SIZE,
  'truc-ngay': ANY_SIZE,
  'con-so': ANY_SIZE,
};

export const FORM_LABELS: Record<TileForm, string> = {
  'so-do': 'Sơ đồ phòng',
  'thanh-toa': 'Thanh theo toà',
  'cot-thang': 'Cột sáu tháng',
  'the-phong': 'Thẻ phòng',
  'danh-sach': 'Danh sách',
  'tien-do': 'Thanh tiến độ',
  vong: 'Vòng tiến độ',
  'tung-loai': 'Từng loại phí',
  'truc-ngay': 'Trục ngày',
  'con-so': 'Con số',
};

export const SIZE_LABELS: Record<TileSize, string> = { nho: 'Một ô', rong: 'Hai ô ngang', cao: 'Hai ô dọc', lon: 'Bốn ô' };

/** Số cột × số hàng trên lưới của bảng. */
export const SIZE_SPAN: Record<TileSize, { cols: 1 | 2; rows: 1 | 2 }> = {
  nho: { cols: 1, rows: 1 },
  cao: { cols: 1, rows: 2 },
  rong: { cols: 2, rows: 1 },
  lon: { cols: 2, rows: 2 },
};

export const isTall = (size: TileSize): boolean => SIZE_SPAN[size].rows === 2;

/** Dạng nào đặt hình BÊN PHẢI con số; các dạng còn lại nằm dưới con số. */
export function formBeside(form: TileForm, size: TileSize): boolean {
  if (!isTall(size)) return true;
  return size === 'lon' && (form === 'so-do' || form === 'vong');
}

export function fitSize(form: TileForm, size: TileSize): TileSize {
  const allowed = FORM_SIZES[form];
  return allowed.includes(size) ? size : allowed[0] ?? size;
}

export function canSeeTile(perms: PermsLike, id: TileId): boolean {
  return TILE_CATALOG[id].reads.some((need) => canUse(perms, need.module, need.action))
    && tileTarget(perms, id) !== null;
}

export function tileTarget(perms: PermsLike, id: TileId): TileTarget | null {
  return TILE_CATALOG[id].targets.find((target) => canUse(perms, target.module, target.action)) ?? null;
}
