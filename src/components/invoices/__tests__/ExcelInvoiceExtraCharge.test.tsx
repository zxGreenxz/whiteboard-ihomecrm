// @vitest-environment jsdom
vi.mock('@/hooks/useRoomTransferElectric', () => { const data: never[] = []; return { useTransferCharges: () => ({ data, refetch: async () => ({ data }) }) }; });
// Mode Excel: cột «Thu thêm» (một dòng «Khoản thu thêm» như form lẻ) và ô «Nợ cũ» chỉ do máy tính.
// Án lệ 12/2026: ô Nợ cũ gõ tay được ⇒ khoản thu thêm bị nhét vào nợ cũ ⇒ hoá đơn không thu được tiền.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ExcelInvoiceDialog from '../ExcelInvoiceDialog';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

type QuickMeterProps = React.ComponentProps<typeof import('@/components/meters/MeterForm').QuickElectricMeter>;
const quickMeter = vi.fn<(props: QuickMeterProps) => void>();
vi.mock('@/components/meters/MeterForm', () => ({
  QuickElectricMeter: (props: QuickMeterProps) =>
    <button disabled={props.disabled} onClick={() => quickMeter(props)}>Tạo công tơ điện phòng {props.roomName}</button>,
}));
const api = vi.hoisted(() => ({ load: vi.fn(), meter: vi.fn(), rents: vi.fn(), debt: vi.fn(), create: vi.fn(), toast: vi.fn(), buildingServices: vi.fn(), refetch: vi.fn() }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'user' }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: async (name: string, args: unknown) =>
    ['create_invoice_v1', 'create_invoice_with_credit_v1'].includes(name)
      ? api.create(name, args) : api.rents(name, args),
  from: (table: string) => ({ insert: (value: unknown) => api.meter(table, value) }),
} }));
vi.mock('@/hooks/invoices/useExcelInvoiceData', async original => ({ ...await original<typeof import('@/hooks/invoices/useExcelInvoiceData')>(), fetchExcelInvoiceSource: api.load, fetchPreviousDebtForContract: api.debt }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org1' }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: [{ id: 'b1', name: 'Toà A', organization_id: 'org1' }, { id: 'b2', name: 'Toà B' }] }) }));
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: () => ({ data: api.buildingServices(), refetch: api.refetch, isLoading: false, isError: false }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: api.toast }) }));
vi.mock('@/components/ui/select', async original => { const actual = await original<typeof import('@/components/ui/select')>(); return { ...actual, SelectContent: (props: React.ComponentProps<typeof actual.SelectContent>) => <actual.SelectContent {...props} position="item-aligned" /> }; });

