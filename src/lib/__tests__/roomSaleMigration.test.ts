import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const sql = readFileSync('supabase/migrations/20260928021213_room_sale_workflow_facts.sql', 'utf8');
// Reader hiện hành = 0928 + chính sách sale chung (thêm khoá sale_policy, thân hàm giữ nguyên):
// mọi ca dưới đây chạy trên bản sau cùng để chứng minh migration sau không làm trôi sale facts.
const salePolicySql = readFileSync('supabase/migrations/20261010022101_public_room_sale_policy.sql', 'utf8');
// Định nghĩa sống của fact/reader trong app (lock tạm 10/10): mọi ca dưới đây chạy trên bản này.
const saleLockSql = readFileSync('supabase/migrations/20261010114500_giu_cho_ten_goi_nho_va_lock_tam_phong.sql', 'utf8');
// Reader trong app hiện hành: bản lock tạm + cột Tình trạng gõ tay (sale_status_note).
const statusNoteSql = readFileSync('supabase/migrations/20261010160612_room_sale_status_note.sql', 'utf8');

// Historical migrations below still build/replay their original schema. Reader
// assertions run the latest exact function and its real policy dependencies.
const migrationCorpus = readdirSync('supabase/migrations').filter(file => file.endsWith('.sql')).sort().reverse()
  .map(file => ({ file, sql: readFileSync(join('supabase/migrations', file), 'utf8') }));
function liveDefinitionOf(qualified: string): { file: string; sql: string } {
  const pattern = new RegExp('CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+' + qualified.replace(/\./g, '\\.')
    + '\\s*\\([\\s\\S]*?\\bAS\\s+(\\$[a-zA-Z_]*\\$)[\\s\\S]*?\\1\\s*;', 'i');
  for (const migration of migrationCorpus) {
    const match = migration.sql.match(pattern);
    if (match) return { file: migration.file, sql: match[0].replace(/^CREATE FUNCTION/i, 'CREATE OR REPLACE FUNCTION') };
  }
  throw new Error('Missing live function: ' + qualified);
}
async function installLiveSaleReader() {
  const tablePattern = /CREATE TABLE IF NOT EXISTS app_private\.room_sale_policies_v1\([\s\S]*?\n\);/;
  const table = migrationCorpus.map(migration => migration.sql.match(tablePattern)?.[0]).find(Boolean);
  if (!table) throw new Error('Missing live room policy table definition');
  await db.exec(table);
  for (const name of ['app_private.room_sale_policy_json_v1', 'app_private.room_sale_policy_current_v1',
    'app_private.room_sale_policy_active_text_v1', 'app_private.room_sale_policy_overlay_v1',
    'public.get_my_available_rooms']) {
    // Bản sống nhận p_organization_id (đợt 2 Sale phòng); file cũ tạo lại bản () ⇒ bỏ để lời gọi không mơ hồ.
    if (name === 'public.get_my_available_rooms') await db.exec('DROP FUNCTION IF EXISTS public.get_my_available_rooms()');
    await db.exec(liveDefinitionOf(name).sql);
  }
  // Đo định nghĩa SỐNG: «Phòng trống» theo công ty (đợt 2 Sale phòng). Bản () trong các file lịch sử chỉ để chúng chạy lại.
  expect('supabase/migrations/' + liveDefinitionOf('public.get_my_available_rooms').file)
    // Đợt 3 Sale phòng: bản sống thêm khoá deposit_hold (khối «đang giữ bằng cọc», đo ở cocThuChiMigration.test.ts).
    .toBe('supabase/migrations/20261125165113_coc_thu_chi_chan_0d_va_khoi_da_coc_tren_dot_giu_cho.sql');
}

