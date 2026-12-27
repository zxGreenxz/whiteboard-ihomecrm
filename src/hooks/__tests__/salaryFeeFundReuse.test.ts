import { beforeEach, describe, expect, it, vi } from 'vitest';

type Price = { feeCategory: string; buildingId: string; buildingName: string; amount: number | null; effectiveFrom: string | null };
const h = vi.hoisted(() => ({ published: {} as Record<string, unknown>, asked: [] as { month: string; enabled: boolean }[] }));
vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(), useMemo: (make: () => unknown) => make() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/hooks/useSpecialFeePrices', () => ({ useSpecialFeePrices: (_org: unknown, month: string, options: { enabled: boolean }) => {
  h.asked.push({ month, enabled: options.enabled });
  return { data: options.enabled ? h.published[month] : undefined, isLoading: options.enabled && !h.published[month] };
} }));
import { useSalaryFeeFund } from '../useSalaryFund';

const fee = (buildingId: string, amount: number | null, effectiveFrom: string | null, feeCategory = 'quan_ly'): Price =>
  ({ feeCategory, buildingId, buildingName: `Toà ${buildingId}`, amount, effectiveFrom });
/** Giá công bố của tháng `month` theo lịch sử: giá mới nhất có hiệu lực tới tháng đó — đúng luật máy chủ. */
const priceAt = (month: string, history: Record<string, [string, number][]>): Price[] => Object.entries(history).map(([id, versions]) => {
  const live = versions.filter(([from]) => from <= month).sort(([a], [b]) => (a < b ? 1 : -1))[0];
  return fee(id, live?.[1] ?? null, live?.[0] ?? null);
});
type Newer = Parameters<typeof useSalaryFeeFund>[2];
beforeEach(() => { h.published = {}; h.asked = []; });

describe('phí quản lý của hai kỳ trước suy từ câu trả lời của kỳ đang xem', () => {
  it.each([
    ['không toà nào đổi giá gần đây', { a: [['2026-01', 100]], b: [['2026-06', 50]], c: [] }, false],
    ['một toà đổi giá đúng tháng đang xem', { a: [['2026-01', 100], ['2026-12', 120]], b: [['2026-06', 50]] }, true],
    ['một toà mới có giá từ tháng đang xem', { a: [['2026-01', 100]], b: [['2026-12', 50]] }, true],
  ] as [string, Record<string, [string, number][]>, boolean][])('%s: số bằng hỏi riêng', (_name, history, asksAgain) => {
    for (const month of ['2026-10', '2026-12']) h.published[month] = priceAt(month, history);
    const own = useSalaryFeeFund('2026-10-01');
    h.asked = [];
    const reused = useSalaryFeeFund('2026-10-01', true, { data: h.published['2026-12'] } as unknown as Newer);
    expect([reused.total, reused.unpublished, reused.rows]).toEqual([own.total, own.unpublished, own.rows]);
    expect(h.asked).toEqual([{ month: '2026-10', enabled: asksAgain }]);
  });
  it('kỳ đang xem chưa về thì chờ, không hỏi chồng; đổi giá của khoản khác không tính', () => {
    const waiting = useSalaryFeeFund('2026-10-01', true, { data: undefined, isLoading: true } as unknown as Newer);
    expect([waiting.isLoading, h.asked]).toEqual([true, [{ month: '2026-10', enabled: false }]]);
    h.asked = [];
    useSalaryFeeFund('2026-10-01', true, { data: [fee('a', 100, '2026-01'), fee('a', 9, '2026-12', 've_sinh')] } as unknown as Newer);
    expect(h.asked).toEqual([{ month: '2026-10', enabled: false }]);
  });
});
