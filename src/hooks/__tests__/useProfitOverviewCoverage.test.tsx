// @vitest-environment jsdom
import { cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProfitCoverageCard, ProfitCoverageMobile } from '@/components/shareholders/ProfitCoverageCard';
import { useProfitOverviewCoverage } from '../useProfitOverviewCoverage';

const read = vi.hoisted(() => ({
  verify: vi.fn(),
  org: vi.fn(), permissions: vi.fn(), buildings: vi.fn(), accrual: vi.fn(), settlements: vi.fn(),
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: read.verify }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/hooks/useShareholderProfit', () => ({ useProfitAllocations: vi.fn() }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: read.org }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: read.permissions }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: read.buildings }));
vi.mock('@/hooks/useFinancialAnalysis', () => ({ useFaMonthlyPnl: read.accrual }));
vi.mock('@/hooks/useLandlordSettlement', () => ({ useLandlordIhomeProfit: read.settlements }));

const loaded = (data: unknown) => ({
  data, status: 'success', fetchStatus: 'idle', isLoading: false, isError: false, error: null, refetch: vi.fn(),
});
const perms = { shareholder_profit: { view: true, view_building_totals: true } };
const buildings = [
  { id: 'a', name: 'Toà A', organization_id: 'org' },
  { id: 'b', name: 'Toà B', organization_id: 'org' },
  { id: 'v', name: 'Kho', organization_id: 'org', is_virtual: true },
  { id: 'x', name: 'Ngoài phạm vi', organization_id: 'other' },
];
const snap = (building_id: string, organization_id: string | null = 'org') => ({
  building_id, organization_id, period_month: '2024-02-01', status: 'LOCKED' as const,
  computed_profit: 100, adjusted_profit: 100,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-30T17:15:00Z')); // Đã sang tháng 10 ở Việt Nam.
  read.org.mockReturnValue({ selectedOrganizationId: 'org' });
  read.permissions.mockReturnValue(loaded(perms));
  read.buildings.mockReturnValue(loaded(buildings));
  read.accrual.mockReturnValue(loaded([]));
  read.settlements.mockReturnValue(loaded([]));
  read.verify.mockImplementation(({ queryKey }) => {
    const query = read.settlements(queryKey[2], queryKey[3]);
    return { ...query, data: query.data && { settlements: query.data, buildings } };
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('đọc quyết toán theo đầu tháng, dồn tích đến cuối tháng và chỉ ghép toà đúng công ty', () => {
  read.settlements.mockReturnValue(loaded([
    { building_id: 'a', period_month: '2024-02-01', status: 'OPEN' },
    { building_id: 'b', period_month: '2024-03-01', status: 'CLOSED' },
    { building_id: 'v', period_month: '2024-02-01', status: 'OPEN' },
    { building_id: 'x', period_month: '2024-02-01', status: 'CLOSED' },
  ]));
  read.accrual.mockReturnValue(loaded(buildings.map(b => ({
    building_id: b.id, building_name: b.name, month: '2024-02-01', is_virtual: !!b.is_virtual, net: 20,
  }))));
  const { result } = renderHook(() => useProfitOverviewCoverage(2024, 2, [
    snap('a'), snap('b', 'other'), snap('b', null), snap('v'), snap('x', 'other'), snap('gone'), snap('unknown', null),
  ]));
  expect(read.settlements).toHaveBeenCalledWith('2024-02-01', '2024-02-01');
  expect(read.accrual).toHaveBeenCalledWith('2024-02-01', '2024-02-29', ['a', 'b', 'v'], true);
  const c = result.current.coverage;
  expect(c?.buildings.map(b => b.id).sort()).toEqual(['a', 'b']);
  expect(c).toMatchObject({ lockedCount: 0, lockedSource: 0, openCount: 1, openNet: 20, virtualNet: 20 });
  expect(c?.unverifiedNote).toMatch(/1 kỳ chốt .*02\/2024.*chưa xác minh/);
  expect(c?.byMonth[0]).toMatchObject({ unsettledNames: ['Toà A'], settledNames: [] });
});

it('bỏ tòa vừa xóa mềm khỏi ma trận, cả tiền đã chốt và dồn tích dù danh mục cache còn tòa', () => {
  read.verify.mockReturnValue(loaded({ settlements: [], buildings: [buildings[1]] }));
  read.accrual.mockReturnValue(loaded([{ building_id: 'a', month: '2024-02-01', is_virtual: false, net: 500 }]));
  const { result } = renderHook(() => useProfitOverviewCoverage(2024, 2, [snap('a'), snap('b')]));
  expect(result.current.coverage).toMatchObject({
    buildings: [{ id: 'b' }], lockedCount: 1, lockedSource: 100, lockedCurrent: 0, openNet: 0,
  });
  expect(result.current.coverage?.unverifiedNote).toMatch(/1 kỳ chốt .*chưa xác minh/);
});

it('cả năm dừng ở tháng hiện tại, năm cũ đủ 12 tháng, kỳ tương lai tắt cả hai nguồn', () => {
  const { rerender, result } = renderHook((year: number) => useProfitOverviewCoverage(year, null, []), { initialProps: 2026 });
  expect(read.settlements).toHaveBeenLastCalledWith('2026-01-01', '2026-10-01');
  rerender(2025);
  expect(read.settlements).toHaveBeenLastCalledWith('2025-01-01', '2025-12-01');
  rerender(2027);
  expect(read.settlements).toHaveBeenLastCalledWith(null, null);
  expect(read.accrual).toHaveBeenLastCalledWith(undefined, undefined, ['a', 'b', 'v'], true);
  expect(result.current.coverage).toBeNull();
});

it.each([null, 'empty'])('không gọi nguồn tài chính khi công ty %s không có toà được xem', selectedOrganizationId => {
  read.org.mockReturnValue({ selectedOrganizationId });
  const { result } = renderHook(() => useProfitOverviewCoverage(2024, 2, [snap('a')]));
  expect(read.settlements).toHaveBeenCalledWith(null, null);
  expect(read.accrual).toHaveBeenCalledWith(undefined, undefined, [], true);
  expect(result.current.regionQueries).toHaveLength(2);
  expect(result.current.coverage).toBeNull();
});

it('chỉ hiện giao của quyền xem lợi nhuận và quyền xem số toà, kể cả lịch sử và trạng thái quyết toán', () => {
  read.permissions.mockReturnValue(loaded({ shareholder_profit: {
    view: { org_wide: false, building_ids: ['a', 'b'] },
    view_building_totals: { org_wide: false, building_ids: ['b', 'gone'] },
  } }));
  read.settlements.mockReturnValue(loaded([{ building_id: 'a', period_month: '2024-02-01', status: 'OPEN' }]));
  const { result } = renderHook(() => useProfitOverviewCoverage(2024, 2, [snap('a'), snap('b'), snap('gone')]));
  expect(read.accrual).toHaveBeenCalledWith('2024-02-01', '2024-02-29', ['b'], true);
  expect(result.current.coverage?.buildings.map(b => b.id)).toEqual(['b']);
  expect(result.current.coverage?.lockedCount).toBe(1);
  expect(result.current.coverage?.unverifiedNote).toBeNull();
  expect(result.current.coverage?.byMonth[0].unsettledNames).toEqual([]);
});

it.each([['desktop', ProfitCoverageCard], ['mobile', ProfitCoverageMobile]] as const)(
  'chỉ còn lịch sử ngoài danh mục thì %s báo rõ kỳ chưa xác minh, không cộng tiền', (_, Card) => {
  read.buildings.mockReturnValue(loaded([]));
  const { result } = renderHook(() => useProfitOverviewCoverage(2024, 2, [
    snap('gone'), snap('gone', 'other'), { ...snap('gone'), period_month: '2024-03-01' },
  ]));
  expect(read.settlements).toHaveBeenCalledWith(null, null);
  expect(read.accrual).toHaveBeenCalledWith(undefined, undefined, [], true);
  render(<Card data={result.current} year={2024} monthFilter={2} />);
  expect(screen.getByText(/Chưa tính 1 kỳ chốt .*02\/2024.*chưa xác minh/)).toBeTruthy();
  expect(screen.queryByText(/100|Chưa có toà nào|LN chưa chốt/)).toBeNull();
});

it('chỉ có quyền xem trang thì không đọc tiền hay quyết toán theo toà', () => {
  read.permissions.mockReturnValue(loaded({ shareholder_profit: { view: true } }));
  const { result } = renderHook(() => useProfitOverviewCoverage(2024, 2, [snap('a')]));
  expect(read.settlements).toHaveBeenCalledWith(null, null);
  expect(read.accrual).toHaveBeenCalledWith(undefined, undefined, [], true);
  expect(result.current.coverage).toBeNull();
});

it.each(['permissions', 'buildings', 'accrual', 'settlements'] as const)('lỗi %s sau khi có dữ liệu vẫn ẩn kết luận và cho tải lại', source => {
  const cached = { permissions: perms, buildings, accrual: [], settlements: [] };
  read[source].mockReturnValue({
    ...loaded(cached[source]), status: 'error', isError: true, error: new Error('timeout'),
  });
  const { result } = renderHook(() => useProfitOverviewCoverage(2024, 2, [snap('a')]));
  expect(result.current.coverage).toBeNull();
  render(<ProfitCoverageCard data={result.current} year={2024} monthFilter={2} />);
  expect(screen.getByRole('alert').textContent).toContain('Chưa tải được tình trạng chốt theo toà');
  expect(screen.getByRole('button', { name: 'Tải lại' })).toBeTruthy();
  expect(screen.queryByText(/LN chưa chốt|Đã quyết toán|chưa có toà nào/i)).toBeNull();
});

it('đợi đúng dữ liệu kỳ mới, phân biệt chưa tải quyết toán với đã tải và không có nhà vận hành', () => {
  read.settlements.mockReturnValue(loaded(undefined));
  const { result, rerender } = renderHook(() => useProfitOverviewCoverage(2024, 2, [snap('a')]));
  expect(result.current.coverage).toBeNull();
  read.settlements.mockReturnValue({ ...loaded([]), isPlaceholderData: true });
  rerender();
  expect(result.current.coverage).toBeNull();
  read.settlements.mockReturnValue({ ...loaded([]), isFetching: true });
  rerender();
  expect(result.current.coverage).toBeNull();
  read.settlements.mockReturnValue(loaded([]));
  rerender();
  expect(result.current.coverage?.lockedCount).toBe(1);
});
