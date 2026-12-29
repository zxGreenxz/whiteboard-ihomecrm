// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { notifyCreditRefund } from '@/lib/customerCreditRefund';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CONTRACT_SYNC_ENTRIES } from '@/hooks/realtime/contracts';
import { NotSentError } from '@/lib/beforeWrite';
import { InvoicePartialError } from '@/lib/invoiceFeedback';
import { CurrencyInput } from '@/components/ui/currency-input';
import { NumberInput } from '@/components/ui/number-input';
import GenerateInvoiceDialog from './GenerateInvoiceDialog';
vi.mock('@/components/ui/select', async original => {
  const actual = await original<typeof import('@/components/ui/select')>();
  return { ...actual, SelectContent: (props: React.ComponentProps<typeof actual.SelectContent>) => <actual.SelectContent {...props} position="item-aligned" /> };
});

const session = vi.hoisted(() => ({ user: { id: 'staff' } as { id: string } | null }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => session.user }));
const prior=vi.hoisted(()=>vi.fn());
vi.mock('@/hooks/useRoomTransferElectric',()=>({useTransferCharges:prior}));
const api = vi.hoisted(() => ({ create: vi.fn(), toast: vi.fn(), debt: vi.fn(), plan: vi.fn(), quote: vi.fn(), read: vi.fn(), rents: vi.fn(), readFilter: vi.fn(), saveReading: vi.fn(), withMeter: false, services: vi.fn(), sourceBlocked: false, vehiclesFetching: false, vehicles: [] as { license_plate: string; vehicle_type: string; parking_fee: number }[] }));
const credit = vi.hoisted(() => ({ amount: 50000 }));
const reissue = vi.hoisted(() => ({
  secondCredit: undefined as number | undefined,
  noDiscount: { applicable: false, amountPerMonth: 0, label: '' },
  periodReading: null as number | null,
  periodQuery: vi.fn(),
  /** Hợp đồng c2 cũng có lịch hỗ trợ tiền thuê như c1. */
  pair: false,
  /** Sổ chỉ số như bảng thật; null thì dùng hai dòng mẫu cũ. */
  book: null as null | { id: string; meter_id: string; status: string; settlement_month: string; reading_code: string | null; reading_date: string; created_at: string; current_reading: number }[],
  /** Công tơ điện của phòng; hoá đơn đã có của kỳ đang chọn. */
  meters: [{ id: 'm1' }] as { id: string; initial_reading?: number }[],
  existing: null as { id: string; invoice_number: string } | null,
  readInvoice: vi.fn(),
  /** Có toà, phòng để lọc ở đầu hộp. */
  filters: false,
}));
vi.mock('@/hooks/useInvoices', () => ({ useCreateInvoice: () => ({ mutate: api.create, mutateAsync: api.create, isPending: false }), useExcessAmount: (id: string) => ({ data: id === 'c2' && !reissue.pair ? reissue.secondCredit : credit.amount }) }));
vi.mock('@/lib/invoiceRentSupport', async original => ({ ...await original<typeof import('@/lib/invoiceRentSupport')>(), readInvoiceRentSupportPlan: api.plan, quoteInvoiceRentSupport: api.quote, readSavedInvoiceSupportRequest: api.read }));
let contractRent = 1000000;
vi.mock('@/hooks/useContracts', () => ({ useContracts: () => ({
  data: (reissue.secondCredit === undefined && !reissue.pair ? ['c1'] : ['c1', 'c2']).map(id => ({
    id, contract_number: id.toUpperCase(), status: 'ACTIVE', discounts: reissue.secondCredit === undefined ? { version: 2 } : null,
    rent_price: contractRent, room_id: api.withMeter ? 'r1' : undefined, room: { id: 'r1', name: 'Room', building_id: 'b1' },
  })),
}) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: reissue.filters ? [{ id: 'b1', name: 'Nhà A' }] : [], isError: api.sourceBlocked }) }));
vi.mock('@/hooks/useRooms', () => ({ useRooms: () => ({ data: reissue.filters ? [{ id: 'r1', name: 'Room' }] : [] }) }));
vi.mock('@/hooks/useVehicles', () => ({ useVehicles: () => ({ data: { data: api.vehicles }, isFetching: api.vehiclesFetching }) }));
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: api.services }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: api.toast }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org1' }) }));
vi.mock('@/lib/invoiceHelpers', () => ({ computePreviousDebt: api.debt, getContractDiscountSlot: async (_: string, { billingMonth }: { billingMonth: string }) => reissue.secondCredit === undefined
  ? { supportRevision: 2, billingMonth, amountPerMonth: billingMonth === '2026-12' ? 100000 : 300000, applicable: true, label: 'Hỗ trợ' }
  : reissue.noDiscount }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: api.rents,
  from: (table: string) => {
    let fields = '';
    const order: string[] = [];
    const wanted: Record<string, unknown> = {};
    let ordinary = false;
    /** Đúng các điều kiện, thứ tự và giới hạn số dòng mà hộp đã hỏi. */
    const readBook = (count: number) => reissue.book!.map(row => row as Record<string, unknown>)
      .filter(row => Object.entries(wanted).every(([column, value]) => row[column] === value) && (!ordinary || !/^(CPH|TLY)/.test(String(row.reading_code ?? ''))))
      .sort((a, b) => order.reduce((result, key) => result || String(b[key]).localeCompare(String(a[key])), 0)).slice(0, count);
    let rows: unknown[] | undefined;
    const query = {
      select: (columns: string) => { fields = columns; return query; }, eq: (column: string, value: unknown) => { wanted[column] = value; return query; }, is: () => query, neq: () => query,
      order: (key: string, options: { ascending: boolean }) => { if (!options.ascending) order.push(key); return query; },
      or: (filter: string) => { api.readFilter(filter); ordinary = filter.includes('CPH'); return query; },
      insert: api.saveReading,
      limit: (count: number) => {
        if (table !== 'meter_readings') return query;
        if (reissue.book) rows = readBook(count);
        if (count !== 1) return query;
        reissue.periodQuery(fields, order);
        if (rows) return { data: rows, error: null };
        const period = reissue.periodReading == null ? [] : [{ id: 'period', current_reading: reissue.periodReading, previous_reading: 790 }];
        return { data: api.readFilter.mock.lastCall?.[0]?.includes('CPH') ? period : [{ id:'CPH-latest' }], error: null };
      },
      maybeSingle: reissue.readInvoice,
      then: (resolve: (response: { data: unknown[] }) => void) => resolve({
        data: table === 'meters'
          ? reissue.meters
          : rows ?? (reissue.periodReading != null
          ? [{ id: 'period', reading_date: '2026-11-30', created_at: '2026-11-30T02:00:00Z', current_reading: reissue.periodReading }]
          : [
              { id: 'read-1', reading_date: '2026-11-30', created_at: '2026-10-31T02:00:00Z', current_reading: 1000 },
              { id: 'read-2', reading_date: '2026-11-25', created_at: '2026-11-25T02:00:00Z', current_reading: 1200 },
            ]),
      }),
    };
    return query;
  },
} }));
vi.mock('./invoice-entry/InvoiceEntryShell', () => ({ InvoiceEntryShell: ({ ctl, onSubmit, onCancel, submit, validationError, selectors, notice }: React.ComponentProps<typeof import('./invoice-entry/InvoiceEntryShell').InvoiceEntryShell>) => <form onSubmit={onSubmit}><button type="button" onClick={onCancel}>Đóng hộp</button>{reissue.filters && <>{selectors('desktop').building}{selectors('desktop').room}</>}{selectors('desktop').contract}<input aria-label="Tháng" value={ctl.v.billing_month} onChange={e => ctl.set.billingMonth(e.target.value)} />
  <input aria-label="Số người" value={ctl.v.occupants} onChange={e => ctl.set.occupants(Number(e.target.value))} />
  <NumberInput aria-label="Số cuối" allowDecimal value={ctl.v.current_reading} onChange={ctl.set.curr} />
  <CurrencyInput aria-label="Tiền điện" value={Math.round(ctl.v.electric_amount)} onChange={ctl.set.electric} />
  <input aria-label="Tiền nước" value={ctl.v.water_amount} onChange={e => ctl.set.water(Number(e.target.value))} />
  <input aria-label="PDV" value={ctl.v.pdv_amount} onChange={e => ctl.set.pdv(Number(e.target.value))} />
  <input aria-label="Ghi chú giảm" value={ctl.v.discount_notes ?? ''} onChange={e => ctl.set.discountNotes(e.target.value)} />
  <output aria-label="Dư đã trừ">{ctl.v.applied_credit}</output>
  <NumberInput aria-label="Chỉ số đầu" allowDecimal value={ctl.v.prev_reading} onChange={ctl.set.prev} /><input aria-label="Giảm trừ" value={ctl.v.discount_amount} onChange={e => ctl.set.discount(Number(e.target.value))} /><input aria-label="Giá thuê" value={ctl.v.rent_price} onChange={e => ctl.set.rent(Number(e.target.value))} /><input aria-label="Ngày thuê từ" value={ctl.v.period_start_date ?? ''} onChange={e => ctl.set.periodStart(e.target.value)} /><input aria-label="Ngày thuê đến" value={ctl.v.period_end_date ?? ''} onChange={e => ctl.set.periodEnd(e.target.value)} /><input aria-label="Ghi chú" value={ctl.v.notes ?? ''} onChange={e => ctl.set.notes(e.target.value)} /><button type="button" onClick={ctl.set.addExtra}>Thêm khoản</button><button type="button" onClick={() => ctl.set.extraDescription(0, 'Xe của anh A')}>Đổi tên dòng đầu</button><button type="button" onClick={() => ctl.set.extraPrice(0, 90000)}>Sửa giá dòng đầu</button><button type="button" onClick={() => ctl.set.removeExtra(0)}>Xoá dòng đầu</button><output aria-label="Nợ cũ">{ctl.v.previous_debt}</output><output aria-label="Khoản thêm">{(ctl.v.custom_items ?? []).map(item => `${item.description || 'tự thêm'}=${item.unit_price}`).join(' | ')}</output><div>{validationError}</div>{notice}<button type="submit" disabled={submit.disabled}>Tạo</button></form> }));
