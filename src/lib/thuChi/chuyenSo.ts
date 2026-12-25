// Cửa máy chủ của «Chuyển tiền» giữa hai sổ quỹ (migration 20261225072740). Màn hình gọi qua hook useThuChiChuyenSo.
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import { nemLoi, type LoiRpc } from './cuaMayChu';

/** Số tiền lớn nhất máy chủ nhận cho một lần chuyển. */
export const CHUYEN_SO_TOI_DA = 999_999_999_999;

export interface ThuChiChuyenSoInput {
  fromCashbookId: string;
  toCashbookId: string;
  amount: number;
  /** Ngày chuyển, 'YYYY-MM-DD'. */
  movedOn: string;
  note?: string | null;
}
const ketQuaSchema = z.object({
  transferId: z.string().min(1),
  amount: z.coerce.number(),
  /** Phiếu ra khỏi sổ đi và phiếu vào sổ nhận. */
  fromVoucherId: z.string().min(1),
  toVoucherId: z.string().min(1),
});
export type ThuChiChuyenSoResult = z.infer<typeof ketQuaSchema>;

/** Một lần bấm ghi cả tiền ra và tiền vào. Gửi lại cùng mã yêu cầu thì máy chủ trả lại kết quả cũ. */
export async function goiChuyenSo(input: ThuChiChuyenSoInput, idempotencyKey: string): Promise<ThuChiChuyenSoResult> {
  const { data, error } = await supabase.rpc('thu_chi_chuyen_so_v1', { input: { ...input, idempotencyKey } });
  if (error) nemLoi(error, 'approve');
  const ketQua = ketQuaSchema.parse(data);
  if (ketQua.amount !== input.amount) throw new TypeError('Chưa xác nhận được số tiền đã chuyển.');
  return ketQua;
}
