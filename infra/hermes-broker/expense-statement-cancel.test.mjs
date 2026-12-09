// Bảng kê Zalo, Đợt 3b (09/12/2026), tầng connector: huỷ cả đợt (expense.statement_cancel) qua khung Đợt 1 (xem trước + confirmToken + câu
// đồng ý), biên nhận / tin kết quả dựng tất định, dữ kiện của các mã từ chối; 1–6 ảnh; dòng thu hồi chia theo toà (part). Cổng dịch vụ giả như
// expense-actions.test.mjs; SQL thật ở expense-statement-cancel-sql.test.mjs. Số giả, tên giả.
import test from 'node:test';
import assert from 'node:assert/strict';
import './external-group-mount.mjs';
import { actionFacts, createBroker, rejectedDetail } from './broker.mjs';
import { createDependencyScope } from './dependency-scope.mjs';
import { validateActionParams } from './action-catalog.mjs';
import { createActionRuntime } from './action-runtime.mjs';
import { EXPENSE_STATEMENT, EXPENSE_STATEMENT_CANCEL, expenseCatalog } from './expense-actions-contract.mjs';
import { STATEMENT_CANCEL_LINE, statementPreview, statementPreviewText, statementReceipt } from './expense-statement-receipt.mjs';
import { STATEMENT_CANCEL_GUIDANCE, statementCancelReceipt } from './expense-statement-cancel.mjs';
import { STATEMENT_SPLIT_DETAIL, expenseStatementTotalsGaps, expenseStatementTotalsProblem } from './expense-statement-input.mjs';
import { statementBatchLine } from '../../worker/lib/hermes-native-statement.js';

const id = n => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const TOKEN = `hc_${'A'.repeat(43)}`;
const START = Date.parse('2026-12-09T05:00:00.000Z');
// Review #612 Q1: huỷ đợt dùng khoá huỷ phiếu income_expenses.cancel (như expense.cancel), cộng bộ khoá lập bảng kê.
const KEYS = ['income_expenses.statement_create', 'income_expenses.create', 'income_expenses.add_photo', 'income_expenses.cancel'];
const BATCH = 'BK-AC34MN';

function setup(t, { action = KEYS, respond } = {}) {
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
  const runtime = createActionRuntime({ catalog: expenseCatalog(), service, clock: () => START, mintRequestId: () => id(String(++next)) });
  const broker = createBroker({ authority: { identifyConnection: async () => ({ connectionId: id('a') }), resolve: async () => identity,
    checkUnchanged: async () => {} }, dependencyScope: scope, audit: async () => {}, clock: () => START, actions: runtime });
  const call = async (args, name = 'crm_action_run') => {
    const result = await broker.callTool(TOKEN, name, args);
    assert.equal(result.isError, false);
    return JSON.parse(result.content[0].text);
  };
  return { broker, requests, call };
}

const RESULT = Object.freeze({ batchCode: BATCH, expenseVouchers: 2, expenseTotal: 650000, incomeVouchers: 1, incomeTotal: 20000, reversed: 1,
  vouchers: [{ code: 'PC2612001', kind: 'expense', amount: 300000, reversed: true }, { code: 'PC2612002', kind: 'expense', amount: 350000, reversed: false },
    { code: 'PT2612001', kind: 'income', amount: 20000, reversed: false }] });
const RESOLVED = { orderId: id('7'), batchCode: BATCH };

