// Đường thu tiền hoá đơn và hoàn tiền thu dư (migration «thu_va_hoan_tien_hoa_don»), chạy trên PostgreSQL thật với RPC, trigger và RLS
// lấy từ repo. Nền dựng ở mot-duong-thu-chi-nen.mjs. Ba việc đang canh:
//   1. Người thu thật (invoice_payment_collections.actor_id) huỷ được lần thu của mình dù phiếu đứng tên người lập hoá đơn; nút và hàm
//      ghi luôn trả lời giống nhau.
//   2. Mọi hàm của đường thu tiền khoá CÔNG TY trước đợt thu và hoá đơn, nên nhiều người thu, huỷ, đổi hình thức cùng lúc không khoá chéo.
//   3. Tổng các phiếu hoàn của một hoá đơn không bao giờ vượt phần khách nộp thừa: xét lúc lập, lúc Chi và lúc huỷ lần thu.
// Test bám mã lỗi, trạng thái và số tiền, không ghim câu chữ.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { thanHamSong } from '../lib/than-ham-song.mjs';
import { CHU, CTY, GIU_A, GIU_AB, LAP, NGOAI, SO_A, SO_B, TOA, homNay, id, lenh, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';

vi.setConfig({ testTimeout: 30_000 });

const TIEN = 1_000_000, KHOA_CHEO = '40P01';
const TEP = readdirSync('supabase/migrations').find((f) => f.endsWith('_thu_va_hoan_tien_hoa_don.sql'));
const RPC = ['public.record_invoice_collection_v5', 'public.reverse_invoice_collection_v5', 'public.can_reverse_collection_v1', 'public.reverse_invoice_payment_v3',
  'public.undo_invoice_payment_compat_v1', 'public.change_collection_tender_method_v1', 'public.create_invoice_refund_obligation_v2', 'public.invoice_refundable_v1'];
// Vai của mot-duong-thu-chi-nen: người thứ i trong công ty có thành viên id(1000+10i), vai id(1001+10i).
const [TV_AB, TV_A] = [1010, 1020].map(id), [VAI_AB, VAI_A] = [1011, 1021].map(id);
const PHONG = id(62);

let n;
beforeAll(async () => {
  n = await moNen({ goc: RPC, trigger: ['trg_payments_recompute_invoice', 'a01_stamp_invoice_month', 'a02_ie_items_profit_period_lock'] });
  const guard = readdirSync('supabase/migrations').find(f => f.endsWith('_guard_direct_invoice_collection.sql'));
  await n.pool.query(readFileSync(`supabase/migrations/${guard}`, 'utf8'));
  await n.batMotDuong(true);
  await gieo(`
    INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
      SELECT k,split_part(k,'.',1),split_part(k,'.',2),'MANAGE','TENANT',true,'{ORGANIZATION,AREA,BUILDING,CASHBOOK}','{}' FROM unnest(ARRAY['thu_tien.collect','thu_tien.undo','invoices.record_payment']) k ON CONFLICT DO NOTHING;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT '${CTY}',r,k,'ALLOW' FROM unnest(ARRAY['${VAI_AB}','${VAI_A}']::uuid[]) r, unnest(ARRAY['thu_tien.collect','invoices.record_payment']) k;
    INSERT INTO app_private.personal_cash_books(organization_id,membership_id,account_id) VALUES('${CTY}','${TV_A}','${SO_A}'),('${CTY}','${TV_AB}','${SO_B}');
    INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type) VALUES('${id(44)}','${CTY}','${CHU}','Thu tiền hoá đơn','income'),('${id(45)}','${CTY}','${CHU}','Tiền phòng','income');
    INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES('${PHONG}','${CTY}','${TOA}','Phòng thử',${TIEN},0) ON CONFLICT DO NOTHING;
    UPDATE public.buildings SET default_account_id_tk='${SO_A}' WHERE id='${TOA}';
    INSERT INTO app_private.server_feature_flags(feature_key,domain,risk_class,mode,reason,commit_sha,migration_sha256,maintenance_window_id,approval_reference)
      SELECT k,'invoice','MONEY','ON','thử','thu',repeat('a',64),'thu','thu' FROM unnest(ARRAY['invoice.collection.v5','invoice.collection.reverse.v5']) k
      ON CONFLICT (feature_key) DO UPDATE SET mode='ON',commit_sha='thu',migration_sha256=repeat('a',64),maintenance_window_id='thu',approval_reference='thu';`);
}, 60_000);
afterAll(async () => { await n?.dong(); }, 60_000);

/** Ghi thẳng dữ liệu mẫu, bỏ qua trigger và khoá ngoại sang phần không dựng. */
async function gieo(sql, p) { const c = await n.pool.connect(); try { await c.query('SET session_replication_role=replica'); await c.query(sql, p); } finally { await c.query('SET session_replication_role=origin'); c.release(); } }
let dem = 0;
/** Hoá đơn do LAP lập, chưa thu. Mỗi hoá đơn một hợp đồng: một hợp đồng chỉ có một hoá đơn tháng. */
async function hoaDon({ tong = TIEN, trangThai = 'APPROVED' } = {}) {
  const hd = id(7000 + (++dem));
  await gieo("INSERT INTO public.contracts(id,organization_id,user_id,room_id,public_code,signed_date,start_date,end_date,rent_price) VALUES($1,$2,$3,$4,$5,$6,$6,$7,$8)",
    [id(6000 + dem), CTY, LAP, PHONG, `hdt${dem}`, homNay(-60), homNay(300), TIEN]);
  await gieo(`INSERT INTO public.invoices(id,organization_id,user_id,contract_id,building_id,room_id,billing_month,issue_date,due_date,invoice_number,status,subtotal,total_amount,paid_amount,kind)
    VALUES($1,$2,$3,$4,$5,$6,'2026-12',$7,$7,$8,$9::public.invoice_status,$10,$10,0,'MONTHLY')`, [hd, CTY, LAP, id(6000 + dem), TOA, PHONG, homNay(-3), `HD-THU-${dem}`, trangThai, tong]);
  await gieo("INSERT INTO public.invoice_items(invoice_id,organization_id,type,description,unit_price,quantity,coefficient,amount,sort_order,accounting_class) VALUES($1,$2,'RENT','tiền phòng thử',$3,1,1,$3,1,'REVENUE')", [hd, CTY, tong]);
  return hd;
}
const daThu = async (hd) => Number((await n.mot('SELECT paid_amount p FROM public.invoices WHERE id=$1', [hd])).p);
const cauThu = async (hd, tien, so) => ["SELECT public.record_invoice_collection_v5($1,$2,$3::jsonb,'REJECT',false,NULL,NULL,$4,$5) r",
  [hd, homNay(), JSON.stringify([{ payment_method: 'TM', gross_amount: tien, account_id: so }]), await daThu(hd), maBam()]];
const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };
/** Thu tiền mặt vào sổ riêng của người thu. Trả đợt thu và phiếu thu. */
async function thu(hd, { nguoi = GIU_A, tien = TIEN } = {}) {
  const { collection_id: dot } = xong(await n.bam(nguoi, await cauThu(hd, tien, nguoi === GIU_A ? SO_A : SO_B)));
  const t = await n.mot('SELECT id dong, voucher_id ie, payment_id tt FROM public.invoice_payment_tenders WHERE collection_id=$1', [dot]);
  return { dot, ...t };
}
const cauDao = (dot) => ['SELECT public.reverse_invoice_collection_v5($1,$2,$3,$4) r', [dot, homNay(), 'thu nhầm phòng', maBam()]];
const cauLui = (tt) => ['SELECT public.undo_invoice_payment_compat_v1($1,$2,$3) r', [tt, 'thu nhầm phòng', maBam()]];
const cauDoi = (dong) => ["SELECT public.change_collection_tender_method_v1($1,'TK',$2,'khách chuyển khoản',$3) r", [dong, SO_A, maBam()]];
const cauHoan = (hd, tien, khoa = maBam()) => ["SELECT public.create_invoice_refund_obligation_v2($1,$2,'khách nộp dư','REFUND_CONTRA_REVENUE',$3) r", [hd, tien, khoa]];
const ma = (kq) => kq.map((r) => r.ma ?? 'ok');

