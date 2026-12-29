// @vitest-environment jsdom
// Thanh toán hàng loạt (đợt 1 sửa phiếu, 25/09/2026): mỗi hình thức vào đúng sổ
// nhận do máy chủ cho phép; hình thức chưa có sổ ⇒ chặn; phòng vừa được thu cùng
// số tiền trong 30 phút ⇒ hỏi lại trước khi ghi.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import BulkRecordPaymentDialog from '../BulkRecordPaymentDialog';

const mocks = vi.hoisted(() => ({
  rowCount: 1,
  paid: 0,
  byContract: false,
  ghi: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  toast: vi.fn(),
  recent: vi.fn(),
  soNhan: {
    collectorUserId: 'collector',
    personalCashBook: { id: 'hiep-thu', name: 'Hiệp Thu' } as { id: string; name: string } | null,
    TK: [] as Array<{ id: string; name: string; isDefault?: boolean }>,
    TT: [] as Array<{ id: string; name: string; isDefault?: boolean }>,
  },
}));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: { invoices: { record_payment: true } } }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: [{ id: 'building', name: 'DEMO', organization_id: 'org' }] }) }));
vi.mock('@/hooks/useAccounts', () => ({ useAccounts: () => ({ data: [] }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'collector' } }) }));
vi.mock('@/hooks/useBulkRecordPayment', () => ({ useBulkRecordPayment: () => ({ mutateAsync: mocks.ghi }) }));
vi.mock('@/hooks/useReceivingCashbooks', async importOriginal => {
  const actual = await importOriginal<typeof import('@/hooks/useReceivingCashbooks')>();
  return { ...actual, useReceivingCashbooks: () => ({ data: mocks.soNhan, isError: false, error: null }) };
});
vi.mock('@/hooks/useCollectionTenders', () => ({ fetchRecentInvoiceCollections: mocks.recent }));
vi.mock('@/hooks/useClipboardImagePaste', () => ({ useClipboardImagePaste: () => ({}) }));
vi.mock('@/hooks/useInvoices', () => ({ useInvoice: () => ({ data: undefined }) }));
vi.mock('../EditInvoiceDialog', () => ({ default: () => null }));
vi.mock('../PaymentsSummaryDialog', () => ({ default: () => null }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'collector' }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc, from: mocks.from } }));
vi.mock('@/components/ui/select', async importOriginal => {
  const actual = await importOriginal<typeof import('@/components/ui/select')>();
  return { ...actual, SelectContent: (props: React.ComponentProps<typeof actual.SelectContent>) => <actual.SelectContent {...props} position="item-aligned" /> };
});

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.rowCount = 1;
  mocks.paid = 0;
  mocks.byContract = false;
  mocks.rpc.mockReset();
  mocks.from.mockImplementation(() => {
    const rows = Array.from({ length: mocks.rowCount }, (_, index) => ({
      id: index ? 'invoice' + index : 'invoice', invoice_number: 'DEMO-00' + (index+1), room_id: 'room' + index,
      room: { name: 'P' + (101 + index) }, status: 'APPROVED', contract: { id: 'ct' + index },
      contract_id: mocks.byContract ? 'ct' + index : undefined,
      total_amount: 1000000, paid_amount: mocks.paid, remaining_amount: 1000000 - mocks.paid,
    }));
    const builder = { select: () => builder, eq: () => builder, in: () => builder, gt: () => builder, is: async () => ({ data: rows, error: null }) };
    return builder;
  });
  mocks.soNhan.personalCashBook = { id: 'hiep-thu', name: 'Hiệp Thu' };
  mocks.soNhan.TK = [];
  mocks.soNhan.TT = [];
  mocks.ghi.mockResolvedValue({ ok: ['invoice'], failures: [] });
  mocks.recent.mockResolvedValue([]);
  vi.stubGlobal('PointerEvent', MouseEvent);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  HTMLElement.prototype.releasePointerCapture = vi.fn();
});

