// @vitest-environment node
// Ghi vị trí thu tiền qua cửa hẹp COLLECT_GPS (supabase/migrations/20261217163218_ghi_vi_tri_thu_tien_qua_cua_hep.sql).
// Thân gốc của guard, record_payment_gps, begin/end cửa và v5_distance_m = định nghĩa CUỐI CÙNG trong thư mục migration
// đứng trước bản vá (khuôn liveDefinitionOf). Migration tự ghim md5 thân guard / RPC, nên bản gốc lệch production thì
// bước kiểm trước của nó đỏ ngay ở đây. Phần V5 phía sau (tick) là bản giả tối thiểu: bài này kiểm cửa ghi và các nhánh
// của RPC, còn chồng trigger thật đã kiểm ở scripts/tests/test-collect-gps-scope-live.sql trên TEST.
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { thanHamSong } from "../../../scripts/lib/than-ham-song.mjs";

const db = new PGlite();
const read = (path: string) => readFileSync(path, "utf8").replace(/\r/g, "");
const MIGRATION = "supabase/migrations/20261217163218_ghi_vi_tri_thu_tien_qua_cua_hep.sql";
const migration = read(MIGRATION);
const MIG_DIR = "supabase/migrations";
const BEFORE_FIX = readdirSync(MIG_DIR)
  .filter((f) => f.endsWith(".sql") && f < MIGRATION.slice(MIG_DIR.length + 1))
  .sort()
  .map((f) => read(join(MIG_DIR, f)));
// Câu CREATE cuối cùng của hàm (đầu dòng, không tính dòng chú thích) trong các migration trước bản vá:
// từ đầu câu tới thẻ dollar đóng thân.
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

const ME = "11111111-0000-4000-8000-000000000001";
const OTHER = "11111111-0000-4000-8000-000000000002";
const THIRD = "11111111-0000-4000-8000-000000000003";
const ORG = "11111111-0000-4000-8000-000000000004";
const B = "22222222-0000-4000-8000-000000000001"; // toà có toạ độ giả
const B_NO_COORD = "22222222-0000-4000-8000-000000000002";
const ACC = "33333333-0000-4000-8000-000000000001";
const ACC2 = "33333333-0000-4000-8000-000000000002";
const LAT = 10;
const LNG = 106;
const FAR = 0.01; // ~1,1 km

let beforeFix: { reason: string | null; error: string | null; status: string | null };

