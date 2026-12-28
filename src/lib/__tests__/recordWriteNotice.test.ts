// 28/12/2026, ảnh chụp trên trình duyệt thật: mạng rớt lúc thêm khách, máy chủ đã lưu, mà tiêu đề hộp báo vẫn là «Chưa tạo
// được khách hàng». Người dùng đọc tiêu đề trước nên hiểu là chưa lưu.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FinancialAlreadyRecordedError, FinancialWorkflowError, RepeatableWriteUnknownError } from '../financialWorkflowError';
import { friendlyError } from '../friendlyError';
import { recordWriteNotice } from '../recordWriteOutcome';

const notice = (error: unknown) => recordWriteNotice(error, 'tạo khách hàng', 'Chưa tạo được khách hàng');
const repeatable = () => new RepeatableWriteUnknownError('tạo khách hàng', new TypeError('Load failed'), [{ id: 'ma-1', label: 'Mã' }]);

describe('tiêu đề hộp báo khi ghi hỏng', () => {
  it.each([
    ['lặp lại được', repeatable(), 'Chưa rõ đã tạo khách hàng hay chưa'],
    ['mất kết nối trên iPhone', { message: 'TypeError: Load failed', code: '', details: '', hint: '' }, 'Chưa xác nhận được kết quả tạo khách hàng'],
    ['mất kết nối trên Chrome', { message: 'TypeError: Failed to fetch', code: '', details: '', hint: '' }, 'Chưa xác nhận được kết quả tạo khách hàng'],
  ])('chưa rõ kết quả (%s): không khẳng định là chưa tạo được', (_case, error, title) => {
    expect(notice(error)[0]).toBe(title);
  });

  it('nội dung nói tiếp tiêu đề, không lặp lại tiêu đề', () => {
    expect(notice(repeatable())[1].description).toMatch(/^Chưa xác nhận được kết quả tạo khách hàng\. /);
    expect(notice({ message: 'TypeError: Load failed', code: '' })[1].description).toMatch(/^Chưa nhận được xác nhận từ máy chủ\. /);
  });

  it('giữ lời dặn và mã đối chiếu của thao tác lặp lại được', () => {
    expect(notice(repeatable())[1].description).toMatch(/Bấm lại để thử lần nữa.* Mã đối chiếu: ma-1\.$/);
  });

  it.each([
    ['máy chủ từ chối', new FinancialWorkflowError('Số điện thoại đã có.', 'failure', []), 'Số điện thoại đã có.'],
    ['ghi được một phần', new FinancialWorkflowError('Đã lưu 1/2 xe.', 'partial', []), 'Đã lưu 1/2 xe.'],
  ])('%s: giữ tiêu đề cũ và lý do', (_case, error, reason) => {
    expect(notice(error)).toEqual(['Chưa tạo được khách hàng', { description: reason }]);
  });

  // Ảnh chụp trên màn iPhone: sửa tên rồi bấm lại, nội dung nói khách đã được tạo mà tiêu đề vẫn là «Chưa tạo được khách hàng».
  it('lần gửi trước đã ghi: tiêu đề không nói ngược nội dung', () => {
    const description = 'Khách hàng An đã được tạo ở lần gửi trước với thông tin lúc đó (mã k1).';
    expect(notice(new FinancialAlreadyRecordedError(description, ['k1']))).toEqual(['Kiểm tra lần bấm trước', { description }]);
  });

  it('không hộp báo nào ghép tiêu đề khẳng định «Chưa …» với câu báo chung mà bỏ qua hàm này', () => {
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter(file => /\.tsx?$/.test(file) && !/__tests__|\.test\./.test(file));
    // «Chưa hoàn tất» và «Chưa xác nhận» đúng cả khi chưa rõ kết quả.
    const fixed = /toast\.error\((['"`])(?!Chưa (?:hoàn tất|xác nhận))(?:Chưa|Không)[^'"`]*\1,\s*\{\s*description:\s*recordWriteMessage\(/;
    expect(files.filter(file => fixed.test(readFileSync(join('src', file), 'utf8'))).map(file => file.replace(/\\/g, '/'))).toEqual([]);
  });
});

describe('friendlyError với kết quả chưa rõ do app tự gói', () => {
  it.each([
    ['hộp báo', 'Chưa xóa được tầng', 'Chưa rõ đã xóa tầng hay chưa'],
    ['câu ghép, tiêu đề có dấu chấm', 'Chưa xóa tầng.', 'Chưa rõ đã xóa tầng hay chưa.'],
  ])('%s: không lấy tiêu đề khẳng định của nơi gọi', (_case, fallback, title) => {
    const feedback = friendlyError(new RepeatableWriteUnknownError('xóa tầng'), fallback, { operation: 'xóa tầng' });
    expect(feedback).toMatchObject({ title, outcome: 'unknown', recovery: 'reconcile' });
    expect(feedback.description).toMatch(/^Chưa xác nhận được kết quả xóa tầng\. /);
  });

  it.each([
    ['nơi gọi không nêu thao tác', 'Chưa xóa được tầng', undefined, 'Chưa xác nhận được kết quả thao tác'],
    ['tiêu đề của nơi gọi vốn đã đúng', 'Chưa xác nhận được phiếu trả lại khách', undefined, 'Chưa xác nhận được phiếu trả lại khách'],
    ['tiêu đề «chưa hoàn tất»', 'Chưa hoàn tất tạo dịch vụ', 'tạo dịch vụ', 'Chưa hoàn tất tạo dịch vụ'],
  ])('%s', (_case, fallback, operation, title) => {
    expect(friendlyError(new RepeatableWriteUnknownError('xóa tầng'), fallback, { operation }).title).toBe(title);
  });

  // Chín nơi ghép `${title} ${description}` đưa tiêu đề có dấu chấm; trước đây tiêu đề thay thế làm rơi dấu đó.
  it.each([
    ['không đủ quyền', { code: '42501', message: 'permission denied' }, 'Không đủ quyền.'],
    ['mất kết nối trên iPhone', { code: '', message: 'TypeError: Load failed' }, 'Chưa xác nhận được kết quả xóa tầng.'],
    ['hết phiên', { code: 'PGRST301', message: 'JWT expired' }, 'Phiên đăng nhập đã hết hạn.'],
    ['không rõ lý do', { code: '', message: 'x' }, 'Chưa xóa tầng.'],
  ])('tiêu đề có dấu chấm thì tiêu đề thay thế cũng có, để ghép câu không dính (%s)', (_case, error, title) => {
    expect(friendlyError(error, 'Chưa xóa tầng.', { operation: 'xóa tầng' }).title).toBe(title);
    expect(friendlyError(error, 'Chưa xóa tầng', { operation: 'xóa tầng' }).title).toBe(title.slice(0, -1));
  });

  it.each([
    ['hộp báo', 'Chưa lập được phiếu thu', 'Kiểm tra lần bấm trước'],
    ['câu ghép, tiêu đề có dấu chấm', 'Chưa lập phiếu thu.', 'Kiểm tra lần bấm trước.'],
  ])('lần gửi trước đã ghi (%s): không khẳng định là chưa làm được', (_case, fallback, title) => {
    const description = 'Phiếu đã được lập ở lần gửi trước.';
    expect(friendlyError(new FinancialAlreadyRecordedError(description), fallback, { operation: 'lập phiếu thu' })).toMatchObject({ title, description, outcome: 'failure' });
  });

  it.each(['failure', 'partial'] as const)('kết quả đã rõ (%s): giữ tiêu đề của nơi gọi', outcome => {
    expect(friendlyError(new FinancialWorkflowError('Tầng còn phòng.', outcome, []), 'Chưa xóa được tầng', { operation: 'xóa tầng' }).title).toBe('Chưa xóa được tầng');
  });
});
