import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { objectId } from '../../supabase/functions/sale-deposit-inbox/deposit.ts';

const read = filename => readFileSync('supabase/migrations/' + filename, 'utf8');
const migration = read('20261227153010_tin_hieu_tuc_thi_ihome.sql');
const bell = migration.match(/-- BEGIN sale_deposit_bell[\s\S]*?-- END sale_deposit_bell/)[0];
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const org = id(1), other = id(2), room = id(3), owner = id(4), coOwner = id(5);
const bucket = 'sale-deposit-inbox-v1';
const db = new PGlite();
const path = (request = id(8), label = '101') => org + '/' + objectId(room, request, 'Tên tòa riêng', label);
const add = (key = path(), scope = bucket) =>
  db.query('INSERT INTO storage.objects VALUES ($1,$2) ON CONFLICT DO NOTHING', [scope, key]);
const alerts = async () => (await db.query('SELECT * FROM public.notifications ORDER BY user_id')).rows;
const waiting = async () => (await db.query('SELECT recipient FROM app_private.sale_deposit_bell_retry ORDER BY recipient')).rows.map(r => r.recipient);
const retry = () => db.exec('SELECT app_private.sale_deposit_bell_retry_v1()');

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA storage; CREATE SCHEMA app_private;
    CREATE TABLE storage.objects(bucket_id text,name text,PRIMARY KEY(bucket_id,name));
    CREATE TABLE public.rooms(id uuid,organization_id uuid,deleted_at timestamptz);
    INSERT INTO public.rooms VALUES ('${room}','${org}',null);
    CREATE TABLE public.notifications(id uuid PRIMARY KEY,organization_id uuid,user_id uuid,type text,
      channel text,status text,subject text,content text,metadata jsonb,push_state text);
    CREATE TABLE members(org uuid,person uuid,active boolean,owner boolean);
    INSERT INTO members VALUES ('${org}','${owner}',true,true), ('${org}','${coOwner}',true,true),
      ('${org}','${id(7)}',true,false), ('${org}','${id(9)}',false,true), ('${other}','${id(7)}',true,true);
    CREATE FUNCTION app_private.notification_members_v1(uuid) RETURNS SETOF uuid LANGUAGE sql AS
      $$ SELECT person FROM public.members WHERE org=$1 AND active $$;
    CREATE FUNCTION app_private.ie_actor_is_company_owner_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS
      $$ SELECT owner FROM public.members WHERE org=$1 AND person=$2 $$;
    CREATE TABLE muted(org uuid,person uuid);
    CREATE FUNCTION app_private.rt_bell_enabled_v1(uuid,uuid,text) RETURNS boolean LANGUAGE sql AS
      $$ SELECT $3='sale' AND NOT EXISTS(SELECT FROM public.muted WHERE org=$1 AND person=$2) $$;
  `);
  await db.exec(bell);
  await db.exec(bell);
}, 60_000);
afterAll(() => db.close());
beforeEach(() => db.exec('TRUNCATE storage.objects,public.notifications,public.muted,app_private.sale_deposit_bell_retry'));

it('chỉ chủ đang hoạt động ở đúng công ty nhận chuông, giữ kín hồ sơ và không đẩy ra ngoài', async () => {
  await add();
  expect(await alerts()).toEqual([owner, coOwner].map(user_id => ({
    id: expect.any(String), organization_id: org, user_id, type: 'CUSTOM', channel: 'IN_APP', status: 'PENDING',
    subject: 'Có giấy cọc mới', content: 'Mở Sale phòng → Giấy cọc để kiểm tra.',
    metadata: { event: 'SALE_DEPOSIT_INBOX', url: '/sale-phong?tab=deposits' }, push_state: null,
  })));
  const acl = await db.query(`SELECT has_function_privilege(u,'app_private.sale_deposit_bell_v1()','EXECUTE')
    OR has_function_privilege(u,'app_private.sale_deposit_bell_write_v1(uuid,uuid,uuid)','EXECUTE')
    OR has_function_privilege(u,'app_private.sale_deposit_bell_retry_v1()','EXECUTE')
    OR has_table_privilege(u,'app_private.sale_deposit_bell_retry','SELECT,INSERT,UPDATE,DELETE') AS allowed
    FROM unnest(array['anon','authenticated','service_role']) u`);
  expect(acl.rows.map(r => r.allowed)).toEqual([false, false, false]);
});

it('gửi lại sau đổi nhãn không trùng chuông, yêu cầu mới vẫn báo', async () => {
  await add();
  await add();
  await add(path(id(8), '102'));
  expect(await alerts()).toHaveLength(2);
  await add(path(id(10)));
  expect(await alerts()).toHaveLength(4);
});

it('bỏ qua bucket khác, đường dẫn sai, phòng khác công ty và phòng đã xóa', async () => {
  await add(path(), 'other');
  await add(path().replace(org, other));
  await add(path().replace(id(8), 'invalid'));
  await db.exec('BEGIN; UPDATE public.rooms SET deleted_at=now()');
  try {
    await add(path(id(11)));
    expect(await alerts()).toEqual([]);
  } finally {
    await db.exec('ROLLBACK');
  }
});

it('không cản lưu hồ sơ khi chuông hỏng, không phát cho giao dịch bị hủy', async () => {
  await db.exec('BEGIN');
  await add();
  await db.exec('ROLLBACK');
  expect(await alerts()).toEqual([]);
  expect(await waiting()).toEqual([]);
  await db.exec('BEGIN; ALTER TABLE public.notifications ADD CONSTRAINT broken CHECK (false)');
  try {
    await add();
    expect((await db.query('SELECT name FROM storage.objects')).rows).toEqual([{ name: path() }]);
    expect(await alerts()).toEqual([]);
    expect(await waiting()).toEqual([owner,coOwner]);
    await retry();
    expect(await waiting()).toEqual([owner,coOwner]);
    await db.exec('ALTER TABLE public.notifications DROP CONSTRAINT broken');
    await retry(); // Chưa đến nhịp thử lại.
    expect(await alerts()).toEqual([]);
    await db.exec('UPDATE app_private.sale_deposit_bell_retry SET due_at=now()');
    await retry();
    expect(await waiting()).toEqual([]);
    expect((await alerts()).map(n => n.user_id)).toEqual([owner,coOwner]);
    await db.exec('DELETE FROM public.notifications');
    await retry(); // Không khôi phục chuông người dùng đã xóa.
    expect(await alerts()).toEqual([]);
  } finally {
    await db.exec('ROLLBACK');
  }
});

it('chỉ bù lỗi từng chủ, không báo cho người đã tắt chuông hoặc chủ được bổ sung sau đó', async () => {
  await db.exec(`BEGIN; INSERT INTO muted VALUES ('${org}','${owner}');
    ALTER TABLE public.notifications ADD CONSTRAINT one_broken CHECK (user_id<>'${coOwner}')`);
  try {
    await add();
    expect(await alerts()).toEqual([]);
    expect(await waiting()).toEqual([coOwner]);
    await db.exec(`TRUNCATE muted; ALTER TABLE public.notifications DROP CONSTRAINT one_broken;
      UPDATE members SET owner=true WHERE person='${id(7)}'`);
    await retry();
    await retry();
    expect((await alerts()).map(n => n.user_id)).toEqual([coOwner]);
    expect(await waiting()).toEqual([]);
  } finally {
    await db.exec('ROLLBACK');
  }
});

it.each([
  'UPDATE members SET owner=false',
  'UPDATE members SET active=false',
  'INSERT INTO muted SELECT org,person FROM members',
  'UPDATE app_private.sale_deposit_bell_retry SET expires_at=now()',
])('bỏ hẳn chuông lỗi khi không còn phù hợp: %s', async change => {
  await db.exec('BEGIN; ALTER TABLE public.notifications ADD CONSTRAINT broken CHECK (false)');
  try {
    await add();
    expect(await waiting()).toEqual([owner,coOwner]);
    await db.exec('ALTER TABLE public.notifications DROP CONSTRAINT broken; '+change);
    await retry();
    expect(await waiting()).toEqual([]);
    expect(await alerts()).toEqual([]);
  } finally {
    await db.exec('ROLLBACK');
  }
});

it('không tạo lịch trên TEST, cài hai lần ở nơi có pg_cron chỉ tạo một lịch', async () => {
  await db.exec(`BEGIN; CREATE SCHEMA test_env; CREATE TABLE test_env.danh_dau(x int);
    CREATE SCHEMA cron; CREATE TABLE cron.job(jobname text,schedule text,command text);
    CREATE FUNCTION cron.schedule(text,text,text) RETURNS void LANGUAGE sql AS
      $$ INSERT INTO cron.job VALUES ($1,$2,$3) $$;`);
  try {
    await db.exec(bell);
    expect((await db.query('SELECT * FROM cron.job')).rows).toEqual([]);
    await db.exec('DROP TABLE test_env.danh_dau');
    await db.exec(bell);
    await db.exec(bell);
    expect((await db.query('SELECT * FROM cron.job')).rows).toEqual([{
      jobname:'rt-sale-deposit-retry-v1',schedule:'*/5 * * * *',
      command:expect.stringContaining('SELECT app_private.sale_deposit_bell_retry_v1()'),
    }]);
  } finally {
    await db.exec('ROLLBACK');
  }
});
