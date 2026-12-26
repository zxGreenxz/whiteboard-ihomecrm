import { z } from 'zod';
import { diffDaysISO } from '@/lib/vnDate';
import type { DepositBuilding } from '@/lib/saleDepositApi';

const required = (message: string) => z.string().trim().min(1, message).max(100, 'Nhập tối đa 100 ký tự.');
const date = z.string().refine(value => diffDaysISO(value, value) === 0, 'Chọn ngày vào ở.');
const digits = z.string().trim().transform(value => value.replace(/\s/g, ''));
const proofs = z.array(z.instanceof(File)).max(4);

export const requestSchema = z.object({
  amount: z.string().regex(/^[1-9]\d{0,2}(?:\.\d{3}){0,4}$/, 'Nhập số tiền cọc lớn hơn 0.')
    .transform(value => value.replace(/\./g, '')),
  roomId: required('Chọn phòng.'),
  customer: required('Nhập tên khách.'),
  customerPhone: z.string().trim().refine(
    value => /^\+?\d{8,15}$/.test(value.replace(/[ ().-]/g, '')), 'Kiểm tra lại số điện thoại.'),
  identity: digits.pipe(z.string().regex(/^\d{12}$/, 'CCCD gồm 12 chữ số.')),
  topup: z.string().refine(value => !value || diffDaysISO(value, value) === 0, 'Kiểm tra ngày bổ sung.'),
  moveIn: date,
  holder: required('Nhập tên chủ tài khoản.'),
  bank: required('Nhập tên ngân hàng.'),
  account: digits.pipe(z.string().regex(/^\d{4,30}$/, 'Kiểm tra lại số tài khoản.')),
  note: z.string().trim().max(500, 'Ghi chú tối đa 500 ký tự.'),
  files: proofs.min(1, 'Đính kèm giấy cọc để quản lý đối chiếu.'),
  transfers: proofs,
  qr: z.instanceof(File).optional(),
}).superRefine((values, ctx) => {
  if ([...values.files, ...values.transfers, ...(values.qr ? [values.qr] : [])].reduce((size, file) => size + file.size, 0) > 20 * 1024 * 1024) {
    ctx.addIssue({ code: 'custom', path: ['transfers'], message: 'Tổng tệp vượt 20 MB. Hãy gỡ bớt ảnh.' });
  }
});

export type SaleDeposit = z.infer<typeof requestSchema>;

// Chỉ đọc các mức đã công bố cho sale. Không đưa tỷ lệ vào hồ sơ gửi CRM.
export function commissionNote(building: DepositBuilding | undefined) {
  return building?.tiers.flatMap(({ min_months: min, max_months: max, rate_percent: rate }) => {
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < min || max < 1 ||
        !Number.isFinite(rate) || rate < 0 || rate > 100) return [];
    const months = min === max ? String(min) : min + '–' + max;
    return [months + ' tháng · ' + rate.toLocaleString('vi-VN') + '%'];
  }) ?? [];
}
