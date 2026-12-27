// @vitest-environment jsdom
import type { PropsWithChildren } from 'react';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { useContractExitEarlyTerms } from '../useContractExitEarlyTerms';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));
vi.mock('@/contexts/OrganizationContext', () => ({
  useOrganization: () => ({ selectedOrganizationId: '00000000-0000-4000-8000-000000000001' }),
}));

afterEach(cleanup);

it('để khung hồ sơ báo lỗi tại chỗ khi đọc lại hồ sơ đã lùi bỏ cọc', async () => {
  const onError = vi.fn();
  const client = new QueryClient({ queryCache: new QueryCache({ onError }) });
  rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'Hồ sơ không còn hiển thị.' } });
  const { result } = renderHook(
    () => useContractExitEarlyTerms({ exitCaseId: '00000000-0000-4000-8000-000000000002' }),
    { wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider> },
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(rpc).toHaveBeenCalledOnce();
  expect(onError).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    meta: expect.objectContaining({ errorDisplay: 'inline' }),
  }));
  client.clear();
});
