/* ===== Tải ảnh / Chia sẻ ảnh phòng — phần THUẦN, test được bằng vitest =====
 *
 * Lỗi đã đo trên production (06/12/2026):
 *  - Gửi TOÀN BỘ ảnh trong một lần navigator.share. Chromium từ chối quá 10 tệp/lần
 *    (kMaxSharedFileCount = 10 → NotAllowedError), mã cũ coi mọi NotAllowedError là
 *    «hết hạn cử chỉ» nên mời «bấm lần nữa» mãi mãi (phòng 18 ảnh, 11 ảnh).
 *  - Máy không chia sẻ được tệp: vòng <a download> đếm theo số lần bấm nên báo
 *    «Đã tải 11/11 ảnh» dù trình duyệt chặn hết; webview Zalo/Facebook im lặng không tải.
 *  - fetch không kiểm res.ok (trang 404 JSON thành «ảnh»), bắn mọi ảnh cùng lúc.
 *
 * Luật mới (chủ chốt): mỗi lần chia sẻ TỐI ĐA 10 ảnh. Phần giao diện ở PhongTrongSheet
 * và SaveImagesPanel; file này chỉ giữ quyết định thuần + hàm tải ảnh.
 */
import { corsFetchUrl } from "@/lib/storage/r2Config";
import { isUnavailableTestMedia, TEST_MEDIA_MESSAGE } from "@/lib/storage/testMedia";

/** Chromium: kMaxSharedFileCount = 10. Safari không công bố trần nhưng gửi lô nhỏ vẫn an toàn hơn. */
export const MAX_SHARE_FILES = 10;
/** Số ảnh tải song song — đủ nhanh trên 4G, không bóp nghẹt mạng di động chậm. */
export const FETCH_CONCURRENCY = 4;

export type ImageAction = "download" | "share";

/** Chia danh sách thành các lô ≤ size phần tử, giữ nguyên thứ tự. */
export function chunkLots<T>(items: readonly T[], size: number = MAX_SHARE_FILES): T[][] {
  const step = Math.max(1, Math.floor(size));
  const lots: T[][] = [];
  for (let i = 0; i < items.length; i += step) lots.push(items.slice(i, i + step));
  return lots;
}

/** Nhãn khoảng ảnh của một lô: lô 0 của 18 ảnh → "1–10", lô 1 → "11–18", lô một ảnh → "11". */
export function lotRangeLabel(lotIndex: number, total: number, size: number = MAX_SHARE_FILES): string {
  const from = lotIndex * size + 1;
  const to = Math.min(total, (lotIndex + 1) * size);
  return from === to ? String(from) : `${from}–${to}`;
}

/** Chữ trên nút của từng lô. Chia sẻ: lô đầu kèm thông tin phòng, lô sau chỉ ảnh. */
export function lotButtonLabel(action: ImageAction, lotIndex: number, total: number): string {
  const range = lotRangeLabel(lotIndex, total);
  if (action === "download") return `Lưu ảnh ${range}`;
  return lotIndex === 0 ? `Gửi ảnh ${range} + thông tin` : `Gửi ảnh ${range}`;
}

export type ShareFailureKind =
  /** Người dùng tự đóng bảng chia sẻ — dừng, không làm gì thêm. */
  | "aborted"
  /** Ảnh đã sẵn, lô ≤ 10 mà vẫn bị từ chối: từ chối THẬT → màn «Lưu ảnh», không mời bấm lại. */
  | "denied"
  /** Bị từ chối khi ảnh chưa sẵn hoặc lô quá 10: chia lô, mỗi lô một cú chạm mới. */
  | "retry_lots"
  /** Lỗi khác (TypeError, DataError…) → màn «Lưu ảnh». */
  | "failed";

/**
 * Phân loại lỗi navigator.share. `code` là mã ngắn ghi vào nhật ký lỗi (không chứa dữ liệu khách).
 * Không bao giờ trả về một nhánh khiến nút cũ được bấm lại với cùng đầu vào: đó là vòng lặp cũ.
 */