/** Ba nơi trả lời «huỷ được lần thu này không»: nút Thu chi, nút lịch sử thu, và hàm ghi. */
async function hoiHuy(nguoi, { ie, dot }) {
  const nut = xong(await n.bam(nguoi, lenh.thaoTac(ie))), lichSu = (await n.bam(nguoi, ['SELECT to_jsonb(x) r FROM public.can_reverse_collection_v1(ARRAY[$1]::uuid[]) x', [dot]])).ok;
  return { thuChi: nut.find((x) => x.voucherId === ie).cancel.allowed, lichSu: lichSu.mode === 'IN_PLACE_CANCEL' };
}

it('thu nợ qua V5 sau chốt và huỷ theo đúng tháng nhận tiền', async () => {
  const hd = await hoaDon(), cu = '2024-01-01', nay = homNay().slice(0, 7) + '-01';
  await gieo("UPDATE public.invoices SET billing_month='2024-01' WHERE id=$1", [hd]);
  const khoa = thang => gieo(`INSERT INTO public.profit_monthly
    (organization_id,user_id,building_id,period_month,status,locked_at,locked_by,source_hash,source_captured_at)
    VALUES ($1,$2,$3,$4,'LOCKED',now(),$2,md5('mau'),now())`, [CTY,CHU,TOA,thang]);
  const truoc = await n.soDu(SO_A);
  try {
    await khoa(cu);
    const { ie, dot } = await thu(hd);
    expect(await n.mot("SELECT profit_recognition_month::text ky FROM public.income_expenses WHERE id=$1", [ie])).toEqual({ ky: nay });
    expect([await daThu(hd), await n.soDu(SO_A) - truoc]).toEqual([TIEN, TIEN]);
    xong(await n.bam(GIU_A, cauDao(dot)));
    expect([await daThu(hd), await n.soDu(SO_A) - truoc]).toEqual([0, 0]);
    const lai = await thu(hd);
    await khoa(nay);
    expect((await n.bam(GIU_A, cauDao(lai.dot))).loi).toBeDefined();
    expect([await daThu(hd), await n.soDu(SO_A) - truoc]).toEqual([TIEN, TIEN]);
  } finally {
    await gieo('DELETE FROM public.profit_monthly WHERE building_id=$1 AND period_month IN ($2,$3)', [TOA,cu,nay]);
  }
});

