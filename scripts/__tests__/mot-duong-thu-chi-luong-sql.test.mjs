// Trả lương qua lõi thu chi (20261224204938): trả, hoàn tác, chi lại, huỷ, trừ tiền phòng, trả nhiều đợt. Chạy trên PostgreSQL thật, cửa lập phiếu
// lương, bảng lương, hoá đơn và mọi trigger là bản thật lấy từ repo. Hồ sơ dựng ở mot-duong-thu-chi-ho-so.mjs.
//
// Mỗi ca so cả bốn thứ cùng lúc: số dư mọi sổ, bút toán của phiếu, bảng lương, và hoá đơn tiền phòng. Không ghim câu chữ báo lỗi.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHU, GIU_A, GIU_AB, LAP, NGOAI, SO_A, SO_B, lenh, maBam } from './mot-duong-thu-chi-nen.mjs';
import { moHoSo } from './mot-duong-thu-chi-ho-so.mjs';

vi.setConfig({ testTimeout: 30_000 });

let n;
beforeAll(async () => { n = await moHoSo(); }, 90_000);
afterAll(async () => { await n?.dong(); }, 60_000);

const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };
const chi = async (ie, so, nguoi = GIU_AB) => lenh.chi(ie, so, { attachmentUrls: [await n.anh(nguoi)] });
const luocTat = async (viec) => { await n.batMotDuong(false); try { await viec(); } finally { await n.batMotDuong(true); } };
/** Trả một đợt lương. Trả { ie, hoSo } để so trước sau. */
async function traDot(luong, tien, soQuy = SO_B, them = {}) {
  const r = xong(await n.bam(CHU, await luong.tra(CHU, tien, soQuy, them)));
  return { ie: r.voucherId, hoSo: luong.hoSo };
}
/** Lương 1.000.000 trả từ Sổ B, trừ thêm 400.000 tiền phòng vào hoá đơn 900.000. */
async function traTruPhong() {
  const luong = await n.bangLuong(), hoa = await n.hoaDon(900_000), truoc = await n.cacSo();
  const { ie } = await traDot(luong, 1_000_000, SO_B, { rentInvoiceId: hoa, rentAmount: 400_000 });
  const phong = (await n.chay('SELECT id FROM public.income_expenses WHERE invoice_id=$1', [hoa])).id;
  return { ie, hoa, phong, truoc, hoSo: async () => ({ luong: await luong.hoSo(), hoaDon: await n.xemHoaDon(hoa), phong: await n.phieu(phong), butToanPhong: await n.butToan(phong) }) };
}

