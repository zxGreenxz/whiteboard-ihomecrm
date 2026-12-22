import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bangMoChoKhach } from "../../../scripts/check-realtime-surface.mjs";
import { SQL_REALTIME } from "../../../scripts/generate-realtime-surface.mjs";
import { ID, apChuoiThanhVien, docMigration, maLoi, md5Than, taoDbThongBao, trichHam, voiVai } from "./fixtures/notificationPipelineDb";

/**
 * Migration 20261222113210: năm lỗ hổng tới hạn 31/12/2026 và miễn trừ của sổ thu chi cá nhân.
 *
 * Chạy thật trên PostgreSQL nhúng, migration hai lượt. Thân hàm bị vá lấy từ file nguồn; chính migration đối chiếu md5 của chúng với
 * bản đang chạy trên production, nên nền lệch production thì beforeAll đỏ.
 */
const M = "supabase/migrations/";
const sql = docMigration(`${M}20261222113210_va_lo_hong_den_han_31_12.sql`);
const sqlTrong = sql.replace(/^(BEGIN|COMMIT);$/gm, "");
/** Mọi bảng đang phát trên production. Test mở cả danh sách cho anon, như database dựng lại từ đầu. */
const BANG_PHAT = Object.entries<{ published: boolean }>(JSON.parse(readFileSync("contracts/surfaces/realtime-surface.json", "utf8")).tables)
  .filter(([, b]) => b.published).map(([ten]) => ten);
const DS = BANG_PHAT.map((b) => `public.${b}`).join(", ");
const { org, orgKhac, chu, nhanVien, nguoiNgoai, toa, toaKhac } = ID;
const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CD = u(700), CD_KHAC = u(701), QL = u(702), THANG_A = u(710), THANG_B = u(711);
const HAM_ZALO = "app_private.zalo_canh_gac_bao_v1(uuid,text,text,text,text,text)";
const HAM_DONG_HO = ["public.get_meter_reading_stats(uuid,text)", "public.get_meters_without_readings(uuid,uuid,uuid,text,text)"];

let db: PGlite;
const mot = async <T>(q: string, p: unknown[] = []) => (await db.query<T>(q, p)).rows[0];
const dem = async (q: string, p: unknown[] = []) => Number((await mot<{ n: number }>(`SELECT count(*)::int n FROM ${q}`, p)).n);
/** Mỗi ca chạy trong giao dịch riêng rồi lùi, nên không ca nào phụ thuộc ca khác. */
const rieng = (chay: () => Promise<void>) => async () => {
  await db.exec("BEGIN");
  try { await chay(); } finally { await db.exec("ROLLBACK"); }
};

