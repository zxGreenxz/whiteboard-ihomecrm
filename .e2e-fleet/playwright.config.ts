import { defineConfig } from '@playwright/test';
import { DEFERRED_TEST_PATTERNS } from '../scripts/lib/deferred-modules.mjs';

import { DUONG_DAN_COOKIE_BYPASS } from './global-setup';

if (DEFERRED_TEST_PATTERNS.length) {
  console.warn('DEFERRED: các bài E2E tạm hoãn trong tooling/deferred-modules.json không chạy và không tính là pass.');
}

// Cookie preview chỉ được dùng cho máy chủ đã xác minh trong global-setup.
function trangThaiMoKhoaPreview(): { storageState: string } | Record<string, never> {
  if (!process.env.PREVIEW_AUTOMATION_KEY || !process.env.FLEET_BASE_URL) return {};
  return { storageState: DUONG_DAN_COOKIE_BYPASS };
}

// Harness parallel: mỗi test() chạy trên 1 worker (browser context độc lập).
// Tăng workers = mở nhiều trình duyệt cùng lúc. Chạy headless trên prod.
export default defineConfig({
  testDir: './specs',
  testIgnore: DEFERRED_TEST_PATTERNS.map((pattern) => `**/${pattern}`),
  globalSetup: './global-setup.ts',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: true,
  workers: Number(process.env.FLEET_WORKERS || 8), // số trình duyệt song song
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.FLEET_BASE_URL || 'https://chillhome.io.vn',
    headless: process.env.FLEET_HEADED ? false : true,
    launchOptions: {
      slowMo: process.env.FLEET_HEADED ? 350 : 0,
      ...(process.env.FLEET_ATTESTED_TEST_SHA ? {
        args: ['--host-resolver-rules=MAP *.supabase.co ~NOTFOUND, EXCLUDE hzulujxgonszuleqticb.supabase.co, MAP *.vercel.app ~NOTFOUND, MAP chillhome.io.vn ~NOTFOUND, MAP *.chillhome.io.vn ~NOTFOUND, MAP api.supabase.com ~NOTFOUND'],
      } : {}),
    },
    actionTimeout: 20_000,
    navigationTimeout: 45_000,
    trace: 'off',
    screenshot: 'off',
    ...trangThaiMoKhoaPreview(),
  },
});
