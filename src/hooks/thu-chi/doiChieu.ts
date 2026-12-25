// Phần dùng chung của các hook ghi ở thư mục này: đọc trạng thái phiếu và đối chiếu một lần bấm chưa rõ kết quả.
//
// VÌ SAO GỬI LẠI ĐƯỢC NGAY. Mỗi cửa máy chủ khoá phiếu TRƯỚC, rồi tra mã yêu cầu: mã đã xong thì trả lại đúng kết quả cũ,
// cùng mã mà nội dung khác thì từ chối. Nên:
//   - nội dung như lần trước ⇒ gửi lại ngay với ĐÚNG mã cũ, máy chủ không ghi hai lần;
//   - nội dung đã đổi (đổi sổ, đổi ngày, tải lại ảnh) ⇒ đọc phiếu: đã ở đích thì báo và không gửi; còn như trước khi bấm
//     thì gửi lại, vẫn mã cũ;
//   - không đọc thấy phiếu ⇒ chưa kết luận được, giữ dấu.

import { supabase } from '@/integrations/supabase/client';
import { transitionVerdict, type FinancialPendingRecord, type PendingReconciliation } from '@/lib/financialPending';
import { FinancialWorkflowError, type FinancialWorkflowRunOptions } from '@/lib/financialWorkflow';
import { chuTrangThai, suyTrangThai, type DongPhieu } from '@/lib/thuChi/hopDong';

export interface TuyChonThuChi {
  /**
   * 'target': phiếu có thể thuộc công ty khác công ty đang chọn (màn chi lợi nhuận); khi đó `organizationId` bắt buộc. Mặc
   * định: phiếu của công ty đang chọn, lệch công ty thì từ chối trước khi gửi.
   */
  scope?: 'target';
  /** Nơi gọi tự báo kết quả và tự làm mới (một lượt nhiều bước): hook chỉ ghi và ném lỗi. */
  deferFeedback?: boolean;
}

/** Chặn sớm một lời gọi thiếu mã phiếu: chưa ghi dấu, chưa gửi gì. */
export function batBuocMaPhieu(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value) throw new TypeError('Chưa xác định được phiếu cần xử lý.');
}
/** Công ty của lần bấm: công ty của phiếu, không có thì công ty đang chọn. */
export function congTyCuaLanBam(organizationId: string | null | undefined, dangChon: string | null, options: TuyChonThuChi): string | undefined {
  if (options.scope === 'target' && !organizationId) throw new FinancialWorkflowError('Chưa xác định được tổ chức của phiếu. Tải lại yêu cầu trước khi tiếp tục.', 'failure', []);
  return organizationId ?? dangChon ?? undefined;
}

export interface PhieuDoc extends DongPhieu {
  id: string;
  code: string | null;
  approval_version: number | null;
  posting_version: number | null;
}
const COT_PHIEU = 'id,code,type,approval_status,posting_status,posting_mode,approval_version,posting_version';

/** Trạng thái hiện tại của các phiếu; phiếu không nhìn thấy (quyền, đã xoá) thì vắng mặt. Đọc hỏng thì ném lỗi. */
export async function docCacPhieu(voucherIds: readonly string[]): Promise<PhieuDoc[]> {
  const { data, error } = await supabase.from('income_expenses').select(COT_PHIEU).in('id', [...voucherIds]);
  if (error) throw error;
  return data ?? [];
}
async function docPhieu(voucherId: string): Promise<PhieuDoc | null> {
  const { data, error } = await supabase.from('income_expenses').select(COT_PHIEU).eq('id', voucherId).maybeSingle();
  if (error) throw error;
  return data?.id === voucherId ? data : null;
}

/** Tuỳ chọn của `run`: dấu vân tay nội dung đã gửi, để lần bấm sau biết nội dung có đổi không. */
export const dauNoiDung = (payload: string): FinancialWorkflowRunOptions => ({ meta: { payload } });
/** Lần gửi trước mang ĐÚNG nội dung này: máy chủ chống trùng theo mã nên gửi lại ngay. */
export const cungNoiDung = (pending: FinancialPendingRecord, payload: string): boolean => pending.meta?.payload === payload;
export const GUI_LAI = { outcome: 'not-written', serverDedupesRequestKey: true } as const;

interface LuatDoiChieu<T> {
  voucherId: string;
  payload: string;
  /** Tên việc trong câu báo, ví dụ «chi phiếu». */
  viec: string;
  /** Phiếu đã ở trạng thái đích của việc này. */
  daXong: (row: PhieuDoc) => boolean;
  /** Phiếu còn ở trạng thái làm được việc này. */
  conLamDuoc: (row: PhieuDoc) => boolean;
  /** Kết luận khi phiếu đã ở đích; mặc định là báo trạng thái và không gửi. */
  khiDaXong?: () => PendingReconciliation<T>;
  /** Chữ trạng thái trong câu báo; mặc định là chữ chung (Chưa chi, Đã chi…). */
  nhan?: (row: PhieuDoc) => string;
}

export const doiChieuPhieu = <T>(luat: LuatDoiChieu<T>) => async (pending: FinancialPendingRecord): Promise<PendingReconciliation<T>> => {
  if (cungNoiDung(pending, luat.payload)) return GUI_LAI;
  const row = await docPhieu(luat.voucherId);
  if (!row) return null;
  const ten = row.code ?? row.id;
  const nhan = luat.nhan?.(row) ?? chuTrangThai(suyTrangThai(row));
  return transitionVerdict<T>({
    pending,
    current: [row.approval_status, row.posting_status, row.approval_version, row.posting_version].join('|'),
    reached: luat.daXong(row),
    ready: luat.conLamDuoc(row),
    serverLocksFirst: true,
    onReached: luat.khiDaXong ?? (() => ({
      outcome: 'already-written', message: `Phiếu ${ten} đã ở trạng thái ${nhan}. Không gửi lại yêu cầu ${luat.viec}.`, recordIds: [ten],
    })),
    otherMessage: `Phiếu ${ten} đang ở trạng thái ${nhan}, đã đổi kể từ lần gửi trước. Không gửi lại yêu cầu ${luat.viec}; tải lại phiếu để kiểm tra.`,
    recordIds: [ten],
  });
};
