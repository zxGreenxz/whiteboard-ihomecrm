import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Download, ImageOff, Phone, Play } from 'lucide-react';
import { useTrack } from '../useTracking';
import { buildingPhone } from './hotline';
import { ImageViewer } from './ImageViewer';
import { Sheet } from './Sheet';
import { roomEvent, roomPhotos, roomVideos, type Offer } from './offers';
import { CopyButton } from './parts';
import { Photo } from './Photo';
import { RoomFacts } from './RoomFacts';
import { roomTitle } from './roomWords';

interface Props {
  offer: Offer;
  wide: boolean;
  /** Có lớp khác che lên (không tính ảnh lớn của chính phòng này). */
  covered: boolean;
  photoOpen: boolean;
  photoCovered: boolean;
  zoomed: MutableRefObject<boolean>;
  copied: boolean;
  /** Số admin chung, rỗng khi chưa có. */
  hotline: string;
  staff?: ReactNode;
  onClose: () => void;
  onOpenPhoto: () => void;
  onClosePhoto: () => void;
  onZoomed: () => void;
  onVideo: () => void;
  onSave: () => void;
  onCopy: () => void;
  onRoom: (key: string) => void;
  onMap: () => void;
  onDeposit: () => void;
}

export function RoomView(props: Props) {
  const { offer, wide, photoOpen, hotline } = props;
  const { room, building } = offer;
  const phone = buildingPhone(building, hotline);
  const track = useTrack();
  const photos = roomPhotos(room);
  const [picked, setPicked] = useState(0);
  const at = Math.min(picked, Math.max(0, photos.length - 1));
  const strip = useRef<HTMLDivElement>(null);
  const thumbs = useRef<HTMLDivElement>(null);
  const event = useRef(roomEvent(room));

  // Layout effect: lúc rời trang, bộ đo đếm gửi lượt cuối ở effect thường, lượt xem phòng phải vào trước đó.
  useLayoutEffect(() => {
    const opened = performance.now();
    const which = event.current;
    return () => track.track('room_open', { ...which, dwell_ms: performance.now() - opened });
  }, [track]);

  // Đóng ảnh lớn thì dải ảnh đứng đúng tấm vừa xem.
  useEffect(() => {
    const tile = strip.current?.children[at];
    if (!photoOpen && strip.current && tile instanceof HTMLElement) strip.current.scrollLeft = tile.offsetLeft - strip.current.offsetLeft;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photoOpen]);
  useEffect(() => { thumbs.current?.children[at]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [at]);
  // Xem ảnh lớn thì lấy sẵn hai tấm bên cạnh để vuốt là có.
  const near = photoOpen ? [photos[at - 1], photos[at + 1]].filter(Boolean).join(' ') : '';
  useEffect(() => { for (const src of near.split(' ').filter(Boolean)) new Image().src = src; }, [near]);

  const step = (by: 1 | -1) => setPicked((at + by + photos.length) % photos.length);
  const onScroll = () => {
    const row = strip.current;
    if (!row || photoOpen) return;
    const tiles = [...row.children].map((tile) => (tile as HTMLElement).offsetLeft - row.offsetLeft);
    const end = row.scrollLeft + row.clientWidth >= row.scrollWidth - 4;
    const away = (left = 0) => Math.abs(left - row.scrollLeft);
    setPicked(end ? tiles.length - 1 : tiles.reduce((best, left, index) => (away(left) < away(tiles[best]) ? index : best), 0));
  };
  const openPhoto = (index: number) => {
    setPicked(index);
    track.track('image_view', { ...roomEvent(room), metadata: { index } });
    props.onOpenPhoto();
  };
  const onKey = (key: string) => {
    if (!wide || photos.length < 2) return;
    if (key === 'ArrowLeft') step(-1);
    else if (key === 'ArrowRight') step(1);
  };

  const alt = (index: number) => `Ảnh ${index + 1} phòng ${room.code}`;
  // Dải ảnh trên điện thoại: ảnh gốc chỉ lấy tới hai tấm kế, vuốt tới đâu lấy tiếp tới đó.
  const soon = (index: number) => index < at + 3;
  const marks = (
    <>
      <button type="button" className="sl-round sl-back" aria-label="Về danh sách" onClick={props.onClose}><ArrowLeft /></button>
      {roomVideos(room).length > 0 && <button type="button" className="sl-watch" onClick={props.onVideo}><Play />Xem video</button>}
      {photos.length > 0 && <span className="sl-count" aria-live="polite">{at + 1}/{photos.length}</span>}
    </>
  );
  const none = !photos.length && <div className="sl-no-photo"><ImageOff />Chưa có ảnh</div>;

  return (
    <>
      <Sheet name={roomTitle(room)} className="sl-room" covered={props.covered || photoOpen} onKey={onKey} onClose={props.onClose}>
        <div className="sl-room-body">
          {wide ? (
            <div className="sl-album">
              <div className="sl-stage">
                {none || <button type="button" className="sl-stage-photo" aria-label={`Xem ảnh ${at + 1} cả màn hình`} onClick={() => openPhoto(at)}><Photo sharp src={photos[at]!} alt={alt(at)} /></button>}
                {marks}
                {photos.length > 1 && <button type="button" className="sl-round sl-prev" aria-label="Ảnh trước" onClick={() => step(-1)}><ChevronLeft /></button>}
                {photos.length > 1 && <button type="button" className="sl-round sl-next" aria-label="Ảnh sau" onClick={() => step(1)}><ChevronRight /></button>}
              </div>
              {photos.length > 1 && (
                <div ref={thumbs} className="sl-thumbs">
                  {photos.map((src, index) => (
                    <button key={src} type="button" aria-label={`Ảnh ${index + 1}`} aria-pressed={index === at} onClick={() => setPicked(index)}>
                      <Photo lazy src={src} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="sl-strip-frame">
              {none || (
                <div ref={strip} className="sl-strip" onScroll={onScroll}>
                  {photos.map((src, index) => (
                    <button key={src} type="button" aria-label={`Xem ảnh ${index + 1} cả màn hình`} onClick={() => openPhoto(index)}>
                      <Photo sharp={soon(index)} lazy={!soon(index)} src={src} alt={alt(index)} />
                    </button>
                  ))}
                </div>
              )}
              {marks}
            </div>
          )}
          <RoomFacts offer={offer} staff={props.staff} onRoom={props.onRoom} onMap={props.onMap} onDeposit={props.onDeposit} />
        </div>
        <div className="sl-room-bar">
          {photos.length > 0 && <button type="button" className="sl-btn sl-main" onClick={props.onSave}><Download /><span>Tải {photos.length} ảnh</span></button>}
          <CopyButton copied={props.copied} onClick={props.onCopy} />
          {phone && room.status !== 'pass' && (
            <a className="sl-btn sl-outline square" href={`tel:${phone}`} aria-label={phone === hotline ? 'Gọi admin' : 'Gọi quản lý toà'}
              onClick={() => track.track('contact_click', { ...roomEvent(room), metadata: { channel: 'call', is_pass: false } })}><Phone /></a>
          )}
        </div>
      </Sheet>
      {photoOpen && photos[at] && (
        <ImageViewer kind="photo" name={`Ảnh ${roomTitle(room)}`} heading={() => roomTitle(room)} note={`Ảnh ${at + 1}/${photos.length}`}
          src={photos[at]} alt={alt(at)} covered={props.photoCovered} zoomed={props.zoomed} onZoomed={props.onZoomed} onClose={props.onClosePhoto}
          onStep={photos.length > 1 ? step : undefined} />
      )}
    </>
  );
}
