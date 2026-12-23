/**
 * Mỗi ô một hook đọc số liệu. Ô bị ẩn không được dựng nên không gọi mạng.
 * Hook ở đây chỉ gom truy vấn và đổi dạng; quy tắc tính nằm ở metrics.ts.
 */
import { useIsAdmin, useIsSuperAdmin } from '@/hooks/useIsAdmin';
import { useBuildings } from '@/hooks/useBuildings';
import { useThuTienInvoices } from '@/hooks/useCollectionReport';
import { useContractMovements } from '@/hooks/useContractMovements';
import { useContractsPaged, type ContractListRow } from '@/hooks/useContracts';
import { useHeldDepositSummary } from '@/hooks/useDepositDashboard';
import { useIncomeExpenseFormBuildings } from '@/hooks/useIncomeExpenseFormScope';
import { useIncomeExpenses, useIncomeExpenseStats } from '@/hooks/income-expenses/queries';
import { EMPTY_INCOME_EXPENSE_FILTERS, type IncomeExpenseFilters } from '@/hooks/income-expenses/types';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { usePeriodFeeStatus, usePeriodMaintenance } from '@/hooks/usePeriodFees';
import { useRoomReservations } from '@/hooks/useRoomReservations';
import { useSaleRoomInventory } from '@/hooks/useSaleRoomInventory';
import { collectStatus, remainingOf, repCustomer } from '@/lib/collect';
import { FEE_CATEGORIES, gridKeysFor } from '@/lib/feeCategories';
import { friendlyError } from '@/lib/friendlyError';
import { canUse } from '@/lib/permissionCheck';
import { vnTodayISO } from '@/lib/vnDate';
import { useBoardForfeits, useRentedRoomsTrend } from './boardQueries';
import {
  classifyRooms, expiringModel, forfeitModel, landlordModel, lostRentModel, pendingVoucherModel, rentedModel,
  unpaidFeeModel, unpaidModel, vacantModel, waitingContractModel, waitingDepositModel,
  type BoardRoom, type ExpiringFact, type FeeSlot,
} from './metrics';
import type { BoardScope, TileId, TileModel } from './types';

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

interface QueryLike {
  data: unknown;
  error: unknown;
  isFetching: boolean;
  isPlaceholderData?: boolean;
  dataUpdatedAt: number;
  refetch: () => unknown;
}