test('Đợt 3b: huỷ đợt luôn xem trước + confirmToken + câu đồng ý; lượt 2 gửi đúng đợt đã giải + basis; biên nhận thành tin kết quả', async t => {
  const env = setup(t, { respond: request => request.phase === 'apply' ? { kind: 'applied', result: structuredClone(RESULT), link: '/income-expense' }
    : { kind: 'preview', preview: { summary: 'Huỷ cả đợt bảng kê BK-AC34MN: 2 phiếu chi, tổng 650.000 đ', batchCode: BATCH }, basis: 'c'.repeat(32),
      resolved: RESOLVED, confirm: 'required', warnings: ['1 phiếu đã vào sổ: huỷ sẽ tạo bút toán đảo vào sổ, KHÔNG khôi phục được'] } });
  const listing = await env.call({ page: 'expense' }, 'crm_action_list');
  const entry = listing.items.find(item => item.action === 'expense.statement_cancel');
  assert.deepEqual([entry.confirm, Object.keys(entry.params)], ['always', ['batchCode', 'staleReply']]);
  assert.ok(entry.consentText, 'thao tác không lùi được ⇒ lượt xác nhận đòi câu đồng ý');
  for (const params of [{}, { batchCode: BATCH }]) {
    const first = await env.call({ action: 'expense.statement_cancel', params });
    assert.deepEqual([first.outcome, env.requests.at(-1).phase], ['confirmation_required', 'preview']);
    assert.ok(first.warnings.some(w => /bút toán đảo/.test(w)));
    // Thiếu câu đồng ý ⇒ không gửi lượt ghi nào.
    const before = env.requests.length;
    const noConsent = await env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.statement_cancel', confirmToken: first.confirmToken })
      .then(r => JSON.parse(r.content[0].text), e => ({ code: e.code }));
    assert.notEqual(noConsent.outcome, 'applied'); assert.equal(env.requests.length, before);
    const again = await env.call({ action: 'expense.statement_cancel', params });
    // Review #612 N1: câu RA LỆNH (kể cả mở đầu bằng «ok») không bao giờ là lời đồng ý ⇒ không có đường xem trước rồi huỷ luôn bằng chính câu
    // yêu cầu; không lượt ghi nào tới SQL. Chỉ câu đáp thuần («ok», «đồng ý») ở tin sau mới qua.
    for (const command of ['huỷ đợt', 'ok huỷ cả đợt đi', 'huỷ đi', 'Ok em, huỷ đợt vừa rồi', 'huỷ đợt BK-AC34MN']) {
      const sent = env.requests.length;
      const refused = await env.call({ action: 'expense.statement_cancel', confirmToken: again.confirmToken, consentText: command });
      assert.deepEqual([refused.outcome, refused.reason], ['needs_input', 'consent_unclear'], command);
      assert.equal(env.requests.length, sent, command);
    }
    const applied = await env.call({ action: 'expense.statement_cancel', confirmToken: again.confirmToken, consentText: 'ok' });
    assert.equal(applied.outcome, 'applied');
    assert.deepEqual(env.requests.at(-1), { op: 'run', action: 'expense.statement_cancel', phase: 'apply', requestId: again.requestId, params,
      resolved: RESOLVED, basis: 'c'.repeat(32) });
    assert.equal(applied.huongDan, STATEMENT_CANCEL_GUIDANCE);
    assert.equal(applied.result.tinKetQua, 'Đã huỷ cả đợt bảng kê BK-AC34MN: 2 phiếu chi, tổng 650.000 đ; 1 phiếu thu, tổng 20.000 đ.\n'
      + 'Phiếu đã huỷ: PC2612001, PC2612002, PT2612001.\n1 phiếu đã vào sổ nên CRM ghi bút toán đảo vào sổ.\nMuốn lập lại thì gửi lại bảng kê (là đợt mới).');
  }
  // Mã đợt sai khuôn ⇒ chặn ở khuôn tham số (không tới SQL).
  const sent = env.requests.length;
  assert.equal((await env.call({ action: 'expense.statement_cancel', params: { batchCode: 'BK-12' } })).outcome, 'needs_input');
  assert.equal(env.requests.length, sent);
  // Kết nối không lập được bảng kê ⇒ không có thao tác huỷ đợt.
  const partial = setup(t, { action: ['income_expenses.statement_create', 'income_expenses.cancel'], respond: assert.fail });
  await assert.rejects(partial.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.statement_cancel', params: {} }),
    error => ['tool_not_available', 'action_rejected'].includes(error.code));
  const withCreate = setup(t, { action: ['income_expenses.statement_create', 'income_expenses.create', 'income_expenses.cancel'], respond: assert.fail });
  assert.equal((await withCreate.call({ page: 'expense' }, 'crm_action_list')).items.some(item => item.action === 'expense.statement_cancel'), false);
  // Review #612 Q1: lập được bảng kê nhưng kết nối không có khoá huỷ phiếu ⇒ không có thao tác huỷ đợt.
  const noCancel = setup(t, { action: KEYS.filter(key => key !== 'income_expenses.cancel'), respond: assert.fail });
  const noCancelList = await noCancel.call({ page: 'expense' }, 'crm_action_list');
  assert.deepEqual(['expense.statement_create', 'expense.statement_cancel'].map(action => noCancelList.items.some(item => item.action === action)), [true, false]);
  await assert.rejects(noCancel.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.statement_cancel', params: {} }),
    error => ['tool_not_available', 'action_rejected'].includes(error.code));
  assert.equal(partial.requests.length + withCreate.requests.length + noCancel.requests.length, 0);
});

