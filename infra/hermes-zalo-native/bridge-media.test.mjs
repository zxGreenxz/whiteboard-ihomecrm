import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { createNativeBridge } from '../../worker/lib/hermes-native-bridge.js';
import { ownerVoiceTranscriber } from '../../worker/lib/hermes-native-voice.js';
import { isDirectExpenseStatementOrder, isExpenseStatementIntent, isStatementConfirmation, registerZaloStatementOrder, registerZaloStatementDraft,
  confirmZaloStatement, STATEMENT_CONFIRM_WORDS } from '../../worker/lib/hermes-native-statement.js';
import { createNativeJournal, nativeDigest } from '../../worker/lib/hermes-native-journal.js';
import { exifOrientation, imageDetails, loadNativePhoto, NATIVE_PHOTO_MAX_BYTES, stripImageMetadata } from '../../worker/lib/hermes-native-media.js';

// Synthetic images only: no real photo, customer, phone number or Zalo ID.
const SECRETS = /GPS_SECRET|XMP_SECRET|IPTC_SECRET|COMMENT_SECRET|TRAILER_SECRET|TEXT_SECRET|THUMB_SECRET|UNKNOWN_SECRET/;
function tiff({ orientation = 1, secret = 'GPS_SECRET', le = false } = {}) {
  const w16 = le ? 'writeUInt16LE' : 'writeUInt16BE', w32 = le ? 'writeUInt32LE' : 'writeUInt32BE';
  const text = Buffer.from(secret + '\0', 'latin1');
  const textAt = 8 + 2 + 3 * 12 + 4, gpsAt = textAt + text.length + (text.length & 1);
  const out = Buffer.alloc(gpsAt + 2 + 12 + 4);
  out.write(le ? 'II' : 'MM', 0, 'latin1'); out[w16](42, 2); out[w32](8, 4); out[w16](3, 8);
  const entry = (i, tag, type, count, value) => {
    const at = 10 + i * 12; out[w16](tag, at); out[w16](type, at + 2); out[w32](count, at + 4); value(at + 8);
  };
  entry(0, 0x010e, 2, text.length, at => out[w32](textAt, at));
  entry(1, 0x0112, 3, 1, at => out[w16](orientation, at));
  entry(2, 0x8825, 4, 1, at => out[w32](gpsAt, at));
  text.copy(out, textAt);
  out[w16](1, gpsAt); out[w16](1, gpsAt + 2); out[w16](2, gpsAt + 4); out[w32](2, gpsAt + 6); out.write('N\0', gpsAt + 10, 'latin1');
  return out;
}
const u16 = n => Buffer.from([n >> 8, n & 255]);
const segment = (marker, body) => Buffer.concat([Buffer.from([0xff, marker]), u16(body.length + 2), body]);
// Stuffed FF00, a restart marker and a fill byte before the next marker.
const SCAN = Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0x78, 0xff]);
function jpeg({ width = 640, height = 480, orientation = 6, progressive = false } = {}) {
  const sof = segment(progressive ? 0xc2 : 0xc0, Buffer.from([8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0]));
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from('JFIF\0\x01\x02\0\0\x01\0\x01\0\0', 'latin1')),
    segment(0xe0, Buffer.from('JFXX\0\x10THUMB_SECRET', 'latin1')),
    segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff({ orientation, secret: 'GPS_SECRET_EXIF' })])),
    segment(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x>XMP_SECRET</x>', 'latin1')),
    segment(0xed, Buffer.from('Photoshop 3.0\0IPTC_SECRET', 'latin1')),
    segment(0xe2, Buffer.from('MPF\0THUMB_SECRET', 'latin1')),
    segment(0xe2, Buffer.from('ICC_PROFILE\0\x01\x01profile', 'latin1')),
    segment(0xee, Buffer.from('Adobe\0\x64\0\0\0\0\x01', 'latin1')),
    segment(0xfe, Buffer.from('COMMENT_SECRET', 'latin1')),
    segment(0xdb, Buffer.alloc(65, 1)), sof, segment(0xc4, Buffer.alloc(20, 2)),
    segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), SCAN,
    ...(progressive ? [segment(0xfe, Buffer.from('COMMENT_SECRET between scans', 'latin1')),
      segment(0xc4, Buffer.alloc(20, 3)), segment(0xda, Buffer.from([1, 1, 0, 1, 63, 0])), SCAN] : []),
    Buffer.from([0xff, 0xd9]), Buffer.from('TRAILER_SECRET', 'latin1'),
  ]);
}
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = data => { let c = ~0; for (const byte of data) c = CRC[(c ^ byte) & 255] ^ (c >>> 8); return (~c) >>> 0; };
function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
const RAW = Buffer.concat(Array.from({ length: 40 }, (_, y) => Buffer.concat([Buffer.from([0]),
  Buffer.from(Array.from({ length: 40 * 4 }, (_, x) => (x * 7 + y * 13) & 255))])));
function png({ orientation = 3 } = {}) {
  const header = Buffer.alloc(13); header.writeUInt32BE(40, 0); header.writeUInt32BE(40, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header),
    pngChunk('eXIf', tiff({ orientation, secret: 'GPS_SECRET_PNG', le: true })),
    pngChunk('tEXt', Buffer.from('Comment\0TEXT_SECRET', 'latin1')), pngChunk('tIME', Buffer.alloc(7, 1)),
    pngChunk('zzZz', Buffer.from('UNKNOWN_SECRET', 'latin1')), pngChunk('IDAT', zlib.deflateSync(RAW)),
    pngChunk('IEND', Buffer.alloc(0)), Buffer.from('TRAILER_SECRET', 'latin1')]);
}
function riff(fourcc, payload) {
  const out = Buffer.alloc(8 + payload.length + (payload.length & 1));
  out.write(fourcc, 0, 'latin1'); out.writeUInt32LE(payload.length, 4); payload.copy(out, 8);
  return out;
}
function webp({ orientation = 8 } = {}) {
  const vp8x = Buffer.alloc(10); vp8x[0] = 0x20 | 0x10 | 0x08 | 0x04; vp8x.writeUIntLE(639, 4, 3); vp8x.writeUIntLE(479, 7, 3);
  const vp8l = Buffer.alloc(5); vp8l[0] = 0x2f; vp8l.writeUInt32LE((639 & 16383) | ((479 & 16383) << 14), 1);
  const body = Buffer.concat([riff('VP8X', vp8x), riff('ICCP', Buffer.from('profile', 'latin1')), riff('VP8L', vp8l),
    riff('EXIF', Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff({ orientation, secret: 'GPS_SECRET_WEBP' })])),
    riff('XMP ', Buffer.from('<x>XMP_SECRET</x>', 'latin1')), riff('ZZZZ', Buffer.from('UNKNOWN_SECRET', 'latin1'))]);
  const header = Buffer.alloc(12); header.write('RIFF', 0, 'latin1'); header.writeUInt32LE(body.length + 4, 4); header.write('WEBP', 8, 'latin1');
  return Buffer.concat([header, body]);
}
function jpegSegments(data) {
  const found = [];
  for (let offset = 2; offset + 2 <= data.length && data[offset] === 0xff;) {
    const marker = data[offset + 1];
    if (marker === 0xd9) { found.push({ marker }); break; }
    const end = offset + 2 + data.readUInt16BE(offset + 2);
    found.push({ marker, body: data.subarray(offset + 4, end) });
    offset = end;
    if (marker === 0xda) { while (!(data[offset] === 0xff && ![0, 0xff].includes(data[offset + 1]) && !(data[offset + 1] >= 0xd0 && data[offset + 1] <= 0xd7))) offset++; }
  }
  return found;
}
function pngChunks(data) {
  const found = [];
  for (let offset = 8; offset < data.length;) {
    const length = data.readUInt32BE(offset), type = data.toString('latin1', offset + 4, offset + 8);
    assert.equal(data.readUInt32BE(offset + 8 + length), crc(data.subarray(offset + 4, offset + 8 + length)), `${type} CRC`);
    found.push({ type, data: data.subarray(offset + 8, offset + 8 + length) }); offset += 12 + length;
  }
  return found;
}

test('JPEG metadata, thumbnails, comments and trailer are removed; orientation, tables and scans survive', () => {
  for (const progressive of [false, true]) {
    const source = jpeg({ progressive });
    const out = stripImageMetadata(source);
    assert.doesNotMatch(out.toString('latin1'), SECRETS);
    assert.deepEqual(imageDetails(out), { extension: 'jpg', width: 640, height: 480 });
    const kept = jpegSegments(out).map(({ marker }) => marker.toString(16));
    assert.deepEqual(kept, ['e0', 'e1', 'e2', 'ee', 'db', progressive ? 'c2' : 'c0', 'c4', 'da',
      ...(progressive ? ['c4', 'da'] : []), 'd9']);
    const exif = jpegSegments(out).find(({ marker }) => marker === 0xe1).body;
    assert.equal(exif.toString('latin1', 0, 6), 'Exif\0\0');
    assert.equal(exifOrientation(exif.subarray(6)), 6);
    assert.equal(exif.length, 6 + 26, 'only the minimal orientation IFD is carried');
    // Entropy-coded scan bytes (stuffing, restart marker and fill) are byte-identical.
    assert.ok(out.includes(SCAN));
    assert.equal(out.subarray(-2).toString('hex'), 'ffd9');
  }
  const upright = stripImageMetadata(jpeg({ orientation: 1 }));
  assert.equal(jpegSegments(upright).some(({ marker }) => marker === 0xe1), false, 'default orientation needs no EXIF');
  assert.throws(() => stripImageMetadata(Buffer.concat([jpeg().subarray(0, 40), Buffer.from([0x12, 0x34])])), /cấu trúc|định dạng/);
});

