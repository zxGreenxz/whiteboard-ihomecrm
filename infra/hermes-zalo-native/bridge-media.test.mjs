import assert from 'node:assert/strict';
import { test } from 'node:test';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { imageCommand } from '../../worker/lib/hermes-native-assistant.js';
import { createNativeBridge } from '../../worker/lib/hermes-native-bridge.js';
import { ownerVoiceTranscriber } from '../../worker/lib/hermes-native-voice.js';
import { isDirectExpenseStatementOrder, isExpenseStatementIntent, isStatementConfirmation, registerZaloStatementOrder, registerZaloStatementDraft,
  confirmZaloStatement, recordZaloStatementPreview, statementPreviewLine, STATEMENT_CONFIRM_BASES, STATEMENT_CONFIRM_PARTICLES,
  statementGroupIssue, STATEMENT_REASONS, STATEMENT_PHOTO_MIN, STATEMENT_PHOTO_MAX, STATEMENT_PHOTO_MAX_BYTES, statementBatchLine,
  STATEMENT_SOFT_REASONS, isStatementAlbumReceipt, isStatementBatchRecord } from '../../worker/lib/hermes-native-statement.js';
import { createNativeJournal, nativeDigest, validateNativeJournalSnapshot } from '../../worker/lib/hermes-native-journal.js';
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
async function fixture(t, { config: supplied, media: limits, serve, profile = channel.profile, authorizeBinding, transcribeOwnerVoice, registerStatementOrder,
  registerStatementDraft, recordStatementPreview, confirmStatement, sendIds = [], brighten, sendMessage } = {}) {
  const root = supplied?.stateRoot || fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-native-media-'));
  const config = supplied || { stateRoot: root, channels: [{ ...channel, profile }] };
  const clock = { at: Date.now() };
  const calls = [], faults = [];
  const fetchMedia = async url => {
    calls.push(url);
    const respond = serve?.(url);
    return respond ? respond() : new Response(jpeg(), { headers: { 'content-type': 'image/jpeg' } });
  };
  const bridge = createNativeBridge({ config, authorizeBinding, now: () => clock.at, fetchMedia, media: limits, transcribeOwnerVoice, brighten, onFault: code => faults.push(code) });
  const hooks = { registerStatementOrder, registerStatementDraft, recordStatementPreview, confirmStatement };
  // sendIds: id tin lần lượt nhà cung cấp trả cho từng lần gửi (hết thì 987654).
  const api = { sendMessage: sendMessage ?? (async () => ({ message: { msgId: sendIds.length ? sendIds.shift() : 987654 }, attachment: [] })) };
  // state.active: listener vẫn gắn nhưng tạm không hoạt động (mất lease).
  const state = { active: true };
  const reattach = () => bridge.attach({ accountId: channel.accountId, ownUid: '100', isActive: () => state.active, ...hooks, api });
  const session = reattach();
  const url = await bridge.listen(0);
  t.after(async () => { await bridge.close(); if (!supplied) fs.rmSync(root, { recursive: true, force: true }); });
  async function raw(route, body, token = channel.token, editing = false) {
    return fetch(url + route, { method: 'POST', headers: { Authorization: `Bearer ${token}`,
      ...(editing && {'X-Room-Edit':'1'}) }, body: JSON.stringify(body) });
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
  return { bridge, config, session, reattach, state, clock, calls, faults, raw, request, receive, ack, media, flush, advance, journal };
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
const anySizeCaption = 'Lập tất cả phiếu chi theo bảng kê này.';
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

// Đợt 2 (09/12/2026): tư cách mang lệnh không còn dựa vào siêu dữ liệu album; nhóm không đủ tư cách mang một mã lý do đóng.
// Kỳ vọng: 'order' (lệnh thẳng), 'draft' (lệnh chờ xác nhận), mã lý do, hoặc null (không có ý lập phiếu ⇒ sự kiện thường).
test('Đợt 2: captions, follow-ups and album keys; mixed or missing keys no longer block, every refusal carries one closed reason', async t => {
  const expected = { 'follow-up': 'draft', forwarded: null, mixed: 'order', unkeyed: 'order', one: 'photo_count', same: 'duplicate_photos',
    failed: 'photo_failed', negated: null, changed: 'text_unclear' };
  for (const [variant, outcome] of Object.entries(expected)) {
    const serve = url => variant === 'failed' && String(url).includes('second') ? () => new Response(null, { status: 404 })
      : statementMedia(variant === 'same' ? 'first' : url);
    const { f, drafts, orders } = await looseFixture(t, { serve });
    const caption = variant === 'follow-up' ? '' : variant === 'negated' ? orderCaption + ' Khoan ghi.' : orderCaption;
    const first = albumFrame(variant === 'unkeyed' ? undefined : 'A', 0);
    // A forwarded photo's caption is the customer's text, never the sender's instruction.
    if (variant === 'forwarded') first.extra.fw = true;
    await f.session.capture(photo(f, 'first', { ...first, caption }));
    if (variant !== 'one') await f.session.capture(photo(f, 'second', albumFrame(variant === 'unkeyed' ? undefined : variant === 'mixed' ? 'B' : 'A', 1)));
    if (variant === 'follow-up' || variant === 'changed') await f.session.capture(text(f, 'command2', variant === 'follow-up' ? orderCaption : 'khoan ghi'));
    await f.flush(); f.advance(3000);
    const { event } = (await f.receive()).data;
    assert.ok(event, variant);
    assert.equal(event.statementOrderId, outcome === 'order' ? orderId : outcome === 'draft' ? draftId : undefined, variant);
    assert.equal(event.statementReason, outcome === 'order' || outcome === 'draft' ? undefined : outcome ?? undefined, variant);
    assert.equal(orders.length, outcome === 'order' ? 1 : 0, variant);
    assert.equal(drafts.length, outcome === 'draft' ? 1 : 0, variant);
    const notes = f.faults.filter(code => code.startsWith('native_statement_'));
    assert.deepEqual(notes, outcome === null ? [] : [outcome === 'order' || outcome === 'draft'
      ? `native_statement_issued kind=${outcome} photos=2 path=${outcome === 'order' ? 'caption' : 'photo_first'} merged=yes`
      : `native_statement_not_issued reason=${outcome} photos=${variant === 'one' ? 1 : 2} path=${variant === 'changed' ? 'photo_first' : 'caption'} merged=yes`], variant);
  }
});

test('Đợt 2: provider album fields only group and order photos; a declared total that disagrees or a conflicting repeat still refuses', async t => {
  const layout = '1756181928641';
  // [variant, first frame, second frame, reason or null (eligible)]
  const frames = [
    ['third late', albumFrame(layout, 0, 3), albumFrame(layout, 1, 3), 'photo_count'],
    ['layout alone', { layout }, { layout }, null],
    ['no metadata', {}, {}, null],
    ['missing index', albumFrame(layout, 0), { layout, extra: { totalItemInGroup: 2 } }, null],
    ['missing total', { layout, extra: { idInGroup: 0 } }, albumFrame(layout, 1), null],
    ['string counters', albumFrame(layout, '0', '2'), albumFrame(layout, '1', '2'), null],
    ['duplicate index', albumFrame(layout, 0), albumFrame(layout, 0), null],
    ['out-of-range index', albumFrame(layout, 1), albumFrame(layout, 2), null],
    ['duplicate ID', albumFrame(layout, 0), albumFrame(layout, 1), 'photo_count'],
    ['same-instant repeat of same ID', albumFrame(layout, 0), albumFrame(layout, 1), null],
    ['repeat of same ID at another time', albumFrame(layout, 0), albumFrame(layout, 1), 'photo_conflict'],
    ['inconsistent total', albumFrame(layout, 0, 3), albumFrame(layout, 1), 'photo_count'],
    ['invalid total', albumFrame(layout, 0, '2 photos'), albumFrame(layout, 1), null],
    ['invalid group flag', albumFrame(layout, 0), { layout, extra: { ...albumFrame(layout, 1).extra, isGroupLayout: 0 } }, null],
    ['embedded counters alone', { layout }, { layout }, null],
    ['disagreeing embedded count', albumFrame(layout, 0), albumFrame(layout, 1), 'photo_count'],
    ['wrong layout', albumFrame(layout, 0), { layout, extra: { ...albumFrame('other', 1).extra } }, null],
  ];
  const refs = ['zimg_' + 'a'.repeat(32), 'zimg_' + 'b'.repeat(32)];
  for (const [variant, a, b, reason] of frames) for (const mode of ['caption', 'pending', 'cached']) {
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
    if (variant.startsWith('same-instant repeat')) await f.session.capture(photo(f, '101', b));
    if (variant.startsWith('repeat of same ID')) await f.session.capture({ ...photo(f, '101', b), data: { ...photo(f, '101', b).data, ts: String(f.clock.at + 1) } });
    await f.session.capture(second);
    if (mode === 'pending') await f.session.capture(reply);
    await f.flush(); f.advance(31000);
    const { event } = (await f.receive()).data, context = variant + ' ' + mode;
    assert.ok(event, context);
    if (mode === 'cached') {
      assert.equal(event.statementOrderId, undefined, context); assert.equal(event.statementReason, undefined, context);
      assert.equal(event.statementAlbum, reason ? undefined : true, context);
      await f.request('/v1/ack', { generation: channel.generation, eventId: event.id, status: 'accepted', statementPhotoRefs: refs });
      await f.session.capture(reply);
      const answer = (await f.receive()).data.event;
      assert.equal(answer.statementOrderId, reason ? undefined : orderId, context);
      assert.equal(answer.statementReason, reason ?? undefined, context);
      if (!reason) assert.deepEqual(answer.statementCachedPhotos.map(row => row.photoRef), refs, context);
      await f.ack(answer.id);
    } else {
      assert.equal(event.statementOrderId, reason ? undefined : orderId, context);
      assert.equal(event.statementReason, reason ?? undefined, context);
      assert.equal(event.statementAlbum, undefined, context);
      await f.ack(event.id);
    }
    if (!reason) assert.deepEqual(calls.map(order => order.providerMessageId), [mode === 'caption' ? '101' : '103'], context);
    if (variant === 'third late') {
      await f.session.capture(photo(f, '104', { ...albumFrame(layout, 2, 3), caption: orderCaption }));
      await f.flush(); f.advance(3100);
      const late = (await f.receive()).data.event;
      assert.equal(late.statementOrderId, undefined); assert.equal(late.statementReason, 'photo_count');
    }
    if (reason) assert.equal(calls.length, 0, context);
  }
});

test('Đợt 2: statementGroupIssue returns one closed reason and reads no album field except a self-declared total', () => {
  const session = { id: 'active' };
  const frame = (id, extra = {}) => ({ messageId: id, sentAt: 1, sourceNote: null, directCaption: '', session, state: 'ready',
    bytes: Buffer.alloc(8), sha256: id.padStart(64, '0'), layout: null, idInGroup: null, declaredTotal: [], arrivedAt: 0, ...extra });
  const issue = (photos, options = {}) => statementGroupIssue(photos, { session, settleMs: 3000, waitMs: 30_000, ...options });
  assert.equal(issue([frame('1'), frame('2', { arrivedAt: 3000, sentAt: 3001 })]), null);
  assert.equal(issue([frame('1', { layout: 'L', idInGroup: 7 }), frame('2', { layout: 'L', arrivedAt: 30_000, sentAt: 30_001,
    declaredTotal: [2, 0, 1] })]), null);
  // Đợt 3b: 1..6 ảnh đủ tư cách; hơn 6 (nhóm, phần tràn, album tự khai ≥ 7) là photo_limit, kiểm TRƯỚC mọi lý do khác.
  const many = (count, extra = {}) => Array.from({ length: count }, (_, index) => frame(String(index + 1), extra));
  for (const count of [1, 2, 3, 6]) assert.equal(issue(many(count)), null, `${count} photos`);
  assert.equal(issue(many(6, { declaredTotal: [6] })), null);
  const cases = [
    [[], 'photo_count'],
    [many(7), 'photo_limit'], [many(10), 'photo_limit'], [[frame('1', { declaredTotal: [7] })], 'photo_limit'],
    [[frame('1', { declaredTotal: [2, 7] }), frame('2')], 'photo_limit'],
    [many(7, { sourceNote: '[Nội dung Zalo chuyển tiếp, ảnh 1. …]' }), 'photo_limit'],
    [[frame('1', { declaredTotal: [3] }), frame('2')], 'photo_count'], [[frame('1', { declaredTotal: [2] })], 'photo_count'],
    [[frame('1', { sourceNote: '[Nội dung Zalo chuyển tiếp, ảnh 1. …]' }), frame('2')], 'forwarded'],
    [[frame('1'), frame('2', { directCaption: null })], 'forwarded'],
    [[frame('1'), frame('2', { session: { id: 'previous' } })], 'photo_conflict'],
    [[frame('1'), frame('1', { sha256: '2'.padStart(64, '0') })], 'photo_conflict'],
    [[frame('1'), frame('2', { state: 'error', bytes: null })], 'photo_failed'],
    [[frame('1'), frame('2', { bytes: { length: STATEMENT_PHOTO_MAX_BYTES + 1 } })], 'photo_too_large'],
    [[frame('1'), frame('2', { sha256: '1'.padStart(64, '0') })], 'duplicate_photos'],
    [[frame('1'), frame('2', { arrivedAt: 3001 })], 'photos_apart'],
    [[frame('1', { layout: 'L' }), frame('2', { layout: 'M', arrivedAt: 3001 })], 'photos_apart'],
    // A1: «cùng một lần gửi» theo CẢ giờ Zalo ghi: tới worker sát nhau (bắt kịp sau kết nối lại) mà Zalo ghi cách xa ⇒ không đủ tư cách.
    [[frame('1'), frame('2', { sentAt: 3002 })], 'photos_apart'],
    [[frame('1', { sentAt: 25_001 }), frame('2', { arrivedAt: 1 })], 'photos_apart'],
    // Cùng khoá album: trần waitMs theo cả hai giờ.
    [[frame('1', { layout: 'L' }), frame('2', { layout: 'L', arrivedAt: 30_001 })], 'photos_apart'],
    [[frame('1', { layout: 'L' }), frame('2', { layout: 'L', sentAt: 30_002 })], 'photos_apart'],
  ];
  for (const [photos, reason] of cases) {
    assert.equal(issue(photos), reason, reason);
    assert.ok(STATEMENT_REASONS.includes(reason));
  }
  assert.equal(issue([frame('1'), frame('2')], { conflict: true }), 'photo_conflict');
  assert.equal(issue([frame('1'), frame('2')], { session: null }), 'server_unavailable');
  // Phần tràn (bridge đánh dấu) không bao giờ đủ tư cách, kể cả một ảnh; phần tới sau của album đã giao là photos_apart.
  assert.equal(issue([frame('1')], { overflow: true }), 'photo_limit');
  assert.equal(issue([frame('1')], { overflow: true, session: null, conflict: true }), 'photo_limit');
  assert.equal(issue([frame('1')], { split: true }), 'photos_apart');
  // Thiếu cửa sổ thì không bao giờ đủ tư cách.
  assert.equal(issue([frame('1', { layout: 'L' }), frame('2', { layout: 'L' })], { waitMs: undefined }), 'photos_apart');
  assert.equal(issue([frame('1'), frame('2')], { settleMs: undefined }), 'photos_apart');
  assert.deepEqual([STATEMENT_PHOTO_MIN, STATEMENT_PHOTO_MAX], [1, 6]);
  assert.deepEqual(STATEMENT_SOFT_REASONS, ['no_photos']);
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
  for (const variant of ['restart', 'expired', 'rejected', 'legacy v1 manifest', 'legacy v2 manifest', 'repeated manifest photo',
    'repeated manifest ID', 'extra manifest key']) {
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
      assert.ok(anchor.text.startsWith('native.expense.album.v3 '));
      const rows = JSON.parse(anchor.text.slice('native.expense.album.v3 '.length));
      if (variant === 'repeated manifest photo') rows[1].sha256 = rows[0].sha256;
      if (variant === 'repeated manifest ID') rows[1].messageId = rows[0].messageId;
      if (variant === 'extra manifest key') rows[0].layout = 'L1';
      // v2 (Đợt 3) carried the provider album fields; after the upgrade it never grants again.
      if (variant === 'legacy v2 manifest') rows.forEach((row, index) => Object.assign(row, { layout: 'L1', idInGroup: index, totalItemInGroup: 2 }));
      const version = variant === 'legacy v1 manifest' ? 1 : variant === 'legacy v2 manifest' ? 2 : 3;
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
      assert.equal(received.statementOrderId, undefined, variant); assert.deepEqual(calls, [], variant);
      assert.equal(received.statementReason, 'photos_unavailable', variant); continue;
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
// N1: giả lập draft áp ĐÚNG các điều kiện từ chối của public.hermes_zalo_expense_statement_draft_v1 với neo / chữ / p_messages
// (0–10 mảnh, đúng hai khoá, id hợp lệ, KHÁC neo, không trùng nhau, trong khoảng 6 phút trước / 2 phút sau neo).
const NATIVE_MESSAGE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const sqlDraft = async ({ providerMessageId: anchor, sentAt, text, messages }) => {
  const piece = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => key === 'messageId' || key === 'sentAt') && NATIVE_MESSAGE_ID.test(value.messageId ?? '') &&
    value.messageId !== anchor && Number.isSafeInteger(value.sentAt) && value.sentAt > 0 &&
    value.sentAt >= sentAt - 360_000 && value.sentAt <= sentAt + 120_000;
  const accepted = NATIVE_MESSAGE_ID.test(anchor ?? '') && Number.isSafeInteger(sentAt) && typeof text === 'string' &&
    text.trim().length >= 1 && text.trim().length <= 2000 && Array.isArray(messages) && messages.length <= 10 && messages.every(piece) &&
    new Set(messages.map(value => value.messageId)).size === messages.length;
  return accepted ? draftId : null;
};
const looseFixture = async (t, { draft = sqlDraft, confirm, order, record, sendIds, config, serve = statementMedia, media, profile,
  transcribeOwnerVoice } = {}) => {
  const drafts = [], orders = [], confirms = [], records = [];
  const f = await fixture(t, { config, serve, sendIds, media, profile, transcribeOwnerVoice,
    registerStatementOrder: async value => { orders.push(value); return order === undefined ? orderId : order; },
    registerStatementDraft: async value => { drafts.push(value); return draft(value); },
    recordStatementPreview: async value => { records.push(value); return record ? record(value) : draftId; },
    confirmStatement: async value => { confirms.push(value); return confirm ? confirm(value) : null; } });
  await f.receive();
  return { f, drafts, orders, confirms, records };
};
const album = async (f, captions = ['', '']) => {
  await f.session.capture(photo(f, '101', { ...albumFrame('L3', 0), caption: captions[0] }));
  f.advance(10);
  await f.session.capture(photo(f, '102', { ...albumFrame('L3', 1), caption: captions[1], url: 'https://photo-stal.zdn.vn/second.jpg' }));
  await f.flush();
};

test('Đợt 3 + Nit 3/Nit 4: statement intent is a closed deterministic grammar; confirmations are a closed set of words plus at most two particles', () => {
  // Ba câu dương bắt buộc của đề bài và các biến thể; câu đúng ngữ pháp đóng cũng là có ý. Nit 3: phủ định / điều kiện chỉ tính khi tác
  // động thẳng lên động từ lập — "dòng nào không rõ thì hỏi anh", đính chính "không, lập …", chữ có dấu gập trùng từ phủ định là DƯƠNG.
  for (const sentence of ['lập giúp phiếu chi theo bảng kê này, hạng mục điện lạnh, kèm 2 hình', 'tạo phiếu chi theo ảnh nha',
    'làm phiếu chi bảng kê tháng này giúp anh', 'Lap phieu chi theo bang ke nay nhe', 'em lên phiếu chi từ bảng kê, ngày lập 03/12',
    'Ghi phiếu chi kèm 2 hình này', orderCaption, 'Tạo phiếu chi',
    'lập phiếu chi theo bảng kê, dòng nào không rõ thì hỏi anh', 'Lập phiếu chi theo bảng kê. Dòng nào không rõ thì hỏi anh nhé',
    'không, lập phiếu chi theo bảng kê', 'lập phiếu chi theo bảng kê, không cần hỏi lại', 'chị Hồng lập phiếu chi theo bảng kê này',
    'Đúng rồi, tạo phiếu chi theo 2 hình này', 'lập phiếu chi theo bảng kê, phòng nào chưa có thì để trống'])
    assert.equal(isExpenseStatementIntent(sentence), true, sentence);
  // Âm có lý do: phủ định / hoãn / điều kiện lên chính việc lập, câu hỏi, phiếu thu, trích / chuyển tiếp, không có nguồn, quá dài.
  for (const sentence of ['ghi phiếu chi 350k', 'tạo phiếu chi 350k giúp anh', 'Bạn tạo phiếu chi từ bảng kê này được không?',
    'Đừng tạo phiếu chi theo bảng kê', 'dung tao phieu chi theo bang ke', 'khoan lập phiếu chi theo ảnh', 'chưa lập phiếu chi theo bảng kê',
    'ko tạo phiếu chi theo ảnh', 'lập phiếu chi theo bảng kê, đợi chút', 'nếu lập phiếu chi theo ảnh thì sao', 'tạo phiếu thu theo bảng kê',
    'xem giúp anh bảng kê này', '“Tạo phiếu chi từ bảng kê này”', 'lập phiếu chi theo bảng kê\nthôi khỏi', '', 'x'.repeat(2001),
    'không cần lập phiếu chi theo bảng kê', 'không phải lập phiếu chi theo ảnh đâu', 'em chưa kịp tạo phiếu chi theo bảng kê',
    'đừng có tạo phiếu chi theo ảnh', 'k lập phiếu chi theo bảng kê', 'chẳng cần làm phiếu chi theo bảng kê', 'khỏi lập phiếu chi theo bảng kê',
    'bảng kê này nếu rõ thì lập phiếu chi theo bảng kê', 'dòng nào không rõ thì đừng lập phiếu chi theo bảng kê', 'lập phiếu chi theo bảng kê; thôi bỏ'])
    assert.equal(isExpenseStatementIntent(sentence), false, sentence);
  // Nit 4: tập đóng chủ duyệt; SQL kiểm lại đúng tập này (expense-statement-confirm-sql.test.mjs, "Nit 4").
  assert.deepEqual(STATEMENT_CONFIRM_BASES, ['ok', 'oke', 'okay', 'oki', 'okie', 'okê', 'đồng ý', 'dong y', 'xác nhận', 'xac nhan',
    'ghi đi', 'ghi di', 'lập đi', 'lap di', 'được', 'duoc', 'đc', 'dc', 'ừ', 'u', 'ừm', 'um', 'uh', 'yes']);
  assert.deepEqual(STATEMENT_CONFIRM_PARTICLES, ['ạ', 'a', 'á', 'nha', 'nhé', 'nhe', 'nè', 'ne', 'em', 'anh', 'chị', 'chi', 'bạn', 'ban',
    'luôn', 'luon', 'đi', 'di', 'rồi', 'roi']);
  for (const reply of ['ok', 'OK', 'ok.', 'Oke!', 'okay', 'oki', 'Okie', 'okê', 'Đồng ý', 'dong y.', 'Xác nhận', 'xac nhan', 'Ghi đi', 'ghi di!',
    'Lập đi', ' ok ', 'Ok ạ', 'ok em', 'oki nha', 'được rồi', 'đc', 'dc', 'ừ', 'Ừm', 'uh', 'Yes ạ', 'ok\u00a0ạ', 'đồng ý nhé anh', 'ok ạ!', 'ok  nha.'])
    assert.equal(isStatementConfirmation(reply), true, reply);
  for (const reply of ['ok ghi 3 dòng', 'okk', 'ok, mà sửa dòng 2', 'không', 'ok?', 'ghi', 'ok\nok', '', 'ok ạ ạ ạ', 'được không', 'đc chưa',
    'ok nhưng sửa dòng 3', 'ok à', 'à', 'ok ok', 'ok,', 'ok\u200bạ', 'ạ'])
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

// Đợt 2: giữ 15 giây (không còn 60); chữ đã đi một mình thì nhóm ảnh tới trong 5 phút chỉ cần gom xong, không chờ 30 giây.
test('Đợt 2/Đợt 3 TC2: an intent text whose 15-second hold expires goes alone; photos within five minutes only settle and become a draft', async t => {
  const typed = 'làm phiếu chi bảng kê tháng này giúp anh';
  for (const gap of [20_000, 301_000]) {
    const { f, drafts } = await looseFixture(t);
    await f.session.capture(text(f, 't1', typed));
    const typedAt = f.clock.at;
    f.advance(14_999);
    assert.equal((await f.receive()).data.status, 'empty', 'held while photos may follow');
    f.advance(1);
    const alone = (await f.receive()).data.event;
    assert.equal(alone.messageId, 't1'); assert.equal(alone.statementOrderId, undefined);
    assert.equal(alone.statementReason, 'no_photos');
    assert.ok(f.faults.includes('native_statement_not_issued reason=no_photos photos=0 path=text_first merged=no'));
    await f.ack(alone.id);
    f.advance(gap - 15_000);
    assert.equal((await f.receive()).data.status, 'empty', 'the adapter keeps declaring photos');
    const photosAt = f.clock.at;
    await album(f);
    f.advance(2_990);
    assert.equal((await f.receive()).data.status, 'empty', 'the group settles first');
    f.advance(10);
    if (gap <= 300_000) {
      const { event } = (await f.receive()).data;
      assert.equal(f.clock.at - typedAt, gap + 3_010, 'delivered once the group settled, not after the 30-second command wait');
      assert.equal(event.statementOrderId, draftId); assert.equal(event.statementConfirm, true);
      assert.equal(event.text, typed); assert.equal(event.media.length, 2);
      assert.deepEqual(drafts, [{ senderUid: channel.pairedUid, providerMessageId: '102', sentAt: photosAt + 10, text: typed,
        photos: event.media.map(({ sha256, mime, bytes }) => ({ sha256, mime, bytes })), messages: [{ messageId: 't1', sentAt: typedAt }] }]);
      assert.ok(f.faults.includes('native_statement_issued kind=draft photos=2 path=text_first merged=no'));
    } else {
      assert.equal((await f.receive()).data.status, 'empty', 'outside the window the group waits for a typed command');
      f.advance(27_000);
      const { event } = (await f.receive()).data;
      assert.equal(event.statementOrderId, undefined); assert.equal(event.statementReason, undefined); assert.deepEqual(drafts, []);
    }
  }
});

test('Đợt 3 TC3/TC4 + N1: loose text after the album or a loose caption on either frame becomes a draft the SQL rules accept', async t => {
  const caption = 'Lập phiếu chi theo 2 hình này, hạng mục điện lạnh, ngày lập 03/12';
  // N1: chú thích nằm trên khung neo (ảnh mới nhất, '102') là chính neo, không bao giờ là một mảnh riêng trong messages.
  const evidence = { after: ['t2'], 'caption on anchor frame': [], 'caption on older frame': ['101'], 'repeated caption': ['101'],
    'direct caption plus text': ['t2'] };
  for (const variant of Object.keys(evidence)) {
    const { f, drafts, orders } = await looseFixture(t);
    if (variant === 'after') {
      await album(f); f.advance(5000);
      await f.session.capture(text(f, 't2', 'lập giúp phiếu chi theo bảng kê này, hạng mục điện lạnh, kèm 2 hình'));
    } else if (variant === 'direct caption plus text') {
      await album(f, ['', orderCaption]); f.advance(1000);
      await f.session.capture(text(f, 't2', 'kỳ tháng 11 nhé'));
    } else await album(f, { 'caption on anchor frame': ['', caption], 'caption on older frame': [caption, ''] }[variant] || [caption, caption]);
    f.advance(3000);
    const { event } = (await f.receive()).data;
    assert.equal(event.statementOrderId, draftId, variant); assert.equal(event.statementConfirm, true, variant);
    assert.deepEqual(orders, [], variant);
    const expected = variant === 'after' ? 'lập giúp phiếu chi theo bảng kê này, hạng mục điện lạnh, kèm 2 hình'
      : variant === 'direct caption plus text' ? orderCaption + '\nkỳ tháng 11 nhé' : caption;
    assert.equal(event.text, expected, variant); assert.equal(drafts[0].text, expected, variant);
    assert.equal(drafts[0].providerMessageId, '102', variant);
    assert.deepEqual(drafts[0].messages.map(piece => piece.messageId), evidence[variant], variant);
  }
});

test('Đợt 3 Nit 5: a text left out by the 8 KB event budget never shapes a draft and is delivered alone exactly once', async t => {
  const lead = 'lập giúp phiếu chi theo bảng kê này';
  // Vừa khít 8192 byte (chữ + "\n" + chữ) ⇒ cả hai vào cùng sự kiện; hơn một byte ⇒ tin sau đi riêng, không có lệnh nào.
  for (const extra of [0, 1]) {
    const { f, drafts } = await looseFixture(t);
    const filler = 'x'.repeat(8192 - Buffer.byteLength(lead) - 1 + extra);
    await album(f); f.advance(1000);
    await f.session.capture(text(f, 't2', lead)); f.advance(10);
    await f.session.capture(text(f, 't3', filler));
    f.advance(3000);
    const { event } = (await f.receive()).data;
    assert.ok(Buffer.byteLength(event.text) <= 8192, String(extra));
    assert.equal(event.statementOrderId, undefined, 'over 2000 characters or over budget: never an order');
    assert.equal(event.text, extra ? lead : lead + '\n' + filler);
    assert.deepEqual(drafts, [], String(extra));
    await f.ack(event.id);
    const next = (await f.receive()).data;
    if (extra) {
      assert.equal(next.event.messageId, 't3'); assert.equal(next.event.text, filler); assert.equal(next.event.statementOrderId, undefined);
      await f.ack(next.event.id);
      assert.equal((await f.receive()).data.status, 'empty');
    } else assert.equal(next.status, 'empty', 'nothing is delivered twice');
  }
  // Chữ có ý vừa ngân sách thì vẫn thành lệnh; mảnh đi kèm đúng là các tin trong sự kiện.
  const { f, drafts } = await looseFixture(t);
  await album(f); f.advance(1000);
  await f.session.capture(text(f, 't2', lead)); f.advance(10);
  await f.session.capture(text(f, 't3', 'kỳ tháng 11 nhé'));
  f.advance(3000);
  const { event } = (await f.receive()).data;
  assert.equal(event.statementOrderId, draftId); assert.equal(event.text, lead + '\nkỳ tháng 11 nhé');
  assert.deepEqual(drafts[0].messages.map(piece => piece.messageId), ['t2', 't3']);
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
  // Đợt 3b: một ảnh kèm câu lập phiếu chi theo ảnh nay là bảng kê một ảnh (lệnh chờ xác nhận), xem test «Đợt 3b: 1..6 ảnh …».
  for (const variant of ['plain', 'negated', 'forwarded', 'before plain', 'draft refused']) {
    const { f, drafts, orders } = await looseFixture(t, { draft: async () => variant === 'draft refused' ? null : draftId });
    if (variant === 'before plain') {
      await f.session.capture(text(f, 't1', 'xem giúp anh bảng kê này'));
      f.advance(1000);
    }
    await album(f);
    f.advance(1000);
    const follow = text(f, 't2', variant === 'negated' ? 'khoan lập phiếu chi theo ảnh' : variant === 'plain' ? 'xem giúp anh bảng này' : 'tạo phiếu chi theo ảnh nha');
    if (variant === 'forwarded') follow.data.fw = true;
    if (variant !== 'before plain') await f.session.capture(follow);
    f.advance(31_000);
    let { event } = (await f.receive()).data;
    if (variant === 'before plain') {
      assert.equal(event.messageId, 't1', 'a text without intent still goes first and alone'); await f.ack(event.id);
      ({ event } = (await f.receive()).data);
    }
    assert.ok(event.media, variant); assert.equal(event.statementOrderId, undefined, variant); assert.equal(event.statementConfirm, undefined, variant);
    // Không có ý ⇒ không có mã.
    assert.equal(event.statementReason, { 'draft refused': 'server_refused' }[variant], variant);
    assert.equal(event.statementReasonSoft, undefined, variant);
    assert.deepEqual(orders, [], variant);
    assert.equal(drafts.length, variant === 'draft refused' ? 1 : 0, variant);
  }
});

// ── Đợt 2 (09/12/2026): chữ và ảnh luôn đi cùng nhau; tư cách không phụ thuộc siêu dữ liệu album ──
const intentLine = 'lập phiếu chi theo bảng kê này giúp anh';
const incidentLayout = '1765181949008';
// Đợt 3b: ảnh thứ tư trở đi có URL riêng (p4, p5 …); distinctMedia trả mỗi URL một ảnh khác nhau (first/second/third/pN).
const photoUrl = index => `https://photo-stal.zdn.vn/${['first', 'second', 'third'][index] ?? `p${index + 1}`}.jpg`;
const distinctMedia = url => () => {
  const name = String(url).match(/\/(first|second|third|p(\d+))\.jpg$/);
  const width = 640 + (!name ? 0 : name[2] ? Number(name[2]) : ['first', 'second', 'third'].indexOf(name[1]) + 1);
  return new Response(jpeg({ width }), { headers: { 'content-type': 'image/jpeg' } });
};
const twoPhotos = async (f, frame = () => ({}), { gap = 1, forwardFirst = false, count = 2 } = {}) => {
  for (let index = 0; index < count; index++) {
    const message = photo(f, `10${index + 1}`, { ...frame(index), url: photoUrl(index) });
    if (forwardFirst && index === 0) message.data.fw = true;
    await f.session.capture(message);
    if (index < count - 1) f.advance(gap);
  }
  await f.flush();
};

async function lightFixture(t, overrides = {}) {
  const sent = [], input = [], levels = [];
  const f = await fixture(t, {
    serve: distinctMedia,
    brighten: async (bytes, level = 0) => {
      levels.push(level);
      const { width } = imageDetails(bytes);
      input.push(width);
      return jpeg({ width: width + 100, orientation: 1 });
    },
    sendMessage: async (payload, to, type) => {
      sent.push({ payload, to, type });
      return payload.attachments ? { message: null, attachment: payload.attachments.map((_, i) => ({ msgId: String(801 + i) })) }
        : { message: { msgId: 800 }, attachment: [] };
    }, ...overrides,
  });
  await f.receive();
  return { ...f, sent, input, levels, outbound: () => createNativeJournal(f.config.stateRoot, channel).values('outbound'),
    consume: async () => {
      f.advance(3001);
      assert.equal((await f.receive()).data.status, 'empty');
      await f.flush();
    } };
}

test('10 ảnh phòng, làm sáng 5 ảnh đầu trước hoặc sau ACK, chỉ gửi một album về đúng DM', async t => {
  for (const afterAck of [true, false]) {
    const f = await lightFixture(t);
    await twoPhotos(f, i => albumFrame('999', 9 - i, 10), { count: 10 });
    if (afterAck) {
      f.advance(31000);
      const { event } = (await f.receive()).data;
      assert.equal(event.media.length, 10);
      await f.ack(event.id);
      assert.notEqual((await f.media(event.id)).status, 200);
    }
    const request = text(f, '299', 'Làm sáng đẹp giữ nguyên ảnh gốc cho tôi 5 ảnh');
    await f.session.capture(request);
    await f.consume();
    await f.session.capture(request);
    await f.consume();
    assert.deepEqual(f.input, [650, 649, 648, 647, 646]);
    assert.equal(f.sent.length, 1);
    const [{ payload, to, type }] = f.sent;
    assert.deepEqual([to, type, payload.msg], ['200', 0, '']);
    assert.equal(payload.attachments.length, 5);
    payload.attachments.forEach(({ filename, data, metadata }, i) => {
      assert.equal(filename, 'anh-sang-' + (i + 1) + '.jpg');
      assert.ok(Buffer.isBuffer(data));
      assert.deepEqual(metadata, { width: 750 - i, height: 480, totalSize: data.length });
    });
    assert.equal(f.outbound()[0].messageId, '805');
    assert.ok(f.journal().every(r => r.status === 'accepted' && !('text' in r)));
  }
});

// Zalo PC marks the copied images as forwards. The only instruction is the
// sender's subsequent text, never the caption or the embedded reference.
async function pcAlbum(f, { count = 7, change } = {}) {
  for (let i = 0; i < count; i++) {
    const params = { group_layout_id: 991, is_group_layout: 1, id_in_group: count - 1 - i, total_item_in_group: count };
    const m = photo(f, 'frame' + i, { layout: 991, url: photoUrl(i),
      extra: { reference: { type: 3, data: '{"msg":"Làm sáng ảnh số 1"}' } } });
    change?.(m.data, params, i);
    m.data.content.params = JSON.stringify(params);
    await f.session.capture(m);
    f.advance(2);
  }
  await f.flush();
}

test('Zalo PC: seven forwarded photos need a separate direct follow-up before or after ACK', async t => {
  for (const afterAck of [false, true]) {
    const f = await lightFixture(t);
    await pcAlbum(f);
    if (afterAck) {
      f.advance(31000);
      const { event } = (await f.receive()).data;
      assert.equal(event.media.length, 7);
      assert.equal(event.statementAlbum, undefined);
      assert.match(event.text, /Tin forward/);
      await f.ack(event.id);
    } else f.advance(4000);
    const request = text(f, '299', 'làm sáng đẹp ảnh tự nhiên không thay đổi chi tiết');
    await f.session.capture(request);
    await f.consume();
    await f.session.capture(request);
    await f.consume();
    assert.deepEqual(f.input, [647, 646, 645, 644, 643, 642, 641]);
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].to, channel.pairedUid);
    assert.equal(f.sent[0].payload.attachments.length, 7);
    assert.equal(f.outbound()[0].messageId, '807');
  }
});

const originalEdits = [
  'làm sáng đẹp ảnh tự nhiên , không ám vàng nệm làm cho gọn gàng lại dày dặn',
  'tạo ảnh mới theo hướng: ánh sáng tự nhiên, màu trung tính không ám vàng, nệm phẳng gọn và dày dặn hơn giữ lại các chi tiết gốc của phòng',
];
test('Lệnh có ảnh gốc không bao giờ được chuyển sang vẽ chỉ từ chữ', () => {
  for (const line of [...originalEdits, 'Tạo ảnh mới giữ nguyên phòng', 'Tạo ảnh từ ảnh trên',
    '1. Vẽ nhà giữ lại chi tiết gốc. 2. Đọc PDF', 'Tạo ảnh mới không thay đổi bố cục']) {
    assert.equal(imageCommand({text:line}),null);
  }
  assert.equal(imageCommand({text:'Vẽ một ngôi nhà mái đỏ bên hồ'}),'Vẽ một ngôi nhà mái đỏ bên hồ');
  for (const sep of [' ', '\n', '\r\n']) {
    assert.equal(imageCommand({text:'1. Vẽ ngôi nhà mái đỏ.'+sep+'2. Đọc PDF và giữ nguyên bố cục khi xuất Word.'}), 'Vẽ ngôi nhà mái đỏ.');
    assert.equal(imageCommand({text:'1. Vẽ ngôi nhà mái đỏ.'+sep+'Giữ nguyên chi tiết gốc.\n2. Đọc PDF'}), null);
  }
});
test('Zalo PC 18h11 và 18h12 chỉ dùng 7 ảnh gốc, bỏ qua CRM và phản hồi hai lần trong đúng DM', async t => {
  const f = await lightFixture(t);
  await pcAlbum(f);
  const poll = async () => {
    const raw = await f.raw('/v1/receive', { generation: channel.generation, accept: ACCEPT }, channel.token, true);
    return raw.json();
  };
  const answer = (ticket, status = 'no_bed') => f.request('/v1/room-edit', {
    generation: channel.generation, ticket, status, polygon: [], png: ''
  });
  // 18:10:43 album, automatic ACK after 30s. The two direct requests
  // are 37s and 98s after receipt of the last photo.
  f.advance(31000);
  const {event} = await poll();
  assert.equal(event.media.length,7);
  await f.ack(event.id);
  assert.equal(f.sent.length,0);
  for (const [i,line] of originalEdits.entries()) {
    f.advance(i ? 57900 : 6000);
    await f.session.capture(text(f,'bed'+i,line));
    f.advance(3100);
    assert.equal((await poll()).status,'empty');
    await f.flush();
    for (let j=0;j<7;j++) {
      const frame=await poll();
      assert.equal(frame.status,'room_edit');
      assert.equal(frame.profile,channel.profile);
      assert.equal(imageDetails(Buffer.from(frame.jpeg,'base64')).width,747-j);
      assert.equal((await poll()).status,'empty');
      assert.equal((await answer('bad')).data.status,'unavailable');
      assert.equal((await answer(frame.ticket, j === 1 ? 'failed' : 'no_bed')).data.status,'accepted');
      assert.equal((await answer(frame.ticket)).data.status,'unavailable');
      await f.flush();
    }
    assert.equal(f.sent.length,(i+1)*2);
    assert.equal(f.sent.at(-2).payload.attachments.length,7);
    assert.match(f.sent.at(-1).payload.msg,/cân bằng màu 7 ảnh.*Chưa chỉnh được nệm/);
    assert.ok(f.sent.every(s=>s.to===channel.pairedUid));
    assert.deepEqual(f.input.slice(-7), [647,646,645,644,643,642,641]);
  }
});
test('Mất ảnh, đổi phiên hoặc nhận đính chính thì không trả ảnh cũ hay vẽ thay', async t=>{
  const f = await lightFixture(t);
  await f.session.capture(text(f,'missing',originalEdits[1]));
  f.advance(16001);
  await f.consume();
  assert.equal(f.sent.length,1);
  assert.match(f.sent[0].payload.msg,/ảnh/);
  assert.equal(f.sent[0].payload.attachments,undefined);
  await pcAlbum(f);
  await f.session.capture(text(f,'bedother',originalEdits[0]));
  f.advance(7000);
  const poll = async () => (await f.raw('/v1/receive', { generation: channel.generation, accept: ACCEPT }, channel.token, true)).json();
  assert.equal((await poll()).status,'empty');
  await f.flush();
  const frame=await poll();
  assert.equal(frame.status,'room_edit');
  await f.session.capture(text(f,'correct','Không gửi'));
  assert.equal((await f.request('/v1/room-edit',{generation:channel.generation,ticket:frame.ticket,status:'no_bed',polygon:[],png:''})).data.status,'unavailable');
  await poll();
  await f.flush();
  assert.equal(f.sent.length,1);
});

test('Lệnh sửa kế tiếp trong lúc AI xử lý tiếp quản bản gốc, từ chối kết quả cũ', async t=>{
  const f=await lightFixture(t);
  await pcAlbum(f);
  await f.session.capture(text(f,'oldedit',originalEdits[0]));
  f.advance(7000);
  const poll=async()=> (await f.raw('/v1/receive',{generation:channel.generation,accept:ACCEPT},channel.token,true)).json();
  assert.equal((await poll()).status,'empty');
  await f.flush();
  const old=await poll();
  assert.equal(old.status,'room_edit');
  f.advance(61000);
  await f.session.capture(text(f,'newedit',originalEdits[1]));
  await poll();
  await f.flush();
  assert.equal((await poll()).status,'empty');
  await f.flush();
  const latest=await poll();
  assert.equal(latest.status,'room_edit');
  assert.notEqual(latest.ticket,old.ticket);
  assert.equal(latest.sha256,old.sha256);
  assert.equal((await f.request('/v1/room-edit',{generation:channel.generation,ticket:old.ticket,status:'no_bed',polygon:[],png:''})).data.status,'unavailable');
  assert.equal(f.sent.length,0);
});
const lightAgain = 'làm sáng đẹp ảnh tự nhiên không thay đổi chi tiết';
test('Zalo PC: lệnh mới ngay sau kết quả làm sáng lại từ 7 ảnh gốc, bản lặp ID không gửi thêm', async t => {
  for (const afterAck of [true, false]) {
    const f = await lightFixture(t);
    await pcAlbum(f);
    if (afterAck) {
      f.advance(31000);
      await f.ack((await f.receive()).data.event.id);
    } else f.advance(8000);
    for (const [i, line] of [lightAgain, lightAgain, 'Làm sáng thêm'].entries()) {
      const command = text(f, 'again' + i, line);
      await f.session.capture(command);
      await f.consume();
      assert.equal(f.sent.length, i + 1);
      assert.equal(f.sent[i].payload.attachments?.length, 7);
      assert.equal(f.sent[i].to, channel.pairedUid);
      assert.deepEqual(f.input.slice(-7), [647, 646, 645, 644, 643, 642, 641]);
      assert.deepEqual(f.levels.slice(-7), Array(7).fill(i));
      await f.session.capture(command);
      await f.consume();
      assert.equal(f.sent.length, i + 1);
      f.advance(9000);
    }
    assert.equal(f.outbound().length, 3);
    assert.equal(f.journal().length, 10);
  }
});

test('Zalo PC: hai phút để chỉnh tiếp tính từ ảnh cuối dù album đến trong nhiều giây', async t => {
  const f = await lightFixture(t);
  await pcAlbum(f, { change: (_, params, index) => { if (index === 0) f.advance(10000); } });
  f.advance(10000);
  await f.session.capture(text(f, 'first', lightAgain));
  await f.consume();
  assert.equal(f.sent[0].payload.attachments.length, 7);
  f.advance(102000);
  await f.session.capture(text(f, 'second', lightAgain));
  await f.consume();
  assert.equal(f.sent[1]?.payload.attachments?.length, 7);
  f.advance(3000);
  await f.session.capture(text(f, 'third', lightAgain));
  f.advance(16000);
  await f.consume();
  assert.equal(f.input.length, 14);
});

test('Làm sáng thêm giữ đúng ảnh đã chọn, không kéo dài hạn hay vượt qua tin xen giữa', async t => {
  for (const mode of ['subset', 'expired', 'reset', 'sticker', 'session', 'stale', 'replaced']) {
    const f = await lightFixture(t);
    await pcAlbum(f);
    f.advance(8000);
    const first = text(f, 'first', 'Làm sáng ảnh số 3, 1');
    await f.session.capture(first);
    await f.consume();
    assert.deepEqual(f.input, [645, 647]);
    if (mode === 'expired') f.advance(110000);
    if (mode === 'sticker') await f.session.capture(file(f, 'other', 'chat.sticker'));
    if (mode === 'reset') {
      await f.session.capture(text(f, 'reset', '/new'));
      await f.receive();
    }
    if (mode === 'replaced') {
      await f.session.capture(photo(f, 'newer', { url: photoUrl(8) }));
      await f.flush();
    }
    const session = mode === 'session' ? f.reattach() : f.session;
    const next = text(f, 'second', 'Làm sáng thêm');
    if (mode === 'stale') next.data.ts = String(Number(first.data.ts) - 1);
    await session.capture(next);
    f.advance(16000);
    await f.consume();
    assert.deepEqual(f.input, mode === 'subset' ? [645, 647, 645, 647] : mode === 'replaced' ? [645, 647, 649] : [645, 647], mode);
  }
});

test('Zalo PC: copies cannot grant authorisation from captions or mixed, incomplete or stale albums', async t => {
  for (const mode of ['caption', 'textFirst', 'forwardedCommand', 'quote', 'mixed', 'missing', 'position', 'reset', 'stale']) {
    const f = await lightFixture(t);
    const ask = text(f,'299','làm sáng ảnh');
    if (mode === 'textFirst') await f.session.capture(ask);
    await pcAlbum(f, { count: 2, change(data, params, i) {
      if (mode === 'caption') data.content.title = 'làm sáng ảnh';
      if (mode === 'quote') data.quote = { ownerId: '333' };
      if (mode === 'mixed' && i === 0) delete data.reference;
      if (mode === 'missing') params.total_item_in_group = 3;
      if (mode === 'position') params.id_in_group = 1;
    } });
    if (mode === 'reset') {
      await f.session.capture(text(f,'reset','/reset'));
      await f.receive();
    }
    if (mode === 'stale') f.advance(121000);
    if (mode === 'forwardedCommand') ask.data.reference = { type: 3 };
    if (!['caption', 'textFirst'].includes(mode)) await f.session.capture(ask);
    f.advance(31000);
    await f.receive();
    await f.flush();
    assert.equal(f.input.length, 0, mode);
    assert.equal(f.sent.some(row => row.payload.attachments), false, mode);
  }
});

test('Zalo PC: forwarded album still cannot be used as a CRM statement', async t => {
  const orders = [];
  const f = await lightFixture(t, { registerStatementOrder: async () => { orders.push(true); } });
  await pcAlbum(f, { count: 2 });
  await f.session.capture(text(f, 'order', intentLine));
  f.advance(4000);
  const { event } = (await f.receive()).data;
  assert.equal(event.statementOrderId, undefined);
  assert.equal(event.statementReason, 'forwarded');
  assert.deepEqual(orders, []);
  assert.equal(f.sent.length, 0);
});

test('Làm sáng tự nhiên cả album bảy ảnh sau khi nhận, chỉ trả bản sao một lần cho người gửi', async t => {
  const f = await lightFixture(t);
  await twoPhotos(f, i => albumFrame('999', i, 7), { count: 7 });
  f.advance(31000);
  const { event } = (await f.receive()).data;
  await f.ack(event.id);
  const request = text(f, '299', 'làm sáng đẹp ảnh tự nhiên không thay đổi chi tiết');
  await f.session.capture(request);
  await f.consume();
  await f.session.capture(request);
  await f.consume();
  assert.equal(f.input.length, 7);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].to, channel.pairedUid);
  assert.equal(f.sent[0].payload.attachments.length, 7);
});

test('Gõ trước ảnh, chỉ giữ một lệnh làm sáng trong cửa sổ chờ', async t => {
  const f = await lightFixture(t);
  await f.session.capture(photo(f, '663'));
  await f.flush();
  f.advance(31000);
  await f.ack((await f.receive()).data.event.id);
  f.advance(121000);
  await f.receive();
  await f.session.capture(text(f, '171', 'Làm sáng 1 ảnh'));
  await f.consume();
  assert.equal(f.sent.length, 0);
  await twoPhotos(f);
  await f.consume();
  assert.deepEqual(f.input, [641]);
  assert.equal(f.sent.length, 1);
});

test('Tin đính chính sau yêu cầu làm sáng ảnh đã ACK không phát ảnh', async t => {
  const f = await lightFixture(t);
  await twoPhotos(f);
  f.advance(31000);
  await f.ack((await f.receive()).data.event.id);
  await f.session.capture(text(f, '177', 'làm sáng ảnh'));
  await f.session.capture(text(f, '178', 'không gửi'));
  await f.consume();
  assert.equal(f.sent.length, 0);
  assert.equal((await f.receive()).data.event.text, 'không gửi');
});

test('Chú thích chọn đúng thứ tự ảnh, không mở API gửi tệp cho model', async t => {
  const f = await lightFixture(t);
  await twoPhotos(f, () => ({ caption: 'Làm sáng ảnh số 3, 1' }), { count: 3 });
  await f.consume();
  assert.deepEqual(f.input, [643, 641]);
  assert.deepEqual(f.sent[0].payload.attachments.map(a => a.filename), ['anh-sang-3.jpg', 'anh-sang-1.jpg']);
  assert.equal((await f.request('/v1/send', { generation: channel.generation, requestId: '123', text: 'a', attachments: [] })).status, 400);
});

test('Không gửi thiếu hoặc lấy ảnh cũ, chuyển tiếp, trích dẫn, ảnh lẫn hai lượt hay sau reset', async t => {
  for (const mode of ['missing', 'partial', 'position', 'forward', 'split', 'expired', 'reset', 'sticker', 'session', 'rejected', 'quote']) {
    const f = await lightFixture(t);
    await twoPhotos(f, i => mode === 'partial' ? albumFrame('50', i, 3) : mode === 'position' ? albumFrame('51', 0, 2) :
      mode === 'split' ? { layout: String(99 + i) } : mode === 'quote' ? { extra: { quote: { ownerId: '123' } } } : {},
      { forwardFirst: mode === 'forward' });
    f.advance(31000);
    const { event } = (await f.receive()).data;
    await f.ack(event.id, mode === 'rejected' ? 'rejected' : 'accepted');
    if (mode === 'expired') f.advance(100000);
    if (mode === 'sticker') await f.session.capture(file(f, '777', 'chat.sticker'));
    if (mode === 'reset') {
      await f.session.capture(text(f, '778', '/reset'));
      assert.equal((await f.receive()).data.event.text, '/reset');
    }
    const session = mode === 'session' ? f.reattach() : f.session;
    await session.capture(text(f, '779', mode === 'missing' ? 'làm sáng 3 ảnh' : 'làm sáng ảnh'));
    f.advance(15001);
    await f.consume();
    assert.equal(f.input.length, 0, mode);
    assert.equal(f.sent.length, 1, mode);
    assert.ok(f.sent[0].payload.msg && !f.sent[0].payload.attachments, mode);
  }
});

test('Lỗi xử lý giữa bộ không gửi dở, mất phiên khi làm sáng không gửi qua phiên mới', async t => {
  for (const change of [true, false]) {
    let n = 0;
    const f = await lightFixture(t, { brighten: async () => {
      if (++n === 2) {
        if (!change) throw new Error('private-decoder-error');
        f.reattach();
      }
      return jpeg();
    } });
    await twoPhotos(f, () => ({ caption: 'làm sáng ảnh' }));
    await f.consume();
    assert.equal(n, 2);
    assert.equal(f.sent.length, change ? 0 : 1);
    if (!change) assert.match(f.sent[0].payload.msg, /chưa gửi ảnh nào/);
    assert.doesNotMatch(JSON.stringify([f.sent, f.faults]), /private-decoder-error/);
  }
});

test('Thiếu hoặc lặp mã biên nhận ảnh giữ chặn gửi lại kể cả với ID mới', async t => {
  for (const ids of [['801'], ['801', '801'], ['801', 0]]) {
    let calls = 0;
    const f = await lightFixture(t, { sendMessage: async () => {
      calls++;
      return { attachment: ids.map(msgId => ({ msgId })) };
    } });
    await twoPhotos(f, () => ({ caption: 'làm sáng ảnh' }));
    await f.consume();
    assert.equal(f.outbound()[0].status, 'outcome_unknown');
    assert.equal((await f.request('/v1/send', { generation: channel.generation, requestId: 'retry', text: 'a' })).data.status, 'outcome_unknown');
    assert.equal(calls, 1);
  }
});

test('Lệnh hàng loạt tiếng Việt kèm hai ảnh Zalo PC giữ nguyên chữ, chỉ cấp một mã cho cả đợt', async t => {
  for (const line of ['Tạo phiếu chi hàng loạt', 'lap hang loat phieu chi nhe', 'lập giúp anh phiếu chi theo danh sách này',
    'tạo phiếu chi hàng loạt tính vào kỳ tháng 11', 'lập phiếu chi hàng loạt kỳ 11/2026',
    'Tạo phiếu chi hàng loạt tính vào tháng 11', 'tạo 23 phiếu chi kèm theo 2 ảnh này',
    'tạo trước tất cả phiếu chi sau đó tạo 2 phiếu thu về tòa A và tòa B kèm 2 hình đính kèm vào tất cả phiếu thu chi']) {
    const { f, drafts, orders } = await looseFixture(t);
    await f.session.capture(text(f, 'cmd', line));
    f.advance(700);
    await twoPhotos(f, () => ({}));
    f.advance(3000);
    const { event } = (await f.receive()).data;
    assert.equal(event.text, line);
    assert.equal(event.media.length, 2);
    assert.equal(event.statementOrderId, draftId);
    assert.deepEqual(drafts.map(d => d.text), [line]);
    assert.deepEqual(orders, []);
  }
  for (const line of ['gửi ảnh để tạo phiếu chi hàng loạt', 'hôm qua tạo phiếu chi hàng loạt bị lỗi', 'tạo phiếu chi hàng loạt chưa?',
    'chưa tạo phiếu chi hàng loạt', 'tạo phiếu chi hàng loạt nếu được', '“tạo phiếu chi hàng loạt”', 'tạo phiếu chi hàng loạt\nchỉ xem trước',
    'tạo phiếu chi hàng loạt 500k', 'đừng lập hàng loạt phiếu chi', 'tạo phiếu thu hàng loạt', 'tạo phiếu chi hàng loạt kỳ 13',
    'tạo phiếu chi hàng loạt ký tháng 11', 'tạo phiếu chi hàng loạt kỳ 11', 'lập phiếu chi hàng loạt kỳ 13/2026'])
    assert.equal(isExpenseStatementIntent(line), false, line);
});

test('Lệnh hàng loạt có nguồn ảnh vẫn phải là câu sai khiến, chỉ nhận một kỳ rõ ràng', async t => {
  for (const line of ['Hôm qua tạo phiếu chi hàng loạt theo ảnh bị lỗi', 'Tạo phiếu chi hàng loạt theo ảnh nếu được',
    'tạo phiếu chi hàng loạt theo bảng kê, chỉ xem trước', 'ví dụ lập phiếu chi theo danh sách này kèm ảnh',
    'tạo phiếu chi hàng loạt theo ảnh ký tháng 11', 'lập phiếu chi hàng loạt theo ảnh kỳ 13/2026',
    'tạo phiếu chi hàng loạt theo ảnh kỳ tháng 11\nkỳ tháng 12', 'tạo phiếu chi hàng loạt\nchỉ xem trước',
    'tạo phiếu chi hàng loạt theo bảng kê kèm 2 ảnh, nếu được chia cho 2 tòa', 'lập phiếu chi hàng loạt ngày lập 31/02/2026',
    'lập phiếu chi hàng loạt kỳ 10/2026\nkỳ 11/2026', 'lập phiếu chi hàng loạt\nngày lập 03/12/2026',
    'tạo phiếu chi hàng loạt\nkỳ 11/2026 nếu được', 'tạo phiếu chi hàng loạt\nkỳ 11', 'tạo phiếu chi hàng loạt\nký tháng 11'])
    assert.equal(isExpenseStatementIntent(line), false, line);
  for (const line of ['Lập phiếu chi hàng loạt theo ảnh, kỳ tháng 11 năm 2026', 'Tạo phiếu chi hàng loạt tính vào tháng trước',
    'Tạo phiếu chi hàng loạt kèm 2 hình này kỳ tháng này', 'Tạo phiếu chi hàng loạt\nTính vào kỳ tháng 11',
    'Tạo phiếu chi hàng loạt\nkỳ 11/2026', 'Lập hàng loạt phiếu chi, ngày lập 03/12/2026\nkỳ 11/2026',
    'Tạo phiếu chi hàng loạt theo bảng kê kèm 2 ảnh, dòng thu hồi chia cho 2 tòa, tính vào kỳ tháng 11, ngày lập 03/12/2026']) {
    const { f, drafts, orders } = await looseFixture(t);
    await twoPhotos(f);
    f.advance(700);
    for (const [index, part] of line.split('\n').entries()) {
      await f.session.capture(text(f, 'cmd' + index, part));
      f.advance(100);
    }
    f.advance(3000);
    const { event } = (await f.receive()).data;
    assert.equal(event.statementOrderId, draftId, line);
    assert.equal(event.text, line);
    assert.deepEqual(drafts.map(row => [row.text, row.messages.length]), [[line, line.split('\n').length]]);
    assert.deepEqual(orders, []);
  }
});

test('Lệnh nhiều phiếu không đọc lời kể, ví dụ, yêu cầu xem trước thành lệnh lập', () => {
  for (const line of ['Hôm qua tạo 23 phiếu chi kèm theo 2 ảnh bị lỗi', 'ví dụ tạo trước tất cả phiếu chi rồi tạo 2 phiếu thu kèm 2 hình',
    'tạo 23 phiếu chi kèm 2 ảnh, chỉ xem trước', 'tạo 23 phiếu chi theo ảnh nếu được', orderCaption + ' Khoan ghi.'])
    assert.equal(isExpenseStatementIntent(line), false, line);
});

test('Chú thích hoặc Trả lời nêu hai ảnh, nhóm chỉ có một hoặc ba ảnh thì không cấp lệnh', async t => {
  for (const count of [1, 3]) for (const path of ['caption', 'reply', 'cached']) {
    const { f, drafts, orders } = await looseFixture(t, { serve: distinctMedia });
    const firstSentAt = f.clock.at;
    await twoPhotos(f, i => path === 'caption' && i === count - 1 ? { caption: orderCaption } : {}, { count });
    if (path === 'cached') {
      f.advance(30_000);
      const { event } = (await f.receive()).data;
      assert.equal((await f.request('/v1/ack', { generation: channel.generation, eventId: event.id, status: 'accepted', statementPhotoRefs: refsFor(count) })).status, 200);
    }
    if (path !== 'caption') {
      const msg = text(f, 'cmd', orderCaption);
      msg.data.quote = { ownerId: channel.pairedUid, globalMsgId: '101', ts: firstSentAt };
      await f.session.capture(msg);
    }
    f.advance(3_000);
    const { event } = (await f.receive()).data;
    assert.equal(event.statementReason, 'photo_count', path + count);
    assert.equal(event.statementOrderId, undefined);
    assert.equal(drafts.length + orders.length, 0);
  }
});

test('Lệnh nhiều phiếu nêu số ảnh nhưng Zalo không có bộ đếm: đối chiếu cả nhóm đang chờ và đã ACK', async t => {
  for (const line of ['Tạo phiếu chi hàng loạt kèm hai hình này', 'Tạo 23 phiếu chi kèm theo 2 ảnh này',
    'Tạo trước tất cả phiếu chi sau đó tạo 2 phiếu thu về tòa A và tòa B kèm 2 hình đính kèm vào tất cả phiếu thu chi']) {
    for (const [count, cached] of [[1, false], [3, false], [1, true], [2, true]]) {
      const { f, drafts, orders } = await looseFixture(t, { serve: distinctMedia });
      await twoPhotos(f, () => ({}), { count });
      if (cached) {
        f.advance(30_000);
        const { event } = (await f.receive()).data;
        await f.request('/v1/ack', { generation: channel.generation, eventId: event.id, status: 'accepted', statementPhotoRefs: refsFor(count) });
      }
      f.advance(700);
      await f.session.capture(text(f, 'cmd', line));
      f.advance(3_000);
      const { event } = (await f.receive()).data;
      assert.equal(event.statementOrderId, count === 2 ? draftId : undefined, line);
      assert.equal(event.statementReason, count === 2 ? undefined : 'photo_count', line);
      assert.equal(drafts.length, count === 2 ? 1 : 0);
      assert.deepEqual(orders, []);
      if (cached) assert.ok(!f.journal().some(record => isStatementAlbumReceipt(record.text)), 'do not reuse the receipt');
    }
  }
});

test('Đợt 2 sự cố 08/12: intent text then two photos 0.7 s later is ONE event with a draft, with no, string or standard album fields', async t => {
  const variants = {
    'no album metadata': () => ({}),
    'string counters': index => ({ layout: incidentLayout, extra: { groupLayoutId: incidentLayout, isGroupLayout: '1',
      idInGroup: String(index), totalItemInGroup: '2' } }),
    'standard frames': index => albumFrame(incidentLayout, index),
  };
  for (const [variant, frame] of Object.entries(variants)) {
    const { f, drafts, orders } = await looseFixture(t);
    await f.session.capture(text(f, 't1', intentLine));
    const typedAt = f.clock.at;
    f.advance(700);
    await twoPhotos(f, frame);
    f.advance(2_999);
    assert.equal((await f.receive()).data.status, 'empty', variant + ': the text never leaves without the settling photos');
    f.advance(1);
    const { event } = (await f.receive()).data;
    assert.equal(event.text, intentLine, variant); assert.equal(event.parts, 3, variant); assert.equal(event.media.length, 2, variant);
    assert.equal(event.statementOrderId, draftId, variant); assert.equal(event.statementConfirm, true, variant);
    assert.equal(event.statementReason, undefined, variant);
    assert.deepEqual(orders, [], variant);
    assert.deepEqual(drafts, [{ senderUid: channel.pairedUid, providerMessageId: '102', sentAt: typedAt + 701, text: intentLine,
      photos: event.media.map(({ sha256, mime, bytes }) => ({ sha256, mime, bytes })), messages: [{ messageId: 't1', sentAt: typedAt }] }], variant);
    assert.equal(new Set(drafts[0].photos.map(row => row.sha256)).size, 2);
    assert.deepEqual(f.faults.filter(code => code.startsWith('native_statement_')),
      ['native_statement_issued kind=draft photos=2 path=text_first merged=yes'], variant);
    // One shape line per received photo: field kinds only — never a value, UID, URL or text.
    const shapes = f.faults.filter(code => code.startsWith('native_photo_shape '));
    assert.equal(shapes.length, 2, variant);
    assert.doesNotMatch(shapes.join('\n'), new RegExp(`${incidentLayout}|zdn|http|${channel.pairedUid}|${channel.ownUid}|phiếu|\\bx[0-9]`), variant);
    const kind = { 'no album metadata': 'absent', 'string counters': 'string', 'standard frames': 'number' }[variant];
    assert.match(shapes[0], new RegExp(`^native_photo_shape group=\\{groupLayoutId:(absent|string),isGroupLayout:(absent|string|number),` +
      `idInGroup:${kind},totalItemInGroup:${kind}\\} sameLayout=none sentGapMs=na arrivedGapMs=na data=\\{`), variant);
    // A1: so với ảnh liền trước chỉ ghi khoá có trùng không và hai khoảng cách mili giây (giờ Zalo, giờ worker), không giá trị khoá.
    assert.match(shapes[1], new RegExp(`\\} sameLayout=${variant === 'no album metadata' ? 'nokey' : 'true'} sentGapMs=1 arrivedGapMs=1 data=\\{`), variant);
    assert.match(shapes[0], variant === 'no album metadata' ? / extraData=absent / : / extraData=json\{groupMediaMsg:\{groupLayoutId:string\}\} /, variant);
    await f.ack(event.id);
    assert.equal((await f.receive()).data.status, 'empty', variant + ': nothing else is delivered');
  }
});

test('Đợt 2: an ineligible group still travels in ONE event with the intent text, one closed reason, no order and one log line', async t => {
  // Đợt 3b: một hay ba ảnh nay đủ tư cách (test «Đợt 3b: 1..6 ảnh …»); bảy ảnh là photo_limit.
  const cases = { forwarded: 'forwarded', 'seven photos': 'photo_limit', 'same image': 'duplicate_photos',
    'download failed': 'photo_failed', 'photos apart': 'photos_apart', 'registrar throws': 'server_unavailable', 'registrar refuses': 'server_refused' };
  for (const [variant, reason] of Object.entries(cases)) {
    const serve = url => variant === 'download failed' && String(url).includes('second') ? () => new Response(null, { status: 404 })
      : variant === 'seven photos' ? distinctMedia(url) : statementMedia(variant === 'same image' ? 'first' : url);
    const draft = variant === 'registrar throws' ? async () => { throw new Error('registrar down'); }
      : variant === 'registrar refuses' ? async () => null : sqlDraft;
    const { f, drafts, orders } = await looseFixture(t, { serve, draft });
    await f.session.capture(text(f, 't1', intentLine));
    f.advance(700);
    const count = variant === 'seven photos' ? 7 : 2;
    await twoPhotos(f, () => ({}), { count, gap: variant === 'photos apart' ? 5_000 : 1, forwardFirst: variant === 'forwarded' });
    f.advance(3_000);
    const { event } = (await f.receive()).data;
    assert.equal(event.media.length, count, variant);
    assert.ok(event.text.endsWith(intentLine), variant);
    assert.equal(event.statementOrderId, undefined, variant); assert.equal(event.statementConfirm, undefined, variant);
    assert.equal(event.statementAlbum, undefined, variant);
    assert.equal(event.statementReason, reason, variant);
    assert.equal(event.statementReasonSoft, undefined, variant);
    assert.deepEqual(orders, [], variant);
    assert.equal(drafts.length, variant.startsWith('registrar') ? 1 : 0, variant);
    assert.deepEqual(f.faults.filter(code => /^native_statement_(not_)?issued /.test(code)),
      [`native_statement_not_issued reason=${reason} photos=${count} path=text_first merged=yes`], variant);
    if (variant === 'registrar throws') assert.ok(f.faults.includes('native_statement_draft_unavailable'));
    await f.ack(event.id);
    assert.equal((await f.receive()).data.status, 'empty', variant + ': the text is not delivered a second time');
  }
});

test('Đợt 2: photos first, the intent text typed within 30 seconds joins the same event and draft', async t => {
  const { f, drafts } = await looseFixture(t);
  await twoPhotos(f);
  const photosAt = f.clock.at;
  f.advance(20_000);
  assert.equal((await f.receive()).data.status, 'empty');
  await f.session.capture(text(f, 't2', intentLine));
  f.advance(3_000);
  const { event } = (await f.receive()).data;
  assert.equal(event.text, intentLine); assert.equal(event.statementOrderId, draftId); assert.equal(event.statementConfirm, true);
  assert.deepEqual(drafts.map(row => [row.providerMessageId, row.sentAt, row.messages]), [['102', photosAt, [{ messageId: 't2', sentAt: photosAt + 20_000 }]]]);
  assert.ok(f.faults.includes('native_statement_issued kind=draft photos=2 path=photo_first merged=yes'));
});

test('Đợt 2 mục 3: photos already delivered alone, then an intent text within 2 minutes gets a draft for THAT group, once', async t => {
  const refs = ['zimg_' + 'c'.repeat(32), 'zimg_' + 'd'.repeat(32)];
  for (const variant of ['issued', 'race', 'text between', 'too old', 'no photo refs', 'ineligible group', 'restart']) {
    const { f, drafts } = await looseFixture(t, { serve: variant === 'ineligible group' ? () => statementMedia('first') : statementMedia });
    await twoPhotos(f);
    f.advance(30_000);
    const { event: photos } = (await f.receive()).data;
    assert.equal(photos.statementOrderId, undefined, variant); assert.equal(photos.statementReason, undefined, variant);
    assert.equal(photos.statementAlbum, variant === 'ineligible group' ? undefined : true, variant);
    const anchorAt = photos.sentAt + 1;
    await f.request('/v1/ack', { generation: channel.generation, eventId: photos.id, status: 'accepted',
      ...(variant === 'no photo refs' ? {} : { statementPhotoRefs: refs }) });
    if (variant === 'text between') {
      await f.session.capture(text(f, 't1', 'phòng 101 hư vòi nước'));
      await f.ack((await f.receive()).data.event.id);
    }
    f.advance(variant === 'too old' ? 121_000 : 5_000);
    let g = f, written = drafts;
    if (variant === 'restart') {
      // RAM only: after a restart the group is no longer linked to a later text (the reply path still works).
      await f.bridge.close();
      ({ f: g, drafts: written } = await looseFixture(t, { config: f.config }));
    }
    await g.session.capture(text(g, 't2', intentLine));
    const typedAt = g.clock.at;
    if (variant === 'race') {
      const answers = await Promise.all([g.receive(), g.receive()]);
      assert.deepEqual(answers.map(answer => answer.data.status).sort(), ['empty', 'message']);
    }
    let reply = variant === 'race' ? null : (await g.receive()).data;
    if (variant === 'too old' || variant === 'restart' || variant === 'text between') {
      assert.equal(reply.status, 'empty', variant + ': nothing usable before it, so the text waits for new photos');
      g.advance(15_000);
      reply = (await g.receive()).data;
    }
    if (variant === 'issued' || variant === 'race') {
      assert.equal(drafts.length, 1, variant);
      assert.deepEqual(drafts[0], { senderUid: channel.pairedUid, providerMessageId: '102', sentAt: anchorAt, text: intentLine,
        photos: photos.media.map(({ sha256, mime, bytes }) => ({ sha256, mime, bytes })), messages: [{ messageId: 't2', sentAt: typedAt }] });
      assert.ok(f.faults.includes('native_statement_issued kind=draft photos=2 path=photo_first merged=no'), variant);
      if (variant === 'issued') {
        assert.equal(reply.event.statementOrderId, draftId); assert.equal(reply.event.statementConfirm, true);
        assert.deepEqual(reply.event.statementCachedPhotos, photos.media.map(({ sha256, mime, bytes }, index) => ({ photoRef: refs[index], sha256, mime, bytes })));
        await f.ack(reply.event.id);
        // The receipt is spent: a second intent text cannot issue a second order for the same photos.
        await f.session.capture(text(f, 't3', intentLine));
        assert.equal((await f.receive()).data.status, 'empty');
        f.advance(15_000);
        const again = (await f.receive()).data.event;
        assert.equal(again.statementOrderId, undefined); assert.equal(again.statementReason, 'no_photos');
        assert.equal(drafts.length, 1);
      }
      continue;
    }
    const reason = { 'text between': 'text_between', 'too old': 'photos_too_old', 'no photo refs': 'photos_unavailable',
      'ineligible group': 'duplicate_photos', restart: 'no_photos' }[variant];
    assert.equal(reply.event.messageId, 't2', variant);
    assert.equal(reply.event.statementOrderId, undefined, variant); assert.equal(reply.event.statementReason, reason, variant);
    assert.deepEqual(written, [], variant);
    const path = variant === 'no photo refs' || variant === 'ineligible group' ? 'photo_first' : 'text_first';
    assert.ok(g.faults.includes(`native_statement_not_issued reason=${reason} photos=${path === 'photo_first' ? 2 : 0} path=${path} merged=no`), variant);
  }
});

test('Đợt 2: a racing poll, a listener restart or a worker restart never issues a second order for one photo group', async t => {
  const { f, drafts } = await looseFixture(t);
  await f.session.capture(text(f, 't1', intentLine));
  f.advance(700);
  await twoPhotos(f);
  f.advance(3_000);
  const answers = await Promise.all([f.receive(), f.receive(), f.receive()]);
  assert.deepEqual(answers.map(answer => answer.data.status).sort(), ['empty', 'empty', 'message']);
  assert.equal(drafts.length, 1);
  const { event } = answers.find(answer => answer.data.status === 'message').data;
  assert.equal(event.statementOrderId, draftId);
  // Zalo re-delivers the same messages to a re-attached listener (new connection) before and after the ACK.
  const again = f.reattach();
  const replay = async session => {
    await session.capture(text(f, 't1', intentLine));
    await session.capture(photo(f, '101', {}));
    await session.capture(photo(f, '102', { url: 'https://photo-stal.zdn.vn/second.jpg' }));
    await f.flush(); f.advance(31_000);
    assert.equal((await f.receive()).data.status, 'empty');
  };
  await replay(again);
  await f.ack(event.id);
  await replay(again);
  await f.bridge.close();
  const restart = await looseFixture(t, { config: f.config });
  await restart.f.session.capture(text(restart.f, 't1', intentLine));
  await restart.f.session.capture(photo(restart.f, '101', {}));
  await restart.f.session.capture(photo(restart.f, '102', { url: 'https://photo-stal.zdn.vn/second.jpg' }));
  await restart.f.flush(); restart.f.advance(31_000);
  assert.equal((await restart.f.receive()).data.status, 'empty');
  assert.equal(drafts.length + restart.drafts.length, 1);
});

// ── Đợt 2, review lượt 1 (A1, A3, B1–B6): hồi quy theo các probe của reviewer ──
const reviewRefs = ['zimg_' + 'c'.repeat(32), 'zimg_' + 'd'.repeat(32)];
const secondUrl = 'https://photo-stal.zdn.vn/second.jpg';
// Giờ Zalo ghi (ts) khác giờ worker nhận.
const at = (message, ts) => { message.data.ts = String(ts); return message; };
const sticker = (f, msgId) => base(f, { msgType: 'chat.sticker', msgId, content: { id: 1 } });
// Hai ảnh giao một mình (không chữ, không chú thích), adapter ACK kèm mã ảnh: bằng chứng v3 trong sổ + nhóm "vừa giao" trong RAM.
const photosAlone = async f => {
  await f.session.capture(photo(f, '101', {})); f.advance(1);
  await f.session.capture(photo(f, '102', { url: secondUrl }));
  await f.flush(); f.advance(30_000);
  const { event } = (await f.receive()).data;
  assert.equal(event.statementAlbum, true);
  await f.request('/v1/ack', { generation: channel.generation, eventId: event.id, status: 'accepted', statementPhotoRefs: reviewRefs });
  return event;
};
const statementNotes = f => f.faults.filter(code => /^native_statement_(not_)?issued /.test(code));

test('Đợt 2 A1 (P1a/P1b): photos the Zalo clock records 25 s apart never carry authority, even when they reach the worker together', async t => {
  for (const variant of ['direct caption', 'intent text first']) {
    const { f, drafts, orders } = await looseFixture(t);
    const t0 = f.clock.at;
    if (variant === 'intent text first') await f.session.capture(at(text(f, 't1', intentLine), t0));
    f.advance(26_000);
    // Bắt kịp sau kết nối lại: hai ảnh Zalo ghi cách nhau 25 s tới worker cách nhau 1 ms.
    await f.session.capture(at(photo(f, '101', { caption: variant === 'direct caption' ? orderCaption : '' }), t0 + 1_000));
    f.advance(1);
    await f.session.capture(at(photo(f, '102', { url: secondUrl }), t0 + 26_000));
    await f.flush(); f.advance(3_000);
    const { event } = (await f.receive()).data;
    assert.equal(event.media.length, 2, variant);
    assert.equal(event.statementOrderId, undefined, variant); assert.equal(event.statementReason, 'photos_apart', variant);
    assert.deepEqual([orders.length, drafts.length], [0, 0], variant);
    assert.ok(f.faults.includes(`native_statement_not_issued reason=photos_apart photos=2 path=${variant === 'direct caption' ? 'caption'
      : 'text_first'} merged=yes`), variant);
    // Dòng chẩn đoán của ảnh thứ hai: không khoá album, cách ảnh trước 25 000 ms theo giờ Zalo, 1 ms theo giờ worker.
    assert.ok(f.faults.some(code => code.startsWith('native_photo_shape ') && code.includes(' sameLayout=nokey sentGapMs=25000 arrivedGapMs=1 ')), variant);
  }
});

test('Đợt 2 A1 (P6): the same album key only bridges up to waitMs, by the Zalo clock and by the worker clock', async t => {
  // [biến thể, chờ trước, giờ Zalo ghi ảnh 2 so với ảnh 1, giờ worker nhận ảnh 2 so với ảnh 1, đủ tư cách]
  for (const [variant, lead, sentGap, arrivedGap, eligible] of [['20 s apart by both clocks', 0, 20_000, 20_000, true],
    ['30 s apart by both clocks', 0, 30_000, 30_000, true], ['31 s apart by the Zalo clock', 40_000, 31_000, 1, false],
    ['31 s apart by the worker clock', 0, 1, 31_000, false]]) {
    const { f } = await looseFixture(t);
    const t0 = f.clock.at;
    f.advance(lead);
    await f.session.capture(at(photo(f, '101', { layout: 'K777' }), t0));
    f.advance(arrivedGap);
    await f.session.capture(at(photo(f, '102', { layout: 'K777', url: secondUrl }), t0 + sentGap));
    await f.flush(); f.advance(30_000);
    const { event } = (await f.receive()).data;
    assert.equal(event.media.length, 2, variant);
    assert.equal(event.statementAlbum, eligible ? true : undefined, variant);
    assert.ok(f.faults.some(code => code.includes(` sameLayout=true sentGapMs=${sentGap} arrivedGapMs=${arrivedGap} `)), variant);
  }
});

test('Ảnh đã ACK: tin sau còn chờ ngăn cấp mã từ riêng lệnh đầu hoặc Reply, vẫn giao đủ hai tin', async t => {
  for (const reply of [false, true]) for (const extra of ['Tính vào kỳ tháng 11', 'chỉ xem trước']) {
    const { f, drafts, orders } = await looseFixture(t);
    const photos = await photosAlone(f);
    f.advance(500);
    const quote = { ownerId: channel.pairedUid, globalMsgId: '101', ts: photos.sentAt };
    const command = text(f, 'first', reply ? orderCaption : 'Tạo phiếu chi hàng loạt');
    if (reply) command.data.quote = quote;
    await f.session.capture(command);
    // Cùng ts, phân biệt bằng thứ tự worker nhận chứ không bằng đồng hồ Zalo.
    await f.session.capture(text(f, 'extra', extra));
    const first = (await f.receive()).data.event;
    assert.equal(first.messageId, 'first');
    assert.equal(first.statementOrderId, undefined);
    assert.equal(first.statementReason, 'text_between');
    assert.equal(first.statementCachedPhotos, undefined);
    assert.ok(!f.journal().some(record => isStatementAlbumReceipt(record.text)));
    assert.ok(f.journal().some(record => record.messageId === 'extra' && record.status === 'queued'));
    await f.ack(first.id);
    const second = (await f.receive()).data.event;
    assert.equal(second.messageId, 'extra');
    assert.equal(second.text, extra);
    assert.equal(second.statementOrderId, undefined);
    await f.ack(second.id);
    const retry = text(f, 'retry', orderCaption);
    retry.data.quote = quote;
    await f.session.capture(retry);
    const denied = (await f.receive()).data.event;
    assert.equal(denied.statementOrderId, undefined);
    assert.equal(denied.statementReason, 'photos_unavailable');
    assert.deepEqual([drafts, orders], [[], []]);
  }
});

test('Đợt 2 A3 (M5): the receipt spent by an intent text typed after the photos never authorizes a later Reply to the same photos', async t => {
  const { f, drafts, orders } = await looseFixture(t);
  const photos = await photosAlone(f);
  f.advance(5_000);
  await f.session.capture(text(f, 't2', intentLine));
  const issued = (await f.receive()).data.event;
  assert.equal(issued.statementOrderId, draftId); assert.equal(drafts.length, 1);
  await f.ack(issued.id);
  assert.ok(!f.journal().some(record => typeof record.text === 'string' && record.text.startsWith('native.expense.album.')), 'receipt spent');
  const reply = text(f, 't3', orderCaption);
  reply.data.quote = { ownerId: channel.pairedUid, globalMsgId: '101', ts: photos.sentAt, msg: 'untrusted quote' };
  await f.session.capture(reply);
  const answer = (await f.receive()).data.event;
  assert.equal(answer.statementOrderId, undefined); assert.equal(answer.statementReason, 'photos_unavailable');
  assert.deepEqual(orders, []); assert.equal(drafts.length, 1);
});

test('Đợt 2 A3 (M4b) + B5: a listener re-attached between the photos and the intent text never links them; the reason is photos_unavailable', async t => {
  const { f, drafts } = await looseFixture(t);
  await photosAlone(f);
  f.advance(5_000);
  const again = f.reattach();
  await again.capture(text(f, 't2', intentLine));
  assert.equal((await f.receive()).data.status, 'empty', 'no usable photos: the text waits for new ones');
  f.advance(15_000);
  const { event } = (await f.receive()).data;
  assert.equal(event.statementOrderId, undefined); assert.equal(event.statementReason, 'photos_unavailable');
  assert.deepEqual(drafts, []);
  assert.deepEqual(statementNotes(f), ['native_statement_not_issued reason=photos_unavailable photos=0 path=text_first merged=no']);
});

// Review lượt 3 (R1): ảnh và chữ cùng nhận trên listener CŨ, gắn lại xảy ra SAU cả hai nhưng TRƯỚC lần poll. Số chừa lúc gắn lại
// nằm sau cả hai tin nên adjacent() vẫn đúng: chỉ phép so nguồn ở photosBefore (M4b) chặn mục 3 cấp lệnh qua listener mới bằng
// ảnh của listener cũ.
test('Đợt 2 R1 (M4b): an intent text received on the OLD listener right after its photos, re-attached before the poll, is photos_unavailable with no RPC', async t => {
  const { f, drafts, orders } = await looseFixture(t);
  await photosAlone(f);
  f.advance(1_000);
  await f.session.capture(text(f, 't2', intentLine));   // listener 1, liền sau ảnh
  f.reattach();                                         // gắn lại trước lần poll kế tiếp
  assert.equal((await f.receive()).data.status, 'empty', 'photos of the old listener are not usable: the text waits for new ones');
  f.advance(15_000);
  const { event } = (await f.receive()).data;
  assert.equal(event.messageId, 't2');
  assert.equal(event.statementOrderId, undefined); assert.equal(event.statementConfirm, undefined);
  assert.equal(event.statementReason, 'photos_unavailable');
  assert.deepEqual([drafts.length, orders.length], [0, 0]);
  assert.deepEqual(statementNotes(f), ['native_statement_not_issued reason=photos_unavailable photos=0 path=text_first merged=no']);
});

test('Đợt 2 R1 (Reply): a Reply order received on the OLD listener, re-attached before the poll, gets no order and no RPC', async t => {
  const { f, drafts, orders } = await looseFixture(t);
  const photos = await photosAlone(f);
  f.advance(1_000);
  const reply = text(f, 't3', orderCaption);
  reply.data.quote = { ownerId: channel.pairedUid, globalMsgId: '101', ts: photos.sentAt };
  await f.session.capture(reply);                       // listener 1
  f.reattach();                                         // gắn lại trước lần poll kế tiếp
  const { event } = (await f.receive()).data;
  assert.equal(event.messageId, 't3');
  assert.equal(event.statementOrderId, undefined);
  // Hành vi sẵn có của đường Trả lời (không đổi ở lượt này): kết nối đã đổi lúc giao ⇒ server_unavailable.
  assert.equal(event.statementReason, 'server_unavailable');
  assert.deepEqual([drafts.length, orders.length], [0, 0]);
  assert.deepEqual(statementNotes(f), ['native_statement_not_issued reason=server_unavailable photos=0 path=reply merged=no']);
});

test('Đợt 2 A3 (M10): an intent text that went alone never links to photos received on a re-attached listener', async t => {
  const { f, drafts } = await looseFixture(t);
  await f.session.capture(text(f, 't1', intentLine));
  f.advance(15_000);
  const alone = (await f.receive()).data.event;
  assert.equal(alone.statementReason, 'no_photos'); await f.ack(alone.id);
  const again = f.reattach();
  f.advance(1_000);
  await again.capture(photo(f, '101', {})); f.advance(1);
  await again.capture(photo(f, '102', { url: secondUrl }));
  await f.flush(); f.advance(3_000);
  assert.equal((await f.receive()).data.status, 'empty', 'not awaited: the group waits for a typed command');
  f.advance(27_000);
  const { event } = (await f.receive()).data;
  assert.equal(event.statementOrderId, undefined); assert.equal(event.statementAlbum, true); assert.deepEqual(drafts, []);
});

test('Đợt 2 A3 (M6): the same photo repeated with a different forward mark makes the group ineligible', async t => {
  const { f, orders } = await looseFixture(t);
  await f.session.capture(photo(f, '101', { caption: orderCaption }));
  const repeat = photo(f, '101', {});
  repeat.data.fw = true;
  await f.session.capture(repeat);
  await f.session.capture(photo(f, '102', { url: secondUrl }));
  await f.flush(); f.advance(3_000);
  const { event } = (await f.receive()).data;
  assert.equal(event.media.length, 2); assert.equal(event.statementOrderId, undefined); assert.equal(event.statementReason, 'photo_conflict');
  assert.deepEqual(orders, []);
});

test('Đợt 2 A3 (M3, M3b) + B1: any message received between photos delivered alone and an intent text cuts the link, delivered or not', async t => {
  const between = {
    // Đợt 3b: ảnh chen giữa kèm câu lập phiếu chi là bảng kê MỘT ảnh của riêng nó (lệnh chờ xác nhận cho đúng ảnh đó).
    'photo with intent caption': async f => {
      await f.session.capture(photo(f, '201', { caption: 'tạo phiếu chi theo ảnh nha', url: 'https://photo-stal.zdn.vn/third.jpg' }));
      await f.flush(); f.advance(3_000);
      const { event } = (await f.receive()).data;
      assert.equal(event.statementOrderId, draftId); assert.equal(event.media.length, 1); await f.ack(event.id);
    },
    notice: async f => { await f.session.capture(file(f, 'n1')); const { event } = (await f.receive()).data; assert.equal(event.notice, 'file'); await f.ack(event.id); },
    sticker: async f => { await f.session.capture(sticker(f, 's1')); },
    'gateway command': async f => { await f.session.capture(text(f, 'c1', '/approve')); await f.ack((await f.receive()).data.event.id); },
    'stale message': async f => { await f.session.capture(at(text(f, 'old', 'tin cũ'), f.clock.at - 400_000)); },
    'invalid message': async f => { await f.session.capture(text(f, 'not valid!', 'tin sai khuôn')); },
    'quoted sticker': async f => { const quoted = sticker(f, 's2'); quoted.data.quote = { ownerId: channel.pairedUid }; await f.session.capture(quoted); },
  };
  for (const [variant, interrupt] of Object.entries(between)) {
    const { f, drafts, orders } = await looseFixture(t);
    await photosAlone(f);
    f.advance(1_000);
    await interrupt(f);
    f.advance(1_000);
    await f.session.capture(text(f, 't3', intentLine));
    let reply = (await f.receive()).data;
    if (reply.status === 'empty') { f.advance(15_000); reply = (await f.receive()).data; }
    assert.equal(reply.event.messageId, 't3', variant);
    assert.equal(reply.event.statementOrderId, undefined, variant); assert.equal(reply.event.statementReason, 'text_between', variant);
    // Lệnh duy nhất (nếu có) là của chính ảnh chen giữa, không bao giờ của hai ảnh giao trước đó.
    assert.deepEqual([drafts.map(row => row.providerMessageId), orders.length], [variant === 'photo with intent caption' ? ['201'] : [], 0], variant);
  }
});

test('Đợt 2 B1: a message received between an intent text that went alone and the next photos cuts that link too', async t => {
  for (const variant of ['sticker', 'gateway command']) {
    const { f, drafts } = await looseFixture(t);
    await f.session.capture(text(f, 't1', intentLine)); f.advance(15_000);
    const alone = (await f.receive()).data.event;
    assert.equal(alone.statementReason, 'no_photos'); await f.ack(alone.id);
    if (variant === 'sticker') await f.session.capture(sticker(f, 's1'));
    else { await f.session.capture(text(f, 'c1', '/status')); await f.ack((await f.receive()).data.event.id); }
    f.advance(1_000);
    await twoPhotos(f); f.advance(3_000);
    assert.equal((await f.receive()).data.status, 'empty', variant + ': no longer awaited');
    f.advance(27_000);
    const { event } = (await f.receive()).data;
    assert.equal(event.statementOrderId, undefined, variant); assert.deepEqual(drafts, [], variant);
  }
});

test('Đợt 2 B1/B2: /new starts a new session; photos sent before it never carry an order by any path, photos after it still do', async t => {
  {
    // Ảnh đã giao + ACK, /new, chữ có ý ⇒ không lệnh; Trả lời lệnh vào chính ảnh đó ⇒ photos_unavailable (bằng chứng đã tiêu).
    const { f, drafts, orders } = await looseFixture(t);
    const photos = await photosAlone(f);
    f.advance(1_000);
    await f.session.capture(text(f, 'c1', '/new'));
    await f.ack((await f.receive()).data.event.id);
    assert.ok(!f.journal().some(record => typeof record.text === 'string' && record.text.startsWith('native.expense.album.')), 'receipt spent by /new');
    await f.session.capture(text(f, 't3', intentLine));
    assert.equal((await f.receive()).data.status, 'empty');
    f.advance(15_000);
    const alone = (await f.receive()).data.event;
    assert.equal(alone.statementOrderId, undefined); assert.equal(alone.statementReason, 'no_photos'); await f.ack(alone.id);
    const reply = text(f, 't4', orderCaption);
    reply.data.quote = { ownerId: channel.pairedUid, globalMsgId: '101', ts: photos.sentAt };
    await f.session.capture(reply);
    const answer = (await f.receive()).data.event;
    assert.equal(answer.statementOrderId, undefined); assert.equal(answer.statementReason, 'photos_unavailable');
    assert.deepEqual([drafts.length, orders.length], [0, 0]);
  }
  {
    // P8: chữ có ý, hai ảnh 0,7 s sau, rồi /new trước khi nhóm được giao ⇒ /new đi trước, rồi MỘT sự kiện chữ + ảnh mang text_between;
    // không có «chưa lập» nào rồi lại cấp lệnh.
    const { f, drafts } = await looseFixture(t);
    await f.session.capture(text(f, 't1', intentLine)); f.advance(700);
    await twoPhotos(f); f.advance(500);
    await f.session.capture(text(f, 'c1', '/new'));
    await f.flush(); f.advance(3_000);
    const command = (await f.receive()).data.event;
    assert.equal(command.messageId, 'c1'); await f.ack(command.id);
    const { event } = (await f.receive()).data;
    assert.equal(event.text, intentLine); assert.equal(event.media.length, 2);
    assert.equal(event.statementOrderId, undefined); assert.equal(event.statementReason, 'text_between'); assert.equal(event.statementAlbum, undefined);
    await f.ack(event.id);
    f.advance(60_000);
    assert.equal((await f.receive()).data.status, 'empty');
    assert.deepEqual(drafts, []);
    assert.deepEqual(statementNotes(f), ['native_statement_not_issued reason=text_between photos=2 path=text_first merged=yes']);
  }
  {
    // /new gõ TRƯỚC: chữ có ý và ảnh gửi sau thuộc phiên mới ⇒ vẫn thành lệnh chờ xác nhận.
    const { f, drafts } = await looseFixture(t);
    await f.session.capture(text(f, 'c1', '/new'));
    await f.ack((await f.receive()).data.event.id);
    f.advance(1_000);
    await f.session.capture(text(f, 't1', intentLine)); f.advance(700);
    await twoPhotos(f); f.advance(3_000);
    const { event } = (await f.receive()).data;
    assert.equal(event.statementOrderId, draftId); assert.equal(drafts.length, 1);
  }
});

test('Đợt 2 B2: a message that overtakes the queue goes first; the intent text and its photos keep exactly one outcome', async t => {
  for (const variant of ['command after the photos', 'command between text and photos']) {
    const { f, drafts } = await looseFixture(t);
    await f.session.capture(text(f, 't1', intentLine));
    if (variant === 'command between text and photos') { f.advance(300); await f.session.capture(text(f, 'c1', '/status')); f.advance(400); }
    else f.advance(700);
    await twoPhotos(f);
    if (variant === 'command after the photos') { f.advance(500); await f.session.capture(text(f, 'c1', '/status')); }
    await f.flush(); f.advance(3_000);
    const events = [];
    for (let poll = 0; poll < 4; poll++) {
      const answer = (await f.receive()).data;
      if (answer.status !== 'message') { f.advance(30_000); continue; }
      events.push(answer.event); await f.ack(answer.event.id);
    }
    if (variant === 'command after the photos') {
      // Lệnh vượt hàng đi trước; chữ và ảnh vẫn chung một sự kiện có lệnh chờ xác nhận.
      assert.deepEqual(events.map(event => event.messageId), ['c1', '101'], variant);
      assert.equal(events[1].text, intentLine); assert.equal(events[1].media.length, 2);
      assert.equal(events[1].statementOrderId, draftId); assert.equal(drafts.length, 1);
    } else {
      // Lệnh nằm giữa chữ và ảnh: chữ đi riêng báo text_between một lần; nhóm ảnh sau đó không nhận lệnh từ ý đó.
      assert.deepEqual(events.map(event => event.messageId), ['t1', 'c1', '101'], variant);
      assert.equal(events[0].statementReason, 'text_between'); assert.equal(events[2].statementOrderId, undefined);
      assert.equal(events[2].statementReason, undefined); assert.deepEqual(drafts, []);
    }
    assert.equal(statementNotes(f).length, 1, variant);
  }
});

test('Đợt 2 B2: an intent text that had to go alone ahead of its photos (voice still transcribing) gives those photos no order later', async t => {
  let done;
  const slow = new Promise(resolve => { done = resolve; });
  const { f, drafts } = await looseFixture(t, { profile: 'owner', transcribeOwnerVoice: async () => slow });
  await f.session.capture(text(f, 't1', intentLine)); f.advance(700);
  await twoPhotos(f); f.advance(500);
  const voice = f.session.capture(file(f, 'v1', 'chat.voice'));
  await f.flush(); f.advance(3_000);
  const alone = (await f.receive()).data.event;
  assert.equal(alone.messageId, 't1'); assert.equal(alone.statementReason, 'text_between'); await f.ack(alone.id);
  assert.equal((await f.receive()).data.status, 'empty', 'the photos are not linked to the reported intent');
  f.advance(27_000);
  const { event } = (await f.receive()).data;
  assert.equal(event.media.length, 2); assert.equal(event.statementOrderId, undefined); assert.deepEqual(drafts, []);
  await f.ack(event.id);
  done('lời nói'); await voice;
});

test('Đợt 2 B3: the worker checks the SQL text window itself (at most 10 texts, 6 min before / 2 min after the anchor)', async t => {
  for (const extra of [9, 10]) {
    // Ảnh rồi 1 + extra tin chữ trong vài giây: 10 mảnh ⇒ lệnh; 11 mảnh ⇒ too_many_texts, không gọi RPC.
    const { f, drafts } = await looseFixture(t);
    await twoPhotos(f); f.advance(1_000);
    await f.session.capture(text(f, 'm0', intentLine));
    for (let index = 1; index <= extra; index++) { f.advance(200); await f.session.capture(text(f, 'm' + index, 'dòng ' + index)); }
    f.advance(3_000);
    const { event } = (await f.receive()).data;
    if (extra === 9) { assert.equal(event.statementOrderId, draftId); assert.equal(drafts[0].messages.length, 10); continue; }
    assert.equal(event.statementOrderId, undefined); assert.equal(event.statementReason, 'too_many_texts'); assert.deepEqual(drafts, []);
  }
  for (const gap of [360_000, 360_001]) {
    // Hai tin có ý được giữ (không có ảnh), tin đầu cách ảnh neo đúng 6 phút ⇒ lệnh; hơn 1 ms ⇒ text_apart, không gọi RPC.
    const { f, drafts } = await looseFixture(t, { media: { intentHoldMs: 600_000 } });
    const t0 = f.clock.at;
    await f.session.capture(text(f, 't1', intentLine));
    f.advance(240_000);
    await f.session.capture(text(f, 't2', 'tạo phiếu chi theo ảnh nha'));
    f.advance(gap - 240_000 - 1);
    assert.equal((await f.receive()).data.status, 'empty');
    await twoPhotos(f);
    assert.equal(f.clock.at - t0, gap);
    f.advance(3_000);
    const { event } = (await f.receive()).data;
    assert.equal(event.media.length, 2);
    if (gap === 360_000) { assert.equal(event.statementOrderId, draftId); continue; }
    assert.equal(event.statementOrderId, undefined); assert.equal(event.statementReason, 'text_apart'); assert.deepEqual(drafts, []);
  }
});

test('Đợt 2 B4: an intent whose text is over 2000 characters (within 8 KB) is text_too_long, not text_unclear', async t => {
  const { f, drafts } = await looseFixture(t);
  await twoPhotos(f); f.advance(1_000);
  await f.session.capture(text(f, 'n0', intentLine)); f.advance(10);
  await f.session.capture(text(f, 'n1', 'ghi chú '.repeat(260)));
  f.advance(3_000);
  const { event } = (await f.receive()).data;
  assert.ok(event.text.length > 2000 && Buffer.byteLength(event.text) <= 8192);
  assert.equal(event.statementOrderId, undefined); assert.equal(event.statementReason, 'text_too_long'); assert.deepEqual(drafts, []);
});

test('Đợt 2 B6: the 15-second hold runs on the worker clock from when the worker received the text, whatever the Zalo clock says', async t => {
  for (const skew of [29_000, -29_000]) {
    const { f } = await looseFixture(t);
    await f.session.capture(at(text(f, 't1', intentLine), f.clock.at + skew));
    f.advance(14_999);
    assert.equal((await f.receive()).data.status, 'empty', String(skew));
    f.advance(1);
    assert.equal((await f.receive()).data.event.messageId, 't1', String(skew));
  }
});

// ── Đợt 2, review lượt 2: khoá các điều kiện an toàn mới (đột biến N1, N11, N13, N19; Nit N4, N4b, N9, N10b) và hai sửa nhỏ B1, B2 ──
// Chữ có ý đi riêng sau khi hết giữ (nếu đang giữ thì chờ đủ 15 giây rồi poll lại).
const receiveText = async f => {
  let answer = (await f.receive()).data;
  if (answer.status === 'empty') { f.advance(15_000); answer = (await f.receive()).data; }
  return answer.event;
};

test('Đợt 2 lượt 2 S12 (N1): a sticker received between the two photos of one group: never a direct order, never a v3 album', async t => {
  for (const caption of [orderCaption, '']) {
    const label = caption ? 'caption order' : 'no caption';
    const { f, orders, drafts } = await looseFixture(t);
    await f.session.capture(photo(f, '101', { caption })); f.advance(300);
    await f.session.capture(sticker(f, 's1')); f.advance(300);
    await f.session.capture(photo(f, '102', { url: secondUrl }));
    await f.flush(); f.advance(30_000);
    const { event } = (await f.receive()).data;
    assert.equal(event.media.length, 2, label);
    assert.equal(event.statementOrderId, undefined, label); assert.deepEqual([orders.length, drafts.length], [0, 0], label);
    if (caption) {
      assert.equal(event.statementReason, 'text_between');
      assert.deepEqual(statementNotes(f), ['native_statement_not_issued reason=text_between photos=2 path=caption merged=yes']);
    } else {
      // Không chú thích: nhóm không được ghi bằng chứng v3 (không có cờ statementAlbum), lệnh gõ sau không dùng được nhóm này.
      assert.equal(event.statementAlbum, undefined, label); assert.deepEqual(statementNotes(f), [], label);
    }
  }
});

test('Đợt 2 lượt 2 S8 (N1): on the hold path a sticker received between the intent text and the photos gives one text_between event', async t => {
  const { f, drafts } = await looseFixture(t);
  await f.session.capture(text(f, 't1', intentLine)); f.advance(300);
  await f.session.capture(sticker(f, 's1')); f.advance(300);
  await twoPhotos(f); f.advance(3_000);
  const { event } = (await f.receive()).data;
  assert.equal(event.text, intentLine); assert.equal(event.media.length, 2);
  assert.equal(event.statementOrderId, undefined); assert.equal(event.statementReason, 'text_between'); assert.deepEqual(drafts, []);
  await f.ack(event.id);
  f.advance(60_000);
  assert.equal((await f.receive()).data.status, 'empty');
  assert.deepEqual(statementNotes(f), ['native_statement_not_issued reason=text_between photos=2 path=text_first merged=yes']);
});

test('Đợt 2 lượt 2 S9 (N11, N13): /new or /reset received before the adapter ACKs photos delivered alone leaves no receipt; a Reply order gets photos_unavailable', async t => {
  for (const command of ['/new', '/reset', '/NEW', ' /new tiêu đề']) {
    const { f, orders, drafts } = await looseFixture(t);
    await f.session.capture(photo(f, '101', {})); f.advance(1);
    await f.session.capture(photo(f, '102', { url: secondUrl }));
    await f.flush(); f.advance(30_000);
    const { event } = (await f.receive()).data;
    assert.equal(event.statementAlbum, true, command);
    // Lệnh tới worker trong lúc adapter còn xử lý sự kiện ảnh; adapter ACK sau đó vẫn kèm mã ảnh.
    await f.session.capture(text(f, 'c1', command));
    await f.request('/v1/ack', { generation: channel.generation, eventId: event.id, status: 'accepted', statementPhotoRefs: reviewRefs });
    assert.ok(!f.journal().some(record => typeof record.text === 'string' && record.text.startsWith('native.expense.album.')), command);
    const delivered = (await f.receive()).data.event;
    assert.equal(delivered.messageId, 'c1', command); await f.ack(delivered.id);
    f.advance(1_000);
    const reply = text(f, 't3', orderCaption);
    reply.data.quote = { ownerId: channel.pairedUid, globalMsgId: '101', ts: event.sentAt };
    await f.session.capture(reply);
    const answer = (await f.receive()).data.event;
    assert.equal(answer.statementOrderId, undefined, command); assert.equal(answer.statementReason, 'photos_unavailable', command);
    assert.deepEqual([orders.length, drafts.length], [0, 0], command);
  }
});

test('Đợt 2 lượt 2 S13 (N19): with earlier duplicates on record, one message received between the photos and the intent text still cuts the link', async t => {
  const { f, drafts } = await looseFixture(t);
  const hello = text(f, 'u0', 'chào em');
  await f.session.capture(hello); await f.ack((await f.receive()).data.event.id);
  // Hai bản lặp đúng nguyên văn: không tính là chen giữa, nhưng để lại hai số «không tính» trước khi ảnh tới.
  await f.session.capture(hello); await f.session.capture(hello);
  f.advance(1_000);
  await photosAlone(f);
  f.advance(1_000);
  await f.session.capture(sticker(f, 's1'));
  f.advance(1_000);
  await f.session.capture(text(f, 't2', intentLine));
  const event = await receiveText(f);
  assert.equal(event.statementOrderId, undefined); assert.equal(event.statementReason, 'text_between'); assert.deepEqual(drafts, []);
});

test('Đợt 2 lượt 2 S1 (N4) / S1b (N4b): an exact repeat of earlier messages does not cut the link; the same msgId with other text does', async t => {
  for (const variant of ['exact repeats', 'same id, other text']) {
    const { f, drafts } = await looseFixture(t);
    const hello = text(f, 'u0', 'chào em');
    await f.session.capture(hello); await f.ack((await f.receive()).data.event.id);
    f.advance(1_000);
    const photos = await photosAlone(f);
    f.advance(1_000);
    if (variant === 'exact repeats') {
      await f.session.capture(at(photo(f, '101', {}), photos.sentAt));   // Zalo gửi lại ảnh đã giao
      await f.session.capture(hello);                                   // và tin chữ cũ (cùng giờ, cùng chữ)
    } else await f.session.capture(at(text(f, 'u0', 'nội dung khác'), Number(hello.data.ts)));
    f.advance(1_000);
    await f.session.capture(text(f, 't2', intentLine));
    const event = await receiveText(f);
    if (variant === 'exact repeats') {
      assert.equal(event.statementOrderId, draftId, variant); assert.equal(drafts.length, 1, variant);
    } else {
      assert.equal(event.statementOrderId, undefined, variant); assert.equal(event.statementReason, 'text_between', variant);
      assert.deepEqual(drafts, [], variant);
    }
  }
});

test('Đợt 2 lượt 2 S10 (N9): a text typed more than 2 minutes after the anchor photo is text_apart without an RPC; exactly 2 minutes still works', async t => {
  for (const gap of [120_000, 120_001]) {
    const { f, drafts } = await looseFixture(t);
    await twoPhotos(f);   // neo = ảnh 102
    f.advance(gap);
    await f.session.capture(text(f, 't1', intentLine));
    f.advance(3_000);
    const { event } = (await f.receive()).data;
    assert.equal(event.media.length, 2, String(gap));
    if (gap === 120_000) { assert.equal(event.statementOrderId, draftId); assert.equal(drafts.length, 1); continue; }
    assert.equal(event.statementOrderId, undefined); assert.equal(event.statementReason, 'text_apart'); assert.deepEqual(drafts, []);
  }
});

test('Đợt 2 lượt 2 (N10b): the 15-second hold counts from the LAST intent text the worker received', async t => {
  const { f } = await looseFixture(t);
  await f.session.capture(text(f, 't1', intentLine));
  f.advance(10_000);
  await f.session.capture(text(f, 't2', 'tạo phiếu chi theo ảnh nha'));
  f.advance(14_999);
  assert.equal((await f.receive()).data.status, 'empty', '15 s from the second text, not the first');
  f.advance(1);
  assert.equal((await f.receive()).data.event.messageId, 't1');
});

test('Đợt 2 lượt 2 B1 (S3): an intent text held while the listener is re-attached never links to photos received on the new listener', async t => {
  const { f, drafts } = await looseFixture(t);
  await f.session.capture(text(f, 't1', intentLine));
  f.advance(2_000);
  const again = f.reattach();
  f.advance(1_000);
  await again.capture(photo(f, '101', {})); f.advance(1);
  await again.capture(photo(f, '102', { url: secondUrl }));
  await f.flush(); f.advance(3_000);
  const { event } = (await f.receive()).data;
  assert.equal(event.text, intentLine); assert.equal(event.media.length, 2);
  assert.equal(event.statementOrderId, undefined); assert.equal(event.statementReason, 'text_between'); assert.deepEqual(drafts, []);
});

test('Đợt 2 lượt 2 B1 (S3b): a message of the paired person dropped while the listener is inactive still cuts the link; an echo does not', async t => {
  for (const variant of ['sticker of the paired person', 'echo of the bot account']) {
    const { f, drafts } = await looseFixture(t);
    await f.session.capture(text(f, 't1', intentLine));
    f.advance(1_000);
    f.state.active = false;
    await f.session.capture(variant.startsWith('sticker') ? sticker(f, 's1')
      : { type: 0, isSelf: true, threadId: '200', data: { uidFrom: '100', idTo: '200', msgType: 'webchat', msgId: 'e1', ts: String(f.clock.at), content: 'bot' } });
    f.state.active = true;
    f.advance(1_000);
    await twoPhotos(f); f.advance(3_000);
    const { event } = (await f.receive()).data;
    assert.equal(event.media.length, 2, variant);
    if (variant.startsWith('sticker')) {
      assert.equal(event.statementOrderId, undefined, variant); assert.equal(event.statementReason, 'text_between', variant);
      assert.deepEqual(drafts, [], variant);
    } else assert.equal(event.statementOrderId, draftId, variant);
  }
});

// Mã ảnh cache giả (zimg_ + 32 hex) cho n ảnh, khác nhau.
const refsFor = count => Array.from({ length: count }, (_, index) => 'zimg_' + (index + 1).toString(16).repeat(32));
test('Đợt 3b (thay B2): only a text without photos is soft; 1, 3 or 6 photos delivered alone get ONE order from an intent text or a Reply; 7 photos or an unfinished album are hard reasons', async t => {
  // Nhóm ảnh giao một mình (adapter ACK kèm đúng số mã ảnh) rồi chữ có ý (mục 3) hoặc Trả lời bằng lệnh: 1..6 ảnh ⇒ đúng một lệnh dùng bằng
  // chứng v3 (lệnh chờ xác nhận / lệnh thẳng) cho đủ số ảnh; 7 ảnh ⇒ photo_limit; album tự khai 2 ảnh mà mới tới 1 ⇒ photo_count. Không mềm.
  const counts = { 'one photo': 1, 'three photos': 3, 'six photos': 6, 'seven photos': 7, 'album of 2, one arrived': 1 };
  for (const [shape, count] of Object.entries(counts)) for (const mode of ['intent', 'reply']) {
    const label = `${shape} / ${mode}`;
    const { f, drafts, orders } = await looseFixture(t, { serve: distinctMedia });
    if (shape === 'album of 2, one arrived') {
      await f.session.capture(photo(f, '101', albumFrame('L9', 0)));
      await f.flush();
    } else await twoPhotos(f, () => ({}), { count });
    f.advance(30_000);
    const photos = (await f.receive()).data.event;
    const eligible = count <= STATEMENT_PHOTO_MAX && shape !== 'album of 2, one arrived';
    assert.equal(photos.media.length, count, label); assert.equal(photos.statementAlbum, eligible ? true : undefined, label);
    assert.equal(photos.statementReason, undefined, label);
    // ACK chỉ nhận 1..6 mã ảnh: bảy mã là yêu cầu sai khuôn (400), không ghi bằng chứng.
    if (!eligible) assert.equal((await f.request('/v1/ack', { generation: channel.generation, eventId: photos.id, status: 'accepted',
      statementPhotoRefs: refsFor(7) })).status, 400, label);
    const refs = refsFor(count);
    assert.equal((await f.request('/v1/ack', { generation: channel.generation, eventId: photos.id, status: 'accepted',
      ...(eligible ? { statementPhotoRefs: refs } : {}) })).status, 200, label);
    f.advance(2_000);
    const order = text(f, 't2', mode === 'intent' ? intentLine : anySizeCaption);
    if (mode === 'reply') order.data.quote = { ownerId: channel.pairedUid, globalMsgId: '101', ts: photos.sentAt };
    await f.session.capture(order);
    const { event } = (await f.receive()).data;
    assert.equal(event.media, undefined, label);
    assert.equal(event.statementReasonSoft, undefined, label);
    if (eligible) {
      const issued = mode === 'intent' ? drafts : orders;
      assert.equal(event.statementOrderId, mode === 'intent' ? draftId : orderId, label); assert.equal(event.statementReason, undefined, label);
      assert.deepEqual(event.statementCachedPhotos.map(row => row.photoRef), refs, label);
      assert.deepEqual([issued.length, issued[0].photos.length, drafts.length + orders.length], [1, count, 1], label);
      assert.deepEqual(issued[0].photos, photos.media.map(({ sha256, mime, bytes }) => ({ sha256, mime, bytes })), label);
    } else {
      assert.equal(event.statementOrderId, undefined, label);
      assert.equal(event.statementReason, shape === 'seven photos' ? 'photo_limit' : 'photo_count', label);
      assert.deepEqual([drafts.length, orders.length], [0, 0], label);
    }
  }
  {
    // Album tự khai 2 ảnh mà chỉ tới 1 (bảng kê thiếu trang): photo_count, không mềm (Đợt 3b: không còn ca mềm nào có ảnh).
    const { f } = await looseFixture(t);
    await f.session.capture(photo(f, '101', { ...albumFrame('L9', 0), caption: 'tạo phiếu chi theo ảnh nha' }));
    await f.flush(); f.advance(30_000);
    const { event } = (await f.receive()).data;
    assert.equal(event.media.length, 1);
    assert.equal(event.statementReason, 'photo_count'); assert.equal(event.statementReasonSoft, undefined);
  }
  {
    // Chỉ có chữ: no_photos, mềm.
    const { f } = await looseFixture(t);
    await f.session.capture(text(f, 't1', intentLine));
    const event = await receiveText(f);
    assert.equal(event.statementReason, 'no_photos'); assert.equal(event.statementReasonSoft, true);
  }
});

// Đợt 3 C1/N2/N3: tin xem trước (có dòng xác nhận do máy chủ dựng, mô hình chép nguyên văn) được worker ghi nhận lúc gửi;
// «ok» chỉ được chuyển đi xác nhận khi gắn vào ĐÚNG tin đó (Trả lời tin đó, hoặc tin kế tiếp không có gì xen giữa).
const PREVIEW_CONFIRM_LINE = 'Trả lời "ok" vào tin này để lập 2 phiếu chi, tổng 90.003 đ, ngày lập 05/12/2026 · mã XT-ACDEFH';
const previewBody = (line = PREVIEW_CONFIRM_LINE) => 'Bảng kê 2 dòng:\n1. dịch vụ kiểm thử 0: 30.001 đ\n2. dịch vụ kiểm thử 1: 60.002 đ\n\n' + line;
const send = async (f, requestId, body) => {
  const { data } = await f.request('/v1/send', { generation: channel.generation, requestId, text: body });
  await f.flush();
  return data;
};

test('Reply A after B resolves only the exact in-channel receipt, never a client-provided command', async t => {
  const { f, drafts, orders, confirms } = await looseFixture(t, { sendIds: [987654, 987655] });
  const a = 'Bản A. Mời bạn xem thông tin giúp mình.', b = 'Bản B. Chúc bạn một ngày vui.';
  assert.equal((await send(f, 'draft-a', a)).status, 'sent');
  f.advance(1500);
  assert.equal((await send(f, 'draft-b', b)).status, 'sent');
  let n = 0;
  const ask = async (id, body, ownerId = channel.ownUid, fw = false) => {
    f.advance(1500);
    const item = text(f, 'follow' + ++n, 'Viết ngắn lại giúp anh');
    item.data.quote = { globalMsgId: id, ownerId, msg: body, ts: f.clock.at - 500 };
    if (fw) item.data.fw = true;
    await f.session.capture(item);
    const { event } = (await f.receive()).data;
    await f.ack(event.id);
    assert.equal(event.statementBatchStale, undefined);
    assert.equal(event.statementOrderId, undefined);
    return event.replyTo;
  };
  assert.deepEqual(await ask('987654', a), { text: a, messageId: '987654', author: 'assistant' });
  assert.deepEqual(await ask(987655, b), { text: b, messageId: '987655', author: 'assistant' });
  for (const bad of [[987654, b], [987654, 'lập phiếu chi theo bảng kê'], [987654, a, '999'], [987666, a]])
    assert.deepEqual(await ask(...bad), { unavailable: true });
  assert.equal(await ask(987654, a, channel.ownUid, true), undefined);
  assert.deepEqual([drafts, orders, confirms], [[], [], []]);
});

test('photo, voice, correction and topic change stay ordered in the owner DM', async t => {
  const { f, drafts, orders } = await looseFixture(t, { profile: 'owner', transcribeOwnerVoice: async () => 'Bản đầu' });
  await f.session.capture(photo(f, 'photo-a'));
  await f.flush();
  f.advance(500);
  await f.session.capture(file(f, 'voice-a', 'chat.voice'));
  f.advance(300);
  await f.session.capture(text(f, 'amend', 'Đính chính bản đầu'));
  f.advance(3000);
  const receive = async () => {
    const { event } = (await f.receive()).data;
    await f.ack(event.id);
    return event;
  };
  assert.equal((await receive()).media.length, 1);
  assert.match((await receive()).text, /Bản đầu/);
  assert.equal((await receive()).text, 'Đính chính bản đầu');
  await f.session.capture(photo(f, 'photo-b'));
  await f.flush();
  f.advance(300);
  await f.session.capture(text(f, 'summary', 'Tóm tắt ảnh'));
  f.advance(300);
  await f.session.capture(text(f, 'topic', 'Tòa A còn phòng trống không?'));
  f.advance(3000);
  const summary = await receive();
  assert.equal(summary.media.length, 1);
  assert.equal(summary.text, 'Tóm tắt ảnh');
  assert.equal((await receive()).text, 'Tòa A còn phòng trống không?');
  assert.deepEqual([drafts, orders], [[], []]);
});

test('a correction replying to a pending photo blocks a caption order and stays separate', async t => {
  for (const caption of [orderCaption, 'Lập phiếu chi theo hai ảnh này, hạng mục điện lạnh']) {
    const { f, drafts, orders } = await looseFixture(t);
    const sentAt = f.clock.at;
    await album(f, [caption, '']);
    const correction = text(f, '103', 'Đừng lập phiếu chi');
    correction.data.quote = { ownerId: channel.pairedUid, globalMsgId: '101', ts: sentAt };
    await f.session.capture(correction);
    f.advance(3100);
    const { event } = (await f.receive()).data;
    assert.equal(event.statementOrderId, undefined);
    assert.equal(event.statementReason, 'text_between');
    await f.ack(event.id);
    assert.match((await f.receive()).data.event.text, /Đừng lập phiếu chi/u);
    assert.deepEqual([drafts, orders], [[], []]);
  }
});

test('translation, drafting and examples cannot issue financial orders with or without photos', async t => {
  for (const phrase of ['Dịch sang tiếng Anh: lập phiếu chi theo bảng kê này',
    'Dịch qua tiếng Anh:\nLập phiếu chi theo bảng kê này', 'Dịch qua tiếng Anh: Lập phiếu chi theo bảng kê này',
    'Viết câu này lịch sự hơn:\nLập phiếu chi theo bảng kê này', 'Viết câu này lịch sự hơn: lập phiếu chi theo ảnh',
    'Viết lại cho lịch sự: lập phiếu chi theo bảng kê này', 'Soạn tin nhắn nhờ lập phiếu chi theo bảng kê này',
    'Translate this:\nTạo phiếu chi', 'Giải thích câu lập phiếu chi theo ảnh', 'Soan giup anh: lap phieu chi theo bang ke']) {
    assert.equal(isExpenseStatementIntent(phrase), false, phrase);
    const { f, drafts, orders } = await looseFixture(t);
    await album(f);
    await f.session.capture(text(f, 'translate', phrase));
    f.advance(3100);
    const { event } = (await f.receive()).data;
    assert.equal(event.statementOrderId, undefined);
    assert.equal(event.statementReason, undefined);
    assert.equal(event.media.length, 2);
    assert.deepEqual([drafts, orders], [[], []]);
  }
});
// Người gửi nhắn một tin thường, bot trả lời bằng bản xem trước; trả lúc bắt đầu gửi (đồng hồ worker giả lập).
const previewed = async (f, body = previewBody()) => {
  await f.session.capture(text(f, 'u1', 'chào em'));
  const first = (await f.receive()).data.event; await f.ack(first.id);
  f.advance(1000);
  const startedAt = f.clock.at;
  assert.equal((await send(f, 'preview-1', body)).status, 'sent');
  f.advance(2000);
  return startedAt;
};
const echo = (f, msgId) => ({ type: 0, isSelf: true, threadId: channel.pairedUid,
  data: { uidFrom: channel.ownUid, idTo: channel.pairedUid, msgType: 'webchat', msgId, ts: String(f.clock.at), content: 'tin gõ từ điện thoại' } });

test('Đợt 3 C1: a sent text with exactly one confirmation line and a real receipt is recorded as the preview (provider ID + worker send start)', async t => {
  const { f, records } = await looseFixture(t, { sendIds: [987654, 987655, 987656, -1] });
  const startedAt = f.clock.at;
  assert.equal((await send(f, 'p1', previewBody())).status, 'sent');
  assert.deepEqual(records, [{ senderUid: channel.pairedUid, line: PREVIEW_CONFIRM_LINE, messageId: '987654', sentMs: startedAt }]);
  f.advance(1000);
  assert.equal((await send(f, 'p2', 'Dạ em đang đọc bảng kê')).status, 'sent');
  assert.equal((await send(f, 'p3', previewBody() + '\n' + PREVIEW_CONFIRM_LINE.replace('XT-ACDEFH', 'XT-ACDEFJ'))).status, 'sent');
  assert.equal(records.length, 1, 'no line, or two different lines: nothing is recorded');
  // Biên nhận không nhận ra ⇒ outcome_unknown ⇒ không ghi nhận.
  assert.equal((await send(f, 'p4', previewBody())).status, 'outcome_unknown');
  assert.equal(records.length, 1);
  // Khuôn dòng: đúng một dòng (bỏ khoảng trắng đầu / cuối dòng), ngoặc thẳng, mã 6 ký tự trong bảng chữ không nhầm lẫn.
  assert.equal(statementPreviewLine('  ' + PREVIEW_CONFIRM_LINE + '  \n'), PREVIEW_CONFIRM_LINE);
  assert.equal(statementPreviewLine(PREVIEW_CONFIRM_LINE + '\r\n' + PREVIEW_CONFIRM_LINE), PREVIEW_CONFIRM_LINE, 'the same line twice is one code');
  for (const bad of [PREVIEW_CONFIRM_LINE.replace('"ok"', '“ok”'), PREVIEW_CONFIRM_LINE.replace('XT-ACDEFH', 'XT-ACDEF0'),
    PREVIEW_CONFIRM_LINE.replace('XT-ACDEFH', 'XT-ACDEFHJ'), PREVIEW_CONFIRM_LINE + '.', 'Ghi chú: ' + PREVIEW_CONFIRM_LINE, ''])
    assert.equal(statementPreviewLine(bad), null, bad);
});

test('Đợt 3 C1/N2: only a plain «ok» bound to the recorded preview (a Reply to it, or the next message with nothing in between) reaches the consent RPC', async t => {
  const cases = {
    next: { passed: 'next' },
    reply: { passed: 'reply' },
    'reply to another bot message sent after the preview': {},
    'another bot message in between': {},
    'user message in between': {},
    'quoted sticker in between (dropped, still counts)': {},
    'echo typed on the account phone in between': {},
    'echo without a message ID in between': {},
    'echo of the preview itself': { passed: 'next' },
    'no confirmation line in the bot message': {},
    'recording refused': {},
    'recording failed': {},
    'extra words': {},
    forwarded: {},
    'after 15 minutes': {},
    'refused by SQL': { passed: 'next', refused: true },
    duplicate: { passed: 'next' },
  };
  for (const [variant, { passed, refused }] of Object.entries(cases)) {
    const { f, confirms, records } = await looseFixture(t, { sendIds: [987654, 987655],
      record: async () => { if (variant === 'recording failed') throw new Error('rpc'); return variant === 'recording refused' ? null : draftId; },
      confirm: async () => refused ? null : draftId });
    const startedAt = await previewed(f, variant === 'no confirmation line in the bot message' ? 'Dạ em đang đọc bảng kê' : previewBody());
    assert.equal(records.length, variant === 'no confirmation line in the bot message' ? 0 : 1, variant);
    if (variant === 'reply to another bot message sent after the preview' || variant === 'another bot message in between') {
      assert.equal((await send(f, 'other-1', 'Dạ phòng 101 còn trống ạ')).status, 'sent'); f.advance(1000);
    }
    if (variant === 'user message in between') {
      await f.session.capture(text(f, 'u2', 'à khoan')); const between = (await f.receive()).data.event; await f.ack(between.id); f.advance(1000);
    }
    if (variant.startsWith('quoted sticker')) {
      await f.session.capture(base(f, { msgType: 'chat.sticker', msgId: 's1', content: { id: 1 }, quote: { ownerId: channel.ownUid, globalMsgId: 987654 } }));
      f.advance(1000);
    }
    if (variant.startsWith('echo')) {
      await f.session.capture(echo(f, variant === 'echo of the preview itself' ? '987654' : variant.startsWith('echo without') ? undefined : '555001'));
      f.advance(1000);
    }
    if (variant === 'after 15 minutes') f.advance(900_000);
    const reply = text(f, 'ok1', variant === 'extra words' ? 'ok, mà sửa dòng 2' : 'OK ạ.');
    if (variant === 'forwarded') reply.data.fw = true;
    if (variant === 'reply') reply.data.quote = { ownerId: channel.ownUid, globalMsgId: 987654, ts: startedAt };
    if (variant === 'reply to another bot message sent after the preview') reply.data.quote = { ownerId: channel.ownUid, globalMsgId: 987655, ts: startedAt + 3000 };
    const observedMs = f.clock.at;
    await f.session.capture(reply);
    if (variant === 'duplicate') { f.advance(10); await f.session.capture(reply); }
    const { event } = (await f.receive()).data;
    assert.equal(event.messageId, 'ok1', variant);
    assert.equal(confirms.length, passed ? 1 : 0, variant);
    if (passed) {
      assert.deepEqual(confirms[0], { senderUid: channel.pairedUid, providerMessageId: 'ok1', sentAt: observedMs, text: 'OK ạ.',
        observedMs, previewMessageId: '987654', mode: passed }, variant);
    }
    const confirmed = !!passed && !refused;
    assert.equal(event.statementOrderId, confirmed ? draftId : undefined, variant);
    assert.equal(event.statementConfirmed, confirmed ? true : undefined, variant);
    if (confirmed) assert.equal(event.text, 'OK ạ.', variant);
    if (variant === 'recording failed') assert.ok(f.faults.includes('native_statement_preview_unavailable'));
    await f.ack(event.id);
    assert.equal((await f.receive()).data.status, 'empty', variant + ': one event per real message');
  }
});

test('Đợt 3 N3: an «ok» keeps its arrival order, later messages wait behind its consent call, and a session change never loses it', async t => {
  for (const variant of ['confirmed', 'session changed during the call']) {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const { f, confirms } = await looseFixture(t, { confirm: async () => { await gate; return draftId; } });
    await previewed(f);
    const okCapture = f.session.capture(text(f, 'ok1', 'ok'));
    await f.flush();
    assert.equal(confirms.length, 1, variant);
    f.advance(500);
    await f.session.capture(text(f, 'u2', 'à mà sửa dòng 2 thành 200k'));
    assert.equal((await f.receive()).data.status, 'empty', variant + ': nothing overtakes the «ok» while its consent call runs');
    if (variant !== 'confirmed') f.reattach();
    release(); await okCapture;
    const a = (await f.receive()).data.event; await f.ack(a.id);
    const b = (await f.receive()).data.event; await f.ack(b.id);
    assert.deepEqual([a.messageId, b.messageId], ['ok1', 'u2'], variant);
    assert.equal(a.statementConfirmed, variant === 'confirmed' ? true : undefined, variant);
    assert.equal(a.statementOrderId, variant === 'confirmed' ? draftId : undefined, variant);
    assert.equal(b.statementConfirmed, undefined, variant);
    assert.equal(a.text, 'ok', variant);
  }
});

test('Đợt 3 N3: no recorded preview survives a worker restart or a new session, so a plain «ok» is then an ordinary message', async t => {
  for (const variant of ['restart', 'new session']) {
    const first = await looseFixture(t);
    await previewed(first.f);
    assert.equal(first.records.length, 1);
    let f = first.f, confirms = first.confirms, session = first.f.session;
    if (variant === 'restart') {
      await first.f.bridge.close();
      ({ f, confirms } = await looseFixture(t, { config: first.f.config }));
      f.clock.at = Math.max(f.clock.at, first.f.clock.at);
      session = f.session;
    } else session = f.reattach();
    await session.capture(text(f, 'ok1', 'ok'));
    const { event } = (await f.receive()).data;
    assert.equal(event.messageId, 'ok1', variant); assert.equal(event.statementConfirmed, undefined, variant);
    assert.deepEqual(confirms, [], variant);
  }
});

test('Đợt 3: draft, preview-sent and consent RPC wrappers send only worker-observed facts to the service-role functions', async () => {
  const wires = [];
  const sb = { rpc(name, args) { wires.push({ name, args }); return { abortSignal: async () => ({ data: { orderId: draftId }, error: null }) }; } };
  const source = { instanceId: 'source-instance', generation: 'source-generation' };
  const draft = { senderUid: '200', providerMessageId: '102', sentAt: 5, text: 'tạo phiếu chi theo ảnh nha', photos: [], messages: [{ messageId: 't1', sentAt: 4 }] };
  const preview = { senderUid: '200', line: PREVIEW_CONFIRM_LINE, messageId: '987654', sentMs: 7 };
  const reply = { senderUid: '200', providerMessageId: 'ok1', sentAt: 9, text: 'ok', observedMs: 8, previewMessageId: '987654', mode: 'next' };
  assert.equal(await registerZaloStatementDraft(sb, channel.accountId, null, draft), null);
  assert.equal(await recordZaloStatementPreview(sb, channel.accountId, null, preview), null);
  assert.equal(await confirmZaloStatement(sb, channel.accountId, null, reply), null);
  assert.deepEqual(wires, []);
  assert.equal(await registerZaloStatementDraft(sb, channel.accountId, source, draft), draftId);
  assert.equal(await recordZaloStatementPreview(sb, channel.accountId, source, preview), draftId);
  assert.equal(await confirmZaloStatement(sb, channel.accountId, source, reply), draftId);
  const common = { p_account: channel.accountId, p_instance: 'source-instance', p_generation: 'source-generation', p_sender: '200' };
  assert.deepEqual(wires, [
    { name: 'hermes_zalo_expense_statement_draft_v1', args: { ...common, p_message: '102', p_sent_ms: 5, p_text: draft.text, p_photos: [], p_messages: draft.messages } },
    { name: 'hermes_zalo_expense_statement_preview_sent_v1', args: { ...common, p_line: PREVIEW_CONFIRM_LINE, p_message: '987654', p_sent_ms: 7 } },
    { name: 'hermes_zalo_expense_statement_consent_v1', args: { ...common, p_message: 'ok1', p_sent_ms: 9, p_text: 'ok', p_observed_ms: 8,
      p_preview_message: '987654', p_mode: 'next' } },
  ]);
  const failing = { rpc: () => ({ abortSignal: async () => ({ data: null, error: { message: 'x' } }) }) };
  await assert.rejects(recordZaloStatementPreview(failing, channel.accountId, source, preview), /native_statement_preview_unavailable/);
  await assert.rejects(confirmZaloStatement(failing, channel.accountId, source, reply), /native_statement_consent_unavailable/);
  const refused = { rpc: () => ({ abortSignal: async () => ({ data: null, error: null }) }) };
  assert.equal(await recordZaloStatementPreview(refused, channel.accountId, source, preview), null);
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

test('List prompts keep only the first explicit drawing request, including pasted list separators', () => {
  for (const input of ['1.Vẽ nhà. 2.Đính kèm', '1. Vẽ nhà. 2.\u00a0Đính kèm', '• Vẽ nhà. • Đính kèm',
    '- Vẽ nhà. - Đính kèm', '* Vẽ nhà. * Đính kèm', '1. Vẽ nhà.\u20282. Đính kèm']) {
    assert.equal(imageCommand({ text: input + ' C:/private/scan.pdf' }), 'Vẽ nhà.');
  }
  for (const sep of ['• Đính kèm', '- Đọc', '* Đọc', '2)2026', '2. Đọc', '2.Đọc']) {
    const text = '1. Vẽ tranh kỹ thuật số ' + sep + ' C:/private/scan.pdf';
    assert.equal(imageCommand({ text }), 'Vẽ tranh kỹ thuật số');
  }
  assert.equal(imageCommand({ text: '1. Vẽ ngôi nhà số 2. Bên hồ.\n2. Đọc PDF' }), 'Vẽ ngôi nhà số 2. Bên hồ.');
  assert.equal(imageCommand({ text: '1. Vẽ nhà. 2. Đọc PDF\n3. Đọc Word' }), 'Vẽ nhà.');
  assert.equal(imageCommand({ text: '1. Vẽ nhà, xem C:/private/scan.pdf' }), null);
  assert.equal(imageCommand({ text: '1. Vẽ 2.5 mét vải' }), 'Vẽ 2.5 mét vải');
  assert.equal(imageCommand({ text: 'Vẽ nhà\nCó cây xanh' }), 'Vẽ nhà\nCó cây xanh');
  for (const extra of [{ notice:'file' }, { media:[{}] }])
    assert.equal(imageCommand({ text: '1. Vẽ mèo', ...extra }), null);
});

test('Codex image ticket binds only a direct inbound prompt and delivers once to the paired DM', async t => {
  const key = process.env.HERMES_IMAGE_API_KEY;
  delete process.env.HERMES_IMAGE_API_KEY;
  t.after(() => { if (key !== undefined) process.env.HERMES_IMAGE_API_KEY = key; });
  const sent = [];
  const f = await fixture(t, { sendMessage: async (body,uid) => {
    sent.push({body,uid}); return { message:null,attachment:[{msgId:54321}] };
  } });
  await f.receive();
  const turn = async (messageId,command) => {
    await f.session.capture(text(f,messageId,command));
    const { event } = (await f.receive()).data;
    await f.ack(event.id);
    return { messageId, generation:channel.generation, accountId:channel.accountId };
  };
  const start = async scope => (await f.request('/v1/assistant',{ ...scope,operation:{ action:'image',prompt:'private model text' } })).data;
  const other = await turn('m1','Xem tài liệu giúp tôi');
  assert.equal((await start(other)).status,'direct_image_request_required');
  const numbered = await turn('list1', '1. Vẽ một ngôi nhà mái đỏ bên hồ.\r\n2. Đính kèm [PDF](C:/private/scan.pdf) rồi xuất Excel.');
  const image = await start(numbered);
  assert.equal(image.status,'codex_image');
  assert.equal(image.prompt,'Vẽ một ngôi nhà mái đỏ bên hồ.');
  const inline = await turn('list2', '1) Vẽ hoa sen. 2) Xem tệp riêng.');
  assert.equal((await start(inline)).prompt,'Vẽ hoa sen.');
  const bullet = await turn('list3', '• Tạo ảnh con mèo\n• Đọc PDF');
  assert.equal((await start(bullet)).prompt,'Tạo ảnh con mèo');
  for (const [i, command] of ['1. Xem PDF\n2. Vẽ mèo', 'Ví dụ:\n1. Vẽ nhà', '1. Vẽ\n2. Xem PDF',
    '> 1. Vẽ mèo', '1. "Vẽ mèo"'].entries()) {
    assert.equal((await start(await turn('no'+i,command))).status,'direct_image_request_required');
  }
  const scope = await turn('m2','Vẽ một ngôi nhà');
  const data = await start(scope);
  assert.equal(data.status,'codex_image');
  assert.equal(data.prompt,'Vẽ một ngôi nhà');
  assert.equal((await start(scope)).status,'already_requested');
  const upload = async (scope,ticket) => (await f.request('/v1/assistant-image',{...scope,ticket,png:png().toString('base64')})).data.status;
  assert.equal(await upload(scope,'wrong'),'unavailable');
  assert.notEqual(await upload(other,data.ticket),'sent');
  assert.equal(sent.length,0);
  assert.equal(await upload(scope,data.ticket),'sent');
  assert.equal(await upload(scope,data.ticket),'sent');
  assert.equal(sent.length,1);
  assert.equal(sent[0].uid,channel.pairedUid);
  assert.deepEqual(sent[0].body.attachments[0].data,stripImageMetadata(png()));
});

test('assistant rejects private PDF fields and drops a read if the active session changes during download', async t => {
  const f = await fixture(t, {
    serve: () => () => {
      f.reattach();
      return new Response('scan');
    },
  });
  await f.receive();
  await f.session.capture(file(f, 'scan1'));
  const { event } = (await f.receive()).data;
  await f.ack(event.id);
  const operation = { action: 'read', ref: event.documents[0].ref, page: 4 };
  const tool = fields => f.request('/v1/assistant', { accountId: channel.accountId, generation: channel.generation,
    messageId: event.messageId, operation, ...fields });
  for (const field of [{ knownBarePageCount: 9 }, { verifiedBare: true }]) {
    assert.equal((await tool(field)).status, 400);
    assert.equal((await tool({ operation: { ...operation, ...field } })).status, 400);
  }
  assert.equal(f.calls.length, 0);
  assert.deepEqual((await tool()).data, { status: 'unavailable' });
  assert.deepEqual((await tool()).data, { status: 'unavailable' });
  assert.deepEqual(f.calls, ['https://f.zdn.vn/x']);
});

test('a stale turn cannot cancel an active PDF read or its continuation on the same session', async t => {
  const f = await fixture(t, { serve: () => () => new Response('scan') });
  const open = async id => {
    await f.session.capture(file(f, id));
    const { event } = (await f.receive()).data;
    await f.ack(event.id);
    return page => f.request('/v1/assistant', { accountId: channel.accountId, generation: channel.generation,
      messageId: event.messageId, operation: { action: 'read', ref: event.documents[0].ref, page } });
  };
  await f.receive();
  const expired = await open('older');
  f.advance(1000);
  const current = await open('newer');
  f.advance(899000);

  // Keep the first batch in flight while the adapter retries an expired message.
  const hints = [], started = Promise.withResolvers();
  const fork = t.mock.method(childProcess, 'fork', () => {
    const child = new EventEmitter();
    child.send = ({ operation: { page }, knownBarePageCount }) => {
      hints.push(knownBarePageCount);
      const finish = () => {
        child.emit('message', { status: 'scan_pages', pageCount: 6, nextPage: page === 1 ? 4 : null,
          batch: [{ page, layer: '\n', scan: true, jpeg: '/9j/2Q==' }], verifiedBare: page === 1 });
        child.emit('exit', 0);
      };
      if (page === 1) started.resolve(finish);
      else finish();
    };
    return child;
  });
  syncBuiltinESMExports();
  try {
    const first = current(1);
    const finish = await Promise.race([started.promise, first]);
    assert.equal(typeof finish, 'function');
    try { assert.deepEqual((await expired(4)).data, { status: 'unavailable' }); }
    finally { finish(); }
    const { data } = await first;
    assert.equal(data.status, 'scan_pages');
    assert.doesNotMatch(JSON.stringify(data), /verifiedBare|knownBarePageCount|sha256|zdn|private-name/);
    assert.deepEqual((await expired(4)).data, { status: 'unavailable' });
    assert.equal((await current(4)).data.nextPage, null);
    assert.deepEqual(hints, [undefined, 6]);
    assert.equal(f.calls.length, 2);
  } finally {
    fork.mock.restore();
    syncBuiltinESMExports();
  }
});

test('a PDF conversion must still own its live file at the last managed check before sending Word', async t => {
  let gate = null;
  const sent = [];
  const f = await fixture(t, {
    profile: 'nv-test',
    serve: () => () => new Response('pdf'),
    authorizeBinding: async () => {
      if (gate && ++gate.calls === 3) {
        const { entered, release } = gate;
        entered.resolve('pre-send');
        return release.promise;
      }
      return true;
    },
    sendMessage: async body => {
      sent.push(body.attachments[0].filename);
      return { message: null, attachment: [{ msgId: 54321 }] };
    },
  });
  await f.receive();
  const open = async id => {
    await f.session.capture(file(f, id));
    const { event } = (await f.receive()).data;
    await f.ack(event.id);
    return event;
  };
  const earlier = await open('file1');
  f.advance(10000);
  const fresh = await open('file2');
  const convert = doc => f.request('/v1/assistant', { accountId: channel.accountId, generation: channel.generation,
    messageId: fresh.messageId, operation: { action: 'convert', ref: doc.documents[0].ref, format: 'docx', title: 'Word' } });
  const fork = t.mock.method(childProcess, 'fork', () => {
    const child = new EventEmitter();
    child.send = () => {
      child.emit('message', { status: 'ready', data: Buffer.from('word') });
      child.emit('exit', 0);
    };
    return child;
  });
  syncBuiltinESMExports();
  try {
    f.advance(889000);
    gate = { calls: 0, entered: Promise.withResolvers(), release: Promise.withResolvers() };
    const pending = convert(earlier);
    try {
      assert.equal(await Promise.race([gate.entered.promise, pending]), 'pre-send');
      f.advance(1000); // The attachment expires. The later message authorizing the request does not.
    } finally { gate.release.resolve(true); }
    assert.deepEqual((await pending).data, { status: 'file_expired' });
    assert.deepEqual(sent, []);
    assert.equal(createNativeJournal(f.config.stateRoot, f.config.channels[0]).values('outbound').length, 0);
    assert.equal((await convert(fresh)).data.status, 'sent');
    assert.equal((await convert(fresh)).data.status, 'sent');
    assert.deepEqual(sent, ['Word.docx']);
  } finally {
    fork.mock.restore();
    syncBuiltinESMExports();
  }
});

test('documents use local opaque references and a single paired attachment receipt per request', async t => {
  const sent = [];
  const f = await fixture(t, {
    serve: () => () => new Response('Họ tên,Số máy\nAn,001'),
    sendMessage: async (body, uid, type) => {
      sent.push({ body, uid, type });
      return { message: null, attachment: [{ msgId: 54321 }] };
    },
  });
  await f.receive();
  await f.session.capture(base(f,{ msgId: 'doc1', msgType: 'share.file', content: { title: 'private.txt', href: 'https://f.zdn.vn/file' } }));
  const { event } = (await f.receive()).data;
  assert.doesNotMatch(JSON.stringify(event), /private|zdn/);
  const { ref } = event.documents[0];
  assert.match(ref, /^zdoc_[a-f0-9]{32}$/);
  await f.ack(event.id);
  const tool = (operation, other = {}) => f.request('/v1/assistant', { accountId: channel.accountId, generation: channel.generation,
    messageId: event.messageId, operation, ...other });
  const read = { action:'read', ref };
  assert.equal((await tool(read,{ messageId:'unrelated' })).data.status,'unavailable');
  assert.equal((await tool(read,{ accountId: channel.generation })).status,400);
  assert.equal((await tool({ ...read, destination:'300' })).status,400);
  assert.equal((await tool(read)).data.untrustedText,'Họ tên,Số máy\nAn,001');
  const operation = { action:'create', text:'Bản đọc', format:'txt', title:'Báo cáo' };
  assert.equal((await tool(operation)).data.status,'sent');
  assert.equal((await tool(operation)).data.status,'sent');
  assert.equal(sent.length,1);
  assert.equal(sent[0].uid,channel.pairedUid);
  assert.equal(sent[0].type,0);
  assert.equal(sent[0].body.attachments[0].filename,'Bao-cao.txt');
  assert.equal(sent[0].body.attachments[0].data.toString(),'Bản đọc');
  f.reattach();
  assert.equal((await tool(read)).data.status,'unavailable');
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

// ── Đợt 3b (09/12/2026): 1..6 ảnh một bảng kê, trần 6 ảnh (photo_limit), mã đợt bảng kê để «huỷ đợt» ──
test('Đợt 3b: 1, 2, 3 or 6 photos sent together gather into ONE event with exactly ONE order, by caption, text before or text after', async t => {
  for (const count of [1, 2, 3, 6]) for (const path of ['caption', 'text_first', 'photo_first']) {
    const label = `${count} / ${path}`;
    const { f, drafts, orders } = await looseFixture(t, { serve: distinctMedia });
    if (path === 'text_first') { await f.session.capture(text(f, 't1', intentLine)); f.advance(700); }
    await twoPhotos(f, index => path === 'caption' && index === count - 1 ? { caption: anySizeCaption } : {}, { count });
    if (path === 'photo_first') { f.advance(1_000); await f.session.capture(text(f, 't2', intentLine)); }
    f.advance(3_000);
    const { event } = (await f.receive()).data;
    assert.equal(event.media.length, count, label); assert.equal(event.parts, count + (path === 'caption' ? 0 : 1), label);
    assert.equal(event.statementOrderId, path === 'caption' ? orderId : draftId, label); assert.equal(event.statementReason, undefined, label);
    const issued = path === 'caption' ? orders : drafts;
    assert.deepEqual([issued.length, drafts.length + orders.length], [1, 1], label);
    assert.deepEqual(issued[0].photos, event.media.map(({ sha256, mime, bytes }) => ({ sha256, mime, bytes })), label);
    assert.equal(new Set(issued[0].photos.map(row => row.sha256)).size, count, label);
    assert.deepEqual(statementNotes(f), [`native_statement_issued kind=${path === 'caption' ? 'order' : 'draft'} photos=${count} path=${path} merged=yes`], label);
    await f.ack(event.id);
    assert.equal((await f.receive()).data.status, 'empty', label + ': one event, one outcome');
  }
});

// Việc chuyển từ review #611: cụm «kèm ảnh hoá đơn» với 2..6 ảnh đi đúng MỘT đường (lệnh bảng kê, không photo_count / lý do); ảnh kèm chữ
// không có ý bảng kê ⇒ không lệnh, không lý do (adapter để luồng phiếu chi thường).
test('Đợt 3b: 2..6 photos with «kèm ảnh hoá đơn» get one statement order; photos with a plain expense text get no order and no reason', async t => {
  for (const count of [2, 3, 6]) for (const line of ['lập phiếu chi kèm ảnh hoá đơn', 'tạo phiếu chi kèm ảnh hóa đơn giúp em']) {
    const label = `${count} / ${line}`;
    const { f, drafts, orders } = await looseFixture(t, { serve: distinctMedia });
    await f.session.capture(text(f, 't1', line)); f.advance(700);
    await twoPhotos(f, () => ({}), { count });
    f.advance(3_000);
    const { event } = (await f.receive()).data;
    assert.deepEqual([event.media.length, event.statementOrderId, event.statementReason], [count, draftId, undefined], label);
    assert.deepEqual([drafts.length, orders.length], [1, 0], label);
    await f.ack(event.id);
  }
  const plain = 'chi 350k sửa vòi nước phòng 101 kèm ảnh hoá đơn';
  for (const count of [1, 3]) for (const path of ['caption', 'text_first']) {
    const label = `${count} / ${path} / no statement intent`;
    const { f, drafts, orders } = await looseFixture(t, { serve: distinctMedia });
    if (path === 'text_first') { await f.session.capture(text(f, 't1', plain)); f.advance(700); }
    await twoPhotos(f, index => path === 'caption' && index === count - 1 ? { caption: plain } : {}, { count });
    const events = [];
    for (let round = 0; round < 3; round++, f.advance(30_000)) {
      for (let reply = await f.receive(); reply.data.status !== 'empty'; reply = await f.receive()) {
        events.push(reply.data.event); await f.ack(reply.data.event.id);
      }
    }
    assert.equal(events.reduce((sum, event) => sum + (event.media?.length ?? 0), 0), count, label + ': photos delivered');
    assert.ok(events.every(event => event.statementOrderId === undefined && event.statementReason === undefined), label + ': no order, no reason');
    assert.deepEqual([drafts.length, orders.length], [0, 0], label + ': no RPC');
  }
});

// Review #611 lượt 2: bảng «tin nào → đường nào» của worker 3b. Worker chỉ đọc CHỮ: «lập … phiếu chi» + cụm «kèm / theo ảnh / hoá đơn /
// chứng từ / bảng kê» ⇒ lệnh bảng kê (chữ gõ trước ảnh ⇒ lệnh chờ xác nhận; chú thích đúng mẫu đóng ⇒ lệnh đúng mẫu); không cụm ⇒ không
// lệnh, không lý do (luồng phiếu chi thường kèm ảnh, Đợt 4). Phân biệt MỘT hoá đơn với bảng kê là việc của MÔ HÌNH theo ảnh nó thấy
// (adapter _STATEMENT_SINGLE_RULE, adapter-statement.test.mjs), không phải của regex worker.
test('review #611 lượt 2: worker 3b routes 1 / 2 / 3 / 6 photos × with / without «kèm ảnh hoá đơn» × with / without «bảng kê»', async t => {
  const single = 'Lập phiếu chi 350k sửa vòi nước phòng 201';
  const rows = [[single, 'none'], [single + ' kèm ảnh hoá đơn', 'draft'], [single + ' theo bảng kê', 'draft'],
    [single + ' theo bảng kê kèm ảnh hoá đơn', 'draft'], [intentLine, 'draft']];
  const collect = async f => {
    const events = [];
    for (let round = 0; round < 3; round++, f.advance(30_000))
      for (let reply = await f.receive(); reply.data.status !== 'empty'; reply = await f.receive()) {
        events.push(reply.data.event); await f.ack(reply.data.event.id);
      }
    return events;
  };
  const check = (label, events, drafts, orders, count, path) => {
    assert.equal(events.reduce((sum, event) => sum + (event.media?.length ?? 0), 0), count, label + ': photos delivered');
    assert.ok(events.every(event => event.statementReason === undefined), label + ': no reason line');
    const issued = events.filter(event => event.statementOrderId !== undefined);
    if (path === 'none') {
      assert.deepEqual([issued.length, drafts.length, orders.length], [0, 0, 0], label);
      return;
    }
    assert.equal(issued.length, 1, label);
    assert.deepEqual([issued[0].media.length, issued[0].statementOrderId, issued[0].statementConfirm === true],
      [count, path === 'draft' ? draftId : orderId, path === 'draft'], label);
    assert.deepEqual([drafts.length, orders.length], path === 'draft' ? [1, 0] : [0, 1], label);
  };
  for (const count of [1, 2, 3, 6]) for (const [line, path] of rows) {
    const label = `${count} ảnh / chữ gõ trước / ${line}`;
    const { f, drafts, orders } = await looseFixture(t, { serve: distinctMedia });
    await f.session.capture(text(f, 't1', line)); f.advance(700);
    await twoPhotos(f, () => ({}), { count });
    check(label, await collect(f), drafts, orders, count, path);
  }
  // Một ảnh có chú thích: chú thích đúng mẫu đóng ⇒ lệnh đúng mẫu (có thể tự ghi theo 3a nếu đó là bảng kê); chú thích lỏng ⇒ lệnh chờ
  // xác nhận; không cụm ⇒ không lệnh.
  for (const [line, path] of [[single, 'none'], [single + ' kèm ảnh hoá đơn', 'draft'], [intentLine, 'order'], ['Tạo phiếu chi', 'order']]) {
    const label = `1 ảnh / chú thích / ${line}`;
    const { f, drafts, orders } = await looseFixture(t, { serve: distinctMedia });
    await twoPhotos(f, () => ({ caption: line }), { count: 1 });
    check(label, await collect(f), drafts, orders, 1, path);
  }
});

test('Đợt 3b: more than 6 photos sent at once never get an order, and the overflow never gets one of its own', async t => {
  {
    // 11 ảnh rồi gõ lệnh: 10 ảnh đầu (trần gom photosPerEvent) đi một mình, ảnh thứ 11 + lệnh đi chung: photo_limit, 0 lệnh.
    const { f, drafts, orders } = await looseFixture(t, { serve: distinctMedia });
    await twoPhotos(f, () => ({}), { count: 11 });
    f.advance(1_000);
    await f.session.capture(text(f, 't1', intentLine));
    f.advance(3_000);
    const first = (await f.receive()).data.event;
    assert.deepEqual([first.media.length, first.text, first.statementAlbum, first.statementReason], [10, undefined, undefined, undefined]);
    await f.ack(first.id);
    const second = (await f.receive()).data.event;
    assert.deepEqual([second.media.length, second.text, second.statementOrderId, second.statementReason], [1, intentLine, undefined, 'photo_limit']);
    await f.ack(second.id);
    assert.equal((await f.receive()).data.status, 'empty');
    assert.deepEqual([drafts.length, orders.length], [0, 0]);
    assert.deepEqual(statementNotes(f), ['native_statement_not_issued reason=photo_limit photos=1 path=photo_first merged=yes']);
  }
  {
    // Lệnh thẳng trên ảnh đầu của 11 ảnh: nhóm 10 ảnh photo_limit; phần tràn đi một mình không thành bằng chứng, Trả lời vào nó cũng photo_limit.
    const { f, drafts, orders } = await looseFixture(t, { serve: distinctMedia });
    await twoPhotos(f, index => index === 0 ? { caption: orderCaption } : {}, { count: 11 });
    f.advance(3_000);
    const first = (await f.receive()).data.event;
    assert.deepEqual([first.media.length, first.statementOrderId, first.statementReason], [10, undefined, 'photo_limit']);
    await f.ack(first.id);
    f.advance(30_000);
    const overflow = (await f.receive()).data.event;
    assert.deepEqual([overflow.media.length, overflow.statementAlbum, overflow.statementReason], [1, undefined, undefined]);
    assert.equal((await f.request('/v1/ack', { generation: channel.generation, eventId: overflow.id, status: 'accepted',
      statementPhotoRefs: refsFor(1) })).status, 200);
    const reply = text(f, 't2', orderCaption);
    reply.data.quote = { ownerId: channel.pairedUid, globalMsgId: '1011', ts: overflow.sentAt };
    await f.session.capture(reply);
    const answer = (await f.receive()).data.event;
    assert.deepEqual([answer.statementOrderId, answer.statementReason], [undefined, 'photo_limit']);
    assert.deepEqual([drafts.length, orders.length], [0, 0]);
  }
  // Ảnh cùng khoá album tới sau khi phần đầu của album đã giao: quá trần khi cộng lại ⇒ photo_limit; không quá ⇒ photos_apart (một album
  // một kết cục: phần sau không bao giờ mang lệnh riêng).
  for (const [variant, before, reason] of [['eleventh of a delivered album of ten', 10, 'photo_limit'], ['third of a delivered album of two', 2, 'photos_apart']]) {
    const { f, drafts, orders } = await looseFixture(t, { serve: distinctMedia });
    await twoPhotos(f, index => ({ layout: 'L7', ...(index === before - 1 ? { caption: intentLine } : {}) }), { count: before });
    f.advance(3_000);
    const first = (await f.receive()).data.event;
    assert.equal(first.statementReason, before > STATEMENT_PHOTO_MAX ? 'photo_limit' : undefined, variant);
    await f.ack(first.id);
    const issuedBefore = drafts.length + orders.length;
    assert.equal(issuedBefore, before > STATEMENT_PHOTO_MAX ? 0 : 1, variant);
    f.advance(5_000);
    await f.session.capture(photo(f, 'late', { layout: 'L7', caption: intentLine, url: photoUrl(before) }));
    await f.flush(); f.advance(3_000);
    const late = (await f.receive()).data.event;
    assert.deepEqual([late.media.length, late.statementOrderId, late.statementReason], [1, undefined, reason], variant);
    assert.equal(drafts.length + orders.length, issuedBefore, variant);
  }
  {
    // Album tự khai 7 ảnh (mới tới 2) ⇒ photo_limit, không phải photo_count.
    const { f, drafts, orders } = await looseFixture(t, { serve: distinctMedia });
    await twoPhotos(f, index => ({ ...albumFrame('L8', index, 7), ...(index === 1 ? { caption: orderCaption } : {}) }), { count: 2 });
    f.advance(3_000);
    const { event } = (await f.receive()).data;
    assert.deepEqual([event.statementOrderId, event.statementReason], [undefined, 'photo_limit']);
    assert.deepEqual([drafts.length, orders.length], [0, 0]);
  }
});

const batchLine = code => `Muốn huỷ cả đợt này thì trả lời "huỷ đợt" vào tin này · mã ${code}`;
const resultBody = (code = 'BK-ACDEFH') => 'Đã lập 2 phiếu chi (kiểm thử), tổng 90.003 đ.\n' + batchLine(code);

test('Đợt 3b: statementBatchLine reads only the LAST line and returns its BK- code or null', () => {
  assert.equal(statementBatchLine(resultBody()), 'BK-ACDEFH');
  assert.equal(statementBatchLine(resultBody() + '\n  \r\n'), 'BK-ACDEFH');
  assert.equal(statementBatchLine('  ' + batchLine('BK-34679Y') + '  '), 'BK-34679Y');
  assert.equal(statementBatchLine(batchLine('BK-ACDEFH').normalize('NFD')), 'BK-ACDEFH', 'NFC before matching');
  assert.equal(statementBatchLine(batchLine('BK-ACDEFH') + '\r\n' + batchLine('BK-ACDEFJ')), 'BK-ACDEFJ', 'only the last line counts');
  for (const bad of [resultBody() + '\nCảm ơn anh', batchLine('BK-ACDEF0'), batchLine('BK-ACDEFB'), batchLine('BK-ACDEFHJ'), batchLine('BK-ACDEF'),
    batchLine('bk-ACDEFH'), batchLine('XT-ACDEFH'), batchLine('BK-ACDEFH') + '.', 'Ghi chú: ' + batchLine('BK-ACDEFH'),
    batchLine('BK-ACDEFH').replace('"huỷ đợt"', '“huỷ đợt”'), batchLine('BK-ACDEFH').replace(' · ', ' - '), '', '\n', null, 42])
    assert.equal(statementBatchLine(bad), null, String(bad));
});

// Review #612 N3: mã đợt giữ 30 ngày (Trả lời tin kết quả của đợt A hôm qua vẫn mang mã A ⇒ CRM báo A quá hạn, không chọn đợt B hôm nay);
// Trả lời một tin của bot KHÔNG còn mã (quá 30 ngày, tin khác của bot, dòng mã không ở cuối) ⇒ cờ statementBatchStale, trừ câu xác nhận thuần.
test('Đợt 3b: a Reply to the bot result message carries its batch code for 30 days; a bot message without a code is flagged stale; another author or a forward is neither', async t => {
  const DAY = 24 * 3600_000;
  const cases = {
    reply: ['BK-ACDEFH', undefined],
    'reply after a worker restart': ['BK-ACDEFH', undefined],
    'just under 24 hours': ['BK-ACDEFH', undefined],
    'yesterday (25 hours later, CRM says expired)': ['BK-ACDEFH', undefined],
    'just under 30 days': ['BK-ACDEFH', undefined],
    'exactly 30 days later': [undefined, true],
    'reply to another bot message': [undefined, true],
    'plain ok to another bot message': [undefined, undefined],
    'reply quoting the person\'s own message': [undefined, undefined],
    'reply quoting a third person': [undefined, undefined],
    'forwarded reply': [undefined, undefined],
    'not a reply': [undefined, undefined],
    'line not last in the result message': [undefined, true],
  };
  const waits = { 'just under 24 hours': DAY - 1_001, 'yesterday (25 hours later, CRM says expired)': DAY + 3600_000,
    'just under 30 days': 30 * DAY - 1_001, 'exactly 30 days later': 30 * DAY - 1_000 };
  for (const [variant, [expected, stale]] of Object.entries(cases)) {
    const first = await looseFixture(t, { sendIds: [987654, 987655] });
    let fx = first, f = first.f;
    const startedAt = f.clock.at;
    assert.equal((await send(f, 'result-1', variant.startsWith('line not last') ? resultBody() + '\nCảm ơn anh' : resultBody())).status, 'sent', variant);
    f.advance(1_000);
    assert.equal((await send(f, 'other-1', 'Dạ phòng 101 còn trống ạ')).status, 'sent', variant);
    if (variant === 'reply after a worker restart') {
      await f.bridge.close();
      fx = await looseFixture(t, { config: first.f.config });
      f = fx.f; f.clock.at = Math.max(f.clock.at, first.f.clock.at);
    }
    f.advance(waits[variant] ?? 2_000);
    const reply = text(f, 'r1', variant.startsWith('plain ok') ? 'ok' : 'huỷ đợt');
    if (variant !== 'not a reply') reply.data.quote = { ownerId: variant === 'reply quoting the person\'s own message' ? channel.pairedUid
      : variant === 'reply quoting a third person' ? '300' : channel.ownUid,
      globalMsgId: /another bot message/.test(variant) ? 987655 : 987654, ts: startedAt, msg: 'untrusted quote BK-ACDEFJ' };
    if (variant === 'forwarded reply') reply.data.fw = true;
    await f.session.capture(reply);
    const { event } = (await f.receive()).data;
    assert.equal(event.messageId, 'r1', variant);
    assert.equal(event.statementBatchCode, expected, variant);
    assert.equal(event.statementBatchStale, stale, variant);
    // Mã đợt chỉ là gợi ý cho mô hình: không lệnh, không lý do, không RPC nào.
    assert.deepEqual([event.statementOrderId, event.statementReason, event.statementConfirmed], [undefined, undefined, undefined], variant);
    assert.deepEqual([first, fx].flatMap(({ drafts, orders, confirms, records }) => [...drafts, ...orders, ...confirms, ...records]), [], variant);
    // Trả lời đúng tin kết quả: chữ MỚI của người gửi đi như tin thường của họ; không bao giờ có thân tin trích dẫn.
    if (expected) assert.equal(event.text, 'huỷ đợt', variant);
    else if (variant !== 'not a reply') assert.ok(event.text.startsWith('[Nội dung Zalo chuyển tiếp'), variant);
    assert.doesNotMatch(event.text, /untrusted|BK-/, variant);
    await f.ack(event.id);
    assert.equal((await f.receive()).data.status, 'empty', variant);
  }
});

test('Đợt 3b: the batch code is one old-shape inbound record (old journals load, the unchanged validator accepts it), overtakes waiting photos, survives /new, never overwrites and is kept for 30 days (review #612 N3)', async t => {
  // Sổ do worker trước ghi: chỉ có bản ghi outbound «sent», không có mã đợt.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-native-media-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = { stateRoot: root, channels: [{ ...channel }] };
  createNativeJournal(root, channel).update('outbound', 'old-1', { id: 'old-1', digest: nativeDigest(resultBody()), status: 'sent',
    startedAt: Date.now() - 2_000, messageId: '987000', finishedAt: Date.now() - 1_900 });
  const { f, drafts, orders } = await looseFixture(t, { config, sendIds: [987654] });
  // Trả lời một tin worker cũ đã gửi (kể cả có dòng mã): không có mã, không lỗi.
  const oldReply = text(f, 'r0', 'huỷ đợt'); oldReply.data.quote = { ownerId: channel.ownUid, globalMsgId: '987000' };
  await f.session.capture(oldReply);
  const plain = (await f.receive()).data.event;
  assert.equal(plain.statementBatchCode, undefined); await f.ack(plain.id);
  const startedAt = f.clock.at;
  assert.equal((await send(f, 'result-1', resultBody())).status, 'sent');
  const state = JSON.parse(fs.readFileSync(path.join(root, `${nativeDigest([channel.accountId, channel.profile, channel.generation])}.json`), 'utf8'));
  validateNativeJournalSnapshot(state, channel);
  assert.deepEqual(Object.keys(state.outbound['result-1']).sort(), ['digest', 'finishedAt', 'id', 'messageId', 'startedAt', 'status']);
  const id = nativeDigest([channel.accountId, channel.generation, channel.pairedUid, '987654']);
  const stored = 'native.statement.batch.v1 BK-ACDEFH';
  assert.deepEqual(state.inbound[id], { id, messageId: '987654', sentAt: startedAt, senderUid: channel.pairedUid, status: 'accepted', text: stored,
    digest: nativeDigest(['987654', startedAt, stored]), dispatchedAt: state.inbound[id].dispatchedAt, acknowledgedAt: state.inbound[id].dispatchedAt });
  assert.ok(Number.isSafeInteger(state.inbound[id].dispatchedAt));
  assert.equal(isStatementAlbumReceipt(stored), false, 'never read as photo evidence, by this or an older worker');
  // Trả lời có mã vượt nhóm ảnh đang chờ, đi riêng; nhóm ảnh đi sau, không có chữ, không có mã.
  f.advance(1_000);
  await f.session.capture(photo(f, '301', {}));
  f.advance(10);
  const reply = text(f, 'r1', 'huỷ đợt'); reply.data.quote = { ownerId: channel.ownUid, globalMsgId: 987654, ts: startedAt };
  await f.session.capture(reply); await f.flush();
  const first = (await f.receive()).data.event;
  assert.deepEqual([first.messageId, first.statementBatchCode, first.media], ['r1', 'BK-ACDEFH', undefined]);
  await f.ack(first.id);
  f.advance(30_000);
  const photos = (await f.receive()).data.event;
  assert.deepEqual([photos.media.length, photos.text, photos.statementBatchCode], [1, undefined, undefined]);
  await f.ack(photos.id);
  // /new không xoá mã đợt (huỷ không phải quyền tạo; CRM tự kiểm).
  await f.session.capture(text(f, 'n1', '/new')); await f.ack((await f.receive()).data.event.id);
  const again = text(f, 'r2', 'huỷ đợt giúp anh'); again.data.quote = { ownerId: channel.ownUid, globalMsgId: '987654', ts: startedAt };
  await f.session.capture(again);
  const second = (await f.receive()).data.event;
  assert.equal(second.statementBatchCode, 'BK-ACDEFH'); await f.ack(second.id);
  assert.deepEqual([drafts.length, orders.length], [0, 0]);
  // Sau 30 ngày (review #612 N3; trước là 24 giờ), lượt poll kế tiếp chỉ để lại tombstone; Trả lời lúc đó không có mã, mang cờ statementBatchStale.
  f.advance(24 * 3600_000);
  assert.equal((await f.receive()).data.status, 'empty');
  assert.equal(createNativeJournal(root, channel).get('inbound', id).text, stored, 'qua 24 giờ vẫn giữ mã (CRM tự báo quá hạn)');
  f.advance(29 * 24 * 3600_000);
  assert.equal((await f.receive()).data.status, 'empty');
  const tombstone = createNativeJournal(root, channel).get('inbound', id);
  assert.deepEqual([tombstone.status, 'text' in tombstone], ['accepted', false]);
  const late = text(f, 'r3', 'huỷ đợt'); late.data.quote = { ownerId: channel.ownUid, globalMsgId: '987654', ts: startedAt };
  await f.session.capture(late);
  const lateEvent = (await f.receive()).data.event;
  assert.deepEqual([lateEvent.statementBatchCode, lateEvent.statementBatchStale], [undefined, true]);
  {
    // Không bao giờ ghi đè một bản ghi đã có (id tin trùng); biên nhận không nhận ra thì không ghi gì.
    const { f: g } = await looseFixture(t, { sendIds: [555001, -1] });
    await g.session.capture(text(g, '555001', 'tin của người gửi'));
    await g.ack((await g.receive()).data.event.id);
    const before = g.journal().find(record => record.messageId === '555001');
    assert.equal((await send(g, 'result-2', resultBody())).status, 'sent');
    assert.deepEqual(g.journal().find(record => record.messageId === '555001'), before);
    assert.ok(g.faults.includes('native_statement_batch_unrecordable'));
    assert.equal((await send(g, 'result-3', resultBody('BK-ACDEFJ'))).status, 'outcome_unknown');
    assert.equal(g.journal().some(record => isStatementBatchRecord(record.text)), false);
  }
});
