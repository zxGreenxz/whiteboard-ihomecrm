/**
 * Phép tính thuần của Bảng chính: nhận dữ liệu các hook đã tải, trả về mô hình một ô.
 * Không gọi mạng, không đọc giờ máy (ngày truyền vào), nên kiểm thử được từng quy tắc.
 *
 * Nguyên tắc: thiếu dữ liệu thì nơi gọi báo đang tải hoặc báo lỗi, KHÔNG đưa vào đây thành 0.
 */
import { compareBuildingNames, compareBuildingThenRoom } from '@/lib/roomSort';
import { addDaysISO, diffDaysISO, formatISODayMonth } from '@/lib/vnDate';
import { formatCount, fullMoney, shiftMonth, shortMoney } from './format';
import type { InvoiceFact, MapBuilding, RoomState, RowRef, TileFact, TileGroup, TileMeter, TileModel, TileRow, TileToday, ValueKind } from './types';

/** Lệch dưới mức này coi như đã đủ cọc (cùng ngưỡng trang Cọc). */
const DEPOSIT_TOLERANCE = 10_000;
/** Cọc giữ phòng quá số ngày này mà chưa có hợp đồng thì nhắc (cùng ngưỡng trang Sale phòng). */
const HOLD_STALE_DAYS = 14;

export const roomLabel = (building: string, room: string | null | undefined): string =>
  [building.trim(), (room ?? '').trim()].filter(Boolean).join(' ');

export function groupBy(rows: readonly TileRow[], valueOf: (row: TileRow) => number): TileGroup[] {
  const map = new Map<string, TileGroup>();
  for (const row of rows) {
    const id = row.buildingId ?? row.buildingName ?? '';
    const group = map.get(id) ?? { id, label: row.buildingName ?? 'Chưa rõ toà', value: 0 };
    group.value += valueOf(row);
    map.set(id, group);
  }
  return [...map.values()].sort((a, b) => b.value - a.value || compareBuildingNames(a.label, b.label));
}

export const byPlace = (a: TileRow, b: TileRow) =>
  compareBuildingThenRoom(a.buildingName ?? '', a.label, b.buildingName ?? '', b.label);

export const sum = (rows: readonly TileRow[]) => rows.reduce((total, row) => total + (row.amount ?? 0), 0);

// ── Hôm nay ─────────────────────────────────────────────────────────────────

export const yesterdayOf = (today: string): string => addDaysISO(today, -1) ?? '';
const sameMonth = (a: string, b: string): boolean => a.slice(0, 7) === b.slice(0, 7);

/** `what` nói con số đếm việc gì; hôm nay chưa có gì thì nói thẳng bằng `none`, không để trơ số 0. */
export function todayOf(
  kind: ValueKind, value: number, what: string, none: string, rows: TileRow[], yesterday?: number,
): TileToday {
  return { kind, value, what: value > 0 ? what : none, rows, ...(yesterday === undefined ? {} : { yesterday }) };
}

// ── Tình trạng phòng ────────────────────────────────────────────────────────

export interface InventoryRoom {
  id: string;
  buildingId: string;
  buildingName: string;
  name: string;
  /** Giá niêm yết, đồng. null là chưa nhập giá. */
  price: number | null;
  status: 'free' | 'soon' | 'rented' | 'pass' | 'locked';
  preparing: boolean;
  availableOn: string | null;
  depositHold: { payerName: string | null; heldDays: number; voucherCount: number; source: 'hold' | 'voucher'; roomOccupied: boolean } | null;
  /** Máy chủ báo phòng đang giữ bằng cọc nhưng không kèm chi tiết. */
  depositHeld: boolean;
  lockedBy: string | null;
  /** Ngày khoá tạm, theo giờ Việt Nam. */
  lockedOn: string | null;
}

export interface HoldFact {
  id: string;
  roomId: string;
  roomName: string;
  buildingId: string;
  buildingName: string;
  customer: string;
  received: number;
  target: number | null;
  holdUntil: string | null;
  /** Ngày bắt đầu giữ, theo giờ Việt Nam. */
  heldOn: string;
}

export interface BoardRoom {
  id: string;
  name: string;
  label: string;
  buildingId: string;
  buildingName: string;
  state: RoomState;
  price: number | null;
  preparing: boolean;
  availableOn: string | null;
  customer: string | null;
  received: number | null;
  missing: number | null;
  heldDays: number | null;
  holdUntil: string | null;
  lockedBy: string | null;
  /** Còn hiện trên sơ đồ (phòng nằm trong kho phòng người xem được thấy). */
  mapped: boolean;
  pass: boolean;
}