async function voucher(opts: { canonical?: boolean; user?: string; building?: string; daysAgo?: number; collection?: string } = {}) {
  const { canonical = true, user = ME, building = B, daysAgo = 0 } = opts;
  const { rows } = await db.query<{ id: string }>(
    `insert into public.income_expenses(user_id, building_id, account_id, total_amount, created_at, organization_id, payment_collection_id)
     values ($1, $2, $3, 1000, now() - make_interval(days => $4::int), $5, $6) returning id`,
    [user, building, ACC, daysAgo, ORG, opts.collection ?? null],
  );
  if (canonical) {
    await db.query("insert into app_private.income_expense_flow_ownership values ($1)", [rows[0].id]);
  }
  return rows[0].id;
}
async function asUser(uid: string) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid]);
}
async function record(id: string, lat: number | null, lng: number | null) {
  const { rows } = await db.query<{ r: Record<string, string> }>(
    "select public.record_payment_gps($1, $2, $3) as r",
    [id, lat, lng],
  );
  return rows[0].r;
}
async function gps(id: string) {
  const { rows } = await db.query<{
    collect_lat: string | null;
    collect_lng: string | null;
    collect_distance_m: number | null;
    collect_geofence_status: string | null;
    money: Record<string, unknown>;
  }>(
    `select collect_lat, collect_lng, collect_distance_m, collect_geofence_status,
            to_jsonb(ie) - array['collect_lat','collect_lng','collect_distance_m','collect_geofence_status','updated_at'] as money
       from public.income_expenses ie where id = $1`,
    [id],
  );
  return rows[0];
}
async function count(sql: string, params: unknown[] = []) {
  const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from (${sql}) x`, params);
  return rows[0].n;
}
const pendingNotices = (user: string) =>
  count(
    "select 1 from public.notifications where user_id = $1 and metadata->>'v5' = 'pending_check' and metadata->>'date' = public.vn_local_date(now())::text",
    [user],
  );

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema app_private; create schema auth;
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function public.is_admin() returns boolean language sql stable as $$ select false $$;
    create function public.vn_local_date(timestamptz) returns date language sql stable
      as $$ select ($1 at time zone 'Asia/Ho_Chi_Minh')::date $$;
    create function public.get_acceptance_geofence_config() returns jsonb language sql stable
      as $$ select '{"enabled": true, "radius_m": 70}'::jsonb $$;
    create table public.buildings(id uuid primary key, name text, latitude double precision, longitude double precision);
    insert into public.buildings values ('${B}', 'Toà QA', ${LAT}, ${LNG}), ('${B_NO_COORD}', 'Toà QA thiếu toạ độ', null, null);
    create table public.rooms(id uuid primary key, building_id uuid);
    create table public.invoice_payment_collections(id uuid primary key, actor_id uuid, organization_id uuid);
    create table public.income_expenses(
      organization_id uuid, payment_collection_id uuid,
      id uuid primary key default gen_random_uuid(), user_id uuid, building_id uuid, room_id uuid, account_id uuid,
      type text not null default 'INCOME', total_amount numeric not null, approval_status text not null default 'APPROVED',
      posting_status text default 'POSTED', notes text,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      collect_lat numeric, collect_lng numeric, collect_distance_m integer, collect_geofence_status text);
    create table app_private.income_expense_flow_ownership(income_expense_id uuid primary key);
    create function app_private.is_income_expense_flow_owned(p_id uuid) returns boolean language sql stable
      as $$ select exists (select 1 from app_private.income_expense_flow_ownership where income_expense_id = p_id) $$;
    create table app_private.ie_transition_authorization(income_expense_id uuid primary key, xid xid8, purpose text);
    create table app_private.ie_flex_writer_xids (
      transaction_id xid8 not null, backend_pid integer not null, income_expense_id uuid not null, scope text not null,
      opened_at timestamptz not null default now(),
      primary key (transaction_id, backend_pid, income_expense_id),
      constraint ie_flex_writer_xids_scope_chk check (scope in ('ANNOTATE', 'FLEX_EDIT', 'LINK_CONTRACT',
        'SALE_BONUS_DEPOSIT', 'CASHBOOK_MOVE', 'HANDOVER', 'STOP_RECURRING', 'REVISE')));
    create table public.inspection_sessions(id uuid primary key default gen_random_uuid(), user_id uuid, building_id uuid,
      session_date date, status text);
    create table public.salary_attendance_day(user_id uuid, work_date date, status text, tick_source text,
      evidence jsonb not null default '[]', updated_at timestamptz default now(), primary key (user_id, work_date));
    create table public.notifications(id uuid primary key default gen_random_uuid(), user_id uuid, type text, channel text,
      status text, subject text, content text, metadata jsonb);
    create unique index uq_notif_v5_pending_check on public.notifications
      (user_id, (metadata->>'building_id'), (metadata->>'date')) where (metadata->>'v5') = 'pending_check';
    create table public.salary_award_errors(staff_id uuid, fn_name text, source_id uuid, error_text text, payload jsonb,
      created_at timestamptz default now());
    -- Bản giả tối thiểu của lõi ngày công: tick nhị phân, gỡ thông báo treo (luật thật ở 20260703000002 + bản vá sau).
    create function public.v5_tick_attendance(p_user uuid, p_date date, p_source text, p_ref uuid, p_note text default null)
    returns jsonb language plpgsql as $$
    begin
      insert into public.salary_attendance_day(user_id, work_date, status, tick_source, evidence)
      values (p_user, p_date, 'ticked', p_source, jsonb_build_array(jsonb_build_object('source', p_source, 'ref_id', p_ref)))
      on conflict (user_id, work_date) do update set
        tick_source = case when salary_attendance_day.status = 'ticked' then salary_attendance_day.tick_source else p_source end,
        status = 'ticked',
        evidence = salary_attendance_day.evidence || jsonb_build_array(jsonb_build_object('source', p_source, 'ref_id', p_ref));
      update public.notifications set status = 'READ'
       where user_id = p_user and metadata->>'v5' = 'pending_check' and metadata->>'date' = p_date::text;
      return jsonb_build_object('ticked', true, 'source', p_source);
    end $$;
    ${liveBeforeFix("public.v5_distance_m")}
    ${liveBeforeFix("app_private.begin_ie_flex_write_v1")}
    ${liveBeforeFix("app_private.end_ie_flex_write_v1")}
    ${liveBeforeFix("app_private.guard_income_expense_owned_payload")}
    create trigger a00_ie_owned_payload_freeze before update or delete on public.income_expenses
      for each row execute function app_private.guard_income_expense_owned_payload();
    ${liveBeforeFix("public.record_payment_gps")}
  `);

  // Bản production trước bản vá: phiếu canonical làm UPDATE chết 55000, RPC nuốt lỗi và bỏ mọi bước sau.
  await asUser(ME);
  const id = await voucher();
  const r = await record(id, LAT, LNG);
  const { rows } = await db.query<{ error_text: string | null }>(
    "select error_text from public.salary_award_errors where source_id = $1",
    [id],
  );
  beforeFix = { reason: r.reason ?? null, error: rows[0]?.error_text ?? null, status: (await gps(id)).collect_geofence_status };
  await db.exec("delete from public.salary_award_errors");

  await db.exec(migration);
  // Lượt hai của migration cũ phải kiểm trước khi áp các mẩu vá kế tiếp.
  await db.exec(migration);
  await db.exec(thanHamSong("public.record_payment_gps").sql);
}, 60_000);

