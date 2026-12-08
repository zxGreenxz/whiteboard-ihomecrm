import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { HermesCallerScope } from './connectionClient';
import { codePoints, COMPANY_RULE_MAX_CHARS, createHermesLearningClient, HermesLearningError, isCompanyRuleKind, type HermesCompanyRule,
  type HermesCompanyRuleCheck, type HermesCompanyRuleCreateInput, type HermesCompanyRulesSnapshot, type HermesCompanyRuleStopInput,
  type HermesLearningAudit, type HermesLearningCursor, type HermesLearningDecideInput, type HermesLearningProposal } from './learningReviewClient';

interface Props { userId: string; organizationId: string; currentScope: () => HermesCallerScope }
type Decision = HermesLearningDecideInput['decision'];
// Lệnh ghi mất phản hồi: chỉ được gửi lại đúng lệnh này (cùng requestId). Giữ cả số vì lần tải lại có thể đã gỡ mục khỏi danh sách
// (máy chủ thật ra đã ghi).
type Unknown = { type: 'decide'; input: HermesLearningDecideInput; seq: number; rule: boolean }
  | { type: 'stop'; input: HermesCompanyRuleStopInput; number: number }
  | { type: 'create'; input: HermesCompanyRuleCreateInput; seq: number };
// Hộp ghi của quy tắc công ty: requestId sinh MỘT lần khi mở hộp ⇒ bấm lại (sau lỗi đã biết, hay gửi lại khi chưa rõ) không ghi hai lần.
interface Box { requestId: string; error: string | null }
interface State {
  busy: boolean; loaded: boolean; message: string | null; pendingCount: number;
  pending: HermesLearningProposal[]; pendingAfter: number | null;
  history: HermesLearningProposal[]; cursor: HermesLearningCursor | null; audits: HermesLearningAudit[];
  selected: { item: HermesLearningProposal; decision: Decision } | null;
  unknown: Unknown | null;
  // null = chưa đọc được, hoặc máy chủ chưa có chức năng quy tắc công ty (web phát hành trước migration) ⇒ ẩn phần này.
  rules: HermesCompanyRulesSnapshot | null; rulesMessage: string | null; rulesNotice: string | null;
  stopping: (Box & { rule: HermesCompanyRule }) | null;
  creating: (Box & { item: HermesLearningProposal }) | null;
}
const initial = (): State => ({ busy: false, loaded: false, message: null, pendingCount: 0, pending: [], pendingAfter: null, history: [],
  cursor: null, audits: [], selected: null, unknown: null, rules: null, rulesMessage: null, rulesNotice: null, stopping: null, creating: null });
const kinds: Record<HermesLearningProposal['kind'], string> = { skill_crm_write: 'Skill', memory_crm_write: 'Bộ nhớ', audit_warning: 'Cảnh báo kiểm học',
  category_rule: 'Quy tắc hạng mục', text_rule: 'Quy tắc chữ' };
const actions: Record<string, string> = { create: 'tạo', edit: 'sửa', patch: 'sửa', write_file: 'ghi file', remove_file: 'xoá file', delete: 'xoá',
  archive: 'lưu trữ', rollback: 'khôi phục' };
const verbs: Record<Decision, string> = { approve: 'Duyệt', reject: 'Bỏ' };
const CATEGORY_PAGE = '/settings/income-expense-types';
// Lỗi đã biết mà mục đích không còn như lúc mở hộp ⇒ đóng hộp, báo ở khu quy tắc, tải lại. Lỗi khác (sửa chữ / ghi chú được) giữ hộp mở.
const STOP_CLOSING: ReadonlySet<string> = new Set(['rule_not_found', 'rule_already_stopped', 'request_reused', 'forbidden', 'not_member', 'context_changed']);
const CREATE_CLOSING: ReadonlySet<string> = new Set(['rule_source_invalid', 'request_reused', 'forbidden', 'not_member', 'context_changed']);
// Cùng ngưỡng "outbox quá cũ" của job nạp trên máy chủ Hermes (staleAfterHours mặc định 36).
const STALE_AFTER_MS = 36 * 3_600_000;
const time = (value: string | null) => value ? new Date(value).toLocaleString('vi-VN') : '';
const text = (value: unknown, max = 80) => typeof value === 'string' && value.trim() ? Array.from(value.trim()).slice(0, max).join('') : null;
const unique = (items: HermesLearningProposal[], more: HermesLearningProposal[]) =>
  [...items, ...more.filter(item => !items.some(seen => seen.id === item.id))];
const categoryLine = (phrase: string | null, typeName: string | null, direction: unknown) =>
  `Cụm «${phrase ?? '(không rõ)'}» → hạng mục «${typeName ?? '(không rõ)'}»${direction === 'income' ? ' · phiếu thu' : direction === 'expense' ? ' · phiếu chi' : ''}`;
const reloadAfter = (error: unknown, closing: ReadonlySet<string>) => error instanceof HermesLearningError && (error.outcomeUnknown || closing.has(error.code));

