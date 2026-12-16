// @vitest-environment node
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";

const db = new PGlite();
const id = (n: number) =>
  "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const [org, boss, staff, other, outsider] = [1, 2, 3, 4, 5].map(id);
const date = "2028-01-31";
const base = {
  op: "create",
  date,
  title: "Kiểm tra",
  freq: "monthly",
  step: 1,
  slot: 31,
  first_min: 480,
  times: 3,
  gap: 10,
  urgent: false,
};
const read = { op: "read", date };
const sql = readFileSync(
  "supabase/migrations/20261216070412_day_work_planner_v1.sql",
  "utf8",
);

async function call(actor: string, p: object, tenant = org) {
  await db.query("select set_config('test.actor',$1,false)", [actor]);
  const result = await db.query<{
    body: {
      ids: string[];
      items: { id: string; state: string; day: string; seq: number }[];
      confirmed: string | null;
      rules: unknown[];
    };
  }>("select public.day_work_v1($1,$2) body", [tenant, JSON.stringify(p)]);
  return result.rows[0].body;
}

beforeAll(async () => {
  await db.exec(`
    create table public.jobs(id int primary key,status text,completion_time timestamptz);
    insert into public.jobs values (1,'IN_PROGRESS',null),(2,'COMPLETED','2027-12-31 17:00:00Z');
    create table public.salary_attendance_day(id int primary key,status text);
    insert into public.salary_attendance_day values(1,'ticked');
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema app_private;
    create table public.organizations(id uuid primary key);
    insert into public.organizations values ('${org}');
    create table public.organization_memberships(organization_id uuid,user_id uuid,status text);
    insert into public.organization_memberships values ('${org}','${boss}','ACTIVE'), ('${org}','${staff}','ACTIVE'), ('${org}','${other}','ACTIVE'), ('${org}','${outsider}','INACTIVE');
    create function auth.uid() returns uuid language sql as $$select current_setting('test.actor')::uuid$$;
    create function public.is_super_admin() returns bool language sql as $$select false$$;
    create function public.sandbox_org_ids() returns uuid[] language sql as $$select '{}'::uuid[]$$;
    create function public.org_today_v1(uuid) returns date language sql as $$select current_setting('test.today')::date$$;
    create function app_private.ie_actor_is_company_owner_v1(uuid,uuid) returns bool language sql as $$select $1='${org}' and $2='${boss}'$$;
    create function app_private.staff_day_member_ids_v1(uuid,date) returns setof uuid language sql as $$select user_id from public.organization_memberships where organization_id=$1 and status='ACTIVE' and user_id<>'${boss}'$$;
    create function app_private.staff_day_user_v1(uuid) returns jsonb language sql as $$select jsonb_build_object('id',$1,'name','M')$$;
    set test.today='${date}';
    ${sql}
    ${sql}
    set role authenticated;
  `);
}, 30000);
afterAll(async () => {
  await db.close();
});

