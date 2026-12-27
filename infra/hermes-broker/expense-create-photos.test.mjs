import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
// external-group-mount nạp broker.mjs ngược lại: nạp trước (như expense-actions.test.mjs).
import './external-group-mount.mjs';
import { createBroker, EXPENSE_CREATE_PHOTO_FAILURE_TEXTS, EXPENSE_PAY_PHOTO_FAILURE_TEXTS, rejectedDetail } from './broker.mjs';
import { ACTION_REASONS } from './action-reasons.mjs';
import { Readable } from 'node:stream';
import { createDependencyScope } from './dependency-scope.mjs';
import { createActionCatalog } from './action-catalog.mjs';
import { createActionRuntime } from './action-runtime.mjs';
import { createActionReads, EXPENSE_CREATE_PHOTOS_RPC } from './action-adapter.mjs';
import { createVoucherPhotos } from './voucher-photo.mjs';
import { CONFIRM_TTL_MS } from './confirm-guard.mjs';
import { EXPENSE_APPROVE, EXPENSE_CREATE_KEY, EXPENSE_CREATE_MAX_PHOTOS, EXPENSE_RPC, expenseCatalog } from './expense-actions-contract.mjs';

// Bot Zalo lập phiếu chi Đợt 4: expense.create kèm 1–6 ảnh Zalo. Phía connector: khuôn tham số (trần 6), khoá gắn ảnh, token gắn cả ảnh
// (lượt xác nhận chỉ token ⇒ ghi đúng ảnh đã xem), params lệch kèm token ⇒ bản xem trước mới theo ảnh mới, ảnh của bản xem trước được giữ tới
// hết hạn token, adapter đi RPC riêng và dọn tệp khi SQL từ chối. Số / mã / tên giả.
const id = n => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const TOKEN = `hc_${'A'.repeat(43)}`;
const START = Date.parse('2026-12-09T05:00:00.000Z');
const ITEM = { buildingName: 'Toà thử', roomName: '201', amount: 350_000, content: 'mua vòi nước' };
const PHOTO_KEY = 'income_expenses.add_photo';
const photo = digit => ({ photoRef: 'zimg_' + digit.repeat(32), sha256: digit.repeat(64), mime: 'image/jpeg', bytes: 2400 });
const RESOLVED = { items: [{ buildingId: id('f'), roomId: id('1'), typeId: id('2'), cashbookId: id('3') }] };
const PREVIEW = { kind: 'preview', preview: { summary: 'Ghi 1 phiếu chi kèm 1 ảnh, tổng 350.000đ.', photoCount: 1 }, basis: 'b'.repeat(32),
  resolved: RESOLVED, confirm: 'required' };

function setup(t, { action = [EXPENSE_CREATE_KEY, PHOTO_KEY], respond } = {}) {
  const scope = createDependencyScope(); t.after(() => scope.close());
  const requests = [];
  const identity = () => ({ row: { id: id('a'), assistantId: id('b'), userId: id('c'), organizationId: id('d'), expiresAt: START + 86_400_000,
    epoch: 1, state: 'active', restrictions: { read: [], action } }, effective: { read: [], action }, isSuperadmin: false,
  policyEpoch: 'a'.repeat(64), contextVersion: 'b'.repeat(64), assistantScopeIds: [id('e')],
  scopesByPermission: Object.fromEntries(action.map(key => [key, { buildingIds: [id('f')], cashbookIds: [] }])) });
  let next = 0;
  const service = {
    async prepareAction(_token, request) { requests.push(structuredClone(request)); return Object.freeze({}); },
    async finalizeAction(_token, _receipt, hooks) { return respond(requests.at(-1), hooks); },
  };
  const runtime = createActionRuntime({ catalog: expenseCatalog(), service, clock: () => START, mintRequestId: () => id(String(++next)) });
  const broker = createBroker({ authority: { identifyConnection: async () => ({ connectionId: id('a') }), resolve: async () => identity(),
    checkUnchanged: async () => {} }, dependencyScope: scope, audit: async () => {}, clock: () => START, actions: runtime });
  const call = async (args, name = 'crm_action_run') => {
    const result = await broker.callTool(TOKEN, name, args);
    assert.equal(result.isError, false);
    return JSON.parse(result.content[0].text);
  };
  return { broker, requests, call };
}

