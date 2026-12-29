import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildTransaction } from '../apply-reviewed-migration.mjs';
import { CHU, CTY, CTY_KHAC, SO_A, SO_B, homNay } from './mot-duong-thu-chi-nen.mjs';
import { setup } from './bank-reconcile-fixture.mjs';
import { sql2 } from './bank-reconcile-receive-fixture.mjs';
import { SQL_STABLE_FN_LOCKS } from '../lib/stable-fn-locks-sql.mjs';

const migration = readFileSync('supabase/migrations/20261229101856_tu_ghep_theo_gio_bill.sql','utf8');
const sql3 = readFileSync('supabase/migrations/20261226132502_doi_soat_chuyen_khoan_ai.sql','utf8');
const hash = s => createHash('sha256').update(s).digest('hex');
const day = homNay();
const at = minute => day+'T'+minute+':00+07:00';
const project=readFileSync('supabase/config.toml','utf8').match(/project_id = "([^"]+)"/)[1];
let n;
vi.setConfig({ testTimeout: 90000 });
const settings = async args => n.call('settings',{rev:(await n.call('settings',null)).rev,...args},randomUUID());
const apply = async s => n.sql(s).catch(e=>{
  throw new Error(e.message+' at line '+s.slice(0,Number(e.position)).split('\n').length+' '+e.where);
});
beforeAll(async () => {
  n=await setup(['public.bank_event_ingest_v1','public.bank_event_admin_v1','public.finalize_ai_usage','app_private.can_read_storage_object_v1']);
  await n.sql(sql2);
  await n.sql(sql3);
  await settings({aiEnabled:true});
  await n.sql("UPDATE app_private.bank_receivers SET bank_code='MB',tail4='567' WHERE id=$1",[n.book.receiver]);
  await apply(migration);
  const jobs=readFileSync('supabase/migrations/20261229155010_doi_soat_bill_nen.sql','utf8');
  await apply(jobs);
  await apply(buildTransaction(jobs,{rollback:true,lanChay:2}));
  expect((await n.sql(SQL_STABLE_FN_LOCKS)).rows.filter(r=>r.fn_name.includes('bank_rec_'))).toEqual([]);
},180000);
afterAll(async()=>{await n?.dong()},60000);

async function voucher(money,name='NGUYEN VAN AN',tag=randomUUID()){
  const vid=await n.voucher(money,await n.hopDong({name}));
  const file=CHU+'/'+randomUUID()+'.jpg';
  await n.sql("INSERT INTO storage.objects(bucket_id,name,owner,metadata) VALUES('income-expense-attachments',$1,$2,$3)",
    [file,CHU,{size:1000,mimetype:'image/jpeg',eTag:tag}]);
  const url='https://'+project+'.supabase.co/storage/v1/object/public/income-expense-attachments/'+file;
  const r=await n.bam(CHU,['SELECT public.append_income_expense_supplement_v1($1,NULL,$2,$3) r',
    [vid,JSON.stringify([url]),randomUUID()]]);
  expect(r.ma,r.loi).toBeUndefined();
  return {vid,file,name,money,tag};
}
const proof=(v,hhmm)=>({voucherId:v.vid,status:'success',amount:String(v.money),bank:'MB',tail:'4567',
  accountTag:hash('MB:000001234567'),at:day+'T'+hhmm,payerTag:hash(v.name),photo:hash(v.tag)});

const sql='SELECT public.bank_rec_bill_job_v1($1,$2,$3) AS r';
async function worker(x,o=CTY,a=SO_B) {
  const client=await n.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE service_role');
    const result=await client.query(sql,[o,a,x]);
    await client.query('COMMIT');
    return result.rows[0].r;
  } catch(e) {
    await client.query('ROLLBACK');
    throw e;
  } finally { client.release(); }
}
const claim=()=>worker({op:'claim'});
const finish=(lease,bills)=>worker({op:'finish',lease,bills});
async function photo(lease,i,entries) {
  const pos={lease,n:String(i)};
  const item=await worker({op:'image',...pos});
  const [v,time]=entries.find(([v])=>v.file===item.path)??[];
  expect(item).toEqual({state:'image',bucket:'income-expense-attachments',path:v?.file,etag:v?.tag});
  const body=proof(v,time);
  delete body.voucherId;
  expect(await worker({op:'seen',...pos,photo:body.photo})).toEqual({state:'seen'});
  return body;
}

