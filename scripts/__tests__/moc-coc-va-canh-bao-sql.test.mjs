// Mốc cọc theo toà và nợ Tâm (20261225064138), cài đặt cảnh báo thu chi (20261225071527), trên PostgreSQL thật với RPC, trigger và RLS lấy từ repo.
// Nền: mot-duong-thu-chi-ho-so.mjs. Mọi toà, khách, số tiền đều là GIẢ.
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHU, CTY, CTY_KHAC, GIU_A, GIU_AB, LAP, LOAI_CHI, NGOAI, NGUONG, SO_A, SO_B, TOA, TOA_KHAC, apMigration, homNay, id, lenh, maBam } from './mot-duong-thu-chi-nen.mjs';
import { moHoSo } from './mot-duong-thu-chi-ho-so.mjs';
import { thanHamSong } from '../lib/than-ham-song.mjs';

vi.setConfig({ testTimeout: 30_000 });
const migration = (duoi) => { const tep = readdirSync('supabase/migrations').find((f) => f.endsWith(duoi)); return { tep, sql: readFileSync(`supabase/migrations/${tep}`, 'utf8').replaceAll('\r', '') }; };
const [MOC, CANH_BAO] = ['_moc_coc_va_no_tam.sql', '_cai_dat_canh_bao_thu_chi.sql'].map(migration);

let n;
beforeAll(async () => {
  n = await moHoSo({ goc: ['public.moc_coc_bang_v1', 'public.moc_coc_chi_tiet_v1', 'public.moc_coc_dat_v1', 'app_private.autofill_org_strict',
    'public.thu_chi_canh_bao_cai_dat_v1', 'public.thu_chi_canh_bao_dat_v1', 'public.thu_chi_co_canh_bao_v1', 'public.set_ie_auto_approve_threshold_v1'] });
  // Hàm đã dựng theo thân đang sống; quyền và trigger thì lấy từ chính hai tệp.
  for (const { sql } of [MOC, CANH_BAO]) await apMigration(n.pool, sql);
}, 90_000);
afterAll(async () => { await n?.dong(); }, 60_000);
// Phần báo tin nuốt lỗi rồi chi tiếp: ca nào không cố ý làm hỏng thì không được có lỗi nào bị nuốt.
afterEach(() => { expect(n.loiNuot.splice(0)).toEqual([]); });

const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };

