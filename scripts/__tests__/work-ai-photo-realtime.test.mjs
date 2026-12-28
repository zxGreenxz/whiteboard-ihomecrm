import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

const read = name => readFileSync('supabase/migrations/' + name, 'utf8');
const migration = read('20261227153010_tin_hieu_tuc_thi_ihome.sql');
const part = migration.slice(migration.indexOf('-- Ảnh kiểm tra nhà. Kênh kín'), migration.indexOf('-- Hết phần ảnh kiểm tra nhà.'));
const enqueue = read('20261225143018_zalo_doc_lai_tep_va_su_co.sql');
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const org = id(1), other = id(2), demo = id(3), sandbox = id(4), off = id(5), actor = id(6), lease = id(7);
const db = new PGlite();
const rows = async sql => (await db.query(sql)).rows;
const signals = () => rows('SELECT * FROM realtime.messages');
const wake = async (scope = null, instance = lease) => {
  await db.exec('SET ROLE service_role');
  try {
    return (await db.query('SELECT public.work_ai_photo_wake_v1($1,$2) AS added',[instance,scope])).rows[0].added;
  } finally {
    await db.exec('RESET ROLE');
  }
};

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA app_private; CREATE SCHEMA test_env; CREATE SCHEMA realtime;
    CREATE TABLE realtime.messages(payload jsonb, event text, topic text, private boolean);
    CREATE FUNCTION realtime.send(jsonb,text,text,boolean) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN
      IF current_setting('test.broken',true)='yes' THEN RAISE EXCEPTION 'offline'; END IF;
      INSERT INTO realtime.messages VALUES($1,$2,$3,$4);
    END $$;
    CREATE TABLE public.organizations(id uuid PRIMARY KEY,status text,is_demo boolean);
    CREATE TABLE app_private.work_ai_settings(org uuid PRIMARY KEY,photos boolean,timeline boolean,zalo boolean);
    CREATE FUNCTION public.sandbox_org_ids() RETURNS uuid[] LANGUAGE sql AS $$ SELECT ARRAY['${sandbox}']::uuid[] $$;
    CREATE FUNCTION app_private.org_active_member_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS
      $$ SELECT $2='${actor}' $$;
    CREATE TABLE public.zalo_worker_lease(id text PRIMARY KEY, instance_id uuid, heartbeat_at timestamptz);
    CREATE TABLE public.inspection_sessions(id int PRIMARY KEY, organization_id uuid, session_date date DEFAULT current_date,
      type text DEFAULT 'FULL',status text DEFAULT 'open',ended_at timestamptz, user_id uuid DEFAULT '${actor}',
      building_id uuid DEFAULT gen_random_uuid(),checklist jsonb DEFAULT '[{"key":"entry"}]');
    CREATE TABLE public.inspection_photos(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),session_id int,organization_id uuid,slot text);
    CREATE TABLE app_private.work_ai_queue(org uuid,actor uuid,kind text,ref uuid,work_day date,building uuid,area text,
      UNIQUE(org,kind,ref,work_day));
    INSERT INTO public.organizations VALUES ('${org}','ACTIVE',false),('${other}','ACTIVE',false),
       ('${demo}','ACTIVE',true),('${sandbox}','ACTIVE',false),('${off}','ACTIVE',false);
    INSERT INTO app_private.work_ai_settings SELECT id,id<>'${off}',false,false FROM public.organizations;
    ${enqueue.slice(0,enqueue.indexOf('REVOKE ALL ON FUNCTION app_private.work_ai_enqueue_v1'))}
  `);
  await db.exec(part);
  await db.exec(part);
}, 30000);
afterAll(() => db.close());
beforeEach(async () => {
  await db.exec(`
    RESET ROLE; SET test.broken='no'; DROP TABLE IF EXISTS test_env.danh_dau;
    TRUNCATE realtime.messages,public.inspection_sessions,public.inspection_photos,public.zalo_worker_lease,app_private.work_ai_queue;
    INSERT INTO public.zalo_worker_lease VALUES ('singleton','${lease}',now());
    UPDATE app_private.work_ai_settings SET photos=(org<>'${off}');
    INSERT INTO public.inspection_sessions(id,organization_id) VALUES (1,'${org}'),(2,'${other}');
    INSERT INTO public.inspection_photos(session_id,organization_id,slot) VALUES
      (1,'${org}','entry'),(1,'${other}','entry'),(1,'${org}','extra'),(2,'${other}','entry');
  `);
});

it('chỉ báo một lần khi phiên FULL vừa đạt, không mang dữ liệu', async () => {
  await db.exec(`
    UPDATE inspection_sessions SET status='presence' WHERE id=1;
    INSERT INTO inspection_sessions(id,organization_id,type,status,ended_at) VALUES
      (3,'${org}','QUICK','passed',now()),(4,'${demo}','FULL','passed',now()),(5,'${sandbox}','FULL','passed',now()),
      (6,'${off}','FULL','passed',now()),(7,'${org}','FULL','passed',now()-interval '5 minutes');
    INSERT INTO inspection_photos(session_id,organization_id,slot)
      SELECT id,organization_id,'entry' FROM inspection_sessions WHERE id>=3;
    UPDATE inspection_sessions SET status='passed', ended_at=now() WHERE id=1;
    UPDATE inspection_sessions SET status='passed' WHERE id=1;
  `);
  expect(await signals()).toEqual([{ payload:{},event:'work-photo',topic:'zalo-worker',private:true }]);
  expect(await wake()).toBe(1);
  expect(await rows('SELECT org,actor,kind,area FROM app_private.work_ai_queue')).toEqual([{ org,actor,kind:'photo',area:'entry' }]);
});

it('xác minh quyền worker, hạn lease và công ty. Không nhân đôi với lịch cũ hoặc khi qua nửa đêm', async () => {
  await db.exec("UPDATE inspection_sessions SET status='passed',ended_at=now(),session_date=current_date-1");
  for (const role of ['anon','authenticated']) {
    await db.exec('SET ROLE '+role);
    await expect(db.query('SELECT public.work_ai_photo_wake_v1($1)',[lease])).rejects.toThrow(/permission denied/);
    await db.exec('RESET ROLE');
  }
  expect(await wake(null,actor)).toBe(0);
  await db.exec("UPDATE zalo_worker_lease SET heartbeat_at=now()-interval '31 seconds'");
  expect(await wake()).toBe(0);
  await db.exec('UPDATE zalo_worker_lease SET heartbeat_at=now()');
  expect(await wake([])).toBe(0);
  expect(await wake([org])).toBe(1);
  expect(await wake([org])).toBe(0);
  expect(await rows('SELECT org,work_day=current_date-1 AS ok FROM app_private.work_ai_queue')).toEqual([{ org,ok:true }]);
  const scheduled = await rows(`SELECT app_private.work_ai_enqueue_v1('${org}',current_date-1,'photo') AS n`);
  expect(scheduled).toEqual([{ n:0 }]);
  expect(await wake([other])).toBe(1);
});

it('đọc lại cấu hình, trạng thái và thành viên sau tín hiệu, bỏ TEST', async () => {
  await db.exec(`
    CREATE TABLE test_env.danh_dau(ref text);
    UPDATE inspection_sessions SET status='passed',ended_at=now();
  `);
  expect(await signals()).toEqual([]);
  expect(await wake()).toBe(0);
  await db.exec(`
    DROP TABLE test_env.danh_dau;
    UPDATE inspection_sessions SET status='cancelled' WHERE id=1;
    UPDATE app_private.work_ai_settings SET photos=false WHERE org='${other}';
  `);
  expect(await wake()).toBe(0);
  await db.exec(`
    UPDATE app_private.work_ai_settings SET photos=true WHERE org='${other}';
    UPDATE inspection_sessions SET user_id=gen_random_uuid() WHERE id=2;
  `);
  expect(await wake()).toBe(0);
});

it('mất kênh không hỏng thao tác gốc, lịch xếp bù và tín hiệu lặp không làm trùng', async () => {
  await db.exec("SET test.broken='yes'; UPDATE inspection_sessions SET status='passed',ended_at=now() WHERE id=1");
  expect(await signals()).toEqual([]);
  expect(await rows(`SELECT app_private.work_ai_enqueue_v1('${org}',current_date,'photo') AS n`)).toEqual([{ n:1 }]);
  expect(await wake()).toBe(0);
});
