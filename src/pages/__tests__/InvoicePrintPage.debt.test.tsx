// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import InvoicePrintPage from '../invoices/InvoicePrintPage';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', () => ({ useParams: () => ({ id: 'i' }) }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc,
    from: () => {
      const query = { select: () => query, eq: () => query, single: async () => ({ data: {
        id: 'i', organization_id: 'o', contract_id: 'c', billing_month: '2026-12', status: 'APPROVED',
        subtotal: 3_967_000, total_amount: 3_967_000, paid_amount: 0, previous_debt: 0,
        discount_amount: 0, invoice_items: [], payments: [],
      } }) };
      return query;
    },
  },
}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); rpc.mockReset(); });
function open(client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })) {
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  render(<QueryClientProvider client={client}><InvoicePrintPage /></QueryClientProvider>);
  return print;
}

it('TẮT, địa chỉ in trực tiếp giữ nguyên tờ đang xem', async () => {
  rpc.mockResolvedValue({ data: [] });
  const print = open();
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1), { timeout: 6000 });
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Còn nợ các tháng trước/)).toBeNull();
  expect(screen.getByText('CÒN PHẢI THU:').nextElementSibling?.textContent).toContain('3.967.000');
});

// Trang tự in sau 500 ms. Chờ qua mốc này ở cả trạng thái đang đọc, lỗi và đọc lại.
const waitForPrintDelay = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });

it('chờ công nợ rồi in đúng một lần dù công nợ được tải lại', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  let finish!: () => void;
  const delayed = () => new Promise(resolve => { finish = () => resolve({ data: [] }); });
  rpc.mockImplementation((name: string) => name === 'get_contract_collection_flags_v1'
    ? Promise.resolve({ data: [{ organization_id: 'o', enabled: true }] }) : delayed());
  const print = open(client);
  await screen.findByText(/Đang kiểm tra nợ/);
  await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
  await waitForPrintDelay();
  expect(print).not.toHaveBeenCalled();
  await act(async () => finish());
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1), { timeout: 3000 });
  act(() => { void client.invalidateQueries({ queryKey: ['contract-collection-debts', 'o', ['c']] }); });
  await screen.findByText(/Đang kiểm tra nợ/);
  await act(async () => finish());
  await screen.findByText('TỔNG CỘNG:');
  await waitForPrintDelay();
  expect(print).toHaveBeenCalledTimes(1);
});

it('BẬT, chỉ in sau khi đọc đủ nợ, tách nợ cũ khỏi tổng của tờ đang in', async () => {
  rpc.mockResolvedValueOnce({ data: [{ organization_id: 'o', enabled: true }] })
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValue({ data: ['2026-11', '2026-12', '2027-01'].map((billing_month, i) => {
      const outstanding = [1_973_000, 3_967_000, 500_000][i];
      return { contract_id: 'c', invoice_id: i === 1 ? 'i' : String(i), billing_month,
        outstanding, total_amount: outstanding, paid_amount: 0, deposit_remaining: i === 0 ? 300_000 : 0 };
    }) });
  const print = open();
  const retry = await screen.findByRole('button', { name: 'Thử lại' });
  await waitForPrintDelay();
  expect(print).not.toHaveBeenCalled();
  expect(screen.queryByText('TỔNG CỘNG:')).toBeNull();
  fireEvent.click(retry);
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1), { timeout: 6000 });
  expect(rpc).toHaveBeenLastCalledWith('contract_collection_debts_v1', { p_contract_ids: ['c'] });
  expect(screen.getByText(/Còn nợ các tháng trước 1.973.000 đ/).textContent).toContain('trong đó tiền cọc 300.000 đ');
  expect(screen.getByText('TỔNG CỘNG:').nextElementSibling?.textContent).toContain('3.967.000');
  expect(screen.getByText('Tổng cần trả').nextElementSibling?.textContent).toBe('5.940.000 đ');
});
