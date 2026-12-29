// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FINANCE_SYNC_ENTRIES } from '../realtime/finance';
import { useProfitExpenseReview } from '../useProfitExpenseReview';
import { useProfitClosePreview } from '../useShareholderProfit';

const api = vi.hoisted(() => ({
  rpc: vi.fn(), from: vi.fn(), user: 'actor', authRetry: vi.fn(), organization: '', buildings: vi.fn(),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: api }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: api.organization }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: api.buildings }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ data: api.user ? { id: api.user } : null, isSuccess: true, refetch: api.authRetry }),
}));

const id = (n: number) => `02000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const org = id(1), a = id(2), b = id(3);
const type = { id: id(15), organization_id: org, category: null, name: 'Máy bơm', fee_category: null };
const parent = {
  organization_id: org, building_id: a, id: id(4), code: 'GOC-MAU', repeat_parent_id: null,
  voucher_date: '2028-01-15', business_result_accounting: null,
  items: [{ accounting_class: 'PNL', income_expense_type_id: type.id, amount: 100, start_date: null, end_date: null }],
};
const child = { ...parent, id: id(10), repeat_parent_id: parent.id, voucher_date: '2028-02-15' };
const due = { building_id: a, parent_id: parent.id, due_date: '2028-02-15', child_id: null };
const scope = { organizationId: org, period: '2028-02-01', buildingIds: [a], enabled: true, recurringExpenses: [due] };
const empty = { permissions: { __superadmin: true }, restricted: true, contracts: [], followups: [], vouchers: [], postings: [] };
const contract = {
  organization_id: org, id: id(5), room_id: id(6), signed_date: null, start_date: '2028-02-12',
  contract_number: 'HD-MAU', status: 'ACTIVE', room: { id: id(6), name: 'P-MAU', building_id: a, building: null },
};
const missing = { ...empty, contracts: [contract], followups: [{
  total: 1, counts_by_kind: { all: 1, broker: 1, sale: 0 },
  rows: [{ contract_id: contract.id, contract_number: contract.contract_number, building_id: a,
    building_name: 'Tòa mẫu', room_name: 'P-MAU', kind: 'broker', state: 'PENDING', last_reason: null,
    last_at: null, last_actor: null, attempted_amount: null, can_manage: false,
    voucher_id: null, voucher_code: null, voucher_status: null, events: [] }],
}] };
const commissionRpc = 'profit_commission_checks_read_v1';
const view = (...ids: string[]) => ({ view: { org_wide: false, building_ids: ids } });
type Options = Parameters<typeof useProfitExpenseReview>[0];
let permissions: unknown, commissionData: unknown, vouchers: (typeof parent | typeof child)[] | null, catalog: unknown[] | null;
let filters: unknown[][][];
let previewExpenses: Options['recurringExpenses'];

function tableRead(table: string) {
  const calls: unknown[][] = [];
  filters.push(calls);
  const query: Record<string, (...args: unknown[]) => unknown> = {};
  for (const method of ['select', 'eq', 'is', 'in', 'order', 'range']) {
    query[method] = (...args) => { calls.push([method, ...args]); return query; };
  }
  query.abortSignal = async () => {
    const ids = calls.find(([op, column]) => op === 'in' && column === 'id')?.[2];
    const rows = table === 'income_expense_types' ? catalog
      : vouchers?.filter(row => Array.isArray(ids) && ids.includes(row.id));
    return { data: rows, count: rows?.length, error: null };
  };
  return query;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.user = 'actor';
  api.organization = org;
  api.buildings.mockReturnValue({ isSuccess: true, refetch: vi.fn(), data: [
    { id: a, organization_id: org }, { id: b, organization_id: org },
    { id: id(7), organization_id: org, is_virtual: true }, { id: id(9), organization_id: id(8) },
  ] });
  permissions = { __superadmin: true };
  commissionData = empty;
  vouchers = [parent];
  catalog = [type];
  filters = [];
  previewExpenses = [due];
  api.rpc.mockImplementation((name: string) => {
    if (name === 'get_my_permissions_v2') return Promise.resolve(permissions).then(data => ({ data, error: null }));
    if (name === commissionRpc) return { abortSignal: async () => ({ data: await commissionData, error: null }) };
    if (name === 'profit_close_preview_v2') return { error: null, data: {
      organization_id: org, period_month: scope.period, source_hash: 'a'.repeat(32), recurring_expenses: previewExpenses,
      blocking_vouchers: [], settlement_buildings: [], buildings: [{
        building_id: a, building_name: 'Tòa mẫu', building_source_hash: 'b'.repeat(32),
        source_revenue: 0, source_expense: 0, computed_profit: 0, adjustment_amount: 0, management_salary: 0,
        distributable_profit: 0, shareholder_percent_total: 100, shareholder_allocated_amount: 0, unallocated_profit: 0,
        unallocated_disposition: null, unallocated_disposition_reason: null, shareholder_allocations: [], manager_allocations: [],
        current_snapshot: null, current_status: null, current_is_stale: false, current_stale_reason: null,
      }],
    } };
    throw new Error('Lệnh ngoài phạm vi');
  });
  api.from.mockImplementation(tableRead);
});
afterEach(cleanup);

function show(patch: Partial<Options> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(useProfitExpenseReview, { initialProps: { ...scope, ...patch }, wrapper });
}
const settled = (hook: ReturnType<typeof show>) => waitFor(() => expect(hook.result.current.isLoading).toBe(false));

it.each([{ enabled: false }, { buildingIds: [] }, { organizationId: '' }, { buildingIds: [''] },
  { period: '2028-13-01' }, { period: '2028-02-02' }, { period: '2028-02' }])(
  'không đọc kể cả khi tải lại với đầu vào %j', patch => {
    const hook = show(patch);
    act(() => hook.result.current.refresh());
    expect(hook.result.current).toMatchObject({ issues: [], isLoading: false });
    expect(api.rpc).not.toHaveBeenCalled();
    expect(api.from).not.toHaveBeenCalled();
  });

it('thiếu phiên thì chỉ thử xác minh phiên, không tải phiếu', () => {
  api.user = '';
  const hook = show();
  expect(hook.result.current.errors.join()).toContain('tài khoản');
  act(() => hook.result.current.refresh());
  expect(api.authRetry).toHaveBeenCalledOnce();
  expect(api.rpc).not.toHaveBeenCalled();
  expect(api.from).not.toHaveBeenCalled();
});

it('không dùng quyền của công ty khác, quyền boolean cũ hoặc quyền chỉ gắn sổ', async () => {
  api.organization = id(8);
  const other = show();
  expect(other.result.current.errors.join()).toContain('công ty');
  expect(api.rpc).not.toHaveBeenCalled();
  other.unmount();
  api.organization = org;
  for (const access of [true, { org_wide: false, building_ids: [], cashbook_ids: [a] }]) {
    permissions = { buildings: view(a), rooms: view(a), income_expenses: { view: access }, contracts: view(a) };
    const hook = show();
    await settled(hook);
    expect(hook.result.current.errors.join()).toContain('quyền');
    hook.unmount();
  }
  expect(api.rpc.mock.calls.map(([name]) => name)).toEqual(['get_my_permissions_v2', 'get_my_permissions_v2']);
  expect(api.from).not.toHaveBeenCalled();
});

it('lỗi dịch vụ quyền không biến thành kết quả trống hoặc lộ lỗi kỹ thuật', async () => {
  api.rpc.mockRejectedValueOnce(new Error('private_error'));
  const hook = show();
  await settled(hook);
  expect(hook.result.current.errors.join()).toContain('Chưa tải được quyền');
  expect(hook.result.current.errors.join()).not.toContain('private_error');
  expect(api.rpc).toHaveBeenCalledOnce();
  expect(api.from).not.toHaveBeenCalled();
});

it('danh sách tòa đang tải, tải lỗi hoặc chỉ là dữ liệu tạm thì chưa được hỏi phiếu', async () => {
  api.buildings.mockReturnValue({ isLoading: true });
  const hook = show();
  await waitFor(() => expect(api.buildings).toHaveBeenCalledWith({ includeVirtual: true, enabled: true }));
  expect(hook.result.current.isLoading).toBe(true);
  api.buildings.mockReturnValue({ isSuccess: true, isPlaceholderData: true, data: [{ id: a, organization_id: org }] });
  hook.rerender(scope);
  expect(hook.result.current.errors.join()).toContain('danh sách tòa');
  api.buildings.mockReturnValue({ isError: true });
  hook.rerender(scope);
  expect(hook.result.current.errors.join()).toContain('danh sách tòa');
  expect(api.rpc).toHaveBeenCalledOnce();
  expect(api.from).not.toHaveBeenCalled();
});

it('quyền toàn công ty vẫn loại tòa ảo và tòa của công ty khác trước khi đọc', async () => {
  const hook = show({ buildingIds: [a, id(7), id(9)] });
  await settled(hook);
  expect(filters[1]).toContainEqual(['eq', 'building_id', a]);
  expect(api.rpc).toHaveBeenCalledWith(commissionRpc, expect.objectContaining({ p_building_ids: [a] }));
  expect(hook.result.current.errors.join()).toContain('quyền');
});

it('khi mất quyền lúc làm mới, bỏ kết quả cũ và ngừng tải lại dữ liệu bị giới hạn', async () => {
  commissionData = missing;
  const hook = show();
  await settled(hook);
  expect(hook.result.current.issues).toHaveLength(2);
  permissions = {};
  act(() => hook.result.current.refresh());
  await waitFor(() => expect(hook.result.current.errors.join()).toContain('quyền'));
  expect(hook.result.current.issues).toEqual([]);
  vi.clearAllMocks();
  act(() => hook.result.current.refresh());
  expect(api.from).not.toHaveBeenCalled();
  expect(api.rpc.mock.calls.map(([name]) => name)).toEqual(['get_my_permissions_v2']);
});

it('đợi quyền theo đúng công ty, cấm tải lại nguồn bị từ chối, cho thử lại khi quyền thay đổi', async () => {
  permissions = { buildings: view(a), contracts: view(a), income_expenses: view(b) };
  const hook = show();
  expect(hook.result.current.isLoading).toBe(true);
  expect(api.from).not.toHaveBeenCalled();
  await settled(hook);
  expect(hook.result.current.errors.join()).toContain('quyền');
  act(() => hook.result.current.refresh());
  await waitFor(() => expect(api.rpc).toHaveBeenCalledTimes(2));
  expect(api.rpc.mock.calls.every(([name]) => name === 'get_my_permissions_v2')).toBe(true);
  expect(api.from).not.toHaveBeenCalled();
  permissions = { __superadmin: true };
  act(() => hook.result.current.refresh());
  await waitFor(() => expect(api.from).toHaveBeenCalledTimes(2));
  await settled(hook);
  expect(hook.result.current).toMatchObject({ issues: [{ kind: 'expense' }], errors: [] });
});

it('giới hạn từng nguồn theo quyền tòa, hợp đồng và phiếu, không nhân đôi tòa', async () => {
  permissions = { rooms: view(a, b), buildings: view(a, b), income_expenses: view(a, b, id(9)), contracts: view(a, id(9)) };
  commissionData = { ...empty, restricted: false };
  const other = { ...parent, id: id(16), building_id: b };
  vouchers = [parent, other];
  const hook = show({ buildingIds: [b, id(9), a, a], recurringExpenses: [
    due, { ...due, building_id: b, parent_id: other.id }, { ...due, building_id: id(9), parent_id: id(17) },
  ] });
  await settled(hook);
  expect(api.rpc).toHaveBeenCalledWith('get_my_permissions_v2', { p_org: org });
  expect(api.rpc).toHaveBeenCalledWith(commissionRpc, expect.objectContaining({
    p_organization_id: org, p_building_ids: [a], p_month: '2028-02',
  }));
  expect(filters).toHaveLength(3);
  expect(filters[1]).toEqual(expect.arrayContaining([['eq', 'building_id', a], ['in', 'id', [parent.id]]]));
  expect(filters[2]).toEqual(expect.arrayContaining([['eq', 'building_id', b], ['in', 'id', [other.id]]]));
  expect(hook.result.current.issues.map(i => i.buildingId)).toEqual([a, b]);
  expect(hook.result.current.errors.join()).toContain('quyền');
});

it('không đọc hoa hồng khi thiếu quyền hợp đồng, vẫn đọc được lịch chi trong phạm vi', async () => {
  permissions = { buildings: view(a), income_expenses: view(a) };
  const hook = show();
  await settled(hook);
  expect(api.rpc).toHaveBeenCalledOnce();
  expect(hook.result.current.issues.map(i => i.kind)).toEqual(['expense']);
  expect(hook.result.current.errors.join()).toContain('quyền');
});

it('chỉ đọc gốc và con theo mã trong preview, đổi kỳ khi preview thay đổi', async () => {
  commissionData = missing;
  vouchers = [parent, child];
  const hook = show();
  await settled(hook);
  expect(hook.result.current.errors).toEqual([]);
  expect(hook.result.current.issues.map(i => i.kind)).toEqual(['commission', 'expense']);
  expect(api.rpc).toHaveBeenCalledTimes(2);
  expect(api.from.mock.calls).toEqual([['income_expense_types'], ['income_expenses']]);
  for (const calls of filters) {
    expect(calls).toEqual(expect.arrayContaining([
      ['eq', 'organization_id', org], ['order', 'id'], ['range', 0, 999],
    ]));
  }
  expect(filters[0]).toContainEqual(['eq', 'type', 'expense']);
  expect(filters[1]).toEqual(expect.arrayContaining([
    ['eq', 'building_id', a], ['eq', 'type', 'EXPENSE'], ['is', 'deleted_at', null],
    ['in', 'approval_status', ['APPROVED', 'UNAPPROVED']], ['in', 'id', [parent.id]],
  ]));
  const fields = String(filters[1].find(([op]) => op === 'select')?.[1]);
  expect(fields).toContain('voucher_date');
  const itemFields = fields.match(/income_expense_items\(([^)]*)\)/)?.[1].split(',').map(field => field.trim());
  expect(itemFields).toEqual(expect.arrayContaining(['amount', 'start_date', 'end_date']));
  expect(JSON.stringify(filters)).not.toMatch(/repeat_next_date|repeat_remaining/);
  hook.rerender({ ...scope, recurringExpenses: [{ ...due, child_id: child.id }] });
  await settled(hook);
  expect(filters[3]).toContainEqual(['in', 'id', [parent.id, child.id]]);
  expect(hook.result.current.issues.map(i => i.kind)).toEqual(['commission']);
  expect(hook.result.current.errors).toEqual([]);
});

it.each(['sinh phiếu con', 'dừng lịch', 'sửa hạng mục'])('realtime cập nhật cả lịch và phiếu khi máy khác %s', async action => {
  const editing = action === 'sửa hạng mục';
  const table = editing ? 'income_expense_items' : 'income_expenses';
  const generated = [{ ...due, child_id: child.id }];
  if (editing) {
    previewExpenses = generated;
    vouchers = [parent, { ...child, items: [{ ...child.items[0], amount: 0 }] }];
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const hook = renderHook(() => {
    const preview = useProfitClosePreview(org, scope.period, [], [a]);
    return useProfitExpenseReview({ ...scope, recurringExpenses: preview.data?.recurring_expenses });
  }, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  await waitFor(() => expect(hook.result.current.issues).toMatchObject([{
    label: editing ? 'Hạng mục chi định kỳ chưa khớp' : 'Lịch chi định kỳ đến hạn',
  }]));

  previewExpenses = action === 'dừng lịch' ? [] : generated;
  vouchers = action === 'dừng lịch' ? [parent] : [parent, child];
  const entry = FINANCE_SYNC_ENTRIES.find(e => e.table === table)!;
  await act(async () => {
    await Promise.all(entry.keys.map(queryKey => client.invalidateQueries({ queryKey })));
  });
  expect(api.rpc.mock.calls.filter(([name]) => name === 'profit_close_preview_v2')).toHaveLength(2);
  await waitFor(() => expect(hook.result.current).toMatchObject({ issues: [], errors: [], isLoading: false }));
  if (action === 'sinh phiếu con') expect(filters[filters.length - 1]).toContainEqual(['in', 'id', [parent.id, child.id]]);
});

it.each([{ value: null, errors: 1 }, { value: undefined, errors: 1 }, { value: [], errors: 0 }])(
  'nguồn $value không tải phiếu, chỉ mảng rỗng xác nhận không có kỳ', async ({ value, errors }) => {
    const hook = show({ recurringExpenses: value });
    await settled(hook);
    act(() => hook.result.current.refresh());
    expect(api.from).not.toHaveBeenCalled();
    expect(hook.result.current.issues).toEqual([]);
    expect(hook.result.current.errors).toHaveLength(errors);
  });

it.each([{ due_date: '2028-01-31' }, { due_date: '2028-02-30' }, { parent_id: '' }, { child_id: 'sai' }])(
  'không đọc lịch sai tháng hoặc sai mã %j', async patch => {
    const hook = show({ recurringExpenses: [{ ...due, ...patch }] });
    await settled(hook);
    expect(hook.result.current.errors.join()).toContain('định kỳ');
    expect(api.from).not.toHaveBeenCalled();
  });

it('không hiện nội dung kỳ bị RLS ẩn, vẫn kiểm được kỳ khác', async () => {
  const hook = show({ recurringExpenses: [
    { ...due, parent_id: id(55) }, { ...due, child_id: child.id }, { ...due, due_date: '2028-02-08' },
  ] });
  await settled(hook);
  expect(hook.result.current.errors.join()).toContain('Chưa xác minh');
  expect(hook.result.current.issues).toMatchObject([{ detail: expect.stringContaining('08/02/2028') }]);
  expect(filters[1]).toContainEqual(['in', 'id', [id(55), parent.id, child.id]]);
  hook.rerender({ ...scope, recurringExpenses: null });
  expect(hook.result.current.issues).toEqual([]);
  expect(hook.result.current.errors.join()).toContain('định kỳ');
});

it('giới hạn mỗi lô tối đa 60 mã và giữ đúng cặp gốc con', async () => {
  const dues = Array.from({ length: 31 }, (_, j) => ({ ...due, parent_id: id(100 + j), child_id: id(200 + j) }));
  vouchers = dues.flatMap(d => [
    { ...parent, id: d.parent_id }, { ...child, id: d.child_id, repeat_parent_id: d.parent_id },
  ]);
  const hook = show({ recurringExpenses: dues });
  await settled(hook);
  expect(hook.result.current).toMatchObject({ issues: [], errors: [] });
  expect(filters.slice(1).map(batch => batch.find(([op, col]) => op === 'in' && col === 'id')?.[2])).toEqual([
    dues.slice(0, 30).flatMap(d => [d.parent_id, d.child_id]), [id(130), id(230)],
  ]);
});

it('đổi tháng, công ty hoặc tắt thì không lộ kết quả cũ', async () => {
  const hook = show();
  await settled(hook);
  expect(hook.result.current.issues).toHaveLength(1);
  hook.rerender({ ...scope, enabled: false });
  act(() => hook.result.current.refresh());
  expect(hook.result.current).toMatchObject({ issues: [], errors: [], isLoading: false });
  expect(api.from).toHaveBeenCalledTimes(2);
  hook.rerender({ ...scope, period: '2028-01-01', recurringExpenses: [] });
  expect(hook.result.current.issues).toEqual([]);
  await settled(hook);
  expect(hook.result.current.errors).toEqual([]);
  api.organization = id(8);
  hook.rerender({ ...scope, period: '2028-03-01', organizationId: id(8), buildingIds: [id(9)], recurringExpenses: [] });
  await settled(hook);
  expect(api.rpc).toHaveBeenCalledWith('get_my_permissions_v2', { p_org: id(8) });
  expect(api.rpc).toHaveBeenCalledWith(commissionRpc, expect.objectContaining({ p_organization_id: id(8), p_month: '2028-03', p_building_ids: [id(9)] }));
  expect(api.from).toHaveBeenCalledTimes(2);
});

it('lỗi hoa hồng không hiện dữ liệu lỗi hoặc số cũ và không xóa cảnh báo định kỳ', async () => {
  commissionData = missing;
  const hook = show();
  await settled(hook);
  expect(hook.result.current.issues).toHaveLength(2);
  commissionData = { message: 'private_error' };
  act(() => hook.result.current.refresh());
  await waitFor(() => expect(hook.result.current.errors.join()).toContain('hoa hồng'));
  expect(hook.result.current.issues.map(i => i.kind)).toEqual(['expense']);
  expect(hook.result.current.errors.join()).not.toContain('private_error');
});

it.each(['danh mục', 'phiếu'])('lỗi đọc %s không thành không có lịch hoặc xóa cảnh báo hoa hồng', async which => {
  commissionData = missing;
  if (which === 'danh mục') catalog = null;
  else vouchers = null;
  const hook = show();
  await settled(hook);
  expect(hook.result.current.issues.map(i => i.kind)).toEqual(['commission']);
  expect(hook.result.current.errors.join()).toContain('định kỳ');
});