beforeAll(async () => {
  db = await taoDbThongBao();
  await apChuoiThanhVien(db);
  const x5 = docMigration(`${M}20261115113532_so_tong_loi_nhuan_bat.sql`);
  await db.exec(`
    CREATE OR REPLACE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
      SELECT EXISTS (SELECT 1 FROM public.super_admins WHERE user_id = auth.uid()) $$;
    CREATE FUNCTION app_private.ie_actor_is_company_owner_v1(uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $2 = '${chu}'::uuid $$;
    CREATE TABLE app_private.goi_drain(luc timestamptz DEFAULT clock_timestamp());
    CREATE FUNCTION app_private.dispatch_lifecycle_reminders_v1() RETURNS bigint LANGUAGE plpgsql AS $$ BEGIN
      IF current_setting('test.drain_hong', true) = 'on' THEN RAISE EXCEPTION 'thiếu cấu hình' USING ERRCODE = '55000'; END IF;
      INSERT INTO app_private.goi_drain DEFAULT VALUES; RETURN 77; END $$;

    ${BANG_PHAT.map((b) => `CREATE TABLE IF NOT EXISTS public.${b}(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid);`).join("\n    ")}
    GRANT SELECT ON ${DS} TO anon, authenticated;
    CREATE PUBLICATION supabase_realtime FOR TABLE ${DS};
    CREATE FUNCTION public.get_meter_reading_stats(uuid, text) RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM public.meter_readings $$;
    CREATE FUNCTION public.get_meters_without_readings(uuid, uuid, uuid, text, text) RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM public.meters $$;
    GRANT EXECUTE ON FUNCTION ${HAM_DONG_HO.join(", ")} TO anon, authenticated, service_role;

    -- Policy thật của push_subscriptions (đọc từ TEST 22/12/2026).
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.push_subscriptions TO authenticated;
    ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
    CREATE POLICY push_subscriptions_select_own ON public.push_subscriptions FOR SELECT USING (auth.uid() = user_id);
    CREATE POLICY push_subscriptions_delete_own ON public.push_subscriptions FOR DELETE USING (auth.uid() = user_id);
    CREATE POLICY push_subscriptions_org_boundary ON public.push_subscriptions AS RESTRICTIVE
      USING ((SELECT public.is_super_admin()) OR organization_id IN (SELECT unnest(public.my_org_ids())))
      WITH CHECK ((SELECT public.is_super_admin()) OR organization_id IN (SELECT unnest(public.my_org_ids())));

    CREATE TABLE public.shareholders(id uuid PRIMARY KEY, organization_id uuid, auth_user_id uuid, name text, created_at timestamptz DEFAULT now(), deleted_at timestamptz);
    CREATE TABLE public.profit_managers(id uuid PRIMARY KEY, auth_user_id uuid, deleted_at timestamptz);
    CREATE TABLE public.profit_monthly(id uuid PRIMARY KEY, organization_id uuid, building_id uuid, period_month date, status text DEFAULT 'LOCKED',
      computed_profit numeric DEFAULT 100, adjusted_profit numeric DEFAULT 100, management_salary numeric DEFAULT 0, shareholder_percent_total numeric DEFAULT 100,
      shareholder_allocated_amount numeric DEFAULT 100, unallocated_profit numeric DEFAULT 0, unallocated_disposition text, is_stale boolean DEFAULT false, locked_at timestamptz);
    CREATE TABLE public.profit_allocations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, profit_monthly_id uuid, shareholder_id uuid, percent numeric, amount numeric);
    CREATE TABLE public.profit_manager_allocations(organization_id uuid, profit_monthly_id uuid, manager_id uuid);
    CREATE TABLE public.building_shareholders(organization_id uuid, building_id uuid, shareholder_id uuid, percent numeric);
    ALTER TABLE public.income_expenses ADD COLUMN type text, ADD COLUMN name text, ADD COLUMN voucher_date date, ADD COLUMN shareholder_id uuid;
    CREATE FUNCTION public.current_shareholder_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
      SELECT id FROM public.shareholders WHERE auth_user_id = auth.uid() AND deleted_at IS NULL LIMIT 1 $$;
    CREATE FUNCTION public.current_profit_manager_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
      SELECT id FROM public.profit_managers WHERE auth_user_id = auth.uid() AND deleted_at IS NULL LIMIT 1 $$;
    CREATE FUNCTION public.get_my_share_buildings() RETURNS TABLE(id uuid, name text) LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT b.id, b.name FROM public.buildings b $$;
    CREATE FUNCTION public.copilot_org_scope_buildings_v1(text, uuid) RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT coalesce(array_agg(b.id), '{}') FROM public.buildings b WHERE b.organization_id = $2 AND (SELECT s.org_wide FROM app_private.authorized_scope_v3($1, $2) s) $$;
    GRANT SELECT ON public.shareholders, public.profit_monthly, public.profit_allocations, public.building_shareholders TO authenticated;
    ALTER TABLE public.profit_monthly ENABLE ROW LEVEL SECURITY; ALTER TABLE public.profit_allocations ENABLE ROW LEVEL SECURITY; ALTER TABLE public.building_shareholders ENABLE ROW LEVEL SECURITY;
    CREATE POLICY profit_alloc_self_select ON public.profit_allocations FOR SELECT TO authenticated USING (false);
    CREATE POLICY bldg_sh_self_select ON public.building_shareholders FOR SELECT TO authenticated USING (false);
    CREATE POLICY profit_monthly_self_select ON public.profit_monthly FOR SELECT TO authenticated USING (false);

    CREATE TABLE app_private.org_boundary_exemptions(table_name text PRIMARY KEY, reason text NOT NULL, decided_by text NOT NULL, expires_at date NOT NULL, replacement_policy text);
    INSERT INTO app_private.org_boundary_exemptions VALUES ('personal_transactions', 'cũ', 'cũ', '2027-01-05', 'personal_txn_own: user_id = auth.uid()'), ('bang_khac', 'x', 'x', '2027-01-05', null);
    CREATE TABLE public.personal_transactions(id uuid, user_id uuid, organization_id uuid);
    ALTER TABLE public.personal_transactions ENABLE ROW LEVEL SECURITY;
    CREATE POLICY personal_txn_own ON public.personal_transactions USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

    INSERT INTO public.shareholders VALUES ('${CD}', '${org}', '${nhanVien}', 'Cổ đông Tôi'), ('${CD_KHAC}', '${org}', null, 'Cổ đông Khác');
    INSERT INTO public.profit_managers VALUES ('${QL}', '${nguoiNgoai}');
    INSERT INTO public.organization_memberships(organization_id, user_id, status) VALUES ('${org}', '${nguoiNgoai}', 'ACTIVE');
    INSERT INTO public.profit_monthly(id, organization_id, building_id, period_month) VALUES ('${THANG_A}', '${org}', '${toa}', '2026-10-01'), ('${THANG_B}', '${org}', '${toaKhac}', '2026-10-01');
    INSERT INTO public.profit_allocations(organization_id, profit_monthly_id, shareholder_id, percent, amount) VALUES
      ('${org}', '${THANG_A}', '${CD}', 30, 30), ('${org}', '${THANG_B}', '${CD}', 40, 40), ('${org}', '${THANG_A}', '${CD_KHAC}', 70, 70);
    INSERT INTO public.profit_manager_allocations VALUES ('${org}', '${THANG_B}', '${QL}');
  `);
  for (const [file, ten] of [
    ["20261115024231_quyen_loi_nhuan_bo_ngoai_le_da_thu_hoi", "app_private.profit_viewer_can_v1"],
    ["20261018020250_hermes_w2b_finance_shared_fixes_v1", "public.finance_my_scope_v1"],
    ["20261018020050_hermes_w2b_finance_shared_v1", "public.profit_my_share_v1"],
    ["20260903050215_copilot_read_rpc_hardening_v2", "public.copilot_shareholder_profit_v1"],
  ]) await db.exec(trichHam(`${M}${file}.sql`, ten));
  await db.exec(x5.slice(x5.indexOf("ALTER POLICY profit_alloc_self_select"), x5.indexOf("DO $x5_sau$")));
  await db.exec(sql);
  await db.exec(sql);
}, 60000);
afterAll(async () => { await db?.close(); });

