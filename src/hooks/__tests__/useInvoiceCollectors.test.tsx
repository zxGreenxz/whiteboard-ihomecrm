// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

type Call = { table: string; steps: Array<[string, ...unknown[]]> };
const h = vi.hoisted(() => ({
  calls: [] as Call[], scope: { data: [{ id: 'b2' }, { id: 'b1' }] as Array<{ id: string }> | undefined, isError: false },
  answers: {} as Record<string, () => Promise<unknown>>,
}));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-1' }) }));
vi.mock('@/hooks/useThuTienBuildings', () => ({ useThuTienBuildings: () => h.scope }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => {
  const call: Call = { table, steps: [] };
  const b: Record<string, unknown> = {};
  for (const step of ['select', 'is', 'neq', 'eq', 'in', 'not', 'order', 'range']) b[step] = (...args: unknown[]) => { call.steps.push([step, ...args]); return b; };
  b.then = (done: (value: unknown) => unknown, fail?: (error: unknown) => unknown) => { h.calls.push(call); return h.answers[table]().then(done, fail); };
  return b;
} } }));
import { useThuTienInvoices } from '../useCollectionReport';
import { useInvoiceCollectors } from '../useInvoiceCollectors';

const wrapper = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
};
const voucher = (over: Record<string, unknown>) => ({ invoice_id: 'inv-1', payment_id: 'p1', creator_name: 'Người thu A', total_amount: '100', voucher_date: '2026-12-05', created_at: '2026-12-05T01:00:00Z', invoice: { id: 'inv-1' }, ...over });

beforeEach(() => {
  h.calls = [];
  h.scope = { data: [{ id: 'b2' }, { id: 'b1' }], isError: false };
  h.answers = { income_expenses: async () => ({ data: [], error: null, count: 0 }), invoices: async () => ({ data: [], error: null, count: 0 }) };
});

it('đọc phiếu thu của cả kỳ theo đúng công ty, toà, trạng thái và thứ tự thu', async () => {
  h.answers.income_expenses = async () => ({ data: [voucher({}), voucher({ payment_id: 'p2', creator_name: 'Người thu B', total_amount: 50 }), voucher({ invoice_id: 'inv-2', payment_id: 'p3' })], error: null, count: 3 });
  const hook = renderHook(() => useInvoiceCollectors('2026-12'), { wrapper: wrapper() });
  await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
  expect(h.calls).toHaveLength(1);
  const steps = h.calls[0].steps;
  for (const step of [
    ['eq', 'invoice.organization_id', 'org-1'], ['eq', 'invoice.billing_month', '2026-12'], ['in', 'invoice.building_id', ['b1', 'b2']],
    ['eq', 'type', 'INCOME'], ['eq', 'approval_status', 'APPROVED'], ['is', 'deleted_at', null], ['not', 'payment_id', 'is', null],
    ['order', 'created_at', { ascending: true }], ['order', 'id', { ascending: true }],
  ]) expect(steps).toContainEqual(step);
  expect(steps.find(([step]) => step === 'select')).toEqual(['select', expect.stringContaining('invoice:invoices!income_expenses_invoice_id_fkey!inner(id)')]);
  expect(hook.result.current.data).toEqual({
    'inv-1': [
      { payment_id: 'p1', creator_name: 'Người thu A', amount: 100, date: '2026-12-05' },
      { payment_id: 'p2', creator_name: 'Người thu B', amount: 50, date: '2026-12-05' },
    ],
    'inv-2': [{ payment_id: 'p3', creator_name: 'Người thu A', amount: 100, date: '2026-12-05' }],
  });
});

it('không chờ hoá đơn về rồi mới hỏi người thu', async () => {
  let release!: (value: unknown) => void;
  h.answers.invoices = () => new Promise(resolve => { release = resolve; });
  const hook = renderHook(() => ({ invoices: useThuTienInvoices('2026-12'), collectors: useInvoiceCollectors('2026-12') }), { wrapper: wrapper() });
  await waitFor(() => expect(h.calls.map(call => call.table).sort()).toEqual(['income_expenses', 'invoices']));
  expect(hook.result.current.invoices.data).toBeUndefined();
  release({ data: [], error: null, count: 0 });
  await waitFor(() => expect(hook.result.current.invoices.isSuccess).toBe(true));
});

it('lỗi đọc phải thành lỗi, không thành «chưa ai thu»', async () => {
  h.answers.income_expenses = async () => ({ data: null, error: { code: '57014', message: 'canceling statement' } });
  const hook = renderHook(() => useInvoiceCollectors('2026-12'), { wrapper: wrapper() });
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  expect(hook.result.current.data).toBeUndefined();
});

it('số tiền hỏng cũng là lỗi', async () => {
  h.answers.income_expenses = async () => ({ data: [voucher({ total_amount: null })], error: null, count: 1 });
  const hook = renderHook(() => useInvoiceCollectors('2026-12'), { wrapper: wrapper() });
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
});

it('chưa biết phạm vi thì không hỏi; không có toà nào thì trả rỗng mà không gọi máy chủ', async () => {
  h.scope = { data: undefined, isError: false };
  const waiting = renderHook(() => useInvoiceCollectors('2026-12'), { wrapper: wrapper() });
  expect(waiting.result.current.fetchStatus).toBe('idle');
  h.scope = { data: [], isError: false };
  const empty = renderHook(() => useInvoiceCollectors('2026-12'), { wrapper: wrapper() });
  await waitFor(() => expect(empty.result.current.data).toEqual({}));
  expect(h.calls).toEqual([]);
});
