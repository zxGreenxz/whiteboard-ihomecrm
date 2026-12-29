// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NO_BUILDING_ID } from '@/lib/profitReportScope';
import { useProfitIncomeReview } from '../useProfitIncomeReview';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(), from: vi.fn(), buildings: vi.fn(), pending: vi.fn(), notes: vi.fn(), meters: vi.fn(),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc, from: mocks.from } }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org' }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ isSuccess: true, data: { id: 'actor' } }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: mocks.buildings }));
vi.mock('@/hooks/useProfitPendingReturns', () => ({ useProfitPendingReturns: mocks.pending }));
vi.mock('@/hooks/reports/realEstateReports', () => ({ useVacantRoomNotes: mocks.notes }));
vi.mock('@/hooks/useBangChinhFund', () => ({ useMonthMeters: mocks.meters }));

const args = { enabled: true, organizationId: 'org', period: '2024-02-01', buildingIds: ['a', 'a', NO_BUILDING_ID] };
const scope = { organization_id: 'org', building_id: 'a' };
const room = { ...scope, id: 'r', name: 'Phòng A', contracts: [{
  id: 'c', status: 'ACTIVE', signed_date: '2023-12-01', start_date: '2024-01-01', start_billing_date: null,
  end_date: '2024-03-31', actual_end_date: null, expected_move_out_date: null, rent_price: 100, contract_terminations: [],
}] };
const invoice = { ...scope, id: 'bill', room_id: 'r', contract_id: 'c', billing_month: '2024-02',
  kind: 'MONTHLY', status: 'PARTIAL_PAID', paid_amount: 10, total_amount: 100, remaining_amount: 90,
  adjustment_review_status: 'PENDING', invoice_items: [] };
const overlap = { ...scope, id: 'first', contract_id: 'c', billing_month: '2024-01',
  invoice_items: [{ type: 'RENT', from_date: '2024-01-15', to_date: '2024-02-29' }] };
const query = (data: unknown) => ({ data, isSuccess: true, refetch: vi.fn() });
const view = (...building_ids: string[]) => ({ view: { org_wide: false, building_ids } });
const rows: Record<string, unknown[]> = {};
const calls: { source: string; ops: unknown[][] }[] = [];

function mount(options = args) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return renderHook(props => useProfitIncomeReview(props), {
    initialProps: options, wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockResolvedValue({ data: { __superadmin: true }, error: null });
  mocks.buildings.mockReturnValue(query([
    { id: 'a', organization_id: 'org' }, { id: 'b', organization_id: 'org' },
    { id: 'foreign', organization_id: 'other' }, { id: 'virtual', organization_id: 'org', is_virtual: true },
  ]));
  mocks.pending.mockReturnValue(query(new Map()));
  mocks.notes.mockReturnValue(query(new Map()));
  mocks.meters.mockReturnValue(query({ meters: [], readings: [] }));
  calls.length = 0;
  rows.rooms = [room];
  rows.month = [invoice];
  rows.overlap = [overlap];
  mocks.from.mockImplementation((table: string) => {
    const ops: unknown[][] = [];
    let source = table;
    let from = 0;
    const builder = {
      select(fields: string) {
        if (table === 'invoices') source = fields.includes('invoice_items!inner') ? 'overlap' : 'month';
        calls.push({ source, ops });
        ops.push(['select', fields]);
        return this;
      },
      eq(...values: unknown[]) { ops.push(['eq', ...values]); return this; },
      neq(...values: unknown[]) { ops.push(['neq', ...values]); return this; },
      in(...values: unknown[]) { ops.push(['in', ...values]); return this; },
      is(...values: unknown[]) { ops.push(['is', ...values]); return this; },
      lte(...values: unknown[]) { ops.push(['lte', ...values]); return this; },
      gte(...values: unknown[]) { ops.push(['gte', ...values]); return this; },
      or(...values: unknown[]) { ops.push(['or', ...values]); return this; },
      order(...values: unknown[]) { ops.push(['order', ...values]); return this; },
      range(start: number) { from = start; return this; },
      abortSignal() {
        const result = rows[source];
        return Promise.resolve({ data: result.slice(from, from + 1), count: result.length, error: null });
      },
    };
    return builder;
  });
});
afterEach(cleanup);

