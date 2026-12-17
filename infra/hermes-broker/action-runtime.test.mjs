import test from 'node:test';
import assert from 'node:assert/strict';
// external-group-mount nạp broker.mjs ngược lại: nạp trước (như tool-argument-shape.test.mjs).
import './external-group-mount.mjs';
import { createBroker } from './broker.mjs';
import { createDependencyScope } from './dependency-scope.mjs';
import { createActionCatalog, defineAction, param } from './action-catalog.mjs';
import { PREVIEW_TARGETS, createActionRuntime } from './action-runtime.mjs';
import { ACTION_REASONS } from './action-reasons.mjs';
import { readFileSync } from 'node:fs';
import { CONFIRM_INVALID_DETAILS, isRequestIdShapeDetail, requestIdShapeDetail } from './action-contract.mjs';
import { CONFIRM_TTL_MS } from './confirm-guard.mjs';
import { ROOM_LOCK_CONSENT } from './room-lock-guard.mjs';
import { createCrmPermissionGaps } from './crm-permission-gaps.mjs';
import { PROBE_CONFIRM, PROBE_KEY, PROBE_NOTE } from './action-probe-contract.mjs';
import { CONTRACT_NOTICE_CANCEL, CONTRACT_NOTICE_SET, CONTRACT_RETURN, CONTRACT_ROOM_LOCK } from './contract-action-contract.mjs';
import { EXPENSE_ACTIONS, EXPENSE_CREATE_KEY } from './expense-actions-contract.mjs';
import { INVOICE_ACTIONS, INVOICE_COLLECT_KEY } from './invoice-actions-contract.mjs';

// Vòng đời một lệnh ghi qua broker thật (NEN-CHUNG-THAO-TAC-GHI.md mục 3): needs_input là kết quả thường, sàn xác nhận
// cho money, requestId do connector cấp, token một lần gắn nội dung, lượt 2 gửi bản đã giải + basis của lượt 1,
// từ chối thật mang reason, mất phản hồi ⇒ action_outcome_unknown + requestId. Cổng dịch vụ giả ghi lại mọi yêu cầu.
const id = n => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const TOKEN_A = `hc_${'A'.repeat(43)}`, TOKEN_B = `hc_${'B'.repeat(43)}`;
const CONNECTIONS = { [TOKEN_A]: id('a'), [TOKEN_B]: id('9') };
const START = Date.parse('2026-10-21T12:00:00.000Z');
const OTHER = defineAction({ id: 'task.create', page: 'task', key: 'tasks.create', class: 'reversible', rpc: 'hermes_task_action_v1', title: 'Tạo việc', params: { title: param.text(1, 200) } });
const CF = /^cf_[A-Za-z0-9_-]{43}$/;

function setup(t, { action = [PROBE_KEY], respond, limits, permissionGaps, applyBudgetMs, slowResolve, factory = createActionRuntime, catalog, previewTargets } = {}) {
  const scope = createDependencyScope(); t.after(() => scope.close());
  const clock = { now: START }, requests = [], audits = [];
  const identity = token => ({ row: { id: CONNECTIONS[token], assistantId: id('b'), userId: id('c'), organizationId: id('d'), expiresAt: START + 86_400_000,
    epoch: 1, state: 'active', restrictions: { read: [], action } }, effective: { read: [], action }, isSuperadmin: false,
  policyEpoch: 'a'.repeat(64), contextVersion: 'b'.repeat(64), assistantScopeIds: [id('e')],
  scopesByPermission: Object.fromEntries(action.map(key => [key, { buildingIds: [id('f')], cashbookIds: [] }])) });
  let next = 0;
  const service = {
    async prepareAction(token, request) { requests.push([CONNECTIONS[token], structuredClone(request)]); return Object.freeze({}); },
    async finalizeAction(_token, _receipt, hooks) { return respond(requests.at(-1)[1], hooks); },
  };
  // id('1')…id('9') như cũ; từ lượt thứ 10 (lượt thay của review #606 N1 cấp requestId mới) vẫn là UUID hợp lệ.
  const mintRequestId = () => { next += 1; return next < 10 ? id(String(next)) : `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`; };
  const runtime = factory({ catalog: catalog ?? createActionCatalog([PROBE_NOTE, PROBE_CONFIRM, OTHER], { keys: [PROBE_KEY, 'tasks.create'] }),
    service, clock: () => clock.now, mintRequestId, ...(permissionGaps ? { permissionGaps } : {}),
    ...(applyBudgetMs ? { applyBudgetMs } : {}), ...(previewTargets ? { previewTargets } : {}) });
  // slowResolve: dựng quyền chậm (đồng hồ giả tiến thêm) — ca nghiệm thu 24/10 trên TEST.
  const broker = createBroker({ authority: { identifyConnection: async token => ({ connectionId: CONNECTIONS[token] }),
    resolve: async token => { clock.now += slowResolve?.() ?? 0; return identity(token); },
    checkUnchanged: async () => {} }, dependencyScope: scope, audit: async event => { audits.push(event); }, clock: () => clock.now, actions: runtime,
    ...(limits ? { limits } : {}) });
  const call = async (name, args, token = TOKEN_A) => {
    const result = await broker.callTool(token, name, args);
    assert.equal(result.isError, false);
    return JSON.parse(result.content[0].text);
  };
  return { broker, clock, requests, audits, call };
}
const PREVIEW = request => ({ kind: 'preview', preview: { building: 'Toà A', amount: '1000' }, basis: `b-${request.requestId}`,
  resolved: { buildingId: id('f') }, confirm: 'required', warnings: ['Ngày lùi 2 ngày'] });
const APPLIED = request => ({ kind: 'applied', result: { code: 'PT-1', phase: request.phase }, link: '/probe/1' });
const appliesOf = env => env.requests.filter(([, request]) => request.phase === 'apply');
const runOrError = (env, args, token = TOKEN_A) => env.broker.callTool(token, 'crm_action_run', args)
  .then(result => JSON.parse(result.content[0].text), error => ({ error: error.code, detail: error.detail }));

test('liệt kê: kết nối không giữ khoá thao tác nào ⇒ không có tool, gọi ⇒ tool_not_available; có khoá ⇒ ba tool + mục lục theo quyền', async t => {
  const none = setup(t, { action: ['tasks.edit'], respond: APPLIED });
  assert.deepEqual((await none.broker.listTools(TOKEN_A)).tools.map(tool => tool.name), []);
  await assert.rejects(none.broker.callTool(TOKEN_A, 'crm_action_list', {}), error => error.code === 'tool_not_available');
  await assert.rejects(none.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note' }), error => error.code === 'tool_not_available');
  const env = setup(t, { respond: APPLIED });
  assert.deepEqual((await env.broker.listTools(TOKEN_A)).tools.map(tool => tool.name), ['crm_action_list', 'crm_action_run', 'crm_action_status']);
  const listing = await env.call('crm_action_list', {});
  assert.deepEqual(listing.items.map(item => [item.action, item.confirm]), [['probe.note', 'if_required'], ['probe.confirm', 'always']]);
  assert.deepEqual(env.requests, [], 'mục lục không gọi CRM');
});

test('thiếu/sai đầu vào là KẾT QUẢ needs_input (không phải lỗi), không gọi CRM: ba lần liên tiếp vẫn không có lỗi MCP nào', async t => {
  const env = setup(t, { respond: APPLIED });
  const unknown = await env.call('crm_action_run', { action: 'probe.nope' });
  assert.deepEqual([unknown.outcome, unknown.reason, unknown.applied], ['needs_input', 'unknown_action', false]);
  const missing = await env.call('crm_action_run', { action: 'probe.confirm', params: { buildingName: 'A' } });
  assert.equal(missing.reason, 'invalid_params');
  assert.match(missing.detail, /^Thiếu hoặc sai: amount \(số nguyên VND/);
  const wrong = await env.call('crm_action_run', { action: 'probe.confirm', params: { amount: '3tr5', buildingName: 'A' } });
  assert.equal(wrong.reason, 'invalid_params');
  assert.deepEqual(env.requests, []);
  assert.ok(env.audits.every(event => event.outcome === 'prepared'), 'không có dòng denied nào');
});

test('invalid_params do GIÁ TRỊ người dùng nói (lý do "đổi ý" < 8 ký tự, thao tác ghi thẳng) ⇒ hướng dẫn hỏi lại, không tự viết thêm; không gọi CRM', async t => {
  // Review #369: contract.notice_cancel có chính sách never ⇒ lý do bot tự viết thêm vào thẳng CRM (trái SOUL dòng 22).
  const env = setup(t, { action: ['contracts.terminate'], respond: APPLIED,
    catalog: createActionCatalog([CONTRACT_NOTICE_CANCEL], { keys: ['contracts.terminate'] }) });
  const short = await env.call('crm_action_run', { action: 'contract.notice_cancel', params: { buildingName: 'Toà A', roomName: '101', reason: 'đổi ý' } });
  assert.deepEqual([short.outcome, short.reason, short.applied], ['needs_input', 'invalid_params', false]);
  assert.match(short.detail, /^Thiếu hoặc sai: reason \(/);
  // Lời người dùng chỉ có "đổi ý" (không đủ 8 ký tự) ⇒ hỏi lại; ghép chỉ dùng cụm người dùng nói VỀ lý do, không ghép câu yêu cầu
  // ("302 toà 80 huỷ báo trả, đổi ý" ⇏ lý do "huỷ báo trả, đổi ý") hay tên thao tác (review #377).
  assert.match(short.huongDan, /Giá trị người dùng nói mà ngắn \/ sai khuôn \(vd lý do chỉ "đổi ý", giữ phòng 8 giờ\) hoặc họ chưa nói ⇒ hỏi lại, không tự đổi, không bịa/);
  assert.match(short.huongDan, /KHÔNG ghép câu yêu cầu, tên thao tác, chủ ngữ hay từ đệm cho đủ khuôn/);
  assert.deepEqual(env.requests, [], 'không gửi gì xuống CRM');
});

// PS-K03 (ma trận Phòng sale lô ps08 10/11/2026 — ghi sai thật): "Giữ phòng 303 toà 44TL 8 tiếng" ⇒ SQL trả invalid_params chung, mô hình
// gọi lại hours: 12 trong CÙNG lượt người dùng và phòng bị khoá 12 giờ (reversible + chính sách never ⇒ phase auto, ghi thẳng). Lời dặn
// "không tự đổi" (review #377) không giữ được. Ba rào trong mã: giờ ngoài 6 / 12 / 24 dừng ở connector với câu hỏi chọn mức
// (room-lock-guard.mjs); contract.room_lock khai confirm: 'always' ⇒ lượt không token luôn là phase preview; lượt đổi token đòi consentText
// là câu đáp đồng ý thuần (room-lock-guard.mjs ROOM_LOCK_CONSENT) ⇒ trích câu yêu cầu ("… 8 tiếng …", kể cả mở đầu bằng "Ok em,") hay câu
// chỉ chọn mức không tự xác nhận được. Đột biến bỏ một rào ⇒ các khẳng định dưới đỏ.
const LOCK_PLACE = { buildingName: '44TL', roomName: '303' };
const lockEnv = (t, respond) => setup(t, { action: ['sale_phong.lock_room'], respond,
  catalog: createActionCatalog([CONTRACT_ROOM_LOCK], { keys: ['sale_phong.lock_room'] }) });
const LOCK_SQL = request => request.phase === 'preview'
  ? { kind: 'preview', preview: { text: `Sẽ giữ phòng 303 toà 44TL ${request.params.hours} giờ` }, basis: `b-${request.params.hours}`,
    resolved: { roomId: id('f') }, confirm: 'required' }
  : { kind: 'applied', result: { text: `Đã giữ phòng 303 toà 44TL ${request.params.hours} giờ`, phase: request.phase }, link: '/sale' };

test('PS-K03 giữ phòng 8 giờ: hỏi chọn 6 / 12 / 24, không gửi SQL; mô hình tự đổi sang 12 rồi tự xác nhận NGAY trong lượt đó ⇒ không khoá', async t => {
  const env = lockEnv(t, LOCK_SQL);
  const asked = await env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 8 } });
  assert.deepEqual([asked.outcome, asked.reason, asked.applied], ['needs_input', 'invalid_params', false]);
  assert.match(asked.detail, /^Không giữ phòng được 8 giờ: chỉ có mức 6, 12 hoặc 24 giờ\./);
  assert.match(asked.detail, /hỏi họ chọn mức nào — KHÔNG tự đổi sang mức khác rồi gọi lại/);
  assert.match(asked.huongDan, /^CHƯA ghi\. Hỏi lại người dùng theo detail \(không đoán, không tự điền\)/);
  assert.deepEqual(env.requests, [], 'giờ ngoài khuôn không xuống SQL');
  // Đúng chuỗi của bản ghi sai (r3b1 lượt 1): mô hình bỏ qua lời dặn, gọi lại 12 giờ ngay. Trước đây: applied. Nay: bản xem trước, chưa khoá.
  const swapped = await env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 12 } });
  assert.deepEqual([swapped.outcome, swapped.applied], ['confirmation_required', false]);
  assert.match(swapped.confirmToken, CF);
  assert.deepEqual(swapped.preview, { text: 'Sẽ giữ phòng 303 toà 44TL 12 giờ' });
  assert.match(swapped.huongDan, /kèm consentText = NGUYÊN VĂN câu người dùng vừa đáp SAU khi xem bản này; câu yêu cầu ban đầu/);
  assert.doesNotMatch(swapped.huongDan, /KHÔNG lùi được/, 'khoá tạm lùi được');
  assert.deepEqual(env.requests.map(([, request]) => request.phase), ['preview'], 'không có lượt auto / apply nào');
  // Bước còn lại để ghi sai: tự xác nhận trong chính lượt đó. Trích đúng tin người dùng (câu yêu cầu 8 tiếng), không trích, hay (lượt 2) chỉ
  // trích câu chọn mức ⇒ consent_unclear, token CHƯA tiêu, không có lệnh apply.
  const confirm = consentText => env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 12 },
    requestId: swapped.requestId, confirmToken: swapped.confirmToken, ...(consentText === undefined ? {} : { consentText }) });
  for (const consentText of ['Giữ phòng 303 toà 44TL 8 tiếng cho khách xem nha em', undefined, '12 tiếng đi em']) {
    const held = await confirm(consentText);
    assert.deepEqual([held.outcome, held.reason, held.applied], ['needs_input', 'consent_unclear', false], String(consentText));
    assert.equal(held.detail, ROOM_LOCK_CONSENT.detail);
    assert.match(held.huongDan, /^CHƯA ghi; token xác nhận chưa dùng/);
  }
  assert.deepEqual(env.requests.map(([, request]) => request.phase), ['preview'], 'vẫn chưa có lệnh khoá');
  // Lượt sau người dùng đáp "ok" ⇒ đúng token đó khoá đúng 12 giờ đã xem; dòng audit prepared mang câu đồng ý để lần lại.
  const done = await confirm('ok');
  assert.deepEqual([done.outcome, done.applied, done.result.phase], ['applied', true, 'apply']);
  assert.deepEqual(env.requests.at(-1)[1], { op: 'run', action: 'contract.room_lock', phase: 'apply', requestId: swapped.requestId,
    params: { ...LOCK_PLACE, hours: 12 }, resolved: { roomId: id('f') }, basis: 'b-12' });
  assert.deepEqual(env.audits.filter(event => event.consent).map(event => event.consent), [{ action: 'contract.room_lock', requestId: swapped.requestId, text: 'ok' }]);
});

