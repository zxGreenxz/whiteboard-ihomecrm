import "./lib/zodConfig"; // PHẢI đứng đầu: đặt cấu hình zod 4 trước khi bất kỳ schema nào được dựng
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { importInBackground, recoverFromPreloadError } from "./lib/chunkReload";
import { hideAppSplash } from "./lib/appSplash";
import { initPerfTrace } from "./lib/perfTrace";
import { ganMetaBuildSha } from './buildMetadata';
import { startOpening } from './app/opening';

// Khai bản build TRƯỚC khi app chạy: E2E phải đọc được kể cả khi app lỗi khởi động.
ganMetaBuildSha();

// The standalone watchdog is only cleared once this entry module evaluates.
(window as Window & { __ihomePwaEntryReady?: () => void }).__ihomePwaEntryReady?.();

// Lưu vết hiệu năng (đo request Supabase chậm + tổng hợp __perfReport()).
initPerfTrace();

// Sau mỗi lần deploy, chunk hash cũ bị 404/poisoned khi điều hướng → Vite bắn
// vite:preloadError (event.payload = lỗi gốc). Bust cache độc + reload lấy
// index.html mới; nếu guard chống loop từ chối thì để lỗi rơi xuống ErrorBoundary.
window.addEventListener("vite:preloadError", (event) => {
  const payload = (event as Event & { payload?: unknown }).payload;
  if (recoverFromPreloadError(payload)) event.preventDefault();
});

// Đặt sau khi đã nghe vite:preloadError: mảnh tải trước mà hỏng cũng đi đúng đường phục hồi như lượt vẽ.
startOpening();

createRoot(document.getElementById("root")!).render(<App />);

// Lưới an toàn nếu React không commit được route tree.
window.setTimeout(hideAppSplash, 4500);

// Đăng ký service worker (PWA + Web Push). Không chặn render.
window.addEventListener("load", () => {
  void importInBackground(() => import("./lib/push")).then(({ registerServiceWorker }) => registerServiceWorker())
    .catch(error => console.warn("[push] background service worker registration failed", error));
});
