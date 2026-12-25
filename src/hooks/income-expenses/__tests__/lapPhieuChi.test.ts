// @vitest-environment jsdom
// Lập phiếu CHI, mọi lối (form, phiếu tổng, bảo trì nhiều toà, nhập Excel): lưu một lần, không hỏi trước vì vượt mức. Máy
// chủ chi luôn khi có ảnh và người lập giữ đúng sổ, thiếu một thứ thì phiếu ở Chưa chi. Câu báo đọc theo trạng thái THẬT.
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRecordServer, type FakeRecordServer } from '../../__tests__/fakeRecordServer';

const io = vi.hoisted(() => ({
  server: undefined as unknown as FakeRecordServer,
  lamMoi: vi.fn(),
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@tanstack/react-query', () => ({
  useMutation: (config: { mutationFn: unknown }) => ({ ...config, mutateAsync: config.mutationFn }),
  useQuery: (config: unknown) => config, useQueryClient: () => ({ invalidateQueries: io.lamMoi }),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => io.server.from(table), get rpc() { return io.server.rpc; } } }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'actor' }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-a' }) }));
vi.mock('../accountingClass', () => ({ loadIncomeExpenseAccountingClassResolver: async () => () => 'PNL' }));
vi.mock('sonner', () => ({ toast: io.toast }));

import { useCreateIncomeExpense } from '../mutations';
import { useCreateIncomeExpenseBatch, useImportIncomeExpenses } from '../batch';
import { useCreateMaintenanceBatch } from '../../useMaintenanceBatch';

type Row = Record<string, unknown>;
type Cua = { mutationFn: (vars: unknown) => Promise<Row>; onSuccess?: (result: unknown, vars: unknown) => void; onError?: (error: unknown, vars: unknown) => void };
/** Bấm một lần như react-query: ghi, rồi gọi phần báo kết quả của hook. */
const bam = async (hook: () => unknown, vars: unknown): Promise<Row> => {
  const cua = renderHook(hook).result.current as Cua;
  let ketQua: Row;
  try { ketQua = await cua.mutationFn(vars); }
  catch (error) { cua.onError?.(error, vars); throw error; }
  cua.onSuccess?.(ketQua, vars);
  return ketQua;
};
const ANH = ['https://anh.test/1.jpg'];
const hangMuc = { income_expense_type_id: 't1', quantity: 1, unit_price: 300_000, start_date: '2026-12-01', end_date: '2026-12-31' };
const phieuChi = { type: 'EXPENSE', name: 'Sửa nước', building_id: 'b1', account_id: 'so-giu', voucher_date: '2026-12-20', attachments: ANH, items: [hangMuc] };
const phieuTong = { type: 'EXPENSE', shared_name: 'Bảo trì thang máy', account_id: 'so-giu', voucher_date: '2026-12-20', attachments: ANH, items: [{ ...hangMuc, building_id: 'b1', room_id: null }, { ...hangMuc, building_id: 'b2', room_id: null }] };
/** Tồn quỹ làm mới theo điều kiện chứ không theo một khoá cố định. */
const daLamMoi = (khoa: string) => io.lamMoi.mock.calls.some(([o]: [{ queryKey?: string[]; predicate?: (q: { queryKey: string[] }) => boolean }]) => o.queryKey?.[0] === khoa || !!o.predicate?.({ queryKey: [khoa] }));
const daGui = (ten: string) => io.server.rpcCalls.filter(call => call.name === ten).map(call => call.args);
let canhBao: string[], tuChoi: { code: string; message: string } | null;

