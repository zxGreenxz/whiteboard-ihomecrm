// Hợp đồng của hai migration «tuyến và quyền nhanh hơn», «Zalo hỏi quyền theo nick»: nhanh hơn, KHÔNG đổi ai thấy gì.
//   1. v5_route_candidates: thân mới = thân cũ, chỉ thêm chữ MATERIALIZED ở bước classified.
//   2. Sáu hàm được ghim kế hoạch dùng chung; migration SAU định nghĩa lại mà quên ghim thì đỏ (chỉ chậm lại, không ai báo).
//   3. Luật đọc Zalo theo nick, luật loại thu chi / loại việc, ie_form_rooms: chạy migration thật trên PGlite, từng vai
//      thấy đúng những dòng như trước. Hàm quyền dùng chung (can_access_*…) thay bằng bảng tra, vì migration không đổi chúng.
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MOI = 'supabase/migrations/20261223024715_tuyen_va_quyen_nhanh_hon.sql';
const MOI_ZALO = 'supabase/migrations/20261223024727_zalo_hoi_quyen_theo_nick.sql';
const TUYEN_CU = 'supabase/migrations/20261218224742_hom_nay_gia_han_chuan_bi_phong_cham_ngay.sql';
const PHONG_CU = 'supabase/migrations/20260801090000_ie_form_lists_org_isolation.sql';
const ZALO_CU = 'supabase/migrations/20261218163344_hom_nay_ai_va_phan_cong_zalo.sql';
const THANH_VIEN = 'supabase/migrations/20261218092724_lich_ngay_lam_va_cai_dat_cong_ty.sql';
const CHU_CONG_TY = 'supabase/migrations/20260827140000_chu_cong_ty_doi_co_kqkd_phieu_bo_coc.sql';
const doc = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const SQL_MOI = [doc(MOI), doc(MOI_ZALO)];

/** Câu CREATE đầu tiên của hàm trong tệp, kể cả thân. */
function trichHam(file: string, dau: string): string {
  const s = doc(file);
  const i = s.indexOf(`CREATE OR REPLACE FUNCTION ${dau}`);
  if (i < 0) throw new Error(`Không thấy ${dau} trong ${file}`);
  const nhan = /AS (\$\w*\$)/.exec(s.slice(i))![1];
  const than = s.indexOf(nhan, i) + nhan.length;
  return s.slice(i, s.indexOf(nhan, than) + nhan.length) + ';';
}
const than = (cau: string) => /AS (\$\w*\$)([\s\S]*)\1;$/.exec(cau)![2];

const GHIM = [
  'public.v5_route_candidates', 'public.staff_day_team_v1', 'app_private.authorized_scope_v3',
  'app_private.can_v3', 'app_private.has_any_scope_v3', 'app_private.duty_can_view_v1',
];

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [CTY, CTY_KHAC] = [id(1), id(2)];
const NGUOI = { chu: id(10), quanLyDuocGiao: id(11), quanLyKhac: id(12), tamNghi: id(13), hetHan: id(14), nguoiNgoai: id(15) };
const VAI: Array<[string, string | null]> = [...Object.entries(NGUOI), ['chua_dang_nhap', null]];
const [NICK_GIAO, NICK_THUONG, NICK_GIAO_TAM_NGHI, NICK_CTY_KHAC] = [20, 21, 22, 23].map(id);

let db: PGlite;