/** Mỗi phòng rơi vào đúng MỘT tình trạng, để số trên các ô không đếm trùng nhau. */
export function classifyRooms(rooms: readonly InventoryRoom[], holds: readonly HoldFact[], today: string): BoardRoom[] {
  const holdByRoom = new Map(holds.map((hold) => [hold.roomId, hold]));
  const seen = new Set<string>();
  const fromHold = (hold: HoldFact) => {
    const short = hold.target === null ? 0 : Math.max(0, hold.target - hold.received);
    const enough = hold.received > 0 && short < DEPOSIT_TOLERANCE;
    return {
      state: (enough ? 'cho-ky' : 'cho-coc') as RoomState,
      customer: hold.customer.trim() || null,
      received: hold.received,
      missing: hold.target === null ? null : short,
      heldDays: diffDaysISO(today, hold.heldOn),
      holdUntil: hold.holdUntil,
    };
  };
  const out = rooms.map((room): BoardRoom => {
    seen.add(room.id);
    const base: BoardRoom = {
      id: room.id, name: room.name, label: roomLabel(room.buildingName, room.name),
      buildingId: room.buildingId, buildingName: room.buildingName,
      state: 'dang-o', price: room.price, preparing: room.preparing, availableOn: room.availableOn,
      customer: null, received: null, missing: null, heldDays: null, holdUntil: null,
      lockedBy: room.lockedBy, mapped: true, pass: room.status === 'pass',
    };
    const hold = holdByRoom.get(room.id);
    if (hold) return { ...base, ...fromHold(hold) };
    // Phiếu cọc cũ treo ở phòng đang có khách là việc đối chiếu, không phải khách mới chờ ký (cùng quy tắc trang Sale phòng).
    const leftover = room.depositHold?.source === 'voucher' && room.depositHold.roomOccupied;
    if (room.status === 'rented' && (room.depositHeld || (room.depositHold && !leftover))) {
      const noVoucher = room.depositHold !== null && room.depositHold.voucherCount === 0;
      return {
        ...base,
        state: noVoucher ? 'cho-coc' : 'cho-ky',
        customer: room.depositHold?.payerName ?? null,
        heldDays: room.depositHold?.heldDays ?? null,
      };
    }
    if (room.status === 'locked') {
      return { ...base, state: 'cho-coc', heldDays: room.lockedOn ? diffDaysISO(today, room.lockedOn) : null };
    }
    if (room.status === 'free') return { ...base, state: 'trong' };
    if (room.status === 'soon') return { ...base, state: 'sap-trong' };
    return base;
  });
  // Giữ chỗ của phòng nằm ngoài kho đang thấy vẫn phải đếm, chỉ không vẽ được lên sơ đồ.
  for (const hold of holds) {
    if (seen.has(hold.roomId)) continue;
    out.push({
      id: hold.roomId, name: hold.roomName, label: roomLabel(hold.buildingName, hold.roomName),
      buildingId: hold.buildingId, buildingName: hold.buildingName, price: null, preparing: false,
      availableOn: null, lockedBy: null, mapped: false, pass: false, ...fromHold(hold),
    });
  }
  return out;
}

const STATE_WORDS: Record<RoomState, string> = {
  trong: 'trống',
  'sap-trong': 'sắp trống',
  'cho-coc': 'chờ cọc',
  'cho-ky': 'chờ ký hợp đồng',
  'dang-o': 'đang ở',
};
export const roomStateWord = (state: RoomState): string => STATE_WORDS[state];

function vacantDetail(room: BoardRoom): string {
  const parts = [room.preparing ? 'Đang chuẩn bị' : 'Trống sẵn'];
  parts.push(room.price ? `${shortMoney(room.price)} một tháng` : 'chưa có giá');
  return parts.join(', ');
}

export function buildRoomMap(rooms: readonly BoardRoom[]): MapBuilding[] {
  const map = new Map<string, MapBuilding>();
  for (const room of rooms) {
    if (!room.mapped) continue;
    const building = map.get(room.buildingId) ?? { id: room.buildingId, name: room.buildingName, rooms: [] };
    building.rooms.push({
      id: room.id, name: room.name, label: room.label, state: room.state,
      note: room.state === 'trong' ? vacantDetail(room) : room.customer ?? '',
    });
    map.set(room.buildingId, building);
  }
  const list = [...map.values()].sort((a, b) => compareBuildingNames(a.name, b.name));
  for (const building of list) building.rooms.sort((a, b) => compareBuildingThenRoom('', a.name, '', b.name));
  return list;
}

/** Một lần ký hoặc trả phòng, lấy từ sổ biến động hợp đồng. */
export interface MovementFact {
  key: string;
  contractId: string | null;
  roomId: string | null;
  roomName: string | null;
  buildingId: string | null;
  buildingName: string;
  customer: string;
  date: string | null;
}

const movementRow = (prefix: string, key: string, fact: MovementFact): TileRow => ({
  id: `${prefix}:${key}`, label: roomLabel(fact.buildingName, fact.roomName), detail: fact.customer,
  hint: fact.date ? formatISODayMonth(fact.date) : undefined,
  buildingId: fact.buildingId ?? undefined, buildingName: fact.buildingName,
  path: fact.contractId ? `/contracts/${fact.contractId}` : undefined,
  refs: [
    ...(fact.contractId ? [{ kind: 'contract' as const, id: fact.contractId }] : []),
    ...(fact.roomId ? [{ kind: 'room' as const, id: fact.roomId }] : []),
  ],
});

/** Một phòng xuất hiện hai lần (huỷ rồi ký lại) chỉ là một phòng; giữ lần mới nhất. */
function latestByRoom(facts: readonly MovementFact[]): [string, MovementFact][] {
  const byRoom = new Map<string, MovementFact>();
  for (const fact of facts) {
    const key = fact.roomId ?? fact.key;
    const old = byRoom.get(key);
    if (!old || (fact.date ?? '') > (old.date ?? '')) byRoom.set(key, fact);
  }
  return [...byRoom.entries()];
}

/** `facts` là biến động của THÁNG CHỨA hôm nay, nên ngày đầu tháng chưa biết được hôm qua. */
function movementsToday(facts: readonly MovementFact[], today: string, prefix: string, what: string, none: string): TileToday {
  const on = (day: string) => latestByRoom(facts.filter((fact) => fact.date === day));
  const now = on(today);
  const before = yesterdayOf(today);
  return todayOf(
    'count', now.length, what, none, now.map(([key, fact]) => movementRow(prefix, key, fact)),
    sameMonth(before, today) ? on(before).length : undefined,
  );
}