describe('huỷ lần thu', () => {
  it('gắn ảnh lần thu cũ bằng vai authenticated vẫn chạy hết chuỗi tính lại hoá đơn', async () => {
    const hd = await hoaDon();
    // Dòng cũ chưa có collection_id. Để hoá đơn chưa cập nhật nhằm kiểm được cả trigger AFTER.
    await gieo('INSERT INTO public.payments(invoice_id, organization_id, user_id, amount) VALUES ($1,$2,$3,$4)',
      [hd, CTY, GIU_A, TIEN]);
    await n.pool.query('GRANT SELECT, UPDATE ON public.payments TO authenticated');
    expect(await daThu(hd)).toBe(0);
    const anh = await n.anh(GIU_A);
    const sua = (set, values) => n.bam(GIU_A, [`UPDATE public.payments SET ${set} WHERE invoice_id=$1 RETURNING receipt_image_url r`, [hd, ...values]]);
    expect(await sua('amount=$2', [1])).toMatchObject({ ma: '42501' });
    expect(xong(await sua('receipt_image_url=$2', [anh]))).toBe(anh);
    expect(await daThu(hd)).toBe(TIEN);
    expect((await n.mot('SELECT status FROM public.invoices WHERE id=$1', [hd])).status).toBe('PAID');
  });

  it('qua nút Thu vẫn thu được từng phần, thu đủ và huỷ lần cuối', async () => {
    const hd = await hoaDon(), truoc = await n.soDu(SO_A);
    const state = async () => [await daThu(hd), await n.soDu(SO_A) - truoc,
      (await n.mot('SELECT status FROM public.invoices WHERE id=$1', [hd])).status];
    await thu(hd, { tien: 600_000 });
    expect(await state()).toEqual([600_000, 600_000, 'PARTIAL_PAID']);
    const t = await thu(hd, { tien: 400_000 });
    expect(await state()).toEqual([TIEN, TIEN, 'PAID']);
    xong(await n.bam(GIU_A, cauDao(t.dot)));
    expect(await state()).toEqual([600_000, 600_000, 'PARTIAL_PAID']);
  });

  it('người thu huỷ được dù hoá đơn và phiếu đứng tên người khác; hoá đơn nợ lại, tiền rời sổ', async () => {
    const hd = await hoaDon(), truoc = await n.soDu(SO_A), t = await thu(hd);
    expect(await n.mot('SELECT e.user_id nguoi_dung_ten, c.actor_id nguoi_thu FROM public.income_expenses e JOIN public.invoice_payment_collections c ON c.id=e.payment_collection_id WHERE e.id=$1', [t.ie]))
      .toEqual({ nguoi_dung_ten: LAP, nguoi_thu: GIU_A });
    expect([await daThu(hd), await n.soDu(SO_A) - truoc]).toEqual([TIEN, TIEN]);
    expect(await hoiHuy(GIU_A, t)).toEqual({ thuChi: true, lichSu: true });
    xong(await n.bam(GIU_A, lenh.huy(t.ie)));
    expect(await n.phieu(t.ie)).toMatchObject({ duyet: 'CANCELLED', so: 'REVERSED' });
    expect([await daThu(hd), await n.soDu(SO_A) - truoc]).toEqual([0, 0]);
  });

  it('câu báo trước khi huỷ nói đúng từng phần: hoá đơn nợ lại phần đã áp, tiền thừa của khách bị rút; huỷ xong đúng như câu báo', async () => {
    const du = 250_000, hd = await hoaDon();
    const cau = await cauThu(hd, TIEN + du, SO_A);
    cau[0] = cau[0].replace("'REJECT'", "'CREDIT'");
    const { collection_id: dot } = xong(await n.bam(GIU_A, cau));
    const { ie } = await n.mot('SELECT voucher_id ie FROM public.invoice_payment_tenders WHERE collection_id=$1', [dot]);
    const conThua = async () => Number((await n.mot('SELECT COALESCE(sum(remaining_amount),0) t FROM public.customer_credit_lots WHERE source_collection_id=$1', [dot])).t);
    expect([await daThu(hd), await conThua()]).toEqual([TIEN, du]);
    const cauBao = async (x) => xong(await n.bam(GIU_A, lenh.thaoTac(x)))[0].cancel.effects;
    const effects = await cauBao(ie);
    expect(effects.filter((c) => c.includes('1.250.000đ'))).toHaveLength(1); // chỉ câu trừ khỏi sổ
    expect(effects.find((c) => c.startsWith('Hoá đơn nợ lại'))).toContain('1.000.000đ');
    expect(effects.find((c) => c.includes('tiền thừa'))).toContain('250.000đ');
    xong(await n.bam(GIU_A, lenh.huy(ie)));
    expect([await daThu(hd), await conThua()]).toEqual([0, 0]);
    // Lần thu vừa đủ thì không nhắc tiền thừa.
    const vuaDu = await cauBao((await thu(await hoaDon())).ie);
    expect([vuaDu.some((c) => c.includes('tiền thừa')), vuaDu.find((c) => c.startsWith('Hoá đơn nợ lại'))]).toEqual([false, 'Hoá đơn nợ lại 1.000.000đ.']);
  });

  it('người thu gọi thẳng cửa hoàn tác của trang Thu tiền cũng được', async () => {
    const hd = await hoaDon(), t = await thu(hd);
    xong(await n.bam(GIU_A, cauDao(t.dot)));
    expect(await daThu(hd)).toBe(0);
  });

  it('người khác có đủ quyền thu, giữ cả sổ đó, vẫn không huỷ được lần thu của người khác', async () => {
    const hd = await hoaDon(), t = await thu(hd);
    expect(await hoiHuy(GIU_AB, t)).toEqual({ thuChi: false, lichSu: false });
    expect(ma([await n.bam(GIU_AB, lenh.huy(t.ie)), await n.bam(GIU_AB, cauDao(t.dot)), await n.bam(GIU_AB, cauLui(t.tt))])).toEqual(['42501', '42501', '42501']);
    expect(ma([await n.bam(NGOAI, lenh.huy(t.ie))])).toEqual(['P0002']);
    expect([await daThu(hd), (await n.phieu(t.ie)).so]).toEqual([TIEN, 'POSTED']);
  });

  it.each([['người đứng tên phiếu', LAP], ['chủ công ty', CHU]])('%s vẫn huỷ được như trước', async (_, nguoi) => {
    const hd = await hoaDon(), t = await thu(hd);
    expect(await hoiHuy(nguoi, t)).toEqual({ thuChi: true, lichSu: true });
    xong(await n.bam(nguoi, lenh.huy(t.ie)));
    expect(await daThu(hd)).toBe(0);
  });

  it('người thu đã hết quyền thu tiền ở toà thì không huỷ được nữa', async () => {
    const hd = await hoaDon(), t = await thu(hd);
    await gieo("UPDATE public.role_permissions SET effect='DENY' WHERE role_id=$1 AND permission_key='thu_tien.collect'", [VAI_A]);
    try {
      expect(await hoiHuy(GIU_A, t)).toEqual({ thuChi: false, lichSu: false });
      expect(ma([await n.bam(GIU_A, lenh.huy(t.ie)), await n.bam(GIU_A, cauDao(t.dot))])).toEqual(['42501', '42501']);
    } finally { await gieo("UPDATE public.role_permissions SET effect='ALLOW' WHERE role_id=$1 AND permission_key='thu_tien.collect'", [VAI_A]); }
    expect(await hoiHuy(GIU_A, t)).toEqual({ thuChi: true, lichSu: true });
  });

  it('tiền đã bàn giao hoặc sổ đã chốt thì chính người thu cũng không huỷ được', async () => {
    const hd = await hoaDon(), t = await thu(hd), phien = id(8001);
    await gieo(`INSERT INTO public.cash_handovers(id,organization_id,code,giver_id,receiver_id,from_account_id,to_account_id,total_amount,voucher_count,status) VALUES('${phien}','${CTY}','BG-THU','${GIU_A}','${GIU_AB}','${SO_A}','${SO_B}',${TIEN},1,'CONFIRMED');
      UPDATE public.income_expenses SET handover_id='${phien}' WHERE id='${t.ie}'`);
    expect(await hoiHuy(GIU_A, t)).toEqual({ thuChi: false, lichSu: false });
    expect(ma([await n.bam(GIU_A, lenh.huy(t.ie))])).toEqual(['55000']);
    await gieo(`UPDATE public.income_expenses SET handover_id=NULL WHERE id='${t.ie}'; UPDATE public.accounts SET lock_date='${homNay()}' WHERE id='${SO_A}'`);
    try {
      expect(await hoiHuy(GIU_A, t)).toEqual({ thuChi: false, lichSu: false });
      expect(ma([await n.bam(GIU_A, lenh.huy(t.ie))])).toEqual(['55000']);
    } finally { await gieo(`UPDATE public.accounts SET lock_date=NULL WHERE id='${SO_A}'`); }
    expect(await daThu(hd)).toBe(TIEN);
  });
});

