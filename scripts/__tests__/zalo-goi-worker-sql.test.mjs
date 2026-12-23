// Migration 20261222155125 chạy trên PostgreSQL thật (PGlite): lời gọi phát đúng lúc, không
// phát thừa, và không bao giờ làm hỏng lệnh ghi gốc.
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const org = id(1), other = id(2), nick = id(10), me = id(90);
let db;

beforeAll(async () => {
  db = new PGlite();
  const migration = await readFile(new URL('../../supabase/migrations/20261222155125_zalo_goi_worker_khi_co_viec.sql', import.meta.url), 'utf8');
  await db.exec(`SET timezone = 'UTC'; CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role; CREATE SCHEMA app_private; CREATE SCHEMA realtime;
    CREATE TABLE realtime.calls(n bigint generated always as identity, payload jsonb, event text, topic text, private boolean, han_cho_khoa text, da_giu_khoa boolean);
    CREATE TABLE realtime.messages(id uuid);
    CREATE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean DEFAULT true) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN IF current_setting('test.hong', true) = '1' THEN RAISE EXCEPTION 'realtime hong'; END IF;
      INSERT INTO realtime.calls(payload, event, topic, private, han_cho_khoa, da_giu_khoa) VALUES (payload, event, topic, private, current_setting('lock_timeout'),
        EXISTS (SELECT 1 FROM pg_locks WHERE relation = 'realtime.messages'::regclass AND mode = 'RowExclusiveLock' AND granted)); END $$;
    CREATE TABLE public.zalo_send_queue(id uuid primary key default gen_random_uuid(), organization_id uuid, channel text default 'personal',
      status text default 'queued', not_before timestamptz, created_at timestamptz default now(), last_error text, payload jsonb default '{}');
    CREATE TABLE public.zalo_accounts(id uuid primary key, user_id uuid, organization_id uuid, kind text default 'personal', name text, status text,
      meta jsonb default '{}', zalo_uid text, login_requested_at timestamptz, qr_data text, last_error text, avatar_url text, updated_at timestamptz);
    CREATE TABLE public.zalo_worker_lease(id text primary key, instance_id uuid, heartbeat_at timestamptz);
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;`);
  await db.exec(migration);
  await db.exec(migration); // lane chạy hai lượt
}, 60_000);
afterAll(() => db.close());
beforeEach(() => db.exec(`RESET ROLE; SELECT set_config('test.hong', '0', false);
  DELETE FROM public.zalo_send_queue; DELETE FROM public.zalo_accounts; DELETE FROM public.zalo_worker_lease;
  INSERT INTO public.zalo_accounts(id, organization_id, name, status) VALUES ('${nick}', '${org}', 'Nick', 'connected');
  TRUNCATE realtime.calls;`));

const calls = async () => {
  const { rows } = await db.query('SELECT event, topic, private, payload, han_cho_khoa, da_giu_khoa FROM realtime.calls ORDER BY n');
  await db.exec('TRUNCATE realtime.calls');
  // Giữ được khoá bảng của Realtime rồi mới phát: chờ khoá tới hết statement_timeout (57014) thì EXCEPTION không bắt được.
  for (const row of rows) expect(row).toMatchObject({ topic: 'zalo-worker', private: true, payload: {}, han_cho_khoa: '300ms', da_giu_khoa: true });
  return rows.map(row => row.event);
};
const add = (columns = '', values = '') => db.exec(`INSERT INTO public.zalo_send_queue(organization_id${columns}) VALUES ('${org}'${values})`);

test('tin gửi: gọi khi có việc tới hạn, im khi không', async () => {
  const session = async () => (await db.query('SHOW lock_timeout')).rows[0].lock_timeout, before = await session();
  await add(); expect(await calls()).toEqual(['queue']);
  expect(await session()).toBe(before);
  await add(', not_before', ", now() + interval '8 seconds'"); expect(await calls()).toEqual(['queue']);
  await add(', not_before', ", now() + interval '1 hour'"); expect(await calls()).toEqual([]);
  await add(', status', ", 'failed'"); expect(await calls()).toEqual([]);
  await add(', channel', ", 'oa'"); expect(await calls()).toEqual([]);
  await db.exec(`INSERT INTO public.zalo_send_queue(organization_id) SELECT '${org}' FROM generate_series(1, 50)`);
  expect(await calls()).toEqual(['queue']); // một câu lệnh một lời gọi
});

test('tin gửi: quay về hàng đợi, đổi giờ hẹn thì gọi; các lần ghi khác của worker thì im', async () => {
  await add(); await calls();
  const set = async patch => { await db.exec(`UPDATE public.zalo_send_queue SET ${patch}`); return calls(); };
  expect(await set("last_error='x'")).toEqual([]);
  expect(await set("not_before=now()+interval '15 seconds', last_error='WAITING_SESSION: 15s'")).toEqual([]); // worker tự hoãn
  expect(await set('not_before=NULL, last_error=NULL')).toEqual(['queue']); // nick nối lại
  expect(await set("status='processing'")).toEqual([]);
  expect(await set("payload='{\"a\":1}'")).toEqual([]);
  expect(await set("status='queued'")).toEqual(['queue']); // đối soát trả về hàng đợi
  expect(await set("status='processing'")).toEqual([]);
  expect(await set("status='sent'")).toEqual([]);
});

