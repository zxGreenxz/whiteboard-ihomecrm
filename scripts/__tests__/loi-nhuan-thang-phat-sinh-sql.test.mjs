// Lợi nhuận theo tháng phát sinh (20261224204937): từ kỳ 12/2026 phiếu CHI được tính vào tháng của nó ngay khi còn Chưa chi, nên bấm
// Chi lúc nào cũng không đổi lợi nhuận, và tháng đã chốt vẫn Chi, Hoàn tác được. Kỳ 11/2026 trở về trước giữ luật cũ. Chạy trên
// PostgreSQL thật, bấm qua RPC thật của lõi thu chi và của màn Chốt lợi nhuận. Nền dựng ở mot-duong-thu-chi-nen.mjs.
//
// Số đo của một tháng lấy từ ba nơi cùng lúc (báo cáo lãi lỗ, bản xem trước chốt, bảng dòng của Báo cáo lợi nhuận), vì chúng phải
// cùng một luật. «Dấu nguồn» là dấu vân tay của bản chốt: nó đổi thì bản chốt bị báo là đã cũ.
//
// Chưa phủ: hoa hồng chuyển sang trả qua lương (scripts/tests/test-commission-to-salary-live.sql), quyết toán chủ nhà, lương, chia
// tiền cho cổ đông, gửi lại lần chốt bằng cùng mã.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { mauVaCua, thanHamSong } from '../lib/than-ham-song.mjs';
import { CHU, CTY, GIU_AB, LOAI_CHI, SO_A, SO_B, homNay, id, lenh, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';

vi.setConfig({ testTimeout: 30_000 });

const T11 = '2026-11-01', T12 = '2026-12-01', KY_11 = [T11, '2026-11-30'], KY_12 = [T12, '2026-12-31'];
const TIEN = 300_000, KHOA_CHEO = '40P01', LOAI_THU = id(44), LOAI_CHI_2 = id(45);
const CHUA_CHI = { duyet: 'UNAPPROVED', so: 'UNPOSTED', soQuy: null }, DA_CHI = { duyet: 'APPROVED', so: 'POSTED' };

let n;
const stampFile = readdirSync('supabase/migrations').find(f => f.endsWith('_invoice_collection_profit_month.sql'));
const stamp = readFileSync('supabase/migrations/' + stampFile, 'utf8').replaceAll('\r', '');
const patches = mauVaCua(stamp);
beforeAll(async () => {
  n = await moNen({
    goc: ['public.fa_accrual_allocations', 'public.fa_monthly_pnl_accrual', 'public.profit_report_month_rows_v1', 'public.profit_post_lock_vouchers_v1', 'public.finance_v2_pending_kqkd_blockers',
      'public.profit_close_preview_v2', 'public.profit_close_v2', 'public.profit_unlock_v2', 'app_private.profit_monthly_source_is_current_v1', 'public.annotate_income_expense_v1',
      'app_private.stamp_invoice_month_v1', ...patches.map(p => p.ten)],
    trigger: ['a02_ie_items_profit_lock', 'a02_ie_items_profit_period_lock', 'a10_profit_month_lock_requires_no_pending', 'profit_close_revisions_append_only_v2', 'profit_close_runs_append_only_v2', 'house_pool_capture_revision'],
  });
  await n.pool.query(`
    INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
      SELECT 'shareholder_profit.'||k,'shareholder_profit',k,'ELEVATED','TENANT',true,'{ORGANIZATION}','{}' FROM unnest(ARRAY['view','lock','unlock']) k;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT organization_id,id,'shareholder_profit.'||k,'ALLOW' FROM public.organization_roles, unnest(ARRAY['view','lock','unlock']) k WHERE organization_id='${CTY}' AND system_key='TENANT_OWNER';
    INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type) VALUES('${LOAI_THU}','${CTY}','${CHU}','Thu thử','income'),('${LOAI_CHI_2}','${CTY}','${CHU}','Chi thử hai','expense')`);
  await n.batMotDuong(true);
  // Các hàm truy vấn đang sống đã được dựng từ bản vá. Nạp lại thân cũ để thử lần áp đầu.
  for (const { ten } of patches) {
    const truoc = ten === 'app_private.effective_profit_contributions_v2' ? '2026' : stampFile;
    await n.pool.query(thanHamSong(ten, { truoc }).sql.replace(/^CREATE FUNCTION/i, 'CREATE OR REPLACE FUNCTION'));
  }
  const parity = readFileSync('supabase/baseline/schema.sql','utf8')
    .match(/^CREATE VIEW app_private\.finance_v2_pnl_parity_v1\b[^;]*;/m)[0];
  await n.pool.query(parity.replace('CREATE VIEW', 'CREATE OR REPLACE VIEW'));
  const toaCu = await toaMoi();
  await lapChi(toaCu);
  xong(await chot(toaCu));
  const cu = await dauThang(toaCu);
  expect(cu).toMatchObject({ v1: expect.any(String), v2: expect.any(String) });
  await n.pool.query(stamp);
  await n.pool.query(stamp);
  expect(await dauThang(toaCu)).toEqual(cu);
}, 90_000);
afterAll(async () => { await n?.dong(); }, 60_000);

const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };
const ngayCuoi = (thang) => new Date(Date.UTC(+thang.slice(0, 4), +thang.slice(5, 7), 0)).toISOString().slice(0, 10);
let soToa = 100;
/** Mỗi ca một toà riêng: chốt tháng của toà này không dính ca khác. */
async function toaMoi() {
  const t = id(++soToa);
  await n.pool.query("INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward) VALUES($1,$2,$3,$4,'-','-','-')", [t, CTY, CHU, `Toà thử ${soToa}`]);
  return t;
}
/** Phiếu CHI lập bằng RPC thật, còn Chưa chi, đã có ảnh. */
const lapChi = async (toa, { ngay = '2026-12-20', ky = KY_12, tien = TIEN, ...them } = {}) => {
  const ie = xong(await n.lap({ toa, ngay, ky, tien, ...them })).id;
  expect(await n.phieu(ie)).toMatchObject(CHUA_CHI);
  return ie;
};
/** Phiếu chèn thẳng vào bảng (mọi trigger vẫn chạy): loại hoặc trạng thái mà cửa Lập phiếu không sinh ra, và phiếu cũ chưa thuộc luồng nào nên không bị
 *  khoá sửa của luồng đó che mất khoá tháng. */
