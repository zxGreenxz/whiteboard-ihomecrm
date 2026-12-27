// @vitest-environment node
// Kiểm tra nhà FULL theo tầng + vị trí lúc bắt đầu (migration 20261217163902).
// Chạy chính thân hàm trong migration trên PGlite với bảng giả tối thiểu. Khối $requires$ ghim md5 thân
// production nên được bỏ ở đây (PGlite không có thân cũ); phép đo md5 thật làm trên TEST trước khi áp.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const db = new PGlite();
const org = "aaaa0000-0000-4000-8000-000000000001";
const me = "11111111-2200-4000-8000-000000000001";
const LAT = 10.8;
const LNG = 106.7;
const NEAR = { lat: LAT + 0.0003, lng: LNG }; // ~33 m
const FAR = { lat: LAT + 0.01, lng: LNG }; // ~1,1 km

const migration = readFileSync("supabase/migrations/20261217163902_kiem_tra_nha_theo_tang.sql", "utf8")
  .replace(/\r/g, "")
  .replace(/DO \$requires\$[\s\S]*?END \$requires\$;/, "");

interface Item { key: string; label: string; required: boolean; done: boolean; kind?: string; floor?: number; random?: boolean }
interface Reqs {
  rooms: number; size_idx: number; photos_min: number; dwell_min_seconds: number; items_min?: number;
  random_min?: number; items_required?: number; items_core?: number; random_count?: number; items_short?: number;
  start_gps_required?: boolean; rules?: string; override?: boolean; skip?: string[];
}
interface Started { session_id: string; type: string; status: string; checklist: Item[]; reqs: Reqs; started_at: string;
  start_check: { status: string; distance_m: number | null; enforced: boolean } | null }
interface PgError { message: string; detail?: string; hint?: string }

interface Rules { coverage_v5: Record<string, unknown> & { building_overrides: Record<string, unknown> };
  system_v5: { config_version: number; audit: unknown[] } }
// Mức riêng đã khai sẵn của một toà khác: migration phải giữ nguyên khi thêm 481NVK.
const KEPT = "22222222-2200-4000-8000-0000000000aa";
let nvk481 = "";
let afterMigration: Rules;

let seq = 0;
async function building(opts: { rooms: number; floors?: number[]; deleted?: number; vacant?: number; coords?: boolean;
  floorNames?: Record<number, string>; name?: string; orgId?: string; removed?: boolean }): Promise<string> {
  seq += 1;
  const id = `22222222-2200-4000-8000-${String(seq).padStart(12, "0")}`;
  const coords = opts.coords === false ? "null,null" : `${LAT},${LNG}`;
  await db.exec(`insert into buildings(id,organization_id,name,latitude,longitude,deleted_at) values ('${id}','${opts.orgId ?? org}',
    '${opts.name ?? `T${seq}`}',${coords},${opts.removed ? "now()" : "null"})`);
  const floors = opts.floors ?? [];
  for (let i = 0; i < opts.rooms; i += 1) {
    const floor = floors.length ? floors[i % floors.length] : 1;
    const status = i < (opts.vacant ?? 0) ? "AVAILABLE" : "OCCUPIED";
    await db.exec(`insert into rooms(building_id,floor,status) values ('${id}',${floor},'${status}')`);
  }
  for (let i = 0; i < (opts.deleted ?? 0); i += 1) {
    await db.exec(`insert into rooms(building_id,floor,status,deleted_at) values ('${id}',9,'AVAILABLE',now())`);
  }
  for (const [n, name] of Object.entries(opts.floorNames ?? {})) {
    await db.exec(`insert into floors(building_id,floor_number,name,status) values ('${id}',${n},'${name}','active')`);
  }
  return id;
}
const reqsOf = async (b: string) =>
  (await db.query<{ r: Reqs }>("select public.v5_building_reqs($1) r", [b])).rows[0]!.r;
const checklistOf = async (b: string, date = "2026-12-20") =>
  (await db.query<{ c: Item[] }>("select public.v5_checklist_for_building($1,$2::date,'FULL') c", [b, date])).rows[0]!.c;
async function start(b: string, type: "FULL" | "QUICK", gps?: { lat: number; lng: number } | "denied" | "legacy"): Promise<Started> {
  if (gps === "legacy" || gps === undefined) {
    return (await db.query<{ r: Started }>("select public.start_inspection($1,$2,null) r", [b, type])).rows[0]!.r;
  }
  if (gps === "denied") {
    return (await db.query<{ r: Started }>(
      "select public.start_inspection($1,$2,null,null,null,null,'denied') r", [b, type])).rows[0]!.r;
  }
  return (await db.query<{ r: Started }>(
    "select public.start_inspection($1,$2,null,$3,$4,12,'ok') r", [b, type, gps.lat, gps.lng])).rows[0]!.r;
}
async function startError(b: string, gps?: { lat: number; lng: number } | "denied" | "legacy"): Promise<PgError> {
  try {
    await start(b, "FULL", gps);
  } catch (error) {
    return error as PgError;
  }
  throw new Error("start_inspection phải bị từ chối");
}
const setCoverage = (patch: Record<string, unknown>) =>
  db.query("update salary_bonus_rules set rules=jsonb_set(rules,'{coverage_v5}',rules->'coverage_v5' || $1::jsonb)",
    [JSON.stringify(patch)]);
async function photo(session: string, slot: string, status: "ok" | "out_of_range", at = "now()") {
  await db.exec(`insert into inspection_photos(session_id,slot,storage_path,sha256_hash,geofence_status,created_at)
    values ('${session}','${slot}','p','${slot}-${Math.random()}','${status}',${at})`);
}

const pathOf = (session: string, file: string, uid = me) => `${uid}/inspections/${session}/${file}`;
async function submit(session: string, slot: string, path: string | null, hash: string, gps = NEAR) {
  return (await db.query<{ r: { accepted: boolean; reason?: string; geofence_status?: string } }>(
    "select public.submit_inspection_photo($1,$2,$3,$4,$5,$6,null) r", [session, slot, path, hash, gps.lat, gps.lng])).rows[0]!.r;
}