test('Đợt 3b: biên nhận huỷ đợt khuôn đóng — lệch số / khoá lạ / mã sai ⇒ từ chối', () => {
  assert.equal(statementCancelReceipt(structuredClone(RESULT)).vouchers.length, 3);
  for (const bad of [{ ...RESULT, extra: 1 }, { ...RESULT, batchCode: 'BK-0000O0' }, { ...RESULT, expenseTotal: 650001 }, { ...RESULT, reversed: 0 },
    { ...RESULT, expenseVouchers: 1, incomeVouchers: 2 }, { ...RESULT, vouchers: RESULT.vouchers.slice(1) },
    { ...RESULT, vouchers: [{ ...RESULT.vouchers[0], code: 'PC\n1' }, ...RESULT.vouchers.slice(1)] }]) {
    assert.throws(() => statementCancelReceipt(structuredClone(bad)), /invalid_expense_statement_cancel_receipt/, JSON.stringify(bad).slice(0, 80));
  }
});

test('Đợt 3b: dữ kiện của các mã huỷ đợt thành câu nêu đúng mã đợt, phiếu vướng và lối ra; sai khuôn ⇒ bỏ dữ kiện', () => {
  const blocked = actionFacts('statement_cancel_blocked', { batch: BATCH, summary: '2 phiếu chi, tổng 650.000 đ',
    blocked: 'PC2612002 (đã có người duyệt, chi hoặc sửa sau khi lập đợt)' });
  assert.match(rejectedDetail('statement_cancel_blocked', undefined, blocked),
    /^Không huỷ phiếu nào của đợt BK-AC34MN \(2 phiếu chi, tổng 650\.000 đ\): huỷ đợt là huỷ tất cả hoặc không huỷ gì\. Phiếu vướng: PC2612002 \(đã có người duyệt, chi hoặc sửa sau khi lập đợt\)\. Cách xử lý: /);
  const ambiguous = actionFacts('statement_batch_ambiguous', { batches: 'BK-AC34MN (ghi lúc 10:02 09/12, 3 phiếu); BK-DEF679 (ghi lúc 09:40 09/12, 1 phiếu)' });
  assert.match(rejectedDetail('statement_batch_ambiguous', undefined, ambiguous), /Hỏi người gửi MỘT câu huỷ đợt nào/);
  assert.match(rejectedDetail('statement_batch_expired', undefined, actionFacts('statement_batch_expired', { batch: BATCH })), /^Đợt BK-AC34MN ghi quá 24 giờ/);
  assert.match(rejectedDetail('statement_cancelled', undefined, actionFacts('statement_cancelled', { batch: BATCH })), /^Đợt BK-AC34MN đã huỷ trước đó/);
  for (const [code, facts] of [['statement_cancel_blocked', { batch: 'BK-1', summary: 'x', blocked: 'y' }], ['statement_batch_expired', { batch: BATCH, x: '1' }],
    ['statement_cancelled', { batch: BATCH + '\n' }], ['statement_batch_ambiguous', { batches: '' }]]) assert.equal(actionFacts(code, facts), undefined, code);
});

test('Đợt 3b: SQL trả rejected kèm dữ kiện ⇒ ambiguous là câu hỏi (needs_input), vướng là lỗi nêu từng phiếu', async t => {
  let outcome;
  const env = setup(t, { respond: () => outcome });
  outcome = { kind: 'rejected', reason: 'statement_batch_ambiguous', facts: { batches: 'BK-AC34MN (ghi lúc 10:02 09/12, 3 phiếu); BK-DEF679 (ghi lúc 09:40 09/12, 1 phiếu)' } };
  const asked = await env.call({ action: 'expense.statement_cancel', params: {} });
  assert.deepEqual([asked.outcome, asked.reason], ['needs_input', 'statement_batch_ambiguous']); assert.match(asked.detail, /BK-DEF679/);
  outcome = { kind: 'rejected', reason: 'statement_cancel_blocked', facts: { batch: BATCH, summary: '2 phiếu chi, tổng 650.000 đ', blocked: 'PC2612002 (đã bị huỷ trước đó)' } };
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.statement_cancel', params: { batchCode: BATCH } }),
    error => error.code === 'action_rejected' && error.reason === 'statement_cancel_blocked' && /PC2612002 \(đã bị huỷ trước đó\)/.test(error.detail));
  outcome = { kind: 'rejected', reason: 'statement_batch_none' };
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.statement_cancel', params: {} }),
    error => error.code === 'action_rejected' && error.reason === 'statement_batch_none');
});

