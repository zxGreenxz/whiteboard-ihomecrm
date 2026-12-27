/**
 * Phép tính thuần của mặt «Quỹ và vận hành», cùng nguyên tắc với metrics.ts: không gọi mạng, không đọc giờ máy,
 * thiếu dữ liệu thì nơi gọi báo đang tải hoặc báo lỗi chứ không đưa vào đây thành 0.
 */
import { compareBuildingNames } from '@/lib/roomSort';
import { ihomeProfitOf, splitCashBalances, type LandlordIhomeProfitRow } from '@/lib/landlordSettlement';
import { diffDaysISO, formatISODayMonth } from '@/lib/vnDate';
import { formatCount, fullMoney, shiftMonth, shortMoney } from './format';
import { byPlace, groupBy, roomLabel, sum, todayOf, yesterdayOf } from './metrics';
import type { SiteState, TileFact, TileGroup, TileModel, TileRow } from './types';

const monthNumber = (month: string): number => Number(month.slice(5, 7));
const byAmount = (a: TileRow, b: TileRow) => (b.amount ?? 0) - (a.amount ?? 0) || a.label.localeCompare(b.label, 'vi');
const one = (): number => 1;

// ── Tiền trong quỹ ──────────────────────────────────────────────────────────

export interface CashbookFact {
  id: string;
  name: string;
  holder: string;
  landlordBuilding?: string;
  /** null là không được xem số dư: khác hẳn sổ có 0 đồng. */
  balance: number | null;
}
export interface OwedFact {
  rent: number;
  fees: number;
  /** Số khoản biết là phải trả nhưng chưa ai nhập số tiền. */
  unknown: number;
}

export interface DayCash {
  into: number;
  out: number;
}
/** Phần chỉ tính được khi thấy số dư của mọi sổ. */
export interface WholeFund {
  owed: OwedFact | null;
  today: DayCash | null;
  before: DayCash | null;
}

const withoutAmount = (count: number): string => (count ? `, chưa kể ${formatCount(count)} khoản chưa có số tiền` : '');

/** `whole` là null khi người xem chỉ thấy một phần sổ quỹ. */
export function cashModel(books: readonly CashbookFact[], whole: WholeFund | null): TileModel {
  const seen = books.filter((book): book is CashbookFact & { balance: number } => book.balance !== null);
  const hidden = books.length - seen.length;
  const { company, held, companyTotal: value, heldTotal, total } = splitCashBalances(seen);
  const toRow = (book: typeof seen[number]): TileRow => ({
    id: `book:${book.id}`, label: book.name, amount: book.balance,
    detail: [book.landlordBuilding, book.holder && `${book.holder} giữ`].filter(Boolean).join(' · ') || undefined,
    group: book.landlordBuilding === undefined ? 'company' : 'landlord',
  });
  const rows = [...company.map(toRow).sort(byAmount), ...held.map(toRow).sort(byAmount)];
  const holders = new Map<string, TileGroup>();
  for (const book of company) {
    const label = book.holder || 'Chưa rõ người giữ';
    const group = holders.get(label) ?? { id: label, label, value: 0 };
    group.value += book.balance;
    holders.set(label, group);
  }
  const { owed, today: now, before } = whole ?? { owed: null, today: null, before: null };
  const left = owed ? value - owed.rent - owed.fees : 0;
  return {
    kind: 'money', value, unit: '',
    ...(held.length ? { landlord: { label: 'Giữ hộ chủ nhà', value: heldTotal, companyLabel: 'Tiền công ty' } } : {}),
    note: `trong ${formatCount(company.length)} sổ${whole ? '' : ' bạn xem được'}${hidden ? `, thiếu ${formatCount(hidden)} sổ không được xem số dư` : ''}`,
    rows, groups: [...holders.values()].sort((a, b) => b.value - a.value), groupsKind: 'money', groupsBy: 'Người giữ sổ',
    ...(owed ? {
      owed,
      side: { kind: 'money' as const, value: left, label: `còn lại nếu trả hết tháng này${withoutAmount(owed.unknown)}` },
    } : {}),
    ...(now ? {
      today: {
        kind: 'money' as const, value: now.into, rows: [],
        what: now.into > 0 ? `thu vào, đã chi ${shortMoney(now.out)}` : now.out > 0 ? `chưa thu, đã chi ${shortMoney(now.out)}` : 'chưa thu chi gì',
      },
    } : whole ? {} : { idle: 'Chỉ cộng các sổ bạn được xem số dư' }),
    facts: [
      ...(held.length ? [
        { label: 'Tiền công ty', value: fullMoney(value) },
        { label: 'Giữ hộ chủ nhà', value: fullMoney(heldTotal) },
        { label: hidden ? 'Tổng các sổ xem được' : 'Tổng mọi sổ', value: fullMoney(total) },
      ] : []),
      ...(now ? [{ label: 'Thu hôm nay', value: fullMoney(now.into) }, { label: 'Chi hôm nay', value: fullMoney(now.out) }] : []),
      ...(before ? [{ label: 'Thu hôm qua', value: fullMoney(before.into) }, { label: 'Chi hôm qua', value: fullMoney(before.out) }] : []),
      ...(owed ? [
        { label: 'Tiền nhà còn phải trả', value: fullMoney(owed.rent) },
        { label: 'Chi phí còn phải trả', value: fullMoney(owed.fees) },
        ...(owed.unknown ? [{ label: 'Khoản chưa có số tiền', value: formatCount(owed.unknown) }] : []),
        { label: 'Trả hết còn lại', value: fullMoney(left) },
      ] : []),
    ],
  };
}

