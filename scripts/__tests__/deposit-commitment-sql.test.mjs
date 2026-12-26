import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { moHoSo } from './mot-duong-thu-chi-ho-so.mjs';
import { CHU, CTY, GIU_AB, NGOAI, TOA, id } from './mot-duong-thu-chi-nen.mjs';

const file = readdirSync('supabase/migrations').find(f => f.endsWith('_sua_muc_coc_khi_tra_phong.sql'));
const migration = readFileSync('supabase/migrations/' + file, 'utf8');
const fingerprint = "md5((to_jsonb(c)-'{status,actual_end_date,updated_at,commission_change_reason}'::text[])::text)";
let db;
beforeAll(async () => {
  db = await moHoSo({ goc: ['public.adjust_contract_deposit_commitment_v1',
    'app_private.assert_exit_early_terms_settlement_v1','app_private.contract_exit_early_term_event_v1'] });
  await db.pool.query(migration);
  await db.pool.query(migration);
  await db.pool.query('GRANT SELECT, UPDATE ON public.contracts TO authenticated, anon');
}, 120_000);
afterAll(async () => { await db?.dong(); }, 30_000);

const read = hd => db.chay('SELECT updated_at::text stamp, total_deposit::int total,deposit_paid::int paid,' + fingerprint + ' fp FROM public.contracts c WHERE c.id=$1', [hd]);
const change = (actor, hd, stamp, total, key=crypto.randomUUID(), reason='Đối chiếu cam kết cọc') =>
  db.bam(actor, ['SELECT public.adjust_contract_deposit_commitment_v1($1,$2,$3,$4,$5) r', [hd,stamp,total,reason,key]]);

async function pending(backup = 'matching', { base=0, paid=2700000, kind='FORFEIT' } = {}) {
  const { hd, phong } = await db.hopDong({ coc: base });
  const ex = crypto.randomUUID();
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL session_replication_role=replica');
    await c.query("UPDATE public.contracts SET status='TERMINATED',actual_end_date=current_date,deposit_paid=$2 WHERE id=$1", [hd,paid]);
    await c.query(`INSERT INTO public.contract_exit_cases(id,organization_id,building_id,contract_id,room_at_handover_id,actual_move_out_on,
      initial_kind,current_kind,settlement_mode,party_snapshot,physical_actor,physical_idempotency_key,physical_payload_hash,return_note)
      VALUES($1,$2,$3,$4,$5,current_date,$8,$8,'DEFERRED','{}',$6,$7,'qa','Khách trả phòng thử')`, [ex,CTY,TOA,hd,phong,CHU,ex,kind]);
    if (backup !== 'absent') await c.query(`INSERT INTO app_private.contract_exit_pre_states(case_id,contract_id,room_id,contract_state,
      contract_fp,room_state,room_fp,holding,listings) SELECT $1,id,room_id,'ACTIVE',CASE WHEN $3 THEN 'stale' ELSE ${fingerprint} END,
      'AVAILABLE','x',false,'{}' FROM public.contracts c WHERE id=$2`, [ex,hd,backup==='stale']);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  return {hd,ex,stamp:(await read(hd)).stamp};
}

it('đang ở: quyền sửa, lý do, tiền nguyên, phiên bản, phát lại và nhật ký', async () => {
  const {hd} = await db.hopDong();
  const {stamp,paid} = await read(hd);
  const key = id(200);
  expect(await change(NGOAI,hd,stamp,150)).toMatchObject({ma:'42501'});
  for (const bad of [-1,0.25,null,'NaN']) expect(await change(CHU,hd,stamp,bad)).toMatchObject({ma:'22023'});
  expect(await change(CHU,hd,stamp,150,key,'  ngắn  ')).toMatchObject({ma:'22023'});
  const saved = await change(GIU_AB,hd,stamp,150,key);
  expect(saved).toMatchObject({ok:{id:hd,total_deposit:150}});
  expect(await change(GIU_AB,hd,stamp,150,key)).toEqual(saved);
  expect(await change(GIU_AB,hd,stamp,155,key)).toMatchObject({ma:'23505'});
  expect(await change(CHU,hd,stamp,155)).toMatchObject({ma:'PT409'});
  expect(await read(hd)).toMatchObject({total:150,paid});
  expect(await db.chay('SELECT count(*)::int n FROM app_private.contract_deposit_adjustments WHERE contract_id=$1',[hd])).toEqual({n:1});
});

it('đã trả: chỉ chủ được sửa khi còn chờ và không được đổi thẳng trên bảng', async () => {
  const {hd,stamp} = await pending();
  expect(await change(GIU_AB,hd,stamp,2700000)).toMatchObject({ma:'42501',loi:'Chỉ chủ sửa được khi khách đã trả phòng.'});
  expect(await db.bam(GIU_AB,['UPDATE public.contracts SET total_deposit=10 WHERE id=$1 RETURNING id r',[hd]])).toMatchObject({ma:'42501',loi:expect.stringContaining('Mở hồ sơ trả phòng')});
  expect((await read(hd)).total).toBe(0);
});