afterEach(cleanup);
beforeEach(() => {
  reissue.secondCredit = undefined;
  reissue.periodReading = null;
  reissue.pair = false; reissue.filters = false; reissue.book = null; reissue.meters = [{ id: 'm1' }]; reissue.existing = null;
  session.user = { id: 'staff' };
  reissue.periodQuery.mockReset();
  reissue.readInvoice.mockReset().mockImplementation(async () => ({ data: reissue.existing, error: null }));
  api.toast.mockClear();
  prior.mockReturnValue({data:[]});
  api.readFilter.mockClear(); api.saveReading.mockReset().mockResolvedValue({error:null});
  api.debt.mockReset().mockResolvedValue({ total: 0, sources: [] });
  api.services.mockReturnValue({ data: [] });
  contractRent = 1000000;
  credit.amount = 50000;
  api.rents.mockReset().mockResolvedValue({ data: {}, error: null });
  vi.stubGlobal('PointerEvent', MouseEvent);
  HTMLElement.prototype.scrollIntoView = vi.fn(); HTMLElement.prototype.hasPointerCapture = vi.fn(() => false); HTMLElement.prototype.releasePointerCapture = vi.fn();
  api.withMeter = false; api.sourceBlocked = false; api.vehiclesFetching = false; api.vehicles = [];
  api.create.mockReset().mockResolvedValue({ id: 'created1', invoice_number: 'INV-CREATED', billing_month: '2026-09' }); api.read.mockReset().mockResolvedValue(null);
  api.plan.mockResolvedValue({ revision: 2, schedule: { version: 2, start_billing_month: '2026-09', segments: [{ month_count: 3, monthly_amount: '300000' }, { month_count: 9, monthly_amount: '100000' }] } });
  api.quote.mockImplementation(async (_org, _contract, month) => ({ state: 'READY', plan_revision: 2, billing_month: month, invoice_support: month === '2026-12' ? '100000' : '300000', quote_hash: 'quote' }));
});
const choose = (box: string, option: string) => {
  fireEvent.keyDown(screen.getByRole('combobox', { name: box }), { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByRole('option', { name: option }), { key: 'Enter' });
};
const pick = (contract: string) => choose('Hợp đồng', `${contract.toUpperCase()} - Room`);
const setMonth = (value: string) => fireEvent.change(screen.getByLabelText('Tháng'), { target: { value } });
/** Trang Hoá đơn giữ hộp này suốt phiên: đóng rồi mở lại vẫn là một hộp, không dựng mới. */
function Host() {
  const [shown, setShown] = useState(true);
  return <><button type="button" onClick={() => setShown(true)}>Mở lại hộp</button><GenerateInvoiceDialog open={shown} onOpenChange={setShown} /></>;
}
function open(query = new QueryClient({ defaultOptions: { queries: { retry: false } } }), beforePick = () => {}) {
  render(<QueryClientProvider client={query}><Host /></QueryClientProvider>);
  setMonth('2026-11');
  beforePick();
  pick('c1');
  return query;
}
it('chọn số đầu theo ngày ghi thực tế khi dòng kỳ cuối tháng được ghi từ tháng trước', async () => {
  api.withMeter = true;
  open();
  const previous = screen.getByLabelText('Chỉ số đầu') as HTMLInputElement;
  await waitFor(() => expect(previous.value).toBe('1200'));
});

it('hỏi điện 0đ ở form lẻ trước khi chuẩn bị lịch hỗ trợ hoặc tạo hoá đơn', async () => {
  api.withMeter = true;
  open();
  const create = screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement;
  await waitFor(() => expect(create.disabled).toBe(false));
  fireEvent.click(create);
  expect((await screen.findByRole('alertdialog')).textContent).toContain('Chưa nhập số cuối');
  expect(api.create).not.toHaveBeenCalled();
  expect(api.read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Quay lại sửa' }));
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.click(create);
  await screen.findByRole('alertdialog');
  const confirm = screen.getByRole('button', { name: 'Đúng, vẫn lập điện 0đ' });
  let finish!: (value: { id: string }) => void;
  api.create.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  act(() => { confirm.click(); confirm.click(); });
  await act(async () => {});
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(api.read).not.toHaveBeenCalled();
  await act(async () => finish({ id: 'created1' }));
  expect(api.create.mock.calls[0][0].items.some((item: { description: string }) => /tiền điện/i.test(item.description))).toBe(false);
});
it('form lẻ chỉ cách sửa số đầu và báo chờ nếu xác nhận điện 0đ khi đang tải lại', async () => {
  api.withMeter = true;
  const client = open();
  const create = screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement;
  await waitFor(() => expect(create.disabled).toBe(false));
  fireEvent.change(screen.getByLabelText('Số cuối'), { target: { value: '1200' } });
  fireEvent.click(create);
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog.textContent).toContain('Số cuối bằng số đầu.');
  expect(dialog.textContent).toContain('Hãy sửa ô Chỉ số đầu.');
  expect(dialog.textContent).not.toContain('bút chì');
  let finish!: () => void;
  api.rents.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ data: {}, error: null }); }));
  void client.invalidateQueries({ queryKey: ['room-transfer-invoice-rents', 'b1', '2026-11'] });
  await waitFor(() => expect(create.disabled).toBe(true));
  fireEvent.click(screen.getByRole('button', { name: 'Đúng, vẫn lập điện 0đ' }));
  await waitFor(() => expect(api.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Chưa tạo hoá đơn. Máy đang tải lại số liệu, đợi vài giây rồi bấm Tạo lại' })));
  await act(async () => finish());
  await waitFor(() => expect(create.disabled).toBe(false));
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.click(create);
  await screen.findByRole('alertdialog');
  expect(api.create).not.toHaveBeenCalled();
});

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
it('trả lại dư khi đang lập lẻ, lịch hỗ trợ chỉ gỡ tiền dư một lần', async () => {
  open();
  fireEvent.change(screen.getByLabelText('Tháng'), { target: { value: '2026-11' } });
  const discount = screen.getByLabelText('Giảm trừ') as HTMLInputElement;
  await waitFor(() => expect(discount.value).toBe('350000'));
  fireEvent.change(discount, { target: { value: '400000' } });
  credit.amount = 0;
  act(() => notifyCreditRefund('c1'));
  fireEvent.change(screen.getByLabelText('Giá thuê'), { target: { value: '1200000' } });
  await waitFor(() => expect(discount.value).toBe('350000'));
  const submit = screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement;
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.create.mock.calls[0][0]).toMatchObject({ discount_amount: 350000, applied_credit: 0,
    rent_support_context: { manual_discount_amount: '50000' } });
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
  type('Ghi chú giảm', 'Bớt cho khách');
  await canCreate(true);
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(3));
  expect(api.create.mock.calls[2][0].rent_support_context.request_id).not.toBe(api.create.mock.calls[0][0].rent_support_context.request_id);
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

