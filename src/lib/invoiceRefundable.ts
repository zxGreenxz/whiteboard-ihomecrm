// Số tiền thu vượt của hoá đơn còn hoàn cho khách được. Máy chủ tính (`invoice_refundable_v1`), cùng hàm với lúc lập phiếu
// hoàn. Web không tự lấy «đã thu − tổng»: phần vượt có thể đã vào tiền thừa của khách hoặc đã có phiếu hoàn.

import { supabase } from '@/integrations/supabase/client';

export interface InvoiceRefundable {
  /** Còn hoàn được. */
  refundable: number;
  /** Phiếu hoàn đã lập, chưa chi. */
  pending: number;
  /** Phiếu hoàn đã chi. */
  refunded: number;
  /** Phần vượt đã tính vào tiền thừa hoặc cấn trừ của khách. */
  credited: number;
}

interface SoTienHoaDon { paid_amount?: number | null; total_amount?: number | null }

/** Có thu tiền và thu quá tổng. */
export function daThuVuot({ paid_amount, total_amount }: SoTienHoaDon): boolean {
  const paid = Number(paid_amount ?? 0);
  return paid > 0 && paid > Number(total_amount ?? 0);
}

/**
 * Có thể còn khoản hoàn: thu quá tổng, hoặc thu đủ mà khách chuyển sang phòng rẻ hơn (tổng hoá đơn giữ nguyên). Chỉ những hoá đơn này
 * mới cần hỏi máy chủ. Tiền thu làm tròn nghìn nên thiếu dưới 1.000 đ cũng là thu đủ.
 */
export function coTheConHoan({ paid_amount, total_amount }: SoTienHoaDon): boolean {
  const paid = Number(paid_amount ?? 0);
  return paid > 0 && paid > Number(total_amount ?? 0) - 1000;
}

/** Phần thu vượt còn việc phải làm: chưa hoàn hết, phiếu hoàn chưa chi, hoặc chưa biết. */
export const thuVuotConViec = (phan: InvoiceRefundable | undefined): boolean => !phan || phan.refundable > 0 || phan.pending > 0;

/** Một câu cho hoá đơn thu vượt. Chưa đọc được số của máy chủ thì chỉ nói số vượt, không bảo ai hoàn tiền. */
export function cauThuVuot(vuot: number, phan: InvoiceRefundable | undefined, tien: (n: number) => string): string {
  if (!phan) return `Đã thu vượt ${tien(vuot)}`;
  if (phan.refundable > 0) return `${vuot > 0 ? 'Thu vượt, cần' : 'Cần'} hoàn trả khách ${tien(phan.refundable)}`;
  if (phan.pending > 0) return `Đã lập phiếu hoàn ${tien(phan.pending)}, chưa chi`;
  if (phan.refunded > 0) return `Đã hoàn khách ${tien(phan.refunded)}`;
  if (phan.credited > 0) return 'Phần thu vượt đã tính vào tiền thừa của khách';
  return `Đã thu vượt ${tien(vuot)}`;
}

interface KetQuaRpc { data: unknown; error: { code?: string; message?: string } | null }
// Hàm chưa có trong types.ts cho tới lần sinh lại sau khi áp migration. Luôn gọi qua `supabase.rpc(…)`: tách hàm ra biến là
// mất `this`.
const rpc = (fn: string, args: Record<string, unknown>): PromiseLike<KetQuaRpc> =>
  (supabase.rpc as unknown as (f: string, a: Record<string, unknown>) => PromiseLike<KetQuaRpc>)(fn, args);

const so = (x: unknown): number => {
  const n = Number(x);
  if (x === null || x === undefined || !Number.isFinite(n)) throw new TypeError('Máy chủ trả số còn hoàn được không hợp lệ.');
  return n;
};

/** Hoá đơn không có trong kết quả là hoá đơn người này không được ghi nhận thanh toán. */
export async function docConHoanDuoc(ids: readonly string[]): Promise<Record<string, InvoiceRefundable>> {
  const { data, error } = await rpc('invoice_refundable_v1', { p_invoice_ids: [...ids] });
  if (error) throw error;
  if (!Array.isArray(data)) throw new TypeError('Máy chủ trả số còn hoàn được không hợp lệ.');
  return Object.fromEntries((data as Record<string, unknown>[]).map((d) => [String(d.invoice_id), {
    refundable: so(d.refundable), pending: so(d.pending), refunded: so(d.refunded), credited: so(d.credited),
  }]));
}
