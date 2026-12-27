import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';

const db = new PGlite();
const sql = () => readFileSync('supabase/migrations/20261226033021_hoa_don_qua_han_theo_gio_cong_ty.sql', 'utf8');
const tick = 'select app_private.invoice_overdue_tick_v1() as n';
const run = async () => (await db.query<{n:number}>(tick)).rows[0].n;
// now() cố định trong giao dịch. Chọn nửa đêm UTC gần nhất để cả mốc
// 21:00 hôm trước và 09:30 hôm nay đều cách now() dưới 24 giờ.
// AT TIME ZONE từ chối interval có thành phần ngày.
const beginFixture = `begin;
  insert into public.organizations values
    (1,'ACTIVE',fixture_day() + time '00:05'),
    (2,'ACTIVE',fixture_day() + time '00:04'),
    (3,'SUSPENDED',fixture_day() + time '00:05'),
    (4,'ACTIVE',fixture_day() - 1 + time '21:00');`;
beforeAll(async () => {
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
    create function public.fixture_day() returns date language sql stable as $$
      select ((now() at time zone 'UTC') + interval '12 hours')::date
    $$;
    create function app_private.org_timezone_v1(int) returns interval language sql stable as $$
      -- PostgreSQL lấy độ lệch đến giây nguyên. Giữ 00:05 ở đúng giây đầu phút.
      select local_now - date_trunc('second', now() at time zone 'UTC')
      from public.organizations where id=$1
    $$;
  `);
  await db.exec(sql());
  await db.exec(sql());
}, 30000);
afterAll(() => db.close());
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
  await db.exec(`${beginFixture}
    insert into public.invoices values
      (1,1,'APPROVED',fixture_day()-1,0,null),
      (2,1,'APPROVED',fixture_day(),0,null),
      (3,1,'PARTIAL_PAID',fixture_day()-1,200,null),
      (4,1,'APPROVED',fixture_day()-1,200,null),
      (5,1,'CANCELLED',fixture_day()-1,0,null),
      (6,1,'PAID',fixture_day()-1,500,null),
      (7,1,'APPROVED',fixture_day()-1,0,now()),
      (8,2,'APPROVED',fixture_day()-1,0,null),
      (9,3,'APPROVED',fixture_day()-1,0,null),
      (10,4,'APPROVED',fixture_day()-1,0,null),
      (11,1,'DRAFT',fixture_day()-1,0,null),
      (12,1,'APPROVED',fixture_day()-6,null,null);
    create temp table original as table public.invoices;`);
  try {
    expect(await run()).toBe(2);
    expect(await run()).toBe(0);
    expect((await db.query(`select id from public.invoices where status='OVERDUE' order by id`)).rows).toEqual([{id:1},{id:12}]);
    expect((await db.query(`select i.id from public.invoices i join original o using(id)
      where (to_jsonb(i)-'status') is distinct from (to_jsonb(o)-'status')
      or (i.id not in (1,12) and i.status<>o.status)`)).rows).toEqual([]);
    await db.exec("update public.organizations set local_now=fixture_day() + time '09:30' where id=2");
    expect(await run()).toBe(1);
    expect((await db.query("select status from public.invoices where id=8")).rows).toEqual([{status:'OVERDUE'}]);
  } finally { await db.exec('rollback'); }
});

it.each(['immediate','deferred'])('cô lập lỗi trigger %s để không chặn công ty khác và lần thử sau', async mode => {
  await db.exec(`${beginFixture}
    update public.organizations set local_now=fixture_day() + time '00:05';
    insert into public.invoices select id,id,'APPROVED',fixture_day()-1,0,null from public.organizations;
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
