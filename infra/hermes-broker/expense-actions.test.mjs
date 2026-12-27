import test from 'node:test';
import assert from 'node:assert/strict';
// external-group-mount nạp broker.mjs ngược lại: nạp trước (như tool-argument-shape.test.mjs).
import './external-group-mount.mjs';
import { createBroker, rejectedDetail } from './broker.mjs';
import { createDependencyScope } from './dependency-scope.mjs';
import { createActionCatalog, validateActionParams } from './action-catalog.mjs';
import { createActionRuntime } from './action-runtime.mjs';
import { statementReceipt } from './expense-statement-receipt.mjs';
import { STATEMENT_PLAN_MISSING } from './expense-statement-plans.mjs';
import { ACTION_REASONS } from './action-reasons.mjs';
import { HERMES_ACTION_CAPABILITIES } from './capability-contract.mjs';
import { EXPENSE_ACTIONS, EXPENSE_APPROVE, EXPENSE_APPROVE_MAX, EXPENSE_CANCEL, EXPENSE_CREATE, EXPENSE_CREATE_KEY, EXPENSE_EDIT, EXPENSE_NOTE, EXPENSE_RPC, expenseCatalog } from './expense-actions-contract.mjs';

// Danh mục trang THU CHI (Đợt 2, THU-CHI-THAO-TAC-GHI.md mục 2) qua broker + lõi chạy thật, cổng dịch vụ giả: khuôn tham số
// (lô ≤ 30 khoản), sàn xác nhận (create luôn xem trước dù SQL nói không cần; note ghi thẳng), một token cho cả lô, lượt 2 gửi
// đúng bản đã giải + basis, needs_input cho hạng mục/sổ/mã phiếu không giải được, lý do riêng của trang tới mô hình.
const id = n => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const TOKEN = `hc_${'A'.repeat(43)}`, TOKEN_OTHER = `hc_${'B'.repeat(43)}`;
const START = Date.parse('2026-10-22T05:00:00.000Z');
const ITEM = { buildingName: '1392QT', roomName: '201', amount: 350_000, content: 'mua vòi nước', payee: 'anh thợ' };

function setup(t, { action = [EXPENSE_CREATE_KEY], live, respond, limits } = {}) {
  const scope = createDependencyScope(); t.after(() => scope.close());
  const requests = [];
  // TOKEN_OTHER: kết nối thứ hai của cùng người dùng (Đợt 1 xác nhận bằng mã — bản giữ kế hoạch bảng kê theo kết nối).
  const connectionOf = token => token === TOKEN_OTHER ? id('9') : id('a');
  const identityOf = token => ({ row: { id: connectionOf(token), assistantId: id('b'), userId: id('c'), organizationId: id('d'), expiresAt: START + 86_400_000,
    epoch: 1, state: 'active', restrictions: { read: [], action } }, effective: { read: [], action }, isSuperadmin: false,
  policyEpoch: 'a'.repeat(64), contextVersion: 'b'.repeat(64), assistantScopeIds: [id('e')],
  scopesByPermission: Object.fromEntries(action.map(key => [key, { buildingIds: [id('f')], cashbookIds: [] }])) });
  let next = 0;
  const service = {
    async prepareAction(_token, request) { requests.push(structuredClone(request)); return Object.freeze({}); },
    async finalizeAction(_token, _receipt, hooks) { return respond(requests.at(-1), hooks); },
  };
  const runtime = createActionRuntime({ catalog: expenseCatalog(), live, service, clock: () => START, mintRequestId: () => id(String(++next)) });
  const broker = createBroker({ authority: { identifyConnection: async token => ({ connectionId: connectionOf(token) }), resolve: async token => identityOf(token),
    checkUnchanged: async () => {} }, dependencyScope: scope, audit: async () => {}, clock: () => START, actions: runtime, limits });
  const call = async (args, name = 'crm_action_run', token = TOKEN) => {
    const result = await broker.callTool(token, name, args);
    assert.equal(result.isError, false);
    return JSON.parse(result.content[0].text);
  };
  return { broker, requests, call };
}
const RESOLVED = { items: [{ buildingId: id('f'), roomId: id('1'), typeId: id('2'), cashbookId: id('3') }] };
const preview = (confirm = 'required') => ({ kind: 'preview', preview: { summary: 'Ghi 1 phiếu chi, tổng 350.000đ.' }, basis: 'b'.repeat(32),
  resolved: RESOLVED, confirm, warnings: ['Khoản 1: tiền không tròn nghìn'] });

test('bảng kê dùng đúng orderId Zalo, chứng từ và quyền; không nhận xác nhận do mô hình cung cấp', async t => {
  const action = 'expense.statement_create', orderId = id('7');
  const keys = ['income_expenses.statement_create', 'income_expenses.create', 'income_expenses.add_photo'];
  const item = { sourceRow: 3, content: 'Vệ sinh thiết bị', buildingName: '201-95AB', amount: 160000 };
  const photos = ['a', 'b'].map(digit => ({ photoRef: 'zimg_' + digit.repeat(32), sha256: digit.repeat(64), mime: 'image/jpeg', bytes: 100 }));
  const totals = { count: 1, expense: item.amount, offset: -10000, paid: 150000 };
  const params = { orderId, items: [item], photos, totals };
  const result = { vouchers: [{ sourceRow: 3, amount: 160000, voucherId: id('6'), code: 'PCFIX3', photoCount: 2,
    approvalStatus: 'UNAPPROVED', postingStatus: 'PENDING' }], photoCount: 2, voucherCount: 1, totals, uploadId: id('5') };
  const env = setup(t, { action: keys, respond: () => ({ kind: 'applied', result }) });
  const listing = await env.call({ page: 'expense' }, 'crm_action_list');
  assert.equal(listing.items.find(item => item.action === action).confirm, 'verified_zalo_order');
  assert.equal(listing.items.find(item => item.action === 'expense.create').confirm, 'always');
  for (const extra of [{ consentText: 'Đồng ý' }, { confirmToken: 'cf_'+'a'.repeat(43) }, { requestId: id('3') }])
    await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action, params, ...extra }), { code: 'invalid_request' });
  // Đợt 3a: số đọc trên ảnh lệch / thiếu đi tiếp xuống SQL (bản xem trước nêu chỗ lệch); chỉ lỗi cấu trúc bị chặn trước SQL.
  for (const bad of [{ ...totals, offset: 5 }, { ...totals, paid: -1 }, { ...totals, count: 0 }])
    assert.equal((await env.call({ action, params: { ...params, totals: bad } })).outcome, 'needs_input', JSON.stringify(bad));
  assert.equal(env.requests.length, 0);
  for (const key of keys) {
    const denied = setup(t, { action: keys.filter(grant => grant !== key), respond: assert.fail });
    const permitted = await denied.call({ page: 'expense' }, 'crm_action_list');
    assert.equal(permitted.items.some(item => item.action === action), false);
    await assert.rejects(denied.broker.callTool(TOKEN, 'crm_action_run', { action, params }), { code: 'action_rejected' });
    assert.equal(denied.requests.length, 0);
  }
  const applied = await env.call({ action, params });
  assert.equal(env.requests.length, 1);
  assert.deepEqual([env.requests[0].phase, env.requests[0].requestId], ['auto', orderId]);
  assert.deepEqual(env.requests[0].params.items[0], { ...item, buildingName: '95AB', roomName: '201' });
  assert.equal(applied.result.vouchers[0].photoCount, 2);
  assert.equal(Object.hasOwn(applied.result, 'uploadId'), false);
  const duplicate = setup(t, { action: keys, respond: () => ({ kind: 'needs_input', reason: 'name_unresolved', field: 'voucher',
    wanted: item.content, why: 'ambiguous', candidates: [{ name: 'PC2612070' }], more: false }) });
  const blocked = await duplicate.call({ action, params });
  // Đợt 3 (điểm mở review #583): câu nghi trùng nêu lối ra là bản xem trước + «ok», không dặn gửi lại lệnh.
  assert.deepEqual([blocked.outcome, blocked.applied, blocked.detail], ['needs_input', false,
    'CRM đã có phiếu PC2612070 khớp với khoản “Vệ sinh thiết bị”. Chưa ghi phiếu nào từ bảng kê này. Không nhờ người dùng gửi lại lệnh: '
      + 'nêu dòng này cùng mã phiếu cũ trong bản xem trước; người gửi trả lời «ok» là vẫn lập cả dòng này.']);
  assert.doesNotMatch(blocked.detail, /gửi lại lệnh kèm|gửi lại hai ảnh/);
  const malformed = setup(t, { action: keys, respond: (_req,hooks) => {
    hooks.onDispatch(); return { kind: 'applied', result: { ...result, photoCount: 1 } };
  } });
  await assert.rejects(malformed.broker.callTool(TOKEN, 'crm_action_run', { action, params }), { code: 'action_outcome_unknown', requestId: orderId });
});

// Đợt 3 (TC2, TC8, TC11 ở tầng hợp đồng công cụ): lệnh chờ xác nhận trả bản xem trước khuôn đóng KHÔNG token; mô hình không có
// tham số / token nào để tự xác nhận (mọi trường lạ bị chặn trước SQL); khuôn lệch ⇒ backend_unavailable.
test('bảng kê chờ xác nhận: bản xem trước không token, nêu dòng nghi trùng; không có đường nào để mô hình tự xác nhận', async t => {
  const action = 'expense.statement_create', orderId = id('7');
  const keys = ['income_expenses.statement_create', 'income_expenses.create', 'income_expenses.add_photo'];
  const items = [{ sourceRow: 1, content: 'Vệ sinh máy lạnh', buildingName: 'Toà Thử', amount: 160000 },
    { sourceRow: 2, content: 'Nạp gas máy lạnh', buildingName: 'Toà Thử', roomName: '201', amount: 250000 }];
  const photos = ['a', 'b'].map(digit => ({ photoRef: 'zimg_' + digit.repeat(32), sha256: digit.repeat(64), mime: 'image/jpeg', bytes: 100 }));
  const totals = { count: 2, expense: 410000, offset: 0, paid: 410000 };
  const params = { orderId, items, photos, totals };
  const line = 'Trả lời "ok" vào tin này để lập 2 phiếu chi, tổng 410.000 đ, ngày lập 05/12/2026, kể cả 1 dòng nghi trùng · mã XT-ACDE34';
  const shown = { voucherCount: 2, totals, voucherDate: '2026-12-05', rows: [
    { sourceRow: 1, building: 'Toà Thử', amount: 160000, content: 'Vệ sinh máy lạnh', category: 'Điện lạnh', cashbook: 'Sổ thử' },
    { sourceRow: 2, building: 'Toà Thử', room: '201', amount: 250000, content: 'Nạp gas máy lạnh', category: 'Điện lạnh', cashbook: 'Sổ thử' }],
  duplicates: [{ sourceRow: 2, code: 'PCTHU01', voucherDate: '2026-11-20' }], line };
  const env = setup(t, { action: keys, respond: () => ({ kind: 'preview', preview: shown }) });
  const out = await env.call({ action, params });
  assert.deepEqual(Object.keys(out).sort(), ['action', 'applied', 'dongXacNhan', 'huongDan', 'outcome', 'preview', 'requestId', 'tinXemTruoc']);
  assert.deepEqual([out.outcome, out.applied, out.action, out.requestId], ['awaiting_reply', false, action, orderId]);
  const { line: _line, rows: _rows, ...visible } = shown;
  assert.deepEqual([out.preview, out.dongXacNhan], [visible, line], 'dòng xác nhận của máy chủ đi riêng, mô hình chép nguyên văn');
  // Đợt 3a: tin xem trước luôn do connector dựng (cả khi không có dòng thu hồi); dòng xác nhận đứng cuối.
  assert.match(out.huongDan, /ĐÚNG MỘT tin: tinXemTruoc chép NGUYÊN VĂN/); assert.match(out.tinXemTruoc, /trả lời ok là vẫn lập cả các dòng này/);
  assert.match(out.huongDan, /dòng cuối là dongXacNhan/); assert.equal(out.tinXemTruoc.split('\n').at(-1), line);
  assert.match(out.tinXemTruoc, /\n- Dòng 2: Nạp gas máy lạnh · 250\.000 đ · Toà Thử \/ phòng 201 · hạng mục Điện lạnh · sổ Sổ thử\n/);
  assert.doesNotMatch(out.tinXemTruoc, /chưa khớp/, 'số đọc khớp các dòng ⇒ không câu lệch');
  // Nit 6: người gửi không được xem phiếu cũ ⇒ dòng nghi trùng chỉ còn số dòng.
  const hidden = { ...shown, duplicates: [{ sourceRow: 2 }] };
  const masked = await setup(t, { action: keys, respond: () => ({ kind: 'preview', preview: hidden }) }).call({ action, params });
  assert.deepEqual(masked.preview.duplicates, [{ sourceRow: 2 }]);
  assert.equal(JSON.stringify(out).includes('confirmToken'), false);
  assert.deepEqual(Object.keys(env.requests[0]).sort(), ['action', 'op', 'params', 'phase', 'requestId']);
  assert.equal(env.requests[0].phase, 'auto');
  // Không có đường tự xác nhận: token, câu đồng ý, requestId khác bị từ chối; mọi trường lạ (cờ "đã xác nhận") bị chặn trước SQL.
  const before = env.requests.length;
  for (const extra of [{ consentText: 'ok' }, { confirmToken: 'cf_' + 'a'.repeat(43) }, { requestId: id('3') }])
    await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action, params, ...extra }), { code: 'invalid_request' });
  for (const forged of [{ ...params, confirmed: true }, { ...params, consent: 'ok' }, { ...params, confirmMessageId: '123' },
    { ...params, items: [{ ...items[0], confirmed: true }, items[1]] }]) {
    const refused = await env.call({ action, params: forged });
    assert.equal(refused.outcome, 'needs_input', JSON.stringify(Object.keys(forged)));
  }
  assert.equal(env.requests.length, before, 'no forged confirmation reaches SQL');
  for (const bad of [{ ...shown, confirmToken: 'cf_x' }, { ...shown, voucherCount: 3 }, { ...shown, rows: [shown.rows[0], { ...shown.rows[1], amount: 1 }] },
    { ...shown, duplicates: [{ sourceRow: 9, code: 'PCTHU01', voucherDate: '2026-11-20' }] },
    { ...shown, duplicates: [{ sourceRow: 2, code: 'PCTHU01', voucherDate: '2026-11-20', createdBy: 'Người khác' }] },
    { ...shown, duplicates: [{ sourceRow: 2, code: 'PCTHU01' }] }, { ...shown, totals: { ...totals, paid: 1 } },
    { ...shown, line: undefined }, { ...shown, line: line.replace('410.000', '400.000') }, { ...shown, line: line.replace('XT-ACDE34', 'XT-ACDE30') },
    { ...shown, line: line.replace('05/12/2026', '04/12/2026') }, { ...shown, line: line.replace(', kể cả 1 dòng nghi trùng', '') },
    { ...shown, line: line.replace('"ok"', '“ok”') }]) {
    const broken = setup(t, { action: keys, respond: () => ({ kind: 'preview', preview: bad }) });
    await assert.rejects(broken.broker.callTool(TOKEN, 'crm_action_run', { action, params }), { code: 'backend_unavailable' });
  }
  const tokenShaped = setup(t, { action: keys, respond: () => ({ kind: 'preview', preview: shown, basis: 'b'.repeat(32), resolved: {}, confirm: 'required' }) });
  await assert.rejects(tokenShaped.broker.callTool(TOKEN, 'crm_action_run', { action, params }), { code: 'backend_unavailable' });
});

