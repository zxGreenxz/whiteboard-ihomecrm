// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { onlineManager, QueryClient, QueryObserver } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import type { InvoiceWithRelations } from '@/types/invoice';
import IssuedInvoiceEditor from '../IssuedInvoiceEditor';
import { InvoiceAdjustmentError } from '@/lib/invoiceAdjustmentRpc';
const mocks = vi.hoisted(() => ({ toast: vi.fn(), save: vi.fn(), refetch: vi.fn(), defaults: vi.fn(), build: vi.fn() }));
vi.mock('@/hooks/useInvoices', () => ({ useAdjustInvoice: () => ({ mutateAsync: mocks.save, isPending: false }), useInvoice: () => ({ refetch: mocks.refetch }),
  useInvoiceAdjustmentBuild: mocks.build }));
vi.mock('@/hooks/useBuildingServices', () => ({ useBuildingServices: mocks.defaults }));
vi.mock('../PaymentsSummaryDialog', () => ({ default: ({ open }: { open: boolean }) => open ? <div>Hoàn tác khoản thu</div> : null }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { error: mocks.toast } }));
const invoice = { id: 'dddd0000-0000-4000-8000-000000000101', status: 'APPROVED', paid_amount: 0, adjustment_revision: 2, updated_at: '2026-09-12T10:00:00Z', total_amount: 2000, discount_amount: 0, notes: 'Cũ', invoice_items: [{ id: 'dddd0000-0000-4000-8000-000000000111', service_id: null, type: 'OTHER', accounting_class: 'DEPOSIT', description: 'Cọc', unit_price: 2000, quantity: 2, coefficient: 0.5, amount: 2000, sort_order: 4, previous_reading: 0, current_reading: 0, from_date: '2026-09-01', to_date: '2026-09-12' }] } as InvoiceWithRelations;
// Kết quả của hàm dùng chung invoice_adjustment_build_v1 (máy chủ quyết dạng dòng giữ nguyên + lý do chặn); mặc định = dòng đã lưu.
const serverBuild = (inv: InvoiceWithRelations, extra: Record<string, unknown> = {}) => ({ invoiceId: inv.id, blockers: [],
  before: { items: (inv.invoice_items ?? []).map(i => ({ id: i.id, service_id: i.service_id ?? null, type: i.type, accounting_class: i.accounting_class ?? 'REVENUE',
    description: i.description, unit_price: i.unit_price, quantity: i.quantity, coefficient: i.coefficient ?? 1, previous_reading: i.previous_reading ?? null,
    current_reading: i.current_reading ?? null, from_date: i.from_date ?? null, to_date: i.to_date ?? null, sort_order: i.sort_order })), previousDebt: 0, sourcedDebt: 0 },
  ...extra });
afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks(); mocks.save.mockResolvedValue({});
  mocks.defaults.mockReturnValue({ data: [] });
  mocks.build.mockReturnValue({ data: serverBuild(invoice), error: null });
  vi.stubGlobal('PointerEvent', MouseEvent);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  HTMLElement.prototype.releasePointerCapture = vi.fn();
});
function fillReason() { fireEvent.change(screen.getByLabelText('Lý do điều chỉnh'), { target: { value: 'Bổ sung ghi chú' } }); }
it('submits current items and saved fields while building defaults are unavailable', async () => {
  render(<IssuedInvoiceEditor invoice={invoice} onOpenChange={() => {}} />);
  fireEvent.change(screen.getByLabelText('Ghi chú'), { target: { value: 'Mới' } }); fillReason();
  fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  expect(mocks.save.mock.calls[0]?.[0]).toMatchObject({ notes: 'Mới', expectedRevision: 2, expectedPaidAmount: 0, afterItems: [{ id: invoice.invoice_items![0]!.id, quantity: 2, coefficient: 0.5, previous_reading: 0, accounting_class: 'DEPOSIT' }] });
  expect(screen.queryByText(/PDV theo toà/)).toBeNull();
});
it('hiện giá phí toà để tham khảo và giữ nguyên dòng phí trên hoá đơn đã phát hành', async () => {
  const buildingId = 'dddd0000-0000-4000-8000-000000000102';
  const historicalFee = {
    ...invoice.invoice_items![0], id: 'dddd0000-0000-4000-8000-000000000112',
    type: 'SERVICE' as const, accounting_class: 'REVENUE' as const, description: 'Phí dịch vụ',
    unit_price: 145_000, quantity: 1, coefficient: 1, amount: 145_000,
  };
  const issued = { ...invoice, building_id: buildingId, invoice_items: [historicalFee] };
  mocks.defaults.mockReturnValue({ data: [{ is_active: true, service_id: 'pdv', service: { name: 'PDV', fee_type: 'TIEN_PHI_DICH_VU', unit_price: 200_000 } }] });
  mocks.build.mockReturnValue({ data: serverBuild(issued), error: null });

  render(<IssuedInvoiceEditor invoice={issued} onOpenChange={() => {}} />);
  expect(mocks.defaults).toHaveBeenCalledWith(buildingId);
  expect(screen.getByText(/PDV theo toà: 200\.000đ\/phòng/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Ghi chú'), { target: { value: 'Mới' } });
  fillReason();
  fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  expect(mocks.save.mock.calls[0][0].afterItems).toEqual([expect.objectContaining({ id: historicalFee.id, unit_price: 145_000 })]);
});
it('requires separate reason and prevents duplicate requests while pending', async () => {
  mocks.save.mockReturnValue(new Promise(() => {}));
  render(<IssuedInvoiceEditor invoice={invoice} onOpenChange={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
  await screen.findByText('Lý do cần ít nhất 3 ký tự'); expect(mocks.save).not.toHaveBeenCalled();
  fillReason(); fireEvent.submit(screen.getByRole('button', { name: 'Lưu điều chỉnh' }).closest('form')!);
  fireEvent.submit(screen.getByRole('button', { name: 'Lưu điều chỉnh' }).closest('form')!);
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
});
it('saves discount and discount notes independently of the adjustment reason', async () => {
  render(<IssuedInvoiceEditor invoice={{ ...invoice, discount_amount: 100, discount_notes: 'Đã lưu' }} onOpenChange={() => {}} />);
  // Ghi chú giảm trừ sửa qua popover góc ô Giảm trừ; jsdom không mở được Popover trong Dialog nên
  // chỉ kiểm nút có sẵn và ghi chú đã lưu được giữ nguyên khi đổi số tiền.
  expect((screen.getByRole('button', { name: 'Ghi chú giảm trừ' }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.change(screen.getByLabelText('Giảm trừ'), { target: { value: '500' } }); fillReason();
  fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  expect(mocks.save.mock.calls[0]?.[0]).toMatchObject({ discountAmount: 500, discountNotes: 'Đã lưu', notes: 'Cũ', reason: 'Bổ sung ghi chú' });
});
it('keeps error visible and preserves retry key for unchanged request; changed notes use a new key', async () => {
  mocks.save.mockRejectedValue(new InvoiceAdjustmentError({}));
  const close = vi.fn(); render(<IssuedInvoiceEditor invoice={invoice} onOpenChange={close} />); fillReason();
  for (let count = 1; count <= 2; count++) {
    fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(count));
    // Câu báo nằm cuối form, dưới tầm mắt điện thoại: lần hỏng nào cũng kéo nó vào giữa màn.
    const notice = await screen.findByRole('alert');
    const pulled = vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts;
    expect(pulled).toHaveLength(count); expect(pulled[count - 1]).toBe(notice);
  }
  expect(mocks.save.mock.calls[0]?.[0].idempotencyKey).toBe(mocks.save.mock.calls[1]?.[0].idempotencyKey);
  fireEvent.change(screen.getByLabelText('Ghi chú'), { target: { value: 'Khác' } });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(3));
  expect(mocks.save.mock.calls[2]?.[0].idempotencyKey).not.toBe(mocks.save.mock.calls[0]?.[0].idempotencyKey);
  expect(close).not.toHaveBeenCalled();
});
it('hai lần hỏng liền nhau cùng một câu, máy báo ngay: lần nào cũng kéo câu báo vào tầm mắt', async () => {
  render(<IssuedInvoiceEditor invoice={invoice} onOpenChange={() => {}} />); fillReason();
  for (let count = 1; count <= 2; count++) {
    mocks.save.mockImplementationOnce(() => { throw new InvoiceAdjustmentError({}); });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(count));
    await screen.findByRole('alert');
    await waitFor(() => expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts).toHaveLength(count));
  }
});
// Xoay máy thì trang dựng lại và form mất: hộp nổi là chỗ duy nhất còn nói được, nên lần hỏng nào cũng phải có, không đoán form còn hay mất.
it.each(['form còn đó', 'lỗi về đúng lúc form đang bị gỡ', 'form đã mất từ trước'])('lưu điều chỉnh hỏng, %s: hộp nổi nói hoá đơn nào và vì sao', async when => {
  let fail: (error: Error) => void = () => {}, leave: () => void = () => {};
  mocks.save.mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
  function Page() {
    const [shown, setShown] = useState(true);
    leave = () => setShown(false);
    return shown ? <IssuedInvoiceEditor invoice={{ ...invoice, invoice_number: 'HD-11' }} onOpenChange={() => {}} /> : null;
  }
  render(<Page />); fillReason();
  fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  if (when === 'form đã mất từ trước') act(leave);
  // Trong `act` thì React chưa vẽ lại: lỗi về sau lệnh gỡ form mà trước khi form mất thật.
  await act(async () => {
    if (when !== 'form còn đó') leave();
    fail(new InvoiceAdjustmentError({}));
    await new Promise(resolve => { setTimeout(resolve); });
  });
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith('Chưa lưu xong điều chỉnh hoá đơn HD-11', { description: new InvoiceAdjustmentError({}).message, position: 'top-center' });
  expect(!!screen.queryByRole('alert')).toBe(when === 'form còn đó');
});
it('mô tả cọc chỉ có dấu cách: cả form lẫn hộp nổi nói bằng câu thường, chưa gửi gì', async () => {
  render(<IssuedInvoiceEditor invoice={invoice} onOpenChange={() => {}} />);
  fireEvent.change(screen.getByLabelText('Mô tả cọc'), { target: { value: '    ' } }); fillReason();
  fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
  expect((await screen.findByRole('alert')).querySelector('p')?.textContent).toBe('Nhập mô tả hạng mục');
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(expect.any(String), { description: 'Nhập mô tả hạng mục', position: 'top-center' });
  expect(mocks.save).not.toHaveBeenCalled();
});
it.each(['40001', 'PT409'])('%s: refetch does not change edited snapshot; explicit conflict reload resets both document and token', async code => {
  mocks.save.mockRejectedValueOnce(new InvoiceAdjustmentError({ code }));
  const fresh = { ...invoice, adjustment_revision: 3, paid_amount: 1000, updated_at: '2026-09-12T11:00:00Z', notes: 'Mới từ server' };
  mocks.refetch.mockResolvedValue({ data: fresh, error: null });
  const view = render(<IssuedInvoiceEditor invoice={invoice} onOpenChange={() => {}} />);
  fillReason(); view.rerender(<IssuedInvoiceEditor invoice={fresh} onOpenChange={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
  await screen.findByRole('alert');
  expect((screen.getByRole('button', { name: 'Lưu điều chỉnh' }) as HTMLButtonElement).disabled).toBe(true);
  expect(mocks.save.mock.calls[0]?.[0]).toMatchObject({ expectedRevision: 2, expectedPaidAmount: 0, notes: 'Cũ' });
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại hóa đơn' }));
  await waitFor(() => expect((screen.getByLabelText('Ghi chú') as HTMLTextAreaElement).value).toBe('Mới từ server'));
  fillReason(); fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
  expect(mocks.save.mock.calls[1]?.[0]).toMatchObject({ expectedRevision: 3, expectedPaidAmount: 1000, notes: 'Mới từ server' });
});
it('releases the conflict dialog without saving or discarding edits when the invoice query pauses offline', async () => {
  const wasOnline = onlineManager.isOnline();
  const client = new QueryClient();
  const queryKey = ['invoice', invoice.id];
  client.setQueryData(queryKey, invoice);
  const observer = new QueryObserver(client, { queryKey, staleTime: Infinity, retry: 1, retryDelay: 0,
    queryFn: async () => { onlineManager.setOnline(false); throw new Error('offline'); } });
  const unsubscribe = observer.subscribe(() => {});
  const close = vi.fn();
  try {
    mocks.refetch.mockImplementation(options => observer.refetch(options));
    mocks.save.mockRejectedValueOnce(new InvoiceAdjustmentError({ code: 'PT409' }));
    render(<IssuedInvoiceEditor invoice={invoice} onOpenChange={close} />);
    fireEvent.change(screen.getByLabelText('Ghi chú'), { target: { value: 'Chưa lưu' } });
    fillReason();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tải lại hóa đơn' }));
    await waitFor(() => expect(observer.getCurrentResult().isPaused).toBe(true));
    await screen.findByText('Chưa tải lại được hóa đơn. Vui lòng thử lại.');
    expect((screen.getByLabelText('Ghi chú') as HTMLTextAreaElement).value).toBe('Chưa lưu');
    expect((screen.getByRole('button', { name: 'Lưu điều chỉnh' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Tải lại hóa đơn' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    expect(close).toHaveBeenCalledWith(false);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  } finally { mocks.refetch.mockReset(); unsubscribe(); client.clear(); onlineManager.setOnline(wasOnline); }
});

it('uses the newer deposit description and revision when realtime interrupts conflict reload', async () => {
  const client = new QueryClient();
  const queryKey = ['invoice', invoice.id];
  const pending: Array<(data: InvoiceWithRelations) => void> = [];
  const fresh = { ...invoice, adjustment_revision: 3, updated_at: '2026-09-12T11:00:00Z',
    invoice_items: [{ ...invoice.invoice_items![0], description: 'E2E tab thứ hai' }] };
  client.setQueryData(queryKey, invoice);
  const observer = new QueryObserver(client, { queryKey, staleTime: Infinity, retry: false,
    queryFn: () => new Promise<InvoiceWithRelations>(done => pending.push(done)) });
  const unsubscribe = observer.subscribe(() => {});
  try {
    mocks.refetch.mockImplementation(options => observer.refetch(options));
    mocks.save.mockRejectedValueOnce(new InvoiceAdjustmentError({ code: 'PT409' }));
    render(<IssuedInvoiceEditor invoice={invoice} onOpenChange={() => {}} />);
    const description = () => (screen.getByLabelText('Mô tả cọc') as HTMLInputElement).value;
    fireEvent.change(screen.getByLabelText('Mô tả cọc'), { target: { value: 'Ghi chú chưa lưu' } });
    fillReason();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tải lại hóa đơn' }));
    expect(mocks.save.mock.calls[0][0]).toMatchObject({ expectedRevision: 2, afterItems: [{ description: 'Ghi chú chưa lưu' }] });
    expect(pending).toHaveLength(1);
    await act(async () => { void client.invalidateQueries({ queryKey: ['invoice'] }); });
    expect(pending).toHaveLength(2);
    expect(description()).toBe('Ghi chú chưa lưu');
    expect((screen.getByRole('button', { name: 'Đang lưu…' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => pending[1](fresh));
    await act(async () => pending[0](invoice));
    await waitFor(() => expect(description()).toBe('E2E tab thứ hai'));
    fillReason();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    expect(mocks.save.mock.calls[1][0]).toMatchObject({ expectedRevision: 3, expectedUpdatedAt: fresh.updated_at,
      afterItems: [{ description: 'E2E tab thứ hai' }] });
  } finally { mocks.refetch.mockReset(); unsubscribe(); client.clear(); }
});

it('opens the canonical payment history in context after an allocation constraint', async () => {
  mocks.save.mockRejectedValue(new InvoiceAdjustmentError({ code: '55000', message: 'Tiền đã phân bổ; đảo giao dịch' }));
  render(<IssuedInvoiceEditor invoice={invoice} onOpenChange={() => {}} />); fillReason();
  fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Mở lịch sử thanh toán' }));
  expect(await screen.findByText('Hoàn tác khoản thu')).toBeTruthy();
});

it('khoá Lưu và báo rõ khi máy chủ (hàm dựng dòng dùng chung) chặn: nợ cũ nhập tay không nguồn', () => {
  mocks.build.mockReturnValue({ data: serverBuild(invoice, { blockers: ['debt_source_mismatch'],
    before: { ...serverBuild(invoice).before, previousDebt: 100000, sourcedDebt: 0 } }), error: null });
  render(<IssuedInvoiceEditor invoice={{ ...invoice, kind: 'MONTHLY', previous_debt: 100000, previous_debt_sources: [] }} onOpenChange={() => {}} />);
  expect(screen.getByRole('alert').textContent).toMatch(/Nợ cũ 100.000 đ không khớp nguồn đối chiếu \(0 đ\)/);
  expect((screen.getByRole('button', { name: 'Lưu điều chỉnh' }) as HTMLButtonElement).disabled).toBe(true);
});

it('dòng không đụng gửi đúng dạng máy chủ trả (luật dòng giữ nguyên ở database), không tự tính ở trình duyệt', async () => {
  // Dòng tiền phòng lưu 1.000 × 2 nhưng thành tiền 2.500: máy chủ quy về đơn giá = thành tiền, SL 1, hệ số 1; form gửi nguyên dạng đó.
  const rent = { id: 'dddd0000-0000-4000-8000-000000000112', service_id: null, type: 'RENT', accounting_class: 'REVENUE', description: 'Tiền phòng',
    unit_price: 1000, quantity: 2, coefficient: 1, amount: 2500, sort_order: 0, previous_reading: null, current_reading: null, from_date: null, to_date: null };
  const withRent = { ...invoice, total_amount: 4500, invoice_items: [rent, ...invoice.invoice_items!] } as InvoiceWithRelations;
  const server = serverBuild(withRent);
  mocks.build.mockReturnValue({ data: { ...server, before: { ...server.before,
    items: server.before.items.map(i => i.id === rent.id ? { ...i, unit_price: 2500, quantity: 1, coefficient: 1 } : i) } }, error: null });
  render(<IssuedInvoiceEditor invoice={withRent} onOpenChange={() => {}} />);
  fireEvent.change(screen.getByLabelText('Ghi chú'), { target: { value: 'Mới' } }); fillReason();
  fireEvent.click(screen.getByRole('button', { name: 'Lưu điều chỉnh' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  expect(mocks.save.mock.calls[0]?.[0].afterItems).toContainEqual(expect.objectContaining({ id: rent.id, unit_price: 2500, quantity: 1, coefficient: 1 }));
  expect(mocks.build).toHaveBeenCalledWith(invoice.id, 2, '2026-09-12T10:00:00Z');
});

it('chưa tải xong / không tải được dữ liệu của hàm dựng dòng ⇒ chưa cho lưu; lỗi hiện rõ', () => {
  mocks.build.mockReturnValue({ data: undefined, error: null });
  const view = render(<IssuedInvoiceEditor invoice={invoice} onOpenChange={() => {}} />);
  expect((screen.getByRole('button', { name: 'Lưu điều chỉnh' }) as HTMLButtonElement).disabled).toBe(true);
  mocks.build.mockReturnValue({ data: undefined, error: new Error('Chưa tải được dữ liệu điều chỉnh từ máy chủ. Tải lại hoá đơn rồi thử lại.') });
  view.rerender(<IssuedInvoiceEditor invoice={invoice} onOpenChange={() => {}} />);
  expect(screen.getByRole('alert').textContent).toMatch(/Chưa tải được dữ liệu điều chỉnh từ máy chủ/);
  expect((screen.getByRole('button', { name: 'Lưu điều chỉnh' }) as HTMLButtonElement).disabled).toBe(true);
  expect(mocks.save).not.toHaveBeenCalled();
});
