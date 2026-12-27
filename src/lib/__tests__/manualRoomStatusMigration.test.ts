import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';

const sql = readFileSync('supabase/migrations/20261226023941_bao_ve_trang_thai_can_ho.sql', 'utf8');
const db = new PGlite();
const org = '00000000-0000-4000-8000-000000000001';
const building = '00000000-0000-4000-8000-000000000002';
const room = '00000000-0000-4000-8000-000000000003';
const direct = (status: string) => db.exec(`UPDATE rooms SET status='${status}' WHERE id='${room}'`);

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE authenticated;
    CREATE ROLE anon;
    CREATE ROLE service_role;
    CREATE SCHEMA app_private;
    CREATE TABLE organizations(id uuid PRIMARY KEY,is_demo boolean,status text);
    CREATE TABLE buildings(id uuid PRIMARY KEY,organization_id uuid,name text,deleted_at timestamptz,status text,is_virtual boolean);
    CREATE TABLE rooms(id uuid PRIMARY KEY,organization_id uuid,building_id uuid,name text,status text,
      updated_at timestamptz DEFAULT now(),deleted_at timestamptz,sale_status_note text,sale_status_note_key text);
    CREATE TABLE contracts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,room_id uuid,status text,
      updated_at timestamptz DEFAULT now(),start_date date DEFAULT current_date,end_date date DEFAULT current_date+90,
      expected_move_out_date date,actual_end_date date,deleted_at timestamptz);
    CREATE TABLE contract_exit_cases(contract_id uuid,organization_id uuid,room_at_handover_id uuid,state text);
    CREATE TABLE room_turnovers(room_id uuid,organization_id uuid,status text);
    CREATE TABLE room_next_claims(room_id uuid,organization_id uuid,status text);
    CREATE TABLE room_pass_listings(room_id uuid, active boolean);
    CREATE FUNCTION public.org_today_v1(uuid) RETURNS date LANGUAGE sql AS 'SELECT current_date';
    CREATE FUNCTION public.room_has_holding_deposit(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION app_private.room_sale_lock_open_id_v1(uuid,uuid) RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
    CREATE FUNCTION app_private.require_building_perm_v1(uuid,text,text) RETURNS void LANGUAGE plpgsql AS $f$
      BEGIN IF $1 <> '${building}' OR $3 <> 'rooms.edit' THEN RAISE EXCEPTION 'forbidden'; END IF; END; $f$;
    INSERT INTO organizations VALUES('${org}',false,'ACTIVE');
    INSERT INTO buildings VALUES('${building}','${org}','Test',NULL,'ACTIVE',false);
    INSERT INTO rooms(id,organization_id,building_id,name,status) VALUES('${room}','${org}','${building}','empty','AVAILABLE');
    GRANT SELECT,UPDATE ON rooms TO authenticated;
  `);
  await db.exec(sql);
  await db.exec(sql);
}, 30000);
afterAll(async () => { await db.close(); });

it('cho phép tắt/bật phòng trống, không cho ghi tay đang thuê hoặc bỏ giữ chỗ', async () => {
  await db.exec('SET ROLE authenticated');
  await direct('UNAVAILABLE');
  await direct('AVAILABLE');
  await expect(direct('OCCUPIED')).rejects.toMatchObject({code:'PT409'});
  await db.exec('RESET ROLE');
  for (const protectedState of ['OCCUPIED','RESERVED']) {
    await direct(protectedState);
    await db.exec('SET ROLE authenticated');
    await expect(direct('AVAILABLE')).rejects.toMatchObject({code:'PT409'});
    await db.exec('RESET ROLE');
  }
  await direct('AVAILABLE');
});

it('chặn sai tòa và cả hợp đồng bị ẩn với người ghi', async () => {
  await db.exec(`UPDATE rooms SET building_id=gen_random_uuid(); SET ROLE authenticated`);
  await expect(direct('UNAVAILABLE')).rejects.toThrow(/forbidden/);
  await db.exec(`RESET ROLE; UPDATE rooms SET building_id='${building}'`);
  for (const state of ['ACTIVE','EXTENDED']) {
    await db.exec(`INSERT INTO contracts(organization_id,room_id,status) VALUES('${org}','${room}','${state}'); SET ROLE authenticated`);
    await expect(direct('UNAVAILABLE')).rejects.toMatchObject({code:'PT409'});
    await db.exec(`UPDATE rooms SET name='new'; RESET ROLE; DELETE FROM contracts`);
  }
});

it('giữ nguyên phòng đã trả chờ quyết toán, có cọc tiếp theo hoặc đang bàn giao', async () => {
  for (const [table,values] of [
    ['contract_exit_cases',`NULL,'${org}','${room}','PENDING'`],
    ['room_next_claims',`'${room}','${org}','LIVE'`],
    ['room_turnovers',`'${room}','${org}','PENDING'`],
  ]) {
    await db.exec(`INSERT INTO ${table} VALUES(${values}); SET ROLE authenticated`);
    await expect(direct('UNAVAILABLE')).rejects.toMatchObject({code:'PT409'});
    await db.exec(`RESET ROLE; DELETE FROM ${table}`);
  }
});

it('vân tay ràng buộc đủ năm phiên bản. Sai một dòng thì không sửa, chạy lại không sửa thêm', async () => {
  await db.exec(`
    INSERT INTO rooms(id,organization_id,building_id,name,status)
      SELECT gen_random_uuid(),'${org}','${building}',n::text,'AVAILABLE' FROM generate_series(1,5) n;
    INSERT INTO contracts(organization_id,room_id,status)
      SELECT organization_id,id,'ACTIVE' FROM rooms WHERE id<>'${room}';
  `);
  const digest=async () => (await db.query<{fp:string}>(`SELECT encode(sha256(convert_to(string_agg(concat_ws('|',r.organization_id,r.building_id,b.name,r.id,r.name,extract(epoch from r.updated_at),c.id,extract(epoch from c.updated_at)),',' order by r.id),'UTF8')),'hex') AS fp
    FROM rooms r JOIN contracts c ON c.room_id=r.id JOIN buildings b ON b.id=r.building_id`)).rows[0]!.fp;
  const patch = (fp:string) => sql.replace(/approved CONSTANT text := '[a-f0-9]{64}'/, `approved CONSTANT text := '${fp}'`);
  const count=async () => (await db.query('SELECT id FROM rooms WHERE status=\'OCCUPIED\'')).rows.length;
  const outdated=patch(await digest());
  await db.exec("UPDATE rooms SET updated_at=updated_at+interval '1 second' WHERE name='1'");
  await db.exec(outdated);
  expect(await count()).toBe(0);
  const reviewed=patch(await digest());
  await db.exec("UPDATE contracts SET expected_move_out_date=current_date");
  await expect(db.exec(reviewed)).rejects.toThrow(/đồng bộ/);
  expect(await count()).toBe(0);
  await db.exec("UPDATE contracts SET expected_move_out_date=NULL");
  await db.exec(reviewed);
  await db.exec(reviewed);
  expect(await count()).toBe(5);
  expect((await db.query(`SELECT status FROM rooms WHERE id='${room}'`)).rows).toEqual([{status:'AVAILABLE'}]);
});
