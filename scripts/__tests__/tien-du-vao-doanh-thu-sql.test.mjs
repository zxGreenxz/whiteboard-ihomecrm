import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { mauVaCua, thanHamSong } from '../lib/than-ham-song.mjs';
import { calculateNonKqkdAmounts } from '../../src/lib/profitVerification.ts';

import { CHU, CTY, GIU_A, GIU_AB, LAP, SO_A, SO_B, TOA, apMigration, homNay, id, lenh, maBam, md5, moNen } from './mot-duong-thu-chi-nen.mjs';

vi.setConfig({ testTimeout: 30_000 });

const TIEN = 1_000_000;
const ky = homNay().startsWith('2027-01') ? '2027-02' : '2027-01';
const tep = '20261226140828_ghi_nhan_tien_du_vao_doanh_thu.sql';
const migration = readFileSync('supabase/migrations/' + tep, 'utf8');

const RPC = ['public.record_invoice_collection_v5', 'public.create_invoice_with_credit_v1',
  'public.unapprove_voucher', 'public.is_super_admin', 'app_private.append_income_expense_event_v1', 'public.get_income_expense_layer_stats',
  'public.cancel_income_voucher_v1', 'app_private.guard_customer_credit_recognition_cancel_v1',
  'app_private.guard_customer_credit_refund_cancel_v1',
  'app_private.spend_b0_source_v1', 'public.cancel_invoice_with_credit_v1', 'public.restore_invoice_with_credit_v1', 'public.refund_customer_credit_v1', 'public.get_customer_credit_balance_v1', 'public.fa_accrual_allocations'];
// Vai của mot-duong-thu-chi-nen: người thứ i trong công ty có thành viên id(1000+10i), vai id(1001+10i).
const [TV_AB, TV_A] = [1010, 1020].map(id), [VAI_AB, VAI_A] = [1011, 1021].map(id);
const PHONG = id(62);

let n, lapTruoc;

// Lần CREATE cuối của restore_income_expense có trước baseline. Áp mẩu vá của Thu chi vào
// bản chụp, so cả hai MD5 để đi qua đúng hàm thật dành cho quản trị viên.
async function napKhoiPhucPhieu() {
  const ten='public.restore_income_expense';
  const goc=thanHamSong(ten,{truoc:'2026'});
  const file=readdirSync('supabase/migrations').find(f=>f.endsWith('_mot_duong_thu_chi.sql'));
  const va=mauVaCua(readFileSync('supabase/migrations/'+file,'utf8').replaceAll('\r','')).find(v=>v.ten===ten);
  expect(md5(goc.than)).toBe(va.md5Cu);
  const than=va.cap.reduce((s,[cu,moi])=>s.replace(cu,()=>moi),goc.than);
  expect(md5(than)).toBe(va.md5Moi);
  await n.pool.query(goc.sql.replace(goc.than,()=>than).replace(/^CREATE FUNCTION/i,'CREATE OR REPLACE FUNCTION'));
}

