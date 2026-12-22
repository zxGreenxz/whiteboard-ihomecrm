// Hành vi kế toán đang dùng trên production, kiểm bằng cách CHẠY hàm thật trên PostgreSQL nhúng (fixtures/accountingChainDb.ts).
//
// Mỗi tình huống chạy hai kiểu. Trên hàm thật thì phải đạt. Sửa hỏng từng chỗ trong thân hàm thì CHÍNH tình huống đó phải đỏ,
// và đỏ ở đúng câu đã khai (`bao`): test này bắt được lỗi, không chỉ đang xanh.
//
// Tình huống lấy từ script đã xoá ở PR #695, sau khi đối chiếu cái nào production còn dùng và chưa có test chạy thật.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CTY, dungDbKeToan, NGUOI, SO, type DbKeToan, type HopDong, type SuaHong } from './fixtures/accountingChainDb';

let kt: DbKeToan;
beforeAll(async () => { kt = await dungDbKeToan(); }, 900_000);
afterAll(() => kt?.db.close());

interface Hong { hong: string; sua: SuaHong[]; bao: string | string[] }

/**
 * `bao`: nhãn của câu expect phải đỏ, kèm giá trị sai mà câu đó nhìn thấy. Tên có «lớp sau chặn» nghĩa là database còn một lớp
 * bảo vệ nữa: chỗ sửa hỏng không lọt, và `bao` là câu từ chối của lớp đó.
 */
function ca(ten: string, kichBan: () => Promise<void>, hongs: Hong[]) {
  describe(ten, () => {
    it('đúng trên hàm thật', kichBan, 60_000);
    for (const { hong, sua, bao } of hongs) it(`đỏ khi ${hong}`, async () => {
      const ketQua = await kt.lamHong(sua, kichBan).then(() => 'tình huống vẫn xanh trên hàm đã sửa hỏng', (e: Error & { actual?: unknown }) => `${e.message} | thấy ${JSON.stringify(e.actual)}`);
      for (const dau of [bao].flat()) expect(ketQua).toContain(dau);
    }, 60_000);
  });
}

/** Lời gọi phải bị từ chối đúng mã, đúng câu. */
async function tuChoi(nhan: string, viec: Promise<unknown>, ma: string, cau: string) {
  expect(await kt.loi(viec), nhan).toEqual({ ma, loi: expect.stringContaining(cau) });
}

/** Ba người không được làm việc này. Nhân viên hồ sơ xem được, lập hoá đơn và sửa hợp đồng được, nên có khi bị chặn ở lớp khác. */
async function chanNguoiNgoai(viec: string, goi: (nguoi: string) => Promise<unknown>, cau: string, cauHoSo = cau) {
  await tuChoi(`nhân viên chưa được cấp quyền ${viec}`, goi(NGUOI.khongQuyen), '42501', cau);
  await tuChoi(`nhân viên hồ sơ ${viec}`, goi(NGUOI.hoSo), '42501', cauHoSo);
  await tuChoi(`chủ công ty khác ${viec}`, goi(NGUOI.chuB), '42501', cau);
}

// ── Thao tác như trên web ──

function thu(hoaDon: string, tien: number, ngay: string, { du = 'REJECT', daThu = 0, nguoi = NGUOI.chu, so = SO.nganHang } = {}) {
  return kt.goi(nguoi, 'record_invoice_collection_v5', {
    p_invoice_id: hoaDon, p_collection_date: ngay, p_tenders: [{ gross_amount: tien, payment_method: 'TK', account_id: so }],
    p_overpay_action: du, p_allow_rounding: false, p_notes: null, p_receipt_image_url: null, p_expected_paid_amount: daThu, p_idempotency_key: kt.khoa(),
  });
}

const NGAY_THANH_LY = '2026-11-20';
const DOI_TRANG_THAI = 'set_termination_forfeit_status_v1';

const goiBoCoc = (nguoi: string, hd: HopDong, ngay = NGAY_THANH_LY) => kt.goi(nguoi, 'terminate_contract_forfeit', { p_contract_id: hd.hopDong, p_forfeit_date: ngay, p_extra_charges: [] });
/** Trả phòng khi còn nợ 1 triệu: trừ vào 3 triệu cọc. Số nhập hoàn lớn hơn cọc đã thu thì hàm chỉ tính phần đã thu. */
const goiTraPhong = (nguoi: string, hd: HopDong, ngay = NGAY_THANH_LY) => kt.goi(nguoi, 'terminate_contract_move_out', { p_contract_id: hd.hopDong, p_move_out_date: ngay, p_deposit_refund: 5_000_000, p_outstanding_debt: 1_000_000 });

/** Khách đã đóng 5 triệu tiền phòng và 3 triệu cọc, rồi bỏ cọc. */
async function boCoc() {
  const hd = await kt.hopDong();
  await thu(await kt.hoaDon(hd, { ngay: '2026-11-01', coc: 3_000_000 }), 8_000_000, '2026-11-03');
  const kq = await goiBoCoc(NGUOI.chu, hd);
  return { ...hd, chanThu: kq.pending_income_voucher_id, chanChi: kq.pending_expense_voucher_id, hoaDonBu: kq.settlement_invoice_id };
}

/** Khách đã đóng 3 triệu cọc, còn nợ hoá đơn 1 triệu. */
async function conNoMotTrieu() {
  const hd = await kt.hopDong();
  await thu(await kt.hoaDon(hd, { ngay: '2026-10-01', tien: 0, coc: 3_000_000 }), 3_000_000, '2026-10-03');
  return { ...hd, hoaDonNo: await kt.hoaDon(hd, { ngay: '2026-11-01', tien: 1_000_000 }) };
}

const doiTrangThai = (nguoi: string, phieu: string, trangThai: string) => kt.goi(nguoi, DOI_TRANG_THAI, { p_voucher_id: phieu, p_status: trangThai });

// ── Đọc sổ sách ──

const haiChan = (hd: HopDong) => kt.doc(`
  SELECT system_source AS chan, approval_status AS duyet, review_state AS vong_duyet FROM income_expenses
   WHERE contract_id = $1 AND system_source LIKE 'termination.forfeit%' ORDER BY system_source`, [hd.hopDong]);
const caHai = (duyet: string, vong_duyet: string) => ['termination.forfeit_offset', 'termination.forfeit_revenue'].map((chan) => ({ chan, duyet, vong_duyet }));

/** Khoản cấn trừ (CT): gạch nợ trên hoá đơn nhưng không có đồng tiền thật nào. */
const canTru = (hd: HopDong) => kt.doc(`
  SELECT p.amount::int AS gach_no, p.received_amount::int AS thuc_nhan, p.credit_amount::int AS tien_thua, p.change_amount::int AS tien_thoi
    FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.contract_id = $1 AND p.payment_method = 'CT'`, [hd.hopDong]);
const motKhoanCanTru = (gach_no: number) => [{ gach_no, thuc_nhan: 0, tien_thua: 0, tien_thoi: 0 }];

/** Tiền mà các phiếu của hợp đồng này đã làm tăng giảm trên từng sổ quỹ thật; sổ về 0 thì không có tên. */
const tienTrongSo = async (hd: HopDong) => Object.fromEntries((await kt.doc<{ so: string; tien: number }>(`
  SELECT a.name AS so, sum(l.signed_amount)::int AS tien FROM income_expense_posting_lines l JOIN income_expense_postings p ON p.id = l.posting_id
    JOIN income_expenses v ON v.id = p.voucher_id JOIN accounts a ON a.id = l.account_id
   WHERE v.contract_id = $1 AND NOT a.is_virtual GROUP BY a.id HAVING sum(l.signed_amount) <> 0`, [hd.hopDong])).map(({ so, tien }) => [so, tien]));

const hopDong = async (hd: HopDong) => (await kt.doc('SELECT status, deposit_paid::int AS coc FROM contracts WHERE id = $1', [hd.hopDong]))[0];
const hoaDon = async (id: string) => (await kt.doc('SELECT status, paid_amount::int AS da_thu, remaining_amount::int AS con_no FROM invoices WHERE id = $1', [id]))[0];

/** Lãi của toà trong một tháng, đúng hàm mà bước chốt lãi và trang Chia lợi nhuận đọc. Báo cáo lợi nhuận tự tính trên web theo cùng luật. */
const laiLo = async (hd: HopDong, thang: string) => (await kt.nhu<{ lai: number }>(NGUOI.chu, `
  SELECT coalesce(sum(net), 0)::int AS lai FROM fa_monthly_pnl_accrual($1::date, ($1::date + interval '1 month - 1 day')::date, ARRAY[$2::uuid])`, [`${thang}-01`, hd.toa]))[0].lai;

const PHAN_LOAI_CAN_TRU = 'app_private.classify_termination_payment_v1';
const THEO_CHAN = 'public.trg_forfeit_settle_on_approve';
const BO_COC = 'public.terminate_contract_forfeit';
const TRA_PHONG = 'public.terminate_contract_move_out';
const TRA_PHONG_LOI = 'public.terminate_contract_move_out_impl';
const THU_TIEN = 'public.record_invoice_collection_v5';
const DAO_PHIEU_THU = 'public.reverse_invoice_collection_v5';