test('runtime: token gắn cả ảnh; «ok» chỉ token ⇒ ghi đúng ảnh đã xem một lần; params lệch kèm token ⇒ bản xem trước mới theo ảnh mới', async t => {
  const applied = { kind: 'applied', result: { vouchers: [{ code: 'PC2612001', statusText: 'Đã duyệt và CHI khỏi sổ Quỹ thử' }], photoCount: 1 },
    link: '/income-expense/voucher/' + id('6') };
  const env = setup(t, { respond: request => request.phase === 'apply' ? applied : PREVIEW });
  const params = { items: [ITEM], photos: [photo('1')] };
  const first = await env.call({ action: 'expense.create', params });
  assert.deepEqual([first.outcome, first.applied], ['confirmation_required', false]);
  assert.equal(first.preview.photoCount, 1);
  assert.deepEqual(env.requests[0], { op: 'run', action: 'expense.create', phase: 'preview', requestId: id('1'), params });
  // Mô hình gửi token kèm ẢNH KHÁC (người dùng đổi ảnh / chép nhầm) ⇒ không ghi; token cũ huỷ; lượt đó là bản xem trước của ảnh mới.
  const changed = { items: [ITEM], photos: [photo('2')] };
  const again = await env.call({ action: 'expense.create', params: changed, confirmToken: first.confirmToken });
  assert.deepEqual([again.outcome, again.applied], ['confirmation_required', false]);
  assert.deepEqual(env.requests.map(request => [request.phase, request.params.photos[0].sha256[0]]), [['preview', '1'], ['preview', '2']]);
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', confirmToken: first.confirmToken }),
    error => error.code === 'confirmation_invalid');
  // «ok» ⇒ chỉ action + confirmToken ⇒ đúng một lệnh ghi với ảnh của bản vừa xem.
  const done = await env.call({ action: 'expense.create', confirmToken: again.confirmToken });
  assert.deepEqual([done.outcome, done.applied, done.result.photoCount], ['applied', true, 1]);
  assert.deepEqual(env.requests[2], { op: 'run', action: 'expense.create', phase: 'apply', requestId: again.requestId, params: changed,
    resolved: RESOLVED, basis: 'b'.repeat(32) });
  // Gọi lặp lượt xác nhận ⇒ token một lần, không lệnh ghi thứ hai.
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', confirmToken: again.confirmToken }),
    error => error.code === 'confirmation_invalid');
  assert.equal(env.requests.filter(request => request.phase === 'apply').length, 1);
});

test(`runtime: trần ${EXPENSE_CREATE_MAX_PHOTOS} ảnh, photos rỗng / sai khuôn ⇒ hỏi lại, không gửi gì; thiếu khoá gắn ảnh ⇒ không lập phiếu kèm ảnh`, async t => {
  const env = setup(t, { respond: () => PREVIEW });
  for (const photos of [['1', '2', '3', '4', '5', '6', '7'].map(photo), [], [{ ...photo('1'), bytes: 0 }], [{ ...photo('1'), extra: 1 }]]) {
    const out = await env.call({ action: 'expense.create', params: { items: [ITEM], photos } });
    assert.deepEqual([out.outcome, out.reason], ['needs_input', 'invalid_params'], String(photos.length));
  }
  assert.equal(env.requests.length, 0);
  assert.equal((await env.call({ action: 'expense.create', params: { items: [ITEM], photos: ['1', '2', '3', '4', '5', '6'].map(photo) } })).outcome,
    'confirmation_required');
  const bare = setup(t, { action: [EXPENSE_CREATE_KEY], respond: () => PREVIEW });
  await assert.rejects(bare.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', params: { items: [ITEM], photos: [photo('1')] } }),
    error => error.code === 'action_rejected' && error.reason === 'action_disabled');
  assert.equal(bare.requests.length, 0);
  assert.equal((await bare.call({ action: 'expense.create', params: { items: [ITEM] } })).outcome, 'confirmation_required', 'phiếu không ảnh vẫn lập được');
});

test('runtime: biên nhận giữ số ảnh khi cắt gọn; uploadId nội bộ không tới mô hình (crm_action_status)', async t => {
  // Biên nhận lớn (tên toà / sổ dài) ⇒ cắt gọn tới mức thứ hai (chỉ mã + hai trạng thái) mà vẫn giữ photoCount; uploadId không bao giờ tới mô hình.
  const vouchers = Array.from({ length: 30 }, (_, index) => ({ code: `PC2612${String(index + 1).padStart(3, '0')}`, building: 'Toà thử ' + 'dài '.repeat(60),
    room: 'P' + index, category: 'Sửa chữa', amount: '350000', amountText: '350.000đ', cashbook: 'Quỹ thử '.repeat(20), voucherDate: '2026-12-09',
    approvalStatus: 'APPROVED', postingStatus: 'POSTED', statusText: 'Đã duyệt và CHI khỏi sổ ' + 'Quỹ thử '.repeat(20) }));
  let big = false;
  const env = setup(t, { respond: request => request.op === 'status'
    ? { kind: 'status', outcome: 'applied', action: 'expense.create', result: { vouchers: big ? vouchers : vouchers.slice(0, 1), photoCount: 2, uploadId: id('5') } }
    : request.phase === 'apply' ? { kind: 'applied', result: { vouchers: vouchers.slice(0, 1), photoCount: 2 } } : PREVIEW });
  const first = await env.call({ action: 'expense.create', params: { items: [ITEM], photos: [photo('1'), photo('2')] } });
  const done = await env.call({ action: 'expense.create', confirmToken: first.confirmToken });
  assert.equal(done.result.photoCount, 2); assert.deepEqual(done.result.vouchers, vouchers.slice(0, 1));
  assert.deepEqual((await env.call({ requestId: first.requestId }, 'crm_action_status')).result, { vouchers: vouchers.slice(0, 1), photoCount: 2 });
  big = true;
  const status = await env.call({ requestId: first.requestId }, 'crm_action_status');
  assert.equal(status.result.photoCount, 2); assert.equal(status.result.vouchers.length, 30); assert.equal(status.result.uploadId, undefined);
  assert.deepEqual(Object.keys(status.result.vouchers[0]), ['code', 'approvalStatus', 'postingStatus'], 'cắt gọn mức thứ hai');
});

