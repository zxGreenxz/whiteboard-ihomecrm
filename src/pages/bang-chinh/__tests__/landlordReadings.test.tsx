// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FINANCE_SYNC_ENTRIES } from '@/hooks/realtime/finance';
import { useSetForfeitVoucherKqkd } from '@/hooks/income-expenses/forfeitKqkd';
import { useLandlordIhomeProfit, useLandlordOperations } from '@/hooks/useLandlordSettlement';
import { useLockedProfitSplit } from '@/hooks/useLockedProfitSplit';
import { compactAmount } from '@/lib/amountDisplay';
import CashbooksMobilePage from '@/pages/settings/finance/CashbooksMobilePage';
import { FUND_READINGS } from '../fundReadings';
import { useBoardChanges } from '../useBoardChanges';
import { cashModel } from '../fundMetrics';
import { QuickNumbers } from '../QuickList';
import { TILE_CATALOG } from '../tileCatalog';

const source = vi.hoisted(() => ({
  building: '11111111-1111-4111-8111-111111111111',
  held: '22222222-2222-4222-8222-222222222222',
  company: '33333333-3333-4333-8333-333333333333',
  user: 'người xem',
  rpc: vi.fn(),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: source.rpc, from: vi.fn() } }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: source.company }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: source.user } }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: [{ id: source.building, name: 'Toà A' }], refetch: vi.fn() }) }));
vi.mock('@/hooks/useAccounts', () => ({ useAccountsWithBalance: () => ({ data: { data: [
  { id: source.held, name: 'Sổ A', balance_visible: true, current_amount: 85_000_000 },
  { id: source.company, name: 'Sổ B', balance_visible: true, current_amount: 15_000_000 },
], totalCount: 2 }, isSuccess: true, dataUpdatedAt: 1 }) }));
vi.mock('../readingParts', async original => ({
  ...await original<typeof import('../readingParts')>(),
  useSeesEveryBook: () => false,
  useFeeSlots: () => ({ queries: [], ids: [] }), useMaintenance: () => ({ query: {} }),
}));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: {} }) }));
vi.mock('@/hooks/income-expenses/queries', () => ({ useIncomeExpenseStats: () => ({}) }));
vi.mock('@/hooks/useCanManageReceivingCashbooks', () => ({ useCanManageReceivingCashbooks: () => ({ allowed: false }) }));
vi.mock('@/hooks/useCashbookClosing', () => ({
  useCashbookCloseConfirmers: () => ({}), useCashbookClosingDeepLink: () => null, useCashbookClosings: () => ({ data: { pending: [] } }),
}));
vi.mock('@/components/cashbooks/CashbookClosingInbox', () => ({ default: () => null }));
vi.mock('@/components/cashbooks/CashbookYearEndClosing', () => ({ default: () => null }));
vi.mock('@/components/cashbooks/CashbookForm', () => ({ default: () => null }));
vi.mock('@/components/cashbooks/CloseCashbookDialog', () => ({ default: () => null }));
vi.mock('@/components/cashbooks/ReopenCashbookDialog', () => ({ default: () => null }));

const scope = { organizationId: source.company, month: '2026-12', buildings: [{ id: source.building, name: 'Toà A', hasElevator: true }],
  selectedIds: [], scopeIds: [source.building], today: '2026-12-26' };
let client: QueryClient;
let profit: number;
let fail: boolean;
let failTotal: boolean;
let offline: boolean;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
const calls = (rpc: string) => source.rpc.mock.calls.filter(([name]) => name === rpc).map(([, args]) => args);
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  profit = 100_000_000;
  fail = false;
  failTotal = false;
  offline = false;
  source.user = 'người xem';
  source.rpc.mockImplementation(async (name: string, args: { p_from: string }) => {
    const building_id = source.building, building_name = 'Toà A';
    if (name === 'set_forfeit_voucher_kqkd_v1') return { data: { id: source.held, changed: true, business_result_accounting: true } };
    if (offline && ((failTotal && name === 'fa_monthly_pnl_accrual') || (fail && name === 'landlord_ihome_profit_v1'))) {
      await Promise.resolve();
      onlineManager.setOnline(false);
      return { data: null, error: new Error('Mất mạng trong khi tải') };
    }
    if (name === 'fa_monthly_pnl_accrual' && failTotal) return { data: null, error: new Error('Mất mạng khi đọc tổng') };
    if (name === 'fa_monthly_pnl_accrual') return { data: [{ building_id, building_name, revenue: profit, expense: 0, net: profit, is_virtual: false }] };
    if (fail) return { data: null, error: new Error('Tạm mất mạng') };
    if (name === 'landlord_ihome_profit_v1') return { data: [{ building_id, period_month: args.p_from, profit, status: 'OPEN',
      manager_share: profit * 0.15, landlord_share: profit * 0.85 }] };
    if (name === 'landlord_operations_list_v1') return { data: { can_manage: true, candidate_buildings: [], operations: [{
      building_id, building_name, landlord_name: 'Chủ A', organization_id: source.company, is_active: true, manager_percent: 15,
      effective_from: '2026-01-01', landlord_account_ids: [source.held],
    }] } };
    throw new Error('RPC ngoài dự kiến ' + name);
  });
});
afterEach(() => { cleanup(); client.clear(); onlineManager.setOnline(true); source.rpc.mockReset(); vi.restoreAllMocks(); });

