// @vitest-environment node
// Cách trừ tiền phòng vào lương: cột cấu hình, và trigger đóng băng cách trừ lúc chốt hoặc trả kỳ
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
const V1 = "0c000000-0000-4000-8000-000000000001";
const V2 = "0c000000-0000-4000-8000-000000000002";

const setOffset = (offset: number) => db.query("update public.manager_salary_config set rent_month_offset = $1 where staff_id = $2", [offset, A]);
const lock = () => db.query(
  `insert into public.salary_monthly(staff_id, organization_id, period_month, status, room_rent) values ($1, $2, $3, 'LOCKED', 100)
   on conflict (staff_id, period_month) do update set status = 'LOCKED', room_rent = excluded.room_rent`, [A, ORG, PERIOD]);
// Lập phiếu chi lương: như rent_support_salary_payout_before_v1. Duyệt/bỏ duyệt: như accrue_salary_paid_on_approve.
const payout = (voucher: string) => db.query(
  `insert into public.salary_monthly(staff_id, organization_id, period_month, payout_voucher_id) values ($1, $2, $3, $4)
   on conflict (staff_id, period_month) do update set payout_voucher_id = excluded.payout_voucher_id`, [A, ORG, PERIOD, voucher]);
const setPaid = (paid: number) => db.query("update public.salary_monthly set paid = $1 where staff_id = $2 and period_month = $3", [paid, A, PERIOD]);
const setStatus = (status: string) => db.query("update public.salary_monthly set status = $1 where staff_id = $2 and period_month = $3", [status, A, PERIOD]);
const frozen = async () =>
  (await db.query<{ o: number | null }>("select rent_month_offset o from public.salary_monthly where staff_id = $1 and period_month = $2", [A, PERIOD])).rows[0].o;

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create schema app_private;
    create table public.manager_salary_config(id uuid primary key default gen_random_uuid(), staff_id uuid not null, organization_id uuid not null,
      is_active boolean not null default true, effective_from date not null default '2025-01-01', effective_to date, created_at timestamptz not null default now());
    create table public.salary_monthly(id uuid primary key default gen_random_uuid(), staff_id uuid not null, organization_id uuid, period_month date not null,
      status text not null default 'DRAFT', room_rent numeric not null default 0, paid numeric not null default 0, payout_voucher_id uuid,
      unique (staff_id, period_month));
    create function public._autofill_org_salary() returns trigger language plpgsql as $$ begin
      if new.organization_id is null then select organization_id into new.organization_id from public.manager_salary_config where staff_id = new.staff_id limit 1; end if;
      return new; end $$;
    create trigger trg_autofill_org_salary before insert on public.salary_monthly for each row execute function public._autofill_org_salary();
    insert into public.manager_salary_config(staff_id, organization_id) values ('${A}', '${ORG}');
    insert into public.salary_monthly(staff_id, organization_id, period_month, status) values ('${A}', '${ORG}', '2026-05-01', 'LOCKED');
    insert into public.salary_monthly(staff_id, organization_id, period_month, paid) values ('${A}', '${ORG}', '2026-10-01', 50);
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
  it("cấu hình đang có giữ cách cũ (tháng kế); kỳ đã chốt, đã trả từ trước không bị ghi, kể cả khi trả thêm", async () => {
    expect((await db.query("select rent_month_offset o from public.manager_salary_config")).rows).toEqual([{ o: 1 }]);
    await setOffset(0);
    await db.query("update public.salary_monthly set paid = 60, payout_voucher_id = $1 where period_month = '2026-10-01'", [V1]);
    await db.query("update public.salary_monthly set status = 'LOCKED' where period_month = '2026-10-01'");
    expect((await db.query("select rent_month_offset o from public.salary_monthly where period_month < $1 order by period_month", [PERIOD])).rows)
      .toEqual([{ o: null }, { o: null }]);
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
  it("đường ghi cũ không gửi công ty: chạy sau trigger tự điền công ty nên vẫn chép đúng", async () => {
    await setOffset(0);
    await db.query("insert into public.salary_monthly(staff_id, period_month, status) values ($1, $2, 'LOCKED')", [A, PERIOD]);
    expect(await frozen()).toBe(0);
  });
  it("nháp để trống; chuyển sang chốt mới chép; đổi cấu hình, trả lương và chốt đè không làm nó đổi", async () => {
    await db.query("insert into public.salary_monthly(staff_id, organization_id, period_month) values ($1, $2, $3)", [A, ORG, PERIOD]);
    expect(await frozen()).toBeNull();
    await setOffset(0);
    await lock();
    expect(await frozen()).toBe(0);
    await setOffset(1);
    await setPaid(50);
    expect(await frozen()).toBe(0);
    await lock();
    expect(await frozen()).toBe(0);
  });
  it("mở chốt khi chưa trả xoá dấu; chốt lại lấy cấu hình hiện hành", async () => {
    await lock();
    await setStatus("DRAFT");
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

describe("đóng băng lúc trả khi kỳ chưa chốt", () => {
  it("lập phiếu chi thì chép; đổi cấu hình rồi duyệt, trả tiếp lần hai, chốt và mở chốt đều giữ", async () => {
    await setOffset(0);
    await payout(V1);
    expect(await frozen()).toBe(0);
    await setOffset(1);
    await setPaid(50);
    expect(await frozen()).toBe(0);
    await payout(V2);
    expect(await frozen()).toBe(0);
    await setStatus("LOCKED");
    await setStatus("DRAFT");
    expect(await frozen()).toBe(0);
  });
  it("phiếu chi bị huỷ khi chưa ra tiền: lập phiếu mới hoặc chốt thì lấy cấu hình hiện hành", async () => {
    await payout(V1);
    await setOffset(0);
    await payout(V2);
    expect(await frozen()).toBe(0);
    await setOffset(1);
    await setStatus("LOCKED");
    expect(await frozen()).toBe(1);
  });
});