const DUNG = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth; CREATE SCHEMA app_private; GRANT USAGE ON SCHEMA auth, app_private, public TO authenticated, anon, service_role;
SET check_function_bodies = off;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE TABLE public.organizations (id uuid PRIMARY KEY);
CREATE TABLE public.organization_memberships (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, user_id uuid, status text, valid_from timestamptz, valid_to timestamptz);
CREATE TABLE public.organization_roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, name text, system_key text, status text);
CREATE TABLE public.role_bindings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, membership_id uuid, role_id uuid, valid_from timestamptz, valid_to timestamptz);
CREATE TABLE app_private.work_ai_accounts (account uuid PRIMARY KEY, org uuid NOT NULL, manager uuid NOT NULL);
CREATE TABLE public.zalo_accounts (id uuid PRIMARY KEY, organization_id uuid);
CREATE TABLE public.zalo_conversations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, account_id uuid);
CREATE TABLE public.zalo_messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, account_id uuid);
CREATE TABLE public.income_expense_types (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, is_restricted boolean NOT NULL);
CREATE TABLE public.job_types (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
CREATE TABLE public.buildings (id uuid PRIMARY KEY, organization_id uuid, user_id uuid, deleted_at timestamptz);
CREATE TABLE public.rooms (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), building_id uuid, name text, created_at timestamptz DEFAULT now(), deleted_at timestamptz);
-- Bảng tra thay cho các hàm quyền dùng chung.
CREATE TABLE public.tra_quyen (nguoi uuid, viec text, doi_tuong uuid);
GRANT SELECT ON public.tra_quyen TO authenticated;
CREATE FUNCTION public.co(p_viec text, p_doi uuid DEFAULT NULL) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT EXISTS (SELECT 1 FROM public.tra_quyen t WHERE t.nguoi = auth.uid() AND t.viec = p_viec AND t.doi_tuong IS NOT DISTINCT FROM p_doi) $$;
CREATE FUNCTION public.can_access_org_entity(e text, a text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT public.co(e || '.' || a) $$;
CREATE FUNCTION public.can_view_restricted_ie() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT public.co('xem_kin') $$;
CREATE FUNCTION public.can_create_restricted_ie() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT public.co('tao_kin') $$;
CREATE FUNCTION public.can_access_building(b uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT public.co('toa', b) $$;
CREATE FUNCTION public.ie_all_buildings_scope(b uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT public.co('moi_toa', b) $$;
CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT public.co('super') $$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT public.co('admin') $$;
CREATE FUNCTION public.sandbox_org_ids() RETURNS uuid[] LANGUAGE sql STABLE AS $$ SELECT ARRAY['${CTY_KHAC}'::uuid] $$;
CREATE FUNCTION public.demo_user_ids() RETURNS uuid[] LANGUAGE sql STABLE AS $$ SELECT ARRAY['${NGUOI.nguoiNgoai}'::uuid] $$;
-- Hàm chỉ bị ghim cấu hình, không đổi thân.
CREATE FUNCTION public.staff_day_team_v1(date, uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'pg_catalog, public, app_private' AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION app_private.authorized_scope_v3(text, uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE FUNCTION app_private.can_v3(text, uuid, uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE FUNCTION app_private.has_any_scope_v3(text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE FUNCTION app_private.duty_can_view_v1(uuid, uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
`;

const luatCu = () => doc(ZALO_CU).match(/CREATE POLICY work_ai_(?:account|conversation|message)_scope[\s\S]*?;/g)!.join('\n');

const GIEO = `
INSERT INTO public.organizations VALUES ('${CTY}'), ('${CTY_KHAC}');
INSERT INTO public.organization_memberships (organization_id, user_id, status, valid_to) VALUES
  ('${CTY}', '${NGUOI.chu}', 'ACTIVE', NULL), ('${CTY}', '${NGUOI.quanLyDuocGiao}', 'ACTIVE', NULL), ('${CTY}', '${NGUOI.quanLyKhac}', 'ACTIVE', NULL),
  ('${CTY}', '${NGUOI.tamNghi}', 'SUSPENDED', NULL), ('${CTY}', '${NGUOI.hetHan}', 'ACTIVE', now() - interval '1 day'), ('${CTY_KHAC}', '${NGUOI.nguoiNgoai}', 'ACTIVE', NULL);
INSERT INTO public.organization_roles (organization_id, name, system_key, status) VALUES ('${CTY}', 'Chủ công ty', NULL, 'ACTIVE');
INSERT INTO public.role_bindings (organization_id, membership_id, role_id)
  SELECT '${CTY}', m.id, r.id FROM public.organization_memberships m, public.organization_roles r WHERE m.user_id = '${NGUOI.chu}';
INSERT INTO public.zalo_accounts VALUES ('${NICK_GIAO}', '${CTY}'), ('${NICK_THUONG}', '${CTY}'), ('${NICK_GIAO_TAM_NGHI}', '${CTY}'), ('${NICK_CTY_KHAC}', '${CTY_KHAC}');
INSERT INTO app_private.work_ai_accounts VALUES ('${NICK_GIAO}', '${CTY}', '${NGUOI.quanLyDuocGiao}'), ('${NICK_GIAO_TAM_NGHI}', '${CTY}', '${NGUOI.tamNghi}');
INSERT INTO public.zalo_conversations (organization_id, account_id) SELECT a.organization_id, a.id FROM public.zalo_accounts a, generate_series(1, 3);
INSERT INTO public.zalo_messages (organization_id, account_id) SELECT a.organization_id, a.id FROM public.zalo_accounts a, generate_series(1, 5);
INSERT INTO public.zalo_messages (organization_id, account_id) VALUES ('${CTY}', NULL);
INSERT INTO public.income_expense_types (user_id, is_restricted) VALUES ('${NGUOI.chu}', false), ('${NGUOI.chu}', true), ('${NGUOI.quanLyKhac}', true);
INSERT INTO public.job_types (user_id) VALUES ('${NGUOI.chu}'), ('${NGUOI.quanLyKhac}');
INSERT INTO public.buildings VALUES ('${id(40)}', '${CTY}', '${NGUOI.chu}', NULL), ('${id(41)}', '${CTY}', '${NGUOI.chu}', now()), ('${id(42)}', '${CTY_KHAC}', '${NGUOI.nguoiNgoai}', NULL);
INSERT INTO public.rooms (building_id, name, deleted_at) SELECT b.id, 'P' || n, CASE WHEN n = 3 THEN now() END FROM public.buildings b, generate_series(1, 3) n;
INSERT INTO public.tra_quyen VALUES
  ('${NGUOI.chu}', 'categories.view', NULL), ('${NGUOI.chu}', 'task_types.view', NULL), ('${NGUOI.chu}', 'xem_kin', NULL), ('${NGUOI.chu}', 'super', NULL),
  ('${NGUOI.chu}', 'toa', '${id(40)}'), ('${NGUOI.chu}', 'toa', '${id(41)}'), ('${NGUOI.chu}', 'toa', '${id(42)}'),
  ('${NGUOI.quanLyDuocGiao}', 'categories.view', NULL), ('${NGUOI.quanLyDuocGiao}', 'moi_toa', '${id(40)}'), ('${NGUOI.quanLyDuocGiao}', 'admin', NULL), ('${NGUOI.quanLyDuocGiao}', 'toa', '${id(42)}'),
  ('${NGUOI.quanLyKhac}', 'categories.view', NULL), ('${NGUOI.quanLyKhac}', 'task_types.view', NULL), ('${NGUOI.quanLyKhac}', 'tao_kin', NULL), ('${NGUOI.quanLyKhac}', 'toa', '${id(41)}');
`;

const DOC: Record<string, string> = {
  nick: 'SELECT id FROM public.zalo_accounts ORDER BY id',
  hoiThoai: 'SELECT id FROM public.zalo_conversations ORDER BY id',
  tin: 'SELECT id FROM public.zalo_messages ORDER BY id',
  loaiThuChi: 'SELECT id FROM public.income_expense_types ORDER BY id',
  loaiViec: 'SELECT id FROM public.job_types ORDER BY id',
  moiPhong: 'SELECT id FROM public.ie_form_rooms() ORDER BY id',
  phongToa1: `SELECT id FROM public.ie_form_rooms('${id(40)}') ORDER BY id`,
  phongToaDaXoa: `SELECT id FROM public.ie_form_rooms('${id(41)}') ORDER BY id`,
};

async function aiThayGi(): Promise<Record<string, Record<string, string[]>>> {
  const kq: Record<string, Record<string, string[]>> = {};
  for (const [ten, uid] of VAI) {
    await db.exec(`BEGIN; SELECT set_config('request.jwt.claim.sub', '${uid ?? ''}', true); SET LOCAL ROLE authenticated;`);
    kq[ten] = {};
    for (const [viec, sql] of Object.entries(DOC)) kq[ten][viec] = (await db.query<{ id: string }>(sql)).rows.map(r => r.id);
    await db.exec('ROLLBACK');
  }
  return kq;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(DUNG);
  await db.exec(trichHam(THANH_VIEN, 'app_private.org_active_member_v1('));
  await db.exec(trichHam(CHU_CONG_TY, 'app_private.ie_actor_is_company_owner_v1('));
  await db.exec(trichHam(ZALO_CU, 'app_private.work_ai_can_read_v1('));
  await db.exec(`GRANT EXECUTE ON FUNCTION app_private.work_ai_can_read_v1(uuid, uuid) TO authenticated;`);
  await db.exec(trichHam(TUYEN_CU, 'public.v5_route_candidates('));
  await db.exec('REVOKE ALL ON FUNCTION public.v5_route_candidates(uuid) FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.v5_route_candidates(uuid) TO service_role;');
  await db.exec(trichHam(PHONG_CU, 'public.ie_form_rooms('));
  await db.exec('REVOKE ALL ON FUNCTION public.ie_form_rooms(uuid) FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.ie_form_rooms(uuid) TO authenticated;');
  for (const b of ['zalo_accounts', 'zalo_conversations', 'zalo_messages', 'income_expense_types', 'job_types']) {
    await db.exec(`ALTER TABLE public.${b} ENABLE ROW LEVEL SECURITY; GRANT SELECT ON public.${b} TO authenticated;`);
  }
  for (const b of ['zalo_accounts', 'zalo_conversations', 'zalo_messages']) await db.exec(`CREATE POLICY mo_${b} ON public.${b} FOR SELECT USING (true);`);
  await db.exec(luatCu());
  await db.exec(`
    CREATE POLICY income_expense_types_restricted_select ON public.income_expense_types AS RESTRICTIVE FOR SELECT TO authenticated USING (((is_restricted = false) OR (user_id = auth.uid()) OR public.can_view_restricted_ie() OR public.can_create_restricted_ie()));
    CREATE POLICY income_expense_types_select_rbac ON public.income_expense_types FOR SELECT USING (public.can_access_org_entity('categories'::text, 'view'::text));
    CREATE POLICY job_types_select_rbac ON public.job_types FOR SELECT USING (public.can_access_org_entity('task_types'::text, 'view'::text));`);
  await db.exec(GIEO);
}, 60_000);
afterAll(async () => { await db?.close(); });

describe('quyền và tuyến nhanh hơn', () => {
  it('tuyến kiểm tra: thân mới chỉ thêm chữ MATERIALIZED', () => {
    const cu = than(trichHam(TUYEN_CU, 'public.v5_route_candidates('));
    const moi = than(trichHam(MOI, 'public.v5_route_candidates('));
    expect(cu.split('), classified AS (')).toHaveLength(2);
    expect(moi).toBe(cu.replace('), classified AS (', '), classified AS MATERIALIZED ('));
  });

  it('migration sau này định nghĩa lại hàm đã ghim thì phải ghim lại', () => {
    const cac = readdirSync('supabase/migrations').filter(f => f.endsWith('.sql') && `supabase/migrations/${f}` >= MOI).sort();
    for (const ham of GHIM) {
      let ghim = false;
      for (const f of cac) {
        const s = doc(`supabase/migrations/${f}`).replace(/--[^\n]*/g, '');
        const ten = ham.replace('.', '\\.');
        const tao = [...s.matchAll(new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${ten}\\s*\\([\\s\\S]*?\\bAS\\s+\\$`, 'gi'))].at(-1);
        if (tao) ghim = /plan_cache_mode\s*(?:TO|=)\s*'?force_generic_plan/i.test(tao[0]);
        if (new RegExp(`ALTER\\s+FUNCTION\\s+${ten}\\s*\\([^;]*SET\\s+plan_cache_mode\\s*(?:TO|=)\\s*'?force_generic_plan`, 'i').test(s)) ghim = true;
      }
      expect(ghim, ham).toBe(true);
    }
  });

  it('chạy migration hai lần trên PGlite: mỗi vai thấy đúng những dòng như trước', async () => {
    const truoc = await aiThayGi();
    // Dữ liệu gieo phải phân biệt được: có người thấy, có người không.
    expect(truoc.chu.hoiThoai).toHaveLength(12);
    expect(truoc.quanLyDuocGiao.hoiThoai).toHaveLength(9);
    expect(truoc.quanLyKhac.hoiThoai).toHaveLength(6);
    expect(truoc.tamNghi.hoiThoai).toHaveLength(6);
    expect(truoc.quanLyKhac.loaiThuChi).toHaveLength(3);
    expect(truoc.quanLyDuocGiao.loaiThuChi).toHaveLength(1);
    expect(truoc.quanLyDuocGiao.loaiViec).toHaveLength(0);
    expect(truoc.chu.moiPhong).toHaveLength(4);
    expect(truoc.quanLyDuocGiao.moiPhong).toHaveLength(2);

    for (let lan = 1; lan <= 2; lan++) {
      for (const sql of SQL_MOI) await db.exec(sql);
      expect(await aiThayGi(), `lượt ${lan}`).toEqual(truoc);
    }

    const { rows } = await db.query<{ ten: string; ghim: boolean }>(`SELECT p.oid::regprocedure::text ten,
      COALESCE('plan_cache_mode=force_generic_plan' = ANY (p.proconfig), false) ghim FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname || '.' || p.proname = ANY ($1)`, [GHIM]);
    expect(rows).toHaveLength(GHIM.length);
    expect(rows.filter(r => !r.ghim)).toEqual([]);
  }, 60_000);

  it('giao thêm nick sau khi áp: người khác mất quyền xem ngay, chủ và người được giao vẫn thấy', async () => {
    await db.exec(`INSERT INTO app_private.work_ai_accounts VALUES ('${NICK_THUONG}', '${CTY}', '${NGUOI.quanLyKhac}')`);
    const sau = await aiThayGi();
    expect(sau.chu.nick).toContain(NICK_THUONG);
    expect(sau.quanLyKhac.nick).toContain(NICK_THUONG);
    expect(sau.quanLyDuocGiao.nick).not.toContain(NICK_THUONG);
    expect(sau.chua_dang_nhap.nick).toEqual([NICK_CTY_KHAC]);
    await db.exec(`DELETE FROM app_private.work_ai_accounts WHERE account = '${NICK_THUONG}'`);
  });
});