it('xác nhận điện 0đ lấy lại cả số nợ và nguồn sau khi khách trả hết nợ lúc hộp còn mở', async () => {
  api.withMeter = true;
  api.debt.mockResolvedValue({ total: 500000, sources: [{ type: 'invoice', id: 'old', amount: 500000, label: 'Kỳ trước' }] });
  const client = open();
  const create = screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement;
  await waitFor(() => expect(screen.getByLabelText('Nợ cũ').textContent).toBe('500000'));
  await waitFor(() => expect(create.disabled).toBe(false));
  fireEvent.click(create);
  const confirm = await screen.findByRole('button', { name: 'Đúng, vẫn lập điện 0đ' });
  api.debt.mockResolvedValue({ total: 0, sources: [] });
  await act(async () => { await client.invalidateQueries({ queryKey: ['compute-previous-debt', 'org1', 'c1'] }); });
  await waitFor(() => expect(screen.getByLabelText('Nợ cũ').textContent).toBe('0'));
  fireEvent.click(confirm);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.create.mock.calls[0][0]).toMatchObject({ previous_debt: 0, previous_debt_sources: [] });
});

it('đối chiếu lượt tạo điện 0đ bị mất mạng thì đọc lại một lần, không hỏi và không ghi thêm', async () => {
  api.withMeter = true;
  api.create.mockRejectedValue(new TypeError('Failed to fetch'));
  open();
  const create = screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement;
  await waitFor(() => expect(create.disabled).toBe(false));
  fireEvent.click(create);
  fireEvent.click(await screen.findByRole('button', { name: 'Đúng, vẫn lập điện 0đ' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(create.disabled).toBe(false));
  fireEvent.click(create);
  await waitFor(() => expect(api.read).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(api.create).toHaveBeenCalledTimes(1);
});

it('giá về sau khi đã nhập số người, số cuối và tiền tay không đặt lại form', async () => {
  api.withMeter = true;
  const services = (pdv: number, water: number) => [
    { is_active: true, service_id: 'p', service: { fee_type: 'TIEN_PHI_DICH_VU', unit_price: pdv } },
    { is_active: true, service_id: 'w', service: { fee_type: 'TIEN_NUOC', unit_price: water } },
    { is_active: true, service_id: 'e', service: { fee_type: 'TIEN_DIEN', unit_price: 3_800 } },
  ];
  api.services.mockReturnValue({ data: undefined, isLoading: true });
  open();
  const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
  const enter = (label: string, value: string) => fireEvent.change(input(label), { target: { value } });
  const amounts = () => ['Số người','Số cuối','Tiền điện','Tiền nước','PDV'].map(label => input(label).value);
  await waitFor(() => expect(input('Chỉ số đầu').value).toBe('1200'));
  enter('Số người', '3');
  enter('Số cuối', '1250');
  expect(amounts()).toEqual(['3','1250','175.000','300000','0']);
  api.services.mockReturnValue({ data: services(200_000, 100_000) });
  enter('Giá thuê', '900000');
  await waitFor(() => expect(amounts()).toEqual(['3','1250','190.000','300000','200000']));
  enter('PDV', '0');
  enter('Tiền nước', '50000');
  enter('Tiền điện', '100000');
  api.services.mockReturnValue({ data: services(180_000, 80_000) });
  enter('Giá thuê', '910000');
  expect(amounts()).toEqual(['3','1250','100.000','50000','0']);
});

it('form lẻ đang mở nhận thay đổi hợp đồng từ máy khác và giữ giá kỳ trước', async () => {
  contractRent = 4500000;
  const client = open(new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } }));
  const rent = screen.getByLabelText('Giá thuê') as HTMLInputElement;
  const create = screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement;
  await waitFor(() => expect(create.disabled).toBe(false));
  expect(rent.value).toBe('4500000');
  contractRent = 4700000;
  let finish!: () => void;
  api.rents.mockImplementation(async name => name === 'contract_rents_for_month_v1'
    ? new Promise(resolve => { finish = () => resolve({ data: { c1: 4500000 }, error: null }); })
    : { data: {}, error: null });
  const keys = CONTRACT_SYNC_ENTRIES.find(entry => entry.table === 'contracts')!.keys;
  const refreshed = Promise.all(keys.map(queryKey => client.invalidateQueries({ queryKey })));
  await waitFor(() => expect(create.disabled).toBe(true));
  expect(rent.value).toBe('4500000');
  await act(async () => { finish(); await refreshed; });
  await waitFor(() => expect(create.disabled).toBe(false));
  expect(rent.value).toBe('4500000');
  fireEvent.click(create);
  await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
  expect(api.create.mock.calls[0][0].items).toContainEqual(expect.objectContaining({ type: 'RENT', unit_price: 4500000 }));
});

