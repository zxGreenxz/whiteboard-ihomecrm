import { canUse, type PermsLike } from '@/lib/permissionCheck';
import type { ActionKey } from '@/lib/permissions';
import type { BoardFace, RoomState, TileForm, TileId, TileSize } from './types';

/** Một trang đứng sau ô: trang đầu tiên người xem có quyền sẽ mở trong khung nổi. */
export interface TileTarget {
  path: string;
  title: string;
  /** Bỏ trống khi trang không gác bằng quyền theo mục mà bằng cổng riêng (`TileSpec.gate`). */
  module?: string;
  action?: ActionKey;
}

/** Điều kiện ngoài quyền theo mục: xem được cả đội, thấy sổ quỹ của cả công ty, và Trung tâm mạng có bật ở bản đang chạy. */
export interface TileGates {
  team: boolean;
  everyBook: boolean;
  network: boolean;
}

/** Tên hai mặt: `title` trên đầu bảng, `short` ở chỗ hẹp. */
export const FACE_NAMES: Record<BoardFace, { title: string; short: string }> = {
  phong: { title: 'Phòng và tháng này', short: 'Phòng, tháng này' },
  quy: { title: 'Quỹ và vận hành', short: 'Quỹ, vận hành' },
};

export type TileTone = 'toi' | 'trang' | 'nhat';

export interface TileSpec {
  id: TileId;
  face: BoardFace;
  title: string;
  /** Vài chữ dưới tên ô trong danh sách «Có thể thêm». */
  brief: string;
  /** Chữ đi liền sau con số ở nửa dưới: «10 phòng đang trống». */
  now: string;
  /** Màu tình trạng phòng đứng trước tên ô, cùng màu với sơ đồ phòng. */
  marker?: RoomState;
  /** Giải thích một câu trong ngăn xem nhanh: con số này đếm cái gì. */
  meaning: string;
  meaningWhenSeparated?: string;
  tone: TileTone;
  /** Dạng đầu tiên là dạng mặc định. */
  forms: readonly TileForm[];
  /** Theo tháng đang chọn, hay luôn là «bây giờ». */
  monthly: boolean;
  /** Quyền đọc số liệu; đủ một trong các quyền này là thấy ô, trừ khi `readsAll`. */
  reads: readonly { module: string; action: ActionKey }[];
  /** Phải có ĐỦ mọi quyền trong `reads`. */
  readsAll?: true;
  gate?: keyof TileGates;
  targets: readonly TileTarget[];
}

const SALE_PAGE: TileTarget = { path: '/sale-phong', title: 'Sale phòng', module: 'sale_phong', action: 'view' };
const ROOMS_PAGE: TileTarget = { path: '/rooms', title: 'Phòng', module: 'rooms', action: 'view' };
const DEPOSITS_PAGE: TileTarget = { path: '/deposits', title: 'Cọc', module: 'deposits', action: 'view' };
const PAY_PAGE: TileTarget = { path: '/thanh-toan', title: 'Thanh toán', module: 'thu_tien', action: 'collect' };
const SALARY_READS = [
  { module: 'salary', action: 'lock' as const },
  { module: 'salary', action: 'manage_salary' as const },
  { module: 'salary', action: 'distribute' as const },
];
const INVENTORY_READS = [
  { module: 'sale_phong', action: 'view' as const },
  { module: 'rooms', action: 'view' as const },
];

