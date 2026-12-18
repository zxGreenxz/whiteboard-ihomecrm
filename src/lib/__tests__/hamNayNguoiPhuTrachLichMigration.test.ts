// @vitest-environment node
// Đợt 1 «việc tự sinh vào Hôm nay» — phần D1A:
//   20261218092724_lich_ngay_lam_va_cai_dat_cong_ty.sql   lịch ngày làm, cài đặt công ty
//   20261218092726_nguoi_phu_trach_toa_va_ben_ve_sinh.sql  building_duties, cleaning_crews, dữ liệu đầu, RPC
//   20261218092728_tuyen_kiem_tra_doc_nguoi_phu_trach.sql   v5_route_candidates đọc người phụ trách + ngày nghỉ
//
// Thân TRƯỚC khi sửa của v5_route_candidates dựng lại từ migration trong repo (khuôn fullVisitCycle.test.ts:
// 20260721140000 + vá 20261021171252 + DO $patch$ của 20261217050059) và PHẢI ra đúng md5 production đọc
// 18/12/2026 — migration 20261218092728 tự ghim md5 đó, lệch là bước kiểm trước của nó đỏ ngay ở đây.
// vn_workdays_for_org_v1 lấy bản CREATE cuối trong repo (khuôn liveBeforeFix) và cũng so md5 production.
//
// «Hôm nay» của hàm tuyến không ghim theo đồng hồ: bản giả vn_local_date trả ngày truyền qua `test.today`
// khi được gọi với now(); mọi ngày trong bài là tham số cố định của ca (lịch 12/2026), không phụ thuộc ngày chạy.
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { workdaysInMonth } from "@/lib/v5Calendar";
import { fullAction } from "@/lib/v5Routing";

const db = new PGlite();
const read = (path: string) => readFileSync(path, "utf8").replace(/\r/g, "");
const MIG_DIR = "supabase/migrations";
const mig = (name: string) => read(join(MIG_DIR, name + ".sql"));
const LICH = mig("20261218092724_lich_ngay_lam_va_cai_dat_cong_ty");
const DUTY = mig("20261218092726_nguoi_phu_trach_toa_va_ben_ve_sinh");
const ROUTE = mig("20261218092728_tuyen_kiem_tra_doc_nguoi_phu_trach");

function original(file: string, fn: string, tag = "$fn$") {
  const text = mig(file);
  const start = text.indexOf("CREATE OR REPLACE FUNCTION public." + fn + "(");
  const end = text.indexOf(tag + ";", start);
  if (start < 0 || end < 0) throw Error(fn);
  return text.slice(start, end + tag.length + 1);
}
// Câu CREATE cuối cùng của hàm trong các migration đứng trước đợt này.
function liveBeforeFix(name: string) {
  const files = readdirSync(MIG_DIR).filter((f) => f.endsWith(".sql") && f < "20261218092724").sort();
  const re = new RegExp(`^CREATE OR REPLACE FUNCTION ${name.replace(/\./g, "\\.")}\\s*\\(`, "gim");
  let hit: { text: string; start: number } | null = null;
  for (const f of files) {
    const text = read(join(MIG_DIR, f));
    for (const m of text.matchAll(re)) hit = { text, start: m.index ?? 0 };
  }
  if (!hit) throw Error(name);
  const tag = /\$[A-Za-z_]*\$/.exec(hit.text.slice(hit.start))?.[0];
  const open = tag ? hit.text.indexOf(tag, hit.start) : -1;
  const end = open < 0 || !tag ? -1 : hit.text.indexOf(tag, open + tag.length);
  if (!tag || end < 0) throw Error(name);
  return hit.text.slice(hit.start, end + tag.length) + ";";
}