async function chen(toa, { loai = 'EXPENSE', ngay = '2026-12-20', ky = KY_12, tien = TIEN, ra = 'PENDING', hoaDon = null } = {}) {
  const ie = id(++soToa + 50_000);
  await n.pool.query(`WITH p AS (INSERT INTO public.income_expenses(id,user_id,organization_id,building_id,type,name,voucher_date,total_amount,approval_status,review_state,invoice_id,attachments)
      VALUES($1,$2,$3,$4,$5,'Phiếu thử',$6,$7,'UNAPPROVED',$8,$9,$10) RETURNING id)
    SELECT 1`, [ie, CHU, CTY, toa, loai, ngay, tien, ra, hoaDon, JSON.stringify([await n.anh()])]);
  await n.pool.query(`INSERT INTO public.income_expense_items(organization_id,income_expense_id,income_expense_type_id,description,quantity,unit_price,amount,start_date,end_date)
    VALUES($1,$2,$3,'Dòng thử',1,$4,$4,$5,$6)`, [CTY, ie, loai === 'EXPENSE' ? LOAI_CHI : LOAI_THU, tien, ...ky]);
  return ie;
}
/** Một giao dịch riêng, kết thúc bằng COMMIT hoặc ROLLBACK. */
async function giaoDich(viec, ketThuc) {
  const c = await n.pool.connect();
  try { await c.query('BEGIN'); return await viec(c); } finally { await c.query(ketThuc); c.release(); }
}
/** Hoá đơn tháng 12 của toà. Chỉ tháng của hoá đơn có nghĩa ở đây, nên hợp đồng và phòng là mã không có thật (tắt khoá ngoại lúc chèn). */
async function hoaDon(toa) {
  const hd = id(++soToa + 70_000);
  await giaoDich(async (c) => {
    await c.query('SET LOCAL session_replication_role=replica');
    await c.query("INSERT INTO public.invoices(id,organization_id,user_id,building_id,contract_id,room_id,billing_month,due_date) VALUES($1,$2,$3,$4,$1,$1,'2026-12','2027-01-10')", [hd, CTY, CHU, toa]);
  }, 'COMMIT');
  return hd;
}
const sua = (ie, dat) => n.pool.query(`UPDATE public.income_expenses SET ${dat} WHERE id=$1`, [ie]);
/** Phiếu đời cũ còn trống hai cột vòng đời. Tắt trigger lúc sửa, không thì a001_ie_lifecycle_normalize điền lại ngay. */
const thanhDoiCu = (ie) => giaoDich(async (c) => {
  await c.query('SET LOCAL session_replication_role=replica');
  await c.query('UPDATE public.income_expenses SET review_state=NULL,posting_mode=NULL WHERE id=$1', [ie]);
}, 'COMMIT').then(() => ie);

/** Tháng `thang` của một toà, như chủ công ty đang xem. */
const so = async (toa, thang = T12) => xong(await n.bam(CHU, [`SELECT jsonb_build_object('chi',COALESCE((SELECT sum(expense) FROM public.fa_monthly_pnl_accrual($2,$3,ARRAY[$1::uuid])),0),
    'xemTruoc',(b->>'source_expense')::numeric,'loiNhuan',(b->>'computed_profit')::numeric,'dau',b->>'building_source_hash',
    'phieuDuocTinh',(SELECT count(*) FROM jsonb_array_elements(public.profit_report_month_rows_v1(to_char($2::date,'YYYY-MM'),ARRAY[$1::uuid],NULL,'EXPENSE','ALL_ACTIVE',true)->'rows') r WHERE (r->>'counted_in_profit')::boolean)) r
  FROM jsonb_array_elements(public.profit_close_preview_v2($4,$2,ARRAY[$1::uuid])->'buildings') b`, [toa, thang, ngayCuoi(thang), CTY]]));
/** Số mong đợi khi tháng chỉ có `tien` đồng chi. */
const chi = (tien, phieu = tien ? 1 : 0) => ({ chi: tien, xemTruoc: tien, loiNhuan: tien ? -tien : 0, phieuDuocTinh: phieu });

