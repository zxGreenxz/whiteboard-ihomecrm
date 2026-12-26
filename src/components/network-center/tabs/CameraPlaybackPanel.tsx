import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Expand, History, Pause, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CameraLiveConnection, CameraLiveError, type CameraLiveState, type CameraPlaybackQuality } from "@/lib/network-center/cameraLive";
import { cameraTimeLabel, validateCameraWindow, vietnamCameraInput } from "@/lib/network-center/cameraArchive";
import type { CameraRecorder } from "@/lib/network-center/cameraContracts";
import { cameraFrame, PLAYBACK_POSTER_FALLBACK_MS, PlaybackClock, PlaybackControls, playbackOpensAtNormalSpeed, playbackReachedEnd } from "@/lib/network-center/cameraPlayback";
import { useCameraQuality } from "@/hooks/network-center/useCameraQuality";
import { useCameraBackground } from "@/hooks/network-center/useCameraBackground";
import { toggleCameraFullscreen } from "../networkViewport";
import CameraAudioButton from "./CameraAudioButton";

export const cameraFieldClass = "min-h-11 min-w-0 w-full rounded-md border border-input bg-background px-3 py-2 text-sm";
export function cameraChannelName(recorder: CameraRecorder, channel: number) { return recorder.snapshot?.channels.find((row) => row.channel === channel)?.name || `Kênh ${channel}`; }
interface Window { from: number; to: number }
export default function CameraPlaybackPanel({ recorder, channels, available, speeds = [1], qualities = [], controlAvailable = false }: { recorder: CameraRecorder; channels: number[]; available: boolean; speeds?: number[]; qualities?: CameraPlaybackQuality[]; controlAvailable?: boolean }) {
  const uid = useId(); const video = useRef<HTMLVideoElement>(null); const dragging = useRef(false); const generation = useRef(0);
  const channelOptions = useMemo(() => {
    const names = new Map(recorder.snapshot?.channels.map((row) => [row.channel, row.name]));
    return channels.map((value) => <option key={value} value={value}>{names.get(value) || `Kênh ${value}`}</option>);
  }, [channels, recorder.snapshot?.channels]);
  const [channel, setChannel] = useState(channels[0] ?? 1);
  const [from, setFrom] = useState(() => vietnamCameraInput(Date.now() - 3600_000));
  const [to, setTo] = useState(() => vietnamCameraInput(Date.now() - 1000));
  const [window, setWindow] = useState<Window>(); const [selection, setSelection] = useState<Window & { generation: number; speed: number; quality?: CameraPlaybackQuality }>();
  const [quality, setQuality, qualityNotice] = useCameraQuality("playback");
  const supportedQuality = qualities.includes(quality) ? quality : qualities.includes("sd") ? "sd" : undefined;
  const [cursor, setCursor] = useState(0); const [slider, setSlider] = useState(0);
  const [speed, setSpeed] = useState(1); const [poster, setPoster] = useState<string>();
  const [hasAudio, setHasAudio] = useState(false); const [audible, setAudible] = useState(false);
  const clock = useRef(new PlaybackClock(1));
  const position = useRef<Window>(); const controls = useRef<PlaybackControls>(); const switching = useRef(false);
  const released = useRef(Promise.resolve()); const recoveries = useRef(0);
  /** Mốc đang xem mới nhất cho bộ canh cuối khoảng xem (state `cursor` chỉ có ở lần render sau). */
  const cursorRef = useRef(0);
  /** Lúc luồng mới mở / lệnh tua gần nhất được đầu ghi nhận — mốc để gỡ ảnh giữ tạm khi trình duyệt không báo từng khung hình. */
  const seekAckAt = useRef(0);
  const lastFrameAt = useRef(0);
  const [state, setState] = useState<CameraLiveState>("stopped"); const [message, setMessage] = useState("");
  const watching = Boolean(selection);
  const { idle, picture, pictureHint } = useCameraBackground(watching && state !== "error" && !(audible && hasAudio && speed === 1), video, selection?.generation);
  useEffect(() => {
    // Trên điện thoại nút mở có thể ở sát chân màn hình. Chromium tạm dừng hình
    // ngoài màn hình dù đầu ghi đã bắt đầu gửi dữ liệu.
    const element = video.current;
    if (!window || !watching || !element) return;
    const bounds = element.getBoundingClientRect();
    if (bounds.top < 0 || bounds.bottom > document.documentElement.clientHeight) {
      element.scrollIntoView?.({ block: "center", inline: "nearest" });
    }
  }, [window, watching]);
  useEffect(() => {
    if (!idle || picture || !selection || state === "error") return;
    const image = cameraFrame(video.current);
    if (image) setPoster(image);
    dragging.current = false;
    setSelection(undefined); setState("stopped");
    setMessage(idle === "offscreen"
      ? "Đã tạm dừng khi cuộn qua video. Bấm Tiếp tục xem để mở lại tại mốc này."
      : "Đã tạm dừng khi chuyển sang trang khác. Bấm Tiếp tục xem để mở lại tại mốc này.");
  }, [idle, picture, selection, state]);
  useEffect(() => {
    if (!selection) return;
    let active = true; const element = video.current; setHasAudio(false);
    // Luồng SD/HD/Full HD mới không mở thẳng được ở tốc độ khác 1× (xem playbackOpensAtNormalSpeed): mở ở 1× rồi xin
    // tốc độ đã chọn bằng lệnh tua; trong lúc đó giao diện vẫn ở trạng thái "đang mở".
    const openAtNormalSpeed = playbackOpensAtNormalSpeed({ controlAvailable, speed: selection.speed, quality: selection.quality });
    const openSpeed = openAtNormalSpeed ? 1 : selection.speed;
    // Controlled playback has realtime RTP timestamps; the recorder still supplies accelerated content.
    clock.current = new PlaybackClock(openSpeed, selection.quality ? openSpeed : 1); position.current = selection; switching.current = false;
    seekAckAt.current = Date.now();
    let callback: number | undefined; let lastUpdate = 0; let connectionFailed = false; let liveSpeed = openSpeed;
    let waitingForPicture = true;
    lastFrameAt.current = 0;
    const frame: VideoFrameRequestCallback = (now, metadata) => {
      if (!active || !element || element !== video.current) return;
      lastFrameAt.current = Date.now();
      const current = position.current;
      if (current && !switching.current) {
        const seconds = clock.current.frame(metadata.rtpTimestamp, metadata.mediaTime);
        if (waitingForPicture) { waitingForPicture = false; setPoster(undefined); setState("playing"); }
        if (now - lastUpdate >= 250 || current.from + seconds * 1000 >= current.to) { updatePosition(seconds, current); lastUpdate = now; }
      }
      callback = element.requestVideoFrameCallback(frame);
    };
    if (element?.requestVideoFrameCallback) callback = element.requestVideoFrameCallback(frame);
    // Hình đã ngừng trong lúc mốc ước tính đang sát cuối khoảng xem ⇒ đã xem hết (xem playbackReachedEnd).
    const endWatch = setInterval(() => {
      const current = position.current;
      if (!active || switching.current || !current) return;
      if (playbackReachedEnd({ cursor: cursorRef.current, to: current.to, speed: liveSpeed, lastFrameAt: lastFrameAt.current, now: Date.now() })) updatePosition((current.to - current.from) / 1000, current);
    }, 500);
    const connection = new CameraLiveConnection({ recorderId: recorder.id, channel, playback: { start: new Date(controlAvailable && window ? window.from : selection.from).toISOString(), end: new Date(selection.to).toISOString(), ...(controlAvailable && window && selection.from !== window.from ? { position: new Date(selection.from).toISOString() } : {}), ...(openSpeed === 1 ? {} : { speed: openSpeed }), ...(selection.quality ? { quality: selection.quality } : {}) },
      onStream(stream) { if (active && element) element.srcObject = stream; },
      onAudio(available) { if (active) setHasAudio(available); },
      onState(next, detail) {
        if (!active) return;
        if (next === "error") { connectionFailed = true; clearInterval(endWatch); }
        if (next === "stalled") waitingForPicture = true;
        if (next !== "playing" || !switching.current) { setState(next); setMessage(detail ?? ""); }
      },
    });
    const started = released.current.then(() => { if (active) return connection.start(); });
    const queue = new PlaybackControls((time, nextSpeed) => started.then(() => connection.seek(time, nextSpeed)), (time, nextSpeed) => {
      if (!active) return;
      clock.current = new PlaybackClock(nextSpeed, nextSpeed, element?.currentTime ?? 0); position.current = { from: time, to: selection.to }; switching.current = false;
      liveSpeed = nextSpeed; waitingForPicture = true; lastFrameAt.current = Date.now(); seekAckAt.current = Date.now();
    }, (error, time, nextSpeed) => {
      if (!active) return;
      switching.current = false;
      // Luồng đã báo lỗi (mạng, đầu ghi…) thì giữ nguyên câu báo đó, không đè bằng lỗi của lệnh tua đi kèm.
      if (connectionFailed) return;
      if (recoveries.current < 2 && (!(error instanceof CameraLiveError) || ["CAMERA_UNAVAILABLE", "PLAYBACK_CONTROL_FAILED", "PLAYBACK_CONTROL_UNAVAILABLE", "SESSION_NOT_FOUND"].includes(error.code))) {
        recoveries.current++; setSelection({ ...selection, from: time, speed: nextSpeed, generation: ++generation.current }); setMessage("Đang nối lại bản ghi tại mốc đã chọn…");
      } else { clearInterval(endWatch); void connection.stop(); setState("error"); setMessage(error instanceof Error ? error.message : "Không chuyển được mốc xem."); }
    });
    controls.current = queue;
    if (openAtNormalSpeed) { switching.current = true; queue.request(selection.from, selection.speed); }
    return () => { active = false; clearInterval(endWatch); queue.cancel(); if (controls.current === queue) controls.current = undefined; if (element && callback !== undefined) element.cancelVideoFrameCallback(callback); released.current = Promise.all([released.current, connection.stop()]).then(() => undefined); if (element) element.srcObject = null; };
    // updatePosition uses the window paired with this selection; a new window always replaces the selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recorder.id, channel, selection, controlAvailable]);
  const finishScrub = () => { dragging.current = false; };
  const reset = () => { finishScrub(); setAudible(false); setPoster(undefined); setSelection(undefined); setWindow(undefined); setState("stopped"); setMessage(""); };
  const holdFrame = () => { const image = cameraFrame(video.current); if (image) setPoster(image); };
  const seek = (value: number, selected = window, nextSpeed = speed, nextQuality = supportedQuality) => {
    if (!selected) return;
    holdFrame(); finishScrub();
    const time = Math.max(selected.from, Math.min(selected.to - 1000, Math.floor(value / 1000) * 1000));
    cursorRef.current = time; setCursor(time); setSlider((time - selected.from) / 1000); setState("connecting"); setMessage("");
    if (controlAvailable && selection && selected === window && selection.quality === nextQuality && state !== "error" && controls.current) {
      switching.current = true; controls.current.request(time, nextSpeed);
    } else setSelection({ from: time, to: selected.to, generation: ++generation.current, speed: nextSpeed, ...(nextQuality && qualities.includes(nextQuality) ? { quality: nextQuality } : {}) });
  };
  const open = () => {
    try { const selected = validateCameraWindow(from, to, 24 * 60); recoveries.current = 0; setWindow(selected); seek(selected.from, selected); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Khoảng thời gian chưa hợp lệ."); setState("error"); }
  };
  const updatePosition = (seconds: number, current: Window) => {
    if (!window) return;
    const time = Math.min(current.to, current.from + seconds * 1000);
    // Clock labels and the scrubber have a one-second step. Keep sub-second precision for
    // the end detector without rerendering the whole form on every frame/timeupdate pair.
    const displayed = Math.floor(time / 1000) * 1000;
    if (Math.floor(cursorRef.current / 1000) * 1000 !== displayed || time >= current.to) {
      setCursor(displayed);
      if (!dragging.current) setSlider((displayed - window.from) / 1000);
    }
    cursorRef.current = time;
    if (time >= current.to) { holdFrame(); finishScrub(); setSelection(undefined); setState("stopped"); setMessage("Đã hết khoảng thời gian đã chọn."); }
  };
  const updateTime = (element: HTMLVideoElement) => {
    if (element !== video.current || !selection || !position.current || switching.current || element.readyState < 2) return;
    if (lastFrameAt.current && Date.now() - lastFrameAt.current < 250) return;
    // Trình duyệt không báo từng khung hình (iPhone) thì `timeupdate` gỡ ảnh giữ tạm — xem PLAYBACK_POSTER_FALLBACK_MS.
    if (seekAckAt.current && Date.now() - seekAckAt.current >= PLAYBACK_POSTER_FALLBACK_MS) {
      if (poster) setPoster(undefined);
      if (state === "connecting") setState("playing");
    }
    updatePosition(clock.current.seconds(element.currentTime), position.current);
  };
  const scrub = (value: number) => {
    if (!window) return;
    dragging.current = true; setSlider(value);
  };
  return <section className="nc-panel" aria-label={`Xem lại ${recorder.display_name}`}>
    <div className="nc-panel-heading"><div><h3 className="flex items-center gap-2"><History className="h-5 w-5" />Xem lại · {recorder.display_name}</h3><p className="nc-eyebrow">Tìm đồ cho khách</p></div></div>
    <div className="nc-panel-body space-y-4">
      <p className="text-sm text-muted-foreground">Phát trực tiếp bản ghi từ đầu ghi. Chọn khoảng tối đa 24 giờ rồi kéo thanh thời gian để tìm sự việc. Giờ Việt Nam (UTC+7).</p>
      <form onSubmit={(event) => { event.preventDefault(); open(); }} className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <label className="space-y-1 text-sm" htmlFor={`${uid}-channel`}><span>Camera cần tìm</span><select id={`${uid}-channel`} className={cameraFieldClass} value={channel} disabled={!available} onChange={(event) => { reset(); setChannel(Number(event.target.value)); }}>{channelOptions}</select></label>
        <label className="space-y-1 text-sm" htmlFor={`${uid}-from`}><span>Từ ngày giờ</span><input id={`${uid}-from`} className={cameraFieldClass} type="datetime-local" step="1" required value={from} onChange={(event) => { reset(); setFrom(event.target.value); }} /></label>
        <label className="space-y-1 text-sm" htmlFor={`${uid}-to`}><span>Đến ngày giờ</span><input id={`${uid}-to`} className={cameraFieldClass} type="datetime-local" step="1" required value={to} onChange={(event) => { reset(); setTo(event.target.value); }} /></label>
        <Button type="submit" disabled={!available || !recorder.enabled}><History className="mr-2 h-4 w-4" />Xem khoảng thời gian</Button>
      </form>
      {qualities.length > 0 && <label className="block max-w-sm space-y-1 text-sm"><span>Chất lượng xem lại</span><select className={cameraFieldClass} value={supportedQuality} onChange={(event) => { const next = event.target.value as CameraPlaybackQuality; if (qualities.includes(next)) { setQuality(next); if (selection) seek(cursor, window, speed, next); } }}>{qualities.map((value) => <option key={value} value={value}>{{ sd: "SD 480p", hd: "HD 720p", fullhd: "Full HD 1080p", original: "Gốc · Ưu tiên tua nhanh" }[value]}</option>)}</select></label>}
      {qualities.includes("original") && <p className="text-xs text-muted-foreground">Chọn Gốc để ưu tiên tua nhanh, giữ nguyên hình từ đầu ghi. SD/HD cần xử lý thêm trên máy chủ; dùng khi mạng yếu hoặc trình duyệt không phát được bản gốc.</p>}
      {message && <p role={state === "error" ? "alert" : "status"} className="text-sm">{message}</p>}
      {pictureHint && <p role="status" className="text-sm">{pictureHint}</p>}
      {qualityNotice && <p role="status" className="text-sm">{qualityNotice}</p>}
      {window && <div className="space-y-3">
        <div className="relative bg-black">
          <video key={selection?.generation ?? "paused"} ref={video} autoPlay muted={!audible || speed !== 1} playsInline className="aspect-video max-h-[65vh] w-full object-contain" aria-label={`Video xem lại ${cameraChannelName(recorder, channel)}`} onPlaying={(event) => { if (event.currentTarget === video.current && selection && !switching.current) { setState("playing"); setPoster(undefined); } }} onTimeUpdate={(event) => updateTime(event.currentTarget)} />
          <div className="absolute bottom-2 right-2 z-20"><CameraAudioButton video={video} available={hasAudio} enabled={audible} disabled={speed !== 1 || !selection} onToggle={() => setAudible(!audible)} /></div>
          {poster && <img src={poster} alt="Khung hình trước khi chuyển mốc" className="absolute inset-0 h-full w-full object-contain" />}
          {state === "connecting" && <p role="status" className={`absolute flex items-center justify-center text-white ${poster ? "inset-x-0 bottom-0 bg-black/70 p-2 text-sm" : "inset-0 bg-black"}`}>{poster ? "Đang chuyển mốc · đang giữ khung hình trước…" : "Đang mở bản ghi…"}</p>}
          {poster && selection && state !== "connecting" && <p className="absolute inset-x-0 bottom-0 bg-black/70 p-2 text-center text-sm text-white">Ảnh của mốc trước · chưa có hình tại mốc đã chọn</p>}
          {!selection && poster && <p className="absolute inset-x-0 bottom-0 bg-black/70 p-2 text-center text-sm text-white">Đã tạm dừng</p>}
        </div>
        <div className="relative">
          <label className="block space-y-1 text-sm">Thanh thời gian · {cameraTimeLabel(window.from + slider * 1000)}<input aria-label="Thanh thời gian xem lại" className="h-11 w-full touch-none" type="range" min="0" max={Math.max(0, (window.to - window.from) / 1000 - 1)} step="1" value={slider} onPointerDown={(event) => { event.currentTarget.setPointerCapture?.(event.pointerId); dragging.current = true; }} onChange={(event) => scrub(Number(event.target.value))} onPointerUp={(event) => seek(window.from + Number(event.currentTarget.value) * 1000)} onPointerCancel={() => { finishScrub(); setSlider((cursor - window.from) / 1000); }} onBlur={finishScrub} onKeyUp={(event) => { if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) seek(window.from + Number(event.currentTarget.value) * 1000); }} /></label>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center max-sm:[&>button]:px-1">
          <span className="col-span-2 mr-auto text-sm">Vị trí ước tính: {cameraTimeLabel(cursor)}</span>
          <label className="col-span-2 flex min-w-0 items-center gap-2 text-sm"><span className="shrink-0">Tốc độ xem lại</span><select className={`${cameraFieldClass} max-sm:flex-1`} value={speed} onChange={(event) => { const next = Number(event.target.value); setSpeed(next); if (selection) seek(cursor, window, next); }}>{speeds.map((value) => <option key={value} value={value}>{value}×{value === 1 ? " · Bình thường" : ""}</option>)}</select></label>
          <Button variant="outline" onClick={() => seek(cursor - 10_000)}>Lùi 10 giây</Button><Button variant="outline" onClick={() => seek(cursor + 10_000)}>Tới 10 giây</Button>
          {selection && state !== "error" ? <Button variant="outline" onClick={() => { holdFrame(); finishScrub(); setSelection(undefined); setState("stopped"); }}><Pause className="mr-2 h-4 w-4" />Tạm dừng</Button> : <Button variant="outline" onClick={() => seek(cursor)}><Play className="mr-2 h-4 w-4" />{state === "error" ? "Thử lại" : "Tiếp tục xem"}</Button>}
          <Button variant="outline" onClick={reset}><Square className="mr-2 h-4 w-4" />Dừng xem lại</Button>
          <Button variant="outline" className="col-span-2" onClick={() => void toggleCameraFullscreen(video.current, setMessage)}><Expand className="mr-2 h-4 w-4" />Toàn màn hình</Button>
        </div>
        <p className="text-xs text-muted-foreground">Thả thanh tua để chuyển. Tốc độ áp dụng trực tiếp trên đầu ghi. Vị trí trên thanh thời gian là ước tính; đối chiếu ngày giờ trên hình khi trích xuất.</p>
      </div>}
    </div>
  </section>;
}
