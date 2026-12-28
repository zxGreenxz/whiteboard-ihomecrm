import { useMemo } from 'react';
import clsx from 'clsx';
import { useSignedMediaUrl } from '@/hooks/chat-zalo/useSignedMediaUrl';
import { useMediaThuLai } from '@/hooks/chat-zalo/useMediaThuLai';
import { plainLabel, segmentText, type TextPiece } from './messageText';
import type { ZaloReply } from './types';

/** Ảnh nhỏ của tin được trích. Ảnh hỏng thì thôi, chữ trích vẫn còn. */
function QuotePhoto({ raw }: { raw: string }) {
  const { src, loi, onError } = useMediaThuLai(useSignedMediaUrl(raw));
  return src && !loi ? <img referrerPolicy="no-referrer" loading="lazy" src={src} alt="" onError={onError} /> : null;
}

/** Tin được trả lời: vạch xanh, tên người viết và một dòng nội dung. */
export function Quote({ name, text, image }: ZaloReply) {
  return (
    <span className="trich">
      {image && <QuotePhoto raw={image} />}
      <span><b>{name}</b><span className="cat">{plainLabel(text)}</span></span>
    </span>
  );
}

const pieces = (parts: TextPiece[]) => parts.map((part, index) => part.hit ? <mark key={index} className="to">{part.text}</mark> : part.text);

interface Props {
  text: string;
  reply?: ZaloReply;
  /** Chữ đang tìm trong cuộc chat. */
  term?: string;
  /** Đang đứng ở tin này khi tìm: tô đậm hơn các tin trúng khác. */
  current?: boolean;
  /** Tên có thể được nhắc bằng @, để tô riêng trong nhóm. */
  names?: readonly string[];
}

/** Bong bóng chữ: link bấm được, lời nhắc tên và chữ đang tìm được tô. */
export default function MessageBubble({ text, reply, term, current, names }: Props) {
  const segments = useMemo(() => segmentText(text, { term, names }), [text, term, names]);
  const hit = segments.some(segment => segment.pieces.some(piece => piece.hit));
  return (
    <div className={clsx('bong', hit && 'trung', hit && current && 'day')}>
      {reply && <Quote {...reply} />}
      {segments.map((segment, index) => segment.kind === 'link'
        ? <a key={index} className="lk" href={segment.href} target="_blank" rel="noopener noreferrer">{pieces(segment.pieces)}</a>
        : <span key={index} className={segment.kind === 'mention' ? 'nhac' : undefined}>{pieces(segment.pieces)}</span>)}
    </div>
  );
}
