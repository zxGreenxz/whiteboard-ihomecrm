import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNativeBridge } from '../../worker/lib/hermes-native-bridge.js';

// Bot Zalo lập phiếu chi Đợt 4: tin phiếu chi LẺ có chữ + ảnh hoá đơn phải tới mô hình trong CÙNG một sự kiện (mô hình mới gửi được ảnh
// ngay trong expense.create). Worker không có luồng riêng cho phiếu lẻ: chú thích trên ảnh, chữ gõ sau ảnh (trong waitMs) và chữ gõ trước
// ảnh có ý lập phiếu chi "kèm / theo ảnh / hoá đơn" (giữ intentHoldMs như bảng kê Đợt 2) đều đi chung với ảnh. Chữ gõ trước ảnh mà không
// nhắc ảnh / hoá đơn đi riêng ngay (không giữ mọi tin chữ 15 giây). Ảnh tổng hợp, không ảnh / UID / số thật.
const channel = { accountId: '11111111-1111-4111-8111-111111111111', ownUid: '100', pairedUid: '200', mainUid: '200',
  profile: 'personal-fixture', generation: '22222222-2222-4222-8222-222222222222', token: 'hzn_' + 'e'.repeat(64) };
// JPEG tổng hợp 100×100 (chỉ SOI, SOF, SOS, EOI).
const ORDER_ID = '33333333-3333-4333-8333-333333333333', DRAFT_ID = '44444444-4444-4444-8444-444444444444';
const JPEG = Buffer.from('ffd8ffc00011080064006403012200021101031101ffda0008010100003f00123456ffd9', 'hex');
const jpegFor = url => Buffer.concat([JPEG.subarray(0, -2), Buffer.from(String(url).split('/').pop()), JPEG.subarray(-2)]);

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-native-expense-'));
  const config = { stateRoot: root, channels: [{ ...channel }] };
  const clock = { at: Date.now() };
  // Mỗi ảnh một nội dung khác (số msgId trong dữ liệu quét): ba ảnh giống hệt nhau thì worker 3b báo duplicate_photos.
  const fetchMedia = async url => new Response(jpegFor(url), { headers: { 'content-type': 'image/jpeg' } });
  const bridge = createNativeBridge({ config, now: () => clock.at, fetchMedia, onFault: () => {} });
  const api = { sendMessage: async () => ({ message: { msgId: 987654 }, attachment: [] }) };
  // Đợt 3b: worker có nguồn CRM như production (cấp lệnh bảng kê / lệnh chờ xác nhận); ghi lại để đếm lệnh đã cấp.
  const issued = { orders: [], drafts: [] };
  const session = bridge.attach({ accountId: channel.accountId, ownUid: '100', isActive: () => true, api,
    registerStatementOrder: async value => { issued.orders.push(value); return ORDER_ID; },
    registerStatementDraft: async value => { issued.drafts.push(value); return DRAFT_ID; } });
  const url = await bridge.listen(0);
  t.after(async () => { await bridge.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const request = async (route, body) => {
    const response = await fetch(url + route, { method: 'POST', headers: { Authorization: `Bearer ${channel.token}` }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const receive = () => request('/v1/receive', { generation: channel.generation, accept: ['photo', 'notice'] });
  const ack = eventId => request('/v1/ack', { generation: channel.generation, eventId, status: 'accepted' });
  const flush = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };
  const advance = ms => { clock.at += ms; };
  const base = data => ({ type: 0, isSelf: false, threadId: '200', data: { uidFrom: '200', idTo: '100', ts: String(clock.at), ...data } });
  const photo = (msgId, caption = '') => base({ msgType: 'chat.photo', msgId,
    content: { title: caption, description: '', href: `https://photo-stal.zdn.vn/${msgId}.jpg`, thumb: `https://photo-stal.zdn.vn/${msgId}.jpg`,
      childnumber: 0, action: 'recommened.link', type: '', params: JSON.stringify({ hd: `https://photo-stal.zdn.vn/${msgId}.jpg`, width: 100, height: 100 }) } });
  const text = (msgId, content) => base({ msgType: 'webchat', msgId, content });
  await receive(); // adapter khai accept trước khi có tin.
  return { session, receive, ack, flush, advance, photo, text, issued };
}
// Lấy hết sự kiện tới khi worker trả rỗng (ack từng sự kiện).
async function drain(f) {
  const events = [];
  for (let i = 0; i < 6; i++) {
    const { data } = await f.receive();
    if (data.status !== 'message') break;
    events.push(data.event); await f.ack(data.event.id);
  }
  return events;
}
const order = 'Lập phiếu chi 350k sửa vòi nước phòng 201 Toà thử';

test('Đợt 4: chữ lệnh phiếu chi lẻ và ảnh hoá đơn đi chung MỘT sự kiện (chú thích, gõ sau ảnh, gõ trước ảnh có nhắc ảnh)', async t => {
  // draft: Đợt 3b cấp lệnh bảng kê chờ xác nhận cho chữ có cụm «kèm ảnh / hoá đơn» kể cả MỘT ảnh; mô hình nhìn ảnh rồi theo
  // _STATEMENT_SINGLE_RULE (adapter) mà lập MỘT phiếu bằng expense.create kèm photos khi ảnh chỉ là một hoá đơn.
  for (const [label, steps, photos, draft] of [
    ['chú thích trên ảnh', async f => { await f.session.capture(f.photo('301', order)); }, 1, false],
    ['gõ sau ảnh trong 30 giây', async f => { await f.session.capture(f.photo('302')); await f.flush(); f.advance(2_000);
      await f.session.capture(f.text('t2', order)); }, 1, false],
    ['gõ trước ảnh, có nhắc ảnh hoá đơn', async f => { await f.session.capture(f.text('t3', order + ' kèm ảnh hoá đơn'));
      assert.equal((await f.receive()).data.status, 'empty', 'chữ có ý lập phiếu chi kèm ảnh đợi ảnh');
      f.advance(3_000); await f.session.capture(f.photo('303')); }, 1, true],
    ['gõ trước ba ảnh, có nhắc ảnh', async f => { await f.session.capture(f.text('t4', order + ' kèm 3 ảnh hoá đơn'));
      await f.receive(); f.advance(2_000);
      for (const id of ['304', '305', '306']) { await f.session.capture(f.photo(id)); f.advance(10); } }, 3, true],
  ]) {
    const f = await fixture(t);
    await steps(f);
    await f.flush(); f.advance(3_100);
    const events = await drain(f);
    assert.equal(events.length, 1, label);
    assert.equal(events[0].media?.length, photos, label);
    assert.ok(events[0].media.every(item => item.sha256 && !item.error), label);
    assert.ok(events[0].text.includes(order), label);
    // Không dòng lý do bảng kê nào (adapter không cấm gì thêm); chữ không có cụm «kèm ảnh / hoá đơn» ⇒ không lệnh (tin phiếu chi thường);
    // có cụm ⇒ một lệnh chờ xác nhận gắn đúng các ảnh của lượt (Đợt 3b), không lệnh đúng mẫu nào.
    assert.equal(events[0].statementReason, undefined, label);
    assert.deepEqual([events[0].statementOrderId, events[0].statementConfirm === true, f.issued.drafts.length, f.issued.orders.length],
      draft ? [DRAFT_ID, true, 1, 0] : [undefined, false, 0, 0], label);
  }
});

test('Đợt 4 (tự quyết): chữ gõ trước ảnh mà KHÔNG nhắc ảnh / hoá đơn đi riêng ngay, ảnh tới sau là sự kiện kế tiếp', async t => {
  const f = await fixture(t);
  await f.session.capture(f.text('t5', order));
  const first = (await f.receive()).data;
  assert.equal(first.status, 'message'); assert.equal(first.event.media, undefined); assert.equal(first.event.text, order);
  await f.ack(first.event.id);
  f.advance(2_000); await f.session.capture(f.photo('307')); await f.flush(); f.advance(31_000);
  const [later] = await drain(f);
  assert.equal(later.media.length, 1);
});
