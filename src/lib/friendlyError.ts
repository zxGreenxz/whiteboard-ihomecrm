import {FinancialAlreadyRecordedError,FinancialWorkflowError,workflowFeedbackDescription} from './financialWorkflowError';
import { hasUnconfirmedResponse } from './operationOutcome';
import { periodBlockMessage } from './cashbookClosing';
/** User feedback retains technical cause for logs; UI only uses title/description. */
export type FeedbackOutcome = 'failure' | 'unknown' | 'partial' | 'success' | 'no-op' | 'pending';
export type FeedbackRecovery = 'correct-fields' | 'reload' | 'reconcile' | 'sign-in' | 'contact-admin' | 'retry';
export interface FriendlyError {
  title: string; description: string; operation?: string;
  fieldErrors?: Record<string, string>; outcome?: FeedbackOutcome;
  recovery?: FeedbackRecovery; code?: string; cause?: unknown;
}
export interface OperationErrorRule {
  code?: string; message: string | RegExp; description: string;
  fieldErrors?: Record<string, string>; recovery?: FeedbackRecovery;
}
export interface FeedbackOptions {
  operation?: string; financial?: boolean;
  /** Source-verified reasons for this operation, never a SQLSTATE-only field guess. */
  rules?: readonly OperationErrorRule[];
}
function details(error: unknown): Record<string, unknown> {
  if (!error || typeof error !== 'object') return { message: typeof error === 'string' ? error : '' };
  const record = error as Record<string, unknown>;
  if (record.error && typeof record.error === 'object') return details(record.error);
  if (!record.code && record.cause && typeof record.cause === 'object') {
    const inner = details(record.cause);
    if (inner.code) return inner;
  }
  return record;
}
/**
 * Danh mục chi chuẩn (03/10/2026): ie_compat_insert_v2 từ chối lập tay hạng mục CHI system_only
 * (hoa hồng, thưởng sale, cọc, thanh lý) bằng 42501 + HINT 'ie_system_only_manual_blocked'.
 * Không phải lỗi quyền — người dùng phải lập từ hợp đồng / phiếu cọc / thanh lý.
 */
export const SYSTEM_ONLY_MANUAL_BLOCKED_FEEDBACK = {
  title: 'Không lập tay được hạng mục này',
  description: 'Hoa hồng, thưởng sale và các khoản cọc/thanh lý chỉ tạo từ hợp đồng, phiếu cọc hoặc thanh lý.',
} as const;
export function isSystemOnlyManualBlocked(error: unknown): boolean {
  const record = details(error);
  if (String(record.code ?? '').trim() !== '42501') return false;
  const hint = String(record.hint ?? '');
  const raw = String(record.message ?? '');
  return hint.includes('ie_system_only_manual_blocked') || raw.includes('ie_system_only_manual_blocked')
    || /chỉ được tạo từ luồng nghiệp vụ/i.test(raw);
}
/**
 * Câu 25 (chủ chốt 21/10/2026): người lập không có quyền duyệt tự duyệt phiếu chi từ ngưỡng
 * tự duyệt trở lên ⇒ mọi writer duyệt từ chối 42501 + HINT 'ie_self_approve_over_threshold'
 * (nút Duyệt, Thanh toán phiếu phí nháp, Chốt lương, Copilot). Không phải "thiếu quyền" chung
 * chung — người khác có quyền duyệt vẫn duyệt được phiếu này.
 */
export const SELF_APPROVE_OVER_THRESHOLD_REASON = 'ie_self_approve_over_threshold';
export const SELF_APPROVE_OVER_THRESHOLD_FEEDBACK = {
  title: 'Cần người khác duyệt',
  description: 'Phiếu chi từ ngưỡng tự duyệt trở lên phải do người có quyền duyệt thu chi duyệt. Bạn là người lập phiếu nên không tự duyệt được — hãy nhờ người có quyền duyệt.',
} as const;
export function isSelfApproveOverThreshold(error: unknown): boolean {
  const record = details(error);
  return String(record.code ?? '').trim() === '42501'
    && String(record.hint ?? '').trim() === SELF_APPROVE_OVER_THRESHOLD_REASON;
}
/**
 * Loại việc hệ thống (migration 20261218092556): trigger trên job_types từ chối xoá bằng 42501 + HINT
 * 'job_types_system_undeletable'. Không phải thiếu quyền — chủ công ty cũng không xoá được, vì máy sinh việc dùng loại này.
 */