it.each(['matching','absent','stale'])('chỉ cập nhật dấu khớp, không đổi phiên bản hoặc phiếu (%s)', async backup => {
  const {hd,ex,stamp} = await pending(backup);
  expect(await change(CHU,hd,stamp,2700000)).toMatchObject({ok:{id:hd,total_deposit:2700000,deposit_paid:2700000}});
  const after = await read(hd);
  const state = await db.chay('SELECT e.version::int, p.contract_fp FROM public.contract_exit_cases e LEFT JOIN app_private.contract_exit_pre_states p ON p.case_id=e.id WHERE e.id=$1',[ex]);
  expect(state).toEqual({version:1,contract_fp:backup==='absent'?null:backup==='stale'?'stale':after.fp});
  expect(await db.chay('SELECT count(*)::int n FROM public.income_expenses WHERE contract_id=$1',[hd])).toEqual({n:0});
});

async function earlyCase({base, fee, paid=4_000_000, support=0, reason='SALE_ASSISTED', applied=false}) {
  const pendingCase = await pending('matching', {base,paid,kind:'EARLY_RETURN'});
  const next = await db.hopDong();
  await db.pool.query(`INSERT INTO public.contract_exit_early_terms(exit_case_id,contract_id,organization_id,building_id,room_id,
      early_reason,sale_name,deposit_base,broker_fee,support_amount,hold_until,new_contract_id,linked_at,created_by,fee_applied_at)
    SELECT id,contract_id,organization_id,building_id,room_at_handover_id,$2,
      CASE WHEN $2='SALE_ASSISTED' THEN 'Sale thử' END,$3,$4,$5,now(),$6,now(),$7,CASE WHEN $8 THEN now() END
    FROM public.contract_exit_cases WHERE id=$1`, [pendingCase.ex,reason,base,fee,support,next.hd,CHU,applied]);
  return pendingCase;
}

it.each([
  {base:2_000_000,fee:1_000_000,expected:2_000_000},
  {base:0,fee:0,expected:2_000_000},
  {base:2_000_000,fee:700_000,expected:700_000},
  {base:2_000_000,fee:0,expected:0},
  {base:4_000_000,fee:2_000_000,support:500_000,paid:1_500_000,total:4_500_000,expected:1_500_000},
  {base:4_000_000,fee:1_500_000,support:500_000,paid:1_500_000,total:2_000_000,expected:1_000_000},
])('Nhờ sale, mức $base và phí $fee, khi đổi cọc và chốt còn $expected', async data => {
  const {hd,ex,stamp} = await earlyCase(data);
  const {base,fee,expected,total=4_000_000} = data;
  const key = crypto.randomUUID();
  const saved = await change(CHU,hd,stamp,total,key);
  expect(saved).toMatchObject({ok:{id:hd,total_deposit:total}});
  expect(await change(CHU,hd,stamp,total,key)).toEqual(saved);
  expect(await db.chay(`SELECT deposit_base::int base,broker_fee::int fee,version::int FROM public.contract_exit_early_terms
    WHERE exit_case_id=$1`,[ex])).toEqual({base:total,fee:expected,version:2});
  expect((await db.pool.query(`SELECT actor_id,reason,event,version::int,payload,request_id
    FROM app_private.contract_exit_early_term_events WHERE exit_case_id=$1`,[ex])).rows).toEqual([{
    actor_id:CHU,reason:'Đối chiếu cam kết cọc',event:'FEE_CHANGED',version:2,request_id:key,
    payload:{before:fee,after:expected,deposit_base_before:base,deposit_base_after:total},
  }]);
  const settle = amount => db.pool.query(`SELECT app_private.assert_exit_early_terms_settlement_v1($1,'EARLY_RETURN',$2)`,
    [ex,JSON.stringify({extra_charges:amount ? [{kind:'BROKER_FEE',amount}] : []})]);
  await expect(settle(fee===expected ? fee+1 : fee)).rejects.toMatchObject({code:'22023'});
  await settle(expected);
  expect(await db.chay(`SELECT fee_applied_at IS NOT NULL applied,version::int FROM public.contract_exit_early_terms
    WHERE exit_case_id=$1`,[ex])).toEqual({applied:true,version:3});
});

it.each([{reason:'SELF_FOUND',fee:0},{reason:'SALE_ASSISTED',fee:1_000_000,applied:true}])(
  'không đổi điều khoản $reason khi không có phí cần tính lại',async data=>{
    const {hd,ex,stamp}=await earlyCase({base:2_000_000,...data});
    expect(await change(CHU,hd,stamp,4_000_000)).toMatchObject({ok:{id:hd}});
    expect(await db.chay(`SELECT deposit_base::int base,broker_fee::int fee,version::int FROM public.contract_exit_early_terms
      WHERE exit_case_id=$1`,[ex])).toEqual({base:2_000_000,fee:data.fee,version:1});
    expect(await db.chay('SELECT count(*)::int n FROM app_private.contract_exit_early_term_events WHERE exit_case_id=$1',[ex])).toEqual({n:0});
  });