// Kiểm đúng đầu vào của migration, không lấy thân mới nhất để tự đối chiếu với chính nó.
async function thuNangCap() {
  const c = await n.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL check_function_bodies=off');
    for (const f of ['public.create_invoice_with_credit_v1', 'public.restore_invoice_with_credit_v1',
      'app_private.spend_b0_source_v1', 'app_private.reverse_customer_credit_application_lifo_v1', 'app_private.thu_chi_xet_huy_v1']) {
      await c.query(thanHamSong(f,{truoc:tep}).sql);
    }
    // Bản hỗ trợ tiền phòng thêm đối số bằng dynamic SQL, không có CREATE tĩnh cho bộ đọc.
    const cu = readFileSync('supabase/migrations/20260930065906_invoice_rent_support_claims.sql','utf8');
    const pos = cu.indexOf(" old:=to_regprocedure('public.create_invoice_with_credit_v1(");
    await c.query('DO $migration$ DECLARE f text; old regprocedure; args text; anchor text; BEGIN '+
      cu.slice(pos, cu.indexOf('END $migration$;',pos))+'END $migration$;');
    const { rows } = await c.query("SELECT pg_get_functiondef(oid) AS def FROM pg_proc WHERE proname='create_invoice_with_credit_v1'");
    expect(rows).toHaveLength(1);
    lapTruoc = rows[0].def;
    await c.query(migration);
    await c.query(migration);
  } finally { await c.query('ROLLBACK'); c.release(); }
}
beforeAll(async () => {
  const files = readdirSync('supabase/migrations');
  const trigger = ['trg_payments_recompute_invoice', 'trg_settle_previous_debt', 'generate_invoice_number_v2_trigger'];
  if (files.some(f=>f.endsWith('_invoice_collection_profit_month.sql'))) {
    trigger.push('a01_stamp_invoice_month','a02_ie_items_profit_period_lock');
  }
  n = await moNen({ goc: RPC, trigger });
  const guard = files.find(f=>f.endsWith('_guard_direct_invoice_collection.sql'));
  if (guard) await n.pool.query(readFileSync('supabase/migrations/'+guard,'utf8'));
  await n.batMotDuong(true);
  // moNen đã dựng thân mới nhất. Không thay các hàm dùng chung bằng bản cũ khi có migration sau.
  await apMigration(n.pool,readFileSync('supabase/migrations/20261226132618_tra_tien_du_cho_khach.sql','utf8'));
  await apMigration(n.pool,migration);
  await napKhoiPhucPhieu();
  // Trong thuNangCap nạp thân phục hồi trước 140828 rồi ROLLBACK trả về bản sau cùng (kể cả 144407).
  await thuNangCap();
  expect((await n.mot("SELECT md5(prosrc) h FROM pg_proc WHERE oid='public.restore_invoice_with_credit_v1(uuid,text)'::regprocedure")).h)
    .toBe(md5(thanHamSong('public.restore_invoice_with_credit_v1').than));
  // apMigration bỏ qua DO. Nền đã có đúng p_posting, chạy mẩu vá thống kê thật cho các ca dưới.
  const [thongKe]=migration.match(/^DO \$va_than_ham\$[\s\S]*?^\$va_than_ham\$;/gm);
  await n.pool.query(thongKe);
  await gieo(`
    INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
      SELECT k,split_part(k,'.',1),split_part(k,'.',2),'MANAGE','TENANT',true,'{ORGANIZATION,AREA,BUILDING,CASHBOOK}','{}' FROM unnest(ARRAY['thu_tien.collect','thu_tien.undo','invoices.record_payment','excess_amounts.edit','excess_amounts.view','invoices.create','invoices.cancel','invoices.edit','invoices.delete']) k ON CONFLICT DO NOTHING;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT '${CTY}',r,k,'ALLOW' FROM unnest(ARRAY['${VAI_AB}','${VAI_A}']::uuid[]) r, unnest(ARRAY['thu_tien.collect','invoices.record_payment']) k;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT '${CTY}',r,k,'ALLOW' FROM unnest(ARRAY['${id(1001)}','${VAI_A}']::uuid[]) r, unnest(ARRAY['excess_amounts.edit','excess_amounts.view','invoices.create','invoices.cancel','invoices.edit','invoices.delete']) k;
    INSERT INTO public.organization_invoice_settings(organization_id,auto_approve_invoice) VALUES('${CTY}',true);
    INSERT INTO app_private.personal_cash_books(organization_id,membership_id,account_id) VALUES('${CTY}','${TV_A}','${SO_A}'),('${CTY}','${TV_AB}','${SO_B}');
    INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type) VALUES('${id(44)}','${CTY}','${CHU}','Thu tiền hoá đơn','income'),('${id(45)}','${CTY}','${CHU}','Tiền phòng','income');
    INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type,is_deposit) VALUES('${id(46)}','${CTY}','${CHU}','Thu cọc','income',true);
    INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES('${PHONG}','${CTY}','${TOA}','Phòng thử',${TIEN},0) ON CONFLICT DO NOTHING;
    UPDATE public.buildings SET default_account_id_tk='${SO_A}' WHERE id='${TOA}';
    INSERT INTO app_private.server_feature_flags(feature_key,domain,risk_class,mode,reason,commit_sha,migration_sha256,maintenance_window_id,approval_reference)
      SELECT k,'invoice','MONEY','ON','thử','thu',repeat('a',64),'thu','thu' FROM unnest(ARRAY['invoice.collection.v5','invoice.collection.reverse.v5','customer.credit.reverse.v1','customer.credit.apply.v1','invoice.create.v1','invoice.cancel.v1','invoice.restore.v1']) k
      ON CONFLICT (feature_key) DO UPDATE SET mode='ON',commit_sha='thu',migration_sha256=repeat('a',64),maintenance_window_id='thu',approval_reference='thu';`);
}, 120_000);
afterAll(async () => { await n?.dong(); }, 60_000);

