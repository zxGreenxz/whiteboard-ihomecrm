// Hợp đồng giữa web và máy chủ của MỘT ĐƯỜNG THU CHI (25/12/2026): mỗi thao tác tiền trên phiếu có đúng một hàm máy
// chủ, mọi màn gọi chung. Tệp này giữ kiểu dữ liệu của bảy hàm `thu_chi_*_v1`, phép đọc kết quả có kiểm hình dạng, và chữ
// trạng thái phiếu. Thuần dữ liệu: không gọi mạng, không React.
//
// ĐỌC KẾT QUẢ. Chặt với những ô trả lời «đúng phiếu chưa, xong chưa» (mã phiếu, trạng thái, `changed`, `allowed`): thiếu
// hoặc lạ thì ném TypeError, và lõi chống gửi trùng coi lần ghi đó là CHƯA RÕ KẾT QUẢ (giữ dấu, lần bấm sau đối chiếu).
// Ô chỉ để hiển thị (mã bút toán, phiên bản, câu tác động) thiếu thì thành null hoặc mảng rỗng: tiền đã vào sổ rồi, không
// báo hỏng một lần chi chỉ vì thiếu chữ.

// ── Trạng thái phiếu ────────────────────────────────────────────────────────────────────────────────────────────────

export const TRANG_THAI_PHIEU = ['CHUA_CHI', 'DA_CHI', 'CHO_THU', 'DA_THU', 'DA_HUY', 'GHI_NHAN'] as const;
export type TrangThaiPhieu = (typeof TRANG_THAI_PHIEU)[number];

const CHU_TRANG_THAI: Readonly<Record<TrangThaiPhieu, string>> = {
  CHUA_CHI: 'Chưa chi',
  DA_CHI: 'Đã chi',
  CHO_THU: 'Chờ thu',
  DA_THU: 'Đã thu',
  DA_HUY: 'Đã huỷ',
  GHI_NHAN: 'Ghi nhận nội bộ',
};

/** Chữ hiện trên màn của một trạng thái phiếu. */
export const chuTrangThai = (state: TrangThaiPhieu): string => CHU_TRANG_THAI[state];

/** Các ô của một dòng phiếu đủ để biết trạng thái. `account_is_virtual`: sổ trên phiếu là sổ ảo (danh sách Thu chi có sẵn). */
export interface DongPhieu {
  type?: string | null;
  approval_status?: string | null;
  posting_status?: string | null;
  posting_mode?: string | null;
  account_is_virtual?: boolean | null;
}

/**
 * Trạng thái phiếu suy ngay từ dòng dữ liệu, để danh sách hiện chữ mà không phải chờ hỏi nút (`thu_chi_thao_tac_v1`).
 * Tiền ra vào sổ chỉ đọc ở `posting_status`: phiếu chi đã duyệt mà chưa vào sổ, hoặc đã hoàn tác, vẫn là Chưa chi. Phiếu thu
 * cọc cũ mang `posting_mode = NON_CASH` nhưng tiền nằm thật trong sổ quỹ, nên POSTED được xét trước.
 */
export function suyTrangThai(row: DongPhieu): TrangThaiPhieu {
  if (row.approval_status === 'CANCELLED') return 'DA_HUY';
  const laThu = row.type === 'INCOME';
  if (!laThu && row.account_is_virtual === true) return 'GHI_NHAN';
  if (row.posting_status === 'POSTED') return laThu ? 'DA_THU' : 'DA_CHI';
  if (row.posting_mode === 'NON_CASH' || row.posting_status === 'NOT_APPLICABLE') return 'GHI_NHAN';
  return laThu ? 'CHO_THU' : 'CHUA_CHI';
}

/**
 * Trạng thái để hiện khi màn đã hỏi nút: lấy đúng câu trả lời của máy chủ, nên nhãn và nút đổi cùng lúc (danh sách tải lại
 * chậm hơn câu hỏi nút vài giây). Chưa có câu trả lời thì suy từ dòng. Riêng sổ ảo chỉ dòng dữ liệu biết.
 */