it('chỉ đọc đúng công ty, toà, tháng và các dòng RENT giao kỳ, đọc đủ trang', async () => {
  rows.month.push({ ...invoice, id: 'second', adjustment_review_status: 'NONE' });
  const { result } = mount();
  expect(result.current.isLoading).toBe(true);
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.errors).toEqual([]);
  expect(result.current.issues.map(i => [i.kind, i.invoiceId])).toEqual([
    ['debt', 'bill'], ['adjustment', 'bill'], ['debt', 'second'],
  ]);
  expect(mocks.rpc).toHaveBeenCalledWith('get_my_permissions_v2', { p_org: 'org' });
  expect(mocks.pending).toHaveBeenLastCalledWith('org', ['a']);
  expect(mocks.notes).toHaveBeenLastCalledWith(['a'], '2024-02-29', true, { includeEndedContracts: true });
  expect(mocks.meters).toHaveBeenLastCalledWith('org', ['a'], '2024-02');
  for (const { source, ops } of calls) {
    expect(ops).toContainEqual(['eq', 'organization_id', 'org']);
    expect(ops).toContainEqual(['in', 'building_id', ['a']]);
    expect(ops).toContainEqual(['is', 'deleted_at', null]);
    expect(ops).toContainEqual(['order', 'id']);
    if (source === 'rooms') {
      expect(ops).toContainEqual(['is', 'contracts.deleted_at', null]);
      continue;
    }
    expect(ops).toContainEqual(['neq', 'status', 'CANCELLED']);
    expect(ops).toContainEqual(['eq', 'invoice_items.type', 'RENT']);
    expect(ops).toContainEqual([source === 'month' ? 'eq' : 'neq', 'billing_month', '2024-02']);
    if (source === 'overlap') {
      expect(ops).toContainEqual(['lte', 'invoice_items.from_date', '2024-02-29']);
      expect(ops).toContainEqual(['gte', 'invoice_items.to_date', '2024-02-01']);
    }
  }
});

it.each([{ enabled: false }, { period: '2024-13-01' }, { period: '2024-01-15' }, { organizationId: 'other' },
  { buildingIds: [] }, { buildingIds: [NO_BUILDING_ID] }])('không đọc hay làm mới ngoài phạm vi %o', patch => {
  const { result } = mount({ ...args, ...patch });
  act(() => result.current.refresh());
  expect(result.current.issues).toEqual([]);
  expect(result.current.isLoading).toBe(false);
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.from).not.toHaveBeenCalled();
  expect(mocks.buildings).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
  expect(mocks.pending).toHaveBeenLastCalledWith(null, []);
  expect(mocks.notes).toHaveBeenLastCalledWith([], expect.any(String), false, expect.anything());
  expect(mocks.notes.mock.results[0].value.refetch).not.toHaveBeenCalled();
  expect(mocks.meters).toHaveBeenLastCalledWith('', [], expect.any(String));
});

it('tách quyền từng nguồn theo toà, không suy thiếu tiền thuê từ quyền hoá đơn không rõ', async () => {
  mocks.rpc.mockResolvedValue({ data: {
    buildings: view('a', 'b', 'foreign', 'virtual'), rooms: view('a'), contracts: view('a'), invoices: { view: true },
    meters: view('b'), meter_readings: view('b'),
  }, error: null });
  mocks.meters.mockReturnValue(query({ meters: ['a', 'b'].map(id =>
    ({ id, buildingId: id, roomId: null, type: 'WATER' })), readings: [] }));
  const { result } = mount({ ...args, buildingIds: ['a', 'b', 'foreign', 'virtual'] });
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(calls.map(c => c.source)).toEqual(['rooms']);
  expect(mocks.notes).toHaveBeenLastCalledWith([], '2024-02-29', false, expect.anything());
  expect(mocks.meters).toHaveBeenLastCalledWith('org', ['b'], '2024-02');
  expect(mocks.pending).toHaveBeenLastCalledWith('org', ['a']);
  expect(result.current.issues).toMatchObject([{ kind: 'meter', buildingId: 'b' }]);
  expect(result.current.errors.join(' ')).toMatch(/chưa xác định tiền thuê/i);
});

it('mất quyền không dùng dữ liệu cũ, tài khoản chỉ xem hoá đơn không thấy thông tin hợp đồng hay tên phòng', async () => {
  const { result, rerender } = mount();
  await waitFor(() => expect(result.current.issues[0]?.roomName).toBe('Phòng A'));
  mocks.rpc.mockResolvedValue({ data: { buildings: view('a'), invoices: view('a') }, error: null });
  act(() => result.current.refresh());
  await waitFor(() => expect(result.current.errors.join(' ')).toContain('Thiếu quyền xem phòng'));
  expect(result.current.issues.map(i => i.kind)).toEqual(['debt', 'adjustment']);
  expect(result.current.issues[0]).not.toHaveProperty('roomName');
  expect(result.current.issues[0]).not.toHaveProperty('contractId');
  rerender({ ...args, enabled: false });
  expect(result.current).toMatchObject({ isLoading: false, issues: [], errors: [] });
});