describe('1. Bỏ cọc, trả phòng: khoản cấn trừ không phải tiền mặt', () => {
  ca('Bỏ cọc: cọc đã thu thành doanh thu, sổ quỹ không thêm đồng nào', async () => {
    const hd = await boCoc();
    await tuChoi('bỏ cọc lần hai', goiBoCoc(NGUOI.chu, hd), 'P0001', 'Hợp đồng đã thanh lý/hết hạn');
    expect(await canTru(hd), 'khoản cấn trừ').toEqual(motKhoanCanTru(3_000_000));
    expect(await haiChan(hd), 'hai chân').toEqual(caHai('APPROVED', 'RESOLVED'));
    expect(await tienTrongSo(hd), 'tiền trong sổ quỹ').toEqual({ 'Ngân hàng A': 8_000_000 });
    expect(await laiLo(hd, '2026-11'), 'lãi tháng bỏ cọc').toBe(8_000_000);
    expect(await hopDong(hd), 'hợp đồng').toEqual({ status: 'TERMINATED', coc: 0 });
    expect(await hoaDon(hd.hoaDonBu), 'hoá đơn bù cọc').toEqual({ status: 'PAID', da_thu: 3_000_000, con_no: 0 });
  }, [
    { hong: 'khoản cấn trừ bị ghi là tiền thật', sua: [
      { ham: PHAN_LOAI_CAN_TRU, cu: 'NEW.received_amount := 0;', moi: 'NEW.received_amount := NEW.amount;' },
      { ham: 'app_private.require_termination_forfeit_payment_v1', cu: 'AND payment.received_amount = 0', moi: '' },
    ], bao: ['khoản cấn trừ', '"thuc_nhan":3000000'] },
    { hong: 'chỉ chân doanh thu được duyệt (lớp sau chặn)', sua: [
      { ham: THEO_CHAN, cu: "AND approval_status IS DISTINCT FROM 'APPROVED';", moi: 'AND false;' },
    ], bao: 'Termination forfeit authorization no longer matches its exact accounting pair' },
    { hong: 'bút toán bỏ cọc nằm trên sổ quỹ thật (lớp sau chặn)', sua: [
      { ham: 'public.terminate_contract_forfeit_impl', cu: 'v_acc_int := public._internal_settlement_account(v_contract.user_id);', moi: `v_acc_int := '${SO.nganHang}';` },
    ], bao: 'Invoice hoặc sổ nội bộ của bỏ cọc không hợp lệ' },
    { hong: 'bỏ cọc được hai lần', sua: [
      { ham: 'public.terminate_contract_forfeit_impl', cu: "IF v_contract.status IN ('TERMINATED','EXPIRED') AND NOT", moi: 'IF false AND NOT' },
    ], bao: 'bỏ cọc lần hai: expected null' },
  ]);

  ca('Bỏ cọc khi cọc đã thu nhiều hơn cọc hợp đồng: dừng lại, không đoán số nào đúng', async () => {
    const hd = await kt.hopDong({ coc: 2_000_000 });
    await thu(await kt.hoaDon(hd, { ngay: '2026-11-01', coc: 3_000_000 }), 8_000_000, '2026-11-03');
    await tuChoi('bỏ cọc', goiBoCoc(NGUOI.chu, hd), '55000', 'cọc ĐÃ THU (3000000 đ) lớn hơn cọc THEO HỢP ĐỒNG (2000000 đ), dôi 1000000 đ');
    expect(await hopDong(hd), 'hợp đồng').toEqual({ status: 'ACTIVE', coc: 3_000_000 });
  }, [
    { hong: 'lặng lẽ lấy số nhỏ hơn', sua: [
      { ham: 'public.terminate_contract_forfeit_impl', cu: 'IF COALESCE(v_contract.deposit_paid, 0) > COALESCE(v_contract.total_deposit, 0) THEN', moi: 'IF false THEN' },
    ], bao: 'bỏ cọc: expected null' },
  ]);

  ca('Trả phòng: nợ trừ vào cọc cũng không phải tiền mặt, phần cọc còn lại chờ duyệt chi trả khách', async () => {
    const hd = await conNoMotTrieu();
    await goiTraPhong(NGUOI.chu, hd);
    await tuChoi('trả phòng lần hai', goiTraPhong(NGUOI.chu, hd), 'P0001', 'Hợp đồng đã thanh lý/hết hạn');
    expect(await canTru(hd), 'khoản cấn trừ').toEqual(motKhoanCanTru(1_000_000));
    expect(await kt.doc(`
      SELECT v.type, v.approval_status AS duyet, i.accounting_class AS loai, i.amount::int AS tien FROM income_expenses v JOIN income_expense_items i ON i.income_expense_id = v.id
       WHERE v.contract_id = $1 AND v.system_source = 'termination.refund'`, [hd.hopDong]), 'phiếu hoàn cọc').toEqual([{ type: 'EXPENSE', duyet: 'UNAPPROVED', loai: 'DEPOSIT', tien: 2_000_000 }]);
    expect(await tienTrongSo(hd), 'tiền trong sổ quỹ').toEqual({ 'Ngân hàng A': 3_000_000 });
    expect(await hopDong(hd), 'hợp đồng').toEqual({ status: 'TERMINATED', coc: 2_000_000 });
    expect(await hoaDon(hd.hoaDonNo), 'hoá đơn nợ').toEqual({ status: 'PAID', da_thu: 1_000_000, con_no: 0 });
  }, [
    { hong: 'khoản cấn trừ bị ghi là tiền thật', sua: [{ ham: PHAN_LOAI_CAN_TRU, cu: 'NEW.received_amount := 0;', moi: 'NEW.received_amount := NEW.amount;' }], bao: ['khoản cấn trừ', '"thuc_nhan":1000000'] },
    { hong: 'không lập phiếu hoàn cọc', sua: [{ ham: TRA_PHONG_LOI, cu: 'IF v_refund_dep > 0 OR v_refund_exc > 0 OR v_refund_owed > 0 THEN', moi: 'IF false THEN' }], bao: ['phiếu hoàn cọc', 'thấy []'] },
    { hong: 'hoàn đủ cọc dù khách còn nợ', sua: [{ ham: TRA_PHONG_LOI, cu: 'v_refund_dep  := v_deposit - v_applied_dep;', moi: 'v_refund_dep  := v_deposit;' }], bao: ['phiếu hoàn cọc', '"tien":3000000'] },
    { hong: 'hoàn quá số cọc đã thu', sua: [{ ham: TRA_PHONG_LOI, cu: 'v_deposit := LEAST(GREATEST(COALESCE(p_deposit_refund, 0), 0), COALESCE(v_contract.deposit_paid, 0));', moi: 'v_deposit := GREATEST(COALESCE(p_deposit_refund, 0), 0);' }], bao: ['phiếu hoàn cọc', '"tien":4000000'] },
    { hong: 'tiền hoàn cọc bị tính là chi phí', sua: [{ ham: TRA_PHONG_LOI, cu: 'SET is_deposit = TRUE WHERE id = v_type_dep AND is_deposit IS DISTINCT FROM TRUE;', moi: 'SET is_deposit = FALSE WHERE id = v_type_dep AND is_deposit IS DISTINCT FROM FALSE;' }], bao: ['phiếu hoàn cọc', '"loai":"PNL"'] },
    { hong: 'trả phòng được hai lần (lớp sau chặn)', sua: [{ ham: TRA_PHONG_LOI, cu: "IF v_contract.status IN ('TERMINATED','EXPIRED') AND NOT", moi: 'IF false AND NOT' }], bao: ['trả phòng lần hai', 'Công nợ đã thay đổi'] },
  ]);

  for (const [viec, ham, lam] of [['bỏ cọc', BO_COC, goiBoCoc], ['trả phòng', TRA_PHONG, goiTraPhong]] as const) ca(`Chỉ người có quyền thanh lý của đúng công ty ${viec} được`, async () => {
    const hd = await conNoMotTrieu();
    await chanNguoiNgoai(viec, (nguoi) => lam(nguoi, hd), 'Missing permission to terminate contract', '[THIEU_QUYEN:contracts.terminate]');
    expect(await hopDong(hd), 'hợp đồng').toEqual({ status: 'ACTIVE', coc: 3_000_000 });
  }, [
    { hong: `sửa được hợp đồng là ${viec} được`, sua: [{ ham, cu: "'contracts.terminate'", moi: "'contracts.edit'" }], bao: `nhân viên hồ sơ ${viec}: expected null` },
    { hong: `ai cũng ${viec} được`, sua: [
      { ham, cu: 'IF NOT (\n    public.is_super_admin()', moi: 'IF NOT (\n    true' },
      { ham: 'app_private.require_building_perm_v1', cu: 'IF app_private.has_building_perm_v1(p_building_id, VARIADIC p_permission_keys) THEN', moi: 'IF true THEN' },
    ], bao: `nhân viên chưa được cấp quyền ${viec}: expected null` },
  ]);

  for (const [viec, ham, bienNgay, lam, hong, bao] of [
    ['bỏ cọc', BO_COC, 'p_forfeit_date', goiBoCoc, 'ngày nào cũng bỏ cọc được', 'bỏ cọc ngày 31/08: expected null'],
    ['trả phòng', TRA_PHONG, 'p_move_out_date', goiTraPhong, 'ngày nào cũng trả phòng được (lớp sau chặn)', 'Move-out date (2026-08-31) cannot be before contract start date (2026-09-01)'],
  ] as const) ca(`Không ${viec} được trước ngày bắt đầu hợp đồng`, async () => {
    const hd = await conNoMotTrieu();
    await tuChoi(`${viec} ngày 31/08`, lam(NGUOI.chu, hd, '2026-08-31'), 'P0001', '(31/08/2026) không được trước ngày bắt đầu hợp đồng (01/09/2026)');
    expect(await hopDong(hd), 'hợp đồng').toEqual({ status: 'ACTIVE', coc: 3_000_000 });
  }, [{ hong, sua: [{ ham: `${ham}_impl`, cu: `IF ${bienNgay} < v_contract.start_date THEN`, moi: 'IF false THEN' }], bao }]);

  ca('Bỏ duyệt rồi duyệt lại: hai chân đi cùng nhau, khoản cấn trừ lập lại đúng một lần', async () => {
    const hd = await boCoc();
    await doiTrangThai(NGUOI.nhanVien, hd.chanChi, 'UNAPPROVED');
    expect(await haiChan(hd), 'bỏ duyệt: hai chân').toEqual(caHai('UNAPPROVED', 'PENDING'));
    expect(await canTru(hd), 'bỏ duyệt: khoản cấn trừ').toEqual([]);
    expect(await hoaDon(hd.hoaDonBu), 'bỏ duyệt: hoá đơn bù cọc').toEqual({ status: 'OVERDUE', da_thu: 0, con_no: 3_000_000 });
    expect(await hopDong(hd), 'bỏ duyệt: tiền cọc').toEqual({ status: 'TERMINATED', coc: 3_000_000 });
    expect(await laiLo(hd, '2026-11'), 'bỏ duyệt: lãi').toBe(5_000_000);

    await doiTrangThai(NGUOI.nhanVien, hd.chanThu, 'APPROVED');
    await doiTrangThai(NGUOI.nhanVien, hd.chanChi, 'APPROVED');
    expect(await haiChan(hd), 'duyệt lại: hai chân').toEqual(caHai('APPROVED', 'RESOLVED'));
    expect(await canTru(hd), 'duyệt lại: khoản cấn trừ').toEqual(motKhoanCanTru(3_000_000));
    expect(await hopDong(hd), 'duyệt lại: tiền cọc').toEqual({ status: 'TERMINATED', coc: 0 });
    expect(await laiLo(hd, '2026-11'), 'duyệt lại: lãi').toBe(8_000_000);
  }, [
    { hong: 'bỏ duyệt mà khoản cấn trừ vẫn còn', sua: [{ ham: THEO_CHAN, cu: 'WHERE payment.id = v_payment_id;', moi: 'WHERE false;' }], bao: ['bỏ duyệt: khoản cấn trừ', '"gach_no":3000000'] },
    { hong: 'bỏ duyệt một chân, chân kia đứng yên', sua: [{ ham: THEO_CHAN, cu: 'AND approval_status IS DISTINCT FROM NEW.approval_status;', moi: 'AND false;' }], bao: ['bỏ duyệt: hai chân', '"chan":"termination.forfeit_offset","duyet":"APPROVED"'] },
  ]);

  ca('Huỷ: hai chân cùng huỷ, trả lại cọc, không duyệt lại được', async () => {
    const hd = await boCoc();
    await doiTrangThai(NGUOI.chu, hd.chanChi, 'CANCELLED');
    expect(await haiChan(hd), 'huỷ: hai chân').toEqual(caHai('CANCELLED', 'RESOLVED'));
    expect(await canTru(hd), 'huỷ: khoản cấn trừ').toEqual([]);
    expect(await hopDong(hd), 'huỷ: tiền cọc').toEqual({ status: 'TERMINATED', coc: 3_000_000 });
    expect(await laiLo(hd, '2026-11'), 'huỷ: lãi').toBe(5_000_000);
    await tuChoi('duyệt lại phiếu đã huỷ', doiTrangThai(NGUOI.chu, hd.chanThu, 'APPROVED'), '55000', 'Cancelled forfeit vouchers are terminal');
  }, [
    { hong: 'huỷ một chân, chân kia đứng yên', sua: [{ ham: THEO_CHAN, cu: 'AND approval_status IS DISTINCT FROM NEW.approval_status;', moi: 'AND false;' }], bao: ['huỷ: hai chân', '"chan":"termination.forfeit_offset","duyet":"APPROVED"'] },
    { hong: 'phiếu đã huỷ duyệt lại được', sua: [
      { ham: `public.${DOI_TRANG_THAI}`, cu: "AND voucher.approval_status = 'CANCELLED'", moi: 'AND false' },
      { ham: 'app_private.guard_termination_forfeit_voucher_v1', cu: "AND OLD.approval_status = 'CANCELLED'", moi: 'AND false' },
    ], bao: 'duyệt lại phiếu đã huỷ: expected null' },
  ]);

  ca('Chỉ người có quyền duyệt của đúng công ty đổi được trạng thái cặp phiếu', async () => {
    const hd = await boCoc();
    const [phieuThuThuong] = await kt.doc<{ id: string }>(`SELECT id FROM income_expenses WHERE contract_id = $1 AND system_source = 'invoice.collection.v5'`, [hd.hopDong]);
    await chanNguoiNgoai('bỏ duyệt', (nguoi) => doiTrangThai(nguoi, hd.chanThu, 'UNAPPROVED'), 'Missing elevated permission to change forfeit voucher status');
    await tuChoi('trạng thái lạ', doiTrangThai(NGUOI.chu, hd.chanThu, 'DRAFT'), '22023', 'Unsupported forfeit voucher status');
    await tuChoi('phiếu thu thường', doiTrangThai(NGUOI.chu, phieuThuThuong.id, 'CANCELLED'), '55000', 'Voucher is not a termination forfeit pair');
    expect(await haiChan(hd), 'hai chân sau các lần bị từ chối').toEqual(caHai('APPROVED', 'RESOLVED'));
  }, [
    { hong: 'bỏ kiểm quyền duyệt', sua: [{ ham: `public.${DOI_TRANG_THAI}`, cu: 'IF NOT (public.is_super_admin() OR COALESCE(v_allowed, false)) THEN', moi: 'IF false THEN' }], bao: 'nhân viên chưa được cấp quyền bỏ duyệt: expected null' },
    { hong: 'xem được phiếu là đổi được trạng thái', sua: [{ ham: `public.${DOI_TRANG_THAI}`, cu: "'income_expenses.approve',", moi: "'income_expenses.view'," }], bao: 'nhân viên hồ sơ bỏ duyệt: expected null' },
  ]);

  ca('Hoá đơn bù cọc đã có tiền thật thì không duyệt lại bút toán cọc', async () => {
    const hd = await boCoc();
    await doiTrangThai(NGUOI.chu, hd.chanThu, 'UNAPPROVED');
    await thu(hd.hoaDonBu, 3_000_000, '2026-11-21');
    await tuChoi('duyệt lại khi hoá đơn đã có tiền', doiTrangThai(NGUOI.chu, hd.chanThu, 'APPROVED'), '55000', 'Forfeit invoice already has settlement activity');
    expect(await haiChan(hd), 'hai chân').toEqual(caHai('UNAPPROVED', 'PENDING'));
    expect(await hoaDon(hd.hoaDonBu), 'hoá đơn bù cọc').toEqual({ status: 'PAID', da_thu: 3_000_000, con_no: 0 });
  }, [
    { hong: 'bỏ bước xem hoá đơn đã có tiền chưa', sua: [
      { ham: THEO_CHAN, cu: "RAISE EXCEPTION 'Forfeit invoice already has settlement activity'\n                USING ERRCODE = '55000';", moi: 'NULL;' },
      { ham: 'app_private.require_termination_forfeit_payment_v1', cu: 'WHERE other_payment.invoice_id = auth_row.invoice_id', moi: 'WHERE false' },
    ], bao: 'duyệt lại khi hoá đơn đã có tiền: expected null' },
  ]);

  ca('Không ai ghi giả khoản cấn trừ, không ai sửa hay xoá được khoản thật', async () => {
    const hd = await boCoc();
    const [that] = await kt.doc<{ id: string; notes: string }>(`SELECT p.id, p.notes FROM payments p WHERE p.invoice_id = $1`, [hd.hoaDonBu]);
    const no = await kt.hoaDon(hd, { ngay: '2026-12-01' });
    const ghiGia = (nguoi: string, ghiChu: string) => kt.nhu(nguoi, `
      INSERT INTO payments (user_id, organization_id, invoice_id, amount, payment_method, payment_date, notes) SELECT $1, organization_id, id, 1000000, 'CT', '2026-12-02', $3 FROM invoices WHERE id = $2`, [nguoi, no, ghiChu]);
    const chiHamThanhLy = ['55000', 'Payment cấn trừ thanh lý phải được tạo bởi writer thanh lý hợp lệ'] as const;
    await tuChoi('ghi giả khoản cấn trừ trả phòng', ghiGia(NGUOI.nhanVien, 'Quyết toán khi thanh lý 02/12/2026'), ...chiHamThanhLy);
    await tuChoi('ghi giả khoản cấn trừ bỏ cọc', ghiGia(NGUOI.chu, that.notes), ...chiHamThanhLy);

    const batBien = ['55000', 'Termination non-cash payment is immutable outside its trusted writer'] as const;
    await tuChoi('chủ sửa khoản cấn trừ', kt.nhu(NGUOI.chu, 'UPDATE payments SET amount = 1 WHERE id = $1', [that.id]), ...batBien);
    await tuChoi('chủ biến khoản cấn trừ thành tiền thật', kt.nhu(NGUOI.chu, 'UPDATE payments SET received_amount = amount WHERE id = $1', [that.id]), '42501', 'Canonical payment fields are core-writer only');
    await tuChoi('chủ xoá khoản cấn trừ', kt.nhu(NGUOI.chu, 'DELETE FROM payments WHERE id = $1', [that.id]), ...batBien);
    await tuChoi('mã trong database xoá khoản cấn trừ', kt.doc('DELETE FROM payments WHERE id = $1', [that.id]), ...batBien);
    expect(await canTru(hd), 'khoản cấn trừ').toEqual(motKhoanCanTru(3_000_000));
    expect(await hoaDon(no), 'hoá đơn bị nhắm tới').toMatchObject({ da_thu: 0, con_no: 5_000_000 });
  }, [
    { hong: 'ai cũng tạo được khoản cấn trừ', sua: [
      { ham: PHAN_LOAI_CAN_TRU, cu: 'IF NOT v_core_writer THEN', moi: 'IF false THEN' },
      { ham: PHAN_LOAI_CAN_TRU, cu: "RAISE EXCEPTION 'Payment move-out does not match the active termination context'\n      USING ERRCODE = '55000';", moi: 'NULL;' },
    ], bao: 'ghi giả khoản cấn trừ trả phòng: expected null' },
    { hong: 'ai cũng sửa được khoản cấn trừ', sua: [{ ham: 'app_private.guard_termination_non_cash_payment_v1', cu: 'IF NOT v_writer THEN', moi: 'IF false THEN' }], bao: 'chủ sửa khoản cấn trừ: expected null' },
  ]);

  ca('Không ai sửa thẳng được cặp phiếu bỏ cọc', async () => {
    const hd = await boCoc();
    const suaPhieu = ['UPDATE income_expenses SET total_amount = 1 WHERE id = $1', [hd.chanThu]] as const;
    const suaMuc = ['UPDATE income_expense_items SET amount = 1, unit_price = 1 WHERE income_expense_id = $1', [hd.chanThu]] as const;
    const themPhieu = [`INSERT INTO income_expenses (user_id, organization_id, type, name, building_id, room_id, contract_id, account_id, voucher_date, total_amount, approval_status, system_source)
      SELECT user_id, organization_id, type, 'Phiếu giả', building_id, room_id, contract_id, account_id, voucher_date, total_amount, 'UNAPPROVED', system_source FROM income_expenses WHERE id = $1`, [hd.chanThu]] as const;
    await tuChoi('chủ sửa phiếu', kt.nhu(NGUOI.chu, suaPhieu[0], [...suaPhieu[1]]), '42501', 'permission denied for table income_expenses');
    await tuChoi('chủ thêm phiếu giả', kt.nhu(NGUOI.chu, themPhieu[0], [...themPhieu[1]]), '42501', 'permission denied for table income_expenses');
    await tuChoi('chủ sửa hạng mục', kt.nhu(NGUOI.chu, suaMuc[0], [...suaMuc[1]]), '42501', 'permission denied for table income_expense_items');
    await tuChoi('mã trong database sửa phiếu', kt.doc(suaPhieu[0], [...suaPhieu[1]]), '55000', 'Bút toán bỏ cọc chỉ được tạo hoặc sửa bởi writer thanh lý');
    await tuChoi('mã trong database thêm phiếu giả', kt.doc(themPhieu[0], [...themPhieu[1]]), '55000', 'Bút toán bỏ cọc chỉ được tạo hoặc sửa bởi writer thanh lý');
    await tuChoi('mã trong database sửa hạng mục', kt.doc(suaMuc[0], [...suaMuc[1]]), '55000', 'Hạng mục bỏ cọc chỉ được sửa bởi writer thanh lý');
    expect(await haiChan(hd), 'hai chân').toEqual(caHai('APPROVED', 'RESOLVED'));
  }, [
    { hong: 'bảng phiếu mở quyền ghi cho web', sua: [{ lenh: 'GRANT UPDATE ON public.income_expenses TO authenticated', hoan: 'REVOKE UPDATE ON public.income_expenses FROM authenticated' }], bao: 'chủ sửa phiếu: expected null' },
    { hong: 'bỏ lớp giữ phiếu', sua: [{ ham: 'app_private.guard_termination_forfeit_voucher_v1', cu: 'IF NOT v_writer THEN', moi: 'IF false THEN' }], bao: 'mã trong database sửa phiếu: expected null' },
    { hong: 'bỏ lớp giữ hạng mục (lớp sau chặn)', sua: [{ ham: 'app_private.guard_termination_forfeit_item_v1', cu: 'IF NOT v_writer THEN', moi: 'IF false THEN' }], bao: ['mã trong database sửa hạng mục', 'Bút toán bỏ cọc chỉ được tạo hoặc sửa bởi writer thanh lý'] },
  ]);
});

