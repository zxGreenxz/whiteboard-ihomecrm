import policy from '../../web-headers.json' with { type: 'json' };
import { forward } from '../../api/salary-v5-cron.js';
import { api } from './api.mjs';
import { challenge, previewAccess, withHeaders } from './access.mjs';
import { jobs } from './schedules.mjs';

import { immutable, isApi, spaFallback } from './routing.mjs';
import { encoder, parts, serveEncoder } from './ocr.mjs';

const security = Object.fromEntries(policy.headers[0].headers.map(({ key, value }) => [key, value]));
const privateCache = 'private, no-store';

async function handle(request, env) {
  const url = new URL(request.url);
  if (isApi.test(url.pathname)) return api(request, env, url);
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
  if (url.pathname === encoder) return serveEncoder(request, env.ASSETS);
  if (parts.includes(url.pathname)) return new Response(null, { status: 404 });
  const asset = await env.ASSETS.fetch(request);
  if (asset.status !== 404 || !spaFallback(url.pathname)) return asset;
  return env.ASSETS.fetch(new Request(new URL('/index.html', url), request));
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const preview = env.STAGE !== 'production';
    const access = preview ? previewAccess(request, env) : {};
    if (!access) return challenge('iHomeCRM preview');
    let response;
    try { response = await handle(request, env); }
    catch { response = Response.json({ error: 'service_unavailable' }, { status: 503 }); }
    const cache = preview || isApi.test(path) || !response.ok ? privateCache :
      immutable.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache';
    return withHeaders(response, { ...security, ...access, 'Cache-Control': cache,
      'X-iHome-Release': env.RELEASE_SHA, 'X-iHome-Worker': env.STAGE,
      ...(preview ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}) });
  },

  async scheduled(controller, env) {
    // No blind replays of payroll jobs after a timeout or partial failure.
    controller.noRetry();
    const job = jobs.get(controller.cron);
    if (!job || env.STAGE !== 'production' || env.SALARY_CRON !== 'enabled') throw new Error('Inactive schedule');
    const { status } = await forward(job, env.CRON_SECRET);
    if (status < 200 || status >= 300) throw new Error('Salary job returned HTTP ' + status);
  },
};
