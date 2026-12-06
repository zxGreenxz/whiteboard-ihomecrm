// Test hàm thuần của send-push: data trong payload (hợp đồng plan 2026-10-21 §4) và quy tắc DUPLICATE.
import assert from 'node:assert/strict';
import { apnsPayload, apnsToken, providerToken, releaseFilter, sendApns, unavailablePushOutcome } from './apns.ts';
import {
  buildPushData,
  buildPushPayload,
  decideExistingIdempotencyKey,
  MAX_DATA_NOTIFICATION_IDS,
  SENDING_FRESH_MS,
  utf8len,
} from './policy.ts';

const ORG = '0e5d1f9a-3c2b-4a1d-9f00-112233445566';
const USER = '7a7a7a7a-0000-4000-8000-000000000001';
const OTHER = '7a7a7a7a-0000-4000-8000-000000000002';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = Date.parse('2026-10-21T08:00:00Z');

Deno.test('an unavailable APNs or VAPID provider cannot stop the shared drain', () => {
  assert.equal(unavailablePushOutcome(false, true), 'PROVIDER_ERROR');
  assert.equal(unavailablePushOutcome(true, false), 'PROVIDER_ERROR');
  assert.equal(unavailablePushOutcome(false, false), 'CONFIG_ERROR');
});

Deno.test('revocation requires the raw device credential, old owner and installation', async () => {
  const input = { userId: USER, deviceId: uuid(1), proof: 'ab'.repeat(32) };
  const filter = await releaseFilter(input);
  assert.equal(filter?.id, input.deviceId);
  assert.equal(filter?.user_id, USER);
  assert.notEqual(filter?.auth, input.proof);
  assert.match(filter!.auth, /^[0-9a-f]{64}$/);
  assert.notDeepEqual(await releaseFilter({ ...input, proof: filter!.auth }), filter);
  assert.equal(await releaseFilter({ ...input, userId: 'other' }), null);
  assert.equal(await releaseFilter({ ...input, proof: '' }), null);
});

Deno.test('a late 410 older than the latest Apple registration cannot prune the device', async () => {
  const rejected: typeof fetch = () => Promise.resolve(Response.json({ reason: 'Unregistered', timestamp: NOW }, { status: 410 }));
  await assert.rejects(sendApns('apns://com.ihomecrm.mobile/abcd', '{}', 'jwt', rejected,
    new Date(NOW + 1000).toISOString()), { statusCode: 503 });
});

Deno.test('APNs alert fits 4096 bytes and preserves the account, company and newest notification', () => {
  const ids = Array.from({ length: 20 }, (_, i) => uuid(i + 1));
  const payload = apnsPayload('Tiêu đề', 'Thông báo nhiều byte 🔔'.repeat(500), '/tasks',
    { notificationIds: ids, organizationId: ORG, userId: OTHER, aps: { sound: 'bad' } }, USER);
  assert.ok(utf8len(payload) <= 4096);
  const parsed = JSON.parse(payload);
  assert.equal(parsed.aps.sound, 'default');
  assert.equal(parsed.aps.alert.title, 'Tiêu đề');
  assert.deepEqual(parsed.crm, { userId: USER, url: '/tasks', organizationId: ORG, notificationIds: ids });
});

Deno.test('APNs signs ES256 with Apple Team ID and reuses its provider token', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pem = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))));
  const token = await providerToken('team', 'kid', pem, NOW);
  assert.equal(await providerToken('team', 'kid', pem, NOW + 10_000), token);
  const [header, claims, signature] = token.split('.');
  assert.deepEqual(JSON.parse(atob(header)), { alg: 'ES256', kid: 'kid' });
  assert.deepEqual(JSON.parse(atob(claims)), { iss: 'team', iat: Math.floor(NOW / 1000) });
  const bytes = Uint8Array.from(atob(signature.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, bytes,
    new TextEncoder().encode(header + '.' + claims)), true);
});

Deno.test('TestFlight uses the fixed production Apple provider and classifies token retirement independently', async () => {
  const endpoint = 'apns://com.ihomecrm.mobile/abcdef';
  assert.throws(() => apnsToken('apns://other/abcdef'));
  await sendApns(endpoint, '{}', 'jwt', (url, init) => {
    assert.equal(url, 'https://api.push.apple.com/3/device/abcdef');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('apns-topic'), 'com.ihomecrm.mobile');
    assert.equal(headers.get('authorization'), 'bearer jwt');
    assert.equal(headers.get('apns-push-type'), 'alert');
    assert.equal(init?.redirect, 'error');
    return Promise.resolve(new Response(null, { status: 200 }));
  });
  for (const [status, reason, statusCode] of [[410, 'Unregistered', 410], [400, 'BadDeviceToken', 410],
    [404, 'BadPath', 400], [403, 'InvalidProviderToken', 403], [429, 'TooManyRequests', 429]] as const) {
    await assert.rejects(sendApns(endpoint, '{}', 'jwt', () => Promise.resolve(Response.json({ reason }, { status }))),
      { statusCode });
  }
});

// ── data ─────────────────────────────────────────────────────────────────────────────────────

Deno.test('data gộp body.data + notificationIds (≤20 UUID hợp lệ, bỏ trùng) + organizationId', () => {
  const ids = [uuid(1), 'khong-phai-uuid', uuid(1), ...Array.from({ length: 30 }, (_, i) => uuid(i + 2))];
  const data = buildPushData({ data: { kind: 'E1', organizationId: ORG }, notificationIds: ids });
  assert.equal(data.kind, 'E1');
  assert.equal(data.organizationId, ORG);
  const picked = data.notificationIds as string[];
  assert.equal(picked.length, MAX_DATA_NOTIFICATION_IDS);
  assert.equal(picked[0], uuid(1));
  assert.equal(new Set(picked).size, picked.length);
  assert.ok(!picked.includes('khong-phai-uuid'));
});