/** Chọn toà, tải dòng, gõ tiền vào ô TM (hoặc TK) của phòng P101. */
async function nhapTien(cot: 'TM' | 'TK', tien: string) {
  const ui = render(<BulkRecordPaymentDialog open onOpenChange={() => {}} />);
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByRole('option', { name: 'DEMO' }), { key: 'Enter' });
  fireEvent.click(screen.getByRole('button', { name: 'Tải dữ liệu' }));
  const dong = (await screen.findByText('P101')).closest('tr') as HTMLElement;
  // Thứ tự ô số trong dòng: TM, TT, TK, Tiền thối, Ghi chú.
  const o = within(dong).getAllByRole('textbox');
  fireEvent.change(o[cot === 'TM' ? 0 : 2], { target: { value: tien } });
  return ui;
}

it.each([false, true])('thu một phần rồi mở lại, thu theo hợp đồng %s, vẫn chọn được phần còn lại', async enabled => {
  mocks.byContract = enabled;
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === 'get_contract_collection_flags_v1') return { data: [{ organization_id: 'org', enabled }] };
    if (name === 'contract_collection_debts_v1') return { data: [{
      contract_id: 'ct0', invoice_id: 'invoice', billing_month: '2026-12', outstanding: 1000000 - mocks.paid,
      total_amount: 1000000, paid_amount: mocks.paid, deposit_remaining: 0,
    }] };
    if (name === 'contract_receipt_status_v1') return { data: { duplicate: false } };
    throw new Error(name);
  });
  const ui = await nhapTien('TM', '400.000');
  fireEvent.click(screen.getByRole('button', { name: /Ghi nhận 1 thanh toán/ }));
  await waitFor(() => expect(mocks.ghi).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByText('P101')).toBeNull());
  mocks.paid = 400000;
  ui.rerender(<BulkRecordPaymentDialog open={false} onOpenChange={() => {}} />);
  ui.rerender(<BulkRecordPaymentDialog open onOpenChange={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Tải dữ liệu' }));
  const row = (await screen.findByText('P101')).closest('tr');
  if (!row) throw new Error('Thiếu dòng thu');
  expect(within(row).getByRole('checkbox', { name: 'Chọn phòng P101' })).toHaveProperty('disabled', false);
  fireEvent.change(within(row).getAllByRole('textbox')[0], { target: { value: '600.000' } });
  fireEvent.click(screen.getByRole('button', { name: /Ghi nhận 1 thanh toán/ }));
  await waitFor(() => expect(mocks.ghi).toHaveBeenCalledTimes(2));
});

it('tải xong chỉ mở lại dòng đã thu, giữ khoá dòng chưa rõ kết quả', async () => {
  mocks.rowCount = 2;
  mocks.ghi.mockResolvedValueOnce({ ok: ['invoice'],
    failures: [{ invoice_id: 'invoice1', room_name: 'P102', message: 'Chờ kiểm tra', outcomeUnknown: true }] });
  await nhapTien('TM', '400.000');
  const row = (room: string) => {
    const tr = screen.getByText(room).closest('tr');
    if (!tr) throw new Error('Thiếu dòng thu');
    return within(tr);
  };
  fireEvent.change(row('P102').getAllByRole('textbox')[0], { target: { value: '400.000' } });
  fireEvent.click(screen.getByRole('button', { name: /Ghi nhận 2 thanh toán/ }));
  const select = (room: string) => row(room).getByRole('checkbox', { name: 'Chọn phòng ' + room });
  await waitFor(() => expect(select('P101')).toHaveProperty('disabled', true));
  expect(select('P102')).toHaveProperty('disabled', true);
  mocks.paid = 400000;
  fireEvent.click(screen.getByRole('button', { name: 'Tải dữ liệu' }));
  await waitFor(() => expect(select('P101')).toHaveProperty('disabled', false));
  expect(select('P102')).toHaveProperty('disabled', true);
  expect(select('P102').getAttribute('aria-checked')).toBe('false');
});

it('tiền mặt vào sổ tiền mặt riêng của người thu (bảng sổ theo hình thức)', async () => {
  await nhapTien('TM', '1.000.000');
  fireEvent.click(screen.getByRole('button', { name: /Ghi nhận 1 thanh toán/ }));
  await waitFor(() => expect(mocks.ghi).toHaveBeenCalledTimes(1));
  expect(mocks.ghi.mock.lastCall?.[0].items[0]).toMatchObject({
    invoice_id: 'invoice',
    amount_tm: 1_000_000,
    account_id: 'hiep-thu',
    accounts: { TM: 'hiep-thu' },
  });
});

