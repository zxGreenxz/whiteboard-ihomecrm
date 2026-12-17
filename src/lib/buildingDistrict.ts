import { z } from 'zod';
import { FinancialWorkflowError } from '@/lib/financialWorkflowError';

/**
 * «Khu vực (quận cũ)» của toà nhà — lưu ở cột `buildings.district` sẵn có.
 *
 * Từ 07/2025 địa chỉ hành chính chỉ còn hai cấp (Tỉnh/TP → Phường/Xã), nhưng link phòng trống công khai vẫn lọc theo quận
 * cũ. Chủ chốt 06/12/2026: giữ tên quận cũ làm «Khu vực» và bắt buộc chọn khi tạo / sửa toà. Trường này độc lập với địa chỉ
 * hành chính: đổi khu vực không xoá phường đã nhập.
 *
 * Giá trị viết đúng định dạng đang có trên production (đọc `select distinct district from buildings` 06/12/2026: «Quận Gò
 * Vấp», «Quận Tân Bình», «Quận Tân Phú», «Quận 1», «Quận 3», «Quận 12») — cũng là tên của API địa chỉ cũ
 * (provinces.open-api.vn v1), nên toà chọn từ danh sách này vẫn tra được danh sách phường cũ.
 */
export const KHU_VUC_LABEL = 'Khu vực (quận cũ)';
export const KHU_VUC_HINT = 'Dùng để lọc ở link phòng trống';
/** Ngắn vì dòng gợi ý «Dùng để lọc ở link phòng trống» luôn hiện ngay trên câu báo. */
export const KHU_VUC_REQUIRED_MESSAGE = 'Chọn Khu vực (quận cũ) cho toà';

export interface LegacyDistrict {
  value: string;
  /** Ghi chú hiển thị cạnh tên, không lưu vào database. */
  note?: string;
}

/** Quận/huyện CŨ của TP.HCM (trước 07/2025). TP Thủ Đức gộp Quận 2, Quận 9, Quận Thủ Đức cũ — production chưa dùng ba tên lẻ đó. */
export const HCM_LEGACY_DISTRICTS: readonly LegacyDistrict[] = [
  { value: 'Quận 1' },
  { value: 'Quận 3' },
  { value: 'Quận 4' },
  { value: 'Quận 5' },
  { value: 'Quận 6' },
  { value: 'Quận 7' },
  { value: 'Quận 8' },
  { value: 'Quận 10' },
  { value: 'Quận 11' },
  { value: 'Quận 12' },
  { value: 'Quận Bình Thạnh' },
  { value: 'Quận Gò Vấp' },
  { value: 'Quận Phú Nhuận' },
  { value: 'Quận Tân Bình' },
  { value: 'Quận Tân Phú' },
  { value: 'Quận Bình Tân' },
  { value: 'Thành phố Thủ Đức', note: 'gồm Quận 2, Quận 9, Quận Thủ Đức cũ' },
  { value: 'Huyện Bình Chánh' },
  { value: 'Huyện Hóc Môn' },
  { value: 'Huyện Củ Chi' },
  { value: 'Huyện Nhà Bè' },
  { value: 'Huyện Cần Giờ' },
];