Deno.test('notificationIds lấy từ body.data khi body.notificationIds rỗng; organizationId ở body thắng data', () => {
  const data = buildPushData({ notificationIds: [], organizationId: ORG, data: { notificationIds: [uuid(9)], organizationId: uuid(99) } });
  assert.deepEqual(data, { notificationIds: [uuid(9)], organizationId: ORG });
});

Deno.test('giá trị sai kiểu bị bỏ, không ném: data là mảng, org không phải UUID', () => {
  assert.deepEqual(buildPushData({ data: [1, 2], organizationId: 'org-1' }), {});
  assert.deepEqual(buildPushData({ data: { organizationId: 42, notificationIds: 'x' } }), {});
});

// ── payload + trần byte ──────────────────────────────────────────────────────────────────────

const base = { title: 'Phiếu chờ duyệt', url: '/approvals', tag: 'crm-1', icon: '/pwa-192.png', badge: '/pwa-192.png' };

Deno.test('payload dưới trần giữ nguyên và mang data cho service worker', () => {
  const data = buildPushData({ notificationIds: [uuid(1)], organizationId: ORG });
  const built = buildPushPayload({ ...base, body: 'Có 1 phiếu', data }, 3500);
  assert.deepEqual(JSON.parse(built.payload), { ...base, body: 'Có 1 phiếu', data: { notificationIds: [uuid(1)], organizationId: ORG } });
  assert.deepEqual([built.truncatedBody, built.droppedNotificationIds], [false, 0]);
});

Deno.test('quá trần ⇒ cắt notificationIds TRƯỚC, nội dung còn nguyên nếu đủ chỗ', () => {
  const data = buildPushData({ notificationIds: Array.from({ length: 20 }, (_, i) => uuid(i + 1)), organizationId: ORG });
  const body = 'Nội dung tiếng Việt có dấu '.repeat(4);
  const full = buildPushPayload({ ...base, body, data }, 100_000);
  const limit = full.bytes - 200; // thiếu ~200 byte ⇒ đủ bớt vài id là vừa
  const built = buildPushPayload({ ...base, body, data }, limit);
  assert.ok(built.bytes <= limit);
  assert.equal(built.truncatedBody, false);
  assert.ok(built.droppedNotificationIds > 0 && built.droppedNotificationIds < 20);
  const parsed = JSON.parse(built.payload);
  assert.equal(parsed.body, body);
  assert.equal(parsed.data.organizationId, ORG);
});

Deno.test('nội dung quá dài ⇒ bỏ hết id rồi cắt nội dung có dấu …, payload vừa trần', () => {
  const data = buildPushData({ notificationIds: [uuid(1), uuid(2)], organizationId: ORG });
  const built = buildPushPayload({ ...base, body: 'Ồ'.repeat(5000), data }, 3500);
  assert.ok(built.bytes <= 3500);
  assert.equal(built.bytes, utf8len(built.payload));
  assert.equal(built.truncatedBody, true);
  assert.equal(built.droppedNotificationIds, 2);
  const parsed = JSON.parse(built.payload);
  assert.ok(String(parsed.body).endsWith('…'));
  assert.deepEqual(parsed.data, { organizationId: ORG });
});

// ── DUPLICATE hay gửi lại ────────────────────────────────────────────────────────────────────

const log = (outcome: unknown, ageMs: number, user: unknown = USER) =>
  ({ outcome, created_at: new Date(NOW - ageMs).toISOString(), user_id: user });

Deno.test('lượt trước SENT/PARTIAL ⇒ DUPLICATE (dịch vụ push đã nhận, gửi lại là trùng)', () => {
  assert.equal(decideExistingIdempotencyKey(log('SENT', 60_000), USER, NOW), 'duplicate');
  assert.equal(decideExistingIdempotencyKey(log('PARTIAL', 3_600_000), USER, NOW), 'duplicate');
});

Deno.test('SENDING trong 15 phút ⇒ DUPLICATE; quá 15 phút ⇒ giành lại', () => {
  assert.equal(decideExistingIdempotencyKey(log('SENDING', SENDING_FRESH_MS - 1000), USER, NOW), 'duplicate');
  assert.equal(decideExistingIdempotencyKey(log('SENDING', SENDING_FRESH_MS + 1000), USER, NOW), 'reclaim');
  assert.equal(decideExistingIdempotencyKey({ outcome: 'SENDING', created_at: 'không phải ngày', user_id: USER }, USER, NOW), 'duplicate');
});

Deno.test('lượt trước lỗi hoặc không thiết bị ⇒ giành lại khoá để gửi lại (không còn SENT giả)', () => {
  for (const outcome of ['ALL_FAILED', 'PROVIDER_ERROR', 'NO_DEVICE']) {
    assert.equal(decideExistingIdempotencyKey(log(outcome, 1000), USER, NOW), 'reclaim', outcome);
  }
});

Deno.test('khoá thuộc người khác ⇒ conflict, không gửi; so UUID không phân biệt hoa thường', () => {
  assert.equal(decideExistingIdempotencyKey(log('ALL_FAILED', 1000, OTHER), USER, NOW), 'conflict');
  assert.equal(decideExistingIdempotencyKey(log('SENT', 1000, null), USER, NOW), 'conflict');
  assert.equal(decideExistingIdempotencyKey(log('ALL_FAILED', 1000, USER.toUpperCase()), USER, NOW), 'reclaim');
});
