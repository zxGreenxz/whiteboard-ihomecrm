import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { needsPhotoSource } from './hermes-native-photo-command.js';
import { allowedMediaUrl, downloadForwardUrl, imageDetails, stripImageMetadata } from './hermes-native-media.js';

const formats = ['txt', 'csv', 'docx', 'xlsx', 'pdf'];
const limit = 8 * 1024 ** 2, lifetime = 15 * 60 * 1000;
const pdfDigest = data => createHash('sha256').update(data).digest('hex');
const refPattern = /^zdoc_[a-f0-9]{32}$/;
const titleOk = s => typeof s === 'string' && s.trim().length && s.length <= 120 && !/[\x00-\x1f]/.test(s);
const fields = (v, names) => Object.keys(v).every(k => names.includes(k));
export function validOperation(v) {
  if (!v || Object.getPrototypeOf(v) !== Object.prototype) return false;
  if (v.action === 'read') return fields(v, ['action','ref','offset','page']) && typeof v.ref === 'string' && refPattern.test(v.ref) &&
    (v.page === undefined || (!v.offset && Number.isInteger(v.page) && v.page >= 1 && v.page <= 150)) &&
    (v.offset === undefined || Number.isInteger(v.offset) && v.offset >= 0 && v.offset < 500000);
  if (v.action === 'image') return fields(v,['action','prompt']) && (v.prompt === undefined || typeof v.prompt === 'string' && v.prompt.length <= 4000);
  if (v.action === 'card') return fields(v,['action','title','rows']) && titleOk(v.title) && Array.isArray(v.rows);
  if (!formats.includes(v.format) || !titleOk(v.title)) return false;
  if (v.action === 'convert') return fields(v,['action','ref','format','title']) && typeof v.ref === 'string' && refPattern.test(v.ref);
  return v.action === 'create' && fields(v,['action','format','title','text','rows']) &&
    (typeof v.text === 'string' || Array.isArray(v.rows));
}
export function officeJob(operation, input, pdf) {
  return new Promise(resolve => {
    const root = fileURLToPath(new URL('../', import.meta.url));
    const child = fork(fileURLToPath(new URL('hermes-native-office-job.js', import.meta.url)), [], {
      cwd: root, windowsHide: true, env: {}, serialization: 'advanced', stdio: ['ignore','ignore','ignore','ipc'],
      execArgv: ['--max-old-space-size=96', '--permission', '--allow-addons', ...['lib','fonts','node_modules','package.json'].map(path => '--allow-fs-read=' + root + path)],
    });
    let result;
    const timer = setTimeout(() => child.kill('SIGKILL'), 18000);
    const finish = code => {
      clearTimeout(timer);
      if (input?.format === 'pdf' && code !== 0) return resolve({ status: 'processing_failed' });
      if (result?.status === 'scan_pages') {
        // The proof travels only over IPC. The bridge receives the original public shape.
        if (pdf && result.verifiedBare === true) pdf.verifiedBare = true;
        const { status, batch, nextPage, pageCount } = result;
        return resolve({ status, batch, nextPage, pageCount });
      }
      resolve(result ?? { status: 'processing_failed' });
    };
    child.once('message', data => { result = data; });
    child.once('error', finish).once('exit', finish);
    const request = { operation, input };
    if (pdf?.knownBarePageCount !== undefined) request.knownBarePageCount = pdf.knownBarePageCount;
    child.send(request, err => { if (err) child.kill(); });
  });
}
export async function generateImage(prompt, { request = fetch, key = process.env.HERMES_IMAGE_API_KEY,
  model = process.env.HERMES_IMAGE_MODEL || 'gpt-image-1.5' } = {}) {
  if (!key || !/^gpt-image-[a-z0-9.-]{1,48}$/.test(model)) return { status: 'image_not_configured' };
  const res = await request('https://api.openai.com/v1/images/generations', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(110000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({ model, prompt, n: 1, size: '1024x1024', output_format: 'png' }),
  });
  if (!res.ok) { await res.body?.cancel(); return { status: 'image_failed' }; }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > limit * 1.5) throw new Error('image_too_large');
    chunks.push(chunk);
  }
  const raw = JSON.parse(Buffer.concat(chunks).toString('utf8')).data?.[0]?.b64_json;
  if (typeof raw !== 'string' || !raw) throw new Error('invalid_image');
  const bytes = Buffer.from(raw, 'base64');
  const { extension, width, height } = imageDetails(bytes);
  if (extension !== 'png' || width !== 1024 || height !== 1024 || bytes.length > limit) throw new Error('invalid_image');
  return { status: 'ready', data: stripImageMetadata(bytes), width, height };
}

