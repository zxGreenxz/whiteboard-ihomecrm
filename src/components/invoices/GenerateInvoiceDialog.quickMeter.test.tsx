// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { QuickElectricMeter } from '@/components/meters/MeterForm';
import GenerateInvoiceDialog from './GenerateInvoiceDialog';

type QuickProps = ComponentProps<typeof QuickElectricMeter>;
const api = vi.hoisted(() => ({
  phone: false, load: vi.fn(), save: vi.fn(), create: vi.fn(),
  previous: null as number | null, quick: null as QuickProps | null,
  contract: {
    id: 'c1', status: 'ACTIVE', room_id: 'r1', start_date: '2026-01-01',
    room: { id: 'r1', name: 'P1', building_id: 'b1' }, rent_price: 1000000,
    contract_services: [{ service_id: 'elec', unit_price: 3000, service: { name: 'Điện' } }],
  },
}));
// jsdom không dựng được vị trí popper, vẫn chọn hợp đồng qua Radix thật.
vi.mock('@/components/ui/select', async original => {
  const actual = await original<typeof import('@/components/ui/select')>();
  return { ...actual, SelectContent: (props: ComponentProps<typeof actual.SelectContent>) =>
    <actual.SelectContent {...props} position="item-aligned" /> };
});
vi.mock('@/hooks/use-mobile', () => ({ usePhoneViewport: () => api.phone }));
vi.mock('@/components/meters/MeterForm', () => ({
  QuickElectricMeter: (props: QuickProps) => {
    api.quick = props;
    return <button type="button" disabled={props.disabled} onClick={() => props.onOpenChange?.(true)}>Tạo công tơ</button>;
  },
}));
vi.mock('@/hooks/useInvoices', () => ({
  useCreateInvoice: () => ({ mutateAsync: api.create, isPending: false }),
  useExcessAmount: () => ({ data: 0 }),
}));
vi.mock('@/hooks/useContracts', () => ({ useContracts: () => ({ data: [api.contract] }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: [{ id: 'b1', name: 'Tòa A', organization_id: 'org1' }] }) }));
vi.mock('@/hooks/useRooms', () => ({ useRooms: () => ({ data: [api.contract.room] }) }));
vi.mock('@/hooks/useVehicles', () => ({ useVehicles: () => ({ data: { data: [] } }) }));
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: () => ({ data: [] }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org1' }) }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'user' }) }));
vi.mock('@/lib/invoiceHelpers', () => ({
  computePreviousDebt: async () => ({ total: 0, sources: [] }),
  getContractDiscountSlot: async () => ({ applicable: false }),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: async (name: string) => ({ data: name === 'room_transfer_electric_charges_v1' ? [] : {} }),
  from: (table: string) => {
    let fields = '';
    const query = {
      select: (columns: string) => { fields = columns; return query; },
      eq: () => query, is: () => query, or: () => query, neq: () => query, order: () => query,
      limit: (count: number) => {
        if (table === 'invoices') return { maybeSingle: async () => ({ data: null }) };
        if (table === 'meters') return api.load(fields);
        if (table === 'meter_readings') return { data: count === 1 || api.previous === null ? []
          : [{ id: 'prev', current_reading: api.previous, reading_date: '2026-08-31', created_at: '2026-08-31T10:00:00Z' }] };
        throw new Error(table);
      },
      insert: api.save,
    };
    return query;
  },
} }));

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal('PointerEvent', MouseEvent);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  api.phone = false;
  api.quick = null;
  api.previous = null;
  api.load.mockReset().mockResolvedValue({ data: [] });
  api.create.mockReset().mockResolvedValue({ id: 'invoice' });
  api.save.mockReset().mockResolvedValue({ error: null });
});
afterEach(() => { cleanup(); client.clear(); vi.unstubAllGlobals(); });
const page = (open = true) => <QueryClientProvider client={client}>
  <GenerateInvoiceDialog open={open} onOpenChange={() => {}} start="b1:r1:2026-09" />
</QueryClientProvider>;
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);

