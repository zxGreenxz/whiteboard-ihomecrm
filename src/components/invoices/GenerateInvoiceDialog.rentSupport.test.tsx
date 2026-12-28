// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { notifyCreditRefund } from '@/lib/customerCreditRefund';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CONTRACT_SYNC_ENTRIES } from '@/hooks/realtime/contracts';
import { NotSentError } from '@/lib/beforeWrite';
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
  /** Sổ chỉ số như bảng thật (mỗi dòng mang công tơ và kỳ của nó); null thì dùng hai dòng mẫu cũ. */
  book: null as null | { id: string; meter_id: string; settlement_month: string; reading_code?: string; reading_date: string; created_at: string; current_reading: number; status?: string }[],
  /** Câu trả lời của lần đọc sổ ngay trước khi ghi chỉ về tới máy khi lời hứa này xong. */
  bookAnswer: null as Promise<void> | null,
  /** Công tơ điện của phòng; hoá đơn đã có của kỳ đang chọn. */
  meters: [{ id: 'm1' }] as { id: string; initial_reading?: number }[],
  existing: null as { id: string; invoice_number: string } | null,
  /** Lần đọc hoá đơn của kỳ kế tiếp hỏng với lỗi này. */
  existingError: null as unknown,
}));
vi.mock('@/hooks/useInvoices', () => ({ useCreateInvoice: () => ({ mutate: api.create, mutateAsync: api.create, isPending: false }), useExcessAmount: (id: string) => ({ data: id === 'c2' ? reissue.secondCredit : credit.amount }) }));
vi.mock('@/lib/invoiceRentSupport', async original => ({ ...await original<typeof import('@/lib/invoiceRentSupport')>(), readInvoiceRentSupportPlan: api.plan, quoteInvoiceRentSupport: api.quote, readSavedInvoiceSupportRequest: api.read }));
let contractRent = 1000000;
vi.mock('@/hooks/useContracts', () => ({ useContracts: () => ({
  data: (reissue.secondCredit === undefined ? ['c1'] : ['c1', 'c2']).map(id => ({
    id, status: 'ACTIVE', discounts: reissue.secondCredit === undefined ? { version: 2 } : null,
    rent_price: contractRent, room_id: api.withMeter ? 'r1' : undefined, room: { id: 'r1', name: 'Room', building_id: 'b1' },
  })),
}) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: [], isError: api.sourceBlocked }) }));
vi.mock('@/hooks/useRooms', () => ({ useRooms: () => ({ data: [] }) }));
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
    const sameStatus = (row: { status?: string }) => wanted.status === undefined || (row.status ?? 'APPROVED') === wanted.status;
    const query = {
      select: (columns: string) => { fields = columns; return query; }, eq: (column: string, value: unknown) => { wanted[column] = value; return query; }, is: () => query, neq: () => query,
      order: (key: string, options: { ascending: boolean }) => { if (!options.ascending) order.push(key); return query; },
      or: (filter: string) => { api.readFilter(filter); return query; },
      insert: api.saveReading,
      limit: (count: number) => {
        if (table !== 'meter_readings' || count !== 1) return query;
        reissue.periodQuery(fields, order);
        if (reissue.book) {
          const period = reissue.book.filter(row => row.meter_id === wanted.meter_id && row.settlement_month === wanted.settlement_month && sameStatus(row) && !/^(CPH|TLY)/.test(row.reading_code ?? ''));
          const answer = { data: period.slice(-1), error: null };
          return reissue.bookAnswer ? reissue.bookAnswer.then(() => answer) : answer;
        }
        const rows = reissue.periodReading == null ? [] : [{ id: 'period', current_reading: reissue.periodReading, previous_reading: 790 }];
        return { data: api.readFilter.mock.lastCall?.[0]?.includes('CPH') ? rows : [{ id:'CPH-latest' }], error: null };
      },
      maybeSingle: async () => { const error = reissue.existingError; reissue.existingError = null; return error ? { data: null, error } : { data: reissue.existing }; },
      then: (resolve: (response: { data: unknown[] }) => void) => resolve({
        data: table === 'meters'
          ? reissue.meters
          : reissue.book
          ? reissue.book.filter(row => row.meter_id === wanted.meter_id && sameStatus(row))
          : reissue.periodReading != null
          ? [{ id: 'period', reading_date: '2026-11-30', created_at: '2026-11-30T02:00:00Z', current_reading: reissue.periodReading }]
          : [
              { id: 'read-1', reading_date: '2026-11-30', created_at: '2026-10-31T02:00:00Z', current_reading: 1000 },
              { id: 'read-2', reading_date: '2026-11-25', created_at: '2026-11-25T02:00:00Z', current_reading: 1200 },
            ],
      }),
    };
    return query;
  },
} }));
vi.mock('./invoice-entry/InvoiceEntryShell', () => ({ InvoiceEntryShell: ({ ctl, onSubmit, onCancel, submit, validationError, selectors, notice }: React.ComponentProps<typeof import('./invoice-entry/InvoiceEntryShell').InvoiceEntryShell>) => <form onSubmit={onSubmit}><button type="button" onClick={onCancel}>Đóng hộp</button>{selectors('desktop').contract}<input aria-label="Tháng" value={ctl.v.billing_month} onChange={e => ctl.set.billingMonth(e.target.value)} />
  <input aria-label="Số người" value={ctl.v.occupants} onChange={e => ctl.set.occupants(Number(e.target.value))} />
  <NumberInput aria-label="Số cuối" allowDecimal value={ctl.v.current_reading} onChange={ctl.set.curr} />
  <input aria-label="Tiền điện" value={ctl.v.electric_amount} onChange={e => ctl.set.electric(Number(e.target.value))} />
  <input aria-label="Tiền nước" value={ctl.v.water_amount} onChange={e => ctl.set.water(Number(e.target.value))} />
  <input aria-label="PDV" value={ctl.v.pdv_amount} onChange={e => ctl.set.pdv(Number(e.target.value))} />
  <input aria-label="Ghi chú giảm" value={ctl.v.discount_notes ?? ''} onChange={e => ctl.set.discountNotes(e.target.value)} />
  <output aria-label="Dư đã trừ">{ctl.v.applied_credit}</output>
  <NumberInput aria-label="Chỉ số đầu" allowDecimal value={ctl.v.prev_reading} onChange={ctl.set.prev} /><input aria-label="Giảm trừ" value={ctl.v.discount_amount} onChange={e => ctl.set.discount(Number(e.target.value))} /><input aria-label="Giá thuê" value={ctl.v.rent_price} onChange={e => ctl.set.rent(Number(e.target.value))} /><input aria-label="Ngày thuê từ" value={ctl.v.period_start_date ?? ''} onChange={e => ctl.set.periodStart(e.target.value)} /><button type="button" onClick={ctl.set.addExtra}>Thêm khoản</button><button type="button" onClick={() => ctl.set.extraDescription(0, 'Xe của anh A')}>Đổi tên dòng đầu</button><button type="button" onClick={() => ctl.set.extraPrice(0, 90000)}>Sửa giá dòng đầu</button><button type="button" onClick={() => ctl.set.removeExtra(0)}>Xoá dòng đầu</button><output aria-label="Nợ cũ">{ctl.v.previous_debt}</output><output aria-label="Khoản thêm">{(ctl.v.custom_items ?? []).map(item => `${item.description || 'tự thêm'}=${item.unit_price}`).join(' | ')}</output><div>{validationError}</div>{notice}<button type="submit" disabled={submit.disabled}>Tạo</button></form> }));