beforeAll(async () => {
  await db.exec(`
 create role anon; create role authenticated; create role service_role;
 create schema app_private; create schema auth;
 create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
 create function public.vn_local_date(timestamptz) returns date language sql as $$select ($1 at time zone 'Asia/Ho_Chi_Minh')::date$$;
 create function public.can_access_building(uuid) returns bool language sql as $$select true$$;
 create function public.is_admin() returns bool language sql as $$select false$$;
 create table salary_bonus_rules(id uuid default gen_random_uuid(),organization_id uuid,user_id uuid,rules jsonb,
   updated_at timestamptz,created_at timestamptz default now());
 insert into salary_bonus_rules(organization_id,rules) values ('${org}', jsonb_build_object(
   'coverage_v5', jsonb_build_object('size_breaks','[10,20]'::jsonb,'dwell_min_minutes','[8,12,15]'::jsonb,
     'photos_min','[4,5,7]'::jsonb,'building_overrides',jsonb_build_object('${KEPT}',jsonb_build_object('skip','["nha_xe"]'::jsonb)),
     'full_interval_days',7),
   'system_v5', jsonb_build_object('config_version',12,'audit','[]'::jsonb)));
 create function app_private.v5_salary_org_of_user_v1(uuid) returns uuid language sql as $$select '${org}'::uuid$$;
 create function app_private.v5_salary_config_for_org_v1(p uuid) returns jsonb language sql stable as
   $$select jsonb_build_object('coverage_v5',rules->'coverage_v5','system_v5',rules->'system_v5')
     from salary_bonus_rules where organization_id=p$$;
 create function public.get_salary_v5_config(p_org uuid default null) returns jsonb language sql stable as
   $$select app_private.v5_salary_config_for_org_v1(coalesce(p_org,'${org}'::uuid))$$;
 create function public.get_acceptance_geofence_config() returns json language sql stable as
   $$select '{"enabled":true,"radius_m":70}'::json$$;
 create function public.v5_distance_m(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
   returns integer language sql immutable as $$
   SELECT CASE WHEN lat1 IS NULL OR lng1 IS NULL OR lat2 IS NULL OR lng2 IS NULL THEN NULL
   ELSE ROUND(6371000 * 2 * asin(sqrt(power(sin(radians(lat2 - lat1) / 2), 2) +
     cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2))))::int END $$;
 create function public.v5_tick_attendance(uuid,date,text,uuid,text) returns jsonb language sql as $$select '{"ticked":true}'::jsonb$$;
 create table buildings(id uuid primary key,organization_id uuid,name text,latitude double precision,longitude double precision,
   deleted_at timestamptz);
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
   condition_note text,photos_count int not null default 0,device_id text,device_issue jsonb,paired_income_expense_id uuid,
   job_id uuid,spawned_job_id uuid,fail_reasons text[],created_at timestamptz not null default now(),
   updated_at timestamptz not null default now(),organization_id uuid);
 grant insert, update, select on inspection_sessions to authenticated;
 create table inspection_photos(id uuid primary key default gen_random_uuid(),session_id uuid,slot text,storage_path text,
   sha256_hash text,exif_time timestamptz,lat numeric,lng numeric,distance_m int,geofence_status text,
   created_at timestamptz not null default now(),organization_id uuid,unique(session_id,sha256_hash));
 select set_config('test.uid','${me}',false);
 `);
  // Phiên FULL đang dở trước khi áp: phải giữ luật cũ (toà 12 phòng kể cả 2 phòng đã xoá ⇒ mốc giữa cũ 5 ảnh, 12 phút).
  const legacy = await building({ rooms: 10, floors: [1, 2], deleted: 2 });
  await db.exec(`insert into inspection_sessions(id,user_id,building_id,type,status,session_date,checklist)
    values ('33333333-2200-4000-8000-000000000001','${me}','${legacy}','FULL','open',public.vn_local_date(now()),
    '[{"key":"tu_dien","label":"Tủ điện tổng / CB","required":true,"done":true}]')`);
  // 481NVK: một toà đang dùng trong công ty của bộ luật; bản đã xoá mềm và toà cùng tên ở công ty khác không tính.
  nvk481 = await building({ rooms: 10, floors: [1], name: "481NVK" });
  await building({ rooms: 2, floors: [1], name: "481NVK", removed: true });
  await building({ rooms: 2, floors: [1], name: "481 nvk", orgId: "bbbb0000-0000-4000-8000-000000000001" });
  await db.exec(migration);
  await db.exec(migration);
  afterMigration = (await db.query<{ r: Rules }>("select rules r from salary_bonus_rules")).rows[0]!.r;
}, 60_000);
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await setCoverage({ full_start_gps_required: false, building_overrides: {} });
});

describe("mức tối thiểu theo số phòng đang có", () => {
  it("ba mốc và đúng ranh 9/10/19/20 phòng; phòng đã xoá không tính", async () => {
    const cases: Array<[number, number, number, number, number]> = [
      [9, 0, 7, 7, 600], [10, 1, 10, 10, 720], [19, 1, 10, 10, 720], [20, 2, 12, 12, 900],
    ];
    for (const [rooms, idx, items, photos, dwell] of cases) {
      const b = await building({ rooms, floors: [1, 2], deleted: 3 });
      expect(await reqsOf(b)).toMatchObject({ rooms, size_idx: idx, items_min: items, photos_min: photos,
        dwell_min_seconds: dwell, random_min: 1, start_gps_required: false, override: false, skip: [] });
    }
  });

  it("cấu hình mới được ghi một lần, có nhật ký; số phút vẫn kẹp 15 phút", async () => {
    const rules = (await db.query<{ r: { coverage_v5: Record<string, unknown>; system_v5: { config_version: number; audit: unknown[] } } }>(
      "select rules r from salary_bonus_rules")).rows[0]!.r;
    expect(rules.coverage_v5).toMatchObject({ size_breaks: [9, 19], dwell_min_minutes: [10, 12, 15], photos_min: [7, 10, 12],
      items_min: [7, 10, 12], random_min: 1, full_start_gps_required: false });
    expect(rules.system_v5.config_version).toBe(13);
    expect(rules.system_v5.audit).toHaveLength(1);
    await setCoverage({ dwell_min_minutes: [10, 12, 40] });
    expect((await reqsOf(await building({ rooms: 25, floors: [1] }))).dwell_min_seconds).toBe(900);
    await setCoverage({ dwell_min_minutes: [10, 12, 15] });
  });
});

