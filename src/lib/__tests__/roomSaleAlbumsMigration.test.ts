import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

const db = new PGlite();
const migration = readFileSync('supabase/migrations/20261219081549_bo_anh_dang_phong_trong.sql', 'utf8');
const org = 'dddd0000-0000-4000-8000-000000000001';
const other = 'dddd0000-0000-4000-8000-000000000002';
const room = '00000000-0000-4000-8000-000000000011';
const building = '00000000-0000-4000-8000-000000000012';
type Album = { name: string; images: string[] };
type State = { room_id: string; revision: string; albums: Album[] };
const current = { name: 'Bộ ảnh ban đầu', images: ['a.jpg','b.jpg'] };
const decor = { name: 'Decor', images: ['sofa.jpg','cay.jpg','tour.mp4'] };
const load = async (scope=org) => (await db.query<{s:State}>('select get_room_sale_albums_v1($1,$2) s',[scope,room])).rows[0]!.s;
const save = async (rev:string,albums:Album[]) => (await db.query<{s:State}>(
  'select save_room_sale_albums_v1($1,$2,$3,$4::jsonb) s',[org,room,rev,JSON.stringify(albums)])).rows[0]!.s;

beforeAll(async()=>{
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE SCHEMA app_private;
    CREATE TABLE organizations(id uuid PRIMARY KEY);
    CREATE TABLE buildings(id uuid PRIMARY KEY,organization_id uuid,deleted_at timestamptz,is_virtual boolean DEFAULT false);
    CREATE TABLE rooms(id uuid PRIMARY KEY,organization_id uuid,building_id uuid,images jsonb,deleted_at timestamptz);
    INSERT INTO organizations VALUES ('${org}'),('${other}');
    INSERT INTO buildings(id,organization_id) VALUES ('${building}','${org}');
    INSERT INTO rooms VALUES ('${room}','${org}','${building}',NULL,NULL);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-4000-8000-000000000013'::uuid $$;
    CREATE FUNCTION my_org_ids() RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY['${org}'::uuid] $$;
    CREATE FUNCTION can_access_building(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT current_setting('test.scope')='yes' $$;
    CREATE FUNCTION app_private.sale_room_can_edit_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
    CREATE FUNCTION app_private.sale_room_authorize_edit_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
    CREATE FUNCTION app_private.sale_room_can_v1(uuid,uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT $3='sale_phong.manage_images' $$;
    CREATE FUNCTION app_private.authorize_tenant_action_v3(uuid,uuid,text,uuid,uuid) RETURNS TABLE(allowed boolean)
      LANGUAGE sql AS $$ SELECT current_setting('test.can_save')='yes' AND $3='sale_phong.manage_images' $$;
    CREATE FUNCTION app_private.lock_org_for_decision_v1(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
    CREATE FUNCTION public.update_room_sale_info_v1(uuid,uuid,text,uuid,jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
    BEGIN
      UPDATE rooms r SET images=$5->'images' WHERE id=$2 AND organization_id=$1 AND md5(to_jsonb(r)::text)=$3;
      IF NOT FOUND THEN RAISE EXCEPTION 'stale'; END IF;
      RETURN $5;
    END $$;
  `);
  await db.exec(migration);
  await db.exec(migration);
},30000);
beforeEach(async()=>{
  await db.exec(`RESET ROLE; SET test.scope='yes'; SET test.can_save='yes';
    DELETE FROM app_private.room_sale_albums_v1;
    UPDATE rooms SET images='["a.jpg","b.jpg"]'; SET ROLE authenticated;`);
});
afterAll(()=>db.close());

it('keeps old images, publishes just the default and follows later quick edits',async()=>{
  const start=await load();
  expect(start.albums).toEqual([current]);
  const added=await save(start.revision,[current,decor]);
  expect(added.albums).toEqual([current,decor]);
  const swapped=await save(added.revision,[decor,current]);
  expect(await save(added.revision,[decor,current])).toEqual(swapped);
  await db.exec('RESET ROLE');
  expect((await db.query('SELECT images FROM rooms')).rows).toEqual([{images:decor.images}]);
  await db.exec(`UPDATE rooms SET images='["fresh.jpg"]'; SET ROLE authenticated`);
  await expect(save(swapped.revision,[current,decor])).rejects.toMatchObject({code:'PT409'});
  const fresh=await load();
  expect(fresh.albums).toEqual([{name:'Decor',images:['fresh.jpg']},current]);
  expect((await save(fresh.revision,[current,fresh.albums[0]!])).albums[0]).toEqual(current);
});
it('rejects a stale change to alternatives, invalid media, duplicate names and oversized new defaults',async()=>{
  const {revision}=await load();
  for (const items of [[current,{...decor,images:[]}],[current,{...decor,images:['javascript:bad']}],
    [{...decor,images:['tour.MP4?x=1']},current],
    [current,decor,{...decor,name:'DECOR'}],[{...decor,images:Array(13).fill('a.jpg')},current]]) {
    await expect(save(revision,items)).rejects.toMatchObject({code:'22023'});
  }
  await save(revision,[current,decor]);
  await expect(save(revision,[decor])).rejects.toMatchObject({code:'PT409'});
  expect((await load()).albums).toEqual([current,decor]);
});
it('requires building, organization and current image grants, with no direct table access',async()=>{
  const {revision}=await load();
  await expect(load(other)).rejects.toMatchObject({code:'42501'});
  await expect(db.query('SELECT * FROM app_private.room_sale_albums_v1')).rejects.toMatchObject({code:'42501'});
  await db.exec("SET test.can_save='no'");
  await expect(save(revision,[current,decor])).rejects.toMatchObject({code:'42501'});
  await db.exec("SET test.scope='no'");
  await expect(load()).rejects.toMatchObject({code:'42501'});
  await db.exec('RESET ROLE; SET ROLE anon');
  await expect(load()).rejects.toMatchObject({code:'42501'});
  await expect(save(revision,[decor])).rejects.toMatchObject({code:'42501'});
});
