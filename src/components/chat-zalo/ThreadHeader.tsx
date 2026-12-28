import { ChevronLeft, Ellipsis, History, Phone, Search, UserRound } from 'lucide-react';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { localPhone, spacedPhone } from '@/lib/vnPhone';
import type { ZaloConversation } from './types';
import Ic from './ui/Ic';
import { menuUnder, type MenuAt } from './ui/menuAt';
import { PersonName } from './ui/bits';
import { useChatPlates } from './ui/plates';
import ZaloAvatar from './ZaloAvatar';

interface Props {
  conv: ZaloConversation;
  /** Số gọi được: số trên Zalo, không có thì số trong hồ sơ khách. */
  phoneNumber?: string | null;
  onBack: () => void;
  onProfile: () => void;
  /** Máy tính khung hẹp: cột hồ sơ đang mở đè lên cuộc chat. */
  profileOpen?: boolean;
  onSearch: () => void;
  onHistory?: () => void;
  onMenu: (at: MenuAt) => void;
}

/** Đầu khung chat: đang nhắn với ai, gọi, tìm, và các việc với cuộc chat này. */
export default function ThreadHeader({ conv, phoneNumber, onBack, onProfile, profileOpen, onSearch, onHistory, onMenu }: Props) {
  const phone = usePhoneViewport();
  const { plate, describe } = useChatPlates();
  const { name, tag } = plate(conv);
  const call = phoneNumber && `tel:${localPhone(phoneNumber)}`;
  const avatar = <ZaloAvatar url={conv.avatarUrl} initials={conv.initials} tone={conv.tone} size={40} fontSize={14} />;
  const more = <button type="button" className="nb" aria-label="Việc với cuộc chat này" onClick={event => onMenu(menuUnder(event.currentTarget))}><Ic icon={Ellipsis} /></button>;
  if (phone) {
    return (
      <div className="tieude dau-nay">
        <button type="button" className="nb" aria-label="Về danh sách" onClick={onBack}><Ic icon={ChevronLeft} /></button>
        <button type="button" className="ai" onClick={onProfile}>{avatar}<span className="gi"><PersonName name={name} tag={tag} /><span className="phu cat">{describe(conv)}</span></span></button>
        {call && <a className="nb xanh" href={call} aria-label="Gọi điện"><Ic icon={Phone} /></a>}
        {more}
      </div>
    );
  }
  return (
    <div className="dau-chat">
      <button type="button" className="nb nut-lui" aria-label="Về danh sách" onClick={onBack}><Ic icon={ChevronLeft} /></button>
      <div className="ai">{avatar}<span className="gi"><PersonName name={name} tag={tag} /><span className="phu cat">{describe(conv)}</span></span></div>
      {call && <a className="nv" href={call} title={`Gọi ${spacedPhone(phoneNumber)}`}><Ic icon={Phone} size="sm" />Gọi</a>}
      <button type="button" className="nv" title="Tìm trong cuộc chat" onClick={onSearch}><Ic icon={Search} size="sm" />Tìm tin</button>
      {onHistory && <button type="button" className="nv" title="Lịch sử đã lưu" onClick={onHistory}><Ic icon={History} size="sm" />Lịch sử</button>}
      <button type="button" className="nv nut-tt" title="Hồ sơ" aria-pressed={!!profileOpen} onClick={onProfile}><Ic icon={UserRound} size="sm" />Hồ sơ</button>
      {more}
    </div>
  );
}
