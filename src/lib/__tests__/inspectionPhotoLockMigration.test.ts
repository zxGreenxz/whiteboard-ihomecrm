// @vitest-environment node
// Khoá xoá ảnh kiểm tra nhà + giờ chụp thật (supabase/migrations/20261218092123_khoa_anh_kiem_tra_va_gio_chup.sql).
// Chạy sau migration #623 (20261217163902) đúng thứ tự production sẽ áp: thân `submit_inspection_photo` lấy từ chính
// file #623 nên khối $requires$ của file mới chạy NGUYÊN BẢN (ghim md5 thân #623). Phần $requires$ của #623 ghim md5
// thân production cũ nên được bỏ, như inspectionFloorRules.test.ts.
// `storage.objects` là bảng giả: cột theo supabase/baseline/platform-shim.sql, policy permissive dựng lại đúng biểu
// thức đang chạy trên production (đọc 18/12/2026, chỉ đọc) cho bucket job-attachments. Storage API thật kiểm trên TEST
// bằng scripts/tests/test-inspection-photo-lock-live.sql (T1.10).
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const db = new PGlite();
const read = (path: string) => readFileSync(path, "utf8").replace(/\r/g, "");
const MIGRATION = "supabase/migrations/20261218092123_khoa_anh_kiem_tra_va_gio_chup.sql";
const migration = read(MIGRATION);
const pr623 = read("supabase/migrations/20261217163902_kiem_tra_nha_theo_tang.sql")
  .replace(/DO \$requires\$[\s\S]*?END \$requires\$;/, "");

const ORG = "aaaa0000-0000-4000-8000-0000000000d1";
const ME = "11111111-3300-4000-8000-000000000001";
const PEER = "11111111-3300-4000-8000-000000000002"; // cùng công ty
const BLD = "22222222-3300-4000-8000-000000000001";
const LAT = 10.8;
const LNG = 106.7;
const SUBMIT_SIG = "public.submit_inspection_photo(uuid,text,text,text,numeric,numeric,timestamp with time zone)";

interface PhotoRow {
  exif_time: string; created_at: string; time_check: string | null; time_suspect: boolean | null;
  time_skew_seconds: number | null; same_as_created: boolean;
}
interface PgError { message: string; code?: string }

let legacyPhoto = "";
let beforeLock: { peerDeleted: number; superUpdated: number };

const asUser = (uid: string) => db.query("select set_config('test.uid',$1,false)", [uid]);
const md5Submit = async () => (await db.query<{ m: string }>(
  `select md5(replace(prosrc, chr(13), '')) m from pg_proc where oid = to_regprocedure($1)`, [SUBMIT_SIG])).rows[0]!.m;

/** Một CREATE FUNCTION trong file migration: từ đầu câu tới thẻ dollar đóng thân. */
function functionOf(text: string, name: string) {
  const re = new RegExp(`^CREATE OR REPLACE FUNCTION ${name.replace(/\./g, "\\.")}\\s*\\(`, "im");
  const start = re.exec(text)?.index ?? -1;
  const tag = start < 0 ? undefined : /\$[A-Za-z_]*\$/.exec(text.slice(start))?.[0];
  const open = tag ? text.indexOf(tag, start) : -1;
  const end = tag && open >= 0 ? text.indexOf(tag, open + tag.length) : -1;
  if (!tag || end < 0) throw Error(name);
  return text.slice(start, end + tag.length) + ";";
}

async function runExpectingError(sql: string): Promise<PgError> {
  try {
    await db.exec(sql);
  } catch (error) {
    await db.exec("ROLLBACK");
    return error as PgError;
  }
  throw new Error("phải bị từ chối");
}

