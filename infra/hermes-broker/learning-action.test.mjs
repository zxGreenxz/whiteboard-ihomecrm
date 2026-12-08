import test from 'node:test';
import assert from 'node:assert/strict';
// external-group-mount nạp broker.mjs ngược lại: nạp trước (như expense-actions.test.mjs).
import './external-group-mount.mjs';
import { createBroker } from './broker.mjs';
import { createDependencyScope } from './dependency-scope.mjs';
import { createActionCatalog, validateActionParams } from './action-catalog.mjs';
import { createActionRuntime } from './action-runtime.mjs';
import { ACTION_REASONS } from './action-reasons.mjs';
import { HERMES_CAPABILITIES, HERMES_LEARNING_ACTION_KEYS } from './capability-contract.mjs';
import { LEARNING_ACTIONS, LEARNING_DECIDE, LEARNING_DIGEST, LEARNING_PROPOSE, LEARNING_PROPOSE_KEY, LEARNING_REVIEW_KEY, learningPresenters,
  presentLearningDigest } from './learning-action-contract.mjs';
import { formatLearningDigest, LEARNING_DIGEST_MAX_ITEMS, parseLearningReply } from './learning-digest.mjs';

// Trang Bài học (đợt 3 học có kiểm duyệt, docs/plans/hermes-crm/HOC-CO-KIEM-DUYET.md mục 4): khai thao tác, khuôn tham số khớp bộ đọc câu
// trả lời "duyệt 1,3", và bộ dựng tin tối tất định từ kết quả SQL.
const SQL = { announcedAt: '2026-11-04T14:00:00.123456Z', pendingTotal: 4, items: [
  { seq: 9, kind: 'audit_warning', title: 'Cảnh báo kiểm học: tên tool chết', content: 'crm_task_create không còn; dùng task.create.' },
  { seq: 3, kind: 'skill_crm_write', title: 'Skill crm-task-management', content: 'Gọi crm_action_run task.create.' }] };

test('khai: ba thao tác trang learning (Đợt 5 thêm learning.propose, khoá riêng), một RPC trang; khoá có trong hợp đồng quyền', () => {
  assert.deepEqual(LEARNING_ACTIONS.map(action => [action.id, action.page, action.key, action.class, action.rpc]), [
    ['learning.digest', 'learning', 'assistant.learning_review', 'reversible', 'hermes_learning_action_v1'],
    ['learning.decide', 'learning', 'assistant.learning_review', 'reversible', 'hermes_learning_action_v1'],
    ['learning.propose', 'learning', 'assistant.learning_propose', 'reversible', 'hermes_learning_action_v1']]);
  assert.equal(LEARNING_REVIEW_KEY, HERMES_LEARNING_ACTION_KEYS[0]);
  assert.equal(LEARNING_PROPOSE_KEY, HERMES_LEARNING_ACTION_KEYS[1]);
  assert.deepEqual(HERMES_CAPABILITIES[LEARNING_REVIEW_KEY], { mode: 'action', resource: 'organization' });
  assert.deepEqual(HERMES_CAPABILITIES[LEARNING_PROPOSE_KEY], { mode: 'action', resource: 'organization' });
  const catalog = createActionCatalog(LEARNING_ACTIONS);
  // Danh mục sắp khoá theo chữ cái (action-catalog.mjs).
  assert.deepEqual([catalog.keys, catalog.rpcs, catalog.pages], [['assistant.learning_propose', 'assistant.learning_review'], ['hermes_learning_action_v1'], ['learning']]);
  assert.deepEqual(LEARNING_DIGEST.params, {});
  assert.match(LEARNING_DIGEST.title, /^Chỉ job tin tối 21:00 gọi/);
  // Khung giờ tin tối (20261111015658): mã từ chối của SQL khi gọi ngoài 20:55–21:10 thuộc danh sách của đúng thao tác này.
  assert.deepEqual([...LEARNING_DIGEST.reasons], ['learning_digest_outside_window']);
  assert.deepEqual([...LEARNING_DECIDE.reasons], ['learning_not_pending', 'learning_rule_approver_required', 'learning_rule_category_unusable',
    'learning_rule_conflict', 'learning_rule_keywords_full',
    'learning_rule_capacity']);
  const listed = catalog.listing({ read: [], action: ['assistant.learning_review'] }).find(item => item.action === 'learning.decide');
  assert.deepEqual(Object.keys(listed.params), ['numbers', 'decision', 'note']);
  assert.deepEqual([listed.params.numbers.min, listed.params.numbers.max, listed.params.decision.values], [1, 20, ['approve', 'reject']]);
});

