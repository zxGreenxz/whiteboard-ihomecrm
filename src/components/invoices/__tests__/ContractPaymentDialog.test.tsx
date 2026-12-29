// @vitest-environment jsdom
import { useState } from 'react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { InvoiceWithRelations } from '@/types/invoice';
import ContractPaymentDialog from '../ContractPaymentDialog';
import { useContractDebts } from '@/hooks/useContractDebts';

const h = vi.hoisted(() => ({
  rpc: vi.fn(), close: vi.fn(), single: vi.fn(),
  accounts: [{ id: 'book', name: 'Sổ thu', is_virtual: false, organization_id: 'org' }],
  books: { collectorUserId: 'u1', personalCashBook: { id: 'book', name: 'Sổ thu' }, TK: [], TT: [] },
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: h.rpc,
    from: () => {
      const query = { select: () => query, eq: () => query, single: h.single };
      return query;
    },
  },
}));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'u1' }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/useAccounts', () => ({ useAccounts: () => ({ data: h.accounts }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'u1' } }) }));
vi.mock('@/hooks/useReceivingCashbooks', async original => ({
  ...await original<typeof import('@/hooks/useReceivingCashbooks')>(),
  useReceivingCashbooks: () => ({ data: h.books, isError: false }),
}));
vi.mock('@/hooks/useCollectionTenders', () => ({ fetchRecentInvoiceCollections: async () => [] }));
vi.mock('@/hooks/useClipboardImagePaste', () => ({ useClipboardImagePaste: () => ({}) }));
vi.mock('@/lib/receiptUpload', () => ({
  validateReceiptFile: () => null, uploadReceiptToStorage: async () => 'https://storage.test/thu.webp',
}));
vi.mock('@/components/bank-reconcile/TransferStatus', () => ({ TransferStatus: () => null }));

const invoice = {
  id: 'invoice', organization_id: 'org', building_id: 'b1', invoice_number: 'HD01',
  total_amount: 2_000_000, paid_amount: 0, invoice_items: [], payments: [], contract_id: 'contract',
  billing_month: '2026-12',
} as unknown as InvoiceWithRelations;
const flags = 'get_contract_collection_flags_v1';
const debts = 'contract_collection_debts_v1';
const collect = 'record_invoice_collection_v5';
const offline = () => { throw new TypeError('Failed to fetch'); };
const submit = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Ghi nhận thanh toán' });
const amount = (index: number) => document.querySelector<HTMLInputElement>(`input[name="payment_lines.${index}.amount"]`)!;

function PaymentForm() {
  const [visible, setVisible] = useState(true);
  return <>
    {!visible && <button type="button" onClick={() => setVisible(true)}>Thu lại</button>}
    <ContractPaymentDialog open={visible} invoice={invoice} onOpenChange={value => {
      h.close(value);
      setVisible(value);
    }} />
  </>;
}
function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(<QueryClientProvider client={client}>
    <PaymentForm />
  </QueryClientProvider>);
  return client;
}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:chung-tu'; }
    static revokeObjectURL() {}
  });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  h.rpc.mockReset();
  h.single.mockReset().mockResolvedValue({ data: { organization_id: 'org' } });
  h.close.mockClear();
  localStorage.clear();
});
afterEach(() => { cleanup(); onlineManager.setOnline(true); vi.unstubAllGlobals(); localStorage.clear(); });

it('đọc cờ bị treo vẫn dùng tiêu đề chung, bấm Thử lại đọc cờ mới và mở hộp thu cũ', async () => {
  h.rpc.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce({ data: [] });
  open();
  expect(await screen.findByRole('heading', { name: 'Ghi nhận thanh toán' })).toBeTruthy();
  expect(screen.queryByText('Thu theo hợp đồng')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByLabelText('Tiền khách đưa *')).toBeTruthy();
  expect(h.rpc.mock.calls.map(([name]) => name)).toEqual([flags, flags]);
});

it('lần đọc cờ đầu tiên bị tạm dừng khi mất mạng vẫn có nút thử lại', async () => {
  onlineManager.setOnline(false);
  h.rpc.mockResolvedValue({ data: [] });
  open();
  expect(await screen.findByRole('button', { name: 'Thử lại' })).toBeTruthy();
  expect(screen.queryByLabelText('Tiền khách đưa *')).toBeNull();
  expect(h.rpc).not.toHaveBeenCalled();
  await act(async () => { onlineManager.setOnline(true); });
  expect(await screen.findByLabelText('Tiền khách đưa *')).toBeTruthy();
});

const activeFlag = { data: [{ organization_id: 'org', enabled: true }] };
const activeDebts = { data: [{
  outstanding: 2_000_000, paid_amount: 0, total_amount: 2_000_000, deposit_remaining: 0,
  contract_id: 'contract', invoice_id: invoice.id, billing_month: invoice.billing_month,
}] };

