// @vitest-environment node
// Ghi người thao tác ở hợp đồng, phòng, khách (supabase/migrations/20261218092103_ghi_nguoi_thao_tac_hd_phong_khach.sql).
// ie_actor_is_company_owner_v1 là định nghĩa CUỐI CÙNG trong các migration đứng trước file này (khuôn liveBeforeFix;
// md5 đã so khớp production 18/12/2026). auth.uid() chép đúng cách Supabase đọc JWT (claim.sub hoặc claims->>'sub').
// contracts / rooms / customers là bản giả tối thiểu (id, organization_id, vài cột): bài này kiểm trigger, quyền đọc
// và tính chỉ-thêm; chồng trigger thật đã kiểm ở scripts/tests/test-staff-activity-live.sql trên TEST.
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const db = new PGlite();
const read = (path: string) => readFileSync(path, "utf8").replace(/\r/g, "");
const MIG_DIR = "supabase/migrations";
const FILE = "20261218092103_ghi_nguoi_thao_tac_hd_phong_khach.sql";
const migration = read(join(MIG_DIR, FILE));
const BEFORE_FIX = readdirSync(MIG_DIR)
  .filter((f) => f.endsWith(".sql") && f < FILE)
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

const ORG = "1a000000-0000-4000-8000-000000000001";
const ORG2 = "1a000000-0000-4000-8000-000000000002";
const SANDBOX = "1a000000-0000-4000-8000-0000000000cc";
const OWNER = "1b000000-0000-4000-8000-000000000001"; // vai Chủ công ty ORG
const A = "1b000000-0000-4000-8000-000000000002"; // quản lý ORG
const B = "1b000000-0000-4000-8000-000000000003"; // quản lý ORG
const OWNER2 = "1b000000-0000-4000-8000-000000000004"; // Chủ công ty ORG2
const ADMIN = "1b000000-0000-4000-8000-000000000005"; // super admin, thành viên ORG và SANDBOX

type Ev = { actor_id: string; table_name: string; row_id: string; op: string; indirect: boolean; organization_id: string };