test('nick: thêm, xoá, đổi cột worker dùng thì gọi; đổi cột khác thì im', async () => {
  const set = async patch => { await db.exec(`UPDATE public.zalo_accounts SET ${patch}`); return calls(); };
  for (const patch of ["status='disconnected'", "login_requested_at=now()", "zalo_uid='1'", "name='B'", `meta='{"userAgent":"x"}'`]) {
    expect(await set(patch), patch).toEqual(['accounts']);
    if (!patch.includes('now()')) expect(await set(patch), `ghi lại ${patch}`).toEqual([]);
  }
  expect(await set("qr_data='q', last_error='e', avatar_url='a', updated_at=now()")).toEqual([]);
  await db.exec(`INSERT INTO public.zalo_accounts(id, organization_id, name, status) VALUES ('${id(11)}', '${org}', 'C', 'connecting')`);
  expect(await calls()).toEqual(['accounts']);
  await db.exec(`DELETE FROM public.zalo_accounts WHERE id='${id(11)}'`);
  expect(await calls()).toEqual(['accounts']);
});

test('realtime hỏng thì lệnh ghi vẫn thành công', async () => {
  await db.exec("SELECT set_config('test.hong', '1', false)");
  await add();
  await db.exec("UPDATE public.zalo_accounts SET status='error'");
  expect(await calls()).toEqual([]);
  expect((await db.query('SELECT count(*)::int n FROM public.zalo_send_queue')).rows[0].n).toBe(1);
  expect((await db.query('SELECT status FROM public.zalo_accounts')).rows[0].status).toBe('error');
});

test('nhịp còn sống: chỉ chủ lease gia hạn được, trả việc sớm nhất và dấu vân tay nick', async () => {
  const beat = async (instance = me, orgs = null) => (await db.query(
    'SELECT public.zalo_worker_heartbeat_v1($1, $2, $3::uuid[]) AS r', [instance, '2026-12-22T00:00:00Z', orgs])).rows[0].r;
  await db.exec(`INSERT INTO public.zalo_worker_lease VALUES ('singleton', '${me}', '2026-01-01'); SET ROLE service_role`);
  expect(await beat(id(91))).toEqual({ held: false });
  const heartbeat = async () => (await db.query('SELECT heartbeat_at FROM public.zalo_worker_lease')).rows[0].heartbeat_at.toISOString();
  expect(await heartbeat()).toBe('2026-01-01T00:00:00.000Z');
  const idle = await beat();
  expect(idle).toMatchObject({ held: true, queue_due_at: null });
  expect(await heartbeat()).toBe('2026-12-22T00:00:00.000Z');

  await db.exec(`INSERT INTO public.zalo_send_queue(organization_id, not_before, created_at) VALUES
    ('${org}', '2026-12-30', '2026-12-01'), ('${other}', NULL, '2026-12-20'), ('${org}', '2026-12-25', '2026-12-02');
    INSERT INTO public.zalo_send_queue(organization_id, status, created_at) VALUES ('${org}', 'sent', '2026-11-01');
    INSERT INTO public.zalo_send_queue(organization_id, channel, created_at) VALUES ('${org}', 'oa', '2026-11-01')`);
  expect(Date.parse((await beat()).queue_due_at)).toBe(Date.parse('2026-12-20T00:00:00Z')); // không hẹn giờ thì lấy giờ tạo
  expect(Date.parse((await beat(me, [org])).queue_due_at)).toBe(Date.parse('2026-12-25T00:00:00Z'));

  expect((await beat()).accounts_rev).toBe(idle.accounts_rev);
  await db.exec("UPDATE public.zalo_accounts SET qr_data='q'");
  expect((await beat()).accounts_rev).toBe(idle.accounts_rev);
  await db.exec("UPDATE public.zalo_accounts SET status='disconnected'");
  expect((await beat()).accounts_rev).not.toBe(idle.accounts_rev);
});

test('chỉ service_role gọi được hàm nhịp; không ai gọi thẳng được hàm trigger', async () => {
  const { rows } = await db.query(`SELECT r, has_function_privilege(r, 'public.zalo_worker_heartbeat_v1(uuid,timestamptz,uuid[])', 'EXECUTE') nhip,
    has_function_privilege(r, 'app_private.zalo_goi_worker_v1()', 'EXECUTE') goi FROM unnest(ARRAY['anon','authenticated','service_role']) r`);
  expect(rows).toEqual([{ r: 'anon', nhip: false, goi: false }, { r: 'authenticated', nhip: false, goi: false }, { r: 'service_role', nhip: true, goi: false }]);
});