it("chặn sai tổ chức, ghi thẳng và tự giao cho đồng nghiệp", async () => {
  await expect(call(outsider, read)).rejects.toMatchObject({ code: "42501" });
  await expect(call(boss, read, id(6))).rejects.toMatchObject({
    code: "42501",
  });
  await expect(call(staff, { ...read, who: other })).rejects.toMatchObject({
    code: "42501",
  });
  await expect(
    db.exec("select * from app_private.day_plans"),
  ).rejects.toMatchObject({ code: "42501" });
  await expect(
    call(staff, { ...base, targets: [staff, other] }),
  ).rejects.toMatchObject({ code: "42501" });
  expect((await call(staff, read)).items).toHaveLength(0);
  await expect(call(staff, { op: "confirm", date })).rejects.toThrow(
    /required/,
  );
  await expect(call(staff, { ...base, first_min: 1430 })).rejects.toThrow();
});
it("báo kết quả là xong, chỉ người giao được trả lại đúng lần việc", async () => {
  const { ids } = await call(boss, { ...base, targets: [staff, other, staff] });
  expect(ids).toHaveLength(2);
  const { items } = await call(staff, read);
  expect(items).toHaveLength(1);
  const item = { id: items[0].id, date };
  for (const op of [
    "pause",
    "stop",
    "resume",
    "replace",
    "done",
    "approved",
    "cancelled",
  ])
    await expect(
      call(staff, { ...base, ...item, op, revision: 0 }),
    ).rejects.toThrow();
  await expect(
    call(other, { ...item, op: "reported", note: "x" }),
  ).rejects.toThrow();
  await expect(
    call(staff, { ...item, op: "reported", note: "Sớm" }),
  ).rejects.toThrow(/confirm_first/);
  await call(staff, { op: "confirm", date });
  await expect(call(staff, { ...item, op: "reported" })).rejects.toThrow();
  await call(staff, { ...item, op: "reported", note: "Xong" });
  await expect(
    call(staff, { ...item, op: "reported", note: "trùng" }),
  ).rejects.toMatchObject({ code: "PT409" });
  const seen = async () => (await call(boss, { ...read, who: staff })).items[0];
  expect((await seen()).state).toBe("reported");
  const sent = (await seen()).seq;
  const followUp = { ...item, op: "redo", seq: sent, note: "Bổ sung" };
  for (const actor of [staff, other])
    await expect(call(actor, followUp)).rejects.toMatchObject({
      code: "42501",
    });
  await expect(
    call(boss, { ...followUp, op: "approved" }),
  ).rejects.toMatchObject({ code: "42501" });
  await expect(call(boss, { ...followUp, note: "" })).rejects.toThrow(
    /note_required/,
  );
  await db.exec("set test.today='2028-02-01'");
  expect((await call(staff, { op: "read" })).items).toHaveLength(0);
  expect((await call(boss, { op: "read", who: staff })).items).toHaveLength(0);
  await call(boss, followUp);
  await expect(call(boss, followUp)).rejects.toMatchObject({ code: "PT409" });
  expect((await call(staff, { op: "read" })).items).toEqual([
    expect.objectContaining({
      state: "redo",
      id: item.id,
      day: date,
      note: "Bổ sung",
    }),
  ]);
  await db.exec("set test.today='2028-01-31'");
  await call(staff, {
    ...item,
    op: "reported",
    seq: (await seen()).seq,
    note: "Đã bổ sung",
  });
  expect(await seen()).toMatchObject({ state: "reported", note: "Đã bổ sung" });
  await expect(call(boss, followUp)).rejects.toMatchObject({ code: "PT409" });

  expect((await call(boss, { ...read, who: staff })).confirmed).toBeTruthy();
  await expect(call(staff, { op: "confirm", date })).rejects.toThrow();
  for (const day of ["2028-02-29", "2028-03-31"])
    expect((await call(staff, { ...read, date: day })).items).toHaveLength(1);
  expect(
    (await call(staff, { ...read, date: "2028-03-29" })).items,
  ).toHaveLength(0);
  await call(boss, { ...item, op: "pause", revision: 0 });
  expect(
    (await call(staff, { ...read, date: "2028-02-29" })).items,
  ).toHaveLength(0);
  await expect(
    call(boss, { ...item, op: "resume", revision: 0 }),
  ).rejects.toThrow();
  await call(boss, { ...item, op: "resume", revision: 1 });
  await call(boss, { ...item, op: "stop", revision: 2 });
  expect((await seen()).state).toBe("reported");
});
it("mỗi hai tuần đúng thứ, không làm trước, giữ tồn và lý do", async () => {
  const {
    ids: [plan],
  } = await call(staff, { ...base, freq: "weekly", slot: 3, step: 2 });
  const d = "2028-02-02";
  expect((await call(staff, { ...read, date: d })).items[0].id).toBe(plan);
  expect(
    (await call(staff, { ...read, date: "2028-02-09" })).items,
  ).toHaveLength(0);
  await expect(
    call(staff, { op: "done", id: plan, date: d }),
  ).rejects.toThrow();
  await db.exec("set test.today='2028-02-16'");
  await call(staff, { op: "blocked", id: plan, date: d, note: "Chờ khách" });
  const rows = (await call(staff, { op: "read" })).items;
  expect(rows).toHaveLength(2);
  expect(rows.find((x) => x.day === d)?.state).toBe("blocked");
});
it("chạy lại migration, báo xong và trả việc giữ nguyên phiếu cũ và ngày công", async () => {
  await db.exec("reset role");
  const jobs = await db.query(
    "select id,status,extract(epoch from completion_time)::bigint::text as epoch from public.jobs order by id",
  );
  expect(jobs.rows).toEqual([
    { id: 1, status: "IN_PROGRESS", epoch: null },
    {
      id: 2,
      status: "COMPLETED",
      epoch: String(Date.parse("2027-12-31T17:00:00Z") / 1000),
    },
  ]);
  expect(
    (await db.query("select * from public.salary_attendance_day")).rows,
  ).toEqual([{ id: 1, status: "ticked" }]);
});
