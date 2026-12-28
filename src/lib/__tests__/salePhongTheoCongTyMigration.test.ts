import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { latestMigrationFunction } from '@/test/latestMigrationFunction';
// Ca «Phòng trống» đợt 3 đưa payload SQL thật qua đúng bộ đọc của trang công khai (zod + lớp chính sách theo giờ).
vi.mock('@/integrations/supabase/client', () => ({ supabase: { storage: { from: () => ({ getPublicUrl: (path: string) => ({ data: { publicUrl: path } }) }) } } }));
import { parseTimedRoomSaleRead, projectTimedRoomSaleRead } from '../publicSalePolicyExpiry';

// Mỗi ca dựng CSDL PGlite riêng mất 10–20 giây trên máy chậm.
vi.setConfig({ testTimeout: 120_000 });

// Sale phòng đợt 2 (20261125034429): link, cài đặt chung, «Phòng trống», bot Zalo và Hermes theo CÔNG TY; chuyển
// 45/3 TTT về đứng tên nick chủ; toà mới đứng tên người đứng tên chung của công ty; RPC quản link / lưu cài đặt có kiểm
// quyền và CAS; đóng ghi thẳng bảng link / cài đặt. Fixture dựng các bảng và hàm phụ thuộc tối thiểu (fact phòng là bản
// giản lược có thể đoán trước), chạy THÂN HÀNH VI của migration hai lượt; khối md5 tiền kiểm / hậu kiểm kiểm riêng.
const FILE = 'supabase/migrations/20261125034429_sale_phong_theo_cong_ty.sql';
const sql = readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');
const behaviourSql = sql.replace(/DO \$truoc\$[\s\S]*?\$truoc\$;/, '').replace(/DO \$sau\$[\s\S]*?\$sau\$;/, '');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// Mã thật mà khối dữ liệu của migration nhắm tới (đã có trong repo ở các migration trước).
const ORG = 'aaaa0000-0000-4000-8000-000000000001';
const CHU = '90450d5f-29b6-4897-bdef-cdb5fb53f339'; // nick chủ: đứng tên mọi toà khác, super admin
const NATHAN = 'df8d1df5-1c24-4723-9733-4640c43c382b'; // quản lý đang đứng tên 45/3 TTT
const TOA_45 = 'c4eb87df-758d-4e16-82dc-040f49e6adfc';
const ORG_B = id(102);
const QUANLY = id(2); // quản lý một công ty, quyền Sale phạm vi công ty
const NOPERM = id(3); // thành viên, không có quyền Sale nào
const VIEWER = id(4); // chỉ xem trang Sale
const LA = id(5); // không thuộc công ty
const CHU_B = id(6); // chủ công ty B
const QL_TOA = id(7); // quản lý chỉ có quyền Sale theo TOÀ (không phạm vi công ty)
const TOA_A1 = id(201), TOA_A2 = id(202), TOA_AO = id(203), TOA_XOA = id(204), TOA_B1 = id(205);
const P_TRONG = id(301), P_THUE = id(302), P_45 = id(303), P_PASS = id(304), P_B = id(305), P_AO = id(306), P_XOA = id(307);
const HOT_CHU = id(401), HOT_QL = id(402);