// ── Tiền thừa ──

/** Khách đóng dư hai lần: 200 nghìn trước, 300 nghìn sau. */
async function dongDuHaiLan() {
  const hd = await kt.hopDong({ coc: 0 });
  const truoc = await thu(await kt.hoaDon(hd, { ngay: '2026-09-01' }), 5_200_000, '2026-09-03', { du: 'CREDIT' });
  const hoaDon10 = await kt.hoaDon(hd, { ngay: '2026-10-01' });
  await thu(hoaDon10, 5_300_000, '2026-10-03', { du: 'CREDIT' });
  return { ...hd, hoaDon10, thuTruoc: truoc.collection_id };
}

/** Hoá đơn tháng 5 triệu, trừ bớt `can` đồng tiền thừa của khách. */
async function hoaDonCan(hd: HopDong, thang: string, can: number, nguoi = NGUOI.chu): Promise<string> {
  const kq = await kt.goi(nguoi, 'create_invoice_with_credit_v1', {
    p_contract_id: hd.hopDong, p_building_id: hd.toa, p_room_id: hd.phong, p_billing_month: thang, p_issue_date: `${thang}-01`, p_due_date: `${thang}-05`, p_kind: 'MONTHLY',
    p_subtotal: 5_000_000, p_discount_amount: can, p_total_amount: 5_000_000 - can, p_previous_debt: 0, p_applied_credit: can, p_idempotency_key: kt.khoa(),
    p_items: [{ type: 'RENT', description: 'Tiền phòng', unit_price: 5_000_000, quantity: 1, amount: 5_000_000 }],
  });
  return kq.invoice_id;
}

const huyHoaDon = (id: string, nguoi = NGUOI.chu) => kt.goi(nguoi, 'cancel_invoice_with_credit_v1', { p_invoice_id: id, p_idempotency_key: kt.khoa() });
const xoaHoaDon = (id: string, nguoi = NGUOI.chu) => kt.goi(nguoi, 'soft_delete_invoice_with_credit_v1', { p_invoice_id: id, p_idempotency_key: kt.khoa() });
const dao = (lanThu: string, ngay: string, nguoi = NGUOI.chu) => kt.goi(nguoi, 'reverse_invoice_collection_v5', { p_collection_id: lanThu, p_reversal_date: ngay, p_reason: 'Thu nhầm khoản này', p_idempotency_key: kt.khoa() });
const soDu = (nguoi: string, hd: HopDong) => kt.goi<string>(nguoi, 'get_customer_credit_balance_v1', { p_contract_id: hd.hopDong }).then(Number);
/** Số còn lại của từng khoản tiền thừa, khoản cũ đứng trước. */
const conLai = async (hd: HopDong) => (await kt.doc<{ con: number }>('SELECT remaining_amount::int AS con FROM customer_credit_lots WHERE contract_id = $1 ORDER BY created_at', [hd.hopDong])).map((lo) => lo.con);

const CAN_TIEN_THUA = 'app_private.apply_customer_credit_fifo_v1';
const GO_TIEN_THUA = 'app_private.reverse_customer_credit_application_lifo_v1';

