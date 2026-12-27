import { useEffect, useRef, useState } from "react";
import { Mic, Pause, Play, Square, Trash2 } from "lucide-react";

export const voiceTag = "[Có ghi âm]";

export function useLocalMedia(blob?: Blob) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!blob) {
      setUrl("");
      return;
    }
    const value = URL.createObjectURL(blob);
    setUrl(value);
    return () => URL.revokeObjectURL(value);
  }, [blob]);
  return url;
}

const button =
  "inline-flex min-h-14 items-center justify-center gap-2 rounded-2xl px-4 py-3 text-lg font-bold disabled:opacity-60";
export function CrewPlayback({ url }: { url: string }) {
  const ref = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState(false);
  return (
    <>
      <audio
        ref={ref}
        src={url}
        preload="metadata"
        onEnded={() => setPlaying(false)}
        onPause={() => setPlaying(false)}
        onPlay={() => setPlaying(true)}
        onError={() => setError(true)}
      />
      <button
        type="button"
        className={button + " flex-1 bg-teal-800 text-white"}
        onClick={async () => {
          const el = ref.current;
          if (!el) return;
          if (!el.paused) return el.pause();
          setError(false);
          try {
            await el.play();
          } catch {
            setError(true);
          }
        }}
      >
        {playing ? <Pause /> : <Play />} {playing ? "Tạm dừng" : "Nghe lại"}
      </button>
      {error && (
        <p className="basis-full text-lg text-red-800" role="alert">
          Không phát được bản ghi. Thử mở bằng trình duyệt khác.
        </p>
      )}
    </>
  );
}

type RecorderProps = {
  voice?: Blob;
  onChange: (voice?: Blob) => void;
  onBusy: (flag: boolean) => void;
};
const maxSeconds = 60;
export function CrewRecorder({ voice, onChange, onBusy }: RecorderProps) {
  const [status, setStatus] = useState<"idle" | "starting" | "recording">("idle");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const url = useLocalMedia(voice);
  const cleanup = useRef<(() => void) | null>(null);
  const recording = useRef<MediaRecorder | null>(null);
  useEffect(() => () => cleanup.current?.(), []);
  async function start() {
    if (cleanup.current) return;
    let cancelled = false, timer = 0, timeout = 0;
    let stream: MediaStream | undefined;
    const release = () => {
      window.clearInterval(timer);
      window.clearTimeout(timeout);
      stream?.getTracks().forEach((track) => track.stop());
    };
    cleanup.current = () => {
      cancelled = true;
      release();
      if (recording.current?.state === "recording") recording.current.stop();
    };
    const done = (message = "") => {
      release();
      if (cancelled) return;
      cancelled = true;
      cleanup.current = null;
      recording.current = null;
      onBusy(false);
      setStatus("idle");
      setError(message);
    };
    setError("");
    setStatus("starting");
    setSeconds(0);
    onBusy(true);
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        return done("Máy chưa hỗ trợ ghi âm. Cô chú có thể gõ lời nhắn bên dưới.");
      }
      const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"]
        .find((t) => MediaRecorder.isTypeSupported(t));
      if (!type) return done("Máy chưa hỗ trợ ghi âm. Xin gõ lời nhắn bên dưới.");
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (cancelled) return release();
      const recorder = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 64000 });
      recording.current = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onerror = () => done("Ghi âm bị gián đoạn. Xin ghi lại hoặc gõ lời nhắn.");
      recorder.onstop = () => {
        if (cancelled) return;
        const clip = new Blob(chunks, { type: type.split(";")[0] });
        if (clip.size < 100 || clip.size > 2 * 1024 * 1024) {
          return done("Bản ghi quá ngắn hoặc quá lớn. Xin ghi lại dưới một phút.");
        }
        onChange(clip);
        done();
      };
      recorder.start();
      setStatus("recording");
      const began = Date.now();
      timer = window.setInterval(
        () => setSeconds(Math.min(maxSeconds, Math.floor((Date.now() - began) / 1000))),
        500,
      );
      timeout = window.setTimeout(() => {
        if (recorder.state === "recording") recorder.stop();
      }, maxSeconds * 1000);
    } catch {
      done("Không mở được micrô. Hãy cho phép dùng micrô hoặc gõ lời nhắn bên dưới.");
    }
  }
  return (
    <div className="space-y-3">
      {voice
        ? (
          <div className="flex flex-wrap gap-3">
            {url && <CrewPlayback key={url} url={url} />}
            <button
              type="button"
              className={button + " border-2 border-red-200 bg-white text-red-800"}
              onClick={() => onChange(undefined)}
            >
              <Trash2 /> Xóa
            </button>
          </div>
        )
        : status === "recording"
        ? (
          <button
            type="button"
            className={button + " w-full bg-red-700 text-white"}
            onClick={() => {
              if (recording.current?.state === "recording") recording.current.stop();
            }}
          >
            <Square fill="currentColor" /> Dừng ghi âm · {seconds} giây
          </button>
        )
        : (
          <button
            type="button"
            className={button + " w-full bg-orange-800 text-white"}
            disabled={status === "starting"}
            onClick={start}
          >
            <Mic size={29} /> {status === "starting" ? "Đang mở micrô…" : "Ghi âm báo hư"}
          </button>
        )}
      {error && <p role="alert" className="font-semibold text-red-800">{error}</p>}
    </div>
  );
}