/** Ghi thẳng dữ liệu mẫu, bỏ qua trigger và khoá ngoại sang phần không dựng. */
async function gieo(sql, p) { const c = await n.pool.connect(); try { await c.query('SET session_replication_role=replica'); await c.query(sql, p); } finally { await c.query('SET session_replication_role=origin'); c.release(); } }
let dem = 0;
/** Lần thu dư thứ hai cùng hợp đồng dùng một kỳ khác. */
async function hoaDon(hopDong) {
  const hd = id(7000 + (++dem));
  if (!hopDong) await gieo("INSERT INTO public.contracts(id,organization_id,user_id,room_id,public_code,signed_date,start_date,end_date,rent_price) VALUES($1,$2,$3,$4,$5,$6,$6,$7,$8)",
    [id(6000 + dem), CTY, LAP, PHONG, `hdt${dem}`, homNay(-60), homNay(300), TIEN]);
  await gieo(`INSERT INTO public.invoices(id,organization_id,user_id,contract_id,building_id,room_id,billing_month,issue_date,due_date,invoice_number,status,subtotal,total_amount,paid_amount,kind)
    VALUES($1,$2,$3,$4,$5,$6,$9,$7,$7,$8,'APPROVED',$10,$10,0,'MONTHLY')`, [hd, CTY, LAP, hopDong ?? id(6000 + dem), TOA, PHONG, homNay(-3), `HD-THU-${dem}`, hopDong ? '2026-12' : '2026-11', TIEN]);
  await gieo("INSERT INTO public.invoice_items(invoice_id,organization_id,type,description,unit_price,quantity,coefficient,amount,sort_order,accounting_class) VALUES($1,$2,'RENT','tiền phòng thử',$3,1,1,$3,1,'REVENUE')", [hd, CTY, TIEN]);
  return hd;
}
const daThu = async (hd) => Number((await n.mot('SELECT paid_amount p FROM public.invoices WHERE id=$1', [hd])).p);
const cauThu = async (hd, tien, so) => ["SELECT public.record_invoice_collection_v5($1,$2,$3::jsonb,'REJECT',false,NULL,NULL,$4,$5) r",
  [hd, homNay(), JSON.stringify([{ payment_method: 'TM', gross_amount: tien, account_id: so }]), await daThu(hd), maBam()]];
