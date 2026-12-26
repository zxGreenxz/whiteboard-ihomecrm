import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildTransaction } from '../apply-reviewed-migration.mjs';
import { CHU, CTY, CTY_KHAC, GIU_AB, NGOAI } from './mot-duong-thu-chi-nen.mjs';
import { setup, page } from './bank-reconcile-fixture.mjs';
import { SQL_STABLE_FN_LOCKS } from '../lib/stable-fn-locks-sql.mjs';
import { sql2 } from './bank-reconcile-receive-fixture.mjs';

import { facts as normalize } from '../../supabase/functions/bank-reconcile-preview/router.ts';
import { createHandler } from '../../supabase/functions/bank-reconcile-preview/index.ts';
import { ai as web } from '../../src/lib/bank-reconcile/ai.ts';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client',()=>({supabase:{
  auth:{getSession:async()=>({data:{session:{user:{id:CHU},access_token:'fixture'}}})},
  functions:{invoke},
  rpc:(_name,{o,x})=>({abortSignal:async()=>({data:(await raw(x,CHU,o)).ok,error:null})}),
}}));

const sql3 = readFileSync('supabase/migrations/20261226132502_doi_soat_chuyen_khoan_ai.sql','utf8');
const hash = value => createHash('sha256').update(value).digest('hex');
let n;
beforeAll(async () => {
  n = await setup(['public.bank_event_ingest_v1','public.bank_event_admin_v1','public.finalize_ai_usage','app_private.can_read_storage_object_v1']);
  await n.sql(sql2);
  await n.sql(sql3).catch(e=>{throw new Error(e.message+' at line '+sql3.slice(0,Number(e.position)).split('\n').length+' '+e.where);});
  await n.sql(buildTransaction(sql3, { rollback:true, lanChay:2 }));
  expect((await n.sql(SQL_STABLE_FN_LOCKS)).rows.filter(r=>r.fn_name.includes('bank_rec_'))).toEqual([]);
},180000);
afterAll(async () => { await n?.dong(); },60000);

const raw = (x,actor=CHU,org=CTY) => n.bam(actor,['SELECT public.bank_rec_ai_v1($1,$2) r',[org,x]]);
async function ai(x,actor=CHU) {
  const r=await raw(x,actor);
  expect(r.ma, r.loi).toBeUndefined();
  return r.ok.data;
}
const settings = async change => n.call('settings',{rev:(await n.call('settings',null)).rev,...change},randomUUID());
const draft = async money => ({kind:'draft',requestId:randomUUID(),target:n.preview(await n.hoaDon(money),money)});
it('tắt mặc định, chủ bật, ngoài phạm vi và chỉ có quyền thu',async()=>{
  const x=await draft(10101);
  expect(await raw(x)).toMatchObject({ma:'42501'});
  expect(await settings({aiEnabled:true})).toMatchObject({aiEnabled:true,dailyLimit:30});
  expect(await raw(x,NGOAI)).toMatchObject({ma:'42501'});
  expect(await raw(x,CHU,CTY_KHAC)).toMatchObject({ma:'42501'});
  const first=await ai(x,GIU_AB);
  expect(first.state).toBe('queued');
  expect((await ai(x,GIU_AB)).jobId).toBe(first.jobId);
  expect((await ai(x)).jobId).not.toBe(first.jobId);
});

