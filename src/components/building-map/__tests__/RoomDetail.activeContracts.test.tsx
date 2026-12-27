// @vitest-environment jsdom
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useRoomsWithActiveContracts } from '@/hooks/useRoomsWithContracts';
import { getRoomDisplayStatus } from '@/lib/roomStatus';
import { RoomDetailDialog } from '../RoomDetailDialog';

const fixture = vi.hoisted(() => ({ replacement: false }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/hooks/useRooms', () => ({
  useRoom: () => ({
    data: { id: 'room', name: 'Phòng thử', building: { name: 'Toà thử' }, rent_price: 0, status: 'AVAILABLE' },
    status: 'success', fetchStatus: 'idle', isLoading: false, isError: false, error: null, refetch: vi.fn(),
  }),
}));
vi.mock('@/components/rooms/RoomTurnoverPanel', () => ({ RoomTurnoverPanel: () => null }));
vi.mock('@/components/contracts/ContractFormDialog', () => ({ ContractFormDialog: () => null }));
vi.mock('@/components/deposits/RoomReservationPanel', () => ({ RoomReservationPanel: () => null }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  from(table: string) {
    const common = { status: 'ACTIVE', start_date: '2026-01-01', end_date: '2099-12-31', rent_price: 1000 };
    const old = { ...common, id: 'old', contract_number: 'HĐ đã huỷ', deleted_at: '2026-01-02' };
    const next = { ...common, id: 'next', contract_number: 'HĐ mới', deleted_at: null };
    let contracts = fixture.replacement ? [old, next] : [old];
    const query = {
      select: () => query, eq: () => query, in: () => query, order: () => query, limit: () => query,
      is(column: string, value: unknown) {
        if (column === (table === 'rooms' ? 'contracts.deleted_at' : 'deleted_at') && value === null) {
          contracts = contracts.filter(row => row.deleted_at === null);
        }
        return query;
      },
      async range(from: number) {
        // contracts!inner chỉ trả phòng có ít nhất một hợp đồng thoả lọc.
        return { data: from === 0 && contracts.length ? [{ id: 'room', status: 'AVAILABLE', contracts }] : [], error: null };
      },
      async maybeSingle() {
        if (table === 'invoices') return { data: null, error: null };
        if (contracts.length > 1) return { data: null, error: { code: 'PGRST116' } };
        return { data: contracts[0] ?? null, error: null };
      },
    };
    return query;
  },
} }));

afterEach(cleanup);
it.each([false, true])('phòng sau huỷ hợp đồng lập nhầm, đã lập lại = %s', async replacement => {
  fixture.replacement = replacement;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useRoomsWithActiveContracts(), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const active = result.current.data?.[0]?.activeContract;
  expect(active?.id).toBe(replacement ? 'next' : undefined);
  expect(getRoomDisplayStatus('AVAILABLE', active?.end_date)).toBe(replacement ? 'OCCUPIED' : 'AVAILABLE');
  if (!replacement) expect(getRoomDisplayStatus('RESERVED', active?.end_date)).toBe('RESERVED');

  render(<RoomDetailDialog open onOpenChange={vi.fn()} roomId="room" />, { wrapper });
  if (replacement) {
    expect(await screen.findByText('HĐ mới')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tạo hợp đồng' })).toBeNull();
  } else {
    expect(await screen.findByText('Căn hộ chưa có hợp đồng')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tạo hợp đồng' })).toBeTruthy();
  }
  expect(screen.queryByText('HĐ đã huỷ')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});
