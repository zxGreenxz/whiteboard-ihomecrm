// =============================================================================
// chunkReload — phục hồi khi chunk lazy bị lỗi sau một lần deploy mới.
//
// NGUYÊN NHÂN GỐC (đo trên prod 2026-07-01): request tới một file
// `/assets/<hash>.js` KHÔNG tồn tại (chunk của deploy cũ đã bị gỡ, hoặc edge
// miss trong lúc rolling deploy) bị SPA-rewrite `/(.*) → /index.html` nuốt và
// trả về **index.html (text/html) status 200**, NHƯNG vì path khớp `/assets/*`
// nên bị đóng header `Cache-Control: immutable, max-age=1 năm`. Trình duyệt cache
// "HTML giả" dưới URL của file JS đó → mọi lần load sau:
//   - `import()` nhận text/html → "Expected a JavaScript module... MIME text/html"
//   - `location.reload()` (F5) KHÔNG revalidate subresource còn-fresh + immutable
//     → reload VÔ ÍCH; chỉ "xoá cache" thủ công mới gỡ được entry độc.
//
// CÁCH CHỮA: trước khi reload, chủ động `fetch(url, { cache: 'reload' })` các URL
// nghi độc (chunk lỗi trong message + các <link rel=modulepreload> Vite chèn vào
// DOM lúc fail). `cache:'reload'` BỎ QUA cache đọc VÀ GHI ĐÈ entry bằng response
// tươi từ network → nếu file nay đã có (200 JS) thì entry độc bị thay, reload kế
// tiếp import thành công. Nếu chunk mất hẳn (deploy cũ) thì reload lấy index.html
// mới → main bundle mới không còn trỏ tới chunk cũ nữa.
//
// BIẾN THỂ HIỆN NAY (đo 09/10/2026): rewrite đã chừa `assets/` nên chunk thiếu
// trả **404 text/plain** — nhưng VẪN mang `immutable, max-age=1 năm` (header của
// vercel.json áp cho mọi status). Android mở /login đúng lúc production đổi bản
// (READY 15:39:55) dính 404 đó; thử bằng Chromium: `reload()` trần không xin lại
// file lần nào, `fetch(cache:'reload')` rồi reload thì khỏi. Nên nút "Tải lại"
// thủ công cũng phải bust (`reloadBustingChunkCache`), không chỉ lượt tự động.
//
// Guard sessionStorage để KHÔNG bao giờ lặp reload vô hạn (tối đa MAX_ATTEMPTS
// lần trong WINDOW_MS). Hết lượt (hoặc privacy mode chặn sessionStorage) → trả
// về false để ErrorBoundary hiện thẻ "có phiên bản mới" + nút "Tải lại" thủ công.
// =============================================================================

const KEY = 'chunk-reload';
const WINDOW_MS = 180_000; // 3 phút
const MAX_ATTEMPTS = 2;
const BUST_TIMEOUT_MS = 2_000; // trần thời gian bust cache trước khi reload dù sao
const STAYED_AFTER_MS = 15_000; // quá ngần này mà trang vẫn còn thì lượt tải lại đã bị người dùng bỏ

interface ReloadState {
  at: number;
  count: number;
}

// Cờ "reload đang được lên lịch" (từ ErrorBoundary hoặc vite:preloadError).
// ErrorBoundary đọc để hiện spinner "Đang tải…" thay vì thẻ lỗi trong lúc chờ
// location.reload() — tránh chớp thẻ đỏ ngay trước khi trang tự tải lại.
let reloadPending = false;

/** True khi một lần reload tự-cứu chunk đã được lên lịch (chưa kịp reload). */
export function isReloadPending(): boolean {
  return reloadPending;
}

/**
 * Còn "ngân sách" auto-reload không (còn lượt trong cửa sổ + ghi được guard)?
 * KHÔNG tăng bộ đếm — chỉ để ErrorBoundary quyết hiện spinner hay thẻ lỗi.
 * Privacy mode (sessionStorage bị chặn) → false → hiện thẻ "Tải lại" thủ công.
 */