type Debt = { total: number; sources: Array<{ type: string; id: string; amount: number; label: string }> };
const source = (room: string, contract: string, debt?: Debt) => ({
  dupRoomNames: [], contracts: [{ id: contract, room_id: `r-${contract}`, organization_id: 'org1', room: { name: room }, rent_price: 1_000_000 }],
  meterByRoom: new Map(), lastReading: new Map(), creditByContract: new Map(), invoiceCountByContract: new Map(),
  previousDebtByContract: new Map(debt ? [[contract, debt]] : []),
});
const oldInvoice = (amount: number) => ({ type: 'invoice', id: 'old-1', amount, label: 'Hoá đơn kỳ trước' });

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });
beforeEach(() => {
  api.rents.mockReset().mockResolvedValue({ data: {}, error: null });
  api.load.mockReset(); api.debt.mockReset(); api.create.mockReset().mockResolvedValue({ data: { id: 'created', invoice_number: 'HD-1' }, error: null }); api.toast.mockClear();
  api.meter.mockReset().mockResolvedValue({ error: null });
  quickMeter.mockClear();
  api.buildingServices.mockReset().mockReturnValue([]);
  api.refetch.mockReset().mockImplementation(async () => ({ data: api.buildingServices() }));
  vi.stubGlobal('PointerEvent', MouseEvent); HTMLElement.prototype.scrollIntoView = vi.fn(); HTMLElement.prototype.hasPointerCapture = vi.fn(() => false); HTMLElement.prototype.releasePointerCapture = vi.fn();
});

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ExcelInvoiceDialog open onOpenChange={() => {}} /></QueryClientProvider>);
  fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '2026-11' } });
  return client;
}
async function load(building: string, room: string) {
  fireEvent.keyDown(screen.getAllByRole('combobox')[0], { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByRole('option', { name: building }), { key: 'Enter' });
  fireEvent.click(screen.getByRole('button', { name: 'Tải dữ liệu' }));
  await screen.findByText(room);
  await waitFor(() => expect((screen.getByRole('button', { name: /Tạo \d+ hoá đơn/ }) as HTMLButtonElement).disabled).toBe(false));
}
const rowOf = (room: string) => screen.getByText(room).closest('tr')!;
const money = (text: string | null | undefined) => Number((text ?? '').replace(/\D/g, ''));
const rowTotal = (room: string) => money(rowOf(room).querySelector('td:last-child span')?.textContent);
const debtShown = (room: string) => screen.getByLabelText(`Nợ cũ phòng ${room}`).textContent;

async function openWithCredit(promotion: number, debt?: Debt) {
  const data = source('P101', 'c1', debt);
  data.meterByRoom.set('r-c1', 'm1');
  data.lastReading.set('m1', 1000);
  data.creditByContract.set('c1', 3_500_000);
  api.load.mockResolvedValue({ ...data, contracts: [{
    ...data.contracts[0], rent_price: 2_700_000,
    discounts: { months: 2, amount_per_month: promotion },
    contract_services: [{ service_id: 'elec', unit_price: 3000, service: { name: 'Điện' } }],
  }] });
  open();
  await load('Toà A', 'P101');
  const headers = Array.from(document.querySelectorAll('thead th'), h => h.textContent);
  const input = (label: string) => rowOf('P101').cells[headers.indexOf(label)].querySelector('input')!;
  fireEvent.change(input('Chỉ số cuối'), { target: { value: '1100' } });
  return { submit: screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo 1 hoá đơn' }), input };
}

it('đổi chỉ số cuối sau khi sửa tay tiền điện tính lại cả ô tiền, tổng và dòng hoá đơn', async () => {
  const { submit, input } = await openWithCredit(0);
  const amount = input('Tiền điện');
  const reading = input('Chỉ số cuối');
  fireEvent.change(amount, { target: { value: '0' } });
  fireEvent.change(reading, { target: { value: '1050' } });
  expect(money(amount.value)).toBe(150_000);

  fireEvent.change(amount, { target: { value: '90000' } });
  fireEvent.change(reading, { target: { value: '1050,00' } });
  fireEvent.change(input('Giảm trừ'), { target: { value: '0' } });
  expect(money(amount.value)).toBe(90_000);
  expect(rowTotal('P101')).toBe(2_790_000);
  fireEvent.change(reading, { target: { value: '1060' } });
  expect(money(amount.value)).toBe(180_000);
  expect(rowTotal('P101')).toBe(2_880_000);

  fireEvent.click(submit);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.create.mock.calls[0][1]).toMatchObject({
    p_total_amount: 2_880_000,
    p_items: expect.arrayContaining([expect.objectContaining({
      service_id: 'elec', previous_reading: 1000, current_reading: 1060, quantity: 60, unit_price: 3000, amount: 180_000,
    })]),
  });
});

it('đổi chỉ số đầu sau khi sửa tay tiền điện về 0 thì báo đúng lý do hai số bằng nhau', async () => {
  const { submit, input } = await openWithCredit(0);
  fireEvent.change(input('Tiền điện'), { target: { value: '0' } });
  fireEvent.click(screen.getByTitle('Sửa tay chỉ số đầu'));
  fireEvent.change(input('Chỉ số đầu'), { target: { value: '1100' } });
  fireEvent.click(submit);
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog.textContent).toContain('Số cuối bằng số đầu');
  expect(api.create).not.toHaveBeenCalled();
});

