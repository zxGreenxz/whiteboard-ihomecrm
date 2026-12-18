// @vitest-environment node
// Sổ nguồn việc + cột nguồn của việc + loại việc hệ thống
// (supabase/migrations/20261218092556_so_nguon_viec_va_loai_viec_he_thong.sql, plan «việc tự sinh vào Hôm nay» đợt 1 mục 1.4).
//
// Chạy migration THẬT trên PGlite. Hàm xét chủ công ty app_private.ie_actor_is_company_owner_v1 là định nghĩa CUỐI CÙNG
// trong thư mục migration (khuôn liveDefinitionOf) và được ghim md5 = thân đang chạy trên production (đọc 18/12/2026).
// Phần còn lại của jobs / job_types là bản tối thiểu mang đúng tên trigger production (thứ tự chữ cái quyết định thứ tự chạy).
// Đồng thời hai phiên thật (T1.3) PGlite không làm được — kiểm ở scripts/tests/test-so-nguon-viec-live.sql trên TEST.
// Mọi id, tên, số ở đây là giả.
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { selectableJobTypes } from "../jobTypeValidation";

const db = new PGlite();
const read = (path: string) => readFileSync(path, "utf8").replace(/\r/g, "");
const MIGRATION = "supabase/migrations/20261218092556_so_nguon_viec_va_loai_viec_he_thong.sql";
const migration = read(MIGRATION);
const MIG_DIR = "supabase/migrations";
const BEFORE_FIX = readdirSync(MIG_DIR)
  .filter((f) => f.endsWith(".sql") && f < MIGRATION.slice(MIG_DIR.length + 1))
  .sort()
  .map((f) => read(join(MIG_DIR, f)));
function liveBeforeFix(name: string) {
  const re = new RegExp(`^CREATE OR REPLACE FUNCTION ${name.replace(/\./g, "\\.")}\\s*\\(`, "gim");
  let hit: { text: string; start: number } | null = null;
  for (const text of BEFORE_FIX) for (const m of text.matchAll(re)) hit = { text, start: m.index ?? 0 };
  if (!hit) throw Error(name);
  const tag = /\$[A-Za-z_]*\$/.exec(hit.text.slice(hit.start))?.[0];
  const open = tag ? hit.text.indexOf(tag, hit.start) : -1;
  const end = open < 0 || !tag ? -1 : hit.text.indexOf(tag, open + tag.length);
  if (!tag || end < 0) throw Error(name);
  return hit.text.slice(hit.start, end + tag.length) + ";";
}
const OWNER_FN = liveBeforeFix("app_private.ie_actor_is_company_owner_v1");
const OWNER_FN_PROD_MD5 = "ef2e6515539f164f8dc43f72099ce0a0";

const id = (n: number) => `0d1b0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(1);
const ORG_NO_OWNER = id(2);
const ORG_TWO_REPAIRS = id(3);
const ORG_CLOSED = id(4);
const ORG_LATER = id(5);
const OWNER = id(11);
const STAFF = id(12);
const STAFF2 = id(13);
const OWNER_R = id(14);
const OWNER_C = id(15);
const OWNER_L = id(16);
const T_REPAIR = id(21);
const T_DECOR = id(22);
const T_VE = id(23);
const T_VESINH = id(24);
const T_SALE_BONUS = id(25);
const T_CONTRACT = id(26);
const J_SELF = id(31);
const J_OWNER = id(32);
const J_OTHER = id(33);
const J_STAFF_UNASSIGNED = id(34);
const J_OWNER_UNASSIGNED = id(35);
const J_DUP_TYPE = id(36);
const OLD_STAMP = "2026-01-01T00:00:00.000Z";
const D1 = "2026-03-10T10:00:00.000Z";
const D2 = "2026-03-12T10:00:00.000Z";
const SYSTEM_KEYS = ["kiem_tra_nha", "hoi_gia_han", "chot_hd_qua_han", "ve_sinh", "decor", "bao_sale", "hoi_can_don", "sua_chua"];

type Row = Record<string, unknown>;
async function one<T = Row>(sql: string, params: unknown[] = []) {
  const { rows } = await db.query<T>(sql, params);
  return rows[0];
}
async function count(sql: string, params: unknown[] = []) {
  return (await one<{ n: number }>(`select count(*)::int as n from (${sql}) x`, params)).n;
}
async function jwt(uid: string | null) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid ?? ""]);
}
// Như PostgREST: vai authenticated + JWT của người gọi.
async function asApi<T>(uid: string, fn: () => Promise<T>): Promise<T> {
  await jwt(uid);
  await db.exec("set role authenticated");
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
    await jwt(null);
  }
}
async function errorOf(fn: () => Promise<unknown>) {
  try {
    await fn();
    return null;
  } catch (e) {
    return e as { message: string; code?: string };
  }
}
async function insertJob(values: Row) {
  const cols = Object.keys(values);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.jobs(${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")}) returning id`,
    Object.values(values),
  );
  return rows[0].id;
}
const job = (jobId: string) =>
  one<{
    source_kind: string;
    original_deadline: string | null;
    deadline: string | null;
    postpone_count: number;
    held_reason: string | null;
    held_at: string | null;
    system_close_reason: string | null;
    updated_at: string;
    job_type_id: string | null;
  }>(
    `select source_kind, original_deadline::text, deadline::text, postpone_count, held_reason, held_at::text,
            system_close_reason, updated_at::text, job_type_id from public.jobs where id = $1`,
    [jobId],
  );
const iso = (v: string | null) => (v === null ? null : new Date(v).toISOString());
const systemTypes = (org: string) =>
  db
    .query<{ system_key: string; name: string; bonus_amount: string; on_site: boolean | null; is_repair: boolean; is_active: boolean }>(
      "select system_key, name, bonus_amount::text, on_site, is_repair, is_active from public.job_types where organization_id = $1 and system_key is not null order by system_key",
      [org],
    )
    .then((r) => r.rows);
// Loại đang bật (thứ ô chọn tay / Hermes xét) ngay trước và ngay sau khi áp migration.
const activeTypes = () =>
  db
    .query<{ id: string; organization_id: string }>(
      "select id, organization_id from public.job_types where coalesce(is_active, true) order by id",
    )
    .then((r) => r.rows);
