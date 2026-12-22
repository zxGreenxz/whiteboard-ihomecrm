/** % thay đổi so kỳ trước. prev null/0 → null. Math.abs để base âm (lỗ) vẫn có hướng đúng. */
export const deltaPct = (cur: number, prev: number | null | undefined): number | null =>
  prev == null || prev === 0 ? null : ((cur - prev) / Math.abs(prev)) * 100;
