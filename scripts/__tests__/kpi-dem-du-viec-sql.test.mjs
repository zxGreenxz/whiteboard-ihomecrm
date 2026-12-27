// Cụm PostgreSQL riêng, toàn bộ dữ liệu là giả. Dùng thân thật của hàm tính ô, tính điểm,
// xét công việc, tính khoảng trống và trigger làm lại. Các nguồn không liên quan trả rỗng.
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { localCluster } from '../../infra/hermes-broker/crm-shared-read-sql-fixture.mjs';
import { thanHamSong } from '../lib/than-ham-song.mjs';

const file = readdirSync('supabase/migrations').find(f => f.endsWith('_work_evidence_and_salary_owner.sql'));
const migration = readFileSync('supabase/migrations/' + file, 'utf8').replaceAll('\r', '');
const [org, user, other, building, home, room] = [1, 2, 3, 4, 5, 6].map(i => "'00000000-0000-4000-8000-" + String(i).padStart(12, '0') + "'::uuid");
const day = "date '2027-03-08'", time = minute => `(${day}::timestamp + make_interval(mins=>${minute})) AT TIME ZONE 'Asia/Ho_Chi_Minh'`;
let cluster, db;
const sql = async query => (await db.query(query)).rows;
const one = async query => (await sql(query))[0];

