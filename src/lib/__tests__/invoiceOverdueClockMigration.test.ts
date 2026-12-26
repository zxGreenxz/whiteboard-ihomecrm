import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const db = new PGlite();
const sql = () => readFileSync('supabase/migrations/20261226033021_hoa_don_qua_han_theo_gio_cong_ty.sql', 'utf8');
const tick = 'select app_private.invoice_overdue_tick_v1() as n';
const run = async () => (await db.query<{n:number}>(tick)).rows[0].n;
beforeAll(async () => {
  // Ghim giờ UTC để chênh lệch với giờ công ty luôn dưới 24 giờ. AT TIME ZONE từ chối interval có phần ngày.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-26T00:00:00Z'));
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema app_private;
    create schema cron;
    create table cron.job(jobname text primary key, schedule text, command text,
      active boolean default true, username text default current_user);
    create function cron.schedule(text,text,text) returns void language sql as $$
      insert into cron.job(jobname,schedule,command) values ($1,$2,$3)
      on conflict (jobname) do update set schedule=$2, command=$3
    $$;
    create table public.organizations(id int primary key, status text, local_now timestamp);
    create table public.invoices(id int primary key, organization_id int, status text,
      due_date date, paid_amount numeric, deleted_at timestamptz);
    -- Cố định giờ của từng công ty, độc lập ngày trên máy chạy.
    create function app_private.org_timezone_v1(int) returns interval language sql stable as $$
      select local_now - (now() at time zone 'UTC') from public.organizations where id=$1
    $$;
    insert into public.organizations values
      (1,'ACTIVE','2026-12-26 00:05'),(2,'ACTIVE','2026-12-26 00:04'),
      (3,'SUSPENDED','2026-12-26 00:05'),(4,'ACTIVE','2026-12-25 21:00');
  `);
  await db.exec(sql());
  await db.exec(sql());
}, 30000);
afterAll(() => {
  vi.useRealTimers();
  return db.close();
});
it('đăng ký một lịch chạy bù và từ chối thực thi từ các vai trò ứng dụng',async()=>{
  expect((await db.query('select schedule,command from cron.job')).rows).toEqual([
    {schedule:'5,20,35,50 * * * *',command:'SELECT app_private.invoice_overdue_tick_v1();'},
  ]);
  const rights=await db.query(`select rolname from pg_roles
    where rolname in ('anon','authenticated','service_role')
    and has_function_privilege(rolname,'app_private.invoice_overdue_tick_v1()','EXECUTE')`);
  expect(rights.rows).toEqual([]);
});
it('chỉ đổi hóa đơn đã duyệt chưa thu theo ngày công ty, chạy lại không đếm trùng',async()=>{
  await db.exec(`begin;
    insert into public.invoices values
      (1,1,'APPROVED','2026-12-25',0,null),
      (2,1,'APPROVED','2026-12-26',0,null),
      (3,1,'PARTIAL_PAID','2026-12-25',200,null),
      (4,1,'APPROVED','2026-12-25',200,null),
      (5,1,'CANCELLED','2026-12-25',0,null),
      (6,1,'PAID','2026-12-25',500,null),
      (7,1,'APPROVED','2026-12-25',0,now()),
      (8,2,'APPROVED','2026-12-25',0,null),
      (9,3,'APPROVED','2026-12-25',0,null),
      (10,4,'APPROVED','2026-12-25',0,null),
      (11,1,'DRAFT','2026-12-25',0,null),
      (12,1,'APPROVED','2026-12-20',null,null);
    create temp table original as table public.invoices;`);
  try {
    expect(await run()).toBe(2);
    expect(await run()).toBe(0);
    expect((await db.query(`select id from public.invoices where status='OVERDUE' order by id`)).rows).toEqual([{id:1},{id:12}]);
    expect((await db.query(`select i.id from public.invoices i join original o using(id)
      where (to_jsonb(i)-'status') is distinct from (to_jsonb(o)-'status')
      or (i.id not in (1,12) and i.status<>o.status)`)).rows).toEqual([]);
    await db.exec("update public.organizations set local_now='2026-12-26 09:30' where id=2");
    expect(await run()).toBe(1);
    expect((await db.query("select status from public.invoices where id=8")).rows).toEqual([{status:'OVERDUE'}]);
  } finally { await db.exec('rollback'); }
});

it.each(['immediate','deferred'])('cô lập lỗi trigger %s để không chặn công ty khác và lần thử sau', async mode => {
  await db.exec(`begin;
    update public.organizations set local_now='2026-12-26 00:05';
    insert into public.invoices select id,id,'APPROVED','2026-12-25',0,null from public.organizations;
    create function public.simulate_error() returns trigger language plpgsql as $tr$
      begin
        if NEW.organization_id=2 then raise exception 'TEST'; end if;
        return NEW;
      end;
    $tr$;
    create constraint trigger org_failure after update on public.invoices deferrable initially ${mode}
      for each row execute function public.simulate_error();`);
  try {
    expect(await run()).toBe(2);
    await db.exec('set constraints all immediate');
    expect((await db.query("select id from public.invoices where status='OVERDUE' order by id")).rows).toEqual([{id:1},{id:4}]);
    await db.exec('drop trigger org_failure on public.invoices');
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
  } finally { await db.exec('rollback'); }
});