/** Câu chốt tháng của một toà, đúng như màn Chốt lợi nhuận gửi: dấu mong đợi là dấu của bản xem trước mọi toà. */
async function cauChot(toa, thang = T12) {
  const xem = xong(await n.bam(CHU, ['SELECT public.profit_close_preview_v2($1,$2) r', [CTY, thang]]));
  return ['SELECT public.profit_close_v2($1,$2,$3,$4,$5,ARRAY[$6::uuid],$7::jsonb) r', [CTY, thang, xem.source_hash, 'chốt tháng để thử', maBam(), toa,
    JSON.stringify([{ building_id: toa, adjustment_amount: 0, unallocated_disposition: 'RETAINED_EARNINGS', unallocated_disposition_reason: 'giữ lại để thử' }])]];
}
const chot = async (toa, thang = T12) => n.bam(CHU, await cauChot(toa, thang));
const banChot = (toa, thang = T12) => n.mot('SELECT source_expense::int chi, computed_profit::int "loiNhuan", app_private.profit_monthly_source_is_current_v1(id) khop FROM public.profit_monthly WHERE building_id=$1 AND period_month=$2 AND locked_at IS NOT NULL', [toa, thang]);
const chanChot = async (thang = T12) => xong(await n.bam(CHU, ['SELECT to_jsonb(public.finance_v2_pending_kqkd_blockers($1,$2)) r', [CTY, thang]]));

const dauThang = (toa) => n.mot(`SELECT app_private.current_profit_building_source_hash_v1(id) v1,
  app_private.current_profit_building_source_hash_v2(id) v2, computed_profit FROM public.profit_monthly
  WHERE building_id=$1 AND period_month=$2 AND locked_at IS NOT NULL`, [toa,T12]);
const T1 = '2027-01-01';
const ghiThu = async (toa, hd, ngay = '2027-01-09', nguon = 'invoice.collection.v5') => {
  const ie = id(++soToa + 90_000);
  // Mô phỏng đúng đầu phiếu thu đã duyệt. Giá trị kỳ từ người gửi luôn phải bị bỏ.
  await n.pool.query(`INSERT INTO public.income_expenses
    (id,user_id,organization_id,building_id,type,name,voucher_date,total_amount,approval_status,approved_at,
     approved_by,invoice_id,system_source,profit_recognition_month)
    VALUES($1,$2,$3,$4,'INCOME','Thu thử',$5,$6,'APPROVED',now(),$2,$7,$8,'2024-02-01')`,
  [ie,CHU,CTY,toa,ngay,TIEN,hd,nguon]);
  return ie;
};
const kyThu = async ie => (await n.mot("SELECT to_char(profit_recognition_month,'YYYY-MM') ky FROM public.income_expenses WHERE id=$1", [ie])).ky;
const thuThang = async (toa, thang) => xong(await n.bam(CHU, [`SELECT jsonb_build_object(
  'thu',coalesce((SELECT sum(revenue) FROM public.fa_monthly_pnl_accrual($2,$3,ARRAY[$1::uuid])),0),
  'xemTruoc',(b->>'source_revenue')::numeric,
  'phieu',public.profit_report_month_rows_v1(to_char($2::date,'YYYY-MM'),ARRAY[$1::uuid],NULL,'INCOME','ALL_ACTIVE',true)->'rows') r
  FROM jsonb_array_elements(public.profit_close_preview_v2($4,$2,ARRAY[$1::uuid])->'buildings') b`,
  [toa,thang,ngayCuoi(thang),CTY]]));

