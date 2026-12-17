import test from 'node:test';
import assert from 'node:assert/strict';
// external-group-mount nạp broker.mjs ngược lại: nạp trước (như tool-argument-shape.test.mjs).
import './external-group-mount.mjs';
import { ACTION_INPUT_REASONS, ACTION_PAGE_REASON_BLOCKS, ACTION_REASON_CODES, ACTION_REASON_FORMS, ACTION_REASON_RETRIES, ACTION_REASONS,
  ACTION_REJECT_REASONS, actionReason, actionReasonText } from './action-reasons.mjs';
import { BrokerError, ERROR_STATUS, REQUEST_RECEIPT_UNKNOWN, actionRejected, createBroker } from './broker.mjs';
import { createDependencyScope } from './dependency-scope.mjs';
import { createMcpHttpServer } from './mcp-http.mjs';

// Danh sách đóng lý do của thao tác ghi (NEN-CHUNG-THAO-TAC-GHI.md mục 6). Chỉ mã + câu tĩnh trong danh sách tới mô
// hình; thiếu/mơ hồ đầu vào là kết quả needs_input (không phải lỗi — rào 3 lần bị từ chối của Hermes, ca thử 21/10).
const id = n => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;

test('danh sách đóng: 22 mã chung + khối riêng từng trang, mỗi mã một dạng/chỉ dẫn hợp lệ và một câu tĩnh không chứa số liệu hay ID', () => {
  assert.ok(Object.isFrozen(ACTION_REASONS) && ACTION_REASON_CODES.every(code => Object.isFrozen(ACTION_REASONS[code])));
  // Mã của trang chỉ vào qua khối của trang (ACTION_PAGE_REASON_BLOCKS), nối sau 22 mã chung (lượt 11 thêm forbidden, lượt 12 Hợp đồng thêm consent_unclear), không trùng nhau.
  const pages = Object.values(ACTION_PAGE_REASON_BLOCKS).flat();
  assert.equal(new Set(pages).size, pages.length, 'mã trang không trùng');
  assert.deepEqual(ACTION_REASON_CODES.slice(22), pages);
  const shared = ACTION_REASON_CODES.slice(0, 22), page = new Set(pages);
  assert.deepEqual(ACTION_INPUT_REASONS.filter(code => !page.has(code)), ['unknown_action', 'invalid_params', 'name_unresolved', 'reason_required',
    'amount_out_of_range', 'date_out_of_range', 'not_found', 'consent_unclear']);
  assert.equal(ACTION_REJECT_REASONS.filter(code => !page.has(code)).length, 14);
  assert.ok(shared.every(code => !page.has(code)));
  // Trang Hợp đồng (HOP-DONG-THAO-TAC-GHI.md mục 5): 7 mã needs_input (gồm renew_batch_empty của Mốc 6) + 8 mã rejected (lượt 12: room_has_new_contract).
  assert.deepEqual(ACTION_PAGE_REASON_BLOCKS.contract.filter(code => ACTION_REASONS[code].form === 'needs_input'),
    ['room_has_no_active_contract', 'notice_date_past', 'renew_reason_ask', 'notice_choice_required', 'occupant_not_on_contract', 'return_date_future',
    'renew_batch_empty']);
  assert.deepEqual(ACTION_PAGE_REASON_BLOCKS.contract.filter(code => ACTION_REASONS[code].form === 'rejected'),
    ['already_returned', 'renew_price_change_web_only', 'no_notice', 'room_not_lockable', 'room_already_locked', 'no_open_lock', 'cannot_remove_representative',
      'room_has_new_contract']);
  // Thu chi (THU-CHI-THAO-TAC-GHI.md mục 2.3): gồm các lỗi thật (dạng rejected).
  assert.deepEqual([...ACTION_PAGE_REASON_BLOCKS.expense], ['system_voucher', 'evidence_required', 'photo_unavailable', 'photo_cleanup_failed', 'photo_upload_failed',
    // Đợt 3b: huỷ cả đợt bảng kê (expense.statement_cancel).
    'statement_batch_ambiguous', 'statement_batch_none', 'statement_batch_expired', 'statement_reply_stale', 'statement_cancelled', 'statement_cancel_blocked']);
  // Đợt 3b: trừ statement_batch_ambiguous (nhiều đợt trong 24 giờ, không mã ⇒ hỏi người gửi MỘT câu: dạng needs_input như batch_too_large của Công việc).
  assert.ok(ACTION_PAGE_REASON_BLOCKS.expense.every(code => code === 'statement_batch_ambiguous' || ACTION_REJECT_REASONS.includes(code)),
    'mã trang Thu chi là lỗi thật (dạng rejected)');
  assert.equal(ACTION_REASONS.statement_batch_ambiguous.form, 'needs_input');
  // Công việc (CONG-VIEC-THAO-TAC-GHI.md mục 2.4, 19, 21): 2 mã hạn mức + 2 mã Mốc 3 (cancel_blocked, task_not_open) là lỗi thật;
  // batch_too_large (Mốc 4, lô quá 20 việc) dạng needs_input — hỏi chia lô; Mốc 5 (việc định kỳ): recurrence_quota là lỗi thật (trần
  // 100 quy tắc), recurrence_unchanged hỏi lại (đã đúng trạng thái yêu cầu).
  assert.deepEqual([...ACTION_PAGE_REASON_BLOCKS.task], ['task_quota_user', 'task_quota_pair', 'cancel_blocked', 'task_not_open', 'batch_too_large',
    'recurrence_quota', 'recurrence_unchanged']);
  assert.deepEqual(ACTION_PAGE_REASON_BLOCKS.task.filter(code => ACTION_REASONS[code].form === 'needs_input'), ['batch_too_large', 'recurrence_unchanged']);
  // Hoá đơn (HOA-DON-THAO-TAC-GHI.md mục 5): Mốc 3 thu tiền + Mốc 4 ghi chỉ số + Mốc 5 điều chỉnh/kiểm tra/huỷ/khôi phục — 9 mã needs_input
  // + 19 mã rejected (lượt 8: receiving_book_not_held tách khỏi receiving_book_missing; lượt 14: period_closed — ngày thu ở tháng đã chốt LN).
  assert.deepEqual(ACTION_PAGE_REASON_BLOCKS.invoice.filter(code => ACTION_REASONS[code].form === 'needs_input'),
    ['nothing_to_collect', 'debt_carried', 'overpay_needs_choice', 'meter_not_found', 'meter_ambiguous', 'meter_duplicate_month', 'meter_lower_than_previous',
      'adjust_no_change', 'nothing_to_check']);
  assert.deepEqual(ACTION_PAGE_REASON_BLOCKS.invoice.filter(code => ACTION_REASONS[code].form === 'rejected'),
    ['cash_collection_web_only', 'invoice_not_collectible', 'credit_requires_contract', 'receiving_book_missing', 'receiving_book_not_held', 'reconciliation_required',
      'period_closed', 'meter_used_by_invoice', 'meter_has_later_reading', 'adjust_meter_line_web_only', 'adjust_has_rounding_or_credit', 'adjust_debt_carried',
      'adjust_below_collected', 'adjustment_self_check_web_only', 'cancel_has_payment', 'cancel_overdue_web_only', 'restore_conflict',
      'invoice_already_cancelled', 'invoice_not_cancelled']);
  // Sale (05/11, crm_sale_action): 2 mã của operation đã rời cầu Sale, đều là lỗi thật — connector từ chối trước mọi I/O ghi.
  assert.deepEqual([...ACTION_PAGE_REASON_BLOCKS.sale], ['zalo_deposit_ambiguous', 'zalo_deposit_held', 'zalo_deposit_locked', 'zalo_deposit_duplicate', 'zalo_deposit_expired', 'sale_deposit_web_only', 'sale_lock_via_contract']);
  assert.ok(ACTION_PAGE_REASON_BLOCKS.sale.every(code => ACTION_REJECT_REASONS.includes(code)), 'mã trang Sale là lỗi thật (dạng rejected)');
  // Bài học (đợt 3 học có kiểm duyệt, HOC-CO-KIEM-DUYET.md mục 4.3): một mã needs_input — mọi số người dùng nêu đều không còn chờ; một mã
  // rejected (khung giờ tin tối, 20261111015658) — learning.digest gọi ngoài 20:55–21:10 giờ Việt Nam: lỗi thật, không gọi lại, câu tĩnh
  // nêu cách kết thúc cho cả job tối ([SILENT]) lẫn hội thoại (tin tự gửi 21:00).
  // Đợt 5 (quy tắc công ty, 20261205153214): sáu mã hỏi lại của learning.propose (review #595: + thiếu quyền xem hạng mục), trùng / va chạm
  // cũng là hỏi lại (không phải lỗi: ba lỗi liên tiếp khoá MCP server), năm mã lỗi thật (tần suất; người duyệt, hạng mục, từ khoá, trần của
  // learning.decide).
  assert.deepEqual([...ACTION_PAGE_REASON_BLOCKS.learning], ['learning_not_pending', 'learning_digest_outside_window', 'learning_rule_incomplete',
    'learning_rule_phrase_invalid', 'learning_rule_text_invalid', 'learning_rule_text_unstable', 'learning_rule_category_not_allowed', 'learning_rule_category_view_required',
    'learning_rule_direction_ambiguous',
    'learning_rule_duplicate', 'learning_rule_conflict', 'learning_rule_rate_limited', 'learning_rule_approver_required', 'learning_rule_category_unusable',
    'learning_rule_keywords_full',
    'learning_rule_capacity']);
  assert.deepEqual(ACTION_PAGE_REASON_BLOCKS.learning.filter(code => code.startsWith('learning_rule_') && ACTION_REASONS[code].form === 'rejected'),
    ['learning_rule_rate_limited', 'learning_rule_approver_required', 'learning_rule_category_unusable', 'learning_rule_keywords_full',
      'learning_rule_capacity']);
  // Câu dùng được: nêu lý do VÀ việc làm tiếp (đổi gì / hỏi ai / làm ở đâu); câu của lô quyết định nói rõ "chưa duyệt gì".
  for (const code of ACTION_PAGE_REASON_BLOCKS.learning.filter(code => code.startsWith('learning_rule_')))
    assert.match(ACTION_REASONS[code].text, /(Hỏi|Nhờ|Báo|Bỏ|hỏi|nhờ)/, code);
  for (const code of ['learning_rule_approver_required', 'learning_rule_category_unusable', 'learning_rule_keywords_full',
    'learning_rule_capacity'])
    assert.match(ACTION_REASONS[code].text, /chưa duyệt gì/, code);
  assert.equal(ACTION_REASONS.learning_rule_rate_limited.retry, 'later');
  assert.match(ACTION_REASONS.learning_rule_category_view_required.text, /Xem loại thu chi.*quy tắc chữ/);
  assert.equal(ACTION_REASONS.learning_not_pending.form, 'needs_input');
  assert.deepEqual([ACTION_REASONS.learning_digest_outside_window.form, ACTION_REASONS.learning_digest_outside_window.retry], ['rejected', 'never']);
  assert.match(ACTION_REASONS.learning_digest_outside_window.text, /Không gọi lại, không tự soạn tin.*\[SILENT\].*21:00/);
  // Đúng sáu khối theo thứ tự gộp (Thu chi, Hợp đồng, Công việc, Hoá đơn, Sale, Bài học); tổng = 22 chung + 5 Thu chi + 15 Hợp đồng
  // + 7 Công việc + 28 Hoá đơn + 7 Sale + 16 Bài học (Đợt 5: + 9 hỏi lại — gồm learning_rule_text_unstable của review #595 lượt 3 —, + 5 lỗi thật).
  // Đợt 3b (huỷ cả đợt bảng kê): Thu chi + 6 (1 hỏi lại statement_batch_ambiguous, 5 lỗi thật — review #612 N3 thêm statement_reply_stale).
  assert.deepEqual(Object.keys(ACTION_PAGE_REASON_BLOCKS), ['expense', 'contract', 'task', 'invoice', 'sale', 'learning']);
  assert.equal(ACTION_REASON_CODES.length, 22 + 5 + 15 + 7 + 28 + 7 + 16 + 6);
  assert.equal(ACTION_INPUT_REASONS.length, 8 + 7 + 2 + 9 + 1 + 9 + 1);
  assert.equal(ACTION_REJECT_REASONS.length, 14 + 5 + 8 + 5 + 19 + 7 + 1 + 5 + 5);
  assert.deepEqual([...ACTION_INPUT_REASONS, ...ACTION_REJECT_REASONS].sort(), [...ACTION_REASON_CODES].sort(), 'mỗi mã đúng một dạng');
  const texts = new Set();
  for (const code of ACTION_REASON_CODES) {
    const { form, retry, text } = ACTION_REASONS[code];
    assert.ok(/^[a-z][a-z_]{2,40}$/.test(code), code);
    assert.ok(ACTION_REASON_FORMS.includes(form) && ACTION_REASON_RETRIES.includes(retry), code);
    assert.ok(typeof text === 'string' && text.length >= 15 && text.length <= 160, code);
    assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}|\d{4,}/, `${code}: câu tĩnh không mang ID/số liệu`);
    assert.ok(!texts.has(text), `${code}: câu trùng`); texts.add(text);
  }
  // Câu "không thấy" phải nói trong phạm vi quyền (RLS có thể ẩn đối tượng có thật).
  for (const code of ['name_unresolved', 'not_found']) assert.match(ACTION_REASONS[code].text, /phạm vi quyền/);
  assert.equal(actionReason('period_locked'), 'period_locked');
  for (const bad of ['PERIOD_LOCKED', 'hermes_expense_rejected', '', null, undefined, 42, 'toString', '__proto__']) assert.equal(actionReason(bad), 'crm_refused');
  assert.equal(actionReasonText('nope'), ACTION_REASONS.crm_refused.text);
});