it('kho phiên cũ bỏ tin chưa xem khi tách quỹ, tải lại vẫn so được đúng hai mốc mới', () => {
  const tile = 'tien-quy';
  const key = 'bang-chinh:moc:cua-toi';
  const notice = { key: 'cũ', tileId: tile, at: 2, since: 1, kind: 'money', unit: '', from: 95, to: 100, text: 'Cũ', refs: [], seen: false };
  sessionStorage.setItem(key, JSON.stringify({
    marks: { [tile]: { at: 2, value: 100, partial: false, rows: {} } },
    changes: { [tile]: [notice], 'loi-nhuan': [{ ...notice, tileId: 'loi-nhuan' }] },
  }));
  const model = (balance: number) => cashModel([
    { id: 'a', name: 'Quỹ A', holder: '', balance },
    { id: 'b', name: 'Quỹ B', holder: '', balance: 85, landlordBuilding: 'Toà B' },
  ], null);
  const mount = () => renderHook(() => useBoardChanges('cua-toi', source.company), { wrapper });
  const first = mount();
  expect(first.result.current.changesOf(tile)).toEqual([notice]);
  act(() => first.result.current.report(tile, model(15), 3));
  expect(first.result.current.changesOf(tile)).toEqual([]);
  expect(first.result.current.changesOf('loi-nhuan')).toHaveLength(1);
  first.unmount();
  const next = mount();
  expect(next.result.current.changesOf(tile)).toEqual([]);
  act(() => next.result.current.report(tile, model(20), 4));
  expect(next.result.current.changesOf(tile)).toMatchObject([{ from: 15, to: 20 }]);
  sessionStorage.removeItem(key);
});

it.each(['tổng', 'chủ nhà'])('lợi nhuận giữ nguyên cả hai số khi làm mới lỗi phần %s', async broken => {
  const { result, rerender } = renderHook(month => FUND_READINGS['loi-nhuan']({ ...scope, month }), { wrapper, initialProps: scope.month });
  await waitFor(() => expect(result.current.model).toMatchObject({ value: 15_000_000, landlord: { value: 85_000_000 } }));
  const { model, updatedAt } = result.current;
  profit = 110_000_000;
  fail = broken === 'chủ nhà';
  failTotal = broken === 'tổng';
  await act(async () => { await client.invalidateQueries(); });
  await waitFor(() => expect(result.current).toMatchObject({ stale: true, error: null, updatedAt }));
  expect(result.current.model).toEqual(model);
  expect(calls('fa_monthly_pnl_accrual')).toHaveLength(2);
  expect(calls('landlord_ihome_profit_v1')).toHaveLength(2);
  fail = failTotal = false;
  act(() => result.current.retry());
  await waitFor(() => expect(result.current).toMatchObject({ stale: false, model: { value: 16_500_000, landlord: { value: 93_500_000 } } }));
  fail = true;
  rerender('2026-11');
  await waitFor(() => expect(result.current).toMatchObject({ model: null, error: 'Chưa tách được tiền chủ nhà' }));
});

