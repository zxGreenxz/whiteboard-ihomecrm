// Phiếu THU, bỏ cọc và bàn giao tiền qua lõi thu chi (20261224204938). Chạy trên PostgreSQL thật; phiếu lập bằng đúng RPC màn hình gọi
// (mot-duong-thu-chi-ho-so.mjs).
//
// Điều cần giữ: huỷ một khoản thu thì sổ, hoá đơn, cọc hợp đồng cùng về; tiền đang nằm trong một phiên bàn giao thì không ai rút riêng được; phiên chỉ
// huỷ khi người kia xác nhận. Không ghim câu chữ báo lỗi.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHU, CTY, GIU_A, GIU_AB, LAP, NGOAI, SO_A, SO_B, TOA, homNay, lenh, maBam } from './mot-duong-thu-chi-nen.mjs';
import { SO_GIAO, SO_NHAN, moHoSo } from './mot-duong-thu-chi-ho-so.mjs';

vi.setConfig({ testTimeout: 30_000 });

let n;
beforeAll(async () => {
  n = await moHoSo({goc: ['public.get_income_expense_layer_stats', 'public.terminate_contract_forfeit_with_credit_v1',
    'public.set_forfeit_voucher_kqkd_v1', 'public.verify_income_expense_v1', 'public.annotate_income_expense_v1',
    'public.change_collection_tender_method_v1']});
  // Nền nạp CREATE FUNCTION. Nạp thêm bản vá tại chỗ về chân doanh thu bỏ cọc khi chủ bỏ hạch toán.
  const sql = readFileSync('supabase/migrations/20260827140000_chu_cong_ty_doi_co_kqkd_phieu_bo_coc.sql', 'utf8');
  const [va] = sql.match(/DO \$va_assert\$[\s\S]*?\$va_assert\$;/);
  await n.pool.query(va);
}, 90_000);
afterAll(async () => { await n?.dong(); }, 60_000);

const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };
const luocTat = async (viec) => { await n.batMotDuong(false); try { await viec(); } finally { await n.batMotDuong(true); } };
const CHUA_THU = { trangThai: 'APPROVED', daThu: 0, conNo: 900_000 };
const DA_HUY = { duyet: 'CANCELLED', so: 'REVERSED' };

/** Hoá đơn 900.000 và các lần thu theo thứ tự. */
async function daThu(...cac) {
  const hoa = await n.hoaDon(900_000), truoc = await n.cacSo(), phieu = [];
  for (const [soQuy, tien] of cac) phieu.push({ ie: await n.thuHoaDon(hoa, tien, soQuy), hoSo: () => n.xemHoaDon(hoa) });
  return { hoa, truoc, phieu };
}

