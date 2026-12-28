import { Bell, BellOff, Check, History, Link2, MessageSquareDot, Pin, PinOff, Search, Users } from 'lucide-react';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { isUnread } from './conversationState';
import type { GroupSaleAction } from './GroupSaleButton';
import type { ZaloConversation } from './types';
import { ChatMenu, MenuRow, type MenuAt } from './ui/Layer';
import { PersonName } from './ui/bits';
import { useChatPlates } from './ui/plates';
import ZaloAvatar from './ZaloAvatar';

/** Việc làm được với một cuộc chat. Việc nào không có quyền thì bỏ trống, menu tự bớt dòng đó. */
export interface ConversationActions {
  onTogglePin?: (conversation: ZaloConversation) => void;
  onToggleMute?: (conversation: ZaloConversation) => void;
  /** Còn tin chưa đọc thì đánh dấu đã đọc, ngược lại đánh dấu chưa đọc. */
  onToggleUnread?: (conversation: ZaloConversation) => void;
  onLinkCrm?: (conversation: ZaloConversation) => void;
  saleAction?: GroupSaleAction;
}

interface Props {
  conv: ZaloConversation;
  open: boolean;
  at?: MenuAt | null;
  onClose: () => void;
  actions: ConversationActions;
  /** Hai việc chỉ có khi đang ở trong cuộc chat trên điện thoại; máy tính đã có nút riêng. */
  onSearch?: () => void;
  onHistory?: () => void;
}

/** Menu của một cuộc chat, dùng chung cho dòng trong danh sách và nút ba chấm trong khung chat. */
export default function ConversationMenu({ conv, open, at, onClose, actions, onSearch, onHistory }: Props) {
  const phone = usePhoneViewport();
  const { plate, describe } = useChatPlates();
  const { name, tag } = plate(conv);
  const { onTogglePin, onToggleMute, onToggleUnread, onLinkCrm, saleAction } = actions;
  const linked = !!(conv.customerId || conv.contractId || conv.roomId);
  return (
    <ChatMenu
      open={open} onClose={onClose} at={at} label={`Việc với ${name}`}
      heading={<><ZaloAvatar url={conv.avatarUrl} initials={conv.initials} tone={conv.tone} size={28} fontSize={11} /><PersonName name={name} tag={tag} /></>}
      phoneHeading={<>
        <ZaloAvatar url={conv.avatarUrl} initials={conv.initials} tone={conv.tone} size={40} fontSize={14} />
        <span className="gi"><PersonName name={name} tag={tag} style={{ fontSize: 17, fontWeight: 700 }} /><span className="phu cat nho-td">{describe(conv)}</span></span>
      </>}
    >
      {phone && onSearch && <MenuRow icon={Search} label="Tìm trong cuộc chat" onSelect={onSearch} />}
      {phone && onHistory && <MenuRow icon={History} label="Lịch sử đã lưu" onSelect={onHistory} />}
      {onTogglePin && <MenuRow icon={conv.pinned ? PinOff : Pin} label={conv.pinned ? 'Bỏ ghim' : 'Ghim lên đầu'} onSelect={() => onTogglePin(conv)} />}
      {onToggleMute && <MenuRow icon={conv.muted ? Bell : BellOff} label={conv.muted ? 'Bật thông báo' : 'Tắt thông báo'} onSelect={() => onToggleMute(conv)} />}
      {onToggleUnread && <MenuRow icon={isUnread(conv) ? Check : MessageSquareDot} label={isUnread(conv) ? 'Đánh dấu đã đọc' : 'Đánh dấu chưa đọc'} onSelect={() => onToggleUnread(conv)} />}
      {conv.isGroup && saleAction && <MenuRow icon={Users} label={conv.isSalePartner ? 'Bỏ khỏi nhóm sale' : 'Đánh dấu nhóm sale'} disabled={saleAction.pending} onSelect={() => saleAction.toggle(conv)} />}
      {!conv.isGroup && onLinkCrm && <MenuRow icon={Link2} label={linked ? 'Đổi hồ sơ khách' : 'Gắn hồ sơ khách'} onSelect={() => onLinkCrm(conv)} />}
    </ChatMenu>
  );
}
