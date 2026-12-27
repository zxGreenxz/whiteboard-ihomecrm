import { expect, it, vi } from 'vitest';
import { readLatestApprovedReading } from './service';

const query = vi.hoisted(() => ({
  select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
  or: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn(),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => query } }));
vi.mock('@/lib/storage', () => ({ uploadFileDetailed: vi.fn() }));

it('chỉ gợi ý số được duyệt đến hết ngày khách trả, lọc trước khi lấy bản mới nhất', async () => {
  query.limit.mockResolvedValue({ data: [{ id: 'r1', reading_date: '2026-09-30', created_at: '2026-09-30T02:00:00Z', current_reading: 1200 }], error: null });
  const contract = '00000000-0000-4000-8000-000000000006';
  expect(await readLatestApprovedReading('00000000-0000-4000-8000-000000000005', '2026-10-03', contract))
    .toEqual({ readingDate: '2026-09-30', value: 1200 });
  // Cùng ngày cuối kỳ 31/10, giữ lần ghi ngày 01/10 và loại lần ghi sau ngày 03/10.
  expect(query.or).toHaveBeenCalledWith(
    `reading_date.lte.2026-10-03,and(created_at.lt.2026-10-04T00:00:00+07:00,or(contract_id.is.null,contract_id.eq.${contract}))`);
  expect(query.or).toHaveBeenCalledBefore(query.limit);
  expect(query.eq).toHaveBeenCalledWith('status', 'APPROVED');
  expect(query.is).toHaveBeenCalledWith('deleted_at', null);
});

it('khách mới trả phòng ngay lấy số chốt của khách trước trong tập chỉ số đã lọc', async () => {
  query.limit.mockResolvedValue({
    data: [
      { id: 'r1', reading_date: '2026-10-31', created_at: '2026-10-01T02:00:00Z', current_reading: 1200 },
      { id: 'r2', reading_date: '2026-10-03', created_at: '2026-10-03T03:00:00Z', current_reading: 1225 },
    ],
    error: null,
  });
  expect(await readLatestApprovedReading('00000000-0000-4000-8000-000000000005', '2026-10-04', '00000000-0000-4000-8000-000000000006'))
    .toEqual({ readingDate: '2026-10-03', value: 1225 });
  expect(query.limit).toHaveBeenLastCalledWith(50);
});
