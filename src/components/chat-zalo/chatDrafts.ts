import { useSyncExternalStore } from 'react';
import type { PickedPeople } from './mentions';
import type { ZaloReply } from './types';

export interface PendingFile {
  file: File;
  /** Đường dẫn tạm để xem trước ảnh; bỏ ảnh là kho thu hồi. */
  previewUrl?: string;
}

/** Tin được trả lời: mã để máy chủ trích đúng tin, kèm phần trích để hiện ra. */
export interface ReplyTarget { messageId: string; quote: ZaloReply }

/** Chữ của một tin bị từ chối. `turn` là thứ tự bấm gửi. */
interface Refused { turn: number; text: string }

/** Những gì đang soạn dở trong một cuộc chat. */
export interface ChatDraft {
  text: string;
  /** Những tin bị từ chối đã trả về đầu ô soạn. */
  refused: readonly Refused[];
  picked: PickedPeople;
  reply: ReplyTarget | null;
  files: PendingFile[];
  kind: 'image' | 'file';
  /** Đang gửi tệp hoặc tin thoại. */
  sending: boolean;
  error: string;
  /** Phần đã gửi mà không rõ tới khách chưa. Còn phần này thì ô soạn khoá lại và chỉ hiện nó; phần chưa gửi nằm ở các mục trên. */
  doubt: Outgoing | null;
}

/** Một lượt gửi đi: chữ, tệp hoặc tin thoại. */
export interface Outgoing extends Pick<ChatDraft, 'text' | 'reply' | 'files'> { voice: boolean }

type Change = Partial<ChatDraft>;

export interface ChatDrafts {
  get: (conversationId: string) => ChatDraft;
  update: (conversationId: string, change: Change | ((now: ChatDraft) => Change)) => void;
  subscribe: (listener: () => void) => () => void;
  /** Rời trang: thu hồi mọi đường dẫn ảnh tạm. */
  dispose: () => void;
}

const EMPTY: ChatDraft = { text: '', refused: [], picked: new Map(), reply: null, files: [], kind: 'image', sending: false, error: '', doubt: null };
const previews = (draft: ChatDraft) => [...draft.files, ...draft.doubt?.files ?? []].flatMap(({ previewUrl }) => previewUrl ?? []);

/** Ghép hai đoạn chữ, mỗi đoạn đứng riêng dòng. */
const stack = (above: string, below: string): string => [above, below].filter(part => part.trim()).join('\n');

/**
 * Những gì còn lại khi một lượt gửi đã đi. Trong lúc chờ, chữ khác có thể được trả lại ở trên hoặc chèn thêm ở dưới, luôn thành
 * dòng riêng, nên chỉ lấy ra đúng những dòng đã gửi. `reply` là tin mà lượt gửi này trả lời: gửi rồi thì thôi trả lời, để tin
 * soạn sau không dính vào tin cũ.
 */
export function withoutSent(now: ChatDraft, { text: words = '', files = [], reply = null }: Partial<Outgoing>): Pick<ChatDraft, 'text' | 'picked' | 'reply' | 'files'> {
  const at = words ? `\n${now.text}\n`.lastIndexOf(`\n${words}\n`) : -1;
  const text = at < 0 ? now.text : stack(now.text.slice(0, Math.max(0, at - 1)), now.text.slice(at + words.length + 1));
  return {
    text, picked: text.trim() ? now.picked : EMPTY.picked, reply: now.reply === reply ? null : now.reply,
    files: now.files.filter(file => !files.includes(file)),
  };
}

/**
 * Trả chữ bị từ chối về đầu ô soạn, trên phần có thêm trong lúc chờ. Nhiều tin cùng bị từ chối thì đứng theo thứ tự đã gửi; phần
 * trả về trước đó mà người dùng đã sửa thì coi là chữ mới. `above` là những dòng đứng trên chữ vừa trả.
 */
export function giveBack({ text, refused }: ChatDraft, returned: Refused): Pick<ChatDraft, 'text' | 'refused'> & { above: string } {
  const lines = (items: readonly Refused[]) => items.map(item => item.text).join('\n');
  const top = refused.length && `${text}\n`.startsWith(`${lines(refused)}\n`) ? refused : [];
  const at = top.filter(({ turn }) => turn < returned.turn).length;
  const all = [...top.slice(0, at), returned, ...top.slice(at)];
  return { text: stack(lines(all), top.length ? text.slice(lines(top).length + 1) : text), refused: all, above: lines(all.slice(0, at)) };
}

/** Để riêng một lượt gửi chưa rõ kết quả. Nhiều lượt cùng chưa rõ thì hiện chung. */
export const inDoubt = (doubt: Outgoing | null, { text = '', reply = null, files = [], voice = false }: Partial<Outgoing>): Outgoing => ({
  text: stack(doubt?.text ?? '', text), reply: doubt?.reply ?? reply, files: [...doubt?.files ?? [], ...files], voice: voice || !!doubt?.voice,
});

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
