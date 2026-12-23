import { Suspense } from "react";
import { BrowserRouter } from "react-router-dom";
import { AppProviders } from "@/app/providers/AppProviders";
import TestEnvironmentBanner from "@/components/layout/TestEnvironmentBanner";
import { AppRoutes } from "@/app/routes";
import { PageSkeleton } from "@/components/loading/PageSkeleton";

/**
 * App còn đúng hai việc: dựng provider và dựng cây route (P1.2 của plan).
 *
 * Trước lát này file dài 373 dòng và làm bốn việc cùng lúc: khai 99 import lazy,
 * cấu hình QueryClient, khai toàn bộ route công khai, và compose provider. Hệ quả
 * đo được: mọi test điều hướng phải regex trên VĂN BẢN NGUỒN của nó, và mọi thay
 * đổi nhỏ ở một route đều đụng vào file mà cả app đi qua.
 *
 *   provider  → src/app/providers/AppProviders.tsx (+ QueryProvider)
 *   route     → src/app/routes/index.tsx (+ publicRoutes và 9 nhóm sẵn có)
 *   lazy page → src/app/lazyPages.ts
 */

// Fallback khi đang tải chunk của route lazy: PageSkeleton, cùng khung với cửa công ty, phiên và quyền. Splash khởi động
// (lib/appSplash + pwa-entry-watchdog) là lớp riêng, không đi qua đây.
const App = () => (
  <AppProviders>
    <TestEnvironmentBanner />
    <BrowserRouter>
      <Suspense fallback={<PageSkeleton label="trang" />}>
        <AppRoutes />
      </Suspense>
    </BrowserRouter>
  </AppProviders>
);

export default App;
