// Cùng các RPC, trigger phiếu và sổ thật của bộ thử Thu chi. Chỉ gieo trạng thái trước thao tác đang thử.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { CHU, CTY, GIU_AB, SO_A, SO_B, TOA, homNay, lenh, maBam } from './mot-duong-thu-chi-nen.mjs';
import { moHoSo } from './mot-duong-thu-chi-ho-so.mjs';

let n;
const thangNay = homNay().slice(0, 7) + '-01';
const thangTruoc = new Date(Date.parse(thangNay) - 86400000).toISOString().slice(0, 7) + '-01';
const co = 'thu_tien.no_o_to_cu.v1';
beforeAll(async () => {
  n = await moHoSo({ goc: ['public.fa_accrual_allocations', 'public.reverse_invoice_collection_v5',
    'app_private.contract_collectible_v1', 'app_private.next_voucher_code_v1'] });
  await n.pool.query(`INSERT INTO app_private.server_feature_flags
    (feature_key,domain,risk_class,mode,reason,commit_sha,migration_sha256,maintenance_window_id,approval_reference)
    VALUES($1,'invoice','MONEY','OFF','thử','thu',repeat('a',64),'thu','thu') ON CONFLICT DO NOTHING`, [co]);
}, 180_000);
afterAll(async () => { await n?.dong(); }, 60_000);

const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };
async function bat(mode) {
  await n.pool.query('UPDATE app_private.server_feature_flags SET mode=$2 WHERE feature_key=$1', [co, mode]);
  expect((await n.chay('SELECT app_private.collect_by_contract_enabled_v1($1) bat', [CTY])).bat).toBe(mode === 'ON');
}

// Các tờ mẫu đã được trả phòng ở tháng trước. Không tắt trigger trong lệnh thu, huỷ hay hoàn tác.
async function gieo(sql, args) {
  const c = await n.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL session_replication_role=replica');
    await c.query(sql, args);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; }
  finally { c.release(); }
}
async function khoaThang(chay) {
  await gieo(`INSERT INTO public.profit_monthly
    (organization_id,user_id,building_id,period_month,status,locked_at,locked_by,source_hash,source_captured_at)
    VALUES($1,$2,$3,$4,'LOCKED',now(),$2,md5('thử'),now())`, [CTY, CHU, TOA, thangTruoc]);
  try { await chay(); }
  finally { await gieo('DELETE FROM public.profit_monthly WHERE building_id=$1 AND period_month=$2', [TOA, thangTruoc]); }
}
async function lap(tong, { daCan = 0, coc = 0, loai = 'MONTHLY' } = {}) {
  const { hd, phong } = await n.hopDong();
  const id = randomUUID();
  // Gieo đủ dòng trước khi chốt phân bổ của tờ đã duyệt.
  await gieo(`INSERT INTO public.invoices
    (id,organization_id,user_id,building_id,contract_id,room_id,billing_month,due_date,status,subtotal,total_amount,kind)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'APPROVED',$9,$9,$10)`,
  [id, CTY, CHU, TOA, hd, phong, thangTruoc.slice(0,7), homNay(5), tong, loai]);
  for (const [tien, nhom] of [[tong - coc, 'REVENUE'], [coc, 'DEPOSIT']]) {
    if (tien) await gieo(`INSERT INTO public.invoice_items
      (invoice_id,organization_id,type,description,unit_price,quantity,coefficient,amount,sort_order,accounting_class)
      VALUES($1,$2,'OTHER','Mẫu thử',$3,1,1,$3,1,$4)`, [id, CTY, tien, nhom]);
  }
  await n.chay('SELECT app_private.sync_finance_invoice_components_v1($1)', [id]);
  if (daCan) {
    await gieo(`INSERT INTO public.payments(organization_id,user_id,invoice_id,payment_method,amount,notes)
      VALUES($1,$2,$3,'CT',$4,'Quyết toán khi thanh lý 01/01/2026 (cấn cọc)')`, [CTY, CHU, id, daCan]);
    await gieo("UPDATE public.invoices SET status='PARTIAL_PAID', paid_amount=$2 WHERE id=$1", [id, daCan]);
  }
  return id;
}
async function thu(id, tien, daThu = 0) {
  return n.bam(GIU_AB, ["SELECT public.record_invoice_collection_v5($1,$2,$3::jsonb,'REJECT',false,NULL,NULL,$4,$5) r",
    [id, homNay(), JSON.stringify([{ payment_method: 'TM', gross_amount: tien, account_id: SO_A }]), daThu, maBam()]]);
}
async function doiChieu(phieu, tien) {
  const r = xong(await n.bam(CHU, [`SELECT jsonb_build_array(
    COALESCE(sum(CASE WHEN side='INCOME' THEN amount ELSE -amount END) FILTER (WHERE month=$1),0),
    COALESCE(sum(CASE WHEN side='INCOME' THEN amount ELSE -amount END) FILTER (WHERE month=$2),0)) r
    FROM public.fa_accrual_allocations($1,$2) WHERE voucher_id=$3`, [thangTruoc, thangNay, phieu]]));
  expect(r).toEqual([0, tien]);
}

