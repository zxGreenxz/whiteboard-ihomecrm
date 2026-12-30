// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useProfitLockChecks } from '../useProfitLockChecks';
import { closeReviewIssues } from '@/lib/profitLockPrecheck';

const accrual = vi.hoisted(() => vi.fn());
const rates = vi.hoisted(() => vi.fn((_period: string, _enabled: boolean, data: unknown) => ({ data, refetch: vi.fn() })));
vi.mock('../useAccrualReport', () => ({ useAccrualMonthReport: accrual }));
vi.mock('../useBuildings', () => ({
  useBuildings: () => ({ data: [{ id: 'a', name: 'Nhà A', organization_id: 'org' }], isSuccess: true }),
}));
vi.mock('../useProfitIncomeReview', () => ({ useProfitIncomeReview: () => ({ errors: [], issues: [] }) }));
vi.mock('../useProfitExpenseReview', () => ({ useProfitExpenseReview: () => ({ errors: [], issues: [] }) }));
vi.mock('../useFeeConfigMatrix', () => ({ useFeeConfigMatrix: () => ({ data: [] }) }));
vi.mock('../useProfitReminderSettings', () => ({
  useProfitReviewRates: rates,
}));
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

  it('đang làm mới quy tắc thì chốt phải đợi dù vẫn còn dữ liệu trong cache', () => {
    accrual.mockReturnValue(empty);
    const cached = { data: [], isFetching: true, refetch: vi.fn() };
    rates.mockReturnValueOnce(cached);
    const { result, unmount } = renderHook(() => useProfitLockChecks(scope));
    expect(result.current.isLoading).toBe(true);
    expect(result.current.checks).toBeNull();
    unmount();
  });

  it('mất sổ hoặc công tơ vẫn dò được phiếu từ báo cáo, không báo đã kiểm đủ', () => {
    accrual.mockReturnValue(empty);
    const data = [{ buildingId: 'a', feeCategory: 'rac', defaultAmount: 150_000, notApplicable: false }];
    const unavailable = { isError: true, evidenceError: true, data, refetch: vi.fn() };
    rates.mockReturnValueOnce(unavailable);
    const { result, unmount } = renderHook(() => useProfitLockChecks(scope));
    expect(result.current.isError).toBe(true);
    expect(result.current.errors).toEqual([expect.stringContaining('Chưa kiểm đủ sổ và công tơ')]);
    expect(result.current.checks).not.toBeNull();
    expect(closeReviewIssues([building], result.current.checks, result.current.rows)).toEqual(
      expect.arrayContaining([expect.objectContaining({ fee: expect.objectContaining({ status: 'MISSING' }) })]));
    unmount();
  });
});
