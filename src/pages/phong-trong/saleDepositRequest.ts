import { z } from 'zod';
import { diffDaysISO, formatISODateVN } from '@/lib/vnDate';
import type { Building } from './sampleData';

export const MANUAL = 'other';
const required = (message: string) => z.string().trim().min(1, message).max(100, 'Nhập tối đa 100 ký tự.');
const date = z.string().refine(value => diffDaysISO(value, value) === 0, 'Chọn ngày vào ở.');
const digits = z.string().trim().transform(value => value.replace(/\s/g, ''));
const proofs = z.array(z.instanceof(File)).max(4);

export const requestSchema = z.object({
  buildingId: required('Chọn tòa nhà.'),
  roomId: required('Chọn phòng.'),
  otherBuilding: z.string().trim().max(100),
  otherRoom: z.string().trim().max(50),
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
}).superRefine((values, ctx) => {
  if (values.buildingId === MANUAL && !values.otherBuilding) {
    ctx.addIssue({ code: 'custom', path: ['otherBuilding'], message: 'Nhập tên tòa nhà.' });
  }
  if (values.roomId === MANUAL && !values.otherRoom) {
    ctx.addIssue({ code: 'custom', path: ['otherRoom'], message: 'Nhập số phòng.' });
  }
  if ([...values.files, ...values.transfers].reduce((size, file) => size + file.size, 0) > 20 * 1024 * 1024) {
    ctx.addIssue({ code: 'custom', path: ['transfers'], message: 'Tổng tệp vượt 20 MB. Hãy gỡ bớt ảnh.' });
  }
});

export type SaleDeposit = z.infer<typeof requestSchema>;

// Chỉ đọc các mức đã công bố cho sale. Không đưa tỷ lệ vào hồ sơ chia sẻ.
export function commissionNote(building: Building | undefined) {
  return building?.imageTerms?.tiers.flatMap(({ min_months: min, max_months: max, rate_percent: rate }) => {
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < min || max < 1 ||
        !Number.isFinite(rate) || rate < 0 || rate > 100) return [];
    const months = min === max ? String(min) : min + '–' + max;
    return [months + ' tháng · ' + rate.toLocaleString('vi-VN') + '%'];
  }) ?? [];
}

export function buildRequest(values: SaleDeposit, buildings: Building[]) {
  const building = buildings.find(item => item.id === values.buildingId);
  const room = building?.rooms.find(item => item.id === values.roomId);
  if ((!building && values.buildingId !== MANUAL) || (!room && values.roomId !== MANUAL)) return null;
  const sections: { title: string; rows: [string, string][] }[] = [
    { title: 'Khách đặt cọc', rows: [
      ['Họ tên', values.customer],
      ['Điện thoại', values.customerPhone],
      ['CCCD', values.identity],
      ['Ngày bổ sung cọc', formatISODateVN(values.topup)],
      ['Ngày vào ở', formatISODateVN(values.moveIn)],
    ] },
    { title: 'Sale nhận hoa hồng', rows: [
      ['Ngân hàng', values.bank],
      ['Số tài khoản', values.account],
      ['Chủ tài khoản', values.holder],
    ] },
  ];
  if (values.note) sections.push({ title: 'Ghi chú', rows: [['Nội dung', values.note]] });
  return {
    building: building?.name ?? values.otherBuilding,
    room: room ? (room.code || String(room.no)) : values.otherRoom,
    sections,
  };
}

export type CommissionSummary = NonNullable<ReturnType<typeof buildRequest>>;

export function summaryText(data: CommissionSummary) {
  return [
    'Giấy cọc · ' + data.building + ' · Phòng ' + data.room,
    ...data.sections.map(({ title, rows }) =>
      [title, ...rows.map(([label, value]) => label + ' · ' + value)].join('\n')),
  ].join('\n\n');
}