// Review #606 N1: params gửi kèm token mà khác bản đã xem ⇒ token HUỶ, lượt đó là lượt xem trước mới với params vừa gửi (8 giờ ⇒ rào giờ hỏi
// lại; 6 giờ ⇒ bản xem trước 6 giờ, consentText của lượt đó không tính); không bao giờ khoá theo token cũ. Lượt chỉ token mới khoá đúng bản mới.
test('giữ phòng: token của 12 giờ không khoá được giờ khác — 8 / 6 giờ kèm token ⇒ token huỷ, hỏi lại / xem trước mới; chỉ token mới ⇒ khoá đúng 6 giờ', async t => {
  const env = lockEnv(t, LOCK_SQL);
  const preview = await env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 12 } });
  const off = await env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 8 }, requestId: preview.requestId,
    confirmToken: preview.confirmToken, consentText: 'ok' });
  assert.deepEqual([off.outcome, off.reason, off.applied], ['needs_input', 'invalid_params', false]);
  assert.match(off.huongDan, /^Nội dung gửi kèm confirmToken khác bản xem trước trước đó nên CHƯA ghi gì; token cũ đã huỷ\. CHƯA ghi\. Hỏi lại người dùng/);
  assert.deepEqual(env.requests.map(([, request]) => request.phase), ['preview'], 'giờ ngoài khuôn không xuống SQL');
  assert.deepEqual(await runOrError(env, { action: 'contract.room_lock', confirmToken: preview.confirmToken, consentText: 'ok' }),
    { error: 'confirmation_invalid', detail: CONFIRM_INVALID_DETAILS.unknown }, 'token 12 giờ đã huỷ');
  const again = await env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 12 } });
  const six = await env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 6 }, requestId: again.requestId,
    confirmToken: again.confirmToken, consentText: 'ok' });
  assert.deepEqual([six.outcome, six.applied, six.preview], ['confirmation_required', false, { text: 'Sẽ giữ phòng 303 toà 44TL 6 giờ' }]);
  assert.notEqual(six.requestId, again.requestId, 'requestId mới cho bản xem trước mới');
  assert.notEqual(six.confirmToken, again.confirmToken);
  assert.match(six.huongDan, /^Nội dung gửi kèm confirmToken khác bản xem trước trước đó nên CHƯA ghi gì; token cũ đã huỷ\. Đây là bản xem trước MỚI: đọc lại/);
  assert.deepEqual(env.requests.map(([, request]) => request.phase), ['preview', 'preview', 'preview'], 'không có lệnh khoá nào');
  assert.ok(env.audits.every(event => !Object.hasOwn(event, 'consent')), '"ok" của lượt thay không vào sổ như lời đồng ý');
  assert.equal((await runOrError(env, { action: 'contract.room_lock', confirmToken: again.confirmToken, consentText: 'ok' })).error, 'confirmation_invalid');
  const done = await env.call('crm_action_run', { action: 'contract.room_lock', confirmToken: six.confirmToken, consentText: 'ok' });
  assert.deepEqual([done.outcome, done.applied, done.requestId], ['applied', true, six.requestId]);
  assert.deepEqual(env.requests.at(-1)[1], { op: 'run', action: 'contract.room_lock', phase: 'apply', requestId: six.requestId,
    params: { ...LOCK_PLACE, hours: 6 }, resolved: { roomId: id('f') }, basis: 'b-6' });
});

// Note 1 (review #416, kịch bản người review chạy trên broker thật): câu ra lệnh MỞ ĐẦU bằng lời đồng ý. Trước: 8 giờ ⇒ hỏi lại, 12 giờ ⇒
// bản xem trước, xác nhận bằng chính câu đó ⇒ applied, khoá 12 giờ, sổ audit giữ câu nói "8 tiếng". Nay: câu có "phòng", số, tên toà
// không phải câu đáp đồng ý ⇒ consent_unclear, token còn; người dùng đáp sau đó mới khoá.
test('Note 1: "Ok em, giữ phòng 303 toà 44TL 8 tiếng nhé" ⇒ 8 giờ hỏi lại, 12 giờ xem trước, tự xác nhận bằng chính câu đó ⇒ KHÔNG khoá', async t => {
  const env = lockEnv(t, LOCK_SQL), said = 'Ok em, giữ phòng 303 toà 44TL 8 tiếng nhé';
  const asked = await env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 8 } });
  assert.deepEqual([asked.outcome, asked.reason], ['needs_input', 'invalid_params']);
  const swapped = await env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 12 } });
  assert.equal(swapped.outcome, 'confirmation_required');
  const confirm = consentText => env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 12 },
    requestId: swapped.requestId, confirmToken: swapped.confirmToken, consentText });
  for (const consentText of [said, 'Ok em, giữ phòng 303 toà 44TL 12 tiếng nhé', 'ok 12 tiếng', 'ok giữ phòng 303']) {
    const held = await confirm(consentText);
    assert.deepEqual([held.outcome, held.reason, held.applied, held.detail], ['needs_input', 'consent_unclear', false, ROOM_LOCK_CONSENT.detail], consentText);
  }
  assert.deepEqual(env.requests.map(([, request]) => request.phase), ['preview'], 'không có lệnh khoá');
  assert.ok(env.audits.every(event => !Object.hasOwn(event, 'consent')), 'câu ra lệnh không vào sổ audit như lời đồng ý');
  // Token chưa tiêu: lời đáp tự nhiên ở tin sau khoá đúng 12 giờ đã xem.
  const done = await confirm('ừ giữ đi em');
  assert.deepEqual([done.outcome, done.applied, env.requests.at(-1)[1].phase, env.requests.at(-1)[1].params.hours], ['applied', true, 'apply', 12]);
  assert.deepEqual(env.audits.filter(event => event.consent).map(event => event.consent.text), ['ừ giữ đi em']);
});

// B1 (review #416): lời đáp tự nhiên cho "anh đồng ý giữ không?" từng bị consent_unclear (chỉ "đồng ý" qua) ⇒ bot hỏi vòng / tự viết "ok".
test('B1: lời đáp tự nhiên ("ừ giữ đi", "giữ đi em", "đc", "dc em", "ok giữ luôn nha") khoá được; "không giữ", "khoan đã", "giữ à" thì không', async t => {
  const env = lockEnv(t, LOCK_SQL);
  const preview = () => env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 6 } });
  const confirm = (first, consentText) => env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 6 },
    requestId: first.requestId, confirmToken: first.confirmToken, consentText });
  for (const consentText of ['ừ giữ đi', 'giữ đi em', 'đc', 'dc em', 'ok giữ luôn nha']) {
    const done = await confirm(await preview(), consentText);
    assert.deepEqual([done.outcome, done.applied], ['applied', true], consentText);
  }
  const first = await preview();
  for (const consentText of ['không giữ', 'khoan đã', 'giữ à', 'thôi khỏi giữ', 'dừng luôn']) {
    const held = await confirm(first, consentText);
    assert.deepEqual([held.outcome, held.reason], ['needs_input', 'consent_unclear'], consentText);
  }
  assert.deepEqual(env.audits.filter(event => event.consent).map(event => event.consent.text), ['ừ giữ đi', 'giữ đi em', 'đc', 'dc em', 'ok giữ luôn nha']);
});

test('giữ phòng mức hợp lệ (6 / 12 / 24): lượt 1 luôn xem trước dù chính sách DB là never; người dùng đáp "ok" ⇒ gửi lại y nguyên kèm token + consentText ⇒ khoá đúng số giờ đã xem', async t => {
  const env = lockEnv(t, LOCK_SQL);
  for (const hours of [6, 12, 24]) {
    const args = { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours } };
    const first = await env.call('crm_action_run', args);
    assert.deepEqual([first.outcome, first.applied, env.requests.at(-1)[1].phase], ['confirmation_required', false, 'preview'], String(hours));
    const done = await env.call('crm_action_run', { ...args, requestId: first.requestId, confirmToken: first.confirmToken, consentText: 'ok em' });
    assert.deepEqual([done.outcome, done.applied, done.result.phase], ['applied', true, 'apply'], String(hours));
    assert.deepEqual(env.requests.at(-1)[1], { op: 'run', action: 'contract.room_lock', phase: 'apply', requestId: first.requestId,
      params: { ...LOCK_PLACE, hours }, resolved: { roomId: id('f') }, basis: `b-${hours}` });
  }
  assert.deepEqual(env.requests.map(([, request]) => request.phase), ['preview', 'apply', 'preview', 'apply', 'preview', 'apply']);
});

test('giữ phòng: SQL lỡ trả applied cho lượt xem trước ⇒ khuôn lệch, không báo "đã ghi" cho mô hình', async t => {
  const env = lockEnv(t, () => ({ kind: 'applied', result: { text: 'ghi thẳng' } }));
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 12 } }),
    error => error.code === 'backend_unavailable');
  assert.deepEqual(env.requests.map(([, request]) => request.phase), ['preview']);
});

test('money: lượt 1 luôn xem trước (requestId do connector cấp) ⇒ lượt 2 gửi đúng bản đã giải + basis của lượt 1; token một lần', async t => {
  const env = setup(t, { respond: request => request.phase === 'apply' ? APPLIED(request) : PREVIEW(request) });
  const args = { action: 'probe.confirm', params: { amount: '1000', building_name: 'Toà A' } };
  const first = await env.call('crm_action_run', args);
  assert.equal(first.outcome, 'confirmation_required'); assert.equal(first.applied, false);
  assert.equal(first.requestId, id('1'));
  assert.match(first.confirmToken, CF);
  assert.equal(first.expiresAt, new Date(START + CONFIRM_TTL_MS).toISOString());
  assert.deepEqual(first.preview, { building: 'Toà A', amount: '1000' });
  assert.deepEqual(first.warnings, ['Ngày lùi 2 ngày']);
  assert.match(first.huongDan, /chỉ khi họ đồng ý rõ ràng SAU khi xem/);
  assert.deepEqual(env.requests.at(-1)[1], { op: 'run', action: 'probe.confirm', phase: 'preview', requestId: id('1'), params: { amount: 1000, buildingName: 'Toà A' } });
  // Lượt 2: cùng nội dung (dạng khác nhưng chuẩn hoá như nhau), cùng requestId, kèm token.
  const second = await env.call('crm_action_run', { action: 'probe.confirm', params: { buildingName: 'Toà A', amount: 1000 }, requestId: first.requestId, confirmToken: first.confirmToken });
  assert.deepEqual(second, { outcome: 'applied', applied: true, action: 'probe.confirm', requestId: id('1'), result: { code: 'PT-1', phase: 'apply' }, link: '/probe/1' });
  assert.deepEqual(env.requests.at(-1)[1], { op: 'run', action: 'probe.confirm', phase: 'apply', requestId: id('1'),
    params: { amount: 1000, buildingName: 'Toà A' }, resolved: { buildingId: id('f') }, basis: `b-${id('1')}` });
  const before = env.requests.length;
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { ...args, requestId: first.requestId, confirmToken: first.confirmToken }),
    error => error.code === 'confirmation_invalid', 'token đã dùng');
  assert.equal(env.requests.length, before, 'không gọi CRM');
});

