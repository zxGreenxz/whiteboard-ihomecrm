import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import type { HermesCallerScope } from './connectionClient';

const uuid = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
// Mã hạng mục thu chi lấy từ nguồn đề xuất (chữ): chỉ cần đúng dạng uuid; một mã cũ lệch phiên bản không được làm hỏng cả danh sách.
const anyUuid = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
// SQL to_char(... 'US') luôn trả đúng 6 chữ số phần triệu giây; con trỏ lịch sử cần đủ độ chính xác đó.
const isoMicro = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/).refine(value => Number.isFinite(Date.parse(value)));
// eslint-disable-next-line no-control-regex
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
// Giới hạn SQL (char_length) đếm theo code point; `.length` UTF-16 đếm emoji hai lần.
export const codePoints = (value: string) => Array.from(value).length;
const bounded = (max: number) => z.string().refine(value => codePoints(value) <= max);
// Đợt 5: category_rule / text_rule = đề xuất QUY TẮC CÔNG TY (người dùng gửi qua trò chuyện với trợ lý, hồ sơ 'chat'). Duyệt = áp cho toàn
// công ty ngay; ba loại cũ giữ nghĩa "duyệt = ghi nhận".
const kind = z.enum(['skill_crm_write', 'memory_crm_write', 'audit_warning', 'category_rule', 'text_rule']);
export const isCompanyRuleKind = (value: string) => value === 'category_rule' || value === 'text_rule';
/** Độ dài tối đa của một quy tắc chữ (SQL hermes_company_rules.body). */
export const COMPANY_RULE_MAX_CHARS = 300;
const status = z.enum(['pending', 'approved', 'rejected']);
const decisionValue = z.enum(['approve', 'reject']);
const seqNumber = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER - 1);
const profileName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const proposal = z.object({
  id: uuid, seq: seqNumber, kind, profile: profileName, userId: uuid, userName: bounded(120).nullable(),
  // Không đặt thêm luật nội dung chặt hơn CHECK của SQL: dòng đề xuất bất biến, một dòng "lạ" không được làm hỏng cả danh sách.
  // Đề xuất chờ và lịch sử đều trả đủ nội dung + nguồn; trang 20 + 20 dòng dài tối đa vẫn dưới trần 1 MiB (test SQL đo).
  title: bounded(200), content: bounded(4000),
  source: z.record(z.string(), z.unknown()), detectedAt: isoMicro, status,
  decidedBy: uuid.nullable(), decidedByName: bounded(120).nullable(), decidedAt: isoMicro.nullable(), note: bounded(500).nullable(),
  via: z.enum(['crm_ui', 'hermes_connector']).nullable(),
}).strict().refine(value => (value.status === 'pending') === (value.decidedAt === null && value.decidedBy === null && value.via === null)
  && (value.status !== 'pending' || value.note === null));
const cursor = z.object({ decidedAt: isoMicro, id: uuid }).strict();
// "Lần kiểm cuối" của từng hồ sơ trợ lý: job kiểm học tập trên máy chủ Hermes ghi mỗi lần chạy (kể cả không có đề xuất).
const audit = z.object({ profile: profileName, userId: uuid, userName: bounded(120).nullable(), generatedAt: isoMicro, receivedAt: isoMicro }).strict();
const snapshot = z.object({
  organizationId: uuid, canDecide: z.literal(true), pendingCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  pending: z.array(proposal).max(20), nextPendingAfterSeq: seqNumber.nullable(),
  history: z.array(proposal).max(20), nextHistoryCursor: cursor.nullable(), audits: z.array(audit).max(20),
}).strict().refine(value => value.pending.every(item => item.status === 'pending')
  && value.history.every(item => item.status !== 'pending')
  && value.pending.every((item, index) => index === 0 || item.seq > value.pending[index - 1].seq)
  && (value.nextPendingAfterSeq === null || value.nextPendingAfterSeq === value.pending[value.pending.length - 1]?.seq)
  && new Set([...value.pending, ...value.history].map(item => item.id)).size === value.pending.length + value.history.length);
