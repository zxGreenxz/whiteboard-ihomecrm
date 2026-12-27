import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Migration 20261222073537: không còn đường nào sinh dòng thiếu công ty ở 35 bảng.
 *
 * Chạy thật trên PostgreSQL nhúng, migration hai lượt. Các hàm có sẵn (_chung_building, trigger tên
 * chủ toà, autofill_org_strict) lấy từ bản CREATE cuối cùng trong thư mục migration, không chép lại.
 * Nền dựng giống database khôi phục từ đầu: roles chưa có ranh giới, sổ khai org_null_is_global chưa có.
 */
const DIR = join(process.cwd(), "supabase/migrations");
const sql = readFileSync(join(DIR, "20261222073537_chot_cong_ty_cac_bang_con_de_trong.sql"), "utf8");

/** Định nghĩa sống là lần CREATE cuối cùng, nên đọc từ file mới nhất ngược lên và dừng khi gặp. */
function hamSong(ten: string): string {
  const re = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${ten.replace(".", "\\.")}\\s*\\(`, "i");
  for (const f of readdirSync(DIR).filter((x) => x.endsWith(".sql")).sort().reverse()) {
    const s = readFileSync(join(DIR, f), "utf8");
    const tu = re.exec(s)?.index;
    if (tu === undefined) continue;
    const the = /\$\w*\$/.exec(s.slice(tu))!;
    const dong = s.indexOf(the[0], tu + the.index + the[0].length) + the[0].length;
    return s.slice(tu, s.indexOf(";", dong) + 1);
  }
  throw new Error(`Không tìm thấy định nghĩa ${ten}`);
}

const BANG = [...(/ds constant text\[\] := ARRAY\[([\s\S]*?)\]/.exec(sql)?.[1] ?? "").matchAll(/'(\w+)'/g)].map((m) => m[1]);
const COT: Record<string, string> = {
  buildings: ", type building_type, status building_status, province text, district text, ward text, is_virtual boolean NOT NULL DEFAULT false, deleted_at timestamptz, created_at timestamptz DEFAULT now()",
  cashbook_reconciliations: ", account_id uuid",
  building_utility_accounts: ", building_id uuid",
};

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [CTY_A, CTY_B, NV_A, HAI_CTY, NV_B, CHU_B, QUAN_TRI, SO_QUY] = [1, 2, 3, 4, 5, 6, 7, 8].map(id);
const db = new PGlite();

async function mot<T>(cau: string): Promise<T> {
  return (await db.query<{ x: T }>(cau)).rows[0]?.x;
}
async function maLoi(cau: string): Promise<string | null> {
  return db.exec(cau).then(() => null, (e: { code?: string }) => e.code ?? "khong-ma");
}
async function nhu<T>(nguoi: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`SELECT set_config('t.uid', '${nguoi}', false); SET ROLE authenticated`);
  return fn().finally(() => db.exec("RESET ROLE; SELECT set_config('t.uid', '', false)"));
}
const congTy = (bang: string, dong: string) => mot<string | null>(`SELECT organization_id AS x FROM public.${bang} WHERE id = '${dong}'`);
const nguoiDungTen = (cty: string) => mot<string | null>(`SELECT app_private.org_building_owner_v1('${cty}') AS x`);

beforeAll(async () => {
  const bien = "organization_id IS NULL OR (SELECT public.is_super_admin()) OR organization_id IN (SELECT unnest(public.my_org_ids()))";
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role; CREATE SCHEMA app_private;
    CREATE TYPE building_type AS ENUM ('APARTMENT'); CREATE TYPE building_status AS ENUM ('ACTIVE');
    CREATE TABLE public.organization_memberships (user_id uuid, organization_id uuid, status text);
    CREATE TABLE public.accounts (id uuid PRIMARY KEY, organization_id uuid);
    CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT current_setting('t.uid', true) IS NOT DISTINCT FROM '${QUAN_TRI}' $$;
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT array_agg(organization_id) FROM public.organization_memberships
       WHERE user_id = current_setting('t.uid')::uuid AND status = 'ACTIVE' $$;
    CREATE FUNCTION public.demo_user_ids() RETURNS uuid[] LANGUAGE sql STABLE AS $$ SELECT ARRAY['${NV_B}', '${CHU_B}']::uuid[] $$;
    CREATE FUNCTION public.set_organization_id_from_membership() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    ${["app_private.autofill_org_strict", "app_private.buildings_nguoi_dung_ten_theo_cong_ty_v1"].map(hamSong).join("\n")}
    ${BANG.map((t) => `CREATE TABLE public.${t} (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, user_id uuid, name text${COT[t] ?? ""});
      ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY;
      CREATE POLICY moi_nguoi ON public.${t} FOR ALL TO authenticated USING (true) WITH CHECK (true);
      CREATE POLICY ${t}_org_boundary ON public.${t} AS RESTRICTIVE FOR ALL TO authenticated USING (${bien}) WITH CHECK (${bien});`).join("\n")}
    DROP POLICY roles_org_boundary ON public.roles;
    ${hamSong("public._chung_building")}
    CREATE TRIGGER buildings_t1_nguoi_dung_ten_theo_cong_ty BEFORE INSERT ON public.buildings FOR EACH ROW EXECUTE FUNCTION app_private.buildings_nguoi_dung_ten_theo_cong_ty_v1();
    CREATE TRIGGER job_types_set_organization_id BEFORE INSERT ON public.job_types FOR EACH ROW EXECUTE FUNCTION public.set_organization_id_from_membership();
    CREATE TRIGGER trg_autofill_org_strict BEFORE INSERT ON public.building_utility_accounts FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict();
    GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO authenticated;
    INSERT INTO public.organization_memberships VALUES
      ('${NV_A}', '${CTY_A}', 'ACTIVE'), ('${NV_B}', '${CTY_B}', 'ACTIVE'), ('${CHU_B}', '${CTY_B}', 'ACTIVE'),
      ('${HAI_CTY}', '${CTY_B}', 'ACTIVE'), ('${HAI_CTY}', '${CTY_A}', 'ACTIVE');
    INSERT INTO public.accounts VALUES ('${SO_QUY}', '${CTY_B}');
  `);
  await db.exec(sql);
  await db.exec(sql);
}, 60000);