const ORG = "aaaa0000-0000-4000-8000-000000000001"; // mã công ty mà thân #620 so cứng
const ORG2 = "bbbb0000-0000-4000-8000-000000000002";
const u = (n: number) => `11111111-0000-4000-8000-${String(n).padStart(12, "0")}`;
const bid = (n: number) => `22222222-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = u(1);
const MGR_A = u(2);
const MGR_B = u(3);
const PARTNER = u(4);
const SUPER = u(5);
const OWNER2 = u(6);
const MGR2 = u(7);
const OUTSIDER = u(8);
const VIEWALL = u(9); // tài khoản thấy mọi toà: staff_assignments không toà, không khu vực (theo buildings.user_id)
const LANDLORD = u(10);
// Ba loại tài khoản không phụ trách toà nào: chủ (gán thẳng toà), cổ đông ngoài đội, thấy mọi toà; cộng người không có gì.
const NO_DUTY = [OWNER, PARTNER, VIEWALL, OUTSIDER];
const EVERYONE = [MGR_A, MGR_B, ...NO_DUTY];

const B = {
  LVT: bid(1), // 102LVT  — A (cùng chủ trong staff_assignments)
  PHI: bid(2), // 331PHI  — A + cổ đông                         VS-1
  PVC: bid(3), // 111PVC  — B + chủ + cổ đông                   VS-1
  TL: bid(4), //  44TL    — A                                   VS-2
  QT: bid(5), //  1392QT  — B qua khu vực                        VS-3
  VL: bid(6), //  224VL   — không ai                             VS-4
  NK: bid(7), //  950NK   — A và B cùng có ⇒ để trống            VS-4
  TTT: bid(8), // 45/3 Trần Thái Tông — chủ + cổ đông ⇒ loại trừ
  VIRT: bid(9), // toà ảo
  DEL: bid(10), // toà xoá mềm
  X1: bid(11), // công ty 2 — quản lý của công ty 2
};
const AREA = "33333333-0000-4000-8000-000000000001";

type RouteRow = {
  building_id: string;
  building_name: string;
  priority_bucket: number;
  priority_label: string;
  full_interval_days: number;
  days_since_full: number | null;
  color: string;
};

async function asUser<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid ?? ""]);
  await db.exec("set role authenticated");
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }
}
async function code(p: Promise<unknown>) {
  try {
    await p;
    return "ok";
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
}
async function today(d: string) {
  await db.query("select set_config('test.today', $1, false)", [d]);
}
// Độ phủ toà theo «hôm nay» của ca: d_full = hôm nay − ngày FULL gần nhất.
async function cover(building: string, lastFull: string | null, lastTouch: string | null = lastFull) {
  await db.query(
    `update building_coverage set last_full_date = $2::date, last_touch_date = $3::date,
       days_since_full = current_setting('test.today')::date - $2::date,
       days_since_touch = current_setting('test.today')::date - $3::date
     where building_id = $1`,
    [building, lastFull, lastTouch],
  );
}
async function route(user: string) {
  return (await db.query<RouteRow>("select * from public.v5_route_candidates($1)", [user])).rows;
}
const byId = (rows: RouteRow[], id: string) => rows.find((r) => r.building_id === id);
async function duty(building: string) {
  return (
    await db.query<{
      manager_user_id: string | null;
      cleaning_crew_id: string | null;
      excluded: boolean;
      excluded_reason: string | null;
      version: number;
      crew_code: string | null;
    }>(
      `select d.*, c.code as crew_code from public.building_duties d
         left join public.cleaning_crews c on c.id = d.cleaning_crew_id where d.building_id = $1`,
      [building],
    )
  ).rows[0];
}
async function scalar<T>(sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await db.query<{ v: T }>(sql, params);
  return rows[0].v;
}

type SettingsRes = {
  version: number;
  can_edit?: boolean;
  settings: Record<string, unknown> & { flags: Record<string, boolean> };
  overrides: Record<string, unknown>;
};
type DutyList = {
  can_edit: boolean;
  buildings: Array<Record<string, unknown> & { building_id: string }>;
  crews: Array<{ code: string }>;
  people: Array<{ team: boolean }>;
};

const beforeRoute: Record<string, RouteRow[]> = {};
const afterRoute: Record<string, RouteRow[]> = {};
let beforeMd5 = "";

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema app_private; create schema auth;
    grant usage on schema public to authenticated;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create table public.organizations(id uuid primary key, status text default 'ACTIVE');
    create table public.organization_memberships(id uuid primary key default gen_random_uuid(), organization_id uuid,
      user_id uuid, status text, valid_from timestamptz, valid_to timestamptz);
    create table public.super_admins(user_id uuid primary key);
    create function public.is_super_admin() returns bool language sql stable
      as $$ select exists (select 1 from public.super_admins where user_id = auth.uid()) $$;
    create function public.sandbox_org_ids() returns uuid[] language sql as $$select '{}'::uuid[]$$;
    create function public.can_access_building(uuid) returns bool language sql as $$select true$$;
    create function public.vn_local_date(timestamptz) returns date language sql stable as $$
      select case when $1 = now() and nullif(current_setting('test.today', true), '') is not null
                  then current_setting('test.today', true)::date
                  else ($1 at time zone 'Asia/Ho_Chi_Minh')::date end $$;
    create function public.org_today_v1(uuid) returns date language sql as $$select public.vn_local_date(now())$$;
    create table app_private.test_owners(org uuid, user_id uuid);
    create function app_private.ie_actor_is_company_owner_v1(uuid, uuid) returns bool language sql stable
      as $$ select exists (select 1 from app_private.test_owners o where o.org = $1 and o.user_id = $2) $$;
    create table app_private.test_team(org uuid, user_id uuid);
    create function app_private.staff_day_member_ids_v1(uuid, date) returns setof uuid language sql stable
      as $$ select t.user_id from app_private.test_team t where t.org = $1 $$;
    create function app_private.v5_salary_org_of_user_v1(uuid) returns uuid language sql stable
      as $$ select m.organization_id from public.organization_memberships m
            where m.user_id = $1 and m.status = 'ACTIVE' order by m.organization_id limit 1 $$;
    create function public.get_salary_v5_config(uuid) returns jsonb language sql
      as $$ select '{"coverage_v5":{"full_interval_days":7}}'::jsonb $$;
    create table public.salary_holidays(id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      user_id uuid not null, holiday_date date not null, name text);
    create table public.salary_attendance_day(id uuid primary key default gen_random_uuid(), user_id uuid not null,
      work_date date not null, status text not null, organization_id uuid, unique (user_id, work_date));
    create table public.buildings(id uuid primary key, organization_id uuid, name text, user_id uuid, latitude numeric,
      longitude numeric, street_address text, ward text, district text, province text, public_map_url text,
      deleted_at timestamptz, is_virtual bool, status text);
    create table public.staff_assignments(staff_id uuid, user_id uuid, area_id uuid, building_id uuid);
    create table public.area_buildings(area_id uuid, building_id uuid);
    create table public.building_coverage(building_id uuid, building_name text, cluster_id text, last_touch_date date,
      last_full_date date, days_since_touch int, days_since_full int, vacant_rooms bigint, rooms_total bigint);
    create table public.contracts(room_id uuid, status text, deleted_at timestamptz, end_date date);
    create table public.rooms(id uuid, building_id uuid, deleted_at timestamptz, organization_id uuid);
    create table public.jobs(id uuid default gen_random_uuid(), building_id uuid, organization_id uuid, assignee_id uuid,
      status text, deadline timestamptz, completion_time timestamptz, system_close_reason text);
    create table public.inspection_sessions(id uuid, building_id uuid, user_id uuid, session_date date, type text,
      status text, started_at timestamptz, ended_at timestamptz);
    create table public.profiles(id uuid, full_name text);
    create table public.income_expenses(organization_id uuid, user_id uuid, building_id uuid, deleted_at timestamptz,
      collect_geofence_status text, created_at timestamptz, id uuid default gen_random_uuid(), room_id uuid,
      payment_collection_id uuid, reversal_of_income_expense_id uuid);
    create table public.invoices(id uuid, organization_id uuid, building_id uuid, room_id uuid);
    create table public.invoice_payment_collections(id uuid, organization_id uuid, invoice_id uuid, actor_id uuid,
      status text, collection_date date);
    create table public.invoice_payment_tenders(organization_id uuid, collection_id uuid, voucher_id uuid, payment_method text);
    create table app_private.gps_checkin_pings(organization_id uuid, user_id uuid, nearest_building_id uuid,
      nearest_distance_m int, is_mock bool, fix_status text, recorded_at timestamptz);
    ${mig("20261216070412_day_work_planner_v1")}
    ${original("20260721140000_v5_route_planning_phase12", "v5_route_candidates", "$function$").replace(
      "public.get_salary_v5_config()",
      "public.get_salary_v5_config(app_private.v5_salary_org_of_user_v1(p_user))",
    )}
    ${original("20260721140000_v5_route_planning_phase12", "v5_route_candidates_self", "$function$")}
    ${original("20261109042700_staff_day_xem_theo_nguoi_v1", "staff_day_team_v1")}
    ${original("20261109042943_staff_period_report_v1", "staff_period_report_v1")}
    ${liveBeforeFix("app_private.vn_workdays_for_org_v1")}
  `);
  await db.exec(mig("20261217050059_full_visit_six_days"));

  // Dữ liệu: hai công ty, chủ, hai quản lý trong đội, cổ đông, super admin.
  await db.exec(`
    insert into public.organizations values ('${ORG}'), ('${ORG2}');
    insert into auth.users select unnest(array['${OWNER}','${MGR_A}','${MGR_B}','${PARTNER}','${SUPER}','${OWNER2}','${MGR2}','${OUTSIDER}','${VIEWALL}'])::uuid;
    insert into public.organization_memberships(organization_id, user_id, status) values
      ('${ORG}','${OWNER}','ACTIVE'), ('${ORG}','${MGR_A}','ACTIVE'), ('${ORG}','${MGR_B}','ACTIVE'),
      ('${ORG}','${PARTNER}','ACTIVE'), ('${ORG}','${SUPER}','ACTIVE'), ('${ORG}','${VIEWALL}','ACTIVE'),
      ('${ORG2}','${OWNER2}','ACTIVE'), ('${ORG2}','${MGR2}','ACTIVE');
    insert into public.super_admins values ('${SUPER}');
    insert into app_private.test_owners values ('${ORG}','${OWNER}'), ('${ORG2}','${OWNER2}');
    insert into app_private.test_team values ('${ORG}','${MGR_A}'), ('${ORG}','${MGR_B}'), ('${ORG2}','${MGR2}');
    insert into public.profiles values ('${MGR_A}','Quản lý A'), ('${MGR_B}','Quản lý B'), ('${OWNER}','Chủ');
    insert into public.buildings(id, organization_id, name, status, is_virtual, deleted_at) values
      ('${B.LVT}','${ORG}','102LVT','ACTIVE',false,null), ('${B.PHI}','${ORG}','331PHI','ACTIVE',false,null),
      ('${B.PVC}','${ORG}','111PVC','ACTIVE',false,null), ('${B.TL}','${ORG}','44TL','ACTIVE',false,null),
      ('${B.QT}','${ORG}','1392QT','ACTIVE',false,null), ('${B.VL}','${ORG}','224VL','ACTIVE',false,null),
      ('${B.NK}','${ORG}','950NK','ACTIVE',false,null), ('${B.TTT}','${ORG}','45/3 Trần Thái Tông','ACTIVE',false,null),
      ('${B.VIRT}','${ORG}','Kho Văn Phòng Chung','ACTIVE',true,null), ('${B.DEL}','${ORG}','Test','ACTIVE',false,now()),
      ('${B.X1}','${ORG2}','331PHI','ACTIVE',false,null);
    insert into public.area_buildings values ('${AREA}','${B.QT}');
    insert into public.staff_assignments(staff_id, building_id, area_id) values
      ('${MGR_A}','${B.LVT}',null), ('${OWNER}','${B.LVT}',null),
      ('${MGR_A}','${B.PHI}',null), ('${PARTNER}','${B.PHI}',null),
      ('${MGR_B}','${B.PVC}',null), ('${OWNER}','${B.PVC}',null), ('${PARTNER}','${B.PVC}',null),
      ('${MGR_A}','${B.TL}',null),
      ('${MGR_B}',null,'${AREA}'),
      ('${MGR_A}','${B.NK}',null), ('${MGR_B}','${B.NK}',null),
      ('${OWNER}','${B.TTT}',null), ('${PARTNER}','${B.TTT}',null),
      ('${MGR2}','${B.X1}',null);
    insert into public.staff_assignments(staff_id, user_id) values ('${VIEWALL}','${LANDLORD}');
    update public.buildings set user_id = '${LANDLORD}' where organization_id = '${ORG}';
    insert into public.building_coverage(building_id, building_name, vacant_rooms, rooms_total)
      select b.id, b.name, 0, 12 from public.buildings b where not b.is_virtual and b.deleted_at is null;
  `);

  // Ảnh chụp tuyến TRƯỚC khi sửa — thứ Ba 22/12/2026 (ngày làm, không dính dời hạn ngoài 331PHI).
  await today("2026-12-22");
  await cover(B.LVT, "2026-12-16"); // hạn 22/12 ⇒ FULL bắt buộc
  await cover(B.PHI, "2026-12-14"); // hạn 20/12 (Chủ nhật) ⇒ sau sửa: 21/12
  await cover(B.TL, "2026-12-18");
  await cover(B.PVC, null);
  await cover(B.QT, "2026-12-21");
  await cover(B.NK, "2026-12-15");
  await cover(B.VL, null);
  await cover(B.TTT, "2026-12-10");
  await db.exec(read("scripts/tests/fixture-duty-permissions.sql"));
  for (const who of EVERYONE) beforeRoute[who] = await route(who);
  beforeMd5 = await scalar<string>(
    "select md5(replace(prosrc, chr(13), '')) as v from pg_proc where oid = 'public.v5_route_candidates(uuid)'::regprocedure",
  );

  // Chạy hai lượt: migration phải idempotent.
  for (let i = 0; i < 2; i++) {
    await db.exec(LICH);
    await db.exec(DUTY);
    await db.exec(ROUTE);
  }
  for (const who of EVERYONE) afterRoute[who] = await route(who);
}, 60000);

