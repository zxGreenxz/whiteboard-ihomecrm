/**
 * Phần dùng chung của các hook đọc ô: gộp nhiều truy vấn thành một lần đọc, và các khoản phí phải trả của tháng.
 */
import { useOrganization } from '@/contexts/OrganizationContext';
import { useIsAdmin, useIsSuperAdmin } from '@/hooks/useIsAdmin';
import { useBuildings } from '@/hooks/useBuildings';
import { useIncomeExpenseFormBuildings } from '@/hooks/useIncomeExpenseFormScope';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { usePeriodFeeStatus, usePeriodMaintenance } from '@/hooks/usePeriodFees';
import { FEE_CATEGORIES, gridKeysFor } from '@/lib/feeCategories';
import { friendlyError } from '@/lib/friendlyError';
import { canUse } from '@/lib/permissionCheck';
import { vnTodayISO } from '@/lib/vnDate';
import type { FeeSlot, MaintenanceFact } from './metrics';
import type { BoardScope, TileModel } from './types';

export interface TileReading {
  model: TileModel | null;
  /** Chưa có gì để xem vì đọc lỗi. */
  error: string | null;
  /** Đang hiện số cũ: lần làm mới gần nhất bị lỗi. */
  stale: boolean;
  /** Số chính đã có, phần «hôm nay» còn đang tải. */
  todayPending: boolean;
  refreshing: boolean;
  updatedAt: number;
  retry: () => void;
}

export interface QueryLike {
  data: unknown;
  error: unknown;
  isFetching: boolean;
  isPlaceholderData?: boolean;
  dataUpdatedAt: number;
  refetch: () => unknown;
}

/** Gộp nhiều truy vấn thành một lần đọc: thiếu một nguồn thì cả ô chưa có số, không cộng thiếu. */
export function read(queries: readonly QueryLike[], build: () => TileModel | null): TileReading {
  const ready = queries.every((query) => query.data !== undefined && !query.isPlaceholderData);
  const failed = queries.find((query) => query.error);
  const model = ready ? build() : null;
  return {
    model,
    error: !model && failed ? friendlyError(failed.error, 'Chưa tải được số liệu').title : null,
    stale: !!model && !!failed,
    todayPending: false,
    refreshing: queries.some((query) => query.isFetching),
    updatedAt: Math.max(0, ...queries.map((query) => query.dataUpdatedAt)),
    retry: () => { for (const query of queries) if (query.error || query.data === undefined) void query.refetch(); },
  };
}

/** Chủ công ty và quản trị hệ thống thấy sổ của cả công ty; người khác chỉ thấy sổ của mình và của nhóm mình. */
export function useSeesEveryBook(): boolean {
  const { organization } = useOrganization();
  const { data: isSuperAdmin } = useIsSuperAdmin();
  return isSuperAdmin === true || organization?.memberType === 'OWNER';
}

/** Mốc thời gian của máy chủ thành ngày theo giờ Việt Nam. */
export const dayOf = (stamp: string | null | undefined): string | null => (stamp ? vnTodayISO(new Date(stamp)) : null);

export const inScope = (scope: BoardScope, buildingId: string | null | undefined): boolean =>
  !!buildingId && scope.scopeIds.includes(buildingId);

const UTILITY_LABELS: Record<string, string> = { dien: 'Điện', nuoc: 'Nước' };
const feeLabel = (key: string): string =>
  UTILITY_LABELS[key] ?? FEE_CATEGORIES.find((category) => category.serverKey === key)?.label ?? key;

/**
 * Cùng truy vấn với bảng Tổng quan của trang Thanh toán. Hai nơi chỉ lệch nhau ở điện nước đã có phiếu chưa chi mà
 * chưa nhập số dự kiến: bảng cộng số trên phiếu, trang Thanh toán chưa cộng.
 */
export function useFeeSlots(scope: BoardScope, enabled = true): { queries: QueryLike[]; ids: string[]; slots: (keys: (key: string) => boolean) => FeeSlot[] } {
  const perms = useMyPermissions();
  const { data: isAdmin } = useIsAdmin();
  const { data: isSuperAdmin } = useIsSuperAdmin();
  const restricted = isAdmin === true || isSuperAdmin === true || canUse(perms.data, 'income_expenses', 'restricted_view');
  const formBuildings = useIncomeExpenseFormBuildings({ failOnError: true, enabled });
  const buildings = (formBuildings.data ?? []).filter((building) => !building.is_virtual);
  const rawBuildings = useBuildings();
  const keys = gridKeysFor(restricted);
  const status = usePeriodFeeStatus(scope.month, keys, buildings.map((building) => building.id), { enabled });
  const elevators = new Set((rawBuildings.data ?? []).filter((building) => building.has_elevator).map((building) => building.id));
  const mine = buildings.filter((building) => inScope(scope, building.id));
  // Không có toà nào thì truy vấn trạng thái không chạy: đó là «không có gì để trả», không phải đang tải.
  const statusQuery: QueryLike = formBuildings.data && buildings.length === 0 ? { ...status, data: [], error: null } : status;
  return {
    queries: [formBuildings, rawBuildings, statusQuery],
    ids: buildings.map((building) => building.id),
    slots: (wanted) => mine.flatMap((building) => keys.filter(wanted).flatMap((key): FeeSlot[] => {
      const row = status.statusOf(building.id, key);
      const touched = !!row && (row.paidAmount > 0 || row.draftAmount > 0);
      if (key === 'thang_may' && !elevators.has(building.id) && !touched) return [];
      return [{
        buildingId: building.id, buildingName: building.name, category: key, categoryLabel: feeLabel(key),
        paid: row?.paidAmount ?? 0, draft: row?.draftAmount ?? 0, expected: row?.expectedAmount ?? null,
        notApplicable: row?.notApplicable ?? false, voucherIds: row?.voucherIds ?? [],
        preferExpected: key in UTILITY_LABELS,
        payments: (row?.vouchers ?? []).filter((voucher) => voucher.status === 'APPROVED')
          .map((voucher) => ({ voucherId: voucher.id, date: voucher.date, amount: voucher.amount })),
      }];
    })),
  };
}

/** Phiếu bảo trì của tháng, cùng phạm vi toà với `useFeeSlots`. */
export function useMaintenance(
  scope: BoardScope, buildings: QueryLike | undefined, ids: string[], enabled = true,
): { query: QueryLike; lines: () => MaintenanceFact[] } {
  const maintenance = usePeriodMaintenance(scope.month, ids, { enabled });
  return {
    query: buildings?.data && ids.length === 0 ? { ...maintenance, data: [], error: null } : maintenance,
    lines: () => (maintenance.data ?? []).filter((line) => inScope(scope, line.buildingId)).map((line) => ({
      id: line.voucherId, buildingId: line.buildingId, buildingName: line.buildingName, amount: line.amount, pending: line.pending,
      date: line.voucherDate,
    })),
  };
}
