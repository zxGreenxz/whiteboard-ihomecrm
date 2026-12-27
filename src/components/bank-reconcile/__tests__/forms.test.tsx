// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { CollectPayForm } from '@/components/thu-tien/CollectPayForm';
import RecordPaymentDialog from '@/components/invoices/RecordPaymentDialog';
import BulkRecordPaymentDialog from '@/components/invoices/BulkRecordPaymentDialog';
import { ReconcileContext } from '@/lib/bank-reconcile/context';
import * as collection from '@/lib/bank-reconcile/collection';
import { bank, BankError, type Match } from '@/lib/bank-reconcile/service';
import { useBankFlags, useDenied } from '@/lib/bank-reconcile/queries';
import { messages } from '@/lib/bank-reconcile/messages';
import Receipt from '../Receipt';
import { TransferStatus } from '../TransferStatus';

const f = vi.hoisted(() => ({
  record: vi.fn(), bulk: vi.fn(), recent: vi.fn(), afterSave: vi.fn(), notify: vi.fn(),
  books: { collectorUserId: 'staff', personalCashBook: { id: 'cash', name: 'Tiền mặt' },
    TK: [{ id: 'bank', name: 'Chuyển khoản', isDefault: true }], TT: [{ id: 'card', name: 'Thẻ' }] },
  invoice: { id: 'i1', organization_id: 'org', building_id: 'b1', invoice_number: 'MẪU', status: 'APPROVED',
    total_amount: 450000, remaining_amount: 450000, paid_amount: 0, invoice_items: [], payments: [], contract_id: 'c1' },
}));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: {} }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: f.notify }) }));
vi.mock('@/hooks/useAccounts', () => ({ useAccounts: () => ({ data: [] }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'staff' } }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: [{ id: 'b1', name: 'Nhà mẫu', organization_id: 'org' }] }) }));
vi.mock('@/hooks/useInvoicePayments', () => ({ useRecordPaymentRPC: () => ({ mutateAsync: f.record }) }));
vi.mock('@/hooks/useBulkRecordPayment', () => ({ useBulkRecordPayment: () => ({ mutateAsync: f.bulk }) }));
vi.mock('@/hooks/useReceivingCashbooks', async original => ({
  ...await original<typeof import('@/hooks/useReceivingCashbooks')>(), useReceivingCashbooks: () => ({ data: f.books }),
}));
vi.mock('@/hooks/useCollectionTenders', () => ({ fetchRecentInvoiceCollections: f.recent }));
vi.mock('@/hooks/useClipboardImagePaste', () => ({ useClipboardImagePaste: () => ({}) }));
vi.mock('@/hooks/useInvoices', () => ({ useInvoice: () => ({ data: undefined }) }));
vi.mock('@/components/invoices/EditInvoiceDialog', () => ({ default: () => null }));
vi.mock('@/components/invoices/PaymentsSummaryDialog', () => ({ default: () => null }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: async () => ({ data: [], error: null }), from: () => {
  const data = ['i1', 'i2'].map(id => ({ ...f.invoice, id, room: { name: 'Mẫu ' + id } }));
  const b = { select: () => b, eq: () => b, in: () => b, gt: () => b, is: async () => ({ data, error: null }) };
  return b;
} } }));
vi.mock('@/components/ui/select', async original => {
  const actual = await original<typeof import('@/components/ui/select')>();
  return { ...actual, SelectContent: (props: React.ComponentProps<typeof actual.SelectContent>) =>
    <actual.SelectContent {...props} position="item-aligned" /> };
});

const scope = { org: 'org', actor: 'staff', permissions: 1, afterSave: f.afterSave };
const saved = { invoiceId: 'i1', collectionId: 'batch', recovered: false, label: 'Phòng mẫu' };
const version = '0'.repeat(64);
const result = (amount = '450000') => ({ version, match: {
  state: 'suggested', candidates: [{ amount, at: '2026-12-20T02:32:00Z' }],
  reasons: [], missing: [], conflicts: [], coverage: null, link: null,
} satisfies Match });
function mount(form: ReactElement) {
  const client = new QueryClient();
  const tree = (permissions: number) => <QueryClientProvider client={client}>
    <ReconcileContext.Provider value={{ ...scope, permissions }}>{form}</ReconcileContext.Provider>
  </QueryClientProvider>;
  const view = render(tree(1));
  return () => view.rerender(tree(2));
}