it.each([0, 200_000])('dư 3.500.000, không cọc hoặc nợ cũ, tạo một lần với khuyến mãi %s', async promotion => {
  const { submit, input } = await openWithCredit(promotion);
  expect(money(input('Giảm trừ').value)).toBe(3_500_000 + promotion);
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

it.each([0, 200_000])('vượt trần tiền dư chưa ghi điện, sửa số rồi ghi một lần với khuyến mãi %s', async promotion => {
  const { submit, input } = await openWithCredit(promotion, { total: 5_000_000, sources: [oldInvoice(5_000_000)] });
  fireEvent.click(submit);
  const limit = (3_000_000 - promotion).toLocaleString('vi-VN');
  await within(rowOf('P101')).findByText(`Tiền dư chỉ trừ được vào tiền phòng và dịch vụ tháng này, tối đa ${limit}đ.`);
  expect(api.meter).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.change(input('Giảm trừ'), { target: { value: '3000000' } });
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.meter).toHaveBeenCalledTimes(1);
  expect(api.meter).toHaveBeenCalledWith('meter_readings', expect.objectContaining({
    meter_id: 'm1', previous_reading: 1000, current_reading: 1100,
  }));
  expect(api.create.mock.calls[0][0]).toBe('create_invoice_with_credit_v1');
  expect(api.create.mock.calls[0][1]).toMatchObject({
    p_discount_amount: 3_000_000, p_applied_credit: 3_000_000 - promotion, p_previous_debt: 5_000_000,
    p_non_credit_discount_amount: promotion,
    p_items: expect.arrayContaining([
      expect.objectContaining({ service_id: 'elec', previous_reading: 1000, current_reading: 1100, quantity: 100 }),
    ]),
  });
});

// Codex soát lượt 3 (29/12/2026): sổ chỉ số chỉ giữ hai số lẻ. Gửi ba số lẻ thì sổ và hoá đơn lệch nhau, lần lập lại lại tưởng là số khác.
it('nhập chỉ số ba số lẻ: sổ chỉ số và hoá đơn cùng một số hai số lẻ', async () => {
  const { submit, input } = await openWithCredit(0);
  fireEvent.change(input('Chỉ số cuối'), { target: { value: '1100,126' } });
  fireEvent.click(submit);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.meter).toHaveBeenCalledWith('meter_readings', expect.objectContaining({ previous_reading: 1000, current_reading: 1100.13 }));
  expect(api.create.mock.calls[0][1].p_items).toContainEqual(expect.objectContaining({ service_id: 'elec', previous_reading: 1000, current_reading: 1100.13 }));
});

it('đặt cột Thu thêm sau Phí Dịch Vụ, trước Giảm trừ', async () => {
  api.load.mockResolvedValue(source('P101', 'c1'));
  open(); await load('Toà A', 'P101');
  const headers = Array.from(document.querySelectorAll('thead th')).map(th => th.textContent);
  expect(headers.slice(headers.indexOf('Phí Dịch Vụ'), headers.indexOf('Phí Dịch Vụ') + 4)).toEqual(['Phí Dịch Vụ', 'Thu thêm', 'Giảm trừ', 'Nợ cũ']);
  expect(rowOf('P101').children).toHaveLength(headers.length);
});

it('bỏ chọn tất cả rồi chọn lại một phòng và đổi tháng chỉ tạo hoá đơn của phòng đó', async () => {
  const data = source('P101', 'c1');
  api.load.mockResolvedValue({ ...data, contracts: [
    ...data.contracts, ...source('P102', 'c2').contracts, ...source('P103', 'c3').contracts,
  ] });
  open(); await load('Toà A', 'P101');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn tất cả phòng có thể tích chung' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn phòng P102' }));
  expect(screen.getByRole('button', { name: 'Tạo 1 hoá đơn' })).toBeTruthy();
  fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '2026-12' } });

  const submit = screen.getByRole('button', { name: /Tạo \d+ hoá đơn/ });
  await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(api.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Đã tạo hoá đơn' })));
  expect(api.create.mock.calls.map(([, args]) => args.p_contract_id)).toEqual(['c2']);
  expect(api.create.mock.calls[0][1].p_billing_month).toBe('2026-12');
});

