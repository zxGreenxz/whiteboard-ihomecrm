// @vitest-environment node
// Đợt 2 «việc tự sinh vào Hôm nay» — phần D2A máy chủ:
//   20261218120141_hoan_thanh_viec_qua_may_chu.sql   job_photos, complete_job_v1, chặn Xong thẳng việc máy giao / chụp theo bước
//   20261218120143_doi_viec_co_ly_do.sql             dời việc, chủ quyết, chủ đổi hạn, hộp duyệt lý do, chặn sửa hạn, chặn xoá
//   20261227040306_chu_xoa_viec_chua_xong.sql        chủ xoá được việc chưa xong; việc đã xong khoá với mọi người
//
// Chạy trên PGlite theo đúng thứ tự production: D1B → D1A → D1C (như boSinhViecHomNayMigration.test.ts) → D2A → luật xoá
// (mỗi phần hai lượt — phải idempotent). Hàm đang chạy mà D2A gọi tới dựng từ thân migration trước đợt 1 (liveBeforeFix): v5_distance_m,
// get_acceptance_geofence_config, job_photo_ok, v5_tick_from_job, jobs_stamp_completion_time, hai hàm Hermes
// (hermes_task_action_write_v1, hermes_action_reason_v1). award_job_bonus là bản giả GIỮ ĐÚNG cổng của bản thật
// (COMPLETED + người nhận = auth.uid() + job_photo_ok), chỉ đếm lần phát.
//
// Không ghim ngày theo đồng hồ: «hôm nay» đọc test.today (org_today_v1 / vn_local_date giả), bộ sinh nhận p_now. Mọi id,
// tên, toạ độ ở đây là giả (toạ độ quanh 0,0).
import { requireAccountWriteReceipt } from "@/lib/accountSettingsWriteReceipt";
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
const XONG = mig("20261218120141_hoan_thanh_viec_qua_may_chu");
const DOI = mig("20261218120143_doi_viec_co_ly_do");
const XOA = mig("20261227040306_chu_xoa_viec_chua_xong");

