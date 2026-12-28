import { isLostConnectionText } from './lostConnectionText';

export interface CompletedFinancialStep { id: string; label: string }
/** UI-owned descriptions only. Raw server diagnostics remain in cause. */
export class FinancialWorkflowError extends Error {
  override readonly name = 'FinancialWorkflowError';
  constructor(
    message: string,
    readonly outcome: 'partial' | 'unknown' | 'failure',
    readonly completed: readonly CompletedFinancialStep[],
    readonly cause?: unknown,
  ) { super(message); }
}

/**
 * Đối chiếu cho thấy lần gửi TRƯỚC đã ghi: dấu đã gỡ và lượt này không ghi gì thêm. Người dùng xem bản ghi
 * rồi tự quyết có làm thêm không. `outcome` là `failure` vì không còn gì chờ đối chiếu; mã bản ghi nằm trong
 * câu báo và `recordIds`, không nằm trong `completed`, để một luồng bọc ngoài không coi đó là ghi dở dang.
 */
export class FinancialAlreadyRecordedError extends FinancialWorkflowError {
  readonly alreadyRecorded = true;
  readonly recordIds: readonly string[];
  constructor(message: string, recordIds: readonly string[] = []) {
    const ids = [...new Set(recordIds.filter(id => typeof id === 'string' && id))];
    const missing = ids.filter(id => !message.includes(id));
    super(message + (missing.length ? ` Mã bản ghi: ${missing.join(', ')}.` : ''), 'failure', []);
    this.recordIds = ids;
  }
}

/**
 * Đợt 8 (luật 5): kết quả CHƯA RÕ của một thao tác ghi lặp lại được (đặt giá trị theo mã, xoá theo mã, xoá mềm). Không
 * giữ dấu «chờ đối chiếu» nào và form KHÔNG khoá: bấm lại ghi lại đúng nội dung đó cho cùng kết quả. `outcome` vẫn là
 * `unknown` (lần gửi có thể đã ghi), nên câu báo không nói «chưa ghi»; nơi khoá form theo kết quả chưa rõ phải bỏ qua lỗi này.
 */
export class RepeatableWriteUnknownError extends FinancialWorkflowError {
  readonly repeatable = true;
  /** `advice`: thay câu dặn mặc định khi thao tác cần nói rõ hơn (ví dụ thu hồi link: link có thể vẫn đang hoạt động). */
  constructor(operation: string, cause?: unknown, completed: readonly CompletedFinancialStep[] = [], advice = 'Bấm lại để thử lần nữa: thao tác này ghi lại đúng nội dung đó nên không tạo thêm bản ghi.') {
    super(`Chưa xác nhận được kết quả ${operation}. ${advice}`, 'unknown', completed, cause);
  }
}

export function workflowFeedbackDescription(error:FinancialWorkflowError):string{
 const ids=[...new Set(error.completed.map(step=>step.id).filter(id=>/^[\w-]{1,128}$/.test(id)&&!error.message.includes(id)))];
 return error.message+(ids.length?` Mã chứng từ cần đối chiếu: ${ids.join(', ')}.`:'');
}

/**
 * Mã lỗi cho biết máy chủ đã từ chối và lùi giao dịch. PGRST116 = lệnh ghi đòi đúng một dòng nhưng khớp 0
 * (hoặc nhiều) dòng: PostgREST huỷ giao dịch trước khi trả lỗi.
 */