function sourceLine(item: HermesLearningProposal) {
  const { source } = item;
  const parts: string[] = [];
  if (source.type === 'curator_ledger') {
    const skill = text(source.skill), session = text(source.sessionId, 64);
    const who = source.actor === 'curator' ? 'curator (tự học sau phiên)' : source.actor === 'agent' ? 'trợ lý trong phiên' : text(source.actor);
    const action = typeof source.action === 'string' ? actions[source.action] ?? text(source.action, 40) : null;
    parts.push(`Skill ${skill ?? '(không rõ)'}${who ? ` · ${who} ${action ?? 'đổi'}` : ''}`);
    if (session) parts.push(`phiên …${session.slice(-8)}`);
    if (source.diffUnavailable === true) parts.push('không dựng lại được bản trước — nội dung là cả file');
    // Mã đầy đủ: người vận hành cần đúng mã này để gỡ bài học khỏi trợ lý sau khi Bỏ.
    const ledgerId = text(source.ledgerId);
    if (ledgerId) parts.push(`mã sổ curator (dùng khi gỡ): ${ledgerId}`);
  } else if (source.type === 'memory') {
    parts.push(`Bộ nhớ ${text(source.file) ?? ''}`.trim());
    const entry = text(source.entrySha256, 64);
    if (entry) parts.push(`mã mục bộ nhớ (dùng khi gỡ): ${entry.slice(0, 12)}`);
  } else if (source.type === 'skill_unledgered') {
    parts.push(`File ${text(source.file, 160) ?? '(không rõ)'} đổi ngoài sổ curator — nội dung là cả file hiện tại`);
  } else if (source.type === 'audit_finding') {
    const where = text(source.file, 160) ?? text(source.skill);
    if (where) parts.push(where);
    const ledgerId = text(source.ledgerId);
    if (ledgerId) parts.push(`mã sổ curator: ${ledgerId}`);
  }
  if (typeof source.part === 'number' && typeof source.parts === 'number') parts.push(`phần ${source.part}/${source.parts} của cùng bài học (xem đủ các phần)`);
  if (source.contentTruncated === true) {
    parts.push(`BỊ CẮT: còn ${typeof source.omittedChars === 'number' ? source.omittedChars : 'nhiều'} ký tự chưa hiện, nhờ người vận hành xem tại hồ sơ trợ lý`);
  }
  const reasons = Array.isArray(source.reasons) ? source.reasons.map(reason => text(reason, 120)).filter(Boolean).slice(0, 3) : [];
  if (reasons.length) parts.push(`dấu hiệu: ${reasons.join('; ')}`);
  return parts.join(' · ');
}
function ruleOrigin(rule: HermesCompanyRule) {
  const from = rule.proposalNumber === null ? '' : ` #${rule.proposalNumber}`;
  const how = rule.origin === 'approval' ? `Duyệt từ đề xuất${from || ' quy tắc chữ'}` : `Tạo tay từ bài học${from || ' đã duyệt'}`;
  const who = rule.createdByName ?? (rule.origin === 'approval' ? 'người duyệt' : 'quản trị');
  return `${how} · ${who} · ${time(rule.createdAt)}${rule.via === 'hermes_connector' ? ' · qua Zalo' : ''}`;
}
function readMessage(error: unknown) {
  if (error instanceof HermesLearningError) {
    if (error.code === 'forbidden') return 'Chỉ chủ hoặc quản trị viên công ty (quyền quản lý người dùng) mới xem và duyệt được bài học của trợ lý.';
    if (error.code === 'not_member') return 'Tài khoản của bạn không còn là thành viên đang hoạt động của công ty này nên không xem được bài học của trợ lý. Chọn lại công ty đang làm việc hoặc nhờ chủ công ty kiểm tra tư cách thành viên.';
    if (error.code === 'not_supported') return 'Máy chủ chưa có chức năng duyệt bài học (cơ sở dữ liệu chưa được cập nhật).';
    if (error.code === 'reauthentication_required') return 'Phiên CRM cần được xác minh lại. Hãy đăng nhập lại.';
    if (error.code === 'context_changed') return 'Tài khoản hoặc công ty đã thay đổi. Tải lại trang trước khi tiếp tục.';
  }
  return 'Chưa đọc được danh sách bài học. Tải lại khi dịch vụ sẵn sàng.';
}
function readRulesMessage(error: HermesLearningError) {
  if (error.code === 'reauthentication_required') return 'Phiên CRM cần được xác minh lại. Hãy đăng nhập lại để xem quy tắc công ty.';
  if (error.code === 'forbidden' || error.code === 'not_member') return 'Chưa xem được quy tắc công ty: cần là thành viên đang hoạt động có quyền quản lý người dùng.';
  return 'Chưa đọc được danh sách quy tắc công ty. Bấm Tải lại khi dịch vụ sẵn sàng.';
}
/** Câu chung cho mọi lệnh ghi; null = để câu riêng của từng lệnh quyết định. */
function commonWriteMessage(error: HermesLearningError, what: string) {
  if (error.code === 'forbidden') return `Bạn không còn quyền ${what} trong công ty này (cần quyền quản lý người dùng).`;
  if (error.code === 'not_member') return `Tài khoản của bạn không còn là thành viên đang hoạt động của công ty này nên không ${what} được.`;
  if (error.code === 'reauthentication_required') return 'Phiên CRM cần được xác minh lại. Hãy đăng nhập lại.';
  if (error.code === 'context_changed') return 'Tài khoản hoặc công ty đã thay đổi. Tải lại trang trước khi tiếp tục.';
  return null;
}
function writeMessage(error: unknown) {
  if (error instanceof HermesLearningError) {
    if (error.outcomeUnknown) return 'Chưa rõ máy chủ đã ghi quyết định này chưa. Gửi lại với cùng mã hoặc tải lại danh sách để đối chiếu.';
    if (error.code === 'forbidden') return 'Bạn không còn quyền duyệt bài học của trợ lý trong công ty này.';
    if (error.code === 'not_member') return 'Tài khoản của bạn không còn là thành viên đang hoạt động của công ty này nên không duyệt được bài học của trợ lý.';
    if (error.code === 'conflict') return 'Đề xuất này đã được quyết định trước đó. Danh sách đã được tải lại.';
    if (error.code === 'invalid_request') return 'Quyết định chưa hợp lệ. Ghi chú tối đa 500 ký tự; đề xuất có thể không còn trong công ty này.';
    if (error.code === 'not_supported') return 'Máy chủ chưa có chức năng duyệt bài học (cơ sở dữ liệu chưa được cập nhật).';
    if (error.code === 'reauthentication_required') return 'Phiên CRM cần được xác minh lại. Hãy đăng nhập lại.';
    if (error.code === 'rule_editor_required') return 'Chưa duyệt được: quy tắc hạng mục chỉ do chủ công ty hoặc quản trị hệ thống có quyền Sửa loại thu chi duyệt. Nhờ người có quyền duyệt, hoặc Bỏ đề xuất nếu không cần.';
    if (error.code === 'rule_category_unusable') return 'Chưa duyệt được: hạng mục đích không còn dùng được (đã ẩn, đã lưu trữ hoặc thuộc luồng hệ thống). Mở lại hạng mục ở màn Loại thu chi rồi duyệt, hoặc Bỏ đề xuất.';
    if (error.code === 'rule_conflict') return 'Chưa duyệt được: cụm này đã là từ khoá của một hạng mục khác cùng loại phiếu. Gỡ cụm khỏi hạng mục kia ở màn Loại thu chi rồi duyệt lại, hoặc Bỏ đề xuất.';
    if (error.code === 'rule_keywords_full') return 'Chưa duyệt được: hạng mục đích đã đủ 60 từ khoá. Gỡ bớt từ khoá không dùng ở màn Loại thu chi rồi duyệt lại.';
    if (error.code === 'rules_full') return 'Chưa duyệt được: công ty đã đủ 20 quy tắc đang áp dụng hoặc 3000 ký tự. Ngừng bớt quy tắc không còn cần ở mục Quy tắc công ty rồi duyệt lại.';
  }
  return 'Chưa ghi được quyết định. Tải lại danh sách khi dịch vụ sẵn sàng.';
}
function stopMessage(error: unknown) {
  if (error instanceof HermesLearningError) {
    if (error.code === 'rule_not_found') return 'Không tìm thấy quy tắc này trong công ty. Danh sách đã được tải lại.';
    if (error.code === 'rule_already_stopped') return 'Quy tắc này đã được ngừng trước đó. Danh sách đã được tải lại.';
    if (error.code === 'request_reused') return 'Lần gửi này trùng mã với một lệnh khác nên chưa ngừng được. Danh sách đã được tải lại; mở lại hộp Ngừng áp dụng để làm lại.';
    if (error.code === 'invalid_request') return 'Chưa ngừng được: ghi chú tối đa 500 ký tự và không chứa ký tự điều khiển. Sửa ghi chú rồi bấm lại.';
    if (error.code === 'not_supported') return 'Máy chủ chưa có chức năng quy tắc công ty (cơ sở dữ liệu chưa được cập nhật).';
    const common = commonWriteMessage(error, 'ngừng quy tắc công ty');
    if (common) return common;
  }
  return 'Chưa ngừng được quy tắc. Bấm lại khi dịch vụ sẵn sàng.';
}
function createMessage(error: unknown) {
  if (error instanceof HermesLearningError) {
    if (error.code === 'rule_copy') return 'Chưa tạo được: quy tắc đang chép nguyên văn bài học (tiêu đề, nội dung hay một đoạn từ 80 ký tự trở lên). Hãy tự viết lại ngắn gọn bằng lời của bạn rồi bấm Tạo quy tắc.';
    if (error.code === 'rule_duplicate') return 'Chưa tạo được: đã có quy tắc đang áp dụng cùng nội dung, hoặc bài học này đã có quy tắc đang áp dụng. Xem mục Quy tắc công ty; muốn thay thì ngừng quy tắc cũ trước.';
    if (error.code === 'rules_full') return 'Chưa tạo được: công ty đã đủ 20 quy tắc đang áp dụng hoặc 3000 ký tự. Ngừng bớt quy tắc không còn cần, hoặc rút gọn quy tắc này.';
    if (error.code === 'rule_text_invalid' || error.code === 'invalid_request') return 'Chưa tạo được: quy tắc cần có chữ và tối đa 300 ký tự (sau khi gộp khoảng trắng thừa). Sửa lại rồi bấm Tạo quy tắc.';
    if (error.code === 'rule_text_unstable') return 'Chưa tạo được: phần che mật khẩu / mã trong câu chưa ổn định (thường do xuống dòng thừa, dòng trống liền nhau hay ký hiệu định dạng như ** quanh giá trị). Viết lại thành câu thường, bỏ xuống dòng thừa và ký hiệu định dạng, không ghi mật khẩu hay mã thật, rồi bấm Tạo quy tắc.';
    if (error.code === 'rule_source_invalid') return 'Chưa tạo được: chỉ tạo quy tắc từ bài học Skill, Bộ nhớ hay Cảnh báo kiểm học đã duyệt. Danh sách đã được tải lại để xem trạng thái mới.';
    if (error.code === 'request_reused') return 'Lần gửi này trùng mã với một lệnh khác nên chưa tạo được. Danh sách đã được tải lại; mở lại hộp để tạo.';
    if (error.code === 'not_supported') return 'Máy chủ chưa có chức năng quy tắc công ty (cơ sở dữ liệu chưa được cập nhật).';
    const common = commonWriteMessage(error, 'tạo quy tắc công ty');
    if (common) return common;
  }
  return 'Chưa tạo được quy tắc. Bấm lại khi dịch vụ sẵn sàng.';
}
const decidedMessage = (decision: Decision, seq: number, rule: boolean, replayed: boolean) => `${decision === 'approve'
  ? rule ? `Đã duyệt đề xuất #${seq}: quy tắc đã áp dụng cho toàn công ty.` : `Đã duyệt đề xuất #${seq}.`
  : rule ? `Đã bỏ đề xuất #${seq}: quy tắc không áp dụng cho ai.` : `Đã bỏ đề xuất #${seq}. Bài học vẫn còn ở trợ lý cho tới khi người vận hành gỡ.`}${
  replayed ? ' (Máy chủ đã ghi từ lần gửi trước.)' : ''}`;

/** "Lần kiểm cuối" của từng hồ sơ trợ lý: job kiểm học tập ngừng chạy thì bài học mới không còn tới đây — báo rõ cho chủ. */
function AuditStatus({ audits }: { audits: HermesLearningAudit[] }) {
  if (!audits.length) {
    return <p className="text-sm text-destructive">Chưa có lần kiểm học tập nào được ghi nhận: job kiểm trên máy chủ Hermes chưa chạy
      (hoặc chưa cài), nên bài học mới của trợ lý chưa được đưa vào đây.</p>;
  }
  const staleBefore = Date.now() - STALE_AFTER_MS;
  return <ul aria-label="Lần kiểm cuối" className="space-y-1 text-sm text-muted-foreground">
    {audits.map(item => {
      const stale = Date.parse(item.generatedAt) < staleBefore;
      return <li key={`${item.userId}:${item.profile}`} className={stale ? 'text-destructive' : undefined}>
        Lần kiểm cuối · hồ sơ {item.profile}{item.userName ? ` (${item.userName})` : ''}: {time(item.generatedAt)}
        {stale ? ' — đã quá 36 giờ: job kiểm học tập có thể đã ngừng, bài học mới có thể chưa được đưa vào đây.' : ''}</li>;
    })}
  </ul>;
}

const pageLink = <Link to={CATEGORY_PAGE} className="font-medium underline underline-offset-2">màn Loại thu chi</Link>;

/** Đề xuất quy tắc hạng mục còn chờ: điều máy chủ kiểm được trước khi duyệt (hạng mục còn dùng được, va chạm, câu cảnh báo). */
function RuleChecks({ check, editorBlocked }: { check: HermesCompanyRuleCheck | undefined; editorBlocked: boolean }) {
  if (!editorBlocked && (!check || (check.usable && !check.conflicts.length && !check.warnings.length))) return null;
  const conflicts = check ? check.conflicts.slice(0, 5).map(name => `«${name}»`).join(', ') + (check.conflicts.length > 5 ? ', …' : '') : '';
  return <div aria-label="Kiểm trước khi duyệt" className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs dark:border-amber-900 dark:bg-amber-950/40">
    {editorBlocked && <p className="text-destructive">Chỉ chủ công ty hoặc quản trị hệ thống có quyền Sửa loại thu chi mới duyệt được quy tắc hạng mục.
      Bạn vẫn Bỏ được đề xuất này; muốn áp dụng thì nhờ người có quyền duyệt.</p>}
    {check?.usable === false && <p className="text-destructive">Hạng mục đích không còn dùng được (đã ẩn, đã lưu trữ hoặc thuộc luồng hệ thống) nên
      duyệt sẽ bị từ chối. Mở lại hạng mục ở {pageLink}, hoặc Bỏ đề xuất.</p>}
    {check && check.conflicts.length > 0 && <p className="text-destructive">Cụm này đang là từ khoá của hạng mục khác cùng loại phiếu ({conflicts}) nên
      duyệt sẽ bị từ chối. Gỡ cụm ở hạng mục đó tại {pageLink} rồi duyệt, hoặc Bỏ đề xuất.</p>}
    {check?.warnings.map((warning, index) => <p key={index} className="break-words">{warning}</p>)}
  </div>;
}

interface RulesProps {
  rules: HermesCompanyRulesSnapshot; notice: string | null; locked: boolean; stopping: State['stopping']; stopNote: string;
  onStopNote: (value: string) => void; onOpenStop: (rule: HermesCompanyRule) => void; onConfirmStop: () => void; onCancelStop: () => void;
}
/** Quy tắc công ty: đang áp dụng (Ngừng áp dụng có lưu vết), đã ngừng, và quy tắc hạng mục đã duyệt (từ khoá còn hay đã bị gỡ). */
function CompanyRules({ rules, notice, locked, stopping, stopNote, onStopNote, onOpenStop, onConfirmStop, onCancelStop }: RulesProps) {
  const { limits } = rules;
  const noteTooLong = codePoints(stopNote.trim()) > 500;
  return <section aria-label="Quy tắc công ty" className="space-y-3 rounded-lg border p-3 text-sm">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="font-medium">Quy tắc công ty đang áp dụng</h3>
      <p aria-label="Mức dùng quy tắc" className="text-xs text-muted-foreground">
        {limits.activeCount}/{limits.maxRules} quy tắc · {limits.activeChars}/{limits.maxChars} ký tự</p>
    </div>
    <p className="text-muted-foreground">Trợ lý của mọi người trong công ty nhận các quy tắc này làm dữ liệu tham khảo; quy tắc không thắng luật an
      toàn và không cấp thêm quyền. Quy tắc có từ đề xuất quy tắc chữ đã duyệt, hoặc do quản trị tạo từ một bài học đã duyệt (nút trong mục Lịch sử).</p>
    {notice && <p role="status" className="rounded-lg bg-muted p-2">{notice}</p>}
    {rules.activeRules.length === 0 ? <p className="text-muted-foreground">Chưa có quy tắc nào đang áp dụng.</p>
      : <ol aria-label="Quy tắc đang áp dụng" className="space-y-2">
        {rules.activeRules.map(rule => <li key={rule.id} aria-label={`Quy tắc ${rule.number}`} className="space-y-2 rounded-lg border p-3">
          <div className="flex items-start gap-2"><Badge variant="secondary" className="shrink-0">Quy tắc {rule.number}</Badge>
            <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">{rule.text}</p></div>
          <p className="break-words text-xs text-muted-foreground">{ruleOrigin(rule)}</p>
          {stopping?.rule.id === rule.id ? <div aria-label="Xác nhận ngừng áp dụng" className="space-y-2 rounded-lg border p-3">
            <h4 className="font-medium">Ngừng áp dụng quy tắc {rule.number}</h4>
            <p className="text-xs text-muted-foreground">Trợ lý của mọi người sẽ không nhận quy tắc này nữa. Ngừng là vĩnh viễn: quy tắc chuyển sang mục
              Đã ngừng, không bật lại được.</p>
            <Label htmlFor={`hermes-rule-stop-${rule.id}`}>Ghi chú khi ngừng (không bắt buộc)</Label>
            <Textarea id={`hermes-rule-stop-${rule.id}`} value={stopNote} maxLength={500} disabled={locked}
              onChange={event => onStopNote(event.target.value)} placeholder="Ví dụ: quy trình đã đổi, quy tắc không còn đúng" />
            {noteTooLong && <p className="text-xs text-destructive">Ghi chú tối đa 500 ký tự.</p>}
            {stopping.error && <p role="alert" className="text-xs text-destructive">{stopping.error}</p>}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="destructive" disabled={locked || noteTooLong} onClick={onConfirmStop}>Xác nhận ngừng áp dụng</Button>
              <Button size="sm" variant="outline" disabled={locked} onClick={onCancelStop}>Huỷ</Button>
            </div>
          </div> : <Button size="sm" variant="outline" disabled={locked} onClick={() => onOpenStop(rule)}>Ngừng áp dụng</Button>}
        </li>)}
      </ol>}
    {rules.stoppedRules.length > 0 && <details aria-label="Quy tắc đã ngừng" className="rounded-lg border p-2">
      <summary className="cursor-pointer text-muted-foreground">Đã ngừng ({rules.stoppedRules.length}{rules.stoppedRules.length >= 20 ? ' gần nhất' : ''})</summary>
      <ul className="mt-2 space-y-2">
        {rules.stoppedRules.map(rule => <li key={rule.id} className="space-y-1 rounded border p-2">
          <p className="whitespace-pre-wrap break-words"><span className="text-muted-foreground">Quy tắc {rule.number}: </span>{rule.text}</p>
          <p className="break-words text-xs text-muted-foreground">Ngừng bởi {rule.stoppedByName ?? 'quản trị'} · {time(rule.stoppedAt)}
            {rule.stopNote ? ` — ghi chú: ${rule.stopNote}` : ''}</p>
          <p className="break-words text-xs text-muted-foreground">{ruleOrigin(rule)}</p>
        </li>)}
      </ul>
    </details>}
    {rules.categoryRules.length > 0 && <div aria-label="Quy tắc hạng mục đã duyệt" className="space-y-2">
      <h3 className="font-medium">Quy tắc hạng mục đã duyệt</h3>
      <p className="text-muted-foreground">Mỗi quy tắc là một từ khoá của hạng mục: nội dung có cụm đó tự gợi ý hạng mục cho mọi người trong công ty.
        Sửa hoặc gỡ từ khoá ở {pageLink}.</p>
      <ul className="space-y-2">
        {rules.categoryRules.map(item => <li key={item.proposalId} aria-label={`Quy tắc hạng mục #${item.number}`} className="space-y-1 rounded-lg border p-2">
          <p className="break-words">#{item.number} · {categoryLine(text(item.phrase, 60), text(item.typeName, 60), item.direction)}</p>
          <p className={`break-words text-xs ${item.keywordPresent ? 'text-muted-foreground' : 'text-amber-700 dark:text-amber-400'}`}>
            {item.keywordPresent ? 'Đang là từ khoá của hạng mục.' : 'Đã bị gỡ khỏi từ khoá ở màn hạng mục — cụm này không còn tự gợi ý.'}
            {' '}Duyệt bởi {item.decidedByName ?? 'người duyệt'} · {time(item.decidedAt)}</p>
        </li>)}
      </ul>
    </div>}
  </section>;
}

