// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useAuth } from '@/hooks/useAuth';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { refetchFailedActiveQueries } from '@/lib/authQueryCache';
import { useReconcile } from '@/lib/bank-reconcile/context';
import { ReconcileProvider } from '../ReconcileProvider';

const api = vi.hoisted(() => ({ rpc: vi.fn(), auth: { getSession: vi.fn() }, org: 'one' }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: api }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: api.org }) }));
const authKey = ['auth', 'user'];
const rightsKey = ['my-permissions', 'one'];

function Owner() {
  const auth = useAuth();
  const rights = useMyPermissions();
  return <button onClick={() => void rights.refetch()} data-testid="status">
    Tải lại {auth.status}/{rights.status}
  </button>;
}
function Scope() {
  const scope = useReconcile();
  return <output>{scope && [scope.actor, scope.org, scope.permissions, String(scope.rights?.bank?.view)].join('/')}</output>;
}

async function exercise(provider: boolean, action: string) {
  api.auth.getSession.mockReset().mockResolvedValue({ data: { session: { user: { id: 'actor' } } } });
  api.rpc.mockReset().mockResolvedValue({ data: { bank: { view: true } } });
  const failed = action === 'tab' || action === 'button';
  if (failed) api.rpc.mockResolvedValueOnce({ error: new Error('offline') });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (mount: boolean) => <QueryClientProvider client={client}>
    <Owner />{mount && <ReconcileProvider><Scope /></ReconcileProvider>}
  </QueryClientProvider>;
  const ui = render(tree(false));
  const snapshot = () => ({
    calls: [api.auth.getSession.mock.calls.length, api.rpc.mock.calls.length],
    states: [authKey, rightsKey].map(key => client.getQueryState(key)?.status),
  });
  try {
    await waitFor(() => expect(ui.getByTestId('status').textContent).toContain(failed ? 'success/error' : 'success/success'));
    const first = snapshot();
    const queries = [authKey, rightsKey].map(queryKey => client.getQueryCache().find({ queryKey })!);
    const original = queries.map(q => q.options.queryFn);
    ui.rerender(tree(provider));
    const mounted = queries.map((q, i) => [q.getObserversCount(), typeof q.options.queryFn, q.gcTime, q.options.queryFn === original[i]]);
    if (action === 'tab') await act(() => refetchFailedActiveQueries(client));
    if (action === 'button') {
      fireEvent.click(ui.getByRole('button', { name: /Tải lại/ }));
      await waitFor(() => expect(client.isFetching()).toBe(0));
    }
    if (action === 'save' || action === 'auth') {
      await act(() => client.invalidateQueries({ queryKey: [action === 'save' ? 'my-permissions' : 'auth'] }));
    }
    return { first, mounted, last: snapshot() };
  } finally {
    ui.unmount();
    client.clear();
  }
}

it.each(['tab', 'button', 'save', 'auth'])('không thay đổi hook thật khi tải lại qua %s', async action => {
  const control = await exercise(false, action);
  expect(control.first.calls).toEqual([1, 1]);
  expect(control.last).toEqual({ calls: action === 'auth' ? [2, 1] : [1, 2], states: ['success', 'success'] });
  expect(await exercise(true, action)).toEqual(control);
});

it('chỉ đọc, theo dõi cả xóa cache, đổi công ty, người, quyền và lỗi dù còn dữ liệu', async () => {
  const client = new QueryClient();
  const tree = () => <QueryClientProvider client={client}><ReconcileProvider><Scope /></ReconcileProvider></QueryClientProvider>;
  const ui = render(tree());
  try {
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    act(() => {
      client.setQueryData(authKey, { id: 'a' });
      client.setQueryData(rightsKey, { bank: { view: true } });
    });
    expect(await ui.findByText('a/one/1/true')).toBeTruthy();
    act(() => { client.setQueryData(rightsKey, { bank: { view: false } }); });
    expect(await ui.findByText('a/one/2/false')).toBeTruthy();
    api.org = 'two';
    ui.rerender(tree());
    act(() => { client.setQueryData(authKey, { id: 'b' }); });
    expect(await ui.findByText('b/two/3/undefined')).toBeTruthy();
    const key = ['my-permissions', 'two'];
    act(() => { client.setQueryData(key, { bank: { view: true } }); });
    for (const queryKey of [key, authKey]) {
      await act(() => client.prefetchQuery({ queryKey, retry: false, queryFn: () => Promise.reject(new Error('offline')) }));
      await waitFor(() => expect(ui.getByRole('status').textContent).toBe(''));
      act(() => { client.setQueryData(queryKey, client.getQueryData(queryKey)); });
      await waitFor(() => expect(ui.getByRole('status').textContent).toContain('b/two/'));
    }
    act(() => client.removeQueries({ queryKey: authKey }));
    await waitFor(() => expect(ui.getByRole('status').textContent).toBe(''));
  } finally {
    api.org = 'one';
    ui.unmount();
    client.clear();
  }
});

it('màn con mở query lần đầu khi khung đã có sẵn: không bắt khung vẽ lại giữa lúc màn con đang vẽ', async () => {
  api.auth.getSession.mockReset().mockResolvedValue({ data: { session: { user: { id: 'actor' } } } });
  api.rpc.mockReset().mockResolvedValue({ data: { bank: { view: true } } });
  const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (open: boolean) => <QueryClientProvider client={client}>
    <ReconcileProvider>{open && <Owner />}<Scope /></ReconcileProvider>
  </QueryClientProvider>;
  const ui = render(tree(false));
  ui.rerender(tree(true));
  try {
    await waitFor(() => expect(ui.getByRole('status').textContent).toBe('actor/one/1/true'));
    expect(warn.mock.calls.map(call => String(call[0])).filter(text => text.includes('Cannot update a component'))).toEqual([]);
  } finally {
    ui.unmount();
    client.clear();
    warn.mockRestore();
  }
});
