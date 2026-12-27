// @vitest-environment node
// Đợt 1 «việc tự sinh vào Hôm nay» — phần D1C (bộ sinh việc):
//   20261218103057_bo_sinh_viec_lich_su_doi_han.sql     job_deadline_changes, sổ lỗi, công tắc tin sáng
//   20261218103059_nguon_kiem_tra_nha_den_han.sql        nguồn INSPECTION_DUE, tự xong khi FULL hoàn tất
//   20261218103101_nghi_phep_giu_viec_va_hop_chu.sql     giữ việc theo phép, dời ngày lễ, hộp chờ quyết của chủ
//   20261218103103_bo_sinh_viec_chay_15_phut.sql         khung chạy, tin sáng, lịch job-autogen-15m
//
// Chạy trên PGlite theo đúng thứ tự production: D1B (sổ nguồn việc) → D1A (lịch, người phụ trách, tuyến) → D1C (hai
// lượt — phải idempotent). Thân v5_route_candidates dựng lại như hamNayNguoiPhuTrachLichMigration.test.ts (khối $requires$
// của D1A ghim md5 nên lệch là đỏ ngay). `building_coverage` là view giả tính từ inspection_sessions + rooms, nên tuyến
// và bộ sinh nhìn cùng dữ liệu. complete_inspection (#623) không dựng ở đây: phiên FULL hoàn tất = UPDATE status
// 'passed' + một lần v5_tick_attendance (đúng phần nó làm với inspection_sessions); bản thật chạy ở
// scripts/tests/test-hom-nay-dot1-live.sql trên TEST.
//
// Không ghim ngày theo đồng hồ: bộ sinh nhận `p_now`; «hôm nay» của tuyến / hộp chủ đọc `test.today` qua bản giả
// vn_local_date / org_today_v1. Mọi ngày là tham số cố định của ca (lịch 12/2026). Mọi id, tên ở đây là giả.
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const db = new PGlite();
const read = (path: string) => readFileSync(path, "utf8").replace(/\r/g, "");
const MIG_DIR = "supabase/migrations";
const mig = (name: string) => read(join(MIG_DIR, name + ".sql"));
const D1B = mig("20261218092556_so_nguon_viec_va_loai_viec_he_thong");
const LICH = mig("20261218092724_lich_ngay_lam_va_cai_dat_cong_ty");
const DUTY = mig("20261218092726_nguoi_phu_trach_toa_va_ben_ve_sinh");
const ROUTE = mig("20261218092728_tuyen_kiem_tra_doc_nguoi_phu_trach");
const C1 = mig("20261218103057_bo_sinh_viec_lich_su_doi_han");
const C2 = mig("20261218103059_nguon_kiem_tra_nha_den_han");
const C3 = mig("20261218103101_nghi_phep_giu_viec_va_hop_chu");
const C4 = mig("20261218103103_bo_sinh_viec_chay_15_phut");

