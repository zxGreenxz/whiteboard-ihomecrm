// Câu báo sau khi LẬP một phiếu chi, dựa trên trạng thái THẬT của phiếu vừa lưu: đủ ảnh và người lập giữ sổ đã chọn thì
// máy chủ chi luôn trong cùng lần lưu (Đã chi); thiếu một điều thì phiếu nằm ở Chưa chi, câu báo nói đúng điều còn thiếu.
// Thuần dữ liệu: không gọi mạng, không React.

import { formatVND } from '@/lib/utils';
import { vnTodayISO } from '@/lib/vnDate';
import { gopCau, suyTrangThai, type DongPhieu, type ThuChiCanhBao } from './hopDong';

/** Phiếu vừa lập, đọc lại từ máy chủ. Ô nào chưa đọc được thì để trống: câu báo bớt chi tiết chứ không đoán. */
export interface PhieuVuaLap extends DongPhieu {
  code?: string | null;
  total_amount?: number | null;
  account_id?: string | null;
  account_name?: string | null;
  voucher_date?: string | null;
  attachment_count?: number | null;
  warnings?: readonly ThuChiCanhBao[];
}

/** Những gì người lập đã chọn trên form: phiếu Chưa chi để trống sổ nên phải có phần này mới biết vì sao chưa chi. */
export interface DaChonKhiLap {
  accountId: string | null;
  soAnh: number;
  /** Ngày phiếu, 'YYYY-MM-DD'. */
  ngay: string;
}

/**
 * Sổ đưa ra cho ô Sổ quỹ của phiếu CHI: sổ tiền thật người lập đang giữ, vì chỉ sổ đó chi được lúc lưu. `vai` chưa tải xong
 * thì tạm để mọi sổ tiền thật, máy chủ vẫn là nơi quyết. `soTrenPhieu`: sổ đang ghi trên phiếu cũ, luôn giữ lại.
 */
export function soDeChi<T extends { id: string; is_virtual?: boolean | null }>(
  accounts: readonly T[],
  vai: readonly { cashbook_id: string; possession_kind: string }[] | null | undefined,
  soTrenPhieu?: string | null,
): T[] {
  const giu = Array.isArray(vai) ? new Set(vai.filter(item => item.possession_kind === 'CUSTODIAN').map(item => item.cashbook_id)) : null;
  return accounts.filter(a => a.id === soTrenPhieu || (!a.is_virtual && (!giu || giu.has(a.id))));
}

/** Lời nhắc dưới ô Sổ quỹ khi lập phiếu chi. */
export const NHAC_SO_KHI_LAP_CHI = 'Chọn sổ bạn đang giữ. Có ảnh và đúng sổ thì lưu là Đã chi.';
/** Lời nhắc khi người lập không giữ sổ nào. */
export const NHAC_KHONG_GIU_SO = 'Bạn chưa giữ sổ quỹ nào. Phiếu lưu ở Chưa chi, người giữ sổ sẽ bấm Chi.';
/** Ô chọn sổ để chi mà người bấm không giữ sổ nào. */
export const KHONG_GIU_SO_NAO = 'Bạn chưa giữ sổ quỹ nào nên không chi được. Nhờ chủ công ty giao sổ.';
/** Dòng bỏ chọn sổ trong ô Sổ quỹ của phiếu chi. */
export const BO_CHON_SO = { value: '__none__', label: 'Chưa chọn' } as const;

/** Tên sổ trong câu: nhiều sổ tên đã có sẵn chữ «Sổ». */
const tenSo = (name: string): string => (/^sổ\s/i.test(name) ? name : `sổ ${name}`);

/** Những điều còn thiếu khiến phiếu chi vừa lập chưa vào sổ. Rỗng: không biết chắc vì sao. */
export function conThieuGi(phieu: PhieuVuaLap, chon?: DaChonKhiLap, homNay: string = vnTodayISO()): string[] {
  const soAnh = chon ? chon.soAnh : phieu.attachment_count;
  const ngay = chon ? chon.ngay : phieu.voucher_date;
  const thieu = [
    ...(chon && !chon.accountId ? ['chưa chọn sổ quỹ'] : []),
    ...(soAnh === 0 ? ['thiếu ảnh chứng từ'] : []),
    ...(ngay && ngay > homNay ? ['chưa tới ngày ghi trên phiếu'] : []),
  ];
  // Đủ cả ba mà phiếu vẫn để trống sổ: máy chủ thấy người lập không giữ sổ đó.
  if (!thieu.length && phieu.account_id === null) thieu.push(chon ? 'bạn không giữ sổ này hoặc sổ đã chốt ngày đó' : 'chưa chọn sổ quỹ bạn đang giữ');
  return thieu;
}

export interface CauLapPhieu {
  kind: 'success' | 'warning';
  /** Câu chính, chưa gồm cảnh báo. */
  cau: string;
  /** Cảnh báo của lần chi (vượt mức…): chỉ có khi phiếu đã vào sổ, không bao giờ chặn. */
  canhBao: readonly ThuChiCanhBao[];
}