test('broker: action_rejected (400) và action_outcome_unknown (503, kèm requestId); actionRejected chỉ mang lý do dạng rejected', () => {
  assert.equal(ERROR_STATUS.action_rejected, 400);
  assert.equal(ERROR_STATUS.action_outcome_unknown, 503);
  assert.ok(REQUEST_RECEIPT_UNKNOWN.includes('action_outcome_unknown'));
  assert.equal(Object.hasOwn(ERROR_STATUS, 'action_input_unresolved'), false, 'tên không giải được là needs_input, không phải lỗi');
  for (const code of ACTION_REJECT_REASONS) {
    const error = actionRejected(code);
    assert.ok(error instanceof BrokerError);
    assert.deepEqual([error.code, error.status, error.reason, error.detail], ['action_rejected', 400, code, ACTION_REASONS[code].text]);
  }
  // Mã dạng needs_input hay mã lạ không bao giờ đi đường lỗi với chính nó.
  for (const code of [...ACTION_INPUT_REASONS, 'nope', undefined]) assert.equal(actionRejected(code).reason, 'crm_refused', String(code));
  for (const item of [2, 21, 30]) {
    const error = actionRejected('period_locked', item);
    assert.deepEqual([error.reason, error.item, error.detail], ['period_locked', item, `Khoản ${item}: ${ACTION_REASONS.period_locked.text}`]);
  }
  for (const item of [0, 31, 2.5, '2', null, -1]) {
    const error = actionRejected('period_locked', item);
    assert.deepEqual([Object.hasOwn(error, 'item'), error.detail], [false, ACTION_REASONS.period_locked.text], String(item));
  }
});