describe("danh sách việc FULL", () => {
  const keys = (items: Item[], kind: string) => items.filter((i) => i.kind === kind).map((i) => i.key);

  it("toà 2 tầng dưới 10 phòng: 2 hành lang + sân thượng + nhà xe + 3 ngẫu nhiên", async () => {
    const b = await building({ rooms: 6, floors: [2, 3] });
    const items = await checklistOf(b);
    expect(keys(items, "floor")).toEqual(["hanh_lang_t2", "hanh_lang_t3"]);
    expect(items.filter((i) => i.kind === "floor").map((i) => i.label)).toEqual(["Hành lang tầng 2", "Hành lang tầng 3"]);
    expect(keys(items, "fixed")).toEqual(["san_thuong", "nha_xe"]);
    expect(keys(items, "random")).toHaveLength(3);
    expect(items).toHaveLength(7);
  });

  it("toà 4 tầng dưới 10 phòng: 6 bắt buộc + 1 ngẫu nhiên (không cắt tầng)", async () => {
    const items = await checklistOf(await building({ rooms: 8, floors: [1, 2, 3, 4] }));
    expect(keys(items, "floor")).toHaveLength(4);
    expect(keys(items, "random")).toHaveLength(1);
    // random_min chỉ quyết khi phần bắt buộc đã đủ số việc: toà 5 tầng dưới 10 phòng có 7 mục bắt buộc.
    const five = await building({ rooms: 9, floors: [1, 2, 3, 4, 5] });
    expect(keys(await checklistOf(five), "random")).toHaveLength(1);
    await setCoverage({ random_min: 0 });
    expect(keys(await checklistOf(five), "random")).toHaveLength(0);
    await setCoverage({ random_min: 1 });
  });

  it("toà 5 tầng từ 20 phòng: 7 bắt buộc + 5 ngẫu nhiên; tên tầng lấy từ bảng tầng", async () => {
    const items = await checklistOf(await building({ rooms: 40, floors: [1, 2, 3, 4, 5], floorNames: { 1: "Trệt", 5: "Tầng thượng 5" } }));
    expect(items.filter((i) => i.kind === "floor").map((i) => i.label)).toEqual([
      "Hành lang tầng Trệt", "Hành lang tầng 2", "Hành lang tầng 3", "Hành lang tầng 4", "Hành lang Tầng thượng 5"]);
    expect(keys(items, "random")).toHaveLength(5);
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
  });

  it("toà không có dữ liệu tầng: một hành lang chung", async () => {
    const b = await building({ rooms: 0 });
    const items = await checklistOf(b);
    expect(keys(items, "floor")).toEqual(["hanh_lang"]);
    expect(keys(items, "random")).toHaveLength(7 - 3);
  });

  it("override bỏ nhà xe: ô trống bù bằng mục ngẫu nhiên; bỏ được cả mục trong kho", async () => {
    const b = await building({ rooms: 12, floors: [1, 2] });
    await setCoverage({ building_overrides: { [b]: { skip: ["nha_xe", "khu_phoi"] } } });
    const items = await checklistOf(b);
    expect(keys(items, "fixed")).toEqual(["san_thuong"]);
    expect(keys(items, "random")).toHaveLength(10 - 3);
    expect(items.some((i) => i.key === "khu_phoi")).toBe(false);
  });

  it("kho không đủ thì không lặp mục và báo items_short", async () => {
    const b = await building({ rooms: 25, floors: [0] });
    await setCoverage({ items_min: [7, 10, 20], building_overrides: { [b]: { skip: ["nha_xe", "san_thuong"] } } });
    const s = await start(b, "FULL", NEAR);
    expect(s.checklist.filter((i) => i.kind === "random")).toHaveLength(12);
    expect(new Set(s.checklist.map((i) => i.key)).size).toBe(s.checklist.length);
    expect(s.reqs).toMatchObject({ items_core: 13, items_short: 7, items_required: 13 });
    await setCoverage({ items_min: [7, 10, 12] });
  });

  it("phòng trống thêm ngoài số trên; số ảnh không nhỏ hơn số mục bắt buộc", async () => {
    const b = await building({ rooms: 8, floors: [1, 2, 3, 4], vacant: 2 });
    const s = await start(b, "FULL", NEAR);
    expect(s.checklist.at(-1)).toMatchObject({ key: "phong_trong", kind: "vacant", required: true });
    expect(s.checklist).toHaveLength(8);
    expect(s.reqs).toMatchObject({ items_min: 7, items_core: 7, items_required: 8, photos_min: 8, random_count: 1 });
  });

  it("ổn định trong ngày, xoay vòng qua nhiều lượt: mục nào cũng tới lượt, tủ điện/PCCC không bị bỏ lâu", async () => {
    const b = await building({ rooms: 8, floors: [1, 2, 3, 4] });
    const seen = new Map<string, number[]>();
    for (let visit = 0; visit < 60; visit += 1) {
      const day = (await db.query<{ d: string }>("select (date '2027-01-04' + $1::int * 7)::text d", [visit])).rows[0]!.d;
      const items = await checklistOf(b, day);
      expect(await checklistOf(b, day)).toEqual(items);
      for (const key of keys(items, "random")) seen.set(key, [...(seen.get(key) ?? []), visit]);
      await db.query(`insert into inspection_sessions(user_id,building_id,type,status,session_date,checklist)
        select $1,$2,'FULL','passed',$3::date,(select jsonb_agg(c || '{"done":true}') from jsonb_array_elements($4::jsonb) c)`,
        [me, b, day, JSON.stringify(items)]);
    }
    expect(seen.size).toBe(12);
    // Toà 1 ô ngẫu nhiên, kho 12 mục (2 mục trọng số 2): mục thường mỗi ~14 lượt, tủ điện/PCCC mỗi ~7 lượt.
    const firstVisit = Math.max(...[...seen.values()].map((v) => v[0]!));
    expect(firstVisit).toBeLessThan(20);
    const maxGap = (key: string) => {
      const visits = (seen.get(key) ?? []).filter((v) => v >= 20);
      return Math.max(...visits.slice(1).map((v, i) => v - visits[i]!));
    };
    expect(maxGap("pccc")).toBeLessThanOrEqual(8);
    expect(maxGap("tu_dien")).toBeLessThanOrEqual(8);
    expect(maxGap("khu_phoi")).toBeLessThanOrEqual(16);
  });

  it("đọc lịch sử khoá cũ: nước đã kiểm qua mục máy bơm cũ thì nhường lượt", async () => {
    const b = await building({ rooms: 15, floors: [1, 2, 3, 4] });
    // Toà bắt đầu dùng danh sách mới từ 01/01: mục chưa từng kiểm tính tuổi từ ngày đó.
    await db.query(`insert into inspection_sessions(user_id,building_id,type,status,session_date,checklist)
      values ($1,$2,'FULL','passed','2027-01-01','[{"key":"hanh_lang_t1","kind":"floor","done":true}]')`, [me, b]);
    const before = await checklistOf(b, "2027-03-01");
    await db.query(`insert into inspection_sessions(user_id,building_id,type,status,session_date,checklist)
      values ($1,$2,'FULL','passed','2027-02-28','[{"key":"random_may_bom","done":true},{"key":"tu_dien","done":true},
      {"key":"pccc","done":true},{"key":"random_khu_rac","done":true}]')`, [me, b]);
    const after = keys(await checklistOf(b, "2027-03-01"), "random");
    expect(keys(before, "random")).toEqual(expect.arrayContaining(["tu_dien", "pccc"]));
    expect(after).toHaveLength(4);
    for (const key of ["nuoc", "tu_dien", "pccc", "khu_rac"]) expect(after).not.toContain(key);
  });
});