describe('mốc cọc', () => {
  const bang = (cty = CTY) => ['SELECT public.moc_coc_bang_v1($1) r', [cty]];
  const chiTiet = (toa, cty = CTY) => ['SELECT public.moc_coc_chi_tiet_v1($1,$2) r', [cty, toa]];
  const dat = (toa, { tinh = true, tien = null, ngay = null, ghiChu = null, cty = CTY } = {}) => ['SELECT public.moc_coc_dat_v1($1,$2,$3,$4,$5,$6) r', [cty, toa, tinh, tien, ngay, ghiChu]];
  const xemBang = async () => xong(await n.bam(CHU, bang()));
  const dongToa = async (toa) => (await xemBang()).rows.find((r) => r.buildingId === toa);
  const lichSu = async (toa) => xong(await n.bam(CHU, chiTiet(toa))).history;
  const soDong = async () => (await n.chay('SELECT count(*)::int c FROM app_private.moc_coc_toa')).c;

  let dem = 500;
  /** Toà mới của công ty thử, đang giữ `coc` tiền cọc giữ chỗ. */
  async function toaMoi(coc = 0) {
    const toa = id(++dem);
    await n.pool.query(`INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward) VALUES($1,$2,$3,$4,'-','-','-')`, [toa, CTY, CHU, `Toà cọc ${dem}`]);
    if (coc) await giuCho(coc, toa);
    return toa;
  }
  /** Phiếu cọc giữ chỗ một phòng mới của toà, vào sổ ngay. */
  async function giuCho(tien, toa = TOA) {
    const phong = id(++dem), { loai } = await n.chay("SELECT id loai FROM public.income_expense_types WHERE organization_id=$1 AND name='Tiền Cọc'", [CTY]);
    await n.pool.query('INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES($1,$2,$3,$4,1500000,0)', [phong, CTY, toa, `C${dem}`]);
    return (await n.goiHoSo(GIU_AB, `SELECT to_jsonb(public.create_income_expense_v1('INCOME','Cọc giữ chỗ thử',$1,$2,NULL,NULL,'Khách thử',NULL,NULL,$3,'[]'::jsonb,false,NULL,$4,$5::jsonb,$6)) r`,
      [toa, phong, SO_A, homNay(-2), JSON.stringify([{ income_expense_type_id: loai, quantity: 1, unit_price: tien, start_date: homNay(-2), end_date: homNay(-2) }]), maBam()])).id;
  }

  it('bỏ trống số tiền thì lấy số đang giữ và ngày hôm nay, nợ bằng 0; gửi lại y hệt không thêm dòng', async () => {
    const toa = await toaMoi(1_200_000);
    expect(await dongToa(toa)).toMatchObject({ held: 1_200_000, tracked: null, baseline: null, debt: null });
    const kq = xong(await n.bam(CHU, dat(toa)));
    expect(kq).toEqual({ buildingId: toa, tracked: true, baseline: 1_200_000, baselineDate: homNay() });
    expect(await dongToa(toa)).toMatchObject({ tracked: true, baseline: 1_200_000, baselineDate: homNay(), held: 1_200_000, debt: 0 });
    expect(xong(await n.bam(CHU, dat(toa)))).toEqual(kq);
    expect(await lichSu(toa)).toMatchObject([{ baseline: 1_200_000, tracked: true, by: 'Người Chủ' }]);
  });

  it('nợ = mốc trừ số đang giữ, âm được; khách đóng thêm cọc thì nợ đổi mà mốc đứng yên; lịch sử mới đứng trước', async () => {
    const toa = await toaMoi(1_200_000);
    xong(await n.bam(CHU, dat(toa, { tien: 5_000_000, ngay: homNay(-30), ghiChu: '  theo sổ cũ  ' })));
    expect(await dongToa(toa)).toMatchObject({ baseline: 5_000_000, baselineDate: homNay(-30), note: 'theo sổ cũ', debt: 3_800_000 });
    await giuCho(300_000, toa);
    expect(await dongToa(toa)).toMatchObject({ baseline: 5_000_000, held: 1_500_000, debt: 3_500_000 });
    // Cùng ghi chú, chỉ khác khoảng trắng: vẫn là gửi lại.
    xong(await n.bam(CHU, dat(toa, { tien: 5_000_000, ngay: homNay(-30), ghiChu: 'theo sổ cũ' })));
    xong(await n.bam(CHU, dat(toa, { tien: 1_000_000 })));
    expect(await dongToa(toa)).toMatchObject({ baseline: 1_000_000, debt: -500_000 });
    expect((await lichSu(toa)).map((h) => [h.baseline, h.note])).toEqual([[1_000_000, null], [5_000_000, 'theo sổ cũ']]);
  });

  it('toà «không tính» và toà chưa đặt mốc: nợ trống, không vào tổng', async () => {
    const { total: truoc } = await xemBang(), [tinh, khong, chua] = [await toaMoi(700_000), await toaMoi(900_000), await toaMoi(400_000)];
    xong(await n.bam(CHU, dat(tinh, { tien: 2_000_000 })));
    xong(await n.bam(CHU, dat(khong, { tien: 3_000_000 })));
    expect(xong(await n.bam(CHU, dat(khong, { tinh: false, tien: 3_000_000, ngay: homNay() })))).toMatchObject({ tracked: false, baseline: null, baselineDate: null });
    expect(await dongToa(khong)).toMatchObject({ tracked: false, held: 900_000, baseline: null, debt: null });
    expect(await dongToa(chua)).toMatchObject({ tracked: null, held: 400_000, debt: null });
    expect((await xemBang()).total).toEqual({ baseline: truoc.baseline + 2_000_000, held: truoc.held + 700_000, debt: truoc.debt + 1_300_000 });
  });

  it('nhân viên đủ quyền duyệt, nhân viên thường, chủ công ty khác, người chưa đăng nhập: cả ba cửa đều 42501', async () => {
    const toa = await toaMoi(), truoc = await soDong();
    for (const nguoi of [GIU_AB, LAP, NGOAI, null]) for (const cau of [bang(), chiTiet(toa), dat(toa, { tien: 1 })]) expect((await n.bam(nguoi, cau)).ma).toBe('42501');
    expect(await soDong()).toBe(truoc);
  });

  it('toà của công ty khác, toà đã xoá: P0002; xem chi tiết toà công ty khác thì rỗng', async () => {
    const toa = await toaMoi(600_000), truoc = await soDong();
    xong(await n.bam(CHU, dat(toa)));
    expect((await n.bam(CHU, dat(TOA_KHAC, { tien: 1 }))).ma).toBe('P0002');
    expect((await n.bam(NGOAI, dat(toa, { tien: 1, cty: CTY_KHAC }))).ma).toBe('P0002');
    expect(xong(await n.bam(NGOAI, bang(CTY_KHAC)))).toEqual({ rows: [], total: { baseline: 0, held: 0, debt: 0 } });
    expect(xong(await n.bam(NGOAI, chiTiet(toa, CTY_KHAC)))).toEqual({ items: [], history: [] });
    const xoa = await toaMoi();
    await n.pool.query('UPDATE public.buildings SET deleted_at=now() WHERE id=$1', [xoa]);
    expect((await n.bam(CHU, dat(xoa, { tien: 1 }))).ma).toBe('P0002');
    expect(await soDong()).toBe(truoc + 1);
  });

  it('số âm, số lẻ, ngày mai, chưa chọn tính hay không, ghi chú quá dài, chưa chọn công ty: 22023, không thêm dòng', async () => {
    const toa = await toaMoi(), truoc = await soDong();
    for (const them of [{ tien: -1 }, { tien: 0.5 }, { tien: 5, ngay: homNay(1) }, { tinh: null }, { tien: 5, ghiChu: 'x'.repeat(501) }, { cty: null }]) expect([them, (await n.bam(CHU, dat(toa, them))).ma]).toEqual([them, '22023']);
    expect(await soDong()).toBe(truoc);
  });

  describe('số đang giữ theo hồ sơ', () => {
    /** Số đang giữ của Toà thử theo loại khoản. Tổng từng khoản phải bằng số trên bảng, và không khoản nào đếm hai lần. */
    async function theoLoai() {
      const { items } = xong(await n.bam(CHU, chiTiet(TOA))), ra = {};
      for (const k of items) ra[k.kind] = (ra[k.kind] ?? 0) + k.amount;
      expect(items.reduce((t, k) => t + k.amount, 0)).toBe((await dongToa(TOA))?.held ?? 0);
      expect(new Set(items.map((k) => k.voucherId ?? k.contractId)).size).toBe(items.length);
      return ra;
    }
    let dau;
    beforeEach(async () => { dau = await theoLoai(); });
    /** Phần đã đổi từ đầu ca, theo loại khoản. Rỗng là không đổi. */
    const doi = async () => { const sau = await theoLoai(); return Object.fromEntries([...new Set([...Object.keys(dau), ...Object.keys(sau)])].map((k) => [k, (sau[k] ?? 0) - (dau[k] ?? 0)]).filter(([, t]) => t)); };
    const chi = async (ie) => xong(await n.bam(CHU, lenh.chi(ie, SO_B, { attachmentUrls: [await n.anh(CHU)] })));
    const cuaPhieu = async (ie) => (await n.chay('SELECT contract_id FROM public.income_expenses WHERE id=$1', [ie])).contract_id;
    const doiHopDong = (hd, trangThai) => n.pool.query('UPDATE public.contracts SET status=$2 WHERE id=$1', [hd, trangThai]);

    it('hoàn cọc khi hợp đồng còn ở: lập phiếu chưa đổi gì, chi thì giảm đúng số hoàn, hoàn tác thì về như cũ', async () => {
      const x = await n.nguon.hoanKhach();
      expect(await doi()).toEqual({ HOP_DONG: 2_000_000 });
      await chi(x.ie);
      expect(await doi()).toEqual({ HOP_DONG: 500_000 });
      xong(await n.bam(CHU, lenh.hoanTac(x.ie)));
      expect(await doi()).toEqual({ HOP_DONG: 2_000_000 });
    });

    it('hợp đồng đã kết thúc: phần dư ở cột cọc không tính, chỉ phiếu hoàn chưa chi còn đang giữ; chi xong là hết', async () => {
      const x = await n.nguon.hoanKhach(), hd = await cuaPhieu(x.ie);
      await doiHopDong(hd, 'TERMINATED');
      expect(await n.chay('SELECT deposit_paid::int coc FROM public.contracts WHERE id=$1', [hd])).toEqual({ coc: 2_000_000 });
      expect(await doi()).toEqual({ HOAN_CHUA_CHI: 1_500_000 });
      await chi(x.ie);
      expect(await doi()).toEqual({});
      xong(await n.bam(CHU, lenh.hoanTac(x.ie)));
      expect(await doi()).toEqual({ HOAN_CHUA_CHI: 1_500_000 });
    });

    it('khách bỏ cọc: tiền cọc thành doanh thu, không còn đang giữ', async () => {
      const h = await n.hopDong();
      await n.thuCoc(h, 2_000_000);
      expect(await doi()).toEqual({ HOP_DONG: 2_000_000 });
      await n.goiHoSo(CHU, 'SELECT public.terminate_contract_forfeit($1,$2) r', [h.hd, homNay()]);
      expect(await doi()).toEqual({});
    });

    it('đã trả phòng mà hồ sơ quyết toán còn treo: cọc vẫn đang giữ', async () => {
      const h = await n.hopDong();
      await n.thuCoc(h, 1_700_000);
      await doiHopDong(h.hd, 'TERMINATED');
      expect(await doi()).toEqual({});
      await n.pool.query(`INSERT INTO public.contract_exit_cases(organization_id,building_id,contract_id,room_at_handover_id,actual_move_out_on,initial_kind,current_kind,settlement_mode,party_snapshot,physical_actor,physical_idempotency_key,physical_payload_hash)
        VALUES($1,$2,$3,$4,$5,'EARLY_RETURN','EARLY_RETURN','DEFERRED','{}',$6,$7,'thu')`, [CTY, TOA, h.hd, h.phong, homNay(), CHU, maBam()]);
      expect(await doi()).toEqual({ HO_SO_TREO: 1_700_000 });
    });

    it('cọc giữ chỗ hoàn một phần: phần giữ lại rời ngay, phần phải hoàn còn đang giữ tới lúc trả tiền', async () => {
      const goc = await giuCho(1_000_000);
      expect(await doi()).toEqual({ GIU_CHO: 1_000_000 });
      const { fingerprint } = await n.goiHoSo(GIU_AB, 'SELECT public.preview_reservation_settlement_v1($1) r', [goc]);
      const s = await n.goiHoSo(GIU_AB, 'SELECT public.settle_reservation_deposit_v1($1::jsonb) r', [JSON.stringify({ voucherId: goc, refundAmount: 600_000, refundMode: 'LATER', settlementDate: homNay(),
        reasonCode: 'CHANGED_MIND', reasonText: 'khách đổi ý', idempotencyKey: maBam(), basisFingerprint: fingerprint })]);
      expect(await doi()).toEqual({ GIU_CHO_CHO_HOAN: 600_000 });
      const { refundVoucherId } = await n.goiHoSo(GIU_AB, 'SELECT public.pay_reservation_refund_v1($1::jsonb) r', [JSON.stringify({ settlementId: s.id, accountId: SO_A, paidOn: homNay(), idempotencyKey: maBam() })]);
      expect(await doi()).toEqual({});
      xong(await n.bam(GIU_AB, lenh.huy(refundVoucherId)));
      expect(await doi()).toEqual({ GIU_CHO_CHO_HOAN: 600_000 });
    });

    it('cọc giữ chỗ gắn vào hợp đồng: chuyển sang hợp đồng, không đếm hai lần', async () => {
      const goc = await giuCho(800_000), h = await n.hopDong();
      await n.pool.query('INSERT INTO public.contract_deposit_links(organization_id,contract_id,income_expense_id,linked_by) VALUES($1,$2,$3,$4)', [CTY, h.hd, goc, CHU]);
      await n.pool.query('UPDATE public.contracts SET deposit_paid=public.contract_deposit_paid_derived(id) WHERE id=$1', [h.hd]);
      expect(await doi()).toEqual({ HOP_DONG: 800_000 });
    });

    it('phiếu hoàn gồm cả tiền phòng thừa: chỉ phần cọc là đang giữ', async () => {
      const h = await n.hopDong(), ie = id(++dem);
      await doiHopDong(h.hd, 'TERMINATED');
      await n.pool.query(`INSERT INTO public.income_expenses(id,organization_id,building_id,contract_id,type,name,total_amount,voucher_date,approval_status,user_id) VALUES($1,$2,$3,$4,'EXPENSE','Hoàn khách thử',900000,$5,'UNAPPROVED',$6)`, [ie, CTY, TOA, h.hd, homNay(), CHU]);
      await n.pool.query(`INSERT INTO public.income_expense_items(organization_id,income_expense_id,income_expense_type_id,description,quantity,unit_price,amount,accounting_class)
        VALUES($1,$2,$3,'cọc',1,500000,500000,'DEPOSIT'),($1,$2,$3,'tiền phòng thừa',1,400000,400000,'CUSTOMER_CREDIT')`, [CTY, ie, LOAI_CHI]);
      expect(await doi()).toEqual({ HOAN_CHUA_CHI: 500_000 });
    });
  });
});

