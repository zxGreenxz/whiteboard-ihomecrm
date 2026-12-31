// @vitest-environment jsdom
// Nghiệm thu hook kho vật tư với QueryClient THẬT của app: lỗi không báo hai lần, mất mạng thì lỗi ngay, quyền tải lại hỏng,
// ghi ở màn khác thì màn kho tươi lại, bản đọc AI lưu hỏng thì nói ra và lần sau chỉ lưu lại.
import type { ReactNode } from 'react';
import { onlineManager, QueryClient, QueryClientProvider, useMutation, useQuery } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryClient as cuaApp } from '@/app/providers/QueryProvider';
import { VOUCHER_QUERY_KEYS } from '@/hooks/income-expenses/revisions';
import {
  useMaterialFlowAccess, useMaterialFlowCounts, useMaterialFlowInbox, useMaterialMatchData, useReceiveVoucher, useSaveMaterialFlowSettings,
} from '@/hooks/materials/useMaterialFlow';
import { useMaterialAiBatch } from '@/hooks/materials/useMaterialVoucherAi';
import { lamMoiThuChi } from '@/hooks/thu-chi/lamMoi';
import { useCreateMaterialAdjustment, useDeleteMaterialAdjustment, useSetMaterialStock } from '@/hooks/useMaterialAdjustments';
import { useCreateMaterialPurchase, useDeleteMaterialPurchase, useUpdateMaterialPurchase } from '@/hooks/useMaterialPurchases';
import { useCreateMaterial, useSoftDeleteMaterial, useUpdateMaterial } from '@/hooks/useMaterials';
import { useCreateMaterialUsage, useUpsertJobMaterialUsage } from '@/hooks/useMaterialUsages';
import { banDocAi, duLieu, phieu } from '@/lib/materials/__tests__/mauKhoVatTu';

type TraLoi = { data: unknown; error: unknown };
const bien = vi.hoisted(() => ({
  rpc: vi.fn(), congTy: 'cty-1' as string | null, dangTaiCongTy: false, quyen: {} as Record<string, unknown>, bangTra: { data: null, error: null } as { data: unknown; error: unknown },
  thongBao: [] as string[], docAi: vi.fn(),
}));
vi.mock('@/integrations/supabase/client', () => {
  const bang = (): unknown => {
    const o: unknown = new Proxy(() => undefined, {
      get: (_goc, ten) => (ten === 'then'
        ? (xong: (tra: TraLoi) => void) => { xong(bien.bangTra); }
        : () => o),
    });
    return o;
  };
  return { supabase: {
    rpc: bien.rpc, from: bang,
    auth: { getSession: async () => ({ data: { session: { access_token: 'the-gia', user: { id: 'nguoi-1' } } } }), getUser: async () => ({ data: { user: { id: 'nguoi-1' } }, error: null }) },
  } };
});
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: bien.congTy, isLoading: bien.dangTaiCongTy }) }));
vi.mock('@/hooks/useMyPermissions', async goc => ({ ...(await goc<typeof import('@/hooks/useMyPermissions')>()), useMyPermissions: () => bien.quyen }));
vi.mock('@/hooks/quick-entry/quickEntryAi', () => ({ chatJson: bien.docAi }));
vi.mock('sonner', () => {
  const ghi = (chu: unknown) => { bien.thongBao.push(String(chu)); return 1; };
  return { toast: Object.assign(ghi, { error: ghi, success: ghi, info: ghi, warning: ghi, message: ghi, loading: ghi, dismiss: () => undefined }) };
});