export function classifyShareError(
  err: unknown,
  ctx: { ready: boolean; files: number },
): { kind: ShareFailureKind; code: string } {
  const name = errorName(err);
  if (name === "AbortError") return { kind: "aborted", code: "share_aborted" };
  if (name === "NotAllowedError") {
    return ctx.ready && ctx.files <= MAX_SHARE_FILES
      ? { kind: "denied", code: "share_denied" }
      : { kind: "retry_lots", code: "share_not_allowed_retry" };
  }
  return { kind: "failed", code: `share_failed:${name || "unknown"}` };
}

function errorName(err: unknown): string {
  if (err && typeof err === "object" && "name" in err) {
    const n = (err as { name?: unknown }).name;
    return typeof n === "string" ? n : "";
  }
  return "";
}

/* ---- Môi trường máy ---- */

/** Trình duyệt nhúng trong app (Zalo, Facebook/Messenger, Instagram, Line, WebView Android). */
export function isInAppBrowser(ua: string): boolean {
  return /zalo|FBAN|FBAV|FB_IAB|FB4A|Messenger|Instagram|\bLine\/|; wv\)/i.test(ua);
}

/** Điện thoại / máy tính bảng. iPadOS giả UA máy Mac nên xét thêm số điểm chạm. */
export function isMobileUA(ua: string, maxTouchPoints = 0): boolean {
  if (/Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(ua)) return true;
  return /Macintosh/i.test(ua) && maxTouchPoints > 1;
}

export interface DeviceEnv {
  ua: string;
  /** matchMedia('(pointer: fine)') — chuột/bàn di. */
  finePointer: boolean;
  maxTouchPoints: number;
  /** navigator.share + canShare({files:[ảnh]}) đều có và đồng ý. */
  canShareFiles: boolean;
  /** navigator.share có (chia sẻ chữ). */
  canShareText: boolean;
}

/** Máy tính thật: con trỏ chính xác, không phải điện thoại, không phải webview trong app. */
export function isDesktopEnv(env: Pick<DeviceEnv, "ua" | "finePointer" | "maxTouchPoints">): boolean {
  return env.finePointer && !isInAppBrowser(env.ua) && !isMobileUA(env.ua, env.maxTouchPoints);
}

export type ImageDelivery =
  /** Chia sẻ tệp qua navigator.share theo lô ≤ 10. */
  | "share_files"
  /** Máy tính: tải lần lượt bằng <a download>. */
  | "anchor"
  /** Điện thoại/webview không chia sẻ được tệp: màn «Lưu ảnh» nhấn giữ từng ảnh. */
  | "save_view"
  /** Máy tính bấm Chia sẻ mà không chia sẻ được tệp: chỉ gửi chữ. */
  | "text";

/**
 * Chọn đường giao ảnh. Máy tính bấm «Tải ảnh» luôn tải về thư mục (bảng chia sẻ của
 * Windows/macOS không có mục lưu ảnh); webview trong app không bao giờ dùng <a download>
 * (tải blob trong webview thường im lặng thất bại).
 */
export function pickImageDelivery(action: ImageAction, env: DeviceEnv): ImageDelivery {
  const desktop = isDesktopEnv(env);
  if (action === "download" && desktop) return "anchor";
  if (env.canShareFiles) return "share_files";
  if (desktop) return action === "share" ? "text" : "anchor";
  return "save_view";
}

/** Đọc môi trường hiện tại (chỉ gọi trong trình duyệt). */
export function readDeviceEnv(): DeviceEnv {
  const nav = (typeof navigator !== "undefined" ? navigator : undefined) as ShareNavigator | undefined;
  const ua = nav?.userAgent ?? "";
  let finePointer = false;
  try { finePointer = typeof window !== "undefined" && !!window.matchMedia?.("(pointer: fine)").matches; } catch { /* matchMedia hỏng: coi như cảm ứng */ }
  let canShareFiles = false;
  try {
    if (nav?.share && nav.canShare && typeof File !== "undefined") {
      canShareFiles = nav.canShare({ files: [new File([new Uint8Array(1)], "probe.jpg", { type: "image/jpeg" })] });
    }
  } catch { /* canShare ném với dữ liệu lạ: coi như không chia sẻ tệp được */ }
  return { ua, finePointer, maxTouchPoints: nav?.maxTouchPoints ?? 0, canShareFiles, canShareText: !!nav?.share };
}