export function hasAutoReloadBudget(): boolean {
  if (readState().count >= MAX_ATTEMPTS) return false;
  try {
    const probe = '__cr_probe__';
    sessionStorage.setItem(probe, '1');
    sessionStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

function readState(): ReloadState {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return { at: 0, count: 0 };
    const s = JSON.parse(raw) as ReloadState;
    // Quá cửa sổ → coi như đợt mới, reset bộ đếm.
    if (Date.now() - s.at > WINDOW_MS) return { at: 0, count: 0 };
    return s;
  } catch {
    return { at: 0, count: 0 };
  }
}

/** Rút URL file .js (nếu có) từ message lỗi import động của Chrome/FF/Safari. */
export function extractChunkUrl(err: unknown): string | undefined {
  const msg = String((err as { message?: unknown })?.message ?? err ?? '');
  const m = msg.match(/https?:\/\/[^\s"')]+?\.[mc]?js\b/i);
  return m?.[0];
}

/**
 * Gom các URL nghi bị "poison" cache: chunk lỗi + mọi <link rel=modulepreload>
 * (Vite chèn dep của route lazy vào <head> ngay trước khi import — đây chính là
 * các file phát sinh lỗi "Failed to load module script"). CHỈ lấy same-origin.
 */
function collectSuspectUrls(failingUrl?: string): string[] {
  const urls = new Set<string>();
  if (failingUrl) urls.add(failingUrl);
  try {
    const links = document.querySelectorAll<HTMLLinkElement>(
      'link[rel="modulepreload"][href], link[rel="preload"][as="script"][href]'
    );
    links.forEach((l) => {
      if (l.href && l.href.startsWith(window.location.origin)) urls.add(l.href);
    });
  } catch {
    /* DOM chưa sẵn sàng — bỏ qua, vẫn còn failingUrl */
  }
  return [...urls];
}

/**
 * Ghi đè các entry cache độc bằng response tươi từ network. Best-effort: lỗi
 * mạng/CORS đều nuốt, vì bước reload phía sau mới là chốt chặn.
 */
async function bustPoisonedCache(failingUrl?: string): Promise<void> {
  const urls = collectSuspectUrls(failingUrl);
  if (urls.length === 0) return;
  await Promise.allSettled(
    urls.map((u) => fetch(u, { cache: 'reload', credentials: 'same-origin' }))
  );
}

/**
 * Phục hồi stale/poisoned chunk: bust cache độc rồi reload, tối đa MAX_ATTEMPTS
 * lần trong WINDOW_MS. Trả về true nếu ĐÃ kích hoạt phục hồi, false nếu hết lượt
 * hoặc không ghi được guard (để ErrorBoundary hiện nút "Tải lại" thủ công).
 *
 * @param err lỗi gốc (nếu có) để rút URL chunk hỏng cần bust.
 */
export function reloadOnceForStaleChunk(err?: unknown): boolean {
  // Đã hẹn tải lại: mảnh thứ hai hỏng trong cùng lượt (lúc mở app tải trước nhiều mảnh) không trừ thêm một lượt.
  if (reloadPending) return true;
  const s = readState();
  if (s.count >= MAX_ATTEMPTS) return false;
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), count: s.count + 1 }));
  } catch {
    // Không ghi được guard (privacy mode) → KHÔNG auto-reload để tránh vòng lặp;
    // user vẫn có nút "Tải lại" thủ công ở ErrorBoundary.
    return false;
  }
  bustThenReload(err);
  return true;
}

let backgroundLoads = 0;

/**
 * Tải mã cho việc chạy ngầm mà nơi gọi cần kết quả hoặc tự lo khi hỏng (đăng ký thông báo, dịch câu báo lỗi…). Tệp hỏng thì
 * nơi gọi nhận lỗi; không được kéo cả trang tải lại, người dùng có thể đang gõ dở.
 */
export async function importInBackground<T>(load: () => Promise<T>): Promise<T> {
  backgroundLoads += 1;
  try {
    return await load();
  } finally {
    backgroundLoads -= 1;
  }
}

