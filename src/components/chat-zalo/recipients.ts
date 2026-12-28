// Phần tính chung của hai hộp gửi tin: «Gửi hàng loạt» và «Gửi cho người khác».
import { useMemo, useState } from 'react';
import { countZaloLabels } from './conversationState';
import type { ChatTag } from './roomTag';
import type { ToneKey, ZaloAccount, ZaloConversation, ZaloLabel } from './types';

/** Số dòng mỗi trang, cũng là số nơi nhiều nhất một lần bấm «Chọn … đang hiện» chọn được. */
export const PAGE_SIZE = 400;

export function pageOf<T>(rows: T[], page: number) {
  const last = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const current = Math.min(last, page);
  return { last, current, visible: rows.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE) };
}

/** Mã của một nơi nhận. Hai cuộc chat cùng mã là cùng một người hay một nhóm, chỉ khác nick của công ty. */
export type PlaceOf = (row: ZaloConversation) => string;

const phoneOf = ({ phone }: ZaloConversation) => phone;
/** Ảnh đại diện tự đặt: tên tệp là 32 ký tự riêng của từng người, nick nào cũng thấy như nhau. Ảnh có sẵn của Zalo thì ai cũng một tên nên không tính. */
const ownPhoto = ({ avatarUrl }: ZaloConversation) => /\/([\da-f]{32})\.\w+/.exec(avatarUrl ?? '')?.[1];

/**
 * Nhiều nick cùng nhắn với một người hay một nhóm thì mỗi nick có một cuộc chat riêng, nhưng vẫn chỉ là một nơi nhận. Nhóm thì nick
 * nào cũng thấy cùng một mã Zalo. Người thì mỗi nick thấy một mã khác, nên phải nhận ra bằng số điện thoại, chưa có số thì bằng
 * tệp ảnh đại diện. Trùng tên hay chung một hồ sơ khách thì chưa chắc là một người: vợ chồng ở chung phòng cũng vậy.
 */
export function placeFinder(conversations: readonly ZaloConversation[]): PlaceOf {
  const code = ({ id, isGroup, threadId }: ZaloConversation) => `${isGroup ? 'nhóm' : 'người'}:${threadId || id}`;
  const same = new Map<string, ZaloConversation[]>();
  for (const markOf of [phoneOf, ownPhoto]) {
    const marked = new Map<string, ZaloConversation[]>();
    for (const row of conversations) {
      const mark = row.isGroup ? '' : markOf(row);
      if (mark) marked.set(mark, [...(marked.get(mark) ?? []), row]);
    }
    for (const rows of marked.values()) {
      if (rows.length < 2) continue;
      const all = [...new Set(rows.flatMap(row => same.get(code(row)) ?? row))];
      // Gộp lại mà một nick có tới hai cuộc chat, hay ra hai số, hai ảnh khác nhau, thì là hai người thật: số có thể vừa sang chủ mới.
      const nicks = new Set(all.map(row => row.accountId)), phones = new Set(all.flatMap(row => row.phone || [])), photos = new Set(all.flatMap(row => ownPhoto(row) ?? []));
      if (nicks.size < all.length || phones.size > 1 || photos.size > 1) continue;
      for (const row of all) same.set(code(row), all);
    }
  }
  return row => code(same.get(code(row))?.[0] ?? row);
}

export const countPlaces = (rows: readonly ZaloConversation[], placeOf: PlaceOf) => new Set(rows.map(placeOf)).size;

/** Các nơi đang chọn, mỗi nơi đúng một cuộc chat: không ai nhận hai tin giống nhau qua hai nick. */
export type Places = ReadonlyMap<string, ZaloConversation>;
export const NO_PLACES: Places = new Map();

/** Bấm một dòng. Nơi đó đang chọn qua nick khác thì chuyển sang nick của dòng vừa bấm. */
export function togglePlace(chosen: Places, row: ZaloConversation, placeOf: PlaceOf): Places {
  const next = new Map(chosen), place = placeOf(row);
  if (next.get(place)?.id === row.id) next.delete(place); else next.set(place, row);
  return next;
}

/** Chọn thêm cả danh sách, mỗi nơi lấy dòng đầu tiên. Nơi đã chọn thì giữ nguyên nick đang chọn. */
export function addPlaces(chosen: Places, rows: readonly ZaloConversation[], placeOf: PlaceOf, most = Infinity): Places {
  const next = new Map(chosen);
  for (const row of rows) if (next.size < most && !next.has(placeOf(row))) next.set(placeOf(row), row);
  return next;
}

export function dropPlaces(chosen: Places, rows: readonly ZaloConversation[], placeOf: PlaceOf): Places {
  const next = new Map(chosen);
  for (const row of rows) next.delete(placeOf(row));
  return next;
}

/**
 * Nick mất kết nối thì chưa gửi được, nên cuộc chat của nick đó không nằm trong danh sách chọn. `lost` nói rõ còn thiếu mấy
 * nơi, để trống khi không thiếu. Chưa có danh sách nick thì chưa biết nick nào mất, cứ giữ nguyên.
 */
