// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { it, expect, beforeAll, afterAll, beforeEach } from "vitest";

const db = new PGlite();
const org = "aaaa0000-0000-4000-8000-000000000001";
const me = "11111111-1100-4000-8000-000000000002";
const b = "11111111-1100-4000-8000-000000000003";
const read = (file: string) =>
  readFileSync("supabase/migrations/" + file + ".sql", "utf8").replace(
    /\r/g,
    "",
  );
function original(file: string, fn: string, tag = "$fn$") {
  const text = read(file);
  const start = text.indexOf("CREATE OR REPLACE FUNCTION public." + fn + "(");
  const end = text.indexOf(tag + ";", start);
  if (start < 0 || end < 0) throw Error(fn);
  return text.slice(start, end + tag.length + 1);
}
const migration = read("20261217050059_full_visit_six_days");
beforeAll(async () => {
  await db.exec(`
 create role anon; create role authenticated; create role service_role;
 create schema app_private;create schema auth;
 create table public.organizations(id uuid primary key);
 insert into public.organizations values ('${org}');
 create table public.organization_memberships(organization_id uuid,user_id uuid,status text);
 insert into public.organization_memberships values ('${org}','${me}','ACTIVE');
 create function auth.uid() returns uuid language sql as $$select '${me}'::uuid$$;
 create function public.is_super_admin() returns bool language sql as $$select false$$;
 create function public.sandbox_org_ids() returns uuid[] language sql as $$select '{}'::uuid[]$$;
 create function public.can_access_building(uuid) returns bool language sql as $$select $1='${b}'$$;
 create function public.vn_local_date(timestamptz) returns date language sql as $$select ($1 at time zone 'Asia/Ho_Chi_Minh')::date$$;
 create function public.org_today_v1(uuid) returns date language sql as $$select public.vn_local_date(now())$$;
 create function app_private.ie_actor_is_company_owner_v1(uuid,uuid) returns bool language sql as $$select false$$;
 create function app_private.staff_day_member_ids_v1(uuid,date) returns setof uuid language sql as $$select auth.uid() where current_setting('test.skip',true) is distinct from 'true'$$;
 create function app_private.v5_salary_org_of_user_v1(uuid) returns uuid language sql as $$select '${org}'::uuid$$;
 create function public.get_salary_v5_config(uuid) returns jsonb language sql as $$select '{"coverage_v5":{"full_interval_days":7}}'::jsonb$$;
 create table buildings(id uuid primary key,organization_id uuid,name text,user_id uuid,latitude numeric,longitude numeric,
 street_address text,ward text,district text,province text,public_map_url text,deleted_at timestamptz,is_virtual bool,status text);
 insert into buildings(id,organization_id,name,status) values ('${b}','${org}','12ABC','ACTIVE');
 create table staff_assignments(staff_id uuid,user_id uuid,area_id uuid,building_id uuid);
 insert into staff_assignments(staff_id,building_id) values ('${me}','${b}');
 create table area_buildings(area_id uuid,building_id uuid);
 create table building_coverage(building_id uuid,building_name text,cluster_id text,last_touch_date date,last_full_date date,
 days_since_touch int,days_since_full int,vacant_rooms bigint,rooms_total bigint);
 create table contracts(room_id uuid,status text,deleted_at timestamptz,end_date date);
 create table rooms(id uuid,building_id uuid,deleted_at timestamptz,organization_id uuid);
 create table jobs(id uuid default gen_random_uuid(),building_id uuid default '${b}',organization_id uuid default '${org}',assignee_id uuid default '${me}',status text,deadline timestamptz,completion_time timestamptz);
 create table inspection_sessions(id uuid,building_id uuid,user_id uuid,session_date date,type text,status text,started_at timestamptz,ended_at timestamptz);
 create table profiles(id uuid,full_name text);
 create table income_expenses(organization_id uuid,user_id uuid,building_id uuid,deleted_at timestamptz,collect_geofence_status text,created_at timestamptz,id uuid default gen_random_uuid(),room_id uuid,payment_collection_id uuid,reversal_of_income_expense_id uuid);
 create table invoices(id uuid,organization_id uuid,building_id uuid,room_id uuid);
 create table invoice_payment_collections(id uuid,organization_id uuid,invoice_id uuid,actor_id uuid,status text,collection_date date);
 create table invoice_payment_tenders(organization_id uuid,collection_id uuid,voucher_id uuid,payment_method text);
 create table app_private.gps_checkin_pings(organization_id uuid,user_id uuid,nearest_building_id uuid,nearest_distance_m int,is_mock bool,fix_status text,recorded_at timestamptz);
 ${read("20261216070412_day_work_planner_v1")}
 ${original("20260721140000_v5_route_planning_phase12", "v5_route_candidates", "$function$").replace("public.get_salary_v5_config()", "public.get_salary_v5_config(app_private.v5_salary_org_of_user_v1(p_user))")}
 ${original("20261109042700_staff_day_xem_theo_nguoi_v1", "staff_day_team_v1")}
 ${original("20261109042943_staff_period_report_v1", "staff_period_report_v1")}
 `);
  await db.exec(migration);
  await db.exec(migration);
}, 30000);
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.exec(`delete from app_private.full_visit_notes; delete from app_private.day_plans; delete from building_coverage; delete from jobs;delete from income_expenses;delete from app_private.gps_checkin_pings;
 insert into building_coverage select '${b}','12ABC',null,public.vn_local_date(now()),public.vn_local_date(now())-4,0,4,0,12;`);
});
async function mission(n: number | null = 4) {
  await db.query(
    "update building_coverage set days_since_full=$1::int,last_full_date=public.vn_local_date(now())-$1::int",
    [n],
  );
  return (
    await db.query<{
      priority_label: string;
      full_interval_days: number;
      priority_bucket: number;
      touch_sla_days: number;
    }>("select * from public.v5_route_candidates(auth.uid())")
  ).rows[0];
}
async function note(building = b, days = 4) {
  return db.query(
    `select public.day_work_v1('${org}',jsonb_build_object('op','full_note','date',public.vn_local_date(now()),'building',$1::text,'note','Đang khắc phục sự cố','last_full',public.vn_local_date(now())-$2::int))`,
    [building, days],
  );
}
it("ngày 4 ghép đúng người, đúng ngày. Đã ghé hoặc có công không xóa FULL", async () => {
  await db.exec(
    "insert into jobs(status,deadline) values ('IN_PROGRESS',now()+interval '1 day')",
  );
  expect((await mission()).priority_label).toBe("fresh");
  await db.exec("update jobs set deadline=now(),assignee_id=gen_random_uuid()");
  expect((await mission()).priority_label).toBe("fresh");
  await db.exec("update jobs set assignee_id=auth.uid()");
  expect((await mission(3)).priority_label).toBe("fresh");
  expect(await mission()).toMatchObject({
    priority_label: "full_bundle",
    full_interval_days: 6,
    touch_sla_days: 4,
  });
  await db.exec("update jobs set status='COMPLETED',completion_time=now()");
  expect((await mission(5)).priority_label).toBe("full_bundle");
  expect(await mission(6)).toMatchObject({
    priority_label: "mandatory_full",
    priority_bucket: 0,
  });
  expect((await mission(7)).priority_label).toBe("mandatory_full");
  expect((await mission(null)).priority_label).toBe("mandatory_full");
  expect((await mission(0)).priority_label).toBe("checked_today");
});
it("khớp mã tòa trọn từ cho lịch hẹn, không kéo lịch tạm dừng", async () => {
  await db.exec(`insert into app_private.day_plans(organization_id,author,assignee,title,starts,freq,step,slot,first_min,times,gap)
 values ('${org}','${me}','${me}','Hẹn khách 112ABC',public.vn_local_date(now()),'daily',1,1,0,1,1)`);
  expect((await mission()).priority_label).toBe("fresh");
  await db.exec(
    "update app_private.day_plans set title='Hẹn khách 12abc, P.101'",
  );
  expect((await mission()).priority_label).toBe("full_bundle");
  await db.exec(
    "update app_private.day_plans set paused_from=public.vn_local_date(now())",
  );
  expect((await mission()).priority_label).toBe("fresh");
});
it("GPS giả hoặc sai tổ chức không ghép, thu tiền hợp lệ và GPS thật thì ghép", async () => {
  await db.exec(
    `insert into app_private.gps_checkin_pings values ('${org}','${me}','${b}',60,true,'fresh',now())`,
  );
  expect((await mission()).priority_label).toBe("fresh");
  await db.exec("update app_private.gps_checkin_pings set is_mock=false");
  expect((await mission()).priority_label).toBe("full_bundle");
  await db.exec(
    `delete from app_private.gps_checkin_pings;insert into income_expenses values(gen_random_uuid(),'${me}','${b}',null,'ok',now())`,
  );
  expect((await mission()).priority_label).toBe("fresh");
  await db.exec(`update income_expenses set organization_id='${org}'`);
  expect((await mission()).priority_label).toBe("full_bundle");
});
it("giữ hạn và nhãn cũ ngoài đội vận hành", async () => {
  await db.exec("set test.skip='true'");
  try {
    expect(await mission(7)).toMatchObject({
      priority_label: "full_overdue",
      full_interval_days: 7,
    });
    expect((await mission(null)).priority_label).toBe("never_full");
    expect((await mission(6)).priority_label).not.toBe("mandatory_full");
  } finally {
    await db.exec("reset test.skip");
  }
});
it("ghép tiền mặt V5 cho đúng người thực thu khi chủ phiếu khác, kể cả khi chỉ có phòng", async () => {
  await db.exec(`
    insert into rooms values (gen_random_uuid(),'${b}',null,'${org}');
    insert into invoices select gen_random_uuid(),organization_id,null,id from rooms;
    insert into invoice_payment_collections select gen_random_uuid(),organization_id,id,auth.uid(),'ACTIVE',public.vn_local_date(now()) from invoices;
    insert into income_expenses(organization_id,user_id,created_at,payment_collection_id)
      select organization_id,gen_random_uuid(),now(),id from invoice_payment_collections;
    insert into invoice_payment_tenders select organization_id,payment_collection_id,id,'TM' from income_expenses;
  `);
  expect((await mission()).priority_label).toBe("full_bundle");
  await db.exec("update invoice_payment_collections set status='REVERSED'");
  expect((await mission()).priority_label).toBe("fresh");
  await db.exec(
    "update invoice_payment_collections set status='ACTIVE';update invoice_payment_tenders set payment_method='TK'",
  );
  expect((await mission()).priority_label).toBe("fresh");
  await db.exec(
    "update income_expenses set user_id=auth.uid(),collect_geofence_status='ok';update invoice_payment_collections set actor_id=gen_random_uuid()",
  );
  expect((await mission()).priority_label).toBe("fresh");
});
it("chỉ báo đúng tòa và đúng kỳ, không thể dời ngày bắt buộc", async () => {
  await db.exec("insert into jobs(status) values ('IN_PROGRESS')");
  await expect(note(org)).rejects.toMatchObject({ code: "PT409" });
  await expect(note(b, 5)).rejects.toMatchObject({ code: "PT409" });
  await note();
  expect(await mission()).toMatchObject({
    priority_label: "full_tomorrow",
    priority_bucket: 3,
  });
  await db.exec(
    "update app_private.full_visit_notes set work_day=work_day-1;delete from jobs",
  );
  expect((await mission(5)).priority_label).toBe("full_return");
  await expect(note(b, 5)).rejects.toMatchObject({ code: "PT409" });
  await mission(6);
  await note(b, 6);
  expect((await mission(6)).priority_label).toBe("mandatory_full");
  await db.exec("set role authenticated");
  try {
    await expect(
      db.query("select * from app_private.full_visit_notes"),
    ).rejects.toMatchObject({ code: "42501" });
  } finally {
    await db.exec("reset role");
  }
});
it("giữ 3 ngày cho tòa có phòng trống, 4 cho tòa kín", async () => {
  await db.exec(
    "update building_coverage set days_since_touch=3,vacant_rooms=1",
  );
  expect(await mission(3)).toMatchObject({
    priority_label: "visit_due",
    touch_sla_days: 3,
  });
  await db.exec("update building_coverage set vacant_rooms=0");
  expect(await mission(3)).toMatchObject({
    priority_label: "due_soon",
    touch_sla_days: 4,
  });
});
