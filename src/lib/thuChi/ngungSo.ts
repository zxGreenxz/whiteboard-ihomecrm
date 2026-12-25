// Cửa máy chủ của «Ngưng dùng / Mở lại sổ quỹ» (migration 20261225064701). Màn hình gọi qua hook useNgungSo.
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import { nemLoi, type LoiRpc } from './cuaMayChu';

const ketQuaSchema = z.object({
  changed: z.boolean(),
  stopped: z.boolean(),
  /** Phải xử lý xong mới ngưng được. */
  blockers: z.array(z.string()),
  /** Báo cho biết, không chặn. */
  warnings: z.array(z.string()),
});
export type KetQuaNgungSo = z.infer<typeof ketQuaSchema>;

interface ThamSo { p_cashbook_id: string; p_stopped: boolean; p_check_only: boolean }
// types.ts sinh từ production nên chưa có hàm này; áp migration và sinh lại kiểu xong thì bỏ ép kiểu.
type GoiNgungSo = (ten: 'set_cashbook_stopped_v1', thamSo: ThamSo) => PromiseLike<{ data: unknown; error: LoiRpc | null }>;

/** `chiXem`: chỉ hỏi còn vướng gì, chưa đổi. Gọi lại khi sổ đã ở đúng trạng thái thì máy chủ không đổi gì. */
export async function goiNgungSo(soId: string, ngung: boolean, chiXem = false): Promise<KetQuaNgungSo> {
  const { data, error } = await (supabase.rpc as unknown as GoiNgungSo)('set_cashbook_stopped_v1', { p_cashbook_id: soId, p_stopped: ngung, p_check_only: chiXem });
  if (error) nemLoi(error, 'approve');
  const ketQua = ketQuaSchema.parse(data);
  if (!chiXem && ketQua.stopped !== ngung) throw new TypeError('Chưa xác nhận được trạng thái sổ quỹ');
  return ketQua;
}
