// PostgreSQL thật, dữ liệu tự tạo. Cùng vai và sổ với ca hồi quy thu và hoàn tiền.
import { describe, afterAll, beforeAll, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { mauVaCua, thanHamSong } from '../lib/than-ham-song.mjs';
import { CHU, CTY, GIU_A, GIU_AB, LAP, NGOAI, SO_A, SO_B, SO_SAP_CHOT, TOA, homNay, id, lenh, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';

vi.setConfig({ testTimeout: 30_000 });
const TIEN = 1_000_000;
const TEP = readdirSync('supabase/migrations').find(f => f.endsWith('_contract_receipt_foundation.sql'));
const migration = readFileSync('supabase/migrations/' + TEP,'utf8').replaceAll('\r','');
const patches = mauVaCua(migration);
const RPC = ['app_private.detach_carried_invoice_debt_v1', 'app_private.pin_invoice_collection_manifest_v2',
  'public.adjust_invoice_v2', 'app_private.allocate_finance_collection_components_v1',
  'public.cancel_income_voucher_v1', 'public.invoice_loss_action_v1',
  'public.record_invoice_collection_v5', 'public.reverse_invoice_collection_v5',
  'public.can_reverse_collection_v1', 'public.change_collection_tender_method_v1',
  'public.can_cancel_income_voucher_v1', 'public.invoice_collection_plan_v1',
  'app_private.assert_previous_debt_sources_v1', 'public.contract_collection_debts_v1', 'public.get_public_latest_invoice_by_contract',
  'app_private.hermes_vnd_text_v1','app_private.hermes_vn_date_text_v1','app_private.hermes_invoice_reason_v1',
  'app_private.profit_month_locked_v1','app_private.current_uid_v1'];
// Vai của mot-duong-thu-chi-nen: người thứ i trong công ty có thành viên id(1000+10i), vai id(1001+10i).
const [TV_AB, TV_A] = [1010, 1020].map(id), [VAI_AB, VAI_A] = [1011, 1021].map(id);
const PHONG = id(62);

let n;
beforeAll(async () => {
  n = await moNen({ goc: RPC, trigger: ['trg_payments_recompute_invoice','trg_settle_previous_debt',
    'finance_invoice_component_allocate_from_accounting','finance_invoice_component_sync_from_invoice',
    'finance_invoice_component_sync_from_items','meter_capture_invoice_items_consistent','guard_transfer_electric_item'] });
  // Nạp lại thân ngay trước migration để kiểm hai lượt vá thật.
  await n.datHam(patches.map(p => thanHamSong(p.ten,{ truoc: TEP }).sql).join('\n'));
  // Lần đầu phải phân tích cả các tham chiếu trong LANGUAGE sql trên nền chưa có bảng nhóm thu.
  // moNen dựng sẵn cả hai bảng rỗng và tắt kiểm thân hàm. Trả nền thử về đúng trạng thái cài mới.
  await n.pool.query('DROP TABLE IF EXISTS app_private.receipt_parts, app_private.contract_receipts');
  const absent = await n.pool.query("SELECT to_regclass('app_private.contract_receipts') AS receipts, to_regclass('app_private.receipt_parts') AS parts");
  expect(absent.rows[0]).toEqual({ receipts: null, parts: null });
  await n.pool.query(`BEGIN; SET LOCAL check_function_bodies=on;\n${migration}\n;\n${migration}\n;COMMIT;`);
  await n.batMotDuong(true);
  await gieo(`
    INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
      SELECT k,split_part(k,'.',1),split_part(k,'.',2),'MANAGE','TENANT',true,'{ORGANIZATION,AREA,BUILDING,CASHBOOK}','{}' FROM unnest(ARRAY['invoices.view','thu_tien.collect','thu_tien.view','thu_tien.undo','invoices.record_payment']) k ON CONFLICT DO NOTHING;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT '${CTY}',r,k,'ALLOW' FROM unnest(ARRAY['${VAI_AB}','${VAI_A}']::uuid[]) r, unnest(ARRAY['thu_tien.collect','thu_tien.view','invoices.record_payment']) k;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      VALUES('${CTY}','${VAI_AB}','invoices.view','ALLOW') ON CONFLICT DO NOTHING;
    INSERT INTO app_private.personal_cash_books(organization_id,membership_id,account_id) VALUES('${CTY}','${TV_A}','${SO_A}'),('${CTY}','${TV_AB}','${SO_B}');
    INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type) VALUES('${id(44)}','${CTY}','${CHU}','Thu tiền hoá đơn','income'),('${id(45)}','${CTY}','${CHU}','Tiền phòng','income');
    INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type,is_deposit)
      VALUES('${id(46)}','${CTY}','${CHU}','Tiền cọc','income',true),('${id(47)}','${CTY}','${CHU}','Tiền khách trả thừa','income',false);
    INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES('${PHONG}','${CTY}','${TOA}','Phòng thử',${TIEN},0) ON CONFLICT DO NOTHING;
    UPDATE public.buildings SET default_account_id_tk='${SO_A}' WHERE id='${TOA}';
    INSERT INTO app_private.server_feature_flags(feature_key,domain,risk_class,mode,reason,commit_sha,migration_sha256,maintenance_window_id,approval_reference)
      SELECT k,'invoice','MONEY','ON','thử','thu',repeat('a',64),'thu','thu' FROM unnest(ARRAY['invoice.collection.v5','invoice.collection.reverse.v5']) k
      ON CONFLICT (feature_key) DO UPDATE SET mode='ON',commit_sha='thu',migration_sha256=repeat('a',64),maintenance_window_id='thu',approval_reference='thu';`);
}, 180_000);
afterAll(async () => { await n?.dong(); }, 60_000);

/** Ghi thẳng dữ liệu mẫu, bỏ qua trigger và khoá ngoại sang phần không dựng. */
async function gieo(sql, p) { const c = await n.pool.connect(); try { await c.query('SET session_replication_role=replica'); await c.query(sql, p); } finally { await c.query('SET session_replication_role=origin'); c.release(); } }
const FLAG='thu_tien.no_o_to_cu.v1';
const bat = mode => gieo(`UPDATE app_private.server_feature_flags SET mode=$2,commit_sha='thu',
  migration_sha256=repeat('a',64),maintenance_window_id='thu',approval_reference='thu' WHERE feature_key=$1`, [FLAG,mode?'ON':'OFF']);
let next=0;
async function cap({ cu=1973000, moi=3967000, coc=0, thangCu='2026-11', thangMoi='2026-12' }={}) {
  const n = ++next;
  const [ct,a,b] = [6000+n,7000+n,8000+n].map(id);
  await gieo("INSERT INTO public.contracts(id,organization_id,user_id,room_id,public_code,signed_date,start_date,end_date,rent_price) VALUES($1,$2,$3,$4,$5,$6,$6,$7,$8)",
    [ct, CTY, LAP, PHONG, 'thu'+n, homNay(-70), homNay(300), TIEN]);
  for (const [hd,thang,tong,c] of [[a,thangCu,cu,coc],[b,thangMoi,moi,0]]) {
    await gieo(`INSERT INTO public.invoices(id,organization_id,user_id,contract_id,building_id,room_id,billing_month,issue_date,due_date,invoice_number,status,subtotal,total_amount,paid_amount,kind)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,'APPROVED',$10,$10,0,'MONTHLY')`, [hd,CTY,LAP,ct,TOA,PHONG,thang,homNay(-3),'HD-'+n+'-'+thang,tong]);
    await gieo("INSERT INTO public.invoice_items(invoice_id,organization_id,type,description,unit_price,quantity,coefficient,amount,sort_order,accounting_class) VALUES($1,$2,'RENT','tiền phòng thử',$3,1,1,$3,1,'REVENUE')", [hd, CTY, tong-c]);
    if (c) await gieo("INSERT INTO public.invoice_items(invoice_id,organization_id,type,description,unit_price,quantity,coefficient,amount,sort_order,accounting_class) VALUES($1,$2,'OTHER','Tiền cọc',$3,1,1,$3,2,'DEPOSIT')", [hd, CTY, c]);
  }
  return {ct,a,b};
}
const daThu = async (hd) => Number((await n.mot('SELECT paid_amount p FROM public.invoices WHERE id=$1', [hd])).p);
const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };
const cauDao = (dot) => ['SELECT public.reverse_invoice_collection_v5($1,$2,$3,$4) r', [dot, homNay(), 'thu nhầm phòng', maBam()]];
const cauDoi = (dong) => ["SELECT public.change_collection_tender_method_v1($1,'TK',$2,'khách chuyển khoản',$3) r", [dong, SO_A, maBam()]];
const thu=(hd,tien,{khoa=maBam(),paid=0,action='REJECT',phan={},nguoi=GIU_A,lamTron=false}={}) => n.bam(nguoi,
  ['SELECT public.record_invoice_collection_v5($1,$2,$3::jsonb,$4,$7,NULL,NULL,$5,$6) r',
   [hd,homNay(),JSON.stringify([{payment_method:'TM',gross_amount:tien,account_id:nguoi===GIU_AB?SO_B:SO_A,...phan}]),action,paid,khoa,lamTron]]);

it('mặc định tắt, thu như cũ trên chính tờ đã bấm', async () => {
  const {a,b}=await cap();
  const got=xong(await thu(b,2500000));
  expect(got.parts).toBeUndefined();
  expect([await daThu(a),await daThu(b)]).toEqual([0,2500000]);
});
it('bật, bấm ở tờ mới, trừ tờ cũ trước và gửi lại cùng mã', async () => {
  await bat(true);
  const {a,b}=await cap(), khoa=maBam();
  const got=xong(await thu(b,2500000,{khoa}));
  expect(got.parts, "Thiếu phân bổ theo hợp đồng").toBeDefined();
  expect(got.parts.map(p=>[p.invoice_id,p.applied_amount])).toEqual([[a,1973000],[b,527000]]);
  expect([got.invoice.id,got.remaining_contract,await daThu(a),await daThu(b)]).toEqual([b,3440000,1973000,527000]);
  expect(xong(await thu(b,2500000,{khoa}))).toEqual(got);
  const key=['SELECT public.contract_receipt_status_v1($1,$2) r',[b,khoa]];
  const recovered=xong(await n.bam(GIU_A,key));
  expect(recovered).toEqual({
    id:got.collection_id,organization_id:CTY,actor_id:GIU_A,idempotency_key:khoa,
    invoice_id:b,applied_amount:2500000,status:'ACTIVE',receipt_id:got.receipt_id,
    parts:[
      {invoice_id:a,collection_id:got.parts[0].collection_id,amount:1973000,voucher_ids:[got.tenders[0].voucher_id]},
      {invoice_id:b,collection_id:got.parts[1].collection_id,amount:527000,voucher_ids:[got.tenders[1].voucher_id]},
    ],
  });
  expect(xong(await n.bam(GIU_A,['SELECT public.contract_receipt_status_v1($1,$2) r',[a,khoa]]))).toBeNull();
  expect(xong(await n.bam(GIU_AB,key))).toBeNull();
  const same=['SELECT public.contract_receipt_status_v1($1,NULL,$2,$3) r',[b,homNay(),2500000]];
  expect(xong(await n.bam(GIU_A,same))).toEqual({duplicate:true});
  xong(await n.bam(GIU_A,cauDao(got.parts[1].collection_id)));
  expect([await daThu(a),await daThu(b)]).toEqual([0,0]);
  expect(xong(await n.bam(GIU_A,key))).toMatchObject({invoice_id:b,status:'REVERSED'});
  expect(xong(await n.bam(GIU_A,same))).toEqual({duplicate:false});
  const retry=xong(await thu(b,500000));
  expect(retry.receipt_id).not.toBe(got.receipt_id);
  expect([await daThu(a),await daThu(b)]).toEqual([500000,0]);
});

const dotVao = (dot) => n.mot('SELECT id dong,voucher_id ie FROM public.invoice_payment_tenders WHERE collection_id=$1',[dot]);
const dsThu = async(ct) => (await n.pool.query('SELECT invoice_id, outstanding FROM app_private.contract_collectible_v1($1,$2) ORDER BY billing_month',[CTY,ct])).rows.map(r => [r.invoice_id,Number(r.outstanding)]);
const batNguon = ({ct,a,b}, cu, sua=false) => n.pool.query('SELECT app_private.assert_previous_debt_sources_v1($1,$2,$3,$4::jsonb)',[CTY,ct,sua?b:null,JSON.stringify([{type:'invoice',id:a,amount:cu}])]);
const chenNguon = ({a,b},cu,moi) => gieo(`UPDATE public.invoices SET previous_debt=$2,previous_debt_sources=$3::jsonb,total_amount=$4 WHERE id=$1`,[b,cu,JSON.stringify([{type:'invoice',id:a,amount:cu}]),cu+moi]);

it('mất quyền thu thì không tra được biên nhận bằng chính khoá của mình',async()=>{
  await bat(true);
  const {b}=await cap(),khoa=maBam();
  const got=xong(await thu(b,2500000,{khoa}));
  const key=['SELECT public.contract_receipt_status_v1($1,$2) r',[b,khoa]];
  expect(xong(await n.bam(GIU_A,key)).receipt_id).toBe(got.receipt_id);
  const c=await n.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`DELETE FROM public.role_permissions WHERE role_id=$1 AND organization_id=$2
      AND permission_key IN ('thu_tien.collect','invoices.record_payment')`,[VAI_A,CTY]);
    await c.query("SELECT set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:GIU_A,role:'authenticated'})]);
    await c.query('SET LOCAL ROLE authenticated');
    const {rows}=await c.query(`SELECT public.can_do_on_building('thu_tien','collect',$3) can_collect,
       public.contract_receipt_status_v1($1,$2) receipt`,[b,khoa,TOA]);
    expect(rows[0]).toEqual({can_collect:false,receipt:null});
  } finally { await c.query('ROLLBACK');c.release(); }
});