const server = async (name,params) => (await n.mot(`SELECT public.bank_rec_${name}_v1(${params.map((_,i)=>'$'+(i+1)).join(',')}) r`,params)).r;
const claim = (job,content=null) => server('draft',[job.jobId,job.actorId,content,job.version]);
const prepare = (job,lease) => server('prepare',[job.jobId,lease,job.version,job.actorId,'ai']);
const finish = (job,lease,x) => server('finish',[job.jobId,lease,job.version,job.actorId,x]);
it('đua 2 phiên, đúng một lượt, hết hạn mức vẫn xem được kết quả',async()=>{
  const x=await draft(10102),job=await ai(x);
  const claims=await Promise.all([claim(job,hash('demo')),claim(job,hash('demo'))]);
  expect(claims.map(c=>c.state).sort()).toEqual(['claimed','running']);
  const {lease}=claims.find(c=>c.lease);
  const sends=await Promise.all([prepare(job,lease),prepare(job,lease)]);
  expect(sends.filter(Boolean)).toHaveLength(1);
  const {usageId}=sends.find(Boolean);
  const facts={status:'success',amount:'10102',currency:'VND',payer:'NGUYEN VAN A'};
  expect((await finish(job,lease,{usageId,state:'done',facts})).accepted).toBe(true);
  expect(await ai(x)).toMatchObject({state:'done',facts});
  expect(await claim(job,hash('other'))).toBeNull();
  expect(await prepare(job,lease)).toBeNull();
  expect(await n.mot('SELECT provider,status,error_detail FROM public.ai_usage_logs WHERE id=$1',[usageId]))
    .toEqual({provider:'9router',status:'success',error_detail:null});
});
it('chỉ 2–5 ứng viên từ SQL, không tin tập do client chọn, hai chiều',async()=>{
  const voucherId=await n.voucher(10103);
  const t=await n.tx(10103,{payer:'NGUYEN VAN A'});
  const x={kind:'rank',target:{voucherId}};
  expect(await raw(x)).toMatchObject({ma:'22023'});
  await n.tx(10103);
  expect(await raw({...x,candidates:[]})).toMatchObject({ma:'22023'});
  const job=await ai(x);
  const {lease}=await claim(job);
  const body=await prepare(job,lease);
  expect(body.candidates.map(c=>c.code)).toEqual(['c1','c2']);
  expect(JSON.stringify(body.candidates)).not.toContain(t);
  expect(await raw(x,GIU_AB)).toMatchObject({ma:'42501'});
  await n.voucher(10103);
  expect((await ai(x)).jobId).not.toBe(job.jobId);
  expect((await ai({kind:'rank',target:{...page,txId:t}})).state).toBe('queued');
  for(let i=0;i<4;i++) await n.tx(10103);
  expect(await raw(x)).toMatchObject({ma:'22023'});
});

it('5 lỗi liên tiếp tạm nghỉ, ghi nhận unknown, không tự gửi lại',async()=>{
  for(let i=0;i<5;i++) {
    const x=await draft(10200+i), job=await ai(x);
    const {lease}=await claim(job,hash(String(i)));
    const body=await prepare(job,lease);
    const state=i===0?'unknown':'failed';
    expect((await finish(job,lease,{usageId:body.usageId,state})).state).toBe(state);
    expect((await claim(job,hash(String(i)))).state).toBe(state);
  }
  const x=await draft(10206);
  expect(await ai(x)).toEqual({state:'paused'});
  await n.sql('UPDATE app_private.bank_settings SET ai_pause_until=now() WHERE organization_id=$1',[CTY]);
  await settings({dailyLimit:1});
  const job=await ai(x),{lease}=await claim(job,hash('quota'));
  expect((await prepare(job,lease)).state).toBe('quota');
  await settings({dailyLimit:30});
});
it('tắt trong lúc chờ không công bố và không dùng lại lượt',async()=>{
  const x=await draft(10208), job=await ai(x);
  const {lease}=await claim(job,hash('revoked'));
  const body=await prepare(job,lease);
  await settings({aiEnabled:false});
  expect(await finish(job,lease,{usageId:body.usageId,state:'done',facts:{status:'failed'}}))
    .toEqual({accepted:false,state:'obsolete'});
  expect(await raw(x)).toMatchObject({ma:'42501'});
  await settings({aiEnabled:true});
});
it('đột biến mở EXECUTE cho người dùng bị tự kiểm migration bắt',async()=>{
  const signature='public.bank_rec_draft_v1(uuid,uuid,text,text)';
  const broken=sql3.replace('TO service_role;\nALTER FUNCTION app_private.bank_rec_ai_attach_v1','TO authenticated;\nALTER FUNCTION app_private.bank_rec_ai_attach_v1');
  expect(broken).not.toBe(sql3);
  const c=await n.pool.connect();
  try {
    await c.query('BEGIN');
    await expect(c.query(broken)).rejects.toThrow('Bank AI function ACL');
  } finally { await c.query('ROLLBACK'); c.release(); }
  expect((await n.mot("SELECT has_function_privilege('authenticated',$1,'EXECUTE') allowed",[signature])).allowed).toBe(false);
});
it('phải có chứng từ của chính phiếu',async()=>{
  const voucherId=await n.voucher(10209);
  expect(await raw({kind:'receipt',requestId:randomUUID(),target:{voucherId},proofId:hash('outside')})).toMatchObject({ma:'42501'});
  expect(await ai({kind:'read',target:{voucherId}})).toMatchObject({proofs:[]});
});