describe('2. Tiền thừa của khách', () => {
  ca('Cấn vào hoá đơn mới: khoản cũ dùng trước, không cấn quá số dư', async () => {
    const hd = await dongDuHaiLan();
    await tuChoi('cấn quá số dư', hoaDonCan(hd, '2026-11', 600_000), '22023', 'Insufficient customer credit: requested 600000.00, available 500000.00');
    const moi = await hoaDonCan(hd, '2026-11', 250_000);
    expect(await conLai(hd), 'khoản cũ dùng trước').toEqual([0, 250_000]);
    expect(await soDu(NGUOI.chu, hd), 'số dư còn lại').toBe(250_000);
    expect(await hoaDon(moi), 'hoá đơn mới').toMatchObject({ da_thu: 0, con_no: 4_750_000 });
  }, [
    { hong: 'khoản mới bị dùng trước', sua: [{ ham: CAN_TIEN_THUA, cu: 'ORDER BY lot.created_at, lot.id\n    FOR UPDATE\n  LOOP', moi: 'ORDER BY lot.created_at DESC, lot.id\n    FOR UPDATE\n  LOOP' }], bao: ['khoản cũ dùng trước', '[200000,50000]'] },
    { hong: 'cấn được quá số dư', sua: [
      { ham: CAN_TIEN_THUA, cu: 'IF v_requested > v_available THEN', moi: 'IF false THEN' },
      { ham: CAN_TIEN_THUA, cu: 'IF v_remaining <> 0 THEN', moi: 'IF false THEN' },
    ], bao: 'cấn quá số dư: expected null' },
  ]);

  ca('Gỡ khoản đã cấn: lần cấn mới gỡ trước, gỡ xong trả lại đủ', async () => {
    const hd = await dongDuHaiLan();
    const canTruoc = await hoaDonCan(hd, '2026-11', 250_000);
    const canSau = await hoaDonCan(hd, '2026-12', 100_000);
    expect(await conLai(hd), 'sau hai lần cấn').toEqual([0, 150_000]);
    await tuChoi('huỷ hoá đơn cấn trước', huyHoaDon(canTruoc), '55000', 'Customer credit applications must be reversed in LIFO order');
    await tuChoi('xoá hoá đơn cấn trước', xoaHoaDon(canTruoc), '55000', 'Customer credit applications must be reversed in LIFO order');
    await xoaHoaDon(canSau);
    expect(await conLai(hd), 'xoá mềm hoá đơn cấn sau').toEqual([0, 250_000]);
    await huyHoaDon(canTruoc);
    expect(await conLai(hd), 'huỷ nốt hoá đơn cấn trước').toEqual([200_000, 300_000]);
    expect(await soDu(NGUOI.chu, hd), 'số dư').toBe(500_000);
  }, [
    { hong: 'gỡ được lần cấn cũ trước', sua: [{ ham: GO_TIEN_THUA, cu: 'IF v_latest_application_id IS DISTINCT FROM p_application_id THEN', moi: 'IF false THEN' }], bao: 'huỷ hoá đơn cấn trước: expected null' },
    { hong: 'xoá mềm hoá đơn mà không trả lại tiền thừa', sua: [{ ham: 'public.soft_delete_invoice_with_credit_v1', cu: "v_credit := app_private.reverse_invoice_customer_credit_v1(\n    v_actor, p_invoice_id, 'Delete invoice and restore applied customer credit', v_key\n  );", moi: 'NULL;' }], bao: 'xoá hoá đơn cấn trước: expected null' },
    { hong: 'gỡ mà không cộng lại số còn lại', sua: [{ ham: GO_TIEN_THUA, cu: 'v_new_remaining := v_lot.remaining_amount + v_application.amount;', moi: 'v_new_remaining := v_lot.remaining_amount;' }], bao: ['xoá mềm hoá đơn cấn sau', '[0,150000]'] },
  ]);

  ca('Tiền thừa đã dùng thì không đảo được phiếu thu sinh ra nó', async () => {
    const hd = await dongDuHaiLan();
    const daCan = await hoaDonCan(hd, '2026-11', 100_000);
    await tuChoi('đảo phiếu có tiền thừa đã dùng', dao(hd.thuTruoc, '2026-11-10'), '55000', 'Credit của collection đã được sử dụng; phải unwind trước khi hoàn tác');
    expect(await tienTrongSo(hd), 'sổ quỹ khi bị từ chối').toEqual({ 'Ngân hàng A': 10_500_000 });
    await huyHoaDon(daCan);
    await dao(hd.thuTruoc, '2026-11-10');
    expect(await conLai(hd), 'tiền thừa sau khi đảo').toEqual([0, 300_000]);
    expect(await soDu(NGUOI.chu, hd), 'số dư sau khi đảo').toBe(300_000);
    expect(await tienTrongSo(hd), 'sổ quỹ sau khi đảo').toEqual({ 'Ngân hàng A': 5_300_000 });
  }, [
    { hong: 'đảo được phiếu có tiền thừa đã dùng', sua: [{ ham: DAO_PHIEU_THU, cu: 'IF FOUND AND v_credit_lot.remaining_amount <> v_credit_lot.amount THEN', moi: 'IF false THEN' }], bao: 'đảo phiếu có tiền thừa đã dùng: expected null' },
  ]);

  ca('Hoá đơn đã thu đủ và còn giữ tiền thừa thì không xoá, không huỷ được', async () => {
    const hd = await dongDuHaiLan();
    await tuChoi('xoá hoá đơn đang giữ tiền thừa', xoaHoaDon(hd.hoaDon10), '55000', 'Invoice cannot be deleted in its current state');
    await tuChoi('huỷ hoá đơn đang giữ tiền thừa', huyHoaDon(hd.hoaDon10), 'P0001', 'Không thể huỷ hoá đơn ở trạng thái này');
    await tuChoi('xoá thẳng trên bảng hoá đơn', kt.nhu(NGUOI.chu, 'UPDATE invoices SET deleted_at = now() WHERE id = $1', [hd.hoaDon10]), '42501', 'Hóa đơn đã phát hành cần điều chỉnh qua RPC');
    expect(await soDu(NGUOI.chu, hd), 'số dư').toBe(500_000);
  }, [
    { hong: 'xoá được hoá đơn đang giữ tiền thừa', sua: [
      { ham: 'public.soft_delete_invoice_with_credit_v1', cu: "IF v_invoice.status NOT IN ('DRAFT', 'APPROVED')\n     OR COALESCE(v_invoice.paid_amount, 0) <> 0 THEN", moi: 'IF false THEN' },
      { ham: 'app_private.assert_invoice_credit_cancellable_v1', cu: "AND lot.status <> 'REVERSED'", moi: 'AND false' },
    ], bao: 'xoá hoá đơn đang giữ tiền thừa: expected null' },
  ]);

  ca('Tiền thừa kiểu cũ chưa gắn khoản: dừng lại, không đoán số dư', async () => {
    const hd = await dongDuHaiLan();
    await kt.doc(`INSERT INTO excess_amounts (organization_id, user_id, contract_id, amount, description) SELECT organization_id, user_id, id, 100000, 'Tiền thừa kiểu cũ' FROM contracts WHERE id = $1`, [hd.hopDong]);
    const dungLai = ['55000', 'Legacy customer credit requires manual reconciliation'] as const;
    await tuChoi('xem số dư', soDu(NGUOI.chu, hd), ...dungLai);
    await tuChoi('cấn vào hoá đơn', hoaDonCan(hd, '2026-11', 100_000), ...dungLai);
  }, [
    { hong: 'xem số dư bỏ qua dòng kiểu cũ', sua: [{ ham: 'public.get_customer_credit_balance_v1', cu: 'AND excess.amount <> 0', moi: 'AND false' }], bao: 'xem số dư: expected null' },
    { hong: 'cấn tiền bỏ qua dòng kiểu cũ', sua: [{ ham: CAN_TIEN_THUA, cu: 'AND excess.amount <> 0', moi: 'AND false' }], bao: 'cấn vào hoá đơn: expected null' },
  ]);

  ca('Sổ tiền thừa chỉ hàm hệ thống ghi được', async () => {
    const hd = await dongDuHaiLan();
    const them = `INSERT INTO excess_amounts (organization_id, user_id, contract_id, amount, description) SELECT organization_id, user_id, id, 1000000, 'Tự cộng' FROM contracts WHERE id = $1`;
    const tang = 'UPDATE excess_amounts SET amount = amount + 1000000 WHERE contract_id = $1';
    const tangLo = 'UPDATE customer_credit_lots SET amount = amount + 1000000, remaining_amount = remaining_amount + 1000000 WHERE contract_id = $1';
    await tuChoi('chủ tự thêm tiền thừa', kt.nhu(NGUOI.chu, them, [hd.hopDong]), '42501', 'permission denied for table excess_amounts');
    await tuChoi('chủ sửa tiền thừa', kt.nhu(NGUOI.chu, tang, [hd.hopDong]), '42501', 'permission denied for table excess_amounts');
    await tuChoi('chủ sửa số còn lại', kt.nhu(NGUOI.chu, tangLo, [hd.hopDong]), '42501', 'permission denied for table customer_credit_lots');
    await tuChoi('chủ gọi thẳng hàm cấn', kt.goi(NGUOI.chu, 'apply_customer_credit_v1', {
      p_contract_id: hd.hopDong, p_amount: 100_000, p_invoice_id: hd.hoaDon10, p_application_kind: 'MANUAL', p_description: 'Tự cấn', p_idempotency_key: kt.khoa() }), '42501', 'permission denied for function apply_customer_credit_v1');
    await tuChoi('chủ gọi thẳng hàm gỡ', kt.goi(NGUOI.chu, 'reverse_customer_credit_application_v1', {
      p_application_id: crypto.randomUUID(), p_reason: 'Tự gỡ khoản cấn', p_idempotency_key: kt.khoa() }), '42501', 'permission denied for function reverse_customer_credit_application_v1');
    await tuChoi('mã trong database sửa tiền thừa', kt.doc(tang, [hd.hopDong]), '55000', 'Customer credit ledger rows are core-writer only');
    await tuChoi('mã trong database xoá tiền thừa', kt.doc('DELETE FROM excess_amounts WHERE contract_id = $1', [hd.hopDong]), '55000', 'Customer credit ledger rows are core-writer only');
    expect(await soDu(NGUOI.chu, hd), 'số dư').toBe(500_000);
  }, [
    { hong: 'bảng tiền thừa mở quyền ghi cho web', sua: [{ lenh: 'GRANT INSERT ON public.excess_amounts TO authenticated', hoan: 'REVOKE INSERT ON public.excess_amounts FROM authenticated' }], bao: 'chủ tự thêm tiền thừa: expected null' },
    { hong: 'bảng số còn lại mở quyền ghi cho web', sua: [{ lenh: 'GRANT UPDATE ON public.customer_credit_lots TO authenticated', hoan: 'REVOKE UPDATE ON public.customer_credit_lots FROM authenticated' }], bao: 'chủ sửa số còn lại: expected null' },
    { hong: 'hàm cấn mở cho web gọi thẳng', sua: [{ lenh: 'GRANT EXECUTE ON FUNCTION public.apply_customer_credit_v1(uuid, numeric, uuid, text, text, text) TO authenticated', hoan: 'REVOKE EXECUTE ON FUNCTION public.apply_customer_credit_v1(uuid, numeric, uuid, text, text, text) FROM authenticated' }], bao: 'chủ gọi thẳng hàm cấn: expected null' },
    { hong: 'bỏ lớp giữ sổ tiền thừa', sua: [{ ham: 'app_private.guard_customer_credit_ledger_v1', cu: 'IF v_sensitive AND NOT EXISTS (', moi: 'IF false AND NOT EXISTS (' }], bao: 'mã trong database sửa tiền thừa: expected null' },
  ]);

  // Chỉ nói về các hàm: ai xem được toà thì vẫn SELECT thẳng được hai bảng tiền thừa của toà đó.
  ca('Người chưa được cấp quyền và công ty khác không gọi được hàm xem, cấn, gỡ tiền thừa', async () => {
    const hd = await dongDuHaiLan();
    await chanNguoiNgoai('xem số dư', (nguoi) => soDu(nguoi, hd), 'Missing permission to view customer credit');
    // Nhân viên hồ sơ lập được hoá đơn, nhưng không được trừ tiền thừa của khách vào đó.
    await chanNguoiNgoai('cấn', (nguoi) => hoaDonCan(hd, '2026-11', 100_000, nguoi), 'Không có quyền tạo hoá đơn', 'Missing permission to apply customer credit');
    expect(await conLai(hd), 'tiền thừa').toEqual([200_000, 300_000]);
    const daCan = await hoaDonCan(hd, '2026-11', 100_000);
    await chanNguoiNgoai('huỷ hoá đơn đã cấn', (nguoi) => huyHoaDon(daCan, nguoi), 'Missing permission to cancel invoice');
    await chanNguoiNgoai('xoá hoá đơn đã cấn', (nguoi) => xoaHoaDon(daCan, nguoi), 'Missing permission to delete invoice');
    expect(await conLai(hd), 'tiền thừa sau khi chủ cấn').toEqual([100_000, 300_000]);
  }, [
    { hong: 'bỏ kiểm quyền xem', sua: [{ ham: 'public.get_customer_credit_balance_v1', cu: 'IF NOT COALESCE(v_authz, false) THEN', moi: 'IF false THEN' }], bao: 'nhân viên chưa được cấp quyền xem số dư: expected null' },
    { hong: 'xem được toà là xem được số dư', sua: [{ ham: 'public.get_customer_credit_balance_v1', cu: "'excess_amounts.view'", moi: "'buildings.view'" }], bao: 'nhân viên hồ sơ xem số dư: expected null' },
    { hong: 'lập được hoá đơn là cấn được tiền thừa', sua: [{ ham: CAN_TIEN_THUA, cu: "'excess_amounts.edit'", moi: "'invoices.create'" }], bao: 'nhân viên hồ sơ cấn: expected null' },
    { hong: 'ai cũng huỷ được hoá đơn đã cấn (lớp sau chặn)', sua: [{ ham: 'public.cancel_invoice_with_credit_v1', cu: 'IF NOT app_private.can_edit_invoice_building_v1(v_invoice.building_id) THEN', moi: 'IF false THEN' }],
      bao: ['nhân viên chưa được cấp quyền huỷ hoá đơn đã cấn', '[THIEU_QUYEN:invoices.cancel|invoices.delete]'] },
    { hong: 'ai cũng xoá được hoá đơn đã cấn (lớp sau chặn)', sua: [{ ham: 'public.soft_delete_invoice_with_credit_v1', cu: 'IF NOT app_private.can_edit_invoice_building_v1(v_invoice.building_id) THEN', moi: 'IF false THEN' }],
      bao: ['nhân viên chưa được cấp quyền xoá hoá đơn đã cấn', 'Missing permission to reverse customer credit'] },
  ]);
});

// ── Thu lại, lãi lỗ theo tháng ──

/** Doanh thu và cọc của các phiếu thu còn hiệu lực trên một hoá đơn. */
const tachTien = async (hoaDonId: string) => (await kt.doc(`
  SELECT coalesce(sum(i.amount) FILTER (WHERE i.accounting_class = 'PNL'), 0)::int AS doanh_thu, coalesce(sum(i.amount) FILTER (WHERE i.accounting_class = 'DEPOSIT'), 0)::int AS coc
    FROM income_expenses v JOIN income_expense_items i ON i.income_expense_id = v.id WHERE v.invoice_id = $1 AND v.type = 'INCOME' AND v.approval_status = 'APPROVED'`, [hoaDonId]))[0];