// ── Quản lý đang cầm tiền ───────────────────────────────────────────────────

export interface HolderFact {
  accountId: string;
  book: string;
  holder: string;
  balance: number;
  /** Ngày bàn giao gần nhất trong khoảng đang xem; null là không thấy lần nào. */
  lastHandover: string | null;
}
export interface HandoverFact {
  id: string;
  giver: string;
  receiver: string;
  day: string;
  amount: number;
}
/** Giữ tiền quá số ngày này mà chưa bàn giao thì nhắc. */
const HOLDING_DAYS = 7;

/** Nhiều sổ đã tự đặt tên bắt đầu bằng «Sổ». */
const bookName = (name: string) => (/^sổ\s/i.test(name) ? name : `Sổ ${name}`);

/** `window`: số ngày đã nhìn lại. */
export function holdingModel(
  holders: readonly HolderFact[], handovers: readonly HandoverFact[], window: number, today: string,
): TileModel {
  const rows = holders.filter((holder) => holder.balance !== 0).map((holder): TileRow => {
    const days = holder.lastHandover ? diffDaysISO(today, holder.lastHandover) ?? 0 : null;
    const when = days === null ? `chưa bàn giao trong ${window} ngày qua`
      : days === 0 ? 'bàn giao hôm nay' : `bàn giao gần nhất ${formatISODayMonth(holder.lastHandover ?? '')}`;
    return {
      id: `holder:${holder.accountId}`, label: holder.holder || holder.book,
      detail: `${bookName(holder.book)}, ${holder.balance < 0 ? 'đang âm' : when}`,
      amount: holder.balance, late: holder.balance > 0 && (days === null || days > HOLDING_DAYS),
    };
  }).sort(byAmount);
  const holding = rows.filter((row) => (row.amount ?? 0) > 0);
  const value = sum(holding);
  const todays = handovers.filter((item) => item.day === today);
  const total = (items: readonly HandoverFact[]) => items.reduce((all, item) => all + item.amount, 0);
  return {
    kind: 'money', value, unit: '',
    note: holding.length ? `${formatCount(holding.length)} người đang giữ` : 'Đã bàn giao hết',
    rows,
    today: todayOf('money', total(todays), 'đã bàn giao', 'chưa ai bàn giao', todays.map((item) => ({
      id: item.id, label: item.giver, detail: item.receiver ? `giao cho ${item.receiver}` : undefined, amount: item.amount,
    })), total(handovers.filter((item) => item.day === yesterdayOf(today)))),
    facts: [
      { label: 'Đang cầm', value: fullMoney(value) },
      { label: 'Số người đang cầm', value: formatCount(holding.length) },
      { label: `Quá ${HOLDING_DAYS} ngày chưa bàn giao`, value: `${formatCount(holding.filter((row) => row.late).length)} người` },
      ...(rows.length > holding.length ? [{ label: 'Sổ đang âm', value: formatCount(rows.length - holding.length) }] : []),
    ],
  };
}

// ── Lương chưa trả ──────────────────────────────────────────────────────────

export interface SalaryFact {
  id: string;
  name: string;
  locked: boolean;
  takehome: number;
  paid: number;
  /** Phần còn chuyển được qua lương, đã trừ hoa hồng chưa chọn cách trả. */
  remaining: number;
}

