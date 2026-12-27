// Sửa phiếu ĐÃ VÀO SỔ trong biểu mẫu phiếu thu chi. Máy chủ (`thu_chi_thao_tac_v1`, phần `edit`) nói nhóm ô nào khoá và vì
// sao; tệp này chỉ đổi câu trả lời đó thành ô khoá, dòng chữ và lúc nào phải ghi lý do. Thuần dữ liệu, không React.

import type { FieldValues, Resolver } from 'react-hook-form';
import type { NhomSua, ThuChiNut, ThuChiNutSua } from './hopDong';

const TEN_NHOM: Readonly<Record<NhomSua, string>> = {
  amount: 'số tiền', cashbook: 'sổ quỹ', date: 'ngày', items: 'hạng mục', place: 'toà, phòng', content: 'tên, người nhận', images: 'ảnh',
};

const suaDaVaoSo = (nut: ThuChiNut | undefined): ThuChiNutSua | undefined =>
  (nut?.state === 'DA_CHI' || nut?.state === 'DA_THU' ||
    (nut?.state === 'CHUA_CHI' && nut.edit?.brokerAccounting) ? nut.edit : undefined);

/** Vì sao chưa sửa được một phiếu đã vào sổ. Sửa được, hoặc phiếu chưa vào sổ, thì null. */
export function lyDoChuaSua(nut: ThuChiNut | undefined): string | null {
  const sua = suaDaVaoSo(nut);
  return sua && !sua.allowed ? sua.reason ?? 'Chưa sửa được phiếu này.' : null;
}

/** Nút Sửa của một phiếu đã vào sổ. Máy chủ chưa trả lời thì không bày nút. */
export function nutSuaDaVaoSo(nut: ThuChiNut | undefined): { show: boolean; title: string; disabled?: boolean } {
  if (!suaDaVaoSo(nut)) return { show: false, title: '' };
  const lyDo = lyDoChuaSua(nut);
  return lyDo ? { show: true, title: `Sửa: ${lyDo}`, disabled: true } : { show: true, title: 'Sửa phiếu' };
}

/** Các dòng «Khoá …» ở đầu biểu mẫu. Các ô khoá vì cùng một lý do thì gộp một dòng. */
export function cauKhoaSua(locked: ThuChiNutSua['locked']): string[] {
  const theoLyDo = new Map<string, string[]>();
  for (const nhom of Object.keys(TEN_NHOM) as NhomSua[]) {
    const lyDo = locked[nhom];
    if (lyDo) theoLyDo.set(lyDo, [...(theoLyDo.get(lyDo) ?? []), TEN_NHOM[nhom]]);
  }
  return [...theoLyDo].map(([lyDo, o]) => `Khoá ${o.join(', ')}: ${lyDo}`);
}

/** Phần của phiếu nằm trong sổ quỹ. */
export interface PhanTien { tong: number; so: string | null | undefined; ngay: string | null | undefined }
const xu = (tien: number): number => Math.round(tien * 100);
/** Đổi số tiền, sổ quỹ hoặc ngày là đổi sổ quỹ, nên máy chủ đòi lý do. */
export const doiPhanTien = (truoc: PhanTien, sau: PhanTien): boolean =>
  xu(truoc.tong) !== xu(sau.tong) || (truoc.so || null) !== (sau.so || null) || (truoc.ngay || null) !== (sau.ngay || null);

/** Ô của biểu mẫu thuộc nhóm nào. Ô vắng mặt thì phiếu đã vào sổ không sửa được, nhóm nào mở cũng vậy. */
const NHOM_CUA_O: Readonly<Record<string, NhomSua>> = {
  name: 'content', payer_name: 'content', receive_bank_account: 'content', receive_bank_name: 'content',
  building_id: 'place', room_id: 'place', account_id: 'cashbook', voucher_date: 'date', items: 'items', attachments: 'images',
};
/**
 * Bỏ lỗi của ô đang khoá: người sửa không chữa được ô đó, ví dụ phiếu cũ không gắn toà mà chỉ cần đổi sổ quỹ. Lỗi ở ô đang
 * mở vẫn chặn như thường.
 */
export const boLoiOKhoa = <T extends FieldValues>(resolver: Resolver<T>, khoa: (nhom: NhomSua) => boolean): Resolver<T> =>
  async (values, context, options) => {
    const ketQua = await resolver(values, context, options);
    const conLai = Object.entries(ketQua.errors).filter(([o]) => { const nhom = NHOM_CUA_O[o]; return !!nhom && !khoa(nhom); });
    return conLai.length ? { values: {}, errors: Object.fromEntries(conLai) as typeof ketQua.errors } : { values, errors: {} };
  };

/** Chỉ giữ các ô máy chủ nhận khi sửa phiếu đã vào sổ. Đổi toà thì biểu mẫu tự bỏ khách và hợp đồng; hai ô đó giữ nguyên. */
export const chiOSuaDuoc = (patch: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(patch).filter(([o]) => o in NHOM_CUA_O));