describe('trả lương', () => {
  it('trả, hoàn tác, chi lại từ sổ khác, rồi huỷ: sổ và số đã trả trên bảng lương đi cùng nhau ở từng bước', async () => {
    const luong = await n.bangLuong(), truoc = await n.cacSo(), x = await traDot(luong, 1_500_000);
    expect(await n.phieu(x.ie)).toMatchObject({ duyet: 'APPROVED', so: 'POSTED', soQuy: SO_B, anh: 1 });
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ B': -1_500_000 });
    expect(await luong.hoSo()).toEqual({ daTra: 1_500_000, phieu: x.ie });

    await n.bamDuoc(CHU, lenh.hoanTac(x.ie), x);
    expect(await n.phieu(x.ie)).toMatchObject({ duyet: 'UNAPPROVED', so: 'UNPOSTED', soQuy: null });
    expect(await n.doiSo(truoc)).toEqual({});
    expect(await luong.hoSo()).toEqual({ daTra: 0, phieu: x.ie });

    await n.bamDuoc(GIU_AB, await chi(x.ie, SO_A), x);
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ A': -1_500_000 });
    expect(await luong.hoSo()).toEqual({ daTra: 1_500_000, phieu: x.ie });

    expect(await n.bamDuoc(CHU, lenh.huy(x.ie), x)).toMatchObject({ mode: 'LUONG', changed: true, alsoCancelled: [] });
    expect(await n.phieu(x.ie)).toMatchObject({ duyet: 'CANCELLED', so: 'REVERSED' });
    expect(await n.butToan(x.ie)).toEqual(['POSTING -1500000 Sổ B', 'REVERSAL 1500000 Sổ B', 'POSTING -1500000 Sổ A', 'REVERSAL 1500000 Sổ A']);
    expect(await n.doiSo(truoc)).toEqual({});
    expect(await luong.hoSo()).toEqual({ daTra: 0, phieu: null });
  });

  it('hoàn tác rồi huỷ luôn: tiền không về sổ lần thứ hai', async () => {
    const luong = await n.bangLuong(), truoc = await n.cacSo(), x = await traDot(luong, 1_500_000);
    xong(await n.bam(CHU, lenh.hoanTac(x.ie)));
    xong(await n.bam(CHU, lenh.huy(x.ie)));
    expect(await n.butToan(x.ie)).toHaveLength(2);
    expect(await n.doiSo(truoc)).toEqual({});
    expect(await luong.hoSo()).toEqual({ daTra: 0, phieu: null });
  });

  it('gửi lại cùng mã lần bấm: đúng một phiếu, một lần ra tiền; cùng mã mà khác số tiền hoặc khác người bấm thì từ chối', async () => {
    const luong = await n.bangLuong(), truoc = await n.cacSo(), cau = await luong.tra(CHU, 1_000_000, SO_B);
    const dau = xong(await n.bam(CHU, cau)), x = { ie: dau.voucherId, hoSo: luong.hoSo };
    expect(await n.bamDuoc(CHU, cau, x)).toEqual(dau);
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ B': -1_000_000 });
    await n.tuChoi('23505', CHU, [cau[0], [JSON.stringify({ ...JSON.parse(cau[1][0]), takeHome: 900_000 })]], x);
    await n.tuChoi('23505', GIU_AB, cau, x);
  });

  it('không quyền trả lương, không giữ sổ, công ty khác, thiếu ảnh: không trả được và không để lại phiếu nào', async () => {
    const luong = await n.bangLuong(), x = await traDot(luong, 1_000_000);
    await n.tuChoi('42501', GIU_A, await luong.tra(GIU_A, 100_000, SO_A), x);
    await n.tuChoi('42501', NGOAI, await luong.tra(NGOAI, 100_000, SO_B), x);
    await n.tuChoi('42501', CHU, await luong.tra(CHU, 100_000, SO_A), x);
    await n.tuChoi('55000', CHU, await luong.tra(CHU, 100_000, SO_B, { attachmentUrls: [] }), x);
  });

  it('người không giữ sổ và người công ty khác không hoàn tác, không huỷ được', async () => {
    const x = await traDot(await n.bangLuong(), 1_000_000);
    for (const nguoi of [GIU_A, LAP]) for (const cau of [lenh.hoanTac(x.ie), lenh.huy(x.ie)]) await n.tuChoi('42501', nguoi, cau, x);
    for (const cau of [lenh.hoanTac(x.ie), lenh.huy(x.ie)]) await n.tuChoi('P0002', NGOAI, cau, x);
  });
});