/** Luật máy chủ khi lập phiếu chi: đủ ảnh và đúng sổ đang giữ ⇒ vào sổ; không thì Chưa chi, sổ để trống. */
function luuPhieu(phieu: { id?: unknown; type: unknown; account_id: unknown; attachments: unknown }, tien: number): Row {
  const vaoSo = phieu.account_id === 'so-giu' && Array.isArray(phieu.attachments) && phieu.attachments.length > 0;
  const rows = io.server.rows.income_expenses;
  const row = {
    id: phieu.id ?? `v${rows.length + 1}`, code: `PC0${rows.length + 1}`, type: phieu.type, total_amount: tien, attachments: phieu.attachments, voucher_date: '2026-12-20',
    ...(vaoSo ? { approval_status: 'APPROVED', posting_status: 'POSTED', account_id: 'so-giu', account: { name: 'Quỹ A', is_virtual: false } }
      : { approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED', account_id: null, account: null }),
  };
  rows.push(row);
  return row;
}
const tongTien = (items: unknown) => (items as { quantity: number; unit_price: number }[]).reduce((sum, item) => sum + item.quantity * item.unit_price, 0);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  localStorage.clear();
  localStorage.setItem('ihomecrm.selectedOrganizationId', 'org-a');
  canhBao = []; tuChoi = null;
  io.server = fakeRecordServer();
  io.server.rows.income_expenses = [];
  io.server.rows.buildings = [{ id: 'b1', organization_id: 'org-a' }, { id: 'b2', organization_id: 'org-a' }];
  io.server.rows.income_expense_types = [{ id: 'ml', organization_id: 'org-a', type: 'expense', name: 'Vệ sinh máy lạnh' }];
  io.server.rpcHandlers = {
    create_income_expense_v1: args => (tuChoi ? { data: null, error: tuChoi }
      : { data: luuPhieu({ type: args.p_type, account_id: args.p_account_id, attachments: args.p_attachments }, tongTien(args.p_items)), error: null }),
    // Đường phụ chỉ trả mã phiếu và trạng thái duyệt.
    ie_compat_insert_keyed_v1: args => {
      if (tuChoi) return { data: null, error: tuChoi };
      const { id, approval_status } = luuPhieu(args.p_row as Parameters<typeof luuPhieu>[0], tongTien(args.p_items));
      return { data: { id, approval_status }, error: null };
    },
    thu_chi_thao_tac_v1: args => ({
      data: (args.p_ids as string[]).map(voucherId => ({ voucherId, state: 'DA_CHI', pay: { allowed: false }, undo: { allowed: true }, cancel: { allowed: true }, warnings: canhBao.map(text => ({ code: 'VUOT_MUC', text })) })),
      error: null,
    }),
  };
});

