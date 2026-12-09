import test from 'node:test';
import assert from 'node:assert/strict';
// external-group-mount nạp broker.mjs ngược lại: nạp trước (như tool-argument-shape.test.mjs).
import './external-group-mount.mjs';
import { createBroker } from './broker.mjs';
import { createDependencyScope } from './dependency-scope.mjs';
import { createActionCatalog, validateActionParams } from './action-catalog.mjs';
import { createActionRuntime } from './action-runtime.mjs';
import { ACTION_REASONS } from './action-reasons.mjs';
import { HERMES_ACTION_CAPABILITIES, HERMES_ACTION_FOUNDATION_KEYS } from './capability-contract.mjs';
import { EXPENSE_ACTIONS } from './expense-actions-contract.mjs';
import { INVOICE_ACTIONS, INVOICE_COLLECT, INVOICE_COLLECT_KEY, INVOICE_METER_KEY, INVOICE_METER_RECORD, INVOICE_RPC, invoiceCatalog } from './invoice-actions-contract.mjs';

// Danh mục trang HOÁ ĐƠN (Đợt 3 Mốc 3, HOA-DON-THAO-TAC-GHI.md mục 3–4) qua broker + lõi chạy thật, cổng dịch vụ giả: khuôn tham số
// (một phòng hoặc lô ≤ 10), sàn xác nhận (luôn xem trước), câu hỏi giữ lại/trả lại ở bản xem trước (choiceRequired) ⇒ lượt 2 hỏi lại,
// tiền mặt bị từ chối có chỉ đường, lý do riêng của trang tới mô hình, hoá đơn mơ hồ ⇒ hỏi lại kèm ứng viên.
const id = n => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const TOKEN = `hc_${'A'.repeat(43)}`;
const START = Date.parse('2026-10-22T05:00:00.000Z');
const ONE = { buildingName: '44TL', roomName: '201', method: 'TK' };

function setup(t, { action = [INVOICE_COLLECT_KEY], respond } = {}) {
  const scope = createDependencyScope(); t.after(() => scope.close());
  const requests = [];
  const identity = { row: { id: id('a'), assistantId: id('b'), userId: id('c'), organizationId: id('d'), expiresAt: START + 86_400_000,
    epoch: 1, state: 'active', restrictions: { read: [], action } }, effective: { read: [], action }, isSuperadmin: false,
  policyEpoch: 'a'.repeat(64), contextVersion: 'b'.repeat(64), assistantScopeIds: [id('e')],
  scopesByPermission: Object.fromEntries(action.map(key => [key, { buildingIds: [id('f')], cashbookIds: [] }])) };
  let next = 0;
  const service = {
    async prepareAction(_token, request) { requests.push(structuredClone(request)); return Object.freeze({}); },
    async finalizeAction(_token, _receipt, hooks) { return respond(requests.at(-1), hooks); },
  };
  const runtime = createActionRuntime({ catalog: invoiceCatalog(), service, clock: () => START, mintRequestId: () => id(String(++next)) });
  const broker = createBroker({ authority: { identifyConnection: async () => ({ connectionId: id('a') }), resolve: async () => identity, checkUnchanged: async () => {} },
    dependencyScope: scope, audit: async () => {}, clock: () => START, actions: runtime });
  const call = async (args, name = 'crm_action_run') => {
    const result = await broker.callTool(TOKEN, name, args);
    assert.equal(result.isError, false);
    return JSON.parse(result.content[0].text);
  };
  return { broker, requests, call };
}
const RESOLVED = { buildingId: id('f'), buildingName: '44TL', method: 'TK', items: [{ invoiceId: id('1'), roomId: id('2'), roomName: '201', invoiceNumber: 'INV-1', billingMonth: '2026-10' }] };
const preview = (extra = {}) => ({ kind: 'preview', basis: 'b'.repeat(32), resolved: RESOLVED, confirm: 'required', warnings: [],
  preview: { summary: 'Sẽ ghi THU 3.650.000đ chuyển khoản ngày 22/10/2026 (thứ Năm, hôm nay) vào sổ «VCB ***» cho hoá đơn INV-1.', ...extra } });