// Đợt 4 (05/12/2026, TC2, TC5, TC10 ở tầng hợp đồng công cụ): dòng thu hồi (incomes) của bảng kê ⇒ phiếu THU trong cùng lệnh. Tổng lệch ⇒ hỏi
// lại đúng chỗ trước SQL; bản xem trước luôn có (không token), tách phiếu chi / phiếu thu / thực trả, connector dựng sẵn tin xem trước để gửi
// nguyên văn; khuôn lệch ⇒ backend_unavailable; biên nhận nêu riêng phiếu thu; expense.create không có đường nào nhận phiếu thu.
test('Đợt 4: dòng thu hồi của bảng kê thành phiếu thu sau bản xem trước; tổng lệch hỏi lại trước SQL; không đường phiếu thu nào khác', async t => {
  const action = 'expense.statement_create', orderId = id('7');
  const keys = ['income_expenses.statement_create', 'income_expenses.create', 'income_expenses.add_photo'];
  const items = [{ sourceRow: 1, content: 'Vệ sinh máy lạnh', buildingName: '201-95AB', amount: 160000 },
    { sourceRow: 2, content: 'Nạp gas máy lạnh', buildingName: 'Toà Thử', amount: 250000 }];
  const incomes = [{ sourceRow: 3, content: 'Thợ mua lại 2 máy lạnh cũ', buildingName: '301-95AB', amount: 300000 }];
  const photos = ['a', 'b'].map(digit => ({ photoRef: 'zimg_' + digit.repeat(32), sha256: digit.repeat(64), mime: 'image/jpeg', bytes: 100 }));
  const totals = { count: 2, expense: 410000, offset: -300000, paid: 110000 };
  const params = { orderId, items, incomes, photos, totals };
  const line = 'Trả lời "ok" vào tin này để lập 2 phiếu chi, tổng 410.000 đ và 1 phiếu thu, tổng 300.000 đ, thực trả 110.000 đ, ngày lập 05/12/2026, '
    + 'kể cả 1 dòng nghi trùng · mã XT-ACDE34';
  const rows = [{ sourceRow: 1, building: '95AB', room: '201', amount: 160000, content: 'Vệ sinh máy lạnh', category: 'Điện lạnh', cashbook: 'Sổ thử' },
    { sourceRow: 2, building: 'Toà Thử', amount: 250000, content: 'Nạp gas máy lạnh', category: 'Điện lạnh', cashbook: 'Sổ thử' }];
  const incomeRows = [{ sourceRow: 3, building: '95AB', room: '301', amount: 300000, content: 'Thợ mua lại 2 máy lạnh cũ', category: 'Bán đồ cũ', cashbook: 'Sổ thử' }];
  const shown = { voucherCount: 2, totals, voucherDate: '2026-12-05', rows, duplicates: [{ sourceRow: 3, code: 'PTTHU01', voucherDate: '2026-11-20' }],
    incomes: incomeRows, incomeTotal: 300000, incomeMode: 'create', line };
  const env = setup(t, { action: keys, respond: () => ({ kind: 'preview', preview: shown }) });
  // Đợt 3a: chỉ lỗi cấu trúc (số dòng trùng / lùi, quá 30 dòng, thực trả âm) bị hỏi lại trước SQL; số đọc lệch đi xuống SQL (bản xem trước).
  for (const [bad, detail] of [
    [{ ...params, incomes: [{ ...incomes[0], sourceRow: 2 }] }, /^Số thứ tự dòng \(sourceRow\) của các dòng thu hồi phải tăng dần/],
    [{ ...params, incomes: [{ ...incomes[0], amount: 150000 }, { ...incomes[0], sourceRow: 3, amount: 150000 }] }, /^Số thứ tự dòng \(sourceRow\)/],
    [{ ...params, incomes: Array.from({ length: 29 }, (_, i) => ({ ...incomes[0], sourceRow: 3 + i, amount: i ? 1 : 300000 - 28 })) },
      /^Bảng kê có 2 dòng chi và 29 dòng thu hồi; một lệnh tối đa 30 dòng/],
    // Review #588 Nit 2: thu hồi lớn hơn chi (thực trả âm) qua được khuôn tham số và bị từ chối với đúng lý do (không "Thiếu hoặc sai: totals.paid").
    [{ ...params, incomes: [{ ...incomes[0], amount: 500000 }], totals: { ...totals, offset: -500000, paid: -90000 } },
      /^Tổng thu hồi của bảng \(500\.000 đ\) lớn hơn tổng chi \(410\.000 đ\) nên thực trả âm; bot chỉ lập bảng kê có thực trả từ 0 đ trở lên\. Bảng này lập trên web/]]) {
    const out = await env.call({ action, params: bad });
    assert.deepEqual([out.outcome, out.reason], ['needs_input', 'invalid_params'], JSON.stringify(bad.incomes).slice(0, 80));
    assert.match(out.detail, detail);
  }
  // Không có cờ / trường nào để mô hình tự xác nhận dòng thu hồi; không có sổ / ngày / người nộp trên dòng thu hồi.
  for (const forged of [{ confirmed: true }, { cashbook: 'Sổ khác' }, { voucherDate: '2026-12-01' }, { payee: 'anh thợ' }, { type: 'INCOME' }]) {
    const refused = await env.call({ action, params: { ...params, incomes: [{ ...incomes[0], ...forged }] } });
    assert.equal(refused.outcome, 'needs_input', JSON.stringify(forged)); assert.match(refused.detail, /incomes#1/);
  }
  assert.equal(env.requests.length, 0, 'không lời gọi nào tới SQL');
  const out = await env.call({ action, params });
  assert.equal(env.requests.length, 1);
  assert.deepEqual([env.requests[0].phase, env.requests[0].requestId], ['auto', orderId]);
  // Dòng thu hồi chỉ tách mã phòng / toà, không nhận hạng mục dịch vụ mặc định (Điện lạnh) như dòng chi.
  assert.deepEqual(env.requests[0].params.incomes, [{ ...incomes[0], buildingName: '95AB', roomName: '301' }]);
  assert.deepEqual(Object.keys(out).sort(), ['action', 'applied', 'dongXacNhan', 'huongDan', 'outcome', 'preview', 'requestId', 'tinXemTruoc']);
  assert.deepEqual([out.outcome, out.applied, out.dongXacNhan], ['awaiting_reply', false, line]);
  assert.deepEqual(out.preview, { voucherCount: 2, incomeCount: 1, incomeMode: 'create', totals, incomeTotal: 300000, voucherDate: '2026-12-05',
    duplicates: shown.duplicates });
  assert.equal(out.tinXemTruoc, ['Xem trước bảng kê — CHƯA lập phiếu nào.', 'Phiếu chi: 2 phiếu, tổng 410.000 đ.',
    '- Dòng 1: Vệ sinh máy lạnh · 160.000 đ · 95AB / phòng 201 · hạng mục Điện lạnh · sổ Sổ thử',
    '- Dòng 2: Nạp gas máy lạnh · 250.000 đ · Toà Thử · hạng mục Điện lạnh · sổ Sổ thử',
    'Phiếu thu cho khoản thu hồi: 1 phiếu, tổng 300.000 đ.',
    '- Dòng 3: Thợ mua lại 2 máy lạnh cũ · 300.000 đ · 95AB / phòng 301 · hạng mục Bán đồ cũ · sổ Sổ thử',
    'Thực trả: 110.000 đ. Ngày lập: 05/12/2026.',
    'Nghi trùng phiếu đã có: dòng 3 (phiếu PTTHU01 lập 20/11/2026) — trả lời ok là vẫn lập cả các dòng này.', line].join('\n'));
  assert.equal(out.tinXemTruoc.split('\n').at(-1), out.dongXacNhan, 'dòng xác nhận đứng cuối tin');
  assert.match(out.huongDan, /tinXemTruoc chép NGUYÊN VĂN/);
  assert.equal(JSON.stringify(out).includes('confirmToken'), false);
  // Thiếu quyền lập phiếu thu ở sổ / toà ⇒ «ok» chỉ lập phiếu chi; tin xem trước nói rõ, dòng thu hồi không có hạng mục.
  const skippedLine = 'Trả lời "ok" vào tin này để lập 2 phiếu chi, tổng 410.000 đ, ngày lập 05/12/2026, 1 khoản thu hồi lập trên web · mã XT-ACDE34';
  const { category: _category, ...bare } = incomeRows[0];
  const skipped = { ...shown, duplicates: [], incomes: [bare], incomeMode: 'skipped', line: skippedLine };
  const lacking = await setup(t, { action: keys, respond: () => ({ kind: 'preview', preview: skipped }) }).call({ action, params });
  assert.equal(lacking.dongXacNhan, skippedLine);
  assert.match(lacking.tinXemTruoc, /\nKhoản thu hồi: 1 khoản, tổng 300\.000 đ \(không lập phiếu thu\)\.\n- Dòng 3: Thợ mua lại 2 máy lạnh cũ · 300\.000 đ · 95AB \/ phòng 301 · sổ Sổ thử\n/);
  assert.match(lacking.tinXemTruoc, /\n1 khoản thu hồi không lập được phiếu thu vì chưa có quyền lập phiếu thu ở sổ này; trả lời ok thì chỉ lập phiếu chi, khoản thu hồi cần lập trên web\.\nTrả lời "ok"/);
  // Khuôn lệch ⇒ backend_unavailable (không có tin xem trước nào).
  for (const bad of [{ ...shown, incomes: [{ ...incomeRows[0], amount: 290000 }] }, { ...shown, incomeTotal: 290000 }, { ...shown, incomeMode: 'web' },
    { ...shown, incomes: [bare] }, { ...skipped, incomes: incomeRows }, { ...shown, incomes: [] }, { ...shown, incomes: [{ ...incomeRows[0], sourceRow: 4 }] },
    { ...shown, line: line.replace(' và 1 phiếu thu, tổng 300.000 đ, thực trả 110.000 đ', '') }, { ...shown, line: line.replace('110.000', '410.000') },
    { ...skipped, line: skippedLine.replace(', 1 khoản thu hồi lập trên web', '') }, { ...skipped, duplicates: [{ sourceRow: 3 }] },
    { ...shown, incomes: [{ ...incomeRows[0], payer: 'anh thợ' }] }, (({ incomeMode: _m, ...rest }) => rest)(shown)]) {
    const broken = setup(t, { action: keys, respond: () => ({ kind: 'preview', preview: bad }) });
    await assert.rejects(broken.broker.callTool(TOKEN, 'crm_action_run', { action, params }), { code: 'backend_unavailable' }, JSON.stringify(bad).slice(0, 120));
  }
  // Số đọc lệch các dòng (thu hồi 290.000 mà offset −300.000; thực trả 120.000) ⇒ tới SQL; bản xem trước nêu đúng chỗ lệch.
  const gapParams = { ...params, totals: { ...totals, paid: 120000 } };
  const gapped = await setup(t, { action: keys, respond: () => ({ kind: 'preview', preview: { ...shown, totals: gapParams.totals } }) }).call({ action, params: gapParams });
  assert.match(gapped.tinXemTruoc, /\nSố trên bảng kê chưa khớp với các dòng: thực trả trên ảnh 120\.000 đ, theo các dòng 110\.000 đ\. Kiểm lại ảnh; trả lời ok là lập theo đúng các dòng trên\.\n/);
  const offParams = { ...params, incomes: [{ ...incomes[0], amount: 290000 }] };
  const offRows = { ...shown, incomes: [{ ...incomeRows[0], amount: 290000 }], incomeTotal: 290000,
    line: line.replace('tổng 300.000 đ, thực trả 110.000 đ', 'tổng 290.000 đ, thực trả 120.000 đ') };
  const off = await setup(t, { action: keys, respond: () => ({ kind: 'preview', preview: offRows }) }).call({ action, params: offParams });
  assert.match(off.tinXemTruoc, /chưa khớp với các dòng: khoản thu hồi trên ảnh 300\.000 đ, theo các dòng 290\.000 đ; thực trả trên ảnh 110\.000 đ, theo các dòng 120\.000 đ\./);
  // Kế hoạch không có dòng thu hồi mà SQL trả phần thu ⇒ khuôn lệch.
  const { incomes: _incomes, ...plainParams } = params;
  const plainTotals = { ...totals, offset: -300000 };
  const stray = setup(t, { action: keys, respond: () => ({ kind: 'preview', preview: shown }) });
  await assert.rejects(stray.broker.callTool(TOKEN, 'crm_action_run', { action, params: { ...plainParams, totals: plainTotals } }), { code: 'backend_unavailable' });
  // Hỏi lại hạng mục của dòng thu hồi: câu nêu đúng incomes#k; các dòng chi ở nhiều sổ ⇒ hỏi một sổ cho cả bảng.
  const ask = await setup(t, { action: keys, respond: () => ({ kind: 'needs_input', reason: 'name_unresolved', field: 'category', wanted: '',
    why: 'unspecified', candidates: [{ name: 'Bán đồ cũ' }, { name: 'Thu khác' }], more: false, item: 3 }) }).call({ action, params });
  assert.equal(ask.outcome, 'needs_input'); assert.match(ask.detail, /^Dòng thu hồi incomes#1: /);
  assert.deepEqual(ask.candidates, [{ name: 'Bán đồ cũ' }, { name: 'Thu khác' }]);
  // Review #588 Nit 1 (ca R4): hàm ghi web từ chối phiếu THU của dòng thu hồi (item = số dòng chi + k) ⇒ lỗi nêu "Dòng thu hồi incomes#k"
  // kèm incomeItem, không "Khoản 3" (bảng chỉ có 2 dòng chi); lỗi ở dòng chi vẫn "Khoản n" + item; lớp MCP chỉ cho qua đúng khuôn này.
  const refusedIncome = setup(t, { action: keys, respond: () => ({ kind: 'rejected', reason: 'crm_refused', item: 3 }) });
  await assert.rejects(refusedIncome.broker.callTool(TOKEN, 'crm_action_run', { action, params }), error => error.code === 'action_rejected' &&
    error.reason === 'crm_refused' && error.item === undefined && error.incomeItem === 1 && error.detail === `Dòng thu hồi incomes#1: ${ACTION_REASONS.crm_refused.text}`);
  const refusedExpense = setup(t, { action: keys, respond: () => ({ kind: 'rejected', reason: 'crm_refused', item: 2 }) });
  await assert.rejects(refusedExpense.broker.callTool(TOKEN, 'crm_action_run', { action, params }), error => error.code === 'action_rejected' &&
    error.item === 2 && error.incomeItem === undefined && error.detail === `Khoản 2: ${ACTION_REASONS.crm_refused.text}`);
  const lockedIncome = await setup(t, { action: keys, respond: () => ({ kind: 'rejected', reason: 'date_out_of_range', item: 3 }) }).call({ action, params });
  assert.deepEqual([lockedIncome.outcome, lockedIncome.detail], ['needs_input', `Dòng thu hồi incomes#1: ${ACTION_REASONS.date_out_of_range.text}`]);
  assert.equal(rejectedDetail('crm_refused', undefined, undefined, 2), `Dòng thu hồi incomes#2: ${ACTION_REASONS.crm_refused.text}`);
  assert.equal(rejectedDetail('crm_refused', 2, undefined, 31), `Khoản 2: ${ACTION_REASONS.crm_refused.text}`, 'incomeItem ngoài 1–30 bị bỏ');
  const books = await setup(t, { action: keys, respond: () => ({ kind: 'needs_input', reason: 'name_unresolved', field: 'cashbook', wanted: '',
    why: 'unspecified', candidates: [{ name: 'Sổ A' }, { name: 'Sổ B' }], more: false }) }).call({ action, params });
  assert.match(books.detail, /^Các dòng chi của bảng kê đang ở nhiều sổ quỹ \(Sổ A, Sổ B\) nên chưa biết lập phiếu thu .* cashbook đó trên MỌI dòng chi\.$/);
  // Biên nhận: phiếu thu tách riêng, đủ mã / trạng thái / hai ảnh; thiếu quyền ⇒ chỉ phiếu chi + câu nhắc lập trên web.
  const vouchers = [{ sourceRow: 1, amount: 160000, voucherId: id('5'), code: 'PC1', photoCount: 2, approvalStatus: 'APPROVED', postingStatus: 'POSTED' },
    { sourceRow: 2, amount: 250000, voucherId: id('6'), code: 'PC2', photoCount: 2, approvalStatus: 'UNAPPROVED', postingStatus: 'UNPOSTED' }];
  const incomeVouchers = [{ sourceRow: 3, amount: 300000, voucherId: id('8'), code: 'PT1', photoCount: 2, approvalStatus: 'APPROVED', postingStatus: 'POSTED' }];
  const result = { vouchers, voucherCount: 2, photoCount: 2, totals, uploadId: id('9'), incomeMode: 'create', incomeVouchers };
  const applied = await setup(t, { action: keys, respond: () => ({ kind: 'applied', result }) }).call({ action, params });
  assert.deepEqual([applied.outcome, applied.result.incomeMode, applied.result.incomeVouchers], ['applied', 'create', incomeVouchers]);
  assert.equal(applied.result.vouchers.length, 2);
  const onlyExpense = await setup(t, { action: keys, respond: () => ({ kind: 'applied', result: { vouchers, voucherCount: 2, photoCount: 2, totals,
    uploadId: id('9'), incomeMode: 'skipped', incomesSkipped: 1 } }) }).call({ action, params });
  assert.deepEqual([onlyExpense.result.incomeMode, onlyExpense.result.incomesSkipped, onlyExpense.result.incomeVouchers], ['skipped', 1, undefined]);
  assert.match(onlyExpense.result.ghiChu, /^1 khoản thu hồi chưa lập phiếu thu vì người gửi chưa có quyền lập phiếu thu ở sổ này; khoản thu hồi cần lập trên web\.$/);
  for (const bad of [{ ...result, incomeVouchers: [{ ...incomeVouchers[0], amount: 1 }] }, { ...result, incomeVouchers: [] },
    { ...result, incomeVouchers: [{ ...incomeVouchers[0], voucherId: id('5') }] }, { ...result, incomeMode: 'skipped' },
    (({ incomeMode: _m, incomeVouchers: _v, ...rest }) => rest)(result), { ...result, incomeVouchers: [{ ...incomeVouchers[0], photoCount: 1 }] }]) {
    const broken = setup(t, { action: keys, respond: (_req, hooks) => { hooks.onDispatch(); return { kind: 'applied', result: bad }; } });
    await assert.rejects(broken.broker.callTool(TOKEN, 'crm_action_run', { action, params }), { code: 'action_outcome_unknown', requestId: orderId });
  }
  // Lượt tra (crm_action_status) không có kế hoạch để so: số dòng phiếu thu không trùng dòng chi. Đợt 3a: số đọc trên ảnh (totals) có thể lệch các
  // phiếu khi người gửi đã «ok» bản xem trước nêu chỗ lệch ⇒ biên nhận không còn đòi khớp; tin kết quả nêu tổng theo các phiếu.
  assert.equal(statementReceipt(result).incomeVouchers.length, 1);
  assert.match(statementReceipt({ ...result, incomeVouchers: [{ ...incomeVouchers[0], amount: 299999 }] }).tinKetQua, /tổng 299\.999 đ; thực trả 110\.001 đ\./);
  assert.equal(statementReceipt(result).tinKetQua, ['Đã lập 2 phiếu chi, tổng 410.000 đ; 1 phiếu thu cho khoản thu hồi, tổng 300.000 đ; thực trả 110.000 đ.',
    'Đã chi: 1 phiếu; chưa chi, chờ duyệt: 1 phiếu.', 'Phiếu thu đã vào sổ: 1 phiếu.', 'Mỗi phiếu gắn 2 ảnh bảng kê.'].join('\n'));
  for (const bad of [{ ...result, incomeVouchers: [{ ...incomeVouchers[0], sourceRow: 2 }] }, { ...result, cashbooks: [] }, { ...result, askedRows: [3, 2] },
    { ...result, askedRows: [0] }, { ...result, totals: { ...totals, count: 0 } }]) {
    assert.throws(() => statementReceipt(bad), /invalid_expense_statement_receipt/, JSON.stringify(bad.incomeVouchers));
  }
  // TC10: expense.create không có tham số / trường nào cho phiếu thu — chặn trước SQL.
  const create = setup(t, { respond: assert.fail });
  for (const forged of [{ items: [ITEM], incomes }, { items: [{ ...ITEM, type: 'INCOME' }] }, { items: [{ ...ITEM, incomeExpenseType: 'income' }] }]) {
    const refused = await create.call({ action: 'expense.create', params: forged });
    assert.deepEqual([refused.outcome, refused.reason], ['needs_input', 'invalid_params'], JSON.stringify(forged).slice(0, 80));
  }
  assert.equal(create.requests.length, 0);
});

// 04/12/2026 (bot lấy ngày làm dịch vụ trên ảnh làm ngày phiếu, báo sai "kỳ tháng 11 đã chốt"): ngày lập / kỳ chỉ ở cấp bảng; khoá kỳ theo số dòng và
// ngày chung mà tin lệnh không nói tới mô hình thành câu tiếng Việt đủ dữ kiện; dữ kiện lệch khuôn ⇒ backend_unavailable.
test('bảng kê: không nhận ngày / kỳ theo dòng; ngày chung chuyển nguyên; khoá kỳ và ngày không nói thành câu đủ dữ kiện', async t => {
  const action = 'expense.statement_create', orderId = id('7');
  const keys = ['income_expenses.statement_create', 'income_expenses.create', 'income_expenses.add_photo'];
  const item = { sourceRow: 3, content: 'Vệ sinh máy lạnh ngày 12/10', buildingName: '201-95AB', amount: 160000 };
  const photos = ['a', 'b'].map(digit => ({ photoRef: 'zimg_' + digit.repeat(32), sha256: digit.repeat(64), mime: 'image/jpeg', bytes: 100 }));
  const params = { orderId, items: [item], photos, totals: { count: 1, expense: item.amount, offset: 0, paid: item.amount } };
  const refusing = setup(t, { action: keys, respond: assert.fail });
  for (const extra of [{ voucherDate: '2026-10-12' }, { period: '2026-10' }, { voucherDatePhrase: 'hôm qua' }]) {
    const refused = await refusing.call({ action, params: { ...params, items: [{ ...item, ...extra }] } });
    assert.equal(refused.outcome, 'needs_input', JSON.stringify(extra)); assert.match(refused.detail, /items#1/);
  }
  assert.equal(refusing.requests.length, 0);
  const locked = setup(t, { action: keys, respond: () => ({ kind: 'rejected', reason: 'period_locked',
    facts: { lock: 'profit', unit: 'row', month: '2026-10', building: '95AB', rows: '2-3, 5', otherRows: '9' } }) });
  await assert.rejects(locked.broker.callTool(TOKEN, 'crm_action_run', { action, params: { ...params, voucherDate: '2026-10-12', period: '2026-10' } }), error =>
    error.code === 'action_rejected' && error.reason === 'period_locked' && error.detail === 'Không ghi được. Dòng 2–3, 5 (số dòng bảng kê): ngày phiếu rơi vào '
      + 'tháng 10/2026 của toà 95AB, tháng này đã chốt lợi nhuận. Dòng 9 cũng rơi vào kỳ hoặc sổ đã chốt (khác tháng, toà hoặc sổ). Cách xử lý: lập lại với ngày '
      + 'hôm nay (ngày làm việc ghi vào nội dung), hoặc nhờ chủ công ty mở khoá tháng ở tab Chốt LN.');
  assert.deepEqual([locked.requests[0].params.voucherDate, locked.requests[0].params.period], ['2026-10-12', '2026-10']);
  const unsaid = setup(t, { action: keys, respond: () => ({ kind: 'rejected', reason: 'invalid_params', facts: { field: 'voucherDate', why: 'not_said' } }) });
  const asked = await unsaid.call({ action, params: { ...params, voucherDate: '2026-10-12' } });
  assert.deepEqual([asked.outcome, asked.applied], ['needs_input', false]);
  // 05/12/2026: câu nêu đúng các cụm SQL nhận và một câu mẫu để hỏi lại; ngày / kỳ sau hôm nay có câu riêng.
  assert.match(asked.detail, /^Bảng kê chỉ nhận ngày lập chung \(voucherDate\) khi chính tin lệnh của người dùng nêu ngày ngay sau "ngày lập", [^\n]*"lấy ngày" \(vd "ngày lập 03\/12", "lập ngày hôm qua"\); ngày làm dịch vụ, ngày in trên ảnh chứng từ không tính\.[^\n]*vd "lập lại, ngày lập 03\/12"\.$/);
  for (const [facts, start] of [[{ field: 'period', why: 'not_said' }, /^Bảng kê chỉ nhận kỳ chung \(period\) khi chính tin lệnh của người dùng nêu kỳ ngay sau "kỳ tháng", [^\n]*vd "lập lại, kỳ tháng 11"\.$/],
    [{ field: 'voucherDate', why: 'future' }, /^Ngày lập chung \(voucherDate\) không được sau hôm nay \(giờ Việt Nam\)/], [{ field: 'period', why: 'future' }, /^Kỳ chung \(period\) không được sau hôm nay/],
    // 05/12/2026 (Đợt 3): ngày / kỳ lùi quá 12 tháng có câu riêng.
    [{ field: 'voucherDate', why: 'too_old' }, /^Ngày lập chung \(voucherDate\) lùi quá 12 tháng so với hôm nay \(giờ Việt Nam\) nên không nhận\./],
    [{ field: 'period', why: 'too_old' }, /^Kỳ chung \(period\) lùi quá 12 tháng/]]) {
    const other = setup(t, { action: keys, respond: () => ({ kind: 'rejected', reason: 'invalid_params', facts }) });
    const out = await other.call({ action, params: { ...params, [facts.field]: facts.field === 'period' ? '2026-10' : '2026-10-12' } });
    assert.equal(out.outcome, 'needs_input', JSON.stringify(facts)); assert.match(out.detail, start);
  }
  const forged = setup(t, { action: keys, respond: () => ({ kind: 'rejected', reason: 'period_locked',
    facts: { lock: 'profit', unit: 'row', month: '2026-10', building: '95AB', rows: 'tok-PRIVATE' } }) });
  await assert.rejects(forged.broker.callTool(TOKEN, 'crm_action_run', { action, params }), { code: 'backend_unavailable' });
});

test('danh mục Thu chi: thao tác thu chi và RPC gắn ảnh, khoá trong hợp đồng; lô 1–30 khoản với khuôn từng trường', () => {
  assert.deepEqual(EXPENSE_ACTIONS.map(action => [action.id, action.key, action.class, action.rpc]),
    [['expense.create', 'income_expenses.create', 'money', EXPENSE_RPC], ['expense.note', 'income_expenses.create', 'reversible', EXPENSE_RPC],
      ['expense.edit', 'income_expenses.edit', 'money', EXPENSE_RPC], ['expense.cancel', 'income_expenses.cancel', 'irreversible', EXPENSE_RPC],
      ['expense.approve', 'income_expenses.approve_vouchers', 'money', EXPENSE_RPC],
      ['expense.add_photo', 'income_expenses.add_photo', 'reversible', 'hermes_expense_photo_write_v1'],
      ['expense.attach_photos', 'income_expenses.add_photo', 'reversible', 'hermes_voucher_photo_batch_v1'],
      ['expense.statement_create', 'income_expenses.statement_create', 'money', 'hermes_expense_statement_v1'],
      // Review #612 Q1: huỷ cả đợt dùng khoá huỷ phiếu (như expense.cancel).
      ['expense.statement_cancel', 'income_expenses.cancel', 'irreversible', 'hermes_expense_statement_cancel_v1']]);
  for (const action of EXPENSE_ACTIONS) assert.ok(HERMES_ACTION_CAPABILITIES.includes(action.key), action.key);
  const catalog = expenseCatalog();
  assert.deepEqual([...catalog.keys], ['income_expenses.add_photo', 'income_expenses.approve_vouchers', 'income_expenses.cancel', EXPENSE_CREATE_KEY, 'income_expenses.edit', 'income_expenses.statement_create']);
  const [create, note] = catalog.listing({ action: [EXPENSE_CREATE_KEY] });
  assert.deepEqual([create.confirm, note.confirm], ['always', 'if_required']);
  assert.deepEqual(Object.keys(create.params.items.item.fields), ['buildingName', 'roomName', 'amount', 'content', 'category', 'payee', 'voucherDate', 'voucherDatePhrase', 'period', 'cashbook']);
  assert.deepEqual(Object.entries(create.params.items.item.fields).filter(([, spec]) => spec.required).map(([name]) => name), ['buildingName', 'amount', 'content']);
  assert.equal(create.params.items.max, 30);
  for (const size of [5, 6, 23, 30]) {
    const items = Array.from({ length: size }, (_, index) => ({ ...ITEM, content: `khoản ${index + 1}` }));
    assert.deepEqual(validateActionParams(EXPENSE_CREATE, { items }), { ok: true, value: { items } });
  }
  assert.deepEqual(validateActionParams(EXPENSE_CREATE, { items: [{ ...ITEM, amount: '350000', voucher_date: '2026-10-21', period: '2026-10' }] }),
    { ok: true, value: { items: [{ ...ITEM, voucherDate: '2026-10-21', period: '2026-10' }] } });
  for (const items of [[], Array.from({ length: 31 }, () => ITEM), [{ ...ITEM, amount: 0 }], [{ ...ITEM, content: '' }], [{ ...ITEM, voucherDate: '21/10/2026' }],
    [{ ...ITEM, period: '2026-13' }], [{ ...ITEM, cashbookId: id('3') }], [{ ...ITEM, buildingName: 'A\nB' }]])
    assert.equal(validateActionParams(EXPENSE_CREATE, { items }).ok, false, JSON.stringify(items).slice(0, 80));
  assert.equal(validateActionParams(EXPENSE_NOTE, { voucherCode: 'PC2610001', note: 'đã lấy hoá đơn đỏ' }).ok, true);
  assert.equal(validateActionParams(EXPENSE_NOTE, { voucherCode: 'PC2610001', note: 'x'.repeat(1001) }).ok, false);
  assert.throws(() => createActionCatalog(EXPENSE_ACTIONS, { keys: ['income_expenses.edit'] }), /invalid_action_catalog/, 'khoá phải nằm trong tập được nhận');
});

test('Mốc 4: expense.edit / expense.cancel chỉ dùng khuôn đã có; mỗi khoá chỉ hiện thao tác của nó; huỷ bắt lý do 8–1000', () => {
  const catalog = expenseCatalog();
  const kindsOf = spec => spec.kind === 'list' ? [spec.kind, ...kindsOf(spec.item)] : spec.kind === 'record' ? [spec.kind, ...Object.values(spec.fields).flatMap(kindsOf)] : [spec.kind];
  const used = new Set([EXPENSE_CREATE, EXPENSE_NOTE].flatMap(action => Object.values(action.params).flatMap(kindsOf)));
  for (const action of [EXPENSE_EDIT, EXPENSE_CANCEL])
    for (const [name, spec] of Object.entries(action.params)) assert.ok(used.has(spec.kind), `${action.id}.${name}: khuôn ${spec.kind} mới`);
  // Review #612 Q1: khoá huỷ phiếu cũng là khoá của huỷ cả đợt bảng kê (danh mục tĩnh); runtime còn đòi bộ khoá lập bảng kê mới hiện thao tác này
  // (expense-statement-cancel.test.mjs).
  assert.deepEqual(catalog.listing({ action: ['income_expenses.cancel'] }).map(item => [item.action, item.confirm]),
    [['expense.cancel', 'always'], ['expense.statement_cancel', 'always']]);
  const [edit] = catalog.listing({ action: ['income_expenses.edit'] });
  assert.deepEqual([edit.action, edit.confirm, Object.entries(edit.params).filter(([, spec]) => spec.required).map(([name]) => name)],
    ['expense.edit', 'always', ['voucherCode']]);
  assert.deepEqual(validateActionParams(EXPENSE_EDIT, { voucher_code: 'PC2610001', amount: '450000', reason: 'ghi nhầm số tiền' }),
    { ok: true, value: { voucherCode: 'PC2610001', amount: 450_000, reason: 'ghi nhầm số tiền' } });
  for (const params of [{}, { voucherCode: 'PC2610001', reason: 'ngắn' }, { voucherCode: 'PC2610001', amount: 0 }, { voucherCode: 'PC2610001', period: '2026-10' },
    { voucherCode: 'PC2610001', voucherDate: '22/10/2026' }])
    assert.equal(validateActionParams(EXPENSE_EDIT, params).ok, false, JSON.stringify(params));
  assert.equal(validateActionParams(EXPENSE_CANCEL, { voucherCode: 'PC2610001', reason: 'lập trùng phiếu' }).ok, true);
  for (const params of [{ voucherCode: 'PC2610001' }, { voucherCode: 'PC2610001', reason: 'trùng' }, { voucherCode: 'PC2610001', reason: 'x'.repeat(1001) }])
    assert.equal(validateActionParams(EXPENSE_CANCEL, params).ok, false, JSON.stringify(params).slice(0, 60));
});

// Một đường thu chi (25/12/2026): phiếu chi chỉ còn Chưa chi / Đã chi, expense.approve là CHI. Các câu trả lời giả dưới đây chép khuôn của
// 20261224204939_hermes_theo_mot_duong.sql (công tắc BẬT); ca «không nêu gì mới» giữ đúng lời gọi của bản trước cho máy chủ cũ / công tắc TẮT.
const PAY_KEY = 'income_expenses.approve_vouchers';
const PAY_RESOLVED = { vouchers: [{ voucherId: id('7'), voucherCode: 'PC2612001', buildingId: id('f'), approvalVersion: 0, postingVersion: 0, plan: 'pay' },
  { voucherId: id('8'), voucherCode: 'PC2612002', buildingId: id('f'), approvalVersion: 0, postingVersion: 0, plan: 'skip', skip: 'evidence_required' }],
cashbookId: id('3'), cashbookName: 'Sổ thử A' };
const PAY_PREVIEW = { kind: 'preview', preview: { summary: 'CHI 1 phiếu từ sổ Sổ thử A, tổng 220.000đ; không chi 1 phiếu.', cashbook: 'Sổ thử A', items: [
  { stt: 1, code: 'PC2612001', plan: 'CHI 220.000đ từ sổ Sổ thử A' }, { stt: 2, code: 'PC2612002', plan: 'không chi: thiếu ảnh chứng từ — gửi kèm ảnh rồi chi lại' }] },
basis: 'e'.repeat(32), resolved: PAY_RESOLVED, confirm: 'required', warnings: ['1 phiếu không chi được — xem cột plan của từng phiếu'] };

test('một đường thu chi: expense.approve là CHI — nhận cashbook, photos; không nêu thì lời gọi y như bản trước', async t => {
  const [approve] = expenseCatalog().listing({ action: [PAY_KEY] });
  assert.match(approve.title, /^Chi phiếu CHI: tiền ra khỏi sổ/); assert.doesNotMatch(approve.title, /duyệt/i);
  assert.deepEqual(Object.entries(approve.params).map(([name, spec]) => [name, spec.required === true]),
    [['voucherCodes', true], ['cashbook', false], ['photos', false], ['post', false], ['buildingName', false]]);
  assert.match(EXPENSE_EDIT.title, /^Sửa phiếu CHI chưa chi /); assert.match(EXPENSE_CANCEL.title, /đã chi ⇒ tiền trả lại sổ/);
  for (const [reason, pattern] of [['evidence_required', /chưa có ảnh chứng từ nên chưa chi được; gắn ảnh vào phiếu/], ['not_pending', /^Phiếu đã chi, đã huỷ/],
    ['system_voucher', /sửa\/huỷ\/chi ở màn gốc/]]) assert.match(ACTION_REASONS[reason].text, pattern, reason);
  const env = setup(t, { action: [PAY_KEY], respond: () => PAY_PREVIEW });
  for (const extra of [{}, { cashbook: '', photos: null, post: null }]) {
    assert.equal((await env.call({ action: 'expense.approve', params: { voucherCodes: ['PC2612001'], ...extra } })).outcome, 'confirmation_required');
    assert.deepEqual(env.requests.at(-1).params, { voucherCodes: ['PC2612001'] }, 'khoá người dùng không nêu thì không gửi xuống máy chủ');
  }
  // Nêu sổ ⇒ gửi đúng chữ người dùng nói; «ok» gửi lại đúng bản đã giải; kết quả từng phiếu (paid / rejected / state_changed) tới nguyên vẹn.
  const result = { items: [{ code: 'PC2612001', outcome: 'paid', statusText: 'Đã chi từ sổ Sổ thử A; lưu ý: Khoản chi từ mức 200.000 đ trở lên.' },
    { code: 'PC2612002', outcome: 'rejected', reason: 'evidence_required', statusText: 'Không chi: thiếu ảnh chứng từ — gửi kèm ảnh rồi chi lại' },
    { code: 'PC2612003', outcome: 'state_changed', statusText: 'Phiếu vừa đổi sau bản xem trước — xem trước lại' }],
  cashbook: 'Sổ thử A', totalPosted: 220_000, totalPostedText: '220.000đ' };
  const pay = setup(t, { action: [PAY_KEY], respond: request => request.phase === 'apply' ? { kind: 'applied', result, link: '/income-expense' } : PAY_PREVIEW });
  const params = { voucherCodes: ['PC2612001', 'PC2612002', 'PC2612003'], cashbook: 'sổ thử a' };
  const first = await pay.call({ action: 'expense.approve', params });
  assert.deepEqual([first.preview.cashbook, first.warnings], ['Sổ thử A', PAY_PREVIEW.warnings]);
  const done = await pay.call({ action: 'expense.approve', confirmToken: first.confirmToken });
  assert.deepEqual(pay.requests.at(-1), { op: 'run', action: 'expense.approve', phase: 'apply', requestId: first.requestId, params, resolved: PAY_RESOLVED, basis: 'e'.repeat(32) });
  assert.deepEqual([done.outcome, done.result], ['applied', result]);
});

test('một đường thu chi: giữ nhiều sổ / nêu sổ không khớp ⇒ hỏi chi từ sổ nào kèm các sổ đang giữ; mơ hồ sổ của thao tác khác giữ câu cũ', async t => {
  const ask = outcome => setup(t, { action: [PAY_KEY, 'income_expenses.edit'], respond: () => ({ kind: 'needs_input', reason: 'name_unresolved', field: 'cashbook', ...outcome }) });
  const candidates = [{ name: 'Sổ thử A' }, { name: 'Sổ thử B' }];
  const tail = '. Chưa chi phiếu nào. Hỏi người dùng chi từ sổ nào, không tự chọn, rồi gọi lại với cashbook là sổ đó (các tham số khác giữ nguyên).';
  const params = { voucherCodes: ['PC2612001'] };
  for (const [outcome, lead] of [
    [{ wanted: '', why: 'unspecified', candidates, more: false }, 'Anh/chị đang giữ nhiều sổ quỹ: Sổ thử A, Sổ thử B'],
    [{ wanted: '', why: 'unspecified', candidates, more: true }, 'Anh/chị đang giữ nhiều sổ quỹ: Sổ thử A, Sổ thử B, …'],
    [{ wanted: 'Quỹ lạ', why: 'not_visible', candidates, more: false }, 'Trong các sổ quỹ anh/chị đang giữ không có “Quỹ lạ”; đang giữ: Sổ thử A, Sổ thử B'],
    [{ wanted: 'thử', why: 'ambiguous', candidates, more: false }, '“thử” khớp nhiều sổ quỹ anh/chị đang giữ: Sổ thử A, Sổ thử B'],
    // Tên sổ chỉ toàn dấu câu: SQL coi như chưa nêu nhưng nhắc lại nguyên chuỗi.
    [{ wanted: '---', why: 'unspecified', candidates, more: false }, 'Anh/chị đang giữ nhiều sổ quỹ: Sổ thử A, Sổ thử B']]) {
    const asked = await ask(outcome).call({ action: 'expense.approve', params });
    assert.deepEqual([asked.outcome, asked.applied, asked.reason, asked.candidates, asked.detail], ['needs_input', false, 'name_unresolved', candidates, lead + tail]);
  }
  // Khuôn lệch vẫn bị từ chối: thiếu wanted ở dạng không khớp, hoặc "chưa nêu" kèm chữ ở trường / thao tác khác.
  await assert.rejects(ask({ wanted: '', why: 'not_visible', candidates }).broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.approve', params }), { code: 'backend_unavailable' });
  const edit = { voucherCode: 'PC2612001', cashbook: 'thử', reason: 'đổi sang sổ khác' };
  await assert.rejects(ask({ wanted: '---', why: 'unspecified', candidates }).broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.edit', params: edit }), { code: 'backend_unavailable' });
  const other = await ask({ wanted: 'thử', why: 'ambiguous', candidates }).call({ action: 'expense.edit', params: edit });
  assert.match(other.detail, /^Sổ quỹ 'thử' khớp nhiều: Sổ thử A, Sổ thử B — hỏi người dùng nêu rõ\.$/);
});

test('một đường thu chi: máy chủ trả invalid_params cho expense.approve ⇒ câu nói đúng việc phải làm, không phải lỗi', async t => {
  const refuse = () => setup(t, { action: [PAY_KEY, 'income_expenses.add_photo', 'income_expenses.edit'], respond: () => ({ kind: 'rejected', reason: 'invalid_params' }) });
  // post=false khi không còn bước duyệt riêng: ý định đổi ⇒ hỏi người dùng, không tự bỏ post rồi chi.
  const only = await refuse().call({ action: 'expense.approve', params: { voucherCodes: ['PC2612001'], post: false } });
  assert.deepEqual([only.outcome, only.applied, only.reason], ['needs_input', false, 'invalid_params']);
  assert.match(only.detail, /^Phiếu chi không còn bước duyệt riêng, chỉ có Chưa chi và Đã chi; chưa đổi phiếu nào\. Hỏi người dùng có chi luôn không: có thì gọi lại bỏ post/);
  // Chưa nhận ảnh kèm lúc chi (công tắc TẮT / máy chủ bản cũ): chỉ đường gắn ảnh trước.
  const image = { photoRef: 'zimg_' + 'a'.repeat(32), sha256: 'a'.repeat(64), mime: 'image/jpeg', bytes: 100 };
  const photos = await refuse().call({ action: 'expense.approve', params: { voucherCodes: ['PC2612001'], photos: [image] } });
  assert.match(photos.detail, /^CRM chưa nhận ảnh kèm lúc chi; chưa chi phiếu nào, chưa gắn ảnh nào\. Gắn ảnh vào phiếu bằng expense\.attach_photos rồi gọi lại expense\.approve không kèm photos$/);
  assert.notEqual(only.huongDan, photos.huongDan, 'một câu hỏi người dùng, một câu tự sửa rồi gọi lại');
  // Tham số khác, thao tác khác: câu tĩnh như cũ.
  for (const args of [{ action: 'expense.approve', params: { voucherCodes: ['PC2612001'] } },
    { action: 'expense.edit', params: { voucherCode: 'PC2612001', amount: 1000, reason: 'ghi nhầm số tiền' } }])
    assert.equal((await refuse().call(args)).detail, ACTION_REASONS.invalid_params.text, args.action);
});

test('một đường thu chi: tin kết quả bảng kê nói Đã chi / chưa chi và nêu cảnh báo vượt mức; cảnh báo sai khuôn chỉ bị bỏ', () => {
  const row = (n, extra) => ({ sourceRow: n, amount: 100_000 * n, voucherId: id(String(n)), code: `PC261200${n}`, photoCount: 1, approvalStatus: 'APPROVED', postingStatus: 'POSTED', ...extra });
  const result = { vouchers: [row(1), row(2)], voucherCount: 2, photoCount: 1, totals: { count: 2 }, batchCode: 'BK-AC34MN' };
  const lines = receipt => receipt.tinKetQua.split('\n');
  assert.equal(lines(statementReceipt(result))[1], 'Đã chi: 2 phiếu.');
  assert.equal(statementReceipt(result).warnings, undefined);
  const text = 'Khoản chi từ mức 200.000 đ trở lên.';
  const warned = statementReceipt({ ...result, warnings: [{ text, codes: ['PC2612002'] }] });
  assert.deepEqual(warned.warnings, [{ text, codes: ['PC2612002'] }]);
  // Dòng cuối vẫn là dòng huỷ đợt (worker đọc đúng dòng này), cảnh báo đứng ngay trước.
  assert.deepEqual(lines(warned).slice(-2), [`Lưu ý: ${text} Phiếu: PC2612002.`, 'Muốn huỷ cả đợt này thì trả lời "huỷ đợt" vào tin này · mã BK-AC34MN']);
  for (const bad of ['x', [{ text, codes: ['PC-LẠ'] }], [{ text, codes: [] }], [{ text: 'a\nb', codes: ['PC2612002'] }], [{ text, codes: ['PC2612002'], more: 1 }], [null]])
    assert.deepEqual(statementReceipt({ ...result, warnings: bad }), statementReceipt(result), JSON.stringify(bad));
  assert.equal(lines(statementReceipt({ ...result, vouchers: [row(1), row(2, { postingStatus: 'UNPOSTED' })] }))[1], 'Đã chi: 1 phiếu; chưa chi, đã duyệt: 1 phiếu.');
});

test('Mốc 5: expense.approve — khoá riêng approve_vouchers, lô 1–10 mã, post tuỳ chọn; luôn xem trước, lượt 2 gửi đúng bản đã giải', async t => {
  const catalog = expenseCatalog();
  const [approve] = catalog.listing({ action: ['income_expenses.approve_vouchers'] });
  assert.deepEqual([approve.action, approve.confirm, approve.params.voucherCodes.max, Object.entries(approve.params).filter(([, spec]) => spec.required).map(([name]) => name)],
    ['expense.approve', 'always', EXPENSE_APPROVE_MAX, ['voucherCodes']]);
  assert.deepEqual(catalog.listing({ action: ['income_expenses.approve'] }), [], 'quyền CRM income_expenses.approve không phải khoá Hermes');
  assert.deepEqual(validateActionParams(EXPENSE_APPROVE, { voucher_codes: ['PC2610001', 'PC2610002'], post: 'false' }),
    { ok: true, value: { voucherCodes: ['PC2610001', 'PC2610002'], post: false } });
  for (const params of [{}, { voucherCodes: [] }, { voucherCodes: Array.from({ length: 11 }, (_, i) => `PC26100${10 + i}`) }, { voucherCodes: ['PC2610001'], post: 'có' },
    { voucherCodes: 'PC2610001' }, { voucherCodes: ['A\nB'] }])
    assert.equal(validateActionParams(EXPENSE_APPROVE, params).ok, false, JSON.stringify(params).slice(0, 60));
  const resolved = { vouchers: [{ voucherId: id('7'), voucherCode: 'PC2610001', buildingId: id('f'), approvalVersion: 0, postingVersion: 0, plan: 'approve_post', note: null, skip: null }] };
  const env = setup(t, { action: ['income_expenses.approve_vouchers'], respond: request => request.phase === 'apply'
    ? { kind: 'applied', result: { items: [{ code: 'PC2610001', outcome: 'approved_posted', reason: null, statusText: 'Đã duyệt và CHI khỏi sổ' }], totalPosted: 350_000, totalPostedText: '350.000đ' },
      link: `/income-expense/voucher/${id('7')}` }
    : { kind: 'preview', preview: { summary: 'Duyệt 1 phiếu: duyệt + CHI 1 phiếu, tổng 350.000đ.' }, basis: 'd'.repeat(32), resolved, confirm: 'not_required' } });
  const params = { voucherCodes: ['PC2610001'] };
  const first = await env.call({ action: 'expense.approve', params });
  assert.deepEqual([first.outcome, env.requests.at(-1).phase], ['confirmation_required', 'preview']);
  const applied = await env.call({ action: 'expense.approve', params, requestId: first.requestId, confirmToken: first.confirmToken });
  assert.equal(applied.outcome, 'applied');
  assert.deepEqual(env.requests.at(-1), { op: 'run', action: 'expense.approve', phase: 'apply', requestId: first.requestId, params, resolved, basis: 'd'.repeat(32) });
  // Phiếu thứ hai trong lô bị từ chối ⇒ "Khoản 2: …".
  const batch = setup(t, { action: ['income_expenses.approve_vouchers'], respond: () => ({ kind: 'rejected', reason: 'not_pending', item: 2 }) });
  await assert.rejects(batch.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.approve', params: { voucherCodes: ['PC2610001', 'PC2610002'] } }),
    error => error.code === 'action_rejected' && error.reason === 'not_pending' && error.detail === `Khoản 2: ${ACTION_REASONS.not_pending.text}`);
  // Kết nối chỉ giữ khoá lập phiếu ⇒ không chi được.
  const createOnly = setup(t, { respond: () => preview() });
  await assert.rejects(createOnly.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.approve', params }),
    error => error.code === 'action_rejected' && error.reason === 'action_disabled');
});

test('Mốc 4: sửa/huỷ luôn xem trước (money/irreversible) kể cả khi SQL nói không cần; lượt 2 gửi đúng bản đã giải', async t => {
  const resolved = { voucherId: id('7'), voucherCode: 'PC2610001', buildingId: id('f') };
  const env = setup(t, { action: ['income_expenses.edit', 'income_expenses.cancel'], respond: request => request.phase === 'apply'
    ? { kind: 'applied', result: { code: 'PC2610001', cancellationKind: 'CANCELLED_AFTER_POSTING', statusText: 'Đã huỷ' }, link: `/income-expense/voucher/${id('7')}` }
    : { kind: 'preview', preview: { summary: 'Huỷ phiếu PC2610001', willBe: 'ĐÃ VÀO SỔ … KHÔNG khôi phục được' }, basis: 'c'.repeat(32), resolved, confirm: 'not_required' } });
  for (const [action, params] of [['expense.edit', { voucherCode: 'PC2610001', amount: 450_000, reason: 'ghi nhầm số tiền' }],
    ['expense.cancel', { voucherCode: 'PC2610001', reason: 'lập trùng phiếu' }]]) {
    const first = await env.call({ action, params });
    assert.deepEqual([first.outcome, env.requests.at(-1).phase], ['confirmation_required', 'preview'], action);
    // expense.cancel không lùi được ⇒ lượt xác nhận kèm consentText (lượt 12 Hợp đồng, rào đồng ý); expense.edit (money) không cần.
    const applied = await env.call({ action, params, requestId: first.requestId, confirmToken: first.confirmToken, ...(action === 'expense.cancel' ? { consentText: 'ok huỷ đi' } : {}) });
    assert.equal(applied.outcome, 'applied');
    assert.deepEqual(env.requests.at(-1), { op: 'run', action, phase: 'apply', requestId: first.requestId, params, resolved, basis: 'c'.repeat(32) });
  }
  // Kết nối chỉ giữ khoá huỷ ⇒ không chạy được sửa.
  const cancelOnly = setup(t, { action: ['income_expenses.cancel'], respond: () => preview() });
  await assert.rejects(cancelOnly.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.edit', params: { voucherCode: 'PC2610001', amount: 1000 } }),
    error => error.code === 'action_rejected' && error.reason === 'action_disabled');
});

test('Mốc 4 (review): lô bị từ chối nói khoản số mấy — lỗi kèm item + "Khoản N: …", lý do dạng hỏi lại cũng vậy; item sai khuôn ⇒ backend_unavailable', async t => {
  let outcome;
  const env = setup(t, { respond: () => outcome });
  const params = { items: [ITEM, { ...ITEM, content: 'khoản hai' }] };
  outcome = { kind: 'rejected', reason: 'period_locked', item: 2 };
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', params }), error => error.code === 'action_rejected' &&
    error.reason === 'period_locked' && error.item === 2 && error.detail === `Khoản 2: ${ACTION_REASONS.period_locked.text}`);
  outcome = { kind: 'rejected', reason: 'date_out_of_range', item: 2 };
  const asked = await env.call({ action: 'expense.create', params });
  assert.deepEqual([asked.outcome, asked.reason, asked.detail], ['needs_input', 'date_out_of_range', `Khoản 2: ${ACTION_REASONS.date_out_of_range.text}`]);
  // Bảng kê Đợt 4 (review #588 Nit 1): "Dòng thu hồi incomes#k" chỉ dành cho expense.statement_create; expense.create báo item lớn hơn
  // số dòng vẫn là "Khoản N" / "Mục #N", không incomeItem.
  outcome = { kind: 'rejected', reason: 'period_locked', item: 3 };
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', params }), error => error.code === 'action_rejected' &&
    error.item === 3 && error.incomeItem === undefined && error.detail === `Khoản 3: ${ACTION_REASONS.period_locked.text}`);
  outcome = { kind: 'needs_input', reason: 'name_unresolved', field: 'category', wanted: 'A', why: 'not_visible', candidates: [], more: false, item: 3 };
  assert.match((await env.call({ action: 'expense.create', params })).detail, /^Mục #3: /);
  const fullBatch = { items: Array.from({ length: 30 }, () => ITEM) };
  outcome = { kind: 'rejected', reason: 'period_locked', item: 30 };
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', params: fullBatch }), error => error.item === 30 &&
    error.code === 'action_rejected' && error.detail === `Khoản 30: ${ACTION_REASONS.period_locked.text}`);
  outcome = { kind: 'needs_input', reason: 'name_unresolved', field: 'category', wanted: 'A', why: 'not_visible', candidates: [], more: false, item: 30 };
  assert.match((await env.call({ action: 'expense.create', params: fullBatch })).detail, /^Mục #30: /);
  for (const item of [0, 31, '2', 1.5, null]) {
    outcome = { kind: 'rejected', reason: 'period_locked', item };
    await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', params }), error => error.code === 'backend_unavailable', String(item));
  }
  outcome = { kind: 'rejected', reason: 'period_locked', item: 2, detail: 'chuỗi tự do' };
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', params }), error => error.code === 'backend_unavailable');
});

test('expense.create: luôn xem trước (sàn money) kể cả khi SQL nói không cần; một token cho cả lô; lượt 2 gửi đúng bản đã giải', async t => {
  const env = setup(t, { respond: request => request.phase === 'apply'
    ? { kind: 'applied', result: { vouchers: [{ code: 'PC2610001', statusText: 'Đã duyệt và CHI khỏi sổ' }] }, link: '/income-expense' }
    : preview('not_required') });
  const params = { items: [ITEM, { ...ITEM, buildingName: '44TL', amount: 450_000, content: 'điện lạnh' }] };
  const first = await env.call({ action: 'expense.create', params });
  assert.deepEqual([first.outcome, first.applied, first.action], ['confirmation_required', false, 'expense.create']);
  assert.deepEqual(env.requests[0], { op: 'run', action: 'expense.create', phase: 'preview', requestId: id('1'), params });
  assert.deepEqual(first.warnings, ['Khoản 1: tiền không tròn nghìn']);
  // Đổi một khoản sau khi xem ⇒ không gửi lệnh ghi; review #606 N1: token huỷ, lượt đó là bản xem trước mới của lô đã đổi.
  const changed = { items: [ITEM, { ...ITEM, buildingName: '44TL', amount: 500_000, content: 'điện lạnh' }] };
  const held = await env.call({ action: 'expense.create', params: changed, requestId: first.requestId, confirmToken: first.confirmToken });
  assert.deepEqual([held.outcome, held.applied], ['confirmation_required', false]);
  assert.deepEqual(env.requests.map(request => [request.phase, request.params.items[1].amount]), [['preview', 450_000], ['preview', 500_000]]);
  const again = await env.call({ action: 'expense.create', params });
  for (const stale of [first, held]) await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', confirmToken: stale.confirmToken }),
    error => error.code === 'confirmation_invalid', 'token đã huỷ / đã bị bản xem trước mới thay');
  const applied = await env.call({ action: 'expense.create', params, requestId: again.requestId, confirmToken: again.confirmToken });
  assert.deepEqual([applied.outcome, applied.applied, applied.link], ['applied', true, '/income-expense']);
  assert.deepEqual(env.requests.at(-1), { op: 'run', action: 'expense.create', phase: 'apply', requestId: again.requestId, params, resolved: RESOLVED, basis: 'b'.repeat(32) });
});

// Đợt 1 xác nhận bằng mã — sự cố production 08/12/2026 (13:44:24 và 13:48:42 giờ VN): bảng 23 khoản expense.create, người dùng «ok»,
// lượt xác nhận mô hình gõ lại params lệch một chữ ở dòng 23 («cốt khô» ⇒ «khô») ⇒ confirmation_invalid, token bị đốt, xem trước lại,
// hai lần, 0 phiếu. Luật đã chốt (review #606 N1): lệch ⇒ không ghi, token huỷ, lượt đó ra bản xem trước MỚI (đúng nội dung vừa gửi) kèm câu
// "xin đồng ý lại, xác nhận chỉ action + confirmToken"; người dùng «ok» lần nữa ⇒ chỉ token ⇒ ghi. Không còn vòng lặp xác nhận.
test('Đợt 1 (b) sự cố 08/12: 23 khoản, lượt xác nhận lệch một chữ ở dòng 23 ⇒ không ghi, bản xem trước mới; «ok» lần nữa + chỉ token ⇒ đúng một lệnh ghi', async t => {
  const items = Array.from({ length: 23 }, (_, index) => ({ ...ITEM, amount: 100_000 + index * 1000,
    content: index === 22 ? 'mua xi măng cốt khô' : `vật tư sửa chữa dòng ${index + 1}` }));
  const resolved = { items: items.map(() => RESOLVED.items[0]) };
  const vouchers = items.map((_, index) => ({ code: `PC2612${String(index + 1).padStart(3, '0')}`, statusText: 'Chờ duyệt' }));
  const env = setup(t, { respond: request => request.phase === 'apply' ? { kind: 'applied', result: { vouchers }, link: '/income-expense' }
    : { ...preview(), resolved } });
  const first = await env.call({ action: 'expense.create', params: { items } });
  assert.deepEqual([first.outcome, first.applied], ['confirmation_required', false]);
  const retyped = { items: items.map((item, index) => index === 22 ? { ...item, content: 'mua xi măng khô' } : item) };
  const again = await env.call({ action: 'expense.create', params: retyped, requestId: first.requestId, confirmToken: first.confirmToken });
  assert.deepEqual([again.outcome, again.applied], ['confirmation_required', false]);
  assert.match(again.huongDan, /^Nội dung gửi kèm confirmToken khác bản xem trước trước đó nên CHƯA ghi gì; token cũ đã huỷ\. Đây là bản xem trước MỚI/);
  assert.match(again.huongDan, /CHỈ với action \+ confirmToken, KHÔNG gửi lại params/);
  // Lần gửi lại thứ hai y như sự cố: token đã huỷ ⇒ lỗi rõ, vẫn không ghi.
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', params: retyped, requestId: first.requestId,
    confirmToken: first.confirmToken }), error => error.code === 'confirmation_invalid');
  assert.deepEqual(env.requests.map(request => request.phase), ['preview', 'preview'], 'không lệnh ghi nào');
  assert.equal(env.requests[1].params.items[22].content, 'mua xi măng khô', 'bản xem trước mới đúng nội dung vừa gửi');
  // Người dùng xem lại, «ok» ⇒ chỉ action + confirmToken mới ⇒ đúng một lệnh ghi bản vừa xem.
  const applied = await env.call({ action: 'expense.create', confirmToken: again.confirmToken });
  assert.deepEqual([applied.outcome, applied.applied, applied.requestId], ['applied', true, again.requestId]);
  assert.deepEqual(env.requests.map(request => request.phase), ['preview', 'preview', 'apply'], 'đúng một lệnh ghi');
  assert.deepEqual(env.requests[2], { op: 'run', action: 'expense.create', phase: 'apply', requestId: again.requestId, params: retyped, resolved,
    basis: 'b'.repeat(32) });
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', confirmToken: again.confirmToken }),
    error => error.code === 'confirmation_invalid', 'token một lần');
  assert.equal(env.requests.length, 3);
});