export function cauLapPhieuChi(phieu: PhieuVuaLap, chon?: DaChonKhiLap, homNay?: string): CauLapPhieu {
  const ma = phieu.code ? ` ${phieu.code}` : '';
  const trangThai = suyTrangThai({ ...phieu, type: 'EXPENSE' });
  if (trangThai === 'DA_CHI') {
    const tien = phieu.total_amount == null ? '' : ` ${formatVND(phieu.total_amount)}`;
    const tuSo = phieu.account_name ? ` từ ${tenSo(phieu.account_name)}` : '';
    const canhBao = phieu.warnings ?? [];
    return { kind: canhBao.length ? 'warning' : 'success', cau: `Đã chi${tien}${tuSo}${ma ? ` (phiếu${ma})` : ''}.`, canhBao };
  }
  if (trangThai === 'GHI_NHAN') return { kind: 'success', cau: `Đã lưu phiếu${ma}. Ghi nhận nội bộ, không trừ sổ quỹ.`, canhBao: [] };
  if (trangThai === 'CHUA_CHI' && phieu.posting_status) {
    const thieu = conThieuGi(phieu, chon, homNay);
    return {
      // Đã chọn sổ tức là định chi ngay: chưa chi được thì phải để ý. Bỏ trống sổ là lưu trước, chi sau.
      kind: chon?.accountId ? 'warning' : 'success',
      cau: thieu.length ? `Đã lưu phiếu${ma}, chưa chi: ${thieu.join(', ')}.` : `Đã lưu phiếu${ma}, chưa chi. Bấm Chi khi trả tiền.`,
      canhBao: [],
    };
  }
  return { kind: 'warning', cau: `Đã lưu phiếu${ma}. Tải lại danh sách để xem phiếu đã chi chưa.`, canhBao: [] };
}

export interface CauLapPhieuTong extends CauLapPhieu {
  /** Số phiếu lẻ đã vào sổ và còn Chưa chi, đếm trên trạng thái đọc lại được. */
  daChi: number;
  chuaChi: number;
}

/**
 * Câu báo sau khi lập phiếu tổng CHI: mỗi phiếu lẻ theo cùng luật với phiếu lập một mình. `soPhieu`: số phiếu lẻ đã tạo;
 * `phieu`: các phiếu đọc lại được. Đọc thiếu phiếu nào thì không đoán, chỉ nhắc tải lại danh sách.
 */
export function cauLapPhieuTong(phieu: readonly PhieuVuaLap[], soPhieu: number, chon: DaChonKhiLap, homNay?: string): CauLapPhieuTong {
  const theo = (state: 'DA_CHI' | 'CHUA_CHI') => phieu.filter(item => item.posting_status && suyTrangThai({ ...item, type: 'EXPENSE' }) === state);
  const daChi = theo('DA_CHI');
  const chuaChi = theo('CHUA_CHI');
  const dem = { daChi: daChi.length, chuaChi: chuaChi.length };
  if (daChi.length + chuaChi.length < soPhieu) return { ...dem, kind: 'warning', cau: `Đã lưu phiếu tổng gồm ${soPhieu} phiếu. Tải lại danh sách để xem phiếu nào đã chi.`, canhBao: [] };
  const tong = daChi.reduce((sum, item) => sum + (item.total_amount ?? 0), 0);
  const tuSo = daChi[0]?.account_name ? ` từ ${tenSo(daChi[0].account_name)}` : '';
  // Cả đợt chung sổ, ảnh, ngày nên thiếu gì là thiếu ở mọi phiếu. Có phiếu đã chi tức là không thiếu mấy thứ đó.
  const thieu = daChi.length ? [] : [...new Set(chuaChi.flatMap(item => conThieuGi(item, chon, homNay)))];
  const canhBao = daChi.flatMap(item => item.warnings ?? []);
  return {
    ...dem,
    kind: canhBao.length || (chuaChi.length && chon.accountId) ? 'warning' : 'success',
    cau: `Đã lưu phiếu tổng: ${[
      ...(daChi.length ? [`${daChi.length} phiếu đã chi, tổng ${formatVND(tong)}${tuSo}`] : []),
      ...(chuaChi.length ? [`${chuaChi.length} phiếu chưa chi${thieu.length ? ` (${thieu.join(', ')})` : ''}`] : []),
    ].join('; ')}.`,
    canhBao,
  };
}

/** Câu chính kèm luôn cảnh báo, cho nơi chỉ hiện được một dòng chữ. */
export const cauKemCanhBao = ({ cau, canhBao }: Pick<CauLapPhieu, 'cau' | 'canhBao'>): string =>
  (canhBao.length ? `${cau} Cảnh báo: ${gopCau(canhBao.map(item => item.text))}` : cau);
