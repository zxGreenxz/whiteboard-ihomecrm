import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { thanHamSong } from '../lib/than-ham-song.mjs';
import { CHU, CTY, CTY_KHAC, GIU_AB, TOA, homNay, id, moNen } from './mot-duong-thu-chi-nen.mjs';

const tep = '20261226134133_gop_tin_sang.sql';
const patch = readFileSync('supabase/migrations/' + tep, 'utf8');
const ham = ['app_private.org_work_settings_defaults_v1','app_private.notify_push_family_v1','app_private.job_morning_digest_v1','public.lifecycle_reminder_sweep_v1'];
const flags = { autogen: true, morning_digest: true, morning_merge: true, morning_merge_push: true };
const phong = id(61), hd = id(62), toaKhac = id(63);
let n, cauLayLuot;

// Hai migration này vá bằng VALUES. Dựng chính xác cả trigger và lượt đẩy sau hai lần vá.
function sauHaiLanVa(name) {
  let body = thanHamSong('app_private.' + name).sql;
  for (const file of ['20261219105635_thong_bao_hang_loat_va_khung_gio','20261220021839_thong_bao_thiet_bi_va_bien_nhan']) {
    const sql = readFileSync('supabase/migrations/' + file + '.sql','utf8').replaceAll('\r','');
    const row = sql.slice(sql.indexOf("('app_private." + name + "("));
    const [,cu,moi] = row.match(/\$(?:x|old)\$([\s\S]*?)\$(?:x|old)\$,\s*\$(?:x|new)\$([\s\S]*?)\$(?:x|new)\$/);
    expect(body).toContain(cu);
    body = body.replace(cu, moi);
  }
  return body;
}

beforeAll(async () => {
  n = await moNen({ goc: [...ham,'app_private.notify_claim_push_batch_v2',
    'app_private.notification_members_v1','app_private.notification_window_open_v1'],
    trigger: ['trigger_generate_job_code','zz_notification_delivery_filter'] });
  // Nền thu chi không đọc mẩu thay bằng VALUES trong migration thông báo.
  const memberPatch = readFileSync('supabase/migrations/20261219082946_thong_bao_theo_thanh_vien.sql','utf8');
  const [,original,replacement] = memberPatch.match(/'(g_in_app := v_in; g_push := v_push;)',\s*\$x\$([^$]+)\$x\$/);
  await n.pool.query(thanHamSong('app_private.notify_gate_v1').sql.replace(original,replacement));
  await n.pool.query(sauHaiLanVa('notification_delivery_filter_v1'));
  cauLayLuot = sauHaiLanVa('notify_claim_push_batch_v2');
  await n.pool.query(cauLayLuot);
},90_000);
afterAll(async () => { await n?.dong(); },60_000);

async function thu(kiem) {
  const c = await n.pool.connect();
  try {
    await c.query('BEGIN');
    const q = async (sql, p) => (await c.query(sql, p)).rows;
    const bat = async (them = {}) => q(`INSERT INTO public.org_work_settings(organization_id,settings) VALUES($1,$2::jsonb)
      ON CONFLICT(organization_id) DO UPDATE SET settings=excluded.settings`, [CTY, JSON.stringify({ flags: { ...flags, ...them } })]);
    const gui = async (d = '2027-03-01', t = '07:00') =>
      q("SELECT app_private.job_morning_digest_v1($1,$2::timestamptz)", [CTY, d+' '+t+'+07']);
    const tin = async (u = CHU) => q(`SELECT subject,content,metadata,status,push_state FROM public.notifications
      WHERE organization_id=$1 AND user_id=$2 AND metadata->>'event'='MORNING_JOBS' ORDER BY metadata->>'date'`, [CTY, u]);
    const chon = (k, inApp, push, u=CHU) => q(`INSERT INTO public.notification_preferences(organization_id,user_id,event_key,in_app,push)
      VALUES($1,$2,$3,$4,$5)`, [CTY,u,k,inApp,push]);
    const layLuot = async (gio='09:00') => {
      await q(cauLayLuot.replace('v_now   timestamptz := clock_timestamp()', "v_now   timestamptz := '2027-03-01 "+gio+"+07'"));
      return q('SELECT * FROM app_private.notify_claim_push_batch_v2(50) WHERE user_id=$1',[CHU]);
    };
    const thietBi = () => q("INSERT INTO public.push_subscriptions(user_id,endpoint,p256dh,auth) VALUES($1,'https://vi-du.test/may','gia','gia')",[CHU]);
    await kiem({ q, bat, gui, tin, chon, thietBi, layLuot });
  } finally {
    await c.query('ROLLBACK'); c.release();
  }
}

