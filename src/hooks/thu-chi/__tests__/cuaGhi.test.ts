// @vitest-environment jsdom
// Năm hook ghi của một đường thu chi. Máy chủ giả theo hợp đồng: khoá phiếu, tra mã yêu cầu TRƯỚC khi xét trạng thái (cùng
// mã cùng nội dung ⇒ trả kết quả cũ; cùng mã khác nội dung ⇒ 23505). Phần chống gửi trùng của Chi, Hoàn tác nằm ở
// chiHoanTacRecovery, của Huỷ ở voucherLifecycleRecovery; ở đây là điều riêng của từng hook.
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRecordServer, pendingKeys, seedLegacyPending, type FakeRecordServer } from '../../__tests__/fakeRecordServer';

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

import { useThuChiChi, type ThuChiChiVars } from '../useThuChiChi';
import { useThuChiChiNhieu, type ThuChiChiNhieuVars } from '../useThuChiChiNhieu';
import { useThuChiHoanTac } from '../useThuChiHoanTac';
import { useThuChiHuy } from '../useThuChiHuy';
import { useThuChiTraLuong, type ThuChiTraLuongVars } from '../useThuChiTraLuong';

type Row = Record<string, unknown>;
type Cua = { mutateAsync: (...args: never[]) => Promise<unknown> };
/** Bấm một lần như react-query: ghi, rồi gọi phần báo kết quả của hook. */
const bam = <M extends Cua>(hook: () => M) => async (vars: Parameters<M['mutateAsync']>[0]): Promise<Awaited<ReturnType<M['mutateAsync']>>> => {
  const cua = renderHook(hook).result.current as unknown as {
    mutationFn: (vars: unknown) => Promise<Awaited<ReturnType<M['mutateAsync']>>>;
    onSuccess: (result: unknown, vars: unknown) => void;
    onError: (error: unknown, vars: unknown) => void;
  };
  let ketQua: Awaited<ReturnType<M['mutateAsync']>>;
  try { ketQua = await cua.mutationFn(vars); }
  catch (error) { cua.onError(error, vars); throw error; }
  cua.onSuccess(ketQua, vars);
  return ketQua;
};
const phieu = (id: string) => io.server.rows.income_expenses.find(row => row.id === id) as Row;
const gui = (ten: string) => io.server.rpcCalls.filter(call => call.name === ten).map(call => call.args.input as Row);
const loiMayChu = (code: string, message: string) => ({ data: null, error: { code, message } });
const batLoi = async (viec: Promise<unknown>): Promise<unknown> => viec.then(() => { throw new Error('phải ném lỗi'); }, (error: unknown) => error);
const T0 = Date.parse('2026-12-25T03:00:00.000Z');

/** Bảng mã yêu cầu của máy chủ: tra mã trước, việc thật chỉ chạy một lần cho mỗi mã. */
function cua(ten: string, lam: (input: Row) => { data: unknown; error: unknown }) {
  const daXong = new Map<string, { noiDung: string; traVe: { data: unknown; error: unknown } }>();
  io.server.rpcHandlers[ten] = args => {
    const input = args.input as Row;
    const noiDung = JSON.stringify(input), ma = String(input.idempotencyKey), cu = daXong.get(ma);
    if (cu) return cu.noiDung === noiDung ? cu.traVe : loiMayChu('23505', `idempotency key ${ma} reused with a different payload for ${ten}`);
    const traVe = lam(input);
    if (!traVe.error) daXong.set(ma, { noiDung, traVe });
    return traVe;
  };
}
const vaoSo = (row: Row) => { Object.assign(row, { approval_status: 'APPROVED', posting_status: 'POSTED', posting_version: Number(row.posting_version) + 1 }); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('ihomecrm.selectedOrganizationId', 'org-a');
  io.server = fakeRecordServer();
  io.server.rows.income_expenses = ['v1', 'v2', 'v3'].map((id, index) => ({
    id, code: `PC251200${index + 1}`, type: 'EXPENSE', posting_mode: 'CASHBOOK', approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED', approval_version: 1, posting_version: 1,
  }));
  cua('thu_chi_chi_v1', input => {
    const row = phieu(String(input.voucherId));
    if (row.posting_status === 'POSTED') return loiMayChu('55000', 'Phiếu này đã chi rồi.');
    vaoSo(row);
    return { data: { voucherId: row.id, postingId: 'p1', approvalStatus: 'APPROVED', postingStatus: 'POSTED', approvalVersion: 2, postingVersion: row.posting_version }, error: null };
  });
  cua('thu_chi_chi_nhieu_v1', input => {
    const rows = (input.voucherIds as string[]).map(phieu);
    if (rows.some(row => row.posting_status === 'POSTED')) return loiMayChu('55000', 'Có phiếu đã chi rồi, chưa phiếu nào được chi.');
    rows.forEach(vaoSo);
    return { data: { count: rows.length, total: 300_000, results: rows.map(row => ({ voucherId: row.id, postingId: `p-${row.id}` })) }, error: null };
  });
});
afterEach(() => { vi.useRealTimers(); });