test('khuôn learning.decide nhận đúng đầu ra của bộ đọc "duyệt 1,3" / "bỏ 2 vì …"; câu mơ hồ không thành tham số', () => {
  for (const [reply, value] of [['duyệt 1,3', { numbers: [1, 3], decision: 'approve' }], ['duyet 4-6', { numbers: [4, 5, 6], decision: 'approve' }],
    ['bỏ 2 vì sai quy trình thu cọc', { numbers: [2], decision: 'reject', note: 'sai quy trình thu cọc' }]]) {
    const checked = validateActionParams(LEARNING_DECIDE, parseLearningReply(reply));
    assert.deepEqual(checked, { ok: true, value }, reply);
  }
  for (const reply of ['duyệt hết', 'duyệt 1 bỏ 2', 'xem 1']) assert.equal(parseLearningReply(reply), null, reply);
  // Số trùng (review #391: "duyệt 1-3, 2" mà mô hình gửi [1,2,3,2]) ⇒ connector khử, giữ thứ tự lần đầu — SQL không còn trả 22023
  // thành invalid_request không lời giải thích. Token xác nhận gắn danh sách đã khử nên gửi lại bản trùng hay bản đã khử đều khớp.
  assert.deepEqual(validateActionParams(LEARNING_DECIDE, { numbers: [1, 2, 3, 2], decision: 'approve' }),
    { ok: true, value: { numbers: [1, 2, 3], decision: 'approve' } });
  assert.deepEqual(validateActionParams(LEARNING_DECIDE, { numbers: [5, '3', 5, 3, 5], decision: 'reject', note: 'trùng' }),
    { ok: true, value: { numbers: [5, 3], decision: 'reject', note: 'trùng' } });
  // Ngoài khuôn ⇒ needs_input (không gọi SQL): số 0 / quá 20 số / quá 7 chữ số / quyết định lạ / ghi chú xuống dòng hay quá 500 ký tự.
  for (const params of [{ numbers: [], decision: 'approve' }, { numbers: [0], decision: 'approve' }, { numbers: Array.from({ length: 21 }, (_, n) => n + 1), decision: 'approve' },
    { numbers: [10_000_000], decision: 'approve' }, { numbers: [1], decision: 'maybe' }, { numbers: [1] },
    { numbers: [1], decision: 'reject', note: 'dòng 1\ndòng 2' }, { numbers: [1], decision: 'reject', note: 'x'.repeat(501) }, { numbers: [1], decision: 'approve', extra: 1 }])
    assert.equal(validateActionParams(LEARNING_DECIDE, params).ok, false, JSON.stringify(params).slice(0, 80));
  assert.equal(validateActionParams(LEARNING_DIGEST, {}).ok, true);
  assert.equal(validateActionParams(LEARNING_DIGEST, { force: true }).ok, false);
});