it('tra biên nhận có tiền thối trả đúng số thực vào sổ của từng phần',async()=>{
  await bat(true);
  const soThoi=SO_SAP_CHOT;
  await gieo("UPDATE public.accounts SET is_virtual=true,name='Sổ thối' WHERE id=$1",[soThoi]);
  const {b}=await cap(),khoa=maBam(),truoc=await n.soDu(SO_B),thoi=await n.soDu(soThoi);
  const got=xong(await thu(b,6000000,{khoa,action:'REFUND',nguoi:GIU_AB,phan:{change_account_id:soThoi}}));
  expect([got.gross_amount,got.change_amount]).toEqual([6000000,60000]);
  const recovered=xong(await n.bam(GIU_AB,['SELECT public.contract_receipt_status_v1($1,$2) r',[b,khoa]]));
  expect(recovered.parts.map(p=>p.amount)).toEqual([1973000,3967000]);
  expect(recovered.parts.reduce((s,p)=>s+p.amount,0)).toBe(await n.soDu(SO_B)-truoc);
  expect(await n.soDu(soThoi)-thoi).toBe(60000);
  const {ie}=await dotVao(got.parts[1].collection_id);
  const action=xong(await n.bam(GIU_AB,lenh.thaoTac(ie))).find(x=>x.voucherId===ie);
  expect(action.cancel.effects.filter(x=>x.includes('sổ «'))).toEqual([
    'Trừ 5.940.000đ khỏi sổ «Sổ B».','Trừ 60.000đ khỏi sổ «Sổ thối».']);
  xong(await n.bam(GIU_AB,lenh.huy(ie)));
  expect([await n.soDu(SO_B),await n.soDu(soThoi)]).toEqual([truoc,thoi]);
});

it('xem huỷ từ bất kỳ phần nào cũng ghi đúng một dòng cho mỗi sổ thực nhận',async()=>{
  await bat(true);
  const {b}=await cap(),truocA=await n.soDu(SO_A),truocB=await n.soDu(SO_B);
  const got=xong(await n.bam(GIU_AB,[
    "SELECT public.record_invoice_collection_v5($1,$2,$3::jsonb,'REJECT',false,NULL,NULL,0,$4) r",
    [b,homNay(),JSON.stringify([{payment_method:'TM',gross_amount:2000000,account_id:SO_B},
                               {payment_method:'TK',gross_amount:500000,account_id:SO_A}]),maBam()]]));
  expect([await n.soDu(SO_A)-truocA,await n.soDu(SO_B)-truocB]).toEqual([500000,2000000]);
  expect(got.tenders).toHaveLength(3);
  for(const {voucher_id:ie} of got.tenders){
    const action=xong(await n.bam(GIU_AB,lenh.thaoTac(ie))).find(x=>x.voucherId===ie);
    expect(action.cancel.effects.filter(x=>x.includes('khỏi sổ'))).toEqual([
      'Trừ 500.000đ khỏi sổ «Sổ A».','Trừ 2.000.000đ khỏi sổ «Sổ B».']);
  }
  xong(await n.bam(GIU_AB,lenh.huy(got.tenders[2].voucher_id)));
  expect([await n.soDu(SO_A),await n.soDu(SO_B)]).toEqual([truocA,truocB]);
});

it('sổ nhận đúng bằng số giao, cấm đổi một phần, huỷ từ Thu chi cả sau khi tắt', async()=>{
  await bat(true);
  const {a,b}=await cap(), truoc=await n.soDu(SO_A);
  const r=xong(await thu(b,2500000));
  const {dong,ie}=await dotVao(r.parts[0].collection_id);
  expect(await n.soDu(SO_A)-truoc).toBe(2500000);
  expect((await n.bam(GIU_A,cauDoi(dong))).ma).toBe('PT409');
  await bat(false);
  const action=xong(await n.bam(GIU_A,lenh.thaoTac(ie))).find(x=>x.voucherId===ie);
  expect(action.cancel.effects.join(' ')).toContain('Huỷ là huỷ cả lần thu này, gồm tháng 11/2026, tháng 12/2026');
  expect(action.cancel.effects.filter(x=>x.includes('khỏi sổ'))).toEqual(['Trừ 2.500.000đ khỏi sổ «Sổ A».']);
  expect((await n.bam(GIU_AB,lenh.huy(ie))).ma).toBe('42501');
  xong(await n.bam(GIU_A,lenh.huy(ie)));
  expect([await daThu(a),await daThu(b),await n.soDu(SO_A)-truoc]).toEqual([0,0,0]);
  expect((await n.bam(GIU_A,cauDao(r.parts[1].collection_id))).ma).toBe('23505');
});
it.each([[1000000,1000000,0,0],[5940000,1973000,3967000,0],[6000000,1973000,3967000,60000]])(
 'thu %i, chỉ giữ tiền dư sau tờ cuối', async(tien,cu,moi,du)=>{
   await bat(true);
   const {a,b}=await cap();
   const got=xong(await thu(b,tien,{action:'CREDIT'}));
   expect([await daThu(a),await daThu(b),got.credit_amount,got.invoice.id]).toEqual([cu,moi,du,b]);
   expect(got.parts.reduce((s,p)=>s+p.gross_amount,0)).toBe(tien);
 });