describe.each(['OFF', 'ON'])('Thu theo hợp đồng %s', (mode) => {
  it('trừ tiền phòng từ lương vào tháng trả lương, huỷ cặp phiếu trả lại số nợ', async () => {
    await bat(mode);
    const id = await lap(900_000);
    const luong = await n.bangLuong();
    await khoaThang(async () => {
      const tra = xong(await n.bam(CHU, await luong.tra(CHU, 1_000_000, SO_B, { rentInvoiceId: id, rentAmount: 400_000 })));
      const { phieu } = await n.chay('SELECT id AS phieu FROM public.income_expenses WHERE invoice_id=$1 AND payment_id IS NOT NULL', [id]);
      await doiChieu(phieu, 400_000);
      expect(await n.xemHoaDon(id)).toMatchObject({ conNo: 500_000 });
      xong(await n.bam(CHU, lenh.huy(tra.voucherId)));
      await doiChieu(phieu, 0);
      expect(await n.xemHoaDon(id)).toMatchObject({ conNo: 900_000 });
    });
  }, 30_000);

  it('hoàn chênh lệch chuyển phòng ở kỳ phiếu, huỷ không làm thay đổi kỳ đã chốt', async () => {
    await bat(mode);
    const id = await lap(700_000);
    xong(await thu(id, 700_000));
    await khoaThang(async () => {
      const { phieu } = await n.chay(`SELECT app_private.reserve_invoice_refund_with_reason_v2(
        $1,$2,$3,250000,'REFUND_CONTRA_REVENUE','room_transfer.refund',$4,m.id,$5,'Chuyển phòng thử'
      )->>'refundVoucherId' AS phieu FROM public.organization_memberships m WHERE m.organization_id=$1 AND m.user_id=$4`,
      [CTY, id, TOA, CHU, maBam()]);
      // Chuyển phòng ghi khoản giảm vào lịch sử chuyển, không sửa tổng tiền trên tờ đã thu đủ.
      await gieo(`INSERT INTO app_private.room_transfer_rent_events
        (organization_id,contract_id,move_date,old_room_id,new_room_id,old_rent,new_rent,invoiced_id,refund_reservation_id)
        SELECT i.organization_id,i.contract_id,$3,i.room_id,$4,700000,450000,i.id,r.id
        FROM public.invoices i JOIN app_private.invoice_refund_reservations r ON r.invoice_id=i.id
        WHERE i.id=$1 AND r.refund_voucher_id=$2`, [id, phieu, thangTruoc, randomUUID()]);
      await doiChieu(phieu, -250_000);
      xong(await n.bam(CHU, lenh.chi(phieu, SO_B, { attachmentUrls: [await n.anh(CHU)] })));
      await doiChieu(phieu, -250_000);
      // Đường hoàn hoá đơn buộc huỷ rồi lập lại. Bấm Hoàn tác không được đổi số ở cả hai kỳ.
      const lui = await n.bam(CHU, lenh.hoanTac(phieu));
      expect(lui.loi).toContain('Huỷ rồi lập lại, không hoàn tác');
      await doiChieu(phieu, -250_000);
      xong(await n.bam(CHU, lenh.huy(phieu)));
      await doiChieu(phieu, 0);
    });
  }, 30_000);

  it('thu nốt tờ đã cấn cọc, hoàn tác rồi thu lại, kỳ đã chốt không đổi', async () => {
    await bat(mode);
    const id = await lap(3_520_000, { daCan: 3_000_000 });
    await khoaThang(async () => {
      const r = xong(await thu(id, 520_000, 3_000_000));
      await doiChieu(r.tenders[0].voucher_id, 520_000);
      expect(await n.xemHoaDon(id)).toMatchObject({ trangThai: 'PAID', conNo: 0 });
      xong(await n.bam(CHU, ['SELECT public.reverse_invoice_collection_v5($1,$2,$3,$4) r',
        [r.collection_id, homNay(), 'Thu nhầm mẫu', maBam()]]));
      expect(await n.xemHoaDon(id)).toMatchObject({ daThu: 3_000_000, conNo: 520_000 });
      xong(await thu(id, 520_000, 3_000_000));
      expect(await n.xemHoaDon(id)).toMatchObject({ trangThai: 'PAID', conNo: 0 });
    });
  }, 30_000);

  it('phần đã cấn vượt tiền phòng đi vào cọc, lần thu sau chỉ thu cọc còn thiếu', async () => {
    await bat(mode);
    const id = await lap(2_500_000, { daCan: 2_100_000, coc: 800_000 });
    const r = xong(await thu(id, 400_000, 2_100_000));
    const { rows } = await n.pool.query(`SELECT accounting_class nhom,amount::int tien FROM public.income_expense_items
      WHERE income_expense_id=$1 AND amount<>0`, [r.tenders[0].voucher_id]);
    expect(rows).toEqual([{ nhom: 'DEPOSIT', tien: 400_000 }]);
    expect(await n.xemHoaDon(id)).toMatchObject({ trangThai: 'PAID', conNo: 0 });
  }, 30_000);

  it('phiếu doanh thu thanh lý không phải khoản đã trả của riêng tờ quyết toán', async () => {
    await bat(mode);
    const id = await lap(600_000, { loai: 'SETTLEMENT' });
    for (const nguon of ['termination.revenue', 'termination.rent_refund_revenue', 'termination.extra_receipt']) {
      const phieu = randomUUID();
      await gieo(`INSERT INTO public.income_expenses
        (id,user_id,organization_id,building_id,name,type,system_source,voucher_date,total_amount,approval_status,invoice_id,account_id)
        VALUES($1,$2,$3,$4,'Phiếu của cả lần thanh lý','INCOME',$5,$6,900000,'APPROVED',$7,$8)`,
      [phieu, CHU, CTY, TOA, nguon, homNay(), id, SO_A]);
      await gieo(`INSERT INTO public.income_expense_items
        (income_expense_id,organization_id,quantity,unit_price,accounting_class,income_expense_type_id)
        SELECT $1,$2,1,900000,'PNL',id FROM public.income_expense_types
        WHERE organization_id=$2 AND name='Thu tiền hóa đơn'`, [phieu, CTY]);
      expect((await n.chay('SELECT count(*)::int so FROM public.income_expense_items WHERE income_expense_id=$1', [phieu])).so).toBe(1);
    }
    xong(await thu(id, 600_000));
    expect(await n.xemHoaDon(id)).toMatchObject({ trangThai: 'PAID', conNo: 0 });
  }, 30_000);

  it('CT thiếu chứng từ và không thuộc thanh lý vẫn bị chặn đối soát', async () => {
    await bat(mode);
    const id = await lap(900_000, { daCan: 100_000 });
    await gieo("UPDATE public.payments SET notes='Trừ lương' WHERE invoice_id=$1", [id]);
    const r = await thu(id, 800_000, 100_000);
    expect(r.ma).toBe('55000');
    expect(r.loi).toContain('Số đã thu không khớp bút toán');
    expect(await n.xemHoaDon(id)).toMatchObject({ daThu: 100_000, conNo: 800_000 });
  }, 30_000);

  it('đã có khoản cấn nhưng tờ ghi chưa thu đồng nào thì không thu trùng', async () => {
    await bat(mode);
    const id = await lap(900_000, { daCan: 100_000 });
    await gieo("UPDATE public.invoices SET status='APPROVED', paid_amount=0 WHERE id=$1", [id]);
    const r = await thu(id, 900_000);
    expect(r.ma).toBe('55000');
    expect(r.loi).toContain('Số đã thu không khớp bút toán');
    expect(await n.xemHoaDon(id)).toMatchObject({ daThu: 0, conNo: 900_000 });
  }, 30_000);
});

it('phiếu cùng loại sau 998 giữ đủ đuôi 999, 1000, 1001 và 1002', async () => {
  const h = await n.hopDong();
  const ym = homNay().slice(2, 7).replace('-', '');
  await n.pool.query(`INSERT INTO app_private.voucher_code_counters(organization_id,prefix,yymm,last_value)
    VALUES($1,'PT',$2,998) ON CONFLICT (organization_id,prefix,yymm) DO UPDATE SET last_value=998`, [CTY,ym]);
  for (const so of [999, 1000, 1001, 1002]) {
    const phieu = await n.thuCoc(h, 100_000);
    expect((await n.chay('SELECT code FROM public.income_expenses WHERE id=$1', [phieu])).code).toBe('PT' + ym + so);
  }
}, 30_000);
