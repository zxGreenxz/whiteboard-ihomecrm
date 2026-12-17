/* Bảng «Lưu ảnh» của trang Phòng trống: chia lô ≤ 10 ảnh và màn nhấn giữ để lưu.
 * Mỗi nút lô là MỘT cú chạm mới → navigator.share luôn chạy trong cử chỉ người dùng,
 * không còn vòng «Ảnh đã sẵn sàng — bấm lần nữa». Logic quyết định ở roomImageShare.ts. */
import React from "react";
import { Icon } from "./icons";
import { chunkLots, formatMB, lotButtonLabel, partialMessage, preparingMessage, type ImageAction } from "./roomImageShare";

export type LotsPanelState =
  | { phase: "preparing"; done: number; total: number }
  | { phase: "ready"; files: File[]; total: number; sent: number[] }
  | { phase: "failed"; total: number };

export function LotsPanel({
  action, state, onShareLot, onSaveView, onRetry, onClose,
}: {
  action: ImageAction;
  state: LotsPanelState;
  /** Gọi ĐỒNG BỘ trong onClick để navigator.share còn cử chỉ người dùng. */
  onShareLot: (lotIndex: number, files: File[], lots: number) => void;
  onSaveView: () => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  const title = action === "download" ? "Lưu ảnh về máy" : "Gửi ảnh cho khách";
  return (
    <div className="ip-overlay" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="ip-card" onClick={(e) => e.stopPropagation()}>
        <div className="ip-head">
          <b>{title}</b>
          <button type="button" className="ip-x" onClick={onClose} aria-label="Đóng"><Icon.Close /></button>
        </div>
        {state.phase === "preparing" && (
          <div className="ip-body" aria-live="polite">
            <p className="ip-msg">{preparingMessage(state.done, state.total)}</p>
            <div className="ip-bar" role="progressbar" aria-valuemin={0} aria-valuemax={state.total} aria-valuenow={state.done}>
              <i style={{ width: `${state.total ? Math.round((state.done / state.total) * 100) : 0}%` }} />
            </div>
          </div>
        )}
        {state.phase === "ready" && (() => {
          const lots = chunkLots(state.files);
          const partial = partialMessage(state.files.length, state.total);
          return (
            <div className="ip-body">
              <p className="ip-msg">
                {lots.length > 1 ? "Mỗi lần gửi tối đa 10 ảnh — bấm lần lượt từng nút." : "Ảnh đã sẵn sàng."}
                {partial && <><br /><span className="ip-warn">{partial}</span></>}
              </p>
              <div className="ip-lots">
                {lots.map((files, i) => {
                  const sent = state.sent.includes(i);
                  return (
                    <button key={i} type="button" className={"ip-lot" + (sent ? " sent" : "")}
                      onClick={() => onShareLot(i, files, lots.length)}>
                      {sent ? <Icon.Check /> : action === "download" ? <Icon.Download /> : <Icon.Share />}
                      {lotButtonLabel(action, i, state.files.length)}
                    </button>
                  );
                })}
              </div>
              <button type="button" className="ip-link" onClick={onSaveView}>Không lưu được? Mở ảnh để nhấn giữ</button>
            </div>
          );
        })()}
        {state.phase === "failed" && (
          <div className="ip-body">
            <p className="ip-msg"><span className="ip-warn">Không tải được ảnh nào.</span></p>
            <div className="ip-lots">
              <button type="button" className="ip-lot" onClick={onRetry}><Icon.Refresh />Thử lại</button>
            </div>
            <button type="button" className="ip-link" onClick={onSaveView}>Mở ảnh gốc để nhấn giữ</button>
          </div>
        )}
      </div>
    </div>
  );
}

export type VideoPanelState =
  | { phase: "preparing"; loaded: number; total: number | null }
  | { phase: "ready"; file: File }
  /** Không gửi được tệp (quá lớn / tải lỗi / máy từ chối): gửi hoặc sao chép LINK video. */
  | { phase: "link"; note: string };

/**
 * Bảng «Gửi video» riêng của thẻ phòng: video không bao giờ nằm trong lô ảnh 10 tệp.
 * Tải xong mới hiện nút «Gửi video» (một cú chạm mới cho navigator.share); video lớn hoặc
 * máy không gửi được tệp thì chỉ còn gửi / sao chép link — câu báo không nói «đã tải».
 */
export function VideoPanel({
  state, canShareLink, onShareFile, onShareLink, onCopyLink, onClose,
}: {
  state: VideoPanelState;
  /** navigator.share có (gửi link qua bảng chia sẻ). */
  canShareLink: boolean;
  onShareFile: (file: File) => void;
  onShareLink: () => void;
  onCopyLink: () => void;
  onClose: () => void;
}) {
  const title = "Gửi video phòng";
  return (
    <div className="ip-overlay" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="ip-card" onClick={(e) => e.stopPropagation()}>
        <div className="ip-head">
          <b>{title}</b>
          <button type="button" className="ip-x" onClick={onClose} aria-label="Đóng"><Icon.Close /></button>
        </div>
        {state.phase === "preparing" && (
          <div className="ip-body" aria-live="polite">
            <p className="ip-msg">Đang chuẩn bị video {formatMB(state.loaded)}{state.total ? ` / ${formatMB(state.total)}` : ""}</p>
            <div className="ip-bar" role="progressbar" aria-valuemin={0} aria-valuemax={state.total ?? undefined} aria-valuenow={state.loaded}>
              <i style={{ width: `${state.total ? Math.min(100, Math.round((state.loaded / state.total) * 100)) : 15}%` }} />
            </div>
          </div>
        )}
        {state.phase === "ready" && (
          <div className="ip-body">
            <p className="ip-msg">Video đã sẵn sàng ({formatMB(state.file.size)}).</p>
            <div className="ip-lots">
              <button type="button" className="ip-lot" onClick={() => onShareFile(state.file)}><Icon.Share />Gửi video</button>
            </div>
            <button type="button" className="ip-link" onClick={onCopyLink}>Sao chép link video</button>
          </div>
        )}
        {state.phase === "link" && (
          <div className="ip-body">
            <p className="ip-msg"><span className="ip-warn">{state.note}</span></p>
            <div className="ip-lots">
              {canShareLink && <button type="button" className="ip-lot" onClick={onShareLink}><Icon.Share />Gửi link video</button>}
              <button type="button" className={"ip-lot" + (canShareLink ? " secondary" : "")} onClick={onCopyLink}><Icon.Copy />Sao chép link video</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export interface SaveViewAction {
  label: string;
  onClick: () => void;
  icon?: React.ReactNode;
  primary?: boolean;
}

/**
 * Màn toàn màn hình xếp ảnh gốc bằng <img> thường: điện thoại/webview không chia sẻ tệp
 * vẫn nhấn giữ từng ảnh → «Lưu ảnh». Không pointer-events:none như .lb-slide img.
 */
export function SaveImagesView({
  title, hint, images, actions, note, onClose,
}: {
  title: string;
  hint: string;
  /** `download`: link tải từng ảnh qua Worker `/file?dl=1` — Worker cũ chỉ mở ảnh, không hỏng. */
  images: { src: string; alt: string; download?: { href: string; name: string } }[];
  actions: SaveViewAction[];
  note?: string | null;
  onClose: () => void;
}) {
  return (
    <div className="ip-save" role="dialog" aria-modal="true" aria-label={title}>
      <div className="ip-save-head">
        <b>{title}</b>
        <button type="button" className="ip-x" onClick={onClose} aria-label="Đóng"><Icon.Close /></button>
      </div>
      <div className="ip-save-scroll">
        <p className="ip-hint">{hint}</p>
        {note && <p className="ip-msg"><span className="ip-warn">{note}</span></p>}
        {actions.length > 0 && (
          <div className="ip-save-actions">
            {actions.map((a) => (
              <button key={a.label} type="button" className={"ip-lot" + (a.primary ? " primary" : "")} onClick={a.onClick}>
                {a.icon}{a.label}
              </button>
            ))}
          </div>
        )}
        <div className="ip-grid">
          {images.map((img, i) => (
            <figure key={img.src + i} className="ip-fig">
              <img className="ip-img" src={img.src} alt={img.alt} loading={i < 2 ? "eager" : "lazy"} decoding="async" />
              {img.download && (
                <a className="ip-dl" href={img.download.href} download={img.download.name} target="_blank" rel="noopener noreferrer">
                  <Icon.Download />Tải ảnh này
                </a>
              )}
            </figure>
          ))}
        </div>
      </div>
    </div>
  );
}
