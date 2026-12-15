// @vitest-environment jsdom
// Thu thêm là một dòng mới, nợ cũ giữ nguyên trên hoá đơn nguồn.
// Án lệ 12/2026: ô Nợ cũ gõ tay được ⇒ khoản thu thêm bị nhét vào nợ cũ ⇒ hoá đơn không thu được tiền.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ExcelInvoiceDialog from '../ExcelInvoiceDialog';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({ load: vi.fn(), create: vi.fn(), toast: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: async () => ({ data: {}, error: null }) } }));
vi.mock('@/hooks/invoices/useExcelInvoiceData', async original => ({ ...await original<typeof import('@/hooks/invoices/useExcelInvoiceData')>(), fetchExcelInvoiceSource: api.load }));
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

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
beforeEach(() => {
  api.load.mockReset(); api.create.mockReset().mockResolvedValue({ id: 'created' }); api.toast.mockClear();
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

it('đặt cột Thu thêm sau Phí Dịch Vụ, trước Giảm trừ', async () => {
  api.load.mockResolvedValue(source('P101', 'c1'));
  open(); await load('Toà A', 'P101');
  const headers = Array.from(document.querySelectorAll('thead th')).map(th => th.textContent);
  expect(headers.slice(headers.indexOf('Phí Dịch Vụ'), headers.indexOf('Phí Dịch Vụ') + 4)).toEqual(['Phí Dịch Vụ', 'Thu thêm', 'Giảm trừ', 'Tổng']);
  expect(rowOf('P101').children).toHaveLength(headers.length);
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

it.each([500_000, 400_000])('không mang nợ kỳ cũ sang từ bộ nhớ cũ, kể cả khi nguồn ghi %s', async amount => {
  api.load.mockResolvedValue(source('P101', 'c1', { total: 500_000, sources: [oldInvoice(amount)] }));
  open(); await load('Toà A', 'P101');
  expect(screen.queryByLabelText('Nợ cũ phòng P101')).toBeNull();
  expect(screen.queryByLabelText('Lấy lại nợ cũ máy tính phòng P101')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Tạo 1 hoá đơn' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.create.mock.calls[0][0]).toMatchObject({ previous_debt: 0, previous_debt_sources: [] });
});

it('đổi toà không kéo khoản nợ của toà khác vào hoá đơn mới', async () => {
  api.load.mockImplementation(async (building: string) => building === 'b1'
    ? source('A-101', 'cA', { total: 999_000, sources: [oldInvoice(999_000)] }) : source('B-101', 'cB'));
  open(); await load('Toà A', 'A-101');
  await load('Toà B', 'B-101');
  fireEvent.click(screen.getByRole('button', { name: 'Tạo 1 hoá đơn' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.create.mock.calls[0][0]).toMatchObject({ contract_id: 'cB', previous_debt: 0, previous_debt_sources: [] });
});