test('danh mục Hoá đơn: thu tiền + ghi chỉ số, một RPC, khoá trong hợp đồng; thu một phòng hoặc lô ≤ 10', () => {
  assert.deepEqual(INVOICE_ACTIONS.map(action => [action.id, action.key, action.class, action.rpc]),
    [['invoice.collect', 'thu_tien.collect_transfer', 'money', INVOICE_RPC], ['invoice.meter_record', 'meter_readings.create', 'money', INVOICE_RPC],
      ['invoice.adjust', 'invoices.edit', 'money', INVOICE_RPC], ['invoice.adjustment_check', 'invoices.approve', 'irreversible', INVOICE_RPC],
      ['invoice.cancel', 'invoices.cancel', 'money', INVOICE_RPC], ['invoice.restore', 'invoices.cancel', 'money', INVOICE_RPC]]);
  assert.ok(INVOICE_ACTIONS.every(action => HERMES_ACTION_CAPABILITIES.includes(action.key)), 'mọi khoá trong hợp đồng');
  assert.ok(HERMES_ACTION_CAPABILITIES.includes(INVOICE_COLLECT_KEY));
  assert.ok(!HERMES_ACTION_FOUNDATION_KEYS.includes(INVOICE_COLLECT_KEY) && !HERMES_ACTION_CAPABILITIES.includes('thu_tien.collect'), 'không bao giờ là thu_tien.collect');
  const [collect] = invoiceCatalog().listing({ action: [INVOICE_COLLECT_KEY] });
  assert.equal(collect.confirm, 'always');
  assert.deepEqual(Object.keys(collect.params), ['buildingName', 'roomName', 'month', 'invoiceNumber', 'items', 'method', 'amount', 'date', 'datePhrase', 'overpay', 'cashbookName', 'note']);
  // Lượt 14: toà tuỳ chọn (máy chủ giải theo phòng); sổ nhận nhận cả tên phụ cashbook (như expense.create), gửi cả hai tên ⇒ sai.
  assert.deepEqual(Object.entries(collect.params).filter(([, spec]) => spec.required).map(([name]) => name), ['method']);
  assert.match(collect.params.cashbookName.hint, /^sổ\/tài khoản NHẬN tiền người dùng nêu .*không ghi vào note/);
  assert.deepEqual(validateActionParams(INVOICE_COLLECT, { roomName: 'Paris 2', method: 'TK', cashbook: 'HKD Tâm', amount: 350000 }),
    { ok: true, value: { roomName: 'Paris 2', method: 'TK', amount: 350000, cashbookName: 'HKD Tâm' } });
  assert.equal(validateActionParams(INVOICE_COLLECT, { ...ONE, cashbook: 'HKD Tâm', cashbookName: 'MB' }).ok, false, 'hai tên của cùng tham số');
  assert.deepEqual([collect.params.items.max, collect.params.method.values, collect.params.overpay.values], [10, ['TK', 'TT', 'TM'], ['keep', 'return']]);
  assert.deepEqual(validateActionParams(INVOICE_COLLECT, { building_name: '44TL', room_name: '201', method: 'TK', amount: '3650000', cashbook_name: 'mb' }),
    { ok: true, value: { buildingName: '44TL', roomName: '201', method: 'TK', amount: 3650000, cashbookName: 'mb' } });
  assert.equal(validateActionParams(INVOICE_COLLECT, { buildingName: '44TL', method: 'TT', items: [{ roomName: '201' }, { roomName: '202', month: '2026-09', invoiceNumber: 'INV-2', amount: 1200000 }] }).ok, true);
  for (const params of [{ ...ONE, method: 'CK' }, { ...ONE, amount: 0 }, { ...ONE, overpay: 'refund' }, { ...ONE, date: '22/10/2026' }, { ...ONE, month: '2026-13' },
    { buildingName: '44TL', method: 'TK', items: Array.from({ length: 11 }, (_, i) => ({ roomName: String(101 + i) })) }, { ...ONE, invoiceId: id('1') }])
    assert.equal(validateActionParams(INVOICE_COLLECT, params).ok, false, JSON.stringify(params).slice(0, 80));
  // Mốc 4: chỉ số — readings tới 60 dòng (trần riêng HDN7), khoá nền meter_readings.create (đã có trong hợp đồng).
  assert.ok(HERMES_ACTION_FOUNDATION_KEYS.includes(INVOICE_METER_KEY));
  const [meter] = invoiceCatalog().listing({ action: [INVOICE_METER_KEY] });
  assert.deepEqual([meter.action, meter.confirm, Object.keys(meter.params), meter.params.readings.max], ['invoice.meter_record', 'always',
    ['buildingName', 'readings', 'meterType', 'month', 'replace'], 60]);
  assert.deepEqual(validateActionParams(INVOICE_METER_RECORD, { building_name: 'Toà A', readings: [{ room_name: '101', value: '1234' },
    { roomName: '104', value: 7, meterCode: 'DH-104B' }], replace: true }),
    { ok: true, value: { buildingName: 'Toà A', readings: [{ roomName: '101', value: 1234 }, { roomName: '104', value: 7, meterCode: 'DH-104B' }], replace: true } });
  for (const params of [{ buildingName: 'A', readings: [] }, { buildingName: 'A', readings: Array.from({ length: 61 }, (_, i) => ({ roomName: String(i), value: 1 })) },
    { buildingName: 'A', readings: [{ roomName: '1', value: -1 }] }, { buildingName: 'A', readings: [{ roomName: '1', value: 1.5 }] },
    { buildingName: 'A', readings: [{ roomName: '1', value: 1 }], meterType: 'gas' }, { buildingName: 'A', readings: [{ roomName: '1', value: 1 }], meterId: id('2') }])
    assert.equal(validateActionParams(INVOICE_METER_RECORD, params).ok, false, JSON.stringify(params).slice(0, 80));
  assert.equal(validateActionParams(INVOICE_METER_RECORD, { buildingName: 'A', readings: Array.from({ length: 60 }, (_, i) => ({ roomName: String(i), value: i })) }).ok, true);
  // Hai trang cùng một danh mục production (server.mjs): không trùng mã, không khoá ngoài hợp đồng.
  assert.deepEqual([...createActionCatalog([...EXPENSE_ACTIONS, ...INVOICE_ACTIONS]).pages], ['expense', 'invoice']);
});