describe('nhiều người cùng lúc', () => {
  const giuHoaDon = (...ds) => ['SELECT 1 FROM public.invoices WHERE id=ANY($1) ORDER BY id FOR UPDATE', [ds]];
  // Hai lời gọi cùng qua được FOR SHARE rồi cùng chờ nâng khoá: đúng hình lỗi trước 25/12/2026.
  const giuCongTy = ['SELECT 1 FROM public.organizations WHERE id=$1 FOR SHARE', [CTY]];
  const LUOT = 'thu tiền vào hoá đơn này';
  /** [tên, dựng → [hoá đơn liên quan, hai lời gọi], mã mong đợi]. Lời gọi đầu luôn xong; lời gọi sau xong hoặc bị từ chối đúng nghĩa. */
  const CAP = [
    [`hai người ${LUOT} và hoá đơn khác`, async () => { const [a, b] = [await hoaDon(), await hoaDon()]; return [[a, b], [[GIU_A, await cauThu(a, TIEN, SO_A)], [GIU_AB, await cauThu(b, TIEN, SO_B)]]]; }, ['ok', 'ok']],
    [`hai người cùng ${LUOT}`, async () => { const a = await hoaDon(); return [[a], [[GIU_A, await cauThu(a, TIEN, SO_A)], [GIU_AB, await cauThu(a, TIEN, SO_B)]]]; }, ['ok', '55000|PT409']],
    ['thu hoá đơn này, huỷ lần thu hoá đơn khác', async () => { const [a, b] = [await hoaDon(), await hoaDon()], t = await thu(b); return [[a, b], [[GIU_AB, await cauThu(a, TIEN, SO_B)], [GIU_A, lenh.huy(t.ie)]]]; }, ['ok', 'ok']],
    ['thu thêm rồi huỷ lần thu cũ của cùng hoá đơn', async () => { const a = await hoaDon(), t = await thu(a, { tien: 400_000 }); return [[a], [[GIU_AB, await cauThu(a, 100_000, SO_B)], [GIU_A, lenh.huy(t.ie)]]]; }, ['ok', '55000']],
    ['huỷ lần thu rồi thu thêm cùng hoá đơn', async () => { const a = await hoaDon(), t = await thu(a, { tien: 400_000 }); return [[a], [[GIU_A, lenh.huy(t.ie)], [GIU_AB, await cauThu(a, 100_000, SO_B)]]]; }, ['ok', 'PT409']],
    ['huỷ và đổi hình thức cùng một lần thu', async () => { const a = await hoaDon(), t = await thu(a); return [[a], [[GIU_A, lenh.huy(t.ie)], [GIU_A, cauDoi(t.dong)]]]; }, ['ok', '55000']],
    ['đổi hình thức rồi huỷ cùng một lần thu', async () => { const a = await hoaDon(), t = await thu(a); return [[a], [[GIU_A, cauDoi(t.dong)], [GIU_A, lenh.huy(t.ie)]]]; }, ['ok', 'ok']],
    ['hoàn tác hai thanh toán bằng cửa cũ', async () => { const [a, b] = [await hoaDon(), await hoaDon()], t = await thu(a), u = await thu(b); return [[a, b], [[GIU_A, cauLui(t.tt)], [GIU_A, cauLui(u.tt)]]]; }, ['ok', 'ok']],
    ['hoàn tác bằng cửa cũ và huỷ ở Thu chi cùng một lần thu', async () => { const a = await hoaDon(), t = await thu(a); return [[a], [[GIU_A, cauLui(t.tt)], [GIU_A, lenh.huy(t.ie)]]]; }, ['ok', 'ok']],
  ];
  it.each(CAP)('%s: không khoá chéo', async (_, dung, mong) => {
    for (const giu of [giuHoaDon, () => giuCongTy]) {
      const [hd, viec] = await dung(), kq = await n.cungLuc(giu(...hd), viec);
      ma(kq).forEach((m, i) => expect(m, JSON.stringify(kq)).toMatch(new RegExp(`^(${mong[i]})$`)));
      for (const h of hd) {
        const { p, t } = await n.mot('SELECT i.paid_amount::int p, COALESCE((SELECT sum(x.amount) FROM public.payments x WHERE x.invoice_id=i.id AND x.reversed_at IS NULL),0)::int t FROM public.invoices i WHERE i.id=$1', [h]);
        expect(p).toBe(t); expect(p).toBeLessThanOrEqual(TIEN);
      }
    }
  });

  // Các ca trên có đo được gì không: đặt lại thân trước migration thì hai lần thu phải khoá chéo.
  it('đột biến: thân cũ khoá chia sẻ dòng công ty rồi nâng khoá thì hai lần thu khoá chéo nhau', async () => {
    const cu = thanHamSong('public.record_invoice_collection_v5', { truoc: TEP }).sql, moi = thanHamSong('public.record_invoice_collection_v5').sql;
    await n.datHam(cu);
    try {
      const [a, b] = [await hoaDon(), await hoaDon()];
      expect(ma(await n.cungLuc(giuCongTy, [[GIU_A, await cauThu(a, TIEN, SO_A)], [GIU_AB, await cauThu(b, TIEN, SO_B)]])).sort()).toEqual([KHOA_CHEO, 'ok']);
    } finally { await n.datHam(moi); }
  });

  // Chỉ sửa hàm thu mà để cửa Huỷ khoá hoá đơn trước công ty thì sinh cặp chờ chéo mới: vì vậy phải đổi cùng lúc.
  it('đột biến: cửa Huỷ giữ thứ tự cũ thì khoá chéo với lần thu cùng hoá đơn', async () => {
    const ten = 'app_private.thu_chi_khoa_de_huy_v1', cu = thanHamSong(ten, { truoc: TEP }).sql;
    const a = await hoaDon(), t = await thu(a, { tien: 400_000 }), giuKhach = await n.pool.connect(), [c1, c2] = [await n.pool.connect(), await n.pool.connect()];
    await n.datHam(cu);
    try {
      // Giữ đợt thu: lời gọi Huỷ chờ ở đó khi CHƯA khoá công ty; lần thu mới đã có công ty và hoá đơn sẽ chờ… không ai giữ gì của nhau
      // cho tới khi Huỷ lấy hoá đơn. Vì vậy giữ hoá đơn: Huỷ có đợt thu, chờ hoá đơn; lần thu có công ty, chờ hoá đơn; Huỷ được hoá đơn trước rồi đòi công ty.
      await giuKhach.query('BEGIN'); await giuKhach.query(...giuHoaDon(a));
      const huy = await n.guiRoiCho(c1, GIU_A, lenh.huy(t.ie)), thuMoi = await n.guiRoiCho(c2, GIU_AB, await cauThu(a, 100_000, SO_B));
      await giuKhach.query('COMMIT');
      expect(ma([await huy.ketQua, await thuMoi.ketQua])).toContain(KHOA_CHEO);
    } finally { giuKhach.release(); c1.release(); c2.release(); await n.datHam(thanHamSong(ten).sql); }
  });
});

