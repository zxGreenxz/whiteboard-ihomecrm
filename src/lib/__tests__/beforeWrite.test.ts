// Bước đọc trước lệnh ghi đầu tiên: mất mạng ở đó là chắc chắn chưa gửi gì, nên câu báo và việc khoá form phải khác lúc mất
// phản hồi của lệnh ghi.
import { describe, expect, it } from 'vitest';
import { beforeWrite, NotSentError } from '../beforeWrite';
import { collectionFailureMessage } from '../collectionFeedback';
import { FinancialWorkflowError } from '../financialWorkflowError';
import { friendlyError } from '../friendlyError';
import { invoiceFailureMessage } from '../invoiceFeedback';
import { hasUnconfirmedResponse } from '../operationOutcome';
import { recordWriteBlocked, recordWriteMessage } from '../recordWriteOutcome';
import { voucherFailureMessage } from '../voucherFeedback';

const failureOf = (task: Promise<unknown>) => task.then(() => { throw new Error('Lẽ ra phải báo lỗi'); }, (reason: unknown) => reason);

describe('beforeWrite', () => {
  it('đọc được thì trả đúng dữ liệu', async () => {
    await expect(beforeWrite('lưu thử', async () => ({ id: 'a' }))).resolves.toEqual({ id: 'a' });
  });

  it.each([
    ['iPhone, qua máy khách Supabase', { message: 'TypeError: Load failed', details: '', hint: '', code: '' }],
    ['Chrome, qua máy khách Supabase', { message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' }],
    ['Firefox', new TypeError('NetworkError when attempting to fetch resource.')],
    ['máy chủ trả 503', { message: 'Service Unavailable', status: 503 }],
    ['cổng trước máy chủ hỏng (502, 520), thư viện chỉ giữ câu chữ', { message: 'Bad Gateway' }],
  ])('%s: báo chưa gửi, giữ lỗi gốc và không khoá form', async (_name, lost) => {
    const error = await failureOf(beforeWrite('lưu thử', async () => { throw lost; }));
    expect(error).toBeInstanceOf(NotSentError);
    expect(error).toMatchObject({ outcome: 'failure', completed: [], cause: lost });
    expect((error as Error).message).toMatch(/^Chưa gửi lệnh lưu thử: mất kết nối .*Kiểm tra mạng rồi bấm lại\.$/);
    expect(hasUnconfirmedResponse(error)).toBe(false);
    expect(recordWriteBlocked(error)).toBe(false);
  });

  it.each([
    ['máy chủ từ chối', { message: 'permission denied', code: '42501' }],
    ['app tự báo', new Error('Phiên đăng nhập đã hết hạn.')],
  ])('lời từ chối rõ (%s) đi nguyên, không thành chuyện mạng', async (_name, denied) => {
    expect(await failureOf(beforeWrite('lưu thử', async () => { throw denied; }))).toBe(denied);
  });

  it('lỗi app đã gói sẵn đi nguyên, kể cả khi nó nói là chưa rõ', async () => {
    const wrapped = new FinancialWorkflowError('Chưa đọc được trạng thái.', 'unknown', [{ id: 'a', label: 'Bản ghi' }]);
    expect(await failureOf(beforeWrite('lưu thử', async () => { throw wrapped; }))).toBe(wrapped);
  });

  it('mọi nơi soạn câu báo đều hiện nguyên câu «chưa gửi», không đổi thành lời dặn đi đối chiếu', async () => {
    const error = await failureOf(beforeWrite('lưu thử', async () => { throw new TypeError('Load failed'); })) as Error;
    expect(friendlyError(error, 'Chưa lưu được', { operation: 'lưu thử' }).description).toBe(error.message);
    expect(friendlyError(error, 'Chưa lưu được', { operation: 'lưu thử', financial: true }).description).toBe(error.message);
    for (const message of [recordWriteMessage(error, 'lưu thử'), invoiceFailureMessage(error, 'lưu thử'), voucherFailureMessage(error, 'lưu thử'), collectionFailureMessage(error)]) {
      expect(message).toBe(error.message);
    }
  });
});
