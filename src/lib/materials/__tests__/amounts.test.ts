import { describe, expect, it } from 'vitest';
import { allocateAmounts, allocateLineAmounts, splitEstimate, type AmountLine } from '@/lib/materials/amounts';
import { DANH_MUC } from './mauKhoVatTu';

describe('chia tiền bản nháp', () => {
  it('chia đủ từng đồng và giữ thứ tự dòng', () => {
    expect(allocateAmounts(10, [null, null, null])).toEqual([4, 3, 3]);
    expect(allocateAmounts(100, [2, 1])).toEqual([67, 33]);
    expect(allocateAmounts(11, [2, 1])).toEqual([7, 4]);
  });

  it('không trả số âm khi tổng bằng không', () => {
    expect(allocateAmounts(0, [2, 1])).toEqual([0, 0]);
  });
});

describe('splitEstimate', () => {
  it('phần lẻ vào dòng lớn nhất, bằng nhau thì ưu tiên dòng đầu', () => {
    expect(splitEstimate(10_001, [1, 4])).toEqual([2_000, 8_001]);
    expect(splitEstimate(6_999, [null, null, null])).toEqual([2_999, 2_000, 2_000]);
  });

  it('vừa đủ nghìn thì mỗi món một nghìn, thiếu thì chia tới đồng', () => {
    expect(splitEstimate(2_001, [99, 1])).toEqual([1_001, 1_000]);
    expect(splitEstimate(1_999, [1, 1])).toEqual([1_000, 999]);
    expect(splitEstimate(1, [0, 1])).toEqual([0, 1]);
    expect(splitEstimate(0, [1, 1])).toEqual([0, 0]);
    expect(splitEstimate(1234, [])).toEqual([]);
  });
});

const line = (material_id: string | null, line_total: number | null, quantity = 1): AmountLine => ({ material_id, line_total, quantity });
const allocate = (total: number, ...lines: AmountLine[]) => allocateLineAmounts(lines, total, DANH_MUC);

describe('allocateLineAmounts', () => {
  it('một món nhận trọn tiền phiếu kể cả khi ảnh đọc sai', () => {
    expect(allocate(9_001, line('t-cau', 2))).toEqual({ values: [9_001], estimated: [false] });
  });

  it('ảnh đủ dòng thì chấp nhận sát ngưỡng 2% hoặc 1.000 đồng', () => {
    const split = (total: number, amount: number) => allocate(total, line(null, amount), line(null, amount));
    expect(split(100_000, 51_000)).toEqual({ values: [50_000, 50_000], estimated: [false, false] });
    expect(split(100_000, 51_001).estimated).toEqual([true, true]);
    expect(split(20_000, 9_500).estimated).toEqual([false, false]);
    expect(split(20_000, 9_499).estimated).toEqual([true, true]);
  });

  it('giữ nguyên tiền đã đọc, theo giá nhân số mua rồi chia đều phần thiếu giá', () => {
    const lines = [line('day-dien', null, 2), line('t-cau', 60_001), line(null, -2), line(null, 0.5)];
    expect(allocate(100_001, ...lines)).toEqual({ values: [24_000, 60_001, 8_000, 8_000], estimated: [true, false, true, true] });
  });

  it('tiền đọc dở đã vượt tổng thì chia lại theo tỷ lệ và báo ước tính cả hai', () => {
    expect(allocate(30_001, line(null, 40_000), line('bang-keo', null))).toEqual({ values: [20_001, 10_000], estimated: [true, true] });
  });
});
