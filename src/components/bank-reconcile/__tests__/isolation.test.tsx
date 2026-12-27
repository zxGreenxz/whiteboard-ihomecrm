// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useReconcile } from '@/lib/bank-reconcile/context';
import { savedCollection } from '@/lib/bank-reconcile/collection';
import { bank, type Match } from '@/lib/bank-reconcile/service';
import { paymentText } from '@/lib/bank-reconcile/messages';
import { ReconcileProvider } from '../ReconcileProvider';
import { TransferStatus } from '../TransferStatus';
import { BulkStatus } from '../BulkStatus';
import { isReloadPending } from '@/lib/chunkReload';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'o' }) }));
// Đi đúng đường của Vite khi thiếu chunk: báo vite:preloadError trước. Trình phục hồi chung nhận lỗi thì
// import() trả undefined và trang được hẹn tải lại; không nhận thì import() mới ném lỗi.
const lost = vi.hoisted(() => vi.fn(async (name: string) => {
  const error = new Error('Failed to fetch dynamically imported module: ' + name);
  if ((await import('@/lib/chunkReload')).recoverFromPreloadError(error)) return { default: undefined };
  throw error;
}));
vi.mock('../Receipt', () => lost('Receipt'));
vi.mock('../AIResult', () => lost('AIResult'));
const input = { org: 'o', invoiceId: 'i', paid: 0, lineKey: 'TK', method: 'TK',
  accountId: 'a', amount: 25, day: '2026-12-25' };
function Draft({ count }: { count: number }) {
  const ctx = useReconcile();
  return <>
    <input aria-label="Phòng" />
    <button onClick={() => ctx?.afterSave('o', savedCollection({
      invoice_id: 'i', collection_id: 'c', recovered: true,
    }, 'i', 'Phòng mẫu', false))}>Lưu</button>
    <BulkStatus compact={count > 5}>{Array.from({ length: count }, (_, i) =>
      <TransferStatus key={i} {...input} invoiceId={String(i)} />)}</BulkStatus>
  </>;
}
function mount(count = 1) {
  const client = new QueryClient();
  client.setQueryData(['auth', 'user'], { id: 'a' });
  client.setQueryData(['my-permissions', 'o'], { collect: true });
  render(<QueryClientProvider client={client}><ReconcileProvider><Draft count={count} /></ReconcileProvider></QueryClientProvider>);
  const field = screen.getByLabelText('Phòng') as HTMLInputElement;
  fireEvent.change(field, { target: { value: 'Phòng tiếp' } });
  field.focus();
  return { client, field };
}
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });
it.each(['Receipt', 'AIResult', 'render'])('giữ dữ liệu đang gõ khi lỗi %s', async kind => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(bank, 'flags').mockResolvedValue({ enabled: true, aiEnabled: true });
  const good = { amount: '25', at: '2026-12-25T02:32:00Z' };
  vi.spyOn(bank, 'preview').mockResolvedValue({ version: '', match: (kind === 'AIResult'
    ? { state: 'review', candidates: [good, good], reasons: [], missing: [], conflicts: [], coverage: null, link: null }
    : { state: 'suggested', candidates: [{ amount: 'lỗi', at: 'invalid' }] }) as Match });
  const { field } = mount(kind === 'Receipt' ? 0 : 1);
  if (kind === 'Receipt') fireEvent.click(screen.getByText('Lưu'));
  await waitFor(() => {
    if (kind === 'render') expect(error).toHaveBeenCalled();
    else expect(lost).toHaveBeenCalledWith(kind);
  });
  await act(() => vi.dynamicImportSettled());
  expect(screen.getByLabelText('Phòng')).toBe(field);
  expect(field.value).toBe('Phòng tiếp');
  expect(document.activeElement).toBe(field);
  expect(isReloadPending()).toBe(false);
});
it('đọc cờ lỗi thì ẩn', async () => {
  vi.spyOn(bank, 'flags').mockRejectedValue(new Error());
  const preview = vi.spyOn(bank, 'preview');
  const { client } = mount();
  await waitFor(() => expect(client.getQueryState(['bank-reconcile-enabled', 'o', 'a', 0])?.status).toBe('error'));
  expect(preview).not.toHaveBeenCalled();
  expect(screen.queryByRole('status')).toBeNull();
});
it('đổi ngày theo giờ Việt Nam', () => {
  const c = { amount: '25', at: '2026-12-23T17:02:00Z' };
  expect(paymentText(c, input.day)).toContain('00:02 ngày 24/12');
  expect(paymentText(c, '2026-12-24')).not.toContain('ngày');
});
it('30 dòng dùng một thông báo, quyền như cũ không dò lại, tối đa 150 lần', async () => {
  vi.useFakeTimers();
  vi.spyOn(bank, 'flags').mockResolvedValue({ enabled: true });
  const preview = vi.spyOn(bank, 'preview').mockResolvedValue({ version: '', match: {
    state: 'not_seen', reasons: [], candidates: [], coverage: null, link: null, missing: [], conflicts: [],
  } });
  const { client } = mount(30);
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await tick(1);
  await tick(400);
  expect(screen.getAllByRole('status')).toHaveLength(1);
  expect(screen.getByText(/30 dòng/)).toBeTruthy();
  client.setQueryData(['my-permissions', 'o'], { collect: true });
  await tick(59000);
  expect(preview).toHaveBeenCalledTimes(30);
  await tick(1000);
  expect(preview).toHaveBeenCalledTimes(60);
  await tick(300000);
  expect(preview).toHaveBeenCalledTimes(150);
});