it('dùng giá gia hạn theo tháng khi không chuyển phòng và giữ giá sửa tay khi tải lại', async () => {
  api.rents.mockImplementation(async (name, args) => ({
    data: name === 'contract_rents_for_month_v1' && args.p_billing_month === '2026-11' ? { c1: 900000 } : {}, error: null,
  }));
  const client = open();
  const rent = screen.getByLabelText('Giá thuê') as HTMLInputElement;
  await waitFor(() => expect(rent.value).toBe('900000'));
  expect(api.rents).toHaveBeenCalledWith('contract_rents_for_month_v1',{p_building_id:'b1',p_billing_month:'2026-11'});
  fireEvent.change(rent, { target: { value: '880000' } });
  await client.invalidateQueries({queryKey:['contract-invoice-rents']});
  await waitFor(() => expect((screen.getByRole('button', {name:'Tạo'}) as HTMLButtonElement).disabled).toBe(false));
  expect(rent.value).toBe('880000');
  fireEvent.change(screen.getByLabelText('Tháng'), { target: { value: '2026-12' } });
  await waitFor(() => expect(rent.value).toBe('1000000'));
});
it.each(['500','42501','57014','BAD_DATA'])('lỗi đọc giá tháng %s khoá tạo, PGRST202 dùng giá hợp đồng', async code => {
  let oldServer = false;
  api.rents.mockImplementation(async name => name !== 'contract_rents_for_month_v1' ? {data:{},error:null}
    : !oldServer && code === 'BAD_DATA' ? {data:{c1:'900000'},error:null}
    : {data:null,error:{code:oldServer?'PGRST202':code}});
  open();
  await screen.findByText('Chưa đọc được giá theo tháng, bấm tải lại');
  const submit = screen.getByRole('button',{name:'Tạo'}) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  oldServer = true;
  fireEvent.click(screen.getByRole('button',{name:'Tải lại'}));
  await waitFor(() => expect(submit.disabled).toBe(false));
  expect((screen.getByLabelText('Giá thuê') as HTMLInputElement).value).toBe('1000000');
});
it('hiện và gửi đúng một dòng OTHER theo mã khoản, không có chỉ số chính',async()=>{
  const charge='00000000-0000-4000-8000-000000000030';
  prior.mockReturnValue({data:[{id:charge,contract_id:'c1',room_name:'10',previous_reading:1263,current_reading:1399,unit_price:3500,amount:476000,invoiced:false}]});
  open();
  const create = screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement;
  await waitFor(()=>expect(create.disabled).toBe(false));
  expect(await screen.findByText(/Điện phòng cũ 10/)).toBeTruthy();
  fireEvent.click(create);
  await waitFor(()=>expect(api.create).toHaveBeenCalledTimes(1));
  const lines=api.create.mock.calls[0][0].items.filter((x:{room_transfer_electric_charge_id?:string})=>x.room_transfer_electric_charge_id);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({type:'OTHER',unit_price:476000,room_transfer_electric_charge_id:charge});
  expect(lines[0].previous_reading).toBeUndefined();
  expect(lines[0].current_reading).toBeUndefined();
});