const theoThang = (nguon: string) => `SELECT to_char(payment_date, 'YYYY-MM') AS thang, sum(collected_amount)::int AS tien FROM ${nguon} WHERE invoice_id = $1 GROUP BY 1 ORDER BY 1`;
/** «Đã thu» ở Trang chủ và hộp các lần thanh toán: chỉ các khoản còn hiệu lực, theo ngày thu. */
const daThu = (hoaDonId: string) => kt.nhu(NGUOI.chu, theoThang('active_payment_receipts'), [hoaDonId]);
/** Nguồn của báo cáo «Chu kỳ Thu → Bàn giao»: lần thu ghi ở ngày thu, lần đảo ghi âm ở ngày đảo. */
const lanThuVaLanDao = (hoaDonId: string) => kt.doc(theoThang('payment_receipt_events'), [hoaDonId]);

/** Doanh thu theo ngày phiếu, đúng hàm mà biểu đồ doanh thu ở Trang chủ đọc. */
const doanhThuTheoNgay = async (hd: HopDong, thang: string) => (await kt.nhu<{ tien: number }>(NGUOI.chu, `
  SELECT coalesce(sum(revenue), 0)::int AS tien FROM revenue_by_month($1::date, ($1::date + interval '1 month - 1 day')::date, $2::uuid)`, [`${thang}-01`, hd.toa]))[0].tien;

/** Phiếu ghi sau giờ chốt không thuộc số đã chốt. Đồng hồ database nhúng chỉ tới mili giây, nên nghỉ một nhịp cho việc sau đó có giờ muộn hơn. */
async function chotLai(hd: HopDong, thang: string) {
  await kt.doc(`
    INSERT INTO profit_monthly (user_id, building_id, period_month, organization_id, status, locked_at, locked_by, source_hash, source_captured_at)
      SELECT user_id, id, $2::date, organization_id, 'LOCKED', now(), user_id, repeat('0', 32), now() FROM buildings WHERE id = $1`, [hd.toa, `${thang}-01`]);
  await new Promise((xong) => setTimeout(xong, 5));
}

/** Khoản thu lập trước khi có record_invoice_collection_v5: phiếu thu gắn thẳng vào payment, không qua lần thu nào. Web vẫn cho đảo các khoản này. */
async function thuKieuCu(hd: HopDong, hoaDonId: string, ngay: string, tien: number, coc: number) {
  const [khoanThu, phieu] = [crypto.randomUUID(), crypto.randomUUID()];
  await kt.db.transaction((tx) => tx.exec(`
    SELECT app_private.begin_accounting_chain_write_v1();
    INSERT INTO payments (id, user_id, organization_id, invoice_id, amount, payment_method, payment_date, received_amount)
      SELECT '${khoanThu}', user_id, organization_id, id, ${tien + coc}, 'TK', '${ngay}', ${tien + coc} FROM invoices WHERE id = '${hoaDonId}';
    INSERT INTO income_expenses (id, user_id, organization_id, type, name, building_id, room_id, contract_id, account_id, invoice_id, payment_id, voucher_date, total_amount, approval_status, approved_by, approved_at, system_source)
      SELECT '${phieu}', user_id, organization_id, 'INCOME', 'Thu tiền hoá đơn', building_id, room_id, contract_id, '${SO.nganHang}', id, '${khoanThu}', '${ngay}', ${tien + coc}, 'APPROVED', user_id, now(), 'invoice.payment' FROM invoices WHERE id = '${hoaDonId}';
    INSERT INTO income_expense_items (income_expense_id, organization_id, income_expense_type_id, description, quantity, unit_price, start_date, end_date, accounting_class)
      SELECT '${phieu}', t.organization_id, t.id, t.name, 1, v.so_tien, '${ngay}', '${ngay}', v.lop FROM (VALUES ('Thu tiền hoá đơn', ${tien}, 'PNL'), ('Tiền cọc', ${coc}, 'DEPOSIT')) v(ten, so_tien, lop)
        JOIN income_expense_types t ON t.name = v.ten AND t.user_id = '${NGUOI.chu}' WHERE v.so_tien > 0;
    SELECT app_private.end_accounting_chain_write_v1();`));
  return { khoanThu, phieuThu: phieu };
}
const daoKieuCu = (khoanThu: string, nguoi = NGUOI.chu) => kt.goi(nguoi, 'undo_invoice_payment_compat_v1', { p_payment_id: khoanThu, p_reason: 'Thu nhầm khoản này', p_idempotency_key: kt.khoa() });

const DAO_KIEU_CU = 'public.reverse_invoice_payment_v3';
const MO_KHOA_THANG: SuaHong = { ham: 'app_private.profit_month_locked_v1', cu: 'AND pm.locked_at IS NOT NULL)', moi: 'AND false)' };

