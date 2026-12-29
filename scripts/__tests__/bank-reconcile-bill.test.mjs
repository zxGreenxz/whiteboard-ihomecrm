import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildTransaction } from '../apply-reviewed-migration.mjs';
import { CHU, CTY, CTY_KHAC, GIU_AB, NGOAI, SO_B, homNay } from './mot-duong-thu-chi-nen.mjs';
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
  // Nếu khi phát hành có thêm công ty, mặc định tắt hết, kể cả cấu hình cũ.
  const client=await n.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO app_private.bank_settings(organization_id,updated_by) VALUES($1,$2)',[CTY_KHAC,CHU]);
    await client.query(migration);
    expect((await client.query('SELECT auto_bill FROM app_private.bank_settings')).rows)
      .toEqual([{auto_bill:false},{auto_bill:false}]);
  } finally { await client.query('ROLLBACK'); client.release(); }
  await apply(migration);
  await apply(buildTransaction(migration,{rollback:true,lanChay:2}));
  // Chạy lại toàn bộ luồng trên trình duyệt với bộ kiểm dùng chung trên máy chủ.
  await apply(readFileSync('supabase/migrations/20261229155010_doi_soat_bill_nen.sql','utf8'));
  const fresh=await n.mot('INSERT INTO app_private.bank_settings(organization_id,updated_by) VALUES($1,$2) RETURNING auto_bill',[CTY_KHAC,CHU]);
  expect(fresh.auto_bill).toBe(false);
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
const raw=(x,who=CHU,o=CTY)=>n.bam(who,['SELECT public.bank_rec_ai_v1($1,$2) r',[o,{actorId:who,...x}]]);
async function call(x) {
  const r=await raw(x);
  expect(r.ma,r.loi).toBeUndefined();
  expect(r.ok.ok).toBe(true);
  return r.ok.data;
}
const queue=()=>call({kind:'bill_queue'});
const get=async v=>(await queue()).rows.find(r=>r.items.some(p=>p.id===v.vid));
const proof=(v,hhmm)=>({voucherId:v.vid,status:'success',amount:String(v.money),bank:'MB',tail:'4567',
  accountTag:hash('MB:000001234567'),at:day+'T'+hhmm,payerTag:hash(v.name),photo:hash(v.tag)});
const confirm=(g,...bills)=>({kind:'bill_confirm',version:g.key,voucherId:g.items[0].id,
  bills:g.items.map(t=>bills.find(b=>b.voucherId===t.id))});

it('cùng tiền cùng ngày, hai giờ khác nhau, có giây, một lần ghi, giữ số dư và tôn trọng gỡ ghép',async()=>{
  expect(await n.call('settings',null)).toMatchObject({autoBill:true});
  const [v,w]=[await voucher(914001),await voucher(914001,'TRAN THI BICH')];
  const [t,u]=[await n.tx(v.money,{at:at('08:12')}),await n.tx(w.money,{at:at('14:39'),payer:w.name})];
  const g=await get(v);
  expect(g).toBeDefined();
  expect(g.items).toHaveLength(2);
  expect(g.minutes).toEqual(expect.arrayContaining(['08:12','14:39']));
  const snap=()=>Promise.all([n.phieu(v.vid),n.butToan(w.vid),n.soDu(SO_B),n.mot('SELECT count(*) FROM public.payments')]);
  const before=await snap();
  const x=confirm(g,proof(w,'14:39:38'),proof(v,'08:12'));
  const replies=await Promise.all([raw(x),raw(x)]);
  expect(replies.map(r=>r.ma??r.ok?.data?.state).sort(),JSON.stringify(replies)).toEqual(['PT409','linked']);
  const l=(await n.pair(v.vid,t,'linked')).link;
  expect((await n.detail(v.vid)).byBillTime).toEqual({day,slip:'08:12',bank:'08:12'});
  expect((await n.detail(w.vid)).byBillTime).toEqual({day,slip:'14:39:38',bank:'14:39'});
  expect((await n.detail(w.vid)).link.txId).toBe(u);
  expect(await snap()).toEqual(before);
  expect(await get(v)).toBeUndefined();
  await n.call('link_action',{linkId:l.id,rev:l.rev,action:'unlink',reason:'wrong_pair'},randomUUID());
  expect(await get(v)).toBeUndefined();
  expect(await raw(x)).toMatchObject({ma:'PT409'});
  expect((await n.detail(v.vid)).link).toBeNull();
});

