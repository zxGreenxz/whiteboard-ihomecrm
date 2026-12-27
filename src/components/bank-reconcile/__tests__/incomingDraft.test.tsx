// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bank } from '@/lib/bank-reconcile/service';
import { ledger } from '@/lib/bank-reconcile/ledger';
import { ReconcileContext } from '@/lib/bank-reconcile/context';
import { collectionTarget, prepareCollection } from '@/lib/bank-reconcile/transfer';
import IncomingDraft from '../IncomingDraft';

const f = vi.hoisted(() => ({ debts: vi.fn(), books: vi.fn(), invoice: vi.fn(), rights: vi.fn(), error: vi.fn(), open: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/lib/contractCollectionRpc', () => ({ readContractDebts: f.debts }));
vi.mock('@/hooks/useReceivingCashbooks', () => ({ useReceivingCashbooks: () => ({ refetch: f.books }) }));
vi.mock('@/hooks/useInvoices', () => ({ useInvoice: () => ({ refetch: f.invoice }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ refetch: f.rights }) }));
vi.mock('sonner', () => ({ toast: { error: f.error } }));

const scope = { org: 'o', actor: 'u', permissions: 1, afterSave: vi.fn() };
const hint = { roomId: 'r', roomName: 'Phòng mẫu', buildingId: 'b', contractId: 'c', invoiceId: 'i',
  count: 1, customerName: 'Mẫu', reason: 'crm:confirmed_payer', canOpen: true };
const inv = { id: 'i', organization_id: 'o', building_id: 'b', contract_id: 'c', room_id: 'r',
  remaining_amount: 50, paid_amount: 10, total_amount: 60, status: 'PARTIAL_PAID', billing_month: '2026-12' };
const day = '2026-12-24';
const match = { state: 'no_voucher' as const, candidates: [], reasons: [], missing: [], conflicts: [], coverage: null, link: null };
beforeEach(() => {
  f.debts.mockResolvedValue(undefined);
  f.rights.mockResolvedValue({ data: { thu_tien: { collect: true }, bank_reconcile: { view: true } } });
  f.invoice.mockResolvedValue({ data: inv });
  f.books.mockResolvedValue({ data: { TK: [{ id: 'a' }], TT: [] } });
  vi.spyOn(ledger, 'incoming').mockResolvedValue({ rows: [{ match, roomHints: [hint], txId: 't', at: day + 'T08:00:00Z',
    payerName: null, amount: '50' }], next: null, byState: {}, total: 1, coverage: { covered: true } });
  vi.spyOn(bank, 'preview').mockResolvedValue({ version: '', match: { ...match, state: 'suggested',
    candidates: [{ amount: '50', at: day + 'T08:00:00Z', txId: 't' }] } });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

function mount() {
  const nonce = prepareCollection(scope, 'a', 't', day, hint);
  const target = collectionTarget(nonce)!;
  expect(collectionTarget('khác')).toBeUndefined();
  expect(target).not.toHaveProperty('amount');
  expect(target).not.toHaveProperty('customerName');
  render(<ReconcileContext.Provider value={scope}><IncomingDraft target={target} open={f.open} /></ReconcileContext.Provider>);
  return nonce;
}
it('kiểm quyền, hóa đơn và sổ mới, chỉ điền một lần', async () => {
  const nonce = mount();
  await waitFor(() => expect(f.open).toHaveBeenCalledOnce());
  expect(collectionTarget(nonce)).toBeUndefined();
  expect(f.rights).toHaveBeenCalledOnce();
  expect(f.invoice).toHaveBeenCalledOnce();
  expect(f.books).toHaveBeenCalledOnce();
  expect(bank.preview).toHaveBeenCalledWith('o', expect.objectContaining({ expectedPaid: '10', accountId: 'a', day }), expect.anything());
  expect(f.open).toHaveBeenCalledWith('2026-12', 'b', expect.objectContaining({ amount: 50, accountId: 'a', method: 'TK', day }));
});
it.each(['quyền', 'nợ', 'sổ', 'tiền vào'])('không điền khi %s thay đổi', async reason => {
  if (reason === 'quyền') f.rights.mockResolvedValue({ data: {} });
  if (reason === 'nợ') f.invoice.mockResolvedValue({ data: { ...inv, paid_amount: 60, remaining_amount: 0 } });
  if (reason === 'sổ') f.books.mockResolvedValue({ data: { TK: [{ id: 'x' }], TT: [] } });
  if (reason === 'tiền vào') vi.mocked(ledger.incoming).mockRejectedValue(new Error());
  const nonce = mount();
  await waitFor(() => expect(f.error).toHaveBeenCalledOnce());
  expect(collectionTarget(nonce)).toBeUndefined();
  expect(f.open).not.toHaveBeenCalled();
  expect(bank.preview).not.toHaveBeenCalled();
});

it('sổ nhận cả TK và TT phải chọn hình thức rồi đọc lại trước khi điền', async () => {
  f.books.mockResolvedValue({ data: { TK: [{ id: 'a' }], TT: [{ id: 'a' }] } });
  mount();
  const button = await screen.findByText('Thanh toán');
  expect(f.open).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(f.open).toHaveBeenCalledWith('2026-12', 'b', expect.objectContaining({ method: 'TT' })));
  expect(f.rights).toHaveBeenCalledTimes(2);
  expect(f.invoice).toHaveBeenCalledTimes(2);
});

it('hộp chọn báo lỗi khi hết năm phút', async () => {
  vi.useFakeTimers();
  try {
    f.books.mockResolvedValue({ data: { TK: [{ id: 'a' }], TT: [{ id: 'a' }] } });
    const nonce = mount();
    await act(() => vi.advanceTimersByTimeAsync(299999));
    expect(screen.getByText('Thanh toán')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(collectionTarget(nonce)).toBeUndefined();
    expect(f.error).toHaveBeenCalledOnce();
    expect(screen.queryByText('Thanh toán')).toBeNull();
    expect(f.open).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('báo có 50 với hai tờ 20 và 30 không được tự tạo gợi ý thu cho tờ 30', async () => {
  // bank_rec_hints_v1 không trả tờ nào nếu số tiền khác từng tờ. Kiểm lại cả khi tab cũ còn gợi ý.
  vi.mocked(ledger.incoming).mockResolvedValueOnce({ rows: [{ match, roomHints: [], txId: 't',
    at: day + 'T08:00:00Z', payerName: null, amount: '50' }], next: null, byState: {}, total: 1, coverage: { covered: true } });
  f.invoice.mockResolvedValue({ data: { ...inv, total_amount: 40, remaining_amount: 30 } });
  f.debts.mockResolvedValue([{ invoice_id: 'trước', outstanding: 20 }, { invoice_id: 'i', outstanding: 30 }]);
  const nonce = mount();
  await waitFor(() => expect(f.error).toHaveBeenCalledOnce());
  expect(collectionTarget(nonce)).toBeUndefined();
  expect(bank.preview).not.toHaveBeenCalled();
  expect(f.open).not.toHaveBeenCalled();
});

it('không điền khi tiền chuyển chỉ khớp số in cũ đã chuyển sang tờ mới', async () => {
  f.debts.mockResolvedValue([{ invoice_id: 'mới', outstanding: 70 }]);
  mount();
  await waitFor(() => expect(f.error).toHaveBeenCalledOnce());
  expect(f.open).not.toHaveBeenCalled();
  expect(bank.preview).not.toHaveBeenCalled();
});
