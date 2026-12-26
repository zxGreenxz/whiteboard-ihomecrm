/** Kiểu dùng chung của Bảng chính. Không có React ở đây để phép tính và kiểm thử dùng lại được. */

export const TILE_IDS = [
  'phong-trong',
  'tien-mat',
  'cho-thue',
  'cho-coc',
  'cho-ky',
  'bo-coc',
  'het-han',
  'chua-thu',
  'phieu-duyet',
  'chi-phi',
  'chu-nha',
  'tien-quy',
  'dang-cam',
  'luong',
  'cho-quyet-toan',
  'no-cu',
  'loi-nhuan',
  'chua-ghi-so',
  'chua-lap-hd',
  'qua-han',
  'mat-mang',
  'diem-danh',
  'vat-tu',
] as const;
export type TileId = (typeof TILE_IDS)[number];

/** Hai mặt của bảng. Mỗi ô thuộc cố định một mặt; mỗi mặt nhớ cách xếp riêng. */
export const BOARD_FACES = ['phong', 'quy'] as const;
export type BoardFace = (typeof BOARD_FACES)[number];

/** Dạng trình bày của một ô. */
export const TILE_FORMS = [
  'so-do',
  'thanh-toa',
  'cot-thang',
  'the-phong',
  'danh-sach',
  'tien-do',
  'vong',
  'tung-loai',
  'truc-ngay',
  'so-quy',
  'thu-chi',
  'khoi-toa',
  'con-so',
] as const;
export type TileForm = (typeof TILE_FORMS)[number];

/** Cỡ ô tính theo ô lưới: nhỏ là đúng một ô, rộng hai ô ngang, cao hai ô dọc, lớn bốn ô. */
export const TILE_SIZES = ['nho', 'cao', 'rong', 'lon'] as const;
export type TileSize = (typeof TILE_SIZES)[number];

export type ValueKind = 'count' | 'money';

/** Bản ghi đứng sau một dòng, để tra xem ai vừa thay đổi. */
export interface RowRef {
  kind: 'room' | 'contract' | 'invoice' | 'voucher';
  id: string;
}

export interface TileRow {
  /** Khoá ổn định qua các lần tải lại; thêm hoặc mất khoá là một thay đổi đáng báo. */
  id: string;
  label: string;
  detail?: string;
  amount?: number;
  /** Số ngày tới hạn, âm là đã quá hạn. */
  days?: number;
  /** Chữ ngắn thay cho số ngày, vd «giữ 12 ngày». */
  hint?: string;
  late?: boolean;
  buildingId?: string;
  buildingName?: string;
  /** Tháng phải mở để làm dòng này: tháng gần nhất khách còn nợ, tháng chưa lập hoá đơn. */
  month?: string;
  /** Trang xử lý riêng của dòng này. */
  path?: string;
  /** Nhóm của dòng, cho nút lọc nhanh trong ngăn xem nhanh. */
  group?: string;
  /** Mã để tìm đúng dòng này trên trang chính, khi tên dòng không đủ phân biệt. */
  code?: string;
  refs?: RowRef[];
}

export interface TileGroup {
  id: string;
  label: string;
  value: number;
}

export interface TileMeter {
  id: string;
  label: string;
  done: number;
  total: number;
  due: number;
}

export type RoomState = 'trong' | 'sap-trong' | 'cho-coc' | 'cho-ky' | 'dang-o';

export interface MapRoom {
  id: string;
  name: string;
  label: string;
  state: RoomState;
  note: string;
}

export interface MapBuilding {
  id: string;
  name: string;
  rooms: MapRoom[];
}

/** Đường mạng của một toà: có mạng, chập chờn, mất hẳn. */
export type SiteState = 'on' | 'weak' | 'off';

export interface TileSite {
  id: string;
  label: string;
  state: SiteState;
}

export interface TileFact {
  label: string;
  value: string;
}

/** Nửa trên của ô: chuyện của riêng ngày hôm nay. */
export interface TileToday {
  kind: ValueKind;
  value: number;
  /** Con số này đếm việc gì, đọc liền sau «hôm nay»: «khách trả phòng». */
  what: string;
  /** Hôm qua, chỉ khi dữ liệu đang có đủ để nói chắc. */
  yesterday?: number;
  rows: TileRow[];
}

