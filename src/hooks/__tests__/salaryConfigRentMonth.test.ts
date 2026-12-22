import { beforeEach, describe, expect, it, vi } from 'vitest';
// Đọc và lưu lựa chọn "lương trừ tiền phòng tháng nào" của cấu hình quản lý hưởng lương.
const h = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], writes: [] as { kind: string; values: Record<string, unknown> }[] }));
vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: unknown) => options, useMutation: (options: unknown) => options, useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org' }) }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'owner' }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => {
  let data: unknown = table === 'manager_salary_config' ? h.rows : [];
  const builder: Record<string, unknown> = {};
  for (const method of ['select', 'order', 'in', 'eq', 'single']) builder[method] = () => builder;
  for (const kind of ['update', 'insert']) builder[kind] = (values: Record<string, unknown>) => { h.writes.push({ kind, values }); data = { id: 'c1' }; return builder; };
  builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve);
  return builder;
} } }));
import { useSalaryConfigList, useSaveManagerConfig, type ManagerConfigRow, type SaveManagerConfigInput } from '../useSalaryConfig';

const useList = () => (useSalaryConfigList() as unknown as { queryFn: () => Promise<ManagerConfigRow[]> }).queryFn();
const useSave = (input: SaveManagerConfigInput) =>
  (useSaveManagerConfig() as unknown as { mutationFn: (input: SaveManagerConfigInput) => Promise<void> }).mutationFn(input);
const input = { base_salary: 100, default_room_rent: 0, role_title: 'Quản lý', room_id: 'room' };
beforeEach(() => { h.rows = []; h.writes = []; });

describe('tháng trừ tiền phòng trong cấu hình lương', () => {
  it.each([[0, 0], [1, 1], [undefined, 1]])('đọc %j từ máy chủ ra %j', async (stored, expected) => {
    h.rows = [{ id: 'c1', staff_id: 's', rent_month_offset: stored }];
    expect((await useList())[0].rent_month_offset).toBe(expected);
  });
  it.each([0, 1] as const)('sửa và thêm đều ghi đúng lựa chọn %s', async (offset) => {
    await useSave({ ...input, id: 'c1', rent_month_offset: offset });
    await useSave({ ...input, staff_id: 's', rent_month_offset: offset });
    expect(h.writes.map(w => [w.kind, w.values.rent_month_offset])).toEqual([['update', offset], ['insert', offset]]);
  });
});