describe("Cổ đông thiếu quyền xem tỷ lệ hoặc số của toà", () => {
  const cap = async (uid: string, ...khoa: string[]) => {
    await db.query("DELETE FROM public.test_permissions WHERE user_id = $1 AND permission LIKE '%profit%'", [uid]);
    for (const k of ["reports_finance.profit_distribution", "shareholder_profit.view", ...khoa.map((x) => `shareholder_profit.${x}`)])
      await db.query("INSERT INTO public.test_permissions VALUES ($1, $2, null, $3, true)", [uid, org, k]);
  };
  type TroLy = { tong_hop: { so_toa: number } | null; theo_toa: { toa_nha: string }[]; theo_co_dong: { co_dong: string; so_tien: number; so_toa: number }[] };
  const troLy = (uid: string) => voiVai(db, "authenticated", uid, async () =>
    (await mot<{ v: TroLy }>("SELECT public.copilot_shareholder_profit_v1($1) v", [org])).v);
  const phanToi = (uid: string) => voiVai(db, "authenticated", uid, async () =>
    (await mot<{ v: { shareholder: object | null; allocations: { amount: number; building_name: string | null }[] } }>("SELECT public.profit_my_share_v1($1) v", [org])).v);
  /** Mã lỗi khi gọi hàm; điểm lưu giữ cho giao dịch của ca còn dùng được sau lời từ chối. */
  const tuChoi = (uid: string, ham: string) => voiVai(db, "authenticated", uid, async () => {
    await db.exec("SAVEPOINT s");
    const ma = await maLoi(db.query(`SELECT public.${ham}($1)`, [org]));
    await db.exec("ROLLBACK TO s");
    return ma;
  });
  const rls = (uid: string) => voiVai(db, "authenticated", uid, async () => [await dem("public.profit_allocations"), await dem("public.profit_monthly")]);

  it("thiếu quyền tỷ lệ thì từ chối thẳng, không trả danh sách rỗng", rieng(async () => {
    await cap(nhanVien);
    expect(await rls(nhanVien)).toEqual([0, 0]);
    expect(await tuChoi(nhanVien, "profit_my_share_v1")).toBe("42501");
    expect(await tuChoi(nhanVien, "copilot_shareholder_profit_v1")).toBe("42501");
  }));

  it("có quyền tỷ lệ, thiếu quyền số toà: thấy phần của mình, không thấy số của toà", rieng(async () => {
    await cap(nhanVien, "view_percent");
    expect(await rls(nhanVien)).toEqual([2, 0]);
    expect((await phanToi(nhanVien)).allocations.map((x) => x.building_name)).toEqual([null, null]);
    expect(await troLy(nhanVien)).toMatchObject({ tong_hop: null, theo_toa: [], theo_co_dong: [{ co_dong: "Cổ đông Tôi", so_tien: 70, so_toa: 2 }] });
  }));

  it("đủ hai quyền: thấy đúng những gì màn hình cho thấy, không thấy cổ đông khác", rieng(async () => {
    await cap(nhanVien, "view_percent", "view_building_totals");
    expect(await rls(nhanVien)).toEqual([2, 2]);
    expect((await phanToi(nhanVien)).allocations).toHaveLength(2);
    const v = await troLy(nhanVien);
    expect(v.tong_hop?.so_toa).toBe(2);
    expect(v.theo_toa).toHaveLength(2);
    expect(v.theo_co_dong.map((x) => x.co_dong)).toEqual(["Cổ đông Tôi"]);
  }));

  it("quyền số toà không thay được quyền tỷ lệ", rieng(async () => {
    await cap(nhanVien, "view_building_totals");
    expect(await tuChoi(nhanVien, "copilot_shareholder_profit_v1")).toBe("42501");
  }));

  it("quản lý lợi nhuận vẫn xem toà mình quản lý; vừa là cổ đông thiếu quyền tỷ lệ thì không lộ phần chia", rieng(async () => {
    await cap(nguoiNgoai);
    expect(await troLy(nguoiNgoai)).toMatchObject({ tong_hop: { so_toa: 1 }, theo_toa: [{ toa_nha: "Toà 2" }], theo_co_dong: [] });
    await db.query("UPDATE public.shareholders SET auth_user_id = $1 WHERE id = $2", [nguoiNgoai, CD]);
    expect(await troLy(nguoiNgoai)).toMatchObject({ tong_hop: { so_toa: 1 }, theo_toa: [{ toa_nha: "Toà 2" }], theo_co_dong: [] });
  }));

  it("người quản lý cổ đông và super admin không bị ảnh hưởng", rieng(async () => {
    await cap(chu, "lock");
    const v = await troLy(chu);
    expect([v.tong_hop?.so_toa, v.theo_toa.length, v.theo_co_dong.length]).toEqual([2, 2, 2]);
    await cap(nhanVien);
    await db.query("INSERT INTO public.super_admins VALUES ($1)", [nhanVien]);
    expect((await phanToi(nhanVien)).shareholder).toMatchObject({ name: "Cổ đông Tôi" });
  }));

  it("người không phải cổ đông vẫn nghe «không phải cổ đông», không nghe lỗi quyền", rieng(async () => {
    await cap(chu);
    expect(await phanToi(chu)).toEqual({ shareholder: null, allocations: [], payouts: [] });
  }));
});