it('hai máy cùng kế hoạch chỉ trừ đúng một lần, không trừ nhầm tháng mới',async()=>{
  await bat(true);
  const {a,b}=await cap(),phan={contract_plan:[[a,1973000,0,1973000],[b,3967000,0,3967000]]};
  const ca = await Promise.all([thu(b,1973000,{phan}),thu(b,1973000,{phan,nguoi:GIU_AB})]);
  expect(ca.map(r=>r.ma??'ok').sort()).toEqual(['PT409','ok']);
  expect([await daThu(a),await daThu(b)]).toEqual([1973000,0]);
});
it('web gửi kế hoạch phải xác nhận thu trùng, web cũ tự chia',async()=>{
  await bat(true);
  const {a,b}=await cap();
  xong(await thu(b,500000));
  const phan={contract_plan:[[a,1973000,500000,1473000],[b,3967000,0,3967000]]};
  expect((await thu(b,500000,{phan})).ma).toBe('PT409');
  xong(await thu(b,500000,{phan:{...phan,duplicate_confirmed:true}}));
  xong(await thu(b,500000));
  expect([await daThu(a),await daThu(b)]).toEqual([1500000,0]);
});
it('hai màn cùng từ chối khi có lần thu sau, chưa có dòng nào bị lùi',async()=>{
  await bat(true);
  const {a,b}=await cap();
  const lanA=xong(await thu(a,2500000)),dot=lanA.collection_id;
  const lanB=xong(await thu(b,TIEN,{paid:527000}));
  const {ie}=await dotVao(dot),moi=await dotVao(lanB.collection_id);
  const lich=xong(await n.bam(GIU_A,['SELECT to_jsonb(x) r FROM public.can_reverse_collection_v1(ARRAY[$1]::uuid[]) x',[dot]]));
  const so=xong(await n.bam(GIU_A,['SELECT to_jsonb(x) r FROM public.can_cancel_income_voucher_v1(ARRAY[$1]::uuid[]) x',[ie]]));
  expect(lich.reason_code).toBe('NOT_LIFO');
  expect(so.reason_code).toBe('LIFO_ORDER');
  expect(so.blocking_voucher_code).toBe((await n.mot('SELECT code FROM public.income_expenses WHERE id=$1',[moi.ie])).code);
  expect((await n.bam(GIU_A,cauDao(dot))).ma).toBe('PT409');
  expect([await daThu(a),await daThu(b)]).toEqual([1973000,1527000]);
});
it('tờ gánh nợ là nơi thu duy nhất, huỷ nó trả số nợ về tờ cũ',async()=>{
  await bat(true);
  const p=await cap();
  await chenNguon(p,1973000,3967000);
  expect(await dsThu(p.ct)).toEqual([[p.b,5940000]]);
  await n.pool.query("UPDATE public.invoices SET status='CANCELLED' WHERE id=$1",[p.b]);
  expect(await dsThu(p.ct)).toEqual([[p.a,1973000]]);
});

it('chặn nguồn cọc mới cả khi tắt, vẫn cho sửa tờ đã lưu, chặn mọi nợ mới khi bật',async()=>{
  await bat(false);
  const p=await cap({cu:4284000,moi:4000000,coc:2800000});
  await expect(batNguon(p,4284000)).rejects.toMatchObject({code:'22023',hint:'job_rule:invoice_deposit_due',message:expect.stringContaining('Tải lại trang')});
  await chenNguon(p,4284000,4000000);
  await batNguon(p,4284000,true);
  const thuong=await cap();
  await batNguon(thuong,1973000);
  await bat(true);
  await n.pool.query("UPDATE public.invoices SET previous_debt=previous_debt,notes='ghi chú mới' WHERE id=$1",[p.b]);
  await expect(n.pool.query('UPDATE public.invoices SET previous_debt=previous_debt+1 WHERE id=$1',[p.b])).rejects.toMatchObject({code:'PT409'});
  await expect(n.pool.query('UPDATE public.invoices SET previous_debt_sources=$2::jsonb WHERE id=$1',[p.b,JSON.stringify([{type:'invoice',id:thuong.a,amount:1}])])).rejects.toMatchObject({code:'PT409'});
  await n.pool.query("UPDATE public.invoices SET previous_debt=0,previous_debt_sources='[]',total_amount=4000000 WHERE id=$1",[p.b]);
});
it('tổng cọc 2 triệu, 400 nghìn cọc từ nguồn cũ, trừ dòng ngoài kết quả kinh doanh sau cùng',async()=>{
  const {a}=await cap({cu:5000000,coc:2000000});
  await gieo('UPDATE public.invoices SET previous_debt_sources=$2::jsonb WHERE id=$1',[a,JSON.stringify([{type:'deposit',amount:400000}])]);
  const con=async (x) => Number((await n.mot('SELECT app_private.invoice_deposit_outstanding_v1($1,$2) y',[a,x])).y);
  expect([await con(3000000),await con(1750000)]).toEqual([2400000,1750000]);
  await gieo("INSERT INTO public.invoice_items(invoice_id,organization_id,type,description,unit_price,quantity,coefficient,amount,sort_order,accounting_class) VALUES($1,$2,'OTHER','Nội bộ',350000,1,1,350000,3,'NON_PNL')",[a,CTY]);
  expect([await con(1750000),await con(300000),await con(0)]).toEqual([1400000,0,0]);
});
it('khách trả 2 triệu vào tờ gồm phòng và cọc, phần cọc còn lại đúng 2.284.000',async()=>{
  await bat(true);
  const {a,b,ct}=await cap({cu:4284000,moi:4000000,coc:2800000});
  const got=xong(await thu(b,2000000));
  expect(got.parts.map(p=>p.invoice_id)).toEqual([a]);
  expect([got.tenders[0].revenue_amount,got.tenders[0].deposit_amount]).toEqual([1484000,516000]);
  expect(await dsThu(ct)).toEqual([[a,2284000],[b,4000000]]);
  expect(Number((await n.mot('SELECT deposit_remaining y FROM app_private.contract_collectible_v1($1,$2) WHERE invoice_id=$3',[CTY,ct,a])).y)).toBe(2284000);
  xong(await thu(b,2284000));
  expect(await dsThu(ct)).toEqual([[b,4000000]]);
});

it('thu đủ hai tờ có cọc, hoàn tác trả đúng hai số nợ và cọc tính từ phiếu',async()=>{
  await bat(true);
  const {a,b,ct}=await cap({cu:4284000,moi:4000000,coc:2800000});
  const coc=async()=>Number((await n.mot('SELECT public.contract_deposit_paid_derived($1) c',[ct])).c);
  const got=xong(await thu(b,8284000));
  expect(got.tenders.reduce((s,t)=>s+t.revenue_amount,0)).toBe(5484000);
  expect(got.tenders.reduce((s,t)=>s+t.deposit_amount,0)).toBe(2800000);
  expect(await coc()).toBe(2800000);
  xong(await n.bam(GIU_A,cauDao(got.parts[0].collection_id)));
  expect(await coc()).toBe(0);
  expect(await dsThu(ct)).toEqual([[a,4284000],[b,4000000]]);
});

it('kế hoạch bot trả đúng phần từng tờ và tiền còn lại',async()=>{
  const plan=[{invoice_id:id(91),billing_month:'2026-11',outstanding:1973000},
    {invoice_id:id(92),billing_month:'2026-12',outstanding:3967000}];
  const got=await n.mot('SELECT public.invoice_collection_plan_core_v1($1::jsonb) r',[JSON.stringify({
    remaining:5940000,lines:[{method:'TK',amount:2500000}],hasContract:true,contractPlan:plan,
  })]);
  expect(got.r.parts).toEqual([{invoice_id:id(91),billing_month:'2026-11',applied_amount:1973000,remaining_amount:0},
    {invoice_id:id(92),billing_month:'2026-12',applied_amount:527000,remaining_amount:3440000}]);
  expect(got.r.shortage).toBe(3440000);
});
it('không cấp quyền gọi lõi ghi qua nhóm và người ngoài không đọc được cờ của công ty',async()=>{
  const q=await n.mot(`SELECT has_function_privilege('authenticated','app_private.collect_contract_v1'::regproc,'EXECUTE') can_write,
    has_function_privilege('anon','public.contract_collection_debts_v1'::regproc,'EXECUTE') can_view`);
  expect([q.can_write,q.can_view]).toEqual([false,false]);
  const {ct}=await cap();
  expect(xong(await n.bam(NGOAI,['SELECT count(*)::int r FROM public.get_contract_collection_flags_v1() f WHERE f.organization_id=$1',[CTY]]))).toBe(0);
  expect(xong(await n.bam(NGOAI,['SELECT count(*)::int r FROM public.contract_collection_debts_v1(ARRAY[$1]::uuid[])',[ct]]))).toBe(0);
});

