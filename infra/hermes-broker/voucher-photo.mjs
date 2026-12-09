import { createHash, randomUUID } from 'node:crypto';
import { BrokerError, actionRejected } from './broker.mjs';
import { imageDetails, stripImageMetadata } from '../../worker/lib/hermes-native-media.js';

export const VOUCHER_PHOTO_ROUTE = '/mcp/voucher-photo';
export const VOUCHER_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const TTL = 5 * 60_000;
const EXT = new Map([['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp']]);
const REF = /^zimg_[0-9a-f]{32}$/;
const digest = data => createHash('sha256').update(data).digest('hex');
const keyOf = (tokenDigest, ref) => tokenDigest + ':' + ref;

function respond(res, status, value) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(value));
}

// Stage only the photo the user selected. Its bytes never go in the model context or a log.
export function createVoucherPhotos({ clock = Date.now } = {}) {
  const photos = new Map();
  const receiving = new Set();
  let reserved = 0;
  const sweep = () => {
    for (const [key, item] of photos) if (item.expires <= clock()) photos.delete(key);
  };
  const timer = setInterval(sweep, 15_000);
  timer.unref();

  return {
    close() { clearInterval(timer); photos.clear(); },
    async receive(req, res, authorize) {
      if (req.method !== 'POST') return respond(res, 405, { error: 'method_not_allowed' });
      const token = /^Bearer (hc_[A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1];
      if (!token) return respond(res, 401, { error: 'unauthorized' });
      const ref = req.headers['x-photo-ref'], mime = req.headers['content-type'];
      const size = Number(req.headers['content-length']);
      if (!REF.test(ref) || !EXT.has(mime) || !Number.isSafeInteger(size) || size < 1)
        return respond(res, 400, { error: 'invalid_photo' });
      if (size > VOUCHER_PHOTO_MAX_BYTES) return respond(res, 413, { error: 'photo_too_large' });
      let who;
      try { who = await authorize(token); }
      catch (error) {
        const status = { forbidden: 403, unauthorized: 401, throttled: 429 }[error?.code] ?? 503;
        return respond(res, status, { error: status === 403 ? 'forbidden' : status === 401 ? 'unauthorized' : 'unavailable' });
      }
      const tokenDigest = digest(token), key = keyOf(tokenDigest, ref);
      sweep();
      let stored = 0, owned = 0;
      for (const item of photos.values()) {
        stored += item.data.length;
        if (item.connectionId === who.id) owned++;
      }
      if (receiving.has(who.id)) return respond(res, 429, { error: 'busy' });
      if (stored + reserved + size > 32 * 1024 * 1024 || (!photos.has(key) && (owned >= 6 || photos.size >= 64)))
        return respond(res, 429, { error: 'busy' });
      receiving.add(who.id);
      reserved += size;
      try {
        const chunks = [];
        let received = 0;
        for await (const chunk of req) {
          received += chunk.length;
          if (received > size) return respond(res, 413, { error: 'invalid_photo' });
          chunks.push(chunk);
        }
        if (received !== size) return respond(res, 400, { error: 'invalid_photo' });
        const data = Buffer.concat(chunks, size);
        const { width, height, extension } = imageDetails(data);
        if (EXT.get(mime) !== extension || Math.min(width, height) < 32 || Math.max(width, height) > 12_000 ||
            width * height > 40_000_000 || !stripImageMetadata(data).equals(data))
          return respond(res, 400, { error: 'invalid_photo' });
        const meta = { photoRef: ref, sha256: digest(data), mime, bytes: size };
        const existing = photos.get(key);
        if (existing && (existing.meta.sha256 !== meta.sha256 || existing.epoch !== who.epoch))
          return respond(res, 409, { error: 'photo_ref_conflict' });
        photos.set(key, { data, meta, epoch: who.epoch, connectionId: who.id, uid: who.userId, expires: clock() + TTL });
        return respond(res, 200, meta);
      } catch { return respond(res, 400, { error: 'invalid_photo' }); }
      finally { receiving.delete(who.id); reserved -= size; }
    },
    // holdMs (Đợt 4 bot Zalo, expense.create kèm ảnh): bản xem trước giữ ảnh còn sống tới hết hạn token xác nhận (TTL 5 phút ngắn hơn token
    // 10 phút). Chỉ kéo dài ảnh còn sống, không bao giờ rút ngắn hay hồi sinh ảnh đã hết hạn.
    resolve(binding, params, { holdMs = 0 } = {}) {
      const photo = photos.get(keyOf(binding.tokenDigest, params.photoRef));
      if (!photo || photo.expires <= clock() || photo.epoch !== binding.expectedEpoch || photo.connectionId !== binding.connectionId ||
          photo.meta.sha256 !== params.sha256 || photo.meta.bytes !== params.bytes || photo.meta.mime !== params.mime)
        throw actionRejected('photo_unavailable');
      if (Number.isSafeInteger(holdMs) && holdMs > 0) photo.expires = Math.max(photo.expires, clock() + holdMs);
      return photo;
    },
    // Review #611 N3: lượt ghi expense.create kèm ảnh đã có kết cục XÁC ĐỊNH (đã ghi, phát lại, bị từ chối, chưa gửi) ⇒ bỏ đúng các ảnh đã dùng
    // khỏi kho tạm, để trần 6 ảnh / kết nối không bị chiếm tới hết hạn giữ. Chỉ bỏ đúng bản ghi đã resolve: ảnh cùng mã chuẩn bị lại sau đó giữ nguyên.
    release(binding, used) {
      for (const photo of used) {
        const key = keyOf(binding.tokenDigest, photo.meta.photoRef);
        if (photos.get(key) === photo) photos.delete(key);
      }
    },
  };
}

// Each application attempt owns exactly one Storage object. This makes it safe to clean up a
// rejected attempt even when another confirmation for the same request is running concurrently.
export async function applyVoucherPhoto({ photo, photos = [photo], requestId, accessToken, signal, url, publishableKey, fetch: request = globalThis.fetch }, apply) {
  const uploadId = randomUUID();
  const bucket = 'income-expense-attachments';
  const headers = { authorization: 'Bearer ' + accessToken, apikey: publishableKey };
  const paths = [];
  const remove = async () => {
    if (!paths.length) return true;
    try {
      const result = await request(new URL('/storage/v1/object/' + bucket, url).href, {
        method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(4_000),
        headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ prefixes: paths }),
      });
      if (!result.ok) { await result.body?.cancel(); return false; }
      const deleted = await result.json();
      return Array.isArray(deleted) && paths.every(path => deleted.some(object => object?.name === path));
    } catch { return false; }
  };

  for (const image of photos) {
    const { sha256, mime } = image.meta;
    const path = image.uid + '/hermes-' + requestId + '-' + uploadId + '-' + sha256 + '.' + EXT.get(mime);
    let response;
    paths.push(path);
    try {
      response = await request(new URL('/storage/v1/object/' + bucket + '/' + path, url).href, {
        method: 'POST', redirect: 'error', signal, body: image.data, headers: { ...headers, 'content-type': mime,
          'x-upsert': 'false', 'x-metadata': Buffer.from(JSON.stringify({ sha256 })).toString('base64') },
      });
      await response.body?.cancel();
    } catch {
      if (!await remove()) throw actionRejected('photo_cleanup_failed');
      throw actionRejected('photo_upload_failed');
    }
    if (!response.ok) {
      if (response.status < 500) paths.pop();
      if (!await remove()) throw actionRejected('photo_cleanup_failed');
      if (response.status === 401 || response.status === 403) throw new BrokerError('forbidden');
      throw actionRejected('photo_upload_failed');
    }
  }

  let dispatched = false, definitiveRejection = false;
  let outcome;
  try {
    signal.throwIfAborted();
    outcome = await apply(uploadId, () => { dispatched = true; }, () => { definitiveRejection = true; });
  } catch (error) {
    // Once PostgREST may have committed, status is the authority. Preserve the object on a lost ACK.
    if ((!dispatched || definitiveRejection) && !await remove()) throw actionRejected('photo_cleanup_failed');
    throw error;
  }

  if (outcome?.kind === 'applied') {
    const used = outcome.result?.uploadId;
    if (typeof used !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(used))
      throw new BrokerError('backend_unavailable');
    const { uploadId: _internal, ...result } = outcome.result;
    if (used !== uploadId && !await remove()) result.cleanupPending = true;
    return { ...outcome, result };
  }
  if (['rejected', 'needs_input', 'preview'].includes(outcome?.kind) && !await remove()) throw actionRejected('photo_cleanup_failed');
  return outcome;
}