it.each([false, true])('giữ nội dung khi tạo công tơ, chốt đúng chỉ số và tính điện (điện thoại=%s)', async phone => {
  api.phone = phone;
  render(<QueryClientProvider client={client}><GenerateInvoiceDialog open onOpenChange={() => {}} /></QueryClientProvider>);
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Hợp đồng' }), { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByRole('option', { name: 'c1 - P1' }), { key: 'Enter' });
  const button = await screen.findByRole('button', { name: 'Tạo công tơ' });
  expect(api.quick).toMatchObject({ buildingId: 'b1', buildingName: 'Tòa A', buildingOrganizationId: 'org1', roomId: 'r1', roomName: 'P1' });
  expect(field('Chỉ số cuối').disabled).toBe(true);
  fireEvent.change(field('Ghi chú'), { target: { value: 'Giữ ghi chú' } });
  fireEvent.click(button);
  if (phone) expect(screen.getByRole('dialog').style.zIndex).toBe('49');
  act(() => {
    api.quick!.onOpenChange?.(false);
    api.quick!.onCreated({ id: 'new-meter', initial_reading: 125 });
  });
  expect(api.create).not.toHaveBeenCalled();
  expect(screen.queryByText('Tạo công tơ')).toBeNull();
  expect(field('Chỉ số đầu').value).toBe('125');
  expect(field('Chỉ số cuối').disabled).toBe(false);
  expect(field('Ghi chú').value).toBe('Giữ ghi chú');
  if (phone) expect(screen.getByRole('dialog').style.zIndex).toBe('');
  fireEvent.change(field('Chỉ số cuối'), { target: { value: '132' } });
  const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo hoá đơn' });
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
  expect(api.save).toHaveBeenCalledWith(expect.objectContaining({ meter_id: 'new-meter', previous_reading: 125, current_reading: 132 }));
  expect(api.create).toHaveBeenCalledWith(expect.objectContaining({
    notes: 'Giữ ghi chú', electricity_prev_overridden: false,
    items: expect.arrayContaining([expect.objectContaining({ service_id: 'elec', quantity: 7, unit_price: 3000 })]),
  }));
});

it('gắn công tơ ngay trong hộp, sửa số đầu rồi mất phản hồi lúc ghi chỉ số: đọc lại công tơ vẫn giữ số đầu đã sửa', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const view = render(page());
  await screen.findByRole('button', { name: 'Tạo công tơ' });
  act(() => api.quick!.onCreated({ id: 'new-meter', initial_reading: 125 }));
  fireEvent.change(field('Chỉ số đầu'), { target: { value: '120' } });
  fireEvent.change(field('Chỉ số cuối'), { target: { value: '132' } });
  api.load.mockResolvedValue({ data: [{ id: 'new-meter', initial_reading: 125 }] });
  api.save.mockResolvedValue({ error: { message: 'TypeError: Load failed', details: '', hint: '', code: '' } });
  api.create.mockRejectedValue({ code: '42501', message: 'permission denied' });
  const ready = () => waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo hoá đơn' }).disabled).toBe(false));
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Tạo hoá đơn' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
  view.rerender(page(false));
  view.rerender(page());
  await waitFor(() => expect(api.load).toHaveBeenCalledTimes(2));
  await ready();
  expect(field('Chỉ số đầu').value).toBe('120');
});

it('mở sẵn phòng trên điện thoại vẫn giữ hợp đồng và cho tạo công tơ', async () => {
  api.phone = true;
  render(page());
  await screen.findByRole('button', { name: 'Tạo công tơ' });
  expect(screen.getByRole('combobox', { name: 'Hợp đồng' }).textContent).toContain('c1 - P1');
  expect(api.quick).toMatchObject({ buildingId: 'b1', roomId: 'r1' });
});

it.each([null, 0, 181])('ưu tiên số đã duyệt khi có, nếu chưa có dùng số khởi tạo (chỉ số=%s)', async previous => {
  api.load.mockResolvedValue({ data: [{ id: 'm1', initial_reading: 125 }] });
  api.previous = previous;
  render(page());
  await waitFor(() => expect(field('Chỉ số đầu').disabled).toBe(false));
  expect(field('Chỉ số đầu').value).toBe(previous === 0 ? '' : String(previous ?? 125));
  expect(api.load).toHaveBeenCalledWith(expect.stringContaining('initial_reading'));
  expect(api.quick).toBeNull();
});

it.each([{ error: { code: '42501' } }, { data: null }])('không mời tạo công tơ khi đang tải hoặc lỗi đọc %o', async response => {
  let fail!: () => void;
  api.load.mockReturnValue(new Promise(resolve => { fail = () => resolve(response); }));
  render(page());
  await waitFor(() => expect(api.load).toHaveBeenCalledOnce());
  expect(api.quick).toBeNull();
  fail();
  await screen.findByText(/Chưa tải được công tơ/);
  expect(api.quick).toBeNull();
});

it('bỏ qua kết quả cũ nếu đã đóng và mở lại màn lập hóa đơn', async () => {
  const view = render(page());
  await screen.findByText('Tạo công tơ');
  const late = api.quick!.onCreated;
  view.rerender(page(false));
  api.load.mockResolvedValue({ data: [{ id: 'other', initial_reading: 81 }] });
  view.rerender(page());
  await waitFor(() => expect(field('Chỉ số đầu').value).toBe('81'));
  act(() => late({ id: 'old-meter', initial_reading: 72 }));
  expect(field('Chỉ số đầu').value).toBe('81');
});