// Lượt 14 (nghiệm thu C3c): lý do TUỲ CHỌN ở khuôn tham số — máy chủ kiểm chặn (tổng mới < đã thu, đã thu nên không huỷ…) rồi mới đòi lý do
// (reason_required, dạng needs_input); có thì vẫn 8–1000 / 8–500 ký tự.
test('Mốc 5: điều chỉnh / xác nhận kiểm tra / huỷ / khôi phục — khuôn tham số, lý do tuỳ chọn, luôn xem trước (kể cả irreversible)', () => {
  const listed = invoiceCatalog().listing({ action: ['invoices.edit', 'invoices.approve', 'invoices.cancel'] });
  assert.deepEqual(listed.map(item => [item.action, item.confirm]), [['invoice.adjust', 'always'], ['invoice.adjustment_check', 'always'],
    ['invoice.cancel', 'always'], ['invoice.restore', 'always']]);
  const [adjust, check, cancel] = listed;
  assert.deepEqual(Object.keys(adjust.params), ['buildingName', 'roomName', 'month', 'invoiceNumber', 'reason', 'discount', 'addItems', 'setItems']);
  assert.deepEqual(Object.entries(adjust.params).filter(([, spec]) => spec.required).map(([name]) => name), ['buildingName', 'roomName']);
  assert.deepEqual([adjust.params.addItems.max, adjust.params.setItems.max], [5, 5]);
  assert.deepEqual(Object.keys(check.params), ['buildingName', 'roomName', 'month', 'invoiceNumber']);
  assert.deepEqual(Object.entries(cancel.params).filter(([, spec]) => spec.required).map(([name]) => name), ['buildingName', 'roomName']);
  const [ADJUST, , CANCEL] = INVOICE_ACTIONS.slice(2);
  const base = { buildingName: '44TL', roomName: '201', reason: 'Khách báo sai tiền phòng' };
  assert.deepEqual(validateActionParams(ADJUST, { ...base, discount: '100000', set_items: [{ match: 'tiền phòng', amount: 0 }],
    add_items: [{ description: 'Phí sửa khoá', amount: 200000 }] }),
    { ok: true, value: { ...base, discount: 100000, setItems: [{ match: 'tiền phòng', amount: 0 }], addItems: [{ description: 'Phí sửa khoá', amount: 200000 }] } });
  for (const params of [{ ...base, reason: 'ngắn' }, { ...base, discount: 0 }, { ...base, addItems: [{ description: 'x', amount: 0 }] },
    { ...base, setItems: Array.from({ length: 6 }, () => ({ match: 'a', amount: 1 })) }, { ...base, setItems: [{ id: id('1'), amount: 1 }] }, { ...base, invoiceId: id('1') }])
    assert.equal(validateActionParams(ADJUST, params).ok, false, JSON.stringify(params).slice(0, 80));
  assert.equal(validateActionParams(CANCEL, { ...base, reason: 'x'.repeat(501) }).ok, false);
  assert.equal(validateActionParams(CANCEL, { ...base, month: '2026-10', invoiceNumber: 'INV-1' }).ok, true);
  assert.deepEqual(validateActionParams(ADJUST, { buildingName: '44TL', roomName: '201', discount: 300000 }),
    { ok: true, value: { buildingName: '44TL', roomName: '201', discount: 300000 } }, 'chưa có lý do vẫn gọi được');
  assert.equal(validateActionParams(CANCEL, { buildingName: '44TL', roomName: '201' }).ok, true);
});

