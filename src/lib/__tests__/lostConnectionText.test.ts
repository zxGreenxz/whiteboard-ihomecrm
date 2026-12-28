// 28/12/2026: iPhone rớt mạng lúc lưu bị báo như máy chủ từ chối. Mỗi nơi phân loại lỗi tự viết danh sách câu «mất
// mạng» của trình duyệt, và năm trong bảy nơi quên câu của Safari. Bảng dưới bắt mọi nơi trả lời giống nhau cho mọi
// trình duyệt; phép quét cuối tệp bắt nơi viết danh sách mới phải dùng hàm chung.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { thongDiepLoiDoc } from '@/app/providers/QueryProvider';
import { mapCompanyWalletError } from '../companyWallet/service';
import { rpcFailure } from '../door-access/errors';
import { classifyFinanceQueryError } from '../financeQueryState';
import { FinancialWorkflowError, RepeatableWriteUnknownError } from '../financialWorkflowError';
import { friendlyError } from '../friendlyError';
import { contractExitErrorMessage } from '../contractExitCases';
import { exitEarlyTermsErrorMessage } from '../contractExitEarlyTerms';
import { exitSettlementDraftErrorMessage } from '../contractExitSettlementDrafts';
import { isLostConnectionText } from '../lostConnectionText';
import { hasUnconfirmedResponse } from '../operationOutcome';
import { mapFinanceError } from '../personalFinance/service';
import { publicFailure } from '../publicFeedback';
import { recordWriteBlocked, repeatableWrite } from '../recordWriteOutcome';
import { isZaloActionUnconfirmed } from '../zaloActionFeedback';

/** Lỗi supabase-js trả về khi mất phản hồi: đối tượng thường, không mã, tên lỗi gốc nằm đầu câu. */
const supabaseLost = (text: string) => ({ message: `TypeError: ${text}`, details: '', hint: '', code: '' });

describe.each([
  ['Chrome, Edge', 'Failed to fetch'],
  ['Firefox', 'NetworkError when attempting to fetch resource.'],
  ['Safari và mọi trình duyệt trên iPhone', 'Load failed'],
])('mất kết nối trên %s', (_browser, text) => {
  // storage-js và auth-js giữ nguyên câu của trình duyệt nhưng bỏ tên lỗi.
  const nameless = new Error(text);

  it('nhận ra câu báo dù có hay không có tên lỗi đứng trước', () => {
    expect(isLostConnectionText(text)).toBe(true);
    expect(isLostConnectionText(`TypeError: ${text}`)).toBe(true);
  });

  it('lệnh ghi thành «chưa rõ kết quả», không thành «bị từ chối»', async () => {
    const lost = supabaseLost(text);
    for (const error of [lost, new TypeError(text), nameless, { cause: lost }, { error: lost }]) {
      expect(hasUnconfirmedResponse(error)).toBe(true);
    }
    expect(recordWriteBlocked(lost)).toBe(true);
    expect(isZaloActionUnconfirmed(lost)).toBe(true);
    await expect(repeatableWrite('lưu xe', async () => { throw lost; })).rejects.toBeInstanceOf(RepeatableWriteUnknownError);
    expect(friendlyError(lost, 'Chưa lưu được khách hàng', { operation: 'lưu khách hàng' })).toMatchObject({
      title: 'Chưa xác nhận được kết quả lưu khách hàng', outcome: 'unknown', recovery: 'reconcile',
    });
    expect(rpcFailure(lost, { operation: 'gắn vân tay', mutation: true }).outcomeUnknown).toBe(true);
    // Chỉ đọc danh sách khoá: nói mất kết nối và cho thử lại, không thành lỗi lạ của máy chủ.
    expect(rpcFailure(lost, { operation: 'tải danh sách khoá', mutation: false })).toMatchObject({ kind: 'unavailable', outcomeUnknown: false, message: expect.stringMatching(/^Mất kết nối/) });
  });

  // 28/12/2026: cho mọi hàm đổi lỗi nhận cùng lỗi này thì chỉ ba hàm của hồ sơ thanh lý đưa nguyên «TypeError: …» ra màn hình.
  it('hồ sơ thanh lý nói rõ là chưa biết đã lưu chưa, không hiện nguyên câu của máy', () => {
    const lost = supabaseLost(text);
    for (const message of [contractExitErrorMessage(lost), exitEarlyTermsErrorMessage(lost), exitSettlementDraftErrorMessage(lost)]) {
      expect(message).toMatch(/^Chưa (?:xác nhận được|rõ) .*mất kết nối/);
      expect(message).not.toContain(text);
      expect(message).not.toContain('TypeError');
    }
    // Mạng trở lại là hồ sơ đổi phiên bản, nên không hứa «bấm lại không ghi trùng»: dặn xem hồ sơ đã lưu chưa rồi mới làm tiếp.
    for (const message of [contractExitErrorMessage(lost), exitEarlyTermsErrorMessage(lost)]) {
      expect(message).toMatch(/Kiểm tra lại hồ sơ xem đã lưu chưa rồi mới làm tiếp\.$/);
      expect(message).not.toMatch(/bấm lại|không ghi trùng/);
    }
  });

  it('báo cáo giữ số đang có thay vì che đi', () => {
    expect(classifyFinanceQueryError(supabaseLost(text))).toBe('transient');
    expect(classifyFinanceQueryError(nameless)).toBe('transient');
  });

  it('câu báo nói đúng là mất kết nối', () => {
    expect(thongDiepLoiDoc(supabaseLost(text))).toMatch(/Mất kết nối/);
    expect(publicFailure(new TypeError(text), 'tải hoá đơn')).toMatch(/Không kết nối được máy chủ/);
    expect(mapFinanceError(supabaseLost(text))).toMatchObject({ kind: 'network', message: expect.stringMatching(/Không thể kết nối/) });
    expect(mapCompanyWalletError(supabaseLost(text), true)).toMatchObject({ kind: 'network', outcomeUnknown: true });
  });
});

