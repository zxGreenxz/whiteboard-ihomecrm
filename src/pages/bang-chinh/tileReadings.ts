/**
 * Mỗi ô một hook đọc số liệu. Ô bị ẩn không được dựng nên không gọi mạng.
 * Hook ở đây chỉ gom truy vấn và đổi dạng; quy tắc tính nằm ở metrics.ts.
 */
import { useThuTienInvoices } from '@/hooks/useCollectionReport';
import { useContractMovements } from '@/hooks/useContractMovements';
import { useContractsPaged, type ContractListRow } from '@/hooks/useContracts';
import { useHeldDepositSummary } from '@/hooks/useDepositDashboard';
import { useIncomeExpenses, useIncomeExpenseUnposted } from '@/hooks/income-expenses/queries';
import { EMPTY_INCOME_EXPENSE_FILTERS, type IncomeExpenseFilters } from '@/hooks/income-expenses/types';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { useRoomReservations } from '@/hooks/useRoomReservations';
import { useSaleRoomInventory } from '@/hooks/useSaleRoomInventory';
import { collectStatus, remainingOf, repCustomer } from '@/lib/collect';
import { canUse } from '@/lib/permissionCheck';
import { locTheoTrangThai } from '@/lib/thuChi/boLoc';
import { useBoardForfeits, useRentedRoomsTrend } from './boardQueries';
import {
  classifyRooms, expiringModel, forfeitModel, landlordModel, lostRentModel, rentedModel,
  unpaidFeeModel, unpaidModel, unpaidVoucherModel, vacantModel, waitingContractModel, waitingDepositModel,
  type BoardRoom, type ExpiringFact,
} from './metrics';
import { FUND_READINGS } from './fundReadings';
import { dayOf, inScope, read, useFeeSlots, useMaintenance, type QueryLike, type TileReading } from './readingParts';
import type { BoardScope, TileId } from './types';

export type { TileReading };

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
    .filter((invoice) => invoice.organization_id === scope.organizationId
      && invoice.billing_month === scope.month && inScope(scope, invoice.building_id))
    .map((invoice) => ({
      id: invoice.id, roomId: invoice.room_id, roomName: invoice.room?.name ?? null,
      buildingId: invoice.building_id, buildingName: invoice.building?.name ?? '',
      customer: invoice.contract?.id === invoice.contract_id ? repCustomer(invoice).name : '',
      invoiceNumber: invoice.invoice_number, invoiceKind: invoice.kind, contractId: invoice.contract_id,
      contractNumber: invoice.contract?.id === invoice.contract_id ? invoice.contract.contract_number : null,
      contractStatus: invoice.contract?.id === invoice.contract_id ? invoice.contract.status : undefined,
      remaining: remainingOf(invoice), paid: invoice.paid_amount, status: collectStatus(invoice),
      payments: (invoice.payments ?? []).filter((p) => !p.reversed_at)
        .map((p) => ({ date: p.payment_date, amount: p.amount, method: p.payment_method })),
    })), scope.month, scope.today));
};

/** Đúng danh sách và số đếm của thẻ Chưa chi ở trang Thu chi. */
const useUnpaidVouchers = (scope: BoardScope): TileReading => {
  const filters: IncomeExpenseFilters = {
    ...EMPTY_INCOME_EXPENSE_FILTERS, building_ids: scope.selectedIds, ...locTheoTrangThai('CHUA_CHI'),
  };
  const list = useIncomeExpenses(filters, { page: 1, pageSize: 100 }, undefined, { inlineErrors: true });
  const unposted = useIncomeExpenseUnposted(filters);
  return read([list, unposted], () => unpaidVoucherModel(
    (list.data?.data ?? []).map((voucher) => ({
      id: voucher.id, code: voucher.code ?? '', name: voucher.name, amount: voucher.total_amount,
      buildingId: voucher.building_id, buildingName: voucher.building_name ?? 'Toàn công ty',
      creator: voucher.creator_name, date: voucher.voucher_date, createdOn: dayOf(voucher.created_at) ?? voucher.voucher_date,
    })),
    { count: unposted.data?.chuaChi.count ?? 0, amount: unposted.data?.chuaChi.total ?? 0 },
    scope.today,
  ));
};

const useUnpaidFees = (scope: BoardScope): TileReading => {
  const { queries, ids, slots } = useFeeSlots(scope);
  const maintenance = useMaintenance(scope, queries[0], ids);
  return read([...queries, maintenance.query], () => unpaidFeeModel(
    slots((key) => key !== 'tien_nha'), maintenance.lines(), scope.month, scope.today,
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
  'phieu-duyet': useUnpaidVouchers,
  'chi-phi': useUnpaidFees,
  'chu-nha': useLandlord,
  ...FUND_READINGS,
};