describe("bắt đầu FULL theo vị trí", () => {
  it("cờ tắt: ghi vị trí, không chặn", async () => {
    const b = await building({ rooms: 12, floors: [1, 2] });
    const s = await start(b, "FULL", FAR);
    expect(s.start_check).toMatchObject({ status: "out_of_range", enforced: false });
    expect(s.start_check?.distance_m).toBeGreaterThan(1000);
    const row = (await db.query<{ start_lat: number; start_geofence_status: string; start_accuracy_m: number }>(
      "select start_lat,start_geofence_status,start_accuracy_m from inspection_sessions where id=$1", [s.session_id])).rows[0]!;
    expect(row).toMatchObject({ start_lat: FAR.lat, start_geofence_status: "out_of_range", start_accuracy_m: 12 });
    const legacy = await start(await building({ rooms: 12, floors: [1] }), "FULL", "legacy");
    expect(legacy.start_check).toMatchObject({ status: "not_sent", enforced: false });
  });

  it("cờ bật: ở xa bị từ chối, nêu khoảng cách; ở gần mở được", async () => {
    await setCoverage({ full_start_gps_required: true });
    const b = await building({ rooms: 12, floors: [1, 2] });
    const far = await startError(b, FAR);
    expect(far.hint).toBe("full_start_location");
    expect(far.message).toMatch(/^Bạn đang cách toà \d+ m\. Cần đứng trong 70 m/);
    expect(JSON.parse(far.detail ?? "{}")).toMatchObject({ reason: "out_of_range", radius_m: 70, accuracy_m: 12 });
    expect((await db.query("select 1 from inspection_sessions where building_id=$1", [b])).rows).toHaveLength(0);
    const near = await start(b, "FULL", NEAR);
    expect(near).toMatchObject({ type: "FULL", status: "open", start_check: { status: "ok", enforced: true } });
    expect(near.reqs.start_gps_required).toBe(true);
  });

  it("cờ bật: không GPS và web cũ bị từ chối với hướng dẫn riêng", async () => {
    await setCoverage({ full_start_gps_required: true });
    const b = await building({ rooms: 12, floors: [1, 2] });
    const denied = await startError(b, "denied");
    expect(JSON.parse(denied.detail ?? "{}")).toMatchObject({ reason: "no_gps" });
    expect(denied.message).toContain("Bật định vị");
    const legacy = await startError(b, "legacy");
    expect(JSON.parse(legacy.detail ?? "{}")).toMatchObject({ reason: "not_sent" });
    expect(legacy.message).toContain("Tải lại ứng dụng");
  });

  it("toà chưa có toạ độ: cho bắt đầu, ghi dấu chưa kiểm được vị trí", async () => {
    await setCoverage({ full_start_gps_required: true });
    const s = await start(await building({ rooms: 11, floors: [1, 2], coords: false }), "FULL", "denied");
    expect(s.start_check).toMatchObject({ status: "no_coords", distance_m: null, enforced: true });
  });

  it("phiên FULL dở cùng ngày mở lại không xét vị trí; QUICK không đổi", async () => {
    const b = await building({ rooms: 12, floors: [1, 2] });
    const first = await start(b, "FULL", NEAR);
    await setCoverage({ full_start_gps_required: true });
    const again = await start(b, "FULL", FAR);
    expect(again.session_id).toBe(first.session_id);
    const legacyResume = await start(b, "FULL", "legacy");
    expect(legacyResume.session_id).toBe(first.session_id);
    const quick = await start(await building({ rooms: 12, floors: [1] }), "QUICK", "legacy");
    expect(quick).toMatchObject({ type: "QUICK", start_check: null });
    expect(quick.checklist.map((i) => i.key)).toEqual(["pccc", "tu_dien"]);
  });

  it("nâng QUICK lên FULL: kiểm vị trí, giờ bắt đầu dời về ảnh trong bán kính đầu tiên", async () => {
    const b = await building({ rooms: 12, floors: [1, 2] });
    const quick = await start(b, "QUICK", "legacy");
    await db.query("update inspection_sessions set started_at=now()-interval '40 minutes', dwell_seconds=600 where id=$1", [quick.session_id]);
    await photo(quick.session_id, "pccc", "out_of_range", "now()-interval '35 minutes'");
    await photo(quick.session_id, "tu_dien", "ok", "now()-interval '5 minutes'");
    await setCoverage({ full_start_gps_required: true });
    expect((await startError(b, FAR)).hint).toBe("full_start_location");
    const full = await start(b, "FULL", NEAR);
    expect(full.session_id).toBe(quick.session_id);
    expect(full.type).toBe("FULL");
    const row = (await db.query<{ mins: number; dwell_seconds: number }>(
      "select round(extract(epoch from now()-started_at)/60)::int mins, dwell_seconds from inspection_sessions where id=$1",
      [quick.session_id])).rows[0]!;
    expect(row).toEqual({ mins: 5, dwell_seconds: 0 });
    // Khoảng ảnh chỉ tính từ giờ bắt đầu mới: ảnh ngoài bán kính lúc ở xa không kéo dài phút tại toà.
    expect(await submit(quick.session_id, "hanh_lang_t1", pathOf(quick.session_id, "1-hanh_lang_t1.jpg"), "h-upgrade", NEAR))
      .toMatchObject({ accepted: true, geofence_status: "ok" });
    const after = (await db.query<{ dwell_seconds: number }>(
      "select dwell_seconds from inspection_sessions where id=$1", [quick.session_id])).rows[0]!;
    expect(after.dwell_seconds).toBeGreaterThanOrEqual(299);
    expect(after.dwell_seconds).toBeLessThan(400);
  });
});

