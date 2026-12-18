// @vitest-environment node
// Bảng chụp lương tháng cũ + bài so giữ cách tính cũ (supabase/migrations/20261218092102_chup_luong_thang_cu_va_bai_so.sql).
// Hàm tính lương v5 (v5_month_money_for_user_v1 và bốn hàm nó gọi), v5_month_money_bulk, cổng quyền
// staff_day_viewer_org_v1 và ie_actor_is_company_owner_v1 là định nghĩa CUỐI CÙNG trong baseline + thư mục migration
// đứng trước file này (khuôn liveBeforeFix; md5 của chúng đã so khớp production ngày 18/12/2026). Phần còn lại
// (bảng lương, quyền xem lương, super admin) là bản giả tối thiểu. Mọi số tiền trong bài là số giả.
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const db = new PGlite();
const read = (path: string) => readFileSync(path, "utf8").replace(/\r/g, "");
const MIG_DIR = "supabase/migrations";
const FILE = "20261218092102_chup_luong_thang_cu_va_bai_so.sql";
const migration = read(join(MIG_DIR, FILE));
const SOURCES = [
  read("supabase/baseline/schema.sql"),
  ...readdirSync(MIG_DIR)
    .filter((f) => f.endsWith(".sql") && f < FILE)
    .sort()
    .map((f) => read(join(MIG_DIR, f))),
];
// Câu CREATE cuối cùng của hàm (đầu dòng) trong baseline + migration trước file này: từ đầu câu tới thẻ dollar đóng thân.
function liveBeforeFix(name: string) {
  const re = new RegExp(`^CREATE (OR REPLACE )?FUNCTION ${name.replace(/\./g, "\\.")}\\s*\\(`, "gim");
  let hit: { text: string; start: number } | null = null;
  for (const text of SOURCES) for (const m of text.matchAll(re)) hit = { text, start: m.index ?? 0 };
  if (!hit) throw Error(name);
  const tag = /\$[A-Za-z_]*\$/.exec(hit.text.slice(hit.start))?.[0];
  const open = tag ? hit.text.indexOf(tag, hit.start) : -1;
  const end = open < 0 || !tag ? -1 : hit.text.indexOf(tag, open + tag.length);
  if (!tag || end < 0) throw Error(name);
  return hit.text.slice(hit.start, end + tag.length).replace(/^CREATE FUNCTION/i, "CREATE OR REPLACE FUNCTION") + ";";
}

const ORG = "0a000000-0000-4000-8000-000000000001";
const ORG2 = "0a000000-0000-4000-8000-000000000002";
const OWNER = "0b000000-0000-4000-8000-000000000001"; // Chủ công ty ORG, có quyền xem lương
const A = "0b000000-0000-4000-8000-000000000002"; // quản lý A (ORG)
const B = "0b000000-0000-4000-8000-000000000003"; // quản lý B (ORG)
const C = "0b000000-0000-4000-8000-000000000004"; // quản lý C (ORG), chỉ có dòng salary_monthly
const OWNER2 = "0b000000-0000-4000-8000-000000000005"; // Chủ công ty ORG2
const D = "0b000000-0000-4000-8000-000000000006"; // quản lý ORG2
const NEWBIE = "0b000000-0000-4000-8000-000000000007"; // quản lý mới thêm sau khi chụp
const MONTH = "2026-07-01";
const NEXT = "2026-08-01";