describe('huỷ khoản thu hoá đơn', () => {
  it('sổ trừ lại đúng số đã thu, hoá đơn nợ lại, và thu lại được', async () => {
    const { hoa, truoc, phieu: [x] } = await daThu([SO_A, 500_000]);
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ A': 500_000 });
    expect(await n.xemHoaDon(hoa)).toEqual({ trangThai: 'PARTIAL_PAID', daThu: 500_000, conNo: 400_000 });
    expect(await n.bamDuoc(CHU, lenh.huy(x.ie), x)).toMatchObject({ mode: 'THU', changed: true, alsoCancelled: [] });
    expect(await n.phieu(x.ie)).toMatchObject(DA_HUY);
    expect(await n.butToan(x.ie)).toEqual(['POSTING 500000 Sổ A', 'REVERSAL -500000 Sổ A']);
    expect(await n.doiSo(truoc)).toEqual({});
    expect(await n.xemHoaDon(hoa)).toEqual(CHUA_THU);
    expect(await n.bamDuoc(CHU, lenh.huy(x.ie), x)).toMatchObject({ changed: false });
    await n.thuHoaDon(hoa, 900_000);
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ A': 900_000 });
  });

  it('còn khoản thu mới hơn thì phải huỷ khoản đó trước', async () => {
    const { hoa, truoc, phieu: [mot, hai] } = await daThu([SO_A, 300_000], [SO_B, 200_000]);
    await n.tuChoi('55000', CHU, lenh.huy(mot.ie), mot);
    xong(await n.bam(CHU, lenh.huy(hai.ie)));
    expect(await n.xemHoaDon(hoa)).toMatchObject({ daThu: 300_000, conNo: 600_000 });
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ A': 300_000 });
    xong(await n.bam(CHU, lenh.huy(mot.ie)));
    expect(await n.xemHoaDon(hoa)).toEqual(CHUA_THU);
    expect(await n.doiSo(truoc)).toEqual({});
  });

  it('một lần thu vào hai sổ: huỷ một phiếu là huỷ cả hai, mỗi sổ trả đúng phần của mình', async () => {
    const hoa = await n.hoaDon(900_000), truoc = await n.cacSo(), [mat, chuyen] = await n.thuNhieuSo(hoa, [[SO_A, 300_000], [SO_B, 600_000]]);
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ A': 300_000, 'Sổ B': 600_000 });
    const kq = await n.bamDuoc(CHU, lenh.huy(mat), { ie: mat, hoSo: () => n.xemHoaDon(hoa) });
    expect(kq.alsoCancelled.map((k) => k.voucherId)).toEqual([chuyen]);
    for (const ie of [mat, chuyen]) expect(await n.phieu(ie)).toMatchObject(DA_HUY);
    expect(await n.doiSo(truoc)).toEqual({});
    expect(await n.xemHoaDon(hoa)).toEqual(CHUA_THU);
  });

  it('phiếu thu không hoàn tác; người không đứng tên phiếu và người công ty khác không huỷ được, kể cả khi công tắc tắt', async () => {
    const { phieu: [x] } = await daThu([SO_A, 500_000]);
    await n.tuChoi('55000', CHU, lenh.hoanTac(x.ie), x);
    const thuHuy = async () => { await n.tuChoi('42501', GIU_A, lenh.huy(x.ie), x); await n.tuChoi('P0002', NGOAI, lenh.huy(x.ie), x); };
    await thuHuy();
    await luocTat(thuHuy);
  });

  it('công tắc tắt: huỷ khoản thu vẫn đưa sổ và hoá đơn về cùng nhau', () => luocTat(async () => {
    const { hoa, truoc, phieu: [mot, hai] } = await daThu([SO_A, 300_000], [SO_B, 200_000]);
    await n.tuChoi('55000', CHU, lenh.huy(mot.ie), mot);
    for (const x of [hai, mot]) await n.bamDuoc(CHU, lenh.huy(x.ie), x);
    expect(await n.doiSo(truoc)).toEqual({});
    expect(await n.xemHoaDon(hoa)).toEqual(CHUA_THU);
  }));
});

describe('cọc hợp đồng', () => {
  it('huỷ phiếu thu cọc: sổ trừ lại, cọc đã thu của hợp đồng tính lại', async () => {
    const h = await n.hopDong(), truoc = await n.cacSo(), giu = await n.thuCoc(h, 1_200_000), bo = { ie: await n.thuCoc(h, 800_000, SO_B), hoSo: () => n.cocDaThu(h) };
    expect(await n.cocDaThu(h)).toBe(2_000_000);
    expect(await n.bamDuoc(CHU, lenh.huy(bo.ie), bo)).toMatchObject({ mode: 'THU', changed: true });
    expect(await n.cocDaThu(h)).toBe(1_200_000);
    expect(await n.phieu(giu)).toMatchObject({ duyet: 'APPROVED', so: 'POSTED' });
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ A': 1_200_000 });
  });

  it('hoàn tác phiếu thu cọc: công tắc bật thì từ chối, tắt thì vẫn được như trước', async () => {
    const h = await n.hopDong(), truoc = await n.cacSo(), x = { ie: await n.thuCoc(h, 1_200_000), hoSo: () => n.cocDaThu(h) };
    await n.tuChoi('55000', CHU, lenh.hoanTac(x.ie), x);
    await luocTat(async () => { await n.bamDuoc(GIU_AB, lenh.hoanTac(x.ie), x); });
    expect(await n.phieu(x.ie)).toMatchObject({ duyet: 'APPROVED', so: 'REVERSED' });
    expect(await n.doiSo(truoc)).toEqual({});
  });
});

