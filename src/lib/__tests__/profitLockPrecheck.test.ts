import { describe, expect, it } from 'vitest';
import {
  closeReviewIssues,
  landlordOperatedBuildingIds,
} from '@/lib/profitLockPrecheck';
import {
  FIXED_FEE_KINDS,
  computeProfitReportChecks,
  type ProfitCheckBuilding,
  type ProfitCheckRow,
} from '@/lib/profitReportChecks';

// Số liệu giả, tròn — không phải dữ liệu thật.
const ALL_KEYS = FIXED_FEE_KINDS.map((k) => k.key);
const building = (id: string, keep: string[]): ProfitCheckBuilding => ({
  id,
  name: `Toà ${id}`,
  is_virtual: false,
  has_elevator: false,
  hidden_fixed_expenses: ALL_KEYS.filter((k) => !keep.includes(k)),
  status: 'ACTIVE',
});
const rent = (buildingId: string, expense: number, voucherId: string): ProfitCheckRow => ({
  voucherId,
  voucherName: 'Tiền nhà',
  buildingId,
  buildingName: null,
  voucherDate: '2026-09-05',
  typeId: 't-rent',
  typeName: 'Tiền nhà',
  category: 'Tiền nhà',
  income: 0,
  expense,
  countsInBusinessResult: true,
  approvalStatus: 'APPROVED',
  cashState: 'PAID',
  countedInProfit: true,
});
const TYPES = [{ id: 't-rent', fee_category: 'tien_nha' }];
const RATES = [
  { buildingId: 'b-a', feeCategory: 'tien_nha', defaultAmount: 10_000_000 },
  { buildingId: 'b-b', feeCategory: 'tien_nha', defaultAmount: 10_000_000 },
];
const checksFor = (scope: string[], rows: ProfitCheckRow[], skipRent: string[] = []) =>
  computeProfitReportChecks({
    rows,
    buildings: [building('b-a', ['tien_nha']), building('b-b', ['tien_nha'])],
    feeRates: RATES,
    expenseTypes: TYPES,
    scopeBuildingIds: scope,
    skipRentBuildingIds: skipRent,
    today: '2026-10-22',
  });

describe('dò đúng nhà sắp chốt', () => {
  it('nhà khác thiếu không làm phiền nhà đã đủ', () => {
    const c = checksFor(['b-a'], [rent('b-a', 10_000_000, 'v1')]);
    expect(c.fixedFees.checkedBuildingCount).toBe(1);
    expect(c.fixedFees.issues).toHaveLength(0);
  });

  it('vượt 130% mức khai chưa chứng minh trùng khi thiếu kỳ gốc', () => {
    const f = checksFor(['b-b'], [rent('b-b', 10_000_000, 'v1'), rent('b-b', 10_000_000, 'v2')]).fixedFees;
    expect(f.overCount).toBe(1);
    expect(f.duplicateCount).toBe(0);
  });

  it('thiếu quyền xem phiếu không kết luận thiếu chi hoặc lệch với 0', () => {
    const b = [{ building_id: 'b-a', revenue: 0, expense: 100_000, shareholder_percent_total: 100 }];
    expect(closeReviewIssues(b, checksFor(['b-a'], []), [], [], ['b-a'])).toEqual([]);
  });

  it('toà vận hành cho chủ nhà không bị đòi Tiền nhà', () => {
    expect(checksFor(['b-a'], [], ['b-a']).fixedFees.issues).toHaveLength(0);
  });
});

it('chỉ đối chiếu với 0 khi đã tải thành công và chi tiết thực sự rỗng', () => {
  const rows = [{ building_id: 'b-a', revenue: 0, expense: 100_000, shareholder_percent_total: 100 }];
  expect(closeReviewIssues(rows, null, undefined)).toEqual([]);
  expect(closeReviewIssues(rows, null, [])).toMatchObject([{ kind: 'difference', label: 'Chênh chi phí' }]);
  expect(closeReviewIssues(rows, null, [rent('b-a', 100_000, 'a'), rent('b-b', 50_000, 'b')])).toEqual([]);
});

describe('landlordOperatedBuildingIds (F07 nhãn)', () => {
  const ops = [
    { building_id: 'b-a', organization_id: 'org-1', effective_from: '2026-08-01', is_active: true },
    { building_id: 'b-b', organization_id: 'org-1', effective_from: '2026-10-01', is_active: true },
    { building_id: 'b-c', organization_id: 'org-1', effective_from: '2026-01-01', is_active: false },
    { building_id: 'b-d', organization_id: 'org-2', effective_from: '2026-01-01', is_active: true },
  ];
  it('đang bật và bắt đầu từ kỳ đó trở về trước, đúng công ty', () => {
    expect([...landlordOperatedBuildingIds(ops, '2026-09-01', 'org-1')]).toEqual(['b-a']);
    expect([...landlordOperatedBuildingIds(ops, '2026-10-01', 'org-1')].sort()).toEqual(['b-a', 'b-b']);
    expect([...landlordOperatedBuildingIds(ops, '2026-10-01', null)].sort()).toEqual(['b-a', 'b-b', 'b-d']);
  });
  it('không có dữ liệu / kỳ sai dạng ⇒ rỗng (im lặng)', () => {
    expect(landlordOperatedBuildingIds(undefined, '2026-10-01').size).toBe(0);
    expect(landlordOperatedBuildingIds(ops, 'bad').size).toBe(0);
  });
});