export const JOB_TYPE_SYSTEM_UNDELETABLE_REASON = 'job_types_system_undeletable';
export const JOB_TYPE_SYSTEM_UNDELETABLE_FEEDBACK = {
  title: 'Không xoá được loại việc hệ thống',
  description: 'Máy sinh việc dùng loại này. Đổi tên hoặc thời gian chuẩn thì được, nhưng không xoá.',
} as const;
export function isJobTypeSystemUndeletable(error: unknown): boolean {
  const record = details(error);
  return String(record.code ?? '').trim() === '42501'
    && String(record.hint ?? '').trim() === JOB_TYPE_SYSTEM_UNDELETABLE_REASON;
}
/**
 * Luật việc Hôm nay (migration 20261218120141 / 20261218120143: Xong theo ảnh, Dời việc, khoá hạn, khoá xoá): máy chủ từ chối
 * bằng HINT 'job_rule:<mã>' và câu tiếng Việt viết sẵn cho người dùng ở message. Trả mã (vd 'postpone_window') hoặc null.
 * Chỉ nhận đúng các mã lỗi mà các hàm đó dùng, để HINT lạ không làm lộ câu kỹ thuật.
 */
const JOB_RULE_CODES = ['P0001', '22023', '42501', 'PT409'] as const;
export function jobRuleReason(error: unknown): string | null {
  const record = details(error);
  const hint = String(record.hint ?? '').trim();
  const reason = /^job_rule:([a-z_]{1,40})$/.exec(hint)?.[1];
  if (!reason || !(JOB_RULE_CODES as readonly string[]).includes(String(record.code ?? '').trim())) return null;
  return String(record.message ?? '').trim() ? reason : null;
}
/**
 * Trigger thu tiền `app_private.pin_invoice_collection_manifest_v2` (migration 20261112120719) từ chối MỌI lần thu của
 * hoá đơn có cơ cấu tiền không đối soát được bằng 55000 + HINT 'INVOICE_COMPONENT_MISMATCH' — thường do ô Nợ cũ bị gõ tay
 * nên nợ cũ ≠ tổng nguồn nợ. Câu máy chủ khuyên «điều chỉnh hoá đơn» là đường cụt (adjust_invoice_v2 giữ nguyên nợ cũ rồi
 * cũng từ chối), nên mọi cửa thu nói cách gỡ làm được. Một hằng dùng chung cho mọi cửa.
 */
export const INVOICE_COMPONENT_MISMATCH_REASON = 'INVOICE_COMPONENT_MISMATCH';
export const INVOICE_COMPONENT_MISMATCH_MESSAGE = 'Hoá đơn này chưa thu được vì cơ cấu tiền không khớp sổ kế toán, thường do ô Nợ cũ bị nhập tay lúc lập hoá đơn. Cách gỡ: huỷ hoá đơn (khi chưa thu đồng nào) rồi lập lại; khoản thu thêm nhập ở cột Thu thêm (Mode Excel) hoặc mục Khoản thu thêm (hoá đơn lẻ). Hoá đơn đã thu một phần thì báo quản trị viên đối soát.';
export function isInvoiceComponentMismatch(error: unknown): boolean {
  const record = details(error);
  return String(record.hint ?? '').trim() === INVOICE_COMPONENT_MISMATCH_REASON
    || (String(record.code ?? '').trim() === '55000' && String(record.message ?? '').trim().startsWith('Phân bổ kế toán chưa khớp hóa đơn'));
}
const LEGACY_REASONS: Record<string, readonly string[]> = {
  '42501': ['Sổ quỹ cọc không thuộc tổ chức', 'Không có quyền tạo hợp đồng', 'Không có quyền ghi tiền cọc vào sổ đã chọn', 'Khách hàng không thuộc tổ chức',
    'Không có quyền tạo phiếu thu/chi cho toà này', 'Không có quyền tạo hạng mục thu/chi hạn chế',
    'Quyền tạo phiếu trên toà đã bị thu hồi', 'Quyền tạo hạng mục hạn chế đã bị thu hồi'],
  '55000': ['Phiếu cọc được chọn không hợp lệ hoặc đã được dùng', 'Số tiền cọc phải lớn hơn 0', 'Phòng đang có hợp đồng hiệu lực',
    'Hợp đồng đang hiệu lực. Hãy xử lý qua luồng trả phòng hoặc thanh lý.',
    'Hợp đồng có tiền cọc, chứng từ hoặc hồ sơ nghiệp vụ liên quan. Cần giữ hợp đồng để đối chiếu.'],
  'PT409': ['Hợp đồng đã thay đổi hoặc không còn hiển thị. Đóng và mở lại trước khi lưu.'],
};
/**
 * Chưa rõ kết quả mà lấy tiêu đề «Chưa xóa được …» của nơi gọi là khẳng định sai: máy chủ có thể đã ghi. Tiêu đề vốn không
 * khẳng định thì giữ.
 */