test('review #611 N1 / Ni4: lô nhiều khoản kèm ảnh, hai ảnh cùng nội dung ⇒ hỏi lại ngay, chưa gửi gì, chưa giữ ảnh', async t => {
  const env = setup(t, { respond: () => PREVIEW });
  const multi = await env.call({ action: 'expense.create', params: { items: [ITEM, { ...ITEM, amount: 1_200_000, content: 'mua sơn' }], photos: [photo('1')] } });
  assert.deepEqual([multi.outcome, multi.reason, multi.applied], ['needs_input', 'invalid_params', false]);
  assert.match(multi.detail, /^Ảnh đi kèm chỉ nhận khi lập một phiếu, lô này có 2 khoản nên chưa lập phiếu nào và chưa giữ ảnh nào; nhiều khoản thì /);
  assert.ok(multi.detail.includes('expense.attach_photos') && multi.detail.includes('bảng kê'));
  assert.equal(multi.detail.split(';').length, 2, 'khuôn Đợt 5: một dấu chấm phẩy'); assert.doesNotMatch(multi.detail, /\.(\s|$)/, 'không dấu chấm câu');
  assert.match(multi.huongDan, /^CHƯA ghi\. Hỏi lại người dùng/, 'người gửi chọn ảnh nào cho phiếu nào');
  const twin = await env.call({ action: 'expense.create', params: { items: [ITEM], photos: [photo('1'), { ...photo('1'), photoRef: 'zimg_' + '9'.repeat(32) }] } });
  assert.deepEqual([twin.outcome, twin.reason], ['needs_input', 'invalid_params']);
  assert.equal(twin.detail, 'Hai ảnh trong photos có cùng nội dung (cùng sha256), chưa gửi gì; bỏ ảnh trùng rồi gọi lại');
  assert.equal(env.requests.length, 0, 'không lệnh nào xuống connector ⇒ adapter không resolve / giữ ảnh nào');
  // Lượt kèm token mà params đổi sang nhiều khoản ⇒ token cũ huỷ, hỏi lại; không ghi.
  const first = await env.call({ action: 'expense.create', params: { items: [ITEM], photos: [photo('1')] } });
  const swapped = await env.call({ action: 'expense.create', confirmToken: first.confirmToken, params: { items: [ITEM, ITEM], photos: [photo('1')] } });
  assert.deepEqual([swapped.outcome, swapped.reason], ['needs_input', 'invalid_params']);
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', confirmToken: first.confirmToken }),
    error => error.code === 'confirmation_invalid');
  assert.deepEqual(env.requests.map(request => request.phase), ['preview']);
  // Không ảnh: lô nhiều khoản vẫn như cũ.
  assert.equal((await env.call({ action: 'expense.create', params: { items: [ITEM, ITEM] } })).outcome, 'confirmation_required');
});

test('review #611 N4: hỏng tải / dọn ảnh của expense.create nói "chưa lập phiếu nào"; expense.attach_photos giữ câu cũ', async t => {
  for (const reason of ['photo_upload_failed', 'photo_cleanup_failed']) {
    const env = setup(t, { respond: request => request.phase === 'apply' ? { kind: 'rejected', reason, facts: { stage: 'create' } } : PREVIEW });
    const first = await env.call({ action: 'expense.create', params: { items: [ITEM], photos: [photo('1')] } });
    await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', confirmToken: first.confirmToken }), error => {
      assert.equal(error.code, 'action_rejected'); assert.equal(error.reason, reason);
      assert.equal(error.detail, EXPENSE_CREATE_PHOTO_FAILURE_TEXTS[reason]);
      return true;
    });
    const text = EXPENSE_CREATE_PHOTO_FAILURE_TEXTS[reason];
    assert.match(text, /chưa lập phiếu nào|^Chưa lập phiếu nào/, reason); assert.ok(text.includes('chưa gắn ảnh nào'), reason);
    assert.equal(text.split(';').length, 2, 'khuôn Đợt 5: một dấu chấm phẩy'); assert.doesNotMatch(text, /\.(\s|$)/, 'không dấu chấm câu');
    // Không facts (expense.attach_photos, expense.add_photo) ⇒ câu tĩnh cũ.
    assert.equal(rejectedDetail(reason), ACTION_REASONS[reason].text);
  }
});

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const binding = { connectionId: id('a'), tokenDigest: hash(TOKEN), expectedEpoch: 1, expectedPolicyVersion: 0,
  expectedMembershipId: id('a'), expectedAuthorizationVersion: 1, expectedSessionRevision: 1 };