it('chỉ đọc trước cờ khi ẩn cột, báo lỗi ngay tại chỗ cho cả hai lượt đọc', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: Infinity } } });
  function List({ visible }: { visible: boolean }) {
    const { rows } = useContractDebts('org', ['contract'], visible, true);
    return <div>{rows?.[0]?.invoice_id ?? 'trống'}</div>;
  }
  h.rpc.mockResolvedValueOnce(activeFlag).mockResolvedValueOnce(activeDebts);
  const show = (visible: boolean) => <QueryClientProvider client={client}><List visible={visible} /></QueryClientProvider>;
  const view = render(show(false));
  await waitFor(() => expect(client.getQueryData(['contract-collection-debts', 'org', 'flag'])).toBe(true));
  expect(h.rpc.mock.calls.map(([name]) => name)).toEqual([flags]);
  view.rerender(show(true));
  await screen.findByText('invoice');
  expect(h.rpc.mock.calls.map(([name]) => name)).toEqual([flags, debts]);
  expect(client.getQueryCache().getAll().map(query => query.meta))
    .toEqual(Array(2).fill({ errorDisplay: 'inline', label: 'công nợ của hợp đồng' }));
});

it('đã bật nhưng tải nợ bị treo, Thử lại không gửi lệnh thu', async () => {
  h.rpc.mockResolvedValueOnce(activeFlag).mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce(activeDebts);
  open();
  await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByLabelText('Tiền khách đưa *')).toBeTruthy();
  expect(h.rpc.mock.calls.map(([name]) => name)).toEqual([flags, debts, debts]);
});

it.each([false, true])('công tắc %s, đóng rồi mở lại vẫn chặn thu nếu lần trước mất kết quả', async enabled => {
  let sent = false;
  h.rpc.mockImplementation(async (name: string) => {
    if (name === flags) return enabled ? activeFlag : { data: [] };
    if (name === debts) return sent ? offline() : activeDebts;
    if (name === 'contract_receipt_status_v1') return { data: { duplicate: false } };
    if (name === collect) { sent = true; return offline(); }
    throw new Error(name);
  });
  const client = open();
  await screen.findByLabelText('Tiền khách đưa *');
  fireEvent.click(submit());
  const warning = /Chưa xác nhận được kết quả thu tiền/;
  expect(await screen.findByText(warning)).toBeTruthy();
  await waitFor(() => expect(client.isFetching()).toBe(0));
  if (enabled) expect(h.rpc.mock.calls.filter(([name]) => name === debts)).toHaveLength(2);
  expect(submit().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Thu lại' }));
  expect(await screen.findByText(warning)).toBeTruthy();
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(submit().disabled).toBe(true);
  fireEvent.click(submit());
  expect(h.rpc.mock.calls.filter(([name]) => name === collect)).toHaveLength(1);
});

// Codex soát lượt 3 (29/12/2026): yêu cầu dựng sẵn còn mang lời đồng ý cũ, trong khi máy chủ dùng nó để bỏ qua phép dò trùng.
it('BẬT, đã chọn «Vẫn thu tiếp» mà mất mạng trước khi gửi: lần sau hỏi lại máy chủ, không gửi kèm lời đồng ý cũ', async () => {
  let duplicate = true;
  h.rpc.mockImplementation(async (name: string) => {
    if (name === flags) return activeFlag;
    if (name === debts) return activeDebts;
    if (name === 'contract_receipt_status_v1') return { data: { duplicate } };
    if (name === collect) return offline();
    throw new Error(name);
  });
  h.single.mockImplementationOnce(async () => offline());
  open();
  await screen.findByLabelText('Tiền khách đưa *');
  fireEvent.click(submit());
  fireEvent.click(await screen.findByRole('button', { name: 'Vẫn thu tiếp' }));
  expect(await screen.findByText(/^Chưa gửi lệnh thu tiền: mất kết nối/)).toBeTruthy();
  const sent = () => h.rpc.mock.calls.filter(([name]) => name === collect);
  expect(sent()).toHaveLength(0);
  duplicate = false;
  await waitFor(() => expect(submit().disabled).toBe(false));
  fireEvent.click(submit());
  await waitFor(() => expect(sent()).toHaveLength(1));
  expect(JSON.stringify(sent()[0][1])).toContain('contract_plan');
  expect(JSON.stringify(sent()[0][1])).not.toContain('duplicate_confirmed');
});

// Codex soát lượt 4 (29/12/2026): đồng ý đúng lúc công nợ đang đọc lỗi thì chưa gửi gì, nên lời đồng ý không được để dành.
it('BẬT, bấm «Vẫn thu tiếp» khi công nợ vừa đọc lại lỗi: chưa gửi gì, đọc được rồi bấm lại thì dò và hỏi lại', async () => {
  let fail = false;
  h.rpc.mockImplementation(async (name: string) => {
    if (name === flags) return activeFlag;
    if (name === debts) return fail ? offline() : activeDebts;
    if (name === 'contract_receipt_status_v1') return { data: { duplicate: true } };
    if (name === collect) return offline();
    throw new Error(name);
  });
  const client = open();
  await screen.findByLabelText('Tiền khách đưa *');
  fireEvent.click(submit());
  const agree = await screen.findByRole('button', { name: 'Vẫn thu tiếp' });
  fail = true;
  await act(() => client.invalidateQueries({ queryKey: ['contract-collection-debts'] }));
  await screen.findByText(/^Chưa đọc đủ công nợ/);
  fireEvent.click(agree);
  fail = false;
  fireEvent.click(await screen.findByRole('button', { name: 'Thử lại' }));
  await waitFor(() => expect(submit().disabled).toBe(false));
  const called = (rpc: string) => h.rpc.mock.calls.filter(([name]) => name === rpc);
  expect(called('contract_receipt_status_v1')).toHaveLength(1);
  fireEvent.click(submit());
  fireEvent.click(await screen.findByRole('button', { name: 'Vẫn thu tiếp' }));
  await waitFor(() => expect(called(collect)).toHaveLength(1));
  expect(called('contract_receipt_status_v1')).toHaveLength(2);
  expect(JSON.stringify(called(collect)[0][1])).toContain('duplicate_confirmed');
});

it('BẬT, đọc lại nợ lỗi giữ số đã gõ và khoá ghi tới khi thử lại thành công', async () => {
  let fail = false;
  h.rpc.mockImplementation(async (name: string) => {
    if (name === flags) return activeFlag;
    if (name === debts) return fail ? offline() : activeDebts;
    throw new Error(name);
  });
  const client = open();
  const input = await screen.findByLabelText<HTMLInputElement>('Tiền khách đưa *');
  fireEvent.change(input, { target: { value: '700000' } });
  fail = true;
  await act(() => client.invalidateQueries({ queryKey: ['contract-collection-debts'] }));
  const retry = await screen.findByRole('button', { name: 'Thử lại' });
  expect(submit().disabled).toBe(true);
  expect(screen.getByLabelText('Tiền khách đưa *')).toBe(input);
  expect(input.value).toBe('700.000');
  fail = false;
  fireEvent.click(retry);
  await waitFor(() => expect(submit().disabled).toBe(false));
  expect(input.value).toBe('700.000');
  expect(h.rpc.mock.calls.some(([name]) => name === collect)).toBe(false);
});

it('chỉ chặn lần đọc công nợ đầu tiên bị lỗi, cho thử lại tại chỗ', async () => {
  h.rpc.mockImplementationOnce(offline).mockResolvedValue({ data: [] });
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByLabelText('Tiền khách đưa *')).toBeTruthy();
  expect(h.rpc.mock.calls.map(([name]) => name)).toEqual([flags, flags]);
});