const KNOWN_REJECTION_CODE=/^(22[0-9A-Z]{3}|23[0-9A-Z]{3}|28[0-9A-Z]{3}|40001|40P01|42501|42883|55000|55P03|P0001|P0002|PT409|PGRST116|PGRST202|PGRST301|PGRST302)$/;
export function isKnownRejectionCode(code:unknown):boolean{
  return KNOWN_REJECTION_CODE.test(String(code??''));
}
/** A lost/invalid write response does not prove the server rolled the write back. */
export function hasUnconfirmedResponse(error: unknown, seen = new Set<unknown>()): boolean {
  if (error instanceof FinancialWorkflowError) return error.outcome==='unknown'||error.outcome==='partial';
  if (!error || seen.has(error)) return false;
  seen.add(error);
  const record = typeof error === 'object' ? error as Record<string, unknown> : {message:error};
  const status = Number(record.status ?? record.statusCode);
  const message = String(record.message ?? '');
  // PT409 = RPC đã trả xung đột có cấu trúc (HTTP 409, giao dịch đã lùi). Câu lỗi của nó có thể nhúng số
  // (md5, số dư: "…5035…", "15030000") trùng "502/503/504" — đó không phải mã HTTP nên không dò câu.
  const xungDotCoCauTruc = String(record.code ?? '') === 'PT409';
  // Lời từ chối đã mang mã rõ (P0001, 23505…) cũng có thể nhúng số tiền hay mã chứa "502/503/504"
  // ("1.502.000 đ"). Chỉ dò ba số đó khi lỗi không có mã từ chối đã biết; lỗi 5xx thật đã bắt ở `status`.
  const tuChoiCoMa = isKnownRejectionCode(record.code);
  return (Number.isFinite(status) && status >= 500 && status <= 599)
    || error instanceof TypeError
    // supabase-js gói TypeError đó thành đối tượng thường, tên lỗi còn ở đầu câu: «TypeError: Load failed» (iPhone).
    || (!xungDotCoCauTruc && (/^TypeError:/.test(message)
      || /network|fetch|timeout|timed out|abort|econnreset|socket hang up/i.test(message)))
    // «Load failed» đứng giữa lời từ chối có mã là tên sổ hay tên phòng máy chủ nhắc lại, không phải lỗi của trình duyệt.
    || (!tuChoiCoMa && (isLostConnectionText(message) || /502|503|504/.test(message)))
    || ['57014','PGRST003','ETIMEDOUT'].includes(String(record.code ?? ''))
    || hasUnconfirmedResponse(record.cause, seen)
    || hasUnconfirmedResponse(record.error, seen);
}

// Bước CHUẨN BỊ của một lần lưu: đọc dữ liệu, lấy phiên đăng nhập, TRƯỚC lệnh ghi đầu tiên.
//
// Trình duyệt báo mất kết nối bằng cùng một câu dù hỏng ở lệnh đọc hay lệnh ghi. Lỗi đọc ném trần ra ngoài nên bị coi là
// «chưa rõ đã lưu hay chưa»: form khoá lại và dặn đi đối chiếu, trong khi chưa có gì được gửi đi. Nơi gọi biết chắc chưa
// gửi thì chạy bước đó qua đây: câu báo nói rõ chưa gửi, form không khoá, bấm lại là được.
//
// KHÔNG dùng cho lần đọc sau khi đã gửi một lệnh ghi: lúc đó kết quả thật sự chưa rõ.

/** Mất kết nối, hoặc máy chủ chưa trả lời, trước lệnh ghi đầu tiên: lượt này chắc chắn chưa gửi gì. */
export class NotSentError extends FinancialWorkflowError {
  readonly notSent = true;
  constructor(operation: string, cause?: unknown) {
    super(`Chưa gửi lệnh ${operation}: mất kết nối hoặc máy chủ chưa trả lời lúc đọc dữ liệu. Kiểm tra mạng rồi bấm lại.`, 'failure', [], cause);
  }
}

/** Cổng đứng trước máy chủ hỏng (HTTP 502, 520…): thư viện trả đối tượng chỉ có câu chữ. Lời từ chối của máy chủ thì luôn kèm mã. */
const withoutCode=(error:unknown)=>!!error&&typeof error==='object'&&!(error instanceof Error)&&!(error as {code?:unknown}).code;
/** Chạy một bước chuẩn bị. Lời từ chối rõ (mất quyền, hết phiên) và lỗi app đã gói sẵn đi nguyên. */
export async function beforeWrite<T>(operation: string, step: () => PromiseLike<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (error instanceof FinancialWorkflowError || !(hasUnconfirmedResponse(error) || withoutCode(error))) throw error;
    throw new NotSentError(operation, error);
  }
}

// Ghi bản ghi KHÔNG PHẢI TIỀN: biên nhận phải mang mã, khoá form khi chưa rõ, chạy lại lệnh ghi lặp lại được.