/** `left`: khách trả phòng trong tháng này; null khi người xem không có quyền xem hợp đồng. */
export function vacantModel(rooms: readonly BoardRoom[], left: readonly MovementFact[] | null, today: string): TileModel {
  const mapped = rooms.filter((room) => room.mapped);
  const count = (state: RoomState) => mapped.filter((room) => room.state === state).length;
  const vacant = mapped.filter((room) => room.state === 'trong');
  const soon = mapped.filter((room) => room.state === 'sap-trong');
  const passing = mapped.filter((room) => room.pass).length;
  const total = mapped.length;
  const rows = vacant.map((room): TileRow => ({
    id: `room:${room.id}`, label: room.label, detail: vacantDetail(room),
    amount: room.price ?? undefined, buildingId: room.buildingId, buildingName: room.buildingName,
    group: room.preparing ? 'chuan-bi' : 'o-ngay', refs: [{ kind: 'room', id: room.id }],
  })).sort(byPlace);
  const soonRows = [...soon].sort((a, b) => (a.availableOn ?? '9').localeCompare(b.availableOn ?? '9')).map((room): TileRow => {
    const days = room.availableOn ? diffDaysISO(room.availableOn, today) : null;
    return {
      id: `room:${room.id}`, label: room.label, detail: room.availableOn ? `Trống từ ${formatISODayMonth(room.availableOn)}` : 'Chưa rõ ngày trống',
      amount: room.price ?? undefined, hint: days === null ? undefined : days > 0 ? `còn ${formatCount(days)} ngày` : 'đã tới ngày',
      buildingId: room.buildingId, buildingName: room.buildingName, group: 'sap-trong', refs: [{ kind: 'room', id: room.id }],
    };
  });
  const filled = total - vacant.length;
  const preparing = vacant.filter((room) => room.preparing).length;
  const facts: TileFact[] = [
    { label: 'Tổng số phòng', value: formatCount(total) },
    { label: 'Chờ cọc', value: formatCount(count('cho-coc')) },
    { label: 'Chờ ký hợp đồng', value: formatCount(count('cho-ky')) },
    { label: 'Khách nhờ sang phòng', value: formatCount(passing) },
    { label: 'Tỷ lệ không trống', value: total ? `${((filled / total) * 100).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%` : 'Chưa có phòng' },
  ];
  const nearest = soon.map((room) => room.availableOn).filter((day): day is string => !!day).sort()[0];
  const note = soon.length
    ? `${formatCount(soon.length)} phòng sắp trống${nearest ? `, từ ${formatISODayMonth(nearest)}` : ''}`
    : `trên ${formatCount(total)} phòng`;
  return {
    kind: 'count', value: vacant.length, unit: 'phòng', note, rows, preparing, soon: soonRows,
    groups: groupBy(rows, () => 1), groupsKind: 'count', map: buildRoomMap(rooms),
    progress: total ? { done: filled, total, label: 'phòng không trống' } : undefined,
    today: left ? movementsToday(left, today, 'left', 'phòng khách trả', 'chưa có khách trả phòng') : undefined,
    facts,
  };
}

/** Đúng định nghĩa «Doanh thu bỏ lỡ» của báo cáo lấp đầy: tổng giá niêm yết của phòng đang trống. */
export function lostRentModel(rooms: readonly BoardRoom[]): TileModel {
  const vacant = rooms.filter((room) => room.mapped && room.state === 'trong');
  const priced = vacant.filter((room) => room.price !== null && room.price > 0);
  const missing = vacant.length - priced.length;
  const rows = vacant.map((room): TileRow => ({
    id: `room:${room.id}`, label: room.label, detail: room.price ? undefined : 'Chưa có giá niêm yết',
    amount: room.price ?? undefined, buildingId: room.buildingId, buildingName: room.buildingName,
    refs: [{ kind: 'room', id: room.id }],
  })).sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0) || byPlace(a, b));
  const value = sum(rows);
  const groups = groupBy(rows, (row) => row.amount ?? 0).filter((group) => group.value > 0);
  const base = `vì ${formatCount(vacant.length)} phòng đang trống`;
  return {
    kind: 'money', value, unit: '',
    note: vacant.length === 0 ? 'Không có phòng nào trống'
      : missing ? `${base}, ${formatCount(missing)} phòng chưa có giá` : base,
    rows, groups, groupsKind: 'money',
    today: todayOf('money', value / 30, 'mất vì phòng trống', 'không mất đồng nào', []),
    facts: [
      { label: 'Mỗi tháng', value: fullMoney(value) },
      { label: 'Phòng trống có giá', value: formatCount(priced.length) },
      { label: 'Phòng trống chưa có giá', value: formatCount(missing) },
      { label: 'Trung bình một phòng', value: priced.length ? fullMoney(value / priced.length) : 'Chưa có' },
    ],
  };
}

/** Phòng mới vào nhóm chờ trong hôm nay. Phòng đã ra khỏi nhóm thì không còn ở đây, nên không nói về hôm qua. */
function heldToday(waiting: readonly BoardRoom[], rows: readonly TileRow[], prefix: string, what: string, none: string): TileToday {
  const fresh = new Set(waiting.filter((room) => room.heldDays === 0).map((room) => `${prefix}:${room.id}`));
  const list = rows.filter((row) => fresh.has(row.id));
  return todayOf('count', list.length, what, none, list);
}