describe("Thiết bị của người đã rời công ty", () => {
  const thay = (uid: string) => voiVai(db, "authenticated", uid, () => dem("public.push_subscriptions"));
  const baoTri = async () => (await mot<{ v: { devices_moved: number } }>("SELECT public.notification_maintenance_v1() v")).v.devices_moved;
  const thietBi = (uid: string, congTy: string | null, ten: string) =>
    db.query("INSERT INTO public.push_subscriptions(user_id, organization_id, endpoint) VALUES ($1, $2, $3)", [uid, congTy, ten]);
  const dau = async (ten: string) => (await mot<{ o: string | null }>("SELECT organization_id o FROM public.push_subscriptions WHERE endpoint = $1", [ten])).o;

  it("chủ máy thấy lại và tự gỡ được máy của mình", rieng(async () => {
    await thietBi(nhanVien, orgKhac, "cu");
    expect(await thay(nhanVien)).toBe(0);
    expect(await baoTri()).toBe(1);
    expect([await dau("cu"), await thay(nhanVien)]).toEqual([org, 1]);
    await voiVai(db, "authenticated", nhanVien, () => db.exec("DELETE FROM public.push_subscriptions"));
    expect(await dem("public.push_subscriptions")).toBe(0);
  }));

  it("chạy lại không đổi gì; không đụng máy đúng công ty, người không còn công ty nào và super admin", rieng(async () => {
    await db.query("UPDATE public.organization_memberships SET status = 'REVOKED' WHERE user_id = $1", [nguoiNgoai]);
    await db.query("INSERT INTO public.super_admins VALUES ($1)", [nhanVien]);
    await thietBi(chu, orgKhac, "dung");
    await thietBi(nguoiNgoai, org, "het_cong_ty");
    await thietBi(nhanVien, orgKhac, "super_admin");
    expect(await baoTri()).toBe(0);
    expect([await dau("dung"), await dau("het_cong_ty"), await dau("super_admin")]).toEqual([orgKhac, org, orgKhac]);
    await db.exec("DELETE FROM public.super_admins");
    expect([await baoTri(), await baoTri()]).toEqual([1, 0]);
  }));
});