afterAll(async () => {
  await db.close();
});

describe("thân gốc dựng lại khớp production", () => {
  it("vn_workdays_for_org_v1 trong repo = bản production đọc 18/12", async () => {
    expect(
      await scalar<string>(
        "select md5(replace(prosrc, chr(13), '')) as v from pg_proc where oid = 'app_private.vn_workdays_for_org_v1(date,uuid)'::regprocedure",
      ),
    ).toBe("68a7c7f31b10a46cd779d8115c35c70d");
  });
  it("tuyến mới mang dấu, _self không đổi", async () => {
    expect(
      await scalar<string>(
        "select md5(replace(prosrc, chr(13), '')) as v from pg_proc where oid = 'public.v5_route_candidates(uuid)'::regprocedure",
      ),
    ).toBe("ce144cb9b6ad55eb0508f83184ffb2bf");
    // Ảnh chụp «trước» chạy trên đúng thân production (md5 đọc 18/12/2026).
    expect(beforeMd5).toBe("3b07d555e6de5acf2d22a2396d276a2a");
    expect(
      await scalar<string>(
        "select md5(replace(prosrc, chr(13), '')) as v from pg_proc where oid = 'public.v5_route_candidates_self()'::regprocedure",
      ),
    ).toBe("3c25426193eb78b840725b603518ab51");
  });
  it("thân lạ ⇒ migration tuyến dừng", async () => {
    await db.exec("begin");
    try {
      // Thay tạm bằng một hàm cùng chữ ký nhưng thân khác (trong giao dịch, ROLLBACK ở cuối).
      await db.exec(`alter function public.v5_route_candidates(uuid) rename to v5_route_candidates_tmp`);
      await db.exec(
        `create function public.v5_route_candidates(p_user uuid) returns table(building_id uuid) language sql as $$ select null::uuid $$`,
      );
      const body = ROUTE.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
      await expect(db.exec(body)).rejects.toMatchObject({ code: "55000" });
    } finally {
      await db.exec("rollback");
    }
  });
});