describe('bỏ cọc', () => {
  const canTruVaThu = (x) => Promise.all([x.ie, x.ieCan].map((ie) => n.phieu(ie)));

  // Dùng cửa có bản chụp. Hàm ba tham số trước đây bỏ qua dữ liệu cần để lùi.
  const boCoc = async () => {
    const h = await n.hopDong();
    await n.thuCoc(h, 2_000_000);
    const { termination: r } = await n.goiHoSo(CHU,
      "SELECT public.terminate_contract_forfeit_with_credit_v1($1,$2,'[]',$3) r", [h.hd, homNay(), maBam()]);
    return { ie: r.pending_income_voucher_id, ieCan: r.pending_expense_voucher_id, hoSo: async () => ({
      hoaDon: await n.xemHoaDon(r.settlement_invoice_id), coc: await n.cocDaThu(h),
      hopDong: (await n.chay('SELECT status FROM public.contracts WHERE id=$1', [h.hd])).status,
    }) };
  };

  it.each([['phiếu doanh thu', 'bật'], ['phiếu cấn trừ', 'bật'], ['phiếu doanh thu', 'tắt']])('huỷ từ %s, công tắc %s: cả cặp cùng huỷ, hợp đồng và cọc trở về như trước, sổ không đổi', async (ten, congTac) => {
    const x = await boCoc(), truoc = await n.cacSo(), [dau, kia] = ten === 'phiếu cấn trừ' ? ['ieCan', 'ie'] : ['ie', 'ieCan'];
    expect(await x.hoSo()).toEqual({ hoaDon: { trangThai: 'PAID', daThu: 2_000_000, conNo: 0 }, coc: 0, hopDong: 'TERMINATED' });
    const huy = async () => {
      const kq = await n.bamDuoc(CHU, lenh.huy(x[dau]), x);
      expect(kq).toMatchObject({ mode: 'BO_COC', changed: true });
      expect(kq.alsoCancelled.map((k) => k.voucherId)).toEqual([x[kia]]);
    };
    await (congTac === 'tắt' ? luocTat(huy) : huy());
    expect(await canTruVaThu(x)).toMatchObject([{ duyet: 'CANCELLED' }, { duyet: 'CANCELLED' }]);
    expect([...await n.butToan(x.ie), ...await n.butToan(x.ieCan)]).toEqual([]);
    expect(await n.doiSo(truoc)).toEqual({});
    expect(await x.hoSo()).toEqual({ hoaDon: { trangThai: 'CANCELLED', daThu: 0, conNo: 2_000_000 }, coc: 2_000_000, hopDong: 'ACTIVE' });
    // Lý do huỷ ghi cho cả hai phiếu.
    expect(await n.chay('SELECT count(*)::int c FROM app_private.income_expense_cancellations WHERE income_expense_id=ANY($1)', [[x.ie, x.ieCan]])).toEqual({ c: 2 });
  });

  it('đổi KQKD, đánh dấu đã kiểm, thêm ảnh, ghi chú và bàn giao phiếu cọc rồi vẫn lùi đúng tiền',async()=>{
    const h=await n.hopDong();
    const goc=await n.thuCoc(h,2_000_000,SO_GIAO,GIU_A);
    const {termination:r}=await n.goiHoSo(CHU,"SELECT public.terminate_contract_forfeit_with_credit_v1($1,$2,'[]',$3) r",[h.hd,homNay(),maBam()]);
    const thu=r.pending_income_voucher_id;
    const kqkd=()=>n.chay('SELECT counts_in_business_result, business_result_accounting FROM public.income_expenses WHERE id=$1',[thu]);
    expect((await kqkd()).counts_in_business_result).toBe(true);
    await n.goiHoSo(CHU,"SELECT public.set_forfeit_voucher_kqkd_v1($1,false,'Chủ bỏ hạch toán doanh thu') r",[thu]);
    expect(await kqkd()).toEqual({counts_in_business_result:false,business_result_accounting:false});
    await n.goiHoSo(CHU,"SELECT public.verify_income_expense_v1($1,'Đã kiểm tiền cọc',true) r",[goc]);
    const anh=await n.anh(CHU);
    await n.goiHoSo(CHU,"SELECT public.annotate_income_expense_v1($1,$2::jsonb,NULL,'Đã nhận ảnh cọc','REPLACE',$3) r",[goc,JSON.stringify([anh]),maBam()]);
    const {id}=await n.goiHoSo(GIU_A,'SELECT public.create_cash_handover($1,$2,NULL) r',[GIU_AB,[goc]]);
    await n.goiHoSo(GIU_AB,'SELECT public.confirm_cash_handover($1,$2) r',[id,SO_NHAN]);
    const truoc=await n.cacSo();
    await n.goiHoSo(CHU,"SELECT public.reverse_contract_forfeit_v1($1,'Lùi sau bàn giao',$2,false) r",[h.hd,maBam()]);
    expect(await n.chay('SELECT verified_by,notes,attachments,handover_id FROM public.income_expenses WHERE id=$1',[goc]))
      .toEqual({verified_by:CHU,notes:'Đã nhận ảnh cọc',attachments:[anh],handover_id:id});
    expect(await n.cocDaThu(h)).toBe(2_000_000);
    expect(await n.doiSo(truoc)).toEqual({});
  });

  it('đổi tiền mặt sang chuyển khoản trên dòng thu cọc rồi lùi không đổi lại sổ',async()=>{
    // Lập tờ nháp có dòng cọc trước khi duyệt, lúc duyệt bảng phân bổ được chốt.
    const h=await n.hopDong();
    const {id:hoa}=await n.chay(`INSERT INTO public.invoices(organization_id,user_id,building_id,contract_id,room_id,billing_month,due_date,status,subtotal,total_amount)
      VALUES($1,$2,$3,$4,$5,$6,$7,'DRAFT',2000000,2000000) RETURNING id`,[CTY,CHU,TOA,h.hd,h.phong,homNay().slice(0,7),homNay(5)]);
    await n.pool.query(`INSERT INTO public.invoice_items(invoice_id,organization_id,type,description,unit_price,quantity,coefficient,amount,sort_order,accounting_class)
      VALUES($1,$2,'OTHER','Cọc',2000000,1,1,2000000,1,'DEPOSIT')`,[hoa,CTY]);
    await n.pool.query("UPDATE public.invoices SET status='APPROVED' WHERE id=$1",[hoa]);
    const goc=await n.thuHoaDon(hoa,2_000_000);
    const {id}=await n.chay('SELECT id FROM public.invoice_payment_tenders WHERE voucher_id=$1',[goc]);
    expect(await n.cocDaThu(h)).toBe(2_000_000);
    await n.goiHoSo(CHU,"SELECT public.terminate_contract_forfeit_with_credit_v1($1,$2,'[]',$3) r",[h.hd,homNay(),maBam()]);
    await n.goiHoSo(GIU_AB,"SELECT public.change_collection_tender_method_v1($1,'TK',$2,'Đổi sang chuyển khoản',$3) r",[id,SO_B,maBam()]);
    const truoc=await n.cacSo();
    await n.goiHoSo(CHU,"SELECT public.reverse_contract_forfeit_v1($1,'Lùi sau đổi sổ',$2,false) r",[h.hd,maBam()]);
    expect(await n.chay('SELECT account_id FROM public.income_expenses WHERE id=$1',[goc])).toEqual({account_id:SO_B});
    expect(await n.cocDaThu(h)).toBe(2_000_000);
    expect(await n.doiSo(truoc)).toEqual({});
  });

  it('cần quyền duyệt phiếu ở toà; không hoàn tác được', async () => {
    const x = await boCoc();
    for (const ie of [x.ie, x.ieCan]) {
      for (const nguoi of [GIU_A, LAP]) await n.tuChoi('42501', nguoi, lenh.huy(ie), x);
      await n.tuChoi('P0002', NGOAI, lenh.huy(ie), x);
      await n.tuChoi('55000', CHU, lenh.hoanTac(ie), x);
    }
  });
});