// Bốn cửa thanh lý và bỏ cọc sửa hoá đơn rồi mới tới hàm xin khoá công ty. Nền này không dựng hồ sơ thanh lý nên soát thứ tự trong thân hàm.
it.each(['terminate_contract_forfeit', 'terminate_contract_forfeit_with_credit_v1', 'terminate_contract_move_out', 'terminate_contract_move_out_with_credit_v1'])('%s khoá công ty trước khi chạm hợp đồng và hoá đơn', (ten) => {
  const thuTu = (o) => { const than = thanHamSong(`public.${ten}`, o).sql.replace(/--.*$/gm, ''); return [than.indexOf('lock_org_for_decision_v1'), than.search(/FOR\s+(NO\s+KEY\s+)?UPDATE|\bUPDATE\s+(public\.)?(contracts|invoices)\b|terminate_contract_\w+\s*\((?!\s*p_\w+\s+uuid)/i)]; };
  const [khoa, cham] = thuTu(); expect(khoa).toBeGreaterThan(0); expect(khoa).toBeLessThan(cham);
  const [cu, chamCu] = thuTu({ truoc: TEP }); expect(cu === -1 || cu > chamCu).toBe(true);
});

describe('hoàn tiền hoá đơn', () => {
  const DU = 500_000;
  /** Hoá đơn đã thu đủ rồi tổng giảm đi DU. Không RPC nào cho hạ tổng dưới số đã thu, nên ghi thẳng. */
  async function hoaDonDu(du = DU) { const hd = await hoaDon(); await thu(hd); if (du) await gieo('UPDATE public.invoices SET total_amount=total_amount-$2 WHERE id=$1', [hd, du]); return hd; }
  const phan = async (hd, nguoi = GIU_AB) => {
    const r = (await n.bam(nguoi, ['SELECT jsonb_agg(to_jsonb(x)) r FROM public.invoice_refundable_v1(ARRAY[$1]::uuid[]) x', [hd]])).ok;
    return r && [r[0].refundable, r[0].pending, r[0].refunded, r[0].credited].map(Number);
  };
  const cauChi = async (ie, so = SO_A) => lenh.chi(ie, so, { attachmentUrls: [await n.anh(GIU_AB)] });
  const hoan = async (hd, tien) => xong(await n.bam(GIU_AB, cauHoan(hd, tien))).refundVoucherId;

  it('hoá đơn thu đủ, không dư: không hoàn được đồng nào', async () => {
    const hd = await hoaDonDu(0);
    expect(await phan(hd)).toEqual([0, 0, 0, 0]);
    expect(ma([await n.bam(GIU_AB, cauHoan(hd, 1000))])).toEqual(['55000']);
  });

  it('hoàn đúng phần dư: phiếu chi «Chưa chi», sổ để trống; vượt phần dư hoặc hoàn lần hai bị từ chối', async () => {
    const hd = await hoaDonDu();
    expect(await phan(hd)).toEqual([DU, 0, 0, 0]);
    expect(ma([await n.bam(GIU_AB, cauHoan(hd, DU + 1000))])).toEqual(['55000']);
    const ie = await hoan(hd, DU);
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'UNAPPROVED', so: 'UNPOSTED', xem: 'PENDING', soQuy: null });
    expect(await phan(hd)).toEqual([0, DU, 0, 0]);
    expect(ma([await n.bam(GIU_AB, cauHoan(hd, DU)), await n.bam(GIU_AB, cauHoan(hd, 1000))])).toEqual(['55000', '55000']);
  });

  it('gửi lại cùng mã lần bấm: vẫn là phiếu cũ, không lập thêm', async () => {
    const hd = await hoaDonDu(), cau = cauHoan(hd, 200_000);
    const [a, b] = [xong(await n.bam(GIU_AB, cau)), xong(await n.bam(GIU_AB, cau))];
    expect(b).toMatchObject({ refundVoucherId: a.refundVoucherId, replayed: true });
    expect(await phan(hd)).toEqual([DU - 200_000, 200_000, 0, 0]);
  });

  it('chi qua cửa chung thì tiền rời sổ và phần dư hết; huỷ phiếu đã chi thì tiền về và hoàn lại được', async () => {
    const hd = await hoaDonDu(), ie = await hoan(hd, DU), truoc = await n.soDu(SO_A);
    xong(await n.bam(GIU_AB, lenh.chi(ie, SO_A, { attachmentUrls: [await n.anh(GIU_AB)] })));
    expect([await phan(hd), await n.soDu(SO_A) - truoc]).toEqual([[0, 0, DU, 0], -DU]);
    expect(ma([await n.bam(GIU_AB, cauHoan(hd, 1000))])).toEqual(['55000']);
    expect(xong(await n.bam(GIU_AB, lenh.huy(ie))).mode).toBe('HOAN_HOA_DON');
    expect([await phan(hd), await n.soDu(SO_A) - truoc]).toEqual([[DU, 0, 0, 0], 0]);
    await hoan(hd, DU);
  });

  it('huỷ phiếu chưa chi rồi lập lại cùng số tiền, cùng lý do, không gửi mã: ra phiếu mới', async () => {
    const hd = await hoaDonDu(), cau = cauHoan(hd, DU, null);
    const a = xong(await n.bam(GIU_AB, cau)).refundVoucherId;
    expect(xong(await n.bam(GIU_AB, cau))).toMatchObject({ refundVoucherId: a, replayed: true });
    xong(await n.bam(GIU_AB, lenh.huy(a)));
    const b = xong(await n.bam(GIU_AB, cau));
    expect(b.replayed).toBe(false);
    expect(b.refundVoucherId).not.toBe(a);
    expect(await phan(hd)).toEqual([0, DU, 0, 0]);
  });

  it('hai người cùng lập phiếu hoàn: tổng không vượt phần dư', async () => {
    const hd = await hoaDonDu();
    const kq = await n.cungLuc(['SELECT 1 FROM public.invoices WHERE id=$1 FOR UPDATE', [hd]], [[GIU_AB, cauHoan(hd, 300_000)], [GIU_A, cauHoan(hd, 300_000)]]);
    expect(ma(kq)).toEqual(['ok', '55000']);
    expect(await phan(hd)).toEqual([DU - 300_000, 300_000, 0, 0]);
  });

  it('không có quyền ghi nhận thanh toán ở toà: cửa đọc không trả gì, hàm ghi từ chối', async () => {
    const hd = await hoaDonDu();
    expect([await phan(hd, LAP), await phan(hd, NGOAI)]).toEqual([null, null]);
    expect(ma([await n.bam(LAP, cauHoan(hd, 1000)), await n.bam(NGOAI, cauHoan(hd, 1000))])).toEqual(['42501', '42501']);
  });

  it('phần dư đã giữ làm tiền thừa của khách (thu kiểu cũ) và phần cấn trừ không có tiền thì không hoàn ở đây', async () => {
    const hd = await hoaDon();
    await gieo(`INSERT INTO public.payments(id,organization_id,user_id,invoice_id,amount,payment_method,payment_date,received_amount,credit_amount) VALUES
      ($1,$3,$4,$5,1200000,'TK',$6,1200000,200000),($2,$3,$4,$5,100000,'CT',$6,0,0)`, [id(9101), id(9102), CTY, LAP, hd, homNay()]);
    await gieo("UPDATE public.invoices SET paid_amount=1300000,status='PAID' WHERE id=$1", [hd]);
    expect(await phan(hd)).toEqual([0, 0, 0, 300_000]);
    expect(ma([await n.bam(GIU_AB, cauHoan(hd, 1000))])).toEqual(['55000']);
  });

  it('hoá đơn đã huỷ thì 0; tổng âm thì không vượt số đã thu', async () => {
    const huy = await hoaDonDu(), am = await hoaDonDu(TIEN + 300_000);
    await gieo("UPDATE public.invoices SET status='CANCELLED' WHERE id=$1", [huy]);
    expect([await phan(huy), await phan(am)]).toEqual([[0, 0, 0, 0], [TIEN, 0, 0, 0]]);
  });

  /** Chuyển sang phòng rẻ hơn, hoàn `tien`: đúng lời gọi của settle_room_transfer_invoice_v1 (nguồn này không gửi được từ cửa công khai) rồi sự kiện chuyển phòng. */
  const giuHoan = async (hd, tien) => (await n.pool.query(`SELECT app_private.reserve_invoice_refund_with_reason_v2($1,$2,$3,$4,'REFUND_CONTRA_REVENUE','room_transfer.refund',$5,
    (SELECT id FROM public.organization_memberships WHERE user_id=$5 AND organization_id=$1),$6,'giảm tiền phòng') r`, [CTY, hd, TOA, tien, GIU_AB, maBam()])).rows[0].r;
  async function chuyenPhong(hd, tien) {
    const r = await giuHoan(hd, tien);
    await gieo(`INSERT INTO app_private.room_transfer_rent_events(organization_id,contract_id,move_date,old_room_id,new_room_id,old_rent,new_rent,refund_reservation_id) SELECT $1,contract_id,$2,$3,$4,2,1,$5 FROM public.invoices WHERE id=$6`,
      [CTY, homNay(), PHONG, id(63), r.reservationId, hd]);
    return r;
  }

  it('chuyển phòng: hoá đơn thu đủ vẫn lập được phiếu hoàn phần giảm, và phần đó không hoàn thêm lần nữa', async () => {
    const hd = await hoaDonDu(0), r = await chuyenPhong(hd, 200_000);
    expect(await n.mot('SELECT system_source nguon FROM public.income_expenses WHERE id=$1', [r.refundVoucherId])).toEqual({ nguon: 'invoice.refund' });
    expect(await phan(hd)).toEqual([0, 200_000, 0, 0]);
    expect(ma([await n.bam(GIU_AB, cauHoan(hd, 1000))])).toEqual(['55000']);
    await expect(giuHoan(hd, TIEN)).rejects.toMatchObject({ code: '55000' });
  });

  it.each([['chưa chi', false], ['đã chi', true]])('chuyển phòng: huỷ phiếu hoàn %s rồi lập lại được đúng số đó, đúng một lần', async (_, daChi) => {
    const hd = await hoaDonDu(0), r = await chuyenPhong(hd, 200_000), truoc = await n.soDu(SO_A);
    if (daChi) { xong(await n.bam(GIU_AB, await cauChi(r.refundVoucherId))); expect(await n.soDu(SO_A) - truoc).toBe(-200_000); }
    xong(await n.bam(GIU_AB, lenh.huy(r.refundVoucherId)));
    expect([await phan(hd), await n.soDu(SO_A) - truoc]).toEqual([[200_000, 0, 0, 0], 0]);
    expect(ma([await n.bam(GIU_AB, cauHoan(hd, 201_000))])).toEqual(['55000']);
    const ie = await hoan(hd, 200_000);
    // Sự kiện chuyển phòng trỏ sang phiếu mới: lần chuyển phòng sau của hợp đồng này trừ đúng khoản đã hoàn.
    expect(await n.mot('SELECT x.refund_voucher_id ie FROM app_private.room_transfer_rent_events e JOIN app_private.invoice_refund_reservations x ON x.id=e.refund_reservation_id WHERE x.invoice_id=$1', [hd])).toEqual({ ie });
    expect(await phan(hd)).toEqual([0, 200_000, 0, 0]);
    expect(ma([await n.bam(GIU_AB, cauHoan(hd, 1000))])).toEqual(['55000']);
    xong(await n.bam(GIU_AB, await cauChi(ie)));
    expect([await phan(hd), await n.soDu(SO_A) - truoc]).toEqual([[0, 0, 200_000, 0], -200_000]);
  });

  it('chuyển phòng rồi hạ tổng hoá đơn: phần hạ nằm trong khoản giảm đã hoàn, không thành khoản hoàn thứ hai, kể cả khi phiếu hoàn lập lại', async () => {
    const hd = await hoaDonDu(0), r = await chuyenPhong(hd, 200_000);
    await gieo('UPDATE public.invoices SET total_amount=total_amount-50000 WHERE id=$1', [hd]);
    await gieo(`INSERT INTO public.invoice_adjustments(organization_id,invoice_id,revision,idempotency_key,reason,before_snapshot,after_snapshot,before_total,after_total,delta,adjusted_by) VALUES($1,$2,1,$3,'sửa hoá đơn','{}','{}',$4::numeric,$4::numeric-50000,-50000,$5)`, [CTY, hd, maBam(), TIEN, CHU]);
    expect(await phan(hd)).toEqual([0, 200_000, 0, 0]);
    xong(await n.bam(GIU_AB, lenh.huy(r.refundVoucherId)));
    await hoan(hd, 200_000);
    expect(await phan(hd)).toEqual([0, 200_000, 0, 0]);
  });

  it('phần dư hụt sau khi lập phiếu hoàn: nút Chi tắt và cửa Chi từ chối, tiền không rời sổ; phần dư đủ lại thì chi được', async () => {
    const hd = await hoaDonDu(), ie = await hoan(hd, DU), truoc = await n.soDu(SO_A), cau = await cauChi(ie);
    const nutChi = async () => xong(await n.bam(GIU_AB, lenh.thaoTac(ie)))[0].pay;
    expect((await nutChi()).allowed).toBe(true);
    await gieo('UPDATE public.invoices SET total_amount=total_amount+1000 WHERE id=$1', [hd]);
    expect(await nutChi()).toMatchObject({ allowed: false, reason: expect.any(String) });
    expect(ma([await n.bam(GIU_AB, cau)])).toEqual(['55000']);
    expect([(await n.phieu(ie)).so, await n.soDu(SO_A) - truoc]).toEqual(['UNPOSTED', 0]);
    await gieo('UPDATE public.invoices SET total_amount=total_amount-1000 WHERE id=$1', [hd]);
    expect((await nutChi()).allowed).toBe(true);
    xong(await n.bam(GIU_AB, cau));
  });

  it.each([['chưa chi', false], ['đã chi', true]])('còn phiếu hoàn %s thì không huỷ được lần thu ở cửa nào, câu báo nêu mã phiếu hoàn; huỷ phiếu hoàn xong thì huỷ được', async (_, daChi) => {
    const hd = await hoaDon(), t = await thu(hd);
    await gieo('UPDATE public.invoices SET total_amount=total_amount-$2 WHERE id=$1', [hd, DU]);
    const ie = await hoan(hd, DU), { code } = await n.mot('SELECT code FROM public.income_expenses WHERE id=$1', [ie]);
    if (daChi) xong(await n.bam(GIU_AB, await cauChi(ie)));
    expect(await hoiHuy(GIU_A, t)).toEqual({ thuChi: false, lichSu: false });
    expect(xong(await n.bam(GIU_A, lenh.thaoTac(t.ie)))[0].cancel.reason).toContain(code);
    const cuaPhieu = ["SELECT to_jsonb(public.cancel_income_voucher_v1($1,'thu nhầm phòng')) r", [t.ie]];
    for (const cau of [lenh.huy(t.ie), cauDao(t.dot), cauLui(t.tt), cuaPhieu]) {
      const r = await n.bam(GIU_A, cau); expect(r, cau[0]).toMatchObject({ ma: '55000', loi: expect.stringContaining(code) });
    }
    expect(await daThu(hd)).toBe(TIEN);
    xong(await n.bam(GIU_AB, lenh.huy(ie)));
    expect(await hoiHuy(GIU_A, t)).toEqual({ thuChi: true, lichSu: true });
    xong(await n.bam(GIU_A, lenh.huy(t.ie)));
    expect(await daThu(hd)).toBe(0);
  });

  it('huỷ một lần thu mà phần dư còn lại vẫn đủ cho phiếu hoàn thì được', async () => {
    const hd = await hoaDon(); await thu(hd, { tien: 700_000 }); const sau = await thu(hd, { tien: 300_000 });
    await gieo('UPDATE public.invoices SET total_amount=500000 WHERE id=$1', [hd]);
    const ie = await hoan(hd, 200_000);
    expect(await hoiHuy(GIU_A, sau)).toEqual({ thuChi: true, lichSu: true });
    xong(await n.bam(GIU_A, lenh.huy(sau.ie)));
    expect([await daThu(hd), await phan(hd)]).toEqual([700_000, [0, 200_000, 0, 0]]);
    xong(await n.bam(GIU_AB, await cauChi(ie)));
  });

  it('lập phiếu hoàn và huỷ lần thu cùng lúc: chỉ một việc xong, không khoá chéo', async () => {
    for (const hoanTruoc of [true, false]) {
      const hd = await hoaDon(), t = await thu(hd); await gieo('UPDATE public.invoices SET total_amount=total_amount-$2 WHERE id=$1', [hd, DU]);
      const viec = [[GIU_AB, cauHoan(hd, DU)], [GIU_A, lenh.huy(t.ie)]];
      expect(ma(await n.cungLuc(['SELECT 1 FROM public.invoices WHERE id=$1 FOR UPDATE', [hd]], hoanTruoc ? viec : viec.reverse()))).toEqual(['ok', '55000']);
      expect([await daThu(hd), await phan(hd)]).toEqual(hoanTruoc ? [TIEN, [0, DU, 0, 0]] : [0, [0, 0, 0, 0]]);
    }
  });
});

it('không có lỗi nào bị nuốt trong lúc báo tin', () => { expect(n.loiNuot).toEqual([]); });