let seq = 0;
async function session(minutesAgo: number): Promise<string> {
  seq += 1;
  const id = `33333333-3300-4000-8000-${String(seq).padStart(12, "0")}`;
  await db.query(`insert into inspection_sessions(id,user_id,building_id,type,status,session_date,started_at,checklist)
    values ($1,$2,$3,'FULL','open',public.vn_local_date(now()),now() - make_interval(mins => $4::int),
    '[{"key":"hanh_lang_t1","label":"Hành lang tầng 1","required":true,"done":false},
      {"key":"san_thuong","label":"Sân thượng / mái","required":true,"done":false}]')`, [id, ME, BLD, minutesAgo]);
  return id;
}
/** Nộp ảnh; `exifSql` là biểu thức SQL tính trong CÙNG câu lệnh nên now() trùng now() của hàm. */
async function submit(sess: string, exifSql: string, slot = "hanh_lang_t1") {
  seq += 1;
  const path = `${ME}/inspections/${sess}/${seq}-${slot}.jpg`;
  const r = (await db.query<{ r: { accepted: boolean; reason?: string } }>(
    `select public.submit_inspection_photo($1,$2,$3,$4,$5,$6,${exifSql}) r`,
    [sess, slot, path, `hash-${seq}`, LAT, LNG])).rows[0]!.r;
  const row = (await db.query<PhotoRow>(
    `select exif_time, created_at, time_check, time_suspect, time_skew_seconds, exif_time = created_at same_as_created
       from inspection_photos where storage_path = $1`, [path])).rows[0];
  return { r, row: row! };
}

async function object(name: string, bucket = "job-attachments") {
  await db.query("insert into storage.objects(bucket_id,name,owner_id) values ($1,$2,$3) on conflict do nothing",
    [bucket, name, ME]);
}
const exists = async (name: string, bucket = "job-attachments") => (await db.query(
  "select 1 from storage.objects where bucket_id=$1 and name=$2", [bucket, name])).rows.length === 1;
