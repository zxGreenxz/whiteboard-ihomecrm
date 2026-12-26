/**
 * Ngăn xem nhanh: mỗi dòng nói gì, nút của dòng ghi gì và mở ra đâu, lọc nhanh theo nhóm nào.
 * Không có React ở đây để kiểm thử được từng ô. Chữ trên nút phải đúng việc trang mở ra làm được, nên thiếu quyền thì
 * nút chỉ ghi «Xem…».
 */
import type { Notification } from '@/hooks/useNotifications';
import { dichThongBao, nhanHoThongBao } from '@/lib/notifications/notificationTarget';
import { canUse, type PermsLike } from '@/lib/permissionCheck';
import type { ActionKey } from '@/lib/permissions';
import { addDaysISO, formatISODayMonth } from '@/lib/vnDate';
import type { TileChange } from './changeTracker';
import { clockVN, formatCount, formatValue, fullMoney, shortMoney } from './format';
import { openablePath } from './framePlan';
import type { TileNotices } from './tileNotifications';
import type { TileId, TileModel, TileRow } from './types';

/** Mở trang của ô, hoặc một đường dẫn riêng, sao cho trang hiện đúng dòng vừa bấm. */
export interface OpenRequest {
  path?: string;
  /** Thu trang của ô về đúng một toà. */
  building?: string;
  /** Bộ lọc riêng của dòng, đè lên bộ lọc của ô (`filtersFor`). */
  filters?: Record<string, unknown>;
}

export interface RowAction {
  label: string;
  open: OpenRequest;
}

const SALE_PAGE = '/sale-phong';

const idOf = (row: TileRow): string => row.id.slice(row.id.lastIndexOf(':') + 1);

/** Hạng mục phí của một dòng: `fee:<toà>:<hạng mục>`, hoặc phiếu bảo trì. */
export const feeOf = (row: TileRow): string => (row.id.startsWith('work:') ? 'bao_tri' : idOf(row));

/** Trang Thanh toán gộp điện và nước vào một mục. */
const feePageOf = (fee: string): string => (fee === 'dien' || fee === 'nuoc' ? 'dien_nuoc' : fee);

