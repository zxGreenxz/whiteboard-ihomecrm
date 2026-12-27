import { useEffect, useState, type RefObject } from 'react';
import { Banknote, Calendar, Download, ImageOff } from 'lucide-react';
import type { Room } from '../sampleData';
import { useRoomImpression } from '../useTracking';
import { roomPhotos, type Offer } from './offers';
import { CopyButton, DealLine, PriceText, StatusBadge } from './parts';
import { areaName, dealText, featureText, passContact, placeText, priceText, roomTitle, salePay, statusText } from './roomWords';

/**
 * Thẻ cách khung danh sách chưa tới nửa màn thì mới tải ảnh. Giao cho trình duyệt tự lo thì Chrome tải trước 24 ảnh, Safari
 * tải hết: mạng yếu phải đợi cả chục giây mới thấy ảnh phòng đầu.
 */
function useNear(card: RefObject<HTMLElement>): boolean {
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const element = card.current;
    if (near || !element) return;
    const watch = new IntersectionObserver(
      (entries) => { if (entries.some((entry) => entry.isIntersecting)) setNear(true); },
      { root: element.closest('.sl-list'), rootMargin: '50% 0px' },
    );
    watch.observe(element);
    return () => watch.disconnect();
  }, [card, near]);
  return near;
}

/** Ảnh bìa, một ảnh giữa và ảnh cuối: đủ thấy phòng mà không phải tải cả bộ. Ảnh bìa về xong mới tới hai ảnh nhỏ. */
function Collage({ room, near }: { room: Room; near: boolean }) {
  const [covered, setCovered] = useState(false);
  const photos = roomPhotos(room);
  const last = photos.length - 1;
  const shown = last < 3 ? photos : [photos[0], photos[Math.floor(last / 2)], photos[last]];
  const onCover = () => setCovered(true);
  return (
    <span className={`sl-photos n${shown.length}`}>
      {shown.map((src, index) => (near && (covered || !index)
        ? <img key={src} src={src} decoding="async" alt={index ? '' : `Ảnh phòng ${room.code}, toà ${room.buildingName}`} onLoad={onCover} onError={onCover} />
        : <i key={src} />))}
      {!shown.length && <span className="sl-no-photo"><ImageOff />Chưa có ảnh</span>}
      {last >= 3 && <span className="sl-more">+{photos.length - 3}</span>}
      <StatusBadge room={room} />
    </span>
  );
}

interface Props {
  offer: Offer;
  copied: boolean;
  onOpen: () => void;
  onSave: () => void;
  onCopy: () => void;
}

export function RoomCard({ offer: { room, building }, copied, onOpen, onSave, onCopy }: Props) {
  const card = useRoomImpression<HTMLElement>(room);
  const near = useNear(card);
  const photos = roomPhotos(room).length;
  const deal = dealText(room);
  const pay = salePay(room, building).line;
  const contact = passContact(room, building);
  const price = room.price > 0 ? `${priceText(room.price)} triệu/tháng` : 'hỏi giá';
  return (
    <article ref={card} className="sl-card">
      <button type="button" className="sl-open" aria-label={`Xem ${roomTitle(room)}, ${price}, ${statusText(room)}`} onClick={onOpen}>
        <Collage room={room} near={near} />
        <span className="sl-words">
          <span className="sl-row"><PriceText room={room} /><span className="sl-area">{areaName(building.district)}</span></span>
          <span className="sl-name">{roomTitle(room)}</span>
          <span className="sl-sub">{placeText(room.buildingAddr)}</span>
          <span className="sl-sub">{featureText(room, building)}</span>
          {deal && <DealLine text={deal} />}
          {pay && <span className="sl-fact sl-pay"><Banknote /><span>{pay}</span></span>}
          {contact && <span className="sl-fact sl-pay"><Calendar /><span>{contact.title}</span></span>}
        </span>
      </button>
      <div className="sl-actions">
        {photos > 0 && <button type="button" className="sl-btn sl-main" onClick={onSave}><Download /><span>Tải {photos} ảnh</span></button>}
        <CopyButton copied={copied} onClick={onCopy} />
      </div>
    </article>
  );
}