export function salaryModel(people: readonly SalaryFact[], month: string): TileModel {
  const rows = people.filter((person) => person.remaining > 0).map((person): TileRow => ({
    id: `salary:${person.id}`, label: person.name, amount: person.remaining, group: person.locked ? 'da-chot' : 'chua-chot',
    detail: !person.locked ? 'Chưa chốt, số tạm tính' : person.paid > 0 ? 'Đã trả một phần' : 'Chưa trả',
  })).sort(byAmount);
  const settled = (person: SalaryFact) => person.locked && person.remaining <= 0;
  const done = people.filter(settled);
  const locked = people.filter((person) => person.locked).length;
  const name = `Lương tháng ${monthNumber(month)}`;
  return {
    kind: 'money', value: sum(rows), unit: '',
    note: rows.length ? `${formatCount(rows.length)} người chưa nhận đủ`
      : people.length === 0 ? 'Chưa có ai trong bảng lương' : done.length === people.length ? 'Đã trả đủ mọi người' : 'Chưa chốt xong lương',
    rows, done: Object.fromEntries(done.map((person) => [`salary:${person.id}`, []])),
    progress: people.length ? { done: done.length, total: people.length, label: 'người đã trả' } : undefined,
    blocks: [...people].sort((a, b) => Number(settled(b)) - Number(settled(a)) || a.name.localeCompare(b.name, 'vi'))
      .map((person) => ({ id: person.id, label: person.name, done: settled(person) })),
    idle: people.length === 0 ? `${name}, chưa có ai`
      : locked === people.length ? `${name}, đã chốt đủ ${formatCount(locked)} người`
        : `${name}, mới chốt ${formatCount(locked)} trên ${formatCount(people.length)} người`,
    facts: [
      { label: 'Lương tháng', value: `${monthNumber(month)}/${month.slice(0, 4)}` },
      { label: 'Đã chốt', value: `${formatCount(locked)} trên ${formatCount(people.length)} người` },
      { label: 'Đã trả đủ', value: `${formatCount(done.length)} trên ${formatCount(people.length)} người` },
      { label: 'Tổng thực nhận', value: fullMoney(people.reduce((all, person) => all + person.takehome, 0)) },
      { label: 'Đã trả', value: fullMoney(people.reduce((all, person) => all + person.paid, 0)) },
      { label: 'Còn phải trả', value: fullMoney(sum(rows)) },
    ],
  };
}

// ── Khách trả phòng chờ quyết toán ──────────────────────────────────────────

export interface ExitFact {
  id: string;
  contractId: string;
  roomName: string | null;
  buildingId: string;
  buildingName: string;
  customer: string;
  leftOn: string;
}
/** Để quá số ngày này mà chưa quyết toán thì nhắc. */
const SETTLE_DAYS = 7;

export function exitModel(exits: readonly ExitFact[], total: number, today: string): TileModel {
  const rows = exits.map((exit): TileRow => {
    const days = diffDaysISO(today, exit.leftOn) ?? 0;
    return {
      id: `exit:${exit.id}`, label: roomLabel(exit.buildingName, exit.roomName),
      detail: [exit.customer, `trả phòng ${formatISODayMonth(exit.leftOn)}`].filter(Boolean).join(', '),
      days: -days, hint: days > 0 ? `chờ ${days} ngày` : days === 0 ? 'hôm nay' : `ngày ${formatISODayMonth(exit.leftOn)}`,
      late: days > SETTLE_DAYS, buildingId: exit.buildingId, buildingName: exit.buildingName,
      path: `/contracts/${exit.contractId}`, refs: [{ kind: 'contract', id: exit.contractId }],
    };
  }).sort((a, b) => (a.days ?? 0) - (b.days ?? 0) || byPlace(a, b));
  const partial = total > rows.length;
  const left = rows.filter((row) => row.days === 0);
  const longest = rows[0];
  return {
    kind: 'count', value: total, unit: 'khách', note: total ? 'chưa quyết toán' : 'Đã quyết toán hết', rows, rowsTotal: total,
    ...(partial ? {} : { groups: groupBy(rows, one), groupsKind: 'count' as const }),
    ...(partial ? { idle: `Chỉ hiện ${formatCount(rows.length)} khách đầu danh sách` }
      : { today: todayOf('count', left.length, 'khách vừa trả phòng', 'không có khách mới chờ quyết toán', left) }),
    facts: [
      { label: 'Chờ quyết toán', value: `${formatCount(total)} khách` },
      ...(longest && -(longest.days ?? 0) > 0 ? [{ label: 'Chờ lâu nhất', value: `${-(longest.days ?? 0)} ngày` }] : []),
      ...(partial ? [] : [{ label: `Chờ quá ${SETTLE_DAYS} ngày`, value: `${formatCount(rows.filter((row) => row.late).length)} khách` }]),
    ],
  };
}

