// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TILE_READINGS } from '../tileReadings';
import { TileDetailPanel } from '../TileDetailPanel';
import type { BoardScope, InvoiceFact } from '../types';
import { unpaidModel } from '../metrics';
import { paymentLabel, unpaidGroups, type ExitEvidence } from '../unpaidGroups';
import { collectionOffsets } from '@/lib/collect';
import type { InvoiceWithRelations } from '@/types/invoice';

const mock = vi.hoisted(() => ({ invoices: [] as unknown[], exits: vi.fn(), items: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));
vi.mock('@/hooks/useNotifications', () => ({ useMarkAsRead: () => ({}) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org' }) }));
vi.mock('@/hooks/useCollectionReport', () => ({ useThuTienInvoices: () => ({ data: mock.invoices }), useInvoiceItemsLite: mock.items }));
vi.mock('@/hooks/useContractExitCases', () => ({ readContractExitCases: mock.exits }));

const scope: BoardScope = { organizationId: 'org', scopeIds: ['a'], selectedIds: [], buildings: [], month: '2026-12', today: '2026-12-20' };
const perms = { contracts: { view: true, edit: true }, invoices: { view: true } };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const fact = (n: number, over: Partial<InvoiceFact> = {}): InvoiceFact => ({
  id: id(n), roomId: 'room', roomName: '101', buildingId: 'a', buildingName: 'Toà A',
  customer: `Khách ${n}`, contractId: `c${n}`, contractNumber: `C${n}`, contractStatus: 'ACTIVE',
  invoiceKind: 'MONTHLY', invoiceNumber: `INV-${n}`, remaining: 150000, paid: 0, status: 'unpaid', payments: [], ...over,
});
const exit = (n: number, over: Partial<ExitEvidence> = {}): ExitEvidence => ({
  organization_id: 'org', building_id: 'a', room_at_handover_id: 'room', contract_id: `c${n}`,
  current_kind: 'FORFEIT', state: 'FINALIZED', settlement_result: { termination: { extra_invoice_id: id(n) } }, ...over,
});
const invoice = (n: number, status: string, over: Record<string, unknown> = {}) => ({
  id: id(n), organization_id: 'org', building_id: 'a', billing_month: scope.month, invoice_number: `INV-${n}`,
  room_id: 'room', room: { name: '101' }, building: { name: 'Toà A' }, contract_id: `c${n}`,
  contract: { id: `c${n}`, contract_number: `C${n}`, status,
    contract_customers: [{ is_representative: true, customer: { full_name: `Khách ${n}` } }] },
  kind: 'MONTHLY', status: 'APPROVED', paid_amount: 0, remaining_amount: 150000, payments: [], ...over,
});
afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  mock.exits.mockResolvedValue({ total: 1, items: [exit(2)] });
  mock.items.mockReturnValue({ data: [{ amount: 90000, description: 'Điện' }, { amount: 60000, description: 'Vệ sinh' }] });
  mock.invoices = [
    invoice(1, 'ACTIVE', { status: 'PAID', paid_amount: 800000, remaining_amount: 0 }),
    invoice(2, 'TERMINATED', { kind: 'SETTLEMENT' }),
    invoice(3, 'ACTIVE', { organization_id: 'other' }), invoice(4, 'ACTIVE', { building_id: 'b' }),
    invoice(5, 'ACTIVE', { billing_month: '2026-11' }),
  ];
});

it('không gán nợ khách cũ cho khách mới đã trả đủ, kể cả khi đảo thứ tự', () => {
  for (const invoices of [mock.invoices, [...mock.invoices].reverse()]) {
    mock.invoices = invoices;
    const model = TILE_READINGS['chua-thu'](scope).model;
    expect(model?.rows).toEqual([expect.objectContaining({ detail: 'Khách 2', amount: 150000, path: `/invoices/${id(2)}`,
      refs: [{ kind: 'invoice', id: id(2) }] })]);
    expect(model?.unpaid?.invoices.map((i) => i.contractId)).toEqual(['c2']);
  }
});

it('đếm phòng một lần, tách đúng trường hợp và tổng từng cụm theo chứng từ', () => {
  const closed = { contractStatus: 'TERMINATED' };
  const invoices = [fact(1), fact(2, { ...closed, invoiceKind: 'SETTLEMENT' }), fact(3, closed),
    fact(4, { ...closed, invoiceKind: 'SETTLEMENT' }), fact(5, { ...closed, roomId: null }),
    fact(6, { status: 'partial', paid: 100000, remaining: 50000, contractStatus: 'EXTENDED' })];
  const model = unpaidModel(invoices, scope.month, scope.today);
  expect([model.value, model.side?.value, model.groups?.[0]?.value, model.rows[0]?.path]).toEqual([1, 800000, 1, undefined]);
  const groups = unpaidGroups(invoices, 'org', perms, [exit(2), exit(3, { state: 'PENDING', settlement_result: null }),
    exit(4, { current_kind: 'EARLY_RETURN', settlement_result: { termination: { settlement_invoice_id: id(4) } } })]);
  expect(groups.map((g) => [g.id, g.items.length, g.rooms, g.amount])).toEqual([
    ['monthly', 2, 1, 200000], ['pending', 1, 1, 150000], ['settled', 1, 1, 150000],
    ['forfeit', 1, 1, 150000], ['unknown', 1, 0, 150000],
  ]);
  expect(groups.flatMap((g) => g.items.filter((i) => i.kind === 'Thu thêm').map((i) => i.invoice.id))).toEqual([id(2)]);
  expect(paymentLabel(invoices[5]!)).toContain('Đã trả một phần');
});

it('thiếu bằng chứng, lệch công ty, toà, phòng hoặc hợp đồng không được gắn nhãn thanh lý', () => {
  const open = [fact(2, { contractStatus: 'TERMINATED', invoiceKind: 'SETTLEMENT' })];
  for (const exits of [[], [exit(2, { organization_id: 'other' })], [exit(2, { building_id: 'b' })],
    [exit(2, { room_at_handover_id: 'other' })], [exit(3)]]) {
    expect(unpaidGroups(open, 'org', perms, exits)[0]?.id).toBe('unknown');
  }
  expect(unpaidGroups(open, 'org', { contracts: { view: true } }, [exit(2)])[0]?.items[0]?.kind).toBe('Hoá đơn quyết toán');
  expect(unpaidGroups(open, 'org', perms, [exit(2, { settlement_result: { termination: { extra_invoice_id: id(9) } } })])[0]?.items[0]?.kind).toBe('Hoá đơn quyết toán');
});

it('hôm nay tách cấn trừ, bỏ phiếu đảo, gắn từng lần thu đúng hoá đơn và không đếm trùng phòng', () => {
  const pay = (method: string, amount: number) => ({ payment_date: scope.today, payment_method: method, amount });
  const ct = invoice(2, 'TERMINATED', { status: 'PARTIAL_PAID', paid_amount: 70000,
    payments: [pay('CT', 70000), { ...pay('TM', 40000), reversed_at: scope.today }] });
  mock.invoices = [ct, invoice(1, 'ACTIVE', { payments: [pay('TK', 90000)] }), invoice(3, 'ACTIVE', { payments: [pay('TT', 80000)] })];
  const model = TILE_READINGS['chua-thu'](scope).model;
  expect(model?.today?.value).toBe(1);
  expect(model?.today?.rows.map(({ path, amount }) => [path, amount])).toEqual([[`/invoices/${id(1)}`, 90000], [`/invoices/${id(3)}`, 80000]]);
  expect(model?.today?.rows[0]?.detail).toContain('Khách 1');
  expect(model?.facts).toContainEqual({ label: 'Cấn trừ hôm nay', value: '70.000 ₫' });
  expect(paymentLabel(model!.unpaid!.invoices[0]!)).toBe('Đã cấn trừ 70.000 ₫');
  expect(collectionOffsets(mock.invoices as InvoiceWithRelations[], scope.today, scope.today)).toBe(70000);
  expect(collectionOffsets(mock.invoices as InvoiceWithRelations[], '2026-12-21')).toBe(0);
});

function panel(access: Parameters<typeof TileDetailPanel>[0]['perms']) {
  const open = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}>
    <TileDetailPanel tileId="chua-thu" reading={TILE_READINGS['chua-thu'](scope)} changes={[]} today={scope.today}
      notices={{ list: [], unread: 0 }} perms={access} pageTitle="Thu tiền" page="/thu-tien" onOpen={open} onClose={vi.fn()}
      before="bo-coc" after="phieu-duyet" from={undefined} covered={false} onGo={vi.fn()} onSeen={vi.fn()} />
  </QueryClientProvider>);
  return open;
}