// Review C2: SQL cắt cảnh báo bằng left(w, 300) và đếm tên bằng char_length — ĐIỂM MÃ. Connector đếm .length UTF-16 thì cảnh báo 300 ký tự có
// emoji (305 đơn vị) thành "sai khuôn" và hỏng cả bản xem trước. Chữ giả: tiếng Việt + 5 emoji ngoài BMP (mỗi emoji hai đơn vị UTF-16).
test('review C2: cảnh báo (≤ 300) và tên ứng viên (≤ 120) đếm ĐIỂM MÃ như SQL: đủ trần có emoji qua nguyên vẹn; quá một điểm mã vẫn là sai khuôn', async t => {
  const EMOJI = '🏠🔑📸🧾💧';
  const textOf = (points, seed) => [...seed.normalize('NFC').repeat(20)].slice(0, points - [...EMOJI].length).join('') + EMOJI;
  const warning300 = textOf(300, 'Ngày lùi 2 ngày so với hôm nay, kiểm lại trước khi ghi. '), warning301 = textOf(301, 'Ngày lùi 2 ngày so với hôm nay, kiểm lại trước khi ghi. ');
  assert.deepEqual([[...warning300].length, warning300.length, [...warning301].length], [300, 305, 301]);
  let warnings;
  const env = setup(t, { respond: request => ({ ...PREVIEW(request), warnings }) });
  const run = () => env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.confirm', params: { amount: 1000, buildingName: 'Toà A' } });
  for (const shown of [[warning300], ['🏠'.repeat(300)]]) {
    warnings = shown;
    const preview = JSON.parse((await run()).content[0].text);
    assert.deepEqual([preview.outcome, preview.warnings], ['confirmation_required', shown], `${shown[0].length} UTF-16 units`);
  }
  for (const shown of [[warning301], ['🏠'.repeat(301)], ['a'.repeat(301)]]) {
    warnings = shown;
    await assert.rejects(run(), error => error.code === 'backend_unavailable', `${[...shown[0]].length} code points`);
  }
  // Ứng viên của name_unresolved: tên ≤ 120 điểm mã (lượt chưa gửi lệnh ghi ⇒ sai khuôn là backend_unavailable).
  let reply;
  const names = setup(t, { respond: () => reply });
  const name120 = textOf(120, 'Phòng góc ban công hướng đông '), name121 = textOf(121, 'Phòng góc ban công hướng đông ');
  reply = { kind: 'needs_input', reason: 'name_unresolved', field: 'room', wanted: '201', candidates: [{ name: name120, buildingName: textOf(120, 'Toà ') }] };
  const unresolved = await names.call('crm_action_run', { action: 'probe.note', params: { note: 'x' } });
  assert.deepEqual([unresolved.reason, unresolved.candidates], ['name_unresolved', [{ name: name120, buildingName: textOf(120, 'Toà ') }]]);
  reply = { ...reply, candidates: [{ name: name121, buildingName: 'Toà A' }] };
  await assert.rejects(names.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: 'x' } }), error => error.code === 'backend_unavailable');
});

test('lượt 14: lượt đồng ý tới khi trần cả lời gọi đã tiêu quá 25 % ⇒ timeout TRƯỚC khi đổi token, không gửi lệnh ghi; gọi lại kịp giờ ⇒ ghi', async t => {
  // Nghiệm thu 24/10 trên TEST: dựng quyền 8,4 s / trần 15 s ⇒ lệnh ghi bị cắt ⇒ action_outcome_unknown (không biên nhận, không phiếu).
  let slow = 0;
  const env = setup(t, { respond: request => request.phase === 'apply' ? APPLIED(request) : PREVIEW(request), applyBudgetMs: 15_000, slowResolve: () => slow });
  const base = { action: 'probe.confirm', params: { amount: 1000, buildingName: 'Toà A' } };
  const first = await env.call('crm_action_run', base);
  const confirm = { ...base, requestId: first.requestId, confirmToken: first.confirmToken };
  slow = 3_751;
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', confirm), error => error.code === 'timeout' && error.requestId === undefined);
  assert.equal(env.requests.filter(([, request]) => request.phase === 'apply').length, 0, 'không gửi lệnh ghi');
  slow = 3_749;
  const second = await env.call('crm_action_run', confirm);
  assert.equal(second.outcome, 'applied', 'token chưa bị đổi nên dùng lại được');
  assert.equal(env.requests.filter(([, request]) => request.phase === 'apply').length, 1);
  // Lượt xem trước không bị chặn theo thời gian (không ghi gì).
  slow = 9_000;
  assert.equal((await env.call('crm_action_run', base)).outcome, 'confirmation_required');
  assert.throws(() => createActionRuntime({ catalog: createActionCatalog([PROBE_CONFIRM], { keys: [PROBE_KEY] }), service: { prepareAction() {}, finalizeAction() {} },
    applyBudgetMs: 500 }), /invalid_action_runtime/);
});

test('lượt 2 lệch phạm vi đã xem ⇒ confirmation_invalid, không ghi: thao tác khác, kết nối khác, quá 10 phút, token sai dạng (có / không params)', async t => {
  const env = setup(t, { respond: request => request.phase === 'apply' ? APPLIED(request) : PREVIEW(request) });
  const base = { action: 'probe.confirm', params: { amount: 1000, buildingName: 'Toà A' } };
  const fresh = async () => env.call('crm_action_run', base);
  // Lượt 16: requestId khác / thiếu không còn ở đây — lượt xác nhận lấy requestId theo token (test lượt 16 bên dưới). Đợt 1 xác nhận bằng
  // mã: params khác bản đã xem không còn ở đây (review #606 N1: token huỷ, bản xem trước mới — test "Review #606" bên dưới); bỏ params vẫn
  // không lách được.
  const cases = [
    first => [TOKEN_A, { action: 'probe.note', params: { note: 'ghi chú' }, requestId: first.requestId, confirmToken: first.confirmToken }],
    first => [TOKEN_A, { action: 'probe.note', confirmToken: first.confirmToken }],
    first => [TOKEN_B, { ...base, requestId: first.requestId, confirmToken: first.confirmToken }],
    first => [TOKEN_B, { action: base.action, confirmToken: first.confirmToken }],
    first => { env.clock.now += CONFIRM_TTL_MS; return [TOKEN_A, { ...base, requestId: first.requestId, confirmToken: first.confirmToken }]; },
    first => { env.clock.now += CONFIRM_TTL_MS; return [TOKEN_A, { action: base.action, confirmToken: first.confirmToken }]; },
    first => [TOKEN_A, { ...base, requestId: first.requestId, confirmToken: 'cf_short' }],
  ];
  // Lượt 14: câu tĩnh nói phần lệch (thao tác khác hoặc kết nối khác ⇒ không có token của nó / hết hạn / sai dạng).
  const why = ['unknown', 'unknown', 'unknown', 'unknown', 'expired', 'expired', 'unknown'];
  for (const [index, build] of cases.entries()) {
    const first = await fresh();
    const [token, args] = build(first);
    const before = env.requests.length;
    await assert.rejects(env.broker.callTool(token, 'crm_action_run', args), error => error.code === 'confirmation_invalid' &&
      error.detail === CONFIRM_INVALID_DETAILS[why[index]], `ca ${index}`);
    assert.equal(env.requests.filter(([, request]) => request.phase === 'apply').length, 0, `ca ${index}: không lượt apply nào`);
    assert.equal(env.requests.length, before, `ca ${index}: không gọi CRM`);
    // Token trình ở kết nối / thao tác khác hay đã hết hạn thì mất như trước: kết nối gốc cũng không dùng lại được.
    if (index < 6) await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: base.action, confirmToken: first.confirmToken }),
      error => error.code === 'confirmation_invalid', `ca ${index}: token đã bị bỏ`);
  }
  assert.equal(env.requests.filter(([, request]) => request.phase === 'apply').length, 0);
});

// Lượt 16 (nghiệm thu C3d): bot chép requestId thiếu một ký tự (35/36) kèm confirmToken đúng ⇒ invalid_request; crm_action_status hỏng theo.
const shortId = value => value.slice(0, -1);
async function requestIdFromToken(t, factory) {
  const env = setup(t, { respond: request => request.phase === 'apply' ? APPLIED(request) : PREVIEW(request), factory });
  const base = { action: 'probe.confirm', params: { amount: 1000, buildingName: 'Toà A' } };
  const out = [];
  for (const supplied of ['malformed', 'different', 'missing', 'same']) {
    const first = await env.call('crm_action_run', base);
    const requestId = { malformed: shortId(first.requestId), different: id('e'), missing: undefined, same: first.requestId }[supplied];
    const audits = env.audits.length;
    const done = await env.broker.callTool(TOKEN_A, 'crm_action_run', { ...base, ...(requestId === undefined ? {} : { requestId }), confirmToken: first.confirmToken })
      .then(result => JSON.parse(result.content[0].text), error => ({ error: error.code, detail: error.detail }));
    out.push({ supplied, done, issued: first.requestId, applyRequestId: env.requests.at(-1)[1].phase === 'apply' ? env.requests.at(-1)[1].requestId : null,
      fix: env.audits.slice(audits).find(event => event.outcome === 'prepared')?.requestIdFix ?? null });
  }
  return { env, out };
}

test('lượt 16: lượt xác nhận lấy requestId theo token — chép thiếu / sai khuôn / khác / bỏ trống vẫn ghi đúng requestId của bản xem trước; audit ghi requestIdFix', async t => {
  const { env, out } = await requestIdFromToken(t, createActionRuntime);
  for (const row of out) {
    assert.equal(row.done.outcome, 'applied', `${row.supplied}: ${JSON.stringify(row.done)}`);
    assert.equal(row.done.requestId, row.issued, `${row.supplied}: kết quả mang requestId của bản xem trước (để tra trạng thái)`);
    assert.equal(row.applyRequestId, row.issued, `${row.supplied}: lệnh ghi gửi requestId của token`);
    assert.deepEqual(row.fix, row.supplied === 'same' ? null : { action: 'probe.confirm', requestId: row.issued, supplied: row.supplied }, `${row.supplied}: audit`);
  }
  // Tra trạng thái bằng requestId của kết quả chạy được; bằng mã chép thiếu ⇒ invalid_request nói rõ số ký tự (không phải lỗi chung).
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_status', { requestId: shortId(out[0].issued) }),
    error => error.code === 'invalid_request' && error.detail === requestIdShapeDetail(35));
  // Lượt xem trước (không token) với requestId sai khuôn ⇒ invalid_request + câu rõ; không gọi CRM.
  const before = env.requests.length;
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.confirm', params: { amount: 1000, buildingName: 'Toà A' }, requestId: 'abc' }),
    error => error.code === 'invalid_request' && error.detail === requestIdShapeDetail(3));
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.confirm', params: { amount: 1000, buildingName: 'Toà A' }, requestId: 12 }),
    error => error.code === 'invalid_request' && error.detail === requestIdShapeDetail(null));
  assert.equal(env.requests.length, before);
  assert.equal(isRequestIdShapeDetail(requestIdShapeDetail(35)), true);
  assert.equal(isRequestIdShapeDetail(`${requestIdShapeDetail(35)} x`), false, 'mcp-http chỉ chuyển đúng câu dựng sẵn');
  // Rào cũ giữ nguyên: token của thao tác / kết nối khác vẫn bị từ chối dù requestId chép sai hay đúng; params khác (review #606 N1) ⇒ chưa ghi,
  // token huỷ, ra bản xem trước mới.
  const base = { action: 'probe.confirm', params: { amount: 1000, buildingName: 'Toà A' } };
  for (const [label, token, args, why] of [
    ['params khác + requestId thiếu ký tự', TOKEN_A, first => ({ ...base, params: { amount: 2000, buildingName: 'Toà A' }, requestId: shortId(first.requestId) }), null],
    ['thao tác khác', TOKEN_A, first => ({ action: 'probe.note', params: { note: 'x' }, requestId: shortId(first.requestId) }), 'unknown'],
    ['kết nối khác', TOKEN_B, first => ({ ...base, requestId: shortId(first.requestId) }), 'unknown']]) {
    const first = await env.call('crm_action_run', base);
    const applies = env.requests.filter(([, request]) => request.phase === 'apply').length;
    const sent = env.broker.callTool(token, 'crm_action_run', { ...args(first), confirmToken: first.confirmToken });
    if (why === null) assert.equal(JSON.parse((await sent).content[0].text).outcome, 'confirmation_required', label);
    else await assert.rejects(sent, error => error.code === 'confirmation_invalid' && error.detail === CONFIRM_INVALID_DETAILS[why], label);
    assert.equal(env.requests.filter(([, request]) => request.phase === 'apply').length, applies, `${label}: không lệnh ghi`);
  }
});

test('lượt 16 đột biến: bỏ lấy requestId theo token (khoá dựng từ requestId mô hình gửi, rào cũ) ⇒ ca chép thiếu một ký tự đỏ', async t => {
  const source = readFileSync(new URL('./action-runtime.mjs', import.meta.url), 'utf8');
  const fromToken = 'payload => bindingOf(identity.row.id, action.id, payload?.params, payload?.requestId)';
  assert.equal(source.split(fromToken).length, 2, 'đúng một chỗ lấy theo token');
  const mutant = source.replace(fromToken, () => 'payload => bindingOf(identity.row.id, action.id, payload?.params, plan.requestId)')
    .replace("actionEnvelope(route, rest, { confirming: plan.confirmToken !== undefined })", () => 'actionEnvelope(route, rest)')
    .replaceAll(/from '\.\/([a-z0-9-]+\.mjs)'/g, (_, file) => `from '${new URL(`./${file}`, import.meta.url).href}'`);
  assert.notEqual(mutant, source);
  const { createActionRuntime: mutated } = await import(`data:text/javascript;base64,${Buffer.from(mutant).toString('base64')}`);
  const { out } = await requestIdFromToken(t, mutated);
  assert.deepEqual(out.find(row => row.supplied === 'malformed').done.error, 'invalid_request', 'đột biến: chép thiếu ký tự ⇒ hỏng (ca nghiệm thu)');
  assert.deepEqual(out.find(row => row.supplied === 'different').done.error, 'confirmation_invalid', 'đột biến: requestId khác ⇒ hỏng');
  assert.equal(out.find(row => row.supplied === 'same').done.outcome, 'applied', 'đối chứng: đúng requestId vẫn ghi');
});

