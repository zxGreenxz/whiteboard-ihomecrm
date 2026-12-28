import { hasPrecontractDeposit } from './depositHold';
import React, { useEffect, useState, useRef, useLayoutEffect } from "react";
import { Icon, amenIcon } from "./icons";
import { STATUS_META, fmtPrice, genInfoLines, type Room, type Building } from "./sampleData";
import { isUnavailableTestMedia, TEST_MEDIA_MESSAGE, testMediaSource } from '@/lib/storage/testMedia';
import { saleLockRemaining } from "@/lib/roomSaleLockRpc";
import { EXIT_HOLD_STATUS_LABEL, exitHoldLines, isExitHeld } from "./exitHold";
import { buildShareText, promoNotice } from "./shareText";
import { copyText, fetchMedia, inLots, PER_SHARE, readDevice, saveToDownloads, savingWay, shareFiles } from "./sale-link/photoFiles";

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

function Gallery({ images, onZoom }: { images: string[]; onZoom: (i: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDragScroll(ref);
  return (
    <div className="gallery" ref={ref}>
      {images.map((src, i) => (
        <div className="gimg" key={src} onClick={() => { if (!isRoomVideo(src)) onZoom(i); }}>
          {/* Chỉ ảnh đầu tải ngay; còn lại lazy để không kéo 14 ảnh cùng lúc trên mobile. */}
          {isRoomVideo(src) ? <video src={testMediaSource(src)} controls playsInline preload="metadata" aria-label={`Video phòng ${i + 1}`} /> : <img src={testMediaSource(src)} alt={"Ảnh " + (i + 1)} draggable={false}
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
            {isRoomVideo(src) ? <video src={testMediaSource(src)} controls playsInline preload="none" aria-label={`Video phòng ${i + 1}`} /> : <img src={testMediaSource(src)} alt={"Ảnh " + (i + 1)} draggable={false} loading={i === index ? "eager" : "lazy"} decoding="async" />}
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
/** Khoá bộ ảnh: đổi phòng hoặc đổi ảnh (danh sách tự làm mới) thì tải lại và chia lô lại từ đầu. */
const photoSetKey = (r: Room) => [r.id, ...roomImages(r)].join("\n");

// Tải TOÀN BỘ ảnh phòng thành File[] (tên theo Tòa-Phòng-STT) để chia sẻ / tải về.
// allSettled: 1 ảnh lỗi không làm hỏng cả batch. fetchMedia đi qua Worker /file (có CORS) và
// bỏ trang lỗi (HTTP 404, JSON), nên số ảnh báo cho người dùng là số ảnh thật.
async function fetchImageFiles(r: Room): Promise<File[]> {
  const results = await Promise.allSettled(roomImages(r).map(async (src, i) => {
    if (isUnavailableTestMedia(src)) throw new Error(TEST_MEDIA_MESSAGE);
    return fetchMedia(src, `${r.buildingName}-${r.code}-${String(i + 1).padStart(2, "0")}`);
  }));
  return results.filter((s): s is PromiseFulfilledResult<File> => s.status === "fulfilled").map((s) => s.value);
}

/** `files` có khi đã tải xong: cú bấm dùng thẳng, không chờ, để navigator.share còn nằm trong cú bấm. */
type FilesCacheEntry = { key: string; promise: Promise<File[]>; files: File[] | null };
/** Con trỏ lô cho từng nút, theo bộ ảnh. `refused`: máy đã từ chối khi ảnh có sẵn, tức từ chối thật. */
type Batch = { key: string; next: number; refused: boolean };
type BatchKind = "download" | "share";
type ShareResult = "done" | "closed" | "refused";

const HOLD_HINT = "Nhấn giữ từng ảnh để lưu";
const isAbort = (e: unknown) => typeof e === "object" && e !== null && "name" in e && e.name === "AbortError";

/** Như shareFiles nhưng kèm chữ: lô đầu của nút Chia sẻ. */
async function shareWithText(data: { title: string; text: string; files: File[] }): Promise<ShareResult> {
  try {
    await navigator.share(data);
    return "done";
  } catch (e) {
    return isAbort(e) ? "closed" : "refused";
  }
}

/** Máy báo trước là không nhận lô này (loại tệp lạ) thì khỏi gọi share. */
function canShareLot(files: File[]): boolean {
  try { return typeof navigator.canShare !== "function" || navigator.canShare({ files }); } catch { return false; }
}

export function DetailSheet({
  room, show, onClose, onToast, onGo, buildings, onQuickDeposit, onLock, onReleaseLock, canReleaseLock,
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
  /** Có quyền lock tạm → nút "Lock tạm" cho phòng đang bán (trống/sắp trống). */
  onLock?: (r: Room) => void;
  /** Gỡ lock: hiện khi phòng đang chốt tạm và canReleaseLock(r) đúng (người lock hoặc người tạo cọc). */
  onReleaseLock?: (r: Room) => void;
  canReleaseLock?: (r: Room) => boolean;
  /** Phòng đang giữ cho khách sang nhượng: chỉ truyền khi trong app; nút hiện khi máy chủ báo exitHold.canManage. */
  onReopenHold?: (r: Room) => void;
  onExtendHold?: (r: Room) => void;
}) {
  const [lb, setLb] = useState<number | null>(null);
  const rid = room ? room.id : null;
  useEffect(() => { setLb(null); }, [rid]);
  // Cache File[] ảnh theo bộ ảnh của phòng: iPhone/Android đòi navigator.share chạy TRONG cú
  // bấm (~5 giây); bấm rồi mới tải 10+ ảnh là quá hạn, máy từ chối. Ảnh đã sẵn thì dùng ngay.
  const filesCache = useRef<FilesCacheEntry | null>(null);
  const ensureFiles = (rm: Room): FilesCacheEntry => {
    const key = photoSetKey(rm);
    if (!filesCache.current || filesCache.current.key !== key) {
      const entry: FilesCacheEntry = { key, promise: Promise.resolve([]), files: null };
      entry.promise = fetchImageFiles(rm).then((fs) => {
        if (fs.length) entry.files = fs;
        else if (filesCache.current === entry) filesCache.current = null; // lỗi hết -> cho phép thử lại
        return fs;
      });
      filesCache.current = entry;
    }
    return filesCache.current;
  };
  const batches = useRef<Record<BatchKind, Batch | null>>({ download: null, share: null });
  const batchOf = (kind: BatchKind, key: string): Batch => {
    const current = batches.current[kind];
    if (current && current.key === key) return current;
    const fresh: Batch = { key, next: 0, refused: false };
    batches.current[kind] = fresh;
    return fresh;
  };
  // Tải sẵn ảnh ngay khi mở sheet → cú chạm "Tải ảnh"/"Chia sẻ" đầu tiên thường đã có
  // ảnh trong cache, share/download chạy gọn trong cửa sổ user-gesture (~5s) nên không
  // bị Android/iOS từ chối. Mạng quá chậm chưa kịp -> mời "bấm lại" một lần bên dưới.
  const photoKey = room ? photoSetKey(room) : null;
  useEffect(() => {
    if (show && room) ensureFiles(room);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photoKey, show]);
  // Bộ ảnh đang mở: chờ ảnh xong mà người dùng đã sang phòng khác hoặc đóng thẻ thì bỏ lượt đó.
  const shownKey = useRef<string | null>(null);
  useEffect(() => { shownKey.current = show ? photoKey : null; }, [show, photoKey]);
  // Một lượt tải/chia sẻ một lúc. Bấm thêm khi bảng chia sẻ chưa đóng thì máy báo InvalidStateError;
  // tính lỗi đó là "từ chối thật" sẽ đẩy nhầm sang nhấn giữ.
  const busy = useRef(false);
  const oneAtATime = (run: () => Promise<void>) => async () => {
    if (busy.current) return;
    busy.current = true;
    try { await run(); } finally { busy.current = false; }
  };
  if (!room) return null;
  const r = room;
  const images = roomAlbum(r.images ?? []);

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

  const doCall = () => {
    onToast("Đang gọi " + contactName + " để giữ phòng…");
    window.location.href = "tel:" + contactDigits;
  };
  const doZalo = () => { window.open("https://zalo.me/" + contactDigits, "_blank"); };
  const doRoute = () => {
    // Link Chỉ đường riêng từng tòa nếu đã set; chưa có -> tìm theo địa chỉ.
    const url = building?.mapUrl
      || "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(r.buildingAddr);
    window.open(url, "_blank");
  };
  // Đường 'hold' (khung web trong Zalo/Facebook, máy không nhận tệp, hoặc máy đã từ chối thật):
  // mở ảnh lớn ở ảnh đầu để nhấn giữ từng ảnh.
  const openHold = (msg: string = HOLD_HINT) => {
    setLb((cur) => cur ?? Math.max(0, images.findIndex((src) => !isRoomVideo(src))));
    onToast(msg);
  };
  /** Ảnh hỏng không lấy được: nói rõ để người dùng không tưởng đã đủ bộ. */
  const missedNote = (got: number) => {
    const missed = roomImages(r).length - got;
    return missed > 0 ? ` (${missed} ảnh không lấy được)` : "";
  };
  /** Câu báo khi xong lô cuối. Một lô đủ ảnh thì bảng chia sẻ đã là phản hồi, khỏi báo. */
  const doneMessage = (verb: "lưu" | "gửi", got: number, lots: number): string | null => {
    const note = missedNote(got);
    if (note) return `Đã ${verb} ${got} ảnh${note}`;
    return lots > 1 ? `Đã ${verb} đủ ${got} ảnh` : null;
  };
  /** Gửi lô kế tiếp, tối đa PER_SHARE ảnh: Chrome từ chối cả lượt khi quá 10 tệp. Mỗi cú bấm một lô. */
  const shareNextLot = async (kind: BatchKind, files: File[], withText?: { title: string; text: string }) => {
    const batch = batchOf(kind, photoSetKey(r));
    const lots = inLots(files, PER_SHARE);
    if (batch.next >= lots.length) batch.next = 0;
    const index = batch.next;
    const lot = lots[index] ?? [];
    // canShare báo không nhận lô này: từ chối thật dù ảnh sẵn hay chưa, khỏi mời bấm lại.
    const blocked = !canShareLot(lot);
    const result: ShareResult = blocked ? "refused"
      : index === 0 && withText ? await shareWithText({ ...withText, files: lot })
        : await shareFiles(lot);
    const last = index + 1 >= lots.length;
    if (result === "done") batch.next = last ? 0 : index + 1; // xong hết thì lần sau làm lại từ đầu
    const sent = result === "done" ? Math.min(files.length, (index + 1) * PER_SHARE) : 0;
    return { result, batch, sent, left: result === "done" && !last ? files.length - sent : 0, lots: lots.length, blocked, first: index === 0 };
  };

  // Gửi khách: ảnh (theo lô ≤ 10) + chữ. Lô đầu kèm chữ, lô sau chỉ ảnh. Phòng không có ảnh
  // hay máy không chia sẻ tệp: chỉ chia sẻ chữ, không được thì chép chữ.
  const doShare = oneAtATime(async () => {
    const text = buildShareText(r, building);
    // Tin đã bỏ thưởng sale gõ trong ô Khuyến mãi: nói cho người gửi biết; ưu đãi của khách cũng rơi thì nhắc tự ghi thêm.
    const promoHint = promoNotice(r);
    const withHint = (msg: string | null) => [msg, promoHint].filter(Boolean).join(". ");
    const title = r.buildingName + " · " + r.code;
    const key = photoSetKey(r);
    if (roomImages(r).length && readDevice().sharesFiles && !batchOf("share", key).refused) {
      // ready: ảnh có sẵn TRƯỚC cú bấm, nên máy từ chối lúc đó là từ chối thật, không phải hết hạn cử chỉ.
      // Có sẵn thì `entry.files ?? await …` không chờ gì: navigator.share chạy ngay trong cú bấm.
      const entry = ensureFiles(r);
      const ready = entry.files !== null;
      if (!ready) onToast("Đang chuẩn bị ảnh + thông tin nhà…");
      const files = entry.files ?? await entry.promise;
      if (shownKey.current !== key) return;
      if (files.length) {
        const step = await shareNextLot("share", files, { title, text });
        if (step.result === "closed") return; // tự đóng bảng: im lặng, bấm lại gửi đúng lô này
        if (step.result === "done") {
          const msg = step.left ? `Đã gửi ${step.sent}/${files.length} ảnh — bấm Chia sẻ lần nữa để gửi ${step.left} ảnh còn lại`
            : doneMessage("gửi", files.length, step.lots);
          const shown = step.first ? withHint(msg) : msg; // chữ chỉ đi cùng lô đầu
          if (shown) onToast(shown);
          return;
        }
        // Ảnh chưa sẵn lúc bấm: chờ tải làm hết hạn cử chỉ. Lần sau ảnh đã trong cache nên chỉ mời một lần.
        if (!ready && !step.blocked) { onToast("Ảnh đã sẵn sàng — bấm Chia sẻ lần nữa"); return; }
        step.batch.refused = true;
        openHold((await copyText(text)) ? withHint("Đã chép thông tin phòng — nhấn giữ từng ảnh để lưu") : HOLD_HINT);
        return;
      }
    }
    if (typeof navigator.share === "function") {
      try { await navigator.share({ title, text }); if (promoHint) onToast(promoHint); return; }
      catch (e) { if (isAbort(e)) return; }
    }
    if (await copyText(text)) { onToast(withHint("Đã copy thông tin phòng — ảnh vui lòng gửi kèm thủ công")); return; }
    onToast("Không chia sẻ được — bấm thử lại");
  });

  // "Tải ảnh": iPhone (máy chia sẻ tệp) mở bảng chia sẻ chỉ có ảnh, chọn "Lưu hình ảnh" để vào
  // Thư viện; mỗi lần ≤ 10 ảnh. Máy tính, Android mở bằng trình duyệt: tải vào thư mục Tải về.
  // Khung web trong Zalo/Facebook: nhấn giữ từng ảnh.
  const doDownload = oneAtATime(async () => {
    const key = photoSetKey(r);
    const way = batchOf("download", key).refused ? "hold" : savingWay(readDevice());
    if (way === "hold") { openHold(); return; }
    const entry = ensureFiles(r);
    const ready = entry.files !== null;
    if (!ready) onToast("Đang chuẩn bị ảnh…");
    const files = entry.files ?? await entry.promise;
    if (shownKey.current !== key) return;
    if (!files.length) { onToast("Không tải được ảnh"); return; }
    if (way === "files") {
      await saveToDownloads(files);
      // Trình duyệt có thể chặn bớt, nên chỉ báo đã gửi lệnh, không báo "đã tải".
      onToast(`Đã gửi lệnh tải ${files.length} ảnh — xem thư mục Tải về${missedNote(files.length)}`);
      return;
    }
    const step = await shareNextLot("download", files);
    if (step.result === "closed") return;
    if (step.result === "refused") {
      if (!ready && !step.blocked) { onToast("Ảnh đã sẵn sàng — bấm Tải ảnh lần nữa"); return; }
      step.batch.refused = true;
      openHold();
      return;
    }
    if (step.left) onToast(`Đã lưu ${step.sent}/${files.length} ảnh — bấm Tải ảnh lần nữa để lưu ${step.left} ảnh còn lại`);
    else { const done = doneMessage("lưu", files.length, step.lots); if (done) onToast(done); }
  });

  return (
    <>
      <div className={"sheet-scrim" + (show ? " show" : "")} onClick={onClose} />
      <div className={"phong-trong-sheet" + (show ? " show" : "")}>
        <button className="sheet-close" onClick={onClose} aria-label="Đóng" title="Đóng"><Icon.Close /></button>
        <div className="sheet-grab" onClick={onClose} />
        <div className="sheet-scroll">
          {images.length ? show && <Gallery key={r.id} images={images} onZoom={setLb} /> : <div className="empty">Chưa có ảnh phòng</div>}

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
            <div className="amen-grid">
              <span className="amen-pill"><Icon.Pin />{r.buildingAddr}</span>
            </div>
          </div>

          <div className="sh-actions2">
            <button className="act2" onClick={doDownload} disabled={!roomImages(r).length}><Icon.Download />Tải ảnh</button>
            <button className="act2" onClick={doRoute}><Icon.Route />Chỉ đường</button>
            <button className="act2" onClick={doShare}><Icon.Share />Chia sẻ</button>
          </div>
        </div>

        <div className="sh-actions">
          <button className="btn btn-primary btn-half" onClick={doCall} disabled={!contactDigits}><Icon.Phone />{contactDigits ? (useCustomerContact ? 'Gọi khách' : 'Gọi Quản Lý') : 'Chưa có số liên hệ'}</button>
          <button className="btn btn-zalo btn-half" onClick={doZalo} disabled={!contactDigits}><Icon.Chat />Zalo</button>
          <button className="btn btn-nav prev" disabled={!prev} onClick={() => prev && onGo(prev)} title="Phòng trước">
            <Icon.Chevron />
          </button>
          <button className="btn btn-nav" disabled={!next} onClick={() => next && onGo(next)} title="Phòng sau">
            <Icon.Chevron />
          </button>
        </div>
      </div>
      <Lightbox images={images} index={show ? lb : null} onClose={() => setLb(null)} onSaveAll={roomImages(r).length ? doDownload : undefined} />
    </>
  );
}

export function Toast({ msg, show }: { msg: string; show: boolean }) {
  return (<div className={"pt-toast" + (show ? " show" : "")}><Icon.Check />{msg}</div>);
}