it('gom dư lớn vào một câu, sửa chưa ghi cả năm phòng, gửi lại đúng dòng lỗi không hỏi lần nữa', async () => {
  mocks.rowCount = 5;
  mocks.soNhan.TK = [{ id: 'bank', name: 'Ngân hàng', isDefault: true }];
  mocks.ghi.mockResolvedValueOnce({ ok: ['invoice1','invoice2','invoice3','invoice4'],
    failures: [{ invoice_id: 'invoice', room_name: 'P101', message: 'Sổ đã khoá' }] });
  await nhapTien('TK', '2.000.000.000');
  for (const number of [102, 103, 104, 105]) {
    const row = screen.getByText('P' + number).closest('tr')!;
    fireEvent.change(within(row).getAllByRole('textbox')[0], { target: { value: '1.000.000' } });
  }
  const send = screen.getByRole('button', { name: /Ghi nhận 5 thanh toán/ });
  fireEvent.click(send);
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog.textContent).toContain('P101 — Khách đưa 2 tỷ?');
  expect(dialog.textContent).toContain('giữ lại 1.999.000.000 đ');
  expect(dialog.textContent).not.toContain('P102');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Sửa lại' }));
  expect(mocks.ghi).not.toHaveBeenCalled();
  expect(mocks.recent).not.toHaveBeenCalled();
  fireEvent.click(send);
  fireEvent.click(await screen.findByRole('button', { name: 'Đúng, tiếp tục thu' }));
  await waitFor(() => expect(mocks.ghi).toHaveBeenCalledOnce());
  expect(mocks.ghi.mock.calls[0][0].items).toHaveLength(5);
  fireEvent.click(await screen.findByRole('button', { name: /Ghi nhận 1 thanh toán/ }));
  await waitFor(() => expect(mocks.ghi).toHaveBeenCalledTimes(2));
  expect(mocks.ghi.mock.calls[1][0].items).toEqual([mocks.ghi.mock.calls[0][0].items[0]]);
  // Lần gửi lại vẫn dò khoản thu vừa có, vì người khác có thể đã thu xen giữa; không thấy trùng thì không hỏi gì.
  expect(mocks.recent).toHaveBeenCalledTimes(2);
});

it('chuyển khoản ở toà chưa cài sổ: chặn, báo câu hướng dẫn, không ghi', async () => {
  await nhapTien('TK', '1.000.000');
  fireEvent.click(screen.getByRole('button', { name: /Ghi nhận 1 thanh toán/ }));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
    title: 'Thiếu sổ nhận tiền',
    description:
      'Người thu chưa dùng được sổ nhận Chuyển khoản nào của toà DEMO: toà chưa cài sổ, ' +
      'hoặc người thu chưa được giao giữ/biết sổ đó — nhờ chủ công ty kiểm ở Sổ quỹ → Sổ nhận tiền.',
  })));
  expect(mocks.ghi).not.toHaveBeenCalled();
});

it('chuyển khoản vào sổ mặc định của toà', async () => {
  mocks.soNhan.TK = [{ id: 'mbhiep', name: 'MBHIEP', isDefault: true }, { id: 'tkhiep', name: 'TKHIEP' }];
  await nhapTien('TK', '1.000.000');
  fireEvent.click(screen.getByRole('button', { name: /Ghi nhận 1 thanh toán/ }));
  await waitFor(() => expect(mocks.ghi).toHaveBeenCalledTimes(1));
  expect(mocks.ghi.mock.lastCall?.[0].items[0]).toMatchObject({ amount_tk: 1_000_000, accounts: { TK: 'mbhiep' } });
});

it('phòng vừa được thu cùng số tiền trong 30 phút: hỏi lại rồi mới ghi', async () => {
  mocks.recent.mockResolvedValue([{
    id: 'c1', invoice_id: 'invoice', status: 'ACTIVE', actor_id: 'x', gross_amount: 1_000_000,
    created_at: new Date(Date.now() - 60_000).toISOString(), collector_name: 'Hiển',
  }]);
  await nhapTien('TM', '1.000.000');
  fireEvent.click(screen.getByRole('button', { name: /Ghi nhận 1 thanh toán/ }));
  expect(await screen.findByText(/P101: 1\.000\.000 đ lúc \d\d:\d\d bởi Hiển/)).toBeTruthy();
  expect(mocks.ghi).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Vẫn thu tiếp' }));
  await waitFor(() => expect(mocks.ghi).toHaveBeenCalledTimes(1));
  expect(mocks.recent).toHaveBeenCalledTimes(1);
});

