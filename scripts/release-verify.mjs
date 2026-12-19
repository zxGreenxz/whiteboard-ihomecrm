#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
export const WORKER = 'ihomecrm';
export const PRODUCTION_URL = 'https://chillhome.io.vn/';
export const MAX_WAIT_SECONDS = 1800;

const gitDefault = (args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** SHA ngắn khớp `head_sha=` của GitHub với không gì cả; luôn phân giải ra 40 ký tự. */
export function resolveCommitSha(input, git = gitDefault) {
  if (typeof input !== 'string' || !input || input.startsWith('-')) throw new Error('--sha cần một commit.');
  let sha = '';
  try { sha = git(['rev-parse', '--verify', '--quiet', `${input}^{commit}`]); } catch { sha = ''; }
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`Không phân giải được "${input}" thành commit đủ 40 ký tự trong clone này — git fetch origin rồi thử lại.`);
  }
  return sha;
}

export function docBuildSha(html) {
  const tag = /<meta\b[^>]*\bname=["']build-sha["'][^>]*>/i.exec(String(html ?? ''))?.[0];
  return tag ? (/\bcontent=["']([^"']*)["']/i.exec(tag)?.[1] ?? null) : null;
}

// A deployment is complete only when all three public entry points agree.
// Do not follow redirects to stale hosts, or send credentials to a public endpoint.
export async function verifyCloudflareRelease({ sha, request = fetch, waitMs = 900_000,
  pollMs = 15_000, now = Date.now, sleep = delay, log = console.log }) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) return { code: 3, message: 'SHA không hợp lệ' };
  const deadline = now() + waitMs;
  let last;
  for (;;) {
    let mismatch = false;
    let message;
    try {
      const [page, api, docs] = await Promise.all([PRODUCTION_URL, PRODUCTION_URL + 'api/customer-address-conversion',
        'https://docs.chillhome.io.vn/'].map(url => request(url + '?release-verify=' + now(),
          { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(15000) })));
      const live = docBuildSha(await page.text());
      const match = (r, stage) => r.headers.has('cf-ray') && r.headers.get('x-ihome-worker') === stage &&
        r.headers.get('x-ihome-release') === sha;
      if (docs.status === 200) return { code: 1, message: 'Trang tài liệu trả 200 khi chưa đăng nhập.' };
      if (page.status === 200 && live === sha && match(page, 'production') &&
        api.status === 405 && api.headers.get('allow') === 'POST' && match(api, 'production') &&
        docs.status === 401 && /^Basic /i.test(docs.headers.get('www-authenticate') ?? '') && match(docs, 'docs')) {
        return { code: 0, message: 'Cloudflare đang phục vụ đúng ' + sha.slice(0, 12) + ' trên CRM, API và tài liệu có mật khẩu.' };
      }
      mismatch = true;
      message = 'Chưa khớp bản Cloudflare. Web ' + page.status + ', API ' + api.status + ', docs ' + docs.status +
        ', SHA ' + (/^[0-9a-f]{40}$/.test(live ?? '') ? live.slice(0, 12) : 'không rõ');
    } catch { message = 'Chưa đọc được đủ web, API và tài liệu.'; }
    const remaining = deadline - now();
    if (remaining <= 0) return { code: mismatch ? 1 : 3, message };
    if (last !== message) log(message);
    last = message;
    await sleep(Math.min(pollMs, remaining));
  }
}

export function parseWaitSeconds(argv, fallback) {
  const i = argv.indexOf('--wait-seconds');
  const value = i < 0 ? fallback : Number(argv[i + 1]);
  if (!Number.isInteger(value) || value < 0 || value > MAX_WAIT_SECONDS) throw new Error(`--wait-seconds phải là số nguyên từ 0 đến ${MAX_WAIT_SECONDS}.`);
  return value;
}

export function inKetQua({ code, message }) {
  (code === 0 ? console.log : console.error)(`${code === 0 ? '✅' : '❌'} ${message}`);
}

async function main(argv) {
  let sha;
  let waitSeconds;
  try {
    const i = argv.indexOf('--sha');
    sha = resolveCommitSha(i >= 0 ? argv[i + 1] : undefined);
    waitSeconds = parseWaitSeconds(argv, 900);
  } catch (error) {
    console.error(`❌ ${error.message}`);
    process.exitCode = 3;
    return;
  }
  console.log(`Xác minh production (${WORKER}) phục vụ ${sha.slice(0, 12)}, chờ tối đa ${waitSeconds} giây.`);
  const result = await verifyCloudflareRelease({ sha, waitMs: waitSeconds * 1000 });
  inKetQua(result);
  process.exitCode = result.code;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv);
