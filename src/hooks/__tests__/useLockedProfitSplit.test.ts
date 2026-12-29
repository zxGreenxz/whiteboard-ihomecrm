// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProfitMonthly } from '@/hooks/useShareholderProfit';
import { allocationsForLocks, useLockedProfitSplit, useOverviewLockedProfit } from '../useLockedProfitSplit';

const loadShares = vi.hoisted(() => vi.fn());
const loadBuildings = vi.hoisted(() => vi.fn());
const verify = vi.hoisted(() => vi.fn());
const allocationsQuery = vi.hoisted(() => vi.fn());
const server = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({ useQuery: verify }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: server }));
vi.mock('../useShareholderProfit', () => ({ useProfitAllocations: allocationsQuery }));
vi.mock('../useBuildings', () => ({ useBuildings: loadBuildings }));
const catalog = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, organization_id: 'org-a' }));
vi.mock('../useLandlordSettlement', () => ({ useLandlordIhomeProfit: loadShares }));

type Snapshot = ProfitMonthly & { revision_number?: number; updated_at?: string };
const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
  id: 'chot', revision_number: 1, user_id: 'gia-lap', organization_id: 'org-a', building_id: 'a', period_month: '2026-03-01',
  status: 'LOCKED', locked_at: '2026-04-01T01:00:00Z', locked_by: null, note: null,
  computed_profit: 99, adjusted_profit: 100, management_salary: 10, shareholder_allocated_amount: 40,
  house_pool_amount: 20, unallocated_profit: 30, unallocated_disposition: 'RETAINED_EARNINGS',
  ...over,
});
let serverLocks: Snapshot[];
const source = (data: Snapshot[]) => {
  serverLocks = data;
  return { data, dataUpdatedAt: 123, isError: false, isFetching: false, isPlaceholderData: false, fetchStatus: 'idle' as const };
};
const perms = { shareholder_profit: { view: true, view_building_totals: true } };
const operated = { building_id: 'a', period_month: '2026-03-01', status: 'CLOSED', manager_share: 25, landlord_share: 75, profit: 100 };

beforeEach(() => {
  allocationsQuery.mockReturnValue({ data: [] });
  verify.mockImplementation(({ queryKey }) => {
    const shares = loadShares(queryKey[2], queryKey[3]);
    const buildings = catalog.map(b => ({
      id: b.id, profit_monthly: serverLocks
        .filter(r => r.organization_id === queryKey[5] && r.building_id === b.id && r.status === 'LOCKED')
        .sort((a, b) => (a.revision_number ?? 0) - (b.revision_number ?? 0))
        .map(({ id, revision_number }) => ({ id, revision_number, profit_allocations: [] })),
    }));
    return { ...shares, data: shares.data && { settlements: shares.data, buildings } };
  });
  loadShares.mockReset().mockReturnValue({ data: [], isError: false });
  loadBuildings.mockReset().mockReturnValue({ data: catalog });
});
afterEach(cleanup);

