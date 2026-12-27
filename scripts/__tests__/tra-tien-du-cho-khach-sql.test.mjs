import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { thanHamSong } from '../lib/than-ham-song.mjs';

import { CHU, CTY, GIU_A, GIU_AB, LAP, NGOAI, SO_A, SO_B, TOA, apMigration, homNay, id, lenh, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';

vi.setConfig({ testTimeout: 30_000 });

const TIEN = 1_000_000;
const tep = '20261226132618_tra_tien_du_cho_khach.sql';
const migration = readFileSync('supabase/migrations/' + tep, 'utf8');

const RPC = ['public.record_invoice_collection_v5', 'public.create_invoice_with_credit_v1',
  'public.withdraw_income_expense_v2', 'public.reject_invalid_income_expense_v2', 'app_private.guard_customer_credit_refund_cancel_v1',
  'public.refund_customer_credit_v1', 'public.get_customer_credit_balance_v1', 'public.fa_accrual_allocations'];
// Vai của mot-duong-thu-chi-nen: người thứ i trong công ty có thành viên id(1000+10i), vai id(1001+10i).
const [TV_AB, TV_A] = [1010, 1020].map(id), [VAI_AB, VAI_A] = [1011, 1021].map(id);
const PHONG = id(62);

let n;
beforeAll(async () => {
  n = await moNen({ goc: RPC, trigger: ['trg_payments_recompute_invoice', 'generate_invoice_number_v2_trigger'] });
  await n.batMotDuong(true);
  // moNen đã dựng thân mới nhất. Không thay các hàm dùng chung bằng bản cũ khi có migration sau.
  await apMigration(n.pool, migration);
  await gieo(`
    INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
      SELECT k,split_part(k,'.',1),split_part(k,'.',2),'MANAGE','TENANT',true,'{ORGANIZATION,AREA,BUILDING,CASHBOOK}','{}' FROM unnest(ARRAY['thu_tien.collect','thu_tien.undo','invoices.record_payment','excess_amounts.edit','excess_amounts.view','invoices.create']) k ON CONFLICT DO NOTHING;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT '${CTY}',r,k,'ALLOW' FROM unnest(ARRAY['${VAI_AB}','${VAI_A}']::uuid[]) r, unnest(ARRAY['thu_tien.collect','invoices.record_payment']) k;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT '${CTY}',r,k,'ALLOW' FROM unnest(ARRAY['${id(1001)}','${VAI_A}']::uuid[]) r, unnest(ARRAY['excess_amounts.edit','excess_amounts.view','invoices.create']) k;
    INSERT INTO public.organization_invoice_settings(organization_id,auto_approve_invoice) VALUES('${CTY}',true);
    INSERT INTO app_private.personal_cash_books(organization_id,membership_id,account_id) VALUES('${CTY}','${TV_A}','${SO_A}'),('${CTY}','${TV_AB}','${SO_B}');
    INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type) VALUES('${id(44)}','${CTY}','${CHU}','Thu tiền hoá đơn','income'),('${id(45)}','${CTY}','${CHU}','Tiền phòng','income');
    INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES('${PHONG}','${CTY}','${TOA}','Phòng thử',${TIEN},0) ON CONFLICT DO NOTHING;
    UPDATE public.buildings SET default_account_id_tk='${SO_A}' WHERE id='${TOA}';
    INSERT INTO app_private.server_feature_flags(feature_key,domain,risk_class,mode,reason,commit_sha,migration_sha256,maintenance_window_id,approval_reference)
      SELECT k,'invoice','MONEY','ON','thử','thu',repeat('a',64),'thu','thu' FROM unnest(ARRAY['invoice.collection.v5','invoice.collection.reverse.v5','customer.credit.reverse.v1','customer.credit.apply.v1','invoice.create.v1']) k
      ON CONFLICT (feature_key) DO UPDATE SET mode='ON',commit_sha='thu',migration_sha256=repeat('a',64),maintenance_window_id='thu',approval_reference='thu';`);
}, 60_000);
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
describe('trả lại tiền dư', () => {
  it('áp từ thân trước bản vá rồi áp lại không lỗi', async () => {
    const c = await n.pool.connect();
    try {
      await c.query('BEGIN');
      for (const ten of ['thu_chi_goc_phieu_v1', 'reverse_customer_credit_application_lifo_v1', 'thu_chi_huy_loi_v1', 'thu_chi_xet_huy_v1']) {
        await c.query(thanHamSong('app_private.' + ten, { truoc: tep }).sql);
      }
      await c.query(migration);
      await c.query(migration);
      expect((await c.query("SELECT has_table_privilege('authenticated','app_private.customer_credit_refund_applications','INSERT') AS allowed")).rows[0].allowed).toBe(false);
    } finally { await c.query('ROLLBACK'); c.release(); }
  });

  const du = 184_000;
  const tra = (hopDong, tien = du, key = maBam()) => ['SELECT public.refund_customer_credit_v1($1,$2,$3) r', [hopDong, tien, key]];
  const conDu = async (hopDong) => Number(xong(await n.bam(CHU, ['SELECT public.get_customer_credit_balance_v1($1) r', [hopDong]])));
  async function thuDu(tien = du, hopDong) {
    const hd = await hoaDon(hopDong);
    const cau = await cauThu(hd, TIEN + tien, SO_A);
    cau[0] = cau[0].replace("'REJECT'", "'CREDIT'");
    const dot = xong(await n.bam(GIU_A, cau)).collection_id;
    const { ie } = await n.mot('SELECT voucher_id ie FROM public.invoice_payment_tenders WHERE collection_id=$1', [dot]);
    return { hopDong: hopDong ?? id(6000 + dem), hd, ie };
  }

  it('lập một phiếu Chưa chi, gửi lại cùng khoá không lập thêm, huỷ trả lại dư', async () => {
    const { hopDong, ie } = await thuDu();
    const so = await n.soDu(SO_A);
    const cau = tra(hopDong);
    const kq = xong(await n.bam(CHU, cau));
    expect(xong(await n.bam(CHU, cau))).toEqual(kq);
    expect((await n.bam(CHU, tra(hopDong, du - 1, cau[1][2]))).ma).toBe('23505');
    expect(kq.amount).toBe(du);
    expect(await n.phieu(kq.voucher_id)).toMatchObject({ duyet: 'UNAPPROVED', so: 'UNPOSTED', soQuy: null });
    expect([await conDu(hopDong), await n.soDu(SO_A)]).toEqual([0, so]);
    const [thu] = xong(await n.bam(CHU, lenh.thaoTac(ie)));
    const [chi] = xong(await n.bam(CHU, lenh.thaoTac(kq.voucher_id)));
    expect(thu.cancel.reason).toContain(kq.code);
    expect(chi.cancel.mode).toBe('HOAN_KHACH');
    expect(chi.cancel.effects.join(' ')).toContain('184.000đ');
    xong(await n.bam(CHU, lenh.huy(kq.voucher_id)));
    expect(await conDu(hopDong)).toBe(du);
    expect(await n.bam(CHU, cau)).toMatchObject({ ma: 'PT409', loi: 'Phiếu của lần bấm này đã huỷ sau đó. Tải lại trang rồi bấm lại.' });
    expect(await conDu(hopDong)).toBe(du);
  });

  it.each([
    'SELECT public.withdraw_income_expense_v2($1,1,1,$2) r',
    "SELECT public.reject_invalid_income_expense_v2($1,1,'Thử từ chối phiếu trả khách',$2) r",
  ])('cửa cũ không được huỷ riêng phiếu mà bỏ mất dư: %s', async sql => {
    const { hopDong } = await thuDu();
    const { voucher_id: ie } = xong(await n.bam(CHU, tra(hopDong)));
    expect(await n.bam(CHU, [sql, [ie, maBam()]])).toMatchObject({ ma: '55000', loi: expect.stringContaining('phải huỷ ở Thu chi') });
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'UNAPPROVED', so: 'UNPOSTED' });
    expect(await conDu(hopDong)).toBe(0);
    xong(await n.bam(CHU, lenh.huy(ie)));
    expect(await conDu(hopDong)).toBe(du);
  });

  it('hỏi trước khi huỷ: đã trả phòng thì dặn cách xử lý, hợp đồng đã xoá thì chặn', async () => {
    const { hopDong } = await thuDu();
    const { voucher_id: ie } = xong(await n.bam(CHU, tra(hopDong)));
    await gieo("UPDATE public.contracts SET status='TERMINATED' WHERE id=$1", [hopDong]);
    const [daTra] = xong(await n.bam(CHU, lenh.thaoTac(ie)));
    expect(daTra.cancel.allowed).toBe(true);
    expect(daTra.cancel.effects.join(' ')).toContain('dư này không trả lại được bằng nút');
    await gieo("UPDATE public.contracts SET deleted_at=now() WHERE id=$1", [hopDong]);
    const [daXoa] = xong(await n.bam(CHU, lenh.thaoTac(ie)));
    expect(daXoa.cancel).toMatchObject({ allowed: false, reason: expect.stringContaining('Hợp đồng không còn tồn tại') });
  });

  const lapHoaDon = (hopDong, tien = du) => [`SELECT public.create_invoice_with_credit_v1(
    $1,$2,$3,'2027-01',$4,$4,'MONTHLY',$5,$6,$5::numeric-$6::numeric,0,$7::jsonb,$8,p_applied_credit=>$6) r`,
    [hopDong, TOA, PHONG, homNay(), TIEN, tien, JSON.stringify([{ type: 'RENT', description: 'Tiền phòng', amount: TIEN,
      unit_price: TIEN, quantity: 1, coefficient: 1, accounting_class: 'REVENUE' }]), maBam()]];
  const cauChi = async ie => lenh.chi(ie, SO_A, { attachmentUrls: [await n.anh(GIU_A)] });
  const ghiNhan = async ie => xong(await n.bam(CHU, [`SELECT COALESCE(sum(amount),0)::numeric r FROM public.fa_accrual_allocations($1,$2)
    WHERE voucher_id=$3`, [homNay(-33), homNay(33), ie]]));

  it.each([true, false])('chi thật rồi huỷ, có hoàn tác trước = %s, không tính chi phí', async (hoanTac) => {
    const { hopDong } = await thuDu();
    const so = await n.soDu(SO_A);
    const { voucher_id: ie } = xong(await n.bam(CHU, tra(hopDong)));
    expect((await n.bam(GIU_A, lenh.chi(ie, SO_A))).ma).toBeTruthy();
    xong(await n.bam(GIU_A, await cauChi(ie)));
    expect([await n.soDu(SO_A), await conDu(hopDong)]).toEqual([so - du, 0]);
    expect(Number(await ghiNhan(ie))).toBe(0);
    if (hoanTac) {
      xong(await n.bam(GIU_A, lenh.hoanTac(ie)));
      expect([await n.soDu(SO_A), await conDu(hopDong)]).toEqual([so, 0]);
    }
    xong(await n.bam(CHU, lenh.huy(ie)));
    expect([await n.soDu(SO_A), await conDu(hopDong)]).toEqual([so, du]);
  });

  it('hai lần thu, gỡ đủ hai lô theo thứ tự ngược', async () => {
    const { hopDong } = await thuDu(68_000);
    await thuDu(du - 68_000, hopDong);
    const { voucher_id: ie } = xong(await n.bam(CHU, tra(hopDong)));
    expect((await n.mot('SELECT count(*)::int n FROM app_private.customer_credit_refund_applications WHERE voucher_id=$1', [ie])).n).toBe(2);
    expect(await conDu(hopDong)).toBe(0);
    xong(await n.bam(CHU, lenh.huy(ie)));
    expect(await conDu(hopDong)).toBe(du);
  });

  it('tắt công tắc gỡ tiền dư thì huỷ bị chặn, số dư vẫn bằng 0', async () => {
    const { hopDong } = await thuDu();
    const { voucher_id: ie } = xong(await n.bam(CHU, tra(hopDong)));
    const bat = mode => n.pool.query("UPDATE app_private.server_feature_flags SET mode=$1 WHERE feature_key='customer.credit.reverse.v1'", [mode]);
    await bat('OFF');
    try {
      expect((await n.bam(CHU, lenh.huy(ie))).ma).toBe('55000');
      expect((await n.phieu(ie)).duyet).toBe('UNAPPROVED');
      expect(await conDu(hopDong)).toBe(0);
    } finally { await bat('ON'); }
  });

  it('kiểm đúng công ty, quyền, số dư và trạng thái hợp đồng ở máy chủ', async () => {
    const { hopDong } = await thuDu();
    expect((await n.bam(NGOAI, tra(hopDong))).ma).toBe('P0002');
    expect((await n.bam(GIU_AB, tra(hopDong))).ma).toBe('42501');
    expect((await n.bam(CHU, tra(hopDong, du + 1))).ma).toBe('PT409');
    await gieo("UPDATE public.contracts SET status = 'TERMINATED' WHERE id=$1", [hopDong]);
    expect((await n.bam(CHU, tra(hopDong))).loi).toContain('quyết toán');
    await gieo("UPDATE public.contracts SET status = 'ACTIVE' WHERE id=$1", [hopDong]);
    await gieo(`INSERT INTO public.contract_exit_cases(organization_id,building_id,contract_id,room_at_handover_id,
      actual_move_out_on,initial_kind,current_kind,settlement_mode,party_snapshot,physical_actor,physical_idempotency_key,physical_payload_hash)
      VALUES($1,$2,$3,$4,$5,'EARLY_RETURN','EARLY_RETURN','DEFERRED','{}',$6,$7,md5($7))`, [CTY, TOA, hopDong, PHONG, homNay(), CHU, maBam()]);
    expect((await n.bam(CHU, tra(hopDong))).loi).toContain('quyết toán');
    expect(await conDu(hopDong)).toBe(du);
  });

  it('không hoàn dòng cũ thiếu lô, không lập phiếu dở', async () => {
    const { hopDong } = await thuDu();
    await gieo("INSERT INTO public.excess_amounts(organization_id,user_id,contract_id,amount,description) VALUES($1,$2,$3,123,'Cũ')", [CTY, CHU, hopDong]);
    expect((await n.bam(CHU, tra(hopDong))).loi).toContain('kiểu cũ');
    expect((await n.mot("SELECT count(*)::int n FROM public.income_expenses WHERE contract_id=$1 AND system_source='customer_credit.refund'", [hopDong])).n).toBe(0);
  });

  it('khi sổ chốt thì chi và hoàn tác bị chặn, dư vẫn bằng 0', async () => {
    const { hopDong } = await thuDu();
    const { voucher_id: ie } = xong(await n.bam(CHU, tra(hopDong)));
    const khoa = (co) => gieo('UPDATE public.accounts SET lock_date=$1 WHERE id=$2', [co ? homNay() : null, SO_A]);
    try {
      await khoa(true);
      expect((await n.bam(GIU_A, await cauChi(ie))).ma).toBeTruthy();
      await khoa(false);
      xong(await n.bam(GIU_A, await cauChi(ie)));
      await khoa(true);
      expect((await n.bam(GIU_A, lenh.hoanTac(ie))).ma).toBeTruthy();
      expect(await conDu(hopDong)).toBe(0);
    } finally { await khoa(false); }
  });

  const giuCongTy = ['SELECT 1 FROM public.organizations WHERE id=$1 FOR SHARE', [CTY]];
  it('Chi và Huỷ cùng chờ một phiếu thì không khoá chéo, chỉ trả dư một lần', async () => {
    const { hopDong } = await thuDu();
    const { voucher_id: ie } = xong(await n.bam(CHU, tra(hopDong)));
    const so = await n.soDu(SO_A);
    const kq = await n.cungLuc(['SELECT 1 FROM public.income_expenses WHERE id=$1 FOR UPDATE', [ie]],
      [[GIU_A, await cauChi(ie)], [CHU, lenh.huy(ie)]]);
    expect(kq.map(r => r.ma)).not.toContain('40P01');
    kq.forEach(xong);
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'CANCELLED' });
    expect([await n.soDu(SO_A), await conDu(hopDong)]).toEqual([so, du]);
  });

  it('hai người bấm trả lại cùng lúc, chỉ một lệnh thành công', async () => {
    const { hopDong } = await thuDu();
    const kq = await n.cungLuc(giuCongTy, [[GIU_A, tra(hopDong)], [CHU, tra(hopDong)]]);
    expect(kq.map(r => r.ma ?? 'ok').sort()).toEqual(['PT409', 'ok']);
    expect(await conDu(hopDong)).toBe(0);
  });

  it('hoá đơn trừ tiền trước rồi trả phần còn lại, không gỡ hoá đơn trước khi huỷ phiếu', async () => {
    const { hopDong } = await thuDu();
    const hoadon = xong(await n.bam(CHU, lapHoaDon(hopDong, 64_000)));
    const kq = xong(await n.bam(CHU, tra(hopDong, du - 64_000)));
    const go = ["SELECT app_private.reverse_customer_credit_application_lifo_v1(auth.uid(),$1,'Gỡ dùng tiền dư',$2) r",
      [hoadon.credit.applications[0].application_id, maBam()]];
    expect((await n.bam(CHU, go)).loi).toContain(kq.code);
    expect(await conDu(hopDong)).toBe(0);
  });

  it('hoá đơn mới đã trừ lần dư sau, báo mã hoá đơn khi huỷ phiếu cũ', async () => {
    const { hopDong } = await thuDu();
    const { voucher_id: ie } = xong(await n.bam(CHU, tra(hopDong)));
    await thuDu(64_000, hopDong);
    const hoadon = xong(await n.bam(CHU, lapHoaDon(hopDong, 64_000)));
    expect((await n.bam(CHU, lenh.huy(ie))).loi).toContain(hoadon.invoice_number);
    expect((await n.phieu(ie)).duyet).toBe('UNAPPROVED');
    expect(await conDu(hopDong)).toBe(0);
  });

  it.each([true, false])('hai phiên tranh cùng số dư, gửi lệnh lập hoá đơn trước = %s', async (truoc) => {
    const { hopDong } = await thuDu();
    const viec = [[CHU, lapHoaDon(hopDong)], [GIU_A, tra(hopDong)]];
    const kq = await n.cungLuc(giuCongTy, truoc ? viec : viec.reverse());
    const [tao, hoan] = truoc ? kq : kq.reverse();
    // Hai kết nối đã cùng chờ khoá công ty. PostgreSQL quyết định kết nối thắng.
    if (tao.ok) expect(hoan.ma).toBe('PT409');
    else {
      expect(hoan.ok?.amount).toBe(du);
      expect(tao.ma).toBe('22023');
    }
    expect(await conDu(hopDong)).toBe(0);
    const soGiaoDich = await n.mot(`SELECT
      (SELECT count(*) FROM public.invoices WHERE contract_id=$1 AND billing_month='2027-01') +
      (SELECT count(*) FROM public.income_expenses WHERE contract_id=$1 AND system_source='customer_credit.refund') AS n`, [hopDong]);
    expect(Number(soGiaoDich.n)).toBe(1);
  });

  it('thiếu quyền sửa dư thì không huỷ được, tắt nút và chặn ở máy chủ', async () => {
    const { hopDong } = await thuDu();
    const { voucher_id: ie } = xong(await n.bam(CHU, tra(hopDong)));
    const [tacVu] = xong(await n.bam(GIU_AB, lenh.thaoTac(ie)));
    expect(tacVu.cancel.reason).toContain('quyền sửa tiền dư');
    expect((await n.bam(GIU_AB, lenh.huy(ie))).ma).toBe('42501');
    expect(await conDu(hopDong)).toBe(0);
  });

  it('chốt tháng của phiếu trước khi chi, vẫn chi được mà không thêm chi phí, không được huỷ', async () => {
    const { hopDong } = await thuDu();
    const { voucher_id: ie } = xong(await n.bam(CHU, tra(hopDong)));
    const thang = homNay().slice(0,7) + '-01';
    await gieo(`INSERT INTO public.profit_monthly(organization_id,user_id,building_id,period_month,status,locked_at,locked_by,source_hash,source_captured_at)
      VALUES($1,$2,$3,$4,'LOCKED',now(),$2,md5('kiem tra'),now())`, [CTY, CHU, TOA, thang]);
    try {
      xong(await n.bam(GIU_A, await cauChi(ie)));
      expect(Number(await ghiNhan(ie))).toBe(0);
      expect((await n.bam(CHU, lenh.huy(ie))).ma).toBe('55000');
      expect((await n.phieu(ie)).so).toBe('POSTED');
      expect(await conDu(hopDong)).toBe(0);
    } finally { await gieo('DELETE FROM public.profit_monthly WHERE building_id=$1 AND period_month=$2', [TOA, thang]); }
  });
});