export function waitingDepositModel(
  rooms: readonly BoardRoom[],
  short: { contracts: number; amount: number } | null,
): TileModel {
  const waiting = rooms.filter((room) => room.state === 'cho-coc');
  const rows = waiting.map((room): TileRow => {
    const detail = room.lockedBy !== null
      ? `Khoá tạm, ${room.lockedBy}`
      : [room.customer, room.received ? `đã nhận ${shortMoney(room.received)}` : 'chưa nhận tiền'].filter(Boolean).join(', ');
    return {
      id: `hold:${room.id}`, label: room.label, detail, amount: room.missing ?? undefined,
      late: !!room.holdUntil && (room.heldDays ?? 0) > HOLD_STALE_DAYS,
      hint: room.holdUntil ? `hạn ${formatISODayMonth(room.holdUntil)}` : undefined,
      buildingId: room.buildingId, buildingName: room.buildingName, group: room.lockedBy !== null ? 'khoa-tam' : 'giu-cho',
      refs: [{ kind: 'room', id: room.id }],
    };
  }).sort(byPlace);
  const locked = waiting.filter((room) => room.lockedBy !== null).length;
  const facts: TileFact[] = [
    { label: 'Phòng đang khoá tạm', value: formatCount(locked) },
  ];
  if (short) {
    facts.push(
      { label: 'Hợp đồng còn thiếu cọc', value: formatCount(short.contracts) },
      { label: 'Tiền cọc còn thiếu', value: fullMoney(short.amount) },
    );
  }
  return {
    kind: 'count', value: rows.length, unit: 'phòng',
    note: rows.length ? 'đã giữ cho khách, chưa đủ cọc' : 'Không có phòng nào chờ khách cọc',
    rows, groups: groupBy(rows, () => 1), groupsKind: 'count',
    side: short && short.contracts > 0
      ? { kind: 'count', value: short.contracts, label: `hợp đồng thiếu cọc, ${shortMoney(short.amount)}` } : undefined,
    today: heldToday(waiting, rows, 'hold', 'phòng vừa giữ chỗ', 'chưa có phòng nào mới giữ'),
    facts,
  };
}

export function waitingContractModel(rooms: readonly BoardRoom[], today: string): TileModel {
  const waiting = rooms.filter((room) => room.state === 'cho-ky');
  const rows = waiting.map((room): TileRow => {
    const overdue = room.holdUntil ? (diffDaysISO(room.holdUntil, today) ?? 0) < 0 : false;
    const stale = (room.heldDays ?? 0) > HOLD_STALE_DAYS;
    return {
      id: `sign:${room.id}`, label: room.label,
      detail: [room.customer, room.received ? `cọc ${shortMoney(room.received)}` : null].filter(Boolean).join(', ') || 'Đã nhận cọc',
      hint: room.holdUntil ? `hạn ${formatISODayMonth(room.holdUntil)}`
        : room.heldDays !== null ? (room.heldDays > 0 ? `giữ ${formatCount(room.heldDays)} ngày` : 'giữ từ hôm nay') : undefined,
      late: overdue || stale, buildingId: room.buildingId, buildingName: room.buildingName,
      refs: [{ kind: 'room', id: room.id }],
    };
  }).sort((a, b) => Number(!!b.late) - Number(!!a.late) || byPlace(a, b));
  const late = rows.filter((row) => row.late).length;
  const unknown = waiting.filter((room) => room.received === null).length;
  return {
    kind: 'count', value: rows.length, unit: 'phòng',
    note: rows.length === 0 ? 'Không có phòng nào chờ ký'
      : late ? `${formatCount(late)} phòng để quá lâu` : 'đã nhận cọc, chưa có hợp đồng',
    rows, groups: groupBy(rows, () => 1), groupsKind: 'count', overdue: late,
    today: heldToday(waiting, rows, 'sign', 'phòng vừa nhận cọc', 'chưa nhận cọc phòng nào'),
    facts: [
      { label: `Quá hạn hoặc giữ hơn ${HOLD_STALE_DAYS} ngày`, value: formatCount(late) },
      { label: 'Tiền cọc đang giữ', value: fullMoney(waiting.reduce((total, room) => total + (room.received ?? 0), 0)) },
      ...(unknown ? [{ label: 'Phòng chưa rõ số tiền cọc', value: formatCount(unknown) }] : []),
    ],
  };
}

// ── Hợp đồng ────────────────────────────────────────────────────────────────

export function rentedModel(
  signed: readonly MovementFact[],
  renewals: number,
  history: readonly { month: string; rooms: number }[],
  month: string,
  today: string,
): TileModel {
  const rows = latestByRoom(signed)
    .sort(([, a], [, b]) => (b.date ?? '').localeCompare(a.date ?? '') || compareBuildingThenRoom(a.buildingName, a.roomName ?? '', b.buildingName, b.roomName ?? ''))
    .map(([key, fact]) => movementRow('signed', key, fact));
  const past = new Map(history.map((point) => [point.month, point.rooms]));
  const trend = Array.from({ length: 6 }, (_, index) => {
    const key = shiftMonth(month, index - 5);
    // Tháng đang xem lấy đúng con số của ô, không lấy từ truy vấn lịch sử, để hai chỗ không lệch.
    return { month: key, label: `T${Number(key.slice(5))}`, value: key === month ? rows.length : past.get(key) ?? 0 };
  });
  const previous = trend[4]?.value ?? 0;
  const gap = rows.length - previous;
  return {
    kind: 'count', value: rows.length, unit: 'phòng',
    note: gap === 0 ? 'bằng tháng trước'
      : `${gap > 0 ? 'hơn' : 'ít hơn'} tháng trước ${formatCount(Math.abs(gap))} phòng`,
    rows, groups: groupBy(rows, () => 1), groupsKind: 'count', trend,
    today: sameMonth(month, today)
      ? movementsToday(signed, today, 'signed', 'phòng vừa ký hợp đồng', 'chưa ký phòng nào') : undefined,
    side: { kind: 'count', value: renewals, label: 'hợp đồng gia hạn' },
    facts: [
      { label: 'Hợp đồng ký mới', value: formatCount(signed.length) },
      { label: 'Hợp đồng gia hạn', value: formatCount(renewals) },
      { label: 'Tháng trước', value: `${formatCount(previous)} phòng` },
      { label: 'Trung bình 6 tháng', value: `${(trend.reduce((total, point) => total + point.value, 0) / 6).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} phòng` },
    ],
  };
}