test('mcp-http: action_rejected chuyển đúng reason + câu tĩnh; reason lạ, dạng needs_input hay detail khác đều bị bỏ', async t => {
  let problem;
  const server = createMcpHttpServer({ broker: { callTool: async () => { throw problem; } } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const invoke = async () => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, { method: 'POST', headers: {
      'content-type': 'application/json', authorization: `Bearer hc_${'a'.repeat(43)}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'crm_action_run', arguments: { action: 'probe.confirm' } } }) });
    const body = await response.json(); assert.equal(response.status, 200); assert.equal(body.result.isError, true);
    return JSON.parse(body.result.content[0].text);
  };
  for (const code of ACTION_REJECT_REASONS) {
    problem = actionRejected(code);
    assert.deepEqual(await invoke(), { error: 'action_rejected', reason: code, detail: ACTION_REASONS[code].text }, code);
  }
  const forged = (reason, detail) => Object.assign(new BrokerError('action_rejected'), { reason, detail });
  for (const [reason, detail] of [['period_locked', 'Kỳ đã chốt — tok-PRIVATE-fake-r1'], ['invalid_params', ACTION_REASONS.invalid_params.text],
    ['nope', ACTION_REASONS.crm_refused.text], [null, null], ['period_locked', { text: ACTION_REASONS.period_locked.text }]]) {
    problem = forged(reason, detail);
    assert.deepEqual(await invoke(), { error: 'action_rejected' }, String(reason));
  }
  // Khoản số mấy của lô: item + câu "Khoản N: …" đi cùng; item giả hay câu không khớp item ⇒ bỏ hết.
  problem = actionRejected('cashbook_not_held', 3);
  assert.deepEqual(await invoke(), { error: 'action_rejected', reason: 'cashbook_not_held', detail: `Khoản 3: ${ACTION_REASONS.cashbook_not_held.text}`, item: 3 });
  for (const [item, detail] of [[3, ACTION_REASONS.cashbook_not_held.text], [99, `Khoản 99: ${ACTION_REASONS.cashbook_not_held.text}`],
    ['3', `Khoản 3: ${ACTION_REASONS.cashbook_not_held.text}`], [undefined, `Khoản 3: ${ACTION_REASONS.cashbook_not_held.text}`]]) {
    problem = Object.assign(forged('cashbook_not_held', detail), item === undefined ? {} : { item });
    assert.deepEqual(await invoke(), { error: 'action_rejected' }, String(item));
  }
  // Lượt 14 Hoá đơn: dữ kiện đúng khuôn của mã ⇒ câu tĩnh + câu ghép (facts không tự đi ra ngoài); facts giả / câu không khớp facts ⇒ bỏ hết.
  problem = actionRejected('period_closed', { month: '2026-08' });
  assert.deepEqual(await invoke(), { error: 'action_rejected', reason: 'period_closed', detail: `${ACTION_REASONS.period_closed.text} Tháng đã chốt: 08/2026.` });
  problem = actionRejected('adjust_below_collected', { collected: '7300000', totalAfter: '7000000' });
  assert.deepEqual(await invoke(), { error: 'action_rejected', reason: 'adjust_below_collected',
    detail: `${ACTION_REASONS.adjust_below_collected.text} Đã thu 7.300.000đ; tổng sau điều chỉnh 7.000.000đ.` });
  assert.equal(Object.hasOwn(actionRejected('cashbook_not_held', { month: '2026-08' }), 'facts'), false, 'mã không khai facts');
  assert.equal(Object.hasOwn(actionRejected('period_locked', { month: '2026-08' }), 'facts'), false, 'thiếu khoá bắt buộc của khuôn');
  // 04/12/2026: khoá kỳ kèm dữ kiện (loại khoá, tháng, toà / sổ, MỌI khoản dính khoá) ⇒ câu ghép THAY câu tĩnh, kết bằng lối ra.
  problem = actionRejected('period_locked', { lock: 'cashbook', unit: 'item', month: '2026-11', building: 'A1', cashbook: 'Tiền mặt A',
    through: '2026-11-30', rows: '2', otherRows: '4-5' });
  assert.deepEqual(await invoke(), { error: 'action_rejected', reason: 'period_locked', detail: 'Không ghi được. Khoản 2: sổ quỹ "Tiền mặt A" đã chốt tới ngày '
    + '30/11/2026, ngày phiếu thuộc tháng 11/2026 (toà A1). Khoản 4–5 cũng rơi vào kỳ hoặc sổ đã chốt (khác tháng, toà hoặc sổ). Cách xử lý: lập lại với '
    + 'ngày hôm nay (ngày làm việc ghi vào nội dung), hoặc nhờ người giữ sổ mở lại sổ quỹ.' });
  problem = actionRejected('period_locked', { lock: 'profit', unit: 'row', month: '2026-10', building: 'A1', rows: '1-3, 7' });
  assert.deepEqual(await invoke(), { error: 'action_rejected', reason: 'period_locked', detail: 'Không ghi được. Dòng 1–3, 7 (số dòng bảng kê): ngày phiếu rơi '
    + 'vào tháng 10/2026 của toà A1, tháng này đã chốt lợi nhuận. Cách xử lý: lập lại với ngày hôm nay (ngày làm việc ghi vào nội dung), hoặc nhờ chủ công '
    + 'ty mở khoá tháng ở tab Chốt LN.' });
  // 05/12/2026 (review PR #583): tên toà đã có chữ "Toà / Tòa" không lặp "toà Toà A"; hôm nay cũng dính khoá (today=locked) ⇒ không đưa lối ra
  // "lập lại với ngày hôm nay" (vòng lặp), chỉ nhờ người giữ sổ / chủ công ty mở khoá.
  problem = actionRejected('period_locked', { lock: 'cashbook', unit: 'row', month: '2026-12', building: 'Toà A', cashbook: 'Tiền mặt A',
    through: '2026-12-05', rows: '1-5', today: 'locked' });
  assert.deepEqual(await invoke(), { error: 'action_rejected', reason: 'period_locked', detail: 'Không ghi được. Dòng 1–5 (số dòng bảng kê): sổ quỹ "Tiền mặt A" '
    + 'đã chốt tới ngày 05/12/2026, ngày phiếu thuộc tháng 12/2026 (Toà A). Ngày hôm nay cũng đang bị khoá. Cách xử lý: nhờ người giữ sổ mở lại sổ quỹ.' });
  problem = actionRejected('period_locked', { lock: 'profit', unit: 'item', month: '2026-12', building: 'Tòa B', rows: '2', today: 'locked' });
  assert.deepEqual(await invoke(), { error: 'action_rejected', reason: 'period_locked', detail: 'Không ghi được. Khoản 2: ngày phiếu rơi vào tháng 12/2026 '
    + 'của Tòa B, tháng này đã chốt lợi nhuận. Ngày hôm nay cũng đang bị khoá. Cách xử lý: nhờ chủ công ty mở khoá tháng ở tab Chốt LN.' });
  assert.match(actionRejected('period_locked', { lock: 'profit', unit: 'item', month: '2026-10', building: 'TOA 3', rows: '2' }).detail, /của TOA 3, tháng này/);
  assert.match(actionRejected('period_locked', { lock: 'profit', unit: 'item', month: '2026-10', building: 'Toàn Phát', rows: '2' }).detail, /của toà Toàn Phát, tháng này/);
  assert.equal(actionRejected('period_locked', { lock: 'profit', unit: 'item', month: '2026-10', building: 'A1', rows: '2', today: 'yes' }).detail,
    ACTION_REASONS.period_locked.text, 'today chỉ nhận locked');
  for (const facts of [{ lock: 'profit', unit: 'item', month: '2026-10', building: 'A\nB', rows: '2' }, { lock: 'other', unit: 'item', month: '2026-10',
    building: 'A1', rows: '2' }, { lock: 'profit', unit: 'item', month: '2026-10', building: 'A1', rows: '2;3' }]) {
    assert.equal(actionRejected('period_locked', facts).detail, ACTION_REASONS.period_locked.text, JSON.stringify(facts));
  }
  problem = Object.assign(forged('period_locked', ACTION_REASONS.period_locked.text), { facts: { lock: 'profit', unit: 'item', month: '2026-10', building: 'A1', rows: '2' } });
  assert.deepEqual(await invoke(), { error: 'action_rejected' }, 'câu không khớp dữ kiện');
  assert.equal(actionRejected('period_closed', { month: 'tok-PRIVATE' }).detail, ACTION_REASONS.period_closed.text);
  for (const [facts, detail] of [[{ month: 'tok-PRIVATE' }, `${ACTION_REASONS.period_closed.text} Tháng đã chốt: tok-PRIVATE.`],
    [{ month: '2026-08' }, `${ACTION_REASONS.period_closed.text} Tháng đã chốt: 09/2026.`], [undefined, `${ACTION_REASONS.period_closed.text} Tháng đã chốt: 08/2026.`]]) {
    problem = Object.assign(forged('period_closed', detail), facts === undefined ? {} : { facts });
    assert.deepEqual(await invoke(), { error: 'action_rejected' }, JSON.stringify(facts));
  }
  // Câu tĩnh của action_rejected không đi theo mã khác.
  problem = Object.assign(new BrokerError('forbidden'), { reason: 'not_allowed', detail: ACTION_REASONS.not_allowed.text });
  assert.deepEqual(await invoke(), { error: 'forbidden' });
  problem = Object.assign(new BrokerError('action_outcome_unknown'), { requestId: id('1') });
  assert.deepEqual(await invoke(), { error: 'action_outcome_unknown', requestId: id('1') });
});

test('audit broker: action_rejected ghi kèm reason (D9); lỗi khác không có reason', async t => {
  const scope = createDependencyScope(); t.after(() => scope.close());
  const CONNECTION = id('a'), read = ['customers.view'], audits = [];
  const identity = { row: { id: CONNECTION, assistantId: id('b'), userId: id('c'), organizationId: id('d'), expiresAt: Date.now() + 600_000, epoch: 1,
    state: 'active', restrictions: { read, action: [] } }, effective: { read, action: [] }, isSuperadmin: false, policyEpoch: 'a'.repeat(64),
  contextVersion: 'b'.repeat(64), assistantScopeIds: [id('e')], scopesByPermission: { 'customers.view': { buildingIds: [id('f')], cashbookIds: [] } } };
  let thrown;
  const broker = createBroker({ authority: { identifyConnection: async () => ({ connectionId: CONNECTION }), resolve: async () => identity, checkUnchanged: async () => {} },
    dependencyScope: scope, audit: async event => { audits.push(event); },
    domains: { async prepareDomain() { throw thrown; }, async finalizeDomain() { return {}; } } });
  thrown = actionRejected('not_allowed');
  await assert.rejects(broker.callTool(`hc_${'A'.repeat(43)}`, 'crm_read_customers', {}), error => error.code === 'action_rejected' && error.reason === 'not_allowed');
  assert.deepEqual(audits.at(-1), { requestId: audits.at(-1).requestId, operation: 'tools/call', connectionId: CONNECTION, outcome: 'denied', code: 'action_rejected', reason: 'not_allowed' });
  // reason giả trên lỗi khác, hay reason ngoài danh sách trên action_rejected: không vào sổ.
  thrown = Object.assign(new BrokerError('forbidden'), { reason: 'not_allowed' });
  await assert.rejects(broker.callTool(`hc_${'A'.repeat(43)}`, 'crm_read_customers', {}), error => error.code === 'forbidden');
  assert.equal(Object.hasOwn(audits.at(-1), 'reason'), false);
  thrown = Object.assign(new BrokerError('action_rejected'), { reason: 'invalid_params' });
  await assert.rejects(broker.callTool(`hc_${'A'.repeat(43)}`, 'crm_read_customers', {}));
  assert.equal(audits.at(-1).code, 'action_rejected');
  assert.equal(Object.hasOwn(audits.at(-1), 'reason'), false, 'dạng needs_input không phải lý do lỗi');
});