// Giữ nguyên hàm phân quyền, cổng từng họ, truy vấn nguồn và phép tính nợ của máy chủ.
async function gieo(q) {
  await q(`INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
    SELECT k,split_part(k,'.',1),'view','MANAGE','TENANT',true,'{ORGANIZATION,AREA,BUILDING}','{}' FROM unnest(ARRAY['rooms.view','contracts.view','invoices.view']) k`);
  await q(`INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
    SELECT $1,r.id,k,'ALLOW' FROM public.organization_roles r CROSS JOIN unnest(ARRAY['rooms.view','contracts.view','invoices.view']) k
    WHERE r.organization_id=$1 AND r.id=ANY($2::uuid[])`, [CTY,[id(1001),id(1011)]]);
  await q("INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES($1,$2,$3,'P.01',10000,0)", [phong,CTY,TOA]);
  await q(`INSERT INTO public.contracts(id,organization_id,user_id,room_id,public_code,signed_date,start_date,end_date,rent_price,status)
    VALUES($1,$2,$3,$4,'HD-THU',$5,$5,$6,10000,'ACTIVE')`, [hd,CTY,CHU,phong,homNay(-100),homNay(100)]);
}

const viec = (q, count, u=CHU) => q(`INSERT INTO public.jobs(user_id,organization_id,title,assignee_id,deadline,status,building_id,room_id)
  SELECT $1,$2,'Khách thử 0900000000',$3,'2027-02-28 12:00+07','IN_PROGRESS',$4,$5 FROM generate_series(1,$6::int)`, [CHU,CTY,u,TOA,phong,count]);

async function hoaDon(q, count, building=TOA) {
  for (let i=0; i<count; i++) {
    await q(`INSERT INTO public.invoices(id,organization_id,user_id,building_id,contract_id,room_id,billing_month,issue_date,due_date,status,subtotal,total_amount)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::date-1,$8,'APPROVED',120000,120000)`,
      [id((building===TOA?70:90)+i),CTY,CHU,building,building===TOA?hd:id(66),building===TOA?phong:id(65),'2026-'+String(i+1).padStart(2,'0'),homNay(-i-1)]);
  }
}

