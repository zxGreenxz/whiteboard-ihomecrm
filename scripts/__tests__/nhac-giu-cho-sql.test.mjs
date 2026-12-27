import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { thanHamSong } from '../lib/than-ham-song.mjs';
import { CHU, CTY, TOA, homNay, id, moNen } from './mot-duong-thu-chi-nen.mjs';

const tep = '20261226132614_nhac_giu_cho_toi_khi_ky.sql';
const migration = readFileSync('supabase/migrations/' + tep, 'utf8');
const thu = readFileSync('scripts/tests/test-hom-nay-46.sql', 'utf8');
const ca = thu.slice(thu.indexOf('DO $giu$'), thu.indexOf('END $giu$;') + 'END $giu$;'.length)
  .replace('dddd0000-0000-4000-8000-000000000001', CTY);
const phong = id(46);
let n;

beforeAll(async () => {
  n = await moNen({ goc: ['app_private.work_other_v1','public.owner_handle_held_job_v1'], trigger: [
    'trigger_generate_job_code', 'z10_jobs_source_kind_sys', 'trigger_jobs_stamp_completion_time',
  ] });
  // Trigger đóng việc dùng giờ thật. Chỉ coi hôm nay là ngày làm việc trong cụm tạm.
  const lich = thanHamSong('app_private.org_is_workday_v1').sql;
  const lichThu = lich.replace('ELSE EXTRACT(dow FROM p_day)',
    "ELSE p_day = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date OR EXTRACT(dow FROM p_day)");
  if (lichThu === lich) throw new Error('Không đặt được ngày làm việc cho ca giữ chỗ');
  await n.pool.query(lichThu);
  await n.pool.query(`INSERT INTO public.org_work_settings(organization_id,settings)
    VALUES($1,'{"flags":{"autogen":true,"reservation":true}}')`, [CTY]);
  await n.pool.query("INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES($1,$2,$3,'Phòng thử',10000,0)", [phong, CTY, TOA]);
  await n.pool.query(`INSERT INTO public.contracts(id,organization_id,user_id,room_id,public_code,signed_date,start_date,end_date,rent_price)
    VALUES($1,$2,$3,$4,'HopDongMau',$5,$5,$6,10000)`, [id(47), CTY, CHU, phong, homNay(), homNay(300)]);
}, 90_000);
afterAll(async () => { await n?.dong(); }, 60_000);

