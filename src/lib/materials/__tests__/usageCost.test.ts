import { describe, expect, it } from 'vitest';
import { priceUsageItems, usageQuantities } from '../usageCost';

const line = (material_id: string, quantity: number) => ({ material_id, quantity });
const saved = (id: string, quantity: number, unit_cost_at_usage: number) => ({ ...line(id, quantity), unit_cost_at_usage });
const stock = (id: string, avg_unit_cost: number) => ({ id, avg_unit_cost });

describe('giá vốn khi sửa vật tư của việc', () => {
  it('làm tròn giá chung cũ trước khi tính phần tăng, các dòng mới cùng món nhận cùng giá', () => {
    const previous = [saved('a', 1, 1), saved('a', 1, 1.01)];
    const next = [line('a', 2), line('b', 1), line('a', 2)];
    const costs = priceUsageItems(previous, next, [stock('a', 2), stock('b', 8)]);
    expect(costs).toEqual([saved('a', 2, 1.51), saved('b', 1, 8), saved('a', 2, 1.51)]);
  });

  it('cộng số lẻ theo món, chỉ phần tăng lấy giá kho', () => {
    const previous = [saved('a', 0.1, 10), saved('a', 0.2, 40), saved('b', 0.3, 12.34)];
    expect(usageQuantities(previous)).toEqual({ a: 0.3, b: 0.3 });
    const next = [line('b', 0.1), line('a', 0.5), line('b', 0.2)];
    expect(priceUsageItems(previous, next, [stock('a', 50), stock('b', 99)])).toEqual([
      saved('b', 0.1, 12.34), saved('a', 0.5, 38), saved('b', 0.2, 12.34),
    ]);
  });

  it('tăng khi kho chưa có giá thì giữ giá cũ, giảm khi giá cũ bằng 0 thì lấy giá kho', () => {
    const previous = [saved('a', 2, 15.25), saved('b', 4, 0)];
    const next = [line('a', 3), line('b', 1), line('c', 1)];
    expect(priceUsageItems(previous, next, [stock('a', 0), stock('b', 6.5), stock('c', 0)])).toEqual([
      saved('a', 3, 15.25), saved('b', 1, 6.5), saved('c', 1, 0),
    ]);
  });

  it('xoá hết thì không gửi lại món cũ', () => {
    expect(priceUsageItems([saved('a', 1, 12)], [], [stock('a', 10)])).toEqual([]);
  });
});
