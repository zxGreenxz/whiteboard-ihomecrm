// @vitest-environment jsdom
import { StrictMode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HermesLearningReview } from './HermesLearningReview';
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: { getSession: async () => ({
  data: { session: { user: { id: '11111111-1111-4111-8111-111111111111' }, access_token: 'fixture.browser.jwt' } }, error: null,
}) } } }));

const USER = '11111111-1111-4111-8111-111111111111', ORG = '22222222-2222-4222-8222-222222222222';
const P3 = '33333333-3333-4333-8333-333333333333', P2 = '44444444-4444-4444-8444-444444444444', P1 = '66666666-6666-4666-8666-666666666666';
const URL = 'https://abcdefghijklmnopqrst.supabase.co';
const scope = { userId: USER, organizationId: ORG, generation: 0 }, currentScope = () => scope;
type Item = Record<string, unknown> & { id: string; status: string; seq: number };
const proposal = (id: string, seq: number, extra: Record<string, unknown> = {}): Item => ({ id, seq, kind: 'skill_crm_write', profile: 'owner', userId: USER,
  userName: 'Nguyễn Chủ', title: `Skill crm-task-management: curator sửa lúc 31/10 08:30 — bài học ghi CRM #${seq}`,
  content: 'For task creation, rediscover crm_task_create before creating a task.',
  source: { type: 'curator_ledger', ledgerId: 'abc123def456', skill: 'crm-task-management', actor: 'curator', action: 'patch', sessionId: '20261017_064219_e91586aa',
    reasons: ['tool ghi crm_task_create'] },
  detectedAt: '2026-10-31T01:30:00.000000Z', status: 'pending', decidedBy: null, decidedByName: null, decidedAt: null, note: null, via: null,
  ...extra });
const decide = (item: Item, status: string, note: string | null, at = '2026-10-31T02:00:00.000001Z') => ({ ...item, status, note, decidedBy: USER,
  decidedByName: 'Quản trị', decidedAt: at, via: 'crm_ui' });
// Mốc kiểm tương đối với lúc chạy test (không ghim ngày): "vừa kiểm" và "đã quá 36 giờ".
const iso = (agoMs: number) => new Date(Date.now() - agoMs).toISOString().replace(/\.(\d{3})Z$/, '.$1000Z');
const auditOf = (agoMs: number) => ({ profile: 'owner', userId: USER, userName: 'Nguyễn Chủ', generatedAt: iso(agoMs), receivedAt: iso(agoMs - 60_000) });
let pending: Item[], history: Item[], audits: unknown[], writes: { p: Record<string, unknown> }[], reviews: { p: Record<string, unknown> }[];
let writeReply: (p: Record<string, unknown>) => Response, reviewReply: ((p: Record<string, unknown>) => Response) | null;
let fetchMock: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;
const json = (value: unknown, status = 200) => Response.json(value, { status });
const denial = (code: string, message: string, status: number) => json({ code, message, details: null, hint: null }, status);
// Đợt 5 — quy tắc công ty (máy chủ giả như SQL). Tên trung tính: repo công khai.
type Rule = Record<string, unknown> & { id: string; number: number; text: string };
const R1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', R2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', R3 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const NEW_RULE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', TYPE = '0d0d0d0d-0d0d-0d0d-0d0d-0d0d0d0d0d0d';
const ruleOf = (id: string, number: number, extra: Record<string, unknown> = {}): Rule => ({ id, number, text: `Quy tắc mẫu ${number}: ghi rõ hạn khi tạo việc.`,
  status: 'active', origin: 'approval', proposalId: P2, proposalNumber: 2, createdBy: USER, createdByName: 'Người A', createdAt: '2026-12-05T01:00:00.000001Z',
  via: 'crm_ui', stoppedBy: null, stoppedByName: null, stoppedAt: null, stopNote: null, ...extra });
const categoryProposal = (id: string, seq: number, extra: Record<string, unknown> = {}) => proposal(id, seq, { kind: 'category_rule', profile: 'chat',
  userName: 'Người A', title: 'Cụm «tờ rơi quảng cáo» → Tiếp thị (phiếu chi)',
  content: 'Từ nay, nội dung có cụm «tờ rơi quảng cáo» gợi ý hạng mục «Tiếp thị» cho phiếu chi của mọi người trong công ty.',
  source: { type: 'chat_proposal', rule: 'category', phrase: 'tờ rơi quảng cáo', direction: 'expense', typeId: TYPE, typeName: 'Tiếp thị' }, ...extra });
const textProposal = (id: string, seq: number, extra: Record<string, unknown> = {}) => proposal(id, seq, { kind: 'text_rule', profile: 'chat',
  userName: 'Người B', title: 'Quy tắc chữ: Luôn hỏi lại số phòng trước khi lập phiếu.', content: 'Luôn hỏi lại số phòng trước khi lập phiếu.',
  source: { type: 'chat_proposal', rule: 'text', text: 'Luôn hỏi lại số phòng trước khi lập phiếu.' }, ...extra });
