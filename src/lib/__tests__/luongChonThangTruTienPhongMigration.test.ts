// @vitest-environment node
// Cách trừ tiền phòng vào lương: cột cấu hình, và trigger đóng băng cách trừ lúc chốt kỳ
// (supabase/migrations/20261222053251_luong_chon_thang_tru_tien_phong.sql). Bảng là bản tối thiểu, số là số giả.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const db = new PGlite();
const migration = readFileSync("supabase/migrations/20261222053251_luong_chon_thang_tru_tien_phong.sql", "utf8");
const ORG = "0a000000-0000-4000-8000-000000000001";
const ORG2 = "0a000000-0000-4000-8000-000000000002";
const A = "0b000000-0000-4000-8000-000000000001";
const PERIOD = "2026-11-01";

const setOffset = (offset: number) => db.query("update public.manager_salary_config set rent_month_offset = $1 where staff_id = $2", [offset, A]);
const lock = () => db.query(
  `insert into public.salary_monthly(staff_id, organization_id, period_month, status, room_rent) values ($1, $2, $3, 'LOCKED', 100)
   on conflict (staff_id, period_month) do update set status = 'LOCKED', room_rent = excluded.room_rent`, [A, ORG, PERIOD]);
const frozen = async () =>
  (await db.query<{ o: number | null }>("select rent_month_offset o from public.salary_monthly where staff_id = $1 and period_month = $2", [A, PERIOD])).rows[0].o;

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create schema app_private;
    create table public.manager_salary_config(id uuid primary key default gen_random_uuid(), staff_id uuid not null, organization_id uuid not null,
      is_active boolean not null default true, effective_from date not null default '2025-01-01', effective_to date, created_at timestamptz not null default now());
    create table public.salary_monthly(id uuid primary key default gen_random_uuid(), staff_id uuid not null, organization_id uuid, period_month date not null,
      status text not null default 'DRAFT', room_rent numeric not null default 0, paid numeric not null default 0, unique (staff_id, period_month));
    insert into public.manager_salary_config(staff_id, organization_id) values ('${A}', '${ORG}');
    insert into public.salary_monthly(staff_id, organization_id, period_month, status) values ('${A}', '${ORG}', '2026-05-01', 'LOCKED');
  `);
  await db.exec(migration);
  await db.exec(migration); // lane chạy hai lượt
}, 60_000);
afterAll(() => db.close());
beforeEach(async () => {
  await db.query("delete from public.salary_monthly where period_month = $1", [PERIOD]);
  await db.exec(`delete from public.manager_salary_config; insert into public.manager_salary_config(staff_id, organization_id) values ('${A}', '${ORG}')`);
});

describe("cột cấu hình", () => {
  it("cấu hình đang có giữ cách cũ (tháng kế); kỳ đã chốt từ trước không bị ghi", async () => {
    expect((await db.query("select rent_month_offset o from public.manager_salary_config")).rows).toEqual([{ o: 1 }]);
    expect((await db.query("select rent_month_offset o from public.salary_monthly where period_month = '2026-05-01'")).rows).toEqual([{ o: null }]);
  });
  it.each([2, -1])("từ chối giá trị %s", async (value) => {
    await expect(setOffset(value)).rejects.toThrow(/rent_month_offset_check/);
  });
});

describe("đóng băng lúc chốt", () => {
  it.each([0, 1])("chốt thẳng (INSERT) chép cách trừ %s của cấu hình", async (offset) => {
    await setOffset(offset);
    await lock();
    expect(await frozen()).toBe(offset);
  });
  it("nháp để trống; chuyển sang chốt mới chép; đổi cấu hình, trả lương và chốt đè không làm nó đổi", async () => {
    await db.query("insert into public.salary_monthly(staff_id, organization_id, period_month) values ($1, $2, $3)", [A, ORG, PERIOD]);
    expect(await frozen()).toBeNull();
    await setOffset(0);
    await lock();
    expect(await frozen()).toBe(0);
    await setOffset(1);
    await db.query("update public.salary_monthly set paid = 50 where staff_id = $1 and period_month = $2", [A, PERIOD]);
    expect(await frozen()).toBe(0);
    await lock();
    expect(await frozen()).toBe(0);
  });
  it("mở chốt xoá dấu; chốt lại lấy cấu hình hiện hành", async () => {
    await lock();
    await db.query("update public.salary_monthly set status = 'DRAFT' where staff_id = $1 and period_month = $2", [A, PERIOD]);
    expect(await frozen()).toBeNull();
    await setOffset(0);
    await lock();
    expect(await frozen()).toBe(0);
  });
  it("không lấy cấu hình của công ty khác, đã tắt hoặc hết hiệu lực", async () => {
    await db.exec(`delete from public.manager_salary_config;
      insert into public.manager_salary_config(staff_id, organization_id, is_active, effective_to, rent_month_offset, created_at) values
        ('${A}', '${ORG2}', true, null, 0, '2025-01-01'), ('${A}', '${ORG}', false, null, 0, '2025-01-02'),
        ('${A}', '${ORG}', true, '2026-10-31', 0, '2025-01-03'), ('${A}', '${ORG}', true, null, 1, '2025-01-04')`);
    await lock();
    expect(await frozen()).toBe(1);
  });
});