describe("lịch ngày làm (5.1)", () => {
  it("khớp vn_workdays_for_org_v1 và v5Calendar.ts 24 tháng, kể cả ngày lễ; ngày lễ lọc theo công ty (T1.7)", async () => {
    // Ngày lễ của công ty 1 ghi đủ hai cột; một dòng của công ty 2 dùng chung user_id chủ để bắt bẫy hai cột.
    await db.exec(`
      insert into public.salary_holidays(organization_id, user_id, holiday_date) values
        ('${ORG}','${OWNER}','2027-01-01'), ('${ORG}','${OWNER}','2027-02-08'), ('${ORG2}','${OWNER}','2027-03-02');
    `);
    const holidays = ["2027-01-01", "2027-02-08"];
    for (let i = 0; i < 24; i++) {
      const y = 2026 + Math.floor(i / 12);
      const m = (i % 12) + 1;
      const first = `${y}-${String(m).padStart(2, "0")}-01`;
      const sqlDays = (
        await db.query<{ d: string }>("select d::text as d from app_private.vn_workdays_for_org_v1($1::date, $2) d order by 1", [
          first,
          ORG,
        ])
      ).rows.map((r) => r.d);
      const mine = (
        await db.query<{ d: string }>(
          `select d::date::text as d from generate_series($1::date, ($1::date + interval '1 month - 1 day'), interval '1 day') d
            where app_private.org_is_workday_v1($2, d::date) order by 1`,
          [first, ORG],
        )
      ).rows.map((r) => r.d);
      expect(mine).toEqual(sqlDays);
      expect(mine).toEqual(workdaysInMonth(y, m, holidays));
    }
    // Ngày lễ của công ty khác không làm mất ngày làm của công ty này.
    expect(await scalar<boolean>("select app_private.org_is_workday_v1($1, '2027-03-02') as v", [ORG])).toBe(true);
    expect(await scalar<boolean>("select app_private.org_is_workday_v1($1, '2027-03-02') as v", [ORG2])).toBe(false);
    // Nhập thêm một ngày lễ: ngày công chuẩn giảm một.
    const before = await scalar<number>("select count(*)::int as v from app_private.vn_workdays_for_org_v1('2027-04-01', $1)", [ORG]);
    await db.query("insert into public.salary_holidays(organization_id, user_id, holiday_date) values ($1, $2, '2027-04-30')", [ORG, OWNER]);
    expect(await scalar<number>("select count(*)::int as v from app_private.vn_workdays_for_org_v1('2027-04-01', $1)", [ORG])).toBe(before - 1);
    expect(await scalar<boolean>("select app_private.org_is_workday_v1($1, '2027-04-30') as v", [ORG])).toBe(false);
    await db.exec("delete from public.salary_holidays");
  });

  it("ngày làm kế tiếp: Chủ nhật ⇒ thứ Hai; Chủ nhật + lễ thứ Hai ⇒ thứ Ba; ngày làm giữ nguyên (T1.4)", async () => {
    const next = (d: string, org = ORG) => scalar<string | null>("select app_private.org_next_workday_v1($1, $2::date)::text as v", [org, d]);
    expect(await next("2026-12-20")).toBe("2026-12-21");
    expect(await next("2026-12-19")).toBe("2026-12-19");
    expect(await scalar<boolean>("select app_private.org_is_workday_v1($1, '2026-12-20') as v", [ORG])).toBe(false);
    expect(await scalar<boolean | null>("select app_private.org_is_workday_v1($1, null) as v", [ORG])).toBeNull();
    expect(await scalar<string | null>("select app_private.org_next_workday_v1($1, null)::text as v", [ORG])).toBeNull();
    await db.query("insert into public.salary_holidays(organization_id, user_id, holiday_date) values ($1, $2, '2026-12-21')", [ORG, OWNER]);
    expect(await next("2026-12-20")).toBe("2026-12-22");
    expect(await next("2026-12-20", ORG2)).toBe("2026-12-21");
    await db.exec("delete from public.salary_holidays");
  });

  it("phép: chỉ ngày đã duyệt mới là nghỉ", async () => {
    await db.exec(`insert into public.salary_attendance_day(user_id, work_date, status, organization_id) values
      ('${MGR_A}','2026-12-23','leave_approved','${ORG}'), ('${MGR_A}','2026-12-24','pending_leave','${ORG}')`);
    const on = (user: string, d: string) => scalar<boolean>("select app_private.staff_on_leave_v1($1, $2::date) as v", [user, d]);
    expect(await on(MGR_A, "2026-12-23")).toBe(true);
    expect(await on(MGR_A, "2026-12-24")).toBe(false);
    expect(await on(MGR_B, "2026-12-23")).toBe(false);
    await db.exec("delete from public.salary_attendance_day");
  });
});