const photo = n => ({ photoRef: 'zimg_' + String(n).repeat(32), sha256: String(n).repeat(64), mime: 'image/jpeg', bytes: 100 + n });
const item = { sourceRow: 1, buildingName: 'Toà A', amount: 300000, content: 'thay vòi nước' };
const plan = (photos, extra = {}) => ({ orderId: id('7'), items: [item], photos, totals: { count: 1, expense: 300000, offset: 0, paid: 300000 }, ...extra });

test('Đợt 3b: 1–6 ảnh qua khuôn tham số, 0 hoặc 7 ảnh bị chặn; biên nhận photoCount = số ảnh của lệnh; dòng cuối tin kết quả là mã đợt', () => {
  for (const n of [1, 2, 6]) assert.equal(validateActionParams(EXPENSE_STATEMENT, plan(Array.from({ length: n }, (_, i) => photo(i + 1)))).ok, true, String(n));
  for (const n of [0, 7]) assert.equal(validateActionParams(EXPENSE_STATEMENT, plan(Array.from({ length: n }, (_, i) => photo(i + 1)))).ok, false, String(n));
  assert.equal(validateActionParams(EXPENSE_STATEMENT_CANCEL, {}).ok, true);
  for (const n of [1, 6]) {
    const p = plan(Array.from({ length: n }, (_, i) => photo(i + 1)));
    const result = { batchCode: BATCH, totals: p.totals, voucherCount: 1, photoCount: n, vouchers: [{ sourceRow: 1, voucherId: id('6'), code: 'PC2612001',
      amount: 300000, approvalStatus: 'UNAPPROVED', postingStatus: 'PENDING', photoCount: n }] };
    const receipt = statementReceipt(result, p);
    assert.ok(receipt.tinKetQua.endsWith(`\nMỗi phiếu gắn ${n} ảnh bảng kê.\n${STATEMENT_CANCEL_LINE(BATCH)}`), receipt.tinKetQua);
    assert.equal(statementBatchLine(receipt.tinKetQua), BATCH, 'worker đọc đúng mã đợt ở dòng cuối');
    assert.throws(() => statementReceipt({ ...result, photoCount: n === 1 ? 2 : 1 }, p), /invalid_expense_statement_receipt/);
    assert.throws(() => statementReceipt({ ...result, batchCode: 'BK-AC34M' }, p), /invalid_expense_statement_receipt/);
    // Biên nhận cũ (đợt ghi trước migration Đợt 3b) không có mã ⇒ không có dòng huỷ đợt.
    const { batchCode, ...old } = result;
    assert.doesNotMatch(statementReceipt(old, p).tinKetQua, /huỷ đợt/);
  }
  // Trần 6 ở bộ kiểm biên nhận (lớp riêng, không dựa vào khuôn tham số): kế hoạch 7 ảnh lọt qua ⇒ biên nhận 7 ảnh vẫn bị từ chối.
  const seven = plan(Array.from({ length: 7 }, (_, i) => photo(i + 1)));
  assert.throws(() => statementReceipt({ batchCode: BATCH, totals: seven.totals, voucherCount: 1, photoCount: 7, vouchers: [{ sourceRow: 1,
    voucherId: id('6'), code: 'PC2612001', amount: 300000, approvalStatus: 'UNAPPROVED', postingStatus: 'PENDING', photoCount: 7 }] }, seven),
  /invalid_expense_statement_receipt/);
});

