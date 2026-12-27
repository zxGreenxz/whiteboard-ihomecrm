/** Các hook đọc ô của mặt «Quỹ và vận hành». Quy tắc tính nằm ở fundMetrics.ts. */
import { useLayoutEffect, useMemo } from 'react';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccountsWithBalance } from '@/hooks/useAccounts';
import { useAuth } from '@/hooks/useAuth';
import { useLandlordIhomeProfit, useLandlordOperations } from '@/hooks/useLandlordSettlement';
import { landlordBookNames } from '@/lib/landlordSettlement';
import {
  useInvoicesMadeOn, useJobsDueOn, useMonthMeters, useNetworkFleet, useOldDebtPayments, useOldDebts, useOwnerCashbooks,
} from '@/hooks/useBangChinhFund';
import { useIncomeExpenseStats } from '@/hooks/income-expenses/queries';
import { EMPTY_INCOME_EXPENSE_FILTERS } from '@/hooks/income-expenses/types';
import { useContractExitCases } from '@/hooks/useContractExitCases';
import { useJobs } from '@/hooks/useJobs';
import { useManagerSalary } from '@/hooks/useManagerSalary';
import { useMaterials } from '@/hooks/useMaterials';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { useSalaryV5Config } from '@/hooks/useSalaryV5Config';
import { useSettlementReport } from '@/hooks/useSettlementReport';
import { useMonthlyBuildingProfit } from '@/hooks/useShareholderProfit';
import { useStaffDayTeam } from '@/hooks/staff-day/useStaffDay';
import { useVacantRoomNotes } from '@/hooks/reports/realEstateReports';
import { isOverdue } from '@/lib/jobValidation';
import { resolveSalaryEngine, salaryPayableOf } from '@/lib/managerSalary';
import type { NetworkCenterFleetItemDto } from '@/lib/network-center/dto';
import { canUse } from '@/lib/permissionCheck';
import { dayBadge } from '@/lib/staffDay';
import { locTheoTrangThai } from '@/lib/thuChi/boLoc';
import { addDaysISO } from '@/lib/vnDate';
import { defaultTaskFilters } from '@/types/jobs';
import { clockVN, monthRange, shiftMonth } from './format';
import {
  attendanceModel, cashModel, exitModel, holdingModel, materialModel, meterModel, networkModel, oldDebtModel, overdueModel,
  profitModel, salaryModel, uninvoicedModel, type AttendanceFact, type OwedFact,
} from './fundMetrics';
import { landlordModel, unpaidFeeModel } from './metrics';
import { dayOf, inScope, read, useFeeSlots, useMaintenance, useSeesEveryBook, type TileReading } from './readingParts';
import type { BoardScope, SiteState, TileId, TileModel } from './types';

/** Ô không chia được theo toà: đang lọc toà thì phải nói rõ con số vẫn là của cả công ty. */
const wholeCompany = (scope: BoardScope, model: TileModel): TileModel =>
  (scope.selectedIds.length ? { ...model, note: `${model.note}, tính cả công ty` } : model);

const yesterday = (today: string): string => addDaysISO(today, -1) ?? today;
const EVERY_BOOK = { page: 1, pageSize: 1000 };

/** Tiền nhà và chi phí còn phải trả của THÁNG NÀY ở mọi toà, cùng phép tính với hai ô bên mặt kia. */
function useOwedThisMonth(scope: BoardScope, wanted: boolean): { owed: OwedFact | null; failed: boolean } {
  const perms = useMyPermissions();
  const allowed = wanted && canUse(perms.data, 'thu_tien', 'collect');
  const all: BoardScope = {
    ...scope, month: scope.today.slice(0, 7), selectedIds: [], scopeIds: scope.buildings.map((building) => building.id),
  };
  const { queries, ids, slots } = useFeeSlots(all, allowed);
  const maintenance = useMaintenance(all, queries[0], ids, allowed);
  const sources = [...queries, maintenance.query];
  if (!allowed) return { owed: null, failed: false };
  if (sources.some((query) => query.data === undefined)) return { owed: null, failed: sources.some((query) => query.error) };
  const rent = landlordModel(slots((key) => key === 'tien_nha'), all.month, all.today);
  const fees = unpaidFeeModel(slots((key) => key !== 'tien_nha'), maintenance.lines(), all.month, all.today);
  const unknown = [...rent.rows, ...fees.rows].filter((row) => row.amount === undefined).length;
  return { owed: { rent: rent.value, fees: fees.value, unknown }, failed: false };
}

