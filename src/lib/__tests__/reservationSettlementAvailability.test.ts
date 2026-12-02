import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';

const db = new PGlite();
const migration = readFileSync('supabase/migrations/20261201225839_ly_do_con_giu_phong_sau_bo_coc.sql','utf8');
const room = '00000000-0000-4000-8000-000000000001';
const voucher = '00000000-0000-4000-8000-000000000002';
const hold = '00000000-0000-4000-8000-000000000003';
const org = '00000000-0000-4000-8000-000000000004';
const readers = () => db.query<{preview:string[];result:string[]}>(
  'SELECT public.preview_reservation_settlement_v1($1) AS preview, app_private.reservation_settlement_json_v1($1) AS result', [voucher]);

beforeAll(async () => {
  await db.exec(`
    CREATE SCHEMA app_private;
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE rooms(id uuid,organization_id uuid,deleted_at timestamptz);
    CREATE TABLE income_expenses(id uuid,room_id uuid);
    CREATE TABLE reservation_deposit_settlements(source_voucher_id uuid,room_id uuid);
    CREATE TABLE room_next_claims(organization_id uuid,room_id uuid,reservation_id uuid,status text);
    CREATE TABLE reservation_receipts(reservation_id uuid,source_voucher_id uuid);
    CREATE TABLE fixture_holds(kind text,organization_id uuid,room_id uuid);
    CREATE FUNCTION app_private.room_exit_hold_open_v1(o uuid,r uuid) RETURNS uuid LANGUAGE sql
      AS $$ SELECT room_id FROM public.fixture_holds WHERE kind='transfer' AND organization_id=o AND room_id=r $$;
    CREATE FUNCTION app_private.room_sale_lock_open_id_v1(o uuid,r uuid) RETURNS uuid LANGUAGE sql
      AS $$ SELECT room_id FROM public.fixture_holds WHERE kind='sale' AND organization_id=o AND room_id=r $$;
    CREATE FUNCTION app_private.reservation_room_blockers_v1(r uuid,v uuid DEFAULT NULL) RETURNS jsonb LANGUAGE sql
      AS $$ SELECT CASE WHEN EXISTS (SELECT 1 FROM public.fixture_holds WHERE kind='active' AND room_id=r)
                     THEN '["ACTIVE_CONTRACT"]' ELSE '[]' END::jsonb $$;
    CREATE FUNCTION public.preview_reservation_settlement_v1(source uuid) RETURNS jsonb LANGUAGE sql
      AS $$ SELECT app_private.reservation_room_blockers_v1(v.room_id,v.id) FROM income_expenses v WHERE v.id=source $$;
    CREATE FUNCTION app_private.reservation_settlement_json_v1(source uuid) RETURNS jsonb LANGUAGE sql
      AS $$ SELECT app_private.reservation_room_blockers_v1(s.room_id) FROM reservation_deposit_settlements s WHERE s.source_voucher_id=source $$;
  `);
  await db.query('INSERT INTO rooms VALUES ($1,$2,NULL)',[room,org]);
  await db.query('INSERT INTO income_expenses VALUES ($1,$2)',[voucher,room]);
  await db.query('INSERT INTO reservation_deposit_settlements VALUES ($1,$2)',[voucher,room]);
  await db.exec(migration);
  await db.exec(migration);
});
afterAll(() => db.close());

it('keeps an independent claim, transfer or sale lock visible without counting the receipt’s own claim',async () => {
  await db.query("INSERT INTO room_next_claims VALUES ($1,$2,$3,'LIVE')",[org,room,hold]);
  expect((await readers()).rows[0]).toEqual({preview:['UNRELATED_HOLD'],result:['UNRELATED_HOLD']});
  await db.query('INSERT INTO reservation_receipts VALUES ($1,$2)',[hold,voucher]);
  expect((await readers()).rows[0]).toEqual({preview:[],result:[]});
  await db.exec("UPDATE room_next_claims SET status='CANCELLED'");
  for (const kind of ['transfer','sale']) {
    await db.query('INSERT INTO fixture_holds VALUES ($1,$2,$3)',[kind,org,room]);
    expect((await readers()).rows[0]).toEqual({preview:['UNRELATED_HOLD'],result:['UNRELATED_HOLD']});
    await db.query('DELETE FROM fixture_holds WHERE kind=$1',[kind]);
  }
  await db.query("INSERT INTO fixture_holds VALUES ('active',$1,$2)",[org,room]);
  expect((await readers()).rows[0]).toEqual({preview:['ACTIVE_CONTRACT'],result:['ACTIVE_CONTRACT']});
});
