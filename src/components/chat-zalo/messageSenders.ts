import { linkMediaAnToan } from '@/lib/zaloContent';
import type { ZaloAccount, ZaloConversation, ZaloMessage, ZaloGroupMembers } from './types';

const named = new WeakMap<ZaloMessage, ZaloMessage>();
/** Cùng một tin, cùng người gửi thì trả đúng vật cũ, để dòng tin không đổi thì không phải vẽ lại. */
function withSender(message: ZaloMessage, sender: NonNullable<ZaloMessage['sender']>): ZaloMessage {
  const before = named.get(message);
  if (before?.sender?.id === sender.id && before.sender.name === sender.name && before.sender.avatarUrl === sender.avatarUrl) return before;
  const next = { ...message, sender };
  named.set(message, next);
  return next;
}

/** Resolve only within the active account. A group's picture never identifies its members. */
export function withMessageSenders(
  messages: ZaloMessage[], conversation: ZaloConversation,
  contacts: ZaloConversation[], account?: ZaloAccount, members: ZaloGroupMembers = {},
): ZaloMessage[] {
  const own = account?.id === conversation.accountId ? account : undefined;
  const peers = new Map<string, ZaloConversation>();
  for (const contact of contacts) {
    if (conversation.accountId && contact.accountId === conversation.accountId && !contact.isGroup && contact.peerUid) {
      peers.set(contact.peerUid, contact);
    }
  }
  return messages.map((message, index) => {
    if (message.type === 'sys') return message;
    if (message.dir === 'out') return withSender(message, {
      id: `self:${conversation.accountId || conversation.id}`,
      name: own?.name || 'Bạn', avatarUrl: linkMediaAnToan(own?.avatarUrl),
    });
    if (!conversation.isGroup) return withSender(message, {
      id: `peer:${conversation.id}`, name: conversation.name,
      avatarUrl: linkMediaAnToan(conversation.avatarUrl),
    });
    const peer = message.senderId ? peers.get(message.senderId) : undefined;
    const member = message.senderId ? members[message.senderId] : undefined;
    return withSender(message, {
      // Unknown identities must not merge two different members into one album.
      id: message.senderId ? `member:${message.senderId}` : `unknown:${message.id || message.cliId || index}`,
      name: member?.name || peer?.name || message.senderName || (message.senderId ? `Thành viên · ${message.senderId.slice(-4)}` : 'Thành viên chưa xác định'),
      avatarUrl: linkMediaAnToan(member?.avatarUrl) || linkMediaAnToan(peer?.avatarUrl),
    });
  });
}
