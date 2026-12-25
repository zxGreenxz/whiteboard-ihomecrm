// Trang Thu chi và báo cáo Bàn giao chỉ nói về tiền thật (20261225070946, 20261225074512): chạy trên PostgreSQL thật với view, RPC, RLS và trigger lấy
// từ repo. Nền dựng ở mot-duong-thu-chi-nen.mjs.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHU, CTY, CTY_KHAC, GIU_A, GIU_AB, NGOAI, SO_A, SO_B, SO_KHAC, homNay, lenh, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';

vi.setConfig({ testTimeout: 30_000 });
const TIEN = 300_000, CHU_XEM = ['reports_finance.handover_report', 'reports_finance.cash_flow', 'cashbooks.view'];

let n;
beforeAll(async () => {
  n = await moNen({ goc: ['public.get_income_expense_layer_stats', 'public.cashbook_settlement_report', 'public.copilot_cashbook_settlement_v2', 'public.thu_chi_chuyen_so_v1',
    'app_private.cash_flow_external_voucher_rows_v1'], trigger: ['cashbook_transfer_pair', 'guard_stopped_book'] });
  await n.batMotDuong(true);
  await n.pool.query("INSERT INTO public.buildings(organization_id,user_id,name,province,district,ward,is_virtual) VALUES($1,$2,'Toà chung thử','-','-','-',true)", [CTY, CHU]);
  // Ba sổ nhận chuyển khoản nên có mặt trong báo cáo Bàn giao; chủ của hai công ty có quyền xem báo cáo, người giữ sổ chỉ có quyền xem Sổ quỹ.
  await n.pool.query("UPDATE public.accounts SET bank_name='Ngân hàng thử' WHERE id = ANY ($1)", [[SO_A, SO_B, SO_KHAC]]);
  await n.pool.query(`INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
    SELECT k,split_part(k,'.',1),split_part(k,'.',2),'VIEW','TENANT',true,'{ORGANIZATION}','{}' FROM unnest($1::text[]) k`, [CHU_XEM]);
  await n.pool.query(`INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
    SELECT r.organization_id,r.id,k,'ALLOW' FROM public.organization_roles r, unnest($1::text[]) k WHERE r.system_key='TENANT_OWNER' OR k='cashbooks.view'`, [CHU_XEM]);
}, 90_000);
afterAll(async () => { await n?.dong(); }, 60_000);

const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };
const tong = async (nguoi, tu, den = tu, so = null) => {
  const r = xong(await n.bam(nguoi, ["SELECT to_jsonb(s) r FROM public.get_income_expense_layer_stats(p_start_date=>$1,p_end_date=>$2,p_posting=>'POSTED',p_account_id=>$3) s", [tu, den, so]]));
  return [Number(r.cash_income), Number(r.cash_expense)];
};
/** Nguồn của báo cáo Dòng tiền. */
const dongTien = async (nguoi, tu, den = tu) => xong(await n.bam(nguoi, [`SELECT jsonb_build_array(COALESCE(sum(signed_amount) FILTER (WHERE signed_amount>0),0),
  COALESCE(-sum(signed_amount) FILTER (WHERE signed_amount<0),0)) r FROM app_private.cash_flow_external_voucher_rows_v1($1,$2,$3)`, [CTY, tu, den]]));
const dongPhieu = async (nguoi, ie) => xong(await n.bam(nguoi, ['SELECT (SELECT to_jsonb(p) FROM public.phieu_thu_chi_v1 p WHERE p.id=$1) r', [ie]]));
const banGiao = (nguoi, cty, tu = homNay(), den = tu) => n.bam(nguoi, ["SELECT public.cashbook_settlement_report_v2($1,$2,$3)->'accounts' r", [cty, tu, den]]);
const daChi = (ds, so) => Number(ds.find((x) => x.account_id === so).period_spent);
const lapVaChi = async (them, luc = {}) => {
  const { id } = xong(await n.lap({ tien: TIEN, ...them }));
  xong(await n.bam(GIU_AB, lenh.chi(id, SO_A, luc)));
  return id;
};