describe('useThuChiChi', () => {
  const vars: ThuChiChiVars = { voucherId: 'v1', cashbookId: 'a1', postedOn: '2026-12-25', evidenceIds: ['e1'] };
  it('chi xong: báo một câu, làm mới dữ liệu tiền, gỡ dấu', async () => {
    await expect(bam(() => useThuChiChi())(vars)).resolves.toMatchObject({ voucherId: 'v1', postingId: 'p1' });
    expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã chi. Sổ quỹ đã trừ tiền.');
    expect(io.lamMoi).toHaveBeenCalled();
    expect(pendingKeys()).toEqual([]);
  });
  it('ảnh vừa tải đi cùng lần chi bằng đường dẫn, máy chủ tự đính vào phiếu', async () => {
    await bam(() => useThuChiChi())({ ...vars, evidenceIds: [], attachmentUrls: ['https://kho.test/anh-1.jpg'] });
    expect(gui('thu_chi_chi_v1')).toEqual([expect.objectContaining({ evidenceIds: [], attachmentUrls: ['https://kho.test/anh-1.jpg'] })]);
  });
  it('chi vượt mức: vẫn báo đã chi, kèm cảnh báo cho người vừa bấm', async () => {
    cua('thu_chi_chi_v1', input => ({ data: { voucherId: input.voucherId, approvalStatus: 'APPROVED', postingStatus: 'POSTED', warnings: [{ code: 'VUOT_MUC', text: 'Khoản chi từ mức 500.000đ trở lên.' }] }, error: null }));
    await expect(bam(() => useThuChiChi())(vars)).resolves.toMatchObject({ warnings: [{ code: 'VUOT_MUC' }] });
    expect(io.toast.warning).toHaveBeenCalledExactlyOnceWith('Đã chi. Sổ quỹ đã trừ tiền.', { description: 'Cảnh báo: Khoản chi từ mức 500.000đ trở lên.' });
    expect(io.toast.success).not.toHaveBeenCalled(); expect(pendingKeys()).toEqual([]);
  });
  it('máy chủ từ chối: hiện nguyên câu của máy chủ đúng một lần, làm mới để màn thấy trạng thái thật, gỡ dấu', async () => {
    vaoSo(phieu('v1'));
    await expect(bam(() => useThuChiChi())(vars)).rejects.toMatchObject({ outcome: 'failure' });
    expect(io.toast.error).toHaveBeenCalledExactlyOnceWith('Phiếu này đã chi rồi.');
    expect(io.lamMoi).toHaveBeenCalled();
    expect(pendingKeys()).toEqual([]);
  });
  it('mất phản hồi: nói chưa xác nhận, không nói đã chi, giữ dấu', async () => {
    io.server.failNext('thu_chi_chi_v1', 'rpc', 'drop-after');
    await expect(bam(() => useThuChiChi())(vars)).rejects.toMatchObject({ outcome: 'unknown' });
    expect(io.toast.error.mock.calls).toEqual([[expect.stringMatching(/Chưa xác nhận/)]]);
    expect(io.toast.success).not.toHaveBeenCalled();
    expect(pendingKeys()).toHaveLength(1);
  });
  it('deferFeedback: không báo, không làm mới, cả khi xong lẫn khi hỏng', async () => {
    const chi = bam(() => useThuChiChi({ deferFeedback: true }));
    await chi(vars);
    await expect(chi(vars)).rejects.toMatchObject({ message: 'Phiếu này đã chi rồi.' });
    for (const baoTin of Object.values(io.toast)) expect(baoTin).not.toHaveBeenCalled();
    expect(io.lamMoi).not.toHaveBeenCalled();
  });
  it('phiếu của công ty khác công ty đang chọn: từ chối trước khi gửi, trừ khi nơi gọi khai scope target', async () => {
    const khac = { ...vars, organizationId: 'org-b' };
    await expect(bam(() => useThuChiChi())(khac)).rejects.toThrow(/tổ chức/);
    await expect(bam(() => useThuChiChi({ scope: 'target' }))(vars)).rejects.toThrow(/Chưa xác định được tổ chức của phiếu/);
    expect(gui('thu_chi_chi_v1')).toEqual([]);
    await expect(bam(() => useThuChiChi({ scope: 'target' }))(khac)).resolves.toMatchObject({ voucherId: 'v1' });
  });
  it('thiếu mã phiếu: lỗi rõ, chưa ghi dấu, chưa gửi', async () => {
    expect(await batLoi(bam(() => useThuChiChi())({ ...vars, voucherId: '' }))).toBeInstanceOf(TypeError);
    expect(gui('thu_chi_chi_v1')).toEqual([]); expect(pendingKeys()).toEqual([]);
  });
  it('bấm lại với nội dung khác mà phiếu đã huỷ trong lúc đó: nói đúng trạng thái, không gửi; không đọc được phiếu: giữ dấu', async () => {
    io.server.failNext('thu_chi_chi_v1', 'rpc', 'drop-before');
    await expect(bam(() => useThuChiChi())(vars)).rejects.toBeTruthy();
    io.server.visible.income_expenses = () => false;
    await expect(bam(() => useThuChiChi())({ ...vars, cashbookId: 'a2' })).rejects.toThrow(/đối chiếu/);
    expect(pendingKeys()).toHaveLength(1);
    delete io.server.visible.income_expenses;
    phieu('v1').approval_status = 'CANCELLED';
    await expect(bam(() => useThuChiChi())({ ...vars, cashbookId: 'a2' })).rejects.toThrow(/PC2512001 đang ở trạng thái Đã huỷ/);
    expect(gui('thu_chi_chi_v1')).toHaveLength(1);
    expect(pendingKeys()).toEqual([]);
  });
});