it('mốc chuyển phòng và thanh lý không thay chỉ số điện cuối tháng của khách mới', async () => {
  api.withMeter = true;
  open();
  await waitFor(() => expect((screen.getByLabelText('Chỉ số đầu') as HTMLInputElement).value).toBe('1200'));
  fireEvent.change(screen.getByLabelText('Số cuối'), { target: { value: '1251' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Tạo' })).toHaveProperty('disabled', false));
  fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
  await waitFor(() => expect(api.saveReading).toHaveBeenCalledOnce());
  expect(api.readFilter).toHaveBeenCalledWith('reading_code.is.null,and(reading_code.not.like.CPH*,reading_code.not.like.TLY*)');
  expect(api.saveReading).toHaveBeenCalledWith(expect.objectContaining({
    meter_id: 'm1', previous_reading: 1200, current_reading: 1251, settlement_month: '2026-11',
  }));
});

// 29/12/2026: lỗi mất kết nối nay nhận ra được trên cả iPhone. Đã gửi lệnh ghi chỉ số hoặc hoá đơn mà chưa xong trọn thì cả hộp khoá để đối
// chiếu tới khi tải lại trang, như trước nay trên Chrome. Chưa ghi gì thì bấm lại được.
const lost = { message: 'TypeError: Load failed', details: '', hint: '', code: '' };
const refused = { code: '42501', message: 'permission denied' };
const notSent = () => new NotSentError('tạo hoá đơn', lost);
type BookRow = NonNullable<typeof reissue.book>[number];
const bookRow = (row: Partial<BookRow>): BookRow => ({ id: 'r0', meter_id: 'm1', status: 'APPROVED', reading_code: null, settlement_month: '2026-10', reading_date: '2026-10-31', created_at: '2026-10-31T02:00:00Z', current_reading: 1200, ...row });
const canCreate = (value: boolean) => waitFor(() => expect(screen.getByRole('button', { name: 'Tạo' })).toHaveProperty('disabled', !value));
const startNumber = (value: string) => waitFor(() => expect(screen.getByLabelText('Chỉ số đầu')).toHaveProperty('value', value));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const pressCreate = () => fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
const send = async (value: string) => { type('Số cuối', value); await canCreate(true); pressCreate(); };
const alertText = async () => (await screen.findByRole('alert')).textContent;
const reopen = () => fireEvent.click(screen.getByRole('button', { name: 'Mở lại hộp' }));
const close = () => fireEvent.click(screen.getByRole('button', { name: 'Đóng hộp' }));
const electricLine = (call: number) => api.create.mock.calls[call]![0].items.find((item: { current_reading?: number | null }) => item.current_reading != null);
/** Hai hợp đồng c1, c2 (`support`: có lịch hỗ trợ tiền thuê); công tơ chốt tháng 10 ở 1200. `reply`: máy chủ trả lời gì sau khi nhận một chỉ số; `lands`: chỉ số đó có vào sổ không. */
async function openWithBook(reply: { error: unknown } = { error: null }, lands = !reply.error, support = false) {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  if (support) reissue.pair = true; else reissue.secondCredit = 0;
  api.withMeter = true;
  const book = reissue.book = [bookRow({})];
  api.saveReading.mockImplementation(async (row: BookRow) => {
    if (lands) book.push(bookRow({ ...row, id: `r${book.length}`, created_at: `${row.reading_date}T0${book.length}:00:00Z` }));
    return reply;
  });
  open();
  await startNumber('1200');
}
const WHERE = 'Phòng Room, hợp đồng C1, kỳ 11/2026: ', NEXT = 'Đối chiếu xong thì tải lại trang để lập hoá đơn khác.';
const SAVED = 'Đã ghi số cuối 1251.12 vào sổ chỉ số. ', UNSURE = 'Chưa rõ số cuối 1251.12 đã vào sổ chỉ số chưa. ';
const NOT_SENT = 'Chưa gửi lệnh tạo hoá đơn vì mất kết nối.', REFUSED = 'Bạn không có quyền tạo hoá đơn. Vui lòng liên hệ quản trị viên.';
const UNKNOWN = 'Chưa xác nhận được kết quả tạo hoá đơn. Tải lại hoá đơn và kiểm tra trạng thái, các khoản thu trước khi thực hiện tiếp.';
const REDO = ' Nếu kỳ này chưa có hoá đơn thì tải lại trang rồi lập lại.';
it.each([
  ['chỉ số đã ghi, lệnh tạo chưa gửi được', null, notSent(), SAVED + NOT_SENT],
  ['chỉ số đã ghi, hoá đơn bị từ chối rõ', null, refused, SAVED + REFUSED],
  ['chỉ số đã ghi, chưa rõ hoá đơn', null, lost, SAVED + UNKNOWN],
  ['chưa rõ chỉ số, lệnh tạo chưa gửi được', lost, notSent(), UNSURE + NOT_SENT],
  ['chưa rõ chỉ số, hoá đơn bị từ chối rõ', lost, refused, UNSURE + REFUSED],
  ['chưa rõ cả hai', lost, lost, UNSURE + UNKNOWN],
])('%s: khoá cả hộp tới khi tải lại trang, nói đã ghi gì ở phòng nào, kỳ nào và lần này đã nhập số nào', async (_name, error, failure, outcome) => {
  await openWithBook({ error });
  api.create.mockRejectedValueOnce(failure);
  type('Chỉ số đầu', '1190');
  await send('1251.123');
  const message = `${WHERE}${outcome}${REDO} Lần này đã nhập số đầu 1190, số cuối 1251.12: xem đúng công tơ và sổ chỉ số rồi mới nhập lại các số này.`;
  expect(await alertText()).toBe(message);
  await canCreate(false);
  close(); reopen();
  reissue.meters = [{ id: 'm2', initial_reading: 5 }];
  for (const [id, month] of [['c2', '2026-11'], ['c1', '2026-12']] as const) {
    setMonth(month);
    pick(id);
    await startNumber('5');
    type('Số cuối', '8');
    await act(async () => {});
    expect(await alertText()).toBe(message);
    expect(screen.getByRole('button', { name: 'Tạo' })).toHaveProperty('disabled', true);
  }
  expect(api.saveReading).toHaveBeenCalledTimes(1);
  expect(api.create).toHaveBeenCalledTimes(1);
});
it.each([
  ['chỉ số đã ghi', null, true, false],
  ['chỉ số đã ghi, tiền điện sửa tay', null, true, true],
  ['chưa rõ mà chỉ số đã vào sổ', lost, true, false],
  ['chưa rõ mà chỉ số không tới máy chủ', lost, false, false],
])('%s, hoá đơn chưa tạo: tải lại trang, gõ y nguyên các số trong câu nhắc thì hoá đơn đúng như lần đầu và sổ chỉ có một dòng của kỳ', async (_name, error, lands, byHand) => {
  await openWithBook({ error }, lands);
  api.create.mockRejectedValueOnce(notSent());
  type('Số cuối', '2251.12');
  if (byHand) type('Tiền điện', '100.000');
  await canCreate(true);
  pressCreate();
  const [, start, end, amount] = /số đầu (\S+), số cuối ([^\s,:]+)(?:, tiền điện sửa tay (\S+)đ)?: xem đúng công tơ/.exec((await alertText())!)!;
  expect(!!amount).toBe(byHand);
  cleanup();
  const book = reissue.book!;
  api.saveReading.mockImplementation(async (row: BookRow) => { book.push(bookRow({ ...row, id: 'sau' })); return { error: null }; });
  open();
  await startNumber(lands ? '2251.12' : '1200');
  type('Chỉ số đầu', start!);
  type('Số cuối', end!);
  if (amount) type('Tiền điện', amount);
  await canCreate(true);
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  expect(electricLine(0)).toMatchObject({ previous_reading: 1200, current_reading: 2251.12 });
  expect(electricLine(1)).toEqual(electricLine(0));
  expect(book.map(row => row.current_reading)).toEqual([1200, 2251.12]);
});
it.each([
  ['chỉ số vừa ghi', false, 'Đã ghi số cuối 1251 vào sổ chỉ số. '],
  ['chỉ số có sẵn trong sổ', true, ''],
])('đã tạo được một phần hoá đơn, %s: khoá, giữ đường mở hoá đơn đó và không dặn lập lại', async (_name, had, saved) => {
  await openWithBook();
  if (had) reissue.book!.push(bookRow({ id: 'r1', settlement_month: '2026-11', reading_date: '2026-11-28', created_at: '2026-11-28T02:00:00Z', current_reading: 1251 }));
  api.create.mockRejectedValueOnce(new InvoicePartialError('Đã tạo hoá đơn HD-9 nhưng chưa lưu đủ các khoản.', 'hd-9'));
  await send('1251');
  expect(await alertText()).toBe(`${WHERE}${saved}Đã tạo hoá đơn HD-9 nhưng chưa lưu đủ các khoản. ${NEXT}`);
  expect(screen.getByRole('link', { name: 'Mở hoá đơn đã lưu' }).getAttribute('href')).toBe('/invoices/hd-9');
  await canCreate(false);
});
it('phòng không có công tơ, tiền điện gõ tay: câu nhắc nêu lại số tiền đó', async () => {
  reissue.secondCredit = 0;
  api.create.mockRejectedValueOnce(lost);
  open();
  type('Tiền điện', '175.000');
  await canCreate(true);
  pressCreate();
  expect(await alertText()).toBe(`${WHERE}${UNKNOWN}${REDO} Lần này đã nhập tiền điện sửa tay 175.000đ: lập lại thì nhập lại số này.`);
});
it('không nhập số cuối: câu nhắc không nêu số nào', async () => {
  api.create.mockRejectedValueOnce(lost);
  open();
  await canCreate(true);
  pressCreate();
  expect(await alertText()).toBe(WHERE + UNKNOWN + REDO);
});
it('chưa rõ chỉ số mà hoá đơn đã tạo: khoá để đối chiếu sổ, không tạo lại hoá đơn', async () => {
  await openWithBook({ error: lost });
  await send('1251');
  expect(await alertText()).toBe(`Đã tạo hoá đơn INV-CREATED nhưng chưa ghi xong chỉ số điện. Chưa xác nhận được kết quả lưu chỉ số điện. Tải lại hoá đơn và kiểm tra trạng thái, các khoản thu trước khi thực hiện tiếp. Mở hoá đơn và sổ chỉ số để đối chiếu; không tạo lại hoá đơn. ${NEXT}`);
  expect(screen.getByRole('link', { name: 'Mở hoá đơn đã lưu' }).getAttribute('href')).toBe('/invoices/created1');
  await canCreate(false);
});
// Hợp đồng có lịch hỗ trợ tiền thuê thì lần lưu có mã riêng để hỏi lại máy chủ, nên đang khoá vẫn bấm được: chỉ đọc, không ghi.
it.each([
  ['chỉ số đã ghi', null, SAVED],
  ['chưa rõ chỉ số', lost, UNSURE],
])('%s, hỏi lại thì thấy hoá đơn đã lưu: chỉ đường mở hoá đơn, vẫn khoá cả hộp nên không ghi thêm cho kỳ nào, hợp đồng nào', async (_name, error, note) => {
  await openWithBook({ error }, false, true);
  api.create.mockRejectedValueOnce(lost);
  await send('1251.12');
  expect(await alertText()).toContain(note + UNKNOWN);
  api.read.mockResolvedValueOnce({ id: 'hd-11', invoice_number: 'HD-11', billing_month: '2026-11' });
  await canCreate(true);
  pressCreate();
  await waitFor(() => expect(api.toast).toHaveBeenLastCalledWith({ title: 'Đã tìm thấy hóa đơn đã lưu', description: 'Hóa đơn HD-11 — kỳ 2026-11.' }));
  reopen();
  for (const [id, month] of [['c1', '2026-11'], ['c2', '2026-12'], ['c1', '2026-12']] as const) {
    setMonth(month);
    pick(id);
    await startNumber('1200');
    type('Số cuối', '1300');
    await waitFor(() => expect(screen.getByLabelText('Giảm trừ')).toHaveProperty('value', month === '2026-12' ? '150000' : '350000'));
    await act(async () => {});
    expect(await alertText()).toBe(`Hóa đơn HD-11 — kỳ 2026-11: lần trước đã lưu được, không tạo lại. ${note}${NEXT}`);
    expect(screen.getByRole('link', { name: 'Mở hoá đơn đã lưu' }).getAttribute('href')).toBe('/invoices/hd-11');
    expect(screen.getByRole('button', { name: 'Tạo' })).toHaveProperty('disabled', true);
  }
  expect(api.saveReading).toHaveBeenCalledTimes(1);
  expect(api.create).toHaveBeenCalledTimes(1);
});
it('hỏi lại thì thấy hoá đơn của lần trước đã bị huỷ: nói là đã huỷ, không dặn đừng tạo lại', async () => {
  await openWithBook(undefined, undefined, true);
  api.create.mockRejectedValueOnce(lost);
  await send('1251.12');
  expect(await alertText()).toContain(SAVED + UNKNOWN);
  api.read.mockResolvedValueOnce({ id: 'hd-11', invoice_number: 'HD-11', billing_month: '2026-11', status: 'CANCELLED' });
  await canCreate(true);
  pressCreate();
  await waitFor(() => expect(api.toast).toHaveBeenLastCalledWith({ title: 'Đã tìm thấy hóa đơn đã lưu', description: 'Hóa đơn HD-11 — kỳ 2026-11 (đã huỷ).' }));
  reopen();
  expect(await alertText()).toBe(`Hóa đơn HD-11 — kỳ 2026-11 (đã huỷ): lần trước đã lưu được. ${SAVED}${NEXT}`);
  expect(api.create).toHaveBeenCalledTimes(1);
});
it('sổ chỉ số từ chối rõ mà chưa rõ hoá đơn: câu báo và câu sau khi hỏi lại đều nói số cuối chưa vào sổ', async () => {
  const missing = 'Chưa ghi được số cuối 1251.12 vào sổ chỉ số. ';
  await openWithBook({ error: refused }, false, true);
  api.create.mockRejectedValueOnce(lost);
  await send('1251.12');
  expect(await alertText()).toBe(`${WHERE}${missing}${UNKNOWN}${REDO} Lần này đã nhập số đầu 1200, số cuối 1251.12: xem đúng công tơ và sổ chỉ số rồi mới nhập lại các số này.`);
  api.read.mockResolvedValueOnce({ id: 'hd-11', invoice_number: 'HD-11', billing_month: '2026-11', status: 'APPROVED' });
  await canCreate(true);
  pressCreate();
  await waitFor(() => expect(api.toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Đã tìm thấy hóa đơn đã lưu' })));
  reopen();
  expect(await alertText()).toBe(`Hóa đơn HD-11 — kỳ 2026-11: lần trước đã lưu được, không tạo lại. ${missing}${NEXT}`);
});
it('đang khoá mà hỏi lại chưa thấy hoá đơn: giữ nguyên câu đã nói, chỉ đọc đúng mã cũ, kể cả khi đang chọn hợp đồng khác', async () => {
  await openWithBook(undefined, undefined, true);
  api.create.mockRejectedValueOnce(lost);
  await send('1251.12');
  const message = await alertText();
  expect(message).toContain(SAVED + UNKNOWN);
  const request = api.create.mock.calls[0]![0].rent_support_context.request_id;
  for (const id of ['c1', 'c2']) {
    api.read.mockClear(); api.toast.mockClear();
    pick(id);
    await canCreate(true);
    pressCreate();
    await waitFor(() => expect(api.toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'Chưa xác minh được lần lưu trước hoặc dữ liệu nguồn. Đối chiếu trước khi lưu tiếp.' })));
    expect(api.read.mock.calls).toEqual([['org1', 'c1', request, undefined]]);
    expect(await alertText()).toBe(message);
  }
  expect(api.saveReading).toHaveBeenCalledTimes(1);
  expect(api.create).toHaveBeenCalledTimes(1);
});
// Chưa có lệnh ghi nào thành công hay còn treo: bấm lại ngay được.
it.each([
  ['mất mạng lúc đọc sổ chỉ số', () => reissue.periodQuery.mockImplementationOnce(() => { throw lost; }), 0, /^Chưa gửi lệnh tạo hoá đơn: mất kết nối.*bấm lại\.$/],
  ['mất mạng lúc hỏi lại kỳ này có hoá đơn chưa', () => reissue.readInvoice.mockResolvedValueOnce({ data: null, error: lost }), 0, /^Chưa gửi lệnh tạo hoá đơn: mất kết nối.*bấm lại\.$/],
  ['cổng trước máy chủ hỏng lúc đọc sổ (502, lỗi chỉ có câu chữ)', () => reissue.periodQuery.mockImplementationOnce(() => { throw { message: 'Bad Gateway' }; }), 0, /^Chưa gửi lệnh tạo hoá đơn: mất kết nối.*bấm lại\.$/],
  ['hết phiên đăng nhập', () => { session.user = null; }, 0, /^Đăng nhập lại để tiếp tục\.$/],
  ['chỉ số và hoá đơn đều bị từ chối rõ', () => { api.saveReading.mockResolvedValueOnce({ error: refused }); api.create.mockRejectedValueOnce(refused); }, 1, /^Bạn không có quyền tạo hoá đơn\./],
])('%s: không khoá, câu báo được kéo vào tầm mắt, bấm lại là lập được và chỉ số vào sổ đúng một lần', async (_name, fail, calls, message) => {
  await openWithBook();
  await canCreate(true);
  const scrolled: (string | null)[] = [];
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { if (this.getAttribute('role') === 'alert') scrolled.push(this.textContent); };
  fail();
  await send('1251');
  expect(await alertText()).toMatch(message);
  expect(scrolled).toEqual([await alertText()]);
  expect(api.saveReading).toHaveBeenCalledTimes(calls);
  expect(api.create).toHaveBeenCalledTimes(calls);
  session.user = { id: 'staff' };
  let finish: () => void = () => {};
  api.create.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ id: 'created1', invoice_number: 'INV-CREATED', billing_month: '2026-11' }); }));
  await canCreate(true);
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(calls + 1));
  expect(screen.queryByRole('alert')).toBeNull();
  finish();
  await waitFor(() => expect(api.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Đã tạo hoá đơn INV-CREATED' })));
  expect(reissue.book!.map(row => row.current_reading)).toEqual([1200, 1251]);
  expect(electricLine(calls)).toMatchObject({ previous_reading: 1200, current_reading: 1251 });
  reopen();
  setMonth('2026-11');
  pick('c1');
  await canCreate(true);
  expect(screen.queryByRole('alert')).toBeNull();
});
it('câu báo của lần chưa ghi gì: đóng hộp là hết', async () => {
  await openWithBook({ error: refused });
  api.create.mockRejectedValueOnce(refused);
  await send('1251');
  expect(await alertText()).toBe(REFUSED);
  close(); reopen();
  setMonth('2026-11');
  pick('c1');
  await canCreate(true);
  expect(screen.queryByRole('alert')).toBeNull();
});
it.each([
  ['ngay lần bấm đầu', false],
  ['ở lần bấm lại sau khi mất mạng lúc đọc', true],
])('người khác lập xong hoá đơn của kỳ trong lúc máy đang đọc sổ, %s: không ghi chỉ số, không tạo thêm, báo hoá đơn đã có', async (_name, again) => {
  await openWithBook();
  if (again) {
    reissue.periodQuery.mockImplementationOnce(() => { throw lost; });
    await send('1251');
    expect(await alertText()).toMatch(/^Chưa gửi lệnh tạo hoá đơn/);
  }
  reissue.periodQuery.mockImplementationOnce(() => { reissue.existing = { id: 'hd-11', invoice_number: 'HD-11' }; });
  await send('1300');
  await waitFor(async () => expect(await alertText()).toBe('Phòng Room, hợp đồng C1, kỳ 11/2026 đã có hoá đơn HD-11. Lần bấm này chưa ghi thêm gì.'));
  await canCreate(false);
  expect(api.saveReading).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
});
it('hoá đơn bị từ chối rõ, sau đó kỳ có hoá đơn do lượt khác tạo: bấm lại chỉ hỏi máy chủ, không ghi thêm gì', async () => {
  api.create.mockRejectedValueOnce(refused);
  open();
  await canCreate(true);
  pressCreate();
  expect(await alertText()).toBe(REFUSED);
  reissue.existing = { id: 'hd-11', invoice_number: 'HD-11' };
  api.quote.mockRejectedValue(new Error('Kỳ này đã có hoá đơn'));
  setMonth('2026-12');
  setMonth('2026-11');
  await act(async () => {});
  await canCreate(true);
  pressCreate();
  await waitFor(async () => expect(await alertText()).toBe('Phòng Room, hợp đồng C1, kỳ 11/2026 đã có hoá đơn HD-11. Lần bấm này chưa ghi thêm gì.'));
  expect(api.read).toHaveBeenCalledTimes(1);
  expect(api.create).toHaveBeenCalledTimes(1);
});
it('mất mạng trước khi ghi chỉ số ở hợp đồng có lịch hỗ trợ: bấm lại được, số cuối đã sửa thành 0đ tiền điện thì vẫn hỏi', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  api.withMeter = true;
  open();
  await startNumber('1200');
  reissue.periodQuery.mockImplementationOnce(() => { throw lost; });
  await send('1251');
  expect(await alertText()).toMatch(/^Chưa gửi lệnh tạo hoá đơn: mất kết nối/);
  expect(api.saveReading).not.toHaveBeenCalled();
  await send('1200');
  expect((await screen.findByRole('alertdialog')).textContent).toContain('Số cuối bằng số đầu');
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Đúng, vẫn lập điện 0đ' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
});
it('ngày thuê và ghi chú gõ trước khi chọn hợp đồng thì giữ và gửi đi', async () => {
  reissue.secondCredit = 0;
  open(undefined, () => {
    type('Ngày thuê từ', '2026-11-16');
    type('Ngày thuê đến', '2026-11-30');
    type('Ghi chú', 'Nộp vào ngày 05');
  });
  expect(['Ngày thuê từ', 'Ngày thuê đến', 'Ghi chú'].map(label => (screen.getByLabelText(label) as HTMLInputElement).value)).toEqual(['2026-11-16', '2026-11-30', 'Nộp vào ngày 05']);
  await canCreate(true);
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
  expect(api.create.mock.calls[0]![0]).toMatchObject({ contract_id: 'c1', notes: 'Nộp vào ngày 05' });
});
// Bộ lọc bỏ chọn hợp đồng một nhịp rồi máy tự chọn lại đúng hợp đồng đó.
it('chọn hợp đồng rồi mới lọc đúng phòng của nó: ngày thuê, ghi chú đã gõ còn nguyên và được gửi đi', async () => {
  Object.assign(reissue, { filters: true, meters: [] });
  api.withMeter = true;
  open();
  choose('Toà nhà', 'Nhà A');
  pick('c1');
  type('Ngày thuê từ', '2026-11-16');
  type('Ngày thuê đến', '2026-11-30');
  type('Ghi chú', 'Nộp vào ngày 05');
  choose('Phòng', 'Room');
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Hợp đồng' }).textContent).toContain('C1'));
  await canCreate(true);
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
  expect(api.create.mock.calls[0]![0]).toMatchObject({ contract_id: 'c1', notes: 'Nộp vào ngày 05' });
  expect(api.create.mock.calls[0]![0].items).toContainEqual(expect.objectContaining({ type: 'RENT', from_date: '2026-11-16', to_date: '2026-11-30' }));
});