const onChange = vi.fn();
function collect() {
  return mount(<CollectPayForm remaining={450000} canCredit onChange={onChange}
    books={{ TM: [f.books.personalCashBook], TK: f.books.TK, TT: f.books.TT }}
    probe={{ org: 'org', invoiceId: 'i1', paid: 0 }} />);
}
function change(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
}
function pick(name: string) {
  fireEvent.keyDown(screen.getAllByRole('combobox')[0], { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByRole('option', { name }), { key: 'Enter' });
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(bank, 'flags').mockResolvedValue({ enabled: true });
  vi.spyOn(bank, 'preview').mockResolvedValue(result());
  f.recent.mockResolvedValue([]);
  f.record.mockResolvedValue({ invoice_id: 'i1', collection_id: 'batch' });
  f.bulk.mockResolvedValue({ ok: ['i1','i2'], failures: [], transfers: [saved] });
  vi.stubGlobal('PointerEvent', MouseEvent);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.releasePointerCapture = vi.fn();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('tiền mặt không đọc cờ, TM + TK chỉ dò phần chuyển khoản, cờ tắt dùng chung', async () => {
  vi.mocked(bank.flags).mockResolvedValue({ enabled: false });
  collect();
  change('Số tiền dòng 1', '150000');
  expect(bank.flags).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Thêm phương thức'));
  await waitFor(() => expect(bank.flags).toHaveBeenCalledOnce());
  change('Số tiền dòng 2', '200000');
  await new Promise(resolve => setTimeout(resolve, 410));
  expect(bank.flags).toHaveBeenCalledOnce();
  expect(bank.preview).not.toHaveBeenCalled();
  expect(screen.queryByText(messages.searching)).toBeNull();
  expect(onChange.mock.lastCall?.[0].canSubmit).toBe(true);
});

it('loại kết quả cũ khi đổi tiền và mất quyền, không lộ tên', async () => {
  const revoke = collect();
  change('Số tiền dòng 1', '150000');
  fireEvent.click(screen.getByText('Thêm phương thức'));
  expect(await screen.findByText(/Đã thấy tiền vào/)).toBeTruthy();
  expect(bank.preview).toHaveBeenCalledWith('org', expect.objectContaining({ method: 'TK', amount: '300000' }), expect.anything());
  vi.mocked(bank.preview).mockResolvedValue(result('250000'));
  change('Số tiền dòng 2', '250000');
  expect(screen.queryByText(/Đã thấy tiền vào/), 'old preview').toBeNull();
  expect(await screen.findByText(/250.000 đ lúc 09:32/)).toBeTruthy();
  vi.mocked(bank.preview).mockRejectedValue(new BankError('42501'));
  revoke();
  expect(screen.queryByText(/250.000 đ lúc/)).toBeNull();
  expect(await screen.findByText(/Không đủ quyền/)).toBeTruthy();
  expect(onChange.mock.lastCall?.[0].canSubmit).toBe(true);
});

it('bỏ phản hồi đến trễ của số tiền cũ', async () => {
  let finish!: (data: ReturnType<typeof result>) => void;
  vi.mocked(bank.preview).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue(result('340000'));
  collect();
  change('Hình thức dòng 1', 'TT');
  await waitFor(() => expect(bank.preview).toHaveBeenCalledOnce());
  change('Số tiền dòng 1', '340000');
  expect(vi.mocked(bank.preview).mock.calls[0][2].aborted).toBe(true);
  expect(await screen.findByText(/340.000 đ lúc/)).toBeTruthy();
  finish(result());
  await waitFor(() => expect(screen.getByText(/340.000 đ lúc/)).toBeTruthy());
});

function unavailable(kind: string) {
  if (kind === 'tắt') vi.mocked(bank.flags).mockResolvedValue({ enabled: false });
  else if (kind === 'treo') vi.mocked(bank.preview).mockImplementation((_org, _input, signal) =>
    new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('abort')), { once: true })));
  else vi.mocked(bank.preview).mockRejectedValue(new TypeError('network'));
}

it.each(['tắt', 'treo', 'lỗi'])('CollectPayForm giữ nguyên số chuyển và cho lưu khi dò %s', async kind => {
  unavailable(kind);
  collect();
  change('Hình thức dòng 1', 'TK');
  await waitFor(() => expect(kind === 'tắt' ? bank.flags : bank.preview).toHaveBeenCalledOnce());
  if (kind === 'lỗi') await screen.findByText(/Chưa kiểm tra được/);
  expect(onChange.mock.lastCall?.[0]).toMatchObject({ canSubmit: true, payload: {
    lines: [expect.objectContaining({ method: 'TK', amount: 450000, accountId: 'bank' })],
  } });
  if (kind === 'tắt') expect(bank.preview).not.toHaveBeenCalled();
});

