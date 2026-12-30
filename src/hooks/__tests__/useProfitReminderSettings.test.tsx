// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { focusManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeFixedFeeChecks } from '@/lib/profitReportChecks';
import { FEE_KINDS } from '../useFeeConfigMatrix';
import { useProfitReminderSettings } from '../useProfitReminderSettings';
import { useProfitReviewRates } from '../useProfitReviewRates';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));
vi.mock('../useAuth', () => ({ useAuth: () => ({ data: { id: 'actor' }, isSuccess: true }) }));
vi.mock('../useProfitFeeRates', () => ({
  useProfitFeeRates: (_month: string, _enabled: boolean, data: unknown) => ({ data, isFetching: false }),
}));

const month = '2026-12-01';
const base = [{ buildingId: 'a', feeCategory: 'rac', defaultAmount: 150_000, notApplicable: false }];
let hidden = false;
let amount = 150_000;
function response() {
  const rows = [...FEE_KINDS.map(k => k.key), 'meter', 'invoice'].map(feeCategory => ({
    buildingId: 'a', feeCategory, applicable: null, suggestedAmount: null, defaultAmount: amount,
    notApplicable: hidden, locked: false, historyIncomplete: false, ruleId: '0', version: String(amount),
    canReadLimits: true, ceilingRatioPending: false, basis: 'SUGGESTION', amount: null, dueDay: null,
  }));
  return { data: { org: 'org', month, rows, history: [], canManage: true }, error: null };
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const wrapper = ({children}: {children: ReactNode}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const source = { queryFn: async () => [] };
  const ui = renderHook(() => {
    useQuery({ ...source, queryKey: ['buildings', { includeVirtual: true }] });
    useQuery({ ...source, queryKey: ['fee-config-matrix', null] });
    useQuery({ ...source, queryKey: ['profit-close-state', 'org', month] });
    useQuery({ ...source, queryKey: ['profit-close-state', 'org', '2026-11-01'] });
    useQuery({ ...source, queryKey: ['spend-engine', 'commitments', 'org'] });
    useQuery({ ...source, queryKey: ['spend-engine', 'commitments', 'other'] });
    const rooms = useProfitReminderSettings(month, true, 'org');
    const fees = useProfitReviewRates(month, true, base, 'org', {});
    const cells = computeFixedFeeChecks({
      rows: [], buildings: [{ id: 'a' }], feeRates: fees.data, period: month,
    }).cells;
    return { rooms, fees, trash: cells.find(c => c.key === 'rac') };
  }, { wrapper });
  return { client, ...ui };
}
beforeEach(() => {
  hidden = false;
  amount = 150_000;
  rpc.mockReset().mockImplementation(async () => response());
  focusManager.setFocused(true);
});
afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
});

describe('nhắc việc theo đúng căn cứ đang xem', () => {
  it('ẩn hoặc bật lại từ tòa và đổi mức qua lưới, hai nơi xem chỉ hỏi chung một lần', async () => {
    const { client, result } = mount();
    await waitFor(() => expect(result.current.trash?.expected).toBe(150_000));
    expect(rpc).toHaveBeenCalledTimes(1);
    hidden = true;
    await act(async () => {
      await Promise.all(['buildings','fee-config-matrix'].map(key => client.invalidateQueries({ queryKey: [key] })));
    });
    await waitFor(() => expect(result.current.trash).toBeUndefined());
    expect(result.current.rooms.data?.find(f => f.feeCategory === 'rac')?.notApplicable).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(2);
    hidden = false;
    amount = 180_000;
    await act(async () => { await client.invalidateQueries({ queryKey: ['fee-config-matrix'] }); });
    await waitFor(() => expect(result.current.trash?.expected).toBe(180_000));
    expect(rpc).toHaveBeenCalledTimes(3);
  });

  it('lọc công ty, tháng và giữ kết quả cũ khi đang làm mới cùng phạm vi', async () => {
    const { client, result } = mount();
    await waitFor(() => expect(result.current.trash?.expected).toBe(150_000));
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['spend-engine','commitments','other'] });
      await client.invalidateQueries({ queryKey: ['profit-close-state','org','2026-11-01'] });
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    let finish!: () => void;
    rpc.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(response()); }));
    await act(async () => { await client.invalidateQueries({ queryKey: ['profit-close-state','org',month] }); });
    await waitFor(() => expect(result.current.fees.isFetching).toBe(true));
    expect(result.current.trash?.expected).toBe(150_000);
    expect(result.current.rooms.isLoading).toBe(false);
    amount = 170_000;
    act(() => finish());
    await waitFor(() => expect(result.current.trash?.expected).toBe(170_000));
    await act(async () => { await client.invalidateQueries({ queryKey: ['spend-engine','commitments','org'] }); });
    expect(rpc).toHaveBeenCalledTimes(3);
  });

  it('dùng một nhịp kiểm tra cho thay đổi từ máy khác, ngừng khi ẩn hoặc rời trang', async () => {
    vi.useFakeTimers();
    const { result, unmount } = mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(result.current.trash?.expected).toBe(150_000);
    amount = 160_000;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(result.current.trash?.expected).toBe(160_000);
    expect(rpc).toHaveBeenCalledTimes(2);
    focusManager.setFocused(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(rpc).toHaveBeenCalledTimes(2);
    unmount();
    focusManager.setFocused(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