describe("cài đặt công ty (5.3)", () => {
  const get = (org: string) => db.query<{ v: SettingsRes }>("select public.get_org_work_settings_v1($1) as v", [org]);
  const set = (org: string, patch: unknown, version: number) =>
    db.query<{ v: SettingsRes }>("select public.set_org_work_settings_v1($1, $2::jsonb, $3) as v", [
      org,
      JSON.stringify(patch),
      version,
    ]);

  it("mặc định đúng bảng 5.3, mọi công tắc tắt", async () => {
    const r = (await asUser(MGR_A, () => get(ORG))).rows[0].v;
    expect(r.version).toBe(0);
    expect(r.can_edit).toBe(false);
    expect(Object.values(r.settings.flags).every((v) => v === false)).toBe(true);
    expect(Object.keys(r.settings.flags).sort()).toEqual(
      ["ai_review", "autogen", "cleaning_portal", "decor", "decor_backlog", "inspection_jobs", "overdue_close", "postpone",
        "renewal_ask", "sale_info", "turnover"].sort(),
    );
    expect(r.settings).toMatchObject({
      renewal_ask_day: 10,
      renewal_ask_overrides: { "2027-02": "2027-02-15" },
      postpone_max: 3,
      postpone_window_days: 5,
      overdue_close_days: 3,
      cleaning_days: 1,
      decor_days: 2,
      repair_days: 2,
      decor_mode: null,
      decor_user_id: null,
      decor_capacity_per_person_day: 2,
      sale_info_same_day: true,
    });
    // Hàm cho cron (không JWT).
    expect(await scalar<boolean>("select app_private.org_work_flag_v1($1, 'autogen') as v", [ORG])).toBe(false);
  });

  it("chỉ chủ ghi; sai phiên bản ⇒ PT409; công ty khác không đọc được", async () => {
    expect(await code(asUser(MGR_A, () => set(ORG, { flags: { autogen: true } }, 0)))).toBe("42501");
    expect(await code(asUser(OWNER2, () => set(ORG, { flags: { autogen: true } }, 0)))).toBe("42501");
    expect(await code(asUser(OWNER2, () => get(ORG)))).toBe("42501");
    expect(await code(asUser(OUTSIDER, () => get(ORG)))).toBe("42501");
    expect(await code(asUser(null, () => get(ORG)))).toBe("42501");

    const r1 = (await asUser(OWNER, () => set(ORG, { flags: { autogen: true }, postpone_max: 4 }, 0))).rows[0].v;
    expect(r1.version).toBe(1);
    expect(r1.settings.flags.autogen).toBe(true);
    expect(r1.settings.flags.postpone).toBe(false);
    expect(r1.settings.postpone_max).toBe(4);
    expect(await code(asUser(OWNER, () => set(ORG, { postpone_max: 5 }, 0)))).toBe("PT409");
    expect(await scalar<boolean>("select app_private.org_work_flag_v1($1, 'autogen') as v", [ORG])).toBe(true);

    // null ⇒ về mặc định; công tắc khác giữ nguyên.
    const r2 = (await asUser(OWNER, () => set(ORG, { postpone_max: null, flags: { postpone: true } }, 1))).rows[0].v;
    expect(r2.settings.postpone_max).toBe(3);
    expect(r2.settings.flags).toMatchObject({ autogen: true, postpone: true });
    const r3 = (await asUser(OWNER, () => set(ORG, { flags: { autogen: null } }, 2))).rows[0].v;
    expect(r3.overrides).toEqual({ flags: { postpone: true } });
    expect(await scalar<number>("select count(*)::int as v from public.org_work_setting_events where organization_id = $1", [ORG])).toBe(3);
    // Công ty 2 không bị ảnh hưởng.
    expect((await asUser(MGR2, () => get(ORG2))).rows[0].v.settings.flags.postpone).toBe(false);
  });

  it("kiểm kiểu từng khoá", async () => {
    const v = (await asUser(OWNER, () => get(ORG))).rows[0].v.version as number;
    for (const bad of [
      { flags: { autogen: "yes" } },
      { flags: { la: true } },
      { renewal_ask_day: 0 },
      { renewal_ask_day: 10.5 },
      { renewal_ask_day: "10" },
      { renewal_ask_overrides: { "2027-02": "2027-03-01" } },
      { renewal_ask_overrides: { "2027-02": "2027-02-30" } },
      { decor_mode: "ALL" },
      { decor_user_id: OUTSIDER },
      { sale_info_same_day: 1 },
      { khoa_la: 1 },
      {},
    ]) {
      expect(await code(asUser(OWNER, () => set(ORG, bad, v)))).toBe("22023");
    }
    const ok = (await asUser(OWNER, () => set(ORG, { decor_mode: "SINGLE", decor_user_id: MGR_A, renewal_ask_overrides: { "2027-01": "2027-01-11" } }, v))).rows[0].v;
    expect(ok.settings).toMatchObject({ decor_mode: "SINGLE", decor_user_id: MGR_A, renewal_ask_overrides: { "2027-01": "2027-01-11" } });
  });

  it("web không đọc/ghi thẳng bảng", async () => {
    expect(await code(asUser(OWNER, () => db.query("select * from public.org_work_settings")))).toBe("42501");
    expect(await code(asUser(OWNER, () => db.query("delete from public.org_work_setting_events")))).toBe("42501");
  });
});

describe("người phụ trách toà và bên vệ sinh (5.2, 5.9) — T1.1", () => {
  it("mỗi toà thật một dòng; toà ảo, toà xoá mềm không có", async () => {
    const rows = (await db.query<{ building_id: string }>("select building_id from public.building_duties where organization_id = $1", [ORG])).rows;
    expect(rows.map((r) => r.building_id).sort()).toEqual([B.LVT, B.PHI, B.PVC, B.TL, B.QT, B.VL, B.NK, B.TTT].sort());
  });

  it("quản lý = người duy nhất trong đội có staff_assignments; nhiều hoặc không ai ⇒ trống; 45/3 loại trừ", async () => {
    expect((await duty(B.LVT)).manager_user_id).toBe(MGR_A); // chủ cũng có dòng nhưng không thuộc đội
    expect((await duty(B.PHI)).manager_user_id).toBe(MGR_A);
    expect((await duty(B.PVC)).manager_user_id).toBe(MGR_B);
    expect((await duty(B.TL)).manager_user_id).toBe(MGR_A);
    expect((await duty(B.QT)).manager_user_id).toBe(MGR_B); // qua khu vực
    expect((await duty(B.VL)).manager_user_id).toBeNull();
    expect((await duty(B.NK)).manager_user_id).toBeNull();
    expect(await duty(B.TTT)).toMatchObject({ manager_user_id: null, cleaning_crew_id: null, excluded: true });
    expect((await duty(B.TTT)).excluded_reason).toBeTruthy();
    expect((await duty(B.X1)).manager_user_id).toBe(MGR2);
  });

  it("bên vệ sinh tên tạm VS-1..VS-4 chỉ cho công ty có đủ toà mốc", async () => {
    expect((await duty(B.PHI)).crew_code).toBe("VS-1");
    expect((await duty(B.PVC)).crew_code).toBe("VS-1");
    expect((await duty(B.TL)).crew_code).toBe("VS-2");
    expect((await duty(B.QT)).crew_code).toBe("VS-3");
    for (const b of [B.LVT, B.VL, B.NK]) expect((await duty(b)).crew_code).toBe("VS-4");
    expect(await scalar<string>("select string_agg(display_name, ',' order by code) as v from public.cleaning_crews where organization_id = $1", [ORG])).toBe(
      "VS-1,VS-2,VS-3,VS-4",
    );
    expect(await scalar<number>("select count(*)::int as v from public.cleaning_crews where organization_id = $1", [ORG2])).toBe(0);
    expect((await duty(B.X1)).cleaning_crew_id).toBeNull();
  });

  it("chạy lại không đổi dữ liệu, một dòng lịch sử mỗi toà", async () => {
    expect(await scalar<number>("select count(*)::int as v from public.building_duty_events where source = 'migration'")).toBe(9);
    expect(await scalar<number>("select max(version)::int as v from public.building_duties")).toBe(1);
  });

  it("helper cho bộ sinh việc", async () => {
    expect(await scalar<string>("select app_private.building_manager_v1($1) as v", [B.LVT])).toBe(MGR_A);
    expect(await scalar<string | null>("select app_private.building_manager_v1($1) as v", [B.TTT])).toBeNull();
    expect(await scalar<boolean>("select app_private.building_excluded_v1($1) as v", [B.TTT])).toBe(true);
    expect(await scalar<boolean>("select app_private.building_excluded_v1($1) as v", [B.VL])).toBe(false);
  });
});