/** Thu và chi của một ngày, đúng số trang Thu chi hiện khi lọc ngày đó: không kể tiền chuyển giữa hai sổ của công ty. */
function useCashOn(day: string, enabled: boolean) {
  return useIncomeExpenseStats(
    { ...EMPTY_INCOME_EXPENSE_FILTERS, ...locTheoTrangThai('TAT_CA'), start_date: day, end_date: day }, { enabled, inlineErrors: true },
  );
}

const useCash = (scope: BoardScope): TileReading => {
  const books = useAccountsWithBalance(EVERY_BOOK);
  const operations = useLandlordOperations();
  // Sổ đã ngưng dùng mà hết tiền thì chỉ còn để tra cứu.
  const open = (books.data?.data ?? []).filter((book) => !(book.stopped_at && book.current_amount === 0));
  // Người chỉ đọc được vài sổ thì số dư không phải tiền của cả công ty: không đem trừ khoản phải trả của mọi toà.
  const whole = useSeesEveryBook() && open.length > 0 && open.every((book) => book.current_amount !== null);
  const { owed, failed } = useOwedThisMonth(scope, whole);
  const today = useCashOn(scope.today, whole);
  const before = useCashOn(yesterday(scope.today), whole);
  const reading = read([books, operations], () => {
    const held = landlordBookNames(operations.data);
    const model = cashModel(open.map((book) => ({
      id: book.id, name: book.name, holder: book.owner_name ?? '', balance: book.current_amount,
      landlordBuilding: held.get(book.id),
    })), whole ? {
      owed,
      today: today.data ? { into: today.data.totalIncome, out: today.data.totalExpense } : null,
      before: before.data ? { into: before.data.totalIncome, out: before.data.totalExpense } : null,
    } : null);
    if (!whole) return scope.selectedIds.length ? { ...model, note: `${model.note}, không chia theo toà` } : model;
    return wholeCompany(scope, {
      ...model,
      ...(failed ? { note: `${model.note}. Chưa tải được khoản phải trả` } : {}),
      ...(today.error && !today.data ? { idle: 'Chưa tải được thu chi hôm nay' } : {}),
    });
  });
  if (operations.error && operations.data === undefined) return { ...reading, model: null, error: 'Chưa tách được tiền chủ nhà' };
  if ((books.data?.totalCount ?? 0) > EVERY_BOOK.pageSize) {
    return { ...reading, model: null, error: 'Có nhiều sổ quỹ hơn mức đọc được một lần' };
  }
  if (reading.model && open.length > 0 && open.every((book) => book.current_amount === null)) {
    return { ...reading, model: null, error: 'Tài khoản này chưa được xem số dư của sổ quỹ nào' };
  }
  return { ...reading, todayPending: whole && today.isLoading };
};

const HANDOVER_WINDOW = 60;

const useHolding = (scope: BoardScope): TileReading => {
  const report = useSettlementReport(addDaysISO(scope.today, -HANDOVER_WINDOW) ?? scope.today, scope.today);
  const owners = useOwnerCashbooks(scope.organizationId);
  return read([report, owners], () => {
    const ofOwner = new Set(owners.data ?? []);
    const books = (report.data?.accounts ?? []).filter((book) => !book.is_bank && !ofOwner.has(book.account_id));
    const names = new Set(books.map((book) => book.name));
    const sessions = (report.data?.sessions ?? []).flatMap((session, index) => {
      const day = dayOf(session.confirmed_at);
      return day && names.has(session.from_account ?? '') ? [{
        id: `handover:${session.code ?? index}`, giver: session.giver_name ?? session.from_account ?? '', receiver: session.receiver_name ?? '',
        day, amount: session.net, book: session.from_account,
      }] : [];
    });
    return wholeCompany(scope, holdingModel(books.map((book) => ({
      accountId: book.account_id, book: book.name, holder: book.owner_name ?? '', balance: book.current_balance,
      lastHandover: sessions.filter((session) => session.book === book.name).map((session) => session.day).sort().at(-1) ?? null,
    })), sessions, HANDOVER_WINDOW, scope.today));
  });
};

/** Kỳ lương đang phải trả là tháng liền trước tháng đang xem. */
export const salaryMonth = (month: string): string => shiftMonth(month, -1);

/** Chốt lương và kho vật tư không phát tín hiệu thay đổi, nên bảng mở cả ngày phải tự hỏi lại. */
const SALARY_EVERY = 15 * 60_000;
const STOCK_EVERY = 5 * 60_000;

