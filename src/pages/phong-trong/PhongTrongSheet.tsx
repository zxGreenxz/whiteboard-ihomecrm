import { hasPrecontractDeposit } from './depositHold';
import React, { useEffect, useState, useRef, useLayoutEffect } from "react";
import { Icon, amenIcon } from "./icons";
import { STATUS_META, fmtPrice, genInfoLines, type Room, type Building } from "./sampleData";
import { useTrack } from "./useTracking";
import { testMediaSource } from '@/lib/storage/testMedia';
import { corsDownloadUrl, r2ThumbUrl } from '@/lib/storage/r2Config';
import { saleLockRemaining } from "@/lib/roomSaleLockRpc";
import { EXIT_HOLD_STATUS_LABEL, exitHoldLines, isExitHeld } from "./exitHold";
import { buildShareText } from "./shareText";
import {
  MAX_SHARE_FILES, anchorDoneMessage, classifyShareError, copyText, fetchImageFiles, fetchVideoFile, formatMB, isDesktopEnv, isInAppBrowser,
  partialMessage, pickImageDelivery, pickVideoDelivery, readDeviceEnv, shouldPrefetchImages,
  type FetchImagesResult, type ImageAction, type NetworkHint, type ShareNavigator,
} from "./roomImageShare";
import { LotsPanel, SaveImagesView, VideoPanel, type LotsPanelState, type SaveViewAction, type VideoPanelState } from "./SaveImagesPanel";
import { roomLabel } from "./roomLabel";
import { FileText } from "lucide-react";

import { isRoomVideo, roomAlbum } from '@/lib/roomMedia';

const SM = STATUS_META;
const stColor = (s: string) => `var(--st-${s})`;

function useDragScroll(ref: React.RefObject<HTMLDivElement>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let down = false, sx = 0, ss = 0, moved = false;
    const d = (e: MouseEvent) => { moved = false; if (e.target instanceof HTMLVideoElement) return; down = true; sx = e.pageX; ss = el.scrollLeft; el.classList.add("dragging"); };
    const m = (e: MouseEvent) => { if (!down) return; const dx = e.pageX - sx; if (Math.abs(dx) > 4) moved = true; el.scrollLeft = ss - dx; };
    const u = () => { down = false; el.classList.remove("dragging"); };
    const c = (e: MouseEvent) => { if (moved) { e.preventDefault(); e.stopPropagation(); } };
    el.addEventListener("mousedown", d);
    window.addEventListener("mousemove", m);
    window.addEventListener("mouseup", u);
    el.addEventListener("click", c, true);
    return () => {
      el.removeEventListener("mousedown", d);
      window.removeEventListener("mousemove", m);
      window.removeEventListener("mouseup", u);
      el.removeEventListener("click", c, true);
    };
  }, [ref]);
}

/** Bề ngang ảnh nhỏ trong hàng ảnh của thẻ phòng (ô ~84% của 400px, màn mật độ 2x). */
const GALLERY_THUMB_PX = 720;

function Gallery({ images, onZoom }: { images: string[]; onZoom: (i: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDragScroll(ref);
  return (
    <div className="gallery" ref={ref}>
      {images.map((src, i) => (
        <div className="gimg" key={src} onClick={() => { if (!isRoomVideo(src)) onZoom(i); }}>
          {/* Chỉ ảnh đầu tải ngay; còn lại lazy để không kéo 14 ảnh cùng lúc trên mobile. */}
          {/* Ảnh nhỏ (r2ThumbUrl — chỉ khi bật VITE_R2_IMAGE_RESIZE); khung xem lớn và ảnh tải/chia sẻ luôn dùng ảnh gốc. */}
          {isRoomVideo(src) ? <video src={testMediaSource(src)} controls playsInline preload="metadata" aria-label={`Video phòng ${i + 1}`} /> : <img src={testMediaSource(r2ThumbUrl(src, GALLERY_THUMB_PX))} alt={"Ảnh " + (i + 1)} draggable={false}
               loading={i === 0 ? "eager" : "lazy"} decoding="async" />}
        </div>
      ))}
    </div>
  );
}

function Lightbox({ images, index, onClose, onSaveAll }: {
  images: string[]; index: number | null; onClose: () => void;
  /** Lưu TOÀN BỘ ảnh của phòng về máy/Photos. */
  onSaveAll?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDragScroll(ref);
  const [cur, setCur] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && index != null) { el.scrollLeft = index * el.clientWidth; setCur(index); }
  }, [index]);
  const onScroll = () => { const el = ref.current; if (el) setCur(Math.round(el.scrollLeft / el.clientWidth)); };
  return (
    <div className={"lightbox" + (index != null ? " show" : "")} onClick={onClose}>
      <button className="lb-close" onClick={onClose}><Icon.Close /></button>
      <div className="lb-count">{cur + 1}/{images.length}</div>
      <div className="lb-strip" ref={ref} onScroll={onScroll} onClick={(e) => e.stopPropagation()}>
        {/* Chỉ render ảnh KHI mở lightbox (opacity:0 vẫn tải) — tránh preload trùng cả bộ ảnh. */}
        {index != null && images.map((src, i) => (
          <div className="lb-slide" key={i}>
            {isRoomVideo(src) ? <video src={testMediaSource(src)} controls playsInline preload="none" aria-label={`Video phòng ${i + 1}`} /> : <img src={testMediaSource(src)} alt={"Ảnh " + (i + 1)} loading={i === index ? "eager" : "lazy"} decoding="async" />}
          </div>
        ))}
      </div>
      {onSaveAll && (
        <button className="lb-save" onClick={(e) => { e.stopPropagation(); onSaveAll(); }}>
          <Icon.Download />Lưu tất cả ảnh
        </button>
      )}
    </div>
  );
}