export const TILE_CATALOG: Record<TileId, TileSpec> = {
  'phong-trong': {
    id: 'phong-trong', face: 'phong', title: 'Phòng trống',
    brief: 'Chưa có khách ở, chưa ai giữ chỗ', now: 'phòng đang trống', marker: 'trong', tone: 'toi', monthly: false,
    meaning: 'Phòng chưa có khách ở, chưa ai giữ chỗ và không bị khoá tạm.',
    forms: ['the-phong', 'thanh-toa', 'so-do', 'con-so'],
    reads: INVENTORY_READS, targets: [SALE_PAGE, ROOMS_PAGE],
  },
  'tien-mat': {
    id: 'tien-mat', face: 'phong', title: 'Tiền bị mất',
    brief: 'Tổng giá thuê một tháng của phòng trống', now: 'mỗi tháng', tone: 'trang', monthly: false,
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
    id: 'cho-thue', face: 'phong', title: 'Phòng cho thuê trong tháng',
    brief: 'Hợp đồng ký mới, không tính gia hạn', now: 'phòng', marker: 'dang-o', tone: 'nhat', monthly: true,
    meaning: 'Phòng có hợp đồng ký mới trong tháng, không tính gia hạn.',
    forms: ['cot-thang', 'the-phong', 'con-so'],
    reads: [{ module: 'contracts', action: 'view' }],
    targets: [{ path: '/contracts', title: 'Hợp đồng', module: 'contracts', action: 'view' }],
  },
  'cho-coc': {
    id: 'cho-coc', face: 'phong', title: 'Phòng chờ cọc',
    brief: 'Đã giữ cho khách, chưa đủ tiền cọc', now: 'phòng đang chờ', marker: 'cho-coc', tone: 'trang', monthly: false,
    meaning: 'Phòng đã giữ hoặc khoá cho khách nhưng chưa nhận đủ tiền cọc.',
    forms: ['the-phong', 'danh-sach', 'con-so'],
    reads: [{ module: 'deposits', action: 'view' }], targets: [DEPOSITS_PAGE],
  },
  'cho-ky': {
    id: 'cho-ky', face: 'phong', title: 'Phòng chờ ký hợp đồng',
    brief: 'Đã nhận cọc, chưa lập hợp đồng', now: 'phòng đang chờ', marker: 'cho-ky', tone: 'trang', monthly: false,
    meaning: 'Phòng đã nhận cọc giữ chỗ nhưng chưa lập hợp đồng.',
    forms: ['danh-sach', 'the-phong', 'con-so'],
    reads: [{ module: 'deposits', action: 'view' }], targets: [DEPOSITS_PAGE],
  },
  'bo-coc': {
    id: 'bo-coc', face: 'phong', title: 'Phòng bỏ cọc',
    brief: 'Khách bỏ cọc trong tháng', now: 'phòng trong tháng', tone: 'nhat', monthly: true,
    meaning: 'Khách bỏ cọc trong tháng, gồm cả bỏ hợp đồng và bỏ giữ chỗ.',
    forms: ['con-so', 'the-phong', 'danh-sach'],
    reads: [{ module: 'deposits', action: 'view' }], targets: [DEPOSITS_PAGE],
  },
  'het-han': {
    id: 'het-han', face: 'phong', title: 'Hợp đồng sắp hết hạn',
    brief: 'Trong 30 ngày tới, cộng đã quá hạn', now: 'hợp đồng', tone: 'trang', monthly: false,
    meaning: 'Hợp đồng hết hạn trong 30 ngày tới, cộng hợp đồng đã quá hạn mà chưa gia hạn hay thanh lý.',
    forms: ['truc-ngay', 'danh-sach', 'the-phong', 'con-so'],
    reads: [{ module: 'contracts', action: 'view' }],
    targets: [
      { path: '/contracts', title: 'Hợp đồng', module: 'contracts', action: 'view' },
      { path: '/reports/real-estate/expiring', title: 'Hợp đồng sắp hết hạn', module: 'reports_real_estate', action: 'expiring' },
    ],
  },
  'chua-thu': {
    id: 'chua-thu', face: 'phong', title: 'Phòng chưa thu tiền',
    brief: 'Có hoá đơn tháng này, chưa thu đủ', now: 'phòng còn thiếu', tone: 'trang', monthly: true,
    meaning: 'Mỗi phòng chỉ tính một lần trong tổng, kể cả khi có nhiều hợp đồng còn nợ.',
    forms: ['vong', 'tien-do', 'thanh-toa', 'the-phong', 'con-so'],
    reads: [{ module: 'thu_tien', action: 'view' }],
    targets: [{ path: '/thu-tien', title: 'Thu tiền', module: 'thu_tien', action: 'view' }],
  },
  'phieu-duyet': {
    id: 'phieu-duyet', face: 'phong', title: 'Phiếu chưa chi',
    brief: 'Phiếu chi đã lập nhưng chưa chi', now: 'phiếu chưa chi', tone: 'nhat', monthly: false,
    meaning: 'Phiếu chi đã lập nhưng chưa chi, tính mọi tháng.',
    forms: ['con-so', 'danh-sach'],
    reads: [{ module: 'income_expenses', action: 'view' }],
    targets: [{
      path: '/income-expense', title: 'Phiếu thu chi',
      module: 'income_expenses', action: 'view',
    }],
  },
  'chi-phi': {
    id: 'chi-phi', face: 'phong', title: 'Chi phí chưa trả',
    brief: 'Điện, nước, internet, vệ sinh, bảo trì', now: 'còn phải trả', tone: 'trang', monthly: true,
    meaning: 'Điện, nước, internet, quản lý, vệ sinh, rác, công an, thang máy và bảo trì của tháng còn chưa chi.',
    forms: ['tung-loai', 'thanh-toa', 'con-so'],
    reads: [{ module: 'thu_tien', action: 'collect' }], targets: [PAY_PAGE],
  },
  'chu-nha': {
    id: 'chu-nha', face: 'phong', title: 'Chưa trả chủ nhà',
    brief: 'Tiền nhà của tháng chưa trả', now: 'còn phải trả', tone: 'nhat', monthly: true,
    meaning: 'Tiền nhà của tháng chưa trả cho chủ toà.',
    forms: ['tien-do', 'danh-sach', 'vong', 'con-so'],
    reads: [{ module: 'thu_tien', action: 'collect' }], targets: [PAY_PAGE],
  },
  'tien-quy': {
    id: 'tien-quy', face: 'quy', title: 'Tiền trong quỹ',
    brief: 'Số dư các sổ và khoản sắp phải trả', now: 'đang có', tone: 'toi', monthly: false,
    meaning: 'Số dư hiện tại của các sổ quỹ bạn được xem: tài khoản, tiền mặt và sổ của từng quản lý. Số này không chia theo toà.',
    meaningWhenSeparated: 'Số lớn là tiền công ty trong các sổ bạn được xem. Tiền giữ hộ chủ nhà được tách riêng. Số này không chia theo toà.',
    forms: ['so-quy', 'danh-sach', 'con-so'],
    reads: [{ module: 'cashbooks', action: 'view' }],
    targets: [{ path: '/finance/cashbooks', title: 'Sổ quỹ', module: 'cashbooks', action: 'view' }],
  },
  'dang-cam': {
    id: 'dang-cam', face: 'quy', title: 'Quản lý đang cầm tiền',
    brief: 'Tiền đã thu, chưa bàn giao', now: 'chưa bàn giao', tone: 'trang', monthly: false,
    meaning: 'Số dư sổ tiền mặt của từng quản lý, là tiền đã thu mà chưa bàn giao về công ty. Luôn tính cả công ty.',
    // Người chỉ thấy sổ của nhóm mình không biết sổ nào của chủ, nên sẽ tính cả tiền của chủ là tiền quản lý cầm.
    forms: ['danh-sach', 'con-so'], gate: 'everyBook',
    reads: [{ module: 'reports_finance', action: 'handover_report' }],
    targets: [{ path: '/reports/finance/ban-giao', title: 'Bàn giao tiền', module: 'reports_finance', action: 'handover_report' }],
  },
  luong: {
    id: 'luong', face: 'quy', title: 'Lương chưa trả',
    brief: 'Lương của tháng liền trước', now: 'chưa trả', tone: 'nhat', monthly: true,
    meaning: 'Lương của tháng liền trước tháng đang xem còn phải trả cho từng quản lý. Người chưa chốt lương thì là số tạm tính.',
    forms: ['tien-do', 'danh-sach', 'con-so'],
    reads: SALARY_READS, targets: SALARY_READS.map((need) => ({ path: '/finance/salary', title: 'Bảng lương', ...need })),
  },
  'cho-quyet-toan': {
    id: 'cho-quyet-toan', face: 'quy', title: 'Khách trả phòng chờ quyết toán',
    brief: 'Đã trả phòng, chưa quyết toán', now: 'khách', tone: 'trang', monthly: false,
    meaning: 'Khách đã trả phòng nhưng công ty chưa quyết toán. Số tiền phải trả lại chỉ có sau khi quyết toán.',
    forms: ['danh-sach', 'thanh-toa', 'the-phong', 'con-so'],
    reads: [{ module: 'contracts', action: 'view' }],
    targets: [{ path: '/contracts?tab=exits', title: 'Hợp đồng', module: 'contracts', action: 'view' }],
  },
  'no-cu': {
    id: 'no-cu', face: 'quy', title: 'Khách nợ từ các tháng trước',
    brief: 'Hoá đơn tháng trước chưa đóng đủ', now: 'còn nợ', tone: 'trang', monthly: false,
    meaning: 'Hoá đơn của các tháng trước mà khách chưa đóng đủ. Nợ đã dồn sang hoá đơn sau chỉ tính một lần, ở tháng phát sinh.',
    forms: ['cot-thang', 'danh-sach', 'thanh-toa', 'con-so'],
    reads: [{ module: 'thu_tien', action: 'view' }],
    targets: [{ path: '/thu-tien', title: 'Thu tiền', module: 'thu_tien', action: 'view' }],
  },
  'loi-nhuan': {
    id: 'loi-nhuan', face: 'quy', title: 'Lợi nhuận trong tháng',
    brief: 'Doanh thu trừ chi phí, tạm tính', now: 'tạm tính', tone: 'nhat', monthly: true,
    meaning: 'Doanh thu trừ chi phí của từng toà trong tháng đang xem. Chưa gồm chi phí chung của công ty, lương quản lý và phiếu chưa duyệt, nên có thể lệch trang Báo cáo lợi nhuận.',
    meaningWhenSeparated: 'Số lớn là doanh thu trừ chi phí các toà và phần chủ nhà trong tháng. Chưa gồm chi phí chung của công ty, lương quản lý và phiếu chưa duyệt, nên có thể lệch trang Báo cáo lợi nhuận.',
    forms: ['thu-chi', 'danh-sach', 'con-so'], readsAll: true,
    reads: [
      { module: 'reports_finance', action: 'profit_distribution' },
      { module: 'shareholder_profit', action: 'view_building_totals' },
    ],
    targets: [{
      path: '/reports/finance/profit-distribution?tab=report', title: 'Báo cáo lợi nhuận',
      module: 'reports_finance', action: 'profit_distribution',
    }],
  },
  'chua-ghi-so': {
    id: 'chua-ghi-so', face: 'quy', title: 'Chưa ghi điện nước',
    brief: 'Công tơ chưa có chỉ số trong tháng', now: 'công tơ', tone: 'trang', monthly: true,
    meaning: 'Công tơ đang dùng mà tháng đang xem chưa có chỉ số, tính cả công tơ của phòng trống.',
    forms: ['vong', 'thanh-toa', 'danh-sach', 'con-so'],
    reads: [{ module: 'meter_readings', action: 'view' }],
    targets: [{ path: '/meter-readings', title: 'Ghi chỉ số', module: 'meter_readings', action: 'view' }],
  },
  'chua-lap-hd': {
    id: 'chua-lap-hd', face: 'quy', title: 'Chưa lập hoá đơn',
    brief: 'Phòng đang ở chưa có hoá đơn', now: 'phòng', tone: 'nhat', monthly: true,
    meaning: 'Phòng đang có hợp đồng mà tháng đang xem chưa có hoá đơn tiền phòng.',
    forms: ['thanh-toa', 'the-phong', 'vong', 'con-so'],
    reads: [{ module: 'invoices', action: 'view' }],
    targets: [{ path: '/invoices', title: 'Hoá đơn', module: 'invoices', action: 'view' }],
  },
  'qua-han': {
    id: 'qua-han', face: 'quy', title: 'Việc quá hạn',
    brief: 'Quá ngày hẹn mà chưa xong', now: 'việc', tone: 'trang', monthly: false,
    meaning: 'Việc đã giao, qua ngày hẹn mà chưa xong. Việc đang tạm hoãn thì không tính.',
    forms: ['danh-sach', 'thanh-toa', 'con-so'],
    reads: [{ module: 'tasks', action: 'view' }],
    targets: [{ path: '/tasks', title: 'Công việc', module: 'tasks', action: 'view' }],
  },
  'mat-mang': {
    id: 'mat-mang', face: 'quy', title: 'Toà mất mạng',
    brief: 'Bộ phát mạng chính không trả lời', now: 'toà', tone: 'nhat', monthly: false, gate: 'network',
    meaning: 'Toà mà bộ phát mạng chính không trả lời Trung tâm mạng.',
    forms: ['khoi-toa', 'danh-sach', 'con-so'],
    reads: [{ module: 'network_center', action: 'view' }],
    targets: [{ path: '/network-center', title: 'Trung tâm mạng', module: 'network_center', action: 'view' }],
  },
  'diem-danh': {
    id: 'diem-danh', face: 'quy', title: 'Quản lý điểm danh',
    brief: 'Ai có lịch làm mà chưa điểm danh', now: 'người chưa điểm danh', tone: 'trang', monthly: false, gate: 'team',
    meaning: 'Quản lý có lịch làm hôm nay mà chưa có ngày công. Người nghỉ phép không tính là thiếu. Luôn tính cả công ty.',
    forms: ['danh-sach', 'tien-do', 'con-so'],
    reads: [], targets: [{ path: '/my-day/team', title: 'Hôm nay của cả đội' }],
  },
  'vat-tu': {
    id: 'vat-tu', face: 'quy', title: 'Vật tư sắp hết',
    brief: 'Còn dưới mức phải đặt thêm', now: 'loại', tone: 'nhat', monthly: false,
    meaning: 'Vật tư còn trong kho bằng hoặc dưới mức phải đặt thêm. Luôn tính cả công ty.',
    forms: ['danh-sach', 'con-so'],
    reads: [{ module: 'materials', action: 'view' }],
    targets: [{ path: '/materials', title: 'Kho vật tư', module: 'materials', action: 'view' }],
  },
};

