// =============================================================
// prefetchOnIntent — nạp nền theo Ý ĐỊNH của người dùng.
//
// Rê chuột / focus (desktop) hoặc chạm (mobile) vào mục menu của 1 trong 4 trang
// list nặng → nạp NGAY data + chunk để cú bấm ngay sau ra dữ liệu tức thì thay vì
// "Đang tải". Bổ trợ cho prefetch-1-lần-ở-màn-chính (usePrefetchHeavyPages): phủ
// MỌI đường vào — kể cả khi đi thẳng giữa các trang mà không ghé lại Bảng tin,
// hay lúc cache đã nguội (gcTime).
//
// Sáu màn hay mở khác (CODE_ONLY) chỉ tải sẵn MÃ, không gọi dữ liệu: mỗi màn đọc theo
// bộ lọc riêng, và dữ liệu phải là của lúc mở chứ không phải lúc rê chuột qua.
//
// Rẻ & ít egress: prefetchDomain idempotent — warm chunk có guard (warmedChunks),
// prefetchQuery tôn trọng staleTime 60s (data còn tươi = KHÔNG bắn request). Thêm
// throttle 5s/domain trong RAM để rê lướt qua nhiều mục không spam import động.
// =============================================================

import type { QueryClient } from "@tanstack/react-query";
import { importInBackground, loadInBackground } from "./chunkReload";
import type { PrefetchDomain } from "./prefetchPages";

// Chỉ nói màn NÀO được tải sẵn mã. Mã của từng đường dẫn thì preloadPageAt tra thẳng cây route.
export const CODE_ONLY: ReadonlySet<string> = new Set([
  "/my-day",
  "/thu-tien",
  "/chat-zalo",
  "/sale-phong",
  "/reports/finance/profit-distribution",
  "/finance/salary",
]);
const codeReady = new Set<string>();

function preloadCode(href: string): void {
  if (codeReady.has(href)) return;
  codeReady.add(href);
  // Import động: opening kéo theo cả cây route — không nhét vào chunk layout.
  importInBackground(async () => (await import("@/app/opening")).preloadPageAt(href))
    .catch(() => { codeReady.delete(href); /* lần rê sau thử lại */ });
}

// href sidebar/launcher → domain prefetch (data + chunk). Href không có ở đây và ở CODE_ONLY
// (sổ quỹ, báo cáo khác…) → bỏ qua.
const HREF_TO_DOMAIN: Record<string, PrefetchDomain> = {
  "/invoices": "invoices",
  "/income-expense": "income-expenses",
  "/contracts": "contracts",
  "/tasks": "jobs",
};

const lastAt = new Map<PrefetchDomain, number>();
const THROTTLE_MS = 5_000;

/** Nạp nền màn ứng với href: 4 trang list lấy cả data lẫn mã, 6 màn CODE_ONLY chỉ lấy mã. Idempotent. */
export function prefetchOnIntent(qc: QueryClient, href: string): void {
  // Trình duyệt nhớ lần tải hỏng của một tệp mã cho tới khi tải lại trang (đo Chromium và WebKit 23/12/2026). Đang mất
  // mạng mà vẫn thử thì lúc có mạng, bấm mở màn đó phải tải lại cả trang.
  if (navigator.onLine === false) return;
  if (CODE_ONLY.has(href)) return preloadCode(href);
  const domain = HREF_TO_DOMAIN[href];
  if (!domain) return;
  const now = Date.now();
  if (now - (lastAt.get(domain) ?? 0) < THROTTLE_MS) return;
  lastAt.set(domain, now);
  // Import động: prefetchPages kéo theo hooks 4 trang — không nhét vào chunk layout.
  // Vừa phát hành thì tệp này cũng có thể đã đổi tên: hỏng ở nền thì thôi, không tải lại trang khi người dùng đang gõ.
  void loadInBackground(async () => (await import("./prefetchPages")).prefetchDomain(qc, domain));
}
