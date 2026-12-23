/**
 * So hai lần đọc của cùng một ô và viết ra câu người đọc hiểu ngay: phòng nào, chuyện gì.
 * Thuần tuý: giờ truyền vào, không gọi mạng. Tên người làm được tra riêng rồi gắn sau.
 */
import { formatValue, shortMoney } from './format';
import type { RoomState, RowRef, TileId, TileModel, ValueKind } from './types';

interface RowMark {
  label: string;
  amount?: number;
  refs?: RowRef[];
  path?: string;
}

/** Mốc của một lần đọc, đủ để so với lần sau. */
export interface TileMark {
  at: number;
  value: number;
  /** Danh sách chỉ là phần đầu: dòng vào ra ở mép danh sách không phải thay đổi thật. */
  partial: boolean;
  rows: Record<string, RowMark>;
}

export interface TileChange {
  key: string;
  tileId: TileId;
  at: number;
  /** Lần đọc trước, để tra ai đã làm trong khoảng này. */
  since: number;
  kind: ValueKind;
  unit: string;
  from: number;
  to: number;
  text: string;
  refs: RowRef[];
  path?: string;
  actor?: string;
  /** Do chính người đang xem làm: vẫn báo, nhưng không cần giữ tới khi bấm xem. */
  mine?: boolean;
  seen: boolean;
}

export function markOf(model: TileModel, at: number): TileMark {
  const rows: Record<string, RowMark> = {};
  for (const row of model.rows) {
    rows[row.id] = {
      label: row.label,
      ...(row.amount === undefined ? {} : { amount: row.amount }),
      ...(row.refs?.length ? { refs: row.refs } : {}),
      ...(row.path ? { path: row.path } : {}),
    };
  }
  return { at, value: model.value, partial: (model.rowsTotal ?? model.rows.length) > model.rows.length, rows };
}

interface NamedRow extends RowMark {
  id: string;
}
interface MovedRow extends NamedRow {
  delta: number;
}
interface Diff {
  added: NamedRow[];
  removed: NamedRow[];
  moved: MovedRow[];
  gap: number;
}

const NAMED = 2;

function names(rows: readonly { label: string }[], other: string): string {
  const shown = rows.slice(0, NAMED).map((row) => row.label).join(', ');
  const rest = rows.length - NAMED;
  return rest > 0 ? `${shown} và ${rest} ${other} khác` : shown;
}

const cap = (text: string) => text.charAt(0).toLocaleUpperCase('vi') + text.slice(1);

function stateAfter(model: TileModel, rowId: string): RoomState | null {
  const id = rowId.slice(rowId.indexOf(':') + 1);
  for (const building of model.map ?? []) {
    const room = building.rooms.find((item) => item.id === id);
    if (room) return room.state;
  }
  return null;
}

const LEFT_VACANT: Record<RoomState, string> = {
  'cho-ky': 'đã nhận cọc, chờ ký hợp đồng',
  'cho-coc': 'đã có người giữ, chờ cọc',
  'dang-o': 'đã có khách ở',
  'sap-trong': 'chuyển sang sắp trống',
  trong: 'không còn trống',
};

type Sentence = (diff: Diff, model: TileModel) => string[];

/** Dòng rời danh sách vì đã làm xong, hay vì không còn áp dụng nữa. */
const split = (diff: Diff, model: TileModel) => {
  const done = model.done ?? {};
  return {
    finished: diff.removed.filter((row) => row.id in done),
    gone: diff.removed.filter((row) => !(row.id in done)),
    down: diff.moved.filter((row) => row.delta < 0),
    up: diff.moved.filter((row) => row.delta > 0),
  };
};
const total = (rows: readonly MovedRow[]) => rows.reduce((sum, row) => sum + Math.abs(row.delta), 0);
const list = (...items: (string | false | null | undefined)[]) => items.filter((item): item is string => !!item);