// Image prompts only come from a direct, explicit command, never an AI rewrite,
// a reference to CRM data or text extracted from an uploaded document.
export function imageCommand(event) {
  if (event.notice || event.media || typeof event.text !== 'string') return null;
  const text = event.text.normalize('NFC').trim();
  if (text.length > 4000) return null;
  // Accept a direct command at the start of a list, never search later items.
  // Keep adjacent document instructions and private paths out of the image request.
  const marker = /(?:^|\s)(?:\d{1,3}(?:\)|\.(?!\d))|[-*•](?=\s))/gu;
  const item = marker.exec(text);
  let prompt = text, instruction = text;
  if (item?.index === 0) {
    const [line, next = ''] = text.split(/\r\n|[\r\n\u2028\u2029]/u, 2);
    let end = text.length;
    // Pasting may put multiple items on one line. A repeated number on the
    // following line disambiguates an address such as “nhà số 2. Bên hồ.”
    for (const match of text.matchAll(marker)) {
      const label = match[0].trim();
      if (label.endsWith('.') && next.trimStart().startsWith(label) &&
          match.index < line.length && /nhà số$/iu.test(line.slice(0, match.index))) continue;
      end = match.index;
      break;
    }
    // Continuation lines can veto drawing from text alone but are never
    // included in the provider prompt. Other numbered tasks are independent.
    instruction = text.slice(item[0].length, end);
    prompt = line.slice(item[0].length, end).trim();
    if (/(?:[a-z]:[\\/]|:\/\/|\]\()/iu.test(prompt)) return null;
  }
  if (!/^(?:(?:hermes|bot)[, ]+)?(?:hãy |giúp tôi |làm ơn )?(?:vẽ|ve|tạo (?:một )?(?:bức )?(?:ảnh|tranh|hình)|tạo cho (?:tôi|mình) (?:một )?(?:ảnh|tranh|hình)|\/image|draw|generate an image)[\s:]+[^\s:]/iu.test(prompt)) return null;
  return needsPhotoSource(instruction) ? null : prompt;
}
export function codexImage(png) {
  if (typeof png !== 'string' || png.length > 4 * Math.ceil(limit/3)) throw new Error('invalid_image');
  const raw = Buffer.from(png,'base64');
  const { extension,width,height } = imageDetails(raw);
  if (extension !== 'png' || !width || !height || width > 4096 || height > 4096 || raw.length > limit ||
      raw.toString('base64') !== png) throw new Error('invalid_image');
  return { status:'ready',data:stripImageMetadata(raw),width,height };
}
// Object identities are live channel/session instances, never caller-supplied profile IDs.
export function createAssistant({ now = Date.now, fetchMedia, convert = officeJob, image = generateImage } = {}) {
  const files = new WeakMap(), attempts = new WeakMap();
  let busy = false;
  function remember(entry, source, content) {
    const format = typeof content?.title === 'string' ? /\.([a-z0-9]+)$/i.exec(content.title)?.[1]?.toLowerCase() : null;
    if (!formats.includes(format) || typeof content.href !== 'string' || content.href.length > 4096) return null;
    try { allowedMediaUrl(content.href); } catch { return null; }
    const cache = files.get(entry) ?? new Map();
    files.set(entry, cache);
    while (cache.size >= 12) cache.delete(cache.keys().next().value);
    const ref = 'zdoc_' + randomBytes(16).toString('hex');
    const record = { format, source, url: content.href, expires: now() + lifetime };
    cache.set(ref, record);
    setTimeout(() => cache.delete(ref), lifetime).unref();
    return { ref, format };
  }
  function clearPdfHints(entry, source) {
    for (const file of files.get(entry)?.values() ?? []) {
      if (source && file.source !== source) continue;
      delete file.barePageCount;
      delete file.pdfRead;
    }
  }
  async function processPdf(file, operation, input, digest, current, stageRead) {
    const prior = file.barePageCount;
    delete file.barePageCount;
    const ticket = Symbol();
    file.pdfRead = ticket;
    const pdf = operation.action === 'read' && !operation.offset ? {} : undefined;
    if (pdf && operation.page > 1 && prior) pdf.knownBarePageCount = prior;

    const result = await convert(operation, input, pdf);
    if (file.pdfRead !== ticket) return { status: 'file_expired' };
    if (!current()) {
      delete file.pdfRead;
      return { status: 'file_expired' };
    }
    const { pageCount, nextPage } = result;
    let proof;
    if (result.status === 'scan_pages' && Number.isInteger(pageCount) && pageCount > 3 && pageCount <= 150) {
      if (pdf?.knownBarePageCount === pageCount) proof = prior;
      else if ((operation.page ?? 1) === 1 && pdf?.verifiedBare === true && Number.isInteger(nextPage) &&
        nextPage > 1 && nextPage <= pageCount) proof = pageCount;
    }
    // The bridge checks the managed binding again after the child exits. Never
    // publish a proof from a superseded read or retain any document bytes.
    const commit = (authorized = true) => {
      if (file.pdfRead !== ticket) return false;
      delete file.pdfRead;
      if (!authorized || !current()) return false;
      // A successful read pins this reference, even when a text layer rules
      // out the scan shortcut. Losing a hint must never unpin the document.
      if (['scan_pages', 'read', 'ready'].includes(result.status)) file.pdfDigest = digest;
      if (proof) file.barePageCount = proof;
      return true;
    };
    if (stageRead) stageRead(commit);
    else if (!commit()) return { status: 'file_expired' };
    return result;
  }
  async function run(entry, source, operation, current, stageRead) {
    if (!validOperation(operation)) return { status: 'invalid_request' };
    if (busy) return { status: 'busy' };
    busy = true;
    try {
      if (operation.action === 'image') {
        const recent = (attempts.get(entry) ?? []).filter(ts => ts > now() - 3600000);
        if (recent.length >= 5) return { status: 'image_limit' };
        attempts.set(entry, [...recent, now()]);
        return await image(operation.prompt);
      }
      let input;
      if (operation.ref) {
        const cache = files.get(entry);
        const file = cache?.get(operation.ref);
        if (!file || file.source !== source || now() >= file.expires) return { status: 'file_expired' };
        const { data } = await downloadForwardUrl(file.url, { fetchImpl: fetchMedia, maxBytes: limit, timeoutMs: 15000 });
        const live = () => now() < file.expires && current() && cache.get(operation.ref) === file;
        if (!live()) return { status: 'file_expired' };
        input = { format: file.format, data };
        if (file.format === 'pdf') {
          const digest = pdfDigest(data);
          if (file.pdfDigest && file.pdfDigest !== digest) {
            // The URL now points at a different file. Require a new attachment
            // so a retry cannot silently combine pages of two documents.
            cache.delete(operation.ref);
            return {
              status: 'file_expired',
              note: 'Tệp đã thay đổi. Bỏ phần đọc dở, yêu cầu gửi lại tệp rồi đọc từ đầu. Không tạo tài liệu từ các trang cũ.',
            };
          }
          // A conversion of a scanned PDF can also return a paginated batch.
          return await processPdf(file, operation, input, digest, live, stageRead);
        }
      }
      return await convert(operation, input);
    } catch (e) {
      return { status: e?.code === 'too_large' ? 'file_too_large' : 'processing_failed' };
    } finally { busy = false; }
  }
  return { remember, run, clearPdfHints };
}