describe('useThuChiChiNhieu', () => {
  const vars: ThuChiChiNhieuVars = { voucherIds: ['v2', 'v1', 'v2'], cashbookId: 'a1', postedOn: '2026-12-25', evidenceIds: ['e1'], expectedTotal: 300_000 };
  const chi = () => bam(() => useThuChiChiNhieu());
  it('bỏ phiếu chọn trùng, gửi một lệnh, báo đúng số phiếu', async () => {
    await expect(chi()(vars)).resolves.toMatchObject({ count: 2, total: 300_000 });
    expect(gui('thu_chi_chi_nhieu_v1')).toEqual([{ voucherIds: ['v1', 'v2'], cashbookId: 'a1', postedOn: '2026-12-25', evidenceIds: ['e1'], expectedTotal: 300_000, idempotencyKey: expect.any(String) }]);
    expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã chi 2 phiếu. Sổ quỹ đã trừ tiền.');
    expect(pendingKeys()).toEqual([]);
  });
  it('ảnh chung gửi một lần cho cả loạt', async () => {
    await chi()({ ...vars, evidenceIds: [], attachmentUrls: ['https://kho.test/uy-nhiem-chi.jpg'] });
    expect(gui('thu_chi_chi_nhieu_v1')).toEqual([expect.objectContaining({ voucherIds: ['v1', 'v2'], attachmentUrls: ['https://kho.test/uy-nhiem-chi.jpg'] })]);
  });
  it('có phiếu vượt mức: nói mấy phiếu, câu trùng chỉ nói một lần', async () => {
    const warnings = [{ code: 'VUOT_MUC', text: 'Khoản chi từ mức 500.000đ trở lên.' }];
    cua('thu_chi_chi_nhieu_v1', () => ({ data: { count: 3, total: 1, results: [{ voucherId: 'v1', warnings }, { voucherId: 'v2', warnings }, { voucherId: 'v3', warnings: [] }] }, error: null }));
    await chi()({ ...vars, voucherIds: ['v1', 'v2', 'v3'] });
    expect(io.toast.warning).toHaveBeenCalledExactlyOnceWith('Đã chi 3 phiếu. Sổ quỹ đã trừ tiền.', { description: 'Cảnh báo ở 2 phiếu: Khoản chi từ mức 500.000đ trở lên.' });
  });
  it('không chọn phiếu nào hoặc quá 60 phiếu: từ chối trước khi gửi', async () => {
    await expect(chi()({ ...vars, voucherIds: [] })).rejects.toThrow('Chọn ít nhất một phiếu để chi.');
    await expect(chi()({ ...vars, voucherIds: Array.from({ length: 61 }, (_, index) => `x${index}`) })).rejects.toThrow('Mỗi lần chi tối đa 60 phiếu');
    expect(gui('thu_chi_chi_nhieu_v1')).toEqual([]); expect(pendingKeys()).toEqual([]);
  });
  it('phiên bản từng phiếu đi kèm theo đúng phiếu; chọn thứ tự khác mà bấm lại thì vẫn là cùng một nội dung', async () => {
    const ban = (id: string, so: number) => ({ voucherId: id, expectedApprovalVersion: so, expectedPostingVersion: 1 });
    io.server.failNext('thu_chi_chi_nhieu_v1', 'rpc', 'drop-after');
    await expect(chi()({ ...vars, expectedVersions: [ban('v2', 3), ban('v1', 1)] })).rejects.toMatchObject({ outcome: 'unknown' });
    await expect(chi()({ ...vars, voucherIds: ['v1', 'v2'], expectedVersions: [ban('v1', 1), ban('v2', 3)] })).resolves.toMatchObject({ count: 2 });
    const [dau, sau] = gui('thu_chi_chi_nhieu_v1');
    expect(dau.expectedVersions).toEqual([ban('v1', 1), ban('v2', 3)]);
    expect(sau).toEqual(dau);
  });
  it('mất phản hồi, bấm lại đúng các phiếu đó (thứ tự chọn khác): gửi lại đúng mã, nhận kết quả cũ, không chi lần hai', async () => {
    io.server.failNext('thu_chi_chi_nhieu_v1', 'rpc', 'drop-after');
    await expect(chi()(vars)).rejects.toMatchObject({ outcome: 'unknown' });
    await expect(chi()({ ...vars, voucherIds: ['v1', 'v2'] })).resolves.toMatchObject({ count: 2 });
    const [dau, sau] = gui('thu_chi_chi_nhieu_v1');
    expect(sau).toEqual(dau);
    expect([phieu('v1'), phieu('v2')].map(row => row.posting_version)).toEqual([2, 2]);
    expect(pendingKeys()).toEqual([]);
  });
  it('mất phản hồi rồi đổi ảnh: đọc thấy các phiếu đã chi ⇒ báo, không gửi', async () => {
    io.server.failNext('thu_chi_chi_nhieu_v1', 'rpc', 'drop-after');
    await expect(chi()(vars)).rejects.toBeTruthy();
    await expect(chi()({ ...vars, evidenceIds: ['e2'] })).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining('Cả 2 phiếu đã ở trạng thái Đã chi') });
    expect(gui('thu_chi_chi_nhieu_v1')).toHaveLength(1);
    expect(pendingKeys()).toEqual([]);
  });
  it('lệnh không tới rồi đổi ngày chi: các phiếu còn Chưa chi ⇒ gửi lại đúng mã cũ', async () => {
    io.server.failNext('thu_chi_chi_nhieu_v1', 'rpc', 'drop-before');
    await expect(chi()(vars)).rejects.toBeTruthy();
    await expect(chi()({ ...vars, postedOn: '2026-12-26' })).resolves.toMatchObject({ count: 2 });
    const [dau, sau] = gui('thu_chi_chi_nhieu_v1');
    expect(sau.idempotencyKey).toBe(dau.idempotencyKey); expect(sau.postedOn).toBe('2026-12-26');
  });
  it('trong lúc chờ có người chi một phiếu, bấm lại với nội dung khác: nói mấy phiếu đã chi, không gửi', async () => {
    io.server.failNext('thu_chi_chi_nhieu_v1', 'rpc', 'drop-before');
    await expect(chi()(vars)).rejects.toBeTruthy();
    vaoSo(phieu('v2'));
    await expect(chi()({ ...vars, evidenceIds: ['e2'] })).rejects.toMatchObject({ message: expect.stringContaining('1 trong 2 phiếu đã ở trạng thái Đã chi') });
    expect(gui('thu_chi_chi_nhieu_v1')).toHaveLength(1);
  });
  it('có phiếu không đọc được: chưa kết luận, giữ dấu', async () => {
    io.server.failNext('thu_chi_chi_nhieu_v1', 'rpc', 'drop-before');
    await expect(chi()(vars)).rejects.toBeTruthy();
    io.server.visible.income_expenses = row => row.id !== 'v2';
    await expect(chi()({ ...vars, evidenceIds: ['e2'] })).rejects.toThrow(/đối chiếu/);
    expect(pendingKeys()).toHaveLength(1);
  });
  it('máy chủ từ chối cả lượt: hiện nguyên câu, không phiếu nào đổi', async () => {
    vaoSo(phieu('v2'));
    await expect(chi()(vars)).rejects.toBeTruthy();
    expect(io.toast.error).toHaveBeenCalledExactlyOnceWith('Có phiếu đã chi rồi, chưa phiếu nào được chi.');
    expect(phieu('v1').posting_status).toBe('UNPOSTED');
    expect(pendingKeys()).toEqual([]);
  });
});