it('đưa cụm nợ lên trước, cho xem phí, mở đúng chứng từ và thu gọn từng cụm', async () => {
  mock.invoices.push(...[6, 7, 8, 9].map((n) => invoice(n, 'ACTIVE')));
  const open = panel(perms);
  const header = await screen.findByRole('button', { name: /Còn nợ sau bỏ cọc/ });
  expect(mock.exits).toHaveBeenCalledWith({ contractId: 'c2', buildingIds: ['a'], limit: 1 }, 'org');
  expect(screen.getAllByRole('heading', { level: 3 })[0]?.textContent).toContain('Hoá đơn tháng');
  const row = screen.getByRole('button', { name: /Khách 2/ });
  expect(within(row).getByText(/Thu thêm INV-2 · Hợp đồng C2/)).toBeTruthy();
  expect(row.textContent).toContain('Gồm Điện, Vệ sinh');
  fireEvent.click(row);
  expect(open).toHaveBeenCalledWith({ path: `/invoices/${id(2)}` });
  fireEvent.click(header);
  expect(screen.queryByText('Khách 2')).toBeNull();
  fireEvent.click(screen.getByText(/Xem thêm 1 hoá đơn/));
  expect(screen.getByText('Khách 9')).toBeTruthy();
});

it('ngăn xem nhanh lọc và tìm từng hoá đơn ngay cả khi trùng phòng', async () => {
  mock.invoices.push(...Array.from({ length: 11 }, (_, i) => invoice(i + 10, 'ACTIVE')),
    invoice(6, 'ACTIVE', { status: 'PARTIAL_PAID', paid_amount: 20000, remaining_amount: 130000 }));
  const open = panel(perms);
  await screen.findByRole('button', { name: /Còn nợ sau bỏ cọc/ });
  expect(screen.getByText(/1 phòng · 13 hoá đơn/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /^Một phần/ }));
  expect(screen.queryByText('Khách 2')).toBeNull();
  expect(screen.getByText('Khách 6')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Tất cả/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Tìm' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'khach inv-19 c19' } });
  expect(screen.queryByText('Khách 6')).toBeNull();
  fireEvent.click(screen.getByText('Khách 19'));
  expect(open).toHaveBeenCalledWith({ path: `/invoices/${id(19)}` });
});

it('không tải hồ sơ và không mở chứng từ ngoài toà được cấp quyền', () => {
  const view = { org_wide: false, building_ids: ['b'] };
  const open = panel({ invoices: { view }, contracts: { view } });
  expect(screen.getByText('Chưa rõ tình trạng hợp đồng')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Khách 2/ }));
  expect(open).not.toHaveBeenCalled();
  expect(mock.exits).not.toHaveBeenCalled();
  expect(mock.items).not.toHaveBeenCalled();
});