const HONG: TraLoi = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
const boc = (client: QueryClient) => function Boc({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
};
const nghi = (ms = 60) => act(async () => { await new Promise(het => { setTimeout(het, ms); }); });
const rieng = () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

beforeEach(() => {
  bien.rpc.mockReset().mockResolvedValue(HONG);
  bien.docAi.mockReset().mockResolvedValue({ ok: true, value: banDocAi(), model: 'mo-hinh-gia' });
  bien.congTy = 'cty-1';
  bien.dangTaiCongTy = false;
  bien.bangTra = { data: null, error: { code: '42501', message: 'permission denied' } };
  bien.thongBao = [];
  cuaApp.clear();
});
afterEach(() => { cleanup(); onlineManager.setOnline(true); vi.restoreAllMocks(); });

describe('lỗi do màn hình tự nói, app không báo thêm lần hai', () => {
  it('đối chứng: một lượt đọc và một lượt ghi bình thường hỏng thì app có báo', async () => {
    const { result } = renderHook(() => ({
      doc: useQuery({ queryKey: ['doi-chung'], retry: false, queryFn: () => Promise.reject(new Error('hỏng')) }),
      ghi: useMutation({ mutationFn: () => Promise.reject(new Error('hỏng')) }),
    }), { wrapper: boc(cuaApp) });
    await waitFor(() => expect(result.current.doc.isError).toBe(true));
    await waitFor(() => expect(bien.thongBao).toHaveLength(1), { timeout: 10_000 });
    act(() => result.current.ghi.mutate());
    await waitFor(() => expect(bien.thongBao.length).toBeGreaterThan(1), { timeout: 10_000 });
  });

  it('các lượt đọc của kho', async () => {
    const { result } = renderHook(() => [useMaterialFlowInbox(), useMaterialFlowCounts(), useMaterialMatchData()], { wrapper: boc(cuaApp) });
    await waitFor(() => expect(result.current.every(q => q.isError)).toBe(true), { timeout: 10_000 });
    await nghi(200);
    expect(bien.thongBao).toEqual([]);
  });

  it('các lượt ghi của kho', async () => {
    const { result } = renderHook(() => ({ nhap: useReceiveVoucher(), caiDat: useSaveMaterialFlowSettings() }), { wrapper: boc(cuaApp) });
    const nhap = { request_id: 'yc', voucher_id: 'pc', expected_total: 1, expected_purchase_id: null, purchase_date: '2026-12-31', vendor_name: null, notes: null, outside_amount: 0, lines: [] };
    await act(async () => {
      await expect(result.current.nhap.mutateAsync(nhap)).rejects.toThrow();
      await expect(result.current.caiDat.mutateAsync({ organization_id: 'cty-1', start_date: '2026-12-31', voucher_type_ids: [], job_type_ids: [] })).rejects.toThrow();
    });
    await nghi(200);
    expect(bien.thongBao).toEqual([]);
  });
});

describe('máy đang mất mạng', () => {
  it('đọc và ghi đều lỗi ngay, không đứng chờ im lặng', async () => {
    onlineManager.setOnline(false);
    bien.rpc.mockRejectedValue(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => ({ doc: useMaterialFlowInbox(), ghi: useReceiveVoucher() }), { wrapper: boc(rieng()) });
    await waitFor(() => expect(result.current.doc.isError).toBe(true));
    expect(result.current.doc.error?.message).toMatch(/Kiểm tra mạng/);
    let loi: unknown = null;
    act(() => {
      result.current.ghi.mutateAsync({ request_id: 'yc', voucher_id: 'pc', expected_total: 1, expected_purchase_id: null, purchase_date: '2026-12-31', vendor_name: null, notes: null, outside_amount: 0, lines: [] })
        .catch((error: unknown) => { loi = error; });
    });
    await waitFor(() => expect(String(loi)).toMatch(/Chưa rõ kết quả/));
  });
});

describe('quyền', () => {
  const doc = () => renderHook(() => useMaterialFlowAccess(), { wrapper: boc(rieng()) }).result.current.ready;
  it('sẵn sàng khi đã có quyền trong tay, kể cả lượt tải lại quyền vừa hỏng', () => {
    bien.quyen = { data: null, isPending: false, isError: true };
    expect(doc()).toBe(true);
    bien.quyen = { data: undefined, isPending: false, isError: true };
    expect(doc()).toBe(false);
    bien.quyen = { data: undefined, isPending: true, isError: false };
    expect(doc()).toBe(false);
  });
  it('chưa chọn công ty hoặc đang tải công ty thì chưa sẵn sàng', () => {
    bien.quyen = { data: null, isPending: false, isError: false };
    bien.dangTaiCongTy = true;
    expect(doc()).toBe(false);
    bien.dangTaiCongTy = false;
    bien.congTy = null;
    expect(doc()).toBe(false);
  });
});

describe('ghi ở màn khác thì màn kho tươi lại', () => {
  const dong = [{ material_id: 'm-1', quantity: 1 }];
  const nhapTay = { purchase_date: '2026-12-31', supplier_id: null, notes: null, items: [{ material_id: 'm-1', quantity: 1, unit_price: 1000 }] };
  const xuatTay = { usage_date: '2026-12-31', notes: null, items: [{ material_id: 'm-1', quantity: 1, unit_cost_at_usage: 0 }] };
  const kiemKe = { adjustment_date: '2026-12-31', type: 'IN' as const, reason: null, items: dong };
  const cacViec: Array<[string, () => { mutateAsync: (vao: never) => Promise<unknown> }, unknown]> = [
    ['ghi vật tư của việc', () => useUpsertJobMaterialUsage(), { job_id: 'cv-1', ...xuatTay }],
    ['tạo phiếu xuất', () => useCreateMaterialUsage(), xuatTay],
    ['tạo phiếu nhập', () => useCreateMaterialPurchase(), nhapTay],
    ['sửa phiếu nhập', () => useUpdateMaterialPurchase(), { id: 'pn-1', input: nhapTay }],
    ['xoá phiếu nhập', () => useDeleteMaterialPurchase(), 'pn-1'],
    ['tạo phiếu kiểm kê', () => useCreateMaterialAdjustment(), kiemKe],
    ['đặt lại tồn', () => useSetMaterialStock(), { material_id: 'm-1', target_quantity: 3 }],
    ['xoá phiếu kiểm kê', () => useDeleteMaterialAdjustment(), 'kk-1'],
    ['thêm vật tư', () => useCreateMaterial(), { name: 'món', unit: 'cái' }],
    ['sửa vật tư', () => useUpdateMaterial(), { id: 'm-1', updates: { name: 'món' } }],
    ['ẩn vật tư', () => useSoftDeleteMaterial(), 'm-1'],
  ];
  it.each(cacViec)('%s, kể cả khi chưa rõ kết quả', async (_ten, hook, vao) => {
    const client = rieng();
    client.setQueryData(['material-flow', 'inbox', 'cty-1'], { moi: true });
    const { result } = renderHook(hook, { wrapper: boc(client) });
    await act(async () => { await result.current.mutateAsync(vao as never).catch(() => undefined); });
    await waitFor(() => expect(client.getQueryState(['material-flow', 'inbox', 'cty-1'])?.isInvalidated).toBe(true));
  });

  it('thao tác tiền trên phiếu chi (huỷ, chi, hoàn tác, sửa) cũng vậy', () => {
    const client = rieng();
    client.setQueryData(['material-flow', 'vouchers', 'cty-1', 'pc-1'], { moi: true });
    lamMoiThuChi(client);
    expect(client.getQueryState(['material-flow', 'vouchers', 'cty-1', 'pc-1'])?.isInvalidated).toBe(true);
    expect(VOUCHER_QUERY_KEYS.map(khoa => khoa.join())).toContain('material-flow');
  });
});

describe('bản đọc của AI lưu hỏng', () => {
  it('tính là chưa đọc được; bấm đọc lại chỉ lưu lại, không tốn thêm lượt AI', async () => {
    let luu = 0;
    let luuDuoc = false;
    bien.rpc.mockImplementation(async (ten: string) => {
      if (ten !== 'material_ai_save_v1') return HONG;
      luu += 1;
      return luuDuoc ? { data: { saved: true }, error: null } : { data: null, error: { code: '', message: 'Failed to fetch' } };
    });
    const p = phieu({ id: 'pc-ai-hong', attachments: [] });
    const { result } = renderHook(() => useMaterialAiBatch(), { wrapper: boc(rieng()) });
    const chay = async () => {
      act(() => result.current.start([p], duLieu()));
      await waitFor(() => expect(result.current.running).toBe(false));
    };
    await chay();
    expect([result.current.done, result.current.failed, bien.docAi.mock.calls.length, luu]).toEqual([1, 1, 1, 1]);
    luuDuoc = true;
    await chay();
    expect([result.current.done, result.current.failed, bien.docAi.mock.calls.length, luu]).toEqual([1, 0, 1, 2]);
  });
});