// Review #606 ca 2: xem trước 500.000, người dùng "ok nhưng sửa 600k", mô hình gửi token cũ kèm params 600.000 ⇒ không ghi 500.000 theo bất kỳ lối
// nào sau đó; lượt đó là bản xem trước 600.000; chỉ token của bản 600.000 (sau khi người dùng đồng ý) mới ghi.
test('Review #606 ca 2: "ok nhưng sửa 600k" — token 500k + params 600k ⇒ bản xem trước 600k, 0 lệnh ghi 500k; token mới ⇒ ghi 600k', async t => {
  const env = setup(t, { respond: request => request.phase === 'apply'
    ? { kind: 'applied', result: { vouchers: [{ code: 'PC1', statusText: 'Chờ duyệt' }] }, link: '/income-expense' }
    : { ...preview(), preview: { amount: request.params.items[0].amount } } });
  const item = amount => ({ ...ITEM, amount });
  const first = await env.call({ action: 'expense.create', params: { items: [item(500_000)] } });
  const mixed = await env.call({ action: 'expense.create', params: { items: [item(600_000)] }, requestId: first.requestId, confirmToken: first.confirmToken });
  assert.deepEqual([mixed.outcome, mixed.applied, mixed.preview], ['confirmation_required', false, { amount: 600_000 }]);
  for (const args of [{ action: 'expense.create', confirmToken: first.confirmToken }, { action: 'expense.create', params: { items: [item(500_000)] }, confirmToken: first.confirmToken }])
    await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', args), error => error.code === 'confirmation_invalid');
  assert.deepEqual(env.requests.filter(request => request.phase === 'apply'), [], '0 lệnh ghi 500k');
  assert.equal((await env.call({ action: 'expense.create', confirmToken: mixed.confirmToken })).outcome, 'applied');
  assert.deepEqual(env.requests.filter(request => request.phase === 'apply').map(request => request.params.items[0].amount), [600_000]);
});