it('chỉ máy chủ lấy được việc của đúng sổ, mỗi lượt một vé và ghép đủ nhóm khi không có phiên người dùng',async()=>{
  const a=await voucher(918001),b=await voucher(918001,'TRAN THI BICH');
  const ta=await n.tx(a.money,{at:at('08:35')}),tb=await n.tx(b.money,{at:at('16:32'),payer:b.name});
  const snap=()=>Promise.all([n.phieu(a.vid),n.butToan(b.vid),n.soDu(SO_B),n.mot('SELECT count(*) FROM public.payments')]);
  const before=await snap();
  expect(await n.bam(CHU,[sql,[CTY,SO_B,{op:'claim'}]])).toMatchObject({ma:'42501'});
  expect(await worker({op:'claim'},CTY_KHAC)).toEqual({state:'off'});
  expect(await worker({op:'claim'},CTY,SO_A)).toEqual({state:'idle'});
  const both=await Promise.all([claim(),claim()]);
  expect(both.map(x=>x.state).sort()).toEqual(['busy','reading']);
  const job=both.find(x=>x.state==='reading'),{lease}=job;
  expect(job).toEqual({state:'reading',count:2,day,amount:String(a.money),lease:expect.any(String)});
  expect(await worker({op:'image',lease,n:'0'},CTY,SO_A)).toEqual({state:'stale'});
  await expect(finish(lease,[proof(a,'08:35')])).rejects.toMatchObject({code:'22023'});
  const bothPhotos=[[a,'08:35'],[b,'16:32:56']];
  const bills=[await photo(lease,0,bothPhotos),await photo(lease,1,bothPhotos)];
  await expect(finish(lease,[bills[1],bills[0]])).rejects.toMatchObject({code:'22023'});
  await expect(finish(lease,[{...bills[0],voucherId:b.vid},bills[1]])).rejects.toMatchObject({code:'22023'});
  const replies=await Promise.all([finish(lease,bills),finish(lease,bills)]);
  expect(replies.map(x=>x.state).sort()).toEqual(['linked','stale']);
  expect(await snap()).toEqual(before);
  const m=await n.pair(a.vid,ta,'linked');
  expect(m.byBillTime).toEqual({day,slip:'08:35',bank:'08:35'});
  expect((await n.pair(b.vid,tb,'linked')).byBillTime).toEqual({day,slip:'16:32:56',bank:'16:32'});
  const logs=await n.mot("SELECT count(*) count FROM app_private.bank_audit WHERE actor_id=$1 AND action='auto_bill' AND meta->>'method'='server-ocr-v1'",[CHU]);
  expect(Number(logs.count)).toBe(2);
  await n.call('link_action',{linkId:m.link.id,rev:m.link.rev,action:'unlink',reason:'wrong_pair'},randomUUID());
  expect(await claim()).toEqual({state:'idle'});
});

it('máy đọc dừng khi mất quyền, ảnh bị thay, thay công tắc và vé cũ không tái sử dụng được', async()=>{
  const a=await voucher(918002);
  await n.tx(a.money);
  const read=async()=> {
    const {lease,amount}=await claim();
    expect(amount).toBe(String(a.money));
    return {lease,bills:[await photo(lease,0,[[a,'09:32']])]};
  };
  const first=await read();
  await settings({autoBill:false});
  expect(await finish(first.lease,first.bills)).toEqual({state:'off'});
  expect(await claim()).toEqual({state:'off'});
  await settings({autoBill:true});
  expect(await finish(first.lease,first.bills)).toEqual({state:'stale'});
  const second=await read();
  await n.grant(CHU,'bank_reconcile.confirm','DENY');
  try {
    expect(await finish(second.lease,second.bills)).toEqual({state:'stale'});
    expect(await claim()).toEqual({state:'idle'});
  } finally {
    await n.grant(CHU,'bank_reconcile.confirm');
  }
  await n.sql('UPDATE app_private.bank_bill_scans SET next_try=now() WHERE anchor=$1',[a.vid]);
  const third=await read();
  const tag=randomUUID();
  await n.sql("UPDATE storage.objects SET metadata=metadata||jsonb_build_object('eTag',$2::text) WHERE name=$1",[a.file,tag]);
  expect(await finish(third.lease,third.bills)).toEqual({state:'stale'});
  a.tag=tag;
  const fourth=await read();
  await n.sql("UPDATE app_private.bank_bill_scans SET next_try=now()-interval '1 minute' WHERE anchor=$1",[a.vid]);
  expect(await finish(fourth.lease,fourth.bills)).toEqual({state:'stale'});
  const fifth=await read();
  expect(fifth.lease).not.toBe(fourth.lease);
  expect(await worker({op:'review',lease:fifth.lease})).toEqual({state:'review'});
  expect(await claim()).toEqual({state:'idle'});
  expect((await n.detail(a.vid)).link).toBeNull();
});

