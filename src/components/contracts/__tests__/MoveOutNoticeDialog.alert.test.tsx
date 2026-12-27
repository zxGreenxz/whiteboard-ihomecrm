// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MoveOutNoticeDialog } from '../MoveOutNoticeDialog';

const io = vi.hoisted(() => ({ rpc: vi.fn(), error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: io.error, success: io.success } }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: io.rpc } }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org' }) }));
vi.mock('@/components/ui/date-input', () => ({
  DateInput: ({ value }: { value: string }) => <input readOnly value={value} />,
}));

const snapshot = {
  contract_id: 'contract', organization_id: 'org', status: 'ACTIVE', today: '2026-12-20',
  expected_move_out_date: '2027-01-01', updated_at: '2026-12-20T01:00:00.123456Z',
};
const conflict = { data: null, error: { code: 'PT409', message: '[NOTICE_PAID_HOLD] QA' } };
const missing = 'Vui lòng nhập lý do hủy báo trả phòng';

beforeEach(() => {
  vi.resetAllMocks();
  io.rpc.mockResolvedValueOnce({ data: snapshot, error: null });
});
afterEach(cleanup);

async function openNotice() {
  const onOpenChange = vi.fn();
  const client = new QueryClient();
  const dialog = (id: string, open: boolean) => (
    <QueryClientProvider client={client}>
      <MoveOutNoticeDialog open={open} onOpenChange={onOpenChange} contract={{ id }} />
    </QueryClientProvider>
  );
  const view = render(dialog(snapshot.contract_id, true));
  const change = (id: string, open: boolean) => view.rerender(dialog(id, open));
  const cancel = await screen.findByRole('button', { name: 'Hủy báo trả phòng' });
  const reason = screen.getByRole('textbox', { name: 'Lý do / ghi chú' });
  const fill = (value: string) => fireEvent.change(reason, { target: { value } });
  return { cancel, reason, fill, onOpenChange, change, unmount: view.unmount };
}

it('chỉ hiện một cảnh báo trong hộp khi khách đến sau đã có phiếu cọc', async () => {
  io.rpc.mockResolvedValueOnce(conflict);
  const { cancel, reason, fill, onOpenChange } = await openNotice();
  fill('Khách ở tiếp');
  fireEvent.click(cancel);
  expect((await screen.findByRole('alert')).textContent).toContain('lượt giữ phòng có phiếu cọc');
  expect(io.error).not.toHaveBeenCalled();
  expect(io.success).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Tải lại báo trả phòng' })).toBeNull();
  expect((reason as HTMLTextAreaElement).value).toBe('Khách ở tiếp');
  expect(io.rpc).toHaveBeenCalledTimes(2);
  expect(io.rpc).toHaveBeenLastCalledWith('set_contract_move_out_notice_v1',
    expect.objectContaining({ p_expected_move_out_date: undefined, p_reason: 'Khách ở tiếp' }));
});

it('giữ lỗi trống đến khi có lý do, sau đó chỉ còn lỗi của lần gửi', async () => {
  io.rpc.mockResolvedValueOnce(conflict);
  const { cancel, reason, fill } = await openNotice();
  fireEvent.click(cancel);
  await screen.findByText(missing);
  fill('  ');
  expect(screen.getByText(missing)).toBeTruthy();
  expect(io.rpc).toHaveBeenCalledTimes(1);
  fill('Khách ở tiếp');
  expect(screen.queryByText(missing)).toBeNull();
  expect(reason.getAttribute('aria-invalid')).not.toBe('true');
  fireEvent.click(cancel);
  await screen.findByRole('alert');
  expect(screen.queryByText(missing)).toBeNull();
});

it('vẫn báo lỗi nếu hộp đóng trước khi máy chủ trả về', async () => {
  let finish!: (value: typeof conflict) => void;
  io.rpc.mockReturnValueOnce(new Promise<typeof conflict>(resolve => { finish = resolve; }));
  const { cancel, fill, unmount } = await openNotice();
  fill('Khách ở tiếp');
  fireEvent.click(cancel);
  await waitFor(() => expect(io.rpc).toHaveBeenCalledTimes(2));
  unmount();
  finish(conflict);
  await waitFor(() => expect(io.error).toHaveBeenCalledWith(expect.stringContaining('lượt giữ phòng có phiếu cọc')));
  expect(io.error).toHaveBeenCalledTimes(1);
});

it('lỗi trả về muộn không hiện trong hộp báo trả của hợp đồng vừa mở', async () => {
  let finish!: (value: typeof conflict) => void;
  const other = { ...snapshot, contract_id: 'other', expected_move_out_date: '2027-02-01' };
  io.rpc.mockReturnValueOnce(new Promise<typeof conflict>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ data: other, error: null });
  const { cancel, fill, change, onOpenChange } = await openNotice();
  fill('Lý do của hợp đồng cũ');
  fireEvent.click(cancel);
  await waitFor(() => expect(io.rpc).toHaveBeenCalledTimes(2));
  change('contract', false);
  change('other', true);
  await screen.findByDisplayValue(other.expected_move_out_date);
  finish(conflict);
  await waitFor(() => expect(io.error).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText(/lượt giữ phòng có phiếu cọc/)).toBeNull();
  expect(screen.getByDisplayValue(other.expected_move_out_date)).toBeTruthy();
  expect((screen.getByRole('textbox', { name: 'Lý do / ghi chú' }) as HTMLTextAreaElement).value).toBe('');
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(io.error).toHaveBeenCalledWith(expect.stringContaining('báo trả trước đó'));
});