describe("chấm phiên theo mức đã chụp lúc mở", () => {
  async function fillAll(s: Started) {
    for (const item of s.checklist) {
      await photo(s.session_id, item.key, "ok");
      await db.query(`update inspection_sessions set checklist=(select jsonb_agg(case when c->>'key'=$2 then c||'{"done":true}' else c end)
        from jsonb_array_elements(checklist) c), photos_count=photos_count+1 where id=$1`, [s.session_id, item.key]);
    }
  }
  const complete = async (id: string) =>
    (await db.query<{ r: { status: string; missing?: string[] } }>("select public.complete_inspection($1) r", [id])).rows[0]!.r;

  it("phiên dở trước khi áp giữ luật cũ (5 ảnh, 12 phút, đếm cả phòng đã xoá)", async () => {
    const legacy = (await db.query<{ reqs: Reqs }>(
      "select reqs from inspection_sessions where id='33333333-2200-4000-8000-000000000001'")).rows[0]!.reqs;
    expect(legacy).toEqual({ rooms: 12, size_idx: 1, photos_min: 5, dwell_min_seconds: 720,
      start_gps_required: false, rules: "legacy_backfill" });
  });

  it("đổi cấu hình giữa chừng không chấm lại phiên đang mở", async () => {
    const b = await building({ rooms: 12, floors: [1, 2] });
    const s = await start(b, "FULL", NEAR);
    await setCoverage({ photos_min: [7, 30, 12], dwell_min_minutes: [10, 1, 15] });
    await fillAll(s);
    await db.query("update inspection_sessions set started_at=now()-interval '13 minutes' where id=$1", [s.session_id]);
    expect(await complete(s.session_id)).toMatchObject({ status: "passed" });
    await setCoverage({ photos_min: [7, 10, 12], dwell_min_minutes: [10, 12, 15] });
  });

  it("cờ bật: phút của phiên QUICK mở từ xa chỉ tính theo ảnh trong bán kính", async () => {
    const b = await building({ rooms: 12, floors: [1, 2] });
    const quick = await start(b, "QUICK", "legacy");
    await db.query("update inspection_sessions set status='quick_done', started_at=now()-interval '60 minutes', ended_at=now()-interval '1 minutes', dwell_seconds=900 where id=$1", [quick.session_id]);
    await photo(quick.session_id, "pccc", "ok", "now()-interval '3 minutes'");
    await photo(quick.session_id, "tu_dien", "ok", "now()-interval '1 minutes'");
    await setCoverage({ full_start_gps_required: true });
    const full = await start(b, "FULL", NEAR);
    await fillAll(full);
    await db.query("update inspection_sessions set started_at=now()-interval '5 minutes' where id=$1", [full.session_id]);
    const r = await complete(full.session_id);
    expect(r.status).toBe("presence");
    expect(r.missing).toContain("Ở lại thêm 5 phút nữa");
  });

  it("cờ tắt: giữ cách cộng phút cũ (phiên QUICK tính theo đồng hồ)", async () => {
    const b = await building({ rooms: 12, floors: [1, 2] });
    const quick = await start(b, "QUICK", "legacy");
    await db.query("update inspection_sessions set status='quick_done', started_at=now()-interval '60 minutes', ended_at=now()-interval '1 minutes', dwell_seconds=900 where id=$1", [quick.session_id]);
    const full = await start(b, "FULL", FAR);
    await fillAll(full);
    expect(await complete(full.session_id)).toMatchObject({ status: "passed" });
  });

  it("mỗi mục bắt buộc phải có ảnh của chính mục đó, chụp từ giờ bắt đầu phiên", async () => {
    const b = await building({ rooms: 12, floors: [1, 2] });
    const s = await start(b, "FULL", NEAR);
    await fillAll(s);
    // Ảnh tầng 2 bị thay bằng một ảnh trước giờ bắt đầu; dấu ✓ vẫn còn nhưng không có ảnh hợp lệ.
    await db.query("delete from inspection_photos where session_id=$1 and slot='hanh_lang_t2'", [s.session_id]);
    await photo(s.session_id, "hanh_lang_t2", "ok", "now()-interval '20 minutes'");
    await db.query("update inspection_sessions set started_at=now()-interval '13 minutes' where id=$1", [s.session_id]);
    const r = await complete(s.session_id);
    expect(r.status).toBe("presence");
    expect(r.missing).toEqual(["Hành lang tầng 2"]);
    await photo(s.session_id, "hanh_lang_t2", "ok");
    expect(await complete(s.session_id)).toMatchObject({ status: "passed" });
  });

  it("client không tự dựng hay sửa phiên được", async () => {
    const grants = (await db.query<{ p: string }>(
      "select privilege_type p from information_schema.role_table_grants where table_name='inspection_sessions' and grantee='authenticated'")).rows;
    expect(grants.map((g) => g.p).sort()).toEqual(["SELECT"]);
  });
});

