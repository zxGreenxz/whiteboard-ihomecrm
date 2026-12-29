import { timingSafeEqual } from 'node:crypto';
import {
  Environment, HASH, JsonObject, object, readJson, reply, RpcResult, sha256, UUID,
} from '../_shared/bank-events.ts';

type Call = (name: string, args: JsonObject) => Promise<RpcResult>;
const MAX_IMAGE = 12 * 1024 * 1024;
const invalid = () => reply(400, { error: 'invalid_request' });
const denied = () => reply(403, { error: 'forbidden' });
const unavailable = () => reply(503, { error: 'unavailable' });

function requestShape(x: JsonObject) {
  if (x.op === 'claim') return Object.keys(x).length === 1;
  if (typeof x.lease !== 'string' || !UUID.test(x.lease)) return false;
  if (x.op === 'review' || x.op === 'retry') return Object.keys(x).length === 2;
  if (Object.keys(x).length !== 3) return false;
  if (x.op === 'image') return typeof x.n === 'string' && /^[0-4]$/.test(x.n);
  // Never forward a receipt ID, a credit ID, an object path or a caller-provided "seen".
  const keys = ['accountTag','amount','at','bank','payerTag','photo','status','tail'];
  return x.op === 'finish' && Array.isArray(x.bills) && x.bills.length >= 1 && x.bills.length <= 5 &&
    x.bills.every(b => object(b) && Object.keys(b).length === keys.length &&
      keys.every(k => typeof b[k] === 'string' && (b[k] as string).length <= 64) &&
      b.status === 'success' && b.bank === 'MB' && HASH.test(String(b.payerTag)) &&
      HASH.test(String(b.accountTag)) && HASH.test(String(b.photo)) && /^\d{4}$/.test(String(b.tail)) &&
      /^[1-9]\d{0,17}$/.test(String(b.amount)) && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(String(b.at)));
}

async function fetchPhoto(item: JsonObject, env: Environment, download: typeof fetch) {
  const host = env('SUPABASE_URL'), key = env('SUPABASE_SERVICE_ROLE_KEY');
  const { bucket, path, etag } = item;
  if (!key || !host || !/^https:\/\/[a-z0-9]{20}\.supabase\.co\/?$/.test(host) ||
      (bucket !== 'payment-receipts' && bucket !== 'income-expense-attachments') ||
      typeof path !== 'string' || path.length > 1024 || !/^[^\\?#%\x00-\x1f]+[.](png|jpe?g|webp)$/i.test(path) ||
      path.split('/').some(p => !p || p === '..' || p === '.') || typeof etag !== 'string' || !etag) {
    return null;
  }
  const url = new URL('/storage/v1/object/authenticated/' + bucket + '/' + path.split('/').map(encodeURIComponent).join('/'), host);
  const response = await download(url, {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20_000),
    headers: { apikey: key, authorization: 'Bearer ' + key, 'cache-control': 'no-cache' },
  });
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const tag = response.headers.get('etag')?.replace(/^"|"$/g, '');
  if (response.status !== 200 || !type || !/^image\/(jpeg|png|webp)$/.test(type) ||
      !tag || tag !== etag.replace(/^"|"$/g, '') || Number(response.headers.get('content-length')) > MAX_IMAGE) {
    await response.body?.cancel();
    return null;
  }
  const stream = response.body?.getReader();
  if (!stream) return null;
  const bytes = new Uint8Array(MAX_IMAGE);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await stream.read();
      if (done) break;
      if (size + value.byteLength > MAX_IMAGE) { await stream.cancel(); return null; }
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally { stream.releaseLock(); }
  if (!size) return null;
  const data = bytes.subarray(0, size);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  const photo = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
  return { data, type, photo };
}

// Separate machine credential. No CRM session, bank device key or database
// secret is distributed to the OCR host. Scope is set only on the Edge side.
export async function billRequest(request: Request, env: Environment, rpc: Call, download: typeof fetch = fetch) {
  try {
    const expected = env('BANK_BILL_RUNNER_SHA256');
    const scope = (env('BANK_BILL_RUNNER_SCOPE') ?? '').split('/');
    const token = request.headers.get('authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    if (!token || !expected || !HASH.test(expected) || scope.length !== 2 || !scope.every(k => UUID.test(k))) {
      return denied();
    }
    const encoder = new TextEncoder();
    if (!timingSafeEqual(encoder.encode(await sha256(token)), encoder.encode(expected))) return denied();
    const body = await readJson(request);
    if (!object(body) || !requestShape(body)) return invalid();
    async function job(x: JsonObject) {
      const { data, error } = await rpc('bank_rec_bill_job_v1', { o: scope[0], a: scope[1], x });
      if (error || !object(data)) throw Error('job');
      return data;
    }
    const result = await job(body);
    const { state } = result;
    if (body.op === 'claim' && state === 'reading') {
      const { lease, count, day, amount } = result;
      if (typeof lease !== 'string' || !UUID.test(lease) || typeof count !== 'number' ||
          !Number.isInteger(count) || count < 1 || count > 5 || typeof day !== 'string' ||
          !/^\d{4}-\d\d-\d\d$/.test(day) || typeof amount !== 'string' || !/^[1-9]\d{0,17}$/.test(amount)) {
        return unavailable();
      }
      return reply(200, { state, lease, count, day, amount });
    }
    if (body.op === 'image' && state === 'image') {
      const image = await fetchPhoto(result, env, download);
      if (!image) return unavailable();
      const receipt = await job({ op: 'seen', lease: body.lease, n: body.n, photo: image.photo });
      if (receipt.state !== 'seen') return reply(409, { error: 'stale' });
      return new Response(image.data, { headers: {
        'content-type': image.type, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
      } });
    }
    if (typeof state !== 'string' || !['off','idle','busy','stale','retry','linked','review'].includes(state)) {
      return unavailable();
    }
    return reply(200, { state });
  } catch {
    return unavailable();
  }
}
