// @vitest-environment jsdom
// Cửa Sửa: báo kết quả, làm mới và gửi lại khi mất phản hồi. Máy chủ giả theo thu_chi_sua_v1: tra mã yêu cầu trước (cùng mã
// cùng nội dung ⇒ trả kết quả cũ), rồi mới so hai phiên bản phiếu.
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRecordServer, pendingKeys, type FakeRecordServer } from '../../__tests__/fakeRecordServer';

const io = vi.hoisted(() => ({
  server: undefined as unknown as FakeRecordServer,
  lamMoi: vi.fn(),
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@tanstack/react-query', () => ({ useMutation: (config: unknown) => config, useQueryClient: () => ({ invalidateQueries: io.lamMoi }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => io.server.from(table), get rpc() { return io.server.rpc; } } }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'actor' }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-a' }) }));
vi.mock('sonner', () => ({ toast: io.toast }));

import type { ThuChiSuaResult } from '@/lib/thuChi/hopDong';
import { useThuChiSua, type ThuChiSuaVars } from '../useThuChiSua';

type Row = Record<string, unknown>;
/** Bấm Lưu một lần, mỗi lần một biểu mẫu mới mở, như react-query: ghi rồi gọi phần báo kết quả. */
const luu = async (vars: ThuChiSuaVars, options = {}): Promise<ThuChiSuaResult> => {
  const cua = renderHook(() => useThuChiSua(options)).result.current as unknown as {
    mutationFn: (vars: ThuChiSuaVars) => Promise<ThuChiSuaResult>;
    onSuccess: (result: ThuChiSuaResult, vars: ThuChiSuaVars) => void;
    onError: (error: unknown) => void;
  };
  let ketQua: ThuChiSuaResult;
  try { ketQua = await cua.mutationFn(vars); }
  catch (error) { cua.onError(error); throw error; }
  cua.onSuccess(ketQua, vars);
  return ketQua;
};
const gui = () => io.server.rpcCalls.map(call => call.args.input as Row);
/** Làm mới đầy đủ (cả số dư sổ quỹ) đi bằng `predicate`; làm mới riêng các màn đọc phiếu đi bằng khoá. */
const keoSoDu = () => io.lamMoi.mock.calls.some(([bo]) => 'predicate' in (bo as object));
const docPhieu = () => io.lamMoi.mock.calls.some(([bo]) => (bo as { queryKey?: string[] }).queryKey?.[0] === 'income-expenses');
let phieu: { tien: number; name: string; approval: number; posting: number; soLanGhi: number };

const suaTien: ThuChiSuaVars = {
  voucherId: 'v1', reason: 'Ghi nhầm số tiền', expectedApprovalVersion: 2, expectedPostingVersion: 2,
  items: [{ income_expense_type_id: 't1', quantity: 1, unit_price: 700_000 }],
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('ihomecrm.selectedOrganizationId', 'org-a');
  phieu = { tien: 500_000, name: 'Sửa nước', approval: 2, posting: 2, soLanGhi: 0 };
  io.server = fakeRecordServer();
  const daXong = new Map<string, { noiDung: string; traVe: Row }>();
  io.server.rpcHandlers.thu_chi_sua_v1 = args => {
    const input = args.input as Row, noiDung = JSON.stringify(input), ma = String(input.idempotencyKey), cu = daXong.get(ma);
    if (cu) return cu.noiDung === noiDung ? { data: { ...cu.traVe, replayed: true }, error: null } : { data: null, error: { code: '23505', message: 'Lần bấm này đã gửi với nội dung khác.' } };
    if (input.expectedApprovalVersion !== phieu.approval || input.expectedPostingVersion !== phieu.posting) return { data: null, error: { code: 'PT409', message: 'Phiếu vừa có người đổi. Tải lại rồi sửa tiếp.' } };
    const tien = (input.items as { unit_price: number }[] | null)?.[0]?.unit_price ?? phieu.tien, name = String((input.patch as Row | undefined)?.name ?? phieu.name);
    const doiSo = tien !== phieu.tien, changed = doiSo || name !== phieu.name;
    if (changed) phieu = { tien, name, approval: phieu.approval + 1, posting: phieu.posting + (doiSo ? 2 : 0), soLanGhi: phieu.soLanGhi + 1 };
    const traVe = { voucherId: 'v1', changed, revisionNo: changed ? phieu.soLanGhi : null, postingId: 'p2', reversalPostingId: doiSo ? 'r1' : null, approvalVersion: phieu.approval, postingVersion: phieu.posting, warnings: [] };
    daXong.set(ma, { noiDung, traVe });
    return { data: traVe, error: null };
  };
});

