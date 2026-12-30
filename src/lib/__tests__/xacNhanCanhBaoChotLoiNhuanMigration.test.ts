import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { thanHamSong } from "../../../scripts/lib/than-ham-song.mjs";

// Người 1: chốt được mọi nhà của công ty. 2: có quyền chốt nhưng chỉ xem nhà A. 3: thành viên không có quyền chốt.
// 4: chốt được ở công ty khác. 5: quản trị hệ thống. 6: quyền theo nhà chỉ có nhà A.
// 7: có quyền ở từng nhà nhưng không có quyền chốt của công ty, nên cũng không chốt được.
const db = new PGlite();
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = uid(20), OTHER = uid(21), A = uid(30), B = uid(31), VIRTUAL = uid(32), DELETED = uid(33), FOREIGN = uid(34);
const KY = "2026-12-01";
const login = (n: number) => db.exec(`RESET ROLE; SET test.uid='${uid(n)}'; SET ROLE authenticated`);
type Marks = { marks: { building_id: string; key: string; stamp: string; answer: string | null; by: string }[] };
const list = (org = ORG, ky = KY) => db.query<{ r: Marks }>("SELECT profit_close_marks_v1($1,$2) r", [org, ky]).then(x => x.rows[0].r.marks);
const item = (key: string, stamp = "aaaaaaaa", answer: string | null = "Giữ nguyên") => ({ key, stamp, title: "Chưa có phiếu " + key, answer });
const mark = (building: string, marks: unknown, { kept = true, org = ORG, ky = KY }: { kept?: boolean | null; org?: string; ky?: string } = {}) =>
  db.query<{ r: Marks }>("SELECT profit_close_mark_v1($1,$2,$3,$4,$5) r", [org, ky, building, kept, JSON.stringify(marks)])
    .then(x => x.rows[0].r.marks);