/** Bỏ dấu, chữ thường, gom khoảng trắng — để so tên địa danh gõ tay. */
function plain(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Production có ba cách ghi: «Hồ Chí Minh», «TP Hồ Chí Minh», «Thành phố Hồ Chí Minh». */
export function isHoChiMinhCity(province: string | null | undefined): boolean {
  if (!province) return false;
  const text = plain(province);
  return text.includes('ho chi minh') || /(^|\s)(tp\s?)?hcm(\s|$)/.test(text) || text.includes('sai gon');
}

/** So tên tỉnh/thành bỏ tiền tố («Thành phố», «Tỉnh», «TP») và dấu: «Hồ Chí Minh» trùng «Thành phố Hồ Chí Minh». */
export function sameProvinceName(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const core = (value: string) => plain(value).replace(/^(thanh pho|tinh|tp)\s+/, '');
  return core(a) === core(b);
}

export function normalizeBuildingDistrict(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

export function hasBuildingDistrict(value: string | null | undefined): boolean {
  return normalizeBuildingDistrict(value).length > 0;
}

/** Ô bắt buộc ở form tạo / sửa toà. */
export const buildingDistrictSchema = z
  .string()
  .transform(normalizeBuildingDistrict)
  .pipe(z.string().min(1, KHU_VUC_REQUIRED_MESSAGE));

export interface DistrictChoice {
  value: string;
  label: string;
}

export interface DistrictChoices {
  /** `manual`: không có danh sách nào để chọn ⇒ nhập tay. */
  mode: 'select' | 'manual';
  options: DistrictChoice[];
  /** Cho thêm lựa chọn «nhập tay» khi danh sách có thể không đủ (tỉnh chưa rõ, tỉnh khác TP.HCM). */
  allowManual: boolean;
}

/**
 * Danh sách cho ô Khu vực: TP.HCM ⇒ danh sách cố định ở trên; tỉnh chưa chọn ⇒ danh sách TP.HCM kèm «nhập tay»; tỉnh khác
 * ⇒ danh sách quận từ API (nếu có), không có thì nhập tay. Giá trị đang lưu không nằm trong danh sách vẫn được giữ làm một
 * lựa chọn, để mở form sửa không làm mất dữ liệu cũ.
 */
export function buildingDistrictChoices(input: {
  province?: string | null;
  apiDistricts?: readonly string[] | null;
  current?: string | null;
}): DistrictChoices {
  const province = (input.province ?? '').trim();
  const fromHcm = HCM_LEGACY_DISTRICTS.map(item => ({
    value: item.value,
    label: item.note ? `${item.value} (${item.note})` : item.value,
  }));
  let options: DistrictChoice[];
  let allowManual: boolean;
  if (!province) {
    options = fromHcm;
    allowManual = true;
  } else if (isHoChiMinhCity(province)) {
    options = fromHcm;
    allowManual = false;
  } else {
    const names = Array.from(new Set((input.apiDistricts ?? []).map(normalizeBuildingDistrict).filter(Boolean)));
    options = names.map(name => ({ value: name, label: name }));
    allowManual = true;
  }
  if (options.length === 0) return { mode: 'manual', options: [], allowManual: false };
  const current = normalizeBuildingDistrict(input.current);
  if (current && !options.some(option => option.value === current)) {
    options = [{ value: current, label: `${current} (giá trị hiện tại)` }, ...options];
  }
  return { mode: 'select', options, allowManual };
}

/** Lời từ chối rõ (không phải kết quả chưa rõ): form hiện nguyên câu, không ghi gì. */
export class BuildingDistrictMissingError extends FinancialWorkflowError {
  constructor(operation: string) {
    super(`Chưa ${operation}: thiếu ${KHU_VUC_LABEL}. Chọn khu vực trước khi lưu — ${KHU_VUC_HINT.toLowerCase()}.`, 'failure', []);
  }
}

/** Hàng rào cuối ở lớp ghi: không để toà mới (hay lần sửa) ghi `district` rỗng một cách âm thầm. */
export function assertBuildingDistrict(value: string | null | undefined, operation: string): string {
  const district = normalizeBuildingDistrict(value);
  if (!district) throw new BuildingDistrictMissingError(operation);
  return district;
}

/** Toà thật (không phải toà ảo) đang thiếu khu vực — để báo lại cho người quản lý. */
export function buildingsMissingDistrict<T extends { district?: string | null; is_virtual?: boolean | null }>(
  buildings: readonly T[],
): T[] {
  return buildings.filter(building => !building.is_virtual && !hasBuildingDistrict(building.district));
}
