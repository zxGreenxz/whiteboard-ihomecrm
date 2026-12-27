// @vitest-environment jsdom
// Hook hỏi nút và phép làm mới, chạy trên QueryClient thật: chia lượt 200 phiếu, một bộ phiếu một khoá, thao tác tiền xong thì
// nút được hỏi lại cùng lúc với danh sách.
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({ luot: [] as string[][], loi: null as unknown }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: async (ten: string, args: { p_ids: string[] }) => {
    if (ten !== 'thu_chi_thao_tac_v1') throw new Error(`Gọi nhầm hàm ${ten}`);
    io.luot.push(args.p_ids);
    if (io.loi) return { data: null, error: io.loi };
    const nut = (voucherId: string) => ({ voucherId, state: 'CHUA_CHI', pay: { allowed: true }, undo: { allowed: false }, cancel: { allowed: true }, warnings: [] });
    return { data: args.p_ids.filter(id => id !== 'khong-thay').map(nut), error: null };
  },
} }));

import { lamMoiThuChi } from '../lamMoi';
import { useThuChiNut } from '../useThuChiNut';

let client: QueryClient;
const boc = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
const hoi = (ids: string[]) => renderHook(({ ds }) => useThuChiNut(ds), { wrapper: boc, initialProps: { ds: ids } });
beforeEach(() => { io.luot = []; io.loi = null; client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); });
afterEach(() => { cleanup(); client.clear(); });

describe('useThuChiNut', () => {
  it('chưa có phiếu nào: không hỏi máy chủ', () => {
    const { result } = hoi([]);
    expect(result.current.fetchStatus).toBe('idle'); expect(io.luot).toEqual([]);
  });
  it('bỏ mã trùng và mã rỗng; phiếu không được xem thì vắng mặt trong kết quả', async () => {
    const { result } = hoi(['v2', 'khong-thay', 'v1', '', 'v2']);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(io.luot).toEqual([['khong-thay', 'v1', 'v2']]);
    expect(Object.keys(result.current.data ?? {})).toEqual(['v1', 'v2']);
    expect(result.current.data?.v1).toMatchObject({ state: 'CHUA_CHI', pay: { allowed: true }, undo: { allowed: false } });
  });
  it('cùng các phiếu, thứ tự khác: dùng lại kết quả, không hỏi lần hai', async () => {
    const { result, rerender } = hoi(['v1', 'v2']);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    rerender({ ds: ['v2', 'v1'] });
    expect(result.current.data?.v2).toBeDefined(); expect(io.luot).toHaveLength(1);
  });
  it('hơn 200 phiếu: chia lượt, ghép đủ kết quả', async () => {
    const ids = Array.from({ length: 450 }, (_, index) => `p${String(index).padStart(3, '0')}`);
    const { result } = hoi(ids);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(io.luot.map(luot => luot.length)).toEqual([200, 200, 50]);
    expect(Object.keys(result.current.data ?? {})).toHaveLength(450);
  });
  it('hỏi hỏng: báo lỗi, không bịa nút', async () => {
    io.loi = { code: '42501', message: 'Bạn không có quyền xem các phiếu này.' };
    const { result } = hoi(['v1']);
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect(result.current.error).toMatchObject({ message: 'Bạn không có quyền xem các phiếu này.' });
  });
  it('sau một thao tác tiền, nút đang hiện được hỏi lại ngay', async () => {
    const { result } = hoi(['v1']);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    act(() => lamMoiThuChi(client));
    await waitFor(() => expect(io.luot).toHaveLength(2));
  });
});

describe('lamMoiThuChi', () => {
  const cu = (khoa: readonly unknown[]) => client.getQueryState(khoa)?.isInvalidated;
  it('mọi chỗ đọc tiền của phiếu đều được đánh dấu cũ: danh sách, sổ quỹ, lương, hoa hồng, phí kỳ, quyết toán, hoá đơn, bàn giao', () => {
    const khoa = [
      ['income-expenses', 'org'], ['income-expense', 'v1'], ['income-expense-batches'], ['voucher-with-batch', 'v1'], ['thu-chi-nut', 'v1'], ['voucher-change-log', 'v1'],
      ['accounts-with-balance'], ['cash-flow-by-day'],
      ['manager-salary', '2026-11-01'], ['salary-pending-payouts'], ['manager-salary-payouts'],
      ['commission-interventions'], ['contract-commission-followups'], ['existing-commission-vouchers'], ['commission-voucher-facts', 'v1'],
      ['room-transfer-electric', 'toa', 'hop-dong'], ['period-fee-status'], ['invoices'], ['invoice', 'hd'], ['invoice-history', 'hd'], ['payments'], ['unpaid-invoices'],
      ['contract-settlement', 'lifecycle'], ['contract-settlement', 'vouchers'], ['termination-refund-facts', 'v1'], ['pending-terminations'],
      ['reservation-settlements'], ['deposit-dashboard'], ['deposit-breakdown'], ['cash-handovers'], ['handover-vouchers', 'bg'],
      ['profit-ledger'], ['shared-fund'], ['monthly-building-profit'], ['settlement-report'],
    ];
    for (const key of khoa) client.setQueryData(key, 1);
    lamMoiThuChi(client);
    expect(khoa.filter(key => !cu(key))).toEqual([]);
  });
  it('phiếu bỏ cọc của thanh lý kéo theo hoá đơn: danh sách và tổng hoá đơn, lần thu, bảng tổng quan, báo cáo đều cũ', () => {
    const khoa = [
      'invoices-legacy', 'invoice-vouchers', 'invoice-statistics', 'invoice-totals-by-ids', 'first-invoice-details', 'profit-report-invoices', 'invoice-collectors',
      'ie-related-invoice', 'room-latest-invoice', 'payments-summary', 'invoice-payments-summary', 'dashboard-summary', 'dashboard-alerts', 'recent-activities',
      'reports', 'profit-verification', 'income-expense-revisions',
      'contract-exit-cases', 'contract-exit-case', 'contracts', 'contract-history', 'contract-termination-info',
      'rooms', 'phong-trong', 'sale-room-inventory', 'contract-meter-boundaries', 'compute-previous-debt', 'contract-deposit-vouchers',
    ].map(ten => [ten]);
    for (const key of khoa) client.setQueryData(key, 1);
    lamMoiThuChi(client);
    expect(khoa.filter(key => !cu(key))).toEqual([]);
  });
  it('không đụng thứ không đổi theo phiếu: cấu hình, công việc, nhóm quyết toán không đọc phiếu', () => {
    const khoa = [['finance-v2-routes'], ['jobs'], ['services'], ['my-permissions'], ['contract-settlement', 'org-of-buildings']];
    for (const key of khoa) client.setQueryData(key, 1);
    lamMoiThuChi(client);
    expect(khoa.filter(cu)).toEqual([]);
  });
});
