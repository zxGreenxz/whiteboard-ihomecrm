// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { ZaloConversation } from '@/components/chat-zalo/types';

type Step = [string, ...unknown[]];
const m = vi.hoisted(() => ({ reads: [] as { table: string; steps: Step[] }[], rows: [] as unknown[], error: null as unknown, stored: {} as unknown, asked: vi.fn() }));
vi.mock('@/hooks/useZaloChat', () => ({ QK: { conversations: ['zalo', 'conversations'] } }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: (name: string, args: unknown) => { m.asked(name, args); return Promise.resolve({ data: m.stored, error: null }); },
    from: (table: string) => {
      const read = { table, steps: [] as Step[] };
      m.reads.push(read);
      const query: object = new Proxy({}, {
        get: (_target, step: string) => {
          if (step === 'then') {
            // Trang thứ hai trở đi thì hết dòng, như máy chủ thật.
            const from = read.steps.find(([name]) => name === 'range')?.[1];
            return (done: (value: unknown) => void) => done({ data: m.error ? null : from ? [] : m.rows, error: m.error });
          }
          return (...args: unknown[]) => { read.steps.push([step, ...args]); return query; };
        },
      });
      return query;
    },
  },
}));
import { useLiveStays } from '../useLiveStays';
import { useZaloCrmSummary } from '../useZaloCrmProfile';

const rent = (id: string, start_date: string, name: string, building = '32PVC', code: string | null = null) =>
  ({ id, start_date, end_date: '2027-12-31', status: 'ACTIVE', rent_price: 1000, contract_number: id, rooms: { id: `p-${name}`, name, code: null, floor: 3, buildings: { name: building, code } } });
const chat = (id: string, customerId?: string, more: Partial<ZaloConversation> = {}) => ({ id, customerId: customerId ?? null, contractId: null, roomId: null, ...more }) as ZaloConversation;
/** Cùng mặc định với `QueryProvider` của app, chỉ bỏ thời gian chờ thử lại. */
const wrapper = () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, refetchOnWindowFocus: false, retry: 1, retryDelay: 0 } } });
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-28T05:00:00Z'), toFake: ['Date'] });
  vi.clearAllMocks();
  m.reads.length = 0; m.rows = []; m.error = null; m.stored = {};
});
afterEach(() => { cleanup(); vi.useRealTimers(); focusManager.setFocused(undefined); });

it('thẻ phòng đọc theo hợp đồng còn hiệu lực của khách đã gắn, một lượt cho cả danh sách', async () => {
  m.rows = [
    { customer_id: 'doi-phong', contracts: rent('hd-moi', '2027-01-10', '405') }, { customer_id: 'doi-phong', contracts: rent('hd-cu', '2026-03-01', '302') },
    { customer_id: 'sap-vao', contracts: rent('hd-vao', '2027-01-10', '104', '45/3 Trần Thái Tông', '45, 45TTT') },
  ];
  const list = [chat('a', 'doi-phong'), chat('b', 'sap-vao'), chat('c', 'da-tra-phong'), chat('d'), chat('e', 'doi-phong')];
  const { result } = renderHook(() => useLiveStays(list, 'org-a'), { wrapper: wrapper() });
  const stay = (id: string) => result.current.stays.get(id);
  expect(stay('doi-phong')).toBeUndefined(); // chưa đọc xong thì chưa kết luận gì
  await waitFor(() => expect(result.current.stays.size).toBe(3));
  expect(stay('doi-phong')).toEqual({ contractId: 'hd-cu', roomId: 'p-302', room: '302', building: '32PVC' });
  expect(stay('sap-vao')).toEqual({ contractId: 'hd-vao', roomId: 'p-104', room: '104', building: '45TTT' });
  expect(stay('da-tra-phong')).toBeNull();
  const steps = m.reads[0]!.steps;
  expect(m.reads[0]!.table).toBe('contract_customers');
  expect(steps).toContainEqual(['in', 'customer_id', ['da-tra-phong', 'doi-phong', 'sap-vao']]);
  expect(steps).toContainEqual(['eq', 'contracts.organization_id', 'org-a']);
  expect(steps).toContainEqual(['in', 'contracts.status', ['ACTIVE', 'EXTENDED']]);
  expect(steps).toContainEqual(['is', 'contracts.deleted_at', null]);
});

it('chưa ai gắn hồ sơ thì không hỏi máy chủ; gắn thêm người mà đọc lỗi thì báo, thẻ đang hiện vẫn còn', async () => {
  const { result, rerender } = renderHook(({ list }) => useLiveStays(list, 'org-a'), { wrapper: wrapper(), initialProps: { list: [chat('a')] } });
  expect(m.reads).toHaveLength(0);
  m.rows = [{ customer_id: 'k1', contracts: rent('hd-1', '2026-03-01', '302') }];
  rerender({ list: [chat('a', 'k1')] });
  await waitFor(() => expect(result.current.stays.get('k1')?.room).toBe('302'));
  expect(result.current.query.isError).toBe(false);
  m.error = new Error('mất mạng');
  rerender({ list: [chat('a', 'k1'), chat('b', 'k2')] });
  await waitFor(() => expect(result.current.query.isError).toBe(true));
  expect(result.current.stays.get('k1')?.room).toBe('302'); expect(result.current.stays.get('k2')).toBeUndefined();
});