describe('ghi lợi nhuận thu nợ theo tháng đang mở của từng toà', () => {
  it('giữ security_invoker và dừng khi bảng đối chiếu đã bị sửa', async () => {
    const v = await n.mot(`SELECT pg_get_viewdef(oid,false) AS body, reloptions FROM pg_class
      WHERE oid='app_private.finance_v2_pnl_parity_v1'::regclass`);
    expect(v.reloptions).toContain('security_invoker=true');
    expect(v.body).toContain('ie.profit_recognition_month');
    await giaoDich(async c => {
      await c.query(`CREATE OR REPLACE VIEW app_private.finance_v2_pnl_parity_v1 WITH (security_invoker=true) AS
        ${v.body.replace('ie.profit_recognition_month IS NOT NULL','ie.profit_recognition_month IS NULL')}`);
      await expect(c.query(stamp)).rejects.toThrow(/Định nghĩa .*finance_v2_pnl_parity_v1 không khớp/);
    },'ROLLBACK');
  });
  it('quyết toán chủ nhà cả hai phiên bản và bảng đối chiếu ghi đúng tháng nhận', async () => {
    const toa = await toaMoi(), hd = await hoaDon(toa);
    await lapChi(toa);
    xong(await chot(toa));
    const doiChieu = async () => (await n.pool.query(`
      SELECT coalesce(sum(legacy_pnl_accrual) FILTER (WHERE period=$2),0)::int cu,
             coalesce(sum(legacy_pnl_accrual) FILTER (WHERE period=$3),0)::int moi,
             coalesce(sum(v2_pnl_approved_basis) FILTER (WHERE period=$2),0)::int cu_v2,
             coalesce(sum(v2_pnl_approved_basis) FILTER (WHERE period=$3),0)::int moi_v2
      FROM app_private.finance_v2_pnl_parity_v1 WHERE organization_id=$1`, [CTY,T12,T1])).rows[0];
    const truoc = await doiChieu();
    const ie = await ghiThu(toa, hd);
    await n.pool.query(`INSERT INTO public.income_expense_items
      (organization_id,income_expense_id,income_expense_type_id,description,quantity,unit_price,amount,accounting_class)
      VALUES ($1,$2,$3,'Tiền phòng',1,$4,$4,'PNL')`, [CTY,ie,LOAI_THU,TIEN]);
    for (const phien of ['v1','v2']) {
      const thu = async thang => (await n.pool.query(`
        SELECT voucher_id, amount::int FROM app_private.landlord_kqkd_lines_${phien}($1,$2,$3)
        WHERE side='INCOME'`, [toa,thang,ngayCuoi(thang)])).rows;
      expect(await thu(T12),phien).toEqual([]);
      expect(await thu(T1),phien).toEqual([{voucher_id:ie,amount:TIEN}]);
    }
    expect(await doiChieu()).toEqual({ ...truoc, moi:truoc.moi+TIEN, moi_v2:truoc.moi_v2+TIEN });
  });
  it('thu sau chốt chỉ tăng tháng nhận tiền, không đổi bản chốt hay báo phát sinh lại', async () => {
    const toa = await toaMoi(), hd = await hoaDon(toa);
    await lapChi(toa);
    xong(await chot(toa));
    const cu = await dauThang(toa), ie = await ghiThu(toa, hd);
    expect(await kyThu(ie)).toBe('2027-01');
    expect(await thuThang(toa,T12)).toMatchObject({ thu: 0, xemTruoc: 0, phieu: [] });
    expect(await thuThang(toa,T1)).toMatchObject({ thu: TIEN, xemTruoc: TIEN, phieu: [
      { id: ie, invoice_month:'2026-12', profit_recognition_month:'2027-01' },
    ] });
    expect(await dauThang(toa)).toEqual(cu);
    expect(xong(await n.bam(CHU, ["SELECT public.profit_post_lock_vouchers_v1($1,$1,ARRAY[$2::uuid])->'after_lock' r", [T12,toa]]))).toEqual([]);
    await n.pool.query("SELECT app_private.assert_period_open_for_edit_v1($1,'sửa')", [ie]);
    await expect(sua(ie, 'profit_recognition_month=NULL')).rejects.toMatchObject({ code:'PT409' });
    await expect(sua(ie, "voucher_date='2027-02-01'")).rejects.toMatchObject({ code:'PT409' });
    xong(await n.bam(CHU, ["SELECT public.profit_unlock_v2($1,$2,'Thử mở lại',$3,ARRAY[$4::uuid]) r", [CTY,T12,maBam(),toa]]));
    expect(await kyThu(ie)).toBe('2027-01');
    const moi = await ghiThu(toa, hd);
    expect(await kyThu(moi)).toBeNull();
    expect(await thuThang(toa,T12)).toMatchObject({ thu:TIEN, xemTruoc:TIEN });
    xong(await chot(toa));
    expect(await kyThu(ie)).toBe('2027-01');
    expect(await thuThang(toa,T1)).toMatchObject({ thu:TIEN, xemTruoc:TIEN });
  });
  it('hoá đơn còn mở tính vào tháng hoá đơn dù thu sau, bỏ kỳ do người gọi gửi', async () => {
    const toa = await toaMoi(), hd = await hoaDon(toa);
    expect(await kyThu(await ghiThu(toa,hd))).toBeNull();
    expect(await thuThang(toa,T12)).toMatchObject({ thu: TIEN, xemTruoc: TIEN });
    expect(await thuThang(toa,T1)).toMatchObject({ thu: 0, xemTruoc: 0 });
  });
  it('ngày thu bị khoá thì từ chối và phiếu thanh lý không đổi kỳ', async () => {
    const toa = await toaMoi(), hd = await hoaDon(toa);
    await lapChi(toa);
    xong(await chot(toa));
    await expect(ghiThu(toa,hd,'2026-12-21')).rejects.toThrow('[PROFIT_LOCKED]');
    expect(await kyThu(await ghiThu(toa,hd,'2027-01-09','termination.revenue'))).toBeNull();
  });
});