afterAll(async () => {
  await db.close();
});

describe("ghi vị trí theo người thu tiền", () => {
  beforeEach(async () => { await db.exec("BEGIN"); });
  afterEach(async () => { await db.exec("ROLLBACK"); });

  it("theo đúng người thu trên lần thu, không theo người lập hoá đơn hay người thứ ba", async () => {
    const collection = "51111111-0000-4000-8000-000000000001";
    await db.query("insert into public.invoice_payment_collections values($1,$2,$3)", [collection, OTHER, ORG]);
    const id = await voucher({ collection });
    const before = await gps(id);
    for (const wrong of [ME, THIRD]) {
      await asUser(wrong);
      expect((await record(id, LAT, LNG)).reason).toBe("not_owner_of_receipt");
      expect(await gps(id)).toEqual(before);
    }
    await asUser(OTHER);
    await record(id, LAT, LNG);
    expect(await gps(id)).toMatchObject({ collect_geofence_status: "ok", money: before.money });
    expect((await record(id, LAT, LNG)).reason).toBe("already_recorded");
  });

  it("thiếu lần thu hoặc lần thu thuộc công ty khác thì không dùng người lập thay thế", async () => {
    const collection = "51111111-0000-4000-8000-000000000002";
    const id = await voucher({ collection });
    await asUser(ME);
    expect((await record(id, LAT, LNG)).reason).toBe("not_owner_of_receipt");
    await db.query("insert into public.invoice_payment_collections values($1,$2,gen_random_uuid())", [collection, ME]);
    expect((await record(id, LAT, LNG)).reason).toBe("not_owner_of_receipt");
    expect((await gps(id)).collect_geofence_status).toBeNull();
  });
});