const decided = z.object({ organizationId: uuid, decision: decisionValue, replayed: z.boolean(), proposals: z.array(proposal).min(1).max(20) }).strict();
const note = z.string().refine(value => value.trim() !== '' && codePoints(value.trim()) <= 500 && !controls.test(value));
const decideInput = z.object({
  requestId: uuid, proposalIds: z.array(uuid).min(1).max(20).refine(ids => new Set(ids).size === ids.length),
  decision: decisionValue, note: note.nullable(),
}).strict();

// Quy tắc chữ của công ty (app_private.hermes_company_rules qua hermes_company_rule_json_v1). Không chặt hơn CHECK của SQL.
const rule = z.object({
  id: uuid, number: seqNumber, text: bounded(COMPANY_RULE_MAX_CHARS), status: z.enum(['active', 'stopped']), origin: z.enum(['approval', 'manual']),
  proposalId: uuid, proposalNumber: seqNumber.nullable(), createdBy: uuid, createdByName: bounded(120).nullable(), createdAt: isoMicro,
  via: z.enum(['crm_ui', 'hermes_connector']), stoppedBy: uuid.nullable(), stoppedByName: bounded(120).nullable(), stoppedAt: isoMicro.nullable(),
  stopNote: bounded(500).nullable(),
}).strict().refine(value => (value.status === 'active') === (value.stoppedBy === null && value.stoppedAt === null)
  && (value.status === 'stopped' || value.stopNote === null));
const direction = z.enum(['expense', 'income']);
// Quy tắc hạng mục đã duyệt: cụm đã nối vào từ khoá của hạng mục; keywordPresent=false ⇒ ai đó đã gỡ cụm ở màn Loại thu chi.
const categoryRule = z.object({
  proposalId: uuid, number: seqNumber, phrase: bounded(4000), direction, typeId: anyUuid, typeName: bounded(4000).nullable(),
  keywordPresent: z.boolean(), decidedAt: isoMicro, decidedByName: bounded(120).nullable(),
}).strict();
// Kiểm va chạm của đề xuất quy tắc hạng mục còn chờ (câu cảnh báo do máy chủ viết sẵn bằng tiếng Việt).
const pendingCheck = z.object({
  proposalId: uuid, number: seqNumber, usable: z.boolean(), present: z.boolean(),
  conflicts: z.array(bounded(120)).max(200), overlaps: z.array(bounded(120)).max(20), warnings: z.array(bounded(300)).max(20),
}).strict();
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const rulesSnapshot = z.object({
  organizationId: uuid, canEditCategoryKeywords: z.boolean(),
  limits: z.object({ maxRules: count, maxChars: count, maxRuleChars: count, activeCount: count, activeChars: count }).strict(),
  activeRules: z.array(rule).max(200), stoppedRules: z.array(rule).max(20), categoryRules: z.array(categoryRule).max(50),
  pendingChecks: z.array(pendingCheck).max(20),
}).strict().refine(value => value.activeRules.every(item => item.status === 'active') && value.stoppedRules.every(item => item.status === 'stopped')
  && value.activeRules.length === value.limits.activeCount
  && new Set([...value.activeRules, ...value.stoppedRules].map(item => item.id)).size === value.activeRules.length + value.stoppedRules.length);
const ruleWritten = z.object({ organizationId: uuid, replayed: z.boolean(), rule }).strict();
const stopInput = z.object({ ruleId: uuid, requestId: uuid, note: note.nullable() }).strict();
const ruleText = z.string().refine(value => value.trim() !== '' && codePoints(value.trim()) <= COMPANY_RULE_MAX_CHARS);
const createInput = z.object({ proposalId: uuid, text: ruleText, requestId: uuid }).strict();

