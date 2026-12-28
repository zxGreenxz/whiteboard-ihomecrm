import { createContext, useContext } from 'react';
import { describeConversation, namePlate, type ChatTag } from '../roomTag';
import type { ZaloConversation } from '../types';

export interface ChatPlates {
  /** Tên và thẻ phòng của một cuộc chat, đã tính cả hồ sơ đang gắn. */
  plate: (conversation: ZaloConversation) => { name: string; tag: ChatTag | null };
  /** Dòng nhỏ dưới tên: là ai, đang nhắn bằng nick nào. */
  describe: (conversation: ZaloConversation) => string;
}

/** Trang Chat Zalo đưa phòng và tên nick vào đây; hộp nào mở lẻ (hoặc trong bài kiểm) thì đọc theo tên gợi nhớ. */
const Plates = createContext<ChatPlates>({
  plate: conversation => namePlate(conversation),
  describe: conversation => describeConversation(conversation),
});

export const PlatesProvider = Plates.Provider;
export const useChatPlates = () => useContext(Plates);
