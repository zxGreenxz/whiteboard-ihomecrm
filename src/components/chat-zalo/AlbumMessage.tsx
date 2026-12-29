import { Image as ImageIcon, ImageOff } from 'lucide-react';
import { laTinCu, linkMediaAnToan, nhanMediaLoi } from '@/lib/zaloContent';
import { useSignedMediaUrl } from '@/hooks/chat-zalo/useSignedMediaUrl';
import { useMediaThuLai } from '@/hooks/chat-zalo/useMediaThuLai';
import BrokenMedia from './BrokenMedia';
import type { ZaloMessage } from './types';
import Ic from './ui/Ic';

const SHOWN = 4;

interface Props {
  items: ZaloMessage[];
  phone?: string;
  onOpen: (message: ZaloMessage) => void;
}

/** Một hoặc nhiều ảnh gửi liền nhau: 1 ảnh to, 2 và 3 ảnh một hàng, từ 4 ảnh xếp hai hàng và ghi số ảnh còn lại. */
export default function AlbumMessage({ items, phone, onOpen }: Props) {
  const shown = items.slice(0, SHOWN);
  const more = items.length - shown.length;
  if (items.length === 1 && items[0]) return <Photo message={items[0]} label="Xem ảnh" alone phone={phone} onOpen={onOpen} />;
  return (
    <div className={`anh n${shown.length}`}>
      {shown.map((message, index) => (
        <Photo
          key={message.id ?? message.cliId ?? index} message={message} label={`Xem ảnh ${index + 1} trong ${items.length}`}
          more={index === SHOWN - 1 && more > 0 ? `+${more}` : undefined} onOpen={onOpen}
        />
      ))}
    </div>
  );
}

function Photo({ message, label, alone, more, phone, onOpen }: {
  message: ZaloMessage; label: string; alone?: boolean; more?: string; phone?: string; onOpen: Props['onOpen'];
}) {
  // Ảnh công ty gửi nằm trong kho riêng tư, phải ký mới xem được; ảnh khách gửi là link Zalo dùng thẳng.
  const url = useSignedMediaUrl(message.localUrl || message.mediaUrl);
  const { src, loi: broken, onError } = useMediaThuLai(url);
  if (alone && broken) return <BrokenMedia kind="image" message={message} url={url} phone={phone} />;
  const link = linkMediaAnToan(url);
  const cell = (
    <button
      type="button" aria-label={label} title={broken ? nhanMediaLoi('image', message.mediaUrl, message.createdAt) : undefined}
      // Ô hỏng mở thẳng link ở trang riêng. Ô «+N» vẫn mở khung xem ảnh vì người bấm muốn xem các ảnh còn lại.
      onClick={() => { if (broken && link && !more) window.open(link, '_blank', 'noopener,noreferrer'); else onOpen(message); }}
    >
      {src && !broken
        ? <img referrerPolicy="no-referrer" loading="lazy" src={src} alt="" onError={onError} />
        : <span className="anh-trong"><Ic icon={broken ? ImageOff : ImageIcon} />{broken && !more && <small>{laTinCu(message.createdAt) ? 'Có thể đã mất' : 'Bấm để mở'}</small>}</span>}
      {more && <b>{more}</b>}
    </button>
  );
  return alone ? <div className="anh n1">{cell}</div> : cell;
}