// Đợt 3a (09/12/2026): bảng kê không có token; kế hoạch được GẮN ở SQL (hàm gắn, 20261209083407) mỗi lượt đủ kế hoạch. Sau «ok» (hoặc gọi lại)
// mô hình chỉ gửi params {orderId} ⇒ connector gửi nguyên {orderId} xuống; adapter kèm kế hoạch SQL vừa áp (statementPlan) ⇒ runtime kiểm khuôn
// bản xem trước / biên nhận / câu hỏi theo đúng kế hoạch đó. Connector không giữ gì (khởi động lại không mất kế hoạch).
test('Đợt 3a bảng kê: chỉ {orderId} ⇒ gửi nguyên {orderId}; SQL trả kế hoạch đã gắn ⇒ kiểm khuôn theo kế hoạch đó; chưa gắn ⇒ hỏi gửi đủ kế hoạch', async t => {
  const action = 'expense.statement_create', orderId = id('7');
  const keys = ['income_expenses.statement_create', 'income_expenses.create', 'income_expenses.add_photo'];
  const items = [{ sourceRow: 1, content: 'Vệ sinh máy lạnh', buildingName: 'Toà Thử', amount: 160000 },
    { sourceRow: 2, content: 'Nạp gas máy lạnh', buildingName: 'Toà Thử', roomName: '201', amount: 250000 }];
  const photos = ['a', 'b'].map(digit => ({ photoRef: 'zimg_' + digit.repeat(32), sha256: digit.repeat(64), mime: 'image/jpeg', bytes: 100 }));
  const totals = { count: 2, expense: 410001, offset: 0, paid: 410000 };
  const params = { orderId, items, photos, totals };
  const shown = { voucherCount: 2, totals, voucherDate: '2026-12-05', duplicates: [], rows: [
    { sourceRow: 1, building: 'Toà Thử', amount: 160000, content: 'Vệ sinh máy lạnh', category: 'Điện lạnh', cashbook: 'Sổ thử' },
    { sourceRow: 2, building: 'Toà Thử', room: '201', amount: 250000, content: 'Nạp gas máy lạnh', category: 'Điện lạnh', cashbook: 'Sổ thử' }],
  line: 'Trả lời "ok" vào tin này để lập 2 phiếu chi, tổng 410.000 đ, ngày lập 05/12/2026 · mã XT-ACDE34' };
  const result = { vouchers: items.map((item, index) => ({ sourceRow: item.sourceRow, amount: item.amount, voucherId: id(String(5 + index)),
    code: `PCXT0${index + 1}`, photoCount: 2, approvalStatus: 'UNAPPROVED', postingStatus: 'UNPOSTED' })), photoCount: 2, voucherCount: 2, totals,
    cashbooks: ['Sổ thử'], askedRows: [2], uploadId: id('4') };
  let reply = { kind: 'rejected', reason: 'invalid_params', facts: { field: 'plan', why: 'missing' } };
  const env = setup(t, { action: keys, respond: () => reply });
  // Chưa có kế hoạch nào được gắn ⇒ SQL trả facts plan/missing ⇒ câu hỏi gửi lại đủ kế hoạch.
  const missing = await env.call({ action, params: { orderId } });
  assert.deepEqual([missing.outcome, missing.reason, missing.applied, missing.detail], ['needs_input', 'invalid_params', false, STATEMENT_PLAN_MISSING]);
  assert.deepEqual(env.requests[0], { op: 'run', action, phase: 'auto', requestId: orderId, params: { orderId } }, 'gửi nguyên {orderId}, không đoán kế hoạch');
  for (const extra of [{ consentText: 'ok' }, { confirmToken: 'cf_' + 'a'.repeat(43) }, { requestId: id('3') }])
    await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action, params: { orderId }, ...extra }), { code: 'invalid_request' }, Object.keys(extra)[0]);
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action, params: { orderId: 'XT-ACDE34' } }), { code: 'invalid_request' });
  assert.equal(env.requests.length, 1);
  // Bản xem trước của lượt {orderId}: kiểm theo kế hoạch SQL trả về; tin xem trước nêu chỗ số đọc lệch các dòng.
  reply = { kind: 'preview', preview: shown, statementPlan: params };
  const again = await env.call({ action, params: { orderId }, requestId: orderId });
  assert.deepEqual([again.outcome, again.dongXacNhan], ['awaiting_reply', shown.line]);
  assert.match(again.tinXemTruoc, /tổng chi trên ảnh 410\.001 đ, theo các dòng 410\.000 đ/);
  assert.match(again.huongDan, /gọi lại với params CHỈ \{"orderId"\}/);
  // Đã ghi: biên nhận kiểm theo kế hoạch đã gắn; kết quả kèm tin kết quả dựng sẵn + hướng dẫn gửi nguyên văn.
  reply = { kind: 'applied', result, statementPlan: params };
  const applied = await env.call({ action, params: { orderId } });
  assert.deepEqual([applied.outcome, applied.result.voucherCount, applied.result.askedRows, applied.result.cashbooks], ['applied', 2, [2], ['Sổ thử']]);
  assert.equal(applied.result.tinKetQua, ['Đã lập 2 phiếu chi, tổng 410.000 đ.', 'Đã chi: 0 phiếu; chưa chi, chờ duyệt: 2 phiếu.', 'Sổ quỹ: Sổ thử.',
    'Mỗi phiếu gắn 2 ảnh bảng kê.', 'Dòng vừa hỏi thêm: dòng 2.'].join('\n'));
  assert.match(applied.huongDan, /result\.tinKetQua chép NGUYÊN VĂN/);
  // Câu hỏi của lượt {orderId}: số khoản dòng thu hồi tính theo kế hoạch đã gắn.
  const withIncome = { ...params, incomes: [{ sourceRow: 3, content: 'Thợ mua lại máy cũ', buildingName: 'Toà Thử', amount: 50000 }],
    totals: { count: 2, expense: 410000, offset: -50000, paid: 360000 } };
  reply = { kind: 'needs_input', reason: 'name_unresolved', field: 'category', wanted: '', why: 'unspecified', candidates: [{ name: 'Thu khác' }], more: false,
    item: 3, statementPlan: withIncome };
  assert.match((await env.call({ action, params: { orderId } })).detail, /^Dòng thu hồi incomes#1: /);
  // Khuôn lệch: thiếu kế hoạch, kế hoạch của lệnh khác / sai khuôn, biên nhận lệch kế hoạch, lượt đủ kế hoạch mà có statementPlan.
  for (const [label, bad, code] of [['preview thiếu kế hoạch', { kind: 'preview', preview: shown }, 'backend_unavailable'],
    ['kế hoạch lệnh khác', { kind: 'preview', preview: shown, statementPlan: { ...params, orderId: id('8') } }, 'backend_unavailable'],
    ['kế hoạch sai khuôn', { kind: 'preview', preview: shown, statementPlan: { ...params, confirmed: true } }, 'backend_unavailable'],
    ['kế hoạch thực trả âm', { kind: 'preview', preview: shown, statementPlan: { ...params, totals: { ...totals, paid: -1 } } }, 'backend_unavailable'],
    ['bản xem trước khác kế hoạch', { kind: 'preview', preview: { ...shown, voucherCount: 1, rows: [shown.rows[0]] }, statementPlan: params }, 'backend_unavailable'],
    ['biên nhận lệch kế hoạch', { kind: 'applied', result: { ...result, vouchers: [result.vouchers[0], { ...result.vouchers[1], amount: 1 }] }, statementPlan: params },
      'action_outcome_unknown'],
    ['đã ghi mà thiếu kế hoạch', { kind: 'applied', result }, 'action_outcome_unknown']]) {
    const broken = setup(t, { action: keys, respond: (_req, hooks) => { if (bad.kind === 'applied') hooks.onDispatch(); return bad; } });
    await assert.rejects(broken.broker.callTool(TOKEN, 'crm_action_run', { action, params: { orderId } }), { code }, label);
  }
  const fullWithPlan = setup(t, { action: keys, respond: () => ({ kind: 'preview', preview: shown, statementPlan: params }) });
  await assert.rejects(fullWithPlan.broker.callTool(TOKEN, 'crm_action_run', { action, params }), { code: 'backend_unavailable' }, 'lượt đủ kế hoạch không bao giờ nhận statementPlan');
});