const accessToken = 'e30.' + Buffer.from(JSON.stringify({ role: 'authenticated', sub: id('c'), session_id: id('c') })).toString('base64url') + '.sig';
const storageConfig = { url: 'https://fixture.invalid', publishableKey: 'sb_publishable_fixture' };
const staged = digit => ({ meta: photo(digit), data: Buffer.from('synthetic ' + digit), uid: id('c') });

test('adapter: kèm ảnh ⇒ RPC riêng; xem trước giữ ảnh tới hết hạn token, không tải; ghi tải rồi một lời gọi SQL, SQL từ chối ⇒ dọn tệp; SQL cũ ⇒ action_disabled', async () => {
  const hooks = () => ({ signal: AbortSignal.timeout(4000), onDispatch() {}, onRejected() {} });
  const params = { items: [ITEM], photos: [photo('1'), photo('2')] };
  const MODES = ['preview', 'apply', 'rejected', 'expired', 'duplicate', 'auto', 'disabled', 'plain', 'missing', 'missing-apply', 'lost',
    'upload-failed', 'sql-upload', 'cleanup-failed'];
  const APPLY = ['apply', 'rejected', 'missing-apply', 'lost', 'upload-failed', 'sql-upload', 'cleanup-failed'];
  for (const mode of MODES) {
    const calls = [], holds = [], released = [];
    const reads = createActionReads({ ...storageConfig, catalog: expenseCatalog(), dependencyScope: { track: fn => fn() },
      voucherPhotos: mode === 'disabled' ? undefined : { resolve(actor, image, options) {
        assert.deepEqual(actor, binding); holds.push(options?.holdMs ?? 0);
        if (mode === 'expired') throw Object.assign(new Error('photo_unavailable'), { code: 'action_rejected', reason: 'photo_unavailable' });
        return staged(mode === 'duplicate' ? '1' : image.sha256[0]);
      }, release(actor, used) { assert.deepEqual(actor, binding); released.push(...used.map(image => image.meta.sha256[0])); } },
      fetch: async (url, options) => {
        if (options.method === 'DELETE') { calls.push('delete'); if (mode === 'cleanup-failed') return new Response(null, { status: 500 }); return Response.json(JSON.parse(options.body).prefixes.map(name => ({ name }))); }
        if (!url.includes('/rpc/')) { calls.push('upload'); return new Response(null, { status: ['upload-failed', 'cleanup-failed'].includes(mode) ? 503 : 200 }); }
        const args = JSON.parse(options.body);
        calls.push(url.split('/rpc/')[1] + ':' + args.p_phase + (args.p_upload_id ? ':upload' : ''));
        assert.deepEqual(args.p_params, mode === 'plain' ? { items: [ITEM] } : params);
        // Cửa sổ phát hành connector mới + SQL cũ (chưa có hàm): PostgREST 404 PGRST202.
        if (mode.startsWith('missing')) return Response.json({ code: 'PGRST202', message: 'fixture', details: null, hint: null }, { status: 404 });
        // Lệnh ghi đã gửi mà mất phản hồi: chưa rõ đã ghi chưa.
        if (mode === 'lost') throw new TypeError('fetch failed');
        if (args.p_phase === 'preview') return Response.json(PREVIEW);
        return Response.json(mode === 'rejected' ? { kind: 'rejected', reason: 'state_changed' }
          : mode === 'sql-upload' ? { kind: 'rejected', reason: 'photo_upload_failed' }
            : { kind: 'applied', result: { vouchers: [{ code: 'PC2612001' }], photoCount: 2, uploadId: args.p_upload_id } });
      } });
    const phase = APPLY.includes(mode) ? 'apply' : mode === 'auto' ? 'auto' : 'preview';
    const input = { op: 'run', action: 'expense.create', requestId: id('7'), phase, params: mode === 'plain' ? { items: [ITEM] } : params,
      ...(phase === 'apply' ? { resolved: RESOLVED, basis: 'b'.repeat(32) } : {}) };
    const operation = reads.execute('run', { binding, accessToken, input }, hooks());
    if (mode === 'expired') await assert.rejects(operation, { reason: 'photo_unavailable' });
    else if (['disabled', 'missing', 'missing-apply'].includes(mode)) await assert.rejects(operation, { reason: 'action_disabled' });
    else if (mode === 'duplicate' || mode === 'auto') await assert.rejects(operation, { code: 'invalid_request' });
    else if (mode === 'apply') assert.deepEqual(await operation, { kind: 'applied', result: { vouchers: [{ code: 'PC2612001' }], photoCount: 2 } });
    else if (mode === 'rejected') assert.deepEqual(await operation, { kind: 'rejected', reason: 'state_changed' });
    else if (mode === 'lost') await assert.rejects(operation, error => error.code !== 'action_rejected');
    // Review #611 N4: hỏng tải (trước SQL) / SQL báo tệp sai ⇒ dữ kiện stage=create ⇒ câu "chưa lập phiếu nào".
    else if (mode === 'upload-failed') await assert.rejects(operation, { code: 'action_rejected', reason: 'photo_upload_failed',
      facts: { stage: 'create' }, detail: EXPENSE_CREATE_PHOTO_FAILURE_TEXTS.photo_upload_failed });
    // Review #611 lượt 2 Nit D: hỏng tải rồi dọn tệp cũng hỏng ⇒ photo_cleanup_failed cũng mang stage=create ⇒ câu "chưa lập phiếu nào".
    else if (mode === 'cleanup-failed') await assert.rejects(operation, { code: 'action_rejected', reason: 'photo_cleanup_failed',
      facts: { stage: 'create' }, detail: EXPENSE_CREATE_PHOTO_FAILURE_TEXTS.photo_cleanup_failed });
    else if (mode === 'sql-upload') assert.deepEqual(await operation, { kind: 'rejected', reason: 'photo_upload_failed', facts: { stage: 'create' } });
    else assert.deepEqual(await operation, PREVIEW);
    assert.deepEqual(calls, {
      preview: [`${EXPENSE_CREATE_PHOTOS_RPC}:preview`], apply: ['upload', 'upload', `${EXPENSE_CREATE_PHOTOS_RPC}:apply:upload`],
      rejected: ['upload', 'upload', `${EXPENSE_CREATE_PHOTOS_RPC}:apply:upload`, 'delete'], expired: [], duplicate: [], auto: [], disabled: [],
      plain: [`${EXPENSE_RPC}:preview`], missing: [`${EXPENSE_CREATE_PHOTOS_RPC}:preview`],
      'missing-apply': ['upload', 'upload', `${EXPENSE_CREATE_PHOTOS_RPC}:apply:upload`, 'delete'],
      lost: ['upload', 'upload', `${EXPENSE_CREATE_PHOTOS_RPC}:apply:upload`], 'upload-failed': ['upload', 'delete'],
      'sql-upload': ['upload', 'upload', `${EXPENSE_CREATE_PHOTOS_RPC}:apply:upload`, 'delete'], 'cleanup-failed': ['upload', 'delete'] }[mode], mode);
    // Xem trước giữ ảnh tới hết hạn token (+ 1 phút); lượt ghi không gia hạn.
    const hold = CONFIRM_TTL_MS + 60_000;
    assert.deepEqual(holds, { preview: [hold, hold], apply: [0, 0], rejected: [0, 0], expired: [hold], duplicate: [hold, hold], auto: [],
      disabled: [], plain: [], missing: [hold, hold], 'missing-apply': [0, 0], lost: [0, 0], 'upload-failed': [0, 0], 'sql-upload': [0, 0], 'cleanup-failed': [0, 0] }[mode], mode);
    // Review #611 N3: kết cục xác định của lượt ghi ⇒ nhả ảnh đã dùng; mất phản hồi sau khi gửi ⇒ giữ tới hạn; xem trước không nhả.
    assert.deepEqual(released, ['apply', 'rejected', 'missing-apply', 'upload-failed', 'sql-upload', 'cleanup-failed'].includes(mode) ? ['1', '2'] : [], mode);
  }
});