it('chọn riêng một phòng rồi đổi kỳ đi và về không gửi thêm phòng đổi tình trạng sắp trả', async () => {
  const data = source('P201', 'c1');
  api.load.mockResolvedValue({ ...data, contracts: [
    data.contracts[0],
    { ...source('P202', 'c2').contracts[0], expected_move_out_date: '2026-12-15' },
  ] });
  open(); await load('Toà A', 'P201');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn tất cả phòng có thể tích chung' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn phòng P201' }));
  const month = document.querySelector('input[type="month"]')!;
  for (const value of ['2026-12', '2026-11']) {
    fireEvent.change(month, { target: { value } });
    expect(screen.getByRole('checkbox', { name: 'Chọn phòng P202' }).getAttribute('aria-checked')).toBe('false');
  }
  const submit = screen.getByRole('button', { name: 'Tạo 1 hoá đơn' });
  await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(api.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Đã tạo hoá đơn' })));
  expect(api.create.mock.calls.map(([, args]) => args.p_contract_id)).toEqual(['c1']);
  expect(api.create.mock.calls[0][1].p_billing_month).toBe('2026-11');
});

it('lùi kỳ sau khi bỏ chọn tất cả không tự thêm cả phòng trước đó bị loại do sắp trả', async () => {
  const data = source('P101', 'c1');
  api.load.mockResolvedValue({ ...data, contracts: [
    ...data.contracts, { ...source('P102', 'c2').contracts[0], expected_move_out_date: '2026-11-15' },
  ] });
  open(); await load('Toà A', 'P101');
  const bulk = screen.getByRole('checkbox', { name: 'Chọn tất cả phòng có thể tích chung' });
  fireEvent.click(bulk);
  const month = document.querySelector('input[type="month"]')!;
  fireEvent.change(month, { target: { value: '2026-10' } });
  expect(screen.getByRole('button', { name: 'Tạo 0 hoá đơn' })).toBeTruthy();
  fireEvent.click(bulk);
  expect(screen.getByRole('button', { name: 'Tạo 2 hoá đơn' })).toBeTruthy();
  fireEvent.change(month, { target: { value: '2026-11' } });
  expect(screen.getByRole('checkbox', { name: 'Chọn phòng P102' }).getAttribute('aria-checked')).toBe('false');
  expect(screen.getByRole('button', { name: 'Tạo 1 hoá đơn' })).toBeTruthy();
});

it('bảng nhận PDV theo giá toà và ghi riêng khi hợp đồng có giá khác', async () => {
  api.buildingServices.mockReturnValue([{ is_active: true, service_id: 'pdv', service: { name: 'PDV', fee_type: 'TIEN_PHI_DICH_VU', unit_price: 200_000 } }]);
  const data = source('P201', 'c1');
  const roomWithOwnFee = source('P202', 'c2').contracts[0];
  api.load.mockResolvedValue({ ...data, contracts: [data.contracts[0], {
    ...roomWithOwnFee,
    contract_services: [{ service_id: 'pdv-private', unit_price: 150_000, service: { name: 'PDV riêng', fee_type: 'TIEN_PHI_DICH_VU' } }],
  }] });
  open(); await load('Toà A', 'P201');

  const fee = (room: string) => money((screen.getByLabelText(`Phí dịch vụ phòng ${room}`) as HTMLInputElement).value);
  expect(fee('P201')).toBe(200_000);
  expect(fee('P202')).toBe(150_000);
  expect(within(rowOf('P202')).getByText('Giá riêng của hợp đồng')).toBeTruthy();
  expect(within(rowOf('P201')).queryByText('Giá riêng của hợp đồng')).toBeNull();
});