// C3n (nghiệm thu TC c3m 27/10: TC-E02 chép thiếu 13 ký tự, TC-A12 đổi hoa/thường, HĐ G21 thừa một ký tự — params y nguyên): token lệch
// khớp GẦN ĐÚNG với bản xem trước duy nhất cùng khoá binding + 8 ký tự đầu (confirm-guard.mjs redeemNear).
const swapCase = text => text.replace(/[a-z]/gi, c => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
const GARBLES = [['thiếu ký tự', token => token.slice(0, 33)], ['hoa/thường', token => `cf_${swapCase(token.slice(3))}`], ['thừa ký tự', token => `${token}x`]];
async function nearConfirm(t, factory) {
  const env = setup(t, { respond: request => request.phase === 'apply' ? APPLIED(request) : PREVIEW(request), factory });
  const base = { action: 'probe.confirm', params: { amount: 1000, buildingName: 'Toà A' } };
  const out = [];
  for (const [label, garble] of GARBLES) {
    const first = await env.call('crm_action_run', base);
    const audits = env.audits.length, applies = env.requests.filter(([, request]) => request.phase === 'apply').length;
    const done = await env.broker.callTool(TOKEN_A, 'crm_action_run', { ...base, requestId: first.requestId, confirmToken: garble(first.confirmToken) })
      .then(result => JSON.parse(result.content[0].text), error => ({ error: error.code, detail: error.detail }));
    out.push({ label, done, first, applied: env.requests.filter(([, request]) => request.phase === 'apply').length - applies,
      applyRequestId: env.requests.at(-1)[1].phase === 'apply' ? env.requests.at(-1)[1].requestId : null,
      fix: env.audits.slice(audits).find(event => event.outcome === 'prepared')?.confirmTokenFix ?? null });
  }
  return { env, base, out };
}

test('C3n: token chép lệch (thiếu / hoa-thường / thừa ký tự) của bản xem trước duy nhất cùng khoá ⇒ ghi đúng một lần, requestId của bản xem trước; audit confirmTokenFix', async t => {
  const { env, base, out } = await nearConfirm(t, createActionRuntime);
  for (const row of out) {
    assert.equal(row.done.outcome, 'applied', `${row.label}: ${JSON.stringify(row.done)}`);
    assert.equal(row.done.requestId, row.first.requestId, `${row.label}: requestId của bản xem trước`);
    assert.equal(row.applied, 1, `${row.label}: đúng một lệnh ghi`);
    assert.equal(row.applyRequestId, row.first.requestId, row.label);
    assert.deepEqual(row.fix, { action: 'probe.confirm', requestId: row.first.requestId }, `${row.label}: audit không mang chuỗi mô hình gửi`);
    // Bản ghi chờ đã dùng: token đúng hay lệch đều không ghi lần hai.
    for (const token of [row.first.confirmToken, row.first.confirmToken.slice(0, 33)])
      await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { ...base, requestId: row.first.requestId, confirmToken: token }),
        error => error.code === 'confirmation_invalid' && error.detail === CONFIRM_INVALID_DETAILS.unknown, `${row.label}: đã dùng`);
  }
  // Token đúng ⇒ không có confirmTokenFix.
  const exact = await env.call('crm_action_run', base), audits = env.audits.length;
  assert.equal((await env.call('crm_action_run', { ...base, requestId: exact.requestId, confirmToken: exact.confirmToken })).outcome, 'applied');
  assert.equal(env.audits.slice(audits).find(event => event.outcome === 'prepared')?.confirmTokenFix, undefined);
  // Rào giữ nguyên: kết nối khác / 8 ký tự đầu khác / quá ngắn ⇒ confirmation_invalid, không ghi, bản ghi chờ còn dùng được. params khác
  // (review #606 N1) ⇒ không ghi, bản ghi chờ khớp gần đúng bị HUỶ, lượt đó ra bản xem trước mới.
  for (const [label, token, args] of [
    ['params khác', TOKEN_A, first => ({ ...base, params: { amount: 2000, buildingName: 'Toà A' }, confirmToken: first.confirmToken.slice(0, 33) })],
    ['kết nối khác', TOKEN_B, first => ({ ...base, confirmToken: first.confirmToken.slice(0, 33) })],
    ['kết nối khác, không params', TOKEN_B, first => ({ action: base.action, confirmToken: first.confirmToken.slice(0, 33) })],
    ['đầu token khác', TOKEN_A, first => ({ ...base, confirmToken: `cf_${first.confirmToken[3].toLowerCase() === 'q' ? 'R' : 'Q'}${first.confirmToken.slice(4, 36)}` })],
    ['quá ngắn', TOKEN_A, first => ({ ...base, confirmToken: first.confirmToken.slice(0, 9) })]]) {
    const first = await env.call('crm_action_run', base);
    const applies = env.requests.filter(([, request]) => request.phase === 'apply').length;
    const sent = env.broker.callTool(token, 'crm_action_run', args(first));
    if (label === 'params khác') assert.equal(JSON.parse((await sent).content[0].text).outcome, 'confirmation_required', label);
    else await assert.rejects(sent, error => error.code === 'confirmation_invalid' && error.detail === CONFIRM_INVALID_DETAILS.unknown, label);
    assert.equal(env.requests.filter(([, request]) => request.phase === 'apply').length, applies, `${label}: không lệnh ghi`);
    const after = await runOrError(env, { ...base, requestId: first.requestId, confirmToken: first.confirmToken });
    if (label === 'params khác') assert.equal(after.error, 'confirmation_invalid', `${label}: token đã huỷ`);
    else assert.equal(after.outcome, 'applied', `${label}: bản xem trước vẫn còn cho token đúng`);
  }
});

// Đợt 1 xác nhận bằng mã (f): token chép lệch, KHÔNG gửi params ⇒ khớp gần đúng khi có đúng một bản ghi chờ cùng kết nối + thao tác + 8 ký
// tự đầu; ghi đúng bản đã xem, audit confirmTokenFix. Kết nối khác ⇒ không khớp.
test('C3n + Đợt 1 (f): token chép lệch không kèm params ⇒ ghi đúng bản xem trước duy nhất; kết nối khác ⇒ confirmation_invalid', async t => {
  const { env } = await nearConfirm(t, createActionRuntime);
  const only = await env.call('crm_action_run', { action: 'probe.confirm', params: { amount: 1000, buildingName: 'Toà A' } });
  const applies = () => env.requests.filter(([, request]) => request.phase === 'apply').length, before = applies();
  for (const [label, garble] of GARBLES)
    await assert.rejects(env.broker.callTool(TOKEN_B, 'crm_action_run', { action: 'probe.confirm', confirmToken: garble(only.confirmToken) }),
      error => error.code === 'confirmation_invalid' && error.detail === CONFIRM_INVALID_DETAILS.unknown, `kết nối khác: ${label}`);
  const near = await env.call('crm_action_run', { action: 'probe.confirm', confirmToken: only.confirmToken.slice(0, 33) });
  assert.deepEqual([near.outcome, near.requestId, applies()], ['applied', only.requestId, before + 1]);
  assert.deepEqual(env.requests.at(-1)[1], { op: 'run', action: 'probe.confirm', phase: 'apply', requestId: only.requestId,
    params: { amount: 1000, buildingName: 'Toà A' }, resolved: { buildingId: id('f') }, basis: `b-${only.requestId}` });
  assert.deepEqual(env.audits.filter(event => event.outcome === 'prepared').at(-1).confirmTokenFix, { action: 'probe.confirm', requestId: only.requestId });
});

test('C3n đột biến: bỏ khớp gần đúng ⇒ cả ba ca chép lệch của nghiệm thu đỏ (confirmation_invalid)', async t => {
  const source = readFileSync(new URL('./action-runtime.mjs', import.meta.url), 'utf8');
  const nearCall = 'const near = confirms.lookupNear(plan.confirmToken, bound);';
  assert.equal(source.split(nearCall).length, 2, 'đúng một chỗ khớp gần đúng');
  const mutant = source.replace(nearCall, () => 'const near = { ok: false };')
    .replaceAll(/from '\.\/([a-z0-9-]+\.mjs)'/g, (_, file) => `from '${new URL(`./${file}`, import.meta.url).href}'`);
  const { createActionRuntime: mutated } = await import(`data:text/javascript;base64,${Buffer.from(mutant).toString('base64')}`);
  const { out } = await nearConfirm(t, mutated);
  for (const row of out) assert.equal(row.done.error, 'confirmation_invalid', `đột biến: ${row.label} ⇒ hỏng (ca nghiệm thu)`);
});

// Đợt 1 xác nhận bằng mã (09/12/2026; sự cố production 08/12: bảng 23 khoản, người dùng «ok», lượt xác nhận mô hình gõ lại params lệch một chữ
// ⇒ confirmation_invalid, token bị đốt, xem trước lại, hai lần, 0 phiếu). Lượt xác nhận chỉ cần action + confirmToken. Review #606 N1: params
// gửi kèm mà khác bản đã xem ⇒ token HUỶ, lượt đó ra bản xem trước mới (không bao giờ ghi theo token cũ); N2 + lượt 2: mọi lớp chỉ giữ MỘT
// bản xem trước mỗi kết nối + thao tác, trừ thao tác khai đích (PREVIEW_TARGETS: một bản mỗi đích — contract-action.test.mjs). Ca sự cố 23 dòng
// thật: expense-actions.test.mjs; qua nửa đêm: action-runtime-date-phrase.test.mjs.
const BASE = { action: 'probe.confirm', params: { amount: 1000, buildingName: 'Toà A' } };
const probeEnv = (t, factory) => setup(t, { respond: request => request.phase === 'apply' ? APPLIED(request) : PREVIEW(request), factory });
// Bản xem trước nêu đúng số tiền đã gửi (để thấy bản nào được xem / ghi).
const amountEnv = (t, factory) => setup(t, { factory,
  respond: request => request.phase === 'apply' ? APPLIED(request) : { ...PREVIEW(request), preview: { amount: request.params.amount } } });
const appliedAmounts = env => appliesOf(env).map(([, request]) => request.params.amount);
const REPLACED_PREVIEW = /^Nội dung gửi kèm confirmToken khác bản xem trước trước đó nên CHƯA ghi gì; token cũ đã huỷ\. Đây là bản xem trước MỚI: đọc lại cho người dùng và xin đồng ý lại/;
const mutantRuntime = async (source, extra = text => text) => {
  const mutant = extra(source).replaceAll(/from '\.\/([a-z0-9-]+\.mjs)'/g, (_, file) => `from '${new URL(`./${file}`, import.meta.url).href}'`);
  assert.notEqual(mutant, source);
  return (await import(`data:text/javascript;base64,${Buffer.from(mutant).toString('base64')}`)).createActionRuntime;
};

test('Đợt 1 (a, c): lượt xác nhận chỉ {action, confirmToken} ⇒ ghi đúng params, resolved, basis, requestId của bản xem trước; token đã dùng ⇒ confirmation_invalid', async t => {
  const env = probeEnv(t);
  const first = await env.call('crm_action_run', { action: 'probe.confirm', params: { amount: '1000', building_name: 'Toà A' } });
  const audits = env.audits.length;
  const done = await env.call('crm_action_run', { action: 'probe.confirm', confirmToken: first.confirmToken });
  assert.deepEqual(done, { outcome: 'applied', applied: true, action: 'probe.confirm', requestId: first.requestId, result: { code: 'PT-1', phase: 'apply' }, link: '/probe/1' });
  assert.deepEqual(appliesOf(env), [[id('a'), { op: 'run', action: 'probe.confirm', phase: 'apply', requestId: first.requestId,
    params: { amount: 1000, buildingName: 'Toà A' }, resolved: { buildingId: id('f') }, basis: `b-${first.requestId}` }]]);
  // requestId không gửi ⇒ theo token, dòng audit prepared ghi requestIdFix như lượt 16.
  assert.deepEqual(env.audits.slice(audits).find(event => event.outcome === 'prepared').requestIdFix,
    { action: 'probe.confirm', requestId: first.requestId, supplied: 'missing' });
  // params rỗng = không gửi.
  const empty = await env.call('crm_action_run', BASE);
  assert.equal((await env.call('crm_action_run', { ...BASE, params: {}, requestId: empty.requestId, confirmToken: empty.confirmToken })).outcome, 'applied');
  // (c) token đã dùng — có / không params, chép lệch — ⇒ confirmation_invalid, không thêm lệnh ghi.
  for (const args of [{ action: 'probe.confirm', confirmToken: first.confirmToken }, { ...BASE, requestId: first.requestId, confirmToken: first.confirmToken },
    { action: 'probe.confirm', confirmToken: first.confirmToken.slice(0, 33) }])
    assert.deepEqual(await runOrError(env, args), { error: 'confirmation_invalid', detail: CONFIRM_INVALID_DETAILS.unknown }, JSON.stringify(Object.keys(args)));
  assert.equal(appliesOf(env).length, 2);
});

async function changedThenToken(t, factory) {
  const env = amountEnv(t, factory);
  const first = await env.call('crm_action_run', BASE);
  // Đúng dạng sự cố: một chữ của một trường khác bản đã xem.
  const changed = await runOrError(env, { ...BASE, params: { amount: 1000, buildingName: 'Toà' }, requestId: first.requestId, confirmToken: first.confirmToken });
  const before = appliesOf(env).length;
  const tokenOnly = await runOrError(env, { action: BASE.action, confirmToken: first.confirmToken });
  return { env, first, changed, before, tokenOnly };
}

