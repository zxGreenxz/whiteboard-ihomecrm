// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { InvoiceWithRelations } from '@/types/invoice';
import PrintInvoiceDialog from '../PrintInvoiceDialog';

const h = vi.hoisted(() => ({ rpc: vi.fn(), tryPrint: undefined as (() => void) | undefined }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: h.rpc } }));
vi.mock('@/hooks/useDocumentTemplates', () => ({
  useDocumentTemplates: () => ({}), useDocumentTemplate: () => ({}),
}));
vi.mock('@/components/ui/button', async original => {
  const ui = await original<typeof import('@/components/ui/button')>();
  return { ...ui, Button: (props: ComponentProps<typeof ui.Button>) => {
    // Gọi trực tiếp đường in để kiểm cả lớp chặn sau nút disabled.
    if (props.disabled) h.tryPrint = props.onClick as () => void;
    return <ui.Button {...props} />;
  } };
});
afterEach(() => { cleanup(); h.rpc.mockReset(); h.tryPrint = undefined; vi.unstubAllGlobals(); });

it('chưa đọc được cờ thì không mở cửa sổ in, thử lại tại chỗ và in cả nợ cũ', async () => {
  const invoice = {
    id: 'invoice', organization_id: 'org', contract_id: 'contract', invoice_number: 'HD01',
    billing_month: '2026-12', status: 'APPROVED', total_amount: 2_000_000, paid_amount: 0, invoice_items: [],
  } as unknown as InvoiceWithRelations;
  const write = vi.fn();
  const open = vi.fn(() => ({
    document: { write, close: vi.fn() }, focus: vi.fn(), print: vi.fn(), close: vi.fn(),
  }));
  vi.stubGlobal('open', open);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  h.rpc.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce({ data: [{ organization_id: 'org', enabled: true }] })
    .mockResolvedValueOnce({ data: [1_000_000, 2_000_000].map((outstanding, index) => ({
      outstanding, paid_amount: 0, total_amount: outstanding, deposit_remaining: 0,
      contract_id: 'contract', invoice_id: index ? 'invoice' : 'old', billing_month: index ? '2026-12' : '2026-11',
    })) });
  const close = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(<QueryClientProvider client={client}>
    <PrintInvoiceDialog open onOpenChange={close} invoice={invoice} />
  </QueryClientProvider>);
  const retry = await screen.findByRole('button', { name: 'Thử lại' });
  const print = screen.getByRole<HTMLButtonElement>('button', { name: 'In hóa đơn' });
  expect(print.disabled).toBe(true);
  expect(h.tryPrint).toBeTypeOf('function');
  h.tryPrint!();
  expect(open).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(print.disabled).toBe(false));
  // Vẫn còn kết quả cũ trong bộ nhớ khi đọc lại. Không in số cũ lúc chờ hay khi lỗi.
  const previous = client.getQueryData(['contract-collection-debts', 'org', ['contract']]);
  expect(previous).toHaveLength(2);
  let fail!: () => void;
  h.rpc.mockImplementationOnce(() => new Promise((_, reject) => {
    fail = () => reject(new TypeError('Failed to fetch'));
  })).mockResolvedValueOnce({ data: previous });
  act(() => { void client.invalidateQueries({ queryKey: ['contract-collection-debts', 'org', ['contract']] }); });
  await waitFor(() => expect(print.disabled).toBe(true));
  h.tryPrint!();
  expect(open).not.toHaveBeenCalled();
  await act(async () => fail());
  const retryRead = await screen.findByRole('button', { name: 'Thử lại' });
  expect(print.disabled).toBe(true);
  h.tryPrint!();
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(retryRead);
  await waitFor(() => expect(print.disabled).toBe(false));
  fireEvent.click(print);
  expect(open).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0][0]).toContain('Tổng cần trả 3.000.000');
  expect(close).toHaveBeenCalledWith(false);
});