describe('cảnh báo thu chi', () => {
  const doc = (cty = CTY) => ['SELECT public.thu_chi_canh_bao_cai_dat_v1($1) r', [cty]];
  const dat = ({ vuotMuc = true, hoaHong = true, tat = [], them = [], cty = CTY } = {}) => ['SELECT public.thu_chi_canh_bao_dat_v1($1,$2,$3,$4::uuid[],$5::uuid[]) r', [cty, vuotMuc, hoaHong, tat, them]];
  const mucTien = (tien) => ['SELECT to_jsonb(public.set_ie_auto_approve_threshold_v1($1)) r', [tien]];
  const caiDat = async (them) => xong(await n.bam(CHU, dat(them)));
  const dongCaiDat = (cty = CTY) => n.chay('SELECT * FROM app_private.ie_auto_approve_config WHERE organization_id=$1', [cty]);
  const LON = NGUONG * 2;
  beforeEach(async () => { await caiDat(); xong(await n.bam(CHU, mucTien(NGUONG))); });

  const lapXong = async (tien = LON) => xong(await n.lap({ tien })).id;
  /** Chi một phiếu, tiền phải ra thật. Trả mã cảnh báo (câu trả lời và dòng lưu trên phiếu phải như nhau) và người nhận tin. */
  async function chi(ie, nguoi = GIU_A) {
    const truoc = await n.soDu(SO_A), kq = xong(await n.bam(nguoi, lenh.chi(ie, SO_A, { attachmentUrls: [await n.anh(nguoi)] })));
    const { tien } = await n.chay('SELECT total_amount::int tien FROM public.income_expenses WHERE id=$1', [ie]);
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'APPROVED', so: 'POSTED', soQuy: SO_A });
    expect(await n.soDu(SO_A)).toBe(truoc - tien);
    const ma = kq.warnings.map((w) => w.code);
    expect((await n.pool.query('SELECT ma FROM app_private.thu_chi_canh_bao WHERE voucher_id=$1', [ie])).rows.map((r) => r.ma)).toEqual(ma);
    const { rows } = await n.pool.query("SELECT user_id u FROM public.notifications WHERE metadata->>'event'='THU_CHI_CANH_BAO' AND metadata->'voucher_ids' ? $1 ORDER BY 1", [ie]);
    return { ma, nhan: rows.map((r) => r.u) };
  }

  it('chưa cài: hai loại cùng bật, người có quyền duyệt nhận tin, người khác thì không, chủ công ty không nằm trong danh sách', async () => {
    const kq = xong(await n.bam(CHU, doc()));
    expect(kq).toMatchObject({ overLimit: true, commission: true });
    const nguoi = Object.fromEntries(kq.people.map((p) => [p.userId, [p.canApprove, p.receives]]));
    expect(nguoi).toMatchObject({ [GIU_AB]: [true, true], [GIU_A]: [false, false], [LAP]: [false, false] });
    expect(nguoi).not.toHaveProperty(CHU);
    expect(await chi(await lapXong())).toEqual({ ma: ['VUOT_MUC'], nhan: [CHU, GIU_AB] });

    await n.pool.query('DELETE FROM app_private.ie_auto_approve_config WHERE organization_id=$1', [CTY_KHAC]);
    expect(xong(await n.bam(NGOAI, doc(CTY_KHAC)))).toEqual({ overLimit: true, commission: true, people: [] });
    xong(await n.bam(NGOAI, dat({ cty: CTY_KHAC, hoaHong: false })));
    expect(await dongCaiDat(CTY_KHAC)).toMatchObject({ bao_vuot_muc: true, bao_hoa_hong: false, threshold: null });
  });

  it('người duyệt, nhân viên thường, chủ công ty khác, người chưa đăng nhập: không đọc, không lưu được (42501); thiếu giá trị: 22023', async () => {
    const truoc = await dongCaiDat();
    for (const nguoi of [GIU_AB, GIU_A, LAP, NGOAI, null]) for (const cau of [doc(), dat({ vuotMuc: false })]) expect((await n.bam(nguoi, cau)).ma).toBe('42501');
    for (const thieu of [{ vuotMuc: null }, { hoaHong: null }, { tat: null }, { them: null }]) expect([thieu, (await n.bam(CHU, dat(thieu))).ma]).toEqual([thieu, '22023']);
    expect(await dongCaiDat()).toEqual(truoc);
  });

  it('tắt hoa hồng: chi hoa hồng không còn báo dù trên mức tiền, khoản vượt mức vẫn báo; bật lại thì báo lại', async () => {
    await caiDat({ hoaHong: false });
    expect(await chi((await n.nguon.hoaHong()).ie)).toEqual({ ma: [], nhan: [] });
    expect((await chi(await lapXong())).ma).toEqual(['VUOT_MUC']);
    await caiDat();
    expect(await chi((await n.nguon.hoaHong()).ie)).toMatchObject({ ma: ['HOA_HONG'], nhan: expect.arrayContaining([CHU]) });
  });

  it('tắt vượt mức: khoản lớn không còn báo, hoa hồng vẫn báo; cảnh báo ghi trước đó còn nguyên', async () => {
    const cu = await lapXong();
    await chi(cu);
    await caiDat({ vuotMuc: false });
    expect(await chi(await lapXong(NGUONG * 10))).toEqual({ ma: [], nhan: [] });
    expect((await chi((await n.nguon.hoaHong()).ie)).ma).toEqual(['HOA_HONG']);
    expect(xong(await n.bam(CHU, lenh.thaoTac(cu)))[0].warnings.map((w) => w.code)).toEqual(['VUOT_MUC']);
  });

  it('mức tiền mới áp ngay cho lần chi kế tiếp, và không đụng phần bật tắt hay người nhận', async () => {
    await caiDat({ hoaHong: false, them: [LAP] });
    const [a, b, c] = [await lapXong(), await lapXong(), await lapXong()];
    expect((await chi(a)).ma).toEqual(['VUOT_MUC']);
    xong(await n.bam(CHU, mucTien(LON + 1)));
    expect((await chi(b)).ma).toEqual([]);
    xong(await n.bam(CHU, mucTien(LON)));
    expect((await chi(c)).ma).toEqual(['VUOT_MUC']);
    expect(await dongCaiDat()).toMatchObject({ bao_vuot_muc: true, bao_hoa_hong: false, khong_nhan: [], nhan_them: [LAP] });
    xong(await n.bam(CHU, dat()));
    expect(Number((await dongCaiDat()).threshold)).toBe(LON);
  });

  it('người nhận: bật thêm thì nhận, người duyệt bị tắt thì thôi, chủ công ty luôn nhận, người chi không tự nhận', async () => {
    // Chủ công ty và người ngoài công ty gửi lên thì bị bỏ qua.
    expect(await caiDat({ tat: [CHU, NGOAI], them: [LAP, GIU_A, CHU, NGOAI] })).toMatchObject({ muted: [], extra: [GIU_A, LAP] });
    expect(await chi(await lapXong())).toEqual({ ma: ['VUOT_MUC'], nhan: [CHU, GIU_AB, LAP] });
    // Cùng một người ở cả hai danh sách thì tính là tắt.
    expect(await caiDat({ tat: [GIU_AB, LAP], them: [LAP] })).toMatchObject({ muted: [GIU_AB, LAP], extra: [] });
    expect(await chi(await lapXong())).toEqual({ ma: ['VUOT_MUC'], nhan: [CHU] });
    const { people } = xong(await n.bam(CHU, doc()));
    expect(people.find((p) => p.userId === GIU_AB)).toMatchObject({ canApprove: true, receives: false });
  });

  it('lưu lại y nguyên thì không ghi đè dòng cài đặt', async () => {
    await caiDat({ tat: [GIU_AB], them: [LAP] });
    const truoc = await dongCaiDat();
    await caiDat({ tat: [GIU_AB], them: [LAP, LAP] });
    expect(await dongCaiDat()).toEqual(truoc);
  });

  it('không ghi được cảnh báo thì vẫn chi đủ tiền, chỉ mất cảnh báo', async () => {
    await n.pool.query('ALTER TABLE app_private.thu_chi_canh_bao ADD CONSTRAINT thu_hong_canh_bao CHECK (false) NOT VALID');
    try { expect(await chi(await lapXong())).toEqual({ ma: [], nhan: [] }); } finally { await n.pool.query('ALTER TABLE app_private.thu_chi_canh_bao DROP CONSTRAINT thu_hong_canh_bao'); }
    expect(n.loiNuot.splice(0)).toHaveLength(1);
  });

  it('bộ lọc «Có cảnh báo»: đúng các phiếu đang có dấu cảnh báo; hoàn tác thì ra khỏi lọc; công ty khác không dò được', async () => {
    const [co, khong] = [await lapXong(), await lapXong(NGUONG - 1)];
    await chi(co); await chi(khong);
    const loc = (nguoi) => n.bam(nguoi, ["SELECT COALESCE(jsonb_agg(ie.id),'[]') r FROM public.income_expenses ie WHERE ie.id=ANY($1) AND ie.thu_chi_co_canh_bao_v1 IS TRUE", [[co, khong]]]);
    expect(xong(await loc(CHU))).toEqual([co]);
    expect(xong(await loc(NGOAI))).toEqual([]);
    // Gọi thẳng hàm bằng một dòng tự dựng: chủ công ty thấy, người ngoài thì không.
    const { d } = await n.chay('SELECT to_jsonb(ie) d FROM public.income_expenses ie WHERE id=$1', [co]);
    const tuDung = ['SELECT public.thu_chi_co_canh_bao_v1(jsonb_populate_record(NULL::public.income_expenses,$1::jsonb)) r', [JSON.stringify(d)]];
    expect([xong(await n.bam(CHU, tuDung)), xong(await n.bam(NGOAI, tuDung))]).toEqual([true, false]);
    xong(await n.bam(CHU, lenh.hoanTac(co)));
    expect(xong(await loc(CHU))).toEqual([]);
  });
});

