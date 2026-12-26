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