for (const debtAtSource of [false, true]) {
  const mode = debtAtSource ? 'bật' : 'tắt';
  const debt = { total: 0, sources: [], priorRows: debtAtSource ? [] : undefined };

  it.each([860, 840, 850])(`lập lại hoá đơn lẻ, nợ tại nguồn ${mode}, sổ đang 850 và nhập %i`, async current => {
    api.debt.mockResolvedValue(debt);
    api.withMeter = true;
    reissue.periodReading = 850;
    if (current < 850) {
      api.saveReading.mockResolvedValueOnce({ error: { code: '23514', message: 'meter_readings_current_gte_previous' } });
    }
    open();
    await waitFor(() => expect(screen.getByLabelText('Chỉ số đầu')).toHaveProperty('value', '850'));
    fireEvent.change(screen.getByLabelText('Chỉ số đầu'), { target: { value: '800' } });
    fireEvent.change(screen.getByLabelText('Số cuối'), { target: { value: String(current) } });
    const submit = screen.getByRole('button', { name: 'Tạo' });
    await waitFor(() => expect(submit).toHaveProperty('disabled', false));
    fireEvent.click(submit);
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0][0].items).toContainEqual(expect.objectContaining({
      previous_reading: 800, current_reading: current, quantity: current - 800,
    }));
    expect(api.saveReading).toHaveBeenCalledTimes(current === 850 ? 0 : 1);
    expect(reissue.periodQuery).toHaveBeenCalledWith(expect.stringContaining('current_reading'), ['created_at', 'id']);
    if (current !== 850) expect(api.saveReading).toHaveBeenCalledWith(expect.objectContaining({
      meter_id: 'm1', previous_reading: 800, current_reading: current, settlement_month: '2026-11',
    }));
    if (current === 840) {
      expect((await screen.findByRole('alert')).textContent).toMatch(/chưa ghi xong chỉ số điện.*840.*850/);
      expect(screen.getByRole('link', { name: 'Mở hoá đơn đã lưu' })).toBeTruthy();
      expect(submit).toHaveProperty('disabled', true);
    } else expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    { first: 1180000, second: 0, manual: 0 },
    { first: 1180000, second: 425000, manual: 0 },
    { first: 1180000, second: 1180000, manual: 0 },
    { first: 0, second: 0, manual: 250000 },
  ])(`đổi hợp đồng khi nợ tại nguồn ${mode}, dư $first sang $second, giảm tay $manual`, async ({ first, second, manual }) => {
    api.debt.mockResolvedValue(debt);
    contractRent = 3000000;
    credit.amount = first;
    reissue.secondCredit = second;
    const client = open();
    const submit = screen.getByRole('button', { name: 'Tạo' });
    const discount = screen.getByLabelText('Giảm trừ');
    const notes = screen.getByLabelText('Ghi chú giảm');
    await waitFor(() => expect(submit).toHaveProperty('disabled', false));
    await waitFor(() => expect(discount).toHaveProperty('value', String(first)));
    if (manual) fireEvent.change(discount, { target: { value: String(manual) } });
    fireEvent.change(notes, { target: { value: 'Ghi riêng hợp đồng đầu' } });
    // Có sẵn dữ liệu khách sau. Không được trông chờ một lần tải muộn để điền lại tiền dư.
    client.setQueryData(['contract-discount-slot', 'c2', '2026-11'], reissue.noDiscount);
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('option', { name: 'C2 - Room' }), { key: 'Enter' });
    await waitFor(() => expect(submit).toHaveProperty('disabled', false));
    expect(discount).toHaveProperty('value', String(second));
    expect(screen.getByLabelText('Dư đã trừ').textContent).toBe(String(second));
    const expectedNote = second ? `Nợ ${second.toLocaleString('vi-VN')} Tiền Thối` : '';
    expect(notes).toHaveProperty('value', expectedNote);
    fireEvent.click(submit);
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0][0]).toMatchObject({
      contract_id: 'c2', discount_amount: second, discount_notes: expectedNote || null, applied_credit: second,
    });
  });
}