export function reachable(conversations: ZaloConversation[], accounts: readonly ZaloAccount[] = []): { rows: ZaloConversation[]; lost: string; placeOf: PlaceOf } {
  const placeOf = placeFinder(conversations);
  const off = new Map(accounts.filter(({ status }) => status !== 'connected').map(({ id, name }) => [id, name]));
  if (!off.size) return { rows: conversations, lost: '', placeOf };
  const rows = conversations.filter(({ accountId }) => !off.has(accountId ?? ''));
  // Nơi mà một nick đang nối cũng thấy thì vẫn gửi được qua nick đó.
  const here = new Set(rows.map(placeOf));
  const missing = conversations.filter(row => off.has(row.accountId ?? '') && !here.has(placeOf(row)));
  const names = [...new Set(missing.map(({ accountId }) => off.get(accountId ?? '')))], [last] = names.slice(-1);
  return {
    rows, placeOf,
    lost: !names.length ? '' : `Nick ${names.length > 1 ? `${names.slice(0, -1).join(', ')} và ${last}` : last} đang mất kết nối nên ${
      countPlaces(missing, placeOf)} nơi của ${names.length > 1 ? 'các nick' : 'nick'} này chưa gửi được.`,
  };
}

/** Danh bạ gửi được và những nơi đang chọn, dùng chung cho hai hộp gửi. */
export function useRecipients(conversations: ZaloConversation[], accounts: readonly ZaloAccount[] | undefined, labels: ZaloLabel[]) {
  const [picked, setPicked] = useState(NO_PLACES);
  const { rows, lost, placeOf } = useMemo(() => reachable(conversations, accounts), [conversations, accounts]);
  // Vừa biết thêm số hay ảnh là hai dòng có thể hoá ra cùng một người, nên các nơi đang chọn luôn xếp lại theo danh bạ mới nhất.
  const { chosen, stale } = useMemo(() => {
    const now = new Map(rows.map(row => [row.id, row])), kept = [...picked.values()];
    const live = kept.flatMap(row => now.get(row.id) ?? []), gone = kept.filter(row => !now.has(row.id));
    const all = addPlaces(addPlaces(NO_PLACES, live, placeOf), gone, placeOf);
    return { chosen: all, stale: gone.filter(row => all.get(placeOf(row)) === row) };
  }, [rows, placeOf, picked]);
  const nicks = useMemo(() => nickNames(labels, accounts), [labels, accounts]);
  // Số cạnh từng nhãn đếm đúng những cuộc chat đang có trong danh sách chọn. Danh sách tải chưa đủ thì vẫn để trống như trang chính.
  const counted = useMemo(() => (labels.some(label => label.conversationCount === undefined) ? labels : countZaloLabels(labels, rows)), [labels, rows]);
  return {
    rows, lost, placeOf, nicks, labels: counted,
    /** Các nơi đang chọn, kể cả nơi trong `stale`. */
    chosen, setPicked,
    /** Đã chọn nhưng nick vừa mất kết nối hoặc cuộc chat không còn. Phải nói ra và để người dùng tự bỏ, đừng âm thầm bớt người. */
    stale,
  };
}

/** Tên của từng nick. Nick không còn trong danh sách thì lấy tên ghi kèm nhãn của nick đó. */
export const nickNames = (labels: readonly ZaloLabel[], accounts: readonly ZaloAccount[] = []) => new Map([
  ...labels.flatMap(({ accountId, accountName }) => (accountName ? [[accountId, accountName] as const] : [])),
  ...accounts.map(({ id, name }) => [id, name] as const),
]);

/** Có chữ «@all» đứng riêng thì nhóm nào nhận tin cũng nhắc hết mọi người. Cùng luật với zalo_broadcast ở máy chủ. */
export const callsEveryone = (body: string) => /(^|\s)@all(?=$|\s|[.,!?:;](\s|$))/.test(body);
export const CALLS_ALL = 'Tin có @all nên mọi người trong nhóm bạn chọn đều được nhắc.';

/** «Toà 32PVC». Tên toà đã có sẵn chữ «Toà» thì để nguyên. */
export const buildingName = (building: string) => (/^t(oà|òa)\s/iu.test(building.normalize('NFC')) ? building : `Toà ${building}`);

/** Nơi nhận chụp lại lúc bấm gửi, để màn kết quả không đổi theo danh bạ hay nick đang chọn. */
export interface SentTo {
  id: string;
  name: string;
  tag: ChatTag | null;
  /** Nick đã gửi. */
  nick?: string;
  avatarUrl?: string | null;
  initials: string;
  tone: ToneKey;
}

export const sentTo = (conversation: ZaloConversation, plate: { name: string; tag: ChatTag | null }, nick?: string): SentTo => ({
  id: conversation.id, name: plate.name, tag: plate.tag, nick,
  avatarUrl: conversation.avatarUrl, initials: conversation.initials, tone: conversation.tone,
});

/** Một lượt gửi chữ. Máy chủ chỉ trả số nơi đã xếp hàng, không nói nơi nào. */
export interface SentBatch {
  code: string;
  body: string;
  recipients: SentTo[];
  /** Bỏ trống khi đang gửi, null khi không nhận được trả lời. */
  queued?: number | null;
}