/** Một request PostgREST: claims JWT cục bộ trong giao dịch, vai authenticated. uid null = cron/bot. */
async function request<T = unknown>(uid: string | null, sql: string, params: unknown[] = [], claims?: Record<string, unknown>) {
  return db.transaction(async (tx) => {
    if (uid || claims) {
      await tx.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify(claims ?? { sub: uid, role: "authenticated" }),
      ]);
      await tx.query("set local role authenticated");
    }
    return (await tx.query<T>(sql, params)).rows;
  });
}
async function events(where = "true", params: unknown[] = []) {
  const { rows } = await db.query<Ev>(
    `select actor_id, table_name, row_id, op, indirect, organization_id from public.staff_activity_events where ${where} order by id`,
    params,
  );
  return rows;
}
async function count(where = "true", params: unknown[] = []) {
  return (await events(where, params)).length;
}
async function newContract(uid: string | null, org = ORG, room: string | null = null) {
  const rows = await request<{ id: string }>(
    uid,
    "insert into public.contracts(organization_id, room_id, status) values ($1, $2, 'ACTIVE') returning id",
    [org, room],
  );
  return rows[0].id;
}

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema app_private; create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
    grant usage on schema auth to anon, authenticated, service_role;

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
      as $$ select array['${SANDBOX}'::uuid] $$;
    grant execute on function public.is_super_admin(), public.sandbox_org_ids() to authenticated;
    ${liveBeforeFix("app_private.ie_actor_is_company_owner_v1")}

    create table public.rooms(id uuid primary key default gen_random_uuid(), organization_id uuid, status text,
      updated_at timestamptz default now());
    create table public.contracts(id uuid primary key default gen_random_uuid(), organization_id uuid, room_id uuid,
      status text, updated_at timestamptz default now());
    create table public.customers(id uuid primary key default gen_random_uuid(), organization_id uuid, full_name text,
      updated_at timestamptz default now());
    grant select, insert, update on public.rooms, public.contracts, public.customers to authenticated;
    -- Giống trigger_update_room_status: lưu hợp đồng làm đổi trạng thái phòng (dòng phòng đổi do trigger).
    create function public.fake_room_status_on_contract() returns trigger language plpgsql security definer as $$
    begin
      update public.rooms set status = 'RENTED' where id = new.room_id;
      return null;
    end $$;
    create trigger trigger_update_room_status after insert or update on public.contracts
      for each row execute function public.fake_room_status_on_contract();

    insert into public.organization_memberships(organization_id, user_id) values
      ('${ORG}', '${OWNER}'), ('${ORG}', '${A}'), ('${ORG}', '${B}'), ('${ORG2}', '${OWNER2}'),
      ('${ORG}', '${ADMIN}'), ('${SANDBOX}', '${ADMIN}');
    insert into public.organization_roles(id, organization_id, name, system_key) values
      ('1d000000-0000-4000-8000-000000000001', '${ORG}', 'Chủ công ty', null),
      ('1d000000-0000-4000-8000-000000000002', '${ORG2}', 'Chủ sở hữu', 'TENANT_OWNER');
    insert into public.role_bindings(organization_id, membership_id, role_id)
      select m.organization_id, m.id, case m.organization_id when '${ORG}' then '1d000000-0000-4000-8000-000000000001'::uuid
                                                         else '1d000000-0000-4000-8000-000000000002'::uuid end
        from public.organization_memberships m where m.user_id in ('${OWNER}', '${OWNER2}');
    insert into public.super_admins values ('${ADMIN}');
  `);
  await db.exec(migration);
}, 60_000);

afterAll(async () => {
  await db.close();
});

describe("trigger ghi dấu", () => {
  it("có JWT: thêm hợp đồng ghi đúng một dòng (người, bảng, mã dòng, INSERT); không ghi nội dung dòng", async () => {
    const id = await newContract(A);
    const ev = await events("row_id = $1", [id]);
    expect(ev).toEqual([
      { actor_id: A, table_name: "contracts", row_id: id, op: "INSERT", indirect: false, organization_id: ORG },
    ]);
    const { rows } = await db.query<{ c: string }>(
      "select string_agg(column_name, ',' order by ordinal_position) as c from information_schema.columns where table_name = 'staff_activity_events'",
    );
    expect(rows[0].c).toBe("id,organization_id,actor_id,table_name,row_id,op,indirect,occurred_at,minute_bucket");
  });

  it("không JWT (cron, bot, lane): không ghi gì", async () => {
    const before = await count();
    const id = await newContract(null);
    await request(null, "update public.contracts set status = 'ENDED' where id = $1", [id]);
    await request(null, "insert into public.customers(organization_id, full_name) values ($1, 'Khách QA')", [ORG]);
    expect(await count()).toBe(before);
  });

  it("JWT không có người (service_role) hoặc sub hỏng: thao tác gốc vẫn chạy, không ghi dấu", async () => {
    const before = await count();
    await db.transaction(async (tx) => {
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
      await tx.query("insert into public.rooms(organization_id, status) values ($1, 'AVAILABLE')", [ORG]);
    });
    const rows = await request<{ id: string }>(
      null,
      "insert into public.customers(organization_id, full_name) values ($1, 'Khách sub hỏng') returning id",
      [ORG],
      { sub: "khong-phai-uuid", role: "authenticated" },
    );
    expect(rows).toHaveLength(1);
    expect(await count()).toBe(before);
  });

  it("sửa cùng dòng nhiều lần trong một phút: một dòng; thêm rồi sửa trong phút giữ dòng INSERT", async () => {
    const id = await newContract(B);
    for (let i = 0; i < 5; i++) await request(B, "update public.contracts set status = $2 where id = $1", [id, `S${i}`]);
    expect((await events("row_id = $1 and actor_id = $2", [id, B])).map((e) => e.op)).toEqual(["INSERT"]);
    // Người khác sửa cùng dòng: dòng riêng của người đó.
    await request(A, "update public.contracts set status = 'X' where id = $1", [id]);
    expect((await events("row_id = $1", [id])).map((e) => [e.actor_id, e.op])).toEqual([
      [B, "INSERT"],
      [A, "UPDATE"],
    ]);
  });

  it("phút đã qua không chặn phút này", async () => {
    const id = await newContract(null);
    await db.query(
      `insert into public.staff_activity_events(organization_id, actor_id, table_name, row_id, op, occurred_at, minute_bucket)
       values ($1, $2, 'contracts', $3, 'UPDATE', now() - interval '5 minutes', floor(extract(epoch from now() - interval '5 minutes') / 60)::bigint)`,
      [ORG, A, id],
    );
    await request(A, "update public.contracts set status = 'Y' where id = $1", [id]);
    expect(await count("row_id = $1 and actor_id = $2", [id, A])).toBe(2);
  });

  it("phòng, khách: ghi như hợp đồng; phòng đổi do trigger của hợp đồng có indirect = true", async () => {
    const [{ id: room }] = await request<{ id: string }>(
      A,
      "insert into public.rooms(organization_id, status) values ($1, 'AVAILABLE') returning id",
      [ORG],
    );
    const [{ id: cust }] = await request<{ id: string }>(
      A,
      "insert into public.customers(organization_id, full_name) values ($1, 'Khách QA') returning id",
      [ORG],
    );
    await request(A, "update public.customers set full_name = 'Khách QA 2' where id = $1", [cust]);
    expect(await events("row_id = $1", [cust])).toEqual([
      { actor_id: A, table_name: "customers", row_id: cust, op: "INSERT", indirect: false, organization_id: ORG },
    ]);
    // B tạo hợp đồng ở phòng này: phòng đổi trạng thái do trigger ⇒ dòng phòng của B có indirect = true.
    await newContract(B, ORG, room);
    expect(await events("row_id = $1 and actor_id = $2", [room, B])).toEqual([
      { actor_id: B, table_name: "rooms", row_id: room, op: "UPDATE", indirect: true, organization_id: ORG },
    ]);
  });

  it("dòng thiếu organization_id: thao tác gốc chạy, không ghi dấu", async () => {
    const before = await count();
    await request(A, "insert into public.customers(organization_id, full_name) values (null, 'Khách thiếu công ty')");
    expect(await count()).toBe(before);
  });

  it("lỗi bên trong trigger không chặn thao tác gốc", async () => {
    const id = await newContract(A);
    // Giả lập bảng dấu hỏng (ví dụ một migration sau thêm ràng buộc sai): mọi INSERT vào bảng dấu đều lỗi.
    await db.exec("alter table public.staff_activity_events add constraint qa_boom check (false) not valid");
    try {
      const before = await count();
      await request(B, "update public.contracts set status = 'SAU_LOI' where id = $1", [id]);
      const [{ id: cust }] = await request<{ id: string }>(
        B,
        "insert into public.customers(organization_id, full_name) values ($1, 'Khách lúc lỗi') returning id",
        [ORG],
      );
      expect(cust).toBeTruthy();
      const { rows } = await db.query<{ status: string }>("select status from public.contracts where id = $1", [id]);
      expect(rows[0].status).toBe("SAU_LOI");
      expect(await count()).toBe(before);
    } finally {
      await db.exec("alter table public.staff_activity_events drop constraint qa_boom");
    }
  });

  it("UPDATE không trúng dòng nào: không ghi, không lỗi", async () => {
    const before = await count();
    const rows = await request(A, "update public.contracts set status = 'X' where id = $1 returning id", [
      "1f000000-0000-4000-8000-0000000000ff",
    ]);
    expect(rows).toEqual([]);
    expect(await count()).toBe(before);
  });

  it("một câu lệnh sửa nhiều dòng: mỗi dòng một dấu; thêm-hoặc-sửa (upsert) ghi đúng thao tác", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(await newContract(null));
    await request(B, "update public.contracts set status = 'NHIEU' where id = any($1::uuid[])", [ids]);
    expect((await events("row_id = any($1::uuid[])", [ids])).map((e) => [e.actor_id, e.op])).toEqual([
      [B, "UPDATE"],
      [B, "UPDATE"],
      [B, "UPDATE"],
    ]);
    const fresh = "1f000000-0000-4000-8000-000000000001";
    const upsert = `insert into public.customers(id, organization_id, full_name) values ($1, $2, 'Khách upsert')
                    on conflict (id) do update set full_name = excluded.full_name`;
    await request(A, upsert, [fresh, ORG]);
    await request(B, upsert, [fresh, ORG]);
    expect((await events("row_id = $1", [fresh])).map((e) => [e.actor_id, e.op])).toEqual([
      [A, "INSERT"],
      [B, "UPDATE"],
    ]);
  });

  it("sửa 200 phòng trong một câu lệnh có JWT: cả câu chỉ một giao dịch con, không tràn 64", async () => {
    await db.exec(`insert into public.rooms(organization_id, status) select '${ORG}', 'GT' from generate_series(1, 200)`);
    const stat = await db.transaction(async (tx) => {
      await tx.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: A, role: "authenticated" }),
      ]);
      await tx.query("set local role authenticated");
      await tx.query("update public.rooms set status = 'GT2' where status = 'GT'");
      await tx.query("reset role");
      await tx.query("select pg_stat_clear_snapshot()");
      return (
        await tx.query<{ subxact_count: number; subxact_overflowed: boolean }>(
          `select s.subxact_count, s.subxact_overflowed
             from pg_stat_get_backend_idset() b, pg_stat_get_backend_subxact(b) s
            where pg_stat_get_backend_pid(b) = pg_backend_pid()`,
        )
      ).rows[0];
    });
    expect(await count("table_name = 'rooms' and actor_id = $1 and row_id in (select id from public.rooms where status = 'GT2')", [A])).toBe(200);
    expect(stat).toEqual({ subxact_count: 1, subxact_overflowed: false });
  });
});

describe("quyền đọc, chỉ thêm", () => {
  let mine: { a: string; b: string; owner2: string; sandbox: string };

  beforeAll(async () => {
    mine = {
      a: await newContract(A),
      b: await newContract(B),
      owner2: await newContract(OWNER2, ORG2),
      sandbox: await newContract(ADMIN, SANDBOX),
    };
  });

  it("quản lý chỉ đọc dòng của chính mình", async () => {
    const rows = await request<Ev>(A, "select actor_id, row_id from public.staff_activity_events");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.actor_id === A)).toBe(true);
    expect(rows.some((r) => r.row_id === mine.a)).toBe(true);
    expect(rows.some((r) => r.row_id === mine.b)).toBe(false);
  });

  it("Chủ công ty đọc mọi dòng của công ty mình, không đọc công ty khác", async () => {
    const rows = await request<Ev>(OWNER, "select actor_id, row_id, organization_id from public.staff_activity_events");
    expect(rows.every((r) => r.organization_id === ORG)).toBe(true);
    expect(rows.some((r) => r.row_id === mine.a)).toBe(true);
    expect(rows.some((r) => r.row_id === mine.b)).toBe(true);
    expect(rows.some((r) => r.row_id === mine.owner2)).toBe(false);
    const other = await request<Ev>(OWNER2, "select actor_id, row_id, organization_id from public.staff_activity_events");
    expect(other.length).toBeGreaterThan(0);
    expect(other.every((r) => r.organization_id === ORG2)).toBe(true);
  });

  it("super admin thành viên: đọc công ty của mình, không thấy sandbox kể cả dòng tự làm", async () => {
    const rows = await request<Ev>(ADMIN, "select row_id, organization_id from public.staff_activity_events");
    expect(rows.some((r) => r.row_id === mine.b)).toBe(true);
    expect(rows.some((r) => r.organization_id === ORG2)).toBe(false);
    expect(rows.some((r) => r.row_id === mine.sandbox)).toBe(false);
    expect(await count("row_id = $1", [mine.sandbox])).toBe(1);
  });

  it("không ai thêm, sửa, xoá trực tiếp; anon không đọc", async () => {
    for (const sql of [
      `insert into public.staff_activity_events(organization_id, actor_id, table_name, row_id, op, minute_bucket)
         values ('${ORG}', '${A}', 'contracts', '${mine.a}', 'UPDATE', 1)`,
      "update public.staff_activity_events set op = 'INSERT'",
      "delete from public.staff_activity_events",
    ]) {
      await expect(request(OWNER, sql)).rejects.toMatchObject({ code: "42501" });
    }
    await expect(
      db.transaction(async (tx) => {
        await tx.query("set local role anon");
        await tx.query("select 1 from public.staff_activity_events");
      }),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      db.transaction(async (tx) => {
        await tx.query("set local role service_role");
        await tx.query("delete from public.staff_activity_events");
      }),
    ).rejects.toMatchObject({ code: "42501" });
    // Kể cả chủ bảng: trigger chỉ-thêm chặn.
    await expect(db.query("delete from public.staff_activity_events")).rejects.toMatchObject({ code: "55000" });
    await expect(db.query("update public.staff_activity_events set op = 'INSERT'")).rejects.toMatchObject({ code: "55000" });
    await expect(db.query("truncate public.staff_activity_events")).rejects.toMatchObject({ code: "55000" });
  });
});

describe("đường ghi hàng loạt", () => {
  it("cập nhật 5.000 phòng: không JWT không ghi dấu; có JWT ghi đúng 5.000 dòng; in thời gian để so", async () => {
    await db.exec(`
      insert into public.rooms(organization_id, status)
        select '${ORG}', 'AVAILABLE' from generate_series(1, 5000)`);
    const timeUpdate = async (uid: string | null, status: string) => {
      const t0 = performance.now();
      await request(uid, "update public.rooms set status = $1 where status <> 'RENTED'", [status]);
      return Math.round(performance.now() - t0);
    };
    await timeUpdate(null, "S0"); // lượt nóng, bỏ
    const before = await count();
    const noJwtWithTrigger = await timeUpdate(null, "S1");
    expect(await count()).toBe(before);
    // Tắt trigger (DISABLE) vẫn để PostgreSQL chép bảng chuyển tiếp ⇒ phải DROP mới đo được mốc không trigger.
    await db.exec("drop trigger zz_staff_activity_upd on public.rooms");
    const noTrigger = await timeUpdate(null, "S2");
    await db.exec(migration); // chạy lại migration dựng lại trigger thiếu
    const withJwt = await timeUpdate(A, "S3");
    const n = await count("table_name = 'rooms' and actor_id = $1 and op = 'UPDATE'", [A]);
    expect(n).toBeGreaterThanOrEqual(5000);
    console.log(
      `[staff_activity] UPDATE ~5.000 phòng: không trigger ${noTrigger} ms · có trigger, không JWT ${noJwtWithTrigger} ms · có JWT (ghi dấu) ${withJwt} ms`,
    );
  }, 60_000);
});

describe("migration", () => {
  it("chạy lượt hai không lỗi, đủ sáu trigger mức câu lệnh có bảng chuyển tiếp, dấu cũ còn nguyên", async () => {
    const before = await count();
    await expect(db.exec(migration)).resolves.toBeDefined();
    const { rows } = await db.query<{ tbl: string; tgname: string; per_row: boolean; newtable: string | null }>(
      `select tgrelid::regclass::text as tbl, tgname, (tgtype & 1) = 1 as per_row, tgnewtable as newtable
         from pg_trigger where tgname like 'zz_staff_activity%' and not tgisinternal order by 1, 2`,
    );
    expect(rows).toEqual(
      ["contracts", "customers", "rooms"].flatMap((t) =>
        ["zz_staff_activity_ins", "zz_staff_activity_upd"].map((g) => ({
          tbl: t,
          tgname: g,
          per_row: false,
          newtable: "staff_activity_new_rows",
        })),
      ),
    );
    expect(await count()).toBe(before);
    const id = await newContract(A);
    expect(await count("row_id = $1", [id])).toBe(1);
  });

  it("bảng phân vùng hoặc bảng con kế thừa: migration dừng 55000 trước khi tạo gì", async () => {
    const other = new PGlite();
    try {
      await other.exec(`
        create role anon; create role authenticated; create role service_role;
        create schema app_private; create schema auth;
        create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
        create function app_private.ie_actor_is_company_owner_v1(uuid, uuid) returns boolean language sql as $$ select false $$;
        create function public.is_super_admin() returns boolean language sql as $$ select false $$;
        create function public.sandbox_org_ids() returns uuid[] language sql as $$ select '{}'::uuid[] $$;
        create table public.organization_memberships(organization_id uuid, user_id uuid, status text);
        create table public.contracts(id uuid, organization_id uuid) partition by hash (id);
        create table public.rooms(id uuid primary key, organization_id uuid);
        create table public.customers(id uuid primary key, organization_id uuid);`);
      await expect(other.exec(migration)).rejects.toMatchObject({ code: "55000", message: expect.stringContaining("bang thuong") });
      await other.exec("rollback");
      // contracts thành bảng thường; customers thành bảng con kế thừa.
      await other.exec(`
        drop table public.contracts; create table public.contracts(id uuid primary key, organization_id uuid);
        drop table public.customers; create table public.customers_goc(id uuid, organization_id uuid);
        create table public.customers(id uuid primary key, organization_id uuid) inherits (public.customers_goc);`);
      await expect(other.exec(migration)).rejects.toMatchObject({ code: "55000", message: expect.stringContaining("bang thuong") });
      await other.exec("rollback");
      const { rows } = await other.query("select 1 from pg_class where relname = 'staff_activity_events'");
      expect(rows).toEqual([]);
    } finally {
      await other.close();
    }
    // Dựng thêm một PGlite và chạy migration hai lần: gate chạy song song đo được 5,6 s, quá mức 5 s mặc định.
  }, 30_000);
});