export type HermesLearningProposal = z.infer<typeof proposal>;
export type HermesLearningAudit = z.infer<typeof audit>;
export type HermesLearningSnapshot = z.infer<typeof snapshot>;
export type HermesLearningCursor = z.infer<typeof cursor>;
export type HermesLearningDecision = z.infer<typeof decided>;
export type HermesLearningDecideInput = z.infer<typeof decideInput>;
export type HermesCompanyRule = z.infer<typeof rule>;
export type HermesCompanyCategoryRule = z.infer<typeof categoryRule>;
export type HermesCompanyRuleCheck = z.infer<typeof pendingCheck>;
export type HermesCompanyRulesSnapshot = z.infer<typeof rulesSnapshot>;
export type HermesCompanyRuleWrite = z.infer<typeof ruleWritten>;
export type HermesCompanyRuleStopInput = z.infer<typeof stopInput>;
export type HermesCompanyRuleCreateInput = z.infer<typeof createInput>;
// Lỗi thành viên (không còn ACTIVE ở công ty đang chọn, hoặc đã nghỉ việc) khác lỗi thiếu quyền users.edit: trang phải nói đúng ngữ
// cảnh. Máy chủ phân biệt bằng câu báo của hermes_member_v1 / hermes_learning_admin_v1 (cùng mã 42501).
const MEMBERSHIP_DENIALS = new Set(['hermes_membership_required', 'hermes_learning_denied']);
export type HermesLearningErrorCode = 'invalid_request' | 'forbidden' | 'not_member' | 'conflict' | 'not_supported' | 'reauthentication_required'
  | 'context_changed' | 'cancelled' | 'timeout' | 'invalid_response' | 'backend_unavailable' | 'decision_outcome_unknown'
  // Đợt 5 — quy tắc công ty: máy chủ nêu đúng lý do (câu báo = mã) để trang nói lý do + việc làm tiếp. Đều là kết cục đã biết (đã lùi).
  | 'rule_editor_required' | 'rule_category_unusable' | 'rule_conflict' | 'rule_keywords_full' | 'rules_full' | 'rule_not_found'
  | 'rule_already_stopped' | 'request_reused' | 'rule_source_invalid' | 'rule_text_invalid' | 'rule_text_unstable' | 'rule_copy'
  | 'rule_duplicate';
// Câu báo → [SQLSTATE phải đi kèm, mã của trang]. Câu báo lạ hay lệch SQLSTATE rơi về phân loại chung như trước.
const RULE_DENIALS: ReadonlyMap<string, readonly [string, HermesLearningErrorCode]> = new Map([
  ['hermes_learning_rule_editor_required', ['42501', 'rule_editor_required']],
  ['hermes_learning_rule_category_unusable', ['22023', 'rule_category_unusable']],
  ['hermes_learning_rule_conflict', ['22023', 'rule_conflict']],
  ['hermes_learning_rule_keywords_full', ['22023', 'rule_keywords_full']],
  ['hermes_company_rules_full', ['22023', 'rules_full']],
  ['hermes_company_rule_not_found', ['22023', 'rule_not_found']],
  ['hermes_company_rule_already_stopped', ['PT409', 'rule_already_stopped']],
  ['hermes_company_rule_request_reused', ['PT409', 'request_reused']],
  ['hermes_company_rule_source_invalid', ['22023', 'rule_source_invalid']],
  ['hermes_company_rule_text_invalid', ['22023', 'rule_text_invalid']],
  ['hermes_company_rule_text_unstable', ['22023', 'rule_text_unstable']],
  ['hermes_company_rule_copy', ['22023', 'rule_copy']],
  ['hermes_company_rule_duplicate', ['22023', 'rule_duplicate']],
] as const);
const HTTP_OF: Readonly<Record<string, number>> = { '42501': 403, '22023': 400, PT409: 409 };
type Rpc = 'hermes_learning_review_v1' | 'hermes_learning_decide_v1' | 'hermes_company_rules_review_v1' | 'hermes_company_rule_stop_v1'
  | 'hermes_company_rule_create_v1';