// ── Khách nợ từ các tháng trước ─────────────────────────────────────────────

export interface DebtFact {
  id: string;
  month: string;
  owed: number;
  roomId: string | null;
  roomName: string | null;
  buildingId: string | null;
  buildingName: string;
  customer: string;
}
export interface DebtPaymentFact {
  id: string;
  amount: number;
  roomName: string | null;
  buildingId: string | null;
  buildingName: string;
}
const COLUMNS = 6;

/** Sáu cột: năm tháng gần nhất và «Cũ hơn», hoặc sáu tháng gần nhất khi không còn nợ cũ hơn. */
function debtColumns(byMonth: ReadonlyMap<string, number>, thisMonth: string): NonNullable<TileModel['trend']> {
  const recent = Array.from({ length: COLUMNS }, (_, index) => shiftMonth(thisMonth, index - COLUMNS));
  const first = recent[0] ?? thisMonth;
  const older = [...byMonth].filter(([month]) => month < first);
  const point = (month: string) => ({ month, label: `T${monthNumber(month)}`, value: byMonth.get(month) ?? 0 });
  if (!older.length) return recent.map(point);
  const old = older.reduce((all, [, value]) => all + value, 0) + (byMonth.get(first) ?? 0);
  return [{ month: 'cu', label: 'Cũ hơn', value: old }, ...recent.slice(1).map(point)];
}

export function oldDebtModel(debts: readonly DebtFact[], paid: readonly DebtPaymentFact[], today: string): TileModel {
  const thisMonth = today.slice(0, 7);
  const lastTwo = shiftMonth(thisMonth, -2);
  const byRoom = new Map<string, DebtFact[]>();
  const byMonth = new Map<string, number>();
  for (const debt of debts) {
    // Khách cũ và khách mới của cùng một phòng là hai món nợ khác nhau.
    const key = `${debt.roomId ?? debt.id}:${debt.customer}`;
    byRoom.set(key, [...(byRoom.get(key) ?? []), debt]);
    byMonth.set(debt.month, (byMonth.get(debt.month) ?? 0) + debt.owed);
  }
  const monthWord = (month: string) => `${monthNumber(month)}${month.slice(0, 4) === thisMonth.slice(0, 4) ? '' : `/${month.slice(0, 4)}`}`;
  const rows = [...byRoom].map(([key, list]): TileRow => {
    list.sort((a, b) => a.month.localeCompare(b.month));
    const months = [...new Set(list.map((debt) => debt.month))];
    const [first] = list;
    return {
      id: `debt:${key}`, label: roomLabel(first?.buildingName ?? '', first?.roomName) || 'Chưa rõ phòng',
      detail: [first?.customer, `nợ tháng ${months.map(monthWord).join(', ')}`].filter(Boolean).join(', '),
      amount: list.reduce((all, debt) => all + debt.owed, 0),
      buildingId: first?.buildingId ?? undefined, buildingName: first?.buildingName,
      month: months.at(-1), group: (months[0] ?? thisMonth) < lastTwo ? 'lau' : 'gan',
      ...(list.length === 1 && first ? { path: `/invoices/${first.id}` } : {}),
      refs: list.map((debt) => ({ kind: 'invoice' as const, id: debt.id })),
    };
  }).sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0) || byPlace(a, b));
  const value = sum(rows);
  const months = [...byMonth.keys()].sort();
  const recentDebt = [...byMonth].filter(([month]) => month >= lastTwo).reduce((all, [, amount]) => all + amount, 0);
  const collected = new Map<string, TileRow>();
  for (const item of paid) {
    const label = roomLabel(item.buildingName, item.roomName) || 'Chưa rõ phòng';
    const row = collected.get(label) ?? { id: `paid:${label}`, label, amount: 0, buildingId: item.buildingId ?? undefined, buildingName: item.buildingName };
    row.amount = (row.amount ?? 0) + item.amount;
    collected.set(label, row);
  }
  const got = [...collected.values()].sort(byAmount);
  return {
    kind: 'money', value, unit: '',
    note: rows.length ? `${formatCount(rows.length)} phòng, lâu nhất từ tháng ${monthWord(months[0] ?? thisMonth)}` : 'Không còn khách nợ cũ',
    rows, groups: groupBy(rows, (row) => row.amount ?? 0), groupsKind: 'money',
    trend: debtColumns(byMonth, thisMonth), trendKind: 'money',
    today: todayOf('money', sum(got), `thu được từ nợ cũ, ${formatCount(got.length)} phòng`, 'chưa thu được nợ cũ nào', got),
    facts: [
      { label: 'Còn nợ', value: fullMoney(value) },
      { label: 'Phòng còn nợ', value: formatCount(rows.length) },
      { label: `Nợ tháng ${monthNumber(lastTwo)} và ${monthNumber(shiftMonth(thisMonth, -1))}`, value: fullMoney(recentDebt) },
      { label: `Nợ trước tháng ${monthNumber(lastTwo)}`, value: fullMoney(value - recentDebt) },
    ],
  };
}

