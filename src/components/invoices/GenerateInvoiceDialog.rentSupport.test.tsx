// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import GenerateInvoiceDialog from './GenerateInvoiceDialog';
vi.mock('@/components/ui/select', async original => {
  const actual = await original<typeof import('@/components/ui/select')>();
  return { ...actual, SelectContent: (props: React.ComponentProps<typeof actual.SelectContent>) => <actual.SelectContent {...props} position="item-aligned" /> };
});

const api = vi.hoisted(() => ({ create: vi.fn(), plan: vi.fn(), quote: vi.fn(), read: vi.fn(), rents: vi.fn(), sourceBlocked: false, vehiclesFetching: false, vehicles: [] as { license_plate: string; vehicle_type: string; parking_fee: number }[] }));
vi.mock('@/hooks/useInvoices', () => ({ useCreateInvoice: () => ({ mutate: api.create, mutateAsync: api.create, isPending: false }), useExcessAmount: () => ({ data: 50000 }) }));
vi.mock('@/lib/invoiceRentSupport', async original => ({ ...await original<typeof import('@/lib/invoiceRentSupport')>(), readInvoiceRentSupportPlan: api.plan, quoteInvoiceRentSupport: api.quote, readSavedInvoiceSupportRequest: api.read }));
vi.mock('@/hooks/useContracts', () => ({ useContracts: () => ({ data: [{ id: 'c1', status: 'ACTIVE', discounts: { version: 2 }, rent_price: 1000000, room: { id: 'r1', name: 'Room', building_id: 'b1' } }] }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: [], isError: api.sourceBlocked }) }));
vi.mock('@/hooks/useRooms', () => ({ useRooms: () => ({ data: [] }) }));
vi.mock('@/hooks/useVehicles', () => ({ useVehicles: () => ({ data: { data: api.vehicles }, isFetching: api.vehiclesFetching }) }));
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: () => ({ data: [] }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org1' }) }));
vi.mock('@/lib/invoiceHelpers', () => ({ computePreviousDebt: async () => ({ total: 0, sources: [] }), getContractDiscountSlot: async (_: string, { billingMonth }: { billingMonth: string }) => ({ supportRevision: 2, billingMonth, amountPerMonth: billingMonth === '2026-12' ? 100000 : 300000, applicable: true, label: 'Hỗ trợ' }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: api.rents, from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ is: () => ({ neq: () => ({ eq: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) }) }) }) }) }) } }));
vi.mock('./invoice-entry/InvoiceEntryShell', () => ({ InvoiceEntryShell: ({ ctl, onSubmit, submit, validationError, selectors, notice }: React.ComponentProps<typeof import('./invoice-entry/InvoiceEntryShell').InvoiceEntryShell>) => <form onSubmit={onSubmit}>{selectors('desktop').contract}<input aria-label="Tháng" value={ctl.v.billing_month} onChange={e => ctl.set.billingMonth(e.target.value)} /><input aria-label="Giảm trừ" value={ctl.v.discount_amount} onChange={e => ctl.set.discount(Number(e.target.value))} /><input aria-label="Giá thuê" value={ctl.v.rent_price} onChange={e => ctl.set.rent(Number(e.target.value))} /><input aria-label="Ngày thuê từ" value={ctl.v.period_start_date ?? ''} onChange={e => ctl.set.periodStart(e.target.value)} /><button type="button" onClick={ctl.set.addExtra}>Thêm khoản</button><button type="button" onClick={() => ctl.set.extraDescription(0, 'Xe của anh A')}>Đổi tên dòng đầu</button><button type="button" onClick={() => ctl.set.extraPrice(0, 90000)}>Sửa giá dòng đầu</button><button type="button" onClick={() => ctl.set.removeExtra(0)}>Xoá dòng đầu</button><output aria-label="Khoản thêm">{(ctl.v.custom_items ?? []).map(item => `${item.description || 'tự thêm'}=${item.unit_price}`).join(' | ')}</output><div>{validationError}</div>{notice}<button type="submit" disabled={submit.disabled}>Tạo</button></form> }));
afterEach(cleanup);
beforeEach(() => {
  api.rents.mockReset().mockResolvedValue({ data: {}, error: null });
  vi.stubGlobal('PointerEvent', MouseEvent);
  HTMLElement.prototype.scrollIntoView = vi.fn(); HTMLElement.prototype.hasPointerCapture = vi.fn(() => false); HTMLElement.prototype.releasePointerCapture = vi.fn();
  api.sourceBlocked = false; api.vehiclesFetching = false; api.vehicles = [];
  api.create.mockReset().mockResolvedValue({ id: 'created1', invoice_number: 'INV-CREATED', billing_month: '2026-09' }); api.read.mockReset().mockResolvedValue(null);
  api.plan.mockResolvedValue({ revision: 2, schedule: { version: 2, start_billing_month: '2026-09', segments: [{ month_count: 3, monthly_amount: '300000' }, { month_count: 9, monthly_amount: '100000' }] } });
  api.quote.mockImplementation(async (_org, _contract, month) => ({ state: 'READY', plan_revision: 2, billing_month: month, invoice_support: month === '2026-12' ? '100000' : '300000', quote_hash: 'quote' }));
});
function open() {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={query}><GenerateInvoiceDialog open onOpenChange={() => {}} /></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText('Tháng'), { target: { value: '2026-11' } });
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByRole('option', { name: 'c1 - Room' }), { key: 'Enter' });
  return query;
}
it('loads the combined rent for the selected month and keeps a manual edit on refetch', async () => {
  api.rents.mockImplementation(async (_name, args) => ({ data: args.p_billing_month === '2026-11' ? { c1: 1700000 } : {}, error: null }));
  const client = open();
  const rent = screen.getByLabelText('Giá thuê') as HTMLInputElement;
  fireEvent.change(screen.getByLabelText('Tháng'), { target: { value: '2026-11' } });
  await waitFor(() => expect(rent.value).toBe('1700000'));
  expect((screen.getByLabelText('Ngày thuê từ') as HTMLInputElement).disabled).toBe(false);
  fireEvent.change(rent, { target: { value: '1650000' } });
  api.rents.mockResolvedValueOnce({ data: { c1: 1800000 }, error: null });
  await client.invalidateQueries({ queryKey: ['room-transfer-invoice-rents', 'b1', '2026-11'] });
  await waitFor(() => expect(rent.value).toBe('1650000'));
  fireEvent.change(screen.getByLabelText('Tháng'), { target: { value: '2026-12' } });
  await waitFor(() => expect(rent.value).toBe('1000000'));
  expect((screen.getByLabelText('Ngày thuê từ') as HTMLInputElement).disabled).toBe(false);
  expect(api.rents).toHaveBeenCalledWith('room_transfer_invoice_rents_v1', { p_building_id: 'b1', p_billing_month: '2026-12' });
});
it('blocks submit for missing/bad rent data and preserves a price typed while loading', async () => {
  let resolve!: (value: unknown) => void;
  api.rents.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const client = open();
  const submit = screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement;
  const rent = screen.getByLabelText('Giá thuê') as HTMLInputElement;
  expect(submit.disabled).toBe(true);
  fireEvent.change(rent, { target: { value: '990000' } });
  fireEvent.change(screen.getByLabelText('Ngày thuê từ'), { target: { value: '2026-11-01' } });
  resolve({ data: { c1: '900000' }, error: null });
  await waitFor(() => expect(client.getQueryCache().find({ queryKey: ['room-transfer-invoice-rents', 'b1'], exact: false })?.state.status).toBe('error'));
  expect(submit.disabled).toBe(true);
  api.rents.mockResolvedValue({ data: { c1: 800000 }, error: null });
  await client.invalidateQueries({ queryKey: ['room-transfer-invoice-rents'] });
  await screen.findByText(/Tiền thuê kỳ chuyển phòng phải bằng 800.000 đ/);
  expect(submit.disabled).toBe(true);
  expect(rent.value).toBe('990000');
  expect((screen.getByLabelText('Ngày thuê từ') as HTMLInputElement).value).toBe('2026-11-01');
  fireEvent.click(screen.getByRole('button', { name: 'Dùng mức thuê đã tính' }));
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.create.mock.calls[0][0].items).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'RENT', unit_price: 800000 })]));
});
it('preserves manual discount and credit when November changes to December', async () => {
  open();
  // Only one available contract is auto-selected by the existing dialog.
  fireEvent.change(screen.getByLabelText('Tháng'), { target: { value: '2026-11' } });
  await waitFor(() => expect((screen.getByLabelText('Giảm trừ') as HTMLInputElement).value).toBe('350000'));
  fireEvent.change(screen.getByLabelText('Giảm trừ'), { target: { value: '370000' } });
  fireEvent.change(screen.getByLabelText('Tháng'), { target: { value: '2026-12' } });
  await waitFor(() => expect((screen.getByLabelText('Giảm trừ') as HTMLInputElement).value).toBe('170000'));
  await waitFor(() => expect((screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
  await waitFor(() => expect(api.create).toHaveBeenCalled());
  expect(api.create.mock.calls[0][0]).toMatchObject({ discount_amount: 170000, applied_credit: 50000, rent_support_context: { version: 1, manual_discount_amount: '20000', expected_plan_revision: 2 } });
});
it('retains the request UUID across an unchanged failed attempt and reads its saved result', async () => {
  api.create.mockRejectedValue(new Error('definitive rejection'));
  open();
  await waitFor(() => expect((screen.getByLabelText('Giảm trừ') as HTMLInputElement).value).toBe('350000'));
  await waitFor(() => expect((screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  expect(api.create.mock.calls[0][0].rent_support_context.request_id).toBe(api.create.mock.calls[1][0].rent_support_context.request_id);
  expect(api.read).toHaveBeenCalled();
});
it('blocks writes and shows a check error when the support quote fails', async () => {
  api.quote.mockRejectedValue(new Error('transport error'));
  open();
  await waitFor(() => expect(screen.getByText(/Không kiểm tra được hỗ trợ/)).toBeTruthy());
  expect((screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement).disabled).toBe(true);
  expect(api.create).not.toHaveBeenCalled();
});
it('reports a saved old request after the form changes instead of writing a second invoice', async () => {
  api.create.mockRejectedValue(new TypeError('Failed to fetch'));
  open();
  await waitFor(() => expect((screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  const request = api.create.mock.calls[0][0].rent_support_context.request_id;
  api.read.mockResolvedValue({ id: 'saved1', invoice_number: 'INV-SAVED', billing_month: '2026-09' });
  fireEvent.change(screen.getByLabelText('Tháng'), { target: { value: '2026-12' } });
  await waitFor(() => expect((screen.getByLabelText('Giảm trừ') as HTMLInputElement).value).toBe('150000'));
  fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
  await waitFor(() => expect(api.read).toHaveBeenCalledWith('org1', 'c1', request, undefined));
  expect(api.create).toHaveBeenCalledTimes(1);
});
it('does not replace the pending request when its exact readback fails', async () => {
  api.create.mockRejectedValue(new Error('definitive rejection'));
  open();
  await waitFor(() => expect((screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  api.read.mockRejectedValue(new Error('cannot verify'));
  fireEvent.change(screen.getByLabelText('Tháng'), { target: { value: '2026-12' } });
  await waitFor(() => expect((screen.getByLabelText('Giảm trừ') as HTMLInputElement).value).toBe('150000'));
  fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
  await waitFor(() => expect(api.read).toHaveBeenCalled());
  expect(api.create).toHaveBeenCalledTimes(1);
});
it.each(['reconcile', 'source'])('keeps only the old readback when %s blocks a changed ready create form', async block => {
  api.create.mockRejectedValue(block === 'reconcile' ? new TypeError('Failed to fetch') : new Error('definitive rejection'));
  open();
  await waitFor(() => expect((screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  const request = api.create.mock.calls[0][0].rent_support_context.request_id;
  api.sourceBlocked = block === 'source';
  fireEvent.change(screen.getByLabelText('Tháng'), { target: { value: '2026-12' } });
  await waitFor(() => expect((screen.getByLabelText('Giảm trừ') as HTMLInputElement).value).toBe('150000'));
  fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
  await waitFor(() => expect(api.read).toHaveBeenCalledTimes(1));
  expect(api.create).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
  await waitFor(() => expect(api.read).toHaveBeenCalledTimes(2));
  expect(api.read.mock.calls).toEqual([['org1', 'c1', request, undefined], ['org1', 'c1', request, undefined]]);
  api.read.mockResolvedValue({ id: 'old11', invoice_number: 'INV-NOVEMBER', billing_month: '2026-11' });
  fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
  await waitFor(() => expect(api.read).toHaveBeenCalledTimes(3));
  expect(api.read).toHaveBeenLastCalledWith('org1', 'c1', request, undefined);
  expect(api.create).toHaveBeenCalledTimes(1);
});
it('phí gửi xe đổi mà số xe giữ nguyên thì hoá đơn mang phí mới', async () => {
  api.vehicles = [{ license_plate: '59A1-123.45', vehicle_type: 'MOTORBIKE', parking_fee: 100000 }]; // bản máy còn giữ
  open();
  await waitFor(() => expect((screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement).disabled).toBe(false));
  api.vehicles = [{ license_plate: '59A1-123.45', vehicle_type: 'MOTORBIKE', parking_fee: 150000 }]; // lượt làm tươi về
  fireEvent.change(screen.getByLabelText('Ngày thuê từ'), { target: { value: '2026-11-01' } }); // vẽ lại
  await waitFor(() => expect((screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  const parking = (api.create.mock.calls[0][0].items as { description?: string; unit_price: number }[]).filter((item) => item.description?.startsWith('Phí gửi xe'));
  expect(parking.map((item) => item.unit_price)).toEqual([150000]);
});
it('danh sách xe đang làm tươi thì chưa cho tạo; phí mới về chỉ thay dòng gửi xe, giữ khoản người dùng tự thêm', async () => {
  const xe = (plate: string, fee: number) => ({ license_plate: plate, vehicle_type: 'MOTORBIKE', parking_fee: fee });
  const submit = () => (screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement).disabled;
  const lines = () => screen.getByLabelText('Khoản thêm').textContent;
  let day = 1;
  const redraw = () => fireEvent.change(screen.getByLabelText('Ngày thuê từ'), { target: { value: `2026-11-0${day++}` } });
  api.vehicles = [xe('A', 100000), xe('B', 50000)];
  open();
  await waitFor(() => expect(submit()).toBe(false));
  api.vehiclesFetching = true; redraw();
  expect(submit()).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Thêm khoản' }));
  api.vehiclesFetching = false; api.vehicles = [xe('B', 50000), xe('A', 100000)]; redraw(); // cùng xe, cùng phí, khác thứ tự
  expect(lines()).toBe('Phí gửi xe A=100000 | Phí gửi xe B=50000 | tự thêm=0');
  api.vehicles = [xe('A', 120000), xe('B', 50000)]; redraw();
  await waitFor(() => expect(lines()).toBe('Phí gửi xe A=120000 | Phí gửi xe B=50000 | tự thêm=0'));
  await waitFor(() => expect(submit()).toBe(false));
});
it.each([
  ['Đổi tên dòng đầu', 'Phí gửi xe B=50000 | Xe của anh A=100000'],
  ['Sửa giá dòng đầu', 'Phí gửi xe B=50000 | Phí gửi xe A=90000'],
  ['Xoá dòng đầu', 'Phí gửi xe B=50000'],
])('%s rồi phí của xe đó đổi: giữ ý người dùng, không điền lại dòng thứ hai cho cùng một xe', async (action, expected) => {
  const xe = (plate: string, fee: number) => ({ license_plate: plate, vehicle_type: 'MOTORBIKE', parking_fee: fee });
  const lines = () => screen.getByLabelText('Khoản thêm').textContent;
  api.vehicles = [xe('A', 100000), xe('B', 50000)];
  open();
  await waitFor(() => expect(lines()).toBe('Phí gửi xe A=100000 | Phí gửi xe B=50000'));
  fireEvent.click(screen.getByRole('button', { name: action }));
  api.vehicles = [xe('A', 120000), xe('B', 50000)];
  fireEvent.change(screen.getByLabelText('Ngày thuê từ'), { target: { value: '2026-11-01' } });
  await waitFor(() => expect(lines()).toBe(expected));
});