afterEach(cleanup);
beforeEach(() => {
  reissue.secondCredit = undefined;
  reissue.periodReading = null;
  session.user = { id: 'staff' };
  reissue.book = null; reissue.bookAnswer = null;
  reissue.meters = [{ id: 'm1' }];
  reissue.existing = null;
  reissue.existingError = null;
  reissue.periodQuery.mockClear();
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
const pick = (contract: string) => {
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByRole('option', { name: `${contract} - Room` }), { key: 'Enter' });
};
const setMonth = (value: string) => fireEvent.change(screen.getByLabelText('Tháng'), { target: { value } });
/** Trang Hoá đơn giữ hộp này suốt phiên: đóng rồi mở lại vẫn là một hộp, không dựng mới. */
function Host() {
  const [shown, setShown] = useState(true);
  return <><button type="button" onClick={() => setShown(true)}>Mở lại hộp</button><GenerateInvoiceDialog open={shown} onOpenChange={setShown} /></>;
}
function open(query = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(<QueryClientProvider client={query}><Host /></QueryClientProvider>);
  setMonth('2026-11');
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
  await waitFor(() => expect((screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement).disabled).toBe(false));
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
  await waitFor(() => expect((screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement).disabled).toBe(false));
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
  api.quote.mockClear();
  fireEvent.change(screen.getByLabelText('Giá thuê'), { target: { value: '900000' } });
  await waitFor(() => expect(api.quote).toHaveBeenCalled());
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
// Codex soát lượt 3 (29/12/2026): hợp đồng hoặc kỳ khác phải lập được độc lập. Mỗi kỳ giữ mã yêu cầu riêng nên lập kỳ khác không làm mất
// mã để đối chiếu kỳ còn chưa rõ.
it('kỳ 11 chưa rõ kết quả: lập kỳ 12 được bằng mã khác, quay lại kỳ 11 vẫn đối chiếu bằng đúng mã cũ', async () => {
  api.create.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  open();
  const submit = () => screen.getByRole('button', { name: 'Tạo' }) as HTMLButtonElement;
  await waitFor(() => expect(submit().disabled).toBe(false));
  fireEvent.click(submit());
  await screen.findByText(/^Chưa xác nhận được kết quả tạo hoá đơn/);
  setMonth('2026-12');
  await waitFor(() => expect((screen.getByLabelText('Giảm trừ') as HTMLInputElement).value).toBe('150000'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Còn lần lưu cần đối chiếu: phòng Room, kỳ 11/2026. Chọn đúng hợp đồng và kỳ đó để xem.')).toBeTruthy();
  await waitFor(() => expect(submit().disabled).toBe(false));
  // Mã của kỳ 11 không mở nút của kỳ 12 khi dữ liệu nguồn đang hỏng.
  const redraw = (day: string) => fireEvent.change(screen.getByLabelText('Ngày thuê từ'), { target: { value: day } });
  api.sourceBlocked = true; redraw('2026-12-02');
  expect(submit().disabled).toBe(true);
  api.sourceBlocked = false; redraw('2026-12-01');
  await waitFor(() => expect(submit().disabled).toBe(false));
  fireEvent.click(submit());
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  const [november, december] = api.create.mock.calls.map(([sent]) => sent);
  expect(december.billing_month).toBe('2026-12');
  expect(december.rent_support_context.request_id).not.toBe(november.rent_support_context.request_id);
  // Đổi tháng có thể là sửa cho đúng chứ không phải lập thêm: vẫn hỏi máy chủ lần kỳ 11 trước, chưa có mới tạo kỳ 12.
  expect(api.read).toHaveBeenCalledTimes(1);
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'Mở lại hộp' }));
  setMonth('2026-11');
  pick('c1');
  await screen.findByText(/^Chưa xác nhận được kết quả tạo hoá đơn/);
  api.read.mockResolvedValue({ id: 'old11', invoice_number: 'INV-NOVEMBER', billing_month: '2026-11' });
  await waitFor(() => expect(submit().disabled).toBe(false));
  fireEvent.click(submit());
  await waitFor(() => expect(api.toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Đã tìm thấy hóa đơn đã lưu', description: 'Hóa đơn INV-NOVEMBER — kỳ 2026-11.' })));
  const readNovember = ['org1', 'c1', november.rent_support_context.request_id, undefined];
  expect(api.read.mock.calls).toEqual([readNovember, readNovember]);
  expect(api.create).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: 'Mở lại hộp' }));
  expect(screen.queryByText(/cần đối chiếu/)).toBeNull();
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
  expect(amounts()).toEqual(['3','1250','175000','300000','0']);
  api.services.mockReturnValue({ data: services(200_000, 100_000) });
  enter('Giá thuê', '900000');
  await waitFor(() => expect(amounts()).toEqual(['3','1250','190000','300000','200000']));
  enter('PDV', '0');
  enter('Tiền nước', '50000');
  enter('Tiền điện', '100000');
  api.services.mockReturnValue({ data: services(180_000, 80_000) });
  enter('Giá thuê', '910000');
  expect(amounts()).toEqual(['3','1250','100000','50000','0']);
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

// 29/12/2026 (Codex soát lượt 3): chỉ số điện ghi xong rồi mới mất mạng ngay trước lệnh tạo. Hai kết quả tách nhau: chỉ số thì nói rõ đã ghi
// số nào, hoá đơn chưa gửi thì bấm lại được và chỉ số không ghi lần hai. Chỉ khi chưa rõ hoá đơn đã tạo chưa mới khoá, và chỉ khoá đúng
// hợp đồng với tháng đó. Bản trước khoá cả hộp: đóng mở lại, hợp đồng khác và tháng khác đều không lập được.
const lost = { message: 'TypeError: Load failed', details: '', hint: '', code: '' };
const enterReading = async (value: string) => {
  fireEvent.change(screen.getByLabelText('Số cuối'), { target: { value } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Tạo' })).toHaveProperty('disabled', false));
};
type BookRow = NonNullable<typeof reissue.book>[number];
const bookRow = (row: Partial<BookRow>): BookRow => ({ id: 'r0', meter_id: 'm1', settlement_month: '2026-10', reading_date: '2026-10-31', created_at: '2026-10-31T02:00:00Z', current_reading: 1200, ...row });
/** Máy chủ ghi chỉ số vào sổ (cột chỉ giữ hai số lẻ) rồi trả lời `reply`. */
const saveReadingThen = (reply: unknown) => {
  reissue.book ??= [bookRow({})];
  api.saveReading.mockImplementation(async (row: BookRow) => {
    const book = reissue.book!;
    book.push(bookRow({ id: `r${book.length}`, meter_id: row.meter_id, settlement_month: row.settlement_month, reading_date: row.reading_date,
      created_at: `${row.reading_date}T0${book.length}:00:00Z`, current_reading: Math.round(row.current_reading * 100) / 100 }));
    return reply;
  });
};
/** Lệnh ghi chỉ số không tới máy chủ: sổ không có gì mới, máy khách chỉ biết là mất kết nối. */
const loseReading = () => { reissue.book ??= [bookRow({})]; api.saveReading.mockResolvedValueOnce({ error: lost }); };
/** Lệnh ghi chỉ số kế tiếp đã vào sổ, chỉ mất câu trả lời. */
const landReading = () => {
  const write = api.saveReading.getMockImplementation()!;
  api.saveReading.mockImplementationOnce(async (...args: unknown[]) => { await write(...args); return { error: lost }; });
};
const startNumber = (value: string) => waitFor(() => expect(screen.getByLabelText('Chỉ số đầu')).toHaveProperty('value', value));
const alertText = async () => (await screen.findByRole('alert')).textContent;
const pressCreate = () => fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
const canCreate = (value: boolean) => waitFor(() => expect(screen.getByRole('button', { name: 'Tạo' })).toHaveProperty('disabled', !value));
const reopen = () => { fireEvent.click(screen.getByRole('button', { name: 'Đóng hộp' })); fireEvent.click(screen.getByRole('button', { name: 'Mở lại hộp' })); };
const savedNote = (value: string) => `Đã ghi số cuối ${value} vào sổ chỉ số. `;
const unsureNote = (value: string) => `Chưa rõ số cuối ${value} đã vào sổ chỉ số chưa; máy kiểm lại trước khi ghi lần sau. `;
const SAVED = savedNote('1.251,12');
const UNSURE = unsureNote('1.251,12');
it.each([
  ['chỉ số đã ghi', { error: null }, undefined, new NotSentError('tạo hoá đơn', lost), `${SAVED}Chưa gửi lệnh tạo hoá đơn: mất kết nối`],
  ['chỉ số đã ghi, hợp đồng không có lịch hỗ trợ', { error: null }, 0, new NotSentError('tạo hoá đơn', lost), `${SAVED}Chưa gửi lệnh tạo hoá đơn: mất kết nối`],
  ['chưa rõ chỉ số', { error: lost }, undefined, new NotSentError('tạo hoá đơn', lost), `${UNSURE}Chưa gửi lệnh tạo hoá đơn: mất kết nối`],
  ['chưa rõ chỉ số, hoá đơn bị từ chối rõ', { error: lost }, 0, { code: '42501', message: 'permission denied' }, UNSURE],
])('%s mà hoá đơn chưa tạo: nói riêng từng việc, bấm lại là tạo được và chỉ số chỉ ghi một lần', async (_name, reply, secondCredit, failure, message) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  reissue.secondCredit = secondCredit;
  api.withMeter = true;
  saveReadingThen(reply);
  api.create.mockRejectedValueOnce(failure);
  open();
  await startNumber('1200');
  await enterReading('1251.123');
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(await alertText()).toContain(message);
  await canCreate(true);
  await startNumber('1200');
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  expect(api.saveReading).toHaveBeenCalledTimes(1);
  for (const [sent] of api.create.mock.calls) {
    expect(sent.items).toContainEqual(expect.objectContaining({ previous_reading: 1200, current_reading: 1251.12 }));
  }
  // Hợp đồng có lịch hỗ trợ: vẫn một mã yêu cầu, máy chủ nhận ra nếu lần trước tới trễ.
  const [first, second] = api.create.mock.calls.map(([sent]) => sent.rent_support_context?.request_id);
  expect(second).toBe(first);
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});
it('chỉ số đã ghi mà chưa tạo được hoá đơn, đóng hộp mở lại: tháng khác lập bình thường, đúng kỳ cũ thì nhắc số đã ghi và lấy lại số đầu', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  reissue.secondCredit = 0;
  api.withMeter = true;
  saveReadingThen({ error: null });
  api.create.mockRejectedValueOnce(new NotSentError('tạo hoá đơn', lost));
  open();
  await startNumber('1200');
  await enterReading('1251');
  pressCreate();
  expect(await alertText()).toContain(savedNote('1.251'));
  // Chưa đóng hộp: tháng sau bắt đầu từ số vừa ghi, quay về kỳ cũ thì về số đầu cũ.
  setMonth('2026-12');
  await startNumber('1251');
  expect(screen.queryByRole('alert')).toBeNull();
  setMonth('2026-11');
  await startNumber('1200');
  reopen();
  setMonth('2026-12');
  pick('c1');
  await startNumber('1251');
  expect(screen.queryByRole('alert')).toBeNull();
  await enterReading('1300');
  setMonth('2026-11');
  await startNumber('1200');
  expect(await alertText()).toContain(savedNote('1.251'));
  await enterReading('1251');
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  expect(api.create.mock.calls[1][0]).toMatchObject({ contract_id: 'c1', billing_month: '2026-11' });
  expect(api.create.mock.calls[1][0].items).toContainEqual(expect.objectContaining({ previous_reading: 1200, current_reading: 1251 }));
  expect(api.saveReading).toHaveBeenCalledTimes(1);
  // Hoá đơn tạo xong thì hết nhắc.
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});
it('số đầu người dùng tự sửa đi theo đúng kỳ đó: kỳ khác lấy số vừa ghi, quay lại vẫn là số tự sửa', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  reissue.secondCredit = 0;
  api.withMeter = true;
  saveReadingThen({ error: null });
  api.create.mockRejectedValueOnce(new NotSentError('tạo hoá đơn', lost));
  open();
  await startNumber('1200');
  fireEvent.change(screen.getByLabelText('Chỉ số đầu'), { target: { value: '1190' } });
  await enterReading('1251');
  pressCreate();
  expect(await alertText()).toContain(savedNote('1.251'));
  await startNumber('1190');
  // Mang 1190 sang tháng 12 là tính 1190 → 1251 hai lần.
  setMonth('2026-12');
  await startNumber('1251');
  await enterReading('1300');
  setMonth('2026-11');
  await startNumber('1190');
  await enterReading('1251');
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  expect(api.create.mock.calls[1][0]).toMatchObject({ billing_month: '2026-11', electricity_prev_overridden: true });
  expect(api.create.mock.calls[1][0].items).toContainEqual(expect.objectContaining({ previous_reading: 1190, current_reading: 1251 }));
});
it('ghi chỉ số hai kỳ liền mà chưa tạo được hoá đơn nào: mỗi kỳ giữ số đầu của nó, số đầu tự sửa không lan sang', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  reissue.secondCredit = 0;
  api.withMeter = true;
  saveReadingThen({ error: null });
  api.create.mockRejectedValue(new NotSentError('tạo hoá đơn', lost));
  open();
  await startNumber('1200');
  fireEvent.change(screen.getByLabelText('Chỉ số đầu'), { target: { value: '1190' } });
  await enterReading('1251');
  pressCreate();
  expect(await alertText()).toContain(savedNote('1.251'));
  setMonth('2026-12');
  await startNumber('1251');
  await enterReading('1300');
  pressCreate();
  expect(await alertText()).toContain(savedNote('1.300'));
  expect(api.create.mock.calls[1][0]).toMatchObject({ billing_month: '2026-12', electricity_prev_overridden: false });
  // Nút bật lại nghĩa là đã đọc xong công tơ (số mới nhất nay là 1300), không phải còn số cũ trên màn.
  setMonth('2026-11');
  await canCreate(true);
  await startNumber('1190');
  expect(await alertText()).toContain(savedNote('1.251'));
  setMonth('2026-12');
  await canCreate(true);
  await startNumber('1251');
  expect(await alertText()).toContain(savedNote('1.300'));
});
it('chưa rõ chỉ số đã lưu chưa mà đổi sang tháng khác: đọc lại công tơ, không dùng số đầu cũ', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  reissue.secondCredit = 0;
  api.withMeter = true;
  saveReadingThen({ error: lost });
  api.create.mockRejectedValueOnce(new NotSentError('tạo hoá đơn', lost));
  open();
  await startNumber('1200');
  await enterReading('1251');
  pressCreate();
  expect(await alertText()).toContain(unsureNote('1.251'));
  setMonth('2026-12');
  await startNumber('1251');
  // Quay lại: sổ chỉ số đã có đúng số đó trong đúng kỳ nên nói hẳn là đã ghi.
  setMonth('2026-11');
  await startNumber('1200');
  await waitFor(async () => expect(await alertText()).toContain(savedNote('1.251')));
});
it('chỉ số đã ghi, sửa số cuối nhỏ hơn rồi tạo được hoá đơn: vẫn nói số đã ghi, số đầu trên màn không nhảy', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  reissue.secondCredit = 0;
  api.withMeter = true;
  saveReadingThen({ error: null });
  api.create.mockRejectedValueOnce(new NotSentError('tạo hoá đơn', lost));
  open();
  await startNumber('1200');
  fireEvent.change(screen.getByLabelText('Chỉ số đầu'), { target: { value: '1190' } });
  await enterReading('1251');
  pressCreate();
  expect(await alertText()).toContain(savedNote('1.251'));
  api.saveReading.mockResolvedValueOnce({ error: { code: '23514', message: 'violates check constraint "meter_readings_current_gte_previous"' } });
  await enterReading('1240');
  pressCreate();
  await screen.findByText(/^Đã ghi số cuối 1\.251 vào sổ chỉ số\. Đã tạo .* nhưng chưa ghi xong chỉ số điện\. Số cuối 1240 nhỏ hơn chỉ số 1251 đã ghi trong kỳ\./);
  await canCreate(false);
  expect(screen.getByLabelText('Chỉ số đầu')).toHaveProperty('value', '1190');
});
it('chưa rõ hoá đơn đã tạo chưa: chỉ khoá đúng hợp đồng và tháng đó, đóng hộp mở lại vẫn vậy', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  reissue.secondCredit = 0;
  api.withMeter = true;
  saveReadingThen({ error: null });
  api.create.mockRejectedValueOnce(lost);
  open();
  await startNumber('1200');
  await enterReading('1251');
  pressCreate();
  expect(await alertText()).toMatch(/^Đã ghi số cuối 1\.251 vào sổ chỉ số\. Chưa xác nhận được kết quả tạo hoá đơn/);
  await canCreate(false);
  reopen();
  setMonth('2026-11');
  pick('c2');
  await canCreate(true);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText(/^Còn lần lưu cần đối chiếu: phòng Room, kỳ 11\/2026\./)).toBeTruthy();
  setMonth('2026-12');
  pick('c1');
  await canCreate(true);
  expect(screen.queryByRole('alert')).toBeNull();
  // Chọn lại đúng kỳ đó, máy chủ đã có hoá đơn của kỳ: vẫn khoá, nhưng thôi nhắc ở kỳ khác.
  reissue.existing = { id: 'hd-11', invoice_number: 'HD-11' };
  setMonth('2026-11');
  await canCreate(false);
  expect(await alertText()).toContain('Chưa xác nhận được kết quả tạo hoá đơn');
  reissue.existing = null;
  setMonth('2027-01');
  await canCreate(true);
  expect(screen.queryByText(/cần đối chiếu/)).toBeNull();
  expect(api.create).toHaveBeenCalledTimes(1);
});
it('có chỉ số vừa ghi ở hợp đồng này, đổi sang phòng chưa có công tơ: không mang số của phòng trước sang', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  reissue.secondCredit = 0;
  api.withMeter = true;
  saveReadingThen({ error: null });
  api.create.mockRejectedValueOnce(new NotSentError('tạo hoá đơn', lost));
  open();
  await startNumber('1200');
  fireEvent.change(screen.getByLabelText('Chỉ số đầu'), { target: { value: '1190' } });
  await enterReading('1251');
  pressCreate();
  expect(await alertText()).toContain(savedNote('1.251'));
  reissue.meters = [];
  pick('c2');
  await act(async () => {});
  expect(screen.getByLabelText('Chỉ số đầu')).toHaveProperty('value', '');
});

