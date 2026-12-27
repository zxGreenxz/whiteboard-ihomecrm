/** Danh sách phòng đang chào: đầu trang, bộ lọc, các nhóm phòng, thanh liên hệ. */
import { Fragment } from 'react';
import { ChevronDown, FileText, MessageCircle, Phone, Search, Sheet as TableIcon, WifiOff } from 'lucide-react';
import { useSlowFlag } from '@/components/loading/LoadingState';
import { useTrack } from '../useTracking';
import { roomKey, type Offer } from './offers';
import { RoomCard } from './RoomCard';
import { ANY_PRICE, areaName, byDateThenPrice, PRICE_RANGES, SALE_GROUPS, saleGroup, type PriceRange } from './roomWords';

export interface Filters {
  areas: string[];
  area: string;
  range: PriceRange;
  setArea: (area: string) => void;
  setRange: (id: string) => void;
  /** Số phòng nếu đổi một trong hai bộ lọc, giữ bộ lọc kia. */
  count: (area: string, range: PriceRange) => number;
}

const Chip = ({ on, name, count, onClick }: { on: boolean; name: string; count?: number; onClick: () => void }) => (
  <button type="button" className={`sl-chip ${on ? 'on' : ''}`} aria-pressed={on} onClick={onClick}>{name}{count !== undefined && <b>{count}</b>}</button>
);

export function Header({ wide, total, filters, onList, onPrice }: {
  wide: boolean;
  /** undefined: danh sách chưa về. */
  total?: number;
  filters: Filters;
  onList?: () => void;
  onPrice: () => void;
}) {
  const { areas, area, range, count } = filters;
  const known = total !== undefined;
  return (
    <header className="sl-head">
      <div className="sl-head-row">
        <h1 className="sl-title" aria-label={known ? `Còn ${total} phòng` : undefined}>{!known ? 'Phòng trống' : wide ? `Còn ${total} phòng` : `Còn ${total}P`}</h1>
        {!wide && onList && <button type="button" className="sl-list-button" aria-haspopup="dialog" onClick={onList}><TableIcon />DS TỔNG</button>}
        {!wide && known && (
          <button type="button" className={`sl-price-button ${range === ANY_PRICE ? '' : 'on'}`} aria-haspopup="dialog" onClick={onPrice}>{range.short}<ChevronDown /></button>
        )}
      </div>
      {known && (areas.length > 1 || wide) && (
        <div className="sl-filters">
          {areas.length > 1 && ['', ...areas].map((name) => (
            <Chip key={name} on={area === name} name={name || 'Tất cả'} count={wide ? count(name, range) : undefined} onClick={() => filters.setArea(name)} />
          ))}
          {wide && areas.length > 1 && <span className="sl-split" />}
          {wide && PRICE_RANGES.map((option) => (
            <Chip key={option.id} on={range === option} name={option.name} count={count(area, option)} onClick={() => filters.setRange(option.id)} />
          ))}
        </div>
      )}
    </header>
  );
}

/** Danh sách chưa về. Khối xám hiện sau 0,3 giây, quá 8 giây mới báo mạng chậm. */
export function Waiting({ onRetry }: { onRetry: () => void }) {
  const slow = useSlowFlag(true);
  return (
    <div role="status">
      <span className="sr-only">Đang tải danh sách phòng…</span>
      {slow && <p className="sl-strip-note"><span>Mạng đang chậm, vẫn đang tải.</span><button type="button" onClick={onRetry}>Thử lại</button></p>}
      <div className="sl-grid sl-waiting ld-appear" aria-hidden="true">
        {[1, 2, 3, 4].map((card) => (
          <div key={card} className="sl-card"><i className="photo" /><i className="price" /><i className="name" /><i className="line" /><i className="button" /></div>
        ))}
      </div>
    </div>
  );
}

export function LoadFailed({ hotline, busy, onRetry }: { hotline: string; busy: boolean; onRetry: () => void }) {
  return (
    <div className="sl-empty" role="alert">
      <WifiOff />
      <h2>Chưa tải được danh sách phòng</h2>
      <p>Kiểm tra mạng rồi bấm Thử lại.{hotline && ' Cần gấp thì gọi admin ở thanh dưới.'}</p>
      <button type="button" className="sl-btn sl-main" disabled={busy} onClick={onRetry}>Thử lại</button>
    </div>
  );
}

function NoMatch({ filters: { area, range, setArea, setRange } }: { filters: Filters }) {
  return (
    <div className="sl-empty">
      <Search />
      <h2>Chưa có phòng {range.name.toLocaleLowerCase('vi-VN')}{area && ` ở ${area}`}</h2>
      <button type="button" className="sl-btn sl-main" onClick={() => setRange(ANY_PRICE.id)}>Xem mọi giá{area && ` ở ${area}`}</button>
      {area && <button type="button" className="sl-btn sl-outline" onClick={() => setArea('')}>Xem mọi khu vực</button>}
    </div>
  );
}

interface GroupsProps {
  offers: Offer[];
  filters: Filters;
  /** Giờ danh sách về lần gần nhất. */
  time: string;
  copied: string;
  onOpen: (key: string) => void;
  onSave: (offer: Offer) => void;
  onCopy: (offer: Offer) => void;
}

export function Groups({ offers, filters, time, copied, onOpen, onSave, onCopy }: GroupsProps) {
  const { area, range } = filters;
  const shown = offers.filter((offer) => (!area || areaName(offer.building.district) === area) && range.test(offer.room.price));
  if (!offers.length) return <div className="sl-empty"><Search /><h2>Hiện chưa có phòng trống</h2></div>;
  if (!shown.length) return <NoMatch filters={filters} />;
  let before = 0;
  return (
    <>
      {SALE_GROUPS.map(({ id, name }) => {
        const group = shown.filter(({ room }) => saleGroup(room) === id).sort((a, b) => byDateThenPrice(a.room, b.room));
        if (!group.length) return <Fragment key={id} />;
        const first = !before;
        before += group.length;
        return (
          <section key={id}>
            <h2 className="sl-group">{name} <small>{group.length} phòng</small>{first && <small className="sl-time">Cập nhật {time}</small>}</h2>
            <div className="sl-grid">
              {group.map((offer) => {
                const key = roomKey(offer.room);
                return <RoomCard key={offer.room.id} offer={offer} copied={copied === key}
                  onOpen={() => onOpen(key)} onSave={() => onSave(offer)} onCopy={() => onCopy(offer)} />;
              })}
            </div>
          </section>
        );
      })}
    </>
  );
}

/** Điện thoại: thanh dưới. Máy tính: các nút ở góc trên bên phải. */
export function ContactBar({ wide, hotline, onDeposit, onList }: { wide: boolean; hotline: string; onDeposit: () => void; onList?: () => void }) {
  const track = useTrack();
  const clicked = (channel: 'call' | 'zalo') => track.track('contact_click', { metadata: { channel, is_pass: false } });
  return (
    <nav className="sl-bar" aria-label="Liên hệ và giấy tờ">
      {hotline && <a href={`tel:${hotline}`} onClick={() => clicked('call')}><Phone />Gọi admin</a>}
      {hotline && <a href={`https://zalo.me/${hotline}`} target="_blank" rel="noopener noreferrer" onClick={() => clicked('zalo')}><MessageCircle className="zalo" />Nhắn Zalo</a>}
      <button type="button" onClick={onDeposit}><FileText />Giấy cọc</button>
      {wide && onList && <button type="button" aria-haspopup="dialog" onClick={onList}><TableIcon />DS TỔNG</button>}
    </nav>
  );
}