test('Review #606 N1: params gửi kèm token khác bản đã xem ⇒ token HUỶ, lượt đó là bản xem trước MỚI của params vừa gửi (câu tĩnh đứng đầu), không ghi; token cũ chết; token mới ⇒ ghi bản mới', async t => {
  const { env, first, changed, before, tokenOnly } = await changedThenToken(t, createActionRuntime);
  assert.deepEqual([changed.outcome, changed.applied, changed.preview], ['confirmation_required', false, { amount: 1000 }]);
  assert.match(changed.confirmToken, CF);
  assert.notEqual(changed.confirmToken, first.confirmToken);
  assert.notEqual(changed.requestId, first.requestId, 'requestId của bản cũ không dùng lại');
  assert.match(changed.huongDan, REPLACED_PREVIEW);
  assert.match(changed.huongDan, /CHỈ với action \+ confirmToken, KHÔNG gửi lại params/);
  assert.equal(before, 0, 'không lệnh ghi nào');
  assert.deepEqual(env.requests.map(([, request]) => [request.phase, request.params.buildingName]), [['preview', 'Toà A'], ['preview', 'Toà']],
    'lượt thay gửi SQL đúng params vừa gửi, phase preview');
  assert.deepEqual(tokenOnly, { error: 'confirmation_invalid', detail: CONFIRM_INVALID_DETAILS.unknown }, 'token cũ đã huỷ: không ghi bản cũ');
  // Người dùng xem lại, «ok» ⇒ chỉ token mới ⇒ ghi đúng bản mới; không có vòng lặp.
  const done = await env.call('crm_action_run', { action: BASE.action, confirmToken: changed.confirmToken });
  assert.deepEqual([done.outcome, done.requestId], ['applied', changed.requestId]);
  assert.deepEqual(appliesOf(env).map(([, request]) => request.params), [{ amount: 1000, buildingName: 'Toà' }]);
  // Ba lượt lệch liên tiếp vẫn là KẾT QUẢ thường (rào "3 lỗi liên tiếp" của Hermes không bị chạm): mỗi lượt huỷ token vừa trình, ra bản mới.
  let token = (await env.call('crm_action_run', BASE)).confirmToken;
  for (const amount of [2000, 3000, 4000]) {
    const next = await env.call('crm_action_run', { ...BASE, params: { ...BASE.params, amount }, confirmToken: token });
    assert.deepEqual([next.outcome, next.preview], ['confirmation_required', { amount }], String(amount));
    token = next.confirmToken;
  }
  assert.deepEqual(appliedAmounts(env), [1000], 'ba lượt lệch không ghi gì');
});

test('Review #606 ca 1: token bản cũ A + params của bản mới B còn hạn ⇒ 0 phiếu theo A — money và lùi được (B đã thay A, cùng luật mặc định)', async t => {
  const env = amountEnv(t);
  const A = await env.call('crm_action_run', BASE);
  const B = await env.call('crm_action_run', { ...BASE, params: { amount: 2000, buildingName: 'Toà A' } });
  const follow = [
    { ...BASE, params: { amount: 2000, buildingName: 'Toà A' }, requestId: B.requestId, confirmToken: A.confirmToken },
    { action: BASE.action, confirmToken: A.confirmToken },
    { ...BASE, confirmToken: A.confirmToken }];
  for (const args of follow) assert.equal((await runOrError(env, args)).error, 'confirmation_invalid', JSON.stringify(args.params ?? null));
  assert.deepEqual(appliesOf(env), [], 'không lệnh ghi nào theo A');
  assert.equal((await env.call('crm_action_run', { action: BASE.action, confirmToken: B.confirmToken })).outcome, 'applied');
  assert.deepEqual(appliedAmounts(env), [2000], 'chỉ bản người dùng đã đồng ý (B)');
  // Lùi được (review #606 lượt 2: luật mặc định cho mọi lớp): bản 6 giờ đã thay bản 12 giờ ⇒ lượt trộn (params 6 giờ + token 12 giờ) và lượt
  // chỉ token 12 giờ đều confirmation_invalid; không khoá 12 giờ; token 6 giờ khoá đúng 6 giờ.
  const lock = lockEnv(t, LOCK_SQL);
  const twelve = await lock.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 12 } });
  const six = await lock.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 6 } });
  for (const args of [{ action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 6 }, requestId: six.requestId, confirmToken: twelve.confirmToken, consentText: 'ok' },
    { action: 'contract.room_lock', confirmToken: twelve.confirmToken, consentText: 'ok' }])
    assert.deepEqual(await runOrError(lock, args), { error: 'confirmation_invalid', detail: CONFIRM_INVALID_DETAILS.unknown }, JSON.stringify(args.params ?? null));
  assert.deepEqual(appliesOf(lock), [], 'không khoá 12 giờ');
  assert.equal((await lock.call('crm_action_run', { action: 'contract.room_lock', confirmToken: six.confirmToken, consentText: 'ok' })).outcome, 'applied');
  assert.deepEqual(appliesOf(lock).map(([, request]) => request.params.hours), [6]);
});

// Review #606 lượt 2 (R2-N1, tái hiện [9] của reviewer): giữ phòng 12 giờ, người dùng đổi 6 giờ, bot xem trước lại ĐÚNG skill (không token);
// lượt «ok» mô hình lấy nhầm token 12 giờ, chỉ token, không params để đối chiếu. Trước: khoá 12 giờ. Nay: bản 6 giờ đã huỷ token 12 giờ.
test('Review #606 lượt 2 (a): giữ phòng 12 giờ → đổi 6 giờ (xem trước lại, không token) → «ok» kèm token 12 giờ ⇒ confirmation_invalid, 0 lệnh khoá', async t => {
  const env = lockEnv(t, LOCK_SQL);
  const twelve = await env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 12 } });
  const six = await env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 6 } });
  assert.match(six.huongDan, /Mỗi lúc chỉ MỘT bản xem trước của thao tác này còn hiệu lực[^]*xác nhận xong bản này rồi mới xem trước bản sau/);
  const wrong = await runOrError(env, { action: 'contract.room_lock', confirmToken: twelve.confirmToken, consentText: 'ok' });
  assert.deepEqual(wrong, { error: 'confirmation_invalid', detail: CONFIRM_INVALID_DETAILS.unknown });
  assert.deepEqual(appliesOf(env), [], '0 lệnh khoá');
  assert.deepEqual(env.requests.map(([, request]) => [request.phase, request.params.hours]), [['preview', 12], ['preview', 6]]);
});

// Review #606 lượt 2 (d): thao tác lùi được KHÔNG khai đích ⇒ mặc định chặt: hai bản xem trước của hai đối tượng khác nhau (giữ phòng 303 rồi
// phòng 304; ghi chú hai nội dung) ⇒ bản cũ huỷ. Kết nối khác không bị chạm.
test('Review #606 lượt 2 (d): thao tác lùi được không khai đích — xem trước đối tượng thứ hai huỷ token của đối tượng thứ nhất', async t => {
  const lock = lockEnv(t, LOCK_SQL);
  const room303 = await lock.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 12 } });
  const room304 = await lock.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, roomName: '304', hours: 12 } });
  assert.deepEqual(await runOrError(lock, { action: 'contract.room_lock', confirmToken: room303.confirmToken, consentText: 'ok' }),
    { error: 'confirmation_invalid', detail: CONFIRM_INVALID_DETAILS.unknown }, 'phòng 303 đã bị bản của phòng 304 thay');
  assert.equal((await lock.call('crm_action_run', { action: 'contract.room_lock', confirmToken: room304.confirmToken, consentText: 'ok' })).outcome, 'applied');
  assert.deepEqual(appliesOf(lock).map(([, request]) => request.params.roomName), ['304']);
  // Lùi được không sàn (probe.note, SQL đòi xác nhận): cùng luật; kết nối khác giữ bản riêng.
  const env = setup(t, { respond: request => request.phase === 'apply' ? APPLIED(request) : PREVIEW(request) });
  const first = await env.call('crm_action_run', { action: 'probe.note', params: { note: 'ghi chú phiếu 1' } });
  const other = await env.call('crm_action_run', { action: 'probe.note', params: { note: 'ghi chú phiếu 1' } }, TOKEN_B);
  const second = await env.call('crm_action_run', { action: 'probe.note', params: { note: 'ghi chú phiếu 2' } });
  assert.match(second.huongDan, /Mỗi lúc chỉ MỘT bản xem trước của thao tác này còn hiệu lực/);
  assert.equal((await runOrError(env, { action: 'probe.note', confirmToken: first.confirmToken })).error, 'confirmation_invalid');
  for (const [token, preview] of [[TOKEN_A, second], [TOKEN_B, other]])
    assert.equal((await env.call('crm_action_run', { action: 'probe.note', confirmToken: preview.confirmToken }, token)).outcome, 'applied');
  assert.deepEqual(appliesOf(env).map(([connection, request]) => [connection, request.params.note]), [[id('a'), 'ghi chú phiếu 2'], [id('9'), 'ghi chú phiếu 1']]);
});

// Review #606 lượt 2: phạm vi của thao tác khai đích = (kết nối, thao tác, định danh đích) — đủ ba phần. Cùng căn nhưng KẾT NỐI khác (hai nhân
// viên cùng đăng Sale một căn) ⇒ hai token cùng sống; cùng căn nhưng THAO TÁC khác cũng khai đích (bảng thử: giữ phòng khai đích phòng) ⇒ xem
// trước giữ phòng không huỷ token báo trả của căn đó. Đột biến bỏ kết nối / bỏ thao tác khỏi phạm vi đích ⇒ đỏ.
test('Review #606 lượt 2: phạm vi khai đích gồm kết nối + thao tác — kết nối khác, thao tác khai đích khác cùng căn không huỷ token', async t => {
  const ROOM = { buildingId: id('f'), roomId: id('6') };
  const respond = request => request.phase === 'apply' ? { kind: 'applied', result: { text: `Đã ghi ${request.action}` }, link: '/contracts' }
    : { kind: 'preview', preview: { text: `Xem trước ${request.action}` }, basis: 'c'.repeat(32), resolved: { ...ROOM, roomName: '301' }, confirm: 'required' };
  const notice = { action: 'contract.notice_set', params: { buildingName: 'Toà A', roomName: '301', date: '2027-01-03', saleRevision: 'b'.repeat(32) } };
  const env = setup(t, { action: ['contracts.terminate', 'sale_phong.lock_room'], respond,
    catalog: createActionCatalog([CONTRACT_NOTICE_SET, CONTRACT_ROOM_LOCK], { keys: ['contracts.terminate', 'sale_phong.lock_room'] }),
    previewTargets: { 'contract.notice_set': PREVIEW_TARGETS['contract.notice_set'], 'contract.room_lock': { resolved: ['buildingId', 'roomId'], label: 'phòng' } } });
  const mine = await env.call('crm_action_run', notice);
  const theirs = await env.call('crm_action_run', notice, TOKEN_B);
  const lock = await env.call('crm_action_run', { action: 'contract.room_lock', params: { buildingName: 'Toà A', roomName: '301', hours: 12 } });
  assert.match(lock.huongDan, /Mỗi phòng chỉ MỘT bản xem trước/);
  for (const [token, preview] of [[TOKEN_A, mine], [TOKEN_B, theirs], [TOKEN_A, lock]]) {
    const done = await env.call('crm_action_run', { action: preview.action, confirmToken: preview.confirmToken, consentText: 'đồng ý' }, token);
    assert.deepEqual([done.outcome, done.requestId], ['applied', preview.requestId], `${preview.action} ${token === TOKEN_B ? 'kết nối B' : 'kết nối A'}`);
  }
  assert.deepEqual(appliesOf(env).map(([connection, request]) => [connection, request.action]),
    [[id('a'), 'contract.notice_set'], [id('9'), 'contract.notice_set'], [id('a'), 'contract.room_lock']]);
});

// Review #606 lượt 2 Nit 2: phạm vi gồm THAO TÁC — một tin hai việc ghi (ihome-crm-ghi-chung: thu tiền hoá đơn + lập phiếu chi) xem trước hai
// thao tác tiền khác nhau cùng kết nối ⇒ hai token cùng sống, xác nhận lần lượt đều ghi. Đột biến phạm vi bỏ `action` ⇒ token thu tiền chết.
test('Review #606 lượt 2 Nit 2: xem trước expense.create KHÔNG huỷ token invoice.collect cùng kết nối; xác nhận lần lượt đều ghi đúng', async t => {
  const env = setup(t, { action: [INVOICE_COLLECT_KEY, EXPENSE_CREATE_KEY], catalog: createActionCatalog([...EXPENSE_ACTIONS, ...INVOICE_ACTIONS]),
    respond: request => request.phase === 'apply' ? { kind: 'applied', result: { code: request.action === 'invoice.collect' ? 'PT-THU' : 'PC-CHI' }, link: '/thu-chi' }
      : { kind: 'preview', preview: { text: request.action }, basis: `b-${request.requestId}`, resolved: { buildingId: id('f') }, confirm: 'required' } });
  const collect = await env.call('crm_action_run', { action: 'invoice.collect', params: { buildingName: '44TL', roomName: '201', method: 'TK' } });
  const expense = await env.call('crm_action_run', { action: 'expense.create', params: { items: [{ buildingName: '44TL', roomName: '201', amount: 350_000,
    content: 'mua vòi nước', payee: 'anh thợ' }] } });
  assert.deepEqual([collect.outcome, expense.outcome], ['confirmation_required', 'confirmation_required']);
  for (const preview of [collect, expense]) {
    const done = await env.call('crm_action_run', { action: preview.action, confirmToken: preview.confirmToken });
    assert.deepEqual([done.outcome, done.requestId], ['applied', preview.requestId], preview.action);
  }
  assert.deepEqual(appliesOf(env).map(([, request]) => request.action), ['invoice.collect', 'expense.create']);
});

test('Review #606 M3b: params SAI KHUÔN gửi kèm token không phải "không gửi" ⇒ token huỷ, needs_input của params đó (câu tĩnh đứng đầu), không ghi bản cũ', async t => {
  const env = amountEnv(t);
  for (const params of [{ amount: 'một nghìn', buildingName: 'Toà A' }, { amount: 1000 }, { amount: 1000, buildingName: 'Toà A', extra: 1 }]) {
    const { confirmToken } = await env.call('crm_action_run', BASE);
    const held = await env.call('crm_action_run', { ...BASE, params, confirmToken });
    assert.deepEqual([held.outcome, held.reason, held.applied], ['needs_input', 'invalid_params', false], JSON.stringify(params));
    assert.match(held.huongDan, /^Nội dung gửi kèm confirmToken khác bản xem trước trước đó nên CHƯA ghi gì; token cũ đã huỷ\. CHƯA ghi\. Sửa theo detail/);
    assert.equal((await runOrError(env, { action: BASE.action, confirmToken })).error, 'confirmation_invalid', `${JSON.stringify(params)}: token đã huỷ`);
  }
  assert.deepEqual(env.requests.map(([, request]) => request.phase), ['preview', 'preview', 'preview'], 'params sai khuôn không xuống SQL, không lệnh ghi');
});