// Codex soát lượt 4 (29/12/2026): mỗi kỳ giữ riêng số đầu, số cuối và tiền điện gõ tay của lần gửi; «đã ghi» chỉ kết luận theo đúng công tơ
// và đúng kỳ trong sổ.
const lastNumber = () => (screen.getByLabelText('Số cuối') as HTMLInputElement).value;
const notCreated = () => api.create.mockRejectedValueOnce(new NotSentError('tạo hoá đơn', lost));
const electricity = (call: number) => api.create.mock.calls[call][0].items.find((item: { current_reading?: number }) => item.current_reading !== undefined);
/** Hợp đồng không có lịch hỗ trợ, công tơ đang ở 1200; đơn giá điện 3.000 đ. */
async function openForReading(latest = '1200') {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  reissue.secondCredit = 0;
  api.withMeter = true;
  saveReadingThen({ error: null });
  api.create.mockRejectedValue(new NotSentError('tạo hoá đơn', lost));
  open();
  await startNumber(latest);
}
const sendReading = async (value: string, calls: number) => {
  await enterReading(value);
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(calls));
  await canCreate(true);
};
it('đã ghi 1.251 rồi gửi lại 1.260 mà chưa rõ: vẫn giữ số đầu lúc ghi, nói riêng số nào đã ghi số nào chưa rõ', async () => {
  await openForReading();
  fireEvent.change(screen.getByLabelText('Chỉ số đầu'), { target: { value: '1190' } });
  await sendReading('1251', 1);
  loseReading();
  await sendReading('1260', 2);
  expect(await alertText()).toContain(savedNote('1.251') + unsureNote('1.260'));
  setMonth('2026-12');
  await startNumber('1251');
  setMonth('2026-11');
  await startNumber('1190');
  expect(lastNumber()).toBe('1260');
  expect(await alertText()).toContain(savedNote('1.251') + unsureNote('1.260'));
  api.create.mockResolvedValueOnce({ id: 'created1' });
  await canCreate(true);
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(3));
  expect(api.create.mock.calls[2][0]).toMatchObject({ billing_month: '2026-11', electricity_prev_overridden: true });
  expect(electricity(2)).toMatchObject({ previous_reading: 1190, current_reading: 1260 });
  expect(reissue.book?.map(row => row.current_reading)).toEqual([1200, 1251, 1260]);
});
it('đổi kỳ sau khi đã gửi chỉ số: số cuối và tiền điện gõ tay không sang kỳ khác, quay lại thì trả đủ', async () => {
  await openForReading();
  await enterReading('1251');
  const amount = screen.getByLabelText('Tiền điện') as HTMLInputElement;
  fireEvent.change(amount, { target: { value: '170000' } });
  await sendReading('1251', 1);
  // Gõ số cuối thì tiền điện tính lại theo chỉ số; gõ tay lại rồi gửi.
  fireEvent.change(amount, { target: { value: '170000' } });
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  setMonth('2026-12');
  await startNumber('1251');
  expect([lastNumber(), amount.value]).toEqual(['', '0']);
  setMonth('2026-11');
  await startNumber('1200');
  expect([lastNumber(), amount.value]).toEqual(['1251', '170000']);
  await canCreate(true);
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(3));
  expect(electricity(2)).toMatchObject({ previous_reading: 1200, current_reading: 1251 });
  expect(electricity(2).quantity * electricity(2).unit_price).toBeCloseTo(170000, 0);
});
it('phòng thay công tơ giữa chừng: không dùng số của công tơ trước cho công tơ mới', async () => {
  await openForReading();
  fireEvent.change(screen.getByLabelText('Chỉ số đầu'), { target: { value: '1190' } });
  await sendReading('1251', 1);
  loseReading();
  await sendReading('1260', 2);
  reissue.meters = [{ id: 'm2', initial_reading: 5 }];
  setMonth('2026-12');
  await startNumber('5');
  setMonth('2026-11');
  await canCreate(true);
  expect([screen.getByLabelText('Chỉ số đầu'), screen.getByLabelText('Số cuối')].map(box => (box as HTMLInputElement).value)).toEqual(['5', '']);
  expect(await alertText()).toContain('Đã ghi số cuối 1.251 vào sổ chỉ số của công tơ trước. Chưa rõ số cuối 1.260 đã vào sổ chỉ số của công tơ trước chưa; mở sổ đó để xem lại. ');
  // Gửi chỉ số của công tơ mới mà chưa rõ: lời nhắc chỉ nói về số vừa gửi, không gán số của công tơ trước cho nó.
  loseReading();
  await sendReading('30', 3);
  expect(await alertText()).toMatch(/^Chưa rõ số cuối 30 đã vào sổ chỉ số chưa;/);
});
it('phòng vừa gỡ công tơ: không giữ số đầu, số cuối của công tơ cũ', async () => {
  await openForReading();
  await sendReading('1251', 1);
  reissue.meters = [];
  setMonth('2026-12');
  await canCreate(true);
  setMonth('2026-11');
  await canCreate(true);
  expect([screen.getByLabelText('Chỉ số đầu'), screen.getByLabelText('Số cuối')].map(box => (box as HTMLInputElement).value)).toEqual(['', '']);
});
it('chưa gửi chỉ số nào thì đổi kỳ vẫn giữ số cuối và tiền điện đang gõ', async () => {
  await openForReading();
  await enterReading('1251');
  const amount = screen.getByLabelText('Tiền điện') as HTMLInputElement;
  fireEvent.change(amount, { target: { value: '170000' } });
  setMonth('2026-12');
  await canCreate(true);
  expect([lastNumber(), amount.value]).toEqual(['1251', '170000']);
});
it.each(['CPH-1', 'TLY-1'])('sổ có đúng số còn chưa rõ nhưng là dòng %s (chuyển phòng, thanh lý): không coi là kỳ này đã ghi', async reading_code => {
  await openForReading();
  loseReading();
  await sendReading('1251', 1);
  reissue.book!.push(bookRow({ id: 'khac', settlement_month: '2026-11', reading_code, reading_date: '2026-11-20', created_at: '2026-11-20T02:00:00Z', current_reading: 1251 }));
  setMonth('2026-12');
  await startNumber('1251');
  setMonth('2026-11');
  await startNumber('1251');
  expect(await alertText()).toContain(unsureNote('1.251'));
});
it('hoá đơn tạo xong mà chỉ số từ đầu tới giờ vẫn chưa rõ: nói mở sổ chỉ số đối chiếu, không hứa máy kiểm lại', async () => {
  await openForReading();
  loseReading();
  await sendReading('1251', 1);
  loseReading();
  api.create.mockReset().mockResolvedValue({ id: 'created1', invoice_number: 'HD-1' });
  pressCreate();
  await waitFor(async () => expect(await alertText()).toContain('Mở hoá đơn và sổ chỉ số để đối chiếu'));
  expect(await alertText()).not.toContain('máy kiểm lại trước khi ghi lần sau');
});
it('kỳ 11 chưa rõ, kỳ 12 ghi trùng đúng số đó: không coi là kỳ 11 đã ghi, số đầu kỳ 11 là số mới nhất', async () => {
  await openForReading();
  loseReading();
  await sendReading('1251', 1);
  setMonth('2026-12');
  await startNumber('1200');
  await sendReading('1251', 2);
  setMonth('2026-11');
  await startNumber('1251');
  expect(await alertText()).toContain(unsureNote('1.251'));
  expect(await alertText()).not.toContain('Đã ghi');
});
it('kỳ 11 báo chưa rõ nhưng sổ có đúng số đó trong kỳ 11, kỳ 12 đã ghi số lớn hơn: kỳ 11 là đã ghi và giữ số đầu của nó', async () => {
  await openForReading();
  fireEvent.change(screen.getByLabelText('Chỉ số đầu'), { target: { value: '1190' } });
  landReading();
  await sendReading('1251', 1);
  expect(await alertText()).toContain(unsureNote('1.251'));
  setMonth('2026-12');
  await startNumber('1251');
  await sendReading('1300', 2);
  setMonth('2026-11');
  await startNumber('1190');
  await waitFor(async () => expect(await alertText()).toContain(savedNote('1.251')));
  expect(await alertText()).not.toContain('Chưa rõ số cuối');
  expect(lastNumber()).toBe('1251');
});
it.each([
  ['chỉ có kỳ trước', '1200', []],
  ['đã có sẵn chỉ số kỳ 12', '1251', [bookRow({ id: 'r12', settlement_month: '2026-12', reading_date: '2026-12-28', created_at: '2026-12-28T02:00:00Z', current_reading: 1251 })]],
])('chỉ số không tới máy chủ và sổ (%s) chưa có gì mới: quay lại đúng kỳ thì trả lại số đầu tự sửa, kể cả khi đã xoá ô tháng', async (_name, latest, rows) => {
  reissue.book = [bookRow({}), ...rows];
  await openForReading(latest);
  fireEvent.change(screen.getByLabelText('Chỉ số đầu'), { target: { value: '1190' } });
  loseReading();
  await sendReading('1260', 1);
  setMonth('2026-12');
  await startNumber(latest);
  await enterReading('1270');
  setMonth('');
  setMonth('2026-11');
  await startNumber('1190');
  expect(lastNumber()).toBe('1260');
  expect(await alertText()).toContain(unsureNote('1.260'));
});
// Codex soát lượt 5 (29/12/2026).
it('hai lần gửi chỉ số liền đều mất phản hồi mà lần đầu thật ra đã ghi: quay lại kỳ vẫn đúng số đầu, không tính thiếu điện', async () => {
  await openForReading();
  landReading();
  await sendReading('1251', 1);
  loseReading();
  await sendReading('1260', 2);
  // Lần bấm thứ hai đọc sổ thấy 1.251 nên nói hẳn là đã ghi.
  expect(await alertText()).toContain(savedNote('1.251') + unsureNote('1.260'));
  setMonth('2026-12');
  await startNumber('1251');
  setMonth('2026-11');
  await startNumber('1200');
  expect(lastNumber()).toBe('1260');
  await canCreate(true);
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(3));
  expect(electricity(2)).toMatchObject({ previous_reading: 1200, current_reading: 1260 });
});
it('hai số đều chưa rõ, số cũ tới trễ sau lần đọc sổ: nhắc cả hai, quay lại kỳ thì nhận ra số đã ghi và giữ số đầu', async () => {
  await openForReading();
  loseReading();
  await sendReading('1251', 1);
  loseReading();
  await sendReading('1260', 2);
  loseReading();
  await sendReading('1260', 3);
  expect(await alertText()).toContain(unsureNote('1.251 và 1.260'));
  reissue.book!.push(bookRow({ id: 'tre', settlement_month: '2026-11', reading_date: '2026-11-30', created_at: '2026-11-30T05:00:00Z', current_reading: 1251 }));
  setMonth('2026-12');
  await startNumber('1251');
  setMonth('2026-11');
  await startNumber('1200');
  await waitFor(async () => expect(await alertText()).toContain(savedNote('1.251') + unsureNote('1.260')));
  expect(lastNumber()).toBe('1260');
});
it('số trước đã ghi mà mất phản hồi, số sửa lại bị máy chủ từ chối: nói số đã ghi, ô số cuối vẫn là số vừa gõ', async () => {
  await openForReading();
  landReading();
  await sendReading('1251', 1);
  api.saveReading.mockResolvedValueOnce({ error: { code: '23514', message: 'violates check constraint "meter_readings_current_gte_previous"' } });
  await sendReading('1240', 2);
  expect(await alertText()).toContain(savedNote('1.251'));
  expect(await alertText()).not.toContain('Chưa rõ số cuối');
  setMonth('2026-12');
  await startNumber('1251');
  setMonth('2026-11');
  await startNumber('1200');
  expect(lastNumber()).toBe('1240');
});
it('1.251 đã ghi, 1.260 rồi 1.270 đều chưa rõ mà hoá đơn tạo được: chỉ nhắc số chắc chắn đã ghi, quay lại kỳ thấy đúng số của hoá đơn', async () => {
  await openForReading();
  await sendReading('1251', 1);
  loseReading();
  await sendReading('1260', 2);
  loseReading();
  api.create.mockResolvedValueOnce({ id: 'created1', invoice_number: 'HD-1' });
  await enterReading('1270');
  pressCreate();
  await waitFor(async () => expect(await alertText()).toMatch(/^Đã ghi số cuối 1\.251 vào sổ chỉ số\. Đã tạo .*HD-1 nhưng chưa ghi xong chỉ số điện\./));
  expect(electricity(2)).toMatchObject({ previous_reading: 1200, current_reading: 1270 });
  setMonth('2026-12');
  await startNumber('1251');
  expect(lastNumber()).toBe('');
  setMonth('2026-11');
  await startNumber('1200');
  expect(lastNumber()).toBe('1270');
  expect(await alertText()).not.toMatch(/1\.260|kiểm lại/);
  await canCreate(false);
});
it('lần đầu đã tạo được hoá đơn mà chưa rõ chỉ số: sang kỳ sau phải đọc lại công tơ, quay lại vẫn thấy số của hoá đơn', async () => {
  await openForReading();
  landReading();
  api.create.mockResolvedValueOnce({ id: 'created1', invoice_number: 'HD-1' });
  await enterReading('1251');
  pressCreate();
  await waitFor(async () => expect(await alertText()).toContain('Mở hoá đơn và sổ chỉ số để đối chiếu'));
  setMonth('2026-12');
  await startNumber('1251');
  expect(lastNumber()).toBe('');
  setMonth('2026-11');
  await startNumber('1200');
  expect(lastNumber()).toBe('1251');
});
it('chưa rõ cả chỉ số lẫn hoá đơn: kỳ đang khoá thì dặn mở sổ chỉ số xem, không hứa máy kiểm lại', async () => {
  await openForReading();
  loseReading();
  api.create.mockReset().mockRejectedValueOnce(lost);
  await enterReading('1251');
  pressCreate();
  await waitFor(async () => expect(await alertText()).toMatch(/^Chưa rõ số cuối 1\.251 đã vào sổ chỉ số chưa; mở sổ đó để xem lại\. Chưa xác nhận được kết quả tạo hoá đơn/));
  await canCreate(false);
});
it('đã ghi vào công tơ trước, chỉ số công tơ mới bị từ chối mà hoá đơn tạo được: vẫn nhắc số đã ghi ở công tơ trước', async () => {
  await openForReading();
  await sendReading('1251', 1);
  reissue.meters = [{ id: 'm2', initial_reading: 5 }];
  setMonth('2026-12');
  await startNumber('5');
  setMonth('2026-11');
  await startNumber('5');
  api.saveReading.mockResolvedValueOnce({ error: { code: '42501', message: 'permission denied' } });
  api.create.mockResolvedValueOnce({ id: 'created1', invoice_number: 'HD-1' });
  await enterReading('30');
  pressCreate();
  await waitFor(async () => expect(await alertText()).toMatch(/^Đã ghi số cuối 1\.251 vào sổ chỉ số của công tơ trước\. Đã tạo .*HD-1/));
  // Quay lại kỳ thì các ô là số của hoá đơn đã tạo trên công tơ mới (Codex soát lượt 6: trước đây hiện 5 → trống, tiền điện 0 đ).
  setMonth('2026-12');
  await startNumber('5');
  expect(lastNumber()).toBe('');
  setMonth('2026-11');
  await waitFor(() => expect(lastNumber()).toBe('30'));
  expect(['Chỉ số đầu', 'Tiền điện'].map(box => (screen.getByLabelText(box) as HTMLInputElement).value)).toEqual(['5', '87500']);
  expect(await alertText()).toMatch(/^Đã ghi số cuối 1\.251 vào sổ chỉ số của công tơ trước\. Đã tạo .*HD-1/);
  await canCreate(false);
});
it('phòng vừa gỡ công tơ mà hoá đơn vẫn tạo được: sang kỳ khác không mang số cuối theo, quay lại thấy đúng số của hoá đơn', async () => {
  await openForReading();
  await sendReading('1251', 1);
  reissue.meters = [];
  setMonth('2026-12');
  await canCreate(true);
  setMonth('2026-11');
  await canCreate(true);
  fireEvent.change(screen.getByLabelText('Chỉ số đầu'), { target: { value: '1251' } });
  await enterReading('1300');
  api.create.mockResolvedValueOnce({ id: 'created1', invoice_number: 'HD-1' });
  pressCreate();
  await waitFor(async () => expect(await alertText()).toMatch(/^Đã ghi số cuối 1\.251 vào sổ chỉ số\. Đã tạo .*HD-1 .*phòng chưa gắn công tơ điện/));
  setMonth('2026-12');
  await waitFor(() => expect(lastNumber()).toBe(''));
  setMonth('2026-11');
  await waitFor(() => expect(lastNumber()).toBe('1300'));
  await startNumber('1251');
  await canCreate(false);
});
// Codex soát lượt 6 (29/12/2026): coi dòng đã bỏ duyệt là «đã ghi» thì máy giữ số đầu cũ, tiền điện thành gấp đôi.
it('sổ có đúng số còn chưa rõ nhưng dòng đó đã bỏ duyệt: không coi là đã ghi, mở lại hộp thì số đầu theo số mới nhất của sổ', async () => {
  await openForReading();
  loseReading();
  await sendReading('1251', 1);
  reissue.book!.push(bookRow({ id: 'bo-duyet', settlement_month: '2026-11', reading_date: '2026-11-30', created_at: '2026-11-30T05:00:00Z', current_reading: 1251, status: 'UNAPPROVED' }));
  loseReading();
  await sendReading('1260', 2);
  expect(await alertText()).toContain(unsureNote('1.251 và 1.260'));
  reissue.book![0].current_reading = 1230;
  reopen();
  setMonth('2026-11');
  pick('c1');
  await startNumber('1230');
  expect(lastNumber()).toBe('1260');
  api.create.mockReset().mockResolvedValue({ id: 'created1', invoice_number: 'HD-1' });
  await canCreate(true);
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(electricity(0)).toMatchObject({ previous_reading: 1230, current_reading: 1260 });
});
// Phép thử xếp thứ tự ngẫu nhiên (29/12/2026): chỉ số đã ghi mà hoá đơn chưa lập được, rồi người khác bỏ duyệt hay sửa sổ chỉ số.
it.each([
  ['bỏ duyệt số vừa ghi và sửa tháng trước thành 1.230', 'UNAPPROVED', 1230, 1230],
  ['bỏ duyệt số vừa ghi, tháng trước vẫn như lúc gửi', 'UNAPPROVED', 1200, 1190],
  ['sửa tháng trước thành 1.230, số vừa ghi vẫn còn', 'APPROVED', 1230, 1230],
  ['không đổi gì', 'APPROVED', 1200, 1190],
])('đã ghi 1.251 từ số đầu tự sửa 1.190 mà chưa lập được hoá đơn, người khác %s: mở lại hộp thì số đầu theo đúng sổ', async (_name, status, october, start) => {
  await openForReading();
  fireEvent.change(screen.getByLabelText('Chỉ số đầu'), { target: { value: '1190' } });
  await sendReading('1251', 1);
  Object.assign(reissue.book![0]!, { current_reading: october });
  Object.assign(reissue.book![1]!, { status });
  const comeBack = async () => {
    reopen();
    setMonth('2026-11');
    pick('c1');
    await startNumber(String(start));
    expect(lastNumber()).toBe('1251');
    await canCreate(true);
  };
  await comeBack();
  expect((await alertText())?.startsWith(savedNote('1.251'))).toBe(status === 'APPROVED');
  // Bấm lại vẫn chưa lập được hoá đơn: lần này sổ lúc gửi đã có dòng của chính kỳ, mở lại lần nữa số đầu vẫn vậy.
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  await canCreate(true);
  await comeBack();
  api.create.mockReset().mockResolvedValue({ id: 'created1', invoice_number: 'HD-1' });
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(electricity(0)).toMatchObject({ previous_reading: start, current_reading: 1251 });
});
it('lượt khác tạo hoá đơn trong lúc máy còn đang đọc sổ chỉ số: vẫn thấy trước khi ghi, không ghi thêm chỉ số', async () => {
  await openForReading();
  await sendReading('1251', 1);
  let answer = () => {};
  reissue.bookAnswer = new Promise<void>(resolve => { answer = resolve; });
  await enterReading('1300');
  reissue.periodQuery.mockClear();
  pressCreate();
  await waitFor(() => expect(reissue.periodQuery).toHaveBeenCalled());
  await act(async () => {});
  reissue.existing = { id: 'hd-11', invoice_number: 'HD-11' };
  answer();
  await waitFor(async () => expect(await alertText()).toBe(`${savedNote('1.251')}Kỳ này đã có hoá đơn HD-11 do lượt khác tạo. Lần bấm này chưa ghi thêm gì.`));
  expect(reissue.book?.map(row => row.current_reading)).toEqual([1200, 1251]);
  expect(api.create).toHaveBeenCalledTimes(1);
});
/** Màn vẫn tưởng kỳ chưa có hoá đơn (kết quả đọc lúc mở kỳ), trong khi lượt khác vừa tạo HD-11. */
it.each([
  ['chưa gửi gì', 0, () => {}, ''],
  ['đã ghi 1.251 rồi sửa thành 1.300', 1, () => {}, 'Đã ghi số cuối 1.251 vào sổ chỉ số. '],
  // Kỳ đã có hoá đơn thì máy không ghi chỉ số nữa: không hứa «máy kiểm lại».
  ['chưa rõ 1.251 rồi sửa thành 1.300', 1, loseReading, 'Chưa rõ số cuối 1.251 đã vào sổ chỉ số chưa; mở sổ đó để xem lại. '],
])('kỳ vừa có hoá đơn của lượt khác mà màn chưa biết, %s: đọc lại ngay trước khi ghi, không ghi thêm chỉ số', async (_name, before, prepare, note) => {
  await openForReading();
  prepare();
  if (before) await sendReading('1251', 1);
  reissue.existing = { id: 'hd-11', invoice_number: 'HD-11' };
  await enterReading('1300');
  pressCreate();
  await waitFor(async () => expect(await alertText()).toBe(`${note}Kỳ này đã có hoá đơn HD-11 do lượt khác tạo. Lần bấm này chưa ghi thêm gì.`));
  expect(api.saveReading).toHaveBeenCalledTimes(before);
  expect(api.create).toHaveBeenCalledTimes(before);
  await canCreate(false);
});
it.each([
  ['mất mạng', lost],
  ['cổng trước máy chủ hỏng (502), lỗi chỉ có câu chữ', { message: 'Bad Gateway' }],
])('%s lúc xem kỳ đã có hoá đơn chưa: chưa ghi gì, bấm lại được', async (_name, failure) => {
  await openForReading();
  reissue.existingError = failure;
  await enterReading('1251');
  pressCreate();
  await waitFor(async () => expect(await alertText()).toMatch(/^Chưa gửi lệnh tạo hoá đơn: mất kết nối/));
  expect(api.saveReading).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
  await sendReading('1251', 1);
  expect(api.saveReading).toHaveBeenCalledTimes(1);
});
it('phiên đăng nhập hết hạn lúc bấm: nói rõ, chưa ghi chỉ số, chưa tạo hoá đơn', async () => {
  await openForReading();
  session.user = null;
  await enterReading('1251');
  pressCreate();
  await waitFor(async () => expect(await alertText()).toBe('Đăng nhập lại để tiếp tục.'));
  expect(api.saveReading).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
  await canCreate(true);
});
// Máy chủ thôi báo giá hỗ trợ cho kỳ đã có hoá đơn, và số cuối có thể vừa bị sửa hay xoá: lần bấm này chỉ hỏi về lần gửi trước.
it.each([['sửa', '1260'], ['xoá', '']])('kỳ đã có hoá đơn do lượt khác tạo, số cuối vừa %s: bấm lại chỉ hỏi máy chủ, không ghi thêm chỉ số', async (_name, typed) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  api.withMeter = true;
  saveReadingThen({ error: null });
  open();
  await startNumber('1200');
  notCreated();
  await sendReading('1251', 1);
  reissue.existing = { id: 'hd-11', invoice_number: 'HD-11' };
  api.quote.mockRejectedValue(new Error('Kỳ này đã có hoá đơn'));
  setMonth('2026-12');
  setMonth('2026-11');
  await startNumber('1200');
  await enterReading(typed);
  await act(async () => {});
  pressCreate();
  await waitFor(async () => expect(await alertText()).toContain('Kỳ này đã có hoá đơn HD-11 do lượt khác tạo. Lần bấm này chưa ghi thêm gì.'));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(api.read).toHaveBeenCalledTimes(1);
  expect(api.saveReading).toHaveBeenCalledTimes(1);
  expect(api.create).toHaveBeenCalledTimes(1);
  await canCreate(false);
});
it('chưa rõ hoá đơn đã tạo chưa rồi kỳ có hoá đơn của lượt khác: đối chiếu xong thì hết khoá, hoá đơn kia bị huỷ là lập lại được', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  api.withMeter = true;
  saveReadingThen({ error: null });
  open();
  await startNumber('1200');
  api.create.mockRejectedValueOnce(lost);
  await enterReading('1251');
  pressCreate();
  expect(await alertText()).toContain('Chưa xác nhận được kết quả tạo hoá đơn');
  const flip = async () => { setMonth('2026-12'); await canCreate(true); setMonth('2026-11'); await canCreate(true); };
  reissue.existing = { id: 'hd-11', invoice_number: 'HD-11' };
  setMonth('2026-12');
  setMonth('2026-11');
  await startNumber('1200');
  await canCreate(true);
  await act(async () => {});
  pressCreate();
  await waitFor(async () => expect(await alertText()).toContain('do lượt khác tạo'));
  reissue.existing = null;
  await flip();
  pressCreate();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  expect(api.saveReading).toHaveBeenCalledTimes(1);
});
it('mất mạng trước khi ghi chỉ số (chưa gửi gì): bấm lại được, số cuối đã sửa thành 0đ tiền điện thì vẫn hỏi', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  api.withMeter = true;
  open();
  await waitFor(() => expect(screen.getByLabelText('Chỉ số đầu')).toHaveProperty('value', '1200'));
  await enterReading('1251');
  reissue.periodQuery.mockImplementationOnce(() => { throw lost; });
  const submit = screen.getByRole('button', { name: 'Tạo' });
  fireEvent.click(submit);
  await screen.findByText(/^Chưa gửi lệnh tạo hoá đơn: mất kết nối/);
  expect(api.saveReading).not.toHaveBeenCalled();
  await enterReading('1200');
  fireEvent.click(submit);
  expect((await screen.findByRole('alertdialog')).textContent).toContain('Số cuối bằng số đầu');
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Đúng, vẫn lập điện 0đ' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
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
    fireEvent.keyDown(screen.getByRole('option', { name: 'c2 - Room' }), { key: 'Enter' });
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