// 28/12/2026, Codex soát: mất mạng trước khi gửi thì dòng vẫn bấm lại được. Giữa hai lần bấm, người khác có thể vừa thu đúng số đó.
const chuaGui = { ok: [], failures: [{ invoice_id: 'invoice', room_name: 'P101', message: 'Chưa gửi lệnh thu tiền: mất kết nối. Kiểm tra mạng rồi bấm lại.' }] };
const hienVuaThu = () => ({
  id: 'c1', invoice_id: 'invoice', status: 'ACTIVE', actor_id: 'x', gross_amount: 1_000_000,
  created_at: new Date(Date.now() - 60_000).toISOString(), collector_name: 'Hiển',
});
const nutGhi = () => screen.getByRole('button', { name: /Ghi nhận 1 thanh toán/ });

it('chưa gửi được vì mất mạng, trong lúc đó người khác thu cùng số tiền: bấm lại phải hỏi trước khi ghi', async () => {
  mocks.ghi.mockResolvedValueOnce(chuaGui);
  await nhapTien('TM', '1.000.000');
  fireEvent.click(nutGhi());
  expect((await screen.findAllByText(/Chưa gửi lệnh thu tiền/)).length).toBeGreaterThan(0);
  mocks.recent.mockResolvedValue([hienVuaThu()]);
  await waitFor(() => expect(nutGhi()).toHaveProperty('disabled', false));
  fireEvent.click(nutGhi());
  expect(await screen.findByText(/P101: 1\.000\.000 đ lúc \d\d:\d\d bởi Hiển/)).toBeTruthy();
  expect(mocks.ghi).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Vẫn thu tiếp' }));
  await waitFor(() => expect(mocks.ghi).toHaveBeenCalledTimes(2));
  const [truoc, sau] = mocks.ghi.mock.calls.map(([input]) => input.items[0]);
  expect(sau.idempotency_key).toBe(truoc.idempotency_key);
  expect([truoc.duplicateConfirmed, sau.duplicateConfirmed]).toEqual([false, true]);
});

it('đã chọn «Vẫn thu tiếp» mà lần đó chưa gửi được: lần bấm sau dò và hỏi lại từ đầu', async () => {
  mocks.ghi.mockResolvedValueOnce(chuaGui);
  mocks.recent.mockResolvedValue([hienVuaThu()]);
  await nhapTien('TM', '1.000.000');
  fireEvent.click(nutGhi());
  fireEvent.click(await screen.findByRole('button', { name: 'Vẫn thu tiếp' }));
  await waitFor(() => expect(mocks.ghi).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(nutGhi()).toHaveProperty('disabled', false));
  fireEvent.click(nutGhi());
  expect(await screen.findByRole('button', { name: 'Vẫn thu tiếp' })).toBeTruthy();
  expect(mocks.ghi).toHaveBeenCalledTimes(1);
  expect(mocks.recent).toHaveBeenCalledTimes(2);
});

it('D08 kiểm tra khoản thu gần đây lỗi: giữ số tiền, không mời bỏ qua và chỉ tiếp sau lần đọc thành công', async () => {
  mocks.recent.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await nhapTien('TM', '1.000.000');
  fireEvent.click(screen.getByRole('button', { name: /Ghi nhận 1 thanh toán/ }));
  expect(await screen.findByText('Chưa kiểm tra được các khoản thu gần đây. Chưa gửi lệnh thu tiền; dữ liệu đã nhập vẫn được giữ. Bấm ghi nhận để kiểm tra lại.')).toBeTruthy();
  expect(screen.queryByRole('button', {name:'Vẫn thu tiếp'})).toBeNull();
  expect(mocks.ghi).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Ghi nhận 1 thanh toán/ }));
  await waitFor(()=>expect(mocks.ghi).toHaveBeenCalledOnce());
  expect(mocks.recent).toHaveBeenCalledTimes(2);
});