const db = new PGlite();
const owner = '00000000-0000-4000-8000-000000000010';
const org = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const building = '00000000-0000-4000-8000-000000000011';
const room = '00000000-0000-4000-8000-000000000012';
const contract = '00000000-0000-4000-8000-000000000013';
interface Payload { buildings: unknown[]; rooms: Array<Record<string, unknown>>; contact: unknown }
async function read(kind = 'public'): Promise<Payload | null> {
  if (kind === 'copilot' || kind === 'zalo') return (await db.query<{ payload: Payload }>(
    `SELECT public.${kind === 'copilot' ? 'copilot_available_rooms_v1' : 'zalo_phong_trong_cho_worker_v1'}($1) AS payload`, [org])).rows[0].payload;
  const result = await db.query<{ payload: Payload | null }>(kind === 'public'
    ? `SELECT public.get_public_available_rooms('valid-link') AS payload`
    : `SELECT public.get_my_available_rooms() AS payload`);
  return result.rows[0].payload;
}
async function roomFact(kind = 'public') { return (await read(kind))?.rooms.find((r) => r.id === room); }
async function snapshot() {
  return (await db.query(`SELECT (SELECT jsonb_agg(to_jsonb(r)) FROM public.rooms r) rooms,
    (SELECT jsonb_agg(to_jsonb(c)) FROM public.contracts c) contracts,
    (SELECT jsonb_agg(to_jsonb(t)) FROM public.room_turnovers t) turnovers,
    (SELECT jsonb_agg(to_jsonb(m)) FROM public.money m) money`)).rows;
}

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;
    CREATE SCHEMA auth;CREATE SCHEMA app_private;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.actor',true),'')::uuid $$;
    CREATE FUNCTION public.org_today_v1(uuid) RETURNS date LANGUAGE sql STABLE AS $$ SELECT CASE WHEN $1='${other}' THEN DATE '2026-09-29' ELSE DATE '2026-09-28' END $$;
    CREATE TABLE public.staff_assignments(staff_id uuid,user_id uuid);
    CREATE TABLE public.public_room_settings(owner_id uuid,soon_days integer,hotline_id uuid);
    CREATE TABLE public.public_room_share_tokens(owner_id uuid,token text,revoked boolean);
    CREATE TABLE public.buildings(id uuid PRIMARY KEY,organization_id uuid,user_id uuid,name text,code text,district text,ward text,
      street_address text,province text,total_floors integer,floor_layouts jsonb,images jsonb,
      public_contact_name text,public_contact_phone text,public_map_url text,public_lift_type text,is_virtual boolean,deleted_at timestamptz,
      has_elevator boolean,commission_tiers jsonb);
    CREATE TABLE public.rooms(id uuid PRIMARY KEY,organization_id uuid,building_id uuid,floor integer,name text,code text,area numeric,
      rent_price numeric,deposit_amount numeric,max_occupants integer,amenities jsonb,images jsonb,description text,
      sale_note text,sale_bonus_note text,room_type text,status text,deleted_at timestamptz);
    CREATE TABLE public.contracts(id uuid,organization_id uuid,room_id uuid,status text,start_date date,
      expected_move_out_date date,end_date date,actual_end_date date,deleted_at timestamptz,customer_name text);
    CREATE TABLE public.room_turnovers(id uuid,organization_id uuid,room_id uuid,status text,expected_ready_on date,epoch integer,source_contract_id uuid);
    CREATE TABLE public.room_pass_listings(id uuid,room_id uuid,user_id uuid,active boolean,contact_manager boolean,
      contact_name text,contact_phone text,sale_policy text,pass_price numeric,avail_date date,organization_id uuid DEFAULT '${org}');
    CREATE TABLE public.holds(room_id uuid);
    CREATE TABLE public.room_next_claims(organization_id uuid,room_id uuid,status text);
    CREATE TABLE public.money(id integer PRIMARY KEY,amount numeric);
    CREATE FUNCTION public.room_has_holding_deposit(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT 1 FROM public.holds WHERE room_id=$1) $$;
    CREATE TABLE public.areas(id uuid,user_id uuid,name text,deleted_at timestamptz);
    CREATE TABLE public.area_buildings(building_id uuid,area_id uuid);
    -- Cột mà link công khai sống đọc cho image_terms / đơn giá điện theo công ty (ảnh phòng trống 20261221022531).
    CREATE TABLE public.building_services(building_id uuid,service_id uuid,is_active boolean,unit_price_override numeric,organization_id uuid);
    CREATE TABLE public.services(id uuid,unit text,unit_price numeric,type text,deleted_at timestamptz,organization_id uuid,fee_type text);
    CREATE TABLE public.hotlines(id uuid,user_id uuid,name text,phone_number text,is_active boolean,created_at timestamptz);
    -- Match existing authenticated reader ACL; replacement must retain it.
    -- Đợt 2 Sale phòng: «Phòng trống» theo công ty (my_org_ids), lọc toà theo quyền xem, hotline theo người đứng tên chung.
    CREATE FUNCTION public.my_org_ids() RETURNS uuid[] LANGUAGE sql STABLE AS $$ SELECT CASE WHEN auth.uid() IS NULL THEN ARRAY[]::uuid[]
      ELSE ARRAY(SELECT DISTINCT organization_id FROM public.buildings WHERE organization_id IS NOT NULL ORDER BY 1) END $$;
    CREATE FUNCTION app_private.sale_room_can_v1(uuid,uuid,text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid() IS NOT NULL AND $1=ANY(public.my_org_ids()) $$;
    CREATE FUNCTION app_private.room_exit_hold_json_v1(uuid,uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT NULL::jsonb $$;
    CREATE FUNCTION app_private.room_deposit_hold_json_v1(uuid,uuid,boolean) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT NULL::jsonb $$;
    ${liveDefinitionOf('app_private.org_building_owner_v1').sql}
    -- Bản () cũ cho các file lịch sử chạy lại (chúng CREATE OR REPLACE bản này và kiểm ACL); installLiveSaleReader bỏ nó.
    CREATE FUNCTION public.get_my_available_rooms() RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
    REVOKE ALL ON FUNCTION public.get_my_available_rooms() FROM PUBLIC,anon;GRANT EXECUTE ON FUNCTION public.get_my_available_rooms() TO authenticated;
    ${liveDefinitionOf('public.get_my_available_rooms').sql}
    REVOKE ALL ON FUNCTION public.get_my_available_rooms(uuid) FROM PUBLIC,anon;
    GRANT EXECUTE ON FUNCTION public.get_my_available_rooms(uuid) TO authenticated;
    GRANT USAGE ON SCHEMA public,app_private,auth TO anon,authenticated;
    INSERT INTO public.public_room_settings VALUES('${owner}',30,NULL);
    INSERT INTO public.public_room_share_tokens VALUES('${owner}','valid-link',false);
    INSERT INTO public.money VALUES(1,4000000);
    ALTER TABLE public.public_room_settings ADD COLUMN organization_id uuid;
    ALTER TABLE public.areas ADD COLUMN organization_id uuid;
    ALTER TABLE public.area_buildings ADD COLUMN organization_id uuid;
    ALTER TABLE public.hotlines ADD COLUMN organization_id uuid;
    CREATE FUNCTION public.copilot_org_scope_buildings_v1(text,uuid) RETURNS uuid[] LANGUAGE sql STABLE AS $$
      SELECT coalesce(array_agg(id),ARRAY[]::uuid[]) FROM public.buildings WHERE organization_id=$2 AND user_id=auth.uid() $$;
  `);
  await db.exec(sql);
  await db.exec(salePolicySql);
  // Replay verifies idempotent function/ACL replacement.
  await db.exec(sql);
  await db.exec(salePolicySql);
  // Lock tạm cần các bảng giữ chỗ/quyền tối thiểu; thân hàm giữ chỗ không chạy trong file này
  // (roomSaleLockMigration.test.ts thử chúng trên đủ chuỗi) nên tắt kiểm thân hàm lúc tạo.
  await db.exec(`
    CREATE TABLE auth.users(id uuid PRIMARY KEY);CREATE TABLE public.organizations(id uuid PRIMARY KEY);
    CREATE TABLE public.profiles(id uuid PRIMARY KEY,full_name text);
    CREATE TABLE public.permission_definitions(key text PRIMARY KEY,resource text,action text,sensitivity text,permission_domain text,scope_kinds text[],is_active boolean);
    CREATE TABLE public.organization_roles(id uuid PRIMARY KEY,organization_id uuid,name text,system_key text);
    CREATE TABLE public.role_permissions(organization_id uuid,role_id uuid,permission_key text,effect text,UNIQUE(organization_id,role_id,permission_key));
    CREATE TABLE public.room_reservations(id uuid PRIMARY KEY,customer_id uuid NOT NULL);
    CREATE TABLE public.reservation_receipts(id uuid PRIMARY KEY,customer_id uuid NOT NULL);
    SET check_function_bodies = off;
  `);
  await db.exec(saleLockSql);
  await db.exec(saleLockSql);
  await db.exec(statusNoteSql);
  await db.exec(statusNoteSql);
  await installLiveSaleReader();
  await installLiveSaleReader();
  await db.exec(`
    ALTER TABLE public.public_room_share_tokens ADD PRIMARY KEY(token);
    ALTER TABLE public.public_room_share_tokens ADD organization_id uuid, ADD created_at timestamptz DEFAULT now();
    UPDATE public.public_room_share_tokens SET organization_id='${org}';
    INSERT INTO public.organizations(id) VALUES('${org}'),('${other}');
    CREATE FUNCTION app_private.hermes_room_page_admission_v1(jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT $1 $$;
    CREATE FUNCTION app_private.is_org_owner_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='${org}' AND $2='${owner}' $$;
    CREATE FUNCTION app_private.authorized_scope_v3(text,uuid) RETURNS TABLE(org_wide boolean,building_ids uuid[]) LANGUAGE sql AS
      $$ SELECT $1='sale_phong.manage_tokens' AND $2='${org}',ARRAY[]::uuid[] $$;
  `);
  const extraRoomSQL = readFileSync('supabase/migrations/20261120115628_public_room_link_ready_room_v1.sql','utf8');
  await db.exec(extraRoomSQL);
  await db.exec(extraRoomSQL);
  // Đợt 2 Sale phòng (20261125034429): link, bot, Hermes theo công ty — đo định nghĩa sống của ba hàm đọc. Link công khai
  // sống ở «Phòng trống» đợt 3 (supabase/migrations/20261227032038_phong_trong_cong_khai_rut_gon.sql): phòng đã thuê rút gọn.
  for (const [name, file] of [['public.get_public_available_rooms', '20261227032038_phong_trong_cong_khai_rut_gon.sql'],
    ['app_private.public_sale_rooms_payload_v1', '20261125034429_sale_phong_theo_cong_ty.sql'],
    ['public.hermes_available_rooms_page_v1', '20261125034429_sale_phong_theo_cong_ty.sql']]) {
    expect(liveDefinitionOf(name).file).toBe(file);
    await db.exec(liveDefinitionOf(name).sql);
  }
  await db.exec(`REVOKE ALL ON FUNCTION public.get_public_available_rooms(text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.get_public_available_rooms(text) TO anon, authenticated, service_role;
    REVOKE ALL ON FUNCTION app_private.public_sale_rooms_payload_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;`);
  await db.exec('RESET check_function_bodies');
}, 20000);
beforeEach(async () => {
  await db.exec(`RESET ROLE;SELECT set_config('test.actor','${owner}',false);
    DELETE FROM public.contracts;DELETE FROM public.rooms;DELETE FROM public.buildings;
    DELETE FROM public.room_turnovers;DELETE FROM public.room_pass_listings;DELETE FROM public.holds;DELETE FROM public.room_next_claims;
    INSERT INTO public.buildings(id,organization_id,user_id,name,is_virtual) VALUES('${building}','${org}','${owner}','Toà thật',false);
    INSERT INTO public.rooms(id,organization_id,building_id,floor,name,status,sale_bonus_note) VALUES('${room}','${org}','${building}',1,'101','AVAILABLE','Private bonus');
  `);
});
afterAll(async () => { await db.close(); });

describe('actual sale reader SQL', () => {
  it('advertises valid notices equally on public and authenticated readers', async () => {
    await db.exec(`UPDATE public.rooms SET status='OCCUPIED';INSERT INTO public.contracts VALUES('${contract}','${org}','${room}','ACTIVE','2026-09-01','2026-10-01','2026-10-31',NULL,NULL,'Tenant private');`);
    for (const kind of ['public', 'app', 'copilot', 'zalo']) expect(await roomFact(kind)).toMatchObject({ status_public: 'soon', sale_state: 'NOTICE', avail_date: '2026-10-01', sale_today: '2026-09-28' });
  });
  it('keeps overdue occupied notices visible without advertising an old date', async () => {
    await db.exec(`UPDATE public.rooms SET status='OCCUPIED';INSERT INTO public.contracts VALUES('${contract}','${org}','${room}','ACTIVE','2026-09-01','2026-09-27','2026-10-01',NULL,NULL,NULL);`);
    for (const kind of ['public', 'app', 'copilot', 'zalo']) expect(await roomFact(kind)).toMatchObject({ status_public: 'soon', sale_state: 'NOTICE_OVERDUE', avail_date: null });
  });
  it('does not treat contract expiry or a future tenancy notice as confirmed availability', async () => {
    await db.exec(`UPDATE public.rooms SET status='OCCUPIED';INSERT INTO public.contracts VALUES('${contract}','${org}','${room}','ACTIVE','2026-09-01',NULL,'2026-10-01',NULL,NULL,NULL);`);
    expect((await read())?.rooms).toEqual([]);
    await db.exec(`UPDATE public.contracts SET start_date='2026-10-01',expected_move_out_date='2026-10-02';`);
    expect((await read())?.rooms).toEqual([]);
  });
  it('keeps vacant pending preparation visible with date, unknown and overdue facts', async () => {
    await db.exec(`INSERT INTO public.room_turnovers VALUES('${contract}','${org}','${room}','PENDING','2026-10-02',1,NULL);`);
    for (const day of ['2026-10-02', null, '2026-09-27']) {
      await db.query('UPDATE public.room_turnovers SET expected_ready_on=$1', [day]);
      for (const kind of ['public', 'app', 'copilot', 'zalo']) expect(await roomFact(kind)).toMatchObject({ status_public: 'free', sale_state: 'PREPARING', expected_ready_on: day });
    }
    await db.exec(`UPDATE public.room_turnovers SET status='READY';`);
    expect(await roomFact()).toMatchObject({ status_public: 'free', sale_state: 'READY', expected_ready_on: null });
  });
  it('preserves deposit and reserved blockers before any pass overlay', async () => {
    await db.exec(`INSERT INTO public.room_turnovers VALUES('${contract}','${org}','${room}','PENDING','2026-10-02',1,NULL);INSERT INTO public.holds VALUES('${room}');`);
    expect((await read())?.rooms).toEqual([]);
    await db.exec(`INSERT INTO public.room_pass_listings(id,room_id,user_id,active,contact_manager,contact_name,contact_phone) VALUES('${contract}','${room}','${owner}',true,true,'Hidden contact','0900000000');`);
    expect((await read())?.rooms).toEqual([]);
    await db.exec(`DELETE FROM public.holds;UPDATE public.rooms SET status='RESERVED';`);
    expect((await read())?.rooms).toEqual([]);
  });
  it('only exposes an active occupancy pass and drops its public contact after physical exit', async () => {
    await db.exec(`UPDATE public.rooms SET status='OCCUPIED';
      INSERT INTO public.contracts VALUES('${contract}','${org}','${room}','ACTIVE','2026-09-01',NULL,'2026-10-31',NULL,NULL,NULL);
      INSERT INTO public.room_pass_listings(id,room_id,user_id,active,contact_manager,contact_name,contact_phone) VALUES('${contract}','${room}','${owner}',true,false,'Consented contact','0900000000');`);
    expect(await roomFact()).toMatchObject({ status_public: 'pass', sale_state: 'PASS', pass_contact_name: 'Consented contact', pass_contact_phone: '0900000000' });
    await db.exec(`UPDATE public.contracts SET actual_end_date='2026-09-28';UPDATE public.rooms SET status='AVAILABLE';`);
    expect(await roomFact()).toMatchObject({ status_public: 'free', sale_state: 'READY', pass_contact_name: null, pass_contact_phone: null, pass_sale_policy: null });
    await db.exec(`UPDATE public.contracts SET actual_end_date=NULL,start_date='2026-10-01';UPDATE public.rooms SET status='OCCUPIED';`);
    expect((await read())?.rooms).toEqual([]);
  });
  it('keeps token/owner scope, tenant isolation and public projection without internal notes', async () => {
    await db.exec(`INSERT INTO public.contracts VALUES('${contract}','${other}','${room}','ACTIVE','2026-09-01','2026-09-27',NULL,NULL,NULL,'Other tenant');
      INSERT INTO public.room_turnovers VALUES('${contract}','${other}','${room}','PENDING','2026-10-01',1,NULL);`);
    const value = await roomFact();
    expect(value).toMatchObject({ sale_state: 'READY', expected_ready_on: null });
    expect(value).not.toHaveProperty('sale_bonus_note');
    expect(value).not.toHaveProperty('customer_name');
    expect(value).not.toHaveProperty('source_contract_id');
    expect(await roomFact('app')).toHaveProperty('sale_bonus_note', 'Private bonus');
    const invalid = await db.query<{ v: unknown }>(`SELECT public.get_public_available_rooms('revoked-link') v`);
    expect(invalid.rows[0].v).toBeNull();
    await db.exec(`UPDATE public.rooms SET organization_id='${other}';`);
    expect((await read())?.rooms).toEqual([]);
    // Đợt 2 Sale phòng: link theo CÔNG TY — toà đứng tên người khác trong cùng công ty vẫn lên link.
    await db.exec(`UPDATE public.rooms SET organization_id='${org}';UPDATE public.buildings SET user_id='${other}';`);
    expect((await read())?.rooms.map((r) => r.id)).toEqual([room]);
    await db.exec(`UPDATE public.buildings SET user_id='${owner}';`);
  });
  it('uses room organization day and leaves money plus occupancy unchanged', async () => {
    // Link chỉ thấy phòng của công ty ghi trên link (đợt 2): chuyển cả link sang công ty kia để đo ngày theo công ty phòng.
    await db.exec(`UPDATE public.buildings SET organization_id='${other}';UPDATE public.rooms SET organization_id='${other}';`);
    expect(await roomFact()).toBeUndefined();
    await db.exec(`UPDATE public.public_room_share_tokens SET organization_id='${other}' WHERE token='valid-link';`);
    try {
      const before = await snapshot();
      expect(await roomFact()).toMatchObject({ sale_today: '2026-09-29' });
      await read('app');
      expect(await snapshot()).toEqual(before);
    } finally { await db.exec(`UPDATE public.public_room_share_tokens SET organization_id='${org}' WHERE token='valid-link';`); }
  });
  it('allows token readers for anon but denies the private helper and authenticated RPC', async () => {
    await db.exec(`SELECT set_config('test.actor','',false);SET ROLE anon;`);
    expect(await roomFact()).toMatchObject({ sale_state: 'READY' });
    await expect(read('app')).rejects.toMatchObject({ code: '42501' });
    await expect(db.query(`SELECT * FROM app_private.room_sale_workflow_fact_v1('${room}','${org}','AVAILABLE',false,30)`)).rejects.toMatchObject({ code: '42501' });
    await expect(read('copilot')).rejects.toMatchObject({ code: '42501' });
    await expect(read('zalo')).rejects.toMatchObject({ code: '42501' });
  });
  it('keeps Copilot org scope and denies worker data to authenticated callers', async () => {
    await db.exec(`SELECT set_config('test.actor','${other}',false);`);
    expect((await read('copilot'))?.rooms).toEqual([]);
    await db.exec('SET ROLE authenticated;');
    await expect(read('zalo')).rejects.toMatchObject({ code: '42501' });
  });
  it('returns the trimmed general sale policy on public, app and Zalo readers only', async () => {
    await db.exec(`RESET ROLE;UPDATE public.public_room_settings SET organization_id='${org}',sale_policy=NULL;`);
    for (const kind of ['public', 'app', 'zalo']) expect(await read(kind)).toHaveProperty('sale_policy', null);
    await db.exec(`UPDATE public.public_room_settings SET sale_policy=E'  Nước 100k/người\\nXe free  ';`);
    for (const kind of ['public', 'app', 'zalo']) expect(await read(kind)).toHaveProperty('sale_policy', 'Nước 100k/người\nXe free');
    expect(await read('copilot')).not.toHaveProperty('sale_policy');
    await db.exec(`UPDATE public.public_room_settings SET sale_policy='   ';`);
    expect(await read()).toHaveProperty('sale_policy', null);
    await expect(db.query(`UPDATE public.public_room_settings SET sale_policy=repeat('x',2001)`)).rejects.toMatchObject({ code: '23514' });
    await db.exec(`UPDATE public.public_room_settings SET sale_policy=NULL,organization_id=NULL;`);
  });
  it('returns the typed status note only in-app and only while the computed status still matches', async () => {
    const key = (await roomFact('app'))?.sale_fact_key as string;
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    await db.query(`UPDATE public.rooms SET sale_status_note='1/8 trống', sale_status_note_key=$1`, [key]);
    expect(await roomFact('app')).toMatchObject({ sale_status_note: '1/8 trống', sale_fact_key: key });
    for (const kind of ['public', 'copilot', 'zalo']) {
      expect(await roomFact(kind)).not.toHaveProperty('sale_status_note');
      expect(await roomFact(kind)).not.toHaveProperty('sale_fact_key');
    }
    // Chữ không kèm khoá (hoặc khoá của tình trạng khác) không bao giờ in.
    await db.exec(`UPDATE public.rooms SET sale_status_note_key=NULL;`);
    expect(await roomFact('app')).toMatchObject({ sale_status_note: null });
    await db.query(`UPDATE public.rooms SET sale_status_note_key=$1`, [key]);
    // Phòng chuyển sang đang chuẩn bị ⇒ tình trạng tự tính đổi ⇒ chữ cũ ẩn; quay lại đúng như lúc gõ thì hiện lại.
    await db.exec(`INSERT INTO public.room_turnovers VALUES('${contract}','${org}','${room}','PENDING','2026-10-02',1,NULL);`);
    expect(await roomFact('app')).toMatchObject({ sale_state: 'PREPARING', sale_status_note: null });
    await db.exec(`DELETE FROM public.room_turnovers;`);
    expect(await roomFact('app')).toMatchObject({ sale_state: 'READY', sale_status_note: '1/8 trống' });
    // Phòng sắp trống: gia hạn/đổi ngày trả phòng (rooms.status không đổi) ⇒ chữ gõ cho ngày cũ không in nữa.
    await db.exec(`UPDATE public.rooms SET status='OCCUPIED';INSERT INTO public.contracts VALUES('${contract}','${org}','${room}','ACTIVE','2026-09-01','2026-10-01','2026-10-31',NULL,NULL,NULL);`);
    const soonKey = (await roomFact('app'))?.sale_fact_key as string;
    await db.query(`UPDATE public.rooms SET sale_status_note='Trống 1/10', sale_status_note_key=$1`, [soonKey]);
    expect(await roomFact('app')).toMatchObject({ status_public: 'soon', sale_status_note: 'Trống 1/10' });
    await db.exec(`UPDATE public.contracts SET expected_move_out_date='2026-10-20';`);
    expect(await roomFact('app')).toMatchObject({ status_public: 'soon', avail_date: '2026-10-20', sale_status_note: null });
    await expect(db.query(`UPDATE public.rooms SET sale_status_note=repeat('x',121)`)).rejects.toMatchObject({ code: '23514' });
  });
  it('clears the typed status note after a full rental cycle even though the computed key repeats', async () => {
    const stored = async () => (await db.query<{ n: string | null; k: string | null }>(
      `SELECT sale_status_note n, sale_status_note_key k FROM public.rooms WHERE id='${room}'`)).rows[0];
    const key = (await roomFact('app'))?.sale_fact_key as string;
    await db.query(`UPDATE public.rooms SET sale_status_note='Nhận khách từ 15/10', sale_status_note_key=$1`, [key]);
    // Sửa cột khác (status không đổi) giữ nguyên chữ.
    await db.exec(`UPDATE public.rooms SET sale_bonus_note='Thưởng mới', status='AVAILABLE';`);
    expect(await stored()).toEqual({ n: 'Nhận khách từ 15/10', k: key });
    // Khách vào rồi trả phòng (người dùng thường, không có quyền EXECUTE hàm trigger): khoá tự tính y như cũ nhưng chữ đã xoá.
    await db.exec(`GRANT SELECT,UPDATE ON public.rooms TO authenticated;SET ROLE authenticated;
      UPDATE public.rooms SET status='OCCUPIED';UPDATE public.rooms SET status='AVAILABLE';RESET ROLE;
      REVOKE SELECT,UPDATE ON public.rooms FROM authenticated;`);
    expect(await stored()).toEqual({ n: null, k: null });
    expect(await roomFact('app')).toMatchObject({ sale_fact_key: key, sale_status_note: null });
    // Một lệnh tự ghi chữ mới cùng lúc đổi status thì giữ chữ được ghi.
    await db.query(`UPDATE public.rooms SET status='OCCUPIED', sale_status_note='Giữ', sale_status_note_key=$1`, [key]);
    expect(await stored()).toEqual({ n: 'Giữ', k: key });
  });
  it('hides a pure next-customer hold on every sale channel until explicitly released', async () => {
    await db.exec(`INSERT INTO public.room_next_claims VALUES('${org}','${room}','LIVE');`);
    for (const kind of ['public', 'copilot', 'zalo']) expect((await read(kind))?.rooms).toEqual([]);
    // «Phòng trống» trong app (#499, bản sống ở file đợt 3): phòng đang giữ chỗ vẫn hiện để nhận cọc bổ sung, nhưng là
    // 'rented' kèm cờ has_deposit_hold — không chào khách.
    expect((await read('app'))?.rooms).toEqual([expect.objectContaining({ id: room, status_public: 'rented', has_deposit_hold: true })]);
    await db.exec(`UPDATE public.room_next_claims SET status='CANCELLED';`);
    for (const kind of ['public', 'app', 'copilot', 'zalo']) expect(await roomFact(kind)).toMatchObject({ sale_state: 'READY' });
    await db.exec(`UPDATE public.room_next_claims SET status='LIVE',organization_id='${other}';`);
    expect(await roomFact()).toMatchObject({ sale_state: 'READY' });
  });
});

it('lists every real building of the company on every link, bot and Hermes alike (đợt 2 Sale phòng)', async () => {
  await db.exec('BEGIN');
  try {
    const second = '00000000-0000-4000-8000-000000000044';
    const ids = (p: Payload | null | undefined) => (p?.rooms ?? []).map(r => String(r.id)).sort();
    // Toà đứng tên người khác trong CÙNG công ty: trước đây link của chủ không thấy, giờ mọi link của công ty đều thấy.
    await db.query('UPDATE public.buildings SET user_id=$1, floor_layouts=$2 WHERE id=$3',[other,JSON.stringify({1:{canvasW:1}}),building]);
    await db.query("INSERT INTO public.rooms(id,organization_id,building_id,floor,name,status) VALUES($1,$2,$3,1,'other room','AVAILABLE')",[second,org,building]);
    await db.query('INSERT INTO public.public_room_share_tokens(owner_id,token,organization_id,revoked) VALUES($1,$2,$3,false)',[other,'other-link',org]);
    expect(ids(await read())).toEqual([room,second].sort());
    expect((await read())?.buildings[0]).toMatchObject({ floor_layouts:{1:{canvasW:1}} });
    const otherPage=await db.query<{j:Payload}>("SELECT public.get_public_available_rooms('other-link') j");
    expect(ids(otherPage.rows[0].j)).toEqual([room,second].sort());
    expect(ids(await read('zalo'))).toEqual([room,second].sort());
    const projected = async () => Promise.all([
      db.query<{j:Payload}>('SELECT app_private.hermes_sale_listing_payload_v1($1) j',[org]),
      db.query<{j:Payload}>("SELECT public.hermes_available_rooms_page_v1($1,$2)->'result' j",[JSON.stringify({organizationId:org,buildingIds:[building]}),org])
    ]).then(results => results.map(result => ids(result.rows[0].j)));
    expect(await projected()).toEqual([[room,second].sort(),[room,second].sort()]);
    // Hotline / chính sách: của người đứng tên chung các toà, cùng công ty — không theo người tạo link.
    await db.query("INSERT INTO public.hotlines(id,user_id,name,phone_number,is_active,organization_id) VALUES($1,$1,'Link owner','owner-1',true,$3),($2,$2,'Building owner','owner-2',true,$3)",[owner,other,org]);
    for (const call of ["app_private.hermes_sale_listing_payload_v1($1)", "public.hermes_available_rooms_page_v1($2,$1)->'result'"]) {
      const args=call.includes('$2') ? [org,JSON.stringify({organizationId:org,buildingIds:[building]})] : [org];
      const {rows}=await db.query<{phone:string}>(`SELECT (${call})#>>'{buildings,0,page_contact_phone}' phone`,args);
      expect(rows[0].phone).toBe('owner-2');
    }
    expect((await read())?.contact).toEqual({ name:'Building owner', phone:'owner-2' });
    // Cọc / giữ chỗ vẫn che phòng trên mọi kênh.
    await db.query('INSERT INTO public.holds(room_id) VALUES($1)',[room]);
    // Trang công khai vẫn vẽ phòng bị giữ trên sơ đồ nhưng như phòng đã thuê: không giá, không ảnh (khoá ảnh bỏ hẳn, đợt 3).
    const held = (await read())?.rooms.find(r => r.id === room);
    expect(held).toMatchObject({ status_public:'rented', rent_price:null, name:'101' });
    expect(held).not.toHaveProperty('images');
    expect(ids(await read('zalo'))).toEqual([second]);
    await db.query('DELETE FROM public.holds WHERE room_id=$1',[room]);
    // Toà sang công ty khác: không còn trên link / bot / Hermes của công ty này.
    await db.query('UPDATE public.buildings SET organization_id=$1 WHERE id=$2',[other,building]);
    await db.query('UPDATE public.rooms SET organization_id=$1 WHERE building_id=$2',[other,building]);
    expect(await read()).toMatchObject({ rooms:[] });
    expect((await read('zalo'))?.rooms).toHaveLength(0);
    expect(await projected()).toEqual([[],[]]);
    await db.query('UPDATE public.rooms SET organization_id=$1 WHERE building_id=$2',[org,building]);
    await db.query('UPDATE public.buildings SET organization_id=$1 WHERE id=$2',[org,building]);
    // Hết link hoạt động của công ty ⇒ bot và Hermes không có trang Sale (pages / publishedPages = 0, không chào phòng).
    await db.exec("UPDATE public.public_room_share_tokens SET revoked=true");
    expect(await read('zalo')).toMatchObject({ pages:0, rooms:[] });
    const page=(await db.query<{j:{publishedPages:number;totalCount:number}}>("SELECT public.hermes_available_rooms_page_v1($1,$2)->'result' j",[JSON.stringify({organizationId:org,buildingIds:[building]}),org])).rows[0].j;
    expect(page).toMatchObject({ publishedPages:0, totalCount:0 });
    expect((await db.query<{v:boolean}>("SELECT has_function_privilege('anon','public.set_public_room_link_ready_room_v1(text,uuid,boolean)','EXECUTE') v")).rows[0].v).toBe(false);
  } finally { await db.exec('ROLLBACK'); }
});