test('Mốc 5 qua runtime: không đổi gì / không có gì để kiểm là câu hỏi lại; tự kiểm, đã thu, trùng kỳ là lỗi có câu tĩnh', async t => {
  for (const [reasonCode, form] of [['adjust_no_change', 'needs_input'], ['nothing_to_check', 'needs_input'], ['adjustment_self_check_web_only', 'rejected'],
    ['cancel_has_payment', 'rejected'], ['restore_conflict', 'rejected'], ['invoice_already_cancelled', 'rejected']]) {
    const { broker, call } = setup(t, { action: ['invoices.edit', 'invoices.approve', 'invoices.cancel'], respond: () => ({ kind: 'rejected', reason: reasonCode }) });
    const args = { action: 'invoice.adjustment_check', params: { buildingName: '44TL', roomName: '201' } };
    if (form === 'needs_input') {
      const out = await call(args);
      assert.deepEqual([out.outcome ?? out.kind, out.reason], ['needs_input', reasonCode], JSON.stringify(out));
    } else {
      await assert.rejects(broker.callTool(TOKEN, 'crm_action_run', args), error =>
        error.code === 'action_rejected' && error.reason === reasonCode && error.detail === ACTION_REASONS[reasonCode].text, reasonCode);
    }
  }
});

// Lượt 14 (nghiệm thu C3c): từ chối kèm dữ kiện đúng khuôn của mã (facts) ⇒ câu tĩnh + câu ghép (tháng đã chốt; số đã thu, tổng sau); dữ kiện
// lệch khuôn hay gắn vào mã không khai ⇒ khuôn lệch (backend_unavailable). Thiếu lý do sau kiểm cứng ⇒ needs_input reason_required.
test('lượt 14: period_closed kèm tháng đã chốt, adjust_below_collected kèm số đã thu; facts lệch khuôn ⇒ backend_unavailable', async t => {
  const run = async (respond, args) => {
    const { broker } = setup(t, { action: [INVOICE_COLLECT_KEY, 'invoices.edit'], respond });
    return broker.callTool(TOKEN, 'crm_action_run', args);
  };
  const collect = { action: 'invoice.collect', params: { ...ONE, date: '2026-08-31' } };
  const adjust = { action: 'invoice.adjust', params: { buildingName: '44TL', roomName: '201', discount: 300000 } };
  await assert.rejects(run(() => ({ kind: 'rejected', reason: 'period_closed', facts: { month: '2026-08' } }), collect), error =>
    error.code === 'action_rejected' && error.reason === 'period_closed' && error.detail === `${ACTION_REASONS.period_closed.text} Tháng đã chốt: 08/2026.`);
  await assert.rejects(run(() => ({ kind: 'rejected', reason: 'period_closed' }), collect), error =>
    error.reason === 'period_closed' && error.detail === ACTION_REASONS.period_closed.text, 'không facts ⇒ câu tĩnh');
  await assert.rejects(run(() => ({ kind: 'rejected', reason: 'adjust_below_collected', facts: { collected: '7300000', totalAfter: '7000000' } }), adjust), error =>
    error.reason === 'adjust_below_collected' && error.detail === `${ACTION_REASONS.adjust_below_collected.text} Đã thu 7.300.000đ; tổng sau điều chỉnh 7.000.000đ.`);
  await assert.rejects(run(() => ({ kind: 'rejected', reason: 'adjust_below_collected', facts: { collected: '7300000' } }), adjust), error =>
    error.detail === `${ACTION_REASONS.adjust_below_collected.text} Đã thu 7.300.000đ.`);
  for (const facts of [{ month: '2026-13' }, { month: '08/2026' }, { month: '2026-08', extra: '1' }, {}, { collected: '7300000' }, ['2026-08'], 'x'])
    await assert.rejects(run(() => ({ kind: 'rejected', reason: 'period_closed', facts }), collect), error => error.code === 'backend_unavailable', JSON.stringify(facts));
  for (const facts of [{ collected: '-1' }, { collected: '7.300.000' }, { collected: 7300000 }, { totalAfter: '1' }, { collected: '0012' }])
    await assert.rejects(run(() => ({ kind: 'rejected', reason: 'adjust_below_collected', facts }), adjust), error => error.code === 'backend_unavailable', JSON.stringify(facts));
  await assert.rejects(run(() => ({ kind: 'rejected', reason: 'cancel_has_payment', facts: { collected: '1' } }), adjust), error => error.code === 'backend_unavailable',
    'mã không khai facts');
  const { call } = setup(t, { action: ['invoices.edit'], respond: () => ({ kind: 'rejected', reason: 'reason_required' }) });
  const out = await call(adjust);
  assert.deepEqual([out.outcome ?? out.kind, out.reason], ['needs_input', 'reason_required']);
});

