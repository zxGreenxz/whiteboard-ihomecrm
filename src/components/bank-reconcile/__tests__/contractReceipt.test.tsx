// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { savedCollection, type SavedCollection } from '@/lib/bank-reconcile/collection';
import { flagKey, useReconcile } from '@/lib/bank-reconcile/context';
import { bank } from '@/lib/bank-reconcile/service';
import { collectionSuccessMessage } from '@/lib/collectionFeedback';
import { ReconcileProvider } from '../ReconcileProvider';
import Receipt from '../Receipt';

const db = vi.hoisted(() => ({ read: vi.fn(), ids: vi.fn(), eq: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => {
  if (table !== 'income_expenses') throw new Error(table);
  const q = {
    select: () => q, eq: (...args: unknown[]) => { db.eq(...args); return q; }, is: () => q,
    in: (...args: unknown[]) => { db.ids(...args); return q; }, abortSignal: db.read,
  };
  return q;
} } }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'o' }) }));
const scope = { org: 'o', actor: 'u', permissions: 0 };
const old = { invoice_id: 'old', collection_id: 'c1', billing_month: '2026-11', gross_amount: 20, change_amount: 0 };
const next = { invoice_id: 'new', collection_id: 'c2', billing_month: '2026-12', gross_amount: 30, change_amount: 0 };
const group = {
  invoice_id: 'new', invoice: { invoice_number: 'HD-12' }, collection_id: 'c1', receipt_id: 'group',
  parts: [old, next], tenders: [{ voucher_id: 'v1' }, { voucher_id: 'v2' }], gross_amount: 50, applied_amount: 50,
};
const vouchers = [
  { id: 'v2', invoice_id: 'new', payment_collection_id: 'c2', code: 'PT-B',
    invoice: { invoice_number: 'HD-12', billing_month: '2026-12' }, total_amount: 30 },
  { id: 'v1', invoice_id: 'old', payment_collection_id: 'c1', code: 'PT-A',
    invoice: { invoice_number: 'HD-11', billing_month: '2026-11' }, total_amount: 20 },
];
const save = (result: Record<string, unknown>) => savedCollection(result, 'new', 'HD-12', true);
function mount(rows: SavedCollection[]) {
  render(<QueryClientProvider client={new QueryClient()}>
    <Receipt rows={rows} scope={scope} close={vi.fn()} />
  </QueryClientProvider>);
}
beforeEach(() => {
  vi.spyOn(bank, 'flags').mockResolvedValue({ enabled: true });
  vi.spyOn(bank, 'detail').mockResolvedValue({ lines: [] });
  vi.spyOn(bank, 'confirm');
  db.read.mockResolvedValue({ data: vouchers, error: null });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it('một phần mở đúng tờ cũ và mã thu của phần đó dù bấm ở tờ mới', async () => {
  const one = { ...group, applied_amount: 20, gross_amount: 20, parts: [old], tenders: [{ voucher_id: 'v1' }] };
  vi.mocked(bank.detail).mockResolvedValue({ lines: [{
    voucherId: 'v1', canConfirm: true, canUnlink: false, canForget: false, proofIds: [],
    match: { state: 'suggested', reasons: [], missing: [], conflicts: [], coverage: null, link: null,
      candidates: [{ amount: '20', at: '2026-12-20T03:00:00Z', txId: 't1', selectable: true, version: 'a'.repeat(64) }] },
  }] });
  mount(save(one));
  await screen.findByText('Ghép với khoản này');
  expect(bank.detail).toHaveBeenCalledExactlyOnceWith('o', { invoiceId: 'old', collectionId: 'c1' }, expect.anything());
  expect(screen.getByText(/Hoá đơn tháng 11\/2026/)).toBeTruthy();
  expect(collectionSuccessMessage(one)).not.toContain('HD-12');
  expect(db.read).not.toHaveBeenCalled();
  expect(bank.confirm).not.toHaveBeenCalled();
});

it('hai lần trả riêng 20 và 30 dò riêng đúng hai cặp, không gửi cặp của tờ đã bấm', async () => {
  mount([...save({ ...group, parts: [old], tenders: [{ voucher_id: 'v1' }], gross_amount: 20, applied_amount: 20 }),
    ...save({ ...group, receipt_id: 'next', collection_id: 'c2', parts: [next], tenders: [{ voucher_id: 'v2' }],
      gross_amount: 30, applied_amount: 30 })]);
  await waitFor(() => expect(bank.detail).toHaveBeenCalledTimes(2));
  expect(vi.mocked(bank.detail).mock.calls.map(call => call[1])).toEqual([
    { invoiceId: 'old', collectionId: 'c1' }, { invoiceId: 'new', collectionId: 'c2' },
  ]);
});

function Submit() {
  const ctx = useReconcile();
  return <button onClick={() => ctx?.afterSave('o', save(group))}>Xong</button>;
}
it.each([true, false])('một lần chuyển 50 chia 20 + 30 chỉ liệt kê phiếu theo đúng tờ, cờ ngân hàng %s', async enabled => {
  const client = new QueryClient();
  client.setQueryData(['auth', 'user'], { id: 'u' });
  client.setQueryData(['my-permissions', 'o'], { collect: true });
  client.setQueryData(flagKey(scope), { enabled });
  render(<QueryClientProvider client={client}><ReconcileProvider><Submit /></ReconcileProvider></QueryClientProvider>);
  fireEvent.click(screen.getByText('Xong'));
  await screen.findByText('PT-A');
  expect(screen.getByText('Đã ghi 2 phiếu cho một lần chuyển')).toBeTruthy();
  expect(screen.getByText(/Thu chi → Đối soát → Đối soát phiếu đã thu/)).toBeTruthy();
  const [first, second] = screen.getAllByRole('listitem');
  expect(first.textContent).toMatch(/PT-A.*HD-11.*11\/2026.*20 đ/);
  expect(second.textContent).toMatch(/PT-B.*HD-12.*12\/2026.*30 đ/);
  expect(db.ids).toHaveBeenCalledWith('id', ['v1', 'v2']);
  expect(db.eq).toHaveBeenCalledWith('organization_id', 'o');
  expect(collectionSuccessMessage(group)).not.toContain('HD-12');
  expect(bank.detail).not.toHaveBeenCalled();
  expect(bank.confirm).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: /Ghép|Thu lại/ })).toBeNull();
  fireEvent.click(screen.getByText('Đóng'));
  expect(screen.queryByText('PT-A')).toBeNull();
});

