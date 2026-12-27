import { z } from 'zod';

const reading = z.number().nonnegative().finite();
export const transferMeters = z.array(z.object({
  meter_id: z.string().guid(), meter_name: z.string(), previous_reading: reading,
  reading_id: z.string().guid().nullable(), eff: z.iso.date().nullable(), qr: z.boolean(), unit_price: reading,
}));
export const transferCharges = z.array(z.object({
  id: z.string().guid(), contract_id: z.string().guid(), transfer_date: z.iso.date(),
  room_name: z.string(), previous_reading: reading, current_reading: reading,
  unit_price: reading, amount: reading, invoiced: z.boolean(), cancelled_on_forfeit: z.boolean().optional(),
}));
export type TransferCharge = z.infer<typeof transferCharges>[number];

const fmt = (n: number) => n.toLocaleString('vi-VN');
export function pendingElectricLines(charges: readonly TransferCharge[] | undefined, contractId: string, forfeit = false) {
  return (charges ?? []).filter(c => (!c.invoiced || (forfeit && c.cancelled_on_forfeit)) && c.amount > 0 && c.contract_id === contractId).map(c => ({
    room_transfer_electric_charge_id: c.id,
    type: 'OTHER' as const, accounting_class: 'REVENUE' as const,
    description: `Điện phòng cũ ${c.room_name} (${fmt(c.previous_reading)} → ${fmt(c.current_reading)}, ${fmt(c.current_reading - c.previous_reading)} số)`,
    unit_price: c.amount, quantity: 1, coefficient: 1,
  }));
}

export function transferNumberError(input: string, previous: number) {
  if (!input.trim()) return 'Nhập số cuối ngày chuyển.';
  const n = Number(input);
  if (!Number.isFinite(n) || n > 99999999.99 || Math.abs(n * 100 - Math.round(n * 100)) > 0.00001)
    return 'Nhập tối đa 8 số nguyên và 2 số lẻ.';
  if (n < previous) return `Số cuối phải từ ${fmt(previous)} trở lên.`;
}
