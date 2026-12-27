/** Số admin lần gần nhất đọc được. Mạng hỏng, danh sách chưa về thì nút «Gọi admin» vẫn dùng được. */
import type { Building } from '../sampleData';

const KEY = 'sale-link:hotline';
const digits = (phone: string | undefined) => (phone ?? '').replace(/\D/g, '');

/** Số chung chủ chọn ở Cài đặt hiển thị; chưa chọn thì lấy số của toà đầu tiên có khai. */
export const hotlineOf = (buildings: readonly Building[]): string =>
  digits(buildings.find((building) => digits(building.hotline))?.hotline ?? buildings.find((building) => digits(building.phone))?.phone);

/** Nút gọi trong phòng: toà có khai số riêng thì gọi số đó, không thì gọi số chung. */
export const buildingPhone = (building: Building, hotline: string): string => digits(building.contactPhone) || hotline;

export function rememberHotline(phone: string): void {
  try { localStorage.setItem(KEY, phone); } catch { /* máy chặn ghi nhớ: lần sau không có số sẵn */ }
}

export function lastHotline(): string {
  try { return digits(localStorage.getItem(KEY) ?? ''); } catch { return ''; }
}
