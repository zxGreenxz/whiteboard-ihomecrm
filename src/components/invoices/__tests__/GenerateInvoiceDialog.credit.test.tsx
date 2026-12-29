// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import GenerateInvoiceDialog from '../GenerateInvoiceDialog';

const api = vi.hoisted(() => ({
  create: vi.fn(), meter: vi.fn(), promotion: 0, lookupError: null as unknown,
  contracts: [{
    id: 'c1', status: 'ACTIVE', room_id: 'r1', room: { id: 'r1', name: 'Phòng thử', building_id: 'b1' },
    rent_price: 2_700_000, discounts: { months: 2, amount_per_month: 200_000 },
    contract_services: [{ service_id: 'elec', unit_price: 3000, service: { name: 'Điện' } }],
  }],
}));
vi.mock('@/hooks/useInvoices', async original => ({
  ...await original<typeof import('@/hooks/useInvoices')>(),
  useExcessAmount: () => ({ data: 3_500_000 }),
}));
vi.mock('@/hooks/useContracts', () => ({ useContracts: () => ({ data: api.contracts }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: [] }) }));
vi.mock('@/hooks/useRooms', () => ({ useRooms: () => ({ data: [] }) }));
vi.mock('@/hooks/useVehicles', () => ({ useVehicles: () => ({ data: { data: [] } }) }));
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: () => ({ data: [] }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org1' }) }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'user' }) }));
vi.mock('@/lib/invoiceHelpers', () => ({
  computePreviousDebt: async () => ({ total: 0, sources: [] }),
  getContractDiscountSlot: async () => ({
    amountPerMonth: api.promotion, applicable: api.promotion > 0, label: 'Khuyến mãi',
  }),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: async (name: string, args: unknown) =>
    ['create_invoice_v1', 'create_invoice_with_credit_v1'].includes(name)
      ? api.create(name, args) : { data: name === 'room_transfer_electric_charges_v1' ? [] : {}, error: null },
  from: (table: string) => {
    let prior = false, atSubmit = false;
    const query = {
      select: () => query, eq: (column: string) => { if (column === 'settlement_month') atSubmit = true; return query; }, is: () => query, or: () => query, neq: () => query,
      order: () => { prior = true; return query; },
      limit: () => {
        if (table === 'invoices') return { maybeSingle: async () => ({ data: null }) };
        if (table === 'meters') return { data: [{ id: 'm1' }] };
        if (table === 'meter_readings' && atSubmit && api.lookupError) return { data: null, error: api.lookupError };
        if (table === 'meter_readings') return { data: prior ? [{ id: 'm-read', reading_date: '2026-10-31', created_at: '2026-10-31T02:00:00Z', current_reading: 1000 }] : [] };
        throw new Error(table);
      },
      insert: (value: unknown) => api.meter(table, value),
    };
    return query;
  },
} }));
vi.mock('@/components/ui/select', async original => {
  const actual = await original<typeof import('@/components/ui/select')>();
  return { ...actual, SelectContent: (props: React.ComponentProps<typeof actual.SelectContent>) =>
    <actual.SelectContent {...props} position="item-aligned" /> };
});
// Giữ controller, truy vấn công tơ, tính tiền và submit thật của màn lập lẻ.
vi.mock('../invoice-entry/InvoiceEntryShell', () => ({
  InvoiceEntryShell: ({ ctl, onSubmit, submit, validationError, selectors, notice }:
    React.ComponentProps<typeof import('../invoice-entry/InvoiceEntryShell').InvoiceEntryShell>) =>
    <form onSubmit={onSubmit}>
      {selectors('desktop').contract}
      <input aria-label="Tháng" value={ctl.v.billing_month} onChange={e => ctl.set.billingMonth(e.target.value)} />
      <input aria-label="Giảm trừ" value={ctl.v.discount_amount} onChange={e => ctl.set.discount(Number(e.target.value))} />
      <output>Số đầu {ctl.v.prev_reading}</output>
      <input aria-label="Số cuối" value={ctl.v.current_reading ?? ''} onChange={e => ctl.set.curr(Number(e.target.value))} />
      <button type="button" onClick={() => ctl.set.depositToggle(true, 5_000_000)}>Thêm cọc</button>
      <div>{validationError}</div>{notice}
      <button type="submit" disabled={submit.disabled}>Tạo</button>
    </form>,
}));

