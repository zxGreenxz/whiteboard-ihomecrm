// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { notifyCreditRefund } from '@/lib/customerCreditRefund';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ExcelInvoiceDialog from './ExcelInvoiceDialog';
vi.mock('@/components/meters/MeterForm', () => ({ QuickElectricMeter: () => null }));
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
vi.mock('@/lib/invoiceRentSupport', async original => ({ ...await original<typeof import('@/lib/invoiceRentSupport')>(), quoteInvoiceRentSupport: api.quote, readSavedInvoiceSupportRequest: api.read }));
const prior=vi.hoisted(()=>vi.fn());
vi.mock('@/hooks/useRoomTransferElectric',()=>({useTransferCharges:prior}));
const api = vi.hoisted(() => ({ load: vi.fn(), create: vi.fn(), read: vi.fn(), quote: vi.fn(), toast: vi.fn(), rents: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: api.rents } }));
vi.mock('@/hooks/invoices/useExcelInvoiceData', async original => ({ ...await original<typeof import('@/hooks/invoices/useExcelInvoiceData')>(), fetchExcelInvoiceSource: api.load }));
vi.mock('@/hooks/useInvoices', () => ({ useCreateInvoice: () => ({ mutateAsync: api.create, isPending: false }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org1' }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: [{ id: 'b1', name: 'Building' }] }) }));
// Loaded empty services are valid; undefined now correctly means source unavailable.
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: () => ({ data: [], refetch: async () => ({ data: [] }) }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: api.toast }) }));
vi.mock('@/components/ui/select', async original => { const actual = await original<typeof import('@/components/ui/select')>(); return { ...actual, SelectContent: (props: React.ComponentProps<typeof actual.SelectContent>) => <actual.SelectContent {...props} position="item-aligned" /> }; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
beforeEach(() => {
  prior.mockReturnValue({data:[], refetch: vi.fn()});
  api.rents.mockReset().mockResolvedValue({ data: {}, error: null });
  api.create.mockReset(); api.toast.mockClear(); api.read.mockReset(); api.quote.mockReset();
  api.create.mockResolvedValue({ id: 'created' }); api.read.mockResolvedValue(null); api.quote.mockResolvedValue({ state: 'READY' });
  vi.stubGlobal('PointerEvent', MouseEvent); HTMLElement.prototype.scrollIntoView = vi.fn(); HTMLElement.prototype.hasPointerCapture = vi.fn(() => false); HTMLElement.prototype.releasePointerCapture = vi.fn();
  api.load.mockResolvedValue({ dupRoomNames: [], contracts: [{ id: 'c1', room_id: 'r1', organization_id: 'org1', room: { name: 'Room' }, rent_price: 1000000, rent_support: { revision: 2, schedule: { version: 2, start_billing_month: '2026-09', segments: [{ month_count: 3, monthly_amount: '300000' }, { month_count: 9, monthly_amount: '100000' }] } } }], meterByRoom: new Map(), lastReading: new Map(), creditByContract: new Map([['c1', 50000]]), invoiceCountByContract: new Map(), previousDebtByContract: new Map() });
});
it('recalculates support after loading while preserving manual discount, credit and row edits', async () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ExcelInvoiceDialog open onOpenChange={() => {}} /></QueryClientProvider>);
  fireEvent.keyDown(screen.getAllByRole('combobox')[0], { key: 'ArrowDown' }); fireEvent.keyDown(screen.getByRole('option', { name: 'Building' }), { key: 'Enter' });
  fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '2026-11' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tải dữ liệu' }));
  await screen.findByText('Room');
  const discount = document.querySelector('input[value="350.000"]')!;
  expect(discount).toBeTruthy();
  fireEvent.change(discount, { target: { value: '370000' } });
  fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '2026-12' } });
  await waitFor(() => expect(document.querySelector('input[value="170.000"]')).toBeTruthy());
  expect(screen.getByText('Room')).toBeTruthy();
});
async function loadNovember(onOpenChange = vi.fn(), client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(<QueryClientProvider client={client}><ExcelInvoiceDialog open onOpenChange={onOpenChange} /></QueryClientProvider>);
  fireEvent.keyDown(screen.getAllByRole('combobox')[0], { key: 'ArrowDown' }); fireEvent.keyDown(screen.getByRole('option', { name: 'Building' }), { key: 'Enter' });
  fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '2026-11' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tải dữ liệu' }));
  await screen.findByText('Room');
  await waitFor(() => expect((screen.getByRole('button', { name: /Tạo \d+ hoá đơn/ }) as HTMLButtonElement).disabled).toBe(false));
}
it('Tải dữ liệu lần nữa trong một phút phải chờ giá tháng sau khi máy khác gia hạn', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  const reloadElectric = vi.fn().mockResolvedValue({ data: [] });
  prior.mockReturnValue({ data: [], refetch: reloadElectric });
  // Mở lại hộp với giá tháng còn nằm trong bộ nhớ của lượt trước.
  client.setQueryData(['contract-invoice-rents', 'b1', '2026-11'], { c1: 4200000 });
  const source = await api.load();
  const before = { ...source.contracts[0], rent_price: 4500000 };
  api.load.mockResolvedValue({ ...source, contracts: [before] });
  await loadNovember(vi.fn(), client);
  expect(document.querySelector('input[value="4.500.000"]')).toBeTruthy();
  api.load.mockResolvedValue({ ...source, contracts: [{ ...before, rent_price: 4700000 }] });
  let finish!: () => void;
  api.rents.mockImplementation(async name => name === 'contract_rents_for_month_v1'
    ? new Promise(resolve => { finish = () => resolve({ data: { c1: 4500000 }, error: null }); })
    : { data: {}, error: null });
  fireEvent.click(screen.getByRole('button', { name: 'Tải dữ liệu' }));
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  expect(reloadElectric).toHaveBeenCalledOnce();
  expect(document.querySelector('input[value="4.700.000"]')).toBeNull();
  expect((screen.getByRole('button', { name: /Tạo .* hoá đơn/ }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => finish());
  await waitFor(() => expect(document.querySelector('input[value="4.500.000"]')).toBeTruthy());
  const create = screen.getByRole('button', { name: 'Tạo 1 hoá đơn' }) as HTMLButtonElement;
  await waitFor(() => expect(create.disabled).toBe(false));
  fireEvent.click(create);
  await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
  expect(api.create.mock.calls[0][0].items).toContainEqual(expect.objectContaining({ type: 'RENT', unit_price: 4500000 }));
});

it('sửa giảm trừ theo giá và hỗ trợ đang hiển thị sau khi đổi kỳ có giá nhập tay', async () => {
  const source = await api.load();
  const contract = source.contracts[0];
  api.load.mockResolvedValue({ ...source, creditByContract: new Map(), contracts: [{
    ...contract, rent_support: { ...contract.rent_support, schedule: {
      ...contract.rent_support.schedule, start_billing_month: '2026-12',
    } },
  }] });
  await loadNovember();
  fireEvent.change(document.querySelector('input[value="1.000.000"]')!, { target: { value: '100000' } });
  fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '2026-12' } });
  await waitFor(() => expect(document.querySelector('input[value="1.000.000"]')).toBeTruthy());
  const discount = document.querySelector<HTMLInputElement>('input[value="300.000"]')!;
  expect(discount).toBeTruthy();
  fireEvent.change(discount, { target: { value: '400000' } });
  expect(discount.value).toBe('400.000');
  const submit = screen.getByRole('button', { name: 'Tạo 1 hoá đơn' }) as HTMLButtonElement;
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.create.mock.calls[0][0]).toMatchObject({
    billing_month: '2026-12', discount_amount: 400000, rent_support_context: { manual_discount_amount: '100000' },
  });
});
it('reads one building/month rent map for multiple rooms and writes the combined RENT item', async () => {
  const source = await api.load();
  api.load.mockResolvedValue({ ...source, contracts: [...source.contracts, { id: 'c2', room_id: 'r2', organization_id: 'org1', room: { name: 'Room 2' }, rent_price: 600000 }] });
  api.rents.mockResolvedValue({ data: { c1: 1750000 }, error: null });
  await loadNovember();
  const args = { p_building_id: 'b1', p_billing_month: '2026-11' };
  expect(api.rents.mock.calls).toEqual([['room_transfer_invoice_rents_v1', args], ['contract_rents_for_month_v1', args]]);
  expect(document.querySelector('input[value="1.750.000"]')).toBeTruthy();
  expect(document.querySelector('input[value="600.000"]')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Tạo 2 hoá đơn/ }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  const transferred = api.create.mock.calls.map(([invoice]) => invoice).find(invoice => invoice.contract_id === 'c1');
  expect(transferred.items.filter((item: { type: string }) => item.type === 'RENT')).toMatchObject([{ unit_price: 1750000 }]);
});
it('trả lại dư khi lập hàng loạt, giữ lịch hỗ trợ và phần giảm nhập tay', async () => {
  await loadNovember();
  fireEvent.change(document.querySelector('input[value="350.000"]')!, { target: { value: '400000' } });
  act(() => notifyCreditRefund('c1'));
  await waitFor(() => expect(document.querySelector('input[value="350.000"]')).toBeTruthy());
  const submit = screen.getByRole('button', { name: /Tạo \d+ hoá đơn/ }) as HTMLButtonElement;
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.create.mock.calls[0][0]).toMatchObject({ discount_amount: 350000, applied_credit: 0,
    rent_support_context: { manual_discount_amount: '50000' } });
});
it('retains a manual rent for the current period and blocks the next period when its rent lookup fails', async () => {
  api.rents.mockResolvedValueOnce({ data: { c1: 1600000 }, error: null });
  await loadNovember();
  fireEvent.change(document.querySelector('input[value="1.600.000"]')!, { target: { value: '1550000' } });
  expect(document.querySelector('input[value="1.550.000"]')).toBeTruthy();
  expect((screen.getByRole('button', { name: /Tạo 1 hoá đơn/ }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByTitle(/Khoảng ngày nhập ở đây dùng để chia tiền nước/) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Dùng mức đã tính' }));
  await waitFor(() => expect((screen.getByRole('button', { name: /Tạo 1 hoá đơn/ }) as HTMLButtonElement).disabled).toBe(false));
  api.rents.mockResolvedValueOnce({ data: null, error: new Error('Read failed') });
  fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '2026-12' } });
  await screen.findByText('Chưa tải được tiền thuê của kỳ chuyển phòng.');
  expect((screen.getByRole('button', { name: /Tạo 1 hoá đơn/ }) as HTMLButtonElement).disabled).toBe(true);
  expect(api.create).not.toHaveBeenCalled();
});
it('preserves row edits and blocks quotes and writes while the month is cleared, then recovers on input', async () => {
  await loadNovember();
  fireEvent.change(document.querySelector('input[value="350.000"]')!, { target: { value: '370000' } });
  await waitFor(() => expect((screen.getByRole('button', { name: /Tạo \d+ hoá đơn/ }) as HTMLButtonElement).disabled).toBe(false));
  const priorQuotes = api.quote.mock.calls.length;
  fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '' } });
  expect(screen.getByText('Room')).toBeTruthy();
  expect(document.querySelector('input[value="370.000"]')).toBeTruthy();
  expect(screen.getByText(/Kỳ thanh toán không hợp lệ/)).toBeTruthy();
  const submit = screen.getByRole('button', { name: /Tạo \d+ hoá đơn/ }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  fireEvent.click(submit);
  expect(api.create).not.toHaveBeenCalled();
  expect(api.quote.mock.calls.length).toBe(priorQuotes);
  fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '2026-12' } });
  await waitFor(() => expect(document.querySelector('input[value="170.000"]')).toBeTruthy());
  await waitFor(() => expect(submit.disabled).toBe(false));
});
it.each(['changed month', 'changed content in same month'])('keeps the final old invoice/month recovery visible after an unknown write and %s retry', async change => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const onOpenChange = vi.fn();
  api.create.mockRejectedValueOnce(new Error('lost response'));
  await loadNovember(onOpenChange);
  fireEvent.click(screen.getByRole('button', { name: /Tạo \d+ hoá đơn/ }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(api.toast).toHaveBeenCalled());
  const request = api.create.mock.calls[0][0].rent_support_context.request_id;
  api.read.mockResolvedValue({ id: 'saved11', invoice_number: 'INV-NOVEMBER', billing_month: '2026-11' });
  if (change === 'changed month') fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '2026-12' } });
  else fireEvent.change(document.querySelector('input[value="350.000"]')!, { target: { value: '370000' } });
  await waitFor(() => expect((screen.getByRole('button', { name: /Tạo \d+ hoá đơn/ }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: /Tạo \d+ hoá đơn/ }));
  await waitFor(() => expect(api.read).toHaveBeenCalledWith('org1', 'c1', request));
  await waitFor(() => expect(api.toast.mock.lastCall?.[0].description).toContain('INV-NOVEMBER — kỳ 2026-11'));
  expect(api.toast.mock.lastCall?.[0].description).toContain(`Kỳ ${change === 'changed month' ? '2026-12' : '2026-11'}: 0`);
  expect(api.toast.mock.lastCall?.[0].description).toContain('Nội dung đang nhập chưa được lưu cho dòng này');
  expect(screen.getByText(/INV-NOVEMBER — kỳ 2026-11/)).toBeTruthy();
  expect(screen.getByText(change === 'changed month' ? /Kỳ 2026-12 chưa được tạo cho dòng này/ : /Nội dung đang nhập chưa được lưu cho dòng này/)).toBeTruthy();
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(api.create).toHaveBeenCalledTimes(1);
  errors.mockRestore();
});
it('quotes support with the extra charge line while its description is still empty, and blocks only at create', async () => {
  await loadNovember();
  fireEvent.change(screen.getByLabelText('Thu thêm phòng Room'), { target: { value: '700000' } });
  expect(screen.getByText(/Nhập nội dung thu thêm/)).toBeTruthy();
  // Căn cứ hỗ trợ gồm dòng Khoản thu thêm (OTHER/REVENUE), như form lẻ và máy chủ.
  await waitFor(() => expect(api.quote.mock.lastCall?.[3]).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'OTHER', accounting_class: 'REVENUE', unit_price: 700000 })])));
  await waitFor(() => expect((screen.getByRole('button', { name: /Tạo \d+ hoá đơn/ }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: /Tạo \d+ hoá đơn/ }));
  expect(api.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Cần sửa cột Thu thêm' }));
  expect(api.create).not.toHaveBeenCalled();
});