it('payload khách chỉ lấy tháng và tiền, tắt thì giữ nguyên hợp đồng trả về cũ',async()=>{
  const {ct,b}=await cap({cu:4284000,moi:4000000,coc:2800000});
  const link=async()=> (await n.mot('SELECT public.get_public_latest_invoice_by_contract($1) r',[ct])).r;
  await bat(false);
  const cu=await link();
  expect(cu.prior_debts).toBeUndefined();
  await bat(true);
  xong(await thu(b,2000000));
  const moi=await link();
  expect(moi.prior_debts).toEqual([{billing_month:'2026-11',outstanding:2284000,deposit_remaining:2284000}]);
  expect([moi.prior_outstanding,moi.prior_deposit_remaining]).toEqual([2284000,2284000]);
  expect(moi.invoice).toEqual(cu.invoice);
});
it('tờ mới bị từ chối thì tờ cũ và sổ quỹ cũng không đổi',async()=>{
  const {a,b}=await cap(),truoc=await n.soDu(SO_A);
  await bat(true);
  await n.pool.query(`CREATE OR REPLACE FUNCTION public.fixture_stop_collection() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.invoice_id='${b}' THEN RAISE EXCEPTION 'sổ đã chốt' USING ERRCODE='55000'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER fixture_stop_collection BEFORE INSERT ON public.invoice_payment_collections FOR EACH ROW EXECUTE FUNCTION public.fixture_stop_collection()`);
  try {
    expect((await thu(a,2500000)).ma).toBe('55000');
    expect([await daThu(a),await daThu(b),await n.soDu(SO_A)-truoc]).toEqual([0,0,0]);
  } finally {
    await n.pool.query('DROP TRIGGER fixture_stop_collection ON public.invoice_payment_collections; DROP FUNCTION public.fixture_stop_collection()');
  }
});

it('RPC xem trước so đúng phần chia và tiền còn lại với lệnh V5 thực',async()=>{
  await bat(true);
  const {a,b}=await cap();
  const cli=await n.pool.connect();
  let plan;
  try {
    await cli.query('BEGIN');
    await cli.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({sub:GIU_A,role:'authenticated'})]);
    const {rows}=await cli.query('SELECT public.invoice_collection_plan_v1($1,$2,$3) r',[b,JSON.stringify([{method:'TM',amount:2500000}]),JSON.stringify({collectorUserId:GIU_A})]);
    plan=rows[0].r;
  } finally { await cli.query('ROLLBACK'); cli.release(); }
  expect(plan.blockers).toEqual([]);
  const got=xong(await thu(b,2500000));
  expect(plan.parts.map(p=>p.invoice_id)).toEqual([a,b]);
  expect(got.parts).toMatchObject(plan.parts);
  expect([plan.after.remaining,plan.after.paid]).toEqual([got.remaining_contract,got.invoice.paid_amount]);
});

it('đã chuyển nợ thì thu một lần trên tờ gánh, huỷ phải tính lại tờ nguồn',async()=>{
  await bat(true);
  const p=await cap();
  await chenNguon(p,1973000,3967000);
  const r=xong(await thu(p.a,5940000));
  expect(r.parts.map(x=>[x.invoice_id,x.applied_amount])).toEqual([[p.b,5940000]]);
  expect([await daThu(p.a),await daThu(p.b)]).toEqual([1973000,5940000]);
  expect(await dsThu(p.ct)).toEqual([]);
  xong(await n.bam(GIU_A,cauDao(r.collection_id)));
  expect([await daThu(p.a),await daThu(p.b)]).toEqual([0,0]);
  expect(await dsThu(p.ct)).toEqual([[p.b,5940000]]);
});

it.each([1,2,3])('Hermes v%i xem trước rồi ghi khớp cả hai tờ',async (version)=>{
  await bat(true);
  const {a,b}=await cap();
  const cli=await n.pool.connect();
  try {
    await cli.query('BEGIN');
    await cli.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({sub:GIU_A,role:'authenticated'})]);
    // Giả lập riêng phiên kết nối và biên nhận bot trong giao dịch thử.
    await cli.query(`
      CREATE TABLE IF NOT EXISTS app_private.hermes_action_receipts(organization_id uuid, user_id uuid, request_id uuid);
      CREATE OR REPLACE FUNCTION app_private.hermes_action_guard_v1(p_binding jsonb,p_action text) RETURNS jsonb
        LANGUAGE sql AS $$ SELECT jsonb_build_object('organizationId','${CTY}','buildingIds',jsonb_build_array('${TOA}')) $$;
      CREATE OR REPLACE FUNCTION app_private.hermes_action_receipt_begin_v1(p_binding jsonb,p_action text,p_request_id uuid,p_input jsonb)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"state":"new"}'::jsonb $$;
      CREATE OR REPLACE FUNCTION app_private.hermes_action_receipt_finish_v1(p_binding jsonb,p_action text,p_request_id uuid,p_outcome jsonb,
        p_sqlstate text DEFAULT NULL,p_message text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$ SELECT $4 $$;
    `);
    const ask=async (phase,preview)=>{
      const picked={buildingId:TOA,buildingName:'Nhà A',method:'TK',accountId:SO_A,items:[{invoiceId:b,roomId:PHONG,roomName:'Phòng thử'}]};
      const {rows}=await cli.query(`SELECT app_private.hermes_invoice_action_step_v${version}
        ('{}','invoice.collect',$1,$2,$3,$4,$5,$6) r`,[phase,id(9100+version),
        JSON.stringify({method:'TK',amount:2500000}),preview?.resolved??null,preview?.basis??null,{status:'resolved',resolved:picked}]);
      return rows[0].r;
    };
    const preview=await ask('preview');
    expect(preview).toMatchObject({kind:'preview'});
    expect(preview.preview.items[0].text).toContain('2026-11');
    expect(preview.preview.items[0].remainingAfter).toBe('3440000');
    const paid=async()=> (await cli.query('SELECT paid_amount::int n FROM public.invoices WHERE id IN ($1,$2) ORDER BY billing_month',[a,b])).rows.map(x=>x.n);
    expect(await paid()).toEqual([0,0]);
    const done=await ask('apply',preview);
    expect(done).toMatchObject({kind:'applied'});
    expect(done.result.invoices[0].remainingAfter).toBe('3440000');
    expect(done.result.invoices[0].text).toContain('2026-12');
    expect(await paid()).toEqual([1973000,527000]);
  } finally { await cli.query('ROLLBACK'); cli.release(); }
});

it('tổng âm không chặn thu phần nợ dương của hợp đồng',async()=>{
  await bat(true);
  const {ct,a,b}=await cap();
  await gieo('UPDATE public.invoices SET total_amount=-300000 WHERE id=$1',[a]);
  expect(await dsThu(ct)).toEqual([[b,3967000]]);
  const r=xong(await thu(b,TIEN));
  expect(r.parts.map(x=>x.invoice_id)).toEqual([b]);
  expect([await daThu(a),await daThu(b)]).toEqual([0,TIEN]);
});

it('bỏ nợ đã duyệt không thu hồi, kể cả khi trạng thái tờ chưa chuyển thành huỷ',async()=>{
  await bat(true);
  const {ct,a,b}=await cap({cu:500000});
  await gieo(`INSERT INTO app_private.invoice_loss_requests(
    id,organization_id,building_id,invoice_id,room_id,contract_id,building_name,room_name,invoice_number,billing_month,
    amount,paid,revision,reason,evidence,requested_by,requested_name,status,reviewed_by,reviewed_at)
    SELECT gen_random_uuid(),organization_id,building_id,id,room_id,contract_id,'Toà thử','Phòng thử',invoice_number,billing_month,
      total_amount,paid_amount,adjustment_revision,'Đã liên hệ','Đã nhắc',$2,'Người thử','APPROVED',$3,now()
    FROM public.invoices WHERE id=$1`,[a,GIU_AB,CHU]);
  expect(await dsThu(ct)).toEqual([[b,3967000]]);
  expect(xong(await thu(b,TIEN)).parts.map(x=>x.invoice_id)).toEqual([b]);
  expect([await daThu(a),await daThu(b)]).toEqual([0,TIEN]);
});

it('số đã thu trên tờ mới vẫn đúng nhưng kế hoạch tờ cũ đã đổi thì từ chối cả lần',async()=>{
  await bat(true);
  const {a,b}=await cap(), phan={contract_plan:[[a,1973000,0,1973000],[b,3967000,0,3967000]]};
  xong(await thu(a,500000));
  const truoc=await n.soDu(SO_A);
  expect(await thu(b,TIEN,{phan,paid:0})).toMatchObject({ma:'PT409',loi:'Công nợ vừa đổi, tải lại.'});
  expect([await daThu(a),await daThu(b),await n.soDu(SO_A)]).toEqual([500000,0,truoc]);
});