describe('lương trừ tiền phòng', () => {
  it('sổ chỉ hụt đúng số nhân viên thực nhận, hoá đơn bớt đúng số đã trừ; huỷ lương thì cả hai về như chưa trả', async () => {
    const x = await traTruPhong();
    expect(await n.doiSo(x.truoc)).toEqual({ 'Sổ B': -1_000_000 });
    expect(await n.butToan(x.ie)).toEqual(['POSTING -1400000 Sổ B']);
    expect(await x.hoSo()).toMatchObject({ luong: { daTra: 1_000_000 }, hoaDon: { trangThai: 'PARTIAL_PAID', daThu: 400_000, conNo: 500_000 }, butToanPhong: ['POSTING 400000 Sổ B'] });

    const kq = await n.bamDuoc(CHU, lenh.huy(x.ie), x);
    expect(kq).toMatchObject({ mode: 'LUONG', changed: true });
    expect(kq.alsoCancelled.map((k) => k.voucherId)).toEqual([x.phong]);
    expect(await n.doiSo(x.truoc)).toEqual({});
    expect(await x.hoSo()).toMatchObject({ luong: { daTra: 0, phieu: null }, hoaDon: { trangThai: 'APPROVED', daThu: 0, conNo: 900_000 },
      phong: { duyet: 'CANCELLED' }, butToanPhong: ['POSTING 400000 Sổ B', 'REVERSAL -400000 Sổ B'] });
    expect(await n.chay('SELECT count(*)::int c FROM public.payments WHERE invoice_id=$1 AND reversed_at IS NULL', [x.hoa])).toEqual({ c: 0 });
  });

  it('phiếu thu tiền phòng không gỡ riêng được, dù lương đang ở Đã chi hay vừa hoàn tác', async () => {
    const x = await traTruPhong();
    // Cửa huỷ phiếu thu cũ không đi qua lõi thu chi: chốt nằm ở dòng thanh toán.
    const cuaCu = ["SELECT to_jsonb(public.cancel_income_voucher_v1($1,'gỡ riêng tiền phòng')) r", [x.phong]];
    const goRieng = async () => { for (const cau of [lenh.huy(x.phong), cuaCu]) await n.tuChoi('55000', CHU, cau, x); };
    await goRieng();
    xong(await n.bam(CHU, lenh.hoanTac(x.ie)));
    await goRieng();
  });

  it('hoàn tác rồi thì chỉ chi lại được từ đúng sổ đang giữ tiền phòng, và số dư khớp lại', async () => {
    const x = await traTruPhong();
    xong(await n.bam(CHU, lenh.hoanTac(x.ie)));
    // Tiền phòng vẫn nằm trong sổ, nên lúc này sổ thừa đúng số đã trừ.
    expect(await n.doiSo(x.truoc)).toEqual({ 'Sổ B': 400_000 });
    expect(xong(await n.bam(GIU_AB, lenh.thaoTac(x.ie)))[0].pay).toMatchObject({ allowed: true, lockedCashbookId: SO_B });
    await n.tuChoi('55000', GIU_AB, await chi(x.ie, SO_A), x);
    await n.tuChoi('42501', GIU_A, await chi(x.ie, SO_A, GIU_A), x);
    await n.bamDuoc(GIU_AB, await chi(x.ie, SO_B), x);
    expect(await n.doiSo(x.truoc)).toEqual({ 'Sổ B': -1_000_000 });
    xong(await n.bam(CHU, lenh.huy(x.ie)));
    expect(await n.doiSo(x.truoc)).toEqual({});
  });

  it('hoá đơn đã thu thêm sau khi trừ lương: phải huỷ khoản thu sau trước, rồi mới huỷ được lương', async () => {
    const x = await traTruPhong(), sau = await n.thuHoaDon(x.hoa, 200_000);
    await n.tuChoi('55000', CHU, lenh.huy(x.ie), x);
    xong(await n.bam(CHU, lenh.huy(sau)));
    xong(await n.bam(CHU, lenh.huy(x.ie)));
    expect(await n.xemHoaDon(x.hoa)).toEqual({ trangThai: 'APPROVED', daThu: 0, conNo: 900_000 });
    expect(await n.doiSo(x.truoc)).toEqual({});
  });
});

