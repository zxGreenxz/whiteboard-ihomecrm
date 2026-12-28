// Mã cần lúc bấm Lưu phải tải cùng màn hình. Nạp lúc bấm Lưu mà rớt mạng thì trang tự tải lại (`vite:preloadError`) và chữ đang gõ mất;
// chặn việc tải lại cũng không cứu được, vì trình duyệt không nạp lại một tệp đã hỏng trong cùng trang.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));

const SRC = fileURLToPath(new URL('../..', import.meta.url));
function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(file);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

afterEach(() => { vi.doUnmock('../legacyPendingExit'); vi.resetModules(); });

describe('mã cần lúc bấm Lưu', () => {
  it('không nơi nào nạp bằng import() lúc đang lưu', () => {
    const late = /import\(\s*['"][^'"]*\/(?:clientRecordCreate|recordWriteOutcome|beforeWrite|operationOutcome|financialWorkflowError)['"]\s*\)/;
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(500);
    expect(files.filter(file => late.test(readFileSync(file, 'utf8'))).map(file => path.relative(SRC, file))).toEqual([]);
  }, 30_000);

  it('phần đối chiếu dấu bản cũ: máy không còn dấu nào thì không nạp, nên rớt mạng lúc lưu không dính tới nó', async () => {
    vi.resetModules();
    const load = vi.fn(() => { throw new TypeError('Importing a module script failed.'); });
    vi.doMock('../legacyPendingExit', load);
    const fresh = await import('../clientRecordCreate');
    await expect(fresh.loadLegacyPendingExit('customer-create', 'create')).resolves.toBeNull();
    expect(load).not.toHaveBeenCalled();
  });
});