let activeBefore: Array<{ id: string; organization_id: string }> = [];
let activeAfter: Array<{ id: string; organization_id: string }> = [];

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema app_private; create schema auth;
    grant usage on schema public, auth to authenticated, anon;
    create table auth.users(id uuid primary key);
    insert into auth.users values ('${OWNER}'), ('${STAFF}'), ('${STAFF2}'), ('${OWNER_R}'), ('${OWNER_C}'), ('${OWNER_L}');
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

    create table public.organizations(id uuid primary key, slug text not null, name text not null, status text not null,
      is_demo boolean not null default false, created_by uuid, created_at timestamptz not null default now());
    insert into public.organizations(id, slug, name, status, created_at) values
      ('${ORG}', 'org-qa', 'Công ty QA', 'ACTIVE', '2026-01-01'),
      ('${ORG_NO_OWNER}', 'org-khong-chu', 'Công ty QA không chủ', 'ACTIVE', '2026-01-02'),
      ('${ORG_TWO_REPAIRS}', 'org-hai-loai-sua', 'Công ty QA hai loại sửa', 'ACTIVE', '2026-01-03'),
      ('${ORG_CLOSED}', 'org-dong', 'Công ty QA đã đóng', 'CLOSED', '2026-01-04');
    create table public.organization_memberships(id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      user_id uuid not null, member_type text, status text not null, valid_from timestamptz, valid_to timestamptz,
      activated_at timestamptz);
    create table public.organization_roles(id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      system_key text, name text not null, status text);
    create table public.role_bindings(id uuid primary key default gen_random_uuid(), organization_id uuid not null,
      membership_id uuid not null, role_id uuid not null, valid_from timestamptz, valid_to timestamptz);
    create function public.my_org_ids() returns uuid[] language sql stable security definer as $$
      select coalesce(array_agg(m.organization_id), '{}') from public.organization_memberships m
       where m.user_id = auth.uid() and m.status = 'ACTIVE' $$;
    create function public.is_super_admin() returns boolean language sql stable as $$ select false $$;
    create function public.update_updated_at_column() returns trigger language plpgsql as $$
      begin new.updated_at = now(); return new; end $$;
    create function public.set_user_id_from_auth() returns trigger language plpgsql as $$
      begin if new.user_id is null then new.user_id := auth.uid(); end if; return new; end $$;
    ${OWNER_FN}
    revoke all on function app_private.ie_actor_is_company_owner_v1(uuid, uuid) from public;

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
    grant select, insert, update, delete on public.job_types to authenticated;

    create sequence public.job_code_seq;
    create table public.jobs(id uuid primary key default gen_random_uuid(), user_id uuid not null, code text not null unique,
      title text, description text, building_id uuid, room_id uuid,
      job_type_id uuid references public.job_types(id) on delete set null,
      priority text not null default 'NORMAL', assignee_id uuid, assignee_name text, deadline timestamptz,
      status text not null default 'IN_PROGRESS', visible_to_customer boolean default false, started_at timestamptz,
      completion_time timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      organization_id uuid references public.organizations(id));
    create function public.generate_job_code() returns trigger language plpgsql as $$
      begin new.code := 'JOB-QA-' || nextval('public.job_code_seq'); return new; end $$;
    create trigger jobs_set_user_id_audit before insert on public.jobs
      for each row execute function public.set_user_id_from_auth();
    create trigger trigger_generate_job_code before insert on public.jobs
      for each row when (new.code is null or new.code = '') execute function public.generate_job_code();
    create trigger trigger_jobs_updated_at before update on public.jobs
      for each row execute function public.update_updated_at_column();
    -- Thông báo giao việc như production (z95_*): ghi lại để chứng minh backfill không bắn.
    create table public.test_notifications(job_id uuid, kind text);
    create function public.test_notify() returns trigger language plpgsql security definer as $$
      begin insert into public.test_notifications values (new.id, tg_name); return new; end $$;
    create trigger z95_notify_job_assigned_ins after insert on public.jobs for each row
      when (new.assignee_id is not null and auth.uid() is not null and new.assignee_id <> auth.uid())
      execute function public.test_notify();
    create trigger z95_notify_job_assigned_upd after update of assignee_id on public.jobs for each row
      when (new.assignee_id is distinct from old.assignee_id) execute function public.test_notify();
    alter table public.jobs enable row level security;
    create policy jobs_member on public.jobs for all to authenticated
      using (organization_id = any (public.my_org_ids())) with check (organization_id = any (public.my_org_ids()));
    grant select, insert, update, delete on public.jobs to authenticated;
    grant usage on sequence public.job_code_seq to authenticated;
  `);

  // Thành viên và vai: OWNER là chủ ORG; STAFF, STAFF2 là nhân viên. ORG_NO_OWNER chỉ có nhân viên.
  const member = async (org: string, user: string, owner: boolean) => {
    const m = await one<{ id: string }>(
      "insert into public.organization_memberships(organization_id, user_id, status, activated_at) values ($1, $2, 'ACTIVE', now()) returning id",
      [org, user],
    );
    if (!owner) return;
    let role = await one<{ id: string }>(
      "select id from public.organization_roles where organization_id = $1 and system_key = 'TENANT_OWNER'",
      [org],
    );
    role ??= await one<{ id: string }>(
      "insert into public.organization_roles(organization_id, system_key, name, status) values ($1, 'TENANT_OWNER', 'Chủ sở hữu tổ chức', 'ACTIVE') returning id",
      [org],
    );
    await db.query("insert into public.role_bindings(organization_id, membership_id, role_id) values ($1, $2, $3)", [
      org,
      m.id,
      role.id,
    ]);
  };
  await member(ORG, OWNER, true);
  await member(ORG, STAFF, false);
  await member(ORG, STAFF2, false);
  await member(ORG_NO_OWNER, STAFF2, false);
  await member(ORG_TWO_REPAIRS, OWNER_R, true);
  await member(ORG_CLOSED, OWNER_C, true);

  // Loại việc đang có (trước migration).
  await db.exec(`
    insert into public.job_types(id, user_id, organization_id, name, bonus_amount, is_repair, is_contract) values
      ('${T_REPAIR}', '${OWNER}', '${ORG}', 'sửa', 12345, true, false),
      ('${T_DECOR}', '${STAFF}', '${ORG}', 'decor', 0, false, false),
      ('${T_VE}', '${STAFF}', '${ORG}', 'vệ', 0, false, false),
      ('${T_VESINH}', '${STAFF}', '${ORG}', 'vesinh', 0, false, false),
      ('${T_SALE_BONUS}', '${OWNER}', '${ORG}', ' Báo Sale ', 1, false, false),
      ('${T_CONTRACT}', '${OWNER}', '${ORG}', 'checkin', 1, false, true),
      (gen_random_uuid(), '${OWNER_R}', '${ORG_TWO_REPAIRS}', 'sửa điện', 1, true, false),
      (gen_random_uuid(), '${OWNER_R}', '${ORG_TWO_REPAIRS}', 'sửa nước', 1, true, false);
  `);

  // Việc cũ (trước migration), updated_at cố định để chứng minh backfill không đổi.
  await insertJob({ id: J_SELF, user_id: STAFF, assignee_id: STAFF, organization_id: ORG, title: "tự làm", deadline: D1 });
  await insertJob({ id: J_OWNER, user_id: OWNER, assignee_id: STAFF, organization_id: ORG, title: "chủ giao", deadline: D1 });
  await insertJob({ id: J_OTHER, user_id: STAFF, assignee_id: STAFF2, organization_id: ORG, title: "giao bạn", deadline: D2 });
  await insertJob({ id: J_STAFF_UNASSIGNED, user_id: STAFF, organization_id: ORG, title: "chưa giao" });
  await insertJob({ id: J_OWNER_UNASSIGNED, user_id: OWNER, organization_id: ORG, title: "chủ tạo chưa giao" });
  await insertJob({ id: J_DUP_TYPE, user_id: STAFF, assignee_id: STAFF, organization_id: ORG, title: "dọn", job_type_id: T_VE, status: "COMPLETED", completion_time: D1 });
  // Đặt mốc cũ cho fixture: tắt trigger updated_at để chính câu đặt mốc không bị ghi đè thành now().
  await db.exec("alter table public.jobs disable trigger trigger_jobs_updated_at");
  await db.query("update public.jobs set updated_at = $1", [OLD_STAMP]);
  await db.exec("alter table public.jobs enable trigger trigger_jobs_updated_at");
  await db.exec("delete from public.test_notifications");

  activeBefore = await activeTypes();
  await db.exec(migration);
  activeAfter = await activeTypes();
}, 60_000);

afterAll(async () => {
  await db.close();
});

describe("hàm xét chủ công ty dùng đúng thân production", () => {
  it("md5 thân ie_actor_is_company_owner_v1 = bản đang chạy trên production", async () => {
    const r = await one<{ m: string }>(
      "select md5(replace(prosrc, chr(13), '')) as m from pg_proc where oid = 'app_private.ie_actor_is_company_owner_v1(uuid,uuid)'::regprocedure",
    );
    expect(r.m).toBe(OWNER_FN_PROD_MD5);
  });
});

describe("backfill việc cũ", () => {
  it("phân nguồn theo luật: SELF / OWNER / OTHER; chủ tạo chưa giao = OWNER; không có SYSTEM", async () => {
    expect((await job(J_SELF)).source_kind).toBe("SELF");
    expect((await job(J_OWNER)).source_kind).toBe("OWNER");
    expect((await job(J_OTHER)).source_kind).toBe("OTHER");
    expect((await job(J_STAFF_UNASSIGNED)).source_kind).toBe("OTHER");
    expect((await job(J_OWNER_UNASSIGNED)).source_kind).toBe("OWNER");
    expect(await count("select 1 from public.jobs where source_kind = 'SYSTEM'")).toBe(0);
  });

  it("original_deadline = deadline; updated_at giữ nguyên; không bắn thông báo; trigger updated_at bật lại", async () => {
    for (const j of [J_SELF, J_OWNER, J_OTHER, J_STAFF_UNASSIGNED, J_OWNER_UNASSIGNED, J_DUP_TYPE]) {
      const r = await job(j);
      expect(iso(r.original_deadline)).toBe(iso(r.deadline));
      expect(iso(r.updated_at)).toBe(OLD_STAMP);
      expect(r.postpone_count).toBe(0);
      expect(r.held_reason).toBeNull();
    }
    expect(await count("select 1 from public.test_notifications")).toBe(0);
    const t = await one<{ tgenabled: string }>(
      "select tgenabled from pg_trigger where tgrelid = 'public.jobs'::regclass and tgname = 'trigger_jobs_updated_at'",
    );
    expect(t.tgenabled).toBe("O");
  });

  it("cột source_kind NOT NULL, mặc định OTHER (đường ghi không chạy trigger)", async () => {
    const r = await one<{ is_nullable: string; column_default: string }>(
      "select is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name = 'jobs' and column_name = 'source_kind'",
    );
    expect(r.is_nullable).toBe("NO");
    expect(r.column_default).toContain("OTHER");
  });
});

describe("trigger đặt source_kind trên bốn đường tạo việc", () => {
  it("web: nhân viên tự tạo cho mình = SELF; client gửi source_kind / postpone / held / user_id của chủ đều bị bỏ", async () => {
    const j = await asApi(STAFF, () =>
      insertJob({
        user_id: OWNER, // client gửi user_id của chủ: không được thành OWNER
        assignee_id: STAFF,
        organization_id: ORG,
        title: "web tự tạo",
        deadline: D1,
        source_kind: "SYSTEM",
        original_deadline: D2,
        postpone_count: 7,
        held_reason: "LEAVE",
        held_at: D1,
        system_close_reason: "RENEWED",
        system_closed_at: D1,
      }),
    );
    const r = await job(j);
    expect(r.source_kind).toBe("SELF");
    expect(iso(r.original_deadline)).toBe(D1);
    expect(r.postpone_count).toBe(0);
    expect(r.held_reason).toBeNull();
    expect(r.held_at).toBeNull();
    expect(r.system_close_reason).toBeNull();
  });

  it("web: chủ giao cho nhân viên = OWNER; nhân viên giao bạn = OTHER", async () => {
    const a = await asApi(OWNER, () => insertJob({ user_id: OWNER, assignee_id: STAFF, organization_id: ORG, title: "chủ giao web" }));
    expect((await job(a)).source_kind).toBe("OWNER");
    const b = await asApi(STAFF, () => insertJob({ user_id: STAFF, assignee_id: STAFF2, organization_id: ORG, title: "giao bạn web" }));
    expect((await job(b)).source_kind).toBe("OTHER");
  });

  it("vai API tự đặt biến phiên SYSTEM vẫn không thành SYSTEM", async () => {
    const j = await asApi(STAFF, async () => {
      await db.query("select set_config('app.job_source_kind', 'SYSTEM', false)");
      try {
        return await insertJob({ user_id: STAFF, assignee_id: STAFF, organization_id: ORG, title: "giả máy" });
      } finally {
        await db.query("select set_config('app.job_source_kind', '', false)");
      }
    });
    expect((await job(j)).source_kind).toBe("SELF");
  });

  it("không JWT (cron, hàm DEFINER như bộ sinh việc định kỳ): xét theo user_id của dòng", async () => {
    await jwt(null);
    const a = await insertJob({ user_id: OWNER, assignee_id: STAFF, organization_id: ORG, title: "định kỳ chủ giao" });
    const b = await insertJob({ user_id: STAFF, assignee_id: STAFF, organization_id: ORG, title: "định kỳ tự làm" });
    const c = await insertJob({ user_id: STAFF, assignee_id: STAFF2, organization_id: ORG, title: "định kỳ giao bạn" });
    expect((await job(a)).source_kind).toBe("OWNER");
    expect((await job(b)).source_kind).toBe("SELF");
    expect((await job(c)).source_kind).toBe("OTHER");
  });

  it("hàm DEFINER gọi từ web (như complete_inspection tạo việc sửa): đường máy chủ, xét user_id", async () => {
    await db.exec(`create function public.test_definer_create(p_user uuid, p_assignee uuid) returns uuid
      language sql security definer set search_path = '' as $$
        insert into public.jobs(user_id, assignee_id, organization_id, title)
        values (p_user, p_assignee, '${ORG}', 'tạo trong hàm DEFINER') returning id $$;
      grant execute on function public.test_definer_create(uuid, uuid) to authenticated;`);
    const j = await asApi(STAFF, () =>
      one<{ id: string }>("select public.test_definer_create($1, $1) as id", [STAFF]).then((r) => r.id),
    );
    expect((await job(j)).source_kind).toBe("SELF");
  });

  it("bộ sinh việc (biến phiên SYSTEM qua job_source_spawn_v1) = SYSTEM; biến phiên được trả lại", async () => {
    const typeId = (await one<{ id: string }>("select app_private.job_system_type_id_v1($1, 'kiem_tra_nha') as id", [ORG])).id;
    const r = await one<{ o_source_id: string; o_job_id: string; o_created: boolean }>(
      "select * from app_private.job_source_spawn_v1($1, 'INSPECTION_DUE', 'building:qa-1:2026-12-18', $2, 'Kiểm tra nhà QA', p_assignee_id => $3, p_deadline => $4)",
      [ORG, typeId, STAFF, D1],
    );
    expect(r.o_created).toBe(true);
    const j = await job(r.o_job_id);
    expect(j.source_kind).toBe("SYSTEM");
    expect(iso(j.original_deadline)).toBe(D1);
    expect(j.job_type_id).toBe(typeId);
    const after = await one<{ v: string | null }>("select current_setting('app.job_source_kind', true) as v");
    expect(after.v ?? "").toBe("");
    // Việc ngay sau đó (cùng phiên) không bị dính SYSTEM.
    const k = await insertJob({ user_id: STAFF, assignee_id: STAFF, organization_id: ORG, title: "sau bộ sinh" });
    expect((await job(k)).source_kind).toBe("SELF");
  });

  it("phân loại lỗi thì ghi OTHER, không làm hỏng đường tạo việc", async () => {
    await db.exec(`create or replace function app_private.ie_actor_is_company_owner_v1(p_org uuid, p_actor uuid)
      returns boolean language plpgsql as $$ begin raise exception 'hỏng giả'; end $$;`);
    try {
      const j = await insertJob({ user_id: STAFF, assignee_id: STAFF2, organization_id: ORG, title: "khi hàm chủ hỏng" });
      expect((await job(j)).source_kind).toBe("OTHER");
    } finally {
      await db.exec(OWNER_FN);
    }
  });
});

describe("trigger ghim khi sửa việc", () => {
  it("web dời hạn: original_deadline giữ hạn lúc tạo; không sửa được source_kind, held_*, postpone_count, system_close_*", async () => {
    const j = await asApi(STAFF, () => insertJob({ user_id: STAFF, assignee_id: STAFF, organization_id: ORG, title: "dời", deadline: D1 }));
    await asApi(STAFF, () =>
      db.query(
        `update public.jobs set deadline = $2, original_deadline = $2, source_kind = 'SYSTEM', postpone_count = 9,
           held_reason = 'LEAVE', held_at = now(), system_close_reason = 'RENEWED', system_closed_at = now() where id = $1`,
        [j, D2],
      ),
    );
    const r = await job(j);
    expect(iso(r.deadline)).toBe(D2);
    expect(iso(r.original_deadline)).toBe(D1);
    expect(r.source_kind).toBe("SELF");
    expect(r.postpone_count).toBe(0);
    expect(r.held_reason).toBeNull();
    expect(r.system_close_reason).toBeNull();
  });

  it("việc chưa có hạn: lần đầu đặt hạn thành hạn gốc, lần sau không đổi", async () => {
    const j = await asApi(STAFF, () => insertJob({ user_id: STAFF, assignee_id: STAFF, organization_id: ORG, title: "chưa hạn" }));
    expect((await job(j)).original_deadline).toBeNull();
    await asApi(STAFF, () => db.query("update public.jobs set deadline = $2 where id = $1", [j, D1]));
    expect(iso((await job(j)).original_deadline)).toBe(D1);
    await asApi(STAFF, () => db.query("update public.jobs set deadline = $2 where id = $1", [j, D2]));
    expect(iso((await job(j)).original_deadline)).toBe(D1);
  });

  it("đường máy chủ (DEFINER) ghi được held_* và postpone_count, vẫn không đổi được nguồn / hạn gốc", async () => {
    await db.query(
      "update public.jobs set held_reason = 'LEAVE', held_at = now(), postpone_count = 1, source_kind = 'OTHER', original_deadline = $2 where id = $1",
      [J_SELF, D2],
    );
    const r = await job(J_SELF);
    expect(r.held_reason).toBe("LEAVE");
    expect(r.postpone_count).toBe(1);
    expect(r.source_kind).toBe("SELF");
    expect(iso(r.original_deadline)).toBe(D1);
    await db.query("update public.jobs set held_reason = null, held_at = null, postpone_count = 0 where id = $1", [J_SELF]);
  });

  it("CHECK: lý do giữ / máy đóng phải đi cặp với mốc giờ và đúng giá trị", async () => {
    expect((await errorOf(() => db.query("update public.jobs set held_reason = 'LEAVE' where id = $1", [J_OWNER])))?.message).toMatch(/jobs_held_pair_check/);
    expect((await errorOf(() => db.query("update public.jobs set held_reason = 'NGHI', held_at = now() where id = $1", [J_OWNER])))?.message).toMatch(/jobs_held_reason_check/);
    expect((await errorOf(() => db.query("update public.jobs set system_close_reason = 'X', system_closed_at = now() where id = $1", [J_OWNER])))?.message).toMatch(/jobs_system_close_reason_check/);
  });
});

describe("sổ nguồn việc", () => {
  it("giành khoá hai lần: một dòng sổ, một việc (T1.2 phần helper)", async () => {
    const typeId = (await one<{ id: string }>("select app_private.job_system_type_id_v1($1, 'hoi_gia_han') as id", [ORG])).id;
    const call = () =>
      one<{ o_source_id: string; o_job_id: string; o_created: boolean }>(
        "select * from app_private.job_source_spawn_v1($1, 'RENEWAL_ASK', 'contract:qa-7:2027-02-28', $2, 'Hỏi gia hạn QA', p_assignee_id => $3)",
        [ORG, typeId, STAFF],
      );
    const first = await call();
    const second = await call();
    expect(first.o_created).toBe(true);
    expect(second.o_created).toBe(false);
    expect(second.o_source_id).toBe(first.o_source_id);
    expect(second.o_job_id).toBe(first.o_job_id);
    expect(await count("select 1 from public.job_sources where source_key = 'contract:qa-7:2027-02-28'")).toBe(1);
    expect(await count("select 1 from public.jobs where title = 'Hỏi gia hạn QA'")).toBe(1);
    const s = await one<{ state: string }>("select state from public.job_sources where id = $1", [first.o_source_id]);
    expect(s.state).toBe("OPEN");
  });

  it("claim trả NULL khi khoá đã có (phiên thua); tạo việc lần hai cho cùng dòng sổ trả NULL", async () => {
    const a = await one<{ id: string | null }>(
      "select app_private.job_source_claim_v1($1, 'SALE_INFO', 'room:qa-1:1', p_planned_on => current_date) as id",
      [ORG],
    );
    const b = await one<{ id: string | null }>("select app_private.job_source_claim_v1($1, 'SALE_INFO', 'room:qa-1:1') as id", [ORG]);
    expect(a.id).not.toBeNull();
    expect(b.id).toBeNull();
    // ORG có loại «Báo Sale» kèm thưởng nên khoá bao_sale bị bỏ qua: bộ sinh nhận NULL và phải tự dừng.
    expect((await one<{ id: string | null }>("select app_private.job_system_type_id_v1($1, 'bao_sale') as id", [ORG])).id).toBeNull();
    const typeId = (await one<{ id: string }>("select app_private.job_system_type_id_v1($1, 'hoi_can_don') as id", [ORG])).id;
    const j1 = await one<{ j: string | null }>("select app_private.job_create_system_v1($1, $2, 'Báo sale QA') as j", [a.id, typeId]);
    const j2 = await one<{ j: string | null }>("select app_private.job_create_system_v1($1, $2, 'Báo sale QA') as j", [a.id, typeId]);
    expect(j1.j).not.toBeNull();
    expect(j2.j).toBeNull();
    // Chưa giao ai: người tạo là chủ công ty (không lọt vào «việc tôi tạo» của nhân viên nào).
    const r = await one<{ user_id: string; source_kind: string }>("select user_id, source_kind from public.jobs where id = $1", [j1.j]);
    expect(r.user_id).toBe(OWNER);
    expect(r.source_kind).toBe("SYSTEM");
  });

  it("việc giữ: held_reason + held_at do helper ghi; loại việc của công ty khác bị từ chối", async () => {
    const typeId = (await one<{ id: string }>("select app_private.job_system_type_id_v1($1, 'chot_hd_qua_han') as id", [ORG])).id;
    const r = await one<{ o_job_id: string }>(
      "select * from app_private.job_source_spawn_v1($1, 'OVERDUE_CLOSE', 'contract:qa-9:2026-12-01', $2, 'Chốt QA', p_held_reason => 'UNASSIGNED')",
      [ORG, typeId],
    );
    const j = await job(r.o_job_id);
    expect(j.held_reason).toBe("UNASSIGNED");
    expect(j.held_at).not.toBeNull();
    const foreign = (await one<{ id: string }>("select id from public.job_types where organization_id = $1 limit 1", [ORG_TWO_REPAIRS])).id;
    const err = await errorOf(() =>
      db.query("select * from app_private.job_source_spawn_v1($1, 'OVERDUE_CLOSE', 'contract:qa-10:2026-12-01', $2, 'Sai loại')", [ORG, foreign]),
    );
    expect(err?.message).toMatch(/job_create_system_type_invalid/);
    // Lỗi làm hỏng cả lời gọi: không còn dòng sổ mồ côi.
    expect(await count("select 1 from public.job_sources where source_key = 'contract:qa-10:2026-12-01'")).toBe(0);
  });

  it("khoá sổ sai dạng / loại nguồn lạ bị CHECK chặn", async () => {
    expect((await errorOf(() => db.query("select app_private.job_source_claim_v1($1, 'INSPECTION_DUE', 'có dấu cách')", [ORG])))?.message).toMatch(/job_sources_source_key_check/);
    expect((await errorOf(() => db.query("select app_private.job_source_claim_v1($1, 'LA', 'k:1')", [ORG])))?.message).toMatch(/job_sources_source_type_check/);
  });

  it("client: không gọi được helper, không ghi được sổ; chỉ đọc dòng sổ gắn với việc mình xem được", async () => {
    const err = await asApi(STAFF, () => errorOf(() => db.query("select app_private.job_source_claim_v1($1, 'DECOR', 'room:qa-2:1')", [ORG])));
    expect(err?.message).toMatch(/permission denied/);
    const ins = await asApi(STAFF, () =>
      errorOf(() => db.query("insert into public.job_sources(organization_id, source_type, source_key) values ($1, 'DECOR', 'room:qa-3:1')", [ORG])),
    );
    expect(ins?.message).toMatch(/permission denied/);
    const seen = await asApi(STAFF, () => count("select 1 from public.job_sources"));
    const withJob = await count("select 1 from public.job_sources where job_id is not null and organization_id = $1", [ORG]);
    expect(seen).toBe(withJob);
    // Thành viên công ty khác không thấy gì.
    const other = await asApi(OWNER_R, () => count("select 1 from public.job_sources"));
    expect(other).toBe(0);
  });

  it("xoá việc: dòng sổ còn, job_id về NULL, khoá vẫn chặn sinh lại", async () => {
    const typeId = (await one<{ id: string }>("select app_private.job_system_type_id_v1($1, 'decor') as id", [ORG])).id;
    const r = await one<{ o_source_id: string; o_job_id: string }>(
      "select * from app_private.job_source_spawn_v1($1, 'DECOR', 'room:qa-4:1', $2, 'Decor QA', p_assignee_id => $3)",
      [ORG, typeId, STAFF],
    );
    await asApi(STAFF, () => db.query("delete from public.jobs where id = $1", [r.o_job_id]));
    const s = await one<{ job_id: string | null }>("select job_id from public.job_sources where id = $1", [r.o_source_id]);
    expect(s.job_id).toBeNull();
    const again = await one<{ o_created: boolean }>(
      "select * from app_private.job_source_spawn_v1($1, 'DECOR', 'room:qa-4:1', $2, 'Decor QA', p_assignee_id => $3)",
      [ORG, typeId, STAFF],
    );
    expect(again.o_created).toBe(false);
  });
});

describe("loại việc hệ thống", () => {
  it("công ty có chủ: đủ 8 khoá trừ khoá trùng tên loại có thưởng; nhận «sửa» (giữ thưởng) và «decor» thay vì tạo trùng", async () => {
    const t = await systemTypes(ORG);
    expect(t.map((x) => x.system_key)).toEqual(
      ["chot_hd_qua_han", "decor", "hoi_can_don", "hoi_gia_han", "kiem_tra_nha", "sua_chua", "ve_sinh"],
    );
    const repair = await one<{ id: string; system_key: string; bonus_amount: string; name: string; standard_minutes: number }>(
      "select id, system_key, bonus_amount::text, name, standard_minutes from public.job_types where id = $1",
      [T_REPAIR],
    );
    expect(repair.system_key).toBe("sua_chua");
    expect(Number(repair.bonus_amount)).toBe(12345);
    expect(repair.name).toBe("sửa");
    expect(repair.standard_minutes).toBe(45);
    const decor = await one<{ system_key: string; steps: Array<{ key: string; photos_min: number }>; photo_required: boolean }>(
      "select system_key, steps, photo_required from public.job_types where id = $1",
      [T_DECOR],
    );
    expect(decor.system_key).toBe("decor");
    expect(decor.steps).toHaveLength(5);
    expect(decor.steps.every((s) => s.photos_min === 1)).toBe(true);
    expect(decor.photo_required).toBe(true);
    // Loại máy sinh mới: thưởng 0; loại gọi điện on_site = false.
    for (const x of t.filter((x) => !["sua_chua", "decor"].includes(x.system_key))) expect(Number(x.bonus_amount)).toBe(0);
    expect(t.find((x) => x.system_key === "hoi_gia_han")?.on_site).toBe(false);
    expect(t.find((x) => x.system_key === "kiem_tra_nha")?.on_site).toBe(true);
    // Loại nhận lại giữ is_active (vẫn chọn được như cũ); loại tạo mới đang tắt (không vào ô chọn tay / Hermes).
    expect(Object.fromEntries(t.map((x) => [x.system_key, x.is_active]))).toEqual({
      chot_hd_qua_han: false, decor: true, hoi_can_don: false, hoi_gia_han: false, kiem_tra_nha: false, sua_chua: true, ve_sinh: false,
    });
    // Loại trùng/rác không bị đụng; khoá trùng tên với loại có thưởng bị bỏ qua, báo lại.
    expect(await count("select 1 from public.job_types where id in ($1, $2) and system_key is null and is_active", [T_VE, T_VESINH])).toBe(2);
    const again = await one<{ r: { skipped: Record<string, string> } }>("select app_private.job_types_ensure_system_v1($1) as r", [ORG]);
    expect(again.r.skipped).toEqual({ bao_sale: "trung_ten_loai_dang_co" });
  });

  it("chạy lại không sinh trùng (ensure, job_system_type_id_v1)", async () => {
    const before = await count("select 1 from public.job_types");
    await db.query("select app_private.job_types_ensure_system_v1($1)", [ORG]);
    await db.query("select app_private.job_system_type_id_v1($1, 'kiem_tra_nha')", [ORG]);
    expect(await count("select 1 from public.job_types")).toBe(before);
  });

  it("công ty không có chủ: bỏ qua, không mượn người khác; công ty đã đóng: không gieo", async () => {
    expect(await systemTypes(ORG_NO_OWNER)).toEqual([]);
    const r = await one<{ r: { skipped: Record<string, string> } }>("select app_private.job_types_ensure_system_v1($1) as r", [ORG_NO_OWNER]);
    expect(Object.values(r.r.skipped).every((v) => v === "chua_co_chu_cong_ty")).toBe(true);
    expect((await one<{ id: string | null }>("select app_private.job_system_type_id_v1($1, 've_sinh') as id", [ORG_NO_OWNER])).id).toBeNull();
    expect(await systemTypes(ORG_CLOSED)).toEqual([]);
  });

  it("nhiều loại sửa chữa: sua_chua bỏ qua chờ chủ chọn; bảy loại máy sinh vẫn có", async () => {
    const t = await systemTypes(ORG_TWO_REPAIRS);
    expect(t.map((x) => x.system_key)).toEqual(
      ["bao_sale", "chot_hd_qua_han", "decor", "hoi_can_don", "hoi_gia_han", "kiem_tra_nha", "ve_sinh"],
    );
    const r = await one<{ r: { skipped: Record<string, string> } }>("select app_private.job_types_ensure_system_v1($1) as r", [ORG_TWO_REPAIRS]);
    expect(r.r.skipped).toEqual({ sua_chua: "nhieu_loai_sua_chua" });
  });

  it("công ty lập sau migration: bộ sinh hỏi id thì tạo đủ bộ (8 loại, «Sửa chữa» thưởng 0)", async () => {
    await db.query("insert into public.organizations(id, slug, name, status) values ($1, 'org-sau', 'Công ty QA lập sau', 'ACTIVE')", [ORG_LATER]);
    const m = await one<{ id: string }>(
      "insert into public.organization_memberships(organization_id, user_id, status, activated_at) values ($1, $2, 'ACTIVE', now()) returning id",
      [ORG_LATER, OWNER_L],
    );
    const role = await one<{ id: string }>(
      "insert into public.organization_roles(organization_id, system_key, name, status) values ($1, 'TENANT_OWNER', 'Chủ sở hữu tổ chức', 'ACTIVE') returning id",
      [ORG_LATER],
    );
    await db.query("insert into public.role_bindings(organization_id, membership_id, role_id) values ($1, $2, $3)", [ORG_LATER, m.id, role.id]);
    const x = await one<{ id: string | null }>("select app_private.job_system_type_id_v1($1, 've_sinh') as id", [ORG_LATER]);
    expect(x.id).not.toBeNull();
    const t = await systemTypes(ORG_LATER);
    expect(t.map((y) => y.system_key)).toEqual([...SYSTEM_KEYS].sort());
    const repair = t.find((y) => y.system_key === "sua_chua");
    expect(repair?.is_repair).toBe(true);
    expect(Number(repair?.bonus_amount)).toBe(0);
    // Công ty chưa có loại nào: cả 8 loại tạo mới đều tắt ⇒ ô chọn tay của công ty này vẫn trống như trước.
    expect(t.every((y) => y.is_active === false)).toBe(true);
    const owner = await one<{ n: number }>("select count(*)::int as n from public.job_types where organization_id = $1 and user_id <> $2", [ORG_LATER, OWNER_L]);
    expect(owner.n).toBe(0);
  });

  it("web: không đặt/sửa được system_key, không đổi bước của loại hệ thống, không xoá loại hệ thống; đổi tên vẫn được", async () => {
    const created = await asApi(OWNER, () =>
      one<{ id: string; system_key: string | null }>(
        "insert into public.job_types(organization_id, name, system_key) values ($1, 'loại web', 'kiem_tra_nha') returning id, system_key",
        [ORG],
      ),
    );
    expect(created.system_key).toBeNull();
    const sys = (await one<{ id: string }>("select id from public.job_types where organization_id = $1 and system_key = 'kiem_tra_nha'", [ORG])).id;
    await asApi(OWNER, () =>
      db.query(
        "update public.job_types set system_key = null, on_site = false, photo_required = false, steps = '[{\"key\":\"a\",\"label\":\"b\",\"photos_min\":0}]', name = 'Kiểm tra nhà (đổi tên)', standard_minutes = 25 where id = $1",
        [sys],
      ),
    );
    const r = await one<{ system_key: string; on_site: boolean; photo_required: boolean; steps: unknown; name: string; standard_minutes: number }>(
      "select system_key, on_site, photo_required, steps, name, standard_minutes from public.job_types where id = $1",
      [sys],
    );
    expect(r).toMatchObject({ system_key: "kiem_tra_nha", on_site: true, photo_required: true, steps: null, name: "Kiểm tra nhà (đổi tên)", standard_minutes: 25 });
    const del = await asApi(OWNER, () => errorOf(() => db.query("delete from public.job_types where id = $1", [sys])));
    expect(del?.code).toBe("42501");
    const delPlain = await asApi(OWNER, () => errorOf(() => db.query("delete from public.job_types where id = $1", [created.id])));
    expect(delPlain).toBeNull();
    // Loại thường vẫn sửa bước được qua web.
    await asApi(OWNER, () => db.query("update public.job_types set on_site = false where id = $1", [T_VE]));
    expect((await one<{ on_site: boolean }>("select on_site from public.job_types where id = $1", [T_VE])).on_site).toBe(false);
  });

  it("CHECK steps: thiếu khoá, ảnh âm, không phải mảng, mảng rỗng đều bị chặn", async () => {
    for (const bad of [
      '[{"label":"x","photos_min":1}]',
      '[{"key":"a","label":"x","photos_min":-1}]',
      '[{"key":"a","label":"x","photos_min":"1"}]',
      '[{"key":1,"label":"x","photos_min":1}]',
      '["a"]',
      '{"key":"a"}',
      "[]",
    ]) {
      const e = await errorOf(() => db.query("update public.job_types set steps = $2::jsonb where id = $1", [T_VESINH, bad]));
      expect(e?.message, bad).toMatch(/job_types_steps_check/);
    }
    expect(await errorOf(() => db.query("update public.job_types set system_key = 'Sai Dang' where id = $1", [T_VESINH]))).not.toBeNull();
  });
});

describe("công tắc đợt chưa bật: ô chọn loại y như trước khi áp", () => {
  it("tập loại đang bật (thứ ô chọn tay và Hermes xét) sau migration = trước migration, mọi công ty", () => {
    expect(activeBefore.length).toBeGreaterThan(0);
    expect(activeAfter).toEqual(activeBefore);
  });

  it("web: danh sách useJobTypes đọc được qua selectableJobTypes = đúng danh sách trước khi áp; «sửa», «decor» vẫn chọn được", async () => {
    const rows = await asApi(STAFF, () =>
      db.query<{ id: string; name: string; system_key: string | null; is_active: boolean | null }>(
        "select * from public.job_types order by created_at desc",
      ).then((r) => r.rows),
    );
    // Không lọc thì loại máy tạo mới lọt vào (để chắc phép lọc là thứ làm việc).
    expect(rows.some((r) => r.name === "Kiểm tra nhà" || r.system_key === "kiem_tra_nha")).toBe(true);
    const picker = selectableJobTypes(rows);
    const before = activeBefore.filter((x) => x.organization_id === ORG).map((x) => x.id).sort();
    expect(picker.map((r) => r.id).sort()).toEqual(before);
    expect(picker.map((r) => r.id)).toEqual(expect.arrayContaining([T_REPAIR, T_DECOR]));
    for (const key of ["kiem_tra_nha", "hoi_gia_han", "chot_hd_qua_han", "ve_sinh", "hoi_can_don"]) {
      expect(picker.some((r) => r.system_key === key), key).toBe(false);
    }
  });

  it("việc máy sinh mang loại đang tắt: tên loại vẫn đọc được qua khoá ngoại; ô sửa việc giữ đúng loại đó", async () => {
    const typeId = (await one<{ id: string }>("select app_private.job_system_type_id_v1($1, 've_sinh') as id", [ORG])).id;
    const r = await one<{ o_job_id: string }>(
      "select * from app_private.job_source_spawn_v1($1, 'CLEAN_ROOM', 'room:qa-ve-sinh:2026-12-18', $2, 'Vệ sinh QA', p_assignee_id => $3, p_deadline => $4)",
      [ORG, typeId, STAFF, D1],
    );
    expect(r.o_job_id).not.toBeNull();
    // Như job_types(id, name) nhúng trong JOB_LIST_SELECT: nhân viên đọc tên loại của việc.
    const shown = await asApi(STAFF, () =>
      one<{ name: string; is_active: boolean }>(
        "select t.name, t.is_active from public.jobs j join public.job_types t on t.id = j.job_type_id where j.id = $1",
        [r.o_job_id],
      ),
    );
    expect(shown).toEqual({ name: "Vệ sinh", is_active: false });
    const rows = await asApi(STAFF, () =>
      db.query<{ id: string; system_key: string | null; is_active: boolean | null }>("select * from public.job_types").then((x) => x.rows),
    );
    expect(selectableJobTypes(rows).some((x) => x.id === typeId)).toBe(false);
    expect(selectableJobTypes(rows, typeId).some((x) => x.id === typeId)).toBe(true);
  });
});

describe("ẩn loại việc trùng/rác (helper có sẵn, migration KHÔNG gọi)", () => {
  it("migration không ẩn loại nào đang có: loại đang tắt chỉ là loại máy tạo mới", async () => {
    expect(await count("select 1 from public.job_types where is_active = false and system_key is null")).toBe(0);
    expect(await count("select 1 from public.job_types where id in ($1, $2, $3, $4) and is_active", [T_VE, T_VESINH, T_REPAIR, T_DECOR])).toBe(4);
  });

  it("T1.6: ẩn theo id — việc cũ giữ job_type_id, thưởng của loại không đổi; loại hệ thống / id công ty khác bị từ chối", async () => {
    const before = await one<{ bonus: string }>("select bonus_amount::text as bonus from public.job_types where id = $1", [T_VE]);
    const n = await one<{ n: number }>("select app_private.job_types_hide_v1($1, array[$2, $3]::uuid[]) as n", [ORG, T_VE, T_VESINH]);
    expect(n.n).toBe(2);
    expect((await job(J_DUP_TYPE)).job_type_id).toBe(T_VE);
    const after = await one<{ bonus: string; is_active: boolean }>("select bonus_amount::text as bonus, is_active from public.job_types where id = $1", [T_VE]);
    expect(after).toEqual({ bonus: before.bonus, is_active: false });
    expect((await errorOf(() => db.query("select app_private.job_types_hide_v1($1, array[$2]::uuid[])", [ORG, T_REPAIR])))?.message).toMatch(/job_types_hide_system_type/);
    const foreign = (await one<{ id: string }>("select id from public.job_types where organization_id = $1 limit 1", [ORG_TWO_REPAIRS])).id;
    expect((await errorOf(() => db.query("select app_private.job_types_hide_v1($1, array[$2]::uuid[])", [ORG, foreign])))?.message).toMatch(/job_types_hide_not_in_org/);
    await db.query("update public.job_types set is_active = true where id in ($1, $2)", [T_VE, T_VESINH]);
  });
});

describe("migration", () => {
  it("helper không mở cho client", async () => {
    for (const sig of [
      "app_private.job_source_claim_v1(uuid,text,text,uuid,date,jsonb)",
      "app_private.job_create_system_v1(uuid,uuid,text,uuid,uuid,uuid,timestamptz,text,text,text,uuid)",
      "app_private.job_source_spawn_v1(uuid,text,text,uuid,text,uuid,uuid,uuid,uuid,timestamptz,text,text,text,jsonb)",
      "app_private.job_types_ensure_system_v1(uuid)",
      "app_private.job_system_type_id_v1(uuid,text)",
      "app_private.job_system_actor_v1(uuid)",
      "app_private.job_types_hide_v1(uuid,uuid[])",
    ]) {
      for (const role of ["authenticated", "anon", "service_role"]) {
        const r = await one<{ ok: boolean }>("select has_function_privilege($1, $2, 'EXECUTE') as ok", [role, sig]);
        expect(r.ok, `${role} ${sig}`).toBe(false);
      }
    }
  });

  it("chạy lượt hai: không thêm loại, không đổi việc cũ, không thông báo", async () => {
    const types = await count("select 1 from public.job_types");
    const sources = await count("select 1 from public.job_sources");
    const snapshot = await db.query("select id, source_kind, original_deadline, updated_at from public.jobs order by id");
    const active = await activeTypes();
    await db.exec(migration);
    expect(await count("select 1 from public.job_types")).toBe(types);
    expect(await activeTypes()).toEqual(active);
    expect(await count("select 1 from public.job_sources")).toBe(sources);
    expect((await db.query("select id, source_kind, original_deadline, updated_at from public.jobs order by id")).rows).toEqual(snapshot.rows);
    expect(await count("select 1 from public.test_notifications where kind = 'z95_notify_job_assigned_upd'")).toBe(0);
  });
});
