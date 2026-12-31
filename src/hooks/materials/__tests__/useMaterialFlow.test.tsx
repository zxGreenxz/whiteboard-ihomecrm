// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { datLaiMayChu, mayChu } from '@/components/materials/flow/__tests__/mayChuKhoGia';
import { fakeRecordServer, type FakeRecordServer } from '@/hooks/__tests__/fakeRecordServer';
import { VOUCHER_QUERY_KEYS } from '@/hooks/income-expenses/revisions';
import { lamMoiThuChi } from '@/hooks/thu-chi/lamMoi';
import { useCreateMaterialUsage, useUpsertJobMaterialUsage } from '@/hooks/useMaterialUsages';
import { useCreateMaterialPurchase, useDeleteMaterialPurchase, useUpdateMaterialPurchase } from '@/hooks/useMaterialPurchases';
import { useCreateMaterialAdjustment, useDeleteMaterialAdjustment, useSetMaterialStock } from '@/hooks/useMaterialAdjustments';
import { useCreateMaterial, useSoftDeleteMaterial, useUpdateMaterial } from '@/hooks/useMaterials';
import { forgetUnconfirmedCreates } from '@/lib/clientRecordCreate';
import { materialFlowKeys, useDecideMaterialFlow, useMaterialFlowAccess, useMaterialFlowInbox } from '../useMaterialFlow';

const context = vi.hoisted(() => ({
  org: { selectedOrganizationId: 'cty-1' as string | null, isLoading: false },
  permissions: { data: true as boolean | undefined, isError: false },
}));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => context.org }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => context.permissions, can: Boolean }));
vi.mock('@/lib/materials/flowApi', async () => (await import('@/components/materials/flow/__tests__/mayChuKhoGia')).flowApiGia);
vi.mock('sonner', async () => (await import('@/components/materials/flow/__tests__/mayChuKhoGia')).thongBaoGia);
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'nv-1' }) }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) => records.from(table),
    rpc: (name: string, args: Record<string, unknown>) => records.rpc(name, args),
  },
}));

let client: QueryClient;
let records: FakeRecordServer;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
const inbox = materialFlowKeys.inbox('cty-1');
const voucher = materialFlowKeys.vouchers('cty-1', ['pc-1']);

beforeEach(() => {
  datLaiMayChu();
  context.org = { selectedOrganizationId: 'cty-1', isLoading: false };
  context.permissions = { data: true, isError: false };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  cleanup();
  client.clear();
  onlineManager.setOnline(true);
});

describe('đọc và ghi kho', () => {
  it('để màn hình báo lỗi đọc và ghi đúng một lần', async () => {
    mayChu.loiDoc.push('Lỗi đọc');
    mayChu.loiGhi.push('Lỗi ghi');
    const { result } = renderHook(() => ({ read: useMaterialFlowInbox(), write: useDecideMaterialFlow() }), { wrapper });
    await act(async () => result.current.write.mutate({ voucher_ids: ['pc-1'], state: 'SKIP' }));
    await waitFor(() => expect(result.current.write.error?.message).toBe('Lỗi ghi'));
    expect(client.getQueryCache().find({ queryKey: inbox })?.meta).toMatchObject({ errorDisplay: 'inline' });
    expect(client.getMutationCache().getAll()[0]?.meta).toMatchObject({ handlesFeedback: true });
  });

  it('mất mạng vẫn trả lỗi đọc và ghi cho màn hình', async () => {
    onlineManager.setOnline(false);
    mayChu.loiDoc.push('Lỗi đọc');
    mayChu.loiGhi.push('Lỗi ghi');
    const { result } = renderHook(() => ({ read: useMaterialFlowInbox(), write: useDecideMaterialFlow() }), { wrapper });
    expect(result.current.read.isPaused).toBe(false);
    await waitFor(() => expect(result.current.read.error?.message).toBe('Lỗi đọc'));
    await act(async () => result.current.write.mutate({ voucher_ids: ['pc-1'], state: 'SKIP' }));
    await waitFor(() => expect(result.current.write.isIdle).toBe(false));
    expect(result.current.write.isPaused).toBe(false);
    await waitFor(() => expect(result.current.write.error?.message).toBe('Lỗi ghi'));
  });

  it('giữ quyền đã tải khi tải lại lỗi, vẫn chờ công ty và lần tải quyền đầu', () => {
    const { result, rerender } = renderHook(useMaterialFlowAccess);
    context.permissions.isError = true;
    rerender();
    expect(result.current).toMatchObject({ ready: true, canCreate: true });
    context.permissions = { data: undefined, isError: false };
    rerender();
    expect(result.current.ready).toBe(false);
    context.permissions.data = false;
    context.org.isLoading = true;
    rerender();
    expect(result.current.ready).toBe(false);
    context.org.isLoading = false;
    context.org.selectedOrganizationId = null;
    rerender();
    expect(result.current.ready).toBe(false);
  });
});

