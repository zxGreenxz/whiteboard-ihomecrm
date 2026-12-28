// Phần tính chung của hai hộp gửi tin: «Gửi hàng loạt» và «Gửi cho người khác».
import type { ChatTag } from './roomTag';
import type { ToneKey, ZaloAccount, ZaloConversation, ZaloLabel } from './types';

/** Số dòng mỗi trang, cũng là số nơi nhiều nhất một lần bấm «Chọn … đang hiện» chọn được. */
export const PAGE_SIZE = 400;

export function pageOf<T>(rows: T[], page: number) {
  const last = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const current = Math.min(last, page);
  return { last, current, visible: rows.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE) };
}

/** Nhiều nick cùng thấy một người hay một nhóm thì mỗi nick có một cuộc chat riêng, nhưng vẫn chỉ là một nơi nhận. */
export const placeOf = ({ id, isGroup, threadId }: ZaloConversation) => (threadId ? `${isGroup ? 'nhóm' : 'người'}:${threadId}` : id);
export const countPlaces = (rows: readonly ZaloConversation[]) => new Set(rows.map(placeOf)).size;

/** Các nơi đang chọn, mỗi nơi đúng một cuộc chat: không ai nhận hai tin giống nhau qua hai nick. */
export type Places = ReadonlyMap<string, ZaloConversation>;

/** Bấm một dòng. Nơi đó đang chọn qua nick khác thì chuyển sang nick của dòng vừa bấm. */
export function togglePlace(chosen: Places, row: ZaloConversation): Places {
  const next = new Map(chosen), place = placeOf(row);
  if (next.get(place)?.id === row.id) next.delete(place); else next.set(place, row);
  return next;
}

/** Chọn thêm cả danh sách, mỗi nơi lấy dòng đầu tiên. Nơi đã chọn thì giữ nguyên nick đang chọn. */
export function addPlaces(chosen: Places, rows: readonly ZaloConversation[], most = Infinity): Places {
  const next = new Map(chosen);
  for (const row of rows) if (next.size < most && !next.has(placeOf(row))) next.set(placeOf(row), row);
  return next;
}

export function dropPlaces(chosen: Places, rows: readonly ZaloConversation[]): Places {
  const next = new Map(chosen);
  for (const row of rows) next.delete(placeOf(row));
  return next;
}

/**
 * Nick mất kết nối thì chưa gửi được, nên cuộc chat của nick đó không nằm trong danh sách chọn. `lost` nói rõ còn thiếu mấy
 * nơi, để trống khi không thiếu. Chưa có danh sách nick thì chưa biết nick nào mất, cứ giữ nguyên.
 */
export function reachable(conversations: ZaloConversation[], accounts: readonly ZaloAccount[] = []): { rows: ZaloConversation[]; lost: string } {
  const off = new Map(accounts.filter(({ status }) => status !== 'connected').map(({ id, name }) => [id, name]));
  if (!off.size) return { rows: conversations, lost: '' };
  const rows = conversations.filter(({ accountId }) => !off.has(accountId ?? ''));
  // Nơi mà một nick đang nối cũng thấy thì vẫn gửi được qua nick đó.
  const here = new Set(rows.map(placeOf));
  const missing = conversations.filter(row => off.has(row.accountId ?? '') && !here.has(placeOf(row)));
  const nicks = [...new Set(missing.map(({ accountId }) => accountId ?? ''))], count = countPlaces(missing);
  return {
    rows,
    lost: !count ? '' : nicks.length > 1 ? `${nicks.length} nick đang mất kết nối nên ${count} nơi của các nick này chưa gửi được.`
      : `Nick ${off.get(nicks[0] ?? '')} đang mất kết nối nên ${count} nơi của nick này chưa gửi được.`,
  };
}

/** Tên của từng nick. Nick không còn trong danh sách thì lấy tên ghi kèm nhãn của nick đó. */
export const nickNames = (labels: readonly ZaloLabel[], accounts: readonly ZaloAccount[] = []) => new Map([
  ...labels.flatMap(({ accountId, accountName }) => (accountName ? [[accountId, accountName] as const] : [])),
  ...accounts.map(({ id, name }) => [id, name] as const),
]);

/** Có chữ «@all» đứng riêng thì nhóm nào nhận tin cũng nhắc hết mọi người. Cùng luật với zalo_broadcast ở máy chủ. */
export const callsEveryone = (body: string) => /(^|\s)@all(?=$|\s|[.,!?:;](\s|$))/.test(body);

/** Toà của một cuộc chat: phần sau số phòng trên thẻ. Thẻ không ghi toà thì lấy toà đọc từ nhãn Zalo. */
export function buildingOf(conversation: ZaloConversation, tag: ChatTag | null): string {
  const text = tag && !tag.sale ? tag.text : '';
  const cut = text.indexOf(' - ');
  return cut < 0 ? conversation.workBuilding || text : text.slice(cut + 3);
}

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