// ── Lợi nhuận ───────────────────────────────────────────────────────────────

export interface ProfitFact {
  buildingId: string;
  buildingName: string;
  income: number;
  expense: number;
}

export function profitModel(buildings: readonly ProfitFact[], month: string, today: string, shares: readonly LandlordIhomeProfitRow[] = []): TileModel {
  const income = buildings.reduce((all, row) => all + row.income, 0);
  const expense = buildings.reduce((all, row) => all + row.expense, 0);
  const split = ihomeProfitOf(income - expense, shares, { months: [month], buildingIds: buildings.map(row => row.buildingId) });
  const perBuilding = new Map(shares.filter(row => row.period_month.slice(0, 7) === month).map(row => [row.building_id, row]));
  const active = buildings.filter((row) => row.income !== 0 || row.expense !== 0 || perBuilding.has(row.buildingId));
  const rows = active.map((row): TileRow => ({
    id: `profit:${row.buildingId}`, label: row.buildingName, amount: row.income - row.expense, late: row.income < row.expense,
    detail: (perBuilding.has(row.buildingId)
      ? `Công ty được ${shortMoney(row.income - row.expense - perBuilding.get(row.buildingId)!.landlord_share)} · ` : '')
      + `Thu ${shortMoney(row.income)}, chi ${shortMoney(row.expense)}`,
    buildingId: row.buildingId, buildingName: row.buildingName,
  })).sort((a, b) => (a.amount ?? 0) - (b.amount ?? 0) || byPlace(a, b));
  const losing = rows.filter((row) => row.late).length;
  return {
    kind: 'money', value: split.profit, unit: '',
    ...(split.operatedCount ? { landlord: {
      label: 'Phần chủ nhà', value: split.landlordShare, companyLabel: split.provisional ? 'Công ty tạm tính' : 'Phần công ty',
    } } : {}),
    note: active.length ? 'chưa trừ chi phí chung và lương quản lý' : `Tháng ${monthNumber(month)} chưa có thu chi`,
    rows, pair: [{ id: 'thu', label: 'Doanh thu', value: income }, { id: 'chi', label: 'Chi phí', value: expense }],
    idle: month >= today.slice(0, 7) ? 'Tháng chưa hết, số còn đổi theo phiếu thu chi' : 'Số theo phiếu thu chi tới lúc này',
    facts: [
      { label: 'Doanh thu', value: fullMoney(income) },
      { label: 'Chi phí', value: fullMoney(expense) },
      { label: 'Doanh thu trừ chi phí', value: fullMoney(income - expense) },
      ...(split.operatedCount ? [
        { label: 'Phần chủ nhà', value: fullMoney(split.landlordShare) },
        { label: split.provisional ? 'Công ty tạm tính' : 'Phần công ty', value: fullMoney(split.profit) },
      ] : []),
      { label: 'Toà đang lỗ', value: `${formatCount(losing)} trên ${formatCount(active.length)}` },
    ],
  };
}

// ── Chưa ghi điện nước ──────────────────────────────────────────────────────

export interface MeterReadFact {
  id: string;
  type: string;
  buildingId: string;
  buildingName: string;
  roomId: string | null;
}
const METER_WORDS: Record<string, string> = { ELECTRICITY: 'Điện', WATER: 'Nước', GAS: 'Gas' };