const useSalaryDue = (scope: BoardScope): TileReading => {
  const month = salaryMonth(scope.month);
  const config = useSalaryV5Config();
  // Chưa biết cách tính của kỳ này thì chưa hỏi, kẻo đọc nặng hai lượt.
  const period = config.data === undefined ? '' : `${month}-01`;
  const engine = config.data === undefined ? 'legacy' : resolveSalaryEngine(config.data, `${month}-01`);
  const salary = useManagerSalary(period, engine, { refetchInterval: SALARY_EVERY });
  return read([config, salary], () => wholeCompany(scope, salaryModel((salary.data?.managers ?? []).map((person) => ({
    id: person.id, name: person.name, locked: person.status === 'LOCKED', takehome: person.calc?.takehome ?? 0, paid: person.paid,
    remaining: salaryPayableOf(person),
  })), month)));
};

const useExits = (scope: BoardScope): TileReading => {
  const cases = useContractExitCases({ state: 'PENDING', buildingIds: [...scope.scopeIds].sort(), limit: 100 });
  return read([cases], () => exitModel((cases.data?.items ?? []).map((item) => ({
    id: item.id, contractId: item.contract_id, roomName: item.room_name ?? null, buildingId: item.building_id,
    buildingName: item.building_name ?? '', customer: item.customer_name ?? '', leftOn: item.actual_move_out_on,
  })), cases.data?.total ?? 0, scope.today));
};

const useOldDebt = (scope: BoardScope): TileReading => {
  const month = scope.today.slice(0, 7);
  const debts = useOldDebts(scope.organizationId, scope.scopeIds, month);
  const paid = useOldDebtPayments(scope.organizationId, scope.scopeIds, month, scope.today);
  return read([debts, paid], () => oldDebtModel(debts.data ?? [], paid.data ?? [], scope.today));
};

const useProfit = (scope: BoardScope): TileReading => {
  const [from, until] = monthRange(scope.month);
  const profit = useMonthlyBuildingProfit(from, yesterday(until));
  const shares = useLandlordIhomeProfit(from, from);
  const { data: user } = useAuth();
  const client = useQueryClient();
  // Giữ trọn lần đọc đã đủ cả hai nguồn, kể cả khi mở lại trang giữa lúc mất mạng.
  const key = useMemo(() => ['bang-chinh-profit-snapshot', user?.id, scope.organizationId, scope.month, [...scope.scopeIds].sort()],
    [user?.id, scope.organizationId, scope.month, scope.scopeIds]);
  const last = useQuery<{ model: TileModel; updatedAt: number }>({
    queryKey: key, queryFn: skipToken, gcTime: 60 * 60 * 1000,
  });
  const reading = read([profit, shares], () => profitModel((profit.data ?? []).filter((row) => inScope(scope, row.building_id)).map((row) => ({
    buildingId: row.building_id, buildingName: row.building_name, income: row.total_income, expense: row.total_expense,
  })), scope.month, scope.today, shares.data));
  const failed = !!(profit.error || shares.error || profit.isPaused || shares.isPaused);
  useLayoutEffect(() => {
    if (user?.id && !failed && !reading.refreshing && reading.model && last.data?.updatedAt !== reading.updatedAt) {
      client.setQueryData(key, { model: reading.model, updatedAt: reading.updatedAt });
    }
  }, [client, key, user?.id, failed, reading.refreshing, reading.model, reading.updatedAt, last.data?.updatedAt]);
  if (!failed && !reading.refreshing) return reading;
  if (last.data) {
    return { ...reading, ...last.data, stale: failed, error: null };
  }
  const error = shares.error || shares.isPaused ? 'Chưa tách được tiền chủ nhà' : failed ? reading.error ?? 'Chưa tải được lợi nhuận' : null;
  return { ...reading, model: null, stale: false, error };
};

const useUnreadMeters = (scope: BoardScope): TileReading => {
  const meters = useMonthMeters(scope.organizationId, scope.scopeIds, scope.month);
  const names = new Map(scope.buildings.map((building) => [building.id, building.name]));
  return read([meters], () => meterModel((meters.data?.meters ?? []).map((meter) => ({
    ...meter, buildingName: names.get(meter.buildingId) ?? '',
  })), meters.data?.readings ?? [], scope.today));
};