beforeAll(async () => {
  cluster = await localCluster({ diagnostic: () => {} }, { initdbArgs: ['--no-sync', '--set=fsync=off'] });
  db = await cluster.pool.connect();
  await db.query(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
    CREATE SCHEMA app_private;
    CREATE TABLE public.buildings(id uuid,organization_id uuid,deleted_at timestamptz);
    CREATE TABLE public.rooms(id uuid,organization_id uuid,building_id uuid);
    CREATE TABLE public.manager_salary_config(id uuid,organization_id uuid,staff_id uuid,room_id uuid,is_active boolean,
      effective_from date,effective_to date,updated_at timestamptz);
    CREATE TABLE public.staff_activity_events(table_name text,occurred_at timestamptz,organization_id uuid,actor_id uuid,indirect boolean);
    CREATE TABLE public.invoices(organization_id uuid,user_id uuid,created_at timestamptz,deleted_at timestamptz,kind text DEFAULT 'MONTHLY');
    CREATE TABLE public.meter_readings(organization_id uuid,user_id uuid,recorded_by uuid,created_at timestamptz);
    CREATE TABLE public.income_expenses(organization_id uuid,user_id uuid,created_at timestamptz,repeat_parent_id uuid,
      payment_collection_id uuid,system_source text,type text DEFAULT 'EXPENSE',payment_id uuid);
    CREATE TABLE public.deposits(organization_id uuid,user_id uuid,created_at timestamptz);
    CREATE TABLE public.contract_drafts(organization_id uuid,created_by uuid,created_at timestamptz);
    CREATE TABLE public.room_turnover_events(organization_id uuid,actor_id uuid,created_at timestamptz);
    CREATE TABLE public.zalo_messages(organization_id uuid,sent_by uuid,created_at timestamptz,direction text,client_dedup_key text);
    CREATE TABLE public.jobs(id uuid,organization_id uuid,assignee_id uuid,created_at timestamptz,status text,deadline timestamptz,
      completion_time timestamptz,priority text,held_reason text,system_close_reason text);
    CREATE TABLE public.job_deadline_changes(id uuid,organization_id uuid,job_id uuid,kind text,status text,owner_decision text,
      old_deadline timestamptz,new_deadline timestamptz,created_at timestamptz,seq int);
    CREATE TABLE public.organization_memberships(organization_id uuid,user_id uuid,status text);
    CREATE TABLE public.salary_monthly(organization_id uuid,user_id uuid,staff_id uuid,period_month date,paid numeric,locked_at timestamptz);
    CREATE TABLE app_private.gps_checkin_pings(organization_id uuid,user_id uuid,slot_at timestamptz,nearest_building_id uuid,
      fix_status text DEFAULT 'fresh',is_mock boolean DEFAULT false,nearest_distance_m int DEFAULT 30,accuracy_m real DEFAULT 20);
    CREATE TABLE app_private.staff_call_logs(organization_id uuid,user_id uuid,started_at timestamptz,duration_sec int);
    CREATE TABLE app_private.day_actions(organization_id uuid,actor uuid,work_day date,happened timestamptz,recipient uuid,job_id uuid,plan uuid);
    CREATE TABLE app_private.day_plans(id uuid,organization_id uuid,assignee uuid,starts date,first_min int,times int,gap int,urgent boolean);
    CREATE TABLE app_private.work_rules(rev int,mode text,people uuid[],threshold int,starts int,ends int);
    CREATE TABLE app_private.work_evening(org uuid,person uuid,day date,answer text,checked boolean);
    CREATE TABLE app_private.work_weeks(org uuid,monday date);
    CREATE TABLE app_private.work_gaps(org uuid,person uuid,day date,minute int,minutes int,choice text,note text,accepted boolean,
      PRIMARY KEY(org,person,day,minute));
    CREATE TABLE app_private.work_results(org uuid,person uuid,day date,job uuid,result text);
    CREATE TABLE app_private.work_scores(org uuid,person uuid,day date,rev int,mode text,jobs int,done int,postponed int,abandoned int,
      factor numeric,gap int,private_minutes int,minutes int,evening_pending boolean,reply text,forgiven boolean,PRIMARY KEY(org,person,day));
    CREATE TABLE exclusions(day date,reason text);
    CREATE FUNCTION app_private.work_rule_v1(uuid,date) RETURNS SETOF app_private.work_rules LANGUAGE sql AS $$SELECT * FROM app_private.work_rules$$;
    CREATE FUNCTION app_private.staff_day_events_v1(uuid,date,uuid[]) RETURNS jsonb LANGUAGE sql AS $$SELECT '[]'::jsonb$$;
    CREATE FUNCTION app_private.staff_on_leave_v1(uuid,date) RETURNS boolean LANGUAGE sql AS $$SELECT EXISTS(SELECT 1 FROM public.exclusions WHERE day=$2 AND reason='leave')$$;
    CREATE FUNCTION app_private.org_is_workday_v1(uuid,date) RETURNS boolean LANGUAGE sql AS $$SELECT extract(isodow FROM $2)<>7 AND NOT EXISTS(SELECT 1 FROM public.exclusions WHERE day=$2 AND reason='holiday')$$;
    CREATE FUNCTION app_private.day_due_v1(app_private.day_plans,date) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
    CREATE FUNCTION app_private.work_items_v1(uuid,uuid,date) RETURNS TABLE(id uuid,excluded boolean,deadline timestamptz,created_at timestamptz,completion_time timestamptz)
      LANGUAGE sql AS $$SELECT id,false,deadline,created_at,completion_time FROM public.jobs WHERE organization_id=$1 AND assignee_id=$2$$;
    CREATE FUNCTION app_private.work_alert_v1(uuid,uuid,date,text,text) RETURNS void LANGUAGE sql AS $$SELECT NULL::void$$;
    CREATE FUNCTION app_private.work_evening_proof_v1(uuid,uuid,date) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
    CREATE FUNCTION app_private.org_active_member_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
    CREATE FUNCTION app_private.ie_actor_is_company_owner_v1(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
    CREATE FUNCTION app_private.v5_salary_org_of_user_v1(uuid) RETURNS uuid LANGUAGE sql AS $$SELECT ${org}$$;
    CREATE FUNCTION public.vn_local_date(timestamptz) RETURNS date LANGUAGE sql AS $$SELECT ($1 AT TIME ZONE 'Asia/Ho_Chi_Minh')::date$$;
    INSERT INTO app_private.work_rules VALUES (1,'live',ARRAY[${user}],60,540,1020);
    INSERT INTO public.rooms VALUES(${room},${org},${home});
    SET check_function_bodies=off;`);
  for (const name of ['work_ai_day_v1', 'work_blocks_v1', 'work_day_factor_v1', 'work_outcomes_v1', 'work_score_v1',
    'work_gaps_v1', 'work_streak_v1', 'rescore_work_action_v1']) {
    await db.query(thanHamSong('app_private.' + name, { truoc: file }).sql);
  }
  await db.query(thanHamSong('public.v5_apply_lock_adjustments', { truoc: file }).sql);
  await db.query(`
    SET check_function_bodies=on;
    GRANT EXECUTE ON FUNCTION public.v5_apply_lock_adjustments(date) TO authenticated,service_role;
    CREATE TRIGGER test_rescore AFTER INSERT ON app_private.day_actions FOR EACH ROW EXECUTE FUNCTION app_private.rescore_work_action_v1();`);
  await db.query(migration);
  await db.query(migration);
}, 90000);

beforeEach(async () => {
  await db.query(`TRUNCATE public.invoices,public.meter_readings,public.income_expenses,public.deposits,public.contract_drafts,
    public.room_turnover_events,public.zalo_messages,public.manager_salary_config,public.salary_monthly,public.jobs,public.exclusions,
    app_private.gps_checkin_pings,app_private.day_actions,app_private.work_results,app_private.work_scores,app_private.work_gaps,app_private.work_weeks`);
});
afterAll(async () => { db?.release(); await cluster?.pool.end(); cluster?.cleanup(); }, 60000);

const blocks = `app_private.work_blocks_v1(${org},${user},${day},${time(1100)})`;
const measure = () => one(`SELECT coalesce(sum(span) FILTER(WHERE kind='gap'),0)::int gap,
  coalesce(sum(span) FILTER(WHERE kind='break'),0)::int rest,
  coalesce(sum(span) FILTER(WHERE 'gps'=ANY(proof)),0)::int gps FROM ${blocks}`);
const invoices = (who, last = 39) => db.query(`INSERT INTO public.invoices
  SELECT ${org},${who},${time('600+i%15')},${time(900)} FROM generate_series(0,${last}) i`);
const pings = (where, start, count) => db.query(`INSERT INTO app_private.gps_checkin_pings(organization_id,user_id,slot_at,nearest_building_id)
  SELECT ${org},${user},${time(start+'+i*15')},${where} FROM generate_series(0,${count-1}) i`);
const score = () => one(`SELECT app_private.work_score_v1(${org},${user},${day}) ok`);

it.each([
  ['invoices', 'user_id', ''],
  ['meter_readings', 'recorded_by', ''],
  ['income_expenses', 'user_id', ''],
  ['deposits', 'user_id', ''],
  ['contract_drafts', 'created_by', ''],
  ['room_turnover_events', 'actor_id', ''],
  ['zalo_messages', 'sent_by', ", 'out',gen_random_uuid()::text"],
])('%s không tính thao tác của người khác hoặc công ty khác', async (table, actor, extra) => {
  const fields = 'organization_id,' + actor + ',created_at' + (extra ? ',direction,client_dedup_key' : '');
  await db.query(`INSERT INTO public.${table}(${fields}) VALUES
    (${org},${other},${time(620)}${extra}),(${other},${user},${time(640)}${extra})`);
  expect((await measure()).gap).toBe(390);
});

it.each([
  ['cấn tiền phòng vào lương', 'gen_random_uuid()', 'NULL'],
  ['ghi nhận tiền dư', 'NULL', "'customer_credit.recognition'"],
])('không tính phiếu tự sinh khi %s', async (_, payment, source) => {
  await db.query(`INSERT INTO public.income_expenses(organization_id,user_id,created_at,payment_id,system_source,type)
    VALUES(${org},${user},${time(630)},${payment},${source},'INCOME')`);
  expect((await measure()).gap).toBe(390);
});

it('không tính phiếu thu hộ, hoàn thu, thanh lý hay phiếu chi do người khác bấm bàn giao', async () => {
  await db.query(`INSERT INTO public.invoices(organization_id,user_id,created_at,kind)
      VALUES(${org},${user},${time(640)},'SETTLEMENT');
    INSERT INTO public.income_expenses(organization_id,user_id,created_at,payment_collection_id,system_source,type) VALUES
      (${org},${user},${time(1017)},gen_random_uuid(),NULL,'INCOME'),
      (${org},${user},${time(630)},NULL,'invoice.collection.reverse.v5','EXPENSE'),
      (${org},${user},${time(650)},NULL,'termination.refund','EXPENSE'),
      (${org},${user},${time(670)},NULL,'termination.collect','INCOME'),
      (${org},${user},${time(700)},NULL,'handover.transfer','EXPENSE')`);
  expect((await measure()).gap).toBe(390);
  await db.query(`INSERT INTO public.income_expenses(organization_id,user_id,created_at,system_source,type)
    VALUES(${org},${user},${time(1017)},'handover.transfer','INCOME')`);
  expect(await one(`SELECT m,span,proof FROM ${blocks} WHERE kind='office'`))
    .toEqual({m:1005,span:15,proof:['crm_income_expenses']});
});

it('40 hoá đơn đã huỷ chỉ tính một ô, hoá đơn máy và người khác không tính', async () => {
  await invoices(other);
  await db.query(`INSERT INTO public.invoices VALUES (${other},${user},${time(720)},NULL)`);
  expect(await measure()).toEqual({ gap: 390, rest: 90, gps: 0 });
  await invoices(user);
  expect(await measure()).toEqual({ gap: 375, rest: 90, gps: 0 });
  expect(await one(`SELECT m,span,proof FROM ${blocks} WHERE kind='office'`)).toEqual({ m: 600, span: 15, proof: ['crm_invoices'] });
  await db.query(`SELECT app_private.work_gaps_v1(${org},${user},${day},${time(1100)})`);
  expect(await one('SELECT sum(minutes)::int gap FROM app_private.work_gaps')).toEqual({ gap: 375 });
});

it('hai lần ghi điện ở hai ô, ưu tiên người ghi và chỉ dùng người tạo khi khuyết', async () => {
  await db.query(`INSERT INTO public.meter_readings VALUES
    (${org},${other},${user},${time(845)}),(${org},${user},NULL,${time(860)}),(${org},${user},${other},${time(910)})`);
  expect(await one(`SELECT m,span,proof FROM ${blocks} WHERE kind='office'`)).toEqual({ m: 840, span: 30, proof: ['crm_meter_readings'] });
});

it('phân biệt phiếu định kỳ và tin tự động với các thao tác của nhân viên', async () => {
  await db.query(`INSERT INTO public.income_expenses VALUES(${org},${user},${time(700)},${other});
    INSERT INTO public.zalo_messages VALUES(${org},${user},${time(700)},'out','hermes-group:scheduled'),
      (${org},${user},${time(700)},'in',gen_random_uuid()::text);`);
  expect((await measure()).gap).toBe(390);
  await db.query(`INSERT INTO public.income_expenses VALUES(${org},${user},${time(700)},NULL);
    INSERT INTO public.deposits VALUES(${org},${user},${time(700)});
    INSERT INTO public.contract_drafts VALUES(${org},${user},${time(700)});
    INSERT INTO public.room_turnover_events VALUES(${org},${user},${time(700)});
    INSERT INTO public.zalo_messages VALUES(${org},${user},${time(700)},'out',gen_random_uuid()::text);`);
  expect((await one(`SELECT proof FROM ${blocks} WHERE kind='office'`)).proof.sort()).toEqual([
    'crm_contract_drafts', 'crm_deposits', 'crm_income_expenses', 'crm_room_turnover_events', 'crm_zalo_messages']);
  expect((await measure()).gap).toBe(375);
});

it('ở toà ba giờ tính đủ 12 ô, không ghi nhận khi toà là nơi ở theo cấu hình', async () => {
  await pings(building,540,12);
  expect(await measure()).toEqual({ gap: 210, rest: 90, gps: 180 });
  await db.query(`UPDATE public.rooms SET building_id=${building};
    INSERT INTO public.manager_salary_config VALUES(gen_random_uuid(),${org},${user},${room},true,${day},NULL,now())`);
  expect((await measure()).gps).toBe(0);
  await db.query(`UPDATE public.rooms SET building_id=${home}`);
  expect((await measure()).gps).toBe(180);
});

const demNha = (where, first, last) => db.query(`INSERT INTO app_private.gps_checkin_pings(organization_id,user_id,slot_at,nearest_building_id)
  SELECT ${org},${user},${time('minute-i*1440')},${where} FROM generate_series(${first},${last}) i
    CROSS JOIN unnest(ARRAY[480,1260]) minute`);

it('ghé buổi tối một lần, hoặc có dấu sáng và tối khác ngày thì không được coi là nhà', async () => {
  await pings(building,540,12);
  await pings(building,1260-1440*20,1);
  expect((await measure()).gps).toBe(180);
  await db.query(`INSERT INTO app_private.gps_checkin_pings(organization_id,user_id,slot_at,nearest_building_id)
    SELECT ${org},${user},${time('480-i*1440')},${building} FROM generate_series(1,10) i
    UNION ALL SELECT ${org},${user},${time('1260-i*1440')},${building} FROM generate_series(11,19) i`);
  expect((await measure()).gps).toBe(180);
});

it('đủ 10 ngày có cả dấu 8 giờ và 21 giờ trong 30 ngày trước, cấu hình phòng vẫn ưu tiên', async () => {
  await pings(building,540,12);
  await demNha(building,1,9);
  await demNha(building,31,31);
  await demNha(building,0,0);
  expect((await measure()).gps).toBe(180);
  await demNha(building,30,30);
  expect((await measure()).gps).toBe(0);
  await db.query(`INSERT INTO public.manager_salary_config VALUES(gen_random_uuid(),${org},${user},${room},true,${day},NULL,now())`);
  expect((await measure()).gps).toBe(180);
});

it('hai toà bằng số ngày đủ dấu thì không loại toà nào, có một toà đứng đầu mới loại', async () => {
  await pings(building,540,8);
  await pings(home,870,4);
  await demNha(building,1,10);
  await demNha(home,11,20);
  expect((await measure()).gps).toBe(180);
  await demNha(home,21,21);
  expect((await measure()).gps).toBe(120);
});

it('đọc thêm điểm kề trước và sau ca, chỉ cộng hai ô trong ca', async () => {
  for (const m of [510,540,1005,1035]) await pings(building,m,1);
  expect(await measure()).toEqual({gap:360,rest:90,gps:30});
});

it.each(['is_mock=true', 'accuracy_m=250', 'nearest_distance_m=180', "fix_status='stale'"])('một điểm lẻ và một điểm không hợp lệ (%s) không tính', async set => {
  await pings(building,540,2);
  await db.query(`UPDATE app_private.gps_checkin_pings SET ${set} WHERE slot_at=${time(555)}`);
  expect((await measure()).gps).toBe(0);
});

it('hai điểm cách 30 phút được tính, cách hơn thì không', async () => {
  await pings(building,540,1);
  await pings(building,571,1);
  expect((await measure()).gps).toBe(0);
  await db.query(`UPDATE app_private.gps_checkin_pings SET slot_at=${time(570)} WHERE slot_at=${time(571)}`);
  expect((await measure()).gps).toBe(30);
});

it.each([[18,120,'pause'],[19,105,null]])('giữ mốc tạm dừng chuỗi với %i ô có chứng cứ', async (count,gap,streak) => {
  await pings(building,540,count);
  expect(await score()).toEqual({ ok: true });
  expect(await one(`SELECT gap,app_private.work_streak_v1(person,day) streak FROM app_private.work_scores`)).toEqual({ gap, streak });
});

it('không chấm ngày nghỉ, không chấm lại tuần đã khoá hay ngày đã phản hồi', async () => {
  await db.query(`INSERT INTO public.exclusions VALUES(${day},'leave')`);
  expect(await score()).toEqual({ ok: false });
  await db.query("UPDATE public.exclusions SET reason='holiday'");
  expect(await score()).toEqual({ ok: false });
  expect(await one(`SELECT app_private.work_score_v1(${org},${user},${day}-1) ok`)).toEqual({ ok: false });
  await db.query('TRUNCATE public.exclusions');
  expect(await score()).toEqual({ ok: true });
  await db.query(`UPDATE app_private.work_scores SET reply='đã trả lời'`);
  expect(await score()).toEqual({ ok: false });
  await db.query(`UPDATE app_private.work_scores SET reply=NULL; INSERT INTO app_private.work_weeks VALUES(${org},${day})`);
  expect(await score()).toEqual({ ok: false });
});

it.each(['locked_at=now()', 'paid=1'])('giữ điểm việc cũ của nhân viên khi bảng lương do chủ đứng tên (%s)', async set => {
  const job = 'gen_random_uuid()';
  await db.query(`INSERT INTO public.jobs VALUES(${job},${org},${user},${time(540)},'COMPLETED',${time(800)},${time(730)},NULL,NULL,NULL)`);
  expect(await score()).toEqual({ ok: true });
  await db.query(`INSERT INTO public.salary_monthly VALUES (${org},${other},${user},date '2027-03-01',0,NULL);
    UPDATE public.salary_monthly SET ${set};
    UPDATE public.jobs SET completion_time=NULL,deadline=${time(800)}+interval '1 day';
    INSERT INTO app_private.day_actions SELECT ${org},${other},${day},${time(810)},${user},id,NULL FROM public.jobs`);
  expect(await one('SELECT done FROM app_private.work_scores')).toEqual({ done: 1 });
  expect(await sql(`SELECT * FROM app_private.work_outcomes_v1(${org},${user},${day}+1)`)).toEqual([]);
  await db.query('TRUNCATE public.salary_monthly');
  expect(await sql(`SELECT * FROM app_private.work_outcomes_v1(${org},${user},${day}+1)`)).toHaveLength(1);
});

it('tab cũ và khách bị từ chối, quyền dịch vụ được giữ', async () => {
  const fn = "'public.v5_apply_lock_adjustments(date)'";
  expect(await one(`SELECT has_function_privilege('anon',${fn},'EXECUTE') guest,
    has_function_privilege('authenticated',${fn},'EXECUTE') staff,
    has_function_privilege('service_role',${fn},'EXECUTE') service`)).toEqual({ guest: false, staff: false, service: true });
  try {
    await db.query('SET ROLE authenticated');
    await expect(db.query(`SELECT public.v5_apply_lock_adjustments(${day})`)).rejects.toMatchObject({ code: '42501' });
  } finally {
    await db.query('RESET ROLE');
  }
});