describe("Cảnh báo worker Zalo", () => {
  type KetQua = { so_nguoi: number; request_ids: number[]; loi_jwt: string | null };
  const bao = async () => (await mot<{ v: KetQua }>("SELECT app_private.zalo_canh_gac_bao_v1($1, 'Zalo mất kết nối', 'Tài khoản A', 'k', 'MAT_KET_NOI', 't') v", [org])).v;
  const hang = async () => (await db.query<{ s: string }>("SELECT push_state s FROM public.notifications WHERE metadata->>'v5' = 'zalo_canh_gac'")).rows.map((r) => r.s);
  const layHang = () => db.query("SELECT user_id, title, body, url FROM app_private.notify_claim_push_batch_v2(100)");
  const khongGioYen = () => db.query("INSERT INTO app_private.notification_org_config(organization_id, quiet_start, quiet_end) VALUES ($1, 0, 0)", [org]);

  it("vào hàng đợi chung, gọi gửi ngay một lần và hàng đợi lấy đúng nội dung", rieng(async () => {
    await khongGioYen();
    await db.query("INSERT INTO public.push_subscriptions(user_id, organization_id, endpoint) VALUES ($1, $2, 'may')", [chu, org]);
    expect(await bao()).toEqual({ so_nguoi: 1, request_ids: [77], loi_jwt: null });
    expect([await hang(), await dem("app_private.goi_drain")]).toEqual([["QUEUED"], 1]);
    expect((await layHang()).rows).toEqual([{ user_id: chu, title: "Zalo mất kết nối", body: "Tài khoản A", url: "/chat-zalo" }]);
  }));

  it("gọi gửi hỏng thì tin vẫn nằm trong hàng cho lượt sau và lý do được trả về", rieng(async () => {
    await db.exec("SET LOCAL test.drain_hong = 'on'");
    expect(await bao()).toEqual({ so_nguoi: 1, request_ids: [], loi_jwt: "55000: thiếu cấu hình" });
    expect(await hang()).toEqual(["QUEUED"]);
  }));

  it("người đã tắt loại này: vẫn có chuông, không xếp hàng, không gọi gửi", rieng(async () => {
    await db.query("INSERT INTO public.notification_preferences(user_id, organization_id, event_key, in_app, push) VALUES ($1, $2, 'ZALO', true, false)", [chu, org]);
    expect(await bao()).toEqual({ so_nguoi: 1, request_ids: [], loi_jwt: null });
    expect([await hang(), await dem("app_private.goi_drain")]).toEqual([["SKIPPED"], 0]);
  }));

  it("không vai nào ngoài chủ database gọi được", async () => {
    for (const vai of ["anon", "authenticated", "service_role"])
      expect((await mot<{ q: boolean }>("SELECT has_function_privilege($1, $2, 'EXECUTE') q", [vai, HAM_ZALO])).q, vai).toBe(false);
  });
});

