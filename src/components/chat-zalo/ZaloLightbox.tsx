import { useRef } from 'react';
import { ChevronLeft, ChevronRight, Download, Forward, Reply, X } from 'lucide-react';
import { linkMediaAnToan } from '@/lib/zaloContent';
import { useSignedMediaUrl } from '@/hooks/chat-zalo/useSignedMediaUrl';
import { useMediaThuLai } from '@/hooks/chat-zalo/useMediaThuLai';
import { messageJobs, type MessageHandlers } from './messageJobs';
import { saveMessages } from './saveMedia';
import type { ZaloMessage } from './types';
import Ic from './ui/Ic';
import { Layer, LayerTitle } from './ui/Layer';

/** Vuốt ngang quá ngần này mới tính là đổi ảnh. */
const SWIPE_PX = 50;

interface Props {
  /** Mọi ảnh trong cuộc chat, xếp theo thời gian. */
  photos: ZaloMessage[];
  index: number;
  /** Tên cuộc chat. */
  name: string;
  handlers: MessageHandlers;
  onIndex: (index: number) => void;
  onClose: () => void;
}

/** Xem ảnh trọn màn: lướt qua mọi ảnh trong cuộc chat, hết ảnh cuối thì quay lại ảnh đầu. */
export default function ZaloLightbox({ photos, index, name, handlers, onIndex, onClose }: Props) {
  const touch = useRef<{ x: number; y: number }>();
  const photo = photos[index];
  if (!photo) return null;
  const jobs = messageJobs([photo], handlers);
  const step = (by: number) => { if (photos.length > 1) onIndex((index + by + photos.length) % photos.length); };
  return (
    <Layer
      open onClose={onClose} className="xem-anh" backdrop="none"
      onKeyDown={event => {
        if (event.key === 'ArrowLeft') step(-1);
        else if (event.key === 'ArrowRight') step(1);
      }}
    >
      <div className="dau-anh">
        <button type="button" className="nb" aria-label="Đóng ảnh" onClick={onClose}><Ic icon={X} /></button>
        <LayerTitle asChild><span className="gi"><span className="cat">{name}</span></span></LayerTitle>
        <span className="so dem-anh" role="status">{index + 1}/{photos.length}</span>
      </div>
      <div
        className="giua"
        onTouchStart={event => { const finger = event.touches.length === 1 ? event.touches[0] : undefined; touch.current = finger && { x: finger.clientX, y: finger.clientY }; }}
        onTouchEnd={event => {
          const start = touch.current, end = event.changedTouches[0];
          touch.current = undefined;
          if (!start || !end) return;
          const dx = end.clientX - start.x;
          if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(end.clientY - start.y) * 1.5) step(dx < 0 ? 1 : -1);
        }}
      >
        <Picture key={photo.id ?? photo.cliId} raw={photo.localUrl || photo.mediaUrl} />
        {photos.length > 1 && <>
          <button type="button" className="nb" style={{ left: 10 }} aria-label="Ảnh trước" onClick={() => step(-1)}><Ic icon={ChevronLeft} /></button>
          <button type="button" className="nb" style={{ right: 10 }} aria-label="Ảnh sau" onClick={() => step(1)}><Ic icon={ChevronRight} /></button>
        </>}
      </div>
      <div className="cuoi">
        {jobs?.onReply && <button type="button" onClick={() => { onClose(); jobs.onReply?.([photo]); }}><Ic icon={Reply} size="sm" />Trả lời</button>}
        <button type="button" onClick={() => { void saveMessages([photo]); }}><Ic icon={Download} size="sm" />Lưu ảnh</button>
        {jobs?.onShare && <button type="button" onClick={() => { onClose(); jobs.onShare?.([photo]); }}><Ic icon={Forward} size="sm" />Gửi tiếp</button>}
      </div>
    </Layer>
  );
}

function Picture({ raw }: { raw?: string | null }) {
  const url = useSignedMediaUrl(raw);
  const { src, loi: broken, onError } = useMediaThuLai(url);
  const link = linkMediaAnToan(url);
  if (broken) {
    return (
      <div className="anh-mat">
        <b>Ảnh không mở được</b>
        {link && <a className="nut v2" href={link} target="_blank" rel="noopener noreferrer">Mở thử ở trang riêng</a>}
      </div>
    );
  }
  return src ? <img referrerPolicy="no-referrer" src={src} alt="Ảnh trong cuộc chat" onError={onError} /> : null;
}
