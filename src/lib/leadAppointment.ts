import { salePolicyTimeToIso as vietnamTimeToIso } from './saleRoomPolicyTypes';
import { formatISODateVN } from './vnDate';

// datetime-local không mang múi giờ. Giống lịch sale, dùng giờ Việt Nam ngay
// cả trên máy đặt giờ khác. Lưu lại không sửa phải giữ nguyên cả giây lẻ.
export function appointmentInput(value?: string | null): string {
  if (!value) return '';
  return new Date(Date.parse(value) + 7 * 60 * 60 * 1000).toISOString().slice(0, 16);
}

export function appointmentInstant(input?: string | null, original?: string | null) {
  if (!input) return null;
  if (original && input === appointmentInput(original)) return original;
  return vietnamTimeToIso(input);
}

export function appointmentLabel(value: string) {
  const input = appointmentInput(value);
  return formatISODateVN(input) + ' ' + input.slice(11);
}
