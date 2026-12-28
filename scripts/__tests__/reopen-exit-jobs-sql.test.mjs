// Nạp cả hai nơi đọc danh sách. Chỉ kiểm tra jobs.status sẽ không bắt được việc mở mà không ai thấy.
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { thanHamSong } from '../lib/than-ham-song.mjs';

const [org, owner, crew, building, room, contract, worker, job, source] =
  Array.from({ length: 9 }, (_, i) => `00000000-0000-4000-8000-00000000000${i + 1}`);
const token = 'x'.repeat(72);
let db;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE SCHEMA auth;
    CREATE SCHEMA app_private;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${owner}'::uuid $$;
    CREATE FUNCTION app_private.ie_actor_is_company_owner_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$
      SELECT $1='${org}' AND $2='${owner}' $$;
    CREATE FUNCTION app_private.org_work_flag_v1(uuid,text) RETURNS boolean LANGUAGE sql AS $$
      SELECT $1='${org}' AND $2='cleaning_portal' $$;
    CREATE FUNCTION app_private.org_timezone_v1(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'Asia/Ho_Chi_Minh' $$;
    CREATE FUNCTION public.org_today_v1(uuid) RETURNS date LANGUAGE sql AS $$ SELECT date '2027-03-05' $$;
    CREATE FUNCTION app_private.org_is_workday_v1(uuid,date) RETURNS boolean LANGUAGE sql AS $$ SELECT extract(isodow FROM $2)<6 $$;
    CREATE FUNCTION app_private.staff_return_day_v1(uuid,uuid,date) RETURNS date LANGUAGE sql AS $$ SELECT $3 $$;
    CREATE TABLE app_private.job_deadline_writer_xids(transaction_id xid8, backend_pid int, job_id uuid, writer text,
      opened_at timestamptz, PRIMARY KEY(transaction_id,backend_pid,job_id));
    CREATE TABLE app_private.work_crew_link(org uuid, crew uuid, hash bytea, expires timestamptz, used_day date, used int);
    CREATE TABLE app_private.work_crew_file(name text);
    CREATE TABLE public.cleaning_crews(id uuid, organization_id uuid, is_active boolean);
    CREATE TABLE public.building_duties(building_id uuid, organization_id uuid, cleaning_crew_id uuid, excluded boolean);
    CREATE TABLE public.buildings(id uuid, organization_id uuid, name text, deleted_at timestamptz);
    CREATE TABLE public.rooms(LIKE public.buildings);
    CREATE TABLE public.contracts(id uuid, organization_id uuid, room_id uuid, deleted_at timestamptz, status text,
      start_date date, actual_end_date date);
    CREATE TABLE public.contract_exit_cases(contract_id uuid, state text);
    CREATE TABLE public.profiles(id uuid, full_name text);
    CREATE TABLE public.job_types(id uuid, name text, system_key text);
    CREATE TABLE public.job_sources(id uuid PRIMARY KEY, organization_id uuid, job_id uuid, source_type text,
      source_ref_id uuid, state text, close_reason text);
    CREATE TABLE public.jobs(id uuid PRIMARY KEY, organization_id uuid, building_id uuid, room_id uuid, job_type_id uuid,
      code text, title text, priority text, updated_at timestamptz, source_kind text, status text, assignee_id uuid,
      held_reason text, held_at timestamptz, system_closed_at timestamptz, system_close_reason text,
      exclude_from_salary boolean, deadline timestamptz, original_deadline timestamptz, postpone_count int DEFAULT 0);
    INSERT INTO public.buildings VALUES ('${building}','${org}','Nhà thử',NULL);
    INSERT INTO public.rooms VALUES ('${room}','${org}','Phòng thử',NULL);
    INSERT INTO public.cleaning_crews VALUES ('${crew}','${org}',true);
    INSERT INTO public.building_duties VALUES ('${building}','${org}','${crew}',false);
    INSERT INTO app_private.work_crew_link(org,crew,hash,expires)
      VALUES ('${org}','${crew}',sha256(convert_to('${token}','UTF8')),now()+interval '1 day');
  `);
  for (const fn of [
    'app_private.org_next_workday_v1', 'app_private.job_deadline_on_day_v1', 'app_private.job_deadline_write_v1',
    'app_private.turnover_close_source_v1', 'app_private.reopen_exit_jobs_v1', 'app_private.work_crew_job_v1',
    'public.crew_work_v1', 'public.owner_review_queue_v1',
  ]) await db.exec(thanHamSong(fn).sql);
}, 60_000);

beforeEach(async () => { await db.exec('BEGIN'); });
afterEach(async () => { await db.exec('ROLLBACK'); });
afterAll(async () => { await db?.close(); });

async function open(type, assignee = null) {
  await db.query(`INSERT INTO public.jobs(id,organization_id,building_id,room_id,source_kind,status,assignee_id,held_reason,held_at,deadline)
    VALUES ($1,$2,$3,$4,'SYSTEM','IN_PROGRESS',$5,CASE WHEN $5::uuid IS NULL THEN 'UNASSIGNED' END,
      CASE WHEN $5::uuid IS NULL THEN now() END,'2027-03-05 15:00+07')`, [job, org, building, room, assignee]);
  await db.query(`INSERT INTO public.job_sources(id,organization_id,job_id,source_type,source_ref_id,state)
    VALUES ($1,$2,$3,$4,$5,'OPEN')`, [source, org, job, type, type === 'CLEAN_ROOM' ? room : contract]);
}

async function close(reason) {
  const { rows } = await db.query(`SELECT app_private.turnover_close_source_v1($1,$2,'SYSTEM_CLOSED',$2) AS result`, [source, reason]);
  expect(rows[0].result).toBe('job_closed');
}

async function reopen(mistake) {
  await db.query('SELECT app_private.reopen_exit_jobs_v1($1,$2,$3,now(),NULL,$4)', [org, contract, room, mistake]);
}

async function lists() {
  const { rows: [result] } = await db.query(`SELECT public.crew_work_v1($1,'list') AS crew,
    public.owner_review_queue_v1($2)->'held_jobs' AS held`, [token, org]);
  return { crew: result.crew.map(item => item.id), held: result.held.map(item => item.job_id) };
}

it('huỷ hợp đồng nhầm trả đúng việc dọn về cổng đội dọn và hộp chờ của chủ, kể cả khi gọi lại', async () => {
  await open('CLEAN_ROOM');
  expect(await lists()).toEqual({ crew: [job], held: [job] });
  await close('NEW_TENANT');
  expect(await lists()).toEqual({ crew: [], held: [] });
  await reopen(true);
  expect(await lists()).toEqual({ crew: [job], held: [job] });
  await reopen(true);
  expect(await lists()).toEqual({ crew: [job], held: [job] });
});

it.each(['DEPOSIT', 'ARRIVAL', 'RENEWAL_ASK', 'OVERDUE_CLOSE'])('lùi trả phòng đưa việc %s chưa giao về hộp chờ, không gửi cho đội dọn', async type => {
  await open(type);
  await close('EXIT_CASE');
  expect(await lists()).toEqual({ crew: [], held: [] });
  await reopen(false);
  expect(await lists()).toEqual({ crew: [], held: [job] });
  const { rows } = await db.query(`SELECT held_reason, held_at IS NOT NULL AS stamped, deadline='2027-03-08 15:00+07' AS monday
    FROM public.jobs WHERE id=$1`, [job]);
  expect(rows).toEqual([{ held_reason: 'UNASSIGNED', stamped: true, monday: true }]);
});

it('việc đã giao vẫn mở cho đúng người, không đưa về danh sách chờ nhận', async () => {
  await open('OVERDUE_CLOSE', worker);
  await close('SOURCE_GONE');
  await reopen(false);
  const { rows } = await db.query(`SELECT status, assignee_id, held_reason, held_at, state
    FROM public.jobs j JOIN public.job_sources s ON s.job_id=j.id WHERE j.id=$1`, [job]);
  expect(rows).toEqual([{ status: 'IN_PROGRESS', assignee_id: worker, held_reason: null, held_at: null, state: 'OPEN' }]);
  expect(await lists()).toEqual({ crew: [], held: [] });
});
