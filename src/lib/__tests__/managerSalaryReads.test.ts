import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ tables: {} as Record<string, unknown>, calls: [] as string[], cap: 1000 }));
// Máy chủ giả LỌC THẬT theo từng điều kiện, để kết quả gộp so được với kết quả hỏi riêng.
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => {
  const keep: ((row: Row) => boolean)[] = [];
  const text = (row: Row, column: string) => String(row[column]);
  const builder: Row = {
    select: () => builder, order: () => builder,
    eq: (c: string, v: unknown) => { keep.push((row) => row[c] === v); return builder; },
    in: (c: string, v: string[]) => { keep.push((row) => v.includes(text(row, c))); return builder; },
    lte: (c: string, v: string) => { keep.push((row) => text(row, c) <= v); return builder; },
    gte: (c: string, v: string) => { keep.push((row) => text(row, c) >= v); return builder; },
    then: (resolve: (value: unknown) => unknown) => {
      h.calls.push(table);
      const source = h.tables[table];
      if (source instanceof Error) return Promise.resolve({ data: null, error: source }).then(resolve);
      if (!Array.isArray(source)) return Promise.resolve({ data: source, error: null }).then(resolve);
      const rows = (source as Row[]).filter((row) => keep.every((test) => test(row)));
      return Promise.resolve({ data: rows.slice(0, h.cap), error: null, count: rows.length }).then(resolve);
    },
  };
  return builder;
} } }));

import { readSalaryConfigs, readSalaryMonths, readSalarySnapshots, readSalaryStaffNames } from '../managerSalaryReads';

const months = ['2026-10-01', '2026-11-01', '2026-12-01'];
beforeEach(() => {
  h.calls = []; h.cap = 1000;
  h.tables = {
    manager_salary_config: [
      { staff_id: 'a', is_active: true, effective_from: '2026-01-01' }, { staff_id: 'b', is_active: true, effective_from: '2026-11-01' },
      { staff_id: 'c', is_active: true, effective_from: '2026-12-01' }, { staff_id: 'd', is_active: false, effective_from: '2026-01-01' },
    ],
    profiles: ['a', 'b', 'c', 'd'].map((id) => ({ id, full_name: `Tên ${id}` })),
    salary_monthly: ['a', 'b', 'c'].flatMap((staff_id) => ['2026-05-01', '2026-08-01', ...months].map((period_month) => ({ id: `${staff_id}|${period_month}`, staff_id, period_month, salary_adjustments: [] }))),
    salary_work_ledger_snapshot: ['a|2026-10-01', 'a|2026-11-01', 'b|2026-11-01'].flatMap((salary_monthly_id) => [1, 2, 3].map((n) => ({ salary_monthly_id, n }))),
  };
});

/** Hỏi lần lượt (mỗi yêu cầu một lệnh) rồi hỏi cùng lúc: kết quả từng kỳ phải y hệt, số lệnh còn một. */
async function sameButOneCall<Req>(read: (req: Req) => Promise<unknown>, reqs: Req[]) {
  const alone: unknown[] = [];
  for (const req of reqs) alone.push(await read(req));
  const before = h.calls.length;
  const together = await Promise.all(reqs.map((req) => read(req)));
  expect(together).toEqual(alone);
  return { before, after: h.calls.length - before, together };
}

describe('nguồn lương của ba kỳ hỏi một lượt', () => {
  it('cấu hình: mỗi kỳ chỉ nhận người đã có hiệu lực ở kỳ đó', async () => {
    const { before, after, together } = await sameButOneCall(readSalaryConfigs, months.map((start) => ({ start })));
    expect([before, after]).toEqual([3, 1]);
    expect(together.map((rows) => (rows as Row[]).map((row) => row.staff_id))).toEqual([['a'], ['a', 'b'], ['a', 'b', 'c']]);
  });
  it('tên nhân viên', async () => {
    expect(await sameButOneCall(readSalaryStaffNames, [{ staffIds: ['a'] }, { staffIds: ['a', 'b'] }, { staffIds: ['a', 'b', 'c'] }])).toMatchObject({ before: 3, after: 1 });
  });
  it('bảng lương tháng: kỳ đang xem đọc sáu tháng, kỳ trước chỉ đọc tháng của nó', async () => {
    const { before, after, together } = await sameButOneCall(readSalaryMonths, [
      { staffIds: ['a'], from: months[0], to: months[0] }, { staffIds: ['a', 'b'], from: months[1], to: months[1] },
      { staffIds: ['a', 'b', 'c'], from: '2026-07-01', to: months[2] },
    ]);
    expect([before, after]).toEqual([3, 1]);
    expect(together.map((rows) => (rows as Row[]).length)).toEqual([1, 2, 12]);
  });
  it('bảng kê đã chốt: kỳ chưa chốt nhận rỗng và không hỏi', async () => {
    const reqs = [{ monthlyIds: ['a|2026-10-01'] }, { monthlyIds: ['a|2026-11-01', 'b|2026-11-01'] }, { monthlyIds: [] }];
    const { before, after, together } = await sameButOneCall(readSalarySnapshots, reqs);
    expect([before, after]).toEqual([2, 1]);
    expect(together.map((rows) => (rows as Row[]).length)).toEqual([3, 6, 0]);
  });
  it('bảng kê chạm trần số dòng: hỏi lại từng kỳ, không kỳ nào mất dòng', async () => {
    h.cap = 6;
    const reqs = [{ monthlyIds: ['a|2026-10-01'] }, { monthlyIds: ['a|2026-11-01', 'b|2026-11-01'] }, { monthlyIds: [] }];
    const { after, together } = await sameButOneCall(readSalarySnapshots, reqs);
    expect(after).toBe(3);
    expect(together.map((rows) => (rows as Row[]).length)).toEqual([3, 6, 0]);
  });
  it.each([
    ['cấu hình', readSalaryConfigs as (req: never) => Promise<unknown>, 'manager_salary_config', months.map((start) => ({ start }))],
    ['bảng lương tháng', readSalaryMonths as (req: never) => Promise<unknown>, 'salary_monthly', months.map((from) => ({ staffIds: ['a'], from, to: from }))],
    ['bảng kê', readSalarySnapshots as (req: never) => Promise<unknown>, 'salary_work_ledger_snapshot', months.map((m) => ({ monthlyIds: [`a|${m}`] }))],
  ])('%s: lỗi đọc báo cho mọi kỳ; câu trả lời thiếu giữ nguyên để nơi gọi từ chối', async (_name, read, table, reqs) => {
    h.tables[table] = new Error('mất mạng');
    const failed = await Promise.allSettled(reqs.map((req) => read(req as never)));
    expect(failed.map((one) => one.status)).toEqual(['rejected', 'rejected', 'rejected']);
    h.tables[table] = null;
    expect(await Promise.all(reqs.map((req) => read(req as never)))).toEqual([null, null, null]);
  });
});
