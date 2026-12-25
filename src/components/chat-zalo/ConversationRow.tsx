import GroupSaleButton, { type GroupSaleAction } from './GroupSaleButton';
import { useState } from 'react';
import { Pin, BellOff, MailPlus, MailCheck, Link2 } from 'lucide-react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toneOf, tagStyle, EMERALD } from './zaloTheme';
import ZaloAvatar from './ZaloAvatar';
import type { ZaloConversation } from './types';

interface Props {
  conv: ZaloConversation;
  saleAction?: GroupSaleAction;
  active: boolean;
  onSelect: (id: string) => void;
  /** menu chuột phải: ghim / tắt thông báo / đánh dấu chưa đọc / gắn hồ sơ */
  onTogglePin?: (c: ZaloConversation) => void;
  onToggleMute?: (c: ZaloConversation) => void;
  onToggleUnread?: (c: ZaloConversation) => void;
  onLinkCrm?: (c: ZaloConversation) => void;
}

/**
 * 1 dòng hội thoại (avatar + tên + preview + badge).
 * Click TRÁI = mở hội thoại; menu CHỈ mở bằng chuột phải, neo tại vị trí con
 * trỏ qua một trigger ẩn 1px — KHÔNG bọc row trong DropdownMenuTrigger vì
 * Radix coi click trái vào trigger là lệnh mở menu (bug đã gặp trên production:
 * bấm tin nhắn ra menu thay vì mở chat).
 */
export default function ConversationRow({ conv, saleAction, active, onSelect, onTogglePin, onToggleMute, onToggleUnread, onLinkCrm }: Props) {
  const subColor = conv.subTone ? toneOf(conv.subTone).fg : 'hsl(210 10% 50%)';
  const hasMenu = !!(onTogglePin || onToggleMute || onToggleUnread || onLinkCrm);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const showUnreadDot = conv.markedUnread && conv.unread === 0;

  return (
    <>
      <div
        onClick={() => onSelect(conv.id)}
        onContextMenu={hasMenu ? (e) => { e.preventDefault(); setMenuPos({ x: e.clientX, y: e.clientY }); } : undefined}
        style={{
          display: 'flex',
          gap: 11,
          padding: '12px 16px',
          cursor: 'pointer',
          background: active ? 'hsl(152 30% 96%)' : 'transparent',
          borderLeft: active ? `3px solid ${EMERALD}` : '3px solid transparent',
          borderBottom: '1px solid hsl(210 20% 95%)',
        }}
      >
        <div style={{ position: 'relative', flex: 'none' }}>
          <ZaloAvatar url={conv.avatarUrl} initials={conv.initials} tone={conv.tone} size={46} fontSize={15} />
          {conv.online && (
            <span style={{ position: 'absolute', bottom: 0, right: 0, width: 13, height: 13, borderRadius: '50%', background: 'hsl(142 71% 45%)', border: '2.5px solid #fff' }} />
          )}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
              <span style={{ fontSize: 14, fontWeight: active ? 700 : 600, color: active ? 'hsl(160 30% 12%)' : 'hsl(160 30% 18%)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{conv.name}</span>
              {conv.pinned && <Pin size={12} color={EMERALD} style={{ flex: 'none' }} />}
              {conv.muted && <BellOff size={12} color="hsl(210 10% 55%)" style={{ flex: 'none' }} />}
            </span>
            <span style={{ fontSize: 11, color: 'hsl(210 10% 50%)', flex: 'none' }}>{conv.time}</span>
          </div>
          <div style={{ fontSize: 11.5, color: subColor, fontWeight: conv.subTone ? 600 : 400, margin: '1px 0 2px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {[conv.workBuilding, conv.peerName !== conv.name && conv.peerName, conv.sub].filter(Boolean).join(' · ')}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 12.5, color: 'hsl(210 10% 45%)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{conv.preview}</span>
            <GroupSaleButton conv={conv} action={saleAction} />
            {conv.unread > 0 && (
              <span style={{ marginLeft: 'auto', background: EMERALD, color: '#fff', fontSize: 11, fontWeight: 700, minWidth: 18, height: 18, padding: '0 5px', borderRadius: 9, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>{conv.unread}</span>
            )}
            {showUnreadDot && (
              <span title="Đã đánh dấu chưa đọc" style={{ marginLeft: conv.unread > 0 ? undefined : 'auto', width: 9, height: 9, borderRadius: '50%', background: EMERALD, flex: 'none' }} />
            )}
            {conv.listTag && (
              <span style={tagStyle(conv.listTag.t, { fontSize: '10px', padding: '2px 7px', borderRadius: '7px', flex: 'none', marginLeft: (conv.unread > 0 || showUnreadDot) ? undefined : 'auto' })}>{conv.listTag.l}</span>
            )}
          </div>
        </div>
      </div>

      {hasMenu && menuPos && (
        <DropdownMenu open onOpenChange={(v) => { if (!v) setMenuPos(null); }}>
          <DropdownMenuTrigger asChild>
            {/* trigger ẩn 1px neo menu tại vị trí chuột phải — không nhận click */}
            <span aria-hidden style={{ position: 'fixed', left: menuPos.x, top: menuPos.y, width: 1, height: 1, pointerEvents: 'none' }} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            {onTogglePin && (
              <DropdownMenuItem onClick={() => { setMenuPos(null); onTogglePin(conv); }}>
                <Pin className="mr-2 h-4 w-4" />
                {conv.pinned ? 'Bỏ ghim' : 'Ghim hội thoại'}
              </DropdownMenuItem>
            )}
            {onToggleMute && (
              <DropdownMenuItem onClick={() => { setMenuPos(null); onToggleMute(conv); }}>
                <BellOff className="mr-2 h-4 w-4" />
                {conv.muted ? 'Bật thông báo' : 'Tắt thông báo'}
              </DropdownMenuItem>
            )}
            {onToggleUnread && (
              <DropdownMenuItem onClick={() => { setMenuPos(null); onToggleUnread(conv); }}>
                {conv.markedUnread ? <MailCheck className="mr-2 h-4 w-4" /> : <MailPlus className="mr-2 h-4 w-4" />}
                {conv.markedUnread ? 'Bỏ đánh dấu chưa đọc' : 'Đánh dấu chưa đọc'}
              </DropdownMenuItem>
            )}
            {onLinkCrm && !conv.isGroup && (
              <DropdownMenuItem onClick={() => { setMenuPos(null); onLinkCrm(conv); }}>
                <Link2 className="mr-2 h-4 w-4" />
                Gắn hồ sơ CRM…
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
}
