// Phần tính chung của hai hộp gửi tin: «Gửi hàng loạt» và «Gửi cho người khác».
import type { ChatTag } from './roomTag';
import type { ToneKey, ZaloConversation } from './types';

/** Số dòng mỗi trang, cũng là số nơi nhiều nhất một lần bấm «Chọn … đang hiện» chọn được. */
export const PAGE_SIZE = 400;

export function pageOf<T>(rows: T[], page: number) {
  const last = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const current = Math.min(last, page);
  return { last, current, visible: rows.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE) };
}

/** Toà của một cuộc chat: phần sau số phòng trên thẻ. Thẻ không ghi toà thì lấy toà đọc từ nhãn Zalo. */
export function buildingOf(conversation: ZaloConversation, tag: ChatTag | null): string {
  const text = tag && !tag.sale ? tag.text : '';
  const cut = text.indexOf(' - ');
  return cut < 0 ? conversation.workBuilding || text : text.slice(cut + 3);
}

/** «Toà 32PVC». Tên toà đã có sẵn chữ «Toà» thì để nguyên. */
export const buildingName = (building: string) => (/^t(oà|òa)\s/iu.test(building.normalize('NFC')) ? building : `Toà ${building}`);

/** Tên người đặt giữa câu: «Chị Hoa» thành «chị Hoa». */
export const nameInSentence = (name: string) => name.replace(/^(Anh|Chị|Em|Cô|Chú|Bác|Bạn)(?=\s)/u, word => word.toLowerCase());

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
