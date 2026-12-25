// Ba nút tiền của một phiếu (Chi, Hoàn tác, Huỷ), dựng từ câu trả lời của máy chủ (useThuChiNut). Danh sách, hộp chi tiết,
// điện thoại và phiếu tổng dùng chung tệp này, nên một phiếu ở đâu cũng có cùng bộ nút và cùng câu giải thích.

import { CHI_NHIEU_TOI_DA, type ThuChiNut } from './hopDong';

export interface NutTien {
  hien: boolean;
  duoc: boolean;
  /** Vì sao chưa bấm được: câu của máy chủ, hiện nguyên văn. */
  lyDo: string | null;
}
export interface CacNutTien { chi: NutTien; hoanTac: NutTien; huy: NutTien }

const AN: NutTien = { hien: false, duoc: false, lyDo: null };
const nutTien = (hien: boolean, { allowed, reason }: { allowed: boolean; reason: string | null }): NutTien =>
  (hien ? { hien, duoc: allowed, lyDo: allowed ? null : reason } : AN);

/** Chưa có câu trả lời của máy chủ thì không bày nút nào: không tự đoán. */
export function cacNutTien(nut: ThuChiNut | undefined): CacNutTien {
  if (!nut) return { chi: AN, hoanTac: AN, huy: AN };
  return {
    chi: nutTien(nut.state === 'CHUA_CHI' || nut.state === 'CHO_THU', nut.pay),
    // Phiếu thu không có Hoàn tác (sai thì Huỷ rồi lập lại), nên chỉ hiện khi máy chủ nói làm được.
    hoanTac: nutTien(nut.state === 'DA_CHI' || (nut.state === 'DA_THU' && nut.undo.allowed), nut.undo),
    huy: nutTien(nut.state !== 'DA_HUY', nut.cancel),
  };
}

/**
 * Câu «vì sao chưa bấm được» in dưới hàng nút: điện thoại không có chữ nổi khi rê chuột. Lý do trùng nhau chỉ nói một lần;
 * Sửa phiếu đã vào sổ mượn câu của Hoàn tác, chỉ khác động từ, nên cũng tính là trùng.
 */
export function cauChuaBamDuoc({ chi, hoanTac, huy }: CacNutTien, laThu: boolean, lyDoSua: string | null = null): string[] {
  const theoLyDo = new Map<string, { lyDo: string; viec: string[] }>();
  for (const [viec, lyDo] of [[laThu ? 'thu' : 'chi', chi.lyDo], ['hoàn tác', hoanTac.lyDo], ['sửa', lyDoSua], ['huỷ', huy.lyDo]] as const) {
    if (!lyDo) continue;
    const khoa = lyDo.replace(/hoàn tác/g, 'sửa');
    const nhom = theoLyDo.get(khoa) ?? { lyDo, viec: [] };
    nhom.viec.push(viec);
    theoLyDo.set(khoa, nhom);
  }
  return [...theoLyDo.values()].map(({ lyDo, viec }) => `Chưa ${viec.join(', ')} được: ${lyDo}`);
}

/** Phiếu tick chọn được để Chi nhiều phiếu một lần. */
export const chonChiDuoc = (nut: ThuChiNut | undefined): boolean => nut?.state === 'CHUA_CHI' && nut.pay.allowed;

/** Sổ bắt buộc của một lượt chi. `lech`: các phiếu bắt buộc hai sổ khác nhau, không chi chung một lần được. */
export function soBatBuoc(nut: readonly ThuChiNut[]): { cashbookId: string | null; lech: boolean } {
  const so = [...new Set(nut.flatMap(item => item.pay.lockedCashbookId ?? []))];
  return { cashbookId: so.length === 1 ? so[0] ?? null : null, lech: so.length > 1 };
}

/** Thêm phiếu vào danh sách đang chọn, dừng ở mức tối đa của một lần chi. */
export const themVaoLuotChi = <T extends { id: string }>(dangChon: readonly T[], them: readonly T[]): T[] =>
  [...dangChon, ...them.filter(phieu => !dangChon.some(item => item.id === phieu.id))].slice(0, CHI_NHIEU_TOI_DA);