export interface ExpiringFact {
  id: string;
  roomId: string | null;
  roomName: string | null;
  buildingId: string | null;
  buildingName: string;
  customer: string;
  endDate: string | null;
}

export function expiringModel(
  expired: { rows: readonly ExpiringFact[]; count: number },
  expiring: { rows: readonly ExpiringFact[]; count: number },
  today: string,
): TileModel {
  const toRow = (fact: ExpiringFact, late: boolean): TileRow => {
    const days = fact.endDate ? diffDaysISO(fact.endDate, today) ?? undefined : undefined;
    return {
      id: `end:${fact.id}`, label: roomLabel(fact.buildingName, fact.roomName), detail: fact.customer, days, late,
      hint: days === undefined ? undefined : days < 0 ? `quá ${formatCount(-days)} ngày` : days === 0 ? 'hôm nay' : `còn ${formatCount(days)} ngày`,
      buildingId: fact.buildingId ?? undefined, buildingName: fact.buildingName, path: `/contracts/${fact.id}`,
      refs: [{ kind: 'contract', id: fact.id }, ...(fact.roomId ? [{ kind: 'room' as const, id: fact.roomId }] : [])],
    };
  };
  const rows = [
    ...expired.rows.map((fact) => toRow(fact, true)),
    ...expiring.rows.map((fact) => toRow(fact, false)),
  ].sort((a, b) => (a.days ?? 0) - (b.days ?? 0) || byPlace(a, b));
  const due = rows.filter((row) => row.days === 0);
  const value = expired.count + expiring.count;
  // Danh sách bị cắt thì bỏ mọi số phải đếm từ từng dòng: phần thiếu là hợp đồng lập lâu nhất.
  const partial = rows.length < value;
  const note = value === 0 ? 'Không có hợp đồng nào đến hạn'
    : [expired.count ? `${formatCount(expired.count)} đã quá hạn` : null,
      expiring.count ? `${formatCount(expiring.count)} hết hạn trong 30 ngày` : null].filter(Boolean).join(', ');
  return {
    kind: 'count', value, unit: 'hợp đồng', note, rows, rowsTotal: value, overdue: expired.count,
    groups: partial ? undefined : groupBy(rows, () => 1), groupsKind: 'count',
    today: partial ? undefined : todayOf('count', due.length, 'hợp đồng đến hạn', 'không có hợp đồng đến hạn', due),
    facts: [
      ...(partial ? [] : [{
        label: 'Quá hạn lâu nhất', value: rows[0]?.days !== undefined && rows[0].days < 0 ? `${formatCount(-rows[0].days)} ngày` : 'Không có',
      }]),
    ],
  };
}

export interface ForfeitFact {
  id: string;
  roomName: string | null;
  buildingId: string;
  buildingName: string;
  customer: string;
  date: string;
  kept: number;
  contractId?: string;
  voucherId?: string;
}

/** `facts` gồm tháng đang xem và tháng trước, nên hôm qua luôn biết được. */
export function forfeitModel(facts: readonly ForfeitFact[], month: string, today: string): TileModel {
  const inMonth = facts.filter((fact) => fact.date.slice(0, 7) === month);
  const rows = [...inMonth].sort((a, b) => b.date.localeCompare(a.date)).map((fact): TileRow => ({
    id: `forfeit:${fact.id}`, label: roomLabel(fact.buildingName, fact.roomName), detail: fact.customer,
    amount: fact.kept, hint: formatISODayMonth(fact.date), buildingId: fact.buildingId, buildingName: fact.buildingName,
    path: fact.contractId ? `/contracts/${fact.contractId}`
      : fact.voucherId ? `/income-expense/voucher/${fact.voucherId}` : undefined,
    refs: [
      ...(fact.contractId ? [{ kind: 'contract' as const, id: fact.contractId }] : []),
      ...(fact.voucherId ? [{ kind: 'voucher' as const, id: fact.voucherId }] : []),
    ],
  }));
  const kept = sum(rows);
  const now = new Set(inMonth.filter((fact) => fact.date === today).map((fact) => `forfeit:${fact.id}`));
  const previousMonth = shiftMonth(month, -1);
  const previous = facts.filter((fact) => fact.date.slice(0, 7) === previousMonth).length;
  return {
    kind: 'count', value: rows.length, unit: 'phòng',
    note: rows.length === 0 ? 'Chưa có phòng nào bỏ cọc'
      : previous ? `tháng trước ${formatCount(previous)} phòng` : 'tháng trước không có',
    rows, groups: groupBy(rows, () => 1), groupsKind: 'count',
    side: rows.length ? { kind: 'money', value: kept, label: 'tiền cọc giữ lại' } : undefined,
    today: sameMonth(month, today) ? todayOf(
      'count', now.size, 'phòng khách bỏ cọc', 'chưa có ai bỏ cọc', rows.filter((row) => now.has(row.id)),
      facts.filter((fact) => fact.date === yesterdayOf(today)).length,
    ) : undefined,
    facts: [
      { label: 'Tiền cọc giữ lại', value: fullMoney(kept) },
      { label: 'Tháng trước', value: `${formatCount(previous)} phòng` },
    ],
  };
}