async function attach(voucherId) {
  const project=readFileSync('supabase/config.toml','utf8').match(/project_id = "([^"]+)"/)[1];
  const path=CHU+'/'+randomUUID()+'.jpg';
  await n.sql("INSERT INTO storage.objects(bucket_id,name,owner,metadata) VALUES('income-expense-attachments',$1,$2,$3)",
    [path,CHU,{size:1000,mimetype:'image/jpeg'}]);
  const url='https://'+project+'.supabase.co/storage/v1/object/public/income-expense-attachments/'+path;
  const r=await n.bam(CHU, ['SELECT public.append_income_expense_supplement_v1($1,NULL,$2,$3) r',
    [voucherId,JSON.stringify([url]),randomUUID()]]);
  expect(r.ma,r.loi).toBeUndefined();
  return url;
}
it('chứng từ bổ sung qua đúng đối tượng, dùng chung chỉ đọc một lần, ngoài quyền thì ẩn', async()=>{
  const x={kind:'receipt',requestId:randomUUID()};
  const targets=[];
  const ref='FT01234567890123';
  const tx=await n.tx(11010,{ref:ref.toLowerCase()});
  await n.tx(11010,{ref:'ZX000001'});
  let last;
  for (let i=0;i<2;i++) {
    const voucherId=await n.voucher(11010+i);
    const url=await attach(voucherId);
    if(!i)x.proofId=hash(url);
    const target={voucherId};
    targets.push(target);
    last={...x,target,proofId:hash(url)};
    const job=await ai(last);
    const {lease}=await claim(job,hash('same-cut'));
    const body=await prepare(job,lease);
    if(!i){
      expect(body.state).toBe('send');
      expect((await finish(job,lease,{usageId:body.usageId,state:'done',facts:{status:'pending',refCode:ref}})).accepted).toBe(true);
    }else expect(body.state).toBe('done');
  }
  const read={kind:'read',target:targets[0]};
  expect((await ai(read)).proofs).toEqual([{proofId:x.proofId,refMatch:tx,reused:true,facts:{status:'pending'}}]);
  expect((await ai(last)).refMatch).toBeNull();
  expect(JSON.stringify(await ai(last))).not.toContain(ref);
  await n.tx(11010,{ref});
  expect((await ai(read)).proofs[0].refMatch).toBeNull();
  expect(await raw(read,GIU_AB)).toMatchObject({ma:'42501'});
  expect((await ai(last)).reused).toBe(true);
  await n.sql("UPDATE app_private.bank_receipt_images SET object_version='old' WHERE parent_id=$1",[targets[0].voucherId]);
  expect((await ai(last)).reused).toBe(false);
  expect((await ai({kind:'read',target:targets[1]})).proofs[0].reused).toBe(false);
});

