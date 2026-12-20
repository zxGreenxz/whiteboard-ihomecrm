// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useContractDepositVouchers as useHistoryVouchers } from '../useContractDetailData';
import { useContractDepositVouchers as usePaymentVouchers } from '@/hooks/useInvoices';

vi.mock('@/hooks/useDepositDashboard', () => ({ TERMINATION_REFUND_SOURCE: 'termination.refund' }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => {
  const voucher = { id: 'v', type: 'INCOME', code: 'PT', total_amount: 2000, voucher_date: '2026-12-19',
    attachments: ['a.jpg'], income_expense_items: [{ accounting_class: 'DEPOSIT', amount: 2000 }] };
  let from = 0;
  const b: Record<string, unknown> = {};
  for (const op of ['select', 'eq', 'is', 'order']) b[op] = () => b;
  b.range = (offset: number) => { from = offset; return b; };
  b.then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({ data: !from && table === 'income_expenses' ? [voucher] : [], error: null }).then(resolve);
  return b;
} } }));
afterEach(cleanup);

it.each([true, false])('giữ riêng phiếu cọc hai màn hình cùng hợp đồng, mở chi tiết trước = %s', async detailFirst => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  for (const detail of [detailFirst, !detailFirst]) {
    const useVouchers = detail ? useHistoryVouchers : usePaymentVouchers;
    const view = renderHook(() => useVouchers('contract'), { wrapper });
    await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
    expect(view.result.current.data).toMatchObject([detail ? { deposit_amount: 2000 } : { images: ['a.jpg'] }]);
    view.unmount();
  }
  expect(client.getQueriesData({ queryKey: ['contract-deposit-vouchers', 'contract'] })).toHaveLength(2);
  client.clear();
});