it('lệnh ghi: câu mạng lạ vẫn là chưa rõ, vì tên TypeError do supabase-js giữ ở đầu câu', () => {
  for (const text of ['cancelled', 'Could not connect to the server.', 'Không thể kết nối đến máy chủ.']) {
    expect(hasUnconfirmedResponse(supabaseLost(text))).toBe(true);
  }
});

describe('không đoán nhầm lỗi khác thành mất kết nối', () => {
  it.each(['Upload failed', 'Download failed (404)', 'R2 upload failed (500): x', 'Preload failed'])('%s', message => {
    expect(isLostConnectionText(message)).toBe(false);
    expect(hasUnconfirmedResponse({ code: 'P0001', message })).toBe(false);
    expect(classifyFinanceQueryError(new Error(message))).toBe('blocking');
  });
  it('xung đột có mã PT409 và lời từ chối nghiệp vụ vẫn là từ chối, dù câu có gì', () => {
    expect(hasUnconfirmedResponse({ code: 'PT409', message: 'TypeError: Load failed' })).toBe(false);
    expect(hasUnconfirmedResponse(new FinancialWorkflowError('Load failed', 'failure', []))).toBe(false);
  });
  it.each(['P0001', '55000', '23505'])('lời từ chối có mã %s nhắc lại tên sổ «Load failed» vẫn là từ chối', code => {
    expect(hasUnconfirmedResponse({ code, message: 'Sổ quỹ «Load failed» đã ngưng, không nhận khoản mới.' })).toBe(false);
  });
  it('không có câu thì không kết luận', () => {
    for (const message of [undefined, null, 0, {}, '']) expect(isLostConnectionText(message)).toBe(false);
  });
});

it('nơi nào tự dò câu mất mạng cũng phải dùng hàm chung, để không quên trình duyệt nào', () => {
  const root = join(process.cwd(), 'src');
  // Biểu thức dò chữ: «…|fetch», «fetch|…», «/Failed to fetch/», và so chuỗi `.includes('Failed to fetch')`. Không tính lời gọi
  // `|| fetch(…)`.
  const wordList = /\|\s*(?:failed to )?fetch\b(?!\s*\()|\bfetch\s*\||\/(?:failed to )?fetch\/|(?:includes|startsWith|===?)\s*\(?\s*['"`](?:TypeError: )?(?:failed to fetch|load failed|networkerror)/i;
  for (const own of ["message.includes('Failed to fetch')", 'text === "Load failed"', '/network|fetch/i']) expect(wordList.test(own)).toBe(true);
  const missing: string[] = [];
  const seen: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { if (entry.name !== '__tests__') walk(path); continue; }
      if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
      const code = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      if (!wordList.test(code)) continue;
      const name = relative(root, path).replace(/\\/g, '/');
      seen.push(name);
      if (name !== 'lib/lostConnectionText.ts' && !code.includes('isLostConnectionText(')) missing.push(name);
    }
  };
  walk(root);
  expect(missing).toEqual([]);
  // Phép quét phải thật sự thấy các nơi đang có, nếu không nó xanh rỗng.
  expect(seen).toEqual(expect.arrayContaining(['lib/lostConnectionText.ts', 'lib/financialWorkflowError.ts', 'lib/personalFinance/service.ts', 'lib/companyWallet/service.ts']));
});