describe('Mỗi thành viên nhận tối đa một tin sáng', () => {
  it('so từng họ cũ với mọi event và v5, chỉ chấp nhận cờ gộp boolean và họ hợp lệ', () => thu(async ({q}) => {
    const old = thanHamSong('app_private.notify_push_family_v1',{truoc:tep}).sql;
    await q(old.replace('app_private.notify_push_family_v1(', 'pg_temp.ho_cu('));
    const events = ['E1','E2','E2b','E2c','E3','E4','E5','E6a','E6b','E6c','JOB_BLOCKED','THU_CHI_CANH_BAO',
      'HERMES_TASK','MORNING_JOBS','WORK_DAY','EXIT_HOLD_EXPIRED','ADMIN_TEST','khac',null];
    const v5 = ['pending_check','digest','device_issue','device_issue_result','leave_request','leave_result',
      'appeal','flagged','verdict','camera_alert','hermes_schedule','zalo_canh_gac','khac',null];
    const families = ['E4','LIFECYCLE','BILLING','CONTRACT_EXPIRY','DEPOSIT'];
    const legacy = events.flatMap(event=>v5.flatMap(key=>[{event,v5:key},{event,v5:key,bonus_kind:'a',push_family:'BILLING'}]));
    legacy.push({}, ...events.filter(event=>event!=='MORNING_JOBS').map(event=>({event,merged:true,push_family:'BILLING'})));
    expect(await q('SELECT m FROM jsonb_array_elements($1) m WHERE pg_temp.ho_cu(m) IS DISTINCT FROM app_private.notify_push_family_v1(m)',
      [JSON.stringify(legacy)])).toHaveLength(0);
    const cases = [...families.map(push_family=>({merged:true,push_family})),{merged:true},{merged:true,push_family:'billing'},
      {merged:'true',push_family:'BILLING'},{merged:false,push_family:'BILLING'},{merged:true,push_family:'ADMIN_TEST'}];
    const got = await q("SELECT app_private.notify_push_family_v1(m) f FROM jsonb_array_elements($1) m",
      [JSON.stringify(cases.map(x=>({event:'MORNING_JOBS',...x})))]);
    expect(got.map(x=>x.f)).toEqual([...families,'E4','E4','E4','E4','E4']);
  }));
  it.each([[true,false],[false,true]])('hoá đơn chuông %s và đẩy %s, việc vẫn đẩy một lần bằng E4', (chuong,day) =>
    thu(async ({q,bat,gui,tin,chon,thietBi,layLuot}) => {
      await gieo(q); await bat(); await viec(q,1); await hoaDon(q,1); await thietBi();
      await chon('BILLING',chuong,day); await gui();
      const messages = await tin();
      expect(messages).toHaveLength(1);
      expect(messages[0].metadata.sections).toEqual(chuong?{JOBS:1,INVOICE_OVERDUE:1}:{JOBS:1});
      expect(messages[0].metadata.push_family).toBe('E4');
      expect(await layLuot()).toHaveLength(1);
      expect(await layLuot()).toHaveLength(0);
    }));
  it('chỉ bật đẩy cho hoá đơn đã tắt chuông thì việc vẫn hiện, không bị trigger bỏ', () =>
    thu(async ({q,bat,gui,tin,chon,thietBi,layLuot}) => {
      await gieo(q); await bat(); await viec(q,1); await hoaDon(q,1); await thietBi();
      await chon('E4',true,false); await chon('BILLING',false,true); await gui();
      const [m] = await tin();
      expect(m.metadata.sections).toEqual({JOBS:1});
      expect(m.metadata).not.toHaveProperty('push_family');
      expect(m.push_state).toBeNull();
      expect(await layLuot()).toHaveLength(0);
    }));
  it('chỉ bật chuông ở mọi họ giữ nguyên tin, không có khoá họ đẩy', () => thu(async ({q,bat,gui,tin,chon,thietBi,layLuot}) => {
    await gieo(q); await bat(); await viec(q,1); await hoaDon(q,1); await thietBi();
    for (const k of ['E4','LIFECYCLE','BILLING','CONTRACT_EXPIRY','DEPOSIT']) await chon(k,true,false);
    await gui();
    expect(await layLuot()).toHaveLength(0);
    const [m] = await tin();
    expect(m).toMatchObject({status:'PENDING',push_state:null,metadata:{sections:{JOBS:1,INVOICE_OVERDUE:1}}});
    expect(m.metadata).not.toHaveProperty('push_family');
  }));
  it('tắt đẩy sau khi đã soạn thì bỏ lượt nhưng giữ chuông', () => thu(async ({q,bat,gui,tin,chon,thietBi,layLuot}) => {
    await gieo(q); await bat(); await hoaDon(q,1); await thietBi(); await gui();
    expect((await tin())[0]).toMatchObject({push_state:'QUEUED',metadata:{push_family:'BILLING'}});
    await chon('BILLING',true,false);
    expect(await layLuot()).toHaveLength(0);
    expect((await tin())[0]).toMatchObject({push_state:'SKIPPED',status:'PENDING'});
  }));
  it('giờ yên và ngoài khung nhóm chỉ hoãn tới lượt hợp lệ', () => thu(async ({q,bat,gui,tin,thietBi,layLuot}) => {
    await gieo(q); await bat(); await hoaDon(q,1); await thietBi(); await gui();
    expect(await layLuot('23:00')).toHaveLength(0);
    await q("INSERT INTO app_private.notification_group_windows(organization_id,user_id,group_key,start_min,end_min) VALUES($1,$2,'rooms',600,720)",[CTY,CHU]);
    expect(await layLuot('09:00')).toHaveLength(0);
    expect((await tin())[0]).toMatchObject({push_state:'QUEUED',status:'PENDING'});
    expect(await layLuot('10:00')).toHaveLength(1);
  }));
  it('tắt gộp khớp từng dòng của hàm trước sửa từ chuông tới lượt đẩy', () => thu(async ({q,bat,gui,tin,thietBi,layLuot}) => {
    await gieo(q); await bat({morning_merge:false}); await viec(q,2); await hoaDon(q,1); await thietBi();
    const doc = async () => {
      await gui();
      const messages = await tin();
      const batch = await layLuot();
      expect(messages).toHaveLength(1);
      expect(batch).toHaveLength(1);
      return { messages, urls:batch.map(x=>x.url) };
    };
    await q('SAVEPOINT truoc');
    for(const f of ham) await q(thanHamSong(f,{truoc:tep}).sql);
    const cu = await doc();
    await q('ROLLBACK TO SAVEPOINT truoc');
    expect(await doc()).toEqual(cu);
  }));
  it('áp trên thân cũ, chạy lại được và mặc định tắt cả hai cờ', () => thu(async ({q}) => {
    for(const f of ham) await q(thanHamSong(f,{truoc:tep}).sql);
    await q(patch);
    await q(patch);
    const [row] = await q("SELECT app_private.org_work_settings_defaults_v1()->'flags' f");
    expect(row.f).toMatchObject({morning_merge:false,morning_merge_push:false});
  }));
  it('bốn việc, ba hoá đơn và các phần sau đều có trong lượt đẩy, bỏ việc đang giữ', () => thu(async ({q,bat,gui,tin,thietBi,layLuot}) => {
    await gieo(q); await bat();
    await viec(q,5); await hoaDon(q,3);
    await q("UPDATE public.jobs SET held_reason='LEAVE',held_at=now() WHERE id=(SELECT id FROM public.jobs WHERE assignee_id=$1 LIMIT 1)",[CHU]);
    await thietBi();
    await q("UPDATE public.contracts SET end_date=$2 WHERE id=$1", [hd,homNay(5)]);
    await q("INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES($1,$2,$3,'P.03',10000,0)",[id(67),CTY,TOA]);
    await q(`INSERT INTO public.contracts(id,organization_id,user_id,room_id,public_code,signed_date,start_date,end_date,rent_price,status)
      VALUES($1,$2,$3,$4,'HD-02',$5,$5,$6,10000,'ACTIVE')`,[id(68),CTY,CHU,id(67),homNay(-30),homNay(10)]);
    await q("UPDATE public.contracts SET total_deposit=105000 WHERE id=$1",[id(68)]);
    await gui('2027-03-01','06:59');
    await gui('2027-03-01','11:00');
    expect(await tin()).toHaveLength(0);
    for (const t of ['07:00','07:15','07:30','08:00']) await gui('2027-03-01',t);
    const messages = await tin();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({status:'PENDING',push_state:'QUEUED',metadata:{
      url:'/my-day',sections:{JOBS:4,INVOICE_OVERDUE:3,CONTRACT_EXPIRING:2,DEPOSIT_SHORTFALL:1}}});
    expect(messages[0].content).toContain('và 1 mục khác');
    expect(messages[0].content).not.toMatch(/Khách thử|0900000000/);
    const batch=await layLuot();
    expect(batch).toHaveLength(1);
    expect(batch[0].body.split('\n')[0]).toBe('4 việc · 3 hoá đơn quá hạn 360.000 đ · 2 hợp đồng sắp hết · 1 thiếu cọc');
    expect(await layLuot()).toHaveLength(0);
    await gui('2027-03-02');
    expect((await tin()).map(m=>m.status)).toEqual(['CANCELLED','PENDING']);
  }));
  it('không việc vẫn có cọc thiếu, tắt đẩy của công ty vẫn hiện trên web', () => thu(async ({q,bat,gui,tin}) => {
    await gieo(q); await bat({morning_merge_push:false});
    await q("UPDATE public.contracts SET total_deposit=105000 WHERE id=$1",[hd]);
    await gui();
    const [m] = await tin();
    expect(m).toMatchObject({push_state:null,metadata:{url:'/contracts',sections:{DEPOSIT_SHORTFALL:1}}});
    expect(m.content).toContain('105.000 đ');
  }));
  it('rỗng không gửi, tắt đẩy cá nhân không xếp lượt, không huỷ tin đã đọc hay báo việc tức thì', () => thu(async ({q,bat,gui,tin,chon}) => {
    await gieo(q); await bat(); await gui();
    expect(await tin()).toHaveLength(0);
    await hoaDon(q,1); await chon('BILLING',true,false); await gui();
    expect((await tin())[0].push_state).toBeNull();
    await q("UPDATE public.notifications SET status='READ' WHERE user_id=$1 AND organization_id=$2", [CHU,CTY]);
    await q(`INSERT INTO public.notifications(organization_id,user_id,type,channel,status,subject,content,metadata)
      SELECT $1,$2,'ACTION_REQUIRED','IN_APP','PENDING','Riêng','Riêng',jsonb_build_object('event',k)
      FROM unnest(ARRAY['E4','E5','E6a','JOB_BLOCKED']) k`,[CTY,CHU]);
    await gui('2027-03-02');
    expect((await tin()).map(m=>m.status)).toEqual(['READ','PENDING']);
    expect(await q("SELECT id FROM public.notifications WHERE subject='Riêng' AND status='PENDING'")).toHaveLength(4);
  }));
  it('tắt E4, tám hoá đơn còn ba dòng và tổng tiền của tám tờ', () => thu(async ({q,bat,gui,tin,chon,thietBi,layLuot}) => {
    await gieo(q); await bat(); await viec(q,2); await hoaDon(q,8); await chon('E4',false,true);
    await gui();
    const [m] = await tin();
    expect(m.metadata.sections).toEqual({INVOICE_OVERDUE:8});
    expect(m.metadata.url).toBe('/invoices');
    expect(m.content.match(/P\.01/g)).toHaveLength(3);
    expect(m.content).toContain('và 5 mục khác');
    expect(m.content).toContain('960.000 đ');
    const [gate] = await q("SELECT g_push FROM app_private.notify_gate_v1($1,$2,'E4',null)", [CHU,CTY]);
    expect(gate.g_push).toBe(false);
    await thietBi();
    expect((await tin()).map(x=>x.metadata.push_family)).toEqual(['BILLING']);
    const batch = await layLuot();
    expect(batch).toHaveLength(1);
    expect(batch[0].url).toBe('/invoices');
    expect(await q('SELECT * FROM app_private.notify_claim_push_batch_v2(50) WHERE user_id=$1',[CHU])).toHaveLength(0);
  }));
  it('chủ nhật và nghỉ phép chỉ bỏ phần việc, tắt hoá đơn thì không còn tin', () => thu(async ({q,bat,gui,tin,chon}) => {
    await gieo(q); await bat(); await viec(q,2); await hoaDon(q,1);
    await q("INSERT INTO public.salary_attendance_day(organization_id,user_id,work_date,status) VALUES($1,$2,'2027-03-01','leave_approved')",[CTY,CHU]);
    await gui('2027-02-28'); await gui('2027-03-01');
    expect((await tin()).map(m=>m.metadata.sections)).toEqual([{INVOICE_OVERDUE:1},{INVOICE_OVERDUE:1}]);
    await chon('BILLING',false,true);
    await gui('2027-03-07');
    expect(await tin()).toHaveLength(2);
  }));
  it('quét không tạo lượt lẻ, chỉ huỷ tin lẻ chưa đọc, tắt gộp thì đường cũ chạy lại', () => thu(async ({q,bat,gui,tin}) => {
    await gieo(q); await bat(); await hoaDon(q,1);
    await q(thanHamSong('public.lifecycle_reminder_sweep_v1').sql.replace(
      'local_now:=clock_timestamp() AT TIME ZONE app_private.org_timezone_v1(v_org.id)', "local_now:=timestamp '2027-03-01 08:00'"));
    await q(`INSERT INTO public.notifications(organization_id,user_id,type,channel,status,subject,content,metadata)
      SELECT $1,$2,'ACTION_REQUIRED','IN_APP',s::public.notification_status,'Cũ','Cũ',
        jsonb_build_object('delivery_id',gen_random_uuid(),'source_family','INVOICE_OVERDUE','day','2024-01-01')
      FROM unnest(ARRAY['READ','PENDING']) s`,[CTY,CHU]);
    const quet = () => q('SELECT public.lifecycle_reminder_sweep_v1($1)',[CTY]);
    const le = async () => (await q('SELECT count(*)::int n FROM app_private.lifecycle_reminder_deliveries WHERE organization_id=$1 AND user_id=$2',[CTY,CHU]))[0].n;
    await gui(); await quet();
    expect(await le()).toBe(0);
    expect(await q('SELECT inserted,status FROM app_private.lifecycle_reminder_runs WHERE organization_id=$1',[CTY]))
      .toEqual([{inserted:0,status:'OK'}]);
    expect(await q("SELECT status,metadata->>'cancelled_reason' reason FROM public.notifications WHERE subject='Cũ' ORDER BY status::text"))
      .toEqual([{status:'CANCELLED',reason:'SUPERSEDED'},{status:'READ',reason:null}]);
    await bat({morning_digest:false}); await quet();
    expect(await le()).toBe(1);
    await bat({morning_merge:false}); await quet(); await gui();
    expect(await tin()).toHaveLength(1);
    expect(await le()).toBe(1);
  }));
  it('báo trả, dọn và trả phòng đủ ba phần, không đưa tên khách vào nội dung', () => thu(async ({q,bat,gui,tin}) => {
    await gieo(q); await bat();
    await q("UPDATE public.contracts SET expected_move_out_date=$1 WHERE id=$2",[homNay(-1),hd]);
    await q(`INSERT INTO public.room_turnovers(organization_id,room_id,status,reason,created_by,updated_by)
      VALUES($1,$2,'PENDING','Dọn lại',$3,$3)`,[CTY,phong,CHU]);
    await q(`INSERT INTO public.contract_exit_cases(organization_id,building_id,contract_id,room_at_handover_id,actual_move_out_on,initial_kind,current_kind,
      settlement_mode,party_snapshot,physical_actor,physical_idempotency_key,physical_payload_hash,customer_name)
      VALUES($1,$2,$3,$4,$5,'EARLY_RETURN','EARLY_RETURN','DEFERRED','{}',$6,'tra-thu-phong',md5('tra-thu'),'Khách thử')`, [CTY,TOA,hd,phong,homNay(-1),CHU]);
    await gui();
    const [m] = await tin();
    expect(m.metadata.sections).toEqual({NOTICE:1,TURNOVER:1,EXIT:1});
    expect(m.content).not.toContain('Khách thử');
  }));
  it('nợ chuyển sang tờ sau chỉ tính một lần, có việc thu đang mở thì bỏ nhắc hoá đơn', () => thu(async ({q,bat,gui,tin}) => {
    await gieo(q); await bat(); await hoaDon(q,2);
    await q(`UPDATE public.invoices SET previous_debt_sources=$1::jsonb,created_at=now()+interval '1 second'
      WHERE id=$2`,[JSON.stringify([{type:'invoice',id:id(70),amount:100000}]),id(71)]);
    await gui();
    const [m] = await tin();
    expect(m.content).toContain('140.000 đ');
    await viec(q,1);
    await q(`INSERT INTO public.job_sources(organization_id,source_type,source_key,source_ref_id,job_id,state)
      SELECT $1,'COLLECT','collect:thu',$2,id,'OPEN' FROM public.jobs WHERE organization_id=$1`, [CTY,TOA]);
    await gui('2027-03-02');
    expect((await tin())[1].metadata.sections).toEqual({JOBS:1});
  }));
  it.each([['10:59',false,0],['11:00',false,1],['11:00',true,0]])('quét %s, có tin sáng %s thì có %i lượt lẻ', (time, sent, count) =>
    thu(async ({q,bat,gui}) => {
      await gieo(q); await bat(); await hoaDon(q,1);
      const today = homNay();
      if (sent) await gui(today);
      await q(thanHamSong('public.lifecycle_reminder_sweep_v1').sql.replace(
        'local_now:=clock_timestamp() AT TIME ZONE app_private.org_timezone_v1(v_org.id)', "local_now:=timestamp '"+today+" "+time+"'"));
      await q('SELECT public.lifecycle_reminder_sweep_v1($1)',[CTY]);
      expect(await q("SELECT id FROM app_private.lifecycle_reminder_deliveries WHERE organization_id=$1 AND user_id=$2",[CTY,CHU])).toHaveLength(count);
      expect(await q("SELECT id FROM public.notifications WHERE organization_id=$1 AND user_id=$2 AND metadata ? 'delivery_id'",[CTY,CHU])).toHaveLength(count);
    }));
  it('việc giao trực tiếp vẫn đếm đủ khi không có quyền xem toà', () => thu(async ({q,bat,gui,tin}) => {
    await gieo(q); await bat(); await viec(q,2,GIU_AB); await hoaDon(q,1);
    await q("DELETE FROM public.role_permissions WHERE role_id=$1 AND permission_key='buildings.view'",[id(1011)]);
    await gui();
    expect((await tin(GIU_AB))[0].metadata.sections).toEqual({JOBS:2});
  }));
  it('được xem cả công ty nhưng có phân công thì chỉ nhắc toà phụ trách, chủ vẫn thấy hết', () => thu(async ({q,bat,gui,tin}) => {
    await gieo(q); await bat(); await hoaDon(q,2);
    await q("INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward) VALUES($1,$2,$3,'Toà khác','-','-','-')",[toaKhac,CTY,CHU]);
    await q("INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES($1,$2,$3,'P.02',10000,0)",[id(65),CTY,toaKhac]);
    await q(`INSERT INTO public.contracts(id,organization_id,user_id,room_id,public_code,signed_date,start_date,end_date,rent_price,status)
      VALUES($1,$2,$3,$4,'HD-KHAC',$5,$5,$6,10000,'ACTIVE')`,[id(66),CTY,CHU,id(65),homNay(-30),homNay(90)]);
    await hoaDon(q,5,toaKhac);
    await gui();
    expect((await tin(GIU_AB))[0].metadata.sections).toEqual({INVOICE_OVERDUE:7});
    await q(`INSERT INTO public.building_duties(organization_id,building_id,manager_user_id,updated_by)
      VALUES($1,$2,$3,$4),($1,$5,$4,$4)`,[CTY,TOA,GIU_AB,CHU,toaKhac]);
    await gui('2027-03-02');
    expect((await tin(CHU))[1].metadata.sections).toEqual({INVOICE_OVERDUE:7});
    const manager=(await tin(GIU_AB))[1];
    expect(manager.metadata.sections).toEqual({INVOICE_OVERDUE:2});
    expect(manager.content).toContain('240.000 đ');
    expect(manager.content).not.toMatch(/Toà khác|P\.02/);
    await q("UPDATE public.invoices SET status='DRAFT' WHERE building_id=$1",[TOA]);
    await gui('2027-03-03');
    expect(await tin(GIU_AB)).toHaveLength(2);
    expect((await tin(CHU))[2].metadata.sections).toEqual({INVOICE_OVERDUE:5});
  }));
  it('tách quyền theo toà, chủ thấy đủ, không đưa công ty khác vào', () => thu(async ({q,bat,gui,tin}) => {
    await gieo(q); await bat(); await hoaDon(q,1);
    await q("INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward) VALUES($1,$2,$3,'Toà ngoài phạm vi','-','-','-')",[toaKhac,CTY,CHU]);
    await q("INSERT INTO public.authorization_scopes(id,organization_id,scope_type,building_id) VALUES($1,$2,'BUILDING',$3)", [id(111),CTY,TOA]);
    await q("UPDATE public.role_binding_scopes SET scope_id=$1 WHERE role_binding_id=$2",[id(111),id(1012)]);
    await q("INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES($1,$2,$3,'P.02',10000,0)",[id(65),CTY,toaKhac]);
    await q(`INSERT INTO public.contracts(id,organization_id,user_id,room_id,public_code,signed_date,start_date,end_date,rent_price,status,total_deposit)
      VALUES($1,$2,$3,$4,'HD-KHAC',$5,$5,$6,10000,'ACTIVE',102000)`,[id(66),CTY,CHU,id(65),homNay(-30),homNay(90)]);
    await gui();
    expect((await tin())[0].metadata.sections).toEqual({INVOICE_OVERDUE:1,DEPOSIT_SHORTFALL:1});
    const [limited]=await tin(GIU_AB);
    expect(limited.metadata.sections).toEqual({INVOICE_OVERDUE:1});
    expect(limited.content).not.toContain('Toà ngoài phạm vi');
    expect(await q("SELECT id FROM public.notifications WHERE organization_id=$1",[CTY_KHAC])).toHaveLength(0);
  }));
});
