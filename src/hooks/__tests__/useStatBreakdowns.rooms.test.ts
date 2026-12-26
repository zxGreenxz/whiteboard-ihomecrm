import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useChangeBreakdown, useDepositBreakdown } from '../useStatBreakdowns';

const { rpc, from } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => options }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc, from } }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'user' }) }));
const read = (hook: unknown) => (hook as { queryFn: () => Promise<unknown> }).queryFn();
beforeEach(() => { rpc.mockReset(); from.mockReset(); });

describe('Chi tiết thống kê khi lọc phòng', () => {
  it('tiền thối lọc đúng từng ID, không gộp theo tên và không đếm trùng', async () => {
    rpc.mockImplementation(async (_, { p_room_id }) => ({
      data: [{ room_name: '101', building_name: 'Trùng tên', change_amount: p_room_id === 'a' ? 12 : 23 }],
      error: null,
    }));
    const result = await read(useChangeBreakdown({ room_ids: ['a', 'b', 'a'], room_id: 'c', status: 'CANCELLED' }));
    expect(result).toMatchObject([{ change_amount: 12 }, { change_amount: 23 }]);
    expect(rpc.mock.calls.map(([, args]) => [args.p_room_id, args.p_status])).toEqual([
      ['a', 'CANCELLED'], ['b', 'CANCELLED'],
    ]);
  });

  it('không cộng thiếu khi một phòng lỗi', async () => {
    rpc.mockResolvedValueOnce({ data: [], error: null }).mockResolvedValueOnce({ data: null, error: { code: '42501' } });
    await expect(read(useChangeBreakdown({ room_ids: ['a', 'b'] }))).rejects.toMatchObject({ code: '42501' });
  });

  it('trên 20 phòng chỉ gọi một RPC tiền thối, đúng cặp toà và phòng, giữ bộ lọc toà', async () => {
    const rooms = Array.from({ length: 21 }, (_, i) => ({
      id: String(i), name: i === 1 ? '102' : '101', building_id: 'b' + i, building: { name: 'Toà ' + i },
    }));
    from.mockReturnValue({ select: () => ({ in: async () => ({ data: rooms, error: null }) }) });
    const filter = vi.fn().mockResolvedValue({ data: [
      { building_name: 'Toà 0', room_name: '101', change_amount: 12 },
      { building_name: 'Toà 0', room_name: '102', change_amount: 34 },
      { building_name: 'Toà 1', room_name: '102', change_amount: 56 },
    ], error: null });
    rpc.mockReturnValue({ in: filter });
    const result = await read(useChangeBreakdown({ room_ids: rooms.map(r => r.id), building_ids: ['b0', 'b1'] }));
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith('get_change_breakdown_v2', expect.objectContaining({
      p_building_ids: ['b0', 'b1'], p_room_id: undefined,
    }));
    expect(filter).toHaveBeenCalledWith('room_name', ['101', '102']);
    expect(result).toMatchObject([{ change_amount: 12 }, { change_amount: 56 }]);
  });

  it('thiếu tên phòng thì báo lỗi, không tải nhầm tiền thối cả công ty', async () => {
    from.mockReturnValue({ select: () => ({ in: async () => ({ data: [], error: null }) }) });
    await expect(read(useChangeBreakdown({ room_ids: Array.from({ length: 21 }, (_, i) => String(i)) })))
      .rejects.toThrow('Chưa đọc đủ');
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([useChangeBreakdown, useDepositBreakdown])('khoá cache ổn định theo tập phòng', hook => {
    const key = (ids: string[]) => (hook({ room_ids: ids }) as unknown as { queryKey: unknown }).queryKey;
    expect(key(['b', 'a', 'b'])).toEqual(key(['a', 'b']));
    expect(key(['a', 'b'])).not.toEqual(key(['a', 'c']));
  });

  it('trên 50 phòng chỉ gọi một RPC cọc theo toà, lọc ID tại web', async () => {
    const rooms = Array.from({ length: 101 }, (_, i) => ({
      id: String(i), name: '101', building_id: 'b' + i, building: { name: 'Toà ' + i },
    }));
    const lookup = vi.fn(async (_, ids: string[]) => ({
      data: rooms.filter(r => ids.includes(r.id)), error: null,
    }));
    from.mockReturnValue({ select: () => ({ in: lookup }) });
    rpc.mockResolvedValue({ data: [{ room_id: '1', amount: 31 }, { room_id: 'other', amount: 52 }], error: null });
    const result = await read(useDepositBreakdown({ room_ids: rooms.map(r => r.id) }));
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc.mock.calls[0]?.[1].p_building_ids).toHaveLength(101);
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject([{ room_id: '1', amount: 31 }]);
  });

  it('cọc lọc theo ID ngay trong truy vấn trả danh sách, giữ tháng đã chọn', async () => {
    const filter = vi.fn().mockResolvedValue({ data: [{ room_id: 'a', amount: 31 }, { room_id: 'b', amount: 52 }], error: null });
    rpc.mockReturnValue({ in: filter });
    const result = await read(useDepositBreakdown({ room_ids: ['a', 'b'], room_id: 'c', billing_month: '2026-12' }));
    expect(rpc).toHaveBeenCalledWith('get_deposit_breakdown_v2', expect.objectContaining({
      p_room_id: undefined, p_billing_month: '2026-12',
    }));
    expect(filter).toHaveBeenCalledWith('room_id', ['a', 'b']);
    expect(result).toMatchObject([{ amount: 31 }, { amount: 52 }]);
  });

  it.each([useChangeBreakdown, useDepositBreakdown])('một phòng và bỏ lọc dùng một RPC mỗi lần', async hook => {
    rpc.mockResolvedValue({ data: [], error: null });
    await read(hook({ room_ids: ['a'] }));
    await read(hook({ room_ids: [] }));
    expect(rpc.mock.calls.map(([, args]) => args.p_room_id)).toEqual(['a', undefined]);
  });
});