function unknownTitle(fallbackTitle: string, operation?: string): string {
  if (/^Chưa (?:xác nhận|xác minh|hoàn tất|rõ) /.test(fallbackTitle)) return fallbackTitle;
  return operation ? `Chưa rõ đã ${operation} hay chưa` : 'Chưa xác nhận được kết quả thao tác';
}
export function friendlyError(error: unknown, fallbackTitle = 'Chưa thực hiện được thao tác', options: FeedbackOptions = {}): FriendlyError {
  const record = details(error);
  const code = String(record.code ?? '').trim();
  const raw = String(record.message ?? '').trim();
  const status = Number(record.status ?? 0);
  const base: FriendlyError = {
    title: fallbackTitle,
    description: 'Chưa xác định được nguyên nhân. Giữ thông tin đang nhập và kiểm tra lại trạng thái trước khi tiếp tục; nếu vẫn gặp lỗi, liên hệ quản trị viên.',
    operation: options.operation, fieldErrors: {}, outcome: 'failure', recovery: 'reload', code: code || undefined, cause: error,
  };
  // Nơi ghép tiêu đề với nội dung thành một đoạn đưa tiêu đề có dấu chấm: tiêu đề thay thế giữ dấu đó, để không ra câu dính
  // «Không đủ quyền Bạn không có quyền …».
  const result = (change: Partial<FriendlyError>): FriendlyError => {
    const title = change.title ?? fallbackTitle;
    return { ...base, ...change, title: fallbackTitle.endsWith('.') && !title.endsWith('.') ? `${title}.` : title };
  };
  if(error instanceof FinancialWorkflowError){
    // «Đã ghi ở lần gửi trước» mà đứng dưới tiêu đề «Chưa tạo được …» thì hai câu nói ngược nhau.
    const title=error instanceof FinancialAlreadyRecordedError?'Kiểm tra lần bấm trước':error.outcome==='unknown'?unknownTitle(fallbackTitle,options.operation):fallbackTitle;
    return result({title,description:workflowFeedbackDescription(error),outcome:error.outcome,recovery:error.outcome==='failure'?'reload':'reconcile'});
  }
  if (code === '55000' && raw.includes('RENT_SUPPORT_WRITERS_DISABLED')) return result({ description: 'Chức năng lưu lịch hỗ trợ tiền thuê chưa được bật. Nội dung đang nhập vẫn được giữ; chưa ghi nhận thay đổi.' });
  if (isInvoiceComponentMismatch(error)) return result({ description: INVOICE_COMPONENT_MISMATCH_MESSAGE, recovery: 'correct-fields' });
  // Chỉ chuyển tiếp câu do trigger viết cho người dùng khi mã khoá đứng đầu.
  const period = /^\[(CASHBOOK_CLOSED|HANDOVER_LOCKED|PROFIT_LOCKED)\]/.test(raw) ? periodBlockMessage(raw) : null;
  if (period) return result({ description: period, recovery: 'correct-fields' });
  if (status === 401 || ['PGRST301','PGRST302','JWT_EXPIRED'].includes(code) || /jwt.*expired|not authenticated|unauthorized|refresh token.*(invalid|not found)/i.test(raw)) {
    return result({ title: 'Phiên đăng nhập đã hết hạn', description: 'Đăng nhập lại để tiếp tục.', recovery: 'sign-in' });
  }
  if (isSystemOnlyManualBlocked(error)) return result({ ...SYSTEM_ONLY_MANUAL_BLOCKED_FEEDBACK, recovery: 'correct-fields' });
  if (isSelfApproveOverThreshold(error)) return result({ ...SELF_APPROVE_OVER_THRESHOLD_FEEDBACK, recovery: 'contact-admin' });
  if (isJobTypeSystemUndeletable(error)) return result({ ...JOB_TYPE_SYSTEM_UNDELETABLE_FEEDBACK, recovery: 'reload' });
  if (jobRuleReason(error)) {
    return result({ description: raw, recovery: code === 'PT409' ? 'reload' : code === '42501' ? 'contact-admin' : 'correct-fields' });
  }
  if (options.operation) {
    const rule = options.rules?.find(item => (!item.code || item.code === code) &&
      (typeof item.message === 'string' ? item.message === raw : new RegExp(item.message.source, item.message.flags.replace('g', '')).test(raw)));
    if (rule) return result({ description: rule.description, fieldErrors: rule.fieldErrors ?? {}, recovery: rule.recovery ?? (rule.fieldErrors ? 'correct-fields' : 'reload') });
  }
  if (LEGACY_REASONS[code]?.includes(raw)) return result({ description: raw });
  if (code === '55000' && /is frozen|scope may only|authorized transition may only|canonical income expense/i.test(raw)) {
    return result({ title: 'Thao tác bị khoá bởi hệ thống kế toán', description: 'Một phiếu liên quan đang bị khóa. Kiểm tra trạng thái phiếu trước khi tiếp tục; nếu vẫn gặp lỗi, liên hệ quản trị viên.' });
  }
  if (hasUnconfirmedResponse(error)) {
    return result({
      title: options.operation ? `Chưa xác nhận được kết quả ${options.operation}` : 'Chưa xác nhận được kết quả thao tác',
      description: options.financial
        ? 'Kiểm tra giao dịch trong sổ quỹ và đối chiếu phiếu này trước khi tiếp tục. Không gửi thêm giao dịch khi kết quả chưa được xác nhận.'
        : 'Chưa nhận được xác nhận từ máy chủ. Giữ thông tin đang nhập và tải lại trạng thái để kiểm tra thao tác đã được thực hiện hay chưa.',
      outcome: 'unknown', recovery: 'reconcile',
    });
  }
  if (code === '42501' || status === 403 || /permission denied|row-level security|insufficient privilege/i.test(raw)) {
    return result({ title: 'Không đủ quyền',
      description: options.operation ? `Bạn không có quyền ${options.operation}. Vui lòng liên hệ quản trị viên.` : 'Tài khoản của bạn chưa được cấp quyền cho thao tác này. Vui lòng liên hệ quản trị viên.',
      recovery: 'contact-admin' });
  }
  if (code === '23505' || /duplicate key|already exists/i.test(raw)) return result({ title: 'Trùng dữ liệu', description: 'Thông tin này đã được sử dụng. Kiểm tra bản ghi hiện có trước khi lưu.' });
  if (code === '23503' || /foreign key/i.test(raw)) return result({ description: 'Một thông tin liên quan không còn sử dụng được hoặc vẫn đang được sử dụng ở nơi khác. Tải lại danh sách liên quan để kiểm tra.' });
  if (['42703','42P01','42883','42601','PGRST202','PGRST204','XX000'].includes(code) || /schema cache|does not exist/i.test(raw)) {
    return result({ description: 'Thao tác chưa hoàn tất do lỗi hệ thống. Giữ thông tin đang nhập và liên hệ quản trị viên nếu lỗi tiếp tục.', recovery: 'contact-admin' });
  }
  if (['40001','40P01','55P03'].includes(code)) return result({ description: 'Dữ liệu đang được xử lý hoặc vừa thay đổi. Tải lại trạng thái và đối chiếu thông tin đang nhập trước khi tiếp tục.' });
  if (code === 'PGRST116') return result({ description: 'Chưa tìm thấy dữ liệu trong phạm vi bạn được phép xem. Tải lại danh sách để kiểm tra.' });
  if (['23502','23514','22P02','22001','22003','22023'].includes(code)) return result({ description: 'Thông tin gửi lên chưa hợp lệ. Kiểm tra các trường trong biểu mẫu; nếu không thấy trường cần sửa, liên hệ quản trị viên.' });
  return base;
}