describe('phiếu CHI được tính vào tháng phát sinh', () => {
  it('kỳ 12: tính ngay khi còn Chưa chi; Chi, Hoàn tác, chi lại từ sổ khác không đổi lợi nhuận và dấu nguồn', async () => {
    const toa = await toaMoi(), trong = await so(toa), ie = await lapChi(toa), dau = await so(toa);
    expect([trong, dau]).toMatchObject([chi(0), chi(TIEN)]);
    expect(dau.dau).not.toBe(trong.dau);
    for (const cau of [lenh.chi(ie, SO_A), lenh.hoanTac(ie), lenh.chi(ie, SO_B)]) { xong(await n.bam(GIU_AB, cau)); expect(await so(toa)).toEqual(dau); }
    expect(await n.phieu(ie)).toMatchObject({ ...DA_CHI, soQuy: SO_B });
    xong(await n.bam(GIU_AB, lenh.huy(ie)));
    expect(await so(toa)).toEqual(trong);
  });

  it('kỳ 11 giữ luật cũ: Chưa chi thì chưa tính, Chi mới tính, Hoàn tác thì rút ra', async () => {
    const toa = await toaMoi(), ie = await lapChi(toa, { ngay: '2026-11-20', ky: KY_11 });
    expect(await so(toa, T11)).toMatchObject(chi(0));
    xong(await n.bam(GIU_AB, lenh.chi(ie, SO_A)));
    expect(await so(toa, T11)).toMatchObject(chi(TIEN));
    xong(await n.bam(GIU_AB, lenh.hoanTac(ie)));
    expect(await so(toa, T11)).toMatchObject(chi(0));
  });

  it('phiếu trải tháng 11 và 12: còn Chưa chi thì chỉ phần tháng 12 được tính; Chi rồi tháng 11 mới có phần của nó', async () => {
    const toa = await toaMoi(), ie = await lapChi(toa, { ky: [T11, '2026-12-31'] }), t12 = await so(toa);
    // Bảng dòng gắn cờ theo tháng đang xem, nên chỉ so ba số tiền.
    expect([await so(toa, T11), t12].map((x) => [x.chi, x.xemTruoc, x.loiNhuan])).toEqual([[0, 0, 0], [TIEN / 2, TIEN / 2, -TIEN / 2]]);
    // Xem gộp hai tháng một lượt cũng không được tính lố phần tháng 11.
    const gop = () => n.bam(CHU, ["SELECT jsonb_agg(jsonb_build_array(month,amount) ORDER BY month) r FROM public.fa_accrual_allocations($1,'2026-12-31',ARRAY[$2::uuid])", [T11, toa]]);
    expect(xong(await gop())).toEqual([[T12, TIEN / 2]]);
    xong(await n.bam(GIU_AB, lenh.chi(ie, SO_A)));
    expect(await so(toa)).toEqual(t12);
    expect(await so(toa, T11)).toMatchObject({ chi: TIEN / 2, xemTruoc: TIEN / 2 });
    expect(xong(await gop())).toEqual([[T11, TIEN / 2], [T12, TIEN / 2]]);
  });

  it('phiếu bị đánh dấu cần rà thì rút khỏi lợi nhuận, rà xong thì tính lại', async () => {
    const toa = await toaMoi(), trong = await so(toa), ie = await chen(toa), dau = await so(toa);
    expect(dau).toMatchObject(chi(TIEN));
    await sua(ie, "review_state='CHANGES_REQUESTED'");
    expect(await so(toa)).toEqual(trong);
    await sua(ie, "review_state='PENDING'");
    expect(await so(toa)).toEqual(dau);
  });

  it('không tính: phiếu THU còn chờ, phiếu CHI ngoài kết quả kinh doanh', async () => {
    const toa = await toaMoi(), trong = await so(toa);
    await chen(toa, { loai: 'INCOME' });
    await sua(await chen(toa), 'business_result_accounting=false');
    expect(await so(toa)).toEqual(trong);
  });
});

describe('chốt tháng', () => {
  /** Chốt bị từ chối vì đúng phiếu đó, và danh sách phiếu chặn trên màn cũng có nó. */
  async function biChan(toa, ie, thang = T12) {
    expect(await chot(toa, thang)).toMatchObject({ ma: '55000' });
    expect(await banChot(toa, thang)).toBeUndefined();
    expect((await chanChot(thang)).blocking_voucher_ids).toContain(ie);
    await sua(ie, "approval_status='CANCELLED'");
    expect((await chanChot(thang)).blocking_voucher_ids).not.toContain(ie);
  }

  it('tháng 12 còn phiếu CHI Chưa chi: chốt được, số chốt gồm cả phiếu đó', async () => {
    const toa = await toaMoi(), ie = await lapChi(toa);
    expect((await chanChot()).blocking_voucher_ids).not.toContain(ie);
    xong(await chot(toa));
    expect(await banChot(toa)).toEqual({ chi: TIEN, loiNhuan: -TIEN, khop: true });
  });

  it('tháng 12 còn phiếu THU chờ: không chốt được; huỷ phiếu đó thì được', async () => {
    const toa = await toaMoi();
    await lapChi(toa);
    await biChan(toa, await chen(toa, { loai: 'INCOME' }));
    xong(await chot(toa));
  });

  it('tháng 12 còn phiếu CHI cần rà: không chốt được; huỷ phiếu đó thì được', async () => {
    const toa = await toaMoi();
    await biChan(toa, await chen(toa, { ra: 'CHANGES_REQUESTED' }));
    xong(await chot(toa));
  });

  it('phiếu CHI cần rà theo hoá đơn tháng 12, ngày phiếu sang tháng 1: cũng chặn chốt tháng 12', async () => {
    const toa = await toaMoi();
    await biChan(toa, await chen(toa, { ra: 'CHANGES_REQUESTED', ngay: '2027-01-05', ky: [null, null], hoaDon: await hoaDon(toa) }));
    xong(await chot(toa));
  });

  it('tháng 11 còn phiếu CHI Chưa chi: vẫn chặn như cũ', async () => {
    const toa = await toaMoi();
    await biChan(toa, await chen(toa, { ngay: '2026-11-20', ky: KY_11 }), T11);
    xong(await chot(toa, T11));
  });
});

