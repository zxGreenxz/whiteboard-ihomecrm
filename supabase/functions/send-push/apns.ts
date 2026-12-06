import { pickNotificationIds, UUID_RE, utf8len } from './policy.ts';

const topic = 'com.ihomecrm.mobile';
const devicePrefix = 'apns://' + topic + '/';
export const isApns = (endpoint: string) => endpoint.startsWith('apns:');

// The drain reserves CONFIG_ERROR for a system-wide outage. An unavailable
// transport uses its existing bounded provider retry without pausing the other transport.
export function unavailablePushOutcome(hasApple: boolean, hasWeb: boolean) {
  return hasApple || hasWeb ? 'PROVIDER_ERROR' : 'CONFIG_ERROR';
}

/** The caller proves possession of the previous installation's revocation secret.
 * The database filters include the old owner and public app transport as well as this digest. */
export async function releaseFilter(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  if (typeof input.userId !== 'string' || !UUID_RE.test(input.userId) ||
      typeof input.deviceId !== 'string' || !UUID_RE.test(input.deviceId) ||
      typeof input.proof !== 'string' || !/^[0-9a-f]{64}$/.test(input.proof)) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.proof));
  return { id: input.deviceId, user_id: input.userId,
    auth: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') };
}

export function apnsToken(endpoint: string): string {
  const token = endpoint.slice(devicePrefix.length);
  if (!endpoint.startsWith(devicePrefix) || !/^(?:[0-9a-f]{2}){1,256}$/.test(token))
    throw Object.assign(new Error('Đăng ký APNs không hợp lệ'), { statusCode: 400 });
  return token;
}

export function apnsPayload(title: string, body: string, url: string, data: Record<string, unknown>, userId: string): string {
  const tap = {
    userId, url: utf8len(JSON.stringify(url)) <= 1024 ? url : '/notifications',
    notificationIds: pickNotificationIds(data.notificationIds),
    organizationId: typeof data.organizationId === 'string' && UUID_RE.test(data.organizationId) ? data.organizationId : null,
  };
  // Reserve space for routing even for long CRM messages with multibyte characters.
  const headline = Array.from(title).slice(0, 120).join('');
  const characters = Array.from(body).slice(0, 4096);
  const encode = (length: number) => JSON.stringify({
    aps: { alert: { title: headline, body: characters.slice(0, length).join('') }, sound: 'default' }, crm: tap,
  });
  let length = characters.length;
  while (utf8len(encode(length)) > 4096 && length > 0) length = Math.floor(length * 0.8);
  return encode(length);
}

const base64url = (value: Uint8Array) => btoa(String.fromCharCode(...value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const jsonPart = (value: object) => base64url(new TextEncoder().encode(JSON.stringify(value)));
let cached: { key: string; until: number; jwt: Promise<string> } | undefined;

export function providerToken(team: string, kid: string, pem: string, now = Date.now()): Promise<string> {
  const key = team + ':' + kid + ':' + pem;
  if (cached?.key === key && cached.until > now) return cached.jwt;
  const jwt = (async () => {
    const der = pem.replace(/-----[A-Z ]+-----/g, '').replace(/\\n|\s/g, '');
    const signingKey = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(der), c => c.charCodeAt(0)),
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const input = jsonPart({ alg: 'ES256', kid }) + '.' + jsonPart({ iss: team, iat: Math.floor(now / 1000) });
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signingKey, new TextEncoder().encode(input));
    return input + '.' + base64url(new Uint8Array(signature));
  })();
  cached = { key, until: now + 50 * 60_000, jwt };
  void jwt.catch(() => { if (cached?.jwt === jwt) cached = undefined; });
  return jwt;
}

export async function sendApns(endpoint: string, payload: string, jwt: string, request: typeof fetch = fetch, registeredAt?: string): Promise<void> {
  const token = apnsToken(endpoint);
  const response = await request('https://api.push.apple.com/3/device/' + token, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { authorization: 'bearer ' + jwt, 'apns-topic': topic, 'apns-push-type': 'alert',
      'apns-priority': '10', 'content-type': 'application/json' },
    body: payload,
  });
  if (response.status === 200) return;
  const detail = await response.json().catch(() => ({}));
  const reason = typeof detail?.reason === 'string' ? detail.reason : 'APNs rejected';
  // Only invalidated device tokens can retire a registration. Topic/key/path errors need an operator.
  const gone = (response.status === 410 && reason === 'Unregistered') ||
    (response.status === 400 && reason === 'BadDeviceToken');
  const stale = response.status === 410 && typeof detail?.timestamp === 'number' && registeredAt &&
    detail.timestamp < Date.parse(registeredAt);
  const statusCode = stale ? 503 : gone ? 410 : [404, 410].includes(response.status) ? 400 : response.status;
  throw Object.assign(new Error(reason), { statusCode });
}
