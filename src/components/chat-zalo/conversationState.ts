import type { FilterKey, ZaloConversation, ZaloLabel } from './types';
import { normalizeVn } from './threadItems';

/** Bỏ lựa chọn đã mất quyền trước khi tra danh bạ hoặc dựng danh sách gửi. */
export function selectedZaloAccounts<T extends { id: string }>(accounts: T[], ids: string[] | null): T[] {
  return ids === null ? accounts : accounts.filter(account => ids.includes(account.id));
}

// hermes-parity:begin zalo-conversations
/** Mã nhãn chỉ duy nhất trong một tài khoản Zalo. */
export const zaloLabelKey = (label: Pick<ZaloLabel, 'accountId' | 'labelId'>) => `${label.accountId}:${label.labelId}`;
export function conversationHasLabel(conversation: ZaloConversation, selected: string | null): boolean {
  return selected === null || !!conversation.accountId && (conversation.labelIds ?? []).some(labelId =>
    zaloLabelKey({ accountId: conversation.accountId!, labelId }) === selected);
}
export const hasCrmLink = (conversation: ZaloConversation) =>
  !!(conversation.customerId || conversation.leadId || conversation.contractId || conversation.roomId);
export const isTenantConversation = (conversation: ZaloConversation) =>
  !!(conversation.contractId || conversation.roomId || (!conversation.isGroup && conversation.workBuilding));

export function countZaloLabels(labels: ZaloLabel[], conversations: ZaloConversation[]): ZaloLabel[] {
  const counts = new Map<string, number>();
  for (const { accountId, labelIds } of conversations) {
    if (!accountId || !labelIds?.length) continue;
    for (const labelId of new Set(labelIds)) {
      const key = zaloLabelKey({ accountId, labelId });
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return labels.map(label => ({ ...label, conversationCount: counts.get(zaloLabelKey(label)) ?? 0 }));
}

// Tên Zalo và tên gợi nhớ đều tìm được. Thứ tự phòng và tòa có thể đảo khi gõ.
export function contactMatches(search: string) {
  const q = normalizeVn(search).trim();
  const terms = q.split(/[\s–—-]+/).filter(Boolean);
  if (q && !terms.length) terms.push(q);
  return (c: ZaloConversation, extra?: string) => {
    if (!terms.length) return true;
    const haystack = normalizeVn([c.name, c.peerName, c.phone, c.sub, c.profile?.room, c.workBuilding, extra].join(' '));
    return terms.every(term => haystack.includes(term));
  };
}

export function filterConversations(rows: ZaloConversation[], filter: FilterKey, search: string, label: string | null) {
  const matches = contactMatches(search);
  const onlyRecent = filter === 'all' && !search.trim() && !label;
  return rows.filter(c => {
    if (!conversationHasLabel(c, label)) return false;
    if (onlyRecent && !c.hasMessages && !c.isGroup) return false;
    if (filter === 'contacts' && c.isGroup) return false;
    if (filter === 'saleGroups' && (!c.isGroup || !c.isSalePartner)) return false;
    if (filter === 'unread' && c.unread <= 0 && !c.markedUnread) return false;
    if (filter === 'tenant' && !isTenantConversation(c)) return false;
    if (filter === 'lead' && !c.leadId) return false;
    return matches(c);
  });
}
// hermes-parity:end zalo-conversations

/** Đã gắn với khách, hợp đồng hoặc phòng. Mới là người hỏi phòng thì chưa có hồ sơ khách. */
export const hasCustomerFile = (conversation: ZaloConversation) => hasCrmLink({ ...conversation, leadId: null });

/** Còn tin chưa đọc, hoặc nhân viên tự đánh dấu chưa đọc để nhớ quay lại. */
export const isUnread = (conversation: ZaloConversation) => conversation.unread > 0 || conversation.markedUnread;