// ── Tiền ────────────────────────────────────────────────────────────────────

/** Ba ô tiền chỉ nhìn khoản của tháng đang xem, nên câu «hôm nay» phải nói rõ là tiền của tháng nào. */
const monthWord = (month: string): string => `tháng ${Number(month.slice(5))}`;

export type { InvoiceFact } from './types';

export const roomCount = (items: readonly InvoiceFact[]) =>
  new Set(items.map((invoice) => invoice.roomId).filter(Boolean)).size;

/** Chỉ đếm phòng một lần, nhưng khách, tiền và đường dẫn luôn theo từng hoá đơn. */
function collectedOn(invoices: readonly InvoiceFact[], day: string) {
  const rows: TileRow[] = [];
  const paid: InvoiceFact[] = [];
  let offset = 0;
  for (const invoice of invoices) {
    let amount = 0;
    for (const payment of invoice.payments) {
      if (payment.date !== day) continue;
      if (payment.method === 'CT') offset += payment.amount;
      else if (['TM', 'TT', 'TK'].includes(payment.method)) amount += payment.amount;
    }
    if (amount <= 0) continue;
    paid.push(invoice);
    rows.push({
      id: `paid:${invoice.id}`, label: roomLabel(invoice.buildingName, invoice.roomName),
      detail: [invoice.customer, invoice.invoiceNumber].filter(Boolean).join(' · '), amount,
      buildingId: invoice.buildingId, buildingName: invoice.buildingName, path: `/invoices/${invoice.id}`,
    });
  }
  rows.sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0) || byPlace(a, b));
  return { rows, count: roomCount(paid), offset };
}

export function unpaidModel(invoices: readonly InvoiceFact[], month: string, today: string): TileModel {
  const open = invoices.filter((invoice) => invoice.status !== 'paid' && invoice.remaining > 0);
  const rooms = new Map<string, InvoiceFact[]>();
  const done: Record<string, RowRef[]> = {};
  for (const invoice of invoices) {
    if (!invoice.roomId) continue;
    const key = `unpaid:${invoice.roomId}`;
    if (invoice.status === 'paid') (done[key] ??= []).push({ kind: 'invoice', id: invoice.id });
  }
  // Ô tổng và biểu đồ theo phòng. Không gán số gộp nhiều hoá đơn cho một người.
  for (const invoice of open) {
    if (!invoice.roomId) continue;
    const key = `unpaid:${invoice.roomId}`;
    delete done[key];
    const list = rooms.get(key) ?? [];
    list.push(invoice);
    rooms.set(key, list);
  }
  const rows: TileRow[] = [];
  for (const [key, list] of rooms) {
    const first = list[0];
    if (!first) continue;
    rows.push({
      id: key, label: roomLabel(first.buildingName, first.roomName),
      detail: list.length === 1 ? first.customer : `${list.length} hoá đơn còn nợ`,
      amount: list.reduce((total, invoice) => total + invoice.remaining, 0),
      buildingId: first.buildingId, buildingName: first.buildingName,
      path: list.length === 1 ? `/invoices/${first.id}` : undefined,
      group: list.some((invoice) => invoice.status === 'partial') ? 'dong-thieu' : 'chua-dong',
      refs: list.map(({ id }) => ({ kind: 'invoice', id })),
    });
  }
  rows.sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0) || byPlace(a, b));
  const remaining = open.reduce((total, invoice) => total + invoice.remaining, 0);
  const total = roomCount(invoices);
  const collected = collectedOn(invoices, today);
  const received = sum(collected.rows);
  return {
    kind: 'count', value: rows.length, unit: 'phòng',
    note: !invoices.length ? 'Tháng này chưa có hoá đơn'
      : !open.length ? 'Không còn dư nợ' : `${open.length} hoá đơn · ${shortMoney(remaining)}`,
    rows, done, groups: groupBy(rows, () => 1), groupsKind: 'count',
    unpaid: { month, invoices: open },
    progress: total ? { done: total - rows.length, total, label: 'phòng hết nợ' } : undefined,
    side: open.length ? { kind: 'money', value: remaining, label: 'còn phải thu' } : undefined,
    today: todayOf(
      'count', collected.count, `phòng đóng tiền ${monthWord(month)}, được ${shortMoney(received)}`,
      received > 0 ? `phòng xác định được · thực thu ${shortMoney(received)}` : `chưa ai đóng tiền ${monthWord(month)}`,
      collected.rows, collectedOn(invoices, yesterdayOf(today)).count,
    ),
    facts: [
      { label: 'Phòng có hoá đơn', value: formatCount(total) },
      { label: 'Phòng hết nợ', value: formatCount(total - rows.length) },
      { label: 'Phòng còn nợ', value: formatCount(rows.length) },
      { label: 'Hoá đơn còn nợ', value: formatCount(open.length) },
      { label: 'Còn phải thu', value: fullMoney(remaining) },
      { label: 'Khách đóng hôm nay', value: fullMoney(received) },
      { label: 'Cấn trừ hôm nay', value: fullMoney(collected.offset) },
    ],
  };
}

export interface VoucherFact {
  id: string;
  code: string;
  name: string;
  amount: number;
  buildingId: string | null;
  buildingName: string;
  creator: string | null;
  date: string;
  /** Ngày lập phiếu theo giờ Việt Nam, khác ngày ghi trên phiếu. */
  createdOn: string;
}