it('làm mới các nguồn được phép, trả lỗi riêng khi không tải được khoảng liên kỳ', async () => {
  rows.overlap = [];
  const { result } = mount();
  await waitFor(() => expect(result.current.issues.some(i => i.kind === 'rent')).toBe(true));
  rows.overlap = [{ ...overlap, invoice_items: null }];
  act(() => result.current.refresh());
  await waitFor(() => expect(result.current.errors.join(' ')).toContain('liên kỳ'));
  expect(result.current.issues.map(i => i.kind)).toEqual(['debt', 'adjustment']);
  for (const mock of [mocks.pending, mocks.notes, mocks.meters, mocks.buildings]) {
    expect(mock.mock.results[0].value.refetch).toHaveBeenCalledTimes(1);
  }
  rows.overlap = [overlap];
  act(() => result.current.refresh());
  await waitFor(() => expect(result.current.errors).toEqual([]));
  expect(result.current.issues.map(i => i.kind)).toEqual(['debt', 'adjustment']);
});

it.each([
  { billing_month: '2024-01' }, { building_id: 'b' }, { remaining_amount: '' }, { invoice_items: null },
])('dừng rà tiền thuê nếu hoá đơn sai kỳ, sai toà hoặc thiếu dữ liệu %o', async patch => {
  rows.month = [{ ...invoice, ...patch }];
  rows.overlap = [];
  const { result } = mount();
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.errors).toEqual(['Chưa tải đủ hoá đơn trong kỳ.']);
  expect(result.current.issues).toEqual([]);
});

it('không dùng phạm vi tạm khi đổi công ty hoặc lỗi tải lại danh sách toà', async () => {
  const { result, rerender } = mount();
  await waitFor(() => expect(result.current.issues).toHaveLength(2));
  const cached = mocks.buildings.mock.results[0].value;
  mocks.buildings.mockReturnValue({ ...cached, isPlaceholderData: true });
  rerender(args);
  expect(result.current).toMatchObject({ isLoading: true, issues: [] });
  mocks.buildings.mockReturnValue({ ...cached, isSuccess: false, isError: true });
  rerender(args);
  expect(result.current).toMatchObject({ isLoading: false, issues: [] });
  expect(result.current.errors.join()).toContain('phạm vi');
  expect(mocks.pending).toHaveBeenLastCalledWith(null, []);
  expect(mocks.meters).toHaveBeenLastCalledWith('', [], '2024-02');
});

it('không kết luận thiếu thanh lý sau lỗi hồ sơ chờ quyết toán, không trả lỗi thô hay dữ liệu sai công ty', async () => {
  rows.month = [{ ...invoice, organization_id: 'other' }];
  mocks.pending.mockReturnValue({ ...query(new Map()), isSuccess: false, isError: true, error: new Error('raw') });
  mocks.notes.mockReturnValue(query(new Map([['ended:c', {
    kind: 'ended_unsettled', roomId: 'r', buildingId: 'a', endedOn: '2024-02-20', contractId: 'c', missingTermination: true,
  }]])));
  const { result } = mount();
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.issues).toEqual([]);
  expect(result.current.errors).toHaveLength(2);
  expect(result.current.errors.join(' ')).not.toContain('raw');
});

it('tách riêng hồ sơ không tìm được phòng và nguồn chỉ số thiếu dữ liệu', async () => {
  mocks.pending.mockReturnValue(query(new Map([
    ['c', { roomId: 'r', month: '2024-02', kind: 'EARLY_RETURN' }],
    ['old', { roomId: 'hidden', month: '2024-02', kind: 'FORFEIT' }],
  ])));
  mocks.meters.mockReturnValue(query({ meters: [{ id: 'water', buildingId: 'a', type: 'WATER' }] }));
  const { result } = mount();
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.errors.join(' ')).toContain('hồ sơ chờ quyết toán');
  expect(result.current.errors.join(' ')).toContain('công tơ và chỉ số');
  expect(result.current.issues.map(i => i.kind)).toEqual(['debt', 'adjustment', 'return']);
  expect(result.current.issues[2]).toMatchObject({ roomId: 'r', contractId: 'c' });
});
