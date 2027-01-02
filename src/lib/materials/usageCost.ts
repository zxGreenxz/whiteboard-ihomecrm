import type { Material, MaterialUsageItem } from '@/types/material';
import { roundQuantity } from './quantity';

type Line = Pick<MaterialUsageItem, 'material_id' | 'quantity'>;
type PricedLine = Line & Pick<MaterialUsageItem, 'unit_cost_at_usage'>;

export function usageQuantities(lines: readonly Line[]): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const { material_id, quantity } of lines) {
    totals[material_id] = roundQuantity((totals[material_id] ?? 0) + Number(quantity));
  }
  return totals;
}

// Số lượng và đơn giá trong kho đều có hai số lẻ. Nhân bằng số nguyên để làm tròn đúng cả khi giá nằm giữa hai mức.
const hundredths = (value: number) => BigInt(Math.round(value * 100));

function averageCost(amount: bigint, quantity: number): bigint {
  const units = hundredths(quantity);
  return (amount + units / 2n) / units;
}

function unitCost(oldQuantity: number, oldAmount: bigint, quantity: number, stockCost: number): number {
  // Như material_job_answer_v1, làm tròn giá chung cũ trước khi tính phần tăng.
  const oldCost = oldQuantity > 0 ? averageCost(oldAmount, oldQuantity) : 0n;
  if (oldCost === 0n) return stockCost;
  if (quantity <= oldQuantity || stockCost <= 0) return Number(oldCost) / 100;
  const extra = roundQuantity(quantity - oldQuantity);
  const amount = hundredths(oldQuantity) * oldCost + hundredths(extra) * hundredths(stockCost);
  return Number(averageCost(amount, quantity)) / 100;
}

/** Tính chung theo món, giữ nguyên từng dòng người dùng đã nhập. */
export function priceUsageItems(
  previous: readonly PricedLine[],
  next: readonly Line[],
  materials: readonly Pick<Material, 'id' | 'avg_unit_cost'>[],
): PricedLine[] {
  const before = usageQuantities(previous);
  const after = usageQuantities(next);
  const amounts = new Map<string, bigint>();
  for (const item of previous) {
    const amount = hundredths(item.quantity) * hundredths(item.unit_cost_at_usage);
    amounts.set(item.material_id, (amounts.get(item.material_id) ?? 0n) + amount);
  }
  const stock = new Map(materials.map(item => [item.id, Number(item.avg_unit_cost ?? 0)]));
  return next.map(({ material_id, quantity }) => ({
    material_id,
    quantity,
    unit_cost_at_usage: unitCost(before[material_id] ?? 0, amounts.get(material_id) ?? 0n, after[material_id], stock.get(material_id) ?? 0),
  }));
}