describe("ảnh nộp theo mục và thư mục của phiên", () => {
  it("từ chối mục lạ, đường dẫn ngoài thư mục của người gọi và phiên, đường dẫn đã nộp", async () => {
    const b = await building({ rooms: 12, floors: [1, 2] });
    const s = await start(b, "FULL", NEAR);
    const other = await start(await building({ rooms: 12, floors: [1] }), "FULL", NEAR);
    const count = async () => Number((await db.query<{ n: string }>(
      "select count(*) n from inspection_photos where session_id=$1", [s.session_id])).rows[0]!.n);

    expect(await submit(s.session_id, "hanh_lang_t9", pathOf(s.session_id, "1-a.jpg"), "x1"))
      .toMatchObject({ accepted: false, reason: "unknown_slot" });
    for (const bad of [
      pathOf(other.session_id, "1-a.jpg"),
      pathOf(s.session_id, "1-a.jpg", "99999999-2200-4000-8000-000000000001"),
      `${pathOf(s.session_id, "..")}/x.jpg`,
      `${pathOf(s.session_id, "1-a.jpg")}?x=1`,
      "p",
      null,
    ]) {
      expect(await submit(s.session_id, "hanh_lang_t1", bad, `x-${String(bad)}`)).toMatchObject({ accepted: false, reason: "bad_path" });
    }
    expect(await count()).toBe(0);
    expect((await db.query<{ c: Item[] }>("select checklist c from inspection_sessions where id=$1", [s.session_id]))
      .rows[0]!.c.every((i) => !i.done)).toBe(true);

    // Đường dẫn kho và URL công khai (dạng đang lưu trên production) đều nhận.
    expect(await submit(s.session_id, "hanh_lang_t1", pathOf(s.session_id, "1-hanh_lang_t1.webp"), "y1"))
      .toMatchObject({ accepted: true });
    const url = `https://demo.supabase.co/storage/v1/object/public/job-attachments/${pathOf(s.session_id, "2-hanh_lang_t2.jpg")}`;
    expect(await submit(s.session_id, "hanh_lang_t2", url, "y2")).toMatchObject({ accepted: true });
    expect(await submit(s.session_id, "san_thuong", url, "y3")).toMatchObject({ accepted: false, reason: "path_reused" });
    expect(await count()).toBe(2);
  });

  it("phiên mở trước khi áp vẫn nộp được theo khoá mục cũ của nó", async () => {
    const legacy = "33333333-2200-4000-8000-000000000001";
    expect(await submit(legacy, "tu_dien", pathOf(legacy, "1-tu_dien.jpg"), "legacy-1")).toMatchObject({ accepted: true });
  });
});

