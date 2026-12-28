// Bước CHUẨN BỊ của một lần lưu: đọc dữ liệu, lấy phiên đăng nhập, nạp phần mềm, TRƯỚC lệnh ghi đầu tiên.
//
// Trình duyệt báo mất kết nối bằng cùng một câu dù hỏng ở lệnh đọc hay lệnh ghi. Lỗi đọc ném trần ra ngoài nên bị coi là
// «chưa rõ đã lưu hay chưa»: form khoá lại và dặn đi đối chiếu, trong khi chưa có gì được gửi đi. Nơi gọi biết chắc chưa
// gửi thì chạy bước đó qua đây: câu báo nói rõ chưa gửi, form không khoá, bấm lại là được.
//
// KHÔNG dùng cho lần đọc sau khi đã gửi một lệnh ghi: lúc đó kết quả thật sự chưa rõ.
import { FinancialWorkflowError } from './financialWorkflowError';
import { hasUnconfirmedResponse } from './operationOutcome';

/** Mất kết nối, hoặc máy chủ chưa trả lời, trước lệnh ghi đầu tiên: lượt này chắc chắn chưa gửi gì. */
export class NotSentError extends FinancialWorkflowError {
  readonly notSent = true;
  constructor(operation: string, cause?: unknown) {
    super(`Chưa gửi lệnh ${operation}: mất kết nối hoặc máy chủ chưa trả lời lúc đọc dữ liệu. Kiểm tra mạng rồi bấm lại.`, 'failure', [], cause);
  }
}

/** Chạy một bước chuẩn bị. Lời từ chối rõ (mất quyền, hết phiên) và lỗi app đã gói sẵn đi nguyên. */
export async function beforeWrite<T>(operation: string, step: () => PromiseLike<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (error instanceof FinancialWorkflowError || !hasUnconfirmedResponse(error)) throw error;
    throw new NotSentError(operation, error);
  }
}

/**
 * Nạp phần «tạo một lần» (`clientRecordCreate`). Trình duyệt chưa có phần này mà đang mất mạng thì nạp hỏng, và vì nó đứng
 * trước lệnh tạo nên chắc chắn chưa có gì được tạo.
 */
export const loadRecordCreate = (operation: string) => beforeWrite(operation, () => import('./clientRecordCreate'));