it('BẬT, gộp từng hợp đồng, gửi đúng kế hoạch và tiếp tục các dòng khác khi một dòng bị từ chối', async () => {
  // Chạy cả hook ghi thật tới biên RPC, kể cả bước tách lỗi theo dòng.
  const { useBulkRecordPayment } = await vi.importActual<typeof import('@/hooks/useBulkRecordPayment')>('@/hooks/useBulkRecordPayment');
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false, gcTime: 0 } } });
  const { result } = renderHook(() => useBulkRecordPayment(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  mocks.ghi.mockImplementationOnce(result.current.mutateAsync);
  const invoice = (id: string, room: string, contract_id: string | null) => ({
    id, contract_id, room: { name: room }, room_id: room, invoice_number: id, organization_id: 'org',
    status: 'APPROVED', total_amount: 900_000, paid_amount: 0, remaining_amount: 900_000, invoice_items: [],
  });
  const rows = [
    invoice('a', 'P101', 'A'), invoice('a2', 'P101', 'A'), invoice('b', 'P102', 'B'),
    invoice('single', 'P103', null), invoice('settled', 'P104', 'C'),
  ];
  const due = (contract_id: string, invoice_id: string, billing_month: string, outstanding: number) => ({
    contract_id, invoice_id, billing_month, outstanding, total_amount: outstanding, paid_amount: 0, deposit_remaining: 0,
  });
  mocks.from.mockImplementation((table: string) => {
    if (table === 'accounts') return { select: () => ({ in: async () => ({ data: [{ id: 'hiep-thu', is_virtual: false }] }) }) };
    let id: string;
    const builder = {
      select: () => builder, eq: (field: string, value: string) => { if (field === 'id') id = value; return builder; },
      in: () => builder, gt: () => builder, is: async () => ({ data: rows }),
      single: async () => ({ data: rows.find(row => row.id === id) }),
    };
    return builder;
  });
  mocks.rpc.mockImplementation(async (name: string, args?: { p_invoice_id: string }) => {
    if (name === 'get_contract_collection_flags_v1') return { data: [{ organization_id: 'org', enabled: true }] };
    if (name === 'contract_collection_debts_v1') return { data: [
      due('A', 'prior', '2026-11', 320_000), due('A', 'a', '2026-12', 900_000),
      due('B', 'b', '2026-12', 900_000), due('A', 'a2', '2026-12', 900_000),
    ] };
    if (name === 'contract_receipt_status_v1') return { data: { duplicate: false } };
    if (name !== 'record_invoice_collection_v5' || !args) throw new Error(name);
    if (args.p_invoice_id === 'a') return { error: { code: 'PT409', message: 'Công nợ vừa đổi, tải lại.', hint: 'job_rule:contract_balance_changed' } };
    return { data: {
      collection_id: 'receipt-' + args.p_invoice_id, invoice_id: args.p_invoice_id, applied_amount: 900_000,
      tenders: [], invoice: { id: args.p_invoice_id, remaining_amount: 0 },
    } };
  });

  await nhapTien('TM', '1.220.000');
  expect(screen.getAllByText('P101')).toHaveLength(1);
  expect(screen.queryByText('P104')).toBeNull();
  for (const room of ['P102', 'P103']) {
    const row = screen.getByText(room).closest('tr')!;
    fireEvent.change(within(row).getAllByRole('textbox')[0], { target: { value: '900000' } });
  }
  fireEvent.click(screen.getByRole('button', { name: /Ghi nhận 3 thanh toán/ }));
  expect(await screen.findByText(/• P101:/)).toBeTruthy();
  const calls = mocks.rpc.mock.calls.filter(([name]) => name === 'record_invoice_collection_v5').map(([, args]) => args);
  expect(calls.map(call => call.p_invoice_id)).toEqual(['a', 'b', 'single']);
  expect(calls[0].p_tenders[0].contract_plan).toEqual([
    ['prior', 320_000, 0, 320_000], ['a', 900_000, 0, 900_000], ['a2', 900_000, 0, 900_000],
  ]);
  expect(calls[1].p_tenders[0].contract_plan).toEqual([['b', 900_000, 0, 900_000]]);
  expect(calls[2].p_tenders[0]).not.toHaveProperty('contract_plan');
  await expect(mocks.ghi.mock.results[0].value).resolves.toMatchObject({ ok: ['b', 'single'], failures: [{ invoice_id: 'a' }] });
  expect(screen.getByRole('button', { name: /Ghi nhận 1 thanh toán/ })).toBeTruthy();
});