describe("mức riêng của toà (building_overrides)", () => {
  const nvkOverride = () => afterMigration.coverage_v5.building_overrides[nvk481];
  const useMigratedOverrides = () => setCoverage({ building_overrides: afterMigration.coverage_v5.building_overrides });
  const keys = (items: Item[], kind: string) => items.filter((i) => i.kind === kind).map((i) => i.key);
  const complete = async (id: string) =>
    (await db.query<{ r: { status: string; missing?: string[] } }>("select public.complete_inspection($1) r", [id])).rows[0]!.r;
  async function tick(s: Started, key: string) {
    await photo(s.session_id, key, "ok");
    await db.query(`update inspection_sessions set checklist=(select jsonb_agg(case when c->>'key'=$2 then c||'{"done":true}' else c end)
      from jsonb_array_elements(checklist) c), photos_count=photos_count+1 where id=$1`, [s.session_id, key]);
  }

  it("migration đặt mức riêng cho đúng một 481NVK của công ty, giữ mức riêng toà khác, chạy lại không đổi", () => {
    expect(nvkOverride()).toEqual({ items_min: 3, photos_min: 3, skip: ["nha_xe", "san_thuong"] });
    expect(afterMigration.coverage_v5.building_overrides[KEPT]).toEqual({ skip: ["nha_xe"] });
    // Toà đã xoá mềm và toà cùng tên ở công ty khác không được gắn.
    expect(Object.keys(afterMigration.coverage_v5.building_overrides).sort()).toEqual([KEPT, nvk481].sort());
    expect(afterMigration.system_v5.config_version).toBe(13);
    expect(afterMigration.system_v5.audit).toHaveLength(1);
  });

  it("481NVK: hành lang tầng 1 + 2 mục ngẫu nhiên, 3 ảnh, phút theo cỡ toà; đủ 3 ảnh đúng mục thì đạt", async () => {
    await useMigratedOverrides();
    expect(await reqsOf(nvk481)).toMatchObject({ rooms: 10, size_idx: 1, items_min: 3, photos_min: 3, dwell_min_seconds: 720,
      override: true, skip: ["nha_xe", "san_thuong"] });
    const s = await start(nvk481, "FULL", NEAR);
    expect(keys(s.checklist, "floor")).toEqual(["hanh_lang_t1"]);
    expect(keys(s.checklist, "fixed")).toEqual([]);
    expect(keys(s.checklist, "random")).toHaveLength(2);
    expect(s.checklist).toHaveLength(3);
    expect(s.reqs).toMatchObject({ items_min: 3, photos_min: 3, items_required: 3, items_core: 3, items_short: 0, override: true });

    await db.query("update inspection_sessions set started_at=now()-interval '13 minutes' where id=$1", [s.session_id]);
    const [first, second, third] = s.checklist;
    await tick(s, first!.key);
    await tick(s, second!.key);
    const r = await complete(s.session_id);
    expect(r.status).toBe("presence");
    expect(r.missing).toEqual([third!.label, "Còn 1 ảnh nữa"]);
    await tick(s, third!.key);
    expect(await complete(s.session_id)).toMatchObject({ status: "passed" });
  });

  it("mức riêng có phòng trống: mục phòng trống thêm ngoài, số ảnh theo số mục bắt buộc", async () => {
    const b = await building({ rooms: 10, floors: [1], vacant: 1 });
    await setCoverage({ building_overrides: { [b]: { items_min: 3, photos_min: 3, skip: ["san_thuong", "nha_xe"] } } });
    const s = await start(b, "FULL", NEAR);
    expect(s.checklist.map((i) => i.kind)).toEqual(["floor", "random", "random", "vacant"]);
    expect(s.reqs).toMatchObject({ photos_min: 4, items_required: 4 });
  });

  it("nâng QUICK lên FULL ở toà có mức riêng ra cùng mức", async () => {
    await useMigratedOverrides();
    const quick = await start(nvk481, "QUICK", "legacy");
    expect(quick.reqs).toMatchObject({ items_min: 3, photos_min: 3, override: true });
    const full = await start(nvk481, "FULL", NEAR);
    expect(full.session_id).toBe(quick.session_id);
    expect(full.checklist).toHaveLength(3);
    expect(full.reqs).toMatchObject({ photos_min: 3, items_required: 3, override: true });
    await db.query("delete from inspection_photos where session_id=$1", [full.session_id]);
    await db.query("delete from inspection_sessions where id=$1", [full.session_id]);
  });

  it("chỉ ghi phút thì việc và ảnh theo cỡ toà; toà không có mức riêng không đổi", async () => {
    const b = await building({ rooms: 12, floors: [1, 2] });
    const plain = await building({ rooms: 12, floors: [1, 2] });
    await setCoverage({ building_overrides: { [b]: { dwell_min_minutes: 5 } } });
    expect(await reqsOf(b)).toMatchObject({ items_min: 10, photos_min: 10, dwell_min_seconds: 300, override: true, skip: [] });
    expect(await reqsOf(plain)).toMatchObject({ items_min: 10, photos_min: 10, dwell_min_seconds: 720, override: false, skip: [] });
  });

  it("khoá sai kiểu bị bỏ qua; số kẹp ≥ 0, quá lớn không tràn, phút vẫn kẹp 15", async () => {
    const b = await building({ rooms: 12, floors: [1, 2] });
    await setCoverage({ building_overrides: { [b]: { items_min: "3", photos_min: null, dwell_min_minutes: [5], skip: "nha_xe" } } });
    expect(await reqsOf(b)).toMatchObject({ items_min: 10, photos_min: 10, dwell_min_seconds: 720, override: false, skip: [] });
    expect(keys(await checklistOf(b), "fixed")).toEqual(["san_thuong", "nha_xe"]);

    await setCoverage({ building_overrides: { [b]: { items_min: -4, photos_min: 1e12, dwell_min_minutes: 99, skip: [1, "nha_xe", null] } } });
    expect(await reqsOf(b)).toMatchObject({ items_min: 0, photos_min: 1000, dwell_min_seconds: 900, override: true, skip: ["nha_xe"] });
    // items_min 0 vẫn giữ mọi mục bắt buộc và ít nhất random_min mục ngẫu nhiên.
    const items = await checklistOf(b);
    expect(keys(items, "fixed")).toEqual(["san_thuong"]);
    expect(keys(items, "random")).toHaveLength(1);

    await setCoverage({ building_overrides: { [b]: "3" } });
    expect(await reqsOf(b)).toMatchObject({ items_min: 10, override: false });
  });

  it("migration không gắn mức riêng khi tên 481NVK khớp 0 hoặc 2 toà đang dùng", async () => {
    const block = migration.match(/UPDATE public\.salary_bonus_rules r\n[\s\S]*?\? 'items_min'\);/)![0];
    const saved = (await db.query<{ r: unknown }>("select rules r from salary_bonus_rules")).rows[0]!.r;
    const reset = () => db.query(`update salary_bonus_rules set rules=jsonb_set(rules,'{coverage_v5}',
      (rules->'coverage_v5') - 'items_min' || '{"building_overrides":{}}'::jsonb)`);
    const overrides = async () => (await db.query<{ o: Record<string, unknown> }>(
      "select rules->'coverage_v5'->'building_overrides' o from salary_bonus_rules")).rows[0]!.o;
    const twin = await building({ rooms: 3, floors: [1], name: " 481nvk " });
    try {
      await reset();
      await db.exec(block);
      expect(await overrides()).toEqual({});
      await db.query("update buildings set deleted_at=now() where id=$1 or id=$2", [twin, nvk481]);
      await reset();
      await db.exec(block);
      expect(await overrides()).toEqual({});
    } finally {
      await db.query("update buildings set deleted_at=null where id=$1", [nvk481]);
      await db.query("update salary_bonus_rules set rules=$1::jsonb", [JSON.stringify(saved)]);
    }
  });
});