test('Đợt 3b: dòng thu hồi chia theo toà — khuôn hợp lệ / sai, bản xem trước nêu (phần k/n), biên nhận nhận đủ phần', () => {
  const income = (part, building, amount) => ({ sourceRow: 2, buildingName: building, amount, content: 'thợ mua lại máy cũ', ...(part ? { part } : {}) });
  const base = plan([photo(1), photo(2)]);
  const withIncomes = incomes => ({ ...base, incomes, totals: { count: 1, expense: 300000, offset: -incomes.reduce((s, r) => s + r.amount, 0),
    paid: 300000 - incomes.reduce((s, r) => s + r.amount, 0) } });
  const split = withIncomes([income(1, 'Toà A', 12000), income(2, 'Toà B', 8000)]);
  assert.equal(validateActionParams(EXPENSE_STATEMENT, split).ok, true);
  assert.equal(expenseStatementTotalsProblem(split), null);
  assert.deepEqual(expenseStatementTotalsGaps(split), [], 'mỗi phần cộng đúng số tiền của chính nó, không đếm dôi dòng gốc');
  assert.equal(expenseStatementTotalsProblem(withIncomes([income(undefined, 'Toà A', 20000)])), null, 'không chia ⇒ khuôn cũ');
  for (const bad of [[income(1, 'Toà A', 12000)], [income(1, 'Toà A', 12000), income(2, 'toà a', 8000)], [income(1, 'Toà A', 1), income(3, 'Toà B', 1)],
    [income(2, 'Toà A', 1), income(3, 'Toà B', 1)], [income(undefined, 'Toà A', 1), income(2, 'Toà B', 1)], [income(1, 'Toà A', 1), income(undefined, 'Toà B', 1)]]) {
    assert.equal(expenseStatementTotalsProblem(withIncomes(bad)), STATEMENT_SPLIT_DETAIL, JSON.stringify(bad));
  }
  // Hai dòng cùng số dòng, không dòng nào khai part ⇒ câu số dòng như trước Đợt 3b.
  assert.match(expenseStatementTotalsProblem(withIncomes([income(undefined, 'Toà A', 1), income(undefined, 'Toà B', 1)])), /^Số thứ tự dòng \(sourceRow\)/);
  // Bản xem trước của SQL (khuôn 20261209144613): mỗi phần một dòng, kèm part; nghi trùng khoá theo (sourceRow, part).
  const row = (r, building) => ({ sourceRow: 2, part: r, building, amount: r === 1 ? 12000 : 8000, content: 'thợ mua lại máy cũ', category: 'Bán đồ cũ', cashbook: 'Sổ A' });
  const preview = { voucherCount: 1, totals: split.totals, voucherDate: '2026-12-09', rows: [{ sourceRow: 1, building: 'Toà A', amount: 300000,
    content: 'thay vòi nước', category: 'Sửa chữa', cashbook: 'Sổ A' }], duplicates: [{ sourceRow: 2, part: 2 }],
  incomes: [row(1, 'Toà A'), row(2, 'Toà B')], incomeTotal: 20000, incomeMode: 'create' };
  const line = 'Trả lời "ok" vào tin này để lập 1 phiếu chi, tổng 300.000 đ và 2 phiếu thu, tổng 20.000 đ, thực trả 280.000 đ, ngày lập 09/12/2026, kể cả 1 dòng nghi trùng · mã XT-ACDEFH';
  const shown = statementPreview({ ...preview, line }, split);
  const text = statementPreviewText(shown);
  assert.match(text, /\n- Dòng 2 \(phần 1\/2\): thợ mua lại máy cũ · 12\.000 đ · Toà A/);
  assert.match(text, /\n- Dòng 2 \(phần 2\/2\): thợ mua lại máy cũ · 8\.000 đ · Toà B/);
  assert.match(text, /Nghi trùng phiếu đã có: dòng 2 \(phần 2\/2\) —/);
  assert.throws(() => statementPreview({ ...preview, line, incomes: [row(1, 'Toà A'), { ...row(2, 'Toà B'), part: 3 }] }, split), /invalid_expense_statement_preview/);
  const voucher = (sourceRow, part, amount, n) => ({ sourceRow, ...(part ? { part } : {}), voucherId: id(n), code: 'P' + n, amount, approvalStatus: 'APPROVED',
    postingStatus: 'POSTED', photoCount: 2 });
  const result = { totals: split.totals, voucherCount: 1, photoCount: 2, vouchers: [voucher(1, 0, 300000, '1')], incomeMode: 'create',
    incomeVouchers: [voucher(2, 1, 12000, '2'), voucher(2, 2, 8000, '3')] };
  assert.deepEqual(statementReceipt(result, split).incomeVouchers.map(v => [v.sourceRow, v.part]), [[2, 1], [2, 2]]);
  assert.throws(() => statementReceipt({ ...result, incomeVouchers: [voucher(2, 2, 12000, '2'), voucher(2, 1, 8000, '3')] }), /invalid_expense_statement_receipt/);
  assert.throws(() => statementReceipt({ ...result, incomeVouchers: [voucher(2, 1, 12000, '2')] }), /invalid_expense_statement_receipt/, 'nhóm chỉ một phần');
  assert.throws(() => statementReceipt({ ...result, vouchers: [voucher(1, 1, 300000, '1')] }), /invalid_expense_statement_receipt/, 'dòng chi không chia');
});

