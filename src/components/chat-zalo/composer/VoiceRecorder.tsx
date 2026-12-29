import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Loader2, Pause, Play, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { minutes } from '../messageText';
import Ic from '../ui/Ic';
import Wave from '../ui/Wave';

interface Props {
  /** Đang gửi đoạn vừa ghi. */
  sending: boolean;
  /** Không rõ lượt vừa gửi đã tới khách chưa: khoá các nút, chờ người dùng xem lại. */
  locked: boolean;
  onSend: (blob: Blob, durationMs: number, mime: string) => void;
  onClose: () => void;
}

/** Zalo nhận thẳng mp4. Trình duyệt chỉ ghi được webm thì khách nhận dưới dạng tệp đính kèm. */
const FORMATS = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];

interface Recorded { blob: Blob; url: string; durationMs: number; mime: string }

/** Thanh ghi âm thay chỗ ô soạn: ghi, dừng, nghe thử, gửi hoặc xoá. */
export default function VoiceRecorder({ sending, locked, onSend, onClose }: Props) {
  const recorder = useRef<MediaRecorder | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const [live, setLive] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [recorded, setRecorded] = useState<Recorded | null>(null);
  const [playing, setPlaying] = useState(false);
  const [heard, setHeard] = useState(0);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let stream: MediaStream | undefined;
    const release = () => stream?.getTracks().forEach(track => track.stop());
    const start = async () => {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (gone) { release(); return; }
      const mimeType = FORMATS.find(format => MediaRecorder.isTypeSupported(format));
      const device = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks: BlobPart[] = [];
      const startedAt = Date.now();
      device.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
      // Dừng do bấm nút, hoặc do máy tự ngắt micro khi có cuộc gọi tới: phần đã ghi vẫn nghe lại và gửi được.
      device.addEventListener('stop', () => {
        clearInterval(timer);
        release();
        if (gone) return;
        const mime = device.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: mime });
        setLive(false);
        setRecorded({ blob, url: URL.createObjectURL(blob), durationMs: Date.now() - startedAt, mime });
      });
      recorder.current = device;
      device.start();
      setLive(true);
      timer = setInterval(() => setElapsed(Date.now() - startedAt), 250);
    };
    start().catch(() => {
      release();
      if (gone) return;
      toast.error('Chưa mở được micro. Hãy cho phép dùng micro trong phần cài đặt của máy rồi thử lại.');
      close.current();
    });
    return () => {
      gone = true;
      clearInterval(timer);
      if (recorder.current?.state === 'recording') recorder.current.stop();
      release();
    };
  }, []);
  useEffect(() => () => { if (recorded) URL.revokeObjectURL(recorded.url); }, [recorded]);

  if (!recorded) {
    return (
      <div className="ghi">
        <button type="button" className="link do" onClick={onClose}>Huỷ</button>
        <span className="giua" role="status">
          {live && <i className="nhay" />}{live ? 'Đang ghi âm' : 'Đang mở micro'}{live && <span className="so">{minutes(Math.floor(elapsed / 1000))}</span>}
        </span>
        <button type="button" className="link" disabled={!live} onClick={() => recorder.current?.stop()}>Dừng</button>
      </div>
    );
  }
  const listen = () => {
    const player = audio.current;
    if (!player) return;
    if (!player.paused) player.pause();
    // Bấm dừng ngay lúc đang nạp thì trình duyệt báo bị ngắt, không phải lỗi.
    else void player.play().catch(() => setPlaying(false));
  };
  return (
    <div className="ghi">
      <button type="button" className="nb do" aria-label="Xoá đoạn ghi âm" disabled={sending || locked} onClick={onClose}><Ic icon={Trash2} /></button>
      <span className="giua xong">
        <button type="button" className="tron" aria-label={playing ? 'Dừng nghe thử' : 'Nghe thử'} onClick={listen}><Ic icon={playing ? Pause : Play} size="sm" className="dac" /></button>
        <Wave progress={heard > 0 ? heard / recorded.durationMs : 1} />
        <span className="so">{minutes(Math.max(1, Math.round((heard || recorded.durationMs) / 1000)))}</span>
        <audio
          ref={audio} src={recorded.url} preload="auto" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
          onTimeUpdate={event => setHeard(event.currentTarget.currentTime * 1000)} onEnded={() => { setPlaying(false); setHeard(0); }}
        />
      </span>
      <button type="button" className="tron" aria-label="Gửi tin thoại" disabled={sending || locked} onClick={() => onSend(recorded.blob, recorded.durationMs, recorded.mime)}>
        <Ic icon={sending ? Loader2 : ArrowUp} bold className={sending ? 'xoay' : undefined} />
      </button>
    </div>
  );
}