export class HermesLearningError extends Error {
  /** `outcomeUnknown`: thao tác ghi đã có thể tới máy chủ; chỉ được gửi lại với CÙNG requestId. */
  constructor(readonly code: HermesLearningErrorCode, readonly outcomeUnknown = false) { super(code); }
}
interface Session { data: { session: { access_token: string; user: { id: string } } | null }; error: unknown }
interface Options {
  userId: string; organizationId: string; currentScope: () => HermesCallerScope;
  getSession?: () => Promise<Session>; fetch?: typeof globalThis.fetch; timeoutMs?: number;
}
const MAX_BYTES = 1_048_576;

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const length = response.headers.get('content-length');
  if (response.redirected || !response.body || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(response.headers.get('content-type') ?? '') ||
      length !== null && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > MAX_BYTES)) {
    void response.body?.cancel().catch(() => { /* Phản hồi lệch khuôn đã bị từ chối. */ }); throw new Error('invalid_response');
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let bytes = 0;
  const cancel = () => { void reader.cancel().catch(() => { /* Phản hồi đã huỷ không thể thành công. */ }); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (!signal.aborted) {
      const next = await reader.read();
      if (signal.aborted) throw new Error('cancelled');
      if (next.done) {
        const buffer = new Uint8Array(bytes); let offset = 0;
        for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.byteLength; }
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer)) as unknown;
      }
      bytes += next.value.byteLength; if (bytes > MAX_BYTES) throw new Error('invalid_response'); chunks.push(next.value);
    }
    throw new Error('cancelled');
  } finally { signal.removeEventListener('abort', cancel); cancel(); try { reader.releaseLock(); } catch { /* Luồng đã huỷ còn đang đóng. */ } }
}

/** JWT người dùng CRM. Đọc/duyệt đề xuất bài học của trợ lý Hermes trong công ty đang chọn; quyền do SQL quyết định
 * (users.edit). Không tự gửi lại thao tác ghi: mất phản hồi ⇒ báo "chưa rõ", chỉ lặp lại cùng requestId. */