export function trangThaiPhieu(row: DongPhieu, nut: Pick<ThuChiNut, 'state'> | null | undefined): TrangThaiPhieu {
  if (!nut) return suyTrangThai(row);
  return nut.state !== 'DA_HUY' && row.type !== 'INCOME' && row.account_is_virtual === true ? 'GHI_NHAN' : nut.state;
}

/** Chữ trạng thái của một phiếu cụ thể: hoa hồng chọn trả qua lương thì nói đúng vậy, tiền của nó ra theo phiếu lương. */
export function nhanTrangThai(
  row: DongPhieu & { system_source?: string | null; commission_kind?: string | null },
  state: TrangThaiPhieu = suyTrangThai(row),
): string {
  const quaLuong = state === 'GHI_NHAN' && row.account_is_virtual !== true && (row.system_source === 'contract.commission' || !!row.commission_kind);
  return quaLuong ? 'Trả qua lương' : chuTrangThai(state);
}

// ── Đầu vào của các hàm (chưa gồm mã yêu cầu: hook tự gắn) ───────────────────────────────────────────────────────────

/** Lý do hoàn tác và huỷ phải đủ dài để còn đối soát về sau; máy chủ từ chối dưới 8 ký tự. */
export const LY_DO_TOI_THIEU = 8;
export const duLyDo = (reason: string | null | undefined): boolean => (reason ?? '').trim().length >= LY_DO_TOI_THIEU;

/** Mỗi lần Chi nhiều nhận tối đa chừng này phiếu. */
export const CHI_NHIEU_TOI_DA = 60;
/** Mỗi lượt hỏi nút nhận tối đa chừng này phiếu (hook tự chia lượt). */
export const HOI_NUT_TOI_DA = 200;

interface LanChi {
  cashbookId: string;
  /** Ngày chi, 'YYYY-MM-DD'. */
  postedOn: string;
  /** Id ảnh chứng từ (`finance_evidence_objects`). Rỗng: máy chủ nhận ảnh đang đính trên phiếu; vẫn không có ảnh thì từ chối. */
  evidenceIds: readonly string[];
  /** Đường dẫn ảnh vừa tải lên kho ảnh phiếu. Máy chủ đính vào (từng) phiếu rồi nhận luôn làm chứng từ, cùng lúc với lần chi. */
  attachmentUrls?: readonly string[];
}
export interface ThuChiChiInput extends LanChi {
  voucherId: string;
  expectedApprovalVersion?: number | null;
  expectedPostingVersion?: number | null;
}
/** Hai phiên bản của một phiếu mà người bấm đang nhìn thấy. */
export interface PhienBanPhieu {
  voucherId: string;
  expectedApprovalVersion?: number | null;
  expectedPostingVersion?: number | null;
}
export interface ThuChiChiNhieuInput extends LanChi {
  voucherIds: readonly string[];
  /** Phiên bản từng phiếu. Phiếu nào vừa có người đổi thì máy chủ nêu tên phiếu đó và không chi phiếu nào. */
  expectedVersions?: readonly PhienBanPhieu[];
  /** Tổng tiền người bấm nhìn thấy. Máy chủ thấy khác (có phiếu vừa bị sửa) thì không chi phiếu nào. */
  expectedTotal?: number;
}
export interface ThuChiHoanTacInput {
  voucherId: string;
  reason: string;
  expectedPostingVersion?: number | null;
}
export interface ThuChiHuyInput {
  voucherId: string;
  reason: string;
  expectedApprovalVersion?: number | null;
  expectedPostingVersion?: number | null;
}
/** Một dòng hạng mục gửi lên máy chủ. Kỳ trống là null. */
export interface ThuChiHangMuc {
  income_expense_type_id: string;
  description?: string | null;
  quantity: number;
  unit_price: number;
  start_date?: string | null;
  end_date?: string | null;
}
/** Sửa phiếu ở mọi trạng thái. Hai phiên bản là của phiếu lúc MỞ biểu mẫu; chỉ thêm ảnh (`attachmentUrls`) thì không cần. */
export interface ThuChiSuaInput {
  voucherId: string;
  /** Chỉ những ô đã đổi. Phiếu đã vào sổ: `account_id` là sổ quỹ, `voucher_date` là ngày chi hoặc ngày thu. */
  patch?: Record<string, unknown>;
  /** Cả danh sách hạng mục sau khi sửa; null hoặc bỏ trống là không đổi. */
  items?: readonly ThuChiHangMuc[] | null;
  /** Ảnh thêm vào phiếu. */
  attachmentUrls?: readonly string[];
  reason?: string | null;
  expectedApprovalVersion?: number | null;
  expectedPostingVersion?: number | null;
}
export interface ThuChiTraLuongInput {
  staffId: string;
  /** Kỳ lương, ngày đầu tháng 'YYYY-MM-01'. */
  periodMonth: string;
  /** Tiền thực nhận, KHÔNG gồm tiền phòng trừ vào lương. */
  takeHome: number;
  /** «Đã trả» của kỳ mà người bấm đang thấy. Máy chủ từ chối khi số đó đã đổi, để hai người cùng trả không thành trả hai lần. */
  expectedPaid?: number | null;
  cashbookId: string;
  /** Ngày chi, 'YYYY-MM-DD'. */
  paidOn: string;
  note?: string | null;
  evidenceIds: readonly string[];
  /** Đường dẫn ảnh vừa tải lên kho ảnh phiếu. Máy chủ đính ảnh lên phiếu lương rồi nhận làm chứng từ, nên ảnh hiện ở danh sách Thu chi. */
  attachmentUrls?: readonly string[];
  /** Hoá đơn tiền phòng trừ vào lương và số tiền trừ. */
  rentInvoiceId?: string | null;
  rentAmount?: number | null;
}

