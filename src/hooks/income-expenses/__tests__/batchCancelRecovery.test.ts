// @vitest-environment jsdom
// Huỷ cả đợt phiếu: từng phiếu đi qua cửa Huỷ chung `thu_chi_huy_v1` (thu hay chi, đã vào sổ hay chưa). Bấm lại = đọc lại
// phiếu còn hiệu lực rồi chạy NGAY phần còn, mỗi phiếu mang đúng mã yêu cầu của lần trước nên máy chủ không huỷ hai lần.
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRecordServer, pendingKeys, seedLegacyPending, type FakeRecordServer } from '../../__tests__/fakeRecordServer';

const io = vi.hoisted(() => ({
  server: undefined as unknown as FakeRecordServer,
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@tanstack/react-query', () => ({ useMutation: (config: unknown) => config, useQuery: (config: unknown) => config, useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => io.server.from(table), get rpc() { return io.server.rpc; } } }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'actor' }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-a' }) }));
vi.mock('sonner', () => ({ toast: io.toast }));

import { useCancelIncomeExpenseBatch } from '../batch';

type Row = Record<string, unknown>;
type Result = { count: number; failures: { id: string; message: string; outcomeUnknown: boolean }[]; completedIds: string[] };
const LY_DO = 'Lập nhầm cả đợt phiếu';
/** Bấm một lần như react-query: ghi rồi báo kết quả. */
const cancel = async (): Promise<Result> => {
  const hook = renderHook(() => useCancelIncomeExpenseBatch()).result.current as unknown as { mutationFn: (input: { batchId: string; reason: string }) => Promise<Result>; onSuccess: (result: Result) => void };
  const result = await hook.mutationFn({ batchId: 'b1', reason: LY_DO });
  hook.onSuccess(result);
  return result;
};
const phieu = (id: string) => io.server.rows.income_expenses.find(row => row.id === id) as Row;
const daGui = () => io.server.rpcCalls.map(call => call.args.input as { voucherId: string; reason: string; idempotencyKey: string });
const status = () => io.server.rows.income_expenses.map(row => row.approval_status);
/** Cửa Huỷ trả lời khác thường cho riêng một phiếu. */
let traLoi: Record<string, () => { data: unknown; error: unknown }>;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('ihomecrm.selectedOrganizationId', 'org-a');
  io.server = fakeRecordServer();
  io.server.rows.income_expense_batch_items = [{ batch_id: 'b1', income_expense_id: 'c1' }, { batch_id: 'b1', income_expense_id: 'c2' }];
  io.server.rows.income_expenses = ['c1', 'c2'].map(id => ({ id, type: 'EXPENSE', approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED', deleted_at: null }));
  traLoi = {};
  // Như hợp đồng máy chủ: tra mã yêu cầu trước khi xét trạng thái, phiếu đã huỷ thì `changed: false`.
  const daXong = new Map<string, unknown>();
  io.server.rpcHandlers.thu_chi_huy_v1 = args => {
    const { voucherId, idempotencyKey } = args.input as { voucherId: string; idempotencyKey: string };
    const cu = daXong.get(idempotencyKey);
    if (cu) return { data: cu, error: null };
    if (traLoi[voucherId]) return traLoi[voucherId]();
    const row = phieu(voucherId), changed = row.approval_status !== 'CANCELLED';
    row.approval_status = 'CANCELLED';
    const data = { voucherId, changed, pending: false, mode: 'THUONG', effects: [], alsoCancelled: [] };
    daXong.set(idempotencyKey, data);
    return { data, error: null };
  };
});

describe('huỷ đợt phiếu', () => {
  it('phiếu thu, phiếu đã chi, phiếu chưa chi đi chung một cửa Huỷ; web không tự xoá khoản thanh toán của hoá đơn', async () => {
    Object.assign(phieu('c1'), { type: 'INCOME', approval_status: 'APPROVED', posting_status: 'POSTED', payment_id: 'p1' });
    io.server.rows.payments = [{ id: 'p1', reversed_at: null }];
    await expect(cancel()).resolves.toMatchObject({ count: 2, failures: [], completedIds: ['c1', 'c2'] });
    expect(new Set(io.server.rpcCalls.map(call => call.name))).toEqual(new Set(['thu_chi_huy_v1']));
    expect(daGui().map(input => [input.voucherId, input.reason])).toEqual([['c1', LY_DO], ['c2', LY_DO]]);
    expect(io.server.rows.payments).toEqual([{ id: 'p1', reversed_at: null }]);
    expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã huỷ 2 phiếu trong đợt.');
    expect(pendingKeys()).toEqual([]);
  });
  it('lệnh huỷ một phiếu không tới máy chủ: phiếu kia vẫn huỷ; bấm lại chạy ngay đúng phần còn, đúng mã cũ', async () => {
    io.server.failNext('thu_chi_huy_v1', 'rpc', 'drop-before');
    await expect(cancel()).resolves.toMatchObject({ count: 1, failures: [{ id: 'c1', outcomeUnknown: true }], completedIds: ['c2'] });
    expect(status()).toEqual(['UNAPPROVED', 'CANCELLED']);
    expect(pendingKeys()).toHaveLength(1);
    await expect(cancel()).resolves.toMatchObject({ count: 1, failures: [], completedIds: ['c1'] });
    const goi = daGui();
    expect(goi.map(input => input.voucherId)).toEqual(['c1', 'c2', 'c1']);
    expect(goi[2].idempotencyKey).toBe(goi[0].idempotencyKey);
    expect(goi[0].idempotencyKey).not.toBe(goi[1].idempotencyKey);
    expect(status()).toEqual(['CANCELLED', 'CANCELLED']);
    expect(pendingKeys()).toEqual([]);
  });
  it('lệnh tới nhưng mất phản hồi: đọc lại thấy cả đợt đã huỷ ⇒ không gửi lần hai, gỡ dấu', async () => {
    io.server.failNext('thu_chi_huy_v1', 'rpc', 'drop-after');
    await expect(cancel()).resolves.toMatchObject({ count: 1, failures: [{ id: 'c1', outcomeUnknown: true }] });
    await expect(cancel()).resolves.toMatchObject({ count: 0, failures: [] });
    expect(daGui()).toHaveLength(2);
    expect(io.toast.info).toHaveBeenCalledExactlyOnceWith('Không còn phiếu nào trong đợt cần huỷ. Không có thay đổi mới.');
    expect(pendingKeys()).toEqual([]);
  });
  it('máy chủ từ chối một phiếu: phiếu kia vẫn huỷ, câu báo nêu nguyên lý do của máy chủ, không để dấu', async () => {
    const lyDo = 'Tháng 11/2026 của toà A đã chốt lợi nhuận, không huỷ được. Nhờ chủ công ty mở khoá tháng.';
    traLoi.c1 = () => ({ data: null, error: { code: '55000', message: lyDo } });
    await expect(cancel()).resolves.toMatchObject({ count: 1, failures: [{ id: 'c1', message: lyDo, outcomeUnknown: false }], completedIds: ['c2'] });
    expect(io.toast.warning).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Đã huỷ 1 phiếu; 1 phiếu chưa huỷ được/), { description: lyDo });
    expect(pendingKeys()).toEqual([]);
  });
  it('phiếu trong phiên bàn giao mới chỉ gửi yêu cầu: không đếm là đã huỷ', async () => {
    traLoi.c2 = () => ({ data: { voucherId: 'c2', changed: false, pending: true, mode: 'BAN_GIAO', effects: [], alsoCancelled: [] }, error: null });
    await expect(cancel()).resolves.toMatchObject({ count: 1, failures: [{ id: 'c2', message: 'Đã gửi yêu cầu huỷ, chờ bên kia đồng ý.', outcomeUnknown: false }], completedIds: ['c1'] });
    expect(io.toast.success).not.toHaveBeenCalled();
    expect(pendingKeys()).toEqual([]);
  });
  it('phiếu đã huỷ hoặc đã xoá không gửi nữa', async () => {
    phieu('c1').deleted_at = '2026-12-25T01:00:00.000Z';
    phieu('c2').approval_status = 'CANCELLED';
    await expect(cancel()).resolves.toMatchObject({ count: 0, failures: [] });
    expect(io.server.rpcCalls).toEqual([]);
  });
  it('dấu cũ gieo sẵn của đợt: đọc lại, chỉ huỷ phiếu còn hiệu lực, chạy ngay không đợi', async () => {
    phieu('c1').approval_status = 'CANCELLED';
    seedLegacyPending({ namespace: 'voucher-batch-cancel', userId: 'actor', organizationId: 'org-a', businessKey: 'b1' }, new Date(), ['c1']);
    await expect(cancel()).resolves.toMatchObject({ count: 1, failures: [] });
    expect(daGui().map(input => input.voucherId)).toEqual(['c2']);
    expect(pendingKeys()).toEqual([]);
  });
});
