// Chia tiền của phiếu chi vào từng món.
import type { MatchMaterial } from '@/types/materialFlow';

export interface AmountLine {
  quantity: number | null;
  line_total: number | null;
  material_id: string | null;
}

const THOUSAND = 1000;
const sumOf = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);
const isAmount = (value: number | null): value is number => value !== null && Number.isSafeInteger(value) && value >= 0;

function largestIndex(values: readonly number[]): number {
  return values.reduce((best, value, index) => best < 0 || value > values[best]! ? index : best, -1);
}

/** Mỗi dòng có ít nhất 1, lấy bớt từ dòng lớn nhất. */
function atLeastOne(values: number[]): number[] {
  const result = [...values];
  for (const [index, value] of values.entries()) {
    if (value > 0) continue;
    const largest = largestIndex(result);
    if (result[largest]! < 2) return result;
    result[largest]! -= 1;
    result[index] = 1;
  }
  return result;
}

/** Chia đúng từng đồng theo trọng số; phần dư vào các dòng có phần lẻ lớn hơn. Không dòng nào có trọng số thì chia đều. */
export function allocateAmounts(total: number, weights: ReadonlyArray<number | null>): number[] {
  const safe = Math.max(0, Math.round(total));
  const positive = weights.map(value => (value !== null && Number.isFinite(value) && value > 0 ? value : 0));
  const base = sumOf(positive) > 0 ? positive : weights.map(() => 1);
  const weight = sumOf(base);
  const exact = base.map(value => (safe * value) / weight);
  const values = exact.map(Math.floor);
  const byFraction = exact.map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((left, right) => right.rest - left.rest || left.index - right.index);
  for (const { index } of byFraction.slice(0, safe - sumOf(values))) values[index]! += 1;
  return atLeastOne(values);
}

/** Tiền ước tính: tròn 1.000 đ cho dễ đọc, phần lẻ của phiếu dồn vào dòng lớn nhất. */
export function splitEstimate(total: number, weights: ReadonlyArray<number | null>): number[] {
  const safe = Math.max(0, Math.round(total));
  const thousands = Math.floor(safe / THOUSAND);
  if (thousands < weights.length) return allocateAmounts(safe, weights);
  const values = allocateAmounts(thousands, weights).map(value => value * THOUSAND);
  const largest = largestIndex(values);
  if (largest >= 0) values[largest]! += safe - thousands * THOUSAND;
  return values;
}

/** Tiền của dòng theo giá mua lần trước; chưa có giá thì null. */
export function linePrice(line: AmountLine, materials: readonly MatchMaterial[]): number | null {
  const material = materials.find(item => item.id === line.material_id);
  const price = material?.last_unit_price ?? material?.avg_unit_cost ?? 0;
  return price > 0 && line.quantity && line.quantity > 0 ? price * line.quantity : null;
}

/** Tiền của dòng có hợp với số lượng đang ghi, theo giá mua lần trước. Món chưa có giá thì chưa biết, coi như không. */
export function priceFits(line: AmountLine, materials: readonly MatchMaterial[]): boolean {
  const price = linePrice(line, materials);
  const amount = line.line_total ?? 0;
  return price !== null && amount >= price * 0.6 && amount <= price * 1.6;
}

/** Trọng số để ước tính: giá lần trước; món chưa có giá thì chia đều phần các món kia chưa dùng hết. */
function estimateWeights(prices: ReadonlyArray<number | null>, total: number): ReadonlyArray<number | null> {
  const known = sumOf(prices.map(price => price ?? 0));
  const missing = prices.filter(price => price === null).length;
  if (known <= 0 || known >= total || !missing) return prices;
  return prices.map(price => price ?? (total - known) / missing);
}

/** Tiền từng dòng; `estimated` cho biết dòng nào không đọc được tiền riêng nên phải ước tính. */
export function allocateLineAmounts(lines: readonly AmountLine[], total: number, materials: readonly MatchMaterial[]): {
  values: number[]; estimated: boolean[];
} {
  const safe = Math.max(0, Math.round(total));
  if (lines.length === 1) return { values: [safe], estimated: [false] };
  const read = lines.map(line => (isAmount(line.line_total) ? line.line_total : null));
  const readSum = sumOf(read.map(value => value ?? 0));
  const allRead = read.every(value => value !== null);
  if (allRead && Math.abs(readSum - safe) <= Math.max(THOUSAND, safe * 0.02)) {
    return { values: allocateAmounts(safe, read), estimated: lines.map(() => false) };
  }
  const prices = lines.map(line => linePrice(line, materials));
  if (allRead || readSum > safe) {
    return { values: splitEstimate(safe, read.map((value, index) => value ?? prices[index]!)), estimated: lines.map(() => true) };
  }
  const missing = read.flatMap((value, index) => (value === null ? [index] : []));
  const rest = splitEstimate(safe - readSum, estimateWeights(missing.map(index => prices[index]!), safe - readSum));
  let next = 0;
  return {
    values: read.map(value => value ?? rest[next++]!),
    estimated: read.map(value => value === null),
  };
}
