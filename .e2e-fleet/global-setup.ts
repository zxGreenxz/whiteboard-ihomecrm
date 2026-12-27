import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { request, type FullConfig } from '@playwright/test';

export const DUONG_DAN_COOKIE_BYPASS = fileURLToPath(new URL('./.auth/cloudflare-preview.json', import.meta.url));

// Only send the automation key to the designated HTTPS preview and never follow a redirect.
export default async function globalSetup(_config: FullConfig): Promise<void> {
  const key = process.env.PREVIEW_AUTOMATION_KEY;
  const baseURL = process.env.FLEET_BASE_URL;
  if (!key || !baseURL) return;
  if (!/^https:\/\/(?:preview|test)\.chillhome\.io\.vn\/?$/.test(baseURL)) {
    throw new Error('Từ chối gửi khóa preview ngoài miền TEST.');
  }
  const ctx = await request.newContext({ baseURL });
  try {
    const res = await ctx.get('/', { headers: { 'x-preview-key': key }, maxRedirects: 0 });
    const cookies = (await ctx.storageState()).cookies;
    if (!res.ok() || !(await res.text()).includes('name="build-sha"') ||
        !cookies.some(c => c.name === '__Host-ihome-preview' && c.domain === new URL(baseURL).hostname && c.httpOnly && c.secure)) {
      throw new Error('Không nhận được phiên preview Cloudflare của đúng máy chủ.');
    }
    await mkdir(dirname(DUONG_DAN_COOKIE_BYPASS), { recursive: true });
    await ctx.storageState({ path: DUONG_DAN_COOKIE_BYPASS });
  } finally {
    await ctx.dispose();
  }
}
