import { useCallback, useMemo, useRef, useState } from 'react';
import type { ChatSender } from '@/components/chat-zalo/ChatThread';
import type { MessageHandlers } from '@/components/chat-zalo/messageJobs';
import type { ZaloConversation, ZaloMessage } from '@/components/chat-zalo/types';
import { useResendZaloMessages, type ResendInput } from '@/hooks/chat-zalo/useResendZaloMessages';
import { useDeleteMessageForMe, useThreadPresence } from '@/hooks/chat-zalo/useZaloConversationActions';
import { useSendZaloMedia, useSendZaloSticker } from '@/hooks/chat-zalo/useZaloMedia';
import { useReactMessage, useRecallMessage, useSendZaloMessage } from '@/hooks/useZaloChat';

/** Gửi vào cuộc chat ghi trong lời gọi. Giữ nguyên qua các lần vẽ; trả trống khi người dùng chỉ được xem. */
export function useChatSender(allowed: boolean): ChatSender | undefined {
  const { mutateAsync: sendText } = useSendZaloMessage();
  const { mutateAsync: sendMedia } = useSendZaloMedia();
  const { mutate: sendSticker } = useSendZaloSticker();
  const { sendTyping } = useThreadPresence();
  return useMemo(() => {
    if (!allowed) return undefined;
    const media = async ({ id, accountId }: ZaloConversation, batch: Omit<Parameters<typeof sendMedia>[0], 'conversationId' | 'accountId'>) => {
      if (!accountId) throw new Error('Cuộc chat này không còn nick Zalo nào để nhắn.');
      return sendMedia({ conversationId: id, accountId, ...batch });
    };
    return {
      text: ({ id }, { body, mentions, reply }) => sendText({ conversationId: id, body, mentions, replyToMessageId: reply?.messageId, replyPreview: reply?.quote }),
      files: (conv, kind, files, caption) => media(conv, { kind, attachments: files.map(file => ({ file })), caption }),
      voice: (conv, blob, durationMs, mime) => {
        const file = new File([blob], `voice_${Date.now()}.${mime.includes('mp4') ? 'm4a' : 'webm'}`, { type: mime });
        return media(conv, { kind: 'voice', attachments: [{ file, durationMs }] });
      },
      sticker: ({ id }, sticker) => sendSticker({ conversationId: id, sticker }),
      typing: ({ id }) => sendTyping(id),
    };
  }, [allowed, sendText, sendMedia, sendSticker, sendTyping]);
}

type Ask = Pick<Required<MessageHandlers>, 'onShare' | 'onMessagePhone'>;

/** Việc với từng tin trong cuộc chat đang mở. `ask` là hai việc phải mở hộp của trang, phải là hàm giữ nguyên qua các lần vẽ. */
export function useMessageWork(conversationId: string, { onShare, onMessagePhone }: Ask) {
  const { mutate: react } = useReactMessage();
  const { mutateAsync: recall } = useRecallMessage();
  const { mutateAsync: remove } = useDeleteMessageForMe();
  const { mutateAsync: resend, isPending: resending } = useResendZaloMessages();
  /** Lượt gửi lại đang chờ người dùng xác nhận, vì lần trước không rõ khách đã nhận chưa. */
  const [doubt, setDoubt] = useState<ResendInput | null>(null);

  // Mỗi tin một việc một lúc: bấm hai lần liền không gửi hai yêu cầu.
  const busy = useRef(new Set<string>());
  const once = useCallback((messages: ZaloMessage[], run: (ids: string[]) => Promise<unknown>) => {
    const ids = messages.flatMap(({ id }) => id && !busy.current.has(id) ? [id] : []);
    if (!ids.length) return;
    ids.forEach(id => busy.current.add(id));
    // Việc hỏng đã tự báo lên màn hình; ở đây chỉ cần mở lại nút.
    const done = () => ids.forEach(id => busy.current.delete(id));
    void run(ids).then(done, done);
  }, []);
  const sendAgain = useCallback((input: ResendInput) => once(input.messages, async () => {
    setDoubt(await resend(input) === 'unsure' ? input : null);
  }), [once, resend]);

  const handlers = useMemo<Omit<MessageHandlers, 'onReply'>>(() => ({
    onReact: ({ id }, emoji) => { if (id) react({ messageId: id, emoji, conversationId }); },
    onRecall: messages => once(messages, messageIds => recall({ messageIds, conversationId })),
    onDelete: messages => once(messages, messageIds => remove({ messageIds, conversationId })),
    onResend: messages => sendAgain({ conversationId, messages }),
    onShare,
    onMessagePhone,
  }), [conversationId, once, react, recall, remove, sendAgain, onShare, onMessagePhone]);

  return {
    handlers,
    doubt: { open: !!doubt, busy: resending, dismiss: () => setDoubt(null), confirm: () => { if (doubt) sendAgain({ ...doubt, sure: true }); } },
  };
}