it('chỉ chủ có quyền mới được đọc ảnh, không dùng lẫn công ty và phiên',async()=>{
  const v=await voucher(914002);
  await n.tx(v.money);
  const group=await get(v),x=confirm(group,proof(v,'09:32'));
  for(const who of [NGOAI,GIU_AB]){
    expect(await raw({kind:'bill_queue'},who)).toMatchObject({ma:'42501'});
    expect(await raw(x,who)).toMatchObject({ma:'42501'});
  }
  expect(await raw({kind:'bill_queue'},CHU,CTY_KHAC)).toMatchObject({ma:'42501'});
  expect(await raw({...x,actorId:GIU_AB})).toMatchObject({ma:'42501'});
  expect(await raw({...x,version:hash('old')})).toMatchObject({ma:'PT409'});
  expect(await raw({...x,replaceLinkId:randomUUID()})).toMatchObject({ma:'22023'});
  expect(await settings({autoBill:false})).toMatchObject({autoBill:false});
  expect(await raw({kind:'bill_queue'})).toMatchObject({ma:'42501'});
  expect(await raw(x)).toMatchObject({ma:'42501'});
  expect(await settings({autoBill:true})).toMatchObject({autoBill:true});
  expect(await raw(x)).toMatchObject({ma:'PT409'});
  expect(await settings({confirmEnabled:false})).toMatchObject({autoBill:false});
  expect(await settings({confirmEnabled:true})).toMatchObject({autoBill:false});
  expect(await settings({autoBill:true})).toMatchObject({autoBill:true});
  expect((await n.detail(v.vid)).link).toBeNull();
});

it('so lại ngày, phút, trạng thái, số tiền, tên, đuôi, ngân hàng, ảnh và phiên bản',async()=>{
  const v=await voucher(914003);
  const t=await n.tx(v.money,{at:at('14:12')});
  const g=await get(v),x=proof(v,'14:12:46');
  // So riêng với một báo có đã chọn sẵn. Bước chọn ứng viên bên ngoài
  // cũng so phút, nên nếu chỉ gọi RPC sẽ không phát hiện mất chốt này.
  const fits=async bill=>(await n.mot("SELECT app_private.bank_rec_bill_fits_v1($1,$2,$3,$4) AS ok",
    [CTY,v.vid,t,bill])).ok;
  expect(await fits(x)).toBe(true);
  for(const bad of [{at:day+'T14:11'}, {at:homNay(-1)+'T14:12:46'}, {amount:'914004'}, {status:'pending'},
    {status:'failed'}, {tail:'4568'}, {payerTag:hash('LE VAN AI')}, {bank:'ACB'}]){
    expect(await fits({...x,...bad})).toBe(false);
    expect(await call(confirm(g,{...x,...bad}))).toEqual({state:'review'});
  }
  expect(await raw(confirm(g,{...x,at:day+'T14:12:77'}))).toMatchObject({ma:'22023'});
  await n.sql("UPDATE app_private.bank_transactions SET payer_name='TRAN THI KHAC' WHERE id=$1",[t]);
  expect(await raw(confirm(g,x))).toMatchObject({ma:'PT409'});
  const updated=await get(v);
  expect(await call(confirm(updated,x))).toMatchObject({state:'review'});
  await n.sql("UPDATE storage.objects SET metadata=metadata || jsonb_build_object('eTag',$2::text) WHERE name=$1",[v.file,randomUUID()]);
  expect(await raw(confirm(updated,x))).toMatchObject({ma:'PT409'});
  expect((await n.detail(v.vid)).link).toBeNull();
});

it('cùng phút, ảnh giống nhau, phiếu không ảnh, và giờ thiết bị đều dừng',async()=>{
  const a=await voucher(914004),b=await voucher(914005),c=await voucher(914006),d=await voucher(914007);
  for(const v of [a,b,c])await n.tx(v.money);
  const before=await get(a);
  await n.tx(a.money);
  await voucher(914008,'LE VAN MINH',b.tag);
  await n.voucher(c.money);
  const t=await n.tx(d.money);
  await n.sql("UPDATE app_private.bank_transactions SET time_basis='occurred',bank_at=NULL,precision_code='device' WHERE id=$1",[t]);
  const list=(await queue()).rows.flatMap(g=>g.items.map(p=>p.id));
  for(const v of [a,b,c,d])expect(list).not.toContain(v.vid);
  expect(await raw(confirm(before,proof(a,'09:32')))).toMatchObject({ma:'PT409'});
});