function original(file: string, fn: string, tag = "$fn$") {
  const text = mig(file);
  const start = text.indexOf("CREATE OR REPLACE FUNCTION public." + fn + "(");
  const end = text.indexOf(tag + ";", start);
  if (start < 0 || end < 0) throw Error(fn);
  return text.slice(start, end + tag.length + 1);
}
// Câu CREATE cuối cùng của hàm trong các migration đứng trước đợt 1.
function liveBeforeFix(name: string) {
  const files = readdirSync(MIG_DIR).filter((f) => f.endsWith(".sql") && f < "20261218092123").sort();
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

const ORG = "aaaa0000-0000-4000-8000-000000000001"; // mã công ty mà thân #620 so cứng (nhịp FULL 6 ngày)
const ORG2 = "bbbb0000-0000-4000-8000-000000000002";
const u = (n: number) => `1d1c0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const bid = (n: number) => `2d1c0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = u(1);
const MGR_A = u(2);
const MGR_B = u(3);
const PARTNER = u(4); // thành viên thường, không trong đội
const OWNER2 = u(6);
const MGR2 = u(7);

const B = {
  A1: bid(1), //  A, FULL 14/12 ⇒ hạn 20/12 (Chủ nhật) ⇒ 21/12 (T1.4)
  A2: bid(2), //  A, FULL 16/12 ⇒ hạn 22/12
  B3: bid(3), //  B, FULL 15/12 ⇒ hạn 21/12
  NONE: bid(4), // chưa có người phụ trách, chưa từng FULL ⇒ UNASSIGNED
  EXCL: bid(5), // loại trừ
  VIRT: bid(6), // toà ảo
  DEL: bid(7), //  xoá mềm
  EMPTY: bid(8), // A, không có phòng
  OFF: bid(9), //  A, ngừng hoạt động
  A10: bid(10), // A, FULL 17/12 ⇒ hạn 23/12 (ngày A nghỉ phép — T1.5)
  B11: bid(11), // B, FULL 18/12 ⇒ hạn 24/12 (ngày lễ nhập sau)
  X1: bid(12), //  công ty 2, MGR2, FULL 14/12 ⇒ nhịp 7
};

type Json = Record<string, unknown>;
type Held = {
  job_id: string;
  code: string;
  held_reason: string;
  assignee_id: string | null;
  updated_at: string;
  deadline: string | null;
  return_day: string | null;
  leave_day: string | null;
  source_type: string | null;
  system_key: string | null;
};

async function scalar<T>(sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await db.query<{ v: T }>(sql, params);
  return rows[0]?.v as T;
}
async function count(sql: string, params: unknown[] = []) {
  return scalar<number>(`select count(*)::int as v from (${sql}) x`, params);
}
async function today(d: string) {
  await db.query("select set_config('test.today', $1, false)", [d]);
}
async function asUser<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid ?? ""]);
  await db.exec(uid === null ? "set role anon" : "set role authenticated");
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
const at = (day: string, hm = "00:15") => `${day}T${hm}:00+07:00`;
async function run(org: string, when: string) {
  return scalar<Json>("select app_private.job_autogen_run_v1($1, $2::timestamptz) as v", [org, when]);
}
async function flags(org: string, f: Record<string, boolean>) {
  await db.query(
    `insert into public.org_work_settings(organization_id, settings, version) values ($1, jsonb_build_object('flags', $2::jsonb), 1)
     on conflict (organization_id) do update set settings = jsonb_build_object('flags',
       coalesce(public.org_work_settings.settings->'flags', '{}'::jsonb) || $2::jsonb)`,
    [org, JSON.stringify(f)],
  );
}
async function fullDone(building: string, day: string, user = MGR_A) {
  // Phần complete_inspection làm với phiên: mở phiên, chuyển 'passed', đánh dấu ngày công MỘT lần.
  const id = await scalar<string>(
    `insert into public.inspection_sessions(user_id, building_id, session_date, type, status, organization_id)
     select $1, $2, $3::date, 'FULL', 'open', b.organization_id from public.buildings b where b.id = $2 returning id as v`,
    [user, building, day],
  );
  await db.query("update public.inspection_sessions set status = 'passed', ended_at = now() where id = $1", [id]);
  await db.query("select public.v5_tick_attendance($1, $2::date, 'FULL', $3, null)", [user, day, id]);
  return id;
}
async function inspectionJob(building: string) {
  return (
    await db.query<{
      id: string;
      status: string;
      assignee_id: string | null;
      user_id: string;
      held_reason: string | null;
      deadline: string;
      system_close_reason: string | null;
      exclude_from_salary: boolean;
      completion_time: string | null;
      source_kind: string;
      state: string;
      source_key: string;
      postpone_count: number;
      original_deadline: string;
    }>(
      `select j.id, j.status, j.assignee_id, j.user_id, j.held_reason, j.deadline::text, j.system_close_reason,
              j.exclude_from_salary, j.completion_time::text, j.source_kind, s.state, s.source_key, j.postpone_count,
              j.original_deadline::text
         from public.job_sources s join public.jobs j on j.id = s.job_id
        where s.source_type = 'INSPECTION_DUE' and s.source_ref_id = $1 order by j.created_at, j.id`,
      [building],
    )
  ).rows;
}
async function manualJob(org: string, assignee: string, title: string, deadline: string, creator = OWNER) {
  return scalar<string>(
    `insert into public.jobs(user_id, organization_id, title, assignee_id, deadline) values ($1, $2, $3, $4, $5::timestamptz)
     returning id as v`,
    [creator, org, title, assignee, deadline],
  );
}
async function queue(uid: string, org = ORG) {
  return asUser(uid, () => scalar<{ held_jobs: Held[]; version: number; today: string }>(
    "select public.owner_review_queue_v1($1) as v",
    [org],
  ));
}
async function handle(uid: string, job: string, action: string, note: string | null = null, expected: string | null = null) {
  return asUser(uid, () =>
    scalar<Json>("select public.owner_handle_held_job_v1($1, $2, $3, $4::timestamptz) as v", [job, action, note, expected]),
  );
}
const iso = (v: string | null) => (v === null ? null : new Date(v).toISOString());

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema app_private; create schema auth;
    grant usage on schema public, auth to authenticated, anon;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create table public.organizations(id uuid primary key, slug text not null default 'org', name text not null default 'Org',
      status text not null default 'ACTIVE', is_demo boolean not null default false, created_by uuid,
      created_at timestamptz not null default now());
    create table public.organization_memberships(id uuid primary key default gen_random_uuid(), organization_id uuid,
      user_id uuid, member_type text, status text, valid_from timestamptz, valid_to timestamptz, activated_at timestamptz);
    create table public.super_admins(user_id uuid primary key);
    create function public.is_super_admin() returns bool language sql stable security definer
      as $$ select exists (select 1 from public.super_admins where user_id = auth.uid()) $$;
    create function public.is_admin() returns bool language sql stable as $$ select false $$;
    create function public.my_org_ids() returns uuid[] language sql stable security definer as $$
      select coalesce(array_agg(m.organization_id), '{}') from public.organization_memberships m
       where m.user_id = auth.uid() and m.status = 'ACTIVE' $$;
    create function public.sandbox_org_ids() returns uuid[] language sql as $$select '{}'::uuid[]$$;
    create function public.can_access_building(uuid) returns bool language sql as $$select true$$;
    create function public.vn_local_date(timestamptz) returns date language sql stable as $$
      select case when $1 = now() and nullif(current_setting('test.today', true), '') is not null
                  then current_setting('test.today', true)::date
                  else ($1 at time zone 'Asia/Ho_Chi_Minh')::date end $$;
    create function public.org_today_v1(uuid) returns date language sql as $$select public.vn_local_date(now())$$;
    create function app_private.org_timezone_v1(uuid) returns text language sql stable as $$ select 'Asia/Ho_Chi_Minh' $$;
    create function public.update_updated_at_column() returns trigger language plpgsql as $$
      begin new.updated_at = clock_timestamp(); return new; end $$;
    create function public.set_user_id_from_auth() returns trigger language plpgsql as $$
      begin if new.user_id is null then new.user_id := auth.uid(); end if; return new; end $$;
    create table app_private.test_owners(org uuid, user_id uuid);
    create function app_private.ie_actor_is_company_owner_v1(uuid, uuid) returns bool language sql stable
      as $$ select exists (select 1 from app_private.test_owners o where o.org = $1 and o.user_id = $2) $$;
    create table app_private.test_team(org uuid, user_id uuid);
    create function app_private.staff_day_member_ids_v1(uuid, date) returns setof uuid language sql stable
      as $$ select t.user_id from app_private.test_team t where t.org = $1 $$;
    create function app_private.v5_salary_org_of_user_v1(uuid) returns uuid language sql stable
      as $$ select m.organization_id from public.organization_memberships m
            where m.user_id = $1 and m.status = 'ACTIVE' order by m.organization_id limit 1 $$;
    create table app_private.test_cfg(org uuid primary key, cfg jsonb);
    create function app_private.v5_salary_config_for_org_v1(p uuid) returns jsonb language sql stable as $$
      select coalesce((select c.cfg from app_private.test_cfg c where c.org = p),
                      '{"coverage_v5":{"full_interval_days":7}}'::jsonb) $$;
    create function public.get_salary_v5_config(p uuid) returns jsonb language sql stable
      as $$ select app_private.v5_salary_config_for_org_v1(p) $$;
    -- Lời gọi lương / ngày công: chỉ đếm, để chứng minh bộ sinh không gọi.
    create table public.test_calls(fn text, ref uuid);
    create function public.v5_tick_attendance(p_user uuid, p_date date, p_source text, p_ref uuid, p_note text default null)
      returns jsonb language sql as $$ insert into public.test_calls values ('v5_tick_attendance', p_ref) returning '{}'::jsonb $$;
    create function public.award_job_bonus(p uuid) returns jsonb language sql
      as $$ insert into public.test_calls values ('award_job_bonus', p) returning '{}'::jsonb $$;
    create function public.v5_tick_from_job(p uuid) returns jsonb language sql
      as $$ insert into public.test_calls values ('v5_tick_from_job', p) returning '{}'::jsonb $$;
    create table public.salary_monthly(staff_id uuid, period_month date, locked_at timestamptz);
    create table public.salary_holidays(id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      user_id uuid not null, holiday_date date not null, name text);
    create table public.salary_attendance_day(id uuid primary key default gen_random_uuid(), user_id uuid not null,
      work_date date not null, status text not null, organization_id uuid, unique (user_id, work_date));
    create table public.buildings(id uuid primary key, organization_id uuid, name text, user_id uuid, latitude numeric,
      longitude numeric, street_address text, ward text, district text, province text, public_map_url text,
      deleted_at timestamptz, is_virtual bool, status text not null default 'ACTIVE');
    create table public.staff_assignments(staff_id uuid, user_id uuid, area_id uuid, building_id uuid);
    create table public.area_buildings(area_id uuid, building_id uuid);
    create table public.contracts(room_id uuid, status text, deleted_at timestamptz, end_date date);
    create table public.rooms(id uuid primary key default gen_random_uuid(), building_id uuid, deleted_at timestamptz,
      organization_id uuid, name text, status text);
    create table public.profiles(id uuid primary key, full_name text);
    create table public.inspection_sessions(id uuid primary key default gen_random_uuid(), building_id uuid not null,
      user_id uuid not null, session_date date not null, type text not null, status text not null default 'open',
      started_at timestamptz not null default now(), ended_at timestamptz, organization_id uuid);
    create view public.building_coverage as
      select b.id as building_id, b.name as building_name, null::text as cluster_id,
             f.last_full as last_touch_date, f.last_full as last_full_date,
             public.vn_local_date(now()) - f.last_full as days_since_touch,
             public.vn_local_date(now()) - f.last_full as days_since_full,
             0::bigint as vacant_rooms,
             (select count(*) from public.rooms r where r.building_id = b.id) as rooms_total
        from public.buildings b
        left join (select s.building_id, max(s.session_date) as last_full from public.inspection_sessions s
                    where s.type = 'FULL' and s.status = 'passed' and s.session_date <= public.vn_local_date(now())
                    group by s.building_id) f on f.building_id = b.id;
    create table public.income_expenses(organization_id uuid, user_id uuid, building_id uuid, deleted_at timestamptz,
      collect_geofence_status text, created_at timestamptz, id uuid default gen_random_uuid(), room_id uuid,
      payment_collection_id uuid, reversal_of_income_expense_id uuid);
    create table public.invoices(id uuid, organization_id uuid, building_id uuid, room_id uuid);
    create table public.invoice_payment_collections(id uuid, organization_id uuid, invoice_id uuid, actor_id uuid,
      status text, collection_date date);
    create table public.invoice_payment_tenders(organization_id uuid, collection_id uuid, voucher_id uuid, payment_method text);
    create table app_private.gps_checkin_pings(organization_id uuid, user_id uuid, nearest_building_id uuid,
      nearest_distance_m int, is_mock bool, fix_status text, recorded_at timestamptz);

    create table public.job_types(id uuid primary key default gen_random_uuid(),
      user_id uuid not null references auth.users(id) on delete cascade, name text not null, description text,
      default_priority text default 'MEDIUM', is_active boolean default true,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      bonus_amount numeric(15,2) not null default 0, is_repair boolean not null default false,
      counts_for_salary boolean not null default true, is_contract boolean not null default false,
      organization_id uuid references public.organizations(id));
    create trigger job_types_set_user_id_audit before insert on public.job_types
      for each row execute function public.set_user_id_from_auth();
    alter table public.job_types enable row level security;
    create policy job_types_member on public.job_types for all to authenticated
      using (organization_id = any (public.my_org_ids())) with check (organization_id = any (public.my_org_ids()));
    grant select on public.job_types to authenticated;

    create sequence public.job_code_seq;
    create table public.jobs(id uuid primary key default gen_random_uuid(), user_id uuid not null, code text not null unique,
      title text, description text, building_id uuid, room_id uuid,
      job_type_id uuid references public.job_types(id) on delete set null,
      priority text not null default 'NORMAL', assignee_id uuid, assignee_name text, deadline timestamptz,
      status text not null default 'IN_PROGRESS', visible_to_customer boolean default false, started_at timestamptz,
      completion_time timestamptz, completion_description text, attachments jsonb, completion_attachments jsonb,
      exclude_from_salary boolean not null default false,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      organization_id uuid references public.organizations(id),
      constraint jobs_completed_needs_completion_time check (status <> 'COMPLETED' or completion_time is not null));
    create function public.generate_job_code() returns trigger language plpgsql as $$
      begin new.code := 'JOB-QA-' || nextval('public.job_code_seq'); return new; end $$;
    create trigger jobs_set_user_id_audit before insert on public.jobs
      for each row execute function public.set_user_id_from_auth();
    create trigger trigger_generate_job_code before insert on public.jobs
      for each row when (new.code is null or new.code = '') execute function public.generate_job_code();
    create trigger trigger_jobs_updated_at before update on public.jobs
      for each row execute function public.update_updated_at_column();
    ${liveBeforeFix("public.jobs_stamp_completion_time")}
    create trigger trigger_jobs_stamp_completion_time before insert or update on public.jobs
      for each row execute function public.jobs_stamp_completion_time();
    alter table public.jobs enable row level security;
    create policy jobs_member on public.jobs for all to authenticated
      using (organization_id = any (public.my_org_ids())) with check (organization_id = any (public.my_org_ids()));
    grant select on public.jobs to authenticated;

    create table public.notifications(id uuid primary key default gen_random_uuid(), user_id uuid not null,
      organization_id uuid, type text not null, channel text not null, status text, subject text, content text not null,
      metadata jsonb not null default '{}'::jsonb, push_state text, job_id uuid, created_at timestamptz not null default now());
    create table app_private.test_gate(user_id uuid primary key, in_app bool, push bool);
    create function app_private.notify_gate_v1(p_user uuid, p_org uuid, p_event text, p_amount numeric default null)
      returns table(g_in_app boolean, g_push boolean) language sql stable as $$
      select coalesce((select g.in_app from app_private.test_gate g where g.user_id = p_user), true),
             coalesce((select g.push from app_private.test_gate g where g.user_id = p_user), true) $$;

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

  await db.exec(`
    insert into public.organizations(id, slug, created_at) values ('${ORG}', 'org-qa', '2026-01-01'), ('${ORG2}', 'org-qa-2', '2026-01-02');
    insert into auth.users select unnest(array['${OWNER}','${MGR_A}','${MGR_B}','${PARTNER}','${OWNER2}','${MGR2}'])::uuid;
    insert into public.organization_memberships(organization_id, user_id, status, activated_at) values
      ('${ORG}','${OWNER}','ACTIVE', now()), ('${ORG}','${MGR_A}','ACTIVE', now()), ('${ORG}','${MGR_B}','ACTIVE', now()),
      ('${ORG}','${PARTNER}','ACTIVE', now()), ('${ORG2}','${OWNER2}','ACTIVE', now()), ('${ORG2}','${MGR2}','ACTIVE', now());
    insert into app_private.test_owners values ('${ORG}','${OWNER}'), ('${ORG2}','${OWNER2}');
    insert into app_private.test_team values ('${ORG}','${MGR_A}'), ('${ORG}','${MGR_B}'), ('${ORG2}','${MGR2}');
    insert into public.profiles values ('${OWNER}','Chủ QA'), ('${MGR_A}','Quản lý A'), ('${MGR_B}','Quản lý B'),
      ('${OWNER2}','Chủ QA 2'), ('${MGR2}','Quản lý 2');
    insert into public.buildings(id, organization_id, name, is_virtual, deleted_at, status) values
      ('${B.A1}','${ORG}','Toà A1',false,null,'ACTIVE'), ('${B.A2}','${ORG}','Toà A2',false,null,'ACTIVE'),
      ('${B.B3}','${ORG}','Toà B3',false,null,'ACTIVE'), ('${B.NONE}','${ORG}','Toà chưa giao',false,null,'ACTIVE'),
      ('${B.EXCL}','${ORG}','Toà loại trừ',false,null,'ACTIVE'), ('${B.VIRT}','${ORG}','Kho ảo',true,null,'ACTIVE'),
      ('${B.DEL}','${ORG}','Toà đã xoá',false,now(),'ACTIVE'), ('${B.EMPTY}','${ORG}','Toà trống',false,null,'ACTIVE'),
      ('${B.OFF}','${ORG}','Toà ngừng',false,null,'INACTIVE'), ('${B.A10}','${ORG}','Toà A10',false,null,'ACTIVE'),
      ('${B.B11}','${ORG}','Toà B11',false,null,'ACTIVE'), ('${B.X1}','${ORG2}','Toà X1',false,null,'ACTIVE');
    insert into public.rooms(building_id, organization_id, name, status)
      select b.id, b.organization_id, 'P1', 'OCCUPIED' from public.buildings b where b.id <> '${B.EMPTY}';
  `);
  // Phiên FULL trước giai đoạn thử (người A làm thay cho mọi toà — không ảnh hưởng luật đến hạn).
  for (const [b, d] of [
    [B.A1, "2026-12-14"],
    [B.A2, "2026-12-16"],
    [B.B3, "2026-12-15"],
    [B.EXCL, "2026-12-01"],
    [B.OFF, "2026-12-01"],
    [B.A10, "2026-12-17"],
    [B.B11, "2026-12-18"],
    [B.X1, "2026-12-14"],
  ] as const) {
    await db.query(
      `insert into public.inspection_sessions(user_id, building_id, session_date, type, status, organization_id)
       select $1, $2, $3::date, 'FULL', 'passed', b.organization_id from public.buildings b where b.id = $2`,
      [MGR_A, b, d],
    );
  }

  await today("2026-12-18");
  await db.exec(D1B);
  await db.exec(LICH);
  await db.exec(readFileSync("scripts/tests/fixture-duty-permissions.sql", "utf8"));
  await db.exec(DUTY);
  await db.exec(ROUTE);
  // Người phụ trách theo ca thử (ghi thẳng như chủ đã chọn trên màn).
  await db.exec(`
    delete from public.building_duties;
    insert into public.building_duties(building_id, organization_id, manager_user_id, excluded, excluded_reason) values
      ('${B.A1}','${ORG}','${MGR_A}',false,null), ('${B.A2}','${ORG}','${MGR_A}',false,null),
      ('${B.B3}','${ORG}','${MGR_B}',false,null), ('${B.NONE}','${ORG}',null,false,null),
      ('${B.EXCL}','${ORG}',null,true,'Chủ bỏ ra ngoài'), ('${B.EMPTY}','${ORG}','${MGR_A}',false,null),
      ('${B.OFF}','${ORG}','${MGR_A}',false,null), ('${B.A10}','${ORG}','${MGR_A}',false,null),
      ('${B.B11}','${ORG}','${MGR_B}',false,null), ('${B.X1}','${ORG2}','${MGR2}',false,null);
  `);
  // Hai lượt: migration D1C phải idempotent.
  for (let i = 0; i < 2; i++) {
    await db.exec(C1);
    await db.exec(C2);
    await db.exec(C3);
    await db.exec(C4);
  }
}, 120_000);

