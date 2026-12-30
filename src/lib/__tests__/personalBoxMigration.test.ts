import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { thanHamSong } from "../../../scripts/lib/than-ham-song.mjs";

const db = new PGlite();
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const item = uid(100);
const path = `${uid(1)}/${item}/anh.png`;
const login = (n: number) => db.exec(`SET ROLE authenticated; SET test.uid = '${uid(n)}'`);
const list = () => db.query("SELECT personal_box_items_v1() AS box").then(r => r.rows[0]);
const files = () => db.query("SELECT name FROM storage.objects").then(r => r.rows);
const migration = (name: string) => readFileSync(`supabase/migrations/${name}.sql`, "utf8");

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
    CREATE SCHEMA app_private; CREATE SCHEMA auth; CREATE SCHEMA storage;
    GRANT USAGE ON SCHEMA app_private,auth,storage TO authenticated,anon;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    INSERT INTO auth.users VALUES ${Array.from({ length: 10 }, (_, i) => `('${uid(i + 1)}')`).join(",")};
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid()='${uid(3)}' $$;
    CREATE FUNCTION app_private.ie_actor_is_company_owner_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $2='${uid(2)}' $$;
    CREATE TABLE public.organizations(id uuid PRIMARY KEY, status text, is_demo boolean);
    INSERT INTO public.organizations VALUES ('${uid(20)}','ACTIVE',false), ('${uid(21)}','ACTIVE',true),
      ('${uid(22)}','SUSPENDED',false), ('${uid(23)}','ACTIVE',false);
    CREATE TABLE public.organization_memberships(organization_id uuid,user_id uuid,status text,valid_from timestamptz,valid_to timestamptz);
    INSERT INTO public.organization_memberships VALUES
      ('${uid(20)}','${uid(1)}','ACTIVE',now(),NULL), ('${uid(20)}','${uid(2)}','ACTIVE',now(),NULL),
      ('${uid(21)}','${uid(4)}','ACTIVE',now(),NULL), ('${uid(20)}','${uid(5)}','SUSPENDED',now(),NULL),
      ('${uid(20)}','${uid(6)}','ACTIVE',NULL,now()), ('${uid(20)}','${uid(7)}','ACTIVE',now()+interval '1 day',NULL),
      ('${uid(22)}','${uid(8)}','ACTIVE',NULL,NULL), ('${uid(23)}','${uid(9)}','ACTIVE',NULL,NULL);
    CREATE TABLE storage.buckets(id text PRIMARY KEY, name text, public boolean, file_size_limit bigint);
    CREATE TABLE storage.objects(bucket_id text, name text, metadata jsonb);
    CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql AS $$ SELECT string_to_array($1, '/') $$;
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT SELECT,INSERT,DELETE ON storage.objects TO authenticated;
    CREATE POLICY admin_all ON storage.objects FOR ALL TO authenticated USING (public.is_super_admin());
    ${thanHamSong("app_private.org_active_member_v1").sql};
  `);
  await db.exec(migration("20261222152352_luu_tru_ca_nhan_chia_se"));
  await login(1);
  await expect(list()).rejects.toMatchObject({ code: "42501" });
  await db.exec("RESET ROLE");
  const sql = migration("20261230080704_luu_tru_tung_tai_khoan");
  await db.exec(sql);
  await db.exec(sql);
  await db.exec(`${thanHamSong("app_private.personal_box_can_use_v1").sql};`);
}, 30000);
afterAll(async () => { await db.close(); });

describe("Kho riêng theo tài khoản", () => {
  it("thành viên lưu được tệp, các nick khác kể cả chủ và quản trị không đọc, ghi đè, chia sẻ hay xoá hộ", async () => {
    await login(1);
    await db.exec(`INSERT INTO storage.objects VALUES ('personal-box','${path}','{"size":7,"mimetype":"image/png"}');
      SELECT personal_box_add_v1('${item}', 'riêng', '[{"path":"${path}","name":"anh.png"}]')`);
    for (const other of [2, 3, 9]) {
      await login(other);
      expect(await list()).toEqual({ box: { items: [], total: 0 } });
      expect(await files()).toEqual([]);
      await expect(db.exec(`INSERT INTO storage.objects VALUES ('personal-box','${path}.txt','{}')`)).rejects.toMatchObject({ code: "42501" });
      await expect(db.exec(`SELECT personal_box_share_v1('${item}', 1)`)).rejects.toMatchObject({ code: "42501" });
      await expect(db.exec(`SELECT personal_box_add_v1('${item}', 'khác')`)).rejects.toMatchObject({ code: "42501" });
      await db.exec(`DELETE FROM storage.objects WHERE name='${path}'; SELECT personal_box_delete_v1('${item}')`);
    }
    await login(1);
    expect(await list()).toMatchObject({ box: { total: 1, items: [{ body: "riêng", files: [{ path }] }] } });
    expect(await files()).toEqual([{ name: path }]);
    await db.exec(`DELETE FROM storage.objects WHERE name='${path}'; SELECT personal_box_delete_v1('${item}')`);
    expect(await files()).toEqual([]);
    expect(await list()).toEqual({ box: { items: [], total: 0 } });
  });

  it.each([4, 5, 6, 7, 8, 10])("chặn DEMO, thành viên hoặc công ty không hiệu lực và nick ngoài công ty (%i)", async n => {
    await login(n);
    await expect(list()).rejects.toMatchObject({ code: "42501" });
    await expect(db.exec(`INSERT INTO storage.objects VALUES ('personal-box','${uid(n)}/x/a.png','{}')`)).rejects.toMatchObject({ code: "42501" });
  });

  it("khách không đăng nhập không được dùng kho riêng", async () => {
    await db.exec("SET ROLE anon; SET test.uid = ''");
    await expect(list()).rejects.toMatchObject({ code: "42501" });
    await expect(db.exec("SELECT app_private.personal_box_can_use_v1()")).rejects.toMatchObject({ code: "42501" });
  });
});