describe('tháng 12 đã chốt', () => {
  const nut = async (ie) => { const [v] = xong(await n.bam(GIU_AB, lenh.thaoTac(ie))); return { pay: v.pay.allowed, undo: v.undo.allowed, cancel: v.cancel.allowed }; };

  it('Chi, Hoàn tác, chi lại từ sổ khác đều được; số chốt, dấu nguồn, danh sách «phát sinh sau chốt» không đổi; Huỷ thì không', async () => {
    const toa = await toaMoi(), ie = await lapChi(toa);
    xong(await chot(toa));
    const dau = await so(toa), sauChot = async () => xong(await n.bam(CHU, ['SELECT public.profit_post_lock_vouchers_v1($1,$1,ARRAY[$2::uuid])->\'after_lock\' r', [T12, toa]]));
    expect(await nut(ie)).toEqual({ pay: true, undo: false, cancel: false });
    for (const [cau, sau] of [[lenh.chi(ie, SO_A), { ...DA_CHI, soQuy: SO_A }], [lenh.hoanTac(ie), CHUA_CHI], [lenh.chi(ie, SO_B), { ...DA_CHI, soQuy: SO_B }]]) {
      xong(await n.bam(GIU_AB, cau));
      expect(await n.phieu(ie)).toMatchObject(sau);
      expect(await so(toa)).toEqual(dau);
      expect(await banChot(toa)).toEqual({ chi: TIEN, loiNhuan: -TIEN, khop: true });
      expect(await sauChot()).toEqual([]);
      expect((await n.bam(GIU_AB, lenh.huy(ie))).ma).toBe('55000');
    }
    expect(await nut(ie)).toEqual({ pay: false, undo: true, cancel: false });
  });

  it('phiếu Chưa chi: thêm ảnh được, kể cả đưa ảnh vào đúng lúc bấm Chi; gỡ ảnh thì không', async () => {
    const toa = await toaMoi(), [ie, khac] = [await lapChi(toa, { anh: 0 }), await lapChi(toa, { anh: 0 })];
    xong(await chot(toa));
    const url = await n.anh(GIU_AB), ghiAnh = (them, bot) => n.bam(CHU, ['SELECT to_jsonb(public.annotate_income_expense_v1($1,$2::jsonb,$3::jsonb)) r', [ie, them, bot]]);
    xong(await ghiAnh(JSON.stringify([url]), null));
    expect(await n.phieu(ie)).toMatchObject({ ...CHUA_CHI, anh: 1 });
    expect((await ghiAnh(null, JSON.stringify([url]))).loi).toContain('[PROFIT_LOCKED]');
    xong(await n.bam(GIU_AB, lenh.chi(khac, SO_A, { attachmentUrls: [await n.anh(GIU_AB)] })));
    expect(await n.phieu(khac)).toMatchObject({ ...DA_CHI, anh: 1 });
  });

  // Sửa thẳng vào bảng, như một cửa nào đó quên kiểm tháng: khoá của chính bảng phải chặn.
  const QUA_CUA = (ie) => `INSERT INTO app_private.ie_transition_authorization(income_expense_id,xid,purpose) VALUES('${ie}',pg_current_xact_id(),'FINANCE_V2_LIFECYCLE') ON CONFLICT (income_expense_id) DO UPDATE SET xid=EXCLUDED.xid,purpose=EXCLUDED.purpose;`;
  const phieu = (dat) => (ie) => `UPDATE public.income_expenses SET ${dat} WHERE id='${ie}'`, dong = (dat) => (ie) => `UPDATE public.income_expense_items SET ${dat} WHERE income_expense_id='${ie}'`;
  let toaChot, bonPhieu;
  beforeAll(async () => {
    toaChot = await toaMoi();
    // Phiếu ngày tháng 1 chỉ dính tháng 12 qua kỳ của dòng, nên khoá theo ngày phiếu không giữ nó.
    const [chuaChi, daChi, ngayThang1, doiCu] = [await chen(toaChot), await chen(toaChot), await chen(toaChot, { ngay: '2027-01-05' }), await thanhDoiCu(await chen(toaChot))];
    xong(await chot(toaChot));
    xong(await n.bam(GIU_AB, lenh.chi(daChi, SO_A)));
    bonPhieu = Object.entries({ 'Chưa chi': chuaChi, 'Đã chi': daChi, 'Chưa chi, ngày tháng 1': ngayThang1, 'Chưa chi, đời cũ': doiCu });
  });
  it.each([
    ['sửa tổng tiền', phieu('total_amount=total_amount+1')],
    ['sửa tiền ở dòng', dong('unit_price=unit_price+1,amount=amount+1')],
    ['đổi kỳ sang tháng 1', dong("start_date='2027-01-01',end_date='2027-01-31'")],
    ['đổi hạng mục', dong(`income_expense_type_id='${LOAI_CHI_2}'`)],
    ['thêm dòng', (ie) => `INSERT INTO public.income_expense_items(organization_id,income_expense_id,income_expense_type_id,description,quantity,unit_price,amount,start_date,end_date) VALUES('${CTY}','${ie}','${LOAI_CHI}','x',1,5,5,'${T12}','2026-12-31')`],
    ['xoá dòng', (ie) => `DELETE FROM public.income_expense_items WHERE income_expense_id='${ie}'`],
    ['đổi toà', phieu(`building_id='${id(11)}'`)],
    ['đổi ngày phiếu sang tháng 1', phieu("voucher_date='2027-01-06'")],
    ['huỷ', phieu("approval_status='CANCELLED'")],
    ['xoá mềm', phieu('deleted_at=now()')],
    ['xoá hẳn', (ie) => `DELETE FROM public.income_expenses WHERE id='${ie}'`],
    ['đưa ra ngoài kết quả kinh doanh', phieu('business_result_accounting=false')],
    ['đánh dấu cần rà', phieu("review_state='CHANGES_REQUESTED'")],
    ['đổi sổ quỹ không qua cửa Chi', phieu(`account_id='${SO_B}'`)],
    ['đóng dấu Đã chi với một bút toán không có thật', (ie) => `${QUA_CUA(ie)} ${phieu(`approval_status='APPROVED',review_state='RESOLVED',posting_status='POSTED',account_id='${SO_B}',active_posting_id_v2=gen_random_uuid()`)(ie)}`],
    ['trả về Chưa chi mà chưa đảo bút toán', (ie) => `${QUA_CUA(ie)} ${phieu("approval_status='UNAPPROVED',review_state='PENDING',posting_status='UNPOSTED',active_posting_id_v2=NULL,account_id=NULL")(ie)}`, 'Đã chi'],
    ['đổi trạng thái kèm đổi tiền', (ie) => `${QUA_CUA(ie)} ${phieu("approval_status=CASE approval_status WHEN 'APPROVED' THEN 'UNAPPROVED' ELSE 'APPROVED' END,review_state='PENDING',total_amount=total_amount+1")(ie)}`],
  ])('chặn: %s', async (_, cau, chiKhi) => {
    for (const [trangThai, ie] of bonPhieu) {
      if (!chiKhi || chiKhi === trangThai) await expect(giaoDich((c) => c.query(cau(ie)), 'ROLLBACK'), trangThai).rejects.toThrow('[PROFIT_LOCKED]');
    }
    expect(await banChot(toaChot)).toEqual({ chi: 4 * TIEN, loiNhuan: -4 * TIEN, khop: true });
  });

  it('không lập thêm được phiếu CHI vào tháng đó, dù ngày phiếu ở tháng khác; phiếu của tháng 1 thì được', async () => {
    const toa = await toaMoi();
    xong(await chot(toa));
    for (const o of [{}, { ngay: '2027-01-05' }]) await expect(chen(toa, o)).rejects.toThrow('[PROFIT_LOCKED]');
    await chen(toa, { ngay: '2027-01-05', ky: ['2027-01-01', '2027-01-31'] });
  });

  it('phiếu CHI theo hoá đơn tháng 12: lập trước khi chốt thì Chi được mà không huỷ được, kể cả sau khi Chi; lập sau khi chốt thì là khoản mới, huỷ được', async () => {
    const toa = await toaMoi(), hd = await hoaDon(toa), theoHoaDon = { ngay: '2027-01-05', ky: [null, null], hoaDon: hd }, ie = await chen(toa, theoHoaDon);
    xong(await chot(toa));
    expect(await banChot(toa)).toMatchObject({ chi: TIEN });
    await expect(sua(ie, "approval_status='CANCELLED'")).rejects.toThrow('[PROFIT_LOCKED]');
    xong(await n.bam(GIU_AB, lenh.chi(ie, SO_A)));
    expect(await banChot(toa)).toMatchObject({ khop: true });
    await expect(sua(ie, "approval_status='CANCELLED'")).rejects.toThrow('[PROFIT_LOCKED]');
    const sau = await chen(toa, theoHoaDon);
    expect(xong(await n.bam(CHU, ["SELECT jsonb_path_query_array(public.profit_post_lock_vouchers_v1($1,$1,ARRAY[$2::uuid]),'$.after_lock[*].voucher_id') r", [T12, toa]]))).toEqual([sau]);
    await sua(sau, "approval_status='CANCELLED'");
  });
});