async function asRole<T>(role: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${role}`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
  }
}
const del = (name: string, bucket = "job-attachments") => db.query(
  "delete from storage.objects where bucket_id=$1 and name=$2 returning name", [bucket, name]).then((r) => r.rows.length);
const rename = (from: string, to: string) => db.query(
  "update storage.objects set name=$2 where bucket_id='job-attachments' and name=$1 returning name", [from, to])
  .then((r) => r.rows.length);

const inspPath = (sess: string, uid = PEER) => `${uid}/inspections/${sess}/1-hanh_lang_t1.jpg`;

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema app_private; create schema auth; create schema storage;
    grant usage on schema public, storage, auth to anon, authenticated, service_role;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
    create function public.is_super_admin() returns boolean language sql stable
      as $$select coalesce(nullif(current_setting('test.super',true),''),'false')::boolean$$;
    create function public.vn_local_date(timestamptz) returns date language sql as $$select ($1 at time zone 'Asia/Ho_Chi_Minh')::date$$;
    create function public.can_access_building(uuid) returns bool language sql as $$select true$$;
    create function public.is_admin() returns bool language sql as $$select false$$;
    create function public.get_salary_v5_config(p_org uuid default null) returns jsonb language sql stable
      as $$select '{"coverage_v5":{}}'::jsonb$$;
    create function app_private.v5_salary_org_of_user_v1(uuid) returns uuid language sql as $$select '${ORG}'::uuid$$;
    create function app_private.v5_salary_config_for_org_v1(uuid) returns jsonb language sql as $$select '{"coverage_v5":{}}'::jsonb$$;
    create function public.get_acceptance_geofence_config() returns json language sql stable as $$select '{"enabled":true,"radius_m":70}'::json$$;
    create function public.v5_distance_m(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
      returns integer language sql immutable as $$
      SELECT ROUND(6371000 * 2 * asin(sqrt(power(sin(radians(lat2 - lat1) / 2), 2) +
        cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2))))::int $$;
    create function public.v5_tick_attendance(uuid,date,text,uuid,text) returns jsonb language sql as $$select '{}'::jsonb$$;
    create table salary_bonus_rules(id uuid default gen_random_uuid(),organization_id uuid,rules jsonb,updated_at timestamptz);
    create table buildings(id uuid primary key,organization_id uuid,name text,latitude double precision,longitude double precision,
      deleted_at timestamptz);
    insert into buildings values ('${BLD}','${ORG}','T1',${LAT},${LNG},null);
    create table rooms(id uuid default gen_random_uuid(),building_id uuid,floor int,status text,deleted_at timestamptz);
    create table floors(id uuid default gen_random_uuid(),building_id uuid,floor_number int,name text,status text,
      created_at timestamptz default now());
    create table income_expenses(id uuid,deleted_at timestamptz,building_id uuid,collect_geofence_status text,user_id uuid);
    create table jobs(id uuid default gen_random_uuid(),user_id uuid,title text,description text,building_id uuid,status text,
      priority text,assignee_id uuid);
    create table salary_attendance_day(user_id uuid,work_date date,status text,evidence jsonb);
    create table salary_award_errors(staff_id uuid,fn_name text,source_id uuid,error_text text,payload jsonb);
    create table inspection_sessions(id uuid primary key default gen_random_uuid(),user_id uuid not null,building_id uuid not null,
      type text not null,status text not null default 'open',session_date date not null,started_at timestamptz not null default now(),
      ended_at timestamptz,dwell_seconds int not null default 0,checklist jsonb not null default '[]',random_item_key text,
      condition_note text,photos_count int not null default 0,paired_income_expense_id uuid,spawned_job_id uuid,
      fail_reasons text[],updated_at timestamptz not null default now(),organization_id uuid);
    -- Quyền bảng như production 18/12: anon/authenticated còn đủ quyền ghi; RLS chỉ có policy đọc.
    create table inspection_photos(id uuid primary key default gen_random_uuid(),session_id uuid,slot text,storage_path text,
      sha256_hash text,exif_time timestamptz,lat numeric,lng numeric,distance_m int,geofence_status text,
      created_at timestamptz not null default now(),organization_id uuid,unique(session_id,sha256_hash));
    alter table inspection_photos enable row level security;
    create policy insp_photo_select on inspection_photos for select using (true);
    grant select, insert, update, delete, truncate on inspection_photos to anon, authenticated;
    grant select on inspection_photos to service_role;

    -- storage.objects: cột theo platform-shim; policy permissive của job-attachments chép biểu thức production.
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,owner uuid,
      owner_id text,metadata jsonb,unique(bucket_id,name));
    alter table storage.objects enable row level security;
    grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
    create policy storage_objects_super_admin_all on storage.objects for all to authenticated
      using (public.is_super_admin()) with check (public.is_super_admin());
    create policy "Users can delete own job attachments" on storage.objects for delete
      using (bucket_id = 'job-attachments' and auth.uid() is not null);
    create policy job_attachments_select_authenticated on storage.objects for select to authenticated
      using (bucket_id = 'job-attachments');
    -- Bucket đối chứng: luật khoá chỉ áp job-attachments.
    create policy other_bucket_all on storage.objects for all to authenticated
      using (bucket_id = 'customer-images') with check (bucket_id = 'customer-images');
    -- Lớp RESTRICTIVE cùng công ty (can_read_storage_object_v1): người cùng công ty đều qua.
    create policy storage_pii_org_isolation_delete on storage.objects as restrictive for delete to authenticated using (true);
    create policy storage_pii_org_isolation_update on storage.objects as restrictive for update to authenticated
      using (true) with check (true);
  `);

  // Áp trước #623 thì dừng: thiếu cột reqs của #623.
  const early = await runExpectingError(migration);
  expect(early.message).toContain("khoa_anh_gio_chup_requires_623");

  await db.exec(pr623);
  expect(await md5Submit()).toBe("fa34ae3d046861dd96b719c578cbfbd5");

  // Ảnh nộp qua thân #623 trước khi áp file này: giờ chụp chưa được so.
  const legacy = await session(5);
  await asUser(ME);
  legacyPhoto = `${ME}/inspections/${legacy}/0-hanh_lang_t1.jpg`;
  await db.query(`select public.submit_inspection_photo($1,'hanh_lang_t1',$2,'legacy-hash',$3,$4,now() - interval '2 hours')`,
    [legacy, legacyPhoto, LAT, LNG]);

  // Lỗ đang có trên production: người cùng công ty xoá được ảnh kiểm tra của người khác; super admin đổi tên được.
  await object(inspPath("s0"));
  await object(`${PEER}/inspections/s0/2-tu_dien.jpg`);
  await asUser(ME);
  const peerDeleted = await asRole("authenticated", () => del(inspPath("s0")));
  await db.query("select set_config('test.super','true',false)");
  const superUpdated = await asRole("authenticated", () => rename(`${PEER}/inspections/s0/2-tu_dien.jpg`, `${PEER}/moved.jpg`));
  await db.query("select set_config('test.super','false',false)");
  beforeLock = { peerDeleted, superUpdated };

  await db.exec(migration);
  await db.exec(migration);
}, 60_000);
afterAll(async () => {
  await db.close();
});

