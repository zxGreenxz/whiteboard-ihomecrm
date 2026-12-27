import { useRef, useState } from 'react';
import { Download, Play, X } from 'lucide-react';
import { lightPhotoUrls } from '@/lib/storage/r2Config';
import type { Room } from '../sampleData';
import { useTrack } from '../useTracking';
import { inertIf, useLayerFocus, type Say } from './layer';
import { roomEvent, roomKey, roomPhotos, roomVideos, type Offer } from './offers';
import { fetchMedia, readDevice, savingWay, saveToDownloads, shareFiles } from './photoFiles';
import { roomTitle } from './roomWords';

/** iPhone chỉ mở bảng lưu ngay trong cú bấm, nên lấy video xong phải bấm thêm một lần nữa. */
function useSaveVideo(room: Room, src: string, index: number, say: Say) {
  const track = useTrack();
  const [step, setStep] = useState<'idle' | 'getting' | 'ready'>('idle');
  const file = useRef<File>();
  const way = savingWay(readDevice());
  const press = async () => {
    if (step === 'getting') return;
    if (file.current && way === 'share') {
      const result = await shareFiles([file.current]);
      if (result === 'done') say('Đã lưu video.', true);
      if (result === 'refused') say('Máy này không lưu được video từ đây. Mở trang bằng trình duyệt rồi thử lại.');
      return;
    }
    setStep('getting');
    track.track('download', { ...roomEvent(room), metadata: { kind: 'video', way } });
    try {
      file.current = await fetchMedia(src, `${roomKey(room)}-video${index ? `-${index + 1}` : ''}`);
    } catch {
      setStep('idle');
      say('Chưa lấy được video. Kiểm tra mạng rồi thử lại.');
      return;
    }
    if (way === 'share') { setStep('ready'); return; }
    await saveToDownloads([file.current]);
    setStep('idle');
    say('Đã tải video vào thư mục Tải về.', true);
  };
  return { step, press, canSave: way !== 'hold' };
}

/** Dòng «Video 44 giây · Tải video» trong bảng lấy ảnh. */
export function VideoRow({ room, src, index, say }: { room: Room; src: string; index: number; say: Say }) {
  const { step, press, canSave } = useSaveVideo(room, src, index, say);
  const [seconds, setSeconds] = useState(0);
  const cover = roomPhotos(room)[0];
  if (!canSave) return null;
  return (
    <button type="button" className="sl-video-row" onClick={() => void press()}>
      <span className="sl-video-thumb">
        <video src={src} poster={cover && lightPhotoUrls(cover)[0]} preload="metadata" muted playsInline aria-hidden="true" tabIndex={-1}
          onLoadedMetadata={(event) => { if (Number.isFinite(event.currentTarget.duration)) setSeconds(Math.round(event.currentTarget.duration)); }} />
        <Play />
      </span>
      <span>Video{seconds ? ` ${seconds} giây` : ''}</span>
      <span>{step === 'getting' ? 'Đang lấy…' : step === 'ready' ? 'Lưu vào máy' : 'Tải video'}</span>
    </button>
  );
}

function VideoSave({ room, src, index, say }: { room: Room; src: string; index: number; say: Say }) {
  const { step, press, canSave } = useSaveVideo(room, src, index, say);
  if (!canSave) return null;
  return (
    <button type="button" className="sl-btn sl-view-zoom" disabled={step === 'getting'} onClick={() => void press()}>
      <Download />{step === 'getting' ? 'Đang lấy video…' : step === 'ready' ? 'Lưu video vào máy' : 'Tải video'}
    </button>
  );
}

/** Xem video phòng cả màn hình. */
export function RoomVideo({ offer: { room }, covered, onClose, say }: { offer: Offer; covered: boolean; onClose: () => void; say: Say }) {
  const layer = useLayerFocus<HTMLElement>();
  const videos = roomVideos(room);
  const [at, setAt] = useState(0);
  const src = videos[Math.min(at, videos.length - 1)];
  if (!src) return null;
  return (
    <section ref={layer} className="sl-view" role="dialog" aria-modal="true" aria-label={`Video ${roomTitle(room)}`} tabIndex={-1}
      onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }} {...inertIf(covered)}>
      <div className="sl-view-head">
        <div><p className="sl-view-title">{roomTitle(room)}</p><p className="sl-view-note">Video{videos.length > 1 ? ` ${at + 1}/${videos.length}` : ' phòng'}</p></div>
        <button type="button" className="sl-view-round" aria-label="Đóng video" onClick={onClose}><X /></button>
      </div>
      <video key={src} className="sl-view-video" src={src} poster={roomPhotos(room)[0]} controls autoPlay playsInline />
      <div className="sl-view-foot">
        <VideoSave key={src} room={room} src={src} index={at} say={say} />
        {videos.length > 1 && <button type="button" className="sl-btn sl-view-zoom" onClick={() => setAt((at + 1) % videos.length)}>Video kế tiếp</button>}
      </div>
    </section>
  );
}