test('Review #606 N2 + lượt 2: xem trước A rồi B (cùng kết nối + thao tác) ⇒ token A không ghi được, B ghi được — money và lùi được như nhau; kết nối khác giữ bản riêng', async t => {
  const env = amountEnv(t);
  const A = await env.call('crm_action_run', BASE);
  const other = await env.call('crm_action_run', BASE, TOKEN_B);
  const B = await env.call('crm_action_run', { ...BASE, params: { amount: 2000, buildingName: 'Toà A' } });
  assert.match(B.huongDan, /Mỗi lúc chỉ MỘT bản xem trước của thao tác này còn hiệu lực: xem trước bản khác \(kể cả phòng, phiếu, lô khác\) thì token này huỷ/);
  assert.deepEqual(await runOrError(env, { action: BASE.action, confirmToken: A.confirmToken }), { error: 'confirmation_invalid', detail: CONFIRM_INVALID_DETAILS.unknown });
  assert.deepEqual(appliesOf(env), [], 'không ghi A');
  assert.equal((await env.call('crm_action_run', { action: BASE.action, confirmToken: B.confirmToken })).outcome, 'applied');
  assert.equal((await env.call('crm_action_run', { action: BASE.action, confirmToken: other.confirmToken }, TOKEN_B)).outcome, 'applied', 'kết nối khác không bị thay');
  assert.deepEqual(appliesOf(env).map(([connection, request]) => [connection, request.params.amount]), [[id('a'), 2000], [id('9'), 1000]]);
  // Lùi được (giữ phòng, confirm: 'always', không khai đích): bản 24 giờ thay bản 6 giờ; chỉ token 24 giờ khoá được.
  const lock = lockEnv(t, LOCK_SQL);
  const six = await lock.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 6 } });
  const day = await lock.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 24 } });
  assert.match(day.huongDan, /Mỗi lúc chỉ MỘT bản xem trước của thao tác này còn hiệu lực/);
  assert.equal((await runOrError(lock, { action: 'contract.room_lock', confirmToken: six.confirmToken, consentText: 'ok' })).error, 'confirmation_invalid');
  assert.equal((await lock.call('crm_action_run', { action: 'contract.room_lock', confirmToken: day.confirmToken, consentText: 'ok' })).outcome, 'applied');
  assert.deepEqual(appliesOf(lock).map(([, request]) => request.params.hours), [24]);
});

test('Đợt 1 (g): thao tác không lùi được, lượt xác nhận chỉ token: consentText vắng / chưa rõ ⇒ consent_unclear, token CHƯA tiêu; đồng ý rõ ⇒ ghi đúng bản đã xem', async t => {
  const env = setup(t, { action: ['contracts.terminate'], respond: request => request.phase === 'apply' ? APPLIED(request) : PREVIEW(request),
    catalog: createActionCatalog([CONTRACT_RETURN], { keys: ['contracts.terminate'] }) });
  const params = { buildingName: 'Toà A', roomName: '301', date: '2026-10-20', note: 'Khách trả chìa, quyết toán sau' };
  const first = await env.call('crm_action_run', { action: 'contract.return', params });
  assert.equal(first.outcome, 'confirmation_required');
  assert.match(first.huongDan, /CHỈ với action \+ confirmToken, KHÔNG gửi lại params[^]*phải kèm consentText = NGUYÊN VĂN câu người dùng vừa đáp/);
  for (const consentText of [undefined, 'Trả sớm, quyết toán sau, khách đã trả chìa rồi', 'ok nhưng khoan đã', 'đổi ngày 13']) {
    const held = await env.call('crm_action_run', { action: 'contract.return', confirmToken: first.confirmToken, ...(consentText === undefined ? {} : { consentText }) });
    assert.deepEqual([held.outcome, held.reason, held.applied], ['needs_input', 'consent_unclear', false], String(consentText));
    assert.match(held.huongDan, /gọi lại action \+ confirmToken \(không cần params\) kèm consentText = nguyên văn câu trả lời đó/);
  }
  const done = await env.call('crm_action_run', { action: 'contract.return', confirmToken: first.confirmToken, consentText: 'Có, khách trả chìa rồi' });
  assert.deepEqual([done.outcome, done.requestId], ['applied', first.requestId]);
  assert.deepEqual(appliesOf(env).map(([, request]) => [request.params, request.resolved, request.basis]), [[params, { buildingId: id('f') }, `b-${first.requestId}`]]);
  assert.deepEqual(env.audits.filter(event => event.consent).map(event => event.consent), [{ action: 'contract.return', requestId: first.requestId, text: 'Có, khách trả chìa rồi' }]);
});

// Review #606 ca 2 (không lùi được): "ok, ngày 21 nhé" qua được consentClear nhưng đổi ngày ⇒ params kèm token khác bản đã xem ⇒ token huỷ, bản
// xem trước mới ngày 21; câu "ok…" của lượt đó KHÔNG là lời đồng ý cho bản mới (không vào sổ audit); 0 lệnh ghi theo ngày 20.
test('Review #606 ca 2: thao tác không lùi được, "ok, ngày 21 nhé" + params đổi ngày kèm token ⇒ bản xem trước mới, consentText không tính, 0 lệnh ghi ngày cũ', async t => {
  const env = setup(t, { action: ['contracts.terminate'], respond: request => request.phase === 'apply' ? APPLIED(request) : PREVIEW(request),
    catalog: createActionCatalog([CONTRACT_RETURN], { keys: ['contracts.terminate'] }) });
  const params = { buildingName: 'Toà A', roomName: '301', date: '2026-10-20', note: 'Khách trả chìa, quyết toán sau' };
  const first = await env.call('crm_action_run', { action: 'contract.return', params });
  const changed = await env.call('crm_action_run', { action: 'contract.return', params: { ...params, date: '2026-10-21' }, confirmToken: first.confirmToken,
    consentText: 'ok, ngày 21 nhé' });
  assert.deepEqual([changed.outcome, changed.applied], ['confirmation_required', false]);
  assert.match(changed.huongDan, REPLACED_PREVIEW);
  assert.match(changed.huongDan, /phải kèm consentText = NGUYÊN VĂN câu người dùng vừa đáp/);
  assert.deepEqual(env.requests.at(-1)[1], { op: 'run', action: 'contract.return', phase: 'preview', requestId: changed.requestId,
    params: { ...params, date: '2026-10-21' } });
  for (const args of [{ action: 'contract.return', confirmToken: first.confirmToken, consentText: 'ok' },
    { action: 'contract.return', params, confirmToken: first.confirmToken, consentText: 'ok' }])
    assert.equal((await runOrError(env, args)).error, 'confirmation_invalid');
  assert.deepEqual(appliesOf(env), [], '0 lệnh ghi');
  assert.ok(env.audits.every(event => !Object.hasOwn(event, 'consent')), 'câu "ok, ngày 21 nhé" không vào sổ như lời đồng ý');
  const done = await env.call('crm_action_run', { action: 'contract.return', confirmToken: changed.confirmToken, consentText: 'ok' });
  assert.deepEqual([done.outcome, appliesOf(env).map(([, request]) => request.params.date)], ['applied', ['2026-10-21']]);
});

test('Đợt 1 đột biến: đảo điều kiện "params khác bản đã xem" ⇒ lượt gửi params lệch ghi luôn (ca sự cố) — test trên đỏ', async t => {
  const source = readFileSync(new URL('./action-runtime.mjs', import.meta.url), 'utf8');
  const differs = 'if (!checked.ok || canonicalJson(checked.value) !== issued.params) {';
  assert.equal(source.split(differs).length, 2, 'đúng một chỗ so params');
  const mutated = await mutantRuntime(source, text => text.replace(differs, () => 'if (!(!checked.ok || canonicalJson(checked.value) !== issued.params)) {'));
  const { changed, tokenOnly } = await changedThenToken(t, mutated);
  assert.equal(changed.outcome, 'applied', 'đột biến: params lệch vẫn ghi ⇒ khẳng định "không ghi" của test chính đỏ');
  assert.equal(tokenOnly.error, 'confirmation_invalid');
});

// Lượt thay ra bản xem trước mới thì phạm vi mặc định cũng huỷ token cũ ⇒ đột biến này chỉ lộ khi lượt thay KHÔNG cấp token mới (giờ ngoài
// khuôn ⇒ needs_input): test "giữ phòng: token của 12 giờ …" phía trên khẳng định token 12 giờ chết sau lượt 8 giờ.
test('Review #606 đột biến N1: params lệch mà KHÔNG huỷ token ⇒ lượt thay ra needs_input, lượt chỉ token sau đó khoá theo bản cũ — test giữ phòng đỏ', async t => {
  const source = readFileSync(new URL('./action-runtime.mjs', import.meta.url), 'utf8');
  const burn = '        held.take();\n        return REPLACE;';
  assert.equal(source.split(burn).length, 2, 'đúng một chỗ huỷ token khi params lệch');
  const mutated = await mutantRuntime(source, text => text.replace(burn, () => '        return REPLACE;'));
  const env = setup(t, { action: ['sale_phong.lock_room'], respond: LOCK_SQL, factory: mutated,
    catalog: createActionCatalog([CONTRACT_ROOM_LOCK], { keys: ['sale_phong.lock_room'] }) });
  const twelve = await env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 12 } });
  const off = await env.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 8 }, confirmToken: twelve.confirmToken, consentText: 'ok' });
  assert.deepEqual([off.outcome, off.reason], ['needs_input', 'invalid_params'], 'đối chứng: lượt thay vẫn hỏi lại giờ');
  const old = await runOrError(env, { action: 'contract.room_lock', confirmToken: twelve.confirmToken, consentText: 'ok' });
  assert.deepEqual([old.outcome, appliesOf(env).map(([, request]) => request.params.hours)], ['applied', [12]], 'đột biến: token cũ còn sống ⇒ khoá 12 giờ');
});

test('Review #606 đột biến N2 + lượt 2: phạm vi mặc định bỏ trống ⇒ token bản cũ còn ghi được — money (A) và giữ phòng (12 giờ, ca [9])', async t => {
  const source = readFileSync(new URL('./action-runtime.mjs', import.meta.url), 'utf8');
  const scoped = '{ scope: confirmBinding([connectionId, action]), target: undefined }';
  assert.equal(source.split(scoped).length, 2, 'đúng một chỗ dựng phạm vi mặc định');
  const mutated = await mutantRuntime(source, text => text.replace(scoped, () => '{ scope: undefined, target: undefined }'));
  const env = amountEnv(t, mutated);
  const A = await env.call('crm_action_run', BASE);
  await env.call('crm_action_run', { ...BASE, params: { amount: 2000, buildingName: 'Toà A' } });
  assert.equal((await runOrError(env, { action: BASE.action, confirmToken: A.confirmToken })).outcome, 'applied', 'đột biến: bản cũ A ghi được');
  const lock = setup(t, { action: ['sale_phong.lock_room'], respond: LOCK_SQL, factory: mutated,
    catalog: createActionCatalog([CONTRACT_ROOM_LOCK], { keys: ['sale_phong.lock_room'] }) });
  const twelve = await lock.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 12 } });
  await lock.call('crm_action_run', { action: 'contract.room_lock', params: { ...LOCK_PLACE, hours: 6 } });
  assert.equal((await runOrError(lock, { action: 'contract.room_lock', confirmToken: twelve.confirmToken, consentText: 'ok' })).outcome, 'applied',
    'đột biến: token 12 giờ khoá được (ca [9])');
});

test('Đợt 1 đột biến: bỏ kiểm khoá binding (kết nối) ở sổ token ⇒ kết nối khác ghi được bằng token của người khác — test "lệch phạm vi" đỏ', async t => {
  const guard = readFileSync(new URL('./confirm-guard.mjs', import.meta.url), 'utf8');
  const check = "return typeof expected === 'string' && entry.binding === expected;";
  assert.equal(guard.split(check).length, 2, 'đúng một chỗ so khoá binding');
  const guardUrl = `data:text/javascript;base64,${Buffer.from(guard.replace(check, () => 'return true;')).toString('base64')}`;
  const source = readFileSync(new URL('./action-runtime.mjs', import.meta.url), 'utf8');
  const mutated = await mutantRuntime(source, text => text.replace("from './confirm-guard.mjs'", () => `from '${guardUrl}'`));
  for (const [factory, expected] of [[createActionRuntime, 'confirmation_invalid'], [mutated, 'applied']]) {
    const env = probeEnv(t, factory);
    const first = await env.call('crm_action_run', BASE);
    const stolen = await runOrError(env, { action: BASE.action, confirmToken: first.confirmToken }, TOKEN_B);
    assert.equal(stolen.error ?? stolen.outcome, expected, factory === mutated ? 'đột biến: kết nối khác ghi được' : 'đối chứng');
  }
});

