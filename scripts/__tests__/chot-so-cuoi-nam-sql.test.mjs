// Chốt sổ tới một ngày đã qua (20261225065658), trên PostgreSQL thật với RPC và trigger lấy từ repo. Nền: mot-duong-thu-chi-ho-so.mjs.
//
// Điều cần giữ, mọi ca đều đo lại: số dư hôm nay sau khi chốt = số người giữ nhập + thu chi thật phát sinh sau ngày chốt.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHU, CTY, GIU_A, GIU_AB, homNay, lenh } from './mot-duong-thu-chi-nen.mjs';
import { SO_NHAN, moHoSo } from './mot-duong-thu-chi-ho-so.mjs';

vi.setConfig({ testTimeout: 30_000 });
const DAU = 5_000_000, TRONG_KY = homNay(-3), NGAY = homNay(-1);

let n;
beforeAll(async () => {
  n = await moHoSo({ goc: ['public.cashbook_closing_sheet_v1', 'public.cashbook_closing_submit_v1', 'public.reopen_cashbook_v1', 'public.request_cancel_handover'] });
  await n.pool.query(`INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
    SELECT k,'cashbooks',split_part(k,'.',2),'ELEVATED','TENANT',true,'{ORGANIZATION,CASHBOOK}','{}' FROM unnest(ARRAY['cashbooks.close','cashbooks.close_confirm']) k`);
  await n.pool.query(`INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
    SELECT DISTINCT r.organization_id,r.id,k,'ALLOW' FROM public.organization_roles r JOIN public.role_bindings b ON b.role_id=r.id JOIN public.organization_memberships m ON m.id=b.membership_id,
      unnest(ARRAY['cashbooks.close','cashbooks.close_confirm']) k WHERE r.organization_id=$1 AND (m.user_id=$2 OR (m.user_id=$3 AND k='cashbooks.close'))`, [CTY, CHU, GIU_A]);
}, 90_000);
afterAll(async () => { await n?.dong(); }, 60_000);

const giuSo = (id, nguoi) => n.pool.query(`INSERT INTO public.cashbook_possession_bindings(organization_id,cashbook_id,membership_id,possession_kind,valid_from)
  SELECT organization_id,$1,id,'CUSTODIAN','2020-01-01' FROM public.organization_memberships WHERE user_id=$2 AND organization_id=$3`, [id, nguoi, CTY]);
const soMoi = async (nguoi) => {
  const { id } = await n.mot('INSERT INTO public.accounts(organization_id,user_id,name,code,initial_amount) VALUES($1,$2,$3,left(gen_random_uuid()::text,8),$4) RETURNING id', [CTY, nguoi, 'Sổ chốt thử', DAU]);
  await giuSo(id, nguoi);
  return id;
};
// Mỗi ca một sổ mới, có sẵn 5.000.000, do chủ công ty giữ.
let so;
beforeEach(async () => { so = await soMoi(CHU); });

const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };
const homNayCon = async () => DAU + await n.soDu(so);
const chi = async (tien, ngay) => {
  const ie = xong(await n.lap({ tien, ngay })).id;
  xong(await n.bam(CHU, lenh.chi(ie, so, { postedOn: ngay })));
  return ie;
};
const dong = async (nguoi = CHU) => xong(await n.bam(nguoi, ['SELECT to_jsonb(s) r FROM public.cashbook_closing_sheet_v1($1,$2) s WHERE s.cashbook_id=$3', [CTY, NGAY, so]]));
const cauGui = (that, may) => ['SELECT public.cashbook_closing_submit_v1($1,$2,$3,$4) r', [so, NGAY, that, may]];
const gui = async (that, nguoi = CHU) => n.bam(nguoi, cauGui(that, (await dong(nguoi)).system_balance));
const cauMoKhoa = async () => ['SELECT public.reopen_cashbook_v1($1,$2,$3,$4,$5) r', [so, 'gõ nhầm số lúc chốt sổ', NGAY, randomUUID(),
  (await n.mot('SELECT app_private.cashbook_reopening_revision_v1($1) v', [so])).v]];
const phieuLech = async () => (await n.pool.query(`SELECT id FROM public.income_expenses
  WHERE account_id=$1 AND system_source='cashbook.closing.diff' AND approval_status='APPROVED'`, [so])).rows.map((r) => r.id);

it('sổ đã ngưng không còn trong bảng chốt; kỳ đã chốt trước lúc ngưng thì vẫn xem lại được', async () => {
  const ngung = () => n.pool.query('UPDATE public.accounts SET stopped_at=now() WHERE id=$1', [so]);
  await ngung();
  expect(await dong().catch(() => undefined)).toBeUndefined();
  so = await soMoi(CHU);
  xong(await gui(DAU));
  await ngung();
  expect(await dong()).toMatchObject({ state: 'CLOSED' });
});