describe("RPC người phụ trách — quyền và phiên bản", () => {
  const list = (org: string) => db.query<{ v: DutyList }>("select public.list_building_duties_v1($1) as v", [org]);
  const setDuty = (b: string, manager: string | null, crew: string | null, excluded: boolean, reason: string | null, version: number) =>
    db.query<{ v: Record<string, unknown> }>("select public.set_building_duty_v1($1, $2, $3, $4, $5, $6) as v", [
      b,
      manager,
      crew,
      excluded,
      reason,
      version,
    ]);
  const crewId = (c: string) => scalar<string>("select id as v from public.cleaning_crews where organization_id = $1 and code = $2", [ORG, c]);

  it("đọc: chủ và super admin trong công ty; quản lý, công ty khác bị từ chối", async () => {
    const r = (await asUser(OWNER, () => list(ORG))).rows[0].v;
    expect(r.can_edit).toBe(true);
    expect(r.buildings).toHaveLength(8);
    expect(r.crews.map((c: { code: string }) => c.code)).toEqual(["VS-1", "VS-2", "VS-3", "VS-4"]);
    expect(r.people[0].team).toBe(true);
    expect(r.buildings.at(-1)).toMatchObject({ building_id: B.TTT, excluded: true });
    expect((await asUser(SUPER, () => list(ORG))).rows[0].v.can_edit).toBe(false);
    expect(await code(asUser(MGR_A, () => list(ORG)))).toBe("42501");
    expect(await code(asUser(OWNER2, () => list(ORG)))).toBe("42501");
    expect(await code(asUser(SUPER, () => list(ORG2)))).toBe("42501");
  });

  it("B3: kiểm quyền của người nhận, giữ nguyên chủ ghi và ẩn toà nếu bị thu quyền", async () => {
    await db.exec("begin");
    try {
      await db.query("insert into app_private.denied values ($1,$2)", [MGR_A, B.NK]);
      await db.query("select set_config('request.jwt.claim.sub', $1, true)", [OWNER]);
      await expect(setDuty(B.NK, MGR_A, null, false, null, 1)).rejects.toMatchObject({
        code: "22023", hint: "building_duty_invalid", message: expect.stringContaining("quyền xem"),
      });
    } finally {
      await db.exec("rollback");
    }
    await db.exec("begin");
    try {
      await db.query("insert into app_private.denied values ($1,$2)", [MGR_A, B.LVT]);
      expect(byId(await route(MGR_A), B.LVT)).toBeUndefined();
      await asUser(OWNER, async () => {
        await setDuty(B.NK, MGR_B, null, false, null, 1);
        expect(await scalar("select current_setting('request.jwt.claim.sub') as v")).toBe(OWNER);
      });
      expect(await scalar("select updated_by as v from public.building_duties where building_id=$1", [B.NK])).toBe(OWNER);
    } finally {
      await db.exec("rollback");
    }
  });

  it("C3: phụ trách thêm toà ở công ty khác không làm đổi phạm vi tuyến hiện tại", async () => {
    await db.exec("begin");
    try {
      for (const user of [PARTNER, MGR_A]) {
        const before = await route(user);
        await db.query("update public.building_duties set manager_user_id=$1 where building_id=$2", [user, B.X1]);
        expect(await route(user)).toEqual(before);
      }
    } finally {
      await db.exec("rollback");
    }
  });

  it("ghi: chỉ chủ; sai phiên bản ⇒ PT409; kiểm người, bên vệ sinh, lý do", async () => {
    const vs4 = await crewId("VS-4");
    expect(await code(asUser(MGR_A, () => setDuty(B.VL, MGR_A, vs4, false, null, 1)))).toBe("42501");
    expect(await code(asUser(SUPER, () => setDuty(B.VL, MGR_A, vs4, false, null, 1)))).toBe("42501");
    expect(await code(asUser(OWNER2, () => setDuty(B.VL, MGR_A, vs4, false, null, 1)))).toBe("42501");
    expect(await code(asUser(OWNER, () => setDuty(B.VL, MGR_A, vs4, false, null, 0)))).toBe("PT409");
    expect(await code(asUser(OWNER, () => setDuty(B.VL, OUTSIDER, vs4, false, null, 1)))).toBe("22023");
    expect(await code(asUser(OWNER, () => setDuty(B.VL, MGR_A, u(99), false, null, 1)))).toBe("22023");
    expect(await code(asUser(OWNER, () => setDuty(B.VL, null, vs4, true, " ", 1)))).toBe("22023");

    const r = (await asUser(OWNER, () => setDuty(B.VL, MGR_B, vs4, false, "Chủ giao", 1))).rows[0].v;
    expect(r).toMatchObject({ version: 2, changed: true, manager_user_id: MGR_B });
    const same = (await asUser(OWNER, () => setDuty(B.VL, MGR_B, vs4, false, null, 2))).rows[0].v;
    expect(same).toMatchObject({ version: 2, changed: false });
    expect(
      await scalar<number>("select count(*)::int as v from public.building_duty_events where building_id = $1 and source = 'owner'", [B.VL]),
    ).toBe(1);
    // Hai người cùng sửa từ một bản: người sau gặp PT409, không ghi đè.
    expect(await code(asUser(OWNER, () => setDuty(B.VL, MGR_A, vs4, false, null, 1)))).toBe("PT409");
    expect((await duty(B.VL)).manager_user_id).toBe(MGR_B);
  });

  it("bên vệ sinh đã ngừng: chỉ chặn khi chọn mới; giữ bên đang gắn thì đổi người, bỏ/thôi loại trừ vẫn được", async () => {
    const vs1 = await crewId("VS-1");
    await db.query("update public.cleaning_crews set is_active = false where id = $1", [vs1]);
    try {
      const d = await duty(B.PHI); // đang gắn VS-1
      expect(d.cleaning_crew_id).toBe(vs1);
      // Đổi người phụ trách, giữ VS-1 đã ngừng ⇒ được.
      expect((await asUser(OWNER, () => setDuty(B.PHI, MGR_B, vs1, false, null, d.version))).rows[0].v).toMatchObject({ changed: true });
      // Bỏ toà ra ngoài giữ VS-1 ⇒ được; thôi loại trừ ⇒ vẫn VS-1.
      await asUser(OWNER, () => setDuty(B.PHI, null, vs1, true, "Thử loại trừ", d.version + 1));
      await asUser(OWNER, () => setDuty(B.PHI, MGR_A, vs1, false, null, d.version + 2));
      expect(await duty(B.PHI)).toMatchObject({ cleaning_crew_id: vs1, excluded: false, manager_user_id: MGR_A });
      // Chọn MỚI một bên đã ngừng cho toà khác ⇒ 22023.
      const t = await duty(B.TL);
      expect(await code(asUser(OWNER, () => setDuty(B.TL, MGR_A, vs1, false, null, t.version)))).toBe("22023");
      // Bên của công ty khác ⇒ 22023 như cũ.
      expect(await code(asUser(OWNER, () => setDuty(B.TL, MGR_A, u(99), false, null, t.version)))).toBe("22023");
      expect((await duty(B.TL)).cleaning_crew_id).not.toBe(vs1);
    } finally {
      await db.query("update public.cleaning_crews set is_active = true where id = $1", [vs1]);
    }
  });

  it("toà tạo sau migration: phiên bản 0, lần ghi đầu tạo dòng", async () => {
    const NEW = bid(20);
    await db.query("insert into public.buildings(id, organization_id, name, status, is_virtual) values ($1, $2, '15KV', 'ACTIVE', false)", [NEW, ORG]);
    const row = (await asUser(OWNER, () => list(ORG))).rows[0].v.buildings.find((b) => b.building_id === NEW);
    expect(row).toMatchObject({ version: 0, manager_user_id: null });
    expect((await asUser(OWNER, () => setDuty(NEW, MGR_A, null, false, null, 0))).rows[0].v).toMatchObject({ version: 1, changed: true });
    await db.query("delete from public.building_duty_events where building_id = $1", [NEW]);
    await db.query("delete from public.building_duties where building_id = $1", [NEW]);
    await db.query("delete from public.buildings where id = $1", [NEW]);
  });

  it("đổi tên bên vệ sinh: chỉ chủ, có phiên bản", async () => {
    const vs2 = await crewId("VS-2");
    const rename = (name: string, version: number) =>
      db.query<{ v: Record<string, unknown> }>("select public.rename_cleaning_crew_v1($1, $2, $3) as v", [vs2, name, version]);
    expect(await code(asUser(MGR_A, () => rename("Bên 2", 1)))).toBe("42501");
    expect(await code(asUser(OWNER2, () => rename("Bên 2", 1)))).toBe("42501");
    expect(await code(asUser(OWNER, () => rename("  ", 1)))).toBe("22023");
    expect((await asUser(OWNER, () => rename("Bên 2", 1))).rows[0].v).toMatchObject({ version: 2, display_name: "Bên 2" });
    expect(await code(asUser(OWNER, () => rename("Bên hai", 1)))).toBe("PT409");
    // Chạy lại migration không đổi tên chủ đã đặt.
    await db.exec(DUTY);
    expect(await scalar<string>("select display_name as v from public.cleaning_crews where id = $1", [vs2])).toBe("Bên 2");
  });

  it("web không đọc/ghi thẳng bảng", async () => {
    expect(await code(asUser(OWNER, () => db.query("select * from public.building_duties")))).toBe("42501");
    expect(await code(asUser(OWNER, () => db.query("update public.cleaning_crews set display_name = 'x'")))).toBe("42501");
    expect(await code(asUser(OWNER, () => db.query("delete from public.building_duty_events")))).toBe("42501");
  });
});