interface CreateProps {
  item: HermesLearningProposal; box: Box; value: string; limits: HermesCompanyRulesSnapshot['limits']; locked: boolean;
  onValue: (value: string) => void; onConfirm: () => void; onCancel: () => void;
}
/** "Tạo quy tắc công ty từ bài học này": quản trị tự viết lại ≤ 300 ký tự; máy chủ từ chối bản chép nguyên văn bài học. */
function CreateRuleBox({ item, box, value, limits, locked, onValue, onConfirm, onCancel }: CreateProps) {
  const used = codePoints(value.trim()), over = used > COMPANY_RULE_MAX_CHARS, id = `hermes-rule-create-${item.id}`;
  return <div aria-label="Tạo quy tắc công ty" className="space-y-2 rounded-lg border p-3">
    <Label htmlFor={id}>Quy tắc công ty từ bài học #{item.seq}</Label>
    <p className="text-xs text-muted-foreground">Tự viết lại thành một quy tắc ngắn, rõ cho mọi người trong công ty; không chép nguyên văn tiêu đề hay
      nội dung bài học. Quy tắc áp dụng ngay cho trợ lý của mọi người sau khi tạo.</p>
    <Textarea id={id} value={value} disabled={locked} onChange={event => onValue(event.target.value)}
      placeholder="Ví dụ: Khi tạo việc cho nhân viên, luôn ghi rõ hạn hoàn thành." />
    <p aria-live="polite" className={`text-xs ${over ? 'text-destructive' : 'text-muted-foreground'}`}>
      {used}/{COMPANY_RULE_MAX_CHARS} ký tự{over ? ' — quá giới hạn, hãy rút gọn.' : ''} · Công ty còn trống
      {' '}{Math.max(0, limits.maxRules - limits.activeCount)} quy tắc, {Math.max(0, limits.maxChars - limits.activeChars)} ký tự.</p>
    {box.error && <p role="alert" className="text-xs text-destructive">{box.error}</p>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={locked || !used || over} onClick={onConfirm}>Tạo quy tắc</Button>
      <Button size="sm" variant="outline" disabled={locked} onClick={onCancel}>Huỷ</Button>
    </div>
  </div>;
}

/** Cài đặt › Hermes › "Bài học chờ duyệt". Bài học về cách GHI dữ liệu CRM mà trợ lý tự học được đưa vào đây để chủ/admin
 * xem lại và ghi nhận quyết định (quyền do SQL quyết định). Bài học kiểu cũ đã có hiệu lực từ lúc trợ lý tự ghi; "Bỏ" chỉ ghi
 * nhận quyết định, việc gỡ khỏi trợ lý làm tay. Sở thích, cách nói chuyện, việc ngoài CRM không vào danh sách này.
 * Đợt 5: đề xuất QUY TẮC CÔNG TY (quy tắc hạng mục / quy tắc chữ) thì ngược lại — duyệt là áp dụng ngay cho toàn công ty, bỏ là không
 * áp dụng cho ai; kèm danh sách quy tắc đang áp dụng (Ngừng áp dụng) và tạo quy tắc từ bài học kiểu cũ đã duyệt. */
export function HermesLearningReview({ userId, organizationId, currentScope }: Props) {
  const client = useMemo(() => createHermesLearningClient({ userId, organizationId, currentScope }), [userId, organizationId, currentScope]);
  const [state, setState] = useState<State>(initial);
  const [note, setNote] = useState('');
  const [stopNote, setStopNote] = useState('');
  const [ruleText, setRuleText] = useState('');
  const life = useRef({ alive: false, generation: 0, controller: null as AbortController | null });
  useLayoutEffect(() => {
    const current = life.current; current.alive = true; current.generation++;
    return () => { current.alive = false; current.generation++; current.controller?.abort(); current.controller = null; };
  }, []);
  async function run<T>(work: (signal: AbortSignal) => Promise<T>, done: (result: T, previous: State) => State,
    failed: (error: unknown, previous: State) => State) {
    const current = life.current, scope = { ...currentScope() }, generation = current.generation;
    if (!current.alive || current.controller || scope.userId !== userId || scope.organizationId !== organizationId) return;
    const controller = new AbortController(); current.controller = controller;
    const valid = () => {
      const now = currentScope();
      return current.alive && current.generation === generation && !controller.signal.aborted && now.userId === userId &&
        now.organizationId === organizationId && now.generation === scope.generation;
    };
    setState(previous => ({ ...previous, busy: true }));
    try {
      const result = await work(controller.signal);
      if (valid()) setState(previous => done(result, { ...previous, busy: false }));
    } catch (error) {
      if (valid()) setState(previous => failed(error, { ...previous, busy: false }));
    } finally { if (current.controller === controller) current.controller = null; }
  }
  const load = (message: string | null = null) => run(async signal => {
    const [snapshot, rules] = await Promise.all([client.review(null, { signal }),
      // Phần quy tắc công ty lỗi riêng (kể cả máy chủ chưa có hàm) không được làm hỏng danh sách bài học.
      client.companyRules({ signal }).catch((error: unknown) => error instanceof HermesLearningError ? error : new HermesLearningError('backend_unavailable'))]);
    return { snapshot, rules };
  }, ({ snapshot, rules }, previous) => {
    const ruleSet = rules instanceof HermesLearningError ? null : rules, unknownType = previous.unknown?.type;
    return { ...previous, loaded: true, message: message ?? previous.message, pendingCount: snapshot.pendingCount,
      pending: snapshot.pending, pendingAfter: snapshot.nextPendingAfterSeq, history: snapshot.history, cursor: snapshot.nextHistoryCursor,
      audits: snapshot.audits,
      selected: previous.selected && snapshot.pending.some(item => item.id === previous.selected?.item.id) ? previous.selected : null,
      rules: ruleSet, rulesMessage: rules instanceof HermesLearningError && rules.code !== 'not_supported' ? readRulesMessage(rules) : null,
      stopping: previous.stopping && (unknownType === 'stop' || ruleSet?.activeRules.some(item => item.id === previous.stopping?.rule.id))
        ? previous.stopping : null,
      creating: previous.creating && (unknownType === 'create' || (ruleSet && snapshot.history.some(item => item.id === previous.creating?.item.id)))
        ? previous.creating : null };
  },
  (error, previous) => ({ ...previous, loaded: false, pending: [], pendingAfter: null, history: [], cursor: null, audits: [],
    pendingCount: 0, selected: null, rules: null, rulesMessage: null, stopping: null, creating: null, message: readMessage(error) }));
  const reloadIfIdle = () => { const current = life.current; if (current.alive && !current.controller) void load(); };
  // Tab chỉ được mount khi người dùng mở nó: đọc ngay khi hiện (một lần mỗi lần mount; tải lại bằng nút).
  const initialLoad = useRef(load); initialLoad.current = load;
  useEffect(() => { void initialLoad.current(); }, []);
  function morePending() {
    const after = state.pendingAfter; if (after === null) return;
    void run(signal => client.review(null, { signal, pendingAfterSeq: after }),
      (snapshot, previous) => ({ ...previous, pending: unique(previous.pending, snapshot.pending), pendingAfter: snapshot.nextPendingAfterSeq,
        pendingCount: snapshot.pendingCount, audits: snapshot.audits }),
      (error, previous) => ({ ...previous, message: readMessage(error) }));
  }
  function moreHistory() {
    const from = state.cursor; if (!from) return;
    void run(signal => client.review(from, { signal }),
      (snapshot, previous) => ({ ...previous, history: unique(previous.history, snapshot.history), cursor: snapshot.nextHistoryCursor }),
      (error, previous) => ({ ...previous, message: readMessage(error) }));
  }
  function choose(item: HermesLearningProposal, decision: Decision) {
    if (state.busy || state.unknown) return;
    setNote('');
    setState(previous => ({ ...previous, selected: { item, decision }, message: null, stopping: null, creating: null }));
  }
  function submit(input: HermesLearningDecideInput, seq: number, rule: boolean) {
    void run(signal => client.decide(input, { signal }),
      (result, previous) => ({ ...previous, unknown: null, selected: null, message: decidedMessage(result.decision, seq, rule, result.replayed) }),
      (error, previous) => {
        const unknown = error instanceof HermesLearningError && error.outcomeUnknown;
        return { ...previous, unknown: unknown ? { type: 'decide', input, seq, rule } : null, selected: unknown ? previous.selected : null,
          message: writeMessage(error) };
      })
      .then(reloadIfIdle);
  }
  function confirm() {
    const selected = state.selected, value = note.trim();
    if (!selected || codePoints(value) > 500 || state.busy || state.unknown) return;
    submit({ requestId: crypto.randomUUID(), proposalIds: [selected.item.id], decision: selected.decision, note: value || null }, selected.item.seq,
      isCompanyRuleKind(selected.item.kind));
  }
  function openStop(rule: HermesCompanyRule) {
    if (state.busy || state.unknown) return;
    setStopNote('');
    setState(previous => ({ ...previous, stopping: { rule, requestId: crypto.randomUUID(), error: null }, creating: null, selected: null, rulesNotice: null }));
  }
  function sendStop(input: HermesCompanyRuleStopInput, number: number) {
    let failure: unknown = null;
    void run(async signal => { try { return await client.stopCompanyRule(input, { signal }); } catch (error) { failure = error; throw error; } },
      (result, previous) => ({ ...previous, unknown: null, stopping: null, message: previous.unknown ? null : previous.message,
        rulesNotice: `Đã ngừng áp dụng quy tắc ${number}: trợ lý của mọi người không nhận quy tắc này nữa.${result.replayed ? ' (Máy chủ đã ghi từ lần gửi trước.)' : ''}` }),
      (error, previous) => {
        if (error instanceof HermesLearningError && error.outcomeUnknown) {
          return { ...previous, unknown: { type: 'stop', input, number },
            message: `Chưa rõ máy chủ đã ngừng quy tắc ${number} chưa. Gửi lại với cùng mã hoặc tải lại danh sách để đối chiếu.` };
        }
        const close = !previous.stopping || (error instanceof HermesLearningError && STOP_CLOSING.has(error.code));
        return { ...previous, unknown: null, stopping: close || !previous.stopping ? null : { ...previous.stopping, error: stopMessage(error) },
          rulesNotice: close ? stopMessage(error) : previous.rulesNotice };
      })
      .then(() => { if (failure === null || reloadAfter(failure, STOP_CLOSING)) reloadIfIdle(); });
  }
  function confirmStop() {
    const box = state.stopping, value = stopNote.trim();
    if (!box || codePoints(value) > 500 || state.busy || state.unknown) return;
    sendStop({ ruleId: box.rule.id, requestId: box.requestId, note: value || null }, box.rule.number);
  }
  function openCreate(item: HermesLearningProposal) {
    if (state.busy || state.unknown) return;
    setRuleText('');
    setState(previous => ({ ...previous, creating: { item, requestId: crypto.randomUUID(), error: null }, stopping: null, selected: null, rulesNotice: null }));
  }
  function sendCreate(input: HermesCompanyRuleCreateInput, seq: number) {
    let failure: unknown = null;
    void run(async signal => { try { return await client.createCompanyRule(input, { signal }); } catch (error) { failure = error; throw error; } },
      (result, previous) => ({ ...previous, unknown: null, creating: null, message: previous.unknown ? null : previous.message,
        rulesNotice: `Đã tạo quy tắc ${result.rule.number} từ bài học #${seq}: áp dụng ngay cho trợ lý của mọi người trong công ty.${
          result.replayed ? ' (Máy chủ đã ghi từ lần gửi trước.)' : ''}` }),
      (error, previous) => {
        if (error instanceof HermesLearningError && error.outcomeUnknown) {
          return { ...previous, unknown: { type: 'create', input, seq },
            message: `Chưa rõ máy chủ đã tạo quy tắc từ bài học #${seq} chưa. Gửi lại với cùng mã hoặc tải lại danh sách để đối chiếu.` };
        }
        const close = !previous.creating || (error instanceof HermesLearningError && CREATE_CLOSING.has(error.code));
        return { ...previous, unknown: null, creating: close || !previous.creating ? null : { ...previous.creating, error: createMessage(error) },
          rulesNotice: close ? createMessage(error) : previous.rulesNotice };
      })
      .then(() => { if (failure === null || reloadAfter(failure, CREATE_CLOSING)) reloadIfIdle(); });
  }
  function confirmCreate() {
    const box = state.creating, value = ruleText.trim();
    if (!box || !value || codePoints(value) > COMPANY_RULE_MAX_CHARS || state.busy || state.unknown) return;
    sendCreate({ proposalId: box.item.id, text: value, requestId: box.requestId }, box.item.seq);
  }
  function resend() {
    const lost = state.unknown; if (!lost || state.busy) return;
    if (lost.type === 'decide') submit(lost.input, lost.seq, lost.rule);
    else if (lost.type === 'stop') sendStop(lost.input, lost.number);
    else sendCreate(lost.input, lost.seq);
  }
  const locked = state.busy || Boolean(state.unknown);
  const remaining = Math.max(0, state.pendingCount - state.pending.length);
  const rules = state.rules;
  const ruleProposals = state.pending.some(item => isCompanyRuleKind(item.kind));
  return <section aria-label="Bài học chờ duyệt" className="space-y-4 rounded-xl border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Bài học chờ duyệt{state.loaded ? ` (${state.pendingCount})` : ''}</h2>
      <Button variant="outline" disabled={state.busy} onClick={() => { setState(previous => ({ ...previous, message: null, rulesNotice: null })); void load(); }}>
        <RefreshCw className="h-4 w-4" />Tải lại</Button>
    </div>
    <p className="text-sm text-muted-foreground">Trợ lý tự học sau các cuộc trò chuyện. Sở thích, cách nói chuyện và việc ngoài CRM được áp dụng ngay
      và không vào danh sách này. Bài học về cách <strong>ghi dữ liệu CRM</strong> được đưa vào đây để chủ/quản trị viên xem lại.
      Lưu ý: bài học <strong>đã có hiệu lực</strong> từ lúc trợ lý tự ghi — trợ lý không chờ duyệt. <strong>Duyệt</strong> ghi nhận bài học đúng;
      {' '}<strong>Bỏ</strong> chỉ ghi nhận bài học sai — việc gỡ bài học khỏi trợ lý hiện do người vận hành làm tay.
      Mục <strong>Cảnh báo kiểm học</strong> là điều job kiểm thấy bất thường (tên công cụ đã nghỉ, skill đổi ngoài sổ, thao tác lạ):
      Duyệt nghĩa là đã xem và xử lý, Bỏ nghĩa là không cần xử lý.
      Số # cũng dùng cho tin nhắn Zalo tổng hợp buổi tối khi tính năng đó được bật.</p>
    {(rules || ruleProposals) && <p className="text-sm text-muted-foreground">Riêng <strong>đề xuất quy tắc công ty</strong> (Quy tắc hạng mục,
      Quy tắc chữ) do người dùng gửi khi trò chuyện với trợ lý thì ngược lại: chưa áp dụng cho ai cho tới khi được duyệt.</p>}
    {state.loaded && <AuditStatus audits={state.audits} />}
    {state.busy && <p role="status" className="text-sm">Đang làm việc với máy chủ…</p>}
    {state.message && <p role="status" className="rounded-lg bg-muted p-3 text-sm">{state.message}</p>}
    {state.unknown && <div className="flex flex-wrap gap-2">
      <Button disabled={state.busy} onClick={resend}>Gửi lại với cùng mã</Button>
      <Button variant="outline" disabled={state.busy} onClick={() => {
        setState(previous => ({ ...previous, unknown: null, selected: null, stopping: null, creating: null })); void load();
      }}>Bỏ qua và tải lại</Button>
    </div>}
    {ruleProposals && <div role="note" aria-label="Duyệt đề xuất quy tắc công ty"
      className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/40">
      <p><strong>Duyệt là áp dụng cho toàn công ty</strong> ngay: quy tắc hạng mục thêm cụm vào từ khoá của hạng mục đích (nội dung có cụm đó tự gợi ý
        hạng mục cho mọi người); quy tắc chữ vào danh sách Quy tắc công ty đang áp dụng.</p>
      <p><strong>Bỏ là không áp dụng cho ai, kể cả người đề xuất.</strong></p>
    </div>}
    {state.loaded && !state.pending.length && <p className="text-sm text-muted-foreground">Không có bài học nào đang chờ duyệt.</p>}
    {state.pending.map(item => {
      const rule = isCompanyRuleKind(item.kind);
      const editorBlocked = item.kind === 'category_rule' && rules?.canEditCategoryKeywords === false;
      const check = item.kind === 'category_rule' ? rules?.pendingChecks.find(entry => entry.proposalId === item.id) : undefined;
      return <article key={item.id} aria-label={`Đề xuất #${item.seq}`} className="space-y-2 rounded-lg border p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2"><Badge variant="secondary">#{item.seq}</Badge>
          <h3 className="font-medium break-words">{item.title}</h3></div>
        <p className="text-muted-foreground">{kinds[item.kind]} · {rule ? `người đề xuất: ${item.userName ?? 'không rõ tên'} · gửi`
          : `hồ sơ ${item.profile}${item.userName ? ` · ${item.userName}` : ''} · phát hiện`} {time(item.detectedAt)}</p>
        {item.kind === 'category_rule' && <p className="break-words font-medium">
          {categoryLine(text(item.source.phrase, 60), text(item.source.typeName, 60), item.source.direction)}</p>}
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/50 p-2 font-sans text-sm">{item.content}</pre>
        {sourceLine(item) && <p className="break-words text-xs text-muted-foreground">{sourceLine(item)}</p>}
        {item.kind === 'category_rule' && <RuleChecks check={check} editorBlocked={editorBlocked} />}
        {state.selected?.item.id === item.id ? <div aria-label="Xác nhận quyết định" className="space-y-2 rounded-lg border p-3">
          <h4 className="font-medium">{verbs[state.selected.decision]} đề xuất #{item.seq}</h4>
          {rule && state.selected.decision === 'approve' && <p className="text-xs">Duyệt là áp dụng cho toàn công ty ngay: {item.kind === 'category_rule'
            ? 'cụm được thêm vào từ khoá của hạng mục, nội dung có cụm này tự gợi ý hạng mục đó cho mọi người.'
            : 'quy tắc vào danh sách Quy tắc công ty đang áp dụng, trợ lý của mọi người nhận làm dữ liệu tham khảo.'}</p>}
          {rule && state.selected.decision === 'reject' && <p className="text-xs">Bỏ là không áp dụng cho ai, kể cả người đề xuất.</p>}
          {!rule && state.selected.decision === 'reject' && <p className="text-xs text-muted-foreground">Bỏ chỉ ghi lại quyết định; bài học vẫn còn ở trợ lý cho tới
            khi người vận hành gỡ tay.</p>}
          <Label htmlFor={`hermes-learning-note-${item.id}`}>Ghi chú (không bắt buộc)</Label>
          <Textarea id={`hermes-learning-note-${item.id}`} value={note} maxLength={500} disabled={locked}
            onChange={event => setNote(event.target.value)} placeholder="Ví dụ: đúng quy trình thu cọc / sai, phải dùng phiếu cọc giữ chỗ" />
          <div className="flex flex-wrap gap-2">
            <Button disabled={locked} variant={state.selected.decision === 'reject' ? 'destructive' : 'default'} onClick={confirm}>
              Xác nhận {verbs[state.selected.decision].toLowerCase()}</Button>
            <Button variant="outline" disabled={locked} onClick={() => setState(previous => ({ ...previous, selected: null }))}>Huỷ</Button>
          </div>
        </div> : <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={locked || editorBlocked} onClick={() => choose(item, 'approve')}>Duyệt</Button>
          <Button size="sm" variant="outline" disabled={locked} onClick={() => choose(item, 'reject')}>Bỏ</Button>
        </div>}
      </article>;
    })}
    {state.pendingAfter !== null && <Button variant="outline" size="sm" disabled={state.busy} onClick={morePending}>
      Xem thêm đề xuất{remaining ? ` (còn ${remaining})` : ''}</Button>}
    {rules ? <CompanyRules rules={rules} notice={state.rulesNotice} locked={locked} stopping={state.stopping} stopNote={stopNote}
      onStopNote={setStopNote} onOpenStop={openStop} onConfirmStop={confirmStop}
      onCancelStop={() => setState(previous => ({ ...previous, stopping: null }))} />
      : state.rulesMessage && <p role="status" className="text-sm text-muted-foreground">{state.rulesMessage}</p>}
    {state.history.length > 0 && <div aria-label="Lịch sử duyệt" className="space-y-2 text-sm">
      <h3 className="font-medium">Lịch sử</h3>
      {state.history.map(item => {
        // Chỉ bài học kiểu cũ đã duyệt mới tạo được quy tắc công ty (duyệt kiểu cũ vẫn chỉ là ghi nhận).
        const legacyApproved = Boolean(rules) && item.status === 'approved' && !isCompanyRuleKind(item.kind);
        const existing = legacyApproved ? rules?.activeRules.find(entry => entry.proposalId === item.id) : undefined;
        return <details key={item.id} className="rounded-lg border p-2">
          <summary className="cursor-pointer break-words text-muted-foreground">
            #{item.seq} · {item.status === 'approved' ? 'Đã duyệt' : 'Đã bỏ'} · {item.decidedByName ?? 'người duyệt'} · {time(item.decidedAt)}
            {item.via === 'hermes_connector' ? ' · qua Zalo' : ''} — {item.title}
            {item.note ? ` — ghi chú: ${item.note}` : ''}</summary>
          <div className="mt-2 space-y-2">
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/50 p-2 font-sans text-sm">{item.content}</pre>
            {sourceLine(item) && <p className="break-words text-xs text-muted-foreground">{sourceLine(item)}</p>}
            {legacyApproved && rules && (existing
              ? <p className="text-xs text-muted-foreground">Đã có quy tắc {existing.number} đang áp dụng từ bài học này (xem mục Quy tắc công ty).</p>
              : state.creating?.item.id === item.id
                ? <CreateRuleBox item={item} box={state.creating} value={ruleText} limits={rules.limits} locked={locked} onValue={setRuleText}
                  onConfirm={confirmCreate} onCancel={() => setState(previous => ({ ...previous, creating: null }))} />
                : <Button size="sm" variant="outline" disabled={locked} onClick={() => openCreate(item)}>Tạo quy tắc công ty từ bài học này</Button>)}
          </div>
        </details>;
      })}
      {state.cursor && <Button variant="outline" size="sm" disabled={state.busy} onClick={moreHistory}>Xem thêm lịch sử</Button>}
    </div>}
  </section>;
}