describe("GPS bắt buộc cả hai đầu, chỉ FULL cần 10 phút", () => {
  const finish = async (id: string, gps = NEAR) =>
    (await db.query<{ r: { status: string; missing?: string[]; dwell_total_seconds: number } }>(
      "select public.complete_inspection($1,'OK',$2,$3,12,'ok') r", [id, gps.lat, gps.lng])).rows[0]!.r;
  const backdate = (id: string, seconds: number) => db.query(
    "update inspection_sessions set started_at=now()-$2*interval '1 second', start_checked_at=now()-$2*interval '1 second' where id=$1",
    [id, seconds]);
  beforeAll(async () => {
    // Bộ dữ liệu tối thiểu thiếu bảng hóa đơn mà hàm hành trình tham chiếu.
    // Dùng đúng thân hàm hành trình ngay trước bản nâng cấp cần kiểm.
    // v5_tick_attendance ở đây là hàm giả của bộ kiểm vị trí.
    const target = "20261219061630_kiem_tra_dung_toa_muoi_phut.sql";
    const dir = "supabase/migrations";
    let dayEvents: string | undefined;
    for (const file of readdirSync(dir).filter(f => f.endsWith(".sql") && f < target).sort().reverse()) {
      const source = readFileSync(dir + "/" + file, "utf8").replace(/\r/g, "");
      dayEvents = source.match(/CREATE OR REPLACE FUNCTION app_private\.staff_day_events_v1\([\s\S]*?\$function\$;/gi)?.at(-1);
      if (dayEvents) break;
    }
    if (!dayEvents) throw new Error("Thiếu hàm hành trình trước khi nâng cấp kiểm tra nhà");
    const sql = readFileSync(dir + "/" + target, "utf8").replace(/\r/g, "");
    await db.exec("SET check_function_bodies=off;" + dayEvents + sql + sql + "SET check_function_bodies=on;");
  });

  it.each(["FULL", "QUICK"] as const)("%s từ chối ở xa, mất GPS, mở lại ở xa và chốt ở xa", async (type) => {
    const b = await building({ rooms: 12 });
    await expect(start(await building({ rooms: 2, coords: false }), type, NEAR)).rejects.toThrow(/tọa độ/);
    for (const gps of [FAR, "denied", "legacy", { lat: 0, lng: 0 }] as const) {
      await expect(start(b, type, gps)).rejects.toMatchObject({ hint: "full_start_location" });
    }
    await expect(db.query("select start_inspection($1,$2,null,$3,$4,210,'ok')", [b, type, LAT, LNG])).rejects.toThrow(/chính xác/);
    const s = await start(b, type, NEAR);
    expect(s.start_check).toMatchObject({ status: "ok", enforced: true });
    expect(s.reqs.dwell_min_seconds).toBe(type === "FULL" ? 600 : 0);
    await expect(start(b, type, FAR)).rejects.toThrow(/cách tòa/);
    await expect(finish(s.session_id, FAR)).rejects.toThrow(/cách tòa/);
    await expect(db.query("select complete_inspection($1)", [s.session_id])).rejects.toThrow(/tải lại/);
    await expect(db.query("select complete_inspection($1,'OK',null,null,null,'denied')", [s.session_id])).rejects.toThrow(/định vị/);
    expect((await db.query("select status,dwell_seconds from inspection_sessions where building_id=$1", [b])).rows)
      .toEqual([{ status: "open", dwell_seconds: 0 }]);
    if (type === "QUICK") {
      await photo(s.session_id, "a", "ok");
      await photo(s.session_id, "b", "ok");
      expect(await finish(s.session_id)).toMatchObject({ status: "quick_done", dwell_total_seconds: 0 });
    }
  });
  it("cả ba cỡ và mức riêng đều 600 giây, 599,9 giây chưa đạt dù có phiên khác", async () => {
    for (const rooms of [3, 13, 23]) {
      const b = await building({ rooms });
      await setCoverage({ building_overrides: { [b]: { dwell_min_minutes: rooms } } });
      const quick = await start(b, "QUICK", NEAR);
      await backdate(quick.session_id, 900);
      await photo(quick.session_id, "a", "ok");
      await photo(quick.session_id, "b", "ok");
      expect((await finish(quick.session_id)).status).toBe("quick_done");
      const s = await start(b, "FULL", NEAR);
      expect(s.reqs.dwell_min_seconds).toBe(600);
      for (const item of s.checklist.filter((i) => i.required)) {
        expect(await submit(s.session_id, item.key, pathOf(s.session_id, item.key + ".jpg"), s.session_id + item.key)).toMatchObject({ accepted: true });
      }
      await db.exec("BEGIN");
      try {
        await backdate(s.session_id, 599.9);
        expect(await finish(s.session_id)).toMatchObject({ status: "presence", dwell_total_seconds: 599, missing: ["Ở lại thêm 1 phút nữa"] });
        await backdate(s.session_id, 600);
        expect((await start(b, "FULL", NEAR)).session_id).toBe(s.session_id);
        expect(await finish(s.session_id)).toMatchObject({ status: "passed", dwell_total_seconds: 600 });
      } finally { await db.exec("ROLLBACK"); }
    }
  });
  it("nâng QUICK và xác minh lại phiên cũ mở từ xa đều bắt đầu lại đồng hồ", async () => {
    const b = await building({ rooms: 6 });
    const q = await start(b, "QUICK", NEAR);
    await backdate(q.session_id, 1000);
    await photo(q.session_id, "a", "ok", "now()-interval '12 minutes'");
    const s = await start(b, "FULL", NEAR);
    expect(s.session_id).toBe(q.session_id);
    expect((await finish(s.session_id)).dwell_total_seconds).toBe(0);
    await backdate(s.session_id, 1000);
    await db.query("update inspection_sessions set start_geofence_status='out_of_range', dwell_seconds=900 where id=$1", [s.session_id]);
    await expect(finish(s.session_id)).rejects.toThrow(/mở lại/);
    await start(b, "FULL", NEAR);
    expect((await finish(s.session_id)).dwell_total_seconds).toBe(0);
  });
});
