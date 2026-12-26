// @vitest-environment jsdom
// Mode Excel: cột «Thu thêm» (một dòng «Khoản thu thêm» như form lẻ) và ô «Nợ cũ» chỉ do máy tính.
// Án lệ 12/2026: ô Nợ cũ gõ tay được ⇒ khoản thu thêm bị nhét vào nợ cũ ⇒ hoá đơn không thu được tiền.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ExcelInvoiceDialog from '../ExcelInvoiceDialog';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({ load: vi.fn(), debt: vi.fn(), create: vi.fn(), toast: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: async () => ({ data: {}, error: null }) } }));
vi.mock('@/hooks/invoices/useExcelInvoiceData', async original => ({ ...await original<typeof import('@/hooks/invoices/useExcelInvoiceData')>(), fetchExcelInvoiceSource: api.load, fetchPreviousDebtForContract: api.debt }));
vi.mock('@/hooks/useInvoices', () => ({ useCreateInvoice: () => ({ mutateAsync: api.create, isPending: false }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org1' }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: [{ id: 'b1', name: 'Toà A' }, { id: 'b2', name: 'Toà B' }] }) }));
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: () => ({ data: [], isLoading: false, isError: false }) }));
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
  api.load.mockReset(); api.debt.mockReset(); api.create.mockReset().mockResolvedValue({ id: 'created' }); api.toast.mockClear();
  vi.stubGlobal('PointerEvent', MouseEvent); HTMLElement.prototype.scrollIntoView = vi.fn(); HTMLElement.prototype.hasPointerCapture = vi.fn(() => false); HTMLElement.prototype.releasePointerCapture = vi.fn();
});

function open() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ExcelInvoiceDialog open onOpenChange={() => {}} /></QueryClientProvider>);
  fireEvent.change(document.querySelector('input[type="month"]')!, { target: { value: '2026-11' } });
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
  expect(api.create.mock.calls.map(([payload]) => payload.contract_id)).toEqual(['c2']);
  expect(api.create.mock.calls[0][0].billing_month).toBe('2026-12');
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
  const items = api.create.mock.calls[0][0].items as Array<Record<string, unknown>>;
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
  expect(api.create.mock.calls[0][0]).toMatchObject({ previous_debt: 0, previous_debt_sources: [] });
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