async function as(uid: string | null) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [
    uid ? JSON.stringify({ sub: uid, role: "authenticated" }) : "",
  ]);
}
async function capture(org: string, month: string, note: string | null = null) {
  const { rows } = await db.query<{ r: Record<string, unknown> }>(
    "select app_private.salary_snapshot_capture_v1($1, $2, $3) as r",
    [org, month, note],
  );
  return rows[0].r;
}
async function diff(org: string, month: string) {
  const { rows } = await db.query<{ user_id: string; kind: string; changed_keys: string[] }>(
    "select user_id, kind, changed_keys from app_private.salary_snapshot_diff_v1($1, $2)",
    [org, month],
  );
  return rows;
}
async function money(user: string, month: string) {
  const { rows } = await db.query<{ r: Record<string, unknown> }>(
    "select app_private.v5_month_money_for_user_v1($1, $2) as r",
    [user, month],
  );
  return rows[0].r;
}
async function asAuthenticated<T>(uid: string, sql: string, params: unknown[] = []) {
  await as(uid);
  await db.exec("set role authenticated");
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.exec("reset role");
    await as(null);
  }
}
async function tick(user: string, day: string) {
  await db.query(
    "insert into public.salary_attendance_day(user_id, organization_id, work_date, status) values ($1, (select organization_id from public.organization_memberships where user_id = $1 limit 1), $2, 'ticked')",
    [user, day],
  );
}

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema app_private; create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
    create function auth.role() returns text language sql stable as $$
      select nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' $$;
    grant usage on schema auth to anon, authenticated, service_role;
    create function public.vn_local_date(timestamptz) returns date language sql stable
      as $$ select ($1 at time zone 'Asia/Ho_Chi_Minh')::date $$;

    create table public.organizations(id uuid primary key, is_demo boolean not null default false);
    create table public.organization_memberships(id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      user_id uuid not null, status text not null default 'ACTIVE', valid_from timestamptz, valid_to timestamptz);
    create table public.organization_roles(id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      name text, system_key text, status text default 'ACTIVE');
    create table public.role_bindings(id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      membership_id uuid not null, role_id uuid not null, valid_from timestamptz, valid_to timestamptz);
    create table public.super_admins(user_id uuid primary key);
    create function public.is_super_admin() returns boolean language sql stable security definer
      as $$ select exists (select 1 from public.super_admins where user_id = auth.uid()) $$;
    create function public.sandbox_org_ids() returns uuid[] language sql stable
      as $$ select array['0c000000-0000-4000-8000-000000000001'::uuid] $$;
    grant execute on function public.is_super_admin(), public.sandbox_org_ids() to authenticated;

    create table public.salary_bonus_rules(id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      user_id uuid, rules jsonb not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    create table public.salary_holidays(id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      user_id uuid, holiday_date date not null);
    create table public.salary_attendance_day(id uuid primary key default gen_random_uuid(), user_id uuid not null,
      organization_id uuid, work_date date not null, status text not null);
    create table public.salary_streak_state(id uuid primary key default gen_random_uuid(), user_id uuid not null,
      organization_id uuid, period_month date not null, milestones_banked jsonb not null default '[]');
    create table public.manager_salary_config(id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      user_id uuid, staff_id uuid not null, is_active boolean not null default true, effective_from date not null,
      effective_to date);
    create table public.salary_monthly(id uuid primary key default gen_random_uuid(), organization_id uuid,
      user_id uuid, staff_id uuid not null, period_month date not null, status text not null default 'DRAFT');

    -- Quyền xem lương toàn công ty (salary.view org_wide): bản giả theo bảng.
    create table public.fake_salary_viewers(user_id uuid, organization_id uuid);
    create function app_private.authorized_scope_v3(p_perm text, p_org uuid) returns table(org_wide boolean)
      language sql stable as $$
        select exists (select 1 from public.fake_salary_viewers v where v.user_id = auth.uid() and v.organization_id = p_org) $$;

    ${liveBeforeFix("app_private.single_org_of_user_v1")}
    ${liveBeforeFix("app_private.v5_salary_org_of_user_v1")}
    ${liveBeforeFix("app_private.v5_can_view_salary_v1")}
    ${liveBeforeFix("app_private.v5_salary_config_for_org_v1")}
    ${liveBeforeFix("app_private.vn_workdays_for_org_v1")}
    ${liveBeforeFix("app_private.v5_n_chuan_for_org_v1")}
    ${liveBeforeFix("app_private.v5_month_money_for_user_v1")}
    ${liveBeforeFix("public.v5_month_money_bulk")}
    ${liveBeforeFix("app_private.ie_actor_is_company_owner_v1")}
    ${liveBeforeFix("app_private.staff_day_viewer_org_v1")}
    grant execute on function public.v5_month_money_bulk(uuid[], date) to authenticated;

    insert into public.organizations values ('${ORG}', false), ('${ORG2}', true);
    insert into public.organization_memberships(organization_id, user_id) values
      ('${ORG}', '${OWNER}'), ('${ORG}', '${A}'), ('${ORG}', '${B}'), ('${ORG}', '${C}'), ('${ORG}', '${NEWBIE}'),
      ('${ORG2}', '${OWNER2}'), ('${ORG2}', '${D}');
    insert into public.organization_roles(id, organization_id, name, system_key) values
      ('0d000000-0000-4000-8000-000000000001', '${ORG}', 'Chủ công ty', null),
      ('0d000000-0000-4000-8000-000000000002', '${ORG2}', 'Chủ sở hữu', 'TENANT_OWNER');
    insert into public.role_bindings(organization_id, membership_id, role_id)
      select m.organization_id, m.id, case m.organization_id when '${ORG}' then '0d000000-0000-4000-8000-000000000001'::uuid
                                                         else '0d000000-0000-4000-8000-000000000002'::uuid end
        from public.organization_memberships m where m.user_id in ('${OWNER}', '${OWNER2}');
    insert into public.fake_salary_viewers values ('${OWNER}', '${ORG}'), ('${OWNER2}', '${ORG2}');

    -- Bộ luật giả (không phải số thật của công ty nào).
    insert into public.salary_bonus_rules(organization_id, rules) values
      ('${ORG}', '{"system_v5": {"config_version": 1},
                   "attendance_v5": {"budget": 2300000, "soft_floor": {"enabled": true, "at_days": 13, "amount": 900000}},
                   "streak_v5": {"budget": 1000000}}'),
      ('${ORG2}', '{"system_v5": {"config_version": 1},
                   "attendance_v5": {"budget": 1100000, "soft_floor": {"enabled": false}},
                   "streak_v5": {"budget": 500000}}');
    insert into public.salary_holidays(organization_id, holiday_date) values ('${ORG}', '2026-07-27');
    insert into public.manager_salary_config(organization_id, staff_id, effective_from) values
      ('${ORG}', '${A}', '2026-01-01'), ('${ORG}', '${B}', '2026-06-15'), ('${ORG2}', '${D}', '2026-01-01');
    -- B bắt đầu giữa tháng 6 ⇒ không có trong tháng 6 nhưng có trong tháng 7. C chỉ còn dòng salary_monthly tháng 7.
    insert into public.salary_monthly(organization_id, staff_id, period_month) values ('${ORG}', '${C}', '${MONTH}');
    insert into public.salary_attendance_day(user_id, organization_id, work_date, status)
      select '${A}', '${ORG}', d::date, 'ticked' from generate_series('2026-07-01'::date, '2026-07-16'::date, interval '1 day') d
       where extract(dow from d) <> 0;
    insert into public.salary_attendance_day(user_id, organization_id, work_date, status)
      select '${B}', '${ORG}', d::date, 'ticked' from generate_series('2026-07-01'::date, '2026-07-08'::date, interval '1 day') d
       where extract(dow from d) <> 0;
    insert into public.salary_attendance_day(user_id, organization_id, work_date, status)
      select '${D}', '${ORG2}', d::date, 'ticked' from generate_series('2026-07-01'::date, '2026-07-20'::date, interval '1 day') d
       where extract(dow from d) <> 0;
    insert into public.salary_streak_state(user_id, organization_id, period_month, milestones_banked) values
      ('${A}', '${ORG}', '${MONTH}', '[{"day": 4, "delta": 120000}, {"day": 8, "delta": 150000}]');
  `);
  await db.exec(migration);
}, 60_000);

afterAll(async () => {
  await db.close();
});

describe("chụp lương một tháng", () => {
  let first: Record<string, unknown>;

  it("chụp đúng người của tháng (cấu hình hiệu lực ∪ salary_monthly), mỗi người đúng kết quả hàm lõi", async () => {
    first = await capture(ORG, "2026-07-15", "lần đầu");
    expect(first).toMatchObject({ capture_no: 1, people_count: 3, period_month: MONTH, organization_id: ORG });
    expect(first).not.toHaveProperty("total");
    const { rows } = await db.query<{ user_id: string; result: Record<string, unknown>; result_md5: string }>(
      "select user_id, result, result_md5 from app_private.salary_month_snapshots where run_id = $1 order by user_id",
      [first.run_id],
    );
    expect(rows.map((r) => r.user_id)).toEqual([A, B, C].sort());
    for (const r of rows) {
      expect(r.result).toEqual(await money(r.user_id, MONTH));
      expect(r.result_md5).toMatch(/^[0-9a-f]{32}$/);
    }
    // Có số thật để so: A có công + chuỗi, không phải toàn số 0.
    const a = rows.find((r) => r.user_id === A)!.result;
    expect(Number(a.attend_amount)).toBeGreaterThan(0);
    expect(Number(a.streak_amount)).toBe(270000);

    // Tháng 6: B chưa hiệu lực, C không có dòng ⇒ chỉ A.
    expect(await capture(ORG, "2026-06-01")).toMatchObject({ capture_no: 1, people_count: 1 });
  });

  it("giá trị chụp TRÙNG giá trị màn lương nhận từ v5_month_money_bulk (chủ có quyền xem lương)", async () => {
    const bulk = await asAuthenticated<{ r: Record<string, unknown> }>(
      OWNER,
      "select public.v5_month_money_bulk($1::uuid[], $2) as r",
      [[A, B, C], MONTH],
    );
    const { rows } = await db.query<{ user_id: string; result: unknown }>(
      "select user_id, result from app_private.salary_month_snapshots where run_id = $1",
      [first.run_id],
    );
    expect(Object.keys(bulk[0].r).sort()).toEqual([A, B, C].sort());
    for (const r of rows) expect(bulk[0].r[r.user_id]).toEqual(r.result);
  });

  it("so ngay sau khi chụp: 0 dòng lệch", async () => {
    expect(await diff(ORG, MONTH)).toEqual([]);
    expect(await diff(ORG, "2026-06-01")).toEqual([]);
  });

  it("đổi một đầu vào (A thêm một ngày công): đúng MỘT dòng lệch, đúng người, đúng khoá", async () => {
    await tick(A, "2026-07-17");
    const d = await diff(ORG, MONTH);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ user_id: A, kind: "LECH" });
    expect(d[0].changed_keys).toEqual(expect.arrayContaining(["attend_amount", "ticked_days", "total"]));
    expect(d[0].changed_keys).not.toContain("streak_amount");
    // Tháng khác không bị kéo theo.
    expect(await diff(ORG, "2026-06-01")).toEqual([]);
  });

  it("chụp lại cùng tháng: thêm bản số 2, bản số 1 giữ nguyên; so với bản MỚI NHẤT ra 0 dòng", async () => {
    const before = await db.query<{ n: number; md5: string }>(
      "select count(*)::int as n, md5(string_agg(result_md5, ',' order by user_id)) as md5 from app_private.salary_month_snapshots where run_id = $1",
      [first.run_id],
    );
    const second = await capture(ORG, MONTH, "sau khi thêm ngày công");
    expect(second).toMatchObject({ capture_no: 2, people_count: 3 });
    expect(second.set_md5).not.toBe(first.set_md5);
    const after = await db.query<{ n: number; md5: string }>(
      "select count(*)::int as n, md5(string_agg(result_md5, ',' order by user_id)) as md5 from app_private.salary_month_snapshots where run_id = $1",
      [first.run_id],
    );
    expect(after.rows[0]).toEqual(before.rows[0]);
    expect(await diff(ORG, MONTH)).toEqual([]);
  });

  it("người mới được thêm cấu hình lương: dòng MOI; người rời danh sách: dòng MAT", async () => {
    await db.query(
      "insert into public.manager_salary_config(organization_id, staff_id, effective_from) values ($1, $2, '2026-07-01')",
      [ORG, NEWBIE],
    );
    await db.query("delete from public.salary_monthly where staff_id = $1", [C]);
    const d = await diff(ORG, MONTH);
    expect(d.map((x) => [x.user_id, x.kind])).toEqual(
      [
        [NEWBIE, "MOI"],
        [C, "MAT"],
      ].sort((x, y) => x[0].localeCompare(y[0])),
    );
    await db.query("delete from public.manager_salary_config where staff_id = $1", [NEWBIE]);
    await db.query("insert into public.salary_monthly(organization_id, staff_id, period_month) values ($1, $2, $3)", [
      ORG,
      C,
      MONTH,
    ]);
    expect(await diff(ORG, MONTH)).toEqual([]);
  });

  it("đổi cấu hình lương của công ty: mọi người đều lệch; công ty khác không bị kéo theo", async () => {
    await capture(ORG2, MONTH);
    await db.query(
      "update public.salary_bonus_rules set rules = jsonb_set(rules, '{attendance_v5,budget}', '2400000') where organization_id = $1",
      [ORG],
    );
    const d = await diff(ORG, MONTH);
    expect(d.map((x) => x.user_id).sort()).toEqual([A, B, C].sort());
    expect(d.every((x) => x.kind === "LECH" && x.changed_keys.includes("attend_budget"))).toBe(true);
    // C chưa có ngày công: số tiền vẫn 0, chỉ ngân sách và đơn giá ngày đổi.
    expect(d.find((x) => x.user_id === C)!.changed_keys).toEqual(["attend_budget", "day_rate"]);
    expect(d.filter((x) => x.user_id !== C).every((x) => x.changed_keys.includes("attend_amount"))).toBe(true);
    expect(await diff(ORG2, MONTH)).toEqual([]);
    await db.query(
      "update public.salary_bonus_rules set rules = jsonb_set(rules, '{attendance_v5,budget}', '2300000') where organization_id = $1",
      [ORG],
    );
    expect(await diff(ORG, MONTH)).toEqual([]);
  });

  it("tháng chưa chụp: báo lỗi P0002, không trả 0 dòng giả xanh", async () => {
    await expect(diff(ORG, NEXT)).rejects.toMatchObject({ code: "P0002" });
  });

  it("bản chụp chỉ thêm: sửa, xoá, xoá sạch đều bị chặn", async () => {
    await expect(db.query("update app_private.salary_month_snapshots set result = '{}'")).rejects.toMatchObject({
      code: "55000",
    });
    await expect(db.query("delete from app_private.salary_month_snapshot_runs")).rejects.toMatchObject({
      code: "55000",
    });
    await expect(db.query("truncate app_private.salary_month_snapshots")).rejects.toMatchObject({ code: "55000" });
  });
});

describe("quyền", () => {
  it("vai ứng dụng không đọc bảng chụp, không gọi được hàm chụp / hàm so", async () => {
    for (const sql of [
      "select * from app_private.salary_month_snapshots",
      "select * from app_private.salary_month_snapshot_runs",
      `select app_private.salary_snapshot_capture_v1('${ORG}', '${MONTH}')`,
      `select * from app_private.salary_snapshot_diff_v1('${ORG}', '${MONTH}')`,
    ]) {
      await expect(asAuthenticated(OWNER, sql)).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("chủ công ty đọc kết quả so: số người lệch và ai lệch, không có số tiền", async () => {
    const [{ r }] = await asAuthenticated<{ r: Record<string, unknown> }>(
      OWNER,
      "select public.salary_snapshot_check_v1($1) as r",
      [MONTH],
    );
    expect(r).toMatchObject({ has_snapshot: true, capture_no: 2, people_count: 3, diff_count: 0, users: [], calc_changed: false });
    await tick(B, "2026-07-20");
    const [{ r: r2 }] = await asAuthenticated<{ r: Record<string, unknown> }>(
      OWNER,
      "select public.salary_snapshot_check_v1($1, $2) as r",
      [MONTH, ORG],
    );
    expect(r2).toMatchObject({ diff_count: 1, users: [{ user_id: B, kind: "LECH" }] });
    expect(JSON.stringify(r2)).not.toMatch(/attend_amount"\s*:\s*\d|total"\s*:\s*\d|"result"/);
    await db.query("delete from public.salary_attendance_day where user_id = $1 and work_date = '2026-07-20'", [B]);

    const [{ r: none }] = await asAuthenticated<{ r: Record<string, unknown> }>(
      OWNER,
      "select public.salary_snapshot_check_v1($1) as r",
      [NEXT],
    );
    expect(none).toEqual({ period_month: NEXT, has_snapshot: false });
  });

  it("quản lý thường, chủ công ty khác, người chưa đăng nhập: bị từ chối", async () => {
    await expect(
      asAuthenticated(A, "select public.salary_snapshot_check_v1($1)", [MONTH]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      asAuthenticated(OWNER2, "select public.salary_snapshot_check_v1($1, $2)", [MONTH, ORG]),
    ).rejects.toMatchObject({ code: "42501" });
    // Chủ ORG2 đọc ORG2 của mình thì được, và không thấy gì của ORG.
    const [{ r }] = await asAuthenticated<{ r: Record<string, unknown> }>(
      OWNER2,
      "select public.salary_snapshot_check_v1($1) as r",
      [MONTH],
    );
    expect(r).toMatchObject({ has_snapshot: true, people_count: 1, diff_count: 0 });
    await db.exec("set role anon");
    await expect(db.query("select public.salary_snapshot_check_v1($1)", [MONTH])).rejects.toMatchObject({
      code: "42501",
    });
    await db.exec("reset role");
  });

  it("đổi thân hàm tính (số chưa đổi): chủ thấy calc_changed = true", async () => {
    const def = liveBeforeFix("app_private.v5_month_money_for_user_v1").replace(
      "BEGIN",
      "BEGIN\n  -- đổi thân giả lập một bản sửa công thức\n",
    );
    await db.exec(def);
    const [{ r }] = await asAuthenticated<{ r: Record<string, unknown> }>(
      OWNER,
      "select public.salary_snapshot_check_v1($1) as r",
      [MONTH],
    );
    expect(r).toMatchObject({ calc_changed: true, diff_count: 0 });
    await db.exec(liveBeforeFix("app_private.v5_month_money_for_user_v1"));
  });
});

describe("migration", () => {
  it("chạy lượt hai không lỗi, bản chụp còn nguyên", async () => {
    const before = await db.query<{ n: number }>("select count(*)::int as n from app_private.salary_month_snapshots");
    await expect(db.exec(migration)).resolves.toBeDefined();
    const after = await db.query<{ n: number }>("select count(*)::int as n from app_private.salary_month_snapshots");
    expect(after.rows[0].n).toBe(before.rows[0].n);
    expect(await diff(ORG, MONTH)).toEqual([]);
  });
});