describe("Khách chưa đăng nhập và realtime", () => {
  const docDuoc = async (vai: string) => (await db.query<{ t: string }>(
    `SELECT c.relname t FROM pg_publication_tables p JOIN pg_class c ON c.oid = format('%I.%I', p.schemaname, p.tablename)::regclass
      WHERE p.pubname = 'supabase_realtime' AND has_table_privilege($1, c.oid, 'SELECT')`, [vai])).rows.length;
  /** Hỏi bằng đúng câu SQL và cách đọc của gate check-realtime-surface. */
  const gateThay = async () => bangMoChoKhach((await db.query(SQL_REALTIME)).rows);

  it("không đọc được bảng nào đang phát; người đăng nhập đọc như cũ", async () => {
    expect(BANG_PHAT.length).toBeGreaterThan(20);
    expect([await docDuoc("anon"), await docDuoc("authenticated")]).toEqual([0, BANG_PHAT.length]);
    expect(await gateThay()).toEqual([]);
    for (const ham of HAM_DONG_HO) {
      const q = await mot<object>("SELECT has_function_privilege('anon', $1, 'EXECUTE') anon, has_function_privilege('authenticated', $1, 'EXECUTE') a, has_function_privilege('service_role', $1, 'EXECUTE') s", [ham]);
      expect(q, ham).toEqual({ anon: false, a: true, s: true });
    }
  });

  it("bảng mở một cột cho khách cũng bị đóng; bảng mở cho mọi vai (PUBLIC) thì cả migration lùi", rieng(async () => {
    await db.exec("CREATE TABLE public.bang_sot(id uuid, ten text); GRANT SELECT (ten) ON public.bang_sot TO anon; ALTER PUBLICATION supabase_realtime ADD TABLE public.bang_sot");
    expect(await gateThay()).toEqual(["bang_sot"]);
    await db.exec(sqlTrong);
    expect((await mot<{ q: boolean }>("SELECT has_any_column_privilege('anon', 'public.bang_sot', 'SELECT') q")).q).toBe(false);
    await db.exec("GRANT SELECT ON public.bang_sot TO PUBLIC");
    await expect(db.exec(sqlTrong)).rejects.toThrow(/bang_sot/);
  }));
});

describe("Miễn trừ của sổ thu chi cá nhân", () => {
  it("gia hạn đúng một dòng, giữ policy thay thế", async () => {
    const r = await db.query<{ t: string; h: string; p: string | null }>("SELECT table_name t, expires_at::text h, replacement_policy p FROM app_private.org_boundary_exemptions ORDER BY 1");
    expect(r.rows).toEqual([{ t: "bang_khac", h: "2027-01-05", p: null }, { t: "personal_transactions", h: "2027-12-31", p: "personal_txn_own: user_id = auth.uid()" }]);
  });

  it.each([
    ["policy bị nới", "ALTER POLICY personal_txn_own ON public.personal_transactions USING (true)"],
    ["thêm policy cho xem", "CREATE POLICY them ON public.personal_transactions FOR SELECT USING (true)"],
    ["tắt RLS", "ALTER TABLE public.personal_transactions DISABLE ROW LEVEL SECURITY"],
  ])("%s thì không gia hạn", (_ten, doi) => rieng(async () => {
    await db.exec(doi);
    await expect(db.exec(sqlTrong)).rejects.toThrow(/không gia hạn/);
  })());
});

describe("Thân hàm lạ", () => {
  it.each([
    ["public.profit_my_share_v1(uuid,uuid[])"], ["public.finance_my_scope_v1(uuid,text)"], ["public.copilot_shareholder_profit_v1(uuid,text,integer)"],
    ["public.notification_maintenance_v1()"], [HAM_ZALO],
  ])("%s bị sửa ngoài migration thì dừng, không đè", (ham) => rieng(async () => {
    const { d } = await mot<{ d: string }>("SELECT pg_get_functiondef($1::regprocedure) d", [ham]);
    await db.exec(d.replace(/\bBEGIN\b/, "BEGIN\n  -- bản vá của người khác"));
    const truoc = await md5Than(db, ham);
    await db.exec("SAVEPOINT s");
    await expect(db.exec(sqlTrong)).rejects.toThrow(/không phải bản đã đo/);
    await db.exec("ROLLBACK TO s");
    expect(await md5Than(db, ham)).toBe(truoc);
  })());
});
