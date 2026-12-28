import { X } from 'lucide-react';
import { Quote } from '../MessageBubble';
import { inSentence } from '../roomTag';
import type { ZaloReply } from '../types';
import Ic from '../ui/Ic';

/** Tin đang được trả lời, nằm ngay trên ô soạn. Bỏ trống `onCancel` khi ô soạn đang khoá. */
export default function ReplyBar({ reply, onCancel }: { reply: ZaloReply; onCancel?: () => void }) {
  return (
    <div className="traloi">
      <Quote {...reply} name={`Trả lời ${reply.name === 'Bạn' ? 'chính bạn' : inSentence(reply.name)}`} />
      {onCancel && <button type="button" className="nb" aria-label="Bỏ trả lời" onClick={onCancel}><Ic icon={X} size="sm" /></button>}
    </div>
  );
}