export function recordWriteMessage(error: unknown, operation: string, options: FeedbackOptions = {}): string {
  if (error instanceof FinancialWorkflowError) return error.message + (error.completed.length ? ` Mã đối chiếu: ${error.completed.map(row=>row.id).join(', ')}.` : '');
  const feedback = friendlyError(error, `Chưa ${operation}.`, {...options, operation});
  return `${feedback.title} ${feedback.description}`;
}
/**
 * Hộp báo của một lần ghi hỏng, truyền thẳng vào `toast.error(...recordWriteNotice(...))`. Chưa rõ kết quả thì tiêu đề không
 * được khẳng định «Chưa tạo được …»: máy chủ có thể đã ghi, và người dùng đọc tiêu đề trước câu giải thích. Lần gửi trước đã
 * ghi rồi thì cũng vậy.
 */
export function recordWriteNotice(error: unknown, operation: string, failedTitle: string, options: FeedbackOptions = {}): [string, { description: string }] {
  const feedback = friendlyError(error, failedTitle, {...options, operation});
  if (feedback.outcome !== 'unknown') {
    return [error instanceof FinancialAlreadyRecordedError ? feedback.title : failedTitle, { description: recordWriteMessage(error, operation, options) }];
  }
  // Lỗi app tự gói có câu riêng kèm mã đối chiếu; lỗi mạng thô thì tiêu đề đã nói đủ, nội dung không lặp lại.
  return [feedback.title, { description: error instanceof FinancialWorkflowError ? recordWriteMessage(error, operation) : feedback.description }];
}