const SENTENCES: Record<TileId, Sentence> = {
  'phong-trong': (diff, model) => {
    const left = new Map<string, NamedRow[]>();
    for (const row of diff.removed) {
      const state = stateAfter(model, row.id);
      const verb = state ? LEFT_VACANT[state] : 'không còn trống';
      left.set(verb, [...(left.get(verb) ?? []), row]);
    }
    return list(
      diff.added.length > 0 && `${names(diff.added, 'phòng')} vừa trống`,
      ...[...left].map(([verb, rows]) => `${names(rows, 'phòng')} ${verb}`),
    );
  },
  'tien-mat': (diff) => {
    const why = list(
      diff.added.length > 0 && `${names(diff.added, 'phòng')} vừa trống`,
      diff.removed.length > 0 && `${names(diff.removed, 'phòng')} hết trống`,
      diff.moved.length > 0 && `${names(diff.moved, 'phòng')} đổi giá`,
    ).join(', ');
    if (diff.gap === 0) return list(why);
    return [`${diff.gap > 0 ? 'Tăng' : 'Giảm'} ${shortMoney(Math.abs(diff.gap))}${why ? `, ${why}` : ''}`];
  },
  'cho-thue': (diff) => list(
    diff.added.length > 0 && `${names(diff.added, 'phòng')} vừa ký hợp đồng`,
    diff.removed.length > 0 && `${names(diff.removed, 'phòng')} không còn hợp đồng ký tháng này`,
  ),
  'cho-coc': (diff) => list(
    diff.added.length > 0 && `${names(diff.added, 'phòng')} vừa giữ chỗ, chờ cọc`,
    diff.removed.length > 0 && `${names(diff.removed, 'phòng')} không còn chờ cọc`,
    diff.moved.length > 0 && `${names(diff.moved, 'phòng')} thay đổi số cọc còn thiếu`,
  ),
  'cho-ky': (diff) => list(
    diff.added.length > 0 && `${names(diff.added, 'phòng')} đã nhận cọc, chờ ký`,
    diff.removed.length > 0 && `${names(diff.removed, 'phòng')} không còn chờ ký`,
  ),
  'bo-coc': (diff) => list(
    diff.added.length > 0 && `${names(diff.added, 'phòng')} bỏ cọc`,
    diff.removed.length > 0 && `${names(diff.removed, 'phòng')} không còn ghi bỏ cọc`,
    diff.moved.length > 0 && `${names(diff.moved, 'phòng')} đổi tiền cọc giữ lại`,
  ),
  'het-han': (diff) => list(
    diff.added.length > 0 && `Hợp đồng ${names(diff.added, 'phòng')} sắp hết hạn`,
    diff.removed.length > 0 && `Hợp đồng ${names(diff.removed, 'phòng')} đã xử lý xong`,
  ),
  'chua-thu': (diff, model) => {
    const { finished, gone, down, up } = split(diff, model);
    return list(
      finished.length > 0 && `${names(finished, 'phòng')} đã thu đủ`,
      down.length > 0 && `${names(down, 'phòng')} thu thêm ${shortMoney(total(down))}`,
      diff.added.length > 0 && `${names(diff.added, 'phòng')} có tiền cần thu`,
      up.length > 0 && `${names(up, 'phòng')} phải thu thêm ${shortMoney(total(up))}`,
      gone.length > 0 && `${names(gone, 'phòng')} không còn hoá đơn chờ thu`,
    );
  },
  'phieu-duyet': (diff) => list(
    diff.added.length > 0 && `Phiếu mới chờ duyệt: ${names(diff.added, 'phiếu')}`,
    diff.removed.length > 0 && `Đã xử lý phiếu ${names(diff.removed, 'phiếu')}`,
    diff.moved.length > 0 && `Đổi số tiền phiếu ${names(diff.moved, 'phiếu')}`,
  ),
  'chi-phi': (diff, model) => {
    const { finished, gone } = split(diff, model);
    return list(
      finished.length > 0 && `Đã trả ${names(finished, 'khoản')}`,
      diff.added.length > 0 && `Thêm khoản phải trả: ${names(diff.added, 'khoản')}`,
      diff.moved.length > 0 && `Đổi số tiền ${names(diff.moved, 'khoản')}`,
      gone.length > 0 && `${names(gone, 'khoản')} không còn phải trả`,
    );
  },
  'chu-nha': (diff, model) => {
    const { finished, gone } = split(diff, model);
    return list(
      finished.length > 0 && `Đã trả tiền nhà ${names(finished, 'toà')}`,
      diff.added.length > 0 && `${names(diff.added, 'toà')} chưa trả tiền nhà`,
      diff.moved.length > 0 && `Đổi tiền nhà ${names(diff.moved, 'toà')}`,
      gone.length > 0 && `${names(gone, 'toà')} không còn phải trả tiền nhà`,
    );
  },
};