it.each(['tắt', 'treo', 'lỗi'])('BulkRecordPaymentDialog ghi đúng một lần khi dò %s', async kind => {
  unavailable(kind);
  mount(<BulkRecordPaymentDialog open onOpenChange={vi.fn()} />);
  pick('Nhà mẫu');
  fireEvent.click(screen.getByText('Tải dữ liệu'));
  const row = (await screen.findByText('Mẫu i1')).closest('tr')!;
  // Chỉ thu phòng i1. Form yêu cầu nhập tiền cho từng phòng đã chọn.
  fireEvent.click(within(screen.getByText('Mẫu i2').closest('tr')!.cells[0]).getByRole('checkbox'));
  fireEvent.change(within(row).getAllByRole('textbox')[2], { target: { value: '450000' } });
  await waitFor(() => expect(kind === 'tắt' ? bank.flags : bank.preview).toHaveBeenCalledOnce());
  if (kind === 'lỗi') await screen.findByText(/Chưa kiểm tra được/);
  fireEvent.click(screen.getByRole('button', { name: /Ghi nhận 1 thanh toán/ }));
  await waitFor(() => expect(f.bulk).toHaveBeenCalledOnce());
  if (kind === 'tắt') expect(bank.preview).not.toHaveBeenCalled();
});

it.each(['tắt', 'treo', 'lỗi'])('RecordPaymentDialog vẫn ghi một lần khi RPC %s', async kind => {
  unavailable(kind);
  mount(<RecordPaymentDialog open onOpenChange={vi.fn()} invoice={f.invoice as never} />);
  expect(bank.flags).not.toHaveBeenCalled();
  pick('TK');
  await waitFor(() => expect(kind === 'tắt' ? bank.flags : bank.preview).toHaveBeenCalledOnce());
  if (kind === 'tắt') expect(bank.preview).not.toHaveBeenCalled();
  if (kind === 'lỗi') expect(await screen.findByText(/Chưa kiểm tra được/)).toBeTruthy();
  const button = screen.getByRole('button', { name: 'Ghi nhận thanh toán' }) as HTMLButtonElement;
  expect(button.disabled, 'save blocked').toBe(false);
  fireEvent.click(button);
  await waitFor(() => expect(f.record).toHaveBeenCalledOnce());
  expect(f.afterSave).toHaveBeenCalledWith('org', [expect.objectContaining({ collectionId: 'batch' })]);
  expect(f.notify).not.toHaveBeenCalled();
});

it('hai phòng cùng sổ và tiền không cùng nhận gợi ý kể cả người chỉ có quyền thu', async () => {
  mount(<BulkRecordPaymentDialog open onOpenChange={vi.fn()} />);
  pick('Nhà mẫu');
  fireEvent.click(screen.getByText('Tải dữ liệu'));
  for (const name of ['Mẫu i1', 'Mẫu i2']) {
    const row = (await screen.findByText(name)).closest('tr')!;
    fireEvent.change(within(row).getAllByRole('textbox')[2], { target: { value: '450000' } });
  }
  await waitFor(() => expect(screen.getAllByText(messages.review, { exact: false })).toHaveLength(2));
  expect(screen.queryByText(/Đã thấy tiền vào/)).toBeNull();
  expect(bank.flags).toHaveBeenCalledOnce();
  expect(bank.preview).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: /Ghi nhận 2 thanh toán/ }));
  await waitFor(() => expect(f.bulk).toHaveBeenCalledOnce());
  expect(f.afterSave).toHaveBeenCalledWith('org', [saved]);
});

