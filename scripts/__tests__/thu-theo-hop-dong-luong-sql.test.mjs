// Khấu trừ tiền phòng từ lương đi qua phiếu đối ứng CT, dùng đúng tờ đã
// chọn trên bảng lương. Thu tiền thông thường V5 mới trừ từ tháng cũ nhất.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CHU, CTY, SO_B, TOA, homNay, lenh } from './mot-duong-thu-chi-nen.mjs';
import { moHoSo } from './mot-duong-thu-chi-ho-so.mjs';

let n;
beforeAll(async () => {
  n = await moHoSo({ goc: ['app_private.collect_by_contract_enabled_v1', 'app_private.contract_collectible_v1'] });
  await n.pool.query(`INSERT INTO app_private.server_feature_flags
    (feature_key,domain,risk_class,mode,reason,commit_sha,migration_sha256,maintenance_window_id,approval_reference)
    VALUES('thu_tien.no_o_to_cu.v1','invoice','MONEY','ON','thử','thu',repeat('a',64),'thu','thu')
    ON CONFLICT (feature_key) DO UPDATE SET mode='ON',commit_sha='thu',migration_sha256=repeat('a',64),
      maintenance_window_id='thu',approval_reference='thu'`);
}, 180_000);
afterAll(async () => { await n?.dong(); }, 60_000);

it('nợ T11 và T12, lương trừ đúng T12 rồi huỷ cả cặp phiếu, T11 không đổi', async () => {
  const h = await n.hopDong();
  const luong = await n.bangLuong();
  const lap = async (ky, tien) => (await n.chay(`INSERT INTO public.invoices
    (organization_id,user_id,building_id,contract_id,room_id,billing_month,due_date,status,subtotal,total_amount)
    VALUES($1,$2,$3,$4,$5,$6,$7,'APPROVED',$8,$8) RETURNING id`,
    [CTY, CHU, TOA, h.hd, h.phong, ky, homNay(5), tien])).id;
  const cu = await lap('2026-11', 800_000);
  const moi = await lap('2026-12', 900_000);
  const no = async () => (await n.pool.query(`SELECT invoice_id, outstanding::int AS tien
    FROM app_private.contract_collectible_v1($1,$2) ORDER BY billing_month`, [CTY, h.hd])).rows;
  expect(await n.chay('SELECT app_private.collect_by_contract_enabled_v1($1) AS bat', [CTY])).toEqual({ bat: true });
  const truoc = await n.cacSo();
  const noTruoc = [{ invoice_id: cu, tien: 800_000 }, { invoice_id: moi, tien: 900_000 }];
  expect(await no()).toEqual(noTruoc);

  const lenhTra = await luong.tra(CHU, 1_000_000, SO_B, { rentInvoiceId: moi, rentAmount: 400_000 });
  const tra = await n.bam(CHU, lenhTra);
  expect(tra.loi).toBeUndefined();
  const phieuLuong = tra.ok.voucherId;
  expect(await luong.hoSo()).toEqual({ daTra: 1_000_000, phieu: phieuLuong });
  expect(await n.doiSo(truoc)).toEqual({ 'Sổ B': -1_000_000 });
  expect(await n.butToan(phieuLuong)).toEqual(['POSTING -1400000 Sổ B']);
  expect(await no()).toEqual([noTruoc[0], { invoice_id: moi, tien: 500_000 }]);
  expect(await n.xemHoaDon(cu)).toMatchObject({ daThu: 0, conNo: 800_000 });
  expect(await n.xemHoaDon(moi)).toMatchObject({ daThu: 400_000, conNo: 500_000 });
  const payments = async () => (await n.pool.query(`SELECT invoice_id, payment_method, amount::int AS tien
    FROM public.payments WHERE invoice_id = ANY($1::uuid[]) AND reversed_at IS NULL`, [[cu, moi]])).rows;
  expect(await payments()).toEqual([{ invoice_id: moi, payment_method: 'CT', tien: 400_000 }]);
  const phieuThu = (await n.chay('SELECT id FROM public.income_expenses WHERE invoice_id=$1', [moi])).id;
  expect(await n.butToan(phieuThu)).toEqual(['POSTING 400000 Sổ B']);

  const huy = await n.bam(CHU, lenh.huy(phieuLuong));
  expect(huy.loi).toBeUndefined();
  expect(huy.ok.alsoCancelled.map(row => row.voucherId)).toEqual([phieuThu]);
  expect(await payments()).toEqual([]);
  expect(await n.doiSo(truoc)).toEqual({});
  expect(await luong.hoSo()).toEqual({ daTra: 0, phieu: null });
  expect(await no()).toEqual(noTruoc);
}, 30_000);