describe('danh sách và ô tổng của trang Thu chi', () => {
  it('phiếu ghi tháng trước, tiền ra hôm nay: tính vào hôm nay, bằng Dòng tiền, không tính vào ngày ghi trên phiếu', async () => {
    const ghi = homNay(-40), [truocNay, truocGhi] = [await tong(CHU, homNay()), await tong(CHU, ghi)];
    const ie = await lapVaChi({ ngay: ghi });
    expect(await dongPhieu(CHU, ie)).toMatchObject({ voucher_date: ghi, ngay_tien: homNay(), phieu_noi_bo: false, account: { id: SO_A, name: 'Sổ A' } });
    expect(await tong(CHU, homNay())).toEqual([truocNay[0], truocNay[1] + TIEN]);
    expect(await tong(CHU, ghi)).toEqual(truocGhi);
    expect(await tong(CHU, homNay(-60), homNay())).toEqual(await dongTien(CHU, homNay(-60), homNay()));
    // Hoàn tác thì phiếu lại theo ngày ghi trên phiếu, ra khỏi tổng.
    xong(await n.bam(GIU_AB, lenh.hoanTac(ie)));
    expect(await dongPhieu(CHU, ie)).toMatchObject({ ngay_tien: ghi, posting_status: 'UNPOSTED' });
    expect(await tong(CHU, homNay())).toEqual(truocNay);
  });

  it('chuyển tiền giữa hai sổ của mình: ngoài tổng chung như Dòng tiền, vẫn cộng khi xem riêng một sổ', async () => {
    const [chung, soA] = [await tong(CHU, homNay()), await tong(CHU, homNay(), homNay(), SO_A)];
    xong(await n.bam(GIU_AB, ['SELECT public.thu_chi_chuyen_so_v1($1::jsonb) r', [JSON.stringify({ fromCashbookId: SO_A, toCashbookId: SO_B, amount: TIEN, movedOn: homNay(), note: null, idempotencyKey: maBam() })]]));
    expect(await tong(CHU, homNay())).toEqual(chung);
    expect(await tong(CHU, homNay())).toEqual(await dongTien(CHU, homNay()));
    expect(await tong(CHU, homNay(), homNay(), SO_A)).toEqual([soA[0], soA[1] + TIEN]);
  });

  it('phiếu gắn sổ ảo là phiếu nội bộ, kể cả với người không xem được sổ ảo; phiếu Chưa chi thì không', async () => {
    const { id } = xong(await n.lap({ nguoi: GIU_A, tien: TIEN }));
    expect(await dongPhieu(GIU_A, id)).toMatchObject({ account_id: null, phieu_noi_bo: false });
    const ie = await lapVaChi({ nguoi: GIU_A }), truoc = await tong(CHU, homNay());
    await n.pool.query('UPDATE public.accounts SET is_virtual=true WHERE id=$1', [SO_A]);
    try {
      expect(await dongPhieu(GIU_A, ie)).toMatchObject({ phieu_noi_bo: true });
      expect((await tong(CHU, homNay()))[1]).toBeLessThan(truoc[1]);
    } finally { await n.pool.query('UPDATE public.accounts SET is_virtual=false WHERE id=$1', [SO_A]); }
  });

  it('người giữ sổ được xem Thu chi mà không được xem toà vẫn thấy phiếu Chưa chi; hết giữ sổ thì không', async () => {
    const { id } = xong(await n.lap({ tien: TIEN }));
    const quyenToa = `public.role_permissions WHERE permission_key='buildings.view' AND role_id IN (SELECT rb.role_id FROM public.role_bindings rb JOIN public.organization_memberships m ON m.id=rb.membership_id WHERE m.user_id='${GIU_A}')`;
    const { rows: [cu] } = await n.pool.query(`SELECT organization_id, role_id FROM ${quyenToa}`);
    const giu = (den) => n.pool.query('UPDATE public.cashbook_possession_bindings b SET valid_to=$2 FROM public.organization_memberships m WHERE m.id=b.membership_id AND m.user_id=$1', [GIU_A, den]);
    await n.pool.query(`DELETE FROM ${quyenToa}`);
    try {
      expect(await dongPhieu(GIU_A, id)).toMatchObject({ id, phieu_noi_bo: false });
      await giu('2020-01-02');
      expect(await dongPhieu(GIU_A, id)).toBeNull();
    } finally {
      await giu(null);
      await n.pool.query("INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect) VALUES($1,$2,'buildings.view','ALLOW')", [cu.organization_id, cu.role_id]);
    }
  });

  it('người quản trị hệ thống chỉ thấy và chỉ cộng phiếu của công ty mình', async () => {
    const { rows: [{ id }] } = await n.pool.query(`INSERT INTO public.income_expenses(organization_id,user_id,building_id,type,name,code,voucher_date,total_amount,approval_status)
      SELECT $1,$2,b.id,'EXPENSE','Phiếu công ty khác','KHAC-1',$3,1000,'UNAPPROVED' FROM public.buildings b WHERE b.organization_id=$1 LIMIT 1 RETURNING id`, [CTY_KHAC, NGOAI, homNay()]);
    await n.pool.query('INSERT INTO public.super_admins(user_id) VALUES($1)', [CHU]);
    try {
      expect(xong(await n.bam(CHU, ['SELECT count(*)::int r FROM public.income_expenses WHERE id=$1', [id]]))).toBe(1);
      expect(await dongPhieu(CHU, id)).toBeNull();
      expect(xong(await banGiao(CHU, null)).map((x) => x.account_id).sort()).toEqual([SO_A, SO_B]);
    } finally { await n.pool.query('DELETE FROM public.super_admins WHERE user_id=$1', [CHU]); }
  });
});