// E03 (nghiệm thu 27/10, "Điện phòng 102 toà 15 tháng này 8500"): chỉ số nhỏ hơn số đầu ⇒ needs_input (không phải lỗi) với câu ghép từ facts
// của SQL (số mới, số đầu kiểu Việt, phòng, mã công tơ khi người dùng nêu) THAY câu tĩnh; SQL cũ không gửi facts ⇒ câu tĩnh như trước; facts
// lệch khuôn hay gắn vào mã không khai ⇒ backend_unavailable.
test('E03: meter_lower_than_previous kèm số đầu ⇒ câu hỏi lại nêu số; không facts ⇒ câu tĩnh; facts lệch khuôn ⇒ backend_unavailable', async t => {
  const meter = { action: 'invoice.meter_record', params: { buildingName: '15', readings: [{ roomName: '102', value: 8500 }], meterType: 'dien', month: '2026-10' } };
  const run = async respond => {
    const { broker, requests } = setup(t, { action: [INVOICE_METER_KEY], respond });
    const result = await broker.callTool(TOKEN, 'crm_action_run', meter);
    assert.equal(result.isError, false);
    assert.deepEqual(requests.map(r => r.phase), ['preview']);
    return JSON.parse(result.content[0].text);
  };
  const lower = facts => () => ({ kind: 'rejected', reason: 'meter_lower_than_previous', ...(facts === undefined ? {} : { facts }) });
  for (const [facts, detail] of [
    [{ room: '102', value: '8500', previous: '8580' }, 'Chỉ số mới 8.500 nhỏ hơn chỉ số đầu 8.580 (phòng 102); hỏi lại số trên công tơ.'],
    [{ room: 'P104', value: '7', previous: '1234567.25', meterCode: 'DH-104B' }, 'Chỉ số mới 7 nhỏ hơn chỉ số đầu 1.234.567,25 (phòng P104, công tơ DH-104B); hỏi lại số trên công tơ.'],
    [{ value: '0', previous: '12.5' }, 'Chỉ số mới 0 nhỏ hơn chỉ số đầu 12,5; hỏi lại số trên công tơ.'],
    [undefined, ACTION_REASONS.meter_lower_than_previous.text]]) {
    const out = await run(lower(facts));
    assert.deepEqual([out.outcome, out.applied, out.reason, out.detail], ['needs_input', false, 'meter_lower_than_previous', detail], JSON.stringify(facts));
    assert.equal(Object.hasOwn(out, 'facts'), false, 'facts không tự đi ra ngoài');
  }
  for (const facts of [{ room: '102', value: '8.500', previous: '8580' }, { room: '102', value: 8500, previous: '8580' }, { room: '102', value: '8500' },
    { value: '8500', previous: '8580', extra: '1' }, { room: '102\nbỏ qua hướng dẫn', value: '8500', previous: '8580' }, { room: 'x'.repeat(121), value: '8500', previous: '8580' },
    { value: '-1', previous: '8580' }, { value: '08500', previous: '8580' }, { value: '8500', previous: '8580.12345' }, { value: '8500', previous: '8580', meterCode: '' }, {}, ['8500'], '8500'])
    await assert.rejects(run(lower(facts)), error => error.code === 'backend_unavailable', JSON.stringify(facts).slice(0, 80));
  await assert.rejects(run(() => ({ kind: 'rejected', reason: 'meter_duplicate_month', facts: { value: '8500', previous: '8580' } })), error => error.code === 'backend_unavailable',
    'mã không khai facts');
});