describe('trả lương nhiều đợt', () => {
  it('hoàn tác đợt cũ thì màn Lương trỏ về đợt đó và không trả thêm được; huỷ nó thì trỏ sang đợt còn sống', async () => {
    const luong = await n.bangLuong(), truoc = await n.cacSo(), mot = await traDot(luong, 2_000_000), hai = await traDot(luong, 1_000_000);
    expect(await luong.hoSo()).toEqual({ daTra: 3_000_000, phieu: hai.ie });
    xong(await n.bam(CHU, lenh.hoanTac(mot.ie)));
    expect(await luong.hoSo()).toEqual({ daTra: 1_000_000, phieu: mot.ie });
    await n.tuChoi('55000', CHU, await luong.tra(CHU, 500_000, SO_B), mot);
    xong(await n.bam(CHU, lenh.huy(mot.ie)));
    expect(await luong.hoSo()).toEqual({ daTra: 1_000_000, phieu: hai.ie });
    const ba = await traDot(luong, 500_000);
    expect(await luong.hoSo()).toEqual({ daTra: 1_500_000, phieu: ba.ie });
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ B': -1_500_000 });
  });

  it('huỷ đợt mới nhất: chỉ đợt đó về sổ, đợt trước vẫn tính là đã trả', async () => {
    const luong = await n.bangLuong(), truoc = await n.cacSo(), mot = await traDot(luong, 2_000_000), hai = await traDot(luong, 1_000_000);
    xong(await n.bam(CHU, lenh.huy(hai.ie)));
    expect(await luong.hoSo()).toEqual({ daTra: 2_000_000, phieu: mot.ie });
    expect(await n.phieu(mot.ie)).toMatchObject({ duyet: 'APPROVED', so: 'POSTED' });
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ B': -2_000_000 });
  });
});

describe('không trả quá số còn phải trả', () => {
  const giuDong = (luong) => ['SELECT 1 FROM public.salary_monthly WHERE staff_id=$1 FOR UPDATE', [luong.nv]];
  const ma = (kq) => kq.map((r) => r.ma ?? 'ok');
  /** Kỳ chưa chốt: máy chủ không có số thực nhận, màn Lương tự tính. */
  const boChot = (luong) => n.pool.query("UPDATE public.salary_monthly SET status='DRAFT',take_home=0 WHERE staff_id=$1", [luong.nv]);

  it('kỳ đã chốt: tổng các đợt dừng đúng ở thực nhận, tiền phòng trừ vào lương không ăn vào số đó', async () => {
    const luong = await n.bangLuong(5_000_000), truoc = await n.cacSo(), hoa = await n.hoaDon(900_000), mot = await traDot(luong, 3_000_000);
    await n.tuChoi('55000', CHU, await luong.tra(CHU, 2_000_001, SO_B), mot);
    const hai = await traDot(luong, 2_000_000, SO_B, { rentInvoiceId: hoa, rentAmount: 400_000 });
    expect(await luong.hoSo()).toEqual({ daTra: 5_000_000, phieu: hai.ie });
    await n.tuChoi('55000', CHU, await luong.tra(CHU, 1, SO_B), hai);
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ B': -5_000_000 });
  });

  it('đã trả đủ rồi mà gửi lại đúng lần bấm đó: nhận kết quả cũ, không bị báo trả vượt', async () => {
    const luong = await n.bangLuong(5_000_000), cau = await luong.tra(CHU, 5_000_000, SO_B, { expectedPaid: 0 }), dau = xong(await n.bam(CHU, cau));
    expect(xong(await n.bam(CHU, cau))).toEqual(dau);
    // Bảng lương tải lại đã cộng số vừa trả: cùng một lần bấm nên vẫn nhận kết quả cũ.
    expect(xong(await n.bam(CHU, [cau[0], [JSON.stringify({ ...JSON.parse(cau[1][0]), expectedPaid: 5_000_000 })]]))).toEqual(dau);
    expect((await luong.hoSo()).daTra).toBe(5_000_000);
  });

  it.each([['trả hết', 5_000_000], ['mỗi người trả hơn nửa', 3_000_000]])('hai người trả cùng lúc, %s: chỉ một lần tiền ra', async (_, tien) => {
    const luong = await n.bangLuong(5_000_000), truoc = await n.cacSo();
    expect(ma(await n.cungLuc(giuDong(luong), [[CHU, await luong.tra(CHU, tien, SO_B)], [GIU_AB, await luong.tra(GIU_AB, tien, SO_B)]]))).toEqual(['ok', '55000']);
    expect([(await luong.hoSo()).daTra, await n.doiSo(truoc)]).toEqual([tien, { 'Sổ B': -tien }]);
  });

  it('kỳ chưa chốt: hai người trả cùng lúc từ cùng một bảng lương thì người sau bị từ chối; tải lại rồi trả tiếp được', async () => {
    const luong = await n.bangLuong(); await boChot(luong);
    const tra = (nguoi, tien, expectedPaid) => luong.tra(nguoi, tien, SO_B, { expectedPaid });
    expect(ma(await n.cungLuc(giuDong(luong), [[CHU, await tra(CHU, 1_000_000, 0)], [GIU_AB, await tra(GIU_AB, 1_000_000, 0)]]))).toEqual(['ok', 'PT409']);
    const x = { ie: (await luong.hoSo()).phieu, hoSo: luong.hoSo };
    // Web bản cũ không gửi số đang thấy: coi như thấy 0, nên trả thêm phải tải lại web.
    await n.tuChoi('PT409', CHU, await luong.tra(CHU, 500_000, SO_B), x);
    xong(await n.bam(CHU, await tra(CHU, 500_000, 1_000_000)));
    expect((await luong.hoSo()).daTra).toBe(1_500_000);
  });

  it('kỳ đã chốt mà bảng lương đang hiện số cũ: từ chối dù số tiền còn trong hạn', async () => {
    const luong = await n.bangLuong(5_000_000), mot = await traDot(luong, 1_000_000);
    await n.tuChoi('PT409', CHU, await luong.tra(CHU, 1_000_000, SO_B, { expectedPaid: 0 }), mot);
    await traDot(luong, 1_000_000, SO_B, { expectedPaid: 1_000_000 });
  });

  it('huỷ phiếu đang Đã chi thì nói phần đã trả giảm; huỷ phiếu đã hoàn tác thì không', async () => {
    const cau = async (hoanTac) => { const x = await traDot(await n.bangLuong(), 1_500_000); if (hoanTac) xong(await n.bam(CHU, lenh.hoanTac(x.ie))); return xong(await n.bam(CHU, lenh.huy(x.ie))).effects.join(' '); };
    expect(await cau(false)).toMatch(/giảm/);
    expect(await cau(true)).not.toMatch(/giảm/);
  });
});