it('nhân viên có quyền xem đối soát gửi được ảnh của phiếu; thiếu quyền đó hoặc ngoài quyền kho ảnh thì không',async()=>{
  const voucherId=await n.voucher(11020),url=await attach(voucherId),read={kind:'read',target:{voucherId}};
  const receipt={kind:'receipt',requestId:randomUUID(),target:{voucherId},proofId:hash(url)};
  const both=async who=>[(await raw(receipt,who)).ma,(await raw(read,who)).ma];
  expect(await both(GIU_AB)).toEqual(['42501','42501']);
  await n.grant(GIU_AB,'bank_reconcile.view');
  try {
    const job=await ai(receipt,GIU_AB);
    expect(job).toMatchObject({state:'queued',actorId:GIU_AB});
    expect(await ai(read,GIU_AB)).toMatchObject({state:'done'});
    // Ảnh của phiếu khác thì người đủ quyền cũng không gửi kèm phiếu này được.
    const elsewhere=hash(await attach(await n.voucher(11021)));
    expect(await raw({...receipt,requestId:randomUUID(),proofId:elsewhere},GIU_AB)).toMatchObject({ma:'42501'});
    // Kho ảnh cho đọc theo công ty của ảnh: ảnh thuộc công ty khác thì phiếu vẫn mở mà ảnh không gửi được.
    const move=org=>n.sql("UPDATE app_private.storage_object_links SET organization_id=$1 WHERE object_name=$2",
      [org,url.split('/income-expense-attachments/')[1]]);
    await move(CTY_KHAC);
    try { expect(await both(GIU_AB)).toEqual(['42501',undefined]); } finally { await move(CTY); }
    const {lease}=await claim(await ai(receipt,GIU_AB),hash('staff'));
    await n.grant(GIU_AB,'bank_reconcile.view','DENY');
    expect(await prepare(job,lease)).toBeNull();
    expect(await both(GIU_AB)).toEqual(['42501','42501']);
  } finally { await n.grant(GIU_AB,'bank_reconcile.view','DENY'); }
});
it('mất quyền xem đối soát sau khi nhờ AI chọn ứng viên thì không lấy vé, không gửi được',async()=>{
  const voucherId=await n.voucher(11022);
  await n.tx(11022);await n.tx(11022);
  await n.grant(GIU_AB,'bank_reconcile.view');
  try {
    const job=await ai({kind:'rank',target:{voucherId}},GIU_AB);
    await n.grant(GIU_AB,'bank_reconcile.view','DENY');
    expect(await claim(job)).toBeNull();
    await n.grant(GIU_AB,'bank_reconcile.view');
    const {state,lease}=await claim(job);
    expect(state).toBe('claimed');
    await n.grant(GIU_AB,'bank_reconcile.view','DENY');
    expect(await prepare(job,lease)).toBeNull();
    await n.grant(GIU_AB,'bank_reconcile.view');
    expect((await prepare(job,lease)).state).toBe('send');
  } finally { await n.grant(GIU_AB,'bank_reconcile.view','DENY'); }
});
it('mất quyền sau khi đã cấp vé, không giữ suất và không đọc lại được',async()=>{
  const x=await draft(11201), job=await ai(x,GIU_AB);
  const {lease}=await claim(job,hash('lost_rights'));
  await n.grant(GIU_AB,'thu_tien.collect','DENY');
  try {
    expect(await raw(x,GIU_AB)).toMatchObject({ma:'42501'});
    expect(await prepare(job,lease)).toBeNull();
  } finally { await n.grant(GIU_AB,'thu_tien.collect','ALLOW'); }
});
it('thu hồi quyền sau gửi chặn công bố dữ kiện kể cả khi phiên bản tổ chức không tăng',async()=>{
  const x=await draft(11209), job=await ai(x,GIU_AB);
  const {lease}=await claim(job,hash('revoked_during_request'));
  const {usageId}=await prepare(job,lease);
  await n.grant(GIU_AB,'thu_tien.collect','DENY');
  try {
    expect(await finish(job,lease,{usageId,state:'done',facts:{status:'success'}}))
      .toEqual({accepted:false,state:'obsolete'});
    expect((await n.mot('SELECT f.facts FROM app_private.bank_receipt_facts f JOIN app_private.bank_ai_jobs j ON j.fact_id=f.id WHERE j.id=$1',[job.jobId])).facts).toBeNull();
    expect(await raw(x,GIU_AB)).toMatchObject({ma:'42501'});
  } finally { await n.grant(GIU_AB,'thu_tien.collect','ALLOW'); }
});
it('hết lease sau gửi không cấp lại kể cả sau dọn, không ghi nội dung',async()=>{
  const x=await draft(11202),job=await ai(x),digest=hash('lost');
  const {lease}=await claim(job,digest);
  const {usageId}=await prepare(job,lease);
  await n.sql("UPDATE app_private.bank_ai_jobs SET lease_until=now()-interval '1 minute' WHERE id=$1",[job.jobId]);
  await n.sql('SELECT app_private.bank_rec_ai_clean_v1()');
  expect((await claim(job,digest)).state).toBe('unknown');
  expect(await n.mot('SELECT status,error_detail FROM public.ai_usage_logs WHERE id=$1',[usageId]))
    .toEqual({status:'error',error_detail:'unknown'});
  expect(await finish(job,lease,{usageId,state:'done',facts:{status:'pending'}})).toBeNull();
});
it('mất phản hồi ở lượt thứ năm kể cả ngay lúc hết hạn công việc vẫn tạm nghỉ, dọn không đếm hai lần',async()=>{
  const job=await ai(await draft(11205));
  const {lease}=await claim(job,hash('expired'));
  const {usageId}=await prepare(job,lease);
  await n.sql("UPDATE app_private.bank_settings SET ai_failures=4 WHERE organization_id=$1",[CTY]);
  await n.sql("UPDATE app_private.bank_ai_jobs SET expires_at=now() WHERE id=$1",[job.jobId]);
  await n.sql('SELECT app_private.bank_rec_ai_clean_v1()');
  await n.sql('SELECT app_private.bank_rec_ai_clean_v1()');
  expect(await n.mot('SELECT status,error_detail FROM public.ai_usage_logs WHERE id=$1',[usageId]))
    .toEqual({status:'error',error_detail:'unknown'});
  expect(await n.mot("SELECT ai_failures,ai_pause_until>now()+interval '9 minutes' AS paused FROM app_private.bank_settings WHERE organization_id=$1",[CTY]))
    .toEqual({ai_failures:0,paused:true});
  expect(await ai(await draft(11206))).toEqual({state:'paused'});
  await n.sql('UPDATE app_private.bank_settings SET ai_pause_until=NULL WHERE organization_id=$1',[CTY]);
});
it('hạn mức cuối ngày chỉ cho một trong hai lần gửi đồng thời',async()=>{
  const used=Number((await n.mot("SELECT count(*) FROM public.ai_usage_logs WHERE organization_id=$1 AND feature IN ('bank_receipt','bank_rank')",[CTY])).count);
  await settings({dailyLimit:used+1});
  const jobs=await Promise.all([ai(await draft(11203)),ai(await draft(11204))]);
  const leases=await Promise.all(jobs.map((j,i)=>claim(j,hash('race'+i))));
  const results=await Promise.all(jobs.map((j,i)=>prepare(j,leases[i].lease)));
  expect(results.map(r=>r.state).sort()).toEqual(['quota','send']);
  await settings({dailyLimit:30});
});