// ── Kết quả ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Một câu cảnh báo của máy chủ (vượt mức, hoa hồng do người khác chi…). Chỉ để nói cho biết, không bao giờ chặn. */
export interface ThuChiCanhBao { code: string; text: string; at: string | null }

export interface ThuChiChiResult {
  voucherId: string;
  postingId: string | null;
  approvalStatus: 'APPROVED';
  postingStatus: 'POSTED';
  approvalVersion: number | null;
  postingVersion: number | null;
  /** Cảnh báo của chính lần chi này, để báo ngay cho người vừa bấm. Phiếu vẫn đã vào sổ. */
  warnings: ThuChiCanhBao[];
}
export interface ThuChiChiNhieuResult {
  count: number;
  total: number | null;
  results: { voucherId: string; postingId: string | null; warnings: ThuChiCanhBao[] }[];
}
export interface ThuChiHoanTacResult {
  voucherId: string;
  reversalPostingId: string | null;
  approvalStatus: string | null;
  postingStatus: 'UNPOSTED' | 'REVERSED';
  approvalVersion: number | null;
  postingVersion: number | null;
}

const CHE_DO_HUY = ['THUONG', 'LUONG', 'HOA_HONG', 'HOAN_KHACH', 'BO_COC', 'LOI_NHUAN', 'BAN_GIAO', 'HOAN_HOA_DON', 'THU', 'CHUYEN_SO'] as const;
export type ThuChiCheDoHuy = (typeof CHE_DO_HUY)[number];
export interface ThuChiHuyResult {
  voucherId: string;
  /** false: phiếu đã huỷ từ trước, lần bấm này không đổi gì. */
  changed: boolean;
  /** true: mới gửi yêu cầu huỷ, còn chờ bên kia đồng ý (phiếu nằm trong phiên bàn giao đã nhận). */
  pending: boolean;
  mode: ThuChiCheDoHuy | null;
  /** Câu tiếng Việt nói những gì đổi theo, hiện nguyên văn. */
  effects: string[];
  alsoCancelled: { voucherId: string; code: string | null }[];
}
export interface ThuChiSuaResult {
  voucherId: string;
  /** false: nội dung gửi lên giống hệt phiếu đang có, không ghi gì. */
  changed: boolean;
  /** Lần sửa thứ mấy của phiếu. */
  revisionNo: number | null;
  /** Bút toán đang sống của phiếu sau khi sửa; trống là phiếu chưa vào sổ. */
  postingId: string | null;
  /** Bút toán ngược của lần chi cũ; có là sổ quỹ vừa đổi. */
  reversalPostingId: string | null;
  approvalVersion: number | null;
  postingVersion: number | null;
  warnings: ThuChiCanhBao[];
}
export interface ThuChiTraLuongResult {
  voucherId: string;
  postingId: string | null;
  rentOffset: number | null;
}