export function meterModel(
  meters: readonly MeterReadFact[], readings: readonly { meterId: string; day: string }[], today: string,
): TileModel {
  const read = new Set(readings.map((reading) => reading.meterId));
  const byBuilding = new Map<string, { name: string; all: number; open: MeterReadFact[] }>();
  for (const meter of meters) {
    const entry = byBuilding.get(meter.buildingId) ?? { name: meter.buildingName, all: 0, open: [] };
    entry.all += 1;
    if (!read.has(meter.id)) entry.open.push(meter);
    byBuilding.set(meter.buildingId, entry);
  }
  const open = [...byBuilding].filter(([, entry]) => entry.open.length > 0);
  const rows = open.map(([id, entry]): TileRow => {
    const rooms = new Set(entry.open.map((meter) => meter.roomId).filter(Boolean)).size;
    return {
      id: `meters:${id}`, label: entry.name, buildingId: id, buildingName: entry.name, hint: `${formatCount(entry.open.length)} công tơ`,
      detail: entry.open.length === entry.all ? 'Chưa ghi công tơ nào' : rooms ? `ở ${formatCount(rooms)} phòng` : undefined,
      group: entry.open.some((meter) => meter.type === 'ELECTRICITY') ? 'dien' : 'nuoc',
    };
  }).sort((a, b) => (byBuilding.get(b.buildingId ?? '')?.open.length ?? 0) - (byBuilding.get(a.buildingId ?? '')?.open.length ?? 0) || byPlace(a, b));
  const value = open.reduce((all, [, entry]) => all + entry.open.length, 0);
  const done = meters.length - value;
  const known = new Set(meters.map((meter) => meter.id));
  const writtenOn = (day: string) => new Set(readings.filter((item) => item.day === day && known.has(item.meterId)).map((item) => item.meterId)).size;
  const types = new Map<string, number>();
  for (const [, entry] of open) for (const meter of entry.open) types.set(meter.type, (types.get(meter.type) ?? 0) + 1);
  return {
    kind: 'count', value, unit: 'công tơ',
    note: meters.length === 0 ? 'Chưa có công tơ nào' : value === 0 ? `Đã ghi đủ ${formatCount(meters.length)}` : `đã ghi ${formatCount(done)} trên ${formatCount(meters.length)}`,
    rows, groups: open.map(([id, entry]) => ({ id, label: entry.name, value: entry.open.length }))
      .sort((a, b) => b.value - a.value || compareBuildingNames(a.label, b.label)), groupsKind: 'count',
    done: Object.fromEntries([...byBuilding].filter(([, entry]) => !entry.open.length).map(([id]) => [`meters:${id}`, []])),
    progress: meters.length ? { done, total: meters.length, label: 'công tơ đã ghi' } : undefined,
    today: todayOf('count', writtenOn(today), 'chỉ số vừa ghi', 'chưa ghi chỉ số nào', [], writtenOn(yesterdayOf(today))),
    facts: [
      { label: 'Phải ghi', value: formatCount(meters.length) },
      { label: 'Đã ghi', value: formatCount(done) },
      ...[...types].map(([type, count]): TileFact => ({ label: `${METER_WORDS[type] ?? 'Loại khác'} chưa ghi`, value: formatCount(count) })),
    ],
  };
}

// ── Chưa lập hoá đơn ────────────────────────────────────────────────────────

export interface InvoiceNoteFact {
  roomId: string;
  roomName: string;
  buildingId: string;
  buildingName: string;
  made: boolean;
}

export function uninvoicedModel(rooms: readonly InvoiceNoteFact[], madeToday: number, month: string): TileModel {
  const rows = rooms.filter((room) => !room.made).map((room): TileRow => ({
    id: `room:${room.roomId}`, label: roomLabel(room.buildingName, room.roomName), buildingId: room.buildingId, buildingName: room.buildingName,
    month,
  })).sort(byPlace);
  const done = rooms.length - rows.length;
  return {
    kind: 'count', value: rows.length, unit: 'phòng',
    note: rooms.length === 0 ? 'Chưa có phòng nào phải lập' : rows.length === 0 ? `Đã lập đủ ${formatCount(rooms.length)}`
      : `đã lập ${formatCount(done)} trên ${formatCount(rooms.length)}`,
    rows, done: Object.fromEntries(rooms.filter((room) => room.made).map((room) => [`room:${room.roomId}`, []])),
    groups: groupBy(rows, one), groupsKind: 'count',
    progress: rooms.length ? { done, total: rooms.length, label: 'phòng đã lập' } : undefined,
    today: todayOf('count', madeToday, 'hoá đơn vừa lập', 'chưa lập hoá đơn nào', []),
    facts: [
      { label: 'Phòng phải có hoá đơn', value: formatCount(rooms.length) },
      { label: 'Đã lập', value: formatCount(done) },
      { label: 'Chưa lập', value: formatCount(rows.length) },
    ],
  };
}