export interface InvoiceFact {
  id: string;
  roomId: string | null;
  roomName: string | null;
  buildingId: string;
  buildingName: string;
  customer: string;
  contractId: string;
  contractNumber: string | null;
  contractStatus?: string;
  invoiceNumber: string | null;
  invoiceKind: 'MONTHLY' | 'SETTLEMENT';
  remaining: number;
  paid: number;
  status: 'paid' | 'partial' | 'unpaid';
  payments: readonly { date: string; amount: number; method: import('@/types/invoice').PaymentMethod }[];
}

export interface TileModel {
  /** Danh sách theo chứng từ cho bảng chi tiết. Hàng trên ô vẫn đếm phòng. */
  unpaid?: { month: string; invoices: readonly InvoiceFact[] };
  kind: ValueKind;
  value: number;
  /** Đơn vị đi kèm số đếm («phòng», «phiếu»…). Số tiền tự có đơn vị triệu / tỷ. */
  unit: string;
  /** Một câu ngắn dưới con số. */
  note: string;
  /** Số chính thuộc công ty, phần chủ nhà tách riêng khỏi biểu đồ. */
  landlord?: { value: number; label: string; companyLabel: string };
  rows: TileRow[];
  /** Tổng số dòng thật khi `rows` chỉ là phần đầu danh sách. */
  rowsTotal?: number;
  /** Phòng sắp trống: ngăn xem nhanh cho xem thêm, không tính vào con số của ô nên không nằm trong `rows`. */
  soon?: TileRow[];
  /** Dòng đã xong trong kỳ (đã thu, đã chi), để phân biệt «xong» với «không còn», kèm bản ghi để tra ai vừa làm. */
  done?: Readonly<Record<string, readonly RowRef[]>>;
  groups?: TileGroup[];
  groupsKind?: ValueKind;
  /** Nhóm theo gì khi không phải theo toà, vd «Người giữ sổ». */
  groupsBy?: string;
  trend?: { month: string; label: string; value: number }[];
  trendKind?: ValueKind;
  progress?: { done: number; total: number; label: string };
  meters?: TileMeter[];
  /** Từng mục của `progress` khi số mục đủ ít để vẽ mỗi mục một khối. */
  blocks?: { id: string; label: string; done: boolean }[];
  map?: MapBuilding[];
  /** Trong số phòng trống có mấy phòng còn đang chuẩn bị (trang Sale phòng xếp riêng nhóm này). */
  preparing?: number;
  /** Phần đã quá hạn, tách khỏi trục ngày. */
  overdue?: number;
  side?: { kind: ValueKind; value: number; label: string };
  /** Khoản phải trả của tháng này so với tiền trong quỹ. Bỏ trống khi người xem không được xem khoản phải trả. */
  owed?: { rent: number; fees: number; /** Số khoản chưa ai nhập số tiền. */ unknown: number };
  /** Hai số đặt cạnh nhau, vd doanh thu và chi phí. */
  pair?: TileGroup[];
  /** Mỗi toà một khối, theo tình trạng đường mạng. */
  sites?: TileSite[];
  /** Câu của nửa trên khi ô không có số riêng cho hôm nay. */
  idle?: string;
  /** Bỏ trống khi không tính được: thiếu quyền, hoặc đang xem tháng khác với ô đếm sự kiện của tháng. */
  today?: TileToday;
  /** Chỉ những số chưa có ở con số lớn, câu phụ hay nút lọc của ngăn xem nhanh. */
  facts: TileFact[];
}

export interface TileLayout {
  id: TileId;
  form: TileForm;
  size: TileSize;
  hidden: boolean;
}

/** Số cột của bảng trên màn hình rộng. */
export type BoardColumns = 3 | 4;

/** Bố cục của MỘT mặt bảng. */
export interface BoardLayout {
  columns: BoardColumns;
  tiles: TileLayout[];
}

export type Board = Record<BoardFace, BoardLayout>;

/** Phạm vi đang xem; đổi phạm vi thì lấy mốc mới, không coi là «có thay đổi». */
export interface BoardScope {
  organizationId: string;
  month: string;
  buildings: { id: string; name: string; hasElevator: boolean }[];
  /** Toà đang chọn; rỗng là tất cả. */
  selectedIds: string[];
  /** Toà thật sự tính vào số liệu (đang chọn, hoặc tất cả). */
  scopeIds: string[];
  today: string;
}