function diffRows(previous: TileMark, model: TileModel): Diff {
  const now = markOf(model, 0);
  const gap = model.value - previous.value;
  const partial = previous.partial || now.partial;
  let added = Object.entries(now.rows).filter(([id]) => !(id in previous.rows)).map(([id, row]) => ({ id, ...row }));
  let removed = Object.entries(previous.rows).filter(([id]) => !(id in now.rows)).map(([id, row]) => ({ id, ...row }));
  if (partial) {
    if (gap <= 0) added = [];
    if (gap >= 0) removed = [];
  }
  const moved: MovedRow[] = [];
  for (const [id, row] of Object.entries(now.rows)) {
    const old = previous.rows[id];
    if (!old || old.amount === row.amount) continue;
    moved.push({ id, ...row, delta: (row.amount ?? 0) - (old.amount ?? 0) });
  }
  return { added, removed, moved, gap };
}

export function diffTile(tileId: TileId, previous: TileMark, model: TileModel, at: number): TileChange | null {
  const diff = diffRows(previous, model);
  if (diff.gap === 0 && !diff.added.length && !diff.removed.length && !diff.moved.length) return null;
  const said = SENTENCES[tileId](diff, model);
  // Vd đổi giá một phòng trống: đó là tin của ô «Tiền bị mất», ô «Phòng trống» vẫn chừng ấy phòng.
  if (diff.gap === 0 && !said.length) return null;
  const text = said.length
    ? cap(said.slice(0, 2).join('; '))
    : `${diff.gap > 0 ? 'Tăng lên' : 'Còn'} ${formatValue(model.kind, model.value, model.unit)}`;
  const touched = [...diff.added, ...diff.removed, ...diff.moved];
  // Khoản vừa trả xong: lần đọc trước chưa có phiếu, mã phiếu chỉ có ở lần đọc này.
  const refs = touched.flatMap((row) => [...(row.refs ?? []), ...(model.done?.[row.id] ?? [])]);
  return {
    key: `${tileId}:${at}`, tileId, at, since: previous.at, kind: model.kind, unit: model.unit,
    from: previous.value, to: model.value, text,
    refs: [...new Map(refs.map((ref) => [`${ref.kind}:${ref.id}`, ref])).values()].slice(0, 40),
    ...(touched.length === 1 && touched[0]?.path ? { path: touched[0].path } : {}),
    seen: false,
  };
}

/** Số thay đổi giữ lại cho mỗi ô. */
export const CHANGES_KEPT = 20;

export function pushChange(list: readonly TileChange[], change: TileChange): TileChange[] {
  return [change, ...list].slice(0, CHANGES_KEPT);
}

/** Dấu «10 → 9» trên ô: từ con số lần cuối người dùng đã xem tới bây giờ. */
export function unseenSummary(changes: readonly TileChange[]): { count: number; from: number; to: number; latest: TileChange } | null {
  const fresh = changes.filter((change) => !change.seen);
  const latest = fresh[0];
  const oldest = fresh[fresh.length - 1];
  if (!latest || !oldest) return null;
  return { count: fresh.length, from: oldest.from, to: latest.to, latest };
}
