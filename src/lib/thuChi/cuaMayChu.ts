// Nơi DUY NHẤT gọi sáu hàm `thu_chi_*_v1` của máy chủ (hợp đồng ở ./hopDong). Màn hình không gọi thẳng tệp này mà dùng
// hook ở src/hooks/thu-chi, nơi có mã yêu cầu bền, đối chiếu khi mất phản hồi, câu báo và làm mới dữ liệu.
//
// CÂU LỖI. Máy chủ viết sẵn câu tiếng Việt cho người bấm ở `message`, còn bộ dịch chung (friendlyError) chỉ ra câu chung
// theo SQLSTATE. Nên một lần TỪ CHỐI có câu đọc được thì bọc thành FinancialWorkflowError 'failure': mọi nơi hiện nguyên
// câu, lỗi gốc vẫn nằm ở `cause`. Lỗi còn lại (mất mạng, hết giờ, chưa có hàm, câu kỹ thuật) ném nguyên: lõi chống gửi
// trùng tự xét đã ghi hay chưa, bộ dịch chung lo câu chữ.

import { supabase } from '@/integrations/supabase/client';
import { periodBlockMessage } from '@/lib/cashbookClosing';
import { FinancialWorkflowError } from '@/lib/financialWorkflowError';
import { profitLedgerErrorMessage, readableServerText, type ProfitLedgerOperation } from '@/lib/profitLedger/errors';
import { profitLedgerMachineCode } from '@/lib/profitLedger/voucherFailure';
import {
  docDanhSachNut, docKetQuaChi, docKetQuaChiNhieu, docKetQuaHoanTac, docKetQuaHuy, docKetQuaTraLuong,
  type ThuChiChiInput, type ThuChiChiNhieuInput, type ThuChiChiNhieuResult, type ThuChiChiResult, type ThuChiHoanTacInput,
  type ThuChiHoanTacResult, type ThuChiHuyInput, type ThuChiHuyResult, type ThuChiNut, type ThuChiTraLuongInput,
  type ThuChiTraLuongResult,
} from './hopDong';

interface LoiRpc { code?: string; message?: string }
interface KetQuaRpc { data: unknown; error: LoiRpc | null }
// Sáu hàm chưa có trong types.ts cho tới lần sinh lại sau khi áp migration. Luôn gọi qua `supabase.rpc(…)`: tách hàm ra biến
// là mất `this`.
const rpc = (fn: string, args: Record<string, unknown>): PromiseLike<KetQuaRpc> =>
  (supabase.rpc as unknown as (f: string, a: Record<string, unknown>) => PromiseLike<KetQuaRpc>)(fn, args);

/** SQLSTATE mà hợp đồng hứa `message` là câu cho người bấm. */
const MA_CO_CAU = new Set(['22023', '42501', 'P0002', '55000', 'P0001', 'PT409']);
/** Cùng mã yêu cầu nhưng khác nội dung: máy chủ đã ghi xong lần trước (dòng giữ mã nằm trong cùng giao dịch). */
export const laTrungMaKhacNoiDung = (error: unknown): boolean => {
  const { code, message = '' } = (error ?? {}) as LoiRpc;
  return (code === '23505' && /used with a different (?:payload|request)|đã dùng với nội dung khác|Lần bấm này đã (?:gửi với nội dung khác|dùng để chi phiếu khác)/i.test(message))
    || (code === 'PT409' && message.startsWith('SALARY_REQUEST_CHANGED'));
};

function cauChoNguoiBam(error: LoiRpc, op: ProfitLedgerOperation): string | null {
  if (profitLedgerMachineCode(error)) return profitLedgerErrorMessage(error, op).message;
  if (laTrungMaKhacNoiDung(error)) return 'Lần bấm trước đã được máy chủ nhận với nội dung khác. Tải lại phiếu để xem trạng thái rồi bấm lại.';
  if (!MA_CO_CAU.has(error.code ?? '')) return null;
  const raw = error.message ?? '';
  return periodBlockMessage(raw) ?? readableServerText(raw, 600);
}
function nemLoi(error: LoiRpc, op: ProfitLedgerOperation): never {
  const cau = cauChoNguoiBam(error, op);
  throw cau ? new FinancialWorkflowError(cau, 'failure', [], error) : error;
}

/** Chi một phiếu (kể cả phiếu thu đang chờ thu): tiền vào sổ ngay. */
export async function goiChi(input: ThuChiChiInput, idempotencyKey: string): Promise<ThuChiChiResult> {
  const { data, error } = await rpc('thu_chi_chi_v1', { input: { ...input, idempotencyKey } });
  if (error) nemLoi(error, 'approve');
  return docKetQuaChi(data, input.voucherId);
}

/** Chi nhiều phiếu một lần: cùng thành hoặc cùng không. */
export async function goiChiNhieu(input: ThuChiChiNhieuInput, idempotencyKey: string): Promise<ThuChiChiNhieuResult> {
  const { data, error } = await rpc('thu_chi_chi_nhieu_v1', { input: { ...input, idempotencyKey } });
  if (error) nemLoi(error, 'approve');
  return docKetQuaChiNhieu(data, input.voucherIds);
}

/** Đưa phiếu đã vào sổ về chưa vào sổ; tiền trả lại đúng sổ, ngày hôm nay. */
export async function goiHoanTac(input: ThuChiHoanTacInput, idempotencyKey: string): Promise<ThuChiHoanTacResult> {
  const { data, error } = await rpc('thu_chi_hoan_tac_v1', { input: { ...input, idempotencyKey } });
  if (error) nemLoi(error, 'approve');
  return docKetQuaHoanTac(data, input.voucherId);
}

/** Huỷ phiếu, mọi loại, mọi nguồn. */
export async function goiHuy(input: ThuChiHuyInput, idempotencyKey: string): Promise<ThuChiHuyResult> {
  const { data, error } = await rpc('thu_chi_huy_v1', { input: { ...input, idempotencyKey } });
  if (error) nemLoi(error, 'cancel');
  return docKetQuaHuy(data, input.voucherId);
}

/** Trả lương: lập phiếu lương và chi trong một giao dịch. */
export async function goiTraLuong(input: ThuChiTraLuongInput, idempotencyKey: string): Promise<ThuChiTraLuongResult> {
  const { data, error } = await rpc('thu_chi_tra_luong_v1', { input: { ...input, idempotencyKey } });
  if (error) nemLoi(error, 'salary_quote');
  return docKetQuaTraLuong(data);
}

/** Hỏi trạng thái và các nút của tối đa 200 phiếu. Chỉ đọc. */
export async function goiThaoTac(ids: readonly string[]): Promise<Record<string, ThuChiNut>> {
  const { data, error } = await rpc('thu_chi_thao_tac_v1', { p_ids: ids });
  if (error) nemLoi(error, 'approve');
  return docDanhSachNut(data);
}