// ── Việc quá hạn ────────────────────────────────────────────────────────────

export interface JobFact {
  id: string;
  title: string;
  /** Ngày hẹn theo giờ Việt Nam. */
  dueOn: string;
  overdue: boolean;
  held: boolean;
  assignee: string;
  buildingId: string | null;
  buildingName: string;
}
/** Trễ quá số ngày này thì nhắc. */
const LATE_DAYS = 3;

export function overdueModel(open: readonly JobFact[], due: readonly { id: string; title: string; done: boolean }[], today: string): TileModel {
  const late = open.filter((job) => job.overdue);
  const rows = late.map((job): TileRow => {
    const days = Math.max(0, diffDaysISO(today, job.dueOn) ?? 0);
    return {
      id: `job:${job.id}`, label: job.title, detail: [job.assignee || 'Chưa giao ai', job.buildingName].filter(Boolean).join(', '),
      days: -days, hint: days === 0 ? 'hôm nay' : `trễ ${days} ngày`, late: days > LATE_DAYS,
      buildingId: job.buildingId ?? 'chung', buildingName: job.buildingName || 'Việc chung',
    };
  }).sort((a, b) => (a.days ?? 0) - (b.days ?? 0) || a.label.localeCompare(b.label, 'vi'));
  const people = new Set(late.map((job) => job.assignee).filter(Boolean)).size;
  const finished = due.filter((job) => job.done).length;
  const held = open.filter((job) => job.held).length;
  return {
    kind: 'count', value: rows.length, unit: 'việc',
    note: rows.length === 0 ? 'Không việc nào quá hạn' : people ? `của ${formatCount(people)} người` : 'chưa giao cho ai',
    rows, groups: groupBy(rows, one), groupsKind: 'count',
    today: todayOf('count', due.length, finished ? `việc đến hạn, xong ${formatCount(finished)}` : 'việc đến hạn', 'không có việc đến hạn',
      due.map((job) => ({ id: `due:${job.id}`, label: job.title, hint: job.done ? 'đã xong' : 'chưa xong' }))),
    facts: [
      { label: 'Quá hạn', value: formatCount(rows.length) },
      { label: `Quá hạn hơn ${LATE_DAYS} ngày`, value: formatCount(rows.filter((row) => row.late).length) },
      { label: 'Đang làm, chưa tới hạn', value: formatCount(open.filter((job) => !job.overdue && !job.held).length) },
      ...(held ? [{ label: 'Đang tạm hoãn', value: formatCount(held) }] : []),
    ],
  };
}

// ── Toà mất mạng ────────────────────────────────────────────────────────────

export interface SiteFact {
  buildingId: string;
  buildingName: string;
  state: SiteState;
  /** Lúc cuối cùng còn trả lời: ngày và giờ theo giờ Việt Nam. */
  seenOn: string | null;
  seenAt: string | null;
  incidents: number;
  maintenance: boolean;
}
const SITE_WORDS: Record<SiteState, string> = { on: 'có mạng', weak: 'chập chờn', off: 'mất mạng' };
export const siteWord = (state: SiteState): string => SITE_WORDS[state];