it('đọc đúng đợt khôi phục, chỉ thử lại ghép với cùng mã, không thu lại', async () => {
  const candidate = { ...result().match.candidates[0], txId: 't', selectable: true, version };
  vi.spyOn(bank, 'detail').mockResolvedValue({ lines: [{ canConfirm: true, canForget: null, canUnlink: false,
    voucherId: 'v', proofIds: [], match: { ...result().match, candidates: [candidate] } }] });
  const confirm = vi.spyOn(bank, 'confirm').mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ linkId: 'l', rev: 1, state: 'linked', replayed: true });
  mount(<Receipt scope={scope} rows={[{ ...saved, recovered: true }]} close={vi.fn()} />);
  const button = await screen.findByText('Ghép với khoản này');
  expect(bank.detail).toHaveBeenCalledWith('org', { invoiceId: 'i1', collectionId: 'batch' }, expect.anything());
  expect(confirm).not.toHaveBeenCalled();
  act(() => { button.click(); button.click(); });
  expect(confirm).toHaveBeenCalledOnce();
  expect(await screen.findByText(/Đã lưu phiếu, chưa ghép/)).toBeTruthy();
  fireEvent.click(screen.getByText('Thử ghép lại'));
  expect(await screen.findByText('Đã ghép')).toBeTruthy();
  expect(confirm.mock.calls[1]).toEqual(confirm.mock.calls[0]);
  expect(f.record).not.toHaveBeenCalled();
  expect(f.bulk).not.toHaveBeenCalled();
});

it('chọn một giao dịch ở phiếu này thì phiếu kia không mời ghép dù mất phản hồi', async () => {
  const candidate = { ...result().match.candidates[0], txId: 't', selectable: true, version };
  const lines = ['v1', 'v2'].map(voucherId => ({ voucherId, canConfirm: true, canForget: null, canUnlink: false,
    proofIds: [], match: { ...result().match, candidates: [candidate] } }));
  vi.spyOn(bank, 'detail').mockResolvedValue({ lines });
  const confirm = vi.spyOn(bank, 'confirm').mockRejectedValue(new Error('offline'));
  mount(<Receipt scope={scope} rows={[saved]} close={vi.fn()} />);
  const buttons = await screen.findAllByText('Ghép với khoản này');
  expect(buttons).toHaveLength(2);
  fireEvent.click(buttons[0]);
  expect(await screen.findByText('Thử ghép lại')).toBeTruthy();
  expect(screen.queryByText('Ghép với khoản này')).toBeNull();
  expect(screen.getByText(messages.claimed)).toBeTruthy();
  expect(confirm).toHaveBeenCalledOnce();
});

it('chỉ dò lại not_seen khi tab hiện, sau 20 giây, dừng trong 5 phút', async () => {
  vi.useFakeTimers();
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.mocked(bank.preview).mockResolvedValue({ version, match: { ...result().match, state: 'not_seen', candidates: [] } });
  collect();
  change('Hình thức dòng 1', 'TK');
  await tick(1);
  await tick(350);
  expect(bank.preview).toHaveBeenCalledOnce();
  await tick(19999);
  expect(bank.preview).toHaveBeenCalledOnce();
  hidden.mockReturnValue(true);
  await tick(20001);
  expect(bank.preview).toHaveBeenCalledOnce();
  hidden.mockReturnValue(false);
  fireEvent(document, new Event('visibilitychange'));
  await tick(0);
  expect(bank.preview).toHaveBeenCalledTimes(2);
  await tick(300000);
  const calls = vi.mocked(bank.preview).mock.calls.length;
  expect(calls).toBeGreaterThan(2);
  expect(calls).toBeLessThanOrEqual(15);
  await tick(60000);
  expect(bank.preview).toHaveBeenCalledTimes(calls);
  expect(bank.flags).toHaveBeenCalledOnce();
});

it.each([10, 30])('%i phòng dùng chung cờ, mỗi phòng một preview và một detail, không tự ghép', async n => {
  const rows = Array.from({ length: n }, (_, i) => ({ ...saved, invoiceId: 'i' + i, collectionId: 'c' + i }));
  const detail = vi.spyOn(bank, 'detail').mockResolvedValue({ lines: [{ canConfirm: false, canForget: false,
    canUnlink: false, proofIds: [], match: result().match }] });
  const confirm = vi.spyOn(bank, 'confirm');
  mount(<>{rows.map(row => <TransferStatus key={row.invoiceId} org="org" invoiceId={row.invoiceId}
    paid={0} day="2026-12-25" lineKey="TK" method="TK" accountId="bank" amount={450000} competing />)}
    <Receipt scope={scope} rows={rows} close={vi.fn()} /></>);
  await waitFor(() => expect(bank.preview).toHaveBeenCalledTimes(n));
  expect(bank.flags).toHaveBeenCalledOnce();
  expect(detail).toHaveBeenCalledTimes(n);
  expect(confirm).not.toHaveBeenCalled();
  expect(screen.queryByText('Ghép với khoản này')).toBeNull();
});