const useUninvoiced = (scope: BoardScope): TileReading => {
  const [, until] = monthRange(scope.month);
  const notes = useVacantRoomNotes(scope.scopeIds, yesterday(until), scope.scopeIds.length > 0);
  const made = useInvoicesMadeOn(scope.organizationId, scope.scopeIds, scope.month, scope.today);
  return read([notes, made], () => uninvoicedModel([...(notes.data?.values() ?? [])]
    .filter((note) => note.kind === 'active').map((note) => ({
      roomId: note.roomId, roomName: note.roomName, buildingId: note.buildingId, buildingName: note.buildingName,
      made: note.invoiceState !== 'none',
    })), made.data ?? 0, scope.month));
};

const OPEN_JOBS = { ...defaultTaskFilters, status: 'IN_PROGRESS' as const };

const useOverdueJobs = (scope: BoardScope): TileReading => {
  const open = useJobs(OPEN_JOBS);
  const due = useJobsDueOn(scope.organizationId, scope.today);
  // Việc không gắn toà nào là việc chung: chỉ hiện khi đang xem mọi toà.
  const mine = (buildingId: string | null | undefined) => (buildingId ? inScope(scope, buildingId) : scope.selectedIds.length === 0);
  return read([open, due], () => overdueModel((open.data ?? []).filter((job) => mine(job.building_id)).flatMap((job) => {
    const dueOn = dayOf(job.deadline);
    return dueOn ? [{
      id: job.id, title: job.title, dueOn, overdue: isOverdue(job), held: !!job.held_reason, assignee: job.profiles?.full_name ?? job.assignee_name ?? '',
      buildingId: job.building_id ?? null, buildingName: job.buildings?.name ?? '',
    }] : [];
  }), (due.data ?? []).filter((job) => mine(job.buildingId)), scope.today));
};

function siteState(item: NetworkCenterFleetItemDto): SiteState {
  if (!item.reachable) return 'off';
  return item.healthStatus === 'HEALTHY' || item.healthStatus === 'ONLINE' ? 'on' : 'weak';
}

const useNetwork = (scope: BoardScope): TileReading => {
  const fleet = useNetworkFleet(scope.organizationId);
  return read([fleet], () => networkModel((fleet.data ?? [])
    // Toà chưa cài bộ phát hoặc chưa bật theo dõi thì không phải mất mạng.
    .filter((item) => item.routerId && item.lifecycleStatus !== 'UNPROVISIONED' && item.rolloutState !== 'OFF' && inScope(scope, item.buildingId))
    .map((item) => ({
      buildingId: item.buildingId, buildingName: item.buildingName, state: siteState(item),
      seenOn: dayOf(item.lastSeenAt), seenAt: item.lastSeenAt ? clockVN(Date.parse(item.lastSeenAt)) : null,
      incidents: item.openIncidents, maintenance: item.maintenanceActive,
    })), scope.today));
};

const useAttendance = (scope: BoardScope): TileReading => {
  const team = useStaffDayTeam(undefined, true, true);
  return read([team], () => wholeCompany(scope, attendanceModel((team.data?.members ?? []).map((member): AttendanceFact => {
    const { status, ticked_at: at, building_name: place } = member.day;
    const badge = dayBadge(member.day).label;
    const base = { id: member.user.id, name: member.user.name };
    if (status === 'ticked') return { ...base, state: 'co', at: at ? clockVN(Date.parse(at)) : null, note: place ?? '' };
    if (status === 'leave_approved' || member.rest_day) return { ...base, state: 'nghi', at: null, note: member.rest_day ? 'Ngày nghỉ' : badge };
    return { ...base, state: 'chua', at: null, note: badge };
  }))));
};

const LOW_STOCK = { onlyLowStock: true };

const useLowStock = (scope: BoardScope): TileReading => {
  const low = useMaterials(LOW_STOCK, { refetchInterval: STOCK_EVERY });
  return read([low], () => wholeCompany(scope, materialModel((low.data ?? []).map((item) => ({
    id: item.id, name: item.name, unit: item.unit, left: Number(item.on_hand), orderAt: Number(item.reorder_level),
  })))));
};

export const FUND_READINGS = {
  'tien-quy': useCash,
  'dang-cam': useHolding,
  luong: useSalaryDue,
  'cho-quyet-toan': useExits,
  'no-cu': useOldDebt,
  'loi-nhuan': useProfit,
  'chua-ghi-so': useUnreadMeters,
  'chua-lap-hd': useUninvoiced,
  'qua-han': useOverdueJobs,
  'mat-mang': useNetwork,
  'diem-danh': useAttendance,
  'vat-tu': useLowStock,
} satisfies Partial<Record<TileId, (scope: BoardScope) => TileReading>>;