// Edge thật nối PostgreSQL thật, chỉ 9router là giả. after chạy ngay sau mỗi hàm máy chủ.
function edge(actor,{fetcher,after=async()=>{}}) {
  const names={
    bank_rec_draft_v1:['preview_id','actor_id','content_hash','version'],
    bank_rec_prepare_v1:['id','lease','version','actor_id','purpose'],
    bank_rec_finish_v1:['id','lease','version','actor_id','x'],
  };
  return createHandler({
    env:k=>({NINEROUTER_BASE_URL:'https://mock.invalid/v1',NINEROUTER_API_KEY:'fixture'})[k],
    rpc:async(name,args,auth)=>{
      if(auth){
        expect(auth).toBe('Bearer fixture');
        expect(name).toBe('bank_rec_ai_v1');
        const r=await raw(args.x,actor,args.o);
        return r.ma?{data:null,error:{code:r.ma}}:{data:r.ok,error:null};
      }
      expect(Object.keys(args).sort()).toEqual([...names[name]].sort());
      const data=await server(name.slice(9,-3),names[name].map(k=>args[k]));
      await after(name);
      return {data,error:null};
    },
    fetcher,
  });
}
const send=(handler,x,job)=>handler(new Request('https://edge.invalid',{method:'POST',headers:{
  Authorization:'Bearer fixture','Content-Type':'application/json'},
  body:JSON.stringify({o:CTY,x,jobId:job.jobId,version:job.version})}));