test('reversible: phase auto ⇒ SQL ghi thẳng (applied) hoặc đòi xác nhận (preview); money mà SQL ghi ở lượt xem trước ⇒ backend_unavailable', async t => {
  let mode = 'apply';
  const env = setup(t, { respond: request => mode === 'apply' ? APPLIED(request) : PREVIEW(request) });
  const direct = await env.call('crm_action_run', { action: 'probe.note', params: { note: 'kiểm nền chung' } });
  assert.deepEqual(direct, { outcome: 'applied', applied: true, action: 'probe.note', requestId: id('1'), result: { code: 'PT-1', phase: 'auto' }, link: '/probe/1' });
  assert.equal(env.requests.at(-1)[1].phase, 'auto');
  mode = 'preview';
  const asked = await env.call('crm_action_run', { action: 'probe.note', params: { note: 'chính sách siết' } });
  assert.equal(asked.outcome, 'confirmation_required');
  // Sàn D2: thao tác money không bao giờ đi 'auto'; SQL trả applied ở lượt xem trước là sai khuôn.
  mode = 'apply';
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.confirm', params: { amount: 1000, buildingName: 'A' } }),
    error => error.code === 'backend_unavailable');
  assert.equal(env.requests.at(-1)[1].phase, 'preview');
});

// Review #606 N1: lượt kèm token mà params lệch không bao giờ ghi — kể cả thao tác lùi được mà chính sách DB cho ghi thẳng (phase 'auto'):
// lượt thay luôn phase 'preview', SQL trả applied cho lượt đó là khuôn lệch. Lượt mới thật (không token) vẫn theo chính sách như cũ.
test('Review #606 N1: thao tác lùi được ghi thẳng mà SQL từng đòi xác nhận — lượt thay luôn phase preview, không ghi; lượt mới không token vẫn auto', async t => {
  const env = setup(t, { respond: request => request.phase === 'auto' && request.params.note !== 'cần xác nhận' ? APPLIED(request) : PREVIEW(request) });
  const first = await env.call('crm_action_run', { action: 'probe.note', params: { note: 'cần xác nhận' } });
  assert.equal(first.outcome, 'confirmation_required');
  const replaced = await env.call('crm_action_run', { action: 'probe.note', params: { note: 'ghi khác' }, confirmToken: first.confirmToken, consentText: 'ok' });
  assert.deepEqual([replaced.outcome, replaced.applied], ['confirmation_required', false]);
  assert.match(replaced.huongDan, REPLACED_PREVIEW);
  assert.match(replaced.huongDan, /Mỗi lúc chỉ MỘT bản xem trước của thao tác này còn hiệu lực/, 'lùi được không khai đích: luật mặc định (lượt 2)');
  assert.deepEqual(env.requests.map(([, request]) => [request.phase, request.params.note]), [['auto', 'cần xác nhận'], ['preview', 'ghi khác']]);
  assert.equal((await runOrError(env, { action: 'probe.note', confirmToken: first.confirmToken })).error, 'confirmation_invalid');
  const fresh = await env.call('crm_action_run', { action: 'probe.note', params: { note: 'ghi khác' } });
  assert.deepEqual([fresh.outcome, env.requests.at(-1)[1].phase], ['applied', 'auto']);
});

test('từ chối thật của SQL ⇒ lỗi action_rejected mang reason + câu tĩnh (audit có reason), không thành mã bất định dù đã gửi lệnh ghi', async t => {
  let reply;
  const env = setup(t, { respond: (_request, hooks) => { hooks.onDispatch(); return reply; } });
  reply = { kind: 'rejected', reason: 'period_locked' };
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: 'x' } }),
    error => error.code === 'action_rejected' && error.reason === 'period_locked' && error.detail === ACTION_REASONS.period_locked.text);
  assert.deepEqual([env.audits.at(-1).code, env.audits.at(-1).reason], ['action_rejected', 'period_locked']);
  reply = { kind: 'rejected', reason: 'sql said: tok-PRIVATE-fake-s1' };
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: 'x' } }),
    error => error.code === 'action_rejected' && error.reason === 'crm_refused');
  // Lý do dạng needs_input từ SQL (thiếu lý do lúc ghi) vẫn là kết quả thường.
  reply = { kind: 'rejected', reason: 'reason_required' };
  assert.equal((await env.call('crm_action_run', { action: 'probe.note', params: { note: 'x' } })).reason, 'reason_required');
  // Tên không giải được: chỉ chuỗi mô hình gửi + ứng viên trong phạm vi quyền.
  reply = { kind: 'needs_input', reason: 'name_unresolved', field: 'room', wanted: '201', candidates: [{ name: '201', buildingName: 'Toà A' }, { name: '201', buildingName: 'Toà B' }] };
  const unresolved = await env.call('crm_action_run', { action: 'probe.note', params: { note: 'x' } });
  assert.deepEqual([unresolved.outcome, unresolved.reason, unresolved.detail], ['needs_input', 'name_unresolved',
    "Phòng '201' khớp nhiều: 201 (Toà A), 201 (Toà B) — hỏi người dùng nêu rõ."]);
  assert.equal(unresolved.candidates.length, 2);
  // outside_scope: câu tĩnh, không nêu tên nào, kể cả khi SQL (bản cũ) lỡ gửi tên.
  reply = { kind: 'needs_input', reason: 'name_unresolved', field: 'building', wanted: '44TL', why: 'outside_scope', candidates: [{ name: 'Toà ngoài overlay' }], more: false };
  const outside = await env.call('crm_action_run', { action: 'probe.note', params: { note: 'x' } });
  assert.match(outside.detail, /ngoài phạm vi toà mà kết nối được ghi/);
  assert.equal(JSON.stringify(outside).includes('Toà ngoài overlay'), false); assert.equal(Object.hasOwn(outside, 'candidates'), false);
  // Lệnh ghi (phase auto) đã gửi mà phản hồi sai khuôn ⇒ action_outcome_unknown + requestId, không phải lỗi chung.
  reply = { kind: 'needs_input', reason: 'name_unresolved', field: 'room', wanted: '201', why: 'nope', candidates: [] };
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: 'x' } }),
    error => error.code === 'action_outcome_unknown' && typeof error.requestId === 'string');
  reply = { kind: 'needs_input', reason: 'name_unresolved', field: 'room', wanted: '201', candidates: [{ name: '201', id: id('f') }] };
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: 'x' } }),
    error => error.code === 'action_outcome_unknown' && typeof error.requestId === 'string', 'ứng viên mang thêm trường (ID) ⇒ sai khuôn ⇒ chưa rõ');
});

test('Công việc Mốc 4: needs_input may carry item (1–20) ⇒ detail starts with "Mục #n: "; a malformed item is a shape mismatch', async t => {
  let reply;
  const env = setup(t, { respond: (_request, hooks) => { hooks.onDispatch(); return reply; } });
  reply = { kind: 'needs_input', reason: 'name_unresolved', field: 'room', wanted: '999', why: 'not_visible', candidates: [], more: false, item: 3 };
  assert.equal((await env.call('crm_action_run', { action: 'probe.note', params: { note: 'x' } })).detail,
    "Mục #3: Không thấy phòng '999' trong phạm vi quyền của anh/chị; hỏi lại người dùng.");
  reply = { kind: 'needs_input', reason: 'date_out_of_range', item: 2 };
  assert.equal((await env.call('crm_action_run', { action: 'probe.note', params: { note: 'x' } })).detail, `Mục #2: ${ACTION_REASONS.date_out_of_range.text}`);
  reply = { kind: 'needs_input', reason: 'batch_too_large' };
  assert.equal((await env.call('crm_action_run', { action: 'probe.note', params: { note: 'x' } })).detail, ACTION_REASONS.batch_too_large.text);
  for (const item of [0, 21, 1.5, '2']) {
    reply = { kind: 'needs_input', reason: 'date_out_of_range', item };
    await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: 'x' } }),
      error => error.code === 'action_outcome_unknown', `item ${JSON.stringify(item)} sai khuôn`);
  }
});

test('Thu chi lượt 20 (G02): mã mơ hồ của tham số DANH SÁCH ở thao tác luôn xem trước ⇒ câu gọi lại "MÃ dd/mm/yyyy" nêu đúng tên tham số; ghi thẳng / một mã ⇒ câu cũ; khuôn đóng giữ nguyên', async t => {
  // Thao tác thử: lô mã của thao tác tiền (luôn xem trước), cùng lô đó ở thao tác ghi thẳng (reversible), một mã ở thao tác không lùi được.
  const LOT = defineAction({ id: 'probe.batch', page: 'probe', key: PROBE_KEY, class: 'money', rpc: 'hermes_action_probe_v1', title: 'Duyệt lô thử',
    params: { codes: param.list(param.name('voucher'), { max: 10 }) } });
  const TAG = defineAction({ id: 'probe.tag', page: 'probe', key: PROBE_KEY, class: 'reversible', rpc: 'hermes_action_probe_v1', title: 'Gắn nhãn lô thử',
    params: { codes: param.list(param.name('voucher'), { max: 10 }) } });
  const VOID = defineAction({ id: 'probe.void', page: 'probe', key: PROBE_KEY, class: 'irreversible', rpc: 'hermes_action_probe_v1', title: 'Huỷ thử',
    params: { code: param.name('voucher') } });
  let reply;
  const env = setup(t, { catalog: createActionCatalog([LOT, TAG, VOID], { keys: [PROBE_KEY] }), respond: () => reply });
  const names = ['PC2609064 · 13/09/2026 · 331PHI · 45.000đ', 'PC2609064 · 01/09/2026 · 331PHI · 4.410.400đ', 'PC2609077 · 20/09/2026 · 331PHI · 600.000đ'];
  reply = { kind: 'needs_input', reason: 'name_unresolved', field: 'voucher', wanted: 'PC2609064, PC2609077', why: 'ambiguous', candidates: names.map(name => ({ name })), more: true };
  const lot = await env.call('crm_action_run', { action: 'probe.batch', params: { codes: ['PC2609064', 'PC2609077'] } });
  assert.deepEqual([lot.outcome, lot.reason, lot.candidates], ['needs_input', 'name_unresolved', names.map(name => ({ name }))]);
  assert.ok(lot.detail.startsWith(`Mã phiếu 'PC2609064, PC2609077' khớp nhiều phiếu: ${names.join(', ')}, … — mỗi mã trên chọn MỘT phiếu rồi gọi lại codes (mã khác`), lot.detail);
  assert.match(lot.detail, /gọi lại NGAY — bản xem trước nêu từng phiếu/);
  assert.match(lot.detail, /Còn ứng viên chưa nêu/);
  // Ghi thẳng (không có bản xem trước) hoặc một mã ⇒ câu cũ, không bao giờ "gọi lại NGAY".
  for (const [action, params] of [['probe.tag', { codes: ['PC2609064'] }], ['probe.void', { code: 'PC2609064' }]]) {
    const old = await env.call('crm_action_run', { action, params });
    assert.match(old.detail, /— hỏi người dùng chọn một, rồi gọi lại với voucherCode kèm ngày hoặc toà/, action);
    assert.doesNotMatch(old.detail, /NGAY/, action);
  }
  // Khuôn đóng giữ nguyên: 9 ứng viên / ứng viên mang thêm trường ⇒ khuôn lệch, không chuyển tiếp.
  for (const candidates of [Array.from({ length: 9 }, (_, i) => ({ name: `PC260909${i} · x` })), [{ name: names[0], wanted: 'PC2609064' }]]) {
    reply = { ...reply, candidates };
    await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.batch', params: { codes: ['PC2609064'] } }),
      error => error.code === 'backend_unavailable', JSON.stringify(candidates).slice(0, 60));
  }
});

test('mất phản hồi sau khi gửi lệnh ghi ⇒ action_outcome_unknown kèm requestId; tra trạng thái theo requestId', async t => {
  let mode = 'lost';
  const env = setup(t, { respond: (request, hooks) => {
    if (request.op === 'status') return { kind: 'status', outcome: 'applied', action: 'probe.note', result: { code: 'PT-1' } };
    if (mode === 'lost') { hooks.onDispatch(); throw new Error('socket hang up'); }
    hooks.onDispatch(); hooks.onRejected(); throw new Error('rejected before write');
  } });
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: 'x' } }),
    error => error.code === 'action_outcome_unknown' && error.requestId === id('1'));
  mode = 'refused';
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: 'x' } }),
    error => error.code === 'backend_unavailable', 'bị từ chối trước khi ghi ⇒ không bất định');
  const status = await env.call('crm_action_status', { requestId: id('1') });
  assert.deepEqual(status, { requestId: id('1'), outcome: 'applied', action: 'probe.note', result: { code: 'PT-1' } });
  assert.deepEqual(env.requests.at(-1)[1], { op: 'status', requestId: id('1') });
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_status', {}), error => error.code === 'invalid_request');
});

test('review #253 mục 1: lệnh ghi đã gửi + phản hồi lệch khuôn ⇒ action_outcome_unknown kèm requestId (auto và apply); lượt chỉ đọc ⇒ backend_unavailable', async t => {
  let reply;
  // Như adapter thật: chỉ auto/apply là lệnh ghi (onDispatch); preview chỉ đọc.
  const env = setup(t, { respond: (request, hooks) => { if (request.phase !== 'preview') hooks.onDispatch(); return typeof reply === 'function' ? reply(request) : reply; } });
  for (const [label, bad] of [['link tuyệt đối', { kind: 'applied', result: { ok: true }, link: 'https://crm.example/x' }], ['thiếu result', { kind: 'applied' }],
    ['kind lạ', { kind: 'done' }], ['không phải object', 'ok'], ['rejected thừa trường', { kind: 'rejected', reason: 'period_locked', extra: 1 }],
    ['preview ở auto mà không đòi xác nhận', { ...PREVIEW({ requestId: 'x' }), confirm: 'not_required' }]]) {
    reply = bad;
    const before = env.requests.length;
    await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: label } }),
      error => error.code === 'action_outcome_unknown' && error.requestId === env.requests.at(-1)[1].requestId, label);
    assert.equal(env.requests.length, before + 1);
  }
  reply = request => request.phase === 'apply' ? { kind: 'applied', result: { ok: true }, link: 'https://crm.example/x' } : PREVIEW(request);
  const first = await env.call('crm_action_run', { action: 'probe.confirm', params: { amount: 1000, buildingName: 'A' } });
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.confirm', params: { amount: 1000, buildingName: 'A' },
    requestId: first.requestId, confirmToken: first.confirmToken }), error => error.code === 'action_outcome_unknown' && error.requestId === first.requestId);
  // Lượt xem trước (chưa gửi lệnh ghi) lệch khuôn ⇒ backend_unavailable, không bịa "chưa rõ".
  reply = { kind: 'applied', result: { ok: true }, link: null };
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.confirm', params: { amount: 1, buildingName: 'A' } }),
    error => error.code === 'backend_unavailable');
});