it('quyền xem thu tiền ở một toà không để lộ nợ của toà khác cùng công ty',async()=>{
  await bat(true);
  const {ct}=await cap(), c=await n.pool.connect(), toa=id(201),pv=id(202);
  try {
    await c.query('BEGIN');
    await c.query("INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward) VALUES($1,$2,$3,'Toà thứ hai','-','-','-')",[toa,CTY,CHU]);
    await c.query("INSERT INTO public.authorization_scopes(id,organization_id,scope_type,building_id) VALUES($1,$2,'BUILDING',$3)",[pv,CTY,toa]);
    await c.query('UPDATE public.role_binding_scopes SET scope_id=$1 WHERE role_binding_id=$2',[pv,id(1012)]);
    await c.query("SELECT set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:GIU_AB,role:'authenticated'})]);
    await c.query('SET LOCAL ROLE authenticated');
    const res=await c.query(`SELECT public.can_do_on_building('thu_tien','view',$1) allowed,
      public.can_do_on_building('thu_tien','view',$2) denied,
      (SELECT count(*)::int FROM public.contract_collection_debts_v1(ARRAY[$3]::uuid[])) shown`,[toa,TOA,ct]);
    expect(res.rows[0]).toEqual({allowed:true,denied:false,shown:0});
  } finally {await c.query('ROLLBACK');c.release();}
  expect(xong(await n.bam(GIU_AB,['SELECT count(*)::int r FROM public.contract_collection_debts_v1(ARRAY[$1]::uuid[])',[ct]]))).toBe(2);
});

it('nhân viên cùng toà không được huỷ lần thu của người khác từ bất kỳ phần nào',async()=>{
  await bat(true);
  const {a,b}=await cap(),truoc=await n.soDu(SO_A);
  const r=xong(await thu(b,2500000));
  for(const part of r.parts){
    const dot=part.collection_id;
    const {ie}=await dotVao(dot);
    expect(xong(await n.bam(GIU_AB,['SELECT to_jsonb(x) r FROM public.can_cancel_income_voucher_v1(ARRAY[$1]::uuid[]) x',[ie]])))
      .toMatchObject({eligible:false,reason_code:'NOT_OWNER'});
    expect(xong(await n.bam(GIU_AB,['SELECT to_jsonb(x) r FROM public.can_reverse_collection_v1(ARRAY[$1]::uuid[]) x',[dot]])))
      .toMatchObject({mode:'BLOCKED',reason_code:'NOT_COLLECTOR'});
    expect((await n.bam(GIU_AB,cauDao(dot))).ma).toBe('42501');
  }
  expect([await daThu(a),await daThu(b),await n.soDu(SO_A)-truoc]).toEqual([1973000,527000,2500000]);
});

it('người lập tờ đầu không được huỷ nhóm của người thu khác khi hai tờ khác người lập',async()=>{
  await bat(true);
  const {a,b}=await cap(), truoc=await n.soDu(SO_B);
  await gieo('UPDATE public.invoices SET user_id=$1 WHERE id=$2',[GIU_A,b]);
  const r=xong(await thu(b,2500000,{nguoi:GIU_AB}));
  expect(r.parts.map(part=>part.invoice_id)).toEqual([a,b]);
  const {ie}=await dotVao(r.parts[0].collection_id);
  expect(xong(await n.bam(LAP,['SELECT to_jsonb(x) r FROM public.can_cancel_income_voucher_v1(ARRAY[$1]::uuid[]) x',[ie]])))
    .toMatchObject({eligible:false,reason_code:'NOT_OWNER'});
  expect((await n.bam(LAP,["SELECT to_jsonb(public.cancel_income_voucher_v1($1,'Thu nhầm')) r",[ie]])).ma).toBe('42501');
  expect([await daThu(a),await daThu(b),await n.soDu(SO_B)-truoc]).toEqual([1973000,527000,2500000]);
});

it('bật làm tròn nhưng còn 500 đồng tiền cọc thì giữ nguyên nợ cọc',async()=>{
  await bat(true);
  const {ct,a,b}=await cap({cu:TIEN,coc:500000});
  await gieo("UPDATE public.invoices SET status='CANCELLED' WHERE id=$1",[b]);
  const r=xong(await thu(a,999500,{lamTron:true}));
  expect([r.rounding_amount,r.remaining_contract,await daThu(a)]).toEqual([0,500,999500]);
  expect(await dsThu(ct)).toEqual([[a,500]]);
  expect(Number((await n.mot('SELECT deposit_remaining d FROM app_private.contract_collectible_v1($1,$2)',[CTY,ct])).d)).toBe(500);
});

const hoiDao=(dot)=>n.bam(GIU_A,['SELECT to_jsonb(x) r FROM public.can_reverse_collection_v1(ARRAY[$1]::uuid[]) x',[dot]]).then(xong);
const hoiHuy=(ie)=>n.bam(GIU_A,['SELECT to_jsonb(x) r FROM public.can_cancel_income_voucher_v1(ARRAY[$1]::uuid[]) x',[ie]]).then(xong);
const huyPhieu=(ie)=>n.bam(GIU_A,["SELECT to_jsonb(public.cancel_income_voucher_v1($1,'thu nhầm phòng')) r",[ie]]).then(xong);

it.each([true,false])('tờ sau chỉ gánh một phần nợ, huỷ thẳng từ phiếu T11 lùi cả nhóm khi công tắc %s',async(batKhiHuy)=>{
  await bat(true);
  const p=await cap(),truoc=await n.soDu(SO_A);
  await chenNguon(p,TIEN,3967000);
  const r=xong(await thu(p.b,5940000));
  expect(r.parts.map(x=>[x.invoice_id,x.applied_amount])).toEqual([[p.a,973000],[p.b,4967000]]);
  const {ie}=await dotVao(r.parts[0].collection_id);
  await bat(batKhiHuy);
  expect(await hoiHuy(ie)).toMatchObject({eligible:true,reason_code:null});
  await huyPhieu(ie);
  expect([await daThu(p.a),await daThu(p.b),await n.soDu(SO_A)]).toEqual([0,0,truoc]);
});

it('lần thu lẻ kiểu cũ không bị chặn nhầm khi tờ mới đã thu phần nợ gánh',async()=>{
  await bat(false);
  const p=await cap(),dot=xong(await thu(p.a,500000)).collection_id;
  const {ie}=await dotVao(dot);
  await chenNguon(p,1473000,3967000);
  xong(await thu(p.b,5440000));
  expect((await hoiDao(dot)).reason_code).toBe('NOT_LIFO');
  expect((await hoiHuy(ie)).reason_code).toBe('LIFO_ORDER');
  await bat(true);
  expect(await hoiDao(dot)).toMatchObject({mode:'IN_PLACE_CANCEL',reason_code:null});
  expect(await hoiHuy(ie)).toMatchObject({eligible:true,reason_code:null});
  await huyPhieu(ie);
  expect([await daThu(p.a),await daThu(p.b)]).toEqual([1473000,5440000]);
});

it('khi chờ khoá hợp đồng để huỷ, không giữ trước khoá đợt thu hay hoá đơn',async()=>{
  await bat(true);
  const {a,b,ct}=await cap(),r=xong(await thu(b,2500000));
  const dot=r.parts[1].collection_id,{ie}=await dotVao(dot);
  const contract=await n.pool.connect(),cash=await n.pool.connect();
  let pending;
  try {
    await contract.query('BEGIN');
    await contract.query('SELECT id FROM public.contracts WHERE id=$1 FOR UPDATE',[ct]);
    pending=await n.guiRoiCho(cash,GIU_A,lenh.huy(ie));
    // Lúc lệnh huỷ đã thực sự chờ, cả hai dòng này vẫn phải lấy khoá được.
    expect((await contract.query('SELECT id FROM public.invoice_payment_collections WHERE id=$1 FOR UPDATE NOWAIT',[dot])).rowCount).toBe(1);
    expect((await contract.query('SELECT id FROM public.invoices WHERE id=$1 FOR UPDATE NOWAIT',[b])).rowCount).toBe(1);
  } finally {
    await contract.query('ROLLBACK');
    if (pending) pending=await pending.ketQua;
    contract.release();cash.release();
  }
  xong(pending);
  expect([await daThu(a),await daThu(b)]).toEqual([0,0]);
});

it('hai kết nối đề nghị không thu hồi và huỷ từ Thu chi cùng đi qua khoá công ty',async()=>{
  await bat(true);
  const {a,b}=await cap(),r=xong(await thu(b,2500000));
  const {ie}=await dotVao(r.parts[1].collection_id);
  const loss=[`SELECT public.invoice_loss_action_v1($1,$2,gen_random_uuid(),'REQUEST',3440000,
    'Đã nhắc thanh toán','Không liên lạc được') r`,[CTY,b]];
  const [request,cancel]=await n.cungLuc(['SELECT id FROM public.organizations WHERE id=$1 FOR UPDATE',[CTY]],
    [[GIU_AB,loss],[GIU_A,lenh.huy(ie)]]);
  expect([request.ma,cancel.ma]).not.toContain('40P01');
  expect(xong(request)).toMatchObject({status:'PENDING'});
  xong(cancel);
  expect([await daThu(a),await daThu(b)]).toEqual([0,0]);
});

describe('gỡ nợ đã chép', () => {
  const file = readdirSync('supabase/migrations').find(f => f.endsWith('_restore_debt_to_source_invoice.sql'));
  const body = readFileSync('supabase/migrations/' + file, 'utf8').replaceAll('\r', '');
  beforeAll(async () => {
    // moNen dựng sẵn thân cuối. Trả về đúng nền sau 140605 và 141739 để thử cả hai lượt vá.
    await n.datHam(mauVaCua(body).map(p=>thanHamSong(p.ten,{truoc:file}).sql).join('\n'));
    await n.pool.query(body);
    await n.pool.query(body);
    await gieo(`INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
      VALUES('invoices.edit','invoices','edit','MANAGE','TENANT',true,'{ORGANIZATION,AREA,BUILDING,CASHBOOK}','{}') ON CONFLICT DO NOTHING;
      INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      VALUES('${CTY}','${id(1001)}','invoices.edit','ALLOW') ON CONFLICT DO NOTHING`);
    await gieo("UPDATE public.organization_memberships SET activated_at='2020-01-01' WHERE organization_id=$1 AND user_id=$2",[CTY,CHU]);
    await n.pool.query(`CREATE OR REPLACE TRIGGER pin_invoice_collection_manifest_v2
      BEFORE INSERT OR UPDATE ON public.invoice_payment_collections
      FOR EACH ROW EXECUTE FUNCTION app_private.pin_invoice_collection_manifest_v2()`);
  });
  const go = async (apply=false, inv=null, checked=null, pool=n.pool) =>
    (await pool.query('SELECT app_private.detach_carried_invoice_debt_v1($1,$2,$3,$4) r', [CTY,apply,inv,checked])).rows[0].r;
  const xem = async id => n.mot(`SELECT total_amount::int tong, previous_debt::int no, paid_amount::int thu,
    previous_debt_sources nguon,status,adjustment_revision::int phien,adjustment_review_status duyet
    FROM public.invoices WHERE id=$1`,[id]);
  const chiTiet = (r,id) => r.rows.find(t => t.invoice_id===id);
  const thuVaHuy = async (id,ct,amount,paid=0) => {
    await bat(true);
    const cu=await dsThu(ct),so=await n.soDu(SO_A);
    const got=xong(await thu(id,amount,{paid}));
    expect(await n.soDu(SO_A)-so).toBe(amount);
    xong(await n.bam(GIU_A,cauDao(got.collection_id)));
    expect(await dsThu(ct)).toEqual(cu);
    expect(await n.soDu(SO_A)).toBe(so);
    return got;
  };
  const dungCap = async (cu=1623000,moi=3979000) => {
    await bat(false);
    const p=await cap({cu,moi});
    await chenNguon(p,cu,moi);
    return p;
  };

  it('xem trước chỉ đọc, gỡ bằng phiên bản mới, thu đủ rồi huỷ cả hai lượt không sửa phiếu cũ',async()=>{
    const {a,b,ct}=await dungCap();
    const old=xong(await thu(b,2199000));
    const snapshot=await xem(b), so=await n.soDu(SO_A);
    const cli=await n.pool.connect();
    try {
      await cli.query('BEGIN READ ONLY');
      expect(chiTiet(await go(false,null,null,cli),b)).toMatchObject({detach:1623000,after_total:3979000,before_contract:3403000});
    } finally { await cli.query('ROLLBACK');cli.release(); }
    expect(await xem(b)).toEqual(snapshot);
    const result=await go(true);
    expect(chiTiet(result,b).review).toEqual([]);
    expect(await xem(b)).toMatchObject({tong:3979000,no:0,nguon:[],thu:2199000,phien:1,duyet:'PENDING'});
    expect(await n.mot(`SELECT s.previous_debt::int debt,s.total_amount::int total,a.adjusted_by,
      a.delta::int delta,app_private.invoice_component_manifest_matches_v1(s.invoice_id) matches
      FROM app_private.invoice_debt_detach_snapshots s JOIN public.invoice_adjustments a ON a.invoice_id=s.invoice_id
      WHERE s.run_id=$1 AND s.invoice_id=$2`,[result.run_id,b]))
      .toMatchObject({debt:1623000,total:5602000,adjusted_by:CHU,delta:-1623000,matches:true});
    expect(await n.soDu(SO_A)).toBe(so);
    expect(chiTiet(await go(true),b)).toBeUndefined();
    const next=await thuVaHuy(b,ct,3403000,2199000);
    expect(next.parts.map(t=>t.applied_amount)).toEqual([1623000,1780000]);
    xong(await n.bam(GIU_A,cauDao(old.collection_id)));
    expect(await dsThu(ct)).toEqual([[a,1623000],[b,3979000]]);
    expect(await n.soDu(SO_A)-so).toBe(-2199000);
  });

  it('ba kỳ gỡ từ tờ mới nhất, giữ tổng đã làm tròn và huỷ lần thu mới',async()=>{
    const {ct,a,b}=await dungCap(710000,1810000);
    const {b:c}=await cap({moi:3250000});
    await gieo("UPDATE public.invoices SET contract_id=$2,billing_month='2027-01',subtotal=subtotal+300 WHERE id=$1",[c,ct]);
    await chenNguon({a:b,b:c},2520000,3250000);
    const r=await go(true);
    expect(r.rows.filter(x=>x.contract_id===ct).map(x=>x.invoice_id)).toEqual([c,b]);
    expect(await dsThu(ct)).toEqual([[a,710000],[b,1810000],[c,3250000]]);
    await thuVaHuy(c,ct,4090000);
  });

  it.each(['DRAFT','PENDING_APPROVAL'])('giữ %s, bỏ đúng phần nguồn và không lập điều chỉnh',async status=>{
    const {ct,a,b}=await dungCap();
    await gieo('UPDATE public.invoices SET status=$2 WHERE id=$1',[b,status]);
    await go(true);
    expect(await xem(b)).toMatchObject({status,tong:3979000,no:0,nguon:[],phien:0});
    await thuVaHuy(a,ct,510000);
  });

  it('nguồn đã trả thêm thì báo đủ hai số, sai tổng đối chiếu lùi cả lượt',async()=>{
    const {ct,a,b}=await dungCap();
    xong(await thu(a,500000));
    const old=await xem(b);
    const decision=chiTiet(await go(true),b);
    expect(decision).toMatchObject({detach:0,review:[{copied:1623000,remaining:1123000}]});
    expect(await xem(b)).toEqual(old);
    await thuVaHuy(b,ct,310000);
    const beforeMismatch=await xem(b);
    await expect(go(true,b,5102001)).rejects.toMatchObject({code:'PT409',hint:'job_rule:debt_detach_total'});
    expect(await xem(b)).toEqual(beforeMismatch);
    await go(true,b,5102000);
    expect(await dsThu(ct)).toEqual([[a,1123000],[b,3979000]]);
    await thuVaHuy(b,ct,1700000);
  });

  it('đã thu lấn nợ thì giữ nguyên tờ gánh, vẫn cho thu và huỷ',async()=>{
    const {ct,b}=await dungCap();
    xong(await thu(b,4200000));
    const before=await xem(b);
    expect(chiTiet(await go(true),b).review[0].reason).toMatch(/thu lấn/);
    expect(await xem(b)).toEqual(before);
    await thuVaHuy(b,ct,370000,4200000);
  });

  it('đã giảm bù nợ khi tờ nguồn trả đủ thì không lấy thêm của khách',async()=>{
    const {ct,a,b}=await dungCap();
    xong(await thu(a,1623000));
    await gieo('UPDATE public.invoices SET discount_amount=previous_debt,total_amount=total_amount-previous_debt WHERE id=$1',[b]);
    expect(chiTiet(await go(true),b)).toMatchObject({detach:0,review:[{remaining:0}]});
    expect(await xem(b)).toMatchObject({no:1623000,tong:3979000});
    await thuVaHuy(b,ct,610000);
  });

  it('tổng âm không bị đổi và không chặn thu tờ khác',async()=>{
    const {ct,a,b}=await cap({moi:-120000});
    const before=await xem(b);
    await go(true);
    expect(await xem(b)).toEqual(before);
    await thuVaHuy(a,ct,750000);
  });

  it('hai chủ có hiệu lực thì ghi chủ kích hoạt trước và chỉ dừng khi không còn chủ',async()=>{
    const {b}=await dungCap();
    const cli=await n.pool.connect();
    try {
      await cli.query('BEGIN');
      await cli.query("UPDATE organization_memberships SET member_type='OWNER',activated_at='2019-12-01' WHERE id=$1",[TV_AB]);
      await cli.query(`INSERT INTO role_bindings(id,organization_id,membership_id,role_id,valid_from)
        SELECT gen_random_uuid(),organization_id,$1,id,now() FROM organization_roles
        WHERE organization_id=$2 AND system_key='TENANT_OWNER'`,[TV_AB,CTY]);
      const r=await go(true,null,null,cli);
      expect((await cli.query('SELECT actor_id FROM app_private.invoice_debt_detach_snapshots WHERE run_id=$1 AND invoice_id=$2',
        [r.run_id,b])).rows).toEqual([{actor_id:GIU_AB}]);
      await cli.query("UPDATE organization_memberships SET activated_at=NULL WHERE organization_id=$1",[CTY]);
      await expect(go(true,null,null,cli)).rejects.toMatchObject({hint:'job_rule:debt_detach_owner'});
    } finally { await cli.query('ROLLBACK');cli.release(); }
  });

  it.each(['thu lấn ở tờ mới','thu thêm ở tờ giữa','hai tờ chép cùng nguồn'])('giữ nguyên chuỗi khi %s, vẫn gỡ phòng khác',async cause=>{
    const {a,b,ct}=await dungCap(1973000,3967000);
    xong(await thu(b,2500000));
    const {b:c}=await cap({moi:4000000});
    await gieo("UPDATE invoices SET contract_id=$2,billing_month='2027-01' WHERE id=$1",[c,ct]);
    await chenNguon({a:b,b:c},3440000,4000000);
    if (cause==='thu lấn ở tờ mới') xong(await thu(c,5000000));
    if (cause==='thu thêm ở tờ giữa') xong(await thu(b,100000,{paid:2500000}));
    if (cause==='hai tờ chép cùng nguồn') {
      const {b:d}=await cap({moi:4000000});
      await gieo("UPDATE invoices SET contract_id=$2,billing_month='2027-02' WHERE id=$1",[d,ct]);
      await chenNguon({a:b,b:d},3440000,4000000);
    }
    const clean=await dungCap(),old=await Promise.all([a,b,c].map(xem)),plan=await go();
    expect(chiTiet(plan,b)).toMatchObject({detach:0,review:[{reason:expect.stringContaining('vẫn đang gánh')}]});
    await expect(go(true,b,chiTiet(plan,b).before_contract)).rejects.toMatchObject({
      code:'PT409',hint:'job_rule:debt_detach_held',message:'Tờ mới hơn vẫn đang gánh nợ của tờ này',
    });
    expect(chiTiet(plan,c).detach).toBe(0);
    expect(chiTiet(plan,c).review[0].reason).toMatch(/thu lấn|ít hơn số đã chép|chép nhiều lần/);
    expect(chiTiet(plan,clean.b).detach).toBe(1623000);
    expect((await go(true)).rows).toEqual(plan.rows);
    expect(await Promise.all([a,b,c].map(xem))).toEqual(old);
    expect(await xem(clean.b)).toMatchObject({no:0,phien:1});
  });

  it('danh sách chờ làm rõ tháng cũ vẫn hiện, giữ nguyên cả hợp đồng và gỡ phòng khác',async()=>{
    const waiting=await dungCap(),clean=await dungCap(),before=await xem(waiting.b);
    const skip=async apply=>(await n.pool.query(
      'SELECT app_private.detach_carried_invoice_debt_v1($1,$2,p_skip_contracts=>$3::uuid[]) r',[CTY,apply,[waiting.ct]])).rows[0].r;
    const plan=await skip(false);
    expect(chiTiet(plan,waiting.b)).toMatchObject({detach:0,review:[{reason:'Hợp đồng đang chờ, không gỡ'}]});
    await expect(n.pool.query('SELECT app_private.detach_carried_invoice_debt_v1($1,true,$2,$3,$4::uuid[])',
      [CTY,waiting.b,chiTiet(plan,waiting.b).before_contract,[waiting.ct]])).rejects.toMatchObject({
      code:'PT409',hint:'job_rule:debt_detach_held',message:'Hợp đồng đang chờ, không gỡ',
    });
    expect((await skip(true)).rows).toEqual(plan.rows);
    expect(await xem(waiting.b)).toEqual(before);
    expect(await xem(clean.b)).toMatchObject({no:0,phien:1});
  });

  const dieuChinh=(hd,gia)=>n.bam(CHU,[`SELECT (public.adjust_invoice_v2(i.id,(
    SELECT jsonb_agg(jsonb_build_object('id',x.id,'type',x.type,'description',x.description,
      'unit_price',CASE WHEN x.type='RENT' THEN $2::numeric ELSE x.unit_price END,
      'quantity',x.quantity,'coefficient',x.coefficient,'accounting_class',x.accounting_class,'sort_order',x.sort_order)
      ORDER BY x.sort_order,x.id) FROM public.invoice_items x WHERE x.invoice_id=i.id
    ),0,NULL,NULL,'Sửa tiền phòng thử',i.adjustment_revision,i.paid_amount,i.updated_at,$3)).after_total r
    FROM public.invoices i WHERE i.id=$1`,[hd,gia,maBam()]]);
  const phanBo=async hd=>(await n.pool.query(`SELECT o.component_kind loai,sum(a.amount)::int tien
    FROM public.finance_invoice_component_allocations a
    JOIN public.invoice_payment_collections c ON c.id=a.collection_id AND c.status='ACTIVE'
    JOIN public.finance_invoice_components o ON o.id=a.component_id
    WHERE a.invoice_id=$1 GROUP BY 1 ORDER BY 1`,[hd])).rows;

  it('gỡ nợ rồi huỷ cả hai lượt thu, thu lại không tính phần nợ cũ đã huỷ vào tiền tháng',async()=>{
    const {a,b,ct}=await dungCap(1973000,3967000);
    const cu=xong(await thu(b,2500000));
    expect(await phanBo(b)).toContainEqual({loai:'CARRIED_INVOICE_DEBT',tien:1973000});
    expect(chiTiet(await go(true,b,3440000),b).detach).toBe(1973000);
    await bat(true);
    const moi=xong(await thu(b,3440000,{paid:2500000}));
    expect(await dsThu(ct)).toEqual([]);
    xong(await n.bam(GIU_A,cauDao(moi.collection_id)));
    xong(await n.bam(GIU_A,cauDao(cu.collection_id)));
    expect(await dsThu(ct)).toEqual([[a,1973000],[b,3967000]]);
    xong(await thu(b,5940000));
    expect(await phanBo(b)).toEqual([{loai:'CURRENT_CHARGE',tien:3967000}]);
    expect(await dsThu(ct)).toEqual([]);
  });

  it('gỡ xong điều chỉnh được tới đúng số đã thu, không sửa phân bổ gốc',async()=>{
    const {b}=await dungCap(1973000,3967000);
    xong(await thu(b,2500000));
    const cu=await phanBo(b);
    expect(cu).toEqual([{loai:'CARRIED_INVOICE_DEBT',tien:1973000},{loai:'CURRENT_CHARGE',tien:527000}]);
    expect(chiTiet(await go(true),b).detach).toBe(1973000);
    await bat(true);
    expect(Number(xong(await dieuChinh(b,4000000)))).toBe(4000000);
    expect(Number(xong(await dieuChinh(b,2500000)))).toBe(2500000);
    const dung=await xem(b);
    expect(dung).toMatchObject({tong:2500000,thu:2500000,no:0});
    expect(await dieuChinh(b,2400000)).toMatchObject({ma:'55000',loi:expect.stringContaining('thấp hơn tiền đã phân bổ')});
    expect(await xem(b)).toEqual(dung);
    expect(await phanBo(b)).toEqual(cu);
  });

  it.each([4300000,4200000,4000000,0])('tờ gánh có cọc đã thu %i, thu nốt bằng V5 vẫn giữ đủ 300.000đ cọc',async paid=>{
    const {b,ct}=await dungCap(2000000,4300000);
    await gieo("UPDATE public.invoice_items SET amount=4000000,unit_price=4000000 WHERE invoice_id=$1 AND type='RENT'",[b]);
    await gieo(`INSERT INTO public.invoice_items(invoice_id,organization_id,type,description,unit_price,quantity,coefficient,amount,sort_order,accounting_class)
      VALUES($1,$2,'OTHER','Tiền cọc',300000,1,1,300000,2,'DEPOSIT')`,[b,CTY]);
    if(paid) xong(await thu(b,paid));
    const before=await xem(b),plan=chiTiet(await go(),b);
    if(paid>4000000){
      expect(plan).toMatchObject({detach:0,review:[{reason:expect.stringMatching(/cọc.*nợ cũ/)}]});
      await expect(go(true,b,6300000-paid)).rejects.toMatchObject({code:'PT409',hint:'job_rule:debt_detach_overpaid'});
    }else{
      expect(plan).toMatchObject({detach:2000000,review:[]});
    }
    expect(chiTiet(await go(true),b)).toEqual(plan);
    if(paid>4000000) expect(await xem(b)).toEqual(before);
    else expect(await xem(b)).toMatchObject({tong:4300000,no:0,thu:paid});
    await bat(true);
    const final=xong(await thu(b,6300000-paid,{paid}));
    expect(final.tenders.reduce((s,t)=>s+t.deposit_amount,0)).toBe(300000);
    expect(final.tenders.reduce((s,t)=>s+t.revenue_amount,paid)).toBe(6000000);
    expect(Number((await n.mot('SELECT public.contract_deposit_paid_derived($1) c',[ct])).c)).toBe(300000);
    expect(await dsThu(ct)).toEqual([]);
    if(paid===4000000){
      expect(await phanBo(b)).toContainEqual({loai:'CURRENT_DEPOSIT',tien:300000});
      expect(Number(xong(await dieuChinh(b,4033000)))).toBe(4333000);
      expect(Number((await n.mot('SELECT public.contract_deposit_paid_derived($1) c',[ct])).c)).toBe(300000);
    }
  });

  it('khi tính phần doanh thu riêng của tờ, vẫn trừ NON_PNL',async()=>{
    const {b}=await dungCap(2000000,4300000);
    await gieo("UPDATE public.invoice_items SET amount=4000000,unit_price=4000000 WHERE invoice_id=$1 AND type='RENT'",[b]);
    await gieo(`INSERT INTO public.invoice_items(invoice_id,organization_id,type,description,unit_price,quantity,coefficient,amount,sort_order,accounting_class)
      VALUES($1,$2,'OTHER','Nội bộ',300000,1,1,300000,2,'NON_PNL')`,[b,CTY]);
    await gieo("UPDATE public.invoices SET paid_amount=4200000,status='PARTIAL_PAID' WHERE id=$1",[b]);
    const before=await xem(b),plan=chiTiet(await go(),b);
    expect(plan.detach).toBe(0);
    expect(plan.review[0].reason).toContain('tiền đã thu đang tính vào nợ cũ');
    await expect(go(true,b,plan.before_contract)).rejects.toMatchObject({code:'PT409',hint:'job_rule:debt_detach_overpaid'});
    expect(chiTiet(await go(true),b)).toEqual(plan);
    expect(await xem(b)).toEqual(before);
  });

  it.each([4200000,4300000,4300001])('nguồn deposit không id chỉ trừ một lần, cờ bật, gỡ toàn công ty khi đã thu %i',async paid=>{
    const {a,b,ct}=await dungCap(2000000,4300000);
    const khac=await dungCap();
    const coc={type:'deposit',amount:300000};
    await gieo(`UPDATE public.invoices SET previous_debt=2300000,total_amount=6600000,previous_debt_sources=$2::jsonb
      WHERE id=$1`,[b,JSON.stringify([{type:'invoice',id:a,amount:2000000},coc])]);
    xong(await thu(b,paid));
    await bat(true);
    const truoc=await xem(b),plan=chiTiet(await go(),b);
    expect(plan.detach).toBe(paid<=4300000?2000000:0);
    const ketQua=await go(true);
    expect(chiTiet(ketQua,b)).toEqual(plan);
    expect(chiTiet(ketQua,khac.b).detach).toBe(1623000);
    if(paid>4300000){
      expect(await xem(b)).toEqual(truoc);
      await expect(go(true,b,plan.before_contract)).rejects.toMatchObject({code:'PT409',hint:'job_rule:debt_detach_overpaid'});
    }else{
      expect(await xem(b)).toMatchObject({tong:4600000,no:300000,nguon:[coc],thu:paid});
      await expect(n.pool.query('UPDATE public.invoices SET previous_debt_sources=$2::jsonb WHERE id=$1',
        [b,JSON.stringify([{...coc,contract_id:ct}])])).rejects.toMatchObject({code:'PT409',hint:'job_rule:invoice_old_debt'});
    }
  });

  it('không chấp nhận cả tổng đối chiếu bằng số sai nếu gỡ riêng sẽ còn âm',async()=>{
    const {b}=await dungCap(1973000,3967000);
    xong(await thu(b,4500000));
    const old=await xem(b);
    await expect(go(true,b,1440000)).rejects.toMatchObject({code:'PT409',hint:'job_rule:debt_detach_overpaid'});
    expect(await xem(b)).toEqual(old);
  });

  it('tờ gánh thu đủ phần của nó chuyển thành đã trả, không đóng nhầm nguồn',async()=>{
    const {a,b}=await dungCap();
    xong(await thu(b,3979000));
    await go(true);
    expect(await xem(b)).toMatchObject({status:'PAID',thu:3979000,tong:3979000,no:0,nguon:[]});
    expect(await xem(a)).toMatchObject({thu:0,tong:1623000});
  });

  it('nguồn đã đóng không thu hồi thì giữ nguyên tờ gánh',async()=>{
    const {a,b}=await dungCap(),before=await xem(b);
    await gieo(`INSERT INTO app_private.invoice_loss_requests(
      id,organization_id,building_id,invoice_id,room_id,contract_id,building_name,room_name,invoice_number,billing_month,
      amount,paid,revision,reason,evidence,requested_by,requested_name,status,reviewed_by,reviewed_at)
      SELECT gen_random_uuid(),organization_id,building_id,id,room_id,contract_id,'Toà thử','Phòng thử',invoice_number,billing_month,
        total_amount,paid_amount,adjustment_revision,'Đã liên hệ','Đã nhắc',$2,'Người thử','APPROVED',$3,now()
      FROM public.invoices WHERE id=$1`,[a,GIU_AB,CHU]);
    expect(chiTiet(await go(true),b)).toMatchObject({detach:0,review:[{reason:'Nợ đã đóng, cần kiểm tra riêng'}]});
    expect(await xem(b)).toEqual(before);
  });

  it('số chép không khớp tổng nguồn không được gỡ tự động',async()=>{
    const {b}=await dungCap();
    await gieo('UPDATE invoices SET previous_debt=previous_debt+1 WHERE id=$1',[b]);
    const old=await xem(b);
    expect(chiTiet(await go(true),b)).toMatchObject({detach:0,review:[{reason:'Tổng nguồn không khớp số nợ đã chép'}]});
    expect(await xem(b)).toEqual(old);
  });

  const reverseRun=async result=>{
    const undo=readFileSync('scripts/tests/undo-invoice-debt-detach.sql','utf8');
    const cli=await n.pool.connect();
    try{
      await cli.query('BEGIN');
      await cli.query("SELECT set_config('app.debt_detach_run_id',$1,true)",[result.run_id]);
      await cli.query(undo);
      await cli.query('COMMIT');
    }catch(e){await cli.query('ROLLBACK');throw e;}finally{cli.release();}
  };

  it('thu vào tờ gốc sau khi gỡ thì lùi phải dừng dù tờ gánh còn đúng ảnh',async()=>{
    const {a,b}=await dungCap();
    const result=await go(true,b,5602000);
    xong(await thu(a,100000));
    const before=await Promise.all([xem(a),xem(b),n.soDu(SO_A)]);
    await expect(reverseRun(result)).rejects.toMatchObject({code:'PT409',hint:'job_rule:debt_undo_before'});
    expect(await Promise.all([xem(a),xem(b),n.soDu(SO_A)])).toEqual(before);
    expect(await n.mot('SELECT reversed_at FROM app_private.invoice_debt_detach_snapshots WHERE run_id=$1 AND invoice_id=$2',
      [result.run_id,b])).toEqual({reversed_at:null});
  });

  it('lùi cả lượt theo mã, đòi cờ tắt và ảnh khớp, giữ hai phiên bản và manifest',async()=>{
    const {a,b}=await dungCap();
    const old=await xem(b),source=await xem(a);
    const result=await go(true,b,5602000);
    const reverse=()=>reverseRun(result);
    await bat(true);
    await expect(reverse()).rejects.toMatchObject({hint:'job_rule:debt_undo_flag'});
    await bat(false);
    await reverse();
    expect(await xem(b)).toMatchObject({...old,phien:2,duyet:'PENDING',status:expect.stringMatching(/OVERDUE|APPROVED/)});
    expect(await xem(a)).toEqual(source);
    expect(await n.mot(`SELECT count(*)::int n,sum(delta)::int d,app_private.invoice_component_manifest_matches_v1($1) matches
      FROM public.invoice_adjustments WHERE invoice_id=$1`,[b])).toEqual({n:2,d:0,matches:true});
    await expect(reverse()).rejects.toMatchObject({hint:'job_rule:debt_undo_snapshot'});
    const second=await go(true,b,5602000);
    result.run_id=second.run_id;
    await gieo("UPDATE invoices SET notes='Chỉnh sau khi gỡ' WHERE id=$1",[b]);
    await expect(reverse()).rejects.toMatchObject({hint:'job_rule:debt_undo_changed'});
    expect(await xem(b)).toMatchObject({no:0,phien:3});
  });

  it.each(['partial','chain','offset','invaded','paid-source','draft','negative','chain-invaded'])('kịch bản TEST lùi toàn bộ %s', async scenario=>{
    await bat(false);
    // Kịch bản SQL tự tạo các kỳ lùi 4, 3 và 2 tháng theo ngày của công ty.
    const {cu, moi}=await n.mot(`SELECT to_char(d - interval '1 month','YYYY-MM') cu, to_char(d,'YYYY-MM') moi
      FROM (SELECT public.org_today_v1($1) d) t`, [CTY]);
    const {b}=await cap({thangCu:cu, thangMoi:moi});
    const cli=await n.pool.connect();
    try {
      await cli.query('BEGIN');
      await cli.query(`SELECT set_config('request.jwt.claims',$1,true),set_config('qa.org',$2,true),
         set_config('qa.current',$3,true),set_config('qa.owner',$4,true),set_config('qa.cash',$5,true),
         set_config('qa.contract',(SELECT contract_id::text FROM public.invoices WHERE id=$3::text::uuid),true),
         set_config('qa.detach_case',$6,true)`,[JSON.stringify({sub:GIU_A,role:'authenticated'}),CTY,b,GIU_A,SO_A,scenario]);
      await cli.query(readFileSync('scripts/tests/test-invoice-debt-detach-live.sql','utf8'));
    } finally { await cli.query('ROLLBACK'); cli.release(); }
  });

  it('không cho vai web gọi công cụ hoặc đọc ảnh chụp, không đổi cờ',async()=>{
    await bat(false);
    await go(true);
    const r=await n.mot(`SELECT app_private.collect_by_contract_enabled_v1($1) flag,
      bool_or(has_function_privilege(role,'app_private.detach_carried_invoice_debt_v1(uuid,boolean,uuid,numeric,uuid[])','EXECUTE')
      OR has_table_privilege(role,'app_private.invoice_debt_detach_snapshots','SELECT')) allowed
      FROM unnest(ARRAY['anon','authenticated','service_role']) role`,[CTY]);
    expect(r).toEqual({flag:false,allowed:false});
    await expect(go(true,id(999999))).rejects.toMatchObject({code:'22023'});
  });
});