beforeEach(() => {
  api.promotion = 0; api.lookupError = null;
  api.create.mockReset().mockResolvedValue({ data: { id: 'created', invoice_number: 'HD-1' }, error: null });
  api.meter.mockReset().mockResolvedValue({ error: null });
  vi.stubGlobal('PointerEvent', MouseEvent);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  HTMLElement.prototype.releasePointerCapture = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function open(withDeposit = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><GenerateInvoiceDialog open onOpenChange={() => {}} /></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText('Tháng'), { target: { value: '2026-11' } });
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByRole('option', { name: 'c1 - Phòng thử' }), { key: 'Enter' });
  await screen.findByText('Số đầu 1000');
  const discount = screen.getByLabelText<HTMLInputElement>('Giảm trừ');
  await waitFor(() => expect(discount.value).toBe(String(3_500_000 + api.promotion)));
  fireEvent.change(screen.getByLabelText('Số cuối'), { target: { value: '1100' } });
  if (withDeposit) fireEvent.click(screen.getByText('Thêm cọc'));
  const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo' });
  await waitFor(() => expect(submit.disabled).toBe(false));
  return { discount, submit };
}

it.each([0, 200_000])('dư 3.500.000, không cọc hoặc nợ cũ, tạo một lần với khuyến mãi %s', async promotion => {
  api.promotion = promotion;
  const { submit } = await open(false);
  fireEvent.click(submit);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.meter).toHaveBeenCalledTimes(1);
  expect(api.create.mock.calls[0][0]).toBe('create_invoice_with_credit_v1');
  expect(api.create.mock.calls[0][1]).toMatchObject({
    p_subtotal: 3_000_000, p_previous_debt: 0, p_total_amount: 0, p_discount_amount: 3_000_000,
    p_applied_credit: 3_000_000 - promotion, p_non_credit_discount_amount: promotion,
    p_discount_notes: expect.stringContaining(`Nợ ${(3_000_000 - promotion).toLocaleString('vi-VN')} Tiền Thối`),
    p_items: expect.arrayContaining([expect.objectContaining({ service_id: 'elec', quantity: 100, amount: 300_000 })]),
  });
});

// 28/12/2026: lần đọc chỉ số ngay trước khi tạo mà mất mạng thì chưa có gì được ghi, nhưng hộp bị khoá «chờ đối chiếu» và đóng
// mở lại vẫn khoá.
it('mất mạng lúc đọc chỉ số trước khi tạo: nói chưa gửi, không khoá, có mạng bấm lại là tạo được', async () => {
  const { submit } = await open(false);
  api.lookupError = { message: 'TypeError: Load failed', details: '', hint: '', code: '' };
  fireEvent.click(submit);
  await screen.findByText(/^Chưa gửi lệnh tạo hoá đơn: mất kết nối/);
  expect(api.meter).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
  await waitFor(() => expect(submit.disabled).toBe(false));
  api.lookupError = null;
  fireEvent.click(submit);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
});

it('mất mạng ở chính lệnh tạo: vẫn khoá để đối chiếu', async () => {
  const { submit } = await open(false);
  api.create.mockResolvedValue({ data: null, error: { message: 'TypeError: Load failed', details: '', hint: '', code: '' } });
  fireEvent.click(submit);
  await screen.findByText(/Chưa xác nhận được kết quả tạo hoá đơn/);
  fireEvent.click(submit);
  await waitFor(() => expect(submit.disabled).toBe(true));
  expect(api.create).toHaveBeenCalledTimes(1);
});

it.each([0, 200_000])('chặn vượt trần trước khi lưu điện, giữ khuyến mãi %s khi hạ ô giảm trừ', async promotion => {
  api.promotion = promotion;
  const { discount, submit } = await open();
  fireEvent.click(submit);
  const limit = (3_000_000 - promotion).toLocaleString('vi-VN');
  await screen.findByText(`Tiền dư chỉ trừ được vào tiền phòng và dịch vụ tháng này, tối đa ${limit}đ.`);
  expect(api.meter).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.change(discount, { target: { value: '3000000' } });
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.meter).toHaveBeenCalledTimes(1);
  expect(api.meter).toHaveBeenCalledWith('meter_readings', expect.objectContaining({
    meter_id: 'm1', previous_reading: 1000, current_reading: 1100,
  }));
  expect(api.create.mock.calls[0][0]).toBe('create_invoice_with_credit_v1');
  expect(api.create.mock.calls[0][1]).toMatchObject({
    p_discount_amount: 3_000_000, p_applied_credit: 3_000_000 - promotion, p_non_credit_discount_amount: promotion,
    p_items: expect.arrayContaining([
      expect.objectContaining({ accounting_class: 'DEPOSIT', unit_price: 5_000_000 }),
      expect.objectContaining({ service_id: 'elec', previous_reading: 1000, current_reading: 1100, quantity: 100 }),
    ]),
  });
});
