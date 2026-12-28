import { useState, type CSSProperties } from 'react';
import { CalendarDays } from 'lucide-react';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { useSavedHistory, type HistoryCursor } from '@/hooks/useZaloChat';
import { formatISODateVN, vnTodayISO } from '@/lib/vnDate';
import { ReadError, Waiting } from './infoCards';
import MessageList from './MessageList';
import { withMessageSenders } from './messageSenders';
import type { ZaloAccount, ZaloConversation, ZaloGroupMembers } from './types';
import { PersonName } from './ui/bits';
import Ic from './ui/Ic';
import { ChatScreen } from './ui/Layer';
import { useChatPlates } from './ui/plates';
import ZaloAvatar from './ZaloAvatar';
import './hoSo.css';

const STEP: CSSProperties = { minHeight: 44, padding: '0 9px', color: 'var(--xanh)' };

interface Props {
  conv: ZaloConversation;
  account?: ZaloAccount;
  members?: ZaloGroupMembers;
  contacts: ZaloConversation[];
  close: () => void;
}

/** Bản lưu tin nhắn trong CRM, mỗi trang tối đa 100 tin tới hết ngày đã chọn theo giờ Việt Nam. Chỉ để xem. */
export function SavedHistory({ conv, account, members, contacts, close }: Props) {
  const phone = usePhoneViewport();
  const { name, tag } = useChatPlates().plate(conv);
  const [day, setDay] = useState('');
  const [stack, setStack] = useState<HistoryCursor[]>([]);
  const page = useSavedHistory(conv, day, stack.at(-1));
  const next = page.data?.next;
  const messages = withMessageSenders(page.data?.rows ?? [], conv, contacts, account, members);
  const retry = () => { void page.refetch(); };
  const shownDay = day || vnTodayISO();

  return (
    <ChatScreen
      open onClose={close} title="Lịch sử đã lưu" backLabel="Về cuộc chat" whiteHead bare box="tam rong" height={780}
      subtitle={<PersonName name={name} tag={tag} />}
      lead={<ZaloAvatar url={conv.avatarUrl} initials={conv.initials} tone={conv.tone} size={40} fontSize={14} />}
      top={
        <div style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 8, ...(phone ? { padding: '4px 16px 12px' } : { padding: '6px 22px 12px', borderBottom: '1px solid var(--ke)' }) }}>
          <span className="phu den-ngay" aria-hidden="true" style={{ flex: 'none', fontSize: 13.5 }}>Đến ngày</span>
          <span className="truong so gia" style={{ flex: 1, minWidth: 0, maxWidth: 190, gap: 5, minHeight: 44, padding: '8px 9px 8px 11px', fontSize: 14 }}>
            <span aria-hidden="true">{formatISODateVN(shownDay)}</span><Ic icon={CalendarDays} size="sm" />
            {/* Ô ngày nằm trong suốt trên chữ. Máy tính chỉ mở lịch khi bấm đúng hình tờ lịch của ô, nên tự mở. */}
            <input
              type="date" aria-label="Xem tới ngày" value={shownDay} onChange={event => { setDay(event.target.value); setStack([]); }}
              onClick={phone ? undefined : event => event.currentTarget.showPicker?.()}
            />
          </span>
          <button type="button" className="nv" style={{ ...STEP, marginLeft: 'auto' }} disabled={!next} onClick={() => next && setStack([...stack, next])}>Cũ hơn</button>
          <button type="button" className="nv" style={STEP} disabled={!stack.length} onClick={() => setStack(stack.slice(0, -1))}>Mới hơn</button>
        </div>
      }
      footer={<p className="phu" role="status" style={{ fontSize: 13.5, textAlign: 'center' }}>{messages.length > 0 && `${messages.length} tin trong trang này. `}Bản lưu trong CRM, chỉ để xem.</p>}
    >
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--nen)' }}>
        {page.isError && <ReadError stale={!!page.data} what="lịch sử" error={page.error} onRetry={retry} style={{ margin: phone ? '14px 16px' : '16px 22px' }} />}
        {!page.data ? !page.isError && <Waiting label="lịch sử" onRetry={retry}><TalkSkeleton /></Waiting>
          : !messages.length ? <p className="trong-ds" role="status"><b>Chưa có tin nào</b>CRM chưa có tin trong khoảng này.</p>
          : <MessageList key={day + '/' + stack.length} conv={{ ...conv, messages }} />}
      </div>
    </ChatScreen>
  );
}

const TalkSkeleton = () => (
  <div style={{ display: 'grid', gap: 12, padding: '18px 16px' }}>
    {[58, 42, 66, 36, 50].map((width, index) => (
      <span key={width} className="xam" style={{ width: `${width}%`, height: 44, borderRadius: 18, marginLeft: index % 2 ? 'auto' : undefined }} />
    ))}
  </div>
);
