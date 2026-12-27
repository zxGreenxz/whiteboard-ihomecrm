// Hồ sơ gốc cho các test huỷ theo nguồn (mot-duong-thu-chi-*-sql): lương, hoa hồng, hoàn khách, bỏ cọc, điện nước, thu hoá đơn, bàn giao, chia
// lợi nhuận. Nền là mot-duong-thu-chi-nen.mjs, thêm MỌI trigger đang sống trên các bảng tiền và bảng hồ sơ.
//
// Phiếu của từng nguồn lập bằng chính RPC mà màn hình gọi, nên hồ sơ gốc có đúng hình như thật. Chỉ dữ liệu đứng trước các RPC đó (phòng, khách,
// hợp đồng, hoá đơn, bảng lương) là chèn thẳng. Mọi tên, mã, số tiền đều là GIẢ.
import assert from 'node:assert/strict';
import { CHU, CTY, GIU_AB, GIU_A, LAP, SO_A, SO_B, TOA, homNay, id, lenh, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';

const BANG_TIEN = ['income_expenses', 'income_expense_items', 'income_expense_postings', 'income_expense_posting_lines', 'payments', 'invoices', 'invoice_payment_collections',
  'invoice_payment_tenders', 'salary_monthly', 'cash_handovers', 'special_fee_claims', 'contracts', 'contract_terminations', 'termination_refund_obligations',
  'reservation_deposit_settlements', 'reservation_settlement_vouchers'].map((b) => `public.${b}`)
  .concat(['app_private.termination_forfeit_authorizations', 'app_private.invoice_refund_reservations']);
// RPC lập phiếu của từng nguồn, đúng RPC màn hình gọi.
const GOC_NGUON = ['public.thu_chi_tra_luong_v1', 'public.create_commission_voucher', 'public.record_termination_refund_obligation_v1', 'public.create_termination_refund_voucher_v1',
  'public.terminate_contract_forfeit', 'public.pay_utility_bill', 'public.record_invoice_collection_v5', 'public.create_cash_handover', 'public.confirm_cash_handover',
  'public.confirm_cancel_handover', 'public.reject_cancel_handover', 'public.shareholder_profit_ledger_payout_v1', 'public.create_invoice_refund_obligation_v2',
  'public.preview_reservation_settlement_v1', 'public.settle_reservation_deposit_v1', 'public.pay_reservation_refund_v1'];

export const [SO_GIAO, SO_NHAN] = [131, 132].map(id);
const [TOA_CHUNG, SO_AO, LOAI_THU, LOAI_COC] = [111, 133, 144, 146].map(id);
/** Kỳ của hoá đơn và của bảng lương trong test: tháng này theo giờ Việt Nam. */
const KY = `${homNay().slice(0, 7)}-01`;

const HOA_HONG = 750_000; // 50% của tiền phòng 1.500.000

const QUYEN_THEM = [['salary.distribute', 'ORGANIZATION'], ['shareholder_profit.distribute', 'ORGANIZATION'], ['shareholder_profit.view', 'ORGANIZATION'],
  ['thu_tien.collect', 'ORGANIZATION,AREA,BUILDING,CASHBOOK'], ['invoices.record_payment', 'ORGANIZATION,AREA,BUILDING,CASHBOOK'],
  ['deposits.refund', 'ORGANIZATION,AREA,BUILDING'], ...['view', 'create', 'edit', 'terminate'].map((k) => [`contracts.${k}`, 'ORGANIZATION,AREA,BUILDING'])];
const CONG_TAC = ['salary.payout.v1', 'invoice.collection.v5', 'invoice.collection.reverse.v5', 'invoice.record_payment.v1', 'shareholder_profit.ledger_payout.v1'];

const GIEO = `
  INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions) VALUES
    ${QUYEN_THEM.map(([k, pv]) => `('${k}','${k.split('.')[0]}','${k.split('.')[1]}','ELEVATED','TENANT',true,'{${pv}}','{}')`).join(',')};
  -- Chủ công ty đủ quyền; người giữ hai sổ là kế toán: trả lương, thu tiền hoá đơn, không chia lợi nhuận.
  INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
    SELECT DISTINCT r.organization_id,r.id,k,'ALLOW' FROM public.organization_roles r JOIN public.role_bindings b ON b.role_id=r.id JOIN public.organization_memberships m ON m.id=b.membership_id,
      unnest(ARRAY['${QUYEN_THEM.map(([k]) => k).join("','")}']) k WHERE r.organization_id='${CTY}' AND (m.user_id='${CHU}' OR (m.user_id='${GIU_AB}' AND k NOT LIKE 'shareholder%'));
  INSERT INTO app_private.server_feature_flags(feature_key,domain,risk_class,mode,reason,commit_sha,migration_sha256,maintenance_window_id,approval_reference)
    SELECT k,'thu','MONEY','ON','thử','thu',repeat('a',64),'thu','thu' FROM unnest(ARRAY['${CONG_TAC.join("','")}']) k
    ON CONFLICT (feature_key) DO UPDATE SET mode='ON',commit_sha='thu',migration_sha256=repeat('a',64),maintenance_window_id='thu',approval_reference='thu';
  INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward,is_virtual) VALUES('${TOA_CHUNG}','${CTY}','${CHU}','Kho chung thử','-','-','-',true);
  INSERT INTO public.accounts(id,organization_id,user_id,code,name,is_virtual) VALUES('${SO_GIAO}','${CTY}','${GIU_A}','SO131','Sổ người giao',false),('${SO_NHAN}','${CTY}','${GIU_AB}','SO132','Sổ người nhận',false),
    ('${SO_AO}','${CTY}','${CHU}','SO133','Cấn trừ thanh lý (nội bộ)',true);
  INSERT INTO public.cashbook_possession_bindings(organization_id,cashbook_id,membership_id,possession_kind,valid_from)
    SELECT '${CTY}',x.so,m.id,'CUSTODIAN','2020-01-01' FROM (VALUES('${SO_GIAO}'::uuid,'${GIU_A}'::uuid),('${SO_NHAN}','${GIU_AB}'),('${SO_AO}','${CHU}')) x(so,nguoi) JOIN public.organization_memberships m ON m.user_id=x.nguoi AND m.organization_id='${CTY}';
  INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type,is_default) VALUES('${LOAI_THU}','${CTY}','${CHU}','Thu tiền hóa đơn','income',true),
    ('${id(145)}','${CTY}','${CHU}','Lương quản lý','expense',false);
  INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type,is_deposit,force_approval) VALUES('${LOAI_COC}','${CTY}','${CHU}','Tiền Cọc','income',true,true);
  -- Luật duyệt: mọi phiếu gửi duyệt đều chờ người bấm, như công ty thật.
  INSERT INTO public.approval_rule_sets(id,organization_id,transaction_domain,version,status,effective_from) SELECT '${id(161)}','${CTY}',app_private.ie_transaction_domain_v1(),1,'ACTIVE','2020-01-01';
  INSERT INTO public.approval_rules(id,organization_id,rule_set_id,name,priority,effect,is_fallback) VALUES('${id(162)}','${CTY}','${id(161)}','Cần duyệt',1000,'REQUIRE_APPROVAL',true);
  INSERT INTO public.approval_rule_steps(id,organization_id,rule_id,step_no,min_approvals,mode) VALUES('${id(163)}','${CTY}','${id(162)}',1,1,'ANY');
  INSERT INTO public.approval_step_approvers(organization_id,step_id,approver_type,permission_key) VALUES('${CTY}','${id(163)}','PERMISSION','income_expenses.approve');
  -- Sổ tiền mặt riêng của người thu, và sổ nhận chuyển khoản của toà.
  INSERT INTO app_private.personal_cash_books(organization_id,membership_id,account_id) SELECT '${CTY}',m.id,'${SO_A}' FROM public.organization_memberships m WHERE m.user_id='${GIU_AB}' AND m.organization_id='${CTY}';
  -- Bậc hoa hồng 50% tiền phòng: lập đúng mức thì không phải ghi lý do.
  UPDATE public.buildings SET default_account_id_tk='${SO_B}',commission_tiers='[{"min_months":1,"max_months":24,"rate_percent":50}]' WHERE id='${TOA}';
  INSERT INTO public.team_members(organization_id,team_id,member_id,user_id) SELECT '${CTY}','${id(171)}',u,'${CHU}' FROM unnest(ARRAY['${GIU_A}','${GIU_AB}','${LAP}']::uuid[]) u;`;

/** Nền đủ trigger, đã gieo người và sổ, kèm các phép lập phiếu theo nguồn. `goc`: RPC riêng của một test. */
export async function moHoSo({ goc = [], rls = [] } = {}) {
  const n = await moNen({ goc: [...GOC_NGUON, ...goc], rls, duTrigger: BANG_TIEN });
  try { await n.pool.query(GIEO); await n.batMotDuong(true); } catch (e) { await n.dong(); throw e; }
  let so = 1000;
  const chay = async (sql, p) => (await n.pool.query(sql, p)).rows[0];
  const goi = async (nguoi, sql, p) => { const r = await n.bam(nguoi, [sql, p]); if (r.ma) throw new Error(`${r.ma} ${r.loi}\n${sql}`); return r.ok; };

  /** Phòng, khách và hợp đồng đang ở. */
  async function hopDong({ coc = 2_000_000, gia = 1_500_000 } = {}) {
    const k = ++so, [phong, khach, hd] = [k * 10, k * 10 + 1, k * 10 + 2].map(id);
    await n.pool.query(`INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES('${phong}','${CTY}','${TOA}','P${k}',${gia},${coc})`);
    await n.pool.query(`INSERT INTO public.tenants(id,organization_id,user_id,full_name,phone) VALUES('${khach}','${CTY}','${CHU}','Khách thử ${k}','0900000${k}')`);
    await n.pool.query(`INSERT INTO public.contracts(id,organization_id,user_id,tenant_id,room_id,contract_number,status,signed_date,start_date,end_date,rent_price,total_deposit)
      VALUES('${hd}','${CTY}','${CHU}','${khach}','${phong}','HD-THU-${k}','ACTIVE','${homNay(-200)}','${homNay(-200)}','${homNay(165)}',${gia},${coc})`);
    return { hd, phong, khach, ten: `HD-THU-${k}` };
  }
  /** Hoá đơn tháng đã duyệt, chưa thu đồng nào. */
  async function hoaDon(tien, h) {
    h ??= await hopDong();
    const hoa = id(++so * 10);
    await n.pool.query(`INSERT INTO public.invoices(id,organization_id,user_id,building_id,contract_id,room_id,billing_month,due_date,status,subtotal,total_amount) VALUES('${hoa}','${CTY}','${CHU}','${TOA}','${h.hd}','${h.phong}','${KY.slice(0, 7)}','${homNay(5)}','APPROVED',${tien},${tien})`);
    return hoa;
  }
  /** Phiếu thu cọc, vào sổ ngay vì người thu đang giữ sổ. `h.hd` trống là cọc giữ chỗ. */
  async function thuCoc(h, tien, soQuy = SO_A, nguoi = GIU_AB) {
    return (await goi(nguoi, `SELECT to_jsonb(public.create_income_expense_v1('INCOME','Thu cọc thử',$1,$2,$3,$4,'Khách thử',NULL,NULL,$5,'[]'::jsonb,false,NULL,$6,$7::jsonb,$8)) r`,
      [TOA, h.phong, h.khach, h.hd, soQuy, homNay(-2), JSON.stringify([{ income_expense_type_id: LOAI_COC, quantity: 1, unit_price: tien, start_date: homNay(-2), end_date: homNay(-2) }]), maBam()])).id;
  }

  // ── Hồ sơ gốc của từng nguồn. Mỗi phép trả { ie, hoSo }: phiếu vừa lập, và phép đọc trạng thái hồ sơ gốc để so trước với sau.
  const cotHoaDon = 'SELECT status "trangThai", paid_amount::int "daThu", remaining_amount::int "conNo" FROM public.invoices WHERE id=$1';
  const xemHoaDon = (hoa) => chay(cotHoaDon, [hoa]);
  const cocDaThu = async (h) => Number((await chay('SELECT deposit_paid FROM public.contracts WHERE id=$1', [h.hd])).deposit_paid);

  /** Nhân viên mới, bảng lương tháng này đã chốt và chưa trả đồng nào. `tra` là câu bấm Trả lương của màn Lương. */
  async function bangLuong(thucNhan = 5_000_000) {
    const nv = id(++so * 10);
    await n.pool.query(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES('${nv}','nv${so}@vi-du.test','{"full_name":"Nhân viên ${so}"}'); INSERT INTO public.profiles(id,full_name) VALUES('${nv}','Nhân viên ${so}');
      INSERT INTO public.organization_memberships(organization_id,user_id,member_type,status,valid_from) VALUES('${CTY}','${nv}','STAFF','ACTIVE','2020-01-01');
      INSERT INTO public.salary_monthly(user_id,staff_id,period_month,status,organization_id,take_home,base_salary,gross_total) VALUES('${CHU}','${nv}','${KY}','LOCKED','${CTY}',${thucNhan},${thucNhan},${thucNhan})`);
    const tra = async (nguoi, tien, soQuy, them = {}) => ['SELECT public.thu_chi_tra_luong_v1($1::jsonb) r',
      [JSON.stringify({ staffId: nv, periodMonth: KY, takeHome: tien, cashbookId: soQuy, paidOn: homNay(), idempotencyKey: maBam(), attachmentUrls: [await n.anh(nguoi)], ...them })]];
    /** Lập phiếu lương mà chưa chi, đúng hàm trợ lý AI gọi (copilot_execute_salary_chi_luong_v1); tiền ra khi có người bấm Chi ở trang Thu chi. */
    const lapSan = async (tien, soQuy = SO_B) => (await goi(CHU, 'SELECT public.salary_payout_v1($1,$2,$3,$4,$5,NULL,$6,NULL,NULL)::jsonb r', [nv, KY, tien, soQuy, homNay(), maBam()])).salary_voucher_id;
    return { nv, tra, lapSan, hoSo: async () => { const r = await chay('SELECT paid, payout_voucher_id FROM public.salary_monthly WHERE staff_id=$1', [nv]); return { daTra: Number(r.paid), phieu: r.payout_voucher_id }; } };
  }

  const nguon = {
    /** Hoa hồng môi giới đúng bậc của toà, lập từ hợp đồng. */
    async hoaHong(nguoi = CHU) {
      const h = await hopDong(), lap = async () => (await goi(nguoi, "SELECT public.create_commission_voucher($1,'broker',$2,$3) r", [h.hd, HOA_HONG, homNay()])).id;
      return { ie: await lap(), tien: HOA_HONG, lapLai: lap, hoSo: async () => (await chay("SELECT count(*)::int c FROM public.income_expenses WHERE contract_id=$1 AND commission_kind='broker' AND approval_status<>'CANCELLED' AND deleted_at IS NULL", [h.hd])).c };
    },
    /** Hoàn cọc cho khách trả phòng: cọc 2.000.000, trừ hư hỏng 500.000. */
    async hoanKhach() {
      const h = await hopDong(), kt = id(++so * 10);
      await thuCoc(h, 2_000_000);
      await n.pool.query(`INSERT INTO public.contract_terminations(id,organization_id,user_id,contract_id,termination_date,actual_move_out_date,termination_type,total_deposit,damage_fee,refund_method,status)
        VALUES('${kt}','${CTY}','${CHU}','${h.hd}','${homNay()}','${homNay()}','NORMAL',2000000,500000,'TK','APPROVED')`);
      const { obligationId } = await goi(CHU, 'SELECT public.record_termination_refund_obligation_v1($1) r', [kt]);
      const lap = async () => (await goi(CHU, 'SELECT public.create_termination_refund_voucher_v1($1) r', [obligationId])).voucherId;
      return { ie: await lap(), tien: 1_500_000, lapLai: lap, hoSo: () => cocDaThu(h) };
    },
    /** Hoá đơn 900.000 thu đủ rồi giảm còn 600.000: hoàn đúng 300.000 khách nộp dư. */
    async hoanHoaDon() {
      const hoa = await hoaDon(900_000);
      await thuHoaDon(hoa, 900_000, SO_B);
      await n.pool.query('UPDATE public.invoices SET total_amount=600000 WHERE id=$1', [hoa]);
      const lap = async () => (await goi(CHU, "SELECT public.create_invoice_refund_obligation_v2($1,300000,'khách trả phòng sớm','REFUND_CONTRA_REVENUE',$2) r", [hoa, maBam()])).refundVoucherId;
      const ie = await lap();
      return { ie, tien: 300_000, lapLai: lap, hoSo: async () => (await chay('SELECT reservation_state s FROM app_private.invoice_refund_reservations WHERE refund_voucher_id=$1', [ie])).s };
    },
    /** Tiền điện của toà. Người đóng giữ sổ và có ảnh nên vào Đã chi ngay lúc lập. */
    async dien(nguoi = GIU_AB, soQuy = SO_A) {
      const ma = id(++so * 10);
      await n.pool.query(`INSERT INTO public.building_utility_accounts(id,building_id,organization_id,utility_type,provider_code,user_id) VALUES('${ma}','${TOA}','${CTY}','ELECTRIC','PE${so}','${CHU}')`);
      const lap = async () => (await goi(nguoi, "SELECT public.pay_utility_bill($1,'ELECTRIC',450000,$2,$3,NULL,NULL,$4,$5,$6) r", [TOA, KY.slice(0, 7), homNay(), soQuy, JSON.stringify([await n.anh(nguoi)]), ma])).voucher_id;
      return { ie: await lap(), tien: 450_000, lapLai: lap, hoSo: async () => null };
    },
    /** Chia lợi nhuận cho một cổ đông mới từ Sổ B, chờ chủ công ty bấm Chi. */
    async loiNhuan() {
      const cd = id(++so * 10);
      await n.pool.query(`INSERT INTO public.shareholders(id,organization_id,user_id,name) VALUES('${cd}','${CTY}','${CHU}','Cổ đông ${so}')`);
      const lap = async () => (await goi(CHU, 'SELECT public.shareholder_profit_ledger_payout_v1($1,300000,$2,$3,NULL,true,$4) r', [cd, SO_B, homNay(), maBam()])).voucher_id;
      return { ie: await lap(), tien: 300_000, lapLai: lap, hoSo: async () => { const { r } = await chay("SELECT app_private.profit_ledger_balance_v1($1,'SHAREHOLDER',$2) r", [CTY, cd]); return { cho: r.payouts_pending, daChia: r.payouts_approved }; } };
    },
    /** Khách bỏ cọc 2.000.000: một phiếu doanh thu, một phiếu cấn trừ, một hoá đơn bỏ cọc; không có tiền ra vào. */
    async boCoc() {
      const h = await hopDong();
      await thuCoc(h, 2_000_000);
      const r = await goi(CHU, 'SELECT public.terminate_contract_forfeit($1,$2) r', [h.hd, homNay()]);
      return { ie: r.pending_income_voucher_id, ieCan: r.pending_expense_voucher_id, hoSo: async () => ({ hoaDon: await xemHoaDon(r.invoice_id), coc: await cocDaThu(h), hopDong: (await chay('SELECT status FROM public.contracts WHERE id=$1', [h.hd])).status }) };
    },
    /** Khách đổi ý trả lại cọc giữ chỗ 1.000.000, tiền hoàn ra từ Sổ A. */
    async hoanGiuCho() {
      const h = await hopDong(), goc = await thuCoc({ ...h, hd: null }, 1_000_000);
      const xem = await goi(GIU_AB, 'SELECT public.preview_reservation_settlement_v1($1) r', [goc]);
      const s = await goi(GIU_AB, 'SELECT public.settle_reservation_deposit_v1($1::jsonb) r', [JSON.stringify({ voucherId: goc, refundAmount: 1_000_000, refundMode: 'LATER', settlementDate: homNay(), reasonCode: 'CHANGED_MIND', reasonText: 'khách đổi ý', idempotencyKey: maBam(), basisFingerprint: xem.fingerprint })]);
      const lap = async () => (await goi(GIU_AB, 'SELECT public.pay_reservation_refund_v1($1::jsonb) r', [JSON.stringify({ settlementId: s.id, accountId: SO_A, paidOn: homNay(), idempotencyKey: maBam() })])).refundVoucherId;
      return { ie: await lap(), goc, tien: 1_000_000, lapLai: lap, hoSo: async () => (await chay('SELECT app_private.reservation_settlement_json_v1($1) r', [s.id])).r.refundState };
    },
  };

  /** Một lần thu tiền hoá đơn như màn Thu tiền, vào một hay nhiều sổ: Sổ A là tiền mặt, Sổ B là chuyển khoản. Trả các mã phiếu thu theo thứ tự. */
  async function thuNhieuSo(hoa, cac, nguoi = GIU_AB) {
    const { daThu } = await xemHoaDon(hoa);
    const r = await goi(nguoi, "SELECT public.record_invoice_collection_v5($1,$2,$3::jsonb,'REJECT',false,NULL,NULL,$4,$5) r",
      [hoa, homNay(), JSON.stringify(cac.map(([soQuy, tien]) => ({ payment_method: soQuy === SO_A ? 'TM' : 'TK', gross_amount: tien, account_id: soQuy }))), daThu, maBam()]);
    return r.tenders.map((t) => t.voucher_id);
  }
  const thuHoaDon = async (hoa, tien, soQuy = SO_A, nguoi = GIU_AB) => (await thuNhieuSo(hoa, [[soQuy, tien]], nguoi))[0];

  // ── Phép đo
  /** Số dư mọi sổ của công ty, theo tên sổ. */
  const cacSo = async () => Object.fromEntries((await n.pool.query(`SELECT a.name,COALESCE(sum(l.signed_amount),0) t FROM public.accounts a LEFT JOIN public.income_expense_posting_lines l ON l.account_id=a.id
    WHERE a.organization_id=$1 GROUP BY a.id,a.name`, [CTY])).rows.map((r) => [r.name, Number(r.t)]));
  /** Những sổ đã đổi so với lần đo `truoc`, và đổi bao nhiêu. Rỗng là không sổ nào đổi. */
  const doiSo = async (truoc) => Object.fromEntries(Object.entries(await cacSo()).map(([ten, t]) => [ten, t - truoc[ten]]).filter(([, t]) => t));
  /** Mọi thứ một lần bấm có thể đổi: phiếu, bút toán, số dư mọi sổ, hồ sơ gốc, và số phiếu của công ty. */
  const chup = async (x) => ({ phieu: await n.phieu(x.ie), butToan: await n.butToan(x.ie), so: await cacSo(), hoSo: await x.hoSo?.(), soPhieu: (await chay('SELECT count(*)::int c FROM public.income_expenses WHERE organization_id=$1', [CTY])).c });
  /** Nút Hoàn tác hoặc Huỷ của người đó, trên phiếu trong câu bấm, có sáng không. undefined: câu bấm không phải hai nút này, hoặc người đó không thấy phiếu. */
  async function nutSang(nguoi, [sql, [dau]]) {
    const nut = sql.includes('thu_chi_huy_v1') ? 'cancel' : sql.includes('thu_chi_hoan_tac_v1') ? 'undo' : null;
    return nut ? (await n.bam(nguoi, lenh.thaoTac(JSON.parse(dau).voucherId))).ok?.[0]?.[nut].allowed : undefined;
  }
  /** Bấm bị từ chối bằng đúng mã đó, nút tương ứng cũng tắt, và không để lại dấu vết nào. */
  async function tuChoi(ma, nguoi, cau, x) {
    const truoc = await chup(x);
    assert.notEqual(await nutSang(nguoi, cau), true, 'hàm ghi phải từ chối mà nút lại sáng');
    const r = await n.bam(nguoi, cau);
    assert.equal(r.ma, ma, `phải bị từ chối bằng ${ma}, nhận ${JSON.stringify(r)}`);
    assert.deepEqual(await chup(x), truoc);
    return r;
  }
  /** Bấm được và nút tương ứng đang sáng (phiếu đã huỷ thì nút tắt, bấm lại vẫn êm). Gửi lại y nguyên câu đó thì nhận đúng câu trả lời cũ và không đổi gì thêm. */
  async function bamDuoc(nguoi, cau, x) {
    if ((await n.phieu(x.ie)).duyet !== 'CANCELLED') assert.notEqual(await nutSang(nguoi, cau), false, 'hàm ghi cho bấm mà nút lại tắt');
    const r = await n.bam(nguoi, cau);
    assert.equal(r.loi, undefined, r.loi);
    const sau = await chup(x);
    assert.deepEqual(await n.bam(nguoi, cau), r);
    assert.deepEqual(await chup(x), sau);
    return r.ok;
  }
  return { ...n, chay, goiHoSo: goi, hopDong, hoaDon, thuCoc, thuHoaDon, thuNhieuSo, xemHoaDon, cocDaThu, bangLuong, nguon, cacSo, doiSo, tuChoi, bamDuoc };
}
