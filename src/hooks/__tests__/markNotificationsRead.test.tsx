// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { useMarkAsRead } from '../useNotifications';

const sent = vi.hoisted(() => [] as { ids: string[]; owner: unknown }[]);
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'u1' } }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-a' }) }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => ({
      update: () => ({
        in: (_column: string, ids: string[]) => ({
          eq: (_owner: string, owner: unknown) => { sent.push({ ids, owner }); return Promise.resolve({ error: null }); },
        }),
      }),
    }),
  },
}));

it('đánh dấu đã đọc một tin hay cả danh sách, chỉ tin của mình, mỗi lượt không quá một trăm', async () => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useMarkAsRead(), { wrapper });
  await act(() => result.current.mutateAsync('n0'));
  await act(() => result.current.mutateAsync(Array.from({ length: 230 }, (_, index) => `m${index}`)));
  expect(sent.map(({ ids, owner }) => [ids.length, owner])).toEqual([[1, 'u1'], [100, 'u1'], [100, 'u1'], [30, 'u1']]);
  expect(new Set(sent.flatMap(({ ids }) => ids)).size).toBe(231);
});