// Một đường thu chi (25/12/2026): expense.approve là CHI và nhận ảnh tin nhắn qua đúng đường ảnh của expense.create. Khuôn trả lời chép từ
// 20261224204939_hermes_theo_mot_duong.sql.
const PAY_KEY = 'income_expenses.approve_vouchers';
const PAID = { items: [{ code: 'PC2612001', outcome: 'paid', statusText: 'Đã chi từ sổ Sổ thử A' }], cashbook: 'Sổ thử A', totalPosted: 220_000, totalPostedText: '220.000đ' };
const PAY_RESOLVED = { vouchers: [{ voucherId: id('6'), voucherCode: 'PC2612001', plan: 'pay' }], cashbookId: id('3'), cashbookName: 'Sổ thử A' };
const PAY_PREVIEW = { kind: 'preview', preview: { summary: 'CHI 1 phiếu từ sổ Sổ thử A, tổng 220.000đ; kèm 1 ảnh.', cashbook: 'Sổ thử A', photoCount: 1,
  note: 'Kèm 1 ảnh Zalo: ảnh gắn vào từng phiếu làm chứng từ chi; không gắn được ảnh thì không chi.', items: [] }, basis: 'c'.repeat(32), resolved: PAY_RESOLVED, confirm: 'required' };

test('một đường thu chi — chi kèm ảnh: nhiều phiếu chung ảnh được, cần khoá gắn ảnh, hỏi lại trước khi gửi khi ảnh trùng / post=false, không lộ uploadId', async t => {
  const params = { voucherCodes: ['PC2612001', 'PC2612002'], cashbook: 'Sổ thử A', photos: [photo('1'), photo('2')] };
  const respond = request => request.op === 'status' ? { kind: 'status', outcome: 'applied', action: 'expense.approve', result: { ...PAID, photoCount: 2, uploadId: id('9') } }
    : request.phase === 'apply' ? { kind: 'applied', result: { ...PAID, photoCount: 2, uploadId: id('9') }, link: '/income-expense' } : PAY_PREVIEW;
  const env = setup(t, { action: [PAY_KEY, PHOTO_KEY], respond });
  // Hỏi lại trước mọi I/O.
  const same = await env.call({ action: 'expense.approve', params: { ...params, photos: [photo('1'), { ...photo('1'), photoRef: photo('2').photoRef }] } });
  assert.deepEqual([same.outcome, same.reason], ['needs_input', 'invalid_params']); assert.match(same.detail, /^Hai ảnh trong photos có cùng nội dung/);
  const unsure = await env.call({ action: 'expense.approve', params: { ...params, post: false } });
  assert.deepEqual([unsure.outcome, unsure.reason], ['needs_input', 'invalid_params']); assert.match(unsure.detail, /^Có ảnh kèm thì expense\.approve là chi phiếu, không đi cùng post=false; chưa gửi gì\./);
  assert.notEqual(unsure.huongDan, same.huongDan);
  assert.equal(env.requests.length, 0);
  const seven = await env.call({ action: 'expense.approve', params: { ...params, photos: Array.from({ length: EXPENSE_CREATE_MAX_PHOTOS + 1 }, (_, i) => photo(String(i + 1))) } });
  assert.equal(seven.outcome, 'needs_input'); assert.equal(env.requests.length, 0);
  const first = await env.call({ action: 'expense.approve', params });
  assert.deepEqual([first.outcome, first.preview.photoCount], ['confirmation_required', 1]);
  assert.deepEqual(env.requests[0], { op: 'run', action: 'expense.approve', phase: 'preview', requestId: id('1'), params });
  const done = await env.call({ action: 'expense.approve', confirmToken: first.confirmToken });
  assert.deepEqual([done.outcome, done.result], ['applied', { ...PAID, photoCount: 2 }]);
  assert.deepEqual(env.requests[1].params, params, 'ghi đúng ảnh đã xem trước');
  assert.deepEqual((await env.call({ requestId: first.requestId }, 'crm_action_status')).result, { ...PAID, photoCount: 2 });
  // Thiếu khoá gắn ảnh ⇒ nói rõ, không chi mà bỏ ảnh; không kèm ảnh thì khoá đó không cần.
  const noPhotoKey = setup(t, { action: [PAY_KEY], respond });
  await assert.rejects(noPhotoKey.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.approve', params }), { code: 'action_rejected', reason: 'action_disabled' });
  assert.equal(noPhotoKey.requests.length, 0);
  assert.equal((await noPhotoKey.call({ action: 'expense.approve', params: { voucherCodes: ['PC2612001'] } })).outcome, 'confirmation_required');
});

test('một đường thu chi — chi kèm ảnh, hỏng tải / dọn ảnh ⇒ "chưa chi phiếu nào" và chỉ đúng expense.approve', async t => {
  for (const reason of ['photo_upload_failed', 'photo_cleanup_failed']) {
    const env = setup(t, { action: [PAY_KEY, PHOTO_KEY], respond: request => request.phase === 'apply' ? { kind: 'rejected', reason, facts: { stage: 'pay' } } : PAY_PREVIEW });
    const first = await env.call({ action: 'expense.approve', params: { voucherCodes: ['PC2612001'], photos: [photo('1')] } });
    await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.approve', confirmToken: first.confirmToken }), error => {
      assert.deepEqual([error.code, error.reason, error.detail], ['action_rejected', reason, EXPENSE_PAY_PHOTO_FAILURE_TEXTS[reason]]);
      return true;
    });
    const text = EXPENSE_PAY_PHOTO_FAILURE_TEXTS[reason];
    assert.match(text, /chưa chi phiếu nào|^Chưa chi phiếu nào/, reason); assert.match(text, /chưa gắn ảnh nào.*gọi expense\.approve kèm photos/, reason);
    assert.doesNotMatch(text, /lập phiếu|expense\.create/, reason);
    assert.equal(text.split(';').length, 2, 'khuôn Đợt 5: một dấu chấm phẩy'); assert.doesNotMatch(text, /\.(\s|$)/, 'không dấu chấm câu');
  }
  assert.equal(rejectedDetail('photo_upload_failed', undefined, { stage: 'create' }), EXPENSE_CREATE_PHOTO_FAILURE_TEXTS.photo_upload_failed);
});