it.each(['not_seen', 'unavailable', 'suggested', 'used', 'review', 'review_held'] as const)(
  'sau lưu %s chỉ hiện cảnh báo cần xử lý và không lấy focus', async state => {
    vi.spyOn(bank, 'detail').mockResolvedValue({ lines: [{ canConfirm: false, canForget: null,
      canUnlink: false, proofIds: [], match: { ...result().match, state } }] });
    mount(<><input aria-label="Phòng sau" /><Receipt scope={scope} rows={[saved]} close={vi.fn()} /></>);
    const field = screen.getByLabelText('Phòng sau');
    field.focus();
    await waitFor(() => expect(bank.detail).toHaveBeenCalledOnce());
    expect(document.activeElement).toBe(field);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(!!screen.queryByRole('complementary')).toBe(['used', 'review', 'review_held'].includes(state));
  });

it('đổi tiền sau lỗi cờ không gọi lại trong 5 phút, hết hạn thì đọc lại', async () => {
  vi.useFakeTimers();
  vi.mocked(bank.flags).mockRejectedValue(new Error('offline'));
  collect();
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  change('Hình thức dòng 1', 'TK');
  await tick(100);
  change('Số tiền dòng 1', '300000');
  await tick(299800);
  change('Số tiền dòng 1', '250000');
  await tick(1);
  expect(bank.flags).toHaveBeenCalledOnce();
  await tick(200);
  change('Số tiền dòng 1', '200000');
  await tick(1);
  expect(bank.flags).toHaveBeenCalledTimes(2);
  expect(bank.preview).not.toHaveBeenCalled();
});

it('đổi trang và useDenied vẫn đọc lại cờ lỗi ngay', async () => {
  vi.mocked(bank.flags).mockRejectedValue(new Error('offline'));
  function Flags() {
    const flags = useBankFlags(scope);
    const refresh = useDenied(scope);
    return <button onClick={() => refresh(new BankError('42501'))}>{flags.errorUpdateCount}</button>;
  }
  const client = new QueryClient();
  const tree = (key: string) => <QueryClientProvider client={client}><Flags key={key} /></QueryClientProvider>;
  const view = render(tree('one'));
  const path = location.pathname;
  try {
    fireEvent.click(await screen.findByText('1'));
    await screen.findByText('2');
    history.pushState({}, '', '/thu-tien');
    view.rerender(tree('two'));
    await screen.findByText('3');
  } finally {
    history.replaceState({}, '', path);
  }
});

it.each(['single', 'bulk', 'savedCollection', 'async'])('lỗi đối soát sau ghi vẫn đóng %s và không báo thu lỗi', async kind => {
  const fail = () => { throw new Error('fixture'); };
  const saved = vi.spyOn(collection, 'savedCollection');
  if (kind === 'savedCollection') saved.mockImplementationOnce(fail);
  else if (kind === 'async') f.afterSave.mockRejectedValueOnce(new Error('fixture'));
  else f.afterSave.mockImplementationOnce(fail);
  const close = vi.fn();
  if (kind !== 'bulk') {
    mount(<RecordPaymentDialog open onOpenChange={close} invoice={f.invoice as never} />);
    pick('TK');
    fireEvent.click(screen.getByRole('button', { name: 'Ghi nhận thanh toán' }));
  } else {
    mount(<BulkRecordPaymentDialog open onOpenChange={close} />);
    pick('Nhà mẫu');
    fireEvent.click(screen.getByText('Tải dữ liệu'));
    for (const name of ['Mẫu i1', 'Mẫu i2']) {
      const row = (await screen.findByText(name)).closest('tr')!;
      fireEvent.change(within(row).getAllByRole('textbox')[2], { target: { value: '450000' } });
    }
    fireEvent.click(screen.getByRole('button', { name: /Ghi nhận 2 thanh toán/ }));
  }
  await waitFor(() => expect(close).toHaveBeenCalledWith(false));
  if (kind === 'savedCollection') {
    expect(saved).toHaveBeenCalledOnce();
    expect(f.afterSave).not.toHaveBeenCalled();
  } else expect(f.afterSave).toHaveBeenCalledOnce();
  expect(kind === 'bulk' ? f.bulk : f.record).toHaveBeenCalledOnce();
  expect(screen.queryByText(/Chưa gửi lệnh thu tiền|Chưa xác nhận được kết quả thu/)).toBeNull();
  expect(f.notify).not.toHaveBeenCalled();
});