describe('báo cáo Bàn giao tiền', () => {
  it('đã chi trong kỳ theo ngày tiền ra sổ, chỉ sổ của công ty đang chọn', async () => {
    const truoc = xong(await banGiao(CHU, CTY)), ghi = homNay(-40), truocGhi = xong(await banGiao(CHU, CTY, ghi));
    expect(truoc.map((x) => x.account_id).sort()).toEqual([SO_A, SO_B]);
    await lapVaChi({ ngay: ghi });
    expect(daChi(xong(await banGiao(CHU, CTY)), SO_A)).toBe(daChi(truoc, SO_A) + TIEN);
    expect(daChi(xong(await banGiao(CHU, CTY, ghi)), SO_A)).toBe(daChi(truocGhi, SO_A));
  });

  it('không có quyền xem báo cáo thì bị từ chối, qua cả bản cũ lẫn bản mới; công ty khác cũng vậy', async () => {
    const cu = ["SELECT public.cashbook_settlement_report($1,$2) r", [homNay(), homNay()]];
    for (const nguoi of [GIU_AB, GIU_A]) {
      expect(await n.bam(nguoi, cu)).toMatchObject({ ma: '42501' });
      for (const cty of [CTY, null]) expect(await banGiao(nguoi, cty)).toMatchObject({ ma: '42501' });
    }
    expect(await banGiao(CHU, CTY_KHAC)).toMatchObject({ ma: '42501' });
    expect(xong(await n.bam(CHU, cu)).accounts).toEqual(xong(await banGiao(CHU, CTY)));
    expect(xong(await banGiao(NGOAI, CTY_KHAC)).map((x) => x.account_id)).toEqual([SO_KHAC]);
  });

  it('trợ lý AI chỉ đọc số dư của sổ người hỏi đang giữ; người biết sổ thì không, dù quyền xem Sổ quỹ cấp theo cả công ty', async () => {
    const so = async (nguoi) => xong(await n.bam(nguoi, ["SELECT public.copilot_cashbook_settlement_v2($1,$2,$3)->'accounts' r", [CTY, homNay(), homNay()]])).map((x) => x.account_id).sort();
    expect(await so(CHU)).toEqual([SO_A, SO_B]);
    expect(await so(GIU_A)).toEqual([SO_A]);
    const doiVai = (vai) => n.pool.query(`UPDATE public.cashbook_possession_bindings b SET possession_kind=$2 FROM public.organization_memberships m
      WHERE m.id=b.membership_id AND m.user_id=$1 AND b.cashbook_id=$3 AND b.valid_to IS NULL`, [GIU_A, vai, SO_A]);
    expect((await doiVai('KNOWER')).rowCount).toBe(1);
    try { expect((await so(GIU_A)) ?? []).toEqual([]); } finally { await doiVai('CUSTODIAN'); }
    expect(await so(GIU_A)).toEqual([SO_A]);
  });
});