it('TẮT, gửi lệnh thu và đọc lại cờ đều mất mạng, giữ cảnh báo, số, ảnh và khoá nút', async () => {
  h.rpc.mockResolvedValueOnce({ data: [] }).mockImplementation(offline);
  const client = open();
  const input = await screen.findByLabelText<HTMLInputElement>('Tiền khách đưa *');
  fireEvent.change(input, { target: { value: '700000' } });
  const file = new File(['image'], 'thu.jpg', { type: 'image/jpeg' });
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
  fireEvent.click(submit());
  await waitFor(() => expect(h.rpc.mock.calls.map(([name]) => name)).toEqual([flags, collect, flags]));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(await screen.findByText(/Chưa xác nhận được kết quả thu tiền/)).toBeTruthy();
  expect(screen.getByText(file.name)).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('Tiền khách đưa *').value).toBe('700.000');
  expect(submit().disabled).toBe(true);
  fireEvent.click(submit());
  expect(h.rpc).toHaveBeenCalledTimes(3);
  expect(h.close).not.toHaveBeenCalled();
});

it.each(['mặc định', 'gõ tay', 'hai dòng'])('BẬT, thu tháng khác chỉ cập nhật số mặc định, trường hợp %s', async mode => {
  let prior = 1_000_000;
  h.rpc.mockImplementation(async (name: string) => {
    if (name === flags) return { data: [{ organization_id: 'org', enabled: true }] };
    if (name !== debts) throw new Error(name);
    return { data: [prior, 2_000_000].map((outstanding, index) => ({
      outstanding, paid_amount: 0, total_amount: outstanding, deposit_remaining: 0,
      contract_id: 'contract', invoice_id: index ? invoice.id : 'old', billing_month: index ? '2026-12' : '2026-11',
    })) };
  });
  const client = open();
  await screen.findByDisplayValue('3.000.000');
  if (mode === 'gõ tay') {
    fireEvent.change(screen.getByLabelText('Tiền khách đưa *'), { target: { value: '700000' } });
  } else if (mode === 'hai dòng') {
    fireEvent.click(screen.getByTitle('Thêm dòng thanh toán'));
    fireEvent.change(amount(1), { target: { value: '100000' } });
  }
  prior = 500_000;
  await act(() => client.invalidateQueries({ queryKey: ['contract-collection-debts'] }));
  await screen.findByText(/Tổng mọi tháng 2.500.000 đ/);
  if (mode === 'hai dòng') {
    expect([amount(0).value, amount(1).value]).toEqual(['3.000.000', '100.000']);
  } else {
    expect(screen.getByLabelText<HTMLInputElement>('Tiền khách đưa *').value)
      .toBe(mode === 'gõ tay' ? '700.000' : '2.500.000');
  }
});
