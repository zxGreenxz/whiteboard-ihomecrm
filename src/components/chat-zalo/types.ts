// Kiểu dữ liệu cho trang Chat Zalo — dùng chung cho mock (Phần 1) và hook
// Supabase (Phần 2). Shape bám sát `CONVS` trong design `Chat Zalo.dc.html`.

export type ToneKey = 'emerald' | 'blue' | 'purple' | 'orange' | 'rose' | 'slate';
export type TagKey = 'success' | 'info' | 'debt' | 'danger' | 'warning' | 'purple' | 'neutral';
export type ProfileKind = 'tenant' | 'lead' | 'broker' | 'unknown';
export type MsgTick = 'seen' | 'sent' | 'pending' | 'failed';
export type FilterKey = 'all' | 'unread' | 'tenant' | 'lead' | 'contacts' | 'saleGroups';
export type RightTab = 'info' | 'auto';

export interface ZaloTag {
  /** label */ l: string;
  /** tone key */ t: TagKey;
}

export interface ZaloStaff {
  name: string;
  role: string;
  initials: string;
  tone: ToneKey;
}

export interface ZaloProfile {
  kind: ProfileKind;
  // tenant + lead
  room?: string;
  roomSub?: string;
  price?: string;
  // tenant
  contractCode?: string;
  contractTerm?: string;
  contractStatus?: string;
  debt?: { amount: string; overdue: string; note: string };
  issue?: { text: string };
  // lead
  stage?: string;
  source?: string;
  // broker
  company?: string;
  phone?: string;
  rooms?: string;
  stats?: { label: string; value: string }[];
  // Zalo thật (danh bạ/nhóm chưa phân loại)
  isGroup?: boolean;
  members?: number | null;
  desc?: string | null;
  // shared
  staff?: ZaloStaff;
  tags?: ZaloTag[];
}

/** Thẻ Zalo (link có ảnh xem trước, danh thiếp) — worker ghi ở `media_meta.card` từ 10/2026. */
export interface ZaloCard {
  kind: 'link' | 'contact' | 'card';
  title: string | null;
  description: string | null;
  /** chỉ http(s) — đã lọc ở worker lẫn web */
  href: string | null;
  thumb: string | null;
}

export interface ZaloMessage {
  /** UID từ Zalo; không dùng tên hiển thị để nhận diện/gom người gửi. */
  senderId?: string;
  senderName?: string;
  sender?: { id: string; name: string; avatarUrl?: string };
  /** id dòng DB (để thả reaction / thu hồi). Tin lạc quan chưa có id. */
  id?: string;
  /** 'sys' = hệ thống; media theo loại; bỏ trống = text */
  type?: 'sys' | 'image' | 'video' | 'voice' | 'file' | 'sticker';
  dir?: 'in' | 'out';
  text?: string;
  /** nhãn ảnh/video/tên tệp */
  label?: string;
  /** URL media (CDN Zalo cho chiều nhận; bucket tự host cho chiều gửi) */
  mediaUrl?: string | null;
  /** ảnh poster cho video */
  videoThumb?: string | null;
  /** tông gradient ảnh: 'neutral' | 'room' | 'warm' */
  imgTone?: string;
  /** metadata media: {duration_ms,size,mime,filename,width,height,...} */
  mediaMeta?: Record<string, unknown> | null;
  /** tin dạng thẻ (đọc từ `mediaMeta.card`); null = tin chữ thường */
  card?: ZaloCard | null;
  /** Dòng báo cuộc gọi Zalo, không phải chữ ai gõ. */
  call?: 'missed' | 'answered';
  /** Tin đã được yêu cầu thu hồi; tin của mình thì Zalo chưa báo lại kết quả. */
  recalled?: boolean;
  /** giờ HH:MM — tin hệ thống (type='sys') có thể bỏ trống */
  time?: string;
  /** ISO timestamp gốc — cho divider ngày + gom nhóm tin liên tiếp */
  createdAt?: string;
  tick?: MsgTick;
  /** emoji reaction */
  react?: string;
  /** `image` là ảnh của tin được trả lời, chỉ có ở câu trả lời gửi từ CRM. */
  reply?: ZaloReply;
  /** khoá idempotency client — khớp bubble lạc quan ↔ dòng thật */
  cliId?: string;
  /** URL objectURL cục bộ khi đang upload (bubble lạc quan media) */
  localUrl?: string;
}