describe('phiếu lương lập sẵn (trợ lý AI) rồi bấm Chi ở trang Thu chi', () => {
  const nutChi = async (ie, nguoi = GIU_AB) => xong(await n.bam(nguoi, lenh.thaoTac(ie)))[0].pay;
  const COI_SO = /\d\.\d{3}|đã trả đủ|thực nhận|0đ/;
  /**
   * Chi bị từ chối, nút Chi mờ kèm cùng câu đó. Chủ công ty thấy `con` (số còn được trả hoặc đã trả đủ); kế toán giữ sổ, là người bấm được
   * nhưng không đọc được bảng lương, thì chỉ biết là không đủ.
   */
  async function vuot(ie, x, con) {
    for (const [nguoi, soQuy] of [[GIU_AB, SO_A], [CHU, SO_B]]) {
      const r = await n.tuChoi('55000', nguoi, await chi(ie, soQuy, nguoi), x), nut = await nutChi(ie, nguoi);
      expect(nut).toMatchObject({ allowed: false });
      expect(r.loi).toContain(nut.reason);
      if (nguoi === CHU) expect(nut.reason).toContain(con);
      else { expect(nut.reason).toContain('không còn đủ để trả phiếu này'); expect(nut.reason).not.toMatch(COI_SO); }
    }
  }
  /** Câu báo khi người này hỏi, không qua quyền bấm phiếu. */
  async function cauBao(nguoi, ie) {
    const c = await n.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('request.jwt.claims',$1,true)", [nguoi ? JSON.stringify({ sub: nguoi, role: 'authenticated' }) : '']);
      return (await c.query('SELECT app_private.thu_chi_vuot_luong_v1(e) r FROM public.income_expenses e WHERE id=$1', [ie])).rows[0].r;
    } finally { await c.query('ROLLBACK'); c.release(); }
  }

  it('kỳ đã chốt: vượt số còn lại thì từ chối và nói còn được trả bao nhiêu; đúng số còn lại thì chi được; hết thì thôi', async () => {
    const luong = await n.bangLuong(5_000_000), truoc = await n.cacSo(), mot = await traDot(luong, 3_000_000);
    const du = await luong.lapSan(2_000_001), vua = await luong.lapSan(2_000_000);
    await vuot(du, mot, '2.000.000');
    expect(await nutChi(vua)).toMatchObject({ allowed: true, reason: null });
    xong(await n.bam(GIU_AB, await chi(vua, SO_A)));
    expect((await luong.hoSo()).daTra).toBe(5_000_000);
    await vuot(du, { ie: vua, hoSo: luong.hoSo }, 'đã trả đủ');
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ B': -3_000_000, 'Sổ A': -2_000_000 });
  });

  it('câu báo có số tiền chỉ cho người đọc được bảng lương đó: chủ công ty, chính người nhận, quản trị hệ thống', async () => {
    const luong = await n.bangLuong(5_000_000), khac = await n.bangLuong();
    await traDot(luong, 3_000_000);
    const ie = await luong.lapSan(2_500_000), quanTri = khac.nv;
    for (const nguoi of [CHU, luong.nv]) expect(await cauBao(nguoi, ie)).toContain('chỉ còn được trả 2.000.000');
    // Kế toán, người giữ sổ khác, nhân viên khác, chủ công ty khác, và lời gọi không có người bấm.
    for (const nguoi of [GIU_AB, GIU_A, quanTri, NGOAI, null]) {
      const cau = await cauBao(nguoi, ie);
      expect(cau).toContain('không còn đủ để trả phiếu này');
      expect(cau).not.toMatch(COI_SO);
    }
    await n.pool.query('INSERT INTO public.super_admins(user_id) VALUES($1)', [quanTri]);
    try { expect(await cauBao(quanTri, ie)).toContain('chỉ còn được trả 2.000.000'); } finally { await n.pool.query('DELETE FROM public.super_admins WHERE user_id=$1', [quanTri]); }
  });

  it('kỳ chốt không có tiền thực nhận mà chưa trả đồng nào: không nói là đã trả đủ', async () => {
    const luong = await n.bangLuong(1_000_000), ie = await luong.lapSan(500_000);
    for (const thucNhan of [0, -200_000]) {
      await n.pool.query('UPDATE public.salary_monthly SET take_home=$2 WHERE staff_id=$1', [luong.nv, thucNhan]);
      await vuot(ie, { ie, hoSo: luong.hoSo }, 'không có tiền thực nhận');
      expect((await nutChi(ie, CHU)).reason).not.toContain('đã trả đủ');
    }
  });

  it('chi nhiều phiếu: từng phiếu còn trong hạn mà cộng lại vượt thì không phiếu nào được chi', async () => {
    const luong = await n.bangLuong(5_000_000), truoc = await n.cacSo(), ds = [await luong.lapSan(3_000_000), await luong.lapSan(3_000_000)];
    for (const ie of ds) expect(await nutChi(ie)).toMatchObject({ allowed: true });
    await n.tuChoi('55000', GIU_AB, lenh.chiNhieu(ds, SO_A, { attachmentUrls: [await n.anh(GIU_AB)] }), { ie: ds[0], hoSo: luong.hoSo });
    expect([(await luong.hoSo()).daTra, await n.doiSo(truoc)]).toEqual([0, {}]);
  });

  it('hai người bấm Chi cùng lúc hai phiếu lương của một người: người sau thấy số người trước vừa trả', async () => {
    const luong = await n.bangLuong(5_000_000), truoc = await n.cacSo(), [a, b] = [await luong.lapSan(3_000_000), await luong.lapSan(3_000_000)];
    const kq = await n.cungLuc(['SELECT 1 FROM public.salary_monthly WHERE staff_id=$1 FOR UPDATE', [luong.nv]], [[GIU_AB, await chi(a, SO_B)], [CHU, await chi(b, SO_B, CHU)]]);
    expect(kq.map((r) => r.ma ?? 'ok')).toEqual(['ok', '55000']);
    expect([(await luong.hoSo()).daTra, await n.doiSo(truoc)]).toEqual([3_000_000, { 'Sổ B': -3_000_000 }]);
  });

  it('không chặn phiếu hợp lệ: lương trừ tiền phòng hoàn tác rồi chi lại, kỳ chưa chốt, phiếu cũ không ghi rõ kỳ', async () => {
    // Phiếu 1.400.000 gồm 400.000 tiền phòng: chỉ 1.000.000 thực nhận tính vào hạn.
    const luong = await n.bangLuong(1_000_000), phong = await traDot(luong, 1_000_000, SO_B, { rentInvoiceId: await n.hoaDon(900_000), rentAmount: 400_000 });
    xong(await n.bam(CHU, lenh.hoanTac(phong.ie)));
    xong(await n.bam(GIU_AB, await chi(phong.ie, SO_B)));
    expect((await luong.hoSo()).daTra).toBe(1_000_000);

    const nhap = await n.bangLuong(), ie = await nhap.lapSan(2_000_000);
    await n.pool.query("UPDATE public.salary_monthly SET status='DRAFT',take_home=0 WHERE staff_id=$1", [nhap.nv]);
    xong(await n.bam(GIU_AB, await chi(ie, SO_B)));

    const cu = await n.bangLuong(1_000_000), khongKy = await cu.lapSan(2_000_000);
    await n.pool.query('DELETE FROM app_private.canonical_write_operations WHERE subject_id=$1', [khongKy]);
    xong(await n.bam(GIU_AB, await chi(khongKy, SO_B)));
  });
});

