// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useProfitLockChecks } from '../useProfitLockChecks';
import { closeReviewIssues } from '@/lib/profitLockPrecheck';

const accrual = vi.hoisted(() => vi.fn());
vi.mock('../useAccrualReport', () => ({ useAccrualMonthReport: accrual }));
vi.mock('../useBuildings', () => ({
  useBuildings: () => ({ data: [{ id: 'a', name: 'Nhà A', organization_id: 'org' }], isSuccess: true }),
}));
vi.mock('../useProfitIncomeReview', () => ({ useProfitIncomeReview: () => ({ errors: [], issues: [] }) }));
vi.mock('../useProfitExpenseReview', () => ({ useProfitExpenseReview: () => ({ errors: [], issues: [] }) }));
vi.mock('../useFeeConfigMatrix', () => ({ useFeeConfigMatrix: () => ({ data: [] }) }));
vi.mock('../useIncomeExpenseTypes', () => ({ useIncomeExpenseTypes: () => ({ data: [] }) }));
vi.mock('../useLandlordSettlement', () => ({ useLandlordOperations: () => ({}) }));

const scope = { organizationId: 'org', period: '2026-12-01', targetBuildingIds: ['a'], enabled: true };
const building = { building_id: 'a', revenue: 150_000, expense: 0, shareholder_percent_total: 100 };
const empty = { data: { rows: [] }, isSuccess: true, fetchStatus: 'idle' };

describe('useProfitLockChecks — nguồn chi tiết theo kỳ', () => {
  it.each([
    ['chỉ có quyền mở', { enabled: false }, empty],
    ['sai công ty', { organizationId: 'other' }, empty],
    ['đang tải', {}, { isLoading: true, isSuccess: false }],
    ['lỗi khi cập nhật', {}, { ...empty, isSuccess: false, isError: true }],
    ['đang tải lại', {}, { ...empty, isFetching: true }],
    ['đang tạm dừng', {}, { ...empty, fetchStatus: 'paused' }],
    ['số tạm', {}, { ...empty, isPlaceholderData: true }],
  ] as const)('%s không sinh chênh lệch với 0 đồng', (_, patch, source) => {
    accrual.mockReturnValue(source);
    const { result, unmount } = renderHook(() => useProfitLockChecks({ ...scope, ...patch }));
    expect(result.current.rows).toBeUndefined();
    expect(result.current.checks).toBeNull();
    expect(closeReviewIssues([building], null, result.current.rows)).toEqual([]);
    unmount();
  });

  it('đã tải thành công, xét đúng nhà, kể cả khi không có dòng của nhà đó', () => {
    accrual.mockReturnValue({ ...empty, data: { rows: [
      { buildingId: 'b', countedInProfit: true, income: 150_000, expense: 0 },
    ] } });
    const { result, unmount } = renderHook(() => useProfitLockChecks(scope));
    expect(result.current.rows).toEqual([]);
    expect(closeReviewIssues([building], null, result.current.rows)).toMatchObject([{ label: 'Chênh doanh thu' }]);
    unmount();
  });
});