// Đứng cuối để khối tự kiểm của migration chạy trên mọi hồ sơ cọc mà các ca trên để lại. Làm trong một giao dịch rồi bỏ.
it('áp hai migration từ thân cũ rồi áp lại lần hai: không đổi hàm, quyền, bảng, cài đặt hay mốc', async () => {
  const c = await n.pool.connect(), ap = async () => { for (const { sql } of [MOC, CANH_BAO]) await c.query(sql.replace(/^(?:BEGIN|COMMIT);$/gm, '')); };
  const BANG = "ARRAY['app_private.moc_coc_toa','app_private.ie_auto_approve_config']::regclass[]", HAM = "p.proname ~ '^(moc_coc|coc_dang_giu|thu_chi_canh_bao|thu_chi_co_canh_bao|thu_chi_ghi_canh_bao)'";
  const chup = async () => (await c.query(`SELECT
    (SELECT jsonb_agg(jsonb_build_array(p.oid::regprocedure::text,md5(p.prosrc),p.proacl::text,p.prosecdef,p.provolatile,p.proconfig) ORDER BY p.oid::regprocedure::text) FROM pg_proc p WHERE ${HAM}) ham,
    (SELECT jsonb_agg(jsonb_build_array(a.attrelid::regclass::text,a.attname,a.atttypid::regtype::text,a.attnotnull,pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attrelid,a.attnum) FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=ANY(${BANG}) AND a.attnum>0 AND NOT a.attisdropped) cot,
    (SELECT jsonb_agg(jsonb_build_array(r.oid::regclass::text,r.relacl::text,r.relrowsecurity) ORDER BY r.oid) FROM pg_class r WHERE r.oid=ANY(${BANG})) quyen,
    (SELECT jsonb_agg(pg_get_indexdef(i.indexrelid) ORDER BY 1) FROM pg_index i WHERE i.indrelid=ANY(${BANG})) chi_muc,
    (SELECT jsonb_agg(k.conname||' '||pg_get_constraintdef(k.oid) ORDER BY k.conname) FROM pg_constraint k WHERE k.conrelid=ANY(${BANG})) rang_buoc,
    (SELECT jsonb_agg(pg_get_triggerdef(t.oid) ORDER BY 1) FROM pg_trigger t WHERE t.tgrelid=ANY(${BANG}) AND NOT t.tgisinternal) trigger,
    (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM app_private.moc_coc_toa m) moc,
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.organization_id) FROM app_private.ie_auto_approve_config x) cai_dat`)).rows[0];
  try {
    await c.query('BEGIN');
    // Đưa nền về trước hai migration.
    await c.query(`DO $lui$ DECLARE h regprocedure; BEGIN FOR h IN SELECT p.oid::regprocedure FROM pg_proc p WHERE ${HAM} AND p.proname<>'thu_chi_ghi_canh_bao_v1' LOOP EXECUTE 'DROP FUNCTION '||h; END LOOP; END $lui$;
      DROP TABLE app_private.moc_coc_toa; ALTER TABLE app_private.ie_auto_approve_config DROP COLUMN bao_vuot_muc, DROP COLUMN bao_hoa_hong, DROP COLUMN khong_nhan, DROP COLUMN nhan_them`);
    await c.query(thanHamSong('app_private.thu_chi_ghi_canh_bao_v1', { truoc: CANH_BAO.tep }).sql);
    await ap();
    const lanDau = await chup();
    expect(lanDau.moc).toBeNull();
    expect(lanDau.cai_dat).toHaveLength(2);
    for (const x of lanDau.cai_dat) expect(x).toMatchObject({ bao_vuot_muc: true, bao_hoa_hong: true, khong_nhan: [], nhan_them: [] });
    // Có người dùng rồi mới áp lại.
    await c.query('UPDATE app_private.ie_auto_approve_config SET bao_vuot_muc=false,bao_hoa_hong=false,khong_nhan=$2,nhan_them=$3 WHERE organization_id=$1', [CTY, [GIU_AB], [LAP]]);
    // Bỏ trống công ty: trigger tự điền từ toà.
    await c.query("INSERT INTO app_private.moc_coc_toa(building_id,tinh,so_tien,ngay_moc,nguoi_dat) VALUES($1,true,1000000,'2026-06-30',$2)", [TOA, CHU]);
    const truoc = await chup();
    expect(truoc.moc).toMatchObject([{ organization_id: CTY }]);
    await ap();
    expect(await chup()).toEqual(truoc);
  } finally { await c.query('ROLLBACK'); c.release(); }
}, 60_000);