describe("tuyến kiểm tra đọc người phụ trách (5.12)", () => {
  it("trước/sau trên một ngày làm: cùng toà, cùng thứ tự, cùng nhãn; chỉ kỳ có hạn rơi Chủ nhật dài thêm", () => {
    // Hạn kỳ = ngày FULL + 6; rơi Chủ nhật (không có ngày lễ trong ca) thì sang thứ Hai ⇒ kỳ dài 7 ngày.
    const expectedDays = (r: RouteRow & { last_full_date: Date | null }) => {
      if (!r.last_full_date) return 6;
      const due = new Date(r.last_full_date.getTime() + 6 * 86400000);
      return due.getUTCDay() === 0 ? 7 : 6;
    };
    let lengthened = 0;
    for (const who of [MGR_A, MGR_B]) {
      const before = beforeRoute[who];
      const after = afterRoute[who];
      expect(after.map((r) => r.building_id)).toEqual(before.map((r) => r.building_id));
      for (const [i, row] of after.entries()) {
        const old = before[i];
        expect(old.full_interval_days).toBe(6);
        expect(row.full_interval_days).toBe(expectedDays(row as RouteRow & { last_full_date: Date | null }));
        if (row.full_interval_days !== 6) lengthened += 1;
        expect({ ...row, full_interval_days: 6 }).toEqual(old);
      }
    }
    // 331PHI (FULL 14/12 ⇒ hạn 20/12) và 1392QT (FULL 21/12 ⇒ hạn 27/12) là hai kỳ dài thêm.
    expect(lengthened).toBe(2);
    expect(byId(afterRoute[MGR_A], B.PHI)).toMatchObject({ priority_label: "mandatory_full", full_interval_days: 7 });
    // 950NK (hai người, để trống) vẫn ở tuyến cả hai như cũ; 224VL không ai có như cũ.
    expect(byId(afterRoute[MGR_A], B.NK)).toBeTruthy();
    expect(byId(afterRoute[MGR_B], B.NK)).toBeTruthy();
    expect(byId(afterRoute[MGR_A], B.VL)).toBeUndefined();
  });

  it("tài khoản không phụ trách toà nào (chủ, cổ đông ngoài đội, thấy mọi toà, người không có gì): y như thân production", () => {
    // Review 18/12: bản đầu bỏ phạm vi cũ của toà đã giao ⇒ chủ và tài khoản thấy mọi toà mất sạch tuyến.
    // Nhịp ngoài đội là 7 (cấu hình), hạn của các toà trong ca không rơi Chủ nhật ⇒ mọi cột phải trùng.
    expect(beforeRoute[OWNER].map((r) => r.building_id).sort()).toEqual([B.LVT, B.PVC, B.TTT].sort());
    expect(beforeRoute[PARTNER].map((r) => r.building_id).sort()).toEqual([B.PHI, B.PVC, B.TTT].sort());
    expect(beforeRoute[VIEWALL]).toHaveLength(8);
    expect(beforeRoute[OUTSIDER]).toHaveLength(0);
    for (const who of NO_DUTY) expect(afterRoute[who]).toEqual(beforeRoute[who]);
  });

  it("toà loại trừ không ra lượt kiểm tra của người phụ trách, kể cả khi có staff_assignments (T1.11)", async () => {
    await today("2026-12-22");
    await db.query("insert into public.staff_assignments(staff_id, building_id) values ($1, $2)", [MGR_A, B.TTT]);
    for (const who of [MGR_A, MGR_B]) expect(byId(await route(who), B.TTT)).toBeUndefined();
    // Người không phụ trách toà nào giữ phạm vi cũ (review 18/12): thấy như hôm nay, không có việc nào được sinh.
    for (const who of [OWNER, PARTNER, VIEWALL]) expect(byId(await route(who), B.TTT)).toBeTruthy();
    await db.query("delete from public.staff_assignments where staff_id = $1 and building_id = $2", [MGR_A, B.TTT]);
  });

  it("toà đã giao chỉ ra ở tuyến người phụ trách; đổi người thì đổi tuyến", async () => {
    await today("2026-12-22");
    // Chủ có staff_assignments ở 102LVT, toà đã giao A; chủ không phụ trách toà nào nên vẫn thấy như hôm nay.
    expect(byId(await route(OWNER), B.LVT)).toBeTruthy();
    const v = (await duty(B.LVT)).version;
    await asUser(OWNER, () =>
      db.query("select public.set_building_duty_v1($1, $2, null, false, null, $3)", [B.LVT, MGR_B, v]),
    );
    expect(byId(await route(MGR_A), B.LVT)).toBeUndefined();
    expect(byId(await route(MGR_B), B.LVT)).toMatchObject({ priority_label: "mandatory_full" });
    await asUser(OWNER, () =>
      db.query("select public.set_building_duty_v1($1, $2, null, false, null, $3)", [B.LVT, MGR_A, v + 1]),
    );
    expect(byId(await route(MGR_A), B.LVT)).toBeTruthy();
    expect(byId(await route(OWNER), B.LVT)).toBeTruthy();
  });

  it("người đang phụ trách thì tuyến theo building_duties; hết phụ trách thì về phạm vi cũ", async () => {
    await today("2026-12-22");
    // Giao 224VL (không ai có staff_assignments) cho người thấy mọi toà là không được (ngoài đội) ⇒ thử với cổ đông
    // bằng cách giả lập: thêm một dòng phụ trách trực tiếp rồi bỏ.
    await db.query("update public.building_duties set manager_user_id = $1 where building_id = $2", [PARTNER, B.VL]);
    try {
      const r = await route(PARTNER);
      expect(byId(r, B.VL)).toBeTruthy(); // toà mình phụ trách
      expect(byId(r, B.PHI)).toBeUndefined(); // toà đã giao A ⇒ không còn ở tuyến cổ đông
      expect(byId(r, B.TTT)).toBeUndefined(); // toà loại trừ
    } finally {
      await db.query("update public.building_duties set manager_user_id = null where building_id = $1", [B.VL]);
    }
    expect(await route(PARTNER)).toEqual(beforeRoute[PARTNER]);
  });

  it("ghép FULL bỏ việc máy/chủ đóng trong ngày", async () => {
    await today("2026-12-22");
    await cover(B.TL, "2026-12-18"); // d_full 4 ⇒ trong cửa sổ ghép
    const base = byId(await route(MGR_A), B.TL)!;
    await db.query(
      `insert into public.jobs(building_id, organization_id, assignee_id, status, completion_time, system_close_reason)
       values ($1, $2, $3, 'COMPLETED', '2026-12-22 03:00:00+00', 'OWNER_CLOSED')`,
      [B.TL, ORG, MGR_A],
    );
    try {
      expect(byId(await route(MGR_A), B.TL)).toEqual(base);
      await db.query("update public.jobs set system_close_reason = null where building_id = $1", [B.TL]);
      expect(byId(await route(MGR_A), B.TL)!.priority_label).not.toBe(base.priority_label);
    } finally {
      await db.query("delete from public.jobs where building_id = $1", [B.TL]);
    }
  });

  it("hạn FULL rơi Chủ nhật 20/12/2026 ⇒ Chủ nhật không bắt, thứ Hai 21/12 bắt và không báo trễ (T1.4)", async () => {
    await today("2026-12-20");
    await cover(B.PHI, "2026-12-14");
    await cover(B.PVC, null);
    const sun = await route(MGR_A);
    expect(sun.every((r) => r.priority_bucket >= 2)).toBe(true);
    expect(byId(sun, B.PHI)).toMatchObject({ priority_bucket: 2, priority_label: "full_upcoming", full_interval_days: 7 });
    const sunB = await route(MGR_B);
    expect(byId(sunB, B.PVC)).toMatchObject({ priority_bucket: 2 }); // chưa từng FULL cũng không bắt ngày nghỉ
    expect(sunB.some((r) => r.priority_label === "mandatory_full")).toBe(false);

    await today("2026-12-21");
    await cover(B.PHI, "2026-12-14");
    const mon = byId(await route(MGR_A), B.PHI)!;
    expect(mon).toMatchObject({ priority_bucket: 0, priority_label: "mandatory_full", full_interval_days: 7, days_since_full: 7 });
    expect(fullAction(mon)).toMatchObject({ required: true, late: false, label: "FULL bắt buộc" });

    await today("2026-12-22");
    await cover(B.PHI, "2026-12-14");
    expect(fullAction(byId(await route(MGR_A), B.PHI)!)).toMatchObject({ late: true, label: "FULL quá hạn 1 ngày" });
  });

  it("ngày lễ: hạn dời qua cả lễ; ngày lễ không bắt", async () => {
    await db.query("insert into public.salary_holidays(organization_id, user_id, holiday_date) values ($1, $2, '2026-12-21')", [ORG, OWNER]);
    try {
      await today("2026-12-21");
      await cover(B.PHI, "2026-12-14");
      const hol = await route(MGR_A);
      expect(hol.some((r) => r.priority_bucket < 2)).toBe(false);
      await today("2026-12-22");
      await cover(B.PHI, "2026-12-14");
      const tue = byId(await route(MGR_A), B.PHI)!;
      expect(tue).toMatchObject({ priority_label: "mandatory_full", full_interval_days: 8 });
      expect(fullAction(tue)).toMatchObject({ late: false });
    } finally {
      await db.exec("delete from public.salary_holidays");
    }
  });

  it("hạn không rơi ngày nghỉ: giữ nhịp 6 ngày", async () => {
    await today("2026-12-22");
    await cover(B.LVT, "2026-12-16");
    expect(byId(await route(MGR_A), B.LVT)).toMatchObject({ priority_label: "mandatory_full", full_interval_days: 6 });
  });
});