describe('một phiếu chi', () => {
  it('có ảnh và đúng sổ đang giữ: báo đã chi từ sổ nào, làm mới tồn quỹ', async () => {
    await bam(() => useCreateIncomeExpense('org-a'), phieuChi);
    await waitFor(() => expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã chi 300.000 đ từ sổ Quỹ A (phiếu PC01).'));
    expect(daLamMoi('accounts-with-balance')).toBe(true);
  });
  it('vượt mức: vẫn đã chi, không hỏi thêm bước nào, chỉ kèm cảnh báo', async () => {
    canhBao = ['Khoản chi từ mức 500.000đ trở lên.'];
    await bam(() => useCreateIncomeExpense('org-a'), phieuChi);
    await waitFor(() => expect(io.toast.warning).toHaveBeenCalledExactlyOnceWith('Đã chi 300.000 đ từ sổ Quỹ A (phiếu PC01).', { description: 'Cảnh báo: Khoản chi từ mức 500.000đ trở lên.' }));
    expect(io.server.rpcCalls.map(call => call.name)).toEqual(['create_income_expense_v1', 'thu_chi_thao_tac_v1']);
  });
  it('không chọn sổ: gửi sổ trống (null), lưu được, báo chưa chi', async () => {
    await bam(() => useCreateIncomeExpense('org-a'), { ...phieuChi, account_id: '' });
    expect(daGui('create_income_expense_v1')[0].p_account_id).toBeNull();
    await waitFor(() => expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã lưu phiếu PC01, chưa chi: chưa chọn sổ quỹ.'));
  });
  it('phiếu lặp đi đường phụ (biên nhận không có trạng thái vào sổ): vẫn báo đúng', async () => {
    await bam(() => useCreateIncomeExpense('org-a'), { ...phieuChi, account_id: '', attachments: [], repeat_cycle: 'MONTH', repeat_count: 3, idempotency_key: 'khoa-phieu-lap' });
    expect((daGui('ie_compat_insert_keyed_v1')[0].p_row as Row).account_id).toBeNull();
    await waitFor(() => expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã lưu phiếu PC01, chưa chi: chưa chọn sổ quỹ, thiếu ảnh chứng từ.'));
  });
  it('tháng đã chốt: hiện nguyên câu của máy chủ, không báo đã lưu', async () => {
    tuChoi = { code: '55000', message: 'Tháng 11/2026 của toà A đã chốt lợi nhuận, không lập phiếu chi cho tháng đó được. Nhờ chủ công ty mở khoá tháng.' };
    await expect(bam(() => useCreateIncomeExpense('org-a'), phieuChi)).rejects.toMatchObject({ outcome: 'failure', message: tuChoi.message });
    expect(io.toast.error).toHaveBeenCalledExactlyOnceWith(tuChoi.message);
    expect(io.toast.success).not.toHaveBeenCalled();
  });
});

describe('phiếu tổng chi', () => {
  it('đủ ảnh và đúng sổ: báo đúng một câu, đếm phiếu đã chi', async () => {
    await expect(bam(() => useCreateIncomeExpenseBatch(), phieuTong)).resolves.toMatchObject({ voucherCount: 2, ketQuaChi: { daChi: 2, chuaChi: 0 } });
    expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã lưu phiếu tổng: 2 phiếu đã chi, tổng 600.000 đ từ sổ Quỹ A.');
    expect(daLamMoi('accounts-with-balance')).toBe(true);
  });
  it('thiếu ảnh: các phiếu lẻ ở Chưa chi, nêu thiếu gì', async () => {
    await expect(bam(() => useCreateIncomeExpenseBatch(), { ...phieuTong, attachments: [] })).resolves.toMatchObject({ ketQuaChi: { daChi: 0, chuaChi: 2 } });
    expect(io.toast.warning).toHaveBeenCalledExactlyOnceWith('Đã lưu phiếu tổng: 2 phiếu chưa chi (thiếu ảnh chứng từ).');
  });
  it('không chọn sổ: mọi phiếu lẻ gửi sổ trống (null)', async () => {
    await bam(() => useCreateIncomeExpenseBatch(), { ...phieuTong, account_id: '' });
    expect(daGui('ie_compat_insert_keyed_v1').map(args => (args.p_row as Row).account_id)).toEqual([null, null]);
    expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã lưu phiếu tổng: 2 phiếu chưa chi (chưa chọn sổ quỹ).');
  });
  it('phiếu tổng thu giữ câu cũ', async () => {
    await expect(bam(() => useCreateIncomeExpenseBatch(), { ...phieuTong, type: 'INCOME' })).resolves.toMatchObject({ ketQuaChi: null });
    expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã tạo 2 phiếu trong một đợt. Xem trạng thái từng phiếu trong danh sách thu chi.');
  });
  it('phiếu bảo trì nhiều toà: để trống sổ và ảnh vẫn lưu; trả câu báo sẵn, hook không tự báo', async () => {
    const lines = [{ buildingId: 'b1', subtype: 'ml', amount: 200_000 }, { buildingId: 'b2', subtype: 'ml', amount: 300_000 }];
    await expect(bam(() => useCreateMaintenanceBatch('2026-12'), { payerName: 'NCC', voucherDate: '2026-12-20', accountId: null, lines })).resolves.toMatchObject({
      ketQuaChi: { daChi: 0, chuaChi: 2, kind: 'success', cau: 'Đã lưu phiếu tổng: 2 phiếu chưa chi (chưa chọn sổ quỹ, thiếu ảnh chứng từ).' },
    });
    for (const baoTin of Object.values(io.toast)) expect(baoTin).not.toHaveBeenCalled();
  });
});

describe('nhập Excel', () => {
  const dong = { type: 'EXPENSE', name: 'Sửa nước', building_id: 'b1', room_id: null, voucher_date: '2026-12-20', income_expense_type_id: 't1', item_name: 'Sửa nước', amount: 100_000, source_row: 2 };
  it('có phiếu chi: nói rõ phiếu đang ở Chưa chi', async () => {
    await bam(() => useImportIncomeExpenses(), [dong]);
    expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã tạo 1 phiếu từ Excel. Phiếu chi đang ở Chưa chi, bấm Chi khi trả tiền.');
  });
  it('tháng đã chốt: lỗi của dòng là câu máy chủ viết sẵn', async () => {
    tuChoi = { code: '55000', message: 'Tháng 11/2026 của toà A đã chốt lợi nhuận, không lập phiếu chi cho tháng đó được.' };
    await expect(bam(() => useImportIncomeExpenses(), [dong])).resolves.toMatchObject({ successCount: 0, errors: [{ row: 1, message: tuChoi.message }] });
  });
});