describe('Giữ việc nhắc giữ chỗ', () => {
  it('áp từ thân trước bản vá và áp lại được', async () => {
    const client = await n.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(thanHamSong('app_private.work_other_v1', { truoc: tep }).sql);
      await client.query(migration);
      await client.query(migration);
    } finally { await client.query('ROLLBACK'); client.release(); }
  });
  it('đến hạn, hết hạn, hoàn thành, mở lại, gia hạn, ngày nghỉ, ký và nhả', async () => {
    await n.pool.query(ca);
    const sources = await n.pool.query("SELECT state FROM public.job_sources WHERE source_type='RESERVATION'");
    expect(sources.rows.map(r => r.state).sort()).toEqual(['DONE', ...Array(4).fill('SYSTEM_CLOSED')]);
  });
  it('chủ đóng việc đang giữ thì hôm nay không nhắc nữa, ngày làm việc sau nhắc một lần', async () => {
    const c=await n.pool.connect(), giu=id(51), nha=id(52), d=homNay();
    try {
      await c.query('BEGIN');
      await c.query("INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES($1,$2,$3,'Phòng giữ',10000,0)",[nha,CTY,TOA]);
      await c.query(`INSERT INTO public.room_reservations(id,organization_id,building_id,room_id,customer_hint,created_by,idempotency_key,payload_hash,hold_until)
        VALUES($1,$2,$3,$4,'Khách thử',$5,'giu-cho-chu-dong',md5('giu-cho-chu-dong'),$6::date-1)`,[giu,CTY,TOA,nha,CHU,d]);
      const chay=day=>c.query('SELECT app_private.work_other_v1($1,$2)',[CTY,day]);
      const nguon=async()=> (await c.query(`SELECT s.job_id,s.state,a.system_close_reason FROM public.job_sources s
        JOIN public.jobs a ON a.id=s.job_id WHERE s.source_ref_id=$1 ORDER BY s.source_key`,[giu])).rows;
      await chay(d);
      const [viec]=await nguon();
      await c.query("SELECT set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:CHU,role:'authenticated'})]);
      await c.query("SELECT public.owner_handle_held_job_v1($1,'CLOSE','Hôm nay đã kiểm tra')",[viec.job_id]);
      await chay(d); await chay(d);
      expect(await nguon()).toEqual([{job_id:viec.job_id,state:'SYSTEM_CLOSED',system_close_reason:'OWNER_CLOSED'}]);
      const {rows:[{sau}]}=await c.query('SELECT app_private.org_next_workday_v1($1,$2::date+1)::text sau',[CTY,d]);
      await chay(sau); await chay(sau);
      expect((await nguon()).map(x=>x.state)).toEqual(['SYSTEM_CLOSED','OPEN']);
    } finally { await c.query('ROLLBACK'); c.release(); }
  });
  it('tắt nhắc thì không tạo, bật lại giữ việc nếu phòng không có quản lý', async () => {
    const giu = id(48);
    await n.pool.query(`INSERT INTO public.room_reservations(id,organization_id,building_id,room_id,customer_hint,created_by,idempotency_key,payload_hash,hold_until)
      VALUES($1,$2,$3,$4,'Khách thử',$5,'kiem-tra-giu-cho',md5('giu'),'2027-03-01')`, [giu, CTY, TOA, phong, CHU]);
    const doi = async bat => {
      await n.pool.query("UPDATE public.org_work_settings SET settings=jsonb_set(settings,'{flags,reservation}',$2::jsonb) WHERE organization_id=$1", [CTY, JSON.stringify(bat)]);
      await n.pool.query("SELECT app_private.work_other_v1($1,'2027-03-01')", [CTY]);
      return n.mot('SELECT a.held_reason FROM public.job_sources s JOIN public.jobs a ON a.id=s.job_id WHERE s.source_ref_id=$1', [giu]);
    };
    expect(await doi(false)).toBeUndefined();
    expect(await doi(true)).toMatchObject({ held_reason: 'UNASSIGNED' });
  });
  it('quản lý nghỉ phép thì giữ việc, chưa giao ngay', async () => {
    const giu = id(49), nha = id(50);
    await n.pool.query('INSERT INTO public.building_duties(organization_id,building_id,manager_user_id,updated_by) VALUES($1,$2,$3,$3)', [CTY, TOA, CHU]);
    await n.pool.query("INSERT INTO public.salary_attendance_day(organization_id,user_id,work_date,status) VALUES($1,$2,'2027-03-01','leave_approved')", [CTY, CHU]);
    await n.pool.query("INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES($1,$2,$3,'Phòng nghỉ',10000,0)", [nha, CTY, TOA]);
    await n.pool.query(`INSERT INTO public.room_reservations(id,organization_id,building_id,room_id,customer_hint,created_by,idempotency_key,payload_hash,hold_until)
      VALUES($1,$2,$3,$4,'Khách thử',$5,'kiem-tra-nghi-phep',md5('nghi'),'2027-03-01')`, [giu, CTY, TOA, nha, CHU]);
    await n.pool.query("SELECT app_private.work_other_v1($1,'2027-03-01')", [CTY]);
    expect(await n.mot('SELECT a.held_reason FROM public.job_sources s JOIN public.jobs a ON a.id=s.job_id WHERE s.source_ref_id=$1', [giu])).toMatchObject({ held_reason: 'LEAVE' });
  });
});
