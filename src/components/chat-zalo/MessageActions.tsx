// Việc làm được với một tin: thanh nhỏ hiện khi rê chuột trên máy tính, và menu đầy đủ mở bằng giữ ngón tay, chuột phải
// hoặc nút ba chấm.
import { Copy, Download, Ellipsis, EyeOff, Forward, Reply, RotateCcw, Undo2 } from 'lucide-react';
import clsx from 'clsx';
import { copyTextWithFeedback } from '@/lib/clipboardFeedback';
import type { MessageJobs } from './messageJobs';
import { messageSummary } from './messageText';
import { saveMessages } from './saveMedia';
import type { ZaloMessage } from './types';
import Ic from './ui/Ic';
import { ChatMenu, MenuRow } from './ui/Layer';
import { menuUnder, type MenuAt } from './ui/menuAt';

const REACTIONS = [['❤️', 'Thương'], ['👍', 'Thích'], ['😆', 'Cười'], ['😮', 'Bất ngờ'], ['😢', 'Buồn'], ['😠', 'Giận']] as const;

function Reactions({ messages, onReact, before }: { messages: ZaloMessage[]; onReact: NonNullable<MessageJobs['onReact']>; before?: () => void }) {
  // Cảm xúc của chùm ảnh nằm ở tấm đang có sẵn, chưa tấm nào có thì ghi vào tấm đầu.
  const target = messages.find(message => message.react) ?? messages[0];
  if (!target) return null;
  return <>{REACTIONS.map(([emoji, name]) => {
    const on = target.react === emoji;
    return (
      <button
        key={emoji} type="button" className={clsx(on && 'chon')} aria-label={name} title={name} aria-pressed={on}
        onClick={() => { before?.(); onReact(target, on ? '' : emoji); }}
      >{emoji}</button>
    );
  })}</>;
}

/** Thanh nổi sát trên tin, chỉ có trên máy tính. Thanh gối lên bong bóng nên chuột đi lên không lọt vào khoảng trống nào. */
export function HoverBar({ messages, jobs, onMore }: { messages: ZaloMessage[]; jobs: MessageJobs; onMore: (at: MenuAt) => void }) {
  const { onReact, onReply, onShare } = jobs;
  return (
    <div className="thanh" role="group" aria-label="Việc với tin này">
      {onReact && <><Reactions messages={messages} onReact={onReact} /><i /></>}
      {onReply && <button type="button" aria-label="Trả lời" title="Trả lời" onClick={() => onReply(messages)}><Ic icon={Reply} size="sm" /></button>}
      {onShare && <button type="button" aria-label="Gửi cho người khác" title="Gửi cho người khác" onClick={() => onShare(messages)}><Ic icon={Forward} size="sm" /></button>}
      <button type="button" aria-label="Việc khác" title="Việc khác" onClick={event => onMore(menuUnder(event.currentTarget))}><Ic icon={Ellipsis} size="sm" /></button>
    </div>
  );
}

interface MenuProps {
  messages: ZaloMessage[];
  jobs: MessageJobs;
  /** Người gửi và giờ, ví dụ «Chị Hoa, 14:08». */
  who: string;
  at: MenuAt;
  onClose: () => void;
}

export function MessageMenu({ messages, jobs, who, at, onClose }: MenuProps) {
  const { onReact, onReply, onShare, onRecall, onDelete, onResend, copy, save } = jobs;
  return (
    <ChatMenu
      open onClose={onClose} at={at} label="Việc với tin này"
      phoneHeading={<span className="gi dau-tin"><span className="phu">{who}</span><span className="tom-tat">{messageSummary(messages[0]!, messages)}</span></span>}
    >
      {onReact && <div className="mats" role="group" aria-label="Thả cảm xúc"><Reactions messages={messages} onReact={onReact} before={onClose} /></div>}
      {onResend && <MenuRow icon={RotateCcw} label="Gửi lại" onSelect={() => onResend(messages)} />}
      {onReply && <MenuRow icon={Reply} label="Trả lời" onSelect={() => onReply(messages)} />}
      {copy && <MenuRow icon={Copy} label="Chép chữ" onSelect={() => { void copyTextWithFeedback(copy, 'nội dung tin'); }} />}
      {save && <MenuRow icon={Download} label="Lưu về máy" onSelect={() => { void saveMessages(messages); }} />}
      {onShare && <MenuRow icon={Forward} label="Gửi cho người khác" onSelect={() => onShare(messages)} />}
      {onRecall && <MenuRow icon={Undo2} label="Thu hồi ở cả hai phía" danger onSelect={() => onRecall(messages)} />}
      {onDelete && <MenuRow icon={EyeOff} label="Xoá ở phía bạn" onSelect={() => onDelete(messages)} />}
    </ChatMenu>
  );
}