describe('gửi và báo', () => {
  it('đổi số tiền: gửi đủ hai phiên bản và cả danh sách hạng mục theo khuôn máy chủ, báo sổ quỹ đã cập nhật, làm mới các màn tiền', async () => {
    await expect(luu(suaTien)).resolves.toMatchObject({ changed: true, reversalPostingId: 'r1' });
    expect(gui()).toEqual([{
      voucherId: 'v1', reason: 'Ghi nhầm số tiền', expectedApprovalVersion: 2, expectedPostingVersion: 2, idempotencyKey: expect.any(String),
      items: [{ income_expense_type_id: 't1', description: null, quantity: 1, unit_price: 700_000, start_date: null, end_date: null }],
    }]);
    expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã sửa phiếu (lần sửa 1). Sổ quỹ đã cập nhật.');
    expect(keoSoDu()).toBe(true);
    expect(pendingKeys()).toEqual([]);
  });
  it('chỉ đổi tên: báo đã lưu, không nói sổ quỹ', async () => {
    await luu({ voucherId: 'v1', patch: { name: 'Thay vòi' }, reason: '  ', expectedApprovalVersion: 2, expectedPostingVersion: 2 });
    expect(gui()[0]).toMatchObject({ patch: { name: 'Thay vòi' }, items: null, reason: null });
    expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã lưu thay đổi phiếu (lần sửa 1).');
  });
  it('phiếu chưa vào sổ: sổ quỹ không đổi nên không kéo lại số dư', async () => {
    io.server.rpcHandlers.thu_chi_sua_v1 = () => ({ data: { voucherId: 'v1', changed: true, revisionNo: 1, postingId: null }, error: null });
    await luu({ voucherId: 'v1', patch: { name: 'Thay vòi' }, expectedApprovalVersion: 2 });
    expect(docPhieu()).toBe(true); expect(keoSoDu()).toBe(false);
  });
  it('sửa vượt mức: vẫn báo đã sửa, kèm cảnh báo', async () => {
    io.server.rpcHandlers.thu_chi_sua_v1 = () => ({ data: { voucherId: 'v1', changed: true, revisionNo: 1, postingId: 'p2', reversalPostingId: 'r1', warnings: [{ code: 'VUOT_MUC', text: 'Khoản chi từ mức 500.000đ trở lên.' }] }, error: null });
    await luu(suaTien);
    expect(io.toast.warning).toHaveBeenCalledExactlyOnceWith('Đã sửa phiếu (lần sửa 1). Sổ quỹ đã cập nhật.', { description: 'Cảnh báo: Khoản chi từ mức 500.000đ trở lên.' });
  });
  it('phiếu vừa có người đổi: nói mở lại, làm mới, gỡ dấu, phiếu giữ nguyên', async () => {
    phieu.approval = 3;
    await expect(luu(suaTien)).rejects.toMatchObject({ outcome: 'failure' });
    expect(io.toast.error).toHaveBeenCalledExactlyOnceWith('Phiếu vừa có người đổi. Đóng rồi mở lại để xem bản mới.');
    expect(phieu.tien).toBe(500_000); expect(pendingKeys()).toEqual([]);
  });
  it('máy chủ từ chối: hiện nguyên câu của máy chủ một lần', async () => {
    io.server.rpcHandlers.thu_chi_sua_v1 = () => ({ data: null, error: { code: '42501', message: 'Chỉ người giữ sổ đã chi mới sửa được số tiền.' } });
    await expect(luu(suaTien)).rejects.toMatchObject({ outcome: 'failure' });
    expect(io.toast.error).toHaveBeenCalledExactlyOnceWith('Chỉ người giữ sổ đã chi mới sửa được số tiền.');
  });
  it('deferFeedback: không báo, không làm mới', async () => {
    await luu(suaTien, { deferFeedback: true });
    await expect(luu(suaTien, { deferFeedback: true })).rejects.toBeTruthy();
    for (const bao of Object.values(io.toast)) expect(bao).not.toHaveBeenCalled();
    expect(io.lamMoi).not.toHaveBeenCalled();
  });
  it('phiếu của công ty khác công ty đang chọn, hoặc thiếu mã phiếu: từ chối trước khi gửi', async () => {
    await expect(luu({ ...suaTien, organizationId: 'org-b' })).rejects.toThrow(/tổ chức/);
    await expect(luu({ ...suaTien, voucherId: '' })).rejects.toBeInstanceOf(TypeError);
    expect(gui()).toEqual([]); expect(pendingKeys()).toEqual([]);
  });
});