afterAll(async () => {
  await db.close();
});

describe("migration", () => {
  it("thân org_work_settings_defaults_v1 lạ ⇒ file 1/4 dừng; công tắc mới mặc định tắt", async () => {
    expect(await scalar<Json>("select app_private.org_work_settings_defaults_v1()->'flags' as v")).toMatchObject({
      autogen: false,
      inspection_jobs: false,
      morning_digest: false,
    });
    await db.exec("begin");
    try {
      await db.exec(
        "create or replace function app_private.org_work_settings_defaults_v1() returns jsonb language sql immutable as $$ select '{}'::jsonb $$",
      );
      const body = C1.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
      await expect(db.exec(body)).rejects.toMatchObject({ code: "55000" });
    } finally {
      await db.exec("rollback");
    }
  });

  it("client không ghi được lịch sử đổi hạn / sổ lỗi; hàm nội bộ không mở cho client", async () => {
    expect(await scalar<boolean>("select has_table_privilege('authenticated','public.job_deadline_changes','INSERT') as v")).toBe(false);
    expect(await scalar<boolean>("select has_table_privilege('authenticated','app_private.job_autogen_errors','SELECT') as v")).toBe(false);
    for (const fn of [
      "app_private.job_autogen_run_v1(uuid,timestamptz)",
      "app_private.job_autogen_tick_v1(timestamptz)",
      "app_private.job_deadline_shift_v1(uuid,timestamptz,text,uuid,text,text)",
      "app_private.job_autogen_inspection_due_v1(uuid,timestamptz)",
    ]) {
      expect(await scalar<boolean>("select has_function_privilege('authenticated', $1, 'EXECUTE') as v", [fn])).toBe(false);
    }
    for (const fn of ["public.owner_review_queue_v1(uuid)", "public.owner_handle_held_job_v1(uuid,text,text,timestamptz)"]) {
      expect(await scalar<boolean>("select has_function_privilege('anon', $1, 'EXECUTE') as v", [fn])).toBe(false);
      expect(await scalar<boolean>("select has_function_privilege('authenticated', $1, 'EXECUTE') as v", [fn])).toBe(true);
    }
  });
});