/** Nhóm ô của biểu mẫu sửa phiếu đã vào sổ: số tiền, sổ quỹ, ngày, hạng mục, toà phòng, tên và người nhận, ảnh. */
export const NHOM_SUA = ['amount', 'cashbook', 'date', 'items', 'place', 'content', 'images'] as const;
export type NhomSua = (typeof NHOM_SUA)[number];
export interface ThuChiNutSua {
  allowed: boolean;
  reason: string | null;
  /** Nhóm ô đang khoá và vì sao. Nhóm vắng mặt là sửa được. */
  locked: Partial<Record<NhomSua, string>>;
  /** Sửa gì cũng phải ghi lý do (hoa hồng). */
  needReason: boolean;
  /** Riêng kỳ và cờ KQKD của hoa hồng môi giới. Không mở quyền thay dòng hạng mục. */
  brokerAccounting?: boolean;
  /** Ngày và sổ đang nằm trong sổ quỹ. Phiếu chưa vào sổ thì trống. */
  postedOn: string | null;
  cashbookId: string | null;
}

/** Câu trả lời của máy chủ cho một phiếu: trạng thái, các nút, cảnh báo. Cảnh báo không bao giờ chặn nút. */
export interface ThuChiNut {
  voucherId: string;
  state: TrangThaiPhieu;
  /** Phiên bản và số tiền của phiếu lúc máy chủ xét nút. Xem `phienBanGuiKem`. */
  approvalVersion?: number | null;
  postingVersion?: number | null;
  amount?: number | null;
  pay: { allowed: boolean; reason: string | null; lockedCashbookId: string | null; hasImage: boolean };
  /** `effects`: câu máy chủ dặn thêm khi hoàn tác, hiện nguyên văn như của Huỷ. Vắng là không có gì để dặn. */
  undo: { allowed: boolean; reason: string | null; effects?: string[] };
  cancel: { allowed: boolean; reason: string | null; mode: ThuChiCheDoHuy | null; effects: string[] };
  /** Nút Sửa. Vắng là máy chủ chưa có cửa sửa phiếu đã chi. */
  edit?: ThuChiNutSua;
  warnings: ThuChiCanhBao[];
}

// ── Phép đọc ────────────────────────────────────────────────────────────────────────────────────────────────────────