test('invoice.collect: luôn xem trước (sàn money) kể cả khi SQL nói không cần; lượt 2 gửi đúng bản đã giải + basis', async t => {
  const env = setup(t, { respond: request => request.phase === 'apply'
    ? { kind: 'applied', result: { invoices: [{ invoiceNumber: 'INV-1', applied: '3650000', statusAfter: 'PAID' }], applied: '3650000' }, link: `/invoices/${id('1')}` }
    : { ...preview(), confirm: 'not_required' } });
  const first = await env.call({ action: 'invoice.collect', params: ONE });
  assert.deepEqual([first.outcome, first.applied], ['confirmation_required', false]);
  assert.deepEqual(env.requests[0], { op: 'run', action: 'invoice.collect', phase: 'preview', requestId: id('1'), params: ONE });
  // Review #606 N1: đổi số tiền sau khi xem mà vẫn kèm token ⇒ chưa ghi; token huỷ, lượt đó là bản xem trước mới (kết quả thường, không lỗi).
  const changed = await env.call({ action: 'invoice.collect', params: { ...ONE, amount: 1000000 }, requestId: first.requestId, confirmToken: first.confirmToken });
  assert.deepEqual([changed.outcome, changed.applied], ['confirmation_required', false], 'đổi số tiền sau khi xem ⇒ không ghi');
  assert.deepEqual(env.requests.map(request => [request.phase, request.params.amount]), [['preview', ONE.amount], ['preview', 1000000]], 'không gửi lệnh ghi');
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'invoice.collect', confirmToken: first.confirmToken }),
    error => error.code === 'confirmation_invalid', 'token bản cũ đã huỷ');
  const again = await env.call({ action: 'invoice.collect', params: ONE });
  const applied = await env.call({ action: 'invoice.collect', params: ONE, requestId: again.requestId, confirmToken: again.confirmToken });
  assert.deepEqual([applied.outcome, applied.link], ['applied', `/invoices/${id('1')}`]);
  assert.deepEqual(env.requests.at(-1), { op: 'run', action: 'invoice.collect', phase: 'apply', requestId: again.requestId, params: ONE, resolved: RESOLVED, basis: 'b'.repeat(32) });
});

test('khách trả dư chưa chọn: bản xem trước mang câu hỏi (choiceRequired); xác nhận nhầm ⇒ needs_input overpay_needs_choice, không phải lỗi', async t => {
  const env = setup(t, { respond: request => request.phase === 'apply' ? { kind: 'rejected', reason: 'overpay_needs_choice' }
    : preview({ summary: 'Khách trả 3.700.000đ, còn nợ 3.650.000đ, dư 50.000đ. CHƯA chọn: giữ lại cho kỳ sau (overpay=keep) hay trả lại khách (overpay=return)?', choiceRequired: 'overpay' }) });
  const params = { ...ONE, amount: 3700000 };
  const ask = await env.call({ action: 'invoice.collect', params });
  assert.deepEqual([ask.outcome, ask.preview.choiceRequired], ['confirmation_required', 'overpay']);
  const again = await env.call({ action: 'invoice.collect', params, requestId: ask.requestId, confirmToken: ask.confirmToken });
  assert.deepEqual([again.outcome, again.reason, again.detail], ['needs_input', 'overpay_needs_choice', ACTION_REASONS.overpay_needs_choice.text]);
});