test('một đường thu chi — adapter: chi kèm ảnh đi RPC ảnh, xem trước không tải, ghi tải rồi một lời gọi SQL; không ảnh ⇒ RPC cũ; máy chủ chưa nhận ⇒ invalid_params để hỏi lại', async () => {
  const hooks = () => ({ signal: AbortSignal.timeout(4000), onDispatch() {}, onRejected() {} });
  const plainParams = { voucherCodes: ['PC2612001'] }, params = { ...plainParams, photos: [photo('1'), photo('2')] };
  const payOnly = createActionCatalog([EXPENSE_APPROVE]);
  for (const mode of ['preview', 'apply', 'plain', 'old', 'off', 'old-create', 'upload-failed']) {
    const calls = [], released = [], holds = [];
    const reads = createActionReads({ ...storageConfig, catalog: mode === 'old-create' ? expenseCatalog() : payOnly, dependencyScope: { track: fn => fn() },
      voucherPhotos: { resolve(_actor, image, options) { holds.push(options?.holdMs ?? 0); return staged(image.sha256[0]); },
        release(_actor, used) { released.push(...used.map(image => image.meta.sha256[0])); } },
      fetch: async (url, options) => {
        if (options.method === 'DELETE') { calls.push('delete'); return Response.json(JSON.parse(options.body).prefixes.map(name => ({ name }))); }
        if (!url.includes('/rpc/')) { calls.push('upload'); return new Response(null, { status: mode === 'upload-failed' ? 503 : 200 }); }
        const args = JSON.parse(options.body);
        calls.push(`${url.split('/rpc/')[1]}:${args.p_action}:${args.p_phase}${args.p_upload_id ? ':upload' : ''}`);
        // SQL bản trước 25/12/2026 chỉ nhận expense.create có đúng một khoản ⇒ RAISE 22023.
        if (mode.startsWith('old')) return Response.json({ code: '22023', message: 'fixture', details: null, hint: null }, { status: 400 });
        if (mode === 'off') return Response.json({ kind: 'rejected', reason: 'invalid_params' });
        return Response.json(args.p_phase === 'preview' ? PAY_PREVIEW : { kind: 'applied', result: { ...PAID, photoCount: 2, uploadId: args.p_upload_id } });
      } });
    const action = mode === 'old-create' ? 'expense.create' : 'expense.approve', apply = ['apply', 'upload-failed'].includes(mode);
    const input = { op: 'run', action, requestId: id('7'), phase: apply ? 'apply' : 'preview',
      params: mode === 'plain' ? plainParams : mode === 'old-create' ? { items: [ITEM], photos: params.photos } : params,
      ...(apply ? { resolved: PAY_RESOLVED, basis: 'c'.repeat(32) } : {}) };
    const operation = reads.execute('run', { binding, accessToken, input }, hooks());
    if (mode === 'old-create') await assert.rejects(operation, { code: 'invalid_request' });
    else if (mode === 'upload-failed') await assert.rejects(operation, { code: 'action_rejected', reason: 'photo_upload_failed', facts: { stage: 'pay' },
      detail: EXPENSE_PAY_PHOTO_FAILURE_TEXTS.photo_upload_failed });
    else assert.deepEqual(await operation, { preview: PAY_PREVIEW, plain: PAY_PREVIEW, apply: { kind: 'applied', result: { ...PAID, photoCount: 2 } },
      old: { kind: 'rejected', reason: 'invalid_params' }, off: { kind: 'rejected', reason: 'invalid_params' } }[mode], mode);
    const photosRpc = `${EXPENSE_CREATE_PHOTOS_RPC}:${action}:`;
    assert.deepEqual(calls, { preview: [`${photosRpc}preview`], apply: ['upload', 'upload', `${photosRpc}apply:upload`], plain: [`${EXPENSE_RPC}:expense.approve:preview`],
      old: [`${photosRpc}preview`], off: [`${photosRpc}preview`], 'old-create': [`${photosRpc}preview`], 'upload-failed': ['upload', 'delete'] }[mode], mode);
    assert.deepEqual(released, apply ? ['1', '2'] : [], mode);
    assert.deepEqual(holds, mode === 'plain' ? [] : Array(2).fill(apply ? 0 : CONFIRM_TTL_MS + 60_000), mode);
  }
});

