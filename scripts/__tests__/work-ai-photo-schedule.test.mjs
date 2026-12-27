import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';

const read = name => readFileSync('supabase/migrations/' + name, 'utf8').replaceAll('\r', '');
const before = read('20261218224742_hom_nay_gia_han_chuan_bi_phong_cham_ngay.sql');
const script = read('20261226060607_tang_toc_xep_anh_kiem_tra.sql');
const tick = 'CREATE OR REPLACE FUNCTION app_private.work_ai_tick_v1()';
const db = new PGlite();
beforeAll(async () => {
  await db.exec(`
    CREATE SCHEMA app_private;
    CREATE TABLE app_private.work_ai_settings(org int, timeline boolean, photos boolean, zalo boolean);
    INSERT INTO app_private.work_ai_settings VALUES (1,true,true,false),(2,true,false,false),(3,false,true,false);
    CREATE TABLE public.inspection_sessions(organization_id int, type text, status text, session_date date, ended_at timestamptz);
    CREATE TABLE app_private.work_ai_queue(kind text,state text,attempts int,available_at timestamptz,lease uuid,org int);
    CREATE TABLE app_private.work_ai_dispatch(nonce uuid default gen_random_uuid(),expires timestamptz);
    CREATE TABLE public.ai_usage_logs(organization_id int,feature text,created_at timestamptz);
    CREATE TABLE ticks(org int, mode text, day date);
    CREATE FUNCTION app_private.work_ai_eligible_v1(app_private.work_ai_queue) RETURNS boolean LANGUAGE sql AS 'SELECT true';
    CREATE FUNCTION app_private.work_queue_reasons_v1() RETURNS void LANGUAGE sql AS
      $$ INSERT INTO public.ticks VALUES (0,'reason',null) $$;
    CREATE FUNCTION app_private.work_ai_enqueue_v1(int,date,text) RETURNS void LANGUAGE sql AS
      $$ INSERT INTO public.ticks VALUES ($1,$3,$2) $$;
    ${before.slice(before.indexOf(tick), before.indexOf('CREATE OR REPLACE FUNCTION public.work_ai_claim_v1(p_nonce uuid)'))}
    REVOKE ALL ON FUNCTION app_private.work_ai_tick_v1() FROM PUBLIC;
  `);
  await db.exec(script);
  // Chỉ giả lập đồng hồ trong cơ sở dữ liệu dùng một lần. Không tạo pg_net.
  await db.exec(script.slice(script.indexOf(tick)).replace("now() AT TIME ZONE 'Asia/Ho_Chi_Minh'", "current_setting('test.clock')::timestamp"));
}, 30000);
afterAll(() => db.close());

async function run(time, sessions = '') {
  await db.exec(`
    TRUNCATE public.inspection_sessions, ticks;
    SET test.clock = '2026-12-21 ${time}';
    ${sessions}
    SELECT app_private.work_ai_tick_v1();
  `);
  return (await db.query('select org,mode,day::text from ticks order by org,mode')).rows;
}

const recent = `INSERT INTO public.inspection_sessions VALUES
  (1,'FULL','passed','2026-12-21',now()-interval '2 minutes'),
  (2,'FULL','passed','2026-12-21',now()),
  (3,'QUICK','passed','2026-12-21',now()),
  (3,'FULL','started','2026-12-21',now()),
  (3,'FULL','passed','2026-12-20',now()),
  (3,'FULL','passed','2026-12-21',now()-interval '6 minutes');`;

it('nhịp 3 phút chỉ nhận công ty bật ảnh có lượt FULL vừa đạt, kể cả ban đêm', async () => {
  for (const time of ['09:03','13:57','01:06']) {
    expect(await run(time, recent)).toEqual([{ org: 1, mode: 'photo', day: '2026-12-21' }]);
  }
  expect(await run('09:04', recent)).toEqual([]);
  expect(await run('09:09')).toEqual([]);
});
it('giữ quét bù, lý do và lượt đêm mỗi 15 phút, không lặp lượt ảnh', async () => {
  const atQuarter = [
    { org: 0, mode: 'reason', day: null },
    { org: 1, mode: 'photo', day: '2026-12-21' },
    { org: 3, mode: 'photo', day: '2026-12-21' },
  ];
  expect(await run('06:00')).toEqual(atQuarter);
  expect(await run('00:45', recent)).toEqual(atQuarter);
  const night = org => ({ org, mode: 'night', day: '2026-12-20' });
  expect(await run('01:00')).toEqual([atQuarter[0],night(1),atQuarter[1],night(2),night(3),atQuarter[2]]);
});
it('không chạy trên TEST, không đè định nghĩa khác', async () => {
  await db.exec("CREATE SCHEMA test_env; CREATE TABLE test_env.danh_dau(ref text); INSERT INTO test_env.danh_dau VALUES ('abcdeabcdeabcdeabcde')");
  expect(await run('01:00', recent)).toEqual([]);
  await expect(db.exec(script)).rejects.toThrow(/đã đổi/);
  await db.exec(before.slice(before.indexOf(tick), before.indexOf('CREATE OR REPLACE FUNCTION public.work_ai_claim_v1(p_nonce uuid)'))
    .replace('tryymsxyyckgbrmmvozx', 'abcdeabcdeabcdeabcde'));
  await db.exec(script);
  await db.exec(script);
  const { rows } = await db.query("select prosrc as body,proacl::text as acl from pg_proc where oid='app_private.work_ai_tick_v1()'::regprocedure");
  expect(rows[0].body).toContain('https://abcdeabcdeabcdeabcde.supabase.co/');
  expect(rows[0].body).not.toContain('tryymsxyyckgbrmmvozx');
  expect(rows[0].acl).not.toMatch(/[{,]=X/);
  await db.exec("UPDATE test_env.danh_dau SET ref='invalid'");
  await expect(db.exec(script)).rejects.toThrow(/Sai đích TEST/);
});