// Review 18/12, S6: lượt nền chịu thua người dùng khi tranh khoá. PGlite chỉ có một phiên nên không dựng được tranh khoá
// thật; ca này khoá cấu hình (lock_timeout, khoá thử, SKIP LOCKED) và giữ nguyên đường của người dùng.
describe("khoá chéo giữa lượt nền và người dùng (S6)", () => {
  const src = (sig: string) => scalar<string>("select prosrc as v from pg_proc where oid = $1::regprocedure", [sig]);
  it("lượt nền: lock_timeout 200ms, khoá công ty kiểu thử; vòng quét nền SKIP LOCKED; trigger FULL vẫn đợi khoá", async () => {
    expect(
      await scalar<string[]>("select proconfig as v from pg_proc where oid = 'app_private.job_autogen_run_v1(uuid,timestamptz)'::regprocedure"),
    ).toContain("lock_timeout=200ms");
    const run = await src("app_private.job_autogen_run_v1(uuid,timestamptz)");
    expect(run).toContain("pg_try_advisory_xact_lock");
    expect(run).not.toMatch(/pg_advisory_xact_lock\(/);
    expect((await src("app_private.job_leave_sweep_v1(uuid,timestamptz)")).match(/SKIP LOCKED/g)).toHaveLength(2);
    expect(await src("app_private.job_holiday_shift_v1(uuid,timestamptz)")).toContain("SKIP LOCKED");
    expect((await src("app_private.job_autogen_inspection_due_v1(uuid,timestamptz)")).match(/SKIP LOCKED/g)).toHaveLength(2);
    // Dùng chung với trigger z50_inspection_full_done_jobs (complete_inspection): không đổi.
    expect(await src("app_private.inspection_jobs_complete_v1(uuid,uuid)")).not.toContain("SKIP LOCKED");
    // Ngoài lượt nền, phiên không mang lock_timeout ngắn.
    expect(await scalar<string>("select current_setting('lock_timeout') as v")).not.toBe("200ms");
  });
});

describe("luật đến hạn = tuyến v5_route_candidates (bucket 0)", () => {
  it("từng ngày 14/12–31/12, kể cả Chủ nhật và một ngày lễ thử, hai công ty, nhịp 6 và 7", async () => {
    // So với thân tuyến đang sống (cùng kết quả bản cũ, lập kế hoạch nhanh hơn nên không chạm mốc 5 giây khi máy bận).
    await db.exec(original("20261223024715_tuyen_va_quyen_nhanh_hon", "v5_route_candidates", "$function$"));
    await db.query("insert into public.salary_holidays(organization_id, user_id, holiday_date) values ($1, $2, '2026-12-29')", [
      ORG,
      OWNER,
    ]);
    await db.query("insert into public.salary_holidays(organization_id, user_id, holiday_date) values ($1, $2, '2026-12-29')", [
      ORG2,
      OWNER2,
    ]);
    let compared = 0;
    let dueSeen = 0;
    try {
      for (let d = 14; d <= 31; d++) {
        const day = `2026-12-${String(d).padStart(2, "0")}`;
        await today(day);
        for (const [org, mgr] of [
          [ORG, MGR_A],
          [ORG, MGR_B],
          [ORG2, MGR2],
        ] as const) {
          const route = (
            await db.query<{ building_id: string; priority_bucket: number }>(
              "select building_id, priority_bucket from public.v5_route_candidates($1)",
              [mgr],
            )
          ).rows;
          const mine = new Set(
            (
              await db.query<{ building_id: string }>(
                "select building_id from public.building_duties where manager_user_id = $1 and not excluded",
                [mgr],
              )
            ).rows.map((r) => r.building_id),
          );
          const fromRoute = route.filter((r) => r.priority_bucket === 0 && mine.has(r.building_id)).map((r) => r.building_id).sort();
          const fromDue = (
            await db.query<{ building_id: string }>(
              "select building_id from app_private.inspection_due_buildings_v1($1, $2::date) where manager_user_id = $3",
              [org, day, mgr],
            )
          ).rows
            .map((r) => r.building_id)
            .sort();
          expect({ day, mgr, due: fromDue }).toEqual({ day, mgr, due: fromRoute });
          compared++;
          dueSeen += fromDue.length;
        }
      }
    } finally {
      await db.query("delete from public.salary_holidays where holiday_date = '2026-12-29'");
      await today("2026-12-18");
    }
    expect(compared).toBe(54);
    expect(dueSeen).toBeGreaterThan(10); // lưới có ca đến hạn thật, không xanh rỗng
  });

  it("T1.4: hạn FULL rơi Chủ nhật 20/12 ⇒ đến hạn thứ Hai 21/12; Chủ nhật không toà nào đến hạn", async () => {
    const due = async (day: string) =>
      (await db.query<{ building_id: string; full_days: number }>(
        "select building_id, full_days from app_private.inspection_due_buildings_v1($1, $2::date)",
        [ORG, day],
      )).rows;
    expect((await due("2026-12-19")).map((r) => r.building_id)).not.toContain(B.A1);
    expect(await due("2026-12-20")).toEqual([]);
    expect((await due("2026-12-21")).find((r) => r.building_id === B.A1)).toMatchObject({ full_days: 7 });
  });

  it("T1.11: toà loại trừ, ảo, xoá mềm, ngừng, không phòng không bao giờ đến hạn", async () => {
    const ids = (
      await db.query<{ building_id: string }>(
        "select building_id from app_private.inspection_due_buildings_v1($1, '2026-12-28')",
        [ORG],
      )
    ).rows.map((r) => r.building_id);
    for (const b of [B.EXCL, B.VIRT, B.DEL, B.OFF, B.EMPTY]) expect(ids).not.toContain(b);
    expect(ids).toContain(B.NONE);
  });
});

describe("bộ sinh việc", () => {
  it("công tắc tắt ⇒ không sinh, không gửi gì (cả lượt của lịch)", async () => {
    expect(await run(ORG, at("2026-12-21"))).toEqual({ organization_id: ORG, enabled: false });
    expect(await scalar<Json>("select app_private.job_autogen_tick_v1($1::timestamptz) as v", [at("2026-12-21")])).toEqual({
      runs: 0,
      failed: 0,
    });
    expect(await count("select 1 from public.jobs")).toBe(0);
    expect(await count("select 1 from public.job_sources")).toBe(0);
    expect(await count("select 1 from public.notifications")).toBe(0);
  });

  it("bật autogen mà chưa bật inspection_jobs ⇒ không sinh việc kiểm tra", async () => {
    await flags(ORG, { autogen: true });
    const r = await run(ORG, at("2026-12-21"));
    expect(r).toMatchObject({ enabled: true });
    expect(r).not.toHaveProperty("INSPECTION_DUE");
    expect(await count("select 1 from public.jobs")).toBe(0);
  });

  it("Thứ Bảy 19/12: toà chưa giao sinh việc UNASSIGNED (không ai nhận, người tạo là chủ)", async () => {
    await flags(ORG, { inspection_jobs: true });
    const r = await run(ORG, at("2026-12-19"));
    expect(r.INSPECTION_DUE).toMatchObject({ workday: true, created: 1, held: 1 });
    const [j] = await inspectionJob(B.NONE);
    expect(j).toMatchObject({
      status: "IN_PROGRESS",
      assignee_id: null,
      user_id: OWNER,
      held_reason: "UNASSIGNED",
      source_kind: "SYSTEM",
      state: "OPEN",
      source_key: `building:${B.NONE}:none`,
    });
  });

  it("Chủ nhật 20/12 không sinh; thứ Hai 21/12 sinh A1 (T1.4, hạn cuối ngày 21/12) và B3", async () => {
    expect((await run(ORG, at("2026-12-20"))).INSPECTION_DUE).toMatchObject({ workday: false, created: 0 });
    const r = await run(ORG, at("2026-12-21"));
    expect(r.INSPECTION_DUE).toMatchObject({ created: 2, held: 0 });
    const [a1] = await inspectionJob(B.A1);
    expect(a1).toMatchObject({ assignee_id: MGR_A, user_id: MGR_A, held_reason: null, source_key: `building:${B.A1}:2026-12-14` });
    expect(iso(a1.deadline)).toBe("2026-12-21T16:59:59.999Z");
    expect((await inspectionJob(B.B3))[0]).toMatchObject({ assignee_id: MGR_B });
    // Việc máy sinh không có thông báo giao việc (không JWT) và loại máy không bật lại.
    expect(await scalar<boolean>("select is_active as v from public.job_types where organization_id = $1 and system_key = 'kiem_tra_nha'", [ORG])).toBe(false);
  });

  it("T1.2: chạy lại cùng ngày (và lượt của lịch) không thêm việc nào", async () => {
    const before = await count("select 1 from public.jobs");
    expect((await run(ORG, at("2026-12-21", "00:30"))).INSPECTION_DUE).toMatchObject({ created: 0, due: 3 });
    expect(await scalar<Json>("select app_private.job_autogen_tick_v1($1::timestamptz) as v", [at("2026-12-21", "00:45")])).toEqual({
      runs: 1,
      failed: 0,
    });
    expect(await count("select 1 from public.jobs")).toBe(before);
    expect(await count("select 1 from public.job_sources")).toBe(before);
  });

  it("T1.12: FULL hoàn tất ⇒ việc tự xong thật; không thưởng, ngày công đánh dấu đúng một lần", async () => {
    await db.exec("delete from public.test_calls");
    const session = await fullDone(B.A1, "2026-12-21");
    const [a1] = await inspectionJob(B.A1);
    expect(a1).toMatchObject({ status: "COMPLETED", system_close_reason: null, exclude_from_salary: true, state: "DONE" });
    expect(a1.completion_time).not.toBeNull();
    expect(
      (await db.query<{ fn: string; ref: string }>("select fn, ref from public.test_calls")).rows,
    ).toEqual([{ fn: "v5_tick_attendance", ref: session }]);
    // Ngày sau: kỳ mới tính từ 21/12 ⇒ không sinh lại A1; A2 đến hạn 22/12.
    const r = await run(ORG, at("2026-12-22"));
    expect(r.INSPECTION_DUE).toMatchObject({ created: 1 });
    expect(await inspectionJob(B.A1)).toHaveLength(1);
    expect(await inspectionJob(B.A2)).toHaveLength(1);
    // Việc cũ chưa làm (B3, hạn 21/12) vẫn một việc, không đẻ thêm mỗi ngày.
    expect(await inspectionJob(B.B3)).toHaveLength(1);
    expect(await count("select 1 from public.test_calls where fn <> 'v5_tick_attendance'")).toBe(0);
  });

  it("phiên QUICK hay FULL chưa passed không làm việc xong; trigger không bao giờ làm hỏng phiên", async () => {
    await db.query(
      `insert into public.inspection_sessions(user_id, building_id, session_date, type, status, organization_id)
       values ($1, $2, '2026-12-22', 'QUICK', 'quick_done', $3)`,
      [MGR_A, B.A2, ORG],
    );
    expect((await inspectionJob(B.A2))[0].status).toBe("IN_PROGRESS");
    // Hỏng phần đóng việc (bảng sổ nguồn bị khoá quyền tạm) ⇒ phiên vẫn passed, lỗi vào sổ.
    await db.exec("begin");
    try {
      await db.exec("alter table public.job_sources rename to job_sources_tmp");
      const id = await scalar<string>(
        `insert into public.inspection_sessions(user_id, building_id, session_date, type, status, organization_id)
         values ($1, $2, '2026-12-22', 'FULL', 'open', $3) returning id as v`,
        [MGR_A, B.A2, ORG],
      );
      await db.query("update public.inspection_sessions set status = 'passed' where id = $1", [id]);
      expect(await scalar<string>("select status as v from public.inspection_sessions where id = $1", [id])).toBe("passed");
      expect(await count("select 1 from app_private.job_autogen_errors where source = 'INSPECTION_DONE'")).toBe(1);
    } finally {
      await db.exec("rollback");
    }
    expect((await inspectionJob(B.A2))[0].status).toBe("IN_PROGRESS");
  });
});

describe("nghỉ phép, hộp chờ quyết của chủ (T1.5)", () => {
  let m1 = "";
  let m2 = "";
  it("A nghỉ 23/12: hai việc hạn 23/12 bị giữ ngay khi duyệt phép; lượt 23/12 sinh việc kiểm tra A10 cũng giữ ⇒ 3 việc LEAVE", async () => {
    m1 = await manualJob(ORG, MGR_A, "Việc tay 1", "2026-12-23T10:00:00+07:00");
    m2 = await manualJob(ORG, MGR_A, "Việc tay 2", "2026-12-23T17:00:00+07:00");
    const other = await manualJob(ORG, MGR_A, "Việc hạn ngày khác", "2026-12-24T10:00:00+07:00");
    await db.query(
      "insert into public.salary_attendance_day(user_id, work_date, status, organization_id) values ($1, '2026-12-23', 'pending_leave', $2)",
      [MGR_A, ORG],
    );
    expect(await count("select 1 from public.jobs where held_reason = 'LEAVE'")).toBe(0);
    await db.query("update public.salary_attendance_day set status = 'leave_approved' where user_id = $1 and work_date = '2026-12-23'", [MGR_A]);
    expect(await count("select 1 from public.jobs where held_reason = 'LEAVE'")).toBe(2);

    const r = await run(ORG, at("2026-12-23"));
    expect(r.INSPECTION_DUE).toMatchObject({ created: 1, held: 1 });
    expect((await inspectionJob(B.A10))[0]).toMatchObject({ assignee_id: MGR_A, held_reason: "LEAVE" });
    const held = await scalar<Json[]>(
      "select jsonb_agg(jsonb_build_object('id', id, 'assignee', assignee_id, 'deadline', deadline)) as v from public.jobs where held_reason = 'LEAVE'",
    );
    expect(held).toHaveLength(3);
    // Không đổi người nhận, không đổi hạn.
    expect(held.every((h) => h.assignee === MGR_A)).toBe(true);
    expect(await scalar<string | null>("select held_reason as v from public.jobs where id = $1", [other])).toBeNull();
  });

  it("hộp chủ: 3 việc LEAVE của A (ngày đi làm lại 24/12) + việc UNASSIGNED; việc giữ không hiện ở tin sáng", async () => {
    await today("2026-12-23");
    const q = await queue(OWNER);
    expect(q.version).toBe(1);
    const leave = q.held_jobs.filter((h) => h.held_reason === "LEAVE");
    expect(leave).toHaveLength(3);
    expect(leave.every((h) => h.assignee_id === MGR_A && h.return_day === "2026-12-24" && h.leave_day === "2026-12-23")).toBe(true);
    expect(leave.filter((h) => h.source_type === "INSPECTION_DUE" && h.system_key === "kiem_tra_nha")).toHaveLength(1);
    expect(q.held_jobs.filter((h) => h.held_reason === "UNASSIGNED")).toHaveLength(1);
    expect(q.held_jobs[0].held_reason).toBe("LEAVE");
  });

  it("Hoãn lại cho A ⇒ hạn sang 24/12 (giữ giờ), postpone_count không đổi, có dòng LEAVE_DEFER; bấm lại ⇒ PT409", async () => {
    const before = await scalar<string>("select original_deadline::text as v from public.jobs where id = $1", [m1]);
    const r = await handle(OWNER, m1, "DEFER_TO_STAFF");
    expect(r).toMatchObject({ action: "DEFER_TO_STAFF", return_day: "2026-12-24", assignee_id: MGR_A });
    const j = await db.query<{ deadline: string; postpone_count: number; held_reason: string | null; original_deadline: string }>(
      "select deadline::text, postpone_count, held_reason, original_deadline::text from public.jobs where id = $1",
      [m1],
    );
    expect(iso(j.rows[0].deadline)).toBe("2026-12-24T03:00:00.000Z");
    expect(j.rows[0]).toMatchObject({ postpone_count: 0, held_reason: null, original_deadline: before });
    expect(
      (await db.query("select kind, seq, status, actor_id, reason_group from public.job_deadline_changes where job_id = $1", [m1])).rows,
    ).toEqual([{ kind: "LEAVE_DEFER", seq: 1, status: "APPLIED", actor_id: OWNER, reason_group: "LEAVE" }]);
    expect(await code(handle(OWNER, m1, "DEFER_TO_STAFF"))).toBe("PT409");
  });

  it("chống ghi đè: updated_at cũ ⇒ PT409; hoãn việc UNASSIGNED ⇒ 22023; đóng không lý do ⇒ 22023", async () => {
    const q = await queue(OWNER);
    const m2row = q.held_jobs.find((h) => h.job_id === m2)!;
    expect(await code(handle(OWNER, m2, "TAKE", null, "2020-01-01T00:00:00Z"))).toBe("PT409");
    const unassigned = q.held_jobs.find((h) => h.held_reason === "UNASSIGNED")!;
    expect(await code(handle(OWNER, unassigned.job_id, "DEFER_TO_STAFF"))).toBe("22023");
    const a10 = q.held_jobs.find((h) => h.source_type === "INSPECTION_DUE")!;
    expect(await code(handle(OWNER, a10.job_id, "CLOSE", "   "))).toBe("22023");
    expect(await code(handle(OWNER, m2, "BOGUS"))).toBe("22023");
    // Chủ nhận việc với đúng updated_at đang xem.
    expect(await handle(OWNER, m2, "TAKE", null, m2row.updated_at)).toMatchObject({ assignee_id: OWNER, status: "IN_PROGRESS" });
    expect(await scalar<string | null>("select held_reason as v from public.jobs where id = $1", [m2])).toBeNull();
  });

  it("Đóng việc: COMPLETED + OWNER_CLOSED, không thưởng, sổ nguồn SYSTEM_CLOSED, ghi lý do", async () => {
    const [a10] = await inspectionJob(B.A10);
    const r = await handle(OWNER, a10.id, "CLOSE", "Toà đang sửa, tuần sau kiểm");
    expect(r).toMatchObject({ status: "COMPLETED" });
    expect((await inspectionJob(B.A10))[0]).toMatchObject({
      status: "COMPLETED",
      system_close_reason: "OWNER_CLOSED",
      exclude_from_salary: true,
      state: "SYSTEM_CLOSED",
    });
    expect(await scalar<string>("select completion_description as v from public.jobs where id = $1", [a10.id])).toContain(
      "Toà đang sửa",
    );
    expect(await count("select 1 from app_private.job_hold_actions")).toBe(3);
  });

  it("quyền: người không phải chủ, chủ công ty khác, anon đều bị từ chối", async () => {
    expect(await code(queue(MGR_A))).toBe("42501");
    expect(await code(queue(PARTNER))).toBe("42501");
    expect(await code(queue(OWNER2))).toBe("42501");
    expect(await code(queue(OWNER, ORG2))).toBe("42501");
    expect(await code(asUser(null, () => db.query("select public.owner_review_queue_v1($1)", [ORG])))).toBe("42501");
    const unassigned = (await queue(OWNER)).held_jobs.find((h) => h.held_reason === "UNASSIGNED")!;
    expect(await code(handle(MGR_A, unassigned.job_id, "TAKE"))).toBe("42501");
    expect(await code(handle(OWNER2, unassigned.job_id, "TAKE"))).toBe("42501");
    // Lịch sử đổi hạn: thành viên cùng công ty đọc được, công ty khác không.
    expect(await asUser(MGR_A, () => count("select 1 from public.job_deadline_changes"))).toBe(1);
    expect(await asUser(OWNER2, () => count("select 1 from public.job_deadline_changes"))).toBe(0);
  });

  it("huỷ duyệt phép (đổi trạng thái hoặc xoá dòng) ⇒ trả việc đang giữ; công tắc tắt thì duyệt phép không giữ gì", async () => {
    const j1 = await manualJob(ORG, MGR_B, "B việc 26/12", "2026-12-26T09:00:00+07:00");
    await db.query(
      "insert into public.salary_attendance_day(user_id, work_date, status, organization_id) values ($1, '2026-12-26', 'leave_approved', $2)",
      [MGR_B, ORG],
    );
    expect(await scalar<string>("select held_reason as v from public.jobs where id = $1", [j1])).toBe("LEAVE");
    await db.query("update public.salary_attendance_day set status = 'pending' where user_id = $1 and work_date = '2026-12-26'", [MGR_B]);
    expect(await scalar<string | null>("select held_reason as v from public.jobs where id = $1", [j1])).toBeNull();
    await db.query("update public.salary_attendance_day set status = 'leave_approved' where user_id = $1 and work_date = '2026-12-26'", [MGR_B]);
    expect(await scalar<string>("select held_reason as v from public.jobs where id = $1", [j1])).toBe("LEAVE");
    await db.query("delete from public.salary_attendance_day where user_id = $1 and work_date = '2026-12-26'", [MGR_B]);
    expect(await scalar<string | null>("select held_reason as v from public.jobs where id = $1", [j1])).toBeNull();

    // Công ty 2 chưa bật bộ sinh: duyệt phép không giữ việc.
    const j2 = await manualJob(ORG2, MGR2, "Việc công ty 2", "2026-12-24T09:00:00+07:00", OWNER2);
    await db.query(
      "insert into public.salary_attendance_day(user_id, work_date, status, organization_id) values ($1, '2026-12-24', 'leave_approved', $2)",
      [MGR2, ORG2],
    );
    expect(await scalar<string | null>("select held_reason as v from public.jobs where id = $1", [j2])).toBeNull();
  });

});

describe("ngày lễ nhập sau, giao toà, nguồn mất, lỗi một nguồn", () => {
  it("ngày lễ nhập sau khi việc đã sinh ⇒ dời sang ngày làm kế tiếp, ghi HOLIDAY_SHIFT, không tăng số lần dời", async () => {
    expect((await run(ORG, at("2026-12-24"))).INSPECTION_DUE).toMatchObject({ created: 1 });
    const [b11] = await inspectionJob(B.B11);
    expect(iso(b11.deadline)).toBe("2026-12-24T16:59:59.999Z");
    await db.query("insert into public.salary_holidays(organization_id, user_id, holiday_date) values ($1, $2, '2026-12-24')", [
      ORG,
      OWNER,
    ]);
    expect((await run(ORG, at("2026-12-24", "08:00"))).HOLIDAY_SHIFT).toEqual({ shifted: 1 });
    const [after] = await inspectionJob(B.B11);
    expect(iso(after.deadline)).toBe("2026-12-25T16:59:59.999Z");
    expect(after.postpone_count).toBe(0);
    expect(iso(after.original_deadline)).toBe("2026-12-24T16:59:59.999Z");
    expect(
      (await db.query("select kind, reason_group, actor_id from public.job_deadline_changes where job_id = $1", [b11.id])).rows,
    ).toEqual([{ kind: "HOLIDAY_SHIFT", reason_group: "HOLIDAY", actor_id: null }]);
    // Việc tay (không phải máy sinh) không bị dời.
    expect((await run(ORG, at("2026-12-24", "08:15"))).HOLIDAY_SHIFT).toEqual({ shifted: 0 });
    await db.query("delete from public.salary_holidays where holiday_date = '2026-12-24'");
  });

  it("toà vừa được giao người phụ trách ⇒ việc UNASSIGNED giao người đó; toà bị loại trừ ⇒ máy đóng SOURCE_GONE", async () => {
    await db.query("update public.building_duties set manager_user_id = $1 where building_id = $2", [MGR_B, B.NONE]);
    expect((await run(ORG, at("2026-12-25"))).INSPECTION_DUE).toMatchObject({ assigned: 1 });
    expect((await inspectionJob(B.NONE))[0]).toMatchObject({ assignee_id: MGR_B, held_reason: null });

    await db.query("update public.building_duties set excluded = true, excluded_reason = 'thử' where building_id = $1", [B.B3]);
    expect((await run(ORG, at("2026-12-25", "00:30"))).INSPECTION_DUE).toMatchObject({ closed: 1 });
    expect((await inspectionJob(B.B3))[0]).toMatchObject({
      status: "COMPLETED",
      system_close_reason: "SOURCE_GONE",
      exclude_from_salary: true,
      state: "SYSTEM_CLOSED",
    });
    await db.query("update public.building_duties set excluded = false, excluded_reason = null where building_id = $1", [B.B3]);
  });

  it("lỗi một nguồn không làm hỏng bước khác; lỗi ghi sổ", async () => {
    await db.query("insert into app_private.test_cfg values ($1, '{\"coverage_v5\":{\"full_interval_days\":\"abc\"}}')", [ORG]);
    try {
      const r = await run(ORG, at("2026-12-26"));
      expect(r.INSPECTION_DUE).toEqual({ error: "22P02" });
      expect(r.LEAVE).toMatchObject({ held: expect.any(Number) });
      expect(r.HOLIDAY_SHIFT).toEqual({ shifted: 0 });
      expect(await count("select 1 from app_private.job_autogen_errors where source = 'INSPECTION_DUE' and sqlstate = '22P02'")).toBe(1);
    } finally {
      await db.query("delete from app_private.test_cfg where org = $1", [ORG]);
    }
  });
});

describe("lưới an toàn của lượt quét phép", () => {
  it("lượt quét trả việc giữ sai (phép bị huỷ bằng đường trigger không thấy) và giữ việc tạo sau khi duyệt", async () => {
    const j = await manualJob(ORG, MGR_B, "B việc 28/12", "2026-12-28T09:00:00+07:00");
    await db.exec("alter table public.salary_attendance_day disable trigger z50_leave_hold_jobs");
    await db.query(
      "insert into public.salary_attendance_day(user_id, work_date, status, organization_id) values ($1, '2026-12-28', 'leave_approved', $2)",
      [MGR_B, ORG],
    );
    expect(await scalar<string | null>("select held_reason as v from public.jobs where id = $1", [j])).toBeNull();
    expect((await run(ORG, at("2026-12-28"))).LEAVE).toMatchObject({ held: 1 });
    expect(await scalar<string>("select held_reason as v from public.jobs where id = $1", [j])).toBe("LEAVE");
    await db.query("delete from public.salary_attendance_day where user_id = $1 and work_date = '2026-12-28'", [MGR_B]);
    await db.exec("alter table public.salary_attendance_day enable trigger z50_leave_hold_jobs");
    expect((await run(ORG, at("2026-12-28", "00:30"))).LEAVE).toMatchObject({ released: 1 });
    expect(await scalar<string | null>("select held_reason as v from public.jobs where id = $1", [j])).toBeNull();
  });
});

// Review 18/12, S4 — MẶC ĐỊNH TẠM chờ chủ xác nhận, sau công tắc flags.leave_auto_return (mặc định tắt).
describe("máy trả việc giữ vì phép khi người nghỉ đi làm lại (S4)", () => {
  it("tắt: việc vẫn giữ; bật: ngày làm đầu tiên sau kỳ nghỉ trả về, hạn hôm đó (giữ giờ), một dòng LEAVE_DEFER máy ghi, không tăng số lần dời", async () => {
    expect(await scalar<boolean>("select app_private.org_work_settings_defaults_v1()->'flags'->'leave_auto_return' = 'false'::jsonb as v")).toBe(true);
    const j1 = await manualJob(ORG, MGR_B, "B việc 05/01", "2027-01-05T10:00:00+07:00");
    const j2 = await manualJob(ORG, MGR_B, "B việc 06/01", "2027-01-06T15:00:00+07:00");
    for (const d of ["2027-01-05", "2027-01-06"]) {
      await db.query(
        "insert into public.salary_attendance_day(user_id, work_date, status, organization_id) values ($1, $2, 'leave_approved', $3)",
        [MGR_B, d, ORG],
      );
    }
    const state = (id: string) =>
      db
        .query<{ held_reason: string | null; deadline: string; postpone_count: number }>(
          "select held_reason, deadline::text, postpone_count from public.jobs where id = $1",
          [id],
        )
        .then((r) => ({ ...r.rows[0], deadline: iso(r.rows[0].deadline) }));
    const changes = (id: string) =>
      db
        .query("select kind, seq, actor_id, reason_group from public.job_deadline_changes where job_id = $1 order by seq", [id])
        .then((r) => r.rows);
    try {
      expect((await state(j1)).held_reason).toBe("LEAVE");
      expect((await state(j2)).held_reason).toBe("LEAVE");
      // Công tắc tắt: đi làm lại 07/01 mà chủ chưa xử lý ⇒ vẫn giữ (hành vi đợt 1 như cũ).
      expect((await run(ORG, at("2027-01-07"))).LEAVE).toMatchObject({ returned: 0 });
      expect((await state(j1)).held_reason).toBe("LEAVE");

      await flags(ORG, { leave_auto_return: true });
      // Còn nghỉ hôm nay ⇒ chưa trả.
      expect((await run(ORG, at("2027-01-06"))).LEAVE).toMatchObject({ returned: 0 });
      expect((await state(j1)).held_reason).toBe("LEAVE");

      expect((await run(ORG, at("2027-01-07"))).LEAVE).toMatchObject({ returned: 2 });
      expect(await state(j1)).toEqual({ held_reason: null, deadline: "2027-01-07T03:00:00.000Z", postpone_count: 0 });
      expect(await state(j2)).toEqual({ held_reason: null, deadline: "2027-01-07T08:00:00.000Z", postpone_count: 0 });
      const one = [{ kind: "LEAVE_DEFER", seq: 1, actor_id: null, reason_group: "LEAVE" }];
      expect(await changes(j1)).toEqual(one);
      expect(await changes(j2)).toEqual(one);
      // Chạy lại cùng ngày: không trả lần hai, không thêm dòng.
      expect((await run(ORG, at("2027-01-07", "00:30"))).LEAVE).toMatchObject({ returned: 0 });
      expect(await changes(j1)).toEqual(one);
    } finally {
      await flags(ORG, { leave_auto_return: false });
      await db.query("delete from public.salary_attendance_day where user_id = $1 and work_date in ('2027-01-05', '2027-01-06')", [MGR_B]);
      await db.query("delete from public.job_deadline_changes where job_id in ($1, $2)", [j1, j2]);
      await db.query("delete from public.jobs where id in ($1, $2)", [j1, j2]);
    }
  });
});

describe("tin tóm tắt buổi sáng", () => {
  it("chỉ chạy khi bật morning_digest; 07:00–11:00 ngày làm; một tin / người / ngày; bỏ người nghỉ, người tắt thông báo việc", async () => {
    await db.exec("delete from public.notifications");
    expect(await run(ORG, at("2026-12-28", "07:30"))).not.toHaveProperty("MORNING_DIGEST");
    await flags(ORG, { morning_digest: true });
    expect((await run(ORG, at("2026-12-28", "06:30"))).MORNING_DIGEST).toEqual({ skipped: "outside_window" });
    expect((await run(ORG, at("2026-12-27", "07:30"))).MORNING_DIGEST).toEqual({ skipped: "day_off" });

    // Người nhận: ai có việc mở, không bị giữ, hạn tới hết 28/12.
    const expected = (
      await db.query<{ assignee_id: string; n: number }>(
        `select assignee_id, count(*)::int as n from public.jobs
          where organization_id = $1 and status = 'IN_PROGRESS' and held_reason is null and assignee_id is not null
            and deadline < '2026-12-29T00:00:00+07:00' group by assignee_id order by assignee_id`,
        [ORG],
      )
    ).rows;
    expect(expected.length).toBeGreaterThanOrEqual(2);
    // Người thứ nhất nghỉ phép 28/12; người thứ hai tắt thông báo việc.
    const [onLeave, muted, ...rest] = expected;
    await db.query(
      "insert into public.salary_attendance_day(user_id, work_date, status, organization_id) values ($1, '2026-12-28', 'leave_approved', $2)",
      [onLeave.assignee_id, ORG],
    );
    await db.query("insert into app_private.test_gate values ($1, false, false)", [muted.assignee_id]);
    try {
      const counts = (
        await db.query<{ assignee_id: string; n: number }>(
          `select assignee_id, count(*)::int as n from public.jobs
            where organization_id = $1 and status = 'IN_PROGRESS' and held_reason is null and assignee_id is not null
              and deadline < '2026-12-29T00:00:00+07:00' and assignee_id <> all($2::uuid[]) group by assignee_id order by assignee_id`,
          [ORG, [onLeave.assignee_id, muted.assignee_id]],
        )
      ).rows;
      const r1 = await run(ORG, at("2026-12-28", "07:30"));
      expect(r1.MORNING_DIGEST).toMatchObject({ sent: counts.length });
      const r2 = await run(ORG, at("2026-12-28", "09:00"));
      expect(r2.MORNING_DIGEST).toMatchObject({ sent: 0 });
      const sent = (
        await db.query<{ user_id: string; subject: string; push_state: string; metadata: Json }>(
          "select user_id, subject, push_state, metadata from public.notifications order by user_id",
        )
      ).rows;
      expect(sent.map((s) => s.user_id)).toEqual(counts.map((c) => c.assignee_id));
      for (const s of sent) {
        const n = counts.find((c) => c.assignee_id === s.user_id)!.n;
        expect(s.subject).toBe(`Hôm nay bạn có ${n} việc`);
        expect(s.push_state).toBe("QUEUED");
        expect(s.metadata).toMatchObject({ event: "MORNING_JOBS", date: "2026-12-28", url: "/my-day", count: n });
      }
      expect(counts.map((c) => c.assignee_id)).toEqual(rest.map((r) => r.assignee_id));
      // Chỉ mục duy nhất chặn cả đường chèn thẳng.
      expect(
        await code(
          db.query(
            `insert into public.notifications(user_id, organization_id, type, channel, status, content, metadata)
             values ($1, $2, 'ACTION_REQUIRED', 'IN_APP', 'PENDING', 'x', '{"event":"MORNING_JOBS","date":"2026-12-28"}')`,
            [sent[0].user_id, ORG],
          ),
        ),
      ).toBe("23505");
    } finally {
      await db.query("delete from public.salary_attendance_day where work_date = '2026-12-28'");
      await db.query("delete from app_private.test_gate");
    }
  });
});

// Review đợt 1, S2: việc chủ đóng / máy đóng (system_close_reason) mang status COMPLETED nhưng không ai làm — không được
// tính là việc xong, không làm mới lần ghé toà. Review lượt 2, B1: việc đang giữ (held_reason) không tính trễ, không nhắc
// người nhận. Migration 20261218123927 dựng từ thân production (md5 ghim).
describe("việc máy/chủ đóng không tính xong (S2), việc đang giữ không tính trễ (B1) — 20261218123927", () => {
  const S2 = mig("20261218123927_viec_may_dong_khong_tinh_xong");
  const S2_BODY = S2.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
  // [md5 thân production (đọc 18/12/2026), md5 thân sau migration]
  const FNS: Record<string, [string, string]> = {
    "app_private.staff_day_events_v1(uuid,date,uuid[])": ["2e7dc7dcccf0468ed34b80686675b3f3", "6bec5394813254364a7c9f6d2254585a"],
    "public.staff_day_team_v1(date,uuid)": ["e98711a9bfca2a4d19c44c30819c5f89", "f3fcec90c1337c00214b65e3e48f6e09"],
    "public.staff_day_calendar_v1(uuid,date)": ["bfd8cc5c808c4773e4c38a8157473498", "518272400c308a73ab93926c064b3b53"],
    "app_private.staff_period_overdue_v1(jsonb,date,date)": ["1c4003a8cd89725c93d3b2bc0582336f", "ad9b9576176268c3c3f2b674e81b942a"],
    "public.staff_period_report_v1(date,date,uuid)": ["51436b98531d47a7eac90b6b3c57866a", "1c6f331163015d72f65abb14c0c2ef29"],
    "public.staff_day_summary_v1(uuid,date)": ["f9eb2c6ee4c23cc41f47aba6654ebca1", "ff58e6ff6e32a1e6d6b812b3a409c43d"],
    "app_private.task_reminder_jobs_v1(uuid,uuid,text,date,integer)": [
      "f56377d49d6ae10d2db9a9843661876f",
      "f34290f29f7e016b769ca3b5e9e36ea5",
    ],
  };
  // Đúng các đoạn migration thêm vào (bỏ đi thì phải ra lại thân production từng ký tự).
  const strip = (src: string) =>
    src
      .replace(/\n\s*AND j\.(system_close_reason|held_reason) IS NULL/g, "")
      .replace(" AND j.held_reason IS NULL", "")
      .replace(", 'held_reason', j.held_reason", "");
  const body = (sig: string) =>
    scalar<string>("select replace(prosrc, chr(13), '') as v from pg_proc where oid = $1::regprocedure", [sig]);
  const viewMd5 = () => scalar<string>("select md5(pg_get_viewdef('public.building_coverage'::regclass)) as v");
  const coverage = (b: string) =>
    db
      .query<{ last_touch_date: string | null; jobs_30d: number }>(
        "select last_touch_date::text, jobs_30d::int from public.building_coverage where building_id = $1",
        [b],
      )
      .then((r) => r.rows[0]);
  const before: Record<string, string> = {};

  beforeAll(async () => {
    // Hai hàm LANGUAGE sql tham chiếu bảng ngoài ca này: tắt kiểm thân lúc tạo như pg_dump (production có đủ bảng).
    await db.exec("set check_function_bodies = off");
    const view = mig("20260703000001_v5_foundation");
    const start = view.indexOf("CREATE OR REPLACE VIEW public.building_coverage AS");
    const end = view.indexOf("LEFT JOIN jobs30 j30 ON j30.building_id = b.id;", start);
    await db.exec(`
      ${liveBeforeFix("app_private.staff_day_events_v1")}
      ${liveBeforeFix("public.staff_day_calendar_v1")}
      ${liveBeforeFix("app_private.staff_period_overdue_v1")}
      ${liveBeforeFix("public.staff_day_summary_v1")}
      ${liveBeforeFix("app_private.task_reminder_jobs_v1")}
      drop view public.building_coverage;
      create type public.room_status as enum ('AVAILABLE', 'OCCUPIED');
      alter table public.rooms alter column status type public.room_status using null;
      alter table public.buildings add column if not exists cluster_id uuid;
      ${view.slice(start, end) + "LEFT JOIN jobs30 j30 ON j30.building_id = b.id;"}
      alter view public.building_coverage set (security_invoker = true);
    `);
    for (const sig of Object.keys(FNS)) before[sig] = await body(sig);
    // Gate chạy song song: dựng view + bảy thân đo 10–12 s (quá hookTimeout mặc định 10 s).
  }, 60_000);

  it("ca dựng đúng thân production: bảy hàm và view lần ghé", async () => {
    for (const [sig, [prod]] of Object.entries(FNS)) {
      expect(await scalar<string>("select md5($1) as v", [before[sig]]), sig).toBe(prod);
    }
    expect(await viewMd5()).toBe("33b69c32764eda6ef42716ba1001f9a8");
  });

  it("thân lạ ⇒ dừng 55000, không đổi gì", async () => {
    await db.exec("begin");
    try {
      await db.exec(
        "create or replace function public.staff_day_calendar_v1(p_user uuid, p_month date default null) returns jsonb language sql as $$ select '{}'::jsonb $$",
      );
      await expect(db.exec(S2_BODY)).rejects.toMatchObject({ code: "55000" });
    } finally {
      await db.exec("rollback");
    }
    expect(await viewMd5()).toBe("33b69c32764eda6ef42716ba1001f9a8");
  }, 30_000);

  it("áp và chạy lại: mỗi hàm chỉ thêm đúng các điều kiện system_close_reason / held_reason; view giữ security_invoker", async () => {
    // Toà riêng của ca: lần ghé duy nhất là việc này.
    const T = bid(30);
    await db.query("insert into public.buildings(id, organization_id, name, status, is_virtual) values ($1, $2, 'Toà S2', 'ACTIVE', false)", [T, ORG]);
    const closedJob = await scalar<string>(
      `insert into public.jobs(user_id, organization_id, title, assignee_id, building_id, status, completion_time, attachments)
       values ($1, $2, 'Sửa vòi', $3, $4, 'COMPLETED', now() - interval '2 days', '["a.jpg"]'::jsonb) returning id as v`,
      [OWNER, ORG, MGR_A, T],
    );
    const plain = await coverage(T);
    await db.exec(S2);
    await db.exec(S2);
    for (const [sig, [prod, next]] of Object.entries(FNS)) {
      const now = await body(sig);
      expect(await scalar<string>("select md5($1) as v", [now]), sig).toBe(next);
      expect(now, sig).not.toBe(before[sig]);
      expect(strip(now), sig).toBe(before[sig]);
      expect(await scalar<string>("select md5($1) as v", [before[sig]])).toBe(prod);
    }
    expect(await viewMd5()).toBe("47f1d8d3fb6faf21f02fb938fb2e52ff");
    expect(
      await scalar<string[]>("select reloptions as v from pg_class where oid = 'public.building_coverage'::regclass"),
    ).toContain("security_invoker=true");
    // Cờ tắt (không dòng nào mang system_close_reason): view cho đúng số như thân production.
    expect(await coverage(T)).toEqual(plain);
    expect(plain.jobs_30d).toBe(1);
    expect(plain.last_touch_date).not.toBeNull();

    // Chủ đóng việc đó: không còn là lần ghé, không còn trong số việc 30 ngày.
    await db.query("update public.jobs set system_close_reason = 'OWNER_CLOSED', system_closed_at = now(), exclude_from_salary = true where id = $1", [
      closedJob,
    ]);
    expect(await coverage(T)).toEqual({ last_touch_date: null, jobs_30d: 0 });
    await db.query("update public.jobs set system_close_reason = 'SOURCE_GONE' where id = $1", [closedJob]);
    expect(await coverage(T)).toEqual({ last_touch_date: null, jobs_30d: 0 });
    await db.query("delete from public.jobs where id = $1", [closedJob]);
    await db.query("delete from public.buildings where id = $1", [T]);
  }, 60_000);

  // B1: chạy thật báo cáo kỳ và tin nhắc việc trên thân production rồi trên thân mới. Các phụ thuộc khác của báo cáo
  // (tuyến, ảnh, GPS, chuỗi ngày) là bản giả trả rỗng: không đụng tới jobs_total / jobs_on_time.
  it("B1: cờ tắt lệch 0; việc giữ vì nghỉ phép không tính trễ trong báo cáo kỳ, không vào tin nhắc việc", async () => {
    const ensure = async (sig: string, ddl: string) => {
      if (!(await scalar<string | null>("select to_regprocedure($1)::text as v", [sig]))) await db.exec(ddl);
    };
    await ensure(
      "app_private.staff_day_viewer_org_v1(uuid)",
      `create function app_private.staff_day_viewer_org_v1(p uuid) returns uuid language sql as $$ select coalesce(p, '${ORG}'::uuid) $$`,
    );
    await ensure(
      "public.accessible_building_ids()",
      "create function public.accessible_building_ids() returns setof uuid language sql as $$ select id from public.buildings $$",
    );
    await ensure(
      "app_private.staff_day_user_v1(uuid)",
      "create function app_private.staff_day_user_v1(p uuid) returns jsonb language sql as $$ select jsonb_build_object('id', p) $$",
    );
    await ensure(
      "app_private.staff_day_route_items_v1(uuid,date,uuid[])",
      "create function app_private.staff_day_route_items_v1(u uuid, d date, b uuid[]) returns jsonb language sql as $$ select '[]'::jsonb $$",
    );
    await ensure(
      "app_private.gps_checkin_day_v1(uuid,uuid,date)",
      `create function app_private.gps_checkin_day_v1(o uuid, u uuid, d date) returns jsonb language sql as $$ select '{"counts":{}}'::jsonb $$`,
    );
    await ensure(
      "app_private.staff_day_kinds_v1(uuid,uuid,date,date,date)",
      "create function app_private.staff_day_kinds_v1(u uuid, o uuid, a date, b date, f date) returns table(d date, kind text) language sql as $$ select null::date, null::text where false $$",
    );
    await db.exec(`
      create table if not exists public.inspection_photos(session_id uuid, geofence_status text);
      create table if not exists public.salary_streak_state(user_id uuid, period_month date, best_streak int, breaks_no_leave int,
        current_streak int, updated_at timestamptz);
      create table if not exists app_private.staff_period_reviews(organization_id uuid, user_id uuid, period_from date,
        period_to date, rating int, note text, updated_at timestamptz);
      alter table public.inspection_sessions add column if not exists dwell_seconds int, add column if not exists fail_reasons jsonb;
      alter table public.invoice_payment_collections add column if not exists created_at timestamptz;
    `);
    const REPORT = "public.staff_period_report_v1(date,date,uuid)";
    const REMIND = "app_private.task_reminder_jobs_v1(uuid,uuid,text,date,integer)";
    // Trả thân production (prosrc chụp ở beforeAll), kiểm md5, rồi mới đo.
    const restore = async () => {
      for (const sig of [REPORT, REMIND]) {
        const def = await scalar<string>("select pg_get_functiondef($1::regprocedure) as v", [sig]);
        await db.exec(def.replace(await body(sig), before[sig]));
        expect(await scalar<string>("select md5($1) as v", [await body(sig)]), sig).toBe(FNS[sig][0]);
      }
    };
    const day = await scalar<string>("select ((now() at time zone 'Asia/Ho_Chi_Minh')::date)::text as v");
    await today(day);
    // Cả ca trong một giao dịch ROLLBACK. «Cờ tắt» = không dòng nào mang system_close_reason / held_reason: các ca trước
    // đã đóng / giữ vài việc nên xoá dấu đó trong giao dịch này.
    await db.exec("begin");
    try {
      await db.exec(
        "update public.jobs set system_close_reason = null, system_closed_at = null, held_reason = null, held_at = null where system_close_reason is not null or held_reason is not null",
      );
      const T = bid(31);
      await db.query("insert into public.buildings(id, organization_id, name, status, is_virtual) values ($1, $2, 'Toà B1', 'ACTIVE', false)", [T, ORG]);
      const job = (title: string, deadline: string) =>
        scalar<string>(
          `insert into public.jobs(user_id, organization_id, title, assignee_id, building_id, status, deadline)
           values ($1, $2, $3, $4, $5, 'IN_PROGRESS', now() - $6::interval) returning id as v`,
          [OWNER, ORG, title, MGR_A, T, deadline],
        );
      const late = await job("Việc trễ thật", "1 day");
      const held = await job("Việc giữ vì nghỉ phép", "2 days");
      const mine = async () => {
        await db.query("select set_config('request.jwt.claim.sub', $1, false)", [OWNER]);
        try {
          const r = await scalar<{ members: { user: { id: string }; metrics: Json }[] }>(
            `select public.staff_period_report_v1($1::date - 6, $1::date, $2) as v`,
            [day, ORG],
          );
          const m = r.members.find((x) => x.user.id === MGR_A)?.metrics;
          return { all: r.members, total: Number(m?.jobs_total), onTime: Number(m?.jobs_on_time) };
        } finally {
          await db.query("select set_config('request.jwt.claim.sub', '', false)");
        }
      };
      const remind = () =>
        db
          .query<{ job_id: string }>("select job_id from app_private.task_reminder_jobs_v1($1, $2, 'overdue', $3::date, 3) order by 1", [
            ORG,
            MGR_A,
            day,
          ])
          .then((r) => r.rows.map((x) => x.job_id));
      const hold = (on: boolean) =>
        db.query(
          on
            ? "update public.jobs set held_reason = 'LEAVE', held_at = now() where id = $1"
            : "update public.jobs set held_reason = null, held_at = null where id = $1",
          [held],
        );

      await restore();
      const p0 = await mine();
      const r0 = await remind();
      expect(r0).toEqual(expect.arrayContaining([late, held]));
      await hold(true);
      const p0h = await mine();
      // Thân production: việc giữ vẫn là một việc trễ của người nghỉ, vẫn vào tin nhắc.
      expect(p0h.total).toBe(p0.total);
      expect(await remind()).toEqual(r0);
      await hold(false);

      await db.exec(S2_BODY);
      // Cờ tắt (không dòng nào mang held_reason): báo cáo và tin nhắc y như thân production.
      const p1 = await mine();
      expect(p1.all).toEqual(p0.all);
      expect(await remind()).toEqual(r0);
      await hold(true);
      const p1h = await mine();
      expect(p1h.total).toBe(p0.total - 1);
      expect(p1h.onTime).toBe(p0.onTime);
      expect(await remind()).toEqual(r0.filter((id) => id !== held));
      expect(await remind()).toContain(late);
    } finally {
      await db.exec("rollback");
      await today("2026-12-18");
    }
  }, 60_000);
});