it.each(['tổng', 'chủ nhà'])('mất mạng khi tải %s chỉ ghi một thay đổi sau khi có mạng lại', async broken => {
  client.setDefaultOptions({ queries: { retry: 1, retryDelay: 50 } });
  const values = new Set<number>();
  const { result } = renderHook(() => {
    const reading = FUND_READINGS['loi-nhuan'](scope);
    if (!reading.stale && !reading.refreshing && reading.model) values.add(reading.model.value);
    return reading;
  }, { wrapper });
  await waitFor(() => expect(result.current.model?.value).toBe(15_000_000));
  const { model, updatedAt } = result.current;
  profit = 110_000_000;
  offline = true;
  fail = broken === 'chủ nhà';
  failTotal = broken === 'tổng';
  act(() => { void client.invalidateQueries(); });
  await waitFor(() => {
    expect(client.getQueryCache().findAll({ fetchStatus: 'paused' })).toHaveLength(1);
    expect(result.current).toMatchObject({ stale: true, refreshing: false, error: null, updatedAt, model });
  });
  expect([...values]).toEqual([15_000_000]);
  fail = failTotal = offline = false;
  act(() => onlineManager.setOnline(true));
  await waitFor(() => expect(result.current).toMatchObject({
    stale: false, refreshing: false, model: { value: 16_500_000, landlord: { value: 93_500_000 } },
  }));
  expect([...values]).toEqual([15_000_000, 16_500_000]);
});

it('quay lại sau hơn một phút giữ cả hai số lần đọc đủ, không dùng mốc khác người, công ty hay toà', async () => {
  const mount = (view = scope) => renderHook(() => FUND_READINGS['loi-nhuan'](view), { wrapper });
  const first = mount();
  await waitFor(() => expect(first.result.current.model?.value).toBe(15_000_000));
  const { model, updatedAt } = first.result.current;
  first.unmount();
  const now = Date.now() + 61_000;
  vi.spyOn(Date, 'now').mockReturnValue(now);
  profit = 110_000_000;
  fail = true;
  const back = mount();
  expect(back.result.current).toMatchObject({ refreshing: true, model, updatedAt });
  await waitFor(() => expect(back.result.current).toMatchObject({ stale: true, model, updatedAt }));
  back.unmount();
  onlineManager.setOnline(false);
  const paused = mount();
  expect(paused.result.current).toMatchObject({ stale: true, model, updatedAt });
  paused.unmount();
  for (const view of [{ ...scope, organizationId: 'công ty khác' }, { ...scope, scopeIds: ['toà khác'] }]) {
    const other = mount(view);
    expect(other.result.current.model).toBeNull();
    other.unmount();
  }
  source.user = 'người khác';
  expect(mount().result.current.model).toBeNull();
});

it('đổi hạch toán phiếu bỏ cọc làm mới cả hai nguồn lợi nhuận', async () => {
  const { result } = renderHook(() => ({ reading: FUND_READINGS['loi-nhuan'](scope), update: useSetForfeitVoucherKqkd() }), { wrapper });
  await waitFor(() => expect(result.current.reading.model?.value).toBe(15_000_000));
  profit = 110_000_000;
  await act(async () => { await result.current.update.mutateAsync({ voucherId: source.held, kqkd: true, reason: 'Ghi nhận đúng doanh thu' }); });
  await waitFor(() => expect(result.current.reading.model).toMatchObject({ value: 16_500_000, landlord: { value: 93_500_000 } }));
  expect(calls('landlord_ihome_profit_v1')).toHaveLength(2);
});

it.each(['loi-nhuan', 'tien-quy'] as const)('%s chỉ giải thích phần chủ nhà khi đã tách', async id => {
  const { result } = renderHook(() => FUND_READINGS[id](scope), { wrapper });
  await waitFor(() => expect(result.current.model?.landlord).toBeDefined());
  const model = result.current.model!;
  const view = render(<QuickNumbers tileId={id} model={model} />);
  expect(view.container.querySelector('.bc-q-meaning')?.textContent).toContain('chủ nhà');
  view.rerender(<QuickNumbers tileId={id} model={{ ...model, landlord: undefined }} />);
  expect(view.container.querySelector('.bc-q-meaning')?.textContent).not.toContain('chủ nhà');
  expect(TILE_CATALOG[id].brief).not.toMatch(/công ty|chủ nhà/);
});