function roomImages(r: Room): string[] {
  return (r.images ?? []).filter(url => !isRoomVideo(url));
}

/** Cache File[] ảnh của MỘT phòng: tải nền, báo tiến độ, huỷ khi đổi phòng. */
type FilesCacheEntry = {
  key: string;
  promise: Promise<FetchImagesResult>;
  result: FetchImagesResult | null;
  progress: { done: number; total: number };
  listeners: Set<(done: number, total: number) => void>;
  controller: AbortController | null;
};

/** Bảng nổi trên thẻ phòng: chia lô ≤10 ảnh, hoặc màn «Lưu ảnh» nhấn giữ. */
type ImagePanel =
  | { view: "lots"; action: ImageAction; state: LotsPanelState }
  | { view: "save"; action: ImageAction; note: string | null };

function connectionHint(): NetworkHint | null {
  const nav = (typeof navigator !== "undefined" ? navigator : undefined) as (Navigator & { connection?: NetworkHint }) | undefined;
  return nav?.connection ?? null;
}

export function DetailSheet({
  room, show, onClose, onToast, onGo, buildings, onQuickDeposit, onSendProof, onLock, onReleaseLock, canReleaseLock,
  onReopenHold, onExtendHold,
}: {
  room: Room | null;
  show: boolean;
  onClose: () => void;
  onToast: (m: string) => void;
  onGo: (r: Room) => void;
  buildings: Building[];
  /** Có quyền tạo cọc nhanh → hiện nút "Tạo cọc giữ phòng" (phòng chưa thuê). */
  onQuickDeposit?: (r: Room) => void;
  onSendProof?: (r: Room) => void;
  /** Có quyền lock tạm → nút "Lock tạm" cho phòng đang bán (trống/sắp trống). */
  onLock?: (r: Room) => void;
  /** Gỡ lock: hiện khi phòng đang chốt tạm và canReleaseLock(r) đúng (người lock hoặc người tạo cọc). */
  onReleaseLock?: (r: Room) => void;
  canReleaseLock?: (r: Room) => boolean;
  /** Phòng đang giữ cho khách sang nhượng: chỉ truyền khi trong app; nút hiện khi máy chủ báo exitHold.canManage. */
  onReopenHold?: (r: Room) => void;
  onExtendHold?: (r: Room) => void;
}) {
  const track = useTrack();
  const [lb, setLb] = useState<number | null>(null);
  const [panel, setPanel] = useState<ImagePanel | null>(null);
  // Bảng «Gửi video» riêng — video không bao giờ vào lô ảnh 10 tệp.
  const [video, setVideo] = useState<{ url: string; state: VideoPanelState } | null>(null);
  const videoJob = useRef<AbortController | null>(null);
  const closeVideo = () => { videoJob.current?.abort(); videoJob.current = null; setVideo(null); };
  // Mỗi lần mở/đóng bảng tăng số này; kết quả tải ảnh về muộn của bảng cũ bị bỏ qua.
  const panelSeq = useRef(0);
  const closePanel = () => { panelSeq.current++; setPanel(null); };
  const rid = room ? room.id : null;
  useEffect(() => { setLb(null); panelSeq.current++; setPanel(null); videoJob.current?.abort(); videoJob.current = null; setVideo(null); }, [rid]);
  useEffect(() => { if (!show) { panelSeq.current++; setPanel(null); videoJob.current?.abort(); videoJob.current = null; setVideo(null); } }, [show]);
  useEffect(() => () => { videoJob.current?.abort(); }, []);

  // Esc: đóng bảng lưu ảnh / khung xem ảnh trước, rồi mới đóng thẻ phòng.
  const escRef = useRef<() => void>(() => {});
  escRef.current = () => {
    if (video) closeVideo();
    else if (panel) closePanel();
    else if (lb != null) setLb(null);
    else onClose();
  };
  useEffect(() => {
    if (!show) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      escRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [show]);

  // Cache File[] ảnh theo phòng. navigator.share phải chạy TRONG cử chỉ người dùng: ảnh đã
  // sẵn (và ≤10 tệp) thì chia sẻ ngay một chạm; chưa sẵn thì bảng lô hiện tiến độ rồi mỗi
  // lô một nút (mỗi nút là một cử chỉ mới).
  const filesCache = useRef<FilesCacheEntry | null>(null);
  useEffect(() => () => { filesCache.current?.controller?.abort(); }, []);
  const ensureFiles = (rm: Room): FilesCacheEntry => {
    const urls = roomImages(rm);
    const key = rm.id + "|" + urls.join("|");
    if (!filesCache.current || filesCache.current.key !== key) {
      filesCache.current?.controller?.abort(); // phòng cũ: thôi tải tiếp
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const entry: FilesCacheEntry = {
        key, result: null, progress: { done: 0, total: urls.length }, listeners: new Set(), controller,
        promise: Promise.resolve({ files: [], total: 0, failed: 0 }),
      };
      entry.promise = fetchImageFiles(urls, {
        fileName: (i, ext) => `${rm.buildingName}-${rm.code}-${String(i + 1).padStart(2, "0")}.${ext}`,
        signal: controller?.signal,
        onProgress: (done, total) => {
          entry.progress = { done, total };
          entry.listeners.forEach((l) => l(done, total));
        },
      }).then((res) => {
        entry.result = res;
        if (!res.files.length && filesCache.current === entry) filesCache.current = null; // hỏng hết → lần sau tải lại
        return res;
      });
      filesCache.current = entry;
    }
    return filesCache.current;
  };
  // Tải sẵn ảnh khi mở thẻ — CHỈ ở máy chia sẻ tệp được (điện thoại có bảng chia sẻ) để cú
  // chạm đầu thường đã có ảnh. Bỏ qua khi Tiết kiệm dữ liệu / 2g; webview không chia sẻ tệp
  // và máy tính không tải sẵn (tốn ~2 MB ảnh gốc cho mỗi phòng chỉ xem qua).
  useEffect(() => {
    if (!show || !room || !roomImages(room).length) return;
    const env = readDeviceEnv();
    if (!env.canShareFiles || isDesktopEnv(env) || !shouldPrefetchImages(connectionHint())) return;
    ensureFiles(room);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rid, show]);

  if (!room) return null;
  const r = room;
  const images = roomAlbum(r.images ?? []);
  const photos = roomImages(r);
  const videos = (r.images ?? []).filter(isRoomVideo);
  const videoLabel = isDesktopEnv(readDeviceEnv()) ? "Tải video" : "Gửi video";
  const label = roomLabel(r);

  // Phong cung toa (con trong) de chuyen nhanh truoc/sau
  const building = buildings.find((b) => b.id === r.buildingId);
  const siblings = building
    ? building.rooms.filter((x) => x.status !== "rented" || hasPrecontractDeposit(x) || isExitHeld(x)).sort((a, b) => b.floor - a.floor || a.no - b.no)
    : [r];
  const idx = siblings.findIndex((x) => x.id === r.id);
  const prev = idx > 0 ? siblings[idx - 1] : null;
  const next = idx >= 0 && idx < siblings.length - 1 ? siblings[idx + 1] : null;

  // Phòng "khách nhờ sale / pass": liên hệ là CỦA KHÁCH — TRỪ KHI khách chọn
  // "Liên hệ quản lý" (passContactManager) thì ẩn SĐT khách, dùng QL/hotline tòa.
  const isPass = r.status === "pass";
  const passViaManager = isPass && !!r.passContactManager;
  const useCustomerContact = isPass && !passViaManager;
  const contactName = useCustomerContact
    ? (r.passContactName?.trim() || "khách")
    : (building?.manager || 'quản lý');
  const contactPhone = useCustomerContact
    ? (r.passContactPhone?.trim() || building?.phone || '')
    : (building?.phone || '');
  const contactDigits = contactPhone.replace(/\D/g, '');

  // Helper: ghi sự kiện gắn phòng hiện hành.
  const trackRoom = (type: Parameters<typeof track.track>[0], meta?: Record<string, unknown>) =>
    track.track(type, {
      room_id: r.id, room_code: r.code, room_name: label,
      building_id: r.buildingId, building_name: r.buildingName, metadata: meta,
    });
  /** Mã lý do lỗi ngắn (không dữ liệu khách) — event_type 'error' sẵn có, where = download|share. */
  const reportError = (action: ImageAction, code: string) =>
    track.trackError({ kind: "ui", where: action, msg: code, room_id: r.id });

  const doCall = () => {
    trackRoom("contact_click", { channel: "call", is_pass: isPass });
    onToast("Đang gọi " + contactName + " để giữ phòng…");
    window.location.href = "tel:" + contactDigits;
  };
  const doZalo = () => {
    trackRoom("contact_click", { channel: "zalo", is_pass: isPass });
    window.open("https://zalo.me/" + contactDigits, "_blank");
  };
  const doRoute = () => {
    trackRoom("directions");
    // Link Chỉ đường riêng từng tòa nếu đã set; chưa có -> tìm theo địa chỉ.
    const url = building?.mapUrl
      || "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(r.buildingAddr);
    window.open(url, "_blank");
  };

  const shareText = () => buildShareText(r, building);
  const shareTitle = r.buildingName + " · " + r.code;

  /** Chỉ gửi chữ: navigator.share (chữ) → không được thì sao chép vào bộ nhớ tạm. */
  const shareTextOnly = async (copiedMsg: string) => {
    const text = shareText();
    const nav = navigator as ShareNavigator;
    if (nav.share) {
      try {
        await nav.share({ title: shareTitle, text });
        trackRoom("share", { mode: "share_text", via: "share" });
        return;
      } catch (e) {
        const c = classifyShareError(e, { ready: true, files: 0 });
        if (c.kind === "aborted") return;
        reportError("share", "text_" + c.code);
      }
    }
    if (await copyText(text)) {
      trackRoom("share", { mode: "share_text", via: "clipboard" });
      onToast(copiedMsg);
      return;
    }
    reportError("share", "clipboard_failed");
    onToast("Không chia sẻ được — bấm thử lại");
  };

  const openSaveView = (action: ImageAction, note: string | null) => {
    panelSeq.current++;
    setPanel({ view: "save", action, note });
  };

  /** Lô ảnh ĐÃ sẵn → navigator.share ngay trong cử chỉ hiện tại. Không bao giờ mời «bấm lại». */
  const shareLot = (action: ImageAction, lotIndex: number, files: File[], lots: number, total: number) => {
    const nav = navigator as ShareNavigator;
    let allowed = false;
    try { allowed = !!nav.share && !!nav.canShare && nav.canShare({ files }); } catch { allowed = false; }
    if (!allowed || !nav.share) {
      reportError(action, "cannot_share_lot");
      openSaveView(action, "Máy không gửi được nhóm ảnh này — nhấn giữ từng ảnh để lưu.");
      return;
    }
    const data = action === "share" && lotIndex === 0 ? { title: shareTitle, text: shareText(), files } : { files };
    let pending: Promise<void>;
    try { pending = nav.share(data); } catch (e) { pending = Promise.reject(e); }
    pending.then(() => {
      trackRoom(action, { mode: "share_files", lot: lotIndex + 1, lots, files: files.length, total });
      if (lots === 1) {
        closePanel();
        const partial = partialMessage(files.length, total);
        if (partial) onToast(partial);
      } else {
        setPanel((p) => p && p.view === "lots" && p.state.phase === "ready" && !p.state.sent.includes(lotIndex)
          ? { ...p, state: { ...p.state, sent: [...p.state.sent, lotIndex] } } : p);
      }
    }, (e: unknown) => {
      const c = classifyShareError(e, { ready: true, files: files.length });
      if (c.kind === "aborted") return;
      reportError(action, c.code);
      openSaveView(action, action === "share"
        ? "Máy từ chối gửi ảnh — gửi thông tin phòng bằng nút dưới, rồi nhấn giữ từng ảnh để lưu."
        : "Máy từ chối lưu ảnh — nhấn giữ từng ảnh để lưu.");
    });
  };

  /** Máy tính: tải lần lượt bằng <a download>. Chỉ báo «đã gửi lệnh» — trình duyệt có thể chặn. */
  const runAnchors = async (res: FetchImagesResult) => {
    let sent = 0;
    for (const file of res.files) {
      try {
        const url = URL.createObjectURL(file);
        const a = document.createElement("a");
        a.href = url;
        a.download = file.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
        sent++;
      } catch { /* bỏ qua ảnh lỗi */ }
      await new Promise((rs) => window.setTimeout(rs, 350)); // né trình duyệt chặn tải hàng loạt
    }
    trackRoom("download", { mode: "anchor", files: sent, total: res.total });
    onToast(anchorDoneMessage(sent, res.total));
  };

  /** Bảng lô: tiến độ «Đang chuẩn bị 7/18 ảnh» → các nút «Lưu ảnh 1–10», «Lưu ảnh 11–18». */
  const openLots = (action: ImageAction, entry: FilesCacheEntry, anchor: boolean) => {
    const seq = ++panelSeq.current;
    const total = entry.progress.total;
    setPanel({ view: "lots", action, state: { phase: "preparing", done: entry.progress.done, total } });
    const onProgress = (done: number, t: number) => {
      if (panelSeq.current !== seq) return;
      setPanel((p) => p && p.view === "lots" && p.state.phase === "preparing" ? { ...p, state: { phase: "preparing", done, total: t } } : p);
    };
    entry.listeners.add(onProgress);
    void entry.promise.then((res) => {
      entry.listeners.delete(onProgress);
      if (panelSeq.current !== seq) return;
      if (!res.files.length) {
        reportError(action, "no_images");
        setPanel({ view: "lots", action, state: { phase: "failed", total: res.total } });
        return;
      }
      if (res.failed) reportError(action, `partial_images ${res.files.length}/${res.total}`);
      if (anchor) {
        panelSeq.current++;
        setPanel(null);
        void runAnchors(res);
        return;
      }
      setPanel({ view: "lots", action, state: { phase: "ready", files: res.files, total: res.total, sent: [] } });
    });
  };

  /** Nút «Tải ảnh» / «Chia sẻ» (và «Lưu tất cả ảnh» trong khung xem ảnh). */
  const startImages = (action: ImageAction) => {
    if (!photos.length) {
      if (action === "share") void shareTextOnly("Đã sao chép thông tin phòng");
      return;
    }
    const env = readDeviceEnv();
    const delivery = pickImageDelivery(action, env);
    if (delivery === "text") {
      void shareTextOnly("Đã sao chép thông tin phòng — bấm Tải ảnh để lấy ảnh gửi kèm");
      return;
    }
    if (delivery === "save_view") {
      if (action === "share") void copyText(shareText()).then((ok) => { if (ok) onToast("Đã sao chép thông tin phòng — nhấn giữ ảnh để lưu rồi gửi kèm"); });
      trackRoom(action, { mode: "save_view", files: photos.length, in_app: isInAppBrowser(env.ua) });
      openSaveView(action, null);
      return;
    }
    const entry = ensureFiles(r);
    const ready = entry.result;
    if (delivery === "share_files" && ready && ready.files.length > 0 && ready.files.length <= MAX_SHARE_FILES) {
      shareLot(action, 0, ready.files, 1, ready.total); // một chạm: ảnh đã sẵn, ≤10 tệp
      return;
    }
    openLots(action, entry, delivery === "anchor");
  };
  const doDownload = () => startImages("download");
  const doShare = () => startImages("share");

  // «Thử lại» đi lại ĐÚNG đường của lần mở đầu: máy tính bấm Tải ảnh thì tải về (<a download>),
  // không ra bảng lô chia sẻ (lỗi Đợt 1: luôn truyền anchor=false).
  const retryLots = () => {
    if (!panel) return;
    filesCache.current = null;
    const anchor = pickImageDelivery(panel.action, readDeviceEnv()) === "anchor";
    openLots(panel.action, ensureFiles(r), anchor);
  };

  /* ---- Video: nút riêng «Tải video» (máy tính) / «Gửi video» (điện thoại) ---- */
  const videoName = (i: number, ext: string) =>
    `${r.buildingName}-${r.code}-video${videos.length > 1 ? `-${i + 1}` : ""}.${ext}`;
  const toVideoLink = (note: string) => setVideo((v) => v && { ...v, state: { phase: "link", note } });

  const startVideo = (url: string, i: number) => {
    const src = String(testMediaSource(url) ?? "");
    const delivery = pickVideoDelivery(readDeviceEnv());
    if (delivery === "download_link") {
      // Worker `/file?dl=1` trả tệp đính kèm; Worker cũ chỉ mở video ở thẻ mới — câu báo nói rõ cả hai.
      const a = document.createElement("a");
      a.href = corsDownloadUrl(src, videoName(i, "mp4"));
      a.download = videoName(i, "mp4");
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      document.body.appendChild(a);
      a.click();
      a.remove();
      trackRoom("download", { kind: "video", mode: "link" });
      onToast("Đã mở link tải video — nếu trình duyệt chỉ phát video, bấm chuột phải → Lưu video");
      return;
    }
    if (delivery === "share_link") {
      setVideo({ url: src, state: { phase: "link", note: "Máy này không gửi được tệp video — gửi link video cho khách." } });
      return;
    }
    videoJob.current?.abort();
    const job = typeof AbortController !== "undefined" ? new AbortController() : null;
    videoJob.current = job;
    setVideo({ url: src, state: { phase: "preparing", loaded: 0, total: null } });
    void fetchVideoFile(src, {
      fileName: (ext) => videoName(i, ext),
      signal: job?.signal,
      onProgress: (loaded, total) => {
        if (videoJob.current !== job) return;
        setVideo((v) => v && v.state.phase === "preparing" ? { ...v, state: { phase: "preparing", loaded, total } } : v);
      },
    }).then((res) => {
      if (videoJob.current !== job) return;
      if (res.kind === "file") { setVideo((v) => v && { ...v, state: { phase: "ready", file: res.file } }); return; }
      if (res.kind === "too_big") {
        reportError("share", "video_too_big");
        toVideoLink(`Video${res.bytes ? ` ${formatMB(res.bytes)}` : ""} quá lớn để gửi thành tệp — gửi link video cho khách.`);
        return;
      }
      reportError("share", res.code);
      toVideoLink("Không tải được video — gửi link video cho khách.");
    });
  };

  /** Tệp video đã sẵn → navigator.share ngay trong cú chạm «Gửi video». */
  const shareVideoFile = (file: File) => {
    const nav = navigator as ShareNavigator;
    let allowed = false;
    try { allowed = !!nav.share && !!nav.canShare && nav.canShare({ files: [file] }); } catch { allowed = false; }
    if (!allowed || !nav.share) {
      reportError("share", "video_cannot_share");
      toVideoLink("Máy không gửi được tệp video — gửi link video cho khách.");
      return;
    }
    let pending: Promise<void>;
    try { pending = nav.share({ files: [file] }); } catch (e) { pending = Promise.reject(e); }
    pending.then(() => {
      trackRoom("share", { kind: "video", mode: "share_files", files: 1, bytes: file.size });
      closeVideo();
    }, (e: unknown) => {
      const c = classifyShareError(e, { ready: true, files: 1 });
      if (c.kind === "aborted") return;
      reportError("share", "video_" + c.code);
      toVideoLink("Máy từ chối gửi tệp video — gửi link video cho khách.");
    });
  };

  const shareVideoLink = () => {
    const v = video;
    const nav = navigator as ShareNavigator;
    if (!v || !nav.share) return;
    let pending: Promise<void>;
    try { pending = nav.share({ title: shareTitle, text: `Video phòng ${label} · ${r.buildingName}`, url: v.url }); } catch (e) { pending = Promise.reject(e); }
    pending.then(() => {
      trackRoom("share", { kind: "video", mode: "share_link" });
      closeVideo();
    }, (e: unknown) => {
      const c = classifyShareError(e, { ready: true, files: 0 });
      if (c.kind === "aborted") return;
      reportError("share", "video_link_" + c.code);
      onToast("Không mở được bảng chia sẻ — bấm «Sao chép link video»");
    });
  };

  const copyVideoLink = () => {
    const v = video;
    if (!v) return;
    void copyText(v.url).then((ok) => {
      if (ok) {
        trackRoom("share", { kind: "video", mode: "clipboard" });
        onToast("Đã sao chép link video — dán vào Zalo để gửi khách");
      } else {
        reportError("share", "video_clipboard_failed");
        onToast("Không sao chép được link video");
      }
    });
  };

  const saveActions = (action: ImageAction): SaveViewAction[] => {
    const list: SaveViewAction[] = [];
    if (action === "share") {
      list.push({ label: "Gửi thông tin phòng", icon: <Icon.Share />, primary: true,
        onClick: () => void shareTextOnly("Đã sao chép thông tin phòng") });
    }
    if (isInAppBrowser(typeof navigator !== "undefined" ? navigator.userAgent : "")) {
      list.push({ label: "Sao chép link để mở bằng trình duyệt", icon: <Icon.Copy />,
        onClick: () => void copyText(window.location.href).then((ok) =>
          onToast(ok ? "Đã sao chép link — dán vào Safari/Chrome để lưu ảnh" : "Không sao chép được link")) });
    }
    return list;
  };

  return (
    <>
      <div className={"sheet-scrim" + (show ? " show" : "")} onClick={onClose} />
      <div className={"phong-trong-sheet" + (show ? " show" : "")}>
        <button className="sheet-close" onClick={onClose} aria-label="Đóng" title="Đóng"><Icon.Close /></button>
        <div className="sheet-grab" onClick={onClose} />
        <div className="sheet-scroll">
          {images.length ? show && <Gallery key={r.id} images={images} onZoom={(i) => { trackRoom("image_view", { index: i }); setLb(i); }} /> : <div className="empty">Chưa có ảnh phòng</div>}
          {videos.length > 0 && (
            <div className="video-row">
              {videos.map((v, i) => (
                <button key={v} type="button" className="video-btn" onClick={() => startVideo(v, i)}>
                  <Icon.Video />{videoLabel}{videos.length > 1 ? ` ${i + 1}` : ""}
                </button>
              ))}
              <span className="video-hint">Video gửi riêng, không kèm lô ảnh</span>
            </div>
          )}

          <div className="sheet-body">
            <div className="sh-head">
              <div>
                <div className="sh-price">{fmtPrice(r.price)}<small> triệu/tháng</small></div>
                <div className="sh-sub">{r.buildingName} · Phòng {r.code}</div>
              </div>
              <span className="sh-statbadge" style={{
                background: `var(--st-${r.status}-bg)`, color: stColor(r.status),
                border: `1px solid var(--st-${r.status}-line)`,
              }}>
                <i className="bd" style={{ background: stColor(r.status) }} />{r.saleFact?.label || SM[r.status].label}
              </span>
            </div>

            {r.status === "locked" && r.saleLock && (
              <div className="ql-banner" role="status">
                <b>Đã chốt tạm · {saleLockRemaining(r.saleLock.expiresAt)}</b>
                <span>Lock bởi {r.saleLock.lockedByMe ? "bạn" : r.saleLock.lockedByName} · {r.saleLock.hours} giờ · chờ quản lý tạo phiếu cọc</span>
                {r.saleLock.note && <span>Ghi chú: {r.saleLock.note}</span>}
              </div>
            )}

            {r.exitHold && (
              <div className={"eh-banner" + (r.exitHold.active ? "" : " expired")} role="note" aria-label="Giữ phòng cho khách sang nhượng">
                {(r.exitHold.active ? [EXIT_HOLD_STATUS_LABEL, ...exitHoldLines(r.exitHold)] : exitHoldLines(r.exitHold))
                  .map((line, i) => i === 0 ? <b key={line}>{line}</b> : <span key={line}>{line}</span>)}
              </div>
            )}

            {onSendProof && <button type="button" className="qd-trigger" onClick={() => onSendProof(r)}>
              <FileText size={17} />Gửi giấy cọc phòng này
            </button>}
            {/* Phòng đang giữ cho khách sang nhượng: người khác vẫn cọc được (máy chủ quyết định). */}
            {onQuickDeposit && (r.status !== "rented" || hasPrecontractDeposit(r) || isExitHeld(r)) && (
              <button className="qd-trigger" onClick={() => onQuickDeposit(r)}>
                <Icon.Money />{r.status === "locked" ? "Tạo phiếu cọc" : "Tạo cọc giữ phòng"}
              </button>
            )}
            {onReopenHold && r.exitHold?.canManage && r.exitHold.active && (
              <button className="eh-trigger" onClick={() => onReopenHold(r)}>
                <Icon.Tag />Mở bán lại
              </button>
            )}
            {onExtendHold && r.exitHold?.canManage && (
              <button className="eh-trigger" onClick={() => onExtendHold(r)}>
                <Icon.Refresh />Giữ tiếp
              </button>
            )}
            {onLock && (r.status === "free" || r.status === "soon") && (
              <button className="ql-trigger" onClick={() => onLock(r)}>
                <Icon.Lock />Lock tạm
              </button>
            )}
            {onReleaseLock && r.status === "locked" && r.saleLock && canReleaseLock?.(r) && (
              <button className="ql-trigger" onClick={() => onReleaseLock(r)}>
                <Icon.Lock />Gỡ lock
              </button>
            )}

            <div className="specs">
              {r.area > 0 && <div className="spec"><div className="sp-lbl">Diện tích</div><div className="sp-val">{r.area}<small>m²</small></div></div>}
              <div className="spec"><div className="sp-lbl">Loại phòng</div><div className="sp-val">{r.type || "—"}</div></div>
              <div className="spec"><div className="sp-lbl">Vị trí</div><div className="sp-val">T{r.floor}</div></div>
            </div>

            {r.saleFact && r.saleFact.kind !== 'ready' && r.status !== 'pass' && r.status !== 'rented' && (
              <div className="note-box">
                <Icon.Calendar />
                {r.saleFact.label}
              </div>
            )}

            {r.saleNote && (
              <div className="note-box" style={{ background: "var(--st-free-bg)", borderColor: "var(--st-free-line)", color: "var(--st-free)" }}>
                <Icon.Money />
                <span><b>Khuyến mãi:</b> {r.saleNote}</span>
              </div>
            )}

            {r.saleBonus && (
              <div className="note-box" style={{ background: "var(--st-soon-bg)", borderColor: "var(--st-soon-line)", color: "var(--st-soon)" }}>
                <Icon.Tag />
                <span><b>Thưởng sale:</b> {r.saleBonus}</span>
              </div>
            )}

            {isPass && (passViaManager || r.passContactPhone || r.passContactName || r.passSalePolicy || r.passAvailDate) && (
              <div className="note-box" style={{ background: "var(--st-pass-bg)", borderColor: "var(--st-pass-line)", color: "var(--st-pass)" }}>
                <Icon.Tag />
                <span>
                  <b>Khách pass phòng</b>
                  {passViaManager ? (
                    <> — Liên hệ quản lý để xem phòng</>
                  ) : (r.passContactPhone || r.passContactName) && (
                    <> — Liên hệ: {r.passContactPhone || "—"}{r.passContactName ? ` (${r.passContactName})` : ""}</>
                  )}
                  {r.passAvailDate && <><br />Dự kiến trống từ {r.passAvailDate}</>}
                  {r.passSalePolicy && <><br />{r.passSalePolicy}</>}
                </span>
              </div>
            )}

            <p className="sh-section-lbl">Nội thất</p>
            <div className="amen-grid">
              {r.amenities.map((a) => (<span className="amen-pill" key={a}>{amenIcon(a)}{a}</span>))}
            </div>

            {genInfoLines(building).length > 0 && <p className="sh-section-lbl">Mô tả</p>}
            {/* Thông tin chung: điện + thang máy/bộ lấy theo TÒA; nước/PDV/tiện ích chung */}
            <div className="gen-info">
              {genInfoLines(building).map((t, i) => (
                <div className="gen-info-line" key={i}><i className="gi-dot" />{t}</div>
              ))}
            </div>

            <p className="sh-section-lbl">Địa chỉ</p>
            <div className="addr-row">
              <span className="amen-pill addr-pill"><Icon.Pin />{r.buildingAddr}</span>
              <button type="button" className="addr-route" onClick={doRoute}><Icon.Route />Chỉ đường</button>
            </div>
          </div>
        </div>

        {/* Thanh cố định: Tải ảnh + Chia sẻ + chuyển phòng ở hàng trên, Gọi + Zalo ở hàng dưới (gần ngón cái). */}
        <div className="sh-actions">
          <div className="sh-row">
            <button className="btn btn-tool" onClick={doDownload} disabled={!photos.length}><Icon.Download />Tải ảnh</button>
            <button className="btn btn-tool" onClick={doShare}><Icon.Share />Chia sẻ</button>
            <button className="btn btn-nav prev" disabled={!prev} onClick={() => prev && onGo(prev)} title="Phòng trước" aria-label="Phòng trước">
              <Icon.Chevron />
            </button>
            <button className="btn btn-nav" disabled={!next} onClick={() => next && onGo(next)} title="Phòng sau" aria-label="Phòng sau">
              <Icon.Chevron />
            </button>
          </div>
          <div className="sh-row">
            <button className="btn btn-primary btn-half" onClick={doCall} disabled={!contactDigits}><Icon.Phone />{contactDigits ? (useCustomerContact ? 'Gọi khách' : 'Gọi Quản Lý') : 'Chưa có số liên hệ'}</button>
            <button className="btn btn-zalo btn-half" onClick={doZalo} disabled={!contactDigits}><Icon.Chat />Zalo</button>
          </div>
        </div>
      </div>
      <Lightbox images={images} index={show ? lb : null} onClose={() => setLb(null)} onSaveAll={photos.length ? doDownload : undefined} />
      {show && panel?.view === "lots" && (
        <LotsPanel action={panel.action} state={panel.state} onClose={closePanel} onRetry={retryLots}
          onSaveView={() => openSaveView(panel.action, null)}
          onShareLot={(i, files, lots) => shareLot(panel.action, i, files, lots, panel.state.phase === "ready" ? panel.state.total : files.length)} />
      )}
      {show && video && (
        <VideoPanel state={video.state} canShareLink={typeof navigator !== "undefined" && !!(navigator as ShareNavigator).share}
          onShareFile={shareVideoFile} onShareLink={shareVideoLink} onCopyLink={copyVideoLink} onClose={closeVideo} />
      )}
      {show && panel?.view === "save" && (
        <SaveImagesView
          title={`Lưu ảnh · ${r.buildingName} · Phòng ${label}`}
          hint="Nhấn giữ từng ảnh → chọn «Lưu ảnh» (hoặc «Thêm vào Ảnh»)."
          note={panel.note}
          images={photos.map((src, i) => {
            const original = String(testMediaSource(src) ?? "");
            const name = `${r.buildingName}-${r.code}-${String(i + 1).padStart(2, "0")}.jpg`;
            const href = corsDownloadUrl(original, name);
            return { src: original, alt: `Ảnh ${i + 1}`, download: href !== original ? { href, name } : undefined };
          })}
          actions={saveActions(panel.action)}
          onClose={closePanel} />
      )}
    </>
  );
}

export function Toast({ msg, show }: { msg: string; show: boolean }) {
  return (<div className={"toast" + (show ? " show" : "")}><Icon.Check />{msg}</div>);
}