// Đợt 3a: câu hỏi gom — SQL trả problems (mọi chỗ vướng tên / hạng mục / sổ của bảng) ⇒ MỘT needs_input liệt kê đủ, đánh dấu dòng chi / dòng thu hồi.
test('Đợt 3a bảng kê: problems ⇒ một câu hỏi liệt kê mọi chỗ; khuôn problems lệch ⇒ backend_unavailable', async t => {
  const action = 'expense.statement_create', orderId = id('7');
  const keys = ['income_expenses.statement_create', 'income_expenses.create', 'income_expenses.add_photo'];
  const items = [1, 2, 3].map(sourceRow => ({ sourceRow, content: 'Vệ sinh máy lạnh ' + sourceRow, buildingName: 'Toà Thử', amount: 100000 }));
  const photos = ['a', 'b'].map(digit => ({ photoRef: 'zimg_' + digit.repeat(32), sha256: digit.repeat(64), mime: 'image/jpeg', bytes: 100 }));
  const params = { orderId, items, photos, incomes: [{ sourceRow: 4, content: 'khoản lạ', buildingName: 'Toà Thử', amount: 20000 }],
    totals: { count: 3, expense: 300000, offset: -20000, paid: 280000 } };
  const problems = [{ field: 'building', wanted: 'Toà Lạ', why: 'not_visible', candidates: [], more: false, item: 2 },
    { field: 'room', wanted: 'P999', why: 'not_visible', candidates: [{ name: 'P101' }], more: false, item: 3 },
    { field: 'category', wanted: '', why: 'unspecified', candidates: [{ name: 'Bán đồ cũ' }, { name: 'Thu khác' }], more: false, item: 4 }];
  const out = await setup(t, { action: keys, respond: () => ({ kind: 'needs_input', reason: 'name_unresolved', ...problems[0], problems }) })
    .call({ action, params });
  assert.deepEqual([out.outcome, out.reason, out.candidates], ['needs_input', 'name_unresolved', undefined]);
  const lines = out.detail.split('\n');
  assert.match(lines[0], /^Bảng kê còn 3 chỗ chưa tự giải được; CHƯA ghi phiếu nào\. Hỏi người gửi ĐÚNG MỘT tin gộp mọi chỗ/);
  assert.match(lines[1], /^- Mục #2: .*'Toà Lạ'/); assert.match(lines[2], /^- Mục #3: .*'P999'/); assert.match(lines[3], /^- Dòng thu hồi incomes#1: /);
  assert.equal(lines.length, 4);
  // Một chỗ ⇒ như câu một chỗ (kèm ứng viên).
  const single = await setup(t, { action: keys, respond: () => ({ kind: 'needs_input', reason: 'name_unresolved', ...problems[1], problems: [problems[1]] }) })
    .call({ action, params });
  assert.deepEqual(single.candidates, [{ name: 'P101' }]); assert.match(single.detail, /^Mục #3: /);
  for (const bad of [[], [{ ...problems[0], extra: 1 }], [{ ...problems[0], item: 31 }], [{ ...problems[0], field: 'contract' }], 'x',
    Array.from({ length: 32 }, () => problems[0])]) {
    const broken = setup(t, { action: keys, respond: () => ({ kind: 'needs_input', reason: 'name_unresolved', ...problems[0], problems: bad }) });
    await assert.rejects(broken.broker.callTool(TOKEN, 'crm_action_run', { action, params }), { code: 'backend_unavailable' }, JSON.stringify(bad).slice(0, 60));
  }
  const otherAction = setup(t, { respond: () => ({ kind: 'needs_input', reason: 'name_unresolved', ...problems[0], problems }) });
  await assert.rejects(otherAction.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', params: { items: [ITEM] } }), { code: 'backend_unavailable' },
    'problems chỉ cho bảng kê');
});

// Review #609 N2 (ca gộp): bảng vừa vướng tên vừa lệch số ⇒ SQL kèm gaps (đã bật dấu dính) ⇒ câu hỏi nêu luôn chỗ lệch số và báo trước vòng sau
// là bản xem trước cần «ok». gaps phải ĐÚNG bằng chỗ lệch connector tự tính từ kế hoạch (vừa gửi / đã gắn); lệch ⇒ khuôn lệch.
// Review #609 lượt 2 (L2-2): adapter thật gọi onDispatch trước khi SQL trả lời (action-adapter.mjs), nên ở production khuôn gaps lệch ra
// action_outcome_unknown kèm requestId («chưa rõ kết quả», 0 phiếu) — ca cuối. Các ca không onDispatch giữ làm ca tầng thấp (backend_unavailable).
test('Review #609 N2 bảng kê: needs_input kèm gaps ⇒ câu hỏi nêu chỗ lệch số + báo trước bản xem trước; gaps lệch kế hoạch ⇒ production action_outcome_unknown', async t => {
  const action = 'expense.statement_create', orderId = id('7');
  const keys = ['income_expenses.statement_create', 'income_expenses.create', 'income_expenses.add_photo'];
  const items = [1, 2, 3].map(sourceRow => ({ sourceRow, content: 'Vệ sinh máy lạnh ' + sourceRow, buildingName: 'Toà Thử', amount: 100000 }));
  const photos = ['a', 'b'].map(digit => ({ photoRef: 'zimg_' + digit.repeat(32), sha256: digit.repeat(64), mime: 'image/jpeg', bytes: 100 }));
  const params = { orderId, items, photos, incomes: [{ sourceRow: 4, content: 'khoản lạ', buildingName: 'Toà Thử', amount: 20000 }],
    totals: { count: 3, expense: 300001, offset: -20000 } };
  const gaps = [{ key: 'expense', read: 300001, rows: 300000 }, { key: 'paid', read: null, rows: 280000 }];
  const problem = { field: 'building', wanted: 'Toà Lạ', why: 'not_visible', candidates: [], more: false, item: 2 };
  const ask = 'Số in trên bảng kê cũng chưa khớp với các dòng: tổng chi trên ảnh 300.001 đ, theo các dòng 300.000 đ; thực trả chưa đọc được trên '
    + 'ảnh, theo các dòng 280.000 đ. Hỏi luôn trong CÙNG tin: nhờ người gửi kiểm lại các số này (đọc sai số nào thì nói số đúng). Nói trước '
    + 'với người gửi: trả lời xong, CRM sẽ gửi bản xem trước; chỉ lập phiếu khi người gửi trả lời «ok» vào bản xem trước đó.';
  const single = await setup(t, { action: keys, respond: () => ({ kind: 'needs_input', reason: 'name_unresolved', ...problem, gaps }) }).call({ action, params });
  assert.deepEqual([single.outcome, single.reason, single.applied], ['needs_input', 'name_unresolved', false]);
  const [first, second, ...rest] = single.detail.split('\n');
  assert.match(first, /^Mục #2: .*'Toà Lạ'/); assert.equal(second, ask); assert.deepEqual(rest, []);
  // Nhiều chỗ (problems) ⇒ dòng nêu chỗ lệch số đứng cuối câu hỏi gom.
  const problems = [problem, { field: 'room', wanted: 'P999', why: 'not_visible', candidates: [{ name: 'P101' }], more: false, item: 3 }];
  const many = await setup(t, { action: keys, respond: () => ({ kind: 'needs_input', reason: 'name_unresolved', ...problem, problems, gaps }) })
    .call({ action, params });
  const lines = many.detail.split('\n');
  assert.match(lines[0], /^Bảng kê còn 2 chỗ/); assert.match(lines[1], /^- Mục #2: /); assert.match(lines[2], /^- Mục #3: /);
  assert.deepEqual(lines.slice(3), [ask]);
  // Lượt {orderId}: chỗ lệch tính theo kế hoạch ĐÃ GẮN SQL trả về.
  const stored = await setup(t, { action: keys, respond: () => ({ kind: 'needs_input', reason: 'name_unresolved', ...problem, gaps, statementPlan: params }) })
    .call({ action, params: { orderId } });
  assert.equal(stored.detail.split('\n')[1], ask);
  // Không gaps ⇒ không câu lệch số (khuôn cũ).
  const plainAsk = await setup(t, { action: keys, respond: () => ({ kind: 'needs_input', reason: 'name_unresolved', ...problem }) }).call({ action, params });
  assert.ok(!plainAsk.detail.includes('chưa khớp'), plainAsk.detail);
  const matchedPlan = { ...params, totals: { count: 3, expense: 300000, offset: -20000, paid: 280000 } };
  const malformed = [['gaps rỗng', [], params], ['số theo dòng sai', [{ ...gaps[0], rows: 1 }, gaps[1]], params],
    ['thiếu một chỗ', [gaps[0]], params], ['thừa một chỗ', [...gaps, { key: 'count', read: 4, rows: 3 }], params],
    ['số đọc lệch', [{ ...gaps[0], read: 300002 }, gaps[1]], params], ['số đọc null thay số', [{ ...gaps[0], read: null }, gaps[1]], params],
    ['khoá lạ', [{ ...gaps[0], note: 'x' }, gaps[1]], params], ['sai thứ tự', [gaps[1], gaps[0]], params],
    ['kế hoạch đã khớp', gaps, matchedPlan], ['không phải mảng', 'x', params]];
  // Tầng thấp (dịch vụ giả không gọi onDispatch): khuôn lệch ⇒ backend_unavailable.
  for (const [label, bad, sent] of malformed) {
    const broken = setup(t, { action: keys, respond: () => ({ kind: 'needs_input', reason: 'name_unresolved', ...problem, gaps: bad }) });
    await assert.rejects(broken.broker.callTool(TOKEN, 'crm_action_run', { action, params: sent }), { code: 'backend_unavailable' }, label);
  }
  // Như production: lệnh ghi đã gửi (onDispatch) rồi SQL trả gaps lệch ⇒ action_outcome_unknown kèm requestId, không thành câu hỏi.
  for (const [label, bad, sent] of malformed) {
    const broken = setup(t, { action: keys, respond: (_req, hooks) => { hooks.onDispatch(); return { kind: 'needs_input', reason: 'name_unresolved', ...problem, gaps: bad }; } });
    await assert.rejects(broken.broker.callTool(TOKEN, 'crm_action_run', { action, params: sent }),
      error => error.code === 'action_outcome_unknown' && typeof error.requestId === 'string' && error.requestId.length > 0, 'onDispatch: ' + label);
  }
  const dispatched = await setup(t, { action: keys, respond: (_req, hooks) => { hooks.onDispatch(); return { kind: 'needs_input', reason: 'name_unresolved', ...problem, gaps }; } })
    .call({ action, params });
  assert.deepEqual([dispatched.outcome, dispatched.detail.split('\n')[1]], ['needs_input', ask], 'onDispatch + gaps đúng ⇒ vẫn là câu hỏi kèm câu lệch số');
  const otherReason = setup(t, { action: keys, respond: () => ({ kind: 'needs_input', reason: 'invalid_params', gaps }) });
  await assert.rejects(otherReason.broker.callTool(TOKEN, 'crm_action_run', { action, params }), { code: 'backend_unavailable' }, 'gaps chỉ đi với name_unresolved');
  const otherAction = setup(t, { respond: () => ({ kind: 'needs_input', reason: 'name_unresolved', ...problem, gaps }) });
  await assert.rejects(otherAction.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', params: { items: [ITEM] } }), { code: 'backend_unavailable' },
    'gaps chỉ cho bảng kê');
});

test('expense.create: 30 khoản có biên nhận dài vẫn trả đủ mã khi ghi và khi tra lại', async t => {
  const items = Array.from({ length: 30 }, (_, index) => ({ ...ITEM,
    content: `Phòng ${index + 1} kiểm tra máy lạnh, thay cảm biến, vệ sinh dàn lạnh và xử lý tình trạng rò nước theo bảng kê bảo trì thiết bị.`,
  }));
  const vouchers = items.map((item, index) => ({
    code: `PC2610${String(index + 1).padStart(3, '0')}`, building: 'Tòa nhà thử nghiệm có nhiều phòng', room: `Phòng ${index + 1}`,
    category: 'Chi sửa chữa và bảo trì thiết bị điện lạnh', amount: String(item.amount), amountText: '350.000đ',
    cashbook: 'Sổ quỹ tiền mặt dùng để thanh toán dịch vụ', voucherDate: '2026-10-22',
    approvalStatus: 'APPROVED', postingStatus: 'POSTED', statusText: 'Đã duyệt và CHI khỏi sổ',
  }));
  const result = { vouchers };
  assert.ok(Buffer.byteLength(JSON.stringify(result)) > 8_192);
  const shown = items.map((item, index) => ({ stt: index + 1, content: item.content, amount: vouchers[index].amountText,
    building: vouchers[index].building, room: vouchers[index].room, cashbook: vouchers[index].cashbook, category: vouchers[index].category,
    willBe: 'VÀO SỔ NGAY', period: 'tháng 10/2026', voucherDate: '22/10/2026', payee: item.payee,
    commitment: 'Cam kết chi sửa chữa tháng 10/2026 được kiểm tra theo số tiền còn lại trong kỳ khi lập phiếu.',
  }));
  assert.ok(Buffer.byteLength(JSON.stringify(shown)) > 16_384);
  const env = setup(t, { limits: { maxResultBytes: 65_536 }, respond(request) {
    if (request.op === 'status') return { kind: 'status', outcome: 'applied', action: 'expense.create', result };
    if (request.phase === 'apply') return { kind: 'applied', result, link: '/income-expense' };
    return { ...preview(), resolved: { items: items.map(() => RESOLVED.items[0]) }, preview: { items: shown } };
  } });
  const first = await env.call({ action: 'expense.create', params: { items } });
  assert.equal(first.outcome, 'confirmation_required');
  assert.deepEqual(first.preview.items, shown);
  const { requestId, confirmToken } = first;
  const applied = await env.call({ action: 'expense.create', params: { items }, requestId, confirmToken });
  const status = await env.call({ requestId }, 'crm_action_status');
  for (const response of [applied, status]) {
    assert.equal(response.outcome, 'applied');
    const statusOf = row => [row.code, row.approvalStatus, row.postingStatus];
    assert.deepEqual(response.result?.vouchers?.map(statusOf), vouchers.map(statusOf));
  }
});

test('expense.note: ghi thẳng ở lượt 1 (phase auto, chính sách never); SQL đòi xác nhận thì vẫn có token', async t => {
  let confirm = false;
  const env = setup(t, { respond: request => confirm ? preview() : { kind: 'applied', result: { code: 'PC2610001', noted: true }, link: `/income-expense/voucher/${id('9')}` } });
  const noted = await env.call({ action: 'expense.note', params: { voucherCode: 'PC2610001', note: 'đã lấy hoá đơn đỏ' } });
  assert.deepEqual([noted.outcome, noted.result], ['applied', { code: 'PC2610001', noted: true }]);
  assert.equal(env.requests[0].phase, 'auto');
  confirm = true;
  const strict = await env.call({ action: 'expense.note', params: { voucherCode: 'PC2610001', note: 'ghi chú' } });
  assert.equal(strict.outcome, 'confirmation_required');
});

test('needs_input từ SQL: hạng mục / sổ / mã phiếu không giải được ⇒ câu hỏi lại có ứng viên, không phải lỗi MCP', async t => {
  let outcome;
  const env = setup(t, { respond: () => outcome });
  outcome = { kind: 'needs_input', reason: 'name_unresolved', field: 'category', wanted: 'đồ lặt vặt', why: 'ambiguous',
    candidates: [{ name: 'Mua đồ điện nước' }, { name: 'Chi khác (ghi rõ)' }], more: false };
  const category = await env.call({ action: 'expense.create', params: { items: [ITEM] } });
  assert.deepEqual([category.outcome, category.reason], ['needs_input', 'name_unresolved']);
  assert.match(category.detail, /^Hạng mục 'đồ lặt vặt' khớp nhiều: Mua đồ điện nước, Chi khác \(ghi rõ\)/);
  outcome = { kind: 'needs_input', reason: 'name_unresolved', field: 'cashbook', wanted: 'quỹ lạ', why: 'not_visible', candidates: [] };
  assert.match((await env.call({ action: 'expense.create', params: { items: [ITEM] } })).detail, /^Không thấy sổ quỹ 'quỹ lạ' trong phạm vi quyền/);
  outcome = { kind: 'needs_input', reason: 'name_unresolved', field: 'voucher', wanted: 'PC2609001', why: 'ambiguous',
    candidates: [{ name: 'PC2609001 · 03/09 · 1392QT · 350.000đ' }, { name: 'PC2609001 · 12/09 · 44TL · 1.200.000đ' }] };
  // Lượt 11 (nghiệm thu): mã dùng lại giữa các toà ⇒ hướng dẫn gọi lại kèm ngày / toà hoặc chép nhãn ứng viên.
  assert.equal((await env.call({ action: 'expense.note', params: { voucherCode: 'PC2609001', note: 'x' } })).detail,
    "Phiếu 'PC2609001' khớp nhiều: PC2609001 · 03/09 · 1392QT · 350.000đ, PC2609001 · 12/09 · 44TL · 1.200.000đ — hỏi người dùng chọn một, rồi gọi lại với " +
    "voucherCode kèm ngày hoặc toà của phiếu (vd 'PC2610777 05/10') hoặc chép nguyên nhãn ứng viên.");
  // Hạng mục: danh mục của cả công ty ⇒ không nói "trong phạm vi quyền"; chưa nêu hạng mục ⇒ gợi ý đúng nghĩa, mục số mấy của lô.
  outcome = { kind: 'needs_input', reason: 'name_unresolved', field: 'category', wanted: 'bảo hiểm lạ', why: 'not_visible', candidates: [], more: false };
  assert.equal((await env.call({ action: 'expense.create', params: { items: [ITEM] } })).detail,
    "Không có hạng mục 'bảo hiểm lạ' trong danh mục chi dùng được qua bot (hạng mục hệ thống, hạn chế, cọc, chuyển nội bộ chỉ lập trên web); hỏi người dùng nêu hạng mục khác.");
  // Lượt 20 (A04): NHIỀU gợi ý hạng mục ⇒ gọi lại NGAY với gợi ý hợp nội dung nhất (trước: "hỏi người dùng chọn một, không tự chọn").
  outcome = { kind: 'needs_input', reason: 'name_unresolved', field: 'category', wanted: '', why: 'unspecified',
    candidates: [{ name: 'Sửa chữa' }, { name: 'Sửa điện' }], more: false, item: 2 };
  assert.equal((await env.call({ action: 'expense.create', params: { items: [ITEM, ITEM] } })).detail, `Mục #2: ${severalCategories('Sửa chữa, Sửa điện')}`);
  // C3n (TC A14): đúng MỘT gợi ý ⇒ xem trước ngay với gợi ý đó, hỏi đồng ý một lần; còn gợi ý khác (`more`) ⇒ câu nhiều gợi ý của lượt 20.
  outcome = { kind: 'needs_input', reason: 'name_unresolved', field: 'category', wanted: '', why: 'unspecified', candidates: [{ name: 'Khoá cơ, chìa khoá' }], more: false };
  assert.equal((await env.call({ action: 'expense.create', params: { items: [ITEM] } })).detail,
    'Chưa nêu hạng mục; gợi ý duy nhất: Khoá cơ, chìa khoá — gọi lại NGAY với category = gợi ý này để lấy bản xem trước rồi hỏi người dùng đồng ý một lần ' +
    '(nêu rõ hạng mục); họ muốn hạng mục khác thì xem trước lại.');
  outcome = { ...outcome, more: true };
  assert.equal((await env.call({ action: 'expense.create', params: { items: [ITEM] } })).detail, severalCategories('Khoá cơ, chìa khoá, …'));
  outcome = { kind: 'rejected', reason: 'not_found' };
  assert.deepEqual((await env.call({ action: 'expense.note', params: { voucherCode: 'PC0000000', note: 'x' } })).reason, 'not_found');
});

// Lượt 20 (A04): câu của hạng mục chưa nêu có NHIỀU gợi ý (xếp theo độ khớp).
const severalCategories = list => `Chưa nêu hạng mục; gợi ý: ${list} (gợi ý đầu khớp nhất) — gọi lại NGAY với category = gợi ý hợp nội dung nhất để lấy bản ` +
  'xem trước, nêu rõ hạng mục đã chọn và gợi ý còn lại; người dùng muốn hạng mục khác thì xem trước lại.';

test('Lượt 20 (A04): hạng mục chưa nêu có NHIỀU gợi ý ⇒ gọi lại NGAY với gợi ý hợp nội dung nhất, bản xem trước nêu hạng mục đã chọn + gợi ý còn lại; không gợi ý ⇒ hỏi', async t => {
  let outcome;
  const env = setup(t, { respond: () => outcome });
  // Ca nghiệm thu c3q (TEST): "Thứ hai tuần trước anh có chi 2 củ sơn lại tường phòng 302 toà 65, ghi bù giúp anh" ⇒ SQL trả hai gợi ý; câu cũ
  // "hỏi người dùng chọn một, không tự chọn" ⇒ người dùng đáp "ok" (không chọn), bot hỏi mãi. Người dùng vẫn quyết trên bản xem trước.
  outcome = { kind: 'needs_input', reason: 'name_unresolved', field: 'category', wanted: '', why: 'unspecified',
    candidates: [{ name: 'Sửa chữa xây dựng' }, { name: 'Mua đồ điện máy' }], more: false };
  const a04 = await env.call({ action: 'expense.create', params: { items: [{ ...ITEM, buildingName: '65NTG', roomName: '302', amount: 2_000_000, content: 'sơn lại tường phòng 302' }] } });
  assert.deepEqual([a04.outcome, a04.reason, a04.detail, a04.candidates], ['needs_input', 'name_unresolved', severalCategories('Sửa chữa xây dựng, Mua đồ điện máy'),
    [{ name: 'Sửa chữa xây dựng' }, { name: 'Mua đồ điện máy' }]]);
  // Không gợi ý nào ⇒ hỏi người dùng (không đổi).
  outcome = { ...outcome, candidates: [] };
  assert.equal((await env.call({ action: 'expense.create', params: { items: [ITEM] } })).detail, 'Chưa nêu hạng mục; hỏi người dùng.');
});

test('Lượt 20 (G02): mã mơ hồ của expense.approve (lô, luôn xem trước) ⇒ một câu cho mọi mã: gọi lại voucherCodes "MÃ dd/mm/yyyy", chọn theo bộ lọc vừa đọc; sửa / huỷ / ghi chú giữ câu cũ', async t => {
  let outcome;
  const env = setup(t, { action: ['income_expenses.approve_vouchers', 'income_expenses.edit', 'income_expenses.cancel', EXPENSE_CREATE_KEY], respond: () => outcome });
  const lot = (wanted, list, more = false) => `Mã phiếu '${wanted}' khớp nhiều phiếu: ${list} — mỗi mã trên chọn MỘT phiếu rồi gọi lại voucherCodes (mã khác ` +
    "giữ nguyên), ghi mã đó dạng 'MÃ dd/mm/yyyy' (vd 'PC2610777 05/10/2026') hoặc chép nguyên nhãn ứng viên. Nếu vừa đọc danh sách theo bộ lọc người dùng " +
    'nêu (vd "dưới 1 triệu", toà, ngày) thì chọn phiếu khớp bộ lọc và gọi lại NGAY — bản xem trước nêu từng phiếu để người dùng đồng ý một lần; chỉ hỏi ' +
    'người dùng chọn khi không suy ra được.' + (more ? ' Còn ứng viên chưa nêu: mã chưa có ứng viên ở trên sẽ được nêu ở lượt gọi sau; phiếu cần chọn không ' +
    'có trong danh sách thì ghi kèm ngày / toà.' : '');
  const names = ['PC2609064 · 13/09/2026 · 331PHI · 45.000đ', 'PC2609064 · 01/09/2026 · 331PHI · 4.410.400đ', 'PC2609077 · 20/09/2026 · 331PHI · 600.000đ',
    'PC2609077 · 10/09/2026 · 331PHI · 300.000đ'];
  outcome = { kind: 'needs_input', reason: 'name_unresolved', field: 'voucher', wanted: 'PC2609064', why: 'ambiguous', candidates: names.slice(0, 2).map(name => ({ name })), more: false };
  const one = await env.call({ action: 'expense.approve', params: { voucherCodes: ['PC2609052', 'PC2609112', 'PC2609022', 'PC2609064'] } });
  assert.deepEqual([one.outcome, one.reason, one.detail, one.candidates], ['needs_input', 'name_unresolved', lot('PC2609064', names.slice(0, 2).join(', ')),
    names.slice(0, 2).map(name => ({ name }))]);
  // Nhiều mã mơ hồ trong MỘT kết quả (SQL 20261027140949): wanted nối các mã, ứng viên theo từng mã; còn ứng viên chưa nêu ⇒ nói lượt sau nêu tiếp.
  outcome = { ...outcome, wanted: 'PC2609064, PC2609077', candidates: names.map(name => ({ name })), more: true };
  assert.equal((await env.call({ action: 'expense.approve', params: { voucherCodes: ['PC2609064', 'PC2609077', 'PC2609090'] } })).detail,
    lot('PC2609064, PC2609077', `${names.join(', ')}, …`, true));
  // Trần 8 ứng viên của connector giữ nguyên (khuôn đóng): 9 ứng viên ⇒ khuôn lệch.
  outcome = { ...outcome, candidates: Array.from({ length: 9 }, (_, i) => ({ name: `PC2609090 · 0${i + 1}/09/2026 · 331PHI · 100.000đ` })) };
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.approve', params: { voucherCodes: ['PC2609090'] } }),
    error => error.code === 'backend_unavailable');
  // Sửa / huỷ / ghi chú (một mã; ghi chú ghi thẳng không xem trước) ⇒ câu cũ: hỏi người dùng chọn một.
  outcome = { kind: 'needs_input', reason: 'name_unresolved', field: 'voucher', wanted: 'PC2609052', why: 'ambiguous',
    candidates: [{ name: 'PC2609052 · 29/09/2026 · 331PHI · 800.000đ' }, { name: 'PC2609052 · 01/09/2026 · 331PHI · 1.500.000đ' }], more: false };
  const old = "Phiếu 'PC2609052' khớp nhiều: PC2609052 · 29/09/2026 · 331PHI · 800.000đ, PC2609052 · 01/09/2026 · 331PHI · 1.500.000đ — hỏi người dùng chọn " +
    "một, rồi gọi lại với voucherCode kèm ngày hoặc toà của phiếu (vd 'PC2610777 05/10') hoặc chép nguyên nhãn ứng viên.";
  for (const [action, params] of [['expense.note', { voucherCode: 'PC2609052', note: 'đã lấy hoá đơn' }], ['expense.edit', { voucherCode: 'PC2609052', amount: 1000 }],
    ['expense.cancel', { voucherCode: 'PC2609052', reason: 'lập trùng phiếu' }]])
    assert.equal((await env.call({ action, params })).detail, old, action);
});

test('lý do riêng Thu chi tới mô hình đúng câu tĩnh; lý do lạ ⇒ crm_refused', async t => {
  let reason;
  const env = setup(t, { respond: () => ({ kind: 'rejected', reason }) });
  for (reason of ['system_voucher', 'evidence_required', 'period_locked', 'cashbook_not_held']) {
    await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', params: { items: [ITEM] } }), error =>
      error.code === 'action_rejected' && error.reason === reason && error.detail === ACTION_REASONS[reason].text, reason);
  }
  reason = 'Phiếu do hệ thống sinh — sửa ở luồng gốc';
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', params: { items: [ITEM] } }),
    error => error.code === 'action_rejected' && error.reason === 'crm_refused');
});

test('kết nối không giữ income_expenses.create (khoá đang TẮT ở production, Q4) ⇒ không hiện tool, gọi ⇒ tool_not_available', async t => {
  const env = setup(t, { action: ['income_expenses.approve'], respond: () => preview() });
  assert.deepEqual((await env.broker.listTools(TOKEN)).tools, []);
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.create', params: { items: [ITEM] } }), error => error.code === 'tool_not_available');
  assert.deepEqual(env.requests, []);
});

test('ambiguous photo batch refers the user to the building field or the exact voucher ID', async t => {
  const candidates = [{ name:'PC1234 · fixture A' }, { name:'PC1234 · fixture B' }];
  const env = setup(t,{action:['income_expenses.add_photo'],respond:()=>({kind:'needs_input',reason:'name_unresolved',
    field:'voucher',item:2,wanted:'PC1234',why:'ambiguous',candidates})});
  const out = await env.call({action:'expense.attach_photos',params:{vouchers:[{voucherCode:'PC4567'},{voucherCode:'PC1234'}],
    photos:[{photoRef:'zimg_'+'c'.repeat(32),sha256:'a'.repeat(64),mime:'image/png',bytes:100}]}});
  assert.deepEqual(out.candidates,candidates);
  assert.match(out.detail,/Mục #2.*buildingName.*voucherId/);
});

test('photo staging requires the photo action grant on the current connection', async t => {
  const allowed = setup(t, { action: ['income_expenses.add_photo'] });
  assert.deepEqual(await allowed.broker.authorizeVoucherPhoto(TOKEN), { id: id('a'), userId: id('c'), epoch: 1 });
  const denied = setup(t, { action: [EXPENSE_CREATE_KEY] });
  await assert.rejects(denied.broker.authorizeVoucherPhoto(TOKEN), { code: 'forbidden' });
});

test('photo staging accepts either live photo action and requires the effective photo grant', async t => {
  const action = ['income_expenses.add_photo'];
  for (const actionId of ['expense.attach_photos', 'expense.add_photo']) {
    const live = new Set([actionId]);
    const allowed = setup(t, { action, live });
    assert.deepEqual(await allowed.broker.authorizeVoucherPhoto(TOKEN), { id: id('a'), userId: id('c'), epoch: 1 });
    const denied = setup(t, { action: [EXPENSE_CREATE_KEY], live });
    await assert.rejects(denied.broker.authorizeVoucherPhoto(TOKEN), { code: 'forbidden' });
  }
  const disabled = setup(t, { action, live: new Set(['expense.create']) });
  await assert.rejects(disabled.broker.authorizeVoucherPhoto(TOKEN), { code: 'forbidden' });
});
