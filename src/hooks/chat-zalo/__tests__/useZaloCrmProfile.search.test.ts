// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

type Step = [string, ...unknown[]];
const m = vi.hoisted(() => ({ reads: [] as { table: string; steps: Step[] }[], rows: {} as Record<string, { data: unknown; error: unknown }> }));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => options, useMutation: (options: unknown) => options, useQueryClient: () => ({}) }));
vi.mock('@/hooks/useZaloChat', () => ({ QK: { conversations: ['zalo', 'conversations'] } }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) => {
      const read = { table, steps: [] as Step[] };
      m.reads.push(read);
      const query: object = new Proxy({}, {
        get: (_target, step: string) => step === 'then'
          ? (done: (value: unknown) => void) => done(m.rows[table])
          : (...args: unknown[]) => { read.steps.push([step, ...args]); return query; },
      });
      return query;
    },
  },
}));
import { CUSTOMER_HITS, useSearchCustomers, type CustomerHit } from '../useZaloCrmProfile';

// useQuery ở trên trả nguyên phần khai báo, nên chạy thẳng được lượt đọc.
const search = (term: string) => {
  const { result } = renderHook(() => useSearchCustomers(term, 'org-a') as unknown as { queryFn: () => Promise<CustomerHit[]> });
  return result.current.queryFn();
};
const rent = (start_date: string, name: string, building = '32PVC', code: string | null = null) => ({ contracts: { start_date, rooms: { name, buildings: { name: building, code } } } });
const person = (id: string, more = {}) => ({ id, full_name: `Khách ${id}`, phone: null, status_v2: 'RENTING', contract_customers: [], ...more });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-28T05:00:00Z'), toFake: ['Date'] });
  m.reads.length = 0;
  m.rows = { customers: { data: [], error: null }, contracts: { data: [], error: null } };
});
afterEach(() => { vi.useRealTimers(); });

it('mỗi khách kèm phòng và tình trạng thuê; sắp dời phòng thì vẫn ghi phòng đang ở', async () => {
  m.rows.customers = { error: null, data: [
    person('dang-o', { contract_customers: [rent('2027-01-10', '405'), rent('2026-03-01', '302')] }),
    person('sap-vao', { contract_customers: [rent('2027-01-10', '104', '45/3 Trần Thái Tông', '45, 45TTT')] }),
    person('da-di', { status_v2: 'MOVED_OUT' }),
    person('chua-thue', { status_v2: 'WALK_IN' }),
    person('ngoai-quyen', { contract_customers: [{ contracts: { start_date: '2026-03-01', rooms: null } }] }),
  ] };
  const hits = await search('Khách');
  expect(hits.map(({ id, room, building, stay }) => [id, room, building, stay])).toEqual([
    ['dang-o', '302', '32PVC', 'here'], ['sap-vao', '104', '45TTT', 'soon'],
    ['da-di', undefined, null, 'left'], ['chua-thue', undefined, null, 'none'], ['ngoai-quyen', undefined, null, 'here'],
  ]);
});

it('tìm theo tên là một lượt đọc, đúng công ty, bỏ hồ sơ đã xoá, đọc dư một người để biết còn nữa', async () => {
  await search('Nguyễn An');
  expect(m.reads.map(read => read.table)).toEqual(['customers']);
  const steps = m.reads[0]!.steps;
  expect(steps).toContainEqual(['eq', 'organization_id', 'org-a']);
  expect(steps).toContainEqual(['is', 'deleted_at', null]);
  expect(steps).toContainEqual(['in', 'contract_customers.contracts.status', ['ACTIVE', 'EXTENDED']]);
  expect(steps).toContainEqual(['or', 'full_name.ilike.%Nguyễn An%,phone.ilike.%Nguyễn An%']);
  expect(steps).toContainEqual(['limit', CUSTOMER_HITS + 1]);
});

it('số gõ đủ thì so chín số cuối, khớp cả số lưu kiểu 09 lẫn 849', async () => {
  await search('+84 900 000 000');
  expect(m.reads[0]!.steps).toContainEqual(['or', 'full_name.ilike.%+84 900 000 000%,phone.ilike.%900000000%']);
});