/** Ô tìm của trang Sổ quỹ hỏng khi gặp dấu phẩy, ngoặc: lấy đoạn dài nhất của tên không có các dấu đó. */
const searchableName = (name: string): string =>
  name.split(/[,()"\\%]/).map((part) => part.trim()).sort((a, b) => b.length - a.length)[0] ?? name;

/** Bộ lọc để trang chính của ô mở đúng dòng, ngoài việc đã thu về toà của dòng. Bỏ trống: thu về toà là đủ. */
function filtersOf(tileId: TileId, row: TileRow): Record<string, unknown> | undefined {
  switch (tileId) {
    case 'phong-trong':
    case 'tien-mat':
      return { 'flt:sale-phong:status': 'all', 'flt:sale-phong:building': undefined, 'flt:sale-phong:search': row.label };
    case 'phieu-duyet':
      return row.code ? { 'flt:income-expense:search': row.code, 'flt:income-expense-mb:search': row.code } : undefined;
    case 'chi-phi':
    case 'chu-nha':
      return { 'flt:thu-tien:fee-cat': tileId === 'chu-nha' ? 'tien_nha' : feePageOf(feeOf(row)), 'flt:thu-tien:fee-bld': row.buildingId };
    case 'tien-quy': {
      const name = searchableName(row.label);
      return { 'flt:cashbooks:searchQuery': name, 'flt:cashbooks:search': name, 'flt:cashbooks:book': idOf(row) };
    }
    case 'cho-coc':
    case 'cho-ky':
      return { 'flt:deposits:room': idOf(row), 'flt:deposits:room-name': row.label };
    case 'dang-cam':
      return { 'flt:rpt-ban-giao:account': idOf(row) };
    case 'luong':
      return { 'flt:salary-manager:tab': 'people', 'flt:salary-manager:person': idOf(row) };
    case 'no-cu':
      // Hoá đơn xếp theo tháng, nên tờ cuối là của tháng gần nhất.
      return row.month ? { 'flt:thu-tien:month': row.month, 'flt:thu-tien:invoice': row.refs?.at(-1)?.id } : undefined;
    case 'vat-tu':
      return { 'flt:materials:search': row.label };
    default:
      return undefined;
  }
}

/** Hồ sơ riêng của dòng: hợp đồng, hoá đơn, phiếu, phòng, công việc, hoặc mạng của toà. Không có, hoặc không được xem, thì null. */
function recordOf(tileId: TileId, row: TileRow, perms: PermsLike): string | null {
  switch (tileId) {
    case 'phong-trong':
    case 'tien-mat':
    case 'cho-coc':
    case 'cho-ky':
      return openablePath(`/rooms/${idOf(row)}`, perms);
    case 'chi-phi':
    case 'chu-nha': {
      const vouchers = row.refs ?? [];
      return vouchers.length === 1 && vouchers[0] ? openablePath(`/income-expense/voucher/${vouchers[0].id}`, perms) : null;
    }
    case 'chua-lap-hd':
      return openablePath(`/rooms/${idOf(row)}`, perms);
    case 'qua-han':
      return openablePath(`/tasks?job=${idOf(row)}`, perms);
    case 'mat-mang':
      return openablePath(`/network-center/buildings/${idOf(row)}`, perms);
    default:
      return openablePath(row.path, perms);
  }
}

/** Nút việc của dòng. `page` là trang chính người xem mở được từ ô này. */
export function rowAction(tileId: TileId, row: TileRow, perms: PermsLike, page: string): RowAction {
  const can = (module: string, action: ActionKey) => canUse(perms, module, action, row.buildingId);
  const onPage: OpenRequest = { building: row.buildingId, filters: filtersOf(tileId, row) };
  const record = recordOf(tileId, row, perms);
  const see = (what: string): RowAction => ({ label: `Xem ${what}`, open: record ? { path: record } : onPage });
  const work = (label: string, allowed: boolean, what: string): RowAction => (allowed ? { label, open: onPage } : see(what));
  /** Trang mở ra kèm sẵn hộp nhập, chỉ khi người xem được nhập. */
  const enter = (label: string, allowed: boolean, what: string, form: Record<string, string>): RowAction =>
    (allowed ? { label, open: { ...onPage, filters: form } } : { label: `Xem ${what}`, open: onPage });
  switch (tileId) {
    case 'phong-trong':
      return work('Giữ chỗ', page === SALE_PAGE && row.group !== 'sap-trong'
        && (can('sale_phong', 'lock_room') || can('deposits', 'create')), 'phòng');
    case 'tien-mat':
      return see('phòng');
    case 'cho-coc':
      // Khoá tạm là việc của trang Sale phòng, trang Cọc không có dòng nào cho nó.
      if (row.group === 'khoa-tam' && can('sale_phong', 'view')) {
        return { label: 'Xem phòng', open: { path: SALE_PAGE, filters: filtersOf('phong-trong', row) } };
      }
      // Phiếu đang chờ thu cần quyền sửa cọc, chưa có phiếu thì phải lập thêm: đủ cả hai mới chắc nhận được.
      return { label: can('deposits', 'edit') && can('deposits', 'create') ? 'Nhận cọc' : 'Xem cọc', open: onPage };
    case 'cho-ky':
      return { label: can('deposits', 'convert') ? 'Lập hợp đồng' : 'Xem cọc', open: onPage };
    case 'bo-coc':
      return see(!record ? 'cọc' : record.startsWith('/income-expense/') ? 'phiếu' : 'hợp đồng');
    case 'cho-thue':
      return see('hợp đồng');
    case 'het-han':
      return record && can('contracts', 'renew') ? { label: 'Gia hạn', open: { path: record } } : see('hợp đồng');
    case 'chua-thu':
      return work('Thu tiền', can('thu_tien', 'collect'), 'hoá đơn');
    case 'phieu-duyet':
      return work('Chi', can('income_expenses', 'approve'), 'phiếu');
    case 'chi-phi':
    case 'chu-nha':
      return { label: row.amount === undefined ? 'Nhập số' : 'Trả tiền', open: onPage };
    case 'tien-quy':
      return { label: 'Xem sổ', open: onPage };
    case 'dang-cam':
      return { label: can('reports_finance', 'reconcile') ? 'Đối soát' : 'Xem sổ', open: onPage };
    case 'luong':
      // Chưa chốt thì số còn đổi, chưa phải lúc trả.
      return { label: row.group === 'da-chot' && can('salary', 'distribute') ? 'Trả lương' : 'Xem lương', open: onPage };
    case 'cho-quyet-toan':
      return record && can('contracts', 'terminate') ? { label: 'Quyết toán', open: { path: record } } : see('hợp đồng');
    case 'no-cu':
      return work('Thu tiền', can('thu_tien', 'collect'), 'hoá đơn');
    case 'loi-nhuan':
      return { label: 'Báo cáo', open: onPage };
    case 'chua-ghi-so':
      return enter('Ghi số', can('meter_readings', 'create'), 'chỉ số', { 'flt:meter-readings:new': row.group === 'nuoc' ? 'WATER' : 'ELECTRICITY' });
    case 'chua-lap-hd':
      return enter('Lập hoá đơn', can('invoices', 'create'), 'hoá đơn', { 'flt:invoices:new': [row.buildingId, idOf(row), row.month].join(':') });
    case 'qua-han':
      return see('việc');
    case 'mat-mang':
      return see('mạng');
    case 'diem-danh':
      return { label: 'Xem ngày công', open: { path: `/my-day/nguoi/${idOf(row)}` } };
    case 'vat-tu':
      return { label: 'Xem kho', open: onPage };
  }
}

/** Bấm vào tên: hồ sơ của dòng, không có thì tới cùng chỗ với nút việc. */
export function rowOpen(tileId: TileId, row: TileRow, perms: PermsLike, page: string): OpenRequest {
  const record = recordOf(tileId, row, perms);
  return record ? { path: record } : rowAction(tileId, row, perms, page).open;
}

// ── Chữ trên dòng ───────────────────────────────────────────────────────────

export interface RowText {
  sub?: string;
  figure?: string;
  hint?: string;
  /** Phần của dòng trong tổng số tiền mất, 0 tới 100. */
  share?: number;
}

/** Số tiền ghi đủ, câu phụ không nhắc lại số tiền đã có bên phải. */
export function rowText(tileId: TileId, row: TileRow, model: TileModel, today: string): RowText {
  const figure = row.amount === undefined ? undefined : fullMoney(row.amount);
  const plain: RowText = { sub: row.detail, figure, hint: row.hint };
  switch (tileId) {
    case 'phong-trong':
      if (row.group === 'sap-trong') return plain;
      return { sub: row.group === 'chuan-bi' ? 'Đang chuẩn bị' : 'Vào ở ngay', figure, hint: figure ? 'một tháng' : 'chưa có giá' };
    case 'tien-mat': {
      if (!row.amount || model.value <= 0) return plain;
      const share = (row.amount / model.value) * 100;
      return { sub: `${formatCount(Math.round(share))}% số tiền mất`, figure, hint: `${shortMoney(row.amount / 30)} mỗi ngày`, share };
    }
    case 'cho-thue':
      return { ...plain, hint: row.hint && `ký ${row.hint}` };
    case 'bo-coc':
      return { ...plain, hint: row.hint && `bỏ ${row.hint}` };
    case 'cho-coc':
      return { ...plain, hint: [row.amount ? 'còn thiếu' : null, row.hint].filter(Boolean).join(', ') || undefined };
    case 'het-han': {
      const end = row.days === undefined ? null : addDaysISO(today, row.days);
      return { ...plain, figure: end ? formatISODayMonth(end) : undefined };
    }
    case 'chua-thu':
      return { ...plain, hint: row.group === 'dong-thieu' ? 'đóng thiếu' : 'chưa đóng' };
    case 'chi-phi':
    case 'chu-nha':
      return { ...plain, sub: row.detail ?? 'Chưa lập phiếu' };
    case 'loi-nhuan':
      return { ...plain, hint: row.late ? 'đang lỗ' : undefined };
    default:
      return plain;
  }
}

/** Ô không có dòng nào: nói thẳng là không có, thay cho khoảng trống. */
export const NOTHING: Record<TileId, string> = {
  'phong-trong': 'Không có phòng nào trống',
  'tien-mat': 'Không mất đồng nào',
  'cho-thue': 'Chưa cho thuê phòng nào trong tháng',
  'cho-coc': 'Không có phòng nào chờ cọc',
  'cho-ky': 'Không có phòng nào chờ ký hợp đồng',
  'bo-coc': 'Không có phòng nào bỏ cọc',
  'het-han': 'Không có hợp đồng nào sắp hết hạn',
  'chua-thu': 'Không còn phòng nào thiếu tiền',
  'phieu-duyet': 'Không còn phiếu nào chưa chi',
  'chi-phi': 'Đã trả hết chi phí của tháng',
  'chu-nha': 'Đã trả đủ tiền nhà của tháng',
  'tien-quy': 'Chưa có sổ quỹ nào',
  'dang-cam': 'Không ai đang cầm tiền của công ty',
  luong: 'Không còn ai chưa nhận đủ lương',
  'cho-quyet-toan': 'Không có khách nào chờ quyết toán',
  'no-cu': 'Không còn khách nợ từ các tháng trước',
  'loi-nhuan': 'Tháng này chưa có thu chi',
  'chua-ghi-so': 'Đã ghi đủ điện nước của tháng',
  'chua-lap-hd': 'Đã lập đủ hoá đơn của tháng',
  'qua-han': 'Không có việc nào quá hạn',
  'mat-mang': 'Mọi toà đều có mạng',
  'diem-danh': 'Mọi người đều đã điểm danh',
  'vat-tu': 'Kho còn đủ mọi loại',
};

/** Ô tìm nói tìm được gì; ô không ghi ở đây là danh sách phòng. */
export const SEARCH_HINT: Partial<Record<TileId, string>> = {
  'chi-phi': 'Tìm toà hoặc loại phí',
  'chu-nha': 'Tìm toà',
  'phieu-duyet': 'Tìm phiếu, toà hoặc mã phiếu',
  'tien-quy': 'Tìm sổ hoặc người giữ',
  'dang-cam': 'Tìm người hoặc sổ',
  luong: 'Tìm tên',
  'loi-nhuan': 'Tìm toà',
  'chua-ghi-so': 'Tìm toà',
  'qua-han': 'Tìm việc, người làm hoặc toà',
  'mat-mang': 'Tìm toà',
  'diem-danh': 'Tìm tên',
  'vat-tu': 'Tìm vật tư',
};

/** Hợp đồng đã ký mà còn thiếu cọc: không phải phòng chờ cọc, nhưng cùng một việc nên để sẵn lối sang trang Cọc. */
export const SHORT_DEPOSITS: OpenRequest = {
  filters: {
    'flt:deposits:view': 'ledger', 'flt:deposits:tab': 'rooms', 'flt:deposits:onlyShort': true,
    'flt:deposits:mview': 'ledger', 'flt:deposits:mfilter': 'SHORT',
  },
};

// ── Lọc nhanh và tìm ────────────────────────────────────────────────────────

export interface RowFilter {
  id: string;
  label: string;
  match: (row: TileRow) => boolean;
}

const ALL: RowFilter = { id: 'tat-ca', label: 'Tất cả', match: () => true };
const inGroup = (id: string, label: string): RowFilter => ({ id, label, match: (row) => row.group === id });
const isLate = (row: TileRow) => !!row.late;
const HAS_AMOUNT: readonly RowFilter[] = [
  ALL,
  { id: 'co-so', label: 'Trả được ngay', match: (row) => row.amount !== undefined },
  { id: 'chua-so', label: 'Chưa có số tiền', match: (row) => row.amount === undefined },
];

/** Nhóm đầu tiên là nhóm mở sẵn. */
export const ROW_FILTERS: Partial<Record<TileId, readonly RowFilter[]>> = {
  'phong-trong': [
    { id: 'dang-trong', label: 'Đang trống', match: (row) => row.group !== 'sap-trong' },
    inGroup('o-ngay', 'Ở ngay'), inGroup('chuan-bi', 'Chuẩn bị'), inGroup('sap-trong', 'Sắp trống'),
  ],
  'cho-ky': [ALL, { id: 'lau', label: 'Để quá lâu', match: isLate }, { id: 'con-han', label: 'Còn hạn', match: (row) => !isLate(row) }],
  'het-han': [
    ALL,
    { id: 'qua-han', label: 'Quá hạn', match: isLate },
    { id: 'tuan', label: '7 ngày tới', match: (row) => !isLate(row) && (row.days ?? 99) <= 7 },
    { id: 'sau', label: 'Sau đó', match: (row) => !isLate(row) && (row.days ?? 99) > 7 },
  ],
  'chua-thu': [ALL, inGroup('chua-dong', 'Chưa đóng'), inGroup('dong-thieu', 'Đóng thiếu')],
  'phieu-duyet': [ALL, { id: 'lau', label: 'Để hơn 7 ngày', match: isLate }, { id: 'moi', label: 'Mới lập', match: (row) => !isLate(row) }],
  'chi-phi': HAS_AMOUNT,
  'chu-nha': HAS_AMOUNT,
  'dang-cam': [ALL, { id: 'lau', label: 'Giữ quá 7 ngày', match: isLate }],
  luong: [ALL, inGroup('da-chot', 'Đã chốt'), inGroup('chua-chot', 'Chưa chốt')],
  'cho-quyet-toan': [ALL, { id: 'lau', label: 'Chờ hơn 7 ngày', match: isLate }],
  'no-cu': [ALL, inGroup('gan', 'Hai tháng gần đây'), inGroup('lau', 'Nợ lâu hơn')],
  'loi-nhuan': [ALL, { id: 'lo', label: 'Đang lỗ', match: isLate }, { id: 'lai', label: 'Có lãi', match: (row) => (row.amount ?? 0) > 0 }],
  'qua-han': [ALL, { id: 'lau', label: 'Trễ hơn 3 ngày', match: isLate }],
  'mat-mang': [ALL, { id: 'mat', label: 'Mất mạng', match: isLate }, { id: 'yeu', label: 'Chập chờn', match: (row) => !isLate(row) }],
  'vat-tu': [ALL, { id: 'het', label: 'Đã hết', match: isLate }, { id: 'sap', label: 'Sắp hết', match: (row) => !isLate(row) }],
};

/** Nhóm trống thì không cần nút; chỉ còn nhóm đầu thì không cần cả hàng nút. */
export function usableFilters(tileId: TileId, rows: readonly TileRow[]): readonly RowFilter[] {
  const [first, ...rest] = ROW_FILTERS[tileId] ?? [];
  if (!first) return [];
  // Nhóm nào cũng gom đủ mọi dòng thì trùng với nhóm đầu.
  const useful = rest.filter((filter) => {
    const count = rows.filter(filter.match).length;
    return count > 0 && !(count === rows.length && first.id === ALL.id);
  });
  return useful.length ? [first, ...useful] : [];
}

const fold = (text: string): string =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLocaleLowerCase('vi').trim();

/** Gõ không dấu cũng ra, gõ «950 paris» ra mọi phòng có đủ hai chữ. */
export function searchRows(rows: readonly TileRow[], wanted: string): readonly TileRow[] {
  const words = fold(wanted).split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((row) => {
    const text = fold([row.label, row.detail, row.code].filter(Boolean).join(' '));
    return words.every((word) => text.includes(word));
  });
}

// ── Nhật ký ─────────────────────────────────────────────────────────────────

export interface JournalEntry {
  key: string;
  at: number;
  who?: string;
  text: string;
  note?: string;
  path: string | null;
  fresh: boolean;
  /** Có khi dòng này là một thông báo: mở ra thì đánh dấu đã đọc. */
  noticeId?: string;
}

const noticeText = (notice: Notification): { text: string; note?: string } => {
  const title = notice.subject?.trim() || nhanHoThongBao(notice) || 'Thông báo';
  const body = notice.content?.trim();
  return body && body !== title ? { text: title, note: body } : { text: title };
};

/** Thay đổi bảng tự thấy và thông báo của ô, gộp thành một dòng thời gian, mới nhất trước. */
export function journalOf(changes: readonly TileChange[], notices: TileNotices, perms: PermsLike): JournalEntry[] {
  const seen = changes.map((change): JournalEntry => ({
    key: change.key, at: change.at, text: change.text, fresh: !change.seen,
    // Tin cũ lưu theo phòng có thể trỏ sang hoá đơn của hợp đồng khác. Chỉ mở từ dòng chứng từ.
    who: change.tileId === 'chua-thu' && change.path ? undefined : change.actor,
    path: change.tileId === 'chua-thu' ? null : openablePath(change.path, perms),
    note: change.from === change.to ? undefined
      : `${formatValue(change.kind, change.from, change.unit)} → ${formatValue(change.kind, change.to, change.unit)}`,
  }));
  const told = notices.list.map((notice): JournalEntry => ({
    key: notice.id, at: Date.parse(notice.created_at) || 0, ...noticeText(notice), path: dichThongBao(notice, perms),
    fresh: notice.status !== 'READ', noticeId: notice.id,
  }));
  return [...seen, ...told].sort((a, b) => b.at - a.at);
}

const dayVN = (at: number): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(at));

/** Hôm nay thì chỉ ghi giờ, ngày khác thì ghi ngày rồi tới giờ. */
export function momentOf(at: number, today: string): { day?: string; clock: string } {
  const day = dayVN(at);
  return day === today ? { clock: clockVN(at) } : { day: formatISODayMonth(day), clock: clockVN(at) };
}