export function unpaidVoucherModel(
  vouchers: readonly VoucherFact[],
  totals: { count: number; amount: number },
  today: string,
): TileModel {
  const rows = vouchers.map((voucher): TileRow => {
    const age = diffDaysISO(today, voucher.date);
    return {
      id: `voucher:${voucher.id}`, label: voucher.name.trim() || voucher.code,
      detail: [voucher.buildingName, voucher.creator].filter(Boolean).join(', '), amount: voucher.amount,
      hint: age !== null && age > 0 ? `${formatCount(age)} ngày` : 'hôm nay', late: (age ?? 0) > 7,
      buildingId: voucher.buildingId ?? undefined, buildingName: voucher.buildingName,
      path: `/income-expense/voucher/${voucher.id}`, code: voucher.code || undefined, refs: [{ kind: 'voucher', id: voucher.id }],
    };
  });
  // Chỉ tải các phiếu có ngày mới nhất. Phiếu để lâu, hay lập hôm nay mà ghi ngày cũ, là phần bị cắt: đếm ở đây sẽ thiếu.
  const partial = rows.length < totals.count;
  const madeToday = new Set(vouchers.filter((voucher) => voucher.createdOn === today).map((voucher) => `voucher:${voucher.id}`));
  return {
    kind: 'count', value: totals.count, unit: 'phiếu',
    note: totals.count === 0 ? 'Không còn phiếu nào chưa chi' : `tổng ${shortMoney(totals.amount)}`,
    rows, rowsTotal: totals.count, groups: partial ? undefined : groupBy(rows, (row) => row.amount ?? 0), groupsKind: 'money',
    side: totals.count ? { kind: 'money', value: totals.amount, label: 'chưa chi' } : undefined,
    today: partial ? undefined
      : todayOf('count', madeToday.size, 'phiếu vừa lập', 'chưa có phiếu mới', rows.filter((row) => madeToday.has(row.id))),
    facts: [
      { label: 'Tiền chưa chi', value: fullMoney(totals.amount) },
      ...(partial ? [] : [{ label: 'Để hơn 7 ngày', value: formatCount(rows.filter((row) => row.late).length) }]),
    ],
  };
}

export interface FeeSlot {
  buildingId: string;
  buildingName: string;
  /** Khoá hạng mục («internet», «rac»…) và tên để đọc. */
  category: string;
  categoryLabel: string;
  paid: number;
  draft: number;
  expected: number | null;
  notApplicable: boolean;
  voucherIds: readonly string[];
  /** Điện, nước: số dự kiến đứng trước phiếu nháp, đúng như bảng Tổng quan của trang Thanh toán. */
  preferExpected?: boolean;
  /** Các phiếu đã duyệt chi của khoản này. */
  payments: readonly { voucherId: string; date: string; amount: number }[];
}

export interface MaintenanceFact {
  id: string;
  buildingId: string;
  buildingName: string;
  amount: number;
  pending: boolean;
  /** Ngày trên phiếu. */
  date: string | null;
}

const dueOf = (slot: FeeSlot): number => {
  if (slot.preferExpected && slot.expected !== null) return slot.expected;
  return slot.draft > 0 ? slot.draft : slot.expected ?? 0;
};
const isPaid = (slot: FeeSlot): boolean => slot.paid > 0;
const voucherRefs = (ids: readonly string[]): RowRef[] => ids.map((id) => ({ kind: 'voucher', id }));
/** Ô phí chưa trả, chưa có phiếu nháp và cũng chưa nhập số dự kiến: biết là thiếu nhưng chưa biết bao nhiêu. */
const isUnknown = (slot: FeeSlot): boolean => !isPaid(slot) && slot.draft <= 0 && slot.expected === null;

/** Tiền đã chi trong ngày: mỗi khoản một dòng. */
function paidOn(slots: readonly FeeSlot[], day: string, prefix: string, labelOf: (slot: FeeSlot) => string): TileRow[] {
  return slots.flatMap((slot): TileRow[] => {
    const paid = slot.payments.filter((payment) => payment.date === day);
    if (!paid.length) return [];
    return [{
      id: `${prefix}:${slot.buildingId}:${slot.category}`, label: labelOf(slot),
      amount: paid.reduce((total, payment) => total + payment.amount, 0),
      buildingId: slot.buildingId, buildingName: slot.buildingName,
      path: paid.length === 1 && paid[0] ? `/income-expense/voucher/${paid[0].voucherId}` : undefined,
    }];
  });
}

const feeName = (slot: FeeSlot): string => `${slot.buildingName}, ${slot.categoryLabel.toLocaleLowerCase('vi')}`;