it('đọc giá cũ theo tháng, cho sửa tay và dùng giá mới khi qua kỳ áp giá', async () => {
  api.rents.mockImplementation(async (name, args) => ({
    data: name === 'contract_rents_for_month_v1' && args.p_billing_month === '2026-11' ? { c1: 900000 } : {}, error: null,
  }));
  await loadNovember();
  const rent = document.querySelector('input[value="900.000"]')!;
  expect(rent).toBeTruthy();
  fireEvent.change(rent, { target: { value: '880000' } });
  expect(document.querySelector('input[value="880.000"]')).toBeTruthy();
  await waitFor(() => expect((screen.getByRole('button', { name: /Tạo 1 hoá đơn/ }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '2026-12' } });
  await waitFor(() => expect(document.querySelector('input[value="1.000.000"]')).toBeTruthy());
});
it('PGRST202 dùng giá hợp đồng, lỗi máy chủ khoá tạo và nút tải lại lấy giá theo kỳ', async () => {
  let code = 'PGRST202';
  api.rents.mockImplementation(async name => name === 'contract_rents_for_month_v1'
    ? code ? { data: null, error: { code } } : {data: {c1: 900000}, error: null}
    : {data: {}, error: null});
  await loadNovember();
  expect(document.querySelector('input[value="1.000.000"]')).toBeTruthy();
  code = '500';
  fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '2026-12' } });
  await screen.findByText('Chưa đọc được giá theo tháng, bấm tải lại');
  const submit = screen.getByRole('button', { name: /Tạo 1 hoá đơn/ }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  code = '';
  fireEvent.click(screen.getByRole('button', {name:'Tải lại'}));
  await waitFor(() => expect(submit.disabled).toBe(false));
  expect(document.querySelector('input[value="900.000"]')).toBeTruthy();
});
it('hiện và gửi đúng một dòng OTHER theo mã khoản, không có chỉ số chính',async()=>{
  const charge='00000000-0000-4000-8000-000000000030';
  prior.mockReturnValue({data:[{id:charge,contract_id:'c1',room_name:'10',previous_reading:1263,current_reading:1399,unit_price:3500,amount:476000,invoiced:false}]});
  await loadNovember();
  const create = screen.getByRole('button', {name:/Tạo 1 hoá đơn/});
  expect(await screen.findByText(/Điện phòng cũ 10/)).toBeTruthy();
  fireEvent.click(create);
  await waitFor(()=>expect(api.create).toHaveBeenCalledTimes(1));
  const lines=api.create.mock.calls[0][0].items.filter((x:{room_transfer_electric_charge_id?:string})=>x.room_transfer_electric_charge_id);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({type:'OTHER',unit_price:476000,room_transfer_electric_charge_id:charge});
  expect(lines[0].previous_reading).toBeUndefined();
  expect(lines[0].current_reading).toBeUndefined();
});

