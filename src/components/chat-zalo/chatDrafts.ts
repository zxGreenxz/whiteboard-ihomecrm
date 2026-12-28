import { useSyncExternalStore } from 'react';
import type { ZaloReply } from './types';

export interface PendingFile {
  file: File;
  /** Đường dẫn tạm để xem trước ảnh; bỏ ảnh là kho thu hồi. */
  previewUrl?: string;
}

/** Tin được trả lời: mã để máy chủ trích đúng tin, kèm phần trích để hiện ra. */
export interface ReplyTarget { messageId: string; quote: ZaloReply }

/** Những gì đang soạn dở trong một cuộc chat. */
export interface ChatDraft {
  text: string;
  /** Tên đã chọn từ gợi ý nhắc tên và mã người đó, để hai người trùng tên không bị nhắc nhầm. */
  picked: ReadonlyMap<string, string>;
  reply: ReplyTarget | null;
  files: PendingFile[];
  kind: 'image' | 'file';
  /** Đang gửi tệp hoặc tin thoại. */
  sending: boolean;
  error: string;
  /** Có giá trị khi không rõ lượt gửi vừa rồi đã tới khách chưa. Ô soạn khoá lại; bỏ bản nháp thì còn lại phần này. */
  doubt: Pick<ChatDraft, 'text' | 'reply' | 'files'> | null;
}

type Change = Partial<ChatDraft>;

export interface ChatDrafts {
  get: (conversationId: string) => ChatDraft;
  update: (conversationId: string, change: Change | ((now: ChatDraft) => Change)) => void;
  subscribe: (listener: () => void) => () => void;
  /** Rời trang: thu hồi mọi đường dẫn ảnh tạm. */
  dispose: () => void;
}

const EMPTY: ChatDraft = { text: '', picked: new Map(), reply: null, files: [], kind: 'image', sending: false, error: '', doubt: null };
const previews = (draft: ChatDraft) => [...draft.files, ...draft.doubt?.files ?? []].flatMap(({ previewUrl }) => previewUrl ?? []);

/**
 * Bản nháp của từng cuộc chat. Nằm ngoài cây giao diện để đổi qua lại giữa các cuộc chat không mất bản nháp, lượt gửi xong
 * muộn vẫn về đúng cuộc chat của nó, và mỗi phím gõ chỉ vẽ lại ô soạn.
 */
export function createChatDrafts(): ChatDrafts {
  const drafts = new Map<string, ChatDraft>();
  const listeners = new Set<() => void>();
  const get = (id: string) => drafts.get(id) ?? EMPTY;
  return {
    get,
    update: (id, change) => {
      const before = get(id);
      const after = { ...before, ...typeof change === 'function' ? change(before) : change };
      drafts.set(id, after);
      const kept = new Set(previews(after));
      previews(before).forEach(url => { if (!kept.has(url)) URL.revokeObjectURL(url); });
      listeners.forEach(listener => listener());
    },
    subscribe: listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose: () => {
      drafts.forEach(draft => previews(draft).forEach(url => URL.revokeObjectURL(url)));
      drafts.clear();
    },
  };
}

export const useChatDraft = (drafts: ChatDrafts, conversationId: string): ChatDraft =>
  useSyncExternalStore(drafts.subscribe, () => drafts.get(conversationId));