it('bỏ tích phòng sắp trả, tính lại khi đổi kỳ và giữ phòng đã tích tay ngoài thao tác tích chung', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-01T00:00:00Z'));
  const data = source('P201', 'c1');
  api.load.mockResolvedValue({ ...data, contracts: [
    data.contracts[0],
    { ...source('P202', 'c2').contracts[0], expected_move_out_date: '2026-11-15' },
    { ...source('P203', 'c3').contracts[0], expected_move_out_date: '2026-10-15' },
    { ...source('P204', 'c4').contracts[0], expected_move_out_date: '2026-11-30' },
    { ...source('P205', 'c5').contracts[0], expected_move_out_date: '2026-12-15' },
  ] });
  open(); await load('Toà A', 'P201');

  const selected = (room: string) => screen.getByRole('checkbox', { name: `Chọn phòng ${room}` });
  const bulk = screen.getByRole('checkbox', { name: 'Chọn tất cả phòng có thể tích chung' });
  expect(selected('P202').getAttribute('aria-checked')).toBe('false');
  expect(selected('P203').getAttribute('aria-checked')).toBe('false');
  expect(selected('P204').getAttribute('aria-checked')).toBe('true');
  expect(screen.getByText('Sắp trả 15/11')).toBeTruthy();
  expect(screen.getByText(/nhập 01\/11 tới 15\/11/)).toBeTruthy();
  expect(screen.getByText('Đã quá ngày báo trả 15/10, kiểm lại hợp đồng')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Tạo 3 hoá đơn' })).toBeTruthy();

  fireEvent.click(bulk);
  expect(screen.getByRole('button', { name: 'Tạo 0 hoá đơn' })).toBeTruthy();
  fireEvent.click(bulk);
  expect(screen.getByRole('button', { name: 'Tạo 3 hoá đơn' })).toBeTruthy();
  expect(selected('P202').getAttribute('aria-checked')).toBe('false');
  fireEvent.click(selected('P202'));
  fireEvent.click(selected('P201'));
  expect(screen.getByText('Sắp trả 15/11')).toBeTruthy();

  fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '2026-12' } });
  expect(screen.getByText('Sắp trả 15/12')).toBeTruthy();
  expect(screen.getByText(/nhập 01\/12 tới 15\/12/)).toBeTruthy();
  expect(selected('P201').getAttribute('aria-checked')).toBe('false');
  expect(selected('P202').getAttribute('aria-checked')).toBe('true');
  expect(selected('P204').getAttribute('aria-checked')).toBe('false');
  expect(selected('P205').getAttribute('aria-checked')).toBe('false');
  fireEvent.click(bulk);
  expect(selected('P201').getAttribute('aria-checked')).toBe('true');
  expect(selected('P202').getAttribute('aria-checked')).toBe('true');
  expect(selected('P205').getAttribute('aria-checked')).toBe('false');
  expect(api.load).toHaveBeenCalledTimes(1);
});

