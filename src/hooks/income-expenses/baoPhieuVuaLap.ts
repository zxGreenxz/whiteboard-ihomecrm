import { toast } from 'sonner';
import { baoDaChi } from '@/hooks/thu-chi/useThuChiChi';
import { readCreatedVoucherReceipt } from '@/lib/createdVoucherReceipt';
import { cauLapPhieuChi, type CauLapPhieu, type DaChonKhiLap } from '@/lib/thuChi/lapPhieu';

/** Hiện câu báo của một lần lập phiếu chi (một phiếu hay phiếu tổng). Cảnh báo của lần chi nằm ở dòng dưới. */
export function baoLapPhieu({ kind, cau, canhBao }: CauLapPhieu): void {
  if (canhBao.length) baoDaChi(cau, canhBao);
  else toast[kind](cau);
}

/**
 * Báo kết quả một phiếu CHI vừa lập: đọc lại phiếu rồi nói «Đã chi … từ sổ …» hay «chưa chi: thiếu gì». Gọi mà không chờ:
 * phiếu đã lưu xong, form không phải đứng đợi một lượt đọc.
 */
export async function baoPhieuChiVuaLap(phieu: unknown, chon: DaChonKhiLap): Promise<void> {
  baoLapPhieu(cauLapPhieuChi(await readCreatedVoucherReceipt(phieu), chon));
}