/** Tải sẵn mã ở nền (rê chuột qua menu, lúc máy rảnh). Hỏng thì thôi: bấm mở thật thì lượt vẽ tải lại và tự phục hồi. */
export async function loadInBackground(load: () => Promise<unknown>): Promise<void> {
  try {
    await importInBackground(load);
  } catch { /* chưa ai cần màn này */ }
}

/**
 * Vite báo một tệp tải hỏng (`vite:preloadError`). Trả true là «đã lo»: hoặc đã hẹn tải lại trang, hoặc đã ghi nhớ tệp kiểu
 * dáng để xin lại lúc vẽ. Phải trả true cho tệp kiểu dáng: trả false thì Vite dừng ở tệp hỏng đầu tiên và không báo các tệp sau.
 */
export function recoverFromPreloadError(payload: unknown): boolean {
  if (backgroundLoads === 0) return reloadOnceForStaleChunk(payload);
  const style = String((payload as { message?: unknown } | null)?.message ?? '').match(/Unable to preload CSS for (\S+)/i)?.[1];
  if (!style) return false;
  missingStyles.set(style, payload);
  return true;
}

/** Tệp kiểu dáng rớt trong lượt nền. Vite coi như đã xin rồi, không bao giờ tự xin lại: để yên là màn hiện ra vỡ hình. */
const missingStyles = new Map<string, unknown>();

async function restoreStyle(href: string, error: unknown): Promise<void> {
  try {
    // cache:'reload' ghi đè bản hỏng trình duyệt có thể đã nhớ, để thẻ <link> ngay sau đó lấy đúng tệp.
    if (!(await fetch(href, { cache: 'reload', credentials: 'same-origin' })).ok) throw error;
    await new Promise<void>((resolve, reject) => {
      const link = document.createElement('link');
      Object.assign(link, { rel: 'stylesheet', href, onload: () => resolve(), onerror: () => reject(error) });
      document.head.append(link);
    });
  } catch {
    reloadOnceForStaleChunk(error);
  }
}

/** Màn sắp VẼ THẬT: xin lại kiểu dáng còn thiếu rồi mới vẽ; vẫn không có thì tải lại trang. Không thiếu gì thì trả undefined. */
export function restoreMissingStyles(): Promise<unknown> | undefined {
  if (missingStyles.size === 0) return undefined;
  const lost = [...missingStyles];
  missingStyles.clear();
  return Promise.all(lost.map(([href, error]) => restoreStyle(href, error)));
}

/**
 * Nút "Tải lại" thủ công của thẻ lỗi chunk. `location.reload()` trần dùng lại
 * entry độc còn fresh nên bấm bao nhiêu lần cũng hỏng; phải bust như lượt tự
 * động. Không tính ngân sách: người dùng bấm tay thì không thành vòng lặp.
 */
export function reloadBustingChunkCache(err?: unknown): void {
  bustThenReload(err);
}

function bustThenReload(err?: unknown): void {
  reloadPending = true; // ErrorBoundary đọc để hiện spinner thay thẻ lỗi.
  const failingUrl = extractChunkUrl(err);
  // Bust cache (có trần thời gian) RỒI reload — không bao giờ treo trước reload.
  void Promise.race([
    bustPoisonedCache(failingUrl),
    new Promise<void>((resolve) => window.setTimeout(resolve, BUST_TIMEOUT_MS)),
  ]).finally(() => {
    window.location.reload();
    // Trình duyệt hỏi «rời trang?» mà người dùng chọn Ở lại: hạ cờ để lần hỏng sau còn tự cứu.
    window.setTimeout(() => { reloadPending = false; }, STAYED_AFTER_MS);
  });
}

/** Nhận diện lỗi load chunk động trên Chrome / Firefox / Safari. */
export function isChunkLoadError(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message ?? err ?? '');
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Failed to load module script|Unable to preload CSS|Loading chunk|ChunkLoadError/i.test(
    msg
  );
}