describe('3. Đảo phiếu thu, thu lại, và lãi lỗ theo tháng', () => {
  ca('Đảo rồi thu lại: tính lại từ đầu, doanh thu trước, cọc sau', async () => {
    const hd = await kt.hopDong({ coc: 100_000 });
    const no = await kt.hoaDon(hd, { ngay: '2026-10-01', tien: 100_000, coc: 100_000 });
    const lan1 = await thu(no, 100_000, '2026-10-03');
    expect(await tachTien(no), 'thu lần đầu').toEqual({ doanh_thu: 100_000, coc: 0 });
    await dao(lan1.collection_id, '2026-10-04');
    expect(await tachTien(no), 'sau khi đảo').toEqual({ doanh_thu: 0, coc: 0 });
    await thu(no, 200_000, '2026-10-05');
    expect(await tachTien(no), 'thu lại').toEqual({ doanh_thu: 100_000, coc: 100_000 });
    expect(await hoaDon(no), 'hoá đơn').toEqual({ status: 'PAID', da_thu: 200_000, con_no: 0 });
    expect(await hopDong(hd), 'tiền cọc').toEqual({ status: 'ACTIVE', coc: 100_000 });
    expect(await tienTrongSo(hd), 'sổ quỹ').toEqual({ 'Ngân hàng A': 200_000 });
  }, [
    { hong: 'lần thu đã đảo vẫn được tính là đã thu (lớp sau chặn)', sua: [
      { ham: THU_TIEN, cu: "AND voucher.approval_status = 'APPROVED'", moi: '' },
      { ham: THU_TIEN, cu: "OR source_collection.status = 'ACTIVE'", moi: 'OR true' },
      { ham: THU_TIEN, cu: 'AND (voucher.payment_id IS NULL OR source_payment.reversed_at IS NULL);', moi: ';' },
    ], bao: 'Số đã thu không khớp bút toán semantic' },
    { hong: 'tiền thu vào sổ khác sổ đã chọn', sua: [{ ham: THU_TIEN, cu: "v_account_id := (v_tender->>'account_id')::uuid;", moi: `v_account_id := '${SO.tienMat}';` }], bao: ['sổ quỹ', '{"Tiền mặt A":200000}'] },
    { hong: 'thu cọc trước doanh thu', sua: [{ ham: THU_TIEN, cu: 'v_revenue_due := GREATEST(\n    v_invoice.total_amount - v_deposit_due - v_internal_due,\n    0\n  );', moi: 'v_revenue_due := 0;' }], bao: ['thu lần đầu', '{"doanh_thu":0,"coc":100000}'] },
  ]);

  ca('Hoá đơn đã huỷ thì không thu được', async () => {
    const no = await kt.hoaDon(await kt.hopDong({ coc: 0 }), { ngay: '2026-10-01' });
    await huyHoaDon(no);
    await tuChoi('thu tiền', thu(no, 5_000_000, '2026-10-03'), '55000', 'Trạng thái hóa đơn không cho phép thu tiền: CANCELLED');
  }, [
    { hong: 'trạng thái nào cũng thu được', sua: [{ ham: THU_TIEN, cu: "IF v_invoice.status NOT IN ('APPROVED', 'PARTIAL_PAID', 'OVERDUE') THEN", moi: 'IF false THEN' }], bao: 'thu tiền: expected null' },
  ]);

  ca('Một hoá đơn thu hai lần: phải thu trên số mới, khoản mới đảo trước, mỗi khoản đảo một lần', async () => {
    const hd = await kt.hopDong({ coc: 0 });
    const no = await kt.hoaDon(hd, { ngay: '2026-10-01' });
    const lan1 = await thu(no, 2_000_000, '2026-10-03');
    await tuChoi('thu trên số đã cũ', thu(no, 3_000_000, '2026-10-05'), 'PT409', 'Số đã thu vừa thay đổi; vui lòng tải lại hóa đơn');
    const lan2 = await thu(no, 3_000_000, '2026-10-05', { daThu: 2_000_000 });
    await tuChoi('đảo khoản cũ trước', dao(lan1.collection_id, '2026-10-06'), '55000', 'Phải hoàn tác khoản thu mới hơn trước (thứ tự LIFO)');
    await dao(lan2.collection_id, '2026-10-06');
    await tuChoi('đảo lần hai', dao(lan2.collection_id, '2026-10-06'), '23505', 'Collection đã được hoàn tác');
    await dao(lan1.collection_id, '2026-10-06');
    expect(await hoaDon(no), 'hoá đơn').toEqual({ status: 'OVERDUE', da_thu: 0, con_no: 5_000_000 });
    expect(await tienTrongSo(hd), 'sổ quỹ').toEqual({});
  }, [
    { hong: 'đảo khoản nào trước cũng được', sua: [{ ham: DAO_PHIEU_THU, cu: '- (v_collection.expected_paid_amount + v_collection.applied_amount)\n  ) >= 0.01 THEN', moi: '- (v_collection.expected_paid_amount + v_collection.applied_amount)\n  ) < 0 THEN' }], bao: 'đảo khoản cũ trước: expected null' },
    { hong: 'đảo rút tiền khỏi sổ khác', sua: [{ ham: 'app_private.cancel_collection_voucher_in_place_v1', cu: "SELECT l.organization_id, v_rev, l.account_id, 'REVERSAL', -l.signed_amount", moi: `SELECT l.organization_id, v_rev, '${SO.tienMat}', 'REVERSAL', -l.signed_amount` }], bao: ['sổ quỹ', '"Tiền mặt A":-5000000'] },
    { hong: 'hai người cùng thu một khoản', sua: [{ ham: THU_TIEN, cu: 'OR abs(COALESCE(v_invoice.paid_amount, 0) - p_expected_paid_amount) >= 0.01 THEN', moi: 'THEN' }], bao: 'thu trên số đã cũ: expected null' },
    { hong: 'một khoản đảo được hai lần (lớp sau chặn)', sua: [{ ham: DAO_PHIEU_THU, cu: "IF v_collection.status <> 'ACTIVE' THEN", moi: 'IF false THEN' }], bao: ['đảo lần hai', 'Phải hoàn tác khoản thu mới hơn trước'] },
  ]);

  // Chưa ghim ca người thu KHÁC người lập hoá đơn: hàm đang so với người lập hoá đơn nên chính người thu không đảo được.
  // Lỗi đã báo chủ dự án ở PR #707; sửa xong thì thêm ca đó vào đây.
  ca('Ai được thu, ai được đảo: người có quyền thu; đảo thì đúng người đã thu, hoặc chủ công ty', async () => {
    const hd = await kt.hopDong({ coc: 0 });
    const no = await kt.hoaDon(hd, { ngay: '2026-10-01', nguoiLap: NGUOI.nhanVien });
    const thuBoi = (nguoi: string) => thu(no, 5_000_000, '2026-10-05', { nguoi });
    await chanNguoiNgoai('thu tiền', thuBoi, 'Không có quyền thu tiền hóa đơn');
    const lan1 = await thuBoi(NGUOI.nhanVien);
    await tuChoi('nhân viên khác, đủ quyền, đảo', dao(lan1.collection_id, '2026-10-06', NGUOI.nhanVienKhac), '42501', 'Chỉ người đã thu khoản này mới hoàn tác được');
    await tuChoi('chủ công ty khác đảo', dao(lan1.collection_id, '2026-10-06', NGUOI.chuB), '42501', 'Bạn không còn thuộc tổ chức này');
    await dao(lan1.collection_id, '2026-10-06', NGUOI.nhanVien);
    const lan2 = await thuBoi(NGUOI.nhanVien);
    await dao(lan2.collection_id, '2026-10-06', NGUOI.chu);
    expect(await hoaDon(no), 'hoá đơn').toEqual({ status: 'OVERDUE', da_thu: 0, con_no: 5_000_000 });
  }, [
    { hong: 'lập được hoá đơn là thu được tiền (lớp sau chặn)', sua: [{ ham: THU_TIEN, cu: "'thu_tien.collect', v_invoice.building_id, NULL", moi: "'invoices.create', v_invoice.building_id, NULL" }], bao: ['nhân viên hồ sơ thu tiền', 'Không có quyền ghi vào một sổ quỹ đã chọn'] },
    { hong: 'ai trong công ty cũng đảo được', sua: [{ ham: DAO_PHIEU_THU, cu: 'IF NOT public.is_super_admin()\n       AND NOT app_private.is_org_owner_v1(v_collection.organization_id, v_actor)', moi: 'IF false' }], bao: 'nhân viên khác, đủ quyền, đảo: expected null' },
    { hong: 'người công ty khác không bị chặn từ đầu (lớp sau chặn)', sua: [{ ham: DAO_PHIEU_THU, cu: 'IF NOT public.is_super_admin() AND NOT EXISTS (', moi: 'IF false AND NOT EXISTS (' }], bao: ['chủ công ty khác đảo', 'Chỉ người đã thu khoản này'] },
  ]);

  ca('Quản lý được giao một toà: thu tiền, trả phòng được ở toà đó, toà khác thì không', async () => {
    const [toaMinh, toaKhac] = [await conNoMotTrieu(), await conNoMotTrieu()];
    await kt.giaoToa(toaMinh.toa);
    const thuO = async (hd: HopDong) => thu(await kt.hoaDon(hd, { ngay: '2026-09-01', tien: 500_000 }), 500_000, '2026-11-03', { nguoi: NGUOI.quanLyToa });
    await tuChoi('trả phòng ở toà khác', goiTraPhong(NGUOI.quanLyToa, toaKhac), '42501', 'Missing permission to terminate contract');
    await tuChoi('thu tiền ở toà khác', thuO(toaKhac), '42501', 'Không có quyền thu tiền hóa đơn');
    await thuO(toaMinh);
    await goiTraPhong(NGUOI.quanLyToa, toaMinh);
    expect([await hopDong(toaMinh), await hopDong(toaKhac)], 'hợp đồng ở toà mình, toà khác').toEqual([{ status: 'TERMINATED', coc: 2_000_000 }, { status: 'ACTIVE', coc: 3_000_000 }]);
  }, [
    { hong: 'hỏi quyền thu mà không nói toà nào', sua: [{ ham: THU_TIEN, cu: "'thu_tien.collect', v_invoice.building_id, NULL", moi: "'thu_tien.collect', NULL, NULL" }], bao: 'Không có quyền thu tiền hóa đơn | thấy undefined' },
    { hong: 'có quyền ở một toà là thu được ở mọi toà', sua: [{ ham: 'app_private.authorize_tenant_action_v3', cu: 'rp.effect, s.scope_type, s.building_id,', moi: 'rp.effect, s.scope_type, coalesce(p_building_id, s.building_id) AS building_id,' }], bao: 'thu tiền ở toà khác: expected null' },
    { hong: 'có quyền ở một toà là trả phòng được ở mọi toà', sua: [{ ham: 'app_private.scope_covers_v3', cu: 'p_target_building is not null and p_scope_building = p_target_building', moi: 'p_target_building is not null' }], bao: 'trả phòng ở toà khác: expected null' },
  ]);

  ca('Nhân viên đã nghỉ thì không đảo được khoản mình thu', async () => {
    const hd = await kt.hopDong({ coc: 0 });
    await kt.giaoToa(hd.toa);
    const lan1 = await thu(await kt.hoaDon(hd, { ngay: '2026-10-01', nguoiLap: NGUOI.quanLyToa }), 5_000_000, '2026-10-05', { nguoi: NGUOI.quanLyToa });
    await kt.quanLyToaNghiViec();
    await tuChoi('đảo sau khi nghỉ', dao(lan1.collection_id, '2026-10-06', NGUOI.quanLyToa), '42501', 'Bạn không còn thuộc tổ chức này');
  }, [
    { hong: 'người đã nghỉ vẫn đảo được', sua: [{ ham: DAO_PHIEU_THU, cu: "m0.organization_id = v_org\n       AND m0.status = 'ACTIVE'", moi: 'm0.organization_id = v_org' }], bao: 'đảo sau khi nghỉ: expected null' },
  ]);

  ca('Không thu ở tương lai; đảo được từ ngày thu tới hôm nay', async () => {
    const no = await kt.hoaDon(await kt.hopDong({ coc: 0 }), { ngay: '2026-10-01' });
    const [{ ngay_kia }] = await kt.doc<{ ngay_kia: string }>('SELECT (org_today_v1($1) + 2)::text AS ngay_kia', [CTY.a]);
    await tuChoi('thu ở tương lai', thu(no, 5_000_000, ngay_kia), '22023', 'Ngày thu không được ở tương lai');
    const lan1 = await thu(no, 5_000_000, '2026-10-05');
    await tuChoi('đảo trước ngày thu', dao(lan1.collection_id, '2026-10-04'), '22023', 'Reversal date cannot be earlier than collection date');
    await tuChoi('đảo ở tương lai', dao(lan1.collection_id, ngay_kia), '22023', 'Ngày hoàn tác không được ở tương lai');
    expect(await hoaDon(no), 'hoá đơn sau các lần bị từ chối').toEqual({ status: 'PAID', da_thu: 5_000_000, con_no: 0 });
    await dao(lan1.collection_id, '2026-10-05');
    expect(await hoaDon(no), 'hoá đơn').toEqual({ status: 'OVERDUE', da_thu: 0, con_no: 5_000_000 });
  }, [
    { hong: 'thu được ở tương lai', sua: [{ ham: THU_TIEN, cu: 'IF p_collection_date > public.org_today_v1(v_org) THEN', moi: 'IF false THEN' }], bao: 'thu ở tương lai: expected null' },
    { hong: 'đảo lùi được về trước ngày thu', sua: [{ ham: DAO_PHIEU_THU, cu: 'IF p_reversal_date < v_collection.collection_date THEN', moi: 'IF false THEN' }], bao: 'đảo trước ngày thu: expected null' },
    { hong: 'đảo được ở tương lai', sua: [{ ham: DAO_PHIEU_THU, cu: 'IF p_reversal_date > public.org_today_v1(v_collection.organization_id) THEN', moi: 'IF p_reversal_date > public.org_today_v1(v_collection.organization_id) + 30 THEN' }], bao: 'đảo ở tương lai: expected null' },
    { hong: 'không đảo được ngay trong ngày thu', sua: [{ ham: DAO_PHIEU_THU, cu: 'IF p_reversal_date < v_collection.collection_date THEN', moi: 'IF p_reversal_date <= v_collection.collection_date THEN' }], bao: 'Reversal date cannot be earlier than collection date | thấy undefined' },
  ]);

  // Chủ chốt 01/08/2026 (quyết định số 3): phiếu thu luôn huỷ tại chỗ, không sinh phiếu chi đối ứng.
  ca('Đảo ở tháng sau, tháng gốc chưa chốt: bớt đúng tháng của hoá đơn, tháng đảo không bị trừ', async () => {
    const hd = await kt.hopDong({ coc: 0 });
    const no = await kt.hoaDon(hd, { ngay: '2026-10-01' });
    const lan1 = await thu(no, 5_000_000, '2026-10-05');
    expect(await laiLo(hd, '2026-10'), 'lãi tháng 10 trước khi đảo').toBe(5_000_000);
    expect(await daThu(no), 'đã thu trước khi đảo').toEqual([{ thang: '2026-10', tien: 5_000_000 }]);
    const [{ hom_nay }] = await kt.doc<{ hom_nay: string }>('SELECT org_today_v1(NULL)::text AS hom_nay');
    await dao(lan1.collection_id, '2026-11-02');
    expect(await laiLo(hd, '2026-10'), 'lãi tháng 10 sau khi đảo').toBe(0);
    expect(await laiLo(hd, '2026-11'), 'lãi tháng 11').toBe(0);
    expect([await doanhThuTheoNgay(hd, '2026-10'), await doanhThuTheoNgay(hd, '2026-11')], 'doanh thu ở Trang chủ, tháng 10 và 11').toEqual([0, 0]);
    expect(await tienTrongSo(hd), 'sổ quỹ').toEqual({});
    const [rut] = await kt.doc<{ ngay: string }>(`SELECT p.posted_on::text AS ngay FROM income_expense_postings p JOIN income_expenses v ON v.id = p.voucher_id WHERE v.contract_id = $1 AND p.net_cash_effect < 0`, [hd.hopDong]);
    expect(rut.ngay >= hom_nay, `tiền rút khỏi sổ quỹ ngày ${rut.ngay}, không lùi về ngày thu`).toBe(true);
    expect(await daThu(no), 'đã thu sau khi đảo').toEqual([]);
    expect(await lanThuVaLanDao(no), 'lần thu và lần đảo theo ngày').toEqual([{ thang: '2026-10', tien: 5_000_000 }, { thang: '2026-11', tien: -5_000_000 }]);
    expect(await kt.doc('SELECT type FROM income_expenses WHERE contract_id = $1', [hd.hopDong]), 'không sinh phiếu mới').toEqual([{ type: 'INCOME' }]);
  }, [
    { hong: 'đảo bằng phiếu chi đối ứng thay vì huỷ tại chỗ', sua: [{ ham: DAO_PHIEU_THU, cu: 'v_in_place := true;', moi: 'v_in_place := false;' }], bao: 'lãi tháng 10 sau khi đảo: expected 5000000' },
    { hong: 'lần đảo ghi lùi về ngày thu', sua: [{ ham: DAO_PHIEU_THU, cu: 'reversal_date = p_reversal_date, reversal_reason', moi: 'reversal_date = collection_date, reversal_reason' }], bao: ['lần thu và lần đảo theo ngày', '[{"thang":"2026-10","tien":0}]'] },
    { hong: 'tiền rút khỏi sổ quỹ ghi lùi về ngày thu', sua: [{ ham: 'app_private.cancel_collection_voucher_in_place_v1', cu: '-v_active.net_cash_effect, public.org_today_v1(NULL),', moi: '-v_active.net_cash_effect, v_active.posted_on,' }], bao: 'tiền rút khỏi sổ quỹ ngày 2026-10-05' },
    { hong: 'báo cáo tính cả phiếu đã huỷ', sua: [{ ham: 'public.fa_accrual_allocations', cu: "AND voucher.approval_status = 'APPROVED'", moi: '' }], bao: 'lãi tháng 10 sau khi đảo: expected 5000000' },
  ]);

  ca('Tháng gốc đã chốt lãi: không đảo được, số của tháng giữ nguyên', async () => {
    const hd = await kt.hopDong({ coc: 0 });
    const no = await kt.hoaDon(hd, { ngay: '2026-10-01' });
    const lan1 = await thu(no, 5_000_000, '2026-10-05');
    await chotLai(hd, '2026-10');
    await tuChoi('đảo khoản thu của tháng đã chốt', dao(lan1.collection_id, '2026-11-02'), 'P0001', '[PROFIT_LOCKED] Lợi nhuận của tháng chứa khoản thu này đã chốt');
    expect(await laiLo(hd, '2026-10'), 'lãi tháng 10').toBe(5_000_000);
    expect(await laiLo(hd, '2026-11'), 'lãi tháng 11').toBe(0);
    expect(await hoaDon(no), 'hoá đơn').toEqual({ status: 'PAID', da_thu: 5_000_000, con_no: 0 });
  }, [
    { hong: 'hàm đảo bỏ bước xem tháng đã chốt (lớp sau chặn)', sua: [{ ham: DAO_PHIEU_THU, cu: 'IF v_block IS NOT NULL THEN', moi: 'IF false THEN' }], bao: ['đảo khoản thu của tháng đã chốt', '[PROFIT_LOCKED] Tháng 10/2026'] },
    { hong: 'khoá tháng mất tác dụng', sua: [MO_KHOA_THANG, { ham: 'app_private.ie_profit_period_locked_month_v1', cu: 'AND pm.locked_at IS NOT NULL', moi: 'AND false' }], bao: 'đảo khoản thu của tháng đã chốt: expected null' },
  ]);

  ca('Hoá đơn của tháng đã chốt lãi mà thu ở tháng sau: cũng không đảo được', async () => {
    const hd = await kt.hopDong({ coc: 0 });
    const lan1 = await thu(await kt.hoaDon(hd, { ngay: '2026-10-01' }), 5_000_000, '2026-11-03');
    await chotLai(hd, '2026-10');
    await tuChoi('đảo khoản thu của hoá đơn tháng đã chốt', dao(lan1.collection_id, '2026-11-10'), 'P0001', '[PROFIT_LOCKED] Lợi nhuận của tháng chứa khoản thu này đã chốt');
    expect(await laiLo(hd, '2026-10'), 'lãi tháng 10').toBe(5_000_000);
  }, [
    { hong: 'chỉ xem tháng của ngày thu, bỏ qua tháng của hoá đơn', sua: [
      { ham: 'app_private.assert_period_open_for_edit_v1', cu: "IF v_billing ~ '^[0-9]{4}-[0-9]{2}$'", moi: 'IF false' },
      { ham: 'app_private.ie_invoice_locked_month_v1', cu: 'AND pm.locked_at IS NOT NULL', moi: 'AND false' },
    ], bao: 'đảo khoản thu của hoá đơn tháng đã chốt: expected null' },
  ]);

  ca('Khoản thu kiểu cũ: đảo bằng phiếu chi cùng cơ cấu, ghi ở ngày đảo', async () => {
    const hd = await kt.hopDong();
    const no = await kt.hoaDon(hd, { ngay: '2026-10-01', coc: 3_000_000 });
    const { khoanThu, phieuThu } = await thuKieuCu(hd, no, '2026-10-03', 5_000_000, 3_000_000);
    expect(await hopDong(hd), 'tiền cọc trước khi đảo').toEqual({ status: 'ACTIVE', coc: 3_000_000 });
    await chanNguoiNgoai('đảo khoản kiểu cũ', (nguoi) => daoKieuCu(khoanThu, nguoi), 'Không có quyền hoàn tác thu tiền (thu_tien.undo)');
    await daoKieuCu(khoanThu);
    const [phieuChi] = await kt.doc<{ thang: string }>(`
      SELECT v.type, v.approval_status AS duyet, v.total_amount::int AS tien, to_char(v.voucher_date, 'YYYY-MM') AS thang, v.voucher_date = public.vn_local_date(v.created_at) AS ghi_ngay_dao,
             sum(i.amount) FILTER (WHERE i.accounting_class = 'PNL')::int AS doanh_thu, sum(i.amount) FILTER (WHERE i.accounting_class = 'DEPOSIT')::int AS coc
        FROM income_expenses v JOIN income_expense_items i ON i.income_expense_id = v.id WHERE v.reversal_of_income_expense_id = $1 GROUP BY v.id`, [phieuThu]);
    expect(phieuChi, 'phiếu chi đối ứng').toMatchObject({ type: 'EXPENSE', duyet: 'APPROVED', tien: 8_000_000, ghi_ngay_dao: true, doanh_thu: 5_000_000, coc: 3_000_000 });
    expect(await doanhThuTheoNgay(hd, '2026-10'), 'theo ngày phiếu: tháng gốc').toBe(5_000_000);
    expect(await doanhThuTheoNgay(hd, phieuChi.thang), 'theo ngày phiếu: tháng đảo').toBe(-5_000_000);
    expect(await laiLo(hd, '2026-10'), 'theo kỳ hoá đơn: tháng gốc').toBe(0);
    expect(await hoaDon(no), 'hoá đơn').toEqual({ status: 'OVERDUE', da_thu: 0, con_no: 8_000_000 });
    expect(await hopDong(hd), 'tiền cọc').toEqual({ status: 'ACTIVE', coc: 0 });
    expect(await tienTrongSo(hd), 'sổ quỹ').toEqual({});
    await tuChoi('đảo lần hai', daoKieuCu(khoanThu), '55000', 'Giao dịch đã được hoàn tác');
  }, [
    { hong: 'phiếu chi ghi lùi về ngày thu', sua: [{ ham: DAO_KIEU_CU, cu: 'voucher_date = v_reversal_date,', moi: 'voucher_date = v_payment_date,' }], bao: ['phiếu chi đối ứng', '"ghi_ngay_dao":false'] },
    { hong: 'phiếu chi ghi một tháng sau ngày thu', sua: [{ ham: DAO_KIEU_CU, cu: 'voucher_date = v_reversal_date,', moi: "voucher_date = v_payment_date + interval '1 month'," }], bao: ['phiếu chi đối ứng', '"ghi_ngay_dao":false'] },
    { hong: 'phiếu chi rút tiền khỏi sổ khác', sua: [{ ham: DAO_KIEU_CU, cu: 'SET account_id = v_source_account,', moi: `SET account_id = '${SO.tienMat}',` }], bao: ['sổ quỹ', '"Tiền mặt A":-8000000'] },
    { hong: 'phiếu chi không tách cọc', sua: [{ ham: DAO_KIEU_CU, cu: 'v_reversal_date, v_reversal_date, v_item.accounting_class\n', moi: "v_reversal_date, v_reversal_date, 'PNL'\n" }], bao: ['phiếu chi đối ứng', '"doanh_thu":8000000'] },
    { hong: 'xem được hoá đơn là đảo được', sua: [{ ham: 'public._reverse_invoice_payment_v3_legacy', cu: "'thu_tien.undo', v_inv.building_id", moi: "'invoices.view', v_inv.building_id" }], bao: 'nhân viên hồ sơ đảo khoản kiểu cũ: expected null' },
  ]);

  ca('Khoản thu kiểu cũ: quản lý được giao một toà chỉ đảo được ở toà đó', async () => {
    const [toaMinh, toaKhac] = [await kt.hopDong({ coc: 0 }), await kt.hopDong({ coc: 0 })];
    await kt.giaoToa(toaMinh.toa);
    const daoO = async (hd: HopDong) => daoKieuCu((await thuKieuCu(hd, await kt.hoaDon(hd, { ngay: '2026-10-01' }), '2026-10-03', 5_000_000, 0)).khoanThu, NGUOI.quanLyToa);
    await tuChoi('đảo ở toà khác', daoO(toaKhac), '42501', 'Không có quyền hoàn tác thu tiền (thu_tien.undo)');
    await daoO(toaMinh);
    expect([await tienTrongSo(toaMinh), await tienTrongSo(toaKhac)], 'sổ quỹ ở toà mình, toà khác').toEqual([{}, { 'Ngân hàng A': 5_000_000 }]);
  }, [
    { hong: 'hỏi quyền đảo mà không nói toà nào', sua: [{ ham: 'public._reverse_invoice_payment_v3_legacy', cu: "'thu_tien.undo', v_inv.building_id", moi: "'thu_tien.undo', NULL" }], bao: 'Không có quyền hoàn tác thu tiền (thu_tien.undo) | thấy undefined' },
    { hong: 'có quyền ở một toà là đảo được ở mọi toà', sua: [{ ham: 'app_private.authorize_tenant_action_v3', cu: 'rp.effect, s.scope_type, s.building_id,', moi: 'rp.effect, s.scope_type, coalesce(p_building_id, s.building_id) AS building_id,' }], bao: 'đảo ở toà khác: expected null' },
  ]);

  // Chưa ghim ca hoá đơn của tháng đã chốt mà thu ở tháng sau: đường kiểu cũ không xem tháng của hoá đơn nên vẫn đảo được, trái
  // với khoản thu mới ở trên. Lỗi đã báo chủ dự án ở PR #707; sửa xong thì thêm ca đó vào đây.
  ca('Khoản thu kiểu cũ của tháng đã chốt lãi cũng không đảo được', async () => {
    const hd = await kt.hopDong({ coc: 0 });
    const { khoanThu } = await thuKieuCu(hd, await kt.hoaDon(hd, { ngay: '2026-10-01' }), '2026-10-03', 5_000_000, 0);
    await chotLai(hd, '2026-10');
    await tuChoi('đảo khoản thu kiểu cũ của tháng đã chốt', daoKieuCu(khoanThu), 'P0001', '[PROFIT_LOCKED] Tháng 10/2026');
    expect(await laiLo(hd, '2026-10'), 'lãi tháng 10').toBe(5_000_000);
  }, [
    { hong: 'khoá tháng mất tác dụng', sua: [MO_KHOA_THANG], bao: 'đảo khoản thu kiểu cũ của tháng đã chốt: expected null' },
  ]);
});