let activeRules: Rule[], stoppedRules: Rule[], categoryRules: unknown[], pendingChecks: unknown[], canEdit: boolean;
let ruleWrites: { rpc: string; p: Record<string, unknown> }[], rulesReply: (() => Response) | null;
let stopReply: (p: Record<string, unknown>) => Response, createReply: (p: Record<string, unknown>) => Response;
function rulesOf() {
  return { organizationId: ORG, canEditCategoryKeywords: canEdit, limits: { maxRules: 20, maxChars: 3000, maxRuleChars: 300,
    activeCount: activeRules.length, activeChars: activeRules.reduce((sum, rule) => sum + Array.from(rule.text).length, 0) },
    activeRules, stoppedRules, categoryRules, pendingChecks };
}
function stopApplied(p: Record<string, unknown>) {
  const rule = activeRules.find(entry => entry.id === p.ruleId);
  if (!rule) return denial('22023', 'hermes_company_rule_not_found', 400);
  const stopped = { ...rule, status: 'stopped', stoppedBy: USER, stoppedByName: 'Quản trị', stoppedAt: '2026-12-05T03:00:00.000001Z', stopNote: p.note };
  activeRules = activeRules.filter(entry => entry !== rule); stoppedRules = [stopped, ...stoppedRules];
  return json({ organizationId: ORG, replayed: false, rule: stopped });
}
function createApplied(p: Record<string, unknown>) {
  const source = history.find(item => item.id === p.proposalId)!;
  const created = ruleOf(NEW_RULE, activeRules.length + stoppedRules.length + 1, { text: p.text, origin: 'manual', proposalId: p.proposalId,
    proposalNumber: source.seq, createdByName: 'Quản trị' });
  activeRules = [...activeRules, created];
  return json({ organizationId: ORG, replayed: false, rule: created });
}
function applied(p: Record<string, unknown>) {
  const ids = p.proposalIds as string[], status = p.decision === 'approve' ? 'approved' : 'rejected';
  const done = pending.filter(item => ids.includes(item.id)).map(item => decide(item, status, p.note as string | null));
  pending = pending.filter(item => !ids.includes(item.id)); history = [...done, ...history];
  return json({ organizationId: ORG, decision: p.decision, replayed: false, proposals: done });
}
/** Như SQL: 20 đề xuất chờ một trang (theo số, sau pendingAfterSeq), lịch sử 20 dòng, kèm lần kiểm cuối. */
function snapshotOf(p: Record<string, unknown>) {
  const after = typeof p.pendingAfterSeq === 'number' ? p.pendingAfterSeq : 0;
  const rest = pending.filter(item => item.seq > after), page = rest.slice(0, 20);
  return { organizationId: ORG, canDecide: true, pendingCount: pending.length, pending: page,
    nextPendingAfterSeq: rest.length > 20 ? page[19]!.seq : null, history: history.slice(0, 20), nextHistoryCursor: null, audits };
}
async function respond(path: RequestInfo | URL, init?: RequestInit) {
  const body = JSON.parse(init!.body as string) as { p: Record<string, unknown> };
  if (String(path).endsWith('/hermes_learning_review_v1')) {
    reviews.push(body);
    if (reviewReply) return reviewReply(body.p);
    return json(snapshotOf(body.p));
  }
  if (String(path).endsWith('/hermes_learning_decide_v1')) { writes.push(body); return writeReply(body.p); }
  if (String(path).endsWith('/hermes_company_rules_review_v1')) return rulesReply ? rulesReply() : json(rulesOf());
  if (String(path).endsWith('/hermes_company_rule_stop_v1')) { ruleWrites.push({ rpc: 'stop', p: body.p }); return stopReply(body.p); }
  if (String(path).endsWith('/hermes_company_rule_create_v1')) { ruleWrites.push({ rpc: 'create', p: body.p }); return createReply(body.p); }
  throw new Error('unexpected_fixture_route');
}
beforeEach(() => {
  vi.stubEnv('VITE_SUPABASE_URL', URL); vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_fixture');
  scope.generation = 0; pending = [proposal(P3, 3)]; history = []; audits = [auditOf(30 * 60_000)]; writes = []; reviews = [];
  writeReply = applied; reviewReply = null;
  activeRules = []; stoppedRules = []; categoryRules = []; pendingChecks = []; canEdit = true; ruleWrites = []; rulesReply = null;
  stopReply = stopApplied; createReply = createApplied;
  fetchMock = vi.fn<typeof globalThis.fetch>(respond); vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
// Liên kết tới màn Loại thu chi cần router (trang thật nằm trong BrowserRouter của ứng dụng).
const view = () => <MemoryRouter><HermesLearningReview userId={USER} organizationId={ORG} currentScope={currentScope} /></MemoryRouter>;
const UUID4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

describe('Cài đặt › Hermes › Bài học chờ duyệt', () => {
  it('tự đọc khi mở tab, duyệt kèm ghi chú bằng một quyết định có requestId, rồi đọc lại', async () => {
    render(<StrictMode>{view()}</StrictMode>);
    const article = await screen.findByRole('article', { name: 'Đề xuất #3' });
    expect(within(article).getByText('For task creation, rediscover crm_task_create before creating a task.')).toBeTruthy();
    expect(within(article).getByText(/Skill crm-task-management · curator \(tự học sau phiên\) sửa · phiên …e91586aa/)).toBeTruthy();
    expect(within(article).getByText(/mã sổ curator \(dùng khi gỡ\): abc123def456/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Bài học chờ duyệt (1)' })).toBeTruthy();
    fireEvent.click(within(article).getByRole('button', { name: 'Duyệt' }));
    fireEvent.change(within(article).getByLabelText('Ghi chú (không bắt buộc)'), { target: { value: '  Đúng, tạo việc qua task.create  ' } });
    fireEvent.click(within(article).getByRole('button', { name: 'Xác nhận duyệt' }));
    await screen.findByText('Đã duyệt đề xuất #3.');
    await screen.findByText('Không có bài học nào đang chờ duyệt.');
    expect(writes).toHaveLength(1);
    expect(writes[0]!.p).toMatchObject({ organizationId: ORG, proposalIds: [P3], decision: 'approve', note: 'Đúng, tạo việc qua task.create' });
    expect(writes[0]!.p.requestId).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    const historyBlock = screen.getByLabelText('Lịch sử duyệt');
    expect(within(historyBlock).getByText(/#3 · Đã duyệt · Quản trị/)).toBeTruthy();
    // Lịch sử xem được đủ nội dung và mã sổ curator để gỡ sau khi Bỏ.
    expect(within(historyBlock).getByText('For task creation, rediscover crm_task_create before creating a task.')).toBeTruthy();
    expect(within(historyBlock).getByText(/mã sổ curator \(dùng khi gỡ\): abc123def456/)).toBeTruthy();
    expect(fetchMock.mock.calls.every(([path]) => /hermes_(learning_(review|decide)|company_rules_review)_v1$/.test(String(path)))).toBe(true);
  });

  it('nói đúng hành vi hiện tại: bài học đã có hiệu lực, "Bỏ" chỉ ghi nhận — gỡ khỏi trợ lý làm tay', async () => {
    pending = [proposal(P1, 1), proposal(P2, 2, { kind: 'memory_crm_write', source: { type: 'memory', file: 'memories/MEMORY.md' } })];
    render(view());
    const intro = await screen.findByText(/được đưa vào đây để chủ\/quản trị viên xem lại/);
    expect(intro.textContent).toMatch(/đã có hiệu lực từ lúc trợ lý tự ghi — trợ lý không chờ duyệt/);
    expect(intro.textContent).toMatch(/Bỏ chỉ ghi nhận bài học sai — việc gỡ bài học khỏi trợ lý hiện do người vận hành làm tay/);
    expect(intro.textContent).not.toMatch(/sẽ được gỡ khỏi trợ lý/);
    const second = await screen.findByRole('article', { name: 'Đề xuất #2' });
    expect(within(second).getByText(/Bộ nhớ · hồ sơ owner · Nguyễn Chủ/)).toBeTruthy();
    expect(within(second).getByText('Bộ nhớ memories/MEMORY.md')).toBeTruthy();
    fireEvent.click(within(second).getByRole('button', { name: 'Bỏ' }));
    expect(within(second).getByText(/Bỏ chỉ ghi lại quyết định; bài học vẫn còn ở trợ lý/)).toBeTruthy();
    fireEvent.click(within(second).getByRole('button', { name: 'Huỷ' }));
    expect(writes).toHaveLength(0);
    fireEvent.click(within(second).getByRole('button', { name: 'Bỏ' }));
    fireEvent.click(within(second).getByRole('button', { name: 'Xác nhận bỏ' }));
    await screen.findByText('Đã bỏ đề xuất #2. Bài học vẫn còn ở trợ lý cho tới khi người vận hành gỡ.');
    expect(writes[0]!.p).toMatchObject({ proposalIds: [P2], decision: 'reject', note: null });
    expect(await screen.findByRole('article', { name: 'Đề xuất #1' })).toBeTruthy();
  });

  it('hiện cảnh báo kiểm học, số phần và báo rõ khi nội dung bị cắt', async () => {
    pending = [
      proposal(P1, 1, { kind: 'audit_warning', title: 'Cảnh báo kiểm học: tên tool không còn trong danh mục CRM — skills/x/SKILL.md',
        source: { type: 'audit_finding', finding: 'dead_tool_name', file: 'skills/x/SKILL.md', severity: 'high' } }),
      proposal(P2, 2, { source: { type: 'curator_ledger', ledgerId: 'def456', skill: 'x', actor: 'agent', action: 'write_file', part: 12, parts: 12,
        contentTruncated: true, omittedChars: 4200 } }),
      proposal(P3, 3, { source: { type: 'skill_unledgered', file: 'skills/y/SKILL.md', diffUnavailable: true } }),
    ];
    render(view());
    const warning = await screen.findByRole('article', { name: 'Đề xuất #1' });
    expect(within(warning).getByText(/Cảnh báo kiểm học · hồ sơ owner/)).toBeTruthy();
    expect(within(warning).getByText('skills/x/SKILL.md')).toBeTruthy();
    const cut = screen.getByRole('article', { name: 'Đề xuất #2' });
    expect(within(cut).getByText(/trợ lý trong phiên ghi file/)).toBeTruthy();
    expect(within(cut).getByText(/phần 12\/12 của cùng bài học/).textContent).toMatch(/BỊ CẮT: còn 4200 ký tự chưa hiện/);
    expect(within(screen.getByRole('article', { name: 'Đề xuất #3' })).getByText(/File skills\/y\/SKILL.md đổi ngoài sổ curator/)).toBeTruthy();
  });

  it('hiện lần kiểm cuối của từng hồ sơ; quá 36 giờ hoặc chưa có lần kiểm nào thì cảnh báo', async () => {
    render(view());
    const fresh = await screen.findByLabelText('Lần kiểm cuối');
    expect(within(fresh).getByText(/Lần kiểm cuối · hồ sơ owner \(Nguyễn Chủ\):/).textContent).not.toMatch(/quá 36 giờ/);
    cleanup();
    audits = [auditOf(40 * 3_600_000)];
    render(view());
    expect((await screen.findByText(/đã quá 36 giờ: job kiểm học tập có thể đã ngừng/)).textContent).toMatch(/hồ sơ owner/);
    cleanup();
    audits = [];
    render(view());
    await screen.findByText(/Chưa có lần kiểm học tập nào được ghi nhận/);
  });

  it('đề xuất chờ phân trang 20 theo số; "Xem thêm đề xuất" đọc trang sau bằng pendingAfterSeq', async () => {
    pending = Array.from({ length: 23 }, (_, n) => proposal(`88888888-8888-4888-8888-${String(n + 1).padStart(12, '0')}`, n + 1));
    render(view());
    await screen.findByRole('article', { name: 'Đề xuất #20' });
    expect(screen.queryByRole('article', { name: 'Đề xuất #21' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Xem thêm đề xuất (còn 3)' }));
    await screen.findByRole('article', { name: 'Đề xuất #23' });
    expect(reviews.at(-1)!.p).toMatchObject({ historyCursor: null, pendingAfterSeq: 20 });
    expect(screen.getAllByRole('article')).toHaveLength(23);
    expect(screen.queryByRole('button', { name: /Xem thêm đề xuất/ })).toBeNull();
  });

  it('mất phản hồi khi ghi: báo chưa rõ, khoá thao tác khác, chỉ gửi lại đúng lệnh cũ', async () => {
    writeReply = () => json({ error: 'gateway' }, 502);
    render(view());
    const article = await screen.findByRole('article', { name: 'Đề xuất #3' });
    fireEvent.click(within(article).getByRole('button', { name: 'Duyệt' }));
    fireEvent.click(within(article).getByRole('button', { name: 'Xác nhận duyệt' }));
    await screen.findByText(/Chưa rõ máy chủ đã ghi quyết định này chưa/);
    expect((within(article).getByRole('button', { name: 'Xác nhận duyệt' }) as HTMLButtonElement).disabled).toBe(true);
    writeReply = applied;
    fireEvent.click(screen.getByRole('button', { name: 'Gửi lại với cùng mã' }));
    await screen.findByText('Đã duyệt đề xuất #3.');
    expect(writes).toHaveLength(2);
    expect(writes[1]!.p).toEqual(writes[0]!.p);
  });

  it('máy chủ đã ghi nhưng mất phản hồi: tải lại không còn đề xuất, gửi lại cùng mã vẫn báo đúng số đề xuất', async () => {
    let lost = true, first: Record<string, unknown> | null = null;
    writeReply = p => {
      if (lost) { lost = false; first = p; applied(p); return json({ error: 'gateway' }, 502); }
      expect(p).toEqual(first);
      const done = history.filter(item => (p.proposalIds as string[]).includes(item.id));
      return json({ organizationId: ORG, decision: p.decision, replayed: true, proposals: done });
    };
    render(view());
    const article = await screen.findByRole('article', { name: 'Đề xuất #3' });
    fireEvent.click(within(article).getByRole('button', { name: 'Duyệt' }));
    fireEvent.click(within(article).getByRole('button', { name: 'Xác nhận duyệt' }));
    await screen.findByText(/Chưa rõ máy chủ đã ghi quyết định này chưa/);
    await screen.findByText('Không có bài học nào đang chờ duyệt.');
    fireEvent.click(screen.getByRole('button', { name: 'Gửi lại với cùng mã' }));
    await screen.findByText('Đã duyệt đề xuất #3. (Máy chủ đã ghi từ lần gửi trước.)');
    expect(writes).toHaveLength(2);
  });

  it('đề xuất đã có người quyết định: báo xung đột và đọc lại', async () => {
    writeReply = () => { pending = []; return json({ code: 'PT409', message: 'hermes_learning_already_decided', details: null, hint: null }, 409); };
    render(view());
    const article = await screen.findByRole('article', { name: 'Đề xuất #3' });
    fireEvent.click(within(article).getByRole('button', { name: 'Bỏ' }));
    fireEvent.click(within(article).getByRole('button', { name: 'Xác nhận bỏ' }));
    await screen.findByText('Đề xuất này đã được quyết định trước đó. Danh sách đã được tải lại.');
    await screen.findByText('Không có bài học nào đang chờ duyệt.');
  });

  it('thiếu quyền hoặc máy chủ chưa có chức năng thì nói rõ, không hiện danh sách rỗng', async () => {
    reviewReply = () => json({ code: '42501', message: 'PRIVATE', details: null, hint: null }, 403);
    render(view());
    await screen.findByText(/Chỉ chủ hoặc quản trị viên công ty \(quyền quản lý người dùng\)/);
    expect(screen.queryByText('Không có bài học nào đang chờ duyệt.')).toBeNull();
    expect(screen.queryByText('PRIVATE')).toBeNull();
    expect(screen.queryByText(/Chưa có lần kiểm học tập nào/)).toBeNull();
    cleanup();
    // Lỗi thành viên ở công ty đang chọn (không phải thiếu quyền): câu báo nói đúng ngữ cảnh, không bảo người dùng "chỉ chủ hoặc quản trị viên".
    reviewReply = () => json({ code: '42501', message: 'hermes_membership_required', details: null, hint: null }, 403);
    render(view());
    await screen.findByText(/không còn là thành viên đang hoạt động của công ty này nên không xem được/);
    expect(screen.queryByText(/Chỉ chủ hoặc quản trị viên công ty/)).toBeNull();
    expect(screen.queryByText('hermes_membership_required')).toBeNull();
    cleanup();
    reviewReply = () => json({ code: 'PGRST202', message: 'x', details: null, hint: null }, 404);
    render(view());
    await screen.findByText('Máy chủ chưa có chức năng duyệt bài học (cơ sở dữ liệu chưa được cập nhật).');
  });

  it('lịch sử phân trang bằng con trỏ của máy chủ', async () => {
    pending = [];
    const first = Array.from({ length: 20 }, (_, n) => decide(proposal(`77777777-7777-4777-8777-${String(n).padStart(12, '0')}`, 100 - n), 'approved', null,
      `2026-10-30T${String(23 - n).padStart(2, '0')}:00:00.000000Z`));
    const older = decide(proposal(P1, 1), 'rejected', 'sai nghiệp vụ', '2026-10-29T01:00:00.000000Z');
    const cursor = { decidedAt: first[19]!.decidedAt, id: first[19]!.id };
    reviewReply = p => json({ ...snapshotOf(p), history: p.historyCursor ? [older] : first, nextHistoryCursor: p.historyCursor ? null : cursor });
    render(view());
    await screen.findByText(/#100 · Đã duyệt/);
    fireEvent.click(screen.getByRole('button', { name: 'Xem thêm lịch sử' }));
    await screen.findByText(/#1 · Đã bỏ · Quản trị .* — ghi chú: sai nghiệp vụ/);
    expect(reviews.at(-1)!.p.historyCursor).toEqual(cursor);
    expect(screen.queryByRole('button', { name: 'Xem thêm lịch sử' })).toBeNull();
  });
});

describe('Cài đặt › Hermes › Bài học — quy tắc công ty (Đợt 5)', () => {
  it('lô có đề xuất quy tắc: nói rõ "Duyệt là áp dụng cho toàn công ty", nhãn loại, nội dung có nghĩa, cảnh báo của máy chủ', async () => {
    pending = [categoryProposal(P1, 1), textProposal(P2, 2), proposal(P3, 3)];
    pendingChecks = [{ proposalId: P1, number: 1, usable: false, present: false, conflicts: ['Quảng cáo'], overlaps: [],
      warnings: ['Sau khi duyệt, cụm «tờ rơi quảng cáo» vẫn chưa tự gợi ý «Tiếp thị» vì luật có sẵn hoặc hạng mục khác cùng khớp.'] }];
    render(view());
    const callout = await screen.findByRole('note', { name: 'Duyệt đề xuất quy tắc công ty' });
    expect(callout.textContent).toMatch(/Duyệt là áp dụng cho toàn công ty/);
    expect(callout.textContent).toMatch(/Bỏ là không áp dụng cho ai, kể cả người đề xuất/);
    const category = screen.getByRole('article', { name: 'Đề xuất #1' });
    expect(within(category).getByText(/Quy tắc hạng mục · người đề xuất: Người A · gửi/)).toBeTruthy();
    expect(within(category).getByText('Cụm «tờ rơi quảng cáo» → hạng mục «Tiếp thị» · phiếu chi')).toBeTruthy();
    const checks = within(category).getByLabelText('Kiểm trước khi duyệt');
    expect(within(checks).getByText(/Hạng mục đích không còn dùng được/)).toBeTruthy();
    expect(within(checks).getByText(/đang là từ khoá của hạng mục khác cùng loại phiếu \(«Quảng cáo»\)/)).toBeTruthy();
    expect(within(checks).getByText(/vẫn chưa tự gợi ý «Tiếp thị»/)).toBeTruthy();
    expect(within(checks).getAllByRole('link', { name: 'màn Loại thu chi' })[0]!.getAttribute('href')).toBe('/settings/income-expense-types');
    // Thuật ngữ nội bộ không lộ ra màn hình.
    expect(screen.queryByText(/category_rule|text_rule|chat_proposal|hồ sơ chat/)).toBeNull();
    const text = screen.getByRole('article', { name: 'Đề xuất #2' });
    expect(within(text).getByText(/Quy tắc chữ · người đề xuất: Người B/)).toBeTruthy();
    expect(within(screen.getByRole('article', { name: 'Đề xuất #3' })).getByText(/Skill · hồ sơ owner/)).toBeTruthy();
    fireEvent.click(within(text).getByRole('button', { name: 'Bỏ' }));
    expect(within(text).getByText('Bỏ là không áp dụng cho ai, kể cả người đề xuất.')).toBeTruthy();
    fireEvent.click(within(text).getByRole('button', { name: 'Huỷ' }));
    fireEvent.click(within(text).getByRole('button', { name: 'Duyệt' }));
    expect(within(text).getByText(/Duyệt là áp dụng cho toàn công ty ngay: quy tắc vào danh sách Quy tắc công ty đang áp dụng/)).toBeTruthy();
    fireEvent.click(within(text).getByRole('button', { name: 'Xác nhận duyệt' }));
    await screen.findByText('Đã duyệt đề xuất #2: quy tắc đã áp dụng cho toàn công ty.');
    expect(writes[0]!.p).toMatchObject({ proposalIds: [P2], decision: 'approve', note: null });
  });

  it('người duyệt không sửa được từ khoá hạng mục: nói rõ cần ai, khoá Duyệt quy tắc hạng mục; lỗi máy chủ thành câu dùng được', async () => {
    pending = [categoryProposal(P1, 1), textProposal(P2, 2)];
    canEdit = false;
    render(view());
    const category = await screen.findByRole('article', { name: 'Đề xuất #1' });
    await within(category).findByText(/Chỉ chủ công ty hoặc quản trị hệ thống có quyền Sửa loại thu chi mới duyệt được quy tắc hạng mục/);
    expect((within(category).getByRole('button', { name: 'Duyệt' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(category).getByRole('button', { name: 'Bỏ' }) as HTMLButtonElement).disabled).toBe(false);
    const text = screen.getByRole('article', { name: 'Đề xuất #2' });
    expect((within(text).getByRole('button', { name: 'Duyệt' }) as HTMLButtonElement).disabled).toBe(false);
    // Máy chủ từ chối lúc duyệt (trần quy tắc): câu nêu lý do + việc làm tiếp, không lộ mã.
    writeReply = () => denial('22023', 'hermes_company_rules_full', 400);
    fireEvent.click(within(text).getByRole('button', { name: 'Duyệt' }));
    fireEvent.click(within(text).getByRole('button', { name: 'Xác nhận duyệt' }));
    await screen.findByText(/Chưa duyệt được: công ty đã đủ 20 quy tắc đang áp dụng hoặc 3000 ký tự. Ngừng bớt quy tắc/);
    expect(screen.queryByText(/hermes_company_rules_full/)).toBeNull();
  });

  it('danh sách quy tắc đang áp dụng / đã ngừng; Ngừng áp dụng gửi đúng khuôn, mất phản hồi thì gửi lại cùng mã', async () => {
    activeRules = [ruleOf(R1, 1), ruleOf(R2, 2, { origin: 'manual', proposalId: P3, proposalNumber: 5, createdByName: 'Quản trị', via: 'crm_ui' })];
    stoppedRules = [ruleOf(R3, 3, { status: 'stopped', stoppedBy: USER, stoppedByName: 'Quản trị', stoppedAt: '2026-12-04T03:00:00.000001Z', stopNote: 'đã cũ' })];
    render(view());
    const section = await screen.findByRole('region', { name: 'Quy tắc công ty' });
    expect(within(section).getByLabelText('Mức dùng quy tắc').textContent).toMatch(/2\/20 quy tắc · \d+\/3000 ký tự/);
    const first = within(section).getByRole('listitem', { name: 'Quy tắc 1' });
    expect(within(first).getByText('Quy tắc mẫu 1: ghi rõ hạn khi tạo việc.')).toBeTruthy();
    expect(within(first).getByText(/Duyệt từ đề xuất #2 · Người A ·/)).toBeTruthy();
    expect(within(section).getByText(/Tạo tay từ bài học #5 · Quản trị ·/)).toBeTruthy();
    const stopped = within(section).getByLabelText('Quy tắc đã ngừng');
    expect(within(stopped).getByText(/Ngừng bởi Quản trị · .* — ghi chú: đã cũ/)).toBeTruthy();
    stopReply = () => json({ error: 'gateway' }, 502);
    fireEvent.click(within(first).getByRole('button', { name: 'Ngừng áp dụng' }));
    fireEvent.change(within(first).getByLabelText('Ghi chú khi ngừng (không bắt buộc)'), { target: { value: '  quy trình đã đổi  ' } });
    fireEvent.click(within(first).getByRole('button', { name: 'Xác nhận ngừng áp dụng' }));
    await screen.findByText(/Chưa rõ máy chủ đã ngừng quy tắc 1 chưa/);
    // Khoá mọi thao tác ghi khác cho tới khi gửi lại hoặc bỏ qua.
    expect((within(section).getByRole('button', { name: 'Ngừng áp dụng' }) as HTMLButtonElement).disabled).toBe(true);
    stopReply = stopApplied;
    fireEvent.click(screen.getByRole('button', { name: 'Gửi lại với cùng mã' }));
    await screen.findByText(/Đã ngừng áp dụng quy tắc 1: trợ lý của mọi người không nhận quy tắc này nữa/);
    expect(ruleWrites).toHaveLength(2);
    expect(ruleWrites[0]!.p).toEqual({ organizationId: ORG, ruleId: R1, requestId: expect.stringMatching(UUID4), note: 'quy trình đã đổi' });
    expect(ruleWrites[1]!.p).toEqual(ruleWrites[0]!.p);
    await waitFor(() => expect(within(section).queryByRole('listitem', { name: 'Quy tắc 1' })).toBeNull());
    expect(within(section).getByLabelText('Mức dùng quy tắc').textContent).toMatch(/^1\/20 quy tắc/);
  });

  it('Ngừng áp dụng: bấm lại sau lỗi đã biết giữ nguyên requestId của hộp; mở hộp mới thì mã mới', async () => {
    activeRules = [ruleOf(R1, 1), ruleOf(R2, 2)];
    let calls = 0;
    stopReply = p => (++calls === 1 ? denial('22023', 'hermes_learning_invalid', 400) : stopApplied(p));
    render(view());
    const first = await screen.findByRole('listitem', { name: 'Quy tắc 1' });
    fireEvent.click(within(first).getByRole('button', { name: 'Ngừng áp dụng' }));
    fireEvent.click(within(first).getByRole('button', { name: 'Xác nhận ngừng áp dụng' }));
    expect((await within(first).findByRole('alert')).textContent).toMatch(/Chưa ngừng được: ghi chú tối đa 500 ký tự/);
    fireEvent.click(within(first).getByRole('button', { name: 'Xác nhận ngừng áp dụng' }));
    await screen.findByText(/Đã ngừng áp dụng quy tắc 1/);
    expect(ruleWrites.map(write => write.p.requestId)).toEqual([ruleWrites[0]!.p.requestId, ruleWrites[0]!.p.requestId]);
    expect(ruleWrites[0]!.p.note).toBeNull();
    const second = await screen.findByRole('listitem', { name: 'Quy tắc 2' });
    await waitFor(() => expect((within(second).getByRole('button', { name: 'Ngừng áp dụng' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(second).getByRole('button', { name: 'Ngừng áp dụng' }));
    fireEvent.click(within(second).getByRole('button', { name: 'Xác nhận ngừng áp dụng' }));
    await screen.findByText(/Đã ngừng áp dụng quy tắc 2/);
    expect(ruleWrites[2]!.p).toMatchObject({ ruleId: R2 });
    expect(ruleWrites[2]!.p.requestId).not.toBe(ruleWrites[0]!.p.requestId);
  });

  it('bài học kiểu cũ đã duyệt: tạo quy tắc công ty — chặn > 300 ký tự, lỗi chép nguyên văn nói rõ, gửi đúng khuôn', async () => {
    pending = [];
    history = [decide(proposal(P3, 3), 'approved', null), decide(proposal(P1, 1), 'rejected', 'sai', '2026-10-30T02:00:00.000001Z'),
      decide(textProposal(P2, 2), 'approved', null, '2026-10-29T02:00:00.000001Z')];
    render(view());
    const historyBlock = await screen.findByLabelText('Lịch sử duyệt');
    await within(historyBlock).findByRole('button', { name: 'Tạo quy tắc công ty từ bài học này' });
    // Chỉ bài học kiểu cũ ĐÃ duyệt (không phải bài học đã bỏ, không phải đề xuất quy tắc).
    expect(within(historyBlock).getAllByRole('button', { name: 'Tạo quy tắc công ty từ bài học này' })).toHaveLength(1);
    fireEvent.click(within(historyBlock).getByRole('button', { name: 'Tạo quy tắc công ty từ bài học này' }));
    const box = within(historyBlock).getByLabelText('Tạo quy tắc công ty');
    expect(within(box).getByText(/không chép nguyên văn tiêu đề hay\s+nội dung bài học/)).toBeTruthy();
    const input = within(box).getByLabelText('Quy tắc công ty từ bài học #3');
    fireEvent.change(input, { target: { value: 'ạ'.repeat(301) } });
    expect(within(box).getByText(/301\/300 ký tự — quá giới hạn, hãy rút gọn/)).toBeTruthy();
    const create = within(box).getByRole('button', { name: 'Tạo quy tắc' }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.click(create);
    expect(ruleWrites).toHaveLength(0);
    let calls = 0;
    createReply = p => (++calls === 1 ? denial('22023', 'hermes_company_rule_copy', 400) : createApplied(p));
    const typed = 'Khi tạo việc cho nhân viên, luôn ghi rõ hạn hoàn thành.';
    fireEvent.change(input, { target: { value: `  ${typed}  ` } });
    // Đếm theo ký tự (code point) của chữ đã cắt khoảng trắng hai đầu, như giới hạn của máy chủ.
    expect(within(box).getByText(new RegExp(`^${Array.from(typed).length}/300 ký tự · Công ty còn trống 20 quy tắc, 3000 ký tự`))).toBeTruthy();
    fireEvent.click(within(box).getByRole('button', { name: 'Tạo quy tắc' }));
    expect((await within(box).findByRole('alert')).textContent).toMatch(/đang chép nguyên văn bài học .* Hãy tự viết lại ngắn gọn/);
    const reads = fetchMock.mock.calls.length;
    fireEvent.click(within(box).getByRole('button', { name: 'Tạo quy tắc' }));
    await screen.findByText(/Đã tạo quy tắc 1 từ bài học #3: áp dụng ngay cho trợ lý của mọi người trong công ty/);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(reads); // tải lại sau khi tạo
    expect(ruleWrites).toHaveLength(2);
    expect(ruleWrites[1]!.p).toEqual({ organizationId: ORG, proposalId: P3, text: 'Khi tạo việc cho nhân viên, luôn ghi rõ hạn hoàn thành.',
      requestId: expect.stringMatching(UUID4) });
    expect(ruleWrites[1]!.p.requestId).toBe(ruleWrites[0]!.p.requestId);
    await within(historyBlock).findByText('Đã có quy tắc 1 đang áp dụng từ bài học này (xem mục Quy tắc công ty).');
    expect(within(historyBlock).queryByRole('button', { name: 'Tạo quy tắc công ty từ bài học này' })).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Quy tắc công ty' })).getByText(/Tạo tay từ bài học #3 · Quản trị/)).toBeTruthy();
  });

  it('quy tắc hạng mục đã duyệt: cụm, hạng mục, loại phiếu, từ khoá còn hay đã bị gỡ, liên kết tới màn Loại thu chi', async () => {
    categoryRules = [
      { proposalId: P1, number: 4, phrase: 'tờ rơi quảng cáo', direction: 'expense', typeId: TYPE, typeName: 'Tiếp thị', keywordPresent: true,
        decidedAt: '2026-12-05T01:00:00.000001Z', decidedByName: 'Quản trị' },
      { proposalId: P2, number: 6, phrase: 'tiền phạt trễ hạn', direction: 'income', typeId: TYPE, typeName: 'Thu khác', keywordPresent: false,
        decidedAt: '2026-12-04T01:00:00.000001Z', decidedByName: null },
    ];
    render(view());
    const block = await screen.findByLabelText('Quy tắc hạng mục đã duyệt');
    const present = within(block).getByRole('listitem', { name: 'Quy tắc hạng mục #4' });
    expect(within(present).getByText('#4 · Cụm «tờ rơi quảng cáo» → hạng mục «Tiếp thị» · phiếu chi')).toBeTruthy();
    expect(within(present).getByText(/Đang là từ khoá của hạng mục\. Duyệt bởi Quản trị/)).toBeTruthy();
    const removed = within(block).getByRole('listitem', { name: 'Quy tắc hạng mục #6' });
    expect(within(removed).getByText(/phiếu thu$/)).toBeTruthy();
    expect(within(removed).getByText(/Đã bị gỡ khỏi từ khoá ở màn hạng mục — cụm này không còn tự gợi ý/)).toBeTruthy();
    expect(within(block).getByRole('link', { name: 'màn Loại thu chi' }).getAttribute('href')).toBe('/settings/income-expense-types');
    expect(within(screen.getByRole('region', { name: 'Quy tắc công ty' })).getByText('Chưa có quy tắc nào đang áp dụng.')).toBeTruthy();
  });

  it('máy chủ chưa có chức năng quy tắc công ty: ẩn phần quy tắc, tab Bài học vẫn chạy; lỗi khác báo riêng', async () => {
    history = [decide(proposal(P1, 1), 'approved', null)];
    rulesReply = () => denial('PGRST202', 'Could not find the function public.hermes_company_rules_review_v1', 404);
    render(view());
    await screen.findByRole('article', { name: 'Đề xuất #3' });
    expect(screen.queryByRole('region', { name: 'Quy tắc công ty' })).toBeNull();
    expect(screen.queryByText(/quy tắc công ty/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Tạo quy tắc công ty từ bài học này' })).toBeNull();
    fireEvent.click(within(screen.getByRole('article', { name: 'Đề xuất #3' })).getByRole('button', { name: 'Duyệt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận duyệt' }));
    await screen.findByText('Đã duyệt đề xuất #3.');
    cleanup();
    pending = [proposal(P3, 3)]; history = [];
    rulesReply = () => json({ error: 'boom' }, 500);
    render(view());
    await screen.findByRole('article', { name: 'Đề xuất #3' });
    await screen.findByText('Chưa đọc được danh sách quy tắc công ty. Bấm Tải lại khi dịch vụ sẵn sàng.');
    expect(screen.queryByRole('region', { name: 'Quy tắc công ty' })).toBeNull();
  });
});