const ANY_SIZE: readonly TileSize[] = ['nho', 'rong', 'cao', 'lon'];
/** Cỡ ô chứa nổi mỗi dạng. Sơ đồ từng phòng và hình quỹ cần ô lớn nhất. */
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
  'so-quy': ['lon'],
  'thu-chi': ANY_SIZE,
  'khoi-toa': ANY_SIZE,
  'con-so': ANY_SIZE,
};

export const FORM_LABELS: Record<TileForm, string> = {
  'so-do': 'Sơ đồ phòng',
  'thanh-toa': 'Thanh theo toà',
  'cot-thang': 'Cột theo tháng',
  'the-phong': 'Thẻ phòng',
  'danh-sach': 'Danh sách',
  'tien-do': 'Thanh tiến độ',
  vong: 'Vòng tiến độ',
  'tung-loai': 'Từng loại phí',
  'truc-ngay': 'Trục ngày',
  'so-quy': 'Theo người giữ',
  'thu-chi': 'Thu và chi',
  'khoi-toa': 'Khối theo toà',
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

const reaches = (perms: PermsLike, target: TileTarget): boolean =>
  !target.module || !target.action || canUse(perms, target.module, target.action);

export function canSeeTile(perms: PermsLike, id: TileId, gates: TileGates): boolean {
  const { gate, reads, readsAll } = TILE_CATALOG[id];
  if (gate && !gates[gate]) return false;
  const has = (need: { module: string; action: ActionKey }) => canUse(perms, need.module, need.action);
  const readable = readsAll || reads.length === 0 ? reads.every(has) : reads.some(has);
  return readable && tileTarget(perms, id) !== null;
}

export function tileTarget(perms: PermsLike, id: TileId): TileTarget | null {
  return TILE_CATALOG[id].targets.find((target) => reaches(perms, target)) ?? null;
}