describe("trước khi khoá (đối chứng)", () => {
  it("người cùng công ty xoá được ảnh kiểm tra của nhau, super admin ghi đè được", () => {
    expect(beforeLock).toEqual({ peerDeleted: 1, superUpdated: 1 });
  });
});

describe("ghim thân hàm", () => {
  it("chạy lại nhận thân của chính file; thân lạ thì dừng", async () => {
    const own = await md5Submit();
    expect(own).not.toBe("fa34ae3d046861dd96b719c578cbfbd5");
    expect(migration).toContain(`'${own}'`);
    // Có migration khác vừa thay hàm (thân khác cả hai md5) ⇒ không chép đè.
    const body = functionOf(migration, "public.submit_inspection_photo");
    await db.exec(body.replace("-- Mục lạ:", "-- (thân của một migration khác)\n  -- Mục lạ:"));
    const drift = await runExpectingError(migration);
    expect(drift.message).toContain("khoa_anh_gio_chup_drifted");
    await db.exec(body);
    expect(await md5Submit()).toBe(own);
  });
});

describe("giờ chụp thật", () => {
  it("giờ đúng: ok, không nghi, số giây lệch là giờ nhận trừ giờ chụp", async () => {
    const s = await session(10);
    await asUser(ME);
    const { r, row } = await submit(s, "now() - interval '30 seconds'");
    expect(r).toMatchObject({ accepted: true, geofence_status: "ok" });
    expect(row).toMatchObject({ time_check: "ok", time_suspect: false, time_skew_seconds: 30 });
    // Ngay biên 5 phút vẫn ok; quá 1 giây là lệch.
    expect((await submit(s, "now() - interval '300 seconds'", "san_thuong")).row).toMatchObject({ time_check: "ok", time_skew_seconds: 300 });
    expect((await submit(s, "now() - interval '301 seconds'", "san_thuong")).row).toMatchObject({ time_check: "skew", time_suspect: true });
  });

  it("lệch 6 phút: ghi cờ nhưng vẫn nhận ảnh, đánh dấu xong mục, đếm ảnh", async () => {
    const s = await session(30);
    await asUser(ME);
    const { r, row } = await submit(s, "now() - interval '6 minutes'");
    expect(r).toMatchObject({ accepted: true });
    expect(row).toMatchObject({ time_check: "skew", time_suspect: true, time_skew_seconds: 360 });
    expect(new Date(row.exif_time).getTime()).toBe(new Date(row.created_at).getTime() - 360_000);
    const sess = (await db.query<{ photos_count: number; done: boolean }>(
      `select photos_count, (checklist->0->>'done')::boolean done from inspection_sessions where id=$1`, [s])).rows[0]!;
    expect(sess).toEqual({ photos_count: 1, done: true });
    // Giờ máy chạy trước 6 phút: lệch phía âm.
    expect((await submit(s, "now() + interval '6 minutes'", "san_thuong")).row)
      .toMatchObject({ time_check: "skew", time_suspect: true, time_skew_seconds: -360 });
  });

  it("sớm hơn giờ mở phiên quá 60 giây: before_start dù lệch giờ nhận dưới 5 phút", async () => {
    const s = await session(2);
    await asUser(ME);
    expect((await submit(s, "now() - interval '4 minutes'")).row)
      .toMatchObject({ time_check: "before_start", time_suspect: true, time_skew_seconds: 240 });
    // Trong 60 giây bù lệch đồng hồ: không nghi.
    const s2 = await session(1);
    expect((await submit(s2, "now() - interval '100 seconds'")).row)
      .toMatchObject({ time_check: "ok", time_suspect: false, time_skew_seconds: 100 });
  });

  it("không gửi giờ (hoặc giờ vô hạn): missing, lưu giờ nhận như trước, không chặn", async () => {
    const s = await session(10);
    await asUser(ME);
    const missing = await submit(s, "null");
    expect(missing.r).toMatchObject({ accepted: true });
    expect(missing.row).toMatchObject({ time_check: "missing", time_suspect: true, time_skew_seconds: null, same_as_created: true });
    expect((await submit(s, "'infinity'::timestamptz", "san_thuong")).row)
      .toMatchObject({ time_check: "missing", time_skew_seconds: null, same_as_created: true });
  });

  it("giờ quá xa không làm tràn số, vẫn nhận ảnh", async () => {
    const s = await session(10);
    await asUser(ME);
    const future = await submit(s, "'2999-01-01T00:00:00Z'::timestamptz");
    expect(future.r).toMatchObject({ accepted: true });
    expect(future.row).toMatchObject({ time_check: "skew", time_skew_seconds: -2147483647 });
    expect((await submit(s, "'1990-01-01T00:00:00Z'::timestamptz", "san_thuong")).row.time_skew_seconds).toBeGreaterThan(10 ** 9);
  });

  it("ảnh nộp trước khi áp file giữ NULL (chưa xét); cờ và lý do phải khớp nhau", async () => {
    const legacy = (await db.query<PhotoRow>(
      "select time_check, time_suspect, time_skew_seconds from inspection_photos where storage_path=$1", [legacyPhoto])).rows[0]!;
    expect(legacy).toEqual({ time_check: null, time_suspect: null, time_skew_seconds: null });
    const bad = await runExpectingError(`BEGIN; insert into inspection_photos(session_id,slot,storage_path,sha256_hash,time_check,time_suspect)
      values (gen_random_uuid(),'x','x','x','ok',true); COMMIT;`);
    expect(bad.message).toContain("inspection_photos_time_check_check");
    const unknown = await runExpectingError(`BEGIN; insert into inspection_photos(session_id,slot,storage_path,sha256_hash,time_check,time_suspect)
      values (gen_random_uuid(),'x','x','x','late',true); COMMIT;`);
    expect(unknown.message).toContain("inspection_photos_time_check_check");
  });
});

