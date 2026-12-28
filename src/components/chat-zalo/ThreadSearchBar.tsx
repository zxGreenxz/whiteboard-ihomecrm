import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { searchableText } from './messageText';
import { normalizeVn } from './threadItems';
import type { ZaloMessage } from './types';
import Ic from './ui/Ic';

export interface Found { term: string; /** Tin đang đứng. */ id: string | null }

interface Props {
  messages: readonly ZaloMessage[];
  onFind: (found: Found) => void;
  onClose: () => void;
}

/** Tìm trong những tin đã tải, gõ không dấu cũng ra. Kết quả đếm từ tin mới nhất ngược về trước. */
export default function ThreadSearchBar({ messages, onFind, onClose }: Props) {
  const [term, setTerm] = useState('');
  // Nhớ mã tin đang đứng chứ không nhớ số thứ tự, để khách nhắn thêm một tin trúng chữ thì chỗ đang xem không bị đổi.
  const [at, setAt] = useState<string | null>(null);
  const texts = useMemo(() => messages.flatMap(message => message.id ? [{ id: message.id, text: normalizeVn(searchableText(message)) }] : []).reverse(), [messages]);
  const needle = normalizeVn(term).trim();
  const hits = useMemo(() => needle ? texts.filter(({ text }) => text.includes(needle)).map(({ id }) => id) : [], [texts, needle]);
  const index = Math.max(0, at === null ? 0 : hits.indexOf(at));
  const id = hits[index] ?? null;
  useEffect(() => { setAt(id); onFind({ term: term.trim(), id }); }, [id, term, onFind]);

  const step = (by: number) => { if (hits.length) setAt(hits[(index + by + hits.length) % hits.length] ?? null); };
  return (
    <div className="tim-chat" role="search">
      <input
        type="text" autoFocus value={term} aria-label="Tìm trong cuộc chat" placeholder="Tìm trong cuộc chat" autoComplete="off" enterKeyHint="search"
        onChange={event => setTerm(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape') onClose();
          else if (event.key === 'Enter') { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
        }}
      />
      <span className="dem-tim" role="status">{needle && (hits.length ? `${index + 1}/${hits.length}` : 'Không thấy')}</span>
      <button type="button" className="nb" aria-label="Tin cũ hơn" disabled={hits.length < 2} onClick={() => step(1)}><Ic icon={ChevronUp} size="sm" /></button>
      <button type="button" className="nb" aria-label="Tin mới hơn" disabled={hits.length < 2} onClick={() => step(-1)}><Ic icon={ChevronDown} size="sm" /></button>
      <button type="button" className="nb" aria-label="Đóng tìm" onClick={onClose}><Ic icon={X} size="sm" /></button>
    </div>
  );
}