it('trang mở lâu thì tự đọc lại, khách trả phòng rồi không còn thẻ', async () => {
  vi.useFakeTimers({ now: new Date('2026-12-28T05:00:00Z'), toFake: ['Date', 'setInterval', 'clearInterval'] });
  m.rows = [{ customer_id: 'k1', contracts: rent('hd-1', '2026-03-01', '302') }];
  const list = [chat('a', 'k1')];
  const { result } = renderHook(() => useLiveStays(list, 'org-a'), { wrapper: wrapper() });
  await vi.waitFor(() => expect(result.current.stays.get('k1')?.room).toBe('302'), { interval: 0 });
  m.rows = [];
  act(() => { vi.advanceTimersByTime(10 * 60_000); });
  await vi.waitFor(() => expect(result.current.stays.get('k1')).toBeNull(), { interval: 0 });
});

it('tab ẩn cả buổi: quay lại là đọc ngay, mới ẩn vài phút thì thôi', async () => {
  vi.useFakeTimers({ now: new Date('2026-12-28T05:00:00Z'), toFake: ['Date', 'setInterval', 'clearInterval'] });
  m.rows = [{ customer_id: 'k1', contracts: rent('hd-1', '2026-03-01', '302') }];
  const list = [chat('a', 'k1')];
  const { result } = renderHook(() => useLiveStays(list, 'org-a'), { wrapper: wrapper() });
  await vi.waitFor(() => expect(result.current.stays.get('k1')?.room).toBe('302'), { interval: 0 });
  const away = (minutes: number) => act(async () => {
    focusManager.setFocused(false); vi.advanceTimersByTime(minutes * 60_000); focusManager.setFocused(true);
    await new Promise(done => { setTimeout(done, 20); });
  });
  const read = m.reads.length;
  m.rows = [];
  await away(4);
  expect(m.reads).toHaveLength(read);
  await away(180);
  expect(m.reads.length).toBeGreaterThan(read);
  expect(result.current.stays.get('k1')).toBeNull();
});

it('hồ sơ đang mở cũng đổi theo khi khách dời phòng: trang mở lâu, hoặc quay lại sau khi tab bị ẩn', async () => {
  vi.useFakeTimers({ now: new Date('2026-12-28T05:00:00Z'), toFake: ['Date', 'setInterval', 'clearInterval'] });
  const conv = chat('a', 'k1'), shown = () => result.current.data?.room?.name;
  m.rows = [{ contracts: rent('hd-1', '2026-03-01', '302') }];
  const { result } = renderHook(() => useZaloCrmSummary(conv), { wrapper: wrapper() });
  await vi.waitFor(() => expect(shown()).toBe('302'), { interval: 0 });
  m.rows = [{ contracts: rent('hd-2', '2026-12-28', '405') }];
  act(() => { vi.advanceTimersByTime(10 * 60_000); });
  await vi.waitFor(() => expect(shown()).toBe('405'), { interval: 0 });
  m.rows = [{ contracts: rent('hd-3', '2026-12-28', '501') }];
  act(() => { focusManager.setFocused(false); vi.advanceTimersByTime(4 * 60_000); focusManager.setFocused(true); });
  await vi.waitFor(() => expect(shown()).toBe('501'), { interval: 0 });
});

it('mở hồ sơ thấy phòng và hợp đồng đang ở, dù cuộc chat không lưu mã phòng hay đang lưu mã của lần thuê trước', async () => {
  m.stored = { customer: { id: 'k1', full_name: 'Khách mẫu', phone: '' }, contract: { id: 'hd-cu', status: 'TERMINATED' }, room: { id: 'p-cu', name: '101' } };
  m.rows = [{ contracts: rent('hd-1', '2026-03-01', '302') }];
  const { result } = renderHook(() => useZaloCrmSummary(chat('a', 'k1')), { wrapper: wrapper() });
  await waitFor(() => expect(result.current.data).toBeTruthy());
  expect(m.asked).toHaveBeenCalledWith('zalo_get_crm_summary', { p_conversation_id: 'a' });
  expect(result.current.data).toMatchObject({
    customer: { full_name: 'Khách mẫu' }, contract: { id: 'hd-1', status: 'ACTIVE' }, room: { name: '302', floor: 3, building_name: '32PVC' },
    stay: { contractId: 'hd-1', room: '302', building: '32PVC' },
  });
});

it('người chưa được mở hồ sơ cư dân thì không có tên khách, nhưng vẫn thấy phòng và hợp đồng', async () => {
  m.rows = [{ contracts: rent('hd-1', '2026-03-01', '302') }];
  const { result } = renderHook(() => useZaloCrmSummary(chat('a', 'k1')), { wrapper: wrapper() });
  await waitFor(() => expect(result.current.data).toBeTruthy());
  expect(result.current.data).toMatchObject({ contract: { id: 'hd-1' }, room: { name: '302' }, stay: { room: '302' } });
  expect(result.current.data?.customer).toBeUndefined();
});

it('đổi rồi tháo hồ sơ thì không còn thấy tên và số của người trước', async () => {
  m.stored = { customer: { id: 'k1', full_name: 'Người trước', phone: '0900000000' } };
  const { result, rerender } = renderHook(({ conv }) => useZaloCrmSummary(conv), { wrapper: wrapper(), initialProps: { conv: chat('a', 'k1') } });
  await waitFor(() => expect(result.current.data?.customer?.full_name).toBe('Người trước'));
  expect(result.current.data?.stay).toBeUndefined(); // khách không còn hợp đồng nào
  rerender({ conv: chat('a', 'k2') }); expect(result.current.data).toBeUndefined();
  await waitFor(() => expect(result.current.data).toBeTruthy());
  const asked = m.reads.length;
  rerender({ conv: chat('a') }); expect(result.current.data).toBeUndefined();
  expect(m.reads.length).toBe(asked);
});