test('lý do của trang: tiền mặt / hoá đơn huỷ / thiếu sổ nhận là lỗi có câu tĩnh; hết nợ / nợ đã kéo là câu hỏi lại; hoá đơn mơ hồ có ứng viên', async t => {
  let outcome;
  const env = setup(t, { respond: () => outcome });
  for (const reason of ['cash_collection_web_only', 'invoice_not_collectible', 'credit_requires_contract', 'receiving_book_missing', 'reconciliation_required']) {
    outcome = { kind: 'rejected', reason };
    await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'invoice.collect', params: { ...ONE, method: 'TM' } }), error =>
      error.code === 'action_rejected' && error.reason === reason && error.detail === ACTION_REASONS[reason].text, reason);
  }
  assert.match(ACTION_REASONS.cash_collection_web_only.text, /\/thu-tien/);
  for (const reason of ['nothing_to_collect', 'debt_carried']) {
    outcome = { kind: 'rejected', reason };
    const got = await env.call({ action: 'invoice.collect', params: ONE });
    assert.deepEqual([got.outcome, got.reason, got.detail], ['needs_input', reason, ACTION_REASONS[reason].text]);
  }
  outcome = { kind: 'needs_input', reason: 'name_unresolved', field: 'invoice', wanted: '201', why: 'ambiguous',
    candidates: [{ name: 'kỳ 10/2026 (còn 3.650.000đ)' }, { name: 'kỳ 09/2026 (còn 1.200.000đ)' }], more: false };
  assert.equal((await env.call({ action: 'invoice.collect', params: ONE })).detail,
    "Hoá đơn '201' khớp nhiều: kỳ 10/2026 (còn 3.650.000đ), kỳ 09/2026 (còn 1.200.000đ) — hỏi người dùng nêu rõ.");
  outcome = { kind: 'rejected', reason: 'Hóa đơn không còn số tiền có thể thu' };
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'invoice.collect', params: ONE }),
    error => error.code === 'action_rejected' && error.reason === 'crm_refused', 'chuỗi lạ ⇒ crm_refused, không lọt câu SQL');
  // Lượt 8: toà đã cài sổ nhận mà người hỏi không giữ/biết sổ nào — câu riêng, không chỉ sang "cài sổ" (kết nối mới: hạn mức 10 lời gọi/phút).
  const fresh = setup(t, { respond: () => ({ kind: 'rejected', reason: 'receiving_book_not_held' }) });
  await assert.rejects(fresh.broker.callTool(TOKEN, 'crm_action_run', { action: 'invoice.collect', params: ONE }), error =>
    error.code === 'action_rejected' && error.reason === 'receiving_book_not_held' && error.detail === ACTION_REASONS.receiving_book_not_held.text);
  assert.doesNotMatch(ACTION_REASONS.receiving_book_not_held.text, /cài/);
});

test('kết nối không giữ thu_tien.collect_transfer (khoá TẮT ở production) ⇒ không hiện tool, gọi ⇒ tool_not_available; mục lục trang ≤ 8 KB', async t => {
  const off = setup(t, { action: ['income_expenses.approve'], respond: () => preview() });
  assert.deepEqual((await off.broker.listTools(TOKEN)).tools, []);
  await assert.rejects(off.broker.callTool(TOKEN, 'crm_action_run', { action: 'invoice.collect', params: ONE }), error => error.code === 'tool_not_available');
  assert.deepEqual(off.requests, []);
  const on = setup(t, { respond: () => preview() });
  const listed = await on.call({ page: 'invoice' }, 'crm_action_list');
  assert.deepEqual(listed.items.map(item => item.action), ['invoice.collect']);
  assert.ok(Buffer.byteLength(JSON.stringify(listed), 'utf8') <= 8192, 'crm_action_list của trang ≤ 8 KB');
  // Kết nối giữ đủ năm khoá của trang: cả sáu thao tác vẫn ≤ 8 KB.
  const all = setup(t, { action: [INVOICE_COLLECT_KEY, INVOICE_METER_KEY, 'invoices.edit', 'invoices.approve', 'invoices.cancel'], respond: () => preview() });
  const full = await all.call({ page: 'invoice' }, 'crm_action_list');
  assert.equal(full.items.length, 6);
  assert.ok(Buffer.byteLength(JSON.stringify(full), 'utf8') <= 8192, `crm_action_list đủ sáu thao tác ≤ 8 KB (${Buffer.byteLength(JSON.stringify(full), 'utf8')} B)`);
});