function original(file: string, fn: string, tag = "$fn$") {
  const text = mig(file);
  const start = text.indexOf("CREATE OR REPLACE FUNCTION " + (fn.includes(".") ? fn : "public." + fn) + "(");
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
const u = (n: number) => `2d2a0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const bid = (n: number) => `3d2a0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = u(1);
const MGR_A = u(2);
const MGR_B = u(3);
const PARTNER = u(4);
const OWNER2 = u(6);
const MGR2 = u(7);
const ISS = "https://qa-test.supabase.co/auth/v1";
const PUBLIC_BASE = "https://qa-test.supabase.co/storage/v1/object/public/job-attachments/";

const B = {
  A1: bid(1), // A, FULL 14/12 ⇒ đến hạn 21/12
  A2: bid(2), // A, FULL 16/12 ⇒ đến hạn 22/12
  B3: bid(3), // B, FULL 15/12 ⇒ đến hạn 21/12
  NONE: bid(4), // chưa có người phụ trách ⇒ UNASSIGNED
  GEO: bid(5), // toà ảo có toạ độ giả (0, 0) — bộ sinh bỏ qua toà ảo
  NOGEO: bid(6), // toà ảo chưa có toạ độ
  X1: bid(7), // công ty 2
};

type Json = Record<string, unknown>;
type JobRow = {
  id: string;
  status: string;
  title: string;
  priority: string;
  deadline: string | null;
  original_deadline: string | null;
  postpone_count: number;
  updated_at: string;
  source_kind: string;
  completion_time: string | null;
  completion_captured_at: string | null;
  attachments: string[] | null;
  completion_attachments: string[] | null;
  completion_lat: number | null;
  completion_lng: number | null;
  completion_distance_m: number | null;
  completion_geofence_status: string | null;
  completion_description: string | null;
  held_reason: string | null;
  system_close_reason: string | null;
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
type PgErr = { code?: string; hint?: string; message?: string };
async function fail(p: Promise<unknown>): Promise<PgErr | "ok"> {
  try {
    await p;
    return "ok";
  } catch (e) {
    const err = e as PgErr;
    return { code: err.code, hint: err.hint, message: err.message };
  }
}
async function code(p: Promise<unknown>) {
  const r = await fail(p);
  return r === "ok" ? "ok" : (r.code ?? String(r.message));
}
const at = (day: string, hm = "00:15") => `${day}T${hm}:00+07:00`;
const iso = (v: string | null) => (v === null ? null : new Date(v).toISOString());
async function flags(org: string, f: Record<string, boolean>) {
  await db.query(
    `insert into public.org_work_settings(organization_id, settings, version) values ($1, jsonb_build_object('flags', $2::jsonb), 1)
     on conflict (organization_id) do update set settings = jsonb_build_object('flags',
       coalesce(public.org_work_settings.settings->'flags', '{}'::jsonb) || $2::jsonb)`,
    [org, JSON.stringify(f)],
  );
}
async function job(id: string): Promise<JobRow> {
  return (
    await db.query<JobRow>(
      `select id, status, title, priority, deadline::text, original_deadline::text, postpone_count, updated_at::text,
              source_kind, completion_time::text, completion_captured_at::text, attachments, completion_attachments,
              completion_lat, completion_lng, completion_distance_m, completion_geofence_status, completion_description,
              held_reason, system_close_reason
         from public.jobs where id = $1`,
      [id],
    )
  ).rows[0];
}
async function typeId(org: string, key: string) {
  return scalar<string>("select id as v from public.job_types where organization_id = $1 and system_key = $2", [org, key]);
}
// Việc ghi bằng vai máy chủ (không JWT): người tạo = user_id. system ⇒ biến phiên SYSTEM như bộ sinh.
async function newJob(o: {
  creator: string;
  assignee: string | null;
  deadline: string | null;
  org?: string;
  type?: string | null;
  priority?: string;
  building?: string | null;
  system?: boolean;
  title?: string;
}) {
  if (o.system) await db.query("select set_config('app.job_source_kind', 'SYSTEM', false)");
  try {
    return await scalar<string>(
      `insert into public.jobs(user_id, organization_id, title, assignee_id, deadline, job_type_id, priority, building_id)
       values ($1, $2, $3, $4, $5::timestamptz, $6, $7, $8) returning id as v`,
      [o.creator, o.org ?? ORG, o.title ?? "Việc thử", o.assignee, o.deadline, o.type ?? null, o.priority ?? "NORMAL", o.building ?? null],
    );
  } finally {
    if (o.system) await db.query("select set_config('app.job_source_kind', '', false)");
  }
}
// Bản web đang chạy (useCreateJob): người dùng tạo qua PostgREST.
async function webCreate(uid: string, assignee: string, deadline: string | null, org = ORG) {
  return asUser(uid, () =>
    scalar<string>(
      `insert into public.jobs(organization_id, title, assignee_id, deadline, priority) values ($1, 'Việc tạo trên web', $2, $3::timestamptz, 'NORMAL')
       returning id as v`,
      [org, assignee, deadline],
    ),
  );
}
// Bản web đang chạy (useCompleteJob): UPDATE thẳng sang COMPLETED kèm ảnh.
async function webComplete(uid: string, id: string, photos = ["https://example.invalid/anh-cu.jpg"]) {
  return asUser(uid, () =>
    db.query(
      `update public.jobs set status = 'COMPLETED', attachments = $2::jsonb, completion_attachments = $2::jsonb,
              completion_captured_at = now(), completion_lat = null, completion_lng = null, completion_distance_m = null,
              completion_geofence_status = 'gps_denied', completion_address = null
        where id = $1 and status = 'IN_PROGRESS' returning id`,
      [id, JSON.stringify(photos)],
    ),
  );
}
// Bản web đang chạy (TaskEditDialog / useUpdateJob): gửi cả hạn.
async function webEdit(uid: string, id: string, patch: { title?: string; deadline?: string | null }) {
  const result = await asUser(uid, () =>
    db.query(
      `update public.jobs set title = coalesce($2, title), deadline = case when $4 then $3::timestamptz else deadline end
        where id = $1 returning id, title, deadline::text`,
      [id, patch.title ?? null, patch.deadline ?? null, "deadline" in patch],
    ),
  );
  requireAccountWriteReceipt(result.rows[0], patch);
  return result;
}
async function webDelete(uid: string, id: string) {
  return asUser(uid, () => db.query("delete from public.jobs where id = $1 returning id", [id]));
}
// Sau khi xong, web gọi thưởng và tick ngày công (TaskCompleteDialog).
async function bonusAndTick(uid: string, id: string) {
  await asUser(uid, async () => {
    await db.query("select public.award_job_bonus($1)", [id]);
    await db.query("select public.v5_tick_from_job($1)", [id]);
  });
  return (await db.query<{ fn: string }>("select fn from public.test_calls where ref = $1 order by fn", [id])).rows.map((r) => r.fn);
}
async function upload(uid: string, key: string) {
  await db.query("insert into storage.objects(bucket_id, name, owner, owner_id) values ('job-attachments', $1, $2::uuid, $3)", [key, uid, uid]);
  return key;
}
const photoKey = (uid: string, jobId: string, name: string) => `${uid}/jobs/${jobId}/${name}`;
async function complete(
  uid: string | null,
  id: string,
  photos: Json[],
  o: { lat?: number | null; lng?: number | null; accuracy?: number | null; note?: string | null; expected?: string | null } = {},
) {
  const expected = o.expected === undefined ? (await job(id)).updated_at : o.expected;
  return asUser(uid, () =>
    scalar<Json>(
      "select public.complete_job_v1($1, $2::jsonb, $3, $4, $5, $6, $7::timestamptz) as v",
      [id, JSON.stringify(photos), o.lat ?? null, o.lng ?? null, o.accuracy ?? null, o.note ?? null, expected],
    ),
  );
}
async function postpone(uid: string | null, id: string, to: string, reason: string | null = "Chờ vật tư", expected?: string | null, group: string | null = "WAIT_PARTS") {
  const exp = expected === undefined ? (await job(id)).updated_at : expected;
  return asUser(uid, () =>
    scalar<Json>("select public.postpone_job_v1($1, $2::date, $3, $4, $5::timestamptz) as v", [id, to, group, reason, exp]),
  );
}
async function decide(uid: string | null, change: string, accept: boolean, note: string | null = null) {
  return asUser(uid, () => scalar<Json>("select public.decide_job_postpone_v1($1, $2, $3) as v", [change, accept, note]));
}
async function ownerSet(uid: string | null, id: string, deadline: string, reason: string | null, expected: string | null = null) {
  return asUser(uid, () =>
    scalar<Json>("select public.set_job_deadline_owner_v1($1, $2::timestamptz, $3, $4::timestamptz) as v", [id, deadline, reason, expected]),
  );
}
async function hermesWrite(uid: string, plan: Json) {
  return asUser(uid, () => scalar<Json>("select app_private.hermes_task_action_write_v1($1::jsonb) as v", [JSON.stringify(plan)]));
}
async function hermesReason(r: Json) {
  return scalar<string>("select app_private.hermes_action_reason_v1($1, $2, $3) as v", [r.sqlstate, r.message, r.constraint ?? null]);
}
async function changes(id: string) {
  return (
    await db.query<Json>(
      `select seq, kind, status, reason_group, reason_text, actor_id, old_deadline::text, new_deadline::text, owner_decision,
              owner_note
         from public.job_deadline_changes where job_id = $1 order by seq`,
      [id],
    )
  ).rows;
}
async function run(org: string, when: string) {
  return scalar<Json>("select app_private.job_autogen_run_v1($1, $2::timestamptz) as v", [org, when]);
}
async function inspectionJob(building: string) {
  return (
    await db.query<{ id: string; status: string; assignee_id: string | null; system_close_reason: string | null; deadline: string }>(
      `select j.id, j.status, j.assignee_id, j.system_close_reason, j.deadline::text
         from public.job_sources s join public.jobs j on j.id = s.job_id
        where s.source_type = 'INSPECTION_DUE' and s.source_ref_id = $1 order by j.created_at, j.id`,
      [building],
    )
  ).rows;
}
async function fullDone(building: string, day: string, user = MGR_A) {
  const id = await scalar<string>(
    `insert into public.inspection_sessions(user_id, building_id, session_date, type, status, organization_id)
     select $1, $2, $3::date, 'FULL', 'open', b.organization_id from public.buildings b where b.id = $2 returning id as v`,
    [user, building, day],
  );
  await db.query("update public.inspection_sessions set status = 'passed', ended_at = now() where id = $1", [id]);
  await db.query("select public.v5_tick_attendance($1, $2::date, 'FULL', $3, null)", [user, day, id]);
  return id;
}

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema app_private; create schema auth; create schema storage;
    grant usage on schema public, auth to authenticated, anon;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable
      as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text not null, name text not null,
      owner uuid, owner_id text, created_at timestamptz not null default now(), unique (bucket_id, name));
    create table public.organizations(id uuid primary key, slug text not null default 'org', name text not null default 'Org',
      status text not null default 'ACTIVE', is_demo boolean not null default false, created_by uuid,
      created_at timestamptz not null default now());
    create table public.organization_memberships(id uuid primary key default gen_random_uuid(), organization_id uuid,
      user_id uuid, member_type text, status text, valid_from timestamptz, valid_to timestamptz, activated_at timestamptz);
    create table public.super_admins(user_id uuid primary key, created_at timestamptz not null default now());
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
    create table public.test_calls(fn text, ref uuid);
    create function public.v5_tick_attendance(p_user uuid, p_date date, p_source text, p_ref uuid, p_note text default null)
      returns jsonb language sql as $$ insert into public.test_calls values ('v5_tick_attendance', p_ref) returning '{}'::jsonb $$;
    create table public.salary_monthly(staff_id uuid, period_month date, locked_at timestamptz);
    create table public.salary_holidays(id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      user_id uuid not null, holiday_date date not null, name text);
    create table public.salary_attendance_day(id uuid primary key default gen_random_uuid(), user_id uuid not null,
      work_date date not null, status text not null, organization_id uuid, unique (user_id, work_date));
    create table public.buildings(id uuid primary key, organization_id uuid, name text, user_id uuid, latitude double precision,
      longitude double precision, street_address text, ward text, district text, province text, public_map_url text,
      deleted_at timestamptz, is_virtual bool, status text not null default 'ACTIVE');
    create table public.staff_assignments(staff_id uuid, user_id uuid, area_id uuid, building_id uuid);
    create table public.settings(user_id uuid, key text, value jsonb);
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
      completion_lat double precision, completion_lng double precision, completion_distance_m double precision,
      completion_geofence_status text, completion_address text, completion_captured_at timestamptz,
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
    grant select, insert, update, delete on public.jobs to authenticated;
    grant usage on sequence public.job_code_seq to authenticated;

    ${liveBeforeFix("public.v5_distance_m")}
    ${liveBeforeFix("public.get_acceptance_geofence_config")}
    ${liveBeforeFix("public.job_photo_ok")}
    ${liveBeforeFix("public.v5_tick_from_job")}
    -- Bản giả giữ đúng cổng của award_job_bonus thật: COMPLETED, người nhận = auth.uid(), có ảnh.
    create function public.award_job_bonus(p uuid) returns jsonb language plpgsql security definer as $$
      begin
        if exists (select 1 from public.jobs j where j.id = p and j.status = 'COMPLETED' and j.assignee_id = auth.uid()
                     and public.job_photo_ok(j.completion_attachments, j.attachments)) then
          insert into public.test_calls values ('award_job_bonus', p);
        end if;
        return '{}'::jsonb;
      end $$;
    ${liveBeforeFix("app_private.hermes_action_reason_v1")}
    ${liveBeforeFix("app_private.hermes_task_action_write_v1")}
    grant usage on schema app_private to authenticated;
    grant execute on function app_private.hermes_task_action_write_v1(jsonb) to authenticated;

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
    insert into public.buildings(id, organization_id, name, is_virtual, deleted_at, status, latitude, longitude) values
      ('${B.A1}','${ORG}','Toà A1',false,null,'ACTIVE',null,null), ('${B.A2}','${ORG}','Toà A2',false,null,'ACTIVE',null,null),
      ('${B.B3}','${ORG}','Toà B3',false,null,'ACTIVE',null,null), ('${B.NONE}','${ORG}','Toà chưa giao',false,null,'ACTIVE',null,null),
      ('${B.GEO}','${ORG}','Toà toạ độ giả',true,null,'ACTIVE',0,0), ('${B.NOGEO}','${ORG}','Toà chưa toạ độ',true,null,'ACTIVE',null,null),
      ('${B.X1}','${ORG2}','Toà X1',false,null,'ACTIVE',null,null);
    insert into public.rooms(building_id, organization_id, name, status)
      select b.id, b.organization_id, 'P1', 'OCCUPIED' from public.buildings b;
  `);
  for (const [b, d] of [
    [B.A1, "2026-12-14"],
    [B.A2, "2026-12-16"],
    [B.B3, "2026-12-15"],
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
  await db.exec(`
    delete from public.building_duties;
    insert into public.building_duties(building_id, organization_id, manager_user_id, excluded, excluded_reason) values
      ('${B.A1}','${ORG}','${MGR_A}',false,null), ('${B.A2}','${ORG}','${MGR_A}',false,null),
      ('${B.B3}','${ORG}','${MGR_B}',false,null), ('${B.NONE}','${ORG}',null,false,null),
      ('${B.X1}','${ORG2}','${MGR2}',false,null);
  `);
  await db.exec(C1);
  await db.exec(C2);
  await db.exec(C3);
  await db.exec(C4);
  await db.exec(liveBeforeFix("public.jobs_board_v1"));
  // Hai lượt: D2A phải idempotent.
  for (let i = 0; i < 2; i++) {
    await db.exec(XONG);
    await db.exec(DOI);
  }
  // Migration ghim vân tay thân cũ của hàm giao việc, nên nạp đúng thân đang chạy trước nó.
  await db.exec(original("20261218224742_hom_nay_gia_han_chuan_bi_phong_cham_ngay", "app_private.work_spawn_v1"));
  for (let i = 0; i < 2; i++) await db.exec(XOA);
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ iss: ISS })]);
}, 120_000);

afterAll(async () => {
  await db.close();
});

const RPCS = [
  "public.complete_job_v1(uuid,jsonb,double precision,double precision,double precision,text,timestamptz)",
  "public.postpone_job_v1(uuid,date,text,text,timestamptz)",
  "public.decide_job_postpone_v1(uuid,boolean,text)",
  "public.set_job_deadline_owner_v1(uuid,timestamptz,text,timestamptz)",
  "public.owner_postpone_queue_v1(uuid,integer)",
];

describe("migration", () => {
  it("quyền: anon không gọi được RPC nào, client không ghi ảnh / cửa hẹp / lịch sử; hàm nội bộ đóng", async () => {
    for (const fn of RPCS) {
      expect(await scalar<boolean>("select has_function_privilege('anon', $1, 'EXECUTE') as v", [fn])).toBe(false);
      expect(await scalar<boolean>("select has_function_privilege('authenticated', $1, 'EXECUTE') as v", [fn])).toBe(true);
    }
    for (const fn of [
      "app_private.job_deadline_write_v1(uuid,timestamptz,text,boolean)",
      "app_private.jobs_deadline_guard_v1()",
      "app_private.jobs_delete_guard_v1()",
      "app_private.jobs_complete_guard_v1()",
    ]) {
      expect(await scalar<boolean>("select has_function_privilege('authenticated', $1, 'EXECUTE') as v", [fn])).toBe(false);
    }
    for (const priv of ["INSERT", "UPDATE", "DELETE"]) {
      expect(await scalar<boolean>("select has_table_privilege('authenticated', 'public.job_photos', $1) as v", [priv])).toBe(false);
      expect(
        await scalar<boolean>("select has_table_privilege('authenticated', 'app_private.job_deadline_writer_xids', $1) as v", [priv]),
      ).toBe(false);
    }
    expect(await scalar<boolean>("select has_table_privilege('anon', 'public.job_photos', 'SELECT') as v")).toBe(false);
    // anon gọi thật: bị từ chối quyền.
    const any = "00000000-0000-4000-8000-000000000000";
    expect(await code(asUser(null, () => db.query("select public.complete_job_v1($1, '[]'::jsonb)", [any])))).toBe("42501");
    expect(await code(asUser(null, () => db.query("select public.postpone_job_v1($1, current_date, null, 'x', now())", [any])))).toBe("42501");
    expect(await code(asUser(null, () => db.query("select public.decide_job_postpone_v1($1, true, null)", [any])))).toBe("42501");
    expect(await code(asUser(null, () => db.query("select public.set_job_deadline_owner_v1($1, now(), 'x')", [any])))).toBe("42501");
    expect(await code(asUser(null, () => db.query("select public.owner_postpone_queue_v1($1)", [ORG])))).toBe("42501");
  });

  it("trigger mới chỉ bắt UPDATE / DELETE — không bao giờ chặn INSERT (bộ sinh, việc định kỳ, web tạo việc)", async () => {
    const rows = (
      await db.query<{ tgname: string; ins: boolean }>(
        `select tgname, (tgtype & 4) <> 0 as ins from pg_trigger
          where tgrelid = 'public.jobs'::regclass and tgname like 'z20_%' order by tgname`,
      )
    ).rows;
    expect(rows.map((r) => r.tgname)).toEqual([
      "z20_jobs_complete_guard",
      "z20_jobs_deadline_guard_api",
      "z20_jobs_deadline_guard_sys",
      "z20_jobs_delete_guard",
    ]);
    expect(rows.every((r) => !r.ins)).toBe(true);
  });

  it("$requires$ dừng khi job_deadline_shift_v1 không còn đặt biến phiên mà trigger hạn tin", async () => {
    await db.exec("begin");
    try {
      await db.exec(`create or replace function app_private.job_deadline_shift_v1(p_job uuid, p_new_deadline timestamptz, p_kind text,
        p_actor uuid default null, p_reason_group text default null, p_reason_text text default null)
        returns boolean language sql as $$ select false $$`);
      const body = DOI.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
      await expect(db.exec(body)).rejects.toMatchObject({ code: "55000" });
    } finally {
      await db.exec("rollback");
    }
  });

  it("luật xoá dừng khi thân hàm đang chạy khác bản đã đọc", async () => {
    for (const fn of ["jobs_delete_guard_v1()", "work_spawn_v1(uuid,text,text,uuid,uuid,uuid,text,text,date,int,jsonb)"]) {
      await db.exec("begin");
      try {
        const than = await scalar<string>("select pg_get_functiondef(('app_private.' || $1)::regprocedure) as v", [fn]);
        await db.exec(than.replace(/\bBEGIN\b/, "BEGIN /* phiên khác vừa sửa */"));
        await expect(db.exec(XOA)).rejects.toMatchObject({ code: "55000" });
      } finally {
        await db.exec("rollback");
      }
    }
  });

  it("khoá cài đặt đợt 2 có kiểm kiểu trong set_org_work_settings_v1; mặc định công tắc Dời tắt", async () => {
    const s = await asUser(OWNER, () => scalar<{ version: number; settings: Json }>("select public.get_org_work_settings_v1($1) as v", [ORG]));
    expect(s.settings).toMatchObject({ postpone_max: 3, postpone_window_days: 5, flags: { postpone: false } });
    for (const patch of [{ postpone_max: 0 }, { postpone_max: 11 }, { postpone_window_days: 31 }, { postpone_window_days: 2.5 }, { flags: { postpone: "bật" } }]) {
      expect(
        await code(asUser(OWNER, () => db.query("select public.set_org_work_settings_v1($1, $2::jsonb, $3)", [ORG, JSON.stringify(patch), s.version]))),
      ).toBe("22023");
    }
    // Người không phải chủ không bật được.
    expect(
      await code(asUser(MGR_A, () => db.query("select public.set_org_work_settings_v1($1, $2::jsonb, $3)", [ORG, '{"flags":{"postpone":true}}', s.version]))),
    ).toBe("42501");
  });
});

describe("công tắc tắt (mặc định): mọi đường cũ y như trước", () => {
  it("web tạo, sửa hạn (đổi, xoá hạn), xong, thưởng, tick ngày công, xoá — kể cả việc máy giao và việc decor có bước", async () => {
    await today("2027-03-10");
    await db.exec("delete from public.test_calls");
    const decor = await typeId(ORG, "decor");
    const self = await webCreate(MGR_A, MGR_A, "2027-03-10T17:00:00+07:00");
    expect((await job(self)).source_kind).toBe("SELF");
    const owned = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-09T17:00:00+07:00", type: decor });
    const sys = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-09T17:00:00+07:00", type: await typeId(ORG, "hoi_gia_han"), system: true });
    expect((await job(owned)).source_kind).toBe("OWNER");
    expect((await job(sys)).source_kind).toBe("SYSTEM");

    // Sửa hạn thẳng (TaskEditDialog) — đổi ngày, rồi xoá hạn.
    expect((await webEdit(MGR_A, self, { title: "Đổi tên", deadline: "2027-03-20T08:00:00+07:00" })).rows).toHaveLength(1);
    expect(iso((await job(self)).deadline)).toBe("2027-03-20T01:00:00.000Z");
    await webEdit(MGR_A, owned, { deadline: "2027-03-25T08:00:00+07:00" });
    expect(iso((await job(owned)).deadline)).toBe("2027-03-25T01:00:00.000Z");
    await webEdit(MGR_A, owned, { deadline: null });
    expect((await job(owned)).deadline).toBeNull();

    // Xong qua đường cũ + thưởng + tick, cả việc decor có bước và việc máy giao.
    for (const id of [self, owned, sys]) {
      expect((await webComplete(MGR_A, id)).rows).toHaveLength(1);
      expect((await job(id)).status).toBe("COMPLETED");
      expect(await bonusAndTick(MGR_A, id)).toEqual(["award_job_bonus", "v5_tick_attendance"]);
    }

    // Xoá: việc máy giao, chủ giao, đã quá hạn đều xoá được như hôm nay.
    const due = await webCreate(MGR_A, MGR_A, "2027-03-01T17:00:00+07:00");
    const sys2 = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-01T17:00:00+07:00", system: true });
    const own2 = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-30T17:00:00+07:00" });
    for (const id of [due, sys2, own2]) expect((await webDelete(MGR_A, id)).rows).toHaveLength(1);
  });

  it("b5: tắt Dời vẫn chặn Xong kiểm tra qua bản web cũ và RPC", async () => {
    const id = await newJob({ creator: OWNER, assignee: MGR_A, deadline: null, type: await typeId(ORG, "kiem_tra_nha"), system: true });
    expect(await fail(webComplete(MGR_A, id))).toMatchObject({ hint: "job_rule:inspection_only" });
    expect(await fail(complete(MGR_A, id, []))).toMatchObject({ hint: "job_rule:inspection_only" });
    expect((await job(id)).status).toBe("IN_PROGRESS");
  });

  it("không JWT (cron, hàm máy chủ): sửa hạn, xong, xoá thẳng vẫn được; Hermes sửa hạn và huỷ việc như cũ", async () => {
    const a = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-10T17:00:00+07:00", system: true });
    await db.query("update public.jobs set deadline = '2027-03-11T17:00:00+07:00' where id = $1", [a]);
    expect(iso((await job(a)).deadline)).toBe("2027-03-11T10:00:00.000Z");
    await db.query("update public.jobs set status = 'COMPLETED' where id = $1", [a]);
    expect((await job(a)).status).toBe("COMPLETED");
    await db.query("delete from public.jobs where id = $1", [a]);
    expect(await count("select 1 from public.jobs where id = $1", [a])).toBe(0);

    const h = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-10T17:00:00+07:00" });
    const w = await hermesWrite(OWNER, { kind: "write", action: "task.update", actorId: OWNER, jobId: h, job: { deadline: "2027-03-12T17:00:00+07:00" } });
    expect(w.kind).toBe("written");
    expect(iso((await job(h)).deadline)).toBe("2027-03-12T10:00:00.000Z");
    const c = await hermesWrite(OWNER, { kind: "write", action: "task.cancel", actorId: OWNER, jobId: h });
    expect(c.kind).toBe("written");
    expect(await count("select 1 from public.jobs where id = $1", [h])).toBe(0);
  });

  it("RPC dời việc từ chối khi công ty chưa bật Dời", async () => {
    const j = await newJob({ creator: MGR_A, assignee: MGR_A, deadline: "2027-03-10T17:00:00+07:00" });
    expect(await fail(postpone(MGR_A, j, "2027-03-11"))).toMatchObject({ code: "P0001", hint: "job_rule:postpone_off" });
    expect((await job(j)).postpone_count).toBe(0);
  });
});

describe("bật công tắc Dời (chủ bật qua set_org_work_settings_v1)", () => {
  it("chủ bật flags.postpone", async () => {
    const s = await asUser(OWNER, () => scalar<{ version: number }>("select public.get_org_work_settings_v1($1) as v", [ORG]));
    const r = await asUser(OWNER, () =>
      scalar<{ settings: Json }>("select public.set_org_work_settings_v1($1, $2::jsonb, $3) as v", [ORG, '{"flags":{"postpone":true}}', s.version]),
    );
    expect(r.settings).toMatchObject({ flags: { postpone: true } });
  });
});

describe("2a.1 complete_job_v1", () => {
  let decorJob = "";
  const decorSteps = ["xep_do", "trang_tri", "thu_thiet_bi", "wc_bep", "chup_toan_phong"];

  it("người không nhận việc, công ty khác, anon bị từ chối; thiếu phiên bản 22023; sai phiên bản PT409", async () => {
    await db.exec("delete from public.test_calls");
    decorJob = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-10T17:00:00+07:00", type: await typeId(ORG, "decor"), building: B.GEO });
    const k = await upload(MGR_A, photoKey(MGR_A, decorJob, "a.jpg"));
    const photos = [{ path: k, step_key: "xep_do" }];
    expect(await fail(complete(MGR_B, decorJob, photos))).toMatchObject({ code: "42501", hint: "job_rule:not_assignee" });
    expect(await fail(complete(MGR2, decorJob, photos))).toMatchObject({ code: "42501" });
    expect(await fail(complete(OWNER, decorJob, photos))).toMatchObject({ code: "42501" });
    expect(await code(complete(null, decorJob, photos))).toBe("42501");
    expect(await fail(complete(MGR_A, decorJob, photos, { expected: null }))).toMatchObject({ code: "22023" });
    expect(await fail(complete(MGR_A, decorJob, photos, { expected: "2027-01-01T00:00:00Z" }))).toMatchObject({
      code: "PT409",
      hint: "job_rule:stale",
    });
    expect((await job(decorJob)).status).toBe("IN_PROGRESS");
  });

  it("thiếu ảnh một bước ⇒ từ chối, câu nói rõ bước; bước lạ ⇒ từ chối", async () => {
    const photos: Json[] = [];
    for (const s of decorSteps.slice(0, 4)) photos.push({ path: await upload(MGR_A, photoKey(MGR_A, decorJob, `${s}.jpg`)), step_key: s });
    const r = await fail(complete(MGR_A, decorJob, photos));
    expect(r).toMatchObject({ code: "22023", hint: "job_rule:photo_step_missing" });
    expect((r as PgErr).message).toContain("Chụp toàn phòng");
    const k = await upload(MGR_A, photoKey(MGR_A, decorJob, "la.jpg"));
    expect(await fail(complete(MGR_A, decorJob, [...photos, { path: k, step_key: "buoc_la" }]))).toMatchObject({ code: "22023" });
    expect(await fail(complete(MGR_A, decorJob, [...photos, { path: k }]))).toMatchObject({ code: "22023" });
    expect(await count("select 1 from public.job_photos")).toBe(0);
  });

  it("đường dẫn ảnh của người khác, của việc khác, chưa có trong kho, do người khác tải ⇒ từ chối", async () => {
    const other = await newJob({ creator: MGR_A, assignee: MGR_A, deadline: "2027-03-12T17:00:00+07:00" });
    const base: Json[] = [];
    for (const s of decorSteps.slice(1)) base.push({ path: photoKey(MGR_A, decorJob, `${s}.jpg`), step_key: s });
    const cases: [string, string][] = [
      [await upload(MGR_B, photoKey(MGR_B, decorJob, "b.jpg")), "job_rule:photo_bad_path"], // thư mục người khác
      [await upload(MGR_A, photoKey(MGR_A, other, "c.jpg")), "job_rule:photo_bad_path"], // việc khác
      [`${MGR_A}/d.jpg`, "job_rule:photo_bad_path"], // kiểu đường cũ, không có /jobs/<việc>/
      [`${MGR_A}/jobs/${decorJob}/../x.jpg`, "job_rule:photo_bad_path"],
      [photoKey(MGR_A, decorJob, "chua-tai.jpg"), "job_rule:photo_not_uploaded"],
    ];
    // Tệp đúng đường dẫn nhưng do người khác tải lên.
    await db.query("insert into storage.objects(bucket_id, name, owner, owner_id) values ('job-attachments', $1, $2::uuid, $3)", [
      photoKey(MGR_A, decorJob, "nguoi-khac-tai.jpg"),
      MGR_B,
      MGR_B,
    ]);
    cases.push([photoKey(MGR_A, decorJob, "nguoi-khac-tai.jpg"), "job_rule:photo_not_uploaded"]);
    for (const [path, hint] of cases) {
      expect(await fail(complete(MGR_A, decorJob, [{ path, step_key: "xep_do" }, ...base])), path).toMatchObject({ code: "22023", hint });
    }
    // Cùng một ảnh gửi hai lần (mọi ảnh khác hợp lệ).
    await upload(MGR_A, photoKey(MGR_A, decorJob, "chup_toan_phong.jpg"));
    expect(await fail(complete(MGR_A, decorJob, [{ path: photoKey(MGR_A, decorJob, "xep_do.jpg"), step_key: "xep_do" }, ...base, base[0]]))).toMatchObject({
      code: "22023",
      hint: "job_rule:photos_invalid",
    });
    expect((await job(decorJob)).status).toBe("IN_PROGRESS");
  });

  it("đủ 5 bước ⇒ COMPLETED, ghi completion_* như đường cũ, ảnh vào job_photos, khoảng cách do máy chủ tính; không thưởng, không tick", async () => {
    const photos: Json[] = decorSteps.map((s, i) => ({
      // Ảnh đầu gửi dạng URL công khai như uploadFile trả; các ảnh sau gửi khoá kho.
      path: i === 0 ? PUBLIC_BASE + photoKey(MGR_A, decorJob, `${s}.jpg`) : photoKey(MGR_A, decorJob, `${s}.jpg`),
      step_key: s,
      captured_at: "2027-03-10T09:0" + i + ":00+07:00",
      ...(i === 4 ? { lat: 0.0009, lng: 0 } : {}),
    }));
    const r = await complete(MGR_A, decorJob, photos, { lat: 0.0003, lng: 0, accuracy: 12, note: "Phòng sẵn sàng" });
    expect(r).toMatchObject({ status: "COMPLETED", photos: 5, geofence_status: "ok", distance_m: 33 });
    const j = await job(decorJob);
    expect(j).toMatchObject({
      status: "COMPLETED",
      completion_geofence_status: "ok",
      completion_distance_m: 33,
      completion_lat: 0.0003,
      completion_lng: 0,
      completion_description: "Phòng sẵn sàng",
    });
    expect(j.completion_time).not.toBeNull();
    expect(iso(j.completion_captured_at)).toBe("2027-03-10T02:04:00.000Z");
    expect(j.completion_attachments).toEqual(decorSteps.map((s) => PUBLIC_BASE + photoKey(MGR_A, decorJob, `${s}.jpg`)));
    expect(j.attachments).toEqual(j.completion_attachments);
    const rows = (
      await db.query<{ step_key: string; distance_m: number; geofence_status: string; accuracy_m: number; actor_id: string; storage_path: string }>(
        "select step_key, distance_m, geofence_status, accuracy_m, actor_id, storage_path from public.job_photos where job_id = $1 order by captured_at",
        [decorJob],
      )
    ).rows;
    expect(rows.map((x) => x.step_key)).toEqual(decorSteps);
    expect(rows.every((x) => x.actor_id === MGR_A && x.accuracy_m === 12 && !x.storage_path.startsWith("http"))).toBe(true);
    // Ảnh cuối chụp cách toà ~100 m ⇒ máy chủ ghi out_of_range nhưng không chặn.
    expect(rows[4]).toMatchObject({ distance_m: 100, geofence_status: "out_of_range" });
    // RPC không phát thưởng, không tick; web gọi sau đó như cũ thì đủ điều kiện.
    expect(await count("select 1 from public.test_calls")).toBe(0);
    expect(await bonusAndTick(MGR_A, decorJob)).toEqual(["award_job_bonus", "v5_tick_attendance"]);
    // Bấm lại ⇒ PT409, không ghi thêm ảnh.
    expect(await fail(complete(MGR_A, decorJob, photos))).toMatchObject({ code: "PT409" });
    expect(await count("select 1 from public.job_photos where job_id = $1", [decorJob])).toBe(5);
  });

  it("job_photos: client chỉ đọc theo việc đọc được; công ty khác không thấy; không sửa / xoá được", async () => {
    expect(await asUser(MGR_B, () => count("select 1 from public.job_photos"))).toBe(5);
    expect(await asUser(OWNER2, () => count("select 1 from public.job_photos"))).toBe(0);
    expect(await code(asUser(MGR_A, () => db.query("update public.job_photos set step_key = 'xep_do'")))).toBe("42501");
    expect(await code(asUser(MGR_A, () => db.query("delete from public.job_photos")))).toBe("42501");
    expect(
      await code(
        asUser(MGR_A, () =>
          db.query("insert into public.job_photos(organization_id, job_id, storage_path, actor_id) values ($1, $2, 'x', $3)", [ORG, decorJob, MGR_A]),
        ),
      ),
    ).toBe("42501");
  });

  it("việc không chia bước: cần ít nhất 1 ảnh; loại không cần ảnh (hỏi gia hạn) xong không ảnh; trạng thái vị trí như máy ảnh web", async () => {
    const plain = await newJob({ creator: MGR_A, assignee: MGR_A, deadline: "2027-03-10T17:00:00+07:00", building: B.NOGEO });
    expect(await fail(complete(MGR_A, plain, []))).toMatchObject({ code: "22023", hint: "job_rule:photo_step_missing" });
    const k = await upload(MGR_A, photoKey(MGR_A, plain, "x.jpg"));
    expect(await fail(complete(MGR_A, plain, [{ path: k, step_key: "xep_do" }]))).toMatchObject({ code: "22023" });
    expect(await complete(MGR_A, plain, [{ path: k }], { lat: 0, lng: 0 })).toMatchObject({
      status: "COMPLETED",
      geofence_status: "no_building_coords",
      distance_m: null,
    });

    const ask = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-10T17:00:00+07:00", type: await typeId(ORG, "hoi_gia_han"), system: true });
    expect(await complete(MGR_A, ask, [])).toMatchObject({ status: "COMPLETED", photos: 0, geofence_status: "gps_denied" });
    // Không ảnh ⇒ đường thưởng / tick tự bỏ qua như hôm nay (job_photo_ok sai).
    expect(await bonusAndTick(MGR_A, ask)).toEqual([]);

    // Chủ tắt geofence nghiệm thu ⇒ disabled (vẫn ghi khoảng cách).
    await db.query("insert into public.settings(user_id, key, value) values ($1, 'acceptance_geofence', '{\"enabled\": false}')", [MGR_A]);
    const off = await newJob({ creator: MGR_A, assignee: MGR_A, deadline: "2027-03-10T17:00:00+07:00", building: B.GEO });
    const k2 = await upload(MGR_A, photoKey(MGR_A, off, "y.jpg"));
    expect(await complete(MGR_A, off, [{ path: k2 }], { lat: 0.0009, lng: 0 })).toMatchObject({ geofence_status: "disabled", distance_m: 100 });
    await db.query("delete from public.settings");
  });

  it("iss của JWT lạ ⇒ lưu khoá kho thay URL (không ghép tên miền từ dữ liệu client)", async () => {
    const j = await newJob({ creator: MGR_A, assignee: MGR_A, deadline: "2027-03-10T17:00:00+07:00" });
    const k = await upload(MGR_A, photoKey(MGR_A, j, "z.jpg"));
    await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ iss: "https://evil.example/auth/v1" })]);
    try {
      await complete(MGR_A, j, [{ path: "https://evil.example/storage/v1/object/public/job-attachments/" + k }]);
    } finally {
      await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ iss: ISS })]);
    }
    expect((await job(j)).completion_attachments).toEqual([k]);
  });
});

describe("chặn Xong thẳng khi đã bật (2a.1)", () => {
  it("việc máy giao / việc có bước: web UPDATE sang COMPLETED bị chặn (kể cả đổi loại cùng lúc); việc tự tạo không bước vẫn xong, thưởng và tick như cũ (T2.19)", async () => {
    await db.exec("delete from public.test_calls");
    const sys = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-10T17:00:00+07:00", system: true });
    const decor = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-10T17:00:00+07:00", type: await typeId(ORG, "decor") });
    for (const id of [sys, decor]) {
      expect(await fail(webComplete(MGR_A, id))).toMatchObject({ code: "P0001", hint: "job_rule:complete_in_app" });
      expect((await job(id)).status).toBe("IN_PROGRESS");
    }
    expect(
      await fail(asUser(MGR_A, () => db.query("update public.jobs set status = 'COMPLETED', job_type_id = null where id = $1", [decor]))),
    ).toMatchObject({ code: "P0001" });

    // T2.19: bản web cũ bấm Xong việc tự tạo.
    const self = await webCreate(MGR_A, MGR_A, "2027-03-10T17:00:00+07:00");
    expect((await webComplete(MGR_A, self)).rows).toHaveLength(1);
    expect((await job(self)).status).toBe("COMPLETED");
    expect(await bonusAndTick(MGR_A, self)).toEqual(["award_job_bonus", "v5_tick_attendance"]);
    // Việc chủ giao không bước cũng như cũ.
    const owned = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-10T17:00:00+07:00" });
    expect((await webComplete(MGR_A, owned)).rows).toHaveLength(1);
    // Vai máy chủ (không JWT) vẫn đóng được việc máy giao.
    await db.query("update public.jobs set status = 'COMPLETED', exclude_from_salary = true where id = $1", [sys]);
    expect((await job(sys)).status).toBe("COMPLETED");
  });
});

describe("đường máy chủ của đợt 1 vẫn chạy khi bật Dời", () => {
  it("bộ sinh, tự xong kiểm tra nhà, chủ đóng việc giữ, dời ngày lễ, đóng SOURCE_GONE; việc kiem_tra_nha từ chối complete_job_v1, không dời được (T2.6)", async () => {
    await flags(ORG, { autogen: true, inspection_jobs: true, postpone: true });
    await today("2026-12-21");
    expect((await run(ORG, at("2026-12-21"))).INSPECTION_DUE).toMatchObject({ created: 3 });
    const [a1] = await inspectionJob(B.A1);
    // Web cũ bấm Xong việc máy giao ⇒ chặn; lượt FULL hoàn tất ⇒ tự xong.
    expect(await fail(webComplete(MGR_A, a1.id))).toMatchObject({ code: "P0001" });
    await fullDone(B.A1, "2026-12-21");
    expect((await inspectionJob(B.A1))[0].status).toBe("COMPLETED");

    // Không nhận ảnh thay cho lượt FULL, kể cả khi loại bị đổi trước đó.
    const [b3] = await inspectionJob(B.B3);
    const k = await upload(MGR_B, photoKey(MGR_B, b3.id, "kiem.jpg"));
    await db.query("update public.jobs set job_type_id=null where id=$1", [b3.id]);
    expect(await fail(complete(MGR_B, b3.id, [{ path: k }]))).toMatchObject({ hint: "job_rule:inspection_only" });
    expect(await fail(postpone(MGR_B, b3.id, "2026-12-22"))).toMatchObject({ hint: "job_rule:postpone_inspection" });
    expect(await scalar("select state as v from public.job_sources where job_id=$1", [b3.id])).toBe("OPEN");
    await fullDone(B.B3, "2026-12-21");

    // Chủ đóng việc đang giữ (UNASSIGNED).
    const [none] = await inspectionJob(B.NONE);
    expect(
      await asUser(OWNER, () => scalar<Json>("select public.owner_handle_held_job_v1($1, 'CLOSE', 'Thử đóng', null) as v", [none.id])),
    ).toMatchObject({ status: "COMPLETED" });

    // Ngày 22/12: A2 đến hạn. Không dời được việc kiểm tra nhà.
    await today("2026-12-22");
    expect((await run(ORG, at("2026-12-22"))).INSPECTION_DUE).toMatchObject({ created: 1 });
    const [a2] = await inspectionJob(B.A2);
    expect(await fail(postpone(MGR_A, a2.id, "2026-12-23"))).toMatchObject({ code: "P0001", hint: "job_rule:postpone_inspection" });
    // Ngày lễ nhập sau ⇒ máy dời hạn qua job_deadline_shift_v1 (biến phiên), không bị trigger hạn chặn.
    await db.query("insert into public.salary_holidays(organization_id, user_id, holiday_date) values ($1, $2, '2026-12-22')", [ORG, OWNER]);
    expect((await run(ORG, at("2026-12-22", "08:00"))).HOLIDAY_SHIFT).toEqual({ shifted: 1 });
    expect(iso((await inspectionJob(B.A2))[0].deadline)).toBe("2026-12-23T16:59:59.999Z");
    expect((await job(a2.id)).postpone_count).toBe(0);
    // Toà bị loại trừ ⇒ máy đóng SOURCE_GONE.
    await db.query("update public.building_duties set excluded = true, excluded_reason = 'thử' where building_id = $1", [B.A2]);
    expect((await run(ORG, at("2026-12-22", "08:30"))).INSPECTION_DUE).toMatchObject({ closed: 1 });
    expect((await inspectionJob(B.A2))[0]).toMatchObject({ status: "COMPLETED", system_close_reason: "SOURCE_GONE" });
    await db.query("delete from public.salary_holidays");
    // Các phần sau thử luật dời: tắt bộ sinh để lượt quét phép không giữ việc.
    await flags(ORG, { autogen: false, inspection_jobs: false });
  });
});

describe("2a.2 dời việc", () => {
  const D10 = "2027-03-10T17:00:00+07:00";
  let j1 = "";
  let j2 = "";
  let j3 = "";

  it("b2/b3: không hạ Gấp hay đổi loại để bỏ qua bước ảnh", async () => {
    for (const system of [false, true]) {
      const id = await newJob({ creator: OWNER, assignee: MGR_A, deadline: D10, priority: "URGENT", type: await typeId(ORG, "decor"), system });
      for (const field of ["priority='NORMAL'", "job_type_id=null"]) {
        const patch = asUser(MGR_A, () => db.query(`update public.jobs set ${field} where id=$1`, [id]));
        expect(await fail(patch)).toMatchObject({ hint: "job_rule:assignment_locked" });
      }
    }
  });

  it("b1: Xong việc máy giao khác đóng đúng sổ nguồn", async () => {
    const id = await newJob({ creator: OWNER, assignee: MGR_A, deadline: D10, type: await typeId(ORG, "hoi_gia_han"), system: true });
    await db.query("insert into public.job_sources (organization_id,job_id,source_type,source_key,state) values ($1,$2,'RENEWAL_ASK','contract:test','OPEN')", [ORG,id]);
    await complete(MGR_A,id,[]);
    expect(await scalar("select state as v from public.job_sources where job_id=$1", [id])).toBe("DONE");
  });

  it("T2.1: hạn thứ Tư 10/03/2027 dời sang thứ Sáu 12/03 ⇒ hạn gốc giữ 10/03, lần dời 1, một dòng lịch sử", async () => {
    await today("2027-03-10");
    j1 = await webCreate(MGR_A, MGR_A, D10);
    const r = await postpone(MGR_A, j1, "2027-03-12", "  Chờ thợ  ");
    expect(r).toMatchObject({ status: "APPLIED", postpone_count: 1, postpone_max: 3 });
    const j = await job(j1);
    expect(iso(j.deadline)).toBe("2027-03-12T10:00:00.000Z");
    expect(iso(j.original_deadline)).toBe("2027-03-10T10:00:00.000Z");
    expect(j.postpone_count).toBe(1);
    expect(await changes(j1)).toEqual([
      expect.objectContaining({ seq: 1, kind: "POSTPONE", status: "APPLIED", reason_group: "WAIT_PARTS", reason_text: "Chờ thợ", actor_id: MGR_A }),
    ]);
  });

  it("T2.9: hai lần cùng phiên bản ⇒ lần hai PT409, hạn không đổi thêm", async () => {
    j2 = await webCreate(MGR_A, MGR_A, D10);
    const v = (await job(j2)).updated_at;
    await postpone(MGR_A, j2, "2027-03-11", "Khách hẹn lại", v);
    expect(await fail(postpone(MGR_A, j2, "2027-03-12", "Khách hẹn lại", v))).toMatchObject({ code: "PT409", hint: "job_rule:stale" });
    expect(iso((await job(j2)).deadline)).toBe("2027-03-11T10:00:00.000Z");
    expect((await job(j2)).postpone_count).toBe(1);
  });

  it("T2.2 / T2.3: quá 5 ngày, Chủ nhật, ngày lễ, ngày nghỉ phép, ngày đã qua, không sau hạn ⇒ từ chối; đúng 5 ngày được", async () => {
    const j = await webCreate(MGR_A, MGR_A, D10);
    const bad: [string, string][] = [
      ["2027-03-16", "job_rule:postpone_window"], // T2.2: 6 ngày
      ["2027-03-14", "job_rule:postpone_not_workday"], // T2.3: Chủ nhật
      ["2027-03-10", "job_rule:postpone_window"], // không sau hạn
      ["2027-03-09", "job_rule:postpone_window"],
    ];
    await db.query("insert into public.salary_holidays(organization_id, user_id, holiday_date) values ($1, $2, '2027-03-11')", [ORG, OWNER]);
    bad.push(["2027-03-11", "job_rule:postpone_not_workday"]);
    await db.query(
      "insert into public.salary_attendance_day(user_id, work_date, status, organization_id) values ($1, '2027-03-13', 'leave_approved', $2)",
      [MGR_A, ORG],
    );
    bad.push(["2027-03-13", "job_rule:postpone_not_workday"]);
    for (const [to, hint] of bad) expect(await fail(postpone(MGR_A, j, to)), to).toMatchObject({ code: "P0001", hint });
    expect((await job(j)).postpone_count).toBe(0);
    expect(await changes(j)).toEqual([]);
    expect(await postpone(MGR_A, j, "2027-03-15")).toMatchObject({ status: "APPLIED" });
    await db.query("delete from public.salary_holidays");
    await db.query("delete from public.salary_attendance_day");
    // Việc quá hạn: ngày đích không được là ngày đã qua.
    const late = await webCreate(MGR_A, MGR_A, "2027-03-08T17:00:00+07:00");
    expect(await fail(postpone(MGR_A, late, "2027-03-09"))).toMatchObject({ code: "P0001", hint: "job_rule:postpone_window" });
    expect(await postpone(MGR_A, late, "2027-03-12")).toMatchObject({ status: "APPLIED" });
  });

  it("T2.4: lần thứ tư thành yêu cầu chờ chủ, hạn chưa đổi; giữ giờ của hạn khi dời", async () => {
    j3 = await webCreate(MGR_A, MGR_A, "2027-03-10T09:30:00+07:00");
    for (const to of ["2027-03-11", "2027-03-12", "2027-03-13"]) expect(await postpone(MGR_A, j3, to)).toMatchObject({ status: "APPLIED" });
    expect(iso((await job(j3)).deadline)).toBe("2027-03-13T02:30:00.000Z");
    const r = await postpone(MGR_A, j3, "2027-03-16", "Gioăng đặt hàng chưa về");
    expect(r).toMatchObject({ status: "PENDING_OWNER", postpone_count: 3 });
    expect(iso(r.requested_deadline as string)).toBe("2027-03-16T02:30:00.000Z");
    const j = await job(j3);
    expect(j.postpone_count).toBe(3);
    expect(iso(j.deadline)).toBe("2027-03-13T02:30:00.000Z");
    expect(await fail(postpone(MGR_A, j3, "2027-03-15"))).toMatchObject({ code: "P0001", hint: "job_rule:postpone_pending" });
  });

  it("chủ quyết: người không phải chủ / công ty khác bị từ chối; cho dời thêm ⇒ hạn đổi, lần dời 4; quyết lại ⇒ PT409; không cho ⇒ REJECTED, hạn giữ", async () => {
    const pending = await scalar<string>("select id as v from public.job_deadline_changes where job_id = $1 and status = 'PENDING_OWNER'", [j3]);
    expect(await fail(decide(MGR_A, pending, true))).toMatchObject({ code: "42501", hint: "job_rule:owner_only" });
    expect(await code(decide(OWNER2, pending, true))).toBe("42501");
    expect(await decide(OWNER, pending, true, "Đồng ý")).toMatchObject({ status: "APPLIED", owner_decision: "ACCEPTED", postpone_count: 4 });
    expect(iso((await job(j3)).deadline)).toBe("2027-03-16T02:30:00.000Z");
    expect(iso((await job(j3)).original_deadline)).toBe("2027-03-10T02:30:00.000Z");
    expect(await fail(decide(OWNER, pending, false))).toMatchObject({ code: "PT409", hint: "job_rule:postpone_decided" });

    const again = await postpone(MGR_A, j3, "2027-03-17", "Thợ hẹn lại");
    expect(again).toMatchObject({ status: "PENDING_OWNER" });
    expect(await decide(OWNER, again.change_id as string, false)).toMatchObject({ status: "REJECTED", owner_decision: "REJECTED" });
    expect(iso((await job(j3)).deadline)).toBe("2027-03-16T02:30:00.000Z");
    expect((await job(j3)).postpone_count).toBe(4);
  });

  it("chủ chấm lý do lần dời đã áp: chỉ ghi quyết định, hạn giữ; yêu cầu cũ mà việc đã đổi hạn ⇒ không áp được", async () => {
    const applied = await scalar<string>("select id as v from public.job_deadline_changes where job_id = $1 and seq = 1", [j1]);
    expect(await decide(OWNER, applied, false, "Lý do chưa rõ")).toMatchObject({ status: "APPLIED", owner_decision: "REJECTED" });
    expect(iso((await job(j1)).deadline)).toBe("2027-03-12T10:00:00.000Z");
    expect(await changes(j1)).toEqual([expect.objectContaining({ owner_decision: "REJECTED", owner_note: "Lý do chưa rõ" })]);

    const p = await postpone(MGR_A, j3, "2027-03-17", "Thợ hẹn lại");
    await ownerSet(OWNER, j3, "2027-03-18T09:30:00+07:00", "Chủ đặt lại");
    expect(await fail(decide(OWNER, p.change_id as string, true))).toMatchObject({ code: "PT409", hint: "job_rule:stale" });
    expect(await fail(decide(OWNER, p.change_id as string, false))).toMatchObject({ code: "PT409" });
    expect(await scalar("select count(*)::int as v from public.job_deadline_changes where job_id=$1 and status='PENDING_OWNER'", [j3])).toBe(0);
  });

  it("T2.5 việc Gấp, việc chưa có hạn, thiếu lý do, người không nhận việc, công ty khác ⇒ từ chối", async () => {
    const urgent = await newJob({ creator: OWNER, assignee: MGR_A, deadline: D10, priority: "URGENT" });
    expect(await fail(postpone(MGR_A, urgent, "2027-03-11"))).toMatchObject({ code: "P0001", hint: "job_rule:postpone_urgent" });
    const noDeadline = await webCreate(MGR_A, MGR_A, null);
    expect(await fail(postpone(MGR_A, noDeadline, "2027-03-11"))).toMatchObject({ code: "P0001", hint: "job_rule:postpone_no_deadline" });
    const j = await webCreate(MGR_A, MGR_A, D10);
    for (const reason of [null, "", "   ", "\t\n\u00a0"]) {
      expect(await fail(postpone(MGR_A, j, "2027-03-11", reason))).toMatchObject({ code: "22023", hint: "job_rule:postpone_reason_required" });
    }
    expect(await fail(postpone(MGR_A, j, "2027-03-11", "ok", undefined, "nhóm lạ"))).toMatchObject({ code: "22023" });
    expect(await fail(postpone(MGR_A, j, "2027-03-11", "ok", null))).toMatchObject({ code: "22023" });
    expect(await fail(postpone(MGR_B, j, "2027-03-11"))).toMatchObject({ code: "42501", hint: "job_rule:not_assignee" });
    expect(await fail(postpone(OWNER, j, "2027-03-11"))).toMatchObject({ code: "42501" });
    expect(await fail(postpone(MGR2, j, "2027-03-11"))).toMatchObject({ code: "42501" });
    expect(await changes(j)).toEqual([]);
  });

  it("T2.7: sửa hạn qua PostgREST (người nhận, quản lý khác) bị chặn; cùng phút ⇒ coi như không đổi; đặt hạn lần đầu được; xoá hạn bị chặn", async () => {
    for (const who of [MGR_A, MGR_B, OWNER]) {
      expect(await fail(webEdit(who, j2, { deadline: "2027-03-20T17:00:00+07:00" }))).toMatchObject({
        code: "P0001",
        hint: "job_rule:deadline_postpone_only",
      });
    }
    expect(await fail(webEdit(MGR_A, j2, { deadline: null }))).toMatchObject({ code: "P0001" });
    // Bản cũ gửi lại hạn cắt tới phút, biên nhận lệch. Bản mới chỉ gửi tiêu đề.
    const exact = await newJob({ creator: MGR_A, assignee: MGR_A, deadline: "2027-03-10T23:59:59.999+07:00" });
    await expect(webEdit(MGR_A, exact, { title: "Tên cũ", deadline: "2027-03-10T23:59:00+07:00" })).rejects.toThrow("Chưa xác nhận");
    expect((await webEdit(MGR_A, exact, { title: "Tên mới" })).rows).toHaveLength(1);
    expect((await job(exact)).title).toBe("Tên mới");
    expect(iso((await job(exact)).deadline)).toBe("2027-03-10T16:59:59.999Z");
    // Hạn đang trống ⇒ đặt lần đầu được (hạn gốc = hạn đó); đặt rồi thì không đổi thẳng được nữa.
    const fresh = await webCreate(MGR_A, MGR_A, null);
    await webEdit(MGR_A, fresh, { deadline: "2027-03-12T17:00:00+07:00" });
    expect(iso((await job(fresh)).original_deadline)).toBe("2027-03-12T10:00:00.000Z");
    expect(await fail(webEdit(MGR_A, fresh, { deadline: "2027-03-13T17:00:00+07:00" }))).toMatchObject({ code: "P0001" });
  });

  it("vai máy chủ không có cửa / biến phiên cũng không đổi hạn được; biến phiên do client đặt không có tác dụng; cửa không rò sau RPC", async () => {
    expect(await fail(db.query("update public.jobs set deadline = '2027-03-20T17:00:00+07:00' where id = $1", [j2]))).toMatchObject({
      code: "P0001",
    });
    expect(
      await fail(
        asUser(MGR_A, async () => {
          await db.query("select set_config('app.job_deadline_writer', 'job_deadline_shift_v1', false)");
          try {
            await db.query("update public.jobs set deadline = '2027-03-20T17:00:00+07:00' where id = $1", [j2]);
          } finally {
            await db.query("select set_config('app.job_deadline_writer', '', false)");
          }
        }),
      ),
    ).toMatchObject({ code: "P0001" });
    const j = await webCreate(MGR_A, MGR_A, D10);
    // Cùng giao dịch, ngay sau khi RPC dời xong: cửa đã đóng, lệnh đổi hạn kế tiếp bị chặn.
    await db.exec("begin");
    try {
      await postpone(MGR_A, j, "2027-03-11");
      expect(await count("select 1 from app_private.job_deadline_writer_xids")).toBe(0);
      expect(await fail(db.query("update public.jobs set deadline = '2027-03-12T17:00:00+07:00' where id = $1", [j]))).toMatchObject({
        code: "P0001",
      });
    } finally {
      await db.exec("rollback");
    }
  });

  it("chủ đổi hạn ngoài luật: có lịch sử OWNER_SET, không tính lần dời, hạn gốc giữ; người khác / sai phiên bản / thiếu lý do bị từ chối", async () => {
    const j = await newJob({ creator: OWNER, assignee: MGR_A, deadline: D10, priority: "URGENT" });
    expect(await fail(ownerSet(MGR_A, j, "2027-03-25T10:00:00+07:00", "x"))).toMatchObject({ code: "42501", hint: "job_rule:owner_only" });
    expect(await code(ownerSet(OWNER2, j, "2027-03-25T10:00:00+07:00", "x"))).toBe("42501");
    expect(await fail(ownerSet(OWNER, j, "2027-03-25T10:00:00+07:00", "  "))).toMatchObject({ code: "22023" });
    expect(await fail(ownerSet(OWNER, j, "2027-03-25T10:00:00+07:00", "Khách đi vắng", "2027-01-01T00:00:00Z"))).toMatchObject({
      code: "PT409",
    });
    const r = await ownerSet(OWNER, j, "2027-03-25T10:00:00+07:00", "Khách đi vắng", (await job(j)).updated_at);
    expect(r).toMatchObject({ changed: true, postpone_count: 0 });
    const after = await job(j);
    expect(iso(after.deadline)).toBe("2027-03-25T03:00:00.000Z");
    expect(iso(after.original_deadline)).toBe("2027-03-10T10:00:00.000Z");
    expect(await changes(j)).toEqual([expect.objectContaining({ kind: "OWNER_SET", status: "APPLIED", reason_group: "OWNER", actor_id: OWNER })]);
    expect(await ownerSet(OWNER, j, "2027-03-25T10:00:00+07:00", "Lặp lại")).toMatchObject({ changed: false });
  });

  it("hộp Duyệt lý do dời: chỉ chủ đọc; có xin dời đang chờ, lý do chờ chấm và lần đã quyết", async () => {
    const p = await postpone(MGR_A, j3, "2027-03-19", "Thợ ốm");
    const q = await asUser(OWNER, () => scalar<{ items: Json[]; version: number; postpone_max: number }>("select public.owner_postpone_queue_v1($1) as v", [ORG]));
    expect(q).toMatchObject({ version: 1, postpone_max: 3 });
    expect(q.items[0]).toMatchObject({ change_id: p.change_id, review_state: "FOURTH_REQUEST", actor_name: "Quản lý A", reason_text: "Thợ ốm" });
    const states = new Set(q.items.map((x) => x.review_state));
    expect(states).toEqual(new Set(["FOURTH_REQUEST", "WAITING_REVIEW", "DONE"]));
    expect(q.items.every((x) => x.job_id !== undefined && x.postpone_no !== undefined)).toBe(true);
    expect(await code(asUser(MGR_A, () => db.query("select public.owner_postpone_queue_v1($1)", [ORG])))).toBe("42501");
    expect(await code(asUser(OWNER, () => db.query("select public.owner_postpone_queue_v1($1)", [ORG2])))).toBe("42501");
    expect(await code(asUser(OWNER2, () => db.query("select public.owner_postpone_queue_v1($1)", [ORG])))).toBe("42501");
    // Công ty 2 không thấy lịch sử của công ty 1.
    expect(await asUser(OWNER2, () => count("select 1 from public.job_deadline_changes"))).toBe(0);
  });
});

describe("T2.8 Hermes khi đã bật Dời", () => {
  it("sửa hạn qua deadlineDate ⇒ write_failed (P0001) → lý do crm_refused, hạn không đổi; sửa tên vẫn được; nhân viên huỷ việc chủ giao ⇒ từ chối, chủ huỷ được", async () => {
    const j = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-10T17:00:00+07:00" });
    const w = await hermesWrite(OWNER, { kind: "write", action: "task.update", actorId: OWNER, jobId: j, job: { deadline: "2027-03-12T17:00:00+07:00" } });
    expect(w).toMatchObject({ kind: "write_failed", sqlstate: "P0001" });
    expect(String(w.message)).toContain("Hạn việc chỉ đổi bằng nút Dời trên app");
    expect(await hermesReason(w)).toBe("crm_refused");
    expect(iso((await job(j)).deadline)).toBe("2027-03-10T10:00:00.000Z");

    const t = await hermesWrite(OWNER, { kind: "write", action: "task.update", actorId: OWNER, jobId: j, job: { title: "Tên Hermes" } });
    expect(t.kind).toBe("written");
    expect((await job(j)).title).toBe("Tên Hermes");

    const c = await hermesWrite(MGR_A, { kind: "write", action: "task.cancel", actorId: MGR_A, jobId: j });
    expect(c).toMatchObject({ kind: "write_failed", sqlstate: "P0001" });
    expect(await hermesReason(c)).toBe("crm_refused");
    expect(await count("select 1 from public.jobs where id = $1", [j])).toBe(1);
    expect((await hermesWrite(OWNER, { kind: "write", action: "task.cancel", actorId: OWNER, jobId: j })).kind).toBe("written");
    expect(await count("select 1 from public.jobs where id = $1", [j])).toBe(0);
  });
});

describe("xoá việc khi đã bật Dời", () => {
  const LATE = "2027-03-05T17:00:00+07:00";

  it("nhân viên: việc máy giao, chủ giao, đã tới hạn không xoá được; việc tự tạo chưa tới hạn / chưa có hạn vẫn xoá; vai máy chủ không bị chặn", async () => {
    await today("2027-03-10");
    const sys = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-20T17:00:00+07:00", system: true });
    const owned = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-20T17:00:00+07:00" });
    const dueToday = await webCreate(MGR_A, MGR_A, "2027-03-10T23:00:00+07:00");
    const overdue = await webCreate(MGR_A, MGR_A, LATE);
    for (const id of [sys, owned]) expect(await fail(webDelete(MGR_A, id))).toMatchObject({ code: "P0001", hint: "job_rule:delete_assigned" });
    for (const id of [dueToday, overdue]) expect(await fail(webDelete(MGR_A, id))).toMatchObject({ code: "P0001", hint: "job_rule:delete_due" });
    const later = await webCreate(MGR_A, MGR_A, "2027-03-11T08:00:00+07:00");
    const none = await webCreate(MGR_A, MGR_A, null);
    for (const id of [later, none]) expect((await webDelete(MGR_A, id)).rows).toHaveLength(1);
    // Vai máy chủ (không JWT) và công ty chưa bật vẫn xoá như cũ, kể cả việc đã xong.
    await db.query("delete from public.jobs where id = $1", [sys]);
    expect(await count("select 1 from public.jobs where id = $1", [sys])).toBe(0);
    const x = await newJob({ org: ORG2, creator: OWNER2, assignee: MGR2, deadline: "2027-03-01T17:00:00+07:00" });
    const xDone = await newJob({ org: ORG2, creator: OWNER2, assignee: MGR2, deadline: null });
    await webComplete(MGR2, xDone);
    for (const id of [x, xDone]) expect((await webDelete(MGR2, id)).rows).toHaveLength(1);
  });

  it("chủ: xoá được mọi việc chưa xong, kể cả việc máy giao, chủ giao và đã quá hạn; chủ công ty khác không chạm được", async () => {
    await today("2027-03-10");
    const ids = [
      await newJob({ creator: OWNER, assignee: MGR_A, deadline: LATE, system: true }),
      await newJob({ creator: OWNER, assignee: MGR_A, deadline: LATE }),
      await newJob({ creator: OWNER, assignee: null, deadline: "2027-03-20T17:00:00+07:00", system: true }),
      await webCreate(MGR_A, MGR_A, LATE),
      await webCreate(MGR_A, MGR_A, null),
    ];
    for (const id of ids) {
      expect((await webDelete(OWNER2, id)).rows).toHaveLength(0);
      expect((await webDelete(OWNER, id)).rows).toHaveLength(1);
    }
    expect(await count("select 1 from public.jobs where id = any($1::uuid[])", [ids])).toBe(0);
  });

  it("chủ công ty khác đang làm nhân viên ở công ty này: chịu luật của nhân viên, không được miễn như chủ", async () => {
    await today("2027-03-10");
    const ids = [
      await newJob({ creator: OWNER, assignee: MGR_A, deadline: LATE, system: true }),
      await newJob({ creator: OWNER, assignee: MGR_A, deadline: LATE }),
      await webCreate(MGR_A, MGR_A, LATE),
    ];
    await db.query(
      "insert into public.organization_memberships(organization_id, user_id, status, activated_at) values ($1, $2, 'ACTIVE', now())",
      [ORG, OWNER2],
    );
    try {
      for (const [i, hint] of ["job_rule:delete_assigned", "job_rule:delete_assigned", "job_rule:delete_due"].entries())
        expect(await fail(webDelete(OWNER2, ids[i]))).toMatchObject({ code: "P0001", hint });
    } finally {
      await db.query("delete from public.organization_memberships where organization_id = $1 and user_id = $2", [ORG, OWNER2]);
    }
    expect(await count("select 1 from public.jobs where id = any($1::uuid[])", [ids])).toBe(3);
  });

  it("việc đã xong: chủ và nhân viên đều không xoá được, kể cả việc tự tạo không đặt hạn", async () => {
    await today("2027-03-10");
    const own = await webCreate(MGR_A, MGR_A, null);
    await webComplete(MGR_A, own);
    const owned = await newJob({ creator: OWNER, assignee: MGR_A, deadline: LATE });
    await db.query("update public.jobs set status = 'COMPLETED', completion_time = now() where id = $1", [owned]);
    for (const id of [own, owned]) {
      for (const uid of [OWNER, MGR_A]) {
        expect(await fail(webDelete(uid, id))).toMatchObject({
          code: "P0001",
          hint: "job_rule:delete_completed",
          message: expect.stringContaining("Việc đã xong không xoá được"),
        });
      }
    }
    expect(await count("select 1 from public.jobs where id = any($1::uuid[])", [[own, owned]])).toBe(2);
  });

  it("chủ xoá việc kiểm tra nhà: sổ nguồn ghi ai xoá, ngày nào; máy không giao lại cho tới sau lượt kiểm tra đủ nhà kế tiếp", async () => {
    await flags(ORG, { autogen: true, inspection_jobs: true });
    const open = async () => (await inspectionJob(B.A1)).filter((j) => j.status === "IN_PROGRESS");
    const quet = async (d: string, hm?: string) => {
      await today(d);
      await run(ORG, at(d, hm));
    };
    await quet("2027-03-10");
    const [viec] = await open();
    const ma = await scalar<string>("select code as v from public.jobs where id = $1", [viec.id]);
    expect(await fail(webDelete(MGR_A, viec.id))).toMatchObject({ hint: "job_rule:delete_assigned" });
    expect((await webDelete(OWNER, viec.id)).rows).toHaveLength(1);
    const nguon = async () =>
      (
        await db.query<Json>(
          "select state, close_reason, job_id, meta from public.job_sources where source_ref_id = $1 and close_reason = 'OWNER_DELETED'",
          [B.A1],
        )
      ).rows;
    const dau = [
      {
        state: "SYSTEM_CLOSED",
        close_reason: "OWNER_DELETED",
        job_id: null,
        meta: expect.objectContaining({ owner_deleted_on: "2027-03-10", owner_deleted_by: OWNER, job_code: ma }),
      },
    ];
    expect(await nguon()).toEqual(dau);
    await quet("2027-03-10", "09:00");
    await quet("2027-03-11");
    await quet("2027-03-17");
    expect(await open()).toEqual([]);
    expect(await nguon()).toEqual(dau);
    await fullDone(B.A1, "2027-03-17");
    await quet("2027-03-24");
    expect(await open()).toHaveLength(1);
    await flags(ORG, { autogen: false, inspection_jobs: false });
  });
});

describe("cách ly công ty", () => {
  it("công ty 2 không xong / dời / quyết / đổi hạn được việc của công ty 1; công tắc công ty 1 không ảnh hưởng công ty 2", async () => {
    const j = await newJob({ creator: OWNER, assignee: MGR_A, deadline: "2027-03-10T17:00:00+07:00" });
    expect(await code(complete(MGR2, j, []))).toBe("42501");
    expect(await code(postpone(MGR2, j, "2027-03-11"))).toBe("42501");
    expect(await code(ownerSet(OWNER2, j, "2027-03-12T17:00:00+07:00", "x"))).toBe("42501");
    // Công ty 2 chưa bật: sửa hạn thẳng, xong thẳng việc máy giao như cũ.
    const y = await newJob({ org: ORG2, creator: OWNER2, assignee: MGR2, deadline: "2027-03-10T17:00:00+07:00", system: true });
    await webEdit(MGR2, y, { deadline: "2027-03-15T17:00:00+07:00" });
    expect(iso((await job(y)).deadline)).toBe("2027-03-15T10:00:00.000Z");
    expect((await webComplete(MGR2, y)).rows).toHaveLength(1);
    expect(await fail(postpone(MGR2, y, "2027-03-16"))).toMatchObject({ code: "P0001", hint: "job_rule:postpone_off" });
  });
});
