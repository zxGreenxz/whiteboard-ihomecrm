import { createHmac, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

export function matches(value, expected) {
  if (!value || !expected) return false;
  const a = Buffer.from(value);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function basic(request, user, password) {
  return password && matches(request.headers.get('authorization'),
    'Basic ' + Buffer.from(user + ':' + password).toString('base64'));
}

export function challenge(realm) {
  return new Response('Cần đăng nhập.', { status: 401, headers: {
    'WWW-Authenticate': 'Basic realm="' + realm + '", charset="UTF-8"',
    'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow',
  } });
}

export function withHeaders(response, headers) {
  const result = new Response(response.body, response);
  for (const [key, value] of Object.entries(headers)) result.headers.set(key, value);
  return result;
}

const cookieName = '__Host-ihome-preview';
export function previewAccess(request, env) {
  if (basic(request, 'preview', env.PREVIEW_PASSWORD)) return {};
  const key = env.PREVIEW_AUTOMATION_KEY;
  if (!key) return null;
  const sign = expires => createHmac('sha256', key).update(
    [env.STAGE, env.RELEASE_SHA, expires].join(':')).digest('base64url');
  if (matches(request.headers.get('x-preview-key'), key)) {
    const expires = Date.now() + 3600000;
    return { 'Set-Cookie': cookieName + '=' + expires + '.' + sign(expires) +
      '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=3600' };
  }
  const entry = request.headers.get('cookie')?.split(/;\s*/).find(item => item.startsWith(cookieName + '='));
  const [expires, mac] = entry?.slice(cookieName.length + 1).split('.') ?? [];
  if (Number(expires) > Date.now() && matches(mac, sign(expires))) return {};
  return null;
}