// ── Sổ nhận tiền khi trả phòng ──

describe('4. Sổ nhận tiền', () => {
  const THU_SO_NAO_CUNG_DUOC: SuaHong[] = [
    { ham: THU_TIEN, cu: 'OR NOT app_private.ie_has_cashbook_possession_v1(v_org, v_account_id, v_collector_membership) THEN', moi: 'THEN' },
    { ham: THU_TIEN, cu: 'PERFORM app_private.assert_receiving_cashbook_v1(\n      v_org, v_invoice.building_id, v_method::text, v_collector_membership, v_account_id);', moi: '' },
  ];

  ca('Thu tiền: chỉ vào sổ thật của đúng công ty, và sổ mà người thu được giao', async () => {
    const no = await kt.hoaDon(await kt.hopDong({ coc: 0 }), { ngay: '2026-10-01' });
    const thuVao = (so: string, nguoi = NGUOI.chu) => thu(no, 5_000_000, '2026-10-03', { so, nguoi });
    const saiSo = ['42501', 'Sổ nhận tiền phải là sổ tiền thật của tổ chức'] as const;
    await tuChoi('sổ của công ty khác', thuVao(SO.ctyB), ...saiSo);
    await tuChoi('sổ ảo', thuVao(SO.noiBo), ...saiSo);
    await tuChoi('sổ đã xoá', thuVao(SO.daXoa), ...saiSo);
    await tuChoi('sổ không được giao', thuVao(SO.chuaGiao, NGUOI.nhanVien), '42501', 'Bạn không được giao sổ quỹ này');
    await tuChoi('chuyển khoản vào sổ tiền mặt', thuVao(SO.tienMat), '42501', 'không nằm trong danh sách sổ nhận tiền Chuyển khoản');
    expect(await hoaDon(no), 'hoá đơn sau các lần bị từ chối').toEqual({ status: 'APPROVED', da_thu: 0, con_no: 5_000_000 });
    await thuVao(SO.nganHang, NGUOI.nhanVien);
  }, [
    { hong: 'nhận cả sổ của công ty khác', sua: [
      { ham: THU_TIEN, cu: 'WHERE account_row.id = v_account_id\n      AND account_row.organization_id = v_org', moi: 'WHERE account_row.id = v_account_id' },
      { ham: THU_TIEN, cu: "IF NOT COALESCE(v_authz, false) THEN\n      RAISE EXCEPTION 'Không có quyền ghi vào một sổ quỹ", moi: "IF false THEN\n      RAISE EXCEPTION 'Không có quyền ghi vào một sổ quỹ" },
      ...THU_SO_NAO_CUNG_DUOC,
    ], bao: 'sổ của công ty khác: expected null' },
    { hong: 'nhận cả sổ ảo (lớp sau chặn)', sua: [{ ham: THU_TIEN, cu: 'AND NOT account_row.is_virtual\n    FOR SHARE;', moi: 'FOR SHARE;' }], bao: ['sổ ảo', 'Bạn không được giao sổ quỹ này'] },
    { hong: 'nhận cả sổ đã xoá (lớp sau chặn)', sua: [{ ham: THU_TIEN, cu: 'AND account_row.deleted_at IS NULL\n      AND NOT account_row.is_virtual\n    FOR SHARE;', moi: 'AND NOT account_row.is_virtual\n    FOR SHARE;' }], bao: ['sổ đã xoá', 'Không có quyền ghi vào một sổ quỹ đã chọn'] },
    { hong: 'thu được vào sổ không được giao', sua: THU_SO_NAO_CUNG_DUOC, bao: 'sổ không được giao: expected null' },
    { hong: 'hình thức nào cũng vào được mọi sổ', sua: [THU_SO_NAO_CUNG_DUOC[1]], bao: 'chuyển khoản vào sổ tiền mặt: expected null' },
  ]);

  // Chưa ghim ca sổ mà người bấm không giữ: thu tiền ở trên thì từ chối, còn trả phòng (và thu cọc lúc tạo hợp đồng) vẫn ghi
  // tiền vào sổ đó. Lỗi đã báo chủ dự án ở PR #707; sửa xong thì thêm ca đó vào đây.
  ca('Trả phòng, khách trả thêm: chỉ người có quyền thu tiền, và chỉ vào sổ thật của đúng công ty', async () => {
    const hd = await kt.hopDong();
    await thu(await kt.hoaDon(hd, { ngay: '2026-10-01', tien: 0, coc: 3_000_000 }), 3_000_000, '2026-10-03');
    // Phạt 5 triệu, cọc có 3 triệu: khách trả thêm 2 triệu tiền thật.
    const traPhong = (so: string, nguoi = NGUOI.chu) => kt.goi(nguoi, 'terminate_contract_move_out', {
      p_contract_id: hd.hopDong, p_move_out_date: NGAY_THANH_LY, p_deposit_refund: 3_000_000, p_outstanding_debt: 0, p_penalty_fee: 5_000_000, p_receipt_account_id: so });
    const saiSo = ['42501', 'Receipt account is outside the contract organization or is not a real active cashbook'] as const;
    await tuChoi('sổ của công ty khác', traPhong(SO.ctyB), ...saiSo);
    await tuChoi('sổ ảo', traPhong(SO.noiBo), ...saiSo);
    await tuChoi('sổ đã xoá', traPhong(SO.daXoa), ...saiSo);
    await tuChoi('sổ không có thật', traPhong(crypto.randomUUID()), ...saiSo);
    await tuChoi('người không có quyền thu tiền', traPhong(SO.nganHang, NGUOI.khongThuTien), '42501', 'Missing receipt permission or cashbook possession for termination collection');
    expect(await hopDong(hd), 'hợp đồng sau các lần bị từ chối').toEqual({ status: 'ACTIVE', coc: 3_000_000 });
    expect(await tienTrongSo(hd), 'sổ quỹ sau các lần bị từ chối').toEqual({ 'Ngân hàng A': 3_000_000 });

    await traPhong(SO.nganHang);
    expect(await hopDong(hd), 'hợp đồng').toMatchObject({ status: 'TERMINATED' });
    expect(await tienTrongSo(hd), 'sổ quỹ').toEqual({ 'Ngân hàng A': 5_000_000 });
  }, [
    { hong: 'nhận cả sổ của công ty khác', sua: [
      { ham: TRA_PHONG, cu: 'WHERE account_row.id = p_receipt_account_id\n      AND account_row.organization_id = v_org', moi: 'WHERE account_row.id = p_receipt_account_id' },
      { ham: TRA_PHONG, cu: 'WHERE account_row.id = v_receipt_account\n      AND account_row.organization_id = v_org', moi: 'WHERE account_row.id = v_receipt_account' },
      { ham: TRA_PHONG, cu: 'IF NOT COALESCE(v_cash_authz, false) THEN', moi: 'IF false THEN' },
    ], bao: 'sổ của công ty khác: expected null' },
    { hong: 'nhận cả sổ ảo', sua: [
      { ham: TRA_PHONG, cu: 'AND NOT account_row.is_virtual\n  ) THEN', moi: ') THEN' },
      { ham: TRA_PHONG, cu: 'AND NOT account_row.is_virtual\n    FOR SHARE;', moi: 'FOR SHARE;' },
      { ham: TRA_PHONG, cu: 'IF NOT COALESCE(v_cash_authz, false) THEN', moi: 'IF false THEN' },
      { ham: TRA_PHONG_LOI, cu: 'AND a.is_virtual = false;', moi: ';' },
    ], bao: 'sổ ảo: expected null' },
    { hong: 'nhận cả sổ đã xoá', sua: [
      { ham: TRA_PHONG, cu: 'AND account_row.deleted_at IS NULL\n      AND NOT account_row.is_virtual\n  ) THEN', moi: 'AND NOT account_row.is_virtual\n  ) THEN' },
      { ham: TRA_PHONG, cu: 'AND account_row.deleted_at IS NULL\n      AND NOT account_row.is_virtual\n    FOR SHARE;', moi: 'AND NOT account_row.is_virtual\n    FOR SHARE;' },
      { ham: TRA_PHONG, cu: 'IF NOT COALESCE(v_cash_authz, false) THEN', moi: 'IF false THEN' },
      { ham: TRA_PHONG_LOI, cu: 'AND a.deleted_at IS NULL AND a.is_virtual = false;', moi: 'AND a.is_virtual = false;' },
    ], bao: 'sổ đã xoá: expected null' },
    { hong: 'có quyền thanh lý là thu được tiền', sua: [{ ham: TRA_PHONG, cu: 'IF NOT COALESCE(v_cash_authz, false) THEN', moi: 'IF false THEN' }], bao: 'người không có quyền thu tiền: expected null' },
    { hong: 'tiền khách trả thêm vào sổ khác sổ đã chọn', sua: [{ ham: TRA_PHONG_LOI, cu: 'v_acc_rcpt := COALESCE(p_receipt_account_id, public._collector_thu_account(auth.uid()), v_acc_op);', moi: `v_acc_rcpt := '${SO.tienMat}';` }], bao: ['sổ quỹ', '"Tiền mặt A":2000000'] },
  ]);
});

