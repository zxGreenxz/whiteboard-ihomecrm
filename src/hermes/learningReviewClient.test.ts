import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHermesLearningClient, HermesLearningError } from './learningReviewClient';

const USER = '11111111-1111-4111-8111-111111111111', ORG = '22222222-2222-4222-8222-222222222222';
const P1 = '33333333-3333-4333-8333-333333333333', P2 = '44444444-4444-4444-8444-444444444444', REQ = '55555555-5555-4555-8555-555555555555';
const URL = 'https://abcdefghijklmnopqrst.supabase.co';
const scope = { userId: USER, organizationId: ORG, generation: 0 };
const getSession = async () => ({ data: { session: { access_token: 'header.payload.signature', user: { id: USER } } }, error: null });
const item = (id = P1, extra: Record<string, unknown> = {}) => ({ id, seq: 3, kind: 'skill_crm_write', profile: 'owner', userId: USER, userName: 'Chủ',
  title: 'Skill crm-task-management: curator sửa', content: 'Dùng crm_action_run task.create',
  source: { type: 'curator_ledger', skill: 'crm-task-management' }, detectedAt: '2026-10-31T01:30:00.123456Z', status: 'pending',
  decidedBy: null, decidedByName: null, decidedAt: null, note: null, via: null, ...extra });
const decidedItem = (id = P1, status = 'approved', note: string | null = null) => item(id, { status, decidedBy: USER, decidedByName: 'Chủ',
  decidedAt: '2026-10-31T02:00:00.000001Z', note, via: 'crm_ui' });
const audit = { profile: 'owner', userId: USER, userName: 'Chủ', generatedAt: '2026-10-31T13:40:00.000000Z', receivedAt: '2026-10-31T13:41:02.123456Z' };
const snapshot = (extra: Record<string, unknown> = {}) => ({ organizationId: ORG, canDecide: true, pendingCount: 1, pending: [item()],
  nextPendingAfterSeq: null, history: [decidedItem(P2, 'rejected', 'sai')], nextHistoryCursor: null, audits: [audit], ...extra });
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
let fetchMock: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;
const client = () => createHermesLearningClient({ userId: USER, organizationId: ORG, currentScope: () => scope, getSession, fetch: fetchMock });
const body = (call = 0) => JSON.parse(fetchMock.mock.calls[call]![1]!.body as string);