afterAll(() => db.close());

describe("35 bảng: không còn dòng thiếu công ty", () => {
  it("danh sách không rỗng, không trùng", () => {
    expect(BANG).toHaveLength(35);
    expect(new Set(BANG).size).toBe(35);
  });

  it.each(BANG)("%s: người một công ty thì tự điền, người hai công ty thì phải khai, chỉ công ty đó và super admin đọc được", async (t) => {
    const dong = id(100 + BANG.indexOf(t));
    const dem = () => mot<number>(`SELECT count(*)::int AS x FROM public.${t} WHERE id = '${dong}'`);
    await nhu(NV_A, () => db.exec(`INSERT INTO public.${t} (id, user_id) VALUES ('${dong}', '${NV_A}')`));
    expect(await congTy(t, dong)).toBe(CTY_A);
    expect(await nhu(HAI_CTY, () => maLoi(`INSERT INTO public.${t} (user_id) VALUES ('${HAI_CTY}')`))).toBe("23502");
    expect(await nhu(NV_B, dem)).toBe(0);
    expect(await nhu(QUAN_TRI, dem)).toBe(1);
    // Máy chủ cũng không gỡ được công ty của dòng đã có.
    expect(await maLoi(`UPDATE public.${t} SET organization_id = NULL WHERE id = '${dong}'`)).toBe("23502");
  });

  it("cả 35 bảng có ranh giới, không bảng nào còn nhánh để trống", async () => {
    const r = await db.query<{ tong: number; con: string | null }>(`SELECT count(*)::int AS tong,
        string_agg(polname, ',') FILTER (WHERE concat(pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid)) ILIKE '%IS NULL%') AS con
      FROM pg_policy WHERE polname LIKE '%_org_boundary' AND NOT polpermissive`);
    expect(r.rows).toEqual([{ tong: 35, con: null }]);
  });

  it("đối soát sổ quỹ lấy công ty của sổ, không lấy theo người lập", async () => {
    await db.exec(`INSERT INTO public.cashbook_reconciliations (id, user_id, account_id) VALUES ('${id(20)}', '${HAI_CTY}', '${SO_QUY}')`);
    expect(await congTy("cashbook_reconciliations", id(20))).toBe(CTY_B);
  });

  it("job_types bỏ trigger cũ, không còn hai trigger cùng điền công ty", async () => {
    expect(await mot<number>(`SELECT count(*)::int AS x FROM pg_trigger WHERE tgrelid = 'public.job_types'::regclass AND NOT tgisinternal`)).toBe(1);
    expect(await mot<string | null>(`SELECT to_regprocedure('public.set_organization_id_from_membership()')::text AS x`)).toBeNull();
  });
});

describe("toà ảo do _chung_building tạo khi nhân viên bàn giao tiền", () => {
  const taoToa = (dong: string, nguoi: string) =>
    db.exec(`INSERT INTO public.buildings (id, user_id, organization_id, name) VALUES ('${dong}', '${nguoi}', '${CTY_B}', 'Toà thật')`);
  const dungTen = (dong: string) => mot<string>(`SELECT user_id AS x FROM public.buildings WHERE id = '${dong}'`);

  it("gọi hai lần vẫn một toà, có công ty; công ty giữ đúng người đứng tên và toà mới vẫn theo người đó", async () => {
    await taoToa(id(30), CHU_B);
    const lan1 = await mot<string>(`SELECT public._chung_building('${NV_B}') AS x`);
    const lan2 = await mot<string>(`SELECT public._chung_building('${NV_B}') AS x`);
    expect(lan2).toBe(lan1);
    expect(await congTy("buildings", lan1)).toBe(CTY_B);
    expect(await dungTen(lan1)).toBe(NV_B);
    expect(await nguoiDungTen(CTY_B)).toBe(CHU_B);
    await nhu(NV_B, () => taoToa(id(31), NV_B));
    expect(await dungTen(id(31))).toBe(CHU_B);
  });

  it("người dùng không gọi thẳng được hàm tìm người đứng tên", async () => {
    expect(await mot<boolean>(`SELECT has_function_privilege('authenticated', 'app_private.org_building_owner_v1(uuid)', 'EXECUTE') AS x`)).toBe(false);
  });
});

it("năm bảng để trống có chủ ý được khai kèm số đo", async () => {
  const r = await db.query<{ table_name: string }>("SELECT table_name FROM app_private.org_null_is_global WHERE reason ~ 'Đo production 22/12/2026: \\d' ORDER BY 1");
  expect(r.rows.map((x) => x.table_name)).toEqual(["demo_reset_log", "demo_reset_tables", "profiles", "subscription_plans", "super_admins"]);
});