const restored = {
  recovered: true, invoice_id: 'new', collection_id: 'c1', applied_amount: 50, receipt_id: 'group',
  parts: [
    { invoice_id: 'old', collection_id: 'c1', amount: 20, voucher_ids: ['v1'] },
    { invoice_id: 'new', collection_id: 'c2', amount: 30, voucher_ids: ['v2'] },
  ],
};
it('phục hồi lần thu hai tờ với mã từ từng phần, không nhầm thứ tự phiếu', async () => {
  mount(save(restored));
  await screen.findByText('PT-B');
  expect(screen.getByText(/Đã xác nhận lần thu trước/)).toBeTruthy();
  expect(screen.getByText('Đã ghi 2 phiếu cho một lần chuyển')).toBeTruthy();
  expect(screen.getByText('PT-A').closest('li')?.textContent).toMatch(/HD-11.*20 đ/);
  expect(screen.getByText('PT-B').closest('li')?.textContent).toMatch(/HD-12.*30 đ/);
  expect(bank.detail).not.toHaveBeenCalled();
  expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Đóng']);
});
it('phục hồi lần thu một tờ dùng chính tờ đã thu tiền', async () => {
  mount(save({ ...restored, applied_amount: 20, parts: [restored.parts[0]] }));
  await waitFor(() => expect(bank.detail).toHaveBeenCalledExactlyOnceWith('o',
    { invoiceId: 'old', collectionId: 'c1' }, expect.anything()));
});
it('phục hồi từ máy chủ cũ báo tổng đã thu và đường kiểm, không mở nhanh', () => {
  mount(save({ recovered: true, invoice_id: 'new', collection_id: 'c1', applied_amount: 50 }));
  expect(screen.getByText('Đã ghi nhận 50 đ')).toBeTruthy();
  expect(screen.getByText(/Thu chi → Đối soát → Đối soát phiếu đã thu/)).toBeTruthy();
  expect(bank.detail).not.toHaveBeenCalled();
});
it('bị giới hạn quyền đọc hay trả nhầm tờ vẫn báo đã thu, không gắn mã phiếu sai', async () => {
  db.read.mockResolvedValueOnce({ data: [{ ...vouchers[0], invoice_id: 'old' }], error: null });
  mount(save(group));
  await screen.findByText(/Chưa đọc đủ mã phiếu/);
  expect(screen.getByText('Đã ghi 2 phiếu cho một lần chuyển')).toBeTruthy();
  expect(screen.queryByText('PT-B')).toBeNull();
  expect(screen.getByText('20 đ')).toBeTruthy();
  expect(screen.getByText('30 đ')).toBeTruthy();
  expect(bank.detail).not.toHaveBeenCalled();
});

it.each([
  { recovered: true }, { receipt_id: 'group' }, { parts: [] }, { parts: [old, {}] },
  { applied_amount: 50, parts: [old] },
])('không có đủ thông tin phần thu thì không đoán cặp đối soát %j', async extra => {
  mount(save({ invoice_id: 'new', collection_id: 'c1', ...extra }));
  await screen.findByText(/Không thu lại/);
  expect(screen.getByText(/Thu chi → Đối soát → Đối soát phiếu đã thu/)).toBeTruthy();
  expect(bank.detail).not.toHaveBeenCalled();
  expect(db.read).not.toHaveBeenCalled();
  expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['Đóng']);
});

it('không đổi luồng cũ khi không có nhóm, bỏ qua tiền mặt và biên nhận sai tờ', () => {
  const single = { invoice_id: 'new', collection_id: 'c2' };
  expect(save(single)).toEqual([{ invoiceId: 'new', collectionId: 'c2', recovered: false, label: 'HD-12' }]);
  expect(savedCollection(group, 'new', 'HD-12', false)).toEqual([]);
  expect(savedCollection(group, 'other', 'HD-12', true)).toEqual([]);
});
