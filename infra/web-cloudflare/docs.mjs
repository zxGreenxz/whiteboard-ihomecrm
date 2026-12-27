import { basic, challenge, withHeaders } from './access.mjs';

const resetUrl = 'https://tryymsxyyckgbrmmvozx.supabase.co/functions/v1/demo-reset';

async function reset(request, env) {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  if (request.headers.get('origin') !== 'https://docs.chillhome.io.vn' ||
      request.headers.get('x-demo-action') !== 'reset') return new Response(null, { status: 403 });
  if (!env.DEMO_RESET_SECRET) return new Response(null, { status: 503 });
  const result = await fetch(resetUrl, { method: 'POST', redirect: 'error',
    headers: { 'x-demo-secret': env.DEMO_RESET_SECRET } });
  return new Response(result.body, { status: result.status, headers: { 'Content-Type': 'application/json' } });
}

export default {
  async fetch(request, env) {
    if (!basic(request, 'docs', env.DOCS_PASSWORD)) return withHeaders(challenge('iHomeCRM docs'), {
      'X-iHome-Release': env.RELEASE_SHA, 'X-iHome-Worker': env.STAGE,
    });
    const path = new URL(request.url).pathname;
    const result = path === '/api/demo-reset' ? await reset(request, env) : await env.ASSETS.fetch(request);
    return withHeaders(result, {
      'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN',
    });
  },
};