describe('mất phản hồi', () => {
  it('lệnh đã tới, bấm Lưu lại cùng nội dung: trùng mã, nhận kết quả cũ, sổ quỹ chỉ đổi một lần', async () => {
    io.server.failNext('thu_chi_sua_v1', 'rpc', 'drop-after');
    await expect(luu(suaTien)).rejects.toMatchObject({ outcome: 'unknown' });
    expect(io.toast.error.mock.calls).toEqual([[expect.stringMatching(/Chưa xác nhận/)]]);
    await expect(luu(suaTien)).resolves.toMatchObject({ changed: true, revisionNo: 1 });
    expect(gui()[1]).toEqual(gui()[0]);
    expect(phieu).toMatchObject({ tien: 700_000, soLanGhi: 1 }); expect(pendingKeys()).toEqual([]);
  });
  it('lệnh đã tới, lần sau đổi số khác: mã khác và phiên bản đã cũ nên máy chủ từ chối, không ghi chồng', async () => {
    io.server.failNext('thu_chi_sua_v1', 'rpc', 'drop-after');
    await expect(luu(suaTien)).rejects.toBeTruthy();
    await expect(luu({ ...suaTien, items: [{ income_expense_type_id: 't1', quantity: 1, unit_price: 900_000 }] })).rejects.toMatchObject({ outcome: 'failure' });
    expect(gui()[1]?.idempotencyKey).not.toBe(gui()[0]?.idempotencyKey);
    expect(io.toast.error).toHaveBeenLastCalledWith('Phiếu vừa có người đổi. Đóng rồi mở lại để xem bản mới.');
    expect(phieu).toMatchObject({ tien: 700_000, soLanGhi: 1 }); expect(pendingKeys()).toEqual([]);
  });
  it('lệnh chưa tới, lần sau đổi số khác: gửi được ngay, ghi đúng số sau cùng', async () => {
    io.server.failNext('thu_chi_sua_v1', 'rpc', 'drop-before');
    await expect(luu(suaTien)).rejects.toBeTruthy();
    await expect(luu({ ...suaTien, items: [{ income_expense_type_id: 't1', quantity: 1, unit_price: 900_000 }] })).resolves.toMatchObject({ changed: true });
    expect(phieu).toMatchObject({ tien: 900_000, soLanGhi: 1 }); expect(pendingKeys()).toEqual([]);
  });
  it('sửa lần nữa sau khi xong với đúng nội dung cũ: là lần bấm mới, không nhận nhầm kết quả cũ', async () => {
    await luu(suaTien);
    await luu({ ...suaTien, items: [{ income_expense_type_id: 't1', quantity: 1, unit_price: 500_000 }], expectedApprovalVersion: 3, expectedPostingVersion: 4 });
    await expect(luu({ ...suaTien, expectedApprovalVersion: 4, expectedPostingVersion: 6 })).resolves.toMatchObject({ changed: true, revisionNo: 3 });
    expect(phieu).toMatchObject({ tien: 700_000, soLanGhi: 3 });
  });
});