// Review #612 Q1 + C1 ở tầng connector: dòng «huỷ đợt · mã BK-» chỉ in khi kết nối có khoá huỷ; lệnh MỘT ảnh bỏ totals.paid trước SQL (không
// bao giờ tự ghi nhờ số «thực trả» mô hình tự điền), lệnh ≥ 2 ảnh giữ nguyên.
test('review #612: tin kết quả chỉ có dòng huỷ đợt khi kết nối có khoá huỷ; lệnh 1 ảnh không gửi totals.paid xuống SQL', async t => {
  const written = (request, n) => ({ kind: 'applied', result: { batchCode: BATCH, totals: request.params.totals, voucherCount: 1, photoCount: n,
    vouchers: [{ sourceRow: 1, voucherId: id('6'), code: 'PC2612001', amount: 300000, approvalStatus: 'UNAPPROVED', postingStatus: 'PENDING', photoCount: n }] } });
  for (const [keys, line] of [[KEYS, true], [KEYS.filter(key => key !== 'income_expenses.cancel'), false]]) for (const n of [1, 2]) {
    const label = `${line ? 'có' : 'không'} khoá huỷ / ${n} ảnh`;
    const env = setup(t, { action: keys, respond: request => written(request, n) });
    const params = plan(Array.from({ length: n }, (_, i) => photo(i + 1)));
    const out = await env.call({ action: 'expense.statement_create', params });
    assert.equal(out.outcome, 'applied', label);
    assert.equal(env.requests[0].phase, 'auto', label);
    assert.deepEqual(env.requests[0].params.totals, n === 1 ? { count: 1, expense: 300000, offset: 0 } : params.totals, label);
    assert.equal(out.result.tinKetQua.includes(STATEMENT_CANCEL_LINE(BATCH)), line, label);
    assert.equal(statementBatchLine(out.result.tinKetQua), line ? BATCH : null, label + ': worker chỉ ghi mã khi có dòng huỷ');
  }
});

// Review #612 N3: tin Trả lời một tin bot không còn mã đợt ⇒ staleReply; khuôn chỉ nhận boolean; SQL trả statement_reply_stale ⇒ lỗi thật với
// câu theo khuôn Đợt 5 (nguyên nhân; việc làm tiếp), không chọn đợt nào.
test('review #612: staleReply qua khuôn tham số; statement_reply_stale là lỗi thật một câu', async t => {
  assert.equal(validateActionParams(EXPENSE_STATEMENT_CANCEL, { staleReply: true }).ok, true);
  // Khuôn chung của bool: 'true' / 'false' dạng chữ quy về boolean (SQL chỉ nhận boolean); số / chữ khác bị chặn.
  assert.deepEqual(validateActionParams(EXPENSE_STATEMENT_CANCEL, { staleReply: 'true' }).value, { staleReply: true });
  for (const bad of [{ staleReply: 1 }, { staleReply: 'yes' }]) assert.equal(validateActionParams(EXPENSE_STATEMENT_CANCEL, bad).ok, false, JSON.stringify(bad));
  const env = setup(t, { respond: () => ({ kind: 'rejected', reason: 'statement_reply_stale' }) });
  await assert.rejects(env.broker.callTool(TOKEN, 'crm_action_run', { action: 'expense.statement_cancel', params: { staleReply: true } }),
    error => error.code === 'action_rejected' && error.reason === 'statement_reply_stale' && error.detail.split(';').length === 2 && !/\./.test(error.detail));
  assert.deepEqual(env.requests.at(-1).params, { staleReply: true });
});
