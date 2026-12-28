import { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { useSignedMediaUrl } from '@/hooks/chat-zalo/useSignedMediaUrl';
import BrokenMedia from './BrokenMedia';
import { clock, mediaLength } from './messageText';
import type { ZaloMessage } from './types';
import Ic from './ui/Ic';
import Wave from './ui/Wave';

/** Đang nghe tin này mà bấm tin khác thì tin này dừng lại. */
let playing: HTMLAudioElement | null = null;

/** Tin thoại: bấm nghe, bấm nữa để dừng. Tin khách gửi không kèm độ dài nên chỉ biết sau khi bắt đầu nghe. */
export default function VoiceMessage({ m, phone }: { m: ZaloMessage; phone?: string }) {
  const url = useSignedMediaUrl(m.localUrl || m.mediaUrl);
  const audio = useRef<HTMLAudioElement | null>(null);
  const [on, setOn] = useState(false);
  const [at, setAt] = useState(0);
  const [total, setTotal] = useState(mediaLength(m));
  const [broken, setBroken] = useState(false);

  useEffect(() => () => { audio.current?.pause(); audio.current = null; }, [url]);

  const toggle = () => {
    if (!url) return;
    let player = audio.current;
    if (!player) {
      const next = new Audio(url);
      const readLength = () => { if (Number.isFinite(next.duration) && next.duration > 0) setTotal(next.duration * 1000); };
      next.addEventListener('durationchange', readLength);
      next.addEventListener('timeupdate', () => setAt(next.currentTime * 1000));
      next.addEventListener('play', () => { if (playing !== next) playing?.pause(); playing = next; setOn(true); });
      next.addEventListener('pause', () => setOn(false));
      next.addEventListener('ended', () => { setOn(false); setAt(0); });
      next.addEventListener('error', () => { setOn(false); setBroken(true); });
      audio.current = player = next;
    }
    if (!player.paused) { player.pause(); return; }
    player.play().catch((error: unknown) => {
      setOn(false);
      // Bị ngắt giữa chừng hay trình duyệt chưa cho phát thì bấm lại là được; chỉ tệp không đọc được mới là hỏng.
      if (error instanceof DOMException && error.name === 'NotSupportedError') setBroken(true);
    });
  };

  if (broken || !(m.localUrl || m.mediaUrl)) return <BrokenMedia kind="voice" message={m} url={url} phone={phone} />;
  const time = clock(on || at > 0 ? at : total);
  return (
    <div className="hop">
      <button type="button" className="tron" aria-label={on ? 'Dừng nghe' : 'Nghe tin thoại'} disabled={!url} onClick={toggle}>
        <Ic icon={on ? Pause : Play} className="dac" />
      </button>
      <Wave progress={at > 0 && total ? at / total : 1} />
      {time && <span className="so">{time}</span>}
    </div>
  );
}
