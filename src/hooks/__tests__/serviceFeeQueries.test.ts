import { expect, it, vi } from 'vitest';
const io = vi.hoisted(() => ({ select: vi.fn() }));
vi.mock('@tanstack/react-query', async original => ({ ...await original<typeof import('@tanstack/react-query')>(), useQuery: (options: unknown) => options }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => ({ select: io.select }) } }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'actor' }) }));
import { useBuildingServices } from '../useBuildingServices';
import { useContract, useContracts } from '../useContracts';
import { fetchExcelInvoiceSource } from '../invoices/useExcelInvoiceData';

const run = (options: unknown) => (options as { queryFn: () => Promise<unknown> }).queryFn();
it.each([
  ['giá toà', () => run(useBuildingServices('building'))],
  ['bảng cả toà', () => fetchExcelInvoiceSource('building')],
  ['chi tiết hợp đồng', () => run(useContract('contract'))],
  ['danh sách hợp đồng', () => run(useContracts({ statuses: ['ACTIVE'] }))],
] as const)('%s đọc fee_type ngay trong quan hệ dịch vụ', async (_name, query) => {
  // Chụp câu select thật ở ranh giới SDK, dừng trước khi gửi.
  io.select.mockReset().mockImplementation(() => { throw new Error('đã lấy select'); });
  await expect(query()).rejects.toThrow('đã lấy select');
  expect(io.select.mock.calls[0][0]).toMatch(/service:services[^(]*\([^)]*\bfee_type\b/);
});

it('chi tiết hợp đồng giữ cả phòng và toà đã xoá để quyết định có được đọc tiền dư', async () => {
  const deleted_at = '2026-12-01T00:00:00Z';
  const contract = {
    id: 'contract', deleted_at: null, organization_id: 'org',
    room: { id: 'room', building_id: 'building', deleted_at,
      building: { id: 'building', organization_id: 'org', deleted_at } },
  };
  const single = vi.fn().mockResolvedValue({ data: contract, error: null });
  const eq = vi.fn().mockReturnValue({ single });
  io.select.mockReset().mockReturnValue({ eq });
  await expect(run(useContract(contract.id))).resolves.toEqual(contract);
  expect(eq).toHaveBeenCalledWith('id', contract.id);

  // Đọc cờ xoá ở đúng cấp. Dùng !inner hay lọc quan hệ sẽ làm mất lịch sử.
  const select = String(io.select.mock.calls[0][0]).replace(/\s/g, '');
  const join = /(?:^|,)room:rooms!contracts_room_id_fkey\(([^()]*)\bbuilding:buildings!rooms_building_id_fkey\(([^()]*)\)([^()]*)\)/.exec(select);
  if (!join) throw new Error('Cần quan hệ phòng và toà lồng nhau, không dùng !inner');
  const [, before, building, after] = join;
  expect([...before.split(','), ...after.split(',')]).toEqual(expect.arrayContaining(['id', 'building_id', 'deleted_at']));
  expect(building.split(',')).toEqual(expect.arrayContaining(['id', 'deleted_at', 'organization_id']));
});