test('voucher-photo: giữ ảnh của bản xem trước sống tới hết hạn token; không hồi sinh ảnh đã hết hạn', async t => {
  let now = 1;
  const photos = createVoucherPhotos({ clock: () => now });
  const identity = { id: id('a'), userId: id('c'), epoch: 1 };
  const server = createServer((req, res) => photos.receive(req, res, async key => {
    if (key !== TOKEN) throw Object.assign(Error(), { code: 'forbidden' }); return identity;
  }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { photos.close(); server.closeAllConnections(); server.close(); });
  const bytes = Buffer.from('ffd8ffc00011080064006403012200021101031101ffda0008010100003f00123456ffd9', 'hex');
  const send = ref => fetch('http://127.0.0.1:' + server.address().port, { method: 'POST', body: bytes, headers: {
    authorization: 'Bearer ' + TOKEN, 'content-type': 'image/jpeg', 'x-photo-ref': ref } }).then(response => response.json());
  const held = await send('zimg_' + '1'.repeat(32)), lapsed = await send('zimg_' + '2'.repeat(32));
  const hold = CONFIRM_TTL_MS + 60_000;
  now += 60_000;
  photos.resolve(binding, held, { holdMs: hold });
  now += 8 * 60_000; // 9 phút sau khi chuẩn bị: quá TTL 5 phút nhưng còn trong hạn token.
  assert.equal(photos.resolve(binding, held).meta.sha256, held.sha256);
  assert.throws(() => photos.resolve(binding, lapsed, { holdMs: hold }), { reason: 'photo_unavailable' }, 'không hồi sinh');
  now += 3 * 60_000;
  assert.throws(() => photos.resolve(binding, held), { reason: 'photo_unavailable' }, 'hết hạn giữ ⇒ một câu rõ, không ghi');
});

// Review #611 N3 (ca dò của reviewer): chuẩn bị 6 ảnh → xem trước (giữ ảnh) → «ok» → chuẩn bị ảnh cho phiếu kế tiếp. Trước bản sửa: 429 busy tới
// ~11 phút vì trần 6 ảnh / kết nối. Kết cục xác định (đã ghi / bị từ chối) ⇒ nhả ảnh, chuẩn bị ngay được; mất phản hồi ⇒ giữ tới hạn như cũ.
test('review #611 N3: 6 ảnh, ghi xong (hoặc bị từ chối) ⇒ chuẩn bị ảnh tiếp được ngay; mất phản hồi ⇒ vẫn giữ', async () => {
  const JPEG = Buffer.from('ffd8ffc00011080064006403012200021101031101ffda0008010100003f00123456ffd9', 'hex');
  const who = { id: id('a'), epoch: 1, userId: id('c') };
  const stage = async (store, n) => {
    const data = Buffer.from(JPEG); data[data.length - 4] = n;
    const req = Readable.from([data]);
    req.method = 'POST';
    req.headers = { authorization: 'Bearer ' + TOKEN, 'x-photo-ref': 'zimg_' + n.toString(16).padStart(32, '0'), 'content-type': 'image/jpeg',
      'content-length': String(data.length) };
    let status, body;
    const res = { destroyed: false, writableEnded: false, writeHead(code) { status = code; }, end(text) { body = JSON.parse(text); this.writableEnded = true; } };
    await store.receive(req, res, async () => who);
    return { status, body };
  };
  const hooks = () => ({ signal: AbortSignal.timeout(4000), onDispatch() {}, onRejected() {} });
  for (const ending of ['applied', 'replay', 'rejected', 'lost']) {
    let now = 1_000_000;
    const store = createVoucherPhotos({ clock: () => now });
    try {
      const metas = [];
      for (let n = 1; n <= 6; n++) { const staged6 = await stage(store, n); assert.equal(staged6.status, 200); metas.push(staged6.body); }
      assert.equal((await stage(store, 7)).status, 429, 'đủ 6 ảnh / kết nối');
      const reads = createActionReads({ ...storageConfig, catalog: expenseCatalog(), dependencyScope: { track: fn => fn() }, voucherPhotos: store,
        fetch: async (url, options) => {
          if (options.method === 'DELETE') return Response.json(JSON.parse(options.body).prefixes.map(name => ({ name })));
          if (!url.includes('/rpc/')) return new Response(null, { status: 200 });
          const args = JSON.parse(options.body);
          if (args.p_phase === 'preview') return Response.json(PREVIEW);
          if (ending === 'lost') throw new TypeError('fetch failed');
          if (ending === 'rejected') return Response.json({ kind: 'rejected', reason: 'state_changed' });
          // replay: SQL trả kết quả đã chốt của lần tải trước (uploadId cũ) ⇒ connector xoá tệp mới, vẫn là kết cục xác định.
          return Response.json({ kind: 'applied', result: { vouchers: [{ code: 'PC2612001' }], photoCount: 6,
            uploadId: ending === 'replay' ? id('9') : args.p_upload_id } });
        } });
      const params = { items: [ITEM], photos: metas };
      const run = (phase, extra = {}) => reads.execute('run', { binding, accessToken, input: { op: 'run', action: 'expense.create', requestId: id('7'),
        phase, params, ...extra } }, hooks());
      assert.deepEqual(await run('preview'), PREVIEW);
      const used = metas.map(meta => store.resolve(binding, meta));
      const apply = run('apply', { resolved: RESOLVED, basis: 'b'.repeat(32) });
      if (ending === 'lost') await assert.rejects(apply); else await apply;
      now += 60_000;
      assert.equal((await stage(store, 7)).status, ending === 'lost' ? 429 : 200, ending);
      if (ending === 'applied') {
        // Nhả đúng bản ghi đã dùng: ảnh cùng mã chuẩn bị lại sau đó không bị nhả theo.
        assert.equal((await stage(store, 1)).status, 200);
        store.release(binding, used);
        assert.equal(store.resolve(binding, metas[0]).meta.sha256, metas[0].sha256);
      }
    } finally { store.close(); }
  }
});

test('connector gọi đúng hàm migration Đợt 4 khai (phát hành: migration trước connector)', () => {
  const sql = readFileSync(new URL('../../supabase/migrations/20261209145315_hermes_expense_create_photos_v1.sql', import.meta.url), 'utf8');
  assert.equal(EXPENSE_CREATE_PHOTOS_RPC, 'hermes_expense_create_photos_v1');
  assert.ok(sql.includes(`CREATE OR REPLACE FUNCTION public.${EXPENSE_CREATE_PHOTOS_RPC}(p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,`));
  assert.ok(sql.includes(`GRANT EXECUTE ON FUNCTION public.${EXPENSE_CREATE_PHOTOS_RPC}(jsonb,text,text,uuid,jsonb,jsonb,text,uuid) TO authenticated;`));
});