const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };
// Như n.bam nhưng giữ cả HINT để kiểm câu báo đi tới màn hình.
async function thuLoi(nguoi,[sql,args]) {
  const c=await n.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:nguoi,role:'authenticated'})]);
    await c.query('SET LOCAL ROLE authenticated');
    await c.query(sql,args);
    await c.query('SET CONSTRAINTS ALL IMMEDIATE');
  } finally { await c.query('ROLLBACK'); c.release(); }
}
describe('Ghi nhận tiền dư có chứng từ', () => {
  const conDu = async (hopDong) => Number(xong(await n.bam(CHU, ['SELECT public.get_customer_credit_balance_v1($1) r', [hopDong]])));
  async function thuDu(tien = 159_000, hopDong) {
    const hd = await hoaDon(hopDong);
    const cau = await cauThu(hd, TIEN + tien, SO_A);
    cau[0] = cau[0].replace("'REJECT'", "'CREDIT'");
    const dot = xong(await n.bam(GIU_A, cau)).collection_id;
    const { ie } = await n.mot('SELECT voucher_id ie FROM public.invoice_payment_tenders WHERE collection_id=$1', [dot]);
    return { hopDong: hopDong ?? id(6000 + dem), hd, ie };
  }

  const lap=(hopDong,tien,{phong=4_000_000,giam=0,coc=0,noCu=null,kyHoaDon=ky}={})=>{
    const items=[{type:'RENT',description:'Tiền phòng',amount:phong,unit_price:phong,quantity:1,coefficient:1,accounting_class:'REVENUE'}];
    if(coc)items.push({type:'OTHER',description:'Cọc',amount:coc,unit_price:coc,quantity:1,coefficient:1,accounting_class:'DEPOSIT'});
    return [`SELECT public.create_invoice_with_credit_v1(
      $1,$2,$3,$11,$4,$4,'MONTHLY',$5,$6,$5::numeric-$6::numeric+$12::numeric,$12,$7::jsonb,$8,p_applied_credit=>$9,
      p_non_credit_discount_amount=>$10,p_previous_debt_sources=>$13::jsonb) r`,
      [hopDong,TOA,PHONG,homNay(),phong+coc,giam+tien,JSON.stringify(items),maBam(),tien,giam,kyHoaDon,noCu?TIEN:0,
        JSON.stringify(noCu?[{type:'invoice',id:noCu,amount:TIEN}]:[])]];
  };
  const phieu=async hopDong=>(await n.pool.query(`SELECT h.id,h.approval_status,h.posting_mode,h.posting_status,h.account_id,h.invoice_id,
    h.total_amount::int amount,it.accounting_class,it.start_date::text period
    FROM public.income_expenses h JOIN public.income_expense_items it ON it.income_expense_id=h.id
    WHERE h.contract_id=$1 AND h.system_source='customer_credit.recognition' AND h.deleted_at IS NULL AND h.approval_status<>'CANCELLED'`,[hopDong])).rows;
  const doanhThu=async (hopDong,month=ky+'-01')=>Number(xong(await n.bam(CHU,[`SELECT coalesce(sum(a.amount),0) r
    FROM public.fa_accrual_allocations($1::date,$1::date) a JOIN public.income_expenses v ON v.id=a.voucher_id
    WHERE v.contract_id=$2 AND a.side='INCOME'`,[month,hopDong]])));
  it('lập và khôi phục không báo lại tin phiếu chưa chi đã đọc, không xếp lại lượt đẩy', async()=>{
    const {hopDong}=await thuDu();
    const chi=xong(await n.lap({tien:TIEN}));
    try {
      const docTin=async()=> (await n.pool.query(`SELECT id, status, push_state, subject, content, metadata
        FROM public.notifications WHERE organization_id=$1 AND user_id=$2 AND metadata->>'kind'='ie_pending'
        ORDER BY id`,[CTY,GIU_AB])).rows;
      const tinCho=await docTin();
      expect(tinCho).toHaveLength(1);
      expect(tinCho[0].metadata).toMatchObject({count:1, amount:TIEN});
      await n.pool.query("UPDATE public.notifications SET status='READ', push_state='SENT' WHERE id=$1",[tinCho[0].id]);
      const daDoc=await docTin();
      expect(daDoc).toEqual([expect.objectContaining({status:'READ',push_state:'SENT'})]);
      const r=xong(await n.bam(CHU,lap(hopDong,159_000)));
      expect(await docTin()).toEqual(daDoc);
      xong(await n.bam(CHU,['SELECT public.cancel_invoice_with_credit_v1($1,$2) r',[r.invoice_id,maBam()]]));
      expect(await docTin()).toEqual(daDoc);
      xong(await n.bam(CHU,['SELECT public.restore_invoice_with_credit_v1($1,$2) r',[r.invoice_id,maBam()]]));
      expect(await docTin()).toEqual(daDoc);
      expect(await phieu(hopDong)).toHaveLength(1);
    } finally { xong(await n.bam(LAP,lenh.huy(chi.id))); }
  });

  it('trừ hết, gửi lại cùng mã, không tăng tiền mặt, không huỷ riêng',async()=>{
    const {hopDong}=await thuDu(5_473_000), so=await n.soDu(SO_A);
    const cmd=lap(hopDong,5_473_000,{phong:5_473_000});
    const r=xong(await n.bam(CHU,cmd));
    expect(xong(await n.bam(CHU,cmd))).toEqual(r);
    expect(await phieu(hopDong)).toEqual([expect.objectContaining({approval_status:'APPROVED',posting_mode:'NON_CASH',posting_status:'NOT_APPLICABLE',
      invoice_id:null,account_id:null,amount:5_473_000,accounting_class:'PNL',period:ky+'-01'})]);
    expect(await doanhThu(hopDong)).toBe(5_473_000);
    expect(await n.soDu(SO_A)).toEqual(so);
    const [a]=await phieu(hopDong);
    const [action]=xong(await n.bam(CHU,lenh.thaoTac(a.id)));
    expect(action.cancel.reason).toContain('Huỷ hoá đơn thì phiếu tự huỷ');
    expect((await n.bam(CHU,lenh.huy(a.id))).loi).toBeTruthy();
    expect(await conDu(hopDong)).toBe(0);
  });

  it('chủ và người lập không thể huỷ riêng phiếu ghi nhận kể cả xoá mềm',async()=>{
    const {hopDong}=await thuDu();
    const r=xong(await n.bam(GIU_A,lap(hopDong,159_000)));
    const [a]=await phieu(hopDong);
    const {invoice_number}=await n.mot('SELECT invoice_number FROM public.invoices WHERE id=$1',[r.invoice_id]);
    expect(await n.mot('SELECT user_id FROM public.income_expenses WHERE id=$1',[a.id])).toEqual({user_id:GIU_A});
    const loi=`Phiếu này đi theo hoá đơn ${invoice_number}. Huỷ hoá đơn thì phiếu tự huỷ.`;
    for (const nguoi of [CHU,GIU_A]) {
      // Lệnh huỷ đã chạy tới COMMIT mới bị constraint trigger hoãn từ chối.
      expect(await n.bam(nguoi,["SELECT public.cancel_income_voucher_v1($1,'Huỷ nhầm phiếu thu') r",[a.id]]))
        .toMatchObject({ma:'P0001',loi});
      expect(await phieu(hopDong)).toEqual([a]);
    }
    await expect(n.pool.query('UPDATE public.income_expenses SET deleted_at=now() WHERE id=$1',[a.id]))
      .rejects.toMatchObject({code:'P0001',hint:'job_rule:credit_voucher',message:loi});
    expect(await phieu(hopDong)).toEqual([a]);
    expect(await conDu(hopDong)).toBe(0);
    expect(await doanhThu(hopDong)).toBe(159_000);
    expect(await n.mot('SELECT status FROM public.invoices WHERE id=$1',[r.invoice_id])).toEqual({status:'APPROVED'});
  });

  it('rút duyệt trực tiếp bằng chủ hoặc người lập không làm mất 159.000đ doanh thu', async()=>{
    const {hopDong}=await thuDu();
    const r=xong(await n.bam(GIU_A,lap(hopDong,159_000)));
    const [a]=await phieu(hopDong);
    const {invoice_number}=await n.mot('SELECT invoice_number FROM public.invoices WHERE id=$1',[r.invoice_id]);
    expect((await n.mot('SELECT user_id FROM public.income_expenses WHERE id=$1',[a.id])).user_id).toBe(GIU_A);
    for (const nguoi of [CHU,GIU_A]) {
      await expect(thuLoi(nguoi,['SELECT public.unapprove_voucher($1)',[a.id]])).rejects.toMatchObject({
        code:'P0001',hint:'job_rule:credit_voucher',
        message:`Phiếu này đi theo hoá đơn ${invoice_number}. Huỷ hoá đơn thì phiếu tự huỷ.`,
      });
      expect(await phieu(hopDong)).toEqual([a]);
    }
    expect(await doanhThu(hopDong)).toBe(159_000);
    expect(await conDu(hopDong)).toBe(0);
  });

  it('quản trị không khôi phục riêng được phiếu đã huỷ, khôi phục hoá đơn chỉ ghi nhận một lần',async()=>{
    const {hopDong}=await thuDu(), so=await n.soDu(SO_A);
    const r=xong(await n.bam(GIU_A,lap(hopDong,159_000)));
    const [a]=await phieu(hopDong);
    const {invoice_number}=await n.mot('SELECT invoice_number FROM public.invoices WHERE id=$1',[r.invoice_id]);
    xong(await n.bam(CHU,['SELECT public.cancel_invoice_with_credit_v1($1,$2) r',[r.invoice_id,maBam()]]));
    await n.pool.query('INSERT INTO public.super_admins(user_id) VALUES($1)',[LAP]);
    try {
      expect(xong(await n.bam(LAP,['SELECT public.is_super_admin() r']))).toBe(true);
      await expect(thuLoi(LAP,['SELECT public.restore_income_expense($1)',[a.id]])).rejects.toMatchObject({
        code:'P0001',hint:'job_rule:credit_voucher',
        message:`Phiếu này đi theo hoá đơn ${invoice_number}. Khôi phục hoá đơn thì phiếu tự có lại.`,
      });
    } finally { await n.pool.query('DELETE FROM public.super_admins WHERE user_id=$1',[LAP]); }
    expect(await phieu(hopDong)).toHaveLength(0);
    expect(await conDu(hopDong)).toBe(159_000);
    expect(await doanhThu(hopDong)).toBe(0);
    xong(await n.bam(CHU,['SELECT public.restore_invoice_with_credit_v1($1,$2) r',[r.invoice_id,maBam()]]));
    expect(await phieu(hopDong)).toEqual([expect.objectContaining({amount:159_000,approval_status:'APPROVED'})]);
    expect(await conDu(hopDong)).toBe(0);
    expect(await doanhThu(hopDong)).toBe(159_000);
    expect(await n.soDu(SO_A)).toEqual(so);
  });

  it('thống kê chỉ cộng 159.000đ vào KQKD, không cộng vào tổng thu tiền hay phiếu chờ chọn sổ',async()=>{
    const {hopDong}=await thuDu();
    xong(await n.bam(CHU,lap(hopDong,159_000)));
    const [a]=await phieu(hopDong);
    const tong=async kqkd=>xong(await n.bam(CHU,[`SELECT to_jsonb(s) r FROM public.get_income_expense_layer_stats(
      p_voucher_ids=>ARRAY[$1::uuid],p_kqkd_only=>$2,p_posting=>NULL) s`,[a.id,kqkd]]));
    expect(await tong(true)).toMatchObject({cash_income:159_000,pending_count:0,pending_total:0});
    expect(await tong(false)).toMatchObject({cash_income:0,internal_count:1,internal_income:159_000,pending_count:0,pending_total:0,pending_income:0});
  });

  // Tháng của ngày phiếu, khác kỳ hoá đơn. Cả thẻ và danh sách dùng quyền của cùng người xem.
  const baoCaoThang=async()=>{
    const dau=homNay().slice(0,7)+'-01';
    const tong=async kqkd=>xong(await n.bam(CHU,[`SELECT to_jsonb(s) r FROM public.get_income_expense_layer_stats(
      p_start_date=>$1::date,p_end_date=>($1::date+interval '1 month - 1 day')::date,
      p_approval=>'ALL_ACTIVE',p_kqkd_only=>$2,p_posting=>NULL) s`,[dau,kqkd]]));
    const tatCa=await tong(false),kqkd=await tong(true);
    const danhSach=Number(xong(await n.bam(CHU,[`SELECT coalesce(sum(total_amount),0) r FROM public.phieu_thu_chi_v1
      WHERE type='INCOME' AND deleted_at IS NULL AND approval_status IN ('APPROVED','UNAPPROVED')
        AND voucher_date>=$1::date AND voucher_date<$1::date+interval '1 month'`,[dau]])));
    return {tong:tatCa.cash_income+tatCa.internal_income+tatCa.pending_income,danhSach,
      ngoai:calculateNonKqkdAmounts(tatCa,kqkd)};
  };

  it('tổng thu trong tháng khớp từng phiếu còn sống trước và sau khi trừ dư',async()=>{
    const {hopDong}=await thuDu(),truoc=await baoCaoThang();
    expect(truoc.tong).toBe(truoc.danhSach);
    xong(await n.bam(CHU,lap(hopDong,159_000)));
    const sau=await baoCaoThang();
    expect(sau.danhSach-truoc.danhSach).toBe(159_000);
    expect(sau.tong).toBe(sau.danhSach);
  });

  it('phiếu ghi nhận không làm đổi phần ngoài KQKD của tháng theo ngày phiếu',async()=>{
    const {hopDong}=await thuDu(),truoc=await baoCaoThang();
    xong(await n.bam(CHU,lap(hopDong,159_000)));
    const sau=await baoCaoThang();
    expect(sau.tong-truoc.tong).toBe(159_000);
    expect(sau.ngoai).toEqual(truoc.ngoai);
  });

  it.each([0,200_000])('trừ một phần rồi thu nốt, có giảm giá %i',async giam=>{
    const {hopDong}=await thuDu();
    const r=xong(await n.bam(CHU,lap(hopDong,159_000,{giam})));
    xong(await n.bam(GIU_A,await cauThu(r.invoice_id,3_841_000-giam,SO_A)));
    expect((await phieu(hopDong))[0].invoice_id).toBeNull();
    expect(await doanhThu(hopDong)).toBe(4_000_000-giam);
  });

  it.each([0,200_000])('dư 3.500.000, giảm giá %i, giữ lại đúng phần vượt hoá đơn không cọc, không nợ', async giam=>{
    const {hopDong}=await thuDu(3_500_000);
    const so=await n.soDu(SO_A), tien=3_000_000-giam;
    const r=xong(await n.bam(CHU,lap(hopDong,tien,{phong:3_000_000,giam})));
    expect(await n.mot('SELECT total_amount::int tong FROM public.invoices WHERE id=$1',[r.invoice_id])).toEqual({tong:0});
    expect(await phieu(hopDong)).toEqual([expect.objectContaining({amount:tien,account_id:null})]);
    expect(await conDu(hopDong)).toBe(500_000+giam);
    expect(await doanhThu(hopDong)).toBe(tien);
    expect(await n.soDu(SO_A)).toEqual(so);
  });

  it('dư lớn hơn tiền phòng không trừ được vào cọc',async()=>{
    const {hopDong}=await thuDu(3_500_000);
    const opts={phong:3_000_000,coc:5_000_000};
    await expect(thuLoi(CHU,lap(hopDong,3_500_000,opts))).rejects.toMatchObject({
      code:'PT409',hint:'job_rule:credit_limit',message:'Tiền dư chỉ trừ được vào tiền phòng và dịch vụ tháng này, tối đa 3.000.000đ.'});
    expect(await conDu(hopDong)).toBe(3_500_000);
    const r=xong(await n.bam(CHU,lap(hopDong,3_000_000,opts)));
    xong(await n.bam(GIU_A,await cauThu(r.invoice_id,5_000_000,SO_A)));
    expect(await conDu(hopDong)).toBe(500_000);
    expect(await doanhThu(hopDong)).toBe(3_000_000);
  });

  it('tiền dư chỉ áp cho tiền phòng sau giảm giá, không gộp nợ tháng trước',async()=>{
    const {hopDong}=await thuDu(3_500_000);
    const noCu=await hoaDon(hopDong);
    const opts={phong:3_000_000,noCu};
    expect((await n.bam(CHU,lap(hopDong,3_500_000,opts))).loi).toContain('tối đa 3.000.000đ');
    expect((await n.bam(CHU,lap(hopDong,3_000_000,{...opts,giam:200_000}))).loi).toContain('tối đa 2.800.000đ');
    expect(await conDu(hopDong)).toBe(3_500_000);
    expect(await phieu(hopDong)).toHaveLength(0);
  });

  it('trừ một phần, thu nốt cả tiền phòng và cọc, chỉ tính doanh thu tiền phòng',async()=>{
    const {hopDong}=await thuDu(2_000_000);
    const r=xong(await n.bam(CHU,lap(hopDong,2_000_000,{phong:3_000_000,coc:5_000_000})));
    expect(await doanhThu(hopDong)).toBe(2_000_000);
    xong(await n.bam(GIU_A,await cauThu(r.invoice_id,6_000_000,SO_A)));
    expect(await doanhThu(hopDong)).toBe(3_000_000);
  });

  it.each([0,100_000])('không có chứng từ vẫn trừ được, chỉ ghi phần có thật %i',async that=>{
    const {hopDong,ie}=await thuDu(50_000);
    await gieo('UPDATE public.income_expenses SET deleted_at=now() WHERE id=$1',[ie]);
    if(that) await thuDu(that,hopDong);
    xong(await n.bam(CHU,lap(hopDong,that+50_000)));
    expect(await conDu(hopDong)).toBe(0);
    expect(await doanhThu(hopDong)).toBe(that);
    expect(await phieu(hopDong)).toHaveLength(that?1:0);
  });

  it('không ghi bù khi gửi lại mã cũ và cho huỷ, khôi phục chỉ ghi đến trần',async()=>{
    const {hopDong}=await thuDu(3_500_000);
    const cmd=lap(hopDong,3_500_000,{phong:3_000_000,coc:5_000_000});
    // Lập bằng đúng thân trước bản này rồi thử gửi lại bằng thân mới.
    const adapter=migration.match(/CREATE OR REPLACE FUNCTION public\.create_invoice_with_credit_v1\([\s\S]*?\$function\$;/)[0];
    await n.pool.query(lapTruoc);
    let r;
    try { r=xong(await n.bam(CHU,cmd)); } finally { await n.pool.query(adapter); }
    xong(await n.bam(CHU,cmd));
    expect(await phieu(hopDong)).toHaveLength(0);
    xong(await n.bam(CHU,['SELECT public.cancel_invoice_with_credit_v1($1,$2) r',[r.invoice_id,maBam()]]));
    expect(await conDu(hopDong)).toBe(3_500_000);
    xong(await n.bam(CHU,['SELECT public.restore_invoice_with_credit_v1($1,$2) r',[r.invoice_id,maBam()]]));
    expect(await doanhThu(hopDong)).toBe(3_000_000);
  });

  const khoaThang=async (thang,kiem)=>{
    await gieo(`INSERT INTO public.profit_monthly(organization_id,user_id,building_id,period_month,status,locked_at,locked_by,source_hash,source_captured_at)
      VALUES($1,$2,$3,$4,'LOCKED',now(),$2,md5('kiem tra'),now())`, [CTY,CHU,TOA,thang]);
    try { await kiem(); } finally {
      await gieo('DELETE FROM public.profit_monthly WHERE building_id=$1 AND period_month=$2',[TOA,thang]);
    }
  };
  it('kỳ đã ghi doanh thu bị chốt thì huỷ thất bại toàn bộ',async()=>{
    const {hopDong}=await thuDu();
    const r=xong(await n.bam(CHU,lap(hopDong,159_000)));
    await khoaThang(ky+'-01',async()=>{
      const a=await n.bam(CHU,['SELECT public.cancel_invoice_with_credit_v1($1,$2) r',[r.invoice_id,maBam()]]);
      expect(a.loi).toContain(ky.slice(-2)+'/2027');
      expect(await conDu(hopDong)).toBe(0);
      expect(await doanhThu(hopDong)).toBe(159_000);
      expect((await n.mot('SELECT status s FROM public.invoices WHERE id=$1',[r.invoice_id])).s).not.toBe('CANCELLED');
    });
  });

  it('huỷ hoá đơn tháng 1, tháng 12 đã chốt thì nêu đúng ngày phiếu và tháng cần mở',async()=>{
    const {hopDong}=await thuDu();
    const cmd=lap(hopDong,159_000,{kyHoaDon:'2027-01'});
    const r=xong(await n.bam(CHU,cmd));
    const [a]=await phieu(hopDong);
    expect(a.period).toBe('2027-01-01');
    // Cố định ngày lập để ca tháng 12 sang tháng 1 chạy được quanh năm.
    await gieo("UPDATE public.income_expenses SET voucher_date='2026-12-27' WHERE id=$1",[a.id]);
    await khoaThang('2026-12-01',async()=>{
      await expect(thuLoi(CHU,['SELECT public.cancel_invoice_with_credit_v1($1,$2) r',[r.invoice_id,maBam()]]))
        .rejects.toMatchObject({code:'PT409',hint:'job_rule:profit_month_closed',
          message:'Phiếu ghi nhận tiền dư lập ngày 27/12/2026. Lợi nhuận tháng 12/2026 đã chốt. Nhờ chủ mở khoá tháng đó rồi huỷ lại.'});
      expect(await phieu(hopDong)).toEqual([a]);
      expect(await conDu(hopDong)).toBe(0);
      expect(await doanhThu(hopDong,'2027-01-01')).toBe(159_000);
      expect(await n.mot('SELECT status FROM public.invoices WHERE id=$1',[r.invoice_id])).toEqual({status:'APPROVED'});
    });
    xong(await n.bam(CHU,['SELECT public.cancel_invoice_with_credit_v1($1,$2) r',[r.invoice_id,maBam()]]));
    expect(await conDu(hopDong)).toBe(159_000);
  });

  it('tháng hoá đơn đã chốt chuyển ghi nhận sang tháng hôm nay, chốt cả hai thì dừng',async()=>{
    const {hopDong}=await thuDu();
    const homNayThang=homNay().slice(0,7)+'-01';
    await khoaThang(ky+'-01',async()=>{
      await khoaThang(homNayThang,async()=>{
        await expect(thuLoi(CHU,lap(hopDong,159_000))).rejects.toMatchObject({
          code:'PT409',hint:'job_rule:profit_month_closed',
          message:'Lợi nhuận tháng '+homNayThang.slice(5,7)+'/'+homNayThang.slice(0,4)+' đã chốt, chưa thể ghi nhận tiền dư.'});
        expect(await conDu(hopDong)).toBe(159_000);
      });
      const cu=await doanhThu(hopDong,homNayThang);
      xong(await n.bam(CHU,lap(hopDong,159_000)));
      expect(await doanhThu(hopDong)).toBe(0);
      expect((await doanhThu(hopDong,homNayThang))-cu).toBe(159_000);
    });
  });

  it('sổ đã chốt vẫn lập được phiếu không tiền mặt',async()=>{
    const {hopDong}=await thuDu();
    await gieo('UPDATE public.accounts SET lock_date=$1 WHERE id=$2',[homNay(),SO_A]);
    try {
      xong(await n.bam(CHU,lap(hopDong,159_000)));
      expect(await doanhThu(hopDong)).toBe(159_000);
    } finally { await gieo('UPDATE public.accounts SET lock_date=NULL WHERE id=$1',[SO_A]); }
  });

  it('trả lại khách không phát sinh ghi nhận',async()=>{
    const {hopDong}=await thuDu();
    xong(await n.bam(CHU,['SELECT public.refund_customer_credit_v1($1,$2,$3) r',[hopDong,159_000,maBam()]]));
    expect(await phieu(hopDong)).toHaveLength(0);
    expect(await doanhThu(hopDong)).toBe(0);
  });

  it.each([['rooms',PHONG],['buildings',TOA]])('tắt nút huỷ trả khách khi %s bị xoá mềm',async(bang,ma)=>{
    const {hopDong}=await thuDu();
    xong(await n.bam(CHU,['SELECT public.refund_customer_credit_v1($1,$2,$3) r',[hopDong,159_000,maBam()]]));
    const {id}=await n.mot("SELECT id FROM public.income_expenses WHERE contract_id=$1 AND system_source='customer_credit.refund'",[hopDong]);
    const xem=async()=>xong(await n.bam(CHU,lenh.thaoTac(id)))[0].cancel;
    expect(await xem()).toMatchObject({allowed:true});
    await gieo(`UPDATE public.${bang} SET deleted_at=now() WHERE id=$1`,[ma]);
    try {
      expect(await xem()).toMatchObject({allowed:false,
        reason:'Phòng hoặc toà không còn tồn tại. Báo chủ công ty trước khi huỷ phiếu trả khách.'});
      expect((await n.bam(CHU,lenh.huy(id))).loi).toContain('Phòng hoặc toà không còn tồn tại');
    } finally { await gieo(`UPDATE public.${bang} SET deleted_at=NULL WHERE id=$1`,[ma]); }
    expect(await xem()).toMatchObject({allowed:true});
    expect(await conDu(hopDong)).toBe(0);
  });

  it('huỷ và khôi phục lại một lần, không đổi số dư sổ',async()=>{
    const {hopDong}=await thuDu(), so=await n.soDu(SO_A);
    const r=xong(await n.bam(CHU,lap(hopDong,159_000)));
    xong(await n.bam(CHU,['SELECT public.cancel_invoice_with_credit_v1($1,$2) r',[r.invoice_id,maBam()]]));
    expect(await phieu(hopDong)).toHaveLength(0);
    expect(await doanhThu(hopDong)).toBe(0);
    expect(await conDu(hopDong)).toBe(159_000);
    const cmd=['SELECT public.restore_invoice_with_credit_v1($1,$2) r',[r.invoice_id,maBam()]];
    xong(await n.bam(CHU,cmd)); xong(await n.bam(CHU,cmd));
    expect(await phieu(hopDong)).toHaveLength(1);
    expect(await doanhThu(hopDong)).toBe(159_000);
    expect(await conDu(hopDong)).toBe(0);
    expect(await n.soDu(SO_A)).toEqual(so);
  });
});