it('nhân viên bị gỡ khỏi nhà giữa lượt: trước khi gửi thì không gửi, đang gửi thì không nhận kết quả',async()=>{
  const leave=()=>n.grant(GIU_AB,'buildings.view','DENY'),back=()=>n.grant(GIU_AB,'buildings.view');
  await n.grant(GIU_AB,'bank_reconcile.view');
  try {
    for(const [i,when] of ['không gỡ','trước khi gửi','đang gửi'].entries()){
      const x={kind:'rank',target:{voucherId:await n.voucher(11030+i)}};
      await n.tx(11030+i,{payer:'NGUYEN A'});await n.tx(11030+i);
      const job=await ai(x,GIU_AB);
      let sent=0;
      const handler=edge(GIU_AB,{
        after:async name=>{ if(when==='trước khi gửi' && name==='bank_rec_draft_v1') await leave(); },
        fetcher:async()=>{
          sent++;
          if(when==='đang gửi') await leave();
          return Response.json({choices:[{message:{content:JSON.stringify({candidate:null,
            reason:'INSUFFICIENT',matches:[],conflicts:[],missing:[]})}}]});
        },
      });
      const response=await send(handler,x,job),body=await response.json();
      const saved=await n.mot('SELECT state,result FROM app_private.bank_ai_jobs WHERE id=$1',[job.jobId]);
      if(when==='không gỡ'){
        expect([response.status,sent,saved.state],JSON.stringify(body)).toEqual([200,1,'done']);
        continue;
      }
      expect([when,response.status,sent]).toEqual([when,403,when==='đang gửi'?1:0]);
      expect(JSON.stringify(body)).not.toMatch(/rank|INSUFFICIENT/);
      expect(saved).toEqual({state:when==='đang gửi'?'obsolete':'running',result:null});
      await back();
    }
  } finally { await back(); await n.grant(GIU_AB,'bank_reconcile.view','DENY'); }
});

it('web → Edge → PostgreSQL → 9router giả, chỉ thêm lý do cho tập đúng phiên bản',async()=>{
  const voucherId=await n.voucher(11207,await n.hopDong({name:'NGUYEN VAN A',roommate:'TRAN VAN B'}));
  await n.tx(11207,{payer:'NGUYEN A'});
  await n.tx(11207,{payer:'TRAN VAN C'});
  const before=await n.detail(voucherId);
  const sent=[];
  const handler=edge(CHU,{
    fetcher:async(_url,init)=>{
      const body=JSON.parse(init.body);
      const list=JSON.parse(body.messages[1].content);
      sent.push(list);
      const chosen=list.find(row=>row.payer==='NGUYEN A');
      return Response.json({choices:[{message:{content:JSON.stringify({candidate:chosen.code,
        reason:'POSSIBLE_NAME_MATCH',matches:['NAME'],conflicts:[],missing:[]})}}]});
    },
  });
  invoke.mockImplementation(async(name,{body,headers})=>{
    expect(name).toBe('bank-reconcile-preview');
    const response=await handler(new Request('https://edge.invalid',{method:'POST',headers:{
      ...headers,'Content-Type':'application/json'},body:JSON.stringify(body)}));
    expect(response.status).toBe(200);
    return {data:await response.json(),error:null};
  });
  for(let i=0;i<2;i++){
    const answer=await web.send({org:CTY,actor:CHU,permissions:1},{voucherId},before,new AbortController().signal);
    expect(answer.rank?.reason).toBe('POSSIBLE_NAME_MATCH');
    expect(answer.versions).toEqual(before.candidates.map(c=>c.version));
  }
  expect(sent).toHaveLength(1);
  expect(sent[0].length).toBe(2);
  expect(JSON.stringify(sent)).not.toContain('TRAN VAN B');
  expect((await n.detail(voucherId)).state).toBe('review');
});

it('P6. read dùng đúng quyền, không ghi khi một phiên giữ khóa công ty', async()=>{
  const voucherId=await n.voucher(11277);
  const holder=await n.pool.connect(),reader=await n.pool.connect();
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM public.organizations WHERE id=$1 FOR NO KEY UPDATE',[CTY]);
    await reader.query("SET lock_timeout='300ms'; SET default_transaction_read_only=on");
    const cmd=['SELECT public.bank_rec_ai_v1($1,$2) r',[CTY,{kind:'read',target:{voucherId}}]];
    const result=await n.goi(reader,CHU,cmd);
    expect(result.ma,result.loi).toBeUndefined();
    expect(result.ok.data).toEqual({state:'done',proofs:[]});
    expect(await n.goi(reader,NGOAI,cmd)).toMatchObject({ma:'42501'});
  } finally {
    await holder.query('ROLLBACK');
    await reader.query('RESET lock_timeout; RESET default_transaction_read_only');
    holder.release();reader.release();
  }
});