it('phiếu thay đổi làm mới cả tổng và phần chủ nhà của cùng toà', async () => {
  const { result } = renderHook(() => FUND_READINGS['loi-nhuan'](scope), { wrapper });
  await waitFor(() => expect(result.current.model?.value).toBe(15_000_000));
  profit = 110_000_000;
  const keys = FINANCE_SYNC_ENTRIES.find(entry => entry.table === 'income_expenses')!.keys;
  await act(async () => { await Promise.all(keys.map(queryKey => client.invalidateQueries({ queryKey }))); });
  await waitFor(() => expect(result.current.model).toMatchObject({ value: 16_500_000, landlord: { value: 93_500_000 } }));
  expect(calls('fa_monthly_pnl_accrual')).toHaveLength(2);
  expect(calls('landlord_ihome_profit_v1')).toHaveLength(2);
});

it.each(['tien-quy', 'loi-nhuan'] as const)('%s báo rõ khi chưa có dữ liệu, giữ số cũ khi làm mới lỗi', async id => {
  fail = true;
  const { result } = renderHook(() => FUND_READINGS[id](scope), { wrapper });
  await waitFor(() => expect(result.current).toMatchObject({ model: null, error: 'Chưa tách được tiền chủ nhà' }));
  fail = false;
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.model).toMatchObject({ value: 15_000_000, landlord: { value: 85_000_000 } }));
  if (id === 'tien-quy') expect(result.current.model?.rows.find(r => r.group === 'landlord')?.detail).toBe('Toà A');
  fail = true;
  await act(async () => { await client.invalidateQueries({ queryKey: ['landlord-settlement'] }); });
  await waitFor(() => expect(result.current).toMatchObject({ stale: true, error: null, model: { value: 15_000_000 } }));
});

it('đọc đủ ba đoạn cho 49 tháng, giữ cả ba kết quả', async () => {
  const { result } = renderHook(() => useLandlordIhomeProfit('2022-12-01', '2026-12-01'), { wrapper });
  await waitFor(() => expect(result.current.data?.map(row => row.period_month)).toEqual(['2022-12-01', '2024-12-01', '2026-12-01']));
  expect(calls('landlord_ihome_profit_v1')).toEqual([
    { p_from: '2022-12-01', p_to: '2024-11-01' }, { p_from: '2024-12-01', p_to: '2026-11-01' },
    { p_from: '2026-12-01', p_to: '2026-12-01' },
  ]);
});

it('trang Sổ quỹ điện thoại tách đúng các mã sổ chủ nhà và giữ tổng', async () => {
  render(<MemoryRouter><CashbooksMobilePage /></MemoryRouter>, { wrapper });
  const operations = renderHook(() => useLandlordOperations(), { wrapper });
  const amount = async (label: string) => (await screen.findByText(label)).nextElementSibling?.textContent;
  expect(await amount('Tiền công ty')).toBe(compactAmount(15_000_000) + '₫');
  expect(await amount('Giữ hộ chủ nhà')).toBe(compactAmount(85_000_000) + '₫');
  expect(await amount('Tổng mọi sổ')).toBe(compactAmount(100_000_000) + '₫');
  fail = true;
  await act(async () => { await client.invalidateQueries(); });
  await waitFor(() => expect(operations.result.current.isError).toBe(true));
  expect(await amount('Giữ hộ chủ nhà')).toBe(compactAmount(85_000_000) + '₫');
  expect(screen.queryByText('Chưa tách được tiền chủ nhà')).toBeNull();
});

it('lợi nhuận đã khoá chỉ báo lỗi tách khi chưa từng có dữ liệu', async () => {
  fail = true;
  const shares = renderHook(() => useLandlordIhomeProfit('2026-12-01', '2026-12-01'), { wrapper });
  const { result } = renderHook(() => useLockedProfitSplit([{
    building_id: source.building, period_month: '2026-12-01', status: 'LOCKED', management_salary: 0,
    adjusted_profit: profit, unallocated_profit: profit, unallocated_disposition: 'RETAINED_EARNINGS',
  }]), { wrapper });
  await waitFor(() => expect(result.current.splitMessage).toBe('Chưa tách được tiền chủ nhà'));
  fail = false;
  await act(async () => { await client.invalidateQueries(); });
  await waitFor(() => expect(result.current.lockedSplit.heldForLandlord).toBe(85_000_000));
  fail = true;
  await act(async () => { await client.invalidateQueries(); });
  await waitFor(() => expect(shares.result.current.isError).toBe(true));
  expect(result.current).toMatchObject({ splitMessage: null, lockedSplit: { retained: 15_000_000, heldForLandlord: 85_000_000 } });
});