describe('công tắc tắt: lương', () => {
  it('trả, hoàn tác, chi lại, huỷ vẫn khớp sổ; hoàn tác giữ dấu duyệt như trước', () => luocTat(async () => {
    const x = await traTruPhong();
    expect(await n.doiSo(x.truoc)).toEqual({ 'Sổ B': -1_000_000 });
    await n.bamDuoc(CHU, lenh.hoanTac(x.ie), x);
    expect(await n.phieu(x.ie)).toMatchObject({ duyet: 'APPROVED', so: 'REVERSED' });
    await n.tuChoi('55000', GIU_AB, await chi(x.ie, SO_A), x);
    await n.tuChoi('55000', CHU, lenh.huy(x.phong), x);
    await n.bamDuoc(GIU_AB, await chi(x.ie, SO_B), x);
    expect(await n.doiSo(x.truoc)).toEqual({ 'Sổ B': -1_000_000 });
    await n.bamDuoc(CHU, lenh.huy(x.ie), x);
    expect(await n.doiSo(x.truoc)).toEqual({});
    expect(await x.hoSo()).toMatchObject({ luong: { daTra: 0, phieu: null }, hoaDon: { trangThai: 'APPROVED', daThu: 0, conNo: 900_000 }, phong: { duyet: 'CANCELLED' } });
  }));

  it('phiếu lương hoàn tác từ lúc công tắc còn tắt, bật lên vẫn chặn trả thêm lần nữa', async () => {
    const luong = await n.bangLuong();
    let x;
    await luocTat(async () => { x = await traDot(luong, 1_000_000); xong(await n.bam(CHU, lenh.hoanTac(x.ie))); });
    await n.tuChoi('55000', CHU, await luong.tra(CHU, 1_000_000, SO_B, { idempotencyKey: maBam() }), x);
  });
});
