import { useState } from 'react';
import { Play } from 'lucide-react';
import { useSignedMediaUrl } from '@/hooks/chat-zalo/useSignedMediaUrl';
import BrokenMedia from './BrokenMedia';
import { clock, mediaLength } from './messageText';
import type { ZaloMessage } from './types';
import Ic from './ui/Ic';

/** Video: hiện ảnh bìa và độ dài, bấm mới tải và phát ngay tại chỗ. */
export default function VideoMessage({ m, phone }: { m: ZaloMessage; phone?: string }) {
  const url = useSignedMediaUrl(m.localUrl || m.mediaUrl);
  const [playing, setPlaying] = useState(false);
  const [broken, setBroken] = useState(false);
  const [posterGone, setPosterGone] = useState(false);
  if (broken || !(m.localUrl || m.mediaUrl)) return <BrokenMedia kind="video" message={m} url={url} phone={phone} />;
  if (playing && url) return <div className="vd phat"><video src={url} controls autoPlay playsInline onError={() => setBroken(true)} /></div>;
  const length = clock(mediaLength(m));
  return (
    <button type="button" className="vd" aria-label={['Phát video', length].filter(Boolean).join(' ')} disabled={!url} onClick={() => setPlaying(true)}>
      {m.videoThumb && !posterGone && <img className="h" referrerPolicy="no-referrer" loading="lazy" src={m.videoThumb} alt="" onError={() => setPosterGone(true)} />}
      <span className="tron"><Ic icon={Play} className="dac" /></span>
      {length && <span className="so">{length}</span>}
    </button>
  );
}
