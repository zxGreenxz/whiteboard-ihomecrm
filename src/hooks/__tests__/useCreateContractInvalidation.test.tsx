// @vitest-environment jsdom
//
// Ranh giới invalidate của useCreateContract sau bản vá 15/09 (plan con B).
//
// create_contract_v2 ghi 5 bảng có realtime, nên hub sẽ tự đánh lượt thứ hai
// trên ~70 khoá rồi prefetch 3 domain. Chín lượt invalidate cũ ở onSuccess gần
// như trùng khít với lượt đó — trừ ["rooms"]: phòng vừa thuê phải đổi trạng thái
// ngay, không đợi hub.
//
// Ca dưới đây ghim cả ba điều: cái gì còn đánh, cái gì cố ý thôi, và mốc
// markLocalWrite — thiếu mốc ấy thì phần cắt chỉ là dời việc sang hub.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

const boundary = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/lib/contractCreateRpc', () => ({ createContractV2: boundary.create,buildCreateContractRpcArgs:vi.fn() }));
vi.mock('@/lib/authSession',()=>({getSessionUser:async()=>({id:'u1'})}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { useCreateContract } from '../useContracts';
import {
  laTiengVongNoiBo,
  __resetLocalWriteEchoForTest,
} from '@/lib/realtime/localWriteEcho';
import type { ContractCreateRequest } from '@/lib/contractCreateRpc';

const wrapperFor = (client: QueryClient) =>
  ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

describe('useCreateContract — lượt invalidate thứ nhất', () => {
  beforeEach(() => {
    __resetLocalWriteEchoForTest();
    localStorage.clear();localStorage.setItem('ihomecrm.selectedOrganizationId','o1');
    boundary.create.mockResolvedValue({contract:{id:'hd-1',contract_number:'HD-1',room_id:'room-1',status:'ACTIVE',rent_price:200,total_deposit:0}});
  });
  afterEach(() => __resetLocalWriteEchoForTest());

  it('chỉ còn khoá màn đang mở và khoá hub KHÔNG phủ', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity }, mutations: { retry: false } },
    });
    const conGiu = ['contracts', 'rooms'];
    // Bảy khoá này nằm trong descriptor `invoices` / `income_expenses` của hub.
    const hubPhu = [
      'invoices',
      'invoices-legacy',
      'income-expenses',
      'accounts-with-balance',
      'reservation-deposits',
      'orphan-deposit-vouchers',
    ];
    for (const key of [...conGiu, ...hubPhu, 'accounts']) {
      client.setQueryData([key, 'ngu-canh'], { cu: true });
    }

    const { result, unmount } = renderHook(useCreateContract, {
      wrapper: wrapperFor(client),
    });
    await act(() => result.current.mutateAsync({payload:{contract:{room_id:'room-1',rent_price:200,total_deposit:0}},idempotencyKey:'fixture-key'} as ContractCreateRequest));

    for (const key of conGiu) {
      expect(client.getQueryState([key, 'ngu-canh'])?.isInvalidated, key).toBe(true);
    }
    for (const key of hubPhu) {
      expect(client.getQueryState([key, 'ngu-canh'])?.isInvalidated, key).toBe(false);
    }
    // `accounts` (danh sách sổ quỹ) không đổi khi tạo hợp đồng — chỉ số dư đổi,
    // và số dư đi bằng khoá `accounts-with-balance` do hub lo.
    expect(client.getQueryState(['accounts', 'ngu-canh'])?.isInvalidated).toBe(false);

    unmount();
    client.clear();
  });

  it.each([true, false])('chỉ làm mới tài sản khi hợp đồng gửi kèm tài sản (%s)', async (withAssets) => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity }, mutations: { retry: false } } });
    const keys = ['asset-handovers', 'assets', 'room-detail-assets'];
    for (const key of keys) client.setQueryData([key, 'ngu-canh'], { cu: true });
    const { result, unmount } = renderHook(useCreateContract, { wrapper: wrapperFor(client) });
    await act(() => result.current.mutateAsync({payload:{contract:{room_id:'room-1',rent_price:200,total_deposit:0},...(withAssets?{assets:[{name:'Tủ lạnh'}]}:{})},idempotencyKey:'fixture-key'} as unknown as ContractCreateRequest));
    for (const key of keys) expect(client.getQueryState([key, 'ngu-canh'])?.isInvalidated, key).toBe(withAssets);
    unmount();
    client.clear();
  });

  it('đánh dấu đủ 5 bảng realtime mà RPC thật sự ghi', async () => {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const { result, unmount } = renderHook(useCreateContract, {
      wrapper: wrapperFor(client),
    });
    await act(() => result.current.mutateAsync({payload:{contract:{room_id:'room-1',rent_price:200,total_deposit:0}},idempotencyKey:'fixture-key'} as ContractCreateRequest));

    const bayGio = Date.now();
    for (const bang of [
      'contracts',
      'rooms',
      'invoices',
      'income_expenses',
      'income_expense_items',
    ] as const) {
      expect(laTiengVongNoiBo(bang, bayGio), bang).toBe(true);
    }
    // Không khai thừa: bảng RPC không ghi thì đừng bịt tai với máy khác.
    expect(laTiengVongNoiBo('customers', bayGio)).toBe(false);
    expect(laTiengVongNoiBo('payments', bayGio)).toBe(false);

    unmount();
    client.clear();
  });
});
