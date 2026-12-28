// «Sale sẽ thấy»: dựng thử tin từ mẫu lời đang soạn. Phòng, giá và số gọi là ví dụ, chỉ ngày và link là thật.
import { formatISODayMonth, vnTodayISO } from '@/lib/vnDate';
import type { KhoiTin } from '../automationConfig';

/** Một chỗ tự điền trong mẫu lời, ví dụ {ma_phong}, kèm chữ ví dụ để dựng thử. */
export interface FillIn { key: string; label: string; sample: string }

const HOTLINE: FillIn = { key: 'hotline', label: 'Số gọi', sample: '0900 000 000' };

export const introFields = (shareUrl: string, now: Date): FillIn[] => [
  { key: 'ngay', label: 'Ngày', sample: formatISODayMonth(vnTodayISO(now)) },
  { key: 'so_phong', label: 'Số phòng', sample: '10' },
  { key: 'link', label: 'Link', sample: shareUrl },
  HOTLINE,
];

export const ROOM_FIELDS: readonly FillIn[] = [
  { key: 'ma_phong', label: 'Mã phòng', sample: '101' },
  { key: 'toa', label: 'Toà', sample: 'Toà Ví Dụ' },
  { key: 'dia_chi', label: 'Địa chỉ', sample: '12 Đường Ví Dụ' },
  { key: 'gia', label: 'Giá', sample: '4.500.000' },
  { key: 'dien_tich', label: 'Diện tích', sample: '25m²' },
  { key: 'loai_phong', label: 'Loại phòng', sample: 'Phòng gác' },
  { key: 'noi_that', label: 'Nội thất', sample: 'giường, tủ, máy lạnh' },
  { key: 'mo_ta', label: 'Mô tả', sample: 'Cửa sổ lớn, gần chợ' },
  { key: 'tinh_trang', label: 'Tình trạng', sample: 'Trống sẵn' },
  { key: 'khuyen_mai', label: 'Khuyến mãi', sample: 'Giảm 200.000 tháng đầu' },
  HOTLINE,
];

/** Cùng luật với chương trình gửi (dienMau trong worker/lib/automation.js): chỗ không có dữ liệu thì bỏ trống. */
export function fillTemplate(template: string, fields: readonly FillIn[]): string {
  const values = new Map(fields.map(({ key, sample }) => [key, sample]));
  return template.replace(/\{(\w+)\}/g, (_, key: string) => values.get(key) ?? '').replace(/\n{3,}/g, '\n\n').trim();
}

/** Dòng «@all» cuối lời mở đầu, dùng để nhắc cả nhóm. */
const CALL_ALL = /(?:^|\n)@all\s*$/;

/**
 * Lời mở đầu như nhóm sẽ nhận. Cùng luật với xepLo trong worker/lib/automation.js: dòng «@all» chỉ còn khi phần này gửi sau cùng
 * và lượt đó có ảnh bảng. Ngày Gọn không gửi từng phòng nên không tính phần đó.
 */
export function introPreview(template: string, blocks: readonly KhoiTin[], fields: readonly FillIn[]) {
  const text = fillTemplate(template, fields);
  const last = blocks.filter(part => part !== 'room_details').at(-1);
  return { callsAll: CALL_ALL.test(text), text: last === 'link' && blocks.includes('table_image') ? text : text.replace(CALL_ALL, '').trim() };
}
