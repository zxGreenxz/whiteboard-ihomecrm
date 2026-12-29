// @vitest-environment jsdom
// Đợt 4: nhập khách Excel không còn dấu chung cho cả lượt. Mỗi dòng mang một mã khách riêng; dòng chưa rõ kết quả
// được gửi lại đúng mã đó. Mọi dòng đều có kết quả báo theo dòng, không dòng nào khoá lượt nhập sau.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRecordServer, pendingKeys, seedLegacyPending, type FakeRecordServer } from '@/hooks/__tests__/fakeRecordServer';

const io = vi.hoisted(() => ({ server: undefined as unknown as FakeRecordServer }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => io.server.from(table) } }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'actor' }) }));

import { importCustomerBatch } from '../customerImportOutcome';
import { FinancialWorkflowError } from '../financialWorkflow';
import { settleLegacyPending } from '../legacyPendingExit';

type Row = { full_name: string; phone: string; client_id?: string; id_image_urls?: string[] };
type Report = { successRows: { id: string }[]; partialRows: unknown[]; unknownRows: { name: string; reason: string }[]; failRows: { name: string; reason: string }[]; skippedRows?: { name: string; id: string }[]; retryRows?: Row[] };

const rowsAB = (): Row[] => [{ full_name: 'Khách A', phone: '0900000021', client_id: 'id-a' }, { full_name: 'Khách B', phone: '0900000022', client_id: 'id-b' }];
const unknown = () => new FinancialWorkflowError('Chưa xác nhận được kết quả tạo khách hàng.', 'unknown', []);

async function runImport(rows: Row[], create: (row: Row) => Promise<unknown>) {
  const reports: Report[] = [];
  let thrown: unknown;
  try {
    await importCustomerBatch(rows as never, { create: create as never, uploadImages: vi.fn().mockResolvedValue({}) }, report => reports.push(report as Report));
  } catch (error) { thrown = error; }
  return { report: reports.at(-1), thrown };
}

beforeEach(() => {
  io.server = fakeRecordServer();
  localStorage.clear();
  localStorage.setItem('ihomecrm.selectedOrganizationId', 'org-a');
});