/** Cùng quy tắc với bảng Tổng quan của trang Thanh toán, trừ tiền nhà vì tiền nhà có ô riêng. */
export function unpaidFeeModel(
  slots: readonly FeeSlot[], maintenance: readonly MaintenanceFact[], month: string, today: string,
): TileModel {
  const active = slots.filter((slot) => !slot.notApplicable);
  const due = active.filter((slot) => !isPaid(slot));
  const pendingWork = maintenance.filter((line) => line.pending);
  const rows: TileRow[] = [
    ...due.map((slot): TileRow => ({
      id: `fee:${slot.buildingId}:${slot.category}`, label: feeName(slot),
      detail: slot.draft > 0 ? 'Đã có phiếu, chưa chi' : slot.expected === null ? 'Chưa nhập số tiền dự kiến' : undefined,
      amount: isUnknown(slot) ? undefined : dueOf(slot), buildingId: slot.buildingId, buildingName: slot.buildingName,
      refs: voucherRefs(slot.voucherIds),
    })),
    ...pendingWork.map((line): TileRow => ({
      id: `work:${line.id}`, label: `${line.buildingName}, bảo trì`, detail: 'Phiếu chưa chi', amount: line.amount,
      buildingId: line.buildingId, buildingName: line.buildingName, refs: voucherRefs([line.id]),
    })),
  ].sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0) || byPlace(a, b));
  const meters = new Map<string, TileMeter>();
  for (const slot of active) {
    const meter = meters.get(slot.category) ?? { id: slot.category, label: slot.categoryLabel, done: 0, total: 0, due: 0 };
    meter.total += 1;
    if (isPaid(slot)) meter.done += 1; else meter.due += dueOf(slot);
    meters.set(slot.category, meter);
  }
  if (maintenance.length) {
    meters.set('bao_tri', {
      id: 'bao_tri', label: 'Bảo trì', done: maintenance.length - pendingWork.length, total: maintenance.length,
      due: pendingWork.reduce((total, line) => total + line.amount, 0),
    });
  }
  const value = sum(rows);
  const unknown = due.filter(isUnknown).length;
  const slotTotal = active.length + maintenance.length;
  const open = rows.length;
  const spentOn = (day: string): TileRow[] => [
    ...paidOn(active, day, 'spent', feeName),
    ...maintenance.filter((line) => !line.pending && line.date === day).map((line): TileRow => ({
      id: `spent:${line.id}`, label: `${line.buildingName}, bảo trì`, amount: line.amount,
      buildingId: line.buildingId, buildingName: line.buildingName, path: `/income-expense/voucher/${line.id}`,
    })),
  ].sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0) || byPlace(a, b));
  const spent = spentOn(today);
  return {
    kind: 'money', value, unit: '',
    note: open === 0 ? 'Đã trả hết chi phí tháng này'
      : `${formatCount(open)} khoản${unknown ? `, ${formatCount(unknown)} chưa có số tiền` : ''}`,
    rows,
    done: Object.fromEntries([
      ...active.filter(isPaid).map((slot) => [`fee:${slot.buildingId}:${slot.category}`, voucherRefs(slot.voucherIds)]),
      ...maintenance.filter((line) => !line.pending).map((line) => [`work:${line.id}`, voucherRefs([line.id])]),
    ]),
    meters: [...meters.values()], groups: groupBy(rows, (row) => row.amount ?? 0).filter((group) => group.value > 0), groupsKind: 'money',
    progress: slotTotal ? { done: slotTotal - open, total: slotTotal, label: 'khoản đã trả' } : undefined,
    today: todayOf('money', sum(spent), `đã trả ${formatCount(spent.length)} khoản ${monthWord(month)}`, `chưa trả khoản nào ${monthWord(month)}`, spent, sum(spentOn(yesterdayOf(today)))),
    facts: [
      { label: 'Còn phải trả', value: fullMoney(value) },
      { label: 'Số khoản chưa trả', value: `${formatCount(open)} trên ${formatCount(slotTotal)}` },
      { label: 'Đã có phiếu, chưa chi', value: formatCount(due.filter((slot) => slot.draft > 0).length + pendingWork.length) },
    ],
  };
}

export function landlordModel(slots: readonly FeeSlot[], month: string, today: string): TileModel {
  const active = slots.filter((slot) => !slot.notApplicable);
  const due = active.filter((slot) => !isPaid(slot));
  const unknown = due.filter(isUnknown).length;
  const rows = due.map((slot): TileRow => ({
    id: `rent:${slot.buildingId}`, label: slot.buildingName,
    detail: slot.draft > 0 ? 'Đã có phiếu, chưa chi' : slot.expected === null ? 'Chưa nhập số tiền' : undefined,
    amount: isUnknown(slot) ? undefined : dueOf(slot), buildingId: slot.buildingId, buildingName: slot.buildingName,
    refs: voucherRefs(slot.voucherIds),
  })).sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0) || byPlace(a, b));
  const value = sum(rows);
  const paid = active.filter(isPaid);
  const spentOn = (day: string) => paidOn(active, day, 'spent', (slot) => slot.buildingName);
  const spent = spentOn(today);
  return {
    kind: 'money', value, unit: '',
    note: active.length === 0 ? 'Chưa có toà nào phải trả tiền nhà'
      : rows.length === 0 ? 'Đã trả đủ các toà'
        : `${formatCount(rows.length)} toà${unknown ? `, ${formatCount(unknown)} chưa có số tiền` : ''}`,
    rows, done: Object.fromEntries(paid.map((slot) => [`rent:${slot.buildingId}`, voucherRefs(slot.voucherIds)])),
    groups: groupBy(rows, (row) => row.amount ?? 0).filter((group) => group.value > 0), groupsKind: 'money',
    progress: active.length ? { done: paid.length, total: active.length, label: 'toà đã trả' } : undefined,
    blocks: [...active].sort((a, b) => Number(isPaid(b)) - Number(isPaid(a)) || compareBuildingNames(a.buildingName, b.buildingName))
      .map((slot) => ({ id: slot.buildingId, label: slot.buildingName, done: isPaid(slot) })),
    today: todayOf('money', sum(spent), `đã trả ${formatCount(spent.length)} toà ${monthWord(month)}`, `chưa trả toà nào ${monthWord(month)}`, spent, sum(spentOn(yesterdayOf(today)))),
    facts: [
      { label: 'Còn phải trả', value: fullMoney(value) },
      { label: 'Đã trả', value: fullMoney(paid.reduce((total, slot) => total + slot.paid, 0)) },
      { label: 'Đã có phiếu, chưa chi', value: formatCount(due.filter((slot) => slot.draft > 0).length) },
    ],
  };
}