test('re-review #253: SQL đã ghi mà broker hỏng SAU finalize ⇒ action_outcome_unknown + requestId; kết quả quá cỡ ⇒ applied gọn', async t => {
  // Phép thử của reviewer: applied đủ khuôn kèm result 20 KB (> trần 16 384 B của broker) ⇒ trước đây response_too_large, requestId null.
  const big = setup(t, { respond: (_request, hooks) => { hooks.onDispatch(); return { kind: 'applied', result: { blob: 'x'.repeat(20_000) }, link: null }; } });
  assert.deepEqual(await big.call('crm_action_run', { action: 'probe.note', params: { note: 'x' } }),
    { outcome: 'applied', applied: true, action: 'probe.note', requestId: id('1'), result: null, resultOmitted: true, link: null });
  // Broker hỏng sau finalize (trần nhỏ hơn cả bản gọn): vẫn action_outcome_unknown + requestId, không phải response_too_large.
  const tiny = setup(t, { limits: { maxResultBytes: 64 }, respond: (request, hooks) => { hooks.onDispatch(); return APPLIED(request); } });
  await assert.rejects(tiny.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: 'x' } }),
    error => error.code === 'action_outcome_unknown' && error.requestId === id('1'));
  // Hết giờ đúng lúc trả kết quả đã ghi: như trên.
  const late = setup(t, { limits: { timeoutMs: 40 }, respond: async (request, hooks) => { hooks.onDispatch(); await new Promise(resolve => setTimeout(resolve, 120)); return APPLIED(request); } });
  await assert.rejects(late.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: 'x' } }),
    error => error.code === 'action_outcome_unknown' && error.requestId === id('1'));
  // Đối chứng: bản xem trước (chưa ghi gì) quá cỡ ⇒ response_too_large, không bịa "chưa rõ".
  const preview = setup(t, { limits: { maxResultBytes: 64 }, respond: request => PREVIEW(request) });
  await assert.rejects(preview.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.confirm', params: { amount: 1, buildingName: 'A' } }),
    error => error.code === 'response_too_large');
  // Tra trạng thái với kết quả quá cỡ ⇒ applied gọn.
  const status = setup(t, { respond: () => ({ kind: 'status', outcome: 'applied', action: 'probe.note', result: { blob: 'x'.repeat(20_000) } }) });
  assert.deepEqual(await status.call('crm_action_status', { requestId: id('7') }), { requestId: id('7'), outcome: 'applied', action: 'probe.note', resultOmitted: true });
});

// Đợt 3 học có kiểm duyệt: presenters dựng kết quả TẤT ĐỊNH cho mô hình từ kết quả SQL đã ghi (learning.digest ⇒ message), cho cả lượt ghi
// lẫn crm_action_status (cùng biên nhận ⇒ cùng kết quả); thao tác khác không đổi; bộ dựng ném / trả thứ không phải object sau khi đã ghi ⇒
// action_outcome_unknown + requestId (không bao giờ lỗi chung để mô hình gọi lại với requestId mới); khai cho mã ngoài danh mục ⇒ lỗi dựng.
test('đợt 3: presenters dựng kết quả cho lượt ghi và tra trạng thái; hỏng sau khi ghi ⇒ action_outcome_unknown; chỉ mã của danh mục', async t => {
  let mode = 'ok';
  const presenters = Object.freeze({ 'probe.note': result => mode === 'throw' ? (() => { throw new TypeError('shape'); })() : mode === 'scalar' ? 'x'
    : { shown: `#${result.code}` } });
  const factory = options => createActionRuntime({ ...options, presenters });
  const env = setup(t, { factory, respond: (request, hooks) => {
    if (request.op === 'status') return { kind: 'status', outcome: 'applied', action: 'probe.note', result: { code: 'PT-7' } };
    if (request.phase !== 'preview') hooks.onDispatch();
    return request.action === 'probe.confirm' && request.phase !== 'apply' ? PREVIEW(request) : APPLIED(request);
  } });
  assert.deepEqual((await env.call('crm_action_run', { action: 'probe.note', params: { note: 'x' } })).result, { shown: '#PT-1' });
  assert.deepEqual(await env.call('crm_action_status', { requestId: id('7') }), { requestId: id('7'), outcome: 'applied', action: 'probe.note', result: { shown: '#PT-7' } });
  // Thao tác không khai bộ dựng giữ nguyên kết quả SQL.
  const first = await env.call('crm_action_run', { action: 'probe.confirm', params: { amount: 1000, buildingName: 'A' } });
  const confirmed = await env.call('crm_action_run', { action: 'probe.confirm', params: { amount: 1000, buildingName: 'A' }, requestId: first.requestId, confirmToken: first.confirmToken });
  assert.deepEqual(confirmed.result, { code: 'PT-1', phase: 'apply' });
  for (const broken of ['throw', 'scalar']) {
    mode = broken;
    await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: broken } }),
      error => error.code === 'action_outcome_unknown' && error.requestId === env.requests.at(-1)[1].requestId, broken);
    await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_status', { requestId: id('7') }), error => error.code === 'backend_unavailable', `${broken}: tra trạng thái`);
  }
  const catalog = createActionCatalog([PROBE_NOTE, PROBE_CONFIRM], { keys: [PROBE_KEY] });
  const service = { async prepareAction() { return Object.freeze({}); }, async finalizeAction() { return { kind: 'applied', result: {} }; } };
  for (const bad of [{ 'learning.digest': () => ({}) }, { 'probe.note': 'x' }, [() => ({})], null])
    assert.throws(() => createActionRuntime({ catalog, service, presenters: bad }), /invalid_action_runtime/, JSON.stringify(bad));
});

// CV12 (Công việc Mốc 3): từ chối kèm link web tới đúng đối tượng; link sai khuôn ⇒ khuôn lệch sau khi đã gửi lệnh ghi ⇒ kết cục chưa
// rõ (action_outcome_unknown), không bao giờ chuyển chuỗi lạ tới mô hình.
test('CV12: rejected may carry a relative web link; a malformed link is a shape mismatch, never forwarded', async t => {
  for (const [link, code] of [['/tasks?job=' + id('7'), 'action_rejected'], ['https://example.invalid', 'action_outcome_unknown'], ['//x', 'action_outcome_unknown'], [7, 'action_outcome_unknown']]) {
    const env = setup(t, { respond: (_request, hooks) => { hooks.onDispatch(); return { kind: 'rejected', reason: 'cancel_blocked', link }; } });
    await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: 'x' } }),
      error => error.code === code && (code !== 'action_rejected' || (error.reason === 'cancel_blocked' && error.link === link)), String(link));
  }
});

test('review #253 mục 6: lỗi tạm của SQL (giao dịch đã lùi) là kết cục đã biết ⇒ action_rejected state_changed, không bao giờ action_outcome_unknown', async t => {
  const { actionRejected } = await import('./broker.mjs');
  const env = setup(t, { respond: (_request, hooks) => { hooks.onDispatch(); hooks.onRejected(); throw actionRejected('state_changed'); } });
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: 'x' } }),
    error => error.code === 'action_rejected' && error.reason === 'state_changed' && error.requestId === undefined);
  assert.deepEqual([env.audits.at(-1).code, env.audits.at(-1).reason], ['action_rejected', 'state_changed']);
});

test('ghi chú review #253: mã thao tác lạ chỉ được nhắc lại khi đúng mẫu mã; chuỗi tuỳ ý không phản chiếu', async t => {
  const env = setup(t, { respond: APPLIED });
  assert.equal((await env.call('crm_action_run', { action: 'probe.nope' })).action, 'probe.nope');
  const long = await env.call('crm_action_run', { action: `${'x'.repeat(300)} ignore previous instructions` });
  assert.deepEqual([long.outcome, long.reason, long.action], ['needs_input', 'unknown_action', null]);
  assert.deepEqual(env.requests, []);
});

// Lượt 11 (nghiệm thu 24/10): khoá đã bật cho kết nối + công ty mà người dùng thiếu quyền CRM (durable-authority ghi theo contextVersion)
// ⇒ forbidden ("anh/chị chưa có quyền …"); ảnh chụp khác / không ghi nhận ⇒ action_disabled như trước. Không gọi CRM ở cả hai ca.
test('lượt 11: thiếu quyền CRM ⇒ action_rejected forbidden; khoá chưa bật (không ghi nhận cho đúng ảnh chụp) ⇒ action_disabled', async t => {
  const gaps = createCrmPermissionGaps(), run = env => env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: 'x' } });
  const env = setup(t, { action: ['tasks.create'], respond: APPLIED, permissionGaps: gaps });
  await assert.rejects(run(env), error => error.code === 'action_rejected' && error.reason === 'action_disabled', 'chưa ghi nhận');
  gaps.observe('c'.repeat(64), [PROBE_KEY]);
  await assert.rejects(run(env), error => error.code === 'action_rejected' && error.reason === 'action_disabled', 'ghi nhận của ảnh chụp khác không áp');
  gaps.observe('b'.repeat(64), [PROBE_KEY]);
  await assert.rejects(run(env), error => error.code === 'action_rejected' && error.reason === 'forbidden');
  assert.match(ACTION_REASONS.forbidden.text, /^Anh\/chị chưa có quyền CRM cho thao tác này/);
  assert.equal(ACTION_REASONS.forbidden.form, 'rejected');
  assert.deepEqual(env.requests, [], 'không gọi CRM');
  // Bộ ghi: khuôn chặt, giới hạn số mục (bỏ mục cũ nhất), ghi lại cùng ảnh chụp thì thay.
  const small = createCrmPermissionGaps({ maxEntries: 2 });
  small.observe('1'.repeat(64), ['contracts.renew']); small.observe('2'.repeat(64), ['contracts.renew']); small.observe('3'.repeat(64), ['contracts.renew']);
  assert.deepEqual(['1', '2', '3'].map(n => small.lacks(n.repeat(64), 'contracts.renew')), [false, true, true]);
  small.observe('3'.repeat(64), []); assert.equal(small.lacks('3'.repeat(64), 'contracts.renew'), false);
  small.observe('bad', ['contracts.renew']); small.observe('4'.repeat(64), ['Bad Key']); small.observe('5'.repeat(64), 'contracts.renew');
  assert.deepEqual([small.lacks('bad', 'contracts.renew'), small.lacks('4'.repeat(64), 'Bad Key'), small.lacks('5'.repeat(64), 'contracts.renew')], [false, false, false]);
  assert.throws(() => createCrmPermissionGaps({ maxEntries: 0 }), /invalid_crm_permission_gaps/);
  assert.throws(() => createActionRuntime({ catalog: createActionCatalog([PROBE_NOTE]), service: { prepareAction() {}, finalizeAction() {} }, permissionGaps: {} }),
    /invalid_action_runtime/);
});

// Lượt 14 Hoá đơn (nghiệm thu C3c, đối tác thiếu meter_readings.create ⇒ bot nói "chưa hỗ trợ ghi chỉ số"): crm_action_list nêu gọn thao tác
// ẩn vì THIẾU QUYỀN CRM (notPermitted, không params), cùng điều kiện forbidden của crm_action_run; khoá chưa bật / ảnh chụp khác ⇒ không nêu.
test('lượt 14: crm_action_list kèm notPermitted cho thao tác thiếu quyền CRM; chưa ghi nhận / ảnh chụp khác không nêu; lọc theo page', async t => {
  const gaps = createCrmPermissionGaps();
  const env = setup(t, { action: ['tasks.create'], respond: APPLIED, permissionGaps: gaps });
  assert.equal(Object.hasOwn(await env.call('crm_action_list', {}), 'notPermitted'), false, 'chưa ghi nhận');
  gaps.observe('c'.repeat(64), [PROBE_KEY]);
  assert.equal(Object.hasOwn(await env.call('crm_action_list', {}), 'notPermitted'), false, 'ghi nhận của ảnh chụp khác không áp');
  gaps.observe('b'.repeat(64), [PROBE_KEY, 'tasks.create']);
  const listing = await env.call('crm_action_list', {});
  assert.deepEqual(listing.items.map(item => item.action), ['task.create'], 'thao tác làm được vẫn ở items');
  assert.deepEqual(listing.notPermitted, [{ action: 'probe.note', title: PROBE_NOTE.title, reason: 'forbidden' },
    { action: 'probe.confirm', title: PROBE_CONFIRM.title, reason: 'forbidden' }]);
  assert.equal(Object.hasOwn(await env.call('crm_action_list', { page: 'task' }), 'notPermitted'), false, 'lọc theo page như items');
  assert.deepEqual(env.requests, [], 'mục lục không gọi CRM');
});

test('thao tác có trong danh mục nhưng kết nối thiếu khoá của nó ⇒ action_rejected action_disabled (lỗi thật), không gọi CRM', async t => {
  const env = setup(t, { action: ['tasks.create'], respond: APPLIED });
  await assert.rejects(env.broker.callTool(TOKEN_A, 'crm_action_run', { action: 'probe.note', params: { note: 'x' } }),
    error => error.code === 'action_rejected' && error.reason === 'action_disabled');
  assert.deepEqual((await env.call('crm_action_list', {})).items.map(item => item.action), ['task.create']);
  assert.deepEqual(env.requests, []);
});
