// Cột rent_month_offset của manager_salary_config (đang chọn) và salary_monthly (đã dùng lúc chốt hoặc trả).

/** Lương tháng T trừ hoá đơn phòng của tháng T + n: 1 = tháng kế (mặc định), 0 = cùng tháng. */
export type RentMonthOffset = 0 | 1;
export const DEFAULT_RENT_MONTH_OFFSET: RentMonthOffset = 1;
/** Trống (kỳ chốt hoặc trả trước khi có lựa chọn này) = tháng kế. Giá trị lạ thì báo lỗi, không đoán tháng để trừ tiền. */
export function readRentMonthOffset(value: unknown): RentMonthOffset {
  if (value == null) return DEFAULT_RENT_MONTH_OFFSET;
  if (value === 0 || value === 1) return value;
  throw new Error("Cấu hình tháng trừ tiền phòng không hợp lệ. Kiểm tra cấu hình lương trước khi tiếp tục.");
}