describe('tháng 11 đã chốt', () => {
  it.each([['kỳ tháng 11', KY_11], ['trải tháng 11 và 12', [T11, '2026-12-31']]])('phiếu %s còn Chưa chi: chưa nằm trong số đã chia nên không Chi được, nút Chi cũng tối', async (_, ky) => {
    const toa = await toaMoi();
    xong(await chot(toa, T11));
    // Phiếu sót lại từ trước khi có cửa «còn phiếu chờ thì không chốt». Nay không lập được nữa, nên tắt khoá tháng lúc chèn.
    const khoa = (bat) => n.pool.query(`ALTER TABLE public.income_expense_items ${bat} TRIGGER a02_ie_items_profit_lock, ${bat} TRIGGER a02_ie_items_profit_period_lock`);
    await khoa('DISABLE');
    const ie = await chen(toa, { ky }).finally(() => khoa('ENABLE'));
    expect(xong(await n.bam(GIU_AB, lenh.thaoTac(ie)))[0].pay.allowed).toBe(false);
    expect((await n.bam(GIU_AB, lenh.chi(ie, SO_A))).ma).toBeDefined();
    // Cửa nào quên hỏi tháng thì khoá của chính bảng vẫn chặn: duyệt phiếu là làm đổi số đã chia.
    await expect(giaoDich((c) => c.query("UPDATE public.income_expenses SET approval_status='APPROVED',review_state='RESOLVED' WHERE id=$1", [ie]), 'ROLLBACK')).rejects.toThrow('[PROFIT_LOCKED]');
    expect([await n.phieu(ie), await n.butToan(ie), await banChot(toa, T11)]).toMatchObject([CHUA_CHI, [], { chi: 0, khop: true }]);
  });
});

