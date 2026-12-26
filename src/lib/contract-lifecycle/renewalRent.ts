import { z } from 'zod';
import { addDaysISO, vnTodayISO } from '@/lib/vnDate';

export function defaultRentDate(endDate?: string | null, today = vnTodayISO()) {
  const nextDay = addDaysISO(endDate, 1);
  return nextDay && nextDay > today ? nextDay : today;
}

export function firstRentMonth(day: string) {
  if (!day) return '';
  const month = day.slice(0, 7);
  return Number(day.slice(-2)) <= 6 ? month : addDaysISO(month + '-01', 31)?.slice(0, 7) ?? '';
}

export function displayRentMonth(month: string) {
  return Number(month.slice(-2)) + '/' + month.slice(0, 4);
}

export function previousRentMonth(month: string) {
  return addDaysISO(month + '-01', -1)?.slice(0, 7) ?? '';
}

const renewalPrice = z.object({
  id:z.string(), status:z.literal('COMPLETED'), created_at:z.string(), old_end_date:z.string(),
  old_rent_price:z.number().nonnegative(), rent_effective_from:z.iso.date(), rent_effective_month:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
});

interface RentalContract {
  rent_price: number;
  contract_extensions?: readonly unknown[];
}

function orderedPrices(contract: RentalContract, field: 'rent_effective_from' | 'rent_effective_month') {
  const prices = (contract.contract_extensions ?? [])
    .flatMap(row => {
      const parsed = renewalPrice.safeParse(row);
      return parsed.success ? [parsed.data] : [];
    })
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)
      || a.old_end_date.localeCompare(b.old_end_date) || a.id.localeCompare(b.id));
  // Dòng ghi sau thay lịch còn chờ từ mốc mới. Chỉ sửa bản sao do Zod trả về.
  for (let i = prices.length - 2; i >= 0; i--) {
    const current = prices[i];
    const next = prices[i + 1];
    if (current && next && current[field] > next[field]) current[field] = next[field];
  }
  return prices;
}

export function moveOutRent(contract: RentalContract, day?: string) {
  const future = day ? orderedPrices(contract, 'rent_effective_from')
    .find(row => row.rent_effective_from > day) : undefined;
  return Number(future?.old_rent_price ?? contract.rent_price) || 0;
}

export function renewalRentNote(contract: RentalContract, today: string) {
  const rows = orderedPrices(contract, 'rent_effective_month');
  const first = rows.find(row => row.rent_effective_month >= today.slice(0, 7));
  if (!first?.rent_effective_month || first.old_rent_price == null) return null;
  const month = first.rent_effective_month;
  const next = rows.find(row => row.rent_effective_month > month);
  const price = next?.old_rent_price ?? contract.rent_price;
  return 'Giá ' + price.toLocaleString('vi-VN') + 'đ tính từ hoá đơn tháng ' + displayRentMonth(month)
    + '. Trước đó ' + first.old_rent_price.toLocaleString('vi-VN') + 'đ.';
}