/** Only a positive ID receipt confirms a write; absence does not establish rollback. */
export function confirmedRecordId(value: unknown, operation: string, expectedId?: string): string {
  const id = value && typeof value === 'object' ? (value as Record<string, unknown>).id : undefined;
  if (typeof id !== 'string' || !id || (expectedId && id !== expectedId)) {
    throw new FinancialWorkflowError(`Chưa xác nhận được kết quả ${operation}. Giữ thông tin đang nhập và đối chiếu bản ghi trong danh sách trước khi thực hiện tiếp.`, 'unknown', expectedId ? [{id:expectedId,label:'Bản ghi cần đối chiếu'}] : []);
  }
  return id;
}
export function confirmedRecordBatch(value: unknown, expectedCount: number, operation: string): string[] {
  const rows = Array.isArray(value) ? value : [];
  const ids = rows.flatMap(row => row && typeof row === 'object' && typeof row.id === 'string' && row.id ? [row.id as string] : []);
  const uniqueIds = [...new Set(ids)];
  if (!Array.isArray(value) || rows.length !== expectedCount || ids.length !== expectedCount || uniqueIds.length !== expectedCount) {
    throw new FinancialWorkflowError(`Chưa xác nhận đủ các bản ghi khi ${operation}. Giữ các mã đã nhận, tải lại danh sách và đối chiếu trước khi gửi lại.`, uniqueIds.length ? 'partial' : 'unknown', uniqueIds.map(id=>({id,label:'Bản ghi đã nhận mã'})));
  }
  return uniqueIds;
}
/** Kết quả chưa rõ thì khoá form, TRỪ thao tác lặp lại được (đợt 8): lỗi đó báo rõ và cho bấm lại. */
export function recordWriteBlocked(error: unknown): boolean {
  if (error instanceof RepeatableWriteUnknownError) return false;
  return (error instanceof FinancialWorkflowError && error.outcome !== 'failure') || hasUnconfirmedResponse(error);
}

/**
 * Đợt 8 (luật 5): chạy một lệnh ghi LẶP LẠI ĐƯỢC (đặt giá trị theo mã, xoá theo mã, xoá mềm) mà KHÔNG giữ dấu «chờ đối
 * chiếu» nào. Lời từ chối rõ (mã từ chối đã biết, `failure`) đi nguyên; kết quả chưa rõ (mất mạng, 5xx, biên nhận sai mã)
 * thành `RepeatableWriteUnknownError`: form báo rõ, không khoá, lần bấm sau ghi lại đúng nội dung đó.
 * Chỉ dùng khi chạy lại `task` cho CÙNG kết quả; thao tác thêm mới hay cộng dồn không dùng hàm này.
 */
export async function repeatableWrite<T>(operation: string, task: () => Promise<T>): Promise<T> {
  try { return await task(); }
  catch (error) {
    if (error instanceof RepeatableWriteUnknownError) throw error;
    if (error instanceof FinancialWorkflowError ? error.outcome === 'failure' : !hasUnconfirmedResponse(error)) throw error;
    throw new RepeatableWriteUnknownError(operation, error, error instanceof FinancialWorkflowError ? error.completed : []);
  }
}

/**
 * Lệnh xoá theo mã khớp 0 dòng (đã xoá trước đó, hoặc RLS không cho xoá): đọc lại đúng bản ghi. Không còn thấy, hoặc đã
 * xoá mềm (`isDeleted`), nghĩa là đã xoá (ở lần gửi trước hoặc do người khác) ⇒ trả `'already-deleted'`. Còn nguyên nghĩa
 * là máy chủ không xoá dòng nào ⇒ từ chối rõ (không có quyền). Đọc hỏng ⇒ chưa rõ, bấm lại được.
 */
export async function settleZeroRowDelete(
  operation: string,
  read: () => PromiseLike<{ data: unknown; error: unknown }>,
  isDeleted: (row: Record<string, unknown>) => boolean = row => typeof row.deleted_at === 'string' && row.deleted_at !== '',
): Promise<'already-deleted'> {
  let reply: { data: unknown; error: unknown };
  try { reply = await read(); } catch (error) { throw new RepeatableWriteUnknownError(operation, error); }
  if (reply.error) throw new RepeatableWriteUnknownError(operation, reply.error);
  const rows = Array.isArray(reply.data) ? reply.data : reply.data === null || reply.data === undefined ? [] : [reply.data];
  const live = rows.filter(row => !(row && typeof row === 'object' && isDeleted(row as Record<string, unknown>)));
  if (!live.length) return 'already-deleted';
  throw new FinancialWorkflowError(`Chưa ${operation}: bản ghi vẫn còn nhưng máy chủ không xoá dòng nào. Tài khoản có thể chưa có quyền xoá bản ghi này.`, 'failure', []);
}