describe("record_payment_gps qua cửa COLLECT_GPS", () => {
  it("bản cũ: phiếu canonical bị guard chặn, lỗi bị nuốt (đây là lỗi đang sửa)", () => {
    expect(beforeFix.reason).toBe("error_logged");
    expect(beforeFix.error).toContain("is frozen (update rejected)");
    expect(beforeFix.status).toBeNull();
  });

  it("phiếu canonical trong phạm vi: ghi vị trí, ngày treo pending_check, đúng một thông báo cho hai phiếu cùng lần thu", async () => {
    await asUser(ME);
    const a = await voucher();
    const b = await voucher();
    expect((await record(a, LAT, LNG)).action).toBe("pending_check");
    expect((await record(b, LAT, LNG)).action).toBe("pending_check");
    for (const id of [a, b]) {
      const g = await gps(id);
      expect(g.collect_geofence_status).toBe("ok");
      expect(g.collect_distance_m).toBe(0);
      expect(Number(g.collect_lat)).toBe(LAT);
    }
    expect(await pendingNotices(ME)).toBe(1);
    expect(
      await count(
        "select 1 from public.salary_attendance_day where user_id = $1 and status = 'pending_check' and jsonb_array_length(evidence) = 2",
        [ME],
      ),
    ).toBe(1);

    // Gọi lại với toạ độ khác: không ghi đè, không thêm dấu, không nhân đôi thông báo.
    const again = await record(a, LAT + FAR, LNG);
    expect(again.reason).toBe("already_recorded");
    expect((await gps(a)).collect_geofence_status).toBe("ok");
    expect(await pendingNotices(ME)).toBe(1);
    expect(
      await count("select 1 from public.salary_attendance_day where user_id = $1 and jsonb_array_length(evidence) = 2", [ME]),
    ).toBe(1);
    expect(await count("select 1 from public.salary_award_errors")).toBe(0);
  });

  it("toà đã kiểm nhanh hôm nay: tick nguồn PAYMENT ngay, gỡ thông báo treo", async () => {
    await asUser(ME);
    await db.query(
      "insert into public.inspection_sessions(user_id, building_id, session_date, status) values ($1, $2, public.vn_local_date(now()), 'quick_done')",
      [ME, B],
    );
    const id = await voucher();
    const r = await record(id, LAT, LNG);
    expect(r.action).toBe("ticked");
    expect(
      await count(
        "select 1 from public.salary_attendance_day where user_id = $1 and status = 'ticked' and tick_source = 'PAYMENT'",
        [ME],
      ),
    ).toBe(1);
    expect(
      await count(
        "select 1 from public.notifications where user_id = $1 and metadata->>'v5' = 'pending_check' and status <> 'READ'",
        [ME],
      ),
    ).toBe(0);
  });

  it("ngoài phạm vi / GPS bị từ chối: ghi trạng thái, không ngày công, không thông báo", async () => {
    await asUser(OTHER);
    const far = await voucher({ user: OTHER });
    const denied = await voucher({ user: OTHER });
    const r1 = await record(far, LAT + FAR, LNG);
    expect(r1).toMatchObject({ action: "none", geofence_status: "out_of_range" });
    expect((await gps(far)).collect_distance_m).toBeGreaterThan(70);
    const r2 = await record(denied, null, null);
    expect(r2).toMatchObject({ action: "none", geofence_status: "gps_denied" });
    expect((await gps(denied)).collect_lat).toBeNull();
    expect(await count("select 1 from public.salary_attendance_day where user_id = $1", [OTHER])).toBe(0);
    expect(await pendingNotices(OTHER)).toBe(0);
  });

  it("toà thiếu toạ độ: vẫn ghi vị trí người thu, trạng thái ok, không có khoảng cách (luật cũ)", async () => {
    await asUser(ME);
    const id = await voucher({ building: B_NO_COORD });
    await record(id, LAT + FAR, LNG);
    const g = await gps(id);
    expect(g.collect_geofence_status).toBe("ok");
    expect(g.collect_distance_m).toBeNull();
  });

  it("không phải chủ phiếu / phiếu lập ngày cũ: không ghi gì", async () => {
    await asUser(ME);
    const mine = await voucher();
    const old = await voucher({ daysAgo: 2 });
    await asUser(OTHER);
    expect((await record(mine, LAT, LNG)).reason).toBe("not_owner_of_receipt");
    expect((await gps(mine)).collect_geofence_status).toBeNull();
    await asUser(ME);
    expect((await record(old, LAT, LNG)).reason).toBe("not_today");
    expect((await gps(old)).collect_geofence_status).toBeNull();
  });

  it("phiếu legacy lập hôm nay: ghi được qua cùng cửa, gọi lại không ghi đè", async () => {
    await asUser(ME);
    const id = await voucher({ canonical: false });
    expect((await record(id, LAT + FAR, LNG)).geofence_status).toBe("out_of_range");
    expect((await record(id, LAT, LNG)).reason).toBe("already_recorded");
    expect((await gps(id)).collect_geofence_status).toBe("out_of_range");
  });

  it("cột tiền / sổ / trạng thái không đổi sau khi ghi vị trí", async () => {
    await asUser(ME);
    const id = await voucher();
    const before = (await gps(id)).money;
    await record(id, LAT, LNG);
    const after = await gps(id);
    expect(after.collect_geofence_status).toBe("ok");
    expect(after.money).toEqual(before);
  });
});

