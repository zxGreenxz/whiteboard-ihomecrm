// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CloseTask } from '@/lib/profitCloseTasks';
import { useProfitCloseMarks } from '../useProfitCloseMarks';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const row = (building_id: string, key: string) =>
  ({ building_id, key, stamp: 'a'.repeat(16), answer: null, by: 'Kế toán A', at: '2026-12-30T01:00:00+00:00' });
const reply = (period_month: string, marks: unknown[], organization_id = 'org') => ({ data: { organization_id, period_month, marks }, error: null });
const task = { key: 'rent', stamp: 'a'.repeat(16), title: 'Tiền thuê', keep: 'Giữ' } as CloseTask;

function mount(period: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(props => useProfitCloseMarks('org', props.period, true), {
    initialProps: { period }, wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}
beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => { cleanup(); onlineManager.setOnline(true); });

it('đổi kỳ khi đang lưu: xác nhận nằm lại ở kỳ lúc bấm', async () => {
  let save!: (value: unknown) => void;
  mocks.rpc.mockImplementation((fn: string, args: { p_period_month: string }) => fn === 'profit_close_mark_v1'
    ? new Promise(resolve => { save = resolve; }) : Promise.resolve(reply(args.p_period_month, [])));
  const { result, rerender } = mount('2026-11-01');
  await waitFor(() => expect(result.current.query.data).toEqual([]));
  act(() => result.current.mutation.mutate({ buildingId: 'a', tasks: [task], kept: true }));
  await waitFor(() => expect(save).toBeTypeOf('function'));
  rerender({ period: '2026-12-01' });
  await waitFor(() => expect(result.current.query.data).toEqual([]));
  await act(async () => save(reply('2026-11-01', [row('a', 'rent')])));
  await waitFor(() => expect(result.current.mutation.isPending).toBe(false));
  expect(result.current.query.data).toEqual([]);
});

it('bấm lúc mất mạng thì gửi và báo lỗi ngay, không để dành tới khi đã sang kỳ khác', async () => {
  mocks.rpc.mockImplementation((fn: string, args: { p_period_month: string }) => fn === 'profit_close_mark_v1'
    ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(reply(args.p_period_month, [])));
  const { result } = mount('2026-11-01');
  await waitFor(() => expect(result.current.query.data).toEqual([]));
  act(() => { onlineManager.setOnline(false); result.current.mutation.mutate({ buildingId: 'a', tasks: [task], kept: true }); });
  await waitFor(() => expect(result.current.mutation.isError).toBe(true));
  expect(mocks.rpc.mock.calls.filter(([fn]) => fn === 'profit_close_mark_v1')).toHaveLength(1);
});

it('trả lời của máy chủ chỉ thay phần của nhà vừa bấm', async () => {
  mocks.rpc.mockImplementation((fn: string) => Promise.resolve(reply('2026-12-01',
    fn === 'profit_close_mark_v1' ? [row('a', 'debt')] : [row('a', 'rent'), row('b', 'rent')])));
  const { result } = mount('2026-12-01');
  await waitFor(() => expect(result.current.query.data).toHaveLength(2));
  act(() => result.current.mutation.mutate({ buildingId: 'a', tasks: [task], kept: false }));
  await waitFor(() => expect(result.current.query.data?.map(m => m.building_id + m.key)).toEqual(['brent', 'adebt']));
  expect(mocks.rpc).toHaveBeenLastCalledWith('profit_close_mark_v1', expect.objectContaining({
    p_building_id: 'a', p_kept: false, p_marks: [{ key: 'rent', stamp: task.stamp, title: 'Tiền thuê', answer: null }],
  }));
});

it('trả lời của công ty hoặc kỳ khác là lỗi, không hiện', async () => {
  mocks.rpc.mockResolvedValue(reply('2026-12-01', [row('a', 'rent')], 'cong-ty-khac'));
  const { result } = mount('2026-12-01');
  await waitFor(() => expect(result.current.query.isError).toBe(true));
  expect(result.current.query.data).toBeUndefined();
});
