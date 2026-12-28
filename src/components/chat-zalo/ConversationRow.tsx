import { memo } from 'react';
import { BellOff, Ellipsis, Pin } from 'lucide-react';
import clsx from 'clsx';
import { spacedPhone } from '@/lib/vnPhone';
import { isUnread } from './conversationState';
import type { ZaloConversation } from './types';
import Ic from './ui/Ic';
import { menuUnder, type MenuAt } from './ui/menuAt';
import { RoomTag } from './ui/bits';
import { useChatPlates } from './ui/plates';
import { useLongPress } from './ui/useLongPress';
import ZaloAvatar from './ZaloAvatar';

interface Props {
  conv: ZaloConversation;
  phone: boolean;
  active: boolean;
  /** Đang xem danh bạ: dòng dưới là số điện thoại, không có giờ và số tin. */
  contact: boolean;
  menuOpen: boolean;
  onSelect: (id: string) => void;
  /** Giữ tay, bấm chuột phải hoặc bấm nút ba chấm. Bỏ trống khi không có việc nào làm được. */
  onMenu?: (conversation: ZaloConversation, at: MenuAt) => void;
}

/** Người trong danh bạ chưa nhắn: số điện thoại, tên trên Zalo nếu khác tên gợi nhớ. */
function contactLine(conv: ZaloConversation, name: string) {
  const zaloName = conv.peerName && conv.peerName !== name && conv.peerName !== conv.name ? `Tên Zalo ${conv.peerName}` : '';
  return [spacedPhone(conv.phone), zaloName].filter(Boolean).join(' · ') || (conv.isGroup ? 'Nhóm Zalo' : 'Chưa có số điện thoại');
}

/** Một dòng trong danh sách. Chạm hay bấm trái luôn là mở cuộc chat; menu chỉ mở bằng giữ tay, chuột phải hoặc nút ba chấm. */
function ConversationRow({ conv, phone, active, contact, menuOpen, onSelect, onMenu }: Props) {
  const { plate } = useChatPlates();
  const { name, tag } = plate(conv);
  const hold = useLongPress(onMenu ? at => onMenu(conv, at) : undefined);
  const fresh = !contact && isUnread(conv);
  const line = contact || !conv.hasMessages ? contactLine(conv, name)
    : `${conv.lastFromMe ? 'Bạn: ' : ''}${conv.preview.replace(/^\[([^\][]+)\]$/u, '$1')}`;
  const row = (
    <button
      type="button" className={clsx('hang', fresh && 'moi', active && !phone && 'dang', menuOpen && !phone && 'mo')}
      aria-current={active && !phone ? 'true' : undefined} onClick={() => onSelect(conv.id)} {...hold}
    >
      <ZaloAvatar url={conv.avatarUrl} initials={conv.initials} tone={conv.tone} size={phone ? 48 : 44} fontSize={15} />
      <span className="r">
        <span className="d1">
          <span className="ten cat">{name}</span><RoomTag tag={tag} />
          {conv.pinned && <><Ic icon={Pin} size="xs" /><span className="chi-doc">Đã ghim</span></>}
          {conv.muted && <><Ic icon={BellOff} size="xs" /><span className="chi-doc">Đã tắt thông báo</span></>}
          {!contact && <span className="gio">{conv.time}</span>}
        </span>
        <span className="d2">
          <span className="xem cat">{line}</span>
          {fresh && (conv.unread > 0
            ? <b className="dem">{conv.unread > 99 ? '99+' : conv.unread}<span className="chi-doc"> tin chưa đọc</span></b>
            : <i className="cham"><span className="chi-doc">Chưa đọc</span></i>)}
        </span>
      </span>
    </button>
  );
  if (phone) return row;
  return (
    <div className="hang-bao">
      {row}
      {onMenu && <button type="button" className="nb" aria-label={`Việc với cuộc chat ${name}`} onClick={event => onMenu(conv, menuUnder(event.currentTarget))}><Ic icon={Ellipsis} size="sm" /></button>}
    </div>
  );
}

export default memo(ConversationRow);