it('không ghi nửa nhóm khi bằng chứng của phiếu kia thiếu hoặc sai',async()=>{
  const a=await voucher(914009),b=await voucher(914009);
  await n.tx(a.money);
  await n.tx(a.money,{at:at('15:07')});
  const g=await get(a);
  const one=proof(a,'09:32'),two=proof(b,'15:07');
  for(const fields of [{at:one.at},{photo:one.photo},{tail:'1234'}]){
    expect(await call(confirm(g,one,{...two,...fields}))).toEqual({state:'review'});
  }
  expect(await raw({...confirm(g,one,two),bills:[one]})).toMatchObject({ma:'22023'});
  expect((await n.detail(a.vid)).link).toBeNull();
  expect((await n.detail(b.vid)).link).toBeNull();
});

it('hai ngày sát nhau cùng số tiền, nhận đúng từng ngày không cần chọn tay',async()=>{
  const a=await voucher(914010);
  const b=await n.tx(a.money,{at:homNay(-1)+'T08:44:00+07:00'});
  const t=await n.tx(a.money,{at:at('12:20')});
  const g=await get(a);
  expect((await n.detail(a.vid)).state).toBe('review');
  expect(g.minutes).toEqual(['12:20']);
  expect(await call(confirm(g,proof(a,'12:20:06')))).toMatchObject({state:'linked'});
  expect((await n.detail(a.vid)).link.txId).toBe(t);
  expect((await n.incoming(b)).match.link).toBeNull();
});

async function collection(money,atDay=day,image) {
  const tag=randomUUID();
  const file=GIU_AB+'/'+randomUUID()+'.jpg';
  const url=image??('https://'+project+'.supabase.co/storage/v1/object/public/income-expense-attachments/'+file);
  if(!image)await n.sql("INSERT INTO storage.objects(bucket_id,name,owner,metadata) VALUES('income-expense-attachments',$1,$2,$3)",
    [file,GIU_AB,{size:1000,mimetype:'image/jpeg',eTag:tag}]);
  // Cụm rút gọn không dựng trigger của dịch vụ Storage. Gieo liên kết ảnh
  // giống lúc tải tệp bằng tài khoản nhân viên vào đúng công ty.
  if(!image)await n.sql("INSERT INTO app_private.storage_object_links(bucket_id,object_name,organization_id,owner_user_id,derivation) VALUES('income-expense-attachments',$1,$2,$3,'fixture')",
    [file,CTY,GIU_AB]);
  const invoice=await n.hoaDon(money,await n.hopDong({name:'Lê Văn Việt'}));
  const batch=await n.v5(invoice,[['TK',money]],{at:atDay,image:url});
  const v=batch.tenders[0].voucher_id;
  const source=await n.mot("SELECT contract_id IS NOT NULL as contract,attachments @> to_jsonb($2::text) as attached FROM public.income_expenses WHERE id=$1",[v,url]);
  expect(source).toEqual({contract:true,attached:true});
  return {vid:v,money,tag,file,url,name:'LE VAN VIET'};
}

it('hai lần thu hoá đơn cùng số tiền ở hai ngày kề nhau, đúng ngày giờ trên từng ảnh',async()=>{
  const a=await collection(914011,homNay(-1)), b=await collection(914011);
  const ta=await n.tx(a.money,{at:homNay(-1)+'T15:21:00+07:00'});
  const tb=await n.tx(b.money,{at:at('11:13'),payer:b.name});
  const rows=await queue();
  const forVoucher=v=>rows.rows.find(r=>r.items.some(i=>i.id===v.vid));
  const first=forVoucher(a),second=forVoucher(b);
  expect(first?.minutes).toEqual(['15:21']);
  expect(second?.minutes).toEqual(['11:13']);
  expect(await call(confirm(first,{...proof(a,'15:21'),at:homNay(-1)+'T15:21'}))).toMatchObject({state:'linked'});
  expect(await call(confirm(second,proof(b,'11:13:28')))).toMatchObject({state:'linked'});
  expect((await n.detail(a.vid)).link.txId).toBe(ta);
  expect((await n.detail(b.vid)).link.txId).toBe(tb);
});