it('tạo công tơ tại Chỉ số đầu chỉ cập nhật đúng phòng, giữ các chỉnh sửa và dùng số lắp đặt khi lập hoá đơn', async () => {
  const data = source('P202', 'c2');
  api.load.mockResolvedValue({ ...data, contracts: [
    { ...data.contracts[0], contract_services: [{ service_id: 'elec', unit_price: 3000, service: { name: 'Điện' } }] },
    source('P201', 'c1').contracts[0],
  ], meterByRoom: new Map([['r-c1', 'm1']]), lastReading: new Map([['m1', 120]]) });
  open(); await load('Toà A', 'P202');
  expect(screen.queryByRole('button', { name: 'Tạo công tơ điện phòng P201' })).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn phòng P201' }));
  fireEvent.change(screen.getByLabelText('Chỉ số cuối phòng P201'), { target: { value: '145' } });
  fireEvent.change(screen.getByLabelText('Thu thêm phòng P202'), { target: { value: '20000' } });
  fireEvent.change(screen.getByLabelText('Nội dung thu thêm phòng P202'), { target: { value: 'Gửi xe' } });
  const current = screen.getByLabelText<HTMLInputElement>('Chỉ số cuối phòng P202');
  expect(current.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Tạo công tơ điện phòng P202' }));
  const [props] = quickMeter.mock.calls[0];
  expect(props).toMatchObject({ buildingId: 'b1', buildingName: 'Toà A', buildingOrganizationId: 'org1', roomId: 'r-c2', roomName: 'P202' });
  act(() => props.onCreated({ id: 'm2', initial_reading: 321.5 }));
  expect(api.load).toHaveBeenCalledTimes(1);
  expect(within(rowOf('P202')).getByText('321,5')).toBeTruthy();
  expect(current.disabled).toBe(false);
  expect(current.value).toBe('');
  expect(screen.getByLabelText<HTMLInputElement>('Chỉ số cuối phòng P201').value).toBe('145');
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.change(current, { target: { value: '331.5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tạo 1 hoá đơn' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.meter).toHaveBeenCalledWith('meter_readings', expect.objectContaining({
    meter_id: 'm2', previous_reading: 321.5, current_reading: 331.5,
  }));
  expect(api.create.mock.calls[0][1]).toMatchObject({
    p_contract_id: 'c2', p_items: expect.arrayContaining([
      expect.objectContaining({ service_id: 'elec', previous_reading: 321.5, current_reading: 331.5, quantity: 10, amount: 30000 }),
      expect.objectContaining({ type: 'OTHER', description: 'Gửi xe', unit_price: 20000 }),
    ]),
  });
});

it('không gắn kết quả tạo công tơ về muộn sau khi chuyển kỳ', async () => {
  api.load.mockResolvedValue(source('P201', 'c1'));
  open(); await load('Toà A', 'P201');
  fireEvent.click(screen.getByRole('button', { name: 'Tạo công tơ điện phòng P201' }));
  const [props] = quickMeter.mock.calls[0];
  fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '2026-12' } });
  act(() => props.onCreated({ id: 'm1', initial_reading: 888 }));
  expect(screen.getByLabelText<HTMLInputElement>('Chỉ số cuối phòng P201').disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Tạo công tơ điện phòng P201' })).toBeTruthy();
});

it('hỏi lý do điện 0đ của phòng đã tích, giữ số đã nhập và chỉ tạo khi xác nhận', async () => {
  const data = source('P201', 'c1');
  api.load.mockResolvedValue({ ...data, contracts: [
    data.contracts[0],
    source('P202', 'c2').contracts[0],
    source('P203', 'c3').contracts[0],
  ], meterByRoom: new Map([['r-c1', 'm1'], ['r-c2', 'm2']]), lastReading: new Map([['m1', 6200], ['m2', 1000]]) });
  let resolveCreation!: () => void;
  api.create.mockImplementation(() => new Promise(resolve => { resolveCreation = () => resolve({ data: { id: 'created', invoice_number: 'HD-1' }, error: null }); }));
  open(); await load('Toà A', 'P201');
  expect(within(rowOf('P201')).queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn phòng P202' }));
  const reading = screen.getByLabelText('Chỉ số cuối phòng P201') as HTMLInputElement;
  fireEvent.change(reading, { target: { value: '5279' } });
  expect(within(rowOf('P201')).getByRole('alert').textContent).toContain('Số cuối 5.279 thấp hơn số đầu 6.200');
  const create = () => screen.getByRole('button', { name: 'Tạo 2 hoá đơn' });
  fireEvent.click(create());
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog.textContent).toContain('Số 5.279 sẽ không được lưu');
  expect(dialog.textContent).toContain('Không có đồng hồ trên máy: P203');
  expect(dialog.textContent).not.toContain('P202');
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Quay lại sửa' }));
  expect(money(reading.value)).toBe(5279);
  expect(api.create).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn phòng P203' }));
  fireEvent.click(screen.getByRole('button', { name: 'Tạo 1 hoá đơn' }));
  const confirm = within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Đúng, vẫn lập điện 0đ' });
  act(() => { confirm.click(); confirm.click(); });
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  const items = api.create.mock.calls[0][1].p_items as Array<{ description: string }>;
  expect(items.some(item => /tiền điện/i.test(item.description))).toBe(false);
  expect((screen.getByRole('button', { name: 'Đang tạo...' }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => resolveCreation());
});

it('bảng cả toà báo chờ khi xác nhận điện 0đ lúc đang tải lại và hỏi lại ở lần Tạo sau', async () => {
  api.load.mockResolvedValue({ ...source('P201', 'c1'), meterByRoom: new Map([['r-c1', 'm1']]), lastReading: new Map([['m1', 1000]]) });
  const client = open();
  await load('Toà A', 'P201');
  const create = screen.getByRole('button', { name: 'Tạo 1 hoá đơn' }) as HTMLButtonElement;
  fireEvent.click(create);
  const confirm = await screen.findByRole('button', { name: 'Đúng, vẫn lập điện 0đ' });
  let finish!: () => void;
  api.rents.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ data: {}, error: null }); }));
  void client.invalidateQueries({ queryKey: ['room-transfer-invoice-rents', 'b1', '2026-11'] });
  await waitFor(() => expect(create.disabled).toBe(true));
  fireEvent.click(confirm);
  expect(api.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Chưa tạo hoá đơn. Máy đang tải lại số liệu, đợi vài giây rồi bấm Tạo lại' }));
  await act(async () => finish());
  await waitFor(() => expect(create.disabled).toBe(false));
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.click(create);
  await screen.findByRole('alertdialog');
  expect(api.create).not.toHaveBeenCalled();
});