it('gõ mã phòng và toà thì hỏi thêm theo phòng, người ở phòng đó đứng đầu và không lặp lại', async () => {
  m.rows.contracts = { error: null, data: [{
    start_date: '2026-03-01', rooms: { name: '302', buildings: { name: '32PVC', code: '32' } },
    contract_customers: [
      { customers: { id: 'a', full_name: 'Khách a', phone: null, deleted_at: null } },
      { customers: { id: 'xoa', full_name: 'Khách xoá', phone: null, deleted_at: '2026-04-01' } },
      { customers: null },
    ],
  }] };
  m.rows.customers = { error: null, data: [person('b'), person('a')] };
  const hits = await search('302 - 32PVC');
  expect(hits.map(hit => hit.id)).toEqual(['a', 'b']);
  expect(hits[0]).toMatchObject({ room: '302', building: '32PVC', stay: 'here' });
  const steps = m.reads.find(read => read.table === 'contracts')!.steps;
  expect(steps).toContainEqual(['eq', 'organization_id', 'org-a']);
  expect(steps).toContainEqual(['ilike', 'rooms.name', '%302%']);
  expect(steps).toContainEqual(['or', 'name.ilike.%32PVC%,code.ilike.%32PVC%', { referencedTable: 'rooms.buildings' }]);
});

const lease = (name: string, id = name, start_date = '2026-03-01') => ({
  start_date, rooms: { name, buildings: { name: '32PVC', code: '32' } }, contract_customers: [{ customers: { id, full_name: `Khách ${id}`, phone: null, deleted_at: null } }],
});
it('gõ mã toà thì xếp theo số phòng, người ở lâu nhất không bị rớt vì hợp đồng đã cũ', async () => {
  const rooms = Array.from({ length: 30 }, (_, at) => String(at + 101));
  // Máy chủ trả hợp đồng mới trước, nên phòng 101 ký sớm nhất nằm cuối.
  m.rows.contracts = { error: null, data: rooms.map((name, at) => lease(name, name, `2026-01-${String(at + 1).padStart(2, '0')}`)).reverse() };
  const hits = await search('32PVC');
  expect(hits).toHaveLength(CUSTOMER_HITS + 1);
  expect(hits.slice(0, 3).map(hit => hit.room)).toEqual(['101', '102', '103']);
});

it('đúng phòng đang gõ đứng đầu, dù phòng ghi có chữ P', async () => {
  m.rows.contracts = { error: null, data: [lease('1302'), lease('302A'), lease('P302')] };
  expect((await search('302')).map(hit => hit.room)).toEqual(['P302', '302A', '1302']);
});

it.each([
  ['madrid 5 950nk', '%madrid 5%', '950nk'], ['MB 80DS3', '%MB%', '80DS3'], ['P204 - 45/3 Trần Thái Tông', '%P204%', '45/3'],
  ['45/3 Trần Thái Tông P204', '%P204%', '45/3'], ['45/3 tran thai tong', null, '45/3'], ['P204 45TTT', '%P204%', '45TTT'],
])('phòng, toà đặt tên tự do vẫn tìm ra: «%s»', async (term, room, building) => {
  await search(term);
  const asked = m.reads.find(read => read.table === 'contracts')?.steps.filter(([step]) => step === 'ilike' || step === 'or');
  expect(asked).toEqual([
    ...(room ? [['ilike', 'rooms.name', room]] : []),
    ['or', `name.ilike.%${building}%,code.ilike.%${building}%`, { referencedTable: 'rooms.buildings' }],
  ]);
});

it.each(['Nguyễn An', '0900000000', '090 000 0000'])('tên người hay số máy thì không hỏi theo phòng: «%s»', async term => {
  await search(term);
  expect(m.reads.map(read => read.table)).toEqual(['customers']);
});

it('đọc lỗi ở lượt nào cũng báo lỗi, không trả về danh sách thiếu', async () => {
  m.rows.contracts = { data: null, error: new Error('mất mạng') };
  await expect(search('302')).rejects.toThrow('mất mạng');
  m.rows.customers = { data: null, error: null };
  await expect(search('Nguyễn An')).rejects.toThrow('Chưa tải đủ');
});
