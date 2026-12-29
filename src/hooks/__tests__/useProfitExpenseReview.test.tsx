// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useProfitExpenseReview } from '../useProfitExpenseReview';

const api = vi.hoisted(() => ({
  rpc: vi.fn(), from: vi.fn(), user: 'actor', authRetry: vi.fn(), organization: '', buildings: vi.fn(),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: api }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: api.organization }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: api.buildings }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ data: api.user ? { id: api.user } : null, isSuccess: true, refetch: api.authRetry }),
}));
vi.mock('@/lib/vnDate', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/vnDate')>(), vnTodayISO: () => '2028-02-15',
}));

const id = (n: number) => `02000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const org = id(1), a = id(2), b = id(3);
const scope = { organizationId: org, period: '2028-02-01', buildingIds: [a], enabled: true };
const parent = {
  organization_id: org, building_id: a, id: id(4), code: 'GOC-MAU', repeat_next_date: '2028-02-15',
  repeat_infinity: true, repeat_remaining: 0, business_result_accounting: null,
  items: [{ accounting_class: 'PNL', expense_type: { organization_id: org, category: null, name: 'Máy bơm', fee_category: null } }],
};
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
let permissions: unknown, commissionData: unknown, parents: unknown[] | null, children: unknown[] | null;
let filters: unknown[][][];

function tableRead() {
  const calls: unknown[][] = [];
  filters.push(calls);
  const query: Record<string, (...args: unknown[]) => unknown> = {};
  for (const method of ['select', 'eq', 'is', 'in', 'order', 'gte', 'lte', 'range']) {
    query[method] = (...args) => { calls.push([method, ...args]); return query; };
  }
  query.abortSignal = async () => {
    const rows = calls.some(([op, column]) => op === 'in' && column === 'repeat_parent_id') ? children : parents;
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
  parents = [];
  children = [];
  filters = [];
  api.rpc.mockImplementation((name: string) => {
    if (name === 'get_my_permissions_v2') return Promise.resolve(permissions).then(data => ({ data, error: null }));
    if (name === commissionRpc) return { abortSignal: async () => ({ data: await commissionData, error: null }) };
    throw new Error('Lệnh ngoài phạm vi');
  });
  api.from.mockImplementation(tableRead);
});
afterEach(cleanup);

type Options = Parameters<typeof useProfitExpenseReview>[0];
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
  expect(filters[0]).toContainEqual(['in', 'building_id', [a]]);
  expect(api.rpc).toHaveBeenCalledWith(commissionRpc, expect.objectContaining({ p_building_ids: [a] }));
  expect(hook.result.current.errors.join()).toContain('quyền');
});

it('khi mất quyền lúc làm mới, bỏ kết quả cũ và ngừng tải lại dữ liệu bị giới hạn', async () => {
  commissionData = missing;
  parents = [parent];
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
  await waitFor(() => expect(api.from).toHaveBeenCalledOnce());
  await settled(hook);
  expect(hook.result.current).toMatchObject({ issues: [], errors: [] });
});

it('giới hạn từng nguồn theo quyền tòa, hợp đồng và phiếu, không nhân đôi tòa', async () => {
  permissions = { rooms: view(a, b), buildings: view(a, b), income_expenses: view(a, b, id(9)), contracts: view(a, id(9)) };
  commissionData = { ...empty, restricted: false };
  const hook = show({ buildingIds: [b, id(9), a, a] });
  await settled(hook);
  expect(api.rpc).toHaveBeenCalledWith('get_my_permissions_v2', { p_org: org });
  expect(api.rpc).toHaveBeenCalledWith(commissionRpc, expect.objectContaining({
    p_organization_id: org, p_building_ids: [a], p_month: '2028-02',
  }));
  expect(filters[0]).toContainEqual(['in', 'building_id', [a, b]]);
  expect(hook.result.current.issues).toEqual([]);
  expect(hook.result.current.errors.join()).toContain('quyền');
});

it('không đọc hoa hồng khi thiếu quyền hợp đồng, vẫn đọc được lịch chi trong phạm vi', async () => {
  permissions = { buildings: view(a), income_expenses: view(a) };
  parents = [parent];
  const hook = show();
  await settled(hook);
  expect(api.rpc).toHaveBeenCalledOnce();
  expect(hook.result.current.issues.map(i => i.kind)).toEqual(['expense']);
  expect(hook.result.current.errors.join()).toContain('quyền');
});

it('đọc đúng tháng đến hôm nay, so kỳ dòng phiếu con, không dùng ngày chi hoặc gọi bộ sinh', async () => {
  parents = [parent];
  commissionData = missing;
  const hook = show();
  await settled(hook);
  expect(hook.result.current.errors).toEqual([]);
  expect(hook.result.current.issues.map(i => i.kind)).toEqual(['commission', 'expense']);
  expect(api.rpc).toHaveBeenCalledTimes(2);
  expect(api.from.mock.calls).toEqual([['income_expenses'], ['income_expenses']]);
  for (const calls of filters) {
    expect(calls).toEqual(expect.arrayContaining([
      ['eq', 'organization_id', org], ['in', 'building_id', [a]], ['eq', 'type', 'EXPENSE'], ['is', 'deleted_at', null],
      ['in', 'approval_status', ['APPROVED', 'UNAPPROVED']], ['order', 'id'], ['range', 0, 999],
    ]));
  }
  expect(filters[0]).toEqual(expect.arrayContaining([
    ['is', 'commission_kind', null], ['is', 'repeat_parent_id', null], ['gte', 'repeat_next_date', scope.period],
    ['lte', 'repeat_next_date', '2028-02-15'], ['in', 'repeat_cycle', ['WEEK', 'MONTH', 'QUARTER', 'YEAR']],
  ]));
  expect(filters[1]).toEqual(expect.arrayContaining([
    ['in', 'repeat_parent_id', [parent.id]], ['lte', 'items.start_date', '2028-02-15'], ['gte', 'items.end_date', scope.period],
  ]));
  commissionData = empty;
  children = [{ organization_id: org, building_id: a, repeat_parent_id: parent.id,
    items: [{ start_date: '2028-02-15', end_date: '2028-02-15' }] }];
  act(() => hook.result.current.refresh());
  await waitFor(() => expect(hook.result.current.issues).toEqual([]));
  await settled(hook);
  expect(hook.result.current.errors).toEqual([]);
  expect(api.from).toHaveBeenCalledTimes(4);
});

it('đổi tháng, công ty hoặc tắt thì không lộ kết quả cũ, tháng tương lai không hỏi lịch chi', async () => {
  parents = [parent];
  const hook = show();
  await settled(hook);
  expect(hook.result.current.issues).toHaveLength(1);
  hook.rerender({ ...scope, enabled: false });
  act(() => hook.result.current.refresh());
  expect(hook.result.current).toMatchObject({ issues: [], errors: [], isLoading: false });
  expect(api.from).toHaveBeenCalledTimes(2);
  parents = [];
  hook.rerender({ ...scope, period: '2028-01-01' });
  expect(hook.result.current.issues).toEqual([]);
  await settled(hook);
  expect(filters[2]).toContainEqual(['lte', 'repeat_next_date', '2028-01-31']);
  api.organization = id(8);
  hook.rerender({ ...scope, period: '2028-03-01', organizationId: id(8), buildingIds: [id(9)] });
  await settled(hook);
  expect(api.rpc).toHaveBeenCalledWith('get_my_permissions_v2', { p_org: id(8) });
  expect(api.rpc).toHaveBeenCalledWith(commissionRpc, expect.objectContaining({ p_organization_id: id(8), p_month: '2028-03', p_building_ids: [id(9)] }));
  expect(api.from).toHaveBeenCalledTimes(3);
});

it('lỗi hoa hồng không hiện dữ liệu lỗi hoặc số cũ và không xóa cảnh báo định kỳ', async () => {
  commissionData = missing;
  parents = [parent];
  const hook = show();
  await settled(hook);
  expect(hook.result.current.issues).toHaveLength(2);
  commissionData = { message: 'private_error' };
  act(() => hook.result.current.refresh());
  await waitFor(() => expect(hook.result.current.errors.join()).toContain('hoa hồng'));
  expect(hook.result.current.issues.map(i => i.kind)).toEqual(['expense']);
  expect(hook.result.current.errors.join()).not.toContain('private_error');
});

it.each(['gốc', 'con'])('lỗi đọc phiếu %s không thành không có lịch hoặc xóa cảnh báo hoa hồng', async which => {
  commissionData = missing;
  parents = which === 'gốc' ? null : [parent];
  children = null;
  const hook = show();
  await settled(hook);
  expect(hook.result.current.issues.map(i => i.kind)).toEqual(['commission']);
  expect(hook.result.current.errors.join()).toContain('định kỳ');
});