test('PNG drops eXIf/text/time/unknown ancillary chunks, keeps decodable pixels and a minimal orientation', () => {
  const out = stripImageMetadata(png());
  assert.doesNotMatch(out.toString('latin1'), SECRETS);
  const chunks = pngChunks(out);
  assert.deepEqual(chunks.map(({ type }) => type), ['IHDR', 'eXIf', 'IDAT', 'IEND']);
  assert.equal(exifOrientation(chunks[1].data), 3);
  assert.deepEqual(zlib.inflateSync(chunks[2].data), RAW, 'pixels decode to the original scanlines');
  assert.deepEqual(imageDetails(out), { extension: 'png', width: 40, height: 40 });
  assert.deepEqual(pngChunks(stripImageMetadata(png({ orientation: 1 }))).map(({ type }) => type), ['IHDR', 'IDAT', 'IEND']);
});

test('WebP drops EXIF/XMP/unknown chunks, fixes VP8X flags and RIFF size, keeps orientation only', () => {
  const out = stripImageMetadata(webp());
  assert.doesNotMatch(out.toString('latin1'), SECRETS);
  assert.equal(out.readUInt32LE(4), out.length - 8);
  const chunks = [];
  for (let offset = 12; offset < out.length;) {
    const size = out.readUInt32LE(offset + 4);
    chunks.push({ fourcc: out.toString('latin1', offset, offset + 4), payload: out.subarray(offset + 8, offset + 8 + size) });
    offset += 8 + size + (size & 1);
  }
  assert.deepEqual(chunks.map(({ fourcc }) => fourcc), ['VP8X', 'ICCP', 'VP8L', 'EXIF']);
  assert.equal(chunks[0].payload[0], 0x20 | 0x10 | 0x08, 'XMP flag cleared, EXIF flag kept for orientation');
  assert.equal(exifOrientation(chunks[3].payload), 8);
  assert.deepEqual(imageDetails(out), { extension: 'webp', width: 640, height: 480 });
  const upright = stripImageMetadata(webp({ orientation: 1 }));
  assert.equal(upright[20] & 0x0c, 0); assert.doesNotMatch(upright.toString('latin1'), /EXIF/);
});