export interface ZaloReply { name: string; text: string; image?: string }

export type ZaloGroupMembers = Record<string, { name?: string; avatarUrl?: string }>;

export interface ZaloLabel {
  accountId: string;
  accountName?: string;
  /** Số hội thoại đọc được của đúng nick, bỏ trống khi chưa tải xong. */
  conversationCount?: number;
  labelId: number;
  name: string;
  color?: string | null;
  emoji?: string | null;
}

/** Phòng khách đang thuê hoặc sắp vào, đọc theo hợp đồng còn hiệu lực. */
export interface LiveStay { contractId: string; roomId: string | null; room: string | null; /** Chữ ngắn của toà. */ building: string | null }

export interface ZaloConversation {
  /** Mốc gốc để xếp lại hội thoại khi có cập nhật realtime. */
  lastMessageAt?: string | null;
  threadId?: string;
  id: string;
  peerUid?: string | null;
  accountId?: string | null;
  labelIds?: number[];
  /** Tên công khai trên Zalo, giữ riêng khi hiển thị tên gợi nhớ. */
  peerName?: string;
  /** Tòa từ nhãn được đối chiếu, không phải liên kết tới hồ sơ CRM. */
  workBuilding?: string;
  name: string;
  initials: string;
  avatarUrl?: string | null;
  tone: ToneKey;
  time: string;
  sub: string;
  subTone?: ToneKey | null;
  preview: string;
  /** Tin cuối là do công ty gửi. */
  lastFromMe?: boolean;
  unread: number;
  listTag?: ZaloTag | null;
  online: boolean;
  headerTag: ZaloTag;
  headerSub: string;
  phone: string;
  day: string;
  profile: ZaloProfile;
  messages: ZaloMessage[];
  /** tiện ích hội thoại */
  pinned: boolean;
  muted: boolean;
  markedUnread: boolean;
  /** đã có tin nhắn nào chưa (null = danh bạ thuần, chưa từng nhắn) */
  hasMessages: boolean;
  isGroup: boolean;
  /** Đánh dấu tay: hội thoại này là sale/môi giới. Điều kiện để nhận tin phòng
   *  trống định kỳ và để được tự động trả lời. */
  isSalePartner: boolean;
  /** liên kết CRM (null = chưa gắn) */
  customerId?: string | null;
  leadId?: string | null;
  contractId?: string | null;
  roomId?: string | null;
  /** Của khách đã gắn. null là đã đọc mà không thấy hợp đồng nào còn hiệu lực, bỏ trống là chưa đọc. */
  stay?: LiveStay | null;
}

export interface ZaloAutomations {
  /** "Gửi ảnh phòng trống" */
  broadcastOn: boolean;
  /** "Tự động trả lời" */
  autoReplyOn: boolean;
}

export type AccountStatus = 'connected' | 'disconnected' | 'error' | 'connecting' | 'waiting_scan';

export interface ZaloAccount {
  history?: {
    state: 'queued' | 'running' | 'confirm' | 'retry' | 'paused' | 'partial' | 'done';
    done: number; total: number; messages: number; at: number;
    skipped: number; blocked: number; excluded: number; unresolved: number;
  };
  id: string;
  name: string;
  kind: 'personal' | 'oa';
  status: AccountStatus;
  zaloUid?: string | null;
  avatarUrl?: string | null;
  /** data URL ảnh QR (worker ghi khi chờ quét) */
  qrData?: string | null;
  lastError?: string | null;
}

/** Đánh dấu hoặc bỏ dấu nhóm sale. */
export interface GroupSaleAction {
  toggle: (conversation: ZaloConversation) => void;
  pending: boolean;
}