// ── Phiếu đảo bị sửa nguồn ──

describe('5. Đếm phiếu đảo bị sửa nguồn', () => {
  const DEM_KIEU_CU = 'app_private.count_invalid_payment_reversals_counter_v1';
  const DEM_TAI_CHO = 'app_private.count_invalid_payment_reversals_in_place_v1';

  /** Một khoản thu kiểu cũ đã đảo bằng phiếu chi, một lần thu đã huỷ tại chỗ, và một hợp đồng lạ để trỏ nhầm sang. */
  let kieuCu: { khoanThu: string; phieuThu: string; phieuChi: string };
  let taiCho: { khoanThu: string; phieuThu: string; dong: string };
  let la: HopDong & { hoaDon: string };
  beforeAll(async () => {
    const hd = await kt.hopDong();
    const cu = await thuKieuCu(hd, await kt.hoaDon(hd, { ngay: '2026-10-01', coc: 3_000_000 }), '2026-10-03', 5_000_000, 3_000_000);
    const kq = await daoKieuCu(cu.khoanThu);
    kieuCu = { ...cu, phieuChi: kq.result.reversal_voucher_id };
    const hd2 = await kt.hopDong();
    const lanThu = await thu(await kt.hoaDon(hd2, { ngay: '2026-10-01' }), 5_000_000, '2026-10-05');
    await dao(lanThu.collection_id, '2026-10-06');
    taiCho = { khoanThu: lanThu.tenders[0].payment_id, phieuThu: lanThu.tenders[0].voucher_id, dong: lanThu.tenders[0].tender_id };
    const hd3 = await kt.hopDong();
    la = { ...hd3, hoaDon: await kt.hoaDon(hd3, { ngay: '2026-10-01' }) };
  }, 120_000);

  /** Sửa chứng từ bằng quyền cao nhất, bỏ qua mọi trigger; đếm lại; rồi hoàn nguyên. */
  async function demKhiBiSua(khoanThu: string, sua: string) {
    let so = -1;
    await kt.db.transaction(async (tx) => {
      await tx.exec(`SET LOCAL session_replication_role = replica; ${sua}`);
      so = (await tx.query<{ so: number }>('SELECT app_private.count_invalid_payment_reversals_v1($1) AS so', [khoanThu])).rows[0].so;
      await tx.rollback();
    });
    return so;
  }
  const doiPhieu = (phieu: string, cot: string, gia: string) => `UPDATE income_expenses SET ${cot} = '${gia}' WHERE id = '${phieu}'`;
  const boVe = (ham: string, ...ve: string[]): SuaHong[] => ve.map((cu) => ({ ham, cu, moi: '' }));

  ca('Chứng từ nguyên vẹn: không phiếu nào bị đếm', async () => {
    expect(await demKhiBiSua(kieuCu.khoanThu, ''), 'đảo kiểu cũ').toBe(0);
    expect(await demKhiBiSua(taiCho.khoanThu, ''), 'huỷ tại chỗ').toBe(0);
  }, [
    { hong: 'hàm đếm cả phiếu đúng', sua: [{ ham: DEM_TAI_CHO, cu: "OR voucher.approval_status IS DISTINCT FROM 'CANCELLED'", moi: 'OR true' }], bao: 'huỷ tại chỗ: expected 1' },
  ]);

  const CHO_SUA: { cho: string; khoanThu: () => string; sua: () => string; hong: SuaHong[] }[] = [];
  for (const [ten, cot] of [['hoá đơn', 'invoice_id'], ['hợp đồng', 'contract_id'], ['toà', 'building_id'], ['phòng', 'room_id']] as const) {
    const moi = () => ({ invoice_id: la.hoaDon, contract_id: la.hopDong, building_id: la.toa, room_id: la.phong })[cot];
    const goc = cot === 'invoice_id' ? 'payment' : 'invoice';
    CHO_SUA.push(
      { cho: `đảo kiểu cũ: phiếu thu gốc bị đổi ${ten}`, khoanThu: () => kieuCu.khoanThu, sua: () => doiPhieu(kieuCu.phieuThu, cot, moi()),
        hong: boVe(DEM_KIEU_CU, `OR source_voucher.${cot} IS DISTINCT FROM ${goc}.${cot}`, `OR source.${cot} IS DISTINCT FROM ${goc}.${cot}`) },
      { cho: `huỷ tại chỗ: phiếu thu bị đổi ${ten}`, khoanThu: () => taiCho.khoanThu, sua: () => doiPhieu(taiCho.phieuThu, cot, moi()),
        hong: boVe(DEM_TAI_CHO, `OR voucher.${cot} IS DISTINCT FROM ${goc}.${cot}`) },
    );
  }
  CHO_SUA.push(
    // Mất mã khoản thu là sai nhiều vế cùng lúc, nên ở đây tắt cả phần đếm kiểu cũ chứ không bỏ từng vế.
    { cho: 'đảo kiểu cũ: phiếu thu gốc mất mã khoản thu', khoanThu: () => kieuCu.khoanThu, sua: () => `UPDATE income_expenses SET payment_id = NULL WHERE id = '${kieuCu.phieuThu}'`,
      hong: [{ ham: DEM_KIEU_CU, cu: "AND reversal.reversal_kind = 'COUNTER_VOUCHER'", moi: 'AND false' }] },
    { cho: 'đảo kiểu cũ: phiếu chi bị đổi hợp đồng', khoanThu: () => kieuCu.khoanThu, sua: () => doiPhieu(kieuCu.phieuChi, 'contract_id', la.hopDong),
      hong: boVe(DEM_KIEU_CU, 'OR voucher.contract_id IS DISTINCT FROM invoice.contract_id') },
    { cho: 'huỷ tại chỗ: phiếu thu sống lại', khoanThu: () => taiCho.khoanThu, sua: () => doiPhieu(taiCho.phieuThu, 'approval_status', 'APPROVED'),
      hong: boVe(DEM_TAI_CHO, "OR voucher.approval_status IS DISTINCT FROM 'CANCELLED'") },
    { cho: 'huỷ tại chỗ: tiền chưa rút hết khỏi sổ', khoanThu: () => taiCho.khoanThu, sua: () => `UPDATE income_expense_posting_lines SET signed_amount = signed_amount + 1 WHERE posting_id IN (SELECT id FROM income_expense_postings WHERE voucher_id = '${taiCho.phieuThu}' AND event_kind = 'REVERSAL')`,
      hong: boVe(DEM_TAI_CHO, 'OR posting_net.net <> 0') },
    { cho: 'huỷ tại chỗ: dòng thu trỏ sang phiếu khác', khoanThu: () => taiCho.khoanThu, sua: () => `UPDATE invoice_payment_tenders SET voucher_id = '${kieuCu.phieuThu}' WHERE id = '${taiCho.dong}'`,
      hong: boVe(DEM_TAI_CHO, 'OR tender.voucher_id IS DISTINCT FROM voucher.id') },
  );
  for (const { cho, khoanThu, sua, hong } of CHO_SUA) it(`${cho} thì bị đếm; bỏ phép so ấy trong hàm thì lọt`, async () => {
    expect(await demKhiBiSua(khoanThu(), sua()), 'hàm thật').toBe(1);
    expect(await kt.lamHong(hong, () => demKhiBiSua(khoanThu(), sua())), 'hàm đã sửa hỏng').toBe(0);
  });

  ca('Còn phiếu đảo sai thì không bật lại được hàm thu tiền', async () => {
    const co = 'invoice.collection.v5';
    const batLai = (suaTruoc: string) => kt.loi(kt.db.transaction(async (tx) => {
      // Chỉ giữ khoản đảo của ca này: các lần sửa hỏng ở trên để lại phiếu đảo sai thật.
      await tx.exec(`SET LOCAL session_replication_role = replica; DELETE FROM app_private.payment_reversals WHERE original_payment_id <> '${kieuCu.khoanThu}'; ${suaTruoc};
        SET LOCAL session_replication_role = origin;
        UPDATE app_private.server_feature_flags SET mode = 'OFF' WHERE feature_key = '${co}';
        INSERT INTO app_private.finance_v2_activation_attestations (feature_key, config_version, gate_snapshot, release_digest)
          SELECT feature_key, config_version, '{}', 'test' FROM app_private.server_feature_flags WHERE feature_key = '${co}' ON CONFLICT DO NOTHING;
        UPDATE app_private.server_feature_flags SET mode = 'ON' WHERE feature_key = '${co}';`);
      await tx.rollback();
    }));
    expect(await batLai('SELECT 1'), 'chứng từ nguyên vẹn').toBeNull();
    expect(await batLai(doiPhieu(kieuCu.phieuChi, 'contract_id', la.hopDong)), 'có một phiếu đảo sai').toEqual({ ma: 'P0001', loi: 'Accounting activation blocked by 1 invalid reversal vouchers' });
  }, [
    { hong: 'bật cờ không xem số phiếu đảo sai', sua: [{ ham: 'app_private.assert_accounting_feature_activation_v1', cu: 'IF v_bad_reversals <> 0 THEN', moi: 'IF false THEN' }], bao: 'có một phiếu đảo sai: expected null' },
  ]);
});