const rowsInTable = async () => {
  await db.exec("RESET ROLE");
  return (await db.query<{ n: number }>("SELECT count(*)::int n FROM app_private.profit_close_review_marks")).rows[0].n;
};

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
    CREATE SCHEMA app_private; CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA app_private,auth TO authenticated,anon;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text);
    INSERT INTO auth.users VALUES ${[1, 2, 3, 4, 5, 6, 7].map(n => `('${uid(n)}','nick${n}@example.test')`).join(",")};
    CREATE TABLE public.profiles(id uuid PRIMARY KEY, full_name text, email text);
    INSERT INTO public.profiles VALUES ('${uid(1)}','Người Một',NULL);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE TABLE public.organizations(id uuid PRIMARY KEY, status text);
    INSERT INTO public.organizations VALUES ('${ORG}','ACTIVE'),('${OTHER}','ACTIVE');
    CREATE TABLE public.organization_memberships(organization_id uuid,user_id uuid,status text,valid_from timestamptz,valid_to timestamptz);
    INSERT INTO public.organization_memberships VALUES
      ${[1, 2, 3, 5, 6, 7].map(n => `('${ORG}','${uid(n)}','ACTIVE','2020-01-01',NULL)`).join(",")},
      ('${OTHER}','${uid(4)}','ACTIVE','2020-01-01',NULL);
    CREATE TABLE public.buildings(id uuid PRIMARY KEY, organization_id uuid, is_virtual boolean, deleted_at timestamptz);
    INSERT INTO public.buildings VALUES ('${A}','${ORG}',false,NULL),('${B}','${ORG}',false,NULL),
      ('${VIRTUAL}','${ORG}',true,NULL),('${DELETED}','${ORG}',false,now()),('${FOREIGN}','${OTHER}',false,NULL);
    CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid()='${uid(5)}' $$;
    CREATE FUNCTION public.can_access_building(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT CASE auth.uid() WHEN '${uid(2)}' THEN $1='${A}' WHEN '${uid(4)}' THEN $1='${FOREIGN}' ELSE true END $$;
    CREATE FUNCTION public.authorize_v2(p_key text, p_org uuid, p_scope text, p_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT p_key='shareholder_profit.lock' AND CASE auth.uid()
        WHEN '${uid(1)}' THEN p_org='${ORG}' WHEN '${uid(2)}' THEN p_org='${ORG}' WHEN '${uid(4)}' THEN p_org='${OTHER}'
        WHEN '${uid(6)}' THEN p_org='${ORG}' AND (p_scope='ORGANIZATION' OR p_id='${A}') WHEN '${uid(7)}' THEN p_org='${ORG}' AND p_scope='BUILDING' ELSE false END $$;
    ${thanHamSong("public._profit_assert_authorized_v2").sql};
    ${thanHamSong("app_private.ie_actor_display_name_v1").sql};
  `);
  const sql = readFileSync("supabase/migrations/20261230115543_xac_nhan_canh_bao_chot_loi_nhuan.sql", "utf8");
  await db.exec(sql);
  await db.exec(sql);
}, 30000);
beforeEach(() => db.exec("RESET ROLE; TRUNCATE app_private.profit_close_review_marks"));
afterAll(() => db.close());

describe("Lưu xác nhận từng cảnh báo khi chốt lợi nhuận", () => {
  it("lưu người, câu trả lời và đọc lại đúng tháng", async () => {
    await login(1);
    expect(await mark(A, [item("fixed:tien_nha")])).toMatchObject([
      { building_id: A, key: "fixed:tien_nha", stamp: "aaaaaaaa", answer: "Giữ nguyên", by: "Người Một" }]);
    expect(await list()).toHaveLength(1);
    expect(await list(ORG, "2026-11-01")).toEqual([]);
  });

  it("bấm lặp không ghi thêm, số liệu đổi thì ghi dấu mới, mở lại thì hết giữ", async () => {
    await login(1);
    await mark(A, [item("rent")]);
    await mark(A, [item("rent")]);
    expect(await rowsInTable()).toBe(1);
    await login(1);
    expect(await mark(A, [item("rent", "bbbbbbbb")])).toMatchObject([{ stamp: "bbbbbbbb" }]);
    expect(await mark(A, [item("rent", "bbbbbbbb", null)], { kept: false })).toEqual([]);
    await mark(A, [item("rent", "bbbbbbbb", null)], { kept: false });
    expect(await list()).toEqual([]);
    expect(await rowsInTable()).toBe(3);
    await login(1);
    await mark(A, [item("chua-xac-nhan")], { kept: false });
    expect(await rowsInTable()).toBe(3);
  });

  it("nhiều mục một lần, chỉ trả về mục của nhà vừa bấm", async () => {
    await login(1);
    await mark(B, [item("debt")]);
    expect((await mark(A, [item("debt"), item("meter")])).map(m => [m.building_id, m.key])).toEqual([[A, "debt"], [A, "meter"]]);
    expect(await list()).toHaveLength(3);
  });

  it("chỉ thấy và chỉ ghi được nhà nằm trong phạm vi xem lẫn quyền chốt", async () => {
    await login(1);
    await mark(A, [item("rent")]);
    await mark(B, [item("rent")]);
    for (const n of [2, 6]) {
      await login(n);
      expect([...new Set((await list()).map(m => m.building_id))]).toEqual([A]);
      await expect(mark(B, [item("debt")])).rejects.toMatchObject({ code: "42501" });
      expect(await mark(A, [item("debt")])).toHaveLength(2);
    }
    await login(5);
    expect(await list()).toHaveLength(3);
  });

  it.each([3, 4, 7])("nick không có quyền chốt ở công ty này không đọc, không ghi (%i)", async n => {
    await login(n);
    await expect(list()).rejects.toMatchObject({ code: "42501" });
    await expect(mark(A, [item("rent")])).rejects.toMatchObject({ code: "42501" });
    expect(await rowsInTable()).toBe(0);
  });

  it("nhà ảo, nhà đã xoá, nhà công ty khác đều bị từ chối", async () => {
    await login(1);
    for (const building of [VIRTUAL, DELETED, FOREIGN]) {
      await expect(mark(building, [item("rent")])).rejects.toMatchObject({ code: "42501" });
    }
    await login(4);
    await expect(mark(A, [item("rent")], { org: OTHER })).rejects.toMatchObject({ code: "42501" });
  });

  it("từ chối kỳ sai, tháng chưa tới, danh sách rỗng, quá dài hoặc thiếu nội dung", async () => {
    await login(1);
    await expect(list(ORG, "2026-12-02")).rejects.toMatchObject({ code: "22023" });
    for (const [marks, opts] of [
      [[item("rent")], { ky: "2026-12-02" }], [[item("rent")], { ky: "2999-01-01" }], [[item("rent")], { kept: null }],
      [[], {}], [{}, {}], [Array.from({ length: 61 }, (_, i) => item("k" + i)), {}],
    ] as const) await expect(mark(A, marks, opts)).rejects.toMatchObject({ code: "22023" });
    for (const bad of [{ ...item("rent"), stamp: "khong-phai-hex" }, { ...item("rent"), key: "k".repeat(121) }]) {
      await expect(mark(A, [bad])).rejects.toMatchObject({ code: "23514" });
    }
    await expect(mark(A, [{ stamp: "aaaaaaaa", title: "x" }])).rejects.toMatchObject({ code: "23502" });
    expect(await rowsInTable()).toBe(0);
  });

  it("khách chưa đăng nhập không gọi được hàm, không ai đọc thẳng bảng", async () => {
    for (const [fn, args] of [["profit_close_marks_v1", "uuid,date"], ["profit_close_mark_v1", "uuid,date,uuid,boolean,jsonb"]]) {
      const { rows } = await db.query<{ anon: boolean; nick: boolean }>(
        "SELECT has_function_privilege('anon',$1,'EXECUTE') anon, has_function_privilege('authenticated',$1,'EXECUTE') nick", [`public.${fn}(${args})`]);
      expect(rows).toEqual([{ anon: false, nick: true }]);
    }
    await db.exec("SET test.uid=''; SET ROLE anon");
    await expect(list()).rejects.toMatchObject({ code: "42501" });
    await expect(mark(A, [item("rent")])).rejects.toMatchObject({ code: "42501" });
    await login(1);
    await expect(db.query("SELECT * FROM app_private.profit_close_review_marks")).rejects.toMatchObject({ code: "42501" });
    await expect(db.query("SELECT app_private.profit_close_marks_of_v1($1,$2,$3)", [ORG, KY, [A]])).rejects.toMatchObject({ code: "42501" });
  });
});