export function createHermesLearningClient({ userId, organizationId, currentScope, getSession = () => supabase.auth.getSession(),
  fetch: request = globalThis.fetch.bind(globalThis), timeoutMs = 30000 }: Options) {
  if (!uuid.safeParse(userId).success || !uuid.safeParse(organizationId).success || typeof currentScope !== 'function' ||
      typeof getSession !== 'function' || typeof request !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) {
    throw new TypeError('invalid_learning_client');
  }
  async function invoke(rpc: Rpc, write: boolean, payload: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    let dispatched = false;
    const failure = (code: HermesLearningErrorCode, unknown = write && dispatched) =>
      new HermesLearningError(unknown ? 'decision_outcome_unknown' : code, unknown);
    if (signal?.aborted) throw failure('cancelled');
    const caller = { ...currentScope() };
    const checkScope = () => {
      const now = currentScope();
      if (caller.userId !== userId || caller.organizationId !== organizationId || !Number.isSafeInteger(caller.generation) || caller.generation < 0 ||
          now.userId !== userId || now.organizationId !== organizationId || now.generation !== caller.generation) throw failure('context_changed');
    };
    checkScope();
    const controller = new AbortController(); let stopped = false;
    let rejectStop: (error: HermesLearningError) => void = () => {};
    const stopPromise = new Promise<never>((_, reject) => { rejectStop = reject; });
    const stop = (code: 'cancelled' | 'timeout') => { if (stopped) return; stopped = true; rejectStop(failure(code)); controller.abort(); };
    const cancel = () => stop('cancelled'); signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    const check = () => { checkScope(); if (stopped) throw failure('cancelled'); };
    const work = async () => {
      check(); const result = await getSession(); check(); const session = result.data.session;
      if (result.error || !session || session.user.id !== userId || session.access_token.length > 16384 ||
          !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(session.access_token)) throw failure('reauthentication_required', false);
      const base = import.meta.env.VITE_SUPABASE_URL, apiKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
      if (typeof base !== 'string' || !/^https:\/\/[a-z0-9]{20}\.supabase\.co\/?$/.test(base) || typeof apiKey !== 'string' || !apiKey || apiKey.length > 16384) {
        throw failure('backend_unavailable', false);
      }
      const body = JSON.stringify({ p: { organizationId, ...payload } });
      if (new TextEncoder().encode(body).byteLength > 16384) throw failure('invalid_request', false);
      check(); dispatched = true;
      const response = await request(`${base.replace(/\/$/, '')}/rest/v1/rpc/${rpc}`, {
        method: 'POST', mode: 'cors', credentials: 'omit', redirect: 'error', cache: 'no-store',
        headers: { authorization: `Bearer ${session.access_token}`, apikey: apiKey, 'content-type': 'application/json', accept: 'application/json',
          'accept-profile': 'public', 'content-profile': 'public', 'x-organization-id': organizationId }, body, signal: controller.signal,
      });
      check();
      if (response.status === 401) { void response.body?.cancel().catch(() => { /* Phản hồi bị từ chối. */ }); throw failure('reauthentication_required', false); }
      // Lệnh ĐỌC gặp 404 (hàm chưa có trên máy chủ — web phát hành trước migration — kể cả thân không phải JSON của PostgREST): chưa hỗ trợ.
      if (!write && response.status === 404) { void response.body?.cancel().catch(() => { /* Hàm chưa có. */ }); throw failure('not_supported', false); }
      const raw = await readJson(response, controller.signal); check();
      if (response.status !== 200) {
        // message để unknown: câu báo lạ kiểu không được làm hỏng phân loại lỗi (vẫn là thiếu quyền như trước).
        const error = z.object({ code: z.string(), message: z.unknown().optional() }).passthrough().safeParse(raw);
        // Lỗi xác định: máy chủ đã lùi giao dịch, quyết định chưa được ghi.
        if (error.success) {
          const { code, message } = error.data;
          const named = typeof message === 'string' ? RULE_DENIALS.get(message) : undefined;
          if (named && named[0] === code && HTTP_OF[code] === response.status) throw failure(named[1], false);
          if (code === '42501' && response.status === 403) {
            throw failure(typeof message === 'string' && MEMBERSHIP_DENIALS.has(message) ? 'not_member' : 'forbidden', false);
          }
          if (code === 'PT409' && response.status === 409) throw failure('conflict', false);
          if (code === '22023' && response.status === 400) throw failure('invalid_request', false);
          if (code === 'PGRST202' && response.status === 404) throw failure('not_supported', false);
          if (code === 'PGRST301') throw failure('reauthentication_required', false);
        }
        throw failure('backend_unavailable');
      }
      return raw;
    };
    try { return await Promise.race([work(), stopPromise]); }
    catch (error) {
      if (error instanceof HermesLearningError) throw error;
      throw failure(stopped ? 'cancelled' : 'backend_unavailable');
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); controller.abort(); }
  }
  return {
    /** Trang đọc: `historyCursor` = trang lịch sử tiếp theo; `pendingAfterSeq` = các đề xuất chờ có số lớn hơn (trang chờ tiếp theo). */
    review: async (historyCursor: HermesLearningCursor | null, options?: { signal?: AbortSignal; pendingAfterSeq?: number | null }):
      Promise<HermesLearningSnapshot> => {
      const pendingAfterSeq = options?.pendingAfterSeq ?? null;
      if ((historyCursor !== null && !cursor.safeParse(historyCursor).success)
        || (pendingAfterSeq !== null && !seqNumber.safeParse(pendingAfterSeq).success)) throw new HermesLearningError('invalid_request');
      const raw = await invoke('hermes_learning_review_v1', false, { historyCursor, pendingAfterSeq }, options?.signal);
      const parsed = snapshot.safeParse(raw);
      if (!parsed.success || parsed.data.organizationId !== organizationId
        || (pendingAfterSeq !== null && parsed.data.pending.some(item => item.seq <= pendingAfterSeq))) throw new HermesLearningError('invalid_response');
      return parsed.data;
    },
    decide: async (input: HermesLearningDecideInput, options?: { signal?: AbortSignal }): Promise<HermesLearningDecision> => {
      const parsed = decideInput.safeParse(input);
      if (!parsed.success) throw new HermesLearningError('invalid_request');
      const want = { ...parsed.data, note: parsed.data.note === null ? null : parsed.data.note.trim() };
      const raw = await invoke('hermes_learning_decide_v1', true, want, options?.signal);
      const result = decided.safeParse(raw);
      const expected = want.decision === 'approve' ? 'approved' : 'rejected';
      if (!result.success || result.data.organizationId !== organizationId || result.data.decision !== want.decision
        || result.data.proposals.length !== want.proposalIds.length
        || !result.data.proposals.every(item => want.proposalIds.includes(item.id) && item.status === expected && item.note === want.note && item.via === 'crm_ui')) {
        // Phản hồi 200 lệch khuôn sau khi đã gửi lệnh ghi: không chắc đã ghi gì ⇒ coi như chưa rõ kết cục.
        throw new HermesLearningError('decision_outcome_unknown', true);
      }
      return result.data;
    },
    /** Quy tắc công ty (Đợt 5): đang áp dụng / đã ngừng, quy tắc hạng mục đã duyệt, kiểm va chạm của đề xuất quy tắc hạng mục còn chờ.
     * Máy chủ chưa có hàm (web phát hành trước migration) ⇒ lỗi `not_supported`: trang ẩn phần này. */
    companyRules: async (options?: { signal?: AbortSignal }): Promise<HermesCompanyRulesSnapshot> => {
      const raw = await invoke('hermes_company_rules_review_v1', false, {}, options?.signal);
      const parsed = rulesSnapshot.safeParse(raw);
      if (!parsed.success || parsed.data.organizationId !== organizationId) throw new HermesLearningError('invalid_response');
      return parsed.data;
    },
    /** "Ngừng áp dụng" một quy tắc chữ. requestId do trang sinh MỘT lần mỗi lần mở hộp: gửi lại cùng mã thì máy chủ trả kết quả cũ. */
    stopCompanyRule: async (input: HermesCompanyRuleStopInput, options?: { signal?: AbortSignal }): Promise<HermesCompanyRuleWrite> => {
      const parsed = stopInput.safeParse(input);
      if (!parsed.success) throw new HermesLearningError('invalid_request');
      const want = { ruleId: parsed.data.ruleId, requestId: parsed.data.requestId, note: parsed.data.note === null ? null : parsed.data.note.trim() };
      const raw = await invoke('hermes_company_rule_stop_v1', true, want, options?.signal);
      const result = ruleWritten.safeParse(raw);
      if (!result.success || result.data.organizationId !== organizationId || result.data.rule.id !== want.ruleId || result.data.rule.status !== 'stopped'
        || result.data.rule.stoppedBy !== userId || result.data.rule.stopNote !== want.note) throw new HermesLearningError('decision_outcome_unknown', true);
      return result.data;
    },
    /** "Tạo quy tắc công ty từ bài học này": chỉ từ bài học kiểu cũ đã duyệt; quản trị tự viết lại ≤ 300 ký tự (máy chủ làm sạch + che bí mật,
     * nên chữ lưu có thể khác chữ gửi — không so nguyên văn). Phát lại cùng requestId: quy tắc có thể đã bị ngừng, không ép trạng thái. */
    createCompanyRule: async (input: HermesCompanyRuleCreateInput, options?: { signal?: AbortSignal }): Promise<HermesCompanyRuleWrite> => {
      const parsed = createInput.safeParse(input);
      if (!parsed.success) throw new HermesLearningError('invalid_request');
      const want = { proposalId: parsed.data.proposalId, text: parsed.data.text.trim(), requestId: parsed.data.requestId };
      const raw = await invoke('hermes_company_rule_create_v1', true, want, options?.signal);
      const result = ruleWritten.safeParse(raw);
      if (!result.success || result.data.organizationId !== organizationId || result.data.rule.proposalId !== want.proposalId
        || result.data.rule.origin !== 'manual' || result.data.rule.createdBy !== userId || result.data.rule.via !== 'crm_ui') {
        throw new HermesLearningError('decision_outcome_unknown', true);
      }
      return result.data;
    },
  };
}
