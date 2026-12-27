// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useContract } from '../useContracts';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: unknown) => options,
  useMutation: (options: unknown) => options,
  useQueryClient: () => ({}),
}));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'actor' }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc,
  from: () => ({
    select() { return this; },
    eq() { return this; },
    single: async () => ({
      data: { id: 'contract', status: 'ACTIVE', deleted_at: '2026-12-26T02:35:00Z' }, error: null,
    }),
  }),
} }));

const info = { cancelled_at: '2026-12-26T02:35:00Z', cancelled_by: 'Người huỷ mẫu' };
afterEach(cleanup);

function read() {
  const { result } = renderHook(() => useContract('contract'));
  return (result.current as unknown as { queryFn: () => Promise<unknown> }).queryFn();
}

it.each([
  ['có lần huỷ', { data: info, error: null }, info],
  ['không có lần huỷ', { data: null, error: null }, null],
  ['lỗi trả về', { data: null, error: { code: '42501' } }, undefined],
  ['thiếu giờ huỷ', { data: {}, error: null }, undefined],
] as const)('đọc hợp đồng đã xoá khi %s', async (_, response, cancellation) => {
  rpc.mockResolvedValueOnce(response);
  await expect(read()).resolves.toMatchObject({ status: 'ACTIVE', cancellation });
  expect(rpc).toHaveBeenLastCalledWith('mistaken_contract_cancellation_info_v1', { p_contract_id: 'contract' });
});

it('mất mạng khi đọc lần huỷ vẫn mở được trang hợp đồng đã xoá', async () => {
  rpc.mockRejectedValueOnce(new Error('Mất mạng'));
  await expect(read()).resolves.toMatchObject({ status: 'ACTIVE', cancellation: undefined });
});