test('photo loader maps failures to closed codes and never contacts a non-CDN host', async () => {
  const calls = [];
  const fetchImpl = respond => async url => { calls.push(url); return respond(url); };
  const image = body => () => new Response(body, { headers: { 'content-type': 'image/jpeg' } });
  const ok = await loadNativePhoto(['https://photo-stal.zdn.vn/a.jpg'], { fetchImpl: fetchImpl(image(jpeg())) });
  assert.equal(ok.mime, 'image/jpeg'); assert.equal(ok.width, 640); assert.equal(ok.height, 480);
  assert.equal(ok.sha256, createHash('sha256').update(ok.bytes).digest('hex'));
  assert.doesNotMatch(ok.bytes.toString('latin1'), SECRETS);
  const cases = [
    ['expired', () => new Response(null, { status: 404 })],
    ['download_failed', () => new Response('<html>', { headers: { 'content-type': 'text/html' } })],
    ['too_large', () => new Response('x', { headers: { 'content-length': String(11 * 1024 * 1024) } })],
    ['not_image', image(Buffer.from('GIF89a not accepted'))],
    ['bad_dimensions', image(jpeg({ width: 16, height: 16 }))],
    ['bad_dimensions', image(jpeg({ width: 8000, height: 6000 }))], // 48 MP: each side fine, total over 40 MP
    ['download_failed', () => new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/x' } })],
  ];
  for (const [code, respond] of cases) {
    await assert.rejects(loadNativePhoto(['https://photo-stal.zdn.vn/a.jpg'], { fetchImpl: fetchImpl(respond) }), error => error.code === code, code);
  }
  calls.length = 0;
  await assert.rejects(loadNativePhoto(['https://evil.test/a.jpg', 'http://photo.zdn.vn/a.jpg'], { fetchImpl: fetchImpl(image(jpeg())) }),
    error => error.code === 'download_failed');
  assert.deepEqual(calls, [], 'no request to a host outside the Zalo CDN allowlist');
  // hd → rawUrl → href: the first candidate on the allowlist is the one fetched.
  await loadNativePhoto(['https://evil.test/hd.jpg', 'https://photo-stal.zdn.vn/raw.jpg'], { fetchImpl: fetchImpl(image(jpeg())) });
  assert.deepEqual(calls, ['https://photo-stal.zdn.vn/raw.jpg']);
});

// ── Bridge ──
const channel = { accountId: '11111111-1111-4111-8111-111111111111', ownUid: '100', pairedUid: '200', mainUid: '200',
  profile: 'personal-fixture', generation: '22222222-2222-4222-8222-222222222222', token: 'hzn_' + 'a'.repeat(64) };
const ACCEPT = ['photo', 'notice'];
async function fixture(t, { config: supplied, media: limits, serve, profile = channel.profile, transcribeOwnerVoice, registerStatementOrder,
  registerStatementDraft, confirmStatement } = {}) {
  const root = supplied?.stateRoot || fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-native-media-'));
  const config = supplied || { stateRoot: root, channels: [{ ...channel, profile }] };
  const clock = { at: Date.now() };
  const calls = [], faults = [];
  const fetchMedia = async url => {
    calls.push(url);
    const respond = serve?.(url);
    return respond ? respond() : new Response(jpeg(), { headers: { 'content-type': 'image/jpeg' } });
  };
  const bridge = createNativeBridge({ config, now: () => clock.at, fetchMedia, media: limits, transcribeOwnerVoice, onFault: code => faults.push(code) });
  const session = bridge.attach({ accountId: channel.accountId, ownUid: '100', isActive: () => true, registerStatementOrder, registerStatementDraft, confirmStatement,
    api: { sendMessage: async () => ({ message: { msgId: 987654 }, attachment: [] }) } });
  const url = await bridge.listen(0);
  t.after(async () => { await bridge.close(); if (!supplied) fs.rmSync(root, { recursive: true, force: true }); });
  async function raw(route, body, token = channel.token) {
    return fetch(url + route, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  }
  async function request(route, body, token) {
    const response = await raw(route, body, token);
    return { status: response.status, data: await response.json() };
  }
  const receive = (accept = ACCEPT) => request('/v1/receive', accept ? { generation: channel.generation, accept } : { generation: channel.generation });
  const ack = (eventId, status = 'accepted') => request('/v1/ack', { generation: channel.generation, eventId, status });
  const media = (eventId, index = 0, token) => raw('/v1/media', { generation: channel.generation, eventId, index }, token);
  const flush = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };
  const advance = ms => { clock.at += ms; };
  const journal = () => createNativeJournal(config.stateRoot, channel).values('inbound');
  return { bridge, config, session, clock, calls, faults, raw, request, receive, ack, media, flush, advance, journal };
}
const base = (f, data) => ({ type: 0, isSelf: false, threadId: '200', data: { uidFrom: '200', idTo: '100', ts: String(f.clock.at), ...data } });
const photo = (f, msgId, { caption = '', layout, url = `https://photo-stal.zdn.vn/${msgId}.jpg`, extra = {} } = {}) => base(f, {
  msgType: 'chat.photo', msgId, ...extra,
  content: { title: caption, description: '', href: url, thumb: url, childnumber: 0, action: 'recommened.link', type: '',
    params: JSON.stringify({ hd: url, rawUrl: url, width: 640, height: 480 }) },
  ...(layout ? { extraData: JSON.stringify({ groupMediaMsg: { groupLayoutId: layout } }) } : {}) });
const text = (f, msgId, content) => base(f, { msgType: 'webchat', msgId, content });
const file = (f, msgId, msgType = 'share.file') => base(f, { msgType, msgId, content: { title: 'private-name.pdf', href: 'https://f.zdn.vn/x' } });
// zca-js@2.2.0 dist/apis/sendMessage.js carries both numeric frame counters
// alongside groupLayoutId. extraData alone is also observed on incoming photos.
const albumFrame = (layout, idInGroup, totalItemInGroup = 2) => ({ layout, extra: {
  groupLayoutId: layout, isGroupLayout: 1, idInGroup, totalItemInGroup,
} });

test('voice bytes travel from an allowed CDN to the worker project only while the source is active', async () => {
  const env = { SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co', HERMES_OWNER_VOICE_TOKEN: 'a'.repeat(64), HERMES_OWNER_VOICE_MODEL: 'elevenlabs/scribe-v2' };
  const cdn = 'https://f.zdn.vn/fixture', audio = Buffer.from('00000018667479704d344120', 'hex');
  let calls = 0;
  const transcribe = ownerVoiceTranscriber(env, async (url, req) => {
    calls++;
    assert.equal(url.href, env.SUPABASE_URL + '/functions/v1/zalo-owner-voice');
    assert.deepEqual(req.body, audio);
    assert.equal(req.headers['x-audio-format'], 'm4a');
    assert.equal(req.headers['x-stt-model'], env.HERMES_OWNER_VOICE_MODEL);
    assert.equal(req.redirect, 'error');
    return Response.json({ text: 'Phòng B07' });
  });
  const download = async (url, opts) => {
    assert.equal(url, cdn); assert.equal(opts.headers, undefined);
    return new Response(audio);
  };
  assert.equal(ownerVoiceTranscriber({}), null);
  await assert.rejects(transcribe('https://other.test/file', download, () => true));
  await assert.rejects(transcribe(cdn, download, () => false));
  await assert.rejects(transcribe(cdn, async () => new Response('not a voice note'), () => true));
  assert.equal(calls, 0);
  assert.equal(await transcribe(cdn, download, () => true), 'Phòng B07');
  assert.equal(calls, 1);
});

test('only original voice in the paired owner DM is transcribed once and delivered as text', async t => {
  let count = 0;
  const transcribeOwnerVoice = async () => { count++; return '/stop\nPhòng 302'; };
  const f = await fixture(t, { profile: 'owner', transcribeOwnerVoice });
  const v = file(f, 'recording', 'chat.voice');
  await f.receive();
  for (const event of [{ ...v, type: 1 }, { ...v, isSelf: true }, { ...v, threadId: '400' },
    { ...v, data: { ...v.data, uidFrom: '500' } }, { ...v, data: { ...v.data, quote: {} } },
    { ...v, data: { ...v.data, isForward: true } }, { ...v, data: { ...v.data, ts: 1 } }]) {
    await f.session.capture(event);
  }
  assert.equal(count, 0);
  // A forwarded notice has its own Zalo message ID in production.
  const fresh = file(f, 'fresh-recording', 'chat.voice');
  await Promise.all([f.session.capture(fresh), f.session.capture(fresh)]);
  assert.equal(count, 1);
  let event = (await f.receive()).data.event;
  if (event.notice) { await f.ack(event.id); event = (await f.receive()).data.event; }
  assert.equal(event.text, '[Bản chép tin nhắn thoại riêng trên Zalo]\n/stop Phòng 302');
  await f.ack(event.id);
  await f.session.capture(fresh);
  assert.equal(count, 1);
  assert.equal((await f.receive()).data.status, 'empty');
  const other = await fixture(t, { transcribeOwnerVoice });
  await other.receive();
  await other.session.capture(file(other, 'other', 'chat.voice'));
  assert.equal(count, 1);
  assert.equal((await other.receive()).data.event.notice, 'voice');
});

test('a slow voice holds later voice and text in arrival order; a typed gateway command still works', async t => {
  let done, calls = 0;
  const first = new Promise(resolve => { done = resolve; });
  const f = await fixture(t, { profile: 'owner', transcribeOwnerVoice: async () => ++calls === 1 ? first : 'lời thứ hai' });
  const pending = f.session.capture(file(f, 'slow', 'chat.voice'));
  await f.session.capture(file(f, 'later', 'chat.voice'));
  await f.session.capture(text(f, 'correction', 'đính chính'));
  assert.equal((await f.receive()).data.status, 'empty');
  await f.session.capture(text(f, 'stop', '/stop'));
  const stop = (await f.receive()).data.event;
  assert.equal(stop.messageId, 'stop');
  await f.ack(stop.id);
  done('lời đầu'); await pending;
  for (const expected of ['slow', 'later', 'correction']) {
    const event = (await f.receive()).data.event;
    assert.equal(event.messageId, expected); await f.ack(event.id);
  }
});

test('photos reach only an adapter that declared them; text-only adapters behave exactly as before', async t => {
  const f = await fixture(t);
  await f.receive(null);
  assert.equal(await f.session.capture(photo(f, 'p0', { caption: 'chi 350k' })), true, 'private photo never reaches the CRM inbox path');
  await f.flush(); f.advance(5000);
  assert.equal((await f.receive(null)).data.status, 'empty');
  assert.deepEqual(f.calls, [], 'undeclared photos are swallowed without any download');
  assert.deepEqual(f.faults, ['native_photo_dropped:not_declared']);
  await f.session.capture(text(f, 't0', 'Phòng trống'));
  const plain = (await f.receive()).data.event;
  assert.deepEqual(Object.keys(plain).sort(), ['id', 'messageId', 'senderUid', 'sentAt', 'text'], 'text envelope is unchanged');
  assert.equal((await f.request('/v1/receive', { generation: channel.generation, accept: ['photo', 'video'] })).status, 400);
  assert.equal((await f.request('/v1/receive', { generation: channel.generation, accept: ['photo', 'photo'] })).status, 400);
});

const orderCaption = 'Lập tất cả phiếu chi theo bảng kê này, gắn cả hai ảnh vào từng phiếu.';
const orderId = '33333333-3333-4333-8333-333333333333';
const statementMedia = url => () => new Response(jpeg({ width: String(url).includes('second') ? 641 : 640 }), { headers: { 'content-type': 'image/jpeg' } });

test('statement order accepts direct full Vietnamese instructions, not quotations, subsets or questions', () => {
  for (const caption of [orderCaption, 'Tạo phiếu chi', 'Lập phiếu chi cho bảng này', 'Làm phiếu chi giúp anh', 'Tạo hết phiếu chi, gắn 2 ảnh',
    'kèm hai hình này vào tất cả phiếu chi ở trên và tạo phiếu chi', 'Tạo phiếu chi theo bảng kê này',
    'Tạo hết phiếu chi theo bảng kê và đính 2 ảnh vào từng phiếu!', 'Lam phieu chi tu bang ke nay'])
    assert.equal(isDirectExpenseStatementOrder(caption), true, caption);
  for (const caption of [orderCaption + ' Nhưng khoan ghi.', 'Bạn tạo phiếu chi từ bảng kê này được không?', 'Tạo phiếu chi từ bảng kê này trừ dòng 6.',
    'Tạo phiếu chi cho dòng 2', 'Kèm hai hình này vào tất cả phiếu chi ở trên', 'Gắn 2 ảnh vào phiếu chi', 'Tạo phiếu chi chưa?',
    'Nếu tạo phiếu chi thì sao', 'Đừng tạo phiếu chi', 'Chưa tạo phiếu chi', 'Anh bảo là tạo phiếu chi',
    'Tạo phiếu chi, gắn 2 ảnh vào phòng 202', 'Xem trước bảng kê', '“Tạo phiếu chi từ bảng kê này”',
    'Tạo phiếu chi từ bảng kê này\nĐợi duyệt']) assert.equal(isDirectExpenseStatementOrder(caption), false);
});

test('paired direct album registers actual photo bytes and caption with the authenticated worker lease, once across restart', async t => {
  const observed = [];
  const registrar = async order => { observed.push(order); return orderId; };
  const f = await fixture(t, { serve: statementMedia, registerStatementOrder: registrar });
  await f.receive();
  await f.session.capture(photo(f, 'first', albumFrame('sheet', 0)));
  await f.session.capture(photo(f, 'second', { ...albumFrame('sheet', 1), caption: orderCaption }));
  await f.flush(); f.advance(3000);
  const { event } = (await f.receive()).data;
  assert.equal(event.statementOrderId, orderId);
  assert.equal(observed.length, 1);
  assert.deepEqual(observed[0], { senderUid: channel.pairedUid, providerMessageId: 'second', text: orderCaption,
    sentAt: event.sentAt, photos: event.media.map(({ sha256, mime, bytes }) => ({ sha256, mime, bytes })) });
  assert.equal(new Set(observed[0].photos.map(row => row.sha256)).size, 2);
  let wire;
  const sb = { rpc(name, args) {
    wire = { name, args }; return { abortSignal: async () => ({ data: { orderId }, error: null }) };
  } };
  assert.equal(await registerZaloStatementOrder(sb, channel.accountId, null, observed[0]), null);
  assert.equal(wire, undefined);
  const source = { instanceId: 'source-instance', generation: 'source-generation' };
  assert.equal(await registerZaloStatementOrder(sb, channel.accountId, source, observed[0]), orderId);
  assert.deepEqual(wire, { name: 'hermes_zalo_expense_statement_order_v1', args: {
    p_account: channel.accountId, p_instance: source.instanceId, p_generation: source.generation, p_sender: channel.pairedUid,
    p_message: 'second', p_sent_ms: event.sentAt, p_confirmation: orderCaption, p_photos: observed[0].photos,
  } });
  assert.equal((await f.request('/v1/statement', { generation: channel.generation, text: orderCaption })).status, 400);
  await f.ack(event.id);
  await f.bridge.close();
  const restart = await fixture(t, { config: f.config, serve: statementMedia, registerStatementOrder: registrar });
  await restart.receive();
  await restart.session.capture(photo(restart, 'first', albumFrame('sheet', 0)));
  await restart.session.capture(photo(restart, 'second', { ...albumFrame('sheet', 1), caption: 'Tạo phiếu chi từ bảng kê này' }));
  await restart.flush(); restart.advance(3000);
  assert.equal((await restart.receive()).data.status, 'empty');
  assert.equal(observed.length, 1);
});

test('coalesced text, forwarded captions, mixed albums, missing or duplicate images never grant a statement order', async t => {
  for (const variant of ['follow-up', 'forwarded', 'mixed', 'unkeyed', 'one', 'same', 'failed', 'negated', 'changed']) {
    const calls = [];
    const serve = url => variant === 'failed' && String(url).includes('second') ? () => new Response(null, { status: 404 })
      : statementMedia(variant === 'same' ? 'first' : url);
    const f = await fixture(t, { serve, registerStatementOrder: async order => { calls.push(order); return orderId; } });
    await f.receive();
    const caption = variant === 'follow-up' ? '' : variant === 'negated' ? orderCaption + ' Khoan ghi.' : orderCaption;
    const first = albumFrame(variant === 'unkeyed' ? undefined : 'A', 0);
    if (variant === 'forwarded') first.extra.fw = true;
    await f.session.capture(photo(f, 'first', { ...first, caption }));
    if (variant !== 'one') await f.session.capture(photo(f, 'second', albumFrame(variant === 'unkeyed' ? undefined : variant === 'mixed' ? 'B' : 'A', 1)));
    if (variant === 'follow-up' || variant === 'changed') await f.session.capture(text(f, 'command2', variant === 'follow-up' ? orderCaption : 'khoan ghi'));
    await f.flush(); f.advance(3000);
    const { event } = (await f.receive()).data;
    assert.ok(event, variant); assert.equal(event.statementOrderId, undefined, variant); assert.deepEqual(calls, [], variant);
  }
});

test('only two declared complementary frames authorize captions, pending replies or later album replies', async t => {
  const layout = '1756181928641';
  const frames = [
    ['third late', albumFrame(layout, 0, 3), albumFrame(layout, 1, 3)],
    ['layout alone', { layout }, { layout }],
    ['missing index', albumFrame(layout, 0), { layout, extra: { totalItemInGroup: 2 } }],
    ['missing total', { layout, extra: { idInGroup: 0 } }, albumFrame(layout, 1)],
    ['duplicate index', albumFrame(layout, 0), albumFrame(layout, 0)],
    ['out-of-range index', albumFrame(layout, 1), albumFrame(layout, 2)],
    ['duplicate ID', albumFrame(layout, 0), albumFrame(layout, 1)],
    ['conflicting repeat of same ID', albumFrame(layout, 0), albumFrame(layout, 1)],
    ['inconsistent total', albumFrame(layout, 0, 3), albumFrame(layout, 1)],
    ['invalid total', albumFrame(layout, 0, '2 photos'), albumFrame(layout, 1)],
    ['invalid group flag', albumFrame(layout, 0), { layout, extra: { ...albumFrame(layout, 1).extra, isGroupLayout: 0 } }],
    ['embedded counters alone', { layout }, { layout }],
    ['disagreeing embedded count', albumFrame(layout, 0), albumFrame(layout, 1)],
    ['wrong layout', albumFrame(layout, 0), { layout, extra: { ...albumFrame('other', 1).extra } }],
  ];
  for (const [variant, a, b] of frames) for (const mode of ['caption', 'pending', 'cached']) {
    const calls = [];
    const f = await fixture(t, { serve: statementMedia, registerStatementOrder: async order => { calls.push(order); return orderId; } });
    await f.receive();
    const reply = text(f, '103', orderCaption);
    reply.data.quote = { ownerId: channel.pairedUid, globalMsgId: '101', ts: f.clock.at };
    const first = photo(f, '101', { ...a, caption: mode === 'caption' ? orderCaption : '' });
    const second = photo(f, variant === 'duplicate ID' ? '101' : '102', { ...b, url: 'https://photo-stal.zdn.vn/second.jpg' });
    if (variant === 'embedded counters alone') {
      for (const [index, message] of [first, second].entries()) message.data.content.params = JSON.stringify(albumFrame(layout, index).extra);
    }
    if (variant === 'disagreeing embedded count') second.data.content.params = JSON.stringify(albumFrame(layout, 1, 3).extra);
    await f.session.capture(first);
    if (variant === 'conflicting repeat of same ID') await f.session.capture(photo(f, '101', b));
    await f.session.capture(second);
    if (mode === 'pending') await f.session.capture(reply);
    await f.flush(); f.advance(31000);
    const { event } = (await f.receive()).data, context = variant + ' ' + mode;
    assert.ok(event, context);
    assert.equal(event.statementOrderId, undefined, context);
    assert.equal(event.statementAlbum, undefined, context);
    await f.ack(event.id);
    if (mode === 'cached') {
      await f.session.capture(reply);
      assert.equal((await f.receive()).data.event.statementOrderId, undefined, context);
    }
    if (variant === 'third late') {
      await f.session.capture(photo(f, '104', { ...albumFrame(layout, 2, 3), caption: orderCaption }));
      await f.flush(); f.advance(3100);
      assert.equal((await f.receive()).data.event.statementOrderId, undefined);
    }
    assert.equal(calls.length, 0, context);
  }
});

test('the same caption repeated on provider album frames registers one order; different captions register none', async t => {
  for (const secondCaption of [orderCaption, 'Tạo phiếu chi']) {
    const calls = [];
    const f = await fixture(t, { serve: statementMedia, registerStatementOrder: async order => { calls.push(order); return orderId; } });
    await f.receive();
    await f.session.capture(photo(f, 'first', { ...albumFrame('same-album', 1), caption: orderCaption }));
    await f.session.capture(photo(f, 'second', { ...albumFrame('same-album', 0), caption: secondCaption }));
    await f.flush(); f.advance(3000);
    const { event } = (await f.receive()).data;
    assert.equal(event.statementOrderId, secondCaption === orderCaption ? orderId : undefined);
    if (secondCaption === orderCaption) assert.equal(event.text, orderCaption);
    assert.deepEqual(calls.map(order => order.providerMessageId), secondCaption === orderCaption ? ['first'] : []);
  }
});

test('a direct reply uses the actual author, ID and timestamp of its pending album, never the quoted body', async t => {
  for (const variant of ['match', 'other-author', 'other-id', 'other-time', 'unsafe-id', 'quote-only', 'forwarded']) {
    const calls = [];
    const f = await fixture(t, { serve: statementMedia, registerStatementOrder: async order => { calls.push(order); return orderId; } });
    await f.receive();
    const originalAt = f.clock.at;
    await f.session.capture(photo(f, '101', albumFrame('L1', 0)));
    await f.session.capture(photo(f, '102', { ...albumFrame('L1', 1), url: 'https://photo-stal.zdn.vn/second.jpg' }));
    f.advance(10);
    const reply = text(f, '103', variant === 'quote-only' ? 'Xem bảng thôi' : orderCaption);
    reply.data.quote = { ownerId: variant === 'other-author' ? '201' : '200', ts: originalAt + (variant === 'other-time' ? 1 : 0),
      globalMsgId: variant === 'other-id' ? 104 : variant === 'unsafe-id' ? Number.MAX_SAFE_INTEGER + 1 : 101, msg: orderCaption };
    if (variant === 'forwarded') reply.data.fw = true;
    await f.session.capture(reply); await f.flush(); f.advance(3000);
    const { event } = (await f.receive()).data;
    assert.ok(event, variant);
    if (variant === 'match') {
      assert.equal(event.statementOrderId, orderId); assert.equal(calls.length, 1);
      assert.deepEqual([calls[0].providerMessageId, calls[0].sentAt, calls[0].text], ['103', originalAt + 10, orderCaption]);
    } else { assert.equal(event.statementOrderId, undefined, variant); assert.deepEqual(calls, [], variant); }
  }
});

test('a reply after ACK and restart restores only the confirmed album manifest once; expired or rejected receipts cannot authorize', async t => {
  for (const variant of ['restart', 'expired', 'rejected', 'legacy manifest', 'repeated manifest slot', 'repeated manifest ID']) {
    const calls = [], registerStatementOrder = async order => { calls.push(order); return orderId; };
    const initial = await fixture(t, { serve: statementMedia, registerStatementOrder });
    await initial.receive();
    const timestamp = initial.clock.at;
    await initial.session.capture(photo(initial, '101', albumFrame('L1', 0)));
    await initial.session.capture(photo(initial, '102', { ...albumFrame('L1', 1), url: 'https://photo-stal.zdn.vn/second.jpg' }));
    await initial.flush(); initial.advance(31000);
    const { event: album } = (await initial.receive()).data;
    assert.equal(album.statementAlbum, true); assert.equal(album.statementOrderId, undefined);
    const refs = ['zimg_' + 'a'.repeat(32), 'zimg_' + 'b'.repeat(32)];
    await initial.request('/v1/ack', { generation: channel.generation, eventId: album.id,
      status: variant === 'rejected' ? 'rejected' : 'accepted', statementPhotoRefs: refs });
    await initial.bridge.close();
    if (variant.includes('manifest')) {
      const journal = createNativeJournal(initial.config.stateRoot, channel), anchor = journal.get('inbound', album.id);
      const rows = JSON.parse(anchor.text.slice('native.expense.album.v2 '.length));
      if (variant === 'repeated manifest slot') rows[1].idInGroup = rows[0].idInGroup;
      if (variant === 'repeated manifest ID') rows[1].messageId = rows[0].messageId;
      const version = variant === 'legacy manifest' ? 1 : 2;
      const manifest = `native.expense.album.v${version} ` + JSON.stringify(rows);
      journal.update('inbound', anchor.id, { ...anchor, text: manifest, digest: nativeDigest([anchor.messageId, anchor.sentAt, manifest]) });
    }
    const f = await fixture(t, { config: initial.config, serve: statementMedia, registerStatementOrder });
    if (variant === 'expired') f.advance(24 * 3600_000 + 1);
    await f.receive();
    async function reply(msgId) {
      const msg = text(f, msgId, orderCaption);
      msg.data.quote = { ownerId: channel.pairedUid, globalMsgId: '102', ts: timestamp, msg: 'untrusted quote' };
      await f.session.capture(msg); return (await f.receive()).data.event;
    }
    const received = await reply('103');
    if (variant !== 'restart') {
      assert.equal(received.statementOrderId, undefined); assert.deepEqual(calls, []); continue;
    }
    assert.equal(received.statementOrderId, orderId);
    assert.deepEqual(received.statementCachedPhotos, album.media.map(({ sha256, mime, bytes }, index) =>
      ({ sha256, mime, bytes, photoRef: refs[index] })));
    assert.deepEqual(calls.map(item => item.providerMessageId), ['103']);
    await f.ack(received.id);
    assert.equal((await reply('104')).statementOrderId, undefined, 'a second real reply cannot create a second financial order for this album');
    assert.equal(calls.length, 1);
  }
});

// ── Đợt 3: đường lỏng (lệnh chờ xác nhận) và tin «ok» do worker ghi nhận ──
const draftId = '44444444-4444-4444-8444-444444444444';
const looseFixture = async (t, { draft = async () => draftId, confirm, order } = {}) => {
  const drafts = [], orders = [], confirms = [];
  const f = await fixture(t, { serve: statementMedia,
    registerStatementOrder: async value => { orders.push(value); return order === undefined ? orderId : order; },
    registerStatementDraft: async value => { drafts.push(value); return draft(value); },
    confirmStatement: async value => { confirms.push(value); return confirm ? confirm(value) : null; } });
  await f.receive();
  return { f, drafts, orders, confirms };
};
const album = async (f, captions = ['', '']) => {
  await f.session.capture(photo(f, '101', { ...albumFrame('L3', 0), caption: captions[0] }));
  f.advance(10);
  await f.session.capture(photo(f, '102', { ...albumFrame('L3', 1), caption: captions[1], url: 'https://photo-stal.zdn.vn/second.jpg' }));
  await f.flush();
};

test('Đợt 3: statement intent is a closed deterministic grammar; confirmations are a closed set of exact words', () => {
  // Ba câu dương bắt buộc của đề bài và các biến thể; câu đúng ngữ pháp đóng cũng là có ý.
  for (const sentence of ['lập giúp phiếu chi theo bảng kê này, hạng mục điện lạnh, kèm 2 hình', 'tạo phiếu chi theo ảnh nha',
    'làm phiếu chi bảng kê tháng này giúp anh', 'Lap phieu chi theo bang ke nay nhe', 'em lên phiếu chi từ bảng kê, ngày lập 03/12',
    'Ghi phiếu chi kèm 2 hình này', orderCaption, 'Tạo phiếu chi']) assert.equal(isExpenseStatementIntent(sentence), true, sentence);
  for (const sentence of ['ghi phiếu chi 350k', 'tạo phiếu chi 350k giúp anh', 'Bạn tạo phiếu chi từ bảng kê này được không?',
    'Đừng tạo phiếu chi theo bảng kê', 'dung tao phieu chi theo bang ke', 'khoan lập phiếu chi theo ảnh', 'chưa lập phiếu chi theo bảng kê',
    'ko tạo phiếu chi theo ảnh', 'lập phiếu chi theo bảng kê, đợi chút', 'nếu lập phiếu chi theo ảnh thì sao', 'tạo phiếu thu theo bảng kê',
    'xem giúp anh bảng kê này', '“Tạo phiếu chi từ bảng kê này”', 'lập phiếu chi theo bảng kê\nthôi khỏi', '', 'x'.repeat(2001)])
    assert.equal(isExpenseStatementIntent(sentence), false, sentence);
  assert.deepEqual(STATEMENT_CONFIRM_WORDS, ['ok', 'oke', 'okay', 'dong y', 'xac nhan', 'ghi di', 'lap di']);
  for (const reply of ['ok', 'OK', 'ok.', 'Oke!', 'okay', 'Đồng ý', 'dong y.', 'Xác nhận', 'xac nhan', 'Ghi đi', 'ghi di!', 'Lập đi', ' ok '])
    assert.equal(isStatementConfirmation(reply), true, reply);
  for (const reply of ['ok ạ', 'ok ghi 3 dòng', 'okk', 'ok, mà sửa dòng 2', 'không', 'ok?', 'ghi', 'ok\nok', ''])
    assert.equal(isStatementConfirmation(reply), false, reply);
});

test('Đợt 3 TC2: loose text typed BEFORE the album waits for it and becomes one awaiting-confirmation order, never a direct order', async t => {
  const { f, drafts, orders } = await looseFixture(t);
  await f.session.capture(text(f, 't1', 'tạo phiếu chi theo ảnh nha'));
  const typedAt = f.clock.at;
  f.advance(5000);
  assert.equal((await f.receive()).data.status, 'empty', 'the announced album is awaited');
  await album(f);
  f.advance(3000);
  const { event } = (await f.receive()).data;
  assert.equal(event.statementOrderId, draftId); assert.equal(event.statementConfirm, true);
  assert.equal(event.text, 'tạo phiếu chi theo ảnh nha'); assert.equal(event.media.length, 2); assert.equal(event.parts, 3);
  assert.equal(event.statementAlbum, undefined);
  assert.deepEqual(orders, [], 'loose text never reaches the direct order RPC');
  assert.equal(drafts.length, 1);
  assert.deepEqual(drafts[0], { senderUid: channel.pairedUid, providerMessageId: '102', sentAt: typedAt + 5010, text: 'tạo phiếu chi theo ảnh nha',
    photos: event.media.map(({ sha256, mime, bytes }) => ({ sha256, mime, bytes })), messages: [{ messageId: 't1', sentAt: typedAt }] });
  await f.ack(event.id);
  assert.ok(f.journal().every(record => record.status === 'accepted'));
});

test('Đợt 3 TC2: an intent text whose hold expires goes alone, and an album within five minutes still becomes a draft', async t => {
  for (const gap of [60_000, 301_000]) {
    const { f, drafts } = await looseFixture(t);
    await f.session.capture(text(f, 't1', 'làm phiếu chi bảng kê tháng này giúp anh'));
    f.advance(59_000);
    assert.equal((await f.receive()).data.status, 'empty');
    f.advance(1_000);
    const alone = (await f.receive()).data.event;
    assert.equal(alone.messageId, 't1'); assert.equal(alone.statementOrderId, undefined);
    await f.ack(alone.id);
    f.advance(gap - 60_000);
    assert.equal((await f.receive()).data.status, 'empty', 'the adapter keeps declaring photos');
    await album(f);
    f.advance(31_000);
    const { event } = (await f.receive()).data;
    if (gap <= 300_000) {
      assert.equal(event.statementOrderId, draftId); assert.equal(event.statementConfirm, true);
      assert.equal(event.text, 'làm phiếu chi bảng kê tháng này giúp anh');
      assert.deepEqual(drafts[0].messages.map(row => row.messageId), ['t1']);
    } else { assert.equal(event.statementOrderId, undefined); assert.deepEqual(drafts, []); }
  }
});

test('Đợt 3 TC3/TC4: loose text after the album or a loose caption with category and date becomes a draft carrying that text', async t => {
  const caption = 'Lập phiếu chi theo 2 hình này, hạng mục điện lạnh, ngày lập 03/12';
  for (const variant of ['after', 'caption', 'repeated caption', 'direct caption plus text']) {
    const { f, drafts, orders } = await looseFixture(t);
    if (variant === 'after') {
      await album(f); f.advance(5000);
      await f.session.capture(text(f, 't2', 'lập giúp phiếu chi theo bảng kê này, hạng mục điện lạnh, kèm 2 hình'));
    } else if (variant === 'direct caption plus text') {
      await album(f, ['', orderCaption]); f.advance(1000);
      await f.session.capture(text(f, 't2', 'kỳ tháng 11 nhé'));
    } else await album(f, variant === 'caption' ? ['', caption] : [caption, caption]);
    f.advance(3000);
    const { event } = (await f.receive()).data;
    assert.equal(event.statementOrderId, draftId, variant); assert.equal(event.statementConfirm, true, variant);
    assert.deepEqual(orders, [], variant);
    const expected = variant === 'after' ? 'lập giúp phiếu chi theo bảng kê này, hạng mục điện lạnh, kèm 2 hình'
      : variant === 'direct caption plus text' ? orderCaption + '\nkỳ tháng 11 nhé' : caption;
    assert.equal(event.text, expected, variant); assert.equal(drafts[0].text, expected, variant);
  }
});

test('Đợt 3 TC1: a direct caption still registers a direct order exactly as before', async t => {
  const { f, drafts, orders } = await looseFixture(t);
  await album(f, ['', orderCaption]);
  f.advance(3000);
  const { event } = (await f.receive()).data;
  assert.equal(event.statementOrderId, orderId); assert.equal(event.statementConfirm, undefined);
  assert.equal(orders.length, 1); assert.deepEqual(drafts, []);
});

test('Đợt 3 TC9: text without intent, negated, forwarded or quoted text with an album stays an ordinary event without an order', async t => {
  for (const variant of ['plain', 'negated', 'forwarded', 'one photo', 'before plain', 'draft refused']) {
    const { f, drafts, orders } = await looseFixture(t, { draft: async () => variant === 'draft refused' ? null : draftId });
    if (variant === 'before plain') {
      await f.session.capture(text(f, 't1', 'xem giúp anh bảng kê này'));
      f.advance(1000);
    }
    if (variant === 'one photo') {
      await f.session.capture(photo(f, '101', { caption: 'tạo phiếu chi theo ảnh nha' }));
      await f.flush();
    } else {
      await album(f);
      f.advance(1000);
      const follow = text(f, 't2', variant === 'negated' ? 'khoan lập phiếu chi theo ảnh' : variant === 'plain' ? 'xem giúp anh bảng này' : 'tạo phiếu chi theo ảnh nha');
      if (variant === 'forwarded') follow.data.fw = true;
      if (variant !== 'before plain') await f.session.capture(follow);
    }
    f.advance(31_000);
    let { event } = (await f.receive()).data;
    if (variant === 'before plain') {
      assert.equal(event.messageId, 't1', 'a text without intent still goes first and alone'); await f.ack(event.id);
      ({ event } = (await f.receive()).data);
    }
    assert.ok(event.media, variant); assert.equal(event.statementOrderId, undefined, variant); assert.equal(event.statementConfirm, undefined, variant);
    assert.deepEqual(orders, [], variant);
    assert.equal(drafts.length, variant === 'draft refused' ? 1 : 0, variant);
  }
});

test('Đợt 3 TC5/TC6: only a real, plain «ok» after a bot message (or replying to one) is passed to the consent RPC', async t => {
  const variants = ['next', 'reply', 'no bot message after', 'extra words', 'forwarded', 'reply to unknown', 'refused', 'duplicate'];
  for (const variant of variants) {
    const { f, confirms } = await looseFixture(t, { confirm: async () => variant === 'refused' ? null : draftId });
    await f.session.capture(text(f, 'u1', 'tạo phiếu chi theo ảnh nha'));
    const userAt = f.clock.at;
    f.advance(61_000);
    const first = (await f.receive()).data.event; await f.ack(first.id);
    f.advance(1000);
    const botAt = f.clock.at;
    if (variant !== 'no bot message after') {
      assert.equal((await f.request('/v1/send', { generation: channel.generation, requestId: 'preview-1', text: 'Bản xem trước … trả lời ok' })).data.status, 'sent');
    }
    f.advance(2000);
    const reply = text(f, 'ok1', variant === 'extra words' ? 'ok, mà sửa dòng 2' : 'OK.');
    if (variant === 'forwarded') reply.data.fw = true;
    if (variant === 'reply' || variant === 'reply to unknown') reply.data.quote = { ownerId: '100', globalMsgId: variant === 'reply' ? 987654 : 555, ts: botAt };
    await f.session.capture(reply);
    if (variant === 'duplicate') await f.session.capture(reply);
    const { event } = (await f.receive()).data;
    assert.equal(event.messageId, 'ok1', variant);
    const passed = ['next', 'reply', 'refused', 'duplicate'].includes(variant);
    assert.equal(confirms.length, !passed ? 0 : variant === 'duplicate' ? 2 : 1, variant);
    if (passed) {
      assert.deepEqual(confirms[0], { senderUid: channel.pairedUid, providerMessageId: 'ok1', sentAt: botAt + 2000, text: 'OK.',
        replyMs: variant === 'reply' ? botAt : null, previousMs: userAt, outboundMs: botAt }, variant);
    }
    const confirmed = passed && variant !== 'refused';
    assert.equal(event.statementOrderId, confirmed ? draftId : undefined, variant);
    assert.equal(event.statementConfirmed, confirmed ? true : undefined, variant);
    if (confirmed) assert.equal(event.text, 'OK.', variant);
    await f.ack(event.id);
    assert.equal((await f.receive()).data.status, 'empty', variant + ': one event per real message');
  }
});

test('Đợt 3: draft and consent RPC wrappers send only worker-observed facts to the service-role functions', async () => {
  const wires = [];
  const sb = { rpc(name, args) { wires.push({ name, args }); return { abortSignal: async () => ({ data: { orderId: draftId }, error: null }) }; } };
  const source = { instanceId: 'source-instance', generation: 'source-generation' };
  const draft = { senderUid: '200', providerMessageId: '102', sentAt: 5, text: 'tạo phiếu chi theo ảnh nha', photos: [], messages: [{ messageId: 't1', sentAt: 4 }] };
  assert.equal(await registerZaloStatementDraft(sb, channel.accountId, null, draft), null);
  assert.equal(await confirmZaloStatement(sb, channel.accountId, null, {}), null);
  assert.deepEqual(wires, []);
  assert.equal(await registerZaloStatementDraft(sb, channel.accountId, source, draft), draftId);
  assert.equal(await confirmZaloStatement(sb, channel.accountId, source, { senderUid: '200', providerMessageId: 'ok1', sentAt: 9, text: 'ok',
    replyMs: null, previousMs: 5, outboundMs: 7 }), draftId);
  assert.deepEqual(wires, [
    { name: 'hermes_zalo_expense_statement_draft_v1', args: { p_account: channel.accountId, p_instance: 'source-instance', p_generation: 'source-generation',
      p_sender: '200', p_message: '102', p_sent_ms: 5, p_text: draft.text, p_photos: [], p_messages: draft.messages } },
    { name: 'hermes_zalo_expense_statement_consent_v1', args: { p_account: channel.accountId, p_instance: 'source-instance', p_generation: 'source-generation',
      p_sender: '200', p_message: 'ok1', p_sent_ms: 9, p_text: 'ok', p_reply_ms: null, p_previous_ms: 5, p_outbound_ms: 7 } },
  ]);
  const failing = { rpc: () => ({ abortSignal: async () => ({ data: null, error: { message: 'x' } }) }) };
  await assert.rejects(confirmZaloStatement(failing, channel.accountId, source, {}), /native_statement_consent_unavailable/);
});

test('captioned photo becomes one event; bytes are served once, stripped, and journal keeps the old shape', async t => {
  const f = await fixture(t);
  await f.receive();
  await f.session.capture(photo(f, 'p1', { caption: 'chi 350k sửa vòi\u0007 201' }));
  await f.flush();
  assert.equal((await f.receive()).data.status, 'empty', 'album gap must pass first');
  f.advance(3000);
  const { data } = await f.receive();
  assert.equal(data.status, 'message');
  const { event } = data;
  assert.equal(event.text, 'chi 350k sửa vòi 201');
  assert.equal(event.parts, 1); assert.equal(event.messageId, 'p1'); assert.equal(event.senderUid, '200');
  assert.equal(event.media.length, 1);
  const [item] = event.media;
  assert.deepEqual(Object.keys(item).sort(), ['bytes', 'height', 'index', 'mime', 'sha256', 'width']);
  assert.equal(item.mime, 'image/jpeg'); assert.equal(item.width, 640);
  assert.doesNotMatch(JSON.stringify(data), /zdn\.vn|https?:/, 'no CDN URL leaves the worker');
  const bytes = Buffer.from(await (await f.media(event.id)).arrayBuffer());
  assert.equal(bytes.length, item.bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), item.sha256);
  assert.doesNotMatch(bytes.toString('latin1'), SECRETS, 'EXIF/GPS never leaves the worker');
  const head = await f.media(event.id);
  assert.equal(head.headers.get('x-media-sha256'), item.sha256); assert.equal(head.headers.get('x-media-type'), 'image/jpeg');
  assert.equal(head.headers.get('content-type'), 'application/octet-stream');
  const [record] = f.journal();
  assert.deepEqual(Object.keys(record).sort(), ['digest', 'dispatchedAt', 'id', 'messageId', 'senderUid', 'sentAt', 'status']);
  assert.equal(record.status, 'dispatch_unknown');
  assert.equal((await f.ack(event.id)).data.status, 'accepted');
  assert.equal((await f.media(event.id)).status, 404, 'bytes leave RAM at ack');
  assert.equal(f.journal()[0].status, 'accepted');
  assert.doesNotMatch(fs.readFileSync(path.join(f.config.stateRoot, fs.readdirSync(f.config.stateRoot)[0]), 'latin1'),
    /zdn|chi 350k|SECRET/, 'journal holds no URL, caption or bytes');
  assert.equal((await f.receive()).data.status, 'empty');
});

test('photo without caption waits for the typed command, merges it, and otherwise ripens after 30 seconds', async t => {
  const f = await fixture(t);
  await f.receive();
  await f.session.capture(photo(f, 'p1'));
  await f.flush(); f.advance(3000);
  assert.equal((await f.receive()).data.status, 'empty');
  f.advance(7000);
  await f.session.capture(text(f, 't1', 'ghi phiếu chi kèm ảnh này'));
  const merged = (await f.receive()).data.event;
  assert.equal(merged.text, 'ghi phiếu chi kèm ảnh này'); assert.equal(merged.parts, 2); assert.equal(merged.media.length, 1);
  assert.deepEqual(f.journal().map(record => [record.messageId, record.status]), [['t1', 'dispatch_unknown'], ['p1', 'dispatch_unknown']]);
  await f.ack(merged.id);
  const records = f.journal();
  assert.ok(records.every(record => record.status === 'accepted' && !('text' in record)), 'group ack covers the merged text');
  assert.equal((await f.receive()).data.status, 'empty');

  await f.session.capture(photo(f, 'p2'));
  await f.flush(); f.advance(29000);
  assert.equal((await f.receive()).data.status, 'empty');
  f.advance(1000);
  const alone = (await f.receive()).data.event;
  assert.equal(alone.text, undefined); assert.equal(alone.parts, 1);
});

test('text before a photo goes first and alone; text never waits for an unrelated later photo', async t => {
  const f = await fixture(t);
  await f.receive();
  await f.session.capture(text(f, 't1', 'ghi phiếu chi 350k'));
  f.advance(1000);
  await f.session.capture(photo(f, 'p1'));
  const first = (await f.receive()).data.event;
  assert.equal(first.text, 'ghi phiếu chi 350k'); assert.equal(first.media, undefined);
  await f.ack(first.id);
  await f.flush(); f.advance(30000);
  assert.equal((await f.receive()).data.event.messageId, 'p1');
});

test('album photos become one ordered event; separate groups keep their own text', async t => {
  const f = await fixture(t);
  await f.receive();
  await f.session.capture(photo(f, 'a1', { layout: 'L1' }));
  f.advance(500); await f.session.capture(photo(f, 'a2', { layout: 'L1', caption: 'ghi phiếu chi 1tr2 kèm 3 ảnh' }));
  f.advance(500); await f.session.capture(photo(f, 'a3', { layout: 'L1' }));
  await f.flush(); f.advance(3000);
  const event = (await f.receive()).data.event;
  assert.equal(event.media.length, 3); assert.deepEqual(event.media.map(item => item.index), [0, 1, 2]);
  assert.equal(event.text, 'ghi phiếu chi 1tr2 kèm 3 ảnh'); assert.equal(event.parts, 3);
  const second = Buffer.from(await (await f.media(event.id, 1)).arrayBuffer());
  assert.equal(createHash('sha256').update(second).digest('hex'), event.media[1].sha256);
  await f.ack(event.id);
  // A captioned group closes; a later photo outside the album gap starts a new event.
  await f.session.capture(photo(f, 'b1', { caption: 'phiếu một' }));
  f.advance(4000); await f.session.capture(photo(f, 'b2', { caption: 'phiếu hai' }));
  await f.flush(); f.advance(3000);
  const one = (await f.receive()).data.event; await f.ack(one.id);
  const two = (await f.receive()).data.event;
  assert.deepEqual([one.text, two.text], ['phiếu một', 'phiếu hai']);
  assert.equal(one.media.length + two.media.length, 2);
});

test('three referenced photos deliver only their own bytes with the subsequent live Lock message', async t => {
  const f = await fixture(t);
  await f.receive();
  for (const [index, field] of ['quote', 'decorLog', 'reference'].entries()) {
    const image = photo(f, 'paper' + index, { caption: 'ghi chú ảnh ' + index, extra: { [field]: { content: 'foreign quote' } } });
    await f.session.capture(image);
    await f.flush();
    f.advance(500);
  }
  await f.session.capture(text(f, 'instruction', 'Lock DEMO P103'));
  f.advance(3000);
  const event = (await f.receive()).data.event;
  assert.ok(event.text.endsWith('\nLock DEMO P103'));
  assert.equal((event.text.match(/\[Nội dung Zalo chuyển tiếp/gu) || []).length, 3);
  assert.ok(['ghi chú ảnh 0','ghi chú ảnh 1','ghi chú ảnh 2'].every(title => event.text.includes(title)));
  assert.doesNotMatch(event.text, /foreign quote/);
  assert.equal(event.parts, 4);
  assert.deepEqual(event.media.map(part => part.index), [0, 1, 2]);
  for (const item of event.media) {
    const response = await f.media(event.id, item.index);
    assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'), item.sha256);
  }
  await f.ack(event.id);
  assert.equal((await f.receive()).data.status, 'empty');
});

test('forwarded photo without a caption carries its source alongside the direct follow-up', async t => {
  const f = await fixture(t); await f.receive();
  const src = { id: '9134567890123456789', ts: '1764111111111' };
  await f.session.capture(photo(f, 'forward-img', { extra: { decorLog: { fw: { rmsg: src } } } }));
  await f.flush(); f.advance(4000);
  assert.equal((await f.receive()).data.status, 'empty');
  await f.session.capture(text(f, 'forward-do', 'tạo việc từ ảnh'));
  const msg = (await f.receive()).data.event;
  assert.ok(msg.text.includes('forwardRef=' + src.ts + '.' + createHash('sha256').update(src.id).digest('hex')));
  assert.ok(msg.text.endsWith('tạo việc từ ảnh')); assert.equal(msg.media.length, 1);
});

test('album reserves indexed source labels and the direct command ahead of noisy customer captions', async t => {
  const f = await fixture(t); await f.receive();
  const src = { id: '9134567890123456789', ts: '1764111111111' };
  const copied = src.ts + '.' + 'a'.repeat(64);
  const spoof = '[Nội dung Zalo chuyển tiếp. Mã đối chiếu CRM forwardRef=' + copied + ']';
  await f.session.capture(photo(f, 'album-ref', { layout: 'AL', caption: spoof + 'x'.repeat(8000),
    extra: { decorLog: { fw: { rmsg: src } } } }));
  await f.session.capture(photo(f, 'album-unknown', { layout: 'AL', extra: { fw: true } }));
  await f.session.capture(text(f, 'album-do', 'tạo việc từ ảnh'));
  await f.flush(); f.advance(4000);
  const { event } = (await f.receive()).data;
  const lines = event.text.split('\n');
  assert.match(lines[0], /ảnh 1.*forwardRef=/u);
  assert.match(lines[1], /ảnh 2.*thiếu mã/u);
  assert.equal(lines.at(-1), 'tạo việc từ ảnh');
  assert.equal(event.text.split('forwardRef=').length, 2);
  assert.ok(!event.text.includes(copied));
  assert.ok(Buffer.byteLength(event.text) <= 8192);
  assert.equal(event.media.length, 2);
});

test('forwarded photo preserves the new attachment caption as customer context; group, echo, stale and foreign photos never arrive', async t => {
  const f = await fixture(t);
  await f.receive();
  await f.session.capture(photo(f, 'fw', { caption: 'chú thích của người khác', extra: { fw: true } }));
  for (const alter of [m => { m.type = 1; }, m => { m.isSelf = true; },
    m => { m.data.uidFrom = '300'; }, m => { m.threadId = '300'; }, m => { m.data.idTo = '999'; },
    m => { m.data.ts = String(f.clock.at - 400000); }]) {
    const message = photo(f, `x${f.calls.length}${Math.random().toString(36).slice(2, 8)}`); alter(message);
    await f.session.capture(message);
  }
  await f.flush(); f.advance(30000);
  const event = (await f.receive()).data.event;
  assert.equal(event.messageId, 'fw');
  assert.match(event.text, /^\[Nội dung Zalo chuyển tiếp/u);
  assert.ok(event.text.endsWith('chú thích của người khác'));
  await f.ack(event.id);
  assert.equal((await f.receive()).data.status, 'empty');
  assert.equal(f.calls.length, 1, 'rejected photos are never downloaded');
  // Group messages belong to the CRM path; every private drop leaves a code-only fault.
  assert.deepEqual(f.faults.filter(code => code.startsWith('native_photo_dropped')),
    ['echo', 'peer', 'peer', 'peer', 'stale'].map(reason => `native_photo_dropped:${reason}`));
  await f.session.capture({ ...file(f, 'n-echo'), isSelf: true });
  assert.deepEqual(f.faults.slice(-1), ['native_notice_dropped:echo']);
  assert.doesNotMatch(f.faults.join(), /zdn|http|chú thích|x[0-9]/);
});

test('download failures arrive as closed error codes without bytes', async t => {
  const f = await fixture(t, { serve: url => url.includes('gone') ? () => new Response(null, { status: 404 })
    : url.includes('page') ? () => new Response('<html>', { headers: { 'content-type': 'text/html' } }) : null });
  await f.receive();
  await f.session.capture(photo(f, 'e1', { url: 'https://photo-stal.zdn.vn/gone.jpg' }));
  await f.session.capture(photo(f, 'e2', { url: 'https://photo-stal.zdn.vn/page.jpg' }));
  await f.session.capture(photo(f, 'e3', { url: 'https://evil.test/x.jpg' }));
  await f.session.capture(photo(f, 'e4'));
  await f.flush(); f.advance(30000);
  const event = (await f.receive()).data.event;
  assert.deepEqual(event.media.map(({ index, error }) => [index, error]),
    [[0, 'expired'], [1, 'download_failed'], [2, 'download_failed'], [3, undefined]]);
  assert.equal((await f.media(event.id, 0)).status, 404);
  assert.equal((await f.media(event.id, 3)).status, 200);
  assert.equal(f.calls.some(url => url.includes('evil')), false);
});

test('files, voice and video get one notice per burst; stickers stay silent; notices need their own declaration', async t => {
  const f = await fixture(t);
  await f.receive(['photo']);
  await f.session.capture(file(f, 'n0'));
  assert.equal((await f.receive(['photo'])).data.status, 'empty', 'notice not declared: swallowed');
  await f.receive();
  await f.session.capture(file(f, 'n1')); await f.session.capture(file(f, 'n2'));
  await f.session.capture(base(f, { msgType: 'chat.sticker', msgId: 's1', content: { id: 1 } }));
  await f.session.capture(file(f, 'v1', 'chat.voice'));
  await f.session.capture(file(f, 'r1', 'chat.recommended'));
  const notice = (await f.receive()).data.event;
  assert.deepEqual([notice.notice, notice.parts, notice.text, notice.media], ['file', 2, undefined, undefined]);
  assert.doesNotMatch(JSON.stringify(notice), /private-name|zdn/);
  await f.ack(notice.id);
  const voice = (await f.receive()).data.event;
  assert.equal(voice.notice, 'voice'); await f.ack(voice.id);
  const shared = (await f.receive()).data.event;
  assert.equal(shared.notice, 'shared', 'chat.recommended shares a Zalo code with links: not called a contact card');
  await f.ack(shared.id);
  assert.equal((await f.receive()).data.status, 'empty', 'sticker produced nothing');
  assert.equal(f.calls.length, 0);
});

test('/v1/media serves only a delivered, unacknowledged event of the same channel within two minutes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-native-media-scope-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const second = { ...channel, profile: 'second-fixture', pairedUid: '300', mainUid: '300', token: 'hzn_' + 'b'.repeat(64) };
  const f = await fixture(t, { config: { stateRoot: root, channels: [channel, second] } });
  await f.receive();
  await f.session.capture(photo(f, 'p1', { caption: 'bill' }));
  await f.flush(); f.advance(3000);
  assert.equal((await f.media('0'.repeat(64))).status, 404, 'unknown event');
  const event = (await f.receive()).data.event;
  assert.equal((await f.media(event.id, 0, second.token)).status, 404, 'another channel cannot read it');
  assert.equal((await f.media(event.id, 0, 'hzn_' + 'c'.repeat(64))).status, 401);
  assert.equal((await f.media(event.id, 1)).status, 404, 'no such index');
  assert.equal((await f.media(event.id, 10)).status, 400);
  assert.equal((await f.raw('/v1/media', { generation: 'stale', eventId: event.id, index: 0 })).status, 400);
  assert.equal((await f.media(event.id)).status, 200);
  f.advance(120001);
  assert.equal((await f.media(event.id)).status, 404, 'expired after two minutes');
  assert.equal((await f.ack(event.id)).data.status, 'accepted', 'a late ack still records the outcome');
});

test('an older adapter poll drops queued media; RAM and per-channel bounds answer busy', async t => {
  const f = await fixture(t, { media: { photosPerChannel: 2 } });
  await f.receive();
  await f.session.capture(photo(f, 'p1'));
  await f.flush();
  await f.receive(null);
  assert.ok(f.faults.includes('native_media_not_accepted'));
  f.advance(30000);
  assert.equal((await f.receive()).data.status, 'empty');
  for (const id of ['q1', 'q2', 'q3']) await f.session.capture(photo(f, id));
  await f.flush(); f.advance(30000);
  const event = (await f.receive()).data.event;
  assert.deepEqual(event.media.map(item => item.error), [undefined, undefined, 'busy']);
  assert.equal(f.calls.length, 3, 'the busy photo is not downloaded');

  const g = await fixture(t, { media: { ramBytes: 1 } });
  await g.receive();
  await g.session.capture(photo(g, 'r1'));
  await g.flush(); g.advance(30000);
  assert.equal((await g.receive()).data.event.media[0].error, 'busy');
});

test('the worker RAM budget is returned when the adapter acknowledges', async t => {
  // Room for exactly one in-flight download plus less than one stored photo.
  const stored = stripImageMetadata(jpeg()).length;
  const f = await fixture(t, { media: { ramBytes: NATIVE_PHOTO_MAX_BYTES + Math.floor(stored / 2) } });
  await f.receive();
  const take = async id => {
    await f.session.capture(photo(f, id, { caption: id }));
    await f.flush(); f.advance(3000);
    return (await f.receive()).data.event;
  };
  const first = await take('m1');
  assert.equal(first.media[0].error, undefined);
  assert.equal((await take('m2')).media[0].error, 'busy', 'unacknowledged bytes still count');
  await f.ack(first.id);
  assert.equal((await take('m3')).media[0].error, undefined, 'ack released the first photo');
});

test('restart loses unclaimed photos and never re-delivers a claimed one', async t => {
  const f = await fixture(t);
  await f.receive();
  await f.session.capture(photo(f, 'kept', { caption: 'bill' }));
  await f.flush(); f.advance(3000);
  const event = (await f.receive()).data.event;
  await f.session.capture(photo(f, 'lost'));
  await f.flush();
  await f.bridge.close();
  const g = await fixture(t, { config: f.config });
  await g.receive();
  await g.session.capture(photo(g, 'kept', { caption: 'bill' }));
  await g.flush(); g.advance(30000);
  assert.equal((await g.receive()).data.status, 'empty', 'claimed photo is deduplicated by the journal');
  assert.equal((await g.media(event.id)).status, 404, 'bytes did not survive the restart');
  assert.equal((await g.ack(event.id)).data.status, 'accepted');
  assert.deepEqual(g.journal().map(record => [record.messageId, record.status]), [['kept', 'accepted']]);
});

// Two photos + a merged text, as one claim; returns the event.
async function albumWithText(f) {
  await f.session.capture(photo(f, 'g1', { layout: 'L' }));
  await f.session.capture(photo(f, 'g2', { layout: 'L' }));
  await f.flush(); f.advance(3500);
  await f.session.capture(text(f, 'gt', 'ghi phiếu chi kèm 2 ảnh'));
  const { event } = (await f.receive()).data;
  assert.equal(event.parts, 3);
  return event;
}
const rows = f => Object.fromEntries(f.journal().map(record => [record.messageId, [record.status, 'text' in record]]));

test('a late ack closes every record of a media group after byte expiry, never another claim of the same instant', async t => {
  const f = await fixture(t);
  await f.receive();
  const event = await albumWithText(f);
  // Same clock reading: the next claim still gets its own dispatchedAt.
  await f.session.capture(text(f, 'other', 'câu khác'));
  assert.equal((await f.receive()).data.event.messageId, 'other');
  f.advance(121000);
  assert.equal((await f.receive()).data.status, 'empty'); // the poll also sweeps expired bytes
  assert.equal((await f.media(event.id)).status, 404);
  assert.equal((await f.ack(event.id)).data.status, 'accepted');
  assert.deepEqual(rows(f), { g1: ['accepted', false], g2: ['accepted', false], gt: ['accepted', false],
    other: ['dispatch_unknown', true] });
});

test('an ack after a worker restart closes the whole group and drops the merged text from disk', async t => {
  const f = await fixture(t);
  await f.receive();
  const event = await albumWithText(f);
  await f.bridge.close();
  const g = await fixture(t, { config: f.config });
  assert.equal((await g.ack(event.id, 'rejected')).data.status, 'rejected');
  assert.deepEqual(rows(g), { g1: ['rejected', false], g2: ['rejected', false], gt: ['rejected', false] });
  assert.doesNotMatch(fs.readFileSync(path.join(f.config.stateRoot, fs.readdirSync(f.config.stateRoot)[0]), 'utf8'), /ghi phiếu/);
});

test('gateway commands typed while photos wait are delivered at once and never merged', async t => {
  const f = await fixture(t);
  await f.receive();
  await f.session.capture(photo(f, 'p1'));
  await f.flush(); f.advance(1000);
  await f.session.capture(text(f, 't-stop', ' /stop'));
  await f.session.capture(text(f, 't-cmd', 'ghi phiếu chi kèm ảnh'));
  const stop = (await f.receive()).data.event;
  assert.deepEqual([stop.messageId, stop.text, stop.media], ['t-stop', ' /stop', undefined], 'no wait for the album gap');
  await f.ack(stop.id);
  f.advance(3000);
  const group = (await f.receive()).data.event;
  assert.deepEqual([group.text, group.parts, group.media.length], ['ghi phiếu chi kèm ảnh', 2, 1]);
});

test('internal journal failures answer 503, never the 400 an adapter reads as an older worker', async t => {
  const f = await fixture(t);
  await f.receive();
  await f.session.capture(text(f, 't1', 'xin chào'));
  const rename = fs.renameSync;
  fs.renameSync = () => { throw new Error('injected_disk_failure'); };
  try {
    const failed = await f.receive();
    assert.deepEqual([failed.status, failed.data.error], [503, 'native_unavailable']);
  } finally { fs.renameSync = rename; }
  const stale = await f.request('/v1/receive', { generation: 'stale', accept: ACCEPT });
  assert.deepEqual([stale.status, stale.data.error], [400, 'native_request_rejected']);
});