it('cùng đường dẫn ảnh được dùng trên phiếu ngoài nhóm và ngoài khoảng dò',async()=>{
  const a=await collection(914012);
  await n.tx(a.money);
  const initial=await get(a);
  expect(initial).toBeDefined();
  await collection(914013,homNay(-12),a.url);
  expect(await get(a)).toBeUndefined();
  expect(await raw(confirm(initial,proof(a,'09:32')))).toMatchObject({ma:'PT409'});
  expect((await n.detail(a.vid)).link).toBeNull();
});

it('tin và ảnh cùng khớp ba số đã cấu hình nhưng mâu thuẫn ở số thứ tư thì không ghép cả nhóm',async()=>{
  const a=await voucher(914016),b=await voucher(914016,'LE THI HAN');
  await n.tx(a.money,{at:at('09:30'),tail4:'4567'});
  await n.tx(b.money,{at:at('09:31'),tail4:'8567'});
  const group=await get(a);
  expect(group.items).toHaveLength(2);
  expect(await call(confirm(group,proof(a,'09:30'),proof(b,'09:31')))).toEqual({state:'review'});
  expect((await n.detail(a.vid)).link).toBeNull();
  expect((await n.detail(b.vid)).link).toBeNull();
  const corrected={...proof(b,'09:31'),tail:'8567',accountTag:hash('MB:000001238567')};
  expect(await call(confirm(group,proof(a,'09:30'),corrected))).toEqual({state:'linked'});
});

it('tên người chuyển có thể trùng khách nhưng báo có ghi phòng khác, kể cả khi tin không có tên',async()=>{
  for (const [money,payer] of [[914017,null],[914018,'NGUYEN VAN AN']]) {
    const a=await voucher(money);
    const t=await n.tx(a.money,{roomCode:'201',payer});
    const room=payer?'306':'305';
    await n.sql('UPDATE public.rooms SET name=$2 WHERE id=(SELECT room_id FROM public.income_expenses WHERE id=$1)',[a.vid,'P'+room]);
    const g=await get(a);
    expect(await call(confirm(g,proof(a,'09:32')))).toEqual({state:'review'});
    expect((await n.detail(a.vid)).link).toBeNull();
    await n.sql('UPDATE app_private.bank_transactions SET room_code=$2 WHERE id=$1',[t,room]);
    expect(await call(confirm(await get(a),proof(a,'09:32')))).toEqual({state:'linked'});
  }
});

it('khi nguồn có giây thì đúng phút vẫn chưa đủ, khi biết cả số nhận thì phải khớp cả số',async()=>{
  const a=await voucher(914014);
  const t=await n.tx(a.money,{at:day+'T18:06:15+07:00'});
  await n.sql("UPDATE app_private.bank_transactions SET precision_code='second' WHERE id=$1",[t]);
  await n.sql("UPDATE app_private.bank_receivers SET account_tag=decode($2,'hex') WHERE id=$1",
    [n.book.receiver,hash('MB:000001234567')]);
  try{
    const group=await get(a),valid=proof(a,'18:06:15');
    expect(group).toBeDefined();
    for(const invalid of [proof(a,'18:06'),proof(a,'18:06:14'),{...valid,accountTag:hash('MB:000009994567')}]){
      expect(await call(confirm(group,invalid))).toEqual({state:'review'});
    }
    expect(await call(confirm(group,valid))).toMatchObject({state:'linked'});
    expect((await n.detail(a.vid)).byBillTime).toEqual({day,slip:'18:06:15',bank:'18:06:15'});
  }finally{
    await n.sql('UPDATE app_private.bank_receivers SET account_tag=NULL WHERE id=$1',[n.book.receiver]);
  }
});

it('ảnh không còn cùng công ty sau khi tải thì từ chối ghi',async()=>{
  const a=await collection(914015);
  await n.tx(a.money);
  const group=await get(a);
  expect(group).toBeDefined();
  await n.sql("UPDATE app_private.storage_object_links SET organization_id=$2 WHERE object_name=$1",[a.file,CTY_KHAC]);
  expect(await get(a)).toBeUndefined();
  expect(await raw(confirm(group,proof(a,'09:32')))).toMatchObject({ma:'PT409'});
  expect((await n.detail(a.vid)).link).toBeNull();
});