export function networkModel(sites: readonly SiteFact[], today: string): TileModel {
  const order: Record<SiteState, number> = { off: 0, weak: 1, on: 2 };
  const since = (site: SiteFact) => (!site.seenAt || !site.seenOn ? null
    : site.seenOn === today ? site.seenAt : `${site.seenAt} ngày ${formatISODayMonth(site.seenOn)}`);
  const sorted = [...sites].sort((a, b) => compareBuildingNames(a.buildingName, b.buildingName));
  const of = (state: SiteState) => sorted.filter((site) => site.state === state);
  const off = of('off');
  const rows = [...off, ...of('weak')].map((site): TileRow => ({
    id: `site:${site.buildingId}`, label: site.buildingName, hint: siteWord(site.state), late: site.state === 'off',
    detail: [site.maintenance ? 'đang bảo trì' : null, since(site) ? `trả lời lần cuối ${since(site)}` : 'chưa trả lời lần nào'].filter(Boolean).join(', '),
    buildingId: site.buildingId, buildingName: site.buildingName,
  }));
  const incidents = sites.reduce((all, site) => all + site.incidents, 0);
  const [first] = off;
  const from = first && since(first);
  return {
    kind: 'count', value: off.length, unit: 'toà',
    note: sites.length === 0 ? 'Chưa có toà nào nối Trung tâm mạng'
      : first ? off.length === 1 ? `${first.buildingName}${from ? `, từ ${from}` : ''}` : off.slice(0, 3).map((site) => site.buildingName).join(', ')
        : `${formatCount(sites.length)} toà đều có đường mạng`,
    rows, sites: sorted.map((site) => ({ id: site.buildingId, label: site.buildingName, state: site.state })),
    idle: incidents ? `${formatCount(incidents)} sự cố mạng đang mở` : 'Không có sự cố mạng nào đang mở',
    facts: [
      ...(['on', 'weak', 'off'] as const).map((state): TileFact => {
        const word = siteWord(state);
        return { label: word.charAt(0).toLocaleUpperCase('vi') + word.slice(1), value: `${formatCount(of(state).length)} toà` };
      }),
      { label: 'Sự cố đang mở', value: formatCount(incidents) },
    ],
  };
}

// ── Quản lý điểm danh ───────────────────────────────────────────────────────

export interface AttendanceFact {
  id: string;
  name: string;
  state: 'co' | 'chua' | 'nghi';
  /** Giờ ghi ngày công. */
  at: string | null;
  note: string;
}

export function attendanceModel(people: readonly AttendanceFact[]): TileModel {
  const missing = people.filter((person) => person.state === 'chua');
  const present = people.filter((person) => person.state === 'co');
  const away = people.filter((person) => person.state === 'nghi');
  const scheduled = missing.length + present.length;
  const row = (person: AttendanceFact, hint: string): TileRow => ({ id: `person:${person.id}`, label: person.name, detail: person.note || undefined, hint });
  return {
    kind: 'count', value: missing.length, unit: 'người',
    note: scheduled === 0 ? 'Hôm nay không ai có lịch làm' : missing.length === 0 ? 'Mọi người đều đã có ngày công' : `trong ${formatCount(scheduled)} người có lịch làm`,
    rows: missing.map((person) => ({ id: `person:${person.id}`, label: person.name, hint: person.note || 'Chưa điểm danh' })),
    done: Object.fromEntries(present.map((person) => [`person:${person.id}`, []])),
    progress: scheduled ? { done: present.length, total: scheduled, label: 'người đã điểm danh' } : undefined,
    today: todayOf('count', present.length, 'người đã điểm danh', 'chưa ai điểm danh', [
      ...present.map((person) => row(person, person.at ?? 'đã có')), ...away.map((person) => row(person, 'nghỉ')),
    ]),
    facts: [
      { label: 'Có lịch làm', value: `${formatCount(scheduled)} người` },
      { label: 'Đã điểm danh', value: `${formatCount(present.length)} người` },
      { label: 'Nghỉ', value: `${formatCount(away.length)} người` },
    ],
  };
}

// ── Vật tư sắp hết ──────────────────────────────────────────────────────────

export interface MaterialFact {
  id: string;
  name: string;
  unit: string;
  left: number;
  orderAt: number;
}

export function materialModel(items: readonly MaterialFact[]): TileModel {
  const rows = [...items].sort((a, b) => a.left - b.left || a.name.localeCompare(b.name, 'vi')).map((item): TileRow => ({
    id: `material:${item.id}`, label: item.name, detail: `Mức đặt thêm ${formatCount(item.orderAt)}`,
    hint: item.left <= 0 ? 'hết' : `còn ${[formatCount(item.left), item.unit].filter(Boolean).join(' ')}`, late: item.left <= 0,
  }));
  const empty = rows.filter((row) => row.late).length;
  return {
    kind: 'count', value: rows.length, unit: 'loại',
    note: rows.length === 0 ? 'Kho còn đủ mọi loại' : empty ? `${formatCount(empty)} loại đã hết hẳn` : 'chưa loại nào hết hẳn',
    rows, idle: rows.length ? 'Đã xuống tới mức phải đặt thêm' : 'Chưa loại nào xuống tới mức phải đặt thêm',
    facts: [
      { label: 'Sắp hết', value: `${formatCount(rows.length - empty)} loại` },
      { label: 'Đã hết', value: `${formatCount(empty)} loại` },
    ],
  };
}