describe('useThuChiHoanTac', () => {
  it('hoàn tác xong: báo tiền đã về sổ và phiếu chưa huỷ; lý do được cắt khoảng trắng', async () => {
    cua('thu_chi_hoan_tac_v1', input => ({ data: { voucherId: input.voucherId, reversalPostingId: 'r1', approvalStatus: 'UNAPPROVED', postingStatus: 'UNPOSTED' }, error: null }));
    await expect(bam(() => useThuChiHoanTac())({ voucherId: 'v1', reason: '  Chi nhầm sổ quỹ  ' })).resolves.toMatchObject({ postingStatus: 'UNPOSTED' });
    expect(gui('thu_chi_hoan_tac_v1')).toEqual([{ voucherId: 'v1', reason: 'Chi nhầm sổ quỹ', idempotencyKey: expect.any(String) }]);
    expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã hoàn tác. Sổ quỹ đã cập nhật, phiếu chưa bị huỷ.');
  });
  it('lý do dưới 8 ký tự: từ chối trước khi gửi', async () => {
    await expect(bam(() => useThuChiHoanTac())({ voucherId: 'v1', reason: 'Sai sổ' })).rejects.toThrow('Nhập lý do hoàn tác có ít nhất 8 ký tự.');
    expect(gui('thu_chi_hoan_tac_v1')).toEqual([]);
  });
});