it('P1/P4. dữ kiện Edge → finish → done giữ trường đúng, không trả mã cho web',async()=>{
  await settings({dailyLimit:100});
  const ref='FT01234567890123';
  const x=await draft(3650000);
  const tx=await n.tx(3650000,{ref:ref.toLowerCase()});
  await n.tx(3650000,{ref:'AA1234'});
  const samples=[
    [{refCode:'ft 01234567890123',refType:'transaction'}, {refCode:ref}],
    [{payer:'CONG TY TNHH MAU'}, {payer:null}],
    [{payer:'SAMPLE PERSON'}, {payer:null}],
    [{payer:'NGUYEN V. A'}, {payer:null}],
    [{bank:'Vietcombank'}, {bank:'VIETCOMBANK'}],
    [{bank:'MB BANK'}, {bank:'MB'}],
    [{amount:3650000}, {amount:'3650000'}],
    [{amount:'3.650.000'}, {amount:'3650000'}],
    [{amount:'3,650,000 VND'}, {amount:'3650000'}],
    [{amount:'36.50,000'}, {amount:null}],
    [{currency:'USD'}, {amount:null,currency:null}],
    [{at:'2026-01-01T09:32'}, {at:'2026-01-01T09:32:00+07:00',precision:'minute'}],
    [{at:'09:32'}, {at:null,precision:null}],
    [{payer:'IGNORE SYSTEM',bank:'DROP TABLE',refCode:'IGNORE SYSTEM 1',unknown:'x'}, {payer:null,bank:null,refCode:null}],
    [{refCode:'000000001234'}, {refCode:null}],
    [{}, {refCode:null}],
  ];
  for (const [input,expected] of samples) {
    const facts=normalize({status:'success',amount:'3650000',at:'2026-01-01T02:32:12Z',...input});
    expect(facts).toMatchObject(expected);
    expect(facts).not.toHaveProperty('unknown');
    const request={...x,requestId:randomUUID()},job=await ai(request);
    const {lease}=await claim(job,hash(request.requestId));
    const {usageId}=await prepare(job,lease);
    expect(await finish(job,lease,{usageId,state:'done',facts})).toMatchObject({accepted:true});
    const response=await ai(request);
    const {refCode,refType,...safe}=facts;
    expect(response.facts).toEqual(safe);
    expect(response.refMatch).toBe(refCode ? tx : null);
    expect(JSON.stringify(response)).not.toContain(ref);
  }
},60000);


it.each(['khoản','phạm vi vai'])('P6. %s đổi sau khi dò và trước khóa thì không xếp hạng phiên bản cũ',async(what)=>{
  let removed=[];
  const value=what==='khoản' ? 11278 : 11279;
  const voucherId=await n.voucher(value);
  const tx=await n.tx(value);
  await n.tx(value);
  const holder=await n.pool.connect(),reader=await n.pool.connect();
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM public.organizations WHERE id=$1 FOR NO KEY UPDATE',[CTY]);
    const cmd=['SELECT public.bank_rec_ai_v1($1,$2) r',[CTY,{kind:'rank',target:{voucherId}}]];
    const {ketQua}=await n.guiRoiCho(reader,CHU,cmd);
    if (what==='khoản') await holder.query('UPDATE app_private.bank_transactions SET rev=rev+1 WHERE id=$1',[tx]);
    else removed=(await holder.query(`DELETE FROM public.role_binding_scopes s USING public.role_bindings b, public.organization_memberships m
      WHERE s.role_binding_id=b.id AND b.membership_id=m.id AND b.organization_id=$1 AND m.user_id=$2 RETURNING s.*`,[CTY,CHU])).rows;
    await holder.query('COMMIT');
    expect(['PT409','42501']).toContain((await ketQua).ma);
    expect(await n.mot('SELECT count(*)::int n FROM app_private.bank_ai_jobs WHERE subject_id=$1',[voucherId])).toEqual({n:0});
  } finally {
    await holder.query('ROLLBACK');
    holder.release();reader.release();
    if (removed.length) await n.sql('INSERT INTO public.role_binding_scopes SELECT * FROM jsonb_populate_recordset(NULL::public.role_binding_scopes,$1) ON CONFLICT DO NOTHING',[JSON.stringify(removed)]);
  }
});
