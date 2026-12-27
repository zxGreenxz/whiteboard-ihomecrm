/** Mảnh nhỏ dùng ở nhiều màn của trang link cho sale. */
import { Check, Copy, Tag } from 'lucide-react';
import type { Room } from '../sampleData';
import { isOffered, roomKey } from './offers';
import { priceText, saleGroup, statusText } from './roomWords';

export function PriceText({ room }: { room: Room }) {
  return room.price > 0
    ? <span className="sl-price">{priceText(room.price)} <small>triệu/tháng</small></span>
    : <span className="sl-price">Hỏi giá</span>;
}

export const StatusBadge = ({ room }: { room: Room }) => <span className={`sl-badge ${saleGroup(room)}`}>{statusText(room)}</span>;

export const DealLine = ({ text }: { text: string }) => (
  <span className="sl-fact sl-deal"><Tag /><span>{text}</span></span>
);

export function CopyButton({ copied, onClick, className = 'sl-outline' }: { copied: boolean; onClick: () => void; className?: string }) {
  return (
    <button type="button" className={`sl-btn ${className} ${copied ? 'sl-done' : ''}`} onClick={onClick}>
      {copied ? <Check /> : <Copy />}{copied ? 'Đã chép' : 'Chép tin'}
    </button>
  );
}

/** Các phòng của một tầng: phòng đang chào bấm được, phòng đã thuê chỉ để biết vị trí. */
export function FloorRooms({ rooms, current, onRoom }: { rooms: Room[]; current: string; onRoom: (key: string) => void }) {
  return (
    <div className="sl-floor-rooms">
      {rooms.map((room) => {
        if (room.id === current) return <span key={room.id} className="sl-room-no here" aria-current="true">{room.code}</span>;
        if (!isOffered(room)) return <span key={room.id} className="sl-room-no">{room.code}</span>;
        return (
          <button key={room.id} type="button" className={`sl-room-no ${saleGroup(room)}`}
            aria-label={`Xem phòng ${room.code}, ${statusText(room)}`} onClick={() => onRoom(roomKey(room))}>
            {room.code}
          </button>
        );
      })}
    </div>
  );
}