test('tin tối: message tất định từ kết quả SQL (ngày = announcedAt, link theo origin host), không chuyển nội dung đề xuất', () => {
  const shown = presentLearningDigest(SQL, { webOrigin: 'https://app.example.vn' });
  assert.deepEqual(shown, { message: formatLearningDigest({ proposals: SQL.items, pendingTotal: 4, webOrigin: 'https://app.example.vn', date: new Date(SQL.announcedAt) }),
    newCount: 2, numbers: [9, 3], pendingTotal: 4 });
  assert.match(shown.message, /^Bài học Hermes chờ duyệt \(04\/11\): 2 đề xuất mới về cách ghi dữ liệu CRM\.\n#3 Skill/);
  assert.match(shown.message, /Còn 2 đề xuất khác đang chờ duyệt \(xem trên web\)\./);
  assert.deepEqual(presentLearningDigest(structuredClone(SQL), { webOrigin: 'https://app.example.vn' }), shown, 'cùng kết quả SQL ⇒ cùng tin');
  assert.match(presentLearningDigest(SQL).message, /Xem kỹ: \/settings\/hermes\?tab=bai-hoc$/, 'không có origin ⇒ chỉ đường dẫn');
  assert.deepEqual(presentLearningDigest({ ...SQL, items: [] }), { message: null, newCount: 0, numbers: [], pendingTotal: 4 }, 'không mục mới ⇒ null');
  for (const bad of [{ ...SQL, extra: 1 }, { ...SQL, announcedAt: '2026-11-04T14:00:00Z' }, { ...SQL, pendingTotal: 1 }, { ...SQL, pendingTotal: '4' },
    // Nhiều mục hơn tin liệt kê được (SQL trần 10 = LEARNING_DIGEST_MAX_ITEMS) ⇒ khuôn lệch, không dựng tin thiếu số.
    { ...SQL, pendingTotal: 30, items: Array.from({ length: LEARNING_DIGEST_MAX_ITEMS + 1 }, (_, n) => ({ ...SQL.items[0], seq: n + 1 })) },
    { ...SQL, items: [{ ...SQL.items[0], kind: 'preference' }] },
    { ...SQL, items: [{ ...SQL.items[0], extra: 1 }] }, { ...SQL, items: [{ ...SQL.items[0], seq: 0 }] }, { announcedAt: SQL.announcedAt, pendingTotal: 4 }, null, []])
    assert.throws(() => presentLearningDigest(bad), TypeError, JSON.stringify(bad)?.slice(0, 80));
});

test('learningPresenters: kiểm origin lúc dựng (origin tin tối không nhận ⇒ không khởi động); chỉ khai learning.digest', () => {
  const presenters = learningPresenters({ webOrigin: 'https://app.example.vn' });
  assert.deepEqual(Object.keys(presenters), ['learning.digest']);
  assert.equal(presenters['learning.digest'](SQL).message, presentLearningDigest(SQL, { webOrigin: 'https://app.example.vn' }).message);
  assert.equal(learningPresenters()['learning.digest'](SQL).message, presentLearningDigest(SQL).message);
  for (const webOrigin of ['http://app.example.vn', 'https://app.example.vn/', 'https://[::1]', 'app.example.vn'])
    assert.throws(() => learningPresenters({ webOrigin }), TypeError, webOrigin);
});

// ---- Đợt 5 bot Zalo: learning.propose (quy tắc công ty, 20261205153214). Tầng hợp đồng công cụ: mô hình KHÔNG có tham số nào để tự duyệt,
// tạo quy tắc đang áp dụng hay chọn trạng thái; mọi lượt gọi đi qua bản xem trước của SQL rồi lượt xác nhận mang bản đã giải + basis.
test('learning.propose: khuôn tham số đóng (rule / phrase / category / direction / text), không tham số duyệt hay trạng thái', () => {
  const catalog = createActionCatalog(LEARNING_ACTIONS);
  const listed = catalog.listing({ read: [], action: ['assistant.learning_propose'] });
  assert.deepEqual(listed.map(item => item.action), ['learning.propose'], 'khoá đề xuất không mở learning.digest / learning.decide');
  assert.deepEqual(Object.keys(listed[0].params), ['rule', 'phrase', 'category', 'direction', 'text']);
  assert.equal(LEARNING_PROPOSE.confirm, undefined, 'sàn xem trước nằm ở SQL (mọi chính sách), như learning.decide');
  assert.match(LEARNING_PROPOSE.title, /chỉ tạo đề xuất chờ quản trị duyệt/);
  for (const [params, ok] of [[{ rule: 'category', phrase: 'in tờ rơi', category: 'Tiếp thị' }, true], [{ rule: 'text', text: 'Báo giá kèm link ảnh.' }, true],
    [{ rule: 'category', phrase: 'bán thùng carton', direction: 'income', category: 'Thu khác' }, true],
    [{ rule: 'category', phrase: 'in tờ rơi', status: 'active' }, false], [{ rule: 'text', text: 'x', approve: true }, false], [{ rule: 'auto' }, false],
    [{ rule: 'text', text: 'x'.repeat(301) }, false], [{ rule: 'category', phrase: 'a' }, false], [{ rule: 'category', phrase: 'in tờ rơi', direction: 'both' }, false],
    [{ rule: 'text', text: 'dòng 1\ndòng 2' }, false], [{ phrase: 'in tờ rơi' }, false]])
    assert.equal(validateActionParams(LEARNING_PROPOSE, params).ok, ok, JSON.stringify(params));
});

const pid = n => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const START = Date.parse('2026-12-05T05:00:00.000Z');
function proposeSetup(t, respond, action = ['assistant.learning_propose']) {
  const scope = createDependencyScope(); t.after(() => scope.close());
  const requests = [];
  const identity = { row: { id: pid('a'), assistantId: pid('b'), userId: pid('c'), organizationId: pid('d'), expiresAt: START + 86_400_000,
    epoch: 1, state: 'active', restrictions: { read: [], action } }, effective: { read: [], action }, isSuperadmin: false,
  policyEpoch: 'a'.repeat(64), contextVersion: 'b'.repeat(64), assistantScopeIds: [pid('e')],
  scopesByPermission: Object.fromEntries(action.map(key => [key, { buildingIds: [], cashbookIds: [] }])) };
  let next = 0;
  const service = {
    async prepareAction(_token, request) { requests.push(structuredClone(request)); return Object.freeze({}); },
    async finalizeAction(_token, _receipt) { return respond(requests.at(-1)); },
  };
  const runtime = createActionRuntime({ catalog: createActionCatalog(LEARNING_ACTIONS), service, clock: () => START, mintRequestId: () => pid(String(++next)) });
  const broker = createBroker({ authority: { identifyConnection: async () => ({ connectionId: pid('a') }), resolve: async () => identity, checkUnchanged: async () => {} },
    dependencyScope: scope, audit: async () => {}, clock: () => START, actions: runtime });
  const token = `hc_${'A'.repeat(43)}`;
  const call = async args => { const result = await broker.callTool(token, 'crm_action_run', args); assert.equal(result.isError, false); return JSON.parse(result.content[0].text); };
  return { broker, token, requests, call };
}

test('learning.propose qua broker: lượt đầu luôn ra bản xem trước có token; lượt xác nhận gửi đúng bản đã giải + basis; trùng / tên mơ hồ là hỏi lại', async t => {
  const PREVIEW = { kind: 'preview', basis: 'c'.repeat(32), confirm: 'required', warnings: ['Sau khi duyệt, nội dung có cụm «in tờ rơi» tự gợi ý «Tiếp thị».'],
    resolved: { rule: 'category', phrase: 'in tờ rơi', direction: 'expense', typeId: pid('9'), dedupeKey: 'd'.repeat(64) },
    preview: { action: 'learning.propose', rule: 'category', phrase: 'in tờ rơi', direction: 'phiếu chi', category: 'Tiếp thị',
      status: 'Đề xuất chờ quản trị duyệt; chưa áp dụng cho ai, kể cả người đề xuất.', effect: 'Nếu được duyệt: …' } };
  const APPLIED = { kind: 'applied', link: '/settings/hermes?tab=bai-hoc', result: { number: 4, rule: 'category', status: 'pending',
    note: 'Đã gửi quản trị duyệt; CHƯA áp dụng cho ai, kể cả người đề xuất.' } };
  const env = proposeSetup(t, request => request.phase === 'apply' ? APPLIED : PREVIEW);
  const params = { rule: 'category', phrase: 'in tờ rơi', category: 'Tiếp thị' };
  const first = await env.call({ action: 'learning.propose', params });
  assert.equal(first.outcome, 'confirmation_required');
  assert.deepEqual([env.requests[0].phase, env.requests[0].params], ['auto', params]);
  assert.deepEqual(first.preview, PREVIEW.preview); assert.deepEqual(first.warnings, PREVIEW.warnings);
  const done = await env.call({ action: 'learning.propose', params, confirmToken: first.confirmToken, requestId: first.requestId });
  assert.deepEqual([env.requests[1].phase, env.requests[1].resolved, env.requests[1].basis], ['apply', PREVIEW.resolved, PREVIEW.basis]);
  assert.deepEqual([done.outcome, done.result, done.link], ['applied', APPLIED.result, '/settings/hermes?tab=bai-hoc']);
  // Trùng: hỏi lại / báo người dùng (không phải lỗi), câu tĩnh + số đề xuất của SQL.
  const duplicate = proposeSetup(t, () => ({ kind: 'rejected', reason: 'learning_rule_duplicate', facts: { state: 'pending', number: '#4' } }));
  const dup = await duplicate.call({ action: 'learning.propose', params });
  assert.deepEqual([dup.outcome, dup.reason], ['needs_input', 'learning_rule_duplicate']);
  assert.equal(dup.detail, `${ACTION_REASONS.learning_rule_duplicate.text} Đề xuất #4 cùng nội dung đang chờ quản trị duyệt; báo người dùng chờ duyệt ở tab Bài học trên web.`);
  const keyword = proposeSetup(t, () => ({ kind: 'rejected', reason: 'learning_rule_duplicate', facts: { state: 'keyword' } }));
  assert.match((await keyword.call({ action: 'learning.propose', params })).detail, /đã là từ khoá của đúng hạng mục đó/);
  // Tên hạng mục mơ hồ ⇒ name_unresolved field category, ứng viên là tên hạng mục DÙNG ĐƯỢC.
  const ambiguous = proposeSetup(t, () => ({ kind: 'needs_input', reason: 'name_unresolved', field: 'category', wanted: 'dịch vụ', why: 'ambiguous',
    candidates: [{ name: 'Chi dịch vụ' }, { name: 'Dịch vụ ngoài' }], more: false }));
  const asked = await ambiguous.call({ action: 'learning.propose', params: { ...params, category: 'dịch vụ' } });
  assert.deepEqual([asked.outcome, asked.reason, asked.candidates.map(c => c.name)], ['needs_input', 'name_unresolved', ['Chi dịch vụ', 'Dịch vụ ngoài']]);
  // Review #595: hạng mục CHƯA nêu ⇒ hỏi người dùng chọn (ứng viên xếp theo thứ tự danh mục), không tự chọn như phiếu chi.
  const unspecified = proposeSetup(t, () => ({ kind: 'needs_input', reason: 'name_unresolved', field: 'category', wanted: '', why: 'unspecified',
    candidates: [{ name: 'Tiếp thị' }, { name: 'Chi dịch vụ' }], more: false }));
  const pick = await unspecified.call({ action: 'learning.propose', params: { rule: 'category', phrase: 'in tờ rơi' } });
  assert.deepEqual([pick.outcome, pick.reason], ['needs_input', 'name_unresolved']);
  assert.match(pick.detail, /^Chưa nêu hạng mục; gợi ý: Tiếp thị, Chi dịch vụ — hỏi người dùng chọn một, không tự chọn\./);
  assert.doesNotMatch(pick.detail, /gọi lại NGAY|khớp nhất/);
  // Không có quyền xem hạng mục ⇒ hỏi lại (câu tĩnh nêu quyền + lối quy tắc chữ), không có tên nào.
  const blind = proposeSetup(t, () => ({ kind: 'needs_input', reason: 'learning_rule_category_view_required' }));
  const view = await blind.call({ action: 'learning.propose', params });
  assert.deepEqual([view.outcome, view.reason, view.detail, view.candidates], ['needs_input', 'learning_rule_category_view_required',
    ACTION_REASONS.learning_rule_category_view_required.text, undefined]);
  const direction = proposeSetup(t, () => ({ kind: 'needs_input', reason: 'learning_rule_direction_ambiguous' }));
  assert.equal((await direction.call({ action: 'learning.propose', params })).detail, ACTION_REASONS.learning_rule_direction_ambiguous.text);
  // Tần suất: lỗi thật, câu tĩnh.
  const limited = proposeSetup(t, () => ({ kind: 'rejected', reason: 'learning_rule_rate_limited' }));
  await assert.rejects(limited.broker.callTool(limited.token, 'crm_action_run', { action: 'learning.propose', params }),
    error => error.code === 'action_rejected' && error.reason === 'learning_rule_rate_limited' && error.detail === ACTION_REASONS.learning_rule_rate_limited.text);
  // Khuôn lệch của SQL (vd dữ kiện trùng sai số) không tới mô hình.
  const bad = proposeSetup(t, () => ({ kind: 'rejected', reason: 'learning_rule_duplicate', facts: { state: 'pending', number: '4' } }));
  await assert.rejects(bad.broker.callTool(bad.token, 'crm_action_run', { action: 'learning.propose', params }), error => error.code === 'backend_unavailable');
  // Không có khoá đề xuất ⇒ không gọi SQL.
  const none = proposeSetup(t, assert.fail, ['assistant.learning_review']);
  await assert.rejects(none.broker.callTool(none.token, 'crm_action_run', { action: 'learning.propose', params }), error => error.code === 'action_rejected');
  assert.equal(none.requests.length, 0);
});

test('tin tối có đề xuất quy tắc: nhãn loại mới + câu "Duyệt quy tắc là áp dụng cho toàn công ty"; loại lạ vẫn là khuôn lệch', () => {
  const message = formatLearningDigest({ proposals: [{ seq: 5, kind: 'category_rule', title: 'Cụm «in tờ rơi» → Tiếp thị (phiếu chi)', content: 'Từ nay …' },
    { seq: 6, kind: 'text_rule', title: 'Quy tắc chữ: Báo giá kèm link ảnh.', content: 'Báo giá kèm link ảnh.' }], pendingTotal: 2 });
  assert.match(message, /\n#5 Quy tắc hạng mục — Cụm «in tờ rơi»/);
  assert.match(message, /\n#6 Quy tắc chữ — /);
  assert.match(message, /\nDuyệt quy tắc là áp dụng cho toàn công ty ngay; bỏ là không áp dụng cho ai\.\n/);
  assert.doesNotMatch(formatLearningDigest({ proposals: SQL.items, pendingTotal: 4 }), /toàn công ty/, 'tin chỉ có bài học kiểu cũ giữ nguyên');
  assert.throws(() => formatLearningDigest({ proposals: [{ seq: 1, kind: 'company_rule', title: 'x', content: 'y' }], pendingTotal: 1 }), TypeError);
});
