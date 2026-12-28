import { memo, useState, type ReactNode } from 'react';
import { Ellipsis, Phone, PhoneMissed, TriangleAlert } from 'lucide-react';
import clsx from 'clsx';
import AlbumMessage from './AlbumMessage';
import FileMessage from './FileMessage';
import { HoverBar } from './MessageActions';
import MessageBubble from './MessageBubble';
import { messageJobs, type MessageHandlers } from './messageJobs';
import { captionOf } from './messageText';
import StickerMessage from './StickerMessage';
import { messagesOf, type MessageItem } from './threadItems';
import type { MsgTick, ZaloMessage } from './types';
import Ic from './ui/Ic';
import { menuUnder, type MenuAt } from './ui/menuAt';
import VideoMessage from './VideoMessage';
import VoiceMessage from './VoiceMessage';
import ZaloAvatar from './ZaloAvatar';
import ZaloCardView from './ZaloCardView';

const TICK: Record<Exclude<MsgTick, 'failed'>, string> = { seen: 'Đã xem', sent: 'Đã gửi', pending: 'Đang gửi' };

interface Props {
  item: MessageItem;
  isGroup: boolean;
  phone: boolean;
  handlers: MessageHandlers;
  /** Số của khách trong cuộc chat riêng, để gọi lại hoặc mở đúng cuộc chat trong Zalo. */
  peerPhone?: string;
  /** Chữ thay ảnh đại diện của khách trong cuộc chat riêng, để giống hệt ở danh sách. */
  peerInitials?: string;
  names?: readonly string[];
  term?: string;
  /** Đang đứng ở tin này khi tìm trong cuộc chat. */
  current?: boolean;
  onMenu: (item: MessageItem, at: MenuAt) => void;
  onOpenPhoto: (message: ZaloMessage) => void;
}

function Body({ messages, peerPhone, names, term, current, handlers, onOpenPhoto }: Pick<Props, 'peerPhone' | 'names' | 'term' | 'current' | 'handlers' | 'onOpenPhoto'> & { messages: ZaloMessage[] }): ReactNode {
  const m = messages[0]!;
  const bubble = (text: string) => <MessageBubble text={text} reply={m.reply} term={term} current={current} names={names} />;
  if (m.recalled) return <div className="bong rut">{m.dir === 'out' ? 'Bạn đã thu hồi tin này' : 'Tin đã được thu hồi'}</div>;
  if (m.call) {
    return (
      <div className="hop">
        <span className={clsx('nho-goi', m.call === 'answered' && 'nghe-may')}><Ic icon={m.call === 'missed' ? PhoneMissed : Phone} /></span>
        <span className="gi"><b>{m.text}</b></span>
        {peerPhone && <a className="link" href={`tel:${peerPhone}`}>Gọi lại</a>}
      </div>
    );
  }
  if (!m.type) return m.card ? <>{m.reply && bubble('')}<ZaloCardView card={m.card} onMessagePhone={handlers.onMessagePhone} /></> : bubble(m.text ?? '');
  const caption = messages.map(captionOf).find(Boolean);
  return <>
    {m.type === 'image' && <AlbumMessage items={messages} phone={peerPhone} onOpen={onOpenPhoto} />}
    {m.type === 'video' && <VideoMessage m={m} phone={peerPhone} />}
    {m.type === 'voice' && <VoiceMessage m={m} phone={peerPhone} />}
    {m.type === 'file' && <FileMessage m={m} />}
    {m.type === 'sticker' && <StickerMessage m={m} />}
    {caption && bubble(caption)}
  </>;
}

/** Khung của một tin: ảnh đại diện và tên ở tin đầu lượt, cảm xúc, giờ và trạng thái ở tin cuối lượt. */
function MessageRow({ item, isGroup, phone, handlers, peerPhone, peerInitials, names, term, current, onMenu, onOpenPhoto }: Props) {
  const [over, setOver] = useState(false);
  const messages = messagesOf(item);
  const first = messages[0], last = messages[messages.length - 1];
  if (!first || !last) return null;
  if (first.type === 'sys' && !first.recalled) return <div className="he" data-tin={item.key}>{first.text}</div>;

  const mine = first.dir === 'out';
  const jobs = messageJobs(messages, handlers);
  const failed = mine && messages.some(message => message.tick === 'failed');
  const react = messages.map(message => message.react).find(Boolean);
  // Tin của mình nằm bên phải nên không cần ảnh đại diện. Điện thoại hẹp: chat riêng đã có ảnh ở đầu màn.
  const column = !mine && (isGroup || !phone);
  const name = first.sender?.name ?? 'Người gửi';
  const state = first.recalled ? (mine ? 'Chờ Zalo xác nhận' : '') : mine && last.tick && last.tick !== 'failed' ? TICK[last.tick] : '';
  return (
    <div
      className={clsx('tin', mine && 'minh', column && 'coav', !item.grouped && 'dau')} data-tin={item.key}
      onMouseEnter={phone || !jobs ? undefined : () => setOver(true)} onMouseLeave={() => setOver(false)}
    >
      {column && !item.grouped && (
        <span className="mat" role="img" aria-label={`Ảnh đại diện ${name}`} title={name}>
          <ZaloAvatar url={first.sender?.avatarUrl} initials={peerInitials || initials(name)} size={34} fontSize={12} />
        </span>
      )}
      {isGroup && !mine && !item.grouped && <span className="ai">{name}</span>}
      <div className="ruot">
        {over && jobs && <HoverBar messages={messages} jobs={jobs} onMore={at => onMenu(item, at)} />}
        <Body {...{ messages, peerPhone, names, term, current, handlers, onOpenPhoto }} />
        {jobs && (
          <button type="button" className="mo-viec" aria-haspopup="dialog" onClick={event => onMenu(item, menuUnder(event.currentTarget))}>
            <Ic icon={Ellipsis} size="sm" /><span className="chi-doc">Việc với tin này</span>
          </button>
        )}
      </div>
      {react && <span className="tim">{react}</span>}
      {!failed && (item.lastOfGroup || react) && <span className="duoi">{[last.time, state].filter(Boolean).join(' · ')}</span>}
      {failed && (jobs?.onResend
        ? <button type="button" className="guilai" onClick={() => jobs.onResend?.(messages)}><Ic icon={TriangleAlert} size="sm" /><span>Chưa gửi được. <u>Gửi lại</u></span></button>
        : <span className="guilai"><Ic icon={TriangleAlert} size="sm" />Chưa gửi được</span>)}
    </div>
  );
}

function initials(name: string): string {
  if (name.startsWith('Thành viên')) return '?';
  return name.trim().split(/\s+/).slice(-2).map(word => word[0]).join('').toUpperCase() || '?';
}

/** Mỗi lượt dữ liệu dựng lại danh sách dòng, nhưng tin không đổi thì vẫn là vật cũ: so từng tin để khỏi vẽ lại cả cuộc chat. */
function sameItem(a: MessageItem, b: MessageItem): boolean {
  if (a.key !== b.key || a.grouped !== b.grouped || a.lastOfGroup !== b.lastOfGroup) return false;
  const x = messagesOf(a), y = messagesOf(b);
  return x.length === y.length && x.every((message, index) => message === y[index]);
}

export default memo(MessageRow, (before, after) => {
  const { item: a, ...rest } = before, { item: b, ...next } = after;
  return sameItem(a, b) && (Object.keys(next) as (keyof typeof next)[]).every(key => rest[key] === next[key]);
});