beforeEach(() => {
  vi.stubEnv('VITE_SUPABASE_URL', URL); vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_fixture');
  scope.generation = 0; fetchMock = vi.fn<typeof globalThis.fetch>(async () => json(snapshot()));
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('Hermes learning review client', () => {
  it('đọc danh sách bằng JWT người dùng, đúng RPC và công ty, kiểm khuôn phản hồi', async () => {
    const result = await client().review(null);
    expect(result.pending[0]?.seq).toBe(3);
    expect(result.history[0]?.status).toBe('rejected');
    const [path, init] = fetchMock.mock.calls[0]!;
    expect(String(path)).toBe(`${URL}/rest/v1/rpc/hermes_learning_review_v1`);
    expect(body()).toEqual({ p: { organizationId: ORG, historyCursor: null, pendingAfterSeq: null } });
    expect((init!.headers as Record<string, string>).authorization).toBe('Bearer header.payload.signature');
    expect(init!.redirect).toBe('error');
    expect(result.audits).toEqual([audit]);
    await client().review({ decidedAt: '2026-10-31T02:00:00.000001Z', id: P2 });
    expect(body(1)).toEqual({ p: { organizationId: ORG, historyCursor: { decidedAt: '2026-10-31T02:00:00.000001Z', id: P2 }, pendingAfterSeq: null } });
  });

  it('trang đề xuất chờ tiếp theo theo số thứ tự; trang trả số không lớn hơn mốc thì bị từ chối', async () => {
    fetchMock.mockResolvedValueOnce(json(snapshot({ pending: [item(P1, { seq: 21 })], pendingCount: 21 })));
    const next = await client().review(null, { pendingAfterSeq: 20 });
    expect(next.pending[0]?.seq).toBe(21);
    expect(body()).toEqual({ p: { organizationId: ORG, historyCursor: null, pendingAfterSeq: 20 } });
    fetchMock.mockResolvedValueOnce(json(snapshot({ pending: [item(P1, { seq: 20 })] })));
    await expect(client().review(null, { pendingAfterSeq: 20 })).rejects.toMatchObject({ code: 'invalid_response' });
    await expect(client().review(null, { pendingAfterSeq: 0 })).rejects.toMatchObject({ code: 'invalid_request' });
    // nextPendingAfterSeq phải trỏ đúng đề xuất cuối của trang
    fetchMock.mockResolvedValueOnce(json(snapshot({ nextPendingAfterSeq: 99 })));
    await expect(client().review(null)).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('một dòng nội dung "lạ" mà SQL vẫn chấp nhận không làm hỏng cả danh sách', async () => {
    fetchMock.mockResolvedValueOnce(json(snapshot({ pendingCount: 0, pending: [item(P1, { content: '\n\n', title: ' ' })] })));
    const result = await client().review(null);
    expect(result.pending).toHaveLength(1);
    expect(result.pendingCount).toBe(0); // đọc trước khi lô nạp xong: hiển thị, không từ chối
  });

  it('phản hồi của công ty khác hoặc lệch khuôn không bao giờ thành danh sách', async () => {
    fetchMock.mockResolvedValueOnce(json(snapshot({ organizationId: P2 })));
    await expect(client().review(null)).rejects.toMatchObject({ code: 'invalid_response' });
    fetchMock.mockResolvedValueOnce(json(snapshot({ pending: [decidedItem()] })));
    await expect(client().review(null)).rejects.toMatchObject({ code: 'invalid_response' });
    fetchMock.mockResolvedValueOnce(json(snapshot({ pending: [item(P1, { detectedAt: '2026-10-31T01:30:00Z' })] })));
    await expect(client().review(null)).rejects.toMatchObject({ code: 'invalid_response' });
    fetchMock.mockResolvedValueOnce(json(snapshot({ pending: [item(P1, { redactedAt: '2026-10-31T02:00:00.000001Z' })] })));
    await expect(client().review(null)).rejects.toMatchObject({ code: 'invalid_response' }); // khoá lạ (không có khung che)
    fetchMock.mockResolvedValueOnce(json(snapshot({ audits: [{ ...audit, generatedAt: 'hôm qua' }] })));
    await expect(client().review(null)).rejects.toMatchObject({ code: 'invalid_response' });
    await expect(client().review({ decidedAt: 'hôm qua', id: P1 })).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('phân biệt thiếu quyền, máy chủ chưa hỗ trợ và cần đăng nhập lại', async () => {
    fetchMock.mockResolvedValueOnce(json({ code: '42501', message: 'x', details: null, hint: null }, 403));
    await expect(client().review(null)).rejects.toMatchObject({ code: 'forbidden', outcomeUnknown: false });
    // Cùng 42501 nhưng là lỗi thành viên (hermes_member_v1 / người đã nghỉ việc): không được báo thành "thiếu quyền".
    for (const message of ['hermes_membership_required', 'hermes_learning_denied']) {
      fetchMock.mockResolvedValueOnce(json({ code: '42501', message, details: null, hint: null }, 403));
      await expect(client().review(null)).rejects.toMatchObject({ code: 'not_member', outcomeUnknown: false });
      fetchMock.mockResolvedValueOnce(json({ code: '42501', message, details: null, hint: null }, 403));
      await expect(client().decide({ requestId: REQ, proposalIds: [P1], decision: 'approve', note: null }))
        .rejects.toMatchObject({ code: 'not_member', outcomeUnknown: false });
    }
    fetchMock.mockResolvedValueOnce(json({ code: '42501', message: 'Bạn không có quyền duyệt bài học của trợ lý Hermes.', details: null, hint: null }, 403));
    await expect(client().review(null)).rejects.toMatchObject({ code: 'forbidden' });
    // Câu báo lạ kiểu (null/số) vẫn là thiếu quyền như trước, không rơi thành "máy chủ không sẵn sàng".
    for (const message of [null, 42]) {
      fetchMock.mockResolvedValueOnce(json({ code: '42501', message, details: null, hint: null }, 403));
      await expect(client().review(null)).rejects.toMatchObject({ code: 'forbidden' });
    }
    fetchMock.mockResolvedValueOnce(json({ code: 'PGRST202', message: 'x', details: null, hint: null }, 404));
    await expect(client().review(null)).rejects.toMatchObject({ code: 'not_supported' });
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } }));
    await expect(client().review(null)).rejects.toMatchObject({ code: 'reauthentication_required' });
  });

  it('duyệt gửi đúng một quyết định có requestId, ghi chú đã cắt khoảng trắng; kiểm phản hồi khớp', async () => {
    fetchMock.mockResolvedValueOnce(json({ organizationId: ORG, decision: 'approve', replayed: false, proposals: [decidedItem(P1, 'approved', 'đúng quy trình')] }));
    const result = await client().decide({ requestId: REQ, proposalIds: [P1], decision: 'approve', note: '  đúng quy trình  ' });
    expect(result.proposals[0]?.status).toBe('approved');
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`${URL}/rest/v1/rpc/hermes_learning_decide_v1`);
    expect(body()).toEqual({ p: { organizationId: ORG, requestId: REQ, proposalIds: [P1], decision: 'approve', note: 'đúng quy trình' } });
  });

  it('từ chối đầu vào sai trước khi gửi', async () => {
    await expect(client().decide({ requestId: REQ, proposalIds: [P1, P1], decision: 'approve', note: null })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(client().decide({ requestId: REQ, proposalIds: [P1], decision: 'approve', note: 'x'.repeat(501) })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(client().decide({ requestId: REQ, proposalIds: [P1], decision: 'approve', note: '   ' })).rejects.toMatchObject({ code: 'invalid_request' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('xung đột là kết cục đã biết; mất phản hồi hoặc phản hồi lệch sau khi gửi là chưa rõ kết cục', async () => {
    fetchMock.mockResolvedValueOnce(json({ code: 'PT409', message: 'x', details: null, hint: null }, 409));
    await expect(client().decide({ requestId: REQ, proposalIds: [P1], decision: 'reject', note: null })).rejects.toMatchObject({ code: 'conflict', outcomeUnknown: false });
    fetchMock.mockResolvedValueOnce(json({ error: 'gateway' }, 502));
    await expect(client().decide({ requestId: REQ, proposalIds: [P1], decision: 'reject', note: null })).rejects.toMatchObject({ code: 'decision_outcome_unknown', outcomeUnknown: true });
    fetchMock.mockResolvedValueOnce(json({ organizationId: ORG, decision: 'reject', replayed: false, proposals: [decidedItem(P1, 'approved')] }));
    await expect(client().decide({ requestId: REQ, proposalIds: [P1], decision: 'reject', note: null })).rejects.toMatchObject({ code: 'decision_outcome_unknown' });
    fetchMock.mockRejectedValueOnce(new TypeError('network'));
    const error = await client().decide({ requestId: REQ, proposalIds: [P1], decision: 'reject', note: null }).catch(value => value);
    expect(error).toBeInstanceOf(HermesLearningError);
    expect(error).toMatchObject({ code: 'decision_outcome_unknown', outcomeUnknown: true });
  });

  it('đổi tài khoản/công ty giữa chừng thì bỏ kết quả', async () => {
    fetchMock.mockImplementationOnce(async () => { scope.generation = 1; return json(snapshot()); });
    await expect(client().review(null)).rejects.toMatchObject({ code: 'context_changed' });
  });
});

// Đợt 5 — quy tắc công ty. Tên hạng mục / người là tên trung tính (repo công khai).
const R1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', R2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', TYPE = '0d0d0d0d-0d0d-0d0d-0d0d-0d0d0d0d0d0d';
const categoryItem = (extra: Record<string, unknown> = {}) => item(P1, { seq: 7, kind: 'category_rule', profile: 'chat', userName: 'Người A',
  title: 'Cụm «tờ rơi quảng cáo» → Tiếp thị (phiếu chi)', content: 'Từ nay, nội dung có cụm «tờ rơi quảng cáo» gợi ý hạng mục «Tiếp thị» cho phiếu chi.',
  source: { type: 'chat_proposal', rule: 'category', phrase: 'tờ rơi quảng cáo', direction: 'expense', typeId: TYPE, typeName: 'Tiếp thị' }, ...extra });
const textItem = (extra: Record<string, unknown> = {}) => item(P2, { seq: 8, kind: 'text_rule', profile: 'chat', title: 'Quy tắc chữ: Ghi rõ hạn khi tạo việc.',
  content: 'Ghi rõ hạn khi tạo việc.', source: { type: 'chat_proposal', rule: 'text', text: 'Ghi rõ hạn khi tạo việc.' }, ...extra });
const ruleRow = (id = R1, extra: Record<string, unknown> = {}) => ({ id, number: 1, text: 'Ghi rõ hạn khi tạo việc.', status: 'active', origin: 'approval',
  proposalId: P2, proposalNumber: 8, createdBy: USER, createdByName: 'Người A', createdAt: '2026-12-05T01:00:00.000001Z', via: 'crm_ui',
  stoppedBy: null, stoppedByName: null, stoppedAt: null, stopNote: null, ...extra });
const stoppedRow = (id = R2, note: string | null = 'đã cũ') => ruleRow(id, { number: 2, status: 'stopped', stoppedBy: USER, stoppedByName: 'Người A',
  stoppedAt: '2026-12-05T02:00:00.000001Z', stopNote: note });
const rulesSnapshot = (extra: Record<string, unknown> = {}) => ({ organizationId: ORG, canEditCategoryKeywords: true,
  limits: { maxRules: 20, maxChars: 3000, maxRuleChars: 300, activeCount: 1, activeChars: 24 }, activeRules: [ruleRow()], stoppedRules: [stoppedRow()],
  categoryRules: [{ proposalId: P1, number: 7, phrase: 'tờ rơi quảng cáo', direction: 'expense', typeId: TYPE, typeName: 'Tiếp thị', keywordPresent: false,
    decidedAt: '2026-12-05T01:00:00.000001Z', decidedByName: null }],
  pendingChecks: [{ proposalId: P1, number: 7, usable: true, present: false, conflicts: [], overlaps: ['Quảng cáo'], warnings: ['Cụm gần với từ khoá của «Quảng cáo».'] }],
  ...extra });
const denial = (code: string, message: string, status: number) => json({ code, message, details: null, hint: null }, status);

describe('Hermes learning client — quy tắc công ty (Đợt 5)', () => {
  it('danh sách bài học nhận hai loại đề xuất quy tắc (hồ sơ chat, nguồn chat_proposal); duyệt trả về loại mới vẫn khớp', async () => {
    fetchMock.mockResolvedValueOnce(json(snapshot({ pendingCount: 2, pending: [categoryItem(), textItem()], history: [] })));
    const result = await client().review(null);
    expect(result.pending.map(entry => entry.kind)).toEqual(['category_rule', 'text_rule']);
    expect(result.pending[0]?.source).toMatchObject({ rule: 'category', direction: 'expense', typeName: 'Tiếp thị' });
    const approved = { ...categoryItem(), status: 'approved', decidedBy: USER, decidedByName: 'Người A', decidedAt: '2026-12-05T01:00:00.000001Z', via: 'crm_ui' };
    fetchMock.mockResolvedValueOnce(json({ organizationId: ORG, decision: 'approve', replayed: false, proposals: [approved] }));
    await expect(client().decide({ requestId: REQ, proposalIds: [P1], decision: 'approve', note: null })).resolves.toMatchObject({ decision: 'approve' });
    // Loại lạ vẫn bị từ chối như trước.
    fetchMock.mockResolvedValueOnce(json(snapshot({ pending: [item(P1, { kind: 'policy_rule' })] })));
    await expect(client().review(null)).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('duyệt quy tắc bị máy chủ từ chối: mỗi lý do thành một mã riêng, kết cục đã biết', async () => {
    const cases: [string, string, number, string][] = [
      ['42501', 'hermes_learning_rule_editor_required', 403, 'rule_editor_required'],
      ['22023', 'hermes_learning_rule_category_unusable', 400, 'rule_category_unusable'],
      ['22023', 'hermes_learning_rule_conflict', 400, 'rule_conflict'],
      ['22023', 'hermes_learning_rule_keywords_full', 400, 'rule_keywords_full'],
      ['22023', 'hermes_company_rules_full', 400, 'rules_full'],
      // Câu báo đúng nhưng SQLSTATE lệch ⇒ phân loại chung như trước.
      ['42501', 'hermes_learning_rule_conflict', 403, 'forbidden'],
      ['22023', 'hermes_learning_other', 400, 'invalid_request'],
    ];
    for (const [code, message, status, expected] of cases) {
      fetchMock.mockResolvedValueOnce(denial(code, message, status));
      await expect(client().decide({ requestId: REQ, proposalIds: [P1], decision: 'approve', note: null }))
        .rejects.toMatchObject({ code: expected, outcomeUnknown: false });
    }
  });

  it('đọc quy tắc công ty: đúng RPC, chỉ gửi công ty, kiểm khuôn phản hồi', async () => {
    fetchMock.mockResolvedValueOnce(json(rulesSnapshot()));
    const result = await client().companyRules();
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`${URL}/rest/v1/rpc/hermes_company_rules_review_v1`);
    expect(body()).toEqual({ p: { organizationId: ORG } });
    expect(result.activeRules[0]?.text).toBe('Ghi rõ hạn khi tạo việc.');
    expect(result.categoryRules[0]?.keywordPresent).toBe(false);
    for (const wrong of [
      rulesSnapshot({ organizationId: P2 }),
      rulesSnapshot({ activeRules: [stoppedRow(R1)] }), // danh sách đang áp dụng lẫn quy tắc đã ngừng
      rulesSnapshot({ limits: { maxRules: 20, maxChars: 3000, maxRuleChars: 300, activeCount: 2, activeChars: 24 } }),
      rulesSnapshot({ activeRules: [ruleRow(R1, { text: 'x'.repeat(301) })] }),
      rulesSnapshot({ activeRules: [ruleRow(R1, { createdAt: '2026-12-05T01:00:00Z' })] }),
      rulesSnapshot({ stoppedRules: [stoppedRow(R1)] }), // trùng id giữa hai danh sách
      rulesSnapshot({ extra: true }),
    ]) {
      fetchMock.mockResolvedValueOnce(json(wrong));
      await expect(client().companyRules()).rejects.toMatchObject({ code: 'invalid_response' });
    }
  });

  it('máy chủ chưa có hàm quy tắc công ty (web phát hành trước migration): báo "chưa hỗ trợ", kể cả 404 không phải JSON', async () => {
    fetchMock.mockResolvedValueOnce(denial('PGRST202', 'Could not find the function', 404));
    await expect(client().companyRules()).rejects.toMatchObject({ code: 'not_supported', outcomeUnknown: false });
    fetchMock.mockResolvedValueOnce(new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } }));
    await expect(client().companyRules()).rejects.toMatchObject({ code: 'not_supported', outcomeUnknown: false });
    fetchMock.mockResolvedValueOnce(denial('PGRST202', 'Could not find the function', 404));
    await expect(client().stopCompanyRule({ ruleId: R1, requestId: REQ, note: null })).rejects.toMatchObject({ code: 'not_supported', outcomeUnknown: false });
    fetchMock.mockResolvedValueOnce(denial('42501', 'hermes_learning_denied', 403));
    await expect(client().companyRules()).rejects.toMatchObject({ code: 'not_member' });
  });

  it('ngừng áp dụng: gửi đúng mã quy tắc, requestId, ghi chú đã cắt khoảng trắng; kiểm phản hồi khớp', async () => {
    fetchMock.mockResolvedValueOnce(json({ organizationId: ORG, replayed: false, rule: stoppedRow(R1, 'quy trình đã đổi') }));
    const result = await client().stopCompanyRule({ ruleId: R1, requestId: REQ, note: '  quy trình đã đổi  ' });
    expect(result.rule.status).toBe('stopped');
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`${URL}/rest/v1/rpc/hermes_company_rule_stop_v1`);
    expect(body()).toEqual({ p: { organizationId: ORG, ruleId: R1, requestId: REQ, note: 'quy trình đã đổi' } });
    fetchMock.mockResolvedValueOnce(json({ organizationId: ORG, replayed: true, rule: stoppedRow(R1, null) }));
    await client().stopCompanyRule({ ruleId: R1, requestId: REQ, note: null });
    expect(body(1).p.note).toBeNull();
    // Phản hồi 200 lệch (ghi chú khác, quy tắc khác, còn đang áp dụng) sau khi đã gửi ⇒ chưa rõ kết cục.
    for (const rule of [stoppedRow(R1, 'khác'), stoppedRow(R2, null), ruleRow(R1)]) {
      fetchMock.mockResolvedValueOnce(json({ organizationId: ORG, replayed: false, rule }));
      await expect(client().stopCompanyRule({ ruleId: R1, requestId: REQ, note: null }))
        .rejects.toMatchObject({ code: 'decision_outcome_unknown', outcomeUnknown: true });
    }
    await expect(client().stopCompanyRule({ ruleId: R1, requestId: REQ, note: 'x'.repeat(501) })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(client().stopCompanyRule({ ruleId: 'r1', requestId: REQ, note: null })).rejects.toMatchObject({ code: 'invalid_request' });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('ngừng áp dụng: lỗi đã biết có mã riêng; mất phản hồi là chưa rõ kết cục', async () => {
    const cases: [string, string, number, string][] = [
      ['22023', 'hermes_company_rule_not_found', 400, 'rule_not_found'],
      ['PT409', 'hermes_company_rule_already_stopped', 409, 'rule_already_stopped'],
      ['PT409', 'hermes_company_rule_request_reused', 409, 'request_reused'],
      ['22023', 'hermes_learning_invalid', 400, 'invalid_request'],
    ];
    for (const [code, message, status, expected] of cases) {
      fetchMock.mockResolvedValueOnce(denial(code, message, status));
      await expect(client().stopCompanyRule({ ruleId: R1, requestId: REQ, note: null })).rejects.toMatchObject({ code: expected, outcomeUnknown: false });
    }
    fetchMock.mockResolvedValueOnce(json({ error: 'gateway' }, 502));
    await expect(client().stopCompanyRule({ ruleId: R1, requestId: REQ, note: null }))
      .rejects.toMatchObject({ code: 'decision_outcome_unknown', outcomeUnknown: true });
  });

  it('tạo quy tắc từ bài học: chặn > 300 ký tự trước khi gửi, gửi đúng khuôn, ánh xạ lỗi', async () => {
    await expect(client().createCompanyRule({ proposalId: P1, text: 'ạ'.repeat(301), requestId: REQ })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(client().createCompanyRule({ proposalId: P1, text: '   ', requestId: REQ })).rejects.toMatchObject({ code: 'invalid_request' });
    expect(fetchMock).not.toHaveBeenCalled();
    const created = ruleRow(R1, { origin: 'manual', proposalId: P1, proposalNumber: 3 });
    fetchMock.mockResolvedValueOnce(json({ organizationId: ORG, replayed: false, rule: created }));
    const result = await client().createCompanyRule({ proposalId: P1, text: `  ${'ạ'.repeat(300)}  `, requestId: REQ });
    expect(result.rule.origin).toBe('manual');
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`${URL}/rest/v1/rpc/hermes_company_rule_create_v1`);
    expect(body()).toEqual({ p: { organizationId: ORG, proposalId: P1, text: 'ạ'.repeat(300), requestId: REQ } });
    // Phát lại cùng mã: quy tắc có thể đã bị ngừng — vẫn khớp.
    fetchMock.mockResolvedValueOnce(json({ organizationId: ORG, replayed: true, rule: { ...stoppedRow(R1, null), origin: 'manual', proposalId: P1 } }));
    await expect(client().createCompanyRule({ proposalId: P1, text: 'Ghi rõ hạn', requestId: REQ })).resolves.toMatchObject({ replayed: true });
    // Phản hồi lệch (nguồn duyệt, bài học khác) ⇒ chưa rõ kết cục.
    for (const rule of [ruleRow(R1, { proposalId: P1 }), ruleRow(R1, { origin: 'manual', proposalId: P2 })]) {
      fetchMock.mockResolvedValueOnce(json({ organizationId: ORG, replayed: false, rule }));
      await expect(client().createCompanyRule({ proposalId: P1, text: 'Ghi rõ hạn', requestId: REQ }))
        .rejects.toMatchObject({ code: 'decision_outcome_unknown', outcomeUnknown: true });
    }
    const cases: [string, string, number, string][] = [
      ['22023', 'hermes_company_rule_copy', 400, 'rule_copy'],
      ['22023', 'hermes_company_rule_duplicate', 400, 'rule_duplicate'],
      ['22023', 'hermes_company_rules_full', 400, 'rules_full'],
      ['22023', 'hermes_company_rule_text_invalid', 400, 'rule_text_invalid'],
      ['22023', 'hermes_company_rule_text_unstable', 400, 'rule_text_unstable'],
      ['22023', 'hermes_company_rule_source_invalid', 400, 'rule_source_invalid'],
      ['PT409', 'hermes_company_rule_request_reused', 409, 'request_reused'],
    ];
    for (const [code, message, status, expected] of cases) {
      fetchMock.mockResolvedValueOnce(denial(code, message, status));
      await expect(client().createCompanyRule({ proposalId: P1, text: 'Ghi rõ hạn', requestId: REQ }))
        .rejects.toMatchObject({ code: expected, outcomeUnknown: false });
    }
  });
});