/** Web Share API level 2 (chia sẻ kèm File[]). */
export type ShareNavigator = Navigator & {
  canShare?: (d: { files?: File[]; text?: string; title?: string }) => boolean;
  share?: (d: { title?: string; text?: string; files?: File[] }) => Promise<void>;
};

export interface NetworkHint { saveData?: boolean; effectiveType?: string }

/** Tải sẵn ảnh khi mở thẻ: không khi bật Tiết kiệm dữ liệu hoặc mạng 2g/slow-2g. */
export function shouldPrefetchImages(conn?: NetworkHint | null): boolean {
  if (!conn) return true;
  if (conn.saveData) return false;
  return !/(^|-)2g$/i.test(conn.effectiveType ?? "");
}

/* ---- Câu báo (trung thực: không nói «đã tải» khi chỉ mới gửi lệnh) ---- */

export const preparingMessage = (done: number, total: number) => `Đang chuẩn bị ${done}/${total} ảnh`;

/** null khi đủ ảnh. */
export const partialMessage = (got: number, total: number): string | null =>
  got < total ? `Tải được ${got}/${total} ảnh` : null;

/** Sau khi gửi lệnh <a download>: trình duyệt có thể đã chặn, nên chỉ báo «đã gửi lệnh». */
export function anchorDoneMessage(sent: number, total: number): string {
  if (!sent) return "Không tải được ảnh";
  const count = sent === total ? `${sent}` : `${sent}/${total}`;
  return `Đã gửi lệnh tải ${count} ảnh — kiểm tra thư mục Tải về`;
}

/* ---- Tải ảnh thành File[] ---- */

export interface FetchImagesResult {
  files: File[];
  total: number;
  failed: number;
}

export interface FetchImagesOptions {
  /** Tên tệp theo thứ tự ảnh (0-based) và đuôi đã chuẩn hoá ("jpg", "png", "webp"). */
  fileName: (index: number, ext: string) => string;
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  fetchImpl?: typeof fetch;
}

function extOf(mime: string): string {
  const sub = (mime.split("/")[1] || "jpg").split("+")[0] || "jpg";
  return sub === "jpeg" ? "jpg" : sub;
}

/**
 * Tải ảnh qua Worker /file (có CORS) thành File[] đúng thứ tự gốc. Tối đa `concurrency`
 * ảnh cùng lúc; ảnh hỏng (HTTP lỗi, không phải ảnh, mạng rớt) bị bỏ và đếm vào `failed`.
 */
export async function fetchImageFiles(urls: readonly string[], opts: FetchImagesOptions): Promise<FetchImagesResult> {
  const total = urls.length;
  const doFetch = opts.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const slots: (File | null)[] = new Array<File | null>(total).fill(null);
  let next = 0;
  let done = 0;

  const loadOne = async (index: number): Promise<File | null> => {
    const src = urls[index] ?? "";
    if (!src || isUnavailableTestMedia(src)) throw new Error(TEST_MEDIA_MESSAGE);
    const res = await doFetch(corsFetchUrl(src), opts.signal ? { signal: opts.signal } : undefined);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const mime = (res.headers.get("content-type") || blob.type || "").split(";")[0]!.trim().toLowerCase();
    if (!mime.startsWith("image/")) throw new Error(`not an image: ${mime || "unknown"}`);
    return new File([blob], opts.fileName(index, extOf(mime)), { type: mime });
  };

  const worker = async () => {
    while (next < total && !opts.signal?.aborted) {
      const index = next++;
      try { slots[index] = await loadOne(index); } catch { slots[index] = null; }
      done++;
      opts.onProgress?.(done, total);
    }
  };

  const lanes = Math.max(1, Math.min(opts.concurrency ?? FETCH_CONCURRENCY, total));
  await Promise.all(Array.from({ length: total ? lanes : 0 }, () => worker()));
  const files = slots.filter((f): f is File => !!f);
  return { files, total, failed: total - files.length };
}

/* ---- Sao chép chữ ---- */

/** Sao chép vào bộ nhớ tạm; webview cũ không có clipboard API thì dùng execCommand. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* rơi xuống execCommand */ }
  try {
    if (typeof document === "undefined") return false;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