const fixture = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  CREATE SCHEMA app_private; CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth, public TO anon, authenticated;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;
  CREATE TABLE public.organizations(id uuid PRIMARY KEY, status text NOT NULL DEFAULT 'ACTIVE');
  CREATE TABLE public.organization_memberships(user_id uuid, organization_id uuid, status text);
  CREATE TABLE public.super_admins(user_id uuid PRIMARY KEY);
  CREATE TABLE public.profiles(id uuid PRIMARY KEY, full_name text);
  CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER AS $$
    SELECT COALESCE(array_agg(organization_id), '{}'::uuid[]) FROM public.organization_memberships WHERE user_id = auth.uid() AND status = 'ACTIVE' $$;
  CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
    SELECT EXISTS (SELECT 1 FROM public.super_admins WHERE user_id = auth.uid()) $$;
  CREATE FUNCTION public.sandbox_org_ids() RETURNS uuid[] LANGUAGE sql STABLE AS $$ SELECT '{}'::uuid[] $$;
  CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
  -- Tài khoản demo theo cấu hình test (test.demo_users, phân cách dấu phẩy).
  CREATE FUNCTION public.demo_user_ids() RETURNS uuid[] LANGUAGE sql STABLE AS $$
    SELECT COALESCE(string_to_array(NULLIF(current_setting('test.demo_users', true), ''), ',')::uuid[], '{}'::uuid[]) $$;
  CREATE FUNCTION public.can_access_building(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
  -- authorized_scope_v3 thật luôn trả đúng một dòng (không quyền ⇒ org_wide=false, building_ids rỗng).
  CREATE TABLE app_private.test_grants(user_id uuid, org uuid, permission text, org_wide boolean, building_ids uuid[]);
  CREATE FUNCTION app_private.authorized_scope_v3(p_permission_key text, p_org uuid)
  RETURNS TABLE(org_wide boolean, building_ids uuid[], cashbook_ids uuid[]) LANGUAGE sql STABLE AS $$
    SELECT COALESCE(bool_or(g.org_wide), false), COALESCE((SELECT array_agg(DISTINCT x) FROM app_private.test_grants g2, unnest(g2.building_ids) x
        WHERE g2.user_id = auth.uid() AND g2.org = p_org AND g2.permission = p_permission_key), '{}'::uuid[]), '{}'::uuid[]
      FROM (SELECT 1) one LEFT JOIN app_private.test_grants g ON g.user_id = auth.uid() AND g.org = p_org AND g.permission = p_permission_key
  $$;
  -- Thân production của sale_room_can_v1 (đo 25/11/2026).
  CREATE FUNCTION app_private.sale_room_can_v1(p_org uuid, p_building uuid, p_permission text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'app_private' AS $$
    SELECT auth.uid() IS NOT NULL AND COALESCE(p_org = ANY(public.my_org_ids()), false) AND COALESCE(public.can_access_building(p_building), false)
      AND EXISTS (SELECT 1 FROM app_private.authorized_scope_v3(p_permission, p_org) s WHERE s.org_wide OR p_building = ANY(s.building_ids)) $$;
  CREATE FUNCTION app_private.sale_room_can_edit_v1(p_org uuid, p_building uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT app_private.sale_room_can_v1(p_org, p_building, 'sale_phong.edit') $$;
  CREATE TABLE public.buildings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, user_id uuid NOT NULL, name text NOT NULL,
    code text, district text, ward text, street_address text, province text, total_floors integer, floor_layouts jsonb, images jsonb,
    public_contact_name text, public_contact_phone text, public_map_url text, public_lift_type text,
    is_virtual boolean NOT NULL DEFAULT false, deleted_at timestamptz, updated_at timestamptz DEFAULT now());
  CREATE FUNCTION public.set_user_id_from_auth() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
  BEGIN IF NEW.user_id IS NULL THEN NEW.user_id := auth.uid(); END IF; RETURN NEW; END $$;
  CREATE TRIGGER buildings_set_user_id_audit BEFORE INSERT ON public.buildings FOR EACH ROW EXECUTE FUNCTION public.set_user_id_from_auth();
  CREATE TABLE public.rooms(id uuid PRIMARY KEY, organization_id uuid, building_id uuid, floor integer, name text, code text, area numeric,
    rent_price numeric, deposit_amount numeric, max_occupants integer, amenities jsonb, images jsonb, description text, sale_note text,
    sale_bonus_note text, room_type text, status text, sale_status_note text, sale_status_note_key text, deleted_at timestamptz,
    updated_at timestamptz DEFAULT now());
  CREATE TABLE public.public_room_settings(owner_id uuid PRIMARY KEY, organization_id uuid, soon_days integer NOT NULL DEFAULT 30,
    show_rented boolean NOT NULL DEFAULT true, hotline_id uuid, sale_policy text, updated_at timestamptz NOT NULL DEFAULT now());
  CREATE TABLE public.public_room_share_tokens(token text PRIMARY KEY, owner_id uuid NOT NULL, label text, revoked boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(), organization_id uuid);
  ALTER TABLE public.public_room_share_tokens ENABLE ROW LEVEL SECURITY;
  CREATE POLICY prst_owner_all ON public.public_room_share_tokens FOR ALL TO authenticated USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());
  ALTER TABLE public.public_room_settings ENABLE ROW LEVEL SECURITY;
  CREATE POLICY prs_owner_all ON public.public_room_settings FOR ALL TO authenticated USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());
  REVOKE INSERT ON public.public_room_share_tokens FROM PUBLIC, anon, authenticated;
  CREATE TABLE public.hotlines(id uuid PRIMARY KEY, user_id uuid, organization_id uuid, name text, phone_number text, is_active boolean,
    created_at timestamptz DEFAULT now());
  CREATE TABLE public.areas(id uuid PRIMARY KEY, user_id uuid, organization_id uuid, name text, deleted_at timestamptz);
  CREATE TABLE public.area_buildings(building_id uuid, area_id uuid, organization_id uuid);
  CREATE TABLE public.building_services(building_id uuid, service_id uuid, is_active boolean, unit_price_override numeric);
  CREATE TABLE public.services(id uuid, unit text, unit_price numeric, type text, deleted_at timestamptz);
  CREATE TABLE public.room_pass_listings(id uuid PRIMARY KEY, room_id uuid, user_id uuid, organization_id uuid, active boolean,
    contact_manager boolean, contact_name text, contact_phone text, sale_policy text, pass_price numeric, avail_date date);
  CREATE TABLE public.room_sale_locks(id uuid, room_id uuid, organization_id uuid, released_at timestamptz, expires_at timestamptz,
    locked_at timestamptz, locked_by uuid, hours integer, note text);
  CREATE TABLE app_private.room_sale_policies_v1(id uuid, organization_id uuid, room_id uuid, cancelled_at timestamptz, starts_at timestamptz, ends_at timestamptz);
  CREATE TABLE app_private.sale_room_change_receipts(room_id uuid, organization_id uuid, actor_id uuid, response jsonb, created_at timestamptz);
  CREATE TABLE public.accounting_repair_audit(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, entity_type text NOT NULL,
    entity_id uuid NOT NULL, repair_code text NOT NULL, before_snapshot jsonb NOT NULL, after_snapshot jsonb NOT NULL,
    details jsonb NOT NULL DEFAULT '{}'::jsonb, repaired_at timestamptz NOT NULL DEFAULT clock_timestamp(), repaired_by uuid);
  CREATE UNIQUE INDEX accounting_repair_audit_entity_code_uq ON public.accounting_repair_audit(entity_type, entity_id, repair_code);
  -- Fact phòng giản lược, đoán trước được: AVAILABLE ⇒ free, NOTICE ⇒ soon (avail_date = 2026-01-01 + số ngày sắp trống
  -- được dùng ⇒ test thấy số ngày lấy theo ai), có tin pass ⇒ pass, còn lại ⇒ rented.
  CREATE FUNCTION app_private.room_sale_workflow_fact_v1(p_room_id uuid, p_organization_id uuid, p_room_status text, p_has_pass boolean, p_soon_days integer)
  RETURNS TABLE(status_public text, sale_state text, avail_date date, sale_today date, expected_ready_on date) LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN p_has_pass THEN 'pass' WHEN p_room_status='AVAILABLE' THEN 'free' WHEN p_room_status='NOTICE' THEN 'soon' ELSE 'rented' END,
      CASE WHEN p_has_pass THEN 'PASS' WHEN p_room_status='AVAILABLE' THEN 'READY' WHEN p_room_status='NOTICE' THEN 'NOTICE' ELSE 'RENTED' END,
      CASE WHEN p_room_status='NOTICE' THEN DATE '2026-01-01' + p_soon_days END, DATE '2026-01-01', NULL::date $$;
  CREATE FUNCTION app_private.room_sale_workflow_base_fact_v1(p_room_id uuid, p_organization_id uuid, p_room_status text, p_has_pass boolean, p_soon_days integer)
  RETURNS TABLE(status_public text, sale_state text, avail_date date, sale_today date, expected_ready_on date) LANGUAGE sql STABLE AS $$
    SELECT * FROM app_private.room_sale_workflow_fact_v1(p_room_id, p_organization_id, p_room_status, p_has_pass, p_soon_days) $$;
  CREATE FUNCTION app_private.room_sale_policy_overlay_v1(p_payload jsonb) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN p_payload IS NULL THEN NULL ELSE p_payload || jsonb_build_object('server_now', statement_timestamp(),
      'rooms', COALESCE((SELECT jsonb_agg(item || jsonb_build_object('sale_note_base', item->'sale_note', 'active_policy_text', 'KM thử')) FROM jsonb_array_elements(p_payload->'rooms') item), '[]'::jsonb)) END $$;
  CREATE FUNCTION app_private.room_sale_policy_active_text_v1(uuid, uuid, timestamptz) RETURNS text LANGUAGE sql STABLE AS $$ SELECT NULL::text $$;
  CREATE FUNCTION app_private.room_sale_policy_current_v1(uuid, uuid, timestamptz) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT NULL::jsonb $$;
  CREATE FUNCTION app_private.room_sale_policy_json_v1(p app_private.room_sale_policies_v1, at timestamptz) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
  CREATE FUNCTION app_private.sale_room_fact_key_v1(uuid, uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'k' $$;
  CREATE FUNCTION app_private.room_exit_hold_json_v1(uuid, uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT NULL::jsonb $$;
  CREATE FUNCTION app_private.hermes_room_page_admission_v1(p_binding jsonb) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT p_binding $$;
  -- Bản cũ của các hàm sẽ bị thay (thân rút gọn; thân production được kiểm ở tiền kiểm md5 trên TEST/production).
  CREATE FUNCTION public.get_my_available_rooms() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
  REVOKE ALL ON FUNCTION public.get_my_available_rooms() FROM PUBLIC, anon;
  CREATE FUNCTION public.get_public_available_rooms(p_token text) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
  CREATE FUNCTION public.hermes_available_rooms_page_v1(p_binding jsonb, p_organization_id uuid, p_building_ids uuid[] DEFAULT NULL,
    p_building_name text DEFAULT '', p_statuses text[] DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
    RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
  REVOKE ALL ON FUNCTION public.hermes_available_rooms_page_v1(jsonb,uuid,uuid[],text,text[],integer,integer) FROM PUBLIC, anon, service_role;
  CREATE FUNCTION public.get_sale_room_inventory_v1(p_organization_id uuid, p_building_id uuid DEFAULT NULL, p_room_id uuid DEFAULT NULL)
    RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
  REVOKE ALL ON FUNCTION public.get_sale_room_inventory_v1(uuid,uuid,uuid) FROM PUBLIC, anon;
  CREATE FUNCTION public.zalo_sale_advice_delivery_v1(p_job uuid, p_instance uuid, p_generation uuid, p_signature text DEFAULT NULL, p_memory jsonb DEFAULT NULL)
    RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
  REVOKE ALL ON FUNCTION public.zalo_sale_advice_delivery_v1(uuid,uuid,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
  SET check_function_bodies = off;
`;

const seed = `
  INSERT INTO public.organizations(id) VALUES ('${ORG}'),('${ORG_B}');
  INSERT INTO public.organization_memberships VALUES
    ('${CHU}','${ORG}','ACTIVE'),('${CHU}','${ORG_B}','ACTIVE'),('${NATHAN}','${ORG}','ACTIVE'),('${QUANLY}','${ORG}','ACTIVE'),
    ('${NOPERM}','${ORG}','ACTIVE'),('${VIEWER}','${ORG}','ACTIVE'),('${CHU_B}','${ORG_B}','ACTIVE'),('${QL_TOA}','${ORG}','ACTIVE');
  INSERT INTO public.super_admins VALUES ('${CHU}');
  INSERT INTO public.profiles VALUES ('${CHU}','Anh Chủ'),('${QUANLY}','Quản Lý'),('${NATHAN}','Nathan');
  INSERT INTO app_private.test_grants
    SELECT u, '${ORG}', p, true, '{}' FROM unnest(ARRAY['${QUANLY}','${NATHAN}']::uuid[]) u,
      unnest(ARRAY['sale_phong.view','rooms.view','sale_phong.manage_settings','sale_phong.manage_tokens','sale_phong.edit']) p;
  -- Nick chủ: vai chủ công ty phạm vi công ty (xem phòng / trang Sale); quyền sửa cài đặt đi đường super admin.
  INSERT INTO app_private.test_grants VALUES ('${CHU}','${ORG}','sale_phong.view',true,'{}'),('${CHU}','${ORG}','rooms.view',true,'{}');
  INSERT INTO app_private.test_grants SELECT '${QL_TOA}', '${ORG}', p, false, ARRAY['${TOA_A1}']::uuid[]
    FROM unnest(ARRAY['sale_phong.view','rooms.view','sale_phong.manage_settings','sale_phong.manage_tokens']) p;
  INSERT INTO public.profiles VALUES ('${QL_TOA}','Quản lý toà A1');
  INSERT INTO app_private.test_grants VALUES ('${VIEWER}','${ORG}','sale_phong.view',true,'{}'),
    ('${CHU_B}','${ORG_B}','sale_phong.view',true,'{}'),('${CHU_B}','${ORG_B}','sale_phong.manage_tokens',true,'{}');
  INSERT INTO public.buildings(id, organization_id, user_id, name, is_virtual, deleted_at, floor_layouts) VALUES
    ('${TOA_A1}','${ORG}','${CHU}','A1 toà chủ',false,NULL,'{"1":{"x":1}}'),
    ('${TOA_45}','${ORG}','${NATHAN}','45/3 Trần Thái Tông',false,NULL,'{"2":{"x":2}}'),
    ('${TOA_AO}','${ORG}','${CHU}','Kho Văn Phòng Chung',true,NULL,NULL),
    ('${TOA_XOA}','${ORG}','${QUANLY}','Toà đã xoá',false,now(),NULL),
    ('${TOA_B1}','${ORG_B}','${CHU_B}','B1 công ty khác',false,NULL,NULL);
  INSERT INTO public.rooms(id, organization_id, building_id, floor, name, code, area, rent_price, deposit_amount, max_occupants, amenities, images,
      description, sale_note, room_type, status) VALUES
    ('${P_TRONG}','${ORG}','${TOA_A1}',1,'101','A1-101',20,4000000,4000000,2,'["máy lạnh"]','["a.jpg"]','Phòng đẹp','Giảm 200k','Studio','AVAILABLE'),
    ('${P_THUE}','${ORG}','${TOA_A1}',1,'102','A1-102',25,5000000,5000000,2,'["máy lạnh"]','["b.jpg"]','Phòng thuê','KM bí mật','1PN','OCCUPIED'),
    ('${P_PASS}','${ORG}','${TOA_A1}',2,'201','A1-201',18,3500000,3500000,1,'[]','[]',NULL,NULL,'Studio','OCCUPIED'),
    ('${P_45}','${ORG}','${TOA_45}',2,'P204','P204',22,4200000,4200000,2,'[]','["c.jpg"]',NULL,NULL,'Studio','NOTICE'),
    ('${P_AO}','${ORG}','${TOA_AO}',1,'K1','K1',1,1,1,1,'[]','[]',NULL,NULL,NULL,'AVAILABLE'),
    ('${P_XOA}','${ORG}','${TOA_XOA}',1,'X1','X1',1,1,1,1,'[]','[]',NULL,NULL,NULL,'AVAILABLE'),
    ('${P_B}','${ORG_B}','${TOA_B1}',1,'B101','B101',30,6000000,6000000,3,'[]','[]',NULL,NULL,NULL,'AVAILABLE');
  INSERT INTO public.room_pass_listings VALUES ('${id(501)}','${P_PASS}','${CHU}','${ORG}',true,false,'Khách pass','0900000000','Pass nhanh',3300000,NULL);
  INSERT INTO public.public_room_settings(owner_id, organization_id, soon_days, hotline_id, sale_policy, updated_at) VALUES
    ('${CHU}','${ORG}',16,NULL,'Điện 3.500/kWh','2026-11-01T00:00:00Z'),('${NATHAN}','${ORG}',30,NULL,'Chính sách cũ của quản lý','2026-10-01T00:00:00Z');
  INSERT INTO public.hotlines VALUES ('${HOT_CHU}','${CHU}','${ORG}','Hotline chung','0911111111',true,'2026-01-01'),
    ('${HOT_QL}','${QUANLY}','${ORG}','Hotline quản lý','0922222222',true,'2026-01-02');
  INSERT INTO public.areas VALUES ('${id(601)}','${CHU}','${ORG}','Tân Bình',NULL),('${id(602)}','${CHU_B}','${ORG_B}','Khu B',NULL);
  INSERT INTO public.public_room_share_tokens(token, owner_id, label, organization_id, created_at) VALUES
    ('demo','${CHU}','Demo','${ORG}','2026-06-06'),('cua-quan-ly','${QUANLY}','Link quản lý','${ORG}','2026-11-25'),
    ('cong-ty-b','${CHU_B}',NULL,'${ORG_B}','2026-08-01'),('khong-org','${CHU}',NULL,NULL,'2026-01-01');
`;

async function freshDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(fixture);
  await db.exec(seed);
  return db;
}
async function asUser<T>(db: PGlite, uid: string | null, text: string, params: unknown[] = []) {
  await db.query("SELECT set_config('test.uid', $1, false)", [uid ?? '']);
  return db.query<T>(text, params);
}
async function asAuthenticated<T>(db: PGlite, uid: string, text: string, params: unknown[] = []) {
  await db.query("SELECT set_config('test.uid', $1, false)", [uid]);
  await db.exec('SET ROLE authenticated');
  try { return await db.query<T>(text, params); } finally { await db.exec('RESET ROLE'); }
}
type Room = Record<string, unknown> & { id: string; status_public: string };
type Page = { rooms: Room[]; buildings: Array<Record<string, unknown> & { id: string }>; contact: { name: string; phone: string } | null;
  sale_policy: string | null; areas: Array<{ id: string; name: string }>; pages?: number };
const page = async (db: PGlite, token: string) =>
  (await asUser<{ p: Page | null }>(db, null, 'SELECT public.get_public_available_rooms($1) p', [token])).rows[0].p;
const bot = async (db: PGlite, org = ORG) => (await asUser<{ p: Page }>(db, null, 'SELECT app_private.public_sale_rooms_payload_v1($1) p', [org])).rows[0].p;
const myRooms = async (db: PGlite, uid: string, org: string | null = null) =>
  (await asUser<{ p: Page | null }>(db, uid, 'SELECT public.get_my_available_rooms($1::uuid) p', [org])).rows[0].p;
const hermes = async (db: PGlite, org = ORG, scope = [TOA_A1, TOA_45, TOA_AO]) =>
  (await asUser<{ p: { result: { publishedPages: number; totalCount: number; rooms: Room[]; buildings: Array<Record<string, unknown>>; salePolicies: string[] } } }>(
    db, null, "SELECT public.hermes_available_rooms_page_v1($1::jsonb, $2::uuid) p", [JSON.stringify({ organizationId: org, buildingIds: scope }), org])).rows[0].p.result;
const settingsOf = async (db: PGlite, uid: string, org = ORG) =>
  (await asUser<{ s: Record<string, unknown> }>(db, uid, 'SELECT public.get_public_room_settings_v1($1) s', [org])).rows[0].s;
const save = (db: PGlite, uid: string, expected: string | null, soon: number, hotline: string | null = null, policy: string | null = 'Chính sách mới', org = ORG) =>
  asUser<{ s: Record<string, unknown> }>(db, uid, 'SELECT public.save_public_room_settings_v1($1, $2::timestamptz, $3, true, $4::uuid, $5) s', [org, expected, soon, hotline, policy]);
const manage = (db: PGlite, uid: string, token: string, action: string, label: string | null = null, org = ORG) =>
  asUser<{ r: Record<string, unknown> }>(db, uid, 'SELECT public.manage_public_room_token_v1($1, $2, $3, $4) r', [org, token, action, label]);
const ownerOf = async (db: PGlite, building: string) =>
  (await db.query<{ u: string }>('SELECT user_id u FROM public.buildings WHERE id=$1', [building])).rows[0]?.u;
const roomIds = (p: { rooms: Room[] } | null) => (p?.rooms ?? []).map(r => r.id).sort();
const offered = (p: { rooms: Room[] } | null) => (p?.rooms ?? []).filter(r => ['free', 'soon', 'pass'].includes(r.status_public)).map(r => r.id).sort();

let db: PGlite;
beforeAll(async () => {
  db = await freshDb();
  await db.exec(behaviourSql);
  await db.exec(behaviourSql);
}, 60_000);
afterAll(async () => { await db?.close(); });
beforeEach(async () => { await db.exec('RESET ROLE'); });

describe('dữ liệu: 45/3 TTT về đứng tên nick chủ (đúng 1 dòng, guard, biên nhận)', () => {
  it('đổi đúng một dòng, ghi biên nhận giá trị cũ để lùi; chạy lại không đổi thêm', async () => {
    expect(await ownerOf(db, TOA_45)).toBe(CHU);
    const audit = await db.query<{ before: string; after: string }>(
      "SELECT before_snapshot->>'user_id' AS before, after_snapshot->>'user_id' AS after FROM public.accounting_repair_audit WHERE entity_id=$1 AND repair_code='SALE_PHONG_DOT2_NGUOI_DUNG_TEN_TOA'", [TOA_45]);
    expect(audit.rows).toEqual([{ before: NATHAN, after: CHU }]);
    expect(await ownerOf(db, TOA_A1)).toBe(CHU);
    expect(await ownerOf(db, TOA_XOA)).toBe(QUANLY); // toà đã xoá không bị đụng
  });

  it('đứng tên người thứ ba hoặc các toà khác không cùng một người ⇒ 55000, không đổi gì', async () => {
    const other = await freshDb();
    try {
      await other.exec(`UPDATE public.buildings SET user_id='${QUANLY}' WHERE id='${TOA_45}'`);
      await expect(other.exec(behaviourSql)).rejects.toThrow(/đứng tên người khác giá trị đã rà/);
      expect(await ownerOf(other, TOA_45)).toBe(QUANLY);
      await other.exec(`UPDATE public.buildings SET user_id='${NATHAN}' WHERE id='${TOA_45}'; UPDATE public.buildings SET user_id='${QUANLY}' WHERE id='${TOA_AO}'`);
      await expect(other.exec(behaviourSql)).rejects.toThrow(/không cùng đứng tên nick chủ/);
      expect(await ownerOf(other, TOA_45)).toBe(NATHAN);
      expect((await other.query<{ n: number }>('SELECT count(*)::int n FROM public.accounting_repair_audit')).rows[0].n).toBe(0);
    } finally { await other.close(); }
  });

  it('CSDL không có toà 45/3 TTT ⇒ bỏ qua bước dữ liệu', async () => {
    const other = await freshDb();
    try {
      await other.exec(`DELETE FROM public.rooms WHERE building_id='${TOA_45}'; DELETE FROM public.buildings WHERE id='${TOA_45}'`);
      await other.exec(behaviourSql);
      expect((await other.query<{ n: number }>('SELECT count(*)::int n FROM public.accounting_repair_audit')).rows[0].n).toBe(0);
    } finally { await other.close(); }
  });
});

describe('luật toà mới: đứng tên người đứng tên chung của công ty', () => {
  it('quản lý tạo toà ở công ty một người đứng tên ⇒ toà đứng tên chủ, kể cả khi gửi user_id khác', async () => {
    await asUser(db, QUANLY, `INSERT INTO public.buildings(id, organization_id, name) VALUES ('${id(701)}','${ORG}','Toà thử của quản lý')`);
    expect(await ownerOf(db, id(701))).toBe(CHU);
    await asUser(db, QUANLY, `INSERT INTO public.buildings(id, organization_id, user_id, name) VALUES ('${id(702)}','${ORG}','${QUANLY}','Toà gửi user_id')`);
    expect(await ownerOf(db, id(702))).toBe(CHU);
    await db.exec(`DELETE FROM public.buildings WHERE id IN ('${id(701)}','${id(702)}')`);
  });

  it('công ty chưa có toà, hoặc đang lẫn nhiều người đứng tên ⇒ giữ người tạo; toà chưa có công ty ⇒ giữ người tạo', async () => {
    const other = await freshDb();
    try {
      await other.exec(behaviourSql);
      const empty = id(103);
      await other.exec(`INSERT INTO public.organizations(id) VALUES ('${empty}')`);
      await asUser(other, QUANLY, `INSERT INTO public.buildings(id, organization_id, name) VALUES ('${id(711)}','${empty}','Toà đầu tiên')`);
      expect(await ownerOf(other, id(711))).toBe(QUANLY);
      await asUser(other, CHU_B, `INSERT INTO public.buildings(id, organization_id, name) VALUES ('${id(712)}','${empty}','Toà thứ hai')`);
      expect(await ownerOf(other, id(712))).toBe(QUANLY); // đã có toà đứng tên QUANLY
      await other.exec(`UPDATE public.buildings SET user_id='${CHU_B}' WHERE id='${id(712)}'`);
      await asUser(other, NOPERM, `INSERT INTO public.buildings(id, organization_id, name) VALUES ('${id(713)}','${empty}','Toà lẫn')`);
      expect(await ownerOf(other, id(713))).toBe(NOPERM);
      await asUser(other, NOPERM, `INSERT INTO public.buildings(id, name) VALUES ('${id(714)}','Chung')`);
      expect(await ownerOf(other, id(714))).toBe(NOPERM);
    } finally { await other.close(); }
  });
});

describe('link công khai, bot Zalo, Hermes: cùng danh sách theo công ty', () => {
  it('link của quản lý ra đúng trang như link của chủ: mọi toà thật của công ty, hotline + chính sách của chủ', async () => {
    const chu = await page(db, 'demo');
    const ql = await page(db, 'cua-quan-ly');
    expect(ql).toEqual({ ...chu, server_now: (ql as unknown as { server_now: string }).server_now });
    expect(offered(ql)).toEqual([P_TRONG, P_45, P_PASS].sort());
    expect(roomIds(ql)).toEqual([P_TRONG, P_THUE, P_45, P_PASS].sort()); // toà ảo, toà đã xoá, công ty khác thì không
    expect(ql?.contact).toEqual({ name: 'Hotline chung', phone: '0911111111' });
    expect(ql?.sale_policy).toBe('Điện 3.500/kWh');
    expect(ql?.areas).toEqual([{ id: id(601), name: 'Tân Bình' }]);
    // Sơ đồ tầng cho mọi toà của trang (trước đây chỉ toà đứng tên người tạo link).
    expect(ql?.buildings.find(b => b.id === TOA_45)?.floor_layouts).toEqual({ 2: { x: 2 } });
  });

  it('phòng đã thuê chỉ còn mã/tầng/tên/diện tích/loại + trạng thái; giá, cọc, ảnh, nội thất, mô tả, khuyến mãi rỗng', async () => {
    const rented = (await page(db, 'demo'))?.rooms.find(r => r.id === P_THUE);
    expect(rented).toMatchObject({ code: 'A1-102', floor: 1, name: '102', area: 25, room_type: '1PN', status_public: 'rented',
      rent_price: null, deposit_amount: null, max_occupants: null, amenities: [], images: [], description: null, sale_note: null,
      sale_note_base: null, active_policy_text: null });
    const free = (await page(db, 'demo'))?.rooms.find(r => r.id === P_TRONG);
    expect(free).toMatchObject({ rent_price: 4000000, images: ['a.jpg'], description: 'Phòng đẹp', sale_note: 'Giảm 200k', active_policy_text: 'KM thử' });
  });

  it('sắp trống theo người đứng tên từng toà; tin pass theo phòng (đúng công ty)', async () => {
    const p = await page(db, 'demo');
    expect(p?.rooms.find(r => r.id === P_45)).toMatchObject({ status_public: 'soon', avail_date: '2026-01-17' }); // 16 ngày của chủ
    expect(p?.rooms.find(r => r.id === P_PASS)).toMatchObject({ status_public: 'pass', pass_price: 3300000, pass_contact_name: 'Khách pass' });
  });

  it('link thu hồi, link chưa ghi công ty, link công ty khác ⇒ không lẫn', async () => {
    expect(await page(db, 'khong-org')).toBeNull();
    expect(await page(db, 'khong-co')).toBeNull();
    const b = await page(db, 'cong-ty-b');
    expect(roomIds(b)).toEqual([P_B]);
    expect(b?.contact).toBeNull();
  });

  it('bot Zalo: cùng phòng chào được như link, pages=1; hết link hoạt động ⇒ pages=0 và không chào phòng', async () => {
    const z = await bot(db);
    expect(z.pages).toBe(1);
    expect(roomIds(z)).toEqual(offered(await page(db, 'demo')));
    expect(z.contact).toEqual({ name: 'Hotline chung', phone: '0911111111' });
    expect(z.buildings.map(b => b.id).sort()).toEqual([TOA_A1, TOA_45].sort());
    expect(z.buildings.every(b => b.floor_layouts === undefined && b.page_contact_phone === '0911111111')).toBe(true);
    await db.exec("UPDATE public.public_room_share_tokens SET revoked=true WHERE token='demo'");
    expect(roomIds(await bot(db))).toEqual(roomIds(z)); // chỉ còn link của quản lý: vẫn đủ phòng của công ty
    await db.exec("UPDATE public.public_room_share_tokens SET revoked=true WHERE token='cua-quan-ly'");
    expect(await bot(db)).toMatchObject({ pages: 0, rooms: [], buildings: [] });
    await db.exec("UPDATE public.public_room_share_tokens SET revoked=false WHERE token IN ('demo','cua-quan-ly')");
  });

  it('Hermes: cùng danh sách phòng chào được, publishedPages 1/0, chính sách/hotline của chủ', async () => {
    const h = await hermes(db);
    expect(h.publishedPages).toBe(1);
    expect(h.rooms.map(r => r.id).sort()).toEqual(roomIds(await bot(db)));
    expect(h.salePolicies).toEqual(['Điện 3.500/kWh']);
    expect(h.buildings.every(b => b.page_contact_phone === '0911111111')).toBe(true);
    await db.exec("UPDATE public.public_room_share_tokens SET revoked=true WHERE organization_id='" + ORG + "'");
    expect(await hermes(db)).toMatchObject({ publishedPages: 0, totalCount: 0, rooms: [] });
    await db.exec("UPDATE public.public_room_share_tokens SET revoked=false WHERE token IN ('demo','cua-quan-ly')");
  });
});

describe('«Phòng trống» trong app theo công ty đang chọn và quyền xem', () => {
  it('quản lý và chủ thấy cùng phòng của công ty (kể cả 45/3 TTT); người không có quyền xem phòng thì không thấy toà nào', async () => {
    const ql = await myRooms(db, QUANLY, ORG);
    expect(offered(ql)).toEqual([P_TRONG, P_45, P_PASS].sort());
    expect(offered(await myRooms(db, CHU, ORG))).toEqual(offered(ql));
    expect(ql?.contact).toEqual({ name: 'Hotline chung', phone: '0911111111' });
    expect((await myRooms(db, NOPERM, ORG))?.rooms).toEqual([]);
    expect(offered(await myRooms(db, VIEWER, ORG))).toEqual(offered(ql));
  });

  it('không gửi công ty: một công ty thì lấy công ty đó; nhiều công ty thì công ty có toà người gọi đứng tên; không thì 22023', async () => {
    expect(offered(await myRooms(db, QUANLY))).toEqual(offered(await myRooms(db, QUANLY, ORG)));
    expect(offered(await myRooms(db, CHU))).toEqual(offered(await myRooms(db, CHU, ORG))); // chủ đứng tên toà ở công ty A
    const other = await freshDb();
    try {
      await other.exec(behaviourSql);
      await other.exec(`INSERT INTO public.organization_memberships VALUES ('${QUANLY}','${ORG_B}','ACTIVE')`);
      await expect(myRooms(other, QUANLY)).rejects.toThrow(/my_available_rooms_org_required/);
    } finally { await other.close(); }
  });

  it('công ty không thuộc ⇒ 42501; chưa đăng nhập ⇒ NULL', async () => {
    await expect(myRooms(db, QUANLY, ORG_B)).rejects.toThrow(/my_available_rooms_not_member/);
    expect((await asUser<{ p: unknown }>(db, null, 'SELECT public.get_my_available_rooms() p')).rows[0].p).toBeNull();
  });
});

describe('bảng nội bộ: cài đặt chung theo công ty, quyền sửa theo phân quyền', () => {
  const inv = async (uid: string) => (await asUser<{ p: Record<string, unknown> }>(db, uid, 'SELECT public.get_sale_room_inventory_v1($1) p', [ORG])).rows[0].p;
  it('settings_owner_id, chính sách, hotline theo người đứng tên chung; quản lý có manage_settings được sửa', async () => {
    const q = await inv(QUANLY);
    expect(q).toMatchObject({ settings_owner_id: CHU, can_manage_account_settings: true, sale_policy: 'Điện 3.500/kWh',
      contact: { name: 'Hotline chung', phone: '0911111111' } });
    expect((await inv(VIEWER)).can_manage_account_settings).toBe(false);
    expect((await inv(CHU)).can_manage_account_settings).toBe(true); // super admin giữ đường cũ
  });
  it('công ty lẫn nhiều người đứng tên ⇒ không ai sửa được cài đặt chung (không đoán chủ)', async () => {
    const other = await freshDb();
    try {
      await other.exec(behaviourSql);
      await other.exec(`UPDATE public.buildings SET user_id='${QUANLY}' WHERE id='${TOA_AO}'`);
      const p = (await asUser<{ p: Record<string, unknown> }>(other, QUANLY, 'SELECT public.get_sale_room_inventory_v1($1) p', [ORG])).rows[0].p;
      expect(p).toMatchObject({ settings_owner_id: null, can_manage_account_settings: false, sale_policy: null, contact: null });
      await expect(save(other, QUANLY, null, 10)).rejects.toThrow(/public_room_settings_owner_ambiguous/);
    } finally { await other.close(); }
  });
});

describe('cài đặt chung: đọc / lưu có kiểm quyền và CAS', () => {
  it('quản lý có quyền đọc đúng dòng của chủ (kèm hotline của chủ) và lưu được; chủ đọc lại thấy số mới', async () => {
    const s = await settingsOf(db, QUANLY);
    expect(s).toMatchObject({ owner_id: CHU, soon_days: 16, sale_policy: 'Điện 3.500/kWh', can_manage: true, exists: true });
    expect((s.hotlines as Array<{ id: string }>).map(h => h.id)).toEqual([HOT_CHU]);
    const saved = (await save(db, QUANLY, String(s.updated_at), 20, HOT_CHU)).rows[0].s;
    expect(saved).toMatchObject({ owner_id: CHU, soon_days: 20, hotline_id: HOT_CHU, sale_policy: 'Chính sách mới', changed: true });
    expect(await settingsOf(db, CHU)).toMatchObject({ soon_days: 20, hotline_id: HOT_CHU });
    expect((await page(db, 'demo'))?.sale_policy).toBe('Chính sách mới');
    expect((await page(db, 'demo'))?.rooms.find(r => r.id === P_45)?.avail_date).toBe('2026-01-21');
  });

  it('người lưu sau bằng bản cũ bị báo «đã có người sửa» (PT409); gửi lại đúng giá trị đã lưu thì trả như cũ', async () => {
    const before = await settingsOf(db, CHU);
    await save(db, CHU, String(before.updated_at), 21);
    await expect(save(db, QUANLY, String(before.updated_at), 25)).rejects.toMatchObject({ code: 'PT409' });
    expect((await settingsOf(db, QUANLY)).soon_days).toBe(21);
    const again = (await save(db, QUANLY, String(before.updated_at), 21)).rows[0].s;
    expect(again).toMatchObject({ soon_days: 21, changed: false });
  });

  it('hotline của người khác (không phải chủ cài đặt chung) bị từ chối; số ngày sai bị từ chối', async () => {
    const s = await settingsOf(db, QUANLY);
    await expect(save(db, QUANLY, String(s.updated_at), 10, HOT_QL)).rejects.toThrow(/public_room_settings_hotline_invalid/);
    await expect(save(db, QUANLY, String(s.updated_at), 400)).rejects.toThrow(/public_room_settings_invalid/);
  });

  it('không có quyền manage_settings ⇒ 42501 khi lưu (người chỉ xem vẫn đọc được); không thuộc công ty ⇒ 42501', async () => {
    const s = await settingsOf(db, VIEWER);
    expect(s).toMatchObject({ can_manage: false, owner_id: CHU });
    await expect(save(db, VIEWER, String(s.updated_at), 10)).rejects.toThrow(/public_room_settings_permission/);
    await expect(save(db, NOPERM, String(s.updated_at), 10)).rejects.toThrow(/public_room_settings_permission/);
    await expect(settingsOf(db, NOPERM)).rejects.toThrow(/public_room_settings_permission/);
    await expect(settingsOf(db, LA)).rejects.toThrow(/public_room_settings_not_member/);
    await expect(save(db, QUANLY, null, 10, null, null, ORG_B)).rejects.toThrow(/public_room_settings_not_member/);
  });

  it('ghi thẳng bảng cài đặt bị chặn kể cả với dòng của chính mình', async () => {
    await expect(asAuthenticated(db, CHU, "UPDATE public.public_room_settings SET soon_days=1 WHERE owner_id=auth.uid()")).rejects.toThrow(/permission denied/);
    await expect(asAuthenticated(db, QUANLY, `INSERT INTO public.public_room_settings(owner_id, soon_days) VALUES ('${QUANLY}', 1)`)).rejects.toThrow(/permission denied/);
    expect((await asAuthenticated<{ n: number }>(db, CHU, 'SELECT count(*)::int n FROM public.public_room_settings')).rows[0].n).toBe(1);
  });
});

describe('link chia sẻ của công ty: xem / đổi nhãn / thu hồi / khôi phục / xoá có kiểm quyền', () => {
  it('người có manage_tokens thấy mọi link của công ty kèm người tạo (không thấy link công ty khác)', async () => {
    const list = (await asUser<{ l: Array<Record<string, unknown>> }>(db, QUANLY, 'SELECT public.list_public_room_tokens_v1($1) l', [ORG])).rows[0].l;
    expect(list.map(t => t.token)).toEqual(['cua-quan-ly', 'demo']);
    expect(list.find(t => t.token === 'demo')).toMatchObject({ owner_id: CHU, owner_name: 'Anh Chủ', revoked: false, organization_id: ORG });
    await expect(asUser(db, VIEWER, 'SELECT public.list_public_room_tokens_v1($1)', [ORG])).rejects.toThrow(/public_room_token_permission/);
    await expect(asUser(db, LA, 'SELECT public.list_public_room_tokens_v1($1)', [ORG])).rejects.toThrow(/public_room_token_not_member/);
  });

  it('quản lý đổi nhãn, thu hồi, khôi phục link của người khác; xoá link; xoá lại link đã xoá thì removed=false', async () => {
    expect((await manage(db, QUANLY, 'demo', 'rename', '  Danh sách phòng trống  ')).rows[0].r).toMatchObject({ token: 'demo', label: 'Danh sách phòng trống', removed: false });
    expect((await manage(db, QUANLY, 'demo', 'revoke')).rows[0].r).toMatchObject({ revoked: true });
    expect(await page(db, 'demo')).toBeNull();
    expect((await manage(db, QUANLY, 'demo', 'restore')).rows[0].r).toMatchObject({ revoked: false });
    await db.exec(`INSERT INTO public.public_room_share_tokens(token, owner_id, organization_id) VALUES ('xoa-thu','${CHU}','${ORG}')`);
    expect((await manage(db, QUANLY, 'xoa-thu', 'delete')).rows[0].r).toMatchObject({ token: 'xoa-thu', removed: true, owner_name: 'Anh Chủ' });
    expect((await manage(db, QUANLY, 'xoa-thu', 'delete')).rows[0].r).toEqual({ token: 'xoa-thu', removed: false });
  });

  it('link của công ty khác: không thấy (P0002), không đổi; thiếu quyền ⇒ 42501; thao tác lạ ⇒ 22023', async () => {
    await expect(manage(db, QUANLY, 'cong-ty-b', 'revoke')).rejects.toMatchObject({ code: 'P0002' });
    expect((await manage(db, QUANLY, 'cong-ty-b', 'delete')).rows[0].r).toEqual({ token: 'cong-ty-b', removed: false });
    expect((await db.query<{ revoked: boolean }>("SELECT revoked FROM public.public_room_share_tokens WHERE token='cong-ty-b'")).rows).toEqual([{ revoked: false }]);
    await expect(manage(db, VIEWER, 'demo', 'revoke')).rejects.toThrow(/public_room_token_permission/);
    await expect(manage(db, NOPERM, 'demo', 'delete')).rejects.toThrow(/public_room_token_permission/);
    await expect(manage(db, QUANLY, 'demo', 'truncate')).rejects.toThrow(/public_room_token_invalid/);
  });

  it('ghi thẳng bảng link (UPDATE/DELETE) bị chặn kể cả link của chính mình; vẫn đọc được link của mình', async () => {
    await expect(asAuthenticated(db, CHU, "UPDATE public.public_room_share_tokens SET revoked=true WHERE token='demo'")).rejects.toThrow(/permission denied/);
    await expect(asAuthenticated(db, QUANLY, "DELETE FROM public.public_room_share_tokens WHERE token='cua-quan-ly'")).rejects.toThrow(/permission denied/);
    expect((await asAuthenticated<{ n: number }>(db, QUANLY, 'SELECT count(*)::int n FROM public.public_room_share_tokens')).rows[0].n).toBe(1);
  });
});

describe('sau review 25/11: cài đặt theo công ty, quyền phạm vi công ty, khoá người đứng tên, guard dữ liệu', () => {
  it('người đứng tên chung ở HAI công ty: trang công ty B không đọc cài đặt / hotline của công ty A; lưu cho B ⇒ 55000', async () => {
    const other = await freshDb();
    try {
      await other.exec(behaviourSql);
      // Nick chủ đứng tên luôn toà công ty B (là thành viên B): dòng cài đặt của nick chủ thuộc công ty A.
      await other.exec(`UPDATE public.buildings SET user_id='${CHU}' WHERE organization_id='${ORG_B}'`);
      const b = await page(other, 'cong-ty-b');
      expect(b).toMatchObject({ sale_policy: null, contact: null });
      expect(roomIds(b)).toEqual([P_B]);
      const inv = (await asUser<{ p: Record<string, unknown> }>(other, CHU, 'SELECT public.get_sale_room_inventory_v1($1) p', [ORG_B])).rows[0].p;
      expect(inv).toMatchObject({ settings_owner_id: CHU, sale_policy: null, contact: null });
      expect(await settingsOf(other, CHU, ORG_B)).toMatchObject({ owner_id: CHU, exists: false, soon_days: 30, sale_policy: null, hotlines: [] });
      await expect(save(other, CHU, null, 10, null, 'x', ORG_B)).rejects.toThrow(/public_room_settings_owner_other_org/);
      // Công ty A vẫn đọc đúng dòng của mình.
      expect((await page(other, 'demo'))?.sale_policy).toBe('Điện 3.500/kWh');
    } finally { await other.close(); }
  });

  it('quyền Cài đặt hiển thị chỉ theo TOÀ: đọc được, không lưu được cài đặt chung (cờ can_manage false)', async () => {
    const s = await settingsOf(db, QL_TOA);
    expect(s).toMatchObject({ owner_id: CHU, can_manage: false });
    await expect(save(db, QL_TOA, String(s.updated_at), 12)).rejects.toThrow(/public_room_settings_permission/);
    const inv = (await asUser<{ p: Record<string, unknown> }>(db, QL_TOA, 'SELECT public.get_sale_room_inventory_v1($1) p', [ORG])).rows[0].p;
    expect(inv.can_manage_account_settings).toBe(false);
  });

  it('quyền Quản lý link chỉ theo TOÀ: xem mọi link, sửa link của mình; link người khác ⇒ 42501 (cờ can_manage false)', async () => {
    await db.exec(`INSERT INTO public.public_room_share_tokens(token, owner_id, label, organization_id) VALUES ('cua-ql-toa','${QL_TOA}','Link QL toà','${ORG}')
      ON CONFLICT (token) DO NOTHING`);
    const list = (await asUser<{ l: Array<Record<string, unknown>> }>(db, QL_TOA, 'SELECT public.list_public_room_tokens_v1($1) l', [ORG])).rows[0].l;
    expect(Object.fromEntries(list.map(t => [t.token, t.can_manage]))).toMatchObject({ 'cua-ql-toa': true, demo: false, 'cua-quan-ly': false });
    expect((await manage(db, QL_TOA, 'cua-ql-toa', 'rename', 'Đổi được')).rows[0].r).toMatchObject({ label: 'Đổi được' });
    for (const action of ['rename', 'revoke', 'delete']) {
      await expect(manage(db, QL_TOA, 'demo', action, 'x')).rejects.toThrow(/public_room_token_permission_org/);
    }
    expect((await db.query<{ revoked: boolean }>("SELECT revoked FROM public.public_room_share_tokens WHERE token='demo'")).rows).toEqual([{ revoked: false }]);
    // Quản lý có quyền phạm vi công ty: cờ true với mọi link.
    const full = (await asUser<{ l: Array<Record<string, unknown>> }>(db, QUANLY, 'SELECT public.list_public_room_tokens_v1($1) l', [ORG])).rows[0].l;
    expect(full.every(t => t.can_manage === true)).toBe(true);
    expect((await manage(db, QL_TOA, 'cua-ql-toa', 'delete')).rows[0].r).toMatchObject({ removed: true });
  });

  it('client không đổi được người đứng tên toà (42501); sửa cột khác hoặc gửi lại đúng người cũ vẫn được; mã máy chủ đổi được', async () => {
    await db.exec('GRANT USAGE ON SCHEMA public TO authenticated; GRANT SELECT, UPDATE ON public.buildings TO authenticated');
    await expect(asAuthenticated(db, QUANLY, `UPDATE public.buildings SET user_id='${QUANLY}' WHERE id='${TOA_A1}'`)).rejects.toThrow(/building_owner_locked/);
    await asAuthenticated(db, QUANLY, `UPDATE public.buildings SET name='A1 toà chủ', user_id='${CHU}' WHERE id='${TOA_A1}'`);
    expect(await ownerOf(db, TOA_A1)).toBe(CHU);
    await db.exec(`UPDATE public.buildings SET user_id='${QUANLY}' WHERE id='${TOA_A1}'; UPDATE public.buildings SET user_id='${CHU}' WHERE id='${TOA_A1}'`);
    expect(await ownerOf(db, TOA_A1)).toBe(CHU);
  });

  it('khối dữ liệu dừng (55000) khi 45/3 TTT còn tin pass đang bật đứng tên người khác nick chủ', async () => {
    const other = await freshDb();
    try {
      await other.exec(`INSERT INTO public.room_pass_listings VALUES ('${id(502)}','${P_45}','${NATHAN}','${ORG}',true,false,'Khách','0900000001',NULL,NULL,NULL)`);
      await expect(other.exec(behaviourSql)).rejects.toThrow(/còn tin pass đang bật/);
      expect(await ownerOf(other, TOA_45)).toBe(NATHAN);
    } finally { await other.close(); }
  });

  it('admin/super admin tạo toà ở công ty mà người đứng tên chung là tài khoản demo ⇒ giữ người tạo', async () => {
    await db.query("SELECT set_config('test.demo_users', $1, false)", [CHU_B]);
    try {
      await asUser(db, QUANLY, `INSERT INTO public.buildings(id, organization_id, name) VALUES ('${id(722)}','${ORG_B}','Toà người thường ở công ty demo')`);
      expect(await ownerOf(db, id(722))).toBe(CHU_B);
      await asUser(db, CHU, `INSERT INTO public.buildings(id, organization_id, name) VALUES ('${id(721)}','${ORG_B}','Toà super admin ở công ty demo')`);
      expect(await ownerOf(db, id(721))).toBe(CHU);
    } finally {
      await db.query("SELECT set_config('test.demo_users', '', false)");
      await db.exec(`DELETE FROM public.buildings WHERE id IN ('${id(721)}','${id(722)}')`);
    }
  });

  it('«Phòng trống» người không thuộc công ty nào ⇒ 42501 my_available_rooms_not_member (không phải «nhiều công ty»)', async () => {
    await expect(myRooms(db, LA)).rejects.toThrow(/my_available_rooms_not_member/);
  });
});

describe('quyền gọi hàm', () => {
  const can = async (role: string, fn: string) =>
    (await db.query<{ v: boolean }>('SELECT has_function_privilege($1, $2, \'EXECUTE\') v', [role, fn])).rows[0].v;
  it('RPC web: authenticated; anon không; hàm riêng: không vai API nào; chỉ còn một bản get_my_available_rooms', async () => {
    for (const fn of ['public.get_my_available_rooms(uuid)', 'public.get_public_room_settings_v1(uuid)',
      'public.save_public_room_settings_v1(uuid,timestamptz,integer,boolean,uuid,text)', 'public.list_public_room_tokens_v1(uuid)',
      'public.manage_public_room_token_v1(uuid,text,text,text)']) {
      expect(await can('authenticated', fn)).toBe(true);
      expect(await can('anon', fn)).toBe(false);
    }
    for (const fn of ['app_private.org_building_owner_v1(uuid)', 'app_private.sale_org_permission_v1(uuid,text)',
      'app_private.public_room_settings_json_v1(uuid)', 'app_private.buildings_nguoi_dung_ten_theo_cong_ty_v1()',
      'app_private.sale_org_wide_permission_v1(uuid,text)', 'app_private.buildings_khoa_nguoi_dung_ten_v1()']) {
      for (const role of ['anon', 'authenticated', 'service_role']) expect(await can(role, fn)).toBe(false);
    }
    expect((await db.query("SELECT 1 FROM pg_proc WHERE proname='get_my_available_rooms'")).rows).toHaveLength(1);
  });
});

describe('tiền kiểm và hậu kiểm md5 của file migration', () => {
  const bodyMd5 = (name: string) => {
    const m = new RegExp(`CREATE OR REPLACE FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?AS \\$fn\\$([\\s\\S]*?)\\$fn\\$`).exec(sql);
    if (!m) throw new Error(name);
    return createHash('md5').update(m[1]).digest('hex');
  };
  it('mỗi md5 ghim trong file là md5 đúng thân của file', () => {
    const post = /DO \$sau\$[\s\S]*?\$sau\$;/.exec(sql)![0];
    const pins = [...post.matchAll(/\('((?:public|app_private)\.\w+)\([^']*\)', '([0-9a-f]{32})'\)/g)];
    expect(pins.length).toBe(17);
    for (const [, name, pin] of pins) expect(pin, name).toBe(bodyMd5(name));
    const pre = /DO \$truoc\$[\s\S]*?\$truoc\$;/.exec(sql)![0];
    for (const name of ['public.get_public_available_rooms', 'app_private.public_sale_rooms_payload_v1', 'public.hermes_available_rooms_page_v1',
      'public.zalo_sale_advice_delivery_v1', 'public.get_sale_room_inventory_v1', 'public.get_my_available_rooms']) {
      expect(pre.includes(`'${bodyMd5(name)}'`), name).toBe(true);
    }
  });

  it('thân đang chạy khác thân đã rà ⇒ dừng ngay ở tiền kiểm, không ghi gì', async () => {
    const other = await freshDb();
    try {
      await expect(other.exec(sql)).rejects.toThrow(/KHÁC thân đã rà/);
      expect(await ownerOf(other, TOA_45)).toBe(NATHAN);
      expect((await other.query("SELECT 1 FROM pg_proc WHERE proname='org_building_owner_v1'")).rows).toHaveLength(0);
    } finally { await other.close(); }
  });

  it('chạy lại CẢ FILE sau khi đã áp: tiền kiểm nhận thân của file, hậu kiểm (thân, quyền, bảng, trigger, 45/3 TTT) đạt', async () => {
    await db.exec(sql);
    expect(await ownerOf(db, TOA_45)).toBe(CHU);
  });
});

// Định nghĩa SỐNG của get_sale_room_inventory_v1 và get_my_available_rooms(uuid) nay ở migration Sale đợt 3
// 20261125165113_coc_thu_chi_chan_0d_va_khoi_da_coc_tren_dot_giu_cho.sql: thân production (thân của file đợt 2 này + vá
// has_deposit_hold của #499) thêm một khoá deposit_hold. Chạy lại các khẳng định công ty / quyền ở trên trên đúng hai thân
// đó (bảng room_next_claims tối thiểu cho has_deposit_hold, khối deposit_hold giả có dấu để thấy khoá đi đâu).
const LIVE_FILE = 'supabase/migrations/20261125165113_coc_thu_chi_chan_0d_va_khoi_da_coc_tren_dot_giu_cho.sql';
const liveSql = readFileSync(LIVE_FILE, 'utf8').replace(/\r\n/g, '\n');
const liveReaders = /-- 3\. Bảng nội bộ[\s\S]*?(?=-- 5\. Hậu kiểm)/.exec(liveSql)![0];

async function prepareLiveReaders(live: PGlite, readers = liveReaders) {
  await live.exec(behaviourSql);
  await live.exec(`
    CREATE TABLE public.room_next_claims(organization_id uuid, room_id uuid, status text);
    CREATE FUNCTION app_private.room_deposit_hold_json_v1(p_organization_id uuid, p_room_id uuid, p_detail boolean) RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT jsonb_build_object('marker', 'khoi-coc', 'room', p_room_id, 'detail', p_detail) $$;
    INSERT INTO public.room_next_claims VALUES ('${ORG}', '${P_THUE}', 'LIVE');`);
  await live.exec(readers);
}

describe('định nghĩa sống của hai reader (Sale đợt 3, 20261125165113) giữ nguyên ranh giới công ty / quyền của đợt 2', () => {
  let live: PGlite;
  beforeAll(async () => {
    live = await freshDb();
    await prepareLiveReaders(live);
  }, 60_000);
  afterAll(async () => { await live?.close(); });

  it('hai reader trong file đợt 3 là bản thay thế của hai reader trong file này', () => {
    expect(liveReaders).toContain('CREATE OR REPLACE FUNCTION public.get_sale_room_inventory_v1(');
    expect(liveReaders).toContain('CREATE OR REPLACE FUNCTION public.get_my_available_rooms(p_organization_id uuid DEFAULT NULL)');
  });

  it('«Phòng trống»: cùng phòng chào được theo công ty; không quyền ⇒ rỗng; công ty khác ⇒ 42501; chưa đăng nhập ⇒ NULL', async () => {
    const ql = await myRooms(live, QUANLY, ORG);
    expect(offered(ql)).toEqual([P_TRONG, P_45, P_PASS].sort());
    expect(offered(await myRooms(live, CHU, ORG))).toEqual(offered(ql));
    expect(offered(await myRooms(live, VIEWER, ORG))).toEqual(offered(ql));
    expect((await myRooms(live, NOPERM, ORG))?.rooms).toEqual([]);
    await expect(myRooms(live, QUANLY, ORG_B)).rejects.toThrow(/my_available_rooms_not_member/);
    expect((await asUser<{ p: unknown }>(live, null, 'SELECT public.get_my_available_rooms() p')).rows[0].p).toBeNull();
  });

  it('bảng nội bộ: cài đặt chung + cờ quyền như đợt 2; phòng rented có has_deposit_hold và khối deposit_hold, link công khai không có', async () => {
    const inv = async (uid: string) => (await asUser<{ p: Record<string, unknown> & { rooms: Room[] } }>(live, uid, 'SELECT public.get_sale_room_inventory_v1($1) p', [ORG])).rows[0].p;
    const q = await inv(QUANLY);
    expect(q).toMatchObject({ settings_owner_id: CHU, can_manage_account_settings: true, sale_policy: 'Điện 3.500/kWh',
      contact: { name: 'Hotline chung', phone: '0911111111' } });
    expect((await inv(VIEWER)).can_manage_account_settings).toBe(false);
    expect((await inv(QL_TOA)).can_manage_account_settings).toBe(false);
    const thue = q.rooms.find(r => r.id === P_THUE);
    expect(thue).toMatchObject({ status_public: 'rented', has_deposit_hold: true, deposit_hold: { marker: 'khoi-coc', room: P_THUE, detail: false } }); // quản lý không có deposits.view
    expect(q.rooms.find(r => r.id === P_TRONG)).toMatchObject({ has_deposit_hold: false, deposit_hold: null });
    expect(JSON.stringify(await page(live, 'demo'))).not.toContain('deposit_hold');
  });
});

// Ảnh phòng trống (20261221022531) vá ba hàm đọc bằng pg_get_functiondef + replace trên thân đang chạy. Nền nó cần: hai reader
// sống của Sale đợt 3 (kèm vá get_my_available_rooms của 20261126030341), cột thang máy / bậc hoa hồng của toà, dịch vụ theo
// công ty; dữ liệu dịch vụ của toà A1 có cả dòng tắt và dòng công ty khác để thấy bộ lọc. Dùng chung cho ca ảnh phòng trống
// và ca «Phòng trống» đợt 3 (áp SAU 20261221022531).
const ANH_PHONG_TRONG_FILE = 'supabase/migrations/20261221022531_anh_phong_trong_phi_hoa_hong.sql';
const anhPhongTrongSql = readFileSync(ANH_PHONG_TRONG_FILE, 'utf8').replace(/\r\n/g, '\n');

async function prepareAnhPhongTrong(target: PGlite) {
  // Sau đợt 3, bản đối chiếu phiếu cọc còn thay một điều kiện của get_my_available_rooms.
  const reconcile = readFileSync('supabase/migrations/20261126030341_coc_doi_chieu_theo_dot.sql', 'utf8').replace(/\r\n/g, '\n');
  const patch = /'public\.get_my_available_rooms\(uuid\)'::regprocedure,\s*\$a\$([\s\S]*?)\$a\$,\s*\$b\$([\s\S]*?)\$b\$/.exec(reconcile)!;
  await prepareLiveReaders(target, liveReaders.replace(patch[1], patch[2]));
  await target.exec(`
    ALTER TABLE public.buildings ADD COLUMN has_elevator boolean DEFAULT true,
      ADD COLUMN commission_tiers jsonb DEFAULT '[{"min_months":6,"max_months":9,"rate_percent":47,"private":"ẩn"}]';
    ALTER TABLE public.services ADD COLUMN organization_id uuid, ADD COLUMN fee_type text;
    ALTER TABLE public.building_services ADD COLUMN organization_id uuid;
    INSERT INTO public.services(id,organization_id,unit,unit_price,fee_type) VALUES
      ('${id(991)}','${ORG}','Người',101,'TIEN_NUOC'), ('${id(992)}','${ORG}','Phòng',202,'TIEN_PHI_DICH_VU'),
      ('${id(993)}','${ORG_B}','Người',303,'TIEN_NUOC'), ('${id(994)}','${ORG}','Người',404,'TIEN_NUOC'),
      ('${id(995)}','${ORG_B}','kWh',1,'TIEN_DIEN'), ('${id(996)}','${ORG}','kWh',2,'TIEN_DIEN'),
      ('${id(997)}','${ORG}','kWh',505,'TIEN_DIEN');
    INSERT INTO public.building_services(building_id,service_id,organization_id,is_active,unit_price_override) VALUES
      ('${TOA_A1}','${id(991)}','${ORG}',true,111), ('${TOA_A1}','${id(992)}','${ORG}',true,null),
      ('${TOA_A1}','${id(993)}','${ORG}',true,null), ('${TOA_A1}','${id(994)}','${ORG}',false,null),
      ('${TOA_A1}','${id(995)}','${ORG}',true,null), ('${TOA_A1}','${id(996)}','${ORG_B}',true,null),
      ('${TOA_A1}','${id(997)}','${ORG}',true,555);
  `);
}

describe('Thông tin in ảnh phòng trống theo đúng phạm vi trang Sale', () => {
  it('đọc cùng dữ liệu qua link, CRM và Zalo, chỉ lấy dịch vụ đang bật và các trường đã duyệt', async () => {
    const local = await freshDb();
    try {
      await prepareAnhPhongTrong(local);
      await local.exec(anhPhongTrongSql);
      await local.exec(anhPhongTrongSql);
      // Đối chiếu cả ba thân đã triển khai, kể cả hai hàm nằm sau chốt đầu tiên khi chạy lại file cũ.
      const hashes = await local.query<{ name: string; digest: string }>(`
        SELECT proname AS name, md5(replace(prosrc, chr(13), '')) AS digest FROM pg_catalog.pg_proc
        WHERE oid IN ('public.get_public_available_rooms(text)'::regprocedure,
          'public.get_my_available_rooms(uuid)'::regprocedure,
          'public.get_sale_room_inventory_v1(uuid,uuid,uuid)'::regprocedure)`);
      expect(Object.fromEntries(hashes.rows.map(r => [r.name, r.digest]))).toEqual({
        get_public_available_rooms: '82cc6bfe7e952c6b1fb53f362e466179',
        get_my_available_rooms: '7cf629e423d28409edfbbfa180301922',
        get_sale_room_inventory_v1: '4d50730aa9d8a5eaaf6f96fe5bd3b9b0',
      });
      const preflight = /DO \$truoc\$[\s\S]*?\$truoc\$;/.exec(sql)![0];
      await expect(local.exec(preflight)).rejects.toMatchObject({
        code: '55000',
        message: 'public.get_public_available_rooms(text) KHÁC thân đã rà (md5 82cc6bfe7e952c6b1fb53f362e466179) — DỪNG, đối chiếu thân đang chạy',
      });
      const bangSale = async () => (await asUser<{ p: Page & { server_now?: string } }>(local, QUANLY, 'SELECT public.get_sale_room_inventory_v1($1) p', [ORG])).rows[0].p;
      const truocMotLuot = await bangSale();
      // Bản tính một lượt là thân ĐANG CHẠY: áp cả tệp hai lượt (tiền kiểm đòi đúng md5 ở trên), bảng Sale phải y hệt.
      await local.exec(latestMigrationFunction('app_private.sale_room_fact_key_v1'));
      const truocCoKhoa = await bangSale();
      await local.exec(`CREATE TABLE public.income_expenses(id uuid, organization_id uuid, room_id uuid, contract_id uuid, type text, approval_status text,
        deleted_at timestamptz)`);
      const motLuot = readFileSync('supabase/migrations/20261223024731_phong_trong_tinh_mot_luot.sql', 'utf8').replace(/\r\n/g, '\n');
      await local.exec(motLuot);
      await local.exec(motLuot);
      const sale = await bangSale();
      expect({ ...sale, server_now: null }).toEqual({ ...truocCoKhoa, server_now: null });
      expect(sale.rooms.length).toBe(truocMotLuot.rooms.length);
      expect(sale.rooms.length).toBeGreaterThan(2);
      for (const result of [await page(local,'demo'), await myRooms(local,QUANLY,ORG), sale, await bot(local)]) {
        expect(result?.buildings.find(b=>b.id===TOA_A1)?.elec_rate).toBe(555);
        expect(result?.buildings.find(b=>b.id===TOA_A1)?.image_terms).toEqual({
          elevator:true,water:111,service:202,tiers:[{min_months:6,max_months:9,rate_percent:47}],
        });
        expect(result?.buildings.some(b=>b.id===TOA_B1)).toBe(false);
      }
      expect((await bot(local,ORG_B)).buildings.find(b=>b.id===TOA_B1)?.image_terms).toBeNull();
      expect(await page(local,'unknown-token')).toBeNull();
      await local.exec("UPDATE public.public_room_share_tokens SET revoked=true WHERE token='demo'");
      expect(await page(local,'demo')).toBeNull();
    } finally {await local.close();}
  },60000);
});

// Định nghĩa SỐNG của get_public_available_rooms nay ở «Phòng trống» đợt 3 (20261227032038): phòng đã thuê chỉ còn khoá sơ
// đồ tầng cần, không cụm quản lý (areas / area_ids), lớp chính sách chỉ cho phòng còn chào; giữ nguyên văn hai phép thay của
// ảnh phòng trống 20261221022531 (image_terms, lọc dịch vụ điện theo công ty). Đo trên CÙNG dữ liệu: trang của thân đang chạy
// (đợt 2 + 20261221022531, md5 82cc6bfe… như production 27/12/2026) chụp TRƯỚC, rồi chạy CẢ file đợt 3 hai lượt (tiền kiểm nhận
// thân đang chạy rồi thân của chính nó, hậu kiểm đọc hình payload trên link 'demo'). Lớp chính sách là thân thật của
// 20261021063721 (ghim ngày hết hạn giả).
describe('định nghĩa sống của link công khai («Phòng trống» đợt 3, 20261227032038): rút gọn phòng đã thuê, bỏ cụm quản lý', () => {
  const RUT_GON_FILE = 'supabase/migrations/20261227032038_phong_trong_cong_khai_rut_gon.sql';
  const rutGonSql = readFileSync(RUT_GON_FILE, 'utf8').replace(/\r\n/g, '\n');
  // Thân production đo 27/12/2026 = thân 20261125034429 + hai phép thay của 20261221022531 (ca ảnh phòng trống ở trên đo lại).
  const DANG_CHAY_MD5 = '82cc6bfe7e952c6b1fb53f362e466179';
  const bodyMd5 = (text: string) => createHash('md5').update(
    /CREATE OR REPLACE FUNCTION public\.get_public_available_rooms\([\s\S]*?AS \$fn\$([\s\S]*?)\$fn\$/.exec(text)![1]).digest('hex');
  const liveMd5 = async (target: PGlite) => (await target.query<{ m: string }>(
    "SELECT md5(replace(prosrc, chr(13), '')) m FROM pg_proc WHERE oid = 'public.get_public_available_rooms(text)'::regprocedure")).rows[0].m;
  const A1_TERMS = { elevator: true, water: 111, service: 202, tiers: [{ min_months: 6, max_months: 9, rate_percent: 47 }] };
  const OVERLAY_FILE = 'supabase/migrations/20261021063721_sale_room_timed_policy_v1.sql';
  const overlaySql = /CREATE OR REPLACE FUNCTION app_private\.room_sale_policy_overlay_v1\([\s\S]*?\$fn\$;/
    .exec(readFileSync(OVERLAY_FILE, 'utf8').replace(/\r\n/g, '\n'))![0];
  const HET_HAN = '2099-01-01T00:00:00+00:00';
  const LISTED = ['free', 'soon', 'pass'];
  let live: PGlite;
  let before: Page & Record<string, unknown>;
  let after: Page & Record<string, unknown>;
  let botBefore: Page;
  let md5Before: string;
  const withoutNow = ({ server_now: _now, ...rest }: Record<string, unknown>) => rest;
  beforeAll(async () => {
    live = await freshDb();
    await prepareAnhPhongTrong(live);
    await live.exec(anhPhongTrongSql);
    await live.exec(`
      ${overlaySql}
      CREATE OR REPLACE FUNCTION app_private.room_sale_policy_active_text_v1(p_org uuid, p_room uuid, p_at timestamptz) RETURNS text
        LANGUAGE sql STABLE AS $$ SELECT CASE WHEN p_room IN ('${P_TRONG}','${P_THUE}') THEN 'KM thử' END $$;
      CREATE OR REPLACE FUNCTION app_private.room_sale_policy_current_v1(p_org uuid, p_room uuid, p_at timestamptz) RETURNS jsonb
        LANGUAGE sql STABLE AS $$ SELECT CASE WHEN p_room IN ('${P_TRONG}','${P_THUE}') THEN jsonb_build_object('ends_at', '${HET_HAN}') END $$;
      -- Mốc chính sách gần nhất thuộc phòng ĐÃ THUÊ (+1 ngày); phòng còn chào có mốc +2 ngày.
      INSERT INTO app_private.room_sale_policies_v1 VALUES
        ('${id(951)}','${ORG}','${P_THUE}',NULL,now() + interval '1 day',now() + interval '3 days'),
        ('${id(952)}','${ORG}','${P_TRONG}',NULL,now() - interval '1 day',now() + interval '2 days');
      UPDATE public.rooms SET sale_bonus_note = 'Thưởng sale bí mật 500k';
      -- Toà thiếu quận nằm trong cụm quản lý «Tân Bình»: trang cũ lấy tên cụm làm quận.
      UPDATE public.buildings SET district = NULL, ward = 'Phường 1', floor_layouts = NULL WHERE id = '${TOA_A1}';
      UPDATE public.buildings SET district = 'Quận 1', floor_layouts = NULL WHERE id = '${TOA_45}';
      INSERT INTO public.area_buildings VALUES ('${TOA_A1}','${id(601)}','${ORG}');`);
    md5Before = await liveMd5(live);
    before = (await page(live, 'demo')) as Page & Record<string, unknown>;
    botBefore = await bot(live);
    await live.exec(rutGonSql);
    await live.exec(rutGonSql);
    after = (await page(live, 'demo')) as Page & Record<string, unknown>;
  }, 120_000);
  afterAll(async () => { await live?.close(); });

  it('đo đúng thân: trước là thân đang chạy (đợt 2 + ảnh phòng trống, có cụm quản lý), sau là thân của file đợt 3', async () => {
    expect(md5Before).toBe(DANG_CHAY_MD5);
    expect(before.areas).toEqual([{ id: id(601), name: 'Tân Bình' }]);
    expect(before.buildings.find(b => b.id === TOA_A1)?.area_ids).toEqual([id(601)]);
    expect(await liveMd5(live)).toBe(bodyMd5(rutGonSql));
  });

  it('giữ nguyên phần của 20261221022531: toà A1 vẫn có image_terms và đơn giá điện lọc theo công ty, trên link và bot Zalo', async () => {
    for (const p of [before, after]) expect(p.buildings.find(b => b.id === TOA_A1)).toMatchObject({ elec_rate: 555, image_terms: A1_TERMS });
    expect(after.buildings.length).toBeGreaterThan(0);
    expect(after.buildings.every(b => 'image_terms' in b && 'elec_rate' in b)).toBe(true);
    expect((await bot(live)).buildings.find(b => b.id === TOA_A1)).toMatchObject({ elec_rate: 555, image_terms: A1_TERMS });
    // Thân trong file chứa nguyên văn hai đoạn thay của 20261221022531 (mỗi đoạn đúng một lần), không còn điều kiện điện cũ.
    const constant = (name: string) => new RegExp(`(?<![a-z_])${name} constant text := \\$(old|new)\\$([\\s\\S]*?)\\$\\1\\$;`).exec(anhPhongTrongSql)![2];
    const body = /CREATE OR REPLACE FUNCTION public\.get_public_available_rooms\([\s\S]*?AS \$fn\$([\s\S]*?)\$fn\$/.exec(rutGonSql)![1];
    for (const name of ['replacement', 'electric_scoped']) expect(body.split(constant(name)).length, name).toBe(2);
    expect(body.split(constant('electric_anchor')).length).toBe(1);
  });

  it('phòng đã thuê chỉ còn id/toà/tầng/tên/mã/diện tích/loại + trạng thái; bốn khoá client bắt buộc để null', () => {
    expect(after.rooms.find(r => r.id === P_THUE)).toStrictEqual({ id: P_THUE, building_id: TOA_A1, floor: 1, name: '102', code: 'A1-102',
      area: 25, room_type: '1PN', status_public: 'rented', sale_state: 'RENTED', rent_price: null, max_occupants: null, description: null,
      avail_date: null });
  });

  it('phòng còn chào, thứ tự phòng, toà (trừ area_ids), liên hệ, chính sách giữ nguyên so với thân đang chạy; không còn areas', () => {
    expect(after).not.toHaveProperty('areas');
    expect(after.rooms.map(r => r.id)).toEqual(before.rooms.map(r => r.id));
    expect(after.rooms.filter(r => LISTED.includes(r.status_public))).toEqual(before.rooms.filter(r => LISTED.includes(r.status_public)));
    expect(after.rooms.find(r => r.id === P_TRONG)).toMatchObject({ rent_price: 4000000, images: ['a.jpg'], sale_note: 'Giảm 200k\nKM thử',
      sale_note_base: 'Giảm 200k', active_policy_text: 'KM thử', active_policy_ends_at: HET_HAN });
    expect(after.buildings).toEqual(before.buildings.map(({ area_ids: _areaIds, ...b }) => b));
    expect(after.buildings.some(b => 'area_ids' in b)).toBe(false);
    const { areas: _areas, next_policy_boundary_at: boundaryBefore, rooms: _r1, buildings: _b1, ...restBefore } = withoutNow(before);
    const { next_policy_boundary_at: boundaryAfter, rooms: _r2, buildings: _b2, ...restAfter } = withoutNow(after);
    expect(restAfter).toEqual(restBefore);
    expect(restAfter).toMatchObject({ contact: { name: 'Hotline chung', phone: '0911111111' }, sale_policy: 'Điện 3.500/kWh' });
    // Mốc đọc lại theo chính sách chỉ còn tính phòng còn chào: mốc của phòng đã thuê (+1 ngày) không còn đánh thức trang.
    expect(Date.parse(String(boundaryAfter)) - Date.parse(String(boundaryBefore))).toBeGreaterThan(20 * 3_600_000);
  });

  it('thưởng sale và cụm quản lý không ra link công khai, bot Zalo; bot vẫn đủ phòng chào, areas = [] giữ khoá', async () => {
    const text = JSON.stringify(after);
    for (const secret of ['sale_bonus_note', 'Thưởng sale bí mật', 'area_ids', 'Tân Bình']) expect(text).not.toContain(secret);
    expect(JSON.stringify(before)).not.toContain('Thưởng sale bí mật');
    const z = await bot(live);
    expect(z).toMatchObject({ pages: 1, areas: [] });
    expect(z.rooms).toEqual(botBefore.rooms);
    expect(z.buildings).toEqual(botBefore.buildings.map(({ area_ids: _areaIds, ...b }) => b));
    expect(JSON.stringify(z)).not.toContain('Thưởng sale bí mật');
  });

  it('bộ đọc hiện tại của trang công khai (zod + lớp chính sách theo giờ) nhận payload mới; toà thiếu quận hiện «Khác», không lấy tên cụm hay phường', () => {
    const map = (value: unknown) => projectTimedRoomSaleRead(parseTimedRoomSaleRead(value, false, 0, 0), 0);
    const cu = map(before), moi = map(after);
    // Từ #805 web chỉ lấy quận (`district`), trống là «Khác»: payload cũ còn cụm «Tân Bình» cũng không hiện ra nữa.
    expect(cu.find(b => b.id === TOA_A1)?.district).toBe('Khác');
    const a1 = moi.find(b => b.id === TOA_A1)!;
    expect(a1.district).toBe('Khác');
    expect(moi.find(b => b.id === TOA_45)?.district).toBe('Quận 1');
    // Sơ đồ tầng vẫn vẽ phòng đã thuê; số phòng / số phòng trống như cũ; giá, khuyến mãi của phòng còn chào như cũ.
    expect(a1.rooms.find(r => r.id === P_THUE)).toMatchObject({ status: 'rented', area: 25, type: '1PN', price: 0, images: [], amenities: [] });
    expect(a1.floors.flatMap(f => f.rooms.map(r => r.id)).sort()).toEqual(cu.find(b => b.id === TOA_A1)!.floors.flatMap(f => f.rooms.map(r => r.id)).sort());
    expect(moi.map(b => [b.id, b.total, b.freeCount])).toEqual(cu.map(b => [b.id, b.total, b.freeCount]));
    const listed = (bs: typeof cu) => bs.flatMap(b => b.rooms).filter(r => r.status !== 'rented')
      .map(({ buildingArea: _area, ...r }) => r);
    expect(listed(moi)).toEqual(listed(cu));
  });

  it('tiền kiểm dừng khi thân đang chạy khác thân đã rà (kể cả thân đợt 2 trần, chưa có ảnh phòng trống) hoặc có hàm khác gọi trang công khai; không ghi gì', async () => {
    const other = await freshDb();
    try {
      await prepareAnhPhongTrong(other);
      await other.exec(anhPhongTrongSql);
      await other.exec(`CREATE FUNCTION public.doc_trang_moi(p text) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.get_public_available_rooms(p) $$`);
      await expect(other.exec(rutGonSql)).rejects.toThrow(/chưa rà: doc_trang_moi\(text\)/);
      expect(await liveMd5(other)).toBe(DANG_CHAY_MD5);
      await other.exec('DROP FUNCTION public.doc_trang_moi(text)');
      // Thân đợt 2 trần (20261125034429, chưa vá image_terms / lọc điện): áp file này lên đó sẽ làm mất phần ảnh phòng trống.
      await other.exec(/CREATE OR REPLACE FUNCTION public\.get_public_available_rooms\([\s\S]*?\$fn\$[\s\S]*?\$fn\$;/.exec(sql)![0]);
      await expect(other.exec(rutGonSql)).rejects.toThrow(`KHÁC thân đã rà (md5 ${bodyMd5(sql)})`);
      expect(await liveMd5(other)).toBe(bodyMd5(sql));
      await other.exec("CREATE OR REPLACE FUNCTION public.get_public_available_rooms(p_token text) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$");
      await expect(other.exec(rutGonSql)).rejects.toThrow(/KHÁC thân đã rà/);
    } finally { await other.close(); }
  });

  it('md5 ghim trong file: tiền kiểm nhận thân đang chạy (đợt 2 + 20261221022531) và thân của file, không nhận thân đợt 2 trần; hậu kiểm ghim thân của file', () => {
    const pre = /DO \$truoc\$[\s\S]*?\$truoc\$;/.exec(rutGonSql)![0], post = /DO \$sau\$[\s\S]*?\$sau\$;/.exec(rutGonSql)![0];
    expect(pre).toContain(`'${DANG_CHAY_MD5}'`);
    expect(pre).toContain(`'${bodyMd5(rutGonSql)}'`);
    expect(pre).not.toContain(`'${bodyMd5(sql)}'`);
    expect(post).toContain(`'${bodyMd5(rutGonSql)}'`);
    expect(rutGonSql).toMatch(/REVOKE ALL ON FUNCTION public\.get_public_available_rooms\(text\) FROM PUBLIC;\nGRANT EXECUTE ON FUNCTION public\.get_public_available_rooms\(text\) TO anon, authenticated, service_role;/);
  });

  // Áp file này lên production làm câu dừng khi chạy lại 20261125034429 đổi md5 (82cc6bfe… ⇒ thân của file này); mục miễn trừ
  // trong migration-policy.json phải ghim đúng câu mới và trỏ sang file này. Ca chạy trên database thử nên chỉ bắt mục policy bị
  // sửa sai ngay trên máy; lượt đo production là job security-gates của main (check-forward-migration-idempotent).
  it('chạy lại 20261125034429 trên thân đợt 3 dừng ở tiền kiểm đúng câu ghim trong migration-policy.json', async () => {
    const policy = JSON.parse(readFileSync('supabase/migration-policy.json', 'utf8')) as {
      idempotencyExceptions: { file: string; sha256: string; expectedSqlState: string; expectedMessage: string;
        supersededBy?: { file: string; sha256: string; appliedEvidencePath?: string } }[];
    };
    const entry = policy.idempotencyExceptions.find(e => e.file === '20261125034429_sale_phong_theo_cong_ty.sql')!;
    expect(entry.supersededBy).toEqual(expect.objectContaining({ file: '20261227032038_phong_trong_cong_khai_rut_gon.sql',
      sha256: createHash('sha256').update(readFileSync(RUT_GON_FILE, 'utf8'), 'utf8').digest('hex'),
      appliedEvidencePath: 'docs/generated/schema-change-evidence/20261227032038_phong_trong_cong_khai_rut_gon.json' }));
    expect(JSON.parse(readFileSync('docs/generated/schema-change-evidence/20261227032038_phong_trong_cong_khai_rut_gon.json', 'utf8')))
      .toMatchObject({ file: 'supabase/migrations/20261227032038_phong_trong_cong_khai_rut_gon.sql', sha256: entry.supersededBy!.sha256, environment: 'prod' });
    expect(entry.expectedMessage).toContain(`(md5 ${bodyMd5(rutGonSql)})`);
    const preflight = /DO \$truoc\$[\s\S]*?\$truoc\$;/.exec(sql)![0];
    await expect(live.exec(preflight)).rejects.toMatchObject({ code: entry.expectedSqlState, message: entry.expectedMessage });
    expect(await liveMd5(live)).toBe(bodyMd5(rutGonSql));
  });
});