it('đổi kỳ sau khi bỏ tích chung chỉ đổi dấu tích của phòng đổi tình trạng sắp trả', async () => {
  const data = source('P201', 'c1');
  api.load.mockResolvedValue({ ...data, contracts: [
    data.contracts[0],
    { ...source('P202', 'c2').contracts[0], expected_move_out_date: '2026-12-15' },
  ] });
  open(); await load('Toà A', 'P201');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn tất cả phòng có thể tích chung' }));
  const month = document.querySelector('input[type="month"]')!;
  fireEvent.change(month, { target: { value: '' } });
  fireEvent.change(month, { target: { value: '2026-12' } });
  expect(screen.getByRole('button', { name: 'Tạo 0 hoá đơn' })).toBeTruthy();
  fireEvent.change(month, { target: { value: '2026-11' } });
  expect(screen.getByRole('checkbox', { name: 'Chọn phòng P202' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('checkbox', { name: 'Chọn phòng P201' }).getAttribute('aria-checked')).toBe('false');
});

it('thu thêm cộng vào tổng, thiếu nội dung thì báo tại dòng và không tạo; đủ thì thành một dòng Khoản thu thêm', async () => {
  api.load.mockResolvedValue(source('P101', 'c1'));
  open(); await load('Toà A', 'P101');
  const before = rowTotal('P101');
  fireEvent.change(screen.getByLabelText('Thu thêm phòng P101'), { target: { value: '700000' } });
  expect(rowTotal('P101')).toBe(before + 700_000);
  expect(within(rowOf('P101')).getByRole('alert').textContent).toMatch(/Nhập nội dung thu thêm/);
  fireEvent.click(screen.getByRole('button', { name: 'Tạo 1 hoá đơn' }));
  expect(api.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive', title: 'Cần sửa cột Thu thêm' }));
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Nội dung thu thêm phòng P101'), { target: { value: 'Phí gửi xe' } });
  expect(within(rowOf('P101')).queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Tạo 1 hoá đơn' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  const items = api.create.mock.calls[0][1].p_items as Array<Record<string, unknown>>;
  expect(items.filter(item => item.type === 'OTHER')).toEqual([expect.objectContaining({ type: 'OTHER', accounting_class: 'REVENUE', description: 'Phí gửi xe', unit_price: 700_000, quantity: 1, coefficient: 1 })]);
});

it('ô Nợ cũ không gõ được; chỉ bỏ khỏi hoá đơn (về 0, nguồn rỗng) hoặc lấy lại số máy tính', async () => {
  const debt = { total: 500_000, sources: [oldInvoice(500_000)] };
  api.load.mockResolvedValue(source('P101', 'c1', debt));
  api.debt.mockResolvedValue(debt);
  open(); await load('Toà A', 'P101');
  expect(money(debtShown('P101'))).toBe(500_000);
  expect(screen.getByLabelText('Nợ cũ phòng P101').closest('td')!.querySelector('input')).toBeNull();
  fireEvent.click(screen.getByLabelText('Bỏ nợ cũ khỏi hoá đơn phòng P101'));
  expect(money(debtShown('P101'))).toBe(0);
  expect(within(rowOf('P101')).getByText('Đã bỏ khỏi hoá đơn này')).toBeTruthy();
  fireEvent.click(screen.getByLabelText('Lấy lại nợ cũ máy tính phòng P101'));
  await waitFor(() => expect(money(debtShown('P101'))).toBe(500_000));
  expect(api.debt).toHaveBeenCalledWith('c1');
  expect(within(rowOf('P101')).queryByText('Đã bỏ khỏi hoá đơn này')).toBeNull();
  fireEvent.click(screen.getByLabelText('Bỏ nợ cũ khỏi hoá đơn phòng P101'));
  fireEvent.click(screen.getByRole('button', { name: 'Tạo 1 hoá đơn' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.create.mock.calls[0][1]).toMatchObject({ p_previous_debt: 0, p_previous_debt_sources: [] });
});

it('nợ cũ lệch nguồn bị chặn khi dựng dữ liệu; biên nhận của dòng nói đúng lý do, không phải câu chung', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  api.load.mockResolvedValue(source('P101', 'c1', { total: 500_000, sources: [oldInvoice(400_000)] }));
  open(); await load('Toà A', 'P101');
  fireEvent.click(screen.getByRole('button', { name: 'Tạo 1 hoá đơn' }));
  const receipt = await screen.findByText(/P101: Nợ cũ .* không khớp các khoản nợ máy tính/);
  expect(receipt.closest('[role="status"]')).toBeTruthy();
  expect(within(rowOf('P101')).getByText(/không khớp các khoản nợ máy tính/)).toBeTruthy();
  expect(document.body.textContent).not.toContain('Chưa xác định được nguyên nhân');
  expect(api.create).not.toHaveBeenCalled();
  errors.mockRestore();
});

it('nợ cũ tải lại về muộn sau khi đổi toà không ghi nhầm vào dòng của toà mới', async () => {
  api.load.mockImplementation(async (building: string) => building === 'b1' ? source('A-101', 'cA') : source('B-101', 'cB'));
  let finish!: (value: Debt) => void;
  api.debt.mockReturnValue(new Promise<Debt>(done => { finish = done; }));
  open(); await load('Toà A', 'A-101');
  fireEvent.click(screen.getByLabelText('Lấy lại nợ cũ máy tính phòng A-101'));
  await load('Toà B', 'B-101');
  await act(async () => finish({ total: 999_000, sources: [oldInvoice(999_000)] }));
  expect(money(debtShown('B-101'))).toBe(0);
});

it('đóng mở lại bảng cả toà dùng giá vừa đọc dù bộ nhớ vẫn trả giá cũ', async () => {
  const fees = (price: number) => [{ is_active: true, service_id: 'pdv', service: { fee_type: 'TIEN_PHI_DICH_VU', unit_price: price } }];
  api.buildingServices.mockReturnValue(fees(150_000));
  api.refetch.mockResolvedValueOnce({ data: fees(150_000) }).mockResolvedValueOnce({ data: fees(200_000) });
  api.load.mockResolvedValue(source('P203', 'c1'));
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (shown: boolean) => <QueryClientProvider client={query}><ExcelInvoiceDialog open={shown} onOpenChange={vi.fn()} /></QueryClientProvider>;
  const root = render(view(true));
  await load('Toà A', 'P203');
  const fee = () => money((screen.getByLabelText('Phí dịch vụ phòng P203') as HTMLInputElement).value);
  expect(fee()).toBe(150_000);
  root.rerender(view(false));
  root.rerender(view(true));
  fireEvent.click(screen.getByRole('button', { name: 'Tải dữ liệu' }));
  await waitFor(() => expect(fee()).toBe(200_000));
  expect(api.refetch).toHaveBeenCalledTimes(2);
});

it('không dựng dòng từ giá cũ khi tải lại lỗi, phân biệt với toà chưa khai phí', async () => {
  api.refetch.mockResolvedValueOnce({ data: [], isError: true, error: new Error('offline') });
  api.load.mockResolvedValue(source('P205', 'c1'));
  open();
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByRole('option', { name: 'Toà A' }), { key: 'Enter' });
  const loadButton = screen.getByRole('button', { name: 'Tải dữ liệu' });
  fireEvent.click(loadButton);
  await waitFor(() => expect(api.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Chưa tải được giá dịch vụ của toà' })));
  expect(api.load).not.toHaveBeenCalled();
  expect(screen.queryByText('P205')).toBeNull();
  fireEvent.click(loadButton);
  expect(await screen.findByText('Toà chưa khai phí dịch vụ.')).toBeTruthy();
  expect(screen.getByText('P205')).toBeTruthy();
});