describe('Lợi nhuận đã chốt ở Tổng quan quản lý', () => {
  it('chốt lại cùng ID không ghép phân bổ 7.000 cũ với 4.000 mới dù bộ đọc bỏ revision_number', () => {
    const lock = snapshot({ revision_number: 2, adjusted_profit: 4_000, shareholder_allocated_amount: 2_000 });
    const old = { id: 'old', profit_monthly_id: lock.id, building_id: 'a', period_month: lock.period_month,
      shareholder_id: 's', user_id: 'u', amount: 7_000, percent: 50 };
    const fresh = { ...old, id: 'new', amount: 2_000 };
    expect(allocationsForLocks([{ ...old, revision_number: 1 }, { ...fresh, revision_number: 2 }], [lock]))
      .toEqual([{ ...fresh, revision_number: 2 }]);
    const version = (revision_number: number) => ({ data: { settlements: [], buildings: [
      { id: 'a', profit_monthly: [{ id: lock.id, revision_number, profit_allocations: [{ id: fresh.id }] }] },
    ] } });
    verify.mockReturnValue(version(2));
    allocationsQuery.mockReturnValue({ data: [old] });
    const { result, rerender } = renderHook(() => useOverviewLockedProfit(source([lock]), 'org-a', perms));
    expect(result.current).toMatchObject({ lockedSplit: null, profitMonthly: [] });
    expect(result.current.splitMessage).toContain('phiên bản');
    allocationsQuery.mockReturnValue({ data: [fresh] });
    verify.mockReturnValue(version(1));
    rerender();
    expect(result.current.lockedSplit).toBeNull();
    verify.mockReturnValue(version(2));
    rerender();
    expect(result.current.lockedSplit?.adjusted).toBe(4_000);
    expect(allocationsForLocks([fresh], result.current.profitMonthly)).toEqual([fresh]);
  });

  it('đọc lại danh mục thật sau mỗi lần đọc quyết toán, cùng phiên bản và ID phân bổ', async () => {
    const query = {
      select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
      gte: vi.fn().mockReturnThis(), lte: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
      range: vi.fn().mockResolvedValueOnce({ data: [{ id: 'a' }], count: 1 }).mockResolvedValue({ data: [] }),
    };
    server.from.mockReturnValue(query);
    server.rpc.mockResolvedValue({ data: [], error: null });
    renderHook(() => useOverviewLockedProfit(source([snapshot()]), 'org-a', perms));
    const { queryFn } = verify.mock.lastCall![0];
    expect(await queryFn()).toEqual({ settlements: [], buildings: [{ id: 'a' }] });
    expect(await queryFn()).toEqual({ settlements: [], buildings: [] });
    expect(server.rpc).toHaveBeenCalledWith('landlord_ihome_profit_v1', { p_from: '2026-03-01', p_to: '2026-03-01' });
    expect(server.from).toHaveBeenCalledWith('buildings');
    expect(server.from.mock.invocationCallOrder[1]).toBeGreaterThan(server.rpc.mock.invocationCallOrder[1]);
    expect(query.select).toHaveBeenCalledWith('id,profit_monthly(id,revision_number,profit_allocations(id))');
    expect(query.eq).toHaveBeenCalledWith('organization_id', 'org-a');
    expect(query.eq).toHaveBeenCalledWith('is_virtual', false);
    expect(query.is).toHaveBeenCalledWith('deleted_at', null);
  });

  it('danh mục cache vẫn còn tòa nhưng máy chủ đã xóa mềm khi quyết toán trả rỗng', () => {
    verify.mockReturnValue({ data: { settlements: [], buildings: [
      { id: 'b', profit_monthly: [{ id: 'b', revision_number: 1, profit_allocations: [] }] },
    ] } });
    const { result } = renderHook(() => useOverviewLockedProfit(source([
      snapshot({ unallocated_profit: 98_765 }), snapshot({ id: 'b', building_id: 'b' }),
    ]), 'org-a', perms));
    expect(result.current.retained).toBe(30);
    expect(result.current.splitMessage).toMatch(/1 kỳ chốt .*chưa xác minh/);
    expect(result.current.profitMonthly.map(r => r.building_id)).toEqual(['b']);
  });

  it('cộng đúng phần giữ lại có dấu, kể cả chốt cũ, không trừ lại tiền đã phân bổ', () => {
    const rows = [
      snapshot(),
      snapshot({ building_id: 'b', unallocated_profit: -47, unallocated_disposition: 'LEGACY_RETAINED_UNALLOCATED' }),
      snapshot({ building_id: 'c', unallocated_disposition: 'CARRY_FORWARD' }),
      snapshot({ building_id: 'd', unallocated_disposition: null }),
      snapshot({ building_id: 'e', status: 'DRAFT' }),
    ];
    const { result } = renderHook(() => useOverviewLockedProfit(source(rows), 'org-a', perms));
    expect(result.current).toMatchObject({
      splitMessage: null, retained: -17,
      lockedSplit: { adjusted: 400, retained: 30, legacyRetained: -47, housePool: 80, carryForward: 30, undecided: 30 },
    });
    expect(result.current.fundRows?.map(r => r.building_id)).toEqual(['a', 'b']);
  });

  it('tòa đã xóa vắng trong RPC không làm tiền chủ nhà quay lại quỹ hay phân bổ', () => {
    const gone = snapshot({ id: 'old', building_id: 'gone', unallocated_profit: 98_765, unallocated_disposition: 'LEGACY_RETAINED_UNALLOCATED' });
    const { result, rerender } = renderHook((rows: Snapshot[]) => useOverviewLockedProfit(source(rows), 'org-a', perms),
      { initialProps: [gone, snapshot()] });
    expect(result.current).toMatchObject({
      retained: 30, lockedSplit: { adjusted: 100, legacyRetained: 0, lockedCount: 1 },
      fundRows: [snapshot()], profitMonthly: [snapshot()],
    });
    expect(result.current.splitMessage).toMatch(/Chưa tính 1 kỳ chốt .*03\/2026.*chưa xác minh/);
    rerender([gone]);
    expect(result.current).toMatchObject({ retained: null, lockedSplit: null, fundRows: null, profitMonthly: [] });
    expect(result.current.splitMessage).toContain('ngoài danh mục');
    rerender([gone, { ...gone, revision_number: 2, status: 'DRAFT' }]);
    expect(result.current).toMatchObject({ retained: 0, splitMessage: null });
  });

  it.each([{ data: undefined }, { isError: true }, { isFetching: true }, { isPlaceholderData: true }, { fetchStatus: 'paused' }])(
    'không dùng danh mục tạm hoặc lỗi để xác nhận số tiền (%o)', state => {
      loadBuildings.mockReturnValue({ data: catalog, ...state });
      const { result } = renderHook(() => useOverviewLockedProfit(source([snapshot()]), 'org-a', perms));
      expect(result.current).toMatchObject({ retained: null, lockedSplit: null, fundRows: null, profitMonthly: [] });
      expect(result.current.splitMessage).toContain('danh mục');
    },
  );

  it('phân bổ phải đúng mã bản chốt hiện hành, tòa, kỳ, công ty và quyền', () => {
    const locks = [
      snapshot({ id: 'old', revision_number: 1 }), snapshot({ id: 'new', revision_number: 2 }),
      snapshot({ id: 'foreign', organization_id: 'org-b', revision_number: 3 }),
      snapshot({ id: 'hidden', building_id: 'b' }),
      snapshot({ id: 'virtual', building_id: 'c' }),
      snapshot({ id: 'deleted', building_id: 'd' }),
      snapshot({ id: 'mismatch', building_id: 'e' }),
    ];
    loadBuildings.mockReturnValue({ data: [
      ...catalog.slice(0, 2), { ...catalog[2], is_virtual: true }, { ...catalog[3], deleted_at: '2026-05-10' },
      { ...catalog[4], organization_id: 'org-b' },
    ] });
    const access = { shareholder_profit: { view: true, view_building_totals: { org_wide: false, building_ids: ['a', 'c', 'd', 'e'] } } };
    const { result } = renderHook(() => useOverviewLockedProfit(source(locks), 'org-a', access));
    const allocations = locks.map(row => ({
      id: row.id, profit_monthly_id: row.id, user_id: 'u', shareholder_id: 's', amount: 40, percent: 50,
      building_id: row.building_id, period_month: row.period_month,
    }));
    expect(allocationsForLocks([
      ...allocations, { ...allocations[1], building_id: 'b' }, { ...allocations[1], period_month: '2026-02-01' },
    ], result.current.profitMonthly)).toEqual([allocations[1]]);
    expect(result.current.splitMessage).toContain('1 kỳ chốt');
  });

  it('phân biệt số giữ lại bằng 0 và số giữ lại bị thiếu', () => {
    const { result, rerender } = renderHook((rows: Snapshot[]) => useOverviewLockedProfit(source(rows), 'org-a', perms),
      { initialProps: [snapshot({ unallocated_profit: 0 })] });
    expect(result.current).toMatchObject({ retained: 0, lockedSplit: { adjusted: 100 }, splitMessage: null });
    rerender([snapshot({ unallocated_profit: undefined })]);
    expect(result.current).toMatchObject({ retained: null, lockedSplit: null, fundRows: null });
    expect(result.current.splitMessage).toMatch(/Thiếu số/);
  });

  it('chốt lại thay thế bản cũ, mở khoá bỏ cả kỳ dù vẫn còn bản LOCKED cũ', () => {
    const old = snapshot({ revision_number: 1 });
    const latest = snapshot({ revision_number: 2, adjusted_profit: 15, unallocated_profit: -55 });
    const unlocked = snapshot({ revision_number: 3, status: 'DRAFT', locked_at: null });
    const { result, rerender } = renderHook((rows: Snapshot[]) => useOverviewLockedProfit(source(rows), 'org-a', perms),
      { initialProps: [old, latest, latest, old] });
    expect(result.current).toMatchObject({ retained: -55, lockedSplit: { adjusted: 15, lockedCount: 1 } });
    expect(result.current.fundRows).toHaveLength(1);
    rerender([unlocked, latest]);
    expect(loadShares).toHaveBeenLastCalledWith(null, null);
    expect(result.current).toMatchObject({ retained: 0, lockedSplit: { adjusted: 0 }, fundRows: [] });
    rerender([snapshot({ locked_at: '2026-05-01T00:00:00Z', unallocated_disposition: 'CARRY_FORWARD' }), snapshot()]);
    expect(result.current).toMatchObject({ retained: 0, lockedSplit: { adjusted: 100 }, fundRows: [] });
    rerender([snapshot(), snapshot({ status: 'DRAFT', locked_at: null, updated_at: '2026-04-02T00:00:00Z' })]);
    expect(result.current).toMatchObject({ retained: 0, lockedSplit: { lockedCount: 0 } });
  });

  it('chỉ cộng công ty được chọn, bỏ cả dòng thiếu công ty dù trùng tòa và kỳ', () => {
    const rows = [
      snapshot(), snapshot({ organization_id: 'org-b', revision_number: 7, unallocated_profit: 55, adjusted_profit: 125 }),
      snapshot({ organization_id: null, period_month: '2024-01-01' }),
      snapshot({ organization_id: undefined, revision_number: 8, unallocated_profit: 88 }),
    ];
    const { result, rerender } = renderHook((org: string | null) => useOverviewLockedProfit(source(rows), org, perms),
      { initialProps: 'org-a' as string | null });
    expect(loadShares).toHaveBeenLastCalledWith('2026-03-01', '2026-03-01');
    expect(result.current).toMatchObject({ retained: 30, lockedSplit: { adjusted: 100 } });
    loadBuildings.mockReturnValue({ data: [{ id: 'a', organization_id: 'org-b' }] });
    rerender('org-b');
    expect(result.current).toMatchObject({ retained: 55, lockedSplit: { adjusted: 125 } });
    rerender(null);
    expect(loadShares).toHaveBeenLastCalledWith(null, null);
    expect(result.current).toMatchObject({ retained: null, lockedSplit: null, fundRows: null, splitMessage: 'Chọn công ty để xem lợi nhuận' });
  });

  it('tra mọi tháng LOCKED và loại đúng cặp tòa, tháng kể cả đang mở quyết toán hoặc không giữ lại', () => {
    const rows = [
      snapshot({ period_month: '2023-12-01', unallocated_profit: 0, unallocated_disposition: null }),
      snapshot(),
      snapshot({ building_id: 'b' }),
      snapshot({ period_month: '2026-04-01', unallocated_profit: -5 }),
      snapshot({ period_month: '2026-12-01', unallocated_disposition: 'CARRY_FORWARD' }),
      snapshot({ period_month: '2027-01-01', status: 'DRAFT' }),
    ];
    loadShares.mockReturnValue({ data: [
      { ...operated, period_month: '2023-12-01', status: 'OPEN', landlord_share: 0 },
      operated, { ...operated, period_month: '2026-12-01' },
    ] });
    const { result } = renderHook(() => useOverviewLockedProfit(source(rows), 'org-a', perms));
    expect(loadShares).toHaveBeenLastCalledWith('2023-12-01', '2026-12-01');
    expect(result.current).toMatchObject({ retained: 25, lockedSplit: { adjusted: 200, heldForLandlord: 0, lockedCount: 2 } });
    expect(result.current.fundRows).toEqual([rows[2], rows[3]]);
  });

  it.each([
    ['đang tải', { data: undefined }],
    ['đang tải lại', { data: [], isFetching: true }],
    ['tạm dừng', { data: [], fetchStatus: 'paused' }],
    ['dữ liệu tạm', { data: [], isPlaceholderData: true }],
    ['lỗi lần đầu', { data: undefined, isError: true }],
    ['lỗi có dữ liệu cũ', { data: [], isError: true }],
  ] as const)('chưa xác định tòa vận hành khi %s thì không hiện số kể cả với kỳ không giữ lại', (_, shares) => {
    loadShares.mockReturnValue(shares);
    const { result } = renderHook(() => useOverviewLockedProfit(source([snapshot({ unallocated_profit: 0 })]), 'org-a', perms));
    expect(loadShares).toHaveBeenLastCalledWith('2026-03-01', '2026-03-01');
    expect(result.current).toMatchObject({ retained: null, lockedSplit: null, fundRows: null, profitMonthly: [] });
    expect(result.current.splitMessage).toMatch(/xác định.*vận hành/);
  });

  it('lỗi cập nhật lịch sử chốt không hiện lại số tiền cũ', () => {
    const { result } = renderHook(() => useOverviewLockedProfit({ ...source([snapshot()]), isError: true }, 'org-a', perms));
    expect(result.current).toMatchObject({ retained: null, lockedSplit: null, fundRows: null, profitMonthly: [] });
  });

  it('cả tổng và chi tiết chỉ tính tòa có đủ hai quyền xem', () => {
    const rows = source([snapshot(), snapshot({ building_id: 'b' }), snapshot({ building_id: 'c', period_month: '2026-06-01' })]);
    const access = { shareholder_profit: {
      view: { org_wide: false, building_ids: ['a', 'b'] },
      view_building_totals: { org_wide: false, building_ids: ['b', 'c'] },
    } };
    const { result } = renderHook(() => useOverviewLockedProfit(rows, 'org-a', access));
    expect(loadShares).toHaveBeenLastCalledWith('2026-03-01', '2026-03-01');
    expect(result.current).toMatchObject({ retained: 30, lockedSplit: { adjusted: 100 }, fundRows: [{ building_id: 'b' }] });
  });

  it.each([
    { view: true, view_building_totals: false },
    { view: false, view_building_totals: true },
  ])('quyền chi không thay được quyền xem còn thiếu (%o)', access => {
    const { result } = renderHook(() => useOverviewLockedProfit(source([snapshot()]), 'org-a', {
      shareholder_profit: { ...access, distribute: true },
    }));
    expect(loadShares).toHaveBeenLastCalledWith(null, null);
    expect(result.current).toMatchObject({ retained: null, lockedSplit: null, fundRows: null });
  });
});

it('cách gọi cũ vẫn tách tiền giữ hộ và dùng dữ liệu đã đọc khi lần tải sau lỗi', () => {
  loadShares.mockReturnValue({ data: [operated], isError: true });
  const { result } = renderHook(() => useLockedProfitSplit([
    snapshot({ management_salary: 0, shareholder_allocated_amount: 0, house_pool_amount: 0, unallocated_profit: 100 }),
    snapshot({ period_month: '2026-07-01', unallocated_disposition: 'CARRY_FORWARD' }),
  ]));
  expect(loadShares).toHaveBeenLastCalledWith('2026-03-01', '2026-03-01');
  expect(result.current).toMatchObject({ splitMessage: null, lockedSplit: { heldForLandlord: 75, retained: 25 } });
});
