// PostgreSQL dùng một lần. Gắn nguồn hợp đồng giả sau khi đã lập/chi bằng luồng thật.
// Mọi lần sửa dùng vai authenticated, hàm Sửa, trigger và lịch sử từ migration.
import { beforeAll, afterAll, expect, it } from 'vitest';
import { CHU, CTY, GIU_AB, LAP, NGOAI, LOAI_CHI, SO_A, TOA, id, lenh, moNen } from './mot-duong-thu-chi-nen.mjs';

const tien = 210_000, reason = 'Đổi kỳ ghi nhận';
const cu = ['2032-02-01', '2032-02-29'], moi = ['2032-03-01', '2032-03-31'];
const dong = ([start_date, end_date], them) => [{ income_expense_type_id: LOAI_CHI, quantity: 1, unit_price: tien, start_date, end_date, ...them }];
const ok = r => { expect(r.loi, r.loi).toBeUndefined(); return r.ok; };
let n;
beforeAll(async () => {
  n = await moNen({ goc: ['public.thu_chi_sua_v1', 'public.is_admin'] });
  await n.batMotDuong(true);
  await n.pool.query('INSERT INTO public.super_admins(user_id) VALUES($1)', [CHU]);
  await n.pool.query(`INSERT INTO public.profit_monthly(user_id,organization_id,building_id,period_month,locked_at,source_hash,source_captured_at)
    VALUES ($1,$2,$3,'2032-04-01',now(),repeat('1',32),now())`, [CHU,CTY,TOA]);
}, 90000);
afterAll(async () => { await n?.dong(); }, 60000);

async function hoaHong(paid, kind='broker', locked=false) {
  const ie = ok(await n.lap({ tien, ky: cu })).id;
  if (paid) ok(await n.bam(GIU_AB, lenh.chi(ie, SO_A)));
  const conn = await n.pool.connect();
  try {
    await conn.query("BEGIN; SET LOCAL session_replication_role='replica'");
    const {rows:[hd]}=await conn.query(`INSERT INTO public.contracts(organization_id,user_id,signed_date,start_date,end_date,rent_price,public_code)
      VALUES ($1,$2,'2032-01-01','2032-01-01','2032-12-31',420000,gen_random_uuid()::text) RETURNING id`,[CTY,CHU]);
    await conn.query(`UPDATE public.income_expenses SET system_source='contract.commission', commission_kind=$2,
      contract_id=$4, business_result_accounting=$3 WHERE id=$1`,[ie,kind,!locked,hd.id]);
    if (locked) await conn.query("UPDATE public.income_expense_items SET start_date='2032-04-01',end_date='2032-04-30' WHERE income_expense_id=$1",[ie]);
    await conn.query('COMMIT');
  } catch(e) { await conn.query('ROLLBACK'); throw e; } finally { conn.release(); }
  return ie;
}
async function cau(ie, them={}) {
  const p=await n.phieu(ie);
  return lenh.sua(ie,{expectedApprovalVersion:p.bacDuyet,expectedPostingVersion:p.bacSo,reason,
    patch:{business_result_accounting:false},items:dong(moi),...them});
}
const chup = async ie => n.mot(`SELECT e.contract_id, e.total_amount::int, e.posting_status, e.approval_status,
  e.posting_version, e.account_id, e.voucher_date, e.active_posting_id_v2, i.income_expense_type_id
  FROM public.income_expenses e JOIN public.income_expense_items i ON i.income_expense_id=e.id WHERE e.id=$1`,[ie]);
const log = async ie => (await n.pool.query(`SELECT actor_id,reason,before_snapshot b,after_snapshot a FROM public.income_expense_revisions WHERE income_expense_id=$1 ORDER BY revision_no`,[ie])).rows;

