import { FileText, MapPin } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTrack } from '../useTracking';
import { isOffered, roomEvent, type Offer } from './offers';
import { DealLine, FloorRooms, PriceText, StatusBadge } from './parts';
import {
  amenitiesText, dealText, featureText, houseRules, monthlyCosts, noteText, passContact, placeWithArea, roomTitle, salePay,
} from './roomWords';

const digits = (phone: string) => phone.replace(/\D/g, '');

function routeLink({ room, building }: Offer): string {
  const own = building.mapUrl ?? '';
  return /^https?:\/\//i.test(own) ? own : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(room.buildingAddr)}`;
}

/** Hẹn xem phòng khách đang nhờ sang lại: gọi khách hoặc quản lý toà. */
function VisitBox({ offer }: { offer: Offer }) {
  const track = useTrack();
  const contact = passContact(offer.room, offer.building);
  if (!contact) return null;
  const phone = digits(contact.phone);
  const clicked = (channel: 'call' | 'zalo') =>
    track.track('contact_click', { ...roomEvent(offer.room), metadata: { channel, is_pass: true } });
  return (
    <div className="sl-box">
      <h3>{contact.title}</h3>
      <p className="sl-sub">{[contact.name, contact.phone].filter(Boolean).join(' · ')}</p>
      {phone && (
        <div className="sl-box-buttons">
          <a className="sl-btn sl-outline" href={`tel:${phone}`} onClick={() => clicked('call')}>Gọi</a>
          <a className="sl-btn sl-outline" href={`https://zalo.me/${phone}`} target="_blank" rel="noopener noreferrer" onClick={() => clicked('zalo')}>Nhắn Zalo</a>
        </div>
      )}
    </div>
  );
}

interface Props {
  offer: Offer;
  onRoom: (key: string) => void;
  onMap: () => void;
  onDeposit: () => void;
  /** Nút của nhân viên đang đăng nhập; người ngoài không có. */
  staff?: ReactNode;
}

/** Phần chữ của màn xem phòng: giá, địa chỉ, phần của sale, chi phí, đồ trong phòng, quy định, vị trí. */
export function RoomFacts({ offer, onRoom, onMap, onDeposit, staff }: Props) {
  const { room, building } = offer;
  const track = useTrack();
  const deal = dealText(room);
  const note = noteText(room);
  const pay = salePay(room, building).rows;
  const costs = monthlyCosts(building);
  const amenities = amenitiesText(room);
  const rules = houseRules(building);
  const floor = building.rooms.filter((other) => other.floor === room.floor).sort((a, b) => a.no - b.no);
  const others = floor.filter((other) => other.id !== room.id);
  const open = others.filter(isOffered).map((other) => other.code);
  const nearby = !others.length ? '' : open.length ? ` Cùng tầng còn ${open.join(', ')}.` : ' Các phòng khác cùng tầng đã thuê.';
  return (
    <div className="sl-facts">
      <div className="sl-row middle"><PriceText room={room} /><StatusBadge room={room} /></div>
      <h2 className="sl-room-title">{roomTitle(room)}</h2>
      <p className="sl-sub">{featureText(room, building)}</p>
      {note && <p className="sl-sub">{note}</p>}
      {deal && <DealLine text={deal} />}

      <div className="sl-part sl-place">
        <p>{placeWithArea(room.buildingAddr, building.district)}</p>
        <a className="sl-btn sl-outline" href={routeLink(offer)} target="_blank" rel="noopener noreferrer"
          onClick={() => track.track('directions', roomEvent(room))}><MapPin />Chỉ đường</a>
      </div>

      <VisitBox offer={offer} />
      {pay.length > 0 && (
        <div className="sl-box">
          <h3>Phần của sale</h3>
          {pay.map(({ name, value }) => <div key={name} className="sl-box-row"><span>{name}</span><b>{value}</b></div>)}
          <p className="sl-hint">Tin chép gửi khách không có phần này.</p>
        </div>
      )}

      {costs.length > 0 && (
        <div className="sl-part"><h3>Chi phí mỗi tháng</h3>
          <div className="sl-costs">
            {costs.map(({ name, price, unit }) => <div key={name}><small>{name}</small><b>{price}</b><small>{unit}</small></div>)}
          </div>
        </div>
      )}
      {amenities && <div className="sl-part"><h3>Trong phòng có</h3><p>{amenities.charAt(0).toLocaleUpperCase('vi-VN') + amenities.slice(1)}.</p></div>}
      {rules.length > 0 && <div className="sl-part"><h3>Quy định</h3>{rules.map((rule) => <p key={rule}>{rule}</p>)}</div>}
      <div className="sl-part"><h3>Vị trí trong toà</h3>
        <p>Tầng {room.floor}, phòng {room.code}.{nearby}</p>
        <FloorRooms rooms={floor} current={room.id} onRoom={onRoom} />
        {building.floors.length > 1 && <button type="button" className="sl-link" onClick={onMap}>Xem sơ đồ cả toà</button>}
      </div>
      <div className="sl-part">
        <button type="button" className="sl-btn sl-outline big" onClick={onDeposit}><FileText />Gửi giấy cọc phòng này</button>
      </div>
      {staff}
    </div>
  );
}
