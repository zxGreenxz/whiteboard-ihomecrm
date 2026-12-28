import { useState } from 'react';
import { UserRound } from 'lucide-react';
import { copyTextWithFeedback } from '@/lib/clipboardFeedback';
import { spacedPhone } from '@/lib/vnPhone';
import { tenTrang } from '@/lib/zaloContent';
import { contactPhone } from './messageText';
import type { ZaloCard } from './types';
import Ic from './ui/Ic';

interface Props {
  card: ZaloCard;
  /** Nhắn cho số trong danh thiếp; bỏ trống khi không có quyền nhắn. */
  onMessagePhone?: (phone: string) => void;
}

/**
 * Tin dạng thẻ: link có ảnh xem trước, danh thiếp, thẻ khác. Ảnh nhỏ là link máy chủ Zalo nên có thể đã hết hạn,
 * hỏng thì bỏ ảnh, không để ảnh vỡ.
 */
export default function ZaloCardView({ card, onMessagePhone }: Props) {
  const [broken, setBroken] = useState(false);
  const photo = card.thumb && !broken
    ? <img className="f" referrerPolicy="no-referrer" loading="lazy" src={card.thumb} alt="" onError={() => setBroken(true)} /> : null;

  if (card.kind === 'contact') {
    const phone = contactPhone(card);
    const head = <>
      {photo ?? <span className="f trong-f"><Ic icon={UserRound} /></span>}
      <span className="gi"><b>{card.title || 'Danh thiếp Zalo'}</b>{phone ? <span className="so">{spacedPhone(phone)}</span> : card.title && <span className="phu">Danh thiếp Zalo</span>}</span>
    </>;
    return (
      <div className="danh">
        {card.href ? <a className="d1" href={card.href} target="_blank" rel="noopener noreferrer">{head}</a> : <div className="d1">{head}</div>}
        {phone && (
          <div className="d2" style={onMessagePhone ? undefined : { gridTemplateColumns: '1fr' }}>
            {onMessagePhone && <button type="button" onClick={() => onMessagePhone(phone)}>Nhắn tin</button>}
            <button type="button" onClick={() => { void copyTextWithFeedback(phone, `số của ${card.title || 'người này'}`); }}>Chép số</button>
          </div>
        )}
      </div>
    );
  }

  const site = tenTrang(card.href);
  const title = card.title || card.description || site || 'Tin dạng thẻ';
  const body = <>
    {photo}
    <span><b>{title}</b>{card.title && card.description && <small>{card.description}</small>}{site && site !== title && <small className="trang">{site}</small>}</span>
  </>;
  return card.href
    ? <a className="lienket" href={card.href} target="_blank" rel="noopener noreferrer">{body}</a>
    : <div className="lienket">{body}</div>;
}