// Khoá tháng chỉ nhường cho Chi và Hoàn tác khi MỌI cột đổi đều nằm trong danh sách `v_doi` của ie_expense_pay_delta_ok_v1. Lõi thu chi sau này ghi thêm
// một cột mà quên danh sách đó thì tháng đã chốt lại không chi được. Ghi lại từng câu UPDATE của lõi rồi so, ở tháng đang mở rồi ở tháng đã chốt.
it('mọi cột mà Chi và Hoàn tác ghi lên phiếu đều nằm trong danh sách được đổi của tháng đã chốt', async () => {
  const choDoi = [.../v_doi text\[\] := ARRAY\[([\s\S]*?)\];/.exec(thanHamSong('app_private.ie_expense_pay_delta_ok_v1').sql)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  // Cách ghi sổ để trống thì được điền; đang có giá trị thì không được đổi.
  await n.pool.query(`CREATE TABLE app_private.thu_cot_doi(cot text[]);
    CREATE FUNCTION app_private.thu_ghi_cot_doi() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
      INSERT INTO app_private.thu_cot_doi SELECT array_agg(k) FROM jsonb_object_keys(to_jsonb(NEW)) k
        WHERE to_jsonb(NEW)->k IS DISTINCT FROM to_jsonb(OLD)->k AND NOT (k='posting_mode' AND OLD.posting_mode IS NULL); RETURN NULL; END $$;
    CREATE TRIGGER thu_ghi_cot_doi AFTER UPDATE ON public.income_expenses FOR EACH ROW EXECUTE FUNCTION app_private.thu_ghi_cot_doi()`);
  try {
    for (const daChot of [false, true]) {
      const toa = await toaMoi(), ds = [await lapChi(toa), await thanhDoiCu(await chen(toa)), await lapChi(toa, { anh: 0 })];
      if (daChot) xong(await chot(toa));
      await n.pool.query('TRUNCATE app_private.thu_cot_doi');
      xong(await n.bam(GIU_AB, lenh.chiNhieu(ds.slice(0, 2), SO_A)));
      xong(await n.bam(GIU_AB, lenh.chi(ds[2], SO_B, { attachmentUrls: [await n.anh(GIU_AB)] })));
      for (const ie of ds) xong(await n.bam(GIU_AB, lenh.hoanTac(ie)));
      for (const ie of ds) xong(await n.bam(CHU, lenh.chi(ie, SO_B)));
      const { rows } = await n.pool.query('SELECT cot FROM app_private.thu_cot_doi WHERE cot IS NOT NULL');
      // Thêm ảnh là một câu riêng, đi qua cửa thêm ảnh của khoá tháng.
      const laThemAnh = (cot) => cot.includes('attachments') && cot.every((k) => ['attachments', 'updated_at'].includes(k));
      const doi = [...new Set(rows.filter((x) => !laThemAnh(x.cot)).flatMap((x) => x.cot))];
      expect(doi).toEqual(expect.arrayContaining(['approval_status', 'posting_status', 'account_id', 'active_posting_id_v2', 'review_state']));
      expect(doi.filter((k) => !choDoi.includes(k))).toEqual([]);
    }
  } finally { await n.pool.query('DROP TRIGGER thu_ghi_cot_doi ON public.income_expenses'); }
});

describe('một người chốt tháng trong lúc người khác bấm trên phiếu của tháng đó', () => {
  const VIEC = {
    Chi: [(t) => lapChi(t), (ie) => lenh.chi(ie, SO_A)],
    'Hoàn tác': [async (t) => { const ie = await lapChi(t); xong(await n.bam(GIU_AB, lenh.chi(ie, SO_A))); return ie; }, (ie) => lenh.hoanTac(ie)],
    Huỷ: [(t) => lapChi(t), (ie) => lenh.huy(ie)],
  };
  // Giữ dòng công ty: cả hai lời gọi đều phải chờ, rồi được thả cùng lúc theo đúng thứ tự đến.
  const giuCongTy = ['SELECT 1 FROM public.organizations WHERE id=$1 FOR UPDATE', [CTY]];

  it.each(Object.keys(VIEC).flatMap((v) => [[v, 'chốt trước', true], [v, 'chốt sau', false]]))('%s, %s: không khoá chéo, số chốt khớp với phiếu', async (ten, _, chotTruoc) => {
    const [dung, bam] = VIEC[ten], toa = await toaMoi(), ie = await dung(toa), cau = [[CHU, await cauChot(toa)], [GIU_AB, bam(ie)]];
    const kq = await n.cungLuc(giuCongTy, chotTruoc ? cau : [...cau].reverse());
    const [cuaChot, cuaPhieu] = chotTruoc ? kq : [...kq].reverse();
    expect([cuaChot.ma, cuaPhieu.ma]).not.toContain(KHOA_CHEO);
    if (ten !== 'Huỷ') {
      // Chi, Hoàn tác không đụng lợi nhuận: ai đến trước thì cả hai cũng xong.
      expect([cuaChot.loi, cuaPhieu.loi]).toEqual([undefined, undefined]);
      expect(await banChot(toa)).toEqual({ chi: TIEN, loiNhuan: -TIEN, khop: true });
    } else if (chotTruoc) {
      // Chốt xong thì phiếu nằm trong số chốt, hết huỷ được.
      expect([cuaChot.loi, cuaPhieu.ma]).toEqual([undefined, '55000']);
      expect(await banChot(toa)).toEqual({ chi: TIEN, loiNhuan: -TIEN, khop: true });
    } else {
      // Huỷ xong thì số đang xem đã khác: chốt bị báo tải lại chứ không chốt số cũ.
      expect([cuaPhieu.loi, cuaChot.ma, await banChot(toa)]).toEqual([undefined, 'PT409', undefined]);
    }
  });
});

it('không có lỗi nào bị nuốt', () => { expect(n.loiNuot).toEqual([]); });
