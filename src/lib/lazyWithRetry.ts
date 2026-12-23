// =============================================================================
// lazyWithRetry — drop-in thay React.lazy chịu được mạng chập chờn.
//
// TRIỆU CHỨNG (desktop): để im tab một lúc rồi bấm sang trang chưa tải → mạng/
// wifi vừa "ngủ" nên request tải chunk JS của page (import động) ĐẦU TIÊN fail
// → lỗi nổi lên ErrorBoundary, chớp thẻ lỗi ~1s, rồi cơ chế reload tự cứu →
// "Đang tải" ~1-2s → ra dữ liệu. Tự hồi nhưng trông như web lỗi.
//
// CÁCH CHỮA: thử lại import() vài lần với backoff ngắn NGAY TẠI CHỖ trước khi
// để lỗi rơi xuống ErrorBoundary. Hiccup mạng tạm thời → lần retry (mạng đã
// tỉnh) thành công → user chỉ thấy "Đang tải" (Suspense fallback) lâu hơn ~0.5s,
// KHÔNG chớp thẻ lỗi, KHÔNG reload cả trang.
//
// CHỈ retry lỗi dạng chunk-load (mạng/tải module). Lỗi khác (component throw lúc
// eval) ném ngay — không nuốt bug thật. Chunk mất hẳn sau deploy (cache poisoned
// trả cùng nội dung độc) thì retry cũng vô ích → sau MAX_RETRIES ném lại để
// ErrorBoundary/vite:preloadError bust-cache + reload xử như cũ.
// =============================================================================

import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import { isChunkLoadError, loadInBackground, restoreMissingStyles } from './chunkReload';

const MAX_RETRIES = 2;
const BASE_DELAY_MS = 400;

/**
 * Gọi factory, retry khi lỗi chunk-load. Thuần Promise để test không cần React.
 * @param factory hàm trả về Promise (thường là `() => import('...')`).
 */
export async function retryImport<T>(
  factory: () => Promise<T>,
  retries = MAX_RETRIES,
  delay = BASE_DELAY_MS
): Promise<T> {
  try {
    return await factory();
  } catch (err) {
    // Hết lượt, hoặc lỗi KHÔNG phải do tải chunk → ném để ErrorBoundary xử.
    if (retries <= 0 || !isChunkLoadError(err)) throw err;
    await new Promise((resolve) => setTimeout(resolve, delay));
    return retryImport(factory, retries - 1, delay * 2);
  }
}

type AnyComponent = ComponentType<any>;
/** Thành phần nạp lười, tải trước mã được bằng `preload()`. */
export type PreloadableComponent<T extends AnyComponent> = LazyExoticComponent<T> & { preload: () => Promise<{ default: T }> };

/**
 * Drop-in thay React.lazy: bọc factory bằng retryImport. Dùng qua alias trong
 * App.tsx (`import { lazyWithRetry as lazy }`) nên mọi call site giữ nguyên.
 *
 * `preload()` và lượt vẽ dùng CHUNG một lần tải; tải hỏng thì lượt vẽ tải lại từ đầu.
 */
export function lazyWithRetry<T extends AnyComponent>(factory: () => Promise<{ default: T }>): PreloadableComponent<T> {
  let loading: Promise<{ default: T }> | undefined;
  let loaded: { default: T } | undefined;
  const preload = () => (loading ??= retryImport(factory).then(
    (module) => (loaded = module),
    (error: unknown) => { loading = undefined; throw error; },
  ));
  // Mã đã có sẵn thì trả NGAY trong lượt vẽ đầu (React.lazy nhận cả "lời hứa" gọi lại tức thì): không nháy khung chờ
  // một khung hình như khi trả một Promise đã xong.
  const ready = (module: { default: T }) => ({ then: (accept: (value: { default: T }) => void) => accept(module) }) as unknown as Promise<{ default: T }>;
  const withStyles = async (module: { default: T }) => { await restoreMissingStyles(); return module; };
  return Object.assign(lazy(() => {
    const styles = restoreMissingStyles();
    if (loaded) { const module = loaded; return styles ? styles.then(() => module) : ready(module); }
    return Promise.all([preload(), styles]).then(([module]) => withStyles(module));
  }), { preload });
}

/** Cùng mốc với usePhoneViewport, đọc một lần lúc gọi. */
export const isPhoneScreen = (): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767px)').matches;

const phonePages = new Set<() => Promise<unknown>>();

/**
 * Bản điện thoại riêng của một trang: trên màn hẹp thì tải ngay khi mã của trang chạy, không đợi trang vẽ rồi mới tải.
 * Chỉ dùng trong tệp trang vốn đã nạp lười; đặt trong tệp thuộc gói đầu thì mọi lần mở app đều tải.
 */
export function lazyPhonePage<T extends AnyComponent>(factory: () => Promise<{ default: T }>): PreloadableComponent<T> {
  const page = lazyWithRetry(factory);
  // Trang cha có thể đang được tải sẵn ở nền: mảnh này hỏng thì cũng không được kéo cả trang tải lại.
  if (isPhoneScreen()) {
    phonePages.add(page.preload);
    void loadInBackground(page.preload);
  }
  return page;
}

/** Đợi mọi bản điện thoại đang tải, bản nào lần trước hỏng thì tải lại. Đợi hết rồi mới báo hỏng, nếu có. */
export async function preloadPhonePages(): Promise<void> {
  const results = await Promise.allSettled([...phonePages].map((preload) => preload()));
  const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failed) throw failed.reason;
}