describe('useThuChiHuy: câu báo theo kết quả của máy chủ', () => {
  const huy = (traVe: Row) => {
    cua('thu_chi_huy_v1', input => ({ data: { voucherId: input.voucherId, changed: true, pending: false, mode: 'THUONG', effects: [], alsoCancelled: [], ...traVe }, error: null }));
    return bam(() => useThuChiHuy())({ voucherId: 'v1', reason: 'Lập trùng phiếu' });
  };
  it('có tác động đi kèm: hiện nguyên văn ở dòng dưới', async () => {
    await huy({ mode: 'LUONG', effects: ['Bảng lương tháng 11 về chưa trả.', 'Hoá đơn tháng 12 nợ lại 500.000đ'], alsoCancelled: [{ voucherId: 'v2', code: 'PT01' }] });
    expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã huỷ phiếu.', { description: 'Bảng lương tháng 11 về chưa trả. Hoá đơn tháng 12 nợ lại 500.000đ.' });
  });
  it('chỉ có phiếu huỷ theo: nêu mã phiếu; không có gì thêm: không dòng dưới', async () => {
    await huy({ alsoCancelled: [{ voucherId: 'v2', code: 'PT01' }] });
    expect(io.toast.success).toHaveBeenLastCalledWith('Đã huỷ phiếu.', { description: 'Huỷ theo: PT01' });
    await huy({});
    expect(io.toast.success).toHaveBeenLastCalledWith('Đã huỷ phiếu.', { description: undefined });
  });
  it('phiếu trong phiên bàn giao: chỉ là đã gửi yêu cầu, không nói đã huỷ', async () => {
    await huy({ mode: 'BAN_GIAO', pending: true });
    expect(io.toast.info).toHaveBeenCalledExactlyOnceWith('Đã gửi yêu cầu huỷ, chờ bên kia đồng ý.', { description: undefined });
    expect(io.toast.success).not.toHaveBeenCalled();
  });
  it('phiếu đã huỷ từ trước: nói không có thay đổi mới', async () => {
    await huy({ changed: false });
    expect(io.toast.info).toHaveBeenCalledExactlyOnceWith('Phiếu đã được huỷ trước đó. Không có thay đổi mới.');
    expect(io.toast.success).not.toHaveBeenCalled();
  });
});