describe('nhập khách Excel', () => {
  it('dòng chưa rõ kết quả: không giữ dấu; nhập lại các dòng chưa xong dùng đúng mã của từng dòng', async () => {
    const create = vi.fn()
      .mockRejectedValueOnce(unknown())
      .mockImplementation(async (row: Row) => ({ id: row.client_id }));
    const rows = rowsAB();
    const first = await runImport(rows, create);
    expect(first.report?.unknownRows.map(row => row.name)).toEqual(['Khách A', 'Khách B']);
    expect(pendingKeys()).toEqual([]);
    expect(first.report?.retryRows?.map(row => row.client_id)).toEqual(['id-a', 'id-b']);
    const second = await runImport(first.report?.retryRows ?? rows, create);
    expect(second.thrown).toBeUndefined();
    expect(second.report?.successRows.map(row => row.id)).toEqual(['id-a', 'id-b']);
    expect(create.mock.calls.map(([row]) => (row as Row).client_id)).toEqual(['id-a', 'id-a', 'id-b']);
    expect(pendingKeys()).toEqual([]);
  });

  // Codex soát lượt 3 (29/12/2026): bỏ qua dấu cũ là nhập trùng đúng các khách của lượt kẹt.
  it('còn dấu cũ mà không nạp được phần đối chiếu: nói rõ, chưa nhập dòng nào, dấu để nguyên', async () => {
    const key = seedLegacyPending({ namespace: 'customer-import', userId: 'actor', organizationId: 'org-a', businessKey: 'batch' }, new Date(Date.now() - 30 * 60_000), ['c-old']);
    const create = vi.fn(async (row: Row) => ({ id: row.client_id }));
    vi.doMock('../legacyPendingExit', () => { throw new TypeError('Importing a module script failed.'); });
    try {
      const { thrown } = await runImport(rowsAB(), create);
      expect(thrown).toMatchObject({ outcome: 'failure', message: expect.stringMatching(/Chưa gửi gì\. .*tải lại trang/) });
    } finally { vi.doUnmock('../legacyPendingExit'); }
    expect(create).not.toHaveBeenCalled();
    expect(localStorage.getItem(key)).not.toBeNull();
  });

  // Codex soát lượt 4 (29/12/2026): phần đối chiếu nạp được nhưng bước đọc khách mất mạng thì cũng chưa biết lượt kẹt đã tạo những ai.
  it('còn dấu cũ mà mất mạng lúc đọc khách để đối chiếu: nói rõ, chưa nhập dòng nào, dấu để nguyên', async () => {
    const key = seedLegacyPending({ namespace: 'customer-import', userId: 'actor', organizationId: 'org-a', businessKey: 'batch' }, new Date(Date.now() - 30 * 60_000), ['c-old']);
    io.server.failNext('customers', 'read', 'drop-before');
    const create = vi.fn(async (row: Row) => ({ id: row.client_id }));
    const { thrown } = await runImport(rowsAB(), create);
    expect(thrown).toMatchObject({ outcome: 'failure', message: expect.stringMatching(/mất kết nối hoặc máy chủ chưa trả lời lúc đối chiếu\. Chưa gửi gì/) });
    expect(create).not.toHaveBeenCalled();
    expect(localStorage.getItem(key)).not.toBeNull();
  });

  it('nơi dấu cũ không quyết định gì (không khai required) mà mất mạng lúc đối chiếu: làm tiếp như không có dấu, dấu để nguyên', async () => {
    const site = { namespace: 'residence-ct01', businessKey: 'create' };
    const key = seedLegacyPending({ ...site, userId: 'actor', organizationId: 'org-a' }, new Date(Date.now() - 30 * 60_000), ['c-old']);
    const offline = async () => { throw new TypeError('Load failed'); };
    await expect(settleLegacyPending(site, offline)).resolves.toBeNull();
    await expect(settleLegacyPending(site, offline, { required: true })).rejects.toMatchObject({ outcome: 'failure' });
    expect(localStorage.getItem(key)).not.toBeNull();
  });

  // Codex soát lượt 5 (29/12/2026): cổng trung gian trả 502 thì lỗi chỉ có câu báo, không có mã, nên không nhận ra bằng câu mất mạng.
  it.each([
    ['cổng trung gian trả 502', 'dừng', { message: 'Bad Gateway' }],
    ['câu trả lời không đọc được', 'dừng', new Error('Chưa đọc được khách quanh giờ kẹt.')],
    ['máy chủ từ chối rõ câu tra', 'làm tiếp', { code: '42501', message: 'permission denied for table customers' }],
  ])('còn dấu cũ có thể trùng khách mà %s: %s', async (_name, then, failure) => {
    const site = { namespace: 'customer-create', businessKey: 'create' };
    const key = seedLegacyPending({ ...site, userId: 'actor', organizationId: 'org-a' }, new Date(Date.now() - 30 * 60_000), ['c-old']);
    const check = settleLegacyPending(site, async () => { throw failure; }, { required: true });
    if (then === 'dừng') await expect(check).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining('Chưa gửi gì') });
    else await expect(check).resolves.toBeNull();
    expect(localStorage.getItem(key)).not.toBeNull();
  });

  it('không có dấu cũ, mất mạng lúc nạp phần đối chiếu: vẫn nhập đủ các dòng', async () => {
    vi.doMock('../legacyPendingExit', () => { throw new TypeError('Importing a module script failed.'); });
    try {
      const { report, thrown } = await runImport(rowsAB(), async row => ({ id: row.client_id }));
      expect(thrown).toBeUndefined();
      expect(report?.successRows.map(row => row.id)).toEqual(['id-a', 'id-b']);
    } finally { vi.doUnmock('../legacyPendingExit'); }
  });

  // Review lượt 2 (N2): dòng chưa rõ thật ra đã ghi ⇒ lần nhập lại máy chủ báo trùng mã, đọc lại thấy khách (replayed).
  // Lần trước chưa tới bước ảnh, nên lần này phải tải ảnh và tính thành công, không xếp vào «bỏ qua».
  it('nhập lại dòng chưa rõ mà khách đã có: vẫn tải ảnh CCCD và tính thành công', async () => {
    io.server.rows.customers = [{ id: 'id-a', full_name: 'Khách A' }];
    const create = vi.fn()
      .mockRejectedValueOnce(unknown())
      .mockImplementation(async (row: Row) => ({ id: row.client_id, replayed: row.client_id === 'id-a' }));
    const uploadImages = vi.fn().mockResolvedValue({ front: 'stored/a-front.jpg' });
    const rows: Row[] = [{ full_name: 'Khách A', phone: '0900000021', client_id: 'id-a', id_image_urls: ['https://example.com/a.jpg'] }];
    const reports: Report[] = [];
    await importCustomerBatch(rows as never, { create: create as never, uploadImages }, report => reports.push(report as Report));
    expect(uploadImages).not.toHaveBeenCalled();
    await importCustomerBatch((reports.at(-1)?.retryRows ?? rows) as never, { create: create as never, uploadImages }, report => reports.push(report as Report));
    expect(uploadImages).toHaveBeenCalledTimes(1);
    expect(reports.at(-1)?.successRows.map(row => row.id)).toEqual(['id-a']);
    expect(reports.at(-1)?.skippedRows ?? []).toEqual([]);
    expect(io.server.rows.customers[0].id_images).toEqual({ front: 'stored/a-front.jpg' });
  });

  it('dòng chưa rõ mang mã đang chờ khác mã của dòng (khách cũ đã xoá, tạo lại bằng mã mới): nhập lại dùng đúng mã đang chờ', async () => {
    const create = vi.fn()
      .mockRejectedValueOnce(new FinancialWorkflowError('Chưa xác nhận được kết quả tạo khách hàng.', 'unknown', [{ id: 'id-moi', label: 'Mã bản ghi đang chờ xác nhận' }]))
      .mockImplementation(async (row: Row) => ({ id: row.client_id }));
    const first = await runImport([{ full_name: 'Khách A', phone: '0900000021', client_id: 'id-cu' }], create);
    expect(first.report?.retryRows?.[0].client_id).toBe('id-moi');
    await runImport(first.report?.retryRows ?? [], create);
    expect(create.mock.calls[1][0]).toMatchObject({ client_id: 'id-moi' });
  });

  it('mọi dòng có kết quả rõ (kể cả ảnh chưa xong): không giữ dấu, lượt nhập sau không bị chặn', async () => {
    const create = vi.fn(async (row: Row) => ({ id: row.client_id }));
    const rows: Row[] = [{ full_name: 'Khách A', phone: '0900000021', client_id: 'id-a', id_image_urls: ['https://example.com/a.jpg'] }];
    const uploadImages = vi.fn().mockRejectedValue(new Error('ảnh lỗi'));
    const reports: Report[] = [];
    await importCustomerBatch(rows as never, { create: create as never, uploadImages }, report => reports.push(report as Report));
    expect(reports.at(-1)?.partialRows).toHaveLength(1);
    expect(pendingKeys()).toEqual([]);
    await importCustomerBatch([{ full_name: 'Khách C', phone: '0900000023', client_id: 'id-c' }] as never, { create: create as never, uploadImages }, report => reports.push(report as Report));
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('dòng bị máy chủ từ chối rõ: báo theo dòng, không dấu, các dòng sau vẫn gửi', async () => {
    const create = vi.fn()
      .mockRejectedValueOnce({ code: '23514', message: 'raw SQL' })
      .mockImplementation(async (row: Row) => ({ id: row.client_id }));
    const { report } = await runImport(rowsAB(), create);
    expect(report?.failRows.map(row => row.name)).toEqual(['Khách A']);
    expect(report?.successRows.map(row => row.id)).toEqual(['id-b']);
    expect(report?.retryRows ?? []).toEqual([]);
    expect(pendingKeys()).toEqual([]);
  });

  it('dấu khoá chung của lượt nhập bản trước: không chặn; dòng giống khách đã tạo ở lượt kẹt được bỏ qua kèm mã', async () => {
    const stuckAt = new Date(Date.now() - 30 * 60_000);
    io.server.rows.customers = [{ id: 'c-old', user_id: 'actor', organization_id: 'org-a', full_name: 'Khách A', phone: '0900000021', created_at: stuckAt.toISOString() }];
    const key = seedLegacyPending({ namespace: 'customer-import', userId: 'actor', organizationId: 'org-a', businessKey: 'batch' }, stuckAt, ['c-old']);
    const create = vi.fn(async (row: Row) => ({ id: row.client_id }));
    const { report, thrown } = await runImport(rowsAB(), create);
    expect(thrown).toBeUndefined();
    expect(create.mock.calls.map(([row]) => (row as Row).full_name)).toEqual(['Khách B']);
    expect(report?.skippedRows?.map(row => row.id)).toEqual(['c-old']);
    expect(localStorage.getItem(key)).toBeNull();
  });

  // Codex soát lượt 6 (29/12/2026): đọc cả danh sách một lần thì địa chỉ quá dài, và vì còn dấu nên mọi lượt nhập sau đều bị chặn.
  describe('dấu cũ của lượt nhập 1.500 khách', () => {
    const stuckAt = new Date(Date.now() - 30 * 60_000);
    let key = '';
    beforeEach(() => {
      io.server.longestList = 100;
      const ids = Array.from({ length: 1500 }, (_, index) => `c-${index}`);
      io.server.rows.customers = ids.map((id, index) => ({ id, user_id: 'actor', organization_id: 'org-a', created_at: stuckAt.toISOString(),
        full_name: index === 1499 ? 'Khách A' : `Khách cũ ${index}`, phone: index === 1499 ? '0900000021' : `08${String(index).padStart(8, '0')}` }));
      key = seedLegacyPending({ namespace: 'customer-import', userId: 'actor', organizationId: 'org-a', businessKey: 'batch' }, stuckAt, ids);
    });
    const create = vi.fn(async (row: Row) => ({ id: row.client_id }));
    beforeEach(() => { create.mockClear(); });

    it('đọc đủ theo từng nhóm: nhận ra cả khách cuối danh sách, dòng mới vẫn nhập, gỡ dấu', async () => {
      const { report, thrown } = await runImport(rowsAB(), create);
      expect(thrown).toBeUndefined();
      expect(create.mock.calls.map(([row]) => row.full_name)).toEqual(['Khách B']);
      expect(report?.skippedRows?.map(row => row.id)).toEqual(['c-1499']);
      expect(localStorage.getItem(key)).toBeNull();
    });
    it('một nhóm ở giữa đọc hỏng: chưa nhập dòng nào, dấu để nguyên', async () => {
      const from = io.server.from;
      let reads = 0;
      io.server.from = table => { reads += 1; if (reads === 5) io.server.failNext('customers', 'read', 'drop-before'); return from(table); };
      const { thrown } = await runImport(rowsAB(), create);
      expect(thrown).toMatchObject({ outcome: 'failure', message: expect.stringContaining('Chưa gửi gì') });
      expect(reads).toBe(5);
      expect(create).not.toHaveBeenCalled();
      expect(localStorage.getItem(key)).not.toBeNull();
    });
  });

  it('dòng mà khách mang mã của nó đã có (nhập lại cùng file): báo riêng «đã có từ lượt trước», không tính là tạo mới', async () => {
    const create = vi.fn(async (row: Row) => ({ id: row.client_id, replayed: row.client_id === 'id-a' }));
    const { report } = await runImport(rowsAB(), create);
    expect(report?.skippedRows?.map(row => row.id)).toEqual(['id-a']);
    expect(report?.successRows.map(row => row.id)).toEqual(['id-b']);
  });

  it('một dòng kẹt không chặn lượt nhập khác', async () => {
    const create = vi.fn()
      .mockRejectedValueOnce(unknown())
      .mockImplementation(async (row: Row) => ({ id: row.client_id }));
    await runImport([{ full_name: 'Khách A', phone: '0900000021', client_id: 'id-a' }], create);
    const other = await runImport([{ full_name: 'Khách D', phone: '0900000024', client_id: 'id-d' }], create);
    expect(other.report?.successRows.map(row => row.id)).toEqual(['id-d']);
  });
});
