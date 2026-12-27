// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/integrations/supabase/client', () => {
  const rows = [{ id: 'con-dung', stopped_at: null }, { id: 'ngung-1', stopped_at: '2027-01-01' }, { id: 'ngung-2', stopped_at: '2027-01-01' }];
  const q = { select: () => q, is: () => q, order: () => q, not: () => q, then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok) };
  return { supabase: { from: () => q } };
});
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ email: 'a@vi-du.test' }) }));

import { useAccounts } from '../useAccounts';

it('ô chọn sổ bỏ sổ đã ngưng; ô lọc và tra tên sổ cũ vẫn thấy; phiếu đang sửa giữ được sổ cũ của nó', async () => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const doc = async (opts?: Parameters<typeof useAccounts>[0]) => {
    const { result } = renderHook(() => useAccounts(opts), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    return result.current.data?.map((a) => a.id);
  };
  expect(await doc()).toEqual(['con-dung']);
  expect(await doc({ history: true })).toEqual(['con-dung', 'ngung-1', 'ngung-2']);
  expect(await doc({ keep: 'ngung-2' })).toEqual(['con-dung', 'ngung-2']);
});