it('thiếu hoặc sai chứng cứ của một phiếu thì cả nhóm để kiểm tra, không thử lại ảnh cũ',async()=>{
  const a=await voucher(918003),b=await voucher(918003,'TRAN THI BICH');
  await n.tx(a.money,{at:at('18:32')});
  await n.tx(b.money,{at:at('18:52')});
  const {lease}=await claim();
  const entries=[[a,'18:32'],[b,'18:52']];
  const bills=[await photo(lease,0,entries),await photo(lease,1,entries)];
  expect(await finish(lease,[bills[0],{...bills[1],tail:'9999'}])).toEqual({state:'review'});
  for(const v of [a,b]) expect((await n.detail(v.vid)).link).toBeNull();
  expect(await claim()).toEqual({state:'idle'});
});

it('trình duyệt đã ghép thì máy chủ bỏ vé, không ghi lần hai',async()=>{
  const v=await voucher(918004);
  const t=await n.tx(v.money);
  const {lease}=await claim(),bill=await photo(lease,0,[[v,'09:32']]);
  const web=async x=>(await n.bam(CHU,['SELECT public.bank_rec_ai_v1($1,$2) r',[CTY,{...x,actorId:CHU}]])).ok.data;
  const group=(await web({kind:'bill_queue'})).rows.find(g=>g.items.some(it=>it.id===v.vid));
  const result=await web({kind:'bill_confirm',voucherId:v.vid,version:group.key,bills:[{...bill,voucherId:v.vid}]});
  expect(result.state).toBe('linked');
  expect(await finish(lease,[bill])).toEqual({state:'stale'});
  await n.pair(v.vid,t,'linked');
  const {count}=await n.mot('SELECT count(*) FROM app_private.bank_links WHERE voucher_id=$1',[v.vid]);
  expect(Number(count)).toBe(1);
});

it('quyền máy chủ không cấp cho tài khoản đăng nhập hoặc ẩn danh, cấm đọc hàng chờ trực tiếp',async()=>{
  const acl=await n.sql(`SELECT r AS role,
    has_function_privilege(r,'public.bank_rec_bill_job_v1(uuid,uuid,jsonb)','EXECUTE') AS api,
    has_function_privilege(r,'app_private.bank_rec_bill_worker_post_v1(app_private.bank_settings,uuid,uuid[],jsonb,jsonb,text)','EXECUTE') AS posting,
    has_table_privilege(r,'app_private.bank_bill_scans','SELECT') AS queue
    FROM unnest(ARRAY['anon','authenticated','service_role']) r`);
  expect(acl.rows).toEqual(['anon','authenticated','service_role'].map(role=>({
    role,api:role==='service_role',posting:false,queue:false,
  })));
});

it('lỗi tạm thời phải trả vé và chờ trước khi thử lại',async()=>{
  const a=await voucher(918007);
  await n.tx(a.money);
  const {lease}=await claim();
  expect(await worker({op:'retry',lease})).toEqual({state:'retry'});
  expect(await worker({op:'image',lease,n:'0'})).toEqual({state:'stale'});
  expect(await claim()).toEqual({state:'idle'});
  await n.sql('UPDATE app_private.bank_bill_scans SET next_try=now() WHERE anchor=$1',[a.vid]);
  const second=await claim();
  expect(second.lease).not.toBe(lease);
  const valid=await photo(second.lease,0,[[a,'09:32']]);
  expect(await finish(second.lease,[valid])).toEqual({state:'linked'});
});

it('từ chối ảnh bị gắn sang công ty khác trong lúc giữ vé',async()=>{
  const a=await voucher(918008);
  await n.tx(a.money);
  const {lease}=await claim();
  await n.sql('UPDATE app_private.storage_object_links SET organization_id=$2 WHERE object_name=$1',[a.file,CTY_KHAC]);
  expect(await worker({op:'image',lease,n:'0'})).toEqual({state:'stale'});
  expect((await n.detail(a.vid)).link).toBeNull();
});

it('giờ lấy từ ngân hàng, kiểm giây khi có, và không dùng tin bị thu hồi',async()=>{
  const a=await voucher(918005),t=await n.tx(a.money);
  await n.sql("UPDATE app_private.bank_transactions SET precision_code='second' WHERE id=$1",[t]);
  const job=await claim();
  const bill=await photo(job.lease,0,[[a,'09:32:01']]);
  expect(await finish(job.lease,[bill])).toEqual({state:'review'});
  expect((await n.detail(a.vid)).link).toBeNull();
  const b=await voucher(918006);
  await n.tx(b.money);
  const {lease}=await claim(),other=await photo(lease,0,[[b,'09:32']]);
  await n.sql('UPDATE app_private.bank_event_sources SET enabled=false WHERE id=$1',[n.book.source]);
  try {
    expect(await finish(lease,[other])).toEqual({state:'stale'});
  } finally {
    await n.sql('UPDATE app_private.bank_event_sources SET enabled=true WHERE id=$1',[n.book.source]);
  }
  expect((await n.detail(b.vid)).link).toBeNull();
});