const date = '2026-12-31';
const line = { material_id: 'm-1', quantity: 1 };
const purchase = { purchase_date: date, supplier_id: null, notes: null, items: [{ ...line, unit_price: 100 }] };
const usage = { usage_date: date, notes: null, items: [{ ...line, unit_cost_at_usage: 100 }] };

function useManualWrites() {
  const addUsage = useCreateMaterialUsage();
  const saveJob = useUpsertJobMaterialUsage();
  const addPurchase = useCreateMaterialPurchase();
  const editPurchase = useUpdateMaterialPurchase();
  const deletePurchase = useDeleteMaterialPurchase();
  const addAdjustment = useCreateMaterialAdjustment();
  const setStock = useSetMaterialStock();
  const deleteAdjustment = useDeleteMaterialAdjustment();
  const add = useCreateMaterial();
  const edit = useUpdateMaterial();
  const remove = useSoftDeleteMaterial();
  return {
    addUsage: () => addUsage.mutateAsync(usage),
    saveJob: () => saveJob.mutateAsync({ ...usage, job_id: 'j-1' }),
    addPurchase: () => addPurchase.mutateAsync(purchase),
    editPurchase: () => editPurchase.mutateAsync({ id: 'pn-1', input: purchase }),
    deletePurchase: () => deletePurchase.mutateAsync('pn-1'),
    addAdjustment: () => addAdjustment.mutateAsync({ adjustment_date: date, type: 'IN', items: [line], reason: null }),
    setStock: () => setStock.mutateAsync({ material_id: 'm-1', target_quantity: 5 }),
    deleteAdjustment: () => deleteAdjustment.mutateAsync('kk-1'),
    add: () => add.mutateAsync({ name: 'Đèn', unit: 'cái', reorder_level: 0 }),
    edit: () => edit.mutateAsync({ id: 'm-1', updates: { name: 'Đèn' } }),
    remove: () => remove.mutateAsync('m-1'),
  };
}

describe('ghi tay ở màn kho cũ', () => {
  beforeEach(() => {
    forgetUnconfirmedCreates();
    records = fakeRecordServer();
    records.rows.materials = [{ id: 'm-1', on_hand: 1 }];
    records.rows.material_purchases = [{ id: 'pn-1' }];
    records.rows.material_adjustments = [{ id: 'kk-1' }];
    records.rpcHandlers.save_job_material_usage_v1 = () => ({
      data: {
        usage_id: 'px-1', removed: false, usage: { id: 'px-1', job_id: 'j-1', usage_date: date, notes: null },
        items: [{ ...usage.items[0], id: 'd-1', usage_id: 'px-1' }],
      }, error: null,
    });
    records.rpcHandlers.replace_material_purchase_v1 = () => ({
      data: { purchase: { ...purchase, id: 'pn-1' }, items: [{ ...purchase.items[0], id: 'd-1', purchase_id: 'pn-1' }] }, error: null,
    });
    client.setQueryData(inbox, []);
  });

  describe.each([
    ['addUsage', 'material_usages', 'insert'],
    ['saveJob', 'save_job_material_usage_v1', 'rpc'],
    ['addPurchase', 'material_purchases', 'insert'],
    ['editPurchase', 'replace_material_purchase_v1', 'rpc'],
    ['deletePurchase', 'material_purchases', 'delete'],
    ['addAdjustment', 'material_adjustments', 'insert'],
    ['setStock', 'material_adjustments', 'insert'],
    ['deleteAdjustment', 'material_adjustments', 'delete'],
    ['add', 'materials', 'insert'],
    ['edit', 'materials', 'update'],
    ['remove', 'materials', 'update'],
  ] as const)('%s', (action, table, operation) => {
    it('làm mới Cần ghi khi thành công', async () => {
      const { result } = renderHook(useManualWrites, { wrapper });
      await act(async () => {
        await result.current[action]();
      });
      expect(client.getQueryState(inbox)?.isInvalidated).toBe(true);
    });

    it('làm mới Cần ghi khi mất phản hồi sau ghi', async () => {
      records.failNext(table, operation, 'drop-after');
      if (operation === 'insert' && table !== 'materials') records.failNext(table, 'read', 'drop-before');
      const { result } = renderHook(useManualWrites, { wrapper });
      await act(async () => {
        await expect(result.current[action]()).rejects.toBeDefined();
      });
      expect(client.getQueryState(inbox)?.isInvalidated).toBe(true);
    });
  });
});

describe('sửa, huỷ hoặc duyệt phiếu chi', () => {
  it.each(['sửa phiếu chờ duyệt', 'thao tác tiền'])('%s làm mới Cần ghi và khối kho trong phiếu', action => {
    client.setQueryData(inbox, []);
    client.setQueryData(voucher, []);
    if (action === 'thao tác tiền') lamMoiThuChi(client);
    else for (const queryKey of VOUCHER_QUERY_KEYS) void client.invalidateQueries({ queryKey });
    expect(client.getQueryState(inbox)?.isInvalidated).toBe(true);
    expect(client.getQueryState(voucher)?.isInvalidated).toBe(true);
  });
});