for (const paid of [false,true]) {
  it('admin đổi hai ô một lần, gửi lại không ghi trùng, giữ sổ và gốc, đã chi='+paid, async () => {
    const ie=await hoaHong(paid), before=await chup(ie), post=await n.butToan(ie), amount=await n.soDu(SO_A);
    if (paid) expect(ok(await n.bam(CHU,lenh.thaoTac(ie)))[0].edit.brokerAccounting).toBe(true);
    const request=await cau(ie);
    expect(ok(await n.bam(CHU,request))).toMatchObject({changed:true,revisionNo:1,reversalPostingId:null});
    ok(await n.bam(CHU,request));
    expect(await chup(ie)).toEqual(before);
    expect([await n.butToan(ie),await n.soDu(SO_A)]).toEqual([post,amount]);
    expect(await log(ie)).toMatchObject([{actor_id:CHU,reason,
      b:{business_result_accounting:true,items:[{start_date:cu[0],end_date:cu[1]}]},
      a:{business_result_accounting:false,items:[{start_date:moi[0],end_date:moi[1]}]}}]);
    expect(ok(await n.bam(CHU,await cau(ie,{items:null,patch:{business_result_accounting:true}})))).toMatchObject({changed:true,revisionNo:2});
    expect((await log(ie))[1].a.business_result_accounting).toBe(true);
  });
  it('chặn sai vai, sai kỳ, đổi hợp đồng hoặc loại, lý do ngắn, đã chi='+paid, async () => {
    const ie=await hoaHong(paid), before=await chup(ie);
    for (const [ai, opts] of [[LAP,{patch:{}}],[GIU_AB,{items:null}],[NGOAI,{}],[CHU,{reason:'1234567'}],
      [CHU,{items:dong(['2032-03-01','2032-05-31'])}],[CHU,{patch:{contract_id:id(858)}}],
      [CHU,{items:dong(moi,{income_expense_type_id:id(859)})}]]) {
      const r=await n.bam(ai,await cau(ie,opts));
      expect(r.ma,JSON.stringify(opts)).toBeTruthy();
    }
    expect(await log(ie)).toHaveLength(0);
    expect(await chup(ie)).toEqual(before);
    const khoa=await hoaHong(paid,'broker',true);
    expect((await n.bam(CHU,await cau(khoa,{patch:{}}))).loi).toMatch(/chốt/);
    const sale=await hoaHong(paid,'sale');
    expect((await n.bam(CHU,await cau(sale,{items:null}))).ma).toBeTruthy();
  });
}
it.each(['REVERSED','UNPOSTED'])('phiếu cũ đã duyệt chưa chi %s chỉ mở kỳ và KQKD, không ghi lại tiền',async status=>{
  const ie=await hoaHong(true);
  ok(await n.bam(GIU_AB,lenh.hoanTac(ie)));
  // Các phiên bản cũ giữ trạng thái APPROVED sau khi hoàn tác.
  const c = await n.pool.connect();
  try {
    await c.query("BEGIN; SET LOCAL session_replication_role='replica'");
    await c.query("UPDATE public.income_expenses SET approval_status='APPROVED',posting_status=$2 WHERE id=$1",[ie,status]);
    await c.query("COMMIT");
  } catch(e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  const before=await chup(ie), post=await n.butToan(ie);
  expect(before.posting_status).toBe(status);
  expect(ok(await n.bam(CHU,lenh.thaoTac(ie)))[0]).toMatchObject({state:'CHUA_CHI',edit:{allowed:true,brokerAccounting:true}});
  expect((await n.bam(CHU,await cau(ie,{patch:{ name:'Đổi tên' }}))).ma).toBeTruthy();
  expect(ok(await n.bam(CHU,await cau(ie)))).toMatchObject({changed:true,postingId:null,reversalPostingId:null});
  expect(await chup(ie)).toEqual(before);
  expect(await n.butToan(ie)).toEqual(post);
});
it('đã chi không sửa kèm đơn giá, mô tả hoặc thêm dòng cùng loại',async()=>{
  const ie=await hoaHong(true);
  for(const items of [dong(moi,{unit_price:tien+1}),dong(moi,{description:'đổi mô tả'}),[...dong(moi),...dong(moi)]]) {
    expect((await n.bam(CHU,await cau(ie,{items}))).ma).toBeTruthy();
  }
  expect(await log(ie)).toHaveLength(0);
});