/** Gộp nhiều truy vấn thành một lần đọc: thiếu một nguồn thì cả ô chưa có số, không cộng thiếu. */
function read(queries: readonly QueryLike[], build: () => TileModel | null): TileReading {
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

/** Mốc thời gian của máy chủ thành ngày theo giờ Việt Nam. */
const dayOf = (stamp: string | null | undefined): string | null => (stamp ? vnTodayISO(new Date(stamp)) : null);

const inScope = (scope: BoardScope, buildingId: string | null | undefined): boolean =>
  !!buildingId && scope.scopeIds.includes(buildingId);

/** Các phòng đang giữ chỗ. Trang làm mới riêng truy vấn này vì giữ chỗ và khoá phòng không phát tín hiệu tức thời. */
export const HELD_ROOMS = { status: 'HOLD' as const, limit: 200 };

function useBoardRooms(scope: BoardScope): { queries: QueryLike[]; rooms: () => BoardRoom[] } {
  const perms = useMyPermissions();
  const inventory = useSaleRoomInventory({ inlineErrors: true });
  // Người không có quyền xem cọc vẫn thấy phòng trống; kho phòng đã báo phòng nào đang giữ bằng cọc.
  const canDeposits = canUse(perms.data, 'deposits', 'view');
  const holds = useRoomReservations(HELD_ROOMS, canDeposits, undefined, { inlineErrors: true });
  return {
    queries: canDeposits ? [inventory, holds] : [inventory],
    rooms: () => classifyRooms(
      (inventory.data?.rooms ?? []).filter((row) => inScope(scope, row.buildingId)).map((row) => ({
        id: row.room.id, buildingId: row.buildingId, buildingName: row.buildingName, name: row.name, price: row.rentPrice,
        status: row.room.status, preparing: row.room.saleFact?.kind === 'preparing',
        availableOn: row.room.saleFact?.availableOn ?? null,
        depositHold: row.room.depositHold ?? null,
        depositHeld: row.room.hasDepositHold === true,
        lockedBy: row.room.saleLock ? row.room.saleLock.lockedByName : null,
        lockedOn: dayOf(row.room.saleLock?.lockedAt),
      })),
      (canDeposits ? holds.data?.reservations ?? [] : []).filter((hold) => inScope(scope, hold.building_id)).map((hold) => ({
        id: hold.id, roomId: hold.room_id, roomName: hold.room_name, buildingId: hold.building_id, buildingName: hold.building_name,
        customer: hold.customer_name, received: hold.received_amount, target: hold.deposit_target,
        holdUntil: hold.topup_due_on ?? hold.hold_until, heldOn: dayOf(hold.created_at) ?? scope.today,
      })),
      scope.today,
    ),
  };
}

const useVacant = (scope: BoardScope): TileReading => {
  const { queries, rooms } = useBoardRooms(scope);
  const perms = useMyPermissions();
  // Khách trả phòng hôm nay lấy từ sổ biến động. Đây là phần thêm: đọc lỗi thì ô vẫn hiện số phòng trống.
  const canContracts = canUse(perms.data, 'contracts', 'view');
  const movements = useContractMovements({
    organizationId: scope.organizationId, buildingIds: scope.scopeIds, period: scope.today.slice(0, 7), enabled: canContracts,
  });
  const known = canContracts && movements.loaded;
  const left = known ? movements.rows.filter((row) => row.type === 'terminate' || row.type === 'forfeit') : null;
  return {
    ...read(queries, () => vacantModel(rooms(), left, scope.today)),
    todayPending: canContracts && movements.isLoading,
  };
};

const useLostRent = (scope: BoardScope): TileReading => {
  const { queries, rooms } = useBoardRooms(scope);
  return read(queries, () => lostRentModel(rooms()));
};

const useWaitingDeposit = (scope: BoardScope): TileReading => {
  const { queries, rooms } = useBoardRooms(scope);
  const held = useHeldDepositSummary(scope.scopeIds);
  return read([...queries, held], () => waitingDepositModel(rooms(), {
    contracts: (held.data ?? []).reduce((total, row) => total + row.shortCount, 0),
    amount: (held.data ?? []).reduce((total, row) => total + row.shortfallShort, 0),
  }));
};

const useWaitingContract = (scope: BoardScope): TileReading => {
  const { queries, rooms } = useBoardRooms(scope);
  return read(queries, () => waitingContractModel(rooms(), scope.today));
};

const useRented = (scope: BoardScope): TileReading => {
  const movements = useContractMovements({ organizationId: scope.organizationId, buildingIds: scope.scopeIds, period: scope.month });
  const trend = useRentedRoomsTrend(scope);
  const now: QueryLike = {
    data: movements.loaded ? movements.rows : undefined, error: movements.error,
    isFetching: movements.isFetching, dataUpdatedAt: movements.dataUpdatedAt, refetch: movements.refetch,
  };
  return read([now, trend], () => rentedModel(
    movements.rows.filter((row) => row.type === 'sign'),
    movements.rows.filter((row) => row.type === 'renew').length,
    trend.data ?? [],
    scope.month,
    scope.today,
  ));
};

const useForfeits = (scope: BoardScope): TileReading => {
  const { contracts, holds, facts } = useBoardForfeits(scope);
  return read([contracts, holds], () => (facts ? forfeitModel(facts, scope.month, scope.today) : null));
};

const expiringFact = (row: ContractListRow): ExpiringFact => {
  const people = row.contract_customers ?? [];
  const main = people.find((person) => person.is_representative) ?? people[0];
  return {
    id: row.id, roomId: row.room?.id ?? null, roomName: row.room?.name ?? null,
    buildingId: row.room?.building?.id ?? row.room?.building_id ?? null, buildingName: row.room?.building?.name ?? '',
    customer: main?.customer?.full_name ?? '', endDate: row.end_date,
  };
};
const EXPIRY_PAGE = { page: 1, pageSize: 200 };

const useExpiring = (scope: BoardScope): TileReading => {
  const base = { lifecycle: 'ACTIVE' as const, building_ids: scope.scopeIds };
  const expired = useContractsPaged({ ...base, stat: 'EXPIRED' }, EXPIRY_PAGE);
  const expiring = useContractsPaged({ ...base, stat: 'EXPIRING' }, EXPIRY_PAGE);
  return read([expired, expiring], () => expiringModel(
    { rows: (expired.data?.data ?? []).map(expiringFact), count: expired.data?.count ?? 0 },
    { rows: (expiring.data?.data ?? []).map(expiringFact), count: expiring.data?.count ?? 0 },
    scope.today,
  ));
};

const useUnpaid = (scope: BoardScope): TileReading => {
  const invoices = useThuTienInvoices(scope.month);
  return read([invoices], () => unpaidModel((invoices.data ?? [])
    .filter((invoice) => inScope(scope, invoice.building_id))
    .map((invoice) => ({
      id: invoice.id, roomId: invoice.room_id, roomName: invoice.room?.name ?? null,
      buildingId: invoice.building_id, buildingName: invoice.building?.name ?? '', customer: repCustomer(invoice).name,
      remaining: remainingOf(invoice), paid: invoice.paid_amount, status: collectStatus(invoice),
      payments: (invoice.payments ?? []).map((payment) => ({ date: payment.payment_date, amount: payment.amount })),
    })), scope.month, scope.today));
};

const usePendingVouchers = (scope: BoardScope): TileReading => {
  const filters: IncomeExpenseFilters = {
    ...EMPTY_INCOME_EXPENSE_FILTERS, building_ids: scope.selectedIds, approval_status: 'UNAPPROVED', layer: 'PENDING',
  };
  const list = useIncomeExpenses(filters, { page: 1, pageSize: 100 }, undefined, { inlineErrors: true });
  const stats = useIncomeExpenseStats(filters, { inlineErrors: true });
  return read([list, stats], () => pendingVoucherModel(
    (list.data?.data ?? []).map((voucher) => ({
      id: voucher.id, code: voucher.code ?? '', name: voucher.name, type: voucher.type, amount: voucher.total_amount,
      buildingId: voucher.building_id, buildingName: voucher.building_name ?? 'Toàn công ty',
      creator: voucher.creator_name, date: voucher.voucher_date, createdOn: dayOf(voucher.created_at) ?? voucher.voucher_date,
    })),
    {
      count: stats.data?.pendingCount ?? 0, amount: stats.data?.pendingTotal ?? 0,
      income: stats.data?.pendingIncome ?? 0, expense: stats.data?.pendingExpense ?? 0,
    },
    scope.today,
  ));
};

const UTILITY_LABELS: Record<string, string> = { dien: 'Điện', nuoc: 'Nước' };
const feeLabel = (key: string): string =>
  UTILITY_LABELS[key] ?? FEE_CATEGORIES.find((category) => category.serverKey === key)?.label ?? key;

/**
 * Cùng truy vấn với bảng Tổng quan của trang Thanh toán. Hai nơi chỉ lệch nhau ở điện nước đã có phiếu chờ duyệt mà
 * chưa nhập số dự kiến: bảng cộng số trên phiếu, trang Thanh toán chưa cộng.
 */
function useFeeSlots(scope: BoardScope): { queries: QueryLike[]; ids: string[]; slots: (keys: (key: string) => boolean) => FeeSlot[] } {
  const perms = useMyPermissions();
  const { data: isAdmin } = useIsAdmin();
  const { data: isSuperAdmin } = useIsSuperAdmin();
  const restricted = isAdmin === true || isSuperAdmin === true || canUse(perms.data, 'income_expenses', 'restricted_view');
  const formBuildings = useIncomeExpenseFormBuildings({ failOnError: true });
  const buildings = (formBuildings.data ?? []).filter((building) => !building.is_virtual);
  const rawBuildings = useBuildings();
  const keys = gridKeysFor(restricted);
  const status = usePeriodFeeStatus(scope.month, keys, buildings.map((building) => building.id));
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

const useUnpaidFees = (scope: BoardScope): TileReading => {
  const { queries, ids, slots } = useFeeSlots(scope);
  const maintenance = usePeriodMaintenance(scope.month, ids);
  const work: QueryLike = queries[0]?.data && ids.length === 0 ? { ...maintenance, data: [], error: null } : maintenance;
  return read([...queries, work], () => unpaidFeeModel(
    slots((key) => key !== 'tien_nha'),
    (maintenance.data ?? []).filter((line) => inScope(scope, line.buildingId)).map((line) => ({
      id: line.voucherId, buildingId: line.buildingId, buildingName: line.buildingName, amount: line.amount, pending: line.pending,
      date: line.voucherDate,
    })),
    scope.month, scope.today,
  ));
};

const useLandlord = (scope: BoardScope): TileReading => {
  const { queries, slots } = useFeeSlots(scope);
  return read(queries, () => landlordModel(slots((key) => key === 'tien_nha'), scope.month, scope.today));
};

export const TILE_READINGS: Record<TileId, (scope: BoardScope) => TileReading> = {
  'phong-trong': useVacant,
  'tien-mat': useLostRent,
  'cho-thue': useRented,
  'cho-coc': useWaitingDeposit,
  'cho-ky': useWaitingContract,
  'bo-coc': useForfeits,
  'het-han': useExpiring,
  'chua-thu': useUnpaid,
  'phieu-duyet': usePendingVouchers,
  'chi-phi': useUnpaidFees,
  'chu-nha': useLandlord,
};