const dong = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const mang = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(dong) : []);
const chu = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);
/** Số từ jsonb; `numeric` lớn có thể tới dưới dạng chuỗi. */
const so = (value: unknown): number | null => {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const cacCau = (value: unknown): string[] => (Array.isArray(value) ? value.flatMap(item => chu(item) ?? []) : []);
const cheDoHuy = (value: unknown): ThuChiCheDoHuy | null => CHE_DO_HUY.find(item => item === value) ?? null;
const cacCanhBao = (value: unknown): ThuChiCanhBao[] => mang(value).flatMap(item => {
  const text = chu(item.text);
  return text ? [{ code: chu(item.code) ?? '', text, at: chu(item.at) }] : [];
});

/** Nối các câu của máy chủ (tác động, cảnh báo) thành một đoạn: mỗi câu đúng một dấu chấm, câu trùng chỉ giữ một lần. */
export const gopCau = (cau: readonly string[]): string =>
  [...new Set(cau.map(item => item.trim()).filter(Boolean).map(item => (/[.!?…]$/.test(item) ? item : `${item}.`)))].join(' ');

export function docKetQuaChi(value: unknown, voucherId: string): ThuChiChiResult {
  const row = dong(value);
  if (row.voucherId !== voucherId || row.approvalStatus !== 'APPROVED' || row.postingStatus !== 'POSTED') throw new TypeError('Chưa xác nhận được phiếu đã vào sổ quỹ.');
  return {
    voucherId, postingId: chu(row.postingId), approvalStatus: row.approvalStatus, postingStatus: row.postingStatus,
    approvalVersion: so(row.approvalVersion), postingVersion: so(row.postingVersion), warnings: cacCanhBao(row.warnings),
  };
}

/** Tất cả cùng vào sổ hoặc không phiếu nào: danh sách trả về phải đúng bằng danh sách đã gửi. */
export function docKetQuaChiNhieu(value: unknown, voucherIds: readonly string[]): ThuChiChiNhieuResult {
  const row = dong(value);
  const results = mang(row.results).flatMap(item => {
    const voucherId = chu(item.voucherId);
    return voucherId ? [{ voucherId, postingId: chu(item.postingId), warnings: cacCanhBao(item.warnings) }] : [];
  });
  const daChi = new Set(results.map(item => item.voucherId));
  if (daChi.size !== voucherIds.length || voucherIds.some(id => !daChi.has(id))) throw new TypeError('Chưa xác nhận được đủ các phiếu đã vào sổ quỹ.');
  return { count: results.length, total: so(row.total), results };
}

export function docKetQuaHoanTac(value: unknown, voucherId: string): ThuChiHoanTacResult {
  const row = dong(value);
  if (row.voucherId !== voucherId || (row.postingStatus !== 'UNPOSTED' && row.postingStatus !== 'REVERSED')) throw new TypeError('Chưa xác nhận được phiếu đã hoàn tác.');
  return {
    voucherId, reversalPostingId: chu(row.reversalPostingId), approvalStatus: chu(row.approvalStatus), postingStatus: row.postingStatus,
    approvalVersion: so(row.approvalVersion), postingVersion: so(row.postingVersion),
  };
}

export function docKetQuaHuy(value: unknown, voucherId: string): ThuChiHuyResult {
  const row = dong(value);
  if (row.voucherId !== voucherId || typeof row.changed !== 'boolean') throw new TypeError('Chưa xác nhận được kết quả huỷ của đúng phiếu.');
  const mode = cheDoHuy(row.mode);
  return {
    voucherId,
    changed: row.changed,
    pending: row.pending === true || mode === 'BAN_GIAO',
    mode,
    effects: cacCau(row.effects),
    alsoCancelled: mang(row.alsoCancelled).flatMap(item => {
      const id = chu(item.voucherId);
      return id ? [{ voucherId: id, code: chu(item.code) }] : [];
    }),
  };
}

export function docKetQuaSua(value: unknown, voucherId: string): ThuChiSuaResult {
  const row = dong(value);
  if (row.voucherId !== voucherId || typeof row.changed !== 'boolean') throw new TypeError('Chưa xác nhận được kết quả sửa của đúng phiếu.');
  return {
    voucherId, changed: row.changed, revisionNo: so(row.revisionNo), postingId: chu(row.postingId), reversalPostingId: chu(row.reversalPostingId),
    approvalVersion: so(row.approvalVersion), postingVersion: so(row.postingVersion), warnings: cacCanhBao(row.warnings),
  };
}

export function docKetQuaTraLuong(value: unknown): ThuChiTraLuongResult {
  const row = dong(value);
  const voucherId = chu(row.voucherId);
  if (!voucherId) throw new TypeError('Chưa xác nhận được phiếu lương vừa lập.');
  return { voucherId, postingId: chu(row.postingId), rentOffset: so(row.rentOffset) };
}

/** Câu khoá trống cũng là khoá: ô đó máy chủ sẽ từ chối. */
function docNutSua(value: unknown): Pick<ThuChiNut, 'edit'> {
  const row = dong(value), locked = dong(row.locked);
  if (typeof row.allowed !== 'boolean') return {};
  return {
    edit: {
      allowed: row.allowed,
      reason: chu(row.reason),
      locked: Object.fromEntries(NHOM_SUA.filter(nhom => nhom in locked).map(nhom => [nhom, chu(locked[nhom]) ?? 'Không sửa được ở đây.'])),
      needReason: row.needReason === true,
        ...(row.brokerAccounting === true ? { brokerAccounting: true } : {}),
      postedOn: chu(row.postedOn),
      cashbookId: chu(row.cashbookId),
    },
  };
}

function docNut(row: Record<string, unknown>): ThuChiNut {
  const pay = dong(row.pay), undo = dong(row.undo), cancel = dong(row.cancel);
  const voucherId = chu(row.voucherId);
  const state = TRANG_THAI_PHIEU.find(item => item === row.state);
  if (!voucherId || !state || typeof pay.allowed !== 'boolean' || typeof undo.allowed !== 'boolean' || typeof cancel.allowed !== 'boolean') {
    throw new TypeError('Chưa đọc được các nút thao tác của phiếu.');
  }
  return {
    voucherId,
    state,
    approvalVersion: so(row.approvalVersion),
    postingVersion: so(row.postingVersion),
    amount: so(row.amount),
    pay: { allowed: pay.allowed, reason: chu(pay.reason), lockedCashbookId: chu(pay.lockedCashbookId), hasImage: pay.hasImage === true },
    undo: { allowed: undo.allowed, reason: chu(undo.reason), effects: cacCau(undo.effects) },
    cancel: { allowed: cancel.allowed, reason: chu(cancel.reason), mode: cheDoHuy(cancel.mode), effects: cacCau(cancel.effects) },
    ...docNutSua(row.edit),
    warnings: cacCanhBao(row.warnings),
  };
}

export interface PhieuCoPhienBan { approval_version?: number | null; posting_version?: number | null; total_amount?: number | null }
/**
 * Hai phiên bản gửi kèm lệnh ghi, để máy chủ từ chối khi phiếu đã đổi sau lúc người bấm nhìn thấy. Bình thường là của dòng đang
 * xem. Dòng tải lại sau nhãn và nút, nên ngay sau một lần Chi hay Hoàn tác nó còn mang phiên bản sổ cũ: lúc đó gửi phiên bản
 * của câu trả lời nút (`usePhienBanLucMo` chốt câu nào). Sửa phiếu chỉ tăng phiên bản duyệt nên vẫn bị từ chối; số tiền trên
 * dòng khác số máy chủ thấy cũng vậy.
 */
export function phienBanGuiKem(
  phieu: PhieuCoPhienBan,
  nut: ThuChiNut | undefined,
): { expectedApprovalVersion?: number | null; expectedPostingVersion?: number | null } {
  const cungTien = nut?.amount == null || phieu.total_amount == null || nut.amount === Number(phieu.total_amount);
  return nut?.approvalVersion != null && nut.postingVersion != null && nut.postingVersion !== phieu.posting_version && cungTien
    ? { expectedApprovalVersion: nut.approvalVersion, expectedPostingVersion: nut.postingVersion }
    : { expectedApprovalVersion: phieu.approval_version, expectedPostingVersion: phieu.posting_version };
}

/** Kết quả hỏi nút, tra theo mã phiếu. Phiếu người bấm không nhìn thấy thì không có trong kết quả. */
export function docDanhSachNut(value: unknown): Record<string, ThuChiNut> {
  if (!Array.isArray(value)) throw new TypeError('Chưa đọc được các nút thao tác của phiếu.');
  return Object.fromEntries(value.map(item => docNut(dong(item))).map(nut => [nut.voucherId, nut]));
}
