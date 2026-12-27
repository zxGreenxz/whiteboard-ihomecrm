// @vitest-environment jsdom
// Chi, Hoàn tác khi mất phản hồi (cách B). Máy chủ khoá phiếu rồi tra mã yêu cầu trong canonical_write_operations: cùng mã +
// cùng nội dung ⇒ trả kết quả cũ; cùng mã khác nội dung ⇒ 23505. Trình duyệt gửi lại đúng mã khi nội dung như lần trước;
// nội dung đổi (đổi ảnh, đổi lý do) thì đọc trạng thái phiếu. Huỷ nằm ở voucherLifecycleRecovery.
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRecordServer, pendingKeys, type FakeRecordServer } from '../../__tests__/fakeRecordServer';

const io = vi.hoisted(() => ({ server: undefined as unknown as FakeRecordServer }));
vi.mock('@tanstack/react-query', () => ({ useMutation: (config: unknown) => config, useQuery: (config: unknown) => config, useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => io.server.from(table), get rpc() { return io.server.rpc; } } }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'actor' }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-a' }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import { useThuChiChi, type ThuChiChiVars } from '../useThuChiChi';
import { useThuChiHoanTac } from '../useThuChiHoanTac';

type Row = Record<string, unknown>;
const fn = <I>(hook: () => unknown) => {
  const { result } = renderHook(hook);
  return (result.current as { mutationFn: (input: I) => Promise<unknown> }).mutationFn;
};
const voucher = () => io.server.rows.income_expenses[0] as Row;
const sent = (name: string) => io.server.rpcCalls.filter(call => call.name === name);
const keyOf = (args: Row) => String(args.p_idempotency_key ?? (args.input as Row | undefined)?.idempotencyKey);
const T0 = Date.parse('2026-11-25T03:00:00.000Z'); // bấm lại sau 26 giờ là qua ngày ở mọi múi giờ.

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  localStorage.clear();
  localStorage.setItem('ihomecrm.selectedOrganizationId', 'org-a');
  io.server = fakeRecordServer();
  io.server.rows.income_expenses = [{ id: 'v1', code: 'PC2511009', approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED', posting_mode: 'CASHBOOK', type: 'EXPENSE', approval_version: 1, posting_version: 1 }];
  // finance_v2_begin_canonical_op: (thao tác, phiếu, mã) đã xong ⇒ trả kết quả cũ; khác nội dung ⇒ 23505.
  const ops = new Map<string, { hash: string; response: Row }>();
  const canonical = (operation: string, args: Row, hashOf: Row, apply: (row: Row) => Row | { error: Row }) => {
    const id = String(args.p_voucher ?? (args.input as Row).voucherId);
    const key = `${operation}:${id}:${keyOf(args)}`;
    const hash = JSON.stringify(hashOf);
    const done = ops.get(key);
    if (done) return done.hash === hash ? { data: done.response, error: null } : { data: null, error: { code: '23505', message: 'idempotency key reused with a different payload' } };
    const outcome = apply(voucher());
    if ('error' in outcome) return { data: null, error: outcome.error };
    ops.set(key, { hash, response: outcome });
    return { data: outcome, error: null };
  };
  // thu_chi_chi_v1: phiếu chưa duyệt thì duyệt luôn trong cùng giao dịch rồi vào sổ.
  io.server.rpcHandlers.thu_chi_chi_v1 = args => canonical('chi', args, args.input as Row, row => {
    if (row.posting_status === 'POSTED') return { error: { code: '55000', message: 'Phiếu này đã chi rồi.' } };
    if (row.approval_status !== 'APPROVED') Object.assign(row, { approval_status: 'APPROVED', approval_version: Number(row.approval_version) + 1 });
    Object.assign(row, { posting_status: 'POSTED', posting_version: Number(row.posting_version) + 1 });
    return { voucherId: row.id, postingId: 'p1', approvalStatus: 'APPROVED', postingStatus: 'POSTED', approvalVersion: row.approval_version, postingVersion: row.posting_version };
  });
  // thu_chi_hoan_tac_v1: phiếu về Chưa chi (UNAPPROVED + UNPOSTED); ngày ghi do máy chủ tự lấy là hôm nay.
  io.server.rpcHandlers.thu_chi_hoan_tac_v1 = args => canonical('hoan-tac', args, args.input as Row, row => {
    if (row.posting_status !== 'POSTED') return { error: { code: '55000', message: 'Phiếu này chưa chi nên không có gì để hoàn tác.' } };
    Object.assign(row, { approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED', approval_version: Number(row.approval_version) + 1, posting_version: Number(row.posting_version) + 1 });
    return { voucherId: row.id, reversalPostingId: 'r1', approvalStatus: 'UNAPPROVED', postingStatus: 'UNPOSTED', approvalVersion: row.approval_version, postingVersion: row.posting_version };
  });
});
afterEach(() => { vi.useRealTimers(); });

describe.each([
  ['phiếu Chưa chi', { approval_status: 'UNAPPROVED', approval_version: 1 }],
  ['phiếu bản cũ đã duyệt mà chưa chi', { approval_status: 'APPROVED', approval_version: 2 }],
] as const)('Chi %s', (_ten, truoc) => {
  beforeEach(() => { Object.assign(voucher(), truoc); });
  const input: ThuChiChiVars = { voucherId: 'v1', cashbookId: 'a1', postedOn: '2026-11-25', evidenceIds: ['e1'], expectedApprovalVersion: truoc.approval_version, expectedPostingVersion: 1 };
  const chi = () => fn<ThuChiChiVars>(() => useThuChiChi());
  it('gửi đúng hình dạng hợp đồng: mã phiếu, sổ, ngày, ảnh, phiên bản, mã yêu cầu của dấu', async () => {
    await expect(chi()(input)).resolves.toMatchObject({ approvalStatus: 'APPROVED', postingStatus: 'POSTED' });
    const [{ args }] = sent('thu_chi_chi_v1');
    expect(args).toEqual({ input: { voucherId: 'v1', cashbookId: 'a1', postedOn: '2026-11-25', evidenceIds: ['e1'], expectedApprovalVersion: truoc.approval_version, expectedPostingVersion: 1, idempotencyKey: expect.any(String) } });
    expect(pendingKeys()).toEqual([]);
  });
  it('lệnh tới nhưng mất phản hồi: cùng nội dung ⇒ gửi lại cùng mã, máy chủ trả kết quả cũ', async () => {
    io.server.failNext('thu_chi_chi_v1', 'rpc', 'drop-after');
    await expect(chi()(input)).rejects.toBeTruthy();
    await expect(chi()(input)).resolves.toMatchObject({ postingStatus: 'POSTED' });
    expect(voucher().posting_version).toBe(2);
    expect(pendingKeys()).toEqual([]);
  });
  it('lệnh không tới máy chủ, lần sau đổi chứng từ (trong 2 phút): phiếu còn Chưa chi ⇒ gửi lại ngay đúng mã cũ', async () => {
    io.server.failNext('thu_chi_chi_v1', 'rpc', 'drop-before');
    await expect(chi()(input)).rejects.toBeTruthy();
    await expect(chi()({ ...input, evidenceIds: ['e2'] })).resolves.toMatchObject({ postingStatus: 'POSTED' });
    const calls = sent('thu_chi_chi_v1');
    expect(calls).toHaveLength(2); expect(keyOf(calls[1].args)).toBe(keyOf(calls[0].args));
    expect(pendingKeys()).toEqual([]);
  });
  it('lệnh tới nhưng mất phản hồi, lần sau đổi chứng từ: đọc thấy Đã chi, báo kèm mã phiếu, không gửi', async () => {
    io.server.failNext('thu_chi_chi_v1', 'rpc', 'drop-after');
    await expect(chi()(input)).rejects.toBeTruthy();
    await expect(chi()({ ...input, evidenceIds: ['e2'] })).rejects.toMatchObject({ outcome: 'failure', message: expect.stringMatching(/PC2511009.*Đã chi/) });
    expect(sent('thu_chi_chi_v1')).toHaveLength(1);
    expect(pendingKeys()).toEqual([]);
  });
});

describe('Hoàn tác', () => {
  beforeEach(() => { Object.assign(voucher(), { approval_status: 'APPROVED', posting_status: 'POSTED', approval_version: 2, posting_version: 2 }); });
  const reverse = () => fn<{ voucherId: string; reason: string }>(() => useThuChiHoanTac());
  it('lệnh tới nhưng mất phản hồi, bấm lại hôm sau cùng lý do: ngày ghi do máy chủ lấy nên nội dung vẫn là một ⇒ gửi lại đúng mã cũ, nhận kết quả cũ, chỉ hoàn tác một lần', async () => {
    io.server.failNext('thu_chi_hoan_tac_v1', 'rpc', 'drop-after');
    await expect(reverse()({ voucherId: 'v1', reason: 'Chi nhầm sổ' })).rejects.toBeTruthy();
    vi.setSystemTime(T0 + 26 * 60 * 60_000);
    await expect(reverse()({ voucherId: 'v1', reason: 'Chi nhầm sổ' })).resolves.toMatchObject({ postingStatus: 'UNPOSTED', postingVersion: 3 });
    const calls = sent('thu_chi_hoan_tac_v1');
    expect(calls).toHaveLength(2); expect(calls[1].args).toEqual(calls[0].args);
    expect(voucher()).toMatchObject({ approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED', posting_version: 3 });
    expect(pendingKeys()).toEqual([]);
  });
  it('lệnh tới nhưng mất phản hồi, lần sau đổi lý do: đọc thấy phiếu đã về Chưa chi ⇒ báo, không gửi', async () => {
    io.server.failNext('thu_chi_hoan_tac_v1', 'rpc', 'drop-after');
    await expect(reverse()({ voucherId: 'v1', reason: 'Chi nhầm sổ' })).rejects.toBeTruthy();
    await expect(reverse()({ voucherId: 'v1', reason: 'Chi nhầm số tiền' })).rejects.toMatchObject({ outcome: 'failure', message: expect.stringMatching(/PC2511009.*Chưa chi/) });
    expect(sent('thu_chi_hoan_tac_v1')).toHaveLength(1);
    expect(pendingKeys()).toEqual([]);
  });
  it('lệnh không tới máy chủ, lần sau đổi lý do: phiếu vẫn Đã chi ⇒ gửi lại đúng mã cũ với lý do mới', async () => {
    io.server.failNext('thu_chi_hoan_tac_v1', 'rpc', 'drop-before');
    await expect(reverse()({ voucherId: 'v1', reason: 'Chi nhầm sổ' })).rejects.toBeTruthy();
    await expect(reverse()({ voucherId: 'v1', reason: 'Chi nhầm số tiền' })).resolves.toMatchObject({ postingStatus: 'UNPOSTED' });
    const calls = sent('thu_chi_hoan_tac_v1');
    expect(calls).toHaveLength(2); expect(keyOf(calls[1].args)).toBe(keyOf(calls[0].args));
    expect(calls[1].args.input).toMatchObject({ reason: 'Chi nhầm số tiền' });
    expect(pendingKeys()).toEqual([]);
  });
  it('lý do trống hoặc dưới 8 ký tự: từ chối, chưa gửi, chưa ghi dấu', async () => {
    for (const reason of ['', 'Sai sổ']) await expect(reverse()({ voucherId: 'v1', reason })).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining('ít nhất 8 ký tự') });
    expect(sent('thu_chi_hoan_tac_v1')).toHaveLength(0); expect(pendingKeys()).toEqual([]);
  });
});