describe('phiếu trong kỳ bị huỷ hay hoàn tác sau ngày chốt', () => {
  it.each(['huy', 'hoanTac'])('%s phiếu chi ghi nhầm rồi chốt lùi bằng số sao kê đúng: không lệch, không phiếu thừa', async (viec) => {
    const ie = await chi(600_000, TRONG_KY);
    expect((await dong()).system_balance).toBe(DAU - 600_000);
    xong(await n.bam(CHU, lenh[viec](ie)));
    expect((await dong()).system_balance).toBe(DAU);
    expect(xong(await gui(DAU))).toMatchObject({ status: 'CONFIRMED', difference: 0 });
    expect(await phieuLech()).toEqual([]);
    expect(await homNayCon()).toBe(DAU);
  });

  it('gõ nhầm số lúc chốt, mở khoá, huỷ phiếu chênh lệch sai, chốt lại đúng số: số dư hôm nay đúng số chốt lại', async () => {
    expect(xong(await gui(DAU - 500_000))).toMatchObject({ status: 'CONFIRMED', difference: -500_000 });
    const [sai] = await phieuLech();
    xong(await n.bam(CHU, await cauMoKhoa()));
    xong(await n.bam(CHU, lenh.huy(sai)));
    expect((await dong()).system_balance).toBe(DAU);
    expect(xong(await gui(DAU))).toMatchObject({ status: 'CONFIRMED', difference: 0 });
    expect(await phieuLech()).toEqual([]);
    expect(await homNayCon()).toBe(DAU);
  });

  it('mở khoá mà giữ phiếu chênh lệch cũ thì phiếu bù đưa về đúng số', async () => {
    xong(await gui(DAU - 500_000));
    xong(await n.bam(CHU, await cauMoKhoa()));
    expect(xong(await gui(DAU))).toMatchObject({ difference: 500_000 });
    expect(await homNayCon()).toBe(DAU);
  });

  it('huỷ phiếu trong kỳ sau khi người giữ đã gửi số: số đã gửi thành cũ, chủ không chốt nhầm được', async () => {
    so = await soMoi(GIU_A);
    await giuSo(so, GIU_AB);
    const ie = xong(await n.lap({ nguoi: GIU_A, tien: 600_000, ngay: TRONG_KY })).id;
    xong(await n.bam(GIU_AB, lenh.chi(ie, so, { postedOn: TRONG_KY })));
    expect(xong(await gui(DAU - 600_000, GIU_A))).toMatchObject({ status: 'PENDING', difference: 0 });
    xong(await n.bam(CHU, lenh.huy(ie)));
    expect(await dong()).toMatchObject({ state: 'PENDING', stale: true, system_balance: DAU });
    expect((await gui(DAU - 600_000)).ma).toBe('42501');
    xong(await gui(DAU, GIU_A));
    expect(xong(await gui(DAU))).toMatchObject({ status: 'CONFIRMED', difference: 0 });
    expect(await homNayCon()).toBe(DAU);
  });
});

it.each([['thừa', 130_000], ['thiếu', -270_000], ['khớp', 0]])('bất biến, đếm %s: hôm nay = số nhập + thu chi thật sau ngày chốt', async (_, lech) => {
  await chi(300_000, TRONG_KY);
  const nham = await chi(600_000, TRONG_KY), hoan = await chi(150_000, NGAY);
  await chi(90_000, homNay());
  xong(await n.bam(CHU, lenh.huy(await chi(40_000, homNay()))));
  xong(await n.bam(CHU, lenh.huy(nham)));
  xong(await n.bam(CHU, lenh.hoanTac(hoan)));
  const may = DAU - 300_000, that = may + lech;
  expect((await dong()).system_balance).toBe(may);
  expect(xong(await gui(that))).toMatchObject({ status: 'CONFIRMED', difference: lech });
  expect(await dong()).toMatchObject({ state: 'CLOSED', system_balance: may, counted_balance: that });
  expect(await homNayCon()).toBe(that - 90_000);
  // Phiếu đã hoàn tác mà chi lại hôm nay là thu chi thật sau ngày chốt.
  xong(await n.bam(CHU, lenh.chi(hoan, so)));
  expect(await homNayCon()).toBe(that - 90_000 - 150_000);
});

it('bàn giao lập trong kỳ mà xác nhận sau ngày chốt: chặn và nêu mã phiên; huỷ phiên, chốt, bàn giao lại thì đúng số', async () => {
  const goi = (nguoi, ten, ...ts) => n.goiHoSo(nguoi, `SELECT public.${ten}(${ts.map((_, i) => `$${i + 1}`).join(',')}) r`, ts);
  so = await soMoi(GIU_A);
  // Phiếu cọc của hồ sơ thử vào sổ hai ngày trước, nên nằm trong kỳ.
  const goc = await n.thuCoc(await n.hopDong(), 800_000, so, GIU_A), phien = await goi(GIU_A, 'create_cash_handover', GIU_AB, [goc], null);
  await n.pool.query("UPDATE public.cash_handovers SET created_at=created_at-interval '2 days' WHERE id=$1", [phien.id]);
  expect((await gui(DAU, GIU_A)).ma).toBe('55000');
  await goi(GIU_AB, 'confirm_cash_handover', phien.id, SO_NHAN);
  const bi = await gui(DAU, GIU_A);
  expect(bi.ma).toBe('55000');
  expect(bi.loi).toContain((await n.mot('SELECT code FROM public.cash_handovers WHERE id=$1', [phien.id])).code);
  await goi(GIU_A, 'request_cancel_handover', phien.id, 'chốt sổ cuối năm');
  await goi(GIU_AB, 'confirm_cancel_handover', phien.id);
  xong(await gui(DAU + 800_000, GIU_A));
  expect(xong(await gui(DAU + 800_000))).toMatchObject({ status: 'CONFIRMED', difference: 0 });
  const lai = await goi(GIU_A, 'create_cash_handover', GIU_AB, [goc], null);
  await goi(GIU_AB, 'confirm_cash_handover', lai.id, SO_NHAN);
  expect(await homNayCon()).toBe(DAU);
});

it('mở khoá và chốt cùng một sổ cùng lúc: không khoá chéo', async () => {
  xong(await gui(DAU));
  const [chot, mo] = await n.cungLuc(['SELECT 1 FROM public.organizations WHERE id=$1 FOR NO KEY UPDATE', [CTY]], [[CHU, cauGui(DAU - 1, DAU)], [CHU, await cauMoKhoa()]]);
  expect(chot.ma).toBe('55000');
  expect(xong(mo)).toMatchObject({ status: 'REOPENED' });
});