describe('useThuChiTraLuong', () => {
  const NV = '11111111-1111-4111-8111-111111111111';
  const vars: ThuChiTraLuongVars = { staffId: NV, staffName: 'Nhân viên mẫu', periodMonth: '2026-11-01', takeHome: 4_000_000, cashbookId: 'a1', paidOn: '2026-12-05', note: null, evidenceIds: ['e1'] };
  const tra = () => bam(() => useThuChiTraLuong());
  let phieuLuong: Row[];
  beforeEach(() => {
    phieuLuong = [];
    cua('thu_chi_tra_luong_v1', input => {
      phieuLuong.push(input);
      return { data: { voucherId: `luong-${phieuLuong.length}`, postingId: 'p1', rentOffset: input.rentAmount ?? 0 }, error: null };
    });
  });
  it('nhân viên thường: một lệnh, đúng đầu vào của hợp đồng, không gửi tên nhân viên', async () => {
    await expect(tra()({ ...vars, expectedPaid: 0, rentInvoiceId: 'hd-1', rentAmount: 500_000 })).resolves.toEqual({ voucherId: 'luong-1', postingId: 'p1', rentOffset: 500_000 });
    expect(io.server.rpcCalls).toEqual([{ name: 'thu_chi_tra_luong_v1', args: { input: {
      staffId: NV, periodMonth: '2026-11-01', takeHome: 4_000_000, expectedPaid: 0, cashbookId: 'a1', paidOn: '2026-12-05', note: null, evidenceIds: ['e1'], rentInvoiceId: 'hd-1', rentAmount: 500_000, idempotencyKey: expect.any(String),
    } } }]);
    expect(io.toast.success).toHaveBeenCalledExactlyOnceWith('Đã trả lương cho Nhân viên mẫu.', { description: expect.stringMatching(/^Đã trừ 500\.000.*tiền phòng vào lương\.$/) });
    expect(pendingKeys()).toEqual([]);
  });
  it.each(['drop-before', 'drop-after'] as const)('rớt mạng %s: bấm lại đúng như cũ thì gửi lại đúng mã, chỉ một phiếu lương', async kieu => {
    io.server.failNext('thu_chi_tra_luong_v1', 'rpc', kieu);
    await expect(tra()(vars)).rejects.toMatchObject({ outcome: 'unknown' });
    await expect(tra()(vars)).resolves.toMatchObject({ voucherId: 'luong-1' });
    const [dau, sau] = gui('thu_chi_tra_luong_v1');
    expect(sau).toEqual(dau);
    expect(phieuLuong).toHaveLength(1);
    expect(pendingKeys()).toEqual([]);
  });
  it('phải tải lại ảnh chứng từ: lần trước đã trả ⇒ báo đã trả, không trả lần hai; lần trước chưa tới ⇒ trả bằng đúng mã cũ', async () => {
    io.server.failNext('thu_chi_tra_luong_v1', 'rpc', 'drop-after');
    await expect(tra()(vars)).rejects.toBeTruthy();
    await expect(tra()({ ...vars, evidenceIds: ['e2'] })).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining('đã được trả ở lần bấm trước') });
    expect(phieuLuong).toHaveLength(1); expect(pendingKeys()).toEqual([]);
    const ky = { ...vars, periodMonth: '2026-12-01' };
    io.server.failNext('thu_chi_tra_luong_v1', 'rpc', 'drop-before');
    await expect(tra()(ky)).rejects.toBeTruthy();
    await expect(tra()({ ...ky, evidenceIds: ['e2'] })).resolves.toMatchObject({ voucherId: 'luong-2' });
    const lanGui = gui('thu_chi_tra_luong_v1').filter(input => input.periodMonth === '2026-12-01');
    expect(lanGui[1].idempotencyKey).toBe(lanGui[0].idempotencyKey);
  });
  it.each(['55000', 'PT409'])('máy chủ từ chối vì người khác vừa trả (%s): nói đúng câu của máy chủ, không để lại dấu treo', async code => {
    cua('thu_chi_tra_luong_v1', () => ({ data: null, error: { code, message: 'Lương tháng 11/2026 của người này đã trả đủ.' } }));
    await expect(tra()({ ...vars, expectedPaid: 0 })).rejects.toMatchObject({ outcome: 'failure' });
    expect(io.toast.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('đã trả đủ'));
    expect(pendingKeys()).toEqual([]);
  });
  it('lần trước trả xong mà rớt mạng, bảng lương tải lại đã cộng số đó: bấm lại vẫn gửi đúng mã cũ, không trả lần hai', async () => {
    io.server.failNext('thu_chi_tra_luong_v1', 'rpc', 'drop-after');
    await expect(tra()({ ...vars, expectedPaid: 0 })).rejects.toBeTruthy();
    await tra()({ ...vars, expectedPaid: 4_000_000 }).catch(() => undefined);
    const [dau, sau] = gui('thu_chi_tra_luong_v1');
    expect(sau.idempotencyKey).toBe(dau.idempotencyKey);
    expect(phieuLuong).toHaveLength(1); expect(pendingKeys()).toEqual([]);
  });
  it.each([['số tiền', { takeHome: 3_000_000 }], ['sổ quỹ', { cashbookId: 'a2' }], ['ngày chi', { paidOn: '2026-12-06' }], ['ghi chú', { note: 'Trả nốt' }]])('lần trước chưa rõ mà đổi %s: không đoán hộ, không gửi, giữ dấu và nói cách gỡ', async (_ten, doi) => {
    io.server.failNext('thu_chi_tra_luong_v1', 'rpc', 'drop-after');
    await expect(tra()(vars)).rejects.toBeTruthy();
    await expect(tra()({ ...vars, ...doi })).rejects.toThrow(/Chọn lại đúng như lần trước/);
    expect(gui('thu_chi_tra_luong_v1')).toHaveLength(1); expect(pendingKeys()).toHaveLength(1);
    await expect(tra()(vars)).resolves.toMatchObject({ voucherId: 'luong-1' });
    expect(phieuLuong).toHaveLength(1);
  });
  it('dấu của hook lập phiếu lương bản trước còn treo cho đúng nhân viên và kỳ: chặn, không gửi; kỳ khác vẫn trả được', async () => {
    seedLegacyPending({ namespace: 'salary-payout', userId: 'actor', organizationId: 'actor-scope', businessKey: `${NV}-2026-11-01` }, new Date(T0 - 10 * 60_000));
    await expect(tra()(vars)).rejects.toThrow(/đối chiếu/);
    expect(gui('thu_chi_tra_luong_v1')).toEqual([]);
    await expect(tra()({ ...vars, periodMonth: '2026-12-01' })).resolves.toMatchObject({ voucherId: 'luong-1' });
  });

  describe('nhân viên là cổ đông: ghi trước phần lợi nhuận trong phiếu lương', () => {
    const coDong: ThuChiTraLuongVars = { ...vars, profitQuote: { investmentSelected: 1_000_000, offsetSelected: 200_000 }, rentInvoiceId: 'hd-1', rentAmount: 1_000_000, rentRemaining: 600_000 };
    const baoGia = () => io.server.rpcCalls.filter(call => call.name === 'salary_profit_payout_quote_v1').map(call => call.args);
    const bienNhan = (args: Row) => ({
      quote_id: 'q-1', shareholder_id: 'sh-1', staff_id: args.p_staff_id, period_month: args.p_period_month, organization_id: 'org-a',
      investment_amount: args.p_investment_selected, advance_offset_amount: args.p_offset_selected, investment_month: 1_000_000, advance_offset_month: 200_000,
      paid_investment: 0, paid_offset: 0, settled_by_marker: false, sheet_status: 'DRAFT', expected_voucher_amount: args.p_expected_voucher_amount,
      payout_request_key: args.p_payout_idempotency_key, expires_at: '2026-12-25T04:00:00Z', voided_quote_ids: [], offset_conflict: false, needs_review_reason: null,
    });
    beforeEach(() => { io.server.rpcHandlers.salary_profit_payout_quote_v1 = args => ({ data: bienNhan(args), error: null }); });
    it('ghi trước rồi mới trả, cùng một mã yêu cầu; tổng phiếu gồm tiền phòng kẹp theo nợ còn', async () => {
      await expect(tra()(coDong)).resolves.toMatchObject({ voucherId: 'luong-1' });
      expect(io.server.rpcCalls.map(call => call.name)).toEqual(['salary_profit_payout_quote_v1', 'thu_chi_tra_luong_v1']);
      const [quote] = baoGia(), [luong] = gui('thu_chi_tra_luong_v1');
      expect(quote).toMatchObject({ p_staff_id: NV, p_period_month: '2026-11-01', p_investment_selected: 1_000_000, p_offset_selected: 200_000, p_expected_voucher_amount: 4_600_000 });
      expect(quote.p_payout_idempotency_key).toBe(luong.idempotencyKey);
      expect(quote.p_idempotency_key).not.toBe(luong.idempotencyKey);
      expect(luong).not.toHaveProperty('profitQuote');
    });
    it('bước ghi trước bị từ chối ở lần bấm đầu: chưa trả đồng nào, gỡ dấu', async () => {
      io.server.rpcHandlers.salary_profit_payout_quote_v1 = () => loiMayChu('PT409', 'SALARY_PROFIT_QUOTE_CHANGED: changed');
      await expect(tra()(coDong)).rejects.toMatchObject({ outcome: 'failure', message: expect.stringMatching(/vừa đổi/) });
      expect(phieuLuong).toEqual([]); expect(pendingKeys()).toEqual([]);
    });
    it('bước ghi trước hỏng ở lần GỬI LẠI: lần trước có thể đã trả ⇒ chưa rõ kết quả, giữ đúng mã cũ', async () => {
      io.server.failNext('thu_chi_tra_luong_v1', 'rpc', 'drop-after');
      await expect(tra()(coDong)).rejects.toMatchObject({ outcome: 'unknown' });
      const tot = io.server.rpcHandlers.salary_profit_payout_quote_v1;
      io.server.rpcHandlers.salary_profit_payout_quote_v1 = () => loiMayChu('PT409', 'SALARY_PROFIT_QUOTE_CHANGED: changed');
      await expect(tra()(coDong)).rejects.toMatchObject({ outcome: 'unknown', message: expect.stringContaining('có thể đã trả lương') });
      expect(pendingKeys()).toHaveLength(1);
      io.server.rpcHandlers.salary_profit_payout_quote_v1 = tot;
      await expect(tra()(coDong)).resolves.toMatchObject({ voucherId: 'luong-1' });
      expect(new Set(gui('thu_chi_tra_luong_v1').map(input => input.idempotencyKey)).size).toBe(1);
      expect(phieuLuong).toHaveLength(1);
    });
  });
});