describe("guard: cửa COLLECT_GPS chỉ cho bốn cột vị trí, một lần", () => {
  const withScope = (id: string, set: string) =>
    db.exec(`do $t$ begin
      perform app_private.begin_ie_flex_write_v1('${id}', 'COLLECT_GPS');
      update public.income_expenses set ${set} where id = '${id}';
      perform app_private.end_ie_flex_write_v1('${id}');
    end $t$`);

  it("cửa mở vẫn chặn số tiền, sổ, trạng thái duyệt — cả phiếu canonical lẫn legacy", async () => {
    const canonical = await voucher();
    const legacy = await voucher({ canonical: false });
    for (const id of [canonical, legacy]) {
      await expect(withScope(id, "collect_geofence_status = 'ok', total_amount = total_amount + 1")).rejects.toThrow(
        /collect gps scope may only change collect_\*/,
      );
      await expect(withScope(id, `collect_geofence_status = 'ok', account_id = '${ACC2}'`)).rejects.toThrow(
        /collect gps scope may only change collect_\*/,
      );
      await expect(withScope(id, "collect_geofence_status = 'ok', approval_status = 'CANCELLED'")).rejects.toThrow(
        /collect gps scope may only change collect_\*/,
      );
    }
  });

  it("cửa mở chặn trạng thái lạ, toạ độ không kèm trạng thái, và ghi đè vị trí đã có", async () => {
    const id = await voucher();
    await expect(withScope(id, "collect_geofence_status = 'gia_mao'")).rejects.toThrow(/record GPS once/);
    await expect(withScope(id, `collect_lat = ${LAT}`)).rejects.toThrow(/record GPS once/);
    await withScope(id, `collect_lat = ${LAT}, collect_lng = ${LNG}, collect_distance_m = 0, collect_geofence_status = 'ok'`);
    await expect(withScope(id, "collect_geofence_status = 'out_of_range'")).rejects.toThrow(/record GPS once/);
    await expect(withScope(id, "collect_distance_m = 5")).rejects.toThrow(/record GPS once/);
  });

  it("không mở cửa: phiếu canonical vẫn đóng băng như cũ; cửa không sót sau RPC", async () => {
    const id = await voucher();
    await expect(
      db.query("update public.income_expenses set collect_geofence_status = 'ok' where id = $1", [id]),
    ).rejects.toThrow(/is frozen \(update rejected\)/);
    expect(await count("select 1 from app_private.ie_flex_writer_xids")).toBe(0);
  });
});

describe("migration", () => {
  it("chạy lại định nghĩa hiện tại vẫn ghi được vị trí phiếu cũ", async () => {
    await expect(db.exec(thanHamSong("public.record_payment_gps").sql)).resolves.toBeDefined();
    const id = await voucher();
    await asUser(ME);
    expect((await record(id, LAT, LNG)).action).toBeDefined();
    expect((await gps(id)).collect_geofence_status).toBe("ok");
  });
});