describe("bảng inspection_photos: client chỉ đọc", () => {
  it("anon/authenticated chỉ còn SELECT; xoá trực tiếp bị từ chối", async () => {
    const grants = (await db.query<{ g: string; p: string }>(
      `select grantee g, privilege_type p from information_schema.role_table_grants
        where table_name='inspection_photos' and grantee in ('anon','authenticated') order by 1,2`)).rows;
    expect(grants).toEqual([{ g: "anon", p: "SELECT" }, { g: "authenticated", p: "SELECT" }]);
    await asUser(ME);
    for (const sql of ["delete from inspection_photos", "truncate inspection_photos",
      "update inspection_photos set exif_time = now()",
      "insert into inspection_photos(session_id,slot,storage_path,sha256_hash) values (gen_random_uuid(),'x','x','x')"]) {
      const err = await asRole("authenticated", () => db.query(sql).then(() => null, (e: PgError) => e));
      expect(err?.message, sql).toMatch(/permission denied/);
    }
    expect(Number((await db.query<{ n: string }>("select count(*) n from inspection_photos")).rows[0]!.n)).toBeGreaterThan(0);
  });
});

describe("kho job-attachments: ảnh bằng chứng không xoá, không ghi đè", () => {
  it("hai policy RESTRICTIVE cho mọi vai", async () => {
    const pols = (await db.query<{ policyname: string; permissive: string; roles: string; cmd: string }>(
      `select policyname, permissive, roles::text roles, cmd from pg_policies
        where schemaname='storage' and tablename='objects' and policyname like 'job_attachments_evidence_%' order by 1`)).rows;
    expect(pols).toEqual([
      { policyname: "job_attachments_evidence_no_delete", permissive: "RESTRICTIVE", roles: "{public}", cmd: "DELETE" },
      { policyname: "job_attachments_evidence_no_update", permissive: "RESTRICTIVE", roles: "{public}", cmd: "UPDATE" },
    ]);
  });

  it("thành viên (kể cả chủ ảnh) không xoá được ảnh /inspections/ và /jobs/; ảnh đính kèm việc vẫn gỡ được", async () => {
    const own = `${ME}/inspections/s1/1-hanh_lang_t1.jpg`;
    const peer = inspPath("s1");
    const nested = `${ME}/x/${ME}/inspections/s1/1-san_thuong.jpg`; // máy chủ #623 nhận cả dạng lồng này
    const job = `${ME}/jobs/j1/1-buoc_1.jpg`;
    const attachment = `${ME}/1734500000000-ab12-hoa-don.png`;
    for (const name of [own, peer, nested, job, attachment]) await object(name);
    await object(`${ME}/inspections/s1/x.jpg`, "customer-images");
    await asUser(ME);
    const deleted = await asRole("authenticated", async () => ({
      own: await del(own), peer: await del(peer), nested: await del(nested), job: await del(job),
      attachment: await del(attachment), otherBucket: await del(`${ME}/inspections/s1/x.jpg`, "customer-images"),
    }));
    expect(deleted).toEqual({ own: 0, peer: 0, nested: 0, job: 0, attachment: 1, otherBucket: 1 });
    for (const name of [own, peer, nested, job]) expect(await exists(name), name).toBe(true);
  });

  it("super admin không ghi đè, không đổi tên ra / vào thư mục bằng chứng; tệp thường vẫn đổi được", async () => {
    const insp = `${ME}/inspections/s2/1-hanh_lang_t1.jpg`;
    const plain = `${ME}/1734500000001-cd34-anh.png`;
    const plain2 = `${ME}/1734500000002-ef56-anh.png`;
    for (const name of [insp, plain, plain2]) await object(name);
    await asUser(ME);
    await db.query("select set_config('test.super','true',false)");
    try {
      const r = await asRole("authenticated", async () => ({
        out: await rename(insp, `${ME}/thoat.jpg`),
        plain: await rename(plain, `${ME}/1734500000001-cd34-anh-2.png`),
        deleteInsp: await del(insp),
        into: await rename(plain2, `${ME}/inspections/s2/9-gia.jpg`).then(() => "ok", (e: PgError) => e.message),
        upsert: await db.query(`insert into storage.objects(bucket_id,name,owner_id) values ('job-attachments',$1,$2)
          on conflict (bucket_id,name) do update set metadata='{"x":1}'`, [insp, ME]).then(() => "ok", (e: PgError) => e.message),
      }));
      expect(r.out).toBe(0);
      expect(r.plain).toBe(1);
      expect(r.deleteInsp).toBe(0);
      expect(r.into).toMatch(/row-level security/);
      expect(r.upsert).toMatch(/row-level security/);
      expect(await exists(insp)).toBe(true);
    } finally {
      await db.query("select set_config('test.super','false',false)");
    }
  });

  it("service_role (BYPASSRLS) vẫn dọn được", async () => {
    const insp = `${ME}/inspections/s3/1-hanh_lang_t1.jpg`;
    await object(insp);
    expect(await asRole("service_role", () => del(insp))).toBe(1);
  });
});