it('tải lại bảng đang mở lấy số điện phòng cũ mới nhất và khoá lập nếu lần đọc kế bị lỗi', async () => {
  const { useTransferCharges } = await vi.importActual<typeof import('@/hooks/useRoomTransferElectric')>('@/hooks/useRoomTransferElectric');
  prior.mockImplementation(useTransferCharges);
  const contract = '00000000-0000-4000-8000-000000000031';
  const source = await api.load();
  api.load.mockResolvedValue({ ...source, contracts: [{ ...source.contracts[0], id: contract }] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  let reading = 1399;
  api.rents.mockImplementation(async name => {
    if (name !== 'room_transfer_electric_charges_v1') return { data: {}, error: null };
    if (!reading) throw new TypeError('Failed to fetch');
    return { data: [{ id: '00000000-0000-4000-8000-000000000030', contract_id: contract, transfer_date: '2026-11-10',
      room_name: '10', previous_reading: 1263, current_reading: reading, unit_price: 3500,
      amount: (reading - 1263) * 3500, invoiced: false }], error: null };
  });
  await loadNovember(vi.fn(), client);
  expect(screen.getByText(/Điện phòng cũ 10/).textContent).toContain('476.000');
  const reload = () => fireEvent.click(screen.getByRole('button', { name: 'Tải dữ liệu' }));
  const submit = () => screen.getByRole<HTMLButtonElement>('button', { name: /Tạo [0-9]+ hoá đơn/ });
  reading = 1400;
  reload();
  await waitFor(() => expect(screen.getByText(/Điện phòng cũ 10/).textContent).toContain('479.500'));
  await waitFor(() => expect(submit().disabled).toBe(false));
  reading = 0;
  reload();
  await waitFor(() => expect(client.getQueryState(['room-transfer-electric', 'b1', undefined])?.status).toBe('error'));
  expect(submit().disabled).toBe(true);
  fireEvent.click(submit());
  expect(api.create).not.toHaveBeenCalled();
});