describe('bàn giao tiền', () => {
  const goi = (nguoi, ten, ...thamSo) => n.goiHoSo(nguoi, `SELECT public.${ten}(${thamSo.map((_, i) => `$${i + 1}`).join(',')}) r`, thamSo);
  /** Người giữ «Sổ người giao» thu cọc 800.000, chi 200.000, rồi giao 600.000 còn lại cho người giữ «Sổ người nhận»; đã nhận. */
  async function daGiao() {
    const h = await n.hopDong(), truoc = await n.cacSo(), goc = await n.thuCoc(h, 800_000, SO_GIAO, GIU_A), chi = xong(await n.lap({ nguoi: GIU_A, so: SO_GIAO, tien: 200_000 })).id;
    expect(await n.doiSo(truoc)).toEqual(O_NGUOI_GIAO);
    const { id } = await goi(GIU_A, 'create_cash_handover', GIU_AB, [goc, chi], null);
    await goi(GIU_AB, 'confirm_cash_handover', id, SO_NHAN);
    const { rows } = await n.pool.query('SELECT id FROM public.income_expenses WHERE handover_transfer_id=$1 AND organization_id=$2 ORDER BY type', [id, CTY]);
    const [ra, vao] = rows.map((r) => r.id);
    return { id, goc, chi, ie: ra, vao, truoc, hoSo: async () => ({ ...await n.chay('SELECT status, cancel_requested_by xin FROM public.cash_handovers WHERE id=$1', [id]), goc: await n.phieu(goc), vao: await n.phieu(vao) }) };
  }
  const O_NGUOI_NHAN = { 'Sổ người nhận': 600_000 }, O_NGUOI_GIAO = { 'Sổ người giao': 600_000 };

  it('huỷ là gửi yêu cầu: tiền đứng yên tới khi người kia xác nhận, xác nhận xong mới về sổ người giao', async () => {
    const x = await daGiao();
    expect(await n.doiSo(x.truoc)).toEqual(O_NGUOI_NHAN);
    expect(await n.bamDuoc(GIU_A, lenh.huy(x.ie), x)).toMatchObject({ mode: 'BAN_GIAO', pending: true, changed: true });
    expect(await n.doiSo(x.truoc)).toEqual(O_NGUOI_NHAN);
    expect(await x.hoSo()).toMatchObject({ status: 'CONFIRMED', xin: GIU_A });
    // Đang chờ thì không xin thêm được từ phía nào.
    for (const nguoi of [GIU_A, GIU_AB]) await n.tuChoi('55000', nguoi, lenh.huy(x.vao), x);
    await goi(GIU_AB, 'confirm_cancel_handover', x.id);
    expect(await n.doiSo(x.truoc)).toEqual(O_NGUOI_GIAO);
    expect(await x.hoSo()).toMatchObject({ status: 'CANCELLED', goc: { duyet: 'APPROVED', so: 'POSTED' }, vao: { duyet: 'CANCELLED' } });
    expect(await n.phieu(x.ie)).toMatchObject({ duyet: 'CANCELLED' });
    // Phiên hết thì hai phiếu gốc lại huỷ được như thường.
    for (const ie of [x.goc, x.chi]) xong(await n.bam(CHU, lenh.huy(ie)));
    expect(await n.doiSo(x.truoc)).toEqual({});
  });

  it('ô tổng Thu, Chi của trang Thu chi không cộng phiếu bàn giao; danh sách vẫn có, và xem riêng một sổ thì vẫn là tiền ra vào sổ đó', async () => {
    const tong = async (so = null) => {
      const r = xong(await n.bam(CHU, ["SELECT to_jsonb(s) r FROM public.get_income_expense_layer_stats(p_start_date=>$1,p_end_date=>$2,p_posting=>'POSTED',p_account_id=>$3) s", [homNay(-5), homNay(), so]]));
      return [Number(r.cash_income), Number(r.cash_expense)];
    };
    const [chung, soNhan] = [await tong(), await tong(SO_NHAN)], x = await daGiao();
    // Thu cọc 800.000 và chi 200.000 là tiền với bên ngoài; 600.000 bàn giao thì không.
    expect(await tong()).toEqual([chung[0] + 800_000, chung[1] + 200_000]);
    expect(await tong(SO_NHAN)).toEqual([soNhan[0] + 600_000, soNhan[1]]);
    expect(xong(await n.bam(CHU, ['SELECT count(*)::int r FROM public.phieu_thu_chi_v1 WHERE id = ANY ($1) AND NOT phieu_noi_bo', [[x.ie, x.vao]]]))).toBe(2);
  });

  it('người kia từ chối thì phiên còn nguyên, và xin lại được từ phía người nhận', async () => {
    const x = await daGiao();
    xong(await n.bam(GIU_A, lenh.huy(x.ie)));
    await goi(GIU_AB, 'reject_cancel_handover', x.id);
    expect(await x.hoSo()).toMatchObject({ status: 'CONFIRMED', xin: null });
    expect(await n.doiSo(x.truoc)).toEqual(O_NGUOI_NHAN);
    xong(await n.bam(GIU_AB, lenh.huy(x.vao)));
    await goi(GIU_A, 'confirm_cancel_handover', x.id);
    expect(await n.doiSo(x.truoc)).toEqual(O_NGUOI_GIAO);
  });

  it.each(['bật', 'tắt'])('công tắc %s: chỉ hai người trong phiên xin huỷ được; phiếu nằm trong phiên không ai huỷ hay hoàn tác riêng', async (congTac) => {
    const x = await daGiao();
    const thu = async () => {
      for (const ie of [x.ie, x.vao]) await n.tuChoi('42501', CHU, lenh.huy(ie), x);
      await n.tuChoi('P0002', NGOAI, lenh.huy(x.ie), x);
      await n.tuChoi('55000', GIU_A, lenh.hoanTac(x.ie), x);
      for (const nguoi of [CHU, GIU_A]) for (const cau of [lenh.huy(x.goc), lenh.huy(x.chi), lenh.hoanTac(x.chi)]) await n.tuChoi('55000', nguoi, cau, x);
    };
    await (congTac === 'tắt' ? luocTat(thu) : thu());
    expect(await n.doiSo(x.truoc)).toEqual(O_NGUOI_NHAN);
  });

  it('mới gửi, người kia chưa nhận: phiếu trong phiên đã bị giữ', async () => {
    const h = await n.hopDong(), truoc = await n.cacSo(), ie = await n.thuCoc(h, 800_000, SO_GIAO, GIU_A);
    await goi(GIU_A, 'create_cash_handover', GIU_AB, [ie], null);
    await n.tuChoi('55000', CHU, lenh.huy(ie), { ie });
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ người giao': 800_000 });
  });
});
